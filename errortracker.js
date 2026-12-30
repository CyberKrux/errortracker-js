/*!
 * errortracker browser SDK v1.0.0. Sends uncaught errors and rejected promises
 * to errortracker. No dependencies, no build step. Works as a <script> tag
 * (window.ErrorTracker), with require() and with bundlers.
 *
 * Rules every errortracker SDK follows:
 *  - never break or slow the host page: everything is wrapped, sends are async and capped;
 *  - mask secrets before sending (the server masks again);
 *  - same JSON event format (v1) as every other SDK.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ErrorTracker = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '1.0.0';
  var MASK = '[MASKED]';
  var SENSITIVE_KEY = /pass(word|wd)?|secret|token|api[_-]?key|access[_-]?key|private|auth|cookie|session|csrf|xsrf|card|cvv|cvc|iban|ssn|signature/i;
  var SECRET_PATTERNS = [
    /\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{10,}\b/g,
    /\bAKIA[0-9A-Z]{16}\b/g,
    /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
    /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
    /\bsk-[A-Za-z0-9_-]{20,}\b/g,
    /\bAIza[0-9A-Za-z_-]{35}\b/g,
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    /(Bearer )[A-Za-z0-9._~+\/=-]{8,}/gi,
    /(:\/\/)[^:\/\s@]+:[^@\s\/]+@/g
  ];
  var MAX_PER_MINUTE = 30;   // per page; a render loop must not flood anyone
  var DEDUPE_MS = 5000;      // the same error twice within 5s is sent once

  var cfg = null;
  var state = { user: null, tags: {}, sentAt: [], last: {}, sending: false, installed: false };

  function now() { return Date.now(); }

  function scrubText(s) {
    s = String(s == null ? '' : s);
    for (var i = 0; i < SECRET_PATTERNS.length; i++) {
      s = s.replace(SECRET_PATTERNS[i], function (m, a) {
        // Keep the "Bearer " and "://" prefixes, mask the rest.
        return (/^bearer $/i.test(a || '') || a === '://') ? a + MASK : MASK;
      });
    }
    return s;
  }

  /** Masks secret-looking query values: ?token=abc -> ?token=[MASKED]. */
  function scrubUrl(u) {
    try {
      var url = new URL(u, location.href);
      url.searchParams.forEach(function (v, k) { if (SENSITIVE_KEY.test(k)) url.searchParams.set(k, MASK); });
      url.username = ''; url.password = '';
      return scrubText(url.toString());
    } catch (e) { return scrubText(u); }
  }

  /* ---------- Stack parsing (Chrome/Edge/Node "at" lines, Firefox/Safari "fn@file:line:col") ---------- */
  var CHROME = /^\s*at (?:(.+?) \()?((?:[a-z][\w+.-]*:\/\/|\/|[a-z]:\\|<anonymous>|native)[^)]*?|.*?):(\d+)(?::(\d+))?\)?\s*$/i;
  var GECKO = /^\s*(.*?)(?:\((.*?)\))?@?((?:[a-z][\w+.-]*:\/\/|\/)[^@]*?|\[native code\]):(\d+)(?::(\d+))?\s*$/i;

  function parseStack(stack) {
    var frames = [];
    if (!stack) return frames;
    var lines = String(stack).split('\n');
    for (var i = 0; i < lines.length && frames.length < 50; i++) {
      var l = lines[i], m;
      if ((m = CHROME.exec(l))) {
        frames.push(frame(m[2], m[3], m[4], m[1]));
      } else if (l.indexOf('@') > -1 && (m = GECKO.exec(l))) {
        frames.push(frame(m[3], m[4], m[5], m[1]));
      }
    }
    return frames; // innermost first, as the event format wants
  }

  function frame(file, line, col, fn) {
    file = String(file || '');
    var inApp = true;
    if (/node_modules|^chrome-extension:|^moz-extension:|^safari-extension:|^native$|<anonymous>/.test(file)) inApp = false;
    else {
      try { if (new URL(file, location.href).origin !== location.origin) inApp = false; } catch (e) { /* keep */ }
    }
    return {
      file: scrubUrl(file).slice(0, 500),
      line: parseInt(line, 10) || 0,
      column: parseInt(col, 10) || 0,
      function: String(fn || '').replace(/^async /, '').slice(0, 300) || '?',
      in_app: inApp
    };
  }

  function uuid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b);
    else for (var i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  /** Turns whatever was thrown into {type, message, stack}. */
  function toError(thing) {
    if (thing instanceof Error || (thing && typeof thing === 'object' && 'message' in thing && 'stack' in thing)) {
      return { type: thing.name || 'Error', message: String(thing.message || ''), stack: thing.stack || '' };
    }
    var msg;
    try { msg = typeof thing === 'string' ? thing : JSON.stringify(thing); } catch (e) { msg = String(thing); }
    return { type: 'Error', message: 'Non-error thrown: ' + String(msg).slice(0, 500), stack: '' };
  }

  function buildEvent(err, opts) {
    opts = opts || {};
    var frames = parseStack(err.stack);
    var ev = {
      v: 1,
      event_id: uuid(),
      timestamp: Math.floor(now() / 1000),
      platform: 'javascript',
      level: opts.level || 'error',
      exception: { type: String(err.type).slice(0, 190), message: scrubText(err.message).slice(0, 2000), stacktrace: frames },
      release: cfg.release || '',
      environment: cfg.environment || 'production',
      request: {
        url: scrubUrl(location.href),
        method: 'GET',
        headers: { 'User-Agent': navigator.userAgent, 'Referer': document.referrer ? scrubUrl(document.referrer) : '' }
      },
      tags: merge(state.tags, opts.tags),
      contexts: { browser: navigator.userAgent.slice(0, 200), language: navigator.language || '', viewport: (window.innerWidth || 0) + 'x' + (window.innerHeight || 0) },
      sdk: { name: 'errortracker-browser', version: VERSION }
    };
    if (opts.mechanism) ev.tags.mechanism = opts.mechanism;
    if (state.user) ev.user = { id: state.user };
    return ev;
  }

  function merge(a, b) {
    var o = {}, k;
    for (k in a) if (Object.prototype.hasOwnProperty.call(a, k)) o[k] = String(a[k]);
    for (k in (b || {})) if (Object.prototype.hasOwnProperty.call(b, k)) o[k] = String(b[k]);
    return o;
  }

  function allowed(ev) {
    var t = now();
    state.sentAt = state.sentAt.filter(function (x) { return t - x < 60000; });
    if (state.sentAt.length >= MAX_PER_MINUTE) return false;
    var top = ev.exception && ev.exception.stacktrace[0];
    var sig = ev.exception ? ev.exception.type + '|' + ev.exception.message + '|' + (top ? top.file + ':' + top.line : '') : ev.message;
    if (state.last[sig] && t - state.last[sig] < DEDUPE_MS) return false;
    state.last[sig] = t;
    state.sentAt.push(t);
    return true;
  }

  function ignored(ev) {
    var text = ev.exception ? ev.exception.type + ': ' + ev.exception.message : ev.message;
    // Browser noise that is never the app's fault.
    if (/^Script error\.?$/.test(ev.exception && ev.exception.message || '') && !ev.exception.stacktrace.length) return true;
    if (/ResizeObserver loop (limit exceeded|completed with undelivered notifications)/.test(text)) return true;
    var list = cfg.ignoreErrors || [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p instanceof RegExp ? p.test(text) : text.indexOf(String(p)) > -1) return true;
    }
    return false;
  }

  function send(ev) {
    if (!cfg || state.sending) return null;
    state.sending = true;
    try {
      if (Math.random() >= cfg.sampleRate || ignored(ev) || !allowed(ev)) return null;
      if (typeof cfg.beforeSend === 'function') {
        ev = cfg.beforeSend(ev);
        if (!ev) return null;
      }
      var body = JSON.stringify(ev);
      if (body.length > 190000) return null;
      // text/plain + key in the URL = a "simple" request: no CORS preflight round trip.
      var url = cfg.endpoint + (cfg.endpoint.indexOf('?') > -1 ? '&' : '?') + 'key=' + encodeURIComponent(cfg.key);
      if (typeof fetch === 'function') {
        fetch(url, { method: 'POST', body: body, keepalive: body.length < 60000, credentials: 'omit', mode: 'cors', headers: { 'Content-Type': 'text/plain;charset=UTF-8' } })
          .catch(function () { /* offline or blocked: drop it, never retry in a loop */ });
      } else if (navigator.sendBeacon) {
        navigator.sendBeacon(url, body);
      }
      return ev.event_id;
    } catch (e) {
      return null;
    } finally {
      state.sending = false;
    }
  }

  /* ---------- Global handlers ---------- */
  function onError(e) {
    try {
      var err = e.error ? toError(e.error) : { type: 'Error', message: e.message || 'Unknown error', stack: '' };
      if (!err.stack && e.filename) err.stack = '    at ' + (e.filename) + ':' + (e.lineno || 0) + ':' + (e.colno || 0);
      send(buildEvent(err, { mechanism: 'onerror' }));
    } catch (x) { /* never throw from here */ }
  }

  function onRejection(e) {
    try {
      var err = toError(e.reason);
      if (!(e.reason instanceof Error)) err.type = 'UnhandledRejection';
      send(buildEvent(err, { mechanism: 'unhandledrejection' }));
    } catch (x) { /* never throw from here */ }
  }

  var api = {
    VERSION: VERSION,

    /**
     * ErrorTracker.init({ key, endpoint, release?, environment?, user?, sampleRate?, ignoreErrors?, beforeSend? })
     */
    init: function (options) {
      try {
        options = options || {};
        if (!/^[a-f0-9]{32}$/.test(String(options.key || ''))) {
          if (typeof console !== 'undefined') console.warn('[errortracker] init: missing or bad project key, nothing will be sent.');
          return api;
        }
        cfg = {
          key: options.key,
          endpoint: options.endpoint || 'https://errortracker.dev/api/v1/events',
          release: options.release ? String(options.release) : '',
          environment: options.environment ? String(options.environment) : 'production',
          sampleRate: typeof options.sampleRate === 'number' ? Math.max(0, Math.min(1, options.sampleRate)) : 1,
          ignoreErrors: options.ignoreErrors || [],
          beforeSend: options.beforeSend
        };
        if (options.user) api.setUser(options.user);
        if (!state.installed && typeof window !== 'undefined' && window.addEventListener) {
          window.addEventListener('error', onError);
          window.addEventListener('unhandledrejection', onRejection);
          state.installed = true;
        }
      } catch (e) { /* never break the page */ }
      return api;
    },

    /** Report something you caught yourself. Returns the event id, or null if not sent. */
    captureException: function (error, opts) {
      try { return cfg ? send(buildEvent(toError(error), opts)) : null; } catch (e) { return null; }
    },

    /** Report a message without an exception, e.g. captureMessage('Payment widget failed to load', 'warning'). */
    captureMessage: function (message, level) {
      try {
        if (!cfg) return null;
        var ev = buildEvent({ type: 'Message', message: '', stack: '' }, { level: level || 'info' });
        ev.exception = null;
        ev.message = scrubText(message).slice(0, 2000);
        delete ev.exception;
        return send(ev);
      } catch (e) { return null; }
    },

    /** Counts affected users. Send an id, never an email or a name. */
    setUser: function (id) { state.user = id == null || id === '' ? null : String(id).slice(0, 190); },
    setTag: function (key, value) { if (key) state.tags[String(key).slice(0, 64)] = String(value).slice(0, 200); },

    /** Stop listening (tests, single-page apps tearing down). */
    close: function () {
      if (state.installed) {
        window.removeEventListener('error', onError);
        window.removeEventListener('unhandledrejection', onRejection);
        state.installed = false;
      }
      cfg = null;
    },

    // Exposed for tests and for the React adapter.
    _parseStack: parseStack,
    _scrubText: scrubText,
    _scrubUrl: scrubUrl
  };
  return api;
}));
