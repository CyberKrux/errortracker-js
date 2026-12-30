/* Tests for the browser SDK. Run: node sdk/browser/test.js  (no dependencies)
   Fakes just enough of a browser: window, location, navigator, document, fetch. */
'use strict';
var assert = require('assert');

var listeners = {};
var sent = [];
global.location = new URL('https://shop.example.com/checkout/42?token=abc123&step=2');
global.window = {
  innerWidth: 1280, innerHeight: 800,
  addEventListener: function (t, f) { listeners[t] = f; },
  removeEventListener: function (t) { delete listeners[t]; }
};
Object.defineProperty(global, 'navigator', { value: { userAgent: 'TestAgent/1.0', language: 'en' }, configurable: true });
global.document = { referrer: '' };
global.fetch = function (url, opts) { sent.push({ url: url, opts: opts, body: JSON.parse(opts.body) }); return Promise.resolve({ ok: true }); };

var ET = require('./errortracker.js');
var KEY = '0123456789abcdef0123456789abcdef';

function test(name, fn) {
  sent.length = 0;
  try { fn(); console.log('ok   ' + name); } catch (e) { console.log('FAIL ' + name + '\n     ' + e.message); process.exitCode = 1; }
}

test('parses Chrome stacks, innermost first, marks vendor frames', function () {
  var f = ET._parseStack([
    "TypeError: Cannot read properties of undefined (reading 'price')",
    '    at CartLine (https://shop.example.com/assets/app.js:12:34)',
    '    at async loadCart (https://shop.example.com/assets/app.js:40:5)',
    '    at https://shop.example.com/node_modules/react-dom/index.js:100:7',
    '    at https://cdn.other.com/lib.js:1:2'
  ].join('\n'));
  assert.strictEqual(f.length, 4);
  assert.deepStrictEqual([f[0].function, f[0].line, f[0].column, f[0].in_app], ['CartLine', 12, 34, true]);
  assert.strictEqual(f[1].function, 'loadCart');
  assert.strictEqual(f[2].in_app, false, 'node_modules is not app code');
  assert.strictEqual(f[3].in_app, false, 'other origins are not app code');
});

test('parses Firefox/Safari stacks', function () {
  var f = ET._parseStack('CartLine@https://shop.example.com/assets/app.js:12:34\n@https://shop.example.com/assets/app.js:50:1');
  assert.strictEqual(f.length, 2);
  assert.deepStrictEqual([f[0].function, f[0].line, f[0].column], ['CartLine', 12, 34]);
  assert.strictEqual(f[1].function, '?');
});

test('masks secrets in text and URLs', function () {
  assert.strictEqual(ET._scrubText('key sk_live_abcdefghijklmnop failed'), 'key [MASKED] failed');
  assert.strictEqual(ET._scrubText('Authorization: Bearer abc.def.ghi123'), 'Authorization: Bearer [MASKED]');
  var u = ET._scrubUrl('https://shop.example.com/x?token=abc&page=2');
  assert.ok(u.indexOf('abc') === -1 && u.indexOf('page=2') > -1, u);
});

test('without init nothing is sent', function () {
  assert.strictEqual(ET.captureException(new Error('x')), null);
  assert.strictEqual(sent.length, 0);
});

test('bad key: warns, sends nothing', function () {
  var warn = console.warn; console.warn = function () {};
  ET.init({ key: 'nope' });
  console.warn = warn;
  assert.strictEqual(ET.captureException(new Error('x')), null);
});

test('captureException sends a v1 event as a simple request', function () {
  ET.init({ key: KEY, endpoint: 'https://et.example/api/v1/events', release: 'v2.0.0', environment: 'staging' });
  ET.setUser(7); ET.setTag('plan', 'pro');
  var id = ET.captureException(new TypeError('Cannot read properties of undefined'));
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.strictEqual(sent.length, 1);
  var s = sent[0], ev = s.body;
  assert.strictEqual(s.url, 'https://et.example/api/v1/events?key=' + KEY);
  assert.strictEqual(s.opts.headers['Content-Type'], 'text/plain;charset=UTF-8', 'no CORS preflight');
  assert.strictEqual(s.opts.credentials, 'omit');
  assert.strictEqual(ev.v, 1);
  assert.strictEqual(ev.platform, 'javascript');
  assert.strictEqual(ev.exception.type, 'TypeError');
  assert.strictEqual(ev.release, 'v2.0.0');
  assert.strictEqual(ev.environment, 'staging');
  assert.deepStrictEqual(ev.user, { id: '7' });
  assert.strictEqual(ev.tags.plan, 'pro');
  assert.ok(ev.request.url.indexOf('abc123') === -1, 'token in page URL masked');
  assert.ok(ev.exception.stacktrace.length > 0);
});

test('the same error twice in a row is sent once', function () {
  var e = new Error('dupe');
  ET.captureException(e); ET.captureException(e);
  assert.strictEqual(sent.length, 1);
});

test('global handlers catch errors and rejections', function () {
  listeners.error({ error: new RangeError('bad range'), message: 'bad range' });
  listeners.unhandledrejection({ reason: 'plain string reason' });
  assert.strictEqual(sent.length, 2);
  assert.strictEqual(sent[0].body.exception.type, 'RangeError');
  assert.strictEqual(sent[0].body.tags.mechanism, 'onerror');
  assert.strictEqual(sent[1].body.exception.type, 'UnhandledRejection');
});

test('cross-origin "Script error." without a stack is ignored', function () {
  listeners.error({ error: null, message: 'Script error.' });
  assert.strictEqual(sent.length, 0);
});

test('ignoreErrors and beforeSend can drop or edit events', function () {
  ET.init({ key: KEY, endpoint: 'https://et.example/e', ignoreErrors: [/ChunkLoadError/], beforeSend: function (ev) { ev.tags.edited = 'yes'; return ev; } });
  ET.captureException(new Error('ChunkLoadError: loading chunk 4 failed'));
  ET.captureException(new Error('kept'));
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].body.tags.edited, 'yes');
});

test('captureMessage sends a message event', function () {
  ET.captureMessage('Payment widget failed to load', 'warning');
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].body.message, 'Payment widget failed to load');
  assert.strictEqual(sent[0].body.level, 'warning');
  assert.ok(!('exception' in sent[0].body));
});

test('a flood is capped at 30 a minute', function () {
  for (var i = 0; i < 100; i++) ET.captureException(new Error('flood ' + i));
  assert.ok(sent.length <= 30, 'sent ' + sent.length);
});

test('a throwing fetch never reaches the host page', function () {
  global.fetch = function () { throw new Error('blocked'); };
  ET.close();
  ET.init({ key: KEY, endpoint: 'https://et.example/e' });
  assert.doesNotThrow(function () { ET.captureException(new Error('quiet')); });
});
