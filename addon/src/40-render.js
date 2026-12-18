// ---------------------------------------------------------------------------
// Native rendering: one CAShapeLayer per stroke, inside MarginNote's own
// scrolling views, so ink pans and zooms with the content and stays vector.
//
// Two surfaces:
//   map  notebookController.mindmapView      MindMapScrollView (a UIView!)
//          └ UIScrollView (contentOffset / zoomScale)
//              └ MindMapCanvas                ← ink root; mind map units
//        groups: one per anchor card (origin = card frame), "_" = absolute.
//   doc  readerController.currentDocumentController.view   MbUIBookView
//          └ MbUIBookScrollView (a UIScrollView: bounds.origin = offset)
//              └ UIView (content)              ← ink root; content units
//                  └ PDFPageScrollView × visible page segments (recycled!)
//        groups: one per page segment "page:<md5>:<index>", stored in units
//        of page-width/1000, placed at the segment's frame in the content.
//        In paged mode the book scroll view holds separate page slots. Each
//        page image shares zooming content with its own PencilKit attachment.
//
// Never read UIScrollView properties on mindmapView itself, never assign null
// to a CGColor property, never assign `bezier.CGPath` (pass the UIBezierPath),
// never use CAShapeLayer.layer() (use .new()): each aborts MarginNote.
// ---------------------------------------------------------------------------

var INK_ROOT_TAG = 5148011;
var INK_SURF = {};       // kind → { kind, root, markerRoot, penRoot, groups, layers, place }
var INK_DOC_CACHE = null;  // Geometry of the currently mounted document content.

function inkClassName(obj) {
  return String(obj).replace(/^\[object |\]$/g, '');
}

function inkVisible(v) {
  if (!v || !v.window) return false;
  for (var x = v; x; x = x.superview) {
    if (x.hidden || x.alpha === 0) return false;
  }
  return v.frame.width > 40 && v.frame.height > 40;
}

function inkNativeCanvasClass(cls) {
  return cls === 'MNHandwritingCanvasView' || cls === 'PKCanvasView';
}

function inkMapHandwriting(map) {
  if (!map) return null;
  return map.handwriting || (map.scroll && inkNativeCanvasClass(inkClassName(map.scroll)) ? map.scroll : null);
}

// The map host belongs to this notebook controller. During a mode transition
// its previous scroll view can coexist with the new handwriting surface.
// Stop at MindMapCanvas so discovery never walks through the notebook's cards.
function inkFindMap(sc) {
  var mv = sc.notebookController ? sc.notebookController.mindmapView : null;
  if (!mv || !inkVisible(mv)) return null;
  var nativeMaps = [], plainMaps = [];
  function visit(v, scroll, handwriting, depth) {
    if (v.hidden || v.alpha === 0 || !v.window || depth > 7) return;
    var cls = inkClassName(v);
    if (cls === 'MindMapCanvas') {
      if (!scroll) return;
      var ctx = { kind: 'map', host: mv, scroll: scroll, canvas: v, mv: mv };
      if (handwriting) { ctx.handwriting = handwriting; nativeMaps.push(ctx); }
      else plainMaps.push(ctx);
      return;
    }
    if (inkNativeCanvasClass(cls)) {
      if (scroll || v.frame.width <= 0 || v.frame.height <= 0) return;
      handwriting = scroll = v;
    } else if (v !== mv && /Card|Editor|NoteDetail|NoteContent/.test(cls)) {
      return;
    } else if (v !== mv && /ScrollView$/.test(cls)) {
      scroll = v;
    } else if (v !== mv && !/^(UIView|UIStackView)$|(?:Wrapper|Container|Content)View$/.test(cls)) return;
    var children = v.subviews || [];
    for (var i = children.length - 1; i >= 0; i--) visit(children[i], scroll, handwriting, depth + 1);
  }
  visit(mv, null, null, 0);
  if (nativeMaps.length) return nativeMaps.length === 1 ? nativeMaps[0] : null;
  if (plainMaps.length !== 1) return null;
  var map = plainMaps[0], siblings = mv.subviews || [];
  // In the observed sibling layout the map scroll view and MN's dedicated
  // handwriting view are direct children that cover the same viewport. A
  // small card editor or a canvas in another wrapper supplies no such link.
  if (siblings.indexOf(map.scroll) >= 0) {
    var frame = map.scroll.frame;
    var matches = siblings.filter(function (v) {
      if (inkClassName(v) !== 'MNHandwritingCanvasView' || !inkVisible(v)) return false;
      return ['x','y','width','height'].every(function (k) { return Math.abs(v.frame[k] - frame[k]) <= 1; });
    });
    if (matches.length === 1) map.handwriting = matches[0];
  }
  return map;
}

function inkFindChild(v, cls, depth) {
  var subs = v.subviews || [];
  for (var i = 0; i < subs.length; i++) {
    if (inkClassName(subs[i]) === cls) return subs[i];
  }
  if (depth > 1) {
    for (var j = 0; j < subs.length; j++) {
      if ((subs[j].subviews || []).length > 20) continue;
      var hit = inkFindChild(subs[j], cls, depth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

function inkDocChildViews(view, cls) {
  return (view.subviews || []).filter(function (v) {
    return inkClassName(v) === cls && !v.hidden && v.alpha !== 0 && v.window;
  });
}

// Horizontal readers mount one inner scroll view per page. In handwriting
// mode the inner view is a PencilKit canvas; its paper and drawing attachment
// share a zooming container. Never borrow a canvas from a neighboring slot.
function inkPagedDocEntries(doc) {
  return inkDocChildViews(doc.scroll, 'PDFPageScrollView').map(function (slot) {
    var entry = { slot: slot, index: inkDocSegmentIndex(slot), image: null, hw: null };
    var writers = inkDocChildViews(slot, 'MNHandwritingCanvasView');
    var inners = writers.length ? writers : inkDocChildViews(slot, 'UIScrollView');
    if (inners.length !== 1) return entry;
    var inner = inners[0];
    var containers = [inner].concat(inkDocChildViews(inner, 'UIView')), matches = [];
    containers.forEach(function (container) {
      inkDocChildViews(container, 'PDFPageView').forEach(function (image) {
        matches.push({ image: image, container: container });
      });
    });
    if (matches.length !== 1) return entry;
    var match = matches[0];
    entry.image = match.image;
    entry.scroll = inner;
    if (writers.length && inkDocChildViews(match.container, 'PKCanvasAttachmentView').length === 1) {
      entry.hw = inner;
      entry.zoomView = match.container;
    }
    return entry;
  });
}

function inkDocHandwritingForKey(doc, key) {
  if (!doc || !doc.paged) return doc && doc.handwriting;
  var p = inkDocPlaces(doc)[key];
  return p && p.entry.hw;
}

function inkFindDoc(sc) {
  var rc = sc.readerController;
  var dc = rc ? rc.currentDocumentController : null;
  if (!dc || !dc.docMd5) return null;
  var bv = dc.view;
  if (!bv || !inkVisible(bv)) return null;
  var md5 = String(dc.docMd5);
  function context(scroll, canvas) {
    return { kind: 'doc', host: bv, scroll: scroll, canvas: canvas, dc: dc, md5: md5 };
  }
  // In handwriting mode MN replaces the reader's scroll view. Only pair its
  // canvas with pages in the same zooming view as PencilKit's attachment.
  var native = inkDocChildViews(bv, 'MNHandwritingCanvasView');
  if (native.length === 1) {
    var targets = [];
    inkDocChildViews(native[0], 'UIView').forEach(function (zoomView) {
      if (inkDocChildViews(zoomView, 'PKCanvasAttachmentView').length !== 1) return;
      inkDocChildViews(zoomView, 'UIView').forEach(function (content) {
        if (inkDocChildViews(content, 'PDFPageScrollView').length) targets.push(content);
      });
    });
    if (targets.length === 1) {
      var doc = context(native[0], targets[0]);
      doc.handwriting = native[0];
      return doc;
    }
  }
  var ordinary = inkDocChildViews(bv, 'MbUIBookScrollView');
  if (ordinary.length !== 1) return null;
  var hosts = inkDocChildViews(ordinary[0], 'UIView'), previous = INK_SURF.doc;
  var live = hosts.filter(function (host) { return inkDocChildViews(host, 'PDFPageScrollView').length; });
  if (inkDocChildViews(ordinary[0], 'PDFPageScrollView').length) {
    if (live.length || native.length) return null;
    var paged = context(ordinary[0], bv);
    paged.paged = true;
    paged.pagedHandwriting = inkPagedDocEntries(paged).some(function (entry) { return !!entry.hw; });
    return paged;
  }
  if (live.length === 1) return context(ordinary[0], live[0]);
  // Between page recycling passes keep only a previously verified ordinary host.
  if (!live.length && previous && previous.md5 === md5 && hosts.indexOf(previous.root.superview) >= 0)
    return context(ordinary[0], previous.root.superview);
  return null;
}

function inkFindViews(addon) {
  var sc = inkStudy(addon);
  if (!sc || !sc.notebookController) return null;
  var topicId = sc.notebookController.notebookId ? String(sc.notebookController.notebookId) : '';
  if (!topicId) return null;
  var views = { sc: sc, topicId: topicId, map: inkFindMap(sc), doc: inkFindDoc(sc), active: null };
  if (!views.map && !views.doc) return null;
  if (INK_UI && views[INK_UI.surface]) views.active = views[INK_UI.surface];
  return views;
}

// Screen (drawing page) ↔ native canvas units: canvas = (screen + o) / z.
// In Catalyst, the WK content can be inset inside the add-on's view, and
// a mind map can be inset or scaled inside its scroll view's zooming view.
// Measure the whole transform between the two actual coordinate spaces.
function inkInputView(ui) {
  if (!ui.inputView || !ui.inputView.window) ui.inputView = inkFindChild(ui.web, 'WKContentView', 5);
  return ui.inputView;
}

function inkSurfView(ctx) {
  var input = ctx.host;
  var ui = typeof INK_PANES !== 'undefined' && INK_PANES[ctx.kind];
  if (!ui && typeof INK_UI !== 'undefined' && INK_UI && INK_UI.surface === ctx.kind) ui = INK_UI;
  if (ui) input = inkInputView(ui) || ui.web;
  if (input && ctx.canvas.convertRectToView) {
    var r = ctx.canvas.convertRectToView({ x: 0, y: 0, width: 100, height: 100 }, input);
    if (r && isFinite(r.x) && isFinite(r.y) && r.width > 0 && r.height > 0) {
      return { ox: -r.x, oy: -r.y, z: r.width / 100 };
    }
  }
  if (ctx.kind === 'map') {
    var off = ctx.scroll.contentOffset;
    return { ox: off.x, oy: off.y, z: ctx.scroll.zoomScale };
  }
  var b = ctx.scroll.bounds, cf = ctx.canvas.frame, cb = ctx.canvas.bounds;
  var z = cb.width ? cf.width / cb.width : 1;
  return { ox: b.x - cf.x, oy: b.y - cf.y, z: z };
}

function inkNoAnim(fn) {
  CATransaction.begin();
  CATransaction.setDisableActions(true);
  try {
    fn();
  } finally {
    CATransaction.commit();
  }
}

var INK_COLOR_CACHE = {};

function inkColor(hex, alpha) {
  var key = hex + '/' + alpha;
  if (INK_COLOR_CACHE[key]) return INK_COLOR_CACHE[key];
  var n = parseInt(String(hex).replace('#', ''), 16) || 0;
  var c = UIColor.colorWithRedGreenBlueAlpha(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, alpha);
  INK_COLOR_CACHE[key] = c;
  return c;
}

// Unflatten pts → [[x, y, p], …].
function inkTriples(flat) {
  var out = [];
  for (var i = 0; i + 2 < flat.length; i += 3) out.push([flat[i], flat[i + 1], flat[i + 2]]);
  return out;
}

function inkSurfaceKind(s) {
  return s.a && s.a.indexOf('page:') === 0 ? 'doc' : 'map';
}

// Does the stroke belong to what this surface currently shows?
function inkOnSurface(s, ctx) {
  if (ctx.kind === 'map') return inkSurfaceKind(s) === 'map';
  return !!s.a && s.a.indexOf('page:' + ctx.md5 + ':') === 0;
}

// Outline in group units (perfect-freehand runs at the drawing-time scale k).
function inkStrokeOutline(s) {
  var k = s.k || 1;
  var pts = inkTriples(s.pts).map(function (p) { return [p[0] * k, p[1] * k, p[2]]; });
  var outline = inkFreehandOutline(pts, inkFreehandOptions(inkBrushOf(s.tool, s.b), s.w * k, s.sim, true, s.ps, s.linearPressure), s.tilt, s.tiltStrength);
  return outline.map(function (p) { return [p[0] / k, p[1] / k]; });
}

// Path in surface units relative to the group origin (group scale `sc`).
function inkStrokePath(s, sc) {
  sc = sc || 1;
  var path = UIBezierPath.bezierPath();
  if (s.shape) {
    var pts = inkTriples(s.pts);
    path.moveToPoint({ x: pts[0][0] * sc, y: pts[0][1] * sc });
    for (var i = 1; i < pts.length; i++) path.addLineToPoint({ x: pts[i][0] * sc, y: pts[i][1] * sc });
    if (s.closed) path.closePath();
    return path;
  }
  var o = inkStrokeOutline(s);
  if (o.length < 3) return null;
  // Same smoothing as perfect-freehand's SVG helper: quadratic curves through midpoints.
  path.moveToPoint({ x: o[0][0] * sc, y: o[0][1] * sc });
  for (var j = 0; j < o.length; j++) {
    var a = o[j], b = o[(j + 1) % o.length];
    path.addQuadCurveToPointControlPoint({ x: ((a[0] + b[0]) / 2) * sc, y: ((a[1] + b[1]) / 2) * sc }, { x: a[0] * sc, y: a[1] * sc });
  }
  path.closePath();
  return path;
}

function inkMakeLayer(s, sc) {
  sc = sc || 1;
  var path = inkStrokePath(s, sc);
  if (!path) return null;
  var brush = inkBrushOf(s.tool, s.b);
  var info = inkBrushInfo(brush);
  var alpha = inkBrushAlpha(brush, s.op);
  var layer = CAShapeLayer.new();
  layer.path = path;
  if (s.shape) {
    var lw = inkShapeWidth(brush, s.w) * sc;
    layer.fillColor = s.fill ? inkColor(s.fill, 0.18) : UIColor.clearColor();
    layer.strokeColor = inkColor(s.color, alpha);
    layer.lineWidth = lw;
    layer.lineCap = 'round';
    layer.lineJoin = 'round';
    if (s.dash) layer.lineDashPattern = [lw * 2.6, lw * 2.2];
  } else if (info.grain) {
    // Crayon: lighter fill plus a broken outline for a waxy, grainy edge.
    var gw = s.w * sc;
    layer.fillColor = inkColor(s.color, alpha * 0.72);
    layer.strokeColor = inkColor(s.color, alpha);
    layer.lineWidth = Math.max(0.3, gw * 0.18);
    layer.lineDashPattern = [gw * 0.12, gw * 0.2, gw * 0.3, gw * 0.15];
    layer.lineJoin = 'round';
  } else {
    layer.fillColor = inkColor(s.color, alpha);
    layer.strokeColor = UIColor.clearColor();
  }
  if (info.soft) {
    // Watercolor: soft, bleeding edge.
    layer.shadowColor = inkColor(s.color, 1);
    layer.shadowOpacity = 0.9;
    layer.shadowRadius = Math.max(1, s.w * sc * info.soft);
    layer.shadowOffset = { width: 0, height: 0 };
  }
  return layer;
}

// Local bounding box of a stroke (group units), padded by the brush.
function inkStrokeBox(s) {
  if (s._box) return s._box;
  if (s.tilt) { s._box = inkBBox(inkStrokeOutline(s)); return s._box; }
  var b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (var i = 0; i + 2 < s.pts.length; i += 3) {
    var x = s.pts[i], y = s.pts[i + 1];
    if (x < b.x0) b.x0 = x;
    if (y < b.y0) b.y0 = y;
    if (x > b.x1) b.x1 = x;
    if (y > b.y1) b.y1 = y;
  }
  var pad = s.w;
  s._box = { x0: b.x0 - pad, y0: b.y0 - pad, x1: b.x1 + pad, y1: b.y1 + pad };
  return s._box;
}

function inkGroupKey(s) {
  return s.a || '_';
}

function inkSurf(kind) {
  return INK_SURF[kind] || null;
}

// Placement of a group on its surface: {x, y, s} or null when not on screen.
function inkPlaceOf(key) {
  var kind = key.indexOf('page:') === 0 ? 'doc' : 'map';
  var surf = INK_SURF[kind];
  if (!surf) return null;
  if (key === '_') return { x: 0, y: 0, s: 1 };
  return surf.place[key] || null;
}

function inkGroup(surf, key) {
  var g = surf.groups[key];
  if (g) return g;
  g = { marker: CALayer.new(), pen: CALayer.new(), x: 0, y: 0, s: 1, hidden: false };
  surf.markerRoot.addSublayer(g.marker);
  surf.penRoot.addSublayer(g.pen);
  surf.groups[key] = g;
  var p = key === '_' ? { x: 0, y: 0, s: 1 } : surf.place[key];
  g.s = p ? p.s : 1;
  inkPlaceGroup(key, g, p);
  return g;
}

function inkPlaceGroup(key, g, p) {
  var hide = key !== '_' && !p;
  if (hide !== g.hidden) {
    g.marker.hidden = hide;
    g.pen.hidden = hide;
    g.hidden = hide;
  }
  if (!p) return;
  var x = p.x, y = p.y;
  if (key.indexOf('page:') === 0) {
    var clip = p.clip || {x:p.x, y:p.y, width:p.w, height:p.h};
    // Keep page-relative layer paths while cropping to the visible slot. A
    // zoomed image may project across the gutter into the other reader.
    var bounds = {x:clip.x - p.x, y:clip.y - p.y, width:clip.width, height:clip.height};
    if (!g.clip || bounds.x !== g.clip.x || bounds.y !== g.clip.y ||
        bounds.width !== g.clip.width || bounds.height !== g.clip.height) {
      g.marker.bounds = bounds;
      g.pen.bounds = bounds;
      if (!g.clip) g.marker.masksToBounds = g.pen.masksToBounds = true;
      g.clip = bounds;
    }
    x = clip.x + clip.width / 2;
    y = clip.y + clip.height / 2;
  }
  if (x !== g.x || y !== g.y) {
    g.x = x;
    g.y = y;
    g.marker.position = { x: g.x, y: g.y };
    g.pen.position = { x: g.x, y: g.y };
  }
}

function inkRenderStroke(s) {
  var surf = INK_SURF[inkSurfaceKind(s)];
  if (!surf) return;
  if (inkLayerHidden(inkLayerOfStroke(s))) return;
  if (surf.kind === 'doc' && s.a.indexOf('page:' + surf.md5 + ':') !== 0) return;
  var g = inkGroup(surf, inkGroupKey(s));
  var layer = inkMakeLayer(s, g.s);
  if (!layer) return;
  (s.tool === 'marker' ? g.marker : g.pen).addSublayer(layer);
  surf.layers[s.id] = layer;
}

function inkUnrenderStroke(id) {
  for (var k in INK_SURF) {
    var surf = INK_SURF[k];
    var layer = surf && surf.layers[id];
    if (layer) {
      layer.removeFromSuperlayer();
      delete surf.layers[id];
    }
  }
}

function inkLayerOf(id) {
  for (var k in INK_SURF) {
    if (INK_SURF[k] && INK_SURF[k].layers[id]) return INK_SURF[k].layers[id];
  }
  return null;
}

// ---- placements ---------------------------------------------------------------

function inkMapPlaces(ctx) {
  var map = {};
  var nodes = ctx.mv.mindmapNodes;
  if (!nodes) return map;
  for (var i = 0; i < nodes.length; i++) {
    var note = nodes[i].note;
    if (note) {
      var f = nodes[i].frame;
      map[String(note.noteId)] = { x: f.x, y: f.y, s: 1, w: f.width, h: f.height };
    }
  }
  return map;
}

// Scope private fields to a live paired page. The helper verifies the running
// executable and Objective-C types. A marketing version alone proves nothing.
function inkCheckedPDFHost() {
  var ui = typeof INK_PANES !== 'undefined' && INK_PANES.doc;
  var proof = ui && ui.nativeStrokeCapability && ui.nativeHost;
  return proof && proof.schema === 1 && proof.status === 'verified' &&
    typeof proof.version === 'string' && /^\d+(?:\.\d+){1,3}$/.test(proof.version) &&
    typeof proof.build === 'string' && /^\d+(?:\.\d+){0,3}$/.test(proof.build) &&
    proof.version === String(inkApp().appVersion) ? proof : null;
}

// A selector's presence does not establish the return type for performSelector.
// Only index can also use normal getter introspection alone (KVC boxes it).
function inkPageSupportsSelector(page, selector) {
  if (inkClassName(page) !== 'PDFPageScrollView') return false;
  var proof = inkCheckedPDFHost();
  if (selector !== 'index' && !proof) return false;
  if (selector === 'loadBookSketch' && proof.reload !== true) return false;
  if (typeof page.respondsToSelector === 'function') return !!page.respondsToSelector(selector);
  if (typeof page.methodSignatureForSelector === 'function') return !!page.methodSignatureForSelector(selector);
  return !!proof;
}

// PDFPageScrollView.index is the reader's segment index (including split PDF
// pages). It is an unsigned scalar. KVC boxes it for JSB's object-returning
// bridge; calling performSelector('index') would interpret it as an object.
function inkDocSegmentIndex(page) {
  try {
    var value = page.index;
    if (typeof value !== 'number') {
      if (!inkPageSupportsSelector(page, 'index')) return undefined;
      if (typeof page.valueForKey === 'function') value = page.valueForKey('index');
      else if (typeof page.performSelectorWithObject === 'function') value = page.performSelectorWithObject('valueForKey:', 'index');
      else return undefined;
    }
    if (value && typeof value === 'object') {
      if (typeof value.stringValue === 'function') value = value.stringValue();
      else if (typeof value.performSelector === 'function' &&
          (/^(?:NSNumber|NSDecimalNumber|__NSCFNumber)$/.test(inkClassName(value)) ||
          typeof value.respondsToSelector === 'function' && value.respondsToSelector('stringValue')))
        value = value.performSelector('stringValue');
    }
    if (typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value)) value = Number(value);
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  } catch (_) { return null; }
}

// Snapshot by value. A page slot, its UIView, and even the same PKDrawing can
// survive a layer switch. Linked documents can use a different backing book,
// topic and physical page. The empty string names the default writing layer.
function inkPagedTargetIdentity(doc, t) {
  if (!t || t.bookmd5 !== doc.md5 || typeof t.layerId !== 'string' ||
      !Number.isSafeInteger(t.pageNo) || t.pageNo < 0 || !Number.isSafeInteger(t.storagePage) || t.storagePage < 0 ||
      ![t.topicid, t.storageTopicId, t.storageBookmd5].every(function (v) { return typeof v === 'string' && v.length; })) return null;
  if (doc.dc.notebookId && t.topicid !== String(doc.dc.notebookId)) return null;
  return JSON.stringify([t.topicid, t.bookmd5, t.pageNo, t.layerId, t.storageTopicId, t.storageBookmd5, t.storagePage]);
}

function inkPagedWritingTarget(doc, row) {
  var entry = row && row.entry, slot = entry && entry.slot;
  try {
    if (!slot || typeof slot.performSelector !== 'function' ||
        !inkPageSupportsSelector(slot, 'mn_writingTargetSnapshot')) return null;
    var t = slot.performSelector('mn_writingTargetSnapshot');
    if (typeof doc.dc.pageNoFromIndex === 'function' && (!t || doc.dc.pageNoFromIndex(entry.index) !== t.pageNo)) return null;
    return inkPagedTargetIdentity(doc, t);
  } catch (_) { return null; }
}

// The requested target and the drawing actually loaded into a recycled
// canvas are distinct. On verified releases these fields are KVC-readable ivars,
// including on a fresh blank page. Never issue an unknown KVC key.
function inkPagedLoadedTarget(doc, row) {
  var slot = row.entry.slot;
  try {
    if (!inkPageSupportsSelector(slot, 'mn_writingStateSnapshot')) return null;
    var state = slot.performSelector('mn_writingStateSnapshot');
    if (!state || state.loadInFlight !== false || state.pencilCanvas !== true) return null;
    function read(key) {
      if (slot[key] !== undefined && typeof slot[key] !== 'function') return slot[key];
      return typeof slot.valueForKey === 'function' ? slot.valueForKey(key) :
        slot.performSelectorWithObject('valueForKey:', key);
    }
    var loaded = read('bookSketchLoaded');
    if (loaded !== true && loaded !== 1) return null;
    return inkPagedTargetIdentity(doc, read('mn_writingLoadedTarget'));
  } catch (_) { return null; }
}

// Use the stock page loader on an idle slot. The selector returns void; send
// it as a UIKit action instead of passing it through an object-returning ABI.
function inkReloadPagedTarget(doc, job) {
  if (!doc.paged || !job.docTarget || !job.docTarget.writingTarget || typeof UIControl === 'undefined') return false;
  try {
    var row = inkNativeDocPage(doc, job.stroke), e = row.entry;
    if (!e || !e.hw || inkPagedWritingTarget(doc, row) !== job.docTarget.writingTarget ||
        !inkPageSupportsSelector(e.slot, 'loadBookSketch') ||
        !inkPageSupportsSelector(e.slot, 'mn_writingStateSnapshot')) return false;
    var state = e.slot.performSelector('mn_writingStateSnapshot');
    if (!state || state.pencilCanvas !== true || state.dirty !== false || state.loadInFlight !== false ||
        state.saveInFlight !== false || state.toolInUse !== false) return false;
    var action = UIControl.new(), event = 1 << 6;
    action.addTargetActionForControlEvents(e.slot, 'loadBookSketch', event);
    job.layerRefreshRequested = true; // Dispatch may synchronously re-enter the add-on.
    action.sendActionsForControlEvents(event);
    return true;
  } catch (_) { return false; }
}

// A mounted PencilKit canvas can still belong to the preceding page/layer.
// Look for an idle slot before the first pen-down. The writer still verifies
// the selected target independently at contact, bind and commit.
function inkPreflightPagedWriting(ui, doc) {
  if (!inkCheckedPDFHost()) return ui.nativeHost && ui.nativeHost.status === 'checking' ? 'checking' : 'host';
  var places = inkDocPlaces(doc), now = Date.now(), pending = {};
  var keys = Object.keys(places), failure = keys.length ? '' : 'layout';
  keys.forEach(function (key) {
    var row = places[key], slot = row.entry && row.entry.slot;
    if (!slot || !row.entry.hw) { failure = 'page'; return; }
    var target = inkPagedWritingTarget(doc, row);
    if (!target) { failure = 'page'; return; }
    if (target === inkPagedLoadedTarget(doc, row)) {
      if (!inkPreflightDocPage(doc, key, target)) failure = 'drawing';
      return;
    }
    var check = ui.pageChecks && ui.pageChecks[key];
    if (!check || check.slot !== slot || check.docTarget.writingTarget !== target)
      check = {slot:slot, stroke:{a:key}, docTarget:{writingTarget:target}, since:now};
    pending[key] = check;
    if (!check.layerRefreshRequested && now - check.since >= 400)
      inkReloadPagedTarget(doc, check);
    failure = failure || 'layer';
  });
  ui.pageChecks = pending;
  return failure;
}

function inkDocPlacement(f) {
  return { x: f.x, y: f.y, s: f.width / 1000, w: f.width, h: f.height };
}

function inkValidPageFrame(f) {
  return f && [f.x, f.y, f.width, f.height].every(Number.isFinite) && f.width > 0 && f.height > 0;
}

function inkPageIntersection(a, b) {
  var x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  var w = Math.min(a.x + a.width, b.x + b.width) - x;
  var h = Math.min(a.y + a.height, b.y + b.height) - y;
  return w > 1e-6 && h > 1e-6 ? { x: x, y: y, width: w, height: h } : null;
}

function inkIndexedDocPlaces(ctx, rows) {
  var place = {}, visible = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i], key = 'page:' + ctx.md5 + ':' + row.index, rect = row.clip || row.frame;
    if (!Number.isSafeInteger(row.index) || row.index < 0 || place[key] || !inkValidPageFrame(rect)) return {};
    // A page turn can temporarily leave competing pages over the same pixels.
    if (visible.some(function (other) { return inkPageIntersection(rect, other); })) return {};
    var p = place[key] = inkDocPlacement(row.frame);
    if (row.entry) { p.entry = row.entry; p.clip = rect; }
    visible.push(rect);
  }
  return place;
}

function inkPagedDocPlaces(ctx) {
  var entries = inkPagedDocEntries(ctx), rows = [];
  function frameOf(view) {
    return view === ctx.canvas ? view.bounds : view.convertRectToView(view.bounds, ctx.canvas);
  }
  var viewport = frameOf(ctx.scroll);
  if (!inkValidPageFrame(viewport)) return {};
  viewport = inkPageIntersection(viewport, ctx.canvas.bounds);
  if (!viewport) return {};
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i], slot = frameOf(e.slot);
    if (!inkValidPageFrame(slot)) return {};
    var clip = inkPageIntersection(slot, viewport);
    if (!clip) continue;
    if (!e.image) return {};
    var image = frameOf(e.image);
    if (!inkValidPageFrame(image)) return {};
    if (e.hw) {
      var writingViewport = frameOf(e.hw);
      if (!inkValidPageFrame(writingViewport)) return {};
      clip = inkPageIntersection(clip, writingViewport);
    }
    clip = clip && inkPageIntersection(clip, image);
    if (clip) rows.push({ index: e.index, frame: image, entry: e, clip: clip });
  }
  return inkIndexedDocPlaces(ctx, rows);
}

function inkDocPlaces(ctx) {
  var bounds = ctx.canvas.bounds, width = bounds.width;
  var cache = INK_DOC_CACHE;
  if (!cache || cache.md5 !== ctx.md5 || cache.dc !== ctx.dc || cache.canvas !== ctx.canvas ||
      cache.scroll !== ctx.scroll || cache.width !== width || cache.height !== bounds.height) {
    cache = INK_DOC_CACHE = { md5: ctx.md5, dc: ctx.dc, scroll: ctx.scroll, canvas: ctx.canvas,
      width: width, height: bounds.height, place: {} };
  }
  if (ctx.paged) {
    cache.indexed = true;
    cache.place = inkPagedDocPlaces(ctx);
    return cache.place;
  }
  var pages = inkDocChildViews(ctx.canvas, 'PDFPageScrollView');
  var segmentIndices = pages.map(inkDocSegmentIndex);
  // Once this reader exposes segment identities, never downgrade a temporary
  // missing or duplicated ID to geometry during view recycling.
  if (cache.indexed || segmentIndices.some(function (index) { return index !== undefined; })) {
    cache.indexed = true;
    cache.place = inkIndexedDocPlaces(ctx, pages.map(function (page, i) {
      return { frame: page.frame, index: segmentIndices[i] };
    }));
    return cache.place;
  }
  // Older readers without segment IDs can still establish a vertical run.
  pages.sort(function (a, b) { return a.frame.y - b.frame.y; });
  if (!pages.length) {
    cache.place = {};
    cache.lastY = null;
    return cache.place;
  }
  var b = ctx.scroll.bounds;
  // The index is reported for the reader's own viewport. Its midpoint
  // need not coincide with the midpoint of the web input view.
  var mid, viewportHeight;
  if (ctx.scroll.convertRectToView) {
    var viewport = ctx.scroll.convertRectToView(b, ctx.canvas);
    mid = viewport.y + viewport.height / 2;
    viewportHeight = viewport.height;
  } else {
    var z = ctx.canvas.frame.width / width || 1;
    mid = (b.y + b.height / 2 - ctx.canvas.frame.y) / z + ctx.canvas.bounds.y;
    viewportHeight = b.height / z;
  }
  // Scroll bounds alone can stay fixed while handwriting zooms its wrapper.
  // currPageIndex lags while scrolling: only trust a layout seen twice in a row.
  var curr = ctx.dc.currPageIndex;
  var sameIndex = cache.index === curr;
  var previousMid = cache.lastY;
  var sameViewport = previousMid === mid && cache.lastH === viewportHeight;
  var stable = sameViewport && sameIndex;
  cache.lastY = mid;
  cache.lastH = viewportHeight;
  cache.index = curr;
  var at = -1, starts = [0];
  for (var i = 0; i < pages.length; i++) {
    var f = pages[i].frame;
    var prior = i ? pages[i - 1].frame : null;
    var gap = prior ? f.y - (prior.y + prior.height) : 0;
    if (!inkValidPageFrame(f) || gap < -2) {
      cache.place = {};
      return cache.place; // These anonymous frames do not form a vertical run.
    }
    // Leave room for a small gutter; a larger gap can be a recycled page.
    if (prior && gap > Math.min(24, Math.min(f.width, prior.width) * 0.025)) starts.push(i);
    if (f.y <= mid && f.y + f.height > mid) at = i;
  }
  starts.push(pages.length);
  // In a continuous vertical layout, a materialized page at the content
  // origin (or one overlapping the last mapping) identifies its whole run.
  // This works immediately after a scroll, including when the viewport
  // midpoint lies below the last page or currPageIndex has not caught up.
  var indices = [];
  for (var key in cache.place) {
    var old = cache.place[key];
    for (var n = 0; n < pages.length; n++) {
      var r = pages[n].frame;
      if (r.x !== old.x || r.y !== old.y || r.width !== old.w || r.height !== old.h) continue;
      indices[n] = Number(key.slice(key.lastIndexOf(':') + 1));
      break;
    }
  }
  // A page turn can recycle an identical frame and reset the zoom or scroll
  // position at the same time. If the reader changed pages while both viewport
  // centers stayed on that frame, its previous page identity is obsolete.
  var centered = pages[at] && pages[at].frame;
  var previousCenterInFrame = centered && centered.y <= previousMid && previousMid < centered.y + centered.height;
  var reused = pages.length === 1 ? 0 : at;
  if (!sameIndex && indices[reused] != null && indices[reused] !== curr &&
      (pages.length === 1 || sameViewport || previousCenterInFrame)) {
    cache.place = {};
    return cache.place;
  }
  for (var run = 0; run < starts.length - 1; run++) {
    var start = starts[run], end = starts[run + 1], first = null, conflict = false;
    for (var j = start; j < end; j++) {
      if (indices[j] == null) continue;
      var candidate = indices[j] - (j - start);
      if (first !== null && first !== candidate) conflict = true;
      first = candidate;
    }
    if (!start && Math.abs(pages[0].frame.y - bounds.y) < 0.5 && curr >= 0 && curr < end) first = 0;
    if (first === null && stable && at >= start && at < end && Number.isInteger(curr)) first = curr - (at - start);
    if (conflict || first === null || first < 0) {
      for (var u = start; u < end; u++) indices[u] = null;
      continue;
    }
    for (var k = start; k < end; k++) indices[k] = first + k - start;
  }
  var place = {};
  for (var p = 0; p < pages.length; p++) {
    if (indices[p] == null) continue;
    var pf = pages[p].frame;
    place['page:' + ctx.md5 + ':' + indices[p]] = inkDocPlacement(pf);
  }
  cache.place = place;
  return place;
}

function inkPageWriteError(ctx, message) {
  var cache = INK_DOC_CACHE;
  var waiting = '页面正在定位，请稍后再写 · Wait for the PDF page to settle, then draw again.';
  if (ctx && ctx.kind === 'doc' && cache && cache.dc === ctx.dc && cache.canvas === ctx.canvas) {
    if (!Object.keys(cache.place).length) return waiting;
    // A page still on screen can lose its verified index during recycling.
    var view = inkSurfView(ctx), pages = inkDocChildViews(ctx.canvas, 'PDFPageScrollView');
    for (var i = 0; i + 2 < message.pts.length; i += 3) {
      var x = (message.pts[i] + view.ox) / view.z, y = (message.pts[i + 1] + view.oy) / view.z;
      for (var j = 0; j < pages.length; j++) {
        var f = pages[j].frame;
        if (x >= f.x && x < f.x + f.width && y >= f.y && y < f.y + f.height)
          return waiting;
      }
    }
  }
  return '这里不在任何页面上 · Draw inside a PDF page.';
}

// Look up the current segment afresh. Its UIView and screen frame can both
// change when MarginNote enables handwriting. The normalized page coordinates
// survive that transition if the same reader, document and page are confirmed.
function inkNativeDocPage(doc, stroke) {
  if (!doc || doc.kind !== 'doc' || !doc.dc || String(doc.dc.docMd5) !== doc.md5 ||
      doc.dc.view !== doc.host ||
      !stroke || typeof stroke.a !== 'string' || stroke.a.indexOf('page:' + doc.md5 + ':') !== 0)
    throw new Error('The PDF document changed.');
  var places = inkDocPlaces(doc), p = places[stroke.a];
  if (!p) throw new Error('The PDF page cannot be identified in the current layout.');
  // Paged places already intersect the current slot, viewport and page image.
  if (doc.paged) return p;
  var viewport = doc.scroll.convertRectToView(doc.scroll.bounds, doc.canvas);
  if (!inkValidPageFrame(viewport) ||
      viewport.x + viewport.width <= p.x || viewport.x >= p.x + p.w ||
      viewport.y + viewport.height <= p.y || viewport.y >= p.y + p.h)
    throw new Error('The target PDF page is no longer visible.');
  // Each indexed page owns its own rectangle. The viewport center may be in
  // a gutter, and the reader can report either member of a visible spread.
  if (INK_DOC_CACHE.indexed) return p;
  // For anonymous vertical runs, reconcile the reader index with the midpoint
  // of the actual viewport. Either adjacent page can own a gutter.
  var mid = viewport.y + viewport.height / 2;
  var current = places['page:' + doc.md5 + ':' + doc.dc.currPageIndex];
  if (!current) throw new Error('The PDF page index is changing.');
  var from = Number(stroke.a.slice(stroke.a.lastIndexOf(':') + 1));
  var first = Math.min(from, doc.dc.currPageIndex), last = Math.max(from, doc.dc.currPageIndex);
  if (!Number.isSafeInteger(from) || last - first >= Object.keys(places).length)
    throw new Error('The target PDF page is outside the verified page sequence.');
  var prefix = 'page:' + doc.md5 + ':', prev = places[prefix + first];
  for (var n = first + 1; n <= last; n++) {
    var next = places[prefix + n];
    if (!prev || !next || Math.abs(next.y - prev.y - prev.h) > Math.min(24, Math.min(prev.w, next.w) * 0.025))
      throw new Error('The target PDF page is outside the verified page sequence.');
    prev = next;
  }
  for (var key in places) {
    var row = places[key];
    if (row !== current && (row.y <= mid && mid < row.y + row.h ||
        current.y + current.h <= row.y && row.y + row.h <= mid ||
        mid < row.y && row.y + row.h <= current.y))
      throw new Error('The PDF page index is changing.');
  }
  return p;
}

function inkCaptureDocTarget(doc, stroke, writingTarget) {
  var p = inkNativeDocPage(doc, stroke);
  if ((doc.paged || writingTarget) && (!writingTarget || writingTarget !== inkPagedWritingTarget(doc, p)))
    throw new Error('The PDF handwriting page or layer changed.');
  var height = p.h / p.s;
  for (var i = 0; i < stroke.pts.length; i += 3) {
    var x = stroke.pts[i], y = stroke.pts[i + 1];
    if (!(x >= -0.01 && x <= 1000.01 && y >= -0.01 && y <= height + 0.01))
      throw new Error('The stroke crosses the PDF page boundary.');
  }
  return { md5: doc.md5, dc: doc.dc, host: doc.host, key: stroke.a, height: height, writingTarget: writingTarget };
}

function inkNativeDocTransform(job, doc) {
  var target = job.docTarget;
  if (!doc || !target ||
      doc.dc !== target.dc || doc.host !== target.host || doc.md5 !== target.md5 || job.stroke.a !== target.key)
    throw new Error('The PDF handwriting surface changed.');
  var p = inkNativeDocPage(doc, job.stroke);
  if ((doc.paged || target.writingTarget) &&
      (!target.writingTarget || target.writingTarget !== inkPagedWritingTarget(doc, p)))
    throw new Error('The PDF handwriting page or layer changed.');
  if (Math.abs(p.h / p.s - target.height) > 1)
    throw new Error('The PDF page proportions changed.');
  var entry = p.entry, canvas = entry ? entry.hw : doc.handwriting;
  if (!canvas || (!entry && canvas !== doc.scroll) || job.canvas && canvas !== job.canvas)
    throw new Error('The PDF handwriting canvas changed.');
  if (entry && inkPagedLoadedTarget(doc, p) !== target.writingTarget) {
    var loading = new Error('The PDF handwriting layer has not finished loading.');
    loading.pdfLayerLoading = true;
    throw loading;
  }
  // A paged drawing lives in its own unzoomed PencilKit content space.
  // Measure the paper inside it, including MarginNote's centered page margin.
  var source = entry ? entry.image : doc.canvas;
  var destination = entry ? entry.zoomView : canvas;
  var rect = entry ? source.bounds : { x: p.x, y: p.y, width: p.w };
  var zoom = entry ? 1 : Number(canvas.zoomScale);
  if (!destination || !(zoom > 0) || !Number.isFinite(zoom)) throw new Error('Invalid PDF handwriting zoom.');
  function probe(x, y) {
    return source.convertRectToView({ x: x, y: y, width: 1, height: 1 }, destination);
  }
  // CGRect conversions return bounding boxes even for rotations/reflections.
  // Probe both axes so a flipped or rotated page is never written upside down.
  var o = probe(rect.x, rect.y), right = probe(rect.x + rect.width, rect.y), down = probe(rect.x, rect.y + rect.width);
  var dx = right.x - o.x, dy = down.y - o.y;
  var eps = Math.max(0.0001, Math.abs(dx) * 0.0001);
  if (![o.x, o.y, dx, dy, right.y, down.x].every(Number.isFinite) ||
      !(dx > 0 && dy > 0) || Math.abs(dx - dy) > eps ||
      Math.abs(right.y - o.y) > eps || Math.abs(down.x - o.x) > eps)
    throw new Error('Unsupported PDF page orientation or scale.');
  return { x: o.x / zoom, y: o.y / zoom, scale: dx / (1000 * zoom), canvas: canvas };
}

function inkBindNativeDocStroke(job, doc) {
  var transform = inkNativeDocTransform(job, doc);
  var drawing = job.pageDrawing, scale = transform.scale;
  var strokes = drawing.strokes.map(function (stroke) {
    var out = Object.assign({}, stroke), pts = out.pts = stroke.pts.slice();
    inkScaleNativePoints(pts, scale);
    return out;
  });
  job.origin = { x: transform.x + drawing.x * scale, y: transform.y + drawing.y * scale };
  job.strokes = strokes;
  job.canvas = transform.canvas;
  job.docTransform = transform;
}

function inkNativeDocJobMatches(job, doc) {
  if (!doc || !job.canvas || !job.canvas.window || !job.docTransform) return false;
  try {
    var t = inkNativeDocTransform(job, doc), old = job.docTransform;
    return Math.abs(t.x - old.x) < 0.05 && Math.abs(t.y - old.y) < 0.05 &&
      Math.abs(t.scale - old.scale) * 1000 < 0.05;
  } catch (e) { return false; }
}

// ---- attach / sync ----------------------------------------------------------------

function inkTeardownSurface(kind) {
  var surf = INK_SURF[kind];
  if (!surf) return;
  try {
    surf.root.removeFromSuperview();
  } catch (e) {}
  delete INK_SURF[kind];
}

function inkTeardown() {
  INK_DOC_CACHE = null;
  inkTeardownSurface('map');
  inkTeardownSurface('doc');
}

// Keep the paged reader's two transparent layers between its paper and
// MarginNote's controls, even when native layout replaces the page scroll.
function inkStackPagedViews(ctx, root, web) {
  var parent = ctx.host, siblings = parent.subviews, below = ctx.scroll;
  var index = siblings.indexOf(below);
  if (index < 0) return;
  if (!web) {
    // A vector refresh can run before the next window layout callback.
    var mounted = INK_PANES.doc;
    if (mounted && mounted.md5 === ctx.md5 && mounted.web.superview === parent) web = mounted.web;
  }
  [root, web].forEach(function (view) {
    if (!view) return;
    if (siblings[index + 1] !== view) {
      parent.insertSubviewAboveSubview(view, below);
      siblings = parent.subviews;
    }
    index = siblings.indexOf(view);
    below = view;
  });
}

function inkAttachSurface(ctx, place) {
  var tag = ctx.kind === 'map' ? INK_ROOT_TAG : INK_ROOT_TAG + 1;
  var surf = INK_SURF[ctx.kind];
  var attached = surf && (ctx.kind !== 'doc' || surf.md5 === ctx.md5) && surf.root.superview === ctx.canvas && ctx.canvas.viewWithTag(tag);
  if (attached) {
    if (ctx.paged) inkStackPagedViews(ctx, surf.root, null);
    else {
      // In continuous mode the ink is inside the scrolling page content.
      var subs = ctx.canvas.subviews;
      if (subs.length && subs[subs.length - 1].tag !== tag) ctx.canvas.addSubview(surf.root);
    }
    return surf;
  }
  inkTeardownSurface(ctx.kind);
  var bnd = ctx.canvas.bounds;
  var root = new UIView({ x: 0, y: 0, width: bnd.width, height: bnd.height });
  root.tag = tag;
  root.userInteractionEnabled = false;
  root.backgroundColor = UIColor.clearColor();
  root.autoresizingMask = (1 << 1) | (1 << 4);
  if (ctx.paged) inkStackPagedViews(ctx, root, null);
  else ctx.canvas.addSubview(root);
  surf = INK_SURF[ctx.kind] = {
    kind: ctx.kind, md5: ctx.md5 || null, root: root, markerRoot: CALayer.new(), penRoot: CALayer.new(),
    groups: {}, layers: {}, place: place
  };
  root.layer.addSublayer(surf.markerRoot);
  root.layer.addSublayer(surf.penRoot);
  inkNoAnim(function () {
    INK_STORE.strokes.forEach(function (s) {
      if (!inkOnSurface(s, ctx)) return;
      try {
        inkRenderStroke(s);
      } catch (e) {
        inkLog('render failed ' + s.id + ': ' + e);
      }
    });
    var pane = INK_PANES[ctx.kind];
    if (pane && pane.host === ctx.host && pane.topicId === INK_STORE.topicId && pane.nativeStrokes) {
      Object.keys(pane.nativeStrokes).forEach(function (id) {
        var job = pane.nativeStrokes[id];
        if (!job.eraser && job.previewLid == null && !surf.layers[id]) inkRenderStroke(job.stroke);
      });
    }
  });
  return surf;
}

// Re-render every stroke of a group (its scale changed: the PDF was zoomed).
function inkRerenderGroup(surf, key) {
  inkNoAnim(function () {
    function redraw(s) {
      if (inkGroupKey(s) !== key) return;
      inkUnrenderStroke(s.id);
      inkRenderStroke(s);
    }
    INK_STORE.strokes.forEach(redraw);
    var pane = INK_PANES[surf.kind];
    if (pane && pane.nativeStrokes) Object.keys(pane.nativeStrokes).forEach(function (id) {
      var job = pane.nativeStrokes[id];
      if (!job.eraser && job.previewLid == null && !INK_STORE.byId[id]) redraw(job.stroke);
    });
  });
}

function inkUpdatePlaces(surf, place) {
  surf.place = place;
  for (var key in surf.groups) {
    if (key === '_') continue;
    var g = surf.groups[key];
    var p = place[key];
    if (p && Math.abs(p.s - g.s) > 1e-4) {
      g.s = p.s;
      inkPlaceGroup(key, g, p);
      inkRerenderGroup(surf, key);
    } else {
      inkPlaceGroup(key, g, p);
    }
  }
}

// Make sure the ink of the open notebook is loaded and attached to what is on
// screen; re-place groups whose card / page moved.
function inkSync(addon) {
  var views = inkFindViews(addon);
  if (!views) {
    inkTeardown();
    return null;
  }
  if (!INK_STORE || INK_STORE.topicId !== views.topicId) {
    if (INK_STORE) inkCommit();
    inkTeardown();
    INK_STORE = inkLoadStore(views.topicId);
    if (typeof inkRestoreNativeBackups === 'function') inkRestoreNativeBackups(INK_STORE);
    inkResetHistory();
  }
  ['map', 'doc'].forEach(function (kind) {
    var ctx = views[kind];
    if (!ctx) {
      if (kind === 'doc') INK_DOC_CACHE = null;
      inkTeardownSurface(kind);
      return;
    }
    var place = kind === 'map' ? inkMapPlaces(ctx) : inkDocPlaces(ctx);
    var surf = inkAttachSurface(ctx, place);
    inkUpdatePlaces(surf, place);
  });
  return views;
}

// Rebuild everything from the store (after undo / redo / sync).
function inkRerenderAll(addon) {
  inkTeardown();
  return inkSync(addon);
}

// Choose the card a new stroke belongs to: the card nearest to the stroke's
// centre, with a size penalty so a small card next to the ink beats a big
// container card (frame layouts nest every card inside its parent's frame).
function inkPickAnchor(frames, box) {
  var cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
  var best = null, bestScore = Infinity;
  for (var id in frames) {
    var f = frames[id];
    var dx = Math.max(f.x - cx, 0, cx - (f.x + f.w));
    var dy = Math.max(f.y - cy, 0, cy - (f.y + f.h));
    var d = Math.hypot(dx, dy);
    var score = d + 0.1 * Math.sqrt(f.w * f.h);
    if (score < bestScore) {
      best = id;
      bestScore = score;
    }
  }
  return best;
}

// The materialized page segment under a point, in scrolling surface units.
function inkPickPage(places, cx, cy, radius) {
  var hit = null, r = radius || 0;
  for (var key in places) {
    var p = places[key], left = p.x, top = p.y, right = p.x + p.w, bottom = p.y + p.h;
    if (p.clip) {
      left = Math.max(left, p.clip.x); top = Math.max(top, p.clip.y);
      right = Math.min(right, p.clip.x + p.clip.width); bottom = Math.min(bottom, p.clip.y + p.clip.height);
    }
    if (cx >= left && cx < right && cy >= top && cy < bottom) {
      if (hit || cx - r < left || cy - r < top || cx + r > right || cy + r > bottom) return null;
      hit = key;
    }
  }
  return hit;
}
