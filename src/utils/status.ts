import { getPrefJSON, getPref, setPref } from "./prefs";
import {
  clearSparseOverride,
  resolveSparseBoolean,
  resolveSparseString,
  writeSparseBoolean,
  writeSparseString,
  type ColorKey,
  type HighlightKey,
  type SparsePrefStore,
} from "./itemPrefOverrides";

export {
  getCurrentItemStatus,
  toggleCurrentItemStatus,
  getHighlightStatus,
  setHighlightStatus,
  clearItemHighlightOverride,
  getItemColorSetting,
  setItemColorSetting,
  clearItemColorOverride,
  clearItemOverrides,
};

const zoteroPrefStore: SparsePrefStore = {
  getJSON: (key) => getPrefJSON(key) || {},
  setJSON: (key, value) => setPref(key, JSON.stringify(value)),
};

function getGlobalHighlightDefault(type: HighlightKey): boolean {
  switch (type) {
    case 'verbs':
      return Boolean(getPref("highlightVerbs"));
    case 'nouns':
      return Boolean(getPref("highlightNouns"));
    case 'conjunctions':
      return Boolean(getPref("highlightConjunctions"));
    case 'punctuation':
      return Boolean(getPref("highlightPunctuation"));
    case 'punctuationBold':
      return Boolean(getPref("punctuationBold"));
    default:
      return false;
  }
}

function getCurrentItemStatus(itemID: number): boolean {
  const bionicTemporaryData = getPrefJSON("bionicTemporaryData") || {};
  const explicit = bionicTemporaryData[itemID];
  if (typeof explicit === "boolean") {
    return explicit;
  }
  if (itemID === -1) {
    return false;
  }
  const item = Zotero.Items.get(itemID);
  if (!item) {
    return false;
  }
  const topLevelItem = Zotero.Items.getTopLevel([item])[0];
  if (topLevelItem && isDisabledLanguage(topLevelItem.getField("language") || "")) {
    return false;
  }
  // Respect global default preference when item has no explicit override
  return Boolean(getPref("enableBionicReader"));
}

function isDisabledLanguage(lang: string): boolean {
  const disabledLanguages = (
    (getPref("disableForLanguages") as string) || ""
  ).toLocaleLowerCase();
  if (!disabledLanguages) {
    return false;
  }
  const langSplitter = lang.includes("-") ? "-" : "_";
  const langPart = lang.split(langSplitter)[0].toLocaleLowerCase();
  if (!langPart) {
    return false;
  }
  return disabledLanguages.includes(langPart);
}

function toggleCurrentItemStatus(itemID: number): void {
  if (itemID === -1) {
    return;
  }

  const bionicTemporaryData = getPrefJSON("bionicTemporaryData") || {};
  // Use effective status (respecting global default) rather than assuming false
  const effectiveStatus = getCurrentItemStatus(itemID);
  bionicTemporaryData[itemID] = !effectiveStatus;
  setPref("bionicTemporaryData", JSON.stringify(bionicTemporaryData));

  // Refresh only readers showing this itemID when available
  const readersToRefresh = Zotero.Reader._readers.filter(
    (reader) => reader.itemID === itemID,
  );
  addon.hooks.onRefreshReaders(
    readersToRefresh.length > 0 ? readersToRefresh : undefined,
  );
}

/**
 * 获取当前文章的词性标注状态（只读、稀疏继承：未设置字段动态继承全局偏好，不写入偏好设置）
 */
function getHighlightStatus(itemID: number, type: HighlightKey): boolean {
  return resolveSparseBoolean(
    zoteroPrefStore,
    "highlightData",
    itemID,
    type,
    () => getGlobalHighlightDefault(type),
  );
}

/**
 * 设置当前文章的词性标注状态（稀疏覆盖：仅持久化用户显式修改的单个字段）
 */
function setHighlightStatus(itemID: number, type: HighlightKey, status: boolean): void {
  writeSparseBoolean(zoteroPrefStore, "highlightData", itemID, type, status);
}

/**
 * 清除单篇文献的高亮覆盖（未指定字段则清除该文献全部高亮覆盖），恢复继承全局默认（供 Phase 3 使用）
 */
function clearItemHighlightOverride(itemID: number, type?: HighlightKey): void {
  clearSparseOverride(zoteroPrefStore, "highlightData", itemID, type);
}

/**
 * 获取当前文章的词性颜色设置（只读、稀疏继承：未设置字段动态继承全局偏好，不写入偏好设置）
 */
function getItemColorSetting(itemID: number, type: ColorKey): string {
  return resolveSparseString(
    zoteroPrefStore,
    "colorData",
    itemID,
    type,
    () => getDefaultColor(type),
  );
}

/**
 * 设置当前文章的词性颜色设置（稀疏覆盖：仅持久化用户显式修改的单个字段）
 */
function setItemColorSetting(itemID: number, type: ColorKey, color: string): void {
  writeSparseString(zoteroPrefStore, "colorData", itemID, type, color);
}

/**
 * 清除单篇文献的颜色覆盖（未指定字段则清除该文献全部颜色覆盖），恢复继承全局默认（供 Phase 3 使用）
 */
function clearItemColorOverride(itemID: number, type?: ColorKey): void {
  clearSparseOverride(zoteroPrefStore, "colorData", itemID, type);
}

/**
 * 清除单篇文献全部高亮、颜色与单篇开关覆盖，恢复全面继承全局默认（供 Phase 3 使用）
 */
function clearItemOverrides(itemID: number): void {
  clearItemHighlightOverride(itemID);
  clearItemColorOverride(itemID);
  clearSparseOverride(zoteroPrefStore, "bionicTemporaryData", itemID);
}

/**
 * 获取默认颜色设置
 */
function getDefaultColor(type: ColorKey): string {
  switch (type) {
    case 'verb':
      return String(getPref("verbHighlightColor") || "#FF5252");
    case 'noun':
      return String(getPref("nounHighlightColor") || "#5252FF");
    case 'conjunction':
      return String(getPref("conjunctionHighlightColor") || "#FFA500");
    case 'punctuation':
      return String(getPref("punctuationHighlightColor") || "#FF00FF");
    default:
      return "#000000";
  }
}
