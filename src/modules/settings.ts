import { getPref } from "../utils/prefs";
import { getThemeRuntime } from "../theme/runtime";

export { initSettings, unInitSettings };

let prefsObservers: symbol[] = [];

/**
 * Authoritative configuration boundary:
 *  - Visual & master-enable keys below are ONE-WAY bridged from legacy
 *    `preferences.xhtml` controls into `ThemeRuntime` (`themeStorageV1`),
 *    which is the single authoritative store. `ThemeRuntime` NEVER writes back
 *    to these legacy prefs (zero bidirectional loops).
 *  - Non-visual runtime/safety prefs (`disableForLanguages`,
 *    `enableReaderToolbarButton`, `opacityContrast`, `weightContrast`,
 *    `weightOffset`, legacy `parsingOffset`) remain authoritative in `Zotero.Prefs`.
 */
const BRIDGED_VISUAL_PREFS = new Set([
  "enableBionicReader",
  "highlightVerbs",
  "highlightNouns",
  "highlightConjunctions",
  "highlightPunctuation",
  "punctuationBold",
  "verbHighlightColor",
  "nounHighlightColor",
  "conjunctionHighlightColor",
  "punctuationHighlightColor",
]);

const NON_VISUAL_RUNTIME_PREFS = [
  "disableForLanguages",
  "parsingOffset",
  "opacityContrast",
  "weightContrast",
  "weightOffset",
  "enableReaderToolbarButton",
];

const PREFS_TO_OBSERVE = [
  ...NON_VISUAL_RUNTIME_PREFS,
  ...BRIDGED_VISUAL_PREFS,
];

function initSettings() {
  if (prefsObservers.length > 0) {
    ztoolkit.log("设置监听器已注册，跳过重复注册");
    return;
  }
  ztoolkit.log("初始化设置监听器...");

  prefsObservers = PREFS_TO_OBSERVE.map((pref) => {
    ztoolkit.log(`注册首选项观察器: ${pref}`);
    return Zotero.Prefs.registerObserver(
      `${addon.data.config.prefsPrefix}.${pref}`,
      () => {
        ztoolkit.log(`首选项变更: ${pref}`);
        if (BRIDGED_VISUAL_PREFS.has(pref)) {
          getThemeRuntime().applyLegacyPrefChange(pref, getPref(pref));
        }
        addon.hooks.onRefreshReaders();
      },
      true,
    );
  });
}

function unInitSettings() {
  const toRemove = prefsObservers;
  prefsObservers = [];
  toRemove.forEach((observer) => {
    try {
      Zotero.Prefs.unregisterObserver(observer);
    } catch (e) {
      ztoolkit.log("注销首选项观察器失败:", e);
    }
  });
}
