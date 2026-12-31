import type { ShowTextPatchDiagnostics } from "./typings/pdfViewer";

export interface PatchedShowTextFn {
  (...args: unknown[]): unknown;
  __cbPatchOwner?: string;
  __cbOriginal?: (...args: unknown[]) => unknown;
}

export interface SegmentDrawItem<TGlyph> {
  glyphs: TGlyph[];
  isBold: boolean;
  isHighlightedVerb: boolean;
  isHighlightedNoun: boolean;
  isHighlightedConjunction: boolean;
  isHighlightedAdjective?: boolean;
  isHighlightedAdverb?: boolean;
  isPunctuation: boolean;
  isLightPunctuation: boolean;
  isHeavyPunctuation: boolean;
}

export interface PrepareDrawContext {
  gfx: unknown;
  opIdx: number | null;
}

export interface ShowTextPatchConfig<TGlyph, TComputedFont> {
  ownerId: string;
  maxPreDrawErrors?: number;
  needsProcessing: () => boolean;
  prepareDraw: (
    ctx: CanvasRenderingContext2D,
    glyphs: TGlyph[],
    context?: PrepareDrawContext,
  ) => {
    computedFont: TComputedFont;
    segments: SegmentDrawItem<TGlyph>[];
  };
  applySegmentStyle: (
    ctx: CanvasRenderingContext2D,
    segment: SegmentDrawItem<TGlyph>,
    computedFont: TComputedFont,
    savedFont: string,
  ) => boolean; // returns true if caller already rendered the segment (e.g. enlarged punctuation)
  scheduleNativeRecovery: () => void;
  log?: (...args: unknown[]) => void;
}

export type ControllerLifecycleStatus = ShowTextPatchDiagnostics["status"];

/**
 * Unique PDF.js patch/controller owner identity for Colorful-Bionic Multilingual.
 * Shared conflict-detection properties (`__CB_READER_CONTROLLER__`, `__cbPatchOwner`,
 * `__cbHookOwner`) remain common across variants so different editions detect each
 * other safely without clobbering or overwriting one another's hooks.
 */
export const PATCH_OWNER_ID = "colorful-bionic-multilingual:showText:v1";

/**
 * Returns true when `window.__CB_READER_CONTROLLER__` belongs to another variant/plugin
 * and has NOT been cleanly disposed. Callers must abort without overwriting, modifying
 * window prefs, or disposing the foreign controller.
 */
export function isForeignReaderController(
  controller:
    | {
        ownerId?: string;
        getDiagnostics?: () => { status?: ControllerLifecycleStatus };
      }
    | null
    | undefined,
  ownerId: string = PATCH_OWNER_ID,
): boolean {
  if (!controller || typeof controller !== "object") {
    return false;
  }
  if (controller.ownerId === ownerId) {
    return false;
  }
  try {
    const status = controller.getDiagnostics?.()?.status;
    return status !== "disposed";
  } catch {
    return true;
  }
}

/**
 * Single source of truth shared by `injectScript()` and `reader/pdf.ts` `main()`
 * deciding whether an existing controller handle may be replaced via a normal
 * reader entry point. Prevents duplicate initialization while `pending`,
 * `patched`, `tripped`, or refusing foreign patches, while allowing clean
 * re-initialization after `disposed` or `init-timeout`.
 */
export function canReinitializeController(
  status: ControllerLifecycleStatus,
): boolean {
  return status === "disposed" || status === "init-timeout";
}

export interface InstalledShowTextPatch {
  installed: boolean;
  reason: "patched" | "already-owned" | "foreign-patch-detected" | "missing-original";
  uninstall: () => boolean;
  getDiagnostics: () => ShowTextPatchDiagnostics;
  setTestFaultMode?: (mode: "none" | "pre-draw" | "partial-draw") => void;
}

/**
 * Heuristic check to avoid clobbering another plugin's monkey patch.
 * Native PDF.js CanvasGraphics.showText compiles to `showText(opIdx, glyphs) {`
 * or `function showText(...) {`.
 */
export function isLikelyNativeShowText(
  fn: unknown,
  prototypeObj: Record<string | number, unknown>,
  ownerId: string,
): boolean {
  if (typeof fn !== "function") {
    return false;
  }
  const tagged = fn as PatchedShowTextFn;
  if (tagged.__cbPatchOwner && tagged.__cbPatchOwner !== ownerId) {
    return false;
  }
  if (
    prototypeObj.__showTextPatched &&
    prototypeObj.__cbPatchOwner !== ownerId
  ) {
    return false;
  }
  if (
    "__original_showText" in prototypeObj ||
    "__original_showText" in (fn as unknown as Record<string, unknown>)
  ) {
    return false;
  }
  try {
    const src = Function.prototype.toString.call(fn).trimStart();
    return /^(?:async\s+)?(?:function\s+)?showText\s*\(/.test(src);
  } catch {
    return false;
  }
}

/**
 * Installs a fail-safe, ownership-tracked wrapper on `canvasGraphicsPrototype[opKey]`.
 *
 * Guarantees:
 * - Supports both PDF.js >= 5.7 `showText(opIdx, glyphs)` and legacy `showText(glyphs)`.
 * - Pre-draw errors (before any glyph draw call is attempted) safely fall back to
 *   `original_showText.apply(this, args)` because neither canvas nor `this.current.x/y` changed.
 * - Partial-draw errors (once any segment draw call has been attempted) NEVER invoke
 *   full `original_showText`; instead they restore Canvas state, trip the circuit breaker,
 *   and schedule a clean native PDF page refresh.
 * - Never overwrites a foreign plugin's patch.
 * - Uninstalls cleanly ONLY if our wrapper is still top-of-chain; otherwise degrades
 *   silently to zero-overhead transparent passthrough.
 */
export function installShowTextPatch<TGlyph, TComputedFont>(
  canvasGraphicsPrototype: Record<string | number, unknown>,
  opKey: string | number,
  options: ShowTextPatchConfig<TGlyph, TComputedFont>,
): InstalledShowTextPatch {
  const {
    ownerId,
    maxPreDrawErrors = 3,
    needsProcessing,
    prepareDraw,
    applySegmentStyle,
    scheduleNativeRecovery,
    log,
  } = options;

  const state: ShowTextPatchDiagnostics = {
    ownerId,
    status: "pending",
    active: false,
    tripped: false,
    tripReason: null,
    initTimedOut: false,
    initTimeoutReason: null,
    preDrawErrors: 0,
    partialDrawErrors: 0,
    recoveryCount: 0,
    drawCalls: 0,
    passthroughCalls: 0,
    detectedSignature: "unknown",
    hookedPagesCount: 0,
    preservedForeignHooks: 0,
    discoveredVia: null,
  };

  const hookState =
    typeof __CB_ENABLE_TEST_HOOKS__ !== "undefined" && __CB_ENABLE_TEST_HOOKS__
      ? { mode: "none" as "none" | "pre-draw" | "partial-draw" }
      : null;

  const existing = canvasGraphicsPrototype[opKey];
  if (typeof existing !== "function") {
    state.status = "disposed";
    return {
      installed: false,
      reason: "missing-original",
      uninstall: () => false,
      getDiagnostics: () => ({ ...state }),
      ...(typeof __CB_ENABLE_TEST_HOOKS__ !== "undefined" &&
      __CB_ENABLE_TEST_HOOKS__
        ? { setTestFaultMode: () => {} }
        : {}),
    };
  }

  const existingTagged = existing as PatchedShowTextFn;
  if (existingTagged.__cbPatchOwner === ownerId) {
    state.status = "patched";
    state.active = true;
    return {
      installed: true,
      reason: "already-owned",
      uninstall: () => false,
      getDiagnostics: () => ({ ...state }),
      ...(typeof __CB_ENABLE_TEST_HOOKS__ !== "undefined" &&
      __CB_ENABLE_TEST_HOOKS__
        ? {
            setTestFaultMode: (mode: "none" | "pre-draw" | "partial-draw") => {
              if (hookState) hookState.mode = mode;
            },
          }
        : {}),
    };
  }

  if (!isLikelyNativeShowText(existing, canvasGraphicsPrototype, ownerId)) {
    state.status = "aborted-foreign-patch";
    state.active = false;
    log?.(
      "Foreign showText patch detected on CanvasGraphics.prototype; aborting safely without overwriting.",
    );
    return {
      installed: false,
      reason: "foreign-patch-detected",
      uninstall: () => false,
      getDiagnostics: () => ({ ...state }),
      ...(typeof __CB_ENABLE_TEST_HOOKS__ !== "undefined" &&
      __CB_ENABLE_TEST_HOOKS__
        ? { setTestFaultMode: () => {} }
        : {}),
    };
  }

  const originalShowText = existing as (...args: unknown[]) => unknown;
  state.active = true;
  state.status = "patched";

  const tripCircuitBreaker = (reason: string, err?: unknown) => {
    state.tripped = true;
    state.status = "tripped";
    state.tripReason = reason;
    log?.("Fail-safe circuit breaker tripped:", reason, err);
  };

  const wrappedShowText: PatchedShowTextFn = function (
    this: { ctx?: CanvasRenderingContext2D },
    ...args: unknown[]
  ) {
    if (!state.active || state.tripped || !needsProcessing()) {
      state.passthroughCalls++;
      return originalShowText.apply(this, args);
    }

    // Validate PDF.js showText argument signature
    const isPdfJs57 =
      args.length >= 2 &&
      typeof args[0] === "number" &&
      Array.isArray(args[1]);
    const isLegacy = args.length === 1 && Array.isArray(args[0]);

    if (!isPdfJs57 && !isLegacy) {
      tripCircuitBreaker("unexpected-showText-signature");
      state.passthroughCalls++;
      return originalShowText.apply(this, args);
    }

    state.detectedSignature = isPdfJs57 ? "pdfjs-5.7-opIdx" : "legacy-glyphs";
    const glyphs = (isPdfJs57 ? args[1] : args[0]) as TGlyph[];
    const buildArgs = (segmentGlyphs: TGlyph[]): unknown[] =>
      isPdfJs57 ? [args[0], segmentGlyphs] : [segmentGlyphs];

    const ctx = this?.ctx;
    if (!ctx) {
      tripCircuitBreaker("missing-canvas-context");
      state.passthroughCalls++;
      return originalShowText.apply(this, args);
    }

    const savedFont = ctx.font;
    const savedOpacity = ctx.globalAlpha;
    const savedFillStyle = ctx.fillStyle;

    // --- PHASE A: Pre-draw preparation (0 glyphs painted, text matrix untouched) ---
    let computedFont: TComputedFont;
    let segments: SegmentDrawItem<TGlyph>[];
    try {
      if (
        typeof __CB_ENABLE_TEST_HOOKS__ !== "undefined" &&
        __CB_ENABLE_TEST_HOOKS__ &&
        hookState?.mode === "pre-draw"
      ) {
        throw new Error("Injected pre-draw test fault");
      }
      const prepared = prepareDraw(ctx, glyphs, {
        gfx: this,
        opIdx: isPdfJs57 ? (args[0] as number) : null,
      });
      computedFont = prepared.computedFont;
      segments = prepared.segments;
    } catch (err) {
      state.preDrawErrors++;
      log?.("Pre-draw error; falling back safely to original showText", err);
      if (state.preDrawErrors >= maxPreDrawErrors) {
        tripCircuitBreaker("pre-draw-error-threshold", err);
      }
      // Safe: canvas and PDF.js internal text cursor (current.x/y) have NOT moved.
      state.passthroughCalls++;
      return originalShowText.apply(this, args);
    }

    // --- PHASE B: Segmented drawing ---
    state.drawCalls++;
    let drawAttempted = false;
    let segmentsDrawn = 0;

    try {
      for (const seg of segments) {
        let ctxSaved = false;
        try {
          if (
            typeof __CB_ENABLE_TEST_HOOKS__ !== "undefined" &&
            __CB_ENABLE_TEST_HOOKS__ &&
            hookState?.mode === "partial-draw" &&
            segmentsDrawn >= 1
          ) {
            throw new Error("Injected partial-draw test fault");
          }
          ctx.save();
          ctxSaved = true;

          const handledExternally = applySegmentStyle(
            ctx,
            seg,
            computedFont,
            savedFont,
          );
          if (!handledExternally) {
            drawAttempted = true;
            originalShowText.apply(this, buildArgs(seg.glyphs));
            segmentsDrawn++;
          } else {
            // Enlarged punctuation style called draw inside callback (not used when callback only sets style)
            drawAttempted = true;
            originalShowText.apply(this, buildArgs(seg.glyphs));
            segmentsDrawn++;
          }
        } finally {
          if (ctxSaved) {
            // `ctx.restore()` restores font, globalAlpha, and fillStyle natively.
            // Re-assigning `ctx.fillStyle = savedFillStyle` after restore re-invokes
            // Zotero 10's dark-theme fillStyle setter on an already-transformed color,
            // causing bright/dark damped oscillation on heading & first-line words.
            ctx.restore();
          } else {
            ctx.font = savedFont;
            ctx.globalAlpha = savedOpacity;
            ctx.fillStyle = savedFillStyle;
          }
        }
      }
    } catch (err) {
      if (!drawAttempted && segmentsDrawn === 0) {
        // Failed before any glyph draw call was issued -> still safe to delegate full original_showText
        state.preDrawErrors++;
        log?.(
          "Pre-draw style error before first draw; falling back to original showText",
          err,
        );
        if (state.preDrawErrors >= maxPreDrawErrors) {
          tripCircuitBreaker("pre-draw-error-threshold", err);
        }
        state.passthroughCalls++;
        return originalShowText.apply(this, args);
      }

      // Partial-draw exception: some glyphs may already be painted and PDF.js current.x/y moved.
      // NEVER call full originalShowText here — trip circuit breaker and trigger clean native repaint!
      state.partialDrawErrors++;
      tripCircuitBreaker("partial-draw-error", err);
      state.recoveryCount++;
      try {
        scheduleNativeRecovery();
      } catch (recoveryErr) {
        log?.("Failed to schedule native recovery refresh:", recoveryErr);
      }
    }

    return undefined;
  };

  wrappedShowText.__cbPatchOwner = ownerId;
  wrappedShowText.__cbOriginal = originalShowText;

  canvasGraphicsPrototype[opKey] = wrappedShowText;
  canvasGraphicsPrototype.__cbPatchOwner = ownerId;
  canvasGraphicsPrototype.__showTextPatched = true;

  const uninstall = (): boolean => {
    state.active = false;
    state.status = "disposed";
    if (canvasGraphicsPrototype[opKey] === wrappedShowText) {
      canvasGraphicsPrototype[opKey] = originalShowText;
      if (canvasGraphicsPrototype.__cbPatchOwner === ownerId) {
        delete canvasGraphicsPrototype.__cbPatchOwner;
        delete canvasGraphicsPrototype.__showTextPatched;
      }
      return true;
    }
    // Another plugin wrapped on top of us; keep chain intact with state.active = false passthrough.
    log?.(
      "showText wrapper was wrapped by a subsequent plugin; staying in transparent passthrough mode.",
    );
    return false;
  };

  return {
    installed: true,
    reason: "patched",
    uninstall,
    getDiagnostics: () => ({ ...state }),
    ...(typeof __CB_ENABLE_TEST_HOOKS__ !== "undefined" &&
    __CB_ENABLE_TEST_HOOKS__
      ? {
          setTestFaultMode: (mode: "none" | "pre-draw" | "partial-draw") => {
            if (hookState) hookState.mode = mode;
          },
        }
      : {}),
  };
}
