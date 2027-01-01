/**
 * Phase 6B-R1 — Independent Review Remediation Regression Tests
 *
 * Verifies:
 *   1. Unique PDF.js patch owner identity (`colorful-bionic-multilingual:showText:v1`)
 *      in both TypeScript modules and compiled `build/addon/chrome/content/scripts/reader/pdf.js`.
 *   2. Shared conflict-detection protocol (`__CB_READER_CONTROLLER__`, `__cbPatchOwner`,
 *      `__cbHookOwner`) prevents takeover, overwrite, or uninstall of another edition's patch/hook/controller.
 *   3. Same-owner duplicate initialization idempotency, dispose(), native rendering restoration,
 *      and clean re-enable/re-initialization.
 *   4. Repository & XPI internal license/notice compliance (`LICENSE`, `NOTICE.md`, `COPYRIGHT.md`,
 *      `THIRD_PARTY_LICENSES.md` with verbatim copyright notices & full MIT license texts for all
 *      bundled runtime dependencies and zero personal/internal leaks).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import test from "node:test";

import {
  PATCH_OWNER_ID,
  installShowTextPatch,
  isForeignReaderController,
} from "../src/reader/showTextPatch.ts";
import { TemporaryHookRegistry } from "../src/reader/tempHooks.ts";
import { installExecuteOperatorListPatch } from "../src/reader/pdfjsAdapter.ts";

const REPO = path.resolve(".");
const PDF_BUNDLE_PATH = path.join(REPO, "build/addon/chrome/content/scripts/reader/pdf.js");

const EXPECTED_OWNER_ID = "colorful-bionic-multilingual:showText:v1";
const UPSTREAM_OWNER_ID = "colorful-bionic:showText:v1";

function createPdfJsSandbox(options = {}) {
  const OPS = {
    beginText: 31,
    endText: 32,
    setCharSpacing: 33,
    setLeading: 36,
    setFont: 37,
    moveText: 40,
    setLeadingMoveText: 41,
    setTextMatrix: 42,
    nextLine: 43,
    showText: 44,
  };

  function FakeCanvasGraphics() {}
  FakeCanvasGraphics.prototype[OPS.showText] = function showText(opIdx, glyphs) {
    return { opIdx, glyphs };
  };
  FakeCanvasGraphics.prototype.executeOperatorList = function executeOperatorList(opList) {
    return opList;
  };

  const nativeShowText = FakeCanvasGraphics.prototype[OPS.showText];
  const nativeExec = FakeCanvasGraphics.prototype.executeOperatorList;

  const gfx = new FakeCanvasGraphics();
  const pageView = {
    id: 1,
    pdfPage: {
      _intentStates: new Map([
        ["display", { renderTasks: new Set([{ gfx }]) }],
      ]),
    },
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Promise,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    RegExp,
    Error,
    __BIONIC_ENABLED__: true,
    __BIONIC_VERBS__: true,
    __BIONIC_NOUNS__: true,
    __BIONIC_CONJUNCTIONS__: true,
    pdfjsLib: { OPS },
    PDFViewerApplication: {
      pdfViewer: {
        _pages: [pageView],
        currentPageNumber: 1,
        _getVisiblePages: () => ({ views: [{ view: pageView }] }),
        refresh: () => {},
      },
      eventBus: { on: () => {}, off: () => {} },
    },
    ...(options.extraGlobals ?? {}),
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  return {
    sandbox,
    OPS,
    FakeCanvasGraphics,
    nativeShowText,
    nativeExec,
  };
}

test("Phase 6B-R1 [1]: PATCH_OWNER_ID switched to colorful-bionic-multilingual:showText:v1 in source & bundle", () => {
  assert.equal(PATCH_OWNER_ID, EXPECTED_OWNER_ID);
  assert.ok(fs.existsSync(PDF_BUNDLE_PATH), "Run `npm run build` before `npm test`");
  const bundleSrc = fs.readFileSync(PDF_BUNDLE_PATH, "utf8");
  assert.ok(
    bundleSrc.includes(EXPECTED_OWNER_ID),
    "Compiled reader/pdf.js must contain colorful-bionic-multilingual:showText:v1",
  );
  assert.equal(
    bundleSrc.includes(`"${UPSTREAM_OWNER_ID}"`),
    false,
    "Compiled reader/pdf.js must NOT contain legacy colorful-bionic:showText:v1 owner ID",
  );
});

test("Phase 6B-R1 [2]: Normal install, duplicate init idempotency, dispose native restore, and clean re-enable", () => {
  const bundleSrc = fs.readFileSync(PDF_BUNDLE_PATH, "utf8");
  const { sandbox, OPS, FakeCanvasGraphics, nativeShowText, nativeExec } = createPdfJsSandbox();

  // First install
  vm.runInNewContext(bundleSrc, sandbox);
  const ctrl1 = sandbox.__CB_READER_CONTROLLER__;
  assert.ok(ctrl1, "Controller must be installed");
  assert.equal(ctrl1.ownerId, EXPECTED_OWNER_ID);
  assert.equal(ctrl1.getDiagnostics().status, "patched");
  assert.equal(FakeCanvasGraphics.prototype[OPS.showText].__cbPatchOwner, EXPECTED_OWNER_ID);
  assert.equal(FakeCanvasGraphics.prototype.__cbPatchOwner, EXPECTED_OWNER_ID);
  assert.equal(FakeCanvasGraphics.prototype.executeOperatorList.__cbPatchOwner, EXPECTED_OWNER_ID);

  // Duplicate initialization is idempotent (same controller preserved, no double wrap)
  const wrappedShowText = FakeCanvasGraphics.prototype[OPS.showText];
  const wrappedExec = FakeCanvasGraphics.prototype.executeOperatorList;
  vm.runInNewContext(bundleSrc, sandbox);
  assert.equal(sandbox.__CB_READER_CONTROLLER__, ctrl1);
  assert.equal(FakeCanvasGraphics.prototype[OPS.showText], wrappedShowText);
  assert.equal(FakeCanvasGraphics.prototype.executeOperatorList, wrappedExec);

  // Disable / dispose cleanly restores native PDF.js functions and clears ownership markers
  ctrl1.dispose();
  assert.equal(ctrl1.getDiagnostics().status, "disposed");
  assert.equal(FakeCanvasGraphics.prototype[OPS.showText], nativeShowText);
  assert.equal(FakeCanvasGraphics.prototype.executeOperatorList, nativeExec);
  assert.equal(FakeCanvasGraphics.prototype.__cbPatchOwner, undefined);
  assert.equal(FakeCanvasGraphics.prototype.__showTextPatched, undefined);

  // Re-enable cleanly creates a fresh controller and re-patches native functions
  vm.runInNewContext(bundleSrc, sandbox);
  const ctrl2 = sandbox.__CB_READER_CONTROLLER__;
  assert.notEqual(ctrl2, ctrl1);
  assert.equal(ctrl2.ownerId, EXPECTED_OWNER_ID);
  assert.equal(ctrl2.getDiagnostics().status, "patched");
  assert.equal(FakeCanvasGraphics.prototype[OPS.showText].__cbPatchOwner, EXPECTED_OWNER_ID);
  ctrl2.dispose();
});

test("Phase 6B-R1 [3]: Foreign controller & foreign __cbPatchOwner are NEVER overwritten, taken over, or uninstalled", () => {
  const bundleSrc = fs.readFileSync(PDF_BUNDLE_PATH, "utf8");
  const foreignDisposeCalls = { count: 0 };
  const foreignController = {
    ownerId: UPSTREAM_OWNER_ID,
    dispose: () => {
      foreignDisposeCalls.count++;
    },
    getDiagnostics: () => ({ ownerId: UPSTREAM_OWNER_ID, status: "patched", active: true }),
  };

  const { sandbox, OPS, FakeCanvasGraphics } = createPdfJsSandbox({
    extraGlobals: { __CB_READER_CONTROLLER__: foreignController },
  });

  // Simulate another variant's installed patches on CanvasGraphics.prototype
  const foreignShowText = function foreignShowTextWrapper() {};
  foreignShowText.__cbPatchOwner = UPSTREAM_OWNER_ID;
  FakeCanvasGraphics.prototype[OPS.showText] = foreignShowText;
  FakeCanvasGraphics.prototype.__cbPatchOwner = UPSTREAM_OWNER_ID;
  FakeCanvasGraphics.prototype.__showTextPatched = true;

  const foreignExec = function foreignExecWrapper() {};
  foreignExec.__cbPatchOwner = UPSTREAM_OWNER_ID;
  FakeCanvasGraphics.prototype.executeOperatorList = foreignExec;

  // Running Multilingual reader/pdf.js MUST abort without overwriting foreign controller or patches
  vm.runInNewContext(bundleSrc, sandbox);
  assert.equal(sandbox.__CB_READER_CONTROLLER__, foreignController);
  assert.equal(foreignDisposeCalls.count, 0);
  assert.equal(FakeCanvasGraphics.prototype[OPS.showText], foreignShowText);
  assert.equal(FakeCanvasGraphics.prototype.executeOperatorList, foreignExec);
  assert.equal(FakeCanvasGraphics.prototype.__cbPatchOwner, UPSTREAM_OWNER_ID);

  // Direct patch API checks: both showTextPatch and pdfjsAdapter refuse foreign __cbPatchOwner
  const stRes = installShowTextPatch(FakeCanvasGraphics.prototype, OPS.showText, {
    ownerId: EXPECTED_OWNER_ID,
    needsProcessing: () => true,
    prepareDraw: () => ({ computedFont: {}, segments: [] }),
    applySegmentStyle: () => false,
    scheduleNativeRecovery: () => {},
  });
  assert.equal(stRes.installed, false);
  assert.equal(stRes.reason, "foreign-patch-detected");
  assert.equal(stRes.uninstall(), false);
  assert.equal(FakeCanvasGraphics.prototype[OPS.showText], foreignShowText);
  assert.equal(FakeCanvasGraphics.prototype.__cbPatchOwner, UPSTREAM_OWNER_ID);

  const exRes = installExecuteOperatorListPatch(FakeCanvasGraphics.prototype, {
    ownerId: EXPECTED_OWNER_ID,
    isEnabled: () => true,
    onBeforeExecute: () => {},
    onError: () => {},
  });
  assert.equal(exRes.installed, false);
  assert.equal(exRes.reason, "foreign-patch-detected");
  assert.equal(exRes.uninstall(), false);
  assert.equal(FakeCanvasGraphics.prototype.executeOperatorList, foreignExec);
});

test("Phase 6B-R1 [4]: isForeignReaderController & TemporaryHookRegistry foreign __cbHookOwner protection", () => {
  assert.equal(isForeignReaderController(undefined, EXPECTED_OWNER_ID), false);
  assert.equal(
    isForeignReaderController(
      { ownerId: EXPECTED_OWNER_ID, getDiagnostics: () => ({ status: "patched" }) },
      EXPECTED_OWNER_ID,
    ),
    false,
  );
  assert.equal(
    isForeignReaderController(
      { ownerId: UPSTREAM_OWNER_ID, getDiagnostics: () => ({ status: "patched" }) },
      EXPECTED_OWNER_ID,
    ),
    true,
  );
  assert.equal(
    isForeignReaderController(
      { ownerId: UPSTREAM_OWNER_ID, getDiagnostics: () => ({ status: "init-timeout" }) },
      EXPECTED_OWNER_ID,
    ),
    true,
  );
  assert.equal(
    isForeignReaderController(
      { ownerId: UPSTREAM_OWNER_ID, getDiagnostics: () => ({ status: "disposed" }) },
      EXPECTED_OWNER_ID,
    ),
    false,
  );

  // TemporaryHookRegistry must NOT wrap or uninstall a hook owned by another edition
  const foreignHook = function foreignGet() {
    return "foreign";
  };
  foreignHook.__cbHookOwner = UPSTREAM_OWNER_ID;
  const target = { get: foreignHook };

  const reg = new TemporaryHookRegistry(EXPECTED_OWNER_ID);
  const installed = reg.install(target, "get", (orig) => () => orig());
  assert.equal(installed, false);
  assert.equal(target.get, foreignHook);
  assert.equal(reg.preservedForeignHooks, 1);

  const restored = reg.restoreAll();
  assert.equal(restored.restored, 0);
  assert.equal(target.get, foreignHook);
});

test("Phase 6B-R1 [5]: Project & third-party license files contain full texts, attribution, and zero leaks", () => {
  const genericSensitivePattern =
    /(\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\\Users\\|BEGIN (?:OPENSSH|RSA|EC|DSA) PRIVATE KEY|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]+|Phase [0-9])/i;

  // Anonymous synthetic negative controls verifying the generic scanner pattern itself
  assert.equal(genericSensitivePattern.test("/Users/example-user/notes.txt"), true);
  assert.equal(genericSensitivePattern.test("-----BEGIN OPENSSH PRIVATE KEY-----"), true);
  assert.equal(genericSensitivePattern.test("Phase 6A internal draft"), true);

  const requiredFiles = ["LICENSE", "NOTICE.md", "COPYRIGHT.md", "THIRD_PARTY_LICENSES.md"];
  for (const file of requiredFiles) {
    const content = fs.readFileSync(path.join(REPO, file), "utf8");
    assert.ok(content.trim().length > 100, `${file} must be non-empty`);
    assert.equal(
      genericSensitivePattern.test(content),
      false,
      `${file} must not contain local OS paths, private keys, tokens, or internal Phase records`,
    );
  }

  const license = fs.readFileSync(path.join(REPO, "LICENSE"), "utf8");
  assert.ok(license.includes("GNU AFFERO GENERAL PUBLIC LICENSE"));

  const notice = fs.readFileSync(path.join(REPO, "NOTICE.md"), "utf8");
  assert.ok(notice.includes("DrUsagi"));
  assert.ok(notice.includes("windingwind"));

  const copyright = fs.readFileSync(path.join(REPO, "COPYRIGHT.md"), "utf8");
  assert.ok(copyright.includes("MysanLanchi"));
  assert.ok(copyright.includes("Shaohui Wang"));
  assert.ok(copyright.includes("windingwind"));

  const thirdParty = fs.readFileSync(path.join(REPO, "THIRD_PARTY_LICENSES.md"), "utf8");
  // Verifies all 5 bundled runtime dependencies + original copyright notices + full MIT text
  for (const marker of [
    "compromise@14.22.1",
    "de-compromise@0.2.0",
    "efrt@2.9.1",
    "suffix-thumb@6.1.0",
    "zotero-plugin-toolkit@7.0.0",
    "Copyright (c) 2026 Spencer Kelly",
    "Copyright © 2022 <copyright windingwind>",
    "Permission is hereby granted, free of charge",
    "THE SOFTWARE IS PROVIDED",
  ]) {
    assert.ok(thirdParty.includes(marker), `THIRD_PARTY_LICENSES.md missing: ${marker}`);
  }

  // If deterministic public XPI exists, verify it packs all 19 allowlisted files including licenses
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
  const xpiPath = path.join(REPO, `build/colorful-bionic-multilingual-${pkg.version}.xpi`);
  if (fs.existsSync(xpiPath)) {
    const entries = execFileSync("unzip", ["-Z1", xpiPath], { encoding: "utf8" })
      .trim()
      .split("\n")
      .filter(Boolean)
      .sort();
    for (const file of requiredFiles) {
      assert.ok(entries.includes(file), `XPI missing required license/notice file: ${file}`);
    }
    assert.equal(entries.length, 19, `Expected 19 allowlisted XPI entries, got ${entries.length}`);
  }
});
