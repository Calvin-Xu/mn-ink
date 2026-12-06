import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

test('a split or resized pane clears only the part of the right-side buttons inside its bounds', () => {
  const world = vm.createContext({});
  vm.runInContext(fs.readFileSync(new URL('../addon/src/60-overlay.js', import.meta.url), 'utf8'), world);
  const win = { bounds: { x: 0, y: 0, width: 1912, height: 1042 } };
  const pane = { x: 960, y: 0, width: 952, height: 1042 };
  const web = { window: win, bounds: {}, convertRectToView: () => pane };
  const updates = [];
  world.INK_UI = { web, macCapsule: true };
  world.inkFindViews = () => ({ active: { host: { frame: pane } } });
  world.inkCall = (key, value) => { assert.equal(key, 'toolbarInsets'); updates.push({ ...value }); };
  world.inkLayoutOverlay();
  pane.width -= 32;
  world.inkLayoutOverlay(); // only the horizontal clearance changes
  pane.x = 0;
  world.inkLayoutOverlay(); // the whole right-side control is outside this pane
  world.inkLayoutOverlay();
  assert.deepEqual(updates, [74, 42, 8].map(right => ({ top: 120, bottom: 112, right })));
});
