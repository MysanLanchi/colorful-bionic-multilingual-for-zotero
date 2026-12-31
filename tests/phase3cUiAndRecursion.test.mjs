/**
 * Phase 3C — Recursive Inheritance, Manual Context, Theme Management & UI Semantics Tests
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-p3c-test-"));
const bundlePath = path.join(tmpDir, "theme.mjs");
execFileSync(
  path.resolve("node_modules/.bin/esbuild"),
  [
    path.resolve("src/theme/index.ts"),
    "--bundle",
    "--format=esm",
    "--platform=node",
    `--outfile=${bundlePath}`,
  ],
  { stdio: "inherit" },
);

const mod = await import(bundlePath);
const {
  THEME_STORAGE_PREF_KEY,
  ThemeRuntimeManager,
  ThemeRegistry,
  buildCollectionContextKey,
  buildCollectionAncestorChain,
  resolveEffectiveThemeConfig,
  CANDIDATE_BUILT_IN_PALETTES,
  PREVIEW_SAMPLES,
  renderPreviewTokens,
  createPlaceholderBuiltInThemes,
} = mod;

function createMemoryStore() {
  const map = new Map();
  let writes = 0;
  return {
    get: (k) => map.get(k),
    set: (k, v) => {
      writes++;
      map.set(k, v);
    },
    hasUserValue: () => false,
    getWrites: () => writes,
    resetWrites: () => {
      writes = 0;
    },
    rawMap: map,
  };
}

function makeViewWin(scheme = "light", bg = "#FFFFFF") {
  return {
    document: {
      documentElement: {
        getAttribute: (k) => (k === "data-color-scheme" ? scheme : null),
        style: { getPropertyValue: (k) => (k === "--background-color" ? bg : "") },
      },
    },
  };
}

test("Phase 3C [Built-ins]: 5 distinct candidate Light/Dark palettes, Academic Dark unique, all default N/V/C ON + ratio 0.5", () => {
  const themes = createPlaceholderBuiltInThemes();
  assert.equal(themes.length, 5);
  const darkFingerprints = new Set();
  const lightFingerprints = new Set();

  for (const t of themes) {
    assert.equal(t.paletteStatus, "approved");
    assert.equal(t.categories.noun.enabled, true);
    assert.equal(t.categories.verb.enabled, true);
    assert.equal(t.categories.conjunction.enabled, true);
    assert.equal(t.categories.adjective.enabled, false);
    assert.equal(t.categories.adverb.enabled, false);
    assert.equal(t.punctuation.enabled, false);
    assert.equal(t.bionic.ratio, 0.5);

    const lf = JSON.stringify(t.light);
    const df = JSON.stringify(t.dark);
    assert.notEqual(lf, df, `${t.id} light and dark palettes must differ`);
    lightFingerprints.add(lf);
    darkFingerprints.add(df);
  }
  assert.equal(lightFingerprints.size, 5, "All 5 built-in light palettes must be distinct");
  assert.equal(darkFingerprints.size, 5, "All 5 built-in dark palettes must be distinct (Academic Dark NOT copied)");
  assert.ok(CANDIDATE_BUILT_IN_PALETTES.academic.dark.noun !== CANDIDATE_BUILT_IN_PALETTES.nord.dark.noun);
});

test("Phase 3C [A]: 3-level recursive collection inheritance, Theme Selection Boundary, sparse overrides, explicit false/0 & provenance", () => {
  // Tree: Root(POLSCI01) -> Mid(IRSECU02) -> Leaf(NUCLEAR3)
  const tree = {
    "lib:user:1:col:POLSCI01": { libraryType: "user", libraryID: 1, collectionKey: "POLSCI01", parentCollectionKey: null, displayName: "Political Science" },
    "lib:user:1:col:IRSECU02": { libraryType: "user", libraryID: 1, collectionKey: "IRSECU02", parentCollectionKey: "POLSCI01", displayName: "International Relations" },
    "lib:user:1:col:NUCLEAR3": { libraryType: "user", libraryID: 1, collectionKey: "NUCLEAR3", parentCollectionKey: "IRSECU02", displayName: "Security Studies" },
  };
  const store = createMemoryStore();
  const rt = new ThemeRuntimeManager(store, {
    collectionLookup: (libID, libType, key) => tree[`lib:${libType}:${libID}:col:${key}`] ?? null,
  });
  rt.init();

  // Root = Nord + explicit noun light override
  rt.setScopeThemeId("collection", { contextKey: "lib:user:1:col:POLSCI01" }, "nord");
  rt.setScopeCategoryColor("collection", { contextKey: "lib:user:1:col:POLSCI01" }, "light", "noun", "#003366");
  // Mid = inherits Nord, overrides noun color & ratio=0 (explicit zero!)
  rt.setScopeCategoryColor("collection", { contextKey: "lib:user:1:col:IRSECU02" }, "light", "noun", "#114477");
  rt.setScopeBionicRatio("collection", { contextKey: "lib:user:1:col:IRSECU02" }, 0);
  // Leaf = inherits Mid, explicitly disables verbs (explicit false!)
  rt.setScopeCategoryEnabled("collection", { contextKey: "lib:user:1:col:NUCLEAR3" }, "verb", false);

  const reader = { itemID: 500, tabID: "tab-rec" };
  const manualRes = rt.setManualCollectionContext(reader, "lib:user:1:col:NUCLEAR3");
  assert.equal(manualRes.ok, true);
  assert.equal(manualRes.context.displayPath, "Political Science / International Relations / Security Studies");

  const eff = rt.resolveForReader(reader, makeViewWin("light", "#FFFFFF"));
  assert.equal(eff.themeId, "nord");
  assert.equal(eff.provenance.themeId, "parent-collection");
  assert.equal(eff.provenance.themeSourceLabel, "Political Science");
  assert.equal(eff.provenance.themeViaManualContext, true);
  assert.equal(eff.palette.noun, "#114477");
  assert.equal(eff.provenance.categories.noun.colorDetail.sourceLabel, "International Relations");
  assert.equal(eff.bionic.ratio, 0, "Explicit ratio=0 inherited from middle ancestor");
  assert.equal(eff.bionic.colorOnlyMode, true);
  assert.equal(eff.categories.verb.enabled, false, "Explicit false on leaf overrides theme true");
  assert.equal(eff.provenance.categories.verb.enabledDetail.sourceLabel, "Security Studies");
  assert.deepEqual(eff.provenance.collectionChainKeys, [
    "lib:user:1:col:POLSCI01",
    "lib:user:1:col:IRSECU02",
    "lib:user:1:col:NUCLEAR3",
  ]);

  // Now impose Theme Selection Boundary on Leaf: Gruvbox!
  // Ancestor visual overrides (#114477, ratio=0) MUST NOT bleed across Gruvbox boundary!
  rt.setScopeThemeId("collection", { contextKey: "lib:user:1:col:NUCLEAR3" }, "gruvbox");
  const effBoundary = rt.resolveForReader(reader, makeViewWin("light", "#FFFFFF"));
  assert.equal(effBoundary.themeId, "gruvbox");
  assert.equal(effBoundary.provenance.themeId, "collection");
  assert.equal(effBoundary.bionic.ratio, 0.5, "Ancestor ratio=0 MUST NOT bleed across Gruvbox theme boundary");
  assert.equal(effBoundary.palette.noun, CANDIDATE_BUILT_IN_PALETTES.gruvbox.light.noun);
  assert.equal(effBoundary.categories.verb.enabled, false, "Leaf's own explicit verb=false stays active");
});

test("Phase 3C [A]: cycle detection, cross-library isolation & missing parent safety", () => {
  // Cycle: A -> B -> A
  const cyclic = {
    "lib:user:1:col:AAAA1111": { libraryType: "user", libraryID: 1, collectionKey: "AAAA1111", parentCollectionKey: "BBBB2222", displayName: "A" },
    "lib:user:1:col:BBBB2222": { libraryType: "user", libraryID: 1, collectionKey: "BBBB2222", parentCollectionKey: "AAAA1111", displayName: "B" },
  };
  const cycRes = buildCollectionAncestorChain(
    {
      contextKey: "lib:user:1:col:AAAA1111",
      libraryID: 1,
      libraryType: "user",
      collectionKey: "AAAA1111",
      capturedAt: 1,
      source: "manual",
    },
    (libID, libType, key) => cyclic[`lib:${libType}:${libID}:col:${key}`] ?? null,
  );
  assert.equal(cycRes.chain.length, 2);
  assert.ok(cycRes.warnings.some((w) => w.includes("Cycle detected")));

  // Cross-library isolation: group library 2 MUST NOT inherit user library 1 override
  const store = createMemoryStore();
  const rt = new ThemeRuntimeManager(store, {
    collectionLookup: (libID, libType, key) => ({
      libraryType: libType,
      libraryID: libID,
      collectionKey: key,
      parentCollectionKey: null,
      displayName: "SameName",
    }),
  });
  rt.init();
  rt.setScopeThemeId("collection", { contextKey: buildCollectionContextKey("user", 1, "SAME0001") }, "nord");
  const grpReader = { itemID: 55, tabID: "t-grp" };
  rt.setManualCollectionContext(grpReader, buildCollectionContextKey("group", 2, "SAME0001"));
  assert.equal(rt.resolveForReader(grpReader, makeViewWin("light", "#FFFFFF")).themeId, "academic");
});

test("Phase 3C [B]: confirmed-only auto context rejects heuristic; manual context is session-only and never mutates overrides", () => {
  const cols = {
    "lib:user:1:col:COLNORD1": { libraryType: "user", libraryID: 1, collectionKey: "COLNORD1", parentCollectionKey: null, displayName: "IR" },
    "lib:user:1:col:COLGRUV2": { libraryType: "user", libraryID: 1, collectionKey: "COLGRUV2", parentCollectionKey: null, displayName: "Methods" },
  };
  const store = createMemoryStore();
  const rt = new ThemeRuntimeManager(store, {
    collectionLookup: (libID, libType, key) => cols[`lib:${libType}:${libID}:col:${key}`] ?? null,
  });
  rt.init();
  rt.setScopeThemeId("collection", { contextKey: "lib:user:1:col:COLNORD1" }, "nord");
  rt.setScopeThemeId("collection", { contextKey: "lib:user:1:col:COLGRUV2" }, "gruvbox");
  store.resetWrites();

  // Heuristic pane-selection-inferred MUST be rejected on auto-capture -> Global!
  const rHeur = { itemID: 101, tabID: "t-heur" };
  assert.equal(
    rt.captureOpeningContextIfNew(rHeur, {
      explicitContext: {
        contextKey: "lib:user:1:col:COLNORD1",
        libraryID: 1,
        libraryType: "user",
        collectionKey: "COLNORD1",
        capturedAt: 1,
        source: "pane-selection-inferred",
      },
    }),
    null,
  );
  assert.equal(rt.resolveForReader(rHeur, makeViewWin("light", "#FFFFFF")).themeId, "academic");

  // Manual context switches session reading context with ZERO persistence writes!
  assert.equal(rt.setManualCollectionContext(rHeur, "lib:user:1:col:COLNORD1").ok, true);
  assert.equal(rt.getOpeningContextConfidence(rHeur), "manual");
  assert.equal(rt.resolveForReader(rHeur, makeViewWin("light", "#FFFFFF")).themeId, "nord");

  assert.equal(rt.setManualCollectionContext(rHeur, "lib:user:1:col:COLGRUV2").ok, true);
  assert.equal(rt.resolveForReader(rHeur, makeViewWin("light", "#FFFFFF")).themeId, "gruvbox");

  // Invalid/deleted collection rejected safely
  assert.equal(rt.setManualCollectionContext(rHeur, "lib:user:1:col:DELETED9").ok, false);

  // Switch back to Global & verify ZERO item overrides created & ZERO persistence writes!
  assert.equal(rt.setManualCollectionContext(rHeur, null).ok, true);
  assert.equal(rt.resolveForReader(rHeur, makeViewWin("light", "#FFFFFF")).themeId, "academic");
  assert.equal(store.getWrites(), 0, "Manual context switching must NEVER persist writes or create item overrides");
  assert.equal(rt.getState().items["101"], undefined);

  // Close clears session context
  rt.clearReaderContext(rHeur);
  assert.equal(rt.getOpeningContext(rHeur), null);
});

test("Phase 3C [C]: scoped color edit, invalid HEX rejection, Light/Dark isolation, field reset, clear scope, restore global & independent master enable", () => {
  const store = createMemoryStore();
  const rt = new ThemeRuntimeManager(store);
  rt.init();
  store.resetWrites();

  const r1 = { itemID: 201, tabID: "t1" };
  const r2 = { itemID: 202, tabID: "t2" };

  // Invalid/incomplete HEX MUST be rejected with ZERO writes
  assert.equal(rt.setScopeCategoryColor("item", { itemID: 201 }, "light", "noun", "#12G").ok, false);
  assert.equal(rt.setScopeCategoryColor("item", { itemID: 201 }, "light", "noun", "#12").ok, false);
  assert.equal(store.getWrites(), 0);

  // Item 201 Light noun override does NOT touch Dark palette, Academic template, or Item 202
  assert.equal(rt.setScopeCategoryColor("item", { itemID: 201 }, "light", "noun", "#aa22cc").ok, true);
  assert.equal(rt.resolveForReader(r1, makeViewWin("light", "#FFFFFF")).palette.noun, "#AA22CC");
  assert.equal(
    rt.resolveForReader(r1, makeViewWin("dark", "#2E3440")).palette.noun,
    CANDIDATE_BUILT_IN_PALETTES.academic.dark.noun,
  );
  assert.equal(
    rt.resolveForReader(r2, makeViewWin("light", "#FFFFFF")).palette.noun,
    CANDIDATE_BUILT_IN_PALETTES.academic.light.noun,
  );

  // Master enable is independent of theme switches
  rt.setScopeMasterEnabled("item", { itemID: 201 }, false);
  rt.setScopeThemeId("item", { itemID: 201 }, "nord");
  const afterTheme = rt.resolveForReader(r1, makeViewWin("light", "#FFFFFF"));
  assert.equal(afterTheme.themeId, "nord");
  assert.equal(afterTheme.masterEnabled, false);

  // Reset single field restores inherited value
  rt.resetScopeField("item", { itemID: 201 }, "noun.color.light");
  assert.equal(
    rt.resolveForReader(r1, makeViewWin("light", "#FFFFFF")).palette.noun,
    CANDIDATE_BUILT_IN_PALETTES.nord.light.noun,
  );

  // Clear visual overrides at item scope preserves masterEnabled & other scopes!
  rt.clearScopeVisualOverrides("item", { itemID: 201 });
  const afterClear = rt.resolveForReader(r1, makeViewWin("light", "#FFFFFF"));
  assert.equal(afterClear.themeId, "academic");
  assert.equal(afterClear.masterEnabled, false, "masterEnabled must survive visual override clear");

  // Restore global defaults preserves custom themes & item overrides
  const custom = rt.createCustomTheme("Keep Me", "nord");
  assert.equal(custom.ok, true);
  rt.setGlobalThemeId(custom.theme.id);
  rt.restoreGlobalDefaults();
  assert.equal(rt.getState().global.themeId, "academic");
  assert.equal(rt.getRegistry().has(custom.theme.id), true, "Custom themes survive restoreGlobalDefaults");
  assert.equal(rt.getState().items["201"].masterEnabled, false, "Item overrides survive restoreGlobalDefaults");
});

test("Phase 3C [D]: Theme CRUD, rename keeps refs, reference-aware delete policies, built-in protection & safe import/export", () => {
  const store = createMemoryStore();
  const rt = new ThemeRuntimeManager(store);
  rt.init();

  // Built-in protection
  assert.equal(rt.renameCustomTheme("academic", "Renamed").ok, false);
  assert.equal(rt.deleteCustomThemeWithPolicy("academic", { mode: "clear-refs" }).ok, false);

  // Create + duplicate + rename (stable ID preserved across rename!)
  const created = rt.createCustomTheme("Deep Reading", "solarized");
  assert.equal(created.ok, true);
  const stableId = created.theme.id;
  rt.setGlobalThemeId(stableId);
  rt.setScopeThemeId("item", { itemID: 301 }, stableId);
  rt.setScopeThemeId("collection", { contextKey: "lib:user:1:col:REFS0001" }, stableId);

  const renamed = rt.renameCustomTheme(stableId, "Evening Reading");
  assert.equal(renamed.ok, true);
  assert.equal(renamed.theme.id, stableId);
  assert.equal(rt.resolveGlobal("light").themeDisplayName, "Evening Reading");

  const dup = rt.duplicateTheme(stableId, "Evening Copy");
  assert.equal(dup.ok, true);
  assert.notEqual(dup.theme.id, stableId);

  // Export privacy check & round-trip import with duplicate ID safe-copy policy
  const exp = rt.exportThemeJson(stableId);
  assert.equal(exp.ok, true);
  assert.ok(!/itemID|collectionKey|libraryID|Users\//i.test(exp.json));
  const impReject = rt.importThemeJson(exp.json, "reject");
  assert.equal(impReject.ok, false);
  const impCopy = rt.importThemeJson(exp.json, "duplicate-copy");
  assert.equal(impCopy.ok, true);
  assert.equal(impCopy.renamedId, true);
  assert.notEqual(impCopy.theme.id, stableId);

  // Reject malformed JSON, unknown schemaVersion & private fields
  assert.equal(rt.importThemeJson("{bad").ok, false);
  const badSchema = exp.json.replace('"schemaVersion": 1', '"schemaVersion": 99');
  assert.equal(rt.importThemeJson(badSchema).ok, false);
  const privateLeak = JSON.stringify({ ...JSON.parse(exp.json), itemTitle: "Secret Paper" });
  assert.equal(rt.importThemeJson(privateLeak).ok, false);

  // Reference check & delete with clear-refs policy (no dangling IDs!)
  const refs = rt.getThemeReferences(stableId);
  assert.equal(refs.totalCount, 3);
  const del = rt.deleteCustomThemeWithPolicy(stableId, { mode: "clear-refs" });
  assert.equal(del.ok, true);
  assert.equal(rt.getState().global.themeId, "academic");
  assert.equal(rt.getState().items["301"], undefined);
  assert.equal(rt.getState().collections["lib:user:1:col:REFS0001"], undefined);
});

test("Phase 3C [Preview]: offline academic preview samples honor coloring/bionic/ratio=0/punctuation semantics", () => {
  assert.equal(PREVIEW_SAMPLES.length, 2);
  const reg = new ThemeRegistry();

  const effDefault = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig: { themeId: "academic" },
    readerAppearance: "light",
  });
  const tokens = renderPreviewTokens("ir-polsci", effDefault);
  assert.ok(tokens.some((t) => t.kind === "noun" && t.boldPart.length > 0 && t.color));
  assert.ok(tokens.some((t) => t.kind === "adjective" && t.boldPart === "" && t.color === null));
  assert.ok(tokens.some((t) => t.kind === "punctuation" && t.boldWholePunctuation === false && t.color === null));

  const effColorOnly = resolveEffectiveThemeConfig({
    registry: reg,
    globalConfig: { themeId: "nord", bionic: { ratio: 0 }, punctuation: { enabled: true, bold: true } },
    readerAppearance: "dark",
  });
  const coTokens = renderPreviewTokens("quant-socsci", effColorOnly);
  assert.ok(coTokens.filter((t) => t.kind === "noun").every((t) => t.boldPart === "" && t.color !== null));
  assert.ok(coTokens.filter((t) => t.kind === "punctuation").every((t) => t.boldWholePunctuation && t.color !== null));
});
