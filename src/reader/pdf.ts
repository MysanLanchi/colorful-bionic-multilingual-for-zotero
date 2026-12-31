/* eslint-disable no-restricted-globals */
import { computeFont } from "../utils/font";
import { isVerb, isNoun, isAdjective, isAdverb } from "../utils/nlp";
import { isConjunction } from "../utils/conjunction";
import {
  canReinitializeController,
  installShowTextPatch,
  isForeignReaderController,
  PATCH_OWNER_ID,
  type InstalledShowTextPatch,
  type SegmentDrawItem,
} from "./showTextPatch";
import { TemporaryHookRegistry } from "./tempHooks";

import type {
  PDFPage,
  InternalRenderTask,
  Glyph,
  ReaderControllerHandle,
  ShowTextPatchDiagnostics,
} from "./typings/pdfViewer";

declare const PDFViewerApplication: _ZoteroTypes.Reader.PDFViewerApplication;
declare const pdfjsLib: _ZoteroTypes.Reader.pdfjs;

const DEFAULT_INIT_TIMEOUT_MS = 10000;
const DISCOVERY_POLL_MS = 150;

import {
  computeBionicGlyphsFromPlan,
  computeBionicGlyphsPure,
  computePunctuationBoldFont,
  darkenColor,
  lightenColor,
  normalizeHexColor,
} from "./pdfText";
import {
  installExecuteOperatorListPatch,
  resolvePdfJsOps,
  type ExecuteOpListPatchHandle,
} from "./pdfjsAdapter";
import { PageTextPlanner, type PageTextPlan } from "./pageTextPlanner";

interface CancellationSignal {
  readonly aborted: boolean;
  onAbort: (cb: () => void) => void;
  abort: () => void;
}

function createCancellationSignal(): CancellationSignal {
  let aborted = false;
  const listeners = new Set<() => void>();
  return {
    get aborted() {
      return aborted;
    },
    onAbort(cb: () => void) {
      if (aborted) {
        cb();
        return;
      }
      listeners.add(cb);
    },
    abort() {
      if (aborted) {
        return;
      }
      aborted = true;
      for (const cb of listeners) {
        try {
          cb();
        } catch {
          // ignore listener error during teardown
        }
      }
      listeners.clear();
    },
  };
}

function waitUntil(
  predicate: () => unknown,
  intervalMs: number,
  timeoutMs: number,
  signal: CancellationSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    if (predicate()) {
      resolve(true);
      return;
    }

    const start = Date.now();
    const timer = setInterval(() => {
      if (signal.aborted) {
        clearInterval(timer);
        resolve(false);
        return;
      }
      if (predicate()) {
        clearInterval(timer);
        resolve(true);
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        clearInterval(timer);
        resolve(false);
      }
    }, intervalMs);

    signal.onAbort(() => {
      clearInterval(timer);
      resolve(false);
    });
  });
}

function createReaderController(): ReaderControllerHandle {
  const cancelSignal = createCancellationSignal();
  const hookRegistry = new TemporaryHookRegistry(PATCH_OWNER_ID, _log);

  let disposed = false;
  let initTimedOut = false;
  let initTimeoutReason: string | null = null;
  let hookedPagesCount = 0;
  let discoveredVia: string | null = null;

  let firstRenderTriggered = false;
  let firstRenderTimer: ReturnType<typeof setTimeout> | null = null;
  let initTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let discoveryPollTimer: ReturnType<typeof setInterval> | null = null;
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null;

  const eventBusSubscriptions: Array<{
    eventBus: any;
    eventName: string;
    handler: (...args: any[]) => void;
  }> = [];
  const hookedPageSet = new WeakSet<object>();

  let showTextPatchHandle: InstalledShowTextPatch | null = null;
  let executeOpListPatchHandle: ExecuteOpListPatchHandle | null = null;
  let b1Status: "inactive" | "active" | "fallback-only" | "foreign-patch-detected" =
    "inactive";
  let b1FallbackCount = 0;
  let b1OpHits = 0;
  const hookSlot =
    typeof __CB_ENABLE_TEST_HOOKS__ !== "undefined" && __CB_ENABLE_TEST_HOOKS__
      ? {
          mode: "none" as "none" | "pre-draw" | "partial-draw" | "b1-error",
        }
      : null;

  const activePlanByGfx = new WeakMap<object, PageTextPlan>();
  const planner = new PageTextPlanner({
    ops: resolvePdfJsOps(
      (typeof pdfjsLib !== "undefined" ? (pdfjsLib as any).OPS : undefined) as
        | Record<string, unknown>
        | undefined,
    ),
    spaceKerningThreshold: -100,
    tjThresholdMode: "fixed",
  });

  const clearInitTimers = () => {
    if (firstRenderTimer !== null) {
      clearTimeout(firstRenderTimer);
      firstRenderTimer = null;
    }
    if (initTimeoutTimer !== null) {
      clearTimeout(initTimeoutTimer);
      initTimeoutTimer = null;
    }
    if (discoveryPollTimer !== null) {
      clearInterval(discoveryPollTimer);
      discoveryPollTimer = null;
    }
  };

  const unsubscribeEventBus = () => {
    while (eventBusSubscriptions.length > 0) {
      const sub = eventBusSubscriptions.pop()!;
      try {
        sub.eventBus?.off?.(sub.eventName, sub.handler);
      } catch (err) {
        _log("Failed to unsubscribe eventBus listener:", sub.eventName, err);
      }
    }
  };

  const cleanupDiscovery = () => {
    clearInitTimers();
    unsubscribeEventBus();
    hookRegistry.restoreAll();
  };

  const failInitTimeout = (reason: string) => {
    if (disposed || showTextPatchHandle || initTimedOut) {
      return;
    }
    initTimedOut = true;
    initTimeoutReason = reason;
    _log(`Initialization timed out (${reason}); restoring all temporary hooks and exiting safely.`);
    cleanupDiscovery();
  };

  const scheduleNativeRecovery = () => {
    if (disposed || recoveryTimer !== null) {
      return;
    }
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      if (disposed) {
        return;
      }
      _log("Triggering native PDF page recovery refresh");
      refresh();
    }, 0);
  };

  const needsVisualProcessing = (): boolean =>
    Boolean(
      (!window.__CB_THEME_MODE__ && window.__BIONIC_READER_ENABLED) ||
        window.__BIONIC_HIGHLIGHT_VERBS ||
        window.__BIONIC_HIGHLIGHT_NOUNS ||
        window.__BIONIC_HIGHLIGHT_CONJUNCTIONS ||
        window.__BIONIC_HIGHLIGHT_ADJECTIVES ||
        window.__BIONIC_HIGHLIGHT_ADVERBS ||
        window.__BIONIC_HIGHLIGHT_PUNCTUATION,
    );

  const getEffectiveLanguage = (): "en" | "de" | "unsupported" | "off" =>
    window.__CB_EFFECTIVE_LANGUAGE__ ?? "en";

  const needsProcessing = (): boolean => {
    if (!needsVisualProcessing()) return false;
    const lang = getEffectiveLanguage();
    if (lang === "off" || lang === "unsupported") return false;
    if (lang === "de") {
      return Boolean(window.__CB_GERMAN_MODEL_READY__ && window.__CB_LANGUAGE_BRIDGE__);
    }
    return true;
  };

  const resolvePageKeyForGfx = (gfx: any): string | undefined => {
    try {
      // Primary: PDF.js canvas sits inside `.page[data-page-number="N"]` — identical across
      // zoom, canvas refresh, theme switch, model-ready refresh, and vertical split views.
      const canvas = gfx?.ctx?.canvas ?? gfx?.canvas;
      const pageNumAttr = canvas?.closest?.(".page[data-page-number]")?.getAttribute?.(
        "data-page-number",
      );
      if (pageNumAttr && /^\d+$/.test(String(pageNumAttr))) {
        return `page:${pageNumAttr}`;
      }
      // Fallback 1: direct PDFViewerApplication.pdfViewer._pages match by canvas or renderTask.gfx
      const pages = (PDFViewerApplication?.pdfViewer as any)?._pages;
      if (Array.isArray(pages)) {
        for (let i = 0; i < pages.length; i++) {
          const pv = pages[i];
          if (!pv) continue;
          const pageNum =
            Number.isInteger(pv.id) && pv.id > 0
              ? pv.id
              : Number.isInteger(pv.pdfPage?._pageIndex)
                ? pv.pdfPage._pageIndex + 1
                : i + 1;
          if (canvas && pv.canvas === canvas) {
            return `page:${pageNum}`;
          }
          const intents = pv.pdfPage?._intentStates;
          if (intents && typeof intents.values === "function") {
            for (const st of intents.values()) {
              if (st?.renderTasks && typeof st.renderTasks.values === "function") {
                for (const t of st.renderTasks.values()) {
                  if (t?.gfx === gfx) {
                    return `page:${pageNum}`;
                  }
                }
              }
            }
          }
        }
      }
      // Fallback 2: explicit numeric pageIndex/pageNumber on gfx if present
      if (Number.isInteger(gfx?.pageNumber) && gfx.pageNumber > 0) {
        return `page:${gfx.pageNumber}`;
      }
      if (Number.isInteger(gfx?.pageIndex) && gfx.pageIndex >= 0) {
        return `page:${gfx.pageIndex + 1}`;
      }
    } catch {
      // ignore cross-object inspection errors
    }
    return undefined;
  };

  const attachShowTextPatch = (
    canvasGraphicsPrototype: Record<string | number, unknown>,
    via: string,
  ) => {
    if (disposed || initTimedOut || showTextPatchHandle) {
      return;
    }
    firstRenderTriggered = true;
    discoveredVia = via;

    const handle = installShowTextPatch<Glyph, ReturnType<typeof computeFont>>(
      canvasGraphicsPrototype,
      pdfjsLib.OPS.showText,
      {
        ownerId: PATCH_OWNER_ID,
        maxPreDrawErrors: 3,
        needsProcessing,
        prepareDraw: (ctx, glyphs, drawContext) => {
          const opacityContrast = window.__BIONIC_OPACITY_CONTRAST || 1;
          const weightContrast = window.__BIONIC_WEIGHT_CONTRAST || 1;
          const weightOffset = window.__BIONIC_WEIGHT_OFFSET || 0;
          const computedFont = computeFont({
            font: ctx.font,
            alpha: ctx.globalAlpha,
            opacityContrast,
            weightContrast,
            weightOffset,
          });

          // Tier 1 (Primary): B1 pre-scanned context plan lookup by (gfx, opIdx)
          let segments: SegmentDrawItem<Glyph>[] | null = null;
          if (
            drawContext &&
            drawContext.gfx &&
            typeof drawContext.gfx === "object" &&
            typeof drawContext.opIdx === "number"
          ) {
            const plan = activePlanByGfx.get(drawContext.gfx);
            const opGlyphMap = plan?.opGlyphMaps.get(drawContext.opIdx);
            if (opGlyphMap) {
              try {
                segments = computeBionicGlyphsFromPlan(glyphs, opGlyphMap, {
                  parsingOffset: window.__BIONIC_PARSING_OFFSET || 0,
                  bionicRatio: window.__CB_THEME_MODE__
                    ? window.__BIONIC_RATIO__
                    : undefined,
                });
                b1OpHits++;
              } catch (err) {
                b1FallbackCount++;
                _log("B1 segment assembly failed; degrading safely to Option A:", err);
                segments = null;
              }
            }
          }

          // Tier 2 (Fail-safe degradation):
          // - English: Option A single-operator processing (preserved Phase 2 behavior)
          // - German: NEVER run English Compromise fallback on German text; degrade cleanly to native neutral rendering
          if (!segments) {
            if (getEffectiveLanguage() === "de") {
              segments = [
                {
                  glyphs,
                  isBold: false,
                  isHighlightedVerb: false,
                  isHighlightedNoun: false,
                  isHighlightedConjunction: false,
                  isPunctuation: false,
                  isLightPunctuation: false,
                  isHeavyPunctuation: false,
                },
              ];
            } else {
              if (b1Status === "active") {
                b1FallbackCount++;
              }
              segments = computeBionicGlyphs(glyphs);
            }
          }

          return { computedFont, segments };
        },
        applySegmentStyle: (ctx, seg, computedFont, savedFont) => {
          const opacityContrast = window.__BIONIC_OPACITY_CONTRAST || 1;
          const themeMode = Boolean(window.__CB_THEME_MODE__);
          const ratioAllowsBold = !themeMode || (window.__BIONIC_RATIO__ ?? 0.5) > 0;

          if (seg.isPunctuation) {
            if (window.__BIONIC_HIGHLIGHT_PUNCTUATION) {
              const baseColor = normalizeHexColor(
                window.__BIONIC_PUNCTUATION_HIGHLIGHT_COLOR,
                "#FF00FF",
              );
              if (seg.isLightPunctuation) {
                ctx.fillStyle = lightenColor(baseColor, 0.3, "#FF00FF");
              } else if (seg.isHeavyPunctuation) {
                ctx.fillStyle = darkenColor(baseColor, 0.3, "#FF00FF");
              } else {
                ctx.fillStyle = baseColor;
              }
              if (window.__BIONIC_PUNCTUATION_BOLD) {
                ctx.font = computePunctuationBoldFont(savedFont);
                return true;
              }
            }
            // Punctuation NEVER participates in ordinary word-prefix bionic bolding
            return false;
          }

          // Determine whether this word matches an enabled POS category
          let categoryEnabled = false;
          if (window.__BIONIC_HIGHLIGHT_CONJUNCTIONS && seg.isHighlightedConjunction) {
            ctx.fillStyle = normalizeHexColor(
              window.__BIONIC_CONJUNCTION_HIGHLIGHT_COLOR,
              "#FFA500",
            );
            categoryEnabled = true;
          } else if (
            window.__BIONIC_HIGHLIGHT_VERBS &&
            seg.isHighlightedVerb &&
            window.__BIONIC_HIGHLIGHT_NOUNS &&
            seg.isHighlightedNoun
          ) {
            ctx.fillStyle = normalizeHexColor(
              window.__BIONIC_NOUN_HIGHLIGHT_COLOR,
              "#5252FF",
            );
            categoryEnabled = true;
          } else if (window.__BIONIC_HIGHLIGHT_VERBS && seg.isHighlightedVerb) {
            ctx.fillStyle = normalizeHexColor(
              window.__BIONIC_VERB_HIGHLIGHT_COLOR,
              "#FF5252",
            );
            categoryEnabled = true;
          } else if (window.__BIONIC_HIGHLIGHT_NOUNS && seg.isHighlightedNoun) {
            ctx.fillStyle = normalizeHexColor(
              window.__BIONIC_NOUN_HIGHLIGHT_COLOR,
              "#5252FF",
            );
            categoryEnabled = true;
          } else if (window.__BIONIC_HIGHLIGHT_ADJECTIVES && seg.isHighlightedAdjective) {
            ctx.fillStyle = normalizeHexColor(
              window.__BIONIC_ADJECTIVE_HIGHLIGHT_COLOR,
              "#2E7D32",
            );
            categoryEnabled = true;
          } else if (window.__BIONIC_HIGHLIGHT_ADVERBS && seg.isHighlightedAdverb) {
            ctx.fillStyle = normalizeHexColor(
              window.__BIONIC_ADVERB_HIGHLIGHT_COLOR,
              "#7B1FA2",
            );
            categoryEnabled = true;
          }

          // Product Rule (§4): In Theme mode, ONLY coloring-enabled POS categories
          // receive bionic bolding; disabled categories & `other` keep original PDF style!
          const allowWordBionic =
            window.__BIONIC_READER_ENABLED &&
            ratioAllowsBold &&
            (!themeMode || categoryEnabled);

          if (allowWordBionic) {
            ctx.font = seg.isBold
              ? computedFont.bold.font
              : computedFont.light.font;
            if (opacityContrast > 1 && !seg.isBold) {
              ctx.globalAlpha = computedFont.light.alpha;
            }
          }

          return false;
        },
        scheduleNativeRecovery,
        log: _log,
      },
    );

    showTextPatchHandle = handle;

    // Install B1 inline executeOperatorList pre-scanner only when showText patch succeeded
    if (handle.installed) {
      executeOpListPatchHandle = installExecuteOperatorListPatch(
        canvasGraphicsPrototype,
        {
          ownerId: PATCH_OWNER_ID,
          isEnabled: () =>
            !disposed &&
            !initTimedOut &&
            needsVisualProcessing() &&
            getEffectiveLanguage() !== "off",
          onBeforeExecute: (gfx, operatorList) => {
            if (
              typeof __CB_ENABLE_TEST_HOOKS__ !== "undefined" &&
              __CB_ENABLE_TEST_HOOKS__ &&
              hookSlot?.mode === "b1-error"
            ) {
              activePlanByGfx.delete(gfx);
              throw new Error("Injected B1 pre-scan test fault");
            }
            const bridge = window.__CB_LANGUAGE_BRIDGE__;
            const lang = getEffectiveLanguage();
            const germanReady = Boolean(window.__CB_GERMAN_MODEL_READY__ && bridge);
            const pageKey = resolvePageKeyForGfx(gfx);
            const plan = planner.planOperatorList(operatorList, {
              language: lang,
              germanReady,
              germanModelVersion: window.__CB_GERMAN_MODEL_VERSION__ ?? "",
              pageKey,
              germanClassifier:
                bridge && germanReady
                  ? (sentence) => bridge.classifyGermanSentence(sentence)
                  : null,
              onPageTextSample:
                bridge && (window.__CB_LANGUAGE_MODE__ ?? "auto") === "auto"
                  ? (sampleText, meta) => {
                      const res = bridge.reportPageText(
                        sampleText,
                        meta?.pageKey ?? pageKey,
                        meta?.isComplete,
                      );
                      return {
                        effectiveLanguage: res.effectiveLanguage,
                        germanReady: res.germanReady,
                      };
                    }
                  : undefined,
            });
            activePlanByGfx.set(gfx, plan);
          },
          onError: (err) => {
            b1FallbackCount++;
            _log("B1 executeOperatorList pre-scan error; degrading page safely to Option A:", err);
          },
          log: _log,
        },
      );
      if (executeOpListPatchHandle.installed) {
        b1Status = "active";
      } else if (executeOpListPatchHandle.reason === "foreign-patch-detected") {
        b1Status = "foreign-patch-detected";
      } else {
        b1Status = "fallback-only";
      }
    }

    if (
      typeof __CB_ENABLE_TEST_HOOKS__ !== "undefined" &&
      __CB_ENABLE_TEST_HOOKS__ &&
      (hookSlot?.mode === "pre-draw" || hookSlot?.mode === "partial-draw")
    ) {
      handle.setTestFaultMode?.(hookSlot.mode);
    }

    // Patch installed (or refused due to foreign patch): immediately clean up ALL temporary hooks
    cleanupDiscovery();

    if (handle.installed && handle.reason === "patched" && needsProcessing()) {
      refresh();
    }
  };

  const inspectRenderTask = (
    renderTask: InternalRenderTask | null | undefined,
    via: string,
  ): boolean => {
    if (!renderTask || disposed || initTimedOut || showTextPatchHandle) {
      return false;
    }
    if (renderTask.gfx) {
      const proto = Object.getPrototypeOf(renderTask.gfx);
      if (proto) {
        attachShowTextPatch(proto, via);
        return true;
      }
    }
    waitUntil(
      () => Boolean(renderTask?.gfx),
      50,
      DEFAULT_INIT_TIMEOUT_MS,
      cancelSignal,
    ).then((ready) => {
      if (!ready || disposed || initTimedOut || showTextPatchHandle) {
        return;
      }
      const proto = Object.getPrototypeOf(renderTask.gfx);
      if (proto) {
        attachShowTextPatch(proto, `${via}:async-gfx`);
      }
    });
    return false;
  };

  const hookRenderTasks = (
    renderTasks: Set<InternalRenderTask> | undefined,
    via: string,
  ): boolean => {
    if (!renderTasks || disposed || initTimedOut || showTextPatchHandle) {
      return false;
    }

    // Inspect already-queued render tasks first
    if (typeof renderTasks.values === "function") {
      for (const task of renderTasks.values()) {
        if (task?.gfx) {
          const proto = Object.getPrototypeOf(task.gfx);
          if (proto) {
            attachShowTextPatch(proto, `${via}:existing-task`);
            return true;
          }
        }
      }
    }

    // Install ownership-guarded instance hook on renderTasks.add
    hookRegistry.install(
      renderTasks as unknown as Record<string, any>,
      "add",
      (origAdd, isActive) =>
        function (this: Set<InternalRenderTask>, renderTask: InternalRenderTask) {
          const ret = origAdd.apply(this, [renderTask]);
          if (isActive() && !disposed && !initTimedOut && !showTextPatchHandle) {
            _log("Adding render task", via, renderTask);
            inspectRenderTask(renderTask, `${via}:renderTasks.add`);
          }
          return ret;
        },
    );
    return false;
  };

  const inspectPageView = (pageView: PDFPage | null | undefined, label: string): boolean => {
    if (!pageView || disposed || initTimedOut || showTextPatchHandle) {
      return false;
    }
    const intentStates = (pageView.pdfPage as any)?._intentStates;
    if (!intentStates || typeof intentStates.get !== "function") {
      return false;
    }

    // Check existing intentStates entries for active renderTasks / gfx
    if (typeof intentStates.values === "function") {
      for (const stateVal of intentStates.values()) {
        if (stateVal?.renderTasks) {
          if (hookRenderTasks(stateVal.renderTasks, `${label}:intentState`)) {
            return true;
          }
        }
      }
    }

    // Track unique hooked pages count
    if (!hookedPageSet.has(intentStates)) {
      const installed = hookRegistry.install(
        intentStates,
        "get",
        (origGet, isActive) =>
          function (this: Map<any, any>, intent: unknown) {
            const ret = origGet.apply(this, [intent]);
            if (
              isActive() &&
              !disposed &&
              !initTimedOut &&
              !showTextPatchHandle &&
              ret &&
              typeof ret === "object" &&
              ret.renderTasks
            ) {
              _log("Intent", label, intent);
              hookRenderTasks(ret.renderTasks, `${label}:intentStates.get`);
            }
            return ret;
          },
      );
      if (installed) {
        hookedPageSet.add(intentStates);
        hookedPagesCount++;
      }
    }
    return false;
  };

  const discoverPages = (): boolean => {
    if (disposed || initTimedOut || showTextPatchHandle) {
      return Boolean(showTextPatchHandle);
    }
    const pdfViewer = PDFViewerApplication?.pdfViewer as any;
    if (!pdfViewer) {
      return false;
    }

    // Priority 1: Currently visible pages (handles resuming mid-document!)
    try {
      const visible = pdfViewer._getVisiblePages?.();
      if (visible && Array.isArray(visible.views)) {
        for (const item of visible.views) {
          const pv = item?.view ?? item;
          const label = `visible-p${pv?.id ?? "?"}`;
          if (inspectPageView(pv, label)) {
            return true;
          }
        }
      }
    } catch {
      // ignore if _getVisiblePages is unavailable
    }

    // Priority 2: currentPageNumber page view
    const curNum = Number(pdfViewer.currentPageNumber);
    if (Number.isInteger(curNum) && curNum >= 1 && Array.isArray(pdfViewer._pages)) {
      const curView = pdfViewer._pages[curNum - 1];
      if (inspectPageView(curView, `current-p${curNum}`)) {
        return true;
      }
    }

    // Priority 3: All instantiated pages in _pages (never hardcoded to index 0!)
    if (Array.isArray(pdfViewer._pages)) {
      for (let i = 0; i < pdfViewer._pages.length; i++) {
        const pv = pdfViewer._pages[i];
        if (inspectPageView(pv, `page-idx${i}`)) {
          return true;
        }
      }
    }

    return false;
  };

  const subscribeEventBus = () => {
    const eventBus = (PDFViewerApplication as any)?.eventBus;
    if (!eventBus || typeof eventBus.on !== "function") {
      return;
    }
    const onPageEvent = (evt: any) => {
      if (disposed || initTimedOut || showTextPatchHandle) {
        return;
      }
      if (evt?.source) {
        inspectPageView(evt.source, `eventBus-p${evt.pageNumber ?? evt.source.id ?? "?"}`);
      }
      discoverPages();
    };
    for (const eventName of ["pagerender", "pagerendered", "pagesloaded"]) {
      eventBus.on(eventName, onPageEvent);
      eventBusSubscriptions.push({ eventBus, eventName, handler: onPageEvent });
    }
  };

  const startDiscovery = async () => {
    // Explicit global init timeout — cleans up ALL temporary hooks and records diagnostic
    const configuredTimeout =
      typeof __CB_ENABLE_TEST_HOOKS__ !== "undefined" &&
      __CB_ENABLE_TEST_HOOKS__
        ? Number((window as any).__CB_INIT_TIMEOUT_MS__ ?? DEFAULT_INIT_TIMEOUT_MS)
        : DEFAULT_INIT_TIMEOUT_MS;
    const timeoutMs =
      Number.isFinite(configuredTimeout) && configuredTimeout > 0
        ? configuredTimeout
        : DEFAULT_INIT_TIMEOUT_MS;

    initTimeoutTimer = setTimeout(() => {
      failInitTimeout(`no-render-gfx-within-${timeoutMs}ms`);
    }, timeoutMs);

    // Subscribe to PDF.js eventBus immediately if present
    subscribeEventBus();

    // Try immediate discovery even before firstPagePromise resolves (covers already-rendered/resumed PDFs)
    if (discoverPages()) {
      return;
    }

    // Wait for pdfViewer._pages to appear (do NOT block on firstPagePromise resolving if pages already exist)
    const viewerReady = await waitUntil(
      () => {
        if (discoverPages()) {
          return true;
        }
        const pages = PDFViewerApplication?.pdfViewer?._pages;
        return Array.isArray(pages) && pages.length > 0;
      },
      100,
      timeoutMs,
      cancelSignal,
    );

    if (disposed || initTimedOut || showTextPatchHandle) {
      return;
    }

    if (!viewerReady) {
      failInitTimeout(`pdfViewer-pages-not-ready-within-${timeoutMs}ms`);
      return;
    }

    // Ensure eventBus subscription if eventBus initialized lazily
    if (eventBusSubscriptions.length === 0) {
      subscribeEventBus();
    }

    if (discoverPages()) {
      return;
    }

    // Periodically scan for newly instantiated/visible pages during the init window
    discoveryPollTimer = setInterval(() => {
      if (disposed || initTimedOut || showTextPatchHandle) {
        clearInitTimers();
        return;
      }
      discoverPages();
    }, DISCOVERY_POLL_MS);

    // Nudge viewer once to trigger rendering if no render started yet
    refresh();

    firstRenderTimer = setTimeout(() => {
      firstRenderTimer = null;
      if (!disposed && !initTimedOut && !firstRenderTriggered && !showTextPatchHandle) {
        discoverPages();
        refresh();
      }
    }, Math.min(3000, Math.floor(timeoutMs / 2)));
  };

  void startDiscovery();

  return {
    ownerId: PATCH_OWNER_ID,
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      cancelSignal.abort();
      if (recoveryTimer !== null) {
        clearTimeout(recoveryTimer);
        recoveryTimer = null;
      }
      cleanupDiscovery();
      executeOpListPatchHandle?.uninstall();
      executeOpListPatchHandle = null;
      b1Status = "inactive";
      planner.clearCaches();
      showTextPatchHandle?.uninstall();
      refresh();
    },
    getDiagnostics: (): ShowTextPatchDiagnostics => {
      const pStats = planner.getStats();
      const cStats = planner.getSentenceCacheStats();
      const germanStatus = (() => {
        try {
          return window.__CB_LANGUAGE_BRIDGE__?.getGermanStatus?.() ?? null;
        } catch {
          return null;
        }
      })();
      const b1Diag = {
        b1Status,
        b1ColdScans: pStats.coldScans,
        b1IncrementalScans: pStats.incrementalScans,
        b1WarmHits: pStats.warmHits,
        b1FallbackCount,
        b1OpHits,
        b1BlocksClassified: pStats.blocksClassified,
        sentenceCacheSize: cStats.size,
        sentenceCacheHits: cStats.hits,
        sentenceCacheEvictions: cStats.evictions,
        themeMode: Boolean(window.__CB_THEME_MODE__),
        activeThemeId: window.__CB_EFFECTIVE_THEME_ID__ ?? null,
        activeAppearance: window.__CB_READER_APPEARANCE__ ?? null,
        activeBionicRatio:
          typeof window.__BIONIC_RATIO__ === "number"
            ? window.__BIONIC_RATIO__
            : null,
        languageMode: window.__CB_LANGUAGE_MODE__ ?? null,
        effectiveLanguage: window.__CB_EFFECTIVE_LANGUAGE__ ?? null,
        languageSource: window.__CB_LANGUAGE_SOURCE__ ?? null,
        languageDetail: window.__CB_LANGUAGE_DETAIL__ ?? null,
        germanModelReady: Boolean(window.__CB_GERMAN_MODEL_READY__),
        germanModelLoaded: Boolean(germanStatus?.loaded),
        germanModelLoading: Boolean(germanStatus?.loading),
        germanModelFailed: Boolean(germanStatus?.failed),
        germanModelLoadAttempts: germanStatus?.loadAttempts ?? 0,
        germanModelActiveLeases: germanStatus?.activeLeaseCount ?? 0,
        germanModelInitMs:
          typeof germanStatus?.initMs === "number" ? germanStatus.initMs : null,
      };
      if (showTextPatchHandle) {
        return {
          ...showTextPatchHandle.getDiagnostics(),
          ...b1Diag,
          initTimedOut,
          initTimeoutReason,
          hookedPagesCount,
          preservedForeignHooks: hookRegistry.preservedForeignHooks,
          discoveredVia,
        };
      }
      return {
        ownerId: PATCH_OWNER_ID,
        status: disposed
          ? "disposed"
          : initTimedOut
            ? "init-timeout"
            : "pending",
        active: false,
        tripped: false,
        tripReason: null,
        initTimedOut,
        initTimeoutReason,
        preDrawErrors: 0,
        partialDrawErrors: 0,
        recoveryCount: 0,
        drawCalls: 0,
        passthroughCalls: 0,
        detectedSignature: "unknown",
        hookedPagesCount,
        preservedForeignHooks: hookRegistry.preservedForeignHooks,
        discoveredVia,
        ...b1Diag,
      };
    },
    ...(typeof __CB_ENABLE_TEST_HOOKS__ !== "undefined" &&
    __CB_ENABLE_TEST_HOOKS__
      ? {
          __injectTestFault: (
            mode: "none" | "pre-draw" | "partial-draw" | "b1-error",
          ) => {
            if (hookSlot) hookSlot.mode = mode;
            if (mode === "pre-draw" || mode === "partial-draw" || mode === "none") {
              showTextPatchHandle?.setTestFaultMode?.(mode);
            } else {
              showTextPatchHandle?.setTestFaultMode?.("none");
            }
          },
        }
      : {}),
  };
}

function main() {
  const existingCtrl = window.__CB_READER_CONTROLLER__;
  // Foreign conflict guard: never overwrite or take over another variant's active controller.
  if (isForeignReaderController(existingCtrl, PATCH_OWNER_ID)) {
    _log(
      `Foreign reader controller (${existingCtrl?.ownerId ?? "unknown"}) detected; aborting safely without overwriting.`,
    );
    return;
  }
  // Idempotent guard: shared lifecycle predicate prevents duplicate initialization
  // while permitting clean re-entry after `disposed` or `init-timeout`.
  if (existingCtrl?.ownerId === PATCH_OWNER_ID) {
    const diag = existingCtrl.getDiagnostics();
    if (!canReinitializeController(diag.status)) {
      _log("Reader controller already active; skipping duplicate initialization.");
      return;
    }
  }
  window.__CB_READER_CONTROLLER__ = createReaderController();
}

main();

function computeBionicGlyphs(glyphs: Glyph[]): SegmentDrawItem<Glyph>[] {
  return computeBionicGlyphsPure(
    glyphs,
    { isVerb, isNoun, isConjunction, isAdjective, isAdverb },
    {
      parsingOffset: window.__BIONIC_PARSING_OFFSET || 0,
      bionicRatio: window.__CB_THEME_MODE__
        ? window.__BIONIC_RATIO__
        : undefined,
    },
  );
}

function refresh() {
  try {
    PDFViewerApplication?.pdfViewer?.cleanup();
    PDFViewerApplication?.pdfViewer?.refresh();
  } catch (e) {
    _log("Refresh skipped or failed:", e);
  }
}

function _log(...args: unknown[]) {
  if (__env__ === "development") {
    console.log("[Colorful Bionic]", ...args);
  }
}
