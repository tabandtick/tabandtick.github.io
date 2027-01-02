// Opens the Chrome Web Store package's own page, as tools/build-store.py makes it, in
// headless Chrome with a stand-in for Chrome's sign-in and for Google Tasks. The page
// differs from the website's, which the other tests open: what's left out of it must
// not be needed as it starts.
//
//   node tests/store.test.mjs        (Node 22 or later, Python 3 and Chrome)
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startChrome } from './chrome.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dir = mkdtempSync(join(tmpdir(), 'tabandtick-store-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
execFileSync('python3', [join(root, 'tools/build-store.py'), join(dir, 'store.zip')]);
execFileSync('python3', ['-m', 'zipfile', '-e', join(dir, 'store.zip'), join(dir, 'app')]);

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = createServer((req, res) => {
  const file = join(dir, 'app', normalize(new URL(req.url, 'http://x').pathname));
  if (!existsSync(file) || !extname(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));

const port = await startChrome('store');
const targets = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0;
const pending = {}, errors = [];
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (pending[m.id]) { pending[m.id](m); delete pending[m.id]; }
};
const cdp = (method, params = {}) => new Promise(r => { pending[++id] = r; ws.send(JSON.stringify({ id, method, params })); });
const js = async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(expression, ms = 5000) { // under the 6 seconds after which Log in shows
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) if (await js(expression)) return true;
  return false;
}
let failures = 0;
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (ok ? '' : '\n   got  ' + JSON.stringify(got) + '\n   want ' + JSON.stringify(want)));
}

await cdp('Page.enable');
await cdp('Runtime.enable');
// Chrome's sign-in answers unless window.name says it never does; window.name outlasts a reload
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
  window.asked = 0;
  window.chrome = window.chrome || {};
  var nothing = { addListener: function() {} };
  chrome.runtime = { getURL: function(p) { return p; }, getManifest: function() { return { version: '0' }; }, sendMessage: function() {}, onMessage: nothing };
  chrome.identity = {
    getRedirectURL: function() { return 'https://x.chromiumapp.org/'; },
    getAuthToken: function(how, done) { asked++; if (window.name !== 'silent') setTimeout(done, 20, { token: 'T', grantedScopes: how.scopes }); },
    removeCachedAuthToken: function(t, done) { done(); },
    launchWebAuthFlow: function(how, done) { setTimeout(done, 20); }
  };
  chrome.storage = { local: { get: function(k, done) { if (done) done({}); return Promise.resolve({}); }, set: function(v, done) { if (done) done(); return Promise.resolve(); }, remove: function(k, done) { if (done) done(); return Promise.resolve(); } }, onChanged: nothing };
  chrome.permissions = { contains: function(p, done) { done(false); }, request: function(p, done) { done(false); } };
  window.fetch = function(url) {
    url = String(url);
    var body = /userinfo/.test(url) ? { email: 'sam@example.com', name: 'Sam' }
      : /lists\\/@default/.test(url) ? { id: 'L1', title: 'Shopping' }
      : /users\\/@me\\/lists/.test(url) ? { items: [{ id: 'L1', title: 'Shopping' }] }
      : /lists\\/L1\\/tasks/.test(url) ? { items: [{ id: 't1', title: 'Milk', status: 'needsAction', position: '1' }] } : {};
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  };
` });
const milk = `!!window.$ && $('.claire .todo').filter(function() { return this.value === 'Milk'; }).length === 1`;
await cdp('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port + '/index.html' });
check('the store\'s page: your lists show, without Log in being pressed', await until(milk), true);
check('Chrome was asked to sign in', await js('asked > 0'), true);
check('Log in isn\'t shown', await js(`$('#authorize-div').is(':visible')`), false);
check('nothing went wrong as it opened', errors, []);

// The copy is kept from the second time, once it's known whose lists they are
await until(`!!localStorage.getItem('tabandtick-account')`);
await cdp('Page.reload');
await wait(300);
await until(`!!localStorage.getItem('tabandtick-kept:sam@example.com')`);
await js(`window.name = 'silent'`);
await cdp('Page.reload');
await wait(300);
check('a new tab after that: your lists show before Chrome has answered', await until(milk, 3000), true);
check('and nothing went wrong', errors, []);

console.log(failures ? failures + ' failed' : 'All passed');
process.exit(failures ? 1 : 0);
