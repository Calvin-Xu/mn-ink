// Read-only checks share the writer's actual target and geometry validation.
// Never archive a large PKDrawing on a timer or put a test mark in a study.
function inkPreflightDocPage(doc, key, pin) {
  var stroke = {a:key, pts:[]};
  var job = {stroke:stroke, docTarget:inkCaptureDocTarget(doc, stroke, pin)};
  var transform = inkNativeDocTransform(job, doc);
  return !!inkGetNativeDrawing(transform.canvas);
}

function inkNativeReadiness(ui, views) {
  if (!ui.nativeStrokeCapability) return 'bridge';
  var ctx = views && views[ui.surface];
  if (!ctx || views.topicId !== ui.topicId || ctx.host !== ui.host || ctx.md5 !== ui.md5)
    return ui.surface === 'doc' ? 'layout' : 'map';
  if (ctx.kind === 'map') {
    if (!inkMapHandwriting(ctx)) return 'map';
    return inkGetNativeDrawing(inkMapHandwritingTransform(ctx, 0, 0).canvas) ? '' : 'drawing';
  }
  if (ctx.paged) return inkPreflightPagedWriting(ui, ctx);
  if (!ctx.handwriting) return 'page';
  // A continuous reader keeps offscreen pages mounted. Test one visible
  // segment on its shared canvas. Contact will resolve the actual segment.
  var places = inkDocPlaces(ctx);
  var viewport = ctx.scroll.convertRectToView(ctx.scroll.bounds, ctx.canvas);
  var key = Object.keys(places).find(function (id) {
    var row = places[id];
    return inkPageIntersection(viewport, {x:row.x, y:row.y, width:row.w, height:row.h});
  });
  if (!key) return 'layout';
  return inkPreflightDocPage(ctx, key) ? '' : 'drawing';
}

// Diagnostics are built from an allowlist. Do not include native exceptions,
// identifiers, paths, page numbers, pen samples or the bridge pairing key.
function inkHealthReport(ui, code) {
  function version(v) { return /^\d{1,8}(?:\.\d{1,8}){0,3}$/.test(String(v)) ? String(v) : '?'; }
  var proof = ui.nativeHost || {};
  var status = ['checking','verified','unavailable','incompatible','absent','ambiguous','changed'].indexOf(proof.status) >= 0 ?
    proof.status : 'unknown';
  var versions = 'MarginNote ' + version(inkApp().appVersion) + ' (' + version(proof.build) +
    ') · MN Ink ' + version(INK_VERSION) + ' · Bridge ' + version(proof.bridge);
  var reasons = {
    host:'Paged PDF interface could not be verified', checking:'Waiting for the host check',
    bridge:'Tablet bridge unavailable', layout:'No unambiguous visible PDF segment',
    page:'PDF page or handwriting canvas unavailable', layer:'Requested PDF layer and loaded drawing differ',
    drawing:'Cannot verify the native drawing or its coordinates', map:'Mind map handwriting canvas unavailable',
    save:'Native save failed', uncertain:'Native save unconfirmed', local:'Local ink needs review'
  };
  var report = [versions, 'Pane: ' + (ui.surface === 'doc' ? 'PDF' : 'Mind map'),
    'Paged PDF probe: ' + status + ' · loader ' + (proof.reload === true ? 'verified' : 'unavailable'),
    'Self-test: ' + (reasons[code] || 'passed'),
    'Check any unsaved marks in MarginNote. If the warning persists, share this report for an MN Ink fix.'].join('\n');
  return {code:code, versions:versions, report:report};
}

function inkCopyNativeHealth(ui) {
  if (!ui.nativeBridgeBuild || !ui.healthCode) return;
  try {
    UIPasteboard.generalPasteboard().string = inkHealthReport(ui, ui.healthCode).report;
    inkHud(ui.addon, '已复制兼容性报告 · Compatibility report copied.', 2);
  } catch (_) {
    inkHud(ui.addon, 'Use Copy Compatibility Report in the MN Ink Tablet Bridge menu.', 5);
  }
}

function inkCheckNativeHealth(ui, views) {
  if (!ui.ready || !ui.nativeBridgeBuild || INK_CLOSING) return;
  var busy = ui.nativeOrder && ui.nativeOrder.length || ui.nativeEraserGesture;
  var code = ui.healthBlock || '', now = Date.now();
  if (!busy || !ui.nativeStrokeCapability) {
    try { code = inkNativeReadiness(ui, views); }
    catch (_) { code = 'drawing'; }
    // A page turn or a handwriting scenario switch can briefly remove the
    // destination. Allow activation and the stock idle refresh to finish.
    if (code && !ui.healthBlock) {
      if (ui.healthSince == null) ui.healthSince = now;
      var delay = code === 'host' || code === 'checking' ? 0 :
        code === 'bridge' && !ui.bridgeConnectedThisSession ? 2500 : code === 'layer' ? 3000 : 1500;
      if (now - ui.healthSince < delay) return;
    } else if (!code) ui.healthSince = null;
    ui.healthBlock = code;
  }
  // Existing recovery records are separate from current readiness. Never
  // clear an unconfirmed write on the strength of an unrelated good check.
  code = code || ui.recoveryHealth || ui.saveHealth || '';
  if (ui.healthCode === code) return;
  inkCall('nativeHealth', inkHealthReport(ui, code));
  ui.healthCode = code;
}
