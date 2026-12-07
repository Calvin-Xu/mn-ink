import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

function fixture() {
  const reads = {strokeLists:0, bounds:0};
  class Drawing {
    constructor(strokes = []) { this.items = strokes; }
    performSelector(key) {
      if (key === 'strokes') { reads.strokeLists++; return this.items; }
      throw new Error('Unexpected native getter ' + key);
    }
    performSelectorWithObject(key, value) {
      if (key === 'valueForKeyPath:' && value === 'strokes.@count') return {stringValue:() => String(this.items.length)};
      if (key === 'drawingByAppendingDrawing:') return new Drawing(this.items.concat(value.items));
      if (key === 'drawingByAppendingStrokes:') return new Drawing(this.items.concat(value));
      throw new Error('Unexpected native edit ' + key);
    }
    get dataRepresentation() { throw new Error('Attempted to serialize the native layer'); }
  }
  const env = vm.createContext({
    inkIsPencilDrawing:d => d instanceof Drawing,
    PKDrawing:{new:() => new Drawing()},
    NSSet:{setWithObject:a => ({containsObject:b => a === b})}
  });
  vm.runInContext(readFileSync(new URL('../addon/src/54-native-edits.js', import.meta.url), 'utf8'), env);
  function stroke(id, x, y = 20, width = 10) {
    return {strokeID:id, performSelectorWithObject(key, field) {
      assert.equal(key, 'valueForKey:');
      assert.equal(field, 'renderBounds');
      reads.bounds++;
      return {performSelector:key => {
        assert.equal(key, 'description');
        return 'NSRect: {{' + x + ', ' + y + '}, {' + width + ', 10}}';
      }};
    }};
  }
  return {env, Drawing, stroke, reads, sweep:(x, y = 20) => ({pts:[x,y,x+2,y],radius:2})};
}

test('appending one stroke never enumerates or serializes the base even for a dense layer', () => {
  const {env, Drawing, stroke, reads} = fixture();
  const originals = Array.from({length:10000}, (_,i) => stroke(i+1,i));
  const base = new Drawing(originals), addition = new Drawing([stroke(10001,20)]);
  const {drawing, delta} = env.inkLocalAppend(base, addition);
  assert.equal(reads.strokeLists, 1); // Only the one-stroke drawing supplied by the bridge.
  assert.equal(reads.bounds, 0);
  assert.deepEqual(drawing.items, originals.concat(addition.items));
  assert.equal(delta.beforeCount, 10000);
  assert.equal(delta.splices[0].index, 10000);
  assert.deepEqual(Array.from(delta.splices[0].after), addition.items);
  assert.deepEqual(env.inkApplyStrokeDelta(drawing,delta,false).items, originals);
});

test('spatial index survives own edits including split masks, removal and insertion in z-order', () => {
  const {env, Drawing, stroke, reads, sweep} = fixture(), ui = {};
  const a = stroke('a',0), b = stroke('b',1024), c = stroke('c',1025), d = stroke('d',2000);
  const base = new Drawing([a,b,c,d]);
  const select = (drawing,x) => Array.from(env.inkLocalEraseCandidates(ui,drawing,sweep(x)).indices);
  assert.deepEqual(select(base,1026), [1,2]); assert.equal(reads.bounds,4);
  assert.deepEqual(select(base,4000), []); assert.equal(reads.bounds,4);
  assert.deepEqual(env.inkLocalCandidateDrawing(base,[1,2]).items,[b,c]);
  const p = stroke('fragment1',1024), q = stroke('fragment2',1220);
  const {drawing,delta} = env.inkLocalEraseResult(base,{indices:[1,2]},new Drawing([p,q]),[2,0]);
  assert.deepEqual(drawing.items,[a,p,q,d]);
  env.inkUpdateStrokeIndex(ui,base,drawing,delta);
  assert.deepEqual(select(drawing,1026), [1]); assert.deepEqual(select(drawing,1221), [2]);
  assert.equal(reads.bounds,6); // No geometry reread for untouched ink.
  const extra = stroke('new',1027);
  const appended = env.inkLocalAppend(drawing,new Drawing([extra]));
  env.inkUpdateStrokeIndex(ui,drawing,appended.drawing,appended.delta);
  assert.deepEqual(select(appended.drawing,1027),[1,4]); assert.equal(reads.bounds,7);
  assert.deepEqual(env.inkApplyStrokeDelta(drawing,delta,false).items,[a,b,c,d]);
  assert.deepEqual(env.inkApplyStrokeDelta(base,delta,true).items,[a,p,q,d]);
  assert.throws(() => env.inkApplyStrokeDelta(new Drawing([a,p,extra,d]),delta,false),/changed/);

  const synced = new Drawing([stroke('iPad',8000),a,b,c,d]);
  assert.deepEqual(select(synced,8000),[0]); assert.equal(reads.bounds,12);
});

test('the eraser handles unchanged candidates, negative coordinates, long strokes and large sweep bounds', () => {
  const {env, Drawing, stroke, sweep} = fixture(), ui = {};
  const a = stroke('long',-1000000,4,2000000), b = stroke('b',-500,4), c = stroke('c',10000);
  const base = new Drawing([a,b,c]);
  const selection = env.inkLocalEraseCandidates(ui,base,sweep(-500,4));
  assert.deepEqual(Array.from(selection.indices),[0,1]);
  assert.deepEqual(Array.from(env.inkLocalEraseCandidates(ui,base,{pts:[-40000,4,40000,4],radius:2}).indices),[0,1]);
  const {drawing,delta} = env.inkLocalEraseResult(base,selection,null,[-1,0]);
  assert.deepEqual(drawing.items,[a,c]); assert.equal(delta.splices.length,1);
  assert.deepEqual(env.inkApplyStrokeDelta(drawing,delta,false).items,base.items);
  for (const [counts, fragments] of [[[1,0],null], [[0,0],new Drawing([a])], [[-2,0],null], [[0],null]])
    assert.throws(() => env.inkLocalEraseResult(base,selection,fragments,counts));
  assert.throws(() => env.inkLocalCandidateDrawing(base,[1,0]));
});

test('an unusable drawing wrapper is reported before a canvas write', () => {
  const {env,Drawing,stroke} = fixture();
  assert.throws(() => env.inkLocalAppend({strokes:[]},new Drawing([stroke('a',0)])), e => e.inkLocalUnsupported);
  assert.throws(() => env.inkLocalEraseCandidates({},new Drawing([{}]),{pts:[0,0],radius:1}), e => e.inkLocalUnsupported);
});

test('optional preview budget bounds both index building and queries in a crowded cell', () => {
  const {env, Drawing, stroke, reads, sweep} = fixture(), ui = {};
  const drawing = new Drawing(Array.from({length:100}, (_,i) => stroke(i+1,20)));
  assert.equal(env.inkLocalEraseCandidates(ui,drawing,sweep(22),10),null);
  assert.equal(reads.bounds,0);
  assert.equal(env.inkLocalEraseCandidates(ui,drawing,sweep(22)).indices.length,100);
  assert.equal(env.inkLocalEraseCandidates(ui,drawing,sweep(22),10),null);
  assert.equal(env.inkLocalEraseCandidates(ui,drawing,sweep(9000),10).indices.length,0);
  const before = reads.strokeLists;
  assert.equal(env.inkLocalCandidateDrawing(drawing,[10,11],ui).items[0],drawing.items[10]);
  assert.equal(reads.strokeLists,before);
});
