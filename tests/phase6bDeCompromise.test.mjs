/**
 * Phase 6B — Default Public German Engine (`de-compromise`) Regression Suite
 *
 * Runs 100% offline with ZERO private models, ZERO Zotero, and ZERO network requests.
 * Verifies:
 *   1. Out-of-the-box German POS tagging, compounds, separable verbs, pronouns, punctuation, offsets
 *   2. Exact UTF-16 span integrity across umlauts, ß, quotes, tabs/newlines, and duplicate tokens
 *   3. Coexistence with English `compromise` in the same Gecko 140 bundle
 *   4. Default `LanguageRuntimeManager` lazy loading (English = 0 German init, German = auto ready)
 *   5. End-to-end `PageTextPlanner` + `computeBionicGlyphsFromPlan` mapping with cross-showText compound
 *   6. Custom developer `LanguageAdapter` extension hook (`createGermanAdapter`)
 *   7. Public release identity & upstream-only migration invariants
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";

const REPO = path.resolve(".");
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cb-p6b-test-"));
const ESBUILD = path.join(REPO, "node_modules/.bin/esbuild");
const ENTRY_PATH = path.join(TMP_DIR, "entry.ts");
const BUNDLE_PATH = path.join(TMP_DIR, "p6b.mjs");

fs.writeFileSync(
  ENTRY_PATH,
  `
export * from "${path.join(REPO, "src/nlp/index.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/modules/languageRuntime.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/reader/pageTextPlanner.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/reader/pdfText.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/reader/pdfjsAdapter.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/utils/nlp.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/utils/migration.ts").replace(/\\/g, "/")}";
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
  DeCompromiseGermanAdapter,
  DE_COMPROMISE_ADAPTER_ID,
  DE_COMPROMISE_MODEL_VERSION,
  LanguageRuntimeManager,
  PageTextPlanner,
  computeBionicGlyphsFromPlan,
  DEFAULT_PDFJS_OPS,
  classifySentenceTokens,
  LEGACY_PREFS_PREFIX,
  migrateLegacyPrefs,
} = mod;

process.on("exit", () => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
});

function makeGlyphs(str, width = 500) {
  return Array.from(str, (ch) => ({
    unicode: ch,
    originalCharCode: ch.charCodeAt(0),
    fontChar: ch,
    width,
    isSpace: ch === " ",
    isInFont: true,
  }));
}

function makeOpList(items) {
  const fnArray = [DEFAULT_PDFJS_OPS.beginText, DEFAULT_PDFJS_OPS.setFont];
  const argsArray = [[], ["g_d0_f1", 10]];
  for (const it of items) {
    fnArray.push(DEFAULT_PDFJS_OPS.setTextMatrix);
    argsArray.push([1, 0, 0, 1, it.tm[0], it.tm[1]]);
    fnArray.push(DEFAULT_PDFJS_OPS.showText);
    argsArray.push([it.glyphs]);
  }
  fnArray.push(DEFAULT_PDFJS_OPS.endText);
  argsArray.push([]);
  return { fnArray, argsArray, lastChunk: true };
}

test("Phase 6B [1]: DeCompromiseGermanAdapter initializes offline and classifies core German POS categories", async () => {
  const adapter = new DeCompromiseGermanAdapter();
  assert.equal(adapter.isReady(), false);
  assert.deepEqual(adapter.classifySentence("Die Katze schläft."), []);

  await adapter.init();
  assert.equal(adapter.isReady(), true);
  assert.equal(adapter.adapterId, DE_COMPROMISE_ADAPTER_ID);
  assert.equal(adapter.modelVersion, DE_COMPROMISE_MODEL_VERSION);

  const tokens = adapter.classifySentence("Die schnelle Katze springt über den großen Hund.");
  const byText = Object.fromEntries(tokens.map((t) => [t.text, t]));
  assert.equal(byText.Die.visualCategory, "other");
  assert.equal(byText.schnelle.visualCategory, "adjective");
  assert.equal(byText.Katze.visualCategory, "noun");
  assert.equal(byText.springt.visualCategory, "verb");
  assert.equal(byText.über.visualCategory, "other");
  assert.equal(byText.den.visualCategory, "other");
  assert.equal(byText.großen.visualCategory, "adjective");
  assert.equal(byText.Hund.visualCategory, "noun");
  assert.equal(byText["."].visualCategory, "punctuation");

  adapter.dispose();
  assert.equal(adapter.isReady(), false);
  assert.deepEqual(adapter.classifySentence("Die Katze schläft."), []);
});

test("Phase 6B [2]: Separable verbs, compounds, pronouns, conjunctions, auxiliaries & discourse toggle", async () => {
  const adapter = new DeCompromiseGermanAdapter();
  await adapter.init();

  // V2 separable verb particles -> PTKVZ / verb
  const sep1 = adapter.classifySentence("Der Autor führt eine neue Methode für die Datenanalyse ein.");
  assert.equal(sep1.find((t) => t.text === "führt").visualCategory, "verb");
  assert.equal(sep1.find((t) => t.text === "Datenanalyse").visualCategory, "noun");
  assert.equal(sep1.find((t) => t.text === "ein").visualCategory, "verb");
  assert.equal(sep1.find((t) => t.text === "ein").isSeparableParticle, true);

  // Subordinate fused verb + pronoun mapping (NOT noun!)
  const sep2 = adapter.classifySentence("Ich rufe dich morgen an, weil sie nach Hause geht.");
  assert.equal(sep2.find((t) => t.text === "Ich").visualCategory, "other");
  assert.equal(sep2.find((t) => t.text === "dich").visualCategory, "other");
  assert.equal(sep2.find((t) => t.text === "sie").visualCategory, "other");
  assert.equal(sep2.find((t) => t.text === "rufe").visualCategory, "verb");
  assert.equal(sep2.find((t) => t.text === "an").isSeparableParticle, true);
  assert.equal(sep2.find((t) => t.text === "weil").visualCategory, "conjunction");
  assert.equal(sep2.find((t) => t.text === "Hause").visualCategory, "noun");
  assert.equal(sep2.find((t) => t.text === "geht").visualCategory, "verb");

  // Long & hyphenated compounds
  const comp = adapter.classifySentence(
    "Die Wissenschaftsministerium veröffentlicht die Forschungsergebnisse und das Bundes-Verfassungsgericht prüft sie.",
  );
  assert.equal(comp.find((t) => t.text === "Wissenschaftsministerium").visualCategory, "noun");
  assert.equal(comp.find((t) => t.text === "Forschungsergebnisse").visualCategory, "noun");
  assert.equal(comp.find((t) => t.text === "Bundes-Verfassungsgericht").visualCategory, "noun");
  assert.equal(comp.find((t) => t.text === "veröffentlicht").visualCategory, "verb");
  assert.equal(comp.find((t) => t.text === "und").visualCategory, "conjunction");
  assert.equal(comp.find((t) => t.text === "prüft").visualCategory, "verb");

  // Auxiliaries, participles, adverbs, discourse marker toggle
  const discDefault = adapter.classifySentence(
    "Die Ergebnisse sind jedoch nicht eindeutig, und die Kinder haben laut gelacht.",
  );
  assert.equal(discDefault.find((t) => t.text === "sind").visualCategory, "verb");
  assert.equal(discDefault.find((t) => t.text === "haben").visualCategory, "verb");
  assert.equal(discDefault.find((t) => t.text === "gelacht").visualCategory, "verb");
  assert.equal(discDefault.find((t) => t.text === "jedoch").visualCategory, "adverb");
  assert.equal(discDefault.find((t) => t.text === "eindeutig").visualCategory, "adjective");

  const discToggle = adapter.classifySentence(
    "Die Ergebnisse sind jedoch nicht eindeutig.",
    { discourseConnectivesAsConjunction: true },
  );
  assert.equal(discToggle.find((t) => t.text === "jedoch").visualCategory, "conjunction");

  adapter.dispose();
});

test("Phase 6B [3]: Exact UTF-16 span integrity, punctuation/symbol guard & duplicate words", async () => {
  const adapter = new DeCompromiseGermanAdapter();
  await adapter.init();

  const samples = [
    "„Die Straße ist naß“, sagte Frau Müller (München) — wirklich?",
    "  Mehrere   Leerzeichen\tund\nUmbruch  auf  Seite  2.  ",
    "Der Test testet den Test, aber der andere Test schlägt fehl.",
    "Über 1.234,56 Euro wurden gemäß § 12 Abs. 3 ausgezahlt.",
  ];

  for (const s of samples) {
    const tokens = adapter.classifySentence(s);
    assert.ok(tokens.length > 0);
    for (const tok of tokens) {
      assert.equal(s.slice(tok.start, tok.end), tok.text, `Span mismatch for ${JSON.stringify(tok.text)}`);
    }
  }

  // Duplicate surface words retain distinct offsets and categories
  const dup = adapter.classifySentence("Der Test testet den Test, aber der andere Test schlägt fehl.");
  const testToks = dup.filter((t) => t.text === "Test");
  assert.equal(testToks.length, 3);
  assert.ok(testToks[0].start < testToks[1].start && testToks[1].start < testToks[2].start);
  assert.ok(testToks.every((t) => t.visualCategory === "noun"));

  // Legal section sign `§` must stay neutral (not miscolored as adverb)
  const legal = adapter.classifySentence("Über 1.234,56 Euro wurden gemäß § 12 Abs. 3 ausgezahlt.");
  assert.equal(legal.find((t) => t.text === "§").visualCategory, "other");
  assert.equal(legal.find((t) => t.text === "§").linguisticTag, "PUNCT");
  assert.equal(legal.find((t) => t.text === "1.234,56").visualCategory, "other");
  assert.equal(legal.find((t) => t.text === "Euro").visualCategory, "noun");
  assert.equal(legal.find((t) => t.text === "ausgezahlt").visualCategory, "verb");

  // Cache hit check on repeated call
  const before = adapter.getHealth().cache.hits;
  adapter.classifySentence(samples[0]);
  assert.equal(adapter.getHealth().cache.hits, before + 1);

  adapter.dispose();
});

test("Phase 6B [4]: English compromise remains completely unaffected alongside de-compromise", () => {
  const enSentence = "The quick brown fox jumps over the lazy dog.";
  const tokens = classifySentenceTokens(enSentence);
  const byText = Object.fromEntries(tokens.map((t) => [t.text, t.label]));
  assert.equal(byText.fox, "noun");
  assert.equal(byText.jumps, "verb");
  assert.equal(byText.quick, "adjective");
  assert.equal(byText.dog, "noun");
});

test("Phase 6B [5]: Default LanguageRuntimeManager loads de-compromise out of the box (English untouched)", async () => {
  const store = new Map();
  const runtime = new LanguageRuntimeManager({
    prefStore: { getRaw: () => store.get("lang"), setRaw: (v) => store.set("lang", v) },
    readMetadataLanguage: (id) => (id === 1 ? "en-US" : "de-DE"),
  });

  // English PDF does not initialize German adapter
  const enReader = { itemID: 1 };
  const enSnap = runtime.getReaderSnapshot(enReader);
  assert.equal(enSnap.effectiveLanguage, "en");
  assert.equal(enSnap.germanModelLoaded, false);

  // German PDF initializes default de-compromise adapter with zero private models or network
  const deReader = { itemID: 2 };
  const ready = await runtime.ensureGermanReadyForReader(deReader);
  assert.equal(ready, true);
  const deSnap = runtime.getReaderSnapshot(deReader);
  assert.equal(deSnap.effectiveLanguage, "de");
  assert.equal(deSnap.germanModelLoaded, true);
  assert.equal(deSnap.germanModelFailed, false);

  const win = {};
  runtime.applyToWindow(deReader, win);
  assert.equal(win.__CB_GERMAN_MODEL_READY__, true);
  assert.equal(win.__CB_GERMAN_MODEL_VERSION__, DE_COMPROMISE_MODEL_VERSION);
  const out = win.__CB_LANGUAGE_BRIDGE__.classifyGermanSentence(
    "Die Regierung führt eine Reform ein.",
  );
  assert.equal(out.find((t) => t.text === "führt").visualCategory, "verb");
  assert.equal(out.find((t) => t.text === "Reform").visualCategory, "noun");
  assert.equal(out.find((t) => t.text === "ein").isSeparableParticle, true);

  runtime.disposeAll();
});

test("Phase 6B [6]: End-to-end PageTextPlanner + computeBionicGlyphsFromPlan with de-compromise", async () => {
  const adapter = new DeCompromiseGermanAdapter();
  await adapter.init();
  const planner = new PageTextPlanner();

  // Realistic PDF.js cursor coordinates matching 500/1000 em * 10pt = 5pt per glyph:
  // "Die Regierung führt eine " (25*5=125 -> 72+125=197), "Außen" (5*5=25 -> 197+25=222)
  const opList = makeOpList([
    { tm: [72, 700], glyphs: makeGlyphs("Die Regierung führt eine ") },
    { tm: [197, 700], glyphs: makeGlyphs("Außen") },
    { tm: [222, 700], glyphs: makeGlyphs("wirtschaftspolitik ein.") },
  ]);

  const plan = planner.planOperatorList(opList, {
    language: "de",
    germanReady: true,
    germanModelVersion: DE_COMPROMISE_MODEL_VERSION,
    germanClassifier: (s) => adapter.classifySentence(s),
  });

  const shows = [];
  opList.fnArray.forEach((fn, i) => {
    if (fn === DEFAULT_PDFJS_OPS.showText) shows.push(i);
  });

  const m0 = plan.opGlyphMaps.get(shows[0]);
  const m1 = plan.opGlyphMaps.get(shows[1]);
  const m2 = plan.opGlyphMaps.get(shows[2]);
  assert.equal(m0.get(4).label, "noun"); // 'R' in Regierung
  assert.equal(m0.get(14).label, "verb"); // 'f' in führt
  assert.equal(m0.get(14).boldWordText, "führt");
  assert.equal(m1.get(0).label, "noun"); // 'A' in Außenwirtschaftspolitik
  assert.equal(m2.get(0).label, "noun"); // 'w' in Außenwirtschaftspolitik
  assert.equal(m1.get(0).tokenIndex, m2.get(0).tokenIndex);
  assert.equal(m1.get(0).boldWordLength, 23);
  assert.equal(m2.get(0).boldWordLength, 23);
  assert.equal(m2.get(19).label, "verb"); // 'e' in ein (PTKVZ)
  assert.equal(m2.get(19).boldWordText, "ein");
  assert.equal(m2.get(19).boldWordLength, 3);
  assert.notEqual(m0.get(14).tokenIndex, m2.get(19).tokenIndex);

  const segments = computeBionicGlyphsFromPlan(
    opList.argsArray[shows[2]][0],
    m2,
    { parsingOffset: 0, bionicRatio: 0.5 },
  );
  assert.ok(
    segments.some((s) => s.isHighlightedVerb && s.isBold),
    "Separable particle 'ein' should get bold verb prefix segment",
  );
  assert.ok(
    segments.some((s) => s.isHighlightedNoun),
    "Stitched compound 'wirtschaftspolitik' should map to noun segment",
  );
  adapter.dispose();
});

test("Phase 6B [7]: Custom developer LanguageAdapter hook plugs cleanly into LanguageRuntimeManager", async () => {
  let initCount = 0;
  const customAdapter = {
    adapterId: "custom-dev-adapter",
    language: "de",
    modelVersion: "custom-1.0.0",
    ready: false,
    async init() {
      initCount++;
      this.ready = true;
    },
    isReady() {
      return this.ready;
    },
    classifySentence(sentence) {
      return sentence.length > 0
        ? [
            {
              text: sentence,
              start: 0,
              end: sentence.length,
              linguisticTag: "NOUN",
              visualCategory: "noun",
              isSeparableParticle: false,
            },
          ]
        : [];
    },
    async classifySentenceAsync(sentence) {
      if (!this.ready) await this.init();
      return this.classifySentence(sentence);
    },
    dispose() {
      this.ready = false;
    },
    getHealth() {
      return {
        adapterId: this.adapterId,
        language: this.language,
        modelVersion: this.modelVersion,
        status: this.ready ? "ready" : "uninitialized",
        ready: this.ready,
        failed: false,
        cache: { size: 0, maxEntries: 0, hits: 0, misses: 0, evictions: 0 },
      };
    },
  };

  const store = new Map();
  const runtime = new LanguageRuntimeManager({
    prefStore: { getRaw: () => store.get("lang"), setRaw: (v) => store.set("lang", v) },
    readMetadataLanguage: () => "de",
    createGermanAdapter: () => customAdapter,
  });

  const reader = { itemID: 99 };
  const ok = await runtime.ensureGermanReadyForReader(reader);
  assert.equal(ok, true);
  assert.equal(initCount, 1);

  const win = {};
  runtime.applyToWindow(reader, win);
  assert.equal(win.__CB_GERMAN_MODEL_VERSION__, "custom-1.0.0");
  assert.equal(win.__CB_LANGUAGE_BRIDGE__.classifyGermanSentence("Test")[0].visualCategory, "noun");
  runtime.disposeAll();
});

test("Phase 6B [8]: Public identity, Manual update policy & upstream-only migration invariants", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
  assert.equal(pkg.name, "colorful-bionic-multilingual");
  assert.equal(pkg.version, "1.2.1");
  assert.equal(pkg.config.addonID, "colorful-bionic-multilingual@mysanlanchi.github.io");
  assert.equal(pkg.config.addonRef, "colorfulBionicMultilingual");
  assert.equal(pkg.config.addonInstance, "ColorfulBionicMultilingual");
  assert.equal(pkg.config.prefsPrefix, "extensions.colorfulBionicMultilingual");

  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "addon/manifest.json"), "utf8"));
  assert.equal(
    manifest.applications.zotero.update_url,
    "https://colorful-bionic-multilingual.invalid/update.json",
  );
  assert.equal(manifest.applications.zotero.strict_min_version, "10.0");
  assert.equal(manifest.applications.zotero.strict_max_version, "11.*");

  // Migration only reads original upstream `extensions.colorfulBionic.*`
  assert.equal(LEGACY_PREFS_PREFIX, "extensions.colorfulBionic");
  const data = new Map([
    ["extensions.colorfulBionic.verbHighlightColor", "#112233"],
    ["extensions.otherVariantExample.verbHighlightColor", "#ABCDEF"],
  ]);
  const store = {
    get: (k) => data.get(k),
    set: (k, v) => data.set(k, v),
    prefHasUserValue: (k) => data.has(k),
  };
  const res = migrateLegacyPrefs(store, pkg.config.prefsPrefix);
  assert.equal(res.executed, true);
  assert.equal(data.get("extensions.colorfulBionicMultilingual.verbHighlightColor"), "#112233");
});
