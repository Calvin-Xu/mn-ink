import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const client = readFileSync(new URL('../addon/web/tablet-bridge.js', import.meta.url), 'utf8')
  .replace('/*@@TABLET_PAIRING@@*/ null', JSON.stringify({ token: 'fixture', port: 1 }));

// Model DOM and socket delivery independently. Native events keep their
// physical timestamp even when delivery to the renderer is late.
function fixture() {
  const origin = 1_900_000_000_000;
  let now = 0, serial = 0, peer;
  const timers = new Map();
  const window = { addEventListener() {} };
  vm.runInNewContext(client, {
    window, document: { hidden: false, addEventListener() {} },
    Date: { now: () => origin + now }, performance: { now: () => now },
    WebSocket: class { constructor() { peer = this; } send() {} },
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
  function packet(phase, at, pressure, eraser = false) {
    message({ t: origin + at, pressure, eraser, phase, contact: phase === 'down' || phase === 'move' });
  }
  const read = [];
  function pointer(type, kind, id = 1, isPrimary = true, buttons = 1) {
    const e = { type: 'pointer' + type, pointerType: kind, timeStamp: now, pointerId: id, isPrimary, buttons };
    window.mnTabletDispatchEvent(e, () => {
      const sample = window.mnTabletSampleForEvent(e);
      read.push(sample ? [sample.pressure, sample.eraser] : null);
    });
  }
  const resets = [];
  window.mnTabletCancelContact = lifted => resets.push(lifted);
  return { advance, packet, pointer, read, resets, reset: () => message({ reset: true }) };
}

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
