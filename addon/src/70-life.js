// ---------------------------------------------------------------------------
// Lifecycle and integration with MarginNote's own tools.
//
// - A timer keeps the ink attached to whatever mind map / PDF is on screen
//   (0.25 s while a PDF is visible: its page views are recycled on scroll),
//   lets ink follow moved cards, and notices notebook changes made behind our
//   back (MarginNote undo / redo, iCloud sync).
// - MarginNote's pen buttons (mind map toolbar squiggle, PDF tool picker pen)
//   get an extra target: tapping them opens MN Ink instead (switchable).
// - The paired Mac overlay keeps MarginNote's native handwriting canvas open.
//   Classic overlays switch the host pen back to selection while drawing.
// ---------------------------------------------------------------------------

var INK_TIMER = null;
var INK_TICKS = 0;
var INK_MN = { map: null, doc: null }; // found MarginNote tool buttons
// With the takeover on, MarginNote's own action on its pen buttons (it enters
// MarginNote's handwriting mode: zoom jump, its paper background, its tool
// picker) is taken off, so the button only toggles MN Ink. Kept here to put
// back when the takeover is switched off or the user asks for MN's own pen.
// (Survives a hot reload.)
var INK_MN_ORIG = (typeof INK_MN_ORIG !== 'undefined' && INK_MN_ORIG) || { map: null, doc: null };
var INK_MN_NATIVE = (typeof INK_MN_NATIVE !== 'undefined' && INK_MN_NATIVE) || null; // { at } while MN's own pen is in use
var INK_MAP_WRITE = null; // Activation state for the current window, notebook and visible map host.

function inkStartTimer(addon) {
  inkStopTimer();
  INK_TIMER = NSTimer.scheduledTimerWithTimeInterval(0.25, true, function () {
    INK_TICKS++;
    inkSafe(function () { inkTick(addon); });
  });
}

function inkStopTimer() {
  if (INK_TIMER) INK_TIMER.invalidate();
  INK_TIMER = null;
}

function inkTick(addon) {
  if (INK_TOOLBAR && INK_TOOLBAR.addon !== addon) return;
  var docShown = !!INK_SURF.doc;
  // Mind maps only need a slow pulse; PDFs recycle page views on scroll.
  if (!docShown && INK_TICKS % 4 !== 0) return;
  var views = inkSync(addon);
  if (!views) { if (INK_UI && !inkHoldNativeMapPage(INK_PANES.map, null) && !inkHoldNativeMapPage(INK_PANES.doc, null)) inkCloseOverlay(); return; }
  if (INK_UI && INK_UI.addon === addon) {
    if (INK_UI.topicId !== views.topicId) inkCloseOverlay();
    else inkReconcilePages(addon, views);
  }
  if (INK_TICKS % 8 === 0 && inkReloadIfChanged()) {
    inkRerenderAll(addon);
    if (INK_UI) {
      inkRefreshPages(inkFindViews(addon) || views);
    }
  }
  if (INK_TICKS % 8 === 0) inkHookMNPens(addon, views);
  if (INK_TICKS % 4 === 0) inkCheckMNNative(addon, views);
  if (views.map && INK_PANES.map && INK_TICKS % 4 === 0) inkWithPage(INK_PANES.map, function () {
    inkPushCards(Object.assign({}, views, { active: views.map }), false);
  });
  if (INK_UI) inkGuardMNPen(addon, true, views);
  if (INK_UI && INK_TICKS % 2 === 0) inkEachPage(function (ui) {
    if (ui.addon !== addon) return;
    inkCheckNativeHealth(ui, views);
    if (ui.surface === 'doc' && ui.checkRecovery && !ui.healthBlock && ui.healthSince == null)
      inkRecoverPDFPage(ui, views);
  });
}

// ---- MarginNote's own tools ---------------------------------------------------

function inkButtons(v) {
  return (v.subviews || []).filter(function (b) { return inkClassName(b) === 'UIButton' && !b.hidden; });
}

// Mind map: the right-hand column of 44-pt buttons; pen = the bottom one,
// selection ("hand") = the first button below the separator line.
function inkFindMapTools(root) {
  var found = null;
  (function walk(v, depth) {
    if (found || depth > 8) return;
    var bs = inkButtons(v);
    if (bs.length >= 5 && bs.every(function (b) { return Math.abs(b.frame.width - 44) < 1 && Math.abs(b.frame.x - bs[0].frame.x) < 1; })) {
      bs.sort(function (a, b) { return a.frame.y - b.frame.y; });
      var sep = (v.subviews || []).filter(function (x) { return inkClassName(x) !== 'UIButton' && x.frame.height <= 2 && x.frame.width > 10; })[0];
      var hand = sep ? bs.filter(function (b) { return b.frame.y > sep.frame.y; })[0] : bs[2];
      found = { pen: bs[bs.length - 1], hand: hand || bs[2] };
      return;
    }
    var subs = v.subviews || [];
    if (subs.length > 60) return;
    for (var i = 0; i < subs.length; i++) if (!subs[i].hidden) walk(subs[i], depth + 1);
  })(root, 0);
  return found;
}

// PDF: ExcerptToolPicker; selection = first button, pen = first after the separator.
function inkFindDocTools(root) {
  var picker = null;
  (function walk(v, depth) {
    if (picker || depth > 7) return;
    if (inkClassName(v) === 'ExcerptToolPicker') { picker = v; return; }
    var subs = v.subviews || [];
    if (subs.length > 60) return;
    for (var i = 0; i < subs.length; i++) if (!subs[i].hidden) walk(subs[i], depth + 1);
  })(root, 0);
  if (!picker || !picker.subviews || !picker.subviews.length) return null;
  var strip = picker.subviews[0];
  var bs = inkButtons(strip).sort(function (a, b) { return a.frame.x - b.frame.x; });
  var sep = (strip.subviews || []).filter(function (x) { return inkClassName(x) === 'UIView' && x.frame.width <= 2 && x.frame.height > 8; })[0];
  if (!bs.length || !sep) return null;
  var pen = bs.filter(function (b) { return b.frame.x > sep.frame.x; })[0];
  return pen ? { pen: pen, hand: bs[0] } : null;
}

function inkTakeoverOn() {
  var p = inkLoadPrefs();
  return !p || p.takeover !== false;
}

// MN5's immersive excerpt toolbar has a shared handwriting entry. Only a
// concrete UIControl can be hooked. The scenario picker and the native pen,
// lasso, and eraser inside handwriting mode must keep their own actions.
function inkFindSharedPen(root) {
  function walk(v, depth) {
    if (v.hidden || v.alpha === 0 || depth > 18) return null;
    if (v.allTargets && v.actionsForTargetForControlEvent && v.addTargetActionForControlEvents &&
        v.removeTargetActionForControlEvents && v.sendActionsForControlEvents &&
        String(inkMember(v, 'accessibilityIdentifier')) === 'pencil.tip') return v;
    if (/^(MindMapCanvas|WKWebView|PDFPageScrollView|PKCanvasView|MNHandwritingCanvasView)$/.test(inkClassName(v))) return null;
    var children = v.subviews || [];
    for (var i = 0; i < children.length; i++) {
      var hit = walk(children[i], depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  return walk(root, 0);
}

function inkHookMNPens(addon, views) {
  var root = views.sc.view;
  var shared = parseInt(inkApp().appVersion, 10) >= 5 && inkFindSharedPen(root);
  var tools = { map: null, doc: null };
  if (shared) tools[views.map ? 'map' : 'doc'] = { pen: shared, hand: null, shared: true };
  else {
    if (views.map) tools.map = inkFindMapTools(root);
    if (views.doc) tools.doc = inkFindDocTools(root);
  }
  var take = inkTakeoverOn() && !INK_MN_NATIVE;
  // Restore displaced buttons before hooking replacements. A recycled control
  // may return on a different pane or after a toolbar temporarily disappears.
  ['map', 'doc'].forEach(function (k) {
    var old = INK_MN_ORIG[k];
    if (old && (!take || !tools[k] || old.pen !== tools[k].pen || old.addon !== addon)) inkRestoreMNActions(k);
    INK_MN[k] = tools[k];
  });
  INK_MN.canTake = false;
  ['map', 'doc'].forEach(function (k) {
    var t = tools[k];
    if (!t) return;
    try {
      if (take) inkHookMNButton(k, t.pen, addon);
      if (take ? INK_MN_ORIG[k] : inkNativePenActions(t.pen).length) INK_MN.canTake = true;
    } catch (e) {
      inkRestoreMNActions(k);
      inkLog('hook failed: ' + e);
    }
  });
}

function inkCanTakeOverMNPen() {
  return !!INK_MN.canTake;
}

function inkNativePenActions(pen) {
  var pairs = [];
  var targets = pen.allTargets();
  var list = targets && targets.allObjects ? targets.allObjects() : [];
  list.forEach(function (x) {
    if (/^MNInk/.test(inkClassName(x))) return;
    var acts = pen.actionsForTargetForControlEvent(x, 1 << 6) || [];
    acts.forEach(function (a) { pairs.push({ target: x, action: String(a) }); });
  });
  return pairs;
}

function inkHookMNButton(k, pen, addon) {
  var o = INK_MN_ORIG[k], pairs = inkNativePenActions(pen);
  // SwiftUI actions and primary actions not exposed by MarginNote's bridge
  // cannot be replaced. Leave those controls entirely under MarginNote.
  if (!o && !pairs.length) return;
  if (!o) o = INK_MN_ORIG[k] = { pen: pen, pairs: [], addon: addon, selected: pen.selected,
    selector: k === 'map' ? 'onMNMapPen:' : 'onMNDocPen:' };
  pairs.forEach(function (p) {
    if (!o.pairs.some(function (q) { return p.target === q.target && p.action === q.action; })) o.pairs.push(p);
    pen.removeTargetActionForControlEvents(p.target, p.action, 1 << 6);
  });
  if (!o.installed) {
    pen.addTargetActionForControlEvents(addon, o.selector, 1 << 6);
    o.installed = true;
  }
  pen.selected = !!INK_PANES[k];
}

function inkRestoreMNActions(k) {
  var o = INK_MN_ORIG[k];
  if (!o) return;
  INK_MN_ORIG[k] = null;
  if (o.addon) o.pen.removeTargetActionForControlEvents(o.addon, o.selector, 1 << 6);
  o.pairs.forEach(function (p) {
    try {
      o.pen.addTargetActionForControlEvents(p.target, p.action, 1 << 6);
    } catch (e) {}
  });
  if (o.selected != null) o.pen.selected = o.selected;
}

function inkPairedMacScene() {
  return typeof INK_PAIRED_TABLET_BUILD !== 'undefined' && INK_PAIRED_TABLET_BUILD &&
    inkApp().osType === 2 && parseInt(inkApp().appVersion, 10) >= 5;
}

function inkKeepsNativeScene(views) {
  return !!(views && (inkMapHandwriting(views.map) || views.doc && (views.doc.handwriting || views.doc.pagedHandwriting)));
}

// The built-in handwriting scenario is "write". Custom templates may omit
// it. immersiveMode is a boolean, so only the mounted canvas confirms readiness.
function inkRequestMNWrite(sc) {
  if (parseInt(inkApp().appVersion, 10) < 5 || !sc || typeof sc.setImmersiveMode !== 'function') return false;
  try {
    return !!sc.setImmersiveMode('write');
  } catch (e) {
    inkLog('native handwriting scenario: ' + e);
    return false;
  }
}

function inkEnsureNativeSurface(ui, views, needsCanvas, key) {
  if (ui.surface !== 'doc') return inkEnsureNativeMap(ui, views, needsCanvas);
  var doc = views && views.doc;
  if (!ui.nativeStrokeCapability || !ui.macHost || INK_PANES.doc !== ui || INK_MN_NATIVE ||
      !doc || views.topicId !== ui.topicId || doc.host !== ui.host || doc.md5 !== ui.md5) return false;
  var canvas = key && doc.paged ? inkDocHandwritingForKey(doc, key) : doc.handwriting;
  if (!key && doc.pagedHandwriting) return true;
  if (canvas) {
    ui.docWriteRequested = 0;
    return typeof canvas.performSelector === 'function' && typeof canvas.performSelectorWithObject === 'function';
  }
  if (!needsCanvas && (INK_CLOSING || inkKeepsNativeScene(views))) return false;
  if (inkWithinCanvasWait(ui) && (!ui.docWriteRequested || needsCanvas && Date.now() - ui.docWriteRequested > 5000)) {
    ui.docWriteRequested = Date.now();
    inkRequestMNWrite(views.sc);
  }
  return false;
}

// Retrying a scene switch updates docWriteRequested / INK_MAP_WRITE.started.
// Neither refreshes the readiness deadline shared by the waiting strokes.
function inkWithinCanvasWait(ui) {
  var now = Date.now();
  return (!INK_CLOSING || now < INK_CLOSING.nativeDeadline) &&
    (!ui.nativeCanvasDeadline || now < ui.nativeCanvasDeadline);
}

function inkAwaitingNativeSurface(ui, views) {
  if (ui.surface !== 'doc') return inkAwaitingMapCanvas(ui, views);
  if (INK_PANES.doc !== ui || !ui.docWriteRequested || !ui.nativeStrokeCapability || INK_MN_NATIVE ||
      !inkWithinCanvasWait(ui)) return false;
  var sc = views ? views.sc : inkStudy(ui.addon);
  var dc = sc && sc.readerController && sc.readerController.currentDocumentController;
  return !!(dc && sc.notebookController && String(sc.notebookController.notebookId) === ui.topicId &&
    dc.view === ui.host && String(dc.docMd5) === ui.md5);
}

function inkEnsureNativeMap(ui, views, needsCanvas) {
  if (!ui || ui.surface !== 'map' || !ui.macHost || ui.nativeStrokeCapability !== true ||
      INK_PANES.map !== ui || INK_MN_NATIVE || !views || views.topicId !== ui.topicId ||
      !views.map || views.map.host !== ui.host || !views.map.scroll) return false;

  if (!INK_MAP_WRITE || INK_MAP_WRITE.addon !== ui.addon || INK_MAP_WRITE.topicId !== ui.topicId || INK_MAP_WRITE.host !== ui.host) {
    INK_MAP_WRITE = { addon: ui.addon, topicId: ui.topicId, host: ui.host, requested: false, active: false, attempts: 0 };
  }
  var state = INK_MAP_WRITE, canvas = inkMapHandwriting(views.map);
  if (canvas) {
    state.active = typeof canvas.performSelector === 'function' && typeof canvas.performSelectorWithObject === 'function';
    state.requested = false;
    state.attempts = 0;
    return state.active;
  }
  if (!needsCanvas && (INK_CLOSING || inkKeepsNativeScene(views))) return false;
  if (!inkWithinCanvasWait(ui) || typeof views.sc.setImmersiveMode !== 'function' || parseInt(inkApp().appVersion, 10) < 5) return false;
  var now = Date.now();
  if (state.requested && (!needsCanvas || now - state.started < Math.min(30000, state.attempts * 5000))) return false;
  state.requested = true;
  state.started = now;
  state.attempts++;
  // Layout callbacks can reenter us while the host is replacing its views.
  state.active = true;
  var accepted = inkRequestMNWrite(views.sc);
  if (state.requested) state.active = accepted;
  return false;
}

// A pending stroke can safely wait only for the visible host it was captured
// on. A temporarily empty view tree is common while switching scenarios.
function inkAwaitingMapCanvas(ui, views) {
  if (INK_PANES.map !== ui || !ui.nativeStrokeCapability || INK_MN_NATIVE || !inkWithinCanvasWait(ui)) return false;
  var sc = views ? views.sc : inkStudy(ui.addon);
  if (!sc || typeof sc.setImmersiveMode !== 'function' || parseInt(inkApp().appVersion, 10) < 5) return false;
  if (views && views.map) return views.topicId === ui.topicId && views.map.host === ui.host;
  var nc = sc.notebookController;
  return !!(nc && String(nc.notebookId) === ui.topicId && nc.mindmapView === ui.host && inkVisible(ui.host));
}

function inkHoldNativeMapPage(ui, views) {
  if (!ui || !ui.nativeOrder || !ui.nativeOrder.length) return false;
  var job = ui.nativeStrokes[ui.nativeOrder[0]];
  return !!(job && (job.mapDrawing || job.pageDrawing) && inkAwaitingNativeSurface(ui, views));
}

// "Use MarginNote's own pen" (to edit handwriting written with it): close MN
// Ink, give the button back its own action and press it. The takeover comes
// back once MarginNote's handwriting mode is left.
function inkUseMNPen(addon) {
  var kind = INK_UI ? INK_UI.surface : 'map';
  inkCloseOverlay();
  var views = inkSync(addon);
  if (!views) return;
  INK_MN_NATIVE = { at: Date.now(), kind: kind };
  inkHookMNPens(addon, views);
  if (inkRequestMNWrite(views.sc)) return;
  var t = inkNativeModeTools(kind);
  if (t && t.pen.window && inkNativePenActions(t.pen).length) {
    if (!t.pen.selected) t.pen.sendActionsForControlEvents(1 << 6);
  } else {
    inkHud(addon, '请在 MarginNote 工具栏点「手写」 · Choose Handwriting in the MarginNote toolbar', 4);
  }
}

function inkNativeModeTools(kind) {
  var t = INK_MN[kind], shared = INK_MN.map || INK_MN.doc;
  return t || (shared && shared.shared ? shared : null);
}

function inkCheckMNNative(addon, views) {
  if (!INK_MN_NATIVE) return;
  var t = inkNativeModeTools(INK_MN_NATIVE.kind);
  if (!t || !t.pen.window) { INK_MN_NATIVE.away = true; return; }
  if (t.pen.selected) { INK_MN_NATIVE.wasSelected = true; return; }
  // On MN5 the excerpt entry disappears throughout handwriting mode; on
  // classic toolbars the button stays mounted and toggles its selected state.
  if (Date.now() - INK_MN_NATIVE.at < 2500 || (!INK_MN_NATIVE.wasSelected && !(t.shared && INK_MN_NATIVE.away))) return;
  INK_MN_NATIVE = null;
  inkHookMNPens(addon, views);
}

// Back to MarginNote's selection tool if its pen is on.
function inkGuardMNPen(addon, observing, views) {
  if (INK_MN_NATIVE) return false;
  var switched = false;
  var map = INK_PANES.map;
  var page = INK_PANES.doc;
  // Opening an overlay precedes the bridge handshake. In a paired Mac build
  // the host's pen keeps its drawing mounted for both panes, including when
  // only the map is present. Sending Hand here removes our native target.
  var paired = inkPairedMacScene() || [map, page].some(function (ui) {
    return ui && ui.addon === addon && ui.macHost && (ui.nativeBridgeBuild || ui.nativeStrokeCapability);
  });
  if (paired && (!observing || inkKeepsNativeScene(views) ||
      !(map && map.nativeStrokeCapability || page && page.nativeStrokeCapability))) return false;
  var nativeMap = map && map.nativeStrokeCapability === true && INK_MAP_WRITE && INK_MAP_WRITE.active &&
    INK_MAP_WRITE.addon === addon && INK_MAP_WRITE.topicId === map.topicId;
  if (nativeMap && views) {
    nativeMap = !!inkMapHandwriting(views.map) || inkHoldNativeMapPage(map, views) ||
      Date.now() - (INK_MAP_WRITE.started || 0) < 2500;
  }
  var nativeDoc = page && page.nativeStrokeCapability && ((views && views.doc && (views.doc.handwriting || views.doc.pagedHandwriting)) ||
    (page.docWriteRequested && Date.now() - page.docWriteRequested < 2500));
  ['map', 'doc'].forEach(function (k) {
    var t = INK_MN[k];
    // The paired bridge uses MarginNote's existing handwriting layer. MN5
    // shares its writing scenario across panes; either pen can look selected.
    if (nativeMap && (k === 'map' || parseInt(inkApp().appVersion, 10) >= 5) || nativeDoc) return;
    // A button whose own action we took off cannot have entered MarginNote's
    // mode (its "selected" look is ours); pressing the already selected hand
    // would only open the hand's settings.
    if (INK_MN_ORIG[k] && INK_MN_ORIG[k].pen === (t && t.pen)) return;
    if (!t || !t.pen.window || !t.pen.selected) return;
    if (observing) {
      // A user explicitly selected native ink while our surface was open.
      // Drain pending strokes and give the canvas back to that tool.
      if (INK_UI && !INK_CLOSING) inkRequestClose(INK_UI, false);
    } else if (t.hand && t.hand.window && !t.hand.selected) {
      t.hand.sendActionsForControlEvents(1 << 6);
      switched = true;
    }
  });
  return switched;
}

// MarginNote's pen button was tapped: it toggles MN Ink on that surface.
function inkOnMNPen(addon, kind) {
  if (!inkTakeoverOn() || INK_MN_NATIVE) return;
  NSTimer.scheduledTimerWithTimeInterval(0.05, false, function () {
    inkSafe(function () {
      if (!inkTakeoverOn() || INK_MN_NATIVE || !INK_MN_ORIG[kind] || INK_MN_ORIG[kind].addon !== addon) return;
      inkGuardMNPen(addon);
      if (INK_UI) inkRequestClose(INK_UI, false);
      else inkOpenOverlay(addon, kind);
      inkMarkMNPens();
    });
  });
}

// MarginNote's pen buttons light up while MN Ink is open on their surface.
function inkMarkMNPens() {
  if (!inkTakeoverOn() || INK_MN_NATIVE) return;
  ['map', 'doc'].forEach(function (k) {
    var t = INK_MN[k];
    if (t && t.pen.window && INK_MN_ORIG[k]) t.pen.selected = !!INK_PANES[k];
  });
}

// MarginNote undo / redo (menu, ⌘Z, toolbar): reload if the ink changed.
function inkOnUndoChange(addon) {
  NSTimer.scheduledTimerWithTimeInterval(0.05, false, function () {
    inkSafe(function () {
      if (!inkReloadIfChanged()) return;
      INK_SEL = null;
      var views = inkRerenderAll(addon);
      if (INK_UI && views) {
        views = inkFindViews(addon) || views;
        inkRefreshPages(views);
      }
    });
  });
}

// ---- notebook lifecycle ---------------------------------------------------------

function inkNotebookWillOpen(addon, topicid) {
  NSTimer.scheduledTimerWithTimeInterval(0.6, false, function () {
    inkSafe(function () {
      var views = inkSync(addon);
      if (views) inkHookMNPens(addon, views);
    });
  });
  inkStartTimer(addon);
}

function inkNotebookWillClose(addon, topicid) {
  if (INK_MAP_WRITE && INK_MAP_WRITE.addon === addon && INK_MAP_WRITE.topicId === String(topicid)) INK_MAP_WRITE = null;
  inkCloseOverlay();
  inkStopTimer();
  inkRestoreMNActions('map');
  inkRestoreMNActions('doc');
  INK_MN = { map: null, doc: null };
  INK_MN_NATIVE = null;
  inkCommit();
  inkTeardown();
  INK_STORE = null;
  inkResetHistory();
}

function inkLayout(addon, controller) {
  inkLayoutOverlay(addon);
}

function inkHandleBroadcast(addon, message) {}

// Hot reload (scripts/dev.mjs push): drop views built by the old code…
function inkBeforeReload() {
  inkCloseOverlay();
  inkRestoreMNActions('map');
  inkRestoreMNActions('doc');
  inkStopTimer();
  try {
    inkCommit();
  } catch (e) {}
  inkTeardown();
}

// …and rebuild them with the new code.
function inkAfterReload() {
  var addon = INK_ADDONS[0];
  if (!addon) return 'no add-on instance';
  INK_STORE = null;
  inkStartTimer(addon);
  var v = inkSync(addon);
  return v ? 'reloaded, ' + INK_STORE.strokes.length + ' strokes (' + (INK_STORE.file ? 'file' : 'notebook') + ')' : 'reloaded (nothing open)';
}
