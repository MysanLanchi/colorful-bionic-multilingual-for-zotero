/**
 * Phase 6B-R2 — Zotero 10 Manifest Required Fields Regression Suite
 *
 * Ensures Zotero 10.x mandatory manifest fields (especially `applications.zotero.update_url`,
 * which Zotero 10 rejects with `Reading manifest: applications.zotero.update_url not provided`
 * when absent) are present and valid in both source template and compiled XPI output,
 * while maintaining the Manual update policy via RFC 6761 `.invalid` non-resolvable TLD.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";

const REPO = path.resolve(".");
const PKG = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));

const EXPECTED_UPDATE_URL = "https://colorful-bionic-multilingual.invalid/update.json";

function assertValidZotero10Manifest(manifest, { allowTemplateTokens }) {
  assert.equal(manifest.manifest_version, 2);
  assert.ok(typeof manifest.name === "string" && manifest.name.length > 0);
  assert.ok(typeof manifest.version === "string" && manifest.version.length > 0);
  assert.ok(typeof manifest.description === "string" && manifest.description.length > 0);
  assert.ok(typeof manifest.author === "string" && manifest.author.length > 0);

  const zotero = manifest.applications?.zotero;
  const gecko = manifest.applications?.gecko;
  assert.ok(zotero && typeof zotero === "object", "applications.zotero must be present");
  assert.ok(gecko && typeof gecko === "object", "applications.gecko must be present");

  // Zotero 10 mandatory `update_url` check
  assert.equal(typeof zotero.update_url, "string", "applications.zotero.update_url must be a string");
  assert.equal(zotero.update_url, EXPECTED_UPDATE_URL);
  const parsed = new URL(zotero.update_url);
  assert.equal(parsed.protocol, "https:", "update_url must use https:");
  assert.ok(
    parsed.hostname.endsWith(".invalid"),
    "Manual-update placeholder must use RFC 6761 reserved .invalid TLD (zero remote servers)",
  );
  assert.equal(zotero.update_url.includes("personal"), false);

  assert.equal(zotero.strict_min_version, "10.0");
  assert.equal(zotero.strict_max_version, "11.*");
  assert.equal(gecko.strict_min_version, "140");

  if (!allowTemplateTokens) {
    const serialized = JSON.stringify(manifest);
    assert.equal(/__[a-zA-Z]+__/.test(serialized), false, "No unreplaced template tokens allowed");
    assert.equal(manifest.name, PKG.config.addonName);
    assert.equal(manifest.version, PKG.version);
    assert.equal(zotero.id, PKG.config.addonID);
    assert.equal(gecko.id, PKG.config.addonID);
  }
}

test("Phase 6B-R2 [1]: addon/manifest.json template satisfies Zotero 10 required fields", () => {
  const srcManifest = JSON.parse(fs.readFileSync(path.join(REPO, "addon/manifest.json"), "utf8"));
  assertValidZotero10Manifest(srcManifest, { allowTemplateTokens: true });
});

test("Phase 6B-R2 [2]: compiled build/addon/manifest.json & XPI manifest.json satisfy Zotero 10 required fields", () => {
  const builtPath = path.join(REPO, "build/addon/manifest.json");
  assert.ok(fs.existsSync(builtPath), "Run `npm run build` before `npm test`");
  const builtManifest = JSON.parse(fs.readFileSync(builtPath, "utf8"));
  assertValidZotero10Manifest(builtManifest, { allowTemplateTokens: false });

  const xpiPath = path.join(REPO, `build/colorful-bionic-multilingual-${PKG.version}.xpi`);
  if (fs.existsSync(xpiPath)) {
    const rawXpiManifest = execFileSync("unzip", ["-p", xpiPath, "manifest.json"], {
      encoding: "utf8",
    });
    const xpiManifest = JSON.parse(rawXpiManifest);
    assertValidZotero10Manifest(xpiManifest, { allowTemplateTokens: false });
  }
});
