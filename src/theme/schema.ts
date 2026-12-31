/**
 * Phase 3A–3C — Versioned Theme Data Model & Configuration Schema
 *
 * Strictly decoupled from NLP, PDF glyph mapping, Canvas rendering, and UI.
 * All 5 built-in themes (`academic`, `nord`, `catppuccin`, `solarized`, `gruvbox`)
 * carry approved Light/Dark palettes (`paletteStatus: "approved"`, finalized
 * after Phase 3D human GUI acceptance).
 */

export const THEME_SCHEMA_VERSION = 1;
export const THEME_STORAGE_SCHEMA_VERSION = 1;
export const THEME_EXPORT_FORMAT = "colorful-bionic-theme";

export const BUILT_IN_THEME_IDS = [
  "academic",
  "nord",
  "catppuccin",
  "solarized",
  "gruvbox",
] as const;
export type BuiltInThemeId = (typeof BUILT_IN_THEME_IDS)[number];

/**
 * Officially supported Phase 3 POS categories.
 */
export const POS_CATEGORIES = [
  "noun",
  "verb",
  "conjunction",
  "adjective",
  "adverb",
] as const;
export type PosCategory = (typeof POS_CATEGORIES)[number];

export type VisualCategory = PosCategory | "punctuation";
export const VISUAL_CATEGORIES: readonly VisualCategory[] = [
  ...POS_CATEGORIES,
  "punctuation",
] as const;

export type ReaderAppearance = "light" | "dark";
export type EditingScope = "item" | "collection" | "global";

export interface ThemePalette {
  noun: string;
  verb: string;
  conjunction: string;
  adjective: string;
  adverb: string;
  punctuation: string;
}

export interface SparsePaletteOverride {
  noun?: string;
  verb?: string;
  conjunction?: string;
  adjective?: string;
  adverb?: string;
  punctuation?: string;
}

export interface PosCategoryConfig {
  enabled?: boolean;
  /** Optional sparse color override for the active appearance (or both if appearance-specific unset). */
  color?: string;
}

export interface PunctuationConfig {
  enabled?: boolean;
  bold?: boolean;
  color?: string;
}

export interface BionicConfig {
  /**
   * Fraction of each enabled word to bold (`0`..`1`).
   * Explicit `0` enables color-only mode (no bionic bolding).
   */
  ratio?: number;
}

export type ThemeKind = "built-in" | "custom";
export type PaletteStatus =
  | "placeholder-pending-visual-review"
  | "candidate-pending-phase3d-review"
  | "approved"
  | "custom";

export interface ThemeDefinition {
  schemaVersion: number;
  /** Stable identifier decoupled from `displayName`. Never change on rename. */
  id: string;
  /** Human-readable name; may be renamed without breaking any reference. */
  displayName: string;
  kind: ThemeKind;
  /** Revision counter (supports built-in theme upgrades). */
  version: number;
  paletteStatus: PaletteStatus;
  light: ThemePalette;
  dark: ThemePalette;
  categories?: Partial<Record<PosCategory, PosCategoryConfig>>;
  punctuation?: PunctuationConfig;
  bionic?: BionicConfig;
}

/**
 * Sparse override layer shared by Global, Collection, and Item scopes.
 * `undefined` ALWAYS means "inherit from parent scope";
 * explicit `false` and explicit `0` are preserved and never treated as unset.
 */
export interface ThemeScopeOverride {
  themeId?: string;
  categories?: Partial<Record<PosCategory, { enabled?: boolean }>>;
  light?: SparsePaletteOverride;
  dark?: SparsePaletteOverride;
  punctuation?: PunctuationConfig;
  bionic?: BionicConfig;
  /**
   * Legacy compatibility field (`parsingOffset` from Phase 2B/2C).
   * Stored optionally without changing Phase 2C.1 R2 rendering behavior.
   */
  legacyParsingOffset?: number;
  /** Optional master enable toggle (independent of visual theme templates). */
  masterEnabled?: boolean;
}

export interface GlobalThemeConfig extends ThemeScopeOverride {
  themeId: string;
}

export interface CollectionThemeOverride extends ThemeScopeOverride {}

export interface ItemThemeOverride extends ThemeScopeOverride {}

export interface OpeningCollectionContext {
  /** Library-scoped stable identifier: `lib:<libraryType>:<libraryID>:col:<collectionKey>`. */
  contextKey: string;
  libraryID: number;
  libraryType: string;
  collectionKey: string;
  collectionID?: number;
  parentCollectionKey?: string | null;
  /** Ephemeral display name ONLY (never used as primary key or persisted). */
  displayName?: string;
  /** Ephemeral nested path ONLY (e.g. `"IR / Security Studies"`). */
  displayPath?: string;
  capturedAt: number;
  /**
   * Strictly distinguishes:
   * - `"explicit-api"`: confirmed opening origin
   * - `"manual"`: user explicitly selected reading context for this session
   * - `"pane-selection"` / `"pane-selection-inferred"`: unconfirmed heuristic (NOT auto-bound in Phase 3C!)
   * - `"session-restore"`: restored tab with unknown origin
   */
  source:
    | "pane-selection"
    | "pane-selection-inferred"
    | "explicit-api"
    | "manual"
    | "session-restore";
}

/**
 * One resolved node in a recursive collection inheritance chain
 * (ordered root ancestor → intermediate ancestors → opening collection).
 */
export interface CollectionChainNode {
  contextKey: string;
  collectionKey: string;
  displayName?: string;
  override: CollectionThemeOverride | null;
  isOpeningCollection: boolean;
}

export type ProvenanceSource =
  | "built-in-default"
  | "theme"
  | "global"
  | "collection"
  | "parent-collection"
  | "item"
  | "fallback";

export interface FieldProvenanceDetail {
  source: ProvenanceSource;
  sourceContextKey: string | null;
  sourceLabel: string | null;
  viaManualContext: boolean;
}

export interface ResolvedPosCategoryConfig {
  enabled: boolean;
  /** Strictly `false` whenever `enabled === false` OR `bionic.ratio === 0`. */
  effectiveBionicEnabled: boolean;
  /** Strictly `true` whenever `enabled === false`. */
  preserveOriginalPdfStyle: boolean;
  color: string;
  /** Active since Phase 3B. */
  renderPhase: "active" | "reserved-phase3b";
}

export interface ResolvedPunctuationConfig {
  enabled: boolean;
  bold: boolean;
  color: string;
  /** Punctuation NEVER participates in ordinary word-prefix bionic bolding. */
  participatesInWordBionic: false;
}

export interface ResolvedBionicConfig {
  ratio: number;
  colorOnlyMode: boolean;
}

export interface ConfigurationProvenance {
  themeId: ProvenanceSource;
  themeSourceContextKey?: string | null;
  themeSourceLabel?: string | null;
  themeViaManualContext?: boolean;
  appearance: "reader" | "fallback";
  masterEnabled: ProvenanceSource;
  bionicRatio: ProvenanceSource;
  bionicRatioDetail?: FieldProvenanceDetail;
  categories: Record<
    PosCategory,
    {
      enabled: ProvenanceSource;
      color: ProvenanceSource;
      enabledDetail?: FieldProvenanceDetail;
      colorDetail?: FieldProvenanceDetail;
    }
  >;
  punctuation: {
    enabled: ProvenanceSource;
    bold: ProvenanceSource;
    color: ProvenanceSource;
    enabledDetail?: FieldProvenanceDetail;
    boldDetail?: FieldProvenanceDetail;
    colorDetail?: FieldProvenanceDetail;
  };
  appliedCollectionContextKey: string | null;
  collectionChainKeys?: string[];
}

export interface EffectiveThemeConfig {
  themeId: string;
  themeDisplayName: string;
  themeKind: ThemeKind;
  paletteStatus: PaletteStatus;
  appearance: ReaderAppearance;
  masterEnabled: boolean;
  palette: ThemePalette;
  categories: Record<PosCategory, ResolvedPosCategoryConfig>;
  punctuation: ResolvedPunctuationConfig;
  bionic: ResolvedBionicConfig;
  provenance: ConfigurationProvenance;
  warnings: string[];
}

export interface SerializedThemeFile {
  format: typeof THEME_EXPORT_FORMAT;
  schemaVersion: number;
  theme: ThemeDefinition;
}

export interface ThemeStorageState {
  schemaVersion: number;
  global: GlobalThemeConfig;
  customThemes: ThemeDefinition[];
  collections: Record<string, CollectionThemeOverride>;
  items: Record<string, ItemThemeOverride>;
  migration?: {
    migratedFromLegacy: boolean;
    migratedAt: string;
    legacyVersionTag: string;
    originConfidence?: "user-value-verified" | "heuristic-no-prefHasUserValue";
  };
}

export const DEFAULT_BIONIC_RATIO = 0.5;

/**
 * Approved Light/Dark palettes for the 5 built-in themes (finalized in Phase 3D).
 * Contrast calibrated against standard White (`#FFFFFF`) and Zotero 10's verified
 * Dark PDF canvas (`#2E3440`), preserving original hues and visual identity
 * (including user-approved Dark contrast exceptions recorded in CHANGELOG.md).
 */
export const CANDIDATE_BUILT_IN_PALETTES: Readonly<
  Record<BuiltInThemeId, { light: ThemePalette; dark: ThemePalette }>
> = Object.freeze({
  // Display name: "Golden Meadow" (stable ID: "academic", default theme)
  // Base hues: Baltic Blue #33658A, Blaze Orange #F26419, Palm Leaf #758E4F,
  //            Sky Reflection #86BBD8, Honey Bronze #F6AE2D, neutral gray punctuation.
  academic: Object.freeze({
    light: Object.freeze({
      noun: "#33658A",
      verb: "#C64D0D",
      conjunction: "#647C40",
      adjective: "#5CAEB4",
      adverb: "#9E690A",
      punctuation: "#6B7280",
    }),
    dark: Object.freeze({
      noun: "#6DA3CA",
      verb: "#F57B3A",
      conjunction: "#8AA75F",
      adjective: "#8E6CD4",
      adverb: "#F6AE2D",
      punctuation: "#989EA9",
    }),
  }),
  nord: Object.freeze({
    light: Object.freeze({
      noun: "#4E77AA",
      verb: "#C24F5A",
      conjunction: "#BE5432",
      adjective: "#317D93",
      adverb: "#5C7D41",
      punctuation: "#647080",
    }),
    dark: Object.freeze({
      noun: "#81A1C1",
      verb: "#E48088",
      conjunction: "#EBCB8B",
      adjective: "#99CDC1",
      adverb: "#A3BE8C",
      punctuation: "#9AA5B4",
    }),
  }),
  catppuccin: Object.freeze({
    light: Object.freeze({
      noun: "#1E66F5",
      verb: "#D20F39",
      conjunction: "#A36611",
      adjective: "#328421",
      adverb: "#8839EF",
      punctuation: "#6F7389",
    }),
    dark: Object.freeze({
      noun: "#89B4FA",
      verb: "#F38BA8",
      conjunction: "#F9E2AF",
      adjective: "#A6E3A1",
      adverb: "#CBA6F7",
      punctuation: "#A6ADC8",
    }),
  }),
  solarized: Object.freeze({
    light: Object.freeze({
      noun: "#1D79BA",
      verb: "#DC322F",
      conjunction: "#C28635",
      adjective: "#6B7A08",
      adverb: "#666BC5",
      punctuation: "#61777F",
    }),
    dark: Object.freeze({
      noun: "#4BA4EA",
      verb: "#EE7D7A",
      conjunction: "#D9AA1F",
      adjective: "#A3BD24",
      adverb: "#707ACB",
      punctuation: "#93A1A1",
    }),
  }),
  // Display name: "Spring Garden" (replaces Gruvbox visually; keeps stable ID: "gruvbox")
  // Base hues: Jungle Teal #5B8E7D, Blushed Brick #BC4B51, Muted Olive #8CB369,
  //            Sandy Brown #F4A259, Light Gold #F4E285, neutral gray punctuation.
  gruvbox: Object.freeze({
    light: Object.freeze({
      noun: "#4C7E6D",
      verb: "#BC4B51",
      conjunction: "#5A7E3A",
      adjective: "#B55B0C",
      adverb: "#887409",
      punctuation: "#6E757D",
    }),
    dark: Object.freeze({
      noun: "#76A898",
      verb: "#D4898D",
      conjunction: "#8CB369",
      adjective: "#F4A259",
      adverb: "#F4E285",
      punctuation: "#989EA4",
    }),
  }),
});

export function createPlaceholderBuiltInThemes(): readonly ThemeDefinition[] {
  // Stable internal IDs preserved (`academic`, `gruvbox`, `nord`, `catppuccin`, `solarized`)
  // so existing references, custom themes, and explicit overrides remain 100% compatible.
  const specs: Array<{ id: BuiltInThemeId; displayName: string }> = [
    { id: "academic", displayName: "Golden Meadow" },
    { id: "gruvbox", displayName: "Spring Garden" },
    { id: "nord", displayName: "Nord" },
    { id: "catppuccin", displayName: "Catppuccin" },
    { id: "solarized", displayName: "Solarized" },
  ];

  // Uniform defaults across all 5 built-in themes:
  // N/V/C enabled, ADJ/ADV/Punct disabled, Bionic ratio 50%.
  return specs.map((spec) => {
    const palettes = CANDIDATE_BUILT_IN_PALETTES[spec.id];
    return {
      schemaVersion: THEME_SCHEMA_VERSION,
      id: spec.id,
      displayName: spec.displayName,
      kind: "built-in",
      version: 3,
      paletteStatus: "approved",
      light: { ...palettes.light },
      dark: { ...palettes.dark },
      categories: {
        noun: { enabled: true },
        verb: { enabled: true },
        conjunction: { enabled: true },
        adjective: { enabled: false },
        adverb: { enabled: false },
      },
      // Colors live exclusively in `light.punctuation` / `dark.punctuation` so a
      // generic color never overrides appearance-specific palettes.
      punctuation: { enabled: false, bold: false },
      bionic: { ratio: DEFAULT_BIONIC_RATIO },
    };
  });
}

/**
 * Fresh global config is intentionally SPARSE (only `themeId` is set).
 * Visual fields (`categories`, `light`, `dark`, `punctuation`, `bionic`) and
 * non-visual `masterEnabled` remain `undefined` so the selected theme's own
 * configuration takes full effect unless the user sets an explicit override.
 */
export function createDefaultGlobalThemeConfig(): GlobalThemeConfig {
  return {
    themeId: "academic",
  };
}

export function createDefaultThemeStorageState(): ThemeStorageState {
  return {
    schemaVersion: THEME_STORAGE_SCHEMA_VERSION,
    global: createDefaultGlobalThemeConfig(),
    customThemes: [],
    collections: {},
    items: {},
  };
}
