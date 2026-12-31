/**
 * Phase 3B — POS Extension, Theme Runtime Integration, Color/Bionic Coupling,
 * Ratio 0–100%, Light/Dark, Caching Performance & Cross-Op Consistency Tests.
 *
 * Runs against BOTH the real compiled production bundle
 * `build/addon/chrome/content/scripts/reader/pdf.js` AND bundled `src/theme/index.ts`.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const bundlePath = path.resolve(
  "build/addon/chrome/content/scripts/reader/pdf.js",
);

const OPS = {
  beginText: 31,
  setFont: 37,
  moveText: 40,
  setLeadingMoveText: 41,
  setTextMatrix: 42,
  nextLine: 43,
  showText: 44,
};

// Bundle src/theme/index.ts & src/utils/nlp.ts once via esbuild
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-p3b-test-"));
const esbuildBin = path.resolve(
  process.platform === "win32"
    ? "node_modules/.bin/esbuild.cmd"
    : "node_modules/.bin/esbuild",
);
const themeBundle = path.join(tmpDir, "theme.mjs");
const nlpBundle = path.join(tmpDir, "nlp.mjs");
execFileSync(esbuildBin, [
  path.resolve("src/theme/index.ts"),
  "--bundle",
  "--format=esm",
  "--platform=node",
  `--outfile=${themeBundle}`,
]);
execFileSync(esbuildBin, [
  path.resolve("src/utils/nlp.ts"),
  "--bundle",
  "--format=esm",
  "--platform=node",
  `--outfile=${nlpBundle}`,
]);
const { ThemeRuntimeManager, buildCollectionContextKey, THEME_STORAGE_PREF_KEY } =
  await import(pathToFileURL(themeBundle).href);
const { classifySentenceTokens } = await import(pathToFileURL(nlpBundle).href);
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

function createThemeModeHarness(overrides = {}) {
  const drawnSegments = [];
  class FakeCanvasGraphics {
    constructor() {
      const _stateStack = [];
      this.ctx = {
        font: "normal 400 10px sans-serif",
        globalAlpha: 1,
        fillStyle: "#000000",
        save() {
          _stateStack.push({ font: this.font, globalAlpha: this.globalAlpha, fillStyle: this.fillStyle });
        },
        restore() {
          const prev = _stateStack.pop();
          if (prev) {
            this.font = prev.font;
            this.globalAlpha = prev.globalAlpha;
            this.fillStyle = prev.fillStyle;
          }
        },
      };
      this.current = { x: 0, y: 0 };
    }
    executeOperatorList(opList) {
      for (let i = 0; i < opList.fnArray.length; i++) {
        if (opList.fnArray[i] === OPS.showText) {
          this[OPS.showText](i, opList.argsArray[i][0]);
        }
      }
      return opList.fnArray.length;
    }
  }
  FakeCanvasGraphics.prototype[OPS.showText] = function showText(opIdx, glyphs) {
    drawnSegments.push({
      opIdx,
      text: glyphs.map((x) => (typeof x === "number" ? "" : x.unicode)).join(""),
      raw: glyphs,
      fillStyle: this.ctx.fillStyle,
      font: this.ctx.font,
      alpha: this.ctx.globalAlpha,
    });
  };
  const gfx = new FakeCanvasGraphics();
  const intentStates = new Map([["display", { renderTasks: new Set([{ gfx }]) }]]);

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Math,
    JSON,
    Error,
    RegExp,
    Uint8Array,
    __CB_THEME_MODE__: true,
    __BIONIC_READER_ENABLED: true,
    __BIONIC_RATIO__: 0.5,
    __BIONIC_PARSING_OFFSET: 2, // MUST be ignored when __BIONIC_RATIO__ is set!
    __BIONIC_HIGHLIGHT_NOUNS: true,
    __BIONIC_NOUN_HIGHLIGHT_COLOR: "#5252FF",
    __BIONIC_HIGHLIGHT_VERBS: true,
    __BIONIC_VERB_HIGHLIGHT_COLOR: "#FF5252",
    __BIONIC_HIGHLIGHT_CONJUNCTIONS: true,
    __BIONIC_CONJUNCTION_HIGHLIGHT_COLOR: "#FFA500",
    __BIONIC_HIGHLIGHT_ADJECTIVES: true,
    __BIONIC_ADJECTIVE_HIGHLIGHT_COLOR: "#2E7D32",
    __BIONIC_HIGHLIGHT_ADVERBS: true,
    __BIONIC_ADVERB_HIGHLIGHT_COLOR: "#7B1FA2",
    __BIONIC_HIGHLIGHT_PUNCTUATION: false,
    __BIONIC_PUNCTUATION_BOLD: false,
    __BIONIC_PUNCTUATION_HIGHLIGHT_COLOR: "#FF00FF",
    pdfjsLib: { OPS },
    PDFViewerApplication: {
      eventBus: { on() {}, off() {} },
      pdfViewer: {
        currentPageNumber: 1,
        _pages: [{ id: 1, pdfPage: { _intentStates: intentStates } }],
        _getVisiblePages: () => ({ views: [{ id: 1, view: { id: 1, pdfPage: { _intentStates: intentStates } } }] }),
        cleanup() {},
        refresh() {},
      },
    },
    document: {
      getElementById: () => null,
      createElement: () => ({ style: {}, appendChild() {}, remove() {} }),
      head: { appendChild() {} },
    },
    ...overrides,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  const code = fs.readFileSync(bundlePath, "utf8");
  vm.runInNewContext(code, sandbox, { filename: bundlePath });
  return { sandbox, gfx, drawnSegments };
}

function makeSentenceOp(sentence) {
  return {
    fnArray: [OPS.beginText, OPS.setFont, OPS.setTextMatrix, OPS.showText],
    argsArray: [
      null,
      ["f1", 10],
      [1, 0, 0, 1, 72, 700],
      [Array.from(sentence).map((ch) => ({ unicode: ch, width: 500 }))],
    ],
    lastChunk: true,
  };
}

function isBoldFont(fontStr) {
  const m = fontStr.match(/\b(\d{3})\b/);
  return m ? parseInt(m[1], 10) >= 500 : false;
}

function boldMaskForWord(drawnSegments, targetWord) {
  const full = drawnSegments.map((s) => s.text).join("");
  const idx = full.indexOf(targetWord);
  if (idx === -1) return null;
  let cursor = 0;
  let mask = "";
  for (const seg of drawnSegments) {
    for (const item of seg.raw) {
      if (typeof item === "number") continue;
      const ch = item.unicode ?? "";
      if (cursor >= idx && cursor < idx + targetWord.length) {
        mask += isBoldFont(seg.font) ? ch.toUpperCase() : ch.toLowerCase();
      }
      cursor++;
    }
  }
  return mask;
}

test("Phase 3B [NLP-7]: ADJ/ADV classification, disambiguation, and discourse-marker preservation", () => {
  const s1 = classifySentenceTokens("Economic sanctions rapidly undermine fragile authoritarian regimes.");
  const byWord = (toks, w) => toks.find((t) => t.text.toLowerCase() === w)?.label;
  assert.equal(byWord(s1, "economic"), "adjective");
  assert.equal(byWord(s1, "sanctions"), "noun");
  assert.equal(byWord(s1, "rapidly"), "adverb");
  assert.equal(byWord(s1, "undermine"), "verb");
  assert.equal(byWord(s1, "fragile"), "adjective");
  assert.equal(byWord(s1, "regimes"), "noun");

  // Participial & predicative adjectives + comparative/superlative
  const s2 = classifySentenceTokens("The polarized legislatures remain stronger and more resilient.");
  assert.equal(byWord(s2, "polarized"), "adjective");
  assert.equal(byWord(s2, "stronger"), "adjective");
  assert.equal(byWord(s2, "resilient"), "adjective");

  // Multi-word discourse marker preserved as conjunction (NOT broken by ADV)
  const s3 = classifySentenceTokens("In contrast to earlier studies, however, growth slowed.");
  assert.equal(byWord(s3, "in"), "conjunction");
  assert.equal(byWord(s3, "contrast"), "conjunction");
  assert.equal(byWord(s3, "to"), "conjunction");
  assert.equal(byWord(s3, "however"), "conjunction");
});

test("Phase 3B [Rendering]: coloring/bionic coupling, disabled & 'other' preserve original PDF style, ADJ/ADV colors", async () => {
  const { sandbox, gfx, drawnSegments } = createThemeModeHarness({
    __BIONIC_HIGHLIGHT_ADJECTIVES: true,
    __BIONIC_HIGHLIGHT_ADVERBS: false, // ADV disabled -> MUST keep original PDF style (no color, no bold)!
    __BIONIC_HIGHLIGHT_NOUNS: true,
    __BIONIC_HIGHLIGHT_VERBS: false, // VERB disabled -> MUST keep original PDF style!
    __BIONIC_HIGHLIGHT_PUNCTUATION: false,
    __BIONIC_RATIO__: 0.5,
  });
  await new Promise((r) => setTimeout(r, 80));
  const ctrl = sandbox.__CB_READER_CONTROLLER__;

  gfx.executeOperatorList(makeSentenceOp("The fragile regime rapidly collapses."));

  // `The` (other) -> untouched original style across all its glyphs
  const theSegs = drawnSegments.filter((s) => ["T", "Th", "he", "e", "The"].includes(s.text));
  assert.ok(theSegs.length > 0);
  for (const s of theSegs) {
    assert.equal(s.fillStyle, "#000000");
    assert.equal(isBoldFont(s.font), false);
  }

  // `fragile` (adjective, ENABLED) -> green + bionic bold prefix!
  const fragileSeg = drawnSegments.find((s) => s.text.startsWith("frag"));
  assert.equal(fragileSeg.fillStyle, "#2E7D32");
  assert.equal(isBoldFont(fragileSeg.font), true);

  // `rapidly` (adverb, DISABLED) -> untouched original style (NO purple, NO bold)!
  const advSegs = drawnSegments.filter((s) => "rapidly".includes(s.text) && s.text.trim().length >= 3);
  for (const s of advSegs) {
    assert.equal(s.fillStyle, "#000000");
    assert.equal(isBoldFont(s.font), false);
  }

  // `collapses` (verb, DISABLED) -> untouched original style (NO red, NO bold)!
  const verbSegs = drawnSegments.filter((s) => "collapses".includes(s.text) && s.text.trim().length >= 3);
  assert.ok(verbSegs.length > 0);
  for (const s of verbSegs) {
    assert.equal(s.fillStyle, "#000000");
    assert.equal(isBoldFont(s.font), false);
  }

  ctrl.dispose();
});

test("Phase 3B [Ratio 0-100%]: ratio 0/25/50/75/100% exact bold boundaries, zero double-adjustment with parsingOffset, cross-op consistency", async () => {
  const expected = {
    0: "international",    // 0% -> color only, ZERO bold!
    0.25: "INTErnational", // ceil(13*0.25)=4
    0.5: "INTERNATional",  // 50% with consonant snap (matches Phase 2C.1!)
    0.75: "INTERNATIOnal", // ceil(13*0.75)=10
    1: "INTERNATIONAL",    // 100% -> all bold!
  };

  for (const [ratioStr, expMask] of Object.entries(expected)) {
    const ratio = Number(ratioStr);
    const { sandbox, gfx, drawnSegments } = createThemeModeHarness({
      __BIONIC_RATIO__: ratio,
      __BIONIC_PARSING_OFFSET: 3, // MUST BE IGNORED when ratio is explicitly provided!
    });
    await new Promise((r) => setTimeout(r, 80));
    const ctrl = sandbox.__CB_READER_CONTROLLER__;

    // Single-op
    gfx.executeOperatorList(makeSentenceOp("international cooperation."));
    assert.equal(boldMaskForWord(drawnSegments, "international"), expMask, `single-op ratio=${ratio}`);
    // Adjective color (#2E7D32) preserved even when ratio === 0!
    const intSeg = drawnSegments.find((s) => s.text.startsWith("inter") || s.text.startsWith("int"));
    assert.equal(intSeg.fillStyle, "#2E7D32");

    // Cross-op consecutive showText (`inter` + `national`) MUST match identically!
    drawnSegments.length = 0;
    gfx.executeOperatorList({
      fnArray: [OPS.beginText, OPS.setFont, OPS.setTextMatrix, OPS.showText, OPS.showText],
      argsArray: [
        null,
        ["f1", 10],
        [1, 0, 0, 1, 72, 700],
        [Array.from("inter").map((ch) => ({ unicode: ch, width: 500 }))],
        [Array.from("national").map((ch) => ({ unicode: ch, width: 500 }))],
      ],
      lastChunk: true,
    });
    assert.equal(boldMaskForWord(drawnSegments, "international"), expMask, `consecutive-op ratio=${ratio}`);
    ctrl.dispose();
  }
});

test("Phase 3B [Runtime]: new-install defaults vs legacy migration, light/dark zero-write switching, pane switch stability, cache hit perf", () => {
  const mkStore = (init = {}, userKeys = []) => {
    const map = new Map(Object.entries(init));
    const uSet = new Set(userKeys);
    let writes = 0;
    return {
      get: (k) => map.get(k),
      set: (k, v) => { writes++; map.set(k, v); },
      hasUserValue: (k) => uSet.has(k),
      getWrites: () => writes,
      resetWrites: () => { writes = 0; },
    };
  };

  // 1. Brand-new install -> Phase 3B §5 defaults (Academic, N/V/C ON, ADJ/ADV/Punct OFF, ratio 50%)
  const freshStore = mkStore({}, []);
  const rtFresh = new ThemeRuntimeManager(freshStore);
  const dFresh = rtFresh.init();
  assert.equal(dFresh.isNewInstallDefaultsApplied, true);
  assert.equal(dFresh.migrationStatus, "new-install-sparse-academic");

  const makeViewWin = (scheme) => ({
    document: {
      documentElement: {
        getAttribute: (k) => (k === "data-color-scheme" ? scheme : null),
      },
    },
  });
  const reader1 = { itemID: 101, tabID: "t1" };
  const win1 = makeViewWin("light");
  const eff1 = rtFresh.applyToWindow(reader1, win1);
  assert.equal(eff1.themeId, "academic");
  assert.equal(eff1.categories.noun.enabled, true);
  assert.equal(eff1.categories.verb.enabled, true);
  assert.equal(eff1.categories.conjunction.enabled, true);
  assert.equal(eff1.categories.adjective.enabled, false);
  assert.equal(eff1.categories.adverb.enabled, false);
  assert.equal(eff1.punctuation.enabled, false);
  assert.equal(eff1.bionic.ratio, 0.5);
  assert.equal(win1.__CB_THEME_MODE__, true);

  // Repeated applyToWindow with unchanged state hits WeakMap cache (ZERO extra resolve!)
  const callsAfterFirst = rtFresh.getDiagnostics().resolveCalls;
  rtFresh.applyToWindow(reader1, win1);
  assert.equal(rtFresh.getDiagnostics().resolveCalls, callsAfterFirst);

  // Light -> Dark switch updates palette with ZERO persistence writes!
  const writesBeforeDark = freshStore.getWrites();
  const winDark = makeViewWin("dark");
  const effDark = rtFresh.applyToWindow(reader1, winDark);
  assert.equal(effDark.appearance, "dark");
  assert.equal(effDark.palette.noun, rtFresh.getRegistry().get("academic").dark.noun);
  assert.equal(freshStore.getWrites(), writesBeforeDark);

  // Attachment isolation: overriding 101 does NOT affect 102
  rtFresh.setCategoryEnabledForItem(101, "adjective", true);
  assert.equal(rtFresh.applyToWindow(reader1, win1).categories.adjective.enabled, true);
  assert.equal(rtFresh.applyToWindow({ itemID: 102, tabID: "t2" }, makeViewWin("light")).categories.adjective.enabled, false);

  // 2. Existing legacy user -> migrates cleanly, NEVER overwritten by new-install defaults!
  const legacyStore = mkStore(
    {
      highlightNouns: false,
      highlightVerbs: true,
      verbHighlightColor: "#E53935",
    },
    ["highlightNouns", "highlightVerbs", "verbHighlightColor"],
  );
  const rtLeg = new ThemeRuntimeManager(legacyStore);
  const dLeg = rtLeg.init();
  assert.equal(dLeg.isNewInstallDefaultsApplied, false);
  assert.equal(dLeg.migrationStatus, "migrated");
  const legEff = rtLeg.applyToWindow({ itemID: 55, tabID: "tL" }, makeViewWin("light"));
  assert.equal(legEff.categories.noun.enabled, false, "Explicit legacy false preserved");
  assert.equal(legEff.categories.verb.enabled, true, "Explicit legacy true preserved");
  assert.equal(legEff.palette.verb, "#E53935", "Explicit legacy color preserved");

  // 3. Session-scoped opening context stays pinned to initial collection even on repeated reads
  const colKey = buildCollectionContextKey("user", 1, "COLA1111");
  rtFresh.setCollectionOverride(colKey, { themeId: "nord" });
  const rCol = { itemID: 300, tabID: "tC" };
  rtFresh.captureOpeningContextIfNew(rCol, {
    explicitContext: {
      contextKey: colKey,
      libraryID: 1,
      libraryType: "user",
      collectionKey: "COLA1111",
      capturedAt: 1,
      source: "explicit-api",
    },
  });
  assert.equal(rtFresh.resolveForReader(rCol, makeViewWin("light")).themeId, "nord");
  // Re-calling capture on already-seen reader MUST retain original context!
  rtFresh.captureOpeningContextIfNew(rCol, { explicitContext: null });
  assert.equal(rtFresh.resolveForReader(rCol, makeViewWin("light")).themeId, "nord");
});

// =============================================================================
// Phase 3B R1 — Targeted Corrections Regression Tests
// =============================================================================

test("Phase 3B R1 [1]: fresh install keeps Global sparse (defaults live in Academic); switching to custom theme applies ratio=0.23 & ADJ enabled", () => {
  const map = new Map();
  const store = {
    get: (k) => map.get(k),
    set: (k, v) => map.set(k, v),
    hasUserValue: () => false,
  };
  const rt = new ThemeRuntimeManager(store);
  const diag = rt.init();
  assert.equal(diag.isNewInstallDefaultsApplied, true);
  assert.equal(diag.migrationStatus, "new-install-sparse-academic");

  // Fresh Global config MUST be strictly sparse (only themeId: "academic")
  const stored = JSON.parse(map.get(THEME_STORAGE_PREF_KEY));
  assert.deepEqual(stored.global, { themeId: "academic" });

  const viewWin = (scheme = "light") => ({
    document: { documentElement: { getAttribute: (k) => (k === "data-color-scheme" ? scheme : null) } },
  });

  // Academic theme itself delivers initial N/V/C ON, ADJ/ADV/Punct OFF, ratio=0.5!
  const acadEff = rt.resolveForReader({ itemID: 1, tabID: "t1" }, viewWin("light"));
  assert.equal(acadEff.themeId, "academic");
  assert.equal(acadEff.categories.noun.enabled, true);
  assert.equal(acadEff.categories.verb.enabled, true);
  assert.equal(acadEff.categories.conjunction.enabled, true);
  assert.equal(acadEff.categories.adjective.enabled, false);
  assert.equal(acadEff.categories.adverb.enabled, false);
  assert.equal(acadEff.punctuation.enabled, false);
  assert.equal(acadEff.bionic.ratio, 0.5);
  assert.equal(acadEff.provenance.categories.noun.enabled, "theme");
  assert.equal(acadEff.provenance.bionicRatio, "theme");

  // Register & select custom theme (ratio=0.23, ADJ enabled) -> MUST take full effect!
  const reg = rt.getRegistry();
  assert.equal(
    reg.registerCustomTheme({
      schemaVersion: 1,
      id: "custom-p3br1",
      displayName: "Custom R1",
      kind: "custom",
      version: 1,
      paletteStatus: "custom",
      light: { noun: "#1D4ED8", verb: "#B91C1C", conjunction: "#B45309", adjective: "#15803D", adverb: "#6D28D9", punctuation: "#BE185D" },
      dark: { noun: "#93C5FD", verb: "#FCA5A5", conjunction: "#FCD34D", adjective: "#86EFAC", adverb: "#C4B5FD", punctuation: "#F9A8D4" },
      categories: { adjective: { enabled: true }, noun: { enabled: false } },
      punctuation: { enabled: false, bold: false },
      bionic: { ratio: 0.23 },
    }).ok,
    true,
  );
  rt.setGlobalThemeId("custom-p3br1");
  const customEff = rt.resolveForReader({ itemID: 1, tabID: "t1" }, viewWin("light"));
  assert.equal(customEff.themeId, "custom-p3br1");
  assert.equal(customEff.bionic.ratio, 0.23);
  assert.equal(customEff.categories.adjective.enabled, true);
  assert.equal(customEff.categories.noun.enabled, false);
  assert.equal(customEff.palette.adjective, "#15803D");

  // Explicit Global override now takes precedence over custom theme
  rt.setGlobalCategoryEnabled("noun", true);
  rt.setGlobalBionicRatio(0.75);
  const ovEff = rt.resolveForReader({ itemID: 1, tabID: "t1" }, viewWin("light"));
  assert.equal(ovEff.categories.noun.enabled, true);
  assert.equal(ovEff.provenance.categories.noun.enabled, "global");
  assert.equal(ovEff.bionic.ratio, 0.75);
  assert.equal(ovEff.provenance.bionicRatio, "global");

  // Collection & Attachment theme boundaries remain intact
  const colKey = buildCollectionContextKey("user", 1, "COLB2222");
  rt.setCollectionOverride(colKey, { themeId: "nord" });
  const rCol = { itemID: 2, tabID: "t2" };
  rt.captureOpeningContextIfNew(rCol, {
    explicitContext: { contextKey: colKey, libraryID: 1, libraryType: "user", collectionKey: "COLB2222", capturedAt: 1, source: "explicit-api" },
  });
  const colEff = rt.resolveForReader(rCol, viewWin("light"));
  assert.equal(colEff.themeId, "nord");
  assert.equal(colEff.bionic.ratio, 0.5, "Global ratio 0.75 MUST NOT bleed across Nord boundary");
  assert.equal(colEff.provenance.bionicRatio, "theme");
});

test("Phase 3B R1 [2]: one-way legacy pref bridge keeps preferences.xhtml, BIO menu & ThemeRuntime consistent with ZERO loops", () => {
  const map = new Map();
  let legacyWrites = 0;
  const store = {
    get: (k) => map.get(k),
    set: (k, v) => {
      if (k !== THEME_STORAGE_PREF_KEY) legacyWrites++;
      map.set(k, v);
    },
    hasUserValue: () => false,
  };
  const rt = new ThemeRuntimeManager(store);
  rt.init();

  const viewWin = { document: { documentElement: { getAttribute: () => "light" } } };

  // One-way bridge from legacy prefs UI updates ThemeRuntime Global layer cleanly
  assert.equal(rt.applyLegacyPrefChange("highlightVerbs", false), true);
  assert.equal(rt.applyLegacyPrefChange("nounHighlightColor", "#1133AA"), true);
  assert.equal(rt.applyLegacyPrefChange("disableForLanguages", "fr"), false);
  assert.equal(legacyWrites, 0, "ThemeRuntime MUST NEVER write back to legacy prefs (zero loops)");

  const r = { itemID: 10, tabID: "t10" };
  const eff = rt.applyToWindow(r, viewWin);
  assert.equal(eff.categories.verb.enabled, false);
  assert.equal(eff.palette.noun, "#1133AA");
  assert.equal(viewWin.__BIONIC_HIGHLIGHT_VERBS, false);
  assert.equal(viewWin.__BIONIC_NOUN_HIGHLIGHT_COLOR, "#1133AA");

  // BIO menu attachment-level override wins over bridged global without touching legacy prefs
  rt.setCategoryEnabledForItem(10, "verb", true);
  const effAfterBio = rt.applyToWindow(r, viewWin);
  assert.equal(effAfterBio.categories.verb.enabled, true);
  assert.equal(effAfterBio.provenance.categories.verb.enabled, "item");
  assert.equal(legacyWrites, 0);

  // Secondary view (split view) for the SAME attachment receives identical resolved config
  const viewWin2 = { document: { documentElement: { getAttribute: () => "light" } } };
  const effView2 = rt.applyToWindow(r, viewWin2);
  assert.equal(effView2.categories.verb.enabled, true);
  assert.equal(effView2.palette.noun, "#1133AA");

  // Phase 3C retired legacy parsingOffset & duplicate visual inputs in favor of native Themes/Defaults sections
  const prefsXhtml = fs.readFileSync(path.resolve("addon/chrome/content/preferences.xhtml"), "utf8");
  assert.doesNotMatch(prefsXhtml, /id="__addonRef__-parsingOffset"/);
  assert.match(prefsXhtml, /Legacy parsingOffset and duplicate visual color controls have been retired/);
});

test("Phase 3B R1 [3]: opening context distinguishes confirmed vs inferred, rejects inference on re-enable/restore, degrades on removal", () => {
  const map = new Map();
  const store = { get: (k) => map.get(k), set: (k, v) => map.set(k, v), hasUserValue: () => false };
  const rt = new ThemeRuntimeManager(store);
  rt.init();

  const colAKey = buildCollectionContextKey("user", 1, "AAAA1111");
  rt.setCollectionOverride(colAKey, { themeId: "nord" });

  // Re-enable / session restore (`allowPaneInference: false`) MUST fall back to Global!
  const rExisting = { itemID: 77, tabID: "tExisting" };
  assert.equal(rt.captureOpeningContextIfNew(rExisting, { allowPaneInference: false }), null);
  assert.equal(rt.getOpeningContextConfidence(rExisting), "none");
  assert.equal(
    rt.resolveForReader(rExisting, { document: { documentElement: { getAttribute: () => "light" } } }).themeId,
    "academic",
  );

  // Phase 3C §4.1: unconfirmed pane-selection-inferred MUST be rejected on auto-capture -> Global ("none")!
  const rInferred = { itemID: 78, tabID: "tInf" };
  rt.captureOpeningContextIfNew(rInferred, {
    explicitContext: { contextKey: colAKey, libraryID: 1, libraryType: "user", collectionKey: "AAAA1111", capturedAt: 1, source: "pane-selection-inferred" },
  });
  assert.equal(rt.getOpeningContextConfidence(rInferred), "none");

  const rConfirmed = { itemID: 79, tabID: "tConf" };
  rt.captureOpeningContextIfNew(rConfirmed, {
    explicitContext: { contextKey: colAKey, libraryID: 1, libraryType: "user", collectionKey: "AAAA1111", capturedAt: 1, source: "explicit-api" },
  });
  assert.equal(rt.getOpeningContextConfidence(rConfirmed), "confirmed");

  // Zotero 10.0.11 empirical fix: PDF page theme (--background-color / darkTheme) takes
  // precedence over UI chrome `data-color-scheme`!
  const makeBgWin = (scheme, bg) => ({
    document: {
      documentElement: {
        getAttribute: (k) => (k === "data-color-scheme" ? scheme : null),
        style: { getPropertyValue: (k) => (k === "--background-color" ? bg : "") },
      },
    },
  });
  assert.equal(
    rt.detectReaderAppearance(
      { _internalReader: { _state: { darkTheme: null } } },
      makeBgWin("dark", "#FFFFFF"),
    ),
    "light",
    "Light PDF page canvas must resolve to light palette even when Zotero chrome data-color-scheme=dark",
  );
  assert.equal(
    rt.detectReaderAppearance(
      { _internalReader: { _state: { darkTheme: { id: "dark" } } } },
      makeBgWin("light", "#2E3440"),
    ),
    "dark",
    "Dark PDF page canvas must resolve to dark palette even when Zotero chrome data-color-scheme=light",
  );
});
