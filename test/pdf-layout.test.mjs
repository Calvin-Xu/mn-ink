// MarginNote 5.0.3 PDF layout observed in a split study set. No notebook data is used.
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

test('a fixed single-page frame can be reused for a new page without reusing its ink', () => {
  const { world, study, canvas, doc } = documentLayout();
  const ctx = world.inkFindDoc(study);
  canvas.subviews = [view('PDFPageScrollView', 0, 0, 960, 1012)];
  assert.ok(world.inkDocPlaces(ctx)['page:fixture:0']);
  doc.currPageIndex = 5;
  assert.equal(world.inkDocPlaces(ctx)['page:fixture:0'], undefined);
  assert.deepEqual(Object.keys(world.inkDocPlaces(ctx)), ['page:fixture:5']);
});

test('unmapped gaps, unsupported spreads, and out-of-page moves do not reuse stale rows', () => {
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
