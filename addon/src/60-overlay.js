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
  var docX = center(views.doc), mapX = center(views.map);
  if (docX === null) return mapX === null ? fallback : present.map;
  if (mapX === null) return present.doc;
  if (Math.abs(docX - mapX) < 1) return fallback;
  return docX > mapX ? present.doc : present.map;
}

function inkUpdateToolbarContext() {
  var bar = INK_TOOLBAR, target = INK_EDIT_PAGE;
  if (!bar || !bar.ready || !target) return;
  var hist = inkHistoryState();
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
  var views = inkSync(addon);
  if (views && INK_MN_NATIVE) {
    // Back from MarginNote's own pen: leave its mode, take the buttons over again.
    INK_MN_NATIVE = null;
    ['map', 'doc'].forEach(function (k) {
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
}

function inkMountPage(addon, views, surface) {
  var ctx = views[surface];
  var web = new UIWebView(ctx.host.frame);
  web.scalesPageToFit = false;
  web.autoresizingMask = (1 << 1) | (1 << 4);
  inkMakeTransparent(web);
  var delegate = MNInkWebBridge.new();
  web.delegate = delegate;
  ctx.host.superview.insertSubviewAboveSubview(web, ctx.host);
  var macHost = Application.sharedInstance().osType === 2;
  var ui = { host: ctx.host, topicId: views.topicId, md5: ctx.md5, web: web, delegate: delegate, addon: addon, pageId: inkNewId(), lastSeq: 0, surface: surface, macHost: macHost,
    tabletDiagnostics: !!(INK_TOOLBAR && INK_TOOLBAR.tabletDiagnostics), macCapsule: macHost && parseInt(inkApp().appVersion, 10) >= 5 };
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
  if (INK_UI === ui) inkUsePage(null);
  if (ui.hiddenStroke) {
    var layer = inkLayerOf(ui.hiddenStroke);
    if (layer) layer.hidden = false;
  }
  if (ui === INK_TOOLBAR) INK_TOOLBAR = null;
  if (ui === INK_EDIT_PAGE) INK_EDIT_PAGE = null;
  delete INK_PANES[ui.surface];
  try {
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
    INK_CLOSING = { source: source, nativePen: useMNPen, nativePage: INK_EDIT_PAGE || source };
    inkEachPage(function (p) {
      p.drained = !p.ready || (p === source && alreadyDrained);
      if (!p.drained) inkCall('drain');
    });
  }
  if (alreadyDrained) source.drained = true;
  if (Object.keys(INK_PANES).some(function (k) { return !INK_PANES[k].drained; })) return;
  var closing = INK_CLOSING;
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
  if (!views || views.topicId !== INK_TOOLBAR.topicId) { inkCloseOverlay(); return; }
  inkReconcilePages(addon, views);
}

function inkReconcilePages(addon, views) {
  var oldTarget = INK_EDIT_PAGE, oldBar = INK_TOOLBAR;
  ['doc', 'map'].forEach(function (kind) {
    var ctx = views[kind], ui = INK_PANES[kind];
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
    inkLayoutPage(views[ui.surface]);
  });
}

function inkLayoutPage(ctx) {
  var frame = ctx.host.frame, current = INK_UI.web.frame;
  if (!current || current.x !== frame.x || current.y !== frame.y ||
      current.width !== frame.width || current.height !== frame.height) INK_UI.web.frame = frame;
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
      return ['view', 'move', 'xform', 'paneContact', 'paneUsed', 'nativeHit', 'prefs', 'tabletDiagnostics'].indexOf(m.t) >= 0;
    });
    var views = onlyView ? inkFindViews(INK_UI.addon) : inkSync(INK_UI.addon);
    if (!views || views.topicId !== ui.topicId || !views.active ||
        views.active.host !== ui.host || views.active.md5 !== ui.md5) {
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
  var v = inkSurfView(views.active);
  if (views.active.kind === 'map') {
    v.minZ = views.active.scroll.minimumZoomScale;
    v.maxZ = views.active.scroll.maximumZoomScale;
  } else {
    v.minZ = v.maxZ = v.z; // PDF zoom stays with MarginNote's own gestures
  }
  return v;
}

function inkHandleMsg(views, m) {
  switch (m.t) {
    case 'ready': {
      var cards = inkCardRects(views);
      INK_UI.cardsSignature = cards.join(',');
      var viewport = inkNativeViewport(INK_UI);
      INK_UI.ready = true;
      INK_UI.viewportSignature = JSON.stringify(viewport);
      inkCall('init', {
        prefs: inkLoadPrefs(), view: inkViewInfo(views), state: inkHistoryState(), nodes: inkSnapNodes(views),
        showToolbar: INK_UI === INK_TOOLBAR, pairedPanes: !!INK_UI.paired, surface: INK_UI.surface, surfaces: { map: !!views.map, doc: !!views.doc }, clip: !!(INK_CLIP && INK_CLIP.length),
        storage: INK_STORE && INK_STORE.file ? 'file' : 'notebook', version: INK_VERSION, layers: inkLayersInfo(),
        cards: cards, macHost: INK_UI.macHost, nativeViewport: viewport, tabletDiagnostics: INK_UI.tabletDiagnostics,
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
    case 'createCard': {
      var cerr = inkCreateCard(views, m);
      if (cerr) inkCall('error', cerr);
      else inkCall('toast', '已转为卡片');
      inkPushState(views, { nodes: true, sel: true });
      break;
    }
    case 'layer': {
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
          inkCall('committed', { lid: d.lid, ok: !!s2, state: inkHistoryState() });
        });
      } else {
        (m.dots || []).forEach(function (d) { inkCall('committed', { lid: d.lid, ok: false, state: inkHistoryState() }); });
      }
      break;
    case 'view':
      inkApplyView(views, m);
      inkCall('setView', inkSurfView(views.active));
      if (views.active.kind === 'doc') inkSync(INK_UI.addon); // newly visible pages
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
    case 'holdDot':
      INK_UI.heldDot = m.stroke;
      break;
    case 'stroke': {
      if (INK_UI.flushedDot === m.lid) break;
      if (INK_UI.heldDot && INK_UI.heldDot.lid === m.lid) INK_UI.heldDot = null;
      var s = inkCommitStroke(views, m);
      inkCall('committed', { lid: m.lid, ok: !!s, state: inkHistoryState() });
      if (s && s.shape) inkCall('nodes', inkSnapNodes(views));
      if (!s) inkCall('error', '这里不在任何页面上');
      if (INK_TOOLBAR !== INK_UI) inkUpdateToolbarContext();
      break;
    }
    case 'mnPen':
      inkRequestClose(INK_UI, true, true);
      return;
    case 'scribble': {
      // A scribble over pen strokes erases them; otherwise it is plain ink.
      var gone = inkScribbleTargets(views, m);
      if (gone.length) {
        inkApply({ add: [], remove: gone });
        inkCommit('涂抹擦除');
        inkCall('committed', { lid: m.stroke.lid, ok: false, erased: gone.length, state: inkHistoryState() });
        inkPushState(views, { nodes: true });
        break;
      }
      var s3 = inkCommitStroke(views, m.stroke);
      inkCall('committed', { lid: m.stroke.lid, ok: !!s3, state: inkHistoryState() });
      if (!s3) inkCall('error', '这里不在任何页面上');
      break;
    }
    case 'erase':
      inkErase(views, m);
      break;
    case 'eraseEnd':
      inkCommit('擦除');
      inkPushState(views, { nodes: true });
      break;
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
    case 'redo':
      inkUndoRedo(INK_UI.addon, m.t === 'redo');
      if (!INK_UI) break;
      views = inkFindViews(INK_UI.addon) || views;
      inkRefreshPages(views);
      break;
    case 'tabletDiagnostics':
      var source = INK_UI;
      inkEachPage(function (p) {
        p.tabletDiagnostics = m.enabled === true;
        if (p !== source && p.ready) inkCall('tabletDiagnostics', p.tabletDiagnostics);
      });
      break;
    case 'prefs':
      inkSavePrefs(m.prefs);
      var origin = INK_UI;
      inkEachPage(function (p) {
        if (origin !== p && p.ready) inkCall('prefs', m.prefs);
      });
      break;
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
  if (ctx.kind === 'doc') {
    // MbUIBookScrollView is a UIScrollView; pan it, clamped to its content.
    var sv = ctx.scroll;
    var off = sv.contentOffset;
    var maxY = Math.max(0, ctx.canvas.frame.height - sv.bounds.height);
    var maxX = Math.max(0, ctx.canvas.frame.width - sv.bounds.width);
    sv.setContentOffsetAnimated({
      x: Math.max(0, Math.min(maxX, off.x - (m.dx || 0))),
      y: Math.max(0, Math.min(maxY, off.y - (m.dy || 0)))
    }, false);
    return;
  }
  var msv = ctx.scroll;
  var moff = msv.contentOffset;
  var z = msv.zoomScale;
  if (m.s && m.s !== 1) {
    var nz = Math.max(msv.minimumZoomScale, Math.min(msv.maximumZoomScale, z * m.s));
    var anchor = inkToCanvas(inkSurfView(ctx), m.cx, m.cy);
    msv.setZoomScaleAnimated(nz, false);
    var projected = inkToScreen(inkSurfView(ctx), anchor[0], anchor[1]);
    moff = { x: msv.contentOffset.x + projected[0] - m.cx, y: msv.contentOffset.y + projected[1] - m.cy };
  }
  msv.setContentOffsetAnimated({ x: moff.x - (m.dx || 0), y: moff.y - (m.dy || 0) }, false);
}
