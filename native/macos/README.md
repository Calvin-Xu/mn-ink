# Drawing tablets on macOS

Use an XPPen to write on a PDF or in the space between mind-map cards in MarginNote 5. The Mac uses the tablet driver, the **MN Ink · Tablet** extension inside MarginNote, and one companion app, **MN Ink Tablet Bridge**. The bridge reads the pen and builds native PencilKit strokes. MarginNote saves those strokes in the study set and syncs them to stock MarginNote on iPad.

## Build and install

1. Connect the tablet and install its macOS driver. In the driver, map the pen to the intended display and check that a light and a firm stroke give different pressure readings. Display touch can stay disabled. Pressure, tilt and a supported rear eraser work without keyboard-shortcut mappings. [XPPen driver downloads](https://www.xp-pen.com/download)
2. Build the matched extension and bridge on the Mac where you will use them. From the root of this fork’s `xppen` branch, run the command below with Node.js and current Xcode Command Line Tools installed. These are build tools. Daily use requires only the installed pair and the driver.

   ```sh
   npm run build:tablet
   ```

   The build creates a random pairing key in the git-ignored `dist/` directory and embeds it in both outputs. Keep the key and paired builds private. Reusing this checkout preserves the pairing across updates. To keep the bridge’s signing identity stable too, see [Signing and updates](#signing-and-updates).
3. Copy `dist/MN Ink Tablet Bridge.app` to `~/Applications/` and open that copy. Its pencil-tip menu shows the connection status. Grant **MN Ink Tablet Bridge** access under **System Settings → Privacy & Security → Input Monitoring**. Relaunch the helper if macOS asks.
4. Open the newly built `dist/MNInk-Tablet-v<version>.mnaddon` with MarginNote. If MarginNote asks, enable **Allow uncertified extensions** in its extension settings. Accept the installation or update and follow any restart prompt. The fork uses the existing MN Ink extension ID and preserves its preferences and notebook storage.
5. Open a study set and click **MN Ink · Tablet**. The helper’s menu should show **Connected to MN Ink**. For a quick check, choose **Fountain Pen**, enable **Tablet diagnostics** in MN Ink’s gear menu and draw a light–firm–light line. Look for **native** and a changing pressure reading. Lean the pen to check tilt. Diagnostics start hidden when the toolbar opens.

### Everyday use

Open the study and click **MN Ink · Tablet**. MarginNote 5 launches the installed bridge if it is closed. **Waiting for MN Ink** is the helper’s normal idle status when the drawing view is closed or hidden. It reconnects when the drawing view becomes visible.

Leave MN Ink on its **default layer** for native freehand handwriting. Use **MarginNote’s own layer picker** to choose the destination handwriting layer. Write on the PDF or mind-map background and lift the pen to save. In facing-page view, start and finish a stroke on the same page. In split view, one toolbar serves both panes and stays on the right by default. Drag its dotted grip to move it. Pinch on the Mac trackpad over the desired pane to zoom, or hold Option while scrolling.

### Signing and updates

To use the same Apple Development identity for each build, list available identities with `security find-identity -v -p codesigning`. Before building, set the chosen certificate fingerprint in this repository’s local Git configuration.

```sh
git config --local mnink.signingIdentity YOUR_CERTIFICATE_FINGERPRINT
```

`MNINK_SIGNING_IDENTITY` overrides that setting for one build. Without either setting, the build uses an ad hoc signature tied to that helper binary. When updating, install both outputs from the same paired build.

If the helper still shows **Input Monitoring required** after an update and relaunch, macOS may have retained the old signature. Quit the helper from its menu. In **System Settings → Privacy & Security → Input Monitoring**, remove the old bridge entry, use **+** to add `~/Applications/MN Ink Tablet Bridge.app`, enable it and reopen the installed copy.

## How it works

Consider a stroke that begins on the right-hand page of a PDF spread.

1. **The driver delivers the pen samples to macOS.** The bridge installs a listen-only Quartz event tap while a paired client is connected and Input Monitoring is granted. It reads pressure, available tilt axes, tip contact and rear-eraser orientation. The original click continues through macOS. When MarginNote is frontmost, contact over its front window can include a window-relative position. Hover packets omit position. [Tablet input](TabletInput.swift)
2. **MN Ink finds the page under the tip.** The JavaScript extension places a transparent WebKit drawing view over the PDF and another over the mind map when visible. Each receives bridge samples over an authenticated WebSocket bound to the Mac’s loopback interface. MN Ink matches samples to ordinary pointer events so one contact produces one stroke. If WebKit misses pen-down, MN Ink checks which window, pane and control the tip hit before using the bridge position. It records the page and native layer under the tip even if MarginNote reports the other page as current. [WebKit input](../../addon/web/tablet-bridge.js) · [Page targeting](../../addon/src/40-render.js)
3. **PencilKit previews the moving stroke.** On macOS 13 or later, the extension asks the paired bridge to render the current pen samples at the scale of the destination handwriting canvas. The bridge builds a temporary one-stroke `PKDrawing` and returns a transparent image of just the inked area. WebKit places it under the tip. Each update uses the same brush settings and texture seed that go into the saved stroke. Nothing is written to the study or its undo history while the tip is down. [Preview renderer](NativePenPreview.swift) · [Shared point encoder](../../addon/web/shared.js)
4. **Pen-up turns the samples into native handwriting.** The extension converts the sampled path into the page’s or map’s drawing coordinates and sends the stroke data to the bridge. The bridge uses Swift and PencilKit to make a `PKStroke` and append it to the existing `PKDrawing`. The local connection also carries the native drawing data needed for that merge. The extension checks the destination and its current drawing again before installing the result in MarginNote’s handwriting canvas. If another device edited the drawing in the meantime, a retry uses the current drawing where the destination can still be verified. [PencilKit conversion](NativeHandwriting.swift) · [Native save](../../addon/src/55-native-map.js)
5. **MarginNote takes over rendering, saving and sync.** The resulting ink is individually editable in the same Study Set on iPad. The Apple Pencil uses stock MarginNote there. The Mac bridge participates during capture and conversion; MarginNote handles study-set sync. [MarginNote sync and backup](https://www.marginnote.com/en/features/sync-backup/)

## Brushes and native ink

A saved stroke carries the *result* of the Mac brush settings. For example, a blue Fountain Pen line that gets broader as pressure increases retains its color and changing nib dimensions on iPad. A new Apple Pencil stroke uses the tool currently selected in MarginNote on the iPad.

| MN Ink brush | PencilKit ink | What the saved stroke carries |
| --- | --- | --- |
| Normal, Ballpoint | Pen | Color, opacity and width along the stroke. Ballpoint has a smaller pressure response. |
| Fountain Pen, Brush | Pen | Pressure-dependent width and an elliptical nib when tilt response is enabled. PencilKit supplies its own stroke endings. |
| Pencil | Pencil | Color, effective opacity, pressure-dependent width and tilt-shaped nib. |
| Crayon | Pencil | Color, effective opacity and width variation. The saved stroke uses PencilKit’s pencil texture. |
| Watercolor | Pen | Translucency and width variation. The native preview and saved ink use PencilKit’s pen edge. Custom MN Ink layers retain the add-on’s soft edge. |
| Highlighter | Marker | Color, effective opacity and constant-width marker geometry. |

**Pressure sensitivity** controls how strongly measured force changes the saved width. At zero sensitivity the pressure contribution to width is constant, and the stroke still records the force supplied by the pen. **Tilt response** controls how much Fountain Pen, Brush and Pencil elongate the nib as the pen leans. Available pen angles are recorded independently, including at zero tilt response. Effective opacity combines the brush’s built-in opacity with the tool’s opacity setting. The bridge writes these values into native stroke points. PencilKit supplies the native preview and the saved stroke’s smoothing, texture and caps. The iPad renders the synced stroke with its own version of PencilKit at its current zoom and display scale. [Stroke encoder](../../addon/web/shared.js) · [Apple’s stroke-point fields](https://developer.apple.com/documentation/pencilkit/pkstrokepoint-swift.struct)

The live preview starts automatically on the default MN Ink layer with a matched bridge. A local outline appears immediately. Once the first PencilKit frame arrives, only samples beyond its tip need a temporary extension. The last frame stays visible through the native save. A stroke that exceeds the live preview’s 4,096-sample budget uses the local outline and still goes through the normal native save. Custom MN Ink layers, snapped shapes and vanishing ink use the add-on renderer.

Highlighter crossings depend on the ink beneath them. When the bridge has a recent, verified copy of the destination drawing, it uses that ink to preview the overlap. On a freshly opened layer, after an outside edit, or when the region is too large or dense for live blending, the bridge previews the marker alone. The crossing color can change at lift. MarginNote and the iPad render the saved layers together in PencilKit.

## Editable handwriting on the iPad

Open the same synced study set in stock MarginNote and use its handwriting pen, lasso or eraser. **Map background handwriting and handwriting inside a card have separate editing targets.** For ink inside a card, select the card and choose **编辑卡片 → 卡片内手写 → 橡皮擦**.

On macOS 27 or later, use MN Ink’s toolbar eraser or the XPPen rear tip to erase native ink as you drag. Whole-stroke mode removes each mark you touch. Partial mode removes the part under the eraser, and marker-only limits either mode to highlighter ink. Lift to finish the sweep. One tap on MN Ink’s Undo restores the native handwriting erased by that gesture. Flip the stylus back to resume the selected brush. For MarginNote’s lasso, choose **Settings → 暂时用 MN 自带笔**, then select the native lasso. **手写** in MarginNote’s bottom toolbar selects the stock pen.

Custom **MN Ink** layers and recognized shapes use add-on storage and its editing tools. For older add-on strokes on a mind map, MN Ink’s lasso offers **复制为原生笔迹** (Copy as native handwriting). Click **完成**, switch to MarginNote’s handwriting mode, then right-click the destination and choose **粘贴**. This makes a native copy while retaining the original. Filled and dashed shapes are excluded from native copy.

### Large drawings, recovery and undo

Native saves run in order within each pane. Large drawing archives travel in 192 KiB chunks. If the live drawing still matches a confirmed revision, the next pen-up can reuse the bridge’s cached copy. The merged drawing still returns to MarginNote on every save. The incoming handwriting archive budget is 1/128 of physical RAM, capped at 512 MiB. Attached PDFs and card count do not consume this budget.

If MarginNote is loading a page or layer, MN Ink can hold the pending stroke at its original coordinates. When the destination or native save cannot be confirmed, it reports the problem and retains a local recovery record. While the toolbar is open, native undo and redo retain up to 20 consecutive edits per pane. Large drawings shorten that history within a 32 MiB budget. A new synced edit invalidates stale history.

## Verification

The Mac integration checks included writing on both halves of a facing-page PDF, turning the page, returning to the original spread, and checking a named handwriting layer in a stock study-set backup. The stored strokes retained their page coordinates, pressure and available tilt. A separate cross-device check verified that an Apple Pencil could erase native map-background ink on iPad and the change synced back to the Mac.

Run `npm test` for stroke encoding, page ownership, notebook storage and browser tests (the browser tests use Google Chrome). On macOS, run `npm run test:tablet` for native input handling, authenticated transport, PencilKit conversion and paired WebKit drawing views. Those tests use synthetic input and a temporary port. Use **Tablet diagnostics** for a physical pen check.
