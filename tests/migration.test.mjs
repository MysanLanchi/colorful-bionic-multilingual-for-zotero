import test from "node:test";
import assert from "node:assert/strict";
import { migrateLegacyPrefs } from "../src/utils/migration.ts";

function createMemoryPrefStore({
  defaults = {},
  userValues = {},
  failOnKey = null,
} = {}) {
  const defaultMap = new Map(Object.entries(defaults));
  const userMap = new Map(Object.entries(userValues));
  const writes = [];
  return {
    defaultMap,
    userMap,
    writes,
    get(key) {
      if (userMap.has(key)) return userMap.get(key);
      return defaultMap.get(key);
    },
    prefHasUserValue(key) {
      return userMap.has(key);
    },
    set(key, val) {
      if (failOnKey && key.endsWith(`.${failOnKey}`)) {
        throw new Error(`Simulated write error on ${failOnKey}`);
      }
      writes.push([key, val]);
      userMap.set(key, val);
    },
  };
}

test("Migration: distinguishes default vs user-customized values and protects target user values", () => {
  const store = createMemoryPrefStore({
    defaults: {
      "extensions.colorfulBionic.enableBionicReader": true,
      "extensions.colorfulBionic.opacityContrast": 3,
      "extensions.colorfulBionicMultilingual.enableBionicReader": true,
      "extensions.colorfulBionicMultilingual.opacityContrast": 3,
      "extensions.colorfulBionicMultilingual.verbHighlightColor": "#FF5252",
    },
    userValues: {
      // Legacy user changed opacityContrast -> 5 and verbHighlightColor -> #E53935
      "extensions.colorfulBionic.opacityContrast": 5,
      "extensions.colorfulBionic.verbHighlightColor": "#E53935",
      // Target user ALREADY customized opacityContrast -> 2 (must be PRESERVED!)
      "extensions.colorfulBionicMultilingual.opacityContrast": 2,
    },
  });

  const res = migrateLegacyPrefs(store, "extensions.colorfulBionicMultilingual");
  assert.equal(res.executed, true);
  assert.equal(res.incomplete, false);
  // enableBionicReader was only a default in legacy -> NOT copied
  assert.equal(res.migratedKeys.includes("enableBionicReader"), false);
  // verbHighlightColor was user-set in legacy & only default in target -> MIGRATED
  assert.equal(res.migratedKeys.includes("verbHighlightColor"), true);
  assert.equal(
    store.get("extensions.colorfulBionicMultilingual.verbHighlightColor"),
    "#E53935",
  );
  // opacityContrast was user-set in target -> PRESERVED at 2!
  assert.equal(res.preservedExistingKeys.includes("opacityContrast"), true);
  assert.equal(
    store.get("extensions.colorfulBionicMultilingual.opacityContrast"),
    2,
  );
  // Legacy keys untouched
  assert.equal(
    store.writes.some(([k]) => k.startsWith("extensions.colorfulBionic.")),
    false,
  );
});

test("Migration: non-destructive per-item JSON merge, corrupt legacy skipped, corrupt target preserved", () => {
  const store = createMemoryPrefStore({
    userValues: {
      "extensions.colorfulBionic.highlightData": JSON.stringify({
        "101": { verbs: true, nouns: false },
        "202": { verbs: false, nouns: true },
      }),
      "extensions.colorfulBionicMultilingual.highlightData": JSON.stringify({
        "101": { verbs: false, nouns: true }, // target customization MUST win
      }),
      "extensions.colorfulBionic.colorData": "{bad-legacy-json",
      "extensions.colorfulBionic.bionicTemporaryData": JSON.stringify({
        "303": true,
      }),
      "extensions.colorfulBionicMultilingual.bionicTemporaryData": "{bad-target-json",
    },
  });

  const res = migrateLegacyPrefs(store, "extensions.colorfulBionicMultilingual");
  assert.equal(res.executed, true);
  assert.deepEqual(res.mergedJsonKeys, ["highlightData"]);
  assert.deepEqual(res.skippedKeys, ["colorData"]);
  assert.equal(res.preservedExistingKeys.includes("highlightData"), true);
  assert.equal(res.preservedExistingKeys.includes("bionicTemporaryData"), true);

  const merged = JSON.parse(
    store.get("extensions.colorfulBionicMultilingual.highlightData"),
  );
  assert.deepEqual(merged["101"], { verbs: false, nouns: true }); // target won
  assert.deepEqual(merged["202"], { verbs: false, nouns: true }); // legacy backfilled
  // Corrupt target JSON left intact (never overwritten)
  assert.equal(
    store.get("extensions.colorfulBionicMultilingual.bionicTemporaryData"),
    "{bad-target-json",
  );
});

test("Migration: interrupted partial migration leaves marker unset and resumes cleanly", () => {
  const store = createMemoryPrefStore({
    userValues: {
      "extensions.colorfulBionic.enableBionicReader": false,
      "extensions.colorfulBionic.opacityContrast": 4,
      "extensions.colorfulBionic.verbHighlightColor": "#E53935",
    },
    failOnKey: "opacityContrast",
  });

  const first = migrateLegacyPrefs(store, "extensions.colorfulBionicMultilingual");
  assert.equal(first.executed, true);
  assert.equal(first.incomplete, true);
  assert.equal(first.errorKeys.length, 1);
  assert.equal(first.errorKeys[0].key, "opacityContrast");
  assert.equal(
    store.get("extensions.colorfulBionicMultilingual.migrationCompleted"),
    undefined,
  );
  assert.equal(
    store.get("extensions.colorfulBionicMultilingual.enableBionicReader"),
    false,
  );
  assert.equal(
    store.get("extensions.colorfulBionicMultilingual.verbHighlightColor"),
    "#E53935",
  );

  // Resume once transient write error is resolved
  const storeResumed = createMemoryPrefStore({
    userValues: Object.fromEntries(store.userMap.entries()),
  });
  const second = migrateLegacyPrefs(
    storeResumed,
    "extensions.colorfulBionicMultilingual",
  );
  assert.equal(second.executed, true);
  assert.equal(second.incomplete, false);
  assert.deepEqual(second.migratedKeys, ["opacityContrast"]);
  assert.equal(
    second.preservedExistingKeys.includes("enableBionicReader"),
    true,
  );
  assert.equal(
    second.preservedExistingKeys.includes("verbHighlightColor"),
    true,
  );
  assert.equal(
    storeResumed.get("extensions.colorfulBionicMultilingual.migrationCompleted"),
    true,
  );

  // Third run is a strict no-op
  const third = migrateLegacyPrefs(
    storeResumed,
    "extensions.colorfulBionicMultilingual",
  );
  assert.equal(third.executed, false);
  assert.equal(third.incomplete, false);
});
