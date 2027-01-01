import { getThemeRuntime, type ThemeRuntimeManager } from "../theme/runtime";

export {
  initMenus,
  unInitMenus,
  resolveActiveReaderForMenu,
  getGlobalMenuChecked,
  toggleGlobalMenuMasterEnabled,
  getCurrentItemMenuChecked,
  toggleCurrentItemMenuMasterEnabled,
};

let registeredMenuID: string | false = false;

export interface MenuReaderLike {
  tabID?: string;
  itemID?: number;
  type?: string;
  _iframeWindow?: any;
  _internalReader?: any;
}

function setMenuItemChecked(elem: Element, checked: boolean): void {
  if (checked) {
    elem.setAttribute("checked", "true");
  } else {
    elem.removeAttribute("checked");
  }
}

/**
 * Resolves the active PDF Reader and attachment itemID for Zotero's View menu.
 * Prefers the currently selected tab (`selectedTabID`) so multiple tabs of the
 * same attachment with distinct collection contexts resolve accurately; falls back
 * to matching `contextItemID` in `readers`, then to a minimal `{ itemID }` handle.
 */
function resolveActiveReaderForMenu(options: {
  contextItemID?: number | null;
  readers?: readonly MenuReaderLike[];
  selectedTabID?: string | null;
}): { reader: MenuReaderLike | null; itemID: number | null } {
  const readers = options.readers ?? [];
  const selectedTabID =
    typeof options.selectedTabID === "string" && options.selectedTabID
      ? options.selectedTabID
      : null;
  const ctxId =
    typeof options.contextItemID === "number" &&
    Number.isInteger(options.contextItemID) &&
    options.contextItemID > 0
      ? options.contextItemID
      : null;

  if (selectedTabID) {
    const byTab = readers.find(
      (r) =>
        r &&
        r.tabID === selectedTabID &&
        (r.type === undefined || r.type === "pdf"),
    );
    if (byTab) {
      const id =
        typeof byTab.itemID === "number" &&
        Number.isInteger(byTab.itemID) &&
        byTab.itemID > 0
          ? byTab.itemID
          : ctxId;
      return { reader: byTab, itemID: id };
    }
  }

  if (ctxId) {
    const byItem = readers.find(
      (r) =>
        r &&
        Number(r.itemID) === ctxId &&
        (r.type === undefined || r.type === "pdf"),
    );
    if (byItem) {
      return { reader: byItem, itemID: ctxId };
    }
    return { reader: { itemID: ctxId }, itemID: ctxId };
  }

  return { reader: null, itemID: null };
}

function getGlobalMenuChecked(runtime: ThemeRuntimeManager): boolean {
  runtime.init();
  return runtime.resolveGlobal("light").masterEnabled;
}

function toggleGlobalMenuMasterEnabled(
  runtime: ThemeRuntimeManager,
  refreshReadersFn: () => unknown,
): boolean {
  runtime.init();
  const next = !runtime.resolveGlobal("light").masterEnabled;
  runtime.setScopeMasterEnabled("global", {}, next);
  refreshReadersFn();
  return next;
}

function getCurrentItemMenuChecked(
  runtime: ThemeRuntimeManager,
  reader: MenuReaderLike,
): boolean {
  runtime.init();
  return runtime.resolveForReader(reader, reader._iframeWindow).masterEnabled;
}

function toggleCurrentItemMenuMasterEnabled(
  runtime: ThemeRuntimeManager,
  reader: MenuReaderLike,
  itemID: number,
  refreshReadersFn: () => unknown,
): boolean {
  runtime.init();
  const current = runtime.resolveForReader(reader, reader._iframeWindow).masterEnabled;
  const next = !current;
  runtime.setScopeMasterEnabled("item", { itemID }, next);
  refreshReadersFn();
  return next;
}

function getMenuTargetFromZotero(
  context: _ZoteroTypes.MenuManager.MenubarMenuContext,
): { reader: MenuReaderLike | null; itemID: number | null } {
  const rawItemID = context.items?.[0]?.id;
  const selectedTabID = (() => {
    try {
      const menuWin = context.menuElem?.ownerDocument?.defaultView as any;
      return (
        menuWin?.Zotero_Tabs?.selectedID ??
        (Zotero.getMainWindow?.() as any)?.Zotero_Tabs?.selectedID ??
        null
      );
    } catch {
      return null;
    }
  })();
  const readers = (() => {
    try {
      return (Zotero.Reader?._readers ?? []) as MenuReaderLike[];
    } catch {
      return [];
    }
  })();
  return resolveActiveReaderForMenu({
    contextItemID: typeof rawItemID === "number" ? rawItemID : null,
    readers,
    selectedTabID,
  });
}

function initMenus(_win?: _ZoteroTypes.MainWindow): void {
  if (registeredMenuID) {
    return;
  }

  registeredMenuID = Zotero.MenuManager.registerMenu({
    menuID: `${addon.data.config.addonRef}-reader-menu`,
    pluginID: addon.data.config.addonID,
    target: "main/menubar/view",
    menus: [
      { menuType: "separator", enableForTabTypes: ["reader/pdf"] },
      {
        menuType: "menuitem",
        l10nID: `${addon.data.config.addonRef}-menu-enableBionic`,
        enableForTabTypes: ["reader/pdf"],
        onShowing: (_ev, context) => {
          context.menuElem.setAttribute("type", "checkbox");
          setMenuItemChecked(
            context.menuElem,
            getGlobalMenuChecked(getThemeRuntime()),
          );
        },
        onCommand: () => {
          toggleGlobalMenuMasterEnabled(getThemeRuntime(), () =>
            addon.hooks.onRefreshReaders(),
          );
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${addon.data.config.addonRef}-menu-enableBionicForCurrentItem`,
        enableForTabTypes: ["reader/pdf"],
        onShowing: (_ev, context) => {
          const { reader, itemID } = getMenuTargetFromZotero(
            context as _ZoteroTypes.MenuManager.MenubarMenuContext,
          );
          if (!reader || !itemID) {
            context.setVisible(false);
            return;
          }
          context.menuElem.setAttribute("type", "checkbox");
          setMenuItemChecked(
            context.menuElem,
            getCurrentItemMenuChecked(getThemeRuntime(), reader),
          );
        },
        onCommand: (_ev, context) => {
          const { reader, itemID } = getMenuTargetFromZotero(
            context as _ZoteroTypes.MenuManager.MenubarMenuContext,
          );
          if (!reader || !itemID) {
            return;
          }
          toggleCurrentItemMenuMasterEnabled(
            getThemeRuntime(),
            reader,
            itemID,
            () => addon.hooks.onRefreshReaders(),
          );
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${addon.data.config.addonRef}-menu-refreshReaders`,
        enableForTabTypes: ["reader/pdf"],
        onCommand: () => {
          addon.hooks.onRefreshReaders();
        },
      },
    ],
  });
}

function unInitMenus(): void {
  if (registeredMenuID) {
    Zotero.MenuManager.unregisterMenu(registeredMenuID);
    registeredMenuID = false;
  }
}
