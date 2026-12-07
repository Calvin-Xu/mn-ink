import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

function fixture(strokes) {
  const make = list => ({
    strokes:list,
    drawingByAppendingStrokes: value => make(list.concat(value))
  });
  const canvas = {
    drawing:make(strokes), writes:0,
    performSelectorWithObject(key, drawing) {
      assert.equal(key, 'setDrawing:');
      this.writes++;
      this.drawing = drawing;
    }
  };
  const ui = {surface:'map', topicId:1};
  const w = vm.createContext({
    INK_PANES:{map:ui}, INK_STORE:{}, PKDrawing:{new: () => make([])},
    inkIsPencilDrawing: d => Array.isArray(d.strokes),
    inkFindViews: () => ({}), inkNativeJobMatches: (_ui, target) => target.canvas === canvas,
    inkGetNativeDrawing: c => c.drawing, inkAdvanceNativeErasers: () => {},
    // Distinct native drawing wrappers can denote the same ordered strokes.
    NSSet:{setWithObject: obj => ({containsObject: other => obj === other ||
      (!!obj.strokes && !!other?.strokes && obj.strokes.length === other.strokes.length &&
      obj.strokes.every((stroke, i) => stroke === other.strokes[i]))})}
  });
  for (const name of ['54-native-edits.js', '58-native-history.js'])
    vm.runInContext(readFileSync(new URL('../addon/src/' + name, import.meta.url), 'utf8'), w);
  const job = {canvas, stroke:{}, historyGeneration:0};
  function commit(splices, erase = false, cost = 80) {
    const before = canvas.drawing, beforeCount = before.strokes.length;
    const delta = {splices, beforeCount, afterCount:beforeCount +
      splices.reduce((n, s) => n + s.after.length - s.before.length, 0)};
    const after = w.inkApplyStrokeDelta(before, delta, true);
    canvas.drawing = after;
    if (erase) w.inkRememberLiveErase(job, before, after, 0, cost, delta, ui);
    else w.inkRememberNativeEdit(ui, job, before, after, 0, cost, {}, delta);
    return delta;
  }
  return {w, ui, job, canvas, make, commit};
}

function splice(index, before = [], after = []) { return {index, before, after}; }

test('a long sparse eraser gesture retains only the original and surviving fragments', () => {
  const old = Array.from({length:10000}, (_, id) => ({id}));
  const {w, canvas, ui, job, commit} = fixture(old);
  const a = {id:'a'}, b = {id:'b'}, c = {id:'c'}, d = {id:'d'};
  commit([splice(2, [old[2]], [a,b]), splice(9000, [old[9000]])], true);
  commit([splice(3, [b], [c,d])], true);
  commit([splice(2, [a]), splice(4, [d])], true);
  const latest = Array.from(canvas.drawing.strokes);
  assert.ok(w.inkFinishLiveEraseHistory(ui, job, false, {}));
  const parts = ui.nativeHistory.steps[0];
  assert.equal(parts.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(parts[0].delta.splices)),
    [splice(2, [old[2]], [c]), splice(9000, [old[9000]])]);
  assert.equal(w.inkPerformNativeHistory(ui, false), true);
  assert.deepEqual(Array.from(canvas.drawing.strokes), old);
  assert.equal(w.inkPerformNativeHistory(ui, true), true);
  assert.deepEqual(Array.from(canvas.drawing.strokes), latest);
  assert.equal(canvas.writes, 2);
});

test('cancelling grouped edits restores the previous redo branch and refuses a concurrent stock edit', () => {
  for (const sync of [false, true]) {
    const a = {}, b = {}, c = {}, d = {};
    const {w, ui, canvas, job, commit, make} = fixture([a,b]);
    commit([splice(2, [], [c])]);
    assert.ok(w.inkPerformNativeHistory(ui, false));
    commit([splice(0,[a],[d])], true);
    commit([splice(0,[d])], true);
    if (sync) canvas.drawing = make([c,b]);
    assert.equal(w.inkFinishLiveEraseHistory(ui, job, true, {}), !sync);
    assert.deepEqual(Array.from(canvas.drawing.strokes), sync ? [c,b] : [a,b]);
    assert.equal(w.inkPerformNativeHistory(ui, true), !sync);
    assert.deepEqual(Array.from(canvas.drawing.strokes), sync ? [c,b] : [a,b,c]);
  }
});

test('delta Undo checks for a synced edit again after applying strokes in memory', () => {
  const a = {}, b = {}, synced = {};
  const {w, ui, canvas, make, commit} = fixture([a]);
  commit([splice(1, [], [b])]);
  const nativeApply = w.inkApplyStrokeDelta;
  w.inkApplyStrokeDelta = (...args) => {
    const next = nativeApply(...args);
    canvas.drawing = make([synced]);
    return next;
  };
  assert.equal(w.inkPerformNativeHistory(ui, false), false);
  assert.equal(canvas.writes, 0);
  assert.equal(canvas.drawing.strokes[0], synced);
});

test('delta undo budget charges edit bytes independently of original layer size', () => {
  const old = Array.from({length:20000}, (_, id) => ({id}));
  const {w, ui, canvas, commit} = fixture(old);
  w.INK_NATIVE_HISTORY_BYTES = 200;
  for (let k = 0; k < 3; k++) commit([splice(old.length+k, [], [{k}])]);
  assert.equal(ui.nativeHistory.steps.length, 2);
  for (let k = 0; k < 2; k++) assert.ok(w.inkPerformNativeHistory(ui, false));
  assert.equal(w.inkPerformNativeHistory(ui, false), false);
  assert.equal(canvas.drawing.strokes.length, old.length + 1);
  assert.ok(old.every((x, i) => canvas.drawing.strokes[i] === x));
});

test('a snapshot fallback and a small delta can share the same undo chain', () => {
  const a = {}, b = {}, c = {};
  const {w, canvas, ui, job, make, commit} = fixture([a]);
  commit([splice(1, [], [b])]);
  const before = canvas.drawing;
  canvas.drawing = make([b]);
  w.inkRememberNativeEdit(ui, job, before, canvas.drawing, 128, 64, {});
  commit([splice(0, [], [c])]);
  for (const expected of [[b],[a,b],[a]]) {
    assert.ok(w.inkPerformNativeHistory(ui, false));
    assert.deepEqual(Array.from(canvas.drawing.strokes), expected);
  }
  for (const expected of [[a,b],[b],[c,b]]) {
    assert.ok(w.inkPerformNativeHistory(ui, true));
    assert.deepEqual(Array.from(canvas.drawing.strokes), expected);
  }
});
