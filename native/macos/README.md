# Drawing tablets on macOS

This fork adds tablet pressure, pen tilt and a temporary rear eraser to MN Ink. Choose Fountain Pen to use pressure and angle together. Flip the stylus to erase MN Ink strokes, then flip it back to resume the selected brush. MN Ink stores strokes in the notebook.

## Build and install

On the Mac that will use the tablet, install Node.js and the Xcode Command Line Tools. If you have an Apple Development signing certificate, use the same identity for each build so macOS can recognize the helper across updates. List valid identities with `security find-identity -v -p codesigning`, then save the chosen certificate's fingerprint in this checkout.

```sh
git config --local mnink.signingIdentity YOUR_CERTIFICATE_FINGERPRINT
```

`MNINK_SIGNING_IDENTITY` overrides the checkout setting for a single build. With neither setting, the build uses an ad hoc signature tied to that particular helper binary. Build the paired add-on and helper from the repository root.

```sh
npm run build:tablet
```

1. Copy `dist/MN Ink Tablet Bridge.app` to `~/Applications/MN Ink Tablet Bridge.app` and open that copy. Its pencil-tip menu shows the connection status.
2. Open the versioned `MNInk-Tablet-*.mnaddon` file from this build's `dist` folder with MarginNote. Accept the extension update and follow MarginNote's restart prompt. It updates the existing MN Ink extension in place. The original extension ID, preferences and notebook storage keys are retained.
3. Open a study set containing a PDF or mind map and click **MN Ink · Tablet** in its toolbar. With the MN Ink drawing toolbar visible, the helper shows **Connected to MN Ink**. If it shows **Input Monitoring required**, choose **Enable Input Monitoring…** and allow **MN Ink Tablet Bridge** in System Settings. If macOS requests a relaunch, reopen the helper.
4. In a split study set, put the tip down on the PDF or mind map and start writing. One toolbar stays in the right-hand pane as you write on either side. Drag its dotted grip to reposition it or click the grip to choose a dock edge.
   To zoom, place the Mac trackpad pointer over the desired pane and pinch. You can also hold Option while scrolling. An ordinary two-finger scroll pans the pane.
5. To inspect pen input, open MN Ink's gear menu and enable **Tablet diagnostics**. Draw a light–firm–light line in one motion. The readout shows **native** and the measured pressure range when the bridge supplies samples, plus the current and peak lean from upright when tilt is available. Flip the pen and draw across an MN Ink stroke to see **eraser**, then flip back. Diagnostics start hidden each time you open the drawing toolbar.

Build the add-on and helper together. They share a random local pairing key kept under the git-ignored `dist/` directory. Rebuilding in the same checkout reuses the key. To use a different Mac, run the build there. If you replace one half of the pair, update the other half from the same build.

**Waiting for MN Ink** is the helper's idle status. It appears before you open the add-on's drawing toolbar and when its window is hidden. Returning to a visible window with the drawing toolbar still open reconnects automatically. In MarginNote 5, use the template's **MN Ink · Tablet** button to open that toolbar directly.

### Input Monitoring still required after an update

If System Settings shows the bridge enabled and the helper still reports **Input Monitoring required** after a relaunch, the entry may refer to an older signature. Quit the bridge from its pencil-tip menu. In **System Settings → Privacy & Security → Input Monitoring**, select the **MN Ink Tablet Bridge** entry and remove it with **−**. Click **+**, press **⌘⇧G**, enter `~/Applications/MN Ink Tablet Bridge.app`, and add that copy. Enable it, reopen the installed helper, and open MN Ink's drawing toolbar in MarginNote. The pencil-tip menu should show **Connected to MN Ink**.

## How it works

The add-on normally gets stroke positions from its drawing view. On Mac, MarginNote sometimes receives tablet contact without delivering a pen-down event to that view. MN Ink can use the helper's positions to draw, select its toolbar buttons, or adjust its sliders. The study window and drawing page check the target under the tip. A pen lift on the same control confirms the action. MarginNote's native bottom toolbar handles its own clicks.

The helper reads tablet events using a listen-only event tap. While MarginNote has focus, it sends pressure, supported tilt axes and eraser orientation over an authenticated local WebSocket. Contact on the front MarginNote window also includes a position relative to that window and its size. Pen hover carries no position. Quit the helper from its pencil-tip menu.

For a wider light-to-firm range, increase pressure sensitivity in the pen's tool settings. With Fountain Pen, Pencil or Brush, lean the pen and draw across the direction of the lean to see the nib widen. Set **Tilt response** to zero to use pressure alone. Existing ink and pens without tilt data keep their original profile. Older add-on versions can show tilted strokes using their pressure-only outline.

When WebKit reports a genuine pen pointer, MN Ink can use its pressure and standard eraser-button flags directly. Ordinary mouse input retains MN Ink's simulated brush response. Direct Apple Pencil input on iPad uses the add-on alone.

The visible PDF and mind map each have a drawing view. They share the notebook's tools, and each stroke stays on the surface where it began. PDF strokes follow their page, and mind-map strokes can follow a card. Both use MN Ink's notebook storage. PDF strokes do not become embedded PDF annotations. To edit MarginNote's native handwriting, use **Settings → 暂时用 MN 自带笔**. To put MN Ink handwriting on an ordinary card as an image, lasso it and choose **转为卡片**.

## Editable handwriting on the iPad

For new stock handwriting, close MN Ink on the Mac, choose **手写** in MarginNote’s bottom toolbar and draw on the map. When the study set syncs, stock MarginNote on the iPad can edit these strokes. MarginNote controls the pressure response of its own pen.

To transfer pressure-sensitive strokes drawn with MN Ink, use its lasso on the mind map and choose **复制为原生笔迹** (Copy as native handwriting). Click **完成**, choose MarginNote’s **手写** mode, then right-click a blank spot on the mind map and choose **粘贴**. The paste point places the selection. The native copy carries separate strokes with their positions relative to one another, brush widths, pressure and available tilt. The add-on keeps the original selection. In MarginNote 5.0.3, the keyboard shortcut ⌘V created a card containing the drawing.

Native pen, pencil and marker brushes may render differently from their MN Ink equivalents. Filled and dashed shapes are excluded from native copy.

## Verification

Run `npm test` for notebook storage, brush and drawing-page tests (the upstream browser tests use Google Chrome). On macOS, also run `npm run test:tablet` for native tablet-event handling, authenticated transport, and pressure and eraser strokes delivered through an offscreen WKWebView. The integration test uses synthetic input and a temporary port. For hardware verification, use the in-page readout described above.
