// MarginNote 5.0.3 pane layouts. No notebook data is used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

function view(name, x, y, width, height, children = []) {
  const v = {
    toString: () => '[object ' + name + ']', window: true, alpha: 1, hidden: false,
    frame: { x, y, width, height }, bounds: { x: 0, y: 0, width, height }, subviews: children
  };
  children.forEach(child => { child.superview = v; });
  return v;
}

function documentLayout() {
  const world = vm.createContext({});
  for (const file of ['40-render.js', '50-ops.js']) {
    vm.runInContext(fs.readFileSync(new URL('../addon/src/' + file, import.meta.url), 'utf8'), world);
  }
  const page = (y, h) => view('PDFPageScrollView', 0, y, 960, h);
  const pages = [page(0, 728.8), page(728.8, 112.3), page(841.2, 628.9)];
  const canvas = view('UIView', 0, 0, 960, 6222.1, pages);
  const decoration = view('UIView', 0, 0, 960, 1012, [view('UIView', 0, 0, 960, 3)]);
  const transparent = view('BookTransparentOverlayView', 0, 0, 960, 6222.1);
  const scroll = view('MbUIBookScrollView', 0, 0, 960, 1012, [decoration, canvas, transparent]);
  const doc = { docMd5: 'fixture', currPageIndex: 0, view: view('MbUIBookView', 0, 0, 960, 1012, [scroll]) };
  const study = { readerController: { currentDocumentController: doc } };
  return { world, pages, canvas, scroll, doc, study };
}

test('the MN5 handwriting scroll view owns the nested mind-map canvas and its zoom', () => {
  const { world } = documentLayout();
  const canvas = view('MindMapCanvas', 0, 0, 6400, 6400);
  const content = view('UIView', 0, 0, 6400, 6400, [canvas]);
  const scroll = view('MNHandwritingCanvasView', 0, 0, 640, 800, [content]);
  scroll.contentOffset = { x: 50, y: 80 };
  scroll.zoomScale = 1.25;
  const unrelated = view('OtherHandwritingCanvasView', 0, 0, 640, 800, [view('MindMapCanvas', 0, 0, 640, 800)]);
  const host = view('MindMapScrollView', 0, 0, 640, 800, [unrelated, scroll]);
  const study = { notebookController: { mindmapView: host } };
  const ctx = world.inkFindMap(study);
  assert.equal(ctx?.scroll, scroll);
  assert.equal(ctx.canvas, canvas);
  assert.equal(ctx.host, host);
  assert.deepEqual({ ...world.inkSurfView(ctx) }, { ox: 50, oy: 80, z: 1.25 });

  content.subviews = [];
  assert.equal(world.inkFindMap(study), null);
});

test('MN5 split-pane PDF resolves its actual scrolling pages and preserves page-relative ink', () => {
  const { world, canvas, study } = documentLayout();
  const ctx = world.inkFindDoc(study);
  assert.equal(ctx.canvas, canvas);
  world.inkDocPlaces(ctx); // Page index stabilizes on the next layout tick.
  const places = world.inkDocPlaces(ctx);
  assert.deepEqual(Object.keys(places), ['page:fixture:0', 'page:fixture:1', 'page:fixture:2']);
  world.INK_SURF.doc = { md5: ctx.md5, place: places, root: {superview: canvas} };
  const stroke = world.inkMakeStroke({id: 'new', w: 4}, [480,506,0.2, 486,510,0.85], ctx, {z: 1});
  assert.equal(stroke.a, 'page:fixture:0');
  assert.deepEqual(Array.from(stroke.pts), [500,527.08,0.2, 506.25,531.25,0.85]);
  // Persist/reload against the same page-key and 1000-unit width convention.
  const saved = JSON.parse(JSON.stringify(stroke));
  const replay = world.inkAbsPoints(saved, places[saved.a]);
  assert.ok(Math.abs(replay[0][0] - 480) < 0.01);
  assert.ok(Math.abs(replay[0][1] - 506) < 0.01);
  assert.equal(replay[1][2], 0.85);
});

test('recycled pages do not move ink onto the decoration or a different document', () => {
  const { world, canvas, scroll, doc, study, pages } = documentLayout();
  const ctx = world.inkFindDoc(study);
  world.inkDocPlaces(ctx);
  const places = world.inkDocPlaces(ctx);
  world.INK_SURF.doc = {md5: ctx.md5, place: places, root: {superview: canvas}};
  canvas.subviews = [];
  assert.equal(world.inkFindDoc(study).canvas, canvas);
  assert.deepEqual(Object.keys(world.inkDocPlaces(ctx)), []);
  const next = view('UIView', 0, 0, 960, 6222.1, pages);
  scroll.subviews.push(next);
  assert.equal(world.inkFindDoc(study).canvas, next);
  next.subviews = [];
  doc.docMd5 = 'another-document';
  assert.equal(world.inkFindDoc(study), null);
});

test('pen preview and native path agree through web view insets and zoom on either surface', () => {
  const { world, study, canvas } = documentLayout();
  const content = view('WKContentView', 0, 0, 960, 984);
  const web = view('MNUWebView', 0, 0, 960, 1012, [
    view('WKWebView', 0, 0, 960, 1012, [view('WKScrollView', 0, 0, 960, 1012, [content])])
  ]);
  for (const kind of ['doc', 'map']) {
    const ctx = kind === 'doc' ? world.inkFindDoc(study) : { kind, canvas, host: study.readerController.currentDocumentController.view };
    world.INK_UI = { web, surface: kind };
    const scale = kind === 'doc' ? 1 : 0.106521598995;
    const x = kind === 'doc' ? 0 : -66337.5, y = kind === 'doc' ? 13.5 : -66319.5;
    canvas.convertRectToView = (r, target) => {
      assert.equal(target, content);
      return { x: x + r.x * scale, y: y + r.y * scale, width: r.width * scale, height: r.height * scale };
    };
    const v = world.inkView({ active: ctx });
    const screen = [170, 215], at = world.inkToCanvas(v, ...screen);
    assert.ok(Math.abs(at[0] * scale + x - screen[0]) < 1e-8);
    assert.ok(Math.abs(at[1] * scale + y - screen[1]) < 1e-8);
    const anchors = kind === 'doc' ? { 'page:fixture:0': {x: 8, y: 11, w: 900, h: 700, s: 0.9} } :
      { card: {x: 623550, y: 624100, w: 600, h: 1600, s: 1} };
    world.INK_SURF[kind] = {place: anchors};
    const stroke = world.inkMakeStroke({id: 's', w: 4 / v.z}, [...at, 0.17], ctx, v);
    const [saved] = world.inkAbsPoints(stroke, anchors[stroke.a]);
    assert.ok(Math.abs(saved[0] * scale + x - screen[0]) < 0.01);
    assert.ok(Math.abs(saved[1] * scale + y - screen[1]) < 0.01);
    assert.equal(saved[2], 0.17);
  }
});

test('a visible PDF page remains writable while the reader index changes or its midpoint leaves the page', () => {
  const { world, study, canvas, scroll, pages, doc } = documentLayout();
  const ctx = world.inkFindDoc(study);
  const initial = world.inkDocPlaces(ctx); // a pen stroke before the next timer tick
  assert.equal(world.inkPickPage(initial, 100, 800), 'page:fixture:1');
  const fourth = view('PDFPageScrollView', 0, 1470.1, 960, 280);
  canvas.subviews = [pages[2], fourth];
  // Midpoint already below the last page, and its index hasn't caught up.
  scroll.bounds.y = 1350;
  doc.currPageIndex = 1;
  assert.equal(world.inkPickPage(world.inkDocPlaces(ctx), 150, 1500), 'page:fixture:3');
  doc.currPageIndex = 3;
  assert.equal(world.inkPickPage(world.inkDocPlaces(ctx), 150, 1500), 'page:fixture:3');
  // A reflow invalidates inferred indices. No stale position is reused.
  canvas.bounds.height += 260;
  canvas.subviews = [view('PDFPageScrollView', 0, 1490, 960, 110)];
  assert.deepEqual(Object.keys(world.inkDocPlaces(ctx)), []);
});

test('PDF page mapping spans ordinary gutters and stops at missing recycled pages', () => {
  const { world, study, canvas, scroll, doc } = documentLayout();
  const ctx = world.inkFindDoc(study);
  canvas.subviews = [800, 1110, 2200, 2510].map(y => view('PDFPageScrollView', 0, y, 960, 300));
  doc.currPageIndex = 8;
  scroll.bounds.y = 2200;
  scroll.bounds.height = 400;
  world.inkDocPlaces(ctx);
  const mapped = world.inkDocPlaces(ctx);
  assert.deepEqual(Object.keys(mapped), ['page:fixture:8', 'page:fixture:9']);
  assert.equal(world.inkPickPage(mapped, 10, 2520), 'page:fixture:9');
  assert.equal(world.inkPickPage(mapped, 10, 1120), null);
});

test('indexed PDF spreads resolve both halves across rows, reading directions and recycling', () => {
  const {world, study, canvas, doc} = documentLayout(), ctx = world.inkFindDoc(study);
  const page = (index, x, y) => {
    const p = view('PDFPageScrollView', x, y, 400, 600);
    p.segment = index;
    p.respondsToSelector = sel => sel === 'index';
    p.performSelectorWithObject = (sel, key) => {
      assert.equal(sel, 'valueForKey:');
      assert.equal(key, 'index');
      return p.segment;
    };
    return p;
  };
  // Right-to-left, with independent segment indices even when two segments
  // represent different crops of one original PDF page.
  const left = page(23, 10, 12), right = page(22, 422, 12);
  const next = page(24, 422, 630);
  canvas.subviews = [right, next, left];
  doc.currPageIndex = 21;
  function pick(x, y) { return world.inkPickPage(world.inkDocPlaces(ctx), x, y); }
  assert.equal(pick(160, 42), 'page:fixture:23');
  assert.equal(pick(600, 52), 'page:fixture:22');
  assert.equal(pick(600, 700), 'page:fixture:24');
  assert.equal(pick(418, 52), null);
  left.segment = 36;
  right.segment = 37;
  canvas.subviews.reverse();
  assert.equal(pick(160, 42), 'page:fixture:36');
  assert.equal(pick(600, 52), 'page:fixture:37');
  assert.equal(world.inkDocPlaces(ctx)['page:fixture:22'], undefined);
  for (const invalid of [36, null, undefined, -1, false, 1.5, 'NaN', Number.MAX_SAFE_INTEGER + 1]) {
    right.segment = invalid;
    assert.deepEqual(Object.keys(world.inkDocPlaces(ctx)), []);
  }
  right.segment = 37;
  right.frame.x = 400;
  assert.deepEqual(Object.keys(world.inkDocPlaces(ctx)), [], 'overlapping frames during a turn');
});

test('segment index reads box native scalars and reject the native not-found sentinel', () => {
  const {world} = documentLayout();
  const page = {
    toString: () => '[object PDFPageScrollView]',
    respondsToSelector: sel => sel === 'index',
    valueForKey(key) {
      assert.equal(key, 'index');
      return { respondsToSelector: sel => sel === 'stringValue',
        performSelector: sel => { assert.equal(sel, 'stringValue'); return this.decimal; } };
    }
  };
  for (const [decimal, expected] of [['0', 0], ['15', 15], ['9223372036854775807', null], ['0.5', null]]) {
    page.decimal = decimal;
    assert.equal(world.inkDocSegmentIndex(page), expected);
  }
  assert.equal(world.inkDocSegmentIndex({respondsToSelector: () => false}), undefined);
});

test('MarginNote 5.0.3 page wrappers expose KVC through the object bridge without selector introspection', () => {
  const {world} = documentLayout();
  world.inkApp = () => ({appVersion: '5.0.3'});
  world.INK_PANES = {doc: {nativeStrokeCapability:true,
    nativeHost:{schema:1, status:'verified', version:'5.0.3', build:'50301'}}};
  const slot = view('PDFPageScrollView', 864, 0, 864, 1054);
  let calls = 0, result = 0;
  slot.performSelectorWithObject = (selector, key) => {
    assert.equal(selector, 'valueForKey:');
    assert.equal(key, 'index');
    calls++;
    return result;
  };
  assert.equal(world.inkDocSegmentIndex(slot), 0);
  result = {
    toString: () => '[object __NSCFNumber]',
    performSelector: selector => { assert.equal(selector, 'stringValue'); return '3'; }
  };
  assert.equal(world.inkDocSegmentIndex(slot), 3);
  result = undefined;
  assert.equal(world.inkDocSegmentIndex(slot), null);
  world.inkApp = () => ({appVersion: '4.1'});
  assert.equal(world.inkDocSegmentIndex(slot), undefined);
  assert.equal(calls, 3, 'avoid native KVC on a host with an unknown getter');
  slot.methodSignatureForSelector = selector => selector === 'index' ? {} : null;
  result = 7;
  assert.equal(world.inkDocSegmentIndex(slot), 7);
});

test('a fixed single-page frame can be reused for a new page without reusing its ink', () => {
  const { world, study, canvas, doc } = documentLayout();
  const ctx = world.inkFindDoc(study);
  canvas.subviews = [view('PDFPageScrollView', 0, 0, 960, 1012)];
  assert.ok(world.inkDocPlaces(ctx)['page:fixture:0']);
  doc.currPageIndex = 5;
  assert.equal(world.inkDocPlaces(ctx)['page:fixture:0'], undefined);
  assert.deepEqual(Object.keys(world.inkDocPlaces(ctx)), ['page:fixture:5']);
});

test('turning a zoomed single page while the viewport moves cannot reuse the previous page ID', () => {
  const { world, study, canvas, scroll, doc } = documentLayout();
  const ctx = world.inkFindDoc(study);
  canvas.subviews = [view('PDFPageScrollView', 0, 0, 960, 1150)];
  scroll.bounds.height = 600;
  doc.currPageIndex = 7;
  world.inkDocPlaces(ctx);
  assert.deepEqual(Object.keys(world.inkDocPlaces(ctx)), ['page:fixture:7']);
  // The reader reuses the page view and resets scroll position on a page turn.
  scroll.bounds.y = 180;
  doc.currPageIndex = 8;
  assert.deepEqual(Object.keys(world.inkDocPlaces(ctx)), []);
  assert.deepEqual(Object.keys(world.inkDocPlaces(ctx)), ['page:fixture:8']);
});

test('a replacement document controller must establish its own page sequence', () => {
  const { world, study, canvas, doc } = documentLayout();
  canvas.subviews = [view('PDFPageScrollView', 0, 300, 960, 1150)];
  doc.currPageIndex = 7;
  const first = world.inkFindDoc(study);
  world.inkDocPlaces(first);
  assert.deepEqual(Object.keys(world.inkDocPlaces(first)), ['page:fixture:7']);
  study.readerController.currentDocumentController = {...doc};
  const second = world.inkFindDoc(study);
  assert.deepEqual(Object.keys(world.inkDocPlaces(second)), []);
  assert.deepEqual(Object.keys(world.inkDocPlaces(second)), ['page:fixture:7']);
});

test('unidentified side-by-side pages and recycling pages report a temporary failure distinct from a margin', () => {
  const { world, study, canvas, scroll, doc } = documentLayout();
  const ctx = world.inkFindDoc(study);
  const message = {pts: [10, 15, 1]};
  const left = view('PDFPageScrollView', 0, 0, 400, 700);
  const right = view('PDFPageScrollView', 405, 0, 400, 700);
  canvas.subviews = [left, right];
  world.inkDocPlaces(ctx);
  assert.match(world.inkPageWriteError(ctx, message), /settle/);
  // Identical views can briefly overlap while recycling, including in vertical mode.
  right.frame.x = 0;
  world.inkDocPlaces(ctx);
  assert.match(world.inkPageWriteError(ctx, message), /settle/);
  canvas.subviews = [left];
  world.inkDocPlaces(ctx);
  assert.match(world.inkPageWriteError(ctx, {pts: [410, 15, 1]}), /inside a PDF page/);
  // The scroll view can show two disjoint segments before an intermediate page materializes.
  canvas.subviews = [left, view('PDFPageScrollView', 0, 950, 400, 700)];
  scroll.bounds.y = 650;
  doc.currPageIndex = 3;
  world.inkDocPlaces(ctx);
  assert.match(world.inkPageWriteError(ctx, {pts: [12, 400, 1]}), /settle/);
});

test('unmapped gaps, unidentified spreads, and out-of-page moves do not reuse stale rows', () => {
  const { world, study, pages } = documentLayout();
  const ctx = world.inkFindDoc(study);
  // A vertical layout can center narrower PDF segments.
  pages[1].frame.x = 8;
  pages[1].frame.width = 944;
  world.inkDocPlaces(ctx);
  const places = world.inkDocPlaces(ctx);
  assert.equal(world.inkPickPage(places, 12, 730), 'page:fixture:1');
  assert.equal(world.inkPickPage(places, 0, 730), null);
  world.INK_SURF.doc = { place: places };
  assert.equal(world.inkMakeStroke({id:'outside',w:1}, [-10,10,0.5,-8,12,0.9], ctx, {z:1}), null);
  assert.equal(world.inkMakeStroke({id:'crossing',w:1}, [16,10,0.5,-46,12,0.9], ctx, {z:1}).a, 'page:fixture:0');
  pages[1].frame.x = 960;
  pages[1].frame.y = 0;
  assert.deepEqual(Object.keys(world.inkDocPlaces(ctx)), []);

  const rendered = [], removed = [], errors = [];
  world.inkNoAnim = fn => fn();
  world.inkRenderStroke = s => rendered.push(s.id);
  world.inkUnrenderStroke = id => removed.push(id);
  world.inkCall = (_, message) => errors.push(message);
  world.INK_SEL = {ids:['one','two']};
  world.inkReplaceSelection([{id:'one'}, null], [{id:'one'},{id:'two'}], 'move');
  assert.deepEqual(removed, ['one','two']);
  assert.deepEqual(rendered, ['one','two']);
  assert.deepEqual(world.INK_SEL.ids, ['one','two']);
  assert.equal(errors.length, 1);
});

test('native discovery prefers the live handwriting owner while ordinary and hidden views still exist', () => {
  const { world } = documentLayout();
  const canvas = () => view('MindMapCanvas', 0, 0, 6400, 6400);
  const nativeCanvas = canvas();
  const native = view('MNHandwritingCanvasView', 0, 0, 600, 700,
    [view('UIView', 0, 0, 600, 700, [view('UIView', 0, 0, 600, 700, [nativeCanvas])])]);
  const hidden = view('PKCanvasView', 0, 0, 600, 700, [canvas()]);
  hidden.hidden = true;
  const wrap = view('MapContainerView', 0, 0, 600, 700, [native]);
  const old = view('UIScrollView', 0, 0, 600, 700, [canvas()]);
  const host = view('MindMapScrollView', 0, 0, 600, 700, [old, wrap, hidden]);
  const study = { notebookController: { mindmapView: host } };
  assert.equal(world.inkFindMap(study).canvas, nativeCanvas);
  assert.equal(world.inkMapHandwriting(world.inkFindMap(study)), native);
  wrap.hidden = true;
  const writingOff = world.inkFindMap(study);
  assert.equal(writingOff.scroll, old);
  assert.equal(world.inkMapHandwriting(writingOff), null);
});

test('a visible standalone MarginNote handwriting view is paired only with its own map', () => {
  const { world } = documentLayout();
  const canvas = view('MindMapCanvas', 0, 0, 4096, 4096);
  const ordinary = view('UIScrollView', 0, 0, 700, 800, [canvas]);
  const ink = view('MNHandwritingCanvasView', 0, 0, 700, 800);
  const host = view('MindMapScrollView', 0, 0, 700, 800, [ink, ordinary]);
  const study = { notebookController: { mindmapView: host } };
  assert.equal(world.inkFindMap(study).scroll, ordinary);
  assert.equal(world.inkMapHandwriting(world.inkFindMap(study)), ink);
  host.subviews = [ordinary, view('PKCanvasView', 0, 0, 700, 800)];
  assert.equal(world.inkMapHandwriting(world.inkFindMap(study)), null);
  host.subviews.push(ink, view('MNHandwritingCanvasView', 0, 0, 700, 800));
  assert.equal(world.inkMapHandwriting(world.inkFindMap(study)), null);
});

test('competing map-owning canvases cannot be selected by subview order', () => {
  const {world} = documentLayout();
  const owner = name => view(name, 0, 0, 700, 800, [view('MindMapCanvas', 0, 0, 4096, 4096)]);
  for (const name of ['MNHandwritingCanvasView', 'UIScrollView']) {
    const a = owner(name), b = owner(name);
    const host = view('MindMapScrollView', 0, 0, 700, 800, [a, b]);
    const study = {notebookController:{mindmapView:host}};
    assert.equal(world.inkFindMap(study), null);
    host.subviews.reverse();
    assert.equal(world.inkFindMap(study), null);
    b.hidden = true;
    assert.equal(world.inkFindMap(study).scroll, a);
  }
});

test('a card editor or offset sibling cannot become the map handwriting background', () => {
  const {world} = documentLayout();
  const native = (x, w, children = []) => view('MNHandwritingCanvasView', x, 0, w, 800, children);
  const mapCanvas = view('MindMapCanvas', 0, 0, 4096, 4096, [native(0, 700)]);
  const ordinary = view('UIScrollView', 0, 0, 700, 800, [mapCanvas]);
  const small = native(0, 200), shifted = native(100, 700);
  const cardOwner = native(0, 700, [view('MindMapCanvas', 0, 0, 4096, 4096)]);
  const card = view('CardEditorContainerView', 0, 0, 700, 800, [cardOwner]);
  const modal = view('UIView', 0, 0, 700, 800, [native(0, 700)]);
  const host = view('MindMapScrollView', 0, 0, 700, 800, [ordinary, small, shifted, modal, card]);
  const study = {notebookController:{mindmapView:host}};
  const ordinaryOnly = world.inkFindMap(study);
  assert.equal(ordinaryOnly.canvas, mapCanvas);
  assert.equal(world.inkMapHandwriting(ordinaryOnly), null);
  const background = native(0.25, 699.75);
  host.subviews.push(background);
  background.superview = host;
  assert.equal(world.inkMapHandwriting(world.inkFindMap(study)), background);
});
