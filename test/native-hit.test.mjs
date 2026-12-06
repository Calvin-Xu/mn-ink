import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('native-only contact starts in the focused drawing pane and clears native controls', () => {
  const win = { keyWindow: true, bounds: { x: 4, y: 8, width: 1912, height: 1042 } };
  const web = { window: win };
  const input = { superview: web, convertRectToView: () => ({ x: 964, y: 10, width: 952, height: 1040 }) };
  const app = { focusWindow: win };
  const host = vm.createContext({ inkApp: () => app, inkInputView: () => input });
  vm.runInContext(readFileSync(new URL('../addon/src/60-overlay.js', import.meta.url), 'utf8'), host);
  const ui = { web, macHost: true };
  const probe = (x, y, w = 1912) => host.inkNativeHit(ui, { id: 8, u: x / 1912, v: y / 1042, w, h: 1042 });
  let target = { superview: input };
  win.hitTestWithEvent = point => {
    assert.ok(Math.abs(point.x - 1304) < 0.001 && Math.abs(point.y - 413) < 0.001);
    return target;
  };
  assert.equal(probe(1300, 405).ok, true);
  assert.equal(probe(400, 405).ok, false); // Left PDF pane
  assert.equal(probe(1300, 1).ok, false); // WebKit inset
  assert.equal(probe(1300, 405, 1500).ok, false); // Stale window size
  assert.equal(probe(NaN, 405).ok, false);
  target = { superview: win }; // A native floating control covers the drawing page
  assert.equal(probe(1300, 405).ok, false);
  target = input;
  app.focusWindow = { bounds: win.bounds };
  assert.equal(probe(1300, 405).ok, false); // Another study window, same size
  app.focusWindow = win;
  win.keyWindow = false;
  assert.equal(probe(1300, 405).ok, false);
});
