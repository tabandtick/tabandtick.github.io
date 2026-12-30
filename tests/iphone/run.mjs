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
function tell(what, x) { return navigator.sendBeacon('/test/' + what, x); } // false if the phone didn't take it
addEventListener('error', function(e) { tell('error', e.message); });
document.addEventListener('touchstart', function() { tell('touched', ''); }, true);
document.addEventListener('pointercancel', function() { tell('log', 'the phone took the touch'); }, true);
</script>`;
// With ?fixes (testTheMenuSearchAndShare), My Tasks has 14 tasks, every task shows its menu
// button, and Shopping can be shared, with made-up people. With ?today (testToday), a task
// in each of the first three lists has a date: yesterday, tomorrow and in five days. With
// ?sharing (testViewOnlyAndMakeOwner), you share Shopping, as its owner, with Jo, who has
// opened it and has a photo, and Sam, who hasn't yet; and Work is Jo's, and you can only view it.
const after = `<script>addEventListener('load', function() { setTimeout(function() {
  var FIXES = location.search === '?fixes', TODAY = location.search === '?today', SHARING = location.search === '?sharing';
  var DUE = { L1: [-1], L2: [null, 1], L3: [null, null, 5] };
  function dayAt(n) { var d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2) + 'T00:00:00.000Z'; }
  var LONG = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen'];
  var names = ['My Tasks', 'Shopping', 'Work', 'Holiday ideas', 'Books to read'];
  var made = 0, LISTS = names.map(function(title, i) { return { id: 'L' + (i + 1), title: title }; });
  var tried = []; // changes asked of Google for a list you can only view, which send() refuses
  window.send = function(method, path, body, done, failed) {
    if (method !== 'GET' && changesViewOnly(method, path)) { // as the real send() does
      tried.push(method + ' ' + path);
      lastReason = VIEW_ONLY;
      return setTimeout(function() { if (failed) failed(403); }, 5);
    }
    var m = path.match(/lists\\/([^/?]+)\\/tasks/), answer = body || {};
    if (path.indexOf('users/@me/lists?') === 0) answer = { items: LISTS };
    else if (path === 'users/@me/lists/@default') answer = LISTS[0];
    else if (m && method === 'GET') answer = { items: /showCompleted=true/.test(path) ? [] : (FIXES && m[1] === 'L1' ? LONG : ['One', 'Two', 'Three']).map(function(n, i) {
      var due = TODAY && DUE[m[1]] && DUE[m[1]][i] != null ? dayAt(DUE[m[1]][i]) : undefined;
      return { id: m[1] + i, title: n + ' in ' + m[1], status: 'needsAction', position: String(i).padStart(4, '0'), updated: new Date().toISOString(), due: due };
    }) };
    if (method === 'POST') answer = $.extend({ id: 'new' + made++ }, body);
    setTimeout(function() { if (done) done(answer); }, 5);
  };
  auth.token = function() { return null; };
  cloud.reminders = function(email, body, done) { if (done) done({ on: true, at: 540, allowed: true }); };
  window.currentAccount = function() { return 'alex@example.com'; };
  shared.start = function(done) { if (done) done(); };
  if (FIXES) {
    // On a phone only the task being edited shows its menu button (style.css): here they all
    // do, so a finger can open the menu of a task low on the screen, in the middle, and high up
    $('<style>ul.list li > .more { visibility: visible !important; }</style>').appendTo('head');
    // Shopping as a shared list of yours, without Tab & Tick's server
    auth.canShare = true;
    var realShare = shareList;
    shareList = function(id) {
      var list = findList(id);
      if (list) { list.shared = true; list.owned = true; }
      return realShare(id, true);
    };
    shared.people = function(id, done) {
      if (done) done([{ id: 'alex@example.com', user: 'u1', name: 'Alex Morgan', email: 'alex@example.com', role: 'owner', type: 'user', photo: '' },
        { id: 'jo@example.com', user: 'u2', name: 'Jo Bloggs', email: 'jo@example.com', role: 'writer', type: 'user', photo: '' }]);
    };
  }
  var made = [], messages = [];
  if (SHARING) {
    // Shopping (L2) and Work (L3) as shared lists, without Tab & Tick's server: yours, and Jo's
    // that you can only view. Jo's photo is one of the page's own pictures, so nothing comes
    // from anywhere else.
    auth.canShare = true;
    var SHARED = { L2: { owned: true }, L3: { owned: false, view: true } }, PHOTO = '/icons/icon-128.png';
    var WHO = {
      L2: [{ id: 'alex@example.com', user: 'u1', name: 'Alex Morgan', email: 'alex@example.com', role: 'owner', type: 'user', photo: '' },
        { id: 'jo@example.com', user: 'u2', name: 'Jo Bloggs', email: 'jo@example.com', role: 'writer', type: 'user', photo: PHOTO },
        { id: 'sam@example.com', user: '', name: '', email: 'sam@example.com', role: 'writer', type: 'user', photo: '', pending: true }],
      L3: [{ id: 'jo@example.com', user: 'u2', name: 'Jo Bloggs', email: 'jo@example.com', role: 'owner', type: 'user', photo: PHOTO },
        { id: 'alex@example.com', user: 'u1', name: 'Alex Morgan', email: 'alex@example.com', role: 'reader', type: 'user', photo: '' }]
    };
    var realWithGoogle = shared.withGoogle;
    shared.withGoogle = function(googleLists) {
      return $.map(realWithGoogle(googleLists), function(list) {
        var s = SHARED[list.id];
        if (s) $.extend(list, { shared: true, hub: 'hub-' + list.id, canShare: true, owned: s.owned, viewOnly: !!s.view });
        return list;
      });
    };
    shared.viewOnly = function(list) { var s = SHARED[list]; return !!(s && s.view); };
    shared.people = function(id, done) { if (done) done($.map(WHO[id] || [], function(p) { return $.extend({}, p); })); };
    // As the server's make_owner: they're the owner, and you an editor
    shared.makeOwner = function(id, email, done) {
      made.push(id + ' ' + email);
      SHARED[id].owned = false;
      $.each(WHO[id], function(i, p) { p.role = p.email === email ? 'owner' : p.role === 'owner' ? 'writer' : p.role; });
      setTimeout(done, 5);
    };
    var realShare = shareList;
    shareList = function(id) { return realShare(id, true); };
    var realMessage = showMessage;
    showMessage = function(text) { messages.push(text); return realMessage.apply(this, arguments); };
  }
  loggedOut(false);
  showHome(false);
  start();
  // What the page last said, when, and how many times: a report can be lost, or come after a
  // later one, so each is numbered, and the same is said again every half a second
  var said = '', saidAt = 0, sent = 0, me = String(Math.random()).slice(2);
  // The middle of something on the page, if it's there. An iPhone gives places on the page from
  // the top of what's in view, even when it has slid the page up for its keyboard.
  function spot(what) { return spotOf($(what).filter(':visible')[0]); }
  function spotOf(el) {
    var r = el && el.getBoundingClientRect();
    return r ? Math.round(r.left + r.width / 2) + ' ' + Math.round(r.top + r.height / 2) : '';
  }
  // What the phone is, as the page sees it: its window, the room iOS keeps for its clock,
  // camera and home bar on each side (env(safe-area-inset-*)), and the room the page keeps
  // at the top (--top: see index.html)
  function box(css) {
    var probe = $('<div style="position:fixed;visibility:hidden;' + css + '"></div>').appendTo('body'), r = probe[0].getBoundingClientRect();
    probe.remove();
    return r;
  }
  function phone() {
    var a = box('top:0;left:0;width:env(safe-area-inset-left);height:env(safe-area-inset-top)'), b = box('bottom:0;right:0;width:env(safe-area-inset-right);height:env(safe-area-inset-bottom)');
    return { inner: [innerWidth, innerHeight], screen: [screen.width, screen.height], scale: devicePixelRatio,
      insets: { top: Math.round(a.height), right: Math.round(b.width), bottom: Math.round(b.height), left: Math.round(a.width) },
      top: Math.round(box('top:0;height:var(--top)').height) };
  }
  // The height of the clock and battery at the top, as the page is told it (0 with the clock at the side)
  var bar = phone().insets.top;
  // Anything shown that goes into the room iOS keeps at the left or right, as for the iPhone
  // Duo's clock at the side: the tabs, +, a task's page and its menu, the new task's panel,
  // the bar for picked tasks, a task's menu and the share dialog
  function intoTheSides() {
    var p = phone(), out = [];
    $('#header, #list-tabs, .card.current, #fab, .on-page > .more, .on-page .page-back, .on-page .page-tick, ul.list li.menu-open > .menu, .panel-save, #pick-bar, dialog[open]').filter(':visible').each(function() {
      var r = this.getBoundingClientRect();
      if (r.width && (r.left < p.insets.left - 1 || r.right > innerWidth - p.insets.right + 1))
        out.push((this.id ? '#' + this.id : this.tagName.toLowerCase() + '.' + String(this.className).split(' ')[0]) + ' ' + Math.round(r.left) + '-' + Math.round(r.right));
    });
    return out;
  }
  // A task's open menu, and in it an item, if the whole of it can be seen there
  function taskMenu() { return $('ul.list li.menu-open > .menu')[0]; }
  function inMenu(what) {
    var m = taskMenu(), el = m && $(m).children(what).filter(':visible')[0];
    if (!el) return '';
    var r = el.getBoundingClientRect(), b = m.getBoundingClientRect();
    return r.top >= b.top && r.bottom <= b.bottom ? spotOf(el) : '';
  }
  // The menu buttons of the current list's tasks
  function moreButtons() { return $('.card.current .claire > li:not(.no-match) > .more').get(); }
  // Someone in the share dialog, by the name shown
  function person(name) { return $('#share .people > li').filter(function() { return $(this).find('.name').text() === name; }); }
  // A face: a photo, once it has loaded, or the initial shown in its place
  function faceOf(el) { return !el ? '' : el.tagName === 'IMG' ? (el.complete && el.naturalWidth ? 'photo' : 'photo not loaded') : 'initial ' + $(el).text(); }
  // For testViewOnlyAndMakeOwner: the current list, the share dialog, and the dialog that asks first
  function sharing() {
    var card = $('.card.current'), circles = card.find('.claire > li > input[type=checkbox]'), d = $('#dialog')[0];
    return { viewOnly: card.hasClass('view-only'), eye: card.find('.card-head .view-label').is(':visible'), nameLocked: card.find('.list-title').prop('readOnly'),
      circles: circles.length, circlesLocked: circles.filter(':disabled').length, ticked: card.find('.claire > li > .todo.checked').length,
      plus: $('#fab').is(':visible'), pageTick: $('.on-page .page-tick').is(':visible'),
      menu: card.find('.card-head.menu-open .menu [data-list-do]').filter(':visible').map(function() { return $(this).attr('data-list-do'); }).get(),
      deleteText: card.find('[data-list-do=delete]').text(),
      sharers: card.find('.card-head .sharers').children(':visible').map(function() { return this.tagName === 'IMG' ? faceOf(this) : $(this).text(); }).get(),
      people: $('#share')[0].open ? $('#share .people > li:not(.loading)').map(function() {
        var pick = $(this).find('.role-pick');
        return { name: $(this).find('.name').text(), face: faceOf($(this).children('.face')[0]),
          role: $(this).find('.role').text() || pick.find('option:selected').text(), offers: pick.find('option').map(function() { return $(this).text(); }).get() };
      }).get() : null,
      asked: d.open ? { title: $(d).find('h2').text(), text: $(d).find('p').text(), button: $(d).find('.ok').text() } : null,
      menuFocused: $(document.activeElement).is('.role-pick'), // which an iPhone opens, when a tap gives it the focus
      message: $('#message').is(':visible') ? $('#message span').text() : '', messages: messages, made: made, tried: tried };
  }
  setInterval(function() {
    var strip = $('#list-tabs')[0].getBoundingClientRect();
    var now = JSON.stringify({
      // Each tab, and the middle of what can be seen of it (a tab half past the end of the
      // tabs, or under a clock at the side, is touched where it can be seen)
      tabs: $('#list-tabs .tab[data-list]').map(function() {
        var r = this.getBoundingClientRect(), left = Math.max(r.left, strip.left), right = Math.min(r.right, strip.right);
        if (right - left < 10) left = r.left, right = r.right; // out of sight: its middle all the same
        return { list: $(this).attr('data-list'), on: $(this).hasClass('on'), held: $(this).hasClass('list-held'), x: Math.round((left + right) / 2), y: Math.round(r.top + r.height / 2) };
      }).get(),
      strip: [Math.round(strip.left), Math.round(strip.right)], phone: phone(), sides: intoTheSides(),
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
      spots: { task: spot('.card.current .claire > li:eq(1) > .todo'), title: spot('.on-page > .todo'), tomorrow: spot('.on-page [data-due=1]'), add: spot('.on-page .page-add'), arrow: spot('.page-back'), pageMore: spot('.on-page > .more'), done: spot('#pick-bar [data-pick=done]'), plus: spot('#fab'), save: spot('.panel-save'),
        under: (function() { // halfway down from the list's last task to the bottom of the screen
          var r = $('.card.current')[0]?.getBoundingClientRect();
          return r && r.bottom < innerHeight - 100 ? Math.round(innerWidth / 2) + ' ' + Math.round((r.bottom + innerHeight) / 2) : '';
        })(),
        heading: spot('#header h1'),
        // A task's menu button: the lowest clear of the + button, the one nearest the middle of the screen, and the first
        low: spotOf(moreButtons().filter(function(el) { var r = el.getBoundingClientRect(); return r.top > bar && r.bottom < $('#fab')[0].getBoundingClientRect().top - 8; }).pop()),
        mid: spotOf(moreButtons().sort(function(a, b) {
          var at = function(el) { var r = el.getBoundingClientRect(); return Math.abs((r.top + r.bottom) / 2 - innerHeight / 2); };
          return at(a) - at(b);
        })[0]),
        high: spotOf(moreButtons()[0]),
        menuTop: inMenu('[data-move=top]'), menuDown: inMenu('[data-move=down]'), menuBox: spotOf(taskMenu()),
        search: spot('#search'), clear: spot('#search .search-clear'),
        listMore: spot('.card.current .card-head .more'), shareItem: spot('.card.current .card-head .menu [data-list-do=share]'),
        email: spot('#share .share-add input'), role: spot('#share .share-add select'),
        // For testToday
        todayTab: spot('#list-tabs .today-tab'), doToday: inMenu('[data-move=today]'),
        todayTask: spotOf($('#cards .claire > li:not(.on-page) > .todo').filter(function() { return this.value === 'Two in L2' && this.getClientRects().length; })[0]),
        // For testViewOnlyAndMakeOwner
        circle: spot('.card.current .claire > li:eq(1) > input[type=checkbox]'), shareTitle: spot('#share h2'),
        joPick: spotOf(person('Jo Bloggs').find('.role-pick').filter(':visible')[0]), samPick: spotOf(person('sam@example.com').find('.role-pick').filter(':visible')[0]),
        dialogOk: spot('#dialog .ok'), dialogCancel: spot('#dialog .cancel') },
      // In Today, each list shown, with its tasks as they're seen, top to bottom, and the headings over them
      view: $('body').hasClass('today-view') ? 'today' : '',
      today: !$('body').hasClass('today-view') ? [] : $('#cards .card').filter(function() { return this.getClientRects().length; }).map(function() {
        var rows = $(this).find('.claire > li').filter(function() { return this.getClientRects().length; }).get().sort(function(a, b) { return a.getBoundingClientRect().top - b.getBoundingClientRect().top; });
        return this.list + ': ' + rows.map(function(li) { var h = $(li).attr('data-today'); return (h ? '[' + h + '] ' : '') + $(li).children('.todo').val(); }).join(' ');
      }).get(),
      line: $('#drop-line').is(':visible'), scrolled: Math.round($('#list-tabs')[0].scrollLeft), chosen: String(getSelection()), menu: $('.menu-open').length,
      // For testTheMenuSearchAndShare
      bar: bar, scrollY: Math.round(scrollY), shown: $('.card.current .claire > li:not(.no-match) > .todo').map(function() { return this.value; }).get(),
      taskMenu: (function() {
        var m = taskMenu();
        if (!m) return null;
        var b = m.getBoundingClientRect(), last = $(m).children(':visible').last()[0].getBoundingClientRect();
        return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), up: $(m).hasClass('up'), scrolls: m.scrollHeight > m.clientHeight + 1, scrolled: Math.round(m.scrollTop),
          lastSeen: last.top >= b.top - 1 && last.bottom <= b.bottom + 1, task: $(m).siblings('.todo').val() };
      })(),
      search: (function() {
        var box = $('#search')[0].getBoundingClientRect(), field = $('#search input')[0];
        return { words: field.value, open: box.width > 200, cross: $('#search .search-clear').is(':visible'), focused: document.activeElement === field };
      })(),
      share: (function() {
        var d = $('#share')[0];
        if (!d || !d.open) return null;
        var add = $('#share .share-add')[0].getBoundingClientRect(), field = $('#share .share-add input')[0], f = field.getBoundingClientRect(), pick = $('#share .share-add .role-menu')[0].getBoundingClientRect();
        var style = getComputedStyle(field), ctx = (window.measure = window.measure || document.createElement('canvas').getContext('2d'));
        ctx.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ');
        var room = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        return { ownLine: f.bottom <= pick.top, wide: f.width >= add.width - 1, fits: [field.scrollWidth <= field.clientWidth + 1, ctx.measureText(field.value || field.placeholder).width <= room],
          value: field.value, role: $('#share .share-role').val(), picking: document.activeElement === $('#share .share-role')[0] };
      })(),
      sharing: SHARING ? sharing() : undefined
    });
    if (now === said && Date.now() - saidAt < 500) return;
    if (tell('page', '{"me":"' + me + '","n":' + (++sent) + ',' + now.slice(1))) said = now, saidAt = Date.now(); // or again next time
  }, 100);
}, 500); });</script>`;

let page = null, touched = false, lineSeen = false, heldSeen = false, native = '';
const steps = {}, errors = [], saw = {};
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x'), path = decodeURIComponent(url.pathname), asked = url.search.slice(1);
  if (path.startsWith('/test/')) {
    let body = '';
    req.on('data', d => body += d).on('end', () => {
      let answer = '';
      if (path === '/test/page') { // the latest from this page, or the first from a new one
        const got = JSON.parse(body);
        lineSeen ||= got.line; heldSeen ||= got.tabs.some(t => t.held);
        if (!page || got.me !== page.me || got.n > page.n) page = got;
      }
      else if (path === '/test/touched') { if (req.method === 'POST') touched = true; else answer = touched ? 'yes' : ''; }
      else if (path === '/test/reset') page = null, touched = false; // the app's about to start again
      else if (path === '/test/saw') { const [what, value] = asked.split('='); saw[what] = decodeURIComponent(value || ''); console.log('  saw ' + what + ': ' + saw[what]); }
      else if (path === '/test/error') errors.push(body);
      else if (path === '/test/log') console.log('  (' + body + ')');
      else if (path === '/test/native') native = body; // what the app sees of the phone (Host/App.swift)
      else if (path === '/test/tab') { const t = page && page.tabs.find(t => t.list === asked); if (t) answer = t.x + ' ' + t.y; }
      else if (path === '/test/spot') answer = page?.spots[asked] || '';
      else if (path === '/test/step') { steps[asked] = { ...page, lineSeen, heldSeen }; lineSeen = heldSeen = false; console.log(asked + ': ' + order(asked) + JSON.stringify({ ...steps[asked], me: undefined, n: undefined, tabs: undefined, spots: undefined, phone: undefined })); }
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
// The iPhone asked for (IPHONE="iPhone Duo", say), on the newest iOS that has it. Otherwise
// the newest iOS that has an iPhone like most people's (an iPhone 18 Pro, say), not only a
// new kind, such as the iPhone Duo, whose clock is at the side (GitHub's Macs had only that
// in one iOS 27.2 on 2026-12-28)
const isPhone = d => d.productFamily === 'iPhone' || /^iPhone/.test(d.name), usual = d => /^iPhone \d+( Pro)?$/.test(d.name);
const wanted = (process.env.IPHONE || '').trim(), named = d => d.name.toLowerCase() === wanted.toLowerCase();
const runtimes = list('runtimes').filter(r => r.isAvailable && r.platform === 'iOS').sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }));
console.log('iOS here: ' + runtimes.map(r => r.version + ' (' + r.supportedDeviceTypes.filter(isPhone).map(d => d.name).join(', ') + ')').join('; '));
const runtime = wanted ? runtimes.find(r => r.supportedDeviceTypes.some(named)) : runtimes.find(r => r.supportedDeviceTypes.some(usual)) || runtimes[0];
if (!runtime) { console.log('No ' + wanted + ' here: IPHONE should be one of the iPhones above'); process.exit(1); }
const phones = runtime.supportedDeviceTypes.filter(isPhone);
const phone = wanted ? phones.find(named) : phones.filter(d => /^iPhone \d+( Pro)?$/.test(d.name)).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })).pop() || phones.filter(d => /^iPhone \d/.test(d.name))[0] || phones[0];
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
// What the phone is: its size, where iOS keeps room for its clock, camera and home bar, and
// where its status bar is
const seen = steps.start?.phone || steps['fixes-start']?.phone;
console.log('\n' + phone.name + ', iOS ' + runtime.version);
if (seen) console.log('  the page: a window of ' + seen.inner.join(' × ') + 'pt (the screen ' + seen.screen.join(' × ') + 'pt, at ' + seen.scale + 'x); the room iOS keeps (env(safe-area-inset-*)): ' +
  Object.entries(seen.insets).map(([side, n]) => side + ' ' + n).join(', ') + '; the page’s own room at the top (--top): ' + seen.top);
console.log('  the app: ' + (native || 'said nothing'));
console.log('  the clock: ' + (saw.statusBar || 'not found'));
console.log('');

const at = step => [order(step).trim(), steps[step]?.heldSeen, steps[step]?.lineSeen];
check('the touches were all made', ran, true);
check('(the lists, in Google’s order)', order('start').trim(), 'L1* L2 L3 L4 L5');
check('holding a tab and moving it right puts it there, showing a line on the way', at('dragged-to-the-end'), ['L2 L1* L3 L4 L5', true, true]);
check('...and left, without opening it', at('dragged-to-the-start'), ['L3 L2 L1* L4 L5', true, true]);
check('holding a tab without moving only opens it', at('held-only'), ['L3 L2* L1 L4 L5', true, false]);
check('a quick swipe along the tabs scrolls them, and moves none', [at('swiped-along'), steps['swiped-along']?.scrolled > 20], [['L3 L2* L1 L4 L5', false, false], true]);
check('a tap opens a list', at('tapped'), ['L3* L2 L1 L4 L5', false, false]);
check('held at the edge, the rest come into view, as far as the last', at('held-at-the-edge'), ['L2 L1 L4 L5 L3*', true, true]);
const task = step => [steps[step]?.task, steps[step]?.typing];
check('tapping a task opens its page, without the keyboard', task('task-opened'), ['Two in L3', false]);
check('Tomorrow there sets its date, without the keyboard', [task('task-date'), !!steps['task-date']?.due], [['Two in L3', false], true]);
check('...and its ⋮ opens its menu', [steps['task-menu']?.menu, steps['task-menu']?.taskMenu?.task], [1, 'Two in L3']);
check('Add subtasks adds them, however fast they’re typed', steps['task-subtasks']?.subtasks, ['Milk', 'Eggs']);
check('...and the keyboard leaves Back, the field for another and Mark completed in view', [steps['task-subtasks']?.typing, steps['task-subtasks']?.seen[1] < steps['task-subtasks']?.seen[2] - 100, steps['task-subtasks']?.fits], [true, true, true]);
check('the arrow goes back to the list', task('task-closed'), ['', false]);
check('tapping its title there edits it', task('task-title'), ['Two in L3!', true]);
check('holding a task picks it, and doesn’t open it', [task('task-held'), steps['task-held']?.picked], [['', false], 'Two in L3!']);
const added = step => [steps[step]?.task, steps[step]?.typing, steps[step]?.panel];
check('+ opens a panel on top of the keyboard, where Enter goes on to another', added('new-task'), ['Jam', true, true]);
check('...and Save puts them at the top of the list', [added('new-saved'), steps['new-saved']?.firsts], [['', false, null], ['Tea', 'Jam']]);
check('a swipe under a list’s last task goes to the list before, as one across it does', [!!steps['new-saved']?.spots?.under, at('swiped-under')], [true, ['L2 L1 L4 L5* L3', false, false]]);
// testTheMenuSearchAndShare, on My Tasks with 14 tasks. On a screen as tall as an iPhone 18
// Pro's a task's menu has room for all of it above a task low down, and below one high up. On
// a shorter one, such as the iPhone Duo's, it can have room for all of it nowhere: then it
// scrolls, as tall as the room on that side. Either way it's all on the screen, clear of the
// clock, at the top or at the side, and of the home bar.
const tall = (seen?.inner[1] || 0) >= 900;
const menu = (step, whole = tall) => {
  const s = steps[step], m = s?.taskMenu;
  if (!m) return m;
  const p = s.phone, top = Math.max(p.top, s.seen[0]) + 8, bottom = Math.min(p.inner[1] - p.insets.bottom, s.seen[0] + s.seen[1]) - 8;
  return { onScreen: m.top >= p.top && m.bottom <= s.seen[0] + s.seen[1] && m.left >= p.insets.left && m.right <= p.inner[0] - p.insets.right, up: m.up,
    ...(whole ? { scrolls: m.scrolls } : {}), fills: !m.scrolls || (m.up ? Math.abs(m.top - top) : Math.abs(m.bottom - bottom)) <= 1 };
};
const shown = step => steps[step]?.shown || [];
const insets = steps['fixes-start']?.phone?.insets || {};
check('(the page knows where the clock is, at the top or at the side, and the list is long)', [Math.max(insets.top, insets.left, insets.right) > 20, shown('fixes-start').length], [true, 14]);
check('a task’s menu low on the screen opens above it, all on the screen' + (tall ? '' : ', scrolling if it must in all the room above'), menu('menu-low'),
  { onScreen: true, up: true, ...(tall ? { scrolls: false } : {}), fills: true });
check('...and its Move to top works', [shown('menu-low-moved')[0], steps['menu-low-moved']?.menu], [steps['menu-low']?.taskMenu?.task, 0]);
check('in the middle of the screen, with no room for all of it either way, it stays on the screen and scrolls, as tall as the room it has', [menu('menu-mid', true)?.onScreen, menu('menu-mid', true)?.scrolls, menu('menu-mid')?.fills], [true, true, true]);
check('...a finger scrolls it to its last item, and not the page', [steps['menu-mid-scrolled']?.taskMenu?.scrolled > 0, steps['menu-mid-scrolled']?.taskMenu?.lastSeen, steps['menu-mid-scrolled']?.scrollY === steps['menu-mid']?.scrollY, menu('menu-mid-scrolled')?.onScreen],
  [true, true, true, true]);
check('...and its Move down works', shown('menu-mid-moved').indexOf(steps['menu-mid']?.taskMenu?.task) - shown('menu-mid').indexOf(steps['menu-mid']?.taskMenu?.task), 1);
check('high on the screen it opens below the task, all on the screen' + (tall ? '' : ', scrolling if it must in all the room below'), menu('menu-high'),
  { onScreen: true, up: false, ...(tall ? { scrolls: false } : {}), fills: true });
check('...and its Move down works', [shown('menu-high-moved')[1], steps['menu-high-moved']?.menu], [steps['menu-high']?.taskMenu?.task, 0]);
const search = step => steps[step] && { ...steps[step].search, shown: shown(step).length };
check('typing in the search opens it, with a cross, and only matching tasks show', search('search-typed'), { words: 'tw', open: true, cross: true, focused: true, shown: 2 });
check('...and tapping somewhere else leaves it open, with the words and the cross', search('search-left'), { words: 'tw', open: true, cross: true, focused: false, shown: 2 });
check('...and the cross clears it: every task shows, and the box is its icon again', search('search-cleared'), { words: '', open: false, cross: false, focused: false, shown: 14 });
const share = step => steps[step]?.share;
check('in the share dialog the email box is on a line of its own, the whole width, and a typed address fits', share('share-typed'),
  { ownLine: true, wide: true, fits: [true, true], value: 'sam.morgan@example.com', role: 'editor', picking: false });
check('...and tapping Editor opens the phone’s list of what they can do', [saw.picker === 'wheel' || saw.picker === 'menu', share('share-picker')?.picking], [true, true]);
check('...where Viewer can be chosen', share('share-chose')?.role, 'viewer');
// testToday: three lists with a task with a date (?today)
const todayIs = new Date().toLocaleDateString('en-CA'), day = step => [steps[step]?.view, steps[step]?.today];
check('the Today tab, the first, shows each list’s tasks with a date, under its name, under Overdue, Tomorrow and Later', day('today-tab'),
  ['today', ['L1: [Overdue] One in L1', 'L2: [Tomorrow] Two in L2', 'L3: [Later] Three in L3']]);
check('...where tapping a task opens its page, as in a list', task('today-task'), ['Two in L2', false]);
check('...and Do today, in its page’s menu, makes it due today', steps['today-done']?.due, todayIs);
check('...and back in Today, it’s under Today', day('today-back'), ['today', ['L1: [Overdue] One in L1', 'L2: [Today] Two in L2', 'L3: [Later] Three in L3']]);
check('a list’s tab leaves Today', [steps['today-left']?.view, order('today-left').trim()], ['', 'L1* L2 L3 L4 L5']);
// testViewOnlyAndMakeOwner (?sharing): Work is Jo's, and you can only view it; you share
// Shopping, as its owner, with Jo, who has opened it, and Sam, who hasn't yet
const s = step => steps[step]?.sharing || {};
const on = step => (steps[step]?.tabs || []).filter(t => t.on).map(t => t.list).join(' ');
const keyboard = step => !!steps[step] && steps[step].seen[1] < steps[step].seen[2] - 100;
check('a list you can only view has the eye by its name, its name can’t be changed, its circles can’t be ticked, and there’s no +',
  [on('viewer-open'), s('viewer-open').viewOnly, s('viewer-open').eye, s('viewer-open').nameLocked, s('viewer-open').circlesLocked === s('viewer-open').circles && s('viewer-open').circles > 0, s('viewer-open').plus],
  ['L3', true, true, true, true, false]);
check('...tapping a task’s circle there ticks nothing', [s('viewer-circle').ticked, steps['viewer-circle']?.picked], [0, '']);
check('...tapping a task opens its page, to read, without its ⋮ menu or Mark completed', [task('viewer-page'), steps['viewer-page']?.spots?.pageMore, s('viewer-page').pageTick],
  [['Two in L3', false], '', false]);
check('...and tapping its title there brings no keyboard, so it isn’t changed', [steps['viewer-title']?.task, keyboard('viewer-title')], ['Two in L3', false]);
check('...its menu has no Rename or Delete all completed tasks, and says Leave list', [s('viewer-menu').menu?.length > 0, s('viewer-menu').menu?.includes('rename'), s('viewer-menu').menu?.includes('delete-done'), s('viewer-menu').deleteText],
  [true, false, false, 'Leave list']);
check('...a swipe across it goes to the list before, as in any list', on('viewer-swiped'), 'L2');
check('...and nothing in it was changed, nor asked of Google', [s('owner-made').tried, ['viewer-open', 'viewer-circle', 'viewer-page', 'viewer-title', 'viewer-closed', 'viewer-menu', 'viewer-swiped'].map(step => s(step).ticked)],
  [[], [0, 0, 0, 0, 0, 0, 0]]);
const faces = step => (s(step).people || []).map(p => [p.name, p.face]);
check('in the share dialog Jo’s photo shows, and those without one have their initial, there and by the list’s name', [faces('share-open'), s('share-open').sharers],
  [[['Alex Morgan', 'initial A'], ['Jo Bloggs', 'photo'], ['sam@example.com', 'initial S']], ['photo', 'S']]);
const offers = step => (s(step).people || []).filter(p => p.offers.length).map(p => [p.name, p.offers]);
check('...Jo, who has opened it, can be made its owner, and Sam, who hasn’t yet, can’t', offers('share-open'),
  [['Jo Bloggs', ['Editor', 'Viewer', 'Make owner', 'Remove access']], ['sam@example.com', ['Editor', 'Viewer', 'Remove access']]]);
check('...as the phone’s own list for each shows', saw.ownerPicker === 'menu' ? [saw.joOffers !== '0', saw.samOffers] : saw.ownerPicker, saw.ownerPicker === 'menu' ? [true, '0'] : 'wheel');
check('choosing Make owner asks first, saying what it means', s('owner-asked').asked, { title: 'Make Jo Bloggs the owner?',
  text: '“Shopping” will be Jo’s: only Jo will be able to say who can do what in it, or delete it. You’ll be an editor, and only Jo can make you the owner again.', button: 'Make owner' });
const roles = step => (s(step).people || []).map(p => [p.name, p.role]);
check('...and Cancel changes nothing: Jo is an editor still, and you its owner', [s('owner-cancelled').asked, s('owner-cancelled').made, roles('owner-cancelled'), s('owner-cancelled').deleteText],
  [null, [], [['Alex Morgan', 'Owner'], ['Jo Bloggs', 'Editor'], ['sam@example.com', 'Editor']], 'Delete list']);
check('...and no menu is open after it: Jo’s doesn’t open again by itself, as it has nothing to give it the focus', [saw.menuAfterCancel, s('owner-cancelled').menuFocused], ['closed', false]);
check('...Make owner there makes Jo the owner, and you an editor, who can only leave the list', [s('owner-made').asked, s('owner-made').made, roles('owner-made'), s('owner-made').deleteText, s('owner-made').message],
  [null, ['L2 jo@example.com'], [['Alex Morgan', 'Editor'], ['Jo Bloggs', 'Owner'], ['sam@example.com', 'Editor']], 'Leave list', 'Jo is the owner of “Shopping” now. You’re an editor.']);
check('...and the phone’s list of what Jo could do doesn’t open again after', saw.menuAfterMade, 'closed');
console.log('  (messages shown: ' + JSON.stringify(s('owner-made').messages) + ')');
// Nothing to tap or read in the room iOS keeps at the left and right, where the iPhone Duo has its clock
const sideSteps = ['start', 'task-opened', 'task-menu', 'task-held', 'new-task', 'menu-low', 'menu-mid', 'menu-high', 'share-typed', 'share-chose', 'viewer-open', 'viewer-page', 'share-open', 'owner-asked'];
check('nothing goes under a clock at the side: the tabs, +, a task’s page and its menu, the bar for picked tasks, the panel for a new one, a task’s menu, the share dialog',
  Object.fromEntries(sideSteps.map(s => [s, steps[s]?.sides])), Object.fromEntries(sideSteps.map(s => [s, []])));
check('the phone’s own text selection stays away', Object.values(steps).map(s => s.chosen).join(''), '');
check('no page errors', errors, []);
console.log(failed ? failed + ' failed' : 'all passed');
process.exit(failed ? 1 : 0);
