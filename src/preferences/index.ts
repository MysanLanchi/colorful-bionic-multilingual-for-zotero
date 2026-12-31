/* eslint-disable no-restricted-globals */
/**
 * Phase 3C — Native Preferences UI Controller
 *
 * Talks directly to the SINGLE `ThemeRuntimeManager` exposed on
 * `Zotero.ColorfulBionicMultilingual.api.themeRuntime`.
 * Zero duplicate singletons, zero duplicate listeners across open/close,
 * zero writes to retired legacy visual prefs.
 */
import { config } from "../../package.json";
import {
  VISUAL_CATEGORIES,
  type ReaderAppearance,
  type ThemeDefinition,
  type VisualCategory,
} from "../theme/schema";
import { normalizeThemeHexColor } from "../theme/validation";
import { PREVIEW_SAMPLES, renderPreviewTokens, type PreviewSample } from "../theme/preview";
import type { ScopeFieldKey, ThemeRuntimeManager } from "../theme/runtime";
import { UI_STRINGS } from "../utils/uiStrings";

let initTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribeRuntime: (() => void) | null = null;

function getRuntime(): ThemeRuntimeManager | null {
  const z = (window as unknown as { Zotero?: Record<string, any> }).Zotero;
  return z?.[config.addonInstance]?.api?.themeRuntime ?? null;
}

function el<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(`${config.addonRef}-${id}`) as T | null;
}

function cloneDraft(theme: ThemeDefinition): ThemeDefinition {
  return {
    ...theme,
    light: { ...theme.light },
    dark: { ...theme.dark },
    categories: theme.categories
      ? Object.fromEntries(Object.entries(theme.categories).map(([k, v]) => [k, { ...v }]))
      : {},
    punctuation: { ...(theme.punctuation ?? { enabled: false, bold: false }) },
    bionic: { ratio: theme.bionic?.ratio ?? 0.5 },
  };
}

function main() {
  document.querySelector("#prefs-navigation")?.addEventListener("select", init);
  window.addEventListener("unload", () => {
    if (unsubscribeRuntime) {
      unsubscribeRuntime();
      unsubscribeRuntime = null;
    }
    if (initTimer !== null) {
      clearTimeout(initTimer);
      initTimer = null;
    }
  });
  init();
  initTimer = setTimeout(() => {
    initTimer = null;
    init();
  }, 400);
}

function init() {
  // Zotero 10 loads preference pane XHTML directly without wrapping in `#<addonRef>-pane`.
  const pane = (document.querySelector(`#${config.addonRef}-themes-group`) ??
    document.querySelector(`#${config.addonRef}-pane`)) as HTMLElement | null;
  if (!pane) return;
  if (initTimer !== null) {
    clearTimeout(initTimer);
    initTimer = null;
  }

  const runtime = getRuntime();
  if (!runtime) return;

  if (pane.dataset.cbInitialized === "true") {
    return;
  }
  pane.dataset.cbInitialized = "true";

  // Advanced restart prompt listener (no inline XUL oncommand)
  el("enableReaderToolbarButton")?.addEventListener("command", () => {
    const z = (window as unknown as { Zotero?: Record<string, any> }).Zotero;
    z?.[config.addonInstance]?.hooks?.onShowRestartDialog?.();
  });

  // UI state (strictly local to this Preferences window)
  let selectedThemeId = runtime.getState().global.themeId || "academic";
  let draftTheme: ThemeDefinition = cloneDraft(
    runtime.getRegistry().resolveTheme(selectedThemeId, "academic").theme,
  );
  let editorAppearance: ReaderAppearance = "light";
  let previewAppearance: ReaderAppearance = "light";
  let previewSampleId: PreviewSample["id"] = PREVIEW_SAMPLES[0].id;
  let globalRatioTimer: ReturnType<typeof setTimeout> | null = null;

  const setStatus = (targetId: string, msg: string, isError = false) => {
    const s = el(targetId);
    if (!s) return;
    s.textContent = msg;
    s.dataset.error = isError ? "true" : "false";
  };

  const hideDrawer = () => {
    const drawer = el("themeActionDrawer");
    if (!drawer) return;
    drawer.hidden = true;
    drawer.textContent = "";
  };

  const showDrawer = (build: (drawer: HTMLElement) => void) => {
    const drawer = el("themeActionDrawer");
    if (!drawer) return;
    drawer.textContent = "";
    drawer.hidden = false;
    build(drawer);
  };

  const populateThemeDropdowns = () => {
    const all = runtime.getRegistry().listAll();
    const listSel = el<HTMLSelectElement>("themeList");
    const globalSel = el<HTMLSelectElement>("globalThemeSelect");

    if (listSel) {
      listSel.textContent = "";
      for (const t of all) {
        const o = document.createElement("option");
        o.value = t.id;
        o.textContent =
          t.kind === "built-in" ? `${t.displayName} (Built-in)` : `${t.displayName} (Custom)`;
        listSel.appendChild(o);
      }
      if (!runtime.getRegistry().has(selectedThemeId)) {
        selectedThemeId = "academic";
      }
      listSel.value = selectedThemeId;
    }

    if (globalSel) {
      globalSel.textContent = "";
      for (const t of all) {
        const o = document.createElement("option");
        o.value = t.id;
        o.textContent = t.kind === "built-in" ? t.displayName : `${t.displayName} (Custom)`;
        globalSel.appendChild(o);
      }
      globalSel.value = runtime.getState().global.themeId;
    }
  };

  const renderPreview = () => {
    const box = el("livePreviewBox");
    if (!box) return;
    box.className = `cb-preview-box ${previewAppearance === "dark" ? "cb-preview-dark" : "cb-preview-light"}`;
    const eff = runtime.resolveThemeTemplatePreview(draftTheme, previewAppearance);
    const tokens = renderPreviewTokens(previewSampleId, eff);
    box.textContent = "";
    for (const t of tokens) {
      if (t.isSpace) {
        box.appendChild(document.createTextNode(" "));
        continue;
      }
      const wrap = document.createElement("span");
      if (t.color) wrap.style.color = t.color;
      if (t.boldWholePunctuation) {
        wrap.style.fontWeight = "700";
        wrap.textContent = t.text;
      } else if (t.boldPart) {
        const b = document.createElement("strong");
        b.textContent = t.boldPart;
        wrap.appendChild(b);
        if (t.normalPart) wrap.appendChild(document.createTextNode(t.normalPart));
      } else {
        wrap.textContent = t.text;
      }
      box.appendChild(wrap);
    }

    el("previewLight")?.setAttribute("data-active", previewAppearance === "light" ? "true" : "false");
    el("previewDark")?.setAttribute("data-active", previewAppearance === "dark" ? "true" : "false");
  };

  const renderEditor = () => {
    const isReadonly = draftTheme.kind === "built-in";
    const title = el("editorTitle");
    if (title) {
      title.textContent = `${draftTheme.displayName} (${isReadonly ? "Built-in · Read-only" : "Custom"})`;
    }
    const badge = el("editorBadge");
    if (badge) {
      badge.textContent = isReadonly
        ? draftTheme.paletteStatus === "approved"
          ? "Built-in Palette (Approved)"
          : "Built-in Palette"
        : `ID: ${draftTheme.id}`;
    }
    const roNote = el("editorReadonlyNote");
    if (roNote) {
      roNote.textContent = isReadonly
        ? "Duplicate this built-in theme to save modifications."
        : "Changes apply to open PDFs after saving the theme template.";
    }

    el("editorModeLight")?.setAttribute("data-active", editorAppearance === "light" ? "true" : "false");
    el("editorModeDark")?.setAttribute("data-active", editorAppearance === "dark" ? "true" : "false");

    const renameBtn = el<HTMLButtonElement>("themeRename");
    const delBtn = el<HTMLButtonElement>("themeDelete");
    const saveBtn = el<HTMLButtonElement>("editorSave");
    if (renameBtn) renameBtn.disabled = isReadonly;
    if (delBtn) delBtn.disabled = isReadonly;
    if (saveBtn) saveBtn.disabled = isReadonly;

    const ratioEl = el<HTMLInputElement>("editorRatio");
    const ratioValEl = el("editorRatioVal");
    const pct = Math.round((draftTheme.bionic?.ratio ?? 0.5) * 100);
    if (ratioEl) {
      ratioEl.value = String(pct);
      ratioEl.disabled = isReadonly;
    }
    if (ratioValEl) {
      ratioValEl.textContent = `${pct}%${pct === 0 ? " (color)" : ""}`;
    }

    const grid = el("editorCategories");
    if (!grid) return;
    grid.textContent = "";

    for (const cat of VISUAL_CATEGORIES) {
      const isPunct = cat === "punctuation";
      const row = document.createElement("div");
      row.className = "cb-cat-row";

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.disabled = isReadonly;
      cb.checked = isPunct
        ? Boolean(draftTheme.punctuation?.enabled)
        : Boolean(draftTheme.categories?.[cat]?.enabled);
      cb.addEventListener("change", () => {
        if (isReadonly) return;
        if (isPunct) {
          draftTheme.punctuation = { ...(draftTheme.punctuation ?? {}), enabled: cb.checked };
        } else {
          draftTheme.categories = {
            ...(draftTheme.categories ?? {}),
            [cat]: { enabled: cb.checked },
          };
        }
        renderPreview();
      });

      const name = document.createElement("span");
      name.className = "cb-cat-name";
      name.textContent = UI_STRINGS.categoryLabels[cat];

      const curColor = draftTheme[editorAppearance][cat];
      const picker = document.createElement("input");
      picker.type = "color";
      picker.className = "cb-color-picker";
      picker.disabled = isReadonly;
      picker.value = normalizeThemeHexColor(curColor) ?? "#1D4ED8";

      const hex = document.createElement("input");
      hex.type = "text";
      hex.className = "cb-hex-input";
      hex.disabled = isReadonly;
      hex.maxLength = 7;
      hex.value = curColor.toUpperCase();

      picker.addEventListener("input", () => {
        if (isReadonly) return;
        const norm = normalizeThemeHexColor(picker.value);
        if (!norm) return;
        draftTheme[editorAppearance][cat] = norm;
        hex.value = norm;
        hex.dataset.invalid = "false";
        renderPreview();
      });

      hex.addEventListener("input", () => {
        if (isReadonly) return;
        const norm = normalizeThemeHexColor(hex.value);
        if (!norm) {
          hex.dataset.invalid = "true";
          hex.title = UI_STRINGS.invalidHex;
          return;
        }
        hex.dataset.invalid = "false";
        hex.title = "";
        picker.value = norm;
        draftTheme[editorAppearance][cat] = norm;
        renderPreview();
      });

      row.appendChild(cb);
      row.appendChild(name);
      row.appendChild(picker);
      row.appendChild(hex);
      grid.appendChild(row);
    }

    renderPreview();
  };

  const renderGlobals = () => {
    const gState = runtime.getState().global;
    const eff = runtime.resolveGlobal("light");

    const masterCb = el<HTMLInputElement>("globalMasterEnable");
    if (masterCb) masterCb.checked = eff.masterEnabled;

    const gRatio = el<HTMLInputElement>("globalRatio");
    const gRatioVal = el("globalRatioVal");
    const pct = Math.round(eff.bionic.ratio * 100);
    if (gRatio) gRatio.value = String(pct);
    if (gRatioVal) gRatioVal.textContent = `${pct}%${pct === 0 ? " (color)" : ""}`;

    const gSel = el<HTMLSelectElement>("globalThemeSelect");
    if (gSel) gSel.value = gState.themeId;

    const grid = el("globalCategories");
    if (!grid) return;
    grid.textContent = "";

    for (const cat of VISUAL_CATEGORIES) {
      const isPunct = cat === "punctuation";
      const row = document.createElement("div");
      row.className = "cb-cat-row";

      const isOverridden = isPunct
        ? typeof gState.punctuation?.enabled === "boolean" || Boolean(gState.light?.punctuation)
        : typeof gState.categories?.[cat]?.enabled === "boolean" || Boolean(gState.light?.[cat]);

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = isPunct ? eff.punctuation.enabled : eff.categories[cat].enabled;
      cb.addEventListener("change", () => {
        if (isPunct) runtime.setScopePunctuationEnabled("global", {}, cb.checked);
        else runtime.setScopeCategoryEnabled("global", {}, cat, cb.checked);
        renderGlobals();
      });

      const name = document.createElement("span");
      name.className = "cb-cat-name";
      name.textContent = `${UI_STRINGS.categoryLabels[cat]}${isOverridden ? " •" : ""}`;
      name.title = isOverridden ? UI_STRINGS.overriddenTag : UI_STRINGS.inheritedTag;

      const curColor = isPunct ? eff.punctuation.color : eff.palette[cat];
      const picker = document.createElement("input");
      picker.type = "color";
      picker.className = "cb-color-picker";
      picker.value = normalizeThemeHexColor(curColor) ?? "#1D4ED8";
      const hex = document.createElement("input");
      hex.type = "text";
      hex.className = "cb-hex-input";
      hex.maxLength = 7;
      hex.value = curColor.toUpperCase();

      picker.addEventListener("change", () => {
        const res = runtime.setScopeCategoryColor("global", {}, "light", cat, picker.value);
        if (res.ok && res.normalized) {
          hex.value = res.normalized;
          renderGlobals();
        }
      });
      hex.addEventListener("change", () => {
        const res = runtime.setScopeCategoryColor("global", {}, "light", cat, hex.value);
        if (!res.ok) {
          hex.dataset.invalid = "true";
          hex.title = UI_STRINGS.invalidHex;
          return;
        }
        hex.dataset.invalid = "false";
        renderGlobals();
      });

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.textContent = "↺";
      resetBtn.title = UI_STRINGS.resetField;
      resetBtn.disabled = !isOverridden;
      resetBtn.style.opacity = isOverridden ? "1" : "0.3";
      resetBtn.addEventListener("click", () => {
        const colorKey: ScopeFieldKey = `${cat}.color.light`;
        runtime.resetScopeField("global", {}, colorKey);
        if (isPunct) runtime.resetScopeField("global", {}, "punctuation.enabled");
        else runtime.resetScopeField("global", {}, `${cat}.enabled`);
        renderGlobals();
      });

      row.appendChild(cb);
      row.appendChild(name);
      row.appendChild(picker);
      row.appendChild(hex);
      row.appendChild(resetBtn);
      grid.appendChild(row);
    }
  };

  // Wire Theme Library controls
  el<HTMLSelectElement>("themeList")?.addEventListener("change", (e) => {
    selectedThemeId = (e.target as HTMLSelectElement).value;
    draftTheme = cloneDraft(runtime.getRegistry().resolveTheme(selectedThemeId, "academic").theme);
    hideDrawer();
    renderEditor();
  });

  el("themeNew")?.addEventListener("click", () => {
    showDrawer((drawer) => {
      const inp = document.createElement("input");
      inp.type = "text";
      inp.placeholder = "New theme name";
      const ok = document.createElement("button");
      ok.type = "button";
      ok.textContent = "Create";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      ok.addEventListener("click", () => {
        const res = runtime.createCustomTheme(inp.value, selectedThemeId);
        if (!res.ok || !res.theme) {
          setStatus("themeStatus", res.errors?.join("; ") || "Failed to create theme", true);
          return;
        }
        selectedThemeId = res.theme.id;
        draftTheme = cloneDraft(res.theme);
        hideDrawer();
        populateThemeDropdowns();
        renderEditor();
        setStatus("themeStatus", `Created custom theme "${res.theme.displayName}".`);
      });
      cancel.addEventListener("click", hideDrawer);
      const row = document.createElement("div");
      row.className = "cb-row";
      row.append(inp, ok, cancel);
      drawer.appendChild(row);
    });
  });

  el("themeDuplicate")?.addEventListener("click", () => {
    const res = runtime.duplicateTheme(selectedThemeId);
    if (!res.ok || !res.theme) {
      setStatus("themeStatus", res.errors?.join("; ") || "Duplicate failed", true);
      return;
    }
    selectedThemeId = res.theme.id;
    draftTheme = cloneDraft(res.theme);
    populateThemeDropdowns();
    renderEditor();
    setStatus("themeStatus", `Duplicated as "${res.theme.displayName}" (${res.theme.id}).`);
  });

  el("themeRename")?.addEventListener("click", () => {
    if (draftTheme.kind === "built-in") return;
    showDrawer((drawer) => {
      const inp = document.createElement("input");
      inp.type = "text";
      inp.value = draftTheme.displayName;
      const ok = document.createElement("button");
      ok.type = "button";
      ok.textContent = "Rename";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      ok.addEventListener("click", () => {
        const res = runtime.renameCustomTheme(selectedThemeId, inp.value);
        if (!res.ok || !res.theme) {
          setStatus("themeStatus", res.errors?.join("; ") || "Rename failed", true);
          return;
        }
        draftTheme = cloneDraft(res.theme);
        hideDrawer();
        populateThemeDropdowns();
        renderEditor();
        setStatus("themeStatus", `Renamed to "${res.theme.displayName}" (ID unchanged).`);
      });
      cancel.addEventListener("click", hideDrawer);
      const row = document.createElement("div");
      row.className = "cb-row";
      row.append(inp, ok, cancel);
      drawer.appendChild(row);
    });
  });

  el("themeDelete")?.addEventListener("click", () => {
    if (draftTheme.kind === "built-in") return;
    const refs = runtime.getThemeReferences(selectedThemeId);
    showDrawer((drawer) => {
      const msg = document.createElement("div");
      msg.textContent = `Delete "${draftTheme.displayName}"? Referenced by ${refs.totalCount} scope(s) (global: ${refs.globalUses ? 1 : 0}, collections: ${refs.collectionKeys.length}, PDFs: ${refs.itemKeys.length}).`;
      const policySel = document.createElement("select");
      const clearOpt = document.createElement("option");
      clearOpt.value = "clear";
      clearOpt.textContent = "Clear references (fall back / inherit)";
      policySel.appendChild(clearOpt);
      for (const t of runtime.getRegistry().listAll()) {
        if (t.id === selectedThemeId) continue;
        const o = document.createElement("option");
        o.value = t.id;
        o.textContent = `Replace with: ${t.displayName}`;
        policySel.appendChild(o);
      }
      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.textContent = "Confirm delete";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      confirmBtn.addEventListener("click", () => {
        const policy =
          policySel.value === "clear"
            ? { mode: "clear-refs" as const }
            : { mode: "replace-with" as const, replacementThemeId: policySel.value };
        const res = runtime.deleteCustomThemeWithPolicy(selectedThemeId, policy);
        if (!res.ok) {
          setStatus("themeStatus", res.errors?.join("; ") || "Delete failed", true);
          return;
        }
        selectedThemeId = runtime.getState().global.themeId;
        draftTheme = cloneDraft(runtime.getRegistry().resolveTheme(selectedThemeId, "academic").theme);
        hideDrawer();
        populateThemeDropdowns();
        renderEditor();
        renderGlobals();
        setStatus("themeStatus", "Custom theme deleted and references updated.");
      });
      cancel.addEventListener("click", hideDrawer);
      const row = document.createElement("div");
      row.className = "cb-row";
      row.style.marginTop = "6px";
      row.append(policySel, confirmBtn, cancel);
      drawer.append(msg, row);
    });
  });

  el("themeExport")?.addEventListener("click", () => {
    const res = runtime.exportThemeJson(selectedThemeId);
    if (!res.ok || !res.json) {
      setStatus("themeStatus", res.errors.join("; "), true);
      return;
    }
    showDrawer((drawer) => {
      const ta = document.createElement("textarea");
      ta.readOnly = true;
      ta.rows = 8;
      ta.style.cssText = "width:100%;font-family:monospace;font-size:11px;";
      ta.value = res.json!;
      const close = document.createElement("button");
      close.type = "button";
      close.textContent = "Close";
      close.addEventListener("click", hideDrawer);
      drawer.append(ta, close);
    });
    setStatus("themeStatus", `Exported "${draftTheme.displayName}" (no private data included).`);
  });

  el("themeImport")?.addEventListener("click", () => {
    showDrawer((drawer) => {
      const ta = document.createElement("textarea");
      ta.rows = 7;
      ta.placeholder = "Paste Colorful-Bionic theme JSON here…";
      ta.style.cssText = "width:100%;font-family:monospace;font-size:11px;";
      const ok = document.createElement("button");
      ok.type = "button";
      ok.textContent = "Import as custom copy";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      ok.addEventListener("click", () => {
        const res = runtime.importThemeJson(ta.value, "duplicate-copy");
        if (!res.ok || !res.theme) {
          setStatus("themeStatus", res.errors.join("; "), true);
          return;
        }
        selectedThemeId = res.theme.id;
        draftTheme = cloneDraft(res.theme);
        hideDrawer();
        populateThemeDropdowns();
        renderEditor();
        setStatus(
          "themeStatus",
          `Imported "${res.theme.displayName}"${res.renamedId ? " (safe ID copy)" : ""}.`,
        );
      });
      cancel.addEventListener("click", hideDrawer);
      const row = document.createElement("div");
      row.className = "cb-row";
      row.style.marginTop = "4px";
      row.append(ok, cancel);
      drawer.append(ta, row);
    });
  });

  el("editorModeLight")?.addEventListener("click", () => {
    editorAppearance = "light";
    previewAppearance = "light";
    renderEditor();
  });
  el("editorModeDark")?.addEventListener("click", () => {
    editorAppearance = "dark";
    previewAppearance = "dark";
    renderEditor();
  });
  el("editorRatio")?.addEventListener("input", (e) => {
    if (draftTheme.kind === "built-in") return;
    const pct = Number((e.target as HTMLInputElement).value);
    draftTheme.bionic = { ratio: pct / 100 };
    const lbl = el("editorRatioVal");
    if (lbl) lbl.textContent = `${pct}%${pct === 0 ? " (color)" : ""}`;
    renderPreview();
  });
  el("editorSave")?.addEventListener("click", () => {
    if (draftTheme.kind === "built-in") return;
    const res = runtime.updateCustomTheme(draftTheme.id, draftTheme);
    if (!res.ok) {
      setStatus("themeStatus", res.errors?.join("; ") || "Save failed", true);
      return;
    }
    setStatus("themeStatus", `Saved "${draftTheme.displayName}".`);
  });

  el<HTMLSelectElement>("previewSample")?.addEventListener("change", (e) => {
    previewSampleId = (e.target as HTMLSelectElement).value as PreviewSample["id"];
    renderPreview();
  });
  el("previewLight")?.addEventListener("click", () => {
    previewAppearance = "light";
    renderPreview();
  });
  el("previewDark")?.addEventListener("click", () => {
    previewAppearance = "dark";
    renderPreview();
  });

  // Wire Global Defaults controls
  el<HTMLInputElement>("globalMasterEnable")?.addEventListener("change", (e) => {
    runtime.setScopeMasterEnabled("global", {}, (e.target as HTMLInputElement).checked);
    renderGlobals();
  });
  el<HTMLSelectElement>("globalThemeSelect")?.addEventListener("change", (e) => {
    runtime.setScopeThemeId("global", {}, (e.target as HTMLSelectElement).value);
    renderGlobals();
    setStatus("globalStatus", "Global default theme updated.");
  });
  el<HTMLInputElement>("globalRatio")?.addEventListener("input", (e) => {
    const pct = Number((e.target as HTMLInputElement).value);
    const lbl = el("globalRatioVal");
    if (lbl) lbl.textContent = `${pct}%${pct === 0 ? " (color)" : ""}`;
    if (globalRatioTimer !== null) clearTimeout(globalRatioTimer);
    globalRatioTimer = setTimeout(() => {
      globalRatioTimer = null;
      runtime.setScopeBionicRatio("global", {}, pct / 100);
    }, 150);
  });
  el("globalClearOverrides")?.addEventListener("click", () => {
    runtime.clearScopeVisualOverrides("global", {});
    renderGlobals();
    setStatus("globalStatus", "Cleared global visual overrides (theme & master enable preserved).");
  });
  el("globalRestoreDefaults")?.addEventListener("click", () => {
    runtime.restoreGlobalDefaults();
    renderGlobals();
    setStatus("globalStatus", "Restored global configuration to sparse Academic defaults.");
  });

  // Subscribe ONCE to external runtime changes (e.g. edits made in BIO quick panel)
  if (unsubscribeRuntime) unsubscribeRuntime();
  unsubscribeRuntime = runtime.onDidChange(() => {
    populateThemeDropdowns();
    renderGlobals();
  });

  populateThemeDropdowns();
  renderEditor();
  renderGlobals();
}

main();
