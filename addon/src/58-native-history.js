// Each pane retains a short run of confirmed native drawings. Use the sizes
// already measured during transfer, so recording history never re-archives ink.
var INK_NATIVE_HISTORY_STEPS = 20;
var INK_NATIVE_HISTORY_BYTES = 32 * 1024 * 1024;

function inkHistorySnapshot(drawing, bytes) {
  return {drawing: drawing, match: NSSet.setWithObject(drawing), bytes: bytes || INK_NATIVE_HISTORY_BYTES};
}

// Keep the first and latest confirmed drawings while the eraser owns this
// queue slot. Intermediate samples never consume undo steps or discard redo.
function inkRememberLiveErase(job, before, after, beforeBytes, afterBytes) {
  var edit = job.eraseEdit;
  if (!edit) edit = job.eraseEdit = {before:inkHistorySnapshot(before, beforeBytes)};
  edit.after = inkHistorySnapshot(after, afterBytes);
}

function inkFinishLiveEraseHistory(ui, job, cancelled, views) {
  var edit = job.eraseEdit;
  if (!edit) return true; // No batch changed the drawing.
  job.eraseEdit = null;
  try {
    if (INK_PANES[ui.surface] !== ui || !inkNativeJobMatches(ui, job, views)) return false;
    var current = inkGetNativeDrawing(job.canvas);
    if (!current || !edit.after.match.containsObject(current)) return false;
    if (cancelled) {
      ui.nativeRevision = null;
      job.canvas.performSelectorWithObject('setDrawing:', edit.before.drawing);
      var restored = inkGetNativeDrawing(job.canvas);
      if (!restored || !edit.before.match.containsObject(restored)) return false;
      inkAdvanceNativeErasers(ui, job, current, edit.before.match);
    } else {
      inkRememberNativeEdit(ui, job, edit.before.drawing, edit.after.drawing,
        edit.before.bytes, edit.after.bytes, views);
    }
    return true;
  } catch (_) { return false; }
}

function inkRememberNativeEdit(ui, job, before, after, beforeBytes, afterBytes, views) {
  if (!ui || INK_PANES[ui.surface] !== ui || !INK_STORE || !before || !after ||
      job.historyGeneration !== (INK_STORE.historyGeneration || 0)) return;
  var history = inkNativeHistoryRecord(ui);
  if (!history || history.blocked || history.target.canvas !== job.canvas ||
      (ui.surface === 'doc' && history.target.stroke.a !== job.stroke.a) ||
      !inkNativeJobMatches(ui, history.target, views) || !history.drawings[history.index].match.containsObject(before)) {
    history = ui.nativeHistory = {store: INK_STORE, generation: job.historyGeneration,
      drawings: [inkHistorySnapshot(before, beforeBytes)], index: 0};
  }
  history.target = {canvas: job.canvas, mapCanvas: job.mapCanvas, mapTarget: job.mapTarget,
    docTarget: job.docTarget, docTransform: job.docTransform, stroke: {a: job.stroke.a}};
  var drawings = history.drawings;
  drawings.splice(history.index + 1);
  drawings.push(inkHistorySnapshot(after, afterBytes));
  var bytes = drawings.reduce(function (sum, snapshot) { return sum + snapshot.bytes; }, 0);
  // Keep the newest edit reversible even when the map alone exceeds the budget.
  while (drawings.length > 2 && (drawings.length > INK_NATIVE_HISTORY_STEPS + 1 || bytes > INK_NATIVE_HISTORY_BYTES))
    bytes -= drawings.shift().bytes;
  history.index = drawings.length - 1;
}

function inkNativeHistoryRecord(ui) {
  var action = ui && ui.nativeHistory;
  if (action && (action.store !== INK_STORE || action.generation !== (INK_STORE.historyGeneration || 0))) {
    ui.nativeHistory = action = null;
  }
  return action;
}

function inkNativeHistoryMatches(ui, action) {
  if (action.blocked || !inkNativeJobMatches(ui, action.target, inkFindViews(ui.addon))) return false;
  var current = inkGetNativeDrawing(action.target.canvas);
  return !!current && action.drawings[action.index].match.containsObject(current);
}

function inkNativeHistoryBusy(ui) {
  return ui && (ui.applyingNativeHistory || ui.nativeEraserGesture || ui.nativeOrder && ui.nativeOrder.length);
}

function inkPeerHasNativeHistory(ui) {
  var peer = ui && INK_PANES[ui.surface === 'map' ? 'doc' : 'map'];
  return peer && peer.topicId === ui.topicId && (inkNativeHistoryBusy(peer) || inkNativeHistoryRecord(peer));
}

function inkNativeHistoryState(ui) {
  if (inkNativeHistoryBusy(ui)) return {canUndo:false, canRedo:false};
  var action = inkNativeHistoryRecord(ui);
  if (!action) return inkPeerHasNativeHistory(ui) ? {canUndo:false, canRedo:false} : null;
  var valid = false;
  try { valid = inkNativeHistoryMatches(ui, action); } catch (_) {}
  return {canUndo:valid && action.index > 0, canRedo:valid && action.index + 1 < action.drawings.length};
}

// null delegates to the ordinary MarginNote history. A blocked or stale
// native action consumes the command so it can't undo an unrelated host edit.
function inkPerformNativeHistory(ui, redo) {
  if (inkNativeHistoryBusy(ui)) return false;
  var action = inkNativeHistoryRecord(ui);
  if (!action) return inkPeerHasNativeHistory(ui) ? false : null;
  var index = action.index + (redo ? 1 : -1), snapshot = action.drawings[index];
  if (!snapshot) return false;
  ui.applyingNativeHistory = true;
  try {
    if (!inkNativeHistoryMatches(ui, action)) return false;
    ui.nativeRevision = null;
    action.blocked = true; // An exception after the setter has an uncertain outcome.
    action.target.canvas.performSelectorWithObject('setDrawing:', snapshot.drawing);
    var actual = inkGetNativeDrawing(action.target.canvas);
    if (!actual || !snapshot.match.containsObject(actual) || INK_PANES[ui.surface] !== ui || ui.nativeHistory !== action)
      return false;
    action.index = index;
    action.blocked = false;
    return true;
  } catch (_) { return false; }
  finally { ui.applyingNativeHistory = false; }
}
