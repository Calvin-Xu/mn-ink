// Prefer WebKit pointer geometry. When Catalyst omits the entire pen gesture,
// use paired window-relative samples after the host and drawing page hit-test.
(function () {
  'use strict';
  var config = /*@@TABLET_PAIRING@@*/ null;
  // The host supplies its actual OS. Catalyst and iPad can advertise the same browser UA.
  var macHost = /*@@TABLET_HOST@@*/ true;
  if (!config || !macHost || typeof WebSocket === 'undefined') return;

  var socket, retryTimer, deliveryTimer, state = 'offline', monitoring = true, permissionGranted = null;
  var samples = [], pending = [], stroke = null, sequence = 0, usedSequence = 0;
  var maxWait = 20, downTolerance = 45, moveTolerance = 55;
  var retryDelay = 500, packetCount = 0, lastPacket = null;
  var nativeHandwriting = false, copyRequest = null, copySerial = 0, activatedControl = null;
  window.mnTabletCanCopyHandwriting = function () { return nativeHandwriting && state === 'connected'; };

  var streamAvailable = false, eraseAvailable = false, deltaAvailable = false, compareAvailable = false;
  var canonicalLimit = 0, mapJob = null, wireSerial = 0;
  var host = null;
  window.mnTabletHost = function () { return host; };
  window.mnInkSendHealth = function (code) {
    if (!host || host.schema !== 1 || state !== 'connected' || !socket) return;
    try { socket.send(JSON.stringify({nativeHealth:code, addon:'__INK_VERSION__'})); }
    catch (_) { socket.close(); }
  };
  var frameLimit = 9 * 1024 * 1024; // A long stroke may carry 32,768 full-precision tilt pairs.
  window.mnTabletCanTransferMap = function () { return streamAvailable && state === 'connected'; };
  window.mnTabletCanEraseNative = function () { return eraseAvailable && window.mnTabletCanTransferMap(); };
  window.mnTabletCanEditStrokes = function () { return deltaAvailable && window.mnTabletCanTransferMap(); };
  window.mnTabletCanCompareNative = function () { return compareAvailable && window.mnTabletCanTransferMap(); };
  window.mnTabletCanonicalLimit = function () { return canonicalLimit; };
  window.mnTabletIsTransferringMap = function () { return !!mapJob; };

  var previewAvailable = false, previewJob = null;
  window.mnTabletCanPreviewPen = function () {
    return previewAvailable && window.mnTabletCanTransferMap();
  };
  function finishPreview(image, error) {
    if (!previewJob) return;
    var job = previewJob;
    previewJob = null;
    clearTimeout(job.timer);
    job.reply(image, error);
  }
  // Preview traffic is disposable. Leave room for pen packets and durable
  // transfers, and let the page coalesce new positions while a frame renders.
  window.mnTabletRequestPenPreview = function (request, reply) {
    if (!window.mnTabletCanPreviewPen() || previewJob || socket.bufferedAmount > 65536) return false;
    previewJob = { id:request.id, seq:request.seq, reply:reply, timer:setTimeout(finishPreview, 450) };
    try { socket.send(JSON.stringify({penPreview:request})); }
    catch (_) { finishPreview(); }
    return true;
  };
  function receivePreview(frame) {
    if (!previewJob || frame.id !== previewJob.id || frame.seq !== previewJob.seq) return;
    finishPreview(typeof frame.image === 'string' && frame.image.length <= 6 * 1024 * 1024 ? frame.image : null,
      frame.error);
  }
  function setPreviewCapability(enabled) {
    if (enabled === previewAvailable) return;
    previewAvailable = enabled;
    if (!enabled) {
      finishPreview();
      if (window.mnInkPenPreviewLost) window.mnInkPenPreviewLost();
    }
  }

  function finishMapJob() {
    if (mapJob) clearTimeout(mapJob.timer);
    mapJob = null;
    if (window.mnInkMapIdle) window.mnInkMapIdle();
  }
  function failMapJob(error) {
    var id = mapJob.id;
    // Queue the error before allowing a closing page to drain.
    window.mnInkMapReply({ id: id, op: 'error', error: error });
    finishMapJob();
  }
  function setMapCapability(enabled, erase, delta, newLimit, compare, nextHost) {
    erase = enabled && erase === true;
    delta = enabled && delta === true;
    newLimit = enabled && Number.isSafeInteger(newLimit) && newLimit > 0 ? newLimit : 0;
    compare = newLimit > 0 && compare === true;
    nextHost = enabled && nextHost && nextHost.schema === 1 ? nextHost : null;
    if (streamAvailable === enabled && eraseAvailable === erase && deltaAvailable === delta &&
        canonicalLimit === newLimit && compareAvailable === compare && host === nextHost) return;
    host = nextHost;
    streamAvailable = enabled;
    eraseAvailable = erase;
    deltaAvailable = delta;
    compareAvailable = compare;
    canonicalLimit = newLimit;
    if (mapJob && (!enabled || mapJob.erase && !erase || mapJob.delta && !delta ||
        mapJob.patch && !newLimit || mapJob.compare && !compare)) failMapJob('平板桥接已断开');
    if (window.mnInkNativeStrokeCapability) window.mnInkNativeStrokeCapability(enabled, erase, delta, newLimit, compare, host);
  }
  function touchMapJob() {
    clearTimeout(mapJob.timer);
    mapJob.timer = setTimeout(function () {
      try { socket.send(JSON.stringify({ mapTransfer: { id: mapJob.wireId, op: 'cancel' } })); } catch (_) {}
      failMapJob('等待原生笔迹超时');
    }, 120000);
  }
  window.mnTabletMapTransfer = function (request) {
    if (!request || typeof request.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(request.id)) return;
    var id = request.id, op = request.op, command;
    try {
      if (op === 'start' || op === 'compare') {
        if (mapJob && mapJob.id === id) return;
        if (mapJob || !window.mnTabletCanTransferMap()) throw new Error('平板桥接尚未就绪');
        if (!Number.isSafeInteger(request.size) || request.size < 0) throw new Error('原生笔迹数据无效');
        if (op === 'compare' && (!window.mnTabletCanCompareNative() || request.patch !== true ||
            request.eraser || !request.strokes || !request.strokes[0] || !inkValidStrokeSeed(request.strokes[0].seed)))
          throw new Error('Unable to compare this stroke with the native drawing.');
        command = {id:'s' + (++wireSerial).toString(36), op:op, size:request.size};
        if (request.patch === true) {
          if (!canonicalLimit || request.delta || request.size !== 0) throw new Error('Incompatible drawing patch request.');
          command.patch = true;
          if (typeof request.hasCanonicalBase === 'boolean') command.hasCanonicalBase = request.hasCanonicalBase;
        }
        if (request.delta === true) {
          if (!window.mnTabletCanEditStrokes() || request.baseRevision || request.size !== 0)
            throw new Error('Incompatible stroke edit request.');
          command.delta = true;
        }
        var eraser = request.eraser;
        if (eraser) {
          if (!window.mnTabletCanEraseNative() || request.strokes || request.origin || !Array.isArray(eraser.pts) ||
              !eraser.pts.length || eraser.pts.length > 65536 || eraser.pts.length % 2 ||
              !eraser.pts.every(function (n) { return Number.isFinite(n) && Math.abs(n) <= 1e7; }) ||
              !Number.isFinite(eraser.radius) || eraser.radius <= 0 || eraser.radius > 2048 ||
              (eraser.mode !== 'whole' && eraser.mode !== 'partial') || typeof eraser.markerOnly !== 'boolean')
            throw new Error('无效的原生擦除路径');
          command.eraser = {pts:eraser.pts, radius:eraser.radius, mode:eraser.mode, markerOnly:eraser.markerOnly};
        } else {
          if (!Array.isArray(request.strokes) || request.strokes.length !== 1 || !request.origin ||
              !Number.isFinite(request.origin.x) || !Number.isFinite(request.origin.y)) throw new Error('原生笔迹数据无效');
          command.strokes = request.strokes;
          command.origin = {x:request.origin.x, y:request.origin.y};
        }
        mapJob = {id:id, wireId:command.id, timer:null, erase:!!eraser, compare:op === 'compare',
          delta:command.delta === true, patch:command.patch === true, baseRevision:request.baseRevision};
        if (typeof request.baseRevision === 'string') command.baseRevision = request.baseRevision;
      } else {
        if (!mapJob || mapJob.id !== id) return;
        if (mapJob.compare && op !== 'base' && op !== 'cancel') throw new Error('Read-only comparison cannot edit a drawing.');
        command = { id: mapJob.wireId, op: op };
        if (op === 'base') {
          if (!Number.isSafeInteger(request.size) || request.size <= 0 || !inkValidMapChunk(request.data)) throw new Error('无效的原生笔迹分块');
          command.size = request.size;
          command.data = request.data;
          if (request.encoding != null) {
            if (request.encoding !== 'pencilKit' || !(request.size <= mapJob.rawDrawingLimit))
              throw new Error('不支持的原生笔迹格式');
            command.encoding = request.encoding;
            if (request.canonicalBase === true && mapJob.patch && mapJob.baseRevision) command.canonicalBase = true;
          }
        }
        if (op === 'read' || op === 'base') {
          if (!Number.isSafeInteger(request.index) || request.index < 0) throw new Error('无效的原生笔迹序号');
          command.index = request.index;
        } else if (op !== 'finish' && op !== 'cancel') throw new Error('无效的原生笔迹请求');
      }
      var frame = JSON.stringify({ mapTransfer: command });
      if (frame.length > frameLimit || /[^\x00-\x7f]/.test(frame)) throw new Error('原生笔迹请求过大');
      socket.send(frame);
      if (op === 'cancel' || op === 'finish') finishMapJob();
      else touchMapJob();
    } catch (e) {
      var reason = String(e.message || e);
      if (mapJob && mapJob.id === id) {
        try { socket.send(JSON.stringify({ mapTransfer: { id: mapJob.wireId, op: 'cancel' } })); } catch (_) {}
        failMapJob(reason);
      } else window.mnInkMapReply({ id: id, op: 'error', error: reason });
    }
  };
  function receiveMapReply(wire) {
    if (!mapJob || !wire || wire.id !== mapJob.wireId) return;
    if (wire.op === 'error') { failMapJob(String(wire.error || '原生笔迹传输失败').slice(0, 256)); return; }
    var reply = { id: mapJob.id, op: wire.op };
    // A comparison can request the base, but can never deliver edited bytes.
    if (mapJob.compare && wire.op !== 'needBase') {
      if (wire.op !== 'compared' || wire.canonical !== true || wire.delta || wire.patch || wire.data != null ||
          ['absent', 'present', 'ambiguous'].indexOf(wire.match) < 0 ||
          !Number.isSafeInteger(wire.size) || wire.size <= 0 || wire.size > canonicalLimit ||
          typeof wire.revision !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(wire.revision)) {
        failMapJob('Invalid native handwriting comparison.'); return;
      }
      reply.canonical = true;
      reply.match = wire.match;
      reply.size = wire.size;
      reply.revision = wire.revision;
      window.mnInkMapReply(reply);
      finishMapJob();
      return;
    }
    if (wire.op === 'result' || wire.op === 'unchanged') {
      if ((wire.delta === true) !== mapJob.delta) { failMapJob('Unexpected native edit format.'); return; }
      if ((wire.canonical === true) !== mapJob.patch) { failMapJob('Unexpected native drawing encoding.'); return; }
      if (mapJob.delta) reply.delta = true;
      if (mapJob.patch) reply.canonical = true;
    }
    if (wire.op === 'unchanged' && mapJob.erase) {
      if (Number.isSafeInteger(wire.size) && wire.size > 0 &&
          typeof wire.revision === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(wire.revision)) {
        reply.size = wire.size;
        reply.revision = wire.revision;
      }
      window.mnInkMapReply(reply);
      finishMapJob();
      return;
    }
    if (wire.op === 'needBase' || wire.op === 'chunk') {
      if (!Number.isSafeInteger(wire.index) || wire.index < 0 || (wire.op === 'chunk' && !inkValidMapChunk(wire.data))) {
        failMapJob('原生笔迹分块无效'); return;
      }
      reply.index = wire.index;
      if (wire.op === 'needBase' && wire.index === 0 && Number.isSafeInteger(wire.rawDrawingLimit) && wire.rawDrawingLimit > 0)
        mapJob.rawDrawingLimit = reply.rawDrawingLimit = wire.rawDrawingLimit;
      if (wire.op === 'chunk') reply.data = wire.data;
    } else if (wire.op === 'result' && Number.isSafeInteger(wire.size) && (wire.size > 0 || wire.size === 0 && wire.patch === true) &&
               typeof wire.revision === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(wire.revision)) {
      reply.size = wire.size;
      reply.revision = wire.revision;
      if (mapJob.patch && wire.size > canonicalLimit) { failMapJob('Drawing exceeds its negotiated budget.'); return; }
      if (wire.patch === true) {
        if (!mapJob.patch || !mapJob.baseRevision || wire.baseRevision !== mapJob.baseRevision ||
            ![wire.fullSize,wire.prefix,wire.suffix].every(function (n) {return Number.isSafeInteger(n) && n >= 0;}) ||
            wire.fullSize <= 0 || wire.fullSize > canonicalLimit || wire.prefix + wire.suffix + wire.size > wire.fullSize ||
            wire.copies != null && (!Array.isArray(wire.copies) || wire.copies.length > 256 || !wire.copies.every(function (c) {
              return Array.isArray(c) && c.length === 3 && c.every(function (n) { return Number.isSafeInteger(n) && n >= 0; });
            }))) { failMapJob('Invalid native drawing patch.'); return; }
        reply.patch = true;
        reply.baseRevision = wire.baseRevision;
        reply.fullSize = wire.fullSize;
        reply.prefix = wire.prefix;
        reply.suffix = wire.suffix;
        if (wire.copies) reply.copies = wire.copies;
      }
      if (mapJob.delta && mapJob.erase) {
        if (!Array.isArray(wire.counts) || wire.counts.length > 128 ||
            !wire.counts.every(function (n) { return Number.isSafeInteger(n) && n >= -1; })) {
          failMapJob('Invalid eraser replacements.'); return;
        }
        reply.counts = wire.counts;
      }
    } else { failMapJob('原生笔迹响应无效'); return; }
    touchMapJob();
    window.mnInkMapReply(reply);
  }

  function finishCopy(result) {
    if (!copyRequest || copyRequest.id !== result.id) return;
    clearTimeout(copyRequest.timeout);
    copyRequest = null;
    if (window.mnInkCopyResult) window.mnInkCopyResult(result);
  }

  function setCopyCapability(enabled) {
    nativeHandwriting = enabled;
    if (!enabled && copyRequest) finishCopy({ id: copyRequest.id, error: '连接已断开，未收到复制确认' });
    if (window.mnInkCopyCapabilityChanged) window.mnInkCopyCapabilityChanged();
  }

  window.mnTabletBeginHandwritingCopy = function (event, control) {
    if (!window.mnTabletCanCopyHandwriting() || copyRequest || !event || !control ||
        event.currentTarget !== control || !(event.isTrusted || activatedControl === control)) return null;
    var id = String(++copySerial);
    copyRequest = { id: id, sent: false, timeout: setTimeout(function () {
      finishCopy({ id: id, error: '未收到复制确认，请检查平板桥接后重试' });
    }, 10000) };
    return id;
  };

  window.mnTabletSendHandwriting = function (drawing) {
    if (!drawing || !copyRequest || drawing.id !== copyRequest.id || copyRequest.sent) return;
    if (drawing.error) { finishCopy(drawing); return; }
    try {
      var frame = JSON.stringify({ copyNativeHandwriting: { id: drawing.id, strokes: drawing.strokes } });
      // The wire format contains only ASCII keys, numbers and hex colours.
      if (frame.length > 3 * 1024 * 1024) throw new Error('选区过大，请分批复制笔迹');
      copyRequest.sent = true;
      socket.send(frame);
    } catch (e) { finishCopy({ id: drawing.id, error: String(e.message || e) }); }
  };
  window.mnTabletBridgeState = function () {
    if (state !== 'connected' || monitoring) return state;
    if (permissionGranted === false) return 'needs Input Monitoring';
    if (permissionGranted === true) return 'Input Monitoring granted · tablet event tap unavailable';
    return 'tablet monitoring unavailable';
  };
  window.mnTabletPacketStatus = function () {
    if (!lastPacket) return '0 tablet packets';
    return packetCount + ' packets · ' + (lastPacket.eraser ? 'eraser ' : 'tip ') +
      lastPacket.pressure.toFixed(2);
  };

  function epoch(event) {
    if (event.timeStamp > 1e12) return event.timeStamp;
    // Convert relative to the current wall clock, including after sleep or a
    // clock adjustment since the document was created.
    return Date.now() + (event.timeStamp - performance.now());
  }

  function freshContact(time) {
    var latest = samples[samples.length - 1];
    return latest && latest.contact && latest.sequence > usedSequence &&
      Math.abs(latest.t - time) <= downTolerance ? latest : null;
  }

  function matchingDown(time, kind) {
    var best = null, distance = downTolerance;
    for (var i = samples.length - 1; i >= 0; i--) {
      var s = samples[i], delta = time - s.t;
      if (delta > downTolerance) break;
      if (!s.contact && delta > 2) break; // that tip was already lifted
      if (s.phase === 'down' && s.contact && s.sequence > usedSequence && Math.abs(delta) <= distance) {
        best = s;
        distance = Math.abs(delta);
      }
    }
    if (best || kind !== 'pen') return best;
    // The driver and Catalyst may use different tip-down thresholds. Once
    // WebKit itself identifies a pen, a *still-active*, unclaimed native
    // stroke sampling at that same time is a match even if it began earlier.
    return freshContact(time);
  }

  function contactAt(time, maxDistance) {
    if (!stroke || !stroke.start) return null;
    var best = null, distance = maxDistance;
    for (var i = samples.length - 1; i >= 0; i--) {
      var s = samples[i], delta = time - s.t;
      if (s.sequence < stroke.start.sequence || delta > maxDistance) break;
      if (s.sequence === stroke.start.sequence && !s.contact && delta >= 0) break;
      if (s.sequence === stroke.start.sequence && s.contact && Math.abs(delta) <= distance) {
        best = s;
        distance = Math.abs(delta);
      }
    }
    return best;
  }

  var contacts = new Map(), owned = [], recentDOM = [], ignoredPointers = new Set();
  var controlDown = null, controlClicks = [], tapSlop = 8, maxTapDuration = 550;
  function status(text) { if (window.mnInkNativeStatus) window.mnInkNativeStatus(text); }
  function xy(sample) { return sample.pos && window.mnInkNativeXY && window.mnInkNativeXY(sample.pos); }
  function controlAt(sample) {
    var p = xy(sample);
    return !sample.eraser && p && window.mnInkNativeControl && window.mnInkNativeControl(p);
  }
  function near(p, q) { return p && q && Math.hypot(p.x - q.x, p.y - q.y) <= tapSlop; }
  function closeTo(sample, e) {
    var p = xy(sample);
    return !p || !Number.isFinite(e.clientX) || Math.hypot(p.x - e.clientX, p.y - e.clientY) < 18;
  }
  function forget(c) {
    clearTimeout(c.timer);
    clearTimeout(c.expiry);
    if (c.previewValue != null && c.control.value === c.previewValue) c.control.mnInkPreview(c.initialValue);
    contacts.delete(c.down.sequence);
  }
  function finish(c, cancel) {
    if (c.started) {
      window.mnInkNativeEvent(cancel ? 'cancel' : 'up', c.lastPoint, c.lastSample, c.down.sequence);
      status(cancel ? 'contact cancelled' : 'captured');
    }
    forget(c);
  }
  function checkStart(sample) {
    return window.mnInkNativeCheck ? window.mnInkNativeCheck(sample.pos, sample.eraser) : 'unavailable';
  }
  function changedTarget(c) {
    return c.control ? (controlAt(c.down) !== c.control && 'toolbar changed') : checkStart(c.down);
  }
  function requestHit(c, id, pos) {
    c.hitID = id;
    c.expiry = setTimeout(function () {
      status('target check expired'); forget(c); playContacts();
    }, 1500);
    window.mnInkNativeRequest(id, pos);
  }
  function takeOwnership(c) {
    usedSequence = Math.max(usedSequence, c.down.sequence);
    owned.push(c);
    if (owned.length > 12) owned.shift();
  }
  function playContacts() {
    // Keep short dots in order when more than one hit-test is in flight.
    for (var c of contacts.values()) {
      if (!c.allowed) break;
      if (c.control) {
        var p = xy(c.lastSample);
        if (changedTarget(c) || controlAt(c.lastSample) !== c.control) { forget(c); continue; }
        if (!c.ended) {
          if (c.range) {
            if (c.previewValue == null) c.initialValue = c.control.value;
            c.control.mnInkPreview(c.control.mnInkValueAt(p.x));
            c.previewValue = c.control.value;
          }
          break;
        }
        // Both ends must hit this WebView in the native view hierarchy. The
        // paired helper sends positions only during contact, never in hover.
        if (!c.liftAllowed) {
          if (!c.hitID) requestHit(c, -c.down.sequence, c.lastSample.pos);
          break;
        }
        forget(c);
        takeOwnership(c);
        if (c.range) {
          var before = c.control.value;
          c.control.mnInkPreview(c.control.mnInkValueAt(p.x));
          if (c.control.value !== before) {
            c.control.dispatchEvent(new Event('input', { bubbles: true }));
            c.control.dispatchEvent(new Event('change', { bubbles: true }));
          }
        } else {
          activatedControl = c.control;
          try { c.control.click(); } finally { activatedControl = null; }
        }
        continue;
      }
      if (!c.started) {
        var reason = checkStart(c.down);
        if (reason) { status(reason); forget(c); continue; }
        c.started = true;
        takeOwnership(c);
      }
      var packets = c.buffer;
      c.buffer = [];
      for (var i = 0; i < packets.length; i++) {
        var sample = packets[i], p = xy(sample);
        if (!sample.contact || !p || !window.mnInkNativeInside(p)) {
          finish(c, false);
          break;
        }
        c.lastSample = sample; c.lastPoint = p;
        window.mnInkNativeEvent(sample === c.down ? 'down' : 'move', p, sample, c.down.sequence);
      }
      if (contacts.has(c.down.sequence)) break;
    }
  }
  function positionPacket(s) {
    if (s.phase === 'down' && s.contact) {
      // A driver can lose up on a rapid inversion. An unterminated preceding
      // contact cannot contribute points to the next stroke.
      for (var previous of contacts.values()) if (!previous.ended) finish(previous, true);
      if (!window.mnInkNativeCheck || s.sequence <= usedSequence) return;
      if (!s.pos) { status('no window position'); return; }
      var paired = recentDOM.find(function (d) {
        return !d.claimed && Math.abs(epoch(d.event) - s.t) <= downTolerance && closeTo(s, d.event);
      });
      if (paired) { paired.claimed = true; return; }
      var control = controlAt(s);
      var reason = !control && checkStart(s);
      if (reason) { status(reason); return; }
      var c = { down: s, buffer: [s], started: false, ended: false, control: control,
        range: control && control.type === 'range', lastSample: s, startPoint: xy(s) };
      contacts.set(s.sequence, c);
      c.timer = setTimeout(function () {
        if (!contacts.has(s.sequence)) return;
        var reason = changedTarget(c);
        if (reason) { status(reason); forget(c); playContacts(); return; }
        status('checking pen target');
        requestHit(c, s.sequence, s.pos);
      }, maxWait);
    } else {
      var c = contacts.get(s.sequence);
      if (!c || c.ended || (s.phase !== 'move' && s.phase !== 'up')) return;
      if (c.control) {
        var badPoint = (s.contact || s.pos) && (controlAt(s) !== c.control || (!c.range && !near(c.startPoint, xy(s))));
        if (s.eraser || s.t < c.down.t || (!c.range && s.t - c.down.t > maxTapDuration) ||
            (s.phase === 'move') !== s.contact || badPoint) {
          forget(c);
        } else if (s.phase === 'up') {
          if (s.pos) c.lastSample = s;
          c.upTime = s.t;
          c.ended = true;
          if (controlClicks.some(function (click) { return matchesControlClick(c, click); })) forget(c);
        } else c.lastSample = s;
      } else {
        c.buffer.push(s);
        if (!s.contact || !s.pos) c.ended = true;
      }
    }
    playContacts();
  }
  window.mnTabletNativeHit = function (result) {
    var c = result && contacts.get(Math.abs(result.id));
    if (!c || c.hitID !== result.id) return;
    clearTimeout(c.expiry);
    c.hitID = null;
    if (result.ok && result.id < 0) c.liftAllowed = true;
    else if (result.ok) c.allowed = true;
    else { status(result.reason || 'over a native control'); forget(c); }
    playContacts();
  };
  function claimDOM(sample) {
    var c = contacts.get(sample.sequence);
    if (c && !c.started) forget(c);
    usedSequence = Math.max(usedSequence, sample.sequence);
  }
  function rememberDOM(event, claimed) {
    var dom = { event: event, claimed: claimed };
    recentDOM.push(dom);
    if (recentDOM.length > 12) recentDOM.shift();
    return dom;
  }
  function primaryActivation(e) {
    return e.isTrusted && e.button === 0 && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
  }
  document.addEventListener('pointerdown', function (e) {
    if (!primaryActivation(e) || e.isPrimary === false) return;
    controlDown = { x: e.clientX, y: e.clientY, t: epoch(e) };
    var control = window.mnInkNativeControl && window.mnInkNativeControl(controlDown);
    if (!control) return;
    var s = matchingDown(controlDown.t, e.pointerType);
    var claimed = !!(s && closeTo(s, e));
    if (control.type === 'range') {
      // The range's default action begins on press. A delayed echo of a
      // completed native drag must not move the thumb back to the start.
      if (!claimed && owned.some(function (c) {
        return c.control === control && near(c.startPoint, controlDown) && controlDown.t >= c.down.t - downTolerance &&
          controlDown.t <= c.upTime;
      })) {
        e.preventDefault(); e.stopImmediatePropagation(); return;
      }
      for (var c of contacts.values()) if (c.control === control) forget(c);
    }
    if (claimed) claimDOM(s);
    rememberDOM(e, claimed);
  }, true);
  document.addEventListener('input', function (e) {
    if (!e.isTrusted) return;
    for (var c of contacts.values()) if (c.range && c.control === e.target) {
      c.previewValue = null;
      forget(c);
    }
  }, true);
  function matchesControlClick(c, click) {
    return click.t >= c.down.t - 2 && Math.abs(click.t - c.upTime) <= downTolerance &&
      near(xy(c.lastSample), click) && (!click.down || (click.down.t >= c.down.t - downTolerance &&
      click.down.t <= c.upTime + 2));
  }
  document.addEventListener('click', function (e) {
    // Keyboard / accessibility activation and our own button.click() pass
    // through. Compare physical timestamps so delivery order can vary.
    if (!primaryActivation(e) || !e.detail) return;
    var click = { x: e.clientX, y: e.clientY, t: epoch(e) };
    if (controlDown && click.t >= controlDown.t && click.t - controlDown.t <= maxTapDuration &&
        near(controlDown, click)) click.down = controlDown;
    controlDown = null;
    if (owned.some(function (c) { return c.control && matchesControlClick(c, click); })) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (!window.mnInkNativeControl || !window.mnInkNativeControl(click)) return;
    controlClicks.push(click);
    if (controlClicks.length > 12) controlClicks.shift();
    for (var c of contacts.values()) {
      if (c.control && c.ended && matchesControlClick(c, click)) forget(c);
    }
    playContacts();
  }, true);
  function duplicateDOM(e, t) {
    var id = e.pointerType + ':' + e.pointerId;
    if (e.type !== 'pointerdown') {
      if (!ignoredPointers.has(id)) return false;
      if (e.type === 'pointerup' || e.type === 'pointercancel') ignoredPointers.delete(id);
      return true;
    }
    ignoredPointers.delete(id);
    if (e.pointerType === 'touch' && !e.isPrimary) return false;
    // A new tip-down can land almost exactly on the preceding dot. Its own
    // unclaimed native contact takes precedence over suppressing an old echo.
    var newer = matchingDown(t, e.pointerType);
    if (newer && closeTo(newer, e)) return false;
    var duplicate = owned.some(function (c) {
      if (Math.abs(t - c.down.t) <= downTolerance && closeTo(c.down, e)) return true;
      return e.pointerType === 'pen' && contacts.has(c.down.sequence) && c.lastSample &&
        Math.abs(t - c.lastSample.t) <= moveTolerance && closeTo(c.lastSample, e);
    });
    if (duplicate) ignoredPointers.add(id);
    return duplicate;
  }

  window.mnTabletSampleForEvent = function (event) {
    if (!stroke || stroke.pointer !== event.pointerId || stroke.kind !== event.pointerType) return null;
    if (event.type === 'pointerdown') return stroke.start;
    var time = epoch(event);
    if (!stroke.start && stroke.kind === 'pen' && event.type === 'pointermove' && event.buttons) {
      var latest = freshContact(time);
      if (latest && latest.t >= stroke.time - downTolerance && closeTo(latest, event)) {
        stroke.start = latest;
        stroke.dom.claimed = true;
        claimDOM(latest);
      }
    }
    return contactAt(time, moveTolerance);
  };
  window.mnTabletContactAtEvent = function (event) {
    return !!(stroke && stroke.pointer === event.pointerId && stroke.kind === event.pointerType &&
      contactAt(epoch(event), 8));
  };

  function drain(force) {
    clearTimeout(deliveryTimer);
    while (pending.length) {
      var item = pending[0], e = item.event, t = epoch(e);
      if (duplicateDOM(e, t)) { pending.shift(); continue; }
      var canWait = !force && state === 'connected' && performance.now() < item.deadline;
      if (e.type === 'pointerdown') {
        var start = matchingDown(t, e.pointerType);
        if (!start && canWait) break;
        if (start && !closeTo(start, e)) start = null;
        if (start) claimDOM(start);
        var dom = rememberDOM(e, !!start);
        stroke = { pointer: e.pointerId, kind: e.pointerType, time: t, start: start, dom: dom };
      } else if (e.type === 'pointermove' && stroke && stroke.start &&
                 canWait && !contactAt(t, 4)) {
        // Let a pressure packet travelling on the socket catch up to this DOM move.
        break;
      }
      pending.shift();
      try { item.deliver(); }
      finally {
        if (e.type === 'pointerup' || e.type === 'pointercancel') stroke = null;
      }
    }
    if (pending.length) deliveryTimer = setTimeout(function () { drain(false); },
      Math.max(0, Math.ceil(pending[0].deadline - performance.now())));
  }

  window.mnTabletDispatchEvent = function (event, deliver) {
    // A Catalyst drawing view can call the same physical input a pen, touch,
    // or mouse. A second finger must never take ownership of a tablet contact.
    if (state !== 'connected' || !monitoring ||
        (event.pointerType === 'touch' && (!event.isPrimary || (stroke && stroke.pointer !== event.pointerId)))) {
      deliver(); return;
    }
    if (duplicateDOM(event, epoch(event))) return;
    if (event.type !== 'pointerdown' && stroke && event.pointerId !== stroke.pointer) { deliver(); return; }
    if (event.type === 'pointermove' && !stroke && !pending.length) { deliver(); return; }
    pending.push({event: event, deliver: deliver, deadline: performance.now() + maxWait});
    drain(false);
  };
  window.mnTabletFlushEvents = function () { drain(true); };

  function reset(discardPending) {
    clearTimeout(deliveryTimer);
    for (var c of contacts.values()) {
      // A quick dot may already be up while we await its hit-test.
      if (discardPending || !c.ended) finish(c, true);
    }
    if (discardPending) { owned = []; recentDOM = []; controlClicks = []; controlDown = null; ignoredPointers.clear(); }
    // A proximity exit can arrive after WebKit already enqueued the *next*
    // tip's down. Finish only the old gesture against its old samples.
    var nextDown = pending.findIndex(function (item) { return item.event.type === 'pointerdown'; });
    var nextGesture = !discardPending && nextDown >= 0 ? pending.splice(nextDown) : [];
    var lifted = !!(stroke && stroke.start && samples.some(function (s) {
      return s.sequence === stroke.start.sequence && s.phase === 'up';
    }));
    if (!discardPending && (lifted || !stroke || !stroke.start ||
        pending.some(function (item) { return item.event.type === 'pointerup'; }))) drain(true);
    pending.length = 0;
    samples.length = 0;
    usedSequence = sequence;
    stroke = null;
    if (window.mnTabletCancelContact) window.mnTabletCancelContact(!discardPending && lifted);
    // A hidden page discards queued gestures. Switching from the tablet to an
    // actual mouse still delivers the new mouse's first click.
    if (nextGesture.length) { pending = nextGesture; drain(false); }
  }

  function connect() {
    if (socket || document.hidden) return;
    state = 'connecting';
    monitoring = true;
    permissionGranted = null;
    var peer = new WebSocket('ws://127.0.0.1:' + config.port);
    socket = peer;
    peer.onopen = function () { peer.send(JSON.stringify({token: config.token})); };
    peer.onmessage = function (event) {
      if (socket !== peer) return;
      if (typeof event.data !== 'string' || event.data.length > frameLimit) { peer.close(); return; }
      var data;
      try { data = JSON.parse(event.data); } catch (_) { return; }
      if (typeof data.monitoring === 'boolean') {
        monitoring = data.monitoring;
        permissionGranted = typeof data.inputMonitoringGranted === 'boolean' ? data.inputMonitoringGranted : null;
        if (!monitoring) reset(true);
        if ((state === 'connected' || data.ready === true) && window.mnInkTabletListening)
          window.mnInkTabletListening(monitoring, permissionGranted);
      }
      if (data.ready === true) {
        state = 'connected'; retryDelay = 500;
        setPreviewCapability(data.penPreview === true && data.mapTransfer === true);
        setCopyCapability(data.nativeHandwriting === true);
        setMapCapability(data.mapTransfer === true, data.nativeErase, data.nativeDelta,
          data.nativePatch && data.canonicalLimit, data.nativeCompare, data.host);
        return;
      }
      if (state !== 'connected') return;
      if (data.host) {
        setMapCapability(streamAvailable, eraseAvailable, deltaAvailable, canonicalLimit, compareAvailable, data.host);
        return;
      }
      if (data.penPreview) { receivePreview(data.penPreview); return; }
      if (data.mapTransfer) { receiveMapReply(data.mapTransfer); return; }
      if (data.nativeHandwritingResult) {
        if (copyRequest && copyRequest.sent) finishCopy(data.nativeHandwritingResult);
        return;
      }
      if (data.reset === true) { reset(false); return; }
      if (!Number.isFinite(data.t) || Math.abs(Date.now() - data.t) > 1500 ||
          typeof data.contact !== 'boolean' || typeof data.eraser !== 'boolean' ||
          !Number.isFinite(data.pressure) || data.pressure < 0 || data.pressure > 1) return;
      if (!Number.isFinite(data.tiltX) || Math.abs(data.tiltX) > 90 ||
          !Number.isFinite(data.tiltY) || Math.abs(data.tiltY) > 90) {
        // Older helpers send pressure only. A missing or malformed angle
        // must not turn an otherwise valid sample into a vertical pen.
        delete data.tiltX;
        delete data.tiltY;
      }
      if (data.phase === 'down') sequence++;
      data.sequence = sequence;
      packetCount++;
      lastPacket = data;
      samples.push(data);
      if (samples.length > 160) samples.splice(0, 32);
      // A down can reach the socket after the short preview deadline. Bind it
      // to that same live DOM down, even after fallback drawing has started.
      // Never use a hover, a previous stroke, or an arbitrary midstroke move.
      if (data.phase === 'down' && stroke && !stroke.start &&
          data.contact && data.sequence > usedSequence && Math.abs(data.t - stroke.time) <= downTolerance && closeTo(data, stroke.dom.event)) {
        stroke.start = data;
        stroke.dom.claimed = true;
        claimDOM(data);
      }
      drain(false);
      if (monitoring) positionPacket(data);
    };
    peer.onerror = function () { peer.close(); };
    peer.onclose = function () {
      if (socket !== peer) return;
      socket = null;
      state = 'offline';
      setPreviewCapability(false);
      setCopyCapability(false);
      setMapCapability(false);
      reset(true);
      if (!document.hidden) {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(connect, retryDelay);
        retryDelay = Math.min(5000, retryDelay * 2);
      }
    };
  }

  function suspend() {
    clearTimeout(retryTimer);
    var peer = socket;
    socket = null;
    state = 'offline';
    setPreviewCapability(false);
    setCopyCapability(false);
    setMapCapability(false);
    if (peer) peer.close();
    reset(true);
  }
  window.addEventListener('pagehide', suspend);
  window.addEventListener('blur', function () { reset(true); });
  window.addEventListener('pageshow', connect);
  document.addEventListener('visibilitychange', function () { if (document.hidden) suspend(); else connect(); });
  connect();
})();
