/**
 * Phase 5B — Final Hardening Regression Tests
 *
 * Covers:
 * - F-01: Compile-time dead-code elimination of `__injectTestFault`, `setTestFaultMode`,
 *         `__CB_INIT_TIMEOUT_MS__` from production `build/addon/chrome/content/scripts/reader/pdf.js`
 *         while retaining isolated test-hook bundle capability.
 * - F-02: Zotero `View` menu unification with `ThemeRuntime` (global & current-item switches,
 *         explicit `false` vs inherit, collection inheritance, multi-tab same attachment,
 *         bidirectional sync with BIO Quick Panel & Preferences, zero legacy dual writes).
 * - F-03: Prototype-pollution key rejection (`__proto__`, `constructor`, `prototype`,
 *         including nested objects) & corrupt-data preservation in `migrateLegacyPrefs()`
 *         and `LanguageRuntimeManager`.
 * - F-11: Non-destructive migration of the 3 legacy punctuation scalar keys
 *         (`highlightPunctuation`, `punctuationBold`, `punctuationHighlightColor`).
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { migrateLegacyPrefs } from "../src/utils/migration.ts";

const REPO = path.resolve(".");
const ESBUILD = path.join(REPO, "node_modules/.bin/esbuild");
const PROD_PDF_BUNDLE = path.join(
  REPO,
  "build/addon/chrome/content/scripts/reader/pdf.js",
);

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cb-p5b-hardening-"));

function bundleModule(entryRel, outName) {
  const outPath = path.join(TMP_DIR, outName);
  execFileSync(
    ESBUILD,
    [
      path.join(REPO, entryRel),
      "--bundle",
      "--format=esm",
      "--target=firefox140",
      '--define:__env__="test"',
      "--define:__CB_ENABLE_TEST_HOOKS__=false",
      `--outfile=${outPath}`,
    ],
    { stdio: "pipe" },
  );
  return import(`file://${outPath}`);
}

const menuMod = await bundleModule("src/modules/menu.ts", "menu.mjs");
const themeMod = await bundleModule("src/theme/index.ts", "theme.mjs");
const langMod = await bundleModule("src/modules/languageRuntime.ts", "langRuntime.mjs");

test.after(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

function createMemoryPrefStore(initial = {}, defaults = {}) {
  const userMap = new Map(Object.entries(initial));
  const defaultMap = new Map(Object.entries(defaults));
  const writes = [];
  return {
    userMap,
    writes,
    get(key) {
      if (userMap.has(key)) return userMap.get(key);
      return defaultMap.get(key);
    },
    set(key, val) {
      writes.push({ key, val });
      userMap.set(key, val);
    },
    prefHasUserValue(key) {
      return userMap.has(key);
    },
    // ThemeRuntime RawPrefStore adapter
    getRaw(key) {
      return userMap.has(key) ? userMap.get(key) : defaultMap.get(key);
    },
    setRaw(key, val) {
      writes.push({ key, val });
      userMap.set(key, val);
    },
    hasUserValue(key) {
      return userMap.has(key);
    },
  };
}

// =============================================================================
// F-01: Compile-Time DCE of Production Test Hooks
// =============================================================================

test("Phase 5B [F-01]: Production pdf.js bundle completely eliminates all test-only fault hooks", () => {
  assert.ok(fs.existsSync(PROD_PDF_BUNDLE), "Production pdf.js must exist");
  const code = fs.readFileSync(PROD_PDF_BUNDLE, "utf8");

  const forbiddenIdentifiers = [
    "__injectTestFault",
    "setTestFaultMode",
    "__CB_INIT_TIMEOUT_MS__",
    "Injected pre-draw test fault",
    "Injected partial-draw test fault",
    "Injected B1 pre-scan test fault",
  ];

  for (const needle of forbiddenIdentifiers) {
    assert.equal(
      code.includes(needle),
      false,
      `Production pdf.js must NOT contain "${needle}"`,
    );
  }

  // Runtime VM check: controller exposes ownerId/dispose/getDiagnostics, NEVER __injectTestFault
  const intentStates = new Map([["display", { renderTasks: new Set() }]]);
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    pdfjsLib: { OPS: { showText: 44 } },
    PDFViewerApplication: {
      eventBus: { on() {}, off() {} },
      pdfViewer: {
        currentPageNumber: 1,
        _pages: [{ id: 1, pdfPage: { _intentStates: intentStates } }],
        cleanup() {},
        refresh() {},
      },
    },
    __BIONIC_READER_ENABLED: true,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: "reader/pdf.js" });

  const ctrl = sandbox.__CB_READER_CONTROLLER__;
  assert.ok(ctrl, "Production controller must initialize");
  assert.equal("__injectTestFault" in ctrl, false);
  assert.equal(ctrl.__injectTestFault, undefined);
  ctrl.dispose();
});

// =============================================================================
// F-02: View Menu Unified with ThemeRuntime
// =============================================================================

test("Phase 5B [F-02]: View menu global & current-item toggles unify with ThemeRuntime (explicit false, collection inheritance, multi-tab sync)", () => {
  const store = createMemoryPrefStore();
  const runtime = new themeMod.ThemeRuntimeManager(store, {
    collectionVerifier: {
      isCollectionLive: () => true,
      isItemMemberOfCollection: () => true,
      getCollectionChainKeys: (ctxKey) => [ctxKey],
    },
  });
  runtime.init();

  let refreshCount = 0;
  const refreshReaders = () => {
    refreshCount++;
  };

  // Initial state: Global masterEnabled = true
  assert.equal(menuMod.getGlobalMenuChecked(runtime), true);

  // Two open tabs of the SAME attachment (itemID = 501) with different collection contexts
  const colDisabledKey = "lib:user:1:col:COLDIS01";
  runtime.setScopeMasterEnabled("collection", { contextKey: colDisabledKey }, false);

  const readerGlobalTab = { tabID: "tab-1", itemID: 501, type: "pdf" };
  const readerColTab = { tabID: "tab-2", itemID: 501, type: "pdf" };
  runtime.captureOpeningContextIfNew(readerGlobalTab, { explicitContext: null });
  runtime.captureOpeningContextIfNew(readerColTab, {
    explicitContext: {
      contextKey: colDisabledKey,
      libraryID: 1,
      libraryType: "user",
      collectionKey: "COLDIS01",
      capturedAt: Date.now(),
      source: "explicit-api",
    },
  });

  // Tab resolution picks the exact active tab even when both share itemID 501
  const resolvedTab2 = menuMod.resolveActiveReaderForMenu({
    contextItemID: 501,
    readers: [readerGlobalTab, readerColTab],
    selectedTabID: "tab-2",
  });
  assert.equal(resolvedTab2.reader, readerColTab);
  assert.equal(resolvedTab2.itemID, 501);

  // Checkmark reflects collection inheritance: tab-1 is true, tab-2 is false!
  assert.equal(menuMod.getCurrentItemMenuChecked(runtime, readerGlobalTab), true);
  assert.equal(menuMod.getCurrentItemMenuChecked(runtime, readerColTab), false);

  // Toggle current item on tab-1 via View menu -> explicit item false overrides global true
  const afterItemOff = menuMod.toggleCurrentItemMenuMasterEnabled(
    runtime,
    readerGlobalTab,
    501,
    refreshReaders,
  );
  assert.equal(afterItemOff, false);
  assert.equal(refreshCount, 1);
  assert.equal(runtime.getState().items["501"]?.masterEnabled, false);
  assert.equal(menuMod.getCurrentItemMenuChecked(runtime, readerGlobalTab), false);
  // Global menu stays true (independent)
  assert.equal(menuMod.getGlobalMenuChecked(runtime), true);
  // Zero writes to legacy `enableBionicReader` or `bionicTemporaryData`
  assert.equal(store.userMap.has("extensions.colorfulBionicMultilingual.enableBionicReader"), false);
  assert.equal(store.userMap.has("extensions.colorfulBionicMultilingual.bionicTemporaryData"), false);

  // Bidirectional sync: BIO panel / Preferences toggles global OFF -> View global menu reflects false immediately
  runtime.setScopeMasterEnabled("global", {}, false);
  assert.equal(menuMod.getGlobalMenuChecked(runtime), false);

  // Explicit item true overrides global false
  const afterItemOn = menuMod.toggleCurrentItemMenuMasterEnabled(
    runtime,
    readerGlobalTab,
    501,
    refreshReaders,
  );
  assert.equal(afterItemOn, true);
  assert.equal(refreshCount, 2);
  assert.equal(menuMod.getCurrentItemMenuChecked(runtime, readerGlobalTab), true);
  assert.equal(runtime.resolveForReader(readerGlobalTab).masterEnabled, true);

  // Toggle global back ON via View menu
  const afterGlobalOn = menuMod.toggleGlobalMenuMasterEnabled(runtime, refreshReaders);
  assert.equal(afterGlobalOn, true);
  assert.equal(refreshCount, 3);
  assert.equal(runtime.resolveGlobal("light").masterEnabled, true);
});

// =============================================================================
// F-03: Prototype-Pollution & Corrupt-Data Hardening
// =============================================================================

test("Phase 5B [F-03]: migrateLegacyPrefs rejects top-level and nested __proto__/constructor/prototype and preserves corrupt targets", () => {
  const legacyPrefix = "extensions.colorfulBionic";
  const targetPrefix = "extensions.colorfulBionicMultilingual";

  const poisonedLegacyHighlight = JSON.stringify({
    __proto__: { pollutedTop: true },
    constructor: { prototype: { pollutedCtor: true } },
    prototype: { pollutedProto: true },
    "101": {
      nouns: true,
      __proto__: { pollutedNested: true },
      nested: { constructor: { evil: 1 }, safe: "ok" },
    },
  });

  // Legacy-only dangerous keys should be skipped without writing target
  const onlyPoisonLegacyColors = '{"__proto__":{"pollutedColor":true},"constructor":{}}';

  const store = createMemoryPrefStore({
    [`${legacyPrefix}.highlightData`]: poisonedLegacyHighlight,
    [`${legacyPrefix}.colorData`]: onlyPoisonLegacyColors,
    [`${legacyPrefix}.bionicTemporaryData`]: '{"202":false,"__proto__":true}',
    // Corrupt existing target JSON MUST remain untouched
    [`${targetPrefix}.bionicTemporaryData`]: "{corrupt json!!!",
  });

  const res = migrateLegacyPrefs(store, targetPrefix, legacyPrefix);
  assert.equal(res.executed, true);
  assert.equal(res.incomplete, false);

  // Verify zero prototype pollution anywhere
  assert.equal(({}).pollutedTop, undefined);
  assert.equal(({}).pollutedCtor, undefined);
  assert.equal(({}).pollutedProto, undefined);
  assert.equal(({}).pollutedNested, undefined);
  assert.equal(({}).pollutedColor, undefined);

  // Verify highlightData migrated ONLY safe entries with nested dangerous keys stripped
  const migratedHighlight = JSON.parse(store.get(`${targetPrefix}.highlightData`));
  assert.deepEqual(Object.keys(migratedHighlight), ["101"]);
  assert.equal(migratedHighlight["101"].nouns, true);
  assert.deepEqual(Object.keys(migratedHighlight["101"]).sort(), ["nested", "nouns"]);
  assert.deepEqual(migratedHighlight["101"].nested, { safe: "ok" });

  // Verify only-poison colorData was skipped with ZERO write
  assert.equal(store.userMap.has(`${targetPrefix}.colorData`), false);
  assert.ok(res.skippedKeys.includes("colorData"));

  // Verify corrupt target bionicTemporaryData was preserved untouched
  assert.equal(store.get(`${targetPrefix}.bionicTemporaryData`), "{corrupt json!!!");
  assert.ok(res.preservedExistingKeys.includes("bionicTemporaryData"));

  // Verify idempotency: second run is a strict no-op
  const writesBefore = store.writes.length;
  const res2 = migrateLegacyPrefs(store, targetPrefix, legacyPrefix);
  assert.equal(res2.executed, false);
  assert.equal(store.writes.length, writesBefore);
});

test("Phase 5B [F-03]: LanguageRuntimeManager rejects dangerous keys and preserves poisoned/corrupt raw preference untouched", () => {
  let rawPref = '{"__proto__":{"pollutedLang":true},"constructor":"en","prototype":"de","42":"de"}';
  let writeCount = 0;
  const runtime = new langMod.LanguageRuntimeManager({
    prefStore: {
      getRaw: () => rawPref,
      setRaw: (v) => {
        writeCount++;
        rawPref = v;
      },
    },
  });

  // Reading valid entry works safely with zero prototype pollution and zero writes
  assert.equal(runtime.getAttachmentLanguageOverride(42), "de");
  assert.equal(({}).pollutedLang, undefined);
  assert.equal(writeCount, 0);

  // Writing while poisoned/corrupt raw pref is present MUST refuse to clobber user's raw data
  const saved = runtime.setAttachmentLanguageOverride(42, "en");
  assert.equal(saved, false);
  assert.equal(writeCount, 0);
  assert.ok(rawPref.includes("__proto__"), "Raw preference preserved untouched");
});

// =============================================================================
// F-11: Legacy Punctuation Scalar Keys Migration
// =============================================================================

test("Phase 5B [F-11]: migrateLegacyPrefs migrates legacy punctuation scalar keys non-destructively", () => {
  const legacyPrefix = "extensions.colorfulBionic";
  const targetPrefix = "extensions.colorfulBionicMultilingual";
  const store = createMemoryPrefStore({
    [`${legacyPrefix}.highlightPunctuation`]: true,
    [`${legacyPrefix}.punctuationBold`]: true,
    [`${legacyPrefix}.punctuationHighlightColor`]: "#888888",
    // Existing user-customized target color MUST be preserved
    [`${targetPrefix}.punctuationHighlightColor`]: "#6B7280",
  });

  const res = migrateLegacyPrefs(store, targetPrefix, legacyPrefix);
  assert.equal(res.executed, true);
  assert.equal(store.get(`${targetPrefix}.highlightPunctuation`), true);
  assert.equal(store.get(`${targetPrefix}.punctuationBold`), true);
  assert.equal(store.get(`${targetPrefix}.punctuationHighlightColor`), "#6B7280");
  assert.ok(res.migratedKeys.includes("highlightPunctuation"));
  assert.ok(res.migratedKeys.includes("punctuationBold"));
  assert.ok(res.preservedExistingKeys.includes("punctuationHighlightColor"));
});
