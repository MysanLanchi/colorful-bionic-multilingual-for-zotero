/**
 * Zotero 10 / 11 Dual-Version Compatibility Regression Suite
 *
 * Verifies:
 *   1. `addon/bootstrap.js` normalizes `rootURI` trailing slash and uses
 *      `Services.scriptloader.loadSubScriptWithOptions(url, { target, allowUnsafeURL: true })`
 *      on Gecko 153 / Zotero 11 (Mozilla Bug 1974213), falling back to `loadSubScript`
 *      when unavailable (Gecko 140 / Zotero 10).
 *   2. `src/modules/menu.ts` prefers `context.menuElem?.ownerDocument?.defaultView?.Zotero_Tabs?.selectedID`
 *      before `Zotero.getMainWindow()?.Zotero_Tabs?.selectedID` (avoids removed `ownerGlobal`
 *      and resolves the correct active tab across multi-window Zotero 11 sessions).
 *   3. `addon/manifest.json` declares `strict_min_version: "10.0"`, `strict_max_version: "11.*"`,
 *      and Gecko `>= 140` while preserving public identity and manual RFC 6761 `update_url`.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

const REPO = path.resolve(".");
const PKG = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));

function runBootstrapStartup({ rootURI, withOptions }) {
  const bootstrapSrc = fs
    .readFileSync(path.join(REPO, "addon/bootstrap.js"), "utf8")
    .replaceAll("__addonRef__", PKG.config.addonRef)
    .replaceAll("__addonInstance__", PKG.config.addonInstance);

  const calls = {
    registeredChrome: null,
    loadSubScriptWithOptions: [],
    loadSubScript: [],
    onStartupCalls: 0,
  };

  const scriptloader = {
    loadSubScript(url, target) {
      calls.loadSubScript.push({ url, target });
    },
  };
  if (withOptions) {
    scriptloader.loadSubScriptWithOptions = function (url, opts) {
      calls.loadSubScriptWithOptions.push({ url, opts });
    };
  }

  const sandbox = {
    console,
    APP_SHUTDOWN: 2,
    Components: {
      classes: {
        "@mozilla.org/addons/addon-manager-startup;1": {
          getService() {
            return {
              registerChrome(manifestURI, entries) {
                calls.registeredChrome = { manifestURI, entries };
                return { destruct() {} };
              },
            };
          },
        },
      },
      interfaces: { amIAddonManagerStartup: {} },
    },
    Services: {
      io: { newURI: (spec) => ({ spec }) },
      scriptloader,
    },
    Zotero: {
      initializationPromise: Promise.resolve(),
      [PKG.config.addonInstance]: {
        hooks: {
          onStartup() {
            calls.onStartupCalls++;
          },
        },
      },
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(bootstrapSrc, sandbox, { filename: "bootstrap.js" });
  return sandbox
    .startup({ id: PKG.config.addonID, version: PKG.version, rootURI }, 1)
    .then(() => calls);
}

function loadMenuModule(mockZotero) {
  const source = fs.readFileSync(path.join(REPO, "src/modules/menu.ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });

  let capturedConfig = null;
  const mockRuntime = {
    init() {},
    resolveGlobal: () => ({ masterEnabled: true }),
    resolveForReader: (reader) => ({ masterEnabled: Boolean(reader._enabled) }),
    setScopeMasterEnabled() {},
  };

  const sandbox = {
    exports: {},
    module: { exports: {} },
    require(specifier) {
      if (specifier === "../theme/runtime") {
        return { getThemeRuntime: () => mockRuntime };
      }
      throw new Error(`Unexpected require in menu.ts test: ${specifier}`);
    },
    addon: {
      data: { config: PKG.config },
      hooks: { onRefreshReaders() {} },
    },
    Zotero: {
      ...mockZotero,
      MenuManager: {
        registerMenu(cfg) {
          capturedConfig = cfg;
          return cfg.menuID;
        },
        unregisterMenu() {},
      },
    },
  };
  sandbox.exports = sandbox.module.exports;

  vm.createContext(sandbox);
  vm.runInContext(outputText, sandbox, { filename: "menu.js" });
  sandbox.module.exports.initMenus();
  assert.ok(capturedConfig, "initMenus must register menu with MenuManager");
  return capturedConfig;
}

test("Zotero 11 compat [1]: bootstrap.js uses loadSubScriptWithOptions with allowUnsafeURL and normalizes rootURI", async () => {
  const expectedURL = `jar:file:///tmp/addon.xpi!/chrome/content/scripts/${PKG.config.addonRef}.js`;

  for (const rootURI of ["jar:file:///tmp/addon.xpi!", "jar:file:///tmp/addon.xpi!/"]) {
    const calls = await runBootstrapStartup({ rootURI, withOptions: true });
    assert.equal(calls.loadSubScriptWithOptions.length, 1);
    assert.equal(calls.loadSubScript.length, 0);
    assert.equal(calls.loadSubScriptWithOptions[0].url, expectedURL);
    assert.equal(calls.loadSubScriptWithOptions[0].opts.allowUnsafeURL, true);
    assert.equal(
      calls.loadSubScriptWithOptions[0].opts.target._globalThis,
      calls.loadSubScriptWithOptions[0].opts.target,
    );
    assert.equal(calls.onStartupCalls, 1);
  }
});

test("Zotero 10 compat [2]: bootstrap.js falls back to loadSubScript when loadSubScriptWithOptions is absent", async () => {
  const expectedURL = `jar:file:///tmp/addon.xpi!/chrome/content/scripts/${PKG.config.addonRef}.js`;
  const calls = await runBootstrapStartup({
    rootURI: "jar:file:///tmp/addon.xpi!",
    withOptions: false,
  });
  assert.equal(calls.loadSubScriptWithOptions.length, 0);
  assert.equal(calls.loadSubScript.length, 1);
  assert.equal(calls.loadSubScript[0].url, expectedURL);
  assert.equal(calls.onStartupCalls, 1);
});

test("Zotero 11 compat [3]: menu.ts prefers ownerDocument.defaultView.Zotero_Tabs.selectedID for multi-window targeting", () => {
  const readers = [
    { tabID: "tab-main", itemID: 10, type: "pdf", _enabled: false },
    { tabID: "tab-secondary", itemID: 10, type: "pdf", _enabled: true },
  ];
  const cfg = loadMenuModule({
    getMainWindow: () => ({ Zotero_Tabs: { selectedID: "tab-main" } }),
    Reader: { _readers: readers },
  });

  const currentItemEntry = cfg.menus.find((m) =>
    String(m.l10nID || "").endsWith("-menu-enableBionicForCurrentItem"),
  );
  assert.ok(currentItemEntry, "enableBionicForCurrentItem menuitem must exist");

  // Secondary window context (no ownerGlobal — only ownerDocument.defaultView)
  const secondaryAttrs = new Map();
  currentItemEntry.onShowing(
    {},
    {
      items: [{ id: 10 }],
      setVisible() {
        throw new Error("Should not hide valid reader target");
      },
      menuElem: {
        ownerDocument: {
          defaultView: { Zotero_Tabs: { selectedID: "tab-secondary" } },
        },
        setAttribute: (k, v) => secondaryAttrs.set(k, v),
        removeAttribute: (k) => secondaryAttrs.delete(k),
      },
    },
  );
  assert.equal(secondaryAttrs.get("type"), "checkbox");
  assert.equal(secondaryAttrs.get("checked"), "true");

  // Fallback to Zotero.getMainWindow() when ownerDocument.defaultView lacks Zotero_Tabs
  const mainAttrs = new Map();
  currentItemEntry.onShowing(
    {},
    {
      items: [{ id: 10 }],
      setVisible() {
        throw new Error("Should not hide valid reader target");
      },
      menuElem: {
        ownerDocument: { defaultView: {} },
        setAttribute: (k, v) => mainAttrs.set(k, v),
        removeAttribute: (k) => mainAttrs.delete(k),
      },
    },
  );
  assert.equal(mainAttrs.get("type"), "checkbox");
  assert.equal(mainAttrs.has("checked"), false);
});

test("Zotero 10/11 compat [4]: manifest allows Zotero 10.0 - 11.* with Gecko >= 140", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "addon/manifest.json"), "utf8"));
  assert.equal(manifest.applications.zotero.strict_min_version, "10.0");
  assert.equal(manifest.applications.zotero.strict_max_version, "11.*");
  assert.equal(manifest.applications.gecko.strict_min_version, "140");
  assert.equal(
    manifest.applications.zotero.update_url,
    "https://colorful-bionic-multilingual.invalid/update.json",
  );
});
