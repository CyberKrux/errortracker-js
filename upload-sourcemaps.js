#!/usr/bin/env node
/*
 * Uploads every *.js.map in a build folder to errortracker. Node 18+, no dependencies.
 *
 *   ERRORTRACKER_SECRET=ets_... npx errortracker-upload-sourcemaps \
 *     --dir dist --release v1.4.0 --url-prefix "~/" \
 *     --endpoint https://errortracker.dev/api/v1/source-maps [--delete-after]
 *
 * url-prefix + the file's path inside --dir must equal the path the browser loads it from:
 *   dist/assets/app.3f9a.js  with --url-prefix "~/"  ->  ~/assets/app.3f9a.js
 * Use --delete-after so the maps are not deployed (they contain your source code).
 * The secret key is read from ERRORTRACKER_SECRET only, never from the command line.
 */
'use strict';
var fs = require('fs');
var path = require('path');

function args(argv) {
  var o = {};
  for (var i = 2; i < argv.length; i++) {
    var a = argv[i];
    if (!a.startsWith('--')) continue;
    var k = a.slice(2), eq = k.indexOf('=');
    if (eq > -1) o[k.slice(0, eq)] = k.slice(eq + 1);
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) o[k] = argv[++i];
    else o[k] = true;
  }
  return o;
}

function walk(dir, out) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (d) {
    var p = path.join(dir, d.name);
    if (d.isDirectory()) { if (d.name !== 'node_modules') walk(p, out); }
    else if (/\.(m?js|cjs)\.map$/.test(d.name)) out.push(p);
  });
  return out;
}

async function main() {
  var o = args(process.argv);
  var secret = process.env.ERRORTRACKER_SECRET || '';
  var dir = o.dir || 'dist';
  var prefix = typeof o['url-prefix'] === 'string' ? o['url-prefix'] : '~/';
  var endpoint = o.endpoint || process.env.ERRORTRACKER_ENDPOINT || 'https://errortracker.dev/api/v1/source-maps';
  var release = o.release || process.env.ERRORTRACKER_RELEASE || '';

  if (!/^ets_[a-f0-9]{48}$/.test(secret)) return fail('Set ERRORTRACKER_SECRET to the project secret key (starts with ets_).');
  if (!release) return fail('Pass --release (the same value your app sends in ErrorTracker.init).');
  if (!fs.existsSync(dir)) return fail('Folder not found: ' + dir);
  if (typeof fetch !== 'function' || typeof FormData !== 'function') return fail('Needs Node 18 or newer.');

  var maps = walk(dir, []);
  if (!maps.length) return fail('No .js.map files in ' + dir + '. Turn on source maps in your bundler.');

  var ok = 0, bad = 0;
  for (var i = 0; i < maps.length; i++) {
    var file = maps[i];
    var rel = path.relative(dir, file).split(path.sep).join('/').replace(/\.map$/, '');
    var url = prefix.replace(/\/?$/, '/') + rel;
    var form = new FormData();
    form.append('release', release);
    form.append('url', url);
    form.append('file', new Blob([fs.readFileSync(file)], { type: 'application/json' }), path.basename(file));
    try {
      var res = await fetch(endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + secret }, body: form });
      var body = await res.json().catch(function () { return {}; });
      if (res.ok) {
        ok++;
        console.log('  uploaded  ' + url + '  (' + body.sources + ' sources)');
        if (o['delete-after']) fs.unlinkSync(file);
      } else {
        bad++;
        console.error('  FAILED    ' + url + '  ' + res.status + ' ' + (body.detail || body.error || ''));
      }
    } catch (e) {
      bad++;
      console.error('  FAILED    ' + url + '  ' + e.message);
    }
  }
  console.log(ok + ' uploaded, ' + bad + ' failed, release ' + release);
  if (bad) process.exitCode = 1;
}

function fail(msg) { console.error('errortracker: ' + msg); process.exitCode = 1; }

main();
