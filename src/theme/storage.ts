/**
 * Phase 3A — Versioned Theme Storage, Reference Lifecycle & Idempotent Legacy Migration
 *
 * Guarantees:
 * - Corrupt JSON or unknown schemaVersion preserves the raw stored string untouched
 *   and returns safe runtime defaults with structured diagnostics (NEVER writes `{}`).
 * - Non-destructive, idempotent migration from Phase 2B/2C legacy prefs.
 * - Never overwrites valid newer-version theme storage.
 * - Sparse writes only (never snapshots unset sibling fields).
 * - Reference lifecycle cleanup for custom theme delete/rename, collection delete,
 *   global theme change, and item override clearing.
 */
import {
  THEME_STORAGE_SCHEMA_VERSION,
  createDefaultThemeStorageState,
  type CollectionThemeOverride,
  type ItemThemeOverride,
  type PosCategory,
  type ThemeScopeOverride,
  type ThemeStorageState,
} from "./schema";
import { isPlainObject, isSafeObjectKey, normalizeThemeHexColor } from "./validation";
import { ThemeRegistry } from "./registry";

export const THEME_STORAGE_PREF_KEY = "themeStorageV1";

export interface RawPrefStore {
  get: (key: string) => unknown;
  set: (key: string, value: string | number | boolean) => void;
  /**
   * Optional wrapper around `Zotero.Prefs.prefHasUserValue(pref, true)`.
   * Enables legacy migration to distinguish real user choices from
   * `addon/prefs.js` factory defaults.
   */
  hasUserValue?: (key: string) => boolean;
}

/**
 * Factory defaults registered by legacy `addon/prefs.js`.
 * Used strictly when `store.hasUserValue` is unavailable so historical
 * factory defaults are NOT promoted into explicit global visual overrides.
 */
export const LEGACY_REGISTERED_DEFAULTS: Readonly<Record<string, unknown>> = Object.freeze({
  enableBionicReader: true,
  highlightVerbs: false,
  highlightNouns: false,
  highlightConjunctions: false,
  highlightPunctuation: false,
  punctuationBold: false,
  verbHighlightColor: "#FF5252",
  nounHighlightColor: "#5252FF",
  conjunctionHighlightColor: "#FFA500",
  punctuationHighlightColor: "#FF00FF",
  parsingOffset: 0,
});

export interface StorageLoadResult {
  state: ThemeStorageState;
  registry: ThemeRegistry;
  status: "ok" | "empty" | "corrupt-json" | "unknown-schema-version";
  rawPreserved: boolean;
  diagnostics: string[];
}

export interface MigrationResult {
  status:
    | "migrated"
    | "already-migrated"
    | "skipped-existing-v1"
    | "skipped-unknown-schema"
    | "skipped-corrupt-v1";
  wrote: boolean;
  migratedGlobalFields: number;
  migratedItemOverrides: number;
  diagnostics: string[];
}

function sanitizeScopeOverride(
  raw: unknown,
  label: string,
  diagnostics: string[],
): ThemeScopeOverride {
  const out: ThemeScopeOverride = {};
  if (!isPlainObject(raw)) {
    return out;
  }
  if (typeof raw.themeId === "string" && raw.themeId.trim()) {
    out.themeId = raw.themeId.trim();
  }
  if (typeof raw.masterEnabled === "boolean") {
    out.masterEnabled = raw.masterEnabled;
  }
  if (typeof raw.legacyParsingOffset === "number" && Number.isFinite(raw.legacyParsingOffset)) {
    out.legacyParsingOffset = raw.legacyParsingOffset;
  }
  if (isPlainObject(raw.categories)) {
    const cats: Partial<Record<PosCategory, { enabled?: boolean }>> = {};
    for (const [k, v] of Object.entries(raw.categories)) {
      if (!isSafeObjectKey(k) || !isPlainObject(v)) continue;
      if (typeof v.enabled === "boolean") {
        cats[k as PosCategory] = { enabled: v.enabled };
      }
    }
    if (Object.keys(cats).length > 0) {
      out.categories = cats;
    }
  }
  for (const mode of ["light", "dark"] as const) {
    if (isPlainObject(raw[mode])) {
      const pal: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw[mode] as Record<string, unknown>)) {
        if (!isSafeObjectKey(k)) continue;
        const norm = normalizeThemeHexColor(v);
        if (norm) pal[k] = norm;
        else if (v !== undefined) {
          diagnostics.push(`${label}.${mode}.${k}: invalid color "${String(v)}" ignored`);
        }
      }
      if (Object.keys(pal).length > 0) {
        out[mode] = pal;
      }
    }
  }
  if (isPlainObject(raw.punctuation)) {
    const p: ThemeScopeOverride["punctuation"] = {};
    if (typeof raw.punctuation.enabled === "boolean") p.enabled = raw.punctuation.enabled;
    if (typeof raw.punctuation.bold === "boolean") p.bold = raw.punctuation.bold;
    if (raw.punctuation.color !== undefined) {
      const norm = normalizeThemeHexColor(raw.punctuation.color);
      if (norm) p.color = norm;
    }
    if (Object.keys(p).length > 0) {
      out.punctuation = p;
    }
  }
  if (isPlainObject(raw.bionic) && typeof raw.bionic.ratio === "number") {
    if (Number.isFinite(raw.bionic.ratio) && raw.bionic.ratio >= 0 && raw.bionic.ratio <= 1) {
      out.bionic = { ratio: raw.bionic.ratio };
    } else {
      diagnostics.push(`${label}.bionic.ratio invalid: ${String(raw.bionic.ratio)}`);
    }
  }
  return out;
}

/**
 * Load versioned theme storage strictly READ-ONLY.
 * Corrupt JSON or unknown schemaVersion NEVER mutates persisted storage.
 */
export function loadThemeStorage(
  store: RawPrefStore,
  prefKey = THEME_STORAGE_PREF_KEY,
): StorageLoadResult {
  const diagnostics: string[] = [];
  const raw = store.get(prefKey);

  if (raw === undefined || raw === null || raw === "") {
    const state = createDefaultThemeStorageState();
    return {
      state,
      registry: new ThemeRegistry(),
      status: "empty",
      rawPreserved: false,
      diagnostics,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(String(raw));
  } catch (err) {
    diagnostics.push(
      `Corrupt JSON in "${prefKey}" (${String(err)}); raw value preserved untouched, using safe defaults.`,
    );
    return {
      state: createDefaultThemeStorageState(),
      registry: new ThemeRegistry(),
      status: "corrupt-json",
      rawPreserved: true,
      diagnostics,
    };
  }

  if (!isPlainObject(parsed)) {
    diagnostics.push(
      `Root of "${prefKey}" is not an object; raw value preserved untouched, using safe defaults.`,
    );
    return {
      state: createDefaultThemeStorageState(),
      registry: new ThemeRegistry(),
      status: "corrupt-json",
      rawPreserved: true,
      diagnostics,
    };
  }

  if (parsed.schemaVersion !== THEME_STORAGE_SCHEMA_VERSION) {
    diagnostics.push(
      `Unknown schemaVersion "${String(parsed.schemaVersion)}" in "${prefKey}" (supported: ${THEME_STORAGE_SCHEMA_VERSION}); raw value preserved untouched.`,
    );
    return {
      state: createDefaultThemeStorageState(),
      registry: new ThemeRegistry(),
      status: "unknown-schema-version",
      rawPreserved: true,
      diagnostics,
    };
  }

  const rawCustoms = Array.isArray(parsed.customThemes) ? parsed.customThemes : [];
  const registry = new ThemeRegistry(rawCustoms);
  diagnostics.push(...registry.diagnostics);

  const sanitizedGlobal = sanitizeScopeOverride(parsed.global, "global", diagnostics);
  const globalThemeId =
    typeof sanitizedGlobal.themeId === "string" && sanitizedGlobal.themeId.trim()
      ? sanitizedGlobal.themeId.trim()
      : "academic";

  const collections: Record<string, CollectionThemeOverride> = {};
  if (isPlainObject(parsed.collections)) {
    for (const [ck, cv] of Object.entries(parsed.collections)) {
      if (!isSafeObjectKey(ck)) continue;
      collections[ck] = sanitizeScopeOverride(cv, `collections.${ck}`, diagnostics);
    }
  }

  const items: Record<string, ItemThemeOverride> = {};
  if (isPlainObject(parsed.items)) {
    for (const [ik, iv] of Object.entries(parsed.items)) {
      if (!isSafeObjectKey(ik)) continue;
      items[ik] = sanitizeScopeOverride(iv, `items.${ik}`, diagnostics);
    }
  }

  const migration: ThemeStorageState["migration"] =
    isPlainObject(parsed.migration) &&
    typeof parsed.migration.migratedFromLegacy === "boolean" &&
    typeof parsed.migration.migratedAt === "string" &&
    typeof parsed.migration.legacyVersionTag === "string"
      ? {
          migratedFromLegacy: parsed.migration.migratedFromLegacy,
          migratedAt: parsed.migration.migratedAt,
          legacyVersionTag: parsed.migration.legacyVersionTag,
          ...(parsed.migration.originConfidence === "user-value-verified" ||
          parsed.migration.originConfidence === "heuristic-no-prefHasUserValue"
            ? {
                originConfidence: parsed.migration.originConfidence as
                  | "user-value-verified"
                  | "heuristic-no-prefHasUserValue",
              }
            : {}),
        }
      : undefined;

  const state: ThemeStorageState = {
    schemaVersion: THEME_STORAGE_SCHEMA_VERSION,
    global: { ...sanitizedGlobal, themeId: globalThemeId },
    customThemes: registry.listCustom(),
    collections,
    items,
    ...(migration ? { migration } : {}),
  };

  return {
    state,
    registry,
    status: "ok",
    rawPreserved: false,
    diagnostics,
  };
}

export function saveThemeStorage(
  store: RawPrefStore,
  state: ThemeStorageState,
  prefKey = THEME_STORAGE_PREF_KEY,
): void {
  store.set(prefKey, JSON.stringify(state));
}

function parseLegacyJSONObject(
  store: RawPrefStore,
  key: string,
  diagnostics: string[],
): Record<string, unknown> {
  const raw = store.get(key);
  if (raw === undefined || raw === null || raw === "") {
    return {};
  }
  try {
    const parsed = JSON.parse(String(raw));
    if (isPlainObject(parsed)) {
      return parsed;
    }
    diagnostics.push(`Legacy "${key}" is not a plain object; skipped without modifying raw value.`);
  } catch (err) {
    diagnostics.push(`Legacy "${key}" contains corrupt JSON (${String(err)}); raw value preserved untouched.`);
  }
  return {};
}

/**
 * Idempotent, non-destructive migration from Phase 2B/2C legacy preferences
 * into `themeStorageV1`.
 *
 * Rules:
 * - Never overwrites valid existing v1 storage.
 * - Never overwrites corrupt or unknown-schema-version v1 storage.
 * - Preserves sparse inheritance: only explicit legacy values are written.
 * - Never mutates legacy preference keys.
 */
export function migrateLegacyPrefsToThemeStorage(
  store: RawPrefStore,
  prefKey = THEME_STORAGE_PREF_KEY,
  nowIso = new Date().toISOString(),
): MigrationResult {
  const loaded = loadThemeStorage(store, prefKey);
  const diagnostics = [...loaded.diagnostics];

  if (loaded.status === "corrupt-json") {
    return { status: "skipped-corrupt-v1", wrote: false, migratedGlobalFields: 0, migratedItemOverrides: 0, diagnostics };
  }
  if (loaded.status === "unknown-schema-version") {
    return { status: "skipped-unknown-schema", wrote: false, migratedGlobalFields: 0, migratedItemOverrides: 0, diagnostics };
  }
  if (loaded.status === "ok") {
    if (loaded.state.migration?.migratedFromLegacy) {
      return { status: "already-migrated", wrote: false, migratedGlobalFields: 0, migratedItemOverrides: 0, diagnostics };
    }
    return { status: "skipped-existing-v1", wrote: false, migratedGlobalFields: 0, migratedItemOverrides: 0, diagnostics };
  }

  const next = createDefaultThemeStorageState();
  let migratedGlobalFields = 0;
  const hasPrefUserValueCheck = typeof store.hasUserValue === "function";
  const originConfidence: "user-value-verified" | "heuristic-no-prefHasUserValue" =
    hasPrefUserValueCheck ? "user-value-verified" : "heuristic-no-prefHasUserValue";

  if (!hasPrefUserValueCheck) {
    diagnostics.push(
      "store.hasUserValue unavailable; skipping exact matches to legacy addon/prefs.js defaults to prevent default-value pollution (explicit user choices identical to factory defaults cannot be distinguished without prefHasUserValue).",
    );
  }

  /**
   * Returns true ONLY when a legacy global pref represents a real user override
   * rather than an untouched default registered in `addon/prefs.js`.
   */
  const isExplicitGlobalValue = (key: string, value: unknown): boolean => {
    if (value === undefined || value === null || value === "") {
      return false;
    }
    if (hasPrefUserValueCheck) {
      return Boolean(store.hasUserValue!(key));
    }
    const factory = LEGACY_REGISTERED_DEFAULTS[key];
    if (typeof factory === "string" && typeof value === "string") {
      return normalizeThemeHexColor(value) !== normalizeThemeHexColor(factory);
    }
    return value !== factory;
  };

  const boolPref = (key: string): boolean | undefined => {
    const v = store.get(key);
    return typeof v === "boolean" && isExplicitGlobalValue(key, v) ? v : undefined;
  };
  const colorPref = (key: string): string | undefined => {
    const raw = store.get(key);
    if (!isExplicitGlobalValue(key, raw)) return undefined;
    const norm = normalizeThemeHexColor(raw);
    return norm ?? undefined;
  };

  const master = boolPref("enableBionicReader");
  if (master !== undefined) {
    next.global.masterEnabled = master;
    migratedGlobalFields++;
  }

  const globalCatMap: Array<[string, PosCategory]> = [
    ["highlightVerbs", "verb"],
    ["highlightNouns", "noun"],
    ["highlightConjunctions", "conjunction"],
  ];
  for (const [legacyKey, cat] of globalCatMap) {
    const v = boolPref(legacyKey);
    if (v !== undefined) {
      next.global.categories = { ...next.global.categories, [cat]: { enabled: v } };
      migratedGlobalFields++;
    }
  }

  const globalColorMap: Array<[string, PosCategory]> = [
    ["verbHighlightColor", "verb"],
    ["nounHighlightColor", "noun"],
    ["conjunctionHighlightColor", "conjunction"],
  ];
  for (const [legacyKey, cat] of globalColorMap) {
    const norm = colorPref(legacyKey);
    if (norm) {
      next.global.light = { ...next.global.light, [cat]: norm };
      migratedGlobalFields++;
    }
  }

  const puncEnabled = boolPref("highlightPunctuation");
  const puncBold = boolPref("punctuationBold");
  const puncColor = colorPref("punctuationHighlightColor");
  if (puncEnabled !== undefined || puncBold !== undefined) {
    next.global.punctuation = {
      ...(puncEnabled !== undefined ? { enabled: puncEnabled } : {}),
      ...(puncBold !== undefined ? { bold: puncBold } : {}),
    };
    migratedGlobalFields++;
  }
  if (puncColor) {
    // Store legacy punctuation color strictly on `light.punctuation` so it never
    // clobbers Dark mode palettes when switching themes or appearance.
    next.global.light = { ...next.global.light, punctuation: puncColor };
    migratedGlobalFields++;
  }

  const legacyOffset = store.get("parsingOffset");
  if (
    typeof legacyOffset === "number" &&
    Number.isFinite(legacyOffset) &&
    isExplicitGlobalValue("parsingOffset", legacyOffset)
  ) {
    next.global.legacyParsingOffset = legacyOffset;
    migratedGlobalFields++;
  }

  // Sparse per-item legacy overrides
  const legacyTemp = parseLegacyJSONObject(store, "bionicTemporaryData", diagnostics);
  const legacyHL = parseLegacyJSONObject(store, "highlightData", diagnostics);
  const legacyCol = parseLegacyJSONObject(store, "colorData", diagnostics);

  const allItemKeys = new Set([
    ...Object.keys(legacyTemp),
    ...Object.keys(legacyHL),
    ...Object.keys(legacyCol),
  ]);

  let migratedItemOverrides = 0;
  for (const itemKey of allItemKeys) {
    if (!isSafeObjectKey(itemKey)) continue;
    const itemOv: ItemThemeOverride = {};

    if (typeof legacyTemp[itemKey] === "boolean") {
      itemOv.masterEnabled = legacyTemp[itemKey] as boolean;
    }

    const hl = legacyHL[itemKey];
    if (isPlainObject(hl)) {
      const cats: Partial<Record<PosCategory, { enabled?: boolean }>> = {};
      if (typeof hl.verbs === "boolean") cats.verb = { enabled: hl.verbs };
      if (typeof hl.nouns === "boolean") cats.noun = { enabled: hl.nouns };
      if (typeof hl.conjunctions === "boolean") cats.conjunction = { enabled: hl.conjunctions };
      if (Object.keys(cats).length > 0) itemOv.categories = cats;

      const punct: NonNullable<ItemThemeOverride["punctuation"]> = {};
      if (typeof hl.punctuation === "boolean") punct.enabled = hl.punctuation;
      if (typeof hl.punctuationBold === "boolean") punct.bold = hl.punctuationBold;
      if (Object.keys(punct).length > 0) itemOv.punctuation = punct;
    }

    const col = legacyCol[itemKey];
    if (isPlainObject(col)) {
      const lightPal: Record<string, string> = {};
      const vNorm = normalizeThemeHexColor(col.verb);
      const nNorm = normalizeThemeHexColor(col.noun);
      const cNorm = normalizeThemeHexColor(col.conjunction);
      const pNorm = normalizeThemeHexColor(col.punctuation);
      if (vNorm) lightPal.verb = vNorm;
      if (nNorm) lightPal.noun = nNorm;
      if (cNorm) lightPal.conjunction = cNorm;
      if (pNorm) {
        lightPal.punctuation = pNorm;
      }
      if (Object.keys(lightPal).length > 0) itemOv.light = lightPal;
    }

    if (Object.keys(itemOv).length > 0) {
      next.items[itemKey] = itemOv;
      migratedItemOverrides++;
    }
  }

  next.migration = {
    migratedFromLegacy: true,
    migratedAt: nowIso,
    legacyVersionTag: "1.2.0-personal.8",
    originConfidence,
  };

  saveThemeStorage(store, next, prefKey);
  return {
    status: "migrated",
    wrote: true,
    migratedGlobalFields,
    migratedItemOverrides,
    diagnostics,
  };
}

/**
 * Cleanly delete a custom theme and scrub dangling references so storage NEVER
 * contains unresolvable theme IDs.
 */
export function deleteCustomThemeAndRepairRefs(
  state: ThemeStorageState,
  registry: ThemeRegistry,
  themeId: string,
  fallbackGlobalThemeId = "academic",
): { ok: boolean; repairedGlobal: boolean; repairedCollections: number; repairedItems: number } {
  const res = registry.deleteCustomTheme(themeId);
  if (!res.ok) {
    return { ok: false, repairedGlobal: false, repairedCollections: 0, repairedItems: 0 };
  }

  let repairedGlobal = false;
  if (state.global.themeId === themeId) {
    state.global = {
      ...state.global,
      themeId: registry.has(fallbackGlobalThemeId) ? fallbackGlobalThemeId : "academic",
    };
    repairedGlobal = true;
  }

  let repairedCollections = 0;
  for (const [ck, cv] of Object.entries(state.collections)) {
    if (cv.themeId === themeId) {
      const next = { ...cv };
      delete next.themeId;
      if (Object.keys(next).length === 0) {
        delete state.collections[ck];
      } else {
        state.collections[ck] = next;
      }
      repairedCollections++;
    }
  }

  let repairedItems = 0;
  for (const [ik, iv] of Object.entries(state.items)) {
    if (iv.themeId === themeId) {
      const next = { ...iv };
      delete next.themeId;
      if (Object.keys(next).length === 0) {
        delete state.items[ik];
      } else {
        state.items[ik] = next;
      }
      repairedItems++;
    }
  }

  state.customThemes = registry.listCustom();
  return { ok: true, repairedGlobal, repairedCollections, repairedItems };
}

/**
 * Remove a deleted collection's override entry cleanly.
 */
export function removeCollectionOverride(
  state: ThemeStorageState,
  collectionContextKey: string,
): boolean {
  if (!Object.prototype.hasOwnProperty.call(state.collections, collectionContextKey)) {
    return false;
  }
  delete state.collections[collectionContextKey];
  return true;
}

/**
 * Clear an item's theme override completely (reverting to collection/global).
 */
export function clearItemThemeOverride(
  state: ThemeStorageState,
  itemKey: string,
): boolean {
  if (!Object.prototype.hasOwnProperty.call(state.items, itemKey)) {
    return false;
  }
  delete state.items[itemKey];
  return true;
}

/**
 * Sparse mutation helper for updating a single field on an item or collection scope
 * WITHOUT snapshotting any sibling fields from parent scopes.
 */
export function setSparseCategoryEnabled(
  target: ThemeScopeOverride,
  category: PosCategory,
  enabled: boolean,
): ThemeScopeOverride {
  return {
    ...target,
    categories: {
      ...(target.categories ?? {}),
      [category]: { enabled },
    },
  };
}
