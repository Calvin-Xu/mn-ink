import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../addon/src/70-life.js', import.meta.url), 'utf8');
const native = { cls: 'Host' };
const addon = { cls: 'MNInk' };

function button(identifier, hostAction = true) {
  const events = new Map();
  const pen = {
    cls: 'UIButton', accessibilityIdentifier: identifier, subviews: [], window: {}, selected: false,
    allTargets: () => ({ allObjects: () => [...events.keys()] }),
    actionsForTargetForControlEvent: target => [...(events.get(target) || [])],
    removeTargetActionForControlEvents(target, action) { events.get(target)?.delete(action); },
    addTargetActionForControlEvents(target, action) {
      if (!events.has(target)) events.set(target, new Set());
      events.get(target).add(action);
    },
    sendActionsForControlEvents() { pen.sent = (pen.sent || 0) + 1; }
  };
  if (hostAction) pen.addTargetActionForControlEvents(native, 'useHostPen:');
  return pen;
}

function setup(version = 4) {
  const root = { subviews: [] }, views = { sc: { view: root }, map: {}, doc: {} };
  const world = vm.createContext({
    INK_PANES: { map: {} }, INK_CLOSING: null, INK_UI: { surface: 'map' },
    takeover: true, currentMap: null, currentDoc: null,
    inkApp: () => ({ appVersion: String(version) }), inkMember: (v, key) => v[key],
    inkClassName: v => v.cls || '', inkSync: () => views, inkCloseOverlay() {},
    inkLoadPrefs: () => ({ takeover: world.takeover }), inkLog: assert.fail
  });
  vm.runInContext(source, world);
  world.inkFindMapTools = () => world.currentMap;
  world.inkFindDocTools = () => world.currentDoc;
  return { world, root, views, hook: () => world.inkHookMNPens(addon, views) };
}

test('disappearing or reused buttons get their native action and selection back', () => {
  const { world, hook } = setup();
  const first = button('first'), second = button('second');
  world.currentMap = { pen: first };
  hook();
  hook();
  assert.equal(world.inkCanTakeOverMNPen(), true);
  assert.deepEqual(first.actionsForTargetForControlEvent(native), []);
  assert.deepEqual(first.actionsForTargetForControlEvent(addon), ['onMNMapPen:']);
  assert.equal(first.selected, true);
  world.currentMap = { pen: second };
  hook();
  assert.deepEqual(first.actionsForTargetForControlEvent(native), ['useHostPen:']);
  assert.deepEqual(first.actionsForTargetForControlEvent(addon), []);
  assert.equal(first.selected, false);
  world.currentMap = null;
  world.takeover = false;
  hook();
  assert.equal(world.inkCanTakeOverMNPen(), false);
  assert.deepEqual(second.actionsForTargetForControlEvent(native), ['useHostPen:']);
  assert.deepEqual(second.actionsForTargetForControlEvent(addon), []);
  assert.equal(second.selected, false);
  world.currentMap = { pen: first };
  hook();
  assert.equal(world.inkCanTakeOverMNPen(), true);
  assert.deepEqual(first.actionsForTargetForControlEvent(addon), []);
});

test('immersive takeover changes only the callable shared excerpt pen', () => {
  const { world, root, views, hook } = setup(5);
  const scenario = button(''), stockBrush = button('immersive.tool.sketch.0');
  const shared = button('pencil.tip');
  root.subviews = [scenario, stockBrush, { subviews: [shared] }];
  assert.equal(world.inkFindSharedPen(root), shared);
  hook();
  assert.deepEqual(shared.actionsForTargetForControlEvent(addon), ['onMNMapPen:']);
  assert.deepEqual(stockBrush.actionsForTargetForControlEvent(native), ['useHostPen:']);
  assert.deepEqual(scenario.actionsForTargetForControlEvent(native), ['useHostPen:']);
  views.map = null;
  hook();
  assert.deepEqual(shared.actionsForTargetForControlEvent(addon), ['onMNDocPen:']);
  world.takeover = false;
  hook();
  assert.deepEqual(shared.actionsForTargetForControlEvent(native), ['useHostPen:']);
  assert.deepEqual(shared.actionsForTargetForControlEvent(addon), []);
  shared.removeTargetActionForControlEvents(native, 'useHostPen:');
  world.takeover = true;
  hook();
  world.inkMarkMNPens();
  assert.equal(world.inkCanTakeOverMNPen(), false);
  assert.deepEqual(shared.actionsForTargetForControlEvent(addon), []);
  assert.equal(shared.selected, false);
});

test('a scheduled pen callback cannot reopen the overlay after its button has been returned', () => {
  const { world, hook } = setup();
  const pen = button('pen');
  world.currentMap = { pen };
  hook();
  let callback, opened = 0;
  world.NSTimer = { scheduledTimerWithTimeInterval: (_, __, f) => { callback = f; } };
  world.inkSafe = f => f();
  world.inkOpenOverlay = () => { opened++; };
  world.INK_UI = null;
  world.inkOnMNPen(addon, 'map');
  world.currentMap = null;
  hook();
  callback();
  assert.equal(opened, 0);
});

test('native pen selection with takeover disabled drains the drawing overlay and keeps the selected tool', () => {
  const { world, hook } = setup();
  const pen = button('pen'), hand = button('hand');
  world.currentMap = { pen, hand };
  hook();
  world.takeover = false;
  hook();
  assert.equal(pen.selected, false);
  pen.selected = true;
  let drained = 0;
  world.inkRequestClose = (source, usePen) => { assert.equal(usePen, false); drained++; };
  world.inkGuardMNPen(addon, true);
  assert.equal(drained, 1);
  assert.equal(hand.sent, undefined);
});

test('native handwriting handoff uses the requested pane or the shared entry and reports a manual route otherwise', () => {
  const { world, root } = setup(5);
  const doc = button('doc');
  world.currentDoc = { pen: doc };
  let prompt;
  world.inkHud = (_, msg) => { prompt = msg; };
  world.inkUseMNPen(addon);
  assert.equal(doc.sent, undefined);
  assert.match(prompt, /Handwriting/);
  const shared = button('pencil.tip');
  root.subviews = [shared];
  world.INK_UI.surface = 'doc';
  world.inkUseMNPen(addon);
  assert.equal(shared.sent, 1);
  assert.deepEqual(shared.actionsForTargetForControlEvent(addon), []);
});
