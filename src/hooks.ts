import { config } from "../package.json";
import { initMenus, unInitMenus } from "./modules/menu";
import { initPreferencePane } from "./modules/preferences";
import { initSettings, unInitSettings } from "./modules/settings";
import { initReader, refreshReaders, unInitReader } from "./modules/reader";
import { getThemeRuntime } from "./theme/runtime";
import { getLanguageRuntime } from "./modules/languageRuntime";
import { initLocale } from "./utils/locale";
import { migrateLegacyPrefs } from "./utils/migration";
import { showRestartDialog } from "./utils/window";

let unsubscribeThemeChange: (() => void) | null = null;

async function onStartup() {
  await Promise.all([
    Zotero.initializationPromise,
    Zotero.unlockPromise,
    Zotero.uiReadyPromise,
  ]);

  ztoolkit.log("插件启动...");

  migrateLegacyPrefs(Zotero.Prefs, config.prefsPrefix);

  const runtime = getThemeRuntime();
  runtime.init();
  // Expose the SINGLE ThemeRuntimeManager instance on addon.api so the native
  // Preferences window shares state directly with zero duplicate singletons.
  addon.api = {
    themeRuntime: runtime,
    languageRuntime: getLanguageRuntime(),
  };

  if (unsubscribeThemeChange) {
    unsubscribeThemeChange();
  }
  unsubscribeThemeChange = runtime.onDidChange(() => {
    void onRefreshReaders();
  });

  initLocale();

  initPreferencePane();

  initReader();

  initSettings();

  await Promise.all(
    Zotero.getMainWindows().map((win) => onMainWindowLoad(win)),
  );

  ztoolkit.log("插件初始化完成");
}

async function onMainWindowLoad(win: _ZoteroTypes.MainWindow): Promise<void> {
  // @ts-ignore This is a moz feature
  win.MozXULElement.insertFTLIfNeeded(`${config.addonRef}-mainWindow.ftl`);

  initMenus(win);
}

async function onMainWindowUnload(
  win: _ZoteroTypes.MainWindow,
): Promise<void> { }

function onShutdown(): void {
  if (unsubscribeThemeChange) {
    unsubscribeThemeChange();
    unsubscribeThemeChange = null;
  }

  unInitMenus();

  unInitSettings();

  unInitReader();

  ztoolkit.unregisterAll();
  // Remove addon object
  addon.data.alive = false;
  delete (Zotero as unknown as Record<string, unknown>)[config.addonInstance];
}

const onRefreshReaders = async (readers?: _ZoteroTypes.ReaderInstance[]) => {
  ztoolkit.log("触发刷新阅读器...");
  await refreshReaders(readers);
};

const onShowRestartDialog = showRestartDialog;

export default {
  onStartup,
  onShutdown,
  onMainWindowLoad,
  onMainWindowUnload,
  onRefreshReaders,
  onShowRestartDialog,
};
