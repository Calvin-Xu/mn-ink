// Only replay pre-submission failures with an exact, durable page/layer pin.
// Older journals that lack a destination and uncertain writes are never
// replayed by guessing the active handwriting layer.
function inkRecoveryPage(strokes, key) {
  return strokes.filter(function (s) { return s.a === key; }).map(inkCleanStroke);
}

function inkRecoveryUnchanged(ui, job) {
  var s = job.stroke, store = INK_STORE, entry = job.recover;
  if (!store || store.topicId !== ui.topicId || Object.keys(store.dirty).length || ui.selection ||
      INK_UI === ui && INK_SEL || inkActiveLayer() !== 'default' || inkLayerHidden('default') ||
      !store.byId[s.id] || store.byId[s.id].a !== s.a ||
      JSON.stringify(inkCleanStroke(store.byId[s.id])) !== JSON.stringify(inkCleanStroke(s))) return false;
  var record = inkNativeBackups(ui.topicId)[s.id];
  if (!record || record.state !== (job.submitted ? 'inserting' : 'local') ||
      record.writingTarget !== entry.writingTarget || JSON.stringify(record.stroke) !== JSON.stringify(s) ||
      JSON.stringify(record.mapDrawing) !== JSON.stringify(entry.mapDrawing)) return false;

  // The store's normal change fingerprint is deliberately cheap. During a
  // migration we need an exact comparison of everything cleanup could rewrite.
  var saved;
  if (store.file) {
    saved = inkLoadFile(ui.topicId);
    if (!saved || JSON.stringify(saved) !== JSON.stringify(store.strokes.map(function (stroke) {
      var out = inkCleanStroke(stroke);
      out.a = stroke.a;
      return out;
    }))) return false;
  } else {
    var note = store.noteId && inkDb().getNoteById(store.noteId);
    if (!note || String(note.notebookId) !== ui.topicId || !inkIsStorageNote(note)) return false;
    var prefix = 'mnink:v1:' + s.a + '\n';
    var rows = (note.comments || []).filter(function (c) { return String(c.text || '').indexOf(prefix) === 0; });
    if (rows.length !== 1) return false;
    var persisted = JSON.parse(String(rows[0].text).slice(prefix.length)).strokes;
    if (!Array.isArray(persisted) ||
        JSON.stringify(persisted) !== JSON.stringify(inkRecoveryPage(store.strokes, s.a))) return false;
    saved = inkParseGroups(note);
  }
  return saved.filter(function (other) { return other.id === s.id; }).length === 1;
}

function inkRecoverPDFPage(ui, views) {
  var doc = views && views.doc;
  if (INK_CLOSING || !doc || !doc.paged || ui !== INK_PANES.doc || ui.topicId !== views.topicId ||
      doc.host !== ui.host || !ui.nativeCompareCapability || !ui.nativeStrokeCapability || !ui.nativePatchCapability ||
      ui.nativeInFlight || ui.nativeOrder && ui.nativeOrder.length || ui.nativeEraserGesture ||
      !INK_STORE || INK_STORE.topicId !== ui.topicId || inkActiveLayer() !== 'default' ||
      inkLayerHidden('default') || ui.selection || INK_UI === ui && INK_SEL) return;
  var rows = inkDocPlaces(doc);
  // Do not keep decoding a large recovery file while its page is offscreen.
  if (ui.recoveryTargets && !ui.recoveryTargets.some(function (item) {
    var row = rows[item.page];
    return row && row.entry && row.entry.hw && inkPagedWritingTarget(doc, row) === item.target;
  })) return;
  var records = inkNativeBackups(ui.topicId), ids = Object.keys(records), waiting = [];
  var seen = ui.recoveryAttempts || (ui.recoveryAttempts = Object.create(null));
  ui.checkRecovery = false;
  for (var i = 0; i < ids.length; i++) {
    var id = ids[i], item = records[id], s = item.stroke, drawing = item.mapDrawing;
    if (seen[id] || item.state !== 'local' || !item.writingTarget || !s || s.id !== id ||
        !inkValidStrokeSeed(s.seed) || !drawing || !Array.isArray(drawing.strokes) ||
        drawing.strokes.length !== 1 || drawing.strokes[0].seed !== s.seed ||
        s.shape || s.dash || s.l && s.l !== 'default' || !INK_STORE.byId[id]) continue;
    if (typeof s.a !== 'string' || s.a.indexOf('page:' + doc.md5 + ':') !== 0) continue;
    var row = rows[s.a];
    if (!row || !row.entry || !row.entry.hw || inkPagedWritingTarget(doc, row) !== item.writingTarget) {
      waiting.push({page:s.a, target:item.writingTarget});
      continue;
    }
    var job = {stroke:s, pageDrawing:drawing, recover:item, queuedAt:Date.now(), retries:0};
    try {
      job.docTarget = inkCaptureDocTarget(doc, s, item.writingTarget);
      if (!inkRecoveryUnchanged(ui, job)) continue;
      ui.recoveryTargets = null;
      ui.checkRecovery = true;
      seen[id] = true;
      inkEnqueueNativeJob(ui, job);
      inkStartNativeMerge(ui);
      return; // One at a time. New pen input has priority over the next record.
    } catch (e) {
      seen[id] = true;
      inkFallbackNativeStroke(ui, job, String(e.message || e));
    }
  }
  ui.checkRecovery = !!waiting.length;
  ui.recoveryTargets = waiting.length ? waiting : null;
  if (ui.recoveryCount) {
    inkReportNativeRecovery(ui);
    ui.checkRecovery = !!waiting.length;
    inkHud(ui.addon, 'Verified ' + ui.recoveryCount + ' recovered PDF stroke(s) in native handwriting.', 4);
    ui.recoveryCount = 0;
  }
}

function inkCheckRecoveryResult(ui, job, stream, msg) {
  if (!job.recover || !stream.canonical || msg.op !== 'compared' || msg.canonical !== true ||
      (stream.phase !== 'start' && stream.phase !== 'merge') ||
      !Number.isSafeInteger(msg.size) || msg.size <= 0 || msg.size > ui.nativePatchCapability ||
      typeof msg.revision !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(msg.revision))
    throw new Error('Invalid handwriting comparison.');
  if (stream.timer) stream.timer.invalidate();
  job.stream = null;
  if ((msg.match !== 'present' && msg.match !== 'absent') ||
      !inkRecoveryUnchanged(ui, job) || !inkNativeJobMatches(ui, job, inkFindViews(ui.addon)) ||
      !job.original.containsObject(inkGetNativeDrawing(job.canvas))) {
    inkFallbackNativeStroke(ui, job, 'The drawing changed or a possible copy already exists.');
    inkEndNativeMerge(ui, job);
    return;
  }
  if (msg.match === 'present') {
    // This is a cleanup operation only. Never submit an already present stroke.
    try { inkFinishRecovery(ui, job, job.original); }
    finally { inkEndNativeMerge(ui, job); }
    return;
  }
  ui.nativeRevision = {token:msg.revision, canvas:job.canvas, drawing:job.original,
    size:msg.size, readOnlyBase:true};
  job.comparing = false;
  // Continue from exactly the revision we compared. A subsequent conflict
  // goes back through inkStartNativeMerge and therefore compares again.
  inkOpenMapStream(ui, job);
}

function inkFinishRecovery(ui, job, expected) {
  // Retain the journal across any failure to verify or clean up. A confirmed
  // native copy must never be treated as a pre-submission failure again.
  if (!inkActiveNativeJob(ui, job) || !inkRecoveryUnchanged(ui, job) ||
      !inkNativeJobMatches(ui, job, inkFindViews(ui.addon)) ||
      !expected.containsObject(inkGetNativeDrawing(job.canvas))) {
    inkHud(ui.addon, 'The native ink changed. Recovery copies kept for review.', 6);
    return;
  }
  try {
    if (!job.submitted) inkWriteNativeBackup(ui.topicId, job.stroke, 'inserting');
    inkApply({remove:[INK_STORE.byId[job.stroke.id]]});
    inkCommit('Restore native handwriting');
    inkWriteNativeBackup(ui.topicId, job.stroke, null);
  } catch (error) {
    inkHud(ui.addon, 'Native ink verified. Cleanup failed. Check the local copy before editing.', 7);
    return;
  }
  ui.recoveryCount = (ui.recoveryCount || 0) + 1;
  ui.checkRecovery = true;
}
