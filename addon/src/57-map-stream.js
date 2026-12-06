// Each mounted map owns one transfer. Keep just one base64 slice in flight;
// Foundation owns the source snapshot and the destination archive builder.
function inkMapCommand(ui, stream, op, fields) {
  var cmd = Object.assign({id: stream.id, op: op}, fields || {});
  inkWithPage(ui, function () { inkCall('mapTransfer', cmd); });
}

function inkMapStreamTimer(ui, job, stream) {
  if (stream.timer) stream.timer.invalidate();
  stream.timer = NSTimer.scheduledTimerWithTimeInterval(120, false, function () {
    if (job.stream === stream && inkActiveNativeJob(ui, job))
      inkFailMapStream(ui, job, 'The native handwriting transfer stopped responding.');
  });
}

function inkOpenMapStream(ui, job) {
  var stream = {id: job.stroke.id + '_' + job.retries, phase: 'start', index: 0};
  job.stream = stream;
  var request = job.eraser ? {size:0, eraser:job.eraser} : {size:0, origin:job.origin, strokes:job.strokes};
  var cache = ui.nativeRevision;
  if (cache && cache.canvas === job.canvas && cache.drawing.containsObject(job.liveDrawing)) {
    request.baseRevision = cache.token;
    stream.baseSize = cache.size;
  } else ui.nativeRevision = null;
  inkMapStreamTimer(ui, job, stream);
  inkMapCommand(ui, stream, 'start', request);
}

function inkCloseMapStream(ui, job, confirmed) {
  var stream = job.stream;
  if (!stream) return;
  job.stream = null;
  if (stream.timer) stream.timer.invalidate();
  stream.timer = stream.upload = stream.body = null;
  try { inkMapCommand(ui, stream, confirmed ? 'finish' : 'cancel'); }
  catch (_) {} // The helper also releases a disconnected or idle peer.
}

function inkFailMapStream(ui, job, error) {
  if (!inkActiveNativeJob(ui, job)) return;
  ui.nativeRevision = null;
  inkCloseMapStream(ui, job, false);
  if (inkRetryNativeMerge(ui, job)) return;
  try {
    if (!job.submitted) inkFallbackNativeStroke(ui, job, String(error.message || error));
    else if (job.eraser) inkHud(ui.addon, 'Native erase unconfirmed. Check the stroke in MarginNote.', 4);
    else inkHud(ui.addon, '原生手写保存结果未确认 · Native save unconfirmed. Recovery copy kept.', 4);
  } finally { inkEndNativeMerge(ui, job); }
}

function inkReceiveMapTransfer(ui, msg) {
  var job = ui.nativeInFlight, stream = job && job.stream;
  if (!stream || stream.id !== msg.id || !inkActiveNativeJob(ui, job)) return;
  try {
    if (msg.op === 'error') throw new Error(msg.error || 'The native handwriting transfer failed.');
    if (msg.op === 'unchanged' && job.eraser && (stream.phase === 'start' || stream.phase === 'merge')) {
      inkFinishUnchangedErase(ui, job, msg);
      return;
    }
    if (msg.op === 'needBase' && (stream.phase === 'start' || stream.phase === 'upload')) {
      if (msg.index !== stream.index) throw new Error('The tablet bridge requested an unexpected map slice.');
      if (!stream.upload) stream.upload = inkPrepareMapUpload(job.liveDrawing, msg.rawDrawingLimit);
      var upload = stream.upload, index = stream.index++;
      stream.baseSize = upload.size;
      var data = upload.chunk(index);
      stream.phase = stream.index === Math.ceil(upload.size / INK_MAP_CHUNK_BYTES) ? 'merge' : 'upload';
      if (stream.phase === 'merge') stream.upload = null;
      inkMapStreamTimer(ui, job, stream);
      var fields = {index: index, size: upload.size, data: data};
      if (upload.encoding) fields.encoding = upload.encoding;
      inkMapCommand(ui, stream, 'base', fields);
      return;
    }
    if (msg.op === 'result' && (stream.phase === 'merge' || stream.phase === 'start')) {
      if (typeof msg.revision !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(msg.revision))
        throw new Error('Invalid native handwriting revision.');
      stream.body = inkBeginMapBody(msg.size);
      stream.revision = msg.revision;
      stream.phase = 'read';
      inkMapStreamTimer(ui, job, stream);
      inkMapCommand(ui, stream, 'read', {index: 0});
      return;
    }
    if (msg.op !== 'chunk' || stream.phase !== 'read' || msg.index !== stream.body.index ||
        typeof msg.ref !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(msg.ref))
      throw new Error('The tablet bridge returned an unexpected map slice.');
    stream.phase = 'pull';
    inkMapStreamTimer(ui, job, stream);
    ui.web.evaluateJavaScript('window.ink && ink.takeMapChunk(' + JSON.stringify(msg.ref) + ')', function (value, error) {
      if (!inkActiveNativeJob(ui, job) || job.stream !== stream || stream.phase !== 'pull' || stream.body.index !== msg.index) return;
      try {
        if (error) throw new Error('Unable to read the handwriting slice from the drawing page.');
        inkAppendMapBody(stream.body, msg.index, value);
        if (stream.body.index === Math.ceil(stream.body.size / INK_MAP_CHUNK_BYTES)) {
          stream.phase = 'apply';
          inkApplyMergedMap(ui, job, stream);
        } else {
          stream.phase = 'read';
          inkMapStreamTimer(ui, job, stream);
          inkMapCommand(ui, stream, 'read', {index: stream.body.index});
        }
      } catch (e) { inkFailMapStream(ui, job, e); }
    });
  } catch (e) { inkFailMapStream(ui, job, e); }
}
