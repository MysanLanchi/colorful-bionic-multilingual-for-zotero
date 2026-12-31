/**
 * Phase 6B — Deterministic Public Release Candidate XPI Builder (Pure AGPL-3.0 + MIT)
 *
 * 1. Resolves deterministic `SOURCE_DATE_EPOCH` (env override or `git log -1 --format=%ct`).
 * 2. Runs `npm run build` (`tsc --noEmit && zotero-plugin build`) with `__CB_ENABLE_TEST_HOOKS__=false`.
 * 3. Verifies zero forbidden model weights, corpora, or credentials exist inside `build/addon/`.
 * 4. Packs `build/colorful-bionic-multilingual-<version>.xpi` deterministically (sorted entry
 *    order, normalized UTC mtime = SOURCE_DATE_EPOCH, `-X` stripped extra attrs).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, execSync } from "node:child_process";

const REPO = path.resolve(".");
const PKG = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));

function resolveSourceDateEpoch() {
  if (process.env.SOURCE_DATE_EPOCH && /^\d+$/.test(process.env.SOURCE_DATE_EPOCH)) {
    return Number(process.env.SOURCE_DATE_EPOCH);
  }
  try {
    const out = execFileSync("git", ["log", "-1", "--format=%ct"], {
      cwd: REPO,
      encoding: "utf8",
    }).trim();
    if (/^\d+$/.test(out)) return Number(out);
  } catch {
    // Fallback for git-archive snapshots without .git directory
  }
  return 1798668000;
}

function collectSortedFiles(dir, base = dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...collectSortedFiles(full, base));
    } else if (ent.isFile()) {
      out.push(path.relative(base, full).split(path.sep).join("/"));
    }
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function packDeterministicZip(sourceDir, outZipPath, epochSeconds) {
  const files = collectSortedFiles(sourceDir);
  const dt = new Date(epochSeconds * 1000);
  for (const rel of files) {
    const full = path.join(sourceDir, rel);
    fs.utimesSync(full, dt, dt);
  }
  fs.rmSync(outZipPath, { force: true });
  execFileSync("zip", ["-q", "-X", "-9", "-@", outZipPath], {
    cwd: sourceDir,
    input: files.join("\n") + "\n",
    env: { ...process.env, TZ: "UTC" },
  });
  return files;
}

const sourceDateEpoch = resolveSourceDateEpoch();
const buildEnv = {
  ...process.env,
  SOURCE_DATE_EPOCH: String(sourceDateEpoch),
  TZ: "UTC",
};

// 1. Preserve any existing versioned XPIs in `build/` (zotero-plugin build wipes `build/`),
//    then run pure-AGPL build (with deterministic SOURCE_DATE_EPOCH and __CB_ENABLE_TEST_HOOKS__=false)
const buildDir = path.join(REPO, "build");
const buildAddonDir = path.join(buildDir, "addon");
const xpiName = `colorful-bionic-multilingual-${PKG.version}.xpi`;
const preserveTmp = fs.mkdtempSync(path.join(os.tmpdir(), "cb-preserve-xpis-"));
const preservedNames = [];
if (fs.existsSync(buildDir)) {
  for (const name of fs.readdirSync(buildDir)) {
    if (
      name.endsWith(".xpi") &&
      name !== xpiName &&
      name !== "colorful-bionic-multilingual.xpi"
    ) {
      fs.copyFileSync(path.join(buildDir, name), path.join(preserveTmp, name));
      preservedNames.push(name);
    }
  }
}
try {
  fs.rmSync(buildAddonDir, { recursive: true, force: true });
  execSync("npm run build", { cwd: REPO, env: buildEnv, stdio: "inherit" });
} finally {
  fs.mkdirSync(buildDir, { recursive: true });
  for (const name of preservedNames) {
    fs.copyFileSync(path.join(preserveTmp, name), path.join(buildDir, name));
  }
  fs.rmSync(preserveTmp, { recursive: true, force: true });
}

// 2. Copy required project & third-party license/notice files into `build/addon/`
const REQUIRED_LICENSE_FILES = [
  "LICENSE",
  "NOTICE.md",
  "COPYRIGHT.md",
  "THIRD_PARTY_LICENSES.md",
];
const GENERIC_SENSITIVE_PATTERN =
  /(\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\\Users\\|BEGIN (?:OPENSSH|RSA|EC|DSA) PRIVATE KEY|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]+)/i;

for (const filename of REQUIRED_LICENSE_FILES) {
  const srcPath = path.join(REPO, filename);
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Required license/notice file missing: ${filename}`);
  }
  const content = fs.readFileSync(srcPath, "utf8");
  if (!content.trim()) {
    throw new Error(`Required license/notice file is empty: ${filename}`);
  }
  if (GENERIC_SENSITIVE_PATTERN.test(content)) {
    throw new Error(`License/notice file contains prohibited local path or credential pattern: ${filename}`);
  }
  fs.copyFileSync(srcPath, path.join(buildAddonDir, filename));
}

// 3. Validate compiled `build/addon/manifest.json` Zotero 10 required fields
const builtManifestPath = path.join(buildAddonDir, "manifest.json");
const builtManifestRaw = fs.readFileSync(builtManifestPath, "utf8");
if (/__[a-zA-Z]+__/.test(builtManifestRaw)) {
  throw new Error("Compiled manifest.json contains unreplaced template placeholder");
}
const builtManifest = JSON.parse(builtManifestRaw);
const zoteroApp = builtManifest?.applications?.zotero;
const geckoApp = builtManifest?.applications?.gecko;
if (builtManifest.manifest_version !== 2) {
  throw new Error(`Expected manifest_version 2, got ${builtManifest.manifest_version}`);
}
if (!zoteroApp?.id || zoteroApp.id !== PKG.config.addonID) {
  throw new Error(`Invalid applications.zotero.id: ${zoteroApp?.id}`);
}
if (typeof zoteroApp.update_url !== "string" || !zoteroApp.update_url.startsWith("https://")) {
  throw new Error(`Missing or non-HTTPS applications.zotero.update_url: ${zoteroApp?.update_url}`);
}
if (!zoteroApp.strict_min_version || !zoteroApp.strict_max_version) {
  throw new Error("Missing applications.zotero strict_min_version or strict_max_version");
}
if (!geckoApp?.id || geckoApp.id !== PKG.config.addonID || !geckoApp.strict_min_version) {
  throw new Error("Invalid applications.gecko section in compiled manifest.json");
}

// 4. Enforce strict zero-forbidden-asset boundary & explicit XPI file allowlist inside `build/addon/`
fs.rmSync(path.join(buildAddonDir, "models"), { recursive: true, force: true });

const ref = PKG.config.addonRef;
const ALLOWED_XPI_FILES = new Set([
  "COPYRIGHT.md",
  "LICENSE",
  "NOTICE.md",
  "THIRD_PARTY_LICENSES.md",
  "bootstrap.js",
  "chrome/content/icons/favicon.svg",
  "chrome/content/preferences.css",
  "chrome/content/preferences.xhtml",
  `chrome/content/scripts/${ref}.js`,
  "chrome/content/scripts/preferences.js",
  "chrome/content/scripts/reader/pdf.js",
  `locale/en-US/${ref}-addon.ftl`,
  `locale/en-US/${ref}-mainWindow.ftl`,
  `locale/en-US/${ref}-preferences.ftl`,
  `locale/zh-CN/${ref}-addon.ftl`,
  `locale/zh-CN/${ref}-mainWindow.ftl`,
  `locale/zh-CN/${ref}-preferences.ftl`,
  "manifest.json",
  "prefs.js",
]);

const packedFiles = collectSortedFiles(buildAddonDir);
const forbidden = packedFiles.filter(
  (f) =>
    f.startsWith("models/") ||
    f.endsWith(".gz") ||
    f.endsWith(".conllu") ||
    f.endsWith(".model.json"),
);
if (forbidden.length > 0) {
  throw new Error(
    `Public XPI contains forbidden model/corpus files: ${forbidden.join(", ")}`,
  );
}
const unexpected = packedFiles.filter((f) => !ALLOWED_XPI_FILES.has(f));
if (unexpected.length > 0) {
  throw new Error(
    `Public XPI contains unexpected files outside allowlist: ${unexpected.join(", ")}`,
  );
}
const missing = Array.from(ALLOWED_XPI_FILES).filter((f) => !packedFiles.includes(f));
if (missing.length > 0) {
  throw new Error(
    `Public XPI is missing required allowlisted files: ${missing.join(", ")}`,
  );
}

// 3. Pack deterministic Public Candidate XPI
const xpiPath = path.join(buildDir, xpiName);
packDeterministicZip(buildAddonDir, xpiPath, sourceDateEpoch);

const xpiBytes = fs.readFileSync(xpiPath);
const xpiSha = crypto.createHash("sha256").update(xpiBytes).digest("hex");

console.log(
  JSON.stringify(
    {
      edition: "public-multilingual-agpl-mit",
      version: PKG.version,
      sourceDateEpoch,
      buildTimeIso: new Date(sourceDateEpoch * 1000).toISOString(),
      xpiPath,
      xpiBytes: xpiBytes.byteLength,
      xpiSha256: xpiSha,
      internalFileCount: packedFiles.length,
      includedLicenseFiles: REQUIRED_LICENSE_FILES,
      defaultGermanEngine: "de-compromise@0.2.0",
      containsPrivateGermanWeights: false,
      licenseStatus: "AGPL-3.0-or-later + MIT (de-compromise, compromise, zotero-plugin-toolkit)",
    },
    null,
    2,
  ),
);
