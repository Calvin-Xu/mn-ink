import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

function fixture() {
  const events = [], writes = [], live = {};
  let id = 0;
  const addon = {};
  const win = { bounds: { x: 0, y: 0, width: 1000, height: 700 } };
  function pane(kind, md5) {
    const frame = { x: 0, y: 0, width: 500, height: 700 };
    const host = { frame, bounds: frame, window: win, windowX: kind === 'map' ? 500 : 0,
      convertRectToView(rect, target) { assert.equal(target, win); return { ...rect, x: this.windowX }; },
      superview: { insertSubviewAboveSubview(web) { web.mounted = true; } } };
    return { kind, host, md5 };
  }
  live.doc = pane('doc', 'pdf-A');
  live.map = pane('map');
  const host = vm.createContext({
    INK_SEL: null, INK_HIDDEN: null, INK_MN_NATIVE: null,
    INK_PAGE_HTML: '/*@@INK_PAGE_ID@@*/ null',
    inkLoadPrefs: () => ({ surface: 'map' }), inkSavePrefs: () => {}, inkCanTakeOverMNPen: () => false,
    inkNewId: () => 'page-' + ++id, INK_CLIP: null,
    inkHistoryState: () => ({ count: writes.length }), inkLayersInfo: () => ({}),
    inkSnapNodes: () => [], inkCardRects: () => [], inkSelectionInfo: () => ({}),
    inkApp: () => ({ appVersion: '5' }), inkMarkMNPens: () => {}, inkGuardMNPen: () => {},
    inkCommit: () => {}, inkLog: msg => { throw new Error(msg); },
    Application: { sharedInstance: () => ({ osType: 2 }) },
    UIColor: { clearColor: () => null }, MNInkWebBridge: { new: () => ({}) },
    UIWebView: class {
      constructor(frame) { this.frame = frame; }
      loadHTMLStringBaseURL(html) { this.id = JSON.parse(html); }
      evaluateJavaScript(code) { events.push({ to: this.id, code }); }
      stopLoading() {}
      removeFromSuperview() { this.mounted = false; }
    }
  });
  vm.runInContext(readFileSync(new URL('../addon/src/60-overlay.js', import.meta.url), 'utf8'), host);
  host.inkNativeViewport = () => null;
  host.inkFindViews = () => ({ topicId: 'notebook', ...live, active: live[host.INK_UI?.surface] });
  host.inkSync = host.inkFindViews;
  host.inkCommitStroke = (views, m) => {
    assert.equal(views.active.host, host.INK_UI.host);
    writes.push([views.active.kind, views.active.md5, m.lid]);
    return { id: m.lid };
  };
  host.inkOpenOverlay(addon);
  Object.values(host.INK_PANES).forEach(p => { p.ready = true; });
  const doc = host.INK_PANES.doc, map = host.INK_PANES.map;
  function send(page, seq, ...msgs) {
    host.inkOnPageUrl('mnink://m?' + encodeURIComponent(JSON.stringify({ page: page.pageId, seq, msgs })));
  }
  return { host, live, events, writes, addon, doc, map, send, pane };
}

test('alternating strokes keep the toolbar fixed and persist once to their originating PDF and map', () => {
  const { host, events, writes, doc, map, send } = fixture();
  assert.equal(doc.paired && map.paired, true);
  send(map, 1, { t: 'stroke', lid: 1 });
  send(doc, 1, { t: 'stroke', lid: 1 }, { t: 'paneUsed' });
  send(map, 1, { t: 'stroke', lid: 1 });
  assert.equal(host.INK_UI, map);
  assert.equal(host.INK_EDIT_PAGE, doc);
  assert.deepEqual(writes, [['map', undefined, 1], ['doc','pdf-A',1]]);
  assert.deepEqual(events.filter(e => e.code.includes('ink.ack(')).map(e => e.to),
    [map.pageId, doc.pageId, map.pageId]);
  assert.ok(!events.some(e => e.code.includes('toolbarVisible(')));
  assert.ok(events.some(e => e.to === map.pageId && e.code.includes('toolbarContext({"surface":"doc"')));
});

test('a held map dot is committed before the next PDF stroke and stale timers cannot duplicate it', () => {
  const { map, doc, send, writes, host } = fixture();
  const dot = { t: 'stroke', lid: 1 };
  send(map, 1, { t: 'holdDot', stroke: dot });
  send(doc, 1, { t: 'paneContact' }, { t: 'stroke', lid: 1 });
  send(map, 2, dot);
  assert.deepEqual(writes, [['map', undefined, 1], ['doc','pdf-A',1]]);
  assert.equal(host.INK_UI, map);
});

test('replacing a PDF or hiding a pane revokes its page ID and retains the surviving drawing page', () => {
  const { host, addon, live, doc, map, send, pane, writes } = fixture();
  live.doc = pane('doc', 'pdf-B');
  send(doc, 1, { t: 'stroke', lid: 9 }); // The old PDF delivered a delayed batch.
  const replacement = host.INK_PANES.doc;
  assert.notEqual(replacement, doc);
  assert.equal(doc.web.mounted, false);
  send(doc, 1, { t: 'stroke', lid: 9 });
  send(replacement, 1, { t: 'stroke', lid: 9 });
  assert.deepEqual(writes, [['doc','pdf-B',9]]);
  delete live.map;
  host.inkLayoutOverlay(addon);
  assert.equal(map.web.mounted, false);
  assert.equal(host.INK_UI, replacement);
  assert.equal(replacement.paired, false);
});

test('close waits for a queued stroke on the other pane', () => {
  const { host, writes, events, doc, map, send } = fixture();
  send(map, 1, { t: 'close' });
  assert.ok(doc.web.mounted && map.web.mounted);
  assert.ok(events.some(e => e.to === doc.pageId && e.code.includes('ink.drain(')));
  send(doc, 1, { t: 'stroke', lid: 1 }, { t: 'drained' });
  assert.deepEqual(writes, [['doc', 'pdf-A', 1]]);
  assert.equal(host.INK_UI, null);
  assert.equal(doc.web.mounted || map.web.mounted, false);
});

test('native handwriting copy is map-only, preserves the selection and returns one reply per request', () => {
  const { host, doc, map, send, events, writes } = fixture();
  const selected = { ids: ['a'] };
  host.INK_SEL = selected;
  host.inkNativeHandwriting = views => {
    assert.equal(views.active.kind, 'map');
    return [{ ink: 'pen', pts: [0, 0, 0.5, 1, 1] }];
  };
  const msg = { t: 'copyNativeHandwriting', id: 'copy1' };
  send(doc, 1, msg);
  send(map, 1, msg);
  send(map, 1, msg);
  assert.equal(events.filter(e => e.code.includes('ink.nativeHandwriting(')).length, 1);
  assert.ok(events.some(e => e.to === map.pageId && e.code.includes('"id":"copy1"')));
  assert.deepEqual(writes, []);
  assert.equal(host.INK_SEL, selected);
});

test('tool choice reaches the peer immediately and cross-pane undo updates both pages', () => {
  const { host, map, doc, events, writes, send } = fixture();
  send(doc, 1, { t: 'prefs', prefs: { tool: 'marker1' } });
  assert.ok(events.some(e => e.to === map.pageId && e.code.includes('ink.prefs({"tool":"marker1"})')));
  send(map, 1, { t: 'stroke', lid: 7 });
  send(doc, 2, { t: 'stroke', lid: 7 }, { t: 'paneUsed' });
  host.inkUndoRedo = () => { writes.pop(); };
  map.selection = { ids: ['old'] };
  send(map, 2, { t: 'undo' });
  assert.deepEqual(writes, [['map', undefined, 7]]);
  for (const p of [doc, map]) {
    assert.ok(events.some(e => e.to === p.pageId && e.code.includes('ink.state({"count":1})')));
    assert.ok(events.some(e => e.to === p.pageId && e.code.includes('ink.selection(null)')));
  }
  assert.equal(map.selection, null);
});

test('a peer with old starting preferences cannot restore pen takeover after a toolbar change', () => {
  const { host, map, doc, send } = fixture();
  const seed = { slots: [{ id: 'pen1' }], tool: 'pen1', takeover: true };
  let saved = null;
  const hooked = [];
  host.inkLoadPrefs = () => saved;
  host.inkSavePrefs = next => { saved = next; };
  host.inkHookMNPens = () => hooked.push(saved.takeover);
  send(map, 1, { t: 'prefs', prefs: { takeover: false }, seed });
  send(doc, 1, { t: 'prefs', prefs: { tool: 'eraser' }, seed });
  assert.equal(saved.takeover, false);
  assert.equal(saved.tool, 'eraser');
  assert.deepEqual(hooked, [false]);
  send(map, 2, { t: 'prefs', prefs: { takeover: true } });
  assert.deepEqual(hooked, [false, true]);
});

test('closing the split while a peer drains completes the session without mounting a new drawing page', () => {
  const { host, addon, map, doc, live, send, pane } = fixture();
  send(map, 1, { t: 'close' });
  live.doc = pane('doc', 'pdf-B');
  host.inkLayoutOverlay(addon);
  assert.equal(host.INK_UI, null);
  assert.equal(map.web.mounted || doc.web.mounted, false);
  assert.equal(host.INK_CLOSING, null);
});

test('the toolbar tracks the right-hand window rectangle through reversals, resizing and pane removal', () => {
  const { host, live, events, addon, doc, map, send, pane } = fixture();
  assert.equal(host.INK_TOOLBAR, map);
  live.map.host.windowX = 0;
  live.doc.host.windowX = 500;
  host.inkLayoutOverlay(addon);
  assert.equal(host.INK_TOOLBAR, doc);
  assert.equal(host.INK_EDIT_PAGE, map);
  const before = events.filter(e => e.code.includes('toolbarVisible(')).length;
  live.map.host.frame.width = 280;
  live.doc.host.windowX = 280;
  live.doc.host.frame.width = 720;
  host.inkLayoutOverlay(addon);
  send(map, 1, { t: 'paneContact' }, { t: 'paneUsed' });
  assert.equal(host.INK_TOOLBAR, doc);
  assert.equal(events.filter(e => e.code.includes('toolbarVisible(')).length, before);
  delete live.doc;
  host.inkLayoutOverlay(addon);
  assert.equal(host.INK_TOOLBAR, map);
  live.doc = pane('doc', 'pdf-B');
  live.doc.host.windowX = 280;
  host.inkLayoutOverlay(addon);
  assert.equal(host.INK_TOOLBAR, host.INK_PANES.doc);
  assert.equal(host.INK_EDIT_PAGE, map);
});

test('a left-side lasso selection can be recolored from the fixed toolbar', () => {
  const { host, doc, map, send, events } = fixture();
  const colors = [];
  host.inkLasso = () => host.INK_SEL = { ids: ['pdf-stroke'] };
  host.inkRecolorSelection = color => colors.push([host.INK_UI.surface, ...host.INK_SEL.ids, color]);
  send(doc, 1, { t: 'paneContact' }, { t: 'lasso' }, { t: 'paneUsed' });
  assert.ok(events.some(e => e.to === map.pageId && e.code.includes('toolbarContext({"surface":"doc","selected":true')));
  send(map, 1, { t: 'recolor', surface: 'doc', color: '#112233' });
  send(map, 2, { t: 'paneContact' }, { t: 'paneUsed' });
  send(map, 3, { t: 'recolor', surface: 'doc', color: '#ffffff' }); // A delayed command after switching targets.
  assert.deepEqual(colors, [['doc', 'pdf-stroke', '#112233']]);
});

test('switching to MarginNote’s pen from the fixed toolbar uses the last drawing pane after drain', () => {
  const { host, doc, map, send } = fixture();
  let nativePage = null;
  host.inkUseMNPen = () => { nativePage = host.INK_UI; host.inkCloseOverlay(); };
  send(doc, 1, { t: 'paneContact' }, { t: 'paneUsed' });
  send(map, 1, { t: 'mnPen' });
  send(doc, 2, { t: 'drained' });
  assert.equal(nativePage, doc);
});
