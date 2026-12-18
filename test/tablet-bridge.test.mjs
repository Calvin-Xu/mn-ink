import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const shared = readFileSync(new URL('../addon/web/shared.js', import.meta.url), 'utf8');
const client = shared + '\n' + readFileSync(new URL('../addon/web/tablet-bridge.js', import.meta.url), 'utf8')
  .replace('/*@@TABLET_PAIRING@@*/ null', JSON.stringify({ token: 'fixture', port: 1 }));

// Model DOM and socket delivery independently. Native events keep their
// physical timestamp even when delivery to the renderer is late.
function fixture() {
  const origin = 1_900_000_000_000;
  let now = 0, serial = 0, peer;
  const timers = new Map(), listeners = new Map(), sent = [];
  const window = { addEventListener() {} };
  vm.runInNewContext(client, {
    window, Event, document: { hidden: false, addEventListener(type, callback) { listeners.set(type, callback); } },
    Date: { now: () => origin + now }, performance: { now: () => now },
    WebSocket: class { constructor() { peer = this; } send(text) { sent.push(JSON.parse(text)); } close() { this.onclose(); } },
    setTimeout(callback, delay) { timers.set(++serial, { at: now + delay, callback }); return serial; },
    clearTimeout(id) { timers.delete(id); },
  });
  const message = data => peer.onmessage({ data: JSON.stringify(data) });
  message({ ready: true, monitoring: true });
  function advance(to) {
    assert.ok(to >= now);
    while (timers.size) {
      const [id, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (timer.at > to) break;
      now = timer.at; timers.delete(id); timer.callback();
    }
    now = to;
  }
  function packet(phase, at, pressure, eraser = false, pos, angles) {
    message({ t: origin + at, pressure, eraser, phase, pos, contact: phase === 'down' || phase === 'move', ...angles });
  }
  const read = [], angles = [];
  function pointer(type, kind, id = 1, isPrimary = true, buttons = 1, x = 150, at = now) {
    const e = { type: 'pointer' + type, pointerType: kind, timeStamp: at, pointerId: id, isPrimary, buttons, clientX: x, clientY: 100 };
    window.mnTabletDispatchEvent(e, () => {
      const sample = window.mnTabletSampleForEvent(e);
      read.push(sample ? [sample.pressure, sample.eraser] : null);
      angles.push(sample && [sample.tiltX, sample.tiltY]);
    });
  }
  const resets = [];
  window.mnTabletCancelContact = lifted => resets.push(lifted);
  function uiEvent(type, at, x = 150, extra = {}) {
    let stopped = false;
    listeners.get(type)({ type, isTrusted: true, isPrimary: true, pointerType: 'pen', detail: 1,
      button: 0, timeStamp: at, clientX: x, clientY: 100, preventDefault() {},
      stopImmediatePropagation() { stopped = true; }, ...extra });
    return stopped;
  }
  return { window, advance, packet, pointer, read, angles, resets, message, uiEvent, sent,
    disconnect: () => peer.onclose(), reset: () => message({ reset: true }) };
}

test('async host changes retain negotiated drawing capabilities and disconnect revokes the proof', () => {
  const {window:w, message, sent, disconnect} = fixture(), changes = [];
  w.mnInkNativeStrokeCapability = (...args) => changes.push(args);
  message({ready:true, mapTransfer:true, nativeErase:true, nativeDelta:true, nativeCompare:true,
    nativePatch:true, canonicalLimit:1024, host:{schema:1, status:'checking'}});
  assert.equal(w.mnTabletHost().status, 'checking');
  message({host:{schema:1, status:'verified', version:'5.0.5'}});
  assert.deepEqual(changes.at(-1).slice(0, 5), [true,true,true,1024,true]);
  assert.equal(changes.at(-1)[5].status, 'verified');
  w.mnInkSendHealth('layer');
  assert.deepEqual(sent.pop(), {nativeHealth:'layer', addon:'__INK_VERSION__'});
  disconnect();
  assert.equal(w.mnTabletHost(), null);
  assert.equal(changes.at(-1)[5], null);
  assert.equal(changes.at(-1)[0], false);
  w.mnInkSendHealth('local');
  assert.equal(sent.length, 0);
});

test('a paired helper distinguishes permission from event tap availability and supports old status packets', () => {
  const { window, message } = fixture();
  message({ monitoring: false, inputMonitoringGranted: false });
  assert.equal(window.mnTabletBridgeState(), 'needs Input Monitoring');
  message({ monitoring: false, inputMonitoringGranted: true });
  assert.equal(window.mnTabletBridgeState(), 'Input Monitoring granted · tablet event tap unavailable');
  message({ monitoring: false });
  assert.equal(window.mnTabletBridgeState(), 'tablet monitoring unavailable');
  message({ monitoring: true });
  assert.equal(window.mnTabletBridgeState(), 'connected');
});

test('native frames require a paired capability and reject late replies across timeouts and disconnects', () => {
  const {window:w, message, advance, sent, disconnect} = fixture();
  const results = [], reply = (data, error) => results.push(data || error || 'offline');
  const request = seq => w.mnTabletRequestPenPreview({id:'7', seq}, reply);
  assert.equal(request(1), false);
  message({ready:true, mapTransfer:true, penPreview:true});
  assert.equal(request(1), true);
  assert.deepEqual(sent.at(-1), {penPreview:{id:'7', seq:1}});
  assert.equal(request(2), false);
  message({penPreview:{id:'7', seq:2, image:'wrong'}});
  message({penPreview:{id:'6', seq:1, image:'wrong'}});
  assert.deepEqual(results, []);
  message({penPreview:{id:'7', seq:1, image:'first'}});
  assert.equal(request(2), true);
  advance(451);
  assert.equal(request(3), true);
  message({penPreview:{id:'7', seq:2, image:'late'}});
  message({penPreview:{id:'7', seq:3, error:'busy'}});
  assert.equal(request(4), true);
  disconnect();
  assert.deepEqual(results, ['first', 'offline', 'busy', 'offline']);
  assert.equal(request(5), false);
});

test('native copy requires the authenticated capability and a user action, and reports only a matching acknowledgement', () => {
  const { window: w, message, advance, disconnect, sent } = fixture(), control = {}, replies = [];
  const click = { isTrusted: true, currentTarget: control };
  w.mnInkCopyResult = reply => replies.push(reply);
  assert.equal(w.mnTabletBeginHandwritingCopy(click, control), null);
  message({ ready: true, nativeHandwriting: true });
  assert.equal(w.mnTabletBeginHandwritingCopy({ ...click, isTrusted: false }, control), null);
  const id = w.mnTabletBeginHandwritingCopy(click, control), strokes = [{ ink: 'pen', pts: [0, 0, 0.8, 2, 1] }];
  w.mnTabletSendHandwriting({ id: 'wrong', strokes });
  w.mnTabletSendHandwriting({ id, strokes });
  w.mnTabletSendHandwriting({ id, strokes });
  assert.deepEqual(sent, [{ copyNativeHandwriting: { id, strokes } }]);
  message({ nativeHandwritingResult: { id: 'wrong', ok: true, strokes: 1 } });
  assert.equal(replies.length, 0);
  message({ nativeHandwritingResult: { id, ok: true, strokes: 1 } });
  assert.equal(replies[0].ok, true);
  const slow = w.mnTabletBeginHandwritingCopy(click, control);
  advance(11000);
  assert.equal(replies[1].id, slow);
  assert.ok(replies[1].error);
  const interrupted = w.mnTabletBeginHandwritingCopy(click, control);
  disconnect();
  assert.equal(replies[2].id, interrupted);
  assert.equal(w.mnTabletCanCopyHandwriting(), false);
});

const strokes = [{ ink: 'pen', pts: [0, 0, 0.6, 3, 2], tilt: [15, 10] }];
const origin = { x: 12, y: 4 };

test('map streaming negotiates a distinct capability and sends one bounded chunk at a time', () => {
  const { window: w, message, sent, disconnect } = fixture(), replies = [], changes = [];
  w.mnInkMapReply = m => replies.push(JSON.parse(JSON.stringify(m)));
  w.mnInkNativeStrokeCapability = b => changes.push(b);
  const start = (id, extra = {}) => w.mnTabletMapTransfer({ id, op: 'start', size: 0, origin, strokes, ...extra });
  message({ ready: true, nativeHandwriting: true, mergeNativeStroke: true });
  start('needs-update');
  message({ ready: true, mapTransfer: true });
  start('A', { baseRevision: 'previous', base: 'whole-map-data' });
  start('A'); start('B');
  const wire = sent[0].mapTransfer.id;
  assert.deepEqual(sent[0].mapTransfer, { op:'start', id:wire, size:0, origin, strokes, baseRevision:'previous' });
  message({ mapTransfer: { id:'unrelated', op:'error' } });
  message({ mapTransfer: { id:wire, op:'needBase', index:0 } });
  const chunk = 'A'.repeat(256 * 1024);
  w.mnTabletMapTransfer({ id:'A', op:'base', index:0, size:196608, data:chunk });
  assert.equal(sent[1].mapTransfer.data.length, 256 * 1024);
  message({ mapTransfer: { id:wire, op:'result', size:196608, revision:'new' } });
  w.mnTabletMapTransfer({ id:'A', op:'read', index:0 });
  message({ mapTransfer: { id:wire, op:'chunk', index:0, data:chunk } });
  assert.equal(replies.at(-1).data, chunk);
  w.mnTabletMapTransfer({ id:'A', op:'finish' });
  assert.deepEqual(sent[3], {mapTransfer:{id:wire,op:'finish'}});
  assert.equal(w.mnTabletIsTransferringMap(), false);
  start('A', {baseRevision:'new'});
  assert.notEqual(sent[4].mapTransfer.id, wire);
  message({ mapTransfer: { id:wire, op:'error', error:'stale' } });
  assert.equal(w.mnTabletIsTransferringMap(), true);
  disconnect();
  assert.deepEqual(changes, [true, false]);
  assert.deepEqual(replies.map(r => [r.id, r.op]), [
    ['needs-update','error'], ['B','error'], ['A','needBase'], ['A','result'], ['A','chunk'], ['A','error']
  ]);
});

test('read-only recovery needs a seeded stroke and an explicit comparison capability, never an append', () => {
  const {window:w, message, sent, disconnect} = fixture(), replies = [], changes = [];
  w.mnInkMapReply = r => replies.push({...r});
  w.mnInkNativeStrokeCapability = (_, __, ___, limit, compare) => changes.push([limit, compare]);
  const ready = {ready:true, mapTransfer:true, nativePatch:true, canonicalLimit:8192};
  const request = {id:'recover', op:'compare', size:0, patch:true, origin, strokes:[{...strokes[0],seed:0}]};
  message(ready);
  w.mnTabletMapTransfer(request);
  assert.equal(replies.at(-1).op, 'error');
  message({...ready,nativeCompare:true});
  assert.equal(w.mnTabletCanCompareNative(), true);
  for (const change of [{strokes}, {patch:false}, {delta:true}, {size:8}, {eraser:{}}]) {
    w.mnTabletMapTransfer({...request,...change});
    assert.equal(replies.at(-1).op, 'error');
  }
  assert.equal(sent.length, 0);
  w.mnTabletMapTransfer(request);
  const id = sent[0].mapTransfer.id;
  assert.deepEqual(sent[0].mapTransfer, {...request,id});
  message({mapTransfer:{id,op:'needBase', index:0, rawDrawingLimit:8192}});
  w.mnTabletMapTransfer({id:request.id,op:'base',index:0,size:3,data:'AAAA',encoding:'pencilKit'});
  assert.equal(sent[1].mapTransfer.op, 'base');
  const compared = {op:'compared',canonical:true,size:3,revision:'readOnly',match:'absent'};
  message({mapTransfer:{...compared,id}});
  assert.deepEqual(replies.at(-1), {...compared,id:request.id});
  assert.equal(w.mnTabletIsTransferringMap(), false);
  for (const match of ['present','ambiguous']) {
    w.mnTabletMapTransfer({...request,baseRevision:'readOnly',hasCanonicalBase:false});
    const current = sent.at(-1).mapTransfer;
    assert.equal(current.op, 'compare');
    assert.equal(current.hasCanonicalBase, false);
    message({mapTransfer:{...compared,id}}); // Ignore a delayed response to the first query.
    assert.equal(w.mnTabletIsTransferringMap(), true);
    message({mapTransfer:{...compared,id:current.id,match}});
    assert.deepEqual(replies.at(-1), {...compared,id:request.id,match});
    assert.equal(w.mnTabletIsTransferringMap(), false);
  }
  assert.deepEqual(sent.map(m => m.mapTransfer.op), ['compare','base','compare','compare']);
  w.mnTabletMapTransfer(request);
  disconnect();
  assert.equal(replies.at(-1).op, 'error');
  assert.equal(w.mnTabletCanCompareNative(), false);
  assert.deepEqual(changes, [[8192,false],[8192,true],[0,false]]);
});

test('reject ambiguous protocol states between recovery and native writes', () => {
  const {window:w, message, sent} = fixture(), replies = [];
  w.mnInkMapReply = r => replies.push({...r});
  message({ready:true, mapTransfer:true, nativePatch:true, canonicalLimit:8192, nativeCompare:true});
  const request = {id:'query', op:'compare', size:0, patch:true, origin, strokes:[{...strokes[0],seed:42}]};
  const valid = {op:'compared',canonical:true,size:20,revision:'base',match:'present'};
  for (const bad of [{match:'unknown'}, {op:'result'}, {op:'chunk',index:0,data:'AAAA'}, {canonical:false},
                     {size:8193}, {revision:''}, {patch:true}, {delta:true}, {data:'AAAA'}]) {
    w.mnTabletMapTransfer(request);
    message({mapTransfer:{...valid,...bad,id:sent.at(-1).mapTransfer.id}});
    assert.equal(replies.at(-1).op,'error');
    assert.equal(w.mnTabletIsTransferringMap(),false);
  }
  w.mnTabletMapTransfer({...request,op:'start'});
  message({mapTransfer:{...valid,id:sent.at(-1).mapTransfer.id}});
  assert.equal(replies.at(-1).op,'error');
  assert.equal(w.mnTabletIsTransferringMap(),false);
});

test('the paired page relays the negotiated raw drawing format only for the matching job and budget', () => {
  const {window:w, message, sent} = fixture(), replies = [];
  w.mnInkMapReply = reply => replies.push(reply);
  message({ready:true, mapTransfer:true});
  function begin(id, offer) {
    w.mnTabletMapTransfer({id, op:'start', size:0, origin, strokes});
    const wire = sent.at(-1).mapTransfer.id;
    message({mapTransfer:{id:wire, op:'needBase', index:0, rawDrawingLimit:offer}});
    return wire;
  }
  const base = {op:'base', index:0, size:3, data:'AAAA', encoding:'pencilKit'};
  begin('raw', 1024);
  assert.equal(replies.at(-1).rawDrawingLimit, 1024);
  w.mnTabletMapTransfer({...base, id:'raw'});
  assert.equal(sent.at(-1).mapTransfer.encoding, 'pencilKit');
  w.mnTabletMapTransfer({id:'raw', op:'cancel'});
  for (const limit of [undefined, 2]) {
    begin('legacy', limit);
    w.mnTabletMapTransfer({...base, id:'legacy'});
    assert.equal(replies.at(-1).op, 'error');
    assert.equal(sent.at(-1).mapTransfer.op, 'cancel');
  }
});

test('map streaming rejects invalid chunks and times out idle jobs', () => {
  const { window: w, message, sent, advance } = fixture(), replies = [];
  w.mnInkMapReply = m => replies.push(m);
  message({ready:true,mapTransfer:true});
  for (const [id, data] of [['badChunk','!AAA'],['oversized','A'.repeat(256 * 1024 + 4)]]) {
    w.mnTabletMapTransfer({ id,op:'start',size:0,origin,strokes });
    w.mnTabletMapTransfer({ id,op:'base',index:0,size:33,data });
    assert.equal(replies.at(-1).op, 'error');
    assert.equal(sent.at(-1).mapTransfer.op, 'cancel');
  }
  w.mnTabletMapTransfer({ id:'late',op:'start',size:0,origin,strokes });
  const id = sent.at(-1).mapTransfer.id;
  advance(121000);
  assert.equal(replies.at(-1).id, 'late');
  assert.equal(w.mnTabletIsTransferringMap(), false);
  const count = replies.length;
  message({mapTransfer:{id,op:'chunk',index:0,data:'AAAA'}});
  assert.equal(replies.length, count);
});

test('native erase waits for its own capability, validates the path and retires misses without a setter or finish message', () => {
  const {window:w, message, sent} = fixture(), replies = [], changes = [];
  w.mnInkMapReply = msg => replies.push({...msg});
  w.mnInkNativeStrokeCapability = (draw, erase) => changes.push([draw,erase]);
  const eraser = {radius:5, pts:[4,3,2,5], mode:'whole', markerOnly:false};
  const start = (id, fields) => w.mnTabletMapTransfer({id,op:'start',size:0,eraser,...fields});
  message({ready:true,mapTransfer:true});
  start('old');
  assert.equal(sent.length, 0);
  message({ready:true,mapTransfer:true,nativeErase:true});
  start('mixed',{strokes:[{}]});
  start('radius',{eraser:{...eraser,radius:0}});
  start('odd',{eraser:{...eraser,pts:[1]}});
  assert.equal(sent.length, 0);
  start('rear',{baseRevision:'last'});
  const command = sent[0].mapTransfer;
  assert.deepEqual(command.eraser, eraser);
  assert.equal(command.strokes, undefined);
  assert.equal(command.origin, undefined);
  assert.equal(command.baseRevision, 'last');
  message({mapTransfer:{id:command.id,op:'unchanged'}});
  assert.equal(w.mnTabletIsTransferringMap(), false);
  assert.deepEqual(replies.at(-1), {id:'rear',op:'unchanged'});
  assert.deepEqual(changes, [[true,false],[true,true]]);
  assert.equal(sent.length, 1);
  start('cold');
  message({mapTransfer:{id:sent.at(-1).mapTransfer.id, op:'unchanged', size:640, revision:'verified-base'}});
  assert.deepEqual(replies.at(-1), {id:'cold', op:'unchanged', size:640, revision:'verified-base'});
});

for (const kind of ['pen', 'mouse', 'touch']) {
  test(kind + '-classified contact uses the native pressure ramp and eraser identity', () => {
    const b = fixture();
    b.packet('down', 0, 0.006, true);
    b.pointer('down', kind);
    b.advance(7);
    b.pointer('move', kind);
    b.advance(11); b.packet('move', 7, 0.986, true);
    assert.deepEqual(b.read, [[0.006, true], [0.986, true]]);
    b.advance(15); b.packet('up', 15, 0, true); b.pointer('up', kind, 1, true, 0);
    b.advance(20); b.packet('down', 20, 0.3, false); b.pointer('down', kind);
    assert.deepEqual(b.read.at(-1), [0.3, false]);
  });
}

test('native tilt stays paired with its own pressure sample, including upright and legacy pens', () => {
  const b = fixture();
  const input = [{tiltX: -45.25, tiltY: 25}, {tiltX: 0, tiltY: 0}, {}, {tiltX: 91, tiltY: 45}, {tiltX: 30}];
  input.forEach((axes, i) => {
    b.advance(i * 10);
    b.packet(i === 0 ? 'down' : 'move', i * 10, 0.5, false, undefined, axes);
    b.pointer(i === 0 ? 'down' : 'move', 'mouse');
  });
  assert.deepEqual(b.angles, [[-45.25, 25], [0, 0], [undefined, undefined], [undefined, undefined], [undefined, undefined]]);
  assert.ok(b.read.every(s => s[0] === 0.5));
});
test('a delayed native down can bind after the initial drawing deadline', () => {
  const b = fixture();
  b.pointer('down', 'pen');
  b.advance(30);
  assert.deepEqual(b.read, [null]);
  b.packet('down', 0, 0.01, true);
  b.advance(35); b.packet('move', 35, 0.9, true); b.pointer('move', 'pen');
  assert.deepEqual(b.read.at(-1), [0.9, true]);
});
test('only a pen-labelled pointer can match an ongoing contact with an older down', () => {
  for (const kind of ['pen', 'mouse', 'touch']) {
    const b = fixture();
    b.packet('down', 0, 0.01, true);
    b.advance(100); b.packet('move', 100, 0.8, true); b.pointer('down', kind);
    b.advance(130);
    assert.deepEqual(b.read, [kind === 'pen' ? [0.8, true] : null]);
  }
});
test('a recently lifted eraser cannot erase on the next mouse click', () => {
  const b = fixture();
  b.packet('down', 0, 0.3, true);
  b.advance(8); b.packet('up', 8, 0, true);
  b.advance(18); b.pointer('down', 'mouse'); b.advance(40);
  assert.deepEqual(b.read, [null]);
});
test('a second finger cannot displace the matched pen', () => {
  const b = fixture();
  b.packet('down', 0, 0.2, true); b.pointer('down', 'pen');
  b.advance(8); b.pointer('down', 'touch', 2, false); b.pointer('up', 'touch', 2, false, 0);
  b.packet('move', 8, 0.8, true); b.pointer('move', 'pen');
  assert.deepEqual(b.read, [[0.2, true], null, null, [0.8, true]]);
});
test('proximity exit distinguishes a confirmed tip-up from an interrupted stroke', () => {
  for (const lifted of [false, true]) {
    const b = fixture();
    b.packet('down', 0, 0.1); b.pointer('down', 'pen');
    b.advance(6); b.packet('move', 6, 0.8); b.pointer('move', 'pen');
    b.advance(12);
    if (lifted) b.packet('up', 12, 0);
    b.reset();
    assert.deepEqual(b.resets, [lifted]);
  }
});

function positioned() {
  const b = fixture(), w = b.window;
  const requests = [], emitted = [], status = [];
  w.mnInkNativeXY = p => ({ x: p.u * p.w, y: p.v * p.h });
  w.mnInkNativeCheck = () => null;
  w.mnInkNativeInside = () => true;
  w.mnInkNativeStatus = text => status.push(text);
  w.mnInkNativeRequest = id => requests.push(id);
  w.mnInkNativeEvent = (phase, p, sample, id) => emitted.push([phase, id, p.x, sample.pressure, sample.eraser]);
  function sample(phase, at, x, pressure = 0.5, eraser = false) {
    b.advance(at);
    b.packet(phase, at, pressure, eraser, x == null ? null : { u: x / 1000, v: 0.2, w: 1000, h: 500 });
  }
  return { ...b, sample, requests, emitted, status, approve: (id, ok = true) => w.mnTabletNativeHit({ id, ok }) };
}

test('native-only ink replays the buffered tip-down, pressure and lift after both hit tests', () => {
  const b = positioned();
  b.sample('down', 10, 150, 0.09);
  b.sample('move', 20, 154, 0.92);
  b.sample('up', 28, null, 0);
  b.reset(); // proximity exit after the tip-up
  b.advance(40);
  assert.deepEqual(b.requests, [1]);
  assert.deepEqual(b.emitted, []);
  b.approve(1); b.approve(1);
  assert.deepEqual(b.emitted, [['down', 1, 150, 0.09, false], ['move', 1, 154, 0.92, false], ['up', 1, 154, 0.92, false]]);
});

test('native-only ink replays the original signed tilt of each buffered sample', () => {
  const b = positioned(), seen = [];
  b.window.mnInkNativeEvent = (phase, point, s) => seen.push([phase, s.tiltX, s.tiltY]);
  const pos = { u: 0.15, v: 0.2, w: 1000, h: 500 };
  b.packet('down', 0, 0.1, false, pos, { tiltX: 20, tiltY: -40 });
  b.advance(8);
  b.packet('move', 8, 0.5, false, pos, { tiltX: 0, tiltY: 0 });
  b.advance(12);
  b.packet('up', 12, 0);
  b.advance(35);
  b.approve(1);
  assert.deepEqual(seen, [['down', 20, -40], ['move', 0, 0], ['up', 0, 0]]);
});

test('denied or newly covered targets never receive native ink; ordered dots retain their own brush tip', () => {
  const b = positioned();
  b.sample('down', 10, 150); b.sample('up', 20, null);
  b.sample('down', 35, 170, 0.42, true); b.sample('up', 45, null);
  b.advance(80);
  b.approve(2); // out-of-order reply
  assert.deepEqual(b.emitted, []);
  b.approve(1, false);
  assert.deepEqual(b.emitted, [['down', 2, 170, 0.42, true], ['up', 2, 170, 0.42, true]]);
  b.sample('down', 100, 210); b.advance(131);
  b.window.mnInkNativeCheck = () => 'over a control'; b.approve(3);
  assert.equal(b.emitted.length, 2);
});

test('DOM wins while waiting for hit approval; late matching pen delivery cannot double the fallback', () => {
  const b = positioned();
  b.sample('down', 10, 150); b.advance(31); b.pointer('down', 'pen');
  b.approve(1); b.sample('up', 35, null); b.pointer('up', 'pen');
  assert.equal(b.emitted.length, 0);
  b.sample('down', 80, 150); b.advance(108); b.approve(2);
  const before = b.read.length;
  b.pointer('down', 'pen', 7, true, 1, 150, 80);
  b.pointer('move', 'pen', 7); b.pointer('up', 'pen', 7);
  assert.equal(b.read.length, before);
  b.sample('up', 112, null);
  b.pointer('down', 'mouse', 1, true, 1, 450); b.advance(150);
  assert.equal(b.read.length, before + 1);
  assert.equal(b.read.at(-1), null);
  assert.deepEqual(b.emitted.map(row => row[0]), ['down', 'up']);
});

test('leaving the eligible window ends at the last good contact; incomplete input can be cancelled', () => {
  const b = positioned();
  b.sample('down', 10, 150); b.advance(40); b.approve(1);
  b.sample('move', 42, 200); b.sample('move', 44, null);
  b.sample('move', 50, 250); b.sample('up', 55, null);
  b.sample('down', 72, 150); b.advance(95); b.approve(2); b.reset();
  b.sample('down', 110, null); b.sample('move', 112, 300); b.sample('up', 120, null);
  assert.deepEqual(b.emitted.map(([phase, id, x]) => [phase, id, x]),
    [['down', 1, 150], ['move', 1, 200], ['up', 1, 200], ['down', 2, 150], ['cancel', 2, 150]]);
  assert.deepEqual(b.requests, [1, 2]);
});

function toolbar() {
  const b = positioned(), activations = [];
  const tool = { click() { activations.push('tool'); } };
  b.window.mnInkNativeControl = p => p.x >= 145 && p.x < 175 ? tool : null;
  b.window.mnInkNativeCheck = () => 'over a control';
  return { ...b, activations };
}

test('a native-only toolbar tap activates on lift, after both host hit tests, even when drawing is inactive', () => {
  const b = toolbar();
  b.sample('down', 10, 150); b.advance(31); b.approve(1);
  b.sample('move', 40, 153); b.sample('up', 60, null);
  assert.deepEqual(b.requests, [1, -1]);
  assert.deepEqual(b.activations, []);
  b.approve(-1); b.approve(-1);
  assert.deepEqual(b.activations, ['tool']);
  assert.deepEqual(b.emitted, []);
});

test('an XPPen tap authorizes native copy only after both native hit tests pass', () => {
  const b = positioned(), ids = [];
  b.message({ ready: true, nativeHandwriting: true });
  const button = { click() {
    ids.push(b.window.mnTabletBeginHandwritingCopy({ isTrusted: false, currentTarget: button }, button));
  } };
  b.window.mnInkNativeControl = () => button;
  b.sample('down', 10, 150); b.advance(31); b.approve(1);
  b.sample('up', 60, null);
  assert.deepEqual(ids, []);
  b.approve(-1);
  assert.equal(typeof ids[0], 'string');
});

test('real toolbar gestures take precedence, including click-only delivery and a late duplicate', () => {
  const b = toolbar();
  b.uiEvent('pointerdown', 9); b.sample('down', 10, 150); b.sample('up', 22, null);
  assert.equal(b.uiEvent('click', 22), false);
  b.sample('down', 40, 151); b.uiEvent('pointerdown', 41); b.sample('up', 50, null);
  assert.equal(b.uiEvent('click', 50), false);
  assert.deepEqual(b.requests, []);

  b.sample('down', 90, 150); b.advance(120); b.approve(3);
  b.sample('up', 138, null); assert.equal(b.uiEvent('click', 138), false);
  b.approve(-3);
  assert.deepEqual(b.activations, []);

  b.sample('down', 165, 150); b.sample('up', 176, null); b.advance(190); b.approve(4); b.approve(-4);
  assert.deepEqual(b.activations, ['tool']);
  assert.equal(b.uiEvent('click', 177, 151, { detail: 0 }), false); // keyboard or assistive action
  assert.equal(b.uiEvent('click', 177, 151), true); // WebKit catch-up
  b.uiEvent('pointerdown', 196);
  assert.equal(b.uiEvent('click', 202), false); // distinct real click in the same spot
});

test('a drag returning to its origin, lost position, inversion, long press or host occlusion cannot activate a button', () => {
  const b = toolbar();
  b.sample('down', 10, 150); b.sample('move', 13, 162); b.sample('move', 17, 150); b.sample('up', 24, null);
  b.sample('down', 40, 150); b.sample('move', 45, null); b.sample('up', 50, null);
  b.sample('down', 70, 150, 0.5, true); b.sample('up', 78, null, 0, true);
  assert.deepEqual(b.requests, []);
  b.sample('down', 90, 150); b.advance(112); b.approve(4); b.sample('up', 900, null);
  b.sample('down', 920, 150); b.sample('up', 935, null); b.advance(950); b.approve(5, false);
  b.sample('down', 970, 150); b.sample('up', 985, null); b.advance(1000); b.approve(6); b.approve(-6, false);
  b.sample('down', 1020, 150); b.sample('up', 1025, null); b.advance(1042); b.approve(7);
  b.window.mnInkNativeControl = () => null;
  b.approve(-7);
  assert.deepEqual(b.requests, [4, 5, 6, -6, 7, -7]);
  assert.deepEqual(b.activations, []);
  assert.deepEqual(b.emitted, []);
});

test('a native range drag previews the track, rolls back on occlusion or handoff, and commits once at lift', () => {
  const b = positioned(), events = [];
  const range = { type: 'range', value: '0', mnInkValueAt: x => Math.round(x - 120),
    mnInkPreview(value) { this.value = String(value); },
    dispatchEvent(e) { events.push([e.type, this.value]); } };
  b.window.mnInkNativeControl = p => p.x >= 120 && p.x <= 220 ? range : null;
  b.window.mnInkNativeCheck = () => 'over a control';

  b.sample('down', 10, 130); b.advance(33); b.approve(1); b.sample('move', 180, 150);
  assert.equal(range.value, '30');
  b.sample('move', 780, 210); b.sample('up', 800, null);
  assert.deepEqual(events, []);
  b.approve(-1); b.approve(-1);
  assert.equal(range.value, '90');
  assert.deepEqual(events, [['input', '90'], ['change', '90']]);
  assert.equal(b.uiEvent('pointerdown', 10, 130), true); // delayed physical press after commit
  assert.equal(b.uiEvent('pointerdown', 802, 130), false); // new independent gesture

  b.sample('down', 880, 165); b.advance(910); b.approve(2);
  b.sample('move', 920, 170); b.sample('up', 930, null); b.approve(-2, false);
  assert.equal(range.value, '90');
  b.sample('down', 990, 160); b.advance(1020); b.approve(3);
  b.sample('move', 1024, 130); b.sample('move', 1038, 250);
  assert.equal(range.value, '90');
  b.sample('down', 1080, 138); b.advance(1110); b.approve(4);
  assert.equal(range.value, '18');
  assert.equal(b.uiEvent('pointerdown', 1081, 138), false); // WebKit takes over
  assert.equal(range.value, '90');
  b.sample('up', 1130, null);
  assert.equal(events.length, 2);
});

test('canonical patches are tied to the negotiated byte budget and exact base revision', () => {
  const {window:w, message, sent} = fixture();
  const replies = [];
  w.mnInkMapReply = r => replies.push(r);
  message({ready:true,mapTransfer:true,nativePatch:true,canonicalLimit:8192});
  const start = id => {
    w.mnTabletMapTransfer({id,op:'start',size:0,patch:true,baseRevision:'verified',origin:{x:1,y:1},strokes:[{}]});
    assert.equal(sent.at(-1).mapTransfer.patch,true);
    return sent.at(-1).mapTransfer.id;
  };
  const result = {op:'result',canonical:true,patch:true,revision:'next',baseRevision:'verified',prefix:4,suffix:2,fullSize:10,size:0,copies:[[4,2,4]]};
  const first = start('valid');
  message({mapTransfer:{...result,id:first}});
  assert.deepEqual(JSON.parse(JSON.stringify(replies.at(-1).copies)), [[4,2,4]]);
  w.mnTabletMapTransfer({id:'valid',op:'finish'});
  for (const [index,change] of [{fullSize:8193},{baseRevision:'stale'},{canonical:false}].entries()) {
    message({mapTransfer:{...result,...change,id:start('wrong'+index)}});
    assert.equal(replies.at(-1).op,'error');
  }
});
