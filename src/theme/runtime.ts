/**
 * Phase 3B–3C — Single-Source-of-Truth Theme Runtime Manager
 *
 * Bridges the decoupled `src/theme/` layer with Zotero 10 Reader windows and
 * the native Preferences / BIO Quick Panel UI:
 *  - Loads `themeStorageV1` once and runs idempotent migration from legacy prefs
 *    using `Zotero.Prefs.prefHasUserValue` (never clobbering existing user choices).
 *  - Keeps fresh installs strictly sparse (`{ themeId: "academic" }`).
 *  - **Confirmed-only automatic context (Phase 3C §4.1–4.2):**
 *      Unconfirmed `ZoteroPane` selection heuristics are NOT auto-bound as
 *      confirmed opening context. Unknown origins safely fall back to Global
 *      (while still applying attachment-level overrides). Users may explicitly
 *      choose a **manual reading context** for the current session via the BIO panel.
 *  - **Recursive collection inheritance (Phase 3C §3):**
 *      `Global → Root ancestor → Intermediate ancestors → Opening collection → Attachment`
 *      with cycle protection, cross-library isolation, and Theme Selection Boundary
 *      at every layer.
 *  - **Theme CRUD + Reference Lifecycle + Safe Import/Export (Phase 3C §6).**
 *  - Resolves `EffectiveThemeConfig` ONCE per `(reader, appearance, stateRevision)`
 *    inside a `WeakMap` (never per glyph, never per `showText`, never traversing
 *    the collection tree on every draw call!).
 *  - Exposes `onDidChange` listener subscription so UI panels & open Readers stay
 *    in sync without bidirectional write loops or duplicate listeners.
 */
import { config } from "../../package.json";
import {
  THEME_SCHEMA_VERSION,
  createDefaultGlobalThemeConfig,
  type CollectionChainNode,
  type EditingScope,
  type EffectiveThemeConfig,
  type OpeningCollectionContext,
  type PosCategory,
  type ReaderAppearance,
  type ThemeDefinition,
  type ThemeScopeOverride,
  type ThemeStorageState,
  type VisualCategory,
} from "./schema";
import {
  ThemeRegistry,
  deleteCustomThemeWithPolicy,
  findThemeReferences,
  generateUniqueThemeId,
  type DeleteThemeReferencePolicy,
  type RegistryMutationResult,
  type ThemeReferenceReport,
} from "./registry";
import {
  OpeningContextTracker,
  buildCollectionAncestorChain,
  buildCollectionContextKey,
  getContextConfidence,
  parseCollectionContextKey,
  type CollectionLookupNode,
} from "./context";
import { resolveEffectiveThemeConfig } from "./resolver";
import {
  THEME_STORAGE_PREF_KEY,
  clearItemThemeOverride,
  loadThemeStorage,
  migrateLegacyPrefsToThemeStorage,
  saveThemeStorage,
  type RawPrefStore,
} from "./storage";
import {
  normalizeThemeHexColor,
  parseImportedTheme,
  serializeThemeForExport,
  validateBionicRatio,
} from "./validation";

export const PHASE3B_NEW_INSTALL_THEME_ID = "academic";

const LEGACY_KEYS_TO_CHECK = [
  "enableBionicReader",
  "highlightVerbs",
  "highlightNouns",
  "highlightConjunctions",
  "highlightPunctuation",
  "punctuationBold",
  "verbHighlightColor",
  "nounHighlightColor",
  "conjunctionHighlightColor",
  "punctuationHighlightColor",
  "parsingOffset",
  "bionicTemporaryData",
  "highlightData",
  "colorData",
];

function createZoteroRawPrefStore(): RawPrefStore {
  const prefix = config.prefsPrefix;
  const prefsAny = Zotero.Prefs as unknown as {
    prefHasUserValue?: (pref: string, global?: boolean) => boolean;
  };
  return {
    get: (key) => Zotero.Prefs.get(`${prefix}.${key}`, true),
    set: (key, value) => Zotero.Prefs.set(`${prefix}.${key}`, value, true),
    hasUserValue:
      typeof prefsAny.prefHasUserValue === "function"
        ? (key) => Boolean(prefsAny.prefHasUserValue!(`${prefix}.${key}`, true))
        : undefined,
  };
}

function hasAnyUserModifiedLegacyPref(store: RawPrefStore): boolean {
  for (const key of LEGACY_KEYS_TO_CHECK) {
    if (typeof store.hasUserValue === "function") {
      if (store.hasUserValue(key)) {
        return true;
      }
    } else {
      const v = store.get(key);
      if (
        (key === "bionicTemporaryData" || key === "highlightData" || key === "colorData") &&
        typeof v === "string" &&
        v.trim() &&
        v.trim() !== "{}"
      ) {
        return true;
      }
    }
  }
  return false;
}

export interface EligibleCollectionOption {
  contextKey: string;
  libraryID: number;
  libraryType: string;
  collectionKey: string;
  collectionID?: number;
  parentCollectionKey: string | null;
  displayName: string;
  displayPath: string;
}

export interface ThemeRuntimeDiagnostics {
  initialized: boolean;
  isNewInstallDefaultsApplied: boolean;
  storageStatus: string;
  migrationStatus: string;
  resolveCalls: number;
  storageWrites: number;
  lastDiagnostics: string[];
}

export type ScopeFieldKey =
  | "themeId"
  | "bionicRatio"
  | "masterEnabled"
  | "punctuation.enabled"
  | "punctuation.bold"
  | "punctuation.color.light"
  | "punctuation.color.dark"
  | `${PosCategory}.enabled`
  | `${PosCategory}.color.light`
  | `${PosCategory}.color.dark`;

export type CollectionLookupFn = (
  libraryID: number,
  libraryType: string,
  collectionKey: string,
) => CollectionLookupNode | null;

function defaultZoteroCollectionLookup(
  libraryID: number,
  libraryType: string,
  collectionKey: string,
): CollectionLookupNode | null {
  if (typeof Zotero === "undefined" || !Zotero.Collections?.getByLibraryAndKey) {
    return null;
  }
  try {
    const col = Zotero.Collections.getByLibraryAndKey(libraryID, collectionKey);
    if (!col || col.deleted) return null;
    const lib = Zotero.Libraries?.get?.(col.libraryID) as any;
    const actualType = String(lib?.libraryType || libraryType || "user").toLowerCase();
    return {
      libraryType: actualType,
      libraryID: col.libraryID,
      collectionKey: col.key,
      parentCollectionKey: typeof col.parentKey === "string" ? col.parentKey : null,
      displayName: typeof col.name === "string" ? col.name : col.key,
    };
  } catch {
    return null;
  }
}

export class ThemeRuntimeManager {
  private readonly store: RawPrefStore;
  private state: ThemeStorageState;
  private registry: ThemeRegistry;
  private readonly contextTracker = new OpeningContextTracker();
  private readonly seenReaders = new WeakSet<object>();
  private readonly cachedEffectiveByWin = new WeakMap<
    object,
    { key: string; config: EffectiveThemeConfig }
  >();
  private readonly cachedChainByCtx = new Map<
    string,
    { rev: number; nodes: CollectionChainNode[]; warnings: string[] }
  >();
  private readonly changeListeners = new Set<() => void>();
  private collectionLookup: CollectionLookupFn = defaultZoteroCollectionLookup;
  private stateRevision = 0;

  private initialized = false;
  private isNewInstallDefaultsApplied = false;
  private storageStatus = "uninitialized";
  private migrationStatus = "none";
  private resolveCalls = 0;
  private storageWrites = 0;
  private lastDiagnostics: string[] = [];

  constructor(store?: RawPrefStore, options?: { collectionLookup?: CollectionLookupFn }) {
    this.store = store ?? createZoteroRawPrefStore();
    if (options?.collectionLookup) {
      this.collectionLookup = options.collectionLookup;
    }
    const loaded = loadThemeStorage(this.store, THEME_STORAGE_PREF_KEY);
    this.state = loaded.state;
    this.registry = loaded.registry;
    this.storageStatus = loaded.status;
    this.lastDiagnostics = [...loaded.diagnostics];
  }

  /**
   * Optional test/host injection for collection hierarchy lookup (never mutates Zotero DB).
   */
  setCollectionLookup(fn: CollectionLookupFn): void {
    this.collectionLookup = fn;
    this.invalidateHierarchyCache();
  }

  invalidateHierarchyCache(): void {
    this.cachedChainByCtx.clear();
    this.stateRevision++;
  }

  onDidChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private emitChange(): void {
    for (const fn of this.changeListeners) {
      try {
        fn();
      } catch {
        // isolate subscriber errors
      }
    }
  }

  init(): ThemeRuntimeDiagnostics {
    if (this.initialized) {
      return this.getDiagnostics();
    }
    this.initialized = true;

    const initialLoad = loadThemeStorage(this.store, THEME_STORAGE_PREF_KEY);
    this.storageStatus = initialLoad.status;
    this.lastDiagnostics = [...initialLoad.diagnostics];

    if (initialLoad.status === "empty") {
      if (hasAnyUserModifiedLegacyPref(this.store)) {
        const mig = migrateLegacyPrefsToThemeStorage(this.store, THEME_STORAGE_PREF_KEY);
        this.migrationStatus = mig.status;
        this.lastDiagnostics.push(...mig.diagnostics);
        if (mig.wrote) this.storageWrites++;
        const reloaded = loadThemeStorage(this.store, THEME_STORAGE_PREF_KEY);
        this.state = reloaded.state;
        this.registry = reloaded.registry;
        this.storageStatus = reloaded.status;
      } else {
        // Brand-new install: purely SPARSE `{ themeId: "academic" }`.
        // All 5 built-in themes own their own defaults (`N/V/C ON, ADJ/ADV/Punct OFF, ratio=0.5`).
        this.state = {
          schemaVersion: initialLoad.state.schemaVersion,
          global: createDefaultGlobalThemeConfig(),
          customThemes: [],
          collections: {},
          items: {},
        };
        this.registry = new ThemeRegistry();
        saveThemeStorage(this.store, this.state, THEME_STORAGE_PREF_KEY);
        this.storageWrites++;
        this.isNewInstallDefaultsApplied = true;
        this.migrationStatus = "new-install-sparse-academic";
        this.storageStatus = "ok";
      }
    } else if (initialLoad.status === "ok") {
      this.state = initialLoad.state;
      this.registry = initialLoad.registry;
      this.migrationStatus = initialLoad.state.migration?.migratedFromLegacy
        ? "already-migrated"
        : "existing-v1";
    } else {
      // Corrupt JSON or unknown schemaVersion: keep raw untouched, run with safe in-memory defaults
      this.state = initialLoad.state;
      this.registry = initialLoad.registry;
      this.migrationStatus = `skipped-${initialLoad.status}`;
    }

    this.stateRevision++;
    this.cachedChainByCtx.clear();
    return this.getDiagnostics();
  }

  getDiagnostics(): ThemeRuntimeDiagnostics {
    return {
      initialized: this.initialized,
      isNewInstallDefaultsApplied: this.isNewInstallDefaultsApplied,
      storageStatus: this.storageStatus,
      migrationStatus: this.migrationStatus,
      resolveCalls: this.resolveCalls,
      storageWrites: this.storageWrites,
      lastDiagnostics: [...this.lastDiagnostics],
    };
  }

  getState(): Readonly<ThemeStorageState> {
    return this.state;
  }

  getRegistry(): ThemeRegistry {
    return this.registry;
  }

  // ===========================================================================
  // Opening Context & Manual Reading Context (Phase 3C §4)
  // ===========================================================================

  /**
   * Capture opening collection context ONCE when a brand-new Reader instance is seen.
   *
   * Phase 3C reliability rule (§4.1–4.2):
   * - ONLY confirmed origin (`source: "explicit-api"`) or explicit user choice
   *   (`source: "manual"`) is bound as active reading context.
   * - Unconfirmed `pane-selection` / `pane-selection-inferred` heuristics are NOT
   *   auto-bound — unknown origins cleanly fall back to Global (`null`).
   * - Existing/reused tabs keep their established context until the user explicitly
   *   selects a different manual reading context.
   * - NEVER monkey-patches `Zotero.Reader.open`.
   */
  captureOpeningContextIfNew(
    reader: any,
    options?: {
      explicitContext?: OpeningCollectionContext | null;
      allowPaneInference?: boolean;
    },
  ): OpeningCollectionContext | null {
    if (!reader || typeof reader !== "object") {
      return null;
    }
    const tabID = typeof reader.tabID === "string" ? reader.tabID : null;
    const itemID = Number(reader.itemID ?? -1);

    if (this.seenReaders.has(reader)) {
      return this.contextTracker.getContext(reader, tabID, (ctx) =>
        this.isContextValidForItem(ctx, itemID),
      );
    }
    this.seenReaders.add(reader);

    if (options && "explicitContext" in options) {
      const ctx = options.explicitContext ?? null;
      if (ctx && (ctx.source === "explicit-api" || ctx.source === "manual")) {
        if (this.isContextValidForItem(ctx, itemID)) {
          this.contextTracker.setContext(reader, tabID, ctx);
          return ctx;
        }
      }
      // Explicitly reject unconfirmed or invalid context on auto-capture
      this.contextTracker.setContext(reader, tabID, null);
      return null;
    }

    // Without a confirmed Zotero opening API origin, unknown opens ALWAYS fall back
    // to Global (`null`). Users may manually select a collection context in the BIO panel!
    this.contextTracker.setContext(reader, tabID, null);
    return null;
  }

  /**
   * Manually set the reading context for the current Reader session ONLY.
   * Strictly:
   * - Does NOT modify item collection membership.
   * - Does NOT modify any collection theme.
   * - Does NOT create an attachment override.
   * - Does NOT persist permanently across Reader close.
   * - Rejects invalid/deleted/non-member collections safely.
   */
  setManualCollectionContext(
    reader: any,
    contextKey: string | null,
  ): { ok: boolean; context: OpeningCollectionContext | null; reason?: string } {
    if (!reader || typeof reader !== "object") {
      return { ok: false, context: null, reason: "invalid-reader" };
    }
    const tabID = typeof reader.tabID === "string" ? reader.tabID : null;
    const itemID = Number(reader.itemID ?? -1);
    this.seenReaders.add(reader);

    if (contextKey === null || contextKey === "") {
      this.contextTracker.setContext(reader, tabID, null);
      this.cachedChainByCtx.clear();
      this.emitChange();
      return { ok: true, context: null };
    }

    const parsed = parseCollectionContextKey(contextKey);
    if (!parsed) {
      return { ok: false, context: null, reason: "invalid-context-key" };
    }

    const node = this.collectionLookup(
      parsed.libraryID,
      parsed.libraryType,
      parsed.collectionKey,
    );
    const candidate: OpeningCollectionContext = {
      contextKey,
      libraryID: parsed.libraryID,
      libraryType: parsed.libraryType,
      collectionKey: parsed.collectionKey,
      parentCollectionKey: node?.parentCollectionKey ?? null,
      displayName: node?.displayName ?? parsed.collectionKey,
      capturedAt: Date.now(),
      source: "manual",
    };

    if (!this.isContextValidForItem(candidate, itemID)) {
      return { ok: false, context: null, reason: "collection-ineligible-or-deleted" };
    }

    // Build friendly nested display path
    const { chain } = buildCollectionAncestorChain(candidate, this.collectionLookup);
    candidate.displayPath =
      chain.map((n) => n.displayName ?? n.collectionKey).join(" / ") ||
      candidate.displayName;

    this.contextTracker.setContext(reader, tabID, candidate);
    this.cachedChainByCtx.clear();
    this.emitChange();
    return { ok: true, context: candidate };
  }

  /**
   * List live collections that this attachment (or its bibliographic parent)
   * actually belongs to, with nested hierarchy display paths. Strictly read-only.
   */
  listEligibleCollectionsForAttachment(attachmentItemID: number): EligibleCollectionOption[] {
    if (!Number.isInteger(attachmentItemID) || attachmentItemID <= 0) {
      return [];
    }
    if (typeof Zotero === "undefined" || !Zotero.Items?.get || !Zotero.Collections?.get) {
      return [];
    }
    try {
      const item = Zotero.Items.get(attachmentItemID);
      if (!item) return [];
      const topLevel = Zotero.Items.getTopLevel?.([item])?.[0] ?? item;
      const colIds: number[] = Array.from(
        new Set([...(topLevel?.getCollections?.() ?? []), ...(item?.getCollections?.() ?? [])]),
      );
      const results: EligibleCollectionOption[] = [];
      for (const colId of colIds) {
        const col = Zotero.Collections.get(colId);
        if (!col || col.deleted || !col.key || !col.libraryID) continue;
        const lib = Zotero.Libraries?.get?.(col.libraryID) as any;
        const libType = String(lib?.libraryType || "user").toLowerCase();
        const contextKey = buildCollectionContextKey(libType, col.libraryID, col.key);
        if (!contextKey) continue;
        const tempCtx: OpeningCollectionContext = {
          contextKey,
          libraryID: col.libraryID,
          libraryType: libType,
          collectionKey: col.key,
          collectionID: col.id,
          parentCollectionKey: typeof col.parentKey === "string" ? col.parentKey : null,
          displayName: col.name,
          capturedAt: 0,
          source: "manual",
        };
        const { chain } = buildCollectionAncestorChain(tempCtx, this.collectionLookup);
        const displayPath =
          chain.map((n) => n.displayName ?? n.collectionKey).join(" / ") || col.name;
        results.push({
          contextKey,
          libraryID: col.libraryID,
          libraryType: libType,
          collectionKey: col.key,
          collectionID: col.id,
          parentCollectionKey: typeof col.parentKey === "string" ? col.parentKey : null,
          displayName: col.name,
          displayPath,
        });
      }
      results.sort((a, b) => a.displayPath.localeCompare(b.displayPath));
      return results;
    } catch {
      return [];
    }
  }

  /**
   * Resolve all known collections stored in `state.collections` for reference labeling.
   */
  getCollectionDisplayLabel(contextKey: string): string {
    const parsed = parseCollectionContextKey(contextKey);
    if (!parsed) return contextKey;
    const node = this.collectionLookup(
      parsed.libraryID,
      parsed.libraryType,
      parsed.collectionKey,
    );
    return node?.displayName ?? parsed.collectionKey;
  }

  getOpeningContext(reader: any): OpeningCollectionContext | null {
    if (!reader || typeof reader !== "object") return null;
    const tabID = typeof reader.tabID === "string" ? reader.tabID : null;
    const itemID = Number(reader.itemID ?? -1);
    return this.contextTracker.getContext(reader, tabID, (ctx) =>
      this.isContextValidForItem(ctx, itemID),
    );
  }

  getOpeningContextConfidence(
    reader: any,
  ): "confirmed" | "manual" | "inferred-heuristic" | "none" {
    return getContextConfidence(this.getOpeningContext(reader));
  }

  clearReaderContext(reader: any): void {
    if (!reader || typeof reader !== "object") return;
    const tabID = typeof reader.tabID === "string" ? reader.tabID : null;
    this.contextTracker.clearReader(reader, tabID);
  }

  /**
   * Independent Check 1: Does the target collection still exist (not deleted)?
   */
  isCollectionLive(ctx: OpeningCollectionContext): boolean {
    const parsed = parseCollectionContextKey(ctx.contextKey);
    if (!parsed) return false;
    if (this.collectionLookup !== defaultZoteroCollectionLookup) {
      return Boolean(
        this.collectionLookup(parsed.libraryID, parsed.libraryType, parsed.collectionKey),
      );
    }
    if (typeof Zotero === "undefined" || !Zotero.Collections?.getByLibraryAndKey) {
      return true;
    }
    try {
      const col = Zotero.Collections.getByLibraryAndKey(
        parsed.libraryID,
        parsed.collectionKey,
      );
      return Boolean(col && !col.deleted);
    } catch {
      return false;
    }
  }

  /**
   * Independent Check 2: Is the attachment (or its parent bibliographic item) still
   * a member of that live collection?
   */
  isItemMemberOfCollection(ctx: OpeningCollectionContext, attachmentItemID: number): boolean {
    if (!Number.isInteger(attachmentItemID) || attachmentItemID <= 0) {
      return true;
    }
    if (typeof Zotero === "undefined" || !Zotero.Items?.get || !Zotero.Collections?.getByLibraryAndKey) {
      return true;
    }
    const parsed = parseCollectionContextKey(ctx.contextKey);
    if (!parsed) return false;
    try {
      const col = Zotero.Collections.getByLibraryAndKey(parsed.libraryID, parsed.collectionKey);
      if (!col || col.deleted) return false;
      const item = Zotero.Items.get(attachmentItemID);
      if (!item) return false;
      const topLevel = Zotero.Items.getTopLevel?.([item])?.[0] ?? item;
      const cols: number[] = [
        ...(topLevel?.getCollections?.() ?? []),
        ...(item?.getCollections?.() ?? []),
      ];
      return cols.includes(col.id);
    } catch {
      return false;
    }
  }

  private isContextValidForItem(ctx: OpeningCollectionContext, attachmentItemID: number): boolean {
    return (
      this.isCollectionLive(ctx) &&
      this.isItemMemberOfCollection(ctx, attachmentItemID)
    );
  }

  private getResolvedCollectionChain(ctx: OpeningCollectionContext): {
    nodes: CollectionChainNode[];
    warnings: string[];
  } {
    const cached = this.cachedChainByCtx.get(ctx.contextKey);
    if (cached && cached.rev === this.stateRevision) {
      return cached;
    }
    const { chain, warnings } = buildCollectionAncestorChain(ctx, this.collectionLookup);
    const nodes: CollectionChainNode[] = chain.map((n, idx) => {
      const ck =
        buildCollectionContextKey(n.libraryType, n.libraryID, n.collectionKey) ??
        ctx.contextKey;
      const ov = Object.prototype.hasOwnProperty.call(this.state.collections, ck)
        ? this.state.collections[ck]
        : null;
      return {
        contextKey: ck,
        collectionKey: n.collectionKey,
        displayName: n.displayName ?? n.collectionKey,
        override: ov ?? null,
        isOpeningCollection: idx === chain.length - 1,
      };
    });
    const entry = { rev: this.stateRevision, nodes, warnings };
    this.cachedChainByCtx.set(ctx.contextKey, entry);
    return entry;
  }

  // ===========================================================================
  // Appearance Detection (Zotero 10.0.11 empirical priority order)
  // ===========================================================================

  detectReaderAppearance(reader: any, viewWin: Window | null): ReaderAppearance {
    try {
      const docEl =
        viewWin?.document?.documentElement ??
        reader?._internalReader?._primaryView?._iframeWindow?.document?.documentElement ??
        null;

      // 1. Authoritative PDF page theme background CSS variable (set by Zotero 10 Reader)
      const bgVar = (docEl?.style?.getPropertyValue?.("--background-color") ?? "").trim();
      const hexMatch = bgVar.match(/^#([0-9a-fA-F]{6})$/);
      if (hexMatch) {
        const hex = hexMatch[1];
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        return luma < 140 ? "dark" : "light";
      }

      // 2. Zotero 10 `_internalReader._state.darkTheme` object vs null
      const irState = reader?._internalReader?._state;
      if (irState && typeof irState === "object" && "darkTheme" in irState) {
        if (irState.darkTheme && typeof irState.darkTheme === "object") return "dark";
        if (irState.darkTheme === null) return "light";
      }

      // 3. Fallback: `data-color-scheme` attribute (legacy / synthetic test windows)
      const attr =
        docEl?.getAttribute?.("data-color-scheme") ??
        irState?.colorScheme ??
        null;
      if (attr === "dark") return "dark";
      if (attr === "light") return "light";
    } catch {
      // ignore and fall back safely
    }
    return "light";
  }

  // ===========================================================================
  // Cached Resolution (NEVER parses JSON or walks trees per showText / glyph!)
  // ===========================================================================

  resolveForReader(
    reader: any,
    viewWin: Window | null,
    overrideAppearance?: ReaderAppearance,
  ): EffectiveThemeConfig {
    if (!this.initialized) {
      this.init();
    }
    const itemID = Number(reader?.itemID ?? -1);
    const ctx = this.captureOpeningContextIfNew(reader);
    const appearance = overrideAppearance ?? this.detectReaderAppearance(reader, viewWin);
    const itemKey = Number.isInteger(itemID) && itemID > 0 ? String(itemID) : null;
    const cacheKey = `${this.stateRevision}|${itemKey ?? "none"}|${ctx?.contextKey ?? "global"}|${ctx?.source ?? "none"}|${appearance}`;

    if (!overrideAppearance && viewWin && typeof viewWin === "object") {
      const cached = this.cachedEffectiveByWin.get(viewWin);
      if (cached && cached.key === cacheKey) {
        return cached.config;
      }
    }

    const chainResult = ctx ? this.getResolvedCollectionChain(ctx) : null;
    const effective = resolveEffectiveThemeConfig({
      registry: this.registry,
      globalConfig: this.state.global,
      openingContext: ctx,
      collectionChain: chainResult?.nodes,
      collectionOverrides: this.state.collections,
      itemOverride: itemKey ? this.state.items[itemKey] : null,
      readerAppearance: appearance,
      isCollectionValid: (c) => this.isContextValidForItem(c, itemID),
    });
    if (chainResult?.warnings.length) {
      effective.warnings.push(...chainResult.warnings);
    }
    this.resolveCalls++;

    if (!overrideAppearance && viewWin && typeof viewWin === "object") {
      this.cachedEffectiveByWin.set(viewWin, { key: cacheKey, config: effective });
    }
    return effective;
  }

  /**
   * Read-only global resolution (for Preferences Defaults preview).
   */
  resolveGlobal(appearance: ReaderAppearance): EffectiveThemeConfig {
    if (!this.initialized) this.init();
    return resolveEffectiveThemeConfig({
      registry: this.registry,
      globalConfig: this.state.global,
      readerAppearance: appearance,
    });
  }

  /**
   * Read-only inspection of a specific theme template (for Preferences Theme Editor preview).
   */
  resolveThemeTemplatePreview(
    themeOrId: string | ThemeDefinition,
    appearance: ReaderAppearance,
  ): EffectiveThemeConfig {
    if (!this.initialized) this.init();
    const themeId = typeof themeOrId === "string" ? themeOrId : themeOrId.id;
    const tempRegistry =
      typeof themeOrId === "string"
        ? this.registry
        : new ThemeRegistry([themeOrId]);
    return resolveEffectiveThemeConfig({
      registry: tempRegistry,
      globalConfig: { themeId },
      readerAppearance: appearance,
    });
  }

  /**
   * Read-only lookup of a scope's sparse override object (ZERO write-on-read!).
   */
  getScopeOverride(
    scope: EditingScope,
    target: { itemID?: number; contextKey?: string | null },
  ): Readonly<ThemeScopeOverride> | null {
    if (scope === "global") return this.state.global;
    if (scope === "collection") {
      const ck = target.contextKey;
      if (!ck) return null;
      return this.state.collections[ck] ?? null;
    }
    const id = Number(target.itemID ?? -1);
    if (!Number.isInteger(id) || id <= 0) return null;
    return this.state.items[String(id)] ?? null;
  }

  applyToWindow(reader: any, viewWin: Window): EffectiveThemeConfig {
    const eff = this.resolveForReader(reader, viewWin);
    const ctx = this.getOpeningContext(reader);
    viewWin.__CB_THEME_MODE__ = true;
    viewWin.__CB_EFFECTIVE_THEME_ID__ = eff.themeId;
    viewWin.__CB_THEME_PROVENANCE__ = eff.provenance.themeId;
    viewWin.__CB_OPENING_CONTEXT_SOURCE__ = ctx?.source ?? null;
    viewWin.__CB_OPENING_CONTEXT_CONFIDENCE__ = getContextConfidence(ctx);
    viewWin.__CB_READER_APPEARANCE__ = eff.appearance;
    viewWin.__BIONIC_READER_ENABLED = eff.masterEnabled;
    viewWin.__BIONIC_RATIO__ = eff.bionic.ratio;

    viewWin.__BIONIC_HIGHLIGHT_NOUNS = eff.categories.noun.enabled;
    viewWin.__BIONIC_NOUN_HIGHLIGHT_COLOR = eff.palette.noun;
    viewWin.__BIONIC_HIGHLIGHT_VERBS = eff.categories.verb.enabled;
    viewWin.__BIONIC_VERB_HIGHLIGHT_COLOR = eff.palette.verb;
    viewWin.__BIONIC_HIGHLIGHT_CONJUNCTIONS = eff.categories.conjunction.enabled;
    viewWin.__BIONIC_CONJUNCTION_HIGHLIGHT_COLOR = eff.palette.conjunction;
    viewWin.__BIONIC_HIGHLIGHT_ADJECTIVES = eff.categories.adjective.enabled;
    viewWin.__BIONIC_ADJECTIVE_HIGHLIGHT_COLOR = eff.palette.adjective;
    viewWin.__BIONIC_HIGHLIGHT_ADVERBS = eff.categories.adverb.enabled;
    viewWin.__BIONIC_ADVERB_HIGHLIGHT_COLOR = eff.palette.adverb;

    viewWin.__BIONIC_HIGHLIGHT_PUNCTUATION = eff.punctuation.enabled;
    viewWin.__BIONIC_PUNCTUATION_BOLD = eff.punctuation.bold;
    viewWin.__BIONIC_PUNCTUATION_HIGHLIGHT_COLOR = eff.punctuation.color;
    return eff;
  }

  // ===========================================================================
  // Unified Scoped Sparse Writers (Single Source of Truth)
  // ===========================================================================

  private persist(): void {
    this.stateRevision++;
    this.cachedChainByCtx.clear();
    if (
      this.storageStatus === "corrupt-json" ||
      this.storageStatus === "unknown-schema-version"
    ) {
      // Never overwrite corrupt or unknown-version storage automatically!
      return;
    }
    this.state.customThemes = this.registry.listCustom();
    saveThemeStorage(this.store, this.state, THEME_STORAGE_PREF_KEY);
    this.storageWrites++;
    this.emitChange();
  }

  private ensureMutableScope(
    scope: EditingScope,
    target: { itemID?: number; contextKey?: string | null },
  ): ThemeScopeOverride | null {
    if (scope === "global") {
      return this.state.global;
    }
    if (scope === "collection") {
      const ck = target.contextKey;
      if (!ck || !parseCollectionContextKey(ck)) return null;
      if (!this.state.collections[ck]) {
        this.state.collections[ck] = {};
      }
      return this.state.collections[ck];
    }
    const id = Number(target.itemID ?? -1);
    if (!Number.isInteger(id) || id <= 0) return null;
    const key = String(id);
    if (!this.state.items[key]) {
      this.state.items[key] = {};
    }
    return this.state.items[key];
  }

  private pruneEmptyScope(
    scope: EditingScope,
    target: { itemID?: number; contextKey?: string | null },
  ): void {
    if (scope === "collection" && target.contextKey) {
      const ov = this.state.collections[target.contextKey];
      if (ov && Object.keys(ov).length === 0) {
        delete this.state.collections[target.contextKey];
      }
    } else if (scope === "item" && target.itemID && target.itemID > 0) {
      const k = String(target.itemID);
      const ov = this.state.items[k];
      if (ov && Object.keys(ov).length === 0) {
        delete this.state.items[k];
      }
    }
  }

  /**
   * Set or clear (`null` = Inherit) `themeId` at a scope.
   * For Global, `null` restores `"academic"`.
   */
  setScopeThemeId(
    scope: EditingScope,
    target: { itemID?: number; contextKey?: string | null },
    themeId: string | null,
  ): boolean {
    if (scope === "global") {
      const nextId = themeId && this.registry.has(themeId) ? themeId : "academic";
      this.state.global = { ...this.state.global, themeId: nextId };
      this.persist();
      return true;
    }
    if (themeId === null) {
      const existing = this.getScopeOverride(scope, target) as ThemeScopeOverride | null;
      if (!existing || !("themeId" in existing)) return true;
      delete existing.themeId;
      this.pruneEmptyScope(scope, target);
      this.persist();
      return true;
    }
    if (!this.registry.has(themeId)) return false;
    const ov = this.ensureMutableScope(scope, target);
    if (!ov) return false;
    ov.themeId = themeId;
    this.persist();
    return true;
  }

  setScopeMasterEnabled(
    scope: EditingScope,
    target: { itemID?: number; contextKey?: string | null },
    enabled: boolean,
  ): boolean {
    const ov = this.ensureMutableScope(scope, target);
    if (!ov) return false;
    ov.masterEnabled = Boolean(enabled);
    this.persist();
    return true;
  }

  setScopeCategoryEnabled(
    scope: EditingScope,
    target: { itemID?: number; contextKey?: string | null },
    category: PosCategory,
    enabled: boolean,
  ): boolean {
    const ov = this.ensureMutableScope(scope, target);
    if (!ov) return false;
    ov.categories = {
      ...(ov.categories ?? {}),
      [category]: { enabled: Boolean(enabled) },
    };
    this.persist();
    return true;
  }

  setScopeCategoryColor(
    scope: EditingScope,
    target: { itemID?: number; contextKey?: string | null },
    appearance: ReaderAppearance,
    category: VisualCategory,
    rawColor: string,
  ): { ok: boolean; normalized?: string } {
    const normalized = normalizeThemeHexColor(rawColor);
    if (!normalized) return { ok: false };
    const ov = this.ensureMutableScope(scope, target);
    if (!ov) return { ok: false };
    ov[appearance] = {
      ...(ov[appearance] ?? {}),
      [category]: normalized,
    };
    this.persist();
    return { ok: true, normalized };
  }

  setScopePunctuationEnabled(
    scope: EditingScope,
    target: { itemID?: number; contextKey?: string | null },
    enabled: boolean,
  ): boolean {
    const ov = this.ensureMutableScope(scope, target);
    if (!ov) return false;
    ov.punctuation = { ...(ov.punctuation ?? {}), enabled: Boolean(enabled) };
    this.persist();
    return true;
  }

  setScopePunctuationBold(
    scope: EditingScope,
    target: { itemID?: number; contextKey?: string | null },
    bold: boolean,
  ): boolean {
    const ov = this.ensureMutableScope(scope, target);
    if (!ov) return false;
    ov.punctuation = { ...(ov.punctuation ?? {}), bold: Boolean(bold) };
    this.persist();
    return true;
  }

  setScopeBionicRatio(
    scope: EditingScope,
    target: { itemID?: number; contextKey?: string | null },
    ratio: number,
  ): boolean {
    const vr = validateBionicRatio(ratio);
    if (!vr.ok || vr.value === undefined) return false;
    const ov = this.ensureMutableScope(scope, target);
    if (!ov) return false;
    ov.bionic = { ratio: vr.value };
    this.persist();
    return true;
  }

  /**
   * Reset a single explicit field at `scope` back to inherited (`undefined`).
   */
  resetScopeField(
    scope: EditingScope,
    target: { itemID?: number; contextKey?: string | null },
    field: ScopeFieldKey,
  ): boolean {
    const ov =
      scope === "global"
        ? this.state.global
        : scope === "collection" && target.contextKey
          ? this.state.collections[target.contextKey]
          : scope === "item" && target.itemID
            ? this.state.items[String(target.itemID)]
            : null;
    if (!ov) return false;

    let changed = false;
    if (field === "themeId") {
      if (scope === "global") {
        if (this.state.global.themeId !== "academic") {
          this.state.global.themeId = "academic";
          changed = true;
        }
      } else if ("themeId" in ov) {
        delete ov.themeId;
        changed = true;
      }
    } else if (field === "masterEnabled") {
      if ("masterEnabled" in ov) {
        delete ov.masterEnabled;
        changed = true;
      }
    } else if (field === "bionicRatio") {
      if (ov.bionic && "ratio" in ov.bionic) {
        delete ov.bionic.ratio;
        if (Object.keys(ov.bionic).length === 0) delete ov.bionic;
        changed = true;
      }
    } else if (field === "punctuation.enabled") {
      if (ov.punctuation && "enabled" in ov.punctuation) {
        delete ov.punctuation.enabled;
        if (Object.keys(ov.punctuation).length === 0) delete ov.punctuation;
        changed = true;
      }
    } else if (field === "punctuation.bold") {
      if (ov.punctuation && "bold" in ov.punctuation) {
        delete ov.punctuation.bold;
        if (Object.keys(ov.punctuation).length === 0) delete ov.punctuation;
        changed = true;
      }
    } else if (field === "punctuation.color.light" || field === "punctuation.color.dark") {
      const app = field.endsWith(".light") ? "light" : "dark";
      if (ov[app] && "punctuation" in ov[app]!) {
        delete ov[app]!.punctuation;
        if (Object.keys(ov[app]!).length === 0) delete ov[app];
        changed = true;
      }
      if (ov.punctuation && "color" in ov.punctuation) {
        delete ov.punctuation.color;
        if (Object.keys(ov.punctuation).length === 0) delete ov.punctuation;
        changed = true;
      }
    } else {
      const parts = field.split(".");
      const cat = parts[0] as PosCategory;
      if (parts[1] === "enabled" && ov.categories?.[cat]) {
        delete ov.categories[cat];
        if (Object.keys(ov.categories).length === 0) delete ov.categories;
        changed = true;
      } else if (parts[1] === "color") {
        const app = parts[2] as ReaderAppearance;
        if (ov[app] && cat in ov[app]!) {
          delete ov[app]![cat];
          if (Object.keys(ov[app]!).length === 0) delete ov[app];
          changed = true;
        }
      }
    }

    if (changed) {
      this.pruneEmptyScope(scope, target);
      this.persist();
    }
    return changed;
  }

  /**
   * Clear visual overrides at ONE scope ONLY.
   * Preserves `masterEnabled` (independent runtime policy), all other scopes, and all custom themes.
   */
  clearScopeVisualOverrides(
    scope: EditingScope,
    target: { itemID?: number; contextKey?: string | null },
  ): boolean {
    if (scope === "global") {
      const prevMaster = this.state.global.masterEnabled;
      this.state.global = {
        themeId: this.state.global.themeId || "academic",
        ...(typeof prevMaster === "boolean" ? { masterEnabled: prevMaster } : {}),
      };
      this.persist();
      return true;
    }
    if (scope === "collection" && target.contextKey) {
      const prev = this.state.collections[target.contextKey];
      if (!prev) return false;
      if (typeof prev.masterEnabled === "boolean") {
        this.state.collections[target.contextKey] = { masterEnabled: prev.masterEnabled };
      } else {
        delete this.state.collections[target.contextKey];
      }
      this.persist();
      return true;
    }
    if (scope === "item" && target.itemID && target.itemID > 0) {
      const k = String(target.itemID);
      const prev = this.state.items[k];
      if (!prev) return false;
      if (typeof prev.masterEnabled === "boolean") {
        this.state.items[k] = { masterEnabled: prev.masterEnabled };
      } else {
        delete this.state.items[k];
      }
      this.persist();
      return true;
    }
    return false;
  }

  /**
   * Restore global configuration to sparse Academic defaults.
   * Preserves collection overrides, item overrides, and custom themes!
   */
  restoreGlobalDefaults(): void {
    this.state.global = createDefaultGlobalThemeConfig();
    this.persist();
  }

  // Backward-compatible Phase 3B helpers
  setMasterEnabledForItem(itemID: number, enabled: boolean): void {
    this.setScopeMasterEnabled("item", { itemID }, enabled);
  }
  setCategoryEnabledForItem(itemID: number, category: PosCategory, enabled: boolean): void {
    this.setScopeCategoryEnabled("item", { itemID }, category, enabled);
  }
  setCategoryColorForItem(
    itemID: number,
    category: PosCategory,
    appearance: ReaderAppearance,
    color: string,
  ): void {
    this.setScopeCategoryColor("item", { itemID }, appearance, category, color);
  }
  setPunctuationEnabledForItem(itemID: number, enabled: boolean): void {
    this.setScopePunctuationEnabled("item", { itemID }, enabled);
  }
  setPunctuationBoldForItem(itemID: number, bold: boolean): void {
    this.setScopePunctuationBold("item", { itemID }, bold);
  }
  setPunctuationColorForItem(
    itemID: number,
    appearance: ReaderAppearance,
    color: string,
  ): void {
    this.setScopeCategoryColor("item", { itemID }, appearance, "punctuation", color);
  }
  setBionicRatioForItem(itemID: number, ratio: number): void {
    this.setScopeBionicRatio("item", { itemID }, ratio);
  }
  setGlobalThemeId(themeId: string): void {
    this.setScopeThemeId("global", {}, themeId);
  }
  setGlobalMasterEnabled(enabled: boolean): void {
    this.setScopeMasterEnabled("global", {}, enabled);
  }
  setGlobalCategoryEnabled(category: PosCategory, enabled: boolean): void {
    this.setScopeCategoryEnabled("global", {}, category, enabled);
  }
  setGlobalCategoryColor(
    category: PosCategory,
    appearance: ReaderAppearance,
    color: string,
  ): void {
    this.setScopeCategoryColor("global", {}, appearance, category, color);
  }
  setGlobalPunctuationEnabled(enabled: boolean): void {
    this.setScopePunctuationEnabled("global", {}, enabled);
  }
  setGlobalPunctuationBold(bold: boolean): void {
    this.setScopePunctuationBold("global", {}, bold);
  }
  setGlobalPunctuationColor(appearance: ReaderAppearance, color: string): void {
    this.setScopeCategoryColor("global", {}, appearance, "punctuation", color);
  }
  setGlobalBionicRatio(ratio: number): void {
    this.setScopeBionicRatio("global", {}, ratio);
  }
  setCollectionOverride(
    contextKey: string,
    override: ThemeStorageState["collections"][string],
  ): void {
    this.state.collections[contextKey] = override;
    this.persist();
  }
  clearItemOverrides(itemID: number): void {
    if (!Number.isInteger(itemID) || itemID <= 0) return;
    if (clearItemThemeOverride(this.state, String(itemID))) {
      this.persist();
    }
  }

  /**
   * One-way compatibility bridge from legacy `Zotero.Prefs` into `ThemeRuntime`.
   * NEVER writes back to legacy `Zotero.Prefs`.
   */
  applyLegacyPrefChange(prefKey: string, value: unknown): boolean {
    switch (prefKey) {
      case "enableBionicReader":
        if (typeof value === "boolean") {
          this.setGlobalMasterEnabled(value);
          return true;
        }
        return false;
      case "highlightVerbs":
        if (typeof value === "boolean") {
          this.setGlobalCategoryEnabled("verb", value);
          return true;
        }
        return false;
      case "highlightNouns":
        if (typeof value === "boolean") {
          this.setGlobalCategoryEnabled("noun", value);
          return true;
        }
        return false;
      case "highlightConjunctions":
        if (typeof value === "boolean") {
          this.setGlobalCategoryEnabled("conjunction", value);
          return true;
        }
        return false;
      case "highlightPunctuation":
        if (typeof value === "boolean") {
          this.setGlobalPunctuationEnabled(value);
          return true;
        }
        return false;
      case "punctuationBold":
        if (typeof value === "boolean") {
          this.setGlobalPunctuationBold(value);
          return true;
        }
        return false;
      case "verbHighlightColor":
        return typeof value === "string" && value.trim()
          ? this.setScopeCategoryColor("global", {}, "light", "verb", value.trim()).ok
          : false;
      case "nounHighlightColor":
        return typeof value === "string" && value.trim()
          ? this.setScopeCategoryColor("global", {}, "light", "noun", value.trim()).ok
          : false;
      case "conjunctionHighlightColor":
        return typeof value === "string" && value.trim()
          ? this.setScopeCategoryColor("global", {}, "light", "conjunction", value.trim()).ok
          : false;
      case "punctuationHighlightColor":
        return typeof value === "string" && value.trim()
          ? this.setScopeCategoryColor("global", {}, "light", "punctuation", value.trim()).ok
          : false;
      default:
        return false;
    }
  }

  // ===========================================================================
  // Theme Template CRUD + Safe Import / Export (Phase 3C §5–6)
  // ===========================================================================

  createCustomTheme(displayName: string, baseThemeId = "academic"): RegistryMutationResult {
    const trimmed = displayName.trim();
    if (!trimmed) {
      return { ok: false, reason: "invalid-name", errors: ["Theme name cannot be empty"] };
    }
    const base = this.registry.get(baseThemeId) ?? this.registry.get("academic");
    if (!base) {
      return { ok: false, reason: "not-found", errors: ["Base theme not found"] };
    }
    const id = generateUniqueThemeId(this.registry, `custom-${trimmed}`);
    const draft: ThemeDefinition = {
      schemaVersion: THEME_SCHEMA_VERSION,
      id,
      displayName: trimmed,
      kind: "custom",
      version: 1,
      paletteStatus: "custom",
      light: { ...base.light },
      dark: { ...base.dark },
      categories: base.categories
        ? Object.fromEntries(Object.entries(base.categories).map(([k, v]) => [k, { ...v }]))
        : {},
      punctuation: { ...(base.punctuation ?? { enabled: false, bold: false }) },
      bionic: { ratio: base.bionic?.ratio ?? 0.5 },
    };
    const res = this.registry.registerCustomTheme(draft);
    if (res.ok) this.persist();
    return res;
  }

  duplicateTheme(sourceThemeId: string, displayName?: string): RegistryMutationResult {
    const src = this.registry.get(sourceThemeId);
    if (!src) {
      return { ok: false, reason: "not-found", errors: [`Theme "${sourceThemeId}" not found`] };
    }
    const name = (displayName ?? `${src.displayName} Copy`).trim();
    const id = generateUniqueThemeId(this.registry, `custom-${src.id}`);
    const res = this.registry.cloneAsCustom(sourceThemeId, id, name);
    if (res.ok) this.persist();
    return res;
  }

  renameCustomTheme(themeId: string, newDisplayName: string): RegistryMutationResult {
    const res = this.registry.renameTheme(themeId, newDisplayName);
    if (res.ok) this.persist();
    return res;
  }

  updateCustomTheme(themeId: string, next: ThemeDefinition): RegistryMutationResult {
    const res = this.registry.updateCustomTheme(themeId, next);
    if (res.ok) this.persist();
    return res;
  }

  getThemeReferences(themeId: string): ThemeReferenceReport {
    return findThemeReferences(this.state, themeId);
  }

  deleteCustomThemeWithPolicy(
    themeId: string,
    policy: DeleteThemeReferencePolicy,
  ): RegistryMutationResult & { affected?: ThemeReferenceReport } {
    const res = deleteCustomThemeWithPolicy(this.state, this.registry, themeId, policy);
    if (res.ok) this.persist();
    return res;
  }

  exportThemeJson(themeId: string): { ok: boolean; json?: string; errors: string[] } {
    const theme = this.registry.get(themeId);
    if (!theme) {
      return { ok: false, errors: [`Theme "${themeId}" not found`] };
    }
    try {
      return { ok: true, json: serializeThemeForExport(theme), errors: [] };
    } catch (e) {
      return { ok: false, errors: [String(e)] };
    }
  }

  importThemeJson(
    rawJson: string,
    conflictStrategy: "duplicate-copy" | "reject" = "duplicate-copy",
  ): {
    ok: boolean;
    theme?: ThemeDefinition;
    renamedId?: boolean;
    errors: string[];
    warnings: string[];
  } {
    const fallbackPalette = this.registry.get("academic")!.light;
    const parsed = parseImportedTheme(rawJson, fallbackPalette);
    if (!parsed.ok || !parsed.value) {
      return { ok: false, errors: parsed.errors, warnings: parsed.warnings };
    }
    let candidate = { ...parsed.value, kind: "custom" as const, paletteStatus: "custom" as const };
    let renamedId = false;
    if (this.registry.has(candidate.id)) {
      if (conflictStrategy === "reject") {
        return {
          ok: false,
          errors: [`Theme ID "${candidate.id}" already exists`],
          warnings: parsed.warnings,
        };
      }
      candidate = {
        ...candidate,
        id: generateUniqueThemeId(this.registry, candidate.id),
        displayName: `${candidate.displayName} (Imported)`,
      };
      renamedId = true;
    }
    const res = this.registry.registerCustomTheme(candidate);
    if (!res.ok) {
      return {
        ok: false,
        errors: res.errors ?? [res.reason ?? "register-failed"],
        warnings: [...parsed.warnings, ...(res.warnings ?? [])],
      };
    }
    this.persist();
    return {
      ok: true,
      theme: res.theme,
      renamedId,
      errors: [],
      warnings: [...parsed.warnings, ...(res.warnings ?? [])],
    };
  }
}

let singletonRuntime: ThemeRuntimeManager | null = null;

export function getThemeRuntime(): ThemeRuntimeManager {
  if (!singletonRuntime) {
    singletonRuntime = new ThemeRuntimeManager();
  }
  return singletonRuntime;
}

export function resetThemeRuntimeForTeardown(): void {
  singletonRuntime = null;
}
