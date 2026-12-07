// The pen travels as one PKDrawing. All other strokes stay as PencilKit objects
// in MarginNote. Only invoke object-returning selectors through performSelector;
// in particular CGRect and NSUInteger require a typed getter or Foundation boxing.
function inkLocalUnsupported(message) {
  var error = new Error(message);
  error.inkLocalUnsupported = true;
  return error;
}

function inkEditGet(object, key) {
  if (!object) return null;
  var value = object[key];
  if (typeof value === 'function') value = object[key]();
  if (value != null) return value;
  if (typeof object.performSelector === 'function' &&
      (typeof object.respondsToSelector !== 'function' || object.respondsToSelector(key)))
    return object.performSelector(key);
  return null;
}

function inkEditCall(object, key, argument) {
  if (object && typeof object[key] === 'function') return object[key](argument);
  if (object && typeof object.performSelectorWithObject === 'function' &&
      (typeof object.respondsToSelector !== 'function' || object.respondsToSelector(key + ':')))
    return object.performSelectorWithObject(key + ':', argument);
  throw inkLocalUnsupported('MarginNote does not expose PencilKit’s ' + key + ' operation.');
}

function inkEditStrokes(drawing) {
  var list = inkEditGet(drawing, 'strokes');
  if (Array.isArray(list)) return list;
  if (list && typeof list.objectAtIndex === 'function') {
    var count = typeof list.count === 'function' ? list.count() : list.count;
    if (Number.isSafeInteger(count) && count >= 0) {
      var items = new Array(count);
      for (var i = 0; i < count; i++) items[i] = list.objectAtIndex(i);
      return items;
    }
  }
  throw inkLocalUnsupported('MarginNote does not expose native stroke references.');
}

function inkEditCount(drawing) {
  // Ask Foundation to count native references before an NSArray crosses JSB.
  try {
    var n = inkEditCall(drawing, 'valueForKeyPath', 'strokes.@count');
    if (n && typeof n === 'object') n = inkEditGet(n, 'stringValue');
    if (typeof n === 'string' && /^\d+$/.test(n)) n = Number(n);
    if (Number.isSafeInteger(n) && n >= 0) return n;
  } catch (_) {}
  return inkEditStrokes(drawing).length;
}

function inkEditSameStroke(a, b) {
  if (a === b || NSSet.setWithObject(a).containsObject(b)) return true;
  var left = inkEditGet(a, 'strokeID'), right = inkEditGet(b, 'strokeID');
  return !!left && !!right && NSSet.setWithObject(left).containsObject(right);
}

var INK_EDIT_EMPTY_DRAWING = null;
function inkDrawingWithStrokes(live, strokes) {
  if (!INK_EDIT_EMPTY_DRAWING) {
    var cls = typeof PKDrawing !== 'undefined' && PKDrawing;
    if (!cls) cls = inkEditGet(live, 'classForCoder');
    var empty = cls && typeof cls.new === 'function' && cls.new();
    if (!empty) {
      // PKDrawing().dataRepresentation(), in its public PencilKit encoding.
      // Some hosts expose the drawing class only as an opaque object. Decode
      // an empty drawing once with the same checked envelope as bridge results.
      var body = 'd3Jk8AEACAA6DggAEP//////////fxgAQhA4xYGJ61xBeZMJq57npShs';
      empty = inkUnarchivePencilDrawing(inkDrawingXMLData(INK_DRAWING_XML_START + body + INK_DRAWING_XML_END), live);
    }
    if (!inkIsPencilDrawing(empty) || inkEditCount(empty) !== 0)
      throw inkLocalUnsupported('Unable to create an empty native drawing in MarginNote.');
    INK_EDIT_EMPTY_DRAWING = empty;
  }
  if (!strokes.length) return INK_EDIT_EMPTY_DRAWING;
  var drawing = inkEditCall(INK_EDIT_EMPTY_DRAWING, 'drawingByAppendingStrokes', strokes);
  if (!inkIsPencilDrawing(drawing) || inkEditCount(drawing) !== strokes.length)
    throw inkLocalUnsupported('MarginNote could not compose the native stroke references.');
  return drawing;
}

function inkLocalAppend(drawing, addition) {
  var added = inkEditStrokes(addition);
  if (added.length !== 1) throw new Error('Expected one positioned native pen stroke.');
  var count = inkEditCount(drawing);
  var next = inkEditCall(drawing, 'drawingByAppendingDrawing', addition);
  if (!inkIsPencilDrawing(next) || inkEditCount(next) !== count + 1)
    throw inkLocalUnsupported('MarginNote could not append the native stroke.');
  return {drawing:next, delta:{beforeCount:count, afterCount:count + 1,
    splices:[{index:count, before:[], after:added}]}};
}

function inkStrokeRenderBounds(stroke) {
  var rect = stroke.renderBounds;
  if (typeof rect === 'function') rect = stroke.renderBounds();
  if (!rect || (rect.x == null && !rect.origin)) {
    // KVC boxes CGRect in an NSValue. Generic performSelector('renderBounds')
    // would read the struct as an Objective-C object.
    var value = rect || inkEditCall(stroke, 'valueForKey', 'renderBounds');
    if (value) {
      rect = value.CGRectValue || value.rectValue;
      if (typeof rect === 'function') rect = value.CGRectValue ? value.CGRectValue() : value.rectValue();
      if (!rect) {
        var description = typeof value === 'string' ? value : inkEditGet(value, 'description');
        var match = /^(?:NS(?:CG)?Rect:\s*)?\{\{\s*([^,{}]+),\s*([^,{}]+)\},\s*\{\s*([^,{}]+),\s*([^,{}]+)\}\}$/.exec(String(description));
        if (match) rect = {x:Number(match[1]), y:Number(match[2]), width:Number(match[3]), height:Number(match[4])};
      }
    }
  }
  if (rect && rect.origin && rect.size)
    rect = {x:rect.origin.x, y:rect.origin.y, width:rect.size.width, height:rect.size.height};
  if (!rect || ![rect.x,rect.y,rect.width,rect.height].every(Number.isFinite) || rect.width < 0 || rect.height < 0)
    throw inkLocalUnsupported('MarginNote does not expose the bounds of this native stroke.');
  return [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height];
}

// A sparse grid indexes the latest live drawing, with separate handling for
// long strokes that span many cells. Keeping the live stroke reference lets
// subsequent candidate uploads avoid bridging a whole NSArray back to JS.
function inkVisitStrokeCells(bounds, visit) {
  var left = Math.floor(bounds[0] / 256), top = Math.floor(bounds[1] / 256);
  var right = Math.floor(bounds[2] / 256), bottom = Math.floor(bounds[3] / 256);
  if (![left,top,right,bottom].every(Number.isSafeInteger) || (right-left+1)*(bottom-top+1) > 64) return false;
  for (var x = left; x <= right; x++)
    for (var y = top; y <= bottom; y++) visit(x + ',' + y);
  return true;
}

function inkAddIndexEntry(index, stroke, position) {
  var entry = {bounds:inkStrokeRenderBounds(stroke), position:position, stroke:stroke};
  if (!inkVisitStrokeCells(entry.bounds, function (key) {
    var bucket = index.cells.get(key);
    if (!bucket) index.cells.set(key, bucket = new Set());
    bucket.add(entry);
  })) index.wide.add(entry);
  return entry;
}

function inkDropIndexEntry(index, entry) {
  if (!inkVisitStrokeCells(entry.bounds, function (key) {
    var bucket = index.cells.get(key);
    bucket.delete(entry);
    if (!bucket.size) index.cells.delete(key);
  })) index.wide.delete(entry);
}

function inkLocalEraseCandidates(ui, drawing, eraser, scanBudget) {
  var index = ui.nativeStrokeIndex;
  if (!index || !index.match.containsObject(drawing)) {
    index = {cells:new Map(), wide:new Set(), order:[], match:NSSet.setWithObject(drawing)};
    if (scanBudget != null && inkEditCount(drawing) > scanBudget) return null;
    var strokes = inkEditStrokes(drawing);
    for (var i = 0; i < strokes.length; i++) index.order.push(inkAddIndexEntry(index, strokes[i], i));
    ui.nativeStrokeIndex = index;
  }
  var p = eraser.pts, r = eraser.radius;
  if (!Array.isArray(p) || !p.length || p.length % 2 || !p.every(Number.isFinite) || !Number.isFinite(r) || r <= 0)
    throw new Error('Invalid native eraser sweep.');
  var area = [Infinity, Infinity, -Infinity, -Infinity];
  for (var j = 0; j < p.length; j += 2) {
    area[0] = Math.min(area[0], p[j]-r); area[2] = Math.max(area[2], p[j]+r);
    area[1] = Math.min(area[1], p[j+1]-r); area[3] = Math.max(area[3], p[j+1]+r);
  }
  var hit = new Set(), visited = 0, budgetExceeded = {};
  function consider(entry) {
    if (scanBudget != null && ++visited > scanBudget) throw budgetExceeded;
    var b = entry.bounds;
    if (b[0] <= area[2] && b[2] >= area[0] && b[1] <= area[3] && b[3] >= area[1]) hit.add(entry.position);
  }
  try {
    if (inkVisitStrokeCells(area, function (key) {
      var bucket = index.cells.get(key);
      if (bucket) bucket.forEach(consider);
    })) index.wide.forEach(consider);
    else index.order.forEach(consider);
  } catch (e) {
    if (e === budgetExceeded) return null;
    throw e;
  }
  return {indices:Array.from(hit).sort(function(a,b) { return a-b; })};
}

// Only advance an index through edits that the live canvas has confirmed. An
// outside change or a host without accessible geometry triggers a lazy rebuild.
function inkUpdateStrokeIndex(ui, before, next, delta) {
  var index = ui.nativeStrokeIndex;
  if (!index) return;
  try {
    if (!index.match.containsObject(before) || index.order.length !== delta.beforeCount) {
      ui.nativeStrokeIndex = null;
      return;
    }
    var order = index.order, edits = delta.splices;
    if (edits.length === 1 && edits[0].index === order.length && !edits[0].before.length) {
      edits[0].after.forEach(function (stroke) { order.push(inkAddIndexEntry(index, stroke, order.length)); });
    } else {
      var start = 0, revised = [];
      edits.forEach(function (edit) {
        while (start < edit.index) revised.push(order[start++]);
        edit.before.forEach(function () { inkDropIndexEntry(index, order[start++]); });
        edit.after.forEach(function (stroke) { revised.push(inkAddIndexEntry(index, stroke, revised.length)); });
      });
      while (start < order.length) revised.push(order[start++]);
      for (var j = edits[0].index; j < revised.length; j++) revised[j].position = j;
      index.order = revised;
    }
    if (index.order.length !== delta.afterCount) throw new Error('Native index count changed.');
    index.match = NSSet.setWithObject(next);
  } catch (_) { ui.nativeStrokeIndex = null; }
}

function inkLocalCandidateDrawing(drawing, indices, ui) {
  var index = ui && ui.nativeStrokeIndex;
  var order = index && index.match.containsObject(drawing) ? index.order : null;
  var strokes = order ? null : inkEditStrokes(drawing);
  var count = order ? order.length : strokes.length;
  return inkDrawingWithStrokes(drawing, indices.map(function (position, i) {
    if (!Number.isSafeInteger(position) || position < 0 || position >= count || (i && position <= indices[i-1]))
      throw new Error('Invalid native eraser candidate order.');
    return order ? order[position].stroke : strokes[position];
  }));
}

function inkApplyStrokeDelta(drawing, delta, redo, original) {
  if (!original) original = inkEditStrokes(drawing);
  var revised = [], offset = 0, cursor = 0;
  if (original.length !== (redo ? delta.beforeCount : delta.afterCount)) throw new Error('Native drawing changed.');
  delta.splices.forEach(function (edit) {
    var at = edit.index + (redo ? 0 : offset);
    var remove = redo ? edit.before : edit.after, insert = redo ? edit.after : edit.before;
    if (!Number.isSafeInteger(at) || at < cursor || at + remove.length > original.length)
      throw new Error('Invalid native stroke position.');
    while (cursor < at) revised.push(original[cursor++]);
    for (var j = 0; j < remove.length; j++)
      if (!inkEditSameStroke(original[cursor++], remove[j])) throw new Error('Native stroke changed.');
    for (var k = 0; k < insert.length; k++) revised.push(insert[k]);
    offset += edit.after.length - edit.before.length;
  });
  while (cursor < original.length) revised.push(original[cursor++]);
  if (revised.length !== (redo ? delta.afterCount : delta.beforeCount)) throw new Error('Invalid native stroke count.');
  return inkDrawingWithStrokes(drawing, revised);
}

function inkLocalEraseResult(drawing, candidates, fragments, counts) {
  var original = inkEditStrokes(drawing);
  var parts = fragments ? inkEditStrokes(fragments) : [], indices = candidates.indices;
  if (!Array.isArray(counts) || counts.length !== indices.length) throw new Error('Invalid native eraser result.');
  var splices = [], offset = 0;
  for (var i = 0; i < counts.length; i++) {
    var count = counts[i], index = indices[i];
    if (!Number.isSafeInteger(index) || index < 0 || index >= original.length || (i && index <= indices[i-1]) ||
        !Number.isSafeInteger(count) || count < -1 || offset + count > parts.length)
      throw new Error('Invalid native eraser replacement.');
    if (count < 0) continue;
    splices.push({index:index, before:[original[index]], after:parts.slice(offset, offset+count)});
    offset += count;
  }
  if (offset !== parts.length || !splices.length) throw new Error('Incomplete native eraser result.');
  var delta = {splices:splices, beforeCount:original.length, afterCount:original.length - splices.length + parts.length};
  return {drawing:inkApplyStrokeDelta(drawing, delta, true, original), delta:delta};
}
