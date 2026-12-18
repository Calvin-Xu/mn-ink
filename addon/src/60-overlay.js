// ---------------------------------------------------------------------------
// Drawing mode: a transparent web page laid over the mind map or the PDF
// captures the pen (pressure, coalesced and predicted points), draws the
// stroke in progress, and hands each finished stroke to the add-on, which
// renders it natively on that surface.
//
// Page → add-on: location.href = "mnink://m?<url-encoded {seq, msgs}>",
//   intercepted in MNInkWebBridge. One batch in flight at a time; the add-on
//   answers every batch with ink.ack(seq) so nothing is dropped.
// Add-on → page: webView.evaluateJavaScript("ink.<fn>(…)").
// ---------------------------------------------------------------------------

// While dispatching, INK_UI is the originating page. Between callbacks it
// points to the page displaying the toolbar. Each page owns its selection,
// coordinate system and acknowledged message stream.
var INK_UI = null;
var INK_TOOLBAR = null; // Page containing the controls.
var INK_EDIT_PAGE = null; // Most recently used drawing surface.
var INK_PANES = {};
var INK_CLOSING = null;

function inkUsePage(ui) {
  if (ui === INK_UI) return;
  if (INK_UI) {
    INK_UI.selection = INK_SEL;
    INK_UI.hiddenStroke = INK_HIDDEN;
  }
  INK_UI = ui;
  INK_SEL = ui && ui.selection || null;
  INK_HIDDEN = ui && ui.hiddenStroke || null;
}

function inkWithPage(ui, action) {
  var previous = INK_UI;
  inkUsePage(ui);
  try { return action(); }
  finally { inkUsePage(previous && INK_PANES[previous.surface] === previous ? previous : INK_TOOLBAR); }
}

function inkEachPage(action) {
  Object.keys(INK_PANES).forEach(function (kind) {
    var ui = INK_PANES[kind];
    inkWithPage(ui, function () { action(ui); });
  });
}

// Host frames are local to different split containers; compare their visible
// portions in the study window. Preserve the existing host for a vertical tie.
function inkToolbarHost(views) {
  var present = INK_PANES, fallback = INK_TOOLBAR || present.map || present.doc;
  if (!present.doc || !present.map) return present.doc || present.map;
  function center(ctx) {
    var v = ctx.host, win = v.window;
    if (!win || !v.convertRectToView) return null;
    var r = v.convertRectToView(v.bounds, win), b = win.bounds;
    if (!r || !b || r.y >= b.y + b.height || r.y + r.height <= b.y) return null;
    var left = Math.max(r.x, b.x), right = Math.min(r.x + r.width, b.x + b.width);
    return right > left ? (left + right) / 2 : null;
  }
  var docX = center(views.doc || present.doc), mapX = center(views.map || present.map);
  if (docX === null) return mapX === null ? fallback : present.map;
  if (mapX === null) return present.doc;
  if (Math.abs(docX - mapX) < 1) return fallback;
  return docX > mapX ? present.doc : present.map;
}

function inkUpdateToolbarContext() {
  var bar = INK_TOOLBAR, target = INK_EDIT_PAGE;
  if (!bar || !bar.ready || !target) return;
  var hist = inkHistoryState(target);
  var context = { surface: target.surface, selected: !!(target === INK_UI ? INK_SEL : target.selection),
    canUndo: !!hist.canUndo, canRedo: !!hist.canRedo };
  var signature = JSON.stringify(context);
  if (bar.toolbarContext === signature) return;
  bar.toolbarContext = signature;
  inkWithPage(bar, function () { inkCall('toolbarContext', context); });
}

function inkShowToolbar(ui) {
  if (!ui || INK_TOOLBAR === ui) return;
  var old = INK_TOOLBAR;
  INK_TOOLBAR = ui;
  ui.toolbarContext = null;
  if (old && old.ready) inkWithPage(old, function () { inkCall('toolbarVisible', false); });
  if (ui.ready) inkWithPage(ui, function () {
    inkCall('state', inkHistoryState());
    inkCall('layers', inkLayersInfo());
    inkCall('toolbarVisible', true);
  });
}

function inkIsDrawing(addon) {
  return !!INK_UI;
}

function inkToggle(addon) {
  if (INK_UI) inkRequestClose(INK_TOOLBAR, false);
  else inkOpenOverlay(addon);
}

function inkPickSurface(views, wanted) {
  if (wanted && views[wanted]) return wanted;
  var prefs = inkLoadPrefs() || {};
  if (views.map && views.doc) return prefs.surface === 'doc' ? 'doc' : 'map';
  return views.map ? 'map' : 'doc';
}

function inkOpenOverlay(addon, wanted) {
  if (INK_UI) inkCloseOverlay();
  // Returning to an already open study after a second window closes may
  // leave the notebook timer stopped or still attached to the other scene.
  if (typeof inkStartTimer === 'function') inkStartTimer(addon);
  var views = inkSync(addon);
  if (views && INK_MN_NATIVE) {
    // The paired Mac overlay writes into the already mounted native canvas.
    // Other builds switch to the hand when reclaiming the pen buttons.
    INK_MN_NATIVE = null;
    if (!inkPairedMacScene()) ['map', 'doc'].forEach(function (k) {
      var t = INK_MN[k];
      if (t && t.pen.window && t.pen.selected && t.hand && t.hand.window) t.hand.sendActionsForControlEvents(1 << 6);
    });
    inkHookMNPens(addon, views);
  }
  if (!views) {
    inkHud(addon, 'MN Ink：请先打开脑图或文档 · open a mind map or a PDF first');
    return;
  }
  var surface = inkPickSurface(views, wanted);
  var first = inkMountPage(addon, views, surface);
  INK_EDIT_PAGE = first;
  inkShowToolbar(first);
  inkUsePage(first);
  inkReconcilePages(addon, views);
  inkGuardMNPen(addon);
  inkRefreshButton(addon);
  inkMarkMNPens();
  inkWakeTabletBridge(first);
}

// Give an already running helper time to connect. Only the explicit opening
// of a paired Mac toolbar schedules a launch; closing a helper mid-session
// or leaving the study must never start it again in the background.
function inkWakeTabletBridge(first) {
  if (!first || !first.nativeBridgeBuild) return;
  NSTimer.scheduledTimerWithTimeInterval(0.8, false, function () {
    if (INK_CLOSING || INK_PANES[first.surface] !== first ||
        Object.keys(INK_PANES).some(function (kind) { return INK_PANES[kind].bridgeConnectedThisSession; })) return;
    try { inkApp().openURL(NSURL.URLWithString('mninktabletbridge://connect')); }
    catch (_) { inkHud(first.addon, 'Open MN Ink Tablet Bridge to use tablet pressure and native handwriting.', 4); }
  });
}

function inkMountPage(addon, views, surface) {
  var ctx = views[surface];
  var web = new UIWebView((ctx.paged ? ctx.scroll : ctx.host).frame);
  web.scalesPageToFit = false;
  web.autoresizingMask = (1 << 1) | (1 << 4);
  inkMakeTransparent(web);
  var delegate = MNInkWebBridge.new();
  web.delegate = delegate;
  inkPlaceInputView(web, ctx);
  var macHost = Application.sharedInstance().osType === 2;
  var ui = { host: ctx.host, topicId: views.topicId, md5: ctx.md5, web: web, delegate: delegate, addon: addon, pageId: inkNewId(), lastSeq: 0, surface: surface, macHost: macHost,
    tabletDiagnostics: !!(INK_TOOLBAR && INK_TOOLBAR.tabletDiagnostics), macCapsule: macHost && parseInt(inkApp().appVersion, 10) >= 5 };
  ui.nativeBridgeBuild = ui.macCapsule && typeof INK_PAIRED_TABLET_BUILD !== 'undefined' && INK_PAIRED_TABLET_BUILD;
  INK_PANES[surface] = ui;
  var html = INK_PAGE_HTML.replace('/*@@TABLET_HOST@@*/ true', String(macHost))
    .replace('/*@@INK_PAGE_ID@@*/ null', JSON.stringify(ui.pageId));
  web.loadHTMLStringBaseURL(html, null);
  return ui;
}

// MarginNote's UIWebView is a wrapper (MNUWebView) around a WKWebView; every
// layer down to the scroll view must be non-opaque for the content to show.
function inkMakeTransparent(view) {
  var queue = [view];
  for (var depth = 0; depth < 3 && queue.length; depth++) {
    var next = [];
    queue.forEach(function (v) {
      v.opaque = false;
      v.backgroundColor = UIColor.clearColor();
      var subs = v.subviews || [];
      for (var i = 0; i < subs.length; i++) next.push(subs[i]);
    });
    queue = next;
  }
}

function inkUnmountPage(ui) {
  if (ui.nativeStrokes) inkDrainNativeStrokes(ui);
  if (INK_UI === ui) inkUsePage(null);
  if (ui.hiddenStroke) {
    var layer = inkLayerOf(ui.hiddenStroke);
    if (layer) layer.hidden = false;
  }
  if (ui === INK_TOOLBAR) INK_TOOLBAR = null;
  if (ui === INK_EDIT_PAGE) INK_EDIT_PAGE = null;
  delete INK_PANES[ui.surface];
  try {
    if (ui.trackpadPinch) {
      ui.web.removeGestureRecognizer(ui.trackpadPinch);
      ui.trackpadPinch.delegate = null;
      ui.trackpadPinch.removeTargetAction(ui.pinchTarget, 'didPinch:');
      ui.trackpadPinch = ui.pinchTarget = null;
    }
    ui.web.stopLoading();
    ui.web.delegate = null;
    ui.web.removeFromSuperview();
  } catch (e) {}
}

function inkCloseOverlay() {
  var ui = INK_UI || INK_TOOLBAR;
  if (!ui) return;
  INK_CLOSING = null;
  Object.keys(INK_PANES).forEach(function (k) { inkUnmountPage(INK_PANES[k]); });
  inkCommit();
  inkRefreshButton(ui.addon);
  inkMarkMNPens();
}

// Drain both independent page queues before a normal close, including a map
// dot waiting for double-tap detection. A closed pane never receives a retry.
function inkRequestClose(source, useMNPen, alreadyDrained) {
  if (!INK_CLOSING) {
    INK_CLOSING = { source: source, nativePen: useMNPen, nativePage: INK_EDIT_PAGE || source,
      nativeDeadline: Date.now() + 2000 };
    inkEachPage(function (p) {
      p.drained = !p.ready || (p === source && alreadyDrained);
      if (!p.drained) inkCall('drain');
    });
  }
  if (alreadyDrained) source.drained = true;
  if (Object.keys(INK_PANES).some(function (k) { return !INK_PANES[k].drained; })) return;
  // A stroke waiting for its first canvas, bridge handshake or retry has
  // no transfer in flight yet. Give both queues one shared grace period.
  // An active transfer always gets its own normal confirmation or timeout.
  var closing = INK_CLOSING, panes = Object.keys(INK_PANES);
  var queued = panes.some(function (k) {
    var order = INK_PANES[k].nativeOrder;
    return order && order.length;
  });
  if (queued && Date.now() < closing.nativeDeadline) {
    closing.nativePending = true;
    if (!closing.nativeTimer) {
      var remaining = Math.max(1, closing.nativeDeadline - Date.now());
      closing.nativeTimer = NSTimer.scheduledTimerWithTimeInterval(remaining / 1000, false, function () {
        if (INK_CLOSING !== closing) return;
        closing.nativeDeadline = 0;
        closing.nativeTimer = null;
        inkRequestClose(closing.source, closing.nativePen);
      });
      // Don't spend the grace period sleeping through a transport backoff.
      panes.forEach(function (k) {
        var p = INK_PANES[k], head = p && p.nativeOrder && p.nativeOrder[0];
        if (head && INK_CLOSING === closing && !p.nativeInFlight && p.nativeStrokeCapability)
          inkResumeNativeMerge(p, p.nativeStrokes[head]);
      });
    }
    return;
  }
  if (panes.some(function (k) { return !!INK_PANES[k].nativeInFlight; })) {
    closing.nativePending = true;
    return;
  }
  if (closing.nativeTimer) closing.nativeTimer.invalidate();
  INK_CLOSING = null;
  if (closing.nativePen) {
    inkUsePage(INK_PANES[closing.nativePage.surface] || INK_TOOLBAR);
    inkUseMNPen(closing.source.addon);
  } else inkCloseOverlay();
}

function inkRefreshButton(addon) {
  try {
    inkStudy(addon).refreshAddonCommands();
  } catch (e) {}
}

function inkLayoutOverlay(addon) {
  if (!INK_TOOLBAR || INK_TOOLBAR.addon !== addon) return;
  var views = inkFindViews(addon);
  if (!views || views.topicId !== INK_TOOLBAR.topicId) {
    if (!inkHoldNativeMapPage(INK_PANES.map, views) && !inkHoldNativeMapPage(INK_PANES.doc, views)) inkCloseOverlay();
    return;
  }
  inkReconcilePages(addon, views);
}

function inkReconcilePages(addon, views) {
  var oldTarget = INK_EDIT_PAGE, oldBar = INK_TOOLBAR;
  ['doc', 'map'].forEach(function (kind) {
    var ctx = views[kind], ui = INK_PANES[kind];
    if (!ctx && inkHoldNativeMapPage(ui, views)) return;
    if (ui && (!ctx || ctx.host !== ui.host || ctx.md5 !== ui.md5)) {
      inkUnmountPage(ui);
      ui = null;
    }
    if (ctx && !ui && !INK_CLOSING) inkMountPage(addon, views, kind);
  });
  inkShowToolbar(inkToolbarHost(views));
  if (!INK_EDIT_PAGE) INK_EDIT_PAGE = INK_PANES[oldTarget && oldTarget.surface] || INK_TOOLBAR;
  if (oldBar !== INK_TOOLBAR || oldTarget !== INK_EDIT_PAGE) inkUpdateToolbarContext();
  inkUsePage(INK_TOOLBAR);
  if (INK_CLOSING) {
    if (!INK_TOOLBAR) {
      INK_CLOSING = null;
      inkCommit();
      inkRefreshButton(addon);
      inkMarkMNPens();
    } else inkRequestClose(INK_CLOSING.source, INK_CLOSING.nativePen);
    return;
  }
  var paired = !!(INK_PANES.doc && INK_PANES.map);
  inkEachPage(function (ui) {
    if (ui.paired !== paired) {
      ui.paired = paired;
      if (ui.ready) inkCall('pairedPanes', paired);
    }
    if (views[ui.surface]) inkLayoutPage(views[ui.surface]);
  });
}

function inkPlaceInputView(web, ctx) {
  if (ctx.paged) {
    var surf = inkSurf('doc');
    var root = surf && surf.md5 === ctx.md5 && surf.root.superview === ctx.host ? surf.root : null;
    inkStackPagedViews(ctx, root, web);
  } else if (ctx.host.superview && web.superview !== ctx.host.superview) {
    ctx.host.superview.insertSubviewAboveSubview(web, ctx.host);
  }
  var frame = (ctx.paged ? ctx.scroll : ctx.host).frame, current = web.frame;
  if (!current || current.x !== frame.x || current.y !== frame.y ||
      current.width !== frame.width || current.height !== frame.height) web.frame = frame;
}

function inkLayoutPage(ctx) {
  if (INK_UI.ready && INK_UI.canTakeover !== inkCanTakeOverMNPen()) {
    INK_UI.canTakeover = inkCanTakeOverMNPen();
    inkCall('penTakeoverAvailable', INK_UI.canTakeover);
  }
  inkPlaceInputView(INK_UI.web, ctx);
  // Native navigation and delayed PDF layout can also change the canvas
  // transform after the immediate gesture response. Keep the page in sync.
  if (INK_UI.viewSignature) inkSendView({ active: ctx }, false);
  if (INK_UI.macHost && INK_UI.ready) {
    var viewport = inkNativeViewport(INK_UI);
    var signature = JSON.stringify(viewport);
    if (signature !== INK_UI.viewportSignature) {
      INK_UI.viewportSignature = signature;
      inkCall('nativeViewport', viewport);
    }
  }
  if (INK_UI.macCapsule) {
    var insets = inkToolbarInsets(INK_UI.web);
    if (!INK_UI.insets || INK_UI.insets.top !== insets.top || INK_UI.insets.bottom !== insets.bottom ||
        INK_UI.insets.right !== insets.right) {
      INK_UI.insets = insets;
      inkCall('toolbarInsets', insets);
    }
  }
}

// Quartz positions are relative to the front Mac window. Catalyst exposes
// the drawing page in UIKit window points, including the embedded WebKit inset.
function inkNativeViewport(ui) {
  if (!ui.macHost) return null;
  var input = inkInputView(ui), win = ui.web.window;
  if (!input || !win || !input.convertRectToView) return null;
  var rect = input.convertRectToView(input.bounds, win), bounds = win.bounds;
  if (!rect || rect.width <= 0 || rect.height <= 0 || bounds.width <= 0 || bounds.height <= 0) return null;
  return { x: rect.x - bounds.x, y: rect.y - bounds.y, width: rect.width, height: rect.height,
    winWidth: bounds.width, winHeight: bounds.height };
}

// The helper can see a tip event even when Catalyst never gives WebKit a
// pointerdown. Only start that stroke if UIKit routes this point into this
// overlay. The drawing page checks its canvas separately from its toolbar.
function inkNativeHit(ui, m) {
  var reply = { id: m.id, ok: false, viewport: inkNativeViewport(ui), reason: 'Window unavailable' };
  var v = reply.viewport, win = ui.web.window;
  if (!v || !win || !win.hitTestWithEvent) return reply;
  if (!(m.u >= 0 && m.u < 1 && m.v >= 0 && m.v < 1 &&
      Math.abs(m.w - v.winWidth) <= 1 && Math.abs(m.h - v.winHeight) <= 1)) return reply;
  var x = m.u * v.winWidth, y = m.v * v.winHeight;
  if (x < v.x || x >= v.x + v.width || y < v.y || y >= v.y + v.height) {
    reply.reason = 'Outside the selected pane';
    return reply;
  }
  var focused = inkApp().focusWindow;
  if (typeof focused === 'function') focused = focused.call(inkApp());
  if ((focused && focused !== win) || win.isKeyWindow === false || win.keyWindow === false) {
    reply.reason = 'Study window is inactive';
    return reply;
  }
  var at = win.hitTestWithEvent({ x: x + win.bounds.x, y: y + win.bounds.y }, null);
  for (var view = at; view; view = view.superview) {
    if (view === ui.web) {
      reply.ok = true;
      delete reply.reason;
      return reply;
    }
  }
  reply.reason = 'Over a MarginNote control';
  return reply;
}

// Catalyst can route magnification into UIKit without dispatching a WebKit
// GestureEvent. Listen on this mounted drawing view, including its WebKit
// descendants. Ordinary touch/pen input continues through WebKit.
function inkInstallTrackpadPinch(ui) {
  if (!ui.macHost || ui.trackpadPinch || typeof UIPinchGestureRecognizer === 'undefined' ||
      typeof MNInkTrackpadTarget === 'undefined' || !ui.web.addGestureRecognizer) return;
  try {
    var target = MNInkTrackpadTarget.new();
    var pinch = UIPinchGestureRecognizer.new();
    pinch.addTargetAction(target, 'didPinch:');
    pinch.delegate = target;
    pinch.cancelsTouchesInView = false;
    pinch.delaysTouchesBegan = false;
    pinch.delaysTouchesEnded = false;
    ui.web.addGestureRecognizer(pinch);
    ui.pinchTarget = target; // UIGestureRecognizer does not retain its delegate.
    ui.trackpadPinch = pinch;
  } catch (e) { inkLog('native pinch unavailable: ' + e); }
}

function inkTrackpadPinch(gesture) {
  var ui = [INK_PANES.doc, INK_PANES.map].filter(function (p) { return p && p.trackpadPinch === gesture; })[0];
  if (!ui || !ui.ready) return;
  var phase = [null, 'begin', 'move', 'end', 'cancel', 'cancel'][gesture.state];
  if (!phase || (phase !== 'begin' && !ui.pinchPoint)) return;
  var point = ui.pinchPoint, win = ui.web.window, scale = gesture.scale;
  if (phase === 'begin') {
    ui.pinchPoint = null;
    if (!win) return;
    var pos = gesture.locationInView(win), b = win.bounds;
    if (!pos || !inkNativeHit(ui, { u: (pos.x - b.x) / b.width, v: (pos.y - b.y) / b.height,
          w: b.width, h: b.height }).ok) return;
  }
  if (phase !== 'cancel') {
    var focused = inkApp().focusWindow;
    if (typeof focused === 'function') focused = focused.call(inkApp());
    if (!win || (focused && focused !== win) || win.isKeyWindow === false || win.keyWindow === false) {
      if (phase === 'begin') return;
      phase = 'cancel';
    }
  }
  if (phase === 'begin' || phase === 'move') {
    var input = inkInputView(ui), r = input && input.bounds, pt = input && gesture.locationInView(input);
    if (!pt || !r || !(r.width > 0 && r.height > 0) || !Number.isFinite(pt.x) || !Number.isFinite(pt.y) ||
        !(scale > 0 && Number.isFinite(scale))) {
      if (phase === 'begin') return;
      phase = 'cancel';
    } else point = { u: (pt.x - r.x) / r.width, v: (pt.y - r.y) / r.height, scale: scale };
  }
  if (!point) return;
  ui.pinchPoint = phase === 'begin' || phase === 'move' ? point : null;
  inkWithPage(ui, function () {
    inkCall('trackpadPinch', { phase: phase, u: point.u, v: point.v,
      scale: scale > 0 && Number.isFinite(scale) ? scale : point.scale, t: Date.now() });
  });
}

// MN5's floating header and tool capsule, including their grab handles, occupy
// about 105 points at the top and 100 at the bottom of the Mac study window.
// The floating buttons at mid-right also occupy the outer 74 points. A split
// or embedded drawing pane may already clear one or more of these edges.
// Only move the controls; all ink still uses the full-size host coordinate space.
function inkToolbarInsets(web) {
  var top = 120, bottom = 112, right = 74, win = web.window;
  if (win && web.convertRectToView) {
    var pane = web.convertRectToView(web.bounds, win), bounds = win.bounds;
    if (pane && bounds) {
      top -= Math.max(0, pane.y - bounds.y);
      bottom -= Math.max(0, (bounds.y + bounds.height) - (pane.y + pane.height));
      right -= Math.max(0, (bounds.x + bounds.width) - (pane.x + pane.width));
    }
  }
  return { top: Math.max(12, Math.ceil(top)), bottom: Math.max(16, Math.ceil(bottom)), right: Math.max(8, Math.ceil(right)) };
}

function inkJs(code) {
  if (INK_UI) INK_UI.web.evaluateJavaScript(code, null);
}

function inkCall(fn, arg) {
  inkJs('window.ink && ink.' + fn + '(' + JSON.stringify(arg === undefined ? null : arg) + ')');
}

// The page can keep its last PencilKit frame until the destination canvas
// owns the stroke. A transport ack still goes out immediately for the batch.
function inkAcknowledgeStroke(packet, stroke) {
  var job = stroke && INK_UI.nativeStrokes && INK_UI.nativeStrokes[stroke.id];
  if (job && job.previewLid != null && job.previewLid === packet.lid) {
    job.previewAwaitingAck = true;
    return;
  }
  inkCall('committed', {lid:packet.lid, ok:!!stroke, state:inkHistoryState()});
}

function inkFinishNativePreview(job, ok) {
  var ui = job.previewUI;
  if (!job.previewAwaitingAck || !ui || INK_PANES[ui.surface] !== ui) return;
  job.previewAwaitingAck = false;
  inkWithPage(ui, function () {
    inkCall('committed', {lid:job.previewLid, ok:ok, state:inkHistoryState(ui)});
  });
}

function inkReleaseNativePreview(ui, lid) {
  if (!ui.nativeStrokes) return;
  var ids = Object.keys(ui.nativeStrokes);
  for (var i = 0; i < ids.length; i++) {
    var job = ui.nativeStrokes[ids[i]];
    if (job.previewLid !== lid || job.previewUI !== ui) continue;
    inkRenderStroke(job.stroke);
    inkFinishNativePreview(job, true);
    delete job.previewLid;
    delete job.previewUI;
    return;
  }
}

// An optional marker backdrop must never serialize the live layer or start a
// large cold spatial lookup on pen-down. Encode just the strokes near this tip.
function inkMarkerBackdrop(ui, drawing, geometry) {
  try {
    var index = ui.nativeStrokeIndex;
    if (!index || !index.match.containsObject(drawing)) {
      var value = inkEditCall(drawing, 'valueForKeyPath', 'strokes.@count');
      if (value && typeof value === 'object') value = inkEditGet(value, 'stringValue');
      var count = Number(value);
      if (!Number.isSafeInteger(count) || count <= 0 || count > 512) return null;
    }
    var origin = geometry.origin, radius = Math.min(512, Math.max(32, 512 * geometry.scale));
    var found = inkLocalEraseCandidates(ui, drawing, {pts:[origin.x, origin.y], radius:radius}, 1024);
    if (!found || !found.indices.length || found.indices.length > 32) return null;
    var subset = inkLocalCandidateDrawing(drawing, found.indices, ui);
    var nearby = inkEditStrokes(subset), points = 0;
    for (var i = 0; i < nearby.length; i++) {
      var path = inkEditGet(nearby[i], 'path');
      var n = path && (typeof path.count === 'function' ? path.count() : path.count);
      if (n == null && path) {
        var boxed = inkEditCall(path, 'valueForKey', 'count');
        n = Number(typeof boxed === 'object' && boxed ? inkEditGet(boxed, 'stringValue') : boxed);
      }
      if (!Number.isSafeInteger(n) || n <= 0 || (points += n) > 8192) return null;
    }
    var upload = inkPrepareMapUpload(subset, 65536);
    if (upload.size > 65536 || !NSSet.setWithObject(drawing).containsObject(inkGetNativeDrawing(geometry.canvas))) return null;
    return {region:{x:origin.x-radius, y:origin.y-radius, width:radius*2, height:radius*2},
      encoding:upload.encoding, data:upload.chunk(0)};
  } catch (_) { return null; }
}

function inkSendNativePreviewContact(ctx, msg) {
  var reply = {lid:msg.lid, scale:0};
  try {
    var contact = ctx.kind === 'doc' ? INK_UI.pdfStrokeContact : null;
    if (INK_UI.nativeStrokeCapability && inkActiveLayer() === 'default' &&
        (ctx.kind !== 'doc' || contact && contact.id === msg.lid && !contact.error)) {
      var geometry = inkNativePreviewGeometry(ctx, contact, msg.x, msg.y);
      if (geometry) {
        reply.scale = geometry.scale;
        // A marker blends with the underlying handwriting. The helper may
        // reuse its existing drawing only when this exact canvas still owns it.
        var cache = INK_UI.nativeRevision;
        if (msg.marker && !INK_UI.nativeInFlight && !(INK_UI.nativeOrder && INK_UI.nativeOrder.length)) {
          var drawing = inkGetNativeDrawing(geometry.canvas);
          if (cache && cache.canvas === geometry.canvas && cache.drawing.containsObject(drawing)) {
            reply.baseRevision = cache.token;
            reply.origin = geometry.origin;
          } else if (INK_UI.nativeDeltaCapability && drawing && geometry.origin) {
            var backdrop = inkMarkerBackdrop(INK_UI, drawing, geometry);
            if (backdrop) { reply.backdrop = backdrop; reply.origin = geometry.origin; }
          }
        }
        var style = geometry.canvas.traitCollection && geometry.canvas.traitCollection.userInterfaceStyle;
        if (style === 1 || style === 2) reply.appearance = style === 2 ? 'dark' : 'light';
      }
    }
  } catch (e) { /* A view can detach between pen contact and this batch. */ }
  inkCall('nativePreviewContact', reply);
}

function inkOnPageUrl(url) {
  var q = url.indexOf('?');
  if (q < 0) return;
  var data = JSON.parse(decodeURIComponent(url.slice(q + 1)));
  // A delayed navigation from the preceding overlay has its own sequence
  // counter and screen coordinates. Only its originating page can use it.
  var ui = [INK_PANES.doc, INK_PANES.map].filter(function (p) { return p && p.pageId === data.page; })[0];
  if (!ui) return;
  try { inkWithPage(ui, function () { inkDispatchBatch(ui, data); }); }
  finally { inkUsePage(INK_TOOLBAR); }
}

function inkDispatchBatch(ui, data) {
  if (data.seq > ui.lastSeq) {
    var onlyView = data.msgs.every(function (m) {
      return ['view', 'move', 'xform', 'paneContact', 'paneUsed', 'pdfStrokeContact', 'nativePreviewContact', 'nativePreviewRelease', 'nativeHit', 'prefs', 'tabletDiagnostics', 'mapTransfer'].indexOf(m.t) >= 0;
    });
    var views = onlyView ? inkFindViews(INK_UI.addon) : inkSync(INK_UI.addon);
    if (!views || views.topicId !== ui.topicId || !views.active ||
        views.active.host !== ui.host || views.active.md5 !== ui.md5) {
      if (ui.nativeEraserGesture) inkCancelNativeEraser(ui);
      inkLayoutOverlay(ui.addon);
      return;
    }
    ui.lastSeq = data.seq;
    for (var i = 0; i < data.msgs.length && INK_UI === ui; i++) {
      var m = data.msgs[i];
      try {
        inkHandleMsg(views, m);
      } catch (e) {
        inkLog('message ' + m.t + ' failed: ' + e);
        inkCall('error', String(e && e.message ? e.message : e));
      }
    }
  }
  if (INK_PANES[ui.surface] === ui) inkJs('window.ink && ink.ack(' + data.seq + ')');
}

function inkRefreshPages(views) {
  inkEachPage(function (p) {
    if (!p.ready || !views[p.surface]) return;
    INK_SEL = null;
    inkCall('layers', inkLayersInfo());
    inkPushState(Object.assign({}, views, { active: views[p.surface] }), { nodes: true, sel: true });
  });
}

function inkPushState(views, opts) {
  inkCall('state', inkHistoryState());
  if (opts && opts.nodes) {
    inkCall('nodes', inkSnapNodes(views));
    inkPushCards(views, true);
  }
  if (opts && opts.sel) inkCall('selection', INK_SEL ? inkSelectionInfo(views) : null);
  inkUpdateToolbarContext();
}

// Card frames for the page (double-tap detection); only sent when they change.

function inkPushCards(views, force) {
  var rects = inkCardRects(views);
  var sig = rects.join(',');
  if (!force && sig === INK_UI.cardsSignature) return;
  INK_UI.cardsSignature = sig;
  inkCall('cards', rects);
}

function inkViewInfo(views) {
  var ctx = views.active, v = inkSurfView(ctx), sv = ctx.scroll;
  // In a spread the outer view's coordinates are stable. Each page has its
  // own zoom range, determined once a gesture supplies its location.
  if (ctx.paged) { v.paged = true; return v; }
  // The canvas-to-WebKit transform can include a scale imposed by the
  // containing view. UIScrollView's zoom limits use its own coordinate space.
  var factor = v.z / sv.zoomScale;
  if (Number.isFinite(factor) && factor > 0 && sv.minimumZoomScale > 0 && sv.maximumZoomScale >= sv.minimumZoomScale) {
    v.minZ = sv.minimumZoomScale * factor;
    v.maxZ = sv.maximumZoomScale * factor;
  } else v.minZ = v.maxZ = v.z;
  return v;
}

function inkSendView(views, force) {
  var view = inkViewInfo(views), signature = JSON.stringify(view);
  if (!force && signature === INK_UI.viewSignature) return;
  INK_UI.viewSignature = signature;
  inkCall('setView', view);
}

function inkHandleMsg(views, m) {
  var pdfPage;
  if (views.active.kind === 'doc' && (m.t === 'stroke' || m.t === 'scribble')) {
    var packet = m.t === 'stroke' ? m : m.stroke;
    pdfPage = inkPDFGesturePage(views.active, INK_UI.pdfStrokeContact, packet.lid, packet.pts, 3);
    INK_UI.pdfStrokeContact = null;
    if (pdfPage.error) {
      inkCall('committed', {lid:packet.lid, ok:false, state:inkHistoryState()});
      inkCall('error', pdfPage.error);
      return;
    }
  }
  switch (m.t) {
    case 'ready': {
      var cards = inkCardRects(views);
      INK_UI.cardsSignature = cards.join(',');
      var viewport = inkNativeViewport(INK_UI);
      INK_UI.ready = true;
      inkInstallTrackpadPinch(INK_UI);
      INK_UI.viewportSignature = JSON.stringify(viewport);
      var initialView = inkViewInfo(views);
      INK_UI.viewSignature = JSON.stringify(initialView);
      INK_UI.canTakeover = inkCanTakeOverMNPen();
      inkCall('init', {
        canTakeover: INK_UI.canTakeover,
        prefs: inkLoadPrefs(), view: initialView, state: inkHistoryState(), nodes: inkSnapNodes(views),
        showToolbar: INK_UI === INK_TOOLBAR, pairedPanes: !!INK_UI.paired, surface: INK_UI.surface, surfaces: { map: !!views.map, doc: !!views.doc }, clip: !!(INK_CLIP && INK_CLIP.length),
        storage: INK_STORE && INK_STORE.file ? 'file' : 'notebook', version: INK_VERSION, layers: inkLayersInfo(),
        cards: cards, macHost: INK_UI.macHost, nativePinch: !!INK_UI.trackpadPinch,
        nativeViewport: viewport, tabletDiagnostics: INK_UI.tabletDiagnostics,
        toolbarInsets: INK_UI.macCapsule ? inkToolbarInsets(INK_UI.web) : null
      });
      INK_UI.toolbarContext = null;
      inkUpdateToolbarContext();
      break;
    }
    case 'nativeHit':
      inkCall('nativeHit', inkNativeHit(INK_UI, m));
      break;
    case 'eyedropMode':
      var requester = INK_UI;
      inkEachPage(function (p) { if (p !== requester && p.ready) inkCall('eyedropMode', !!m.enabled); });
      break;
    case 'pick':
      inkEachPage(function (p) { if (p.ready) inkCall('eyedropMode', false); });
      inkCall('picked', inkPick(views, m));
      break;
    case 'bindAt': {
      var berr = inkBindSelectionAt(views, m);
      if (berr) inkCall('error', berr);
      else inkCall('toast', '已绑定到这张卡片');
      inkPushState(views, { nodes: true, sel: true });
      break;
    }
    case 'cardDrawing':
      inkCall('cardDrawing', inkSelectionDrawing(views));
      break;
    case 'tabletListening': {
      var bar = INK_TOOLBAR;
      if (!INK_UI.nativeBridgeBuild || !bar) break;
      if (m.listening === true) { bar.tabletInputWarning = null; break; }
      var warning = m.permission === false
        ? 'Enable Input Monitoring for MN Ink Tablet Bridge in System Settings to receive XPPen pressure and tilt.'
        : 'Tablet input is unavailable. Reopen MN Ink Tablet Bridge to restore XPPen pressure and tilt.';
      if (bar.tabletInputWarning !== warning) inkHud(bar.addon, warning, 6);
      bar.tabletInputWarning = warning;
      break;
    }
    case 'nativeStrokeCapability':
      INK_UI.nativeStrokeCapability = m.enabled === true && INK_UI.macHost;
      INK_UI.nativeHost = INK_UI.nativeStrokeCapability && m.host && m.host.schema === 1 ? m.host : null;
      INK_UI.healthCode = null; // Report again after a reconnect or probe change.
      INK_UI.nativePatchCapability = INK_UI.nativeStrokeCapability && Number.isSafeInteger(m.canonicalLimit) && m.canonicalLimit > 0 ? m.canonicalLimit : 0;
      INK_UI.nativeDeltaCapability = INK_UI.nativeStrokeCapability && m.nativeDelta === true;
      INK_UI.nativeCompareCapability = !!INK_UI.nativePatchCapability && m.nativeCompare === true;
      INK_UI.nativeEraseCapability = INK_UI.nativeStrokeCapability && m.nativeErase === true;
      if (!INK_UI.nativeEraseCapability && INK_UI.nativeEraserGesture) inkCancelNativeEraser(INK_UI);
      if (INK_UI.nativeStrokeCapability) {
        INK_UI.bridgeConnectedThisSession = true;
        if (INK_UI.nativeBridgeBuild) inkRememberNativeBridge();
        INK_UI.nativeBridgeDeadline = 0;
        INK_UI.nativeOfflineNotice = false;
        inkEnsureNativeSurface(INK_UI, views);
        inkReportNativeRecovery(INK_UI);
        if (INK_UI.nativeOrder && INK_UI.nativeOrder.length)
          inkResumeNativeMerge(INK_UI, INK_UI.nativeStrokes[INK_UI.nativeOrder[0]]);
      }
      else {
        inkForgetBridgeToken(INK_UI);
        if (INK_UI.nativeInFlight) inkFailMapStream(INK_UI, INK_UI.nativeInFlight, 'The tablet bridge disconnected.');
      }
      inkCheckNativeHealth(INK_UI, views);
      break;
    case 'copyNativeHealth':
      inkCopyNativeHealth(INK_UI);
      break;
    case 'mapTransfer':
      inkReceiveMapTransfer(INK_UI, m);
      break;
    case 'copyNativeHandwriting': {
      if (!INK_UI.macHost || INK_UI.surface !== 'map' || typeof m.id !== 'string') break;
      var copy = { id: m.id };
      try { copy.strokes = inkNativeHandwriting(views); }
      catch (e) { copy.error = String(e.message || e); }
      inkCall('nativeHandwriting', copy);
      break;
    }
    case 'createCard': {
      var cerr = inkCreateCard(views, m);
      if (cerr) inkCall('error', cerr);
      else inkCall('toast', '已转为卡片');
      inkPushState(views, { nodes: true, sel: true });
      break;
    }
    case 'layer': {
      if (m.op === 'add' || m.op === 'activate' || m.id === 'default' && (m.op === 'toggle' || m.op === 'delete')) {
        inkEachPage(function (p) { if (p.nativeEraserGesture) inkCancelNativeEraser(p); });
      }
      var lerr = inkLayerOp(INK_UI.addon, m);
      if (lerr) inkCall('error', lerr);
      views = inkFindViews(INK_UI.addon) || views;
      inkRefreshPages(views);
      break;
    }
    case 'tapCard':
      if (inkTapCard(views, m)) inkCall('toast', '聚焦到这张卡片');
      else inkCall('toast', '这里没有卡片');
      break;
    case 'dblTap':
      INK_UI.heldDot = null;
      if (m.dots && m.dots.length && INK_UI.flushedDot === m.dots[0].lid) {
        inkHandleMsg(views, m.dots[1]);
        break;
      }
      // Two quick dots in the same spot: focus the card under them, or keep
      // the dots when there is no card (they were just dots).
      if (!inkTapCard(views, m)) {
        (m.dots || []).forEach(function (d) {
          var s2 = inkCommitStroke(views, d);
          inkAcknowledgeStroke(d, s2);
        });
      } else {
        (m.dots || []).forEach(function (d) { inkCall('committed', { lid: d.lid, ok: false, state: inkHistoryState() }); });
      }
      break;
    case 'view':
      inkApplyView(views, m);
      if (views.active.kind === 'doc') inkSync(INK_UI.addon); // newly visible pages
      inkSendView(views, true); // Correct WebKit's prediction even at a native scroll/zoom limit.
      break;
    case 'paneContact':
      INK_EDIT_PAGE = INK_UI;
      inkUpdateToolbarContext();
      var peer = INK_PANES[INK_UI.surface === 'map' ? 'doc' : 'map'];
      if (peer && peer.heldDot) inkWithPage(peer, function () {
        var priorViews = inkFindViews(peer.addon);
        if (!priorViews || priorViews.topicId !== peer.topicId || !priorViews.active || priorViews.active.host !== peer.host) return;
        var dot = peer.heldDot;
        peer.heldDot = null;
        inkHandleMsg(priorViews, dot);
        peer.flushedDot = dot.lid;
        inkCall('forgetDot', dot.lid);
      });
      break;
    case 'paneUsed':
      INK_EDIT_PAGE = INK_UI;
      inkUpdateToolbarContext();
      break;
    case 'pdfStrokeContact':
      if (views.active.kind === 'doc') {
        INK_UI.pdfStrokeContact = inkPDFContact(views.active, m.lid, m.x, m.y,
          INK_UI.nativeBridgeBuild || INK_UI.nativeStrokeCapability);
        inkCall('pdfStrokeClip', {lid:m.lid, rect:INK_UI.pdfStrokeContact.clip || [0,0,0,0]});
      }
      break;
    case 'holdDot':
      INK_UI.heldDot = m.stroke;
      break;
    case 'nativePreviewContact':
      inkSendNativePreviewContact(views.active, m);
      break;
    case 'nativePreviewRelease':
      inkReleaseNativePreview(INK_UI, m.lid);
      break;
    case 'stroke': {
      if (INK_UI.flushedDot === m.lid) break;
      if (INK_UI.heldDot && INK_UI.heldDot.lid === m.lid) INK_UI.heldDot = null;
      var s = inkCommitStroke(views, m, pdfPage);
      inkAcknowledgeStroke(m, s);
      if (s && s.shape) inkCall('nodes', inkSnapNodes(views));
      if (!s) inkCall('error', inkPageWriteError(views.active, m));
      if (INK_TOOLBAR !== INK_UI) inkUpdateToolbarContext();
      break;
    }
    case 'mnPen':
      inkRequestClose(INK_UI, true, true);
      return;
    case 'scribble': {
      // A scribble over pen strokes erases them; otherwise it is plain ink.
      var gone = inkScribbleTargets(views, m, pdfPage);
      if (gone.length) {
        inkApply({ add: [], remove: gone });
        inkCommit('涂抹擦除');
        inkCall('committed', { lid: m.stroke.lid, ok: false, erased: gone.length, state: inkHistoryState() });
        inkPushState(views, { nodes: true });
        break;
      }
      var s3 = inkCommitStroke(views, m.stroke, pdfPage);
      inkAcknowledgeStroke(m.stroke, s3);
      if (!s3) inkCall('error', inkPageWriteError(views.active, m.stroke));
      break;
    }
    case 'erase':
      if (views.active.kind === 'doc') {
        if (m.first) {
          if (INK_UI.nativeEraserGesture) inkCancelNativeEraser(INK_UI);
          INK_UI.pdfEraserContact = inkPDFContact(views.active, m.g, m.pts[0], m.pts[1], INK_UI.nativeEraseCapability);
        }
        var contact = INK_UI.pdfEraserContact;
        if (!contact) break;
        pdfPage = inkPDFGesturePage(views.active, contact, m.g, m.pts, 2, m.r);
        if (pdfPage.error) {
          INK_UI.pdfEraserContact = null;
          if (INK_UI.nativeEraserGesture) inkCancelNativeEraser(INK_UI);
          inkCall('error', pdfPage.error);
          break;
        }
      }
      inkCollectNativeEraser(INK_UI, views, m, pdfPage);
      inkErase(views, m, pdfPage);
      break;
    case 'eraseEnd': {
      INK_UI.pdfEraserContact = null;
      var endingErase = INK_UI.nativeEraserGesture;
      var generation = INK_STORE && (INK_STORE.historyGeneration || 0);
      inkCommit('擦除');
      // The same sweep can remove older add-on ink. Its own notebook undo
      // group may advance the generation while the final native batch drains.
      if (endingErase && !m.cancelled && endingErase.gestureId === m.g && endingErase.rear === m.rear &&
          INK_STORE && endingErase.historyGeneration === generation)
        endingErase.historyGeneration = INK_STORE.historyGeneration || 0;
      inkEndNativeEraser(INK_UI, views, m);
      inkPushState(views, { nodes: true });
      break;
    }
    case 'lasso':
      inkCall('lassoResult', inkLasso(views, m));
      inkUpdateToolbarContext();
      break;
    case 'move':
      inkMovePreview(views, m.dx, m.dy);
      break;
    case 'moveEnd':
      inkMoveCommit(views, m.dx, m.dy);
      inkPushState(views, { nodes: true, sel: true });
      break;
    case 'xform':
      inkTransformPreview(views, m);
      break;
    case 'xformEnd':
      inkTransformCommit(views, m);
      inkPushState(views, { nodes: true, sel: true });
      break;
    case 'recolor': {
      var target = m.surface ? INK_EDIT_PAGE : INK_UI;
      if (!target || (m.surface && (INK_UI !== INK_TOOLBAR || m.surface !== target.surface))) break;
      inkWithPage(target, function () {
        var ctx = views[target.surface];
        if (!ctx || ctx.host !== target.host || ctx.md5 !== target.md5 || !INK_SEL) return;
        inkRecolorSelection(String(m.color));
        inkPushState(Object.assign({}, views, { active: ctx }), { sel: true });
      });
      break;
    }
    case 'duplicate':
      inkDuplicateSelection(views);
      inkPushState(views, { nodes: true, sel: true });
      break;
    case 'copy':
    case 'cut': {
      var count = inkCopySelection(views), from = INK_UI;
      inkEachPage(function (p) { if (p.ready) inkCall(p === from ? 'clip' : 'hasClip', count); });
      if (m.t === 'cut') {
        inkDeleteSelection('剪切');
        inkPushState(views, { nodes: true, sel: true });
      }
      break;
    }
    case 'paste':
      inkPaste(views, m);
      inkPushState(views, { nodes: true, sel: true });
      break;
    case 'deleteSel':
      inkDeleteSelection();
      inkPushState(views, { nodes: true, sel: true });
      break;
    case 'deselect':
      INK_SEL = null;
      inkUpdateToolbarContext();
      break;
    case 'editBegin':
      inkEditBegin(m.id);
      break;
    case 'editEnd':
      inkEditEnd(views, m);
      inkPushState(views, { nodes: true, sel: true });
      break;
    case 'undo':
    case 'redo': {
      var historyPage = m.surface ? INK_EDIT_PAGE : INK_UI;
      if (!historyPage || (m.surface && (INK_UI !== INK_TOOLBAR || historyPage.surface !== m.surface))) break;
      var changed = inkWithPage(historyPage, function () { return inkUndoRedo(historyPage.addon, m.t === 'redo'); });
      if (changed === false) { inkUpdateToolbarContext(); break; }
      if (!INK_UI) break;
      views = inkFindViews(INK_UI.addon) || views;
      inkRefreshPages(views);
      break;
    }
    case 'tabletDiagnostics':
      var source = INK_UI;
      inkEachPage(function (p) {
        p.tabletDiagnostics = m.enabled === true;
        if (p !== source && p.ready) inkCall('tabletDiagnostics', p.tabletDiagnostics);
      });
      break;
    case 'prefs': {
      var stored = inkLoadPrefs() || {};
      // A newly installed or older fork may have no tool slots yet. The
      // drawing page supplies its normalized starting values for that case.
      var base = stored.slots ? stored : (m.seed || stored);
      var next = Object.assign({}, base, m.prefs);
      inkSavePrefs(next);
      if ((stored.takeover !== false) !== (next.takeover !== false)) inkHookMNPens(INK_UI.addon, views);
      inkEachPage(function (p) {
        if (p.ready) inkCall('prefs', m.prefs);
      });
      break;
    }
    case 'drained':
      INK_UI.drained = true;
      if (INK_CLOSING) inkRequestClose(INK_CLOSING.source, INK_CLOSING.nativePen);
      break;
    case 'close':
      inkRequestClose(INK_UI, false, true);
      break;
    case 'log':
      inkLog('page: ' + m.text);
      break;
  }
}

// Pan / pinch forwarded from the page. m: { dx, dy, s, cx, cy } in screen units.
function inkApplyView(views, m) {
  var ctx = views.active;
  var dx = Number.isFinite(m.dx) ? m.dx : 0, dy = Number.isFinite(m.dy) ? m.dy : 0;
  if (ctx.paged) {
    var owner = inkToCanvas(inkSurfView(ctx), Number.isFinite(m.hx) ? m.hx : m.cx, Number.isFinite(m.hy) ? m.hy : m.cy);
    var places = inkDocPlaces(ctx), key = inkPickPage(places, owner[0], owner[1]);
    var entry = key && places[key].entry, inner = entry && entry.scroll;
    if (m.s !== 1 && !inner) return; // A gutter belongs to neither page.
    // A fitted page leaves horizontal swipes to the outer pager. A zoomed
    // page consumes pan while its content can move along the gesture axis.
    var horizontal = Math.abs(dx) >= Math.abs(dy);
    var content = inner && inner.contentSize, bounds = inner && inner.bounds;
    if (inner && (m.s !== 1 || content && bounds && (horizontal ?
        content.width > bounds.width + 1 : content.height > bounds.height + 1))) {
      ctx = {kind: 'doc', host: ctx.host, scroll: inner, canvas: entry.image};
    }
  }
  var sv = ctx.scroll, off = sv.contentOffset;
  if (Number.isFinite(m.s) && m.s > 0 && m.s !== 1 && Number.isFinite(m.cx) && Number.isFinite(m.cy) &&
      sv.zoomScale > 0 && sv.minimumZoomScale > 0 && sv.maximumZoomScale > sv.minimumZoomScale) {
    var nz = Math.max(sv.minimumZoomScale, Math.min(sv.maximumZoomScale, sv.zoomScale * m.s));
    if (nz !== sv.zoomScale) {
      var anchor = inkToCanvas(inkSurfView(ctx), m.cx, m.cy);
      sv.setZoomScaleAnimated(nz, false);
      var projected = inkToScreen(inkSurfView(ctx), anchor[0], anchor[1]);
      off = sv.contentOffset;
      dx -= projected[0] - m.cx;
      dy -= projected[1] - m.cy;
    }
  }
  if (!dx && !dy) return;
  // Movement is reported in WebKit points; contentOffset is in scroll-view
  // points. Translation between these spaces does not affect a displacement.
  var input = inkInputView(INK_UI) || ctx.host;
  if (input && input.convertRectToView) {
    var unit = input.convertRectToView({ x: 0, y: 0, width: 1, height: 1 }, sv);
    if (unit && unit.width > 0 && unit.height > 0) {
      dx *= unit.width;
      dy *= unit.height;
    }
  }
  var x = off.x - dx, y = off.y - dy;
  if (ctx.kind === 'doc') {
    var size = sv.contentSize || ctx.canvas.frame, b = sv.bounds;
    var inset = sv.adjustedContentInset || sv.contentInset || {};
    var left = inset.left || 0, top = inset.top || 0;
    if (dx) x = Math.max(-left, Math.min(size.width - b.width + (inset.right || 0), x));
    if (dy) y = Math.max(-top, Math.min(size.height - b.height + (inset.bottom || 0), y));
  }
  sv.setContentOffsetAnimated({ x: x, y: y }, false);
}
