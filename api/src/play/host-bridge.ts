/**
 * Day 2 host bridge, injected into the build's index.html by the Worker. The real player page
 * (consent, mic, MediaRecorder) replaces it on Day 3.
 *
 * Contract with the Godot addon (afterplay_transport_web.gd), all via JavaScriptBridge:
 *   afterplayHost.now()                         session clock, seconds since this script ran
 *   afterplayHost.playtestId                    from the URL
 *   afterplayHost.onSession(cb)                 cb(jsonString {sessionId, testerLabel, t}) once the API session exists
 *   afterplayHost.sendBatch(n, json, cb, final) POSTs a batch; cb(n, httpStatus) with 0 for a network error
 *   afterplayHost.onPageHide(cb)                cb() on pagehide, before /end is sent; the game flushes synchronously
 * The upload token stays in this page: the game never needs it, because the host does the fetches.
 */

const BRIDGE_JS = `
(function () {
  'use strict';
  var cfg = window.__AFTERPLAY__;
  var origin = performance.now();
  var session = null;
  var sessionCbs = [];
  var pageHideCbs = [];
  var ended = false;

  function now() { return (performance.now() - origin) / 1000; }

  function post(path, body, keepalive) {
    var headers = { 'Content-Type': 'application/json' };
    if (session) headers['Authorization'] = 'Bearer ' + session.uploadToken;
    return fetch(cfg.api + path, {
      method: 'POST', headers: headers, body: body, keepalive: !!keepalive,
      credentials: 'omit', cache: 'no-store'
    });
  }

  function sessionJson() {
    return JSON.stringify({ sessionId: session.sessionId, testerLabel: session.testerLabel, t: now() });
  }

  function call(cb, args) {
    try { cb.apply(null, args); } catch (e) { console.warn('[afterplay] game callback failed', e); }
  }

  function startSession(attempt) {
    post('/sessions', JSON.stringify({ playtestId: cfg.playtestId, consentAudio: false }))
      .then(function (r) {
        if (!r.ok) { var err = new Error('HTTP ' + r.status); err.status = r.status; throw err; }
        return r.json();
      })
      .then(function (s) {
        session = s;
        console.info('[afterplay] session ' + s.sessionId + ' (' + s.testerLabel + ')');
        sessionCbs.forEach(function (cb) { call(cb, [sessionJson()]); });
      })
      .catch(function (e) {
        if (e.status === 404) { console.warn('[afterplay] unknown playtest; telemetry off'); return; }
        var delay = Math.min(30000, 1000 * Math.pow(2, attempt));
        console.warn('[afterplay] session start failed (' + e.message + '), retry in ' + delay / 1000 + 's');
        setTimeout(function () { startSession(attempt + 1); }, delay);
      });
  }

  window.afterplayHost = {
    version: 1,
    playtestId: cfg.playtestId,
    now: now,
    onSession: function (cb) {
      sessionCbs.push(cb);
      if (session) call(cb, [sessionJson()]);
    },
    sendBatch: function (batchNumber, json, cb, final) {
      if (!session) { if (cb) call(cb, [batchNumber, 0]); return; }
      post('/sessions/' + session.sessionId + '/events', json, !!final)
        .then(function (r) { if (cb) call(cb, [batchNumber, r.status]); })
        .catch(function () { if (cb) call(cb, [batchNumber, 0]); });
    },
    onPageHide: function (cb) { pageHideCbs.push(cb); }
  };

  window.addEventListener('pagehide', function () {
    if (ended || !session) return;
    ended = true;
    pageHideCbs.forEach(function (cb) { call(cb, []); });
    post('/sessions/' + session.sessionId + '/end', JSON.stringify({ reason: 'pagehide' }), true)
      .catch(function () {});
  });

  startSession(0);
})();
`;

/** The tags to prepend to <head>. playtestId is validated as pt_<ULID>, so it is safe to inline. */
export function hostBridgeTags(playtestId: string): string {
  const cfg = JSON.stringify({ playtestId, api: '/v1' });
  return `<script>window.__AFTERPLAY__=${cfg};</script><script>${BRIDGE_JS}</script>`;
}
