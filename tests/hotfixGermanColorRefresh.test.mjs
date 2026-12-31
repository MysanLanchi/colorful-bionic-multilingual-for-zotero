import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";

const req = createRequire(import.meta.url);
const ROOT = process.cwd();
function loadRawModelBytes() {
  const envPath = process.env.CB_DE_MODEL_PATH;
  if (envPath && fs.existsSync(envPath)) {
    const buf = fs.readFileSync(envPath);
    const raw = envPath.endsWith(".gz") ? zlib.gunzipSync(buf) : buf;
    return {
      bytes: new Uint8Array(raw),
      sha256: crypto.createHash("sha256").update(raw).digest("hex"),
    };
  }
  // Minimal synthetic schema-valid test fixture (zero real corpus weights)
  const synthetic = {
    schema: "colorful-bionic-de-perceptron-v1",
    quantized: true,
    quantScale: 1,
    tags: ["NOUN","PROPN","VERB","AUX","PTKVZ","ADJ","ADV","CCONJ","SCONJ","ADP","DET","PRON","NUM","PART","PUNCT","INTJ","SYM","X"],
    tagDict: {
      regierung: "NOUN",
      reform: "NOUN",
      führt: "VERB",
      ein: "PTKVZ",
      ".": "PUNCT",
    },
    weights: {},
  };
  const raw = Buffer.from(JSON.stringify(synthetic), "utf8");
  return {
    bytes: new Uint8Array(raw),
    sha256: crypto.createHash("sha256").update(raw).digest("hex"),
  };
}

function makeTsLoader() {
  const cache = new Map();
  const resolvePath = (specifier, fromFile) => {
    const base = path.resolve(path.dirname(fromFile), specifier);
    const candidates = [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      path.join(base, "index.ts"),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    }
    throw new Error(`Cannot resolve "${specifier}" from "${fromFile}"`);
  };
  const load = (filePath) => {
    const abs = path.resolve(filePath);
    if (cache.has(abs)) return cache.get(abs).exports;
    const src = fs.readFileSync(abs, "utf8");
    const { outputText } = ts.transpileModule(src, {
      fileName: abs,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        resolveJsonModule: true,
      },
    });
    const mod = { exports: {} };
    cache.set(abs, mod);
    const fn = vm.runInThisContext(
      `(function(exports, require, module, __filename, __dirname) { ${outputText}\n})`,
      { filename: abs },
    );
    fn(
      mod.exports,
      (spec) => {
        if (!spec.startsWith(".") && !spec.startsWith("/")) {
          return req(spec);
        }
        if (spec.endsWith(".json")) {
          const jp = path.resolve(path.dirname(abs), spec);
          return JSON.parse(fs.readFileSync(jp, "utf8"));
        }
        return load(resolvePath(spec, abs));
      },
      mod,
      abs,
      path.dirname(abs),
    );
    return mod.exports;
  };
  return load;
}

const loadTs = makeTsLoader();

function makeMemoryPrefStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getRaw: () => map.get("themeStorageV1"),
    setRaw: (v) => map.set("themeStorageV1", v),
    get: (k) => map.get(k),
    set: (k, v) => map.set(k, v),
    has: (k) => map.has(k),
    delete: (k) => map.delete(k),
  };
}

function makeFakeDoc() {
  const listeners = new Map();
  class FakeEl {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = { cssText: "", setProperty(k, v) { this[k] = v; }, getPropertyValue(k) { return this[k] ?? ""; } };
      this.value = "";
      this.checked = false;
      this.disabled = false;
      this._textContent = "";
      this.className = "";
    }
    set textContent(v) {
      this._textContent = String(v);
      if (v === "") this.children = [];
    }
    get textContent() { return this._textContent; }
    appendChild(child) { this.children.push(child); return child; }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatch(type, extra = {}) {
      for (const fn of this.listeners.get(type) ?? []) {
        fn({ stopPropagation() {}, preventDefault() {}, ...extra });
      }
    }
    click() { this.dispatch("click"); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
    querySelectorAll(sel) {
      const m = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
      const out = [];
      const walk = (n) => {
        if (m) {
          const val = n.attributes.get(m[1]);
          if (m[2] !== undefined ? val === m[2] : val !== undefined) out.push(n);
        }
        for (const ch of n.children) walk(ch);
      };
      walk(this);
      return out;
    }
  }
  return {
    createElement: (tag) => new FakeEl(tag),
    addEventListener: (t, fn) => listeners.set(t, fn),
  };
}

function makeFakeWin(bg = "#FFFFFF") {
  return {
    closed: false,
    document: {
      documentElement: {
        style: {
          _props: { "--background-color": bg },
          getPropertyValue(k) { return this._props[k] ?? ""; },
          setProperty(k, v) { this._props[k] = v; },
        },
        getAttribute: () => null,
      },
    },
  };
}

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("Hotfix p19: ensureGermanReadyForReader fires onReady exactly ONCE for N concurrent calls and clears callbacks", async () => {
  const { LanguageRuntimeManager } = loadTs(path.join(ROOT, "src/modules/languageRuntime.ts"));
  const { GermanModelManager } = loadTs(
    path.join(ROOT, "src/nlp/german/index.ts"),
  );

  const deferred = makeDeferred();
  let transportCalls = 0;
  const { bytes: rawBytes, sha256: modelSha256 } = loadRawModelBytes();
  const modelManager = new GermanModelManager({
    transport: async () => {
      transportCalls++;
      await deferred.promise;
      return { bytes: rawBytes, compressed: false, transportName: "memory" };
    },
    modelVersion: "test-german-model-v1",
    expectedSha256: modelSha256,
  });

  const pref = makeMemoryPrefStore();
  const langRuntime = new LanguageRuntimeManager({
    prefStore: { getRaw: () => pref.get("lang"), setRaw: (v) => pref.set("lang", v) },
    modelManager,
    readMetadataLanguage: () => "de-DE",
  });

  const reader = { itemID: 101 };
  const win = makeFakeWin("#FFFFFF");
  let readyCalls = 0;
  const cb = () => { readyCalls++; };

  // 3 concurrent requests while German model init is still pending
  const p1 = langRuntime.ensureGermanReadyForReader(reader, cb, win);
  const p2 = langRuntime.ensureGermanReadyForReader(reader, cb, win);
  const p3 = langRuntime.ensureGermanReadyForReader(reader, cb, win);

  assert.equal(transportCalls, 1, "Model transport must load exactly once");
  assert.equal(readyCalls, 0, "Callback must not fire before model resolves");

  deferred.resolve();
  const results = await Promise.all([p1, p2, p3]);
  assert.deepEqual(results, [true, true, true]);
  assert.equal(readyCalls, 1, "onReady callback must fire EXACTLY ONCE (no 3x refresh storm)");

  // Subsequent call after model is already ready must not re-fire stale callbacks
  const p4 = await langRuntime.ensureGermanReadyForReader(reader, cb, win);
  assert.equal(p4, true);
  assert.equal(readyCalls, 1, "Already-ready call must not trigger duplicate onReady");

  langRuntime.disposeAll();
});

test("Hotfix p19: switching language away from German invalidates pending onReady callbacks", async () => {
  const { LanguageRuntimeManager } = loadTs(path.join(ROOT, "src/modules/languageRuntime.ts"));
  const { GermanModelManager } = loadTs(
    path.join(ROOT, "src/nlp/german/index.ts"),
  );

  const deferred = makeDeferred();
  const { bytes: rawBytes, sha256: modelSha256 } = loadRawModelBytes();
  const modelManager = new GermanModelManager({
    transport: async () => {
      await deferred.promise;
      return { bytes: rawBytes, compressed: false, transportName: "memory" };
    },
    modelVersion: "test-german-model-v1",
    expectedSha256: modelSha256,
  });

  const pref = makeMemoryPrefStore();
  const langRuntime = new LanguageRuntimeManager({
    prefStore: { getRaw: () => pref.get("lang"), setRaw: (v) => pref.set("lang", v) },
    modelManager,
    readMetadataLanguage: () => "fr",
  });

  const reader = { itemID: 202 };
  const win = makeFakeWin("#FFFFFF");
  let readyCalls = 0;

  langRuntime.setReaderLanguageMode(reader, "de");
  const initPromise = langRuntime.ensureGermanReadyForReader(
    reader,
    () => { readyCalls++; },
    win,
  );

  // User switches away to English before model finishes loading
  langRuntime.setReaderLanguageMode(reader, "en");
  deferred.resolve();
  const ok = await initPromise;
  assert.equal(ok, false, "Stale German init must return false after switching to English");
  assert.equal(readyCalls, 0, "Stale onReady callback must never fire after switching language");

  langRuntime.disposeAll();
});

test("Hotfix p19: bioPanel tracks live pageAppearance when Dark <-> Light flips while panel stays open", () => {
  const { ThemeRuntimeManager } = loadTs(path.join(ROOT, "src/theme/runtime.ts"));
  const { buildNativeBioPanel } = loadTs(path.join(ROOT, "src/reader/bioPanel.ts"));

  const pref = makeMemoryPrefStore();
  const runtime = new ThemeRuntimeManager(pref);
  runtime.init();

  const viewWin = makeFakeWin("#2E3440"); // Starts DARK
  const reader = {
    itemID: 303,
    tabID: "tab-303",
    _internalReader: { _primaryView: { _iframeWindow: viewWin } },
    _iframeWindow: viewWin,
  };
  const doc = makeFakeDoc();
  let refreshes = 0;

  const panel = buildNativeBioPanel(doc, reader, runtime, "colorfulBionicMultilingual", {
    onApplyAndRefresh: () => { refreshes++; },
    onOpenPreferences: () => {},
  });

  // Page flips from Dark -> Light while panel remains OPEN
  viewWin.document.documentElement.style.setProperty("--background-color", "#FFFFFF");

  // User edits verb color immediately without reopening panel
  const verbPicker = panel.querySelector('[data-cb-picker="verb"]');
  assert.ok(verbPicker, "verb color picker must exist");
  verbPicker.value = "#0000FF";
  verbPicker.dispatch("change");

  assert.equal(refreshes, 1);
  assert.equal(
    runtime.resolveForReader(reader, viewWin, "light").palette.verb,
    "#0000FF",
    "Must write to live LIGHT palette when page flipped from Dark to Light",
  );
  assert.equal(
    runtime.getScopeOverride("item", { itemID: 303 })?.dark?.verb,
    undefined,
    "Must NOT silently write into stale DARK palette",
  );

  // Explicit manual palette toggle MUST still target the explicitly chosen opposite palette
  const darkBtn = panel.querySelector('[data-cb-palette-mode="dark"]');
  assert.ok(darkBtn);
  darkBtn.click();
  const verbPicker2 = panel.querySelector('[data-cb-picker="verb"]');
  verbPicker2.value = "#FF00FF";
  verbPicker2.dispatch("change");

  assert.equal(
    runtime.resolveForReader(reader, viewWin, "dark").palette.verb,
    "#FF00FF",
    "Explicit Dark palette selection must write to dark.verb",
  );
  assert.equal(
    runtime.resolveForReader(reader, viewWin, "light").palette.verb,
    "#0000FF",
    "Manual Dark edit must not overwrite light.verb",
  );
});

test("Hotfix p19: EN/DE color edits, theme switch, Light/Dark, scopes, split view, rapid edits & async DE load preserve zero NLP re-analysis", async () => {
  const { ThemeRuntimeManager } = loadTs(path.join(ROOT, "src/theme/runtime.ts"));
  const { LanguageRuntimeManager } = loadTs(path.join(ROOT, "src/modules/languageRuntime.ts"));
  const { GermanModelManager } = loadTs(
    path.join(ROOT, "src/nlp/german/index.ts"),
  );
  const { PageTextPlanner } = loadTs(path.join(ROOT, "src/reader/pageTextPlanner.ts"));
  const { resolvePdfJsOps } = loadTs(path.join(ROOT, "src/reader/pdfjsAdapter.ts"));
  const { computeBionicGlyphsFromPlan } = loadTs(path.join(ROOT, "src/reader/pdfText.ts"));

  const deferred = makeDeferred();
  const { bytes: rawBytes, sha256: modelSha256 } = loadRawModelBytes();
  const modelManager = new GermanModelManager({
    transport: async () => {
      await deferred.promise;
      return { bytes: rawBytes, compressed: false, transportName: "memory" };
    },
    modelVersion: "test-german-model-v1",
    expectedSha256: modelSha256,
  });

  const pref = makeMemoryPrefStore();
  const cols = new Map([
    ["user:1:COL_A", { libraryID: 1, libraryType: "user", collectionKey: "COL_A", displayName: "DE Papers", parentCollectionKey: null }],
  ]);
  const themeRuntime = new ThemeRuntimeManager(pref, {
    collectionLookup: (libID, libType, ck) => cols.get(`${libType}:${libID}:${ck}`) ?? null,
  });
  themeRuntime.init();

  const langRuntime = new LanguageRuntimeManager({
    prefStore: { getRaw: () => pref.get("lang"), setRaw: (v) => pref.set("lang", v) },
    modelManager,
    readMetadataLanguage: (id) => (id === 1 ? "en-US" : "fr"),
  });

  const makeSplitViews = () => ({ primary: makeFakeWin("#FFFFFF"), secondary: makeFakeWin("#FFFFFF") });
  const viewsDe = makeSplitViews();
  const readerDe = {
    itemID: 2,
    tabID: "tab-de",
    _internalReader: { _primaryView: { _iframeWindow: viewsDe.primary } },
  };
  const syncDe = () => {
    for (const w of [viewsDe.primary, viewsDe.secondary]) {
      themeRuntime.applyToWindow(readerDe, w);
      langRuntime.applyToWindow(readerDe, w);
    }
  };

  // Manual switch to Deutsch -> edit theme/color WHILE German model is still loading
  langRuntime.setReaderLanguageMode(readerDe, "de");
  syncDe();
  assert.equal(viewsDe.primary.__CB_EFFECTIVE_LANGUAGE__, "de");
  assert.equal(viewsDe.primary.__CB_GERMAN_MODEL_READY__, false);

  const loadPromise = langRuntime.ensureGermanReadyForReader(readerDe, syncDe, viewsDe.primary);
  // Rapid edits while loading + collection override + theme switch
  themeRuntime.setManualCollectionContext(readerDe, "user:1:COL_A");
  themeRuntime.setScopeCategoryColor("collection", { contextKey: "user:1:COL_A" }, "light", "noun", "#112233");
  themeRuntime.setScopeThemeId("global", {}, "nord");
  for (const hex of ["#AA0000", "#00AA00", "#0000AA", "#FF0000"]) {
    themeRuntime.setScopeCategoryColor("item", { itemID: 2 }, "light", "noun", hex);
  }
  syncDe();

  deferred.resolve();
  assert.equal(await loadPromise, true);
  syncDe();

  // Both split views reflect final color & theme immediately after async model load
  for (const w of [viewsDe.primary, viewsDe.secondary]) {
    assert.equal(w.__CB_GERMAN_MODEL_READY__, true);
    assert.equal(w.__CB_EFFECTIVE_THEME_ID__, "nord");
    assert.equal(w.__BIONIC_NOUN_HIGHLIGHT_COLOR, "#FF0000");
  }

  // Verify B1 PageTextPlan performs ZERO NLP re-analysis across color/theme/Dark edits
  const ops = resolvePdfJsOps();
  const planner = new PageTextPlanner({ ops, spaceKerningThreshold: -100, tjThresholdMode: "fixed" });
  const glyphs = Array.from("Regierung führt Reform ein.").map((ch) => ({ unicode: ch }));
  const opList = {
    fnArray: [ops.beginText, ops.setFont, ops.setTextMatrix, ops.showText, ops.endText],
    argsArray: [[], ["F1", 12], [1, 0, 0, 1, 72, 700], [glyphs], []],
    lastChunk: true,
  };

  const plan1 = planner.planOperatorList(opList, {
    language: "de",
    germanReady: true,
    germanModelVersion: "test-german-model-v1",
    pageKey: "page:1",
    germanClassifier: (s) => viewsDe.primary.__CB_LANGUAGE_BRIDGE__.classifyGermanSentence(s),
  });
  const stats1 = planner.getStats();
  assert.equal(stats1.coldScans, 1);
  assert.ok(stats1.blocksClassified >= 1);

  // Change color, switch Light -> Dark, switch theme -> re-query plan (must be warm hit!)
  themeRuntime.setScopeCategoryColor("item", { itemID: 2 }, "light", "noun", "#00CC00");
  viewsDe.primary.document.documentElement.style.setProperty("--background-color", "#2E3440");
  themeRuntime.setScopeCategoryColor("item", { itemID: 2 }, "dark", "noun", "#00FFAA");
  themeRuntime.setScopeThemeId("global", {}, "catppuccin");
  syncDe();

  const plan2 = planner.planOperatorList(opList, {
    language: "de",
    germanReady: true,
    germanModelVersion: "test-german-model-v1",
    pageKey: "page:1",
    germanClassifier: (s) => viewsDe.primary.__CB_LANGUAGE_BRIDGE__.classifyGermanSentence(s),
  });
  const stats2 = planner.getStats();
  assert.equal(stats2.coldScans, stats1.coldScans, "Color/theme/Dark edits must NOT trigger cold NLP re-scan");
  assert.equal(stats2.blocksClassified, stats1.blocksClassified, "Color/theme/Dark edits must NOT reclassify blocks");
  assert.equal(stats2.warmHits, stats1.warmHits + 1, "Plan cache must hit warmly");
  assert.equal(viewsDe.primary.__BIONIC_NOUN_HIGHLIGHT_COLOR, "#00FFAA");
  assert.equal(viewsDe.primary.__CB_EFFECTIVE_THEME_ID__, "catppuccin");

  const segs = computeBionicGlyphsFromPlan(glyphs, plan2.opGlyphMaps.get(3), { bionicRatio: 0.5 });
  assert.ok(segs.some((s) => s.isHighlightedNoun), "German noun segment must be preserved");
  assert.ok(segs.some((s) => s.isHighlightedVerb), "German separable verb segment must be preserved");

  langRuntime.disposeAll();
});

test("Hotfix p19: reader.ts coalesces concurrent refreshes, resolves superseded promises, and cleans up subscriptions", () => {
  const src = fs.readFileSync(path.join(ROOT, "src/modules/reader.ts"), "utf8");
  assert.match(src, /function scheduleCoalescedViewerRefresh\(/);
  assert.match(src, /existing\.resolve\(\);/);
  assert.match(src, /clearPendingRefreshTimers\(\);/);
  assert.match(src, /unsubscribeLanguageChange = getLanguageRuntime\(\)\.onDidChange\(/);
  assert.match(src, /unsubscribeLanguageChange\(\);/);
});
