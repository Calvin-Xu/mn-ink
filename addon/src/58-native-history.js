// History keeps a single equality guard for the current canvas revision.
// Delta steps own just the changed PKStrokes and their positions. A legacy
// whole-drawing transfer can still contribute a reversible snapshot step.
var INK_NATIVE_HISTORY_STEPS = 20;
var INK_NATIVE_HISTORY_BYTES = 32 * 1024 * 1024;

// Compose edits in stroke coordinates. Retained ranges are lengths, so a
// gesture touching two distant strokes never copies the ink between them.
function inkHistoryOps(delta) {
  var ops = [], index = 0;
  function add(type, count, strokes) {
    if (count) ops.push({type:type, count:count, strokes:strokes, offset:0});
  }
  delta.splices.forEach(function (s) {
    add('keep', s.index - index);
    add('remove', s.before.length, s.before);
    add('add', s.after.length, s.after);
    index = s.index + s.before.length;
  });
  add('keep', delta.beforeCount - index);
  return ops;
}

function inkComposeStrokeDeltas(first, second) {
  if (first.afterCount !== second.beforeCount) throw new Error('Native history edits do not join.');
  var a = inkHistoryOps(first), b = inkHistoryOps(second), i = 0, j = 0;
  var splices = [], at = 0, splice = null;
  function emit(type, op, n) {
    if (type === 'keep') {
      splice = null;
      at += n;
      return;
    }
    if (!splice) {
      splice = {index:at, before:[], after:[]};
      splices.push(splice);
    }
    var list = type === 'remove' ? splice.before : splice.after;
    for (var k = 0; k < n; k++) list.push(op.strokes[op.offset + k]);
    if (type === 'remove') at += n;
  }
  while (i < a.length || j < b.length) {
    var l = a[i], r = b[j];
    if (l && l.type === 'remove') {
      emit('remove', l, l.count);
      i++;
    } else if (r && r.type === 'add') {
      emit('add', r, r.count);
      j++;
    } else {
      if (!l || !r) throw new Error('Incomplete native history edit.');
      var n = Math.min(l.count, r.count);
      if (l.type === 'keep') emit(r.type, r, n);
      else if (r.type === 'keep') emit('add', l, n);
      // Ink added by the first edit and removed by the second cancels out.
      l.offset += n; l.count -= n;
      r.offset += n; r.count -= n;
      if (!l.count) i++;
      if (!r.count) j++;
    }
  }
  return {beforeCount:first.beforeCount, afterCount:second.afterCount, splices:splices};
}

function inkHistoryByteChange(delta) {
  return delta && delta.codec === 'bytes';
}

function inkAnchorHistoryParts(last, first, canonical) {
  if (!last || !first || !canonical) return;
  if (!last.bytePatch && first.bytePatch) last.afterCanonical = canonical;
  if (last.bytePatch && !first.bytePatch) first.beforeCanonical = canonical;
}

function inkJoinHistoryParts(left, right) {
  if (right.bytePatch) {
    var patch = inkComposeBytePatches(left.bytePatch, right.bytePatch);
    return {bytePatch:patch, runs:left.runs + right.runs, bytes:patch.bytes};
  }
  return {delta:inkComposeStrokeDeltas(left.delta,right.delta), runs:left.runs + right.runs,
    bytes:left.bytes + right.bytes};
}

function inkAddHistoryPart(parts, before, after, beforeBytes, afterBytes, delta, priorCanonical) {
  var last = parts[parts.length - 1], byteChange = inkHistoryByteChange(delta);
  if (last && last.bytePatch && byteChange && delta.patch && !inkHistorySameBytes(priorCanonical,delta.base)) {
    // A logically equal PencilKit drawing can have a different serialized
    // representation. Copy offsets belong to one specific byte revision.
    delta = {codec:'bytes', next:delta.next};
  }
  if (!delta || (byteChange && !delta.patch)) {
    if (last && !last.delta && !last.bytePatch) {
      last.after = byteChange ? null : after;
      last.afterBytes = afterBytes || INK_NATIVE_HISTORY_BYTES;
    } else {
      var beforeCanonical = byteChange && (delta.base || priorCanonical);
      // The first opaque-host write can arrive before any canonical base is
      // cached. Keep its native original for Undo, and reuse the canonical
      // result for Redo instead of retaining a second native result drawing.
      var snapshot = {before:beforeCanonical ? null : before, after:byteChange ? null : after,
        beforeBytes:beforeBytes || INK_NATIVE_HISTORY_BYTES, afterBytes:afterBytes || INK_NATIVE_HISTORY_BYTES};
      if (beforeCanonical) snapshot.beforeCanonical = beforeCanonical;
      inkAnchorHistoryParts(last, snapshot, priorCanonical);
      parts.push(snapshot);
      last = snapshot;
    }
    last.afterCanonical = byteChange ? delta.next : null;
    return;
  }
  // Equal-size runs merge first. Repeated cuts to one masked stroke drop the
  // intermediate versions, and a long sweep avoids quadratic composition.
  var part = byteChange ? {bytePatch:delta.patch, runs:1, bytes:delta.patch.bytes} :
    {delta:delta, runs:1, bytes:(beforeBytes || 0) + (afterBytes || 0)};
  inkAnchorHistoryParts(last, part, byteChange ? delta.base : priorCanonical);
  while (last && !!last.bytePatch === !!part.bytePatch && !!last.delta === !!part.delta && last.runs === part.runs) {
    var firstAnchor = last.beforeCanonical;
    part = inkJoinHistoryParts(last,part);
    if (firstAnchor) part.beforeCanonical = firstAnchor;
    parts.pop();
    last = parts[parts.length - 1];
  }
  parts.push(part);
}

function inkFinishHistoryParts(parts) {
  var result = [];
  parts.forEach(function (part) {
    var last = result[result.length - 1];
    if (last && ((part.delta && last.delta) || (part.bytePatch && last.bytePatch))) {
      var joined = inkJoinHistoryParts(last,part);
      joined.beforeCanonical = last.beforeCanonical;
      joined.afterCanonical = part.afterCanonical;
      result[result.length - 1] = joined;
    } else result.push(part);
  });
  return result.filter(function (part) { return !part.delta || part.delta.splices.length; });
}

function inkApplyHistoryParts(drawing, parts, redo, canonical) {
  for (var i = 0; i < parts.length; i++) {
    var part = parts[redo ? i : parts.length - 1 - i];
    if (part.bytePatch) {
      var script = redo ? part.bytePatch.forward : part.bytePatch.reverse;
      if (!canonical || inkHistoryByteLength(canonical) !== script.baseSize)
        throw new Error('Native byte history revision unavailable.');
      canonical = inkRebuildCanonicalBytes(canonical, script.literals, script.meta);
      drawing = inkCanonicalDrawingFromBytes(canonical, drawing);
    } else {
      canonical = (redo ? part.afterCanonical : part.beforeCanonical) || null;
      if (part.delta) drawing = inkApplyStrokeDelta(drawing, part.delta, redo);
      else drawing = (redo ? part.after : part.before) || inkCanonicalDrawingFromBytes(canonical, drawing);
    }
  }
  return {drawing:drawing,canonical:canonical};
}

function inkHistoryPredecessor(ui, job, before, views) {
  var history = inkNativeHistoryRecord(ui);
  if (!history || history.blocked || history.target.canvas !== job.canvas ||
      (ui.surface === 'doc' && history.target.stroke.a !== job.stroke.a) ||
      !inkNativeJobMatches(ui, history.target, views) || !history.match.containsObject(before)) return null;
  return history;
}

function inkRememberLiveErase(job, before, after, beforeBytes, afterBytes, delta, ui) {
  var edit = job.eraseEdit;
  if (!edit) {
    ui = ui || INK_PANES[job.docTarget ? 'doc' : 'map'];
    var previous = ui && inkHistoryPredecessor(ui, job, before, inkFindViews(ui.addon));
    var previousBytes = previous && previous.canonical;
    // An in-process edit next to an opaque byte-edit chain needs an anchor only
    // at the format transition. Ordinary byte gestures never retain the base.
    var base = inkHistoryByteChange(delta) && delta.base || previousBytes;
    var priorStep = previous && previous.steps[previous.index-1], priorPart = priorStep && priorStep[priorStep.length-1];
    edit = job.eraseEdit = {parts:[], previous:previous, canonical:previousBytes,
      firstCanonical:priorPart ? base : null};
  }
  inkAddHistoryPart(edit.parts, before, after, beforeBytes, afterBytes, delta, edit.canonical);
  edit.canonical = inkHistoryByteChange(delta) ? delta.next : null;
  edit.match = NSSet.setWithObject(after);
}

function inkHistoryCanvas(ui, target, match) {
  if (INK_PANES[ui.surface] !== ui || !inkNativeJobMatches(ui, target, inkFindViews(ui.addon))) return null;
  var current = inkGetNativeDrawing(target.canvas);
  return current && match.containsObject(current) ? current : null;
}

function inkHistorySeedRevision(ui, canvas, expected, bytes) {
  if (bytes) ui.nativeRevision = {token:null, canvas:canvas, drawing:expected,
    size:inkHistoryByteLength(bytes), bytes:bytes};
}

function inkFinishLiveEraseHistory(ui, job, cancelled, views) {
  var edit = job.eraseEdit;
  if (!edit) return true;
  job.eraseEdit = null;
  try {
    var current = inkHistoryCanvas(ui, job, edit.match);
    if (!current) return false;
    var parts = inkFinishHistoryParts(edit.parts);
    if (!parts.length) {
      if (edit.previous && ui.nativeHistory === edit.previous) edit.previous.match = edit.match;
      return true;
    }
    if (cancelled) {
      var restored = inkApplyHistoryParts(current, parts, false, edit.canonical);
      var expected = NSSet.setWithObject(restored.drawing);
      if (!inkHistoryCanvas(ui, job, edit.match)) return false;
      ui.nativeRevision = null;
      ui.nativeStrokeIndex = null;
      job.canvas.performSelectorWithObject('setDrawing:', restored.drawing);
      if (!inkHistoryCanvas(ui, job, expected)) return false;
      inkAdvanceNativeErasers(ui, job, current, expected);
      inkHistorySeedRevision(ui, job.canvas, expected, restored.canonical);
      if (edit.previous && ui.nativeHistory === edit.previous) {
        edit.previous.match = expected;
        edit.previous.canonical = restored.canonical;
      }
    } else inkRecordHistoryStep(ui, job, parts, edit.match, edit.previous, edit.firstCanonical, edit.canonical);
    return true;
  } catch (_) { return false; }
}

function inkRememberNativeEdit(ui, job, before, after, beforeBytes, afterBytes, views, delta) {
  var previous = inkHistoryPredecessor(ui, job, before, views), parts = [];
  var canonical = previous && previous.canonical;
  inkAddHistoryPart(parts, before, after, beforeBytes, afterBytes, delta, canonical);
  inkRecordHistoryStep(ui, job, parts, NSSet.setWithObject(after), previous,
    inkHistoryByteChange(delta) && delta.base || canonical, inkHistoryByteChange(delta) ? delta.next : null);
}

function inkRecordHistoryStep(ui, job, parts, match, history, beforeCanonical, afterCanonical) {
  if (!ui || INK_PANES[ui.surface] !== ui || !INK_STORE ||
      job.historyGeneration !== (INK_STORE.historyGeneration || 0)) return;
  if (!history || history !== inkNativeHistoryRecord(ui)) {
    history = ui.nativeHistory = {store:INK_STORE, generation:job.historyGeneration, steps:[], index:0};
  }
  history.target = {canvas:job.canvas, mapCanvas:job.mapCanvas, mapTarget:job.mapTarget,
    docTarget:job.docTarget, docTransform:job.docTransform, stroke:{a:job.stroke.a}};
  history.match = match;
  history.steps.splice(history.index);
  var lastStep = history.steps[history.steps.length-1], prior = lastStep && lastStep[lastStep.length-1];
  if (prior && prior.bytePatch && parts[0].bytePatch && !inkHistorySameBytes(history.canonical,beforeCanonical)) {
    history.steps = [];
  } else inkAnchorHistoryParts(prior,parts[0],beforeCanonical);
  history.steps.push(parts);
  history.canonical = afterCanonical || null;
  function cost(steps) {
    var bytes = 0, last = null;
    steps.forEach(function (step) {
      step.forEach(function (part) {
        if (part.delta || part.bytePatch) bytes += part.bytes;
        else {
          if (part.before && last && last.after) {
            part.before = last.after;
            part.beforeBytes = last.afterBytes;
          } else if (part.before) bytes += part.beforeBytes;
          if (part.after) bytes += part.afterBytes;
        }
        if (part.beforeCanonical) bytes += inkHistoryByteLength(part.beforeCanonical);
        if (part.afterCanonical) bytes += inkHistoryByteLength(part.afterCanonical);
        last = part;
      });
    });
    return bytes;
  }
  while (history.steps.length > 1 &&
      (history.steps.length > INK_NATIVE_HISTORY_STEPS || cost(history.steps) > INK_NATIVE_HISTORY_BYTES)) {
    history.steps.shift();
  }
  // Always keep the latest confirmed edit reversible. An oversized cold step
  // is evicted on the next commit under the shared history budget.
  history.index = history.steps.length;
}

function inkNativeHistoryRecord(ui) {
  var action = ui && ui.nativeHistory;
  if (action && (!INK_STORE || !Array.isArray(action.steps) || action.store !== INK_STORE ||
      action.generation !== (INK_STORE.historyGeneration || 0))) {
    ui.nativeHistory = action = null;
  }
  return action;
}

function inkDiscardNativeHistory(action) {
  action.blocked = true;
  action.steps = [];
  action.index = 0;
  action.match = action.canonical = null;
}

function inkCurrentNativeHistory(ui, action) {
  if (action.blocked || INK_PANES[ui.surface] !== ui ||
      !inkNativeJobMatches(ui, action.target, inkFindViews(ui.addon))) return null;
  var current = inkGetNativeDrawing(action.target.canvas);
  if (!current) return null;
  if (action.match.containsObject(current)) return current;
  // An external edit on the same verified target supersedes all older steps.
  // Release cached bytes and native objects as soon as this is observable.
  inkDiscardNativeHistory(action);
  var revision = ui.nativeRevision;
  if (revision && revision.canvas === action.target.canvas && !revision.drawing.containsObject(current))
    ui.nativeRevision = null;
  if (ui.nativeStrokeIndex && !ui.nativeStrokeIndex.match.containsObject(current)) ui.nativeStrokeIndex = null;
  return null;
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
  try { valid = !!inkCurrentNativeHistory(ui,action); } catch (_) {}
  return {canUndo:valid && action.index > 0, canRedo:valid && action.index < action.steps.length};
}

function inkPerformNativeHistory(ui, redo) {
  if (inkNativeHistoryBusy(ui)) return false;
  var action = inkNativeHistoryRecord(ui);
  if (!action) return inkPeerHasNativeHistory(ui) ? false : null;
  var parts = action.steps[redo ? action.index : action.index - 1];
  if (!parts || action.blocked) return false;
  ui.applyingNativeHistory = true;
  try {
    var current = inkCurrentNativeHistory(ui,action);
    if (!current) return false;
    var next = inkApplyHistoryParts(current, parts, redo, action.canonical);
    var expected = NSSet.setWithObject(next.drawing);
    if (!inkCurrentNativeHistory(ui,action) || inkNativeHistoryRecord(ui) !== action) return false;
    ui.nativeRevision = null;
    ui.nativeStrokeIndex = null;
    action.blocked = true; // An exception after the setter has an uncertain outcome.
    action.target.canvas.performSelectorWithObject('setDrawing:', next.drawing);
    if (!inkHistoryCanvas(ui, action.target, expected) || inkNativeHistoryRecord(ui) !== action) return false;
    action.match = expected;
    action.canonical = next.canonical;
    inkHistorySeedRevision(ui, action.target.canvas, expected, next.canonical);
    action.index += redo ? 1 : -1;
    action.blocked = false;
    return true;
  } catch (_) { return false; }
  finally {
    if (action.blocked) inkDiscardNativeHistory(action);
    ui.applyingNativeHistory = false;
  }
}
