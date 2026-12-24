// Tries the page with real touches in an iPhone simulator, as Chrome's touches aren't quite
// Safari's. It's for GitHub's Macs (.github/workflows/iphone-test.yml): it's heavy.
//
//   node tests/iphone/run.mjs <folder for the screenshots>      (Node 22 or later, and Xcode)
//
// It serves the page with made-up lists in an app that's only a web view (Host), and
// Tests/Tests.swift touches it. The page says what its tabs are whenever they change.
import { createServer } from 'node:http';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)), repo = dirname(dirname(here));
const out = resolve(process.argv[2] || 'iphone-test');
mkdirSync(out, { recursive: true });

// ---- The page, as in the phone app, with made-up lists in place of Google's

const before = `<script>
localStorage.clear();
localStorage.setItem('tabandtick-logged-out', '1');
window.tabandtickApp = { platform: 'ios', version: '1.1.5', post: function() {} };
function tell(what, x) { navigator.sendBeacon('/test/' + what, x); }
addEventListener('error', function(e) { tell('error', e.message); });
document.addEventListener('touchstart', function() { tell('touched', ''); }, true);
document.addEventListener('pointercancel', function() { tell('log', 'the phone took the touch'); }, true);
// DIAGNOSTIC (temporary): what happens to keys typed straight after Enter
window.LOG = []; var T0 = performance.now();
function D(el) {
  if (!el || !el.nodeName) return String(el);
  var c = typeof el.className === 'string' && el.className ? '.' + el.className.split(' ').join('.') : '';
  return el.nodeName.toLowerCase() + c + (el.id ? '#' + el.id : el.localId ? '~' + el.localId : '') + (el.nodeName === 'TEXTAREA' || (el.nodeName === 'INPUT' && el.type === 'text') ? '=' + JSON.stringify(el.value) + '@' + el.selectionStart + '-' + el.selectionEnd : '');
}
function L(s) { LOG.push(Math.round(performance.now() - T0) + ' ' + s); }
function ST() { return (new Error().stack || '').split('\\n').slice(2, 7).map(function(l) { return l.replace(/https?:\\/\\/[^/]+\\//, ''); }).join(' < '); }
['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'focusin', 'focusout', 'compositionstart', 'compositionupdate', 'compositionend', 'selectionchange'].forEach(function(t) {
  document.addEventListener(t, function(e) {
    L(t + ' ' + (e.key !== undefined ? 'key=' + JSON.stringify(e.key) + ' code=' + e.keyCode + ' ' : '') + (e.inputType ? e.inputType + ' ' : '') + (e.data != null ? 'data=' + JSON.stringify(e.data) + ' ' : '') + (e.isComposing ? 'composing ' : '') + 'target=' + D(e.target) + (e.relatedTarget ? ' related=' + D(e.relatedTarget) : '') + ' active=' + D(document.activeElement));
  }, true);
});
window.addEventListener('keydown', function(e) { L('keydown-done prevented=' + e.defaultPrevented + ' active=' + D(document.activeElement)); });
window.addEventListener('scroll', function() { L('scroll y=' + Math.round(scrollY)); }, true);
if (window.visualViewport) ['resize', 'scroll'].forEach(function(t) { visualViewport.addEventListener(t, function() { L('vv-' + t + ' top=' + Math.round(visualViewport.offsetTop) + ' h=' + Math.round(visualViewport.height)); }); });
[HTMLTextAreaElement, HTMLInputElement].forEach(function(C) {
  var v = Object.getOwnPropertyDescriptor(C.prototype, 'value');
  Object.defineProperty(C.prototype, 'value', { configurable: true, enumerable: true, get: v.get, set: function(x) {
    if (this === document.activeElement || (this.classList.contains('todo') && document.contains(this))) L('set-value ' + D(this) + ' to ' + JSON.stringify(x) + (this === document.activeElement ? ' FOCUSED' : '') + ' ' + ST());
    v.set.call(this, x);
  } });
  var r = C.prototype.setSelectionRange;
  C.prototype.setSelectionRange = function() { L('call-setSelectionRange ' + D(this) + ' ' + [].join.call(arguments, ',') + ' ' + ST()); return r.apply(this, arguments); };
  var s = C.prototype.select;
  C.prototype.select = function() { L('call-select ' + D(this) + ' ' + ST()); return s.apply(this, arguments); };
});
['focus', 'blur'].forEach(function(m) { var f = HTMLElement.prototype[m]; HTMLElement.prototype[m] = function() { L('call-' + m + ' ' + D(this) + ' ' + ST()); return f.apply(this, arguments); }; });
var SIV = Element.prototype.scrollIntoView;
Element.prototype.scrollIntoView = function() { L('call-scrollIntoView ' + D(this) + ' ' + ST()); return SIV.apply(this, arguments); };
var EXC = document.execCommand;
document.execCommand = function() { L('call-execCommand ' + [].join.call(arguments, ',') + ' active=' + D(document.activeElement)); return EXC.apply(this, arguments); };
</script>`;
const after = `<script>addEventListener('load', function() { setTimeout(function() {
  var names = ['My Tasks', 'Shopping', 'Work', 'Holiday ideas', 'Books to read'];
  var made = 0, LISTS = names.map(function(title, i) { return { id: 'L' + (i + 1), title: title }; });
  window.send = function(method, path, body, done) {
    var m = path.match(/lists\\/([^/?]+)\\/tasks/), answer = body || {};
    if (path.indexOf('users/@me/lists?') === 0) answer = { items: LISTS };
    else if (path === 'users/@me/lists/@default') answer = LISTS[0];
    else if (m && method === 'GET') answer = { items: /showCompleted=true/.test(path) ? [] : ['One', 'Two', 'Three'].map(function(n, i) {
      return { id: m[1] + i, title: n + ' in ' + m[1], status: 'needsAction', position: '000' + i, updated: new Date().toISOString() };
    }) };
    if (method === 'POST') answer = $.extend({ id: 'new' + made++ }, body);
    setTimeout(function() { if (done) done(answer); }, 5);
  };
  auth.token = function() { return null; };
  cloud.reminders = function(email, body, done) { if (done) done({ on: true, at: 540, allowed: true }); };
  window.currentAccount = function() { return 'alex@example.com'; };
  shared.start = function(done) { if (done) done(); };
  loggedOut(false);
  showHome(false);
  start();
  var said = '';
  // The middle of something on the page, if it's there. An iPhone gives places on the page from
  // the top of what's in view, even when it has slid the page up for its keyboard.
  function spot(what) {
    var el = $(what).filter(':visible')[0], r = el && el.getBoundingClientRect();
    return r ? Math.round(r.left + r.width / 2) + ' ' + Math.round(r.top + r.height / 2) : '';
  }
  setInterval(function() {
    var now = JSON.stringify({
      tabs: $('#list-tabs .tab[data-list]').map(function() {
        var r = this.getBoundingClientRect();
        return { list: $(this).attr('data-list'), on: $(this).hasClass('on'), held: $(this).hasClass('list-held'), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      }).get(),
      task: $('li.on-page > .todo').val() || '', typing: $(document.activeElement).is('textarea, input'), picked: $('li.picked > .todo').val() || '',
      due: $('li.on-page .due').val() || '', subtasks: $('.on-page .page-sub .title').map(function() { return $(this).text(); }).get(),
      panel: (function() { // the new task's panel: whether it's all in view, right on the keyboard
        var el = $('li.on-panel')[0], r = el && el.getBoundingClientRect(), v = visualViewport;
        return el ? r.top > 0 && Math.abs(r.bottom - v.height) < 2 && v.height < document.documentElement.clientHeight - 100 : null;
      })(), firsts: $('.card.current .claire > li > .todo').slice(0, 2).map(function() { return this.value; }).get(),
      seen: [visualViewport.offsetTop, visualViewport.height, document.documentElement.clientHeight].map(Math.round), fits: (function() { // the page's Back, what's typed in, and Mark completed, all above the keyboard
        var v = visualViewport, r = function(s) { var el = $(s).filter(':visible')[0]; return el ? el.getBoundingClientRect() : null; }, b = r('.page-back'), f = r('.on-page .page-add'), m = r('.on-page .page-tick');
        return !!b && !!f && !!m && b.top >= 0 && f.top > b.bottom && f.bottom <= m.top && m.bottom <= v.height + 1;
      })(),
      spots: { task: spot('.card.current .claire > li:eq(1) > .todo'), title: spot('.on-page > .todo'), tomorrow: spot('.on-page [data-due=1]'), add: spot('.on-page .page-add'), arrow: spot('.page-back'), done: spot('#pick-bar [data-pick=done]'), plus: spot('#fab'), save: spot('.panel-save') },
      line: $('#drop-line').is(':visible'), scrolled: Math.round($('#list-tabs')[0].scrollLeft), chosen: String(getSelection()), menu: $('.menu-open').length
    });
    if (now !== said) tell('page', said = now);
    if (LOG.length) tell('log', LOG.splice(0).join('\\n')); // DIAGNOSTIC (temporary)
  }, 100);
}, 500); });</script>`;

let page = null, touched = false, lineSeen = false, heldSeen = false;
const steps = {}, errors = [];
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x'), path = decodeURIComponent(url.pathname), asked = url.search.slice(1);
  if (path.startsWith('/test/')) {
    let body = '';
    req.on('data', d => body += d).on('end', () => {
      let answer = '';
      if (path === '/test/page') { page = JSON.parse(body); lineSeen ||= page.line; heldSeen ||= page.tabs.some(t => t.held); }
      else if (path === '/test/touched') { if (req.method === 'POST') touched = true; else answer = touched ? 'yes' : ''; }
      else if (path === '/test/error') errors.push(body);
      else if (path === '/test/log') console.log('  (' + body + ')');
      else if (path === '/test/tab') { const t = page && page.tabs.find(t => t.list === asked); if (t) answer = t.x + ' ' + t.y; }
      else if (path === '/test/spot') answer = page?.spots[asked] || '';
      else if (path === '/test/step') { steps[asked] = { ...page, lineSeen, heldSeen }; lineSeen = heldSeen = false; console.log(asked + ': ' + order(asked) + JSON.stringify({ ...steps[asked], tabs: undefined, spots: undefined })); }
      res.end(answer);
    });
    return;
  }
  const file = join(repo, path === '/' ? 'index.html' : path);
  if (!file.startsWith(repo) || !existsSync(file) || !extname(file)) { res.writeHead(404); return res.end(); }
  let body = readFileSync(file);
  if (path === '/') body = String(body).replace('<head>', '<head>' + before).replace('</body>', after + '</body>');
  res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Content-Security-Policy': "default-src 'self' 'unsafe-inline' data:" }); // nothing goes to Google
  res.end(body);
});
const order = step => (steps[step]?.tabs || []).map(t => t.list + (t.on ? '*' : '')).join(' ') + ' ';
await new Promise(r => server.listen(0, '127.0.0.1', r));

// ---- The build first, and then the simulator: never both at once

let device = null, running = null;
process.on('exit', () => {
  if (running) running.kill('SIGKILL');
  if (device) { spawnSync('xcrun', ['simctl', 'shutdown', device]); spawnSync('xcrun', ['simctl', 'delete', device]); }
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(1));

function xcodebuild(how, destination, env = {}) {
  return new Promise(done => {
    let log = '';
    running = spawn('xcodebuild', [how, '-project', 'T.xcodeproj', '-scheme', 'Tests', '-destination', destination, '-derivedDataPath', join(out, '..', 'iphone-test-build')],
      { cwd: here, env: { ...process.env, ...env } });
    for (const s of [running.stdout, running.stderr]) s.on('data', d => { log += d; });
    running.on('exit', code => {
      running = null;
      if (code) console.log(log.split('\n').filter(l => /error:|FAILED|failed/.test(l)).join('\n') || log.slice(-3000));
      done(code === 0);
    });
  });
}

const list = what => JSON.parse(execFileSync('xcrun', ['simctl', 'list', what, '-j'], { encoding: 'utf8' }))[what];
if (!await xcodebuild('build-for-testing', 'generic/platform=iOS Simulator')) process.exit(1);
const runtime = list('runtimes').filter(r => r.isAvailable && r.platform === 'iOS').sort((a, b) => a.version.localeCompare(b.version, 'en', { numeric: true })).pop();
const phones = runtime.supportedDeviceTypes.filter(d => d.productFamily === 'iPhone' || /^iPhone/.test(d.name));
const phone = phones.filter(d => /^iPhone \d+( Pro)?$/.test(d.name)).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })).pop() || phones.filter(d => /^iPhone \d/.test(d.name))[0] || phones[0];
if (!phone) { console.log('No iPhone for iOS ' + runtime.version + ': ' + runtime.supportedDeviceTypes.map(d => d.name).join(', ')); process.exit(1); }
console.log(phone.name + ', iOS ' + runtime.version + ' (of ' + phones.map(d => d.name).join(', ') + ')');
device = execFileSync('xcrun', ['simctl', 'create', 'Tab & Tick test', phone.identifier, runtime.identifier], { encoding: 'utf8' }).trim();
execFileSync('xcrun', ['simctl', 'bootstatus', device, '-b'], { stdio: 'ignore' });
const ran = await xcodebuild('test-without-building', 'id=' + device, { TEST_RUNNER_PORT: String(server.address().port), TEST_RUNNER_OUT: out });

// ---- What came of it

let failed = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n  got  ' + JSON.stringify(got) + '\n  want ' + JSON.stringify(want)));
}
const at = step => [order(step).trim(), steps[step]?.heldSeen, steps[step]?.lineSeen];
check('the touches were all made', ran, true);
check('(the lists, in Google’s order)', order('start').trim(), 'L1* L2 L3 L4 L5');
check('holding a tab and moving it right puts it there, showing a line on the way', at('dragged-to-the-end'), ['L2 L3 L1* L4 L5', true, true]);
check('...and left, without opening it', at('dragged-to-the-start'), ['L3 L2 L1* L4 L5', true, true]);
check('holding a tab without moving only opens it', at('held-only'), ['L3 L2* L1 L4 L5', true, false]);
check('a quick swipe along the tabs scrolls them, and moves none', [at('swiped-along'), steps['swiped-along']?.scrolled > 20], [['L3 L2* L1 L4 L5', false, false], true]);
check('a tap opens a list', at('tapped'), ['L3* L2 L1 L4 L5', false, false]);
check('held at the edge, the rest come into view, as far as the last', at('held-at-the-edge'), ['L2 L1 L4 L5 L3*', true, true]);
const task = step => [steps[step]?.task, steps[step]?.typing];
check('tapping a task opens its page, without the keyboard', task('task-opened'), ['Two in L3', false]);
check('Tomorrow there sets its date, without the keyboard', [task('task-date'), !!steps['task-date']?.due], [['Two in L3', false], true]);
check('Add subtasks adds them, however fast they’re typed', steps['task-subtasks']?.subtasks, ['Milk', 'Eggs']);
check('...and the keyboard leaves Back, the field for another and Mark completed in view', [steps['task-subtasks']?.typing, steps['task-subtasks']?.seen[1] < steps['task-subtasks']?.seen[2] - 100, steps['task-subtasks']?.fits], [true, true, true]);
check('the arrow goes back to the list', task('task-closed'), ['', false]);
check('tapping its title there edits it', task('task-title'), ['Two in L3!', true]);
check('holding a task picks it, and doesn’t open it', [task('task-held'), steps['task-held']?.picked], [['', false], 'Two in L3!']);
const added = step => [steps[step]?.task, steps[step]?.typing, steps[step]?.panel];
check('+ opens a panel on top of the keyboard, where Enter goes on to another', added('new-task'), ['Jam', true, true]);
check('...and Save puts them at the top of the list', [added('new-saved'), steps['new-saved']?.firsts], [['', false, null], ['Tea', 'Jam']]);
check('the phone’s own text selection stays away', Object.values(steps).map(s => s.chosen).join(''), '');
check('no page errors', errors, []);
console.log(failed ? failed + ' failed' : 'all passed');
process.exit(failed ? 1 : 0);
