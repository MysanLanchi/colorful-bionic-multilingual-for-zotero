/**
 * Phase 4C — German NLP Production Integration Test Suite
 *
 * Tests the actual TypeScript production modules compiled via esbuild (target=firefox140):
 *   1. Language Router priority, metadata parsing, conflict detection, conservative fallback, hysteresis
 *   2. Token-to-Glyph integrity: multi-token external spans NEVER collapse to highest POS priority
 *   3. German PDF edge cases: NFC/NFD combining marks, Außen-\nwirtschaftspolitik, Nord-Süd-\nKonflikt,
 *      Außen- und Sicherheitspolitik, cross-showText unified bolding, separable verb independent bolding
 *   4. Shared LanguageRuntimeManager lifecycle: English-only zero load, multi-Reader singleton sharing,
 *      theme-change non-reload, Reader close lease release, async invalidation on switch/close/disable,
 *      German init failure isolation, and PageTextPlan language cache isolation
 *   5. BIO Quick Panel Language selector UI persistence, Auto reset, Off isolation, zero metadata mutation
 *   6. Frozen L3 model end-to-end PageTextPlanner + computeBionicGlyphsFromPlan integration (when present)
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";

const REPO = path.resolve(".");
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cb-p4c-test-"));
const ESBUILD = path.join(REPO, "node_modules/.bin/esbuild");

const ENTRY_PATH = path.join(TMP_DIR, "entry.ts");
const BUNDLE_PATH = path.join(TMP_DIR, "p4c.mjs");

fs.writeFileSync(
  ENTRY_PATH,
  `
export * from "${path.join(REPO, "src/nlp/index.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/modules/languageRuntime.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/reader/pageTextPlanner.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/reader/pdfText.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/reader/pdfjsAdapter.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/reader/bioPanel.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/theme/runtime.ts").replace(/\\/g, "/")}";
`,
  "utf8",
);

execFileSync(ESBUILD, [
  ENTRY_PATH,
  "--bundle",
  "--format=esm",
  "--target=firefox140",
  `--outfile=${BUNDLE_PATH}`,
]);

const mod = await import(`file://${BUNDLE_PATH}`);
const {
  parseZoteroLanguageMetadata,
  detectTextLanguageHeuristic,
  createDocumentLanguageAccumulator,
  updateDocumentLanguageAccumulator,
  resolveDocumentLanguage,
  LanguageRuntimeManager,
  GermanModelManager,
  GermanLanguageAdapter,
  GERMAN_TAGSET_18,
  PageTextPlanner,
  resolveCrossLineHyphenAction,
  computeBionicGlyphsFromPlan,
  DEFAULT_PDFJS_OPS,
  buildNativeBioPanel,
  ThemeRuntimeManager,
} = mod;

process.on("exit", () => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
});

function createDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeStubGermanModelBytes() {
  const idx = (t) => GERMAN_TAGSET_18.indexOf(t);
  const obj = {
    schema: "colorful-bionic-de-perceptron-v1",
    quantized: true,
    quantScale: 1,
    tags: [...GERMAN_TAGSET_18],
    tagDict: {
      Regierung: "NOUN",
      Reform: "NOUN",
      Außenwirtschaftspolitik: "NOUN",
      "Nord-Süd-Konflikt": "NOUN",
      "Außen-": "NOUN",
      Sicherheitspolitik: "NOUN",
      Überprüfung: "NOUN",
      "Governance-Strukturen": "NOUN",
      Scheitern: "NOUN",
      Maßnahmen: "NOUN",
      führt: "VERB",
      bleibt: "VERB",
      prüft: "VERB",
      stellt: "VERB",
      eine: "DET",
      die: "DET",
      der: "DET",
      das: "DET",
      und: "CCONJ",
      jedoch: "ADV",
      geschlossen: "ADJ",
      neue: "ADJ",
    },
    weights: {
      "w=ein": [idx("PTKVZ"), 95],
      "w=dar": [idx("PTKVZ"), 95],
      "w=die": [idx("DET"), 100],
      "w=der": [idx("DET"), 100],
      "w=das": [idx("DET"), 100],
      "w=außenwirtschaftspolitik": [idx("NOUN"), 100],
      "w=überprüfung": [idx("NOUN"), 100],
    },
  };
  return new TextEncoder().encode(JSON.stringify(obj));
}

function makeGlyphs(str, width = 500) {
  return Array.from(str).map((ch) => ({ unicode: ch, width }));
}

function makeOpList(items) {
  const OPS = DEFAULT_PDFJS_OPS;
  const fnArray = [OPS.beginText, OPS.setFont];
  const argsArray = [[], ["g_d0_f1", 10]];
  for (const it of items) {
    if (it.tm) {
      fnArray.push(OPS.setTextMatrix);
      argsArray.push([1, 0, 0, 1, it.tm[0], it.tm[1]]);
    }
    if (it.glyphs) {
      fnArray.push(OPS.showText);
      argsArray.push([it.glyphs]);
    }
  }
  fnArray.push(OPS.endText);
  argsArray.push([]);
  return { fnArray, argsArray, lastChunk: true };
}

test("Phase 4C [1]: Language Router priority, metadata parsing, conflict override, conservative fallback & hysteresis", () => {
  // Metadata parsing
  assert.equal(parseZoteroLanguageMetadata("en-US").normalized, "en");
  assert.equal(parseZoteroLanguageMetadata("English").normalized, "en");
  assert.equal(parseZoteroLanguageMetadata("de-AT").normalized, "de");
  assert.equal(parseZoteroLanguageMetadata("Deutsch").normalized, "de");
  assert.equal(parseZoteroLanguageMetadata("fr-FR").normalized, "unsupported");
  assert.equal(parseZoteroLanguageMetadata("zh-CN").normalized, "unsupported");
  assert.equal(parseZoteroLanguageMetadata("en; de").reliable, false);
  assert.equal(parseZoteroLanguageMetadata("en; de").reason, "multi-language");
  assert.equal(parseZoteroLanguageMetadata("").reason, "missing");

  const enSample =
    "The empirical analysis examines how international institutions influence trade cooperation between democratic states during periods of economic uncertainty and domestic polarization.";
  const deSample =
    "Die empirische Untersuchung analysiert, wie internationale Institutionen die Außenwirtschaftspolitik zwischen den Mitgliedstaaten der Europäischen Union beeinflussen und welche Reformen notwendig sind.";
  const frSample =
    "Les institutions internationales influencent la coopération économique entre les États membres selon les règles établies dans le traité pour renforcer la stabilité politique.";
  const zhSample = "本文研究国际制度如何影响国家间贸易合作与经济政策协调。";

  // Priority 1: Attachment override always wins (including Off)
  const rOff = resolveDocumentLanguage({
    overrideMode: "off",
    metadataLanguage: "en-US",
    textSample: enSample,
  });
  assert.equal(rOff.effectiveLanguage, "off");
  assert.equal(rOff.source, "attachment-override");

  const rForceDe = resolveDocumentLanguage({
    overrideMode: "de",
    metadataLanguage: "en",
    textSample: enSample,
  });
  assert.equal(rForceDe.effectiveLanguage, "de");
  assert.equal(rForceDe.source, "attachment-override");
  assert.equal(rForceDe.metadataConflict, true);

  // Priority 2: Reliable Zotero metadata wins on matching or sparse text
  const rMetaEn = resolveDocumentLanguage({
    overrideMode: "auto",
    metadataLanguage: "en-US",
    textSample: "Cover Page 2024",
  });
  assert.equal(rMetaEn.effectiveLanguage, "en");
  assert.equal(rMetaEn.source, "zotero-metadata");

  const rMetaFr = resolveDocumentLanguage({
    overrideMode: "auto",
    metadataLanguage: "fr",
    textSample: frSample,
  });
  assert.equal(rMetaFr.effectiveLanguage, "unsupported");
  assert.equal(rMetaFr.source, "zotero-metadata");

  // Erroneous metadata (`en`) contradicted overwhelmingly by long German body text
  const longDeSample = `${deSample} ${deSample} Darüber hinaus zeigt die Analyse, dass nicht nur nationale Regierungen, sondern auch regionale Organisationen eine zentrale Rolle spielen.`;
  const rConflict = resolveDocumentLanguage({
    overrideMode: "auto",
    metadataLanguage: "en",
    textSample: longDeSample,
  });
  assert.equal(rConflict.effectiveLanguage, "de");
  assert.equal(rConflict.source, "text-detection-metadata-conflict");
  assert.equal(rConflict.metadataConflict, true);

  // Priority 3: Missing metadata -> text detection resolves EN / DE / unsupported accurately
  assert.equal(
    resolveDocumentLanguage({ overrideMode: "auto", metadataLanguage: "", textSample: enSample }).effectiveLanguage,
    "en",
  );
  assert.equal(
    resolveDocumentLanguage({ overrideMode: "auto", metadataLanguage: "", textSample: deSample }).effectiveLanguage,
    "de",
  );
  assert.equal(
    resolveDocumentLanguage({ overrideMode: "auto", metadataLanguage: "", textSample: frSample }).effectiveLanguage,
    "unsupported",
  );
  assert.equal(
    resolveDocumentLanguage({ overrideMode: "auto", metadataLanguage: "", textSample: zhSample }).effectiveLanguage,
    "unsupported",
  );

  // Priority 4: Insufficient evidence -> native fallback
  const rShort = resolveDocumentLanguage({ overrideMode: "auto", metadataLanguage: "", textSample: "Fig. 1.2 (2024)" });
  assert.equal(rShort.effectiveLanguage, "unsupported");
  assert.equal(rShort.source, "native-fallback");

  // Document-level hysteresis: latching on German prose MUST NOT oscillate on an English abstract or sparse figure page
  const acc = createDocumentLanguageAccumulator();
  updateDocumentLanguageAccumulator(acc, deSample);
  updateDocumentLanguageAccumulator(acc, deSample);
  assert.equal(acc.latchedLanguage, "de");
  // Page 3 is an English abstract / citation table
  updateDocumentLanguageAccumulator(acc, "Abstract: The study investigates trade policy in Europe.");
  assert.equal(acc.latchedLanguage, "de", "Document latch must resist single English abstract page");
  // Page 4 is a sparse figure
  updateDocumentLanguageAccumulator(acc, "Figure 2: GDP 2010-2020");
  assert.equal(acc.latchedLanguage, "de", "Document latch must resist sparse figure page");

  // NFD German umlauts are recognized by text heuristic identically to NFC
  const nfdDe = "Die U\u0308berpru\u0308fung der Außenwirtschaftspolitik fu\u0308hrt zu neuen Reformen fu\u0308r die Europäische Union und ihre Mitgliedstaaten.";
  assert.equal(detectTextLanguageHeuristic(nfdDe).detected, "de");
});

test("Phase 4C [2]: Token-to-Glyph integrity — multi-token PDF spans NEVER collapse to highest POS priority", async () => {
  const bytes = makeStubGermanModelBytes();
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");
  const mgr = new GermanModelManager({
    expectedSha256: sha,
    transport: () => ({ bytes, compressed: false }),
  });
  const adapter = new GermanLanguageAdapter({ modelManager: mgr, strategy: "B" });
  await adapter.init();

  // Construct a single showText op containing `"führt,ein."` with NO spaces so PDF extraction
  // sees adjacent tokens, AND a merged multi-token glyph span `"Regierung/führt"`!
  const opList = makeOpList([
    { tm: [72, 700], glyphs: makeGlyphs("Die Regierung ") },
    { tm: [160, 700], glyphs: makeGlyphs("führt,ein.") },
  ]);

  const planner = new PageTextPlanner();
  const plan = planner.planOperatorList(opList, {
    language: "de",
    germanReady: true,
    germanModelVersion: "stub-v1",
    germanClassifier: (s) => adapter.classifySentence(s),
  });

  // Op index 5 is the second showText ("führt,ein.")
  const showTextOpIndices = [];
  opList.fnArray.forEach((fn, i) => {
    if (fn === DEFAULT_PDFJS_OPS.showText) showTextOpIndices.push(i);
  });
  const secondShowIdx = showTextOpIndices[1];
  const opMap = plan.opGlyphMaps.get(secondShowIdx);
  assert.ok(opMap, "Expected opGlyphMap for second showText");

  // Inspect each glyph individually: f,ü,h,r,t -> verb(len=5); "," -> punct; e,i,n -> verb(len=3); "." -> punct
  const glyphs = opList.argsArray[secondShowIdx][0];
  const gFuehrt0 = opMap.get(0); // 'f'
  const gComma = opMap.get(5);   // ','
  const gEin0 = opMap.get(6);    // 'e'
  const gPeriod = opMap.get(9);  // '.'

  assert.equal(gFuehrt0.label, "verb");
  assert.equal(gFuehrt0.boldWordText, "führt");
  assert.equal(gFuehrt0.boldWordLength, 5);

  assert.equal(gComma.label, "punctuation");
  assert.equal(gComma.boldWordText, undefined, "Punctuation MUST NOT inherit word bionic bolding");

  assert.equal(gEin0.label, "verb");
  assert.equal(gEin0.boldWordText, "ein");
  assert.equal(gEin0.boldWordLength, 3);
  assert.notEqual(gFuehrt0.tokenIndex, gEin0.tokenIndex, "Distinct NLP tokens must keep distinct tokenIndex");

  assert.equal(gPeriod.label, "punctuation");

  // Verify computeBionicGlyphsFromPlan emits exact original glyphs in exact order with independent bold boundaries
  const segs = computeBionicGlyphsFromPlan(glyphs, opMap, { bionicRatio: 0.5 });
  const reconstructed = segs.flatMap((s) => s.glyphs).map((g) => g.unicode).join("");
  assert.equal(reconstructed, "führt,ein.", "Original glyph order & text MUST be 100% preserved");
  const boldSegments = segs.filter((s) => s.isBold).map((s) => ({
    text: s.glyphs.map((g) => g.unicode).join(""),
    verb: s.isHighlightedVerb,
  }));
  // führt (len 5, ratio 0.5 -> ceil(2.5)=3 -> "füh"), ein (len 3, ratio 0.5 -> ceil(1.5)=2 -> "ei")
  assert.deepEqual(boldSegments, [
    { text: "füh", verb: true },
    { text: "ei", verb: true },
  ]);

  // Also test a merged single PDF token `"Regierung/führt"` (noun + "/" + verb in ONE span!)
  const opListMerged = makeOpList([{ tm: [72, 680], glyphs: makeGlyphs("Regierung/führt") }]);
  const planMerged = planner.planOperatorList(opListMerged, {
    language: "de",
    germanReady: true,
    germanModelVersion: "stub-v1",
    germanClassifier: (s) => adapter.classifySentence(s),
  });
  const mIdx = opListMerged.fnArray.findIndex((fn) => fn === DEFAULT_PDFJS_OPS.showText);
  const mMap = planMerged.opGlyphMaps.get(mIdx);
  // "Regierung" (indices 0..8) MUST be noun (boldWordLength=9), "/" neutral/punct, "führt" (indices 10..14) MUST be verb (boldWordLength=5)!
  assert.equal(mMap.get(0).label, "noun");
  assert.equal(mMap.get(0).boldWordText, "Regierung");
  assert.equal(mMap.get(0).boldWordLength, 9);
  assert.equal(mMap.get(10).label, "verb");
  assert.equal(mMap.get(10).boldWordText, "führt");
  assert.equal(mMap.get(10).boldWordLength, 5);
  assert.notEqual(mMap.get(0).tokenIndex, mMap.get(10).tokenIndex);

  adapter.dispose();
  mgr.dispose();
});

test("Phase 4C [3]: German PDF specifics — NFD combining marks, cross-line hyphenation & cross-showText unified bolding", async () => {
  // Cross-line hyphenation decision matrix
  assert.equal(resolveCrossLineHyphenAction("Außen-", "wirtschaftspolitik", "de"), "strip");
  assert.equal(resolveCrossLineHyphenAction("Nord-Süd-", "Konflikt", "de"), "preserve");
  assert.equal(resolveCrossLineHyphenAction("EU-", "Mitgliedstaaten", "de"), "preserve");
  assert.equal(resolveCrossLineHyphenAction("Außen-", "und", "de"), "separate");
  assert.equal(resolveCrossLineHyphenAction("Außen-", "oder", "de"), "separate");
  // English behavior preserved unchanged
  assert.equal(resolveCrossLineHyphenAction("state-", "owned", "en"), "preserve");
  assert.equal(resolveCrossLineHyphenAction("insti-", "tutionalization", "en"), "strip");

  const bytes = makeStubGermanModelBytes();
  const mgr = new GermanModelManager({ transport: () => ({ bytes, compressed: false }) });
  const adapter = new GermanLanguageAdapter({ modelManager: mgr, strategy: "B" });
  await adapter.init();
  const planner = new PageTextPlanner();

  // 1. NFD decomposed combining marks: `U` + `\u0308` + `berpru` + `\u0308` + `fung` as separate PDF glyphs!
  const nfdGlyphs = [
    { unicode: "D", width: 600 }, { unicode: "i", width: 300 }, { unicode: "e", width: 500 }, { unicode: " ", width: 250 },
    { unicode: "U", width: 600 }, { unicode: "\u0308", width: 0 },
    { unicode: "b", width: 500 }, { unicode: "e", width: 500 }, { unicode: "r", width: 350 },
    { unicode: "p", width: 500 }, { unicode: "r", width: 350 },
    { unicode: "u", width: 500 }, { unicode: "\u0308", width: 0 },
    { unicode: "f", width: 350 }, { unicode: "u", width: 500 }, { unicode: "n", width: 500 }, { unicode: "g", width: 500 },
  ];
  const nfdOpList = makeOpList([{ tm: [72, 700], glyphs: nfdGlyphs }]);
  const nfdPlan = planner.planOperatorList(nfdOpList, {
    language: "de",
    germanReady: true,
    germanModelVersion: "stub-v1",
    germanClassifier: (s) => adapter.classifySentence(s),
  });
  const nfdShowIdx = nfdOpList.fnArray.findIndex((fn) => fn === DEFAULT_PDFJS_OPS.showText);
  const nfdMap = nfdPlan.opGlyphMaps.get(nfdShowIdx);
  // Base 'U' (idx 4) and combining diaeresis '\u0308' (idx 5) MUST share exact tokenIndex, label, boldWordLength=11, glyphCharStart=0!
  assert.equal(nfdMap.get(4).label, "noun");
  assert.equal(nfdMap.get(5).label, "noun");
  assert.equal(nfdMap.get(4).boldWordLength, 11);
  assert.equal(nfdMap.get(5).boldWordLength, 11);
  assert.equal(nfdMap.get(4).glyphCharStart, 0);
  assert.equal(nfdMap.get(5).glyphCharStart, 0);
  // Same for 'u' (idx 11) and '\u0308' (idx 12): BOTH at char index 6 -> NEVER torn apart across bold boundary (ceil(11*0.5)=6)!
  assert.equal(nfdMap.get(11).glyphCharStart, 6);
  assert.equal(nfdMap.get(12).glyphCharStart, 6);
  const nfdSegs = computeBionicGlyphsFromPlan(nfdGlyphs, nfdMap, { bionicRatio: 0.5 });
  const boldUmlautSeg = nfdSegs.find((s) => s.isBold && s.isHighlightedNoun);
  const nonBoldUmlautSeg = nfdSegs.find((s) => !s.isBold && s.isHighlightedNoun);
  assert.equal(boldUmlautSeg.glyphs.map((g) => g.unicode).join(""), "U\u0308berpr");
  assert.equal(nonBoldUmlautSeg.glyphs.map((g) => g.unicode).join(""), "u\u0308fung");

  // 2. Cross-line typesetting wrap `Außen-\nwirtschaftspolitik` -> single noun, unified bolding across lines
  const wrapOpList = makeOpList([
    { tm: [72, 700], glyphs: makeGlyphs("Die Außen-") },
    { tm: [72, 684], glyphs: makeGlyphs("wirtschaftspolitik bleibt.") },
  ]);
  const wrapPlan = planner.planOperatorList(wrapOpList, {
    language: "de",
    germanReady: true,
    germanModelVersion: "stub-v1",
    germanClassifier: (s) => adapter.classifySentence(s),
  });
  const wrapShows = [];
  wrapOpList.fnArray.forEach((fn, i) => {
    if (fn === DEFAULT_PDFJS_OPS.showText) wrapShows.push(i);
  });
  const line1Map = wrapPlan.opGlyphMaps.get(wrapShows[0]);
  const line2Map = wrapPlan.opGlyphMaps.get(wrapShows[1]);
  assert.equal(line1Map.get(4).label, "noun"); // 'A' of Außen-
  assert.equal(line1Map.get(9).label, "other"); // soft '-' stays neutral
  assert.equal(line2Map.get(0).label, "noun"); // 'w' of wirtschaftspolitik
  assert.equal(line1Map.get(4).tokenIndex, line2Map.get(0).tokenIndex);
  assert.equal(line1Map.get(4).boldWordLength, 23);
  assert.equal(line2Map.get(0).boldWordLength, 23);
  assert.equal(line2Map.get(0).glyphCharStart, 5); // continues right after "Außen" (len 5)!

  // 3. Lexical cross-line `Nord-Süd-\nKonflikt` -> hyphen preserved, all 3 parts colored noun
  const lexOpList = makeOpList([
    { tm: [72, 700], glyphs: makeGlyphs("Der Nord-Süd-") },
    { tm: [72, 684], glyphs: makeGlyphs("Konflikt bleibt.") },
  ]);
  const lexPlan = planner.planOperatorList(lexOpList, {
    language: "de",
    germanReady: true,
    germanModelVersion: "stub-v1",
    germanClassifier: (s) => adapter.classifySentence(s),
  });
  const lexShows = [];
  lexOpList.fnArray.forEach((fn, i) => {
    if (fn === DEFAULT_PDFJS_OPS.showText) lexShows.push(i);
  });
  assert.equal(lexPlan.opGlyphMaps.get(lexShows[0]).get(4).label, "noun");  // Nord
  assert.equal(lexPlan.opGlyphMaps.get(lexShows[1]).get(0).label, "noun");  // Konflikt
  assert.equal(lexPlan.opGlyphMaps.get(lexShows[1]).get(0).boldWordText, "Konflikt");

  // 4. Truncated compound `Außen-\nund Sicherheitspolitik` -> kept separate (`Außen-` noun, `und` conjunction)
  const truncOpList = makeOpList([
    { tm: [72, 700], glyphs: makeGlyphs("Die Außen-") },
    { tm: [72, 684], glyphs: makeGlyphs("und Sicherheitspolitik") },
  ]);
  const truncPlan = planner.planOperatorList(truncOpList, {
    language: "de",
    germanReady: true,
    germanModelVersion: "stub-v1",
    germanClassifier: (s) => adapter.classifySentence(s),
  });
  const truncShows = [];
  truncOpList.fnArray.forEach((fn, i) => {
    if (fn === DEFAULT_PDFJS_OPS.showText) truncShows.push(i);
  });
  assert.equal(truncPlan.opGlyphMaps.get(truncShows[0]).get(4).label, "noun"); // Außen-
  assert.equal(truncPlan.opGlyphMaps.get(truncShows[1]).get(0).label, "conjunction"); // und
  assert.equal(truncPlan.opGlyphMaps.get(truncShows[1]).get(4).label, "noun"); // Sicherheitspolitik

  adapter.dispose();
  mgr.dispose();
});

test("Phase 4C [4]: LanguageRuntimeManager lazy loading, multi-Reader sharing, async invalidation & cache isolation", async () => {
  const bytes = makeStubGermanModelBytes();
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");

  let prefRaw = "";
  const prefStore = {
    getRaw: () => prefRaw,
    setRaw: (v) => {
      prefRaw = v;
    },
  };

  const metadataByItem = new Map([
    [101, "en-US"],
    [102, "de-DE"],
    [103, "de"],
    [104, ""],
  ]);

  let transportCalls = 0;
  let pendingLoad = createDeferred();
  const modelMgr = new GermanModelManager({
    expectedSha256: sha,
    transport: () => {
      transportCalls++;
      return pendingLoad.promise;
    },
  });

  const runtime = new LanguageRuntimeManager({
    prefStore,
    modelManager: modelMgr,
    readMetadataLanguage: (id) => metadataByItem.get(id) ?? "",
    log: () => {},
  });

  // 1. Pure English reading MUST NOT load German model!
  const readerEn = { itemID: 101 };
  const winEn = {};
  const snapEn = runtime.applyToWindow(readerEn, winEn);
  assert.equal(snapEn.effectiveLanguage, "en");
  assert.equal(transportCalls, 0);
  assert.equal(modelMgr.isLoaded(), false);
  assert.equal(modelMgr.getStatus().loadAttempts, 0);
  assert.equal(modelMgr.getStatus().activeLeaseCount, 0);

  // 2. Two German Readers share ONE singleton load
  const readerDe1 = { itemID: 102 };
  const readerDe2 = { itemID: 103 };
  const winDe1 = {};
  const winDe2 = {};
  let readyCalls1 = 0;
  let readyCalls2 = 0;

  runtime.applyToWindow(readerDe1, winDe1, () => readyCalls1++);
  runtime.applyToWindow(readerDe2, winDe2, () => readyCalls2++);
  assert.equal(transportCalls, 1, "Two German Readers must share ONE model load");

  // Resolve deferred German model load and wait deterministically (avoid fixed-15ms flake under parallel CI)
  pendingLoad.resolve({ bytes, compressed: false });
  const deadline = Date.now() + 500;
  while (
    Date.now() < deadline &&
    (!modelMgr.isLoaded() || readyCalls1 < 1 || readyCalls2 < 1)
  ) {
    await new Promise((r) => setTimeout(r, 10));
  }

  assert.equal(modelMgr.isLoaded(), true);
  assert.equal(modelMgr.getStatus().loadAttempts, 1);
  assert.equal(modelMgr.getStatus().activeLeaseCount, 2);
  assert.equal(readyCalls1, 1);
  assert.equal(readyCalls2, 1);
  assert.equal(winDe1.__CB_GERMAN_MODEL_READY__, true);
  assert.equal(winDe2.__CB_GERMAN_MODEL_READY__, true);

  // 3. Theme/color updates call applyToWindow repeatedly -> ZERO model re-init!
  runtime.applyToWindow(readerDe1, winDe1, () => readyCalls1++);
  runtime.applyToWindow(readerDe1, winDe1, () => readyCalls1++);
  assert.equal(modelMgr.getStatus().loadAttempts, 1);
  assert.equal(modelMgr.getStatus().activeLeaseCount, 2);

  // 4. Closing Reader 1 releases ONLY Reader 1's lease; Reader 2 continues classifying
  runtime.disposeReaderSession(readerDe1);
  assert.equal(modelMgr.getStatus().activeLeaseCount, 1);
  assert.equal(winDe1.__CB_LANGUAGE_BRIDGE__.classifyGermanSentence("Die Regierung führt ein.").length, 0);
  assert.equal(winDe2.__CB_LANGUAGE_BRIDGE__.classifyGermanSentence("Die Regierung führt ein.").length, 5);

  // 5. Async invalidation: switching language OR disposing runtime during pending load prevents stale refresh!
  const pending2 = createDeferred();
  const mgr2 = new GermanModelManager({
    expectedSha256: sha,
    transport: () => pending2.promise,
  });
  const rt2 = new LanguageRuntimeManager({
    prefStore: { getRaw: () => "", setRaw: () => {} },
    modelManager: mgr2,
    readMetadataLanguage: () => "de",
    log: () => {},
  });
  const rSwitch = { itemID: 201 };
  const wSwitch = {};
  let staleSwitchFired = false;
  rt2.applyToWindow(rSwitch, wSwitch, () => {
    staleSwitchFired = true;
  });
  // Switch to English BEFORE German load completes
  rt2.setReaderLanguageMode(rSwitch, "en");
  pending2.resolve({ bytes, compressed: false });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(staleSwitchFired, false, "Stale German load MUST NOT refresh Reader switched to English");
  assert.equal(mgr2.getStatus().activeLeaseCount, 0);

  // Disable plugin during pending load
  const pending3 = createDeferred();
  const mgr3 = new GermanModelManager({
    expectedSha256: sha,
    transport: () => pending3.promise,
  });
  const rt3 = new LanguageRuntimeManager({
    prefStore: { getRaw: () => "", setRaw: () => {} },
    modelManager: mgr3,
    readMetadataLanguage: () => "de",
    log: () => {},
  });
  const rDis = { itemID: 202 };
  let staleDisableFired = false;
  rt3.applyToWindow(rDis, {}, () => {
    staleDisableFired = true;
  });
  rt3.disposeAll();
  pending3.resolve({ bytes, compressed: false });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(staleDisableFired, false, "Stale German load after plugin disable MUST NOT fire refresh");
  assert.equal(mgr3.isLoaded(), false);

  // 6. German model init failure does NOT affect English Reader
  const failMgr = new GermanModelManager({
    expectedSha256: "0".repeat(64),
    transport: () => ({ bytes, compressed: false }),
  });
  const rtFail = new LanguageRuntimeManager({
    prefStore: { getRaw: () => "", setRaw: () => {} },
    modelManager: failMgr,
    readMetadataLanguage: (id) => (id === 301 ? "de" : "en"),
    log: () => {},
  });
  const wFailDe = {};
  const wOkEn = {};
  rtFail.applyToWindow({ itemID: 301 }, wFailDe);
  rtFail.applyToWindow({ itemID: 302 }, wOkEn);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(wFailDe.__CB_GERMAN_MODEL_READY__, false);
  assert.deepEqual(wFailDe.__CB_LANGUAGE_BRIDGE__.classifyGermanSentence("Die Regierung führt ein."), []);
  assert.equal(wOkEn.__CB_EFFECTIVE_LANGUAGE__, "en");

  // 7. PageTextPlan cache invalidates cleanly on language switch (en -> de -> off)
  const planner = new PageTextPlanner();
  const sampleOps = makeOpList([{ tm: [72, 700], glyphs: makeGlyphs("Die Regierung führt ein.") }]);
  const planEn = planner.planOperatorList(sampleOps, { language: "en" });
  const planDe = planner.planOperatorList(sampleOps, {
    language: "de",
    germanReady: true,
    germanModelVersion: "stub-v1",
    germanClassifier: (s) => winDe2.__CB_LANGUAGE_BRIDGE__.classifyGermanSentence(s),
  });
  const planOff = planner.planOperatorList(sampleOps, { language: "off" });
  assert.equal(planEn.language, "en");
  assert.equal(planDe.language, "de");
  assert.equal(planOff.language, "off");
  assert.equal(planOff.opGlyphMaps.size, 0, "Off mode must leave opGlyphMaps empty for native rendering");
  assert.ok(planner.getStats().invalidations >= 2);

  runtime.disposeAll();
});

test("Phase 4C [5]: BIO Quick Panel Language selector persistence, Auto reset, Off isolation & zero metadata writes", () => {
  // Minimal DOM mock for buildNativeBioPanel
  function makeElem(tag) {
    const el = {
      tagName: tag.toUpperCase(),
      style: {},
      children: [],
      attributes: {},
      listeners: {},
      _textContent: "",
      get textContent() {
        return this._textContent;
      },
      set textContent(v) {
        this._textContent = String(v ?? "");
        if (this._textContent === "") this.children = [];
      },
      value: "",
      checked: false,
      disabled: false,
      className: "",
      setAttribute(k, v) {
        this.attributes[k] = String(v);
      },
      getAttribute(k) {
        return this.attributes[k] ?? null;
      },
      appendChild(c) {
        this.children.push(c);
        return c;
      },
      addEventListener(ev, fn) {
        if (!this.listeners[ev]) this.listeners[ev] = [];
        this.listeners[ev].push(fn);
      },
      click() {
        for (const fn of this.listeners.click ?? []) fn({ stopPropagation() {}, preventDefault() {} });
      },
      queryAll(pred) {
        const out = [];
        const walk = (node) => {
          if (pred(node)) out.push(node);
          for (const ch of node.children ?? []) walk(ch);
        };
        walk(this);
        return out;
      },
    };
    return el;
  }
  const fakeDoc = { createElement: (tag) => makeElem(tag) };

  // In-memory pref store + metadata spy ensuring Zotero metadata is NEVER mutated
  let langPrefRaw = "";
  const themePrefs = new Map();
  let metadataMutations = 0;

  const langRuntime = new LanguageRuntimeManager({
    prefStore: {
      getRaw: () => langPrefRaw,
      setRaw: (v) => {
        langPrefRaw = v;
      },
    },
    readMetadataLanguage: () => "en-US",
    log: () => {},
  });

  const themeRuntime = new ThemeRuntimeManager({
    get: (k) => themePrefs.get(k),
    set: (k, v) => themePrefs.set(k, v),
    hasUserValue: (k) => themePrefs.has(k),
  });
  themeRuntime.init();

  const fakeReader = {
    itemID: 555,
    setField() {
      metadataMutations++;
    },
  };
  let refreshCount = 0;
  const panel = buildNativeBioPanel(fakeDoc, fakeReader, themeRuntime, "colorfulBionicMultilingual", {
    languageRuntime: langRuntime,
    onApplyAndRefresh: () => {
      refreshCount++;
    },
    onOpenPreferences: () => {},
  });

  const findLangBtn = (m) =>
    panel.queryAll((n) => n.getAttribute?.("data-cb-lang-mode") === m)[0];
  const getLangStatus = () =>
    panel.queryAll((n) => n.getAttribute?.("data-cb-role") === "language-status")[0]?.textContent ?? "";

  // Initial state: Auto -> English from Zotero metadata
  assert.ok(findLangBtn("auto"));
  assert.ok(findLangBtn("en"));
  assert.ok(findLangBtn("de"));
  assert.ok(findLangBtn("off"));
  assert.match(getLangStatus(), /English.*Zotero metadata \(en-US\)/);

  // Switch to Deutsch -> persists attachment override independently of Theme config, triggers refresh
  findLangBtn("de").click();
  assert.equal(refreshCount, 1);
  assert.deepEqual(JSON.parse(langPrefRaw), { "555": "de" });
  assert.match(getLangStatus(), /Deutsch.*This PDF override/);
  assert.equal(themeRuntime.resolveForReader(fakeReader, null).masterEnabled, true);

  // Switch to Off -> disables ONLY this PDF, global master switch stays true!
  findLangBtn("off").click();
  assert.equal(refreshCount, 2);
  assert.deepEqual(JSON.parse(langPrefRaw), { "555": "off" });
  assert.match(getLangStatus(), /Off.*This PDF override/);
  assert.equal(themeRuntime.resolveGlobal("light").masterEnabled, true);
  assert.equal(themeRuntime.resolveForReader(fakeReader, null).masterEnabled, true);

  // Restore Auto -> clears attachment override key completely!
  findLangBtn("auto").click();
  assert.equal(refreshCount, 3);
  assert.deepEqual(JSON.parse(langPrefRaw), {});
  assert.match(getLangStatus(), /English.*Zotero metadata \(en-US\)/);
  assert.equal(metadataMutations, 0, "Zotero bibliographic metadata must NEVER be modified");

  // Corrupt JSON in attachmentLanguageOverrides degrades safely with ZERO writes!
  let corruptWrites = 0;
  const corruptRuntime = new LanguageRuntimeManager({
    prefStore: {
      getRaw: () => "{corrupt-json",
      setRaw: () => {
        corruptWrites++;
      },
    },
    readMetadataLanguage: () => "de",
    log: () => {},
  });
  assert.equal(corruptRuntime.getAttachmentLanguageOverride(555), "auto");
  assert.equal(corruptRuntime.setAttachmentLanguageOverride(555, "en"), false);
  assert.equal(corruptWrites, 0, "Corrupt override pref must NEVER be overwritten silently");
});

test("Phase 4C [6]: Optional external perceptron model end-to-end PageTextPlanner + computeBionicGlyphsFromPlan integration", async (t) => {
  const modelPath = process.env.CB_DE_MODEL_PATH || "";
  if (!modelPath || !fs.existsSync(modelPath)) {
    t.skip("Optional local German model not provided via CB_DE_MODEL_PATH");
    return;
  }
  const rawBytes = new Uint8Array(fs.readFileSync(modelPath));
  const mgr = new GermanModelManager({
    transport: () => ({ bytes: rawBytes, compressed: false, transportName: "local-optional-model" }),
  });
  const adapter = new GermanLanguageAdapter({ modelManager: mgr, strategy: "B" });
  await adapter.init();
  const planner = new PageTextPlanner();

  // Academic German sentence with separable verb, compound noun, nominalization, and cross-showText split
  const opList = makeOpList([
    { tm: [72, 700], glyphs: makeGlyphs("Die Regierung führt eine ") },
    { tm: [195, 700], glyphs: makeGlyphs("Außen") },
    { tm: [220, 700], glyphs: makeGlyphs("wirtschaftspolitik ein.") },
  ]);

  const plan = planner.planOperatorList(opList, {
    language: "de",
    germanReady: true,
    germanModelVersion: "optional-external-de-model",
    germanClassifier: (s) => adapter.classifySentence(s),
  });
  const shows = [];
  opList.fnArray.forEach((fn, i) => {
    if (fn === DEFAULT_PDFJS_OPS.showText) shows.push(i);
  });

  // `führt` (verb), `Außen`+`wirtschaftspolitik` (single stitched noun, len 23), `ein` (PTKVZ -> verb, len 3)
  const m0 = plan.opGlyphMaps.get(shows[0]);
  const m1 = plan.opGlyphMaps.get(shows[1]);
  const m2 = plan.opGlyphMaps.get(shows[2]);
  assert.equal(m0.get(14).label, "verb"); // 'f' in führt
  assert.equal(m0.get(14).boldWordText, "führt");
  assert.equal(m1.get(0).label, "noun");  // 'A' in Außen
  assert.equal(m2.get(0).label, "noun");  // 'w' in wirtschaftspolitik
  assert.equal(m1.get(0).tokenIndex, m2.get(0).tokenIndex);
  assert.equal(m1.get(0).boldWordLength, 23);
  assert.equal(m2.get(0).boldWordLength, 23);
  assert.equal(m2.get(19).label, "verb"); // 'e' in ein (PTKVZ!)
  assert.equal(m2.get(19).boldWordText, "ein");
  assert.equal(m2.get(19).boldWordLength, 3);
  assert.notEqual(m0.get(14).tokenIndex, m2.get(19).tokenIndex);

  adapter.dispose();
  mgr.dispose();
});
