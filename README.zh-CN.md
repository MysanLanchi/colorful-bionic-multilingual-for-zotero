# Colorful-Bionic Multilingual for Zotero

[English](./README.md) | **简体中文** | [Deutsch](./README.de.md)

一款面向 Zotero 10 & 11 的独立、纯离线 PDF 辅助阅读插件，将**词性着色（POS highlighting）**与**可调节的 Bionic Reading 风格词首强调**相结合，内置**浅色/深色主题与收藏夹继承体系**，并支持**开箱即用的英语与德语本地 NLP 识别**。

> **独立衍生项目声明：** Colorful-Bionic Multilingual for Zotero 是 [DrUsagi/Colorful-Bionic](https://github.com/DrUsagi/Colorful-Bionic)（其本身基于 [windingwind/bionic-for-zotero](https://github.com/windingwind/bionic-for-zotero)）的独立衍生版本，与 `DrUsagi` 或 `windingwind` **无隶属关系，亦非其官方发布或背书版本**。

<p align="center">
  <img src="./docs/screenshots/spring-garden-dark.webp" alt="Colorful-Bionic Multilingual 在 Zotero 10 深色模式下使用 Spring Garden 主题并展开 BIO 快捷面板" width="900">
</p>

---

## 核心功能

- **原生适配 Zotero 10 & 11：** 面向 Zotero 10 & 11（`10.0`–`11.*`，Gecko `>= 140` / PDF.js 5.7+），兼容 Gecko 153 `Services.scriptloader.loadSubScriptWithOptions`（并保留 `loadSubScript` 回退），使用原生 `MenuManager` 多窗口标签页解析接口及带故障熔断保护的 Canvas `showText` / `executeOperatorList` 钩子，异常时自动回退至原生 PDF 渲染。
- **纯本地离线处理：** 所有分词、词性识别与着色均在 Zotero 本地完成，不会向任何外部服务器或 API 发送文档文本，也无需安装 Python 环境或额外下载模型。
- **英德双语开箱即用：** 安装即可使用英语（`compromise@14.22.1`）和德语（`de-compromise@0.2.0`），并提供附件级语言路由（`Auto` / `English` / `Deutsch` / `Off`）。
- **词性着色与 Bionic 强调：** 支持六类视觉元素（**名词、动词、连词、形容词、副词、标点**）独立开关，并提供 **0%–100% 可调的 Bionic 强调比例**（`0%` 为纯着色模式；标点不参与单词词首加粗）。
- **三级稀疏继承配置：** 支持 **全局 → 收藏夹（递归父级继承） → 单篇 PDF（附件）** 分层覆盖与单项重置。
- **竖向分屏与深浅色实时同步：** 兼容 `_primaryView` 与 `_secondaryView` 分屏阅读；BIO 快捷面板在展开状态下可实时跟随浅色/深色页面切换。

---

## 配色主题

插件内置**五套主题**，每套均针对 Zotero 浅色白底页面与深色 PDF 画布（`#2E3440`）分别校准了浅色与深色两套色板。你可以：

- 在 **Golden Meadow**（默认）、**Spring Garden**、**Nord**、**Catppuccin**、**Solarized** 之间切换；
- 独立编辑**浅色**与**深色**模式配色；
- 单独启用或禁用任意词性类别与标点高亮；
- 自由调节 **Bionic 强调比例**（`0%`–`100%`）；
- 在**全局、收藏夹、单篇 PDF（附件）**三个层级按需应用配置；
- 使用系统原生颜色选择器自定义配色，或创建、重命名、导入/导出 JSON 自定义主题。

<p align="center">
  <img src="./docs/assets/theme-palettes-light.svg" alt="浅色模式五套内置主题（Golden Meadow、Spring Garden、Nord、Catppuccin、Solarized）六类词性色卡" width="900">
</p>

<p align="center">
  <img src="./docs/assets/theme-palettes-dark.svg" alt="深色模式五套内置主题（Golden Meadow、Spring Garden、Nord、Catppuccin、Solarized）六类词性色卡" width="900">
</p>

> 上述两张 SVG 色卡由 [`scripts/generate-theme-palettes.mjs`](./scripts/generate-theme-palettes.mjs) 直接从 `src/theme/schema.ts` 自动生成，未维护第二套色值。

---

## 语言支持

### 英语（`compromise@14.22.1`，MIT）
开箱即用的本地英语词性识别，覆盖全部六类视觉标签，支持多词话语标记与有界句子缓存。

<p align="center">
  <img src="./docs/screenshots/nord-light-english-paper.webp" alt="Zotero 10 中使用 Nord 浅色主题渲染英文开放获取学术论文并展开 BIO 快捷面板" width="900">
</p>
<p align="center"><sub>截图论文出处：Boutwell et al. (2017), <em>PLOS ONE</em> 12(8): e0183356, DOI: <code>10.1371/journal.pone.0183356</code>, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>。完整署名见 <a href="./docs/screenshots/ATTRIBUTION.md">docs/screenshots/ATTRIBUTION.md</a>。</sub></p>

### 德语（`de-compromise@0.2.0`，MIT）
通过 `DeCompromiseGermanAdapter` 接入轻量级、基于规则的 `de-compromise@0.2.0` 引擎，安装即可在本地离线使用。**公开版不包含任何私人训练模型权重或受限训练语料。** 纯英文阅读不会初始化德语适配器。

<p align="center">
  <img src="./docs/screenshots/spring-garden-light.webp" alt="Zotero 10 中使用 Spring Garden 浅色主题渲染德语示例 PDF" width="900">
</p>

### 自定义配色
通过系统原生颜色选择器实时调整单个词性类别的颜色，无需重新执行 NLP 分析。

<p align="center">
  <img src="./docs/screenshots/custom-color-picker.webp" alt="在 Catppuccin 浅色主题下使用系统原生颜色选择器自定义词性颜色" width="900">
</p>

<details>
  <summary><strong>更多截图（其他主题与混排文档）</strong></summary>
  <br>
  <p align="center">
    <img src="./docs/screenshots/golden-meadow-dark.webp" alt="Golden Meadow 默认主题在 Zotero 10 深色模式下的德语示例 PDF 效果" width="860"><br>
    <sub>Golden Meadow（默认主题，深色模式）</sub>
  </p>
  <p align="center">
    <img src="./docs/screenshots/catppuccin-light.webp" alt="Catppuccin 浅色主题在德英混排学术示例 PDF 上的效果" width="860"><br>
    <sub>Catppuccin（浅色模式，德英混排文本）</sub>
  </p>
  <p align="center">
    <img src="./docs/screenshots/solarized-dark-mixed-language.webp" alt="Solarized 深色主题在德英混排学术示例 PDF 上的效果" width="860"><br>
    <sub>Solarized（深色模式，德英混排文本）</sub>
  </p>
</details>

---

## 配置层级

| 层级 | 作用范围 |
| --- | --- |
| **全局（Global）** | 整个 Zotero 文库的默认主题与基础规则（采用稀疏配置；五套内置主题默认开启名词、动词、连词，Bionic 比例为 `50%`）。 |
| **收藏夹（Collection）** | 基于当前会话的阅读上下文，沿父收藏夹 → 子收藏夹递归继承并按需覆盖。 |
| **单篇 PDF（Attachment）** | 针对当前附件独立保存，绝不修改 Zotero 条目的原始元数据字段。 |

---

## 兼容性

| 项目 | 支持范围 |
| --- | --- |
| **Zotero** | `10.0` – `11.*`（Gecko `>= 140`；`1.2.1` 已通过 **Zotero 10** 与 **Zotero 11** 双版本人工 GUI 验收；不对未测试的 Zotero 7/8 做出兼容承诺） |
| **PDF 阅读器** | Zotero 标准 PDF 阅读器（单窗格及竖向分屏，浅色及深色页面主题） |
| **Zotero 阅读模式（Reading Mode）** | **不支持**（明确排除并自动跳过） |
| **外部运行环境** | 无需任何外部依赖（运行时不需要 Python、Node.js 或外部 NLP 服务） |

---

## 安装、手动更新与卸载

> **与其他 Colorful-Bionic 版本冲突提示：** 请**不要**同时启用两个 Colorful-Bionic 或 Bionic-for-Zotero 插件。两者都会修改 PDF.js 的 `CanvasGraphics.showText`。本插件使用独立渲染标识（`colorful-bionic-multilingual:showText:v1`），检测到其他版本处于激活状态时会主动中止，不会覆盖或卸载对方补丁；启用本插件前请先禁用旧版本。

### 安装
1. 下载 `colorful-bionic-multilingual-1.2.1.xpi`，并在 GitHub Releases 发布后核对对应的 `SHA256SUMS.txt` 校验值。
      **[下载最新版本](https://github.com/MysanLanchi/colorful-bionic-multilingual-for-zotero/releases)**
   ⚠️请在**Assets**中下载`.xpi.` 文件
3. 打开 Zotero 10 或 11 的 **工具 → 插件**（**Tools → Plugins**）。
4. 点击右上角齿轮图标，选择 **从文件安装插件…**。
5. 选择 `.xpi` 文件，按提示重启 Zotero，打开 PDF 后点击工具栏的 **BIO** 按钮即可。

### 手动更新
本版本采用**手动更新策略**，不包含 GitHub 自动更新、自动下载或任何遥测功能。由于 Zotero 10/11 强制要求 `manifest.json` 中提供合法的 `https://` `applications.zotero.update_url` 字段，本包使用 RFC 6761 永久保留的不可解析域名 `https://colorful-bionic-multilingual.invalid/update.json` 作为占位符。更新时请手动下载经校验的新版 `.xpi` 覆盖安装。

### 卸载
在 **工具 → 插件** 中禁用或移除 **Colorful-Bionic Multilingual**，重新打开已打开的 PDF 标签页即可自动恢复原生 PDF.js 渲染。原始 PDF、批注、笔记及 Zotero 数据库均不会被修改。

---

## 已知局限

- **轻量级德语识别引擎（`de-compromise@0.2.0`）：** 默认德语引擎是轻量级规则词性标注器，并非完整句法分析器。可分动词、复合词、分词边界及语境歧义可能出现误标。测试中观察到的典型现象包括：
  - 关联连词结构 `Sowohl ... als auch` 中的 `Sowohl` 被标为 `Noun`；
  - 罕见或习惯用法的可分动词小品词（如 `schlägt fehl` 中的 `fehl`）被标为 `Adverb`，未识别为 `PTKVZ`/`verb`；
  - 副词性现在分词 `anschließend` 被标为 `Verb`/`Participle`；
  - 时间副词 `heute`、`morgen` 被标为 `Date`（映射为 `other`）；
  - 法律符号 `§` 原始标签为 `Adverb`（已通过适配器标点/符号防护规则归为 `PUNCT`/`other`）。
- **英语词性识别（`compromise@14.22.1`）：** 在复杂句法歧义、数学公式或 OCR 质量较差的文本中可能偶发误标。
- **Zotero 阅读模式：** 当前明确不支持并自动跳过。
- **设置窗口全局色盘：** 设置窗口中的全局颜色选择器编辑的是浅色色板；如需分别编辑浅色和深色色板，请使用阅读器中的 **BIO** 快捷面板。
- **非拉丁文字：** 默认通过 `disableForLanguages` 对中日韩语言（`zh-CN,zh-TW,ja-JP,ko-KR`）关闭。
- **单版本独占渲染：** 不支持两个 Colorful-Bionic 插件同时接管同一 PDF 窗口渲染。

---

## 自定义本地 NLP 引擎（开发者扩展）

当前公开版本**不面向普通用户提供导入任意本地模型的图形界面**，也不包含动态代码加载或训练平台。

**开发者**如需接入自行训练的模型或其他 NLP 引擎，可在源码层实现 `LanguageAdapter` 接口（`src/nlp/types.ts`），通过 `LanguageRuntimeManager` 的 `createGermanAdapter` 注入点替换引擎并重新构建 `.xpi`。完整的输入输出契约、UTF-16 字符偏移要求、最小示例与模型许可证责任说明，请见 **[docs/CUSTOM_NLP_ADAPTER.md](./docs/CUSTOM_NLP_ADAPTER.md)** 与 **[GERMAN_MODEL_GUIDE.md](./GERMAN_MODEL_GUIDE.md)**。

---

## 从源码构建与参与贡献

完整的可复现构建步骤（`npm ci`、`npx tsc --noEmit`、`npm test` 以及基于 `SOURCE_DATE_EPOCH` 的 `npm run build:public`）请参阅 **[BUILD.md](./BUILD.md)**。

仓库公开后欢迎提交 Issue 或 Pull Request（请勿附带受版权保护的 PDF、个人路径、凭据或未清查授权的模型权重）。

---

## 致谢、许可证与 AI 辅助开发声明

- **项目仓库：** [MysanLanchi/colorful-bionic-multilingual-for-zotero](https://github.com/MysanLanchi/colorful-bionic-multilingual-for-zotero)
- **开源协议：** [GNU Affero General Public License v3.0 或更高版本（`AGPL-3.0-or-later`）](./LICENSE)。打包进 `.xpi` 的运行时依赖（`compromise`、`de-compromise`、`efrt`、`suffix-thumb`、`zotero-plugin-toolkit`）均为 `MIT` 协议，其原始版权声明与完整许可文本已随包收录于 [`THIRD_PARTY_LICENSES.md`](./THIRD_PARTY_LICENSES.md)。
- **上游项目：**
  - [DrUsagi/Colorful-Bionic](https://github.com/DrUsagi/Colorful-Bionic)（`v1.1.0`，commit `e82cd91c62811be9c2f69f026caa570bcf3f7b24`），作者 DrUsagi (Shaohui Wang)
  - [windingwind/bionic-for-zotero](https://github.com/windingwind/bionic-for-zotero)，作者 windingwind
- **版权与声明：** 见 [COPYRIGHT.md](./COPYRIGHT.md)、[NOTICE.md](./NOTICE.md) 和 [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md)。
- **截图署名：** 见 [docs/screenshots/ATTRIBUTION.md](./docs/screenshots/ATTRIBUTION.md)。
- **维护者与 AI 辅助开发声明：** 由 [`MysanLanchi`](https://github.com/MysanLanchi)（*碳基小模型*）维护。本衍生项目的 Zotero 10 适配、PDF 文本规划架构、主题系统、德语适配器接入、自动化测试、审计与文档中有大量内容在人类维护者的直接需求制定、监督、代码审查与实机验收下借助 AI 编程与审查工具完成。新增原创部分的法定版权仅归自然人维护者 `MysanLanchi` 所有；AI 工具不是自然人作者，不列为版权持有者（详见 [COPYRIGHT.md](./COPYRIGHT.md)）。
