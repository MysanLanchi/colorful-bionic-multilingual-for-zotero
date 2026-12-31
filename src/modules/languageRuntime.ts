/**
 * Phase 4C — Shared Language Runtime & German Model Singleton Bridge
 *
 * Lives in the Zotero bootstrap sandbox so:
 *   - ONE `GermanModelManager` singleton is shared across ALL open PDF Reader tabs & split views.
 *   - Pure English reading loads ZERO bytes of the German model (`loadAttempts === 0`).
 *   - Attachment-level language overrides are stored independently of Theme config and NEVER
 *     mutate Zotero bibliographic `language` metadata.
 *   - Stale async model loads or page-text callbacks cannot touch closed, switched, or
 *     disabled Readers.
 */
import {
  createDocumentLanguageAccumulator,
  isValidLanguageOverrideMode,
  resolveDocumentLanguage,
  type DocumentLanguageAccumulator,
  type EffectiveLanguage,
  type LanguageOverrideMode,
  type LanguageResolutionResult,
  type LanguageResolutionSource,
} from "../nlp/languageRouter";
import {
  DE_COMPROMISE_MODEL_VERSION,
  DeCompromiseGermanAdapter,
  GermanLanguageAdapter,
  type GermanModelManager,
  type GermanModelManagerStatus,
} from "../nlp/german";
import type { LanguageAdapter, LinguisticTokenResult } from "../nlp/types";
import { getPref, setPref } from "../utils/prefs";

export const ATTACHMENT_LANGUAGE_OVERRIDES_PREF_KEY = "attachmentLanguageOverrides";

export interface LanguagePrefStore {
  getRaw(): unknown;
  setRaw(val: string): void;
}

export interface LanguageRuntimeOptions {
  prefStore?: LanguagePrefStore;
  /** Optional custom developer extension hook to supply an alternate German `LanguageAdapter`. */
  createGermanAdapter?: () => LanguageAdapter;
  /** Optional custom `GermanModelManager` hook for developer-built perceptron adapters. */
  modelManager?: GermanModelManager;
  readMetadataLanguage?: (itemID: number) => string;
  log?: (...args: unknown[]) => void;
}

export interface ReaderLanguageSnapshot {
  itemID: number;
  overrideMode: LanguageOverrideMode;
  effectiveLanguage: EffectiveLanguage;
  source: LanguageResolutionSource;
  detail: string;
  metadataRaw: string;
  metadataConflict: boolean;
  mixedLanguageDetected: boolean;
  germanModelLoaded: boolean;
  germanModelLoading: boolean;
  germanModelFailed: boolean;
  germanLastError?: string;
}

export interface ReaderWindowLanguageBridge {
  reportPageText: (
    pageText: string,
    pageKey?: string,
    isComplete?: boolean,
  ) => {
    effectiveLanguage: EffectiveLanguage;
    source: LanguageResolutionSource;
    detail: string;
    changed: boolean;
    germanReady: boolean;
  };
  classifyGermanSentence: (sentence: string) => LinguisticTokenResult[];
  requestGermanInit: () => void;
  getGermanStatus: () => {
    loaded: boolean;
    loading: boolean;
    failed: boolean;
    loadAttempts: number;
    activeLeaseCount: number;
    lastError?: string;
    initMs?: number;
  };
}

interface ReaderLanguageSession {
  reader: object;
  itemID: number;
  epoch: number;
  accumulator: DocumentLanguageAccumulator;
  resolution: LanguageResolutionResult;
  germanAdapter: LanguageAdapter | null;
  initNotifyAttachedFor: LanguageAdapter | null;
  disposed: boolean;
  onGermanReadyByKey: Map<object, () => void>;
}

interface GeckoComponentsUtils {
  exportFunction?: <T extends Function>(fn: T, targetScope: object, opts?: { defineAs?: string }) => T;
  cloneInto?: <T>(obj: T, targetScope: object) => T;
}

function getGeckoCu(): GeckoComponentsUtils | null {
  try {
    const g = globalThis as {
      Cu?: GeckoComponentsUtils;
      Components?: { utils?: GeckoComponentsUtils };
    };
    return g.Cu ?? g.Components?.utils ?? null;
  } catch {
    return null;
  }
}

function cloneForWindow<T>(value: T, targetWin: Window): T {
  const cu = getGeckoCu();
  if (cu?.cloneInto && targetWin && typeof targetWin === "object") {
    try {
      return cu.cloneInto(value, targetWin);
    } catch {
      // fall through when same compartment or Node mock
    }
  }
  return value;
}

function defaultPrefStore(): LanguagePrefStore {
  return {
    getRaw: () => getPref(ATTACHMENT_LANGUAGE_OVERRIDES_PREF_KEY),
    setRaw: (val: string) => setPref(ATTACHMENT_LANGUAGE_OVERRIDES_PREF_KEY, val),
  };
}

function defaultReadMetadataLanguage(itemID: number): string {
  if (!Number.isInteger(itemID) || itemID <= 0) return "";
  try {
    const z = (globalThis as { Zotero?: any }).Zotero;
    const item = z?.Items?.get?.(itemID);
    if (!item) return "";
    // Read-only lookup: check parent bibliographic item first, then attachment itself.
    const parent = item.parentItem ?? (item.parentID ? z?.Items?.get?.(item.parentID) : null);
    const parentLang = parent?.getField?.("language");
    if (typeof parentLang === "string" && parentLang.trim()) {
      return parentLang.trim();
    }
    const selfLang = item.getField?.("language");
    if (typeof selfLang === "string" && selfLang.trim()) {
      return selfLang.trim();
    }
  } catch {
    // ignore read errors on detached/mock items
  }
  return "";
}

export class LanguageRuntimeManager {
  private readonly prefStore: LanguagePrefStore;
  private readonly readMetadataLanguage: (itemID: number) => string;
  private readonly createGermanAdapter: () => LanguageAdapter;
  private readonly log: (...args: unknown[]) => void;

  private readonly modelManager: GermanModelManager | null;
  private readonly sessions = new WeakMap<object, ReaderLanguageSession>();
  private readonly activeSessions = new Set<ReaderLanguageSession>();
  private readonly changeListeners = new Set<(itemID: number) => void>();
  private disposed = false;

  constructor(options: LanguageRuntimeOptions = {}) {
    this.prefStore = options.prefStore ?? defaultPrefStore();
    this.readMetadataLanguage = options.readMetadataLanguage ?? defaultReadMetadataLanguage;
    this.log = options.log ?? ((...args: unknown[]) => {
      try {
        (globalThis as { ztoolkit?: { log?: (...a: unknown[]) => void } }).ztoolkit?.log?.(
          "[LanguageRuntime]",
          ...args,
        );
      } catch {
        // ignore logging failure
      }
    });
    this.modelManager = options.modelManager ?? null;
    if (options.createGermanAdapter) {
      this.createGermanAdapter = options.createGermanAdapter;
    } else if (this.modelManager) {
      const mgr = this.modelManager;
      this.createGermanAdapter = () =>
        new GermanLanguageAdapter({
          modelManager: mgr,
          strategy: "B",
          releaseModelWhenIdle: false,
        });
    } else {
      this.createGermanAdapter = () => new DeCompromiseGermanAdapter();
    }
  }

  onDidChange(listener: (itemID: number) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private emitChange(itemID: number): void {
    for (const cb of this.changeListeners) {
      try {
        cb(itemID);
      } catch {
        // isolate listener errors
      }
    }
  }

  /**
   * Read attachment-level language overrides map without mutating corrupt JSON.
   * Rejects dangerous prototype keys (`__proto__`, `constructor`, `prototype`)
   * and uses a null-prototype dictionary to prevent prototype pollution.
   */
  private readOverridesMap(): { map: Record<string, LanguageOverrideMode>; corrupt: boolean } {
    const raw = this.prefStore.getRaw();
    if (raw === undefined || raw === null || raw === "") {
      return { map: Object.create(null) as Record<string, LanguageOverrideMode>, corrupt: false };
    }
    try {
      const parsed = JSON.parse(String(raw));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { map: Object.create(null) as Record<string, LanguageOverrideMode>, corrupt: true };
      }
      const clean: Record<string, LanguageOverrideMode> = Object.create(null);
      let hasDangerousKey = false;
      for (const k of Object.keys(parsed as Record<string, unknown>)) {
        if (k === "__proto__" || k === "constructor" || k === "prototype") {
          hasDangerousKey = true;
          continue;
        }
        if (!/^[1-9]\d*$/.test(k)) {
          continue;
        }
        const v = (parsed as Record<string, unknown>)[k];
        if (v === "en" || v === "de" || v === "off") {
          clean[k] = v;
        }
      }
      return { map: clean, corrupt: hasDangerousKey };
    } catch {
      return { map: Object.create(null) as Record<string, LanguageOverrideMode>, corrupt: true };
    }
  }

  /**
   * Get attachment-level override (`"auto"` if absent or corrupt). ZERO writes on read.
   */
  getAttachmentLanguageOverride(itemID: number): LanguageOverrideMode {
    if (!Number.isInteger(itemID) || itemID <= 0) return "auto";
    const { map } = this.readOverridesMap();
    const val = map[String(itemID)];
    return isValidLanguageOverrideMode(val) ? val : "auto";
  }

  /**
   * Persist an attachment-level override independently of Theme config.
   * Restoring `"auto"` deletes the entry cleanly. NEVER modifies Zotero item metadata.
   */
  setAttachmentLanguageOverride(itemID: number, mode: LanguageOverrideMode): boolean {
    if (!Number.isInteger(itemID) || itemID <= 0 || !isValidLanguageOverrideMode(mode)) {
      return false;
    }
    const { map, corrupt } = this.readOverridesMap();
    if (corrupt) {
      this.log("Preserving corrupt attachmentLanguageOverrides preference; refusing to overwrite.");
      return false;
    }
    const key = String(itemID);
    const prev = map[key] ?? "auto";
    if (prev === mode) {
      return true;
    }
    if (mode === "auto") {
      delete map[key];
    } else {
      map[key] = mode;
    }
    this.prefStore.setRaw(JSON.stringify(map));
    return true;
  }

  getModelManagerStatus(): GermanModelManagerStatus | null {
    return this.modelManager ? this.modelManager.getStatus() : null;
  }

  private getOrCreateSession(reader: any): ReaderLanguageSession {
    const itemID = Number(reader?.itemID ?? -1);
    let session = this.sessions.get(reader);
    if (session && !session.disposed && session.itemID === itemID) {
      return session;
    }
    if (session) {
      this.disposeReaderSession(reader);
    }

    const overrideMode = this.getAttachmentLanguageOverride(itemID);
    const metadataLanguage = this.readMetadataLanguage(itemID);
    const accumulator = createDocumentLanguageAccumulator();
    const resolution = resolveDocumentLanguage({
      overrideMode,
      metadataLanguage,
      accumulator,
    });

    session = {
      reader,
      itemID,
      epoch: 1,
      accumulator,
      resolution,
      germanAdapter: null,
      initNotifyAttachedFor: null,
      disposed: false,
      onGermanReadyByKey: new Map(),
    };
    this.sessions.set(reader, session);
    this.activeSessions.add(session);
    return session;
  }

  /**
   * Resolve and return the current language snapshot for a Reader (safe for BIO UI).
   * ZERO side effects, ZERO model loads.
   */
  getReaderSnapshot(reader: any): ReaderLanguageSnapshot {
    const session = this.getOrCreateSession(reader);
    const overrideMode = this.getAttachmentLanguageOverride(session.itemID);
    const metadataLanguage = this.readMetadataLanguage(session.itemID);
    session.resolution = resolveDocumentLanguage({
      overrideMode,
      metadataLanguage,
      accumulator: session.accumulator,
    });
    const mgrStatus = this.getModelManagerStatus();
    const adpHealth = session.germanAdapter?.getHealth();
    return {
      itemID: session.itemID,
      overrideMode: session.resolution.overrideMode,
      effectiveLanguage: session.resolution.effectiveLanguage,
      source: session.resolution.source,
      detail: session.resolution.detail,
      metadataRaw: session.resolution.metadata.raw,
      metadataConflict: session.resolution.metadataConflict,
      mixedLanguageDetected: session.resolution.mixedLanguageDetected,
      germanModelLoaded: Boolean(mgrStatus?.loaded || adpHealth?.ready),
      germanModelLoading: Boolean(mgrStatus?.loading || adpHealth?.status === "loading"),
      germanModelFailed: Boolean(mgrStatus?.failed || adpHealth?.failed),
      germanLastError: adpHealth?.lastError ?? mgrStatus?.lastError,
    };
  }

  /**
   * Update attachment-level language mode from BIO panel, advancing the session epoch
   * so any stale in-flight async work from the prior mode is immediately invalidated.
   */
  setReaderLanguageMode(reader: any, mode: LanguageOverrideMode): ReaderLanguageSnapshot {
    const session = this.getOrCreateSession(reader);
    this.setAttachmentLanguageOverride(session.itemID, mode);

    session.epoch++;
    if (mode === "auto") {
      // Preserve already-sampled document accumulator unless empty so restoring Auto resolves stably.
    }

    const metadataLanguage = this.readMetadataLanguage(session.itemID);
    session.resolution = resolveDocumentLanguage({
      overrideMode: mode,
      metadataLanguage,
      accumulator: session.accumulator,
    });

    // If switching away from German, release this Reader's German adapter lease cleanly.
    if (session.resolution.effectiveLanguage !== "de") {
      session.onGermanReadyByKey.clear();
      session.initNotifyAttachedFor = null;
      if (session.germanAdapter) {
        session.germanAdapter.dispose();
        session.germanAdapter = null;
      }
    }

    this.emitChange(session.itemID);
    return this.getReaderSnapshot(reader);
  }

  /**
   * Lazily initialize German NLP for `reader` ONLY when `effectiveLanguage === "de"`.
   * Coalesces concurrent requests, shares the singleton `GermanModelManager`, attaches
   * at most one completion fan-out per in-flight adapter initialization, and discards
   * completion callbacks if the Reader closes, switches language, or the plugin disables.
   */
  ensureGermanReadyForReader(
    reader: any,
    onReady?: () => void,
    callbackKey?: object,
  ): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    const session = this.getOrCreateSession(reader);
    if (session.disposed || session.resolution.effectiveLanguage !== "de") {
      return Promise.resolve(false);
    }

    if (onReady) {
      session.onGermanReadyByKey.set(callbackKey ?? onReady, onReady);
    }

    if (!session.germanAdapter || session.germanAdapter.getHealth().status === "disposed") {
      session.germanAdapter = this.createGermanAdapter();
      session.initNotifyAttachedFor = null;
    }

    const adapter = session.germanAdapter;
    if (adapter.isReady()) {
      session.onGermanReadyByKey.clear();
      session.initNotifyAttachedFor = null;
      return Promise.resolve(true);
    }

    const shouldNotify = session.initNotifyAttachedFor !== adapter;
    if (shouldNotify) {
      session.initNotifyAttachedFor = adapter;
    }
    const startEpoch = session.epoch;
    return adapter
      .init()
      .then(() => {
        if (
          this.disposed ||
          session.disposed ||
          session.epoch !== startEpoch ||
          session.resolution.effectiveLanguage !== "de" ||
          session.germanAdapter !== adapter ||
          !adapter.isReady()
        ) {
          if (shouldNotify && session.initNotifyAttachedFor === adapter) {
            session.initNotifyAttachedFor = null;
          }
          return false;
        }
        if (shouldNotify) {
          session.initNotifyAttachedFor = null;
          const callbacks = Array.from(session.onGermanReadyByKey.values());
          session.onGermanReadyByKey.clear();
          for (const cb of callbacks) {
            try {
              cb();
            } catch {
              // isolate refresh callback errors
            }
          }
        }
        return true;
      })
      .catch((err) => {
        if (shouldNotify && session.initNotifyAttachedFor === adapter) {
          session.initNotifyAttachedFor = null;
        }
        this.log("German model initialization failed; degrading safely to native PDF rendering:", err);
        return false;
      });
  }

  /**
   * Feed page text extracted by `PageTextPlanner` into the Reader's document-level router.
   * Bounded to the first 8 informative pages; O(1) thereafter.
   */
  reportPageTextForReader(
    reader: any,
    pageText: string,
    onGermanReady?: () => void,
    callbackKey?: object,
    meta?: { pageKey?: string; isComplete?: boolean },
  ): {
    effectiveLanguage: EffectiveLanguage;
    source: LanguageResolutionSource;
    detail: string;
    changed: boolean;
    germanReady: boolean;
  } {
    const session = this.getOrCreateSession(reader);
    if (session.disposed || this.disposed) {
      return {
        effectiveLanguage: "off",
        source: "native-fallback",
        detail: "Session disposed",
        changed: false,
        germanReady: false,
      };
    }

    const prevLang = session.resolution.effectiveLanguage;
    const prevSource = session.resolution.source;
    const overrideMode = this.getAttachmentLanguageOverride(session.itemID);
    const pageKey = meta?.pageKey;
    const existingForPage =
      pageKey && pageKey.trim().length > 0
        ? session.accumulator.pageSamples[pageKey.trim()]
        : undefined;
    const canSample =
      overrideMode === "auto" &&
      (session.accumulator.pagesSampled < 8 ||
        Boolean(existingForPage && !existingForPage.isComplete));

    if (canSample) {
      const metadataLanguage = this.readMetadataLanguage(session.itemID);
      session.resolution = resolveDocumentLanguage({
        overrideMode,
        metadataLanguage,
        textSample: pageText,
        pageKey,
        isComplete: meta?.isComplete,
        accumulator: session.accumulator,
      });
    }

    const nextLang = session.resolution.effectiveLanguage;
    const changed = nextLang !== prevLang || session.resolution.source !== prevSource;

    if (nextLang === "de" && !session.germanAdapter?.isReady()) {
      void this.ensureGermanReadyForReader(reader, onGermanReady, callbackKey);
    }

    return {
      effectiveLanguage: nextLang,
      source: session.resolution.source,
      detail: session.resolution.detail,
      changed,
      germanReady: Boolean(session.germanAdapter?.isReady()),
    };
  }

  /**
   * Synchronize language state & Xray-safe bridge onto a PDF viewer iframe `Window`.
   * Theme/color updates call this safely WITHOUT re-initializing the German model!
   */
  applyToWindow(
    reader: any,
    win: Window,
    onGermanReady?: () => void,
  ): ReaderLanguageSnapshot {
    const snap = this.getReaderSnapshot(reader);
    const session = this.getOrCreateSession(reader);

    win.__CB_LANGUAGE_MODE__ = snap.overrideMode;
    win.__CB_EFFECTIVE_LANGUAGE__ = snap.effectiveLanguage;
    win.__CB_LANGUAGE_SOURCE__ = snap.source;
    win.__CB_LANGUAGE_DETAIL__ = snap.detail;
    win.__CB_LANGUAGE_EPOCH__ = session.epoch;
    win.__CB_GERMAN_MODEL_READY__ = Boolean(session.germanAdapter?.isReady());
    win.__CB_GERMAN_MODEL_VERSION__ =
      session.germanAdapter?.modelVersion ??
      this.modelManager?.modelVersion ??
      DE_COMPROMISE_MODEL_VERSION;

    const onReadyWrapper = () => {
      if (this.disposed || session.disposed || session.resolution.effectiveLanguage !== "de") {
        return;
      }
      try {
        if ((win as { closed?: boolean }).closed) return;
        win.__CB_GERMAN_MODEL_READY__ = Boolean(session.germanAdapter?.isReady());
      } catch {
        return;
      }
      onGermanReady?.();
    };

    const reportPageTextImpl = (
      pageText: string,
      pageKey?: string,
      isComplete?: boolean,
    ) => {
      const res = this.reportPageTextForReader(reader, pageText, onReadyWrapper, win, {
        pageKey: typeof pageKey === "string" && pageKey.length > 0 ? pageKey : undefined,
        isComplete: typeof isComplete === "boolean" ? isComplete : undefined,
      });
      try {
        win.__CB_EFFECTIVE_LANGUAGE__ = res.effectiveLanguage;
        win.__CB_LANGUAGE_SOURCE__ = res.source;
        win.__CB_LANGUAGE_DETAIL__ = res.detail;
        win.__CB_GERMAN_MODEL_READY__ = res.germanReady;
      } catch {
        // ignore dead window
      }
      return cloneForWindow(res, win);
    };

    const classifyGermanSentenceImpl = (sentence: string): LinguisticTokenResult[] => {
      if (
        this.disposed ||
        session.disposed ||
        session.resolution.effectiveLanguage !== "de" ||
        !session.germanAdapter?.isReady()
      ) {
        return cloneForWindow([], win);
      }
      const tokens = session.germanAdapter.classifySentence(sentence);
      // Clone as plain array of plain objects for strict Gecko Xray safety
      const plain = tokens.map((t) => ({
        text: t.text,
        start: t.start,
        end: t.end,
        linguisticTag: t.linguisticTag,
        visualCategory: t.visualCategory,
        isSeparableParticle: t.isSeparableParticle,
      }));
      return cloneForWindow(plain, win);
    };

    const requestGermanInitImpl = () => {
      void this.ensureGermanReadyForReader(reader, onReadyWrapper, win);
    };

    const getGermanStatusImpl = () => {
      const st = this.getModelManagerStatus();
      const adp = session.germanAdapter?.getHealth();
      return cloneForWindow(
        {
          loaded: Boolean(st?.loaded || adp?.ready),
          loading: Boolean(st?.loading || adp?.status === "loading"),
          failed: Boolean(st?.failed || adp?.failed),
          loadAttempts: st?.loadAttempts ?? (adp?.ready ? 1 : 0),
          activeLeaseCount: st?.activeLeaseCount ?? (adp?.ready ? 1 : 0),
          lastError: adp?.lastError ?? st?.lastError,
          initMs: st?.lastMetrics?.totalInitMs ?? adp?.initLatencyMs,
        },
        win,
      );
    };

    const cu = getGeckoCu();
    if (cu?.exportFunction && cu?.cloneInto) {
      try {
        const bridgeObj = cu.cloneInto({}, win) as Record<string, unknown>;
        cu.exportFunction(reportPageTextImpl, bridgeObj, { defineAs: "reportPageText" });
        cu.exportFunction(classifyGermanSentenceImpl, bridgeObj, {
          defineAs: "classifyGermanSentence",
        });
        cu.exportFunction(requestGermanInitImpl, bridgeObj, {
          defineAs: "requestGermanInit",
        });
        cu.exportFunction(getGermanStatusImpl, bridgeObj, {
          defineAs: "getGermanStatus",
        });
        win.__CB_LANGUAGE_BRIDGE__ = bridgeObj as unknown as ReaderWindowLanguageBridge;
      } catch {
        win.__CB_LANGUAGE_BRIDGE__ = {
          reportPageText: reportPageTextImpl,
          classifyGermanSentence: classifyGermanSentenceImpl,
          requestGermanInit: requestGermanInitImpl,
          getGermanStatus: getGermanStatusImpl,
        };
      }
    } else {
      win.__CB_LANGUAGE_BRIDGE__ = {
        reportPageText: reportPageTextImpl,
        classifyGermanSentence: classifyGermanSentenceImpl,
        requestGermanInit: requestGermanInitImpl,
        getGermanStatus: getGermanStatusImpl,
      };
    }

    // Trigger on-demand German model load ONLY when effective language is already resolved to "de"
    if (snap.effectiveLanguage === "de" && !session.germanAdapter?.isReady()) {
      void this.ensureGermanReadyForReader(reader, onReadyWrapper, win);
    }

    return snap;
  }

  /**
   * Release a single Reader's session and German adapter lease cleanly.
   */
  disposeReaderSession(reader: any): void {
    const session = this.sessions.get(reader);
    if (!session) return;
    session.disposed = true;
    session.epoch++;
    session.onGermanReadyByKey.clear();
    if (session.germanAdapter) {
      session.germanAdapter.dispose();
      session.germanAdapter = null;
    }
    this.activeSessions.delete(session);
    this.sessions.delete(reader);
  }

  /**
   * Plugin shutdown / disable cleanup: invalidates ALL active sessions and disposes
   * the shared `GermanModelManager` so no stale async load can resurrect weights or UI.
   */
  disposeAll(): void {
    this.disposed = true;
    for (const session of Array.from(this.activeSessions)) {
      session.disposed = true;
      session.epoch++;
      session.onGermanReadyByKey.clear();
      if (session.germanAdapter) {
        session.germanAdapter.dispose();
        session.germanAdapter = null;
      }
    }
    this.activeSessions.clear();
    if (this.modelManager) {
      this.modelManager.dispose();
    }
    this.changeListeners.clear();
  }
}

let sharedLanguageRuntime: LanguageRuntimeManager | null = null;

export function getLanguageRuntime(): LanguageRuntimeManager {
  if (!sharedLanguageRuntime) {
    sharedLanguageRuntime = new LanguageRuntimeManager();
  }
  return sharedLanguageRuntime;
}

export function resetLanguageRuntimeForTeardown(): void {
  if (sharedLanguageRuntime) {
    sharedLanguageRuntime.disposeAll();
    sharedLanguageRuntime = null;
  }
}
