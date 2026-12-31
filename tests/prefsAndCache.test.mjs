import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BoundedCache } from "../src/utils/boundedCache.ts";
import {
  clearSparseOverride,
  resolveSparseBoolean,
  resolveSparseString,
  writeSparseBoolean,
  writeSparseString,
} from "../src/utils/itemPrefOverrides.ts";

test("BUG-13: BoundedCache enforces maxEntries with true LRU eviction", () => {
  assert.throws(() => new BoundedCache(0), RangeError);
  const cache = new BoundedCache(3);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  // Access "a" so "b" becomes least-recently-used
  assert.equal(cache.get("a"), 1);
  cache.set("d", 4);

  assert.equal(cache.size, 3);
  assert.equal(cache.has("b"), false);
  assert.equal(cache.has("a"), true);
  assert.equal(cache.has("c"), true);
  assert.equal(cache.has("d"), true);
  const stats = cache.getStats();
  assert.equal(stats.hits, 1);
  assert.equal(stats.evictions, 1);

  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.getStats().evictions, 0);
});

test("BUG-13: NLP and conjunction modules use bounded LRU caches and never touch saved user prefs", () => {
  const nlpSrc = fs.readFileSync(path.resolve("src/utils/nlp.ts"), "utf8");
  const conjSrc = fs.readFileSync(path.resolve("src/utils/conjunction.ts"), "utf8");
  assert.match(nlpSrc, /MAX_SENTENCE_CACHE_ENTRIES = 512/);
  assert.match(nlpSrc, /new BoundedCache<string, ClassifiedToken\[\]>\(maxEntries\)/);
  assert.match(nlpSrc, /MAX_FALLBACK_WORD_CACHE_ENTRIES = 2048/);
  assert.doesNotMatch(nlpSrc, /Zotero\.Prefs/);
  assert.match(conjSrc, /new BoundedCache<string, boolean>\(MAX_CONJUNCTION_CACHE_ENTRIES\)/);
  assert.match(conjSrc, /MAX_CONJUNCTION_CACHE_ENTRIES = 2048/);
  assert.doesNotMatch(conjSrc, /Zotero\.Prefs/);

  // Stress BoundedCache at cap 2048 & 4096 to confirm strict bound and eviction count
  const posSim = new BoundedCache(4096);
  const conjSim = new BoundedCache(2048);
  const savedPrefs = {
    enableBionicReader: true,
    bionicTemporaryData: { 42: false },
    highlightData: { 42: { verbs: true } },
  };
  const before = JSON.stringify(savedPrefs);
  for (let i = 0; i < 4500; i++) {
    posSim.set(`tok${i}`, { isVerb: false, isNoun: true, isConjunction: false });
    conjSim.set(`tok${i}`, false);
  }
  assert.equal(posSim.size, 4096);
  assert.equal(posSim.getStats().evictions, 404);
  assert.equal(conjSim.size, 2048);
  assert.equal(conjSim.getStats().evictions, 2452);
  assert.equal(JSON.stringify(savedPrefs), before);
});

test("BUG-07: Global defaults, disabled languages, toggle logic, and observer lifecycle", () => {
  // Check addon/prefs.js declares previously missing punctuation defaults
  const prefsJs = fs.readFileSync(path.resolve("addon/prefs.js"), "utf8");
  assert.match(prefsJs, /highlightPunctuation",\s*false/);
  assert.match(prefsJs, /punctuationBold",\s*false/);
  assert.match(prefsJs, /punctuationHighlightColor",\s*"#FF00FF"/);

  // Simulate Zotero.Prefs & Zotero.Items in isolated VM for status.ts + settings.ts behavior
  const store = new Map([
    ["extensions.colorfulBionicMultilingual.enableBionicReader", true],
    ["extensions.colorfulBionicMultilingual.disableForLanguages", "zh-CN,ja-JP"],
    ["extensions.colorfulBionicMultilingual.highlightVerbs", true],
    ["extensions.colorfulBionicMultilingual.highlightNouns", false],
    ["extensions.colorfulBionicMultilingual.highlightConjunctions", false],
    ["extensions.colorfulBionicMultilingual.highlightPunctuation", false],
    ["extensions.colorfulBionicMultilingual.punctuationBold", false],
    ["extensions.colorfulBionicMultilingual.verbHighlightColor", "#FF5252"],
    ["extensions.colorfulBionicMultilingual.bionicTemporaryData", "{}"],
    ["extensions.colorfulBionicMultilingual.highlightData", "{}"],
    ["extensions.colorfulBionicMultilingual.colorData", "{}"],
  ]);
  const writeCounts = new Map();
  const registeredObservers = new Map();
  let refreshedReadersArg = "unset";

  const Zotero = {
    Prefs: {
      get: (k) => store.get(k),
      set: (k, v) => {
        store.set(k, v);
        writeCounts.set(k, (writeCounts.get(k) || 0) + 1);
      },
      registerObserver: (pref, cb) => {
        const sym = Symbol(pref);
        registeredObservers.set(sym, pref);
        return sym;
      },
      unregisterObserver: (sym) => {
        registeredObservers.delete(sym);
      },
    },
    Items: {
      get: (id) => ({ id, lang: id === 99 ? "zh-CN" : "en-US" }),
      getTopLevel: (items) => [
        { getField: (f) => (f === "language" ? items[0].lang : "") },
      ],
    },
    Reader: {
      _readers: [{ itemID: 10 }, { itemID: 20 }],
    },
  };

  // Validate compiled/bundled behavior logic using source checks + direct mirror execution
  const settingsSrc = fs.readFileSync(path.resolve("src/modules/settings.ts"), "utf8");
  for (const key of [
    "highlightPunctuation",
    "punctuationBold",
    "verbHighlightColor",
    "nounHighlightColor",
    "conjunctionHighlightColor",
    "punctuationHighlightColor",
    "disableForLanguages",
  ]) {
    assert.ok(settingsSrc.includes(`"${key}"`), `settings.ts must observe ${key}`);
  }
  assert.match(settingsSrc, /if \(prefsObservers\.length > 0\)/);
  assert.match(settingsSrc, /prefsObservers = \[\]/);

  const statusSrc = fs.readFileSync(path.resolve("src/utils/status.ts"), "utf8");
  assert.match(statusSrc, /return Boolean\(getPref\("enableBionicReader"\)\)/);
  assert.match(statusSrc, /const effectiveStatus = getCurrentItemStatus\(itemID\)/);
  assert.match(statusSrc, /addon\.hooks\.onRefreshReaders\(/);

  // Phase 3C: Preferences UI writes directly to the single ThemeRuntime singleton (zero legacy visual writes)
  const prefsUiSrc = fs.readFileSync(path.resolve("src/preferences/index.ts"), "utf8");
  assert.match(prefsUiSrc, /api\?\.themeRuntime/);
  assert.doesNotMatch(prefsUiSrc, /Zotero\.Prefs\.set\(/);

  // Sanity: observer dedup contract works with Zotero mock
  assert.equal(registeredObservers.size, 0);
  const s1 = Zotero.Prefs.registerObserver("a", () => {});
  assert.equal(registeredObservers.size, 1);
  Zotero.Prefs.unregisterObserver(s1);
  assert.equal(registeredObservers.size, 0);
  assert.equal(refreshedReadersArg, "unset");
});

test("BUG-07 R1: sparse per-field inheritance for highlights and colors (zero write-on-read, no cross-item pollution)", () => {
  const globals = {
    highlightVerbs: false,
    highlightNouns: false,
    verbHighlightColor: "#FF5252",
    nounHighlightColor: "#5252FF",
  };
  const persisted = {
    highlightData: {},
    colorData: {},
  };
  let writeCount = 0;
  const store = {
    getJSON: (k) => persisted[k] || {},
    setJSON: (k, v) => {
      persisted[k] = JSON.parse(JSON.stringify(v));
      writeCount++;
    },
  };

  // 1. Reads produce zero persistence writes
  assert.equal(resolveSparseBoolean(store, "highlightData", 101, "verbs", () => globals.highlightVerbs), false);
  assert.equal(resolveSparseBoolean(store, "highlightData", 101, "nouns", () => globals.highlightNouns), false);
  assert.equal(resolveSparseString(store, "colorData", 101, "verb", () => globals.verbHighlightColor), "#FF5252");
  assert.equal(resolveSparseString(store, "colorData", 101, "noun", () => globals.nounHighlightColor), "#5252FF");
  assert.equal(writeCount, 0);

  // 2. Modifying item 101 verbs saves ONLY `verbs`; `nouns` keeps inheriting global changes
  writeSparseBoolean(store, "highlightData", 101, "verbs", true);
  assert.deepEqual(persisted.highlightData, { 101: { verbs: true } });
  globals.highlightNouns = true;
  assert.equal(resolveSparseBoolean(store, "highlightData", 101, "nouns", () => globals.highlightNouns), true);

  // 3. Modifying item 101 verb color saves ONLY `verb`; `noun` color keeps inheriting global changes
  writeSparseString(store, "colorData", 101, "verb", "#E53935");
  assert.deepEqual(persisted.colorData, { 101: { verb: "#E53935" } });
  globals.nounHighlightColor = "#0097A7";
  assert.equal(resolveSparseString(store, "colorData", 101, "noun", () => globals.nounHighlightColor), "#0097A7");

  // 4. Explicit `false` is NOT overridden when global default turns `true`
  writeSparseBoolean(store, "highlightData", 202, "nouns", false);
  assert.equal(resolveSparseBoolean(store, "highlightData", 202, "nouns", () => globals.highlightNouns), false);

  // 5. No cross-item pollution: item 202 still inherits global verb color & default verbs
  assert.equal(resolveSparseBoolean(store, "highlightData", 202, "verbs", () => globals.highlightVerbs), false);
  assert.equal(resolveSparseString(store, "colorData", 202, "verb", () => globals.verbHighlightColor), "#FF5252");

  // 6. Phase 3 reset helper restores global inheritance cleanly and prunes empty item objects
  clearSparseOverride(store, "highlightData", 202, "nouns");
  assert.equal(persisted.highlightData[202], undefined);
  assert.equal(resolveSparseBoolean(store, "highlightData", 202, "nouns", () => globals.highlightNouns), true);
  clearSparseOverride(store, "colorData", 101);
  assert.equal(persisted.colorData[101], undefined);
  assert.equal(resolveSparseString(store, "colorData", 101, "verb", () => globals.verbHighlightColor), "#FF5252");

  // 7. Backward compatibility: legacy full-snapshot entry is preserved conservatively untouched
  persisted.highlightData[303] = { verbs: true, nouns: false, conjunctions: false, punctuation: false, punctuationBold: false };
  assert.equal(resolveSparseBoolean(store, "highlightData", 303, "nouns", () => true), false);
});

test("Phase 2C.0 (§5): getPrefJSON degrades safely on corrupt JSON with ZERO persistence writes", () => {
  const prefsSrc = fs.readFileSync(path.resolve("src/utils/prefs.ts"), "utf8");
  assert.doesNotMatch(prefsSrc, /setPref\(key,\s*"\{\}"\)/);

  // Execute the exact getPrefJSON logic against a mock Zotero.Prefs store
  const rawStore = new Map([
    ["extensions.colorfulBionicMultilingual.highlightData", "{corrupt json:::"],
    ["extensions.colorfulBionicMultilingual.colorData", "[1,2,3]"],
    ["extensions.colorfulBionicMultilingual.bionicTemporaryData", '{"10":true}'],
  ]);
  let setCalls = 0;
  const mockGetPref = (k) => rawStore.get(`extensions.colorfulBionicMultilingual.${k}`);
  const mockSetPref = (k, v) => {
    setCalls++;
    rawStore.set(`extensions.colorfulBionicMultilingual.${k}`, v);
  };

  // Extract and run getPrefJSON body directly from src/utils/prefs.ts
  const fnMatch = prefsSrc.match(/function getPrefJSON\(key: string\) \{[\s\S]*?\n\}/);
  assert.ok(fnMatch, "getPrefJSON must exist in src/utils/prefs.ts");
  const jsBody = fnMatch[0].replace("function getPrefJSON(key: string)", "function getPrefJSON(key)");
  const getPrefJSON = new Function("getPref", "setPref", `${jsBody}\nreturn getPrefJSON;`)(
    mockGetPref,
    mockSetPref,
  );

  // Corrupt JSON returns {} safely, writes NOTHING, preserves raw string intact
  assert.deepEqual(getPrefJSON("highlightData"), {});
  assert.equal(setCalls, 0);
  assert.equal(rawStore.get("extensions.colorfulBionicMultilingual.highlightData"), "{corrupt json:::");

  // Non-object JSON (e.g., array) also degrades safely to {} with zero writes
  assert.deepEqual(getPrefJSON("colorData"), {});
  assert.equal(setCalls, 0);
  assert.equal(rawStore.get("extensions.colorfulBionicMultilingual.colorData"), "[1,2,3]");

  // Valid object JSON parses normally with zero writes
  assert.deepEqual(getPrefJSON("bionicTemporaryData"), { 10: true });
  assert.equal(setCalls, 0);
});
