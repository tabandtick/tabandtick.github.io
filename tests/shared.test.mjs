// Tests shared lists: Alex and Sam, each in their own tab, sharing a list that's in each
// one's Google Tasks, kept matched by Tab & Tick's sync, through a local copy of the
// server (Supabase) with its real rules and Realtime. Eve, who wasn't invited, gets
// nothing. Google Tasks, and the sync's part of the server, are run by
// supabase/tests/sync_server.ts (Deno), with Google Tasks in memory.
//
//   supabase start -x studio,storage-api,imgproxy,edge-runtime,logflare,vector,mailpit,supavisor,postgres-meta
//   node tests/shared.test.mjs        (Node 22 or later, Deno, Chrome, and Docker)
// Without the local server running, it says so and stops.
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startChrome } from './chrome.mjs';

const app = dirname(dirname(fileURLToPath(import.meta.url)));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

// ---- The local server
let local;
try {
  local = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { cwd: app, stdio: ['ignore', 'pipe', 'ignore'] }).toString());
} catch { /* not running */ }
if (!local || !local.API_URL) { console.log('The local Supabase isn’t running: see the top of this file. Skipped.'); process.exit(0); }
const API = local.API_URL, KEY = local.PUBLISHABLE_KEY || local.ANON_KEY, SECRET = local.SECRET_KEY || local.SERVICE_ROLE_KEY;
const sql = text => execFileSync('docker', ['exec', '-i', 'supabase_db_tabandtick', 'psql', '-U', 'postgres', '-qtA', '-v', 'ON_ERROR_STOP=1'], { input: text }).toString().trim();

const PEOPLE = { alex: 'Alex', sam: 'Sam', eve: 'Eve' };
sql(`delete from public.lists; delete from auth.users where email like '%@example.com';`);
for (const [name, full] of Object.entries(PEOPLE)) {
  const r = await fetch(API + '/auth/v1/admin/users', {
    method: 'POST', headers: { apikey: SECRET, Authorization: 'Bearer ' + SECRET, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: name + '@example.com', password: 'test-password-' + name, email_confirm: true, user_metadata: { full_name: full } })
  });
  const user = await r.json();
  if (!user.id) { console.error('Could not make a test user:', user); process.exit(2); }
  // As if they'd logged in with Google, which is what lets them join lists shared with their email
  sql(`insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at) values ('g-${name}', '${user.id}', '{"sub":"g-${name}","email":"${name}@example.com","email_verified":true}', 'google', now(), now(), now());`);
}

// ---- Google Tasks in memory, and the sync, as the server runs it
// Stopped however the test ends: Ctrl-C, SIGTERM or SIGHUP exit, which runs the 'exit'
// handler (chrome.mjs adds Chrome's later)
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(1));
const deno = spawn('deno', ['run', '-A', join(app, 'supabase/tests/sync_server.ts')], { cwd: app, stdio: ['ignore', 'pipe', 'inherit'] });
process.on('exit', () => deno.kill('SIGKILL'));
const SYNC = await new Promise((resolve, reject) => {
  let out = '';
  deno.on('error', () => reject(new Error('Deno is needed: see deno.com')));
  deno.stdout.on('data', d => { out += d; const m = out.match(/port (\d+)/); if (m) resolve('http://127.0.0.1:' + m[1] + '/'); });
});
const google = async (name, method, path, body) => (await fetch(SYNC + 'google', { method: 'POST', body: JSON.stringify({ name, method, path, body }) })).json();
const inGoogle = async (name, title) => (await fetch(SYNC + 'view?name=' + name + '&title=' + encodeURIComponent(title))).json();
for (const name of Object.keys(PEOPLE)) await google(name, 'POST', 'users/@me/lists', { title: 'My Tasks' });
const myTasks = (await inGoogle('alex', 'My Tasks')).id;
await google('alex', 'POST', `lists/${myTasks}/tasks`, { title: 'Call the plumber' });
const ids = Object.fromEntries(Object.keys(PEOPLE).map(name => [name, sql(`select id from auth.users where email = '${name}@example.com'`)]));

const server = createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '') || 'index.html';
    const file = join(app, path);
    if (!file.startsWith(app) || !existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port + '/';

// ---- Chrome, and a tab for each person
const port = await startChrome('cloud');
const wait = ms => new Promise(r => setTimeout(r, ms));
const KEYS = { ArrowUp: 38, ArrowDown: 40, Tab: 9, Backspace: 8, Enter: 13, Escape: 27 };

// first: logging in on this browser for the first time, so it's not known who they are until Google says
async function person(name, hash = '', first = false) {
  const target = await (await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pending = {}, errors = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.method === 'Runtime.consoleAPICalled' && process.env.DEBUG) console.log('   [' + name + '] ' + m.params.args.map(a => a.value).join(' '));
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (pending[m.id]) { pending[m.id](m); delete pending[m.id]; }
  };
  const cdp = (method, params = {}) => new Promise(r => { pending[++id] = r; ws.send(JSON.stringify({ id, method, params })); });
  const js = async expr => {
    const m = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (m.result.exceptionDetails) throw new Error(name + ': ' + JSON.stringify(m.result.exceptionDetails));
    return m.result.result.value;
  };
  const key = async k => {
    const b = { key: k, code: k, windowsVirtualKeyCode: KEYS[k] };
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...b });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...b });
    await wait(40);
  };
  const type = async text => { await cdp('Input.insertText', { text }); await wait(40); };
  await cdp('Runtime.enable');
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  await cdp('Page.enable');
  // Signed in to Google (the fake) and to the local server, as the website would be
  const signIn = `(async function() {
    API = '${SYNC}tasks/v1/';
    auth.token = function() { return '${name}'; };
    auth.hasDrive = function() { return false; };
    auth.canShare = true;
    auth.silent = function(done) { done(true); };
    ${first ? `var realFetch = window.fetch;
    window.fetch = function(url) {
      return String(url).indexOf('userinfo') < 0 ? realFetch.apply(this, arguments) : Promise.resolve(new Response(JSON.stringify({ email: '${name}@example.com', name: '${name}' })));
    };` : 'loadProfile = function() {};'}
    tickPause = closeTime = openTime = reopenDelay = 0;
    currentAccount('${first ? '' : name + '@example.com'}');
    ${first ? '' : `accounts(accounts().filter(function(a) { return a.email !== '${name}@example.com'; }).concat({ email: '${name}@example.com', name: '${name}', picture: '' })); // as loadProfile would`}
    var db = supabase.createClient('${API}', '${KEY}', { auth: { storageKey: 'test-${name}', persistSession: true } });
    var result = await db.auth.signInWithPassword({ email: '${name}@example.com', password: 'test-password-${name}' });
    if (result.error) throw new Error(result.error.message);
    cloud.db = function() { return db; };
    cloud.has = function() { return true; };
    cloud.url = '${API}';
    cloud.key = '${KEY}';
    cloud.jwt = function() { return JSON.parse(localStorage.getItem('test-${name}')).access_token; };
    // The server's sync, run by sync_server.ts
    cloud.syncCopy = function(email, list, done) {
      fetch('${SYNC}sync', { method: 'POST', body: JSON.stringify({ list: list, user: '${ids[name]}' }) })
        .then(function(r) { return r.ok ? r.json() : null; }).then(done, function() { done(null); });
    };
    auth.allowServer = function(email, done) {
      fetch('${SYNC}permission', { method: 'POST', body: JSON.stringify({ name: '${name}', ok: true }) }).then(function() { done(true); });
    };
    hideMessage(); $('#authorize-div').hide();
    checkAuth();
    return true;
  })()`;
  const load = async url => {
    await cdp('Page.navigate', { url });
    await wait(800);
    await js(signIn);
  };
  await load(base + 'index.html' + hash);
  await wait(1500);
  return { name, js, key, type, errors, cdp, load };
}

async function shot(p, name) {
  if (!process.env.SHOTS) return;
  const m = await p.cdp('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(process.env.SHOTS, name + '.png'), Buffer.from(m.result.data, 'base64'));
}

let failures = 0;
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (ok ? '' : '\n   got  ' + JSON.stringify(got) + '\n   want ' + JSON.stringify(want)));
}
// Waits up to a few seconds for what's seen to be as wanted: Realtime takes a moment
async function eventually(label, look, want, ms = 8000) {
  let got;
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) {
    got = await look();
    if (JSON.stringify(got) === JSON.stringify(want)) break;
  }
  check(label, got, want);
}
const seen = (p, title) => p.js(`(function() {
  var card = $('#cards .card').filter(function() { return $(this).find('.list-title').val() === ${JSON.stringify(title)}; });
  if (!card.length) return null;
  return card.find('.claire li').map(function() {
    var t = $(this).children('.todo');
    return ($(this).hasClass('subtask') ? '-' : '') + t.val() + (t.hasClass('checked') ? ' x' : '');
  }).get().join(', ');
})()`);
const sidebar = p => p.js(`$('#lists .name').map(function() { return this.textContent; }).get().join(', ')`);


const stored = () => sql(`select string_agg(title || case when status = 'completed' then ' x' else '' end, ', ' order by title) from public.tasks where deleted_at is null and list_id = '${listId}'`);
const cardOf = title => `$('#cards .card').filter(function() { return $(this).find('.list-title').val() === ${JSON.stringify(title)}; })`;
const row = (title, task) => `${cardOf(title)}.find('.todo').filter(function() { return this.value === ${JSON.stringify(task)}; })`;
let listId = '';

// ---- Alex makes a shared list: a Google Tasks list of Alex's, shared
const alex = await person('alex');
await alex.js(`$('#new-shared').click(); true`);
await wait(100);
check('the new list dialog', await alex.js(`$('#dialog p').text()`), 'Share it with anyone with a Google account.');
await alex.type('Shopping');
await alex.js(`$('#dialog form')[0].requestSubmit(); true`);
await wait(1000);
listId = sql(`select id from public.lists`);
const alexShop = (await inGoogle('alex', 'Shopping')).id;
check('it’s a list in Alex’s Google Tasks, shared on the server, shown once', [sql(`select title from public.lists`), !!alexShop, await sidebar(alex)], ['Shopping', true, 'My Tasks, Shopping']);
check('the server knows it’s Alex’s Google list', sql(`select tasklist from public.google_copies where user_id = '${ids.alex}'`), alexShop);
check('the share dialog opens, saying who can do what, and that it’s in Google Tasks', await alex.js(`[$('#share')[0].open, $('#share .share-note').text(), $('#share .copy-state span').text()]`),
  [true, 'People you add can see it, and editors can change it too, in Tab & Tick and in their Google Tasks, once they log in with that Google account.',
    'It’s in your Google Tasks too, kept up to date.']);
check('...with Notify people ticked, as in Google Docs', await alex.js(`[$('#share .share-notify').is(':visible'), $('#share .share-notify input').prop('checked'), $('#share .share-notify').text().trim()]`),
  [true, true, 'Notify people']);
check('...and that someone added is an editor, unless Alex chooses Viewer', await alex.js(`[$('#share .share-role').val(), $('#share .share-role option').map(function() { return $(this).text(); }).get()]`), ['editor', ['Editor', 'Viewer']]);
await wait(300);
check('it lists Alex as the owner', await alex.js(`$('#share .people li').map(function() { return $(this).text(); }).get()`), ['AAlexalex@example.comOwner']);
// Sam uses Tab & Tick already, with a Google picture: Alex sees both as soon as Sam's
// added, before Sam opens it, as in Google Docs (…_people_photos.sql)
const samPhoto = base + 'icons/icon-48.png';
sql(`update auth.users set raw_user_meta_data = raw_user_meta_data || '{"avatar_url":"${samPhoto}"}' where id = '${ids.sam}'`);
await alex.js(`$('#share input[type=email]').focus(); true`);
await alex.type('Sam@Example.com');
await alex.js(`$('#share form')[0].requestSubmit(); true`);
await wait(600);
await eventually('Sam is invited, and shown by name and picture at once, with the address, as not having opened it yet', () => alex.js(`$('#share .people li').map(function() {
  var r = $(this), img = r.children('img.face')[0];
  return r.find('.name').text() + ' / ' + r.find('.email').text() + ' / ' + (img ? (img.naturalWidth ? img.getAttribute('src') : 'not loaded') : r.children('.face').text());
}).get()`), ['Alex / alex@example.com / A', 'Sam / sam@example.com · Hasn’t opened it yet / ' + samPhoto]);
check('...a long address cut short with an ellipsis, but still saying they haven’t opened it', await alex.js(`(function() {
  var line = $('#share .people li').eq(1).find('.email'), address = line.find('.address'), was = address.text();
  address.text('someone.with.a.very.long.name.indeed@a-long-company-name.example.com');
  var a = address[0], l = line[0].getBoundingClientRect(), n = line.find('.not-yet')[0].getBoundingClientRect();
  var got = [a.scrollWidth > a.clientWidth, getComputedStyle(a).textOverflow, n.left >= l.left && n.right <= l.right + 0.5 && n.width > 0];
  address.text(was);
  return got;
})()`), [true, 'ellipsis', true]);
check('Alex is told Sam will get an email, and offered the link all the same', await alex.js(`[$('#message span').text(), $('#message button').text()]`),
  ['Shared with Sam@Example.com. They’ll get an email, and a notification if they use Tab & Tick.', 'Copy link']);
check('...as the server is to tell Sam (…_share_notices.sql)', [sql(`select notify from public.list_members where list_id = '${listId}' and email = 'sam@example.com'`),
  sql(`select count(*) from public.share_notices where list_id = '${listId}' and email = 'sam@example.com' and by_user = '${ids.alex}'`)], ['t', '1']);
check('the link is to the list, at /join/ (which opens the phone apps)', await alex.js(`shared.link('${alexShop}')`), base + 'join/#list=' + listId);
await shot(alex, 'cloud-share');
await alex.js(`$('#share .close').click(); true`);

await alex.js(`${cardOf('Shopping')}.find('.new-task').click(); true`);
await alex.type('Milk'); await alex.key('Enter');
await alex.type('Bread'); await alex.key('Enter');
await alex.type('Seeded'); await alex.key('Tab');
await alex.js(`document.activeElement.blur(); true`);
await eventually('Alex’s tasks go to Google, and the server', async () => [(await inGoogle('alex', 'Shopping')).tasks, stored()], [['Milk', 'Bread', '  Seeded'], 'Bread, Milk, Seeded'], 10000);

// ---- Eve, a stranger, opens the link
const eve = await person('eve', '#list=' + listId);
check('Eve is told it isn’t shared with her', await eve.js(`$('#dialog')[0].open && $('#dialog h2').text()`), 'This list isn’t shared with eve@example.com');
check('and sees nothing of it', [await sidebar(eve), await eve.js(`shared.lists().length`), await inGoogle('eve', 'Shopping')], ['My Tasks', 0, null]);
await eve.js(`$('#dialog')[0].close(); openFromWidget({ list: 'cloud:${listId}' }); true`);
await eventually('...as she is if she taps a notification of it, as if it were hers', () => eve.js(`$('#dialog')[0].open && $('#dialog h2').text()`), 'This list isn’t shared with eve@example.com');
await eve.js(`$('#dialog')[0].close(); true`);

// ---- Sam opens the link. The server hasn't Sam's permission to reach Sam's Google
// Tasks yet: the list shows from the server until Sam allows it.
await fetch(SYNC + 'permission', { method: 'POST', body: JSON.stringify({ name: 'sam', ok: false }) });
const sam = await person('sam', '#list=' + listId, true);
await eventually('Sam sees the list, as Alex has it, from the server', async () => [await sidebar(sam), await seen(sam, 'Shopping'), await sam.js(`shared.isCloud(${cardOf('Shopping')}[0].list)`)],
  ['My Tasks, Shopping', 'Milk, Bread, -Seeded', true]);
check('the link is gone from the address', await sam.js(`location.hash`), '');
await eventually('Sam is asked for that permission, without having to find it in the share dialog',
  () => sam.js(`[$('#message').is(':visible'), $('#message span').text(), $('#message button').text()]`),
  [true, 'To keep shared lists in your Google Tasks too, Tab & Tick needs your permission.', 'Allow']);
await eventually('Sam’s list shows Alex, ringed, as Alex has it open now', () => sam.js(`(function() { var s = ${cardOf('Shopping')}.find('.sharers'); return [s.attr('title'), s.find('.face.here').length]; })()`),
  ['Shared with Alex. Alex has it open now', 1]);
check('Sam’s menu says Leave, not Delete', await sam.js(`${cardOf('Shopping')}.find('[data-list-do=delete]').text()`), 'Leave list');
await sam.js(`shareList(${cardOf('Shopping')}[0].list); true`);
await eventually('the share dialog asks Sam’s permission for Google Tasks', () => sam.js(`[$('#share .copy-state span').text(), $('#share .copy-state button').text()]`),
  ['To keep it in your Google Tasks, Tab & Tick needs your permission.', 'Allow']);
await sam.js(`window.copyTexts = []; var shown = showCopyState;
  showCopyState = function(id) { shown(id); copyTexts.push($('#share .copy-state span').text()); };
  $('#share .copy-state button').click(); true`);
await eventually('Sam allows it: it’s made in Sam’s Google Tasks, and shown from there', async () => [(await inGoogle('sam', 'Shopping'))?.tasks, await sidebar(sam), await sam.js(`shared.isCloud(${cardOf('Shopping')}[0].list)`)],
  [['Milk', 'Bread', '  Seeded'], 'My Tasks, Shopping', false], 10000);
check('as the dialog says', await sam.js(`$('#share .copy-state span').text()`), 'It’s in your Google Tasks too, kept up to date.');
check('...having said at once that it was on its way', await sam.js(`copyTexts[0]`), 'Adding it to your Google Tasks…');
check('and the ask in the message is gone', await sam.js(`$('#message').is(':visible') && $('#message span').text().indexOf('needs your permission') >= 0`), false);
await sam.js(`$('#share .close').click(); true`);
await eventually('still once, with its people', async () => [await sidebar(sam), await seen(sam, 'Shopping'), await sam.js(`${cardOf('Shopping')}.find('.sharers').attr('title')`)], ['My Tasks, Shopping', 'Milk, Bread, -Seeded', 'Shared with Alex. Alex has it open now']);

// ---- Changes reach the other person in moments, and say who made them
await alex.js(`hideMessage(); true`);
await sam.js(`${row('Shopping', 'Milk')}.siblings('input[type=checkbox]').click(); true`);
await eventually('Sam ticks Milk, and Alex sees it', () => seen(alex, 'Shopping'), 'Bread, -Seeded', 10000);
await eventually('and is told who did it', () => alex.js(`$('#message span').text()`), 'Sam ticked “Milk”.');
check('it’s ticked in both Google lists', [(await inGoogle('alex', 'Shopping')).tasks, (await inGoogle('sam', 'Shopping')).tasks], [['Bread', '  Seeded', 'x Milk'], ['Bread', '  Seeded', 'x Milk']]);
await sam.js(`hideMessage(); true`);
await alex.js(`var t = ${row('Shopping', 'Bread')}; t.focus(); t.setCursorPosition(5); true`);
await alex.key('Enter');
await alex.type('Butter');
await alex.js(`document.activeElement.blur(); true`);
await eventually('Alex adds Butter, and Sam sees it', () => seen(sam, 'Shopping'), 'Bread, -Butter, -Seeded', 10000);
await eventually('Sam is told Alex added it', () => sam.js(`$('#message span').text()`), 'Alex added “Butter”.');
check('and Alex’s face is by it, but not by Sam’s own', await sam.js(`${cardOf('Shopping')}.find('.claire li').map(function() { var f = $(this).children('.changer'); return $(this).children('.todo').val() + ':' + (f.length ? f.attr('aria-label').replace(/, .*/, '') : '-'); }).get()`),
  ['Bread:-', 'Butter:Alex changed this', 'Seeded:-']);
await shot(sam, 'changer');
await alex.js(`toggleDone(${cardOf('Shopping')}); true`);
await eventually('Completed says Sam ticked Milk', () => alex.js(`${cardOf('Shopping')}.find('.done-list li .when').first().text()`), 'Completed: Today, by Sam');
check('the server has both', stored(), 'Bread, Butter, Milk x, Seeded');

// Sam ticks Butter, a subtask Alex added: Sam's tick, so it doesn't say Alex's name
await sam.js(`${row('Shopping', 'Butter')}.siblings('input[type=checkbox]').click(); true`);
await eventually('Sam ticks Butter: Completed, by no one else, and Alex’s face goes', () => sam.js(`(function() { var r = ${row('Shopping', 'Butter')}.parent(); return [r.find('.when').text(), r.children('.changer').length]; })()`),
  ['Completed: Today', 0]);
await eventually('Alex is told Sam did it', () => alex.js(`$('#message span').text()`), 'Sam ticked “Butter”.', 10000);
await sam.js(`hideMessage(); ${row('Shopping', 'Butter')}.siblings('input[type=checkbox]').click(); true`);
await eventually('Sam unticks it again', async () => [await seen(alex, 'Shopping'), await seen(sam, 'Shopping')], ['Bread, -Butter, -Seeded', 'Bread, -Butter, -Seeded'], 10000);
await alex.js(`hideMessage(); true`);

// Sam is typing when Alex's change comes: Sam's typing stays
await sam.js(`var t = ${row('Shopping', 'Butter')}; t.focus(); t.setCursorPosition(6); true`);
await sam.type(' (salted)');
await alex.js(`var t = ${row('Shopping', 'Butter')}; t.focus(); t.setCursorPosition(6); true`);
await alex.key('Enter');
await alex.type('Jam');
await wait(1500);
check('while Sam types, the list isn’t redrawn under them', [await sam.js(`document.activeElement.value`)], ['Butter (salted)']);
await alex.js(`document.activeElement.blur(); true`);
await sam.js(`document.activeElement.blur(); true`);
await eventually('then both have both changes', async () => [await seen(alex, 'Shopping'), await seen(sam, 'Shopping')],
  ['Bread, -Butter (salted), -Jam, -Seeded', 'Bread, -Butter (salted), -Jam, -Seeded'], 12000);

// A deletion reaches the other person
await eventually('Jam’s in Sam’s Google list now, and shown from there', () => sam.js(`${cardOf('Shopping')}.find('li.arriving').length`), 0, 10000);
await sam.js(`var t = ${row('Shopping', 'Jam')}; t.focus(); t.select(); true`);
await sam.key('Backspace'); await sam.key('Backspace');
await sam.js(`finishRemovals(); true`);
await eventually('Sam deletes Jam, and it goes for Alex too', () => seen(alex, 'Shopping'), 'Bread, -Butter (salted), -Seeded', 10000);

// A change made in Google's own apps shows when Tab & Tick is looked at again
const samShop = (await inGoogle('sam', 'Shopping')).id;
const breadInSam = (await google('sam', 'GET', `lists/${samShop}/tasks?showCompleted=true`)).items.find(t => t.title === 'Bread').id;
await google('sam', 'PATCH', `lists/${samShop}/tasks/${breadInSam}`, { title: 'Brown bread' });
await sam.js(`refreshAll(); true`);
await eventually('Sam renames Bread in Google Tasks: Alex sees it', () => seen(alex, 'Shopping'), 'Brown bread, -Butter (salted), -Seeded', 10000);

// Moving a task in from another Google list, and back
await alex.js(`hideMessage(); moveToList(${row('My Tasks', 'Call the plumber')}, '${alexShop}'); true`);
await eventually('a task moved in from another list reaches Sam', () => seen(sam, 'Shopping'), 'Call the plumber, Brown bread, -Butter (salted), -Seeded', 10000);
await alex.js(`$('#message button').click(); true`); // Undo
await eventually('undoing takes it back out, for Sam too', async () => [await seen(alex, 'My Tasks'), await seen(sam, 'Shopping')],
  ['Call the plumber', 'Brown bread, -Butter (salted), -Seeded'], 10000);

// Renaming
await alex.js(`${cardOf('Shopping')}.find('.list-title').val('Food shop').trigger('change'); true`);
await eventually('a new name reaches the server, Sam, and Sam’s Google Tasks', async () => [sql(`select title from public.lists`), await sidebar(sam), !!(await inGoogle('sam', 'Food shop'))],
  ['Food shop', 'My Tasks, Food shop', true], 10000);

// Who's in it, now Sam has opened it
await alex.js(`shareList('${alexShop}'); true`);
await wait(500);
check('Alex sees Sam has joined', await alex.js(`$('#share .people li').map(function() { return $(this).find('.name').text() + ' / ' + $(this).find('.email').text(); }).get()`),
  ['Alex / alex@example.com', 'Sam / sam@example.com']);
check('...as an editor, which Alex, the owner, can change by Sam’s name', await alex.js(`(function() { var pick = $('#share .people li').eq(1).find('.role-pick'); return [pick.val(), pick.find('option').map(function() { return $(this).text(); }).get()]; })()`),
  ['editor', ['Editor', 'Viewer', 'Make owner', 'Remove access']]);
check('...with the app’s own chevron inside it, as when adding someone, and the names lined up on the left, not centred', await alex.js(`(function() {
  var row = $('#share .people li').eq(1), pick = row.find('.role-pick')[0], icon = row.find('.role-menu .icon')[0];
  var p = pick.getBoundingClientRect(), i = icon.getBoundingClientRect();
  return [getComputedStyle(pick).appearance, i.left >= p.left && i.right <= p.right, getComputedStyle($('#share .share-role')[0]).appearance, $('#share .share-add .role-menu .icon').length,
    $('#share .people .name').map(function() { return Math.round(this.getBoundingClientRect().left - this.parentNode.getBoundingClientRect().left); }).get()];
})()`), ['none', true, 'none', 1, [0, 0]]);
// Where the email box is, beside Editor or Viewer and Share or above them, and whether what's
// in it fits: the words in it to start, and an address
const shareAdd = () => alex.js(`(function() {
  var add = $('#share .share-add')[0].getBoundingClientRect(), field = $('#share .share-add input')[0], f = field.getBoundingClientRect(),
    pick = $('#share .share-add .role-menu')[0].getBoundingClientRect(), icon = $('#share .share-add .role-menu .icon')[0].getBoundingClientRect(),
    share = $('#share .share-add button')[0].getBoundingClientRect(), style = getComputedStyle(field), ctx = document.createElement('canvas').getContext('2d');
  ctx.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ');
  var room = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  return { line: f.bottom <= pick.top && f.bottom <= share.top ? 'above' : Math.abs((f.top + f.bottom) - (pick.top + pick.bottom)) < 2 && Math.abs((f.top + f.bottom) - (share.top + share.bottom)) < 2 ? 'beside' : 'neither',
    wide: f.width >= add.width - 1, together: Math.abs((pick.top + pick.bottom) - (share.top + share.bottom)) < 2 && pick.right <= share.left,
    fits: [ctx.measureText(field.placeholder).width <= room, ctx.measureText('sam.morgan@example.com').width <= room], chevron: icon.left >= pick.left && icon.right <= pick.right };
})()`);
await alex.cdp('Emulation.setDeviceMetricsOverride', { width: 402, height: 874, deviceScaleFactor: 1, mobile: true });
await wait(300);
check('on a phone, the email box is on a line of its own, wide enough for an address, with Editor or Viewer and Share under it', await shareAdd(),
  { line: 'above', wide: true, together: true, fits: [true, true], chevron: true });
await alex.cdp('Emulation.clearDeviceMetricsOverride');
await wait(300);
check('...and on a computer all three are on one line, as before', await shareAdd().then(({ fits, ...rest }) => rest),
  { line: 'beside', wide: false, together: true, chevron: true });
await alex.js(`$('#share .close').click(); true`);

// Sharing a Google list Alex already has: it becomes the shared list, with nothing copied
await alex.js(`shareList('${myTasks}'); true`);
check('not the first list, which Google keeps', await alex.js(`$('#message span').text()`), 'Google keeps your first list just for you. Make a new list to share.');
const garden = await google('alex', 'POST', 'users/@me/lists', { title: 'Garden' });
await google('alex', 'POST', `lists/${garden.id}/tasks`, { title: 'Mow the lawn' });
await alex.js(`refreshAll(); true`);
await eventually('(Alex sees Garden)', () => sidebar(alex), 'My Tasks, Food shop, Garden');
await alex.js(`shareList('${garden.id}'); true`);
await eventually('sharing Garden shares that list, with its task', async () => [await sidebar(alex), await alex.js(`${cardOf('Garden')}.hasClass('shared')`), await alex.js(`$('#share')[0].open`),
  sql(`select string_agg(t.title, ',') from public.tasks t join public.lists l on l.id = t.list_id where l.title = 'Garden'`)],
  ['My Tasks, Food shop, Garden', true, true, 'Mow the lawn'], 10000);
await alex.js(`$('#share')[0].close(); true`);

// ---- Sam mutes Food shop's notifications (…_mute_lists.sql), for Sam alone
const muteItem = p => p.js(`(function() { var b = ${cardOf('Food shop')}.find('[data-list-do=mute]'); return [!b.prop('hidden'), b.text()]; })()`);
const mutes = () => sql(`select count(*) from public.list_mutes where user_id = '${ids.sam}' and list_id = '${listId}'`);
await eventually('a shared list’s menu offers to mute its notifications', async () => [await muteItem(sam), await muteItem(alex)],
  [[true, 'Mute notifications'], [true, 'Mute notifications']]);
check('...and a list that isn’t shared doesn’t', await alex.js(`${cardOf('My Tasks')}.find('[data-list-do=mute]').prop('hidden')`), true);
await sam.js(`${cardOf('Food shop')}.find('[data-list-do=mute]').click(); true`);
await eventually('Sam mutes it: the server has it, and the menu and a message say so', async () => [await mutes(), await muteItem(sam), await sam.js(`$('#message span').text()`)],
  ['1', [true, 'Unmute notifications'], 'Notifications muted for “Food shop”.']);
check('...for Sam alone: Alex’s menu is as it was', await muteItem(alex), [true, 'Mute notifications']);
await sam.js(`$('#message button').click(); true`);
await eventually('Undo unmutes it', async () => [await mutes(), await muteItem(sam), await sam.js(`$('#message span').text()`)],
  ['0', [true, 'Mute notifications'], 'Notifications unmuted for “Food shop”.']);
await sam.js(`hideMessage(); ${cardOf('Food shop')}.find('[data-list-do=mute]').click(); true`);
await eventually('(Sam mutes it again)', mutes, '1');
await sam.js(`hideMessage(); true`);

// After a refresh, the lists are found again, and still live. Alex changes a task meanwhile
await sam.cdp('Page.navigate', { url: 'about:blank' });
await wait(500);
await alex.js(`var t = ${row('Food shop', 'Brown bread')}; t.parent().find('.notes').val('Two loaves'); saveTask(t); true`);
await eventually('(Alex adds notes to a task while Sam’s away)', () => sql(`select notes from public.tasks where list_id = '${listId}' and title = 'Brown bread'`), 'Two loaves', 10000);
await sam.load(base + 'index.html');
await wait(1500);
check('after a refresh, Sam’s shared list is found again', [await sidebar(sam), await seen(sam, 'Food shop')], ['My Tasks, Food shop', 'Brown bread, -Butter (salted), -Seeded']);
await eventually('...with who it’s shared with, and Alex’s face by the task changed since Sam last looked', () => sam.js(`[${cardOf('Food shop')}.find('.sharers .face').length, ${cardOf('Food shop')}.find('.claire li').map(function() {
  var f = $(this).children('.changer'); return $(this).children('.todo').val() + ':' + (f.length ? f.attr('aria-label').replace(/, .*/, '') : '-'); }).get()]`),
  [1, ['Brown bread:Alex changed this', 'Butter (salted):-', 'Seeded:-']]);
await alex.js(`${row('Food shop', 'Seeded')}.siblings('input[type=checkbox]').click(); true`);
await eventually('and changes still arrive (a ticked subtask stays under its task, as in Google Tasks)', () => seen(sam, 'Food shop'), 'Brown bread, -Butter (salted), -Seeded x', 10000);

// Sam deletes the list in Google Tasks: it shows from the server, and can be put back
await google('sam', 'DELETE', `users/@me/lists/${samShop}`);
await sam.js(`refreshAll(); true`);
await eventually('Sam deletes it in Google Tasks: it’s still in Tab & Tick, from the server', async () => [await sidebar(sam), await sam.js(`shared.isCloud((${cardOf('Food shop')}[0] || {}).list)`)],
  ['My Tasks, Food shop', true], 10000);
await sam.js(`${row('Food shop', 'Butter (salted)')}.siblings('input[type=checkbox]').click(); true`);
await eventually('changes there still reach Alex', () => seen(alex, 'Food shop'), 'Brown bread, -Butter (salted) x, -Seeded x', 10000);
// ...a deadline too, which shared lists' tasks have as any others do
const setDeadline = (who, title, day) => who.js(`(function(t) { t.parent().find('.deadline').val('${day}').trigger('change'); saveTask(t); return true; })(${row('Food shop', title)})`);
const deadline = (who, title) => who.js(`${row('Food shop', title)}.parent().find('.until').text()`);
const googleDeadline = async (name, title) => (await google(name, 'GET', `lists/${(await inGoogle(name, 'Food shop')).id}/tasks`)).items.find(t => t.title === title)?.deadline ?? null;
const says = async day => 'Deadline: ' + await alex.js(`dayName('${day}')`);
await setDeadline(sam, 'Brown bread', '2027-03-05');
await eventually('a deadline Sam sets there reaches Alex, and Alex’s Google Tasks', async () => [await deadline(alex, 'Brown bread'), await googleDeadline('alex', 'Brown bread')],
  [await says('2027-03-05'), { date: { year: 2027, month: 3, day: 5 } }], 10000);
check('...and shows on Sam’s own page', await deadline(sam, 'Brown bread'), await says('2027-03-05'));
await setDeadline(alex, 'Brown bread', '2027-03-08');
await eventually('Alex changes it: so does Sam’s', () => deadline(sam, 'Brown bread'), await says('2027-03-08'), 10000);
await setDeadline(sam, 'Brown bread', '');
await eventually('Sam clears it: it goes from Alex’s, and from Alex’s Google Tasks', async () => [await deadline(alex, 'Brown bread'), await googleDeadline('alex', 'Brown bread')], ['', null], 10000);
// ...even those made just as the tab closes
await sam.js(`hideMessage(); newTask(${cardOf('Food shop')}); true`);
await sam.type('Rice');
await sam.key('Enter');
await sam.type('Wild');
await sam.key('Tab');
await sam.js(`${row('Food shop', 'Brown bread')}.val('Brown bread, uncut'); true`);
await sam.cdp('Page.navigate', { url: 'about:blank' });
await eventually('Sam closes the tab just after adding and changing some: the server has them', () => sql(`select string_agg(t.title || coalesce(' under ' || p.title, ''), '; ' order by t.title) from public.tasks t
  left join public.tasks p on p.list_id = t.list_id and p.id = t.parent where t.list_id = '${listId}' and t.deleted_at is null and t.status = 'needsAction'`), 'Brown bread, uncut; Rice; Wild under Rice');
await eventually('...and Alex', () => seen(alex, 'Food shop'), 'Rice, -Wild, Brown bread, uncut, -Butter (salted) x, -Seeded x', 10000);
sql(`set tabandtick.by = '${ids.sam}'; update public.tasks set deleted_at = now() where list_id = '${listId}' and title in ('Rice', 'Wild'); update public.tasks set title = 'Brown bread' where list_id = '${listId}' and title = 'Brown bread, uncut';`);
await eventually('(they’re put back as they were)', () => seen(alex, 'Food shop'), 'Brown bread, -Butter (salted) x, -Seeded x', 10000);
await sam.load(base + 'index.html');
await eventually('(and Sam’s tab is opened again)', () => seen(sam, 'Food shop'), 'Brown bread, -Butter (salted) x, -Seeded x');
await eventually('Sam’s menu still says Food shop is muted, shown from the server now', async () => [await muteItem(sam), await sam.js(`shared.isCloud(${cardOf('Food shop')}[0].list)`)],
  [[true, 'Unmute notifications'], true]);
await sam.js(`${cardOf('Food shop')}.find('[data-list-do=mute]').click(); true`);
await eventually('(Sam unmutes it)', mutes, '0');
await sam.js(`hideMessage(); true`);
await sam.js(`shareList(${cardOf('Food shop')}[0].list); true`);
await eventually('the share dialog offers to put it back', () => sam.js(`[$('#share .copy-state span').text(), $('#share .copy-state button').text()]`), ['It’s not in your Google Tasks.', 'Add it back']);
await sam.js(`$('#share .copy-state button').click(); true`);
await eventually('and it’s back in Sam’s Google Tasks', async () => [(await inGoogle('sam', 'Food shop'))?.tasks, await sam.js(`shared.isCloud((${cardOf('Food shop')}[0] || {}).list)`)],
  [['Brown bread', 'x Butter (salted)', 'x Milk', 'x Seeded'], false], 10000);
await sam.js(`$('#share')[0].close(); true`);

// Others' changes show at once, before your own Google list has caught up. Alex's
// page waits for its syncs here, so it can't load the list again: Realtime alone has to.
await alex.js(`hideMessage(); window.held = []; window.sync = cloud.syncCopy;
  cloud.syncCopy = function(email, list, done) { held.push([email, list, done]); };
  window.reloads = 0; window.reloadAsUsual = reload; reload = function(card) { reloads++; return reloadAsUsual(card); }; true`);
await sam.js(`hideMessage(); var t = ${row('Food shop', 'Brown bread')}; t.focus(); t.setCursorPosition(11); true`);
await sam.type(' (sliced)');
await sam.js(`document.activeElement.blur(); true`);
await eventually('Sam renames a task: Alex sees it at once, not waiting for Google', () => seen(alex, 'Food shop'), 'Brown bread (sliced), -Butter (salted) x, -Seeded x', 6000);
check('...with Sam’s face by it', await alex.js(`${row('Food shop', 'Brown bread (sliced)')}.siblings('.changer').attr('aria-label').replace(/, .*/, '')`), 'Sam changed this');
check('...without Alex’s page loading the list again', await alex.js(`reloads`), 0);
await sam.js(`${row('Food shop', 'Brown bread (sliced)')}.siblings('input[type=checkbox]').click(); true`);
await eventually('Sam ticks it: it goes from Alex’s open tasks at once, its ticked subtasks with it', () => seen(alex, 'Food shop'), '', 6000);
await alex.js(`reload = reloadAsUsual; cloud.syncCopy = sync; held.splice(0).forEach(function(a) { sync.apply(null, a); }); true`);
await eventually('then Alex’s Google list catches up, and the page stays as it was', async () => [(await inGoogle('alex', 'Food shop')).tasks, await seen(alex, 'Food shop')],
  [['x Brown bread (sliced)', 'x Butter (salted)', 'x Milk', 'x Seeded'], ''], 10000);

// Changes as they're made, before even the server has them: both pages wait for their
// syncs here, so only what Sam's page tells Alex's can show them
const hold = `window.held = []; window.sync = window.sync || cloud.syncCopy; cloud.syncCopy = function(email, list, done) { held.push([email, list, done]); };`;
const release = `cloud.syncCopy = sync; held.splice(0).forEach(function(a) { sync.apply(null, a); }); true`;
await alex.js(`hideMessage(); ARRIVING_FOR = 120000; ${hold} reloads = 0; reload = function(card) { reloads++; return reloadAsUsual(card); }; true`);
await sam.js(`hideMessage(); ${hold} newTask(${cardOf('Food shop')}); true`);
await sam.type('Eggs');
await sam.js(`document.activeElement.blur(); true`);
await eventually('Sam adds Eggs: Alex sees it at once, faded, as it’s not in Alex’s Google list yet', async () => [await seen(alex, 'Food shop'), await alex.js(`${row('Food shop', 'Eggs')}.parent().hasClass('arriving')`)],
  ['Eggs', true], 6000);
check('...with Sam’s face, and it can’t be changed yet', await alex.js(`(function() { var t = ${row('Food shop', 'Eggs')}; return [t.siblings('.changer').length, t.prop('readOnly'), t.siblings('input[type=checkbox]').prop('disabled')]; })()`), [1, true, true]);
await alex.js(`var t = ${row('Food shop', 'Eggs')}; t.focus(); t.setCursorPosition(0); true`);
await alex.key('Backspace'); await alex.key('Enter'); await alex.type('x');
check('...not even with the keyboard', [await seen(alex, 'Food shop'), await alex.js(`$('.todo').filter(function() { return !this.id && !this.arriving; }).length`)], ['Eggs', 0]);
await alex.js(`document.activeElement.blur(); true`);
await sam.js(`var t = ${row('Food shop', 'Eggs')}; t.focus(); t.setCursorPosition(4); true`);
await sam.key('Enter');
await sam.type('Flour');
await sam.js(`document.activeElement.blur(); true`);
await eventually('Sam adds Flour below it: below it for Alex too', () => seen(alex, 'Food shop'), 'Eggs, Flour', 6000);
await sam.js(`${row('Food shop', 'Flour')}.siblings('.menu').find('[data-move=top]').click(); true`);
await eventually('Sam moves Flour to the top: so does Alex’s', () => seen(alex, 'Food shop'), 'Flour, Eggs', 6000);
await sam.js(`var t = ${row('Food shop', 'Eggs')}; t.focus(); t.setCursorPosition(4); true`);
await sam.type(' (free range)');
await sam.js(`document.activeElement.blur(); true`);
await eventually('Sam renames Eggs: Alex sees the new name', () => seen(alex, 'Food shop'), 'Flour, Eggs (free range)', 6000);
await setDeadline(sam, 'Eggs (free range)', '2027-03-05');
await eventually('...and its deadline, once Sam sets one', () => deadline(alex, 'Eggs (free range)'), await says('2027-03-05'), 6000);
check('...all without Alex’s page loading the list', await alex.js(`reloads`), 0);

// Eve, who isn't in it, can't hear its channel, or put things in it
await eve.js(`(async function() {
  window.eveHeard = []; window.eveJoined = 'not yet';
  var db = supabase.createClient('${API}', '${KEY}', { auth: { storageKey: 'test-eve-2', persistSession: false } });
  await db.auth.signInWithPassword({ email: 'eve@example.com', password: 'test-password-eve' });
  await db.realtime.setAuth(); // signed in, as the app joins: so it's the rules that keep her out
  window.evePrivate = db.channel('live:${listId}', { config: { private: true } })
    .on('broadcast', { event: 'task' }, function(m) { eveHeard.push(m); }).subscribe(function(s) { eveJoined = s; });
  window.evePublic = cloud.db().channel('live:${listId}').on('broadcast', { event: 'task' }, function(m) { eveHeard.push(m); }).subscribe();
  return true;
})()`);
await eventually('Eve, signed in but not in the list, isn’t let in to its channel', () => eve.js(`eveJoined`), 'CHANNEL_ERROR', 8000);
const spam = `{ type: 'broadcast', event: 'task', payload: { op: 'add', ref: { key: 'spam' }, parent: null, previous: null, change: { title: 'Spam' }, by: '${ids.sam}' } }`;
await eve.js(`evePublic.send(${spam}); evePrivate.send(${spam}); true`);
await sam.js(`var t = ${row('Food shop', 'Flour')}; t.focus(); t.setCursorPosition(5); true`);
await sam.type(' (plain)');
await sam.js(`document.activeElement.blur(); true`);
await eventually('Alex hears Sam’s next change', () => seen(alex, 'Food shop'), 'Flour (plain), Eggs (free range)', 6000);
check('...but Eve heard nothing, and couldn’t add anything', [await eve.js(`eveHeard.length`), await seen(alex, 'Food shop')],
  [0, 'Flour (plain), Eggs (free range)']);
await eve.js(`evePrivate.unsubscribe(); evePublic.unsubscribe(); true`);

// Then the syncs: the server, and Alex's Google list, have them, and they're shown from there
await sam.js(release);
await alex.js(`reload = reloadAsUsual; ${release}`);
await eventually('then they’re in Alex’s Google list, and shown from there, once', async () => [(await inGoogle('alex', 'Food shop')).tasks.slice(0, 2), await seen(alex, 'Food shop'), await alex.js(`${cardOf('Food shop')}.find('li.arriving').length`)],
  [['Flour (plain)', 'Eggs (free range)'], 'Flour (plain), Eggs (free range)', 0], 12000);

// Who's here, as in Google Docs: by Share, a ring round the faces of the others who have
// the list open now, and on a task, the face of whoever is typing in it
const sharers = p => p.js(`(function() { var s = ${cardOf('Food shop')}.find('.sharers'); return [s.attr('aria-label'), s.find('.face.here').length]; })()`);
const editors = p => p.js(`${cardOf('Food shop')}.find('.face.editor').map(function() { return $(this).siblings('.todo').val().split(',')[0] + ': ' + $(this).attr('aria-label'); }).get()`);
await eventually('Alex sees that Sam has the list open', () => sharers(alex), ['Shared with Sam. Sam has it open now', 1]);
await sam.js(`hideMessage(); var t = ${row('Food shop', 'Eggs (free range)')}; t.focus(); t.setCursorPosition(17); true`);
await sam.type(', 6');
await eventually('Sam types in Eggs: Alex sees Sam’s face on it', () => editors(alex), ['Eggs (free range): Sam is editing this']);
await shot(alex, 'editing');
check('...though not on Sam’s own page', await editors(sam), []);
await sam.js(`document.activeElement.blur(); true`);
await eventually('Sam leaves it: the face goes, and Alex has the change', async () => [await editors(alex), await seen(alex, 'Food shop')], [[], 'Flour (plain), Eggs (free range), 6']);
const samFood = await sam.js(`${cardOf('Food shop')}[0].list`);
await sam.js(`showList('${samFood}', false); true`);
await eventually('Sam hides the list: Alex no longer sees Sam as having it open', () => sharers(alex), ['Shared with Sam', 0]);
await sam.js(`showList('${samFood}', true); true`);
await eventually('Sam shows it again: so does Alex', () => sharers(alex), ['Shared with Sam. Sam has it open now', 1]);
await eventually('(Sam’s page has it again)', () => seen(sam, 'Food shop'), 'Flour (plain), Eggs (free range), 6');

// Assigning (…_assignees.sql): Alex gives Flour to Sam. Both pages show it at once, Sam's
// page says so, Sam is to be told on his phone, and only Sam is reminded of it on its day.
const whoOf = (p, task) => p.js(`${row('Food shop', task)}.parent().find('.who > span:not(.face)').text()`); // the name, not the face's letter
// The page knows which of the server's tasks each of its Google tasks is from the list's
// last showing. One the sync brought just after that isn't known to it yet: as if so,
// Alex's page shows the list while the server has no record of Flour in Alex's Google list.
// (The sync is held off Alex's copy meanwhile, or it would make Flour again in Google.)
const flourLink = sql(`select google_id || ' ' || task_id from public.google_copy_tasks c join public.tasks t on t.list_id = c.list_id and t.id = c.task_id where t.title = 'Flour (plain)' and c.user_id = '${ids.alex}'`).split(' ');
const alexFood = await alex.js(`${cardOf('Food shop')}[0].list`);
sql(`update public.google_copies set locked_until = now() + interval '1 minute' where user_id = '${ids.alex}' and list_id = '${listId}';
  update public.google_copy_tasks set google_id = null where user_id = '${ids.alex}' and task_id = '${flourLink[1]}';`); // as while it's being made in Google
await alex.js(`window.annotated = 0; window.annotateAsUsual = shared.annotate;
  shared.annotate = function(p, items, done) { annotateAsUsual(p, items, function() { if (p.indexOf('${alexFood}') >= 0) annotated++; done(); }); };
  reloadAsUsual(${cardOf('Food shop')}); true`);
await eventually('(Alex’s page shows the list again, not knowing Flour)', () => alex.js(`annotated > 0 && shared.googleIdOf('${alexFood}', '${flourLink[1]}') === null`), true);
sql(`update public.google_copy_tasks set google_id = '${flourLink[0]}' where user_id = '${ids.alex}' and task_id = '${flourLink[1]}';
  update public.google_copies set locked_until = null where user_id = '${ids.alex}' and list_id = '${listId}';`);
await alex.js(`shared.annotate = annotateAsUsual; true`);
await sam.js(`hideMessage(); true`);
await alex.js(`hideMessage(); window.flourPicked = false; true`);
// Showing the list again makes its rows again, closing a menu open in one (see showTasks), and
// Alex's page may do so just now for Sam's changes before: then Assign is opened again. Sam
// is chosen in the same step that finds him there, so the menu can't be made again between.
await eventually('Alex’s Assign lists both of them', () => alex.js(`(function() {
  var r = ${row('Food shop', 'Flour (plain)')}.parent(), names = r.find('.people-menu button .name').map(function() { return this.textContent; }).get();
  if (names.length === 2 && !flourPicked) { flourPicked = true; r.find('.people-menu [data-person="${ids.sam}"]').click(); }
  else if (!names.length && !r[0].opening) { r[0].opening = true; r.find('.pick-person').click(); }
  return names;
})()`), ['Alex (you)', 'Sam']);
await eventually('Alex gives Flour to Sam: the server has it', () => sql(`select count(*) from public.tasks where title = 'Flour (plain)' and assignee = '${ids.sam}'`), '1');
check('...Alex’s page says Sam, though it didn’t know Flour', await whoOf(alex, 'Flour (plain)'), 'Sam');
await eventually('...and Sam’s says You at once, and tells Sam', async () => [await whoOf(sam, 'Flour (plain)'), await sam.js(`$('#message').is(':visible') ? $('#message span').text() : ''`)], ['You', 'Alex assigned you “Flour (plain)”.'], 6000);
check('Sam is to be told on his phone', sql(`select count(*) from public.assign_notices where user_id = '${ids.sam}'`), '1');
check('only Sam is reminded of it on its day', [sql(`select count(*) from public.assigned_elsewhere('g-alex')`), sql(`select count(*) from public.assigned_elsewhere('g-sam')`)], ['1', '0']);
// A task given to you as you make it (in Assigned to me) is asked for only if it's still no
// one's: asked for now, the server keeps it Sam's, and says so
check('Alex’s page asking for Flour only if it’s free: the server keeps it Sam’s, and says whose', await alex.js(`new Promise(function(resolve) {
  var r = ${row('Food shop', 'Flour (plain)')};
  shared.assign(r[0].card[0].list, r.attr('id'), shared.me(), function() { resolve('given'); }, function(status, theirs) { resolve([status, theirs === '${ids.sam}']); }, true);
})`), [412, true]);
check('...and it is', [sql(`select count(*) from public.tasks where title = 'Flour (plain)' and assignee = '${ids.sam}'`), await whoOf(alex, 'Flour (plain)')], ['1', 'Sam']);
await sam.js(`hideMessage(); $('#assigned-view').click(); true`);
check('Sam’s Assigned to me has it, and nothing else', await sam.js(`[$('#assigned-view').attr('aria-pressed'), $('#cards .claire > li:visible .todo').map(function() { return this.value; }).get()]`), ['true', ['Flour (plain)']]);
await sam.js(`$('#assigned-view').click(); ${row('Food shop', 'Flour (plain)')}.parent().find('.clear-person').click(); true`);
await eventually('Sam gives it back: nobody’s, for Alex too', async () => [sql(`select count(*) from public.tasks where assignee is not null`), await whoOf(alex, 'Flour (plain)'), await whoOf(sam, 'Flour (plain)')], ['0', '', ''], 6000);

// Siri: Alex makes a key for the shortcut, and says what to add, as the shortcut sends it
const now = new Date(), today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
const siri = async (key, text) => {
  const r = await fetch(SYNC + 'voice', { method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: JSON.stringify({ text, today }) });
  return r.status + ' ' + await r.text();
};
const siriKeys = () => alex.js(`$('#siri .siri-keys li span').map(function() { return this.textContent.replace(/made \\d+ \\w+/, 'made …'); }).get()`);
await alex.js(`hideMessage(); $('#siri-button').click(); true`);
check('Siri in the account menu: tasks go to your first list unless you name one', await alex.js(`[$('#siri')[0].open, $('#siri select option').map(function() { return $(this).text(); }).get()]`),
  [true, ['My Tasks (your first list)', 'Food shop', 'Garden']]);
await alex.js(`$('#siri .make').click(); true`);
await eventually('a key needs the server to have Alex’s Google sign-in, to add tasks with', () => alex.js(`$('#siri .siri-note span').text()`), 'Tab & Tick’s server needs your permission to add tasks to your Google Tasks.');
sql(`insert into public.google_tokens (google_sub, refresh_token) values ('g-alex', 'sealed') on conflict do nothing`); // as Allow would
await alex.js(`$('#siri .make').click(); true`);
await eventually('then Alex makes a key, shown once', async () => /^tt_[0-9a-f]{48}$/.test(await alex.js(`$('#siri .key').text()`)) && await alex.js(`$('#siri .siri-note')[0].hidden`), true);
const key = await alex.js(`$('#siri .key').text()`);
await eventually('...and listed', siriKeys, ['Key made …, not used yet']);
await shot(alex, 'siri');
check('“Bread to food shop”: added to that list, and Siri says so', await siri(key, 'Bread to food shop'), '200 Added “Bread” to Food shop.');
await eventually('...and it’s on the shared list straight away', async () => sql(`select count(*) from public.tasks where list_id = '${listId}' and title = 'Bread' and deleted_at is null`), '1', 3000);
await eventually('...in Alex’s Google list, and through the sync, Sam’s page', async () => [(await inGoogle('alex', 'Food shop')).tasks.includes('Bread'), (await seen(sam, 'Food shop')).split(', ').includes('Bread')], [true, true], 12000);
check('“Call the plumber tomorrow”: to the first list, for tomorrow', await siri(key, 'Call the plumber tomorrow'), '200 Added “Call the plumber” to My Tasks, for tomorrow.');
check('...which has it', (await inGoogle('alex', 'My Tasks')).tasks.includes('Call the plumber'), true);
await alex.js(`$('#siri select').val(${cardOf('Garden')}[0].list).trigger('change'); true`);
await wait(500);
check('Alex chooses Garden for tasks with no list named', await siri(key, 'Mow the lawn again'), '200 Added “Mow the lawn again” to Garden.');
check('a wrong key is told so', await siri('tt_' + '0'.repeat(48), 'Milk'), '401 This shortcut’s key isn’t right. Make a new one in Tab & Tick, under Siri in the account menu.');
await alex.js(`showSiriKeys(); true`);
await eventually('the key shows it’s been used', siriKeys, ['Key made …, last used just now']);
await alex.js(`$('#siri .siri-keys button').click(); true`);
await eventually('Alex removes it', siriKeys, []);
check('...and it no longer works', (await siri(key, 'Milk')).slice(0, 3), '401');
await alex.js(`$('#siri .close').click(); true`);

// ---- Viewers (…_viewers.sql), as in Google Docs: Alex invites someone to view only, and
// makes Sam a viewer, then an editor again
const roleOf = email => sql(`select coalesce(max(role), '') from public.list_members where list_id = '${listId}' and email = '${email}'`);
const peopleNow = () => alex.js(`$('#share .people li').map(function() { var r = $(this); return r.find('.name').text() + ' / ' + (r.find('.role-pick').val() || r.find('.role').text()); }).get()`);
await alex.js(`hideMessage(); shareList('${alexShop}'); true`);
await eventually('(the share dialog lists them)', peopleNow, ['Alex / Owner', 'Sam / editor']);
await alex.js(`$('#share .share-role').val('viewer'); $('#share input[type=email]').focus(); true`);
await alex.type('kit@example.com');
await alex.js(`$('#share form')[0].requestSubmit(); true`);
await eventually('Alex invites Kit to view only: the server has Kit as a viewer', () => roleOf('kit@example.com'), 'viewer');
await eventually('...as the dialog says', peopleNow, ['Alex / Owner', 'Sam / editor', 'kit@example.com / viewer']);
check('...and the message', await alex.js(`$('#message span').text()`), 'Shared with kit@example.com, to view only. They’ll get an email, and a notification if they use Tab & Tick.');
await alex.js(`$('#share .people li').eq(2).find('.role-pick').val('remove').trigger('change'); true`);
await eventually('Remove access takes Kit out', () => roleOf('kit@example.com'), '');
check('...and Kit isn’t told, if that’s not been sent yet', sql(`select count(*) from public.share_notices where email = 'kit@example.com'`), '0');
// Notify people unticked: nobody's told, so Alex is to send the link
await alex.js(`hideMessage(); $('#share .share-role').val('editor'); $('#share .share-notify input').prop('checked', false); $('#share input[type=email]').focus(); true`);
await alex.type('pat@example.com');
await alex.js(`$('#share form')[0].requestSubmit(); true`);
await eventually('Alex invites Pat with Notify people unticked: the server isn’t to tell Pat', () => [roleOf('pat@example.com'),
  sql(`select notify::text from public.list_members where list_id = '${listId}' and email = 'pat@example.com'`), sql(`select count(*) from public.share_notices where email = 'pat@example.com'`)],
  ['editor', 'false', '0']);
check('...and Alex is to send the link', await alex.js(`[$('#message span').text(), $('#message button').text()]`), ['Shared with pat@example.com. Send them the link so they know.', 'Copy link']);
await alex.js(`hideMessage(); $('#share .share-notify input').prop('checked', true); true`);
await alex.js(`$('#share input[type=email]').focus(); true`);
await alex.type('pat@example.com');
await alex.js(`$('#share form')[0].requestSubmit(); true`);
await eventually('Pat added again: not a new invite, so not told (the message says to send the link)', () => alex.js(`$('#message span').text()`), 'Shared with pat@example.com. Send them the link so they know.');
check('...and still not to be told', sql(`select count(*) from public.share_notices where email = 'pat@example.com'`), '0');
await eventually('(the share dialog lists Pat)', peopleNow, ['Alex / Owner', 'Sam / editor', 'pat@example.com / editor']);
await alex.js(`$('#share .people li').eq(2).find('.role-pick').val('remove').trigger('change'); true`);
await eventually('Remove access takes Pat out', () => roleOf('pat@example.com'), '');

// Sam has a task, and is made a viewer: it's no one's then, and Sam's page shows the list
// as one Sam can only view
sql(`set tabandtick.by = '${ids.alex}'; update public.tasks set assignee = '${ids.sam}' where list_id = '${listId}' and title = 'Flour (plain)';`);
await eventually('(Flour is Sam’s, as both pages show)', async () => [await whoOf(alex, 'Flour (plain)'), await whoOf(sam, 'Flour (plain)')], ['Sam', 'You'], 6000);
await sam.js(`hideMessage(); true`);
await alex.js(`$('#share .people li').eq(1).find('.role-pick').val('viewer').trigger('change'); true`);
await eventually('Alex makes Sam a viewer: the server has it, and Flour is no one’s', () => [roleOf('sam@example.com'), sql(`select count(*) from public.tasks where list_id = '${listId}' and assignee is not null`)], ['viewer', '0']);
await eventually('...as Alex is told', () => alex.js(`$('#message span').text()`), 'Sam can only view “Food shop” now. Tasks assigned to Sam are no longer assigned to anyone.');
await alex.js(`$('#share .close').click(); true`);
await eventually('Sam’s page shows at once that it’s view only, by the list’s name', () => sam.js(`(function() { var c = ${cardOf('Food shop')}; return [c.hasClass('view-only'), c.find('.view-label').is(':visible'), c.find('.list-title').prop('readOnly')]; })()`),
  [true, true, true], 6000);
await eventually('Sam’s Google list is named so, though the list keeps its name in Tab & Tick', async () => [!!(await inGoogle('sam', 'Food shop (view only)')), await inGoogle('sam', 'Food shop'), await sidebar(sam)],
  [true, null, 'My Tasks, Food shop'], 10000);
await eventually('...and Flour is no one’s on Sam’s page too', () => whoOf(sam, 'Flour (plain)'), '');
await shot(sam, 'view-only');
const samList = await sam.js(`${cardOf('Food shop')}[0].list`), samMine = (await inGoogle('sam', 'My Tasks')).id;
const shownBefore = await seen(sam, 'Food shop'), alexBefore = await seen(alex, 'Food shop'), storedBefore = stored();
check('Sam can read its tasks, but there’s nothing to change them with', await sam.js(`(function() {
  var t = ${row('Food shop', 'Flour (plain)')}, r = t.parent(), c = ${cardOf('Food shop')};
  return [t.prop('readOnly'), r.find('.notes').prop('readOnly'), t.siblings('input[type=checkbox]').prop('disabled'), r.children('.more').is(':visible'), r.children('.handle').css('display'),
    c.find('.new-task').is(':visible'), c.find('[data-list-do=rename]').css('display'), c.find('[data-list-do=delete-done]').css('display'), c.find('[data-list-do=delete]').text(),
    c.find('[data-list-do=hide]').css('display') !== 'none', c.find('[data-list-do=print]').length];
})()`), [true, true, true, false, 'none', false, 'none', 'none', 'Leave list', true, 1]);
await sam.js(`var t = ${row('Food shop', 'Flour (plain)')}; t.focus(); t.setCursorPosition(0); true`);
await sam.type('x');
await sam.key('Enter'); await sam.key('Backspace'); await sam.key('Tab');
await sam.js(`document.activeElement.blur(); true`);
check('typing, Enter, Backspace and Tab change nothing', [await seen(sam, 'Food shop'), await sam.js(`$('.todo').filter(function() { return !this.id; }).length`)], [shownBefore, 0]);
await sam.js(`${row('Food shop', 'Flour (plain)')}.siblings('input[type=checkbox]').prop('checked', true).trigger('change'); true`);
check('a tick that gets past the circle is put back, and Sam is told why', [await seen(sam, 'Food shop'), await sam.js(`$('#message span').text()`)], [shownBefore, 'You can only view “Food shop”.']);
await sam.js(`hideMessage(); newTask(${cardOf('Food shop')}); true`);
check('nor can Sam add a task', [await seen(sam, 'Food shop'), await sam.js(`$('#message span').text()`)], [shownBefore, 'You can only view “Food shop”.']);
await google('sam', 'POST', `lists/${samMine}/tasks`, { title: 'Post a card' });
await sam.js(`hideMessage(); refreshAll(); true`);
await eventually('(Sam has a task of their own)', () => seen(sam, 'My Tasks'), 'Post a card');
check('Sam’s own tasks can’t be moved to it: it’s not in their menu', await sam.js(`(function() { var r = ${row('My Tasks', 'Post a card')}.parent(); openMenu(r); var to = r.find('.menu [data-to]').length; closeMenu(); return to; })()`), 0);
await sam.js(`moveToList(${row('My Tasks', 'Post a card')}, '${samList}'); moveToList(${row('Food shop', 'Flour (plain)')}, '${samMine}'); true`);
await wait(1500);
check('...and nothing moves in or out of it', [await seen(sam, 'My Tasks'), await seen(sam, 'Food shop'), (await inGoogle('sam', 'My Tasks')).tasks], ['Post a card', shownBefore, ['Post a card']]);
check('Assign isn’t offered to Sam', await sam.js(`${row('Food shop', 'Flour (plain)')}.parent().hasClass('can-assign')`), false);
check('the server would refuse Sam’s changes, and the page doesn’t send them', await sam.js(`new Promise(function(resolve) {
  shared.request('PATCH', 'lists/cloud%3A${listId}/tasks/x', { title: 'Mine' }, function() { resolve('sent'); }, function(status) { resolve(status); });
})`), 403);
check('...and Sam’s share dialog says Sam can only view it, with no one to add', await sam.js(`(function() { shareList('${samList}'); return [$('#share .share-note').text(), $('#share .share-add').is(':visible')]; })()`),
  ['You can only view it, in Tab & Tick and in your Google Tasks. Its owner can make you an editor.', false]);
await eventually('...with Sam as a viewer there', () => sam.js(`$('#share .people li').map(function() { return $(this).find('.name').text() + ' / ' + $(this).find('.role').text(); }).get()`), ['Alex / Owner', 'Sam / Viewer']);
await sam.js(`$('#share .close').click(); true`);

// What Sam changes in Google Tasks is put back, and reaches no one
const samView = (await inGoogle('sam', 'Food shop (view only)')).id;
const flourInSam = (await google('sam', 'GET', `lists/${samView}/tasks`)).items.find(t => t.title === 'Flour (plain)').id;
await google('sam', 'PATCH', `lists/${samView}/tasks/${flourInSam}`, { status: 'completed' });
await google('sam', 'PATCH', `users/@me/lists/${samView}`, { title: 'Mine now' });
await google('sam', 'POST', `lists/${samView}/tasks`, { title: 'Sneaked in' });
await sam.js(`refreshAll(); true`);
await eventually('Sam ticks Flour, renames the list and adds a task in Google Tasks: all put back there', async () => {
  const g = await inGoogle('sam', 'Food shop (view only)');
  return [g && g.tasks.includes('Flour (plain)'), g && g.tasks.includes('Sneaked in'), !!(await inGoogle('sam', 'Mine now')), await seen(sam, 'Food shop')];
}, [true, false, false, shownBefore], 12000);
check('...and nobody else had any of it', [stored(), await seen(alex, 'Food shop')], [storedBefore, alexBefore]);

// Who a task is for still shows to Sam, in its details too, as an editor sees it, but Sam can't change it
sql(`set tabandtick.by = '${ids.alex}'; update public.tasks set assignee = '${ids.alex}' where list_id = '${listId}' and title = 'Flour (plain)';`);
await eventually('Alex takes Flour: Sam’s page shows it’s Alex’s', () => whoOf(sam, 'Flour (plain)'), 'Alex', 6000);
await sam.js(`hideMessage(); ${row('Food shop', 'Flour (plain)')}.focus(); true`);
check('...in its details too, as Sam opens it, with nothing to change it with', await sam.js(`(function() {
  var r = ${row('Food shop', 'Flour (plain)')}.parent(), chip = r.find('.pick-person');
  return [r.children('.details').is(':visible'), r.find('.assign-line').is(':visible'), chip.find('.person-label').text(), chip.prop('disabled'), r.find('.clear-person').is(':visible')];
})()`), [true, true, 'Alex', true, false]);
await sam.js(`document.activeElement.blur(); true`);
sql(`set tabandtick.by = '${ids.alex}'; update public.tasks set assignee = null where list_id = '${listId}' and title = 'Flour (plain)';`);
await eventually('...and Flour is no one’s again', () => whoOf(sam, 'Flour (plain)'), '', 6000);

// Alex's Assign offers only those who can change the list
await alex.js(`hideMessage(); true`);
await eventually('Alex’s Assign offers only Alex now', () => alex.js(`(function() {
  var r = ${row('Food shop', 'Flour (plain)')}.parent(), names = r.find('.people-menu button .name').map(function() { return this.textContent; }).get();
  if (!names.length && !r[0].openingAgain) { r[0].openingAgain = true; r.find('.pick-person').click(); }
  return names;
})()`), ['Alex (you)']);
await alex.js(`closeMenu(); true`);

// Made an editor again: Sam's Google list has the list's name, and Sam's changes reach Alex
await alex.js(`shareList('${alexShop}'); true`);
await eventually('(Sam shows as a viewer to Alex)', peopleNow, ['Alex / Owner', 'Sam / viewer']);
await alex.js(`$('#share .people li').eq(1).find('.role-pick').val('editor').trigger('change'); true`);
await eventually('Alex makes Sam an editor again', () => roleOf('sam@example.com'), 'editor');
await alex.js(`$('#share .close').click(); true`);
await eventually('Sam’s page can change it again, and Sam’s Google list is named as the list, synced both ways from now', async () => [await sam.js(`${cardOf('Food shop')}.hasClass('view-only')`), await sam.js(`${row('Food shop', 'Flour (plain)')}.prop('readOnly')`),
  !!(await inGoogle('sam', 'Food shop')), await inGoogle('sam', 'Food shop (view only)'), await sidebar(sam), sql(`select view_only from public.google_copies where list_id = '${listId}' and user_id = '${ids.sam}'`)],
  [false, false, true, null, 'My Tasks, Food shop', 'f'], 10000);
await sam.js(`hideMessage(); ${row('Food shop', 'Flour (plain)')}.siblings('input[type=checkbox]').click(); true`);
await eventually('Sam ticks Flour: Alex sees it', () => seen(alex, 'Food shop'), alexBefore.split(', ').filter(t => t !== 'Flour (plain)').join(', '), 10000);
check('no errors so far in Sam’s page', sam.errors, []);

// ---- Make owner (…_make_owner.sql), as in Google Docs: Alex hands Food shop to Sam, a viewer
// again, once Alex has said so; Sam can change it then, and say who can do what; Sam hands
// it back. Not offered for Pat, who hasn't opened it yet.
const ownerOf = () => sql(`select case owner when '${ids.alex}' then 'alex' when '${ids.sam}' then 'sam' else owner::text end from public.lists where id = '${listId}'`);
sql(`insert into public.list_members (list_id, email, notify, invited_by) values ('${listId}', 'pat@example.com', false, '${ids.alex}')`);
// What each page says, kept, as a message shows for only a few seconds
const keepSaid = `window.said = []; window.realShowMessage = window.realShowMessage || showMessage;
  showMessage = function(text) { said.push(text); return realShowMessage.apply(this, arguments); }; true`;
await alex.js(keepSaid);
await sam.js(keepSaid);
const said = (p, text) => p.js(`said.indexOf(${JSON.stringify(text)}) >= 0`);
await alex.js(`hideMessage(); new Promise(function(done) { shared.setRole('${alexShop}', 'sam@example.com', 'viewer', done, done); })`);
await eventually('(Sam is a viewer again, as Sam’s page and Google list show)', async () => [roleOf('sam@example.com'), await sam.js(`${cardOf('Food shop')}.hasClass('view-only')`),
  !!(await inGoogle('sam', 'Food shop (view only)'))], ['viewer', true, true], 10000);
await alex.js(`hideMessage(); shareList('${alexShop}'); true`);
await eventually('(Alex’s share dialog lists them)', peopleNow, ['Alex / Owner', 'Sam / viewer', 'pat@example.com / editor']);
check('Alex can make Sam the owner, who has opened it, but not Pat, who hasn’t yet', await alex.js(`$('#share .people li').map(function() {
  return $(this).find('.role-pick option').map(function() { return $(this).text(); }).get().join(', ');
}).get()`), ['', 'Editor, Viewer, Make owner, Remove access', 'Editor, Viewer, Remove access']);
await alex.js(`$('#share .people li').eq(1).find('.role-pick').val('owner').trigger('change'); true`);
check('choosing Make owner asks first, saying what it means, over the share dialog', await alex.js(`[$('#dialog')[0].open, $('#dialog h2').text(), $('#dialog p').text(), $('#dialog .ok').text(),
  $('#dialog .ok').hasClass('danger'), $('#share')[0].open, $('#share .people li').eq(1).find('.role-pick').val()]`),
  [true, 'Make Sam the owner?', '“Food shop” will be Sam’s: only Sam will be able to say who can do what in it, or delete it. You’ll be an editor, and only Sam can make you the owner again.',
    'Make owner', false, true, 'viewer']);
await alex.js(`$('#dialog .cancel').click(); true`);
await wait(500);
check('Cancel changes nothing', [await alex.js(`$('#dialog')[0].open`), await alex.js(`$('#share')[0].open`), ownerOf(), roleOf('sam@example.com'), roleOf('alex@example.com'),
  sql(`select count(*) from public.owner_notices`)], [false, true, 'alex', 'viewer', 'owner', '0']);
await alex.js(`$('#share .people li').eq(1).find('.role-pick').val('owner').trigger('change'); true`);
await alex.js(`$('#dialog form')[0].requestSubmit(); true`);
await eventually('Make owner: Sam owns Food shop, and Alex is an editor', () => [ownerOf(), roleOf('sam@example.com'), roleOf('alex@example.com'), roleOf('pat@example.com')],
  ['sam', 'owner', 'editor', 'editor']);
check('...and Sam is to be told, by Alex', sql(`select count(*) from public.owner_notices where list_id = '${listId}' and user_id = '${ids.sam}' and by_user = '${ids.alex}'`), '1');
await eventually('Alex’s share dialog shows Sam as the owner, and nothing for Alex to change', peopleNow, ['Sam / Owner', 'Alex / Editor', 'pat@example.com / Editor']);
check('...and Alex is told', await alex.js(`$('#message span').text()`), 'Sam is the owner of “Food shop” now. You’re an editor.');
await alex.js(`$('#share .close').click(); true`);
check('Alex’s menu says Leave, not Delete, now', await alex.js(`${cardOf('Food shop')}.find('[data-list-do=delete]').text()`), 'Leave list');
await eventually('Sam’s page: Sam can change it now, can delete it, and is told', async () => [...await sam.js(`(function() { var c = ${cardOf('Food shop')};
  return [c.hasClass('view-only'), c.find('.list-title').prop('readOnly'), c.find('[data-list-do=delete]').text()]; })()`), await said(sam, 'You’re the owner of “Food shop” now.')],
  [false, false, 'Delete list', true], 10000);
await eventually('...and Sam’s Google list is named as the list again, synced both ways from now', async () => [!!(await inGoogle('sam', 'Food shop')), await inGoogle('sam', 'Food shop (view only)'),
  sql(`select view_only from public.google_copies where list_id = '${listId}' and user_id = '${ids.sam}'`)], [true, null, 'f'], 10000);
await google('sam', 'POST', `lists/${(await inGoogle('sam', 'Food shop')).id}/tasks`, { title: 'Oat milk' });
await sam.js(`hideMessage(); refreshAll(); true`);
await eventually('what Sam adds in Google Tasks now reaches the list, and Alex', async () => [stored().split(', ').includes('Oat milk'), ((await seen(alex, 'Food shop')) || '').split(', ').includes('Oat milk')],
  [true, true], 12000);
const samPeople = () => sam.js(`$('#share .people li').map(function() { var r = $(this); return r.find('.name').text() + ' / ' + (r.find('.role-pick').val() || r.find('.role').text()); }).get()`);
await sam.js(`shareList(${cardOf('Food shop')}[0].list); true`);
await eventually('Sam’s share dialog: Sam says who can do what now, and can add people', async () => [await samPeople(), await sam.js(`$('#share .share-add').is(':visible')`)],
  [['Sam / Owner', 'Alex / editor', 'pat@example.com / editor'], true]);
await sam.js(`$('#share .people li').eq(1).find('.role-pick').val('owner').trigger('change'); true`);
check('Sam hands it back to Alex, asked first too', await sam.js(`[$('#dialog')[0].open, $('#dialog h2').text()]`), [true, 'Make Alex the owner?']);
await sam.js(`$('#dialog form')[0].requestSubmit(); true`);
await eventually('Alex owns it again, and Sam is an editor', () => [ownerOf(), roleOf('alex@example.com'), roleOf('sam@example.com')], ['alex', 'owner', 'editor']);
await eventually('...as both pages show', async () => [await sam.js(`${cardOf('Food shop')}.find('[data-list-do=delete]').text()`), await alex.js(`${cardOf('Food shop')}.find('[data-list-do=delete]').text()`),
  await said(alex, 'You’re the owner of “Food shop” now.'), await said(sam, 'Alex is the owner of “Food shop” now. You’re an editor.')], ['Leave list', 'Delete list', true, true], 10000);
await sam.js(`$('#share .close').click(); hideMessage(); showMessage = realShowMessage; true`);
await alex.js(`hideMessage(); showMessage = realShowMessage; true`);
sql(`delete from public.list_members where list_id = '${listId}' and email = 'pat@example.com'; delete from public.owner_notices;`);
check('no errors so far in Alex’s or Sam’s page', [...alex.errors, ...sam.errors], []);

// Sam leaves; Alex deletes
await sam.js(`shared.remove(${cardOf('Food shop')}[0].list); true`);
await wait(100);
check('leaving asks first', await sam.js(`[$('#dialog h2').text(), $('#dialog p').text()]`), ['Leave “Food shop”?', 'It’s removed from your lists and your Google Tasks. Whoever shared it can share it with you again.']);
await sam.js(`$('#dialog form')[0].requestSubmit(); true`);
await eventually('Sam leaves the list, and it goes from Sam’s Google Tasks', async () => [sql(`select string_agg(email, ',') from public.list_members where list_id = '${listId}'`), await sidebar(sam), await inGoogle('sam', 'Food shop')],
  ['alex@example.com', 'My Tasks', null]);
await alex.js(`shared.remove('${alexShop}'); true`);
await wait(100);
check('deleting says it’s for everyone', await alex.js(`$('#dialog p').text()`), 'It’s deleted for everyone it’s shared with, from Tab & Tick and their Google Tasks, and can’t be got back.');
await alex.js(`$('#dialog form')[0].requestSubmit(); true`);
await eventually('Alex deletes it, with its tasks, from the server and Google Tasks', async () => [sql(`select count(*) from public.tasks where list_id = '${listId}'`), await sidebar(alex), await inGoogle('alex', 'Food shop')],
  ['0', 'My Tasks, Garden', null]);

// The order of Alex's lists is kept on the server, for Alex's other devices
await alex.js(`moveList(lists[1].id, lists[0].id); true`);
const put = await alex.js(`listOrder().join(' ')`);
await eventually('moving a list keeps the new order on the server', async () => [sql(`select array_to_string(list_ids, ' ') from public.list_orders where user_id = '${ids.alex}'`), await alex.js(`!!orderKept().at && !orderKept().waiting`), await sidebar(alex)],
  [put, true, 'Garden, My Tasks']);
await alex.js(`listOrder($.map(lists, function(list) { return list.id; }).reverse()); orderKept({}); showLists(); true`); // as on a device with an order of its own, never matched
check('(a device with another order shows that)', await sidebar(alex), 'My Tasks, Garden');
await alex.js(`syncListOrder(); true`);
await eventually('...and takes the order from the server', async () => [await sidebar(alex), await alex.js(`listOrder().join(' ')`)], ['Garden, My Tasks', put]);
check('nobody else’s order is there', [await sam.js(`new Promise(function(r) { shared.listOrder(r, r); })`), sql(`select count(*) from public.list_orders`)], [null, '1']);

// ---- Anyone with the link can join Garden (…_link_access.sql), as Google Docs' General access
const linkHub = sql(`select id from public.lists where title = 'Garden'`);
const access = p => p.js(`(function() { var a = $('#share .general-access'); return [a.is(':visible'), a.find('.access-menu').is(':visible') ? a.find('.access-pick').val() : a.find('.access-fixed').text(),
  a.find('.access-note').text(), a.find('.access-role-menu').is(':visible') ? a.find('.access-role').val() : a.find('.access-role-fixed').text()]; })()`);
await alex.js(`hideMessage(); shareList(${cardOf('Garden')}[0].list); true`);
await eventually('Garden’s share dialog says only people added can open it, to start', () => access(alex), [true, '', 'Only people added can open it with the link', '']);
check('...and its link is the list’s alone', await alex.js(`shared.link(${cardOf('Garden')}[0].list)`), base + 'join/#list=' + linkHub);
await alex.js(`$('#share .access-pick').val('anyone').trigger('change'); true`);
await eventually('Alex lets anyone with the link join, as viewers to start, as in Google Docs', async () => [await access(alex),
  sql(`select role || ' ' || length(key) from public.list_links where list_id = '${linkHub}'`), await alex.js(`$('#message span').text()`)],
  [[true, 'anyone', 'Anyone with the link who logs in with Google can join', 'viewer'], 'viewer 32', 'Anyone with the link can join “Garden” now, to view it.']);
const linkKey = sql(`select key from public.list_links where list_id = '${linkHub}'`);
check('its link has its key now', await alex.js(`shared.link(${cardOf('Garden')}[0].list)`), base + 'join/#list=' + linkHub + '&key=' + linkKey);
await alex.js(`$('#share .close').click(); hideMessage(); true`);

await sam.cdp('Page.navigate', { url: 'about:blank' });
await wait(300);
await sam.load(base + 'index.html#list=' + linkHub + '&key=' + linkKey);
await eventually('Sam opens the link: Sam joins Garden, as a viewer, and it’s shown', async () => [sql(`select role || ' ' || via_link from public.list_members where list_id = '${linkHub}' and user_id = '${ids.sam}'`),
  await sam.js(`${cardOf('Garden')}.hasClass('view-only')`), await sam.js(`location.hash`)], ['viewer true', true, ''], 10000);
await alex.js(`shareList(${cardOf('Garden')}[0].list); true`);
await eventually('Alex sees Sam joined with the link', () => alex.js(`$('#share .people li').map(function() { return $(this).find('.name').text() + ' / ' + $(this).find('.email').text(); }).get()`),
  ['Alex / alex@example.com', 'Sam / sam@example.com · Joined with the link']);
await alex.js(`$('#share .access-role').val('editor').trigger('change'); true`);
await eventually('...and changes it to editors: the link is the same', async () => [await access(alex), sql(`select role || ' ' || key from public.list_links where list_id = '${linkHub}'`)],
  [[true, 'anyone', 'Anyone with the link who logs in with Google can join', 'editor'], 'editor ' + linkKey]);
await sam.js(`hideMessage(); shareList(${cardOf('Garden')}[0].list); true`);
await eventually('Sam, not its owner, sees who can join, but can’t change it', () => access(sam), [true, 'Anyone with the link', 'Anyone with the link who logs in with Google can join', 'Editor']);
await sam.js(`$('#share .close').click(); true`);
await alex.js(`$('#share .access-pick').val('').trigger('change'); true`);
await eventually('Alex turns it off: nobody more can join, and Sam is still in it', async () => [await access(alex), sql(`select count(*) from public.list_links where list_id = '${linkHub}'`),
  sql(`select count(*) from public.list_members where list_id = '${linkHub}' and user_id = '${ids.sam}'`), await alex.js(`$('#message span').text()`)],
  [[true, '', 'Only people added can open it with the link', ''], '0', '1', 'Only people added can open “Garden” now. Anyone who joined with the link is still in it.']);
await alex.js(`$('#share .close').click(); hideMessage(); true`);
await eve.cdp('Page.navigate', { url: 'about:blank' });
await wait(300);
await eve.load(base + 'index.html#list=' + linkHub + '&key=' + linkKey);
await eventually('Eve opens the link since turned off: she’s told it no longer lets anyone join, and sees nothing of it', async () => [await eve.js(`$('#dialog')[0].open && $('#dialog p').text()`),
  sql(`select count(*) from public.list_members where list_id = '${linkHub}' and email = 'eve@example.com'`), await eve.js(`shared.lists().length`)],
  ['Its link no longer lets anyone join. Ask whoever sent it for a new link, or to share the list with this account.', '0', 0], 10000);
await eve.js(`$('#dialog')[0].close(); true`);

// A notification that Alex shared Garden with Eve, tapped: Eve joins it, and it opens
const gardenHub = sql(`select id from public.lists where title = 'Garden'`);
sql(`insert into public.list_members (list_id, email, invited_by) values ('${gardenHub}', 'eve@example.com', '${ids.alex}')`);
check('(Eve is to be told)', sql(`select count(*) from public.share_notices where list_id = '${gardenHub}' and email = 'eve@example.com'`), '1');
await eve.js(`hideMessage(); openFromWidget({ list: 'cloud:${gardenHub}' }); true`);
await eventually('Eve taps the notification: she joins Garden, and it opens', async () => [(await sidebar(eve)).split(', ').sort().join(', '), await eve.js(`linkToOpen`),
  await eve.js(`$('#dialog')[0].open`), sql(`select count(*) from public.list_members where list_id = '${gardenHub}' and email = 'eve@example.com' and user_id = '${ids.eve}'`)],
  ['Garden, My Tasks', null, false, '1'], 10000);

check('no errors in any page', [...alex.errors, ...sam.errors, ...eve.errors], []);
sql(`delete from public.lists; delete from auth.users where email like '%@example.com';`);
console.log(failures ? failures + ' failed' : 'all passed');
server.close();
process.exit(failures ? 1 : 0); // which stops Deno, and Chrome (chrome.mjs)
