// Drive the drawing page in headless Chrome with synthetic pointer events and a
// fake add-on, then check the messages it sent. Usage: node scripts/page-test.mjs [--shot out.png]
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { page, root } from './assemble.mjs';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const shotIdx = process.argv.indexOf('--shot');
const shot = shotIdx > 0 ? path.resolve(process.argv[shotIdx + 1]) : null;
const scenario = process.argv.includes('--popover') ? 'popover' : 'full';

const radicals = JSON.parse(fs.readFileSync(path.join(root, 'test', 'fixtures', 'radicals.json'), 'utf8'));

// Runs inside the page before its own script.
const prelude = `<script>
window.__sent = []; window.__errors = [];
window.onerror = function (m, s, l, c) { __errors.push(m + ' @' + l + ':' + c); };
window.__browserSetPointerCapture = Element.prototype.setPointerCapture;
Element.prototype.setPointerCapture = function () {};
window.__pendingBatches = [];
window.__inkTransport = function (url) {
  var batch = JSON.parse(decodeURIComponent(url.slice(url.indexOf('?') + 1)));
  setTimeout(function () {
    if (window.__fakeAddon) window.__fakeAddon(batch); else __pendingBatches.push(batch);
  }, 2);
};
</script>`;

// Runs after the page script: fake add-on + scenario.
const harness = `<script>
(function () {
  var z = 0.5;
  window.__fakeAddon = function (b) { fakeAddon(b); };
  setTimeout(function () { __pendingBatches.splice(0).forEach(fakeAddon); }, 0);
  var SEL = { n: 2, x: 300, y: 300, w: 100, h: 60 };
  function fakeAddon(batch) {
    batch.msgs.forEach(function (m) {
      __sent.push(m);
      if (m.t === 'ready') ink.init({ prefs: null, nativePinch: true, view: { ox: 100, oy: 50, z: z, minZ: 0.01, maxZ: 2 }, state: { canUndo: false, canRedo: false }, nodes: [400, 300], surface: 'map', surfaces: { map: true, doc: true }, clip: false, storage: 'notebook' });
      if (m.t === 'view') ink.setView({ ox: view.ox, oy: view.oy, z: view.z });
      if (m.t === 'stroke') ink.committed({ lid: m.lid, ok: true, state: { canUndo: true, canRedo: false } });
      if (m.t === 'lasso') ink.lassoResult(m.poly.length === 8 && m.poly[0] > 280 ? SEL : { n: 1, x: 100, y: 100, w: 100, h: 80, shape: { id: 'S1', closed: true, pts: [100, 100, 200, 100, 200, 180, 100, 180], color: '#d7262b', width: 2, alpha: 1, dash: false } });
      if (m.t === 'editEnd') ink.selection({ n: 1, x: 100, y: 100, w: 140, h: 80, shape: { id: 'S1', closed: true, pts: m.pts || [], color: '#d7262b', width: 2, alpha: 1, dash: false } });
      if (m.t === 'xformEnd' || m.t === 'moveEnd') ink.selection(SEL);
      if (m.t === 'copy') ink.clip(2);
      if (m.t === 'dblTap') (m.dots || []).forEach(function (d) { ink.committed({ lid: d.lid, ok: false, state: { canUndo: true, canRedo: false } }); });
      if (m.t === 'pick') ink.picked({ color: '#123456', op: 1 });
      if (m.t === 'cardDrawing') ink.cardDrawing([{ tool: 'pen', b: 'fountain', color: '#1f4fd1', op: 1, size: 3, ps: 0.6, sim: false, shape: false, pts: [100, 100, 0.5, 140, 120, 0.6, 180, 100, 0.5] }]);
      if (m.t === 'layer') ink.layers({ active: m.op === 'add' ? 'L2' : 'default', layers: [{ id: 'default', name: '默认图层', hidden: false, n: 3 }].concat(m.op === 'add' ? [{ id: 'L2', name: '图层 2', hidden: false, n: 0 }] : []) });
    });
    ink.ack(batch.seq);
  }
  var pid = 1;
  function ev(type, x, y, kind, pressure) {
    var e = new PointerEvent(type, { pointerId: kind === 'touch' ? 9 : pid, pointerType: kind || 'pen', clientX: x, clientY: y, pressure: pressure == null ? 0.4 : pressure, button: 0, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, cancelable: true });
    document.getElementById('live').dispatchEvent(e);
  }
  function stroke(pts, kind) {
    ev('pointerdown', pts[0][0], pts[0][1], kind);
    for (var i = 1; i < pts.length; i++) ev('pointermove', pts[i][0], pts[i][1], kind, 0.2 + 0.5 * Math.sin(i / pts.length * Math.PI));
    ev('pointerup', pts[pts.length - 1][0], pts[pts.length - 1][1], kind);
  }
  function tapEl(el) {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }));
    el.click();
  }
  function toolBtn(key) { return document.querySelector('#bar [data-key="' + key + '"]'); }
  var steps = [];
  var out = {};
  function later(ms, fn) { steps.push([ms, fn]); }
  function run() {
    var t = 0;
    steps.forEach(function (s) { t += s[0]; setTimeout(function () { try { s[1](); } catch (e) { __errors.push('step: ' + e.message + ' ' + e.stack); } }, t); });
    setTimeout(function () {
      out.errors = __errors;
      out.sent = __sent.map(function (m) { var c = {}; for (var k in m) c[k] = k === 'pts' || k === 'poly' ? (m[k] ? m[k].length : null) : m[k]; return c; });
      var pre = document.createElement('pre'); pre.id = '__out'; pre.textContent = JSON.stringify(out);
      document.body.appendChild(pre);
    }, t + 200);
  }
  var RAD = ${JSON.stringify(radicals)};
  var SCEN = ${JSON.stringify(scenario)};

  if (SCEN === 'popover') {
    later(50, function () { prefs.grid = 'square'; drawGrid(); });
    later(50, function () { tapEl(toolBtn('pen1')); });
    later(50, function () { out.popover = !!document.querySelector('.pop'); });
    run();
    return;
  }
  // Exercise the three OS paths over the actual canvas. Run without host acks
  // between events so consecutive transforms are coalesced in the real channel.
  var beforeZoom, zoomStart, predictedPoint;
  function webGesture(target, type, x, y, scale) {
    var event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clientX: x, clientY: y, scale: scale });
    target.dispatchEvent(event);
    return event;
  }
  later(60, function () {
    beforeZoom = Object.assign({}, view);
    ink.setView({ ox: 0, oy: 0, z: 1, minZ: 0.25, maxZ: 8 });
    zoomStart = __sent.length;
    function wheel(delta, mod, unit) {
      var opts = { bubbles: true, cancelable: true, clientX: 100, clientY: 150, deltaY: delta, deltaMode: unit || 0 };
      opts[mod] = true;
      cv.dispatchEvent(new WheelEvent('wheel', opts));
    }
    wheel(-1, 'altKey', 1);
    out.optionWheel = Math.abs(view.z - Math.exp(16 / 120)) < 0.00001;
    var z0 = view.z, at = [view.ox / z0, (view.oy + 200) / z0];
    webGesture(cv, 'gesturestart', 0, 200, 1);
    webGesture(cv, 'gesturechange', 0, 200, 1.5);
    wheel(-80, 'ctrlKey'); // a second representation of the same active pinch
    webGesture(cv, 'gestureend', 0, 200, 1.5);
    out.webPinch = Math.abs(view.z / z0 - 1.5) < 0.00001 && Math.abs(toScreen(at[0], at[1])[0]) < 0.00001;
    z0 = view.z;
    var button = toolBtn('settings');
    out.controlPinch = !webGesture(button, 'gesturestart', 100, 200, 1).defaultPrevented;
    webGesture(button, 'gesturechange', 100, 200, 2);
    webGesture(button, 'gestureend', 100, 200, 2);
    out.controlPinch = out.controlPinch && view.z === z0;
  });
  later(60, function () {
    var z0 = view.z;
    function touch(type, id, x) {
      cv.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: id, clientX: x, clientY: 350 }));
    }
    var finger = [(view.ox + 100) / view.z, (view.oy + 350) / view.z];
    touch('pointerdown', 71, 100);
    touch('pointerdown', 72, 180);
    webGesture(cv, 'gesturestart', 140, 350, 1);
    touch('pointermove', 71, 80);
    webGesture(cv, 'gesturechange', 130, 350, 1.25);
    touch('pointermove', 72, 220);
    webGesture(cv, 'gestureend', 150, 350, 1.75);
    touch('pointerup', 71, 80);
    touch('pointerup', 72, 220);
    out.touchPinch = Math.abs(view.z / z0 - 1.75) < 0.00001 && Math.abs(toScreen(finger[0], finger[1])[0] - 80) < 0.00001;
    z0 = view.z;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '-', metaKey: true, bubbles: true, cancelable: true }));
    out.keyZoom = Math.abs(view.z / z0 - 0.8) < 0.00001;
    z0 = view.z;
    ev('pointerdown', 180, 320, 'pen', 0.4);
    cv.dispatchEvent(new WheelEvent('wheel', { deltaY: -60, ctrlKey: true, bubbles: true, cancelable: true }));
    out.inkZoomGuard = view.z === z0;
    ev('pointercancel', 180, 320, 'pen', 0);
    predictedPoint = toScreen(80, 15);
  });
  later(60, function () {
    var p = [80, 15];
    __sent.slice(zoomStart).filter(function (m) { return m.t === 'view'; }).forEach(function (m) {
      p = [(p[0] - m.cx) * m.s + m.cx + m.dx, (p[1] - m.cy) * m.s + m.cy + m.dy];
    });
    out.zoomDelivery = Math.hypot(p[0] - predictedPoint[0], p[1] - predictedPoint[1]) < 0.001;
    ink.setView(beforeZoom);
  });
  function nativeGesture(phase, scale, x, y, time) {
    ink.trackpadPinch({ phase: phase, scale: scale, u: x / W, v: y / H, t: time });
  }
  later(60, function () {
    var x = W / 3, y = H / 2, t = Date.now(), initial = Object.assign({}, view);
    var anchor = [(x + view.ox) / view.z, (y + view.oy) / view.z];
    webGesture(cv, 'gesturestart', x, y, 1); // WebKit reports only begin until later
    nativeGesture('begin', 1, x, y, t);
    nativeGesture('move', 1.25, x, y, t + 2);
    webGesture(cv, 'gesturechange', x, y, 1.25);
    nativeGesture('end', 1.5, x, y, t + 4); // a final sample on lift
    webGesture(cv, 'gesturechange', x, y, 1.5);
    webGesture(cv, 'gestureend', x, y, 1.5);
    out.nativePinch = Math.abs(view.z / initial.z - 1.5) < 0.00001 &&
      Math.hypot(toScreen(anchor[0], anchor[1])[0] - x, toScreen(anchor[0], anchor[1])[1] - y) < 0.00001;
  });
  later(60, function () {
    var x = W / 3, y = H / 2, initialZ = view.z;
    var start = webGesture(cv, 'gesturestart', x, y, 1);
    webGesture(cv, 'gesturechange', x, y, 1.2);
    webGesture(cv, 'gestureend', x, y, 1.2);
    // Deliver the same gesture late, using the time of its actual DOM event.
    var t = performance.timeOrigin + start.timeStamp;
    nativeGesture('begin', 1, x, y, t);
    nativeGesture('move', 1.2, x, y, t + 2);
    nativeGesture('end', 1.2, x, y, t + 3);
    out.lateNativePinch = Math.abs(view.z / initialZ - 1.2) < 0.00001;
  });
  later(60, function () {
    var b = toolBtn('settings').getBoundingClientRect(), x = b.x + b.width / 2, y = b.y + b.height / 2, initialZ = view.z;
    nativeGesture('begin', 1, x, y, Date.now());
    nativeGesture('move', 1.4, x, y, Date.now());
    nativeGesture('end', 1.4, x, y, Date.now());
    out.nativeControl = view.z === initialZ;
    ink.setView(beforeZoom);
  });
  var spreadStart, spreadX, spreadY;
  later(60, function () {
    ink.setView({ox:0, oy:0, z:1, minZ:1, maxZ:1, paged:true});
    spreadStart = __sent.length; spreadX = W / 3; spreadY = H / 2;
    var t = Date.now();
    nativeGesture('begin', 1, spreadX, spreadY, t);
    nativeGesture('move', 1.2, spreadX + 2, spreadY, t + 2);
    nativeGesture('end', 1.4, spreadX + 3, spreadY, t + 4);
  });
  later(60, function () {
    var spread = __sent.slice(spreadStart).filter(function (m) { return m.t === 'view'; });
    out.pagedPinch = view.z === 1 && spread.length > 0 &&
      spread.every(function (m) { return Math.abs(m.hx - spreadX) < 0.001 && Math.abs(m.hy - spreadY) < 0.001; }) &&
      Math.abs(spread.reduce(function (scale, m) { return scale * m.s; }, 1) - 1.4) < 0.00001;
    ink.setView(beforeZoom);
  });
  // 1. plain pen stroke with pressure
  // In a narrow MN5 pane the tool strip scrolls horizontally; Done and the
  // placement grip remain reachable, and open menus clear both native edges.
  later(50, function () {
    ink.toolbarInsets({ top: 120, bottom: 112 });
    bar.style.maxWidth = '420px';
    var strip = bar.querySelector('.barTools'), done = bar.querySelector('.done');
    strip.scrollLeft = strip.scrollWidth;
    toolBtn('settings').click();
    var rect = bar.getBoundingClientRect(), menu = popover.node.getBoundingClientRect();
    out.bottomLayout = rect.bottom === H - 112 && menu.bottom <= rect.top - 9 && menu.top >= 120 &&
      done.getBoundingClientRect().right <= rect.right && strip.scrollWidth > strip.clientWidth;
    tapEl(bar.querySelector('.grip'));
    toolBtn('settings').click();
    rect = bar.getBoundingClientRect(); menu = popover.node.getBoundingClientRect();
    out.topLayout = rect.top === 120 && menu.top >= rect.bottom + 9 && menu.bottom <= H - 112;
    tapEl(bar.querySelector('.grip'));
    bar.style.maxWidth = ''; bar.querySelector('.barTools').scrollLeft = 0;
    ink.toolbarInsets(null);
  });
  later(50, function () {
    var shortPane = { top: 120, bottom: 112 };
    function openSurface(kind, saved) {
      ink.init({ macHost: true, prefs: saved, toolbarInsets: shortPane, surface: kind, surfaces: { map: true, doc: true } });
    }
    var originalCopyCapability = window.mnTabletCanCopyHandwriting;
    window.mnTabletCanCopyHandwriting = function () { return false; };
    openSurface('map');
    var hiddenOffline = nativeCopyButton.hidden;
    window.mnTabletCanCopyHandwriting = function () { return true; };
    window.mnInkCopyCapabilityChanged();
    var shownOnMap = !nativeCopyButton.hidden;
    openSurface('doc');
    out.nativeCopyScope = hiddenOffline && shownOnMap && nativeCopyButton.hidden;
    window.mnTabletCanCopyHandwriting = originalCopyCapability;
    function drag(type, x, y) {
      grip.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 11, pointerType: 'pen',
        clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1 }));
    }
    openSurface('doc', { barTop: true }); // older macOS prefs still get the vertical default
    var rect = bar.getBoundingClientRect(), done = doneButton.getBoundingClientRect();
    out.verticalDock = rect.right === W - 8 && rect.top >= shortPane.top && rect.bottom <= H - shortPane.bottom &&
      done.bottom <= rect.bottom && toolStrip.scrollHeight > toolStrip.clientHeight;
    stripScroll.lastElementChild.click();
    out.penScroll = !stripScroll.hidden && toolStrip.scrollTop > 0;
    toolStrip.scrollTop = toolStrip.scrollHeight;
    toolBtn('settings').click();
    var menu = popover.node.getBoundingClientRect();
    out.verticalMenu = menu.right <= rect.left - 7 && menu.top >= shortPane.top && menu.bottom <= H - shortPane.bottom;
    closePopover();
    drag('pointerdown', rect.left + 15, rect.top + 10);
    drag('pointermove', 20, 0);
    drag('pointerup', 20, 0);
    grip.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
    var moved = bar.getBoundingClientRect(), saved = JSON.parse(JSON.stringify(prefs));
    openSurface('map', saved);
    out.dragPersisted = moved.left === 8 && bar.getBoundingClientRect().left === 8 && !popover;
    grip.click();
    menu = popover.node.getBoundingClientRect();
    out.leftDockMenu = menu.left >= moved.right + 7;
    Array.from(popover.node.querySelectorAll('button')).find(function (b) { return b.textContent === '顶部'; }).click();
    out.dockChoice = dock() === 'top' && bar.getBoundingClientRect().top === shortPane.top;
    grip.click();
    Array.from(popover.node.querySelectorAll('button')).find(function (b) { return b.textContent === '右侧'; }).click();
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    out.keyboardDock = bar.getBoundingClientRect().right === W - 20;
    var beforeCancel = bar.getBoundingClientRect();
    drag('pointerdown', beforeCancel.left + 15, beforeCancel.top + 10);
    drag('pointermove', 25, 30);
    drag('pointercancel', 25, 30);
    out.cancelDock = bar.getBoundingClientRect().right === beforeCancel.right;
    ink.toolbarInsets({ top: shortPane.top, bottom: shortPane.bottom, right: 74 });
    drag('pointerdown', grip.getBoundingClientRect().left + 12, rect.top + 10);
    drag('pointermove', W + 200, rect.top + 10);
    drag('pointerup', W + 200, rect.top + 10);
    out.rightClamped = bar.getBoundingClientRect().right === W - 74 && prefs.barX === 1;
    ink.toolbarInsets({ top: shortPane.top, bottom: shortPane.bottom, right: 42 });
    out.rightResized = bar.getBoundingClientRect().right === W - 42;
    ink.toolbarInsets({ top: shortPane.top, bottom: shortPane.bottom, right: 8 });
    out.innerPaneDock = bar.getBoundingClientRect().right === W - 8;
    // Health alerts share the real tablet hit-test and web input paths. An
    // unsafe destination pauses *new* native pen and eraser contacts only.
    var reports = [], oldHealth = window.mnInkSendHealth;
    window.mnInkSendHealth = function (code) { reports.push(code); };
    ink.nativeViewport({ x: 0, y: 0, width: W, height: H, winWidth: W, winHeight: H });
    var point = { u: 0.5, v: 0.5, w: W, h: H };
    var warning = { code: 'host', versions: 'MarginNote 5.0.5 · MN Ink (test)', report: 'safe report' };
    var host = { schema: 1, version: '5.0.5', status: 'verified' };
    window.mnInkNativeStrokeCapability(true, true, true, 111, true, host);
    ev('pointerdown', W/2, H/2, 'pen');
    ink.nativeHealth(warning);
    var alert = healthPanel.getBoundingClientRect(), copy = healthCopy.getBoundingClientRect();
    var center = {x:copy.left + copy.width/2, y:copy.top + copy.height/2};
    out.healthPreservesContact = !!active && window.mnInkNativeInside(center);
    ev('pointercancel', W/2, H/2, 'pen');
    out.healthLayout = !healthPanel.hidden && alert.top >= shortPane.top && alert.bottom <= H-shortPane.bottom &&
      alert.right < bar.getBoundingClientRect().left && healthPanel.textContent.includes(warning.versions) &&
      healthCopy.title === warning.report && window.mnInkNativeControl(center) === healthCopy &&
      !window.mnInkNativeInside(center);
    healthCopy.click();
    ink.toolbarVisible(false);
    ink.tabletDiagnostics(false);
    out.healthIndependent = !healthPanel.hidden && reports[0] === 'host';
    out.healthPaused = ['host','checking','bridge','layout','page','layer','drawing','map'].every(function (code) {
      ink.nativeHealth({code:code});
      ev('pointerdown', W/2, H/2, 'pen');
      ev('pointerdown', W/2, H/2, 'mouse');
      return !active && penId === null && window.mnInkNativeCheck(point,false) === 'native pen paused' &&
        window.mnInkNativeCheck(point,true) === 'native pen paused';
    });
    ink.toolbarVisible(true);
    tapEl(toolBtn('marker1'));
    ev('pointerdown', W/2, H/2, 'pen');
    window.mnInkNativeEvent('down', {x:W/2,y:H/2}, {pressure:0.7,contact:true,eraser:true}, 81);
    out.healthMarker = !active && !eraser && penId === null;
    tapEl(toolBtn('eraser'));
    ev('pointerdown', W/2, H/2, 'mouse');
    out.healthEraser = !eraser && penId === null;
    tapEl(toolBtn('hand'));
    ev('pointerdown', W/2, H/2, 'mouse');
    out.healthHand = !!handDrag;
    ev('pointerup', W/2, H/2, 'mouse');
    tapEl(toolBtn('pen1'));
    var oldLayers = layersInfo;
    ink.layers({active:'custom', layers:[{id:'custom', name:'custom'}]});
    ev('pointerdown', W/2, H/2, 'pen');
    out.healthCustom = !!active && healthPanel.hidden;
    ev('pointercancel', W/2, H/2, 'pen');
    ink.layers(oldLayers);
    out.healthReview = !healthPanel.hidden && ['save','uncertain','local'].every(function (code) {
      ink.nativeHealth({code:code});
      return !healthPanel.hidden && !window.mnInkNativeCheck(point,false) && !window.mnInkNativeCheck(point,true);
    });
    ink.nativeHealth({code:''});
    out.healthClear = healthPanel.hidden && !window.mnInkNativeCheck(point,false) && reports.at(-1) === '';
    window.mnInkSendHealth = oldHealth;
    ink.init({ macHost: false, prefs: { barTop: false }, surface: 'map', surfaces: { map: true, doc: true } });
    ink.nativeHealth(warning);
    out.healthMacOnly = healthPanel.hidden;
  });
  later(30, function () {
    var copy = __sent.filter(function (m) { return m.t === 'copyNativeHealth'; });
    out.healthCopy = copy.length === 1 && Object.keys(copy[0]).length === 1;
    out.healthHost = __sent.some(function (m) {
      return m.t === 'nativeStrokeCapability' && m.enabled && m.nativeDelta && m.nativeErase && m.nativeCompare &&
        m.canonicalLimit === 111 && m.host && m.host.status === 'verified';
    });
  });
  later(50, function () { stroke([[300, 300], [320, 310], [340, 330], [360, 320], [380, 300], [400, 310]]); });
  // 2. user's √ (auto-tidied)
  later(50, function () { stroke(RAD[1].map(function (p) { return [p[0] + 200, p[1] - 100]; })); });
  // 3. hold to snap a wobbly line, then drag to lengthen it
  later(50, function () {
    ev('pointerdown', 100, 500);
    for (var i = 1; i <= 30; i++) ev('pointermove', 100 + i * 6, 500 + (i % 2) * 1.5);
  });
  later(600, function () { out.snapped = active && active.shape && active.shape.kind; ev('pointermove', 330, 503); ev('pointermove', 360, 505); });
  later(30, function () { out.adjustedEnd = active && active.shape && active.shape.pts[1].map(Math.round); ev('pointerup', 360, 505); });
  // 4. shape tool: rectangle recognised on lift, corner snaps to node (400,300 canvas → screen 100,100); then an arc
  later(50, function () { setTool('shape'); });
  later(30, function () { stroke([[103, 98], [200, 101], [201, 180], [99, 181], [101, 104]]); });
  later(30, function () {
    var arc = []; for (var i = 0; i <= 30; i++) { var a = Math.PI + i / 30 * Math.PI / 2; arc.push([600 + 80 * Math.cos(a), 400 + 80 * Math.sin(a)]); }
    stroke(arc);
  });
  // 5. toolbar eraser, including a quick swipe with a new position at lift
  later(50, function () {
    tapEl(toolBtn('eraser'));
    prefs.eraserMode = 'partial';
    prefs.eraserMarkerOnly = prefs.eraserReturn = true;
    out.toolbarEraseStart = __sent.length;
  });
  later(30, function () {
    ev('pointerdown', 300, 280);
    ev('pointermove', 314, 312);
  });
  later(80, function () {
    var live = __sent.slice(out.toolbarEraseStart);
    out.toolbarErasedDuringContact = live.some(function (m) {
      return m.t === 'erase' && !m.first && m.pts.slice(-2).join(',') === '314,312';
    }) && !live.some(function (m) { return m.t === 'eraseEnd'; });
    ev('pointerup', 330, 340);
  });
  // 6. lasso → single shape → drag node 1
  later(50, function () {
    var msgs = __sent.slice(out.toolbarEraseStart), segments = msgs.filter(function (m) { return m.t === 'erase'; });
    var end = msgs.find(function (m) { return m.t === 'eraseEnd'; });
    out.toolbarErased = !!end && end.rear === false && !end.cancelled && segments.length > 0 &&
      segments.every(function (m, i) { return m.g === end.g && m.rear === false && m.first === (i === 0) &&
        m.mode === 'partial' && m.markerOnly && m.r === prefs.eraserSizes[prefs.eraserSize]; }) &&
      segments[segments.length - 1].pts.slice(-2).join(',') === '330,340' && prefs.tool === 'shape';
    prefs.eraserMarkerOnly = prefs.eraserReturn = false;
    setTool('lasso');
  });
  later(30, function () { stroke([[90, 90], [220, 90], [220, 200], [90, 200]]); });
  later(60, function () { out.selShape = !!(sel && sel.shape); stroke([[200, 100], [230, 100], [240, 101]], 'mouse'); });
  // 7. rectangle lasso → multi selection → rotate via handle, copy, paste by tapping
  later(60, function () { clearSelection(true); prefs.lassoMode = 'rect'; });
  later(30, function () { stroke([[290, 290], [350, 330], [420, 380]]); });
  later(60, function () { out.multiSel = sel ? sel.n : null; var r = rotHandle(sel.box); stroke([[r[0], r[1]], [r[0] + 40, r[1] + 10], [r[0] + 80, r[1] + 40]], 'mouse'); });
  later(60, function () { tapEl(document.getElementById('selCopy')); });
  later(60, function () { clearSelection(true); stroke([[700, 600], [700.5, 600.5]], 'mouse'); });
  later(60, function () { out.pasteShown = getComputedStyle(document.getElementById('pastebar')).display !== 'none'; tapEl(document.getElementById('pasteBtn')); });
  // 8. laser and vanish-mode strokes send nothing
  later(60, function () { setTool('laser'); out.sentBeforeLaser = __sent.length; stroke([[100, 100], [200, 150], [300, 120]], 'mouse'); });
  later(80, function () { out.laserPoints = laser.length; setTool('pen1'); activeSlot().vanish = true; stroke([[100, 300], [200, 330], [300, 310]]); });
  later(60, function () { out.vanishing = vanishing.length; activeSlot().vanish = false; out.noStrokeSent = __sent.slice(out.sentBeforeLaser).filter(function (m) { return m.t === 'stroke'; }).length === 0; });
  // 9. straight 'always', opacity, brush type travel in the stroke message
  later(60, function () { var s = activeSlot(); s.straight = 'always'; s.op = 0.5; s.brush = 'watercolor'; stroke([[100, 400], [150, 420], [200, 390], [260, 430]]); });
  later(60, function () { var m = __sent.filter(function (x) { return x.t === 'stroke'; }).pop(); out.straightMsg = [m.shape, m.op, m.b]; var s = activeSlot(); s.straight = 'off'; s.op = 1; s.brush = 'fountain'; });
  // 10. ruler: a stroke started at the ruler edge comes out straight along it
  later(60, function () { prefs.ruler = true; ruler = { x: 500, y: 300, a: 0, len: 600, th: 64 }; stroke([[400, 336], [450, 345], [500, 330], [560, 350]]); });
  later(60, function () { var m = __sent.filter(function (x) { return x.t === 'stroke'; }).pop(); var ys = []; for (var i = 1; i < m.pts.length; i += 3) ys.push(m.pts[i]); out.rulerFlat = Math.max.apply(null, ys) - Math.min.apply(null, ys); prefs.ruler = false; });
  // 11. eyedropper, clone slot, layers, convert to card
  later(60, function () { startEyedrop(); stroke([[300, 300], [300.5, 300.5]], 'mouse'); });
  later(60, function () { out.picked = activeSlot().color; var n = prefs.slots.length; openPop('slot', toolBtn('pen1'), buildSlotPop()); var clone = Array.from(document.querySelectorAll('.pop .mini')).find(function (b) { return b.textContent === '复制为新工具'; }); tapEl(clone); out.slotsAfterClone = prefs.slots.length - n; closePopover(); });
  later(60, function () { send({ t: 'layer', op: 'add' }); });
  later(60, function () { out.layers = layersInfo.layers.length + ':' + layersInfo.active; send({ t: 'cardDrawing' }); });
  later(120, function () { var m = __sent.filter(function (x) { return x.t === 'createCard'; }).pop(); out.cardPng = m ? m.png.length : 0; });
  // 12. finger pan, two-finger tap = undo (away from pen activity)
  later(900, function () {
    setTool(prefs.slots[0].id);
    ev('pointerdown', 500, 500, 'touch'); ev('pointermove', 520, 530, 'touch'); ev('pointerup', 520, 530, 'touch');
    out.viewAfterPan = [Math.round(view.ox), Math.round(view.oy), view.z];
    var before = __sent.filter(function (x) { return x.t === 'undo'; }).length;
    var a = new PointerEvent('pointerdown', { pointerId: 21, pointerType: 'touch', clientX: 300, clientY: 300, bubbles: true });
    var b = new PointerEvent('pointerdown', { pointerId: 22, pointerType: 'touch', clientX: 340, clientY: 300, bubbles: true });
    cv.dispatchEvent(a); cv.dispatchEvent(b);
    cv.dispatchEvent(new PointerEvent('pointerup', { pointerId: 21, pointerType: 'touch', clientX: 300, clientY: 300, bubbles: true }));
    cv.dispatchEvent(new PointerEvent('pointerup', { pointerId: 22, pointerType: 'touch', clientX: 340, clientY: 300, bubbles: true }));
    out.twoFingerUndoBefore = before;
  });
  later(60, function () { out.twoFingerUndo = __sent.filter(function (x) { return x.t === 'undo'; }).length - out.twoFingerUndoBefore; });
  // 12b. palm rejection: cancelled touches, touches right after the pen
  later(900, function () {
    function t(type, id, x, y) { cv.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, bubbles: true })); }
    out.palmUndoBefore = __sent.filter(function (x) { return x.t === 'undo'; }).length;
    t('pointerdown', 31, 300, 300); t('pointerdown', 32, 340, 300); t('pointercancel', 31, 300, 300); t('pointercancel', 32, 340, 300);
    stroke([[200, 200], [240, 210], [280, 220]], 'pen');
    t('pointerdown', 33, 300, 300); t('pointerdown', 34, 340, 300); t('pointerup', 33, 300, 300); t('pointerup', 34, 340, 300);
    out.viewBeforePalm = __sent.filter(function (x) { return x.t === 'view'; }).length;
    t('pointerdown', 35, 400, 400); t('pointermove', 35, 430, 440); t('pointermove', 35, 470, 480); t('pointerup', 35, 470, 480);
  });
  later(60, function () {
    out.palmUndo = __sent.filter(function (x) { return x.t === 'undo'; }).length - out.palmUndoBefore;
    out.palmPan = __sent.filter(function (x) { return x.t === 'view'; }).length - out.viewBeforePalm;
  });
  // 12c. a fat finger (iPad reports 2× the radius) still pans; a hovering pen does not block fingers
  later(900, function () {
    out.viewBeforeFat = __sent.filter(function (x) { return x.t === 'view'; }).length;
    cv.dispatchEvent(new PointerEvent('pointermove', { pointerId: 40, pointerType: 'pen', clientX: 600, clientY: 600, buttons: 0, pressure: 0, bubbles: true }));
    function f(type, x, y) { cv.dispatchEvent(new PointerEvent(type, { pointerId: 41, pointerType: 'touch', clientX: x, clientY: y, width: 80, height: 90, bubbles: true })); }
    f('pointerdown', 400, 400); f('pointermove', 430, 440); f('pointermove', 470, 480); f('pointerup', 470, 480);
  });
  later(60, function () { out.fatFingerPan = __sent.filter(function (x) { return x.t === 'view'; }).length - out.viewBeforeFat; });
  // 13. hand tool pans with the mouse
  later(60, function () { setTool('hand'); var v0 = view.ox; stroke([[300, 300], [340, 300], [380, 300]], 'mouse'); out.handPanned = Math.round(v0 - view.ox); });
  // 13b. two mouse taps on one spot = double tap (no dots); a single tap = a dot
  later(60, function () { setTool('pen1'); out.sentBeforeTaps = __sent.length; stroke([[600, 600], [600.5, 600.5]], 'mouse'); stroke([[601, 600], [601.3, 600.2]], 'mouse'); });
  later(60, function () { var m = __sent.slice(out.sentBeforeTaps); out.dblTap = m.map(function (x) { return x.t; }).join(','); stroke([[700, 600], [700.5, 600.5]], 'mouse'); });
  later(450, function () { var m = __sent.slice(out.sentBeforeTaps); out.afterSingle = m.map(function (x) { return x.t; }).join(','); });
  // 13c. with card frames known: a dot off the cards lands at once, a dot on a card waits
  later(60, function () {
    var c = function (x, y) { return [(x + view.ox) / view.z, (y + view.oy) / view.z]; };
    var a = c(560, 560), b = c(640, 640);
    ink.cards([a[0], a[1], b[0] - a[0], b[1] - a[1]]);
    out.sentBeforeOff = __sent.length; stroke([[300, 650], [300.5, 650.5]], 'mouse');
  });
  later(30, function () { out.offCardDot = __sent.slice(out.sentBeforeOff).map(function (x) { return x.t; }).join(','); out.sentBeforeOn = __sent.length; stroke([[600, 600], [600.5, 600.5]], 'mouse'); });
  later(30, function () { out.onCardHeld = __sent.slice(out.sentBeforeOn).map(function (x) { return x.t; }).join(','); });
  later(450, function () { out.onCardLater = __sent.slice(out.sentBeforeOn).map(function (x) { return x.t; }).join(','); });
  // 14. every popover opens; palette hex input; size slider
  later(60, function () {
    ['shape', 'eraser', 'lasso'].forEach(function (k) { setTool(k); tapEl(toolBtn(k)); out['pop_' + k] = !!document.querySelector('.pop'); closePopover(); });
    setTool('pen1'); tapEl(toolBtn('pen1')); out.pop_slot = !!document.querySelector('.pop .brushes'); closePopover();
    tapEl(toolBtn('layers')); out.pop_layers = !!document.querySelector('.pop .layer'); closePopover();
    tapEl(toolBtn('settings')); out.pop_settings = !!document.querySelector('.pop .toggle'); closePopover();
    var sw = document.querySelector('.sw.on') || document.querySelector('.sw'); tapEl(sw); tapEl(document.querySelector('.sw.on') || sw);
    var hex = document.querySelector('.hexrow input[type=text]');
    if (hex) { hex.value = '#12AB34'; hex.dispatchEvent(new Event('input')); tapEl(document.querySelector('.hexrow .mini')); }
    out.hexApplied = activeSlot().color;
    out.surfaceSwitch = !!document.querySelector('.surf');
  });
  // A tablet may reach WebKit as a pen or as a mouse supplemented by the
  // native bridge. Inspect the actual stored stroke messages in both cases.
  later(70, function () {
    closePopover();
    setTool('pen1');
    prefs.scribbleErase = false;
    prefs.eraserReturn = true;
    prevTool = 'marker1';
    out.tabletStart = __sent.length;
    var lookup = window.mnTabletSampleForEvent, dispatch = window.mnTabletDispatchEvent;
    var queue = [], phase = 'dom';
    window.mnTabletDispatchEvent = function (_, deliver) { queue.push(deliver); };
    window.mnTabletSampleForEvent = function (e) {
      if (phase === 'inverted') return { pressure: 0.7, contact: true, eraser: true };
      if (phase === 'late' && e.type === 'pointermove') return { pressure: 0.7, contact: true, eraser: true };
      if (phase === 'sparse') return e.clientX === 140 ? null : { pressure: (e.clientX - 100) / 100 + 0.0004, contact: true, eraser: false };
      if (phase === 'native') return { pressure: (e.clientX - 100) / 100, tiltX: e.clientX === 140 ? 45 : 0,
        tiltY: 0, contact: true, eraser: false };
      if (phase === 'hover') return { pressure: 0, contact: false, eraser: true };
      return null;
    };
    function line(kind, invButton, mask) {
      [[110, 'pointerdown'], [140, 'pointermove'], [190, 'pointermove'], [190, 'pointerup']].forEach(function (point) {
        cv.dispatchEvent(new PointerEvent(point[1], {
          pointerId: 82, pointerType: kind, isPrimary: true, clientX: point[0], clientY: 280,
          pressure: kind === 'mouse' ? 0.5 : phase === 'dom' ? (point[0] - 100) / 100 : 0.07,
          button: point[1] === 'pointermove' ? -1 : invButton,
          buttons: point[1] === 'pointerup' ? 0 : mask, bubbles: true
        }));
      });
      queue.splice(0).forEach(function (deliver) { deliver(); });
    }
    ink.init({ prefs: { tabletDiagnostics: true } }); // A saved pre-0.5.8 debug setting.
    window.mnInkNativeStatus('captured');
    out.quietOnOpen = getComputedStyle(tabletReadout).display === 'none' && !tabletReadout.textContent;
    setTabletDiagnostics(true);
    out.debugVisible = getComputedStyle(tabletReadout).display !== 'none';
    line('pen', 0, 1);
    line('pen', 5, 1);  // changed button only
    line('pen', 0, 32); // pressed-buttons mask only
    phase = 'native';
    line('mouse', 0, 1);
    out.tabletReadout = tabletReadout.textContent;
    line('pen', 0, 1); // Catalyst reports a pen with its own pressure scale
    out.catalystReadout = tabletReadout.textContent;
    line('touch', 0, 1);
    phase = 'sparse'; // WebKit supplies a different scale between native samples
    line('pen', 0, 1);
    phase = 'inverted';
    line('mouse', 0, 1);
    line('pen', 0, 1); // physical eraser still reports a normal tip in WebKit
    line('touch', 0, 1);
    phase = 'late';
    line('mouse', 0, 1);
    phase = 'hover'; // stale native hover must not turn a mouse into an eraser
    line('mouse', 0, 1);
    out.afterInvert = prefs.tool;
    setTabletDiagnostics(false);
    window.mnInkNativeStatus('captured');
    out.quietAfterDebug = getComputedStyle(tabletReadout).display === 'none' && !tabletReadout.textContent;
    window.mnTabletSampleForEvent = lookup;
    window.mnTabletDispatchEvent = dispatch;
  });
  later(120, function () {
    var msgs = __sent.slice(out.tabletStart);
    out.tabletErases = msgs.filter(function (m) { return m.t === 'eraseEnd'; }).length;
    out.rearGroups = msgs.filter(function (m) { return m.t === 'eraseEnd'; }).every(function (end) {
      var segments = msgs.filter(function (m) { return m.t === 'erase' && m.g === end.g; });
      return !!end.g && end.rear && !end.cancelled && segments.length > 0 && segments.every(function (m, i) {
        return m.rear && m.first === (i === 0);
      });
    });
    out.tabletStrokes = msgs.filter(function (m) { return m.t === 'stroke'; }).map(function (m) {
      return { sim: m.sim, linearPressure: m.linearPressure, p: m.pts.filter(function (_, i) { return i % 3 === 2; }) };
    });
  });
  later(60, function () {
    var lookup = window.mnTabletSampleForEvent, dispatch = window.mnTabletDispatchEvent;
    out.cancelStart = __sent.length;
    var queued = [], defer = false, inverted = true;
    window.mnTabletDispatchEvent = function (_, cb) { if (defer) queued.push(cb); else cb(); };
    window.mnTabletSampleForEvent = function () { return { pressure: 0.6, eraser: inverted, contact: true }; };
    function event(type, x, buttons) {
      cv.dispatchEvent(new PointerEvent(type, { pointerId: 95, pointerType: 'mouse', clientX: x, clientY: 420,
        button: 0, buttons: buttons, pressure: 0.5, bubbles: true }));
    }
    event('pointerdown', 100, 1);
    event('pointermove', 200, 1);
    window.mnTabletCancelContact();
    event('pointermove', 800, 0);
    event('pointerup', 800, 0);
    event('pointerdown', 101, 1);
    window.dispatchEvent(new Event('blur'));
    event('pointermove', 810, 1);
    event('pointerdown', 102, 1);
    event('pointermove', 820, 0); // first sign of lost contact is a hover
    event('pointerdown', 103, 1);
    event('lostpointercapture', 830, 0);
    event('pointermove', 830, 1);
    // A normal physical lift closes the group and keeps its buffered tail.
    event('pointerdown', 104, 1);
    event('pointermove', 240, 1);
    defer = true;
    event('pointerup', 240, 0);
    event('lostpointercapture', 240, 0);
    queued.splice(0).forEach(function (cb) { cb(); });
    defer = false;
    event('pointerdown', 105, 1);
    event('pointermove', 236, 1);
    window.mnTabletCancelContact(true); // The macOS tip-up preceded DOM pointerup.
    event('pointerup', 236, 0);
    defer = true;
    // No queued down callback may revive a gesture after focus loss.
    event('pointerdown', 840, 1);
    window.dispatchEvent(new Event('blur'));
    queued.splice(0).forEach(function (cb) { cb(); });
    defer = false;
    inverted = false;
    event('pointerdown', 110, 1);
    event('pointermove', 130, 1);
    window.mnTabletCancelContact(); // lose an uncommitted pen preview
    event('pointerup', 130, 0);
    window.mnTabletSampleForEvent = function () { return null; };
    event('pointerdown', 140, 1);
    event('pointermove', 160, 1);
    window.mnTabletCancelContact(); // ordinary mouse survives a helper reconnect
    event('pointerup', 160, 0);
    window.mnTabletSampleForEvent = lookup;
    window.mnTabletDispatchEvent = dispatch;
  });
  later(100, function () {
    var msgs = __sent.slice(out.cancelStart), xs = [];
    msgs.filter(function (m) { return m.t === 'erase'; }).forEach(function (m) {
      for (var i = 0; i < m.pts.length; i += 2) xs.push(m.pts[i]);
    });
    out.cancelErases = msgs.filter(function (m) { return m.t === 'eraseEnd'; }).length;
    out.rearCancelled = msgs.filter(function (m) { return m.t === 'eraseEnd'; }).map(function (m) { return m.cancelled; });
    out.eraseFurthest = Math.max.apply(null, xs);
    out.cancelStrokes = msgs.filter(function (m) { return m.t === 'stroke'; }).map(function (m) { return m.sim; });
  });
  later(50, function () {
    out.liftStart = __sent.length;
    function pen(type, x, buttons, pressure) {
      cv.dispatchEvent(new PointerEvent(type, { pointerId: 96, pointerType: 'pen', clientX: x, clientY: 420,
        button: 0, buttons: buttons, pressure: pressure, bubbles: true }));
    }
    pen('pointerdown', 100, 1, 0.2);
    pen('pointermove', 120, 0, 0.6); // a real contact despite a missing button bit
    pen('pointermove', 680, 0, 0);   // one ambiguous sample mid-stroke
    pen('pointermove', 130, 1, 0.4);
    pen('pointermove', 700, 0, 0);   // hover delivered ahead of pointerup
    pen('pointerup', 700, 0, 0);
    var lookup = window.mnTabletSampleForEvent;
    window.mnTabletSampleForEvent = function () { return { pressure: 0.4, eraser: false, contact: true }; };
    pen('pointerdown', 160, 1, 0.3);
    pen('pointermove', 182, 1, 0.6);
    window.mnTabletCancelContact(true); // paired bridge observed a tip-up before proximity exit
    pen('pointerup', 184, 0, 0);
    window.mnTabletSampleForEvent = lookup;
  });
  var realTransport, retryBatches;
  later(70, function () {
    out.liftPaths = __sent.slice(out.liftStart).filter(function (m) { return m.t === 'stroke'; })
      .map(function (m) { return m.pts.filter(function (_, i) { return i % 3 === 0; }); });
    out.captureStart = __sent.length;
    // Synthetic pen ids do not exist in the browser's capture table. Exercise
    // that real DOM exception and release both inside and outside the canvas.
    cv.setPointerCapture = window.__browserSetPointerCapture;
    [101, 102].forEach(function (id) {
      function pointer(target, type, x) {
        target.dispatchEvent(new PointerEvent(type, { pointerType: 'pen', pointerId: id, clientX: x,
          clientY: 490, pressure: 0.4, buttons: type === 'pointerup' ? 0 : 1, bubbles: true }));
      }
      pointer(cv, 'pointerdown', 30);
      if (!uncapturedPointers.has(id)) throw new Error('Capture rejection was not exercised');
      var releaseTarget = id === 101 ? cv : document.body;
      pointer(releaseTarget, 'pointermove', 55);
      pointer(releaseTarget, 'pointerup', 55);
      if (uncapturedPointers.has(id) || penId !== null) throw new Error('Missed the release of an uncaptured pen');
    });
    delete cv.setPointerCapture;
  });
  later(70, function () {
    out.capturePaths = __sent.slice(out.captureStart).filter(function (m) { return m.t === 'stroke'; })
      .map(function (m) { return m.pts.filter(function (_, i) { return i % 3 === 0; }); });
    out.popupStrokeStart = __sent.length;
    var lookup = window.mnTabletSampleForEvent;
    ['pen', 'tablet mouse', 'mouse', 'touch'].forEach(function (kind) {
      openPop('slot', toolBtn('pen1'), buildSlotPop());
      window.mnTabletSampleForEvent = function () {
        return kind === 'tablet mouse' ? { pressure: 0.55, eraser: false, contact: true } : null;
      };
      stroke([[180, 420], [202, 430]], kind === 'tablet mouse' ? 'mouse' : kind);
      if (popover) throw new Error('The drawing contact did not dismiss the popover');
    });
    window.mnTabletSampleForEvent = lookup;
  });
  later(70, function () {
    out.popupStrokes = __sent.slice(out.popupStrokeStart).filter(function (m) { return m.t === 'stroke'; }).length;
    ink.pairedPanes(true);
    var selected = activeSlot(), savedMap = selected.sizeMap, savedDoc = selected.sizeDoc;
    var initial = bar.getBoundingClientRect();
    selected.sizeMap = 2.2; selected.sizeDoc = 1.2;
    ink.toolbarContext({ surface: 'doc', selected: false, canUndo: true, canRedo: false });
    tapEl(bar.querySelectorAll('.size')[2]);
    out.fixedSizes = selected.sizeMap === 2.2 && selected.sizeDoc === SIZE_PRESETS.pen[2];
    setTool('lasso');
    ink.toolbarContext({ surface: 'doc', selected: true, canUndo: true, canRedo: false });
    out.remoteRecolorStart = __sent.length;
    tapEl(bar.querySelector('.sw'));
    var final = bar.getBoundingClientRect();
    out.fixedPosition = initial.x === final.x && initial.y === final.y && !bar.hidden;
    selected.sizeMap = savedMap; selected.sizeDoc = savedDoc;
    setTool('pen1');
    ink.toolbarContext({ surface: 'map', selected: false, canUndo: true, canRedo: false });
  });
  later(70, function () {
    out.remoteRecolor = __sent.slice(out.remoteRecolorStart).some(function (m) { return m.t === 'recolor' && m.surface === 'doc'; });
    out.seamStart = __sent.length;
    ink.pairedPanes(true);
    stroke([[W - 40, 310], [W - 20, 311], [W + 8, 310], [W - 4, 310]]);
    ink.pairedPanes(false);
  });
  later(70, function () {
    out.seam = __sent.slice(out.seamStart).filter(function (m) { return m.t === 'stroke'; })
      .map(function (m) { return m.pts.filter(function (_, i) { return i % 3 === 0; }).map(function (x) { return W - x; }); });
    realTransport = transport;
    retryBatches = [];
    transport = function (url) {
      retryBatches.push(JSON.parse(decodeURIComponent(url.slice(url.indexOf('?') + 1))));
      if (retryBatches.length > 1) realTransport(url);
    };
    stroke([[100, 530], [125, 540]]);
    stroke([[200, 530], [225, 540]]);
  });
  later(2000, function () {
    transport = realTransport;
    out.retryStable = retryBatches.length === 3 &&
      JSON.stringify(retryBatches[0]) === JSON.stringify(retryBatches[1]) &&
      retryBatches[2].seq === retryBatches[1].seq + 1 &&
      retryBatches[2].msgs.length === 1 && retryBatches[2].msgs[0].pts[0] === 200;
    ink.pairedPanes(false);
    out.prefSwitchStart = __sent.length;
    ink.penTakeoverAvailable(false);
    out.takeoverUnavailableHidden = !buildSettingsPop().querySelector('[aria-label="接管 MN 自带的书写按钮"]');
    ink.penTakeoverAvailable(true);
    var toggle = buildSettingsPop().querySelector('[aria-label="接管 MN 自带的书写按钮"]');
    tapEl(toggle);
  });
  // Exercise an actual image decode and canvas composite independently of the
  // Swift image tests. Hold the second reply across lift and start a new pen.
  var previewCalls = [], testPNG, previewStroke, previewTool, previewSlot, priorStraight, priorRadical, priorLayer;
  later(20, function () {
    previewTool = prefs.tool; prefs.tool = 'pen1'; previewSlot = activeSlot();
    priorStraight = previewSlot.straight; previewSlot.straight = 'off';
    priorRadical = prefs.autoRadical; prefs.autoRadical = false;
    priorLayer = layersInfo.active; layersInfo.active = 'default';
    var image = document.createElement('canvas'); image.width = image.height = 2;
    var ctx = image.getContext('2d'); ctx.fillStyle = '#31cebf'; ctx.fillRect(0,0,2,2);
    testPNG = image.toDataURL('image/png').split(',')[1];
    window.mnTabletCanPreviewPen = function () { return true; };
    window.mnTabletRequestPenPreview = function (wire, reply) { previewCalls.push({wire:wire,reply:reply}); return true; };
    ev('pointerdown', 300, 495);
    previewStroke = active;
    ink.nativePreviewContact({lid:active.lid, scale:0.5, appearance:'dark', baseRevision:'old', origin:{x:12,y:34}});
    draw();
    out.nativeDotPure = active.pts.length === 1 && previewCalls[0].wire.stroke.pts.length === 10;
    ev('pointermove', 267, 480); ev('pointermove', 243, 480); draw();
    out.previewCoalesces = previewCalls.length === 1;
    previewCalls[0].reply(testPNG);
  });
  later(45, function () {
    draw();
    var frame = previewCalls[0].wire, update = previewCalls[1].wire;
    function pixel(x,y) { return Array.from(g.getImageData(Math.floor(x*DPR),Math.floor(y*DPR),1,1).data); }
    out.stablePrefix = pixel(300,495).join(',') === '49,206,191,255';
    var tail = g.getImageData(Math.floor(243*DPR),Math.floor(471*DPR),Math.ceil(22*DPR),Math.ceil(19*DPR)).data;
    out.liveTail = tail.some(function (v,i) { return i % 4 === 3 && v > 0; });
    out.previewGeometry = update.appearance === 'dark' && !update.baseRevision && !update.origin && frame.stroke.seed === active.seed &&
      frame.stroke.seed === update.stroke.seed && update.stroke.pts[0] === 0 && update.stroke.pts[1] === 0 &&
      update.stroke.pts[5] === -16.5 && update.stroke.pts[6] === -7.5 &&
      update.rect.x < frame.rect.x && update.rect.width * update.scale <= 4096;
    ev('pointerup', 243, 480);
    out.previewAtLift = pending.get(previewStroke.lid) === previewStroke && previewStroke.preview.owned;
    ink.committed({lid:previewStroke.lid, ok:true});
    ev('pointerdown', 400, 510);
    previewCalls[1].reply(testPNG);
    out.stalePreview = !pending.has(previewStroke.lid) && !active.preview.frame;
    ev('pointercancel', 400, 510);
    prefs.tool = prefs.slots.find(function (slot) { return slot.kind === 'marker'; }).id;
    ev('pointerdown', 300.14, 510.24);
    var msg = strokeMsg(active);
    out.markerAnchor = {lid:active.lid, x:msg.pts[0], y:msg.pts[1]};
    ink.nativePreviewContact({lid:active.lid, scale:2, baseRevision:'test-page', origin:{x:-20.5,y:14}});
    var marker = penPreviewRequest(active).wire;
    ink.nativePreviewContact({lid:active.lid, scale:2, baseRevision:'other', origin:{x:3}});
    var isolated = penPreviewRequest(active).wire;
    out.markerContext = marker.stroke.ink === 'marker' && marker.baseRevision === 'test-page' &&
      marker.origin.x === -20.5 && marker.origin.y === 14 && !isolated.baseRevision && !isolated.origin;
    ev('pointercancel', 300.14, 510.24);
    layersInfo.active = 'other';
    ev('pointerdown', 400, 510); out.layerFallback = !active.preview; ev('pointercancel', 400, 510);
    layersInfo.active = priorLayer;
    delete window.mnTabletCanPreviewPen; delete window.mnTabletRequestPenPreview;
    prefs.tool = previewTool; previewSlot.straight = priorStraight; prefs.autoRadical = priorRadical;
  });
  later(20, function () {
    out.markerContact = __sent.some(function (m) {
      return m.t === 'nativePreviewContact' && m.marker && m.lid === out.markerAnchor.lid &&
        m.x === out.markerAnchor.x && m.y === out.markerAnchor.y;
    });
    out.takeoverSent = __sent.slice(out.prefSwitchStart).some(function (m) {
      return m.t === 'prefs' && m.prefs.takeover === false;
    });
    var savedSurface = surface;
    surface = 'doc';
    ev('pointerdown', 400, 365);
    ev('pointermove', 460, 365);
    var lid = active.lid;
    ink.pdfStrokeClip({lid:lid, rect:[380,340,50,50]});
    var preview = document.createElement('canvas'); preview.width = 500; preview.height = 390;
    var previewContext = preview.getContext('2d');
    paintStroke(previewContext, active);
    out.pdfPreviewClipped = previewContext.getImageData(415,365,1,1).data[3] > 0 &&
      previewContext.getImageData(445,365,1,1).data[3] === 0;
    ev('pointerup',460,365);
    out.pdfContactLid = lid;
    surface = savedSurface;
  });
  later(30, function () {
    var down = __sent.findIndex(function (m) { return m.t === 'pdfStrokeContact' && m.lid === out.pdfContactLid && m.x === 400 && m.y === 365; });
    var up = __sent.findIndex(function (m) { return m.t === 'stroke' && m.lid === out.pdfContactLid; });
    out.pdfContactOrder = down >= 0 && up > down;
    out.heldSwitchStart = __sent.length;
    var savedActive = active, savedSurface = surface;
    surface = 'map';
    active = { pts: [], tiltStrength: 0 };
    pushPoint(1, 1, 0.2, { tiltX: -3.125, tiltY: 0 });
    pushPoint(1, 1, 0.6, { tiltX: 32.375, tiltY: -2 });
    pushPoint(2, 2, 0.6, { tiltX: 0, tiltY: 0 }, true);
    var nativePen = strokeMsg(active);
    active = { pts: [], tiltStrength: 0 };
    pushPoint(1, 1, 0.7, { tiltX: 0, tiltY: 0 });
    var nativeDot = strokeMsg(active);
    out.rawPenAngles = [nativePen.rawTilt, nativeDot.rawTilt, !!nativePen.tilt, !!nativeDot.tilt];
    surface = 'doc';
    active = {pts: [], tiltStrength: 0};
    pushPoint(1, 1, 0.35, {tiltX: 12.375, tiltY: -4.625});
    out.rawPdfAngles = strokeMsg(active).rawTilt;
    active = savedActive; surface = savedSurface;
    // A full 192 KiB native chunk must stay out of custom navigation URLs.
    // Keep the drawing page mounted until the host finishes the pen-up.
    var transferring = false, chunk = '/'.repeat(256 * 1024);
    window.mnTabletIsTransferringMap = function () { return transferring; };
    window.mnTabletMapTransfer = function (request) {
      if (request.op === 'finish') { transferring = false; mnInkMapIdle(); return; }
      transferring = true;
      setTimeout(function () { mnInkMapReply({ id: request.id, op: 'chunk', index: 0, data: chunk }); }, 5);
    };
    var original = window.__fakeAddon;
    window.__fakeAddon = function (batch) {
      batch.msgs.forEach(function (m) {
        if (m.t === 'stroke') MNInk.mapTransfer({ id: 'last-dot', op:'start', size:0, origin:{x:5,y:8}, strokes:[{}] });
        if (m.t === 'mapTransfer') {
          out.pulledBody = !m.data && m.index === 0 && MNInk.takeMapChunk('unrelated') === null &&
            MNInk.takeMapChunk(m.ref) === chunk;
          out.releasedBody = MNInk.takeMapChunk(m.ref) === null;
          setTimeout(function () { MNInk.mapTransfer({ id: m.id, op:'finish' }); }, 5);
        }
      });
      original(batch);
    };
    stroke([[600, 600], [600.5, 600.5]], 'pen');
    out.heldBeforeSwitch = !!heldTap;
    prefs.gridSnap = !prefs.gridSnap;
    savePrefs();
    ink.drain();
  });
  later(30, function () {
    out.heldSwitch = __sent.slice(out.heldSwitchStart).map(function (m) { return m.t; });
    out.drainedPrefKeys = Object.keys(__sent.slice(out.heldSwitchStart).find(function (m) { return m.t === 'prefs'; }).prefs);
  });
  run();
})();
</script>`;

const html = page()
  .replace('<head>', '<head>' + prelude)
  .replace('</body>', harness + '</body>')
  .replace('<body>', '<body style="background:#f4f4f2">');
async function chrome(extra, until) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mnink-page-'));
  try {
    const file = path.join(dir, 'page.html');
    fs.writeFileSync(file, html);
    const args = ['--headless', '--disable-gpu', '--hide-scrollbars', `--user-data-dir=${path.join(dir, 'prof')}`,
      '--virtual-time-budget=12000', '--window-size=1024,720', ...extra, 'file://' + file];
    return await new Promise((resolve, reject) => {
      const p = spawn(CHROME, args, {stdio:['ignore', 'pipe', 'ignore']});
      let out = '', timedOut = false;
      // Some Chrome versions stay alive after producing the DOM or screenshot.
      // Wait for the child to close before removing the profile it was using.
      const check = () => { if (!p.killed && until(out)) p.kill('SIGKILL'); };
      const poll = setInterval(check, 300);
      const timer = setTimeout(() => { timedOut = true; p.kill('SIGKILL'); }, 25000);
      p.stdout.on('data', (d) => { out += d; check(); });
      p.once('error', reject);
      p.once('close', () => {
        clearInterval(poll);
        clearTimeout(timer);
        if (timedOut) reject(new Error('Chrome timed out'));
        else if (!until(out)) reject(new Error('Chrome closed before producing the requested output'));
        else resolve(out);
      });
    });
  } finally {
    fs.rmSync(dir, {recursive:true, force:true, maxRetries:4, retryDelay:100});
  }
}

if (shot) {
  if (fs.existsSync(shot)) fs.rmSync(shot);
  await chrome([`--screenshot=${shot}`], () => fs.existsSync(shot) && fs.statSync(shot).size > 0);
  console.log('screenshot', shot);
} else {
  const dom = await chrome(['--dump-dom'], (o) => o.includes('</html>'));
  const m = dom.match(/<pre id="__out">([\s\S]*?)<\/pre>/);
  if (!m) {
    console.error('no result from page');
    process.exit(1);
  }
  const txt = m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const result = JSON.parse(txt);
  assert.deepEqual(result.errors, []);
  if (scenario === 'full') {
    for (const key of ['optionWheel', 'webPinch', 'controlPinch', 'touchPinch', 'keyZoom', 'inkZoomGuard', 'zoomDelivery',
      'nativePinch', 'lateNativePinch', 'nativeControl', 'pagedPinch']) {
      assert.equal(result[key], true, key);
    }
    assert.equal(result.bottomLayout, true);
    assert.equal(result.topLayout, true);
    for (const key of ['verticalDock', 'penScroll', 'verticalMenu', 'dragPersisted', 'leftDockMenu', 'dockChoice',
      'keyboardDock', 'cancelDock', 'rightClamped', 'rightResized', 'innerPaneDock']) {
      assert.equal(result[key], true, key);
    }
    assert.equal(result.quietOnOpen && result.debugVisible && result.quietAfterDebug, true);
    for (const key of ['healthPreservesContact','healthLayout','healthIndependent','healthPaused','healthMarker','healthEraser',
      'healthHand','healthCustom','healthReview','healthClear','healthMacOnly','healthCopy','healthHost'])
      assert.equal(result[key], true, key);
    assert.equal(result.afterInvert, 'pen1');
    assert.equal(result.tabletErases, 6);
    assert.equal(result.toolbarErased, true);
    assert.equal(result.toolbarErasedDuringContact, true);
    assert.equal(result.rearGroups, true);
    assert.equal(result.cancelErases, 6);
    assert.deepEqual(result.rearCancelled, [true,true,true,true,false,false]);
    assert.equal(result.eraseFurthest, 240);
    assert.deepEqual(result.liftPaths, [[100, 120, 130], [160, 182]]);
    assert.deepEqual(result.capturePaths, [[30, 55], [30, 55]]);
    assert.equal(result.popupStrokes, 2);
    for (const name of ['fixedSizes', 'fixedPosition', 'remoteRecolor']) assert.equal(result[name], true, name);
    assert.deepEqual(result.seam, [[40, 20]]);
    assert.equal(result.retryStable, true);
    assert.equal(result.pdfContactOrder && result.pdfPreviewClipped, true);
    assert.equal(result.heldBeforeSwitch, true);
    assert.deepEqual(result.rawPenAngles, [[32.375, -2, 32.375, -2], [0, 0, 0, 0], false, false]);
    assert.deepEqual(result.rawPdfAngles, [12.375, -4.625, 12.375, -4.625]);
    assert.equal(result.takeoverSent, true);
    assert.equal(result.takeoverUnavailableHidden, true);
    assert.equal(result.nativeCopyScope, true);
    for (const key of ['nativeDotPure','previewCoalesces','stablePrefix','liveTail','previewGeometry',
      'previewAtLift','stalePreview','layerFallback','markerContact','markerContext']) assert.equal(result[key], true, key);
    assert.deepEqual(result.heldSwitch, ['stroke', 'prefs', 'mapTransfer', 'drained']);
    assert.equal(result.pulledBody && result.releasedBody, true);
    assert.deepEqual(result.drainedPrefKeys, ['gridSnap']);
    assert.equal(result.surfaceSwitch, false);
    assert.deepEqual(result.cancelStrokes, [true]);
    assert.match(result.tabletReadout, /Web mouse 0\.50 · native 0\.10–0\.90/);
    assert.match(result.tabletReadout, /tilt 0° from upright \(peak 45°\)/);
    assert.match(result.catalystReadout, /Web pen 0\.07 · native 0\.10–0\.90/);
    assert.deepEqual(result.tabletStrokes, [
      { sim: false, linearPressure: true, p: [0.1, 0.4, 0.9] },
      { sim: false, linearPressure: true, p: [0.1, 0.4, 0.9] },
      { sim: false, linearPressure: true, p: [0.1, 0.4, 0.9] },
      { sim: false, linearPressure: true, p: [0.1, 0.4, 0.9] },
      { sim: false, linearPressure: true, p: [0.1004, 0.1004, 0.9004] },
      { sim: true, linearPressure: false, p: [0.5, 0.5, 0.5] },
    ]);
  }
  console.log(JSON.stringify(result, null, 1));
}
