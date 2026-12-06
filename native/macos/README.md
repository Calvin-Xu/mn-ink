# Drawing tablets on macOS

This fork adds tablet pressure and a temporary rear eraser to MN Ink. Choose a pressure-responsive brush such as Fountain Pen. Flip the stylus to erase MN Ink strokes, then flip it back to resume the selected brush. MN Ink stores the points in its existing notebook format. Its eraser works on strokes drawn with MN Ink.

## Build and install

On the Mac that will use the tablet, install Node.js and the Xcode Command Line Tools. From the repository root run:

```sh
npm run build:tablet
```

1. Copy `dist/MN Ink Tablet Bridge.app` to your Applications folder and open it. Its pencil-tip menu shows the connection status.
2. Open the versioned `MNInk-Tablet-*.mnaddon` file from this build's `dist` folder with MarginNote. Accept the extension update and follow MarginNote's restart prompt. It updates the existing MN Ink extension in place. The original extension ID, preferences and notebook storage keys are retained.
3. Open a study set containing a PDF or mind map and click **MN Ink · Tablet** in its toolbar. With the MN Ink drawing toolbar visible, the helper shows **Connected to MN Ink**. If it shows **Input Monitoring required**, choose **Enable Input Monitoring…** and allow **MN Ink Tablet Bridge** in System Settings. If macOS requests a relaunch, reopen the helper.
4. In a split study set, select **PDF** to write on the document or **Mind Map (脑图)** to write on the map. The toolbar starts vertically on the right of the selected pane. Drag its dotted grip to reposition it, or click the grip to choose an edge. MN Ink remembers the position when you switch panes or reopen the toolbar.
5. Open MN Ink's gear menu and enable **Tablet input**. Draw a light–firm–light line in one motion. When the bridge supplies samples, the readout shows **native** with the measured pressure range. Flip the pen and draw across an MN Ink stroke to see **eraser**, then flip back.

Build the add-on and helper together. They share a random local pairing key kept under the git-ignored `dist/` directory. Rebuilding in the same checkout reuses the key. To use a different Mac, run the build there. If you replace one half of the pair, update the other half from the same build.

**Waiting for MN Ink** is the helper's idle status. It appears before you open the add-on's drawing toolbar and when its window is hidden. Returning to a visible window with the drawing toolbar still open reconnects automatically. In MarginNote 5, use the template's **MN Ink · Tablet** button to open that toolbar directly.

## How it works

The add-on takes each stroke's position from its own drawing view. On Mac, the helper reads pressure and transducer orientation from macOS tablet events. It sends timestamped samples over an authenticated WebSocket on IPv4 loopback while MN Ink is connected and MarginNote has focus. The helper uses a listen-only event tap for pointer and tablet events. Coordinates, keystrokes and document contents are excluded. Quit the helper from its pencil-tip menu.

When WebKit reports a genuine pen pointer, MN Ink can use its pressure and standard eraser-button flags directly. Ordinary mouse input retains MN Ink's simulated brush response. Direct Apple Pencil input on iPad uses the add-on alone.

## Verification

Run `npm test` for notebook storage, brush and drawing-page tests (the upstream browser tests use Google Chrome). On macOS, also run `npm run test:tablet` for native tablet-event handling, authenticated transport, and pressure and eraser strokes delivered through an offscreen WKWebView. The integration test uses synthetic input and a temporary port. For hardware verification, use the in-page readout described above.
