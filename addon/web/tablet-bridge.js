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
  function status(text) { if (window.mnInkNativeStatus) window.mnInkNativeStatus(text); }
  function xy(sample) { return sample.pos && window.mnInkNativeXY && window.mnInkNativeXY(sample.pos); }
  function closeTo(sample, e) {
    var p = xy(sample);
    return !p || !Number.isFinite(e.clientX) || Math.hypot(p.x - e.clientX, p.y - e.clientY) < 18;
  }
  function forget(c) {
    clearTimeout(c.timer);
    clearTimeout(c.expiry);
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
  function playContacts() {
    // Keep short dots in order when more than one hit-test is in flight.
    for (var c of contacts.values()) {
      if (!c.allowed) break;
      if (!c.started) {
        var reason = checkStart(c.down);
        if (reason) { status(reason); forget(c); continue; }
        c.started = true;
        usedSequence = Math.max(usedSequence, c.down.sequence);
        owned.push(c);
        if (owned.length > 12) owned.shift();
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
      var reason = checkStart(s);
      if (reason) { status(reason); return; }
      var c = { down: s, buffer: [s], started: false, ended: false };
      contacts.set(s.sequence, c);
      c.timer = setTimeout(function () {
        if (!contacts.has(s.sequence)) return;
        var reason = checkStart(s);
        if (reason) { status(reason); forget(c); playContacts(); return; }
        status('checking pen target');
        c.expiry = setTimeout(function () {
          status('target check expired'); forget(c); playContacts();
        }, 1500);
        window.mnInkNativeRequest(s.sequence, s.pos);
      }, maxWait);
    } else {
      var c = contacts.get(s.sequence);
      if (!c || c.ended || (s.phase !== 'move' && s.phase !== 'up')) return;
      c.buffer.push(s);
      if (!s.contact || !s.pos) c.ended = true;
    }
    playContacts();
  }
  window.mnTabletNativeHit = function (result) {
    var c = result && contacts.get(result.id);
    if (!c || c.allowed) return;
    clearTimeout(c.expiry);
    if (result.ok) c.allowed = true;
    else { status(result.reason || 'over a native control'); forget(c); }
    playContacts();
  };
  function claimDOM(sample) {
    var c = contacts.get(sample.sequence);
    if (c && !c.started) forget(c);
    usedSequence = Math.max(usedSequence, sample.sequence);
  }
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
        var dom = { event: e, claimed: !!start };
        recentDOM.push(dom);
        if (recentDOM.length > 12) recentDOM.shift();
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
    if (discardPending) { owned = []; recentDOM = []; ignoredPointers.clear(); }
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
      var data;
      try { data = JSON.parse(event.data); } catch (_) { return; }
      if (typeof data.monitoring === 'boolean') {
        monitoring = data.monitoring;
        permissionGranted = typeof data.inputMonitoringGranted === 'boolean' ? data.inputMonitoringGranted : null;
        if (!monitoring) reset(true);
      }
      if (data.ready === true) { state = 'connected'; retryDelay = 500; return; }
      if (state !== 'connected') return;
      if (data.reset === true) { reset(false); return; }
      if (!Number.isFinite(data.t) || Math.abs(Date.now() - data.t) > 1500 ||
          typeof data.contact !== 'boolean' || typeof data.eraser !== 'boolean' ||
          !Number.isFinite(data.pressure) || data.pressure < 0 || data.pressure > 1) return;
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
    if (peer) peer.close();
    reset(true);
  }
  window.addEventListener('pagehide', suspend);
  window.addEventListener('blur', function () { reset(true); });
  window.addEventListener('pageshow', connect);
  document.addEventListener('visibilitychange', function () { if (document.hidden) suspend(); else connect(); });
  connect();
})();
