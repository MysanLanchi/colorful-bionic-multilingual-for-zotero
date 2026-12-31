/**
 * Phase 2C.1 — Production B1 + Context-Aware NLP Integration Tests
 * Runs directly against the compiled production bundle
 * `build/addon/chrome/content/scripts/reader/pdf.js`.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";

const bundlePath = path.resolve(
  "build/addon/chrome/content/scripts/reader/pdf.js",
);

let cachedTestHooksCode = null;
function getTestHooksPdfCode() {
  if (cachedTestHooksCode !== null) return cachedTestHooksCode;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-p5b-b1-"));
  const outPath = path.join(tmpDir, "pdf.test.js");
  try {
    execFileSync(
      path.resolve("node_modules/.bin/esbuild"),
      [
        path.resolve("src/reader/pdf.ts"),
        "--bundle",
        "--target=firefox140",
        '--define:__env__="test"',
        "--define:__CB_ENABLE_TEST_HOOKS__=true",
        `--outfile=${outPath}`,
      ],
      { stdio: "pipe" },
    );
    cachedTestHooksCode = fs.readFileSync(outPath, "utf8");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return cachedTestHooksCode;
}

const OPS = {
  setFont: 37,
  moveText: 40,
  setLeadingMoveText: 41,
  setTextMatrix: 42,
  nextLine: 43,
  showText: 44,
};

const g = (unicode) => ({ unicode });
const s2g = (s) => Array.from(s).map((c) => g(c));

function createProductionHarness(options = {}) {
  const drawnSegments = [];
  let refreshCount = 0;

  class FakeCanvasGraphics {
    constructor() {
      const _stateStack = [];
      this.ctx = {
        font: "normal 400 11px sans-serif",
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
    executeOperatorList(operatorList) {
      const { fnArray, argsArray } = operatorList;
      for (let i = 0; i < fnArray.length; i++) {
        if (fnArray[i] === OPS.showText) {
          this[OPS.showText](i, argsArray[i][0]);
        }
      }
      return fnArray.length;
    }
  }

  // Define PDF.js 5.7 native showText(opIdx, glyphs) signature on prototype
  FakeCanvasGraphics.prototype[OPS.showText] = function showText(opIdx, glyphs) {
    drawnSegments.push({
      opIdx,
      text: glyphs.map((x) => (typeof x === "number" ? "" : x.unicode)).join(""),
      raw: glyphs,
      fillStyle: this.ctx.fillStyle,
      font: this.ctx.font,
    });
  };

  if (options.foreignExecuteOpList) {
    FakeCanvasGraphics.prototype.executeOperatorList = function foreignWrapper(opList) {
      return FakeCanvasGraphics.prototype[OPS.showText] ? opList.fnArray.length : 0;
    };
  }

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
    __BIONIC_READER_ENABLED: true,
    __BIONIC_HIGHLIGHT_VERBS: true,
    __BIONIC_HIGHLIGHT_NOUNS: true,
    __BIONIC_HIGHLIGHT_CONJUNCTIONS: true,
    __BIONIC_HIGHLIGHT_PUNCTUATION: true,
    __BIONIC_VERB_HIGHLIGHT_COLOR: "#FF5252",
    __BIONIC_NOUN_HIGHLIGHT_COLOR: "#5252FF",
    __BIONIC_CONJUNCTION_HIGHLIGHT_COLOR: "#FFA500",
    __BIONIC_PUNCTUATION_HIGHLIGHT_COLOR: "#FF00FF",
    pdfjsLib: { OPS },
    PDFViewerApplication: {
      eventBus: { on() {}, off() {} },
      pdfViewer: {
        currentPageNumber: 1,
        _pages: [{ id: 1, pdfPage: { _intentStates: intentStates } }],
        _getVisiblePages: () => ({ views: [{ id: 1, view: { id: 1, pdfPage: { _intentStates: intentStates } } }] }),
        cleanup() {},
        refresh() {
          refreshCount++;
        },
      },
    },
    document: {
      getElementById: () => null,
      createElement: () => ({ style: {}, appendChild() {}, remove() {} }),
      head: { appendChild() {} },
      body: { appendChild() {} },
    },
    navigator: { language: "en-US" },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const code = options.useTestHooksBundle
    ? getTestHooksPdfCode()
    : fs.readFileSync(bundlePath, "utf8");
  vm.runInNewContext(code, sandbox, { filename: "reader/pdf.js" });

  return {
    sandbox,
    gfx,
    FakeCanvasGraphics,
    drawnSegments,
    getRefreshCount: () => refreshCount,
  };
}

test("Production B1: context disambiguation (study N vs V, wage contract N, multi-word in contrast to, no standalone 'a' conjunction, exact glyph order)", async () => {
  const { sandbox, gfx, drawnSegments } = createProductionHarness();
  await new Promise((r) => setTimeout(r, 80));

  const ctrl = sandbox.__CB_READER_CONTROLLER__;
  assert.equal(ctrl.getDiagnostics().status, "patched");
  assert.equal(ctrl.getDiagnostics().b1Status, "active");

  const op2Glyphs = [
    ...s2g("The "),
    g("s"), -25, g("t"), g("u"), g("d"), g("y"),
    -180,
    ...s2g("shows a wage contract stabilizes in contrast to N = 1,240."),
  ];
  const op4Glyphs = s2g("Scholars study how states record treaties.");

  const opList = {
    fnArray: [
      OPS.setFont, OPS.setTextMatrix, OPS.showText,
      OPS.setTextMatrix, OPS.showText,
    ],
    argsArray: [
      ["f1", 11],
      [1, 0, 0, 1, 72, 720], [op2Glyphs],
      [1, 0, 0, 1, 340, 720], [op4Glyphs],
    ],
    lastChunk: true,
  };

  gfx.executeOperatorList(opList);

  const d1 = ctrl.getDiagnostics();
  assert.equal(d1.b1ColdScans, 1);
  assert.equal(d1.b1WarmHits, 0);
  assert.equal(d1.b1FallbackCount, 0);
  assert.equal(d1.b1OpHits, 2);

  // Exact glyph + TJ kerning preservation on op 2!
  const op2Out = drawnSegments.filter((s) => s.opIdx === 2).flatMap((s) => s.raw);
  assert.deepEqual(op2Out, op2Glyphs);

  // Verify context-dependent colors on the SAME word "study":
  // Op 2: "The study shows..." -> noun (#5252FF)
  const studyNounSeg = drawnSegments.find((s) => s.opIdx === 2 && s.text.startsWith("stu"));
  assert.equal(studyNounSeg?.fillStyle, "#5252FF");
  // Op 4: "Scholars study how..." -> verb (#FF5252)
  const studyVerbSeg = drawnSegments.find((s) => s.opIdx === 4 && s.text.startsWith("stu"));
  assert.equal(studyVerbSeg?.fillStyle, "#FF5252");

  // "wage contract stabilizes" -> contract is noun (#5252FF)
  const contractSeg = drawnSegments.find((s) => s.opIdx === 2 && s.text.startsWith("cont"));
  assert.equal(contractSeg?.fillStyle, "#5252FF");

  // Multi-word "in contrast to" -> ALL 3 words amber (#FFA500)
  const contrastSeg = drawnSegments.find((s) => s.opIdx === 2 && s.text.startsWith("cont") && s.fillStyle === "#FFA500");
  assert.ok(contrastSeg, "Expected 'contrast' in 'in contrast to' to be conjunction amber");

  // Standalone article "a" MUST NOT be highlighted as conjunction!
  const aSeg = drawnSegments.find((s) => s.opIdx === 2 && s.text === "a");
  assert.notEqual(aSeg?.fillStyle, "#FFA500");

  // Single-letter equation variable "N" in "N = 1,240" MUST NOT be noun!
  const nSeg = drawnSegments.find((s) => s.opIdx === 2 && s.text === "N");
  assert.notEqual(nSeg?.fillStyle, "#5252FF");

  // Warm repeat call on SAME operatorList hits WeakMap in O(1) with ZERO re-scan
  gfx.executeOperatorList(opList);
  const d2 = ctrl.getDiagnostics();
  assert.equal(d2.b1ColdScans, 1);
  assert.equal(d2.b1WarmHits, 1);
  assert.equal(d2.b1IncrementalScans, 0);

  ctrl.dispose();
});

test("Production B1: true incremental scanning does NOT re-classify already-completed earlier blocks", async () => {
  const { sandbox, gfx } = createProductionHarness();
  await new Promise((r) => setTimeout(r, 80));
  const ctrl = sandbox.__CB_READER_CONTROLLER__;

  // Chunk 1: Left column (block 0, 2 lines) + start of Right column (block 1)
  const opList = {
    fnArray: [
      OPS.setFont,
      OPS.setTextMatrix, OPS.showText,
      OPS.moveText, OPS.showText, // block 0 complete once right col starts
      OPS.setTextMatrix, OPS.showText, // block 1 (open tail)
    ],
    argsArray: [
      ["f1", 11],
      [1, 0, 0, 1, 72, 720], [s2g("Constitutional reforms constrain")],
      [0, -14], [s2g("executive power.")],
      [1, 0, 0, 1, 360, 720], [s2g("Scholars study state-")],
    ],
    lastChunk: false,
  };

  gfx.executeOperatorList(opList);
  const d1 = ctrl.getDiagnostics();
  assert.equal(d1.b1ColdScans, 1);
  assert.equal(d1.b1BlocksClassified, 2);

  // Append Chunk 2: continues block 1 + adds numeric table cell (pure numeric skipped!)
  opList.fnArray.push(OPS.moveText, OPS.showText, OPS.setTextMatrix, OPS.showText);
  opList.argsArray.push(
    [0, -14], [s2g("owned enterprises.")],
    [1, 0, 0, 1, 480, 706], [s2g("1,240")],
  );
  opList.lastChunk = true;

  gfx.executeOperatorList(opList);
  const d2 = ctrl.getDiagnostics();
  assert.equal(d2.b1IncrementalScans, 1);
  // Only block 1 was reclassified (+1), NOT block 0 (would be +2 if full-page re-scan occurred!)
  assert.equal(d2.b1BlocksClassified, 3);

  ctrl.dispose();
});

test("Production 3-tier fail-safe: B1 pre-scan error -> Option A fallback; partial-draw error -> native PDF.js recovery", async () => {
  const { sandbox, gfx, drawnSegments, FakeCanvasGraphics } = createProductionHarness({
    useTestHooksBundle: true,
  });
  await new Promise((r) => setTimeout(r, 80));
  const ctrl = sandbox.__CB_READER_CONTROLLER__;

  const opList = {
    fnArray: [OPS.setFont, OPS.setTextMatrix, OPS.showText],
    argsArray: [
      ["f1", 11],
      [1, 0, 0, 1, 72, 720], [s2g("Economic sanctions undermine trust.")],
    ],
    lastChunk: true,
  };

  // Tier 1 -> Tier 2: inject B1 pre-scan error -> MUST degrade cleanly to Option A (NOT trip breaker!)
  ctrl.__injectTestFault("b1-error");
  gfx.executeOperatorList(opList);
  const dFallback = ctrl.getDiagnostics();
  assert.equal(dFallback.tripped, false);
  assert.equal(dFallback.status, "patched");
  assert.ok(dFallback.b1FallbackCount >= 1);
  assert.ok(drawnSegments.length > 0, "Option A fallback must still draw segments cleanly");

  // Tier 2 -> Tier 3: inject partial-draw error -> MUST trip circuit breaker and schedule native recovery
  ctrl.__injectTestFault("partial-draw");
  gfx.executeOperatorList(opList);
  const dTripped = ctrl.getDiagnostics();
  assert.equal(dTripped.tripped, true);
  assert.equal(dTripped.status, "tripped");
  assert.equal(dTripped.partialDrawErrors, 1);
  assert.equal(dTripped.recoveryCount, 1);

  // Dispose restores BOTH executeOperatorList and showText cleanly
  ctrl.dispose();
  assert.equal(FakeCanvasGraphics.prototype.executeOperatorList.__cbPatchOwner, undefined);
  assert.equal(FakeCanvasGraphics.prototype[OPS.showText].__cbPatchOwner, undefined);
});

test("Production B1: refuses to overwrite foreign executeOperatorList wrapper and degrades safely to Option A", async () => {
  const { sandbox, FakeCanvasGraphics } = createProductionHarness({
    foreignExecuteOpList: true,
  });
  await new Promise((r) => setTimeout(r, 80));
  const ctrl = sandbox.__CB_READER_CONTROLLER__;
  const diag = ctrl.getDiagnostics();
  assert.equal(diag.status, "patched");
  assert.equal(diag.b1Status, "foreign-patch-detected");
  assert.equal(FakeCanvasGraphics.prototype.executeOperatorList.name, "foreignWrapper");
  ctrl.dispose();
});

test("Production B1: URLs, emails, citations [1-4], and formulas NEVER cause downstream label alignment drift", async () => {
  const { sandbox, gfx, drawnSegments } = createProductionHarness();
  await new Promise((r) => setTimeout(r, 80));
  const ctrl = sandbox.__CB_READER_CONTROLLER__;

  const opList = {
    fnArray: [OPS.setFont, OPS.setTextMatrix, OPS.showText],
    argsArray: [
      ["f1", 11],
      [1, 0, 0, 1, 72, 720],
      [
        s2g(
          "See https://doi.org/10.1371/journal.pone.0246049 and author@univ.edu [1-4]. Scholars study how economic sanctions undermine trade.",
        ),
      ],
    ],
    lastChunk: true,
  };

  gfx.executeOperatorList(opList);
  // Downstream words AFTER URL + email + bracket citation MUST still get full POS colors!
  const studyVerb = drawnSegments.find((s) => s.text.startsWith("stu"));
  const undermineVerb = drawnSegments.find((s) => s.text.startsWith("under"));
  const sanctionsNoun = drawnSegments.find((s) => s.text.startsWith("sanct"));
  assert.equal(studyVerb?.fillStyle, "#FF5252", "study after URL/email must remain verb red");
  assert.equal(undermineVerb?.fillStyle, "#FF5252", "undermine after URL/email must remain verb red");
  assert.equal(sanctionsNoun?.fillStyle, "#5252FF", "sanctions after URL/email must remain noun blue");
  ctrl.dispose();
});

test("Production B1: PLOS/InDesign-style setFont(1)+setCharSpacing+moveText per-word ops preserve spaces without over-stitching", async () => {
  const { sandbox, gfx, drawnSegments } = createProductionHarness();
  await new Promise((r) => setTimeout(r, 80));
  const ctrl = sandbox.__CB_READER_CONTROLLER__;

  const wGlyphs = (word, widths) =>
    [...word].map((ch, idx) => ({ unicode: ch, width: widths[idx] ?? 500 }));

  const opList = {
    fnArray: [
      31, // beginText
      OPS.setFont,
      33, // setCharSpacing
      OPS.moveText,
      OPS.showText,
      OPS.moveText,
      OPS.showText,
      OPS.moveText,
      OPS.showText,
      OPS.moveText,
      OPS.showText,
      OPS.moveText,
      OPS.showText,
      OPS.moveText,
      OPS.showText,
    ],
    argsArray: [
      null,
      ["g_d0_f1", 1],
      [-0.0042],
      [0, 0],
      [wGlyphs("Historic", [718, 218, 500, 281, 552, 333, 218, 500])],
      [3.5149, 0], // gap ~0.228 em -> REAL word space, NOT same-word stitch!
      [wGlyphs("wooden", [718, 552, 552, 552, 552, 552])],
      [3.6761, 0],
      [wGlyphs("structures", [500, 281, 333, 552, 500, 281, 552, 333, 552, 500])],
      [4.5712, 0],
      [wGlyphs("in", [218, 552])],
      [0.9847, 0],
      [wGlyphs("Polar", [666, 552, 218, 552, 333])],
      [2.5243, 0],
      [wGlyphs("Regions", [718, 552, 552, 218, 552, 552, 500])],
    ],
    lastChunk: true,
  };

  gfx.executeOperatorList(opList);
  const inSeg = drawnSegments.find((s) => s.text === "in" || s.text === "i");
  const structuresSeg = drawnSegments.find((s) => s.text.startsWith("struc"));
  assert.notEqual(
    inSeg?.fillStyle,
    "#5252FF",
    "Preposition 'in' must NOT inherit noun blue via sentence over-stitching",
  );
  assert.equal(
    structuresSeg?.fillStyle,
    "#5252FF",
    "Noun 'structures' must still be classified as noun blue",
  );
  ctrl.dispose();
});

// =============================================================================
// Phase 2C.1 R1 Targeted Corrections Regression Tests
// =============================================================================

function formatBoldMask(drawnSegments) {
  let out = "";
  for (const seg of drawnSegments) {
    const m = seg.font.match(/\b(\d{3})\b/);
    const isBold = m ? parseInt(m[1], 10) >= 500 : false;
    for (const item of seg.raw) {
      if (typeof item === "number") continue;
      const ch = item.unicode ?? "";
      out += isBold ? ch.toUpperCase() : ch.toLowerCase();
    }
  }
  return out;
}

function buildInlineOpList(parts, fontSize = 10, startX = 100, y = 700, glyphWidth = 500) {
  const fnArray = [31, OPS.setFont, OPS.setTextMatrix];
  const argsArray = [null, ["f1", fontSize], [1, 0, 0, 1, startX, y]];
  let curX = startX;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const items = Array.isArray(part) ? part : Array.from(part).map((ch) => ({ unicode: ch, width: glyphWidth }));
    if (i > 0) {
      fnArray.push(OPS.setTextMatrix);
      argsArray.push([1, 0, 0, 1, curX, y]);
    }
    fnArray.push(OPS.showText);
    argsArray.push([items]);
    let adv = 0;
    for (const it of items) {
      if (typeof it === "number") adv -= it / 1000;
      else adv += (typeof it.width === "number" ? it.width : 500) / 1000;
    }
    curX += adv * fontSize;
  }
  return { fnArray, argsArray, lastChunk: true };
}

test("Phase 2C.1 R1: cross-showText bionic bolding consistency for all required words (1, 2, 3, multi-op, TJ, parsingOffset)", async () => {
  const cases = [
    {
      word: "international",
      expectedMask: "INTERNATional",
      splits: [
        ["international"],
        ["inter", "national"],
        ["int", "ernat", "ional"],
        ["in", "ter", "nat", "ion", "al"],
      ],
    },
    {
      word: "institutionalization",
      expectedMask: "INSTITUTIONalization",
      splits: [
        ["institutionalization"],
        ["insti", "tutionalization"],
        ["institu", "tional", "ization"],
        ["in", "sti", "tu", "tion", "ali", "za", "tion"],
      ],
    },
    {
      word: "authoritarianism",
      expectedMask: "AUTHORITarianis".length ? null : null, // computed dynamically from single-op baseline below
      splits: [
        ["authoritarianism"],
        ["author", "itarianism"],
        ["autho", "ritar", "ianism"],
        ["au", "tho", "ri", "tar", "ian", "ism"],
      ],
    },
    {
      word: "interdependence",
      expectedMask: null,
      splits: [
        ["interdependence"],
        ["inter", "dependence"],
        ["inter", "depen", "dence"],
        ["in", "ter", "de", "pen", "dence"],
      ],
    },
    {
      word: "state-owned",
      expectedMask: "STAte-OWNed",
      splits: [
        ["state-owned"],
        ["state-", "owned"],
        ["st", "ate-", "owned"],
        ["st", "ate", "-", "ow", "ned"],
      ],
    },
    {
      word: "con\uFB01gurational",
      expectedMask: null,
      splits: [
        [[..."con"].map((c) => ({ unicode: c, width: 500 })).concat([{ unicode: "\uFB01", width: 560 }], [..."gurational"].map((c) => ({ unicode: c, width: 500 })))],
        [[..."con"].map((c) => ({ unicode: c, width: 500 })), [{ unicode: "\uFB01", width: 560 }].concat([..."gurational"].map((c) => ({ unicode: c, width: 500 })))],
        [[..."con"].map((c) => ({ unicode: c, width: 500 })), [{ unicode: "\uFB01", width: 560 }], [..."gurational"].map((c) => ({ unicode: c, width: 500 }))],
        [[..."co"].map((c) => ({ unicode: c, width: 500 })), [{ unicode: "n", width: 500 }, { unicode: "\uFB01", width: 560 }], [..."gura"].map((c) => ({ unicode: c, width: 500 })), [..."tional"].map((c) => ({ unicode: c, width: 500 }))],
      ],
    },
  ];

  for (const offset of [0, -2, 2]) {
    for (const tc of cases) {
      let baselineMask = null;
      for (let si = 0; si < tc.splits.length; si++) {
        const { sandbox, gfx, drawnSegments } = createProductionHarness();
        sandbox.__BIONIC_PARSING_OFFSET = offset;
        await new Promise((r) => setTimeout(r, 60));
        const ctrl = sandbox.__CB_READER_CONTROLLER__;

        const opList = buildInlineOpList(tc.splits[si]);
        // Ensure PDF.js original argsArray stays untouched
        const beforeSnapshot = JSON.stringify(opList.argsArray);
        gfx.executeOperatorList(opList);
        assert.equal(
          JSON.stringify(opList.argsArray),
          beforeSnapshot,
          `Original PDF.js operatorList must never be mutated for ${tc.word}`,
        );

        const mask = formatBoldMask(drawnSegments);
        if (si === 0) {
          baselineMask = mask;
          if (offset === 0 && tc.expectedMask) {
            assert.equal(
              mask,
              tc.expectedMask,
              `Single-op mask mismatch for ${tc.word}`,
            );
          }
        } else {
          assert.equal(
            mask,
            baselineMask,
            `Split ${si} of ${tc.word} (offset=${offset}) produced ${mask}, expected ${baselineMask}`,
          );
        }
        ctrl.dispose();
      }
    }
  }

  // Verify intraword TJ numbers stay intact and in exact order inside split ops
  {
    const { sandbox, gfx, drawnSegments } = createProductionHarness();
    await new Promise((r) => setTimeout(r, 60));
    const ctrl = sandbox.__CB_READER_CONTROLLER__;
    const opList = buildInlineOpList([
      [
        { unicode: "i", width: 250 },
        { unicode: "n", width: 500 },
        -15,
        { unicode: "t", width: 300 },
        { unicode: "e", width: 500 },
        { unicode: "r", width: 350 },
      ],
      [
        { unicode: "n", width: 500 },
        { unicode: "a", width: 500 },
        -12,
        { unicode: "t", width: 300 },
        { unicode: "i", width: 250 },
        { unicode: "o", width: 500 },
        { unicode: "n", width: 500 },
        { unicode: "a", width: 500 },
        { unicode: "l", width: 250 },
      ],
    ]);
    gfx.executeOperatorList(opList);
    assert.equal(formatBoldMask(drawnSegments), "INTERNATional");
    const flattenedRaw = drawnSegments.flatMap((s) => s.raw);
    assert.equal(flattenedRaw.filter((x) => typeof x === "number").length, 2);
    assert.equal(flattenedRaw[2], -15);
    assert.equal(flattenedRaw[8], -12);
    ctrl.dispose();
  }

  // Verify cross-line typesetting hyphen (insti- + tutionalization) matches single-op bolding
  {
    const { sandbox, gfx, drawnSegments } = createProductionHarness();
    await new Promise((r) => setTimeout(r, 60));
    const ctrl = sandbox.__CB_READER_CONTROLLER__;
    const singleOp = buildInlineOpList(["institutionalization"]);
    gfx.executeOperatorList(singleOp);
    const singleMask = formatBoldMask(drawnSegments);
    drawnSegments.length = 0;

    const wrapOpList = {
      fnArray: [31, OPS.setFont, OPS.setTextMatrix, OPS.showText, OPS.setTextMatrix, OPS.showText],
      argsArray: [
        null,
        ["f1", 10],
        [1, 0, 0, 1, 72, 700],
        [Array.from("insti-").map((c) => ({ unicode: c, width: 500 }))],
        [1, 0, 0, 1, 72, 686],
        [Array.from("tutionalization").map((c) => ({ unicode: c, width: 500 }))],
      ],
      lastChunk: true,
    };
    gfx.executeOperatorList(wrapOpList);
    const wrapLettersOnly = formatBoldMask(drawnSegments).replace("-", "");
    assert.equal(wrapLettersOnly, singleMask, "Cross-line wrap hyphen must preserve full-word bolding boundary");
    ctrl.dispose();
  }
});

test("Phase 2C.1 R1: reverse-position word stitch guard rejects overwrite/reverse jumps while keeping normal negative kerning", async () => {
  const makeWordPairOp = (word1, x1, word2, x2, fontSize = 10, w = 500) => ({
    fnArray: [31, OPS.setFont, OPS.setTextMatrix, OPS.showText, OPS.setTextMatrix, OPS.showText],
    argsArray: [
      null,
      ["f1", fontSize],
      [1, 0, 0, 1, x1, 700],
      [Array.from(word1).map((c) => ({ unicode: c, width: w }))],
      [1, 0, 0, 1, x2, 700],
      [Array.from(word2).map((c) => ({ unicode: c, width: w }))],
    ],
    lastChunk: true,
  });

  // trade: x=100..125 (5 * 0.5 * 10 = 25)
  const sepCases = [
    { name: "normal space x=128 (+0.30em)", x2: 128 },
    { name: "exact overwrite x=100 (-2.50em)", x2: 100 },
    { name: "reverse jump x=50 (-7.50em)", x2: 50 },
    { name: "excessive overlap x=122 (-0.30em)", x2: 122 },
  ];

  for (const sc of sepCases) {
    const { sandbox, gfx, drawnSegments } = createProductionHarness();
    await new Promise((r) => setTimeout(r, 60));
    const ctrl = sandbox.__CB_READER_CONTROLLER__;
    // With word1="trade" (5 chars -> TRAde) and word2="war" (3 chars -> War),
    // if separated we MUST get "TRAdeWar"; if wrongly stitched into "tradewar" (8 chars) we'd get "TRADewar".
    gfx.executeOperatorList(makeWordPairOp("trade", 100, "war", sc.x2));
    assert.equal(
      formatBoldMask(drawnSegments),
      "TRAdeWar",
      `Expected separated 'trade' + 'war' for ${sc.name}`,
    );
    ctrl.dispose();
  }

  // Reasonable negative kerning & micro positive gap MUST still stitch same word!
  // inter: x=100..125 (5 * 0.5 * 10 = 25), national: stitched -> INTERNATional
  const stitchCases = [
    { name: "exact flush x=125 (0.00em)", x2: 125 },
    { name: "normal negative kerning x=124.2 (-0.08em)", x2: 124.2 },
    { name: "lower-bound negative kerning x=123.5 (-0.15em)", x2: 123.5 },
    { name: "micro forward gap x=125.8 (+0.08em)", x2: 125.8 },
  ];

  for (const sc of stitchCases) {
    const { sandbox, gfx, drawnSegments } = createProductionHarness();
    await new Promise((r) => setTimeout(r, 60));
    const ctrl = sandbox.__CB_READER_CONTROLLER__;
    gfx.executeOperatorList(makeWordPairOp("inter", 100, "national", sc.x2));
    assert.equal(
      formatBoldMask(drawnSegments),
      "INTERNATional",
      `Expected stitched 'international' for ${sc.name}`,
    );
    ctrl.dispose();
  }

  // Pseudo-bold duplicate single-glyph overprint (A at 100, A at 100.3) MUST NOT stitch
  {
    const { sandbox, gfx, drawnSegments } = createProductionHarness();
    await new Promise((r) => setTimeout(r, 60));
    const ctrl = sandbox.__CB_READER_CONTROLLER__;
    gfx.executeOperatorList(makeWordPairOp("A", 100, "A", 100.3, 10, 700));
    assert.equal(formatBoldMask(drawnSegments), "AA");
    ctrl.dispose();
  }
});

test("Phase 2C.1 R2: exhaustive 210+210 split matrix (explicit Tm vs consecutive showText) plus Td/T*/negative-kerning controls", async () => {
  const words = [
    "international",
    "institutionalization",
    "state-owned",
    "interdependence",
    "authoritarianism",
  ];
  const offsets = [-1, 0, 2];

  const buildConsecutiveOpList = (parts, fontSize = 10, startX = 100, y = 700, glyphWidth = 500) => {
    const fnArray = [31, OPS.setFont, OPS.setTextMatrix];
    const argsArray = [null, ["f1", fontSize], [1, 0, 0, 1, startX, y]];
    for (const part of parts) {
      fnArray.push(OPS.showText);
      argsArray.push([Array.from(part).map((ch) => ({ unicode: ch, width: glyphWidth }))]);
    }
    return { fnArray, argsArray, lastChunk: true };
  };

  // Single controller reused per offset to run all 210 explicit + 210 consecutive combinations fast
  let explicitCount = 0;
  let consecutiveCount = 0;
  for (const offset of offsets) {
    const { sandbox, gfx, drawnSegments } = createProductionHarness();
    sandbox.__BIONIC_PARSING_OFFSET = offset;
    await new Promise((r) => setTimeout(r, 60));
    const ctrl = sandbox.__CB_READER_CONTROLLER__;

    for (const word of words) {
      // Single-op baseline
      drawnSegments.length = 0;
      const baseOp = buildConsecutiveOpList([word]);
      gfx.executeOperatorList(baseOp);
      const baseMask = formatBoldMask(drawnSegments);
      const baseGlyphSeq = drawnSegments.flatMap((s) => s.raw.map((g) => g.unicode)).join("");
      assert.equal(baseGlyphSeq, word);

      for (let split = 1; split < word.length; split++) {
        const left = word.slice(0, split);
        const right = word.slice(split);

        // A. Explicit setTextMatrix before each segment
        drawnSegments.length = 0;
        const expOp = buildInlineOpList([left, right]);
        gfx.executeOperatorList(expOp);
        assert.equal(
          formatBoldMask(drawnSegments),
          baseMask,
          `Explicit Tm mismatch: ${word} [${left}|${right}] offset=${offset}`,
        );
        assert.equal(
          drawnSegments.flatMap((s) => s.raw.map((g) => g.unicode)).join(""),
          word,
          `Explicit Tm glyph order mismatch: ${word} [${left}|${right}]`,
        );
        explicitCount++;

        // B. Consecutive showText with NO intermediate setTextMatrix / moveText
        drawnSegments.length = 0;
        const consOp = buildConsecutiveOpList([left, right]);
        gfx.executeOperatorList(consOp);
        assert.equal(
          formatBoldMask(drawnSegments),
          baseMask,
          `Consecutive showText mismatch: ${word} [${left}|${right}] offset=${offset}`,
        );
        assert.equal(
          drawnSegments.flatMap((s) => s.raw.map((g) => g.unicode)).join(""),
          word,
          `Consecutive showText glyph order mismatch: ${word} [${left}|${right}]`,
        );
        consecutiveCount++;
      }
    }
    ctrl.dispose();
  }

  // Exact count check: (12 + 19 + 10 + 14 + 15) = 70 splits * 3 offsets = 210 each
  assert.equal(explicitCount, 210);
  assert.equal(consecutiveCount, 210);

  // C. Controls: moveText (Td), setLeadingMoveText (TD), nextLine (T*), and negative kerning
  {
    const { sandbox, gfx, drawnSegments } = createProductionHarness();
    await new Promise((r) => setTimeout(r, 60));
    const ctrl = sandbox.__CB_READER_CONTROLLER__;

    // 1. Consecutive showText("inter") + showText("national") followed by TD(0, -14) + showText("trade") + Td(30, 0) + showText("war")
    //    Td(30, 0) MUST advance relative to Tlm (x=100 -> 130, gap = 130 - 125 = +5 = +0.5em -> SEPARATED), NOT relative to curX (125)!
    const opList = {
      fnArray: [
        31, // beginText
        OPS.setFont,
        OPS.setTextMatrix,
        OPS.showText, // inter (100 -> 125; Tlm stays 100, 700)
        OPS.showText, // national (125 -> 165; consecutive stitch -> INTERNATional!)
        OPS.setLeadingMoveText, // TD(0, -14) -> Tlm=(100, 686), Tm=(100, 686), leading=14
        OPS.showText, // trade (100 -> 125; Tlm stays 100, 686)
        OPS.moveText, // Td(30, 0) -> Tlm=(130, 686), Tm=(130, 686) -> gap=+5 (+0.5em) -> SEPARATED!
        OPS.showText, // war (130 -> 145)
        OPS.nextLine, // T* -> Tlm=(130, 672), Tm=(130, 672)
        OPS.showText, // state (130 -> 155)
        OPS.showText, // -owned (consecutive stitch -> STAte-OWNed)
      ],
      argsArray: [
        null,
        ["f1", 10],
        [1, 0, 0, 1, 100, 700],
        [Array.from("inter").map((c) => ({ unicode: c, width: 500 }))],
        [Array.from("national").map((c) => ({ unicode: c, width: 500 }))],
        [0, -14],
        [Array.from("trade").map((c) => ({ unicode: c, width: 500 }))],
        [30, 0],
        [Array.from("war").map((c) => ({ unicode: c, width: 500 }))],
        null,
        [Array.from("state").map((c) => ({ unicode: c, width: 500 }))],
        [Array.from("-owned").map((c) => ({ unicode: c, width: 500 }))],
      ],
      lastChunk: true,
    };

    gfx.executeOperatorList(opList);
    assert.equal(formatBoldMask(drawnSegments), "INTERNATionalTRAdeWarSTAte-OWNed");
    ctrl.dispose();
  }
});
