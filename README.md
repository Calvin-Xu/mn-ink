<p align="center">
  <img src="assets/banner.png" alt="MN Ink — 在 MarginNote 上像 GoodNotes 一样手写" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-0a84ff?style=flat-square"></a>
  <img alt="MarginNote 4" src="https://img.shields.io/badge/MarginNote-4.4%2B-1d2a4a?style=flat-square">
  <img alt="Platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20iPadOS-1d2a4a?style=flat-square">
  <img alt="Storage" src="https://img.shields.io/badge/storage-inside%20the%20notebook-ffd60a?style=flat-square">
</p>

<p align="center"><b>简体中文</b> · <a href="README.en.md">English</a></p>

**在 Mac 上用数位板书写。** 配套桥接程序让 MN Ink 能读取数位笔的压感、倾斜角度和笔尾橡皮擦信号。在 macOS 13 及以上版本，选择 MN Ink 的默认图层，再用画笔、铅笔或荧光笔在 PDF 页面或脑图背景上书写，即可看到 PencilKit 实时渲染的原生笔迹。抬笔后，笔迹会保存到 MarginNote 当前选中的手写层。同步学习集后，可以在 iPad 上用 Apple Pencil 和 MarginNote 自带的工具继续编辑。[笔刷与原生笔迹（英文）](native/macos/README.md#brushes-and-native-ink)

---

**MN Ink** 是一个 MarginNote 4 插件：把 Notability / GoodNotes 那样的书写体验带进 MarginNote——压感笔刷、画完按住自动规整图形、根号自动整齐、GoodNotes 式套索、局部橡皮擦、格子纸、激光笔，**脑图和 PDF 页面都能写**。

MN Ink 自己的笔迹以矢量绘制，随脑图和 PDF 滚动，放大也清晰。这些插件笔迹可以存入笔记本的一张隐藏笔记。原生笔迹由 MarginNote 的手写层管理。

## ✨ 功能

| | |
| --- | --- |
| ✒️ **笔刷** | 普通、等宽、钢笔、毛笔、铅笔、**水彩**、**蜡笔**；像 MN 一样可以**复制出任意多支笔**；每支笔单独设**不透明度**、**脑图 / PDF 分开的粗细**、**直线（关 / 自动 / 始终）**、**消失模式**、**完美图形**；压感灵敏度 0–100% |
| 📏 **尺子** | 拖动、旋转（15° 吸附），贴着尺子边画出笔直的线 |
| 🗂 **图层** | 新建、重命名、隐藏、删除 MN Ink 插件图层。原生笔迹的目标图层在 MarginNote 的手写层菜单里选择。 |
| 🖐 **手 / 手势** | 拖动画布；双击卡片聚焦；双指轻点撤销、三指轻点重做；**防手掌误触**（手掌搭在屏幕上不会拖动画面、不会误撤销） |
| 🖍 **荧光笔** | 半透明、永远在字下面；可开「自动拉直」，或画完按住拉直 |
| 📐 **图形** | 画完按住半秒 → 规整成直线、箭头、**圆弧**（两端吸附、弦自动拉正）、圆、椭圆、矩形、三角形、多边形、折线；**按住后继续拖动可微调**（改长度方向、大小、弧长）；图形工具下每笔自动识别，支持虚线辅助线 |
| √ **根号** | 写完自动变成规整的根号（按作者本人的手写习惯校准），拖动可拉长横线 |
| 🧲 **吸附** | 端点 / 角点吸附到其他图形的节点和格点；直线 15° 角度吸附，接近水平竖直自动拉正 |
| ⭕ **套索（GoodNotes 式）** | **碰到插件笔迹的任何一点就选中**。支持手绘套索和矩形框选，可按手写、荧光笔、图形筛选。选中后可移动、缩放、**旋转**、改颜色、拷贝、剪切、粘贴、再制、删除、**转为卡片**或**绑定到卡片**。单个图形可直接拖动**节点**。 |
| 🩹 **橡皮擦** | 整笔擦除 / 局部擦除（把笔画切开）；只擦荧光笔；擦完自动切回；**涂抹擦除**（像 GoodNotes：用笔在字上来回涂抹，连同涂抹线一起擦掉） |
| 🎨 **颜色** | 常用色 + 最近使用 + 28 色调色板 + **16 进制输入** + 系统取色器 + **吸管**（从已有笔迹取色） |
| 🔴 **激光笔** | 演示用的发光轨迹，松手后自动消失，不留痕迹 |
| 🗒 **书写背景** | 方格 / 点阵 / 横线，三档大小，只在书写时显示 |
| 📄 **PDF 页面** | 脑图和 PDF 同屏时，在哪一侧落笔就在哪一侧书写。PDF 笔迹随页面移动。 |

## ✅ 与 MarginNote 自带画笔逐项对照

| MarginNote 自带 | MN Ink |
| --- | --- |
| 钢笔：Normal / Mono / Fountain | 普通 / 等宽 / 钢笔（另有毛笔） |
| 铅笔：Pencil / Water / Crayon | 铅笔 / 水彩 / 蜡笔 |
| 荧光笔 | 荧光笔（总在字下面） |
| 颜色 + 吸管 | 常用色、最近使用、调色板、16 进制、系统取色器、吸管 |
| 粗细 Doc / Map / Card | 每支笔脑图、PDF 分开设置（10%–400%） |
| 不透明度 | 每支笔 10%–100% |
| Ruler 尺子 | 尺子（拖动、旋转、沿边画直线） |
| Straight Line 关 / 自动 / 始终 | 同上 |
| Vanish Mode 消失模式 | 同上 |
| Perfect Shape 完美图形 | 同上，另有圆弧、箭头、根号、按住后拖动微调 |
| Clone As New Tool / Delete | 复制为新工具 / 删除工具 |
| 橡皮：整笔 / 局部 | 整笔 / 局部，另有只擦荧光笔、擦完切回、涂抹擦除 |
| 套索：创建卡片、绑定到卡片、颜色、剪切、拷贝、删除 | 插件套索对插件笔迹支持这些操作，另有旋转、缩放、再制、粘贴、按类型选择、矩形框选 |
| 手（拖动画布） | 手工具 + 手指平移缩放 |
| 草稿图层（Sketch Layers） | 图层：新建、重命名、隐藏、删除 |
| 绑定到选中的卡片 / 双击卡片聚焦 / 脑图手势 | 插件笔迹可绑定到卡片。支持双击聚焦、双指撤销、三指重做。 |
| 撤销 / 重做 | 存入隐藏笔记的插件笔迹通过 MarginNote 的历史记录撤销和重做。 |
| — | 格子纸、激光笔、GoodNotes 式套索、节点编辑、吸附、根号整齐 |

还没做的：套索里的 **Text from AI**（手写识别成文字）——插件拿不到 MarginNote 的 AI 接口；以及卡片内（Card）书写。

## 🔗 与 MarginNote 深度融合

- **书写按钮快捷方式。** 在支持的布局中，可以用 MarginNote 的书写按钮打开或关闭 MN Ink。需要使用原生手写工具时，在插件设置里选择「暂时用 MN 自带笔」。
- **插件笔迹的存储。** MN Ink 按卡片或 PDF 页面将插件笔迹写入隐藏的「笔迹存储」笔记。写入后，MarginNote 的备份、iCloud 同步和 `.marginpkg` 导出都会包含这些笔迹。对这张笔记的修改可以通过 MarginNote 的历史记录撤销。
- **卡片锚点。** 绑定到卡片的插件笔迹会随卡片移动、随分支折叠而隐藏。写在脑图背景上的原生笔迹保留在背景上。

## 🚀 安装

在 Mac 上使用数位板，请安装配套的插件和 **MN Ink Tablet Bridge**。同步后的原生笔迹可直接用 iPad 上的 MarginNote 编辑。[构建与安装 Mac 数位板版本（英文）](native/macos/README.md#build-and-install)

如需在设备上单独使用 MN Ink 插件，请按以下步骤安装。

1. MarginNote → 设置 → Extension → 打开 **Allow uncertified extensions**（iPad 上同样要开）。
2. 下载 [`MNInk.mnaddon`](https://github.com/Jacky1n7/mn-ink/releases/latest/download/MNInk.mnaddon)，用 MarginNote 打开（Mac 双击；iPad 用隔空投送 / 文件 App 选 MarginNote），按提示重启。
3. 打开笔记本，点插件栏里的笔形图标（或直接点 MarginNote 自己的笔），开始书写；「完成」退出。

## ✍️ 用法速查

- **再点一次当前工具** → 打开它的设置（笔型、压感、线型、擦除方式、套索方式……）。
- **再点一次当前颜色 / 粗细** → 调色板 / 粗细滑块。
- **画完别抬笔，停半秒** → 规整图形；**接着拖** → 微调。
- **手指**：单指平移、双指缩放（只有 Apple Pencil 会落笔，手掌不会误画）。Mac 触控板双指滑动平移、捏合缩放。
- 工具条左边的 ⋮⋮ 把工具条移到顶部 / 底部。
- 快捷键（Mac）：P 笔 · H 荧光笔 · S 图形 · E 橡皮 · L 套索 · K 激光笔 · G 背景 · ⌘Z / ⇧⌘Z · ⌘C / ⌘X / ⌘V / ⌘D · Delete · Esc。

## ⚙️ 原理

下图是 MN Ink 存储和显示插件笔迹的流程。

```
Apple Pencil ─▶ 透明书写层（WebView：压感、合并事件、预测点、实时笔画、图形识别）
                     │ mnink://… 消息（逐批确认，不丢包）
                     ▼
              MN Ink 插件（JSB）──▶ CAShapeLayer 画进 MindMapCanvas / PDF 内容层
                     │
                     └──▶ 隐藏的「笔迹存储」笔记（UndoManager.undoGrouping → MarginNote 撤销 / 备份 / 同步）
```

- 插件用同一组笔刷参数绘制实时预览和已保存的插件笔迹。[perfect-freehand](https://github.com/steveruizok/perfect-freehand)
- 插件可以把脑图笔迹绑定到卡片。PDF 插件笔迹以页面片段为锚点，坐标按页宽归一化，缩放后重新绘制保持清晰。
- 插件无法直接设置笔记的「隐藏」标记，所以存储笔记是克隆一张已有的隐藏笔记得来的。

## ⚠️ 已知限制

- **Apple Pencil 双击切换橡皮做不到**：MarginNote 不给插件开放 Pencil 双击（UIPencilInteraction）。可以用涂抹擦除代替。
- 在 macOS 27 及以上版本，连接桥接程序并选中 MN Ink 默认图层后，工具栏橡皮和数位笔的笔尾橡皮都可擦除当前 MarginNote 手写层上的笔迹。选择或移动原生笔迹时，使用 MarginNote 自带的套索。
- 插件笔迹的存储笔记会出现在 MarginNote 的 **AI 对话历史**里，标题是「✒️ MN Ink 手写笔迹存储（请勿删除）」。误删后可以用 ⌘Z 撤销，插件也会用内存中的笔迹自动重建。
- 笔记本里还没有隐藏笔记时，MN Ink 会先把插件笔迹存在本机文件里，之后再迁入笔记本。
- PDF 书写支持纵向滚动、横向翻页和双页模式。双页模式下，笔画会保存在落笔的页面和所选的 MarginNote 手写图层。开启 MN Ink 时，可在 PDF 上方用触控板双指捏合缩放。
- 插件使用 MarginNote 未公开的视图结构。原版插件测试过 MarginNote 4.4.6，Mac 数位板版本测试过 5.0.3。MarginNote 更新后可能需要适配。

## 🛠 开发

```bash
npm test                       # 图形识别 + 存储层单测 + 无头 Chrome 页面交互测试
npm run build                  # 发布版 → dist/MNInk-v<版本>.mnaddon
npm run build:dev              # 开发版：带热更新通道（不要分发）
node scripts/dev.mjs push      # 不重启 MarginNote，热更新全部代码和页面
node scripts/dev.mjs eval '<js>'
node scripts/make-banner.mjs   # 用真实笔刷算法生成 README 首图
```

会让 MarginNote 直接崩溃（无法 try/catch）的调用记录在 `addon/src/40-render.js` 文件头。开发版的热更新通道经 [MN Agent Bridge](https://github.com/Jacky1n7/marginnote-agent-bridge) 的回执程序返回结果。

## 🙏 致谢

- [perfect-freehand](https://github.com/steveruizok/perfect-freehand)（MIT）——压感笔画轮廓算法，原样内置于 `vendor/`。
- [mn-docs](https://mn-docs.museday.top)——社区维护的 MarginNote 插件 API 文档。
- MarginNote 团队与 [MarginNote 中文社区](https://bbs.marginnote.com.cn)。

## 📄 许可

[MIT](LICENSE) © 2026 Xiaoran Li ([@Jacky1n7](https://github.com/Jacky1n7))。MarginNote 是 MarginNote 团队的商标，本项目与其无隶属关系。
