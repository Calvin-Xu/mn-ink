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
    inkPDFGesturePage: () => ({key:'page:pdf-A:0'}),
    inkNewId: () => 'page-' + ++id, INK_CLIP: null,
    inkHistoryState: () => ({ count: writes.length }), inkLayersInfo: () => ({}),
    inkSnapNodes: () => [], inkCardRects: () => [], inkSelectionInfo: () => ({}),
    inkApp: () => ({ appVersion: '5' }), inkMarkMNPens: () => {}, inkGuardMNPen: () => {},
    inkHoldNativeMapPage: () => false, inkCommit: () => {}, inkLog: msg => { throw new Error(msg); },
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

test('a new bridge handshake revokes stale host proof, refreshes the correct pane and never copies caller text', () => {
  const {host:w, live, events, doc, map, send} = fixture();
  const getViews = w.inkSync;
  for (const part of ['40-render','59-native-health']) {
    vm.runInContext(readFileSync(new URL('../addon/src/' + part + '.js', import.meta.url), 'utf8'), w);
  }
  const board = {};
  Object.assign(w, {
    INK_VERSION:'0.5.33', inkSync:getViews, inkFindViews:getViews,
    inkApp:() => ({appVersion:'5.0.5'}), inkEnsureNativeSurface() {},
    inkRememberNativeBridge() {}, inkReportNativeRecovery() {}, inkForgetBridgeToken() {},
    UIPasteboard:{generalPasteboard:() => board}, inkHud() {}
  });
  live.doc.paged = doc.nativeBridgeBuild = map.nativeBridgeBuild = true;
  const proof = {schema:1, status:'verified', version:'5.0.5', build:'50501', bridge:'0.5.33'};
  const ready = {t:'nativeStrokeCapability', enabled:true, host:proof};
  w.inkDocPlaces = () => ({one:{entry:{slot:{}, hw:{}}}});
  w.inkPagedWritingTarget = w.inkPagedLoadedTarget = () => 'private layer ID';
  w.inkPreflightDocPage = () => true;
  send(doc, 1, ready);
  assert.equal(w.inkCheckedPDFHost().build, '50501');
  send(doc, 2, {...ready, host:{...proof,status:'incompatible'}});
  assert.equal(w.inkCheckedPDFHost(), null);
  send(map, 1, ready);
  assert.equal(w.inkCheckedPDFHost(), null);
  send(doc, 3, {t:'copyNativeHealth', report:'private layer ID'});
  assert.match(board.string, /incompatible/);
  assert.doesNotMatch(board.string, /private|pdf-A|notebook/);
  send(doc, 4, ready);
  send(doc, 5, {...ready, enabled:false});
  assert.equal(w.inkCheckedPDFHost(), null);
  send(doc, 6, ready);
  const checks = events.filter(e => e.code.includes('ink.nativeHealth('))
    .map(e => [e.to, JSON.parse(e.code.match(/nativeHealth\((.*)\)$/)[1]).code]);
  assert.deepEqual(checks, ['', 'host', '', ''].map(code => [doc.pageId,code]));
});

test('opening the paired Mac toolbar wakes an absent helper once and honors a closed or connected session', () => {
  const {host, map, doc} = fixture();
  const timers = [], requests = [];
  host.NSTimer = {scheduledTimerWithTimeInterval: (_, repeat, callback) => {
    assert.equal(repeat, false); timers.push(callback);
  }};
  host.inkApp = () => ({openURL: url => requests.push(url)});
  host.NSURL = {URLWithString: s => s};
  host.inkWakeTabletBridge(map);
  assert.equal(timers.length, 0, 'unpaired builds do not open a helper');
  map.nativeBridgeBuild = true;
  host.inkWakeTabletBridge(map);
  timers.pop()();
  assert.deepEqual(requests, ['mninktabletbridge://connect']);
  host.inkWakeTabletBridge(map);
  doc.bridgeConnectedThisSession = true;
  timers.pop()();
  doc.bridgeConnectedThisSession = false;
  host.inkWakeTabletBridge(map);
  delete host.INK_PANES.map;
  timers.pop()();
  assert.equal(requests.length, 1);
});

test('live PencilKit scale belongs to the contacted page and its active handwriting layer', () => {
  const { host, events, doc, map, send } = fixture();
  doc.nativeStrokeCapability = map.nativeStrokeCapability = true;
  host.inkActiveLayer = () => 'default';
  host.inkPDFContact = (_ctx, id) => ({id, key:'page:pdf-A:0'});
  const pdfCanvas = {traitCollection:{userInterfaceStyle:2}}, mapCanvas = {traitCollection:{userInterfaceStyle:1}};
  host.inkNativePreviewGeometry = (ctx, contact, x, y) => ctx.kind === 'map' ?
    {scale:0.5,canvas:mapCanvas,origin:{x,y}} : contact.key === 'page:pdf-A:0' ? {scale:2,canvas:pdfCanvas} : null;
  const original = {}, externalEdit = {};
  host.inkGetNativeDrawing = () => original;
  map.nativeRevision = {canvas:mapCanvas,token:'valid-revision',drawing:{containsObject:d => d === original}};
  const req = {t:'nativePreviewContact', lid:12, x:30, y:50, marker:true};
  send(doc, 1, req);
  send(doc, 2, {t:'pdfStrokeContact', lid:12, x:30, y:50}, req);
  send(map, 1, req);
  host.inkGetNativeDrawing = () => externalEdit;
  send(map, 2, req);
  host.inkActiveLayer = () => 'custom';
  send(map, 3, req);
  const replies = events.filter(e => e.code.includes('ink.nativePreviewContact('))
    .map(e => [e.to, JSON.parse(e.code.match(/nativePreviewContact\((.*)\)$/)[1])]);
  assert.deepEqual(replies, [[doc.pageId,{lid:12,scale:0}], [doc.pageId,{lid:12,scale:2,appearance:'dark'}],
    [map.pageId,{lid:12,scale:0.5,baseRevision:'valid-revision',origin:{x:30,y:50},appearance:'light'}],
    [map.pageId,{lid:12,scale:0.5,appearance:'light'}], [map.pageId,{lid:12,scale:0}]]);
});

test('marker contact encodes only nearby native strokes and skips expensive or changed drawings', () => {
  const {host} = fixture();
  const drawing = {}, geometry = {origin:{x:400,y:500},scale:0.5,canvas:{}}, ui = {};
  const near = {path:{count:10}}, subset = {};
  let count = 2, current = drawing, uploads = 0, queries = 0;
  host.inkEditCall = () => count;
  host.inkEditGet = (s, key) => s[key];
  host.inkLocalEraseCandidates = (_ui, source, query, budget) => {
    assert.equal(budget, 1024);
    queries++;
    assert.equal(source, drawing);
    assert.deepEqual(Array.from(query.pts), [400,500]);
    return {indices:[1]};
  };
  host.inkEditStrokes = input => { assert.equal(input, subset); return [near]; };
  host.inkLocalCandidateDrawing = (live, indices, pane) => {
    assert.equal(live, drawing);
    assert.deepEqual(Array.from(indices), [1]);
    assert.equal(pane, ui);
    return subset;
  };
  host.inkPrepareMapUpload = input => {
    assert.equal(input, subset);
    uploads++;
    return {size:3,encoding:'pencilKit',chunk:()=> 'AQID'};
  };
  host.NSSet = {setWithObject: d => ({containsObject: other => d === other})};
  host.inkGetNativeDrawing = () => current;
  assert.deepEqual(JSON.parse(JSON.stringify(host.inkMarkerBackdrop(ui,drawing,geometry))),
    {region:{x:144,y:244,width:512,height:512},encoding:'pencilKit',data:'AQID'});
  current = {};
  assert.equal(host.inkMarkerBackdrop(ui,drawing,geometry), null);
  count = 100_000;
  assert.equal(host.inkMarkerBackdrop(ui,drawing,geometry), null);
  assert.equal(queries, 2);
  assert.equal(uploads, 2);
  ui.nativeStrokeIndex = {match:{containsObject: other => other === drawing}};
  current = drawing;
  assert.ok(host.inkMarkerBackdrop(ui,drawing,geometry), 'A warm index can serve a very large layer');
  assert.equal(queries, 3);
  count = 2;
  near.path.count = 100_000;
  assert.equal(host.inkMarkerBackdrop(ui,drawing,geometry), null);
  assert.equal(uploads, 3);
});

test('each pane holds its native frame through save and releases it once on navigation or completion', () => {
  const {host, events, doc, map, send} = fixture(), rendered = [];
  host.inkRenderStroke = s => rendered.push(s.id);
  host.inkCommitStroke = (_views, m) => {
    const ui = host.INK_UI, stroke = {id:ui.surface + m.lid};
    ui.nativeStrokes = {[stroke.id]:{stroke, previewLid:m.lid, previewUI:ui}};
    return stroke;
  };
  const stroke = {t:'stroke', lid:7, nativePreview:true};
  send(map, 1, stroke);
  send(doc, 1, stroke);
  const acks = () => events.filter(e => e.code.includes('ink.committed(')).map(e => e.to);
  assert.deepEqual(acks(), []);
  send(doc, 2, {t:'nativePreviewRelease', lid:7});
  host.inkFinishNativePreview(map.nativeStrokes.map7, true);
  host.inkFinishNativePreview(map.nativeStrokes.map7, true);
  host.inkFinishNativePreview(doc.nativeStrokes.doc7, true);
  assert.deepEqual(acks(), [doc.pageId,map.pageId]);
  assert.deepEqual(rendered, ['doc7']);
});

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

test('both panes share a single actionable tablet input warning and reset it after permission returns', () => {
  const {host, map, doc, send} = fixture(), notices = [];
  map.nativeBridgeBuild = doc.nativeBridgeBuild = true;
  host.inkHud = (_addon, message) => notices.push(message);
  const missing = {t:'tabletListening', listening:false, permission:false};
  send(map, 1, missing);
  send(doc, 1, missing);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /Enable Input Monitoring/);
  send(doc, 2, {t:'tabletListening', listening:true, permission:true});
  send(map, 2, {t:'tabletListening', listening:false, permission:true});
  assert.equal(notices.length, 2);
  assert.match(notices[1], /Reopen MN Ink Tablet Bridge/);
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

test('shared toolbar history follows the last pen contact and rejects a stale target', () => {
  const {host, map, doc, send} = fixture(), handled = [];
  host.inkUndoRedo = (_addon, redo) => handled.push([host.INK_UI.surface, redo]);
  send(doc, 1, {t:'paneContact'});
  send(map, 1, {t:'undo', surface:'doc'});
  send(map, 2, {t:'paneContact'});
  send(map, 3, {t:'redo', surface:'doc'});
  send(map, 4, {t:'redo', surface:'map'});
  assert.deepEqual(handled, [['doc', false], ['map', true]]);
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

test('temporary map canvas replacement keeps the original paired page and toolbar for pending ink', () => {
  const { host, addon, live, doc, map } = fixture();
  const original = live.map;
  host.inkHoldNativeMapPage = page => page === map;
  delete live.map; // The notebook still owns the host, but its children are changing.
  host.inkLayoutOverlay(addon);
  assert.equal(host.INK_PANES.map, map);
  assert.equal(host.INK_PANES.doc, doc);
  assert.equal(host.INK_TOOLBAR, map);
  live.map = original;
  host.inkLayoutOverlay(addon);
  assert.equal(host.INK_PANES.map, map);
});

test('Done keeps both pages connected until every active native save confirms after WebKit drains', () => {
  const {host, doc, map, send} = fixture();
  map.nativeInFlight = {stroke:{id:'writing'}};
  doc.nativeInFlight = {stroke:{id:'pdf-writing'}};
  send(doc, 1, {t:'close'});
  send(map, 1, {t:'drained'});
  assert.ok(map.web.mounted && doc.web.mounted);
  assert.equal(host.INK_CLOSING.nativePending, true);
  map.nativeInFlight = null;
  host.inkRequestClose(host.INK_CLOSING.source, false);
  assert.equal(host.INK_CLOSING.nativePending, true);
  assert.ok(map.web.mounted && doc.web.mounted);
  doc.nativeInFlight = null;
  host.inkRequestClose(host.INK_CLOSING.source, false);
  assert.equal(host.INK_CLOSING, null);
  assert.ok(!map.web.mounted && !doc.web.mounted);
});
