import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

function mapFixture(size) {
  const original = {kind: 'PKDrawing'}, appended = {kind: 'PKDrawingConcrete'};
  const source = Buffer.alloc(size);
  for (let i = 0; i < source.length; i++) source[i] = (i * 7 + 3) & 255;
  const read = [], built = [], decoded = [];
  const archive = {
    length: () => size,
    base64Encoding: () => assert.fail('attempted to encode the complete map'),
    subdataWithRange({location, length}) {
      read.push([location, length]);
      return {length: () => length, base64Encoding: () => source.subarray(location, location + length).toString('base64')};
    }
  };
  const w = vm.createContext({
    NSData: {dataWithStringEncoding: value => ({value})},
    NSMutableData: {dataWithCapacity: cap => ({cap, appendData: data => built.push(data.value)})},
    inkClassName: obj => obj.kind,
    NSKeyedArchiver: {archivedDataWithRootObject: current => {assert.equal(current, original); return archive;}},
    NSKeyedUnarchiver: {unarchiveObjectWithData: data => {decoded.push(data); return appended;}}
  });
  for (const file of ['src/54-pencilkit.js', 'src/56-native-transfer.js']) {
    vm.runInContext(readFileSync(new URL('../addon/' + file, import.meta.url), 'utf8'), w);
  }
  return {w, source, read, built, decoded, original, appended};
}

test('native uploads and downloads cross 6 MiB in individually bounded slices', () => {
  const size = 9 * 1024 * 1024 + 7;
  const {w, source, read, built, original, appended} = mapFixture(size);
  const upload = w.inkPrepareMapUpload(original);
  assert.equal(upload.size, size);
  const acc = w.inkBeginMapBody(size);
  const count = Math.ceil(size / w.INK_MAP_CHUNK_BYTES);
  for (let i = 0; i < count; i++) w.inkAppendMapBody(acc, i, upload.chunk(i));
  assert.equal(w.inkFinishMapBody(acc, original), appended);
  assert.equal(built[0], w.INK_DRAWING_XML_START);
  assert.equal(built.at(-1), w.INK_DRAWING_XML_END);
  const hash = createHash('sha256');
  for (const text of built.slice(1,-1)) {
    assert.ok(text.length <= 4 * w.INK_MAP_CHUNK_BYTES / 3);
    hash.update(Buffer.from(text, 'base64'));
  }
  assert.equal(hash.digest('hex'), createHash('sha256').update(source).digest('hex'));
  assert.equal(read.length, count);
  assert.equal(read[1][0], 192 * 1024);
  assert.throws(() => upload.chunk(count), /chunk index/);
  assert.throws(() => w.inkFinishMapBody(acc, original), /Incomplete/);
});

test('reassembly verifies sequence, byte length and final padding before decoding', () => {
  const {w, original, decoded} = mapFixture(1);
  for (const bad of [0, -1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => w.inkBeginMapBody(bad), /length/);
  const acc = w.inkBeginMapBody(w.INK_MAP_CHUNK_BYTES + 1);
  const full = 'A'.repeat(w.INK_MAP_CHUNK_BYTES / 3 * 4);
  assert.throws(() => w.inkAppendMapBody(acc, 1, 'AA=='), /out of order/);
  assert.throws(() => w.inkAppendMapBody(acc, 0, full.slice(4)), /chunk/);
  w.inkAppendMapBody(acc, 0, full);
  assert.throws(() => w.inkAppendMapBody(acc, 0, full), /out of order/);
  assert.throws(() => w.inkFinishMapBody(acc, original), /Incomplete/);
  for (const bad of ['AAAA','AB==','éA==','=AA=','A===','<a/>'])
    assert.throws(() => w.inkAppendMapBody(acc, 1, bad), /chunk/);
  assert.equal(decoded.length, 0);
  w.inkAppendMapBody(acc, 1, 'AA==');
  assert.throws(() => w.inkAppendMapBody(acc, 2, 'AAAA'), /index/);
  w.inkFinishMapBody(acc, original);
  assert.equal(decoded.length, 1);
});

test('uncached base chooses public drawing data only when offered, accessible, and within budget', () => {
  const {w, original} = mapFixture(45);
  const raw = {length: 4, subdataWithRange({location, length}) {
    if (length === 1) return {length: 1, base64Encoding: () => 'dw=='};
    assert.deepEqual([location,length], [0,4]);
    return {length: 4, base64Encoding: () => 'd3Jk8A=='};
  }};
  let directReads = 0, selectorReads = 0;
  original.dataRepresentation = () => {directReads++; return raw;};
  const compatible = w.inkPrepareMapUpload(original);
  assert.equal(compatible.encoding, undefined);
  assert.equal(compatible.size, 45);
  assert.equal(directReads, 0);
  const full = w.inkPrepareMapUpload(original, 128);
  assert.equal(full.encoding, 'pencilKit');
  assert.equal(full.chunk(0), 'd3Jk8A==');
  assert.equal(w.inkPrepareMapUpload(original, 3).encoding, undefined);
  original.dataRepresentation = raw;
  assert.equal(w.inkPrepareMapUpload(original, 128).size, 4);
  delete original.dataRepresentation;
  original.performSelector = name => { assert.equal(name, 'dataRepresentation'); selectorReads++; return raw; };
  assert.equal(w.inkPrepareMapUpload(original, 128).encoding, 'pencilKit');
  assert.equal(selectorReads, 1);
  original.performSelector = () => ({length: 2});
  assert.equal(w.inkPrepareMapUpload(original, 128).encoding, undefined);
  original.performSelector = () => ({length: 2, subdataWithRange: () => ({length: 1})});
  assert.equal(w.inkPrepareMapUpload(original, 128).encoding, undefined);
  original.performSelector = () => {throw new Error('opaque native instance');};
  assert.equal(w.inkPrepareMapUpload(original, 128).size, 45);
});
