# Drawing tablets on macOS

With **MN Ink · Tablet**, an XPPen can write directly into MarginNote’s handwriting layer on a PDF page or the mind-map background. On the Mac, the tablet driver supplies the pen input and **MN Ink Tablet Bridge** connects it to the extension. On iPad, open the same synced study set in stock MarginNote and use Apple Pencil. This Mac-to-iPad editing workflow, including an iPad erasure syncing back to the Mac, has been verified.

## Build and install

The verified setup uses MarginNote 5 on macOS 27. Build on the Mac where you will use the bridge, with Node.js, npm and Xcode or Command Line Tools providing the macOS 27 SDK or newer. The build uses the selected Swift toolchain’s deployment target. The current bridge build targets macOS 27.

1. Install the tablet driver. Map the pen to the intended display and check that the driver reports different pressure for light and firm strokes. Display touch can stay off. The pen tip and supported rear eraser work without button mappings. [XPPen drivers](https://www.xp-pen.com/download)
2. From the root of this fork’s `xppen` branch, build the matched Mac extension and bridge.

   ```sh
   npm run build:tablet
   ```

   Both outputs contain a private pairing key. When cleaning the checkout, keep `dist/.tablet-pairing-key`, the current bridge app, and its matching installer. Older versioned installers and the generated `dist/addon/` staging directory can be removed. Keep the key and paired packages private.
3. Copy `dist/MN Ink Tablet Bridge.app` to `~/Applications/` and open that copy. In its pencil-tip menu, choose **Enable Input Monitoring…** if needed. Enable the bridge under **System Settings → Privacy & Security → Input Monitoring**. Relaunch it if macOS asks.
4. Open `dist/MNInk-Tablet-v<version>.mnaddon` with MarginNote. Accept the install or update prompt. If MarginNote requires it, enable **Allow uncertified extensions** in its extension settings. This build updates the existing MN Ink extension in place.
5. Open a study set and click **MN Ink · Tablet**. Its toolbar opens and the bridge’s menu should say **Connected to MN Ink**. For subsequent sessions, opening the toolbar can launch the installed bridge automatically.

### Signing and updates

If you have an Apple Development signing identity, set it before your first build to help macOS recognize the same bridge across updates. Find the certificate fingerprint with `security find-identity -v -p codesigning`. Save the choice in this checkout with `git config --local mnink.signingIdentity YOUR_CERTIFICATE_FINGERPRINT`. The build also accepts `MNINK_SIGNING_IDENTITY` as an override. Its default is an ad hoc signature.

To update, finish the active gesture and close MN Ink’s toolbar with **完成** (Done). Build the pair, quit the running bridge from its menu, replace the installed app, then open the new add-on with MarginNote. Keep using the same installed app location.

## Everyday use

- **Choose the destination.** Leave MN Ink on its **default layer** and use **MarginNote’s handwriting-layer picker** to choose the destination layer. Pen, pencil and highlighter freehand strokes save there when you lift. Custom MN Ink layers and recognized shapes use add-on storage and editing tools. Laser and vanishing ink are temporary.
- **Write on either pane.** A single toolbar serves the PDF and mind-map background. In split view it docks on the right by default and you can drag its grip. Start and finish a PDF stroke on one page, including in a facing-page spread. Pinch the Mac trackpad over the pane you want to zoom.
- **Erase while dragging.** On macOS 27 or later, MN Ink’s toolbar eraser and the XPPen rear tip can erase native handwriting. Choose whole-stroke or partial erasing. Enable marker-only to limit either mode to highlighter ink. Keep the eraser circle on one PDF page for the sweep. After lift, one MN Ink Undo restores the native handwriting removed by that gesture. Flip the stylus back to resume writing.
- **Select native strokes.** Switch to MarginNote’s handwriting tools for its lasso. MN Ink’s settings include an action to switch to the stock pen. MN Ink’s own lasso operates on its add-on strokes.

## Editable handwriting on the iPad

Open the synced study set, select the matching handwriting layer and use MarginNote’s own pen, lasso or eraser. The strokes remain individually editable. MarginNote handles sync in both directions. The Mac bridge and extension are needed only on the Mac for this workflow.

Mind-map background ink and handwriting embedded in a card have separate editing targets. To erase handwriting inside a card, select it and open **编辑卡片 → 卡片内手写 → 橡皮擦** (Edit Card → Card Handwriting → Eraser).

For an older *add-on* stroke on the map, MN Ink’s lasso offers **复制为原生笔迹** (Copy as Native Handwriting) for eligible selections. Paste into the stock handwriting layer to create a native copy. New freehand strokes on MN Ink’s default layer save directly.

## How it works

1. **Pen down.** The driver delivers tablet events to macOS. With Input Monitoring granted and a paired drawing view connected, the bridge uses a listen-only Quartz event tap to capture samples while MarginNote is frontmost. These include pressure, available tilt axes and rear-tip identity. [Tablet input](TabletInput.swift)
2. **Locate the tip.** The extension mounts a transparent WebKit view over each available pane. Each pairs with the bridge through an authenticated WebSocket on the Mac’s loopback interface. MN Ink matches samples to WebKit pointer events. When WebKit misses a contact, it can use the bridge’s window-relative position after checking which pane or control the pen hit. On a PDF, it captures the page under the tip. [Bridge connection](BridgeServer.swift) · [Pen routing](../../addon/web/tablet-bridge.js)
3. **Draw under the tip.** For native freehand ink, the bridge builds a temporary `PKDrawing` from the current samples and renders a transparent crop at the destination scale. WebKit displays it over the page. A local outline gives immediate feedback before the first frame and at the moving tip while the next native frame renders. The live and saved strokes share the point encoder, nib geometry and texture seed. Preview frames stay out of the study and undo history. [Preview renderer](NativePenPreview.swift) · [Point encoder](../../addon/web/shared.js)
4. **Lift and save.** The extension converts the path to the destination canvas’s coordinates. The bridge builds a positioned `PKStroke`. On MarginNote 5.0.3 the extension receives an opaque `PKDrawing`, so the bridge appends the stroke using PencilKit. After the first transfer, the extension usually reconstructs the result by copying unchanged byte ranges from its verified local drawing and receiving only the changed bytes. When a host exposes the required public PencilKit methods, the extension can append the single stroke in process. Before assigning the result, it rechecks the destination and the original drawing. It confirms the result by reading it back, then releases the preview. The synced object is editable PencilKit handwriting. [PencilKit conversion](NativeHandwriting.swift) · [Native save](../../addon/src/55-native-map.js)
5. **Erase.** During a sweep the extension sends successive path segments to the bridge. A bounds index identifies strokes near the path, and PencilKit tests candidates against the target’s ink. Confirmed results update the visible canvas while the tip is down. MN Ink groups these changes for Undo. An interrupted sweep can restore the earlier drawing when the same canvas still contains its last confirmed change. [Eraser targeting](../../addon/src/58-native-eraser.js) · [Undo](../../addon/src/58-native-history.js)

## Brushes and native ink

| MN Ink brush | Saved PencilKit ink | Effect |
| --- | --- | --- |
| Normal, Ballpoint | Pen | Pressure changes width. Ballpoint has a smaller pressure response. |
| Fountain Pen, Brush | Pen | Pressure changes width. Tilt can elongate the nib. |
| Pencil | Pencil | Pressure and tilt shape a textured pencil stroke. |
| Crayon | Pencil | PencilKit supplies the grain. |
| Watercolor | Pen | Width variation and translucency carry over. The native rendering uses PencilKit’s pen edge. |
| Highlighter | Marker | Translucent ink with constant-width geometry. |

Each native stroke stores its color, effective opacity, per-point nib dimensions and pressure. The bridge records available azimuth and altitude even when the brush’s tilt response is off. **Pressure sensitivity** changes how force affects width. **Tilt response** changes the nib shape for Fountain Pen, Brush and Pencil. A synced Mac stroke keeps the result of those settings. New Apple Pencil strokes use the currently selected iPad tool.

For a very long stroke the live view can switch to its local outline after 4,096 samples. Saving uses a separate budget. A highlighter crossing uses the underlying native ink for live blending when a verified nearby set of strokes or a recent matching drawing is available and the region fits the rendering budget. Otherwise the crossing’s color can change when PencilKit renders the saved drawing.

## After a MarginNote update

Install the 0.5.33 or newer pair together. The [bridge](HostProbe.swift) checks the running app when it starts or changes, including when the toolbar is closed. It verifies the running executable against its signature and reads the Objective-C declarations for the exact PDF page class, page index, loaded flag, layer reference and snapshot methods. The idle page loader is optional. The check runs locally and needs no developer tools at runtime. A changed interface, an unfamiliar executable format or multiple running copies can prevent verification. If the app updated while open, quit and reopen MarginNote.

The [extension](../../addon/src/59-native-health.js) checks each open pane. For paged PDFs it verifies visible segments, page geometry and the selected and loaded handwriting destinations, including the backing storage of linked documents. Continuous PDFs and mind maps use their live canvas and coordinates. Each check reads a PencilKit drawing without inserting marks or serializing the whole layer. The writer checks the actual destination again and compares the drawing just before saving. It reads the result back after assignment. These local checks cannot confirm iCloud delivery.

If a check keeps failing, the affected pane shows **Native pen and eraser paused**. The other pane can keep working. When verification succeeds the warning clears automatically. **Local ink only** and **Native save unconfirmed** concern earlier marks. Check the originals before rewriting. A new successful stroke cannot confirm an old one.

While the bridge runs, an orange triangle in its menu bar slot signals a compatibility or save problem. The menu shows the versions and the current check result. Choose **Copy Compatibility Report** there or **Copy report** on the warning and include the text when asking for a fix. Reports contain version numbers and check status. They omit document names, file paths, identifiers, pen data, raw errors and keys. Nothing is sent automatically. The bridge can check the PDF interface on its own. It needs a connected extension to check an open canvas. If MarginNote disables extensions entirely, check that MN Ink is still enabled.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| **Waiting for MN Ink** | Normal while the drawing toolbar is closed. With a study open, click **MN Ink · Tablet**. If it keeps waiting, check that both installed outputs came from the same paired build. |
| **Input Monitoring required** or flat pressure | Check the driver’s pressure test and grant Input Monitoring to the installed bridge. After a signature change, macOS may need you to remove the old bridge entry, add the installed copy again, enable it and relaunch. In MN Ink, select Fountain Pen and turn on **Tablet diagnostics** in the gear menu for that session. A light–firm–light stroke should show a changing pressure reading. |
| The stock handwriting tools cannot select a mark | Check the MarginNote layer and whether the mark belongs to the PDF, map background or card editor. Custom MN Ink layer strokes and recognized shapes use MN Ink’s own lasso. |
| A native save is reported as local or unconfirmed | Check the original page or map and layer. A queued stroke may wait for that surface to load. On an unsuccessful native save the extension can retain an editable add-on copy or a local recovery record. An unconfirmed write should be checked in MarginNote before copying or recreating the stroke. |

### Large drawings, recovery and undo

**A local-only warning means a native save was not confirmed.** The count can include previous sessions. MN Ink asks an idle page to refresh a stale binding only when the stock loader has been verified and the canvas has no pending edits. Done allows queued strokes a short grace period and waits for active transfers to finish.

With the paired Mac builds from 0.5.32, an unchanged local PDF stroke with a recorded paged destination can be recovered when that page and layer are visible again. MN Ink checks the saved add-on record against the live study and asks the bridge to compare the path, brush, pressure, tilt and texture seed with the native drawing. It appends only a missing stroke and verifies the drawing before removing the add-on copy. A changed native drawing forces another check. A matching existing stroke needs no second insertion.

Writes with an uncertain result, changed or deleted originals, ambiguous matches and records without a verified destination are excluded from automatic replay. This includes older journals and map or continuous-scroll records without a per-page layer identity. Check the original study in MarginNote before rewriting anything. Recovery files stay on the Mac under `Documents/MNInk/Recovery` in MarginNote’s container. Native handwriting syncs through MarginNote.

On **stock iPad MarginNote**, Apple Pencil writing, lasso, erasing and sync use MarginNote’s own handwriting. MN Ink’s Mac memory and transfer limits apply only to edits made through the Mac extension.

**On MarginNote 5.0.3 for Mac**, the first edit to a page or mind-map layer can require one full transfer in each direction. For later pen and eraser edits, the extension and bridge keep the last confirmed version. The bridge sends ranges to reuse plus the new bytes. The extension reconstructs a complete native drawing in memory and checks that the original is still on the same canvas before replacing it. Switching to a layer that has changed on the iPad, reopening the toolbar, or losing the cached revision can require a fresh transfer. PencilKit can also rewrite much of its representation, particularly when a partial erase first introduces a stroke mask. Such an edit can require a full replacement. In one 50,000-stroke test, an append sent about 5 KB for a 13 MB drawing. The first partial erase sent about 13 MB.

This reduces transfer size on dense layers. PencilKit and MarginNote still need memory and time to encode, restore, display and save the complete drawing. The matched bridge budgets one twenty-fourth of physical RAM for a single canonical PencilKit representation (about 2.67 GiB on a Mac with 64 GiB). The size of the entire study set and the number of buffered pen strokes do not enter this calculation. Older bridge versions use the earlier whole-drawing protocol.

Where the host exposes PencilKit stroke objects, a pen save sends one positioned stroke. Erasing transfers nearby candidates in batches. Undo records retain the changed strokes or the byte ranges needed to reverse an edit. After a full transfer, Undo can retain the previous native drawing for one step. A sweep remains one Undo step, and a synced edit that changes the drawing invalidates stale history. [Transfer code](NativeMapTransfer.swift) · [Native history](../../addon/src/58-native-history.js)

## Verification

From the checkout root, run `npm test` for JavaScript and browser tests (the browser harness uses Google Chrome on the Mac). Run `npm run test:tablet` for native PencilKit conversion, erasing, authenticated transport and paired WebKit drawing views. These suites use synthetic input. The study-set sync and Apple Pencil editing workflow above was also checked on physical devices.
