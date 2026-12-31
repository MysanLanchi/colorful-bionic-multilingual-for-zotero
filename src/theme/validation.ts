/**
 * Phase 3A — Runtime Theme & Palette Validation and Safe Serialization
 *
 * Strictly guards against corrupt colors, invalid bionic ratios, unknown schema
 * versions, prototype-pollution keys, missing fields, and private-data leakage
 * in exported theme JSON files.
 */
import {
  DEFAULT_BIONIC_RATIO,
  POS_CATEGORIES,
  THEME_EXPORT_FORMAT,
  THEME_SCHEMA_VERSION,
  type BionicConfig,
  type PaletteStatus,
  type PosCategory,
  type PunctuationConfig,
  type SerializedThemeFile,
  type SparsePaletteOverride,
  type ThemeDefinition,
  type ThemePalette,
} from "./schema";

const HEX_SHORT_RE = /^#([0-9a-fA-F]{3})$/;
const HEX_FULL_RE = /^#([0-9a-fA-F]{6})$/;
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const ALLOWED_THEME_KEYS = new Set([
  "schemaVersion",
  "id",
  "displayName",
  "kind",
  "version",
  "paletteStatus",
  "light",
  "dark",
  "categories",
  "punctuation",
  "bionic",
]);

const PRIVATE_EXPORT_FIELD_PATTERNS = [
  /item(id|key|title|name)/i,
  /collection(id|key|name|title)/i,
  /library(id|path|name)/i,
  /user(id|email|name)/i,
  /filepath|profilepath|attachment/i,
];

export interface ValidationResult<T> {
  ok: boolean;
  value?: T;
  errors: string[];
  warnings: string[];
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

export function isSafeObjectKey(key: string): boolean {
  return typeof key === "string" && key.length > 0 && !FORBIDDEN_KEYS.has(key);
}

/**
 * Validate and normalize `#RGB` or `#RRGGBB` hex colors.
 * Returns normalized uppercase `#RRGGBB` or `null` if invalid.
 */
export function normalizeThemeHexColor(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  const shortMatch = trimmed.match(HEX_SHORT_RE);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const fullMatch = trimmed.match(HEX_FULL_RE);
  if (fullMatch) {
    return `#${fullMatch[1].toUpperCase()}`;
  }
  return null;
}

/**
 * Validate bionic ratio (`0`..`1` finite number).
 * Explicitly preserves `0` (color-only mode).
 */
export function validateBionicRatio(raw: unknown): ValidationResult<number> {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return {
      ok: false,
      errors: [`Invalid bionic ratio: expected finite number in [0, 1], got ${String(raw)}`],
      warnings: [],
    };
  }
  if (raw < 0 || raw > 1) {
    return {
      ok: false,
      errors: [`Bionic ratio out of range [0, 1]: ${raw}`],
      warnings: [],
    };
  }
  return { ok: true, value: raw, errors: [], warnings: [] };
}

export function validateThemeId(raw: unknown): ValidationResult<string> {
  if (typeof raw !== "string" || !SAFE_ID_RE.test(raw.trim())) {
    return {
      ok: false,
      errors: [
        `Invalid theme ID "${String(raw)}": must match ${SAFE_ID_RE.source}`,
      ],
      warnings: [],
    };
  }
  return { ok: true, value: raw.trim(), errors: [], warnings: [] };
}

export function validatePalette(
  raw: unknown,
  fallback: ThemePalette,
  label: string,
): { palette: ThemePalette; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isPlainObject(raw)) {
    return {
      palette: { ...fallback },
      errors: [`${label} palette must be an object`],
      warnings,
    };
  }

  const out: ThemePalette = { ...fallback };
  const paletteKeys = [...POS_CATEGORIES, "punctuation"] as const;

  for (const key of Object.keys(raw)) {
    if (!paletteKeys.includes(key as (typeof paletteKeys)[number])) {
      warnings.push(`Unknown ${label} palette field ignored: "${key}"`);
    }
  }

  for (const key of paletteKeys) {
    if (raw[key] === undefined) {
      warnings.push(`Missing ${label} palette color "${key}"; using fallback ${fallback[key]}`);
      continue;
    }
    const normalized = normalizeThemeHexColor(raw[key]);
    if (!normalized) {
      errors.push(`Invalid ${label} palette color for "${key}": ${String(raw[key])}`);
    } else {
      out[key] = normalized;
    }
  }

  return { palette: out, errors, warnings };
}

export function validateSparsePaletteOverride(
  raw: unknown,
  label: string,
): { override: SparsePaletteOverride; warnings: string[] } {
  const warnings: string[] = [];
  const override: SparsePaletteOverride = {};
  if (!isPlainObject(raw)) {
    return { override, warnings };
  }
  const paletteKeys = [...POS_CATEGORIES, "punctuation"] as const;
  for (const key of Object.keys(raw)) {
    if (!paletteKeys.includes(key as (typeof paletteKeys)[number])) {
      warnings.push(`Unknown ${label} override field ignored: "${key}"`);
      continue;
    }
    const v = raw[key];
    if (v === undefined) continue;
    const norm = normalizeThemeHexColor(v);
    if (!norm) {
      warnings.push(`Invalid ${label} override color for "${key}" ignored: ${String(v)}`);
    } else {
      override[key as keyof SparsePaletteOverride] = norm;
    }
  }
  return { override, warnings };
}

/**
 * Strictly validate a complete `ThemeDefinition`.
 * Unknown schema versions fail cleanly without throwing so callers can preserve raw data.
 */
export function validateThemeDefinition(
  raw: unknown,
  fallbackPalette: ThemePalette,
): ValidationResult<ThemeDefinition> {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isPlainObject(raw)) {
    return { ok: false, errors: ["Theme definition must be a plain object"], warnings };
  }

  const schemaVersion = raw.schemaVersion;
  if (schemaVersion !== THEME_SCHEMA_VERSION) {
    return {
      ok: false,
      errors: [
        `Unsupported theme schemaVersion: ${String(schemaVersion)} (expected ${THEME_SCHEMA_VERSION})`,
      ],
      warnings,
    };
  }

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_THEME_KEYS.has(key)) {
      warnings.push(`Unknown theme field ignored: "${key}"`);
    }
  }

  const idRes = validateThemeId(raw.id);
  if (!idRes.ok || !idRes.value) {
    errors.push(...idRes.errors);
  }

  const displayName =
    typeof raw.displayName === "string" && raw.displayName.trim()
      ? raw.displayName.trim()
      : "";
  if (!displayName) {
    errors.push("Theme displayName must be a non-empty string");
  }

  const kind = raw.kind === "built-in" || raw.kind === "custom" ? raw.kind : "custom";
  if (raw.kind !== undefined && raw.kind !== "built-in" && raw.kind !== "custom") {
    warnings.push(`Invalid theme kind "${String(raw.kind)}"; treated as "custom"`);
  }

  const version =
    typeof raw.version === "number" && Number.isInteger(raw.version) && raw.version >= 1
      ? raw.version
      : 1;

  const paletteStatus: PaletteStatus =
    raw.paletteStatus === "placeholder-pending-visual-review" ||
    raw.paletteStatus === "candidate-pending-phase3d-review" ||
    raw.paletteStatus === "approved" ||
    raw.paletteStatus === "custom"
      ? raw.paletteStatus
      : kind === "built-in"
        ? "candidate-pending-phase3d-review"
        : "custom";

  const lightRes = validatePalette(raw.light, fallbackPalette, "light");
  const darkRes = validatePalette(raw.dark, fallbackPalette, "dark");
  errors.push(...lightRes.errors, ...darkRes.errors);
  warnings.push(...lightRes.warnings, ...darkRes.warnings);

  // Sparse categories (optional)
  const categories: Partial<Record<PosCategory, { enabled?: boolean }>> = {};
  if (raw.categories !== undefined) {
    if (!isPlainObject(raw.categories)) {
      warnings.push("Theme categories must be an object; ignored");
    } else {
      for (const k of Object.keys(raw.categories)) {
        if (!POS_CATEGORIES.includes(k as PosCategory)) {
          warnings.push(`Unknown POS category ignored: "${k}"`);
          continue;
        }
        const entry = raw.categories[k];
        if (isPlainObject(entry) && typeof entry.enabled === "boolean") {
          categories[k as PosCategory] = { enabled: entry.enabled };
        }
      }
    }
  }

  // Punctuation (independent from word bionic bolding)
  const punctuation: PunctuationConfig = {};
  if (raw.punctuation !== undefined) {
    if (!isPlainObject(raw.punctuation)) {
      warnings.push("Theme punctuation config must be an object; ignored");
    } else {
      if (typeof raw.punctuation.enabled === "boolean") {
        punctuation.enabled = raw.punctuation.enabled;
      }
      if (typeof raw.punctuation.bold === "boolean") {
        punctuation.bold = raw.punctuation.bold;
      }
      if (raw.punctuation.color !== undefined) {
        const norm = normalizeThemeHexColor(raw.punctuation.color);
        if (!norm) {
          errors.push(`Invalid punctuation color: ${String(raw.punctuation.color)}`);
        } else {
          punctuation.color = norm;
        }
      }
    }
  }

  // Bionic config (explicit 0 allowed!)
  const bionic: BionicConfig = {};
  if (raw.bionic !== undefined) {
    if (!isPlainObject(raw.bionic)) {
      warnings.push("Theme bionic config must be an object; ignored");
    } else if (raw.bionic.ratio !== undefined) {
      const ratioRes = validateBionicRatio(raw.bionic.ratio);
      if (!ratioRes.ok || ratioRes.value === undefined) {
        errors.push(...ratioRes.errors);
      } else {
        bionic.ratio = ratioRes.value;
      }
    }
  } else {
    bionic.ratio = DEFAULT_BIONIC_RATIO;
  }

  if (errors.length > 0 || !idRes.value) {
    return { ok: false, errors, warnings };
  }

  return {
    ok: true,
    value: {
      schemaVersion: THEME_SCHEMA_VERSION,
      id: idRes.value,
      displayName,
      kind,
      version,
      paletteStatus,
      light: lightRes.palette,
      dark: darkRes.palette,
      categories,
      punctuation,
      bionic,
    },
    errors: [],
    warnings,
  };
}

/**
 * Serialize a theme into a clean, privacy-safe, schema-versioned JSON payload.
 * Guarantees NO item titles, collection names, library paths, or user identities exist.
 */
export function serializeThemeForExport(theme: ThemeDefinition): string {
  const payload: SerializedThemeFile = {
    format: THEME_EXPORT_FORMAT,
    schemaVersion: THEME_SCHEMA_VERSION,
    theme: {
      schemaVersion: THEME_SCHEMA_VERSION,
      id: theme.id,
      displayName: theme.displayName,
      kind: "custom",
      version: theme.version,
      paletteStatus: theme.paletteStatus === "approved" ? "approved" : "custom",
      light: { ...theme.light },
      dark: { ...theme.dark },
      categories: theme.categories ? { ...theme.categories } : {},
      punctuation: theme.punctuation ? { ...theme.punctuation } : {},
      bionic: theme.bionic ? { ...theme.bionic } : {},
    },
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Parse and validate an exported theme JSON string, rejecting private fields,
 * unknown format/schemaVersion, and malformed payloads.
 */
export function parseImportedTheme(
  jsonText: string,
  fallbackPalette: ThemePalette,
): ValidationResult<ThemeDefinition> {
  if (typeof jsonText !== "string" || !jsonText.trim()) {
    return { ok: false, errors: ["Theme JSON text is empty"], warnings: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return { ok: false, errors: [`Invalid theme JSON: ${String(err)}`], warnings: [] };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, errors: ["Theme file root must be a JSON object"], warnings: [] };
  }

  // Reject unexpected private metadata anywhere at root or theme level
  const warnings: string[] = [];
  for (const key of Object.keys(parsed)) {
    if (PRIVATE_EXPORT_FIELD_PATTERNS.some((re) => re.test(key))) {
      return {
        ok: false,
        errors: [`Theme file must not contain private field "${key}"`],
        warnings,
      };
    }
  }

  if (parsed.format !== THEME_EXPORT_FORMAT) {
    return {
      ok: false,
      errors: [`Unsupported theme export format: ${String(parsed.format)}`],
      warnings,
    };
  }
  if (parsed.schemaVersion !== THEME_SCHEMA_VERSION) {
    return {
      ok: false,
      errors: [
        `Unsupported theme export schemaVersion: ${String(parsed.schemaVersion)} (expected ${THEME_SCHEMA_VERSION})`,
      ],
      warnings,
    };
  }

  if (isPlainObject(parsed.theme)) {
    for (const key of Object.keys(parsed.theme)) {
      if (PRIVATE_EXPORT_FIELD_PATTERNS.some((re) => re.test(key))) {
        return {
          ok: false,
          errors: [`Theme payload must not contain private field "${key}"`],
          warnings,
        };
      }
    }
  }

  return validateThemeDefinition(parsed.theme, fallbackPalette);
}
