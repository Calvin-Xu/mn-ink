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
  vm.runInContext(fs.readFileSync(new URL('../addon/src/40-render.js', import.meta.url), 'utf8'), world);
  world.inkClassName = v => v.cls || '';
  world.inkSync = () => views;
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

function nativeMapFixture(version = 5) {
  const { world, views } = setup(version);
  const host = {}, ui = { addon, host, topicId: 'one', surface: 'map', macHost: true, nativeStrokeCapability: true };
  world.INK_PANES.map = ui;
  views.topicId = ui.topicId;
  views.map = { host, scroll: { cls: 'UIScrollView' } };
  const requests = [];
  views.sc.setImmersiveMode = id => { requests.push(id); return true; };
  return { world, ui, views, requests };
}

test('a paired Mac overlay preserves the active writing canvas before its bridge handshake', () => {
  const {world, ui, views, requests} = nativeMapFixture();
  delete ui.nativeStrokeCapability;
  ui.nativeBridgeBuild = true;
  views.sc.immersiveMode = true;
  views.doc = null;
  views.map.scroll = {cls:'MNHandwritingCanvasView', performSelector(){}, performSelectorWithObject(){}};
  const pen = button('pen'), hand = button('hand');
  pen.selected = true;
  world.INK_MN = {map:{pen, hand}, doc:null};
  world.inkFindViews = () => views;
  world.inkRequestClose = () => assert.fail('overlay closed during handshake');
  assert.equal(world.inkGuardMNPen(addon, false), false);
  assert.equal(world.inkGuardMNPen(addon, true, views), false);
  assert.equal(hand.sent, undefined);
  assert.deepEqual(requests, []);
  delete views.map.scroll; // A temporary detach does not authorize a switch to Hand.
  assert.equal(world.inkGuardMNPen(addon, false, views), false);
  assert.equal(world.inkGuardMNPen(addon, true, views), false);
  assert.equal(hand.sent, undefined);
  ui.nativeBridgeBuild = false; // Classic overlay keeps its existing hand action.
  assert.equal(world.inkGuardMNPen(addon, false, views), true);
  assert.equal(hand.sent, 1);
});

test('opening via a host button in a paired Mac build keeps the native pen before either pane mounts', () => {
  const {world, views} = nativeMapFixture();
  world.INK_PANES = {};
  world.INK_PAIRED_TABLET_BUILD = true;
  let osType = 2;
  world.inkApp = () => ({appVersion:'5', osType});
  const pen = button('pen'), hand = button('hand');
  pen.selected = true;
  world.INK_MN = {map:{pen, hand}, doc:null};
  assert.equal(world.inkGuardMNPen(addon, false, views), false);
  assert.equal(hand.sent, undefined);
  osType = 1;
  assert.equal(world.inkGuardMNPen(addon, false, views), true);
  assert.equal(hand.sent, 1);
});

test('pairing a PDF without a handwriting canvas leaves a working mind map and shared scene alone', () => {
  const {world, ui, views, requests} = nativeMapFixture();
  views.map.handwriting = {cls:'MNHandwritingCanvasView', performSelector(){}, performSelectorWithObject(){}};
  assert.equal(world.inkEnsureNativeSurface(ui, views), true);
  const pdf = {surface:'doc', addon, host:{}, macHost:true, nativeStrokeCapability:true, md5:'pdf', topicId:ui.topicId};
  world.INK_PANES.doc = pdf;
  views.doc = {host:pdf.host, md5:pdf.md5};
  assert.equal(world.inkEnsureNativeSurface(pdf, views), false);
  assert.deepEqual(requests, []);
});

test('a paired Mac map requests the write scenario once and confirms the live replacement separately', () => {
  const { world, ui, views, requests } = nativeMapFixture();
  views.sc.immersiveMode = true; // Read/hand without a canvas also reports true.
  assert.equal(world.inkEnsureNativeMap(ui, views), false);
  const remounted = { ...ui };
  world.INK_PANES.map = remounted;
  assert.equal(world.inkEnsureNativeMap(remounted, views), false);
  assert.deepEqual(requests, ['write']);
  views.map.scroll = { cls: 'MNHandwritingCanvasView', performSelector() {}, performSelectorWithObject() {} };
  assert.equal(world.inkEnsureNativeMap(remounted, views), true);
  assert.deepEqual(requests, ['write']);
  const selected = button('native');
  selected.selected = true;
  world.INK_MN = { map: { pen: selected }, doc: { pen: selected } };
  world.inkRequestClose = () => assert.fail('the shared handwriting scenario closed the overlay');
  assert.equal(world.inkGuardMNPen(addon, true, views), false);
  // A previous successful switch cannot mask a later explicit tool change.
  world.INK_MAP_WRITE.started = 0;
  views.map.scroll = { cls: 'UIScrollView' };
  world.INK_MN.doc = null;
  let handoffs = 0;
  world.inkRequestClose = () => { handoffs++; };
  world.inkGuardMNPen(addon, true, views);
  assert.equal(handoffs, 1);
});

test('native map preparation preserves unrelated pages, old hosts and rejected custom scenarios', () => {
  const { world, ui, views, requests } = nativeMapFixture();
  assert.equal(world.inkEnsureNativeMap({ ...ui }, views), false);
  for (const [field, value] of [['nativeStrokeCapability', false], ['macHost', false], ['surface', 'doc'], ['topicId', 'another']]) {
    const old = ui[field];
    ui[field] = value;
    assert.equal(world.inkEnsureNativeMap(ui, views), false);
    ui[field] = old;
  }
  views.sc.setImmersiveMode = id => { requests.push(id); return false; };
  assert.equal(world.inkEnsureNativeMap(ui, views), false);
  assert.equal(world.inkEnsureNativeMap(ui, views), false);
  assert.deepEqual(requests, ['write']);
  assert.equal(world.INK_MAP_WRITE.active, false);
  const old = nativeMapFixture(4);
  assert.equal(old.world.inkEnsureNativeMap(old.ui, old.views), false);
  assert.deepEqual(old.requests, []);
  old.views.map.scroll = { cls: 'PKCanvasView', performSelector() {}, performSelectorWithObject() {} };
  assert.equal(old.world.inkEnsureNativeMap(old.ui, old.views), true);
  assert.deepEqual(old.requests, []);
});

test('an explicit stock-handwriting handoff can open the built-in scenario directly', () => {
  const { world, requests } = nativeMapFixture();
  world.inkHud = () => assert.fail('the built-in write scenario is available');
  world.inkUseMNPen(addon);
  assert.deepEqual(requests, ['write']);
});

test('later pen contact can reopen a lost canvas and retry a temporarily refused write scenario', () => {
  const { world, views, ui, requests } = nativeMapFixture();
  let now = 1200, accept = false;
  world.Date = { now: () => now };
  views.sc.setImmersiveMode = mode => { requests.push(mode); return accept; };
  world.inkEnsureNativeMap(ui, views);
  now += 60000; // The page paired a minute before the user put the pen down.
  accept = true;
  assert.equal(world.inkEnsureNativeMap(ui, views, true), false);
  assert.deepEqual(requests, ['write', 'write']);
  world.inkEnsureNativeMap(ui, views, true);
  assert.equal(requests.length, 2);
  views.map.handwriting = { cls:'MNHandwritingCanvasView', performSelector() {}, performSelectorWithObject() {} };
  assert.equal(world.inkEnsureNativeMap(ui, views, true), true);
  delete views.map.handwriting; // The user left the handwriting view and drew again.
  assert.equal(world.inkEnsureNativeMap(ui, views, true), false);
  assert.deepEqual(requests, ['write', 'write', 'write']);
});

test('temporarily detached canvas content can wait only on the same visible host in the original notebook', () => {
  const { world, views, ui } = nativeMapFixture();
  ui.nativeOrder = ['pending'];
  ui.nativeStrokes = {pending:{mapDrawing:{}}};
  ui.host.window = {};
  ui.host.frame = {width:500, height:760};
  views.sc.notebookController = {notebookId:ui.topicId, mindmapView:ui.host};
  world.inkStudy = () => views.sc;
  views.map = null;
  assert.equal(world.inkHoldNativeMapPage(ui, views), true);
  assert.equal(world.inkHoldNativeMapPage(ui, null), true);
  views.sc.notebookController.notebookId = 'different';
  assert.equal(world.inkHoldNativeMapPage(ui, views), false);
  views.sc.notebookController.notebookId = ui.topicId;
  ui.host.hidden = true;
  assert.equal(world.inkHoldNativeMapPage(ui, null), false);
  ui.host.hidden = false;
  views.sc.notebookController.mindmapView = {};
  assert.equal(world.inkHoldNativeMapPage(ui, null), false);
});
