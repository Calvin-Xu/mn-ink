import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// MbUIBookScrollView from a live MN5 split reader. WebKit starts 2 pt
// below the reader; its parent may also contribute to the screen transform.
function reader(kind = 'doc', webScale = 1) {
  const world = vm.createContext({});
  for (const name of ['40-render', '50-ops', '60-overlay']) {
    vm.runInContext(readFileSync(new URL('../addon/src/' + name + '.js', import.meta.url), 'utf8'), world);
  }
  const scroll = {
    zoomScale: 1.0587, minimumZoomScale: 0.5, maximumZoomScale: 12.0968,
    contentOffset: { x: 58, y: 1722.5 }, contentSize: { width: 1050.2304, height: 4767.343 },
    bounds: { width: 992, height: 1012 }, contentInset: { top: 15.5, left: 10, right: 5, bottom: 12 },
    setZoomScaleAnimated(z) {
      this.zoomScale = z;
      this.contentSize = { width: 992 * z, height: 4503.016 * z };
      // UIKit can change both offsets while applying its native scale.
      this.contentOffset = { x: 0, y: 130 };
    },
    setContentOffsetAnimated(offset) { this.contentOffset = offset; },
  };
  const input = { window: true, convertRectToView: (r, dest) => {
    assert.equal(dest, scroll);
    return { width: r.width / webScale, height: r.height / webScale };
  } };
  const canvas = { convertRectToView(r, dest) {
    assert.equal(dest, input);
    const {zoomScale: z, contentOffset: o} = scroll;
    return { x: (r.x * z - o.x) * webScale, y: (r.y * z - o.y - 2) * webScale,
      width: r.width * z * webScale, height: r.height * z * webScale };
  } };
  const active = { kind, canvas, scroll };
  world.INK_UI = { surface: kind, inputView: input };
  return { world, scroll, views: { active } };
}

for (const kind of ['doc', 'map']) {
  test(kind + ' zoom uses its native limits and holds the gesture point on the same content', () => {
    const {world, scroll, views} = reader(kind, 1.25);
    const v = world.inkViewInfo(views);
    assert.ok(Math.abs(v.minZ - 0.625) < 1e-8);
    assert.ok(Math.abs(v.maxZ - 12.0968 * 1.25) < 1e-8);
    const anchor = world.inkToCanvas(v, 306, 440);
    world.inkApplyView(views, { s: 1.4, cx: 306, cy: 440, dx: 8, dy: -5 });
    assert.ok(Math.abs(scroll.zoomScale - 1.0587 * 1.4) < 1e-8);
    const pt = world.inkToScreen(world.inkViewInfo(views), ...anchor);
    assert.ok(Math.abs(pt[0] - 314) < 1e-8 && Math.abs(pt[1] - 435) < 1e-8);
    world.inkApplyView(views, { s: 1000, cx: 306, cy: 440 });
    assert.equal(scroll.zoomScale, scroll.maximumZoomScale);
    world.inkApplyView(views, { s: 0.001, cx: 306, cy: 440 });
    assert.equal(scroll.zoomScale, scroll.minimumZoomScale);
  });
}

test('PDF panning respects native content insets and zoomed scroll extents', () => {
  const {world, scroll, views} = reader();
  scroll.adjustedContentInset = { left: 15, top: 20, right: 8, bottom: 18 };
  world.inkApplyView(views, { s: 1, dx: 20000, dy: 20000 });
  assert.deepEqual({ ...scroll.contentOffset }, {x: -15, y: -20});
  world.inkApplyView(views, { s: 1, dx: -20000, dy: -20000 });
  assert.deepEqual({ ...scroll.contentOffset }, {
    x: scroll.contentSize.width - 992 + 8, y: scroll.contentSize.height - 1012 + 18,
  });
});

test('facing pages zoom their own clipped paper around the pointer and pan the magnified page', () => {
  const {world, scroll: inner, views} = reader('doc', 1.25);
  const image = views.active.canvas, input = world.INK_UI.inputView;
  const outer = {zoomScale:1, minimumZoomScale:1, maximumZoomScale:1, contentOffset:{x:0, y:0},
    bounds:{width:620, height:600}, contentSize:{width:1240, height:600},
    setContentOffsetAnimated(p) { this.contentOffset = p; }};
  const projected = input.convertRectToView;
  input.convertRectToView = (r, dest) => dest === outer ? r : projected(r, dest);
  const ctx = views.active = {kind:'doc', paged:true, scroll:outer, canvas:{convertRectToView:r => r}};
  const row = {x:0, y:0, w:600, h:600, clip:{x:300, y:0, width:300, height:600}, entry:{scroll:inner, image}};
  world.inkDocPlaces = () => ({right:row});
  assert.equal(world.inkViewInfo(views).paged, true);
  const anchor = world.inkToCanvas(world.inkSurfView({kind:'doc', scroll:inner, canvas:image}), 306, 440);
  const z = inner.zoomScale;
  world.inkApplyView(views, {s:1.4, cx:306, cy:440, dx:8, dy:-5, hx:24, hy:440});
  assert.equal(inner.zoomScale, z, 'a pinch starting across the gutter ignores the protruding image');
  world.inkApplyView(views, {s:1.4, cx:306, cy:440, dx:8, dy:-5, hx:306, hy:440});
  assert.equal(inner.zoomScale, z * 1.4);
  const result = image.convertRectToView({x:anchor[0], y:anchor[1], width:1, height:1}, input);
  assert.ok(Math.abs(result.x - 314) < 1e-8 && Math.abs(result.y - 435) < 1e-8);
  const oldY = inner.contentOffset.y;
  world.inkApplyView(views, {s:1, dx:0, dy:20, cx:306, cy:440});
  assert.equal(inner.contentOffset.y, oldY - 16);
  assert.deepEqual(outer.contentOffset, {x:0, y:0});
  inner.contentSize.width = inner.bounds.width;
  world.inkApplyView(views, {s:1, dx:-100, dy:0, cx:306, cy:440});
  assert.equal(ctx.scroll.contentOffset.x, 100, 'a horizontal swipe on fitted paper moves the pager');
});

test('a native scale change after a gesture is confirmed once to its drawing page', () => {
  const {world, scroll, views} = reader();
  views.active.host = { frame: { x: 0, y: 0, width: 992, height: 1012 } };
  world.INK_UI.web = { frame: views.active.host.frame };
  world.INK_UI.viewSignature = JSON.stringify(world.inkViewInfo(views));
  const confirmations = [];
  world.inkCall = (key, value) => { assert.equal(key, 'setView'); confirmations.push(value.z); };
  world.inkLayoutPage(views.active);
  scroll.setZoomScaleAnimated(2);
  world.inkLayoutPage(views.active);
  world.inkLayoutPage(views.active);
  assert.deepEqual(confirmations, [2]);
});

test('Catalyst pinch uses the hit pane, normalizes into WKContentView, and releases ownership on focus loss', () => {
  const world = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../addon/src/60-overlay.js', import.meta.url), 'utf8'), world);
  const win = { bounds: { x: 3, y: 5, width: 1200, height: 800 }, keyWindow: true };
  const input = { bounds: { x: 1, y: 2, width: 400, height: 600 } };
  const gestures = [];
  const web = { window: win, addGestureRecognizer: gesture => gestures.push(gesture) };
  const p = { surface: 'doc', web, ready: true, macHost: true };
  const other = { surface: 'map' };
  world.INK_PANES = { doc: p, map: other };
  world.INK_TOOLBAR = other;
  world.INK_SEL = world.INK_HIDDEN = null;
  world.inkApp = () => ({ focusWindow: win });
  world.inkInputView = () => input;
  let allowed = false;
  world.inkNativeHit = (page, m) => {
    assert.equal(page, p);
    assert.equal(m.u, 0.25);
    assert.equal(m.v, 0.5);
    return { ok: allowed };
  };
  world.UIPinchGestureRecognizer = { new: () => ({
    addTargetAction(target, action) { assert.equal(target, delegate); assert.equal(action, 'didPinch:'); },
    locationInView(view) { return view === win ? { x: 303, y: 405 } : { x: 101, y: 452 }; },
  }) };
  const delegate = {};
  world.MNInkTrackpadTarget = { new: () => delegate };
  world.inkInstallTrackpadPinch(p);
  world.inkInstallTrackpadPinch(p);
  assert.equal(gestures.length, 1);
  const gesture = p.trackpadPinch;
  assert.equal(gesture.delegate, delegate);
  assert.equal(gesture.cancelsTouchesInView, false);
  const messages = [];
  world.inkCall = (key, msg) => {
    assert.equal(world.INK_UI, p);
    assert.equal(key, 'trackpadPinch');
    assert.equal(msg.u, 0.25);
    assert.equal(msg.v, 0.75);
    messages.push([msg.phase, msg.scale]);
  };
  function sample(state, scale) {
    Object.assign(gesture, { state, scale });
    world.inkTrackpadPinch(gesture);
  }
  sample(1, 1.01); // the original hit is covered by a native control
  allowed = true;
  sample(2, 1.1);
  sample(3, 1.2);
  sample(1, 1.02);
  sample(2, 1.09);
  sample(3, 1.15);
  sample(1, 1);
  win.keyWindow = false;
  sample(2, 1.2);
  sample(3, 1.3);
  win.keyWindow = true;
  sample(1, 1.04);
  win.keyWindow = false;
  sample(3, 1.25);
  assert.deepEqual(messages, [['begin', 1.02], ['move', 1.09], ['end', 1.15], ['begin', 1], ['cancel', 1.2],
    ['begin', 1.04], ['cancel', 1.25]]);
});
