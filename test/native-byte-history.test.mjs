import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

function data(input = '') {
  return {
    buffer:Buffer.from(input), length() { return this.buffer.length; },
    subdataWithRange({location, length}) { return data(this.buffer.subarray(location, location+length)); },
    appendData(d) { this.buffer = Buffer.concat([this.buffer,d.buffer]); },
    isEqualToData(d) { return this.buffer.equals(d.buffer); }
  };
}

function fixture(initial, budget = 1024) {
  const ui = {surface:'map'}, canvas = {native:initial,writes:0,decodes:0}, job = {canvas,stroke:{},historyGeneration:0};
  const w = vm.createContext({
    INK_STORE:{}, INK_PANES:{map:ui}, NSMutableData:{dataWithCapacity:() => data()},
    NSSet:{setWithObject: d => ({containsObject: n => d === n})},
    inkGetNativeDrawing:c => c.native, inkFindViews:() => ({}), inkAdvanceNativeErasers:() => {},
    inkNativeJobMatches:(_u,j) => j.canvas === canvas
  });
  for (const file of ['56-native-transfer.js','58-native-byte-history.js','58-native-history.js'])
    vm.runInContext(readFileSync(new URL('../addon/src/' + file, import.meta.url), 'utf8'),w);
  w.INK_NATIVE_HISTORY_BYTES = budget;
  w.inkCanonicalDrawingFromBytes = d => { canvas.decodes++; return d.buffer.toString(); };
  canvas.performSelectorWithObject = (sel, next) => { assert.equal(sel,'setDrawing:'); canvas.native = next; canvas.writes++; };
  let bytes = data(initial);
  function edit(next, meta, literal, erase = false) {
    const dest = data(next), previous = canvas.native;
    if (meta) meta = {prefix:0,suffix:0,...meta,fullSize:next.length};
    const literals = literal === undefined ? null : data(literal);
    const change = w.inkMakeByteHistory(meta ? bytes : null, dest, meta, literals);
    canvas.native = next;
    if (erase) w.inkRememberLiveErase(job,previous,next,bytes.length(),dest.length(),change,ui);
    else w.inkRememberNativeEdit(ui,job,previous,next,bytes.length(),dest.length(),{},change);
    bytes = dest;
    return change;
  }
  return {w,ui,canvas,job,edit};
}

test('opaque history inverts reordered duplicate copy ranges and drops the layer-size dependency', () => {
  const prefix = 'q'.repeat(4000);
  const f = fixture(prefix+'abcdef', 64);
  const meta = {prefix:prefix.length,copies:[[prefix.length,prefix.length+2,3],[prefix.length+3,prefix.length+1,2]]};
  const next = prefix+'cdebc!';
  const change = f.edit(next,meta,'!');
  assert.equal(change.patch.bytes, 3, 'literal ! and overwritten a,f');
  const history = f.ui.nativeHistory;
  assert.equal(history.steps.length, 1);
  const part = history.steps[0][0];
  assert.equal(part.before, undefined); assert.equal(part.after, undefined);
  assert.equal(part.beforeCanonical, undefined); assert.equal(part.afterCanonical, undefined);
  assert.equal(f.w.inkPerformNativeHistory(f.ui,false),true);
  assert.equal(f.canvas.native,prefix+'abcdef');
  assert.equal(f.ui.nativeRevision.token,null);
  assert.equal(f.ui.nativeRevision.bytes.buffer.toString(),f.canvas.native);
  assert.equal(f.w.inkPerformNativeHistory(f.ui,true),true);
  assert.equal(f.canvas.native,next);
});

test('multiple opaque erase batches merge into one reversible application to the host', () => {
  for (const cancel of [true,false]) {
    const f = fixture('abcd1234efgh');
    f.edit('abcd!23efgh', {prefix:4,suffix:4,copies:[[5,5,2]]}, '!', true);
    f.edit('efghabcd!23.', {copies:[[0,7,4],[4,0,7]]}, '.', true);
    f.edit('efgh?bcd!23.', {prefix:4,suffix:7}, '?', true);
    assert.equal(f.w.inkFinishLiveEraseHistory(f.ui,f.job,cancel,{}),true);
    if (cancel) {
      assert.equal(f.canvas.native,'abcd1234efgh');
      assert.equal(f.canvas.writes,1);
      assert.equal(f.canvas.decodes,1);
      assert.equal(f.ui.nativeHistory,undefined);
      assert.equal(f.ui.nativeRevision.bytes.buffer.toString(),f.canvas.native);
    } else {
      assert.equal(f.ui.nativeHistory.steps[0].length,1);
      assert.equal(f.w.inkPerformNativeHistory(f.ui,false),true);
      assert.equal(f.canvas.native,'abcd1234efgh');
      assert.equal(f.w.inkPerformNativeHistory(f.ui,true),true);
      assert.equal(f.canvas.native,'efgh?bcd!23.');
      assert.equal(f.canvas.decodes,2);
    }
  }
});

test('one oversized cold save can undo/redo, then gives its space to later small warm edits', () => {
  const old = 'x'.repeat(520), cold = old+'7';
  const f = fixture(old,64);
  f.edit(cold,null);
  assert.equal(f.ui.nativeHistory.steps.length,1);
  assert.equal(f.ui.nativeHistory.steps[0][0].after,null);
  assert.equal(f.w.inkPerformNativeHistory(f.ui,false),true);
  assert.equal(f.canvas.native,old);
  assert.equal(f.w.inkPerformNativeHistory(f.ui,true),true);
  assert.equal(f.canvas.native,cold);
  const changed = cold+'8';
  f.edit(changed,{prefix:cold.length},'8');
  assert.equal(f.ui.nativeHistory.steps.length,1);
  assert.equal(f.w.inkPerformNativeHistory(f.ui,false),true);
  assert.equal(f.canvas.native,cold);
  assert.equal(f.w.inkPerformNativeHistory(f.ui,false),false);
});

test('a synced revision during byte reconstruction prevents the setter and preserves iPad ink', () => {
  const f = fixture('abcdef');
  f.edit('abc!ef',{prefix:3,suffix:2},'!');
  f.w.inkCanonicalDrawingFromBytes = d => { f.canvas.native = 'sync'; return d.buffer.toString(); };
  assert.equal(f.w.inkPerformNativeHistory(f.ui,false),false);
  assert.equal(f.canvas.native,'sync');
  assert.equal(f.canvas.writes,0);
  assert.equal(f.ui.nativeHistory.canonical,null);
  assert.equal(f.ui.nativeHistory.steps.length,0);
});

test('a small cold snapshots its revision once and supports redo into a warm chain', () => {
  const f = fixture('abcd',256);
  f.edit('abcQ',null);
  f.edit('abcX',{prefix:3},'X');
  for (const expected of ['abcQ','abcd']) {
    assert.ok(f.w.inkPerformNativeHistory(f.ui,false)); assert.equal(f.canvas.native, expected);
  }
  for (const expected of ['abcQ','abcX']) {
    assert.ok(f.w.inkPerformNativeHistory(f.ui,true)); assert.equal(f.canvas.native, expected);
  }
});
