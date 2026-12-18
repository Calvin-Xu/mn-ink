import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

function view(name, frame, children = []) {
  const v = { toString: () => '[object ' + name + ']', window: true, alpha: 1,
    frame, bounds: { ...frame, x: 0, y: 0 }, subviews: children };
  children.forEach(child => { child.superview = v; });
  return v;
}

function documentFixture() {
  const world = vm.createContext({});
  for (const file of ['web/shared.js', 'src/40-render.js']) {
    vm.runInContext(fs.readFileSync(new URL('../addon/' + file, import.meta.url), 'utf8'), world);
  }
  const rect = (x, y, width, height) => ({ x, y, width, height });
  const pane = rect(0, 0, 600, 700);
  const host = view('MbUIBookView', pane);
  const dc = { docMd5: 'fixture', currPageIndex: 1, view: host };
  const study = { readerController: { currentDocumentController: dc } };
  function mount(native) {
    // Both upper and lower pages intersect the viewport. Native scenario has
    // a resized and inset page-content wrapper and a different zoom scale.
    const w = native ? 800 : 1000, left = native ? 15 : 0;
    const pages = [0, 1].map(i => view('PDFPageScrollView', rect(left, i * w * 0.5, w, w * 0.5)));
    const canvas = view('UIView', rect(0, 0, w + left, 5000), pages);
    const wrapper = view('UIView', rect(0, 0, w + left, 5000), [canvas, view('PKCanvasAttachmentView', pane)]);
    const scroll = view(native ? 'MNHandwritingCanvasView' : 'MbUIBookScrollView', pane, native ? [wrapper] : [canvas]);
    scroll.zoomScale = native ? 2.5 : 1;
    scroll.convertRectToView = (r, to) => {
      assert.equal(to, canvas);
      return rect(0, w * 0.25, w, w * 0.6);
    };
    canvas.convertRectToView = (r, to) => {
      assert.equal(to, scroll);
      const z = scroll.zoomScale;
      return rect(z * (r.x + 7), z * (r.y + 19), z * r.width, z * r.height);
    };
    scroll.superview = host;
    host.subviews = [scroll];
    return { doc: world.inkFindDoc(study), canvas, scroll, wrapper, pages };
  }
  return { world, host, dc, study, mount };
}

function jobFor(world, doc, pageIndex, pin) {
  const stroke = { a: 'page:fixture:' + pageIndex, pts: [120, 100, 0.25, 160, 140, 0.9] };
  return { stroke, docTarget: world.inkCaptureDocTarget(doc, stroke, pin),
    pageDrawing: { x: 120, y: 100, strokes: [{ pts: [0, 0, 0.25, 2, 1, 40, 40, 0.9, 6, 3], tilt: [2, 5, -9, 18] }] } };
}

function pagedFixture() {
  const {world, study, host} = documentFixture();
  world.inkApp = () => ({appVersion:'5.0.3'});
  const proof = {schema:1, status:'verified', version:'5.0.3', build:'50301', reload:true};
  world.INK_PANES = {doc:{host, inputView:host, nativeStrokeCapability:true, nativeHost:proof}};
  world.inkIsPencilDrawing = x => !!x;
  const rect = (x, y, width, height) => ({x, y, width, height});
  const innerBounds = rect(0, 0, 300, 700);
  function page(index, x) {
    const image = view('PDFPageView', rect(90, 50, 660, 990));
    image.bounds = rect(0, 0, 330, 495);
    const attachment = view('PKCanvasAttachmentView', rect(0, 0, 840, 1090));
    const paper = view('UIView', rect(0, 0, 840, 1090), [image, attachment]);
    const canvas = view('MNHandwritingCanvasView', {...innerBounds}, [paper]);
    canvas.zoomScale = 1;
    canvas.performSelector = () => null;
    canvas.performSelectorWithObject = () => {};
    const slot = view('PDFPageScrollView', rect(x, 0, 300, 700), [canvas]);
    slot.index = index;
    const target = {pageNo:3, storagePage:8, bookmd5:'fixture', storageBookmd5:'source-book',
      topicid:'topic', storageTopicId:'source-study', layerId:''};
    const state = {loadInFlight:false, saveInFlight:false, toolInUse:false, dirty:false, pencilCanvas:true, ready:false};
    const binding = {loaded:true};
    slot.respondsToSelector = sel => ['mn_writingTargetSnapshot', 'mn_writingStateSnapshot', 'loadBookSketch'].includes(sel);
    slot.performSelector = sel => sel === 'mn_writingTargetSnapshot' ? {...target} : {...state};
    slot.valueForKey = key => key === 'bookSketchLoaded' ? binding.loaded :
      (Object.hasOwn(binding, 'target') ? binding.target : {...target});
    function zoom(scale, ox, oy) {
      canvas.zoomScale = scale;
      canvas.bounds.x = ox;
      canvas.bounds.y = oy;
      paper.frame = rect(0, 0, paper.bounds.width * scale, paper.bounds.height * scale);
    }
    return {slot, canvas, image, paper, attachment, zoom, target, state, binding};
  }
  const left = page(18, 300), right = page(17, 600);
  const outer = view('MbUIBookScrollView', {...host.bounds}, [right.slot, left.slot]);
  host.subviews = [outer]; outer.superview = host;
  outer.bounds.x = 300;
  left.zoom(1.25, 75, 36); right.zoom(1.5, 108, 24);
  // Convert a UIView's local rect through actual parent frames and bounds.
  // This exercises independent outer scroll, inner pan, fixed paper transform
  // and inner zoom, without sharing the add-on's transform implementation.
  function worldRect(v, r) {
    for (; v.superview; v = v.superview) {
      const sx = v.frame.width / v.bounds.width, sy = v.frame.height / v.bounds.height;
      r = rect(v.frame.x + (r.x-v.bounds.x)*sx, v.frame.y + (r.y-v.bounds.y)*sy, r.width*sx, r.height*sy);
    }
    return r;
  }
  function wire(v) {
    v.convertRectToView = (r, target) => {
      const a = worldRect(v, r), b = worldRect(target, rect(0,0,1,1));
      return rect((a.x-b.x)/b.width, (a.y-b.y)/b.height, a.width/b.width, a.height/b.height);
    };
    v.subviews.forEach(wire);
  }
  wire(host);
  const discover = () => world.inkFindDoc(study);
  return {world, study, host, rect, left, right, discover, proof};
}

test('native preview scale follows the pen-down PDF page through independent facing-page zooms', () => {
  const {world, left, right, discover} = pagedFixture();
  vm.runInContext(fs.readFileSync(new URL('../addon/src/55-native-map.js', import.meta.url), 'utf8'), world);
  for (const page of [left, right]) {
    const doc = discover(), key = 'page:fixture:' + page.slot.index, row = world.inkDocPlaces(doc)[key];
    const view = world.inkSurfView(doc);
    const contact = {key, width:row.w * view.z, origin:[row.x * view.z - view.ox,row.y * view.z - view.oy],
      writingTarget:world.inkPagedWritingTarget(doc, row)};
    assert.ok(Math.abs(world.inkNativePreviewGeometry(doc, contact, 20, 20).scale - 1 / page.canvas.zoomScale) < 1e-10);
    contact.writingTarget = null;
    assert.equal(world.inkNativePreviewGeometry(doc, contact, 20, 20), null);
  }
});

test('paged reader discovery binds each spread half to its own centered PencilKit space through pan, zoom and reuse', () => {
  const {world, study, host, rect, left, right, discover} = pagedFixture();
  assert.equal(discover().pagedHandwriting, true);
  const jobs = [left, right].map(p => {
    const doc = discover(), row = world.inkDocPlaces(doc)['page:fixture:' + p.slot.index];
    const job = jobFor(world, doc, p.slot.index, world.inkPagedWritingTarget(doc, row));
    world.inkBindNativeDocStroke(job, doc);
    assert.equal(job.canvas, p.canvas);
    assert.equal(world.inkDocHandwritingForKey(doc, job.stroke.a), p.canvas);
    assert.deepEqual({...job.origin}, {x: 90 + 120*0.66, y: 50 + 100*0.66});
    assert.deepEqual([...job.strokes[0].pts], [0,0,0.25,1.32,0.66,40*0.66,40*0.66,0.9,6*0.66,3*0.66]);
    assert.deepEqual([...job.strokes[0].tilt], [2,5,-9,18]);
    return job;
  });
  left.zoom(1.75, 160, 68); right.zoom(1.2, 12, 76);
  assert.ok(jobs.every(job => world.inkNativeDocJobMatches(job, discover())));
  // Slot and native canvas identities both survive a page turn. The old ink
  // must follow neither the recycled canvas nor the index in its other slot.
  left.slot.index = 17; right.slot.index = 18;
  assert.ok(jobs.every(job => !world.inkNativeDocJobMatches(job, discover())));
  right.slot.index = 40;
  assert.equal(world.inkNativeDocJobMatches(jobs[0], discover()), false);
  left.slot.index = 18; right.slot.index = 17;
  right.attachment.hidden = true;
  assert.equal(world.inkNativeDocJobMatches(jobs[1], discover()), false);
  assert.equal(world.inkNativeDocJobMatches(jobs[0], discover()), true);
  vm.runInContext(fs.readFileSync(new URL('../addon/src/70-life.js', import.meta.url), 'utf8'), world);
  const ui = {surface:'doc', nativeStrokeCapability:true, macHost:true, host, topicId:'topic', md5:'fixture'};
  const scenes = [];
  study.setImmersiveMode = name => { scenes.push(name); return true; };
  world.INK_PANES = {doc:ui}; world.INK_CLOSING = false; world.inkApp = () => ({appVersion:'5'});
  function ensure(key, needed) {
    return world.inkEnsureNativeSurface(ui, {sc:study, topicId:ui.topicId, doc:discover()}, needed, key);
  }
  assert.equal(ensure(jobs[0].stroke.a, true), true);
  assert.equal(ensure(jobs[1].stroke.a, false), false);
  assert.deepEqual(scenes, [], 'a different slot still has a native canvas');
  assert.equal(ensure(jobs[1].stroke.a, true), false);
  assert.equal(ensure(jobs[1].stroke.a, true), false);
  assert.deepEqual(scenes, ['write'], 'an actual stroke requests the needed canvas only once');
  right.attachment.hidden = false;
  assert.equal(ensure(jobs[1].stroke.a, true), true);
  // The page being replaced may coexist with duplicate papers in another
  // container. Count every paper before deciding which owns the native ink.
  right.canvas.subviews.push(view('PDFPageView', rect(0,0,300,700)), view('PDFPageView', rect(0,0,300,700)));
  assert.equal(world.inkNativeDocJobMatches(jobs[1], discover()), false);
});

test('paged handwriting uses the clipped page image and its own scroll canvas, even away from the current index', () => {
  const {world, dc, host} = documentFixture();
  const rect = (x, y, width, height) => ({x,y,width,height});
  function converted(name, initial) {
    const v = view(name, initial);
    v.convertRectToView = (r, to) => { assert.equal(to, host); assert.equal(r, v.bounds); return v.frame; };
    return v;
  }
  const outer = converted('MbUIBookScrollView', host.bounds);
  const doc = {paged:true, kind:'doc', dc, host, canvas:host, md5:'fixture', scroll:outer};
  function slot(index, x) {
    const slot = converted('PDFPageScrollView', rect(x, 0, 300, 700));
    const hw = converted('MNHandwritingCanvasView', slot.frame);
    // At high zoom the full page image projects into its neighbor's space.
    const image = converted('PDFPageView', rect(x-110, -200, 690, 1280));
    return {slot, image, hw, index};
  }
  const left = slot(8, 0), right = slot(7, 302), offscreen = slot(8, -310);
  world.inkPagedDocEntries = () => [offscreen, right, left];
  dc.currPageIndex = 7;
  const places = world.inkDocPlaces(doc);
  assert.deepEqual(Object.keys(places).sort(), ['page:fixture:7', 'page:fixture:8']);
  const p = world.inkNativeDocPage(doc, {a:'page:fixture:8'});
  assert.equal(p.x, -110);
  assert.equal(p.y, -200);
  assert.equal(p.s, 0.69);
  assert.equal(p.entry.hw, left.hw);
  assert.deepEqual({...p.clip}, rect(0, 0, 300, 700));
  assert.deepEqual({...places['page:fixture:7'].clip}, rect(302, 0, 298, 700));
  assert.equal(world.inkPickPage(places, 290, 100), 'page:fixture:8');
  assert.equal(world.inkPickPage(places, 301, 100), null);
  assert.equal(world.inkPickPage(places, 305, 100), 'page:fixture:7');
  right.slot.frame.x = 280;
  right.hw.frame = right.slot.frame;
  assert.throws(() => world.inkNativeDocPage(doc, {a:'page:fixture:8'}), /cannot be identified/);
  right.slot.frame.x = 302;
  right.index = 8;
  assert.throws(() => world.inkNativeDocPage(doc, {a:'page:fixture:8'}), /cannot be identified/);
});

test('paged pen, rear eraser and undo keep the physical-contact layer through activation and async saves', () => {
  const {world, left, study, host, discover} = pagedFixture();
  for (const name of ['50-ops', '55-native-map', '58-native-eraser', '58-native-history']) {
    vm.runInContext(fs.readFileSync(new URL('../addon/src/' + name + '.js', import.meta.url), 'utf8'), world);
  }
  const ui = {...world.INK_PANES.doc, surface:'doc', topicId:'topic', host, inputView:host, nativeEraseCapability:true};
  world.INK_PANES = {doc:ui}; world.INK_STORE = {topicId:'topic'};
  world.NSSet = {setWithObject:value => ({containsObject:v => v === value})};
  world.inkFindViews = () => {
    const doc = discover();
    return {doc, active:doc, topicId:ui.topicId, sc:study};
  };
  const drawing = {}, replacement = {};
  let writes = 0;
  left.canvas.performSelector = () => drawing;
  left.canvas.performSelectorWithObject = () => { writes++; };
  world.inkNewId = () => 'erase-id';
  world.inkLayerHidden = () => false;
  const key = 'page:fixture:18', path = [110,100,0.25,116,106,1];
  const down = () => world.inkPDFContact(discover(), 1, path[0], path[1], true);
  const up = contact => world.inkPDFGesturePage(discover(), contact, 1, path, 3);
  left.target.layerId = 'review';
  const contact = down();
  assert.equal(up(contact).key, key);
  left.target.layerId = '';
  assert.match(up(contact).error, /layer changed/);
  left.state.loadInFlight = true;
  assert.ok(down().writingTarget, 'contact can pin the requested layer while its canvas loads');
  left.state.loadInFlight = false;
  // The ordinary page slot exposes a commit target even before it has a
  // PencilKit canvas. Enabling handwriting must keep exactly that target.
  const nativeClass = left.canvas.toString;
  left.canvas.toString = () => '[object UIScrollView]';
  left.state.pencilCanvas = false;
  left.target.layerId = 'redline';
  const ordinary = down();
  const job = jobFor(world, discover(), 18, up(ordinary).writingTarget);
  left.canvas.toString = nativeClass; left.state.pencilCanvas = true;
  left.target.layerId = 'review';
  assert.throws(() => world.inkBindNativeDocStroke(job, discover()), /layer changed/);
  left.target.layerId = 'redline';
  world.inkBindNativeDocStroke(job, discover());
  job.historyGeneration = 0; job.stroke.id = 'pen-id';
  assert.ok(world.inkNativeDocJobMatches(job, discover()));
  for (const [field, invalid] of [['topicid','changed-study'], ['storageTopicId','other-store'],
    ['bookmd5','other-document'], ['storageBookmd5',''], ['pageNo',7], ['storagePage',-1], ['layerId',null]]) {
    const original = left.target[field]; left.target[field] = invalid;
    assert.equal(world.inkNativeDocJobMatches(job, discover()), false, field);
    left.target[field] = original;
  }
  left.state.loadInFlight = true;
  assert.equal(world.inkNativeDocJobMatches(job, discover()), false);
  left.state.loadInFlight = false;
  left.binding.target = {...left.target, layerId:''};
  assert.equal(world.inkNativeDocJobMatches(job, discover()), false, 'requested layer differs from actual drawing');
  left.binding.target = null;
  assert.equal(world.inkNativeDocJobMatches(job, discover()), false, 'recycled slot claims loaded with no owner');
  delete left.binding.target;
  left.binding.loaded = false;
  assert.equal(world.inkNativeDocJobMatches(job, discover()), false);
  left.binding.loaded = true;
  discover().dc.pageNoFromIndex = () => 9;
  assert.equal(world.inkNativeDocJobMatches(job, discover()), false, 'page image and storage snapshot disagree');
  discover().dc.pageNoFromIndex = () => left.target.pageNo;
  const page = up(down());
  const erase = world.inkBeginNativeEraser(ui, world.inkFindViews(), {g:'eraser', r:2, pts:[110,100], rear:true}, page);
  assert.ok(erase && world.inkEraserStillOnTarget(ui, erase, world.inkFindViews()));
  world.inkRememberNativeEdit(ui, job, replacement, drawing, 50, 50, world.inkFindViews());
  assert.ok(world.inkNativeHistoryState(ui).canUndo);
  left.target.layerId = 'review';
  assert.equal(world.inkEraserStillOnTarget(ui, erase, world.inkFindViews()), false);
  assert.equal(world.inkPerformNativeHistory(ui, false), false);
  assert.equal(writes, 0);
  left.target.layerId = 'redline';
  const stream = {body:{size:50}};
  ui.nativeStrokes = {'pen-id':job};
  Object.assign(job, {stream, liveDrawing:drawing, original:world.NSSet.setWithObject(drawing)});
  world.inkFinishMapBody = () => replacement;
  world.inkWriteNativeBackup = (_, __, state) => { if (state === 'inserting') left.target.layerId = 'review'; };
  assert.throws(() => world.inkApplyMergedMap(ui, job, stream), /surface changed/);
  assert.equal(writes, 0, 'never setDrawing on the new layer even if it holds an identical drawing');
});

test('a segment with a live native index is validated independently of its physical neighbors', () => {
  const {world, dc, mount} = documentFixture(), native = mount(true);
  const [left, right] = native.pages;
  left.index = 16;
  right.index = 15;
  right.frame.x = left.frame.width + 20;
  right.frame.y = 0;
  native.scroll.convertRectToView = () => ({ x:10, y:10, width:1600, height:360 });
  dc.currPageIndex = 14; // The view can lag the displayed page during a turn.
  assert.equal(world.inkNativeDocPage(native.doc, {a:'page:fixture:16'}).x, 15);
  assert.equal(world.inkNativeDocPage(native.doc, {a:'page:fixture:15'}).x, 820);
  native.scroll.convertRectToView = () => ({ x:0, y:10, width:600, height:360 });
  assert.throws(() => world.inkNativeDocPage(native.doc, {a:'page:fixture:15'}), /no longer visible/);
  left.index = 20;
  assert.throws(() => world.inkNativeDocPage(native.doc, {a:'page:fixture:16'}), /cannot be identified/);
});

for (const version of ['5.0.3', '5.0.4', '5.0.5', '5.11.8']) test(version + ' waits for its own page loader and requests one refresh only on a clean idle canvas', () => {
  const {world, left, host, discover, proof} = pagedFixture();
  proof.version = version;
  world.inkApp = () => ({appVersion:version});
  vm.runInContext(fs.readFileSync(new URL('../addon/src/55-native-map.js', import.meta.url), 'utf8'), world);
  const doc = discover(), row = world.inkDocPlaces(doc)['page:fixture:18'];
  const pin = world.inkPagedWritingTarget(doc, row), job = jobFor(world, doc, 18, pin);
  job.stroke.id = 'pending';
  const ui = {surface:'doc', host, topicId:'topic', nativeStrokeCapability:true, nativeHost:proof,
    nativeOrder:['pending'], nativeStrokes:{pending:job}};
  world.INK_PANES = {doc:ui}; world.INK_CLOSING = null;
  world.inkFindViews = () => ({doc:discover(), topicId:'topic'});
  world.inkEnsureNativeSurface = () => true;
  world.NSSet = {setWithObject:obj => new Set([obj])};
  const drawing = {}, attempts = [], opened = [];
  left.canvas.performSelector = () => drawing;
  world.inkOpenMapStream = (_, job) => opened.push(job);
  world.UIControl = {new() { return {
    addTargetActionForControlEvents(slot, selector, event) {
      assert.equal(slot, left.slot); assert.equal(selector, 'loadBookSketch'); assert.equal(event, 64);
    },
    sendActionsForControlEvents() { attempts.push('reload'); }
  }; }};
  let time = 1000, next;
  world.Date = {now:() => time};
  world.NSTimer = {scheduledTimerWithTimeInterval(_, __, fn) { next = fn; return {}; }};
  function tick() { time += 200; next(); }
  left.binding.target = null;
  world.inkStartNativeMerge(ui);
  for (const flag of ['dirty','toolInUse','saveInFlight','loadInFlight']) {
    left.state[flag] = true;
    tick(); tick(); tick();
    assert.deepEqual(attempts, [], flag);
    left.state[flag] = false;
  }
  tick(); tick(); assert.deepEqual(attempts, ['reload']);
  assert.deepEqual(opened, []);
  left.binding.target = {...left.target};
  tick();
  assert.deepEqual(opened, [job]); assert.equal(job.canvas, left.canvas);
});

test('5.0.4 verifies the loaded ivars and reloads an idle slot before contact, never guessing after a host update', () => {
  const {world, left, right, host, discover, proof} = pagedFixture();
  const ui = world.INK_PANES.doc;
  proof.version = '5.0.4';
  for (const file of ['55-native-map', '59-native-health']) {
    vm.runInContext(fs.readFileSync(new URL('../addon/src/' + file + '.js', import.meta.url), 'utf8'), world);
  }
  left.canvas.performSelector = right.canvas.performSelector = () => ({});
  Object.assign(ui, {surface:'doc', md5:'fixture', nativeBridgeBuild:true, ready:true});
  world.INK_VERSION = '0.5.33';
  let now = 1000, loads = 0, warnings = 0, version = '5.0.4';
  world.inkApp = () => ({appVersion:version});
  world.INK_CLOSING = null;
  world.Date = {now:() => now};
  world.inkCall = (_, payload) => { if (payload.code) warnings++; };
  world.UIControl = {new: () => ({
    addTargetActionForControlEvents(slot, action) {
      assert.equal(slot, left.slot);
      assert.equal(action, 'loadBookSketch');
    },
    sendActionsForControlEvents() { loads++; }
  })};
  const tick = () => { world.inkCheckNativeHealth(ui, {doc:discover()}); now += 500; };
  // Only the snapshot methods and loader respond as selectors on the Mac.
  // bookSketchLoaded and mn_writingLoadedTarget are KVC-readable ivars.
  tick(); tick();
  assert.equal(loads, 0);
  left.binding.target = null;
  left.state.dirty = true;
  tick(); tick();
  assert.equal(loads, 0);
  left.state.dirty = false;
  tick(); tick();
  assert.equal(loads, 1);
  left.binding.target = {...left.target};
  tick();
  assert.equal(warnings, 0);
  version = '5.0.99';
  left.slot.valueForKey = () => assert.fail('unverified KVC read');
  tick(); tick(); tick();
  assert.equal(loads, 1);
  assert.equal(warnings, 1);
});

test('document handwriting discovery requires one dedicated canvas and page-content owner beside its attachment', () => {
  const { world, study, host, mount } = documentFixture();
  const plain = mount(false);
  const native = mount(true);
  host.subviews.unshift(plain.scroll);
  assert.equal(world.inkFindDoc(study).handwriting, native.scroll);
  assert.equal(world.inkFindDoc(study).canvas, native.canvas);
  native.wrapper.subviews[1].hidden = true;
  assert.equal(world.inkFindDoc(study).handwriting, undefined);
  native.wrapper.subviews[1].hidden = false;
  native.wrapper.subviews.push(plain.canvas);
  assert.equal(world.inkFindDoc(study).scroll, plain.scroll);
  native.wrapper.subviews.pop();
  const duplicate = mount(true);
  host.subviews = [native.scroll, duplicate.scroll];
  assert.equal(world.inkFindDoc(study), null);
  duplicate.scroll.hidden = true;
  assert.equal(world.inkFindDoc(study).handwriting, native.scroll);
});

function healthFixture() {
  const f = pagedFixture(), w = f.world, ui = w.INK_PANES.doc;
  const events = [], clipboard = {}, writes = [];
  let now = 0;
  Object.assign(ui, {surface:'doc', topicId:'private study', md5:'fixture', nativeBridgeBuild:true, ready:true});
  for (const file of ['54-pencilkit', '55-native-map', '59-native-health']) {
    vm.runInContext(fs.readFileSync(new URL('../addon/src/' + file + '.js', import.meta.url), 'utf8'), w);
  }
  Object.assign(w, {
    INK_VERSION:'0.5.33', INK_CLOSING:null, inkHud() {}, Date:{now:() => now},
    inkApp:() => ({appVersion:'5.1.7'}),
    UIPasteboard:{generalPasteboard:() => clipboard},
    inkCall(method, value) { assert.equal(method, 'nativeHealth'); events.push(value); }
  });
  Object.assign(f.proof, {version:'5.1.7', build:'51701', bridge:'0.5.33'});
  for (const p of [f.left, f.right]) {
    p.canvas.performSelector = sel => sel === 'drawing' ? {toString:() => '[object PKDrawing]'} : null;
    p.canvas.performSelectorWithObject = (...args) => writes.push(args);
    p.canvas.respondsToSelector = sel => ['drawing','setDrawing:'].includes(sel);
  }
  function tick(ms = 500) {
    now += ms;
    w.inkCheckNativeHealth(ui, {topicId:ui.topicId, doc:f.discover()});
    assert.equal(writes.length, 0);
    return ui.healthCode;
  }
  return {...f, tick, ui, events, clipboard};
}

test('compatible new releases can bind both spread pages after the live probe, without a version list or a write', () => {
  const {world:w, left, right, proof, tick, discover, events} = healthFixture();
  proof.status = 'checking';
  assert.equal(tick(), 'checking');
  proof.status = 'verified';
  proof.reload = false; // The optional loader can disappear without disabling a valid canvas.
  for (const p of [left, right]) {
    delete p.slot.respondsToSelector;
    const doc = discover(), row = w.inkDocPlaces(doc)['page:fixture:' + p.slot.index];
    const job = jobFor(w, doc, p.slot.index, w.inkPagedWritingTarget(doc, row));
    w.inkBindNativeDocStroke(job, doc);
    assert.equal(job.canvas, p.canvas);
    assert.equal(w.inkPageSupportsSelector(p.slot, 'loadBookSketch'), false);
  }
  assert.equal(tick(), '');
  assert.equal(tick(), '');
  assert.deepEqual(events.map(e => e.code), ['checking','']);
});

test('incompatible, incomplete or stale metadata cannot authorize private methods even if the selector still exists', () => {
  for (const change of [{version:'5.1.6'}, {build:''}, {schema:2}, {status:'changed'}, {status:'absent'},
    {status:'incompatible'}, {status:'ambiguous'}, {status:'unavailable'}]) {
    const {world:w, left, proof, tick, discover, events} = healthFixture();
    let invoked = 0;
    left.slot.valueForKey = left.slot.performSelector = () => { invoked++; };
    Object.assign(proof, change);
    assert.equal(tick(), 'host');
    tick(9000);
    const doc = discover(), row = w.inkDocPlaces(doc)['page:fixture:18'];
    assert.equal(w.inkPagedWritingTarget(doc, row), null);
    assert.equal(w.inkPagedLoadedTarget(doc, row), null);
    assert.equal(invoked, 0);
    assert.deepEqual(events.map(e => e.code), ['host']);
  }
});

test('self-test catches unidentifiable PDF, missing attachment, wrong layer and unreadable drawing before the first mark', () => {
  for (const [code, change] of [
    ['layout', p => { p.slot.index = -1; }],
    ['page', p => { p.attachment.hidden = true; }],
    ['page', p => { p.target.topicid = ''; }],
    ['layer', p => { p.binding.target = {...p.target, storagePage:73}; }],
    ['drawing', p => { p.canvas.respondsToSelector = s => s !== 'setDrawing:'; }],
    ['drawing', p => { p.canvas.performSelector = () => ({}); }],
    ['drawing', p => { p.canvas.performSelector = () => { throw Error('private path'); }; }]
  ]) {
    const {tick, left, ui, events, world:w, clipboard} = healthFixture();
    assert.equal(tick(), '');
    change(left);
    assert.equal(tick(), ''); // Give normal page turns time to settle.
    assert.equal(tick(3000), code);
    assert.equal(tick(60000), code);
    assert.equal(events.length, 2);
    assert.equal(clipboard.string, undefined);
    ui.nativeHost.bridge = 'private path';
    w.inkCopyNativeHealth(ui);
    assert.match(clipboard.string, /MarginNote 5\.1\.7 \(51701\).*MN Ink 0\.5\.33.*Bridge \?/);
    assert.doesNotMatch(clipboard.string, /private|fixture|source-book|topic|article|review/i);
  }
});

test('transient issues clear automatically without clearing an incident on the same pane', () => {
  const {tick, ui, left} = healthFixture();
  ui.recoveryHealth = 'uncertain';
  assert.equal(tick(), 'uncertain');
  left.state.loadInFlight = true;
  tick(); assert.equal(tick(3000), 'layer');
  left.state.loadInFlight = false;
  assert.equal(tick(), 'uncertain');
  ui.nativeStrokeCapability = false;
  tick(); assert.equal(tick(3000), 'bridge');
  ui.nativeStrokeCapability = true;
  assert.equal(tick(), 'uncertain');
});

test('both visible page anchors bind across handwriting activation with preserved ink dimensions, force and angles', () => {
  const { world, mount } = documentFixture();
  const reader = mount(false);
  const jobs = [0, 1].map(i => jobFor(world, reader.doc, i));
  const native = mount(true);
  jobs.forEach((job, page) => {
    world.inkBindNativeDocStroke(job, native.doc);
    assert.deepEqual({ ...job.origin }, { x: 118, y: 99 + page * 400 });
    const expected = [0, 0, 0.25, 1.6, 0.8, 32, 32, 0.9, 4.8, 2.4];
    job.strokes[0].pts.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-10));
    assert.deepEqual([...job.strokes[0].tilt], [2, 5, -9, 18]);
    assert.equal(job.pageDrawing.strokes[0].pts[8], 6);
    assert.equal(job.canvas, native.scroll);
    native.scroll.zoomScale = 1.75;
    assert.ok(world.inkNativeDocJobMatches(job, native.doc), 'zoom retains native drawing coordinates');
  });
});

test('a recycled page, changed document or ambiguous page arrangement cannot receive a pending native stroke', () => {
  const { world, dc, mount } = documentFixture();
  const reader = mount(false), job = jobFor(world, reader.doc, 1);
  const native = mount(true);
  world.inkBindNativeDocStroke(job, native.doc);
  dc.currPageIndex = 0;
  assert.equal(world.inkNativeDocJobMatches(job, native.doc), false);
  dc.currPageIndex = 1;
  assert.ok(world.inkNativeDocJobMatches(job, native.doc));
  dc.docMd5 = 'other';
  assert.equal(world.inkNativeDocJobMatches(job, native.doc), false);
  dc.docMd5 = 'fixture';
  assert.equal(world.inkNativeDocJobMatches(job, { ...native.doc, dc: { ...dc } }), false);
  native.pages[1].frame.height *= 1.2;
  assert.equal(world.inkNativeDocJobMatches(job, native.doc), false);
  native.pages[1].frame.y = 0;
  native.pages[1].frame.x = 815;
  assert.equal(world.inkNativeDocJobMatches(job, native.doc), false);
});

test('an off-page sample, stale page identity or non-axis-aligned transform is refused before writing', () => {
  const { world, dc, mount } = documentFixture();
  const reader = mount(false);
  const job = jobFor(world, reader.doc, 0);
  assert.throws(() => world.inkCaptureDocTarget(reader.doc, { a: 'page:fixture:0', pts: [10, 501, 1] }), /boundary/);
  assert.throws(() => world.inkCaptureDocTarget(reader.doc, { a: 'page:other:0', pts: [10, 10, 1] }), /document changed/);
  const native = mount(true);
  for (const [a,b,c,d] of [[-1,0,0,1],[0,1,-1,0],[1,0.2,0,1],[1,0,0,1.5]]) {
    native.canvas.convertRectToView = r => ({ x: r.x * a + r.y * c, y: r.x * b + r.y * d, width: 1, height: 1 });
    assert.throws(() => world.inkBindNativeDocStroke(job, native.doc), /orientation or scale/);
  }
  native.pages.shift();
  dc.currPageIndex = 2;
  assert.throws(() => world.inkBindNativeDocStroke(job, native.doc), /cannot be identified|index is changing/);
});
