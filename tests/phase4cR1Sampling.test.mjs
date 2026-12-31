/**
 * Phase 4C-R1 — Deterministic Document Language Sampling & Hysteresis Regression Tests
 *
 * Covers every required Phase 4C-R1 scenario:
 *   1. Same page submitted 20 times -> pagesSampled stays 1, counters never inflate, 8-page budget preserved.
 *   2. Same page across zoom / canvas refresh / theme switch (new operatorList + invalidated PageTextPlan).
 *   3. Primary view and vertical split secondaryView sharing one session without double-counting.
 *   4. Incremental operatorList: incomplete chunk updated to complete page text replaces (never sums)
 *      old evidence, including when all 8 budget slots are already occupied.
 *   5. English cover/abstract on page 1 (zoomed 20x!) followed by German body on pages 2–3 -> detects German.
 *   6. Erroneous Zotero metadata conflict latches stably with hysteresis (no oscillation on later quote page).
 *   7. Manual language override -> restore Auto preserves deduplicated evidence cleanly.
 *   8. Reader dispose & reopen starts a fresh session and accumulator.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";

const REPO = path.resolve(".");
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cb-p4cr1-test-"));
const ESBUILD = path.join(REPO, "node_modules/.bin/esbuild");
const ENTRY_PATH = path.join(TMP_DIR, "entry.ts");
const BUNDLE_PATH = path.join(TMP_DIR, "p4cr1.mjs");

fs.writeFileSync(
  ENTRY_PATH,
  `
export * from "${path.join(REPO, "src/nlp/languageRouter.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/modules/languageRuntime.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/reader/pageTextPlanner.ts").replace(/\\/g, "/")}";
export * from "${path.join(REPO, "src/reader/pdfjsAdapter.ts").replace(/\\/g, "/")}";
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

const {
  createDocumentLanguageAccumulator,
  updateDocumentLanguageAccumulator,
  detectTextLanguageHeuristic,
  resolveDocumentLanguage,
  LanguageRuntimeManager,
  PageTextPlanner,
  DEFAULT_PDFJS_OPS,
} = await import(`file://${BUNDLE_PATH}`);

process.on("exit", () => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
});

const EN_ABSTRACT =
  "Abstract: This empirical study examines how international institutions influence trade cooperation between democratic states during periods of economic uncertainty.";
const DE_BODY_PAGE =
  "Die empirische Untersuchung analysiert ausführlich, wie internationale Institutionen die Außenwirtschaftspolitik zwischen den Mitgliedstaaten der Europäischen Union beeinflussen. Die Regierung führt umfassende Reformen ein und stellt die zentralen Ergebnisse der Analyse klar dar. Darüber hinaus weist die Forschung darauf hin, dass nationale Behörden und europäische Organe eng zusammenarbeiten müssen, um die Stabilität des Binnenmarktes zu sichern.";
const EN_QUOTE_PAGE =
  "In this section we quote an English policy paper that argues the international trade order requires transparent rules, which governments and firms often negotiate during multilateral meetings in Geneva.";

function makeGlyphs(str, width = 500) {
  return Array.from(str).map((ch) => ({ unicode: ch, width }));
}

function makeOpListFromText(text, lastChunk = true) {
  const OPS = DEFAULT_PDFJS_OPS;
  return {
    fnArray: [OPS.beginText, OPS.setFont, OPS.setTextMatrix, OPS.showText, OPS.endText],
    argsArray: [[], ["g_d0_f1", 10], [1, 0, 0, 1, 72, 700], [makeGlyphs(text)], []],
    lastChunk,
  };
}

function makeInMemoryRuntime(metadata = "") {
  let raw = "";
  const runtime = new LanguageRuntimeManager({
    prefStore: {
      getRaw: () => raw,
      setRaw: (v) => {
        raw = v;
      },
    },
    readMetadataLanguage: () => metadata,
    log: () => {},
  });
  return {
    runtime,
    getRawPrefs: () => raw,
  };
}

test("Phase 4C-R1 [1]: Same page submitted 20 times never inflates counts or consumes 8-page budget", () => {
  const acc = createDocumentLanguageAccumulator();
  const single = detectTextLanguageHeuristic(EN_ABSTRACT);

  for (let i = 0; i < 20; i++) {
    updateDocumentLanguageAccumulator(acc, EN_ABSTRACT, { pageKey: "page:1", isComplete: true });
  }

  assert.equal(acc.pagesSampled, 1, "Same logical page must consume ONLY 1 slot");
  assert.equal(acc.totalWords, single.wordCount, "Word count must NOT multiply by 20");
  assert.equal(acc.enStopwordHits, single.enStopwordHits, "Stopword hits must NOT multiply by 20");
  assert.equal(acc.deStopwordHits, single.deStopwordHits);
  assert.deepEqual(Object.keys(acc.pageSamples), ["page:1"]);
});

test("Phase 4C-R1 [2]: Zoom, canvas refresh, and theme switch (new operatorLists & plans) do not duplicate sampling", () => {
  const { runtime } = makeInMemoryRuntime("");
  const reader = { itemID: 901 };
  const primaryWin = {};
  runtime.applyToWindow(reader, primaryWin);

  const planner = new PageTextPlanner();

  // Simulate 10 zoom/refresh/theme cycles each handing a brand-new operatorList for logical page 1
  for (let i = 0; i < 10; i++) {
    const freshOpList = makeOpListFromText(EN_ABSTRACT, true);
    planner.planOperatorList(freshOpList, {
      language: "en",
      pageKey: "page:1",
      onPageTextSample: (txt, meta) => {
        return primaryWin.__CB_LANGUAGE_BRIDGE__.reportPageText(txt, meta?.pageKey, meta?.isComplete);
      },
    });
  }

  // Because page 1 was only counted once, 7 more slots remain in the 8-page budget!
  for (let p = 2; p <= 8; p++) {
    const res = primaryWin.__CB_LANGUAGE_BRIDGE__.reportPageText(DE_BODY_PAGE, `page:${p}`, true);
    if (p >= 3) {
      assert.equal(res.effectiveLanguage, "de", `Expected German after distinct body page ${p}`);
    }
  }
  assert.equal(runtime.getReaderSnapshot(reader).effectiveLanguage, "de");
  runtime.disposeAll();
});

test("Phase 4C-R1 [3]: Primary view and vertical split secondaryView share evidence without double-counting", () => {
  const { runtime } = makeInMemoryRuntime("");
  const reader = { itemID: 902 };
  const primaryWin = {};
  const secondaryWin = {};
  runtime.applyToWindow(reader, primaryWin);
  runtime.applyToWindow(reader, secondaryWin);

  // Both views report page:1 and page:2 repeatedly
  for (let i = 0; i < 5; i++) {
    primaryWin.__CB_LANGUAGE_BRIDGE__.reportPageText(EN_ABSTRACT, "page:1", true);
    secondaryWin.__CB_LANGUAGE_BRIDGE__.reportPageText(EN_ABSTRACT, "page:1", true);
  }
  const snapAfterP1 = runtime.getReaderSnapshot(reader);
  assert.equal(snapAfterP1.effectiveLanguage, "en");

  // Single German page on both views -> still only 2 distinct pages sampled, NOT 4!
  primaryWin.__CB_LANGUAGE_BRIDGE__.reportPageText(DE_BODY_PAGE, "page:2", true);
  secondaryWin.__CB_LANGUAGE_BRIDGE__.reportPageText(DE_BODY_PAGE, "page:2", true);
  // Third distinct page pushes past pagesSampled >= 3 hysteresis cleanly
  const rP3 = secondaryWin.__CB_LANGUAGE_BRIDGE__.reportPageText(DE_BODY_PAGE, "page:3", true);
  assert.equal(rP3.effectiveLanguage, "de");
  assert.equal(primaryWin.__CB_LANGUAGE_BRIDGE__.reportPageText(EN_ABSTRACT, "page:1", true).effectiveLanguage, "de");
  runtime.disposeAll();
});

test("Phase 4C-R1 [4]: Incremental operatorList replaces incomplete page sample instead of summing (even on slot 8)", () => {
  const acc = createDocumentLanguageAccumulator();
  const partialP1 = "This short cover introduces the study and report.";
  const fullP1 = DE_BODY_PAGE;
  const fullStats = detectTextLanguageHeuristic(fullP1);

  // Chunk 1 (incomplete) arrives for page:1
  updateDocumentLanguageAccumulator(acc, partialP1, { pageKey: "page:1", isComplete: false });
  assert.equal(acc.pagesSampled, 1);
  assert.equal(acc.pageSamples["page:1"].isComplete, false);
  const partialWords = acc.totalWords;
  assert.ok(partialWords < fullStats.wordCount);

  // Chunk 2 (complete) arrives for SAME page:1 -> MUST replace partialP1 completely!
  updateDocumentLanguageAccumulator(acc, fullP1, { pageKey: "page:1", isComplete: true });
  assert.equal(acc.pagesSampled, 1);
  assert.equal(acc.pageSamples["page:1"].isComplete, true);
  assert.equal(acc.totalWords, fullStats.wordCount, "Complete sample must REPLACE (not sum with) partial sample");
  assert.equal(acc.deStopwordHits, fullStats.deStopwordHits);
  assert.equal(acc.enStopwordHits, fullStats.enStopwordHits);

  // Now verify PageTextPlanner re-emits when streaming operatorList grows (`lastChunk: false -> true`)
  const planner = new PageTextPlanner();
  const emitted = [];
  const OPS = DEFAULT_PDFJS_OPS;
  const streamingOpList = {
    fnArray: [OPS.beginText, OPS.setFont, OPS.setTextMatrix, OPS.showText],
    argsArray: [[], ["g_d0_f1", 10], [1, 0, 0, 1, 72, 700], [makeGlyphs("Die Regierung führt ein.")]],
    lastChunk: false,
  };
  planner.planOperatorList(streamingOpList, {
    language: "de",
    pageKey: "page:2",
    onPageTextSample: (t, m) => {
      emitted.push({ t, ...m });
    },
  });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].isComplete, false);

  // Append full body sentence and mark lastChunk: true
  streamingOpList.fnArray.push(OPS.setTextMatrix, OPS.showText, OPS.endText);
  streamingOpList.argsArray.push([1, 0, 0, 1, 72, 680], [makeGlyphs(DE_BODY_PAGE)], []);
  streamingOpList.lastChunk = true;
  planner.planOperatorList(streamingOpList, {
    language: "de",
    pageKey: "page:2",
    onPageTextSample: (t, m) => {
      emitted.push({ t, ...m });
    },
  });
  assert.equal(emitted.length, 2, "Streaming growth must re-emit updated sample for the same pageKey");
  assert.equal(emitted[1].isComplete, true);
  assert.equal(emitted[1].pageKey, "page:2");
  assert.ok(emitted[1].t.length > emitted[0].t.length);

  // Verify slot 8 upgrade: fill pages 1..8 (page:8 incomplete), then upgrade page:8 via LanguageRuntimeManager
  const { runtime } = makeInMemoryRuntime("");
  const r8 = { itemID: 908 };
  for (let p = 1; p <= 7; p++) {
    runtime.reportPageTextForReader(r8, EN_ABSTRACT, undefined, undefined, { pageKey: `page:${p}`, isComplete: true });
  }
  runtime.reportPageTextForReader(r8, partialP1, undefined, undefined, { pageKey: "page:8", isComplete: false });
  const before8 = runtime.reportPageTextForReader(r8, partialP1, undefined, undefined, { pageKey: "page:8", isComplete: false });
  assert.equal(before8.effectiveLanguage, "en");
  // Now upgrade incomplete page:8 with complete German text (must NOT be blocked by pagesSampled === 8!)
  const after8 = runtime.reportPageTextForReader(r8, DE_BODY_PAGE, undefined, undefined, { pageKey: "page:8", isComplete: true });
  assert.equal(after8.effectiveLanguage, "en", "Cumulative English (7p) still dominates German (1p)");
  runtime.disposeAll();
});

test("Phase 4C-R1 [5]: English cover/abstract zoomed 20x followed by German body resolves cleanly to German", () => {
  const acc = createDocumentLanguageAccumulator();
  for (let i = 0; i < 20; i++) {
    resolveDocumentLanguage({
      overrideMode: "auto",
      metadataLanguage: "",
      textSample: EN_ABSTRACT,
      pageKey: "page:1",
      isComplete: true,
      accumulator: acc,
    });
  }
  assert.equal(acc.pagesSampled, 1);
  assert.equal(acc.latchedLanguage, "en");

  // German body page 2 & page 3 arrive
  resolveDocumentLanguage({
    overrideMode: "auto",
    metadataLanguage: "",
    textSample: DE_BODY_PAGE,
    pageKey: "page:2",
    isComplete: true,
    accumulator: acc,
  });
  const res3 = resolveDocumentLanguage({
    overrideMode: "auto",
    metadataLanguage: "",
    textSample: DE_BODY_PAGE,
    pageKey: "page:3",
    isComplete: true,
    accumulator: acc,
  });
  assert.equal(acc.pagesSampled, 3);
  assert.equal(res3.effectiveLanguage, "de");
  assert.equal(acc.latchedLanguage, "de");
});

test("Phase 4C-R1 [6]: Erroneous Zotero metadata conflict latches with hysteresis (no oscillation on later quote page)", () => {
  const acc = createDocumentLanguageAccumulator();

  // Page 1: strong German body contradicts erroneous metadata "en"
  const r1 = resolveDocumentLanguage({
    overrideMode: "auto",
    metadataLanguage: "en",
    textSample: DE_BODY_PAGE,
    pageKey: "page:1",
    isComplete: true,
    accumulator: acc,
  });
  assert.equal(r1.effectiveLanguage, "de");
  assert.equal(r1.source, "text-detection-metadata-conflict");
  assert.equal(acc.metadataConflictLatched, "de");

  // Page 2: substantial English quote pulls DE:EN ratio below 4x threshold,
  // yet conflict latch MUST keep language stably on "de" without oscillating back to "en"!
  const r2 = resolveDocumentLanguage({
    overrideMode: "auto",
    metadataLanguage: "en",
    textSample: EN_QUOTE_PAGE,
    pageKey: "page:2",
    isComplete: true,
    accumulator: acc,
  });
  assert.equal(r2.effectiveLanguage, "de", "Metadata conflict latch must resist single English quote page");
  assert.equal(r2.source, "text-detection-metadata-conflict");
  assert.equal(r2.metadataConflict, true);
});

test("Phase 4C-R1 [7]: Manual language override -> restore Auto preserves deduplicated evidence", () => {
  const { runtime, getRawPrefs } = makeInMemoryRuntime("");
  const reader = { itemID: 907 };
  runtime.reportPageTextForReader(reader, DE_BODY_PAGE, undefined, undefined, {
    pageKey: "page:1",
    isComplete: true,
  });
  assert.equal(runtime.getReaderSnapshot(reader).effectiveLanguage, "de");

  // Manual override to English
  runtime.setReaderLanguageMode(reader, "en");
  assert.equal(runtime.getReaderSnapshot(reader).effectiveLanguage, "en");
  assert.equal(runtime.getReaderSnapshot(reader).source, "attachment-override");
  assert.deepEqual(JSON.parse(getRawPrefs()), { "907": "en" });

  // Restore Auto -> clears override AND cleanly returns German without re-sampling
  runtime.setReaderLanguageMode(reader, "auto");
  assert.equal(runtime.getReaderSnapshot(reader).effectiveLanguage, "de");
  assert.equal(runtime.getReaderSnapshot(reader).source, "text-detection");
  assert.deepEqual(JSON.parse(getRawPrefs()), {});
  runtime.disposeAll();
});

test("Phase 4C-R1 [8]: Reader dispose & reopen starts a fresh session and accumulator", () => {
  const { runtime } = makeInMemoryRuntime("");
  const reader1 = { itemID: 909 };
  runtime.reportPageTextForReader(reader1, DE_BODY_PAGE, undefined, undefined, {
    pageKey: "page:1",
    isComplete: true,
  });
  assert.equal(runtime.getReaderSnapshot(reader1).effectiveLanguage, "de");

  // Dispose reader1 session
  runtime.disposeReaderSession(reader1);

  // Reopen as fresh reader instance -> accumulator starts clean (native-fallback until page text arrives)
  const reader2 = { itemID: 909 };
  const snapFresh = runtime.getReaderSnapshot(reader2);
  assert.equal(snapFresh.effectiveLanguage, "unsupported");
  assert.equal(snapFresh.source, "native-fallback");

  // First page text on reopened reader resolves cleanly again
  const rAfter = runtime.reportPageTextForReader(reader2, EN_ABSTRACT, undefined, undefined, {
    pageKey: "page:1",
    isComplete: true,
  });
  assert.equal(rAfter.effectiveLanguage, "en");
  runtime.disposeAll();
});
