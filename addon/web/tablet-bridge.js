// The drawing view supplies geometry. The optional paired helper supplies only
// tablet attributes discarded by macOS WebKit. Match the two by event time.
(function () {
  'use strict';
  var config = /*@@TABLET_PAIRING@@*/ null;
  // The host supplies its actual OS. Catalyst and iPad can advertise the same browser UA.
  var macHost = /*@@TABLET_HOST@@*/ true;
  if (!config || !macHost || typeof WebSocket === 'undefined') return;

  var socket, retryTimer, deliveryTimer, state = 'offline', monitoring = true;
  var samples = [], pending = [], stroke = null, sequence = 0, usedSequence = 0;
  var maxWait = 20, downTolerance = 45, moveTolerance = 55;
  var retryDelay = 500;
  window.mnTabletBridgeState = function () {
    return state === 'connected' && !monitoring ? 'needs Input Monitoring' : state;
  };

  function epoch(event) {
    // WebKit uses a DOMHighResTimeStamp relative to this page's time origin.
    return event.timeStamp > 1e12 ? event.timeStamp : performance.timeOrigin + event.timeStamp;
  }

  function matchingDown(time) {
    var best = null, distance = downTolerance;
    for (var i = samples.length - 1; i >= 0; i--) {
      var s = samples[i], delta = time - s.t;
      if (delta > downTolerance) break;
      if (s.phase === 'down' && s.contact && s.sequence > usedSequence && Math.abs(delta) <= distance) {
        best = s;
        distance = Math.abs(delta);
      }
    }
    return best;
  }

  function contactAt(time, maxDistance) {
    if (!stroke || !stroke.start) return null;
    var best = null, distance = maxDistance;
    for (var i = samples.length - 1; i >= 0; i--) {
      var s = samples[i], delta = time - s.t;
      if (s.sequence < stroke.start.sequence || delta > maxDistance) break;
      if (s.sequence === stroke.start.sequence && s.contact && Math.abs(delta) <= distance) {
        best = s;
        distance = Math.abs(delta);
      }
    }
    return best;
  }

  window.mnTabletSampleForEvent = function (event) {
    if (!stroke || stroke.pointer !== event.pointerId || event.pointerType !== 'mouse') return null;
    if (event.type === 'pointerdown') return stroke.start;
    return contactAt(epoch(event), moveTolerance);
  };

  function drain(force) {
    clearTimeout(deliveryTimer);
    while (pending.length) {
      var item = pending[0], e = item.event, t = epoch(e);
      var canWait = !force && state === 'connected' && performance.now() < item.deadline;
      if (e.type === 'pointerdown') {
        var start = matchingDown(t);
        if (!start && canWait) break;
        if (start) usedSequence = start.sequence;
        stroke = { pointer: e.pointerId, start: start };
      } else if (e.type === 'pointermove' && stroke && stroke.start && e.buttons &&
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
    if (state !== 'connected' || !monitoring || event.pointerType !== 'mouse') { deliver(); return; }
    if (event.type === 'pointermove' && !stroke && !pending.length) { deliver(); return; }
    pending.push({event: event, deliver: deliver, deadline: performance.now() + maxWait});
    drain(false);
  };

  function reset(discardPending) {
    clearTimeout(deliveryTimer);
    // A proximity exit can arrive after WebKit already enqueued the *next*
    // tip's down. Finish only the old gesture against its old samples.
    var nextDown = pending.findIndex(function (item) { return item.event.type === 'pointerdown'; });
    var nextGesture = !discardPending && nextDown >= 0 ? pending.splice(nextDown) : [];
    if (!discardPending && (!stroke || !stroke.start ||
        pending.some(function (item) { return item.event.type === 'pointerup'; }))) drain(true);
    pending.length = 0;
    samples.length = 0;
    usedSequence = sequence;
    stroke = null;
    if (window.mnTabletCancelContact) window.mnTabletCancelContact();
    // A hidden page discards queued gestures. Switching from the tablet to an
    // actual mouse still delivers the new mouse's first click.
    if (nextGesture.length) { pending = nextGesture; drain(false); }
  }

  function connect() {
    if (socket || document.hidden) return;
    state = 'connecting';
    var peer = new WebSocket('ws://127.0.0.1:' + config.port);
    socket = peer;
    peer.onopen = function () { peer.send(JSON.stringify({token: config.token})); };
    peer.onmessage = function (event) {
      if (socket !== peer) return;
      var data;
      try { data = JSON.parse(event.data); } catch (_) { return; }
      if (typeof data.monitoring === 'boolean') monitoring = data.monitoring;
      if (data.ready === true) { state = 'connected'; retryDelay = 500; return; }
      if (state !== 'connected') return;
      if (data.reset === true) { reset(false); return; }
      if (!Number.isFinite(data.t) || Math.abs(Date.now() - data.t) > 1500 ||
          typeof data.contact !== 'boolean' || typeof data.eraser !== 'boolean' ||
          !Number.isFinite(data.pressure) || data.pressure < 0 || data.pressure > 1) return;
      if (data.phase === 'down') sequence++;
      data.sequence = sequence;
      samples.push(data);
      if (samples.length > 160) samples.splice(0, 32);
      drain(false);
    };
    peer.onerror = function () { peer.close(); };
    peer.onclose = function () {
      if (socket !== peer) return;
      socket = null;
      state = 'offline';
      reset(false);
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
  window.addEventListener('pageshow', connect);
  document.addEventListener('visibilitychange', function () { if (document.hidden) suspend(); else connect(); });
  connect();
})();
