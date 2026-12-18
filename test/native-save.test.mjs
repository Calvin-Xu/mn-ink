import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const plain = value => JSON.parse(JSON.stringify(value));
const legacy = { id: 'legacy', tool: 'pen', color: '#000000', w: 2, k: 1, a: null, pts: [1, 3, 0.5] };

function fixture(zoom = 1, factor = 1) {
  const defaults = new Map(),
    files = new Map(),
    calls = [],
    notices = [],
    visible = new Set(),
    writes = [], frames = [], baseUploads = [], caches = new Map(), chunks = new Map(), archiveReads = [], timers = [];
  const ui = {
    surface: 'map',
    topicId: 'scratch',
    macHost: true,
    nativeStrokeCapability: true,
    host: {},
    inputView: { window: true },
    addon: {}
  };
  const scroll = {
    window: {},
    zoomScale: zoom,
    contentOffset: { x: 42, y: 67 },
    toString: () => '[object MNHandwritingCanvasView]',
    native: { marks: ['old native ink'] },
    performSelector(key) {
      assert.equal(key, 'drawing');
      return plain(this.native);
    },
    performSelectorWithObject(key, next) {
      assert.equal(key, 'setDrawing:');
      this.native = next;
      writes.push(plain(next));
    }
  };
  const map = {
    kind: 'map',
    host: ui.host,
    scroll,
    canvas: {
      convertRectToView(rect, target) {
        const offset = target === scroll ? { x: 0, y: 0 } : scroll.contentOffset;
        assert.ok(target === scroll || target === ui.inputView);
        return {
          x: rect.x * zoom * factor + 16 - offset.x,
          y: rect.y * zoom * factor + 24 - offset.y,
          width: rect.width * zoom * factor,
          height: rect.height * zoom * factor
        };
      }
    }
  };
  const views = { topicId: ui.topicId, active: map, map };
  const bytes = value => {
    const data = Buffer.from(value);
    return {
      data, length: () => data.length, base64Encoding: () => data.toString('base64'),
      subdataWithRange: ({location, length}) => bytes(data.subarray(location, location + length)),
      writeToFileAtomically(path) { files.set(path, data.toString()); return true; }
    };
  };
  ui.web = {evaluateJavaScript(script, callback) {
    const ref = JSON.parse(script.slice(script.indexOf('(') + 1, -1));
    const value = chunks.get(ref);
    chunks.delete(ref);
    callback(value, null);
  }};
  const w = vm.createContext({
    NSUserDefaults: {
      standardUserDefaults: () => ({
        objectForKey: key => defaults.get(key),
        setObjectForKey: (value, key) => defaults.set(key, value)
      })
    },
    NSFileManager: { defaultManager: () => ({
      fileExistsAtPath: path => files.has(path),
      createDirectoryAtPathWithIntermediateDirectoriesAttributes: path => { files.set(path, 'directory'); return true; }
    }) },
    NSData: { dataWithStringEncoding: bytes, dataWithContentsOfFile: path => bytes(files.get(path)) },
    NSJSONSerialization: {JSONObjectWithDataOptions: value => JSON.parse(value.data.toString())},
    NSSet: {
      setWithObject: drawing => ({ containsObject: next => JSON.stringify(drawing) === JSON.stringify(next) })
    },
    NSKeyedArchiver: { archivedDataWithRootObject: drawing => {archiveReads.push(drawing); return bytes(JSON.stringify(drawing));} },
    NSMutableData: { dataWithCapacity: () => ({parts: [], appendData(slice) { this.parts.push(slice.data); }}) },
    NSTimer: { scheduledTimerWithTimeInterval: (delay, _repeat, fn) => {
      const timer = {delay, fn, invalidate() { this.cancelled = true; }};
      timers.push(timer);
      return timer;
    }}
  });
  for (const file of [
    'web/shared.js',
    'src/30-store.js',
    'src/40-render.js',
    'src/50-ops.js',
    'src/54-pencilkit.js',
    'src/54-native-edits.js',
    'src/55-native-map.js',
    'src/56-native-transfer.js',
    'src/57-map-stream.js',
    'src/58-native-eraser.js',
    'src/58-native-byte-history.js',
    'src/58-native-history.js',
    'src/59-native-recovery.js',
    'src/59-native-health.js',
    'src/60-overlay.js',
    'src/70-life.js'
  ]) {
    vm.runInContext(readFileSync(new URL('../addon/' + file, import.meta.url), 'utf8'), w);
  }
  const store = {
    topicId: ui.topicId,
    meta: w.inkDefaultMeta(),
    file: true,
    byId: { legacy },
    strokes: [legacy],
    dirty: { _: true }
  };
  let serial = 0;
  Object.assign(w, {
    INK_UI: ui,
    INK_PANES: { map: ui },
    INK_CLOSING: null,
    INK_STORE: store,
    INK_SURF: { map: { place: {} } },
    inkCall: (method, payload) => {
      assert.equal(method, 'mapTransfer');
      frames.push(plain(payload));
      if (payload.op === 'start') calls.push(plain(payload));
    },
    inkWithPage: (page, fn) => {
      assert.equal(page, w.INK_PANES[page.surface]);
      fn();
    },
    inkFindViews: () => views,
    inkIsPencilDrawing: drawing => Array.isArray(drawing.marks),
    inkUnarchivePencilDrawing: archive => {
      const xml = Buffer.concat(archive.parts).toString();
      const base64 = xml.match(/<data>([A-Za-z0-9/+=]+)<\/data>/)[1];
      return JSON.parse(Buffer.from(base64, 'base64').toString());
    },
    inkApp: () => ({ documentPath: '/virtual' }),
    inkNewId: () => 'S' + ++serial,
    inkBindTarget: () => null,
    inkNoAnim: fn => fn(),
    inkRenderStroke: s => visible.add(s.id),
    inkUnrenderStroke: id => visible.delete(id),
    inkHud: (_a, msg) => notices.push(msg)
  });
  w.inkCommit();
  const stroke = (overrides = {}, pdfPage) =>
    w.inkCommitStroke(views, {
      tool: 'pen',
      b: 'fountain',
      color: '#225566',
      size: 5,
      ps: 1,
      sim: false,
      linearPressure: true,
      pts: [105, 111, 0.15, 122, 125, 0.85],
      tiltStrength: 0.7,
      tilt: [0, 4, 37, 14],
      ...overrides
    }, pdfPage);
  const emit = message => w.inkReceiveMapTransfer(ui, message);
  function reply(request = calls.at(-1), options = {}, owner = ui) {
    const id = request.id;
    const emit = message => w.inkReceiveMapTransfer(owner, message);
    if (owner.nativeInFlight?.stream?.id !== id) { emit({id, op:'result', size:32, revision:'late'}); return; }
    if (options.ok === false) { emit({id, op:'error', error:options.error}); return; }
    let base = options.cacheMiss ? null : caches.get(request.baseRevision);
    if (!base) {
      const parts = [];
      let upload;
      do {
        emit({id, op:'needBase', index:parts.length, rawDrawingLimit:parts.length ? undefined : options.rawDrawingLimit});
        upload = frames.at(-1);
        assert.equal(upload.op, 'base');
        parts.push(Buffer.from(upload.data, 'base64'));
      } while (parts.length * w.INK_MAP_CHUNK_BYTES < upload.size);
      base = JSON.parse(Buffer.concat(parts).toString());
      baseUploads.push(base);
    }
    const next = { marks: request.eraser ? base.marks.slice(0, -1) : [...base.marks, request.strokes[0]] }, body = Buffer.from(JSON.stringify(next)), revision = 'rev-' + id;
    caches.set(revision, next);
    emit({id, op:'result', size:body.length, revision});
    for (let index = 0; index * w.INK_MAP_CHUNK_BYTES < body.length; index++) {
      if (owner.nativeInFlight?.stream?.id !== id) return;
      const ref = id + '-chunk-' + index;
      const start = index * w.INK_MAP_CHUNK_BYTES;
      chunks.set(ref, options.corrupt ? '#' : body.subarray(start, start + w.INK_MAP_CHUNK_BYTES).toString('base64'));
      emit({id, op:'chunk', ref, index});
    }
  }
  const backup = () => plain(w.inkNativeBackups(ui.topicId));
  return {
    w,
    ui,
    map,
    views,
    scroll,
    store,
    defaults,
    files,
    calls,
    notices,
    visible,
    writes,
    stroke,
    emit, frames, baseUploads, caches, archiveReads, timers, chunks, bytes,
    reply,
    backup
  };
}

test('native save requests a lossless source only for an uncached base that the helper can receive', () => {
  const f = fixture();
  const read = f.w.inkGetNativeDrawing;
  let rawReads = 0;
  f.w.inkGetNativeDrawing = canvas => {
    const drawing = read(canvas);
    Object.defineProperty(drawing, 'dataRepresentation', {value: () => {
      rawReads++;
      return f.w.NSData.dataWithStringEncoding(JSON.stringify(drawing), 4);
    }});
    return drawing;
  };
  f.stroke();
  f.reply(f.calls[0], {rawDrawingLimit:1024});
  assert.equal(rawReads, 1);
  assert.equal(f.archiveReads.length, 0);
  assert.equal(f.frames.find(m => m.op === 'base').encoding, 'pencilKit');
  assert.equal(f.writes.length, 1);
  f.stroke();
  f.reply(f.calls[1], {rawDrawingLimit:1024});
  assert.equal(rawReads, 1);
  assert.equal(f.writes.length, 2);
});

test('native ink keeps physical pen position, width, pressure and tilt through scroll, zoom and canvas insets', () => {
  let sizeAtOne;
  for (const [zoom, factor] of [
    [1, 1],
    [2, 1],
    [2, 0.5]
  ]) {
    const f = fixture(zoom, factor),
      oldFile = f.files.get('/virtual/MNInk/scratch.json'),
      s = f.stroke();
    assert.equal(s.a, null);
    assert.deepEqual(f.backup()[s.id].stroke.pts, plain(s.pts));
    const [request] = f.calls,
      [native] = request.strokes;
    assert.equal(request.size, 0);
    assert.equal(request.base, undefined);
    assert.equal(f.archiveReads.length, 0);
    assert.deepEqual(request.origin, { x: (105 + 42) / zoom, y: (111 + 67) / zoom });
    assert.deepEqual([native.pts[0], native.pts[1], native.pts[5], native.pts[6]], [0, 0, 17 / zoom, 14 / zoom]);
    assert.deepEqual([native.pts[2], native.pts[7]], [0.15, 0.85]);
    assert.deepEqual(native.tilt, [0, 4, 37, 14]);
    const physicalSizes = [native.pts[3], native.pts[4], native.pts[8], native.pts[9]].map(d => d * zoom);
    if (sizeAtOne) assert.deepEqual(physicalSizes, sizeAtOne);
    else sizeAtOne = physicalSizes;
    f.scroll.contentOffset = { x: 989, y: 360 }; // User moved the map while the helper merged.
    f.reply(request);
    f.reply(request);
    assert.deepEqual(f.scroll.contentOffset, { x: 989, y: 360 });
    assert.equal(f.writes.length, 1);
    assert.equal(f.scroll.native.marks.length, 2);
    assert.equal(f.visible.has(s.id), false);
    assert.equal(f.backup()[s.id], undefined);
    assert.equal(f.files.get('/virtual/MNInk/scratch.json'), oldFile);
  }
});

test('native preview and confirmed handwriting use identical brush, texture seed and geometry at arbitrary zoom', () => {
  for (const pdf of [false, true]) {
    const f = fixture(1.7, 0.73), target = pdf ? addPDF(f) : null;
    const stroke = {b:'pencil', color:'#bb44ff', op:0.7, size:4.3, sim:false, ps:0.9, linearPressure:true,
      pts:[142.3,194.5,0.71, 112.4,205.7,0.22, 151.2,184.1,0.43],
      tilt:[41,5, 16,-14, 40,-11], rawTilt:[41.02,4.99, 16.04,-14.01, 40.03,-10.98],
      tiltStrength:0.85, seed:pdf ? 0xffffffff : 0, nativePreview:true, lid:7};
    const ui = target ? target.ui : f.ui;
    const contact = pdf && f.w.inkPDFContact(target.doc, 7, 142.3, 194.5);
    const geom = f.w.inkNativePreviewGeometry(pdf ? target.doc : f.map, contact, stroke.pts[0], stroke.pts[1]);
    const units = geom.scale;
    assert.ok(Math.abs(units - (pdf ? 1 : 1 / 1.7)) < 1e-12);
    const expected = f.w.inkEncodeNativeStroke(stroke, stroke.pts[0], stroke.pts[1]);
    f.w.inkScaleNativePoints(expected.pts, units);
    const settled = [];
    f.w.inkFinishNativePreview = (job, ok) => {
      assert.equal(job.previewUI, ui);
      settled.push([job.previewLid,ok]);
    };
    const saved = target ? target.draw(stroke) : f.stroke(stroke);
    assert.equal(f.backup()[saved.id].stroke.seed, stroke.seed);
    const request = f.calls[0], result = request.strokes[0];
    assert.ok(Math.abs(geom.origin.x - request.origin.x) < 1e-10);
    assert.ok(Math.abs(geom.origin.y - request.origin.y) < 1e-10);
    assert.deepEqual({...result, pts:[]}, {...plain(expected), pts:[]});
    result.pts.forEach((val, i) => assert.ok(Math.abs(val - expected.pts[i]) < 1e-11));
    assert.equal(f.visible.has(saved.id), false, 'no approximate layer obscures the WebKit preview');
    assert.deepEqual(settled, []);
    f.reply(request, {}, ui);
    assert.deepEqual(settled, [[7,true]]);
    assert.equal(f.writes.at(-1).marks.at(-1).seed, stroke.seed);
    f.reply(request, {}, ui);
    assert.equal(settled.length, 1);
  }
});

test('closing an unsaved seeded stroke shows the local drawing before retiring its native preview', () => {
  const f = fixture(), settled = [];
  f.w.inkFinishNativePreview = (job, ok) => {
    assert.ok(f.visible.has(job.stroke.id));
    settled.push([job.previewLid, ok]);
  };
  const stroke = f.stroke({nativePreview:true, seed:0, lid:0});
  assert.equal(f.visible.has(stroke.id), false);
  f.w.inkDrainNativeStrokes(f.ui);
  f.w.inkDrainNativeStrokes(f.ui);
  assert.deepEqual(settled, [[0,false]]);
  assert.equal(f.backup()[stroke.id].stroke.seed, 0);
  assert.equal(f.backup()[stroke.id].mapDrawing.strokes[0].seed, 0);
});

function addPDF(f) {
  const host = {}, md5 = 'tutorial-pdf', bounds = {x:0, y:0, width:1000, height:1200};
  const canvas = {
    bounds, frame:bounds,
    subviews:[{toString:() => '[object PDFPageScrollView]', window:true, frame:bounds}],
    convertRectToView: rect => ({...rect})
  };
  const handwriting = {
    ...f.scroll, zoomScale:1, bounds, native:{marks:['existing PDF ink']},
    convertRectToView: rect => ({...rect})
  };
  const doc = {kind:'doc', host, md5, dc:{view:host, docMd5:md5, currPageIndex:0}, canvas, scroll:handwriting, handwriting};
  const ui = {surface:'doc', host, md5, topicId:f.ui.topicId, macHost:true,
    nativeStrokeCapability:true, addon:f.ui.addon, inputView:{window:true}, web:f.ui.web};
  f.views.doc = doc;
  f.w.INK_PANES.doc = ui;
  f.w.INK_SURF.doc = {kind:'doc', md5, place:f.w.inkDocPlaces(doc)};
  function draw(extra = {}) {
    f.w.INK_UI = ui;
    f.views.active = doc;
    try {
      const points = extra.pts || [105,111,0.15,122,125,0.85];
      const contact = f.w.inkPDFContact(doc, 1, points[0], points[1]);
      const page = f.w.inkPDFGesturePage(doc, contact, 1, points, 3);
      return f.stroke(extra, page);
    }
    finally { f.w.INK_UI = f.ui; f.views.active = f.views.map; }
  }
  return {ui, doc, handwriting, draw, reply:request => f.reply(request, {}, ui)};
}

function eraserFixture(onPDF = false, rear = true) {
  const f = fixture(2), pdf = onPDF && addPDF(f), ui = pdf ? pdf.ui : f.ui;
  const canvas = pdf ? pdf.handwriting : f.scroll;
  ui.nativeEraseCapability = true;
  ui.inputView.bounds = {x:0,y:0,width:1000,height:1200};
  let shift = 0;
  ui.inputView.convertRectToView = (r, target) => {
    assert.equal(target, canvas);
    return {x:r.x + shift, y:r.y, width:r.width, height:r.height};
  };
  const views = { ...f.views, active:pdf ? pdf.doc : f.map };
  const packet = {g:'erase1', first:true, rear, mode:'partial', markerOnly:true, r:12, pts:[110,200]};
  const collect = (overrides = {}) => {
    const m = {...packet, ...overrides};
    let page;
    if (pdf && m.first) {
      const contact = f.w.inkPDFContact(pdf.doc, m.g, m.pts[0], m.pts[1]);
      page = f.w.inkPDFGesturePage(pdf.doc, contact, m.g, m.pts, 2, m.r);
    }
    f.w.inkCollectNativeEraser(ui, views, m, page);
  };
  const end = (overrides = {}) => f.w.inkEndNativeEraser(ui, views, {g:packet.g,rear,...overrides});
  return {f,pdf,ui,views,canvas,collect,end,scrollBy:value => { shift += value; }};
}

test('continuous PDF and map self-tests check the live canvas without archiving or editing a drawing', () => {
  const f = fixture(), {w, ui, views, scroll} = f, pdf = addPDF(f);
  assert.equal(w.inkNativeReadiness(ui, views), '');
  assert.equal(w.inkNativeReadiness(pdf.ui, views), '');
  pdf.handwriting.respondsToSelector = key => key !== 'setDrawing:';
  assert.equal(w.inkNativeReadiness(pdf.ui, views), 'drawing');
  assert.equal(w.inkNativeReadiness(ui, views), '');
  scroll.native = {};
  assert.equal(w.inkNativeReadiness(ui, views), 'drawing');
  delete pdf.doc.handwriting;
  assert.equal(w.inkNativeReadiness(pdf.ui, views), 'page');
  assert.equal(w.inkNativeReadiness(ui, {...views, topicId:'other'}), 'map');
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.archiveReads, []);
});

for (const rear of [true,false]) {
  const tool = rear ? 'rear-tip' : 'toolbar';
  test(tool + ' eraser sends contact immediately and joins consecutive native path batches; misses leave handwriting untouched', () => {
    for (const onPDF of [false,true]) {
      const {f,ui,canvas,collect,end} = eraserFixture(onPDF, rear), scale = onPDF ? 1 : 0.5;
      collect();
      assert.ok(ui.nativeEraserGesture.contactDrawing.containsObject(canvas.native));
      const first = f.calls[0];
      assert.deepEqual(first.eraser, {pts:[110*scale,200*scale], radius:12*scale, mode:'partial',markerOnly:true});
      collect({first:false, pts:[110,200, 150,210]});
      assert.equal(f.calls.length, 1, 'wait for the first batch before sending the next');
      f.w.inkReceiveMapTransfer(ui, {id:first.id, op:'unchanged'});
      const req = f.calls[1];
      assert.deepEqual(req.eraser, {pts:[110,200,150,210].map(n => n*scale), radius:12*scale,
        mode:'partial',markerOnly:true});
      assert.equal(req.strokes, undefined);
      assert.equal(req.origin, undefined);
      end(); end();
      f.w.inkReceiveMapTransfer(ui, {id:req.id,op:'unchanged'});
      assert.equal(ui.nativeInFlight, null);
      assert.deepEqual(f.writes, []);
      assert.deepEqual(f.backup(), {});
    }
  });

  test(tool + ' erasure discards pending responses after cancellation, invalid input or a changed target', () => {
    for (const reason of ['cancel','changed transform','changed focus','document','page edge','out of bounds',
                           'wrong tip','different end','missing source','hidden','custom','lost capability','changed radius']) {
      const {f,ui,views,pdf,collect,end,scrollBy} = eraserFixture(['document','page edge'].includes(reason), rear);
      collect(reason === 'missing source' ? {rear:undefined} : {});
      if (reason === 'changed transform') scrollBy(75);
      if (reason === 'changed focus') views.sc = {notebookController:{focusNote:{noteId:'different'}}};
      if (reason === 'document') pdf.doc.dc.docMd5 = 'another-document';
      if (reason === 'page edge') collect({first:false, pts:[4,120]});
      if (reason === 'out of bounds') collect({first:false, pts:[-10,120]});
      if (reason === 'wrong tip') collect({first:false, rear:!rear});
      if (reason === 'hidden') f.w.INK_STORE.meta.layers[0].hidden = true;
      if (reason === 'custom') {
        f.w.INK_STORE.meta.layers.push({id:'overlay'});
        f.w.inkSetActiveLayer('overlay');
      }
      if (reason === 'lost capability') ui.nativeEraseCapability = false;
      if (reason === 'changed radius') collect({first:false, r:18});
      end({cancelled:reason === 'cancel', rear:reason === 'different end' ? !rear : rear});
      assert.equal(ui.nativeEraserGesture, null, reason);
      for (const request of f.calls.slice()) f.reply(request, {}, ui);
      assert.equal(f.calls.length, reason === 'missing source' ? 0 : 1, reason);
      assert.deepEqual(f.writes, [], reason);
    }
  });
}

test('a toolbar eraser with an unavailable native bridge explains the stock eraser once', () => {
  const {f,ui,collect,end} = eraserFixture(false, false);
  ui.nativeBridgeBuild = true;
  ui.nativeStrokeCapability = ui.nativeEraseCapability = false;
  collect(); end();
  collect(); end();
  assert.equal(f.calls.length, 0);
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0], /MarginNote’s eraser/);
});

test('MN Ink undo and redo traverse confirmed native edits independently in each pane', () => {
  const f = fixture(), pdf = addPDF(f);
  const original = plain(f.scroll.native);
  f.stroke(); f.reply();
  const first = plain(f.scroll.native);
  f.stroke({color:'#443355'});
  assert.equal(f.w.inkUndoRedo(f.ui.addon, false), false, 'pending stroke');
  f.reply();
  const second = plain(f.scroll.native);
  assert.equal(f.w.inkPerformNativeHistory(pdf.ui, false), false, 'unused PDF must not undo the map');
  pdf.draw(); pdf.reply(f.calls.at(-1));
  const doc = plain(pdf.handwriting.native);
  assert.equal(f.w.inkUndoRedo(f.ui.addon, false), true);
  assert.deepEqual(f.scroll.native, first);
  assert.equal(f.ui.nativeRevision, null);
  assert.deepEqual(plain(f.w.inkHistoryState(f.ui)), {canUndo:true, canRedo:true, count:1});
  assert.equal(f.w.inkUndoRedo(f.ui.addon, false), true);
  assert.deepEqual(f.scroll.native, original);
  assert.equal(f.w.inkUndoRedo(f.ui.addon, false), false, 'must stop at the pre-session drawing');
  assert.deepEqual(pdf.handwriting.native, doc);
  assert.equal(f.w.inkPerformNativeHistory(pdf.ui, false), true);
  assert.deepEqual(pdf.handwriting.native.marks, ['existing PDF ink']);
  assert.equal(f.w.inkUndoRedo(f.ui.addon, true), true);
  assert.deepEqual(f.scroll.native, first);
  assert.equal(f.w.inkUndoRedo(f.ui.addon, true), true);
  assert.deepEqual(f.scroll.native, second);
  assert.equal(f.w.inkPerformNativeHistory(pdf.ui, true), true);
  assert.deepEqual(pdf.handwriting.native, doc);
});

test('a new local stroke branches from the visible drawing and keeps intervening iPad edits', () => {
  const f = fixture();
  f.stroke(); f.reply();
  const first = plain(f.scroll.native);
  f.stroke(); f.reply();
  assert.equal(f.w.inkPerformNativeHistory(f.ui, false), true);
  f.stroke({color:'#227733'}); f.reply();
  assert.equal(f.w.inkPerformNativeHistory(f.ui, true), false);
  assert.equal(f.w.inkPerformNativeHistory(f.ui, false), true);
  assert.deepEqual(f.scroll.native, first);
  f.scroll.native = {marks:['synced Apple Pencil stroke']};
  f.stroke(); f.reply();
  assert.equal(f.w.inkPerformNativeHistory(f.ui, false), true);
  assert.deepEqual(f.scroll.native.marks, ['synced Apple Pencil stroke']);
  assert.equal(f.w.inkPerformNativeHistory(f.ui, false), false);
});

test('native undo evicts older steps by count and drawing size and keeps one edit on large maps', () => {
  for (const limit of ['steps', 'bytes']) {
    const f = fixture();
    if (limit === 'steps') f.w.INK_NATIVE_HISTORY_STEPS = 2;
    else f.w.INK_NATIVE_HISTORY_BYTES = 50;
    f.stroke(); f.reply();
    const first = plain(f.scroll.native);
    f.stroke(); f.reply();
    const second = plain(f.scroll.native);
    f.stroke(); f.reply();
    assert.equal(f.w.inkPerformNativeHistory(f.ui, false), true);
    assert.deepEqual(f.scroll.native, second);
    if (limit === 'steps') {
      assert.equal(f.w.inkPerformNativeHistory(f.ui, false), true);
      assert.deepEqual(f.scroll.native, first);
    }
    assert.equal(f.w.inkPerformNativeHistory(f.ui, false), false);
  }
});

test('a confirmed toolbar or rear-tip erase is one reversible native edit on either surface', () => {
  for (const onPDF of [false, true]) for (const rear of [false, true]) {
    const {f, ui, canvas, collect, end} = eraserFixture(onPDF, rear);
    const before = plain(canvas.native);
    collect(); end();
    f.reply(f.calls[0], {}, ui);
    assert.deepEqual(canvas.native.marks, []);
    assert.equal(f.w.inkPerformNativeHistory(ui, false), true);
    assert.deepEqual(canvas.native, before);
    assert.equal(f.w.inkPerformNativeHistory(ui, true), true);
    assert.deepEqual(canvas.native.marks, []);
  }
});

test('native erase changes are visible during contact and one undo restores every changed batch', () => {
  for (const onPDF of [false,true]) for (const rear of [false,true]) {
    const {f,ui,canvas,collect,end} = eraserFixture(onPDF, rear);
    canvas.native = {marks:['a','b','c']};
    collect();
    f.reply(f.calls[0], {}, ui);
    assert.deepEqual(canvas.native.marks, ['a','b']);
    assert.equal(f.w.inkPerformNativeHistory(ui, false), false, 'undo waits for tip-up');
    collect({first:false,pts:[150,210,155,220]});
    f.reply(f.calls[1], {}, ui);
    assert.deepEqual(canvas.native.marks, ['a']);
    end();
    assert.equal(f.calls.length, 2, 'no duplicate erase at lift');
    assert.equal(f.w.inkPerformNativeHistory(ui, false), true);
    assert.deepEqual(canvas.native.marks, ['a','b','c']);
    assert.equal(f.w.inkPerformNativeHistory(ui, false), false);
    assert.equal(f.w.inkPerformNativeHistory(ui, true), true);
    assert.deepEqual(canvas.native.marks, ['a']);
  }
});

test('cancelling an applied eraser gesture rolls back its batches and preserves the previous redo branch', () => {
  const {f,ui,canvas,collect,end} = eraserFixture();
  f.stroke(); f.reply();
  const redo = plain(canvas.native);
  assert.equal(f.w.inkPerformNativeHistory(ui, false), true);
  const before = plain(canvas.native);
  collect(); f.reply(f.calls.at(-1));
  assert.deepEqual(canvas.native.marks, []);
  collect({first:false,pts:[160,220]});
  const pending = f.calls.at(-1);
  end({cancelled:true});
  f.reply(pending);
  assert.deepEqual(canvas.native, before);
  assert.equal(ui.nativeRevision, null, 'cancel invalidates the helper’s edited drawing revision');
  assert.equal(f.w.inkPerformNativeHistory(ui, false), false);
  assert.equal(f.w.inkPerformNativeHistory(ui, true), true);
  assert.deepEqual(canvas.native, redo);
});

test('cancellation never restores a replaced canvas or overwrites a synced edit', () => {
  for (const change of ['sync','map canvas','PDF canvas']) {
    const {f,ui,canvas,collect,end,pdf} = eraserFixture(change === 'PDF canvas');
    collect(); f.reply(f.calls[0], {}, ui);
    assert.equal(f.writes.length, 1);
    if (change === 'sync') canvas.native = {marks:['new Apple Pencil handwriting']};
    else if (pdf) pdf.doc.handwriting = {...canvas};
    else f.map.canvas = {...f.map.canvas};
    end({cancelled:true});
    assert.equal(f.writes.length, 1, change);
    assert.deepEqual(canvas.native.marks, change === 'sync' ? ['new Apple Pencil handwriting'] : [], change);
  }
});

test('losing a live transfer restores only confirmed batches and ignores its delayed result', () => {
  for (const failure of ['disconnect','timeout']) {
    const {f,ui,canvas,collect,end} = eraserFixture();
    canvas.native = {marks:['a','b']};
    collect(); f.reply(f.calls[0]);
    collect({first:false,pts:[160,220]});
    const pending = f.calls[1];
    if (failure === 'timeout') ui.nativeInFlight.stream.timer.fn();
    else f.reply(pending,{ok:false,error:'disconnected'});
    f.reply(pending);
    end();
    assert.deepEqual(canvas.native.marks, ['a','b']);
    assert.equal(ui.nativeEraserGesture, null);
    assert.equal(ui.nativeOrder.length, 0);
    assert.deepEqual(f.backup(), {});
  }
});

test('a pane draining inside the live eraser setter can restore only the original, still-mounted canvas', () => {
  for (const replaced of [false,true]) {
    const {f,ui,canvas,collect} = eraserFixture();
    const setter = canvas.performSelectorWithObject.bind(canvas);
    canvas.performSelectorWithObject = (key, next) => {
      setter(key, next);
      if (f.writes.length === 1) {
        f.w.inkDrainNativeStrokes(ui);
        if (replaced) f.map.canvas = {...f.map.canvas};
      }
    };
    collect(); f.reply(f.calls[0]);
    assert.equal(f.writes.length, replaced ? 1 : 2);
    assert.deepEqual(canvas.native.marks, replaced ? [] : ['old native ink']);
    assert.equal(ui.nativeOrder.length, 0);
  }
});

test('live eraser waits for the preceding pen and keeps that pen in the grouped undo snapshot', () => {
  const {f,ui,canvas,collect,end} = eraserFixture();
  f.stroke();
  collect();
  assert.equal(f.calls.length, 1, 'the pen owns this queue slot');
  f.reply(f.calls[0]);
  const afterPen = plain(canvas.native);
  assert.ok(f.calls[1].eraser);
  f.reply(f.calls[1]);
  assert.equal(canvas.native.marks.length, afterPen.marks.length - 1, 'erase is visible before lift');
  end();
  assert.equal(f.w.inkPerformNativeHistory(ui, false), true);
  assert.deepEqual(canvas.native, afterPen);
  assert.equal(f.w.inkPerformNativeHistory(ui, false), true);
  assert.deepEqual(canvas.native.marks, ['old native ink']);
});

test('a new eraser contact while the prior pen-up settles has a separate undo boundary', () => {
  const {f,ui,canvas,collect,end} = eraserFixture();
  canvas.native = {marks:['a','b','c']};
  collect();
  f.reply(f.calls[0]);
  collect({first:false,pts:[145,220]});
  end();
  collect({g:'erase2'});
  assert.equal(f.calls.length, 2);
  f.reply(f.calls[1]);
  assert.deepEqual(canvas.native.marks, ['a']);
  f.reply(f.calls[2]);
  end({g:'erase2'});
  assert.deepEqual(canvas.native.marks, []);
  assert.equal(f.w.inkPerformNativeHistory(ui, false), true);
  assert.deepEqual(canvas.native.marks, ['a']);
  assert.equal(f.w.inkPerformNativeHistory(ui, false), true);
  assert.deepEqual(canvas.native.marks, ['a','b','c']);
});

test('one erase can finish its own add-on changes while an unrelated add-on commit keeps undo precedence', () => {
  for (const sameGesture of [true,false]) {
    const {f,ui,views,canvas,collect} = eraserFixture();
    f.w.inkPushState = () => {};
    collect(); f.reply(f.calls[0]);
    f.store.dirty._ = true;
    if (!sameGesture) f.w.inkCommit('separate edit');
    f.w.inkHandleMsg(views, {t:'eraseEnd', g:'erase1', rear:true});
    assert.equal(f.w.inkPerformNativeHistory(ui, false), sameGesture ? true : null);
    assert.deepEqual(canvas.native.marks, sameGesture ? ['old native ink'] : []);
  }
});

test('an unconfirmed history write cannot be retried against a changed native drawing', () => {
  const f = fixture();
  f.stroke(); f.reply();
  let attempts = 0;
  f.scroll.performSelectorWithObject = function () {
    attempts++;
    this.native = {marks:['stock edit during setter']};
  };
  assert.equal(f.w.inkPerformNativeHistory(f.ui, false), false);
  assert.equal(f.w.inkPerformNativeHistory(f.ui, false), false);
  assert.equal(attempts, 1);
  assert.deepEqual(f.scroll.native.marks, ['stock edit during setter']);
});

test('history refuses a different native drawing, focus or target and never falls through to host undo', () => {
  for (const change of ['remote edit', 'changed focus', 'changed canvas', 'remote edit after undo']) {
    const f = fixture();
    const nc = {focusNote:{noteId:'first'}};
    f.views.sc = {notebookController:nc};
    f.stroke(); f.reply();
    const redo = change === 'remote edit after undo';
    if (redo) assert.equal(f.w.inkUndoRedo(f.ui.addon, false), true);
    if (change.startsWith('remote')) f.scroll.native = {marks:['subsequent Apple Pencil edit']};
    if (change === 'changed focus') nc.focusNote = {noteId:'other'};
    if (change === 'changed canvas') f.map.canvas = {...f.map.canvas};
    const before = plain(f.scroll.native);
    assert.deepEqual(plain(f.w.inkHistoryState(f.ui)), {canUndo:false, canRedo:false, count:1});
    assert.equal(f.w.inkUndoRedo(f.ui.addon, redo), false);
    assert.deepEqual(f.scroll.native, before);
  }
});

test('sidecar writes own the next undo even when a native write finishes later', () => {
  for (const delayed of [false, true]) {
    const f = fixture();
    let hostUndos = 0;
    Object.assign(f.w, { UndoManager:{sharedInstance:() => ({canUndo:() => true, undo:() => hostUndos++})},
      inkReloadIfChanged:() => false });
    f.stroke();
    if (!delayed) f.reply();
    f.store.dirty._ = true;
    f.w.inkCommit('sidecar');
    if (delayed) f.reply();
    const before = plain(f.scroll.native);
    assert.equal(f.w.inkUndoRedo(f.ui.addon, false), true);
    assert.equal(hostUndos, 1);
    assert.deepEqual(f.scroll.native, before);
  }
});

test('paired PDF and mind-map strokes keep separate drawings, revision caches and recovery records', () => {
  const f = fixture(), pdf = addPDF(f);
  const m1 = f.stroke(), p1 = pdf.draw({color:'#662255', rawTilt:[-2,5,41,-8]});
  const [mapReq, pdfReq] = f.calls;
  assert.equal(p1.a, 'page:tutorial-pdf:0');
  assert.deepEqual(pdfReq.origin, {x:105, y:111});
  assert.deepEqual(pdfReq.strokes[0].tilt, [-2,5,41,-8]);
  assert.equal(f.backup()[p1.id].stroke.a, p1.a);
  assert.equal(f.backup()[m1.id].state, 'pending');
  f.w.inkRestoreNativeBackups(f.store);
  assert.deepEqual(f.store.strokes.map(s => s.id), ['legacy']);
  pdf.reply(mapReq); // A late message delivered to the wrong drawing page.
  assert.equal(f.writes.length, 0);
  pdf.reply(pdfReq);
  assert.equal(f.backup()[p1.id], undefined);
  assert.equal(f.backup()[m1.id].state, 'pending');
  const confirmedPDF = plain(pdf.handwriting.native);
  f.scroll.native.marks.push('concurrent native map edit');
  f.reply(mapReq);
  assert.deepEqual(pdf.handwriting.native, confirmedPDF);
  f.reply(f.calls.at(-1));
  assert.deepEqual(f.scroll.native.marks.slice(0,2), ['old native ink','concurrent native map edit']);
  pdf.draw(); f.stroke();
  const [pdfSecond, mapSecond] = f.calls.slice(-2);
  assert.equal(pdfSecond.baseRevision, 'rev-' + pdfReq.id);
  assert.equal(mapSecond.baseRevision, 'rev-' + f.calls[2].id);
  f.reply(mapSecond); pdf.reply(pdfSecond);
  assert.deepEqual(f.backup(), {});
  assert.equal(pdf.handwriting.native.marks.length, 3);
  assert.equal(f.scroll.native.marks.length, 4);
});

test('PDF input keeps its pen-down page through the native write and rejects a gutter, a crossing or a recycled page', () => {
  const f = fixture(), pdf = addPDF(f), {doc, ui} = pdf;
  const [left] = doc.canvas.subviews;
  left.frame = {x:0, y:0, width:490, height:1200};
  left.index = 9;
  const right = {...left, index:8, frame:{...left.frame, x:510}};
  doc.canvas.subviews.push(right);
  doc.dc.currPageIndex = 9;
  f.w.INK_UI = ui;
  f.views.active = doc;
  const reports = [], call = f.w.inkCall;
  f.w.inkCall = (name, data) => name === 'mapTransfer' ? call(name, data) : reports.push([name, data]);
  f.w.inkHistoryState = () => ({});
  function down(lid, x, y = 50) {
    f.w.inkHandleMsg(f.views, {t:'pdfStrokeContact', lid, x, y});
  }
  function up(lid, xs, scribble = false) {
    const packet = {t:'stroke', lid, tool:'pen', b:'fountain', size:4, ps:1, linearPressure:true,
      pts:xs.flatMap((x,i) => [x, 50 + i * 2, i ? 0.9 : 0.11]), rawTilt:[-4,5,33,8]};
    f.w.inkHandleMsg(f.views, scribble ? {t:'scribble', stroke:packet} : packet);
  }
  down(1, 650);
  up(1, [650,680]);
  const [request] = f.calls;
  assert.equal(Object.values(f.backup())[0].stroke.a, 'page:tutorial-pdf:8');
  assert.ok(Math.abs(request.origin.x - 650) < 0.01);
  assert.deepEqual(request.strokes[0].tilt, [-4,5,33,8]);
  assert.deepEqual([request.strokes[0].pts[2], request.strokes[0].pts[7]], [0.11,0.9]);
  pdf.reply(request);
  const existing = plain(pdf.handwriting.native);
  down(2, 500); up(2, [500,600]); // The pen started in the gutter.
  down(3, 480); up(3, [480,710]); // Bounding-box center is on the other page.
  down(4, 480); up(4, [480,710], true);
  down(5, 600); right.index = 12; up(5, [600,610]);
  down(6, 600); right.frame.x += 10; up(6, [600,605]);
  up(7, [600,610]); // No pen-down for this gesture on this mounted page.
  assert.deepEqual(reports.filter(([name]) => name === 'committed').map(([,p]) => p.ok),
    [true,false,false,false,false,false,false]);
  assert.equal(reports.filter(([name]) => name === 'error').length, 6);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.backup(), {});
  assert.deepEqual(f.store.strokes.map(s => s.id), ['legacy']);
  assert.deepEqual(pdf.handwriting.native, existing);
});

test('a zoomed page clips both overlay layers without shifting their page-relative paths', () => {
  const f = fixture(), w = f.w;
  const g = {marker:{}, pen:{}, x:0, y:0, hidden:false};
  const page = {x:-60, y:-30, w:800, h:1200, s:0.8, clip:{x:10, y:15, width:400, height:700}};
  for (const x of [-60,-160]) {
    page.x = x;
    w.inkPlaceGroup('page:doc:1', g, page);
    for (const layer of [g.marker,g.pen]) {
      assert.equal(layer.masksToBounds, true);
      const {position, bounds} = layer;
      // CALayer's default anchor is the center of its bounds.
      assert.equal(position.x - bounds.width / 2, page.clip.x);
      assert.equal(position.y - bounds.height / 2, page.clip.y);
      assert.equal(position.x - bounds.width / 2 - bounds.x, page.x);
      assert.equal(position.y - bounds.height / 2 - bounds.y, page.y);
    }
  }
});

test('a PDF eraser crossing a clipped slot cancels native erasure and cannot touch the peer page', () => {
  const {f, pdf, ui, views} = eraserFixture(true);
  f.w.INK_UI = ui;
  const key = 'page:tutorial-pdf:0';
  const places = {
    [key]:{x:-150,y:0,s:0.9,w:900,h:1200,clip:{x:0,y:0,width:480,height:1000}},
    'page:tutorial-pdf:1':{x:240,y:0,s:1,w:1000,h:1300,clip:{x:500,y:0,width:500,height:1000}}
  };
  f.w.inkDocPlaces = () => places;
  // Exercise the gate before either native or sidecar erasure. The real
  // native canvas mutation is independently tested for each eraser tool.
  const native = [], sidecar = [], errors = [];
  f.w.inkCollectNativeEraser = (_, __, m, page) => {
    ui.nativeEraserGesture = {g:m.g};
    native.push(page.key);
  };
  f.w.inkErase = (_, __, page) => sidecar.push(page.key);
  f.w.inkCall = (name, value) => { if (name === 'error') errors.push(value); };
  const packet = (first, x) => f.w.inkHandleMsg(views,
    {t:'erase', g:'erase1', first, rear:true, r:12, mode:'partial', pts:[x,100]});
  packet(true,400);
  packet(false,460);
  packet(false,470); // Center inside slot, but the eraser circle crosses the clipped edge.
  packet(false,520);
  assert.deepEqual(native, [key,key]);
  assert.deepEqual(sidecar, [key,key]);
  assert.equal(ui.nativeEraserGesture, null);
  assert.match(errors[0], /one PDF page/);
  assert.equal(pdf.handwriting.native.marks.length, 1);
});

test('a late PDF result after the reader switches documents preserves the original page without writing to either native pane', () => {
  const f = fixture(), pdf = addPDF(f), s = pdf.draw(), request = f.calls[0];
  f.views.doc = {...pdf.doc, dc:{...pdf.doc.dc, docMd5:'replacement'}, md5:'replacement'};
  pdf.reply(request);
  assert.equal(f.writes.length, 0);
  assert.deepEqual(pdf.handwriting.native.marks, ['existing PDF ink']);
  assert.equal(f.backup()[s.id].state, 'local');
  assert.equal(f.store.byId[s.id].a, 'page:tutorial-pdf:0');
  f.views.doc = pdf.doc;
  pdf.reply(request);
  assert.equal(f.writes.length, 0);
});

test('captured strokes before a known bridge reconnects wait on the verified PDF and map canvases, independently', () => {
  const f = fixture(), pdf = addPDF(f);
  f.w.inkRememberNativeBridge(); // Persists across remounts; the PDF has never seen a capability message.
  f.ui.nativeStrokeCapability = false; f.ui.nativeBridgeBuild = true;
  pdf.ui.nativeStrokeCapability = undefined; pdf.ui.nativeBridgeBuild = true;
  const one = f.stroke(), two = pdf.draw(), three = pdf.draw();
  assert.equal(f.calls.length, 0);
  assert.deepEqual(Object.values(f.backup()).map(entry => entry.state), ['pending','pending','pending']);
  assert.equal(f.store.strokes.length, 1);
  assert.equal(f.notices.filter(text => text.includes('queued')).length, 2);
  pdf.ui.nativeStrokeCapability = true;
  f.w.inkResumeNativeMerge(pdf.ui, pdf.ui.nativeStrokes[two.id]);
  pdf.reply(f.calls[0]); pdf.reply(f.calls[1]);
  assert.equal(pdf.handwriting.native.marks.length, 3);
  assert.equal(f.backup()[three.id], undefined);
  assert.equal(f.backup()[one.id].state, 'pending');
  f.scroll.native.marks.push('remote map edit');
  f.ui.nativeStrokeCapability = true;
  f.w.inkResumeNativeMerge(f.ui, f.ui.nativeStrokes[one.id]);
  f.reply(f.calls[2]);
  assert.deepEqual(f.scroll.native.marks.slice(0,2), ['old native ink','remote map edit']);
  assert.deepEqual(f.backup(), {});
});

test('the first bridge handshake saves early PDF and map ink against the newest native drawings', () => {
  const f = fixture(), pdf = addPDF(f);
  for (const ui of [f.ui, pdf.ui]) Object.assign(ui, {nativeBridgeBuild:true, nativeStrokeCapability:false});
  const one = f.stroke(), two = pdf.draw();
  assert.equal(f.calls.length, 0);
  assert.deepEqual(Object.keys(f.backup()), [one.id, two.id]);
  f.scroll.native.marks.push('remote Apple Pencil stroke');
  pdf.handwriting.native.marks = []; // A remote erase before the first handshake.
  for (const [ui, s] of [[f.ui, one], [pdf.ui, two]]) {
    const timeout = ui.nativeRetryTimer;
    assert.ok(timeout.delay > 0 && timeout.delay <= 8);
    ui.nativeStrokeCapability = true;
    f.w.inkResumeNativeMerge(ui, ui.nativeStrokes[s.id]);
    assert.equal(timeout.cancelled, true);
    timeout.fn(); // Already delivered timers must not duplicate the submission.
    f.reply(f.calls.at(-1), {}, ui);
  }
  assert.deepEqual(f.scroll.native.marks.slice(0, 2), ['old native ink', 'remote Apple Pencil stroke']);
  assert.equal(f.scroll.native.marks.length, 3);
  assert.equal(pdf.handwriting.native.marks.length, 1);
  assert.deepEqual(f.backup(), {});
});

test('a first handshake can also start before the map has a handwriting canvas', () => {
  for (const switchFocus of [false, true]) {
    const f = fixture(2), opening = openingCanvas(f);
    const controller = f.views.sc.notebookController = {focusNote:{noteId:'first'}};
    Object.assign(f.ui, {nativeBridgeBuild:true, nativeStrokeCapability:false});
    const one = f.stroke();
    assert.equal(f.backup()[one.id].state, 'pending');
    assert.equal(opening.requests(), 0);
    f.ui.nativeStrokeCapability = true;
    if (switchFocus) controller.focusNote = {noteId:'second'};
    f.w.inkResumeNativeMerge(f.ui, f.ui.nativeStrokes[one.id]);
    if (switchFocus) {
      assert.equal(f.calls.length, 0);
      assert.equal(f.backup()[one.id].state, 'local');
    } else {
      assert.equal(opening.requests(), 1);
      f.map.scroll = f.scroll;
      opening.advance(200);
      assert.equal(f.calls.length, 1);
      assert.deepEqual(f.calls[0].origin, {x:(105+42)/2, y:(111+67)/2});
      f.reply();
      assert.equal(f.writes.length, 1);
      assert.deepEqual(f.backup(), {});
    }
  }
});

test('a missing first bridge preserves queued ink locally once and stops waiting for subsequent strokes', () => {
  const f = fixture();
  let now = 10000;
  f.w.Date = {now:() => now};
  Object.assign(f.ui, {nativeBridgeBuild:true, nativeStrokeCapability:false});
  const one = f.stroke(), two = f.stroke();
  assert.deepEqual(Object.keys(f.backup()), [one.id, two.id]);
  now += f.w.INK_BRIDGE_STARTUP_MS;
  f.ui.nativeRetryTimer.fn();
  assert.equal(f.backup()[one.id].state, 'local');
  assert.equal(f.backup()[two.id].state, 'local');
  assert.equal(f.notices.filter(text => text.includes('Saved locally')).length, 1);
  const three = f.stroke();
  assert.deepEqual(f.store.strokes.map(stroke => stroke.id), ['legacy',one.id,two.id,three.id]);
  f.ui.nativeStrokeCapability = true;
  f.w.inkResumeNativeMerge(f.ui, f.ui.nativeStrokes[one.id]);
  assert.deepEqual(f.calls, []);
});

test('stock and iPad builds retain their unpaired drawing behavior', () => {
  for (const macHost of [true, false]) {
    const f = fixture();
    Object.assign(f.ui, {macHost, nativeBridgeBuild:false, nativeStrokeCapability:false});
    f.stroke(); f.stroke();
    assert.equal(f.store.strokes.length, 3);
    assert.deepEqual(f.notices, []);
    assert.deepEqual(f.backup(), {});
    assert.deepEqual(f.calls, []);
  }
});

test('reopening a different map before an offline stroke reconnects keeps the stroke local', () => {
  const f = fixture();
  f.w.inkRememberNativeBridge();
  Object.assign(f.ui, {nativeBridgeBuild:true, nativeStrokeCapability:false});
  const one = f.stroke();
  f.map.scroll = {...f.scroll, native:{marks:['another map']}};
  f.ui.nativeStrokeCapability = true;
  f.w.inkResumeNativeMerge(f.ui, f.ui.nativeStrokes[one.id]);
  assert.deepEqual(f.calls, []);
  assert.equal(f.backup()[one.id].state, 'local');
  assert.equal(f.store.byId[one.id].id, one.id);
});

test('native handwriting keeps pen angles with a round nib and leaves fallback ink unchanged', () => {
  const rawTilt = [-3.125, 0, 36.375, -12];
  for (const [tool, b] of [['pen', 'ballpoint'], ['marker', 'marker'], ['pen', 'fountain']]) {
    const f = fixture(), settings = { tool, b, tiltStrength: 0, tilt: undefined };
    const s = f.stroke({ ...settings, rawTilt });
    const native = f.calls[0].strokes[0];
    assert.deepEqual(native.tilt, rawTilt);
    assert.equal(native.pts[3], native.pts[4]);
    assert.equal(native.pts[8], native.pts[9]);
    assert.equal(f.backup()[s.id].stroke.tilt, undefined);
    assert.equal(f.backup()[s.id].stroke.rawTilt, undefined);
    const noSensor = fixture();
    noSensor.stroke(settings);
    assert.deepEqual(native.pts, noSensor.calls[0].strokes[0].pts);
    assert.equal(noSensor.calls[0].strokes[0].tilt, undefined);
  }
  const malformed = fixture();
  malformed.stroke({ rawTilt: [12, 101, 3, 4] });
  assert.deepEqual(malformed.calls[0].strokes[0].tilt, [0, 4, 37, 14]);
});

test('queued strokes merge in order, with the previous confirmed native drawing as each base', () => {
  const f = fixture(),
    a = f.stroke(),
    b = f.stroke();
  assert.equal(f.calls.length, 1);
  f.reply(f.calls[0]);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].baseRevision, 'rev-' + f.calls[0].id);
  f.reply(f.calls[0]);
  f.reply(f.calls[1]);
  f.reply(f.calls[1]);
  assert.equal(f.writes.length, 2);
  assert.equal(f.scroll.native.marks.length, 3);
  assert.deepEqual(f.backup(), {});
  assert.notEqual(a.id, b.id);
  assert.equal(f.baseUploads.length, 1);
});

test('a concurrent native change forces a fresh base; a stale attempt cannot overwrite it', () => {
  const f = fixture();
  f.stroke();
  const original = f.calls[0];
  f.scroll.native.marks.push('other writer');
  f.reply(original);
  assert.equal(f.writes.length, 0);
  const retry = f.calls[1];
  assert.notEqual(retry.id, original.id);
  assert.equal(retry.baseRevision, undefined);
  f.reply(original);
  assert.equal(f.writes.length, 0);
  f.reply(retry);
  assert.deepEqual(f.scroll.native.marks.slice(0, 2), ['old native ink', 'other writer']);
  assert.equal(f.scroll.native.marks.length, 3);
});

test('an iPad edit or focus change during the last recovery write cannot be overwritten', () => {
  for (const change of ['ink', 'focus']) {
    const f = fixture();
    const controller = {focusNote:{noteId:'original'}};
    f.views.sc = {notebookController:controller};
    const stroke = f.stroke();
    const journal = f.w.inkWriteNativeBackup;
    f.w.inkWriteNativeBackup = (...args) => {
      journal(...args);
      if (args[2] !== 'inserting') return;
      f.w.inkWriteNativeBackup = journal;
      f.scroll.native = {marks:['iPad update']};
      if (change === 'focus') controller.focusNote = {noteId:'another'};
    };
    f.reply();
    assert.equal(f.writes.length, 0, change);
    assert.deepEqual(f.scroll.native.marks, ['iPad update'], change);
    if (change === 'ink') {
      assert.equal(f.backup()[stroke.id].state, 'pending');
      assert.equal(f.calls.length, 2);
      f.reply();
      assert.equal(f.scroll.native.marks[0], 'iPad update');
      assert.equal(f.scroll.native.marks.length, 2);
      assert.deepEqual(f.backup(), {});
    } else {
      assert.equal(f.calls.length, 1);
      assert.equal(f.backup()[stroke.id].state, 'local');
    }
  }
});

test('exhausted retries and a changed map preserve the original once in editable fallback storage and the recovery journal', () => {
  for (const cause of ['response', 'corrupt', 'changed pane', 'persistent conflict']) {
    const f = fixture(),
      s = f.stroke();
    if (cause === 'changed pane') f.views.map = { ...f.map, host: {} };
    if (cause === 'persistent conflict') {
      for (let i = 0; i < 4; i++) {
        f.scroll.native.marks.push('other writer ' + i);
        f.reply();
      }
    } else {
      const values =
        cause === 'response'
          ? { ok: false, error: 'bridge refused' }
          : cause === 'corrupt'
            ? { corrupt: true }
            : {};
      f.reply(f.calls[0], values);
      while (f.ui.nativeRetryTimer) {
        f.ui.nativeRetryTimer.fn();
        f.reply(f.calls.at(-1), values);
      }
    }
    f.reply(f.calls[0]);
    assert.equal(f.writes.length, 0, cause);
    assert.deepEqual(
      f.store.strokes.map(s => s.id),
      ['legacy', s.id],
      cause
    );
    assert.equal(f.backup()[s.id].state, 'local', cause);
    assert.deepEqual(f.backup()[s.id].mapDrawing.strokes[0].tilt, [0,4,37,14], cause);
    assert.ok(f.notices.length, cause);
    const oldFormat = JSON.parse(JSON.parse(f.files.get('/virtual/MNInk/scratch.json')).ink);
    assert.deepEqual(oldFormat.strokes[0], legacy);
    assert.deepEqual(oldFormat.strokes[1].pts, plain(s.pts));
  }
});

test('a throwing host setter keeps a recovery copy when the current result is uncertain', () => {
  const f = fixture(),
    s = f.stroke();
  f.scroll.performSelectorWithObject = () => {
    throw new Error('outcome unknown');
  };
  f.reply();
  assert.equal(f.backup()[s.id].state, 'inserting');
  assert.deepEqual(f.backup()[s.id].stroke.tilt, plain(s.tilt));
  f.w.inkRestoreNativeBackups(f.store);
  f.reply();
  assert.deepEqual(
    f.store.strokes.map(s => s.id),
    ['legacy']
  );
  assert.ok(f.notices.some(m => m.includes('unconfirmed')));
});

test('a failed final canvas read leaves a recoverable pending stroke before any setter runs', () => {
  const f = fixture(), stroke = f.stroke();
  const read = f.w.inkGetNativeDrawing;
  f.w.inkGetNativeDrawing = () => { throw new Error('temporary read failure'); };
  f.reply();
  assert.equal(f.writes.length, 0);
  assert.equal(f.backup()[stroke.id].state, 'pending');
  f.w.inkGetNativeDrawing = read;
  f.ui.nativeRetryTimer.fn();
  f.reply();
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.backup(), {});
});

test('reconnecting retries on the original canvas with fresh ink, position and raw angles, in pen-up order', () => {
  const f = fixture(2), rawTilt = [3.125, -2, 25.25, -39];
  const one = f.stroke({b: 'ballpoint', tilt: undefined, rawTilt});
  const two = f.stroke({color: '#112244'});
  const first = f.calls[0];
  f.ui.nativeStrokeCapability = false;
  f.reply(first, {ok:false, error:'connection interrupted'});
  assert.equal(f.calls.length, 1);
  assert.equal(f.backup()[one.id].state, 'pending');
  assert.deepEqual(f.backup()[one.id].mapDrawing.strokes[0].tilt, rawTilt);
  f.ui.nativeRetryTimer.fn();
  assert.equal(f.calls.length, 1);
  f.scroll.native.marks.push('other writer');
  f.scroll.contentOffset = {x:125, y:92};
  f.ui.nativeStrokeCapability = true;
  f.w.inkResumeNativeMerge(f.ui, f.ui.nativeStrokes[one.id]);
  const retry = f.calls[1];
  assert.notEqual(retry.id, first.id);
  assert.deepEqual(retry.strokes, first.strokes);
  assert.deepEqual(retry.origin, first.origin);
  f.reply(first);
  assert.equal(f.writes.length, 0);
  f.reply(retry);
  f.reply(f.calls[2]);
  assert.deepEqual(f.scroll.native.marks.slice(0,2), ['old native ink', 'other writer']);
  assert.deepEqual(f.scroll.native.marks.slice(2).map(s => s.color), ['#225566','#112244']);
  assert.deepEqual(f.backup(), {});
  assert.equal(f.store.byId[one.id], undefined);
  assert.equal(f.store.byId[two.id], undefined);
});

test('a replaced native canvas during backoff never receives the old stroke', () => {
  const f = fixture(), s = f.stroke();
  f.reply(f.calls[0], {ok:false, error:'retry'});
  const replacement = { ...f.scroll, native:{marks:['new map']} };
  f.map.scroll = replacement;
  f.ui.nativeRetryTimer.fn();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(replacement.native.marks, ['new map']);
  assert.equal(f.backup()[s.id].state, 'local');
  assert.equal(f.store.strokes.filter(entry => entry.id === s.id).length, 1);
});

test('old unsent and uncertain records survive restart without blind submission or resurrecting a deleted local copy', () => {
  const f = fixture(), old = {...legacy, id:'recovered'}, uncertain = {...legacy, id:'unconfirmed'};
  const key = f.w.inkNativeBackupKey(f.ui.topicId);
  f.defaults.set(key, JSON.stringify({
    [old.id]: {stroke:old, state:'pending'},
    [uncertain.id]: {stroke:uncertain, state:'inserting'}
  }));
  f.w.inkRestoreNativeBackups(f.store);
  f.w.inkReportNativeRecovery(f.ui);
  f.w.inkReportNativeRecovery(f.ui);
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0], /1 local-only.*1 native save.*unconfirmed/);
  assert.equal(f.backup()[old.id].state, 'local');
  assert.equal(f.backup()[uncertain.id].state, 'inserting');
  assert.equal(f.store.byId[uncertain.id], undefined);
  f.w.inkApply({remove:[f.store.byId[old.id]]});
  f.w.inkCommit('erase');
  f.w.inkRestoreNativeBackups(f.store);
  assert.equal(f.store.byId[old.id], undefined);
  assert.deepEqual(f.calls, []);
});

test('an unconfirmed setter result is never retried, even if it appears to have left the original drawing intact', () => {
  const f = fixture(), s = f.stroke();
  f.scroll.performSelectorWithObject = () => {};
  f.reply(f.calls[0]);
  assert.equal(f.backup()[s.id].state, 'inserting');
  assert.equal(f.ui.recoveryHealth, 'uncertain');
  assert.equal(f.ui.nativeRetryTimer, undefined);
  assert.equal(f.store.byId[s.id], undefined);
  f.w.inkRestoreNativeBackups(f.store);
  assert.equal(f.calls.length, 1);
});

test('the host setter waits for an atomic inserting record; a failed journal write preserves the previous file', () => {
  const f = fixture(), s = f.stroke(), path = f.w.inkNativeBackupFile(f.ui.topicId);
  const pending = f.files.get(path), encode = f.w.NSData.dataWithStringEncoding;
  f.w.NSData.dataWithStringEncoding = text => {
    const value = encode(text);
    value.writeToFileAtomically = () => false;
    return value;
  };
  f.reply();
  assert.equal(f.writes.length, 0);
  assert.equal(f.files.get(path), pending);
  assert.equal(f.backup()[s.id].state, 'pending');
  f.w.NSData.dataWithStringEncoding = encode;
  f.ui.nativeRetryTimer.fn();
  f.reply();
  assert.equal(f.writes.length, 1);
  f.defaults.set(f.w.inkNativeBackupKey(f.ui.topicId), JSON.stringify({old:{state:'pending', stroke:legacy}}));
  assert.deepEqual(f.backup(), {});
});

test('forced destruction or restart recovers pending strokes and ignores late merge callbacks', () => {
  const f = fixture(),
    one = f.stroke(),
    two = f.stroke(),
    request = f.calls[0];
  let waiting;
  const takeChunk = f.ui.web.evaluateJavaScript;
  f.ui.web.evaluateJavaScript = (script, cb) => { waiting = () => takeChunk(script, cb); };
  f.reply(request);
  f.w.inkRestoreNativeBackups(f.store);
  assert.equal(f.store.strokes.length, 1);
  f.w.inkDrainNativeStrokes(f.ui);
  waiting();
  f.reply(request);
  assert.deepEqual(
    f.store.strokes.map(s => s.id),
    ['legacy', one.id, two.id]
  );
  assert.equal(f.writes.length, 0);
  const three = f.stroke();
  f.w.INK_PANES.map = null;
  f.w.inkRestoreNativeBackups(f.store);
  f.w.inkRestoreNativeBackups(f.store);
  assert.equal(f.store.strokes.filter(s => s.id === three.id).length, 1);
  assert.deepEqual(Object.values(f.backup()).map(entry => entry.state), ['local','local','local']);
});

test('unmount during the native setter cannot persist an additional visible fallback', () => {
  const f = fixture(),
    s = f.stroke(),
    setter = f.scroll.performSelectorWithObject.bind(f.scroll);
  f.scroll.performSelectorWithObject = (key, next) => {
    setter(key, next);
    f.w.inkDrainNativeStrokes(f.ui);
  };
  f.reply();
  assert.equal(f.writes.length, 1);
  assert.equal(f.store.byId[s.id], undefined);
});

test('a failed local write preserves the pending journal and retries without duplicating v1 strokes', () => {
  const f = fixture(),
    s = f.stroke(),
    save = f.w.inkSaveFile;
  f.w.inkSaveFile = () => {
    throw new Error('temporarily unavailable');
  };
  f.w.INK_CLOSING = {source:f.ui};
  assert.throws(() => f.reply(f.calls[0], { ok: false, error: 'refused' }), /temporarily unavailable/);
  assert.equal(f.backup()[s.id].state, 'pending');
  f.w.inkSaveFile = save;
  f.w.inkRestoreNativeBackups(f.store);
  assert.equal(f.backup()[s.id].state, 'local');
  assert.deepEqual(
    f.store.strokes.map(s => s.id),
    ['legacy', s.id]
  );
});

test('custom layers and recognized shapes preserve existing v1 storage; a final dot still merges on Done', () => {
  const f = fixture();
  f.store.meta.layers.push({ id: 'layer2', name: 'Second' });
  f.defaults.set(f.w.INK_ACTIVE_LAYER_KEY, JSON.stringify({ scratch: 'layer2' }));
  const one = f.stroke();
  f.defaults.delete(f.w.INK_ACTIVE_LAYER_KEY);
  const two = f.stroke({ shape: true });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(
    f.store.strokes.map(s => s.id),
    ['legacy', one.id, two.id]
  );
  assert.equal(f.store.byId[one.id].l, 'layer2');
  f.w.INK_CLOSING = { source: 'doc' };
  f.stroke({ pts: [105, 111, 0.5], tilt: [9, 0] });
  f.reply();
  assert.equal(f.writes.length, 1);
});

test('a delayed WK chunk and stale replies cannot write after a transfer is cancelled', () => {
  const f = fixture();
  let callback;
  f.ui.web.evaluateJavaScript = (_script, cb) => { callback = cb; };
  const s = f.stroke(), request = f.calls[0];
  f.reply(request);
  assert.equal(typeof callback, 'function');
  f.emit({id: 'stale', op:'error', error:'late'});
  assert.equal(f.ui.nativeInFlight.stream.id, request.id);
  f.w.inkDrainNativeStrokes(f.ui);
  callback('AAAA', null);
  assert.equal(f.frames.at(-1).op, 'cancel');
  assert.equal(f.writes.length, 0);
  assert.equal(f.store.strokes.filter(entry => entry.id === s.id).length, 1);
});

test('a cache miss reuploads the live base and chunk sizes stay bounded beyond the old map limit', () => {
  const f = fixture();
  const largeMark = 'X'.repeat(7 * 1024 * 1024);
  f.scroll.native.marks.push(largeMark);
  f.stroke(); f.reply();
  const uploads = f.frames.filter(cmd => cmd.op === 'base');
  assert.ok(uploads.length > 1 && uploads[0].size > 6 * 1024 * 1024);
  assert.ok(uploads.every(cmd => cmd.data.length <= 4 * Math.ceil(f.w.INK_MAP_CHUNK_BYTES / 3)));
  assert.equal(f.scroll.native.marks[1], largeMark);
  f.stroke();
  assert.ok(f.calls.at(-1).baseRevision);
  f.reply(f.calls.at(-1), {cacheMiss:true});
  assert.equal(f.scroll.native.marks.length, 4);
  assert.equal(f.archiveReads.length, 2);
  assert.deepEqual(f.backup(), {});
});

test('out-of-order chunks, disconnects and a timeout close idle transfers without a partial write', () => {
  for (const cause of ['order', 'timeout', 'disconnect']) {
    const f = fixture();
    let timer;
    f.w.NSTimer = {scheduledTimerWithTimeInterval: (_delay, _repeat, fn) => {
      timer = fn; return {invalidate() {}};
    }};
    const s = f.stroke(), id = f.calls[0].id;
    if (cause === 'order') f.emit({id, op:'needBase', index:2});
    if (cause === 'timeout') timer();
    if (cause === 'disconnect') f.emit({id, op:'error', error:'bridge disconnected'});
    assert.equal(f.frames.at(-1).op, 'cancel', cause);
    assert.equal(f.writes.length, 0, cause);
    assert.equal(f.backup()[s.id].state, 'pending', cause);
    assert.equal(f.store.byId[s.id], undefined, cause);
    assert.equal(f.ui.nativeStrokes[s.id].retryPending, true, cause);
  }
});

function openingCanvas(f) {
  let now = 1000, tick, requests = 0;
  f.w.Date = { now: () => now };
  f.map.scroll = { toString: () => '[object UIScrollView]' };
  f.w.inkApp = () => ({appVersion: '5', documentPath: '/virtual'});
  f.views.sc = {setImmersiveMode(mode) { assert.equal(mode, 'write'); requests++; return true; }};
  f.w.NSTimer = {scheduledTimerWithTimeInterval(delay, repeats, fn) {
    if (delay === 120) return {invalidate() {}};
    assert.ok(delay === 0.05 || delay === 0.5 || delay === 8);
    assert.equal(repeats, false);
    assert.equal(tick, undefined, 'only one poll per page');
    tick = fn;
    return {invalidate() { tick = undefined; }};
  }};
  return {
    requests: () => requests,
    advance(ms) { now += ms; const pending = tick; tick = undefined; assert.ok(pending); pending(); }
  };
}

test('first pen-ups are journaled and retained in map coordinates while the writing canvas opens', () => {
  const f = fixture(2), transition = openingCanvas(f);
  const first = f.stroke(), second = f.stroke({color: '#123456'});
  assert.equal(transition.requests(), 1);
  assert.deepEqual(f.calls, []);
  assert.deepEqual([...f.visible], [first.id, second.id]);
  assert.deepEqual(Object.keys(f.backup()), [first.id, second.id]);
  transition.advance(3200); // A large study can spend several seconds constructing its native canvas.
  assert.deepEqual(f.calls, []);
  assert.equal(f.store.strokes.length, 1);
  assert.ok(f.notices.some(n => n.includes('queued')));
  // The new pane is now scrolled elsewhere, but the strokes' map geometry was
  // already captured. The native transform comes from the new real surface.
  f.scroll.contentOffset = {x: 543, y: 860};
  f.map.scroll = f.scroll;
  transition.advance(50);
  assert.equal(transition.requests(), 1);
  const a = f.calls[0];
  assert.deepEqual(a.origin, {x:(105+42)/2, y:(111+67)/2});
  assert.deepEqual([a.strokes[0].pts[2], a.strokes[0].pts[7]], [0.15, 0.85]);
  assert.deepEqual(a.strokes[0].tilt, [0,4,37,14]);
  assert.deepEqual(a.strokes[0].color, '#225566');
  f.reply(a);
  assert.equal(f.calls[1].strokes[0].color, '#123456');
  f.reply(f.calls[1]);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.backup(), {});
});

test('an unavailable or replaced startup canvas saves the pending stroke once and reports the fallback', () => {
  for (const cause of ['host','topic','closed']) {
    const f = fixture(), transition = openingCanvas(f), s = f.stroke();
    if (cause === 'host') f.views.map = {...f.map, host:{}, scroll:f.scroll};
    if (cause === 'topic') f.views.topicId = 'different';
    if (cause === 'closed') f.w.inkDrainNativeStrokes(f.ui);
    else transition.advance(50);
    assert.deepEqual(f.calls, [],cause);
    assert.deepEqual(f.writes, [],cause);
    assert.equal(transition.requests(),1,cause);
    assert.equal(f.store.strokes.filter(entry => entry.id === s.id).length,1,cause);
    assert.equal(f.notices.length,1,cause);
    assert.equal(f.backup()[s.id].state, 'local',cause);
  }
});

test('first-pen-up activation follows only the original focused mind map', () => {
  for (const change of ['same focus', 'other focus', 'other visible focus', 'unidentified replacement']) {
    const f = fixture(), transition = openingCanvas(f);
    const nc = f.views.sc.notebookController = {};
    if (change !== 'unidentified replacement') {
      nc.focusNote = {noteId: 'card'};
      nc.visibleFocusNote = {noteId: 'visible'};
    }
    const stroke = f.stroke();
    assert.equal(f.calls.length, 0);
    if (change === 'other focus') nc.focusNote = {noteId: 'other'};
    if (change === 'other visible focus') nc.visibleFocusNote = {noteId: 'other'};
    f.map.canvas = {...f.map.canvas}; // Both focused maps share an outer host.
    f.map.scroll = f.scroll;
    transition.advance(100);
    if (change === 'same focus') {
      assert.equal(f.calls.length, 1);
      f.reply();
      assert.equal(f.writes.length, 1);
    } else {
      assert.equal(f.calls.length, 0, change);
      assert.equal(f.writes.length, 0, change);
      assert.equal(f.backup()[stroke.id].state, 'local', change);
    }
  }
});

test('a resolved native result cannot overwrite a newly focused map on the same handwriting view', () => {
  const f = fixture();
  const nc = {focusNote: {noteId:'first'}};
  f.views.sc = {notebookController:nc};
  const stroke = f.stroke();
  nc.focusNote = {noteId:'second'};
  f.scroll.native = {marks:['other focused map']};
  f.reply();
  assert.deepEqual(f.scroll.native.marks, ['other focused map']);
  assert.equal(f.writes.length, 0);
  assert.equal(f.backup()[stroke.id].state, 'local');
});

// Unlike a bridge transfer, a queued pen-up can still be waiting for the
// writing scenario to create its canvas. Drive both independent timers.
function waitingForCanvas(kind) {
  const f = fixture(), pdf = kind === 'doc' && addPDF(f);
  const ui = pdf ? pdf.ui : f.ui;
  let time = 1000, requests = 0;
  f.w.Date = {now:() => time};
  f.w.inkApp = () => ({appVersion:'5.0.4', documentPath:'/virtual'});
  f.views.sc = {
    readerController:{currentDocumentController:pdf && pdf.doc.dc},
    notebookController:{notebookId:ui.topicId},
    setImmersiveMode(mode) { assert.equal(mode,'write'); requests++; return true; }
  };
  if (pdf) delete pdf.doc.handwriting;
  else f.map.scroll = {toString:() => '[object UIScrollView]'};
  return {
    ...f, page:ui, draw:pdf ? pdf.draw : f.stroke, requests:() => requests,
    ready() { if (pdf) pdf.doc.handwriting = pdf.handwriting; else f.map.scroll = f.scroll; },
    poll(ms) { time += ms; ui.nativeCanvasTimer.fn(); }
  };
}

test('one 15 s readiness budget includes repeated write requests and all later pen-ups', () => {
  for (const kind of ['doc','map']) {
    const f = waitingForCanvas(kind), first = f.draw();
    f.poll(5200);
    f.poll(5200);
    assert.ok(f.requests() >= 2);
    const last = f.draw();
    f.poll(4599);
    assert.equal(f.backup()[first.id].state, 'pending');
    f.poll(1);
    assert.equal(f.page.nativeOrder.length, 0);
    assert.equal(f.page.nativeCanvasTimer, null);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(Object.values(f.backup()).map(r => r.state), ['local','local']);
    assert.deepEqual(f.store.strokes.slice(1).map(s => s.id), [first.id,last.id]);
    // An independent later stroke gets a fresh chance to reach the canvas.
    const next = f.draw();
    f.ready();
    f.poll(50);
    f.reply(f.calls[0], {}, f.page);
    assert.equal(f.writes.length, 1);
    assert.equal(f.backup()[next.id], undefined);
  }
});

test('Done keeps the first waiting canvas alive and never cuts off a confirmation in flight', () => {
  for (const kind of ['doc','map']) {
    const f = waitingForCanvas(kind);
    f.draw(); f.draw();
    f.w.inkRequestClose(f.ui, false, true);
    const timer = f.w.INK_CLOSING.nativeTimer;
    assert.equal(timer.delay, 2);
    assert.equal(f.calls.length, 0);
    f.ready();
    f.poll(500);
    assert.equal(f.calls.length, 1);
    timer.fn(); // A slow but healthy native transfer can finish after the grace.
    assert.equal(f.w.INK_PANES[kind], f.page);
    f.reply(f.calls[0], {}, f.page);
    f.reply(f.calls[1], {}, f.page);
    assert.equal(f.w.INK_CLOSING, null);
    assert.equal(f.w.INK_UI, null);
    assert.equal(f.writes.length, 2);
    assert.deepEqual(f.backup(), {});
  }
});

test('Done grants one bounded wait and forced teardown cancels all later canvas and close callbacks', () => {
  for (const forced of [false,true]) {
    const f = waitingForCanvas('doc'), one = f.draw(), two = f.draw();
    const poll = f.page.nativeCanvasTimer;
    f.w.inkRequestClose(f.ui, false, true);
    const grace = f.w.INK_CLOSING.nativeTimer;
    f.w.inkRequestClose(f.ui, false);
    assert.equal(grace, f.w.INK_CLOSING.nativeTimer);
    if (forced) f.w.inkCloseOverlay();
    else grace.fn();
    assert.equal(f.w.INK_UI, null);
    assert.equal(poll.cancelled, true);
    f.ready();
    poll.fn(); grace.fn();
    assert.deepEqual(f.calls, []);
    assert.deepEqual(Object.values(f.backup()).map(r => r.state), ['local','local']);
    assert.deepEqual(f.store.strokes.slice(1).map(s => s.id), [one.id,two.id]);
  }
});

test('Done resumes a transport retry immediately but still rejects a replaced canvas', () => {
  for (const replaced of [true,false]) {
    const f = fixture(), s = f.stroke();
    f.reply(f.calls[0], {ok:false, error:'transient'});
    const retry = f.ui.nativeRetryTimer;
    if (replaced) f.map.scroll = {...f.scroll};
    f.w.inkRequestClose(f.ui, false, true);
    assert.equal(retry.cancelled, true);
    retry.fn();
    if (replaced) {
      assert.equal(f.calls.length, 1);
      assert.equal(f.backup()[s.id].state, 'local');
    } else {
      assert.equal(f.calls.length, 2);
      const grace = f.w.INK_CLOSING.nativeTimer;
      f.reply(f.calls[1]);
      assert.equal(grace.cancelled, true);
      assert.deepEqual(f.backup(), {});
    }
    assert.equal(f.writes.length, replaced ? 0 : 1);
    assert.equal(f.w.INK_UI, null);
  }
});

test('Done allows a first handshake to finish and limits the wait when the bridge stays offline', () => {
  for (const connects of [false,true]) {
    const f = fixture();
    Object.assign(f.ui, {nativeBridgeBuild:true, nativeStrokeCapability:false});
    const s = f.stroke(), timeout = f.ui.nativeRetryTimer;
    f.w.inkRequestClose(f.ui, false, true);
    const grace = f.w.INK_CLOSING.nativeTimer;
    if (connects) {
      f.ui.nativeStrokeCapability = true;
      f.w.inkResumeNativeMerge(f.ui, f.ui.nativeStrokes[s.id]);
      f.reply();
      assert.deepEqual(f.backup(), {});
    } else {
      grace.fn();
      assert.equal(f.backup()[s.id].state, 'local');
    }
    timeout.fn();
    assert.equal(timeout.cancelled, true);
    assert.equal(f.calls.length, connects ? 1 : 0);
    assert.equal(f.w.INK_UI, null);
  }
});

test('the host finishes a pending Close only after the final queued native stroke saves', () => {
  const f = fixture();
  f.stroke(); f.stroke();
  f.w.INK_CLOSING = {nativePending:true, source:f.ui};
  let closed = false;
  f.w.inkRequestClose = source => {
    assert.equal(source, f.ui);
    assert.equal(f.writes.length, 2);
    assert.equal(f.ui.nativeOrder.length, 0);
    closed = true;
  };
  f.reply(f.calls[0]);
  assert.equal(closed, false);
  f.reply(f.calls[1]);
  assert.equal(closed, true);
});

function rearEraseJob(f) {
  f.ui.nativeEraseCapability = true;
  return {stroke: {id: f.w.inkNewId()}, canvas: f.scroll, mapCanvas: f.map.canvas,
    mapTarget: f.w.inkCaptureMapTarget(f.views), contactDrawing: f.w.NSSet.setWithObject(f.scroll.performSelector('drawing')),
    eraser: {pts: [100, 110, 120, 130], radius: 4, mode: 'whole', markerOnly: false}};
}

test('rear eraser can follow our pending pen-up without creating an eraser stroke in the notebook', () => {
  const f = fixture(), pen = f.stroke(), erase = rearEraseJob(f);
  assert.equal(f.w.inkQueueNativeErase(f.ui, erase), true);
  assert.equal(f.calls.length, 1);
  f.reply(f.calls[0]);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[1].eraser, erase.eraser);
  f.reply(f.calls[1]);
  assert.deepEqual(f.scroll.native.marks, ['old native ink']);
  assert.equal(f.store.byId[pen.id], undefined);
  assert.equal(f.store.byId[erase.stroke.id], undefined);
  assert.deepEqual(f.backup(), {});
});

test('an erase cannot delete new native ink introduced before setter confirmation', () => {
  const f = fixture(), erase = rearEraseJob(f);
  assert.equal(f.w.inkQueueNativeErase(f.ui, erase), true);
  f.scroll.native = {marks: ['old native ink', 'native edit from another device']};
  f.reply(f.calls[0]);
  assert.equal(f.writes.length, 0);
  assert.equal(f.calls.length, 1);
  assert.equal(f.store.byId[erase.stroke.id], undefined);
  assert.deepEqual(f.backup(), {});
});

test('missing and interrupted native erases release the queue without generating local recovery data', () => {
  const f = fixture(), miss = rearEraseJob(f);
  assert.equal(f.w.inkQueueNativeErase(f.ui, miss), true);
  f.w.inkReceiveMapTransfer(f.ui, {id:f.calls[0].id, op:'unchanged'});
  assert.equal(f.ui.nativeInFlight, null);
  assert.equal(f.writes.length, 0);
  const failed = rearEraseJob(f);
  f.w.inkQueueNativeErase(f.ui, failed);
  f.reply(f.calls[1], {ok:false,error:'Disconnected'});
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.backup(), {});
  assert.equal(f.store.byId[failed.stroke.id], undefined);
});

function useCanonicalDrawingBytes(f) {
  f.w.NSMutableData.dataWithCapacity = () => {
    const data = f.bytes('');
    data.length = () => data.data.length;
    data.appendData = part => { data.data = Buffer.concat([data.data, part.data]); };
    data.subdataWithRange = ({location, length}) => f.bytes(data.data.subarray(location, location + length));
    return data;
  };
  f.w.inkDecodeLiteralChunk = chunk => f.bytes(Buffer.from(chunk, 'base64'));
  f.w.inkCanonicalDrawingFromBytes = data => JSON.parse(data.data);
}

function pdfRecoveryFixture({count = 1, state = 'local', mismatchedSeed = false, unpinned = false} = {}) {
  const f = fixture(), {w, views, store} = f;
  const {ui, doc, handwriting} = addPDF(f);
  useCanonicalDrawingBytes(f);
  w.inkApp = () => ({appVersion:'5.0.4', documentPath:'/virtual'});
  Object.assign(ui, {checkRecovery:true, ready:true, nativeBridgeBuild:true, nativeCompareCapability:true, nativePatchCapability:1e7});
  doc.paged = doc.pagedHandwriting = true;
  w.INK_UI = ui;
  views.active = doc;
  const key = 'page:' + doc.md5 + ':0';
  const target = JSON.stringify([ui.topicId,doc.md5,0,'review',ui.topicId,doc.md5,0]);
  const slot = {requested:target, loaded:target};
  const entry = {slot, index:0, hw:handwriting, image:doc.canvas, zoomView:handwriting};
  w.inkDocPlaces = () => ({[key]:{...w.inkDocPlacement(doc.canvas.bounds), entry, clip:doc.canvas.bounds}});
  w.inkPagedWritingTarget = (_, row) => row.entry.slot.requested;
  w.inkPagedLoadedTarget = (_, row) => row.entry.slot.loaded;
  const strokes = [];
  for (let i = 0; i < count; i++) {
    const stroke = {id:'offline' + i, a:key, tool:'pen', b:'fountain', color:'#225566', w:5, k:1,
      seed:43 + i, ps:1, linearPressure:true, tiltStrength:0.7, tilt:[0,4,37,14],
      pts:[105+i,111,0.15,122+i,125,0.85]};
    const [x,y] = stroke.pts;
    const encoded = w.inkEncodeNativeStroke({...stroke, size:stroke.w, rawTilt:[0.12,4,37.01,14]}, x, y);
    if (mismatchedSeed) encoded.seed++;
    w.inkWriteNativeBackup(ui.topicId, stroke, state, {x, y, strokes:[encoded]}, unpinned ? undefined : target);
    strokes.push(stroke);
  }
  w.inkApply({add:strokes});
  w.inkCommit();
  const recover = () => w.inkRecoverPDFPage(ui, views);
  const emit = message => w.inkReceiveMapTransfer(ui, message);
  const compared = (id, match) => emit({id, op:'compared', canonical:true, match, revision:'rev', size:10});
  const commit = request => {
    const body = Buffer.from(JSON.stringify({marks:['existing PDF ink', request.strokes[0]]}));
    emit({id:request.id, op:'result', canonical:true, revision:'merged', size:body.length});
    f.chunks.set('merged-data', body.toString('base64'));
    emit({id:request.id, op:'chunk', ref:'merged-data', index:0});
  };
  return {...f, ui, doc, handwriting, target, slot, strokes, recover, emit, compared, commit};
}

test('PDF recovery compares before appending, preserves raw samples and cleans up only after native readback', () => {
  const f = pdfRecoveryFixture(), {id} = f.strokes[0];
  const saved = f.backup()[id];
  assert.equal(saved.writingTarget, f.target);
  f.recover();
  f.recover();
  assert.equal(f.frames.length, 1);
  const compare = f.frames[0];
  assert.equal(compare.op, 'compare');
  assert.equal(compare.patch, true);
  assert.deepEqual(compare.origin, {x:105, y:111});
  assert.deepEqual(compare.strokes, saved.mapDrawing.strokes);
  assert.deepEqual(f.calls, []);
  f.compared(compare.id, 'absent');
  const [append] = f.calls;
  assert.equal(append.op, 'start');
  assert.notEqual(append.id, compare.id);
  assert.equal(append.baseRevision, 'rev');
  assert.deepEqual(append.strokes, compare.strokes);
  assert.deepEqual(append.origin, compare.origin);
  assert.ok(f.store.byId[id]);
  assert.ok(f.backup()[id]);
  assert.equal(f.writes.length, 0);
  f.compared(compare.id, 'absent'); // A stale reply cannot schedule a second append.
  f.commit(append);
  f.recover();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.writes, [{marks:['existing PDF ink',compare.strokes[0]]}]);
  assert.deepEqual(f.backup(), {});
  assert.equal(f.store.byId[id], undefined);
  assert.equal(f.visible.has(id), false);
  assert.deepEqual(plain(f.w.inkLoadFile(f.ui.topicId)), [legacy]);
});

test('PDF recovery compares again when a concurrent iPad edit invalidates the proposed append', () => {
  const f = pdfRecoveryFixture(), {id} = f.strokes[0];
  f.recover();
  const first = f.frames[0];
  f.compared(first.id, 'absent');
  f.handwriting.native.marks.push('iPad edit');
  f.commit(f.calls[0]);
  const again = f.frames.at(-1);
  assert.equal(again.op, 'compare');
  assert.notEqual(again.id, first.id);
  assert.equal(again.baseRevision, undefined);
  assert.equal(f.backup()[id].state, 'local');
  f.compared(again.id, 'ambiguous');
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.handwriting.native.marks, ['existing PDF ink','iPad edit']);
  assert.ok(f.store.byId[id]);
});

test('PDF recovery keeps a non-replayable receipt when fallback cleanup fails after native confirmation', () => {
  const f = pdfRecoveryFixture(), {id} = f.strokes[0];
  f.recover();
  const compare = f.frames[0];
  f.compared(compare.id, 'absent');
  f.w.inkSaveFile = () => { throw new Error('file unavailable'); };
  f.commit(f.calls[0]);
  assert.equal(f.writes.length, 1);
  assert.equal(f.backup()[id].state, 'inserting');
  assert.equal(f.w.inkLoadFile(f.ui.topicId).at(-1).id, id);
  assert.equal(f.ui.nativeOrder.length, 0);
  assert.equal(f.ui.nativeInFlight, null);
});

test('PDF recovery never retries a setter with uncertain readback or a deleted local original', () => {
  for (const reason of ['setter threw', 'deleted']) {
    const f = pdfRecoveryFixture(), {id} = f.strokes[0];
    f.recover();
    f.compared(f.frames[0].id, 'absent');
    const append = f.calls[0];
    if (reason === 'deleted') {
      f.w.inkApply({remove:f.strokes});
      f.w.inkCommit();
    } else {
      f.handwriting.performSelectorWithObject = () => { throw new Error('uncertain'); };
    }
    f.commit(append);
    f.w.inkDrainNativeStrokes(f.ui);
    f.recover();
    assert.equal(f.calls.length, 1, reason);
    assert.equal(f.frames.filter(m => m.op === 'compare').length, 1, reason);
    assert.deepEqual(f.writes, [], reason);
    if (reason === 'deleted') {
      assert.equal(f.store.byId[id], undefined);
      assert.deepEqual(plain(f.w.inkLoadFile(f.ui.topicId)), [legacy]);
    } else {
      assert.ok(f.store.byId[id]);
      assert.equal(f.backup()[id].state, 'inserting');
    }
  }
});

test('PDF recovery retires one already present copy without rewriting native ink or dropping the next record', () => {
  const f = pdfRecoveryFixture({count:2});
  f.recover();
  f.recover();
  assert.equal(f.frames.length, 1);
  const compare = f.frames[0];
  assert.equal(compare.op, 'compare');
  assert.equal(compare.strokes[0].seed, f.strokes[0].seed);
  f.compared(compare.id, 'present');
  const remaining = f.strokes[1];
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(Object.keys(f.backup()), [remaining.id]);
  assert.deepEqual(plain(f.w.inkLoadFile(f.ui.topicId)), [legacy, remaining]);
});

test('PDF recovery checks the whole persisted notebook page before replacing its fallback group', () => {
  for (const changed of [false,true]) {
    const f = pdfRecoveryFixture({count:2}), {w, store} = f;
    const note = {
      notebookId:store.topicId, hidden:true, comments:[{type:'TextNote', text:w.INK_HEADER_TEXT}],
      appendTextComment(text) { this.comments.push({type:'TextNote', text}); },
      removeCommentByIndex(i) { this.comments.splice(i,1); }
    };
    w.inkDb = () => ({getNoteById:() => note, setNotebookSyncDirty() {}});
    w.UndoManager = {sharedInstance:() => ({undoGrouping(_label, _topic, fn) { fn(); }})};
    store.file = false;
    store.noteId = 'storage';
    store.dirty[f.strokes[0].a] = true;
    w.inkCommit();
    f.recover();
    const compare = f.frames[0];
    assert.equal(compare.op, 'compare');
    if (changed) {
      // An unrelated stroke changed on another device during comparison.
      const row = note.comments[1];
      row.text = row.text.replace('"seed":44','"seed":45');
      assert.equal(w.inkNoteSig(note), store.sig);
    }
    f.compared(compare.id, 'present');
    assert.deepEqual(plain(w.inkParseGroups(note)).map(s => s.seed), changed ? [43,45] : [44]);
    assert.equal(Object.keys(f.backup()).length, changed ? 2 : 1);
    assert.deepEqual(f.writes, []);
  }
});

test('PDF recovery preserves the fallback on ambiguity, a changed native revision or a layer switch mid-comparison', () => {
  for (const reason of ['ambiguous','absent changed','present changed','layer changed']) {
    const f = pdfRecoveryFixture(), {id} = f.strokes[0];
    f.recover();
    const compare = f.frames[0];
    assert.equal(compare.op, 'compare');
    if (reason === 'layer changed') f.slot.loaded = f.slot.requested = 'different';
    else if (reason !== 'ambiguous') f.handwriting.native.marks.push('iPad edit');
    f.compared(compare.id, reason === 'ambiguous' ? 'ambiguous' : reason === 'present changed' ? 'present' : 'absent');
    assert.deepEqual(f.calls, [], reason);
    assert.deepEqual(f.writes, [], reason);
    assert.ok(f.store.byId[id], reason);
    assert.ok(f.backup()[id], reason);
  }
});

test('PDF recovery skips missing, changed or uncertain ink and unverified destinations', () => {
  for (const reason of ['missing','edited','disk changed','inserting','seed','wrong layer','not loaded',
    'not paged','different store','old bridge','no layer pin','selection','hidden','other page']) {
    const f = pdfRecoveryFixture({state:reason === 'inserting' ? 'inserting' : 'local',
      mismatchedSeed:reason === 'seed', unpinned:reason === 'no layer pin'});
    const {id} = f.strokes[0];
    if (reason === 'missing') {
      f.w.inkApply({remove:f.strokes});
      f.w.inkCommit();
    }
    if (reason === 'edited') f.store.byId[id].pts[0]++;
    if (reason === 'disk changed') {
      const path = f.w.inkFile(f.ui.topicId);
      f.files.set(path, f.files.get(path).replace('#225566','#445577'));
    }
    if (reason === 'wrong layer') f.slot.requested = f.slot.loaded = 'other';
    if (reason === 'not loaded') f.slot.loaded = null;
    if (reason === 'not paged') f.doc.paged = false;
    if (reason === 'different store') f.w.INK_STORE = {...f.store,topicId:'other'};
    if (reason === 'old bridge') f.ui.nativeCompareCapability = false;
    if (reason === 'selection') f.w.INK_SEL = {ids:[id]};
    if (reason === 'hidden') f.store.meta.layers[0].hidden = true;
    if (reason === 'other page') f.w.inkDocPlaces = () => ({});
    const before = f.backup();
    f.recover();
    assert.deepEqual(f.frames, [], reason);
    assert.deepEqual(f.backup(), before, reason);
    assert.deepEqual(f.writes, [], reason);
    if (reason === 'missing') assert.equal(f.store.byId[id], undefined);
  }
});

test('opaque MarginNote drawings bootstrap once, apply an edit-sized patch and undo without resending the layer', () => {
  const f = fixture();
  f.ui.nativePatchCapability = 1024 * 1024;
  f.ui.nativeDeltaCapability = true;
  useCanonicalDrawingBytes(f);
  const arriving = (payload, literals) => {
    const request = f.calls.at(-1), id = request.id;
    f.emit({id, op:'result', canonical:true, revision:'r'+id, size:literals.length, ...payload});
    if (!literals.length) return;
    f.chunks.set('test-chunk', literals.toString('base64'));
    f.emit({id, op:'chunk', ref:'test-chunk', index:0});
  };
  f.scroll.native = {marks:['iPad']};
  f.stroke();
  assert.equal(f.calls[0].patch, true);
  assert.equal(f.calls[0].delta, undefined);
  f.emit({id:f.calls[0].id, op:'needBase', index:0, rawDrawingLimit:4096});
  const base = Buffer.from('{"marks":["iPad","first"]}');
  arriving({}, base);
  assert.deepEqual(f.scroll.native.marks, ['iPad','first']);
  f.stroke();
  const literals = Buffer.from(',"second"'), prefix = base.length - 2;
  assert.equal(f.calls[1].baseRevision, 'r' + f.calls[0].id);
  arriving({patch:true,baseRevision:f.calls[1].baseRevision,fullSize:base.length+literals.length,prefix,suffix:2},literals);
  assert.deepEqual(f.scroll.native.marks, ['iPad','first','second']);
  assert.equal(f.archiveReads.length, 1);
  assert.equal(f.w.inkPerformNativeHistory(f.ui,false), true);
  assert.deepEqual(f.scroll.native.marks, ['iPad','first']);
  assert.equal(f.w.inkPerformNativeHistory(f.ui,true), true);
  assert.deepEqual(f.scroll.native.marks, ['iPad','first','second']);
  // A native edit arriving while a pen is down invalidates earlier revisions.
  f.stroke();
  f.scroll.native = {marks:['edited elsewhere']};
  arriving({}, base);
  assert.deepEqual(f.scroll.native.marks, ['edited elsewhere']);
  assert.equal(f.calls.at(-1).baseRevision, undefined);
});

test('cold eraser misses can reuse the helper index before a canonical drawing has reached the host', () => {
  const {f,ui,collect,end} = eraserFixture();
  ui.nativePatchCapability = 1024 * 1024;
  collect();
  const first = f.calls[0].id;
  f.emit({id:first,op:'needBase',index:0,rawDrawingLimit:ui.nativePatchCapability});
  f.emit({id:first,op:'unchanged',canonical:true,size:8192,revision:'cold_index'});
  collect({first:false,pts:[115,210]});
  assert.equal(f.calls[1].baseRevision,'cold_index');
  assert.equal(f.calls[1].hasCanonicalBase,false);
  f.emit({id:f.calls[1].id,op:'unchanged',canonical:true,size:8192,revision:'cold_index'});
  end();
  assert.equal(f.archiveReads.length,1);
  assert.equal(f.writes.length,0);
});

test('typed eraser sends intersecting candidates in descending batches without re-indexing a sweep', () => {
  const {f,ui,collect,end} = eraserFixture();
  ui.nativeDeltaCapability = true;
  const actual = f.w.inkGetNativeDrawing;
  f.w.inkGetNativeDrawing = canvas => Object.assign(actual(canvas), {drawingByAppendingDrawing() {}});
  let queries = 0;
  const pages = [];
  f.w.inkLocalEraseCandidates = () => {
    queries++;
    return {indices:Array.from({length:129},(_,i)=>i)};
  };
  f.w.inkLocalCandidateDrawing = (_,indices) => {
    pages.push([...indices]);
    return {marks:indices};
  };
  collect();
  for (let i=0;i<2;i++){
    const request=f.calls[i];
    assert.equal(request.delta,true);
    f.emit({id:request.id,op:'needBase',index:0,rawDrawingLimit:1e6});
    f.emit({id:request.id,op:'unchanged',delta:true});
  }
  end();
  assert.equal(queries,1);
  assert.deepEqual(pages.map(p=>[p[0],p.at(-1)]),[[1,128],[0,0]]);
  assert.deepEqual(f.archiveReads.map(d=>d.marks.length),[128,1]);
  assert.equal(f.writes.length,0);
});
