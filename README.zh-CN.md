# MN Ink · Tablet 数位板版（MarginNote 5）

[English](README.md) · 简体中文

在 Mac 上用 XPPen 书写，同步学习集后，即可在 iPad 上用 Apple Pencil 和 MarginNote 自带的工具继续编辑。本分支把 PDF 页面和脑图背景上的自由手写保存为学习集中的原生 PencilKit 笔迹，支持画笔、铅笔和荧光笔。

## 在 Mac 上安装

已验证的环境为 macOS 27、MarginNote 5 和 XPPen 驱动。在本仓库 `xppen` 分支的根目录下，使用 Node.js 与包含 macOS 27 SDK 的 Xcode 命令行工具，同时构建插件和桥接程序。

```sh
npm run build:tablet
```

1. 将 `dist/MN Ink Tablet Bridge.app` 复制到 `~/Applications/`，打开该程序，然后在「系统设置 → 隐私与安全性 → 输入监控」中允许它读取数位笔输入。
2. 用 MarginNote 打开 `dist/MNInk-Tablet-v<版本号>.mnaddon`，确认安装或更新。
3. 打开学习集，选择 **MN Ink · Tablet**。桥接程序的菜单应显示 **Connected to MN Ink**。

插件与桥接程序共用一个本机配对密钥。两份构建产物都包含该密钥，请私下留存。更新时沿用同一份仓库和密钥。首次安装、签名和数位笔压感与倾角的检查方法见 [Mac 安装指南（英文）](native/macos/README.md#build-and-install)。

## 在 Mac 上书写，在 iPad 上继续编辑

如果分页 PDF 上的原生手写保存中断，重新打开原页面和原手写层后，Mac 端会核对未改动的笔迹并尝试恢复。请同时更新插件与桥接程序。[原生保存与恢复检查（英文）](native/macos/README.md#large-drawings-recovery-and-undo)

- **选择手写层。** 将 MN Ink 保持在**默认图层**，再用 **MarginNote 自带的手写层菜单**选择要写入的图层。PDF 和脑图共用一套工具栏，可以直接在任一侧落笔。双页阅读时，每一笔都应在落笔的那一页内完成。
- **调整笔刷。** 再点一次当前工具，可设置笔刷、不透明度以及 PDF 和脑图各自的粗细。用钢笔轻写或重写可以改变线宽。开启倾斜响应后，侧锋书写会改变笔触形状。书写时由 PencilKit 实时渲染，抬笔后由 MarginNote 保存。[笔刷设置与原生笔型（英文）](native/macos/README.md#brushes-and-native-ink)
- **擦除与缩放。** 使用 MN Ink 工具栏上的橡皮擦或受支持的 XPPen 笔尾橡皮，笔迹会随擦除动作消失。支持整笔擦除、局部擦除和只擦荧光笔。在 MN Ink 中点一次撤销，即可恢复这一次连续擦除的原生笔迹。工具栏默认竖排在右侧，拖动点状手柄可移动位置。在任一侧用 Mac 触控板捏合可缩放该窗格。
- **在 iPad 上接着写。** iPad 上只需 MarginNote 和 Apple Pencil。打开同步后的学习集，用 MarginNote 自带的画笔、套索或橡皮擦编辑原生笔迹。Apple Pencil 做出的修改会随学习集同步回 Mac。要编辑**卡片内**的笔迹，请打开该卡片的手写编辑器。[iPad 原生手写编辑说明（英文）](native/macos/README.md#editable-handwriting-on-the-ipad)

## MarginNote 更新后

桥接程序会自动检查正在运行的 Mac 版 MarginNote。只要接口保持兼容，通常无需更新插件就能继续使用原生手写。插件还会检查当前画布。如果原生书写暂停，请查看相应窗格内的提示或桥接程序菜单栏中的警告三角形。点击「复制报告」即可在请求修复时提供版本及故障信息。报告不包含文档名称、学习集标识或笔迹。[兼容性检查（英文）](native/macos/README.md#after-a-marginnote-update)

## 何时使用 MN Ink 图层

如果希望用插件套索旋转笔迹、改颜色或将笔迹绑定到卡片，可以写在自定义 MN Ink 图层上。自动识别出的规整图形也由插件存储，即使它们画在默认图层上。要选择或移动原生手写笔迹，请用 MarginNote 自带的套索。尺子、格子纸和临时激光笔可从书写工具栏打开。

## 开发与致谢

`npm test` 运行 JavaScript 与无头 Chrome 测试。在 macOS 上，`npm run test:tablet` 检查桥接程序、PencilKit 和与桥接程序配对的 WebKit 书写视图。[从数位笔输入到原生笔迹（英文）](native/macos/README.md#how-it-works) · [更新记录](CHANGELOG.md)

本分支基于 Xiaoran Li 开发的 MN Ink 插件。插件图层的笔刷渲染使用 perfect-freehand。[原版 MN Ink](https://github.com/Jacky1n7/mn-ink) · [perfect-freehand](https://github.com/steveruizok/perfect-freehand) · [MIT 许可证](LICENSE)
