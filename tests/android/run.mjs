// Tries the Android app itself, in an emulator, with real touches and the phone's real Back
// button, which no test in a computer's Chrome can press. It's for GitHub's machines
// (.github/workflows/android-test.yml): it's heavy.
//
//   node tests/android/run.mjs <the app, an .apk> <folder for the screenshots>
//
// The emulator is already running, and the app was built with EXPO_PUBLIC_SITE set to
// http://127.0.0.1:8123/, where this serves the page with made-up lists. The page says
// what's on it whenever that changes.
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = dirname(dirname(dirname(fileURLToPath(import.meta.url)))), PORT = 8123, APP = 'com.tabandtick.app';
const apk = resolve(process.argv[2]), out = resolve(process.argv[3] || 'android-test');
mkdirSync(out, { recursive: true });

const before = `<script>
localStorage.clear();
localStorage.setItem('tabandtick-logged-out', '1');
function tell(what, x) { navigator.sendBeacon('/test/' + what, x); }
addEventListener('error', function(e) { tell('error', e.message); });
addEventListener('pointerdown', function(e) { tell('touched', JSON.stringify([e.clientX, e.clientY, devicePixelRatio])); }, true);
</script>`;
const after = `<script>addEventListener('load', function() { setTimeout(function() {
  var LISTS = [{ id: 'L1', title: 'My Tasks' }, { id: 'L2', title: 'Shopping' }], now = new Date().toISOString();
  function task(id, title, under) { return { id: id, title: title, parent: under, status: 'needsAction', position: id, updated: now }; }
  var TASKS = { L1: [task('a1', 'Book the dentist'), task('a2', 'Plan the weekend away'), task('a3', 'Train tickets', 'a2'), task('a4', 'Renew passport')], L2: [task('b1', 'Bread'), task('b2', 'Eggs')] };
  window.send = function(method, path, body, done) {
    var m = path.match(/lists\\/([^/?]+)\\/tasks/), answer = body || {};
    if (path.indexOf('users/@me/lists?') === 0) answer = { items: LISTS };
    else if (path === 'users/@me/lists/@default') answer = LISTS[0];
    else if (m && method === 'GET') answer = { items: /showCompleted=true/.test(path) ? [] : TASKS[m[1]] };
    setTimeout(function() { if (done) done(answer); }, 5);
  };
  auth.token = function() { return null; };
  cloud.reminders = function(email, body, done) { if (done) done({ on: true, at: 540, allowed: true }); };
  window.currentAccount = function() { return 'alex@example.com'; };
  window.giveAppSiriKey = function() {};
  shared.start = function(done) { if (done) done(); };
  loggedOut(false);
  showHome(false);
  start();
  function spot(what) { // the middle of something on the page, if it's there
    var el = $(what).filter(':visible')[0], r = el && el.getBoundingClientRect();
    return r ? [r.left + r.width / 2, r.top + r.height / 2 - visualViewport.offsetTop] : null;
  }
  var said = '';
  setInterval(function() {
    var now = JSON.stringify({
      list: $('#list-tabs .tab.on').attr('data-list'), titles: $('.card.current .claire .todo').map(function() { return this.value; }).get(),
      task: $('li.on-page > .todo').val() || '', typing: $(document.activeElement).is('textarea, input'), phone: taskPage.phone(),
      spots: { nothing: [innerWidth / 2, innerHeight * 0.7], dentist: spot('li:has(> #a1) > .todo'), weekend: spot('li:has(> #a2) > .todo'), eggs: spot('li:has(> #b2) > .todo'),
        title: spot('.on-page > .todo'), subtask: spot('.page-sub-open'), add: spot('.page-add'), plus: spot('#fab'), save: spot('.panel-save') },
      panel: (function() { // the new task's panel: whether it's all in view, right on the keyboard
        var el = $('li.on-panel')[0], r = el && el.getBoundingClientRect(), v = visualViewport, end = v.offsetTop + v.height;
        return el ? r.top > v.offsetTop && Math.abs(r.bottom - end) < 2 && v.height < innerHeight - 100 : null;
      })(), firsts: $('.card.current .claire > li > .todo').slice(0, 2).map(function() { return this.value; }).get(),
      fits: (function() { // the page's Back, what's typed in, and Mark completed, all above the keyboard
        var v = visualViewport, r = function(s) { var el = $(s).filter(':visible')[0]; return el ? el.getBoundingClientRect() : null; }, b = r('.page-back'), f = r('.on-page .page-add'), m = r('.on-page .page-tick');
        return !!b && !!f && !!m && b.top >= v.offsetTop - 1 && f.top > b.bottom && f.bottom <= m.top && m.bottom <= v.offsetTop + v.height + 1;
      })(),
      subtasks: $('.on-page .page-sub .title').map(function() { return $(this).text(); }).get(), tall: innerHeight,
      seen: [visualViewport.offsetTop, visualViewport.offsetTop + visualViewport.height].map(Math.round), field: $('.on-page .page-add').length ? Math.round($('.page-add')[0].getBoundingClientRect().bottom) : 0
    });
    if (now !== said) tell('page', said = now);
  }, 100);
}, 500); });</script>`;

let page = null, touched = null;
const errors = [];
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path.startsWith('/test/')) {
    let body = '';
    req.on('data', d => body += d).on('end', () => {
      if (path === '/test/page') page = JSON.parse(body);
      else if (path === '/test/touched') touched = JSON.parse(body);
      else if (path === '/test/error') errors.push(body);
      res.end();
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
await new Promise(r => server.listen(PORT, '127.0.0.1', r));

const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(what, seconds = 15) { // as soon as it's so
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(100)) if (what()) return true;
  return false;
}
const inFront = () => (adb('shell', 'dumpsys', 'activity', 'activities').match(/(?:topResumedActivity|mResumedActivity|ResumedActivity)[=:].*/g) || []).some(l => l.includes(APP));
const keyboard = () => /mInputShown=true/.test(adb('shell', 'dumpsys', 'input_method'));
const back = () => adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
function shot(name) { writeFileSync(join(out, name + '.png'), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 26 })); }

let failed = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n  got  ' + JSON.stringify(got) + '\n  want ' + JSON.stringify(want)));
}
function finish() {
  check('no page errors', errors, []);
  console.log(failed ? failed + ' failed' : 'all passed');
  process.exit(failed ? 1 : 0);
}

adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`);
adb('install', '-r', apk);
try { adb('shell', 'pm', 'grant', APP, 'android.permission.POST_NOTIFICATIONS'); } catch { /* an older Android doesn't ask */ }
adb('shell', 'am', 'start', '-W', '-n', APP + '/.MainActivity');
const opened = await until(() => page && page.titles.length, 120);
shot('1-list');
check('the app opens, with its lists, as on a phone', [opened, page?.phone, page?.titles], [true, true, ['Book the dentist', 'Plan the weekend away', 'Train tickets', 'Renew passport']]);
if (!opened) finish();

// Where the page is on the screen: below the clock
const [w, h] = adb('shell', 'wm', 'size').match(/(\d+)x(\d+)/).slice(1).map(Number);
const press = (x, y) => adb('shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y)));
press(w / 2, h * 0.75);
await until(() => touched);
const [cx, cy, dpr] = touched, left = w / 2 - cx * dpr, top = h * 0.75 - cy * dpr;
const tap = name => { const [x, y] = page.spots[name]; press(left + x * dpr, top + y * dpr); };

tap('weekend');
await until(() => page.task);
await wait(1000); // for a keyboard to come, if it were to
shot('2-task');
check('tapping a task opens its page, without the keyboard', [page.task, page.typing, keyboard()], ['Plan the weekend away', false, false]);
tap('subtask');
check('its subtask opens over it', [await until(() => page.task === 'Train tickets')], [true]);
await wait(700);
const tall = page.tall;
back();
check('Back goes from the subtask to the task', [await until(() => page.task === 'Plan the weekend away'), inFront()], [true, true]);
await wait(700);
tap('add');
await until(() => page.typing && keyboard());
await wait(700); // it has come up
const more = ['Milk', 'Eggs', 'Tea', 'Jam', 'Rice', 'Peas', 'Bread', 'Soup'];
for (const name of more) {
  adb('shell', 'input', 'text', name);
  adb('shell', 'input', 'keyevent', 'KEYCODE_ENTER');
}
check('Add subtasks adds each with Enter', [await until(() => page.subtasks.length > more.length), page.subtasks], [true, ['Train tickets', ...more]]);
await wait(700);
shot('3-subtasks');
check('...and the keyboard leaves Back, the field for another and Mark completed in view', [page.typing, page.seen[1] - page.seen[0] < tall - 100, page.fits], [true, true, true]);
console.log('  (the page is ' + tall + ' high, ' + page.seen.join(' to ') + ' of it above the keyboard, and the field ends at ' + page.field + ')');
back();
await until(() => !keyboard());
await wait(700);
back();
check('...and from the task to the list, not out of the app', [await until(() => !page.task), inFront()], [true, true]);
await wait(2500); // the app's told that the page is still ready: see inApp.moved in auth.js

adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', "'tabandtick://open?list=L2'", APP);
check('the app can still tell the page things: the widget’s list opens', [await until(() => page.list === 'L2')], [true]);
await until(() => page.spots.eggs);
await wait(500);
tap('eggs');
await until(() => page.task);
await wait(500);
tap('title');
const typing = await until(() => page.typing && keyboard());
adb('shell', 'input', 'text', 'x');
await until(() => /x/.test(page.task));
shot('4-typing');
check('tapping the title there edits it, with the keyboard', [typing, /x/.test(page.task)], [true, true]);
const typed = page.task;
back();
check('Back then puts the keyboard away', [await until(() => !keyboard()), page.task], [true, typed]);
await wait(700);
back();
check('...and again goes to the list, with the title changed', [await until(() => !page.task), page.titles, inFront()], [true, ['Bread', typed], true]);
await wait(700);
shot('5-back');

tap('plus');
await until(() => page.typing && keyboard());
await wait(700);
adb('shell', 'input', 'text', 'Tea');
adb('shell', 'input', 'keyevent', 'KEYCODE_ENTER');
// Typed any sooner, the phone can drop a letter while its keyboard moves to the next field, in the list too
await until(() => page.task === '' && page.firsts[0] === 'Tea');
await wait(700);
adb('shell', 'input', 'text', 'Jam');
await until(() => page.task === 'Jam');
await wait(500);
shot('6-new');
check('+ opens a panel on top of the keyboard, where Enter goes on to another', [page.task, page.typing, page.panel], ['Jam', true, true]);
tap('save');
check('...and Save puts them at the top of the list', [await until(() => page.panel === null), page.firsts], [true, ['Tea', 'Jam']]);
await until(() => !keyboard());
await wait(700);
tap('plus');
await until(() => page.typing && keyboard());
await wait(700);
back();
await until(() => !keyboard());
await wait(700);
back();
check('Back closes the panel, not the app, and a blank one goes', [await until(() => page.panel === null && page.firsts[0] === 'Tea'), inFront()], [true, true]);
await wait(700);
back();
check('Back on the list leaves the app, as before', await until(() => !inFront()), true);
finish();
