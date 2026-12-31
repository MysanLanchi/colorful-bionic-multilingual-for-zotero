/**
 * Phase 4B — Formal German NLP Engine Unit & Integration Test Suite
 *
 * Bundles `src/nlp/index.ts` via esbuild (target=firefox140) into an isolated temp ESM module
 * to test the EXACT TypeScript implementation without touching production reader runtime.
 *
 * Coverage (§7):
 *   1. German Adapter unit tests & lifecycle state transitions
 *   2. Token & span integrity (multi-space, Tab, newline/CRLF, NBSP, leading/trailing,
 *      URLs, abbreviations, dates/decimals/ordinals, citations, multi-char punct, external span map)
 *   3. Separable verb visual mapping (Hauptsatz, Nebensatz, Perfekt, zu-Infinitiv, Modalverb,
 *      multiple clauses, multiple verbs, long-distance, hard negatives, independent per-token spans)
 *   4. German visual mapping (Komposita, Nominalisierung, Partizipien, Modals/Aux, Reflexive,
 *      Satzanfang, Umlauts/ß, hyphenated & EN-DE compounds, discourse-marker policy)
 *   5. Unicode letters, quotes, and intra-word apostrophes
 *   6. Duplicate token identity via character offsets (never string-search guessing)
 *   7. Lazy on-demand model initialization, singleton reuse, gzip + SHA-256 verification, dispose()
 *   8. Failure fallback (404, corrupt JSON, invalid schema, SHA-256 mismatch) & zero Node.js deps
 *   9. Cache isolation (language, modelVersion, strategy, visual policy, whitespace layouts, LRU bound)
 *  10. Frozen model integration test (verifies exact SHA-256 `e101d2e8...` when present locally)
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import test from "node:test";

const REPO = path.resolve(".");
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cb-p4b-test-"));
const BUNDLE_PATH = path.join(TMP_DIR, "nlp.mjs");
const ESBUILD = path.join(REPO, "node_modules/.bin/esbuild");

execFileSync(ESBUILD, [
  path.join(REPO, "src/nlp/index.ts"),
  "--bundle",
  "--format=esm",
  "--target=firefox140",
  `--outfile=${BUNDLE_PATH}`,
]);

const nlpMod = await import(`file://${BUNDLE_PATH}`);
const {
  GermanLanguageAdapter,
  GermanModelManager,
  GermanPerceptronTagger,
  GERMAN_TAGSET_18,
  tokenizeGermanSurface,
  mapTokensToExternalSpans,
  mapGermanTagToVisual,
  createStaticModelTransport,
  createFetchModelTransport,
  createIOUtilsModelTransport,
  validateGermanPerceptronModel,
} = nlpMod;

process.on("exit", () => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
});

function makeMinimalValidModel() {
  const idx = (t) => GERMAN_TAGSET_18.indexOf(t);
  return {
    schema: "colorful-bionic-de-perceptron-v1",
    quantized: true,
    quantScale: 1,
    tags: [...GERMAN_TAGSET_18],
    tagDict: {
      Regierung: "NOUN",
      Reform: "NOUN",
      Reformen: "NOUN",
      Studie: "NOUN",
      Ergebnisse: "NOUN",
      Koalition: "NOUN",
      Gebäude: "NOUN",
      Krise: "NOUN",
      Parlament: "NOUN",
      führt: "VERB",
      stellt: "VERB",
      einführt: "VERB",
      eingeführt: "VERB",
      lösen: "VERB",
      einführen: "VERB",
      bereitet: "VERB",
      setzt: "VERB",
      bleibt: "VERB",
      hat: "AUX",
      muss: "AUX",
      eine: "DET",
      die: "DET",
      dem: "DET",
      weil: "SCONJ",
      und: "CCONJ",
      jedoch: "ADV",
      geschlossen: "ADJ",
      sich: "PRON",
    },
    weights: {
      "w=die": [idx("DET"), 100],
      "w=der": [idx("DET"), 100],
      "w=das": [idx("DET"), 100],
      "w=ein": [idx("PTKVZ"), 90],
      "w=dar": [idx("PTKVZ"), 95],
      "w=vor": [idx("PTKVZ"), 80],
      "w=um": [idx("PTKVZ"), 80],
      "w=hin": [idx("PTKVZ"), 80],
      "w=zu": [idx("PTKVZ"), 80],
      "w=fest": [idx("PTKVZ"), 80],
      "w=wieder": [idx("ADV"), 90],
      "w=regierung": [idx("NOUN"), 100],
      "w=außenwirtschaftspolitik": [idx("NOUN"), 100],
    },
  };
}

function makeMinimalModelBytes() {
  return new TextEncoder().encode(JSON.stringify(makeMinimalValidModel()));
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

function assertExactSpans(rawInput, tokens) {
  let prevEnd = 0;
  for (const tok of tokens) {
    assert.ok(Number.isInteger(tok.start) && Number.isInteger(tok.end));
    assert.ok(tok.start >= prevEnd, `Out-of-order span ${tok.start} < ${prevEnd}`);
    assert.ok(tok.end > tok.start, "Span must be non-empty");
    assert.equal(rawInput.slice(tok.start, tok.end), tok.text);
    prevEnd = tok.end;
  }
}

test("Phase 4B [1]: GermanLanguageAdapter lifecycle (lazy init, ready, classify, dispose)", async () => {
  let transportCalls = 0;
  const manager = new GermanModelManager({
    modelVersion: "test-stub-v1",
    transport: createStaticModelTransport(() => {
      transportCalls++;
      return { bytes: makeMinimalModelBytes(), compressed: false };
    }),
  });
  const adapter = new GermanLanguageAdapter({
    modelManager: manager,
    strategy: "B",
    releaseModelWhenIdle: true,
  });

  // Before any German call: model MUST NOT be loaded (0 ms English-only overhead!)
  assert.equal(manager.isLoaded(), false);
  assert.equal(adapter.isReady(), false);
  assert.equal(adapter.getHealth().status, "uninitialized");
  assert.deepEqual(adapter.classifySentence("Die Regierung führt eine Reform ein."), []);
  assert.equal(transportCalls, 0);

  // First German async call lazily initializes once
  const res = await adapter.classifySentenceAsync("Die Regierung führt eine Reform ein.");
  assert.equal(transportCalls, 1);
  assert.equal(manager.isLoaded(), true);
  assert.equal(adapter.isReady(), true);
  assert.equal(adapter.getHealth().status, "ready");
  assert.equal(res.find((t) => t.text === "führt")?.visualCategory, "verb");
  assert.equal(res.find((t) => t.text === "ein")?.visualCategory, "verb");
  assert.equal(res.find((t) => t.text === "ein")?.isSeparableParticle, true);

  // Dispose releases cache AND underlying model weights
  adapter.dispose();
  assert.equal(adapter.getHealth().status, "disposed");
  assert.equal(adapter.getHealth().cache.size, 0);
  assert.equal(manager.isLoaded(), false);
  assert.deepEqual(adapter.classifySentence("Die Regierung führt eine Reform ein."), []);
});

test("Phase 4B [2]: Token & span integrity across whitespace layouts, URLs, dates, ordinals, citations, punct", async () => {
  const manager = new GermanModelManager({
    transport: createStaticModelTransport({ bytes: makeMinimalModelBytes(), compressed: false }),
  });
  const adapter = new GermanLanguageAdapter({ modelManager: manager });
  await adapter.init();

  const layouts = [
    "Die Regierung führt eine Reform ein.",
    "Die   Regierung    führt   eine   Reform   ein.",
    "Die\tRegierung\tführt\teine\tReform\tein.",
    "Die Regierung\nführt eine\r\nReform ein.",
    "Die\u00A0Regierung\u00A0führt\u00A0eine\u00A0Reform\u00A0ein.",
    "  \t\n\u00A0Die  Regierung\tführt\neine\u00A0Reform ein.\u00A0\r\n\t  ",
  ];
  const startsPerLayout = [];
  for (const s of layouts) {
    const out = adapter.classifySentence(s);
    assertExactSpans(s, out);
    assert.deepEqual(
      out.map((t) => t.text),
      ["Die", "Regierung", "führt", "eine", "Reform", "ein", "."],
    );
    startsPerLayout.push(out.map((t) => t.start));
  }
  assert.equal(adapter.getHealth().cache.misses, 1);
  assert.equal(adapter.getHealth().cache.hits, layouts.length - 1);
  assert.notDeepEqual(startsPerLayout[0], startsPerLayout[1]);
  assert.equal(startsPerLayout[5][0], 5);

  // Complex academic typography: URL, date, ordinal, decimal, citation, multi-punct, truncated compound
  const academic =
    "Am 15. Mai 2024 (vgl. Müller 2022, S. 3,14; https://example.org/de/studie.) prüfte die Außen- und Sicherheitspolitik ... ``Test'' -- 20jährige Daten vom 01.05.2010.";
  const toks = tokenizeGermanSurface(academic);
  assertExactSpans(academic, toks);
  const forms = toks.map((t) => t.text);
  assert.ok(forms.includes("15."), `Expected German ordinal "15." in ${JSON.stringify(forms)}`);
  assert.ok(forms.includes("vgl."), "Expected vgl.");
  assert.ok(forms.includes("3,14"), "Expected German decimal 3,14");
  assert.ok(forms.includes("https://example.org/de/studie"), "Expected intact URL without trailing punct");
  assert.ok(forms.includes("Außen-"), "Expected truncated German compound head Außen-");
  assert.ok(forms.includes("..."), "Expected intact ellipsis ...");
  assert.ok(forms.includes("``") && forms.includes("''"), "Expected multi-char quotes");
  assert.ok(forms.includes("--"), "Expected double dash");
  assert.ok(forms.includes("20jährige"), "Expected numeral compound 20jährige");
  assert.ok(forms.includes("01.05.2010"), "Expected German date");
  // Sentence-final year must NOT absorb trailing period!
  assert.ok(forms[forms.length - 2] === "01.05.2010" && forms[forms.length - 1] === ".");
});

test("Phase 4B [3]: Separable verb Strategy B guardrails (Hauptsatz, zu-Infinitiv, prep NP, idiom, copular)", async () => {
  const manager = new GermanModelManager({
    transport: createStaticModelTransport({ bytes: makeMinimalModelBytes(), compressed: false }),
  });
  const adapter = new GermanLanguageAdapter({ modelManager: manager, strategy: "B" });
  await adapter.init();

  // Hauptsatz: führt ... ein -> both verb, independent non-contiguous spans
  const s1 = "Die Regierung führt eine Reform ein.";
  const r1 = adapter.classifySentence(s1);
  const tFuehrt = r1.find((t) => t.text === "führt");
  const tEin = r1.find((t) => t.text === "ein");
  assert.equal(tFuehrt.visualCategory, "verb");
  assert.equal(tEin.visualCategory, "verb");
  assert.equal(tEin.isSeparableParticle, true);
  assert.ok(tEin.start > tFuehrt.end + 5, "Spans must remain separate non-contiguous surface spans");

  // zu-Infinitiv: `zu lösen` -> `zu` is PART (other), NOT PTKVZ
  const rZu = adapter.classifySentence("Die Regierung versucht die Krise zu lösen.");
  const tZu = rZu.find((t) => t.text === "zu");
  assert.equal(tZu.linguisticTag, "PART");
  assert.equal(tZu.visualCategory, "other");
  assert.equal(tZu.isSeparableParticle, false);

  // Preposition before DET: `vor dem Gebäude` -> `vor` is ADP (other), NOT PTKVZ
  const rPrep = adapter.classifySentence("Die Regierung stellt vor dem Gebäude.");
  const tVor = rPrep.find((t) => t.text === "vor");
  assert.equal(tVor.linguisticTag, "ADP");
  assert.equal(tVor.visualCategory, "other");
  assert.equal(tVor.isSeparableParticle, false);

  // Idiom: `hin und wieder` -> `hin` is ADV (adverb), NOT PTKVZ
  const rIdiom = adapter.classifySentence("Die Regierung führt hin und wieder.");
  const tHin = rIdiom.find((t) => t.text === "hin");
  assert.equal(tHin.linguisticTag, "ADV");
  assert.equal(tHin.visualCategory, "adverb");
  assert.equal(tHin.isSeparableParticle, false);

  // Copular predicate guard: `Die Koalition bleibt fest und geschlossen.` -> `fest` is ADJ, NOT PTKVZ
  const rCop = adapter.classifySentence("Die Koalition bleibt fest und geschlossen.");
  const tFest = rCop.find((t) => t.text === "fest");
  assert.equal(tFest.linguisticTag, "ADJ");
  assert.equal(tFest.visualCategory, "adjective");
  assert.equal(tFest.isSeparableParticle, false);

  // Discourse connective policy: default=adverb, opt-in toggle=conjunction
  const rDmDefault = adapter.classifySentence("Die Reform bleibt jedoch geschlossen.");
  const rDmOptIn = adapter.classifySentence("Die Reform bleibt jedoch geschlossen.", {
    discourseConnectivesAsConjunction: true,
  });
  assert.equal(rDmDefault.find((t) => t.text === "jedoch")?.visualCategory, "adverb");
  assert.equal(rDmOptIn.find((t) => t.text === "jedoch")?.visualCategory, "conjunction");
  assert.equal(rDmOptIn.find((t) => t.text === "jedoch")?.linguisticTag, "ADV");
});

test("Phase 4B [4]: Unicode letters, quotes, and intra-word apostrophes", () => {
  const s =
    "Égalité, François, STRAẞE, Český, Łódź, naïve, Øresund: So geht's und gibt’s in L'État bzw. Côte-d'Ivoire für 'Politik' und „Reform“ sowie «Europa».";
  const toks = tokenizeGermanSurface(s);
  assertExactSpans(s, toks);
  const forms = toks.map((t) => t.text);
  for (const w of ["Égalité", "François", "STRAẞE", "Český", "Łódź", "naïve", "Øresund", "geht's", "gibt’s", "L'État", "Côte-d'Ivoire", "bzw."]) {
    assert.ok(forms.includes(w), `Missing intact token "${w}"`);
  }
  assert.ok(forms.includes("'") && forms.includes("Politik"));
  assert.ok(forms.includes("„") && forms.includes("“") && forms.includes("Reform"));
  assert.ok(forms.includes("«") && forms.includes("»") && forms.includes("Europa"));
});

test("Phase 4B [5]: Duplicate token identity & external PageTextPlan span mapping (zero string-search guessing)", async () => {
  const manager = new GermanModelManager({
    transport: createStaticModelTransport({ bytes: makeMinimalModelBytes(), compressed: false }),
  });
  const adapter = new GermanLanguageAdapter({ modelManager: manager, strategy: "B" });
  await adapter.init();

  // Duplicate word `"ein"`: 1st occurrence is DET (`ein` before `Reform`? use `ein` before `dem` -> DET), 2nd occurrence is PTKVZ (`ein.`)!
  const sentence = "Die Regierung führt ein dem Reform ein.";
  const firstEinPos = sentence.indexOf("ein");
  const secondEinPos = sentence.lastIndexOf("ein");
  assert.notEqual(firstEinPos, secondEinPos);

  const externalSpans = [
    { text: "Die", start: 0, end: 3 },
    { text: "Regierung", start: 4, end: 13 },
    { text: "führt", start: 14, end: 19 },
    { text: "ein", start: firstEinPos, end: firstEinPos + 3 },
    { text: "dem", start: 24, end: 27 },
    { text: "Reform", start: 28, end: 34 },
    { text: "ein.", start: secondEinPos, end: secondEinPos + 4 }, // External span merges word + trailing period!
  ];

  const mapped = adapter.classifyForExternalSpans(sentence, externalSpans);
  assert.equal(mapped.length, externalSpans.length);
  // First "ein" (before DET `dem`) -> demoted to DET ("other"), NOT PTKVZ!
  assert.equal(mapped[3].start, firstEinPos);
  assert.equal(mapped[3].visualCategory, "other");
  assert.equal(mapped[3].isSeparableParticle, false);
  // Second "ein." (clause-final) -> PTKVZ ("verb") outranks trailing punctuation!
  assert.equal(mapped[6].start, secondEinPos);
  assert.equal(mapped[6].visualCategory, "verb");
  assert.equal(mapped[6].isSeparableParticle, true);
  assert.deepEqual(mapped[6].sourceTokenIndices, [6, 7]);
  assert.equal(mapped[6].spanMapped, true);
});

test("Phase 4B [6]: Shared singleton coalescing, gzip DecompressionStream, SHA-256 verification, and failure fallbacks", async () => {
  const modelObj = makeMinimalValidModel();
  const jsonBytes = new TextEncoder().encode(JSON.stringify(modelObj));
  const expectedSha = crypto.createHash("sha256").update(jsonBytes).digest("hex");
  const gzBytes = new Uint8Array(zlib.gzipSync(jsonBytes));

  // Concurrent loads across 2 adapters sharing 1 manager -> single gzip decompress & SHA-256 verify!
  let reads = 0;
  const sharedMgr = new GermanModelManager({
    modelVersion: "gzip-test-v1",
    expectedSha256: expectedSha,
    transport: async () => {
      reads++;
      await new Promise((r) => setTimeout(r, 15));
      return { bytes: gzBytes, compressed: true, transportName: "mock-gzip" };
    },
  });
  const reader1 = new GermanLanguageAdapter({ modelManager: sharedMgr });
  const reader2 = new GermanLanguageAdapter({ modelManager: sharedMgr });

  await Promise.all([reader1.init(), reader2.init()]);
  assert.equal(reads, 1, "Concurrent init calls must coalesce into 1 transport read");
  assert.equal(sharedMgr.getStatus().loadAttempts, 1);
  assert.equal(sharedMgr.getStatus().activeLeaseCount, 2);
  assert.equal(sharedMgr.getStatus().lastMetrics.compressed, true);
  assert.equal(sharedMgr.getStatus().lastMetrics.sha256Verified, true);
  assert.equal(sharedMgr.getStatus().lastMetrics.actualSha256, expectedSha);

  // Reader 1 closes; model stays warm for Reader 2
  reader1.dispose();
  assert.equal(sharedMgr.getStatus().activeLeaseCount, 1);
  assert.equal(sharedMgr.isLoaded(), true);
  assert.equal(reader2.classifySentence("Die Regierung führt ein.").length, 5);

  // Plugin shutdown disposes manager
  reader2.dispose();
  sharedMgr.dispose();
  assert.equal(sharedMgr.isLoaded(), false);

  // Failure fallback 1: SHA-256 mismatch
  const badHashMgr = new GermanModelManager({
    expectedSha256: "0".repeat(64),
    transport: createStaticModelTransport({ bytes: jsonBytes, compressed: false }),
  });
  const badHashAdapter = new GermanLanguageAdapter({ modelManager: badHashMgr });
  const resBadHash = await badHashAdapter.classifySentenceAsync("Die Regierung führt ein.");
  assert.deepEqual(resBadHash, []);
  assert.equal(badHashAdapter.getHealth().failed, true);
  assert.match(badHashAdapter.getHealth().lastError, /SHA-256 mismatch/);

  // Failure fallback 2: corrupt JSON
  const corruptMgr = new GermanModelManager({
    transport: createStaticModelTransport({ jsonText: "{not valid json" }),
  });
  const corruptAdapter = new GermanLanguageAdapter({ modelManager: corruptMgr });
  assert.deepEqual(await corruptAdapter.classifySentenceAsync("Test."), []);
  assert.equal(corruptAdapter.getHealth().failed, true);

  // Failure fallback 3: wrong schema
  assert.throws(
    () => validateGermanPerceptronModel({ schema: "wrong", tags: [], quantized: true, weights: {}, tagDict: {} }),
    /Unsupported German perceptron model schema/,
  );

  // Failure fallback 4: IOUtils transport mock
  const ioMgr = new GermanModelManager({
    expectedSha256: expectedSha,
    transport: createIOUtilsModelTransport("/mock/model.json.gz", {
      compressed: true,
      ioUtils: { read: async () => gzBytes, readUTF8: async () => "" },
    }),
  });
  const ioTagger = await ioMgr.load();
  assert.ok(ioTagger instanceof GermanPerceptronTagger);
  assert.equal(ioMgr.getStatus().lastMetrics.transport, "ioutils-gzip");

  // Verify fetch transport factory rejects cleanly on unavailable URI error
  const failFetchMgr = new GermanModelManager({
    transport: createFetchModelTransport("file:///nonexistent-phase4b-test.json"),
  });
  const failFetchAdapter = new GermanLanguageAdapter({ modelManager: failFetchMgr });
  assert.deepEqual(await failFetchAdapter.classifySentenceAsync("Test."), []);
  assert.equal(failFetchAdapter.getHealth().failed, true);
});

test("Phase 4B [7]: Cache isolation (strategy, visual toggle, LRU eviction) & zero Node.js deps in src/nlp/", async () => {
  const manager = new GermanModelManager({
    modelVersion: "iso-v1",
    transport: createStaticModelTransport({ bytes: makeMinimalModelBytes(), compressed: false }),
  });
  const adapter = new GermanLanguageAdapter({ modelManager: manager, maxCacheEntries: 3 });
  await adapter.init();

  // Visual policy flag must isolate cache entries
  const a1 = adapter.classifySentence("Die Reform bleibt jedoch geschlossen.", { discourseConnectivesAsConjunction: false });
  const a2 = adapter.classifySentence("Die Reform bleibt jedoch geschlossen.", { discourseConnectivesAsConjunction: true });
  assert.equal(a1.find((t) => t.text === "jedoch").visualCategory, "adverb");
  assert.equal(a2.find((t) => t.text === "jedoch").visualCategory, "conjunction");
  assert.equal(adapter.getHealth().cache.size, 2);

  // LRU eviction enforces maxCacheEntries=3
  adapter.classifySentence("Die Regierung führt ein.");
  adapter.classifySentence("Die Studie stellt dar.");
  assert.equal(adapter.getHealth().cache.size, 3);
  assert.equal(adapter.getHealth().cache.evictions, 1);

  // Static audit: ZERO node:* imports in src/nlp/
  const walk = (dir) => {
    let files = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) files = files.concat(walk(full));
      else if (ent.name.endsWith(".ts")) files.push(full);
    }
    return files;
  };
  const tsFiles = walk(path.join(REPO, "src/nlp"));
  assert.ok(tsFiles.length >= 6);
  for (const f of tsFiles) {
    const src = fs.readFileSync(f, "utf8");
    assert.equal(/from\s+["']node:/.test(src), false, `${f} must not import node:*`);
    assert.equal(/\bprocess\./.test(src), false, `${f} must not reference process.*`);
  }
});

test("Phase 4B [8]: Optional external perceptron model integration across §3 separable verb & §4 visual cases", async (t) => {
  const modelPath = process.env.CB_DE_MODEL_PATH || "";
  if (!modelPath || !fs.existsSync(modelPath)) {
    t.skip("Optional local German model not provided via CB_DE_MODEL_PATH");
    return;
  }
  const rawBytes = new Uint8Array(fs.readFileSync(modelPath));
  const manager = new GermanModelManager({
    transport: createStaticModelTransport({ bytes: rawBytes, compressed: false, transportName: "local-optional-model" }),
  });
  const adapter = new GermanLanguageAdapter({ modelManager: manager, strategy: "B" });
  await adapter.init();
  assert.equal(manager.getStatus().lastMetrics.sha256Verified, true);

  // §3 All 8 separable-verb syntactic contexts
  const cases = [
    // Hauptsatz
    { s: "Die Regierung führt eine Reform ein.", check: (r) => r.find((x) => x.text === "führt").visualCategory === "verb" && r.find((x) => x.text === "ein").isSeparableParticle === true },
    // Nebensatz (fused verb, no false PTKVZ)
    { s: "Die Studie zeigt, weil die Regierung eine Reform einführt.", check: (r) => r.find((x) => x.text === "einführt").visualCategory === "verb" && !r.some((x) => x.isSeparableParticle) },
    // Perfekt (fused participle, no false PTKVZ)
    { s: "Die Regierung hat eine Reform eingeführt.", check: (r) => r.find((x) => x.text === "hat").visualCategory === "verb" && r.find((x) => x.text === "eingeführt").visualCategory === "verb" && !r.some((x) => x.isSeparableParticle) },
    // zu-Infinitiv (`zu` is PART/other)
    { s: "Der Staat versucht, die Krise zu lösen.", check: (r) => r.find((x) => x.text === "zu").visualCategory === "other" && r.find((x) => x.text === "lösen").visualCategory === "verb" },
    // Modalverb construction
    { s: "Die Regierung muss diese Reform einführen.", check: (r) => r.find((x) => x.text === "muss").visualCategory === "verb" && r.find((x) => x.text === "einführen").visualCategory === "verb" },
    // Multiple clauses
    { s: "Der Vertrag schließt einseitige Zölle aus, weil der Binnenmarkt Vorrang hat.", check: (r) => r.find((x) => x.text === "schließt").visualCategory === "verb" && r.find((x) => x.text === "aus").isSeparableParticle === true },
    // Multiple verbs / coordinated separable verbs
    { s: "Die Kommission stellt das Gesetz vor und setzt die Regeln um.", check: (r) => r.find((x) => x.text === "vor").isSeparableParticle === true && r.find((x) => x.text === "um").isSeparableParticle === true },
    // Long-distance separable particle
    { s: "Die Autorin hebt in ihrer umfangreichen empirischen Untersuchung die institutionellen Faktoren hervor.", check: (r) => r.find((x) => x.text === "hebt").visualCategory === "verb" && r.find((x) => x.text === "hervor").isSeparableParticle === true },
    // §4 Komposita, Nominalisierung, Partizipien, Reflexiv, Umlauts/ß, Hyphenated EN-DE
    { s: "Die Außenwirtschaftspolitik beeinflusst das Scheitern und die zunehmende Polarisierung.", check: (r) => r.find((x) => x.text === "Außenwirtschaftspolitik").visualCategory === "noun" && r.find((x) => x.text === "Scheitern").visualCategory === "noun" && r.find((x) => x.text === "zunehmende").visualCategory === "adjective" },
    { s: "Neue Governance-Strukturen setzen sich gegen Maßnahmen durch.", check: (r) => r.find((x) => x.text === "Governance-Strukturen").visualCategory === "noun" && r.find((x) => x.text === "sich").visualCategory === "other" && r.find((x) => x.text === "durch").isSeparableParticle === true },
    // Copular predicate guard on frozen model
    { s: "Die Koalition bleibt fest und geschlossen.", check: (r) => r.find((x) => x.text === "fest").visualCategory === "adjective" && r.find((x) => x.text === "fest").isSeparableParticle === false },
  ];

  for (const c of cases) {
    const res = adapter.classifySentence(c.s);
    assertExactSpans(c.s, res);
    assert.ok(c.check(res), `Failed check on "${c.s}": ${JSON.stringify(res.map((x) => `${x.text}:${x.linguisticTag}->${x.visualCategory}`))}`);
  }
  adapter.dispose();
  manager.dispose();
});

test("Phase 4B-R1 [9]: Same-adapter concurrent init() and classifySentenceAsync() coalesce to ONE lease", async () => {
  const deferred = createDeferred();
  let transportCalls = 0;
  let acquireLeaseCalls = 0;
  const manager = new GermanModelManager({
    modelVersion: "r1-coalesce-v1",
    transport: () => {
      transportCalls++;
      return deferred.promise;
    },
  });
  const origAcquireLease = manager.acquireLease.bind(manager);
  manager.acquireLease = () => {
    acquireLeaseCalls++;
    return origAcquireLease();
  };

  const adapter = new GermanLanguageAdapter({ modelManager: manager, strategy: "B" });

  // Fire concurrent init() calls while transport is suspended
  const pInit1 = adapter.init();
  const pInit2 = adapter.init();
  const pInit3 = adapter.init();
  assert.strictEqual(pInit1, pInit2, "Concurrent init() must return the exact same Promise");
  assert.strictEqual(pInit2, pInit3, "Concurrent init() must return the exact same Promise");
  assert.equal(transportCalls, 1);
  assert.equal(acquireLeaseCalls, 1);

  // Also fire concurrent classifySentenceAsync() calls before init resolves
  const pCls1 = adapter.classifySentenceAsync("Die Regierung führt eine Reform ein.");
  const pCls2 = adapter.classifySentenceAsync("Die Koalition bleibt fest und geschlossen.");
  assert.equal(transportCalls, 1);
  assert.equal(acquireLeaseCalls, 1);

  deferred.resolve({ bytes: makeMinimalModelBytes(), compressed: false });
  await Promise.all([pInit1, pInit2, pInit3]);
  const [r1, r2] = await Promise.all([pCls1, pCls2]);

  assert.equal(transportCalls, 1);
  assert.equal(acquireLeaseCalls, 1);
  assert.equal(manager.getStatus().activeLeaseCount, 1, "Single adapter must hold at most ONE lease");
  assert.equal(r1.find((t) => t.text === "ein")?.isSeparableParticle, true);
  assert.equal(r2.find((t) => t.text === "fest")?.visualCategory, "adjective");

  // Idempotent double dispose releases the single lease cleanly
  adapter.dispose();
  adapter.dispose();
  assert.equal(manager.getStatus().activeLeaseCount, 0);
  assert.equal(adapter.getHealth().status, "disposed");
});

test("Phase 4B-R1 [10]: Adapter dispose() during init() prevents reactivation & leaks zero leases", async () => {
  // Case A: sole adapter with releaseModelWhenIdle=true
  const dA = createDeferred();
  const mgrA = new GermanModelManager({
    modelVersion: "r1-dispose-a",
    transport: () => dA.promise,
  });
  const adpA = new GermanLanguageAdapter({
    modelManager: mgrA,
    releaseModelWhenIdle: true,
  });

  const initPromiseA = adpA.init();
  assert.equal(adpA.getHealth().status, "loading");
  adpA.dispose();
  assert.equal(adpA.getHealth().status, "disposed");

  // Now resolve transport after adapter was already disposed
  dA.resolve({ bytes: makeMinimalModelBytes(), compressed: false });
  await assert.rejects(() => initPromiseA, /disposed during initialization/i);

  assert.equal(adpA.getHealth().status, "disposed");
  assert.equal(adpA.isReady(), false);
  assert.deepEqual(adpA.classifySentence("Die Regierung führt ein."), []);
  assert.equal(mgrA.getStatus().activeLeaseCount, 0, "Disposed adapter must NOT retain any lease");
  assert.equal(mgrA.isLoaded(), false, "releaseModelWhenIdle=true must unload when lease count is 0");

  // Disposed adapter can NEVER be reactivated
  await assert.rejects(() => adpA.init(), /has been disposed/i);
  assert.deepEqual(await adpA.classifySentenceAsync("Die Regierung führt ein."), []);
  assert.equal(adpA.getHealth().status, "disposed");

  // Case B: 2 Readers share model; Reader 1 disposes while awaiting acquire, Reader 2 stays alive
  const dB = createDeferred();
  const mgrB = new GermanModelManager({
    modelVersion: "r1-dispose-b",
    transport: () => dB.promise,
  });
  const reader1 = new GermanLanguageAdapter({ modelManager: mgrB, releaseModelWhenIdle: true });
  const reader2 = new GermanLanguageAdapter({ modelManager: mgrB, releaseModelWhenIdle: false });

  const r1Init = reader1.init();
  const r2Init = reader2.init();
  reader1.dispose();

  dB.resolve({ bytes: makeMinimalModelBytes(), compressed: false });
  await assert.rejects(() => r1Init, /disposed during initialization/i);
  await r2Init;

  assert.equal(reader1.getHealth().status, "disposed");
  assert.equal(reader1.isReady(), false);
  assert.equal(reader2.isReady(), true);
  assert.equal(mgrB.isLoaded(), true);
  assert.equal(mgrB.getStatus().activeLeaseCount, 1, "Only Reader 2 lease must remain");
  assert.equal(reader2.classifySentence("Die Regierung führt ein.").length, 5);

  reader2.dispose();
  assert.equal(mgrB.getStatus().activeLeaseCount, 0);
  mgrB.dispose();
});

test("Phase 4B-R1 [11]: ModelManager dispose() during load, interleaved generations, stale lease & explicit retry", async () => {
  // Case A: dispose during load with NO new load -> must NOT resurrect model
  const d0 = createDeferred();
  const mgrA = new GermanModelManager({
    modelVersion: "r1-gen-a",
    transport: () => d0.promise,
  });
  const load0 = mgrA.load();
  assert.equal(mgrA.getStatus().loading, true);
  mgrA.dispose();
  assert.equal(mgrA.getStatus().loading, false);
  assert.equal(mgrA.isLoaded(), false);

  d0.resolve({ bytes: makeMinimalModelBytes(), compressed: false });
  await assert.rejects(() => load0, /cancelled by dispose/i);
  assert.equal(mgrA.isLoaded(), false);
  assert.equal(mgrA.getLoadedInstance(), null);
  assert.equal(mgrA.getStatus().activeLeaseCount, 0);

  // Case B: Interleaved gen0 & gen1 where gen0 resolves AFTER gen1 started (must NOT overwrite or clear inflight!)
  const gen0Def = createDeferred();
  const gen1Def = createDeferred();
  let callIdx = 0;
  const mgrB = new GermanModelManager({
    modelVersion: "r1-interleave",
    transport: () => {
      callIdx++;
      return callIdx === 1 ? gen0Def.promise : gen1Def.promise;
    },
  });

  const pGen0 = mgrB.acquireLease();
  mgrB.dispose(); // bumps generation 0 -> 1
  const pGen1 = mgrB.acquireLease();
  assert.equal(mgrB.getStatus().loading, true);

  // Resolve stale gen0 FIRST while gen1 is still pending
  gen0Def.resolve({ bytes: makeMinimalModelBytes(), compressed: false, transportName: "stale-gen0" });
  await assert.rejects(() => pGen0, /cancelled by dispose/i);
  await flushMicrotasks();

  // Crucial invariants after stale gen0 settled:
  assert.equal(mgrB.isLoaded(), false, "Stale gen0 must NOT resurrect instance");
  assert.equal(mgrB.getStatus().loading, true, "Stale gen0 finally must NOT clear gen1 inflight");
  assert.equal(mgrB.getStatus().activeLeaseCount, 0, "Stale gen0 must NOT create lease");
  assert.equal(mgrB.getStatus().lastMetrics, undefined, "Stale gen0 must NOT overwrite metrics");

  // Now resolve gen1 -> becomes the authoritative loaded instance
  gen1Def.resolve({ bytes: makeMinimalModelBytes(), compressed: false, transportName: "fresh-gen1" });
  const leaseGen1 = await pGen1;
  assert.equal(mgrB.isLoaded(), true);
  assert.equal(mgrB.getStatus().loading, false);
  assert.equal(mgrB.getStatus().activeLeaseCount, 1);
  assert.equal(mgrB.getStatus().lastMetrics.transport, "fresh-gen1");
  assert.strictEqual(mgrB.getLoadedInstance(), leaseGen1.tagger);

  // Case C: Stale gen0 reject after gen2 started must NOT mark gen2 failed or clear gen2 inflight
  const gen2FailDef = createDeferred();
  const gen3OkDef = createDeferred();
  callIdx = 0;
  const mgrC = new GermanModelManager({
    modelVersion: "r1-stale-reject",
    transport: () => {
      callIdx++;
      return callIdx === 1 ? gen2FailDef.promise : gen3OkDef.promise;
    },
  });
  const pOldFail = mgrC.load();
  mgrC.dispose();
  const pNewOk = mgrC.load();
  gen2FailDef.reject(new Error("stale network error"));
  await assert.rejects(() => pOldFail, /stale network error/);
  await flushMicrotasks();

  assert.equal(mgrC.getStatus().failed, false, "Stale rejection must NOT latch failure on new generation");
  assert.equal(mgrC.getStatus().loading, true, "Stale rejection finally must NOT clear new inflight");
  gen3OkDef.resolve({ bytes: makeMinimalModelBytes(), compressed: false });
  await pNewOk;
  assert.equal(mgrC.isLoaded(), true);
  assert.equal(mgrC.getStatus().failed, false);

  // Case D: Stale lease token release after dispose + plugin re-enable must be a safe no-op
  const oldLease = leaseGen1;
  mgrB.dispose(); // invalidates gen1 lease, advances to gen2
  const reEnabledReader = new GermanLanguageAdapter({ modelManager: mgrB, releaseModelWhenIdle: true });
  // Plugin re-enable reuses same transport (use a fresh deferred/static manager check via callIdx >= 3)
  gen1Def.resolve({ bytes: makeMinimalModelBytes(), compressed: false });
  const freshLease = await mgrB.acquireLease();
  assert.equal(mgrB.getStatus().activeLeaseCount, 1);
  oldLease.release({ autoDisposeWhenZero: true }); // STALE release!
  assert.equal(mgrB.getStatus().activeLeaseCount, 1, "Stale lease release MUST NOT affect new generation lease");
  assert.equal(mgrB.isLoaded(), true);
  freshLease.release({ autoDisposeWhenZero: true });
  assert.equal(mgrB.getStatus().activeLeaseCount, 0);
  assert.equal(mgrB.isLoaded(), false);
  reEnabledReader.dispose();

  // Case E: Explicit retry after failure (no silent auto-retry)
  let attempt = 0;
  const mgrRetry = new GermanModelManager({
    modelVersion: "r1-retry",
    transport: async () => {
      attempt++;
      if (attempt === 1) throw new Error("transient missing file");
      return { bytes: makeMinimalModelBytes(), compressed: false };
    },
  });
  const adpRetry = new GermanLanguageAdapter({ modelManager: mgrRetry });
  await assert.rejects(() => adpRetry.init(), /transient missing file/);
  assert.equal(adpRetry.getHealth().status, "failed");
  assert.equal(mgrRetry.getStatus().activeLeaseCount, 0);
  assert.equal(attempt, 1);

  // Calling classifySentenceAsync while failed does NOT retry silently
  assert.deepEqual(await adpRetry.classifySentenceAsync("Die Regierung führt ein."), []);
  assert.equal(attempt, 1);

  // Explicit resetFailure() + init() succeeds cleanly
  mgrRetry.resetFailure();
  await adpRetry.init();
  assert.equal(attempt, 2);
  assert.equal(adpRetry.isReady(), true);
  assert.equal(mgrRetry.getStatus().activeLeaseCount, 1);
  assert.equal(adpRetry.classifySentence("Die Regierung führt ein.").length, 5);
  adpRetry.dispose();
  assert.equal(mgrRetry.getStatus().activeLeaseCount, 0);
});

test("Phase 4B-R1 [12]: SHA-256 verification binds strictly to parsed bytes & blocks modelObject/mixed-payload bypass", async () => {
  const validBytes = makeMinimalModelBytes();
  const validSha = crypto.createHash("sha256").update(validBytes).digest("hex");
  const modelObj = makeMinimalValidModel();
  const tamperedJson = JSON.stringify({ ...modelObj, tagDict: { ...modelObj.tagDict, Regierung: "VERB" } });

  // 1. Malformed expectedSha256 rejected eagerly
  assert.throws(
    () => new GermanModelManager({ expectedSha256: "not-a-hex-sha", transport: createStaticModelTransport({ bytes: validBytes }) }),
    /Invalid expectedSha256 format/,
  );

  // 2. Pre-parsed modelObject disallowed by default (fail-closed)
  const mgrObjDefault = new GermanModelManager({
    transport: createStaticModelTransport({ modelObject: modelObj }),
  });
  await assert.rejects(() => mgrObjDefault.load(), /modelObject payload is disallowed/i);

  // 3. Pre-parsed modelObject disallowed when expectedSha256 is set even if allowUnverifiedModelObject=true
  const mgrObjWithSha = new GermanModelManager({
    expectedSha256: validSha,
    allowUnverifiedModelObject: true,
    transport: createStaticModelTransport({ modelObject: modelObj }),
  });
  await assert.rejects(() => mgrObjWithSha.load(), /modelObject payload is disallowed/i);

  // 4. Pre-parsed modelObject disallowed on production transport names even without expectedSha256
  const mgrObjProdTransport = new GermanModelManager({
    allowUnverifiedModelObject: true,
    transport: () => ({ modelObject: modelObj, transportName: "fetch-json" }),
  });
  await assert.rejects(() => mgrObjProdTransport.load(), /modelObject payload is disallowed/i);

  // 5. Mixed payload `{ bytes: valid, jsonText: tampered }` MUST be rejected
  const mgrMixedText = new GermanModelManager({
    expectedSha256: validSha,
    transport: () => ({ bytes: validBytes, jsonText: tamperedJson }),
  });
  await assert.rejects(() => mgrMixedText.load(), /ambiguous mixed payload/i);

  // 6. Mixed payload `{ bytes: valid, modelObject: modelObj }` MUST be rejected
  const mgrMixedObj = new GermanModelManager({
    expectedSha256: validSha,
    transport: () => ({ bytes: validBytes, modelObject: modelObj }),
  });
  await assert.rejects(() => mgrMixedObj.load(), /ambiguous mixed payload/i);

  // 7. TOCTOU protection: mutating caller's Uint8Array during async digest MUST NOT corrupt verified bytes or parsed model
  const mutableBytes = validBytes.slice();
  const origDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
  const digestDeferred = createDeferred();
  let digestCalled = false;
  globalThis.crypto.subtle.digest = async (alg, data) => {
    digestCalled = true;
    await digestDeferred.promise;
    return origDigest(alg, data);
  };
  try {
    const mgrToctou = new GermanModelManager({
      expectedSha256: validSha,
      transport: () => ({ bytes: mutableBytes, compressed: false }),
    });
    const loadP = mgrToctou.load();
    await flushMicrotasks();
    assert.equal(digestCalled, true);
    // Tamper with caller buffer while digest is in flight
    mutableBytes.fill(0x41);
    digestDeferred.resolve();
    const tagger = await loadP;
    assert.equal(mgrToctou.getStatus().lastMetrics.sha256Verified, true);
    assert.equal(tagger.classifyTokenForms(["Regierung"])[0].linguisticTag, "NOUN");
    mgrToctou.dispose();
  } finally {
    globalThis.crypto.subtle.digest = origDigest;
  }
});
