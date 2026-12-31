import test from "node:test";
import assert from "node:assert/strict";
import { installShowTextPatch } from "../src/reader/showTextPatch.ts";

/**
 * Simulates PDF.js 5.7.0 CanvasGraphics + CanvasDependencyTracker semantics
 * verified directly against Zotero 10.0.11 omni.ja (resource/reader/pdf/build/pdf.mjs).
 */
function createMockPdfJs57Env({ throwOnCallIndex = -1 } = {}) {
  const ctxStack = [];
  const ctx = {
    font: "normal 400 12px Helvetica",
    globalAlpha: 1,
    fillStyle: "#000000",
    saveCalls: 0,
    restoreCalls: 0,
    save() {
      this.saveCalls++;
      ctxStack.push({
        font: this.font,
        globalAlpha: this.globalAlpha,
        fillStyle: this.fillStyle,
      });
    },
    restore() {
      this.restoreCalls++;
      const top = ctxStack.pop();
      assert.ok(top, "Canvas ctx.restore() underflow!");
      this.font = top.font;
      this.globalAlpha = top.globalAlpha;
      this.fillStyle = top.fillStyle;
    },
    get stackDepth() {
      return ctxStack.length;
    },
  };

  // Mirrors PDF.js 5.7.0 resetBBox / recordBBox / recordOperation (expandBBox union)
  const bboxes = new Map();
  let pendingIdx = -1;
  let pendingBox = [Infinity, Infinity, -Infinity, -Infinity];
  const recordedOps = [];

  const dependencyTracker = {
    resetBBox(idx) {
      if (pendingIdx !== idx) {
        pendingIdx = idx;
        pendingBox = [Infinity, Infinity, -Infinity, -Infinity];
      }
      return this;
    },
    recordBBox(idx, minX, minY, maxX, maxY) {
      assert.equal(pendingIdx, idx, "recordBBox called for mismatched opIdx");
      pendingBox = [
        Math.min(pendingBox[0], minX),
        Math.min(pendingBox[1], minY),
        Math.max(pendingBox[2], maxX),
        Math.max(pendingBox[3], maxY),
      ];
      return this;
    },
    recordShowTextOperation(idx) {
      if (pendingIdx === idx) {
        const prev = bboxes.get(idx) ?? [
          Infinity,
          Infinity,
          -Infinity,
          -Infinity,
        ];
        bboxes.set(idx, [
          Math.min(prev[0], pendingBox[0]),
          Math.min(prev[1], pendingBox[1]),
          Math.max(prev[2], pendingBox[2]),
          Math.max(prev[3], pendingBox[3]),
        ]);
        pendingIdx = -1;
      }
      recordedOps.push(idx);
      return this;
    },
    getBBox(idx) {
      return bboxes.get(idx);
    },
    get recordedOps() {
      return recordedOps;
    },
  };

  const calls = [];
  let callCounter = 0;

  // Class method mimics real PDF.js CanvasGraphics.prototype.showText(opIdx, glyphs)
  class MockCanvasGraphics {
    constructor() {
      this.ctx = ctx;
      this.current = { x: 10, y: 100 };
      this.dependencyTracker = dependencyTracker;
    }

    showText(opIdx, glyphs) {
      callCounter++;
      const glyphList = Array.isArray(glyphs)
        ? glyphs
        : Array.isArray(opIdx)
          ? opIdx
          : [];
      const numericOpIdx = typeof opIdx === "number" ? opIdx : -1;
      calls.push({
        callIndex: callCounter,
        opIdx: numericOpIdx,
        text: glyphList.map((g) => g.unicode).join(""),
        font: this.ctx.font,
        fillStyle: this.ctx.fillStyle,
        globalAlpha: this.ctx.globalAlpha,
        startX: this.current.x,
      });

      if (throwOnCallIndex === callCounter) {
        throw new Error(`Simulated native draw failure on call #${callCounter}`);
      }

      this.ctx.save();
      if (numericOpIdx >= 0) {
        this.dependencyTracker.resetBBox(numericOpIdx);
      }
      const startX = this.current.x;
      const width = glyphList.length * 6;
      if (numericOpIdx >= 0) {
        this.dependencyTracker.recordBBox(
          numericOpIdx,
          startX,
          90,
          startX + width,
          102,
        );
      }
      this.current.x += width;
      this.ctx.restore();
      if (numericOpIdx >= 0) {
        this.dependencyTracker.recordShowTextOperation(numericOpIdx);
      }
    }
  }

  // Bind OPS.showText key (PDF.js maps numeric OPS key to prototype method)
  const SHOW_TEXT_OP = 44;
  MockCanvasGraphics.prototype[SHOW_TEXT_OP] =
    MockCanvasGraphics.prototype.showText;

  return {
    MockCanvasGraphics,
    SHOW_TEXT_OP,
    ctx,
    dependencyTracker,
    calls,
  };
}

function makeGlyphs(word) {
  return Array.from(word).map((ch) => ({ unicode: ch }));
}

function twoSegmentPrepare(_ctx, glyphs) {
  const half = Math.max(1, Math.ceil(glyphs.length / 2));
  return {
    computedFont: {
      bold: { font: "normal 700 12px Helvetica", alpha: 1 },
      light: { font: "normal 400 12px Helvetica", alpha: 0.7 },
    },
    segments: [
      {
        glyphs: glyphs.slice(0, half),
        isBold: true,
        isHighlightedVerb: true,
        isHighlightedNoun: false,
        isHighlightedConjunction: false,
        isPunctuation: false,
        isLightPunctuation: false,
        isHeavyPunctuation: false,
      },
      {
        glyphs: glyphs.slice(half),
        isBold: false,
        isHighlightedVerb: true,
        isHighlightedNoun: false,
        isHighlightedConjunction: false,
        isPunctuation: false,
        isLightPunctuation: false,
        isHeavyPunctuation: false,
      },
    ],
  };
}

function simpleApplyStyle(ctx, seg, computedFont) {
  ctx.fillStyle = "#FF5252";
  ctx.font = seg.isBold ? computedFont.bold.font : computedFont.light.font;
  ctx.globalAlpha = seg.isBold ? 1 : computedFont.light.alpha;
  return false;
}

test("C.1 & C.5: PDF.js 5.7 showText(opIdx, glyphs) preserves opIdx, canvas stack, cursor x, and unioned bbox", () => {
  const env = createMockPdfJs57Env();
  let recoveries = 0;
  const patch = installShowTextPatch(
    env.MockCanvasGraphics.prototype,
    env.SHOW_TEXT_OP,
    {
      ownerId: "test-owner",
      needsProcessing: () => true,
      prepareDraw: twoSegmentPrepare,
      applySegmentStyle: simpleApplyStyle,
      scheduleNativeRecovery: () => recoveries++,
    },
  );
  assert.equal(patch.installed, true);
  assert.equal(patch.reason, "patched");

  const gfx = new env.MockCanvasGraphics();
  const glyphs = makeGlyphs("constrain"); // 9 chars -> 5 + 4 -> width 54 -> endX = 64
  gfx[env.SHOW_TEXT_OP](77, glyphs);

  assert.equal(env.calls.length, 2);
  assert.equal(env.calls[0].opIdx, 77);
  assert.equal(env.calls[0].text, "const");
  assert.equal(env.calls[0].font, "normal 700 12px Helvetica");
  assert.equal(env.calls[0].fillStyle, "#FF5252");
  assert.equal(env.calls[1].opIdx, 77);
  assert.equal(env.calls[1].text, "rain");
  assert.equal(env.calls[1].startX, 10 + 5 * 6);
  assert.equal(gfx.current.x, 10 + 9 * 6);
  assert.equal(env.ctx.stackDepth, 0);
  assert.equal(env.ctx.font, "normal 400 12px Helvetica");
  assert.equal(env.ctx.fillStyle, "#000000");
  assert.equal(env.ctx.globalAlpha, 1);
  // Unioned bbox spans full word [10, 90, 64, 102]
  assert.deepEqual(env.dependencyTracker.getBBox(77), [10, 90, 64, 102]);
  assert.equal(recoveries, 0);
  assert.equal(patch.getDiagnostics().detectedSignature, "pdfjs-5.7-opIdx");

  assert.equal(patch.uninstall(), true);
});

test("C.2: Pre-draw exception safely falls back to original showText without corrupting canvas or cursor", () => {
  const env = createMockPdfJs57Env();
  let recoveries = 0;
  const patch = installShowTextPatch(
    env.MockCanvasGraphics.prototype,
    env.SHOW_TEXT_OP,
    {
      ownerId: "test-owner",
      maxPreDrawErrors: 2,
      needsProcessing: () => true,
      prepareDraw: () => {
        throw new Error("Simulated NLP pre-draw crash");
      },
      applySegmentStyle: simpleApplyStyle,
      scheduleNativeRecovery: () => recoveries++,
    },
  );

  const gfx = new env.MockCanvasGraphics();
  gfx[env.SHOW_TEXT_OP](12, makeGlyphs("policy"));

  // Exactly 1 native call with full glyphs
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0].opIdx, 12);
  assert.equal(env.calls[0].text, "policy");
  assert.equal(gfx.current.x, 10 + 6 * 6);
  assert.equal(env.ctx.stackDepth, 0);
  assert.equal(recoveries, 0);
  assert.equal(patch.getDiagnostics().preDrawErrors, 1);
  assert.equal(patch.getDiagnostics().tripped, false);

  // Second pre-draw error trips circuit breaker
  gfx[env.SHOW_TEXT_OP](13, makeGlyphs("reform"));
  assert.equal(patch.getDiagnostics().tripped, true);
  assert.equal(patch.getDiagnostics().tripReason, "pre-draw-error-threshold");
  assert.equal(env.calls.length, 2);
  assert.equal(env.calls[1].text, "reform");

  // Third call bypasses prepareDraw directly (passthrough)
  gfx[env.SHOW_TEXT_OP](14, makeGlyphs("norms"));
  assert.equal(patch.getDiagnostics().preDrawErrors, 2);
  assert.equal(env.calls.length, 3);
  assert.equal(env.calls[2].text, "norms");
});

test("C.3 & C.4: Partial-draw exception NEVER calls full original showText; trips breaker and schedules native recovery", () => {
  // Throw inside segment #2 draw
  const env = createMockPdfJs57Env({ throwOnCallIndex: 2 });
  let recoveries = 0;
  const patch = installShowTextPatch(
    env.MockCanvasGraphics.prototype,
    env.SHOW_TEXT_OP,
    {
      ownerId: "test-owner",
      needsProcessing: () => true,
      prepareDraw: twoSegmentPrepare,
      applySegmentStyle: simpleApplyStyle,
      scheduleNativeRecovery: () => recoveries++,
    },
  );

  const gfx = new env.MockCanvasGraphics();
  gfx[env.SHOW_TEXT_OP](99, makeGlyphs("treaties"));

  // Only the 2 segment calls occurred — NO 3rd full fallback call!
  assert.equal(env.calls.length, 2);
  assert.equal(env.calls[0].text, "trea");
  assert.equal(env.calls[1].text, "ties");
  assert.equal(env.ctx.stackDepth, 0);
  assert.equal(env.ctx.font, "normal 400 12px Helvetica");
  assert.equal(env.ctx.fillStyle, "#000000");
  assert.equal(env.ctx.globalAlpha, 1);

  const diag = patch.getDiagnostics();
  assert.equal(diag.partialDrawErrors, 1);
  assert.equal(diag.tripped, true);
  assert.equal(diag.tripReason, "partial-draw-error");
  assert.equal(recoveries, 1);

  // Subsequent recovery render passes straight through natively
  gfx[env.SHOW_TEXT_OP](100, makeGlyphs("treaties"));
  assert.equal(env.calls.length, 3);
  assert.equal(env.calls[2].text, "treaties");
  assert.equal(env.calls[2].fillStyle, "#000000");
});

test("C.6 & C.7: Patch ownership, idempotency, foreign-patch refusal, and non-destructive uninstall", () => {
  // 1. Foreign patch already present -> refuse to overwrite
  const envForeign = createMockPdfJs57Env();
  const foreignWrapper = function foreignPluginWrapper(...args) {
    return args;
  };
  envForeign.MockCanvasGraphics.prototype[envForeign.SHOW_TEXT_OP] =
    foreignWrapper;

  const refused = installShowTextPatch(
    envForeign.MockCanvasGraphics.prototype,
    envForeign.SHOW_TEXT_OP,
    {
      ownerId: "test-owner",
      needsProcessing: () => true,
      prepareDraw: twoSegmentPrepare,
      applySegmentStyle: simpleApplyStyle,
      scheduleNativeRecovery: () => {},
    },
  );
  assert.equal(refused.installed, false);
  assert.equal(refused.reason, "foreign-patch-detected");
  assert.equal(
    envForeign.MockCanvasGraphics.prototype[envForeign.SHOW_TEXT_OP],
    foreignWrapper,
  );

  // 2. Idempotent re-install & clean uninstall when top-of-chain
  const envOwn = createMockPdfJs57Env();
  const orig = envOwn.MockCanvasGraphics.prototype[envOwn.SHOW_TEXT_OP];
  const first = installShowTextPatch(
    envOwn.MockCanvasGraphics.prototype,
    envOwn.SHOW_TEXT_OP,
    {
      ownerId: "test-owner",
      needsProcessing: () => true,
      prepareDraw: twoSegmentPrepare,
      applySegmentStyle: simpleApplyStyle,
      scheduleNativeRecovery: () => {},
    },
  );
  const second = installShowTextPatch(
    envOwn.MockCanvasGraphics.prototype,
    envOwn.SHOW_TEXT_OP,
    {
      ownerId: "test-owner",
      needsProcessing: () => true,
      prepareDraw: twoSegmentPrepare,
      applySegmentStyle: simpleApplyStyle,
      scheduleNativeRecovery: () => {},
    },
  );
  assert.equal(first.reason, "patched");
  assert.equal(second.reason, "already-owned");
  assert.equal(first.uninstall(), true);
  assert.equal(envOwn.MockCanvasGraphics.prototype[envOwn.SHOW_TEXT_OP], orig);

  // 3. Uninstall when another plugin wrapped on top of us -> does NOT clobber outer wrapper, degrades to passthrough
  const envStacked = createMockPdfJs57Env();
  const stacked = installShowTextPatch(
    envStacked.MockCanvasGraphics.prototype,
    envStacked.SHOW_TEXT_OP,
    {
      ownerId: "test-owner",
      needsProcessing: () => true,
      prepareDraw: twoSegmentPrepare,
      applySegmentStyle: simpleApplyStyle,
      scheduleNativeRecovery: () => {},
    },
  );
  const inner = envStacked.MockCanvasGraphics.prototype[envStacked.SHOW_TEXT_OP];
  let outerCalled = 0;
  const outer = function (...args) {
    outerCalled++;
    return inner.apply(this, args);
  };
  envStacked.MockCanvasGraphics.prototype[envStacked.SHOW_TEXT_OP] = outer;

  assert.equal(stacked.uninstall(), false);
  assert.equal(
    envStacked.MockCanvasGraphics.prototype[envStacked.SHOW_TEXT_OP],
    outer,
  );
  const gfx = new envStacked.MockCanvasGraphics();
  gfx[envStacked.SHOW_TEXT_OP](5, makeGlyphs("state"));
  assert.equal(outerCalled, 1);
  assert.equal(envStacked.calls.length, 1);
  assert.equal(envStacked.calls[0].text, "state"); // transparent passthrough!
});

test("C.1: Legacy showText(glyphs) compatibility and unexpected signature circuit breaker", () => {
  const env = createMockPdfJs57Env();
  const patch = installShowTextPatch(
    env.MockCanvasGraphics.prototype,
    env.SHOW_TEXT_OP,
    {
      ownerId: "test-owner",
      needsProcessing: () => true,
      prepareDraw: twoSegmentPrepare,
      applySegmentStyle: simpleApplyStyle,
      scheduleNativeRecovery: () => {},
    },
  );

  const gfx = new env.MockCanvasGraphics();
  // Legacy PDF.js < 5.7 signature: single argument array of glyphs
  gfx[env.SHOW_TEXT_OP](makeGlyphs("norms"));
  assert.equal(env.calls.length, 2);
  assert.equal(patch.getDiagnostics().detectedSignature, "legacy-glyphs");
  assert.equal(patch.getDiagnostics().tripped, false);

  // Unexpected future signature -> immediate passthrough + circuit breaker
  gfx[env.SHOW_TEXT_OP]({ unexpected: true }, 123, "bad");
  assert.equal(patch.getDiagnostics().tripped, true);
  assert.equal(
    patch.getDiagnostics().tripReason,
    "unexpected-showText-signature",
  );
});

test("C.3: Exception inside segment 0 original_showText does NOT double-draw", () => {
  const env = createMockPdfJs57Env({ throwOnCallIndex: 1 });
  let recoveries = 0;
  const patch = installShowTextPatch(
    env.MockCanvasGraphics.prototype,
    env.SHOW_TEXT_OP,
    {
      ownerId: "test-owner",
      needsProcessing: () => true,
      prepareDraw: twoSegmentPrepare,
      applySegmentStyle: simpleApplyStyle,
      scheduleNativeRecovery: () => recoveries++,
    },
  );

  const gfx = new env.MockCanvasGraphics();
  gfx[env.SHOW_TEXT_OP](55, makeGlyphs("agency"));
  // Only the 1 attempted segment draw happened; NO full fallback draw!
  assert.equal(env.calls.length, 1);
  assert.equal(env.ctx.stackDepth, 0);
  assert.equal(patch.getDiagnostics().partialDrawErrors, 1);
  assert.equal(patch.getDiagnostics().tripped, true);
  assert.equal(recoveries, 1);
});

test("Phase 3D Hotfix: never re-assigns ctx.fillStyle after ctx.restore() (prevents Zotero 10 darkTheme fillStyle oscillation)", () => {
  const env = createMockPdfJs57Env();
  const stack = [];
  let internalFill = "#d8dee9";
  let setterCalls = 0;

  // Simulate Zotero 10's dark-theme fillStyle setter that inverts every assignment
  Object.defineProperty(env.ctx, "fillStyle", {
    configurable: true,
    enumerable: true,
    get() {
      return internalFill;
    },
    set(val) {
      setterCalls++;
      // Any repeated re-assignment of "#d8dee9" flips it to almost-invisible "#404652"
      internalFill = val === "#d8dee9" ? "#404652" : "#a2a8b3";
    },
  });
  // Simulate native Canvas 2D state stack restore (does NOT invoke fillStyle setter!)
  env.ctx.save = () => {
    stack.push(internalFill);
  };
  env.ctx.restore = () => {
    internalFill = stack.pop();
  };
  Object.defineProperty(env.ctx, "stackDepth", { get: () => stack.length });

  const patch = installShowTextPatch(
    env.MockCanvasGraphics.prototype,
    env.SHOW_TEXT_OP,
    {
      ownerId: "test-owner",
      needsProcessing: () => true,
      prepareDraw: twoSegmentPrepare,
      // Simulate an uncolored heading/first-line word (no fillStyle change by plugin)
      applySegmentStyle: () => false,
      scheduleNativeRecovery: () => {},
    },
  );

  const gfx = new env.MockCanvasGraphics();
  gfx[env.SHOW_TEXT_OP](38, makeGlyphs("RESEARCH"));
  gfx[env.SHOW_TEXT_OP](58, makeGlyphs("The"));

  assert.equal(setterCalls, 0, "fillStyle setter MUST NOT be re-invoked after ctx.restore()");
  assert.equal(env.ctx.fillStyle, "#d8dee9", "Heading/first-line color must stay crisp #d8dee9 without oscillating");
  assert.equal(env.ctx.stackDepth, 0);
  assert.equal(patch.uninstall(), true);
});
