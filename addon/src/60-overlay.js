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

var INK_UI = null; // { web, delegate, addon, lastSeq, surface: 'map' | 'doc' }

function inkIsDrawing(addon) {
  return !!INK_UI;
}

function inkToggle(addon) {
  if (INK_UI) inkCloseOverlay();
  else inkOpenOverlay(addon);
}

function inkPickSurface(views, wanted) {
  if (wanted && views[wanted]) return wanted;
  var prefs = inkLoadPrefs() || {};
  if (views.map && views.doc) return prefs.surface === 'doc' ? 'doc' : 'map';
  return views.map ? 'map' : 'doc';
}

function inkOpenOverlay(addon, wanted) {
  var tabletDiagnostics = !!(INK_UI && INK_UI.addon === addon && INK_UI.tabletDiagnostics);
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
  var ctx = views[surface];
  var web = new UIWebView(ctx.host.frame);
  web.scalesPageToFit = false;
  web.autoresizingMask = (1 << 1) | (1 << 4);
  inkMakeTransparent(web);
  var delegate = MNInkWebBridge.new();
  web.delegate = delegate;
  ctx.host.superview.insertSubviewAboveSubview(web, ctx.host);
  var macHost = Application.sharedInstance().osType === 2;
  INK_UI = { web: web, delegate: delegate, addon: addon, pageId: inkNewId(), lastSeq: 0, surface: surface, macHost: macHost,
    tabletDiagnostics: tabletDiagnostics, macCapsule: macHost && parseInt(inkApp().appVersion, 10) >= 5 };
  var html = INK_PAGE_HTML.replace('/*@@TABLET_HOST@@*/ true', String(macHost))
    .replace('/*@@INK_PAGE_ID@@*/ null', JSON.stringify(INK_UI.pageId));
  web.loadHTMLStringBaseURL(html, null);
  inkGuardMNPen(addon);
  inkRefreshButton(addon);
  inkMarkMNPens();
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

function inkCloseOverlay() {
  var ui = INK_UI;
  if (!ui) return;
  INK_UI = null;
  INK_SEL = null;
  if (INK_HIDDEN) {
    var layer = inkLayerOf(INK_HIDDEN);
    if (layer) layer.hidden = false;
  }
  INK_HIDDEN = null;
  try {
    ui.web.stopLoading();
    ui.web.delegate = null;
    ui.web.removeFromSuperview();
  } catch (e) {}
  inkCommit();
  inkRefreshButton(ui.addon);
  inkMarkMNPens();
}

function inkRefreshButton(addon) {
  try {
    inkStudy(addon).refreshAddonCommands();
  } catch (e) {}
}

function inkLayoutOverlay(addon) {
  if (!INK_UI) return;
  var views = inkFindViews(addon);
  if (!views || !views.active) {
    inkCloseOverlay();
    return;
  }
  INK_UI.web.frame = views.active.host.frame;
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
  var ui = INK_UI;
  if (!ui) return;
  var q = url.indexOf('?');
  if (q < 0) return;
  var data = JSON.parse(decodeURIComponent(url.slice(q + 1)));
  // A delayed navigation from the preceding overlay has its own sequence
  // counter and screen coordinates. Only its originating page can use it.
  if (data.page !== ui.pageId) return;
  if (data.seq > ui.lastSeq) {
    var onlyView = data.msgs.every(function (m) { return m.t === 'view' || m.t === 'move' || m.t === 'xform'; });
    var views = onlyView ? inkFindViews(INK_UI.addon) : inkSync(INK_UI.addon);
    if (!views || !views.active) {
      inkCloseOverlay();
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
  if (INK_UI === ui) inkJs('window.ink && ink.ack(' + data.seq + ')');
}

function inkPushState(views, opts) {
  inkCall('state', inkHistoryState());
  if (opts && opts.nodes) {
    inkCall('nodes', inkSnapNodes(views));
    inkPushCards(views, true);
  }
  if (opts && opts.sel) inkCall('selection', INK_SEL ? inkSelectionInfo(views) : null);
}

// Card frames for the page (double-tap detection); only sent when they change.
var INK_CARDS_SIG = null;
function inkPushCards(views, force) {
  var rects = inkCardRects(views);
  var sig = rects.join(',');
  if (!force && sig === INK_CARDS_SIG) return;
  INK_CARDS_SIG = sig;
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
      INK_CARDS_SIG = cards.join(',');
      var viewport = inkNativeViewport(INK_UI);
      INK_UI.ready = true;
      INK_UI.viewportSignature = JSON.stringify(viewport);
      inkCall('init', {
        prefs: inkLoadPrefs(), view: inkViewInfo(views), state: inkHistoryState(), nodes: inkSnapNodes(views),
        surface: INK_UI.surface, surfaces: { map: !!views.map, doc: !!views.doc }, clip: !!(INK_CLIP && INK_CLIP.length),
        storage: INK_STORE && INK_STORE.file ? 'file' : 'notebook', version: INK_VERSION, layers: inkLayersInfo(),
        cards: cards, macHost: INK_UI.macHost, nativeViewport: viewport, tabletDiagnostics: INK_UI.tabletDiagnostics,
        toolbarInsets: INK_UI.macCapsule ? inkToolbarInsets(INK_UI.web) : null
      });
      break;
    }
    case 'nativeHit':
      inkCall('nativeHit', inkNativeHit(INK_UI, m));
      break;
    case 'pick':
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
      inkCall('layers', inkLayersInfo());
      inkPushState(views, { nodes: true, sel: true });
      break;
    }
    case 'tapCard':
      if (inkTapCard(views, m)) inkCall('toast', '聚焦到这张卡片');
      else inkCall('toast', '这里没有卡片');
      break;
    case 'dblTap':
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
    case 'surface':
      inkOpenOverlay(INK_UI.addon, m.kind);
      break;
    case 'stroke': {
      var s = inkCommitStroke(views, m);
      inkCall('committed', { lid: m.lid, ok: !!s, state: inkHistoryState() });
      if (s && s.shape) inkCall('nodes', inkSnapNodes(views));
      if (!s) inkCall('error', '这里不在任何页面上');
      break;
    }
    case 'mnPen':
      inkUseMNPen(INK_UI.addon);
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
    case 'recolor':
      inkRecolorSelection(String(m.color));
      inkPushState(views, { sel: true });
      break;
    case 'duplicate':
      inkDuplicateSelection(views);
      inkPushState(views, { nodes: true, sel: true });
      break;
    case 'copy':
      inkCall('clip', inkCopySelection(views));
      break;
    case 'cut':
      inkCall('clip', inkCopySelection(views));
      inkDeleteSelection('剪切');
      inkPushState(views, { nodes: true, sel: true });
      break;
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
      inkCall('layers', inkLayersInfo());
      inkPushState(views, { nodes: true, sel: true });
      break;
    case 'tabletDiagnostics':
      INK_UI.tabletDiagnostics = m.enabled === true;
      break;
    case 'prefs':
      inkSavePrefs(m.prefs);
      break;
    case 'close':
      inkCloseOverlay();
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
