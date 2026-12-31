import { wait } from "zotero-plugin-toolkit";
import { getString } from "../utils/locale";
import { getPref } from "../utils/prefs";
import {
  canReinitializeController,
  isForeignReaderController,
  PATCH_OWNER_ID,
} from "../reader/showTextPatch";
import { getReaderPDFViewWindows, isReadingModeActiveOnReader } from "../reader/views";
import {
  getThemeRuntime,
  resetThemeRuntimeForTeardown,
} from "../theme/runtime";
import {
  getLanguageRuntime,
  resetLanguageRuntimeForTeardown,
} from "./languageRuntime";
import { buildNativeBioPanel } from "../reader/bioPanel";

export { initReader, unInitReader, refreshReaders };

const scriptContent: Record<string, string> = {
  pdf: "",
  epub: "",
  snapshot: "",
};

interface CancellationToken {
  readonly aborted: boolean;
  abort: () => void;
}

function createCancellationToken(): CancellationToken {
  let aborted = false;
  return {
    get aborted() {
      return aborted;
    },
    abort() {
      aborted = true;
    },
  };
}

let readerInitialized = false;
let readerCancelToken: CancellationToken | null = null;
let toolbarEventHandler: ((event: any) => void) | null = null;
let unsubscribeLanguageChange: (() => void) | null = null;
const activeCloseMenuHandlers = new WeakMap<
  Document,
  (e: MouseEvent) => void
>();
const appearanceObservers = new WeakMap<Document, MutationObserver>();
const readerUnloadHooks = new WeakSet<object>();
const pendingRefreshTimers = new Map<
  Window,
  { timer: ReturnType<typeof setTimeout>; resolve: () => void }
>();

/**
 * Coalesce concurrent `pdfViewer.refresh()` requests for the same PDF iframe
 * window (e.g., `ThemeRuntime.onDidChange` + `bioPanel.onApplyAndRefresh` +
 * `onGermanReady`) into ONE repaint with the latest window prefs applied.
 * Prevents back-to-back render cancellations (`RenderingStates.RUNNING = 1`)
 * and stale intermediate repaints while keeping live edits instantaneous.
 */
function scheduleCoalescedViewerRefresh(
  reader: _ZoteroTypes.ReaderInstance,
  win: Window,
  applyBeforeRefresh?: (w: Window) => void,
): Promise<void> {
  if (readerCancelToken?.aborted || (win as { closed?: boolean }).closed) {
    return Promise.resolve();
  }
  if (applyBeforeRefresh) {
    applyBeforeRefresh(win);
  }
  const existing = pendingRefreshTimers.get(win);
  if (existing !== undefined) {
    clearTimeout(existing.timer);
    pendingRefreshTimers.delete(win);
    existing.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      pendingRefreshTimers.delete(win);
      if (readerCancelToken?.aborted || (win as { closed?: boolean }).closed) {
        resolve();
        return;
      }
      try {
        setWindowPrefs(reader, win);
        const maybePromise = win.PDFViewerApplication?.pdfViewer?.refresh?.();
        if (maybePromise && typeof (maybePromise as Promise<unknown>).then === "function") {
          void (maybePromise as Promise<unknown>).finally(resolve);
          return;
        }
      } catch {
        // ignore closed window / teardown race
      }
      resolve();
    }, 0);
    pendingRefreshTimers.set(win, { timer, resolve });
  });
}

function clearPendingRefreshTimers(): void {
  for (const entry of pendingRefreshTimers.values()) {
    clearTimeout(entry.timer);
    entry.resolve();
  }
  pendingRefreshTimers.clear();
}

function ensureReaderUnloadCleanup(reader: _ZoteroTypes.ReaderInstance): void {
  const outerWin = reader?._iframeWindow;
  if (!outerWin || readerUnloadHooks.has(outerWin)) {
    return;
  }
  readerUnloadHooks.add(outerWin);
  try {
    outerWin.addEventListener(
      "unload",
      () => {
        try {
          getLanguageRuntime().disposeReaderSession(reader);
          getThemeRuntime().clearReaderContext(reader);
        } catch {
          // ignore teardown errors
        }
      },
      { once: true },
    );
  } catch {
    // ignore if unavailable
  }
}

function ensureAppearanceObserver(
  reader: _ZoteroTypes.ReaderInstance,
  win: Window,
): void {
  const doc = win?.document;
  const docEl = doc?.documentElement;
  // In Zotero 10's bootstrap sandbox, global `MutationObserver` is `undefined`.
  // Prefer the chrome main window's `MutationObserver` to avoid cross-compartment
  // Xray issues when passing the options dict to `observe()`.
  const mainWin =
    typeof Zotero !== "undefined" ? (Zotero.getMainWindow?.() as any) : null;
  const MO: typeof MutationObserver | undefined =
    mainWin?.MutationObserver ??
    (win as unknown as { MutationObserver?: typeof MutationObserver })?.MutationObserver ??
    (typeof MutationObserver !== "undefined" ? MutationObserver : undefined);
  if (!doc || !docEl || appearanceObservers.has(doc) || !MO) {
    return;
  }
  const obs = new MO(() => {
    try {
      const prevAppearance = win.__CB_READER_APPEARANCE__;
      const nextAppearance = getThemeRuntime().detectReaderAppearance(reader, win);
      if (prevAppearance && prevAppearance === nextAppearance) {
        // Ignore unrelated style mutations (e.g. --viewer-container-height resize updates).
        return;
      }
      // Re-resolve appearance-specific palette with ZERO persistence writes!
      setWindowPrefs(reader, win);
      const bioButton = reader._iframeWindow?.document.querySelector(
        `.${addon.data.config.addonRef}-reader-button`,
      ) as HTMLButtonElement | null;
      if (bioButton) {
        updateReaderToolbarButton(bioButton, reader);
      }
      void scheduleCoalescedViewerRefresh(reader, win);
    } catch {
      // ignore teardown race
    }
  });
  obs.observe(docEl, { attributes: true, attributeFilter: ["data-color-scheme", "style"] });
  appearanceObservers.set(doc, obs);
}

function closeExistingBioMenu(doc: Document): boolean {
  const existingMenu = doc.querySelector(
    `.${addon.data.config.addonRef}-bio-menu`,
  );
  const existingHandler = activeCloseMenuHandlers.get(doc);
  if (existingHandler) {
    doc.removeEventListener("click", existingHandler);
    activeCloseMenuHandlers.delete(doc);
  }
  if (existingMenu) {
    existingMenu.remove();
    return true;
  }
  return false;
}

function isReadingModeActive(reader: _ZoteroTypes.ReaderInstance): boolean {
  return isReadingModeActiveOnReader(reader as any);
}

function initReader() {
  if (readerInitialized) {
    ztoolkit.log("阅读器监听已初始化，跳过重复注册");
    return;
  }
  readerInitialized = true;
  readerCancelToken = createCancellationToken();
  const signal = readerCancelToken;

  ztoolkit.log("初始化阅读器...");
  getThemeRuntime().init();

  if (unsubscribeLanguageChange) {
    unsubscribeLanguageChange();
  }
  unsubscribeLanguageChange = getLanguageRuntime().onDidChange((changedItemID) => {
    if (signal.aborted) return;
    const matching = Zotero.Reader._readers.filter(
      (r) => r.type === "pdf" && Number(r.itemID) === Number(changedItemID),
    );
    if (matching.length > 0) {
      void refreshReaders(matching);
    }
  });

  toolbarEventHandler = (event: any) => {
    if (signal.aborted) {
      return;
    }
    ztoolkit.log("正在处理renderToolbar事件...", event);
    void injectScript(event, signal);
    injectToolbarButton(event);
  };

  Zotero.Reader.registerEventListener(
    "renderToolbar",
    toolbarEventHandler,
    addon.data.config.addonID,
  );

  // 确保对已打开的 PDF 阅读器（含竖向分屏 secondaryView）应用脚本和工具栏按钮
  // Phase 3B R1: 插件初始化/重新启用时，不得根据当前主窗口集合猜测已有 Reader 的打开来源！
  ztoolkit.log("处理现有阅读器...", Zotero.Reader._readers.length);
  Zotero.Reader._readers.forEach(async (reader) => {
    if (signal.aborted || reader.type !== "pdf" || isReadingModeActive(reader)) {
      return;
    }
    getThemeRuntime().captureOpeningContextIfNew(reader, {
      allowPaneInference: false,
    });
    ztoolkit.log("注入脚本到现有阅读器...", reader.type);

    const wins = await waitForReaderPDFViewers(reader, signal);
    if (!wins.length || signal.aborted) {
      return;
    }
    wins.forEach((win) => setWindowPrefs(reader, win));
    await injectScript({ reader }, signal);
    if (signal.aborted) {
      return;
    }

    if (reader._iframeWindow && reader._iframeWindow.document) {
      const doc = reader._iframeWindow.document;
      const toolbar = doc.querySelector(".toolbar");
      if (toolbar) {
        ztoolkit.log("为现有阅读器添加工具栏按钮...");
        injectToolbarButton({
          reader,
          doc,
          append: (...elems) => {
            for (const elem of elems) {
              toolbar.appendChild(elem);
            }
          },
        });
      }
    }

    setTimeout(() => {
      if (!signal.aborted) {
        wins.forEach((win) => win.PDFViewerApplication?.pdfViewer?.refresh());
      }
    }, 200);
  });
}

function unInitReader() {
  readerCancelToken?.abort();
  readerCancelToken = null;
  clearPendingRefreshTimers();

  if (unsubscribeLanguageChange) {
    unsubscribeLanguageChange();
    unsubscribeLanguageChange = null;
  }

  if (toolbarEventHandler) {
    try {
      Zotero.Reader.unregisterEventListener(
        "renderToolbar",
        toolbarEventHandler,
      );
    } catch (e) {
      ztoolkit.log("注销 renderToolbar 监听失败:", e);
    }
    toolbarEventHandler = null;
  }
  readerInitialized = false;

  const ref = addon.data.config.addonRef;
  Zotero.Reader._readers.forEach((reader) => {
    if (reader.type !== "pdf") {
      return;
    }
    try {
      // Remove toolbar UI elements from outer reader iframe
      const outerDoc = reader._iframeWindow?.document;
      if (outerDoc) {
        closeExistingBioMenu(outerDoc);
        outerDoc
          .querySelectorAll(`.${ref}-reader-button`)
          .forEach((el) => el.remove());
      }

      // Dispose patch controller & clean up ALL PDF views (primary + split secondaryView)
      const viewWins = getReaderPDFViewWindows(reader as any, {
        requirePDFViewer: false,
      });
      for (const win of viewWins) {
        const obs = appearanceObservers.get(win.document);
        if (obs) {
          obs.disconnect();
          appearanceObservers.delete(win.document);
        }
        const foreignCtrl = isForeignReaderController(
          win.__CB_READER_CONTROLLER__,
          PATCH_OWNER_ID,
        );
        if (!foreignCtrl) {
          deleteWindowPrefs(win);
          if (win.__CB_READER_CONTROLLER__?.ownerId === PATCH_OWNER_ID) {
            win.__CB_READER_CONTROLLER__.dispose();
            delete win.__CB_READER_CONTROLLER__;
          }
          win.document.getElementById("bionic-reader")?.remove();
        }
        win.document.getElementById(`${ref}-reader-script`)?.remove();
        win.document.getElementById(`${ref}-reader-style`)?.remove();
      }
      getThemeRuntime().clearReaderContext(reader);
      getLanguageRuntime().disposeReaderSession(reader);
    } catch (e) {
      ztoolkit.log("卸载阅读器补丁时出错:", e);
    }
  });
  resetLanguageRuntimeForTeardown();
  resetThemeRuntimeForTeardown();
}

async function injectScriptIntoWindow(
  reader: _ZoteroTypes.ReaderInstance,
  win: Window,
  signal?: CancellationToken,
) {
  if (signal?.aborted) {
    return;
  }
  // Foreign conflict guard: never clobber window prefs or inject over another variant's controller.
  if (isForeignReaderController(win.__CB_READER_CONTROLLER__, PATCH_OWNER_ID)) {
    ztoolkit.log(
      `Foreign reader controller (${win.__CB_READER_CONTROLLER__?.ownerId ?? "unknown"}) active; skipping script injection.`,
    );
    return;
  }
  // 确保在注入脚本前设置窗口参数，让PDF加载时就能应用正确的设置
  setWindowPrefs(reader, win);
  ensureAppearanceObserver(reader, win);
  const doc = win.document;
  const type = reader.type;
  const ref = addon.data.config.addonRef;

  // Idempotency guard: skip re-injecting DOM nodes unless our prior controller
  // terminated cleanly (`disposed` or `init-timeout`).
  if (
    win.__CB_READER_CONTROLLER__?.ownerId === PATCH_OWNER_ID &&
    !canReinitializeController(
      win.__CB_READER_CONTROLLER__.getDiagnostics().status,
    )
  ) {
    win.PDFViewerApplication?.pdfViewer?.refresh();
    return;
  }

  // 添加Bio按钮菜单样式（避免重复插入）
  const styleId = `${ref}-reader-style`;
  if (!doc.getElementById(styleId)) {
    const bioMenuStyle = `
  .${ref}-reader-button {
    display: flex !important;
    align-items: center;
    justify-content: center;
    font-weight: bold;
    color: var(--fill-primary, #5c5c5c);
    height: 24px;
    min-width: 28px;
    width: auto;
    padding: 0 4px;
    margin: 0 2px;
    border-radius: 4px;
    background: transparent;
    cursor: pointer;
    position: relative;
    font-size: 12px;
  }
  .${ref}-reader-button:hover {
    background-color: var(--fill-quinary, rgba(0, 0, 0, 0.06));
  }
  .${ref}-bio-menu {
    z-index: 1000;
    min-width: 200px;
  }
  `;
    const styleElem = doc.createElement("style");
    styleElem.id = styleId;
    styleElem.textContent = bioMenuStyle;
    doc.head.appendChild(styleElem);
  }

  ztoolkit.log("Injecting reader script", type);
  if (!(type in scriptContent)) {
    ztoolkit.log("Unknown reader type", type);
    return;
  }
  if (!scriptContent[type]) {
    scriptContent[type] = await Zotero.File.getContentsFromURLAsync(
      `chrome://${ref}/content/scripts/reader/${type}.js`,
    );
  }
  if (signal?.aborted) {
    return;
  }

  const scriptId = `${ref}-reader-script`;
  doc.getElementById(scriptId)?.remove();
  const script = doc.createElement("script");
  script.id = scriptId;
  script.textContent = scriptContent[type];
  doc.head.appendChild(script);

  setTimeout(() => {
    if (!signal?.aborted) {
      win.PDFViewerApplication?.pdfViewer?.refresh();
    }
  }, 100);
}

async function injectScript(
  event: { reader: _ZoteroTypes.ReaderInstance },
  signal?: CancellationToken,
) {
  const { reader } = event;
  if (reader.type !== "pdf" || isReadingModeActive(reader)) {
    return;
  }
  const wins = await waitForReaderPDFViewers(reader, signal);
  if (!wins.length || signal?.aborted) {
    return;
  }
  for (const win of wins) {
    await injectScriptIntoWindow(reader, win, signal);
  }
}

function injectToolbarButton(event: {
  reader: _ZoteroTypes.ReaderInstance;
  doc: Document;
  append: (...elems: Node[]) => void;
}) {
  const { reader, doc, append } = event;

  ztoolkit.log("注入工具栏按钮...", reader.type, getPref("enableReaderToolbarButton"));

  if (reader.type !== "pdf") {
    ztoolkit.log("不是PDF阅读器，跳过工具栏按钮注入");
    return;
  }

  // 检查是否已经存在按钮，避免重复添加
  const existingButton = doc.querySelector(`.${addon.data.config.addonRef}-reader-button`);
  if (existingButton) {
    ztoolkit.log("工具栏按钮已存在，更新状态");
    updateReaderToolbarButton(existingButton as HTMLButtonElement, reader);
    return;
  }

  // Bio按钮 - 控制Bionic阅读模式
  if (getPref("enableReaderToolbarButton")) {
    ztoolkit.log("创建Bio按钮元素");
    const bioButton = ztoolkit.UI.createElement(doc, "button", {
      namespace: "html",
      classList: [
        "toolbar-button",
        `${addon.data.config.addonRef}-reader-button`,
      ],
      properties: {
        tabIndex: -1,
      },
      listeners: [
        {
          type: "click",
          listener: async (ev: Event) => {
            ev.preventDefault();
            ev.stopPropagation();

            // 关闭已有菜单并清理点击监听器
            if (closeExistingBioMenu(doc)) {
              return;
            }

            // 显示弹出菜单
            const button = ev.currentTarget as HTMLButtonElement;
            const rect = button.getBoundingClientRect();

            // 创建并显示设置菜单
            const menu = createBioOptionsMenu(doc, reader);
            menu.style.position = "fixed";

            // 使用当前阅读器 iframe 视口坐标（避免混用主窗口坐标系）
            const viewWin = doc.defaultView;
            const viewportWidth =
              viewWin?.innerWidth || doc.documentElement.clientWidth || 800;
            const viewportHeight =
              viewWin?.innerHeight || doc.documentElement.clientHeight || 600;

            const menuWidth = 316;
            const maxMenuHeight = 580;

            const preferredLeft = rect.left - menuWidth - 12;
            const clampedLeft = Math.max(
              10,
              Math.min(preferredLeft, Math.max(10, viewportWidth - menuWidth - 10)),
            );
            menu.style.left = `${clampedLeft}px`;
            menu.style.right = "auto";

            const bottomSpace = viewportHeight - rect.bottom;
            if (bottomSpace < maxMenuHeight && rect.top > bottomSpace) {
              menu.style.top = "auto";
              menu.style.bottom = `${Math.max(10, viewportHeight - rect.top + 4)}px`;
            } else {
              menu.style.bottom = "auto";
              menu.style.top = `${Math.max(10, rect.bottom + 4)}px`;
            }

            // 添加到DOM
            doc.body.appendChild(menu);

            // 添加全局点击事件来关闭菜单（记录句柄以便下次按钮点击时也能清理）
            const closeMenu = (e: MouseEvent) => {
              const target = e.target as Node | null;
              if (target && !menu.contains(target) && !button.contains(target)) {
                closeExistingBioMenu(doc);
              }
            };
            activeCloseMenuHandlers.set(doc, closeMenu);

            setTimeout(() => {
              if (activeCloseMenuHandlers.get(doc) === closeMenu) {
                doc.addEventListener("click", closeMenu);
              }
            }, 0);
          },
        },
      ],
      enableElementRecord: false,
    });
    ztoolkit.log("更新Bio按钮状态");
    updateReaderToolbarButton(bioButton, reader);
    ztoolkit.log("添加Bio按钮到工具栏");
    append(bioButton);
  } else {
    ztoolkit.log("Bio按钮已禁用，跳过添加");
  }
}

/**
 * Phase 3C — Native BIO Quick Panel wired directly to ThemeRuntimeManager.
 */
function createBioOptionsMenu(doc: Document, reader: _ZoteroTypes.ReaderInstance): HTMLElement {
  const runtime = getThemeRuntime();
  void syncReaderPDFViews(reader, (win) => {
    setWindowPrefs(reader, win);
    ensureAppearanceObserver(reader, win);
  });

  return buildNativeBioPanel(doc, reader, runtime, addon.data.config.addonRef, {
    languageRuntime: getLanguageRuntime(),
    onApplyAndRefresh: async () => {
      await syncReaderPDFViews(reader, (win) => {
        setWindowPrefs(reader, win);
      });
      const button = doc.querySelector(
        `.${addon.data.config.addonRef}-reader-button`,
      ) as HTMLButtonElement | null;
      if (button) {
        updateReaderToolbarButton(button, reader);
      }
    },
    onOpenPreferences: () => {
      try {
        const z = Zotero as unknown as { Utilities?: { Internal?: { openPreferences?: (id: string) => void } } };
        z.Utilities?.Internal?.openPreferences?.(addon.data.config.addonID);
      } catch {
        // ignore if unavailable (e.g. headless mode)
      }
    },
    onClose: () => {
      closeExistingBioMenu(doc);
    },
  });
}

function updateReaderToolbarButton(
  button: HTMLButtonElement,
  reader: _ZoteroTypes.ReaderInstance,
  enableBionicReader?: boolean,
) {
  if (!button) {
    return;
  }
  
  // 获取文档对象
  const doc = button.ownerDocument;
  
  // 获取当前有效主题状态（single source of truth via ThemeRuntime）
  const runtime = getThemeRuntime();
  const primaryWin =
    (reader as any)?._internalReader?._primaryView?._iframeWindow ??
    reader._iframeWindow ??
    null;
  const eff = runtime.resolveForReader(reader, primaryWin);
  const langSnap = getLanguageRuntime().getReaderSnapshot(reader);
  const bionicEnabled =
    (enableBionicReader !== undefined ? enableBionicReader : eff.masterEnabled) &&
    langSnap.effectiveLanguage !== "off";
  button.title = `Colorful Bionic — ${eff.themeDisplayName} | Language: ${langSnap.effectiveLanguage} (${langSnap.source})`;
  const verbsEnabled = eff.categories.verb.enabled;
  const nounsEnabled = eff.categories.noun.enabled;
  const conjunctionsEnabled = eff.categories.conjunction.enabled;
  const adjectivesEnabled = eff.categories.adjective.enabled;
  const adverbsEnabled = eff.categories.adverb.enabled;
  const punctuationEnabled = eff.punctuation.enabled;
  const punctuationBoldEnabled = eff.punctuation.bold;

  const verbColor = eff.palette.verb;
  const nounColor = eff.palette.noun;
  const conjunctionColor = eff.palette.conjunction;
  const adjectiveColor = eff.palette.adjective;
  const adverbColor = eff.palette.adverb;
  const punctuationColor = eff.palette.punctuation;
  
  // 创建按钮内容的容器（防裁切、适配深浅色）
  button.style.width = "auto";
  button.style.minWidth = "28px";
  button.style.padding = "0 6px";
  button.style.whiteSpace = "nowrap";
  button.style.flexShrink = "0";
  button.style.color = "var(--fill-primary, inherit)";

  const container = doc.createElement('div');
  container.style.display = 'flex';
  container.style.alignItems = 'center';
  container.style.gap = '1px';
  
  // 创建Bio文本
  const bioText = doc.createElement('span');
  bioText.textContent = bionicEnabled ? "BIO" : "bio";
  bioText.style.marginRight = '2px';
  container.appendChild(bioText);
  
  // 添加功能指示字母
  if (verbsEnabled) {
    const vIndicator = doc.createElement('span');
    vIndicator.textContent = 'V';
    vIndicator.style.color = verbColor;
    if (bionicEnabled) vIndicator.style.fontWeight = 'bold';
    container.appendChild(vIndicator);
  }
  
  if (nounsEnabled) {
    const nIndicator = doc.createElement('span');
    nIndicator.textContent = 'N';
    nIndicator.style.color = nounColor;
    if (bionicEnabled) nIndicator.style.fontWeight = 'bold';
    container.appendChild(nIndicator);
  }
  
  if (conjunctionsEnabled) {
    const cIndicator = doc.createElement('span');
    cIndicator.textContent = 'C';
    cIndicator.style.color = conjunctionColor;
    if (bionicEnabled) cIndicator.style.fontWeight = 'bold';
    container.appendChild(cIndicator);
  }
  
  if (adjectivesEnabled) {
    const aIndicator = doc.createElement('span');
    aIndicator.textContent = 'J';
    aIndicator.style.color = adjectiveColor;
    if (bionicEnabled && eff.bionic.ratio > 0) aIndicator.style.fontWeight = 'bold';
    container.appendChild(aIndicator);
  }

  if (adverbsEnabled) {
    const dIndicator = doc.createElement('span');
    dIndicator.textContent = 'R';
    dIndicator.style.color = adverbColor;
    if (bionicEnabled && eff.bionic.ratio > 0) dIndicator.style.fontWeight = 'bold';
    container.appendChild(dIndicator);
  }

  if (punctuationEnabled) {
    const pIndicator = doc.createElement('span');
    pIndicator.textContent = 'P';
    pIndicator.style.color = punctuationColor;
    if (punctuationBoldEnabled) pIndicator.style.fontWeight = 'bold';
    container.appendChild(pIndicator);
  }
  
  // 清空按钮内容并添加新内容
  button.textContent = '';
  button.appendChild(container);
  
  // 根据启用的高亮功能设置边框
  if (verbsEnabled || nounsEnabled || conjunctionsEnabled || punctuationEnabled || punctuationBoldEnabled) {
    button.style.borderWidth = "2px";
    
    // 根据启用的高亮类型设置不同的边框颜色
    if (verbsEnabled && nounsEnabled && conjunctionsEnabled && punctuationEnabled) {
      button.style.borderColor = "var(--fill-primary, #222)"; // 全部启用时，适配深浅色
    } else {
      const colors = [];
      if (verbsEnabled) colors.push(verbColor); // 动词颜色
      if (nounsEnabled) colors.push(nounColor); // 名词颜色
      if (conjunctionsEnabled) colors.push(conjunctionColor); // 连词颜色
      if (punctuationEnabled) colors.push(punctuationColor); // 标点颜色
      
      if (colors.length === 1) {
        button.style.borderImage = "none";
        button.style.borderColor = colors[0]; // 单种高亮时使用该颜色
      } else if (colors.length > 1) {
        // 多种高亮时使用渐变色
        button.style.borderImage = `linear-gradient(to right, ${colors.join(", ")}) 1`;
      }
    }
    
    // 当punctuationBold独立激活时也要有特殊样式
    if (punctuationBoldEnabled && !verbsEnabled && !nounsEnabled && !conjunctionsEnabled && !punctuationEnabled) {
      button.style.borderImage = "none";
      button.style.borderColor = "var(--fill-secondary, #666)";
    }
  } else {
    // 没有启用高亮功能，使用默认边框
    button.style.borderWidth = "1px";
    button.style.borderColor = "var(--color-border, #ccc)";
    button.style.borderImage = "none";
  }
}

async function waitForReaderPDFViewers(
  reader: _ZoteroTypes.ReaderInstance,
  signal?: CancellationToken,
): Promise<Window[]> {
  if (reader.type !== "pdf" || signal?.aborted || isReadingModeActive(reader)) {
    return [];
  }
  await wait.waitForReader(reader);
  if (signal?.aborted || isReadingModeActive(reader)) {
    return [];
  }
  await wait.waitUtilAsync(
    () =>
      Boolean(
        signal?.aborted || getReaderPDFViewWindows(reader as any).length > 0,
      ),
    100,
    10000,
  );
  if (signal?.aborted) {
    return [];
  }
  return getReaderPDFViewWindows(reader as any);
}

async function syncReaderPDFViews(
  reader: _ZoteroTypes.ReaderInstance,
  apply: (win: Window) => void,
): Promise<void> {
  // Fast path: apply synchronously on already-mounted PDF view windows so
  // `window.__BIONIC_*` and language flags never stay stale across awaits.
  const immediateWins = getReaderPDFViewWindows(reader as any);
  const wins =
    immediateWins.length > 0
      ? immediateWins
      : await waitForReaderPDFViewers(reader);
  await Promise.all(
    wins.map((win) => scheduleCoalescedViewerRefresh(reader, win, apply)),
  );
}

async function refreshReader(reader: _ZoteroTypes.ReaderInstance) {
  ztoolkit.log("刷新阅读器...", reader.type);
  const immediateWins = getReaderPDFViewWindows(reader as any);
  const wins =
    immediateWins.length > 0
      ? immediateWins
      : await waitForReaderPDFViewers(reader);
  if (!wins.length) {
    ztoolkit.log("找不到PDF查看器窗口");
    return;
  }

  // 同步并按需注入所有 PDF 视图（支持竖向分屏懒加载出现的 secondaryView）
  for (const win of wins) {
    if (isForeignReaderController(win.__CB_READER_CONTROLLER__, PATCH_OWNER_ID)) {
      ztoolkit.log(
        `Foreign reader controller (${win.__CB_READER_CONTROLLER__?.ownerId ?? "unknown"}) active; skipping refresh sync.`,
      );
      continue;
    }
    setWindowPrefs(reader, win);
    if (
      !win.__CB_READER_CONTROLLER__ ||
      (win.__CB_READER_CONTROLLER__.ownerId === PATCH_OWNER_ID &&
        canReinitializeController(
          win.__CB_READER_CONTROLLER__.getDiagnostics().status,
        ))
    ) {
      await injectScriptIntoWindow(reader, win, readerCancelToken ?? undefined);
    }
  }

  // 更新Bio按钮
  const bioButton = reader._iframeWindow?.document.querySelector(
    `.${addon.data.config.addonRef}-reader-button`,
  ) as HTMLButtonElement;

  if (bioButton) {
    ztoolkit.log("更新已存在的Bio按钮");
    updateReaderToolbarButton(bioButton, reader);
  } else {
    ztoolkit.log("Bio按钮不存在，尝试重新创建");
    if (reader._iframeWindow && getPref("enableReaderToolbarButton")) {
      const doc = reader._iframeWindow.document;
      const toolbar = doc.querySelector(".toolbar");
      if (toolbar) {
        injectToolbarButton({
          reader,
          doc,
          append: (...elems) => {
            for (const elem of elems) {
              toolbar.appendChild(elem);
            }
          },
        });
      }
    }
  }

  // 刷新全部 PDF 视图以应用最新设置（按窗口合并并发刷新请求）
  await Promise.all(
    wins.map((win) => scheduleCoalescedViewerRefresh(reader, win)),
  );
}

async function refreshReaders(readers?: _ZoteroTypes.ReaderInstance[]) {
  if (!readers) {
    readers = Zotero.Reader._readers;
  }
  await Promise.all(
    readers.map(async (reader) => {
      return await refreshReader(reader);
    }),
  );
}

function setWindowPrefs(reader: _ZoteroTypes.ReaderInstance, win: Window) {
  if (isForeignReaderController(win.__CB_READER_CONTROLLER__, PATCH_OWNER_ID)) {
    return;
  }
  // Single source of truth: resolve ThemeConfig ONCE per sync (never per glyph / showText!)
  getThemeRuntime().applyToWindow(reader, win);
  ensureAppearanceObserver(reader, win);
  ensureReaderUnloadCleanup(reader);

  // Language runtime: independent of ThemeConfig; never triggers German model reload on theme edits.
  getLanguageRuntime().applyToWindow(reader, win, () => {
    try {
      if (readerCancelToken?.aborted || (win as { closed?: boolean }).closed) {
        return;
      }
      // Re-apply latest ThemeConfig + LanguageState and coalesce with any pending edit refresh.
      void scheduleCoalescedViewerRefresh(reader, win);
    } catch {
      // ignore closed window race
    }
  });

  // Non-visual runtime rendering parameters
  win.__BIONIC_PARSING_OFFSET = Number(getPref("parsingOffset") || 0);
  win.__BIONIC_OPACITY_CONTRAST = Number(getPref("opacityContrast") || 1);
  win.__BIONIC_WEIGHT_CONTRAST = Number(getPref("weightContrast") || 1);
  win.__BIONIC_WEIGHT_OFFSET = Number(getPref("weightOffset") || 0);
}

function deleteWindowPrefs(win: Window) {
  delete win.__BIONIC_READER_ENABLED;
  delete win.__BIONIC_HIGHLIGHT_VERBS;
  delete win.__BIONIC_VERB_HIGHLIGHT_COLOR;
  delete win.__BIONIC_HIGHLIGHT_NOUNS;
  delete win.__BIONIC_NOUN_HIGHLIGHT_COLOR;
  delete win.__BIONIC_HIGHLIGHT_CONJUNCTIONS;
  delete win.__BIONIC_CONJUNCTION_HIGHLIGHT_COLOR;
  delete win.__BIONIC_HIGHLIGHT_ADJECTIVES;
  delete win.__BIONIC_ADJECTIVE_HIGHLIGHT_COLOR;
  delete win.__BIONIC_HIGHLIGHT_ADVERBS;
  delete win.__BIONIC_ADVERB_HIGHLIGHT_COLOR;
  delete win.__BIONIC_HIGHLIGHT_PUNCTUATION;
  delete win.__BIONIC_PUNCTUATION_HIGHLIGHT_COLOR;
  delete win.__BIONIC_PUNCTUATION_BOLD;
  delete win.__BIONIC_RATIO__;
  delete win.__CB_THEME_MODE__;
  delete win.__CB_EFFECTIVE_THEME_ID__;
  delete win.__CB_THEME_PROVENANCE__;
  delete win.__CB_OPENING_CONTEXT_SOURCE__;
  delete win.__CB_OPENING_CONTEXT_CONFIDENCE__;
  delete win.__CB_READER_APPEARANCE__;
  delete win.__CB_LANGUAGE_MODE__;
  delete win.__CB_EFFECTIVE_LANGUAGE__;
  delete win.__CB_LANGUAGE_SOURCE__;
  delete win.__CB_LANGUAGE_DETAIL__;
  delete win.__CB_LANGUAGE_EPOCH__;
  delete win.__CB_GERMAN_MODEL_READY__;
  delete win.__CB_GERMAN_MODEL_VERSION__;
  delete win.__CB_LANGUAGE_BRIDGE__;
  delete win.__BIONIC_PARSING_OFFSET;
  delete win.__BIONIC_OPACITY_CONTRAST;
  delete win.__BIONIC_WEIGHT_CONTRAST;
  delete win.__BIONIC_WEIGHT_OFFSET;
}
