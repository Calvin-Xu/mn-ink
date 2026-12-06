// A gesture holds one place in the native edit queue from contact through
// lift. Apply one sweep at a time against its verified canvas, coalescing
// incoming points while the preceding change is being confirmed.
function inkEraserTransform(ui, canvas) {
  var input = inkInputView(ui), zoom = Number(canvas.zoomScale);
  if (!input || !input.window || !canvas.window || !(zoom > 0) ||
      typeof input.convertRectToView !== 'function') return null;
  function at(x, y) { return input.convertRectToView({x:x, y:y, width:1, height:1}, canvas); }
  var o = at(0, 0), right = at(100, 0), down = at(0, 100);
  var dx = right.x - o.x, dy = down.y - o.y, tolerance = Math.max(0.0001, Math.abs(dx) * 0.0001);
  if (![o.x,o.y,dx,dy,right.y,down.x,zoom].every(Number.isFinite) || dx <= 0 || dy <= 0 ||
      Math.abs(dx - dy) > tolerance || Math.abs(right.y - o.y) > tolerance || Math.abs(down.x - o.x) > tolerance) return null;
  return {input:input, x:o.x / zoom, y:o.y / zoom, scale:dx / (100 * zoom)};
}

function inkNativeEraserInput(ui, job, ctx) {
  if (!job.docTarget) return inkEraserTransform(ui, job.canvas);
  // A zoomed paged reader may center its image inside its own PencilKit
  // attachment. Use exactly the page-to-drawing transform used by the pen.
  var row = inkNativeDocPage(ctx, job.stroke), page = job.docTransform, view = inkSurfView(ctx);
  var factor = page.scale / row.s, input = inkInputView(ui);
  if (!input || !input.window || !(factor > 0 && view.z > 0)) return null;
  return {input:input, x:page.x + (view.ox / view.z - row.x) * factor,
    y:page.y + (view.oy / view.z - row.y) * factor, scale:factor / view.z};
}

function inkBeginNativeEraser(ui, views, m, pdfPage) {
  var ctx = views.active, doc = ctx.kind === 'doc';
  var canvas = doc ? pdfPage && inkDocHandwritingForKey(ctx, pdfPage.key) : inkMapHandwriting(ctx);
  if (!canvas || !canvas.window || typeof canvas.performSelector !== 'function') return null;
  var job = {stroke:{id:inkNewId()}, canvas:canvas, gestureId:m.g, rear:m.rear, screenRadius:m.r,
    liveEraser:true, erasePending:[]};
  if (doc) {
    var p = inkToCanvas(inkSurfView(ctx), m.pts[0], m.pts[1]);
    var row = pdfPage.places[pdfPage.key];
    job.stroke.a = pdfPage.key;
    job.stroke.pts = [(p[0] - row.x) / row.s, (p[1] - row.y) / row.s, 1];
    job.docTarget = inkCaptureDocTarget(ctx, job.stroke, pdfPage.writingTarget);
    job.docTransform = inkNativeDocTransform(job, ctx);
  } else {
    job.mapTarget = inkCaptureMapTarget(views);
    job.mapCanvas = ctx.canvas;
  }
  if (!inkNativeJobMatches(ui, job, views)) return null;
  var transform = inkNativeEraserInput(ui, job, ctx);
  if (!transform) return null;
  var radius = m.r * transform.scale;
  if (!Number.isFinite(radius) || radius <= 0 || radius > 2048) return null;
  job.inputTransform = transform;
  job.eraser = {pts:[], radius:radius, mode:m.mode === 'partial' ? 'partial' : 'whole', markerOnly:m.markerOnly === true};
  var drawing = inkGetNativeDrawing(canvas);
  if (!drawing) return null;
  job.contactDrawing = NSSet.setWithObject(drawing);
  return job;
}

function inkEraserStillOnTarget(ui, job, views) {
  if (!ui.nativeEraseCapability || inkActiveLayer() !== 'default' || inkLayerHidden('default') ||
      !inkNativeJobMatches(ui, job, views)) return false;
  var now = inkNativeEraserInput(ui, job, views[ui.surface]), start = job.inputTransform;
  return !!now && now.input === start.input && Math.abs(now.x - start.x) < 0.01 &&
    Math.abs(now.y - start.y) < 0.01 && Math.abs(now.scale - start.scale) < 0.00001;
}

function inkCancelNativeEraser(ui) {
  var job = ui.nativeEraserGesture;
  ui.nativeEraserGesture = null;
  if (!job || !job.liveEraser) return;
  job.eraseCancelled = true;
  job.erasePending = [];
  // A queued eraser behind an earlier pen never overtakes that pen. An active
  // stream can be revoked before its setter; delayed replies lose their ID.
  if (!job.applyingErase && inkActiveNativeJob(ui, job) && ui.nativeOrder[0] === job.stroke.id) {
    inkCloseMapStream(ui, job, false);
    inkEndNativeMerge(ui, job);
  }
}

function inkCollectNativeEraser(ui, views, m, pdfPage) {
  if (typeof m.rear !== 'boolean' || !ui.nativeEraseCapability) {
    inkCancelNativeEraser(ui);
    if (m.first && ui.nativeBridgeBuild && !ui.nativeEraseCapability && !ui.nativeEraseUnavailableNotice &&
        inkActiveLayer() === 'default' && !inkLayerHidden('default')) {
      ui.nativeEraseUnavailableNotice = true;
      inkHud(ui.addon, 'To erase native handwriting, connect the tablet bridge on macOS 27 or later, or use MarginNote’s eraser.', 5);
    }
    return;
  }
  try {
    if (m.first) inkCancelNativeEraser(ui);
    if (inkActiveLayer() !== 'default' || inkLayerHidden('default') || !Array.isArray(m.pts) ||
        !m.pts.length || m.pts.length % 2 || !Number.isFinite(m.r) || m.r <= 0 ||
        (m.mode !== 'stroke' && m.mode !== 'partial') || typeof m.g !== 'string') { inkCancelNativeEraser(ui); return; }
    if (m.first) ui.nativeEraserGesture = inkBeginNativeEraser(ui, views, m, pdfPage);
    var job = ui.nativeEraserGesture;
    if (!job || job.gestureId !== m.g) return;
    if (m.rear !== job.rear || m.r !== job.screenRadius ||
        (m.mode === 'partial') !== (job.eraser.mode === 'partial') || !!m.markerOnly !== job.eraser.markerOnly ||
        !inkEraserStillOnTarget(ui, job, views)) { inkCancelNativeEraser(ui); return; }
    var t = job.inputTransform, path = job.erasePending, r = job.eraser.radius, page = job.docTransform;
    var bounds = t.input.bounds;
    for (var i = 0; i < m.pts.length; i += 2) {
      var sx = m.pts[i], sy = m.pts[i+1], x = t.x + sx * t.scale, y = t.y + sy * t.scale;
      if (!Number.isFinite(sx) || !Number.isFinite(sy) || !bounds ||
          sx < bounds.x || sy < bounds.y || sx > bounds.x + bounds.width || sy > bounds.y + bounds.height ||
          Math.abs(x) > 1e7 || Math.abs(y) > 1e7) { inkCancelNativeEraser(ui); return; }
      if (page && (x - r < page.x || y - r < page.y || x + r > page.x + 1000 * page.scale ||
                   y + r > page.y + job.docTarget.height * page.scale)) {
        inkCancelNativeEraser(ui);
        inkHud(ui.addon, 'Keep the eraser circle on one PDF page to erase native handwriting.', 3);
        return;
      }
      if (x === job.lastEraseX && y === job.lastEraseY) continue;
      if (path.length >= (job.eraseEndpoint ? 65534 : 65536)) { inkCancelNativeEraser(ui); return; }
      path.push(x, y);
      job.lastEraseX = x;
      job.lastEraseY = y;
    }
    if (m.first) {
      if (!inkQueueNativeErase(ui, job)) inkCancelNativeEraser(ui);
    } else inkStartNativeMerge(ui);
  } catch (_) { inkCancelNativeEraser(ui); }
}

function inkEndNativeEraser(ui, views, m) {
  var job = ui.nativeEraserGesture;
  if (!job || job.gestureId !== m.g) return;
  try {
    if (!m.cancelled && m.rear === job.rear && inkEraserStillOnTarget(ui, job, views)) {
      ui.nativeEraserGesture = null;
      job.eraseLifted = true;
      inkStartNativeMerge(ui);
      return;
    }
  } catch (_) {}
  inkCancelNativeEraser(ui);
}
