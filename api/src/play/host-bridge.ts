/**
 * Host bridge, injected into the build's index.html by the Worker.
 *
 * Contract with the Godot addon (afterplay_transport_web.gd), all via JavaScriptBridge:
 *   afterplayHost.now()                         session clock, seconds since the session clock origin
 *   afterplayHost.playtestId                    from the URL
 *   afterplayHost.onSession(cb)                 cb(jsonString {sessionId, testerLabel, t}) once the API session exists
 *   afterplayHost.sendBatch(n, json, cb, final) POSTs a batch; cb(n, httpStatus) with 0 for a network error
 *   afterplayHost.onPageHide(cb)                cb() on pagehide; the game flushes synchronously
 *   afterplayHost.endSession(reason)            the game ended the session (quit / window closed)
 *
 * Two modes:
 * - Standalone (/play/:id/ opened directly, Day 2): the bridge creates the API session itself
 *   and calls /end on pagehide or endSession.
 * - Embedded (Day 3 player page, iframe src ends in #embed&t0=<epoch ms>): the parent page owns
 *   the session, the consent and the audio. It posts {type:'afterplay:session', sessionId,
 *   uploadToken, testerLabel} to this frame; only messages from window.parent on an allowed
 *   origin (WEB_ORIGINS) are accepted. t0 is the parent's session-clock origin as a Unix epoch,
 *   so now() here equals the page's clock and audio chunk times line up with events.
 *   endSession() is forwarded to the parent ({type:'afterplay:ended'}), which flushes its last
 *   audio chunk and then calls /end. This frame never calls /end in embedded mode.
 * The upload token stays in JS: the game never sees it, because the bridge does the fetches.
 */

const BRIDGE_JS = `
(function () {
  'use strict';
  var cfg = window.__AFTERPLAY__;
  var session = null;
  var sessionCbs = [];
  var pageHideCbs = [];
  var ended = false;

  var embed = parseEmbed();
  var origin = embed ? embed.t0 - performance.timeOrigin : performance.now();

  function parseEmbed() {
    if (window.parent === window || !cfg.webOrigins.length) return null;
    var m = /^#embed&t0=([0-9]+(?:\\.[0-9]+)?)$/.exec(location.hash);
    return m ? { t0: Number(m[1]) } : null;
  }

  function now() { return Math.max(0, (performance.now() - origin) / 1000); }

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

  function setSession(s) {
    if (session) return;
    session = s;
    console.info('[afterplay] session ' + s.sessionId + ' (' + s.testerLabel + ')' + (embed ? ' from the player page' : ''));
    sessionCbs.forEach(function (cb) { call(cb, [sessionJson()]); });
  }

  function toParent(message) {
    // Not secret (no token), but still only addressed to the allowed origins.
    cfg.webOrigins.forEach(function (o) {
      try { window.parent.postMessage(message, o); } catch (e) { /* unreachable origin */ }
    });
  }

  function startSession(attempt) {
    post('/sessions', JSON.stringify({ playtestId: cfg.playtestId, consentAudio: false }))
      .then(function (r) {
        if (!r.ok) { var err = new Error('HTTP ' + r.status); err.status = r.status; throw err; }
        return r.json();
      })
      .then(setSession)
      .catch(function (e) {
        if (e.status === 404) { console.warn('[afterplay] unknown playtest; telemetry off'); return; }
        var delay = Math.min(30000, 1000 * Math.pow(2, attempt));
        console.warn('[afterplay] session start failed (' + e.message + '), retry in ' + delay / 1000 + 's');
        setTimeout(function () { startSession(attempt + 1); }, delay);
      });
  }

  function endStandalone(reason) {
    if (ended || !session) return;
    ended = true;
    post('/sessions/' + session.sessionId + '/end', JSON.stringify({ reason: reason }), true)
      .catch(function () {});
  }

  window.afterplayHost = {
    version: 2,
    embedded: !!embed,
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
    onPageHide: function (cb) { pageHideCbs.push(cb); },
    endSession: function (reason) {
      var why = String(reason || 'game_end').slice(0, 64);
      if (embed) {
        if (ended) return;
        ended = true;
        toParent({ type: 'afterplay:ended', reason: why });
      } else {
        endStandalone(why);
      }
    }
  };

  window.addEventListener('pagehide', function () {
    pageHideCbs.forEach(function (cb) { call(cb, []); });
    if (!embed) endStandalone('pagehide');
  });

  if (embed) {
    window.addEventListener('message', function (e) {
      if (e.source !== window.parent || cfg.webOrigins.indexOf(e.origin) === -1) return;
      var d = e.data;
      if (!d || d.type !== 'afterplay:session' || typeof d.sessionId !== 'string'
          || typeof d.uploadToken !== 'string' || !/^ses_[0-9A-HJKMNP-TV-Z]{26}$/.test(d.sessionId)) return;
      setSession({ sessionId: d.sessionId, uploadToken: d.uploadToken, testerLabel: String(d.testerLabel || '') });
    });
    toParent({ type: 'afterplay:hello' });
  } else {
    startSession(0);
  }
})();
`;

/**
 * The tags to prepend to <head>. playtestId is validated as pt_<ULID> and origins are
 * filtered to plain scheme://host[:port], so JSON-inlining them is safe.
 */
export function hostBridgeTags(playtestId: string, webOrigins: string[]): string {
  const cfg = JSON.stringify({ playtestId, api: '/v1', webOrigins }).replace(/</g, '\\u003c');
  return `<script>window.__AFTERPLAY__=${cfg};</script><script>${BRIDGE_JS}</script>`;
}
