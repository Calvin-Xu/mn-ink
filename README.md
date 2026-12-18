# MN Ink · Tablet for MarginNote 5

English · [简体中文](README.zh-CN.md)

Write with an XPPen on a Mac, then edit the same handwriting with Apple Pencil in stock MarginNote on iPad. This fork saves freehand pen, pencil and highlighter strokes on PDF pages and the mind-map background as native PencilKit handwriting in the study set.

## Set up the Mac

The tested setup is MarginNote 5 on macOS 27 with the XPPen driver. From this fork’s `xppen` branch, use Node.js and Xcode Command Line Tools with the macOS 27 SDK to build the extension and its companion app together.

```sh
npm run build:tablet
```

1. Copy `dist/MN Ink Tablet Bridge.app` to `~/Applications/` and open it. Allow the bridge under **System Settings → Privacy & Security → Input Monitoring**.
2. Open `dist/MNInk-Tablet-v<version>.mnaddon` with MarginNote and accept the installation or update.
3. Open a study set and select **MN Ink · Tablet**. The bridge’s menu should show **Connected to MN Ink**.

Each build pair shares a private key. Keep both outputs private and reuse the same checkout and key when updating. The Mac guide covers first-time setup, signing, and pressure and tilt diagnostics. [Build and installation guide](native/macos/README.md#build-and-install)

## Write on Mac and edit on iPad

- **Choose the handwriting layer.** Leave MN Ink on its **default layer** and use **MarginNote’s handwriting-layer picker** to choose where native strokes are saved. The same toolbar serves the PDF and the mind map. Write directly in either pane. In a PDF spread, keep each stroke on the page where it began.
- **Adjust the pen.** Tap the selected tool again for its brush settings, including per-tool opacity and separate PDF and map widths. Pressure changes the nib width of a Fountain Pen stroke. Tilt response can elongate its nib as you lean the pen. PencilKit renders the moving pen, pencil or marker and MarginNote saves the stroke at lift. [Brush settings and native equivalents](native/macos/README.md#brushes-and-native-ink)
- **Erase and navigate.** Use MN Ink’s toolbar eraser or a supported XPPen rear tip. Ink disappears during the drag. Whole-stroke, partial and marker-only modes are available, and one MN Ink Undo restores the native ink erased by one sweep. The toolbar starts vertically on the right. Drag its dotted grip to reposition it or pinch on the Mac trackpad over either pane to zoom.
- **Continue on iPad.** The iPad needs only MarginNote and Apple Pencil. Open the synced study set and use MarginNote’s own pen, lasso or eraser. Apple Pencil edits sync back to the Mac through MarginNote. For handwriting *inside* a card, open that card’s handwriting editor. [Editing native handwriting](native/macos/README.md#editable-handwriting-on-the-ipad)

## After a MarginNote update

The bridge checks the running Mac app automatically. Compatible releases can keep using native handwriting without an MN Ink update. The extension also checks the open canvas before writing. If the pen pauses, look for the warning in that pane or the triangle in the bridge menu. Choose **Copy report** and share it when requesting a fix. The report omits document names, study IDs and handwriting. [Compatibility checks](native/macos/README.md#after-a-marginnote-update)

If a PDF save is interrupted, the Mac can retry an unchanged stroke when the original page and handwriting layer are available. Install the matching extension and bridge together. [Native save and recovery checks](native/macos/README.md#large-drawings-recovery-and-undo)

## When to use an MN Ink layer

Use a custom MN Ink layer for ink you want to edit with the add-on’s lasso, such as strokes you want to rotate, recolor or bind to a card. Recognized shapes also use add-on storage, even on the default layer. Use MarginNote’s own lasso for native handwriting. The ruler, grid and temporary laser pointer are available from the drawing toolbar.

## Development and credits

Run `npm test` for the JavaScript and headless Chrome tests. On macOS, run `npm run test:tablet` for the bridge, PencilKit and paired WebKit tests. [Stroke capture and native saves](native/macos/README.md#how-it-works) · [Changelog](CHANGELOG.md)

This fork builds on Xiaoran Li’s MN Ink add-on. Its add-on brush renderer uses perfect-freehand. [Upstream MN Ink](https://github.com/Jacky1n7/mn-ink) · [perfect-freehand](https://github.com/steveruizok/perfect-freehand) · [MIT license](LICENSE)
