// Native handwriting is a read / merge / compare-and-set operation. Each
// mounted page serializes its own commits. The helper only receives snapshots
// from the page that owns the paired connection.
var INK_NATIVE_BRIDGE_KNOWN = 'io.github.calvin-xu.mnink.nativeBridgeConfirmed';
var INK_BRIDGE_STARTUP_MS = 8000;
function inkRememberNativeBridge() {
  var defaults = NSUserDefaults.standardUserDefaults();
  if (String(defaults.objectForKey(INK_NATIVE_BRIDGE_KNOWN)) !== '1')
    defaults.setObjectForKey('1', INK_NATIVE_BRIDGE_KNOWN);
}

function inkQueueNativeStroke(views, s, m, pdfPage) {
  var ui = INK_UI;
  var ctx = ui && views[ui.surface];
  if (!ui || !ui.macHost || !ctx ||
      INK_PANES[ui.surface] !== ui || views.topicId !== ui.topicId || ctx.host !== ui.host ||
      s.l && s.l !== 'default') return false;
  var pdf = ui.surface === 'doc', drawing;
  var offlineCanvas = null;
  var job = { stroke: s, queuedAt: Date.now(), preparing: true, retries: 0 };
  if (!ui.nativeStrokeCapability) {
    if (!ui.nativeBridgeBuild) return false;
    var knownBridge = String(NSUserDefaults.standardUserDefaults().objectForKey(INK_NATIVE_BRIDGE_KNOWN)) === '1';
    offlineCanvas = pdf ? inkDocHandwritingForKey(ctx, s.a) : inkMapHandwriting(ctx);
    if (!offlineCanvas || !offlineCanvas.window || typeof offlineCanvas.performSelector !== 'function' ||
        typeof offlineCanvas.performSelectorWithObject !== 'function') offlineCanvas = null;
    // Allow the first pen-up to precede both the handshake and native canvas
    // creation. A known bridge with a verified canvas can also wait offline.
    if (!knownBridge || !offlineCanvas) {
      if (!ui.nativeBridgeDeadline) ui.nativeBridgeDeadline = job.queuedAt + INK_BRIDGE_STARTUP_MS;
      if (job.queuedAt >= ui.nativeBridgeDeadline) return false;
      job.bridgeDeadline = ui.nativeBridgeDeadline;
    }
  }
  try {
    var rawTilt = Array.isArray(m.rawTilt) && m.rawTilt.length === m.pts.length / 3 * 2 &&
      m.rawTilt.every(function (v) { return Number.isFinite(v) && Math.abs(v) <= 90; }) ? m.rawTilt : null;
    if (inkValidStrokeSeed(s.seed)) {
      // Build in the same input units as the live preview. Converting the
      // compact, twice-rounded add-on coordinates back would shift textures.
      var capture = Object.assign({}, m, {b:s.b, color:s.color, tilt:s.tilt, tiltStrength:s.tiltStrength, rawTilt:rawTilt});
      // PencilKit's texture is anchored to local path coordinates. Keep the
      // first sample at zero even when later points go above or left of it.
      drawing = {x:m.pts[0], y:m.pts[1], strokes:[inkEncodeNativeStroke(capture, m.pts[0], m.pts[1])]};
      var view = inkView(views), origin = inkToCanvas(view, drawing.x, drawing.y);
      var paper = pdf ? pdfPage.places[s.a] : {x:0, y:0, s:1};
      drawing.x = (origin[0] - paper.x) / paper.s;
      drawing.y = (origin[1] - paper.y) / paper.s;
      inkScaleNativePoints(drawing.strokes[0].pts, 1 / (view.z * paper.s));
    } else {
      var identity = { z: 1, ox: 0, oy: 0 };
      drawing = inkEncodeDrawing([inkTransferStroke(s, identity, true, pdf ? { x: 0, y: 0, s: 1 } : null)]);
      if (rawTilt) drawing.strokes[0].tilt = rawTilt;
    }
    // Capture absolute map coordinates and the raw pen angles before the map
    // can scroll or a card used as the stroke's anchor can move.
    inkWriteNativeBackup(ui.topicId, s, 'pending', drawing, pdf && pdfPage.writingTarget);
  } catch (e) {
    inkHud(ui.addon, 'Saved in MN Ink only. Unable to prepare native handwriting.', 5);
    return false;
  }
  if (pdf) job.pageDrawing = drawing;
  else job.mapDrawing = drawing;
  if (m.nativePreview === true && inkValidStrokeSeed(s.seed) && Number.isInteger(m.lid)) {
    job.previewLid = m.lid;
    job.previewUI = ui;
  }
  inkEnqueueNativeJob(ui, job);
  if (job.previewLid == null) inkRenderStroke(s);
  try {
    // The first pen-up can precede the native view. Keep absolute map-space
    // geometry now, before activating a scenario can change zoom or anchors.
    if (pdf) job.docTarget = inkCaptureDocTarget(ctx, s, pdfPage && pdfPage.writingTarget);
    else job.mapTarget = inkCaptureMapTarget(views);
    if (offlineCanvas || inkEnsureNativeSurface(ui, views, true, s.a)) inkBindNativeJob(job, ctx);
  } catch (e) {
    if (!e.pdfLayerLoading) job.setupError = String(e.message || e);
  }
  job.preparing = false;
  inkStartNativeMerge(ui);
  return true;
}

function inkEnqueueNativeJob(ui, job) {
  job.historyGeneration = INK_STORE && (INK_STORE.historyGeneration || 0);
  var pending = ui.nativeStrokes || (ui.nativeStrokes = Object.create(null));
  var order = ui.nativeOrder || (ui.nativeOrder = []);
  pending[job.stroke.id] = job;
  order.push(job.stroke.id);
}

// Only an eraser gesture over a verified native drawing can enqueue a delete.
// A failed or interrupted erase is never restored or replayed on another canvas.
function inkQueueNativeErase(ui, job) {
  if (!ui || !ui.nativeEraseCapability || !job || !job.eraser || !job.contactDrawing ||
      !inkNativeJobMatches(ui, job, inkFindViews(ui.addon))) return false;
  job.retries = 0;
  inkEnqueueNativeJob(ui, job);
  inkStartNativeMerge(ui);
  return true;
}

function inkFinishUnchangedErase(ui, job, msg) {
  if (!job.eraser || !inkActiveNativeJob(ui, job)) return;
  var stream = job.stream;
  if (stream && stream.timer) stream.timer.invalidate();
  job.stream = null;
  var live = inkFindViews(ui.addon);
  // Newer helpers retain the drawing that produced a miss. Reuse the token
  // only if it still describes precisely the drawing on this mounted canvas.
  if (msg && stream && !stream.delta && typeof msg.revision === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(msg.revision) &&
      Number.isSafeInteger(msg.size) && msg.size > 0 &&
      (stream.canonical ? msg.size <= ui.nativePatchCapability : msg.size === stream.baseSize) &&
      inkNativeJobMatches(ui, job, live) && job.original.containsObject(inkGetNativeDrawing(job.canvas))) {
    var bytes = stream.baseCache && stream.baseCache.bytes;
    // A cold miss caches the helper's spatial index before the host has bytes.
    // Only the exact same host bytes can be used as the source for a patch.
    if (!bytes || msg.size !== inkMapDataLength(bytes) || msg.revision !== stream.baseToken) bytes = null;
    ui.nativeRevision = {token:msg.revision, canvas:job.canvas, drawing:job.original, size:msg.size,
      bytes:bytes, readOnlyBase:stream.canonical && !bytes};
  }
  inkFinishNativeBatch(ui, job);
}

function inkBindNativeJob(job, ctx) {
  if (ctx.kind === 'doc') inkBindNativeDocStroke(job, ctx);
  else inkBindNativeStroke(job, ctx);
}

function inkCaptureMapTarget(views) {
  var controller = views.sc && views.sc.notebookController;
  var focus = controller && controller.focusNote, visible = controller && controller.visibleFocusNote;
  return { controller: controller, canvas: views.map.canvas,
    focus: focus && focus.noteId ? String(focus.noteId) : null,
    visible: visible && visible.noteId ? String(visible.noteId) : null };
}

function inkSameMapTarget(job, views) {
  var target = job.mapTarget, current = inkCaptureMapTarget(views);
  if (!target || target.controller !== current.controller || target.focus !== current.focus ||
      target.visible !== current.visible) return false;
  // Switching to handwriting can replace the ordinary canvas. Accept that
  // transition only with a matching explicit focus. After binding, a new
  // inner map would also invalidate the geometry used to place the stroke.
  return job.mapCanvas ? job.mapCanvas === current.canvas :
    target.canvas === current.canvas || !!(target.focus || target.visible);
}

function inkNativeJobMatches(ui, job, live) {
  var ctx = live && live[ui.surface];
  if (!ctx || live.topicId !== ui.topicId || ctx.host !== ui.host || !job.canvas || !job.canvas.window) return false;
  return ui.surface === 'doc' ? inkNativeDocJobMatches(job, ctx) :
    inkMapHandwriting(ctx) === job.canvas && inkSameMapTarget(job, live);
}

function inkMapHandwritingTransform(map, x, y) {
  var scroll = inkMapHandwriting(map), scale = scroll && Number(scroll.zoomScale);
  if (!(scale > 0)) throw new Error('Invalid handwriting zoom.');
  var rect = map.canvas.convertRectToView({ x: x, y: y, width: 100, height: 100 }, scroll);
  var factor = rect.width / (100 * scale);
  if (!(factor > 0) || Math.abs(factor - rect.height / (100 * scale)) > 0.001 ||
      ![factor,rect.x,rect.y].every(Number.isFinite)) throw new Error('Invalid handwriting geometry.');
  return {x:rect.x / scale, y:rect.y / scale, scale:factor, canvas:scroll};
}

// Native PencilKit points per WebKit CSS point for this contact. A paged PDF
// can have two independently zoomed canvases; only its pen-down page applies.
function inkNativePreviewGeometry(ctx, contact, x, y) {
  try {
    var view = inkSurfView(ctx), t, scale, origin;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (ctx.kind === 'doc') {
      if (!contact || !contact.key || !(contact.width > 0)) return null;
      var stroke = {a:contact.key, pts:[]};
      var target = inkCaptureDocTarget(ctx, stroke, contact.writingTarget);
      t = inkNativeDocTransform({stroke:stroke, docTarget:target}, ctx);
      scale = t.scale * 1000 / contact.width;
      origin = {x:t.x + (x - contact.origin[0]) * scale, y:t.y + (y - contact.origin[1]) * scale};
    } else {
      var point = inkToCanvas(view, x, y);
      t = inkMapHandwritingTransform(ctx, point[0], point[1]);
      scale = t.scale / view.z;
      origin = {x:t.x, y:t.y};
    }
    return scale > 0 && [scale,origin.x,origin.y].every(Number.isFinite) ?
      {scale:scale, origin:origin, canvas:t.canvas} : null;
  } catch (e) { return null; }
}

function inkBindNativeStroke(job, map) {
  var drawing = job.mapDrawing, transform = inkMapHandwritingTransform(map, drawing.x, drawing.y);
  inkScaleNativePoints(drawing.strokes[0].pts, transform.scale);
  job.origin = { x: transform.x, y: transform.y };
  job.strokes = drawing.strokes;
  job.canvas = transform.canvas;
  job.mapCanvas = map.canvas;
  delete job.mapDrawing;
}

function inkNativeBackupKey(topicId) { return 'io.github.calvin-xu.mnink.nativePending.' + topicId; }
function inkNativeBackupFile(topicId) { return inkDir() + '/Recovery/' + encodeURIComponent(topicId) + '.json'; }

function inkNativeBackups(topicId) {
  var path = inkNativeBackupFile(topicId);
  if (NSFileManager.defaultManager().fileExistsAtPath(path)) {
    var content = NSJSONSerialization.JSONObjectWithDataOptions(NSData.dataWithContentsOfFile(path), 0);
    var records = content && content.records != null && JSON.parse(String(content.records));
    if (!records || typeof records !== 'object' || Array.isArray(records)) throw new Error('Unable to read the native handwriting recovery file.');
    return records;
  }
  // Older releases kept the journal in defaults. The atomic file becomes
  // authoritative on the next transition, including when it contains {}.
  var value = NSUserDefaults.standardUserDefaults().objectForKey(inkNativeBackupKey(topicId));
  return value ? JSON.parse(String(value)) : {};
}

function inkWriteNativeBackup(topicId, s, state, drawing, writingTarget, failure) {
  var items = inkNativeBackups(topicId);
  if (state) {
    var entry = items[s.id];
    if (!entry) {
      var stroke = inkCleanStroke(s);
      stroke.a = s.a || null;
      entry = items[s.id] = { stroke: stroke };
    }
    entry.state = state;
    if (drawing) entry.mapDrawing = drawing;
    // A page number is insufficient for later replay. Keep the identity of
    // the selected layer and linked storage page from physical pen-down.
    if (typeof writingTarget === 'string' && writingTarget) entry.writingTarget = writingTarget;
    if (failure) entry.failure = {reason:String(failure).slice(0, 240), time:Date.now(),
      host:String(inkApp().appVersion || ''), addon:typeof INK_VERSION === 'string' ? INK_VERSION : ''};
  } else {
    delete items[s.id];
  }
  var fm = NSFileManager.defaultManager(), dir = inkDir() + '/Recovery';
  if (!fm.fileExistsAtPath(dir) && !fm.createDirectoryAtPathWithIntermediateDirectoriesAttributes(dir, true, null))
    throw new Error('Unable to create the native handwriting recovery folder.');
  var json = JSON.stringify({records: JSON.stringify(items)});
  if (!NSData.dataWithStringEncoding(json, 4).writeToFileAtomically(inkNativeBackupFile(topicId), true))
    throw new Error('Unable to write the native handwriting recovery file.');
}

function inkRestoreNativeBackups(store) {
  if (typeof NSUserDefaults === 'undefined') return;
  var records = inkNativeBackups(store.topicId);
  Object.keys(records).forEach(function (id) {
    var entry = records[id], page = INK_PANES[entry.stroke && /^page:/.test(entry.stroke.a) ? 'doc' : 'map'];
    if (entry.state !== 'pending' || page && page.topicId === store.topicId && page.nativeStrokes && page.nativeStrokes[id]) return;
    if (!store.byId[id]) {
      var stroke = entry.stroke;
      store.byId[id] = stroke;
      store.strokes.push(stroke);
      store.dirty[inkGroupKeyOf(stroke)] = true;
    }
    inkCommit('恢复书写');
    inkWriteNativeBackup(store.topicId, entry.stroke, 'local');
  });
}

// An older journal contains only a notebook ID. A notebook can contain
// several focused maps, so reopening one cannot identify the original canvas.
function inkReportNativeRecovery(ui) {
  var records = inkNativeBackups(ui.topicId), local = 0, uncertain = 0, issue = '';
  Object.keys(records).forEach(function (id) {
    var entry = records[id], pane = entry.stroke && /^page:/.test(entry.stroke.a) ? 'doc' : 'map';
    var page = INK_PANES[pane];
    if (page && page.nativeStrokes && page.nativeStrokes[id]) return;
    if (entry.state === 'local' && entry.writingTarget && INK_PANES.doc)
      INK_PANES.doc.checkRecovery = true;
    if (entry.state === 'local' || entry.state === 'pending') {
      local++;
      if (pane === ui.surface && !issue) issue = 'local';
    }
    if (entry.state === 'inserting') {
      uncertain++;
      if (pane === ui.surface) issue = 'uncertain';
    }
  });
  ui.recoveryHealth = issue;
  var counts = local + '/' + uncertain;
  if (ui.nativeRecoveryCounts === counts) return;
  ui.nativeRecoveryCounts = counts;
  if (local || uncertain) inkHud(ui.addon, '手写恢复 · ' +
    (local ? local + ' local-only stroke(s). ' : '') +
    (uncertain ? uncertain + ' native save(s) unconfirmed. ' : '') +
    'Recovery copies kept on this Mac.', 6);
}

function inkFallbackNativeStroke(ui, job, reason) {
  if (job.recover) {
    // It might have been deleted or edited while verification was in flight.
    // Never recreate a local original or downgrade a write receipt.
    if (!ui.recoveryNotice) {
      ui.recoveryNotice = true;
      inkHud(ui.addon, 'Recovery paused. The original ink was kept. ' + (reason || ''), 6);
    }
    return;
  }
  if (job.eraser) {
    ui.saveHealth = 'save';
    inkHud(ui.addon, '擦除未完成 · Native erase could not be completed. ' + (reason || ''), 4);
    return;
  }
  if (ui.recoveryHealth !== 'uncertain') ui.recoveryHealth = 'local';
  if (INK_STORE && INK_STORE.topicId === ui.topicId) {
    if (!INK_STORE.byId[job.stroke.id]) {
      inkUnrenderStroke(job.stroke.id);
      inkApply({ add: [job.stroke], remove: [] });
    }
    inkCommit('书写');
    inkWriteNativeBackup(ui.topicId, job.stroke, 'local', null, null, reason);
    if (job.docTarget && job.docTarget.writingTarget) {
      ui.recoveryTargets = null;
      ui.checkRecovery = true;
    }
  }
  if (reason && ui.nativeSaveError !== reason) {
    ui.nativeSaveError = reason;
    inkHud(ui.addon, '已保留在本机 · Saved locally in MN Ink. Native handwriting was not saved. ' + reason, 5);
  }
}

function inkDrainNativeStrokes(ui) {
  var jobs = ui.nativeStrokes;
  if (!jobs) return;
  inkResetNativeCanvasWait(ui);
  if (ui.nativeRetryTimer) ui.nativeRetryTimer.invalidate();
  ui.nativeRetryTimer = null;
  var inFlight = ui.nativeInFlight;
  ui.nativeRevision = null;
  ui.nativeEraserGesture = null;
  ui.nativeStrokes = Object.create(null);
  ui.nativeInFlight = null;
  ui.nativeOrder = [];
  if (inFlight) inkCloseMapStream(ui, inFlight, false);
  Object.keys(jobs).forEach(function (id) {
    var job = jobs[id];
    try {
      if (job.liveEraser) {
        job.eraseCancelled = true;
        // A setter may synchronously detach its pane. Wait for its readback
        // before deciding whether the last confirmed erase can be restored.
        if (!job.applyingErase) inkFinalizeLiveErase(ui, job, false);
      }
      else if (!job.submitted) inkFallbackNativeStroke(ui, job, 'The handwriting surface closed before the stroke was saved.');
    } finally { inkSettleStrokePreview(job); }
  });
}


function inkGetNativeDrawing(canvas) {
  if (!canvas || !canvas.window || typeof canvas.performSelector !== 'function' ||
      typeof canvas.performSelectorWithObject !== 'function') return null;
  if (typeof canvas.respondsToSelector === 'function' &&
      (!canvas.respondsToSelector('drawing') || !canvas.respondsToSelector('setDrawing:'))) return null;
  var drawing = canvas.performSelector('drawing');
  return drawing && inkIsPencilDrawing(drawing) ? drawing : null;
}

function inkActiveNativeJob(ui, job) {
  return INK_PANES[ui.surface] === ui && ui.nativeStrokes && ui.nativeStrokes[job.stroke.id] === job;
}

// Retry only *before* the setter, and only on the exact mounted canvas the
// stroke was bound to. Keep the head of the queue to preserve z-order. Every
// attempt starts from a fresh drawing and uses a different wire request ID.
function inkRetryNativeMerge(ui, job) {
  if (job.eraser || job.submitted || job.conflicts > 3 || !job.canvas || !inkActiveNativeJob(ui, job)) return false;
  if (INK_CLOSING && !(Date.now() + 250 < INK_CLOSING.nativeDeadline)) return false;
  var live = inkFindViews(ui.addon);
  if (!inkNativeJobMatches(ui, job, live)) return false;
  var failures = job.transportFailures || 0;
  if (failures >= 2) return false;
  job.transportFailures = failures + 1;
  job.retries++;
  job.original = job.liveDrawing = null;
  ui.nativeInFlight = null;
  job.retryPending = true;
  if (!failures) inkHud(ui.addon, '原生手写等待重试 · Native save interrupted. Keeping the stroke and retrying.', 4);
  var timer = NSTimer.scheduledTimerWithTimeInterval(INK_CLOSING ? 0.25 : failures ? 4 : 1, false, function () {
    if (ui.nativeRetryTimer !== timer) return;
    ui.nativeRetryTimer = null;
    if (ui.nativeStrokeCapability) inkResumeNativeMerge(ui, job);
  });
  ui.nativeRetryTimer = timer;
  return true;
}

function inkResumeNativeMerge(ui, job) {
  if (!job || !job.retryPending || !inkActiveNativeJob(ui, job) || !ui.nativeStrokeCapability) return;
  if (ui.nativeRetryTimer) ui.nativeRetryTimer.invalidate();
  ui.nativeRetryTimer = null;
  job.retryPending = false;
  inkStartNativeMerge(ui);
}

function inkWaitForBridge(ui, job) {
  if (INK_CLOSING && !(Date.now() < INK_CLOSING.nativeDeadline)) throw new Error('The tablet bridge is disconnected.');
  if (job.bridgeDeadline) {
    var remaining = job.bridgeDeadline - Date.now();
    if (remaining <= 0) throw new Error('The tablet bridge did not connect.');
    var timer = NSTimer.scheduledTimerWithTimeInterval(remaining / 1000, false, function () {
      if (ui.nativeRetryTimer !== timer || !inkActiveNativeJob(ui, job) || !job.retryPending) return;
      ui.nativeRetryTimer = null;
      job.retryPending = false;
      inkStartNativeMerge(ui);
    });
    ui.nativeRetryTimer = timer;
  }
  job.retryPending = true;
  if (!ui.nativeOfflineNotice) {
    ui.nativeOfflineNotice = true;
    inkHud(ui.addon, '等待平板桥接 · Strokes are queued while the tablet bridge connects.', 4);
  }
}

function inkResetNativeCanvasWait(ui) {
  if (ui.nativeCanvasTimer) ui.nativeCanvasTimer.invalidate();
  ui.nativeCanvasTimer = null;
  ui.nativeCanvasDeadline = ui.nativeLayerLoadStarted = null;
  ui.nativeWaitNotice = false;
}

function inkPollNativeCanvas(ui, delay) {
  if (ui.nativeCanvasTimer) return;
  var timer = NSTimer.scheduledTimerWithTimeInterval(delay, false, function () {
    if (ui.nativeCanvasTimer !== timer) return;
    ui.nativeCanvasTimer = null;
    inkStartNativeMerge(ui);
  });
  ui.nativeCanvasTimer = timer;
}

function inkStartNativeMerge(ui) {
  if (INK_PANES[ui.surface] !== ui || ui.nativeInFlight || !ui.nativeOrder || !ui.nativeOrder.length) return;
  var id = ui.nativeOrder[0], job = ui.nativeStrokes[id];
  if (!job || job.preparing || job.retryPending || job.finalizingErase) return;
  try {
    if (job.liveEraser) {
      if (job.eraseCancelled) { inkEndNativeMerge(ui, job); return; }
      var moreCandidates = job.eraseIndices && job.eraseIndices.length;
      if (!moreCandidates && !job.erasePending.length) {
        if (job.eraseLifted) inkEndNativeMerge(ui, job, true);
        return;
      }
      ui.nativeInFlight = job;
      // Include the last sent point to sweep the entire segment between
      // packets. After a slow transfer, one batch covers every new sample.
      if (!moreCandidates) {
        job.eraseIndices = null;
        var points = job.erasePending;
        job.erasePending = [];
        if (job.eraseEndpoint) points.unshift(job.eraseEndpoint[0], job.eraseEndpoint[1]);
        job.eraseEndpoint = points.slice(-2);
        job.eraser.pts = points;
      }
    }
    var live = inkFindViews(ui.addon);
    if (job.liveEraser && !inkEraserStillOnTarget(ui, job, live))
      throw new Error('The native eraser target changed.');
    if (!job.canvas) {
      if (job.setupError) throw new Error(job.setupError);
      var ctx = live && live[ui.surface];
      if (live && (live.topicId !== ui.topicId || ctx && ctx.host !== ui.host))
        throw new Error('The handwriting surface changed.');
      if (ctx && ui.surface === 'map' && !inkSameMapTarget(job, live))
        throw new Error('The focused mind map changed.');
      if (!ui.nativeStrokeCapability) {
        inkWaitForBridge(ui, job);
        return;
      }
      // One readiness budget for the entire blocked queue. Additional pen
      // lifts and repeated attempts to open handwriting must not restart it.
      if (!ui.nativeCanvasDeadline) ui.nativeCanvasDeadline = Date.now() + 15000;
      if (ctx && inkEnsureNativeSurface(ui, live, true, job.stroke.a)) {
        try { inkBindNativeJob(job, ctx); }
        catch (e) {
          // The first pen-up can land while the identified slot is loading
          // its new handwriting layer. Only unbound pen additions can wait.
          var now = Date.now();
          if (!e.pdfLayerLoading || job.eraser || now >= ui.nativeCanvasDeadline ||
              INK_CLOSING && !(now < INK_CLOSING.nativeDeadline)) throw e;
          if (ui.nativeLayerLoadStarted == null) ui.nativeLayerLoadStarted = now;
          if (now - ui.nativeLayerLoadStarted >= 3000) throw e;
          inkPollNativeCanvas(ui, 0.1);
          if (!job.layerRefreshRequested && now - ui.nativeLayerLoadStarted >= 400) inkReloadPagedTarget(ctx, job);
          return;
        }
      } else if (inkAwaitingNativeSurface(ui, live)) {
        var elapsed = Date.now() - job.queuedAt;
        if (elapsed > 3000 && !ui.nativeWaitNotice) {
          ui.nativeWaitNotice = true;
          inkHud(ui.addon, '笔画已排队。请在 MarginNote 的「手写」栏选一支笔。\nStrokes are queued. Select a pen in MarginNote’s Handwriting toolbar to save them.', 8);
        }
        inkPollNativeCanvas(ui, elapsed < 1500 ? 0.05 : 0.5);
        return;
      } else if (Date.now() >= ui.nativeCanvasDeadline) {
        throw new Error('The native handwriting canvas did not open in time.');
      } else throw new Error('The native handwriting surface changed or is unsupported in this view.');
    }
    if (!inkNativeJobMatches(ui, job, live)) throw new Error('The handwriting surface changed.');
    inkResetNativeCanvasWait(ui);
    if (!ui.nativeStrokeCapability) {
      inkWaitForBridge(ui, job);
      return;
    }
    ui.nativeInFlight = job;
    var original = inkGetNativeDrawing(job.canvas);
    if (!original) throw new Error('The native drawing is unavailable.');
    if (job.eraser && (!ui.nativeEraseCapability || !job.contactDrawing.containsObject(original)))
      throw new Error('The native drawing changed after eraser contact.');
    if (!inkActiveNativeJob(ui, job)) return;
    job.liveDrawing = original;
    job.original = NSSet.setWithObject(original);
    if (job.recover) job.comparing = true;
    inkOpenMapStream(ui, job);
  } catch (e) {
    if (inkActiveNativeJob(ui, job)) {
      inkCloseMapStream(ui, job, false);
      try { inkFallbackNativeStroke(ui, job, String(e.message || e)); }
      finally { inkEndNativeMerge(ui, job); }
    }
  }
}

function inkSettleStrokePreview(job) {
  if (job.previewLid != null) {
    try { inkFinishNativePreview(job, job.nativeApplied === true); }
    catch (e) { inkLog('Finishing handwriting preview: ' + e); }
  }
}

function inkFinishNativeBatch(ui, job) {
  if (!job.liveEraser) { inkEndNativeMerge(ui, job); return; }
  if (!inkActiveNativeJob(ui, job)) return;
  ui.nativeInFlight = null;
  job.original = job.liveDrawing = null;
  job.submitted = false;
  job.retries++; // A late reply for this sweep cannot match the next sweep.
  inkStartNativeMerge(ui);
}

function inkFinalizeLiveErase(ui, job, complete) {
  if (ui.nativeEraserGesture === job) ui.nativeEraserGesture = null;
  job.finalizingErase = true;
  try {
    if (inkFinishLiveEraseHistory(ui, job, !complete, inkFindViews(ui.addon)) || complete) return;
    inkHud(ui.addon, 'Eraser interrupted. The handwriting layer changed before the earlier erasures could be restored.', 5);
  } catch (e) { inkLog('Finishing native erasure: ' + e); }
}

function inkEndNativeMerge(ui, job, complete) {
  if (!inkActiveNativeJob(ui, job)) return;
  if (job.liveEraser) {
    if (job.finalizingErase) return;
    inkFinalizeLiveErase(ui, job, complete === true);
    if (!inkActiveNativeJob(ui, job)) return;
  }
  ui.nativeInFlight = null;
  delete ui.nativeStrokes[job.stroke.id];
  ui.nativeOrder.shift();
  if (!ui.nativeOrder.length) inkResetNativeCanvasWait(ui);
  inkSettleStrokePreview(job);
  inkStartNativeMerge(ui);
  if (!ui.nativeOrder.length && typeof INK_TOOLBAR !== 'undefined' && INK_TOOLBAR) inkUpdateToolbarContext();
  if (!ui.nativeOrder.length && INK_CLOSING && INK_CLOSING.nativePending)
    inkRequestClose(INK_CLOSING.source, INK_CLOSING.nativePen);
}

// The merged drawing came from exactly one host-captured snapshot. A native
// edit during transfer invalidates it even if the cached revision was valid
// at start. Read back the setter before acknowledging a new helper revision.
function inkApplyMergedMap(ui, job, stream) {
  var resultSize = stream.body.size;
  var next, delta = null, bytes = null;
  if (stream.canonical) {
    var base = stream.baseCache && stream.baseCache.bytes;
    var metadata = stream.patch || {fullSize:stream.body.size, prefix:0, suffix:0};
    var result = inkFinishCanonicalBody(stream.body, job.liveDrawing, stream.patch ? base : null, metadata);
    bytes = result.bytes;
    next = result.drawing;
    resultSize = inkMapDataLength(bytes);
    delta = inkMakeByteHistory(base, bytes, stream.patch, result.middle);
  } else {
    next = inkFinishMapBody(stream.body, job.liveDrawing);
    if (stream.delta) {
      var edit;
      try {
        edit = job.eraser ? inkLocalEraseResult(job.liveDrawing, stream.candidates, next, stream.counts) :
          inkLocalAppend(job.liveDrawing, next);
      } catch (e) {
        if (!e.inkLocalUnsupported || job.eraseEdit) throw e;
        // A JSB version can expose an NSObject selector wrapper without the
        // stroke collection needed to reconstruct the result. No setter ran.
        ui.nativeOpaqueEdits = true;
        job.eraseIndices = null;
        job.retries++;
        inkCloseMapStream(ui, job, false);
        inkOpenMapStream(ui, job);
        return;
      }
      next = edit.drawing;
      delta = edit.delta;
    }
  }
  var expected = NSSet.setWithObject(next);
  if (!inkActiveNativeJob(ui, job) || job.stream !== stream) return;
  if (expected.containsObject(job.liveDrawing)) throw new Error('The merged drawing contains no change.');
  // Decoding the response and writing the recovery file can take time. Read
  // the current target and drawing after both, immediately before the setter.
  if (job.recover && !inkRecoveryUnchanged(ui, job)) throw new Error('The local ink changed during recovery.');
  if (!job.eraser) inkWriteNativeBackup(ui.topicId, job.stroke, 'inserting');
  if (!inkActiveNativeJob(ui, job) || job.stream !== stream) return;
  var fresh, sameTarget, current;
  try {
    fresh = inkFindViews(ui.addon);
    sameTarget = job.liveEraser ? !job.eraseCancelled && inkEraserStillOnTarget(ui, job, fresh) : inkNativeJobMatches(ui, job, fresh);
    current = sameTarget && inkGetNativeDrawing(job.canvas);
  } catch (e) {
    if (!job.eraser && inkActiveNativeJob(ui, job) && job.stream === stream)
      inkWriteNativeBackup(ui.topicId, job.stroke, job.recover ? 'local' : 'pending');
    throw e;
  }
  if (!inkActiveNativeJob(ui, job) || job.stream !== stream) return;
  if (!current || !job.original.containsObject(current)) {
    if (!job.eraser) inkWriteNativeBackup(ui.topicId, job.stroke, job.recover ? 'local' : 'pending');
    if (!sameTarget) throw new Error('The handwriting surface changed.');
    if (!current) throw new Error('Unable to read the native drawing.');
    if (job.eraser) throw new Error('The native drawing changed during the eraser gesture.');
    job.conflicts = (job.conflicts || 0) + 1;
    if (job.conflicts > 3) throw new Error('The drawing changed while saving.');
    job.retries++;
    ui.nativeRevision = null;
    inkCloseMapStream(ui, job, false);
    ui.nativeInFlight = null;
    inkStartNativeMerge(ui);
    return;
  }
  job.submitted = true;
  if (job.liveEraser) job.applyingErase = true;
  job.canvas.performSelectorWithObject('setDrawing:', next);
  var after = inkGetNativeDrawing(job.canvas);
  if (!after || !expected.containsObject(after)) {
    throw new Error('MarginNote did not confirm the native drawing.');
  }
  job.nativeApplied = true;
  if (inkActiveNativeJob(ui, job)) {
    ui.nativeRevision = stream.delta ? null : {token:stream.revision, canvas:job.canvas,
      drawing:expected, size:resultSize, bytes:bytes};
    if (stream.delta) inkUpdateStrokeIndex(ui, current, next, delta);
    inkCloseMapStream(ui, job, true);
  }
  try {
    if (job.recover) {
      inkFinishRecovery(ui, job, expected);
      return;
    }
    if (!job.eraser) {
      inkUnrenderStroke(job.stroke.id);
      inkWriteNativeBackup(ui.topicId, job.stroke, null);
    }
    inkAdvanceNativeErasers(ui, job, current, expected);
    if (job.liveEraser) inkRememberLiveErase(job, current, next, stream.baseSize, resultSize, delta, ui);
    else inkRememberNativeEdit(ui, job, current, next, stream.baseSize, resultSize, fresh, delta);
    ui.nativeSaveError = null;
  } finally {
    job.applyingErase = false;
    if (job.liveEraser && job.eraseCancelled && !inkActiveNativeJob(ui, job))
      inkFinalizeLiveErase(ui, job, false);
    else inkFinishNativeBatch(ui, job);
  }
}

// Advance a queued or still-contacting eraser only through an edit we
// personally confirmed on the same canvas and handwriting layer.
function inkAdvanceNativeErasers(ui, job, previous, expected) {
  function advance(erase) {
    if (erase && erase.canvas === job.canvas &&
        (erase.docTarget && erase.docTarget.writingTarget) === (job.docTarget && job.docTarget.writingTarget) &&
        erase.contactDrawing && erase.contactDrawing.containsObject(previous))
      erase.contactDrawing = expected;
  }
  Object.keys(ui.nativeStrokes || {}).forEach(function (id) { advance(ui.nativeStrokes[id]); });
  advance(ui.nativeEraserGesture);
}
