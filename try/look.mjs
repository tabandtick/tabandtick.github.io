// A look at every screen and state of Tab & Tick, for defects you'd see: screenshots on
// phones and computers, light and dark, with made-up lists and people, and checks in the
// page for icons over text, clipped text, things off the side, overlaps and colours.
// Nothing leaves this computer: every request but the local page is blocked.
//
//   node try/look.mjs <out dir> [only: a device or state name to start with]
//
// Throwaway (branch try-look): it isn't one of the tests.
import { readFileSync, existsSync, statSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, dirname, extname, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startChrome } from '../tests/chrome.mjs';

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const out = resolve(process.argv[2] || 'look-out');
const only = process.argv[3] || '';
mkdirSync(out, { recursive: true });
const findingsFile = join(out, 'findings.txt');
writeFileSync(findingsFile, '');
const say = line => { appendFileSync(findingsFile, line + '\n'); };

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.webmanifest': 'application/json', '.mp4': 'video/mp4' };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '') || 'index.html';
  if (path.startsWith('look-out/')) { // the screenshots, for the review sheets
    const f = join(out, path.slice('look-out/'.length));
    if (!f.startsWith(out) || !existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': f.endsWith('.html') ? 'text/html; charset=utf-8' : 'image/png' });
    return res.end(readFileSync(f));
  }
  let file = join(repo, path);
  if (file.startsWith(repo) && existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!file.startsWith(repo) || !existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
process.on('exit', () => server.close());
const base = 'http://127.0.0.1:' + server.address().port + '/';

const port = await startChrome('look');
const wait = ms => new Promise(r => setTimeout(r, ms));

// ---- CDP: the browser, and a page in a context of its own (its own storage)

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pending = {}; const handlers = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.method) handlers.forEach(h => h(m));
    if (pending[m.id]) { pending[m.id](m); delete pending[m.id]; }
  };
  const cdp = (method, params = {}) => new Promise(r => { pending[++id] = r; ws.send(JSON.stringify({ id, method, params })); });
  return { ws, cdp, on: h => handlers.push(h) };
}
const version = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json();
const browser = await connect(version.webSocketDebuggerUrl);
say('Chrome: ' + version.Browser);

async function page() {
  const ctx = (await browser.cdp('Target.createBrowserContext', { disposeOnDetach: false })).result.browserContextId;
  const target = (await browser.cdp('Target.createTarget', { url: 'about:blank', browserContextId: ctx })).result.targetId;
  const p = await connect('ws://127.0.0.1:' + port + '/devtools/page/' + target);
  const errors = [], blocked = [];
  p.on(m => {
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Fetch.requestPaused') { // only the local page gets through
      const url = m.params.request.url, local = url.startsWith(base);
      if (!local) blocked.push(url.slice(0, 100));
      p.ws.send(JSON.stringify({ id: 1e9 + Math.floor(Math.random() * 1e8), method: local ? 'Fetch.continueRequest' : 'Fetch.failRequest', params: local ? { requestId: m.params.requestId } : { requestId: m.params.requestId, errorReason: 'BlockedByClient' } }));
    }
  });
  const js = async expr => {
    const m = await p.cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description || JSON.stringify(m.result.exceptionDetails));
    return m.result?.result?.value;
  };
  return {
    cdp: p.cdp, js, errors, blocked,
    close: async () => { try { p.ws.close(); } catch {} await browser.cdp('Target.closeTarget', { targetId: target }); await browser.cdp('Target.disposeBrowserContext', { browserContextId: ctx }); }
  };
}

// ---- Made-up lists, tasks and people

const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const at = n => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
const day = n => iso(at(n)) + 'T00:00:00.000Z'; // a due date, as Google Tasks gives it
const dl = n => { const d = at(n); return { date: { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() } }; }; // a deadline
const ago = h => new Date(Date.now() - h * 3600e3).toISOString();

const SAM_PHOTO = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#2e7d32"/><circle cx="32" cy="25" r="12" fill="#c8e6c9"/><path d="M10 64c2-16 12-24 22-24s20 8 22 24z" fill="#c8e6c9"/></svg>');
const ME = { user: 'me', email: 'alex@example.com', name: 'Alex Morgan' };
const SAM = { user: 'u2', email: 'sam.morgan@example.com', name: 'Sam Morgan', photo: SAM_PHOTO };
const JO = { user: 'u3', email: 'jo@example.com', name: 'Josephine Bloggs-Featherstonehaugh' };
const PRIYA = { user: 'u4', email: 'priya.patel@example.com', name: 'Priya Patel' };
const KIM = { user: 'u5', email: 'kim.lee.with.a.long.address@example.co.uk', name: '' };
const PENDING = { user: '', email: 'chris.newcomer@example.org', name: '', pending: true };
const person = (p, role) => ({ id: p.email, user: p.user, name: p.name || '', email: p.email, role, type: 'user', photo: p.photo || '', pending: !!p.pending });

const LISTS = [
  { id: 'L1', title: 'My Tasks' },
  { id: 'L2', title: 'Shopping' },
  { id: 'L3', title: 'Work' },
  { id: 'L4', title: 'Family calendar' },
  { id: 'L5', title: 'Holiday ideas' },
  { id: 'L6', title: 'Book club' },
];
const ROLES = { L2: 'owner', L4: 'viewer', L6: 'editor' };
const PEOPLE = {
  L2: [person(ME, 'owner'), person(SAM, 'writer'), person(JO, 'writer'), person(PRIYA, 'reader'), person(KIM, 'writer'), person(PENDING, 'writer')],
  L4: [person(SAM, 'owner'), person(ME, 'reader'), person(JO, 'writer')],
  L6: [person(PRIYA, 'owner'), person(ME, 'writer'), person(SAM, 'writer')],
};
const TASKS = {
  L1: [
    { id: 't1', title: 'Book the dentist', due: day(0), notes: 'Ask about a check-up for the kids too' },
    { id: 't2', title: 'Plan the weekend away', due: day(3) },
    { id: 't3', title: 'Train tickets to Bath', parent: 't2', due: day(1) },
    { id: 't4', title: 'Find somewhere to stay', parent: 't2', deadline: dl(5) },
    { id: 't5', title: 'Renew passport', due: day(-2), deadline: dl(-1) },
    { id: 't6', title: 'Call the plumber about the boiler, which makes a terrible banging noise every morning at six, and ask whether they can come on Saturday', notes: 'Their number is on the fridge.\nAsk for the price first, and whether the parts are in stock, as last time they had to come back twice.\nMention the radiator in the hall too.' },
    { id: 't7', title: 'Return the library books', due: day(40), deadline: dl(45), notes: 'Three of them' },
    { id: 't8', title: 'Pay the gas bill', deadline: dl(2) },
    { id: 't9', title: 'Ring Grandma' },
    { id: 't10', title: 'Get a present for Sam’s birthday', due: day(200) },
  ],
  L2: [
    { id: 's1', title: 'Bread', assignee: 'me' },
    { id: 's2', title: 'Eggs', assignee: 'u2' },
    { id: 's3', title: 'Tomatoes for the sauce on Friday', due: day(0), deadline: dl(1), assignee: 'u3', notes: 'The vine ones' },
    { id: 's4', title: 'Coffee beans', notes: 'The decaf one' },
    { id: 's5', title: 'Washing-up liquid', due: day(1), assignee: 'me' },
    { id: 's6', title: 'Birthday card for Gran', changedBy: 'u2', updated: ago(1) },
    { id: 's7', title: 'Bin bags', assignee: 'u5' },
  ],
  L3: [
    { id: 'w1', title: 'Send the quarterly report', due: day(1), deadline: dl(3) },
    { id: 'w2', title: 'Review the job applications', notes: 'Twelve so far', deadline: dl(7) },
    { id: 'w3', title: 'Book the meeting room for Thursday', deadline: dl(-3) },
    { id: 'w4', title: 'Reply to Priya about the venue' },
    { id: 'w5', title: 'Prepare the slides', due: day(2) },
  ],
  L4: [
    { id: 'f1', title: 'School play', due: day(4), assignee: 'u2', notes: 'Starts at 6. Bring a cushion.' },
    { id: 'f2', title: 'Dentist for Jo', due: day(0), assignee: 'u3', deadline: dl(2) },
    { id: 'f3', title: 'Bins out on Tuesday', due: day(2) },
  ],
  L5: [],
  L6: [
    { id: 'b1', title: 'Read chapters 4 to 7', due: day(5), assignee: 'me' },
    { id: 'b2', title: 'Pick the next book', assignee: 'u2' },
    { id: 'b3', title: 'Book a table for the meeting' },
  ],
};
const DONE = {
  L1: [
    { id: 'd1', title: 'Pay the council tax', completed: ago(1) },
    { id: 'd2', title: 'Buy stamps', completed: ago(26) },
    { id: 'd3', title: 'Water the plants', completed: ago(240) },
    { id: 'd4', title: 'The ones on the windowsill', parent: 'd3', completed: ago(240) },
    { id: 't2c', title: 'Ask Sam which weekend', parent: 't2', completed: ago(3) },
  ],
  L2: [{ id: 'sd1', title: 'Milk', completed: ago(2), changedBy: 'u2' }],
  L3: [{ id: 'wd1', title: 'Send the invoices', completed: ago(30) }],
  L4: [{ id: 'fd1', title: 'Buy the tickets', completed: ago(50), changedBy: 'u2' }],
  L5: [],
  L6: [],
};
const TIMES = { t1: 16 * 60 + 22, t3: 9 * 60 + 15, t7: 18 * 60 + 30, s3: 17 * 60, b1: 20 * 60 };
const HERE = { L2: [{ user: 'u2', row: 's4' }] };
const KEYS = [{ id: 'k1', tasklist: '', label: 'iPhone app', created_at: ago(24 * 20), last_used_at: ago(3) }, { id: 'k2', tasklist: '', label: '', created_at: ago(24 * 5), last_used_at: null }];

function data(scenario) {
  const tasks = JSON.parse(JSON.stringify(TASKS));
  if (scenario === 'nomine') for (const l in tasks) tasks[l].forEach(t => { if (t.assignee === 'me') t.assignee = 'u2'; });
  return { lists: LISTS, tasks, done: DONE, people: PEOPLE, roles: ROLES, times: TIMES, here: HERE, keys: KEYS, now: ago(48) };
}

// ---- In the page: the made-up Google and server, then logged in (see the store screenshots)

function setup(D) {
  var n = 0, TASKS = {}, DONE = {};
  Object.keys(D.tasks).forEach(function(l) { TASKS[l] = D.tasks[l].map(function(t) { return Object.assign({ status: 'needsAction', position: String(10000 + n++), updated: D.now }, t); }); });
  Object.keys(D.done).forEach(function(l) { DONE[l] = D.done[l].map(function(t) { return Object.assign({ status: 'completed', position: String(10000 + n++), updated: t.completed }, t); }); });
  window.send = function(method, path, body, done) {
    var answer = {}, m = path.match(/lists\/([^/?]+)\/tasks/);
    if (path.indexOf('users/@me/lists?') === 0) answer = { items: D.lists.map(function(l) { return { id: l.id, title: l.title }; }) };
    else if (path === 'users/@me/lists/@default') answer = { id: 'L1' };
    else if (m && method === 'GET') { var id = decodeURIComponent(m[1]); answer = { items: /showCompleted=true/.test(path) ? (DONE[id] || []).concat(TASKS[id] || []) : (TASKS[id] || []) }; }
    else if (method === 'POST') answer = Object.assign({ id: 'new' + (++n), status: 'needsAction', position: '00000', updated: new Date().toISOString() }, body);
    else if (body) answer = body;
    setTimeout(function() { if (done) done(answer); }, 5);
  };
  auth.token = function() { return null; };
  auth.silent = function() {};
  auth.canShare = true;
  auth.canSwitch = true;
  var P = D.people, ROLES = D.roles;
  shared.start = function(done) { if (done) setTimeout(done, 0); };
  shared.started = function() { return true; };
  shared.inCloud = function() { return true; };
  shared.isShared = function(id) { return !!ROLES[id]; };
  shared.viewOnly = function(id) { return ROLES[id] === 'viewer'; };
  shared.hubOf = function(id) { return ROLES[id] ? 'hub-' + id : null; };
  shared.copyOf = function(id) { return ROLES[id] ? { hub: 'hub-' + id, wanted: true, tasklist: id } : null; };
  shared.withGoogle = function(ls) { return ls.map(function(l) { var r = ROLES[l.id]; return r ? Object.assign({}, l, { shared: true, hub: 'hub-' + l.id, canShare: true, owned: r === 'owner', viewOnly: r === 'viewer' }) : l; }); };
  shared.people = function(id, done) { done(P[id] || []); };
  shared.who = function(id, user) { return (P[id] || []).filter(function(p) { return p.user === user; })[0] || null; };
  shared.me = function() { return 'me'; };
  shared.here = function(id) { return (D.here[id] || []).map(function(h) { return { person: shared.who(id, h.user), row: { id: h.row } }; }); };
  shared.showing = shared.editing = shared.poke = shared.told = shared.check = function() {};
  shared.listOrder = function(done) { done(null); };
  shared.setListOrder = function(ids, done) { if (done) done(new Date().toISOString()); };
  shared.taskTimes = function(done) { done(D.times); };
  shared.setTaskTime = function(a, b, c, done) { if (done) done(); };
  shared.assign = function(l, t, u, done) { if (done) setTimeout(done, 0); };
  shared.link = function(id) { return 'https://tabandtick.com/join/#list=hub-' + id; };
  shared.voiceKeys = function(done) { done(D.keys); };
  shared.makeVoiceKey = function(l, label, done) { done({ key: 'tt_7Kq2mZ9xVbN4pR8sLw3eYc6uHjA1' }); };
  shared.annotate = function(path, items, done) { done(); };
  shared.request = function(m, p, b, done) { if (done) done({}); };
  if (window.cloud) cloud.reminders = function(email, body, done) { setTimeout(function() { done({ on: true, at: 540, assigned: true, shared: true, allowed: true }); }, 0); };
  loggedOut(false);
  showHome(false);
  start();
}

function afterSetup() {
  showProfile({ name: 'Alex Morgan', email: 'alex@example.com' });
  if (document.activeElement) document.activeElement.blur();
  hideMessage();
}

// On a computer, as with a mouse: headless Chrome has none, so (hover: hover) never matches and
// the handles and ⋮ buttons that show on hover would show on every row. Its rules apply outright.
function asMouse() {
  var n = 0;
  Array.prototype.forEach.call(document.styleSheets, function(sheet) {
    var rules;
    try { rules = sheet.cssRules; } catch (e) { return; }
    for (var i = rules.length - 1; i >= 0; i--) {
      var r = rules[i];
      if (!(r instanceof CSSMediaRule)) continue;
      var c = r.conditionText.replace(/\s+/g, ' ').trim();
      if (c === '(hover: hover)') {
        var inner = Array.prototype.map.call(r.cssRules, function(x) { return x.cssText; });
        sheet.deleteRule(i);
        inner.reverse().forEach(function(t) { sheet.insertRule(t, i); });
        n++;
      } else if (c === '(hover: none)' || c === '(pointer: coarse)') { sheet.deleteRule(i); n++; }
    }
  });
  return n;
}

// ---- The checks, in the page. Each gives { check, where, what }.

function checks(opts) {
  var out = [], de = document.documentElement, W = de.clientWidth, H = innerHeight;
  function desc(el) {
    if (!el || el.nodeType !== 1) return '?';
    var s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    var cls = Array.prototype.filter.call(el.classList, function(c) { return !/^(on|focus|hover)$/.test(c); }).slice(0, 3);
    if (cls.length) s += '.' + cls.join('.');
    return s;
  }
  function path(el) { var parts = []; for (var e = el; e && e !== document.body && parts.length < 5; e = e.parentElement) parts.unshift(desc(e)); return parts.join(' > '); }
  function vis(el) { return el.checkVisibility ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true; }
  function inter(a, b) { var w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top); return w > 0 && h > 0 ? { w: w, h: h } : null; }
  function onScreen(r) { return r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < H && r.right > 0 && r.left < W; }
  function r2(r) { return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(','); }
  function add(check, el, what) { out.push({ check: check, where: path(el), what: what }); }
  function skip(el) { return !!el.closest('.sr-only, #card-template, script, style, template') || (!opts.print && !!el.closest('#print')); }
  function opacityOf(el) { var o = 1; for (var e = el; e; e = e.parentElement) o *= +getComputedStyle(e).opacity; return o; }

  // Every visible piece of text
  var texts = [], walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (var node; (node = walker.nextNode());) {
    if (!node.data.trim()) continue;
    var parent = node.parentElement;
    if (!parent || skip(parent) || !vis(parent)) continue;
    var range = document.createRange();
    range.selectNodeContents(node);
    var rects = Array.prototype.filter.call(range.getClientRects(), function(r) { return r.width > 1 && r.height > 1; });
    if (!rects.length) continue;
    var shown = rects.map(function(r) { // as much of it as isn't hidden by a box it's in (an ellipsis, say)
      var c = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      for (var a = parent; a && a !== document.body; a = a.parentElement) {
        var acs = getComputedStyle(a);
        if (acs.overflowX === 'visible' && acs.overflowY === 'visible') continue;
        var ab = a.getBoundingClientRect(), l = ab.left + a.clientLeft, t = ab.top + a.clientTop;
        if (acs.overflowX !== 'visible') { c.left = Math.max(c.left, l); c.right = Math.min(c.right, l + a.clientWidth); }
        if (acs.overflowY !== 'visible') { c.top = Math.max(c.top, t); c.bottom = Math.min(c.bottom, t + a.clientHeight); }
      }
      return c;
    }).filter(function(c) { return c.right - c.left > 1 && c.bottom - c.top > 1; });
    texts.push({ node: node, el: parent, rects: rects, shown: shown, text: node.data.trim().slice(0, 50) });
  }

  // (a) an icon over words in the same button, chip, label or row
  var BOX = 'button, a, label, [role=menuitem], [role=menuitemradio], [role=tab], .chip, li, p, h1, h2, h3, dt, dd, .meta, .view-label, .page-where, .card-head, .page-top, .page-bar, .page-panel, header';
  document.querySelectorAll('svg, img, .face').forEach(function(icon) {
    if (icon.parentElement && icon.parentElement.closest('svg')) return;
    if (skip(icon) || !vis(icon)) return;
    var r = icon.getBoundingClientRect();
    if (!onScreen(r) || r.width < 6 || r.height < 6) return;
    var box = icon.parentElement && icon.parentElement.closest(BOX) || icon.parentElement;
    texts.forEach(function(t) {
      if (!box.contains(t.node) || icon.contains(t.node)) return;
      if (icon.classList.contains('face') && t.el.closest('.face')) return; // faces in a row overlap on purpose
      t.shown.forEach(function(tr) {
        var i = inter(r, tr);
        if (i && i.w > 1.5 && i.h > 1.5) add('icon-over-text', icon, '"' + t.text + '" (' + t.el.tagName.toLowerCase() + ') overlapped ' + Math.round(i.w) + 'x' + Math.round(i.h) + 'px, icon at ' + r2(r) + ', text at ' + r2(tr));
      });
    });
    // and over what's typed in a field
    box.querySelectorAll('input:not([type=checkbox]):not([type=radio]), textarea, select').forEach(function(f) {
      if (!vis(f) || f.contains(icon)) return;
      var cs = getComputedStyle(f), fr = f.getBoundingClientRect(), value = f.tagName === 'SELECT' ? (f.selectedOptions[0] || {}).text : (f.value || f.placeholder);
      if (!value) return;
      var c = document.createElement('canvas').getContext('2d');
      c.font = cs.font;
      var left = fr.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft);
      var right = fr.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
      var textRight = f.tagName === 'TEXTAREA' ? right : Math.min(right, left + c.measureText(value).width);
      var top = fr.top + parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop), bottom = fr.bottom - parseFloat(cs.borderBottomWidth) - parseFloat(cs.paddingBottom);
      var i = inter(r, { left: left, right: textRight, top: top, bottom: bottom });
      if (i && i.w > 1.5 && i.h > 1.5) add('icon-over-field-text', icon, desc(f) + ' "' + value.slice(0, 30) + '" overlapped ' + Math.round(i.w) + 'x' + Math.round(i.h) + 'px');
    });
  });

  // (b) wider than the screen
  if (de.scrollWidth > de.clientWidth + 1) add('page-scrolls-sideways', de, 'scrollWidth ' + de.scrollWidth + ' > ' + de.clientWidth);
  if (document.body.scrollWidth > de.clientWidth + 1) add('body-wider-than-screen', document.body, 'scrollWidth ' + document.body.scrollWidth + ' > ' + de.clientWidth);
  var wide = [];
  document.querySelectorAll('body *').forEach(function(el) {
    if (skip(el) || !vis(el)) return;
    var r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || (r.right <= W + 1 && r.left >= -1)) return;
    for (var a = el.parentElement; a && a !== document.body; a = a.parentElement) { var o = getComputedStyle(a).overflowX; if (o !== 'visible') return; }
    if (wide.some(function(w) { return w.contains(el); })) return;
    wide.push(el);
    add('off-the-side', el, 'box ' + r2(r) + ' in a screen ' + W + ' wide');
  });

  // (c) words cut off by a box that hides what doesn't fit
  texts.forEach(function(t) {
    for (var a = t.el; a && a !== de; a = a.parentElement) {
      var cs = getComputedStyle(a), ox = cs.overflowX, oy = cs.overflowY;
      if (ox === 'visible' && oy === 'visible') continue;
      var ar = a.getBoundingClientRect(), left = ar.left + a.clientLeft, top = ar.top + a.clientTop, right = left + a.clientWidth, bottom = top + a.clientHeight;
      if (a === document.body) break;
      var cutX = t.rects.some(function(r) { return r.left < left - 1 || r.right > right + 1; }), cutY = t.rects.some(function(r) { return r.top < top - 1 || r.bottom > bottom + 1; });
      var scrolls = /auto|scroll/;
      if ((cutX && scrolls.test(ox)) || (cutY && scrolls.test(oy))) return; // scrolled away: fine
      if (cutX && /hidden|clip/.test(ox)) {
        var ell = false;
        for (var e = t.el; e && e !== a.parentElement; e = e.parentElement) if (getComputedStyle(e).textOverflow === 'ellipsis') ell = true;
        if (!ell) add('text-cut-sideways', t.el, '"' + t.text + '" cut by ' + desc(a) + ' (' + r2(t.rects[0]) + ' in ' + [left, top, right - left, bottom - top].map(Math.round).join(',') + ')');
        return;
      }
      if (cutY && /hidden|clip/.test(oy)) {
        if (getComputedStyle(a).webkitLineClamp !== 'none' && getComputedStyle(a).webkitLineClamp) return; // clamped on purpose (with …)
        add('text-cut-top-or-bottom', t.el, '"' + t.text + '" cut by ' + desc(a) + ' (' + r2(t.rects[t.rects.length - 1]) + ' in ' + [left, top, right - left, bottom - top].map(Math.round).join(',') + ')');
        return;
      }
    }
  });
  // A task's title or notes taller than its box; a select whose choice doesn't fit
  document.querySelectorAll('textarea').forEach(function(f) {
    if (skip(f) || !vis(f) || !f.value) return;
    var cs = getComputedStyle(f);
    if (f.scrollHeight > f.clientHeight + 2 && cs.overflowY !== 'auto' && cs.overflowY !== 'scroll') add('textarea-cut', f, '"' + f.value.slice(0, 40) + '" needs ' + f.scrollHeight + 'px, has ' + f.clientHeight);
  });
  document.querySelectorAll('select').forEach(function(f) {
    if (skip(f) || !vis(f)) return;
    var cs = getComputedStyle(f), c = document.createElement('canvas').getContext('2d'), text = (f.selectedOptions[0] || {}).text || '';
    c.font = cs.font;
    var room = f.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), need = c.measureText(text).width;
    if (need > room + 1) add('select-text-cut', f, '"' + text + '" needs ' + Math.round(need) + 'px, has ' + Math.round(room));
  });
  document.querySelectorAll('input[type=text], input[type=email], input[type=search], textarea').forEach(function(f) {
    if (skip(f) || !vis(f) || f.value || !f.placeholder) return;
    var cs = getComputedStyle(f), c = document.createElement('canvas').getContext('2d');
    c.font = cs.font;
    var room = f.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), need = c.measureText(f.placeholder).width;
    if (need > room + 1 && f.tagName !== 'TEXTAREA') add('placeholder-cut', f, '"' + f.placeholder + '" needs ' + Math.round(need) + 'px, has ' + Math.round(room));
  });
  document.querySelectorAll('input[type=text], input[type=email], input[type=search]').forEach(function(f) {
    if (skip(f) || !vis(f) || !f.readOnly || !f.value) return;
    if (f.scrollWidth > f.clientWidth + 1) add('readonly-field-cut', f, '"' + f.value.slice(0, 40) + '" needs ' + f.scrollWidth + 'px, has ' + f.clientWidth);
  });

  // (d) side by side things that overlap: chips in a row, buttons in a bar
  var seen = new Set();
  document.querySelectorAll('body *').forEach(function(p) {
    if (skip(p) || seen.has(p) || !vis(p) || p.closest('svg')) return;
    var kids = Array.prototype.filter.call(p.children, function(k) {
      if (!vis(k)) return false;
      var cs = getComputedStyle(k);
      if (cs.position === 'absolute' || cs.position === 'fixed' || cs.display === 'contents' || k.tagName === 'DIALOG') return false;
      if (k.classList.contains('face') && p.classList.contains('sharers')) return false; // stacked on purpose
      var r = k.getBoundingClientRect();
      return r.width > 2 && r.height > 2 && onScreen(r);
    });
    if (kids.length < 2) return;
    for (var i = 0; i < kids.length; i++) for (var j = i + 1; j < kids.length; j++) {
      var ra = kids[i].getClientRects(), rb = kids[j].getClientRects(), hit = null;
      for (var x = 0; x < ra.length && !hit; x++) for (var y = 0; y < rb.length && !hit; y++) { var it = inter(ra[x], rb[y]); if (it && it.w > 2 && it.h > 2) hit = it; }
      if (hit) add('siblings-overlap', kids[i], desc(kids[j]) + ' overlaps it by ' + Math.round(hit.w) + 'x' + Math.round(hit.h) + 'px');
    }
  });
  // something laid over words beside it: an absolute button or icon on a label
  document.querySelectorAll('body *').forEach(function(el) {
    if (skip(el) || !vis(el)) return;
    var cs = getComputedStyle(el);
    if (cs.position !== 'absolute' || el.classList.contains('face') || el.closest('svg') || el.matches('.menu, .people-menu, nav#side, dialog, #message, #pick-bar, .panel-scrim')) return;
    var r = el.getBoundingClientRect();
    if (!onScreen(r) || r.width < 4 || r.height < 4 || r.width > W * 0.8) return;
    var p = el.parentElement;
    texts.forEach(function(t) {
      if (!p.contains(t.node) || el.contains(t.node)) return;
      t.shown.forEach(function(tr) {
        var i = inter(r, tr);
        if (!i || i.w <= 2 || i.h <= 2) return;
        var x = Math.max(r.left, tr.left) + i.w / 2, y = Math.max(r.top, tr.top) + i.h / 2, top = document.elementFromPoint(x, y);
        if (top && (top === el || el.contains(top))) add('absolute-over-text', el, '"' + t.text + '" under it by ' + Math.round(i.w) + 'x' + Math.round(i.h) + 'px');
      });
    });
  });

  // (e) colours: words hard to read, light boxes in dark, controls drawn in the other theme
  function rgba(s) { var m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; var v = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1 }; }
  function lum(c) { return [c.r, c.g, c.b].map(function(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }).reduce(function(s, v, i) { return s + v * [0.2126, 0.7152, 0.0722][i]; }, 0); }
  function over(top, under) { var a = top.a; return { r: top.r * a + under.r * (1 - a), g: top.g * a + under.g * (1 - a), b: top.b * a + under.b * (1 - a), a: 1 }; }
  function background(el) {
    var layers = [];
    for (var e = el; e; e = e.parentElement) {
      var cs = getComputedStyle(e);
      if (cs.backgroundImage !== 'none' && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName)) return null; // a picture or gradient: not judged
      var c = rgba(cs.backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
      if (e.tagName === 'DIALOG' && e.open) break;
    }
    var col = { r: 255, g: 255, b: 255, a: 1 };
    if (!layers.length || layers[layers.length - 1].a < 1) col = rgba(getComputedStyle(de).backgroundColor) || col;
    for (var i = layers.length - 1; i >= 0; i--) col = over(layers[i], col);
    return col;
  }
  var judged = new Set();
  texts.forEach(function(t) {
    if (judged.has(t.el)) return;
    judged.add(t.el);
    var r = t.rects[0];
    if (!onScreen(r)) return;
    var bg = background(t.el);
    if (!bg) return;
    var fg = rgba(getComputedStyle(t.el).color);
    if (!fg) return;
    fg.a *= opacityOf(t.el);
    var c = over(fg, bg), l1 = lum(c), l2 = lum(bg), ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    var disabled = !!t.el.closest(':disabled, [aria-disabled=true]');
    if (ratio < 3 && !disabled) add('low-contrast', t.el, '"' + t.text + '" ' + ratio.toFixed(2) + ':1, ' + getComputedStyle(t.el).color + ' on ' + 'rgb(' + [bg.r, bg.g, bg.b].map(Math.round).join(',') + ')');
  });
  if (opts.dark) {
    document.querySelectorAll('body *').forEach(function(el) {
      if (skip(el) || !vis(el) || el.closest('#message, .face, .demo, img, video')) return;
      var c = rgba(getComputedStyle(el).backgroundColor);
      if (!c || c.a < 0.5) return;
      var r = el.getBoundingClientRect();
      if (!onScreen(r) || r.width * r.height < 300) return;
      if (lum(c) > 0.6) add('light-box-in-dark', el, getComputedStyle(el).backgroundColor + ' box ' + r2(r));
    });
  }
  document.querySelectorAll('input, select, textarea, button').forEach(function(f) {
    if (skip(f) || !vis(f)) return;
    var r = f.getBoundingClientRect();
    if (!onScreen(r)) return;
    var cs = getComputedStyle(f).colorScheme;
    if (opts.dark !== null && !/dark|light/.test(cs)) return;
    if (opts.dark && !/dark/.test(cs) && /INPUT|SELECT|TEXTAREA/.test(f.tagName)) add('control-in-light-scheme', f, 'color-scheme ' + cs);
    if (opts.dark === false && /^dark$/.test(cs.trim())) add('control-in-dark-scheme', f, 'color-scheme ' + cs);
  });

  // (f) words under an iPhone's clock and battery
  if (opts.topInset) texts.forEach(function(t) {
    t.rects.forEach(function(r) {
      if (r.top >= opts.topInset - 2 || r.bottom <= 0) return;
      var top = document.elementFromPoint(r.left + r.width / 2, Math.max(1, (r.top + Math.min(r.bottom, opts.topInset)) / 2));
      if (top && (top === t.el || t.el.contains(top) || top.contains(t.el))) add('under-status-bar', t.el, '"' + t.text + '" at ' + r2(r) + ', the status bar is ' + opts.topInset + 'px');
    });
  });

  // (g) broken pictures
  document.querySelectorAll('img').forEach(function(img) {
    if (skip(img) || !vis(img)) return;
    if (img.complete && !img.naturalWidth) add('broken-image', img, img.src.slice(0, 80));
  });

  // (h) open menus and dialogs: all on the screen
  document.querySelectorAll('.menu-open > .menu, .menu-open > .people-menu, dialog[open], #pick-bar, #message').forEach(function(m) {
    if (!vis(m)) return;
    var r = m.getBoundingClientRect();
    if (r.width < 2) return;
    if (r.top < -1 || r.left < -1 || r.bottom > H + 1 || r.right > W + 1) add('menu-off-screen', m, 'box ' + r2(r) + ' in ' + W + 'x' + H);
    if (m.scrollHeight > m.clientHeight + 2 && /hidden|clip/.test(getComputedStyle(m).overflowY)) add('menu-cut', m, 'needs ' + m.scrollHeight + 'px, has ' + m.clientHeight);
  });

  // What's shown, to see the state is the one meant
  var a = document.activeElement, ar = a && a.getBoundingClientRect(), $ = window.jQuery || function() { return { filter: function() { return { length: 0 }; }, text: function() { return ''; }, attr: function() { return ''; }, map: function() { return { get: function() { return []; } }; }, val: function() { return ''; } }; };
  var state = {
    html: de.className, body: document.body.className,
    coarse: matchMedia('(pointer: coarse)').matches, hover: matchMedia('(hover: hover)').matches, dark: de.classList.contains('dark'),
    rows: $('#cards ul.list > li').filter(function() { return this.offsetParent && this.getBoundingClientRect().height > 0; }).length,
    tab: $('#list-tabs .tab.on').text(), dialog: $('dialog[open]').attr('id') || '', menu: $('.menu-open').map(function() { return desc(this); }).get().join(' '),
    page: $('li.on-page > .todo').val() || '', focus: a && a !== document.body ? desc(a) + ' at ' + r2(ar) + (a.matches(':focus-visible') ? ' (ring)' : '') : '',
    scrollY: Math.round(scrollY), height: de.scrollHeight
  };
  return { hits: out, state: state };
}

// ---- Devices, themes and states

const DEVICES = {
  iphone: { w: 402, h: 874, dpr: 2, mobile: true, app: 'ios', locale: 'en-US', inset: { top: 62, bottom: 34 }, platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 TabAndTick/1.1.33' },
  android: { w: 412, h: 915, dpr: 2, mobile: true, app: 'android', locale: 'en-GB', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 16; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36 TabAndTick/1.1.33' },
  computer: { w: 1440, h: 900, dpr: 1, mobile: false, locale: 'en-GB', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36' },
  narrow: { w: 800, h: 900, dpr: 1, mobile: false, locale: 'en-US', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36' },
};
const PHONES = ['iphone', 'android'], COMPUTERS = ['computer', 'narrow'];
// light: the device light, nothing chosen; dark: the device dark; chose-*: chosen in the account menu, the device the other way
const THEMES = { light: { device: 'light', chosen: '' }, dark: { device: 'dark', chosen: '' }, 'chose-dark': { device: 'light', chosen: 'dark' }, 'chose-light': { device: 'dark', chosen: 'light' } };

// A task's details: its page on a phone, the row being edited on a computer
const details = id => `(function() {
  var row = $(document.getElementById('${id}')).parent();
  if (taskPage.phone()) return taskPage.open(row);
  var card = row.closest('.card')[0]; if (card) card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  var t = row.children('.todo'); t.focus(); t[0].setSelectionRange(t.val().length, t.val().length);
})()`;
const showCard = id => `(function() { var c = cardFor('${id}')[0]; if (c && !taskPage.phone()) c.scrollIntoView({ block: 'nearest', inline: 'nearest' }); })()`;

// Each: steps of [js, wait after], on which devices, its list's tab, and more
const STATES = [
  { name: 'list', tab: 'L1', full: true, chose: true },
  { name: 'list-all', tab: 'L1', full: true, allLists: true, on: ['computer'] },
  { name: 'completed', tab: 'L1', full: true, steps: [[`toggleDone(cardFor('L1'))`, 900], [`(function() { var d = cardFor('L1').find('.done')[0]; d.scrollIntoView({ block: 'end' }); })()`, 300]] },
  { name: 'scrolled', tab: 'L1', on: PHONES, steps: [[`window.scrollTo(0, 260)`, 300]] },
  { name: 'details-all', tab: 'L2', chose: true, steps: [[details('s3'), 700]] },
  { name: 'details-mine', tab: 'L1', steps: [[details('t7'), 700]] },
  { name: 'details-date-only', tab: 'L1', steps: [[details('t2'), 700]] },
  { name: 'details-none', tab: 'L1', steps: [[details('t9'), 700]] },
  { name: 'details-overdue', tab: 'L1', steps: [[details('t5'), 700]] },
  { name: 'details-long', tab: 'L1', steps: [[details('t6'), 700]] },
  { name: 'details-shared-none', tab: 'L2', steps: [[details('s4'), 700]] },
  { name: 'details-view-only', tab: 'L4', steps: [[details('f2'), 700]] },
  { name: 'assign-menu', tab: 'L2', steps: [[details('s3'), 700], [`openAssign($('#s3').parent())`, 400]] },
  { name: 'add', tab: 'L1', steps: [[`newTask(currentCard())`, 700]] },
  { name: 'add-lines', tab: 'L1', on: PHONES, steps: [[`newTask(currentCard())`, 600], [`$('.page-panel [data-line=notes]').click(); $('.page-panel [data-line=dates]').click(); $('.page-panel [data-line=deadlines]').click()`, 600]] },
  { name: 'list-menu', tab: 'L1', steps: [[`openMenu(cardFor('L1').find('.card-head'))`, 300]] },
  { name: 'shared-list-menu', tab: 'L2', steps: [[showCard('L2'), 100], [`openMenu(cardFor('L2').find('.card-head'))`, 300]] },
  { name: 'task-menu', tab: 'L1', steps: [[`openMenu($('#t5').parent())`, 300]] },
  { name: 'account-menu', tab: 'L1', chose: true, steps: [[`$('#account-button').trigger('click')`, 300]] },
  { name: 'sort-date', tab: 'L1', steps: [[`chooseSort(cardFor('L1'), 'date')`, 500]] },
  { name: 'sort-deadline', tab: 'L3', steps: [[`chooseSort(cardFor('L3'), 'deadline'); chooseSort(cardFor('L1'), 'deadline')`, 500], [showCard('L3'), 100]] },
  { name: 'shared-owner', tab: 'L2', chose: true, steps: [[showCard('L2'), 200]] },
  { name: 'view-only', tab: 'L4', steps: [[showCard('L4'), 200]] },
  { name: 'editor-list', tab: 'L6', steps: [[showCard('L6'), 200]] },
  { name: 'share-owner', tab: 'L2', chose: true, steps: [[`shareList('L2')`, 500]] },
  { name: 'share-owner-typed', tab: 'L2', steps: [[`shareList('L2')`, 400], [`$('#share input[type=email]').val('someone.new@example.com').trigger('input'); $('#share .share-role').val('viewer')`, 300]] },
  { name: 'share-editor', tab: 'L6', steps: [[`shareList('L6')`, 500]] },
  { name: 'share-viewer', tab: 'L4', steps: [[`shareList('L4')`, 500]] },
  { name: 'new-shared-dialog', tab: 'L1', steps: [[`askSharedList()`, 500]] },
  { name: 'reminders', tab: 'L1', chose: true, steps: [[`reminders.show()`, 700]] },
  { name: 'siri', tab: 'L1', steps: [[`showSiri()`, 400], [`$('#siri .make').click()`, 400]] },
  { name: 'shortcuts', tab: 'L1', on: COMPUTERS, steps: [[`showShortcuts()`, 400]] },
  { name: 'assigned', tab: 'L1', chose: true, steps: [[`viewAssigned(true)`, 600]] },
  { name: 'assigned-none', tab: 'L1', scenario: 'nomine', steps: [[`viewAssigned(true)`, 600]] },
  { name: 'empty-list', tab: 'L5', steps: [[showCard('L5'), 200]] },
  { name: 'search', tab: 'L1', steps: [[`$('#search input').val('book').trigger('input')`, 500]] },
  { name: 'search-none', tab: 'L1', steps: [[`$('#search input').val('zebra').trigger('input')`, 500]] },
  { name: 'picked', tab: 'L1', on: PHONES, steps: [[`touchPick($('#t1').parent()); togglePick($('#t5').parent())`, 400]] },
  { name: 'message', tab: 'L1', steps: [[`showMessage('Deleted “Call the plumber about the boiler, which makes a terrible banging noise”', 'Undo', function() {}, 60000)`, 400]] },
  { name: 'rename-dialog', tab: 'L1', steps: [[`ask({ title: 'Rename list', field: 'My Tasks', button: 'Rename' }, function() {})`, 400]] },
  { name: 'delete-dialog', tab: 'L1', steps: [[`ask({ title: 'Delete “My Tasks”?', text: 'Its 10 open tasks and 5 completed ones will be deleted too.', button: 'Delete', danger: true }, function() {})`, 400]] },
  { name: 'side', tab: 'L1', on: ['narrow', ...PHONES], hidden: ['L3'], steps: [[`taskPage.phone() ? $('.hidden-tab').click() : $('#side-toggle').click()`, 500]] },
  { name: 'side-closed', tab: 'L1', on: ['computer'], steps: [[`$('#side-toggle').click()`, 400]] },
  { name: 'print', tab: 'L1', on: COMPUTERS, print: true, full: true, steps: [[`toggleDone(cardFor('L1'))`, 800], [`printing = cardFor('L1'); fillPrint()`, 300]] },
  { name: 'home', home: true, full: true, chose: 'phones' },
  ...['support', 'privacy', 'terms', 'it-admins', 'join', 'signed-in', 'siri'].map(p => ({ name: 'page-' + p, url: p + '/', static: true, full: true })),
];

async function shoot(deviceName, state, themeName) {
  const device = DEVICES[deviceName], theme = THEMES[themeName];
  const name = deviceName + '/' + state.name + '--' + themeName;
  const p = await page();
  const { cdp, js } = p;
  let mouseRules = null;
  try {
    await cdp('Page.enable');
    await cdp('Runtime.enable');
    await cdp('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    await cdp('Emulation.setDeviceMetricsOverride', { width: device.w, height: device.h, deviceScaleFactor: device.dpr, mobile: device.mobile });
    if (device.mobile) await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    if (device.inset) {
      const r = await cdp('Emulation.setSafeAreaInsetsOverride', { insets: { top: device.inset.top, topMax: device.inset.top, bottom: device.inset.bottom, bottomMax: device.inset.bottom, left: 0, leftMax: 0, right: 0, rightMax: 0 } });
      if (r.error && !shoot.insetSaid) { shoot.insetSaid = true; say('Safe area insets not emulated: ' + JSON.stringify(r.error) + ' (falling back to --top)'); }
      device.insetWorks = !r.error;
    }
    await cdp('Emulation.setUserAgentOverride', { userAgent: device.ua, platform: device.platform, acceptLanguage: device.locale });
    await cdp('Emulation.setLocaleOverride', { locale: device.locale });
    await cdp('Emulation.setTimezoneOverride', { timezoneId: 'Europe/London' });
    const media = state.print ? 'print' : '';
    await cdp('Emulation.setEmulatedMedia', { media, features: [{ name: 'prefers-color-scheme', value: theme.device }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
    const ls = {
      'tabandtick-logged-out': '1', 'tabandtick-tab': state.tab || 'L1', 'tabandtick-view': '',
      'tabandtick-account': JSON.stringify('alex@example.com'),
      'tabandtick-accounts': JSON.stringify([{ email: 'alex@example.com', name: 'Alex Morgan', picture: '' }, { email: 'alex.morgan@work.example', name: 'Alex Morgan (work)', picture: '' }]),
      ['tabandtick-seen:alex@example.com:L2']: String(Date.now() - 2 * 864e5),
      ['tabandtick-reminders:alex@example.com']: JSON.stringify({ on: true, at: 540, assigned: true, shared: true }),
    };
    if (theme.chosen) ls['tabandtick-theme'] = theme.chosen;
    let hidden = state.hidden;
    if (!hidden && deviceName === 'computer' && !state.allLists && !state.static && !state.home) { // three lists, as they fit side by side (see list-all for six)
      const shown = [...new Set([state.tab || 'L1', 'L1', 'L2', 'L4'])].slice(0, 3);
      hidden = LISTS.map(l => l.id).filter(id => !shown.includes(id));
    }
    if (hidden) ls['tabandtick-hidden:alex@example.com'] = JSON.stringify(hidden);
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
      ${device.app && !state.static ? `window.tabandtickApp = { platform: ${JSON.stringify(device.app)}, version: '1.1.33', post: function() {} };` : ''}
      try { localStorage.clear(); var ls = ${JSON.stringify(ls)}; for (var k in ls) localStorage.setItem(k, ls[k]); } catch (e) {}
      try { navigator.serviceWorker.register = function() { return new Promise(function() {}); }; } catch (e) {}
      ${device.inset && !device.insetWorks ? `document.addEventListener('DOMContentLoaded', function() { document.documentElement.style.setProperty('--top', '${device.inset.top}px'); });` : ''}
    ` });
    await cdp('Page.navigate', { url: base + (state.url || '') });
    for (let i = 0; i < 100; i++) { if (await js(`document.readyState === 'complete'`).catch(() => false)) break; await wait(100); }
    await wait(400);
    if (!device.mobile) mouseRules = await js(`(${asMouse})()`);
    if (!state.static && !state.home) {
      await js(`(${setup})(${JSON.stringify(data(state.scenario))}); true`);
      await wait(900);
      await js(`(${afterSetup})(); true`);
      await wait(200);
    }
    for (const [step, ms] of state.steps || []) {
      try { await js(step + '; true'); } catch (e) { p.errors.push('step: ' + String(e.message).split('\n')[0]); }
      await wait(ms);
    }
    await wait(400);
    let result = { hits: [], state: {} };
    try {
      result = await js(`(${checks})(${JSON.stringify({ dark: state.static || state.home ? (theme.device === 'dark') : (theme.chosen ? theme.chosen === 'dark' : theme.device === 'dark'), topInset: device.inset && device.app && !state.static ? device.inset.top : 0, print: !!state.print })})`);
    } catch (e) { p.errors.push('checks: ' + String(e.message).split('\n')[0]); }
    const file = join(out, name + '.png');
    mkdirSync(dirname(file), { recursive: true });
    const shot = await cdp('Page.captureScreenshot', { format: 'png' });
    writeFileSync(file, Buffer.from(shot.result.data, 'base64'));
    if (state.full) {
      const m = await cdp('Page.getLayoutMetrics');
      const hgt = Math.min(Math.ceil(m.result.cssContentSize.height), 6000);
      if (hgt > device.h + 20) {
        const full = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: device.w, height: hgt, scale: 1 } });
        if (full.result) writeFileSync(join(out, name + '--full.png'), Buffer.from(full.result.data, 'base64'));
      }
    }
    if (mouseRules !== null) result.state.mouseRules = mouseRules;
    return { name, ...result, errors: p.errors, blocked: p.blocked };
  } finally {
    await p.close().catch(() => {});
  }
}

// ---- Every shot, a few at a time

const jobs = [];
for (const deviceName of Object.keys(DEVICES)) {
  for (const state of STATES) {
    if (state.on && !state.on.includes(deviceName)) continue;
    const themes = ['light', 'dark'];
    if (state.chose === true || (state.chose === 'phones' && PHONES.includes(deviceName))) themes.push('chose-dark', 'chose-light');
    for (const t of themes) {
      const name = deviceName + '/' + state.name + '--' + t;
      if (only && !name.includes(only)) continue;
      jobs.push([deviceName, state, t]);
    }
  }
}
say('Shots: ' + jobs.length + '\n');
const results = [];
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const job = jobs[next++];
    try {
      const r = await shoot(...job);
      results.push(r);
      console.log('made', r.name, r.hits.length ? '(' + r.hits.length + ' hits)' : '');
    } catch (e) {
      results.push({ name: job[0] + '/' + job[1].name + '--' + job[2], hits: [], state: {}, errors: ['shot failed: ' + e.message], blocked: [] });
      console.log('FAILED', job[0], job[1].name, job[2], e.message);
    }
  }
}
await Promise.all([worker(), worker(), worker(), worker()]);
results.sort((a, b) => a.name < b.name ? -1 : 1);

// ---- What the checks found: each kind of hit once, with the shots it's in

const groups = new Map();
for (const r of results) for (const h of r.hits) {
  const key = h.check + ' | ' + h.where + ' | ' + h.what.replace(/\d+(\.\d+)?(px|,|x|:1)/g, '#$2').replace(/ at [\d,]+/g, '').replace(/\([\d, in]+\)/g, '');
  if (!groups.has(key)) groups.set(key, { h, shots: [] });
  groups.get(key).shots.push(r.name);
}
say('==== Hits, grouped (' + groups.size + ' kinds) ====');
for (const [check] of [...new Set([...groups.values()].map(g => g.h.check))].map(c => [c])) {
  say('\n## ' + check);
  for (const g of groups.values()) if (g.h.check === check) say('- ' + g.h.where + ' :: ' + g.h.what + '\n    in ' + g.shots.length + ': ' + g.shots.slice(0, 8).join(', ') + (g.shots.length > 8 ? ', …' : ''));
}
say('\n==== Each shot ====');
for (const r of results) {
  say('\n# ' + r.name + '  ' + JSON.stringify(r.state));
  for (const e of r.errors) say('  ERROR ' + String(e).split('\n')[0]);
  if (r.blocked.length) say('  blocked: ' + [...new Set(r.blocked)].slice(0, 5).join(' '));
  for (const h of r.hits) say('  ' + h.check + ' | ' + h.where + ' | ' + h.what);
}
writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 1));

// ---- Sheets to look through: each state's themes side by side

const sheetPage = await page();
await sheetPage.cdp('Page.enable');
const byState = new Map();
for (const r of results) {
  const [dev, rest] = r.name.split('/'), [st, th] = rest.split('--');
  const k = dev + '/' + st;
  if (!byState.has(k)) byState.set(k, []);
  byState.get(k).push(th);
}
for (const [k, ths] of byState) {
  const [dev] = k.split('/'), d = DEVICES[dev];
  const scale = d.w > 900 ? 0.5 : d.w > 600 ? 0.75 : 1;
  const w = Math.round(d.w * scale), h = Math.round(d.h * scale);
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#888;display:flex;gap:6px;font:12px sans-serif">` + ths.map(t =>
    `<div><div style="background:#000;color:#fff;padding:2px 4px">${k} — ${t}</div><img src="/look-out/${k}--${t}.png" style="display:block;width:${w}px;height:${h}px"></div>`).join('') + '</body>';
  await sheetPage.cdp('Emulation.setDeviceMetricsOverride', { width: ths.length * (w + 6), height: h + 18, deviceScaleFactor: 1, mobile: false });
  writeFileSync(join(out, 'sheet.html'), html);
  await sheetPage.cdp('Page.navigate', { url: base + 'look-out/sheet.html?' + encodeURIComponent(k) });
  await sheetPage.js(`Promise.all(Array.from(document.images).map(function(i) { return i.complete ? 1 : new Promise(function(r) { i.onload = i.onerror = r; }); }))`);
  await wait(200);
  const shot = await sheetPage.cdp('Page.captureScreenshot', { format: 'png' });
  const file = join(out, 'sheets', k.replace('/', '--') + '.png');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(shot.result.data, 'base64'));
}
await sheetPage.close();
console.log('done:', results.length, 'shots,', groups.size, 'kinds of hit');
process.exit(0);
