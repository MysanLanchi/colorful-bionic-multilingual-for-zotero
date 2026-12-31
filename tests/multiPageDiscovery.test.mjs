import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { canReinitializeController } from "../src/reader/showTextPatch.ts";

const bundlePath = path.resolve(
  "build/addon/chrome/content/scripts/reader/pdf.js",
);

let cachedTestHooksCode = null;
function getTestHooksPdfCode() {
  if (cachedTestHooksCode !== null) return cachedTestHooksCode;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-p5b-mpd-"));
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

function createMockEventBus() {
  const map = new Map();
  return {
    on(name, fn) {
      if (!map.has(name)) map.set(name, new Set());
      map.get(name).add(fn);
    },
    off(name, fn) {
      map.get(name)?.delete(fn);
    },
    dispatch(name, evt) {
      for (const fn of map.get(name) ?? []) {
        fn(evt);
      }
    },
    listenerCount(name) {
      return map.get(name)?.size ?? 0;
    },
  };
}

function createMockCanvasGraphics() {
  const ctx = {
    font: "normal 400 12px Helvetica",
    globalAlpha: 1,
    fillStyle: "#000000",
    save() {},
    restore() {},
  };
  class CanvasGraphics {
    constructor() {
      this.ctx = ctx;
      this.current = { x: 0, y: 0 };
    }
    showText(opIdx, glyphs) {
      this.current.x += glyphs.length * 5;
    }
  }
  CanvasGraphics.prototype[44] = CanvasGraphics.prototype.showText;
  return { CanvasGraphics, gfx: new CanvasGraphics() };
}

function createSandbox(pdfViewer, eventBus, extra = {}) {
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    pdfjsLib: { OPS: { showText: 44 } },
    PDFViewerApplication: { pdfViewer, eventBus },
    __BIONIC_READER_ENABLED: true,
    ...extra,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  return sandbox;
}

test("Multi-page regression: ONLY page 2 renders -> discovers and patches without page 1", async () => {
  const code = fs.readFileSync(bundlePath, "utf8");
  const mapGetBefore = Map.prototype.get;
  const setAddBefore = Set.prototype.add;
  const { CanvasGraphics, gfx } = createMockCanvasGraphics();
  const page0IntentStates = new Map([["display", { renderTasks: new Set() }]]);
  const page1IntentStates = new Map([["display", { renderTasks: new Set() }]]);
  const eventBus = createMockEventBus();

  const sandbox = createSandbox(
    {
      firstPagePromise: Promise.resolve(),
      currentPageNumber: 2,
      _pages: [
        { id: 1, pdfPage: { _intentStates: page0IntentStates } },
        { id: 2, pdfPage: { _intentStates: page1IntentStates } },
      ],
      cleanup() {},
      refresh() {
        // ONLY page 2 triggers a render task!
        page1IntentStates.get("display").renderTasks.add({ gfx });
      },
    },
    eventBus,
    { __CB_INIT_TIMEOUT_MS__: 2000 },
  );

  vm.runInNewContext(code, sandbox, { filename: "reader/pdf.js" });
  await new Promise((r) => setTimeout(r, 250));

  const diag = sandbox.__CB_READER_CONTROLLER__.getDiagnostics();
  assert.equal(diag.status, "patched");
  assert.equal(diag.active, true);
  assert.equal(diag.initTimedOut, false);
  assert.equal(Map.prototype.get, mapGetBefore);
  assert.equal(Set.prototype.add, setAddBefore);
  assert.equal(eventBus.listenerCount("pagerender"), 0);
  // Temporary hooks cleaned up on both pages
  assert.equal(Object.prototype.hasOwnProperty.call(page0IntentStates, "get"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(page1IntentStates, "get"), false);

  sandbox.__CB_READER_CONTROLLER__.dispose();
  assert.equal(CanvasGraphics.prototype[44], CanvasGraphics.prototype.showText);
});

test("Mid-document resume: visible page 17 with existing renderTask patches immediately before firstPagePromise", async () => {
  const code = fs.readFileSync(bundlePath, "utf8");
  const { gfx } = createMockCanvasGraphics();
  const page17Tasks = new Set([{ gfx }]);
  const page17IntentStates = new Map([["display", { renderTasks: page17Tasks }]]);
  const page17View = { id: 17, pdfPage: { _intentStates: page17IntentStates } };
  const eventBus = createMockEventBus();

  const sandbox = createSandbox(
    {
      // Simulate firstPagePromise still pending!
      firstPagePromise: new Promise(() => {}),
      currentPageNumber: 17,
      _getVisiblePages() {
        return { views: [{ id: 17, view: page17View }] };
      },
      _pages: Array.from({ length: 16 }, (_, i) => ({ id: i + 1 })).concat([page17View]),
      cleanup() {},
      refresh() {},
    },
    eventBus,
    { __CB_INIT_TIMEOUT_MS__: 2000 },
  );

  vm.runInNewContext(code, sandbox, { filename: "reader/pdf.js" });
  const diag = sandbox.__CB_READER_CONTROLLER__.getDiagnostics();
  assert.equal(diag.status, "patched");
  assert.equal(diag.active, true);
  assert.match(diag.discoveredVia, /visible-p17/);
  assert.equal(eventBus.listenerCount("pagerender"), 0);
  sandbox.__CB_READER_CONTROLLER__.dispose();
});

test("Delayed initialization via eventBus pagerender discovers late-rendered page 5", async () => {
  const code = fs.readFileSync(bundlePath, "utf8");
  const { gfx } = createMockCanvasGraphics();
  const eventBus = createMockEventBus();
  const pages = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, pdfPage: null }));

  const sandbox = createSandbox(
    {
      firstPagePromise: Promise.resolve(),
      currentPageNumber: 5,
      _pages: pages,
      cleanup() {},
      refresh() {},
    },
    eventBus,
    { __CB_INIT_TIMEOUT_MS__: 2000 },
  );

  vm.runInNewContext(code, sandbox, { filename: "reader/pdf.js" });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(sandbox.__CB_READER_CONTROLLER__.getDiagnostics().status, "pending");

  // Simulate page 5 finishing pdfPage load and starting render later
  const lateIntentStates = new Map([["display", { renderTasks: new Set() }]]);
  pages[4].pdfPage = { _intentStates: lateIntentStates };
  eventBus.dispatch("pagerender", { source: pages[4], pageNumber: 5 });
  lateIntentStates.get("display").renderTasks.add({ gfx });

  await new Promise((r) => setTimeout(r, 150));
  const diag = sandbox.__CB_READER_CONTROLLER__.getDiagnostics();
  assert.equal(diag.status, "patched");
  assert.equal(diag.active, true);
  assert.equal(eventBus.listenerCount("pagerender"), 0);
  sandbox.__CB_READER_CONTROLLER__.dispose();
});

test("Initialization timeout records explicit diagnostic, restores temp hooks, and preserves foreign wrappers", async () => {
  const code = getTestHooksPdfCode();
  const eventBus = createMockEventBus();
  const p0IntentStates = new Map([["display", { renderTasks: new Set() }]]);
  const p1IntentStates = new Map([["display", { renderTasks: new Set() }]]);

  const sandbox = createSandbox(
    {
      firstPagePromise: Promise.resolve(),
      currentPageNumber: 1,
      _pages: [
        { id: 1, pdfPage: { _intentStates: p0IntentStates } },
        { id: 2, pdfPage: { _intentStates: p1IntentStates } },
      ],
      cleanup() {},
      refresh() {},
    },
    eventBus,
    { __CB_INIT_TIMEOUT_MS__: 250 },
  );

  vm.runInNewContext(code, sandbox, { filename: "reader/pdf.js" });
  await new Promise((r) => setTimeout(r, 50));

  // Inject a foreign wrapper on page 0's _intentStates.get before timeout fires!
  const ourP0Get = p0IntentStates.get;
  const foreignP0Get = function (k) {
    return ourP0Get.call(this, k);
  };
  p0IntentStates.get = foreignP0Get;

  // Wait past timeout
  await new Promise((r) => setTimeout(r, 320));

  const diag = sandbox.__CB_READER_CONTROLLER__.getDiagnostics();
  assert.equal(diag.status, "init-timeout");
  assert.equal(diag.active, false);
  assert.equal(diag.initTimedOut, true);
  assert.match(diag.initTimeoutReason, /250ms/);
  assert.equal(diag.preservedForeignHooks, 1);
  // Foreign wrapper on page 0 preserved; own hook on page 1 cleanly removed
  assert.equal(p0IntentStates.get, foreignP0Get);
  assert.equal(Object.prototype.hasOwnProperty.call(p1IntentStates, "get"), false);
  assert.equal(eventBus.listenerCount("pagerender"), 0);
  sandbox.__CB_READER_CONTROLLER__.dispose();
});

test("Init-timeout retry via unified injectScript() entry gate re-initializes cleanly without duplicates", async () => {
  // Unit-check the shared predicate used by both src/modules/reader.ts and src/reader/pdf.ts
  assert.equal(canReinitializeController("disposed"), true);
  assert.equal(canReinitializeController("init-timeout"), true);
  assert.equal(canReinitializeController("pending"), false);
  assert.equal(canReinitializeController("patched"), false);
  assert.equal(canReinitializeController("tripped"), false);
  assert.equal(canReinitializeController("foreign-patch-detected"), false);
  assert.equal(canReinitializeController("missing-original"), false);

  const code = getTestHooksPdfCode();
  const eventBus = createMockEventBus();
  const pages = [{ id: 1, pdfPage: null }];
  let injectCount = 0;

  const sandbox = createSandbox(
    {
      firstPagePromise: Promise.resolve(),
      currentPageNumber: 1,
      _pages: pages,
      cleanup() {},
      refresh() {},
    },
    eventBus,
    { __CB_INIT_TIMEOUT_MS__: 200 },
  );

  // Mirror the exact outer gate in src/modules/reader.ts injectScript()
  const injectThroughNormalEntry = () => {
    const existing = sandbox.__CB_READER_CONTROLLER__;
    if (existing && !canReinitializeController(existing.getDiagnostics().status)) {
      return false;
    }
    injectCount++;
    vm.runInNewContext(code, sandbox, { filename: "reader/pdf.js" });
    return true;
  };

  // 1. Initial injection enters pending; repeated entry while pending is skipped
  assert.equal(injectThroughNormalEntry(), true);
  const firstCtrl = sandbox.__CB_READER_CONTROLLER__;
  assert.equal(firstCtrl.getDiagnostics().status, "pending");
  assert.equal(injectThroughNormalEntry(), false);
  assert.equal(sandbox.__CB_READER_CONTROLLER__, firstCtrl);
  assert.equal(injectCount, 1);

  // 2. Allow init-timeout to fire with no render task available (no auto-retry loop)
  await new Promise((r) => setTimeout(r, 320));
  const timedOutDiag = firstCtrl.getDiagnostics();
  assert.equal(timedOutDiag.status, "init-timeout");
  assert.equal(timedOutDiag.initTimedOut, true);
  assert.equal(injectCount, 1);

  // 3. Delayed PDF page arrives, then normal reader entry re-injects and reaches patched
  const { gfx } = createMockCanvasGraphics();
  const lateIntentStates = new Map([["display", { renderTasks: new Set([{ gfx }]) }]]);
  pages[0].pdfPage = { _intentStates: lateIntentStates };

  assert.equal(injectThroughNormalEntry(), true);
  const secondCtrl = sandbox.__CB_READER_CONTROLLER__;
  assert.notEqual(secondCtrl, firstCtrl);
  assert.equal(injectCount, 2);

  await new Promise((r) => setTimeout(r, 150));
  const patchedDiag = secondCtrl.getDiagnostics();
  assert.equal(patchedDiag.status, "patched");
  assert.equal(patchedDiag.active, true);
  assert.equal(patchedDiag.initTimedOut, false);

  // 4. Subsequent entry while patched is skipped (no duplicate initialization)
  assert.equal(injectThroughNormalEntry(), false);
  assert.equal(sandbox.__CB_READER_CONTROLLER__, secondCtrl);
  assert.equal(injectCount, 2);

  secondCtrl.dispose();
});
