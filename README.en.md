<p align="center">
  <img src="assets/banner.png" alt="MN Ink — handwrite in MarginNote like in GoodNotes" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-0a84ff?style=flat-square"></a>
  <img alt="MarginNote 4" src="https://img.shields.io/badge/MarginNote-4.4%2B-1d2a4a?style=flat-square">
  <img alt="Platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20iPadOS-1d2a4a?style=flat-square">
  <img alt="Storage" src="https://img.shields.io/badge/storage-inside%20the%20notebook-ffd60a?style=flat-square">
</p>

<p align="center"><a href="README.md">简体中文</a> · <b>English</b></p>

**Drawing tablets on macOS.** The paired bridge brings tablet pressure, tilt and supported pen erasers to MN Ink. On MN Ink’s default layer, write with a pen, pencil or marker on a PDF page or the mind-map background. On macOS 13 or later, the bridge uses PencilKit to preview native freehand strokes as you draw. MarginNote saves them in its selected handwriting layer. After syncing the study, you can edit them with Apple Pencil in MarginNote on iPad. [Brushes and native ink](native/macos/README.md#brushes-and-native-ink)

---

**MN Ink** is a MarginNote 4 add-on that brings Notability / GoodNotes-style handwriting to MarginNote: pressure brushes, hold-to-snap shapes, tidy square roots, a GoodNotes-style lasso, a partial eraser, grid paper and a laser pointer — **on mind maps and on PDF pages**.

MN Ink renders its own strokes as vectors that stay sharp as you scroll and zoom. These add-on strokes can be stored in a hidden notebook note. MarginNote manages native handwriting in its own handwriting layers.

## ✨ Features

| | |
| --- | --- |
| ✒️ **Brushes** | fountain pen (pressure), ballpoint, brush (tapered), pencil; **pressure sensitivity 0–100 %**; each size preset adjustable **10 %–400 %** |
| 🖍 **Highlighter** | translucent, always below the ink; optional auto-straighten, or hold to straighten |
| 📐 **Shapes** | hold still after a stroke → line, arrow, **arc** (ends snap, chord straightened), circle, ellipse, rectangle, triangle, polygon, polyline; **keep dragging to adjust** (length, angle, size, sweep); shape tool recognises every stroke, dashed guide lines |
| √ **Square roots** | a written √ turns into a clean radical (tuned on real handwriting); drag to extend the bar |
| 🧲 **Snapping** | ends and corners snap to other shapes' nodes and to the grid; 15° angle steps, near-horizontal / vertical lines straighten |
| ⭕ **Lasso (GoodNotes style)** | Select add-on strokes by touching them with a freehand or rectangular lasso. Filter by handwriting, highlighter or shapes. Move, resize, **rotate**, recolour, copy, cut, paste, duplicate or delete the selection, or drag a single shape’s **nodes**. |
| 🩹 **Eraser** | whole-stroke or partial (cuts strokes); highlighter-only; auto-switch back; **scribble to erase** (as in GoodNotes: scribble over writing to erase it) |
| 🎨 **Colours** | favourites + recent + 28-colour palette + **hex input** + system picker |
| 🔴 **Laser pointer** | glowing trail for presenting; fades away, never saved |
| 🗒 **Writing paper** | squares / dots / lines in three sizes, shown only while writing |
| 📄 **PDF pages** | Write directly on the PDF or mind map in split view. PDF ink stays with its page. |

## 🔗 Deep MarginNote integration

- **Optional pen-button shortcut.** In supported layouts, MarginNote’s pen buttons open or close MN Ink. To use MarginNote’s native tools, choose Settings → 暂时用 MN 自带笔.
- **Palm rejection**: a hand resting on the iPad neither pans the view nor triggers the two-finger-tap undo.
- **Notebook storage for add-on ink.** MN Ink groups its strokes by card or PDF page in a hidden note. Once stored there, they travel with the notebook in backups, iCloud sync and `.marginpkg` exports. MarginNote’s undo history covers edits to the storage note.
- **Card anchors.** Add-on strokes anchored to a mind-map card move or hide with that card. Native handwriting drawn on the map background stays on the background.

## 🚀 Install

For a drawing tablet on Mac, install the paired add-on and **MN Ink Tablet Bridge** on the Mac. Stock MarginNote on iPad can open and edit the native handwriting. [Build and install the Mac tablet version](native/macos/README.md#build-and-install)

For the standalone MN Ink add-on on either platform, follow these steps.

1. MarginNote → Settings → Extension → enable **Allow uncertified extensions** (on iPad too).
2. Download [`MNInk.mnaddon`](https://github.com/Jacky1n7/mn-ink/releases/latest/download/MNInk.mnaddon) and open it with MarginNote (double-click on Mac; AirDrop / Files on iPad), then restart when asked.
3. Open a notebook and tap the pen icon in the add-on bar (or MarginNote's own pen). "完成" (Done) leaves writing mode.

## ⚠️ Known limits

- **Apple Pencil double tap in MN Ink.** MarginNote does not expose Pencil double tap (UIPencilInteraction) to add-ons. MN Ink supports scribble to erase.
- On macOS 27 and later, with MN Ink’s default layer active, its toolbar eraser and a supported pen’s rear eraser can erase strokes on the selected MarginNote handwriting layer. Use MarginNote’s own lasso to select or move native strokes.
- The add-on storage note shows up in MarginNote's **AI chat history** as "✒️ MN Ink 手写笔迹存储（请勿删除）". If deleted, ⌘Z restores it and the add-on rebuilds it from memory.
- In a notebook with no hidden note yet, MN Ink keeps add-on strokes in a local file until it can move them into the notebook.
- PDF inking supports vertical scrolling, horizontal paging and facing pages. Pinch over the PDF to zoom it while drawing mode is open.
- The add-on uses MarginNote’s undocumented view hierarchy. The original add-on was tested with MarginNote 4.4.6 and the paired Mac build with 5.0.3.

## 🛠 Development

See the Chinese README for commands (`npm test`, `npm run build`, `npm run build:dev`, `node scripts/dev.mjs push`).

## 🙏 Thanks

[perfect-freehand](https://github.com/steveruizok/perfect-freehand) (MIT, vendored), [mn-docs](https://mn-docs.museday.top), the MarginNote team and community.

## 📄 License

[MIT](LICENSE) © 2026 Xiaoran Li ([@Jacky1n7](https://github.com/Jacky1n7)). MarginNote is a trademark of the MarginNote team; this project is not affiliated with them.
