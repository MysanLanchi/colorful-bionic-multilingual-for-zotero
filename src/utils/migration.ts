export interface PrefStore {
  get: (key: string, global?: boolean) => unknown;
  set: (
    key: string,
    value: string | number | boolean,
    global?: boolean,
  ) => void;
  prefHasUserValue?: (key: string, global?: boolean) => boolean;
}

export interface MigrationResult {
  executed: boolean;
  incomplete: boolean;
  migratedKeys: string[];
  mergedJsonKeys: string[];
  preservedExistingKeys: string[];
  skippedKeys: string[];
  errorKeys: Array<{ key: string; error: string }>;
}

export const LEGACY_PREFS_PREFIX = "extensions.colorfulBionic";

const MIGRATABLE_SCALAR_KEYS = [
  "enableBionicReader",
  "disableForLanguages",
  "enableReaderToolbarButton",
  "opacityContrast",
  "weightContrast",
  "weightOffset",
  "parsingOffset",
  "highlightVerbs",
  "verbHighlightColor",
  "highlightNouns",
  "nounHighlightColor",
  "highlightConjunctions",
  "conjunctionHighlightColor",
  "highlightPunctuation",
  "punctuationBold",
  "punctuationHighlightColor",
] as const;

const MIGRATABLE_JSON_KEYS = [
  "bionicTemporaryData",
  "highlightData",
  "colorData",
] as const;

const FORBIDDEN_OBJECT_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function isSafeObjectKey(key: string): boolean {
  return !FORBIDDEN_OBJECT_KEYS.has(key);
}

function sanitizeJsonValue(val: unknown): {
  value: unknown;
  hadDangerousKeys: boolean;
} {
  if (val === null || typeof val !== "object") {
    return { value: val, hadDangerousKeys: false };
  }
  if (Array.isArray(val)) {
    let hadDangerousKeys = false;
    const arr = val.map((item) => {
      const sub = sanitizeJsonValue(item);
      if (sub.hadDangerousKeys) hadDangerousKeys = true;
      return sub.value;
    });
    return { value: arr, hadDangerousKeys };
  }
  let hadDangerousKeys = false;
  const out: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(val as Record<string, unknown>)) {
    if (!isSafeObjectKey(key)) {
      hadDangerousKeys = true;
      continue;
    }
    const sub = sanitizeJsonValue((val as Record<string, unknown>)[key]);
    if (sub.hadDangerousKeys) hadDangerousKeys = true;
    out[key] = sub.value;
  }
  return { value: out, hadDangerousKeys };
}

function containsDangerousKeys(val: unknown): boolean {
  if (val === null || typeof val !== "object") {
    return false;
  }
  if (Array.isArray(val)) {
    return val.some((item) => containsDangerousKeys(item));
  }
  for (const key of Object.keys(val as Record<string, unknown>)) {
    if (!isSafeObjectKey(key)) {
      return true;
    }
    if (containsDangerousKeys((val as Record<string, unknown>)[key])) {
      return true;
    }
  }
  return false;
}

function hasUserCustomizedValue(
  store: PrefStore,
  fullKey: string,
): boolean {
  if (typeof store.prefHasUserValue === "function") {
    return Boolean(store.prefHasUserValue(fullKey, true));
  }
  const val = store.get(fullKey, true);
  return val !== undefined && val !== null;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

/**
 * Per-key, non-destructive, resumable one-way migration from legacy
 * `extensions.colorfulBionic.*` to the fork's independent `prefsPrefix`.
 *
 * Guarantees:
 * - Distinguishes default values from user-customized values via `prefHasUserValue`
 *   when provided by the store (such as Zotero.Prefs).
 * - NEVER overwrites a user-customized scalar value already present in targetPrefix.
 * - For per-item JSON keys, merges non-destructively: target entries win, legacy
 *   only backfills missing itemIDs.
 * - NEVER modifies or deletes legacy keys so rollback remains lossless.
 * - Only sets `migrationCompleted = true` when no write error occurred, allowing
 *   safe resumption after an interrupted/partial run.
 */
export function migrateLegacyPrefs(
  store: PrefStore,
  targetPrefix: string,
  legacyPrefix: string = LEGACY_PREFS_PREFIX,
): MigrationResult {
  if (targetPrefix === legacyPrefix) {
    return {
      executed: false,
      incomplete: false,
      migratedKeys: [],
      mergedJsonKeys: [],
      preservedExistingKeys: [],
      skippedKeys: [],
      errorKeys: [],
    };
  }

  const markerKey = `${targetPrefix}.migrationCompleted`;
  if (store.get(markerKey, true) === true) {
    return {
      executed: false,
      incomplete: false,
      migratedKeys: [],
      mergedJsonKeys: [],
      preservedExistingKeys: [],
      skippedKeys: [],
      errorKeys: [],
    };
  }

  const migratedKeys: string[] = [];
  const mergedJsonKeys: string[] = [];
  const preservedExistingKeys: string[] = [];
  const skippedKeys: string[] = [];
  const errorKeys: Array<{ key: string; error: string }> = [];

  for (const key of MIGRATABLE_SCALAR_KEYS) {
    const legacyKey = `${legacyPrefix}.${key}`;
    const targetKey = `${targetPrefix}.${key}`;

    // Skip legacy defaults when store supports distinguishing user vs default values
    if (
      typeof store.prefHasUserValue === "function" &&
      !store.prefHasUserValue(legacyKey, true)
    ) {
      continue;
    }

    const legacyVal = store.get(legacyKey, true);
    if (legacyVal === undefined || legacyVal === null) {
      continue;
    }

    // Protect existing user-customized value in targetPrefix
    if (hasUserCustomizedValue(store, targetKey)) {
      preservedExistingKeys.push(key);
      continue;
    }

    if (
      typeof legacyVal !== "string" &&
      typeof legacyVal !== "number" &&
      typeof legacyVal !== "boolean"
    ) {
      skippedKeys.push(key);
      continue;
    }

    try {
      store.set(targetKey, legacyVal, true);
      migratedKeys.push(key);
    } catch (err) {
      errorKeys.push({
        key,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  for (const key of MIGRATABLE_JSON_KEYS) {
    const legacyKey = `${legacyPrefix}.${key}`;
    const targetKey = `${targetPrefix}.${key}`;

    if (
      typeof store.prefHasUserValue === "function" &&
      !store.prefHasUserValue(legacyKey, true)
    ) {
      continue;
    }

    const legacyRaw = store.get(legacyKey, true);
    if (typeof legacyRaw !== "string" || !legacyRaw.trim()) {
      continue;
    }

    let legacyParsed: Record<string, unknown>;
    try {
      const parsed = JSON.parse(legacyRaw);
      if (!isPlainObject(parsed)) {
        skippedKeys.push(key);
        continue;
      }
      legacyParsed = parsed;
    } catch {
      skippedKeys.push(key);
      continue;
    }

    // Read existing target JSON (if user-set). If target JSON is corrupt or
    // contains dangerous prototype keys, preserve it untouched on disk!
    let targetParsed: Record<string, unknown> = Object.create(null);
    const targetHasUserVal = hasUserCustomizedValue(store, targetKey);
    if (targetHasUserVal) {
      const targetRaw = store.get(targetKey, true);
      if (typeof targetRaw === "string" && targetRaw.trim()) {
        try {
          const parsed = JSON.parse(targetRaw);
          if (!isPlainObject(parsed) || containsDangerousKeys(parsed)) {
            preservedExistingKeys.push(key);
            continue;
          }
          targetParsed = sanitizeJsonValue(parsed).value as Record<
            string,
            unknown
          >;
        } catch {
          // Never clobber an unreadable existing target JSON pref
          preservedExistingKeys.push(key);
          continue;
        }
      }
    }

    const merged: Record<string, unknown> = Object.create(null);
    for (const k of Object.keys(targetParsed)) {
      merged[k] = targetParsed[k];
    }

    let backfilledCount = 0;
    let preservedItemCount = 0;
    let skippedDangerousEntries = 0;
    for (const itemId of Object.keys(legacyParsed)) {
      if (!isSafeObjectKey(itemId)) {
        skippedDangerousEntries++;
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(targetParsed, itemId)) {
        preservedItemCount++;
      } else {
        const sanitizedVal = sanitizeJsonValue(legacyParsed[itemId]);
        if (sanitizedVal.hadDangerousKeys) {
          skippedDangerousEntries++;
        }
        merged[itemId] = sanitizedVal.value;
        backfilledCount++;
      }
    }

    if (backfilledCount === 0) {
      if (preservedItemCount > 0 || targetHasUserVal) {
        preservedExistingKeys.push(key);
      } else if (skippedDangerousEntries > 0) {
        skippedKeys.push(key);
      }
      continue;
    }

    try {
      store.set(targetKey, JSON.stringify(merged), true);
      if (targetHasUserVal) {
        mergedJsonKeys.push(key);
        if (preservedItemCount > 0) {
          preservedExistingKeys.push(key);
        }
      } else {
        migratedKeys.push(key);
      }
    } catch (err) {
      errorKeys.push({
        key,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const incomplete = errorKeys.length > 0;
  if (!incomplete) {
    try {
      store.set(markerKey, true, true);
    } catch (err) {
      errorKeys.push({
        key: "migrationCompleted",
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        executed: true,
        incomplete: true,
        migratedKeys,
        mergedJsonKeys,
        preservedExistingKeys,
        skippedKeys,
        errorKeys,
      };
    }
  }

  return {
    executed: true,
    incomplete,
    migratedKeys,
    mergedJsonKeys,
    preservedExistingKeys,
    skippedKeys,
    errorKeys,
  };
}
