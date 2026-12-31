/**
 * Phase 3A — Theme Architecture, Configuration Inheritance, Context, Appearance,
 * Migration & Product Semantics Automated Tests (SIMULATION / UNIT LAYER).
 *
 * Distinct from the real Zotero 10.0.11 API probe recorded in
 * `dist/phase3a-evidence/zotero10_collection_context_probe.json`.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// Bundle src/theme/index.ts to a disposable ESM file so Node 26 runs full multi-module
// TypeScript without modifying tsconfig.json or requiring module-type warnings.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-theme-test-"));
const tmpBundle = path.join(tmpDir, "theme.mjs");
const esbuildBin = path.resolve(
  process.platform === "win32"
    ? "node_modules/.bin/esbuild.cmd"
    : "node_modules/.bin/esbuild",
);
execFileSync(esbuildBin, [
  path.resolve("src/theme/index.ts"),
  "--bundle",
  "--format=esm",
  "--platform=node",
  `--outfile=${tmpBundle}`,
]);
const {
  BUILT_IN_THEME_IDS,
  POS_CATEGORIES,
  THEME_EXPORT_FORMAT,
  THEME_SCHEMA_VERSION,
  THEME_STORAGE_SCHEMA_VERSION,
  ThemeRegistry,
  OpeningContextTracker,
  buildCollectionContextKey,
  parseCollectionContextKey,
  resolveEffectiveThemeConfig,
  loadThemeStorage,
  saveThemeStorage,
  migrateLegacyPrefsToThemeStorage,
  deleteCustomThemeAndRepairRefs,
  removeCollectionOverride,
  clearItemThemeOverride,
  setSparseCategoryEnabled,
  serializeThemeForExport,
  parseImportedTheme,
  createDefaultGlobalThemeConfig,
} = await import(pathToFileURL(tmpBundle).href);
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

function createMemoryRawStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  let writes = 0;
  return {
    get: (k) => map.get(k),
    set: (k, v) => {
      writes++;
      map.set(k, v);
    },
    dump: () => Object.fromEntries(map.entries()),
    getWrites: () => writes,
    resetWrites: () => {
      writes = 0;
    },
  };
}

function makeCustomTheme(overrides = {}) {
  return {
    schemaVersion: THEME_SCHEMA_VERSION,
    id: "custom-ir-reading",
    displayName: "IR Reading",
    kind: "custom",
    version: 1,
    paletteStatus: "custom",
    light: {
      noun: "#1D4ED8",
      verb: "#B91C1C",
      conjunction: "#B45309",
      adjective: "#15803D",
      adverb: "#6D28D9",
      punctuation: "#BE185D",
    },
    dark: {
      noun: "#93C5FD",
      verb: "#FCA5A5",
      conjunction: "#FCD34D",
      adjective: "#86EFAC",
      adverb: "#C4B5FD",
      punctuation: "#F9A8D4",
    },
    categories: {
      noun: { enabled: true },
      verb: { enabled: true },
    },
    punctuation: { enabled: false, bold: false, color: "#BE185D" },
    bionic: { ratio: 0.45 },
    ...overrides,
  };
}

// =============================================================================
// A. Theme Registry & Serialization
// =============================================================================

test("Phase 3A [A]: 5 built-in placeholder themes exist, are deeply read-only, and cannot be renamed/deleted", () => {
  const reg = new ThemeRegistry();
  assert.deepEqual(
    reg.listAll().map((t) => t.id).sort(),
    [...BUILT_IN_THEME_IDS].sort(),
  );
  for (const id of BUILT_IN_THEME_IDS) {
    const t = reg.get(id);
    assert.ok(t);
    assert.equal(t.kind, "built-in");
    assert.equal(t.paletteStatus, "approved");
    assert.throws(() => {
      t.light.noun = "#000000";
    });
    assert.equal(reg.renameTheme(id, "Hacked").reason, "built-in-readonly");
    assert.equal(reg.deleteCustomTheme(id).reason, "built-in-readonly");
    assert.equal(reg.updateCustomTheme(id, t).reason, "built-in-readonly");
  }
});

test("Phase 3A [A]: duplicate IDs rejected, built-in IDs reserved, rename keeps stable ID, clone works", () => {
  const reg = new ThemeRegistry();
  assert.equal(reg.registerCustomTheme(makeCustomTheme()).ok, true);
  assert.equal(reg.registerCustomTheme(makeCustomTheme()).reason, "duplicate-id");
  assert.equal(
    reg.registerCustomTheme(makeCustomTheme({ id: "nord" })).reason,
    "built-in-readonly",
  );

  // Rename changes displayName ONLY; ID reference stays intact
  const renamed = reg.renameTheme("custom-ir-reading", "Security Studies Theme");
  assert.equal(renamed.ok, true);
  assert.equal(renamed.theme.id, "custom-ir-reading");
  assert.equal(renamed.theme.displayName, "Security Studies Theme");
  assert.equal(reg.resolveTheme("custom-ir-reading").fellBack, false);

  // Clone built-in to customize
  const cloned = reg.cloneAsCustom("nord", "nord-personal", "Nord Personal");
  assert.equal(cloned.ok, true);
  assert.equal(cloned.theme.kind, "custom");
  assert.equal(cloned.theme.paletteStatus, "custom");
  assert.equal(reg.isBuiltIn("nord-personal"), false);
});

test("Phase 3A [A]: missing theme falls back safely; single corrupt custom theme never blocks startup", () => {
  const reg = new ThemeRegistry([
    { schemaVersion: 1, id: "broken", displayName: "Broken", light: { noun: "not-a-hex" }, dark: {} },
    { schemaVersion: 99, id: "future", displayName: "Future" },
    makeCustomTheme({ id: "healthy-custom" }),
  ]);
  assert.equal(reg.has("broken"), false);
  assert.equal(reg.has("future"), false);
  assert.equal(reg.has("healthy-custom"), true);
  assert.ok(reg.diagnostics.length >= 2);

  const missing = reg.resolveTheme("does-not-exist", "academic");
  assert.equal(missing.fellBack, true);
  assert.equal(missing.theme.id, "academic");
  assert.ok(missing.warning);
});

test("Phase 3A [A]: theme export/import validates schemaVersion and rejects private fields", () => {
  const json = serializeThemeForExport(makeCustomTheme());
  const parsed = JSON.parse(json);
  assert.equal(parsed.format, THEME_EXPORT_FORMAT);
  assert.equal(parsed.schemaVersion, THEME_SCHEMA_VERSION);
  assert.equal("itemTitle" in parsed.theme, false);

  const reg = new ThemeRegistry();
  const imported = parseImportedTheme(json, reg.get("academic").light);
  assert.equal(imported.ok, true);
  assert.equal(imported.value.id, "custom-ir-reading");

  // Reject private metadata leakage
  const leaked = JSON.stringify({
    ...parsed,
    collectionName: "Classified Dissertation Chapter",
  });
  assert.equal(parseImportedTheme(leaked, reg.get("academic").light).ok, false);

  // Reject unknown schemaVersion
  const future = JSON.stringify({ ...parsed, schemaVersion: 42 });
  assert.equal(parseImportedTheme(future, reg.get("academic").light).ok, false);

  // Reject invalid color & out-of-range bionic ratio
  const badRatio = makeCustomTheme({ bionic: { ratio: 1.5 } });
  const badRes = reg.registerCustomTheme(badRatio);
  assert.equal(badRes.ok, false);
});

// =============================================================================
// B. 3-Tier Configuration Inheritance & Sparse Overrides
// =============================================================================

test("Phase 3A [B]: Global -> Collection -> Item precedence, sparse inheritance, explicit false/zero, clearing, propagation", () => {
  const reg = new ThemeRegistry([makeCustomTheme()]);
  const colKey = buildCollectionContextKey("user", 1, "COLA0001");
  const ctx = {
    contextKey: colKey,
    libraryID: 1,
    libraryType: "user",
    collectionKey: "COLA0001",
    parentCollectionKey: "PARENT01",
    capturedAt: 1000,
    source: "pane-selection",
  };
  const parentKey = buildCollectionContextKey("user", 1, "PARENT01");

  const globalConfig = {
    themeId: "academic",
    masterEnabled: true,
    categories: {
      noun: { enabled: true },
      verb: { enabled: true },
      conjunction: { enabled: false },
    },
    light: { noun: "#1111AA" },
    bionic: { ratio: 0.5 },
  };

  // Global only
  const gOnly = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig,
    readerAppearance: "light",
  });
  assert.equal(gOnly.themeId, "academic");
  assert.equal(gOnly.categories.noun.enabled, true);
  assert.equal(gOnly.palette.noun, "#1111AA");
  assert.equal(gOnly.provenance.themeId, "global");
  assert.equal(gOnly.provenance.categories.noun.enabled, "global");

  // Parent collection override MUST NOT recursively apply to child opening collection!
  const parentOnlyOverrides = {
    [parentKey]: { themeId: "nord" },
  };
  const childRes = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig,
    openingContext: ctx,
    collectionOverrides: parentOnlyOverrides,
    readerAppearance: "light",
  });
  assert.equal(childRes.themeId, "academic", "No recursive parent collection inheritance");
  assert.equal(childRes.provenance.appliedCollectionContextKey, null);

  // Opening collection override (sparse: only themeId + verb=false)
  const collectionOverrides = {
    [colKey]: {
      themeId: "custom-ir-reading",
      categories: { verb: { enabled: false } },
      bionic: { ratio: 0.35 },
    },
  };
  const colRes = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig,
    openingContext: ctx,
    collectionOverrides,
    readerAppearance: "light",
  });
  assert.equal(colRes.themeId, "custom-ir-reading");
  assert.equal(colRes.categories.verb.enabled, false, "Explicit false overrides theme/global true");
  assert.equal(colRes.categories.noun.enabled, true, "Noun comes from newly selected custom-ir-reading theme");
  assert.equal(colRes.bionic.ratio, 0.35);
  assert.equal(colRes.provenance.categories.verb.enabled, "collection");
  // Phase 3A R1 Theme Selection Boundary: valid collection.themeId recomputes visual fields from chosen theme!
  assert.equal(colRes.provenance.categories.noun.enabled, "theme");

  // Item override (explicit bionic.ratio = 0 -> color-only mode; explicit verb = true)
  const itemOv = setSparseCategoryEnabled({ bionic: { ratio: 0 } }, "verb", true);
  assert.equal("noun" in (itemOv.categories || {}), false, "Sparse write must NOT snapshot sibling noun");
  const itemRes = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig,
    openingContext: ctx,
    collectionOverrides,
    itemOverride: itemOv,
    readerAppearance: "light",
  });
  assert.equal(itemRes.themeId, "custom-ir-reading");
  assert.equal(itemRes.categories.verb.enabled, true);
  assert.equal(itemRes.bionic.ratio, 0, "Explicit zero MUST override collection 0.35");
  assert.equal(itemRes.bionic.colorOnlyMode, true);
  assert.equal(itemRes.categories.verb.effectiveBionicEnabled, false);
  assert.equal(itemRes.provenance.bionicRatio, "item");

  // When collection does NOT specify themeId, global changes propagate cleanly to unoverridden fields
  const updatedGlobal = { ...globalConfig, categories: { ...globalConfig.categories, conjunction: { enabled: true } } };
  const sparseCollectionOverrides = {
    [colKey]: {
      categories: { verb: { enabled: false } },
      bionic: { ratio: 0.35 },
    },
  };
  const propRes = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig: updatedGlobal,
    openingContext: ctx,
    collectionOverrides: sparseCollectionOverrides,
    itemOverride: itemOv,
    readerAppearance: "light",
  });
  assert.equal(propRes.categories.conjunction.enabled, true);
  assert.equal(propRes.provenance.categories.conjunction.enabled, "global");

  // When collection DOES specify a valid themeId, global visual changes do NOT bleed across the boundary
  const boundaryRes = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig: updatedGlobal,
    openingContext: ctx,
    collectionOverrides,
    itemOverride: itemOv,
    readerAppearance: "light",
  });
  assert.equal(boundaryRes.categories.conjunction.enabled, false);
  assert.equal(boundaryRes.provenance.categories.conjunction.enabled, "built-in-default");
});

// =============================================================================
// C. Opening Collection Context (Unit / Simulation Layer)
// =============================================================================

test("Phase 3A [C-sim]: multi-collection item, no context, pane switch stability, cross-library isolation, deleted collection", () => {
  const tracker = new OpeningContextTracker();
  const readerA = { id: "rA" };
  const readerB = { id: "rB" };
  const readerNone = { id: "rNone" };

  const colAKey = buildCollectionContextKey("user", 1, "AAAA1111");
  const colBKey = buildCollectionContextKey("user", 1, "BBBB2222");
  const groupColAKey = buildCollectionContextKey("group", 2, "AAAA1111");
  assert.notEqual(colAKey, groupColAKey, "Same collectionKey in different libraries MUST NOT collide");
  assert.equal(parseCollectionContextKey(groupColAKey).libraryID, 2);
  assert.equal(parseCollectionContextKey(groupColAKey).libraryType, "group");

  tracker.setContext(readerA, "tab-A", {
    contextKey: colAKey,
    libraryID: 1,
    libraryType: "user",
    collectionKey: "AAAA1111",
    capturedAt: 1,
    source: "pane-selection",
  });
  tracker.setContext(readerB, "tab-B", {
    contextKey: colBKey,
    libraryID: 1,
    libraryType: "user",
    collectionKey: "BBBB2222",
    capturedAt: 2,
    source: "pane-selection",
  });
  tracker.setContext(readerNone, "tab-None", null);

  const reg = new ThemeRegistry();
  const collectionOverrides = {
    [colAKey]: { themeId: "nord" },
    [colBKey]: { themeId: "solarized" },
    [groupColAKey]: { themeId: "gruvbox" },
  };
  const globalConfig = createDefaultGlobalThemeConfig();

  // Same item opened from Col A vs Col B vs My Library / Search (null context)
  assert.equal(
    resolveEffectiveThemeConfig({
      registry: reg,
      globalConfig,
      openingContext: tracker.getContext(readerA, "tab-A"),
      collectionOverrides,
      readerAppearance: "light",
    }).themeId,
    "nord",
  );
  assert.equal(
    resolveEffectiveThemeConfig({
      registry: reg,
      globalConfig,
      openingContext: tracker.getContext(readerB, "tab-B"),
      collectionOverrides,
      readerAppearance: "light",
    }).themeId,
    "solarized",
  );
  assert.equal(
    resolveEffectiveThemeConfig({
      registry: reg,
      globalConfig,
      openingContext: tracker.getContext(readerNone, "tab-None"),
      collectionOverrides,
      readerAppearance: "light",
    }).themeId,
    "academic",
  );

  // Deleted/invalid collection falls back safely to global
  const deletedRes = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig,
    openingContext: tracker.getContext(readerB, "tab-B"),
    collectionOverrides,
    readerAppearance: "light",
    isCollectionValid: (ctx) => ctx.collectionKey !== "BBBB2222",
  });
  assert.equal(deletedRes.themeId, "academic");
  assert.ok(deletedRes.warnings.some((w) => w.includes("invalid or deleted")));

  // Clearing reader tab releases context
  tracker.clearReader(readerA, "tab-A");
  assert.equal(tracker.getContext(readerA, "tab-A"), null);
});

// =============================================================================
// D. Appearance (Light / Dark)
// =============================================================================

test("Phase 3A [D]: Light/Dark palette resolution follows reader appearance, invalid falls back to light, never mutates theme", () => {
  const reg = new ThemeRegistry([makeCustomTheme()]);
  const before = JSON.stringify(reg.get("custom-ir-reading"));
  const globalConfig = { themeId: "custom-ir-reading" };

  const lightRes = resolveEffectiveThemeConfig({ registry: reg, globalConfig, readerAppearance: "light" });
  const darkRes = resolveEffectiveThemeConfig({ registry: reg, globalConfig, readerAppearance: "dark" });
  const badRes = resolveEffectiveThemeConfig({ registry: reg, globalConfig, readerAppearance: "sepia-invalid" });

  assert.equal(lightRes.palette.noun, "#1D4ED8");
  assert.equal(darkRes.palette.noun, "#93C5FD");
  assert.equal(badRes.appearance, "light");
  assert.equal(badRes.provenance.appearance, "fallback");
  assert.equal(JSON.stringify(reg.get("custom-ir-reading")), before);
});

// =============================================================================
// E. Storage, Migration & Lifecycle Repair
// =============================================================================

test("Phase 3A [E]: legacy migration is non-destructive, idempotent, preserves corrupt JSON & unknown schemaVersion", () => {
  const fixturePath = path.resolve("tests/fixtures/phase3a/legacy-prefs-fixture.json");
  const legacyFixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  const store = createMemoryRawStore(legacyFixture);

  const m1 = migrateLegacyPrefsToThemeStorage(store, "themeStorageV1", "2026-12-30T00:00:00Z");
  assert.equal(m1.status, "migrated");
  assert.equal(m1.wrote, true);
  assert.equal(m1.migratedItemOverrides, 2);

  // Repeated migration is strictly idempotent (zero writes!)
  store.resetWrites();
  const m2 = migrateLegacyPrefsToThemeStorage(store, "themeStorageV1", "2026-12-30T01:00:00Z");
  assert.equal(m2.status, "already-migrated");
  assert.equal(m2.wrote, false);
  assert.equal(store.getWrites(), 0);

  // Read-only load produces zero writes
  const loaded = loadThemeStorage(store);
  assert.equal(loaded.status, "ok");
  assert.equal(store.getWrites(), 0);
  assert.equal(loaded.state.schemaVersion, THEME_STORAGE_SCHEMA_VERSION);
  assert.equal(loaded.state.items["101"].categories.verb.enabled, true);
  assert.equal("noun" in (loaded.state.items["101"].categories || {}), false);

  // Corrupt JSON preserved untouched (never overwritten with {})
  const corruptRaw = "{broken-json!!!";
  const corruptStore = createMemoryRawStore({ themeStorageV1: corruptRaw });
  const cLoad = loadThemeStorage(corruptStore);
  assert.equal(cLoad.status, "corrupt-json");
  assert.equal(cLoad.rawPreserved, true);
  assert.equal(corruptStore.get("themeStorageV1"), corruptRaw);
  assert.equal(corruptStore.getWrites(), 0);
  assert.equal(migrateLegacyPrefsToThemeStorage(corruptStore).status, "skipped-corrupt-v1");
  assert.equal(corruptStore.get("themeStorageV1"), corruptRaw);

  // Unknown schemaVersion preserved untouched
  const futureRaw = JSON.stringify({ schemaVersion: 99, global: { themeId: "future-theme" } });
  const futureStore = createMemoryRawStore({ themeStorageV1: futureRaw });
  const fLoad = loadThemeStorage(futureStore);
  assert.equal(fLoad.status, "unknown-schema-version");
  assert.equal(fLoad.rawPreserved, true);
  assert.equal(futureStore.get("themeStorageV1"), futureRaw);
  assert.equal(migrateLegacyPrefsToThemeStorage(futureStore).status, "skipped-unknown-schema");

  // Delete custom theme repairs all dangling refs cleanly
  const reg = new ThemeRegistry([makeCustomTheme({ id: "temp-custom" })]);
  const state = {
    schemaVersion: 1,
    global: { themeId: "temp-custom" },
    customThemes: reg.listCustom(),
    collections: { "lib:user:1:col:AAAA1111": { themeId: "temp-custom" } },
    items: { "42": { themeId: "temp-custom", bionic: { ratio: 0.4 } } },
  };
  const repair = deleteCustomThemeAndRepairRefs(state, reg, "temp-custom", "academic");
  assert.equal(repair.ok, true);
  assert.equal(repair.repairedGlobal, true);
  assert.equal(repair.repairedCollections, 1);
  assert.equal(repair.repairedItems, 1);
  assert.equal(state.global.themeId, "academic");
  assert.equal("lib:user:1:col:AAAA1111" in state.collections, false);
  assert.equal(state.items["42"].themeId, undefined);
  assert.equal(state.items["42"].bionic.ratio, 0.4);
  assert.equal(clearItemThemeOverride(state, "42"), true);
  state.collections["lib:user:1:col:DEAD9999"] = { themeId: "nord" };
  assert.equal(removeCollectionOverride(state, "lib:user:1:col:DEAD9999"), true);
  saveThemeStorage(store, state);
});

// =============================================================================
// F. Product Semantics
// =============================================================================

test("Phase 3A [F]: product semantics (coloring off disables bionic, ratio 0 keeps coloring, ADJ/ADV reserved, punctuation independent)", () => {
  const reg = new ThemeRegistry();
  const res = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig: {
      themeId: "academic",
      categories: {
        noun: { enabled: true },
        verb: { enabled: false },
        conjunction: { enabled: true },
        adjective: { enabled: true },
        adverb: { enabled: false },
      },
      punctuation: { enabled: true, bold: true },
      bionic: { ratio: 0.5 },
    },
    readerAppearance: "light",
  });

  // All 5 POS categories present
  for (const cat of POS_CATEGORIES) {
    assert.ok(res.categories[cat]);
  }
  assert.equal(res.categories.noun.effectiveBionicEnabled, true);
  assert.equal(res.categories.verb.effectiveBionicEnabled, false);
  assert.equal(res.categories.verb.preserveOriginalPdfStyle, true);
  assert.equal(res.categories.adjective.enabled, true);
  assert.equal(res.categories.adjective.renderPhase, "active");
  assert.equal(res.categories.adverb.enabled, false);
  assert.equal(res.categories.adverb.renderPhase, "active");
  assert.equal(res.punctuation.participatesInWordBionic, false);
  assert.equal(res.punctuation.enabled, true);
  assert.equal(res.punctuation.bold, true);

  // Ratio === 0 keeps coloring enabled while disabling word bionic bolding
  const colorOnly = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig: {
      themeId: "academic",
      categories: { noun: { enabled: true } },
      punctuation: { enabled: false, bold: true },
      bionic: { ratio: 0 },
    },
    readerAppearance: "light",
  });
  assert.equal(colorOnly.bionic.colorOnlyMode, true);
  assert.equal(colorOnly.categories.noun.enabled, true);
  assert.equal(colorOnly.categories.noun.effectiveBionicEnabled, false);
  assert.equal(colorOnly.categories.noun.preserveOriginalPdfStyle, false);
  assert.equal(colorOnly.punctuation.bold, false, "Disabled punctuation cannot be bold");
});

// =============================================================================
// Phase 3A R1 — Targeted Correction Regression Tests (All 11 Scenarios)
// =============================================================================

test("Phase 3A R1 [1]: fresh global config selecting custom theme applies full theme enabled, ratio, and light/dark palettes", () => {
  const custom = makeCustomTheme({
    id: "custom-repro",
    displayName: "Custom Repro",
    light: {
      noun: "#1D4ED8",
      verb: "#B91C1C",
      conjunction: "#B45309",
      adjective: "#15803D",
      adverb: "#6D28D9",
      punctuation: "#BE185D",
    },
    dark: {
      noun: "#93C5FD",
      verb: "#FCA5A5",
      conjunction: "#FCD34D",
      adjective: "#86EFAC",
      adverb: "#C4B5FD",
      punctuation: "#F9A8D4",
    },
    categories: { noun: { enabled: true } },
    punctuation: { enabled: true, bold: false },
    bionic: { ratio: 0.23 },
  });
  const reg = new ThemeRegistry([custom]);
  const freshGlobal = { ...createDefaultGlobalThemeConfig(), themeId: "custom-repro" };

  const light = resolveEffectiveThemeConfig({ registry: reg, globalConfig: freshGlobal, readerAppearance: "light" });
  const dark = resolveEffectiveThemeConfig({ registry: reg, globalConfig: freshGlobal, readerAppearance: "dark" });

  assert.equal(light.categories.noun.enabled, true);
  assert.equal(light.bionic.ratio, 0.23);
  assert.equal(light.palette.noun, "#1D4ED8");
  assert.equal(light.palette.punctuation, "#BE185D");
  assert.equal(light.provenance.categories.noun.enabled, "theme");
  assert.equal(light.provenance.bionicRatio, "theme");
  assert.equal(light.provenance.categories.noun.color, "theme");

  assert.equal(dark.palette.noun, "#93C5FD");
  assert.equal(dark.palette.punctuation, "#F9A8D4");
  assert.equal(dark.provenance.punctuation.color, "theme");
});

test("Phase 3A R1 [2-3]: legacy default prefs do NOT pollute global overrides; real user prefs (incl. factory-equal via prefHasUserValue) are preserved", () => {
  const factoryDefaults = {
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
  };

  // Case A: prefHasUserValue reports FALSE for every factory default
  const defaultStore = createMemoryRawStore(factoryDefaults);
  defaultStore.hasUserValue = () => false;
  const mDef = migrateLegacyPrefsToThemeStorage(defaultStore, "themeStorageV1", "2026-12-30T00:00:00Z");
  assert.equal(mDef.status, "migrated");
  assert.equal(mDef.migratedGlobalFields, 0);
  const loadedDef = loadThemeStorage(defaultStore);
  assert.equal(loadedDef.state.migration.originConfidence, "user-value-verified");
  assert.equal(loadedDef.state.global.categories, undefined);
  assert.equal(loadedDef.state.global.light, undefined);
  assert.equal(loadedDef.state.global.punctuation, undefined);

  // Switching to custom theme after default migration applies custom theme fully!
  const custom = makeCustomTheme({
    id: "custom-after-mig",
    categories: { noun: { enabled: true } },
    bionic: { ratio: 0.23 },
    light: { noun: "#1D4ED8", verb: "#B91C1C", conjunction: "#B45309", adjective: "#15803D", adverb: "#6D28D9", punctuation: "#BE185D" },
    dark: { noun: "#93C5FD", verb: "#FCA5A5", conjunction: "#FCD34D", adjective: "#86EFAC", adverb: "#C4B5FD", punctuation: "#F9A8D4" },
    punctuation: { enabled: true, bold: false },
  });
  const reg = new ThemeRegistry([custom]);
  const switchedGlobal = { ...loadedDef.state.global, themeId: "custom-after-mig" };
  const effLight = resolveEffectiveThemeConfig({ registry: reg, globalConfig: switchedGlobal, readerAppearance: "light" });
  const effDark = resolveEffectiveThemeConfig({ registry: reg, globalConfig: switchedGlobal, readerAppearance: "dark" });
  assert.equal(effLight.palette.noun, "#1D4ED8");
  assert.equal(effDark.palette.punctuation, "#F9A8D4");
  assert.equal(effLight.categories.noun.enabled, true);
  assert.equal(effLight.bionic.ratio, 0.23);

  // Case B: Without prefHasUserValue, exact factory defaults are skipped, non-default preserved
  const heuristicStore = createMemoryRawStore({
    ...factoryDefaults,
    verbHighlightColor: "#E53935",
    highlightVerbs: true,
  });
  const mHeur = migrateLegacyPrefsToThemeStorage(heuristicStore, "themeStorageV1", "2026-12-30T00:00:00Z");
  assert.equal(mHeur.migratedGlobalFields, 2);
  const loadedHeur = loadThemeStorage(heuristicStore);
  assert.equal(loadedHeur.state.migration.originConfidence, "heuristic-no-prefHasUserValue");
  assert.equal(loadedHeur.state.global.light.verb, "#E53935");
  assert.equal(loadedHeur.state.global.categories.verb.enabled, true);
  assert.equal(loadedHeur.state.global.light.noun, undefined);

  // Case C: Real user who explicitly saved a value equal to factory default (#FF5252) IS preserved when prefHasUserValue is true!
  const explicitUserStore = createMemoryRawStore(factoryDefaults);
  explicitUserStore.hasUserValue = (k) => k === "verbHighlightColor" || k === "highlightNouns";
  migrateLegacyPrefsToThemeStorage(explicitUserStore, "themeStorageV1", "2026-12-30T00:00:00Z");
  const loadedUser = loadThemeStorage(explicitUserStore);
  assert.equal(loadedUser.state.global.light.verb, "#FF5252");
  assert.equal(loadedUser.state.global.categories.noun.enabled, false);
  assert.equal(loadedUser.state.global.light.noun, undefined);
});

test("Phase 3A R1 [4-6]: Theme Selection Boundary (Global Academic -> Collection Nord -> Item Gruvbox), single-field override, clearing item themeId", () => {
  const reg = new ThemeRegistry();
  const colKey = buildCollectionContextKey("user", 1, "BOND0001");
  const ctx = {
    contextKey: colKey,
    libraryID: 1,
    libraryType: "user",
    collectionKey: "BOND0001",
    capturedAt: 1,
    source: "pane-selection",
  };
  const globalConfig = {
    themeId: "academic",
    masterEnabled: false, // non-visual runtime setting: MUST persist across theme switches!
    categories: { verb: { enabled: true } },
    light: { noun: "#112233" },
    bionic: { ratio: 0.7 },
  };

  // Collection switches to Nord with its own single override (noun.enabled=true)
  const colNord = {
    themeId: "nord",
    categories: { noun: { enabled: true } },
  };
  const resCol = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig,
    openingContext: ctx,
    collectionOverrides: { [colKey]: colNord },
    readerAppearance: "light",
  });
  assert.equal(resCol.themeId, "nord");
  assert.equal(resCol.provenance.themeId, "collection");
  assert.equal(resCol.categories.noun.enabled, true);
  assert.equal(resCol.provenance.categories.noun.enabled, "collection");
  // Global visual overrides (e.g. ratio=0.19, noun light override) MUST NOT bleed across Nord theme boundary!
  // Note: Per Phase 3C §1.6, all 5 built-in themes default N/V/C ON and ADJ/ADV OFF.
  assert.equal(resCol.categories.verb.enabled, true);
  assert.equal(resCol.provenance.categories.verb.enabled, "theme");
  assert.equal(resCol.categories.adjective.enabled, false);
  assert.equal(resCol.provenance.categories.adjective.enabled, "theme");
  assert.equal(resCol.palette.noun, reg.get("nord").light.noun);
  assert.equal(resCol.provenance.categories.noun.color, "theme");
  assert.equal(resCol.bionic.ratio, 0.5);
  assert.equal(resCol.provenance.bionicRatio, "theme");
  // Non-visual masterEnabled persists independently!
  assert.equal(resCol.masterEnabled, false);
  assert.equal(resCol.provenance.masterEnabled, "global");

  // Collection WITHOUT themeId modifying single field inherits Global theme & sibling fields!
  const resColSingle = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig,
    openingContext: ctx,
    collectionOverrides: { [colKey]: { categories: { adjective: { enabled: true } } } },
    readerAppearance: "light",
  });
  assert.equal(resColSingle.themeId, "academic");
  assert.equal(resColSingle.categories.verb.enabled, true);
  assert.equal(resColSingle.categories.adjective.enabled, true);
  assert.equal(resColSingle.palette.noun, "#112233");
  assert.equal(resColSingle.bionic.ratio, 0.7);
  assert.equal(resColSingle.provenance.categories.adjective.enabled, "collection");
  assert.equal(resColSingle.provenance.categories.verb.enabled, "global");

  // Item switches to Gruvbox with its own override (bionic.ratio = 0)
  const itemGruv = {
    themeId: "gruvbox",
    bionic: { ratio: 0 },
  };
  const resItem = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig,
    openingContext: ctx,
    collectionOverrides: { [colKey]: colNord },
    itemOverride: itemGruv,
    readerAppearance: "light",
  });
  assert.equal(resItem.themeId, "gruvbox");
  assert.equal(resItem.provenance.themeId, "item");
  // Note: Per Phase 3C §1.6, Gruvbox defaults noun=true; prove provenance comes from "theme"
  // (Nord's collection override does NOT bleed across the Gruvbox theme boundary).
  assert.equal(resItem.categories.noun.enabled, true);
  assert.equal(resItem.provenance.categories.noun.enabled, "theme");
  assert.equal(resItem.bionic.ratio, 0);
  assert.equal(resItem.bionic.colorOnlyMode, true);
  assert.equal(resItem.provenance.bionicRatio, "item");
  assert.equal(resItem.masterEnabled, false);

  // Clear item.themeId -> restores Nord + Collection override + remaining Item sparse ratio=0!
  const itemCleared = { ...itemGruv };
  delete itemCleared.themeId;
  const resCleared = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig,
    openingContext: ctx,
    collectionOverrides: { [colKey]: colNord },
    itemOverride: itemCleared,
    readerAppearance: "light",
  });
  assert.equal(resCleared.themeId, "nord");
  assert.equal(resCleared.provenance.themeId, "collection");
  assert.equal(resCleared.categories.noun.enabled, true);
  assert.equal(resCleared.provenance.categories.noun.enabled, "collection");
  assert.equal(resCleared.bionic.ratio, 0);
  assert.equal(resCleared.provenance.bionicRatio, "item");
});

test("Phase 3A R1 [7-11]: punctuation light/dark precedence, attachment isolation, missing/invalid theme fallback, provenance consistency", () => {
  // Even if a legacy custom theme carries generic punctuation.color, appearance palette wins!
  const legacyPunctTheme = makeCustomTheme({
    id: "legacy-punct",
    light: { noun: "#111111", verb: "#222222", conjunction: "#333333", adjective: "#444444", adverb: "#555555", punctuation: "#BE185D" },
    dark: { noun: "#AAAAAA", verb: "#BBBBBB", conjunction: "#CCCCCC", adjective: "#DDDDDD", adverb: "#EEEEEE", punctuation: "#F9A8D4" },
    punctuation: { enabled: true, bold: true, color: "#123456" },
  });
  const reg = new ThemeRegistry([legacyPunctTheme]);
  const g = { themeId: "legacy-punct" };
  assert.equal(
    resolveEffectiveThemeConfig({ registry: reg, globalConfig: g, readerAppearance: "light" }).punctuation.color,
    "#BE185D",
  );
  assert.equal(
    resolveEffectiveThemeConfig({ registry: reg, globalConfig: g, readerAppearance: "dark" }).punctuation.color,
    "#F9A8D4",
  );

  // Explicit false & ratio=0 preserved + attachment-level isolation
  // (Phase 3B R1 moved N/V/C=true defaults into `academic`, so pin verb=false explicitly
  // on global here to isolate att1 inheritance vs att2 item override.)
  const state = {
    schemaVersion: 1,
    global: { themeId: "academic", categories: { noun: { enabled: true }, verb: { enabled: false } }, bionic: { ratio: 0.5 } },
    customThemes: [],
    collections: {},
    items: {
      "201": { categories: { noun: { enabled: false } }, bionic: { ratio: 0 } },
      "202": { categories: { verb: { enabled: true } } },
    },
  };
  const att1 = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig: state.global,
    itemOverride: state.items["201"],
    readerAppearance: "light",
  });
  const att2 = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig: state.global,
    itemOverride: state.items["202"],
    readerAppearance: "light",
  });
  assert.equal(att1.categories.noun.enabled, false);
  assert.equal(att1.bionic.ratio, 0);
  assert.equal(att1.categories.verb.enabled, false);
  assert.equal(att2.categories.noun.enabled, true);
  assert.equal(att2.categories.verb.enabled, true);
  assert.equal(att2.bionic.ratio, 0.5);

  // Missing theme at Item scope safely keeps parent effective theme & overrides
  const badItem = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig: state.global,
    itemOverride: { themeId: "nonexistent-theme" },
    readerAppearance: "light",
  });
  assert.equal(badItem.themeId, "academic");
  assert.equal(badItem.provenance.themeId, "fallback");
  assert.equal(badItem.categories.noun.enabled, true);
  assert.ok(badItem.warnings.some((w) => w.includes("nonexistent-theme")));

  // Missing theme at Global scope falls back to academic safely
  const badGlobal = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig: { themeId: "ghost-global" },
    readerAppearance: "light",
  });
  assert.equal(badGlobal.themeId, "academic");
  assert.equal(badGlobal.provenance.themeId, "fallback");
});
