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
//        Segment index = currPageIndex (the segment at the viewport's middle)
//        ± position among the visible segments sorted by y.
//
// Never read UIScrollView properties on mindmapView itself, never assign null
// to a CGColor property, never assign `bezier.CGPath` (pass the UIBezierPath),
// never use CAShapeLayer.layer() (use .new()): each aborts MarginNote.
// ---------------------------------------------------------------------------

var INK_ROOT_TAG = 5148011;
var INK_SURF = {};       // kind → { kind, root, markerRoot, penRoot, groups, layers, place }
var INK_DOC_CACHE = {};  // md5 → { width, place: {key: {x, y, s, h}} }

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

// The scroll view is a plain UIScrollView until MarginNote's own pen has been
// used; then it is a PKCanvasView (PencilKit) whose content view holds the
// MindMapCanvas next to MarginNote's own ink (PKCanvasAttachmentView).
function inkFindMap(sc) {
  var mv = sc.notebookController ? sc.notebookController.mindmapView : null;
  if (!mv || !mv.subviews || !inkVisible(mv)) return null;
  var subs = mv.subviews;
  for (var i = 0; i < subs.length; i++) {
    var cls = inkClassName(subs[i]);
    if (!/ScrollView$/.test(cls) && cls !== 'PKCanvasView') continue;
    var sv = subs[i];
    var canvas = inkFindChild(sv, 'MindMapCanvas', 2);
    if (canvas) return { kind: 'map', host: mv, scroll: sv, canvas: canvas, mv: mv };
  }
  return null;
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

function inkFindDoc(sc) {
  var rc = sc.readerController;
  var dc = rc ? rc.currentDocumentController : null;
  if (!dc || !dc.docMd5) return null;
  var bv = dc.view;
  if (!bv || !inkVisible(bv)) return null;
  var bsv = null;
  var subs = bv.subviews || [];
  for (var i = 0; i < subs.length; i++) {
    if (inkClassName(subs[i]) === 'MbUIBookScrollView') { bsv = subs[i]; break; }
  }
  if (!bsv) return null;
  var md5 = String(dc.docMd5);
  var hosts = bsv.subviews || [], previous = INK_SURF.doc, canvas = null;
  for (var j = 0; j < hosts.length; j++) {
    var host = hosts[j];
    if (host.hidden) continue;
    // MN5 inserts a viewport-sized decoration before the scrolling content,
    // and a transparent overlay of the same size as the content after it.
    if ((host.subviews || []).some(function (v) { return inkClassName(v) === 'PDFPageScrollView' && !v.hidden; })) {
      canvas = host;
      break;
    }
    // Between page recycling passes keep only the previously verified host.
    if (previous && previous.md5 === md5 && previous.root.superview === host) canvas = host;
  }
  return canvas ? { kind: 'doc', host: bv, scroll: bsv, canvas: canvas, dc: dc, md5: md5 } : null;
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
  if (p.x !== g.x || p.y !== g.y) {
    g.x = p.x;
    g.y = p.y;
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

function inkDocPlaces(ctx) {
  var bounds = ctx.canvas.bounds, width = bounds.width;
  var cache = INK_DOC_CACHE[ctx.md5];
  if (!cache || cache.width !== width || cache.height !== bounds.height) {
    cache = INK_DOC_CACHE[ctx.md5] = { width: width, height: bounds.height, place: {} };
  }
  var pages = (ctx.canvas.subviews || []).filter(function (v) {
    return inkClassName(v) === 'PDFPageScrollView' && !v.hidden;
  }).sort(function (a, b) { return a.frame.y - b.frame.y; });
  if (!pages.length) {
    cache.place = {};
    cache.lastY = null;
    return cache.place;
  }
  var b = ctx.scroll.bounds;
  // currPageIndex lags while scrolling: only trust a layout seen twice in a row.
  var curr = ctx.dc.currPageIndex;
  var sameIndex = cache.index === curr;
  var sameViewport = cache.lastY === b.y && cache.lastH === b.height;
  var stable = sameViewport && sameIndex;
  cache.lastY = b.y;
  cache.lastH = b.height;
  cache.index = curr;
  // The index is reported for the reader's own viewport. Its midpoint
  // need not coincide with the midpoint of the web input view.
  var mid;
  if (ctx.scroll.convertRectToView) {
    var viewport = ctx.scroll.convertRectToView(b, ctx.canvas);
    mid = viewport.y + viewport.height / 2;
  } else {
    var z = ctx.canvas.frame.width / width || 1;
    mid = (b.y + b.height / 2 - ctx.canvas.frame.y) / z + ctx.canvas.bounds.y;
  }
  var at = -1, starts = [0];
  for (var i = 0; i < pages.length; i++) {
    var f = pages[i].frame;
    var prior = i ? pages[i - 1].frame : null;
    var gap = prior ? f.y - (prior.y + prior.height) : 0;
    if (f.width <= 0 || f.height <= 0 || gap < -2) {
      cache.place = {};
      return cache.place; // Unsupported overlapping rows or two-page spread.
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
  // In single-page mode the same frame can be reused for a new page
  // without scrolling the reader. Its old page identity no longer applies.
  if (sameViewport && !sameIndex && indices[at] != null && indices[at] !== curr) indices = [];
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
    if (conflict || first === null || first < 0) continue;
    for (var k = start; k < end; k++) indices[k] = first + k - start;
  }
  var place = {};
  for (var p = 0; p < pages.length; p++) {
    if (indices[p] == null) continue;
    var pf = pages[p].frame;
    place['page:' + ctx.md5 + ':' + indices[p]] = { x: pf.x, y: pf.y, s: pf.width / 1000, w: pf.width, h: pf.height };
  }
  cache.place = place;
  return place;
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
  inkTeardownSurface('map');
  inkTeardownSurface('doc');
}

function inkAttachSurface(ctx, place) {
  var tag = ctx.kind === 'map' ? INK_ROOT_TAG : INK_ROOT_TAG + 1;
  var surf = INK_SURF[ctx.kind];
  var attached = surf && (ctx.kind !== 'doc' || surf.md5 === ctx.md5) && ctx.canvas.viewWithTag(tag);
  if (attached) {
    // MarginNote re-adds recycled page views on top; keep the ink above them.
    var subs = ctx.canvas.subviews;
    if (subs.length && subs[subs.length - 1].tag !== tag) ctx.canvas.addSubview(surf.root);
    return surf;
  }
  inkTeardownSurface(ctx.kind);
  var bnd = ctx.canvas.bounds;
  var root = new UIView({ x: 0, y: 0, width: bnd.width, height: bnd.height });
  root.tag = tag;
  root.userInteractionEnabled = false;
  root.backgroundColor = UIColor.clearColor();
  root.autoresizingMask = (1 << 1) | (1 << 4);
  ctx.canvas.addSubview(root);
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
  });
  return surf;
}

// Re-render every stroke of a group (its scale changed: the PDF was zoomed).
function inkRerenderGroup(surf, key) {
  inkNoAnim(function () {
    INK_STORE.strokes.forEach(function (s) {
      if (inkGroupKey(s) !== key) return;
      inkUnrenderStroke(s.id);
      inkRenderStroke(s);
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
    inkResetHistory();
  }
  ['map', 'doc'].forEach(function (kind) {
    var ctx = views[kind];
    if (!ctx) {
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
function inkPickPage(places, cx, cy) {
  for (var key in places) {
    var p = places[key];
    if (cx >= p.x && cx < p.x + p.w && cy >= p.y && cy < p.y + p.h) return key;
  }
  return null;
}
