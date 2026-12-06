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
