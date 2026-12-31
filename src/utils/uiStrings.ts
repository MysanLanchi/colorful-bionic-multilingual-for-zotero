/**
 * Phase 3C — Centralized English UI Strings
 *
 * English-first UI string catalog structured so future German (`de-DE`)
 * localization can replace entries without modifying UI wiring.
 */
export const UI_STRINGS = {
  panelTitle: "Colorful Bionic",
  masterEnable: "Enable Bionic Reading",
  effectiveTheme: "Effective theme",
  readingContext: "Reading context (this session)",
  readingContextHint:
    "Auto-detection is limited without confirmed Zotero open origin. Choose a collection manually here without modifying item membership or overrides.",
  globalNoCollection: "Global (no collection)",
  editingScope: "Apply changes to",
  scopeItem: "This PDF",
  scopeCollection: "Collection",
  scopeGlobal: "Global",
  scopeCollectionDisabled: "Select a collection context above to edit it.",
  themeSelection: "Theme",
  inheritOption: "Inherit",
  themeBoundaryNote:
    "Selecting a theme resets visual defaults for this scope. Existing explicit overrides in this scope remain active.",
  editingPalette: "Editing palette",
  paletteLight: "Light",
  paletteDark: "Dark",
  paletteMatchesPage: "Matches PDF page",
  paletteOther: "Other mode",
  categoriesHeading: "Categories & Colors",
  categoryLabels: {
    noun: "Nouns",
    verb: "Verbs",
    conjunction: "Conjunctions",
    adjective: "Adjectives",
    adverb: "Adverbs",
    punctuation: "Punctuation",
  },
  punctuationBold: "Bold",
  resetField: "Reset to inherited",
  invalidHex: "Enter #RGB or #RRGGBB",
  bionicEmphasis: "Bionic emphasis",
  colorOnlyHint: "0% = color only",
  clearScopeOverrides: "Clear overrides",
  restoreGlobalDefaults: "Restore global defaults",
  openPreferences: "Open Preferences…",
  confirmClearScope: (scopeLabel: string) =>
    `Clear all visual overrides for ${scopeLabel}? Other scopes and custom themes are not affected.`,
  confirmRestoreGlobal:
    "Restore global settings to sparse Golden Meadow defaults? Collection overrides, PDF overrides, and custom themes are kept.",
  sourceLabels: {
    "built-in-default": "Built-in default",
    theme: "Theme default",
    global: "Global default",
    collection: "Collection",
    "parent-collection": "Parent collection",
    item: "This PDF",
    fallback: "Fallback",
  },
  manualTag: "Manual context",
  overriddenTag: "Overridden",
  inheritedTag: "Inherited",
  languageHeading: "Language (This PDF)",
  languageModes: {
    auto: "Auto",
    en: "English",
    de: "Deutsch",
    off: "Off",
  },
  languageEffectiveNames: {
    en: "English",
    de: "Deutsch",
    unsupported: "Native fallback",
    off: "Off",
  },
  languageSourceLabels: {
    "attachment-override": "This PDF override",
    "zotero-metadata": "Zotero metadata",
    "text-detection": "Detected from text",
    "text-detection-metadata-conflict": "Detected from text (metadata conflict)",
    "native-fallback": "Native fallback",
  },
  languageEffectivePrefix: "Active",
  languageLoadingNote: "Loading German NLP model…",
  languageFailedNote: "German NLP unavailable — native PDF rendering active.",
  previewDisclaimer:
    "Visual preview using pre-labeled academic text — not a live NLP accuracy demo.",
} as const;
