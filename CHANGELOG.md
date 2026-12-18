# Changelog

For current installation and compatibility, see the [Mac tablet guide](native/macos/README.md). Versions through 0.5.1 describe the original MN Ink add-on.

## v0.5.33 — 2026-12-17 · macOS tablet fork

- Check the running MarginNote executable for the PDF page methods and fields MN Ink uses. Compatible releases can pass without adding their version numbers to a list.
- Test the live PDF or map destination and PencilKit drawing without creating marks. Pause new native pen and eraser gestures in an affected pane until its checks pass.
- Show persistent warnings in MN Ink and the bridge menu. Copy a report with version numbers and the failed check when asking for help. Install the Mac extension and bridge together. No iPad changes are needed.

## v0.5.32 — 2026-12-16 · macOS tablet fork

- Restore native paged PDF handwriting on MarginNote 5.0.4. Verify the loaded page and layer before writing and request a refresh only on an idle, clean page.
- Give queued pen lifts time to finish on Done and bound the wait for an unavailable canvas. Keep failure details in the local recovery journal.
- Recover eligible paged PDF strokes automatically when their original layer returns. Compare against native handwriting first, preserve edits and deletions, and keep uncertain saves for review. Update both the Mac bridge and the extension. The iPad needs no add-on.

## v0.5.23 — 2026-12-06 · macOS tablet fork

- Reuse unchanged PencilKit bytes when saving native handwriting on a dense PDF page or mind map. The bridge verifies the cached revision and indexes nearby ink for erasing. On MarginNote 5.0.3, the initial load and some edits still require a full drawing.
- Keep Undo and Redo for pen and eraser edits using changed bytes or stroke references. The iPad continues to use stock MarginNote handwriting.

## v0.5.22 — 2026-12-06 · macOS tablet fork

- Erase native handwriting as the toolbar eraser or the stylus’s rear tip moves across the PDF or mind map. A single native sweep is one Undo step, including partial and marker-only erasing.
- Show the last bit of eraser movement when the pen pauses before lift. Moving across blank space can reuse the current drawing without uploading it again.

## v0.5.21 — 2026-12-06 · macOS tablet fork

- See PencilKit render native freehand ink as you write on a PDF or the mind-map background with the paired Mac bridge. The live and saved strokes share the same brush, pressure, tilt and pencil texture seed.
- Keep the preview visible through the native save. Preview frames are temporary and create no handwriting or undo entries.

## v0.5.20 — 2026-12-06 · macOS tablet fork

- Write on either page of a facing-page PDF or in horizontal single-page reading mode. Each stroke saves to the page and native handwriting layer under the pen.
- Clip the pen preview to the visible page. If the pen crosses a page boundary or the page moves during a stroke, lift and start a new stroke.

## v0.5.19 — 2026-12-06 · macOS tablet fork

- Preserve measured PDF pen angles even for brushes with no tilt response. Report missing tablet input permission when the bridge connects.
- Recheck the destination and its current handwriting after writing the recovery record. Preserve a synced iPad edit that arrives during that write.

## v0.5.18 — 2026-12-06 · macOS tablet fork

- Open the installed bridge when a paired drawing session starts without a connection. Keep the first stroke at its original position while the helper connects.
- Use MN Ink’s toolbar eraser or the XPPen rear tip on the default layer to erase native handwriting on macOS 27 or later.
- Undo and redo up to 20 consecutive native edits per pane. Large drawings keep a shorter history. A change synced from another device invalidates earlier snapshots.
- Refresh PDF page geometry across a zoomed page turn or document switch.

## v0.5.17 — 2026-12-06 · macOS tablet fork

- Keep MarginNote’s handwriting canvas active automatically when opening MN Ink or moving between panes.
- Preserve existing nib dimensions, pressure and tilt on uncached saves when MarginNote and the paired bridge support full-precision PencilKit transfers.

## v0.5.16 — 2026-12-06 · macOS tablet fork

- Verify which canvas owns the mind-map background before saving a stroke. When MarginNote displays a card editor or multiple maps during a transition, a queued stroke can only reach its original map.

## v0.5.15 — 2026-12-06 · macOS tablet fork

- Save default-layer freehand ink on vertically arranged PDF pages directly to MarginNote’s native handwriting. Check the live document, page and coordinates before applying each stroke.
- Preserve native fountain-pen strokes, partial erasures and lasso moves when adding new tablet handwriting. Use PencilKit’s full-precision representation for bridge output.
- On macOS 27 or later, flip the stylus to erase native ink on either pane. Honor partial, whole-stroke and marker-only erasing. The MN Ink toolbar can undo or redo the latest native edit independently in each pane.
- Retry interrupted transfers against the current drawing on the same surface. Keep recovery records when MarginNote cannot confirm a native save.

## v0.5.14 — 2026-12-06 · macOS tablet fork

- Keep default-layer strokes queued at their original coordinates while MarginNote rebuilds the same mind map. Recognize nested writing canvases and retry activation when the earlier canvas disappears.
- Save native handwriting layers larger than 6 MiB through an authenticated, chunked PencilKit transfer. Subsequent pen-ups reuse the last confirmed revision when the live drawing still matches.

## v0.5.13 — 2026-12-06 · macOS tablet fork

- Save default-layer freehand mind-map strokes directly as native PencilKit handwriting at pen-up. The paired helper preserves pressure, tilt and nib size. Previous strokes keep their native identities.
- Detect and activate the MarginNote 5 handwriting canvas automatically. Native saves verify the destination and current drawing before applying an edit.

## v0.5.12 — 2026-12-06 · macOS tablet fork

- Copy a mind-map lasso selection as editable PencilKit handwriting. In MarginNote’s handwriting mode, right-click the destination on the mind map and choose **粘贴**. Each pen stroke keeps its color, pressure samples, and recorded tilt.
- Persist pen-button preferences across pane switches and closing the toolbar. Show the takeover switch on layouts with a supported pen button and return the original action when takeover is off.

## v0.5.11 — 2026-12-06 · macOS tablet fork

- Zoom the PDF or mind map under the pointer while MN Ink is open. The reader uses its own zoom limits and keeps the content under the pinch in place. Two-finger scrolling still pans.

## v0.5.10 — 2026-12-06 · macOS tablet fork

- One shared toolbar stays in the right-hand pane while you write in either pane. When only one pane is visible, it hosts the toolbar.
- Tablet diagnostics show the current tilt from upright and the peak angle reached during the stroke.

## v0.5.9 — 2026-12-06 · macOS tablet fork

- Write directly on either visible pane. Each stroke belongs to the PDF page or mind map where the tip went down. One toolbar serves both panes.
- Fountain Pen, Pencil and Brush can use the stylus tilt and its direction to shape the nib. Adjust **Tilt response** in the tool settings, or set it to zero for a round nib. Stored strokes retain the angles used to draw them.

## v0.5.8 — 2026-12-06 · macOS tablet fork

- Fountain Pen now responds across a wider pressure range, including at firm pressure. The sensitivity slider previews the brush response. Existing strokes keep their original appearance in this version.
- The XPPen tip can tap MN Ink toolbar and popover buttons and adjust sliders when MarginNote delivers tablet samples without a normal click. The add-on checks the control under the tip before applying the change.
- Tablet diagnostics are opt-in for each drawing session under the gear menu. The selection follows you between the PDF and mind map until you close the drawing toolbar.

## v0.5.7 — 2026-12-06 · macOS tablet fork

- The macOS bridge can reuse a development signing identity across updates. Its status now distinguishes macOS Input Monitoring approval from starting the tablet listener.

## v0.5.6 — 2026-12-06 · macOS tablet fork

- Draw from the paired helper's pen positions when MarginNote receives tablet contact but its drawing page gets no pen-down event. Check the active pane and its controls before starting the stroke.
- Keep drawing when WebKit declines pointer capture.

## v0.5.5 — 2026-12-06 · macOS tablet fork

- Keep the captured ink when the stylus lifts, including when WebKit reports a hover before pen-up. Preserve queued strokes across message retries and pane switches.
- Align the saved vector stroke with the live drawing canvas on the PDF and mind map.
- The macOS toolbar opens vertically on the right. Drag the dotted grip to reposition it or click the grip to dock it to an edge.

## v0.5.4 — 2026-12-06 · macOS tablet fork

- Fountain Pen and other pressure brushes use the tablet's native pressure when MarginNote 5 identifies the stylus as a pen. Flipping the stylus temporarily activates the rear eraser.
- PDF strokes anchor to the visible page in MarginNote 5's split reader and survive pen-up. Edits stay queued if writing to the notebook or local storage fails.
- Both toolbar positions leave room for MarginNote 5's own controls in the PDF pane.

## v0.5.1 — 2026-10-14

- **Fix: fingers did nothing on iPad in v0.5.0.** The palm-size limit was far too small (iPad WebKit reports twice the touch radius, so ordinary fingers looked like palms), and a hovering Pencil counted as writing. Only very large contacts count as a palm now, and only a Pencil touching the screen blocks fingers.

## v0.5.0 — 2026-10-14

- **Scribble to erase** (as in GoodNotes): scribble over pen strokes — a zig-zag across the words, an up-and-down run or a row of loops — and they go away together with the scribble (one undo step). Only pen strokes on the active layer, mostly under the scribble, are erased; highlighter stays. A scribble over nothing is kept as ink. Switch: Settings → 涂抹擦除.
- **Palm rejection on iPad**: a hand resting on the screen no longer pans / zooms the view or triggers the two-finger-tap undo. Touches the system cancels never count as taps, touches during and right after Pencil strokes are ignored, very large contacts are ignored, and the two-/three-finger taps must be deliberate.
- **Arc ends snap**: both ends of a recognised arc snap to nearby nodes / grid points (the arc keeps its shape), and a nearly level or upright chord is made exact.
- **MarginNote's pen button is now an MN Ink on/off switch** (takeover on): MarginNote's own action is taken off the button, so tapping it no longer enters MarginNote's handwriting mode (no zoom jump, no MarginNote paper background, no tool picker); the button lights up while MN Ink is open. Switching the takeover off gives the button back.
- **Settings → 暂时用 MN 自带笔**: to edit handwriting written with MarginNote's own pen; the takeover comes back when MarginNote's handwriting mode is left.
- Dev channel: snippets travel in the URL instead of the clipboard (it no longer shows up on other devices through Universal Clipboard).

## v0.4.2 — 2026-10-13

- **Dots off the cards land at once**: only a tap on a card is held back (~0.3 s) to see whether it becomes a double tap; anywhere else a dot is drawn immediately. The add-on now tells the drawing page where the cards are.
- If the card never gets selected, double tap now says so instead of silently doing nothing (and never focuses another card).
- A held dot is always sent before the next stroke, so stroke order (and undo order) is kept.
- Double tapping the card that is already focused leaves the focus view (MarginNote's Focus command toggles).

## v0.4.1 — 2026-10-13

- **Double tap a card now really enters MarginNote's focus view** (selects the card, then runs MarginNote's own Focus command), with any tool: finger double tap, mouse double click, or two quick Pencil taps on the same spot — the taps no longer leave two dots behind (a single tap is still a dot).
- **Dragging a snapped arc keeps its start fixed**: the arc keeps its shape and is scaled / turned about its start point, following the pen like a line's end; the end snaps to nodes and grid points.

## v0.4.0 — 2026-10-13

Feature parity with MarginNote's built-in pen mode (checked item by item against MN 4.4.6):

- **Tool slots like MarginNote**: any number of pens / highlighters; *Clone As New Tool* and *Delete*; keys 1–9.
- **Pen types**: normal, mono, fountain, brush, pencil, **watercolor**, **crayon** (MN: Normal / Mono / Fountain / Pencil / Water / Crayon).
- Per-tool **opacity**, separate **sizes for mind map and PDF** (MN: Doc / Map), **straight line Off / Auto / Always**, **vanish mode**, **perfect shape** toggle.
- **Ruler**: drag / rotate (15° steps), strokes started at its edge are drawn straight along it.
- **Eyedropper** in the colour row and palette.
- **Sketch layers**: create, rename, hide, delete; drawing / erasing / lasso act on the active layer (stored in the notebook, undoable).
- **Hand tool** for panning; **double tap a card to focus**; two-finger tap = undo, three-finger tap = redo.
- **Bind handwriting to the selected card** option, and *bind selection to a card* from the lasso.
- **Lasso → Create Card**: the selection becomes a new card holding it as an image (one undo step).

## v0.3.0 — 2026-10-12

First public release.

- **Deep MarginNote integration**: ink is stored in a hidden note inside the notebook (covered by MarginNote backups, iCloud sync and exports); every edit is one step of MarginNote's undo history and the toolbar undo / redo are MarginNote's; MarginNote's own pen buttons open MN Ink and its pen is switched off while writing. Ink from v0.1–0.2 (local file) is migrated automatically.
- **PDF pages**: write on documents (vertical scroll mode); ink anchored to page segments, survives page-view recycling and zoom.
- **Shapes**: arcs and one-stroke arrows; hold-and-drag adjusts arc sweep and arrow length.
- **Lasso, GoodNotes style**: selects anything it touches; freehand or rectangle; type filters; rotate handle; copy / cut / tap-to-paste.
- **Settings**: pressure sensitivity 0–100 %, size presets 10–400 %, recent colours, hex colour input.
- **Laser pointer** for presenting.
- Mind maps whose scroll view became a PencilKit canvas (after using MarginNote's own pen) are supported.

## v0.2.0

Brushes (fountain, ballpoint, brush, pencil), writing paper, √ tidy-up, hold-and-drag shape adjusting, node / grid snapping, shape tool with dashed lines, lasso move / resize / node editing / duplicate, partial and highlighter-only eraser, palette, redesigned toolbar.

## v0.1.0

Prototype: pressure pen and highlighter on mind maps, shape snapping, eraser, lasso move.
