export type HighlightKey =
  | "verbs"
  | "nouns"
  | "conjunctions"
  | "punctuation"
  | "punctuationBold";

export type ColorKey = "verb" | "noun" | "conjunction" | "punctuation";

export interface SparsePrefStore {
  getJSON: (key: string) => Record<string, Record<string, unknown>>;
  setJSON: (key: string, value: Record<string, Record<string, unknown>>) => void;
}

/**
 * Pure read-only resolver for sparse boolean highlight overrides.
 * Returns the explicit per-item field if present, otherwise dynamically
 * resolves the current global default without mutating persisted prefs.
 */
export function resolveSparseBoolean(
  store: SparsePrefStore,
  prefKey: string,
  itemID: number,
  field: string,
  getGlobalDefault: () => boolean,
): boolean {
  if (itemID === -1) {
    return false;
  }
  const data = store.getJSON(prefKey) || {};
  const entry = data[itemID];
  if (entry && typeof entry[field] === "boolean") {
    return entry[field] as boolean;
  }
  return getGlobalDefault();
}

/**
 * Pure sparse writer: persists ONLY the explicitly modified field.
 * Unset sibling fields are NOT snapshotted so they continue inheriting
 * future global default changes.
 */
export function writeSparseBoolean(
  store: SparsePrefStore,
  prefKey: string,
  itemID: number,
  field: string,
  value: boolean,
): void {
  if (itemID === -1) {
    return;
  }
  const data = { ...(store.getJSON(prefKey) || {}) };
  const existing = data[itemID];
  data[itemID] = {
    ...(existing && typeof existing === "object" ? existing : {}),
    [field]: value,
  };
  store.setJSON(prefKey, data);
}

/**
 * Pure read-only resolver for sparse string color overrides.
 */
export function resolveSparseString(
  store: SparsePrefStore,
  prefKey: string,
  itemID: number,
  field: string,
  getGlobalDefault: () => string,
): string {
  if (itemID === -1) {
    return getGlobalDefault();
  }
  const data = store.getJSON(prefKey) || {};
  const entry = data[itemID];
  if (entry && typeof entry[field] === "string" && (entry[field] as string).trim()) {
    return entry[field] as string;
  }
  return getGlobalDefault();
}

/**
 * Pure sparse writer for per-item color field overrides.
 */
export function writeSparseString(
  store: SparsePrefStore,
  prefKey: string,
  itemID: number,
  field: string,
  value: string,
): void {
  if (itemID === -1) {
    return;
  }
  const data = { ...(store.getJSON(prefKey) || {}) };
  const existing = data[itemID];
  data[itemID] = {
    ...(existing && typeof existing === "object" ? existing : {}),
    [field]: value,
  };
  store.setJSON(prefKey, data);
}

/**
 * Remove a single field override (or all overrides for an item when `field`
 * is omitted) so future reads revert to inheriting the current global default.
 * Provided for Phase 3 reset-to-global-default actions.
 */
export function clearSparseOverride(
  store: SparsePrefStore,
  prefKey: string,
  itemID: number,
  field?: string,
): void {
  if (itemID === -1) {
    return;
  }
  const data = { ...(store.getJSON(prefKey) || {}) };
  const existing = data[itemID];
  if (!existing || typeof existing !== "object") {
    return;
  }
  if (field === undefined) {
    delete data[itemID];
  } else {
    const next = { ...existing };
    delete next[field];
    if (Object.keys(next).length === 0) {
      delete data[itemID];
    } else {
      data[itemID] = next;
    }
  }
  store.setJSON(prefKey, data);
}
