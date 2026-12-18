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
  var stream = {id: (job.recover ? inkNewId() : job.stroke.id) + '_' + job.retries, phase: 'start', index: 0};
  job.stream = stream;
  var request = job.eraser ? {size:0, eraser:job.eraser} : {size:0, origin:job.origin, strokes:job.strokes};
  var drawing = job.liveDrawing;
  // Some MarginNote builds expose only an opaque PKDrawing. Detect this
  // before requesting a delta that the host could not apply.
  var local = !job.recover && ui.nativeDeltaCapability && !ui.nativeOpaqueEdits &&
    (typeof drawing.drawingByAppendingDrawing === 'function' || typeof drawing.performSelectorWithObject === 'function');
  if (local && job.eraser) {
    try {
      if (!job.eraseIndices) job.eraseIndices = inkLocalEraseCandidates(ui, drawing, job.eraser).indices;
      if (!job.eraseIndices.length) {
        job.eraseIndices = null;
        inkFinishUnchangedErase(ui, job);
        return;
      }
      // Edits at higher indexes cannot shift the next batch's positions.
      stream.candidates = {indices:job.eraseIndices.splice(Math.max(0, job.eraseIndices.length - 128))};
      stream.candidateDrawing = inkLocalCandidateDrawing(drawing, stream.candidates.indices, ui);
    } catch (e) {
      if (!e.inkLocalUnsupported || job.eraseEdit) throw e;
      job.eraseIndices = null;
      ui.nativeOpaqueEdits = true;
      local = false;
    }
  }
  stream.delta = !!local;
  stream.canonical = !local && !!ui.nativePatchCapability;
  if (local) request.delta = true;
  if (stream.canonical) request.patch = true;
  var cache = ui.nativeRevision;
  if (!local && cache && cache.canvas === job.canvas && cache.drawing.containsObject(drawing) &&
      (!stream.canonical || cache.bytes || cache.readOnlyBase)) {
    if (typeof cache.token === 'string') request.baseRevision = cache.token;
    if (stream.canonical) {
      request.hasCanonicalBase = !!cache.bytes;
      if (!request.baseRevision && cache.bytes) request.baseRevision = 'host_' + stream.id;
    }
    stream.baseToken = request.baseRevision;
    stream.baseSize = cache.size;
    stream.baseCache = cache;
  } else ui.nativeRevision = null;
  inkMapStreamTimer(ui, job, stream);
  inkMapCommand(ui, stream, job.comparing ? 'compare' : 'start', request);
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

function inkForgetBridgeToken(ui) {
  var cache = ui.nativeRevision;
  if (cache && cache.bytes) cache.token = null;
  else ui.nativeRevision = null;
}

function inkFailMapStream(ui, job, error) {
  if (!inkActiveNativeJob(ui, job)) return;
  inkForgetBridgeToken(ui);
  inkCloseMapStream(ui, job, false);
  if (inkRetryNativeMerge(ui, job)) return;
  try {
    if (!job.submitted) inkFallbackNativeStroke(ui, job, String(error.message || error));
    else {
      if (job.eraser) ui.saveHealth = 'uncertain';
      else ui.recoveryHealth = 'uncertain';
      inkHud(ui.addon, job.eraser ? 'Native erase unconfirmed. Check the stroke in MarginNote.' :
        '原生手写保存结果未确认 · Native save unconfirmed. Recovery copy kept.', 4);
    }
  } finally { inkEndNativeMerge(ui, job); }
}

function inkReceiveMapTransfer(ui, msg) {
  var job = ui.nativeInFlight, stream = job && job.stream;
  if (!stream || stream.id !== msg.id || !inkActiveNativeJob(ui, job)) return;
  try {
    if (msg.op === 'error') throw new Error(msg.error || 'The native handwriting transfer failed.');
    if (job.comparing && msg.op !== 'needBase') {
      inkCheckRecoveryResult(ui, job, stream, msg);
      return;
    }
    if ((msg.op === 'result' || msg.op === 'unchanged') &&
        (!!stream.delta !== (msg.delta === true) || !!stream.canonical !== (msg.canonical === true)))
      throw new Error('Unexpected native edit format.');
    if (msg.op === 'unchanged' && job.eraser && (stream.phase === 'start' || stream.phase === 'merge')) {
      inkFinishUnchangedErase(ui, job, msg);
      return;
    }
    if (msg.op === 'needBase' && (stream.phase === 'start' || stream.phase === 'upload')) {
      if (msg.index !== stream.index) throw new Error('The tablet bridge requested an unexpected map slice.');
      if (stream.delta && !stream.candidateDrawing) throw new Error('Unexpected upload request for a pen edit.');
      if (!stream.upload) {
        // The helper's cache can expire before the host's. The host has
        // already matched these exact bytes to the live drawing.
        if (stream.canonical && stream.baseCache && stream.baseCache.bytes && stream.baseCache.size <= msg.rawDrawingLimit) {
          stream.upload = inkMapUploadBytes(stream.baseCache.bytes, 'pencilKit');
          stream.upload.canonicalBase = true;
        }
        else stream.upload = inkPrepareMapUpload(stream.delta ? stream.candidateDrawing : job.liveDrawing, msg.rawDrawingLimit);
      }
      var upload = stream.upload, index = stream.index++;
      stream.baseSize = upload.size;
      var data = upload.chunk(index);
      stream.phase = stream.index === Math.ceil(upload.size / INK_MAP_CHUNK_BYTES) ? 'merge' : 'upload';
      if (stream.phase === 'merge') stream.upload = null;
      inkMapStreamTimer(ui, job, stream);
      var fields = {index: index, size: upload.size, data: data};
      if (upload.encoding) fields.encoding = upload.encoding;
      if (upload.canonicalBase) fields.canonicalBase = true;
      inkMapCommand(ui, stream, 'base', fields);
      return;
    }
    if (msg.op === 'result' && (stream.phase === 'merge' || stream.phase === 'start')) {
      if (typeof msg.revision !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(msg.revision))
        throw new Error('Invalid native handwriting revision.');
      if (stream.delta && job.eraser) {
        if (!stream.candidates || !Array.isArray(msg.counts) || msg.counts.length !== stream.candidates.indices.length)
          throw new Error('Invalid eraser replacement count.');
        stream.counts = msg.counts;
      }
      if (stream.canonical) {
        var fullSize = msg.patch === true ? msg.fullSize : msg.size;
        if (!Number.isSafeInteger(fullSize) || fullSize <= 0 || fullSize > ui.nativePatchCapability ||
            !Number.isSafeInteger(msg.size) || msg.size < 0 || msg.size > fullSize)
          throw new Error('The native drawing exceeds the negotiated processing budget.');
        if (msg.patch === true && (!stream.baseCache || !stream.baseCache.bytes || msg.baseRevision !== stream.baseToken))
          throw new Error('The drawing patch does not match this canvas revision.');
        stream.patch = msg.patch === true ? {fullSize:msg.fullSize, prefix:msg.prefix, suffix:msg.suffix, copies:msg.copies} : null;
      }
      stream.body = stream.canonical ? inkBeginCanonicalBody(msg.size) : inkBeginMapBody(msg.size);
      stream.revision = msg.revision;
      if (stream.patch && msg.size === 0) {
        stream.phase = 'apply';
        inkApplyMergedMap(ui, job, stream);
        return;
      }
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
        if (stream.canonical) inkAppendCanonicalBody(stream.body, msg.index, value);
        else inkAppendMapBody(stream.body, msg.index, value);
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
