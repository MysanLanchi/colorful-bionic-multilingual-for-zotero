/**
 * Phase 3C — Native BIO Quick Panel
 *
 * Compact, Zotero-native popup anchored to the Reader toolbar BIO button.
 * Reads & writes exclusively through `ThemeRuntimeManager` (single source of truth).
 * Strictly separates:
 *  - Reading context (which collection supplies inheritance for this Reader session)
 *  - Editing scope (where edits are written: This PDF / Collection / Global)
 *  - Theme template vs. scoped sparse overrides
 *  - PDF page appearance vs. palette being edited
 */
import {
  POS_CATEGORIES,
  VISUAL_CATEGORIES,
  type EditingScope,
  type EffectiveThemeConfig,
  type ReaderAppearance,
  type VisualCategory,
} from "../theme/schema";
import { normalizeThemeHexColor } from "../theme/validation";
import type { ScopeFieldKey, ThemeRuntimeManager } from "../theme/runtime";
import type { LanguageRuntimeManager } from "../modules/languageRuntime";
import type { LanguageOverrideMode } from "../nlp/languageRouter";
import { UI_STRINGS } from "../utils/uiStrings";

export interface BioPanelCallbacks {
  onApplyAndRefresh: () => void | Promise<void>;
  onOpenPreferences: () => void;
  onClose?: () => void;
  languageRuntime?: LanguageRuntimeManager;
}

function formatProvenanceSummary(eff: EffectiveThemeConfig): string {
  const p = eff.provenance;
  const srcLabel =
    UI_STRINGS.sourceLabels[p.themeId] ?? p.themeId;
  const extra =
    p.themeSourceLabel &&
    (p.themeId === "collection" || p.themeId === "parent-collection")
      ? ` (${p.themeSourceLabel})`
      : "";
  const manualSuffix = p.themeViaManualContext ? ` · ${UI_STRINGS.manualTag}` : "";
  return `${eff.themeDisplayName} — ${srcLabel}${extra}${manualSuffix}`;
}

function makeSection(doc: Document, marginTop = "5px"): HTMLDivElement {
  const div = doc.createElement("div");
  div.style.marginTop = marginTop;
  div.style.paddingTop = "4px";
  div.style.borderTop = "1px solid var(--color-border, rgba(128,128,128,0.22))";
  return div;
}

function makeRow(doc: Document, gap = "6px"): HTMLDivElement {
  const div = doc.createElement("div");
  div.style.display = "flex";
  div.style.alignItems = "center";
  div.style.gap = gap;
  return div;
}

function makeLabel(doc: Document, text: string, bold = false): HTMLDivElement {
  const el = doc.createElement("div");
  el.textContent = text;
  el.style.fontSize = "11px";
  el.style.fontWeight = bold ? "600" : "400";
  el.style.color = "var(--fill-secondary, #666)";
  el.style.marginBottom = "3px";
  return el;
}

function stopBubbling(el: HTMLElement): void {
  el.addEventListener("click", (e) => e.stopPropagation());
  el.addEventListener("mousedown", (e) => e.stopPropagation());
}

function makeSmallButton(doc: Document, text: string, title?: string): HTMLButtonElement {
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.textContent = text;
  if (title) btn.title = title;
  btn.style.cssText = `
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 4px;
    border: 1px solid var(--color-border, rgba(128,128,128,0.35));
    background: var(--material-background, transparent);
    color: inherit;
    cursor: pointer;
    line-height: 1.3;
  `;
  return btn;
}

export function buildNativeBioPanel(
  doc: Document,
  reader: any,
  runtime: ThemeRuntimeManager,
  addonRef: string,
  callbacks: BioPanelCallbacks,
): HTMLElement {
  const menu = doc.createElement("div");
  menu.className = `${addonRef}-bio-menu`;
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-label", UI_STRINGS.panelTitle);
  menu.style.cssText = `
    position: fixed;
    background: var(--material-background, #fff);
    color: var(--fill-primary, #222);
    border: 1px solid var(--color-border, rgba(0, 0, 0, 0.22));
    border-radius: 8px;
    padding: 8px 10px;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
    z-index: 1000;
    width: 312px;
    max-height: 88vh;
    overflow-y: auto;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    font-size: 12px;
    line-height: 1.35;
    user-select: none;
  `;
  stopBubbling(menu);

  const itemID = Number(reader?.itemID ?? -1);
  const getPrimaryWin = () =>
    reader?._internalReader?._primaryView?._iframeWindow ??
    reader?._iframeWindow ??
    null;

  // Ephemeral UI state (ZERO writes on switch!)
  let editingScope: EditingScope = "item";
  let manualPaletteSelection = false;
  let editingAppearance: ReaderAppearance = runtime.detectReaderAppearance(
    reader,
    getPrimaryWin(),
  );
  let sliderTimer: ReturnType<typeof setTimeout> | null = null;
  const confirmPending = { clear: false, restoreGlobal: false };

  const getActiveTarget = () => ({
    itemID,
    contextKey: runtime.getOpeningContext(reader)?.contextKey ?? null,
  });
  const resolveEditingAppearance = (viewWin: Window | null): ReaderAppearance => {
    const live = runtime.detectReaderAppearance(reader, viewWin);
    if (!manualPaletteSelection) {
      editingAppearance = live;
      return live;
    }
    return editingAppearance;
  };

  const renderPanel = () => {
    const prevWin = getPrimaryWin();
    const pageAppearance = runtime.detectReaderAppearance(reader, prevWin);
    if (!manualPaletteSelection) {
      editingAppearance = pageAppearance;
    }
    const eff = runtime.resolveForReader(reader, prevWin);
    const ctx = runtime.getOpeningContext(reader);
    const eligibleCols = runtime.listEligibleCollectionsForAttachment(itemID);

    // If active collection context vanished while editing Collection, fall back cleanly to Item
    if (editingScope === "collection" && !ctx) {
      editingScope = "item";
    }

    const target = getActiveTarget();
    const scopeOverride = runtime.getScopeOverride(editingScope, target);
    const scopeTargetEff =
      editingScope === "global"
        ? runtime.resolveGlobal(editingAppearance)
        : runtime.resolveForReader(reader, prevWin, editingAppearance);

    menu.textContent = "";

    // -------------------------------------------------------------------------
    // 1. Header + Master Enable (independent of theme template!)
    // -------------------------------------------------------------------------
    const header = makeRow(doc, "8px");
    header.style.justifyContent = "space-between";
    const titleWrap = doc.createElement("label");
    titleWrap.style.cssText = "display:flex;align-items:center;gap:6px;font-weight:600;cursor:pointer;";
    const masterCb = doc.createElement("input");
    masterCb.type = "checkbox";
    masterCb.checked = eff.masterEnabled;
    masterCb.setAttribute("data-cb-role", "master-enable");
    masterCb.addEventListener("change", () => {
      runtime.setScopeMasterEnabled(editingScope, target, masterCb.checked);
      void callbacks.onApplyAndRefresh();
      renderPanel();
    });
    const masterTxt = doc.createElement("span");
    masterTxt.textContent = UI_STRINGS.masterEnable;
    titleWrap.appendChild(masterCb);
    titleWrap.appendChild(masterTxt);
    header.appendChild(titleWrap);
    menu.appendChild(header);

    // -------------------------------------------------------------------------
    // 2. Effective Theme & Provenance
    // -------------------------------------------------------------------------
    const provBox = doc.createElement("div");
    provBox.setAttribute("data-cb-role", "effective-theme-provenance");
    provBox.style.cssText = `
      margin-top: 6px;
      padding: 5px 7px;
      border-radius: 5px;
      background: var(--fill-quinary, rgba(128,128,128,0.1));
      font-size: 11px;
    `;
    const provHead = doc.createElement("span");
    provHead.style.color = "var(--fill-secondary, #666)";
    provHead.textContent = `${UI_STRINGS.effectiveTheme}: `;
    const provVal = doc.createElement("strong");
    provVal.textContent = formatProvenanceSummary(eff);
    provBox.appendChild(provHead);
    provBox.appendChild(provVal);
    menu.appendChild(provBox);

    // -------------------------------------------------------------------------
    // 2.5. Language Selector (Phase 4C — Attachment-level, independent of Theme)
    // -------------------------------------------------------------------------
    if (callbacks.languageRuntime) {
      const langRuntime = callbacks.languageRuntime;
      const langSnap = langRuntime.getReaderSnapshot(reader);
      const langSec = makeSection(doc);
      langSec.setAttribute("data-cb-role", "language-section");
      langSec.appendChild(makeLabel(doc, UI_STRINGS.languageHeading, true));

      const langRow = makeRow(doc, "4px");
      const modes: LanguageOverrideMode[] = ["auto", "en", "de", "off"];
      for (const mode of modes) {
        const b = makeSmallButton(doc, UI_STRINGS.languageModes[mode]);
        b.setAttribute("data-cb-lang-mode", mode);
        b.style.flex = "1";
        if (langSnap.overrideMode === mode) {
          b.style.fontWeight = "600";
          b.style.background = "var(--accent-blue, #2563EB)";
          b.style.color = "#fff";
          b.style.borderColor = "transparent";
        }
        b.addEventListener("click", () => {
          langRuntime.setReaderLanguageMode(reader, mode);
          void callbacks.onApplyAndRefresh();
          renderPanel();
        });
        langRow.appendChild(b);
      }
      langSec.appendChild(langRow);

      const langStatus = doc.createElement("div");
      langStatus.setAttribute("data-cb-role", "language-status");
      langStatus.style.cssText =
        "font-size:10px;color:var(--fill-secondary,#666);margin-top:4px;";
      const effName =
        UI_STRINGS.languageEffectiveNames[langSnap.effectiveLanguage] ??
        langSnap.effectiveLanguage;
      const srcName =
        UI_STRINGS.languageSourceLabels[langSnap.source] ?? langSnap.source;
      const metaSuffix =
        langSnap.source === "zotero-metadata" && langSnap.metadataRaw
          ? ` (${langSnap.metadataRaw})`
          : langSnap.source === "text-detection-metadata-conflict" && langSnap.metadataRaw
            ? ` (meta: ${langSnap.metadataRaw})`
            : "";
      langStatus.textContent = `${UI_STRINGS.languageEffectivePrefix}: ${effName} — ${srcName}${metaSuffix}`;
      langSec.appendChild(langStatus);

      if (langSnap.effectiveLanguage === "de" && langSnap.germanModelLoading) {
        const loadNote = doc.createElement("div");
        loadNote.setAttribute("data-cb-role", "language-loading-note");
        loadNote.style.cssText = "font-size:10px;color:var(--accent-blue,#2563EB);margin-top:2px;";
        loadNote.textContent = UI_STRINGS.languageLoadingNote;
        langSec.appendChild(loadNote);
      } else if (langSnap.effectiveLanguage === "de" && langSnap.germanModelFailed) {
        const failNote = doc.createElement("div");
        failNote.setAttribute("data-cb-role", "language-failed-note");
        failNote.style.cssText = "font-size:10px;color:#B91C1C;margin-top:2px;";
        failNote.textContent = UI_STRINGS.languageFailedNote;
        langSec.appendChild(failNote);
      }

      menu.appendChild(langSec);
    }

    // -------------------------------------------------------------------------
    // 3. Reading Context (this session only — distinct from Editing Scope!)
    // -------------------------------------------------------------------------
    const ctxSec = makeSection(doc);
    ctxSec.appendChild(makeLabel(doc, UI_STRINGS.readingContext, true));
    const ctxSelect = doc.createElement("select");
    ctxSelect.setAttribute("data-cb-role", "reading-context-select");
    ctxSelect.style.cssText = "width:100%;font-size:11px;padding:3px 4px;";
    const globalOpt = doc.createElement("option");
    globalOpt.value = "";
    globalOpt.textContent = UI_STRINGS.globalNoCollection;
    ctxSelect.appendChild(globalOpt);
    for (const opt of eligibleCols) {
      const o = doc.createElement("option");
      o.value = opt.contextKey;
      o.textContent = opt.displayPath;
      ctxSelect.appendChild(o);
    }
    ctxSelect.value = ctx?.contextKey ?? "";
    ctxSelect.addEventListener("change", () => {
      const chosen = ctxSelect.value || null;
      runtime.setManualCollectionContext(reader, chosen);
      if (!chosen && editingScope === "collection") {
        editingScope = "item";
      }
      void callbacks.onApplyAndRefresh();
      renderPanel();
    });
    ctxSec.appendChild(ctxSelect);
    if (!ctx && eligibleCols.length > 0) {
      const hint = doc.createElement("div");
      hint.textContent = UI_STRINGS.readingContextHint;
      hint.style.cssText = "font-size:10px;color:var(--fill-secondary,#777);margin-top:3px;";
      ctxSec.appendChild(hint);
    }
    menu.appendChild(ctxSec);

    // -------------------------------------------------------------------------
    // 4. Editing Scope ("Apply changes to": This PDF | Collection | Global)
    // -------------------------------------------------------------------------
    const scopeSec = makeSection(doc);
    scopeSec.appendChild(makeLabel(doc, UI_STRINGS.editingScope, true));
    const scopeRow = makeRow(doc, "4px");
    const scopes: Array<{ id: EditingScope; label: string; disabled: boolean; title?: string }> = [
      { id: "item", label: UI_STRINGS.scopeItem, disabled: itemID <= 0 },
      {
        id: "collection",
        label: UI_STRINGS.scopeCollection,
        disabled: !ctx,
        title: !ctx ? UI_STRINGS.scopeCollectionDisabled : ctx.displayPath ?? ctx.displayName,
      },
      { id: "global", label: UI_STRINGS.scopeGlobal, disabled: false },
    ];
    for (const s of scopes) {
      const b = makeSmallButton(doc, s.label, s.title);
      b.setAttribute("data-cb-scope", s.id);
      b.disabled = s.disabled;
      b.style.flex = "1";
      if (editingScope === s.id) {
        b.style.fontWeight = "600";
        b.style.background = "var(--accent-blue, #2563EB)";
        b.style.color = "#fff";
        b.style.borderColor = "transparent";
      } else if (s.disabled) {
        b.style.opacity = "0.45";
        b.style.cursor = "not-allowed";
      }
      b.addEventListener("click", () => {
        if (s.disabled) return;
        // Switching editing scope MUST NOT write any preference!
        editingScope = s.id;
        confirmPending.clear = false;
        confirmPending.restoreGlobal = false;
        renderPanel();
      });
      scopeRow.appendChild(b);
    }
    scopeSec.appendChild(scopeRow);
    menu.appendChild(scopeSec);

    // -------------------------------------------------------------------------
    // 5. Theme Selection (Inherit + Built-in + Custom)
    // -------------------------------------------------------------------------
    const themeSec = makeSection(doc);
    const themeRow = makeRow(doc, "6px");
    const themeLabel = doc.createElement("span");
    themeLabel.textContent = UI_STRINGS.themeSelection;
    themeLabel.style.cssText = "font-size:11px;font-weight:600;min-width:46px;";
    const themeSelect = doc.createElement("select");
    themeSelect.setAttribute("data-cb-role", "theme-select");
    themeSelect.style.cssText = "flex:1;font-size:11px;padding:3px 4px;";

    if (editingScope !== "global") {
      const inh = doc.createElement("option");
      inh.value = "__inherit__";
      inh.textContent = `${UI_STRINGS.inheritOption} (${eff.themeDisplayName})`;
      themeSelect.appendChild(inh);
    }
    for (const t of runtime.getRegistry().listAll()) {
      const o = doc.createElement("option");
      o.value = t.id;
      o.textContent = t.kind === "custom" ? `${t.displayName} (Custom)` : t.displayName;
      themeSelect.appendChild(o);
    }
    themeSelect.value =
      editingScope === "global"
        ? runtime.getState().global.themeId
        : scopeOverride?.themeId ?? "__inherit__";

    themeSelect.addEventListener("change", () => {
      const val = themeSelect.value;
      runtime.setScopeThemeId(
        editingScope,
        target,
        val === "__inherit__" ? null : val,
      );
      void callbacks.onApplyAndRefresh();
      renderPanel();
    });
    themeRow.appendChild(themeLabel);
    themeRow.appendChild(themeSelect);
    themeSec.appendChild(themeRow);
    menu.appendChild(themeSec);

    // -------------------------------------------------------------------------
    // 6. Editing Palette Toggle (Light / Dark — defaults to PDF page appearance)
    // -------------------------------------------------------------------------
    const palRow = makeRow(doc, "6px");
    palRow.style.marginTop = "6px";
    const palLabel = doc.createElement("span");
    palLabel.textContent = `${UI_STRINGS.editingPalette}:`;
    palLabel.style.cssText = "font-size:11px;color:var(--fill-secondary,#666);";
    palRow.appendChild(palLabel);

    for (const mode of ["light", "dark"] as ReaderAppearance[]) {
      const label =
        mode === "light" ? UI_STRINGS.paletteLight : UI_STRINGS.paletteDark;
      const b = makeSmallButton(
        doc,
        mode === pageAppearance ? `${label} •` : label,
        mode === pageAppearance ? UI_STRINGS.paletteMatchesPage : UI_STRINGS.paletteOther,
      );
      b.setAttribute("data-cb-palette-mode", mode);
      if (editingAppearance === mode) {
        b.style.fontWeight = "600";
        b.style.borderColor = "var(--accent-blue, #2563EB)";
      }
      b.addEventListener("click", () => {
        // Switching editing palette NEVER forces the PDF page appearance to change!
        editingAppearance = mode;
        manualPaletteSelection = mode !== pageAppearance;
        renderPanel();
      });
      palRow.appendChild(b);
    }
    menu.appendChild(palRow);

    // -------------------------------------------------------------------------
    // 7. 6-Category Controls with Swatch + Native Picker + Validated HEX + Reset
    // -------------------------------------------------------------------------
    const catSec = makeSection(doc);
    catSec.appendChild(makeLabel(doc, UI_STRINGS.categoriesHeading, true));

    const hasExplicitEnabled = (cat: VisualCategory): boolean => {
      if (!scopeOverride) return false;
      if (cat === "punctuation") return typeof scopeOverride.punctuation?.enabled === "boolean";
      return typeof scopeOverride.categories?.[cat]?.enabled === "boolean";
    };
    const hasExplicitColor = (cat: VisualCategory): boolean => {
      if (!scopeOverride) return false;
      return Boolean(scopeOverride[editingAppearance]?.[cat]);
    };

    for (const cat of VISUAL_CATEGORIES) {
      const isPunct = cat === "punctuation";
      const enabled = isPunct
        ? scopeTargetEff.punctuation.enabled
        : scopeTargetEff.categories[cat].enabled;
      const activeColor = isPunct
        ? scopeTargetEff.punctuation.color
        : scopeTargetEff.palette[cat];

      const row = makeRow(doc, "5px");
      row.style.margin = "2px 0";
      row.setAttribute("data-cb-cat-row", cat);

      const cb = doc.createElement("input");
      cb.type = "checkbox";
      cb.checked = enabled;
      cb.title = hasExplicitEnabled(cat) ? UI_STRINGS.overriddenTag : UI_STRINGS.inheritedTag;
      cb.addEventListener("change", () => {
        if (isPunct) {
          runtime.setScopePunctuationEnabled(editingScope, target, cb.checked);
        } else {
          runtime.setScopeCategoryEnabled(editingScope, target, cat, cb.checked);
        }
        void callbacks.onApplyAndRefresh();
        renderPanel();
      });

      const name = doc.createElement("span");
      name.textContent = UI_STRINGS.categoryLabels[cat];
      name.style.cssText = `flex:1;font-size:11.5px;${hasExplicitEnabled(cat) || hasExplicitColor(cat) ? "font-weight:600;" : ""}`;

      // Native color picker (guarded so cancel does not persist unwanted state)
      const picker = doc.createElement("input");
      picker.type = "color";
      picker.value = normalizeThemeHexColor(activeColor) ?? "#1D4ED8";
      picker.style.cssText = "width:22px;height:20px;padding:0;border:1px solid var(--color-border,#ccc);border-radius:3px;cursor:pointer;background:none;";
      picker.setAttribute("data-cb-picker", cat);

      const hexInput = doc.createElement("input");
      hexInput.type = "text";
      hexInput.value = activeColor.toUpperCase();
      hexInput.maxLength = 7;
      hexInput.placeholder = "#RRGGBB";
      hexInput.setAttribute("data-cb-hex", cat);
      hexInput.style.cssText = "width:62px;font-family:monospace;font-size:10.5px;padding:2px 4px;border:1px solid var(--color-border,#ccc);border-radius:3px;";

      picker.addEventListener("change", () => {
        const targetAppearance = resolveEditingAppearance(getPrimaryWin());
        const res = runtime.setScopeCategoryColor(
          editingScope,
          target,
          targetAppearance,
          cat,
          picker.value,
        );
        if (res.ok && res.normalized) {
          hexInput.value = res.normalized;
          hexInput.style.borderColor = "var(--color-border,#ccc)";
          void callbacks.onApplyAndRefresh();
          renderPanel();
        }
      });

      hexInput.addEventListener("input", () => {
        const norm = normalizeThemeHexColor(hexInput.value);
        if (!norm) {
          hexInput.style.borderColor = "#DC2626";
          hexInput.title = UI_STRINGS.invalidHex;
          return;
        }
        hexInput.style.borderColor = "var(--color-border,#ccc)";
        hexInput.title = "";
        picker.value = norm;
      });

      const commitHex = () => {
        const norm = normalizeThemeHexColor(hexInput.value);
        if (!norm) {
          // Reject invalid/incomplete HEX: revert display, ZERO persistence write!
          hexInput.value = activeColor.toUpperCase();
          hexInput.style.borderColor = "var(--color-border,#ccc)";
          return;
        }
        const targetAppearance = resolveEditingAppearance(getPrimaryWin());
        runtime.setScopeCategoryColor(
          editingScope,
          target,
          targetAppearance,
          cat,
          norm,
        );
        void callbacks.onApplyAndRefresh();
        renderPanel();
      };
      hexInput.addEventListener("change", commitHex);
      hexInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") commitHex();
      });

      const resetBtn = makeSmallButton(doc, "↺", UI_STRINGS.resetField);
      resetBtn.setAttribute("data-cb-reset-cat", cat);
      const canReset = hasExplicitEnabled(cat) || hasExplicitColor(cat);
      resetBtn.disabled = !canReset;
      resetBtn.style.opacity = canReset ? "1" : "0.3";
      resetBtn.style.padding = "1px 4px";
      resetBtn.addEventListener("click", () => {
        const targetAppearance = resolveEditingAppearance(getPrimaryWin());
        const colorKey: ScopeFieldKey = `${cat}.color.${targetAppearance}`;
        runtime.resetScopeField(editingScope, target, colorKey);
        if (isPunct) {
          runtime.resetScopeField(editingScope, target, "punctuation.enabled");
        } else {
          runtime.resetScopeField(editingScope, target, `${cat}.enabled`);
        }
        void callbacks.onApplyAndRefresh();
        renderPanel();
      });

      row.appendChild(cb);
      row.appendChild(name);
      row.appendChild(picker);
      row.appendChild(hexInput);
      row.appendChild(resetBtn);
      catSec.appendChild(row);

      if (isPunct) {
        const pBoldRow = makeRow(doc, "6px");
        pBoldRow.style.marginLeft = "22px";
        const pbLabel = doc.createElement("label");
        pbLabel.style.cssText = "display:flex;align-items:center;gap:5px;font-size:11px;cursor:pointer;";
        const pbCb = doc.createElement("input");
        pbCb.type = "checkbox";
        pbCb.checked = scopeTargetEff.punctuation.bold;
        pbCb.disabled = !scopeTargetEff.punctuation.enabled;
        pbCb.addEventListener("change", () => {
          runtime.setScopePunctuationBold(editingScope, target, pbCb.checked);
          void callbacks.onApplyAndRefresh();
          renderPanel();
        });
        const pbTxt = doc.createElement("span");
        pbTxt.textContent = UI_STRINGS.punctuationBold;
        pbLabel.appendChild(pbCb);
        pbLabel.appendChild(pbTxt);
        pBoldRow.appendChild(pbLabel);
        catSec.appendChild(pBoldRow);
      }
    }

    // Brief hint if active theme selection boundary has explicit overrides shadowing fields
    const shadowedCount =
      (scopeOverride?.bionic?.ratio !== undefined ? 1 : 0) +
      POS_CATEGORIES.filter((c) => scopeOverride?.categories?.[c]?.enabled !== undefined).length;
    if (shadowedCount > 0 && editingScope !== "global") {
      const shHint = doc.createElement("div");
      shHint.style.cssText = "font-size:10px;color:var(--fill-secondary,#777);margin-top:4px;";
      shHint.textContent = `${UI_STRINGS.overriddenTag}: ${shadowedCount} field(s) in ${editingScope === "item" ? UI_STRINGS.scopeItem : UI_STRINGS.scopeCollection}.`;
      catSec.appendChild(shHint);
    }

    menu.appendChild(catSec);

    // -------------------------------------------------------------------------
    // 8. Bionic Emphasis Slider (0–100%, debounced commit/refresh)
    // -------------------------------------------------------------------------
    const ratioSec = makeSection(doc);
    const ratioHeader = makeRow(doc, "6px");
    ratioHeader.style.justifyContent = "space-between";
    const rTitle = doc.createElement("span");
    rTitle.textContent = UI_STRINGS.bionicEmphasis;
    rTitle.style.cssText = "font-size:11px;font-weight:600;";
    const rVal = doc.createElement("span");
    rVal.setAttribute("data-cb-role", "ratio-value");
    const currentPct = Math.round(eff.bionic.ratio * 100);
    rVal.textContent = `${currentPct}%${currentPct === 0 ? " (color only)" : ""}`;
    rVal.style.cssText = "font-size:11px;font-variant-numeric:tabular-nums;";
    ratioHeader.appendChild(rTitle);
    ratioHeader.appendChild(rVal);
    ratioSec.appendChild(ratioHeader);

    const slider = doc.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = "100";
    slider.step = "5";
    slider.value = String(currentPct);
    slider.setAttribute("data-cb-role", "bionic-ratio-slider");
    slider.style.cssText = "width:100%;margin-top:4px;";
    slider.addEventListener("input", () => {
      const pct = Number(slider.value);
      rVal.textContent = `${pct}%${pct === 0 ? " (color only)" : ""}`;
      if (sliderTimer !== null) clearTimeout(sliderTimer);
      sliderTimer = setTimeout(() => {
        sliderTimer = null;
        runtime.setScopeBionicRatio(editingScope, target, pct / 100);
        void callbacks.onApplyAndRefresh();
      }, 150);
    });
    slider.addEventListener("change", () => {
      if (sliderTimer !== null) {
        clearTimeout(sliderTimer);
        sliderTimer = null;
      }
      runtime.setScopeBionicRatio(editingScope, target, Number(slider.value) / 100);
      void callbacks.onApplyAndRefresh();
      renderPanel();
    });
    ratioSec.appendChild(slider);
    menu.appendChild(ratioSec);

    // -------------------------------------------------------------------------
    // 9. Distinct Reset Actions + Open Preferences
    // -------------------------------------------------------------------------
    const footer = makeSection(doc);
    const btnRow = makeRow(doc, "6px");
    btnRow.style.flexWrap = "wrap";

    const clearBtn = makeSmallButton(
      doc,
      confirmPending.clear
        ? `Confirm clear?`
        : `${UI_STRINGS.clearScopeOverrides} (${editingScope === "item" ? "PDF" : editingScope === "collection" ? "Col" : "Global"})`,
    );
    clearBtn.setAttribute("data-cb-role", "clear-scope-overrides");
    clearBtn.style.flex = "1";
    clearBtn.addEventListener("click", () => {
      if (!confirmPending.clear) {
        confirmPending.clear = true;
        confirmPending.restoreGlobal = false;
        renderPanel();
        return;
      }
      confirmPending.clear = false;
      runtime.clearScopeVisualOverrides(editingScope, target);
      void callbacks.onApplyAndRefresh();
      renderPanel();
    });
    btnRow.appendChild(clearBtn);

    const openPrefsBtn = makeSmallButton(doc, UI_STRINGS.openPreferences);
    openPrefsBtn.setAttribute("data-cb-role", "open-preferences");
    openPrefsBtn.style.flex = "1";
    openPrefsBtn.addEventListener("click", () => {
      callbacks.onClose?.();
      callbacks.onOpenPreferences();
    });
    btnRow.appendChild(openPrefsBtn);
    footer.appendChild(btnRow);

    if (editingScope === "global") {
      const restoreBtn = makeSmallButton(
        doc,
        confirmPending.restoreGlobal
          ? "Confirm restore global defaults?"
          : UI_STRINGS.restoreGlobalDefaults,
      );
      restoreBtn.setAttribute("data-cb-role", "restore-global-defaults");
      restoreBtn.style.width = "100%";
      restoreBtn.style.marginTop = "5px";
      restoreBtn.addEventListener("click", () => {
        if (!confirmPending.restoreGlobal) {
          confirmPending.restoreGlobal = true;
          confirmPending.clear = false;
          renderPanel();
          return;
        }
        confirmPending.restoreGlobal = false;
        runtime.restoreGlobalDefaults();
        void callbacks.onApplyAndRefresh();
        renderPanel();
      });
      footer.appendChild(restoreBtn);
    }

    menu.appendChild(footer);
  };

  renderPanel();
  return menu;
}
