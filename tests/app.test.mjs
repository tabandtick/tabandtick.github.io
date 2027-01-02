// Tests the app in headless Chrome, with real key presses and clicks, against a
// small fake of Google Tasks that refuses what the real one refuses.
//
//   node tests/app.test.mjs        (Node 22 or later, and Chrome)
//
// Set CHROME to Chrome's path if it isn't where this looks.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startChrome } from './chrome.mjs';

const app = dirname(dirname(fileURLToPath(import.meta.url)));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
let serverDown = false; // without a connection: see offline()
const server = createServer((req, res) => {
  if (serverDown) return req.socket.destroy();
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '') || 'index.html';
  let file = join(app, path);
  if (file.startsWith(app) && existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html'); // as GitHub Pages does
  if (!file.startsWith(app) || !existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port + '/';

const port = await startChrome('test');
const wait = ms => new Promise(r => setTimeout(r, ms));
const targets = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const pending = {};
const pageErrors = [];
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (pending[m.id]) { pending[m.id](m); delete pending[m.id]; }
};
const cdp = (method, params = {}) => new Promise(r => { pending[++id] = r; ws.send(JSON.stringify({ id, method, params })); });
const js = async expr => {
  const m = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (!m.result) throw new Error("CDP: " + JSON.stringify(m.error));
  if (m.result.exceptionDetails) throw new Error(JSON.stringify(m.result.exceptionDetails));
  return m.result.result.value;
};
const KEYS = { ArrowUp: 38, ArrowDown: 40, Tab: 9, Backspace: 8, Delete: 46, Escape: 27, Enter: 13, z: 90 };
async function mouse(type, x, y) {
  await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  await wait(30);
}
async function hover(x, y) { await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' }); await wait(30); }
async function click(x, y) { await hover(x, y); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await wait(50); }
const box = sel => js(`(function() { var r = (${sel}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.top, r.bottom]; })()`);
const dayIso = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + 'T00:00:00.000Z'; };
const rowOf = title => `$('.claire .todo').filter(function() { return this.value === '${title}'; }).parent()[0]`;
async function key(name, mods = []) {
  const m = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
  const modifiers = mods.reduce((a, k) => a | m[k], 0);
  const code = name.length === 1 ? 'Key' + name.toUpperCase() : name;
  const base = { key: name, code, windowsVirtualKeyCode: KEYS[name], modifiers };
  await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await wait(50);
}
let failures = 0;
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (ok ? '' : '\n   got  ' + JSON.stringify(got) + '\n   want ' + JSON.stringify(want)));
}

// Until the page's own code has loaded: a fixed wait can be too short on a slow machine.
// atLeast keeps a step's old pause, for what the page starts as it opens, when it loads quicker.
async function loaded(atLeast = 0) {
  const start = Date.now();
  await wait(300);
  for (let i = 0; i < 150; i++) {
    try { if (await js(`document.readyState === 'complete' && typeof newCard === 'function' && typeof checkAuth === 'function'`)) return wait(Math.max(300, atLeast - (Date.now() - start))); } catch {}
    await wait(200);
  }
}

await cdp('Page.enable');
await cdp('Runtime.enable'); // to hear of errors in the page
await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }); // whatever the computer is set to
await cdp('Page.navigate', { url: base + 'index.html' });
await loaded();
await js(`
  tickPause = closeTime = openTime = reopenDelay = 0; // the pause and slides on ticking: timed in their own test
  window.sent = [];
  // A small Google: refuses a move whose parent is a subtask, or whose previous
  // task isn't under that parent, as the real one does.
  window.server = []; window.serverErrors = []; window.made = 0;
  window.setServer = function(tasks) { server = tasks.map(function(t) { return { id: t.id, parent: t.parent }; }); };
  window.send = function(method, path, body, answered, failed) {
    var done = function(result) { // as the real send does, Google having it
      if (method !== 'GET') waiting.saw(method, path, body);
      if (answered) answered(result);
    };
    var got = method === 'GET' && window.answerGet && answerGet(path); // a test's own answer
    if (got) return setTimeout(function() { if (done) done(got); }, 10);
    if (method === 'PATCH') return setTimeout(function() { if (window.noDeadline && body && body.deadline) { if (failed) failed(400); } else if (window.refuse) { if (failed) failed(500); } else if (done) done(body); }, window.patchDelay || 10); // saving a change
    if (method === 'DELETE') return setTimeout(function() {
      var gone = path.split('/').pop();
      server = server.filter(function(t) { return t.id !== gone; });
      if (done) done();
    }, 10);
    if (method === 'POST' && path.indexOf('/move') < 0 && path.split('?')[0].slice(-6) === '/tasks') { // making a task, slowly
      var cq = new URLSearchParams(path.split('?')[1] || '');
      return setTimeout(function() {
        var parent = cq.get('parent') || undefined, previous = cq.get('previous');
        var findc = function(x) { return server.find(function(t) { return t.id === x; }); };
        if ((parent && (!findc(parent) || findc(parent).parent)) || (previous && (!findc(previous) || findc(previous).parent !== parent))) {
          serverErrors.push('create ' + decodeURIComponent(path)); return failed && failed(400);
        }
        var task = { id: 'n' + (++window.made), parent: parent };
        (window.log = window.log || []).push('make ' + task.id + ' "' + (body && body.title) + '" ' + decodeURIComponent(path.split('?')[1] || ''));
        server.splice(previous ? server.indexOf(findc(previous)) + 1 : 0, 0, task);
        if (done) done({ id: task.id, parent: parent, title: body && body.title });
      }, 300);
    }
    var at = path.indexOf('/move');
    if (at < 0) return;
    var m = [null, path.slice(0, at).split('/').pop(), null, path.split('?')[1] || ''];
    sent.push(decodeURIComponent(path));
    var q = new URLSearchParams(m[3] || '');
    setTimeout(function() {
      if (q.get('destinationTasklist')) return done && done({});
      var id = m[1], parent = q.get('parent') || undefined, previous = q.get('previous');
      var find = function(x) { return server.find(function(t) { return t.id === x; }); };
      var bad = !find(id) || (parent && (!find(parent) || find(parent).parent || parent === id ||
        server.some(function(s) { return s.parent === id; }))) || (previous && (!find(previous) || find(previous).parent !== parent));
      if (bad) { serverErrors.push(decodeURIComponent(path)); return failed && failed(400); }
      var task = find(id);
      (window.log = window.log || []).push('move ' + id + ' ' + decodeURIComponent(m[3] || ''));
      server.splice(server.indexOf(task), 1);
      task.parent = parent;
      server.splice(previous ? server.indexOf(find(previous)) + 1 : 0, 0, task);
      if (done) done({});
    }, 80);
  };
  window.serverOrder = function() {
    return server.filter(function(t) { return !t.parent; }).map(function(t) {
      return [t.id].concat(server.filter(function(s) { return s.parent === t.id; }).map(function(s) { return '-' + s.id; })).join(' ');
    }).join(' ');
  };
  window.screenOrder = function() {
    return $('.claire li').map(function() { return ($(this).hasClass('subtask') ? '-' : '') + $(this).children('.todo').attr('id'); }).get().join(' ');
  };

  $('body').addClass('signed-in');
  lists = [{ id: 'L1', title: 'Test' }];
  var card = newCard(lists[0]); card[0].loaded = true; $('#cards').append(card);
  lists.push({ id: 'L2', title: 'Other' });
  setServer(window.FIRST = [
    { id: 'a', title: 'Alpha', position: '1' }, { id: 'b', title: 'Bravo', position: '2' },
    { id: 'c', title: 'Charlie', position: '3' }, { id: 'c1', title: 'Sub', parent: 'c', position: '1' },
    { id: 'd', title: 'Delta', position: '4' }]);
  showTasks(card, FIRST);
  window.state = function() {
    return {
      order: $('.claire li').map(function() { return ($(this).hasClass('subtask') ? '-' : '') + $(this).children('.todo').val(); }).get().join(' '),
      picked: $('li.picked .todo').map(function() { return this.value; }).get().join(' '),
      focus: document.activeElement.tagName + (document.activeElement.value ? ':' + document.activeElement.value : '')
    };
  };
  window.focusRow = function(title) {
    var t = $('.claire .todo').filter(function() { return this.value === title; });
    t.setCursorPosition(t.val().length);
  };
  true`);
const s = () => js('state()');

await js(`focusRow('Bravo')`);
await key('ArrowDown', ['shift']);
check('Shift+Down picks this row and the next', (await s()).picked, 'Bravo Charlie');
check('focus moves to the list', (await s()).focus, 'UL');
await key('ArrowDown', ['shift']);
check('Shift+Down again extends', (await s()).picked, 'Bravo Charlie Sub');
await key('ArrowUp', ['shift']);
check('Shift+Up shrinks', (await s()).picked, 'Bravo Charlie');

await key('ArrowUp', ['alt']);
check('Alt+Up moves the picked tasks together', (await s()).order, 'Bravo Charlie -Sub Alpha Delta');
check('still picked after moving', (await s()).picked, 'Bravo Charlie');
await key('ArrowUp', ['alt']);
check('Alt+Up at the top does nothing', (await s()).order, 'Bravo Charlie -Sub Alpha Delta');
await key('ArrowDown', ['alt']);
await key('ArrowDown', ['alt']);
check('Alt+Down twice', (await s()).order, 'Alpha Delta Bravo Charlie -Sub');
await key('z', ['meta']);
check('Cmd+Z undoes one whole move', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');

await js(`focusRow('Alpha')`);
check('clicking/focusing a row stops picking', (await s()).picked, '');
await key('ArrowDown', ['shift']);
await key('Tab');
check('Tab indents the picked rows', (await s()).order, 'Alpha -Bravo Charlie -Sub Delta');
await key('Tab', ['shift']);
check('Shift+Tab moves them out', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');

await key('Escape');
check('Escape stops picking', (await s()).picked, '');
check('...and goes back to typing in the row', (await s()).focus, 'TEXTAREA:Bravo');

await js(`focusRow('Delta')`);
await key('ArrowUp', ['shift']);
check('Shift+Up from the last row', (await s()).picked, 'Sub Delta');
await key('ArrowDown', ['shift']);
check('Shift+Down shrinks back towards where it started', (await s()).picked, 'Delta');
await key('ArrowUp', ['shift']);
await key('ArrowUp', ['shift']);
await key('ArrowUp', ['shift']);
check('back up two more', (await s()).picked, 'Bravo Charlie Sub Delta');
await key('ArrowUp');
check('Up stops, caret in the first picked row', (await s()).focus, 'TEXTAREA:Bravo');

await key('ArrowDown', ['shift']);
await key('Backspace');
check('Backspace deletes the picked tasks and subtasks', (await s()).order, 'Alpha Delta');
check('focus goes to the next row', (await s()).focus, 'TEXTAREA:Delta');
check('message', await js(`$('#message').text()`), '3 tasks deleted. Undo');
await key('z', ['meta']);
check('Cmd+Z brings them all back', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');

await js(`focusRow('Alpha')`);
await key('ArrowDown', ['shift']);
const copied = await js(`(function() {
  var data = new DataTransfer(), e = new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true });
  document.activeElement.dispatchEvent(e); return data.getData('text/plain'); })()`);
check('copy gives the titles', copied, 'Alpha\nBravo');


// Dragging the picked rows
await js(`$('#message').hide(); focusRow('Alpha')`);
await key('ArrowDown', ['shift']);
check('picked for dragging', (await s()).picked, 'Alpha Bravo');
let [hx, hy] = await box(`$(${rowOf('Alpha')}).children('.handle')[0]`);
await hover(hx, hy);
await mouse('mousePressed', hx, hy);
const d = await box(rowOf('Delta'));
for (const y of [hy + 20, hy + 60, d[3] - 2]) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hx, y, button: 'left', buttons: 1 });
await wait(50);
const held = await box(`$(${rowOf('Alpha')}).children('.handle')[0]`);
check('dragged tasks go where the pointer does, all of them together', [Math.abs(held[0] - hx) <= 1, Math.abs(held[1] - (d[3] - 2)) <= 1, await js(`$(${rowOf('Bravo')})[0].style.transform === $(${rowOf('Alpha')})[0].style.transform`)], [true, true, true]);
await mouse('mouseReleased', hx, d[3] - 2);
check('...and nothing is left shifted once dropped', await js(`$('#cards li').filter(function() { return this.style.transform; }).length`), 0);
check('dragging moves all the picked tasks', (await s()).order, 'Charlie -Sub Delta Alpha Bravo');
check('still picked after dragging', (await s()).picked, 'Alpha Bravo');
await key('z', ['meta']);
check('Cmd+Z undoes the whole drag', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');

// Dragging picked rows in among subtasks
async function dragPicked(from, toY, dx = 0) {
  const [x, y] = await box(`$(${rowOf(from)}).children('.handle')[0]`);
  await hover(x, y);
  await mouse('mousePressed', x, y);
  for (const yy of [y + 10, (y + toY) / 2, toY]) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + dx, y: yy, button: 'left', buttons: 1 });
  await wait(50);
  await mouse('mouseReleased', x + dx, toY);
}
await js(`focusRow('Alpha')`);
await key('ArrowDown', ['shift']);
let c = await box(rowOf('Charlie'));
await dragPicked('Alpha', c[3] + 2);
check('dropped between a task and its subtasks, they become subtasks', (await s()).order, 'Charlie -Alpha -Bravo -Sub Delta');
check('still picked', (await s()).picked, 'Alpha Bravo');
await key('z', ['meta']);
check('one undo puts them back', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');

await js(`focusRow('Alpha')`);
await key('ArrowDown', ['shift']);
let sb = await box(rowOf('Sub'));
await dragPicked('Alpha', sb[3] - 2, 40);
check('dragged right below the last subtask, they join them', (await s()).order, 'Charlie -Sub -Alpha -Bravo Delta');
await key('z', ['meta']);

await js(`focusRow('Bravo')`);
await key('ArrowDown', ['shift']);
check('a task with its subtask picked', (await s()).picked, 'Bravo Charlie');
let dl = await box(rowOf('Delta'));
await dragPicked('Bravo', dl[3] - 2, 40);
check('a task with subtasks stays a top-level task', (await s()).order, 'Alpha Delta Bravo Charlie -Sub');
await key('z', ['meta']);
check('back', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');

// Moving out several subtasks keeps their order
const reset = async tasks => { for (let i = 0; i < 100 && await js('moves.length'); i++) await wait(50); return js(`undoStack = []; setServer(${JSON.stringify(tasks)}); showTasks($('#cards .card').first(), ${JSON.stringify(tasks)}); true`); };
await reset([{ id: 't1', title: 'One', position: '1' }, { id: 't2', title: 'Two', parent: 't1', position: '1' },
  { id: 't3', title: 'Three', parent: 't1', position: '2' }, { id: 't4', title: 'Four', parent: 't1', position: '3' }]);
check('setup', (await s()).order, 'One -Two -Three -Four');
await js(`focusRow('Three')`);
await key('ArrowDown', ['shift']);
await key('Tab', ['shift']);
check('Shift+Tab on the last two keeps their order', (await s()).order, 'One -Two Three Four');
await key('z', ['meta']);
check('one undo', (await s()).order, 'One -Two -Three -Four');
await js(`focusRow('Two')`);
await key('ArrowDown', ['shift']);
await key('Tab', ['shift']);
check('Shift+Tab on the first two: the one below joins the last', (await s()).order, 'One Two Three -Four');
await key('z', ['meta']);
await js(`focusRow('Two')`);
await key('ArrowDown', ['shift']); await key('ArrowDown', ['shift']);
await key('Tab', ['shift']);
check('Shift+Tab on all three keeps their order', (await s()).order, 'One Two Three Four');
await key('Escape');
await reset([{ id: 'a', title: 'Alpha', position: '1' }, { id: 'b', title: 'Bravo', position: '2' },
  { id: 'c', title: 'Charlie', position: '3' }, { id: 'c1', title: 'Sub', parent: 'c', position: '1' },
  { id: 'd', title: 'Delta', position: '4' }]);

// Indenting and moving out quickly, many times: Google ends up as the screen shows
async function settled() {
  for (let i = 0; i < 100 && await js('moves.length || busy()'); i++) await wait(50); // moved, made and saved
  return [await js('serverErrors'), await js('serverOrder()'), await js('screenOrder()')];
}
async function rapid(label, tasks, first, picks, keys) {
  await reset(tasks);
  await js(`serverErrors = []; focusRow('${first}')`);
  for (let i = 0; i < picks; i++) await key('ArrowDown', ['shift']);
  for (const k of keys) await key(...k);
  const [errors, google, screen] = await settled();
  check(label + ': Google refused nothing', errors, []);
  check(label + ': Google has what the screen shows', google, screen);
  await key('Escape');
}
const fam = [{ id: 't1', title: 'One', position: '1' }, { id: 't2', title: 'Two', parent: 't1', position: '1' },
  { id: 't3', title: 'Three', parent: 't1', position: '2' }, { id: 't4', title: 'Four', position: '2' }];
const TAB = ['Tab'], OUT = ['Tab', ['shift']], UP = ['ArrowUp', ['alt']], DOWN = ['ArrowDown', ['alt']];
await rapid('out, in, out, in, out', fam, 'Two', 1, [OUT, TAB, OUT, TAB, OUT]);
await rapid('out, in, out, in', fam, 'Two', 1, [OUT, TAB, OUT, TAB]);
await rapid('just the last one, out and in', fam, 'Three', 0, [OUT, TAB, OUT, TAB, OUT]);
await rapid('out, then move about', fam, 'Two', 1, [OUT, UP, DOWN, DOWN, TAB, OUT, UP]);
await reset([{ id: 'a', title: 'Alpha', position: '1' }, { id: 'b', title: 'Bravo', position: '2' },
  { id: 'c', title: 'Charlie', position: '3' }, { id: 'c1', title: 'Sub', parent: 'c', position: '1' },
  { id: 'd', title: 'Delta', position: '4' }]);
await js(`$('#message').hide(); true`);

// Moving one subtask out: those below it become its subtasks
async function googleMatches(label) {
  await js('finishRemovals(); true'); // rather than wait out the time to undo
  const [errors, google, screen] = await settled();
  check(label + ': Google refused nothing', errors, []);
  check(label + ': Google has what the screen shows', google, screen);
  if (google !== screen) console.log('   what Google was asked:\n     ' + (await js('window.log || []')).join('\n     '));
  await js('window.log = []; true');
}
const fam5 = [{ id: 't1', title: 'One', position: '1' }, { id: 't2', title: 'Two', parent: 't1', position: '1' },
  { id: 't3', title: 'Three', parent: 't1', position: '2' }, { id: 't4', title: 'Four', parent: 't1', position: '3' },
  { id: 't5', title: 'Five', parent: 't1', position: '4' }, { id: 't6', title: 'Six', position: '2' }];
await reset(fam5);
await js(`serverErrors = []; focusRow('Three')`);
await key('Tab', ['shift']);
check('Shift+Tab on a middle subtask: it stays put and takes those below', (await s()).order, 'One -Two Three -Four -Five Six');
check('the caret stays in it', (await s()).focus, 'TEXTAREA:Three');
await googleMatches('middle');
await key('z', ['meta']);
check('one Cmd+Z puts it all back', (await s()).order, 'One -Two -Three -Four -Five Six');
await googleMatches('undo');
await js(`focusRow('Two')`);
await key('Tab', ['shift']);
check('the first subtask takes all the rest', (await s()).order, 'One Two -Three -Four -Five Six');
await googleMatches('first');
await js(`focusRow('Five')`);
await key('Tab', ['shift']);
check('the last one takes none', (await s()).order, 'One Two -Three -Four Five Six');
await googleMatches('last');
await js(`focusRow('Two')`);
await key('Tab');
check('Tab on a task with subtasks nests it, and they come along', (await s()).order, 'One -Two -Three -Four Five Six');
check('caret stays', (await s()).focus, 'TEXTAREA:Two');
await googleMatches('tab with subtasks');
await key('z', ['meta']);
check('one Cmd+Z', (await s()).order, 'One Two -Three -Four Five Six');
await googleMatches('undo tab');
await js(`focusRow('Five')`); await key('Tab');
check('setup: Two -Three -Four -Five', (await s()).order, 'One Two -Three -Four -Five Six');
await js(`focusRow('Two')`); await key('Tab');
check('nests under a task that has subtasks, at the end of them', (await s()).order, 'One -Two -Three -Four -Five Six');
await key('Tab', ['shift']);
check('Shift+Tab undoes it the other way', (await s()).order, 'One Two -Three -Four -Five Six');
await googleMatches('round trip');
await js(`$('.claire .todo').filter(function() { return this.id === 't4'; }).addClass('checked').siblings('input').prop('checked', true); focusRow('Two')`);
await key('Tab');
check('with a completed subtask it is refused', [(await s()).order, await js(`$('#message').text().trim()`)],
  ['One Two -Three -Four -Five Six', 'That task has completed subtasks, so it can\u2019t become one.']);
await reset(fam5);
await js(`$('.claire .todo').filter(function() { return this.id === 't4'; }).addClass('checked').siblings('input').prop('checked', true); focusRow('Three')`);
await key('Tab', ['shift']);
check('a completed one below stays with the old parent', (await s()).order, 'One -Two -Four Three -Five Six');
await reset([{ id: 'a', title: 'Alpha', position: '1' }, { id: 'b', title: 'Bravo', position: '2' },
  { id: 'c', title: 'Charlie', position: '3' }, { id: 'c1', title: 'Sub', parent: 'c', position: '1' },
  { id: 'd', title: 'Delta', position: '4' }]);
await js(`$('#message').hide(); true`);

// Typing fast: Tab under a task Google hasn't made yet
await reset([{ id: 't1', title: 'One', position: '1' }]);
await js(`serverErrors = []; focusRow('One')`);
const type = text => cdp('Input.insertText', { text });
await key('Enter'); await type('Two'); await key('Tab');
check('Tab under a task straight away', (await s()).order, 'One -Two');
await key('Enter'); await type('Three'); await key('Enter'); await type('Four');
await key('Enter'); await type('Five'); await key('Tab', ['shift']);
check('typing on', (await s()).order, 'One -Two -Three -Four Five');
await js(`focusRow('One')`); await key('Enter'); await type('New');
check('Enter on a task with subtasks makes the first of them', (await s()).order, 'One -New -Two -Three -Four Five');
await js(`focusRow('Five')`); await key('Enter'); await type('Six'); await key('Enter'); await type('Seven'); await key('Tab');
await js(`var t = $('.claire .todo').filter(function() { return this.value === 'Six'; }); t.setCursorPosition(1); true`);
await key('Enter');
check('Enter in the middle of a task still being made, with a subtask', (await s()).order, 'One -New -Two -Three -Four Five S -ix -Seven');
for (let i = 0; i < 60 && await js('busy()'); i++) await wait(100);
check('everything made and moved', await js('busy()'), false);
await googleMatches('typing fast');
await reset([{ id: 'a', title: 'Alpha', position: '1' }, { id: 'b', title: 'Bravo', position: '2' },
  { id: 'c', title: 'Charlie', position: '3' }, { id: 'c1', title: 'Sub', parent: 'c', position: '1' },
  { id: 'd', title: 'Delta', position: '4' }]);
await js(`$('#message').hide(); true`);

// Backspace joins a task with subtasks; they go with it
const fam6 = [{ id: 'p1', title: 'Alpha', position: '1' }, { id: 'p2', title: 'Beta', position: '2' },
  { id: 'p3', title: 'Gamma', parent: 'p2', position: '1' }, { id: 'p4', title: 'Delta', parent: 'p2', position: '2' }, { id: 'p5', title: 'One', position: '3' }];
const caretIn = (title, at) => js(`var t = $('.claire .todo').filter(function() { return this.value === '${title}'; }); t.setCursorPosition(${at} < 0 ? t.val().length : ${at}); true`);
await reset(fam6);
await js(`serverErrors = []; true`);
await caretIn('Beta', 0);
await key('Backspace');
check('Backspace at the start of Beta joins it to Alpha, taking its subtasks', [(await s()).order, (await s()).focus], ['AlphaBeta -Gamma -Delta One', 'TEXTAREA:AlphaBeta']);
check('the caret is where they meet', await js(`document.activeElement.selectionStart`), 5);
await key('z', ['meta']);
check('one Cmd+Z puts Beta back with its subtasks', (await s()).order, 'Alpha Beta -Gamma -Delta One');
await googleMatches('undo join');
await caretIn('Beta', 0);
await key('Backspace');
await googleMatches('join with subtasks');

await reset([{ id: 'q1', title: 'Pa', position: '1' }, { id: 'q2', title: 'Sa', parent: 'q1', position: '1' },
  { id: 'q3', title: 'Te', position: '2' }, { id: 'q4', title: 'T1', parent: 'q3', position: '1' }, { id: 'q5', title: 'T2', parent: 'q3', position: '2' }]);
await js(`serverErrors = []; true`);
await caretIn('Te', 0);
await key('Backspace');
check('joined onto a subtask, the subtasks go to its parent', (await s()).order, 'Pa -SaTe -T1 -T2');
await googleMatches('join onto a subtask');

await reset([{ id: 'r1', title: 'Ay', position: '1' }, { id: 'r2', title: 'Bee', position: '2' }, { id: 'r3', title: 'B1', parent: 'r2', position: '1' }]);
await js(`serverErrors = []; true`);
await caretIn('Ay', -1);
await key('Delete');
check('Delete at the end of a task joins the next, with its subtask', (await s()).order, 'AyBee -B1');
await googleMatches('delete join');

await reset([{ id: 'a', title: 'Alpha', position: '1' }, { id: 'b', title: 'Bravo', position: '2' },
  { id: 'c', title: 'Charlie', position: '3' }, { id: 'c1', title: 'Sub', parent: 'c', position: '1' },
  { id: 'd', title: 'Delta', position: '4' }]);
await js(`$('#message').hide(); true`);

// Shift+click
async function shiftClick(title, mods = 8) {
  const [x, y] = await box(`$(${rowOf(title)}).children('.todo')[0]`);
  await hover(x, y);
  for (const type of ['mousePressed', 'mouseReleased'])
    await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, modifiers: mods });
  await wait(60);
}
await js(`focusRow('Alpha')`);
await shiftClick('Charlie');
check('Shift+click picks from the row being edited', (await s()).picked, 'Alpha Bravo Charlie');
check('focus on the list, no caret', (await s()).focus, 'UL');
await shiftClick('Bravo');
check('Shift+click again moves the end', (await s()).picked, 'Alpha Bravo');
await key('ArrowDown', ['shift']);
check('then Shift+Down carries on', (await s()).picked, 'Alpha Bravo Charlie');
await shiftClick('Delta', 0);
check('a plain click stops picking and edits', [(await s()).picked, (await s()).focus], ['', 'TEXTAREA:Delta']);
await js(`document.activeElement.blur()`);
await shiftClick('Bravo');
check('Shift+click with nothing being edited picks that row', (await s()).picked, 'Bravo');
await shiftClick('Sub');
check('...and the next Shift+click extends from it', (await s()).picked, 'Bravo Charlie Sub');
await key('Escape');

// Cmd+click
const CMD = process.platform === 'darwin' ? 4 : 2, SHIFT = 8; // Cmd on a Mac, Ctrl elsewhere
await js(`focusRow('Alpha')`);
await shiftClick('Charlie', CMD);
check('Cmd+click adds a row, not the ones between', (await s()).picked, 'Alpha Charlie');
await shiftClick('Delta', CMD);
check('Cmd+click another', (await s()).picked, 'Alpha Charlie Delta');
await shiftClick('Charlie', CMD);
check('Cmd+click a picked row takes it away', (await s()).picked, 'Alpha Delta');
await shiftClick('Bravo', SHIFT);
check('Shift+click then adds a range from there', (await s()).picked, 'Alpha Bravo Delta');
await shiftClick('Charlie', SHIFT);
check('...and moves its end, keeping the others', (await s()).picked, 'Alpha Bravo Charlie Delta');
await key('Escape');
await js(`document.activeElement.blur()`);
await shiftClick('Alpha', CMD);
await shiftClick('Charlie', CMD);
check('Cmd+click with nothing being edited', (await s()).picked, 'Alpha Charlie');
await key('ArrowDown', ['shift']);
check('Shift+Down carries on from the last one clicked', (await s()).picked, 'Alpha Charlie Sub');
await shiftClick('Sub', CMD);
await shiftClick('Charlie', CMD);
check('down to one row', (await s()).picked, 'Alpha');
await shiftClick('Alpha', CMD);
check('none left stops picking', [(await s()).picked, await js('picked')], ['', null]);

await js(`focusRow('Bravo')`);
await shiftClick('Delta', CMD);
await key('Backspace');
check('deleting rows apart', (await s()).order, 'Alpha Charlie -Sub');
check('message', await js(`$('#message').text()`), '2 tasks deleted. Undo');
await key('z', ['meta']);
check('Cmd+Z puts each back in its own place', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');

await js(`focusRow('Alpha')`);
await shiftClick('Charlie', CMD);
await key('Backspace');
check('a task and its subtask, apart from another', (await s()).order, 'Bravo Delta');
await key('z', ['meta']);
check('back in place', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');

await js(`$('#message').hide(); focusRow('Alpha')`);
await shiftClick('Charlie', CMD);
const dl2 = await box(rowOf('Delta'));
await dragPicked('Alpha', dl2[3] - 2);
check('dragging rows apart brings them together', (await s()).order, 'Bravo Delta Alpha Charlie -Sub');
await key('z', ['meta']);
check('undo', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');

await js(`focusRow('Alpha')`);
await shiftClick('Charlie', CMD);
await key('ArrowDown', ['alt']);
check('Alt+Down moves each down one', (await s()).order, 'Bravo Alpha Delta Charlie -Sub');
await key('z', ['meta']);
await key('Escape');

// A blank row has a tick circle; ticking one never made just removes it
await js(`var c = $('#cards .card').first(), r = taskRow({}, c); c.find('.claire').prepend(r); refreshRows(); r.children('.todo').focus(); true`);
check('blank row added', (await s()).order, ' Alpha Bravo Charlie -Sub Delta');
check('its circle shows', await js(`getComputedStyle($('.claire li').first().children('input')[0]).visibility`), 'visible');
const [bx, by] = await box(`$('.claire li').first().children('input')[0]`);
await click(bx, by);
check('ticking it removes it', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');

// Leaving a new blank task removes it, as in Google Tasks
const addBlank = () => js(`var c = $('#cards .card').first(), r = taskRow({}, c); c.find('.claire').prepend(r); refreshRows(); r.children('.todo').focus(); true`);
await addBlank();
check('blank task added', (await s()).order, ' Alpha Bravo Charlie -Sub Delta');
let [ax, ay] = await box(`$(${rowOf('Bravo')}).children('.todo')[0]`);
await click(ax, ay);
await wait(50);
check('clicking another task removes it', [(await s()).order, (await s()).focus], ['Alpha Bravo Charlie -Sub Delta', 'TEXTAREA:Bravo']);
await addBlank();
await js(`var r = $('.claire li').first(); openDetails(r); true`);
await wait(50);
check('opening its notes keeps it', (await s()).order, ' Alpha Bravo Charlie -Sub Delta');
await js(`focusRow('Alpha')`); await wait(50);
check('...then leaving the notes for another task removes it', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');
await addBlank();
await key('ArrowDown', ['shift']);
check('picking from it keeps it', (await s()).picked, ' Alpha');
await key('Escape'); await js(`focusRow('Bravo')`); await wait(50);
check('...until it is left', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');
await addBlank();
await key('ArrowDown'); await wait(50);
check('the down arrow leaves it too', [(await s()).order, (await s()).focus], ['Alpha Bravo Charlie -Sub Delta', 'TEXTAREA:Alpha']);
await addBlank();
await cdp('Input.insertText', { text: 'x' });
await js(`focusRow('Bravo')`); await wait(50);
check('one with a title stays', (await s()).order, 'x Alpha Bravo Charlie -Sub Delta');
await js(`$('.claire li').first().children('.todo')[0].deleted = true; $('.claire li').first().remove(); refreshRows(); true`);

// Details under the task being edited
const shown = sel => js(`$(${sel}).is(':visible')`);
const bravo = rowOf('Bravo');
await js(`focusRow('Bravo')`);
check('editing a task shows its details', [await shown(`$(${bravo}).children('.details')`), await shown(`$(${rowOf('Alpha')}).children('.details')`)], [true, false]);
const chip = async label => { const [x, y] = await box(`$(${bravo}).find('.chip').filter(function() { return $(this).text() === '${label}'; })[0]`); await click(x, y); };
const dueOf = () => js(`$(${bravo}).find('.due').val()`);
const today = await js('dayFrom(0)'), tomorrow = await js('dayFrom(1)');
await chip('Tomorrow');
check('Tomorrow sets the date', [await dueOf(), await js(`$(${bravo}).find('[data-due=1]').hasClass('on')`)], [tomorrow, true]);
check('...and the details stay open', await shown(`$(${bravo}).children('.details')`), true);
// Safari and the iPhone take the focus off the title when you press a button, which would close
// the details before the click lands: so pressing one mustn't move the focus at all
check('...and pressing it leaves the caret in the title', (await s()).focus, 'TEXTAREA:Bravo');
await chip('Today');
check('Today replaces it', [await dueOf(), await js(`$(${bravo}).find('.on').text()`)], [today, 'Today']);
await chip('Today');
check('Today again takes it off', await dueOf(), '');
await chip('Tomorrow');
const [cx, cy] = await box(`$(${bravo}).find('.clear-due')[0]`);
await click(cx, cy);
check('the cross clears it, and the details stay', [await dueOf(), await shown(`$(${bravo}).find('.clear-due')`), await shown(`$(${bravo}).children('.details')`), (await s()).focus], ['', false, true, 'TEXTAREA:Bravo']);
await js(`$(${bravo}).find('.due').val('2027-03-02').trigger('change'); true`);
check('another date shows on the calendar chip', await js(`$(${bravo}).find('.pick-date').hasClass('on') && $(${bravo}).find('.pick-label').text()`), await js(`dayName('2027-03-02')`));
{
  const tapped = () => js(`(function() { var r = $(${bravo}).find('.pick-date')[0].getBoundingClientRect(), el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return $(el).is('.due') ? 'date field' : $(el).closest('.pick-date').length ? 'button' : el.className; })()`);
  const here = await tapped();
  await js(`document.documentElement.classList.add('ios'); true`);
  check('the calendar chip’s button takes the tap, to open the picker, but on an iPhone or iPad (where it can’t) the date field does', [here, await tapped()], ['button', 'date field']);
  await js(`document.documentElement.classList.remove('ios'); true`);
}
// A deadline: Google's second date, the day a task must be done by
{
  const dl = () => js(`(function() { var r = $(${bravo}); return [r.find('.deadline-label').text(), r.find('.until').text(), r.find('.clear-deadline').is(':visible')]; })()`);
  const set = day => js(`$(${bravo}).find('.deadline').val('${day}').trigger('change'); saveTask($(${bravo}).children('.todo')); true`);
  check('a task without a deadline offers to add one', await dl(), ['Add deadline', '', false]);
  await js(`window.deadlinesSent = []; window.sendWas = send; send = function(method, path, body) { if (body && 'deadline' in body) deadlinesSent.push(method + ' ' + JSON.stringify(body.deadline)); return sendWas.apply(this, arguments); }; true`);
  await set('2027-03-05');
  await wait(500);
  const name = 'Deadline: ' + await js(`dayName('2027-03-05')`);
  check('choosing a day shows it on its chip and under the task, and sends it as Google has it', [await dl(), await js('deadlinesSent'), await js(`$(${bravo}).find('.due').val()`)],
    [[name, name, true], ['PATCH {"date":{"year":2027,"month":3,"day":5}}'], '2027-03-02']);
  check('...with its flag before the words, not over them, as the time chip’s clock and the calendar are', await js(`(function() {
    var chip = $(${bravo}).find('.pick-deadline'), i = chip.find('.icon')[0].getBoundingClientRect(), l = chip.find('.deadline-label')[0].getBoundingClientRect();
    return [i.right <= l.left, $(${bravo}).find('.details .pick .icon').get().every(function(icon) { return getComputedStyle(icon).position !== 'absolute'; })];
  })()`), [true, true]);
  await set('2020-01-01');
  await wait(300);
  check('one that’s gone by is red', await js(`[$(${bravo}).find('.until').hasClass('overdue'), $(${bravo}).find('.pick-deadline').hasClass('overdue')]`), [true, true]);
  await click(...(await box(`$(${bravo}).find('.clear-deadline')[0]`)).slice(0, 2));
  await js(`saveTask($(${bravo}).children('.todo')); true`);
  await wait(500);
  check('the cross clears it, at Google too, and the details stay', [await dl(), (await js('deadlinesSent')).pop(), await shown(`$(${bravo}).children('.details')`), (await s()).focus], [['Add deadline', '', false], 'PATCH null', true, 'TEXTAREA:Bravo']);
  await js(`window.noDeadline = true; true`);
  await set('2027-04-01');
  await wait(300);
  check('a deadline Google won’t take, as for a repeating task, comes off again, saying so', [await dl(), await js(`$('#message span').text()`), await js(`isUnsaved($(${bravo}).children('.todo'))`)],
    [['Add deadline', '', false], 'Google Tasks wouldn’t take that deadline. A repeating task can’t have one.', false]);
  check('a deadline is read from Google’s task', await js(`(function() { var r = taskRow({ id: 'dl1', title: 'Report', deadline: { date: { year: 2027, month: 1, day: 9 } } }, cardFor(lists[0].id)); return [r.find('.deadline').val(), current(r.children('.todo')).deadline, r.find('.until').text() === 'Deadline: ' + dayName('2027-01-09')]; })()`), ['2027-01-09', '2027-01-09', true]);
  await js(`window.noDeadline = false; send = sendWas; hideMessage(); true`);
}
// A reminder time of its own: kept on Tab & Tick's server, where the account has a session there
{
  const time = () => js(`(function() { var r = $(${bravo}); return [r.find('.time-pick').is(':visible'), r.find('.time-label').text(), r.find('.clear-time').is(':visible'), r.find('.when').text()]; })()`);
  const day = await js(`dayName('2027-03-02')`), three = await js('timeName(905)');
  check('without a session on the server, no time is offered', (await time())[0], false);
  await js(`window.timesSent = []; window.daysSent = []; window.realInCloud2 = shared.inCloud; window.realTimes = shared.taskTimes; window.realSetTime = shared.setTaskTime;
    shared.inCloud = function() { return true; };
    shared.taskTimes = function(done) { setTimeout(function() { done({}); }, 0); };
    shared.setTaskTime = function(list, task, minute, done, failed, days) { timesSent.push(minute); daysSent.push(days); setTimeout(function() { if (window.noTimes) failed(500); else if (done) done(); }, 0); };
    if (!$(${bravo}).children('.todo').attr('id')) $(${bravo}).children('.todo').attr('id', 'bravo-id');
    loadTaskTimes(); true`);
  await wait(100);
  check('with one, a task with a date offers to add a time', await time(), [true, 'Add time', false, day]);
  await js(`$(${bravo}).find('.remind-at').val('15:05').trigger('change'); true`);
  await wait(100);
  check('choosing one shows it on its chip and after the date, and keeps it on the server', [await time(), await js('timesSent')], [[true, three, true, day + ', ' + three], [905]]);
  // ...on a day before the date, as the day before at 15:05 (…_remind_days_before.sql)
  const remindDay = () => js(`(function() { var r = $(${bravo}); return [r.find('.day-pick').is(':visible'), r.find('.day-label').text(), r.find('.pick-day').hasClass('on'), r.find('.remind-day').val()]; })()`);
  check('with a time, its day is offered beside it: on the day, to start', await remindDay(), [true, 'On the day', false, '0']);
  check('...as the day before, two days before or a week before', await js(`$(${bravo}).find('.remind-day option').map(function() { return $(this).text(); }).get()`),
    ['On the day', 'The day before', '2 days before', 'A week before']);
  await js(`$(${bravo}).find('.remind-day').val('1').trigger('change'); true`);
  await wait(100);
  check('choosing the day before shows it, and after the date, and keeps it on the server with the time',
    [await remindDay(), (await time())[3], (await js('timesSent')).slice(-1)[0], (await js('daysSent')).slice(-1)[0]], [[true, 'The day before', true, '1'], day + ', reminder the day before at ' + three, 905, 1]);
  const four = await js('timeName(960)');
  await js(`$(${bravo}).find('.remind-at').val('16:00').trigger('change'); true`);
  await wait(100);
  check('changing the time keeps the day', [await remindDay(), (await time())[3], (await js('daysSent')).slice(-1)[0]], [[true, 'The day before', true, '1'], day + ', reminder the day before at ' + four, null]); // left out: kept as it is
  await js(`window.noTimes = true; $(${bravo}).find('.remind-day').val('7').trigger('change'); true`);
  await wait(100);
  check('a day the server couldn’t keep goes back to what it was, saying so', [await remindDay(), await js(`$('#message span').text().slice(0, 36)`)], [[true, 'The day before', true, '1'], 'Could not save the reminder time.']);
  await js(`window.noTimes = false; hideMessage(); $(${bravo}).find('.remind-day').val('0').trigger('change'); true`);
  await wait(100);
  check('...and on the day again, it’s as before', [await remindDay(), (await time())[3], (await js('daysSent')).slice(-1)[0]], [[true, 'On the day', false, '0'], day + ', ' + four, 0]);
  await js(`$(${bravo}).find('.remind-at').val('15:05').trigger('change'); true`);
  await wait(100);
  await js(`window.noTimes = true; $(${bravo}).find('.remind-at').val('08:00').trigger('change'); true`);
  await wait(100);
  check('one the server couldn’t keep goes back to what it was, saying so', [await time(), await js(`$('#message span').text().slice(0, 36)`)], [[true, three, true, day + ', ' + three], 'Could not save the reminder time.']);
  await js(`window.noTimes = false; hideMessage(); true`);
  await click(...(await box(`$(${bravo}).find('.clear-time')[0]`)).slice(0, 2));
  await wait(100);
  check('its cross takes it off, and the details stay', [await time(), (await js('timesSent')).pop(), await shown(`$(${bravo}).children('.details')`)], [[true, 'Add time', false, day], null, true]);
  check('...and its day with it', (await remindDay())[0], false);
  await js(`$(${bravo}).find('.remind-at').val('15:05').trigger('change'); $(${bravo}).find('.due').val('').trigger('change'); true`);
  await wait(100);
  check('clearing the date takes the time off too, and stops offering one', [(await time())[0], (await js('timesSent')).pop()], [false, null]);
  await js(`$(${bravo}).find('.due').val('2027-03-02').trigger('change'); shared.inCloud = realInCloud2; shared.taskTimes = realTimes; shared.setTaskTime = realSetTime; taskTimes = {}; timesKnown = false;
    if ($(${bravo}).children('.todo').attr('id') === 'bravo-id') $(${bravo}).children('.todo').removeAttr('id'); renderMeta($(${bravo})); true`);
}
const [nx, ny] = await box(`$(${bravo}).find('.notes')[0]`);
await click(nx, ny);
await cdp('Input.insertText', { text: 'Some notes' });
check('typing in Details', [await js(`$(${bravo}).find('.notes').val()`), (await s()).focus], ['Some notes', 'TEXTAREA:Some notes']);
await key('Escape');
check('Escape goes back to the title', (await s()).focus, 'TEXTAREA:Bravo');
await js(`focusRow('Alpha')`);
check('leaving hides the details, and the summary shows', [await shown(`$(${bravo}).children('.details')`), await js(`$(${bravo}).find('.meta').text()`)],
  [false, (await js(`dayName('2027-03-02')`)) + 'Some notes']);
await js(`setValues($(${bravo}).children('.todo'), { title: 'Bravo', notes: '', due: '' }); $(${bravo}).children('.todo')[0].saved = current($(${bravo}).children('.todo')); true`);

// Backspace in a task with no title deletes it, notes and date too
await js(`var t = $(${rowOf('Bravo')}).children('.todo'); t[0].lastTitle = 'Bravo'; setValues(t, { title: '', notes: 'Some notes', due: dayFrom(0) }); t.setCursorPosition(0); true`);
await key('Backspace');
check('Backspace deletes it rather than joining it', [(await s()).order, (await s()).focus], ['Alpha Charlie -Sub Delta', 'TEXTAREA:Alpha']);
check('...leaving the task above as it was', await js(`current($(${rowOf('Alpha')}).children('.todo'))`), { title: 'Alpha', notes: '', due: '', deadline: '' });
await key('z', ['meta']);
check('Cmd+Z brings it back, title and all', [(await s()).order, await js(`current($(${rowOf('Bravo')}).children('.todo'))`)],
  ['Alpha Bravo Charlie -Sub Delta', { title: 'Bravo', notes: 'Some notes', due: today, deadline: '' }]);
await js(`var t = $(${rowOf('Bravo')}).children('.todo'); setValues(t, { title: 'Bravo', notes: '', due: '' }); t[0].saved = current(t); $('#message').hide(); true`);
await js(`focusRow('Alpha')`);
await key('Enter');
await js(`var t = $('.claire .todo').filter(function() { return !this.value; }); setValues(t, { title: '', notes: 'Unsaved notes', due: '' }); t.setCursorPosition(0); true`);
await key('Backspace');
check('a new one with notes goes too', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');
await key('z', ['meta']);
check('...and comes back', [(await s()).order, await js(`$('.claire li').eq(1).find('.notes').val()`)], [' Bravo Charlie -Sub Delta'.replace(' Bravo', 'Alpha  Bravo'), 'Unsaved notes']);
await js(`var r = $('.claire li').eq(1); r.children('.todo')[0].deleted = true; r.remove(); refreshRows(); $('#message').hide(); true`);

// The menu of a picked row
await js(`focusRow('Alpha')`);
await key('ArrowDown', ['shift']);
let [mx, my] = await box(`$(${rowOf('Bravo')}).children('.more')[0]`);
await click(mx, my);
check('menu opens, still picked', [await js(`$('.menu-open').length`), (await s()).picked], [1, 'Alpha Bravo']);
let [ix, iy] = await box(`$('.menu-open [data-move=down]')[0]`);
await click(ix, iy);
check('Move down from the menu moves them all', (await s()).order, 'Charlie -Sub Alpha Bravo Delta');
check('...and they stay picked, with keys working', (await s()).focus, 'UL');
await key('z', ['meta']);
check('one undo', (await s()).order, 'Alpha Bravo Charlie -Sub Delta');

await js(`focusRow('Alpha')`);
await key('ArrowDown', ['shift']);
[mx, my] = await box(`$(${rowOf('Alpha')}).children('.more')[0]`);
await click(mx, my);
[ix, iy] = await box(`$('.menu-open [data-to=L2]')[0]`);
await js(`sent = []`);
await click(ix, iy);
await wait(300);
check('Move to Other takes both, last first', [(await s()).order, await js('sent')],
  ['Charlie -Sub Delta', ['lists/L1/tasks/b/move?destinationTasklist=L2', 'lists/L1/tasks/a/move?destinationTasklist=L2']]);
check('message', await js(`$('#message').text()`), 'Moved 2 tasks to Other. Undo');

// A task with subtasks takes them with it, each under it in the other list, as in Google Tasks
await js(`$('#message').hide(); true`);
await wait(300);
await reset([{ id: 'p1', title: 'Party', position: '1' }, { id: 'k1', title: 'Cake', parent: 'p1', position: '1' },
  { id: 'k2', title: 'Balloons', parent: 'p1', position: '2' }, { id: 'p2', title: 'Rest', position: '2' }]);
await js(`sent = []; moveToList($(${rowOf('Party')}).children('.todo'), 'L2'); true`);
await wait(400);
check('moving a task with subtasks to another list takes them too, in order, under it', [(await s()).order, await js('sent')],
  ['Rest', ['lists/L1/tasks/p1/move?destinationTasklist=L2', 'lists/L1/tasks/k1/move?destinationTasklist=L2&parent=p1', 'lists/L1/tasks/k2/move?destinationTasklist=L2&parent=p1&previous=k1']]);
check('...and says so', await js(`$('#message').text()`), 'Moved to Other. Undo');

// ---- Dragging does what Tab and Shift+Tab do with subtasks

await reset([{ id: 'g1', title: 'Ann', position: '1' }, { id: 'g2', title: 'Ben', position: '2' },
  { id: 'g3', title: 'Bea', parent: 'g2', position: '1' }, { id: 'g4', title: 'Bo', parent: 'g2', position: '2' }, { id: 'g5', title: 'Cy', position: '3' }]);
await js(`serverErrors = []; $('#message').hide(); true`);
let ann = await box(rowOf('Ann'));
await dragPicked('Ben', ann[3] - 2, 40);
check('dragging a task with subtasks under another: they all go under it, as Tab does', (await s()).order, 'Ann -Ben -Bea -Bo Cy');
await googleMatches('drag a family in');
await key('z', ['meta']);
check('one undo', (await s()).order, 'Ann Ben -Bea -Bo Cy');
await googleMatches('undo the drag');

await reset([{ id: 'h1', title: 'Pa', position: '1' }, { id: 'h2', title: 'S1', parent: 'h1', position: '1' },
  { id: 'h3', title: 'S2', parent: 'h1', position: '2' }, { id: 'h4', title: 'S3', parent: 'h1', position: '3' }, { id: 'h5', title: 'Qu', position: '2' }]);
await js(`serverErrors = []; true`);
let s2 = await box(rowOf('S2'));
await dragPicked('S2', s2[1], -40);
check('dragging a subtask out to the left: the ones below become its own, as Shift+Tab does', (await s()).order, 'Pa -S1 S2 -S3 Qu');
await googleMatches('drag a subtask out');
let s1 = await box(rowOf('S1'));
await dragPicked('S1', s1[1], 0);
check('dragging a subtask without moving left leaves it where it was', (await s()).order, 'Pa -S1 S2 -S3 Qu');

// ---- Pasting several lines, Cmd/Ctrl+Enter, and refreshing on coming back

await reset([{ id: 'p1', title: 'Alpha', position: '1' }, { id: 'p2', title: 'Bravo', position: '2' }]);
await js(`serverErrors = []; $('#message').hide(); true`);
const paste = text => js(`(function() { var d = new DataTransfer(); d.setData('text/plain', ${JSON.stringify(text)});
  document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true; })()`);
await caretIn('Alpha', -1);
await paste('One\n- Two\n[ ] Three\n');
check('pasting lines makes a task of each, without list marks', [(await s()).order, (await s()).focus], ['AlphaOne Two Three Bravo', 'TEXTAREA:Three']);
await googleMatches('pasted tasks made');
await key('z', ['meta']);
check('Cmd+Z takes the pasted tasks away', (await s()).order, 'Alpha Bravo');
await js(`finishRemovals(); $('#message').hide(); true`);
await caretIn('Bravo', 2);
await paste('X\nY');
check('pasting in the middle splits the task around the lines', (await s()).order, 'Alpha BrX Yavo');
check('...with the caret after the last line', await js(`[document.activeElement.value, document.activeElement.selectionStart]`), ['Yavo', 1]);
await googleMatches('pasted in the middle');

await reset([{ id: 'k1', title: 'Alpha', position: '1' }, { id: 'k2', title: 'Bravo', position: '2' }, { id: 'k3', title: 'Charlie', position: '3' }, { id: 'k4', title: 'Delta', position: '4' }]);
await js(`$('#message').hide(); true`);
const done = () => js(`$('.done-list .todo').map(function() { return this.value; }).get().join(' ')`);
await caretIn('Alpha', -1);
await key('Enter', ['meta']);
await wait(100);
check('Cmd/Ctrl+Enter ticks the task and goes on to the next', [(await s()).order, await done(), (await s()).focus], ['Bravo Charlie Delta', 'Alpha', 'TEXTAREA:Bravo']);
await key('z', ['meta']);
await wait(100);
check('Cmd+Z reopens it', (await s()).order.split(' ').sort().join(' '), 'Alpha Bravo Charlie Delta');
await js(`$('#message').hide(); true`);
await caretIn('Bravo', -1);
await key('ArrowDown', ['shift']); await key('ArrowDown', ['shift']);
await key('Enter', ['meta']);
await wait(100);
check('Cmd/Ctrl+Enter ticks all the picked tasks', [(await s()).order.split(' ').sort().join(' '), await js(`$('#message').text().trim()`)], ['Alpha', '3 tasks completed. Undo']);
await key('z', ['meta']);
await wait(100);
check('...and Cmd+Z reopens them all', (await s()).order.split(' ').sort().join(' '), 'Alpha Bravo Charlie Delta');

// Coming back to the tab after a while shows what changed elsewhere
await js(`$('#message').hide(); undoStack = []; finishRemovals();
  tasksLoaded = true; auth.token = function() { return 'test'; }; $('#cards .list-title').first().val('Test');
  window.answerGet = function(path) {
    if (path.indexOf('users/@me/lists?') === 0) return path.indexOf('pageToken=p2') > 0 ? { items: [{ id: 'L2', title: 'Other' }] } // over 100: the next page
      : { items: [{ id: 'L1', title: 'Test, renamed elsewhere' }], nextPageToken: 'p2' };
    if (path.indexOf('lists/L1/tasks') === 0 && path.indexOf('showCompleted=false') > 0) return { items: [
      { id: 'k1', title: 'Alpha, changed elsewhere', position: '1' }, { id: 'k2', title: 'Bravo', position: '2' }] };
    if (path.indexOf('lists/L2/tasks') === 0) return { items: [] };
  };
  document.activeElement.blur(); window.dispatchEvent(new Event('blur')); true`);
await wait(3300);
await js(`window.dispatchEvent(new Event('focus')); true`);
await wait(800);
check('coming back reloads the lists, every page of them, and their tasks', [await js(`$('#cards .list-title').map(function() { return this.value; }).get()`), (await s()).order],
  [['Test, renamed elsewhere', 'Other'], 'Alpha, changed elsewhere Bravo']);
await js(`window.answerGet = null; true`);

// ---- Help and rating, from the account menu
check('the account menu links to help and to the store reviews', await js(`$('#account .menu a').map(function() { return $(this).text() + ' ' + this.href + ' ' + this.target; }).get()`),
  ['Help and support https://tabandtick.com/support/ _blank', 'Rate Tab & Tick https://chromewebstore.google.com/detail/tab-tick/amidicalcieolbecimlogomhnokopigp/reviews _blank']);

// ---- The keyboard shortcuts
await js(`document.activeElement.blur(); true`);
await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: '?', code: 'Slash', text: '?', modifiers: 8 });
await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: '?', code: 'Slash', modifiers: 8 });
await wait(100);
check('? opens the keyboard shortcuts', await js(`$('#shortcuts').prop('open') && $('#shortcuts kbd').length > 20`), true);
await key('Escape');
check('Escape closes them', await js(`$('#shortcuts').prop('open')`), false);
await caretIn('Alpha, changed elsewhere', -1);
await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: '?', code: 'Slash', text: '?', modifiers: 8 });
await wait(100);
check('...but ? while typing is just a question mark', [await js(`$('#shortcuts').prop('open')`), await js(`document.activeElement.value`)], [false, 'Alpha, changed elsewhere?']);

// ---- Light or dark, from the account menu: as the device is set until one's chosen, and
// kept in this browser (theme.js)
{
  const shows = () => js(`[document.documentElement.classList.contains('dark') ? 'dark' : 'light', getComputedStyle(document.documentElement).getPropertyValue('--page').trim(),
    $('#account [data-theme][aria-checked=true]').text(), $('meta[name=theme-color]').map(function() { return this.content; }).get().join(' ')]`);
  const choose = async which => {
    await click(...(await box(`$('#account-button')[0]`)).slice(0, 2));
    await click(...(await box(`$('#account [data-theme="${which}"]')[0]`)).slice(0, 2));
    await wait(50);
  };
  check('the page is light on a light device', await shows(), ['light', '#f8fafd', 'System default', '#f8fafd #1b1b1b']);
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  for (let i = 0; i < 40 && (await shows())[0] !== 'dark'; i++) await wait(50); // as soon as Chrome tells the page
  check('...and turns dark with it', await shows(), ['dark', '#1b1b1b', 'System default', '#f8fafd #1b1b1b']);
  await choose('light');
  check('Light in the account menu keeps it light on a dark device, the browser’s bar too', [await shows(), await js(`localStorage.getItem('tabandtick-theme')`), await js(`$('#account').hasClass('menu-open')`)],
    [['light', '#f8fafd', 'Light', '#f8fafd #f8fafd'], 'light', false]);
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await choose('dark');
  check('Dark keeps it dark on a light device, with dark date pickers and scroll bars', [await shows(), await js(`getComputedStyle(document.documentElement).colorScheme`)],
    [['dark', '#1b1b1b', 'Dark', '#1b1b1b #1b1b1b'], 'dark']);
  await js(`theme.choose(''); true`); // as the page opens again
  await js(`localStorage.setItem('tabandtick-theme', 'dark'); window.dispatchEvent(new StorageEvent('storage', { key: 'tabandtick-theme' })); true`);
  check('choosing in another tab changes this one too', (await shows())[0], 'dark');
  await choose('');
  check('System default follows the device again, and forgets the choice', [await shows(), await js(`localStorage.getItem('tabandtick-theme')`)],
    [['light', '#f8fafd', 'System default', '#f8fafd #1b1b1b'], null]);
  check('choosing a theme: no page errors', pageErrors, []);
}

// ---- Printing a list, from its menu: a plain copy of it, with its subtasks, dates and
// notes, is all that's printed
{
  await reset([{ id: 'p1', title: 'Milk', position: '1', due: dayIso(1) }, { id: 'p2', title: 'Eggs', parent: 'p1', position: '1', notes: 'Free range\nA dozen' },
    { id: 'p3', title: 'Bread', position: '2' }]);
  await js(`window.realPrint = window.print; window.printed = [];
    window.print = function() {
      window.dispatchEvent(new Event('beforeprint'));
      var p = $('#print');
      printed.push({ lists: p.find('h1').map(function() { return $(this).text(); }).get(),
        tasks: p.find('li').map(function() { return (this.className ? '[' + this.className + '] ' : '') + $(this).children().map(function() { return $(this).text(); }).get().join(' / '); }).get(),
        shown: getComputedStyle(p[0]).display });
      window.dispatchEvent(new Event('afterprint'));
    }; true`);
  const first = await js(`$('#cards .card').first()[0].list`);
  await click(...(await box(`cardFor('${first}').find('.card-head .more')[0]`)).slice(0, 2));
  await click(...(await box(`cardFor('${first}').find('[data-list-do=print]')[0]`)).slice(0, 2));
  const printed = await js(`printed[0]`);
  check('Print in a list’s menu prints just that list: each task, its date, and a subtask’s notes in full', printed && [printed.lists.length, printed.tasks],
    [1, ['Milk / ' + await js(`dayName('${dayIso(1).slice(0, 10)}')`), '[print-sub] Eggs / Free range\nA dozen', 'Bread']]);
  check('...and the copy is emptied afterwards', await js(`$('#print').children().length`), 0);
  await cdp('Emulation.setEmulatedMedia', { media: 'print', features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await js(`fillPrint(); true`);
  check('printing from the browser prints every list shown, and only that', await js(`[$('#print h1').length === $('#cards > .card:visible').length, $('#print').is(':visible'), $('#header').is(':visible'), $('#cards').is(':visible')]`),
    [true, true, false, false]);
  await cdp('Emulation.setEmulatedMedia', { media: '', features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await js(`$('#print').empty(); window.print = realPrint; true`);
  check('printing: no page errors', pageErrors, []);
}

// ---- Putting lists in another order, kept on this device, as Google Tasks keeps none:
// Move left and Move right in a list's menu, or dragging it in the sidebar
{
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await wait(200);
  const sideWas = await js(`window.sideWas = $('#lists').children().detach(); window.getWas = window.answerGet;
    answerGet = function(path) { return /^lists\\/L[23]\\/tasks/.test(path) ? { items: [] } : null; };
    showLists(); window.tasksWere = cardFor('L1').find('.claire li').length; true`);
  const order = () => js(`[$('#cards .card').map(function() { return this.list; }).get().join(' '), $('#lists input').map(function() { return $(this).attr('data-list'); }).get().join(' '),
    $('#list-tabs .tab[data-list]').map(function() { return $(this).attr('data-list'); }).get().join(' ')]`);
  const moves = () => js(`$('#cards .card').map(function() { return $(this).find('[data-list-do=left], [data-list-do=right]').filter(function() { return !this.hidden; }).map(function() { return $(this).text(); }).get().join('+') || '-'; }).get()`);
  check('(two lists, in Google’s order)', await order(), ['L1 L2', 'L1 L2', 'L1 L2']);
  check('the first list can move right, the last left', await moves(), ['Move right', 'Move left']);
  await js(`localStorage.removeItem('tabandtick-tab'); showTabs(); true`); // never chosen: the first
  await click(...(await box(`cardFor('L1').find('.card-head .more')[0]`)).slice(0, 2));
  await click(...(await box(`cardFor('L1').find('[data-list-do=right]')[0]`)).slice(0, 2));
  await wait(150);
  check('Move right puts it after the next: its card, the sidebar and the phone’s tabs, its tasks with it', [await order(), await js(`cardFor('L1').find('.claire li').length === tasksWere`)],
    [['L2 L1', 'L2 L1', 'L2 L1'], true]);
  check('...and on a phone the list that was open still is, though it’s no longer first', await js(`cardFor('L1').hasClass('current')`), true);
  check('...kept on this device, with focus on its menu button, and said', [await js('listOrder()'), await js(`document.activeElement === cardFor('L1').find('.card-head .more')[0]`), await js(`$('#announce').text()`), await moves()],
    [['L2', 'L1'], true, 'Moved right', ['Move right', 'Move left']]);
  await js(`lists = [{ id: 'L1', title: 'Test' }, { id: 'L2', title: 'Other' }, { id: 'L3', title: 'New' }]; showLists(); true`); // as Google gives them again
  await wait(100);
  check('Google’s lists again keep that order, and a list made since goes last', await order(), ['L2 L1 L3', 'L2 L1 L3', 'L2 L1 L3']);
  const drag = (from, to, below) => js(`(function() {
    var items = $('#lists li'), a = items.eq(${from})[0], b = items.eq(${to})[0], dt = new DataTransfer(), r = b.getBoundingClientRect();
    var y = r.top + (${below} ? r.height - 2 : 2);
    a.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    b.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
    var line = [$(a).hasClass('dragged'), b.className];
    b.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
    a.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    return line.concat($('#lists li[class]').length);
  })()`);
  check('dragging a list in the sidebar over the top half of another shows a line above it', await drag(2, 0, false), [true, 'drop-before', 0]);
  check('...and dropping it puts it there', await order(), ['L3 L2 L1', 'L3 L2 L1', 'L3 L2 L1']);
  check('dragging over the bottom half shows a line below, and drops it there', [await drag(0, 1, true), await order()], [[true, 'drop-after', 0], ['L2 L3 L1', 'L2 L3 L1', 'L2 L3 L1']]);

  // By its heading, with a mouse
  const title = l => box(`cardFor('${l}').find('.list-title')[0]`);
  const line = () => js(`(function() { var l = $('#drop-line'), r = l[0].getBoundingClientRect(); return l.is(':visible') ? (r.width < r.height ? 'upright' : 'flat') : 'none'; })()`);
  const slide = async (x, y, x2, y2) => { for (const i of [1, 2, 3, 4]) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + (x2 - x) * i / 4, y: y + (y2 - y) * i / 4, button: 'left', buttons: 1 }); await wait(50); };
  await js(`window.scrollTo(0, 0); true`);
  let [tx, ty] = await title('L2'), over = await box(`cardFor('L3')[0]`);
  await mouse('mousePressed', tx, ty);
  await slide(tx, ty, over[0] + 60, ty + 5);
  const went = await js(`(function() { var r = cardFor('L2').find('.list-title')[0].getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
  check('a list dragged by its heading goes where the pointer does', [Math.abs(went[0] - (over[0] + 60)) <= 2, Math.abs(went[1] - (ty + 5)) <= 2], [true, true]);
  check('dragging a list by its heading shows an upright line beside the one it’s over, and picks no words', [await line(), await js(`cardFor('L2').hasClass('list-dragged')`), await js(`String(getSelection())`), await js(`$(document.activeElement).is('.list-title')`)], ['upright', true, '', false]);
  await mouse('mouseReleased', over[0] + 60, ty + 5);
  await wait(100);
  check('...and dropping it puts it there, kept on this device', [await order(), await js('listOrder()'), await line(), await js(`$('.list-dragged, .dragging-list').length`), await js(`cardFor('L2')[0].style.transform`)], [['L3 L2 L1', 'L3 L2 L1', 'L3 L2 L1'], ['L3', 'L2', 'L1'], 'none', 0, '']);
  [tx, ty] = await title('L2'); over = await box(`cardFor('L3')[0]`);
  await mouse('mousePressed', tx, ty);
  await slide(tx, ty, over[0] - 60, ty);
  await key('Escape');
  await mouse('mouseReleased', over[0] - 60, ty);
  check('Escape while dragging leaves it where it was', [(await order())[0], await line()], ['L3 L2 L1', 'none']);
  await mouse('mousePressed', tx, ty);
  await slide(tx, ty, over[0] + 60, ty);
  const beside = await line();
  await mouse('mouseReleased', over[0] + 60, ty);
  check('...and so does dropping it beside where it is', [beside, (await order())[0]], ['none', 'L3 L2 L1']);
  await click(tx, ty);
  check('a click on the heading still puts the cursor in it, to rename it', await js(`document.activeElement === cardFor('L2').find('.list-title')[0]`), true);
  await mouse('mousePressed', tx, ty);
  await slide(tx, ty, over[0], ty);
  await mouse('mouseReleased', over[0], ty);
  check('...and while it’s being renamed, the mouse picks words and moves nothing', [(await order())[0], await js(`$('.list-dragged').length`)], ['L3 L2 L1', 0]);
  await js(`document.activeElement.blur(); true`);
  // One above another in a narrower window
  await cdp('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 1, mobile: false });
  await wait(200);
  [tx, ty] = await title('L2'); over = await box(`cardFor('L3')[0]`);
  await mouse('mousePressed', tx, ty);
  await slide(tx, ty, tx, over[2] + 5);
  const flat = await line();
  await mouse('mouseReleased', tx, over[2] + 5);
  await wait(100);
  check('with lists one above another, the line is above or below, and it goes there', [flat, (await order())[0]], ['flat', 'L2 L3 L1']);

  // On a phone, by holding its tab
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await js(`chooseTab('L3'); window.scrollTo(0, 0); true`);
  await wait(300);
  const finger = async (type, x, y) => { await cdp('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] }); await wait(30); };
  const tab = l => box(`$('#list-tabs .tab[data-list=${l}]')[0]`);
  const on = () => js(`$('#list-tabs .tab.on').attr('data-list')`);
  let [fx, fy] = await tab('L2'), far = (await tab('L1'))[0];
  await finger('touchStart', fx, fy);
  await wait(550);
  check('holding a list’s tab lifts it', await js(`$('#list-tabs .list-held').attr('data-list')`), 'L2');
  for (const x of [fx + 15, (fx + far) / 2, far + 10]) await finger('touchMove', x, fy);
  const tabWent = await js(`(function() { var r = $('#list-tabs .list-dragged')[0].getBoundingClientRect(); return Math.round(r.left + r.width / 2); })()`);
  check('...and its tab goes along the row with the finger', Math.abs(tabWent - (far + 10)) <= 3, true);
  await js(`showLists(); true`); // as when Google's answer comes meanwhile
  check('...and moving then shows where it’ll go, though the lists are shown again meanwhile', [await line(), await js(`$('#list-tabs .list-dragged').attr('data-list')`)], ['upright', 'L2']);
  await finger('touchEnd');
  await wait(500);
  check('...and lifting the finger puts it there, with the same list still open', [await order(), await on(), await line()], [['L3 L1 L2', 'L3 L1 L2', 'L3 L1 L2'], 'L3', 'none']);
  [fx, fy] = await tab('L1');
  await finger('touchStart', fx, fy);
  await wait(550);
  await finger('touchEnd');
  await wait(500);
  check('holding a tab without moving just opens its list', [await on(), (await order())[0], await js(`$('.list-held').length`)], ['L1', 'L3 L1 L2', 0]);
  [fx, fy] = await tab('L3');
  await finger('touchStart', fx, fy); await finger('touchEnd'); await wait(150);
  check('a tap still does', await on(), 'L3');
  far = (await tab('L2'))[0];
  await finger('touchStart', fx, fy);
  for (const x of [fx + 20, far]) await finger('touchMove', x, fy);
  await wait(550);
  await finger('touchEnd'); await wait(100);
  check('a quick swipe along the tabs moves none', [(await order())[0], await line()], ['L3 L1 L2', 'none']);
  await js(`window.listsWere = lists; lists = lists.concat($.map([4, 5, 6, 7, 8], function(n) { return { id: 'L' + n, title: 'Another list ' + n }; })); answerGet = function(path) { return /^lists\\/L\\d\\/tasks/.test(path) ? { items: [] } : null; }; showLists(); $('#list-tabs')[0].scrollLeft = 0; true`);
  await wait(200);
  [fx, fy] = await tab('L3');
  const most = await js(`$('#list-tabs')[0].scrollWidth - $('#list-tabs')[0].clientWidth`);
  await finger('touchStart', fx, fy);
  await wait(550);
  for (const x of [fx + 20, 200, 380]) await finger('touchMove', x, fy);
  await wait(1500);
  const along = await js(`$('#list-tabs')[0].scrollLeft > 100`);
  await wait(2500); // long enough to go well past the last, if it could
  const past = await js(`$('#list-tabs')[0].scrollLeft > ${most} + 1`);
  await finger('touchEnd'); await wait(200);
  check('held at the edge, the other tabs come into view, as far as the last and no further', [along, past, (await order())[2]], [true, false, 'L1 L2 L4 L5 L6 L7 L8 L3']);
  await js(`lists = listsWere; listOrder(['L2', 'L3', 'L1']); showLists(); true`);
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await wait(200);
  check('(back in the order before)', await order(), ['L2 L3 L1', 'L2 L3 L1', 'L2 L3 L1']);
  await js(`hiddenLists(['L3']); showLists(); true`);
  await click(...(await box(`cardFor('L2').find('.card-head .more')[0]`)).slice(0, 2));
  await click(...(await box(`cardFor('L2').find('[data-list-do=right]')[0]`)).slice(0, 2));
  await wait(150);
  check('Move right goes past a hidden list, to after the next one shown', await order(), ['L1 L2', 'L3 L1 L2', 'L1 L2']);
  // The order is kept on the server too, where the account has a session there, so it's the same on your other devices
  await js(`closeMenu(); window.orderThere = null; window.ordersSent = []; window.realIn = shared.inCloud; window.realGet = shared.listOrder; window.realSet = shared.setListOrder;
    shared.inCloud = function() { return true; };
    shared.listOrder = function(done) { setTimeout(function() { done(orderThere && { ids: orderThere.ids.slice(), at: orderThere.at }); }, 0); };
    shared.setListOrder = function(ids, done) { ordersSent.push(ids.join(' ')); orderThere = { ids: ids.slice(), at: 'T' + ordersSent.length }; setTimeout(function() { done(orderThere.at); }, 0); };
    orderKept({}); hiddenLists([]); showLists(); syncListOrder(); true`);
  await wait(100);
  check('the first device with an order gives it to the server', [await js('ordersSent'), await js('orderKept()')], [['L3 L1 L2'], { at: 'T1' }]);
  await js(`moveList('L2', 'L3'); true`);
  await wait(100);
  check('moving a list sends the new order', [await js('ordersSent'), await js('orderKept()'), (await order())[0]], [['L3 L1 L2', 'L2 L3 L1'], { at: 'T2' }, 'L2 L3 L1']);
  await js(`orderThere = { ids: ['L1', 'L3', 'L2'], at: 'T9' }; syncListOrder(); true`);
  await wait(100);
  check('an order changed on another device is taken here, and not sent back', [await order(), await js('ordersSent.length'), await js('orderKept()')], [['L1 L3 L2', 'L1 L3 L2', 'L1 L3 L2'], 2, { at: 'T9' }]);
  await js(`window.fakeSet = shared.setListOrder; shared.setListOrder = function(ids, done, failed) { setTimeout(failed, 0); }; moveList('L2', 'L1'); true`);
  await wait(100);
  check('without a connection, a change here waits', [(await order())[0], await js('orderKept()'), await js('ordersSent.length')], ['L2 L1 L3', { at: 'T9', waiting: true }, 2]);
  await js(`orderThere = { ids: ['L3', 'L2', 'L1'], at: 'T10' }; shared.setListOrder = fakeSet; syncListOrder(); true`);
  await wait(100);
  check('...and is sent once there is one, rather than lost to the server’s', [(await order())[0], await js('ordersSent[2]'), await js('orderKept()')], ['L2 L1 L3', 'L2 L1 L3', { at: 'T3' }]);
  await js(`shared.inCloud = realIn; shared.listOrder = realGet; shared.setListOrder = realSet; orderKept({}); true`);
  await js(`hiddenLists([]); listOrder([]); closeMenu(); lists = [{ id: 'L1', title: 'Test' }, { id: 'L2', title: 'Other' }];
    cardFor('L2').remove(); cardFor('L3').remove(); $('#cards').prepend(cardFor('L1')); $('#lists').empty().append(sideWas); showTabs();
    answerGet = getWas; true`);
  await cdp('Emulation.clearDeviceMetricsOverride');
  await wait(200);
  check('putting lists in order: no page errors', pageErrors, []);
}

// ---- Many lists on a computer, side by side: each at least 372px wide, as in Google Tasks,
// and those that don't fit scroll sideways in the lists' own area, not the whole page
{
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await wait(200);
  const showOnly = n => js(`lists = $.grep(listsWere, function(l) { return l.id === 'L1'; }).concat($.map([1, 2, 3, 4].slice(0, ${n} - 1), function(n) { return { id: 'W' + n, title: 'Wide list ' + n }; }));
    showLists(); window.scrollTo(0, 0); $('#cards')[0].scrollLeft = 0; true`).then(() => wait(300));
  await js(`window.sideWas = $('#lists').children().detach(); window.getWas = window.answerGet; window.listsWere = lists;
    answerGet = function(path) { return /^lists\\/W\\d\\/tasks/.test(path) ? { items: [] } : null; }; true`);
  const layout = () => js(`(function() {
    var cards = $('#cards')[0], page = document.documentElement, was = cards.scrollLeft;
    cards.scrollLeft = was + 10; // only where it scrolls
    var scrolls = cards.scrollLeft !== was;
    cards.scrollLeft = was;
    return [$('#cards > .card:visible').map(function() { return Math.round(this.getBoundingClientRect().width); }).get(), scrolls, page.scrollWidth <= page.clientWidth];
  })()`);
  await showOnly(5);
  let [widths, scrolls, pageFits] = await layout();
  check('five lists in a 1280px window: each at least 372px wide', [widths.length, widths.every(w => w >= 372)], [5, true]);
  check('...those that don’t fit scroll sideways in the lists’ area, and the page doesn’t', [scrolls, pageFits], [true, true]);
  check('...scrolled to the end, the last list’s menu button is in the window, and the bar at the top and the lists down the side stay put', await js(`(function() {
    var cards = $('#cards')[0]; cards.scrollLeft = cards.scrollWidth;
    var more = $('#cards > .card').last().find('.card-head .more')[0].getBoundingClientRect();
    return [cards.scrollLeft > 0, more.right <= document.documentElement.clientWidth, $('#header')[0].getBoundingClientRect().left, $('#side')[0].getBoundingClientRect().left, window.scrollX];
  })()`), [true, true, 0, 0, 0]);
  // Dragging a list by its heading to the window's edge brings more into view: the lists, not the page
  await js(`$('#cards')[0].scrollLeft = 0; true`);
  const edge = await js(`document.documentElement.clientWidth`) - 20;
  const [hx, hy] = await box(`cardFor('L1').find('.list-title')[0]`);
  await mouse('mousePressed', hx, hy);
  for (const x of [hx + 20, hx + 200, edge]) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: hy, button: 'left', buttons: 1 });
  await wait(400);
  const along = await js(`[$('#cards')[0].scrollLeft > 50, window.scrollX]`);
  await key('Escape');
  await mouse('mouseReleased', edge, hy);
  check('a list dragged by its heading to the edge of the window scrolls the lists along, not the page, and Escape leaves it', [along, await js(`$('#cards .card').map(function() { return this.list; }).get().join(' ')`)],
    [[true, 0], 'L1 W1 W2 W3 W4']);
  // With short lists, what scrolls still reaches the foot of the window, so a list's menu isn't cut off there, and the page is no taller
  await js(`$('#cards')[0].scrollLeft = 0; cardFor('L1').hide(); true`);
  await click(...(await box(`cardFor('W1').find('.card-head .more')[0]`)).slice(0, 2));
  check('with short lists, the lists’ area reaches the foot of the window, so a list’s menu isn’t cut off, and the page doesn’t scroll up and down', await js(`(function() {
    var b = cardFor('W1').find('.card-head .menu button:visible').last()[0], r = b.getBoundingClientRect(), page = document.documentElement;
    var at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return [Math.round($('#cards')[0].getBoundingClientRect().bottom) >= innerHeight, at === b || $.contains(b, at), page.scrollHeight <= page.clientHeight];
  })()`), [true, true, true]);
  await js(`closeMenu(); cardFor('L1').show(); true`);
  // Three lists on a wider screen share it, as they did, with nothing to scroll
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await showOnly(3);
  [widths, scrolls, pageFits] = await layout();
  check('three lists in a 1440px window share its width, at 372–380px each, with nothing to scroll', [widths.length, widths.every(w => w >= 372 && w <= 380), new Set(widths).size, scrolls, pageFits], [3, true, 1, false, true]);
  // Narrower windows and phones are as they were: one list above another, or one at a time
  for (const [width, mobile] of [[800, false], [390, true]]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile });
    await wait(200);
    check(`...and ${width}px wide, the lists don’t scroll sideways in an area of their own`, await js(`getComputedStyle($('#cards')[0]).overflowX`), 'visible');
  }
  await js(`lists = listsWere; $('#cards > .card').filter(function() { return /^W/.test(this.list); }).remove(); $('#lists').empty().append(sideWas); showTabs();
    answerGet = getWas; true`);
  await cdp('Emulation.clearDeviceMetricsOverride');
  await wait(200);
  check('many lists side by side: no page errors', pageErrors, []);
}

// ---- A list you can only view keeps a fair share of its heading for its name: when the
// card is narrow, View only shows just its eye (still read out, and said on hover), with
// fewer faces, then Share shows just its icon (still read out). Only then is the name cut short, with "…"
{
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await wait(200);
  await js(`window.sideWas = $('#lists').children().detach(); window.getWas = window.answerGet; window.listsWere = lists;
    window.sharedWas = { people: shared.people, me: shared.me, viewOnly: shared.viewOnly, can: $('body').hasClass('can-share') };
    $('body').addClass('can-share'); // as when logged in where lists can be shared
    window.FAMILY = [{ user: 'me', name: 'Alex Morgan', email: 'alex@example.com', type: 'user' }, { user: 'v2', name: 'Sam Lee', email: 'sam@example.com', type: 'user' },
      { user: 'v3', name: 'Jo Lee', email: 'jo@example.com', type: 'user' }, { user: 'v4', name: 'Pat Lee', email: 'pat@example.com', type: 'user' }];
    shared.people = function(l, done) { setTimeout(function() { done(FAMILY); }, 0); };
    shared.me = function() { return 'me'; };
    shared.viewOnly = function(l) { return l === 'V1' || sharedWas.viewOnly(l); };
    answerGet = function(path) { return /^lists\\/[VW]1\\/tasks/.test(path) ? { items: [] } : null; };
    lists = $.grep(listsWere, function(l) { return l.id === 'L1'; }).concat([{ id: 'W1', title: 'Wide list 1' }, { id: 'V1', title: 'Family calendar', shared: true, viewOnly: true }]);
    showLists(); window.scrollTo(0, 0); true`);
  await wait(300);
  const head = () => js(`(function() {
    var card = cardFor('V1'), label = card.find('.view-label')[0], title = card.find('.list-title')[0], words = card.find('.view-words')[0];
    return { label: Math.round(label.getBoundingClientRect().width), words: !!words && getComputedStyle(words).position === 'static',
      faces: card.find('.sharers').children(':visible').map(function() { return $(this).text(); }).get(), share: card.find('.card-head .share').is(':visible'),
      shareWidth: Math.round(card.find('.card-head .share')[0].getBoundingClientRect().width),
      title: Math.round(title.getBoundingClientRect().width), fits: title.scrollWidth <= title.clientWidth };
  })()`);
  let h = await head();
  check('a list you can only view, among three in a 1440px window: View only shows just its eye, still said on hover and read out', [h.label <= 32, await js(`cardFor('V1').find('.view-label').attr('title')`), await js(`cardFor('V1').find('.view-label').text()`)],
    [true, 'You can see this list, but not change it', 'View only']);
  check('...with the first face and how many more, and Share as just its icon, still named Share', [h.faces, h.share, h.shareWidth <= 32, await js(`cardFor('V1').find('.card-head .share').attr('aria-label')`)],
    [['S', '+2'], true, true, 'Share']);
  check('...so its name has room, and is all there', h.fits, true);
  await js(`cardFor('V1').find('.list-title').val('Family calendar, with everyone’s birthdays and the school holidays'); true`);
  h = await head();
  check('...and a name too long for it is cut short with “…”', [h.fits, await js(`getComputedStyle(cardFor('V1').find('.list-title')[0]).textOverflow`)], [false, 'ellipsis']);
  await js(`cardFor('V1').find('.list-title').val('Family calendar').end().css('min-width', '460px'); true`);
  h = await head();
  check('a little wider, Share is in words again, with View only still just its eye and fewer faces', [h.label <= 32, h.faces, h.share, h.shareWidth > 40], [true, ['S', '+2'], true, true]);
  await js(`cardFor('V1').css('min-width', '700px'); true`);
  h = await head();
  check('wider still, all of it: View only in words, the three faces, and Share', [h.label > 60, h.words, h.faces, h.share, h.fits], [true, true, ['S', 'J', 'P'], true, true]);
  await js(`cardFor('V1').css('min-width', ''); lists = listsWere; shared.people = sharedWas.people; shared.me = sharedWas.me; shared.viewOnly = sharedWas.viewOnly;
    $('body').toggleClass('can-share', sharedWas.can); cardFor('V1').remove(); cardFor('W1').remove(); $('#lists').empty().append(sideWas); showTabs(); answerGet = getWas; true`);
  await cdp('Emulation.clearDeviceMetricsOverride');
  await wait(200);
  check('a list you can only view, narrow: no page errors', pageErrors, []);
}

// ---- Make owner, chosen from someone's menu in the share dialog, asks first. Cancel gives
// the focus back to that menu, for the keyboard, but not on a phone: there a menu given the
// focus by the tap on Cancel opens again, as Jo's did on an iPhone (tests/iphone)
{
  await js(`window.listsWere = lists; window.getWas = window.answerGet;
    window.sharedWas = { people: shared.people, me: shared.me, makeOwner: shared.makeOwner, can: $('body').hasClass('can-share') };
    $('body').addClass('can-share');
    window.madeOwner = [];
    shared.people = function(l, done) { setTimeout(function() { done([{ id: 'p1', user: 'me', name: 'Alex Morgan', email: 'alex@example.com', type: 'user', role: 'owner' },
      { id: 'p2', user: 'o2', name: 'Jo Lee', email: 'jo@example.com', type: 'user', role: 'writer' }]); }, 0); };
    shared.me = function() { return 'me'; };
    shared.makeOwner = function(l, email, done) { madeOwner.push(l + ' ' + email); setTimeout(done, 0); };
    answerGet = function(path) { return /^lists\\/O1\\/tasks/.test(path) ? { items: [] } : null; };
    lists = listsWere.concat([{ id: 'O1', title: 'Shopping', shared: true, owned: true, canShare: true }]);
    showLists(); shareList('O1', true); true`);
  await wait(300);
  const jo = `$('#share .people li').filter(function() { return $(this).find('.name').text() === 'Jo Lee'; }).find('.role-pick')`;
  const until = async expr => { for (let i = 0; i < 40; i++) { if (await js(`!!(${expr})`)) return true; await wait(50); } return false; };
  const makeOwner = async () => { // chosen from Jo's menu, which has the focus, as when picked from it
    await js(`(function() { var pick = ${jo}; pick[0].focus(); pick.val('owner')[0].dispatchEvent(new Event('change', { bubbles: true }));
      window.menuFocused = 0; pick[0].addEventListener('focus', function() { menuFocused++; }); return true; })()`);
    await wait(100);
    return js(`$('#dialog').prop('open') ? [$('#dialog h2').text(), $('#dialog .ok').text(), document.activeElement === $('#dialog .cancel')[0]] : 'not asked'`);
  };
  const after = async () => {
    await until(`!$('#dialog').prop('open')`);
    await wait(100); // for the dialog's close event
    return js(`(function() { var pick = ${jo}; return { focused: document.activeElement === pick[0], focusedAgain: menuFocused, role: pick.val(), made: madeOwner, share: $('#share').prop('open') }; })()`);
  };
  check('Make owner, chosen from someone’s menu in the share dialog, asks first, with Cancel focused', await makeOwner(), ['Make Jo Lee the owner?', 'Make owner', true]);
  await click(...(await box(`$('#dialog .cancel')[0]`)).slice(0, 2));
  check('...and Cancel changes nothing, and gives the focus back to the menu, for the keyboard', await after(),
    { focused: true, focusedAgain: 1, role: 'editor', made: [], share: true });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await wait(200);
  check('on a phone, it asks first too', await makeOwner(), ['Make Jo Lee the owner?', 'Make owner', true]);
  const [cx, cy] = await box(`$('#dialog .cancel')[0]`);
  await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: cy }] }); await wait(30);
  await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  check('...and a tap on Cancel changes nothing, and leaves the menu without the focus, so it doesn’t open again', await after(),
    { focused: false, focusedAgain: 0, role: 'editor', made: [], share: true });
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cdp('Emulation.clearDeviceMetricsOverride');
  await js(`$('#share')[0].close(); lists = listsWere; shared.people = sharedWas.people; shared.me = sharedWas.me; shared.makeOwner = sharedWas.makeOwner;
    $('body').toggleClass('can-share', sharedWas.can); cardFor('O1').remove(); answerGet = getWas; showLists(); true`);
  await wait(200);
  check('Make owner and Cancel: no page errors', pageErrors, []);
}

// ---- Reminders, on the day a task is due, at 9:00 to start: the server sends them to each
// phone and browser that's said it takes them (reminders.js); the extension reminds by
// itself (background.js), and sw.js shows them in a browser
{
  const ME = 'rem@example.com';
  await js(`window.accountsWere = localStorage.getItem('tabandtick-accounts'); window.accountWas = localStorage.getItem('tabandtick-account');
    accounts([{ email: '${ME}', name: 'Rem' }]); currentAccount('${ME}');
    window.told = []; window.serverSays = { on: true, at: 540, allowed: true };
    window.cloudRemindersWas = cloud.reminders;
    cloud.reminders = function(email, body, done) { told.push([email, JSON.parse(JSON.stringify(body))]); setTimeout(function() { done($.extend({}, serverSays)); }, 5); };
    window.permission = 'default'; window.permissionNext = 'granted'; window.subscribed = [];
    Object.defineProperty(Notification, 'permission', { get: function() { return permission; }, configurable: true });
    window.requestWas = Notification.requestPermission;
    Notification.requestPermission = function() { permission = permissionNext; return Promise.resolve(permission); };
    window.swWas = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager: {
      getSubscription: function() { return Promise.resolve(null); },
      subscribe: function(o) { subscribed.push(o.applicationServerKey.length + ' ' + o.userVisibleOnly);
        return Promise.resolve({ toJSON: function() { return { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'pkey', auth: 'akey' } }; } }); } } }) } });
    localStorage.removeItem('tabandtick-reminders-asked'); hideMessage();
    reminders.start(); true`);
  await wait(100);
  const zone = await js(`Intl.DateTimeFormat().resolvedOptions().timeZone`);
  check('once lists show, the server’s asked for the account’s choice; the menu says when', [await js('told'), await js(`$('#reminders-button').text()`)],
    [[[ME, {}]], 'Reminders 09:00']);
  check('...and a browser that’s never been asked is asked once, as it can only ask on a click', await js(`[$('#message span').text(), $('#message button').text(), $('#message').is(':visible')]`),
    ['Get a reminder on the day a task is due?', 'Turn on', true]);
  await js(`hideMessage(); told = []; reminders.start(); true`);
  await wait(50);
  check('...only once', await js(`$('#message').is(':visible')`), false);
  await js(`localStorage.removeItem('tabandtick-reminders-asked'); told = []; reminders.start(); true`);
  await wait(50);
  await click(...(await box(`$('#message button')[0]`)).slice(0, 2));
  await wait(100);
  check('Turn on: the browser’s permission, then its push address, for the server’s key, said to the server with its time zone', [await js('subscribed'), (await js('told')).slice(-1)],
    [['65 true'], [[ME, { device: { kind: 'web', address: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'pkey', auth: 'akey' }, zone } }]]]);
  await js(`told = []; reminders.start(); true`);
  await wait(50);
  check('...and each time the page opens again, so the server knows it’s still there', (await js('told')).map(t => Object.keys(t[1])), [['device']]);

  // The dialog, from the account menu
  await click(...(await box(`$('#account-button')[0]`)).slice(0, 2));
  await click(...(await box(`$('#reminders-button')[0]`)).slice(0, 2));
  await wait(50);
  const dialogNow = () => js(`[$('#reminders').is('[open]'), $('#reminders .reminders-on').prop('checked'), $('#reminders .reminders-at').val(), $('#reminders .reminders-at').prop('disabled'), $('#reminders .reminders-here span').text()]`);
  check('Reminders in the account menu: on, at 9:00, and this browser gets them', await dialogNow(), [true, true, '09:00', false, 'This browser gets them too.']);
  await js(`told = []; serverSays = { on: false, at: 540, allowed: true }; true`);
  await click(...(await box(`$('#reminders .reminders-on')[0]`)).slice(0, 2));
  await wait(50);
  check('turned off, for the account, on every device', [await js('told'), (await dialogNow())[3], await js(`$('#reminders-button .reminders-when').text()`)], [[[ME, { on: false, at: 540 }]], true, 'Off']);
  await js(`told = []; serverSays = { on: true, at: 450, allowed: true }; $('#reminders .reminders-on').prop('checked', true).trigger('change'); $('#reminders .reminders-at').val('07:30').trigger('change'); true`);
  await wait(50);
  check('...on again, and at another time', [await js('told'), (await dialogNow()).slice(1, 3), await js(`$('#reminders-button .reminders-when').text()`)],
    [[[ME, { on: true, at: 540 }], [ME, { on: true, at: 450 }]], [true, '07:30'], '07:30']);

  // Being told when someone assigns you a task: a switch of its own, for the account, shown
  // once the server has one (…_assign_notices_switch.sql) and while you're in a shared list
  const toldNow = () => js(`[$('#reminders .reminders-told').is(':visible'), $('#reminders .reminders-assigned').prop('checked')]`);
  const reopen = (more = '') => js(`${more}; $('#reminders')[0].close(); reminders.show(); true`).then(() => wait(50));
  await reopen(`window.anySharedWas = anyShared; anyShared = function() { return true; }`);
  check('in a shared list, with a server from before that switch: none shown', (await toldNow())[0], false);
  await reopen(`serverSays = { on: true, at: 450, assigned: true, allowed: true }`);
  check('...with one: being told when someone assigns you a task, on to start', await toldNow(), [true, true]);
  check('...with its own label', await js(`$('#reminders .reminders-assigned').closest('label').text().trim()`), 'Tell me when someone assigns me a task');
  await reopen(`anyShared = anySharedWas`);
  check('...not shown out of shared lists', (await toldNow())[0], false);
  await reopen(`anyShared = function() { return true; }`);
  await js(`told = []; serverSays = { on: true, at: 450, assigned: false, allowed: true }; true`);
  await click(...(await box(`$('#reminders .reminders-assigned')[0]`)).slice(0, 2));
  await wait(50);
  check('turned off, for the account, and reminders stay as they were',
    [await js('told'), await toldNow(), (await dialogNow()).slice(1, 4), await js(`$('#reminders-button .reminders-when').text()`)],
    [[[ME, { assigned: false }]], [true, false], [true, '07:30', false], '07:30']);
  await js(`told = []; serverSays = { on: false, at: 450, assigned: false, allowed: true }; true`);
  await click(...(await box(`$('#reminders .reminders-on')[0]`)).slice(0, 2));
  await wait(50);
  check('...and reminders turned off leave it as it is', [await js('told'), await toldNow(), await js(`$('#reminders-button .reminders-when').text()`)],
    [[[ME, { on: false, at: 450 }]], [true, false], 'Off']);
  await js(`told = []; serverSays = { on: false, at: 450, assigned: true, allowed: true }; $('#reminders .reminders-assigned').prop('checked', true).trigger('change'); true`);
  await wait(50);
  check('being told turned on, with reminders off', [await js('told'), await toldNow(), (await dialogNow())[1]], [[[ME, { assigned: true }]], [true, true], false]);
  // A browser that's never been asked, with only being told on: asked about that, and
  // Turn on gives the server its address without turning reminders on
  await js(`$('#reminders')[0].close(); permission = 'default'; subscribed = []; localStorage.removeItem('tabandtick-reminders-asked'); hideMessage(); told = []; reminders.start(); true`);
  await wait(100);
  check('...a browser never asked is asked about being told', await js(`[$('#message span').text(), $('#message button').text()]`),
    ['Get a notification when someone assigns you a task?', 'Turn on']);
  await click(...(await box(`$('#message button')[0]`)).slice(0, 2));
  await wait(100);
  check('...and Turn on says this browser takes them, with reminders left off',
    [await js('subscribed'), (await js('told')).map(t => Object.keys(t[1]).join()), (await js('reminders.choice()')).on],
    [['65 true'], ['', 'device'], false]);
  // Out of shared lists, where that switch doesn't show, only reminders count: Turn on in the
  // dialog turns them on, as before. And with them off, the server's permission to read the
  // tasks, which only reminders need, isn't asked for in place of this browser's.
  await reopen(`hideMessage(); anyShared = anySharedWas; serverSays = { on: false, at: 450, assigned: true, allowed: false }`);
  check('with reminders off, the server without permission to read tasks isn’t asked for it', (await dialogNow())[4], 'This browser gets them too.');
  await reopen(`permission = 'default'; serverSays = { on: false, at: 450, assigned: true, allowed: true }`);
  check('...and out of shared lists, a browser not yet allowed can get them', [(await dialogNow())[4], (await toldNow())[0]], ['This browser can get them too.', false]);
  await js(`told = []; subscribed = []; serverSays = { on: true, at: 450, assigned: true, allowed: true }; true`);
  await click(...(await box(`$('#reminders .reminders-here button')[0]`)).slice(0, 2));
  await wait(100);
  check('...where Turn on turns reminders on, as being told isn’t shown', [(await js('told')).map(t => Object.keys(t[1]).join()), await js('subscribed'), (await dialogNow())[1]],
    [['on,at', 'device'], ['65 true'], true]);

  // Being told when someone shares a list with you (…_share_notices.sql): a switch of its own
  // too, shown once the server has one, in shared lists or not
  const sharesNow = () => js(`[$('#reminders .reminders-shares').is(':visible'), $('#reminders .reminders-shared').prop('checked')]`);
  await reopen();
  check('with a server from before that switch, none shown for lists shared with you', (await sharesNow())[0], false);
  await reopen(`serverSays = { on: true, at: 450, assigned: true, shared: true, allowed: true }`);
  check('...with one: being told when someone shares a list with you, on to start, out of shared lists too', await sharesNow(), [true, true]);
  check('...with its own label, which says it’s for being made a list’s owner too', await js(`$('#reminders .reminders-shared').closest('label').text().trim()`), 'Tell me when someone shares a list with me or makes me its owner');
  check('...and where its words take two lines, as on a phone, its box stays full size, by the first line', await js(`(function() {
    var d = $('#reminders').css('width', '300px'), box = d.find('.reminders-shared')[0].getBoundingClientRect(), words = d.find('.reminders-shared').closest('label')[0].getBoundingClientRect();
    var r = [Math.round(box.width), Math.round(box.height), words.height > 30, box.top - words.top < 6]; d.css('width', ''); return r; })()`), [18, 18, true, true]);
  await js(`told = []; serverSays = { on: true, at: 450, assigned: true, shared: false, allowed: true }; true`);
  await click(...(await box(`$('#reminders .reminders-shared')[0]`)).slice(0, 2));
  await wait(50);
  check('turned off, for the account, and reminders stay as they were', [await js('told'), await sharesNow(), (await dialogNow()).slice(1, 3)],
    [[[ME, { shared: false }]], [true, false], [true, '07:30']]);
  await js(`told = []; serverSays = { on: false, at: 450, assigned: true, shared: true, allowed: true }; $('#reminders .reminders-shared').prop('checked', true).trigger('change'); true`);
  await wait(50);
  check('...on again (with reminders turned off elsewhere)', [await js('told'), await sharesNow(), (await dialogNow())[1]], [[[ME, { shared: true }]], [true, true], false]);
  await js(`$('#reminders')[0].close(); permission = 'default'; subscribed = []; localStorage.removeItem('tabandtick-reminders-asked'); hideMessage(); told = []; reminders.start(); true`);
  await wait(100);
  check('...a browser never asked, out of shared lists, with only that on, is asked about it', await js(`[$('#message span').text(), $('#message button').text()]`),
    ['Get a notification when someone shares a list with you?', 'Turn on']);
  await js(`anyShared = anySharedWas; hideMessage(); serverSays = { on: true, at: 450, allowed: true }; true`);

  await js(`permission = 'denied'; $('#reminders')[0].close(); reminders.show(); true`);
  await wait(50);
  check('a browser whose notifications are blocked says where to allow them', (await dialogNow())[4], 'This browser’s notifications are blocked for Tab & Tick. Allow them in its settings for this site.');
  await js(`$('#reminders')[0].close(); permission = 'granted'; serverSays = { on: true, at: 540, allowed: false }; hideMessage(); reminders.start(); true`);
  await wait(100);
  check('the server without permission to read the tasks: asked for it, once', await js(`[$('#message span').text(), $('#message button').text()]`),
    ['For reminders, Tab & Tick needs your permission to see which tasks are due.', 'Allow']);
  await js(`hideMessage(); serverSays = { on: true, at: 540, assigned: false, allowed: true }; true`); // (being told off: see the extension's below)

  // The phone app gives its own address, from Apple or Google
  await js(`told = []; reminders.fromApp({ kind: 'ios', token: '${'ab'.repeat(32)}' }); true`);
  await wait(50);
  check('the phone app’s address is said to the server', await js('told'), [[ME, { device: { kind: 'ios', address: 'ab'.repeat(32), zone } }]]);
  check('logging out: the server’s told this device takes no more for that account', await js(`reminders.here()`), { kind: 'ios', address: 'ab'.repeat(32) });

  // A reminder tapped or clicked: its task
  await reset([{ id: 'r1', title: 'Milk', position: '1' }, { id: 'r2', title: 'Dentist', position: '2' }]);
  await js(`document.activeElement.blur(); openFromWidget({ list: 'L1', task: 'r2' }); true`);
  await wait(50);
  check('a reminder opens its task', await js(`document.activeElement.id`), 'r2');
  await js(`document.activeElement.blur(); history.replaceState(null, '', location.pathname + '?list=L1&task=r1'); openFromAddress(); true`);
  await wait(50);
  check('...in a browser too, from its address, which is then tidied', [await js(`document.activeElement.id`), await js('location.search')], ['r1', '']);

  // In the extension: what's due soon is saved for background.js
  const saved = await js(`(function() {
    var sets = [];
    var chromeWas = window.chrome;
    window.chrome = { identity: { getAuthToken: function() {} }, storage: { local: {
      get: function(k, done) { done({ reminderTasks: { 'other@example.com': [{ title: 'Theirs' }] } }); },
      set: function(v) { sets.push(JSON.parse(JSON.stringify(v))); } } } };
    var r = new Function(${JSON.stringify(readFileSync(join(app, 'reminders.js'), 'utf8'))} + '; return reminders;')();
    var day = function(n) { return new Date(Date.now() + n * 86400000).toISOString().slice(0, 10); };
    r.saw({ email: '${ME}', lists: [{ id: 'L1', title: 'Test' }], tasks: { L1: [
      { id: 'a', title: 'Dentist', due: day(0) + 'T00:00:00.000Z' }, { id: 'b', title: 'Far off', due: day(60) + 'T00:00:00.000Z' }, { id: 'c', title: 'No date' }] } });
    window.chrome = chromeWas;
    return [sets, day(0)];
  })()`);
  check('in the extension, the open tasks due in the next few weeks are saved for it to remind from, each account’s, with the reminders switch alone', saved[0],
    [{ reminderTasks: { 'other@example.com': [{ title: 'Theirs' }], [ME]: [{ list: 'L1', listTitle: 'Test', task: 'a', title: 'Dentist', day: saved[1] }] }, reminderChoice: { on: true, at: 540 } }]);

  await js(`cloud.reminders = cloudRemindersWas; Notification.requestPermission = requestWas; delete Notification.permission;
    if (swWas) Object.defineProperty(navigator, 'serviceWorker', swWas); else delete navigator.serviceWorker;
    localStorage.removeItem('tabandtick-reminders:${ME}');
    if (accountsWere === null) localStorage.removeItem('tabandtick-accounts'); else localStorage.setItem('tabandtick-accounts', accountsWere);
    if (accountWas === null) localStorage.removeItem('tabandtick-account'); else localStorage.setItem('tabandtick-account', accountWas);
    accountHere = undefined; hideMessage(); closeMenu(); true`);
  check('reminders: no page errors', pageErrors, []);
}

// sw.js: a reminder pushed to a browser is shown, and clicked, opens its task
{
  const vm = await import('node:vm');
  const shown = [], opened = [], posted = [];
  let clients = [];
  const handlers = {};
  const self = {
    addEventListener: (type, f) => { handlers[type] = f; },
    registration: { scope: 'https://tabandtick.com/', showNotification: (title, o) => { shown.push([title, o]); return Promise.resolve(); } },
    clients: { matchAll: () => Promise.resolve(clients), openWindow: (url) => { opened.push(url); return Promise.resolve(); }, claim: () => Promise.resolve() },
    skipWaiting: () => Promise.resolve(),
  };
  vm.runInNewContext(readFileSync(join(app, 'sw.js'), 'utf8'), { self, caches: {}, fetch: () => {}, URL, Response: { error: () => null } });
  const waits = [];
  handlers.push({ data: { json: () => ({ title: 'Dentist', body: 'Due today · Test', tag: 'task-r2', list: 'L1', task: 'r2' }) }, waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  check('a reminder pushed to a browser is shown', shown, [['Dentist', { body: 'Due today · Test', tag: 'task-r2', icon: 'icons/icon-192.png', data: { list: 'L1', task: 'r2' } }]]);
  const click = async () => {
    const w = [];
    handlers.notificationclick({ notification: { data: { list: 'L1', task: 'r2' }, close: () => {} }, waitUntil: (p) => w.push(p) });
    await Promise.all(w);
  };
  await click();
  check('...and clicked, with Tab & Tick closed, opens it on the task', opened, ['https://tabandtick.com/?list=L1&task=r2']);
  let focused = 0;
  clients = [{ url: 'https://tabandtick.com/', postMessage: (m) => posted.push(m), focus: () => { focused++; return Promise.resolve(); } }];
  await click();
  check('...or, with it open, shows the task there', [posted, focused, opened.length], [[{ type: 'open', list: 'L1', task: 'r2' }], 1, 1]);
}

// background.js: the extension's own reminders
{
  const vm = await import('node:vm');
  const store = {}, alarms = [], notes = [], tabs = [], listeners = {};
  const on = (name) => ({ addListener: (f) => { listeners[name] = f; }, hasListener: () => false });
  const chrome = {
    storage: { local: {
      get: (keys, done) => { const got = {}; [].concat(keys).forEach(k => { if (k in store) got[k] = JSON.parse(JSON.stringify(store[k])); }); setTimeout(() => done(got)); },
      set: (v, done) => { Object.assign(store, JSON.parse(JSON.stringify(v))); if (done) setTimeout(done); } }, onChanged: on('changed') },
    alarms: { clear: (n, done) => { alarms.length = 0; setTimeout(done); }, create: (n, o) => alarms.push([n, o.when]), onAlarm: on('alarm') },
    runtime: { onStartup: on('startup'), onInstalled: on('installed'), getURL: (p) => 'chrome-extension://x/' + p },
    permissions: { onAdded: on('added') },
    notifications: { create: (id, o) => notes.push([id, o.title, o.message]), clear: () => {}, onClicked: on('clicked') },
    tabs: { create: (o) => tabs.push(o.url) },
  };
  vm.runInNewContext(readFileSync(join(app, 'background.js'), 'utf8'), { chrome, Date, JSON, Object, URLSearchParams, setTimeout });
  const settle = () => wait(30);
  const d = new Date(), today = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const minutes = d.getHours() * 60 + d.getMinutes();
  // A time that's neither now nor in the last two hours
  const later = (minutes + 180) % 1440;
  store.reminderChoice = { on: true, at: later };
  listeners.startup();
  await settle();
  const when = new Date(alarms[0] && alarms[0][1]);
  check('the extension sets an alarm for the time chosen, next', [alarms.length, when.getHours() * 60 + when.getMinutes(), when > d], [1, later, true]);
  store.reminderTasks = { 'a@x': [{ list: 'L1', listTitle: 'Test', task: 't1', title: 'Dentist', day: today }, { list: 'L1', listTitle: 'Test', task: 't2', title: 'Tomorrow', day: '2999-01-01' }],
    'b@x': [{ list: 'L9', listTitle: '', task: 't9', title: 'Call Sam', day: today }] };
  listeners.alarm({ name: 'remind' });
  await settle();
  check('...then a notification for each task due today, in every account', notes, [['task ["a@x","L1","t1"]', 'Dentist', 'Due today · Test'], ['task ["b@x","L9","t9"]', 'Call Sam', 'Due today']]);
  listeners.alarm({ name: 'remind' });
  await settle();
  check('...once a day', [notes.length, store.remindedOn], [2, today]);
  notes.length = 0;
  store.remindedOn = '';
  store.reminderTasks = { 'a@x': [1, 2, 3, 4, 5].map(n => ({ list: 'L1', listTitle: 'Test', task: 't' + n, title: 'Task ' + n, day: today })) };
  listeners.alarm({ name: 'remind' });
  await settle();
  check('...one for more than three, naming some', notes, [['task ["a@x","L1",""]', '5 tasks due today', 'Task 1, Task 2, Task 3 and 2 more']]);
  listeners.clicked('task ["a@x","L1","t1"]');
  check('clicked: a new tab, on its task', tabs, ['chrome-extension://x/index.html?list=L1&task=t1']);
  store.reminderChoice = { on: true, at: minutes };
  store.remindedOn = '';
  notes.length = 0;
  listeners.startup();
  await settle();
  check('Chrome opened after the time, the same morning: reminded then', notes.length, 1);
  store.reminderChoice = { on: false, at: later };
  listeners.changed({ reminderChoice: {} }, 'local');
  await settle();
  check('turned off: no alarm', alarms.length, 0);
}

// ---- Search
await reset([{ id: 's1', title: 'Alpha', position: '1' }, { id: 's2', title: 'Bravo', position: '2' },
  { id: 's3', title: 'Buy milk', parent: 's2', position: '1' }, { id: 's4', title: 'Bake bread', parent: 's2', position: '2' },
  { id: 's5', title: 'Charlie', position: '3', notes: 'Oat milk, not cow' }, { id: 's6', title: 'Delta', position: '4' }]);
await js(`$('#message').hide(); document.activeElement.blur(); $('body').addClass('signed-in'); true`);
const visible = () => js(`$('#cards .card').first().find('.claire > li:not(.no-match)').map(function() { return ($(this).hasClass('subtask') ? '-' : '') + $(this).children('.todo').val(); }).get().join(' ')`);
await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: '/', code: 'Slash', text: '/' });
await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: '/', code: 'Slash' });
await wait(80);
check('/ goes to the search box', await js(`document.activeElement === $('#search input')[0]`), true);
await type('milk'); await wait(300);
check('only matching tasks show; a matching subtask keeps its task; notes count', await visible(), 'Bravo -Buy milk Charlie');
check('...and how many is said', await js(`$('#announce').text()`), '3 tasks match');
await type(' oat'); await wait(300);
check('every word has to match', await visible(), 'Charlie');
await key('Enter');
check('Enter goes to the first match', (await s()).focus, 'TEXTAREA:Charlie');
await key('Tab');
check('moving waits for the search to be cleared', [await visible(), await js(`$('#message').text().trim()`)], ['Charlie', 'Clear the search to move or indent tasks.']);
await js(`$('#search input').val('a'); applySearch(); true`);
await caretIn('Alpha', -1);
await key('ArrowDown', ['shift']);
check('picking skips hidden tasks', [await visible(), (await s()).picked], ['Alpha Bravo -Bake bread Charlie Delta', 'Alpha Bravo']);
await key('Escape');
await js(`$('#search input').focus().val('zebra'); applySearch(); true`);
check('a list with no matches says so', [await visible(), await js(`$('#cards .card').first().find('.no-matches').is(':visible')`)], ['', true]);
await key('Escape');
check('Escape clears the search and shows everything', [await visible(), await js(`$('#search input').val()`)], ['Alpha Bravo -Buy milk -Bake bread Charlie Delta', '']);
// On a phone the search box is only its icon until it's tapped. Left with words in it, it
// stays open, showing them, with a cross that ends the search.
{
  await cdp('Emulation.setDeviceMetricsOverride', { width: 402, height: 874, deviceScaleFactor: 1, mobile: true });
  await js(`window.wasCurrent = $('#cards .card').first().hasClass('current'); $('#cards .card').first().addClass('current'); true`);
  await wait(300);
  const searchBox = () => js(`(function() {
    var field = $('#search input'), cross = $('#search .search-clear:visible')[0];
    return { open: $('#search')[0].getBoundingClientRect().width > 300, words: field.val(), shown: field.css('opacity') === '1' && field[0].getBoundingClientRect().width > 100,
      cross: !!cross && cross.getBoundingClientRect().right <= $('#search')[0].getBoundingClientRect().right };
  })()`);
  const closed = { open: false, words: '', shown: false, cross: false }, open = { open: true, words: 'milk', shown: true, cross: true };
  check('(on a phone, search is its icon)', await searchBox(), closed);
  await js(`$('#search input').focus(); true`);
  await type('milk'); await wait(400);
  check('on a phone, searching opens the box, with a cross to clear it', await searchBox(), open);
  await js(`document.activeElement.blur(); true`); await wait(400);
  check('...and left, it stays open with the words, as the list is still searched', [await searchBox(), await visible()], [open, 'Bravo -Buy milk Charlie']);
  const cross = await js(`(function() { var b = $('#search .search-clear:visible')[0]; if (!b) return null; var r = b.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  if (cross) await click(...cross);
  await wait(400);
  check('...and the cross ends the search: everything shows, and the box is its icon again', [await searchBox(), await visible(), await js(`$('body').hasClass('searching')`)],
    [closed, 'Alpha Bravo -Buy milk -Bake bread Charlie Delta', false]);
  await js(`if (!wasCurrent) $('#cards .card').first().removeClass('current'); true`);
  await cdp('Emulation.clearDeviceMetricsOverride');
  await wait(200);
  check('on a computer there’s no cross of our own, the browser having one', await js(`$('#search input').val('milk'); applySearch(); var r = $('#search .search-clear').is(':visible'); $('#search input').val(''); applySearch(); r`), false);
}

// ---- What screen readers are told
await reset([{ id: 'r1', title: 'Plan the party', position: '1' }, { id: 'r2', title: 'Order the cake', position: '2', due: dayIso(1) },
  { id: 'r3', title: 'Send the invites', position: '3' }]);
const said = () => js(`$('#announce').text()`);
await js(`pickHinted = false; true`); // as if picking for the first time
check('each tick circle and menu names its task', await js(`[$(${rowOf('Order the cake')}).children('input').attr('aria-label'), $(${rowOf('Order the cake')}).children('.more').attr('aria-label')]`),
  ['Complete Order the cake', 'Options for Order the cake']);
check('the date and notes are read with the task', await js(`$('#' + $(${rowOf('Order the cake')}).children('.todo').attr('aria-describedby')).text()`), 'Tomorrow');
check('the Tomorrow chip says it is on', await js(`[$(${rowOf('Order the cake')}).find('[data-due=1]').attr('aria-pressed'), $(${rowOf('Order the cake')}).find('[data-due=0]').attr('aria-pressed')]`), ['true', 'false']);
check('the list is named', await js(`$('#cards .claire').first().attr('aria-label')`), await js(`$('#cards .list-title').first().val()`));
await caretIn('Order the cake', -1);
await key('Tab'); await wait(120);
check('Tab is announced', [await said(), await js(`$(${rowOf('Order the cake')}).children('.todo').attr('aria-label')`)], ['Subtask of Plan the party', 'Subtask']);
await key('Tab', ['shift']); await wait(120);
check('Shift+Tab is announced', await said(), 'Moved out, not a subtask');
await key('ArrowDown', ['alt']); await wait(120);
check('Alt+Down is announced', await said(), 'Moved down');
await caretIn('Plan the party', -1);
await key('ArrowDown', ['shift']); await wait(120);
check('picking is announced, with the keys the first time', await said(), '2 tasks picked. Backspace deletes them, ' + (process.platform === 'darwin' ? 'Command' : 'Control') + ' Enter ticks them, Escape goes back.');
await key('ArrowDown', ['shift']); await wait(120);
check('...and then just the count', await said(), '3 tasks picked');
await key('Escape');
await js(`$(${rowOf('Plan the party')}).children('input').prop('checked', true).trigger('change'); true`); await wait(100);
check('a ticked task offers to reopen', await js(`$('.todo').filter(function() { return this.value === 'Plan the party'; }).siblings('input').attr('aria-label')`), 'Reopen Plan the party');

// ---- Phones and tablets: holding and tapping to pick, the bar, and dragging by touch
await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await reset([{ id: 'u1', title: 'Alpha', position: '1' }, { id: 'u2', title: 'Bravo', position: '2' },
  { id: 'u3', title: 'Charlie', position: '3' }, { id: 'u4', title: 'Delta', position: '4' }]);
await js(`$('#message').hide(); document.activeElement.blur(); true`);
check('a touch screen counts as one', await js(`matchMedia('(pointer: coarse)').matches`), true);
const touch = async (type, x, y) => { await cdp('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] }); await wait(30); };
const tap = async (x, y) => { await touch('touchStart', x, y); await touch('touchEnd'); await wait(120); };
const hold = async (x, y) => { await touch('touchStart', x, y); await wait(650); await touch('touchEnd'); await wait(150); };
const at = async title => (await box(`$(${rowOf(title)}).children('.todo')[0]`)).slice(0, 2);
const bar = () => js(`$('#pick-bar').is(':visible') ? $('#pick-bar .count').text() : 'hidden'`);
await hold(...await at('Bravo'));
check('holding a task picks it, with the bar, and no keyboard', [(await s()).picked, await bar(), (await s()).focus], ['Bravo', '1 selected', 'UL']);
await tap(...await at('Delta'));
check('a tap adds another', [(await s()).picked, await bar()], ['Bravo Delta', '2 selected']);
await tap(...await at('Bravo'));
check('a tap on a picked one takes it away', (await s()).picked, 'Delta');
await tap(...await at('Charlie'));
await tap(...await box(`$('#pick-bar [data-pick=tick]')[0]`).then(b => b.slice(0, 2)));
await wait(200);
check('Tick in the bar ticks them all, and the bar goes', [(await s()).order, await bar(), (await s()).picked], ['Alpha Bravo', 'hidden', '']);
await key('z', ['meta']); await wait(200);
check('...and undo brings them back', (await s()).order.split(' ').sort().join(' '), 'Alpha Bravo Charlie Delta');
await js(`$('#message').hide(); true`);
await tap(...await box(`$(${rowOf('Alpha')}).children('.more')[0]`).then(b => b.slice(0, 2)));
check('Select is in the menu on a touch screen', await js(`$(${rowOf('Alpha')}).find('[data-move=select]').is(':visible')`), true);
await tap(...await box(`$(${rowOf('Alpha')}).find('[data-move=select]')[0]`).then(b => b.slice(0, 2)));
check('...and picks the task', [(await s()).picked, await bar()], ['Alpha', '1 selected']);
await tap(...await box(`$('#pick-bar [data-pick=done]')[0]`).then(b => b.slice(0, 2)));
check('Done stops picking', [(await s()).picked, await bar()], ['', 'hidden']);
const before = (await s()).order.split(' ').filter(x => x !== 'Alpha');
before.splice(before.indexOf('Charlie') + 1, 0, 'Alpha'); // where it should land
const h = await box(`$(${rowOf('Alpha')}).children('.handle')[0]`), below = await box(rowOf('Charlie'));
await touch('touchStart', h[0], h[1]);
for (const y of [h[1] + 15, (h[1] + below[3]) / 2, below[3] - 3]) await touch('touchMove', h[0], y);
await touch('touchEnd'); await wait(200);
check('dragging by the handle with a finger moves the task', (await s()).order, before.join(' '));
// A phone has no handle: holding a task and then moving drags it, as in Google Tasks' app
{
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await js(`window.wasCurrent = $('#cards .card').first().hasClass('current'); $('#cards .card').first().addClass('current'); document.body.style.paddingBottom = '2000px'; window.scrollTo(0, 0); true`); // room to scroll
  await wait(300);
  check('a phone shows no handle', await js(`$(${rowOf('Alpha')}).children('.handle').is(':visible')`), false);
  const order = async () => (await s()).order.split(' ');
  const moved = (list, title, after) => { const l = list.filter(x => x !== title); l.splice(l.indexOf(after) + 1, 0, title); return l.join(' '); };
  let was = await order();
  const last = was[was.length - 1];
  let [hx, hy] = await at(was[0]), end = await box(rowOf(last));
  await touch('touchStart', hx, hy);
  await wait(650);
  check('holding a task on a phone picks it', [(await s()).picked, await bar()], [was[0], '1 selected']);
  for (const y of [hy + 15, (hy + end[3]) / 2, end[3] - 3]) await touch('touchMove', hx, y);
  check('...and moving then drags it: a line shows where it’ll go, the page stays put, and it’s no longer picked',
    [await js(`$('#drop-line').is(':visible')`), await js('window.scrollY'), (await s()).picked, await bar()], [true, 0, '', 'hidden']);
  await touch('touchEnd'); await wait(200);
  check('...and lifting the finger puts it there, with no keyboard', [(await s()).order, (await s()).focus.split(':')[0]], [moved(was, was[0], last), 'UL']);
  was = await order();
  [hx, hy] = await at(was[1]);
  await touch('touchStart', hx, hy);
  for (const y of [hy - 20, hy - 40]) await touch('touchMove', hx, y);
  await touch('touchEnd'); await wait(650);
  check('a quick swipe still scrolls the page, and drags and picks nothing', [await js('window.scrollY > 0'), (await s()).order, (await s()).picked], [true, was.join(' '), '']);
  await js(`if (!wasCurrent) $('#cards .card').first().removeClass('current'); document.body.style.paddingBottom = ''; window.scrollTo(0, 0); true`);
  await cdp('Emulation.clearDeviceMetricsOverride');
}
// A task's menu on a phone, with a Move to for each list, can be taller than the room above
// the task and below it. It stays on the screen all the same, clear of an iPhone's clock and
// battery: where there's more room, as tall as that, scrolling.
{
  await reset(Array.from({ length: 24 }, (_, i) => ({ id: 'q' + i, title: 'Task ' + (i + 1), position: String(i + 1).padStart(2, '0') })));
  await cdp('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 1, mobile: true });
  await js(`window.wasCurrent = $('#cards .card').first().hasClass('current'); $('#cards .card').first().addClass('current');
    window.listsWere = lists.length; ['Shopping', 'Work', 'Holiday ideas', 'Book club', 'Garden', 'Christmas'].forEach(function(title, i) { lists.push({ id: 'M' + i, title: title }); });
    document.documentElement.style.setProperty('--top', '62px'); // as an app on an iPhone's home screen: see index.html
    document.body.style.paddingBottom = '2000px'; $('#message').hide(); document.activeElement.blur(); true`);
  await wait(300);
  // The menu of a task that's y down the screen: where it is, and whether its first and last items can be seen
  const menuAt = (title, y) => js(`(function() {
    closeMenu(); window.scrollTo(0, 0); window.scrollTo(0, ${rowOf(title)}.getBoundingClientRect().top - ${y}); openMenu($(${rowOf(title)}));
    var menu = $('.menu-open > .menu'), box = menu[0].getBoundingClientRect(), items = menu.children(':visible');
    var seen = function(el) { var r = el.getBoundingClientRect(); return r.top >= box.top && r.bottom <= box.bottom; };
    var at = { row: Math.abs(${rowOf(title)}.getBoundingClientRect().top - ${y}) < 2, onScreen: box.top >= 62 && box.bottom <= innerHeight, up: menu.hasClass('up'),
      scrolls: menu[0].scrollHeight > menu[0].clientHeight + 1, first: seen(items.first()[0]) };
    menu[0].scrollTop = menu[0].scrollHeight;
    at.last = seen(items.last()[0]);
    return at;
  })()`);
  check('on a phone, a task’s long menu in the middle of the screen stays on it, below the clock, and scrolls to its last item',
    await menuAt('Task 12', 400), { row: true, onScreen: true, up: false, scrolls: true, first: true, last: true });
  check('...high on the screen, it opens below the task, whole', await menuAt('Task 3', 100), { row: true, onScreen: true, up: false, scrolls: false, first: true, last: true });
  check('...and low down, above it, whole', await menuAt('Task 20', 860), { row: true, onScreen: true, up: true, scrolls: false, first: true, last: true });
  // As in Google Tasks, an open menu is over the + where they meet, and the + is back on top once it's closed
  await menuAt('Task 12', 400);
  check('a task’s menu that reaches down to the + is over it, not under it', await js(`(function() {
    var m = $('.menu-open > .menu')[0].getBoundingClientRect(), f = $('#fab')[0].getBoundingClientRect();
    var x = (Math.max(m.left, f.left) + Math.min(m.right, f.right)) / 2, y = (Math.max(m.top, f.top) + Math.min(m.bottom, f.bottom)) / 2;
    return [$('#fab').is(':visible'), m.right > f.left + 8 && m.bottom > f.top + 8, $(document.elementFromPoint(x, y)).closest('.menu-open > .menu').length];
  })()`), [true, true, 1]);
  check('...and with the menu closed, the + is on top again', await js(`(function() {
    closeMenu(); var f = $('#fab')[0].getBoundingClientRect();
    return $(document.elementFromPoint(f.left + f.width / 2, f.top + f.height / 2)).closest('#fab').length;
  })()`), 1);
  await js(`closeMenu(); lists.splice(listsWere); document.documentElement.style.removeProperty('--top'); if (!wasCurrent) $('#cards .card').first().removeClass('current');
    document.body.style.paddingBottom = ''; window.scrollTo(0, 0); true`);
  await cdp('Emulation.clearDeviceMetricsOverride');
  await wait(200);
  check('on a computer, a menu with room below the task opens there, as before', await js(`(function() {
    openMenu($(${rowOf('Task 1')})); var menu = $('.menu-open > .menu'), r = [menu.hasClass('up'), menu[0].style.maxHeight, menu[0].getBoundingClientRect().top > ${rowOf('Task 1')}.getBoundingClientRect().top];
    closeMenu(); return r; })()`), [false, '', true]);
}
await cdp('Emulation.setTouchEmulationEnabled', { enabled: false });

// ---- The line under a task with a date or notes is shown as the list loads
await reset([{ id: 'm1', title: 'Dated', position: '1', due: dayIso(1) }, { id: 'm2', title: 'Noted', position: '2', notes: 'Some notes' }, { id: 'm3', title: 'Plain', position: '3' }]);
check('a task’s date or notes show under it when the list loads', await js(`$('.claire li').map(function() { var m = $(this).children('.meta'); return $(this).children('.todo').val() + ':' + (m.is(':visible') ? m.text() : 'hidden'); }).get()`),
  ['Dated:Tomorrow', 'Noted:Some notes', 'Plain:hidden']);

// ---- Dates typed at the end of a title, read as you leave it
check('dates at the end of a title are read, from Thursday 26 November 2026', await js(`(function() {
  var now = new Date(2026, 10, 26, 15, 0);
  return ['Pay rent fri', 'Pay rent next fri', 'Dentist tomorrow', 'Gym today', 'Call Mum thursday', 'Birthday on 5 dec',
    'Birthday dec 5th', 'Taxes 31/1', 'Book holiday in 2 weeks', 'Plan next week', 'Friday', 'Read The Martian',
    'Sunday roast', 'Pay 30 feb',
    // as said to Siri
    'Birthday on the 5th of December', 'Party December the 24th', 'Taxes the 31st of January', 'Pay rent this Friday',
    'Book holiday in two weeks', 'Call back in a day', 'Remember the 30th of February',
    // words that only start like a month, or are a day's short name too, aren't dates
    'Buy 4 marbles', 'Buy 2 decks', 'Read 3 novels', 'Order 4 mayo', 'Enjoy the sun', 'Football sat',
    // ...though the short names are, after on, by, due, this or next
    'Football on sat', 'Party this sun', 'Exam 3 sept', 'Birthday 5 dec.',
    // 29 February is in the next year that has one
    'Birthday 29 feb', 'Leap day 29/2'].map(function(t) { var f = typedDate(t, now); return f ? f.title + ' | ' + f.due : '-'; });
})()`), ['Pay rent | 2026-11-27', 'Pay rent | 2026-12-04', 'Dentist | 2026-11-27', 'Gym | 2026-11-26', 'Call Mum | 2026-12-03',
  'Birthday | 2026-12-05', 'Birthday | 2026-12-05', 'Taxes | 2027-01-31', 'Book holiday | 2026-12-10', 'Plan | 2026-11-30',
  '-', '-', '-', '-',
  'Birthday | 2026-12-05', 'Party | 2026-12-24', 'Taxes | 2027-01-31', 'Pay rent | 2026-11-27',
  'Book holiday | 2026-12-10', 'Call back | 2026-11-27', '-',
  '-', '-', '-', '-', '-', '-',
  'Football | 2026-11-28', 'Party | 2026-11-29', 'Exam | 2027-09-03', 'Birthday | 2026-12-05',
  'Birthday | 2028-02-29', 'Leap day | 2028-02-29']);
check('...and 29 February, said after it, is in four years', await js(`[typedDate('Birthday 29 feb', new Date(2028, 2, 5)).due, typedDate('Party 1 mar', new Date(2028, 2, 5)).due]`),
  ['2032-02-29', '2029-03-01']);
await reset([{ id: 'd1', title: 'One', position: '1' }]);
await js(`focusRow('One')`);
await key('Enter');
await cdp('Input.insertText', { text: 'Dentist tomorrow' });
await key('Enter');
await wait(100);
const dated = () => js(`(function() { var r = $(${rowOf('Dentist')}); if (!r.length) r = $(${rowOf('Dentist tomorrow')}); return [r.children('.todo').val(), r.find('.due').val()]; })()`);
check('pressing Enter takes the date off the title', [await dated(), await js(`$('#message span').text()`)], [['Dentist', await js(`dayFrom(1)`)], 'Due Tomorrow.']);
await js(`$('#message button').click(); true`);
check('...and Undo puts it back', await dated(), ['Dentist tomorrow', '']);
await js(`focusRow('Dentist tomorrow')`); await key('Enter');
await wait(100);
check('...and it isn’t read again until the title changes', await dated(), ['Dentist tomorrow', '']);
await reset([{ id: 'd1', title: 'One', position: '1' }]);
await js(`focusRow('One')`);
await key('Enter');
await cdp('Input.insertText', { text: 'Dentist tomorrow' });
// Chrome says a row that's moved was left, for a moment; Safari and Firefox don't
await js(`window.unheard = function(event) { event.stopImmediatePropagation(); }; ['blur', 'focusout'].forEach(function(type) { addEventListener(type, unheard, true); }); true`);
await key('Tab');
await js(`['blur', 'focusout'].forEach(function(type) { removeEventListener(type, unheard, true); }); true`);
await key('Enter');
await wait(100);
check('a date typed, and the task then indented: it’s read as you leave it', [await dated(), await js(`$(${rowOf('Dentist')}).hasClass('subtask')`)], [['Dentist', await js('dayFrom(1)')], true]);
await js(`hideMessage(); true`);
await wait(1000); // saved

// ---- A time typed with it, or alone, is its reminder time, where one can be kept
check('times typed at the end of a title, with a date, or alone (today, or tomorrow once it’s gone), are read; numbers that aren’t times aren’t', await js(`(function() {
  var now = new Date(2026, 11, 29, 10, 0); // Tuesday 29 December, 10am
  return ['Dentist tomorrow 5pm', 'Dentist tomorrow at 5pm', 'Dentist 5pm tomorrow', 'Call Mum fri at 5:30pm', 'Call 5 p.m.', 'Wake 7am',
    'Train 17:30', 'Train 09:05 tomorrow', 'Call at 9:30', 'Lunch at noon', 'Lunch midday', 'Party at midnight', 'Meet at 9', 'Meet at 3', 'Meet 12/5 at 9',
    // not times: numbers, a verse, a time that isn't one, a time alone with no task, and a repeat, which can't be set here
    'Buy 2 apples', 'Room 101', 'Platform 9', 'Train 9:30', 'John 3:16', 'Gym at 25', 'Call 13pm', '5pm', 'Bins every monday at 7pm', 'Gym each day 7pm',
    // a date without a time is left to typedDate
    'Pay rent fri', 'Room 101 tomorrow'].map(function(t) { var f = typedTime(t, now); return f ? f.title + ' | ' + f.due + ' ' + timeName(f.minute) : '-'; });
})()`), await js(`(function() {
  var t = function(h, m) { return timeName(h * 60 + (m || 0)); };
  return ['Dentist | 2026-12-30 ' + t(17), 'Dentist | 2026-12-30 ' + t(17), 'Dentist | 2026-12-30 ' + t(17), 'Call Mum | 2027-01-01 ' + t(17, 30), 'Call | 2026-12-29 ' + t(17), 'Wake | 2026-12-30 ' + t(7),
    'Train | 2026-12-29 ' + t(17, 30), 'Train | 2026-12-30 ' + t(9, 5), 'Call | 2026-12-30 ' + t(9, 30), 'Lunch | 2026-12-29 ' + t(12), 'Lunch | 2026-12-29 ' + t(12), 'Party | 2026-12-30 ' + t(0), 'Meet | 2026-12-30 ' + t(9), 'Meet | 2026-12-29 ' + t(15), 'Meet | 2027-05-12 ' + t(9),
    '-', '-', '-', '-', '-', '-', '-', '-', '-', '-',
    '-', '-'];
})()`));
check('...and the title of a repeat keeps its time and days', await js(`[typedTime('Bins every monday at 7pm'), typedDate('Bins every monday'), typedDate('Bins every monday at 7pm')]`), [null, null, null]);
{
  await reset([{ id: 't1', title: 'One', position: '1' }]);
  await js(`focusRow('One')`);
  await key('Enter');
  await cdp('Input.insertText', { text: 'Dentist tomorrow 5pm' });
  await key('Enter');
  await wait(100);
  const timed = () => js(`(function() { var r = $('.claire li').filter(function() { return /^Dentist/.test($(this).children('.todo').val()); }), id = r.children('.todo').attr('id');
    return [r.children('.todo').val(), r.find('.due').val(), taskTimes[id] === undefined ? '' : taskTimes[id]]; })()`);
  check('without a session on Tab & Tick’s server, where a time is kept, a time typed stays in the title', [await timed(), await js(`$('#message').is(':visible')`)],
    [['Dentist tomorrow 5pm', '', ''], false]);
  await js(`hideMessage(); window.timesSent = []; window.realInCloud3 = shared.inCloud; window.realSetTime3 = shared.setTaskTime;
    shared.inCloud = function() { return true; }; timesKnown = true; taskTimes = {};
    shared.setTaskTime = function(list, task, minute, done, failed) { timesSent.push(task + ' ' + minute); setTimeout(function() { if (done) done(); }, 0); };
    true`);
  await wait(500);
  await reset([{ id: 't1', title: 'One', position: '1' }]);
  await js(`focusRow('One')`);
  await key('Enter');
  await cdp('Input.insertText', { text: 'Dentist tomorrow 5pm' });
  await key('Enter');
  await wait(100);
  const five = await js('timeName(1020)');
  check('with one, “Dentist tomorrow 5pm” is Dentist, tomorrow, at 5pm, saying so', [(await timed()).slice(0, 2), await js(`$('#message span').text()`)],
    [['Dentist', await js('dayFrom(1)')], 'Due Tomorrow, ' + five + '.']);
  await wait(500); // Google's made it
  const id = await js(`$(${rowOf('Dentist')}).children('.todo').attr('id')`);
  check('...and once Google’s made it, its time is kept on the server, and shown', [await timed(), await js('timesSent'), await js(`$(${rowOf('Dentist')}).find('.when').text()`)],
    [['Dentist', await js('dayFrom(1)'), 1020], [id + ' 1020'], 'Tomorrow, ' + five]);
  await js(`$('#message button').click(); true`);
  await wait(100);
  check('...and Undo puts the title back, and takes the date and time off', [await js(`(function() { var r = $(${rowOf('Dentist tomorrow 5pm')}); return [r.length, r.find('.due').val(), taskTimes[r.children('.todo').attr('id')]]; })()`), await js('timesSent.slice(-1)')],
    [[1, '', undefined], [id + ' null']]);
  check('...and in a list shared on Tab & Tick’s server, which has no reminder times, a time typed stays in the title, as now', await js(`(function() {
    var real = shared.isCloud, el = $(${rowOf('Dentist tomorrow 5pm')}).children('.todo')[0], here = timeCanBeKept(el);
    shared.isCloud = function() { return true; };
    var there = timeCanBeKept(el);
    shared.isCloud = real;
    return [here, there];
  })()`), [true, false]);
  await js(`shared.inCloud = realInCloud3; shared.setTaskTime = realSetTime3; timesKnown = false; taskTimes = {}; hideMessage(); true`);
  await wait(1000); // saved
}

// ---- Closing the tab just after adding a task and a subtask of it
await reset([{ id: 'f1', title: 'One', position: '1' }]);
await js(`focusRow('One'); window.answeringSend = send; send = function() {}; true`); // Google's not answered yet
await key('Enter');
await cdp('Input.insertText', { text: 'New task' });
await key('Enter');
await cdp('Input.insertText', { text: 'Its subtask' });
await key('Tab');
check('closing the tab before a new task is saved, its subtask is saved on its own', await js(`(function() {
  var realFetch = fetch, realToken = auth.token, fetched = [], sub = $(${rowOf('Its subtask')}).hasClass('subtask');
  auth.token = function() { return 'a token'; };
  fetch = function(url, options) { fetched.push(options.method + ' ' + String(url).replace(API, '') + ' ' + (options.body ? JSON.parse(options.body).title : '')); return new Promise(function() {}); };
  accountHere = 'me@x.com'; localStorage.setItem('tabandtick-account', '"me@x.com"');
  flush();
  fetch = realFetch; auth.token = realToken; send = answeringSend; moves = [];
  return [sub, fetched];
})()`), [true, ['POST lists/L1/tasks Its subtask']]);
check('...with a note of which task it goes under', await js(`apart().map(function(n) { return [n.list, n.title, n.under, Date.now() - n.when < 5000]; })`), [['L1', 'Its subtask', 'New task', true]]);
// Back can bring the page back as it was left, and Google's answers with it
for (const switched of [false, true]) {
  await js(`$('.claire .todo').not('[id]').parent().remove(); apart([]); true`); // the last test's
  await reset([{ id: 'g1', title: 'One', position: '1' }]);
  await js(`focusRow('One'); window.answeringSend = send; window.held = []; send = function() { held.push(arguments); }; true`);
  await key('Enter');
  await cdp('Input.insertText', { text: 'New task' });
  await key('Enter');
  await cdp('Input.insertText', { text: 'Its subtask' });
  await key('Tab');
  await js(`(function() {
    var realFetch = fetch, realToken = auth.token;
    auth.token = function() { return 'a token'; };
    fetch = function(url, options) { // makes the subtask, on its own
      server.push({ id: 'alone' });
      return Promise.resolve({ ok: true, json: function() { return { id: 'alone' }; } });
    };
    flush();
    fetch = realFetch; auth.token = realToken;
    sent = [];
    ${switched ? `session++; moves = []; $('#cards .card').first().find('.claire').empty();` : ''}
  })(); true`);
  await wait(100);
  await js(`send = answeringSend; ${switched ? '' : `held.forEach(function(args) { send.apply(null, args); });`} true`);
  await wait(1500);
  if (switched) check('...but not if you’ve changed account since', await js(`[sent, moves.length, serverErrors]`), [[], 0, []]);
  else check('...and pressing Back, it goes under its task', await js(`[screenOrder() === serverOrder(), screenOrder().replace(/n\\d+/, 'new'), moves.length, serverErrors]`), [true, 'g1 new -alone', 0, []]);
}
// Closing the tab, with Google answering nothing: what was sent, and the notes left
const closing = () => js(`(function() {
  var realFetch = fetch, realToken = auth.token, fetched = [];
  auth.token = function() { return 'a token'; };
  fetch = function(url, options) { fetched.push(options.method + ' ' + String(url).replace(API, '') + ' ' + (options.body ? JSON.parse(options.body).title : '')); return new Promise(function() {}); };
  flush();
  fetch = realFetch; auth.token = realToken;
  return [fetched, apart().map(function(n) { return [n.title || n.id, n.under || n.since]; })];
})()`);
const unanswered = async tasks => { // Google isn't answering
  await js(`$('.claire .todo').not('[id]').parent().remove(); apart([]); moves = []; true`); // the last test's
  await reset(tasks);
  await js(`window.answeringSend = send; send = function() {}; true`);
};
const two = [{ id: 'k1', title: 'One', position: '1' }, { id: 'k2', title: 'Two', position: '2' }];
await unanswered(two);
await js(`focusRow('One')`);
await key('Enter');
await cdp('Input.insertText', { text: 'New task' });
await js(`focusRow('Two')`);
await key('Tab');
check('closing the tab, with a task that was there put under one not made yet: there’s a note of it', [await closing(), await js('moves.length')], [[[], [['k2', 'New task']]], 1]);
await js(`send = answeringSend; true`);
await unanswered(two);
await js(`focusRow('One')`);
await key('Enter');
await cdp('Input.insertText', { text: 'Shop' });
await wait(1200); // being made, as that
await cdp('Input.insertText', { text: 'ping' });
await key('Enter');
await cdp('Input.insertText', { text: 'Milk' });
await key('Tab');
check('...and the note has the title the new one’s being made with, and there’s one of what it’s been changed to', await closing(), [['POST lists/L1/tasks Milk'], [['Shop', { title: 'Shopping' }], ['Milk', 'Shop']]]);
await js(`send = answeringSend; true`);
// Back, and typing on before Google's answered
await unanswered(two);
await js(`focusRow('One')`);
await cdp('Input.insertText', { text: ' and' });
await js(`(function() {
  var realFetch = fetch, realToken = auth.token;
  window.underway = 0; window.mostUnderway = 0; window.lastTitle = '';
  send = function(method, path, body, done) {
    mostUnderway = Math.max(mostUnderway, ++underway);
    setTimeout(function() { underway--; lastTitle = body.title; if (done) done(body); }, 1500);
  };
  auth.token = function() { return 'a token'; };
  fetch = function() { return new Promise(function(answer) { window.answerFlush = function() { answer({ ok: true, json: function() { return { id: 'k1' }; } }); }; }); };
  flush();
  fetch = realFetch; auth.token = realToken;
})(); true`);
await cdp('Input.insertText', { text: ' a' });
await js(`answerFlush(); true`);
await wait(100);
await cdp('Input.insertText', { text: ' half' });
await wait(4000);
check('Back, and typing on: it’s saved one change at a time', await js('[mostUnderway, lastTitle]'), [1, 'One and a half']);
await js(`send = answeringSend; true`);
// A new task that can't be made, with a subtask waiting for it
await unanswered(two);
await js(`window.posts = []; send = function(method, path, body, done, failed) { posts.push(method + ' ' + (body && body.title)); setTimeout(function() { if (window.mend) done({ id: 'm' + posts.length, title: body && body.title, parent: new URLSearchParams(path.split('?')[1]).get('parent') || undefined }); else failed(503); }, 50); }; true`);
await js(`focusRow('One')`);
await key('Enter');
await cdp('Input.insertText', { text: 'New task' });
await key('Enter');
await cdp('Input.insertText', { text: 'Its subtask' });
await key('Tab');
await wait(1500);
const tried = await js('posts.length');
await wait(3000);
check('a new task that couldn’t be made isn’t sent again and again for its subtask', [await js('posts.length') - tried, await js(`$('#message button').text()`)], [0, 'Retry']);
await js(`posts = []; window.mend = true; $('#message button').click(); true`);
await wait(2500);
check('...and with Retry, both are made', [await js('posts'), await js(`screenOrder().replace(/m\\d+/g, 'new')`)], [['POST New task', 'POST Its subtask'], 'k1 new -new k2']);
await js(`delete window.mend; send = answeringSend; hideMessage(); true`);
// Logging in again, after the hour ran out, with something not saved
await unanswered(two);
await js(`(function() {
  window.was = { reload: reload, fetchLists: fetchLists, token: auth.token, loaded: tasksLoaded };
  window.reloaded = [];
  fetchLists = function() {};
  auth.token = function() { return 'a token'; };
  reload = function(card) { reloaded.push(!busy()); };
  send = function(method, path, body, done) { setTimeout(function() { if (done) done(body); }, 300); };
  tasksLoaded = outOfDate = true;
})(); true`);
await js(`focusRow('One')`);
await cdp('Input.insertText', { text: ' more' });
await js(`handleAuthResult(true); true`);
await wait(1200);
check('logging in again saves what wasn’t, and then shows what’s changed elsewhere', [await js('reloaded.length > 0 && reloaded.every(Boolean)'), await js(`$('#k1')[0].saved.title`), await js('outOfDate')], [true, 'One more', false]);
await js(`reload = was.reload; fetchLists = was.fetchLists; auth.token = was.token; tasksLoaded = was.loaded; send = answeringSend; hideMessage(); true`);
// The list loaded again, as on opening a new tab: the note's followed, once
const ago = ms => new Date(Date.now() - ms).toISOString();
const noted = notes => js(`$('.claire .todo').not('[id]').parent().remove(); moves = []; sent = []; serverErrors = []; apart(${JSON.stringify(notes)}); true`);
const note = (title, under, more) => ({ list: 'L1', title, under, when: Date.now() - 15000, ...more }); // too long ago to look again soon
const reopened = [{ id: 'h3', title: 'Its subtask', position: '1', updated: ago(2000) }, { id: 'h1', title: 'One', position: '2', updated: ago(9e8) },
  { id: 'h2', title: 'New task', position: '3', updated: ago(2000) }, { id: 'h4', title: 'Second', position: '4', updated: ago(2000) }, { id: 'h5', title: 'Last', position: '5', updated: ago(9e8) }];
const outcome = async () => { await wait(500); return [await js('screenOrder()'), await js('serverOrder()'), await js('serverErrors.length'), await js('apart().length')]; };
await noted([note('Its subtask', 'New task'), note('Second', 'New task'), note('Elsewhere', 'Other', { list: 'L9' })]);
await reset(reopened);
check('the list loaded again, they go under it, in order, and another list’s note is kept', await outcome(), ['h1 h2 -h3 -h4 h5', 'h1 h2 -h3 -h4 h5', 0, 1]);
await js(`undoStack.length`).then(n => check('...which isn’t for Cmd+Z', n, 0));
await noted([note('', 'New task', { id: 'h5' })]);
await reset(reopened);
check('...and so does one that was there already', await outcome(), ['h3 h1 h2 -h5 h4', 'h3 h1 h2 -h5 h4', 0, 0]);
await noted([note('', 'New task', { id: 'h5', from: 'h1' })]);
await reset(reopened.map(t => t.id === 'h5' ? { ...t, parent: 'h1' } : t));
check('...though it was under another task before', await outcome(), ['h3 h1 h2 -h5 h4', 'h3 h1 h2 -h5 h4', 0, 0]);
for (const [label, notes, tasks, kept] of [
  ['an older task of that name is left where it is', [note('One', 'New task')], reopened, 1],
  ['...and one that’s a subtask already', [note('Its subtask', 'New task')], reopened.map(t => t.id === 'h3' ? { ...t, parent: 'h1' } : t), 1],
  ['...and both, if there are two of that name', [note('Its subtask', 'New task')], reopened.map(t => t.id === 'h4' ? { ...t, title: 'Its subtask' } : t), 1],
  ['not at Google yet: it’s looked for again next time', [note('Not there yet', 'New task')], reopened, 1],
  ['...but not for long', [note('Not there yet', 'New task', { when: Date.now() - 120000 })], reopened, 0],
  ['one that was there already, but has been put under another task since, is left', [note('', 'New task', { id: 'h5' })], reopened.map(t => t.id === 'h5' ? { ...t, parent: 'h1' } : t), 1],
  ['after a week, notes aren’t followed', [note('Its subtask', 'New task', { when: Date.now() - 8 * 864e5 })], reopened, 0],
  ['...and are forgotten, whichever list they’re for', [note('Elsewhere', 'Other', { list: 'L9', when: Date.now() - 8 * 864e5 })], reopened, 0],
]) {
  await noted(notes);
  await reset(tasks);
  await wait(300);
  check(label, [await js('sent'), await js('apart().length')], [[], kept]);
}
// ...and what a new task was changed to as it was being made
for (const [label, task, found] of [
  ['a new task changed as the tab closed is changed at Google', {}, true],
  ['...and if it’s a subtask', { parent: 'h1' }, true],
  ['...but not an older task of that name', { updated: ago(9e8) }, false],
]) {
  await noted([{ list: 'L1', title: 'Second', since: { title: 'Second thoughts', due: '2027-01-05' }, when: Date.now() - 15000 }]);
  await js(`window.patched = []; window.sendAsUsual = send; send = function(method, path, body) { if (method === 'PATCH') patched.push(path, body); return sendAsUsual.apply(this, arguments); }; true`);
  await reset(reopened.map(t => t.id === 'h4' ? { ...t, ...task } : t));
  await wait(300);
  check(label, [await js(`$('#h4').val()`), await js('patched'), await js('apart().length')],
    found ? ['Second thoughts', ['lists/L1/tasks/h4', { title: 'Second thoughts', due: '2027-01-05T00:00:00.000Z' }], 0] : ['Second', [], 1]);
  await js(`send = sendAsUsual; true`);
}
await noted([note('Not there yet', 'New task', { when: Date.now() })]);
await js(`window.realReload = reload; window.lookedAgain = []; reload = function(card) { lookedAgain.push(card[0].list); }; true`);
await reset(reopened);
await wait(4000);
const tooSoon = await js('lookedAgain.length');
await wait(1500);
check('just left, and Google hasn’t made it yet: the list’s loaded again soon after', [tooSoon, await js('lookedAgain')], [0, ['L1']]);
await js(`reload = realReload; true`);
await noted([note('Its subtask', 'New task', { page: await js('thisPage') }), note('Another tab’s', 'New task', { page: 'another' })]);
await js(`unanswered = 0; window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false })); true`);
const opened = await js('apart().length');
await js(`window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); true`);
check('Back to the page as it was left: it knows where it goes without its note, but another tab’s is kept', [opened, await js('apart().map(function(n) { return n.title; })')], [2, ['Another tab’s']]);
await noted([note('Its subtask', 'New task', { page: await js('thisPage') })]);
await js(`window.realStart = startAfresh; window.afresh = 0; startAfresh = function() { afresh++; }; unanswered = 1; window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); true`);
await wait(6000);
check('...and if Google’s answer is never heard, it’s loaded afresh, with its notes', [await js('afresh'), await js('apart().length')], [1, 1]);
await js(`unanswered = 0; startAfresh = realStart; true`);
// A shared list that's shown from Tab & Tick's server, as it's not in your Google Tasks:
// closing the tab just after changing it
await js(`(async function() {
  window.was = { has: cloud.has, db: cloud.db, jwt: cloud.jwt, send: send };
  var row = function(id, position) { return { id: id, title: id, status: 'needsAction', position: position }; };
  var tables = { tasks: [row('One', '3'), row('Two', '5'), row('Three', '7')] }, never = new Promise(function() {});
  var query = function(answer) {
    var q = { then: function(ok, no) { return answer.then(ok, no); } };
    ['select', 'eq', 'is', 'order', 'limit'].forEach(function(name) { q[name] = function() { return q; }; });
    q.insert = q.update = function() { return query(never); }; // it's not answering yet
    return q;
  };
  var channel = { on: function() { return channel; }, subscribe: function() { return channel; } };
  var db = {
    from: function(table) { return query(Promise.resolve({ data: tables[table] || [], count: (tables[table] || []).length })); },
    rpc: function() { return query(Promise.resolve({ data: [] })); },
    channel: function() { return channel; }, removeChannel: function() {},
    realtime: { setAuth: function() { return never; } },
    auth: { getSession: function() { return Promise.resolve({ data: { session: { user: { id: 'me' } } } }); } }
  };
  cloud.has = function() { return true; };
  cloud.db = function() { return db; };
  cloud.jwt = function() { return 'a session'; };
  send = function(method, path, body, done, failed) { shared.request(method, path, body, done || $.noop, failed || $.noop); };
  var card = $('#cards .card').first();
  card[0].list = 'cloud:hub';
  await new Promise(function(done) { send('GET', 'lists/cloud%3Ahub/tasks', null, function(r) { showTasks(card, r.items); done(); }); });
})()`);
await js(`focusRow('One')`);
await key('Enter');
await cdp('Input.insertText', { text: 'New' });
await key('Enter');
await cdp('Input.insertText', { text: 'Its subtask' });
await key('Tab');
const last = await js(`(function() { // the rest within a moment of closing it
  var realFetch = fetch, realToken = auth.token, asked = [], made = $(${rowOf('New')}).children('.todo');
  auth.token = function() { return 'a token'; };
  fetch = function(url, options) { asked.push({ method: options.method, url: String(url), keepalive: options.keepalive, row: JSON.parse(options.body) }); return new Promise(function() {}); };
  $('#One').val('One and a half');
  made.val('New one');
  place($('#Three'), $(), made[0].id);
  removeRow($('#Two'));
  flush();
  fetch = realFetch; auth.token = realToken;
  return asked;
})()`);
const atServer = (() => { // what the server then has, starting with those three
  const tasks = Object.fromEntries([['One', '3'], ['Two', '5'], ['Three', '7']].map(([title, position]) => [title, { id: title, title, position }]));
  for (const { method, url, row } of last) {
    const id = method === 'POST' ? row.id : new URL(url).searchParams.get('id').slice(3);
    if (method === 'POST' || tasks[id]) tasks[id] = { ...tasks[id], ...row };
  }
  const under = parent => Object.values(tasks).filter(t => !t.deleted_at && (t.parent || null) === parent).sort((a, b) => a.position < b.position ? -1 : 1);
  return under(null).map(t => [t.title, ...under(t.id).map(s => '-' + s.title)].join(' ')).join(', ');
})();
check('closing the tab just after changing a list shown from Tab & Tick’s server: it all gets there', atServer, 'One and a half, New one -Its subtask -Three');
check('...in requests that outlive the page, with a new task’s changes in what makes it',
  [last.every(r => r.keepalive && r.url.startsWith('https://kmaekpihwhuzsbumlafb.supabase.co/rest/v1/tasks')), last.filter(r => r.method === 'POST').map(r => r.row.title)], [true, ['New one', 'Its subtask']]);
await js(`shared.reset(); cloud.has = was.has; cloud.db = was.db; cloud.jwt = was.jwt; send = was.send; $('#cards .card').first()[0].list = 'L1'; moves = []; hideMessage(); true`);
await noted([note('Its subtask', 'New task')]);
await js(`accountHere = 'other@x.com'; localStorage.setItem('tabandtick-account', '"other@x.com"'); localStorage.setItem('tabandtick-accounts', '[{"email":"me@x.com"},{"email":"other@x.com"}]'); true`);
await reset(reopened);
await wait(300);
check('another account’s note isn’t followed', [await js('sent'), await js('apart()')], [[], []]);
await js(`accountHere = 'me@x.com'; localStorage.setItem('tabandtick-account', '"me@x.com"'); localStorage.removeItem('tabandtick-accounts'); true`);
check('...and is there still for its own', await js('apart().length'), 1);
await js(`(function() {
  var was = { reset: resetSession, use: useAccount, logout: auth.logout, forget: auth.forget, showLogIn: showLogIn };
  resetSession = showLogIn = auth.logout = auth.forget = function() {};
  endSession();
  resetSession = was.reset; showLogIn = was.showLogIn; auth.logout = was.logout; auth.forget = was.forget;
  loggedOut(false);
})(); true`);
check('logging out, it’s forgotten', await js(`localStorage.getItem('tabandtick-apart:me@x.com')`), null);
await js(`accountHere = ''; localStorage.removeItem('tabandtick-account'); localStorage.removeItem('tabandtick-accounts'); true`);
await reset([{ id: 'd2', title: 'Call tomorrow', position: '1' }]);
await js(`focusRow('Call tomorrow')`); await key('Enter');
await cdp('Input.insertText', { text: 'Dentist tomorrow' });
await wait(1600); // long enough for it to be saved
const savedFirst = await js(`$(${rowOf('Dentist tomorrow')}).children('.todo')[0].saved.title`);
await key('Enter');
await wait(100);
check('a pause before leaving it, so it’s saved by then, makes no difference', [savedFirst, await dated()], ['Dentist tomorrow', ['Dentist', await js(`dayFrom(1)`)]]);
check('...and a title left as it was isn’t read', await js(`$(${rowOf('Call tomorrow')}).find('.due').val()`), '');
// Renamed elsewhere while you're in it, and loaded again
await js(`$('#cards .claire').first().empty(); true`); // the blank one Enter made
await reset([{ id: 'd3', title: 'Meeting', position: '1' }, { id: 'd4', title: 'Other', position: '2' }]);
await js(`focusRow('Meeting'); window.wasToken = auth.token; auth.token = function() { return 'test'; };
  answerGet = function(path) { return /tasks\\?.*showCompleted=false/.test(path) ? { items: [{ id: 'd3', title: 'Meeting tomorrow', position: '1' }, { id: 'd4', title: 'Other', position: '2' }] } : null; };
  window.reloaded = reload($('#cards .card').first()); true`);
await wait(300);
const meeting = () => js(`(function() { var t = $(${rowOf('Meeting tomorrow')}).children('.todo'); return [t.val(), t.parent().find('.due').val()]; })()`);
check('(the new title’s shown, with the cursor still in it)', [await js('reloaded'), await js('document.activeElement.value')], [true, 'Meeting tomorrow']);
await js(`focusRow('Other'); answerGet = null; auth.token = wasToken; true`);
await wait(100);
check('a date in someone else’s new title isn’t read as you leave it', await meeting(), ['Meeting tomorrow', '']);

// ---- Shared to Tab & Tick from another app on the phone (addFromShare; see mobile/)
await reset([{ id: 's1', title: 'Older', position: '1' }]);
await js(`window.log = []; addFromShare({ text: 'Look at this https://example.com/a', url: 'https://example.com/a', title: 'Example page' });
  addFromShare({ text: 'Milk\\nand bread', url: '', title: '' }); true`);
await wait(800);
check('something shared from another app is a new task at the top, saved at once, its link in its notes', await js(`[
  $('.claire .todo').filter(function() { return this.value; }).map(function() { return this.value + ' / ' + $(this).parent().find('.notes').val().replace(/\\n/g, ' | '); }).get(),
  log.filter(function(l) { return /^make /.test(l); }).map(function(l) { return l.split('"')[1]; }), /^Added “Milk” to /.test($('#message span').text())]`),
  [['Milk / and bread', 'Example page / Look at this | https://example.com/a', 'Older / '], ['Example page', 'Milk'], true]);

// ---- Ticking, as in Google Tasks: a pause, ticked but not struck through, then the
// row closes up and goes to Completed
await reset([{ id: 'k1', title: 'Alpha', position: '1' }, { id: 'k2', title: 'Bravo', position: '2' }]);
await js(`tickPause = 400; closeTime = 150; openTime = 300; reopenDelay = 100; true`);
await js(`window.slideSamples = []; (function sample(t0) { var row = $('.todo').filter(function() { return this.value === 'Alpha'; }).parent(), below = row.next('li');
  if (row.parent().is('.claire') && below.length) slideSamples.push({ gap: Math.round(below[0].getBoundingClientRect().top - row[0].getBoundingClientRect().top), h: Math.round(row[0].getBoundingClientRect().height), top: Math.round(row[0].getBoundingClientRect().top) });
  if (performance.now() - t0 < 900) requestAnimationFrame(function() { sample(t0); }); })(performance.now()); true`);
{ const b = await box(`$(${rowOf('Alpha')}).children('input[type=checkbox]')[0]`); await click(b[0], b[1]); } // a real click, which also focuses it
await wait(100);
const ticking = () => js(`(function() {
  var row = $('.todo').filter(function() { return this.value === 'Alpha'; }).parent();
  var below = row.next('li').length ? row.next('li') : $('.todo').filter(function() { return this.value === 'Bravo'; }).parent(); // the row right under it
  return { where: row.parent().is('.claire') ? 'open' : 'completed', struck: getComputedStyle(row.children('.todo')[0]).textDecorationLine,
    ticked: row.children('input[type=checkbox]').prop('checked'), details: row.children('.details').is(':visible'), height: Math.round(row[0].getBoundingClientRect().height),
    belowGap: Math.round(below[0].getBoundingClientRect().top - row[0].getBoundingClientRect().top) };
})()`);
const tickBefore = await ticking();
check('just ticked: still in place, ticked, not struck through, details not opened', [tickBefore.where, tickBefore.struck, tickBefore.ticked, tickBefore.details], ['open', 'none', true, false]);
await wait(500);
check('...then the task below slides up over it, which keeps its size and place', await js(`(function() { var full = slideSamples[0];
  return [slideSamples.some(function(x) { return x.gap > 2 && x.gap < full.gap - 2; }), slideSamples.every(function(x) { return x.h === full.h && x.top === full.top; })]; })()`), [true, true]);
await wait(200);
check('...and it goes to Completed', (await ticking()).where, 'completed');
await js(`$('.done-list .todo').filter(function() { return this.value === 'Alpha'; }).siblings('input[type=checkbox]').click(); true`);
await wait(30);
await wait(70);
const untickMid = await ticking();
check('unticking it brings it straight back, and says so', [untickMid.where, await js(`$('#message span').text()`)], ['open', 'Task marked uncompleted.']);
check('...under the tasks below, which slide down off it', untickMid.belowGap < untickMid.height, true);
await wait(400);
check('...and then it’s uncovered', (await ticking()).belowGap >= (await ticking()).height, true);
await reset([{ id: 'k3', title: 'Alpha', position: '1' }, { id: 'k4', title: 'Bravo', position: '2' }]);
await js(`$(${rowOf('Alpha')}).children('input[type=checkbox]').click(); true`);
await wait(150);
await js(`$(${rowOf('Alpha')}).children('input[type=checkbox]').click(); true`);
await wait(700);
check('unticking it during the pause keeps it where it was', [(await ticking()).where, (await s()).order.trim()], ['open', 'Alpha Bravo']);
await reset([{ id: 'k5', title: 'Alpha', position: '1' }, { id: 'k6', title: 'Bravo', position: '2' }]);
await js(`$(${rowOf('Alpha')}).children('input[type=checkbox]').click(); true`);
await wait(800);
await js(`window.refuse = true; $('.done-list .todo').filter(function() { return this.value === 'Alpha'; }).siblings('input[type=checkbox]').click(); true`);
await wait(150);
check('if Google won’t reopen it, it goes back to Completed, ticked', [(await ticking()).where, (await ticking()).ticked, /Could not update/.test(await js(`$('#message span').text()`))], ['completed', true, true]);
await js(`window.refuse = false; hideMessage(); tickPause = closeTime = openTime = reopenDelay = 0; true`);

// "Completed" shows, and counts, at once, without waiting for Google
await reset([{ id: 'k7', title: 'Alpha', position: '1' }, { id: 'k8', title: 'Bravo', position: '2' }]);
const doneHeader = () => js(`(function() { var d = $('#cards .card').first().find('.done'); return d.is(':visible') ? d.find('.done-toggle').text() : 'hidden'; })()`);
await js(`var c = $('#cards .card').first(); c.find('.done-list').empty(); c[0].doneTotal = 0; c[0].doneShown = 0; c[0].doneWaiting = []; c[0].pendingDone = {}; updateDoneCount(); window.patchDelay = 1500; true`);
check('a list with nothing completed shows no Completed', await doneHeader(), 'hidden');
await js(`$(${rowOf('Alpha')}).children('input[type=checkbox]').click(); true`);
await wait(50);
check('ticking shows Completed (1) at once, before Google answers', await doneHeader(), 'Completed (1)');
await wait(1700);
check('...and it stays once Google has', await doneHeader(), 'Completed (1)');
await js(`$('.done-list .todo').filter(function() { return this.value === 'Alpha'; }).siblings('input[type=checkbox]').click(); true`);
await wait(50);
check('unticking takes it away at once', await doneHeader(), 'hidden');
await wait(1700);
await js(`window.patchDelay = 0; true`);

// ---- Completed tasks move too. Dragged among the open ones, they're reopened there;
// to another list, from the menu or dragged onto it, they go to its Completed, still done.
const doneOf = (title, list = 'L1') => `cardFor('${list}').find('.done-list .todo').filter(function() { return this.value === '${title}'; }).parent()[0]`;
const cardState = (list = 'L1') => js(`(function() {
  var c = cardFor('${list}'), titles = function(rows) { return rows.map(function() {
    return ($(this).hasClass('subtask') ? '-' : '') + ($(this).children('.todo').hasClass('checked') ? '✓' : '') + $(this).children('.todo').val(); }).get().join(' '); };
  return { open: titles(c.find('.claire li')), done: titles(c.find('.done-list li')), header: c.find('.done').is(':visible') ? c.find('.done-toggle').text() : 'hidden' };
})()`);
// Dropped at toY, dx to the right of where it started, or at [toX, toY] when toX is given
async function dragDone(title, toY, dx = 0, toX = null) {
  const [x, y] = await box(`$(${doneOf(title)}).children('.handle')[0]`);
  if (toX === null) toX = x;
  await hover(x, y);
  await mouse('mousePressed', x, y);
  for (const [xx, yy] of [[x, y - 10], [(x + toX) / 2 + dx / 2, (y + toY) / 2], [toX + dx, toY]]) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: xx, y: yy, button: 'left', buttons: 1 });
  await wait(50);
  const outlined = await js(`$('#cards .card.drop-into').map(function() { return this.list; }).get().join(' ')`);
  await mouse('mouseReleased', toX + dx, toY);
  return outlined;
}
let pmx, pmy;
async function doneReset() {
  await js(`cardFor('L1').find('.claire').empty(); true`); // nothing left from before
  await reset([{ id: 'm1', title: 'Alpha', position: '1' }, { id: 'm2', title: 'Bravo', position: '2' }]);
  await js(`(function() {
    var c = cardFor('L1'), done = [
      { id: 'x1', title: 'Paid', status: 'completed', completed: '2026-12-02T10:00:00.000Z' },
      { id: 'x2', title: 'Packed', status: 'completed', completed: '2026-12-01T10:00:00.000Z' },
      { id: 'x3', title: 'Socks', parent: 'x2', status: 'completed', completed: '2026-12-01T10:00:00.000Z' }];
    server = server.concat(done.map(function(t) { return { id: t.id, parent: t.parent }; }));
    c.find('.done-list').empty().append(rows(c, done));
    c[0].doneShown = doneDays.length; c[0].doneWaiting = []; c[0].pendingDone = {};
    if (!c.find('.done').hasClass('open')) toggleDone(c);
    sortDone(c);
    sent = []; serverErrors = []; window.log = []; window.patches = []; hideMessage();
    return true;
  })()`);
}
await js(`window.realSend = send; window.send = function(method, path, body) {
  if (method === 'PATCH') patches.push(decodeURIComponent(path) + ' ' + JSON.stringify(body));
  return realSend.apply(this, arguments);
}; true`);

await doneReset();
{ const r = await box(doneOf('Paid')); await hover(r[0], r[1]); }
check('a completed task shows its handle to drag', await js(`getComputedStyle($(${doneOf('Paid')}).children('.handle')[0]).visibility`), 'visible');
let alphaBox = await box(rowOf('Alpha'));
await dragDone('Paid', alphaBox[3] + 2);
await wait(300);
check('a completed task dropped among the open ones is reopened there',
  [await cardState(), await js(`$('#message span').text()`)],
  [{ open: 'Alpha Paid Bravo', done: '✓Packed -✓Socks', header: 'Completed (2)' }, 'Task marked uncompleted.']);
check('...Google reopens it, then puts it there', [await js('patches'), await js('sent')],
  [['lists/L1/tasks/x1 {"status":"needsAction","completed":null}'], ['lists/L1/tasks/x1/move?previous=m1']]);
check('...as the screen shows', [await js('serverOrder()'), await js('serverErrors')], ['m1 x1 m2 x2 -x3', []]);
await key('z', ['meta']);
await wait(300);
check('Cmd+Z ticks it again, back to Completed', (await cardState()).done, '✓Paid ✓Packed -✓Socks');

await doneReset();
alphaBox = await box(rowOf('Alpha'));
await dragDone('Paid', alphaBox[3] - 2, 40);
await wait(300);
check('dragged to the right, it’s reopened as a subtask', (await cardState()).open, 'Alpha -Paid Bravo');
check('...under that task at Google', await js('sent'), ['lists/L1/tasks/x1/move?parent=m1']);
await js(`sent = []; patches = []; undoLast(); true`);
await wait(600);
check('...and Undo puts it back in Completed, not ticked in that family', await cardState(), { open: 'Alpha Bravo', done: '✓Paid ✓Packed -✓Socks', header: 'Completed (3)' });
check('...moved out of it at Google first, then ticked', [await js('sent'), await js('patches'), await js('serverErrors')],
  [['lists/L1/tasks/x1/move?previous=m1'], ['lists/L1/tasks/x1 {"status":"completed"}'], []]);

await doneReset();
await js(`patchDelay = 400; true`);
alphaBox = await box(rowOf('Alpha'));
await dragDone('Paid', alphaBox[3] - 2, 40);
await js(`undoLast(); true`);
await wait(1200);
check('undone before Google has reopened it, it’s never put under that task', [await cardState(), await js('sent'), await js('serverErrors')],
  [{ open: 'Alpha Bravo', done: '✓Paid ✓Packed -✓Socks', header: 'Completed (3)' }, [], []]);
await js(`patchDelay = 0; true`);

await doneReset();
alphaBox = await box(rowOf('Alpha'));
await dragDone('Socks', alphaBox[3] + 2);
await wait(400);
check('a completed subtask is moved out first, as Google won’t place a completed task, then reopened there',
  [(await cardState()).open, (await cardState()).done, await js('sent'), await js('patches').then(p => p.length)],
  ['Alpha Socks Bravo', '✓Paid ✓Packed', ['lists/L1/tasks/x3/move', 'lists/L1/tasks/x3/move?previous=m1'], 1]);
check('...as the screen shows', [await js('serverOrder()'), await js('serverErrors')], ['m1 x3 m2 x1 x2', []]);

await doneReset();
alphaBox = await box(rowOf('Alpha'));
await dragDone('Packed', alphaBox[3] - 2, 40);
await wait(400);
check('a completed task with completed subtasks stays at the top level, they still ticked under it',
  [(await cardState()).open, (await cardState()).done], ['Alpha Packed -✓Socks Bravo', '✓Paid']);

await doneReset();
let toggleBox = await box(`cardFor('L1').find('.done-toggle')[0]`);
await dragDone('Paid', toggleBox[1]);
await wait(300);
check('dropped back over its own Completed, nothing changes', [await cardState(), await js('sent'), await js('patches')],
  [{ open: 'Alpha Bravo', done: '✓Paid ✓Packed -✓Socks', header: 'Completed (3)' }, [], []]);

await doneReset();
await js(`window.refuse = true; true`);
alphaBox = await box(rowOf('Alpha'));
await dragDone('Paid', alphaBox[3] + 2);
await wait(300);
check('if Google won’t reopen it, it goes back to Completed, ticked',
  [await cardState(), /Could not update/.test(await js(`$('#message span').text()`)), await js('sent')],
  [{ open: 'Alpha Bravo', done: '✓Paid ✓Packed -✓Socks', header: 'Completed (3)' }, true, []]);
await js(`window.refuse = false; true`);

await doneReset();
await js(`(function() { var c = cardFor('L1'), row = taskRow({ id: 'x4', title: 'Left open', parent: 'x1' }, c);
  c.find('.claire').append(row.removeClass('subtask')); refreshRows(); return true; })()`); // its parent isn't open
alphaBox = await box(rowOf('Alpha'));
await dragDone('Paid', alphaBox[3] + 2);
await wait(300);
[pmx, pmy] = await box(`$(${doneOf('Paid')}).children('.more')[0]`);
check('a completed task with open subtasks can’t be moved, as they’d go too',
  [(await cardState()).open, await js(`$('#message span').text()`), await js('sent'), await js('patches')],
  ['Alpha Bravo Left open', 'That task still has open subtasks, so it can’t be moved.', [], []]);
await click(pmx, pmy);
check('...nor does its menu offer to', await js(`$('.menu-open [data-to]').length`), 0);
await js(`closeMenu(); sent = []; hideMessage();
  touchPick($(${doneOf('Packed')})); togglePick($(${doneOf('Paid')}));
  movePickedToList('L2'); true`);
await wait(300);
check('...nor can it go with others picked', [(await cardState()).done, await js(`$('#message span').text()`), await js('sent')],
  ['✓Paid ✓Packed -✓Socks', 'That task still has open subtasks, so it can’t be moved.', []]);
await js(`stopPicking(); true`);

// To another list, from the menu
await doneReset();
[pmx, pmy] = await box(`$(${doneOf('Paid')}).children('.more')[0]`);
await click(pmx, pmy);
check('a completed task’s menu can move it to another list', await js(`$('.menu-open [data-to]').filter(':visible').map(function() { return this.textContent; }).get()`), ['Move to Other']);
[pmx, pmy] = await box(`$('.menu-open [data-to=L2]')[0]`);
await click(pmx, pmy);
await wait(300);
check('...which it does, without a place there, as it’s completed', [await cardState(), await js('sent'), await js(`$('#message').text()`)],
  [{ open: 'Alpha Bravo', done: '✓Packed -✓Socks', header: 'Completed (2)' }, ['lists/L1/tasks/x1/move?destinationTasklist=L2'], 'Moved to Other. Undo']);
await js(`$('#message button').click(); true`);
await wait(300);
check('Undo brings it back to Completed', [(await cardState()).done, (await cardState()).header, (await js('sent')).slice(1)],
  ['✓Paid ✓Packed -✓Socks', 'Completed (3)', ['lists/L2/tasks/x1/move?destinationTasklist=L1']]);

// With the other list on screen too: it arrives in its Completed, with its subtasks
await doneReset();
await js(`(function() {
  var c2 = cardFor('L2'); c2[0].loaded = true;
  showTasks(c2, [{ id: 'o1', title: 'Elsewhere', position: '1' }]);
  c2.find('.done-list').append(rows(c2, [{ id: 'o2', title: 'Old', status: 'completed', completed: '2026-11-01T10:00:00.000Z' }]));
  c2[0].doneShown = doneDays.length; c2[0].doneWaiting = []; c2[0].pendingDone = {};
  if (!c2.find('.done').hasClass('open')) toggleDone(c2);
  sortDone(c2);
  return true;
})()`);
await js(`moveToList($(${doneOf('Packed')}).children('.todo'), 'L2'); true`);
await wait(400);
check('moved with its subtask, it’s in the other list’s Completed', [await cardState('L1'), await cardState('L2')],
  [{ open: 'Alpha Bravo', done: '✓Paid', header: 'Completed (1)' }, { open: 'Elsewhere', done: '✓Packed -✓Socks ✓Old', header: 'Completed (3)' }]);

// Dragged onto the other list, which is outlined
const otherBox = await box(`cardFor('L2').find('.claire')[0]`);
const outlined = await dragDone('Paid', otherBox[1], 0, otherBox[0]);
await wait(400);
check('dragging a completed task onto another list outlines it, and moves it to its Completed',
  [outlined, await cardState('L1'), await cardState('L2'), await js(`$('#cards .card.drop-into').length`)],
  ['L2', { open: 'Alpha Bravo', done: '', header: 'hidden' }, { open: 'Elsewhere', done: '✓Paid ✓Packed -✓Socks ✓Old', header: 'Completed (4)' }, 0]);
// To or from a shared list they're made again there, as the sync doesn't see Google's own move
await doneReset();
await js(`window.realShared = shared.isShared; shared.isShared = function(list) { return list === 'L1'; };
  window.answerGet = function(path) { return /tasks\\/x1$/.test(path) ? { id: 'x1', title: 'Paid', status: 'completed', completed: '2026-12-02T10:00:00.000Z' } : null; };
  window.calls = []; window.sentBefore = send; send = function(method, path, body) { if (method !== 'GET') calls.push(method + ' ' + decodeURIComponent(path) + (body && body.status ? ' ' + body.title + ' ' + body.status : '')); return sentBefore.apply(this, arguments); };
  moveToList($(${doneOf('Paid')}).children('.todo'), 'L2'); true`);
await wait(800);
check('a completed task moved out of a shared list is made in the other, then deleted from it', await js('calls'),
  ['POST lists/L2/tasks Paid completed', 'DELETE lists/L1/tasks/x1']);
// With a subtask: deleting a task deletes its subtasks, so they're made there first
await doneReset();
await js(`answerGet = function(path) {
    if (/tasks\\/x2$/.test(path)) return { id: 'x2', title: 'Packed', status: 'completed', completed: '2026-12-01T10:00:00.000Z' };
    if (/tasks\\/x3$/.test(path)) return { id: 'x3', title: 'Socks', parent: 'x2', status: 'completed', completed: '2026-12-01T10:00:00.000Z' };
  };
  calls = []; made = 100; moveToList($(${doneOf('Packed')}).children('.todo'), 'L2'); true`);
await wait(1200);
check('...and one with a subtask has that made there too, before it’s deleted', await js('calls'),
  ['POST lists/L2/tasks Packed completed', 'POST lists/L2/tasks?parent=n101 Socks completed', 'DELETE lists/L1/tasks/x2', 'DELETE lists/L1/tasks/x3']);
await doneReset();
await js(`calls = []; made = 200; window.sentNow = send; send = function(method, path, body, done, failed) {
    if (method !== 'POST' || path.indexOf('parent=') < 0) return sentNow.apply(this, arguments);
    setTimeout(function() { failed(500); }, 10); // it can't be made
  };
  moveToList($(${doneOf('Packed')}).children('.todo'), 'L2'); true`);
await wait(1200);
check('if that can’t be, nothing’s deleted but the copy', await js('calls'), ['POST lists/L2/tasks Packed completed', 'DELETE lists/L2/tasks/n201']);
// If the delete gets no answer, the task may have been deleted all the same: the copy may be all there is
for (const [label, again, want] of [
  ['if the connection’s lost as it’s deleted, and it was, the copy stays', '404', []],
  ['...if it wasn’t, the copy’s deleted', `'there'`, ['DELETE lists/L2/tasks/n301']],
  ['...and if that can’t be known, neither is', 'undefined', []],
]) {
  await doneReset();
  await js(`calls = []; made = 300; window.lost = false;
    answerGet = function(path) { return /tasks\\/x1$/.test(path) ? { id: 'x1', title: 'Paid', status: 'completed', completed: '2026-12-02T10:00:00.000Z' } : null; };
    send = function(method, path, body, done, failed) {
      var theTask = /lists\\/L1\\/tasks\\/x1$/.test(path);
      if (theTask && method === 'DELETE') { lost = true; calls.push('DELETE, unanswered'); return setTimeout(function() { failed(undefined); }, 10); }
      if (theTask && method === 'GET' && lost) return setTimeout(function() { ${again} === 'there' ? done({ id: 'x1' }) : failed(${again}); }, 10);
      return sentNow.apply(this, arguments);
    };
    moveToList($(${doneOf('Paid')}).children('.todo'), 'L2'); true`);
  await wait(800);
  check(label, await js('calls'), ['POST lists/L2/tasks Paid completed', 'DELETE, unanswered', ...want]);
}
await js(`send = sentNow; true`);
// Someone else's, copied to a list you share: not an open task
await js(`heardNew('L1', 'sam:n1', { title: 'Done elsewhere', status: 'completed' }); heardNew('L1', 'sam:n2', { title: 'Open elsewhere', status: 'needsAction' }); true`);
check('a completed task someone moves into a shared list isn’t shown among your open ones', await js(`cardFor('L1').find('.claire .arriving .todo').map(function() { return this.value; }).get()`), ['Open elsewhere']);
await js(`shared.isShared = realShared; send = sentBefore; answerGet = null; hideMessage(); true`);
// Deleting completed tasks goes on to the next one, and after the last, to the open task above
await doneReset();
await js(`deleteAndMoveOn($(${doneOf('Paid')}).children('.todo')); true`);
check('deleting a completed task goes on to the next completed one', (await s()).focus, 'TEXTAREA:Packed');
await js(`deleteAndMoveOn($(${doneOf('Packed')}).children('.todo')); true`);
const afterLast = await cardState();
check('...and deleting the last one goes to the end of the last open task, above it',
  [afterLast.open, afterLast.done, (await s()).focus, await js(`document.activeElement.selectionStart`)], ['Alpha Bravo', '', 'TEXTAREA:Bravo', 5]);
await js(`window.send = realSend; hideMessage(); true`);
check('moving completed tasks: no page errors', pageErrors, []);

// ---- Deleting a repeating task. Google's API doesn't say a task repeats, and adds the
// next one as soon as one is deleted; deleting a list that holds one deletes them all, as
// Google's own Delete does. A fake of that Google: tasks with a series repeat daily.
await js(`(function() {
  finishRemovals(); // those from before, to the Google they were for
  var dayAfter = function(due) { return new Date(Date.parse(due) + 864e5).toISOString().slice(0, 10) + 'T00:00:00.000Z'; };
  window.fakeSend = function(method, path, body, done, failed) {
    var p = decodeURIComponent(path), q = new URLSearchParams(p.split('?')[1] || ''), m;
    var reply = function(result) { setTimeout(function() { if (done) done(result); }, 10); };
    var live = function() { return g.tasks.filter(function(t) { return !t.deleted; }); };
    var find = function(id) { return g.tasks.find(function(t) { return t.id === id; }); };
    if (method !== 'GET') g.calls.push(method + ' ' + p + (body && body.title ? ' ' + body.title : ''));
    if (method === 'GET' && (m = p.match(/^lists\\/(\\w+)\\/tasks\\?/))) return reply({ items: live().filter(function(t) {
      return t.list === m[1] && (q.get('showCompleted') === 'true' || t.status === 'needsAction') && (q.get('showAssigned') === 'true' || !t.assignmentInfo);
    }) });
    if (method === 'DELETE' && (m = p.match(/^lists\\/\\w+\\/tasks\\/(\\w+)$/))) {
      if (g.refuse === m[1]) return setTimeout(function() { failed(500); }, 10);
      var gone = find(m[1]) || {};
      gone.deleted = true;
      g.tasks.forEach(function(t) { if (t.parent === m[1]) t.deleted = true; }); // its subtasks go too
      if (gone.series) g.tasks.push({ id: 'r' + (++g.made), title: gone.title, due: dayAfter(gone.due), status: 'needsAction', list: gone.list, series: gone.series, position: '0' });
      return reply();
    }
    if (method === 'POST' && p === 'users/@me/lists') return reply({ id: 'T' + (++g.made), title: body.title });
    if (method === 'POST' && (m = p.match(/^lists\\/\\w+\\/tasks\\/(\\w+)\\/move\\?destinationTasklist=(\\w+)$/))) {
      if (g.refuseMove) return setTimeout(function() { failed(500); }, 10);
      find(m[1]).list = m[2];
      return reply({ id: m[1] });
    }
    if (method === 'DELETE' && (m = p.match(/^users\\/@me\\/lists\\/(\\w+)$/))) {
      var series = live().filter(function(t) { return t.list === m[1]; }).map(function(t) { return t.series; });
      g.tasks.forEach(function(t) { if (t.list === m[1] || (t.series && series.indexOf(t.series) >= 0)) t.deleted = true; });
      return reply();
    }
    if (method === 'PATCH') return reply(body);
  };
  window.wasShared = shared.isShared;
})(); true`);
// Google's tasks: those with shown false were added elsewhere, and aren't on screen yet
const repeating = tasks => js(`(function() {
  window.g = { tasks: ${JSON.stringify(tasks)}.map(function(t) { t.list = 'L1'; return t; }), calls: [], made: 0 };
  send = fakeSend;
  var c = cardFor('L1');
  c.find('.claire, .done-list').empty();
  showTasks(c, g.tasks.filter(function(t) { return t.status === 'needsAction' && t.shown !== false; }));
  c.find('.done-list').append(rows(c, g.tasks.filter(function(t) { return t.status === 'completed'; })));
  c[0].doneShown = doneDays.length; c[0].doneWaiting = []; c[0].pendingDone = {};
  if (!c.find('.done').hasClass('open')) toggleDone(c);
  sortDone(c);
  undoStack = []; hideMessage();
  return true;
})()`);
const google = () => js(`g.tasks.filter(function(t) { return !t.deleted; }).map(function(t) { return t.id; })`);
async function deleteRepeating(title, meanwhile = 'true') {
  await js(`deleteAndMoveOn($(${rowOf(title)}).children('.todo')); true`);
  await wait(100); // it looks at the list first, while it can still be undone
  await js(meanwhile);
  await js('finishRemovals(); true'); // rather than wait out the time to undo
  await wait(400);
}
const water = [
  { id: 'w0', title: 'Water plants', due: dayIso(-1), status: 'completed', completed: dayIso(-1), series: 'w' },
  { id: 'w1', title: 'Water plants', due: dayIso(0), status: 'needsAction', series: 'w', position: '1' },
  { id: 'p1', title: 'Pay rent', due: dayIso(0), status: 'needsAction', position: '2' }];
await repeating(water);
await deleteRepeating('Water plants');
check('deleting a repeating task: Google adds the next, which goes into a list of its own, which is deleted', await js('g.calls'),
  ['DELETE lists/L1/tasks/w1', 'POST users/@me/lists Deleting a repeating task', 'POST lists/L1/tasks/r1/move?destinationTasklist=T2', 'DELETE users/@me/lists/T2']);
check('...which deletes all of it, as Google’s own Delete does, and says so', [await google(), await js(`$('#message span').text()`)],
  [['p1'], '“Water plants” repeats, so all of it is deleted, past and future.']);
const afterRepeat = await cardState();
check('...and the one ticked yesterday goes from Completed too', [afterRepeat.open, afterRepeat.done], ['Pay rent', '']);
await repeating([
  { id: 'p1', title: 'Pay rent', due: dayIso(0), status: 'needsAction', position: '1' },
  { id: 'p2', title: 'Pay rent', due: dayIso(30), status: 'needsAction', position: '2', shown: false }]);
await deleteRepeating('Pay rent', `(function() { // made here meanwhile
  var made = { id: 'n9', title: 'Pay rent', due: '${dayIso(1)}', status: 'needsAction', list: 'L1', position: '0' };
  g.tasks.push(made);
  cardFor('L1').find('.claire').append(rows(cardFor('L1'), [made]));
  return true;
})()`);
check('a task that doesn’t repeat is only deleted: not one with its title and a later date added elsewhere, or here meanwhile',
  [await js('g.calls'), await google()], [['DELETE lists/L1/tasks/p1'], ['p2', 'n9']]);
await repeating(water);
await js(`g.refuseMove = true; true`);
await deleteRepeating('Water plants');
check('if the next one can’t be deleted, the list made for it is, and it’s shown',
  [await js('g.calls.slice(-1)'), await js(`$('#message span').text().replace(/ Google said:.*/, '')`), (await cardState()).open],
  [['DELETE users/@me/lists/T2'], '“Water plants” repeats, and Google added the next one, which couldn’t be deleted.', 'Water plants Pay rent']);
await repeating(water);
await js(`shared.isShared = function(list) { return list === 'L1'; }; true`);
await deleteRepeating('Water plants');
check('in a shared list, where the server keeps the tasks, it’s only deleted', [await js('g.calls'), await google()], [['DELETE lists/L1/tasks/w1'], ['w0', 'p1', 'r1']]);

// ---- Delete all completed tasks, from a list's menu, as Google Tasks has. Not one with
// open subtasks (Trip); completed subtasks go with their parent (Socks).
await js(`shared.isShared = wasShared; true`);
const withCompleted = () => js(`(function() {
  window.g = { tasks: [
    { id: 'k1', title: 'Alpha', status: 'needsAction', position: '1' },
    { id: 'k2', title: 'Bravo', status: 'needsAction', position: '2' },
    { id: 'k3', title: 'Ticked sub', status: 'completed', parent: 'k2', position: '1', completed: '2026-12-03T10:00:00.000Z' },
    { id: 'k4', title: 'Paid', status: 'completed', completed: '2026-12-02T10:00:00.000Z' },
    { id: 'k5', title: 'Packed', status: 'completed', completed: '2026-12-01T10:00:00.000Z' },
    { id: 'k6', title: 'Socks', status: 'completed', parent: 'k5', completed: '2026-12-01T10:00:00.000Z' },
    { id: 'k7', title: 'Trip', status: 'completed', completed: '2026-11-30T10:00:00.000Z', away: true },
    { id: 'k8', title: 'Book', status: 'needsAction', parent: 'k7', position: '3' }].map(function(t) { t.list = 'L1'; return t; }), calls: [], made: 0 };
  send = fakeSend;
  var c = cardFor('L1');
  c.find('.claire, .done-list').empty();
  showTasks(c, g.tasks.filter(function(t) { return t.status === 'needsAction' && !t.away; }));
  c.find('.done-list').append(rows(c, placeTicked(c, g.tasks.filter(function(t) { return t.status === 'completed' && !t.away; }))));
  c[0].doneShown = doneDays.length; c[0].doneWaiting = []; c[0].pendingDone = {};
  if (!c.find('.done').hasClass('open')) toggleDone(c);
  sortDone(c);
  undoStack = []; hideMessage();
  return true;
})()`);
const deleteAllCompleted = async () => {
  await click(...(await box(`cardFor('L1').find('.card-head .more')[0]`)).slice(0, 2));
  const fits = await js(`cardFor('L1').find('[data-list-do=delete-done]').outerHeight() === cardFor('L1').find('[data-list-do=rename]').outerHeight()`);
  await click(...(await box(`cardFor('L1').find('[data-list-do=delete-done]')[0]`)).slice(0, 2));
  await wait(200);
  return fits;
};
const dialogAsks = () => js(`$('#dialog').prop('open') ? [$('#dialog h2').text(), $('#dialog p').text(), $('#dialog .ok').text()] : 'not asked'`);
await withCompleted();
check('(the list as it starts)', await cardState(), { open: 'Alpha Bravo -✓Ticked sub Book', done: '✓Paid ✓Packed -✓Socks', header: 'Completed (3)' });
check('Delete all completed tasks is in a list’s menu, on one line', await deleteAllCompleted(), true);
check('...and asks first, saying how many, and that one with open subtasks stays', [await dialogAsks(), await js('g.calls')],
  [['Delete all completed tasks?', `4 completed tasks in “${await js(`findList('L1').title`)}” will be deleted from Google Tasks too. This can’t be undone. 1 completed task has open subtasks, so it stays.`, 'Delete'], []]);
await js(`$('#dialog .ok').click(); true`);
await wait(400);
const cleared = await cardState();
check('deleting them: each is deleted, a completed subtask with its parent', [(await js('g.calls')).sort(), await google()],
  [['DELETE lists/L1/tasks/k3', 'DELETE lists/L1/tasks/k4', 'DELETE lists/L1/tasks/k5'], ['k1', 'k2', 'k7', 'k8']]);
check('...and they go from the screen, saying so', [cleared.open, cleared.done, await js(`$('#message span').text()`)], ['Alpha Bravo Book', '', 'Deleted 4 completed tasks.']);
await deleteAllCompleted();
check('with only one with open subtasks left, it says so, and asks nothing', [await dialogAsks(), await js(`$('#message span').text()`)],
  ['not asked', '1 completed task has open subtasks, so it stays.']);
await withCompleted();
await js(`g.refuse = 'k4'; true`);
await deleteAllCompleted();
await js(`$('#dialog .ok').click(); true`);
await wait(400);
check('if one can’t be deleted, it stays, and that’s said', [(await cardState()).done, await js(`$('#message span').text().replace(/ Google said:.*/, '')`)],
  ['✓Paid', 'Could not delete 1 of the 4 completed tasks.']);
await withCompleted();
await js(`g.tasks.push({ id: 'k9', title: 'Comment on the doc', status: 'completed', completed: '2026-12-02T10:00:00.000Z', list: 'L1',
  assignmentInfo: { surfaceType: 'DOCUMENT', linkToTask: 'https://docs.google.com/document/d/abc/edit' } }); true`);
await deleteAllCompleted();
check('one assigned to you in Google Docs or Chat stays, as deleting it would delete it there too', (await dialogAsks())[1],
  `4 completed tasks in “${await js(`findList('L1').title`)}” will be deleted from Google Tasks too. This can’t be undone. 1 completed task has open subtasks, so it stays. 1 completed task was assigned to you in Google Docs or Chat, so it stays.`);
await js(`$('#dialog .ok').click(); true`);
await wait(400);
check('...and it isn’t deleted', (await js('g.calls')).filter(c => /k9/.test(c)), []);
await js(`send = realSend; cardFor('L1').find('.claire, .done-list').empty(); hideMessage(); true`);
check('deleting a repeating task, and all completed ones: no page errors', pageErrors, []);

// ---- On a phone, swiping sideways across a list goes to the next list or the one before
await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await js(`if (!cardFor('L2').length) $('#cards').append(newCard(findList('L2'))); chooseTab('L1'); window.scrollTo(0, 0); true`);
await wait(300);
const onTab = () => js(`[$('#list-tabs .tab.on').attr('data-list'), $('#cards .card:visible').map(function() { return this.list; }).get().join(' ')]`);
async function swipeAcross(dx, dy = 0, { pause = 0, during, at } = {}) {
  const [x, mid] = await box(`$('#cards .card:visible')[0]`), y = at || mid;
  const from = x - dx / 2;
  await touch('touchStart', from, y);
  for (let i = 1; i <= 4; i++) await touch('touchMove', from + dx * i / 4, y + dy * i / 4);
  const seen = during && await js(during);
  if (pause) await wait(pause);
  await touch('touchEnd');
  for (let i = 0; i < 30 && await js(`$('body').hasClass('swiping')`); i++) await wait(50); // settling
  await wait(50);
  return seen;
}
const swipeSettled = async () => { for (let i = 0; i < 30 && await js(`$('body').hasClass('swiping')`); i++) await wait(50); await wait(50); };
// A swipe whose settling is watched frame by frame: the page's frames are run by hand, 16ms
// apart from when it's let go, so it's the same however slow the computer is. What look
// gives as the finger last moves, just as it's let go, after each frame while it settles,
// and once it has.
async function swipeFrames(dx, look, { at } = {}) {
  await js(`window.frameWas = requestAnimationFrame; window.framesAsked = []; requestAnimationFrame = function(f) { framesAsked.push(f); return framesAsked.length; };
    window.noteLetGo = function() { window.letGoAt = performance.now(); }; document.addEventListener('touchend', noteLetGo, true); true`);
  const [x, mid] = await box(`$('#cards .card:visible')[0]`), y = at || mid, from = x - dx / 2;
  await touch('touchStart', from, y);
  for (let i = 1; i <= 4; i++) await touch('touchMove', from + dx * i / 4, y);
  const moved = await js(look);
  await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); // and straight on
  const seen = await js(`(function() {
    var seen = [${look}], t = window.letGoAt || performance.now();
    document.removeEventListener('touchend', noteLetGo, true);
    for (var i = 0; i < 60 && framesAsked.length && $('body').hasClass('swiping'); i++) {
      t += 16;
      framesAsked.splice(0).forEach(function(f) { try { f(t); } catch (e) { setTimeout(function() { throw e; }); } }); // a page error, as from a real frame
      if ($('body').hasClass('swiping')) seen.push(${look});
    }
    requestAnimationFrame = frameWas;
    framesAsked.splice(0).forEach(function(f) { requestAnimationFrame(f); });
    return seen;
  })()`);
  await swipeSettled();
  return { moved, letGo: seen[0], frames: seen.slice(1), settled: await js(look) };
}
// Whether, once settled, what was seen (at i in each) hasn't moved since the last frame
// before, more than the 1% or so of the way the frame times leave
const stillAtEnd = (seen, i) => {
  const last = seen.frames.length ? seen.frames[seen.frames.length - 1] : seen.letGo;
  return Math.abs(seen.settled[i] - last[i]) <= 2 + 0.02 * Math.abs(seen.settled[i] - seen.letGo[i]);
};
check('(on a phone, the first list’s tab is on)', [await onTab(), await js(`$('#list-tabs .tab[data-list]').length`)], [['L1', 'L1'], 2]);
const tabCounts = () => js(`$('#list-tabs .tab[data-list]').map(function() { var c = $(this).find('.tab-count'); return $(this).attr('data-list') + ':' + (c.is(':visible') ? c.children().first().text() : '-'); }).get().join(' ')`);
await js(`window.keptL2 = cardFor('L2').find('.claire').children().detach(); cardFor('L2')[0].loaded = true; [['Pears', 'p1'], ['Plums', 'p2']].forEach(function(t) { cardFor('L2').find('.claire').append(taskRow({ id: t[1], title: t[0], status: 'needsAction' })); }); refreshRows(); true`);
check('another list’s tab says how many open tasks it has, as in Google’s app; the one shown doesn’t', await tabCounts(), 'L1:- L2:2');
check('...said out loud too', await js(`tabOf('L2').find('.sr-only').text()`), ', 2 open');
const midway = await swipeAcross(-200, 0, { during: `[$('#cards .card.peek').map(function() { return this.list; }).get().join(' '),
  Math.round(cardFor('L1')[0].getBoundingClientRect().left - cardFor('L2')[0].getBoundingClientRect().left + cardFor('L1')[0].offsetWidth + 16),
  cardFor('L1')[0].getBoundingClientRect().left < -100, document.documentElement.scrollWidth <= innerWidth]` });
check('mid-swipe, the next list is beside this one, the two following the finger, and the page is no wider', midway, ['L2', 0, true, true]);
check('swiping left goes to the next list, and says its name', [await onTab(), await js(`$('#announce').text() === findList('L2').title`)], [['L2', 'L2'], true]);
check('...and then the first list’s tab has the count instead', await tabCounts(), 'L1:' + (await js(`String(findList('L1').count || '-')`)) + ' L2:-');
check('...and nothing is left moved or beside it', await js(`[$('#cards .card.peek').length, $('#cards .card').filter(function() { return this.style.transform; }).length, $('body').hasClass('swiping')]`), [0, 0, false]);
await js(`chooseTab('L1'); true`);
const line = await swipeAcross(-240, 0, { during: `(function() {
  var line = $('#list-tabs .tab-line')[0], from = tabOf('L1')[0], to = tabOf('L2')[0], x = line ? new DOMMatrix(getComputedStyle(line).transform).m41 : -1;
  return [!!line, x > from.offsetLeft + 14 && x < to.offsetLeft + 14, $('#list-tabs .tab.on')[0] === from, $(to).hasClass('coming'), getComputedStyle(from, '::after').display];
})()` });
check('...the line under the tabs goes along between their tabs, the next tab in colour past halfway, with no other line', line, [true, true, true, true, 'none']);
check('...and once there, its tab has the line, and the moving one has gone', await js(`[$('#list-tabs .tab.on').attr('data-list'), $('#list-tabs .tab-line, #list-tabs .going, #list-tabs .coming').length, $('#list-tabs').hasClass('sliding')]`), ['L2', 0, false]);
await swipeAcross(-200);
check('...and at the last list, to nothing: not New list', await onTab(), ['L2', 'L2']);
await swipeAcross(200);
check('swiping right goes back', await onTab(), ['L1', 'L1']);
await swipeAcross(200);
check('...and from the first list, to Today, the first page', await js(`[todayView(), $('#list-tabs .tab.on').hasClass('today-tab'), $('#list-tabs .tab').first().hasClass('today-tab')]`), [true, true, true]);
await js(`chooseTab('L1'); window.scrollTo(0, 0); true`);
await wait(100);
await swipeAcross(-80, 200);
check('a mostly up-and-down move stays on the list', await onTab(), ['L1', 'L1']);
await swipeAcross(-80, 0, { pause: 200 });
check('a short way, then held still, goes back', [await onTab(), await js(`$('#cards .card.peek').length + $('#cards .card').filter(function() { return this.style.transform; }).length`)], [['L1', 'L1'], 0]);
await swipeAcross(-80);
check('the same way, flicked, goes on', await onTab(), ['L2', 'L2']);
await js(`chooseTab('L1'); cardFor('L1').css('padding-bottom', '1500px'); window.scrollTo(0, cardFor('L1')[0].getBoundingClientRect().top + scrollY + 100); true`);
await wait(100);
const scrolled = await js('scrollY > 0');
const peekTop = await swipeAcross(-200, 0, { at: 400, during: `Math.round(cardFor('L2')[0].getBoundingClientRect().top)` });
check('scrolled down, the next list comes in from its top, at the top of the screen, and stays in sight', [scrolled, peekTop, await onTab(),
  await js(`(function(t) { return t >= 0 && t < 200; })(cardFor('L2')[0].getBoundingClientRect().top)`)], [true, 8, ['L2', 'L2'], true]);
// Swiped to a list as long, it stays where it came in: the page doesn't jump up to the tabs
// above it (see scrollToTab), nor move at all with the list's top in sight
await js(`cardFor('L2').css('padding-bottom', '1500px'); chooseTab('L1'); window.scrollTo(0, cardFor('L1')[0].getBoundingClientRect().top + scrollY + 100); true`);
await wait(100);
const deepTop = await swipeAcross(-200, 0, { at: 400, during: `Math.round(cardFor('L2')[0].getBoundingClientRect().top)` });
check('scrolled down, to a list as long, it stays where it came in, at the top of the screen: the page doesn’t jump up to the tabs', [deepTop, await onTab(),
  await js(`[Math.round(cardFor('L2')[0].getBoundingClientRect().top), Math.round($('#list-tabs')[0].getBoundingClientRect().bottom) <= 0]`)], [8, ['L2', 'L2'], [8, true]]);
await js(`chooseTab('L1'); window.scrollTo(0, cardFor('L1')[0].getBoundingClientRect().top + scrollY - 20); true`);
await wait(100);
const nearTop = await js(`[Math.round(scrollY), $('#list-tabs')[0].getBoundingClientRect().top < 0]`);
await swipeAcross(-200, 0, { at: 400 });
check('...and with the list’s top in sight but the tabs not quite, the page doesn’t move', [nearTop[1], await onTab(),
  await js(`[Math.round(scrollY), Math.round(cardFor('L2')[0].getBoundingClientRect().top)]`)], [true, ['L2', 'L2'], [nearTop[0], 20]]);
await js(`chooseTab('L1'); window.scrollTo(0, cardFor('L1')[0].getBoundingClientRect().top + scrollY - 4); true`);
await wait(100);
const justUnder = await swipeAcross(-200, 0, { at: 400, during: `Math.round(cardFor('L2')[0].getBoundingClientRect().top)` });
check('...and with its top just under the top of the screen, it comes in 8px down, and stays there', [justUnder, await onTab(),
  await js(`Math.round(cardFor('L2')[0].getBoundingClientRect().top)`)], [8, ['L2', 'L2'], 8]);
// Scrolled far down a long list, to a short one: the page can't stay scrolled that far once
// it's chosen. So as it settles, the page scrolls up with the list, the tabs coming back into
// sight, to where they'll be, rather than the list and the tabs jumping there at the end.
// (Its completed tasks are put aside, so it's shorter than the screen.)
await js(`window.keptDone2 = cardFor('L2').find('.done-list').children().detach(); refreshRows(); cardFor('L2').css('padding-bottom', ''); chooseTab('L1');
  window.scrollTo(0, cardFor('L1')[0].getBoundingClientRect().top + scrollY + 1200); true`);
await wait(100);
{
  const tops = await swipeFrames(-200, `[Math.round(cardFor('L2')[0].getBoundingClientRect().top), Math.round($('#list-tabs')[0].getBoundingClientRect().top)]`, { at: 400 });
  check('scrolled far down, to a short list: it comes in at the top of the screen, and ends lower, with the tabs in sight, the page scrolled as far as it goes', [tops.moved[0], tops.letGo[0], await onTab(),
    tops.settled[0] > 8 && tops.settled[1] >= 0, await js(`Math.round(scrollY) >= document.documentElement.scrollHeight - innerHeight - 1`)], [8, 8, ['L2', 'L2'], true, true]);
  const smooth = stillAtEnd(tops, 0) && stillAtEnd(tops, 1) && tops.frames.length > 3
    && tops.frames.every((t, i, all) => i === 0 || (t[0] >= all[i - 1][0] - 1 && t[1] >= all[i - 1][1])); // (the page scrolls by whole pixels)
  check('...getting there as it settles, the tabs coming down with it: nothing jumps at the end', smooth || { letGo: tops.letGo, frames: tops.frames, settled: tops.settled }, true);
  await js(`cardFor('L2').find('.done-list').append(keptDone2); refreshRows(); true`);
}
await js(`cardFor('L1').add(cardFor('L2')).css('padding-bottom', ''); window.scrollTo(0, 0); true`);
await js(`chooseTab('L1'); true`);
// Choosing a list changes the tabs' counts: its own goes, and the one left gets one, so its
// tab moves along and is narrower. The line still ends on that tab's own line, not where
// the tab was before.
await js(`cardFor('L1').find('.claire').append(taskRow({ id: 'q1', title: 'Quinces', status: 'needsAction' })); refreshRows();
  window.lineEnds = []; window.lineWatch = new MutationObserver(function(seen) { seen.forEach(function(m) { $(m.removedNodes).filter('.tab-line').each(function() {
    lineEnds.push([new DOMMatrix(this.style.transform).m41, parseFloat(this.style.width)]); }); }); });
  lineWatch.observe($('#list-tabs')[0], { childList: true }); true`);
const lineEnded = async () => { // true, or where the line ended and the tab's own line is, along the tabs
  const [end, own] = await js(`[lineEnds.pop() || null, (function() {
    var tab = $('#list-tabs .tab.on')[0], strip = $('#list-tabs')[0], at = tab.getBoundingClientRect(), line = getComputedStyle(tab, '::after');
    return [at.left - strip.getBoundingClientRect().left + strip.scrollLeft + parseFloat(line.left), at.width - parseFloat(line.left) - parseFloat(line.right)];
  })()]`);
  return (!!end && Math.abs(end[0] - own[0]) <= 1 && Math.abs(end[1] - own[1]) <= 1) || [end, own];
};
const countsFirst = await tabCounts();
await swipeAcross(-200);
const endsThere = [await tabCounts(), await lineEnded()];
await swipeAcross(200);
const endsBack = [await tabCounts(), await lineEnded()];
check('the line ends on its tab’s own line, though the tabs’ counts change as it’s chosen, both ways', [countsFirst, ...endsThere, ...endsBack], ['L1:- L2:2', 'L1:1 L2:-', true, 'L1:- L2:2', true]);
await js(`lineWatch.disconnect(); $('#q1').parent().remove(); refreshRows(); true`);
// With names too long for the tabs all to show, the tabs scroll along under the line as it
// goes, as Android's do, so it stays in sight from the finger moving to it settling; the
// counts that change as it's let go grow and shrink, rather than move the tabs at once; and
// it ends with its tab in the middle, as Android's does, so nothing moves once it's chosen.
await js(`window.titlesWere = [findList('L1').title, findList('L2').title]; findList('L1').title = 'Everything for the weekend away'; findList('L2').title = 'Presents to wrap before Christmas';
  cardFor('L1').find('.claire').append(taskRow({ id: 'q2', title: 'Quinces', status: 'needsAction' })); chooseTab('L1'); $('#list-tabs')[0].scrollLeft = 0; true`);
{
  const inSight = seen => seen[0] >= -1 && seen[1] >= -1;
  const look = `(function() { // the line's room either side in the tabs' box, how far they're scrolled, and where the second tab is along them
    var strip = $('#list-tabs')[0], box = strip.getBoundingClientRect(), line = $('#list-tabs .tab-line')[0], at, second = tabOf('L2')[0].getBoundingClientRect();
    if (line) at = line.getBoundingClientRect();
    else { var on = $('#list-tabs .tab.on')[0], r = on.getBoundingClientRect(), own = getComputedStyle(on, '::after'); at = { left: r.left + parseFloat(own.left), right: r.right - parseFloat(own.right) }; }
    return [Math.round(at.left - box.left), Math.round(box.right - at.right), Math.round(strip.scrollLeft), Math.round(second.left - box.left + strip.scrollLeft)];
  })()`;
  const middle = () => js(`(function() { // its tab's in the middle of the tabs, or they're scrolled as far as they go
    var strip = $('#list-tabs')[0], box = strip.getBoundingClientRect(), at = $('#list-tabs .tab.on')[0].getBoundingClientRect(), off = at.left + at.width / 2 - box.left - strip.clientWidth / 2;
    return Math.abs(off) <= 2 || (off < 0 && strip.scrollLeft <= 1) || (off > 0 && strip.scrollLeft >= strip.scrollWidth - strip.clientWidth - 1) || off;
  })()`);
  const before = await js(`[tabOf('L2')[0].getBoundingClientRect().right > $('#list-tabs')[0].getBoundingClientRect().right, $('#list-tabs')[0].scrollLeft]`);
  const there = await swipeFrames(-240, look);
  check('(the next tab goes past the end of the tabs, as they start)', before, [true, 0]);
  check('...swiping to it, the tabs scroll along under the line, which stays in sight, from the finger moving to it settling', [inSight(there.moved), there.moved[2] > 0,
    there.frames.length > 3 && [there.letGo, ...there.frames].every(inSight), inSight(there.settled), await onTab()], [true, true, true, true, ['L2', 'L2']]);
  // (to within a pixel: where a tab starts half a pixel along, as one after Today can, the tabs
  // scrolled a fraction of one round it either way)
  check('...the tabs don’t move along as it’s let go, though the counts change', Math.abs(there.letGo[3] - there.moved[3]) <= 1 || there.letGo[3] - there.moved[3], true);
  check('...and it ends with its tab in the middle: nothing moves once it’s chosen', [await middle(), stillAtEnd(there, 2) || there], [true, true]);
  const back = await swipeFrames(240, look);
  check('...and back, the same', [[back.moved, back.letGo, ...back.frames, back.settled].every(inSight), Math.abs(back.letGo[3] - back.moved[3]) <= 1, await onTab(), await middle(),
    stillAtEnd(back, 2) || back], [true, true, ['L1', 'L1'], true, true]);
  // A tab wider than the tabs: they go to its start, as when it's chosen (see scrollToTab)
  await js(`findList('L2').title = 'Presents to wrap before Christmas, and the cards to write for everyone'; chooseTab('L1'); $('#list-tabs')[0].scrollLeft = 0; true`);
  const wideFirst = await js(`tabOf('L2')[0].getBoundingClientRect().width > $('#list-tabs')[0].getBoundingClientRect().width`);
  const wide = await swipeFrames(-240, look);
  check('(a tab wider than the tabs)', wideFirst, true);
  check('...swiping to it, the tabs end at its start, and nothing moves once it’s chosen', [await onTab(), await js(`(function() {
    var strip = $('#list-tabs')[0];
    return Math.abs(tabOf('L2')[0].getBoundingClientRect().left - strip.getBoundingClientRect().left) <= 1 || strip.scrollLeft >= strip.scrollWidth - strip.clientWidth - 1;
  })()`), stillAtEnd(wide, 2) || wide], [['L2', 'L2'], true, true]);
}
await js(`findList('L1').title = titlesWere[0]; findList('L2').title = titlesWere[1]; $('#q2').parent().remove(); chooseTab('L1'); refreshRows(); true`);
const leftovers = () => js(`[$('#cards .card.peek').length, $('#cards .card').filter(function() { return this.style.transform; }).length, $('body').hasClass('swiping'),
  $('#list-tabs .tab-line, #list-tabs .going, #list-tabs .coming').length, $('#list-tabs').hasClass('sliding')]`);
{
  const [x, y] = await box(`$('#cards .card.current')[0]`);
  await touch('touchStart', x + 100, y);
  for (let i = 1; i <= 4; i++) await touch('touchMove', x + 100 - 50 * i, y);
  const swiping = await js(`$('body').hasClass('swiping')`);
  await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x - 100, y }, { x: x - 150, y }] }); // a second finger, on the list moved along
  await wait(30);
  await touch('touchEnd');
  await swipeSettled();
  check('a second finger mid-swipe takes it back, leaving nothing moved, beside it or sliding', [swiping, await onTab(), await leftovers()], [true, ['L1', 'L1'], [0, 0, false, 0, false]]);
}
await swipeAcross(-200);
check('...and the next swipe goes on as before', [await onTab(), await leftovers()], [['L2', 'L2'], [0, 0, false, 0, false]]);
await js(`chooseTab('L1'); true`);
{
  const fab = await box(`$('#fab')[0]`), count = () => js(`[cardFor('L1').find('.claire > li').length, cardFor('L2').find('.claire > li').length]`), was = await count();
  await js(`window.downs = []; window.noteDown = function() { downs.push($('body').hasClass('swiping')); }; addEventListener('pointerdown', noteDown, true); true`);
  const [x, y] = await box(`$('#cards .card.current')[0]`);
  await touch('touchStart', x + 100, y);
  for (let i = 1; i <= 4; i++) await touch('touchMove', x + 100 - 50 * i, y);
  await touch('touchEnd');
  await tap(fab[0], fab[1]); // as it settles
  for (let i = 0; i < 40 && (await count())[1] === was[1]; i++) await wait(50);
  check('+ tapped as a swipe settles adds the task to the list swiped to', [await js(`[downs, $('#fab').is(':visible')]`), await onTab(), await count()], [[[false, true], true], ['L2', 'L2'], [was[0], was[1] + 1]]);
  await js(`removeEventListener('pointerdown', noteDown, true); taskPage.close(); true`);
  for (let i = 0; i < 40 && await js('taskPage.shown()'); i++) await wait(50);
  await swipeSettled();
}
{
  await js(`chooseTab('L2'); window.scrollTo(0, 0); true`);
  await wait(100);
  const pears = `cardFor('L2').find('.claire > li').filter(function() { return $(this).children('.todo').val() === 'Pears'; }).children('input[type=checkbox]')[0]`;
  await js(`(${pears}).focus(); true`);
  const [x, y] = await box(pears);
  const onIt = await js(`document.elementFromPoint(${x}, ${y}) === (${pears}) && document.activeElement === (${pears})`);
  await touch('touchStart', x, y);
  for (let i = 1; i <= 4; i++) await touch('touchMove', x + 50 * i, y);
  await touch('touchEnd');
  await swipeSettled();
  check('a swipe that starts on a task’s tick box, focused, still goes to the other list', [onIt, await onTab(), await leftovers()], [true, ['L1', 'L1'], [0, 0, false, 0, false]]);
}
await js(`cardFor('L1').find('.done').show(); true`);
check('on a phone, Completed is in a box of its own under the list, with its arrow on the right', await js(`(function() {
  var card = cardFor('L1'), top = card.find('.card-top')[0].getBoundingClientRect(), done = card.find('.done')[0].getBoundingClientRect(), toggle = card.find('.done-toggle')[0];
  return [Math.round(done.top - top.bottom), getComputedStyle(card[0]).backgroundColor, getComputedStyle(card.find('.done')[0]).backgroundColor === getComputedStyle(card.find('.card-top')[0]).backgroundColor,
    getComputedStyle(toggle).flexDirection];
})()`), [8, 'rgba(0, 0, 0, 0)', true, 'row-reverse']);
await js(`cardFor('L2').find('.claire').empty().append(keptL2); refreshRows(); true`);

// ---- Assigning a task in a shared list to one of its people (see assignTask), and
// Assigned to me: on a phone a tab before the lists, on a computer a button above them
await js(`window.wasShared = { isShared: shared.isShared, who: shared.who, people: shared.people, me: shared.me, assign: shared.assign };
  window.FOLK = [{ user: 'me', name: 'Alex Morgan', email: 'alex@example.com', type: 'user' }, { user: 'u2', name: 'Sam Morgan', email: 'sam@example.com', type: 'user' },
    { user: '', name: '', email: 'pat@example.com', type: 'user', pending: true }];
  shared.isShared = function(l) { return l === 'L2'; };
  shared.who = function(l, u) { return l === 'L2' ? FOLK.filter(function(p) { return p.user && p.user === u; })[0] || null : null; };
  shared.people = function(l, done) { setTimeout(function() { done(FOLK); }, 0); };
  shared.me = function() { return 'me'; };
  window.assigned = []; window.assignFails = 0;
  shared.assign = function(l, t, u, done, failed) { assigned.push(l + ' ' + t + ' ' + u); setTimeout(function() { if (assignFails) failed(assignFails); else done(); }, 0); };
  findList('L2').shared = true;
  window.keptL2 = cardFor('L2').find('.claire').children().detach(); cardFor('L2')[0].loaded = true;
  [['Pears', 'p1', 'u2'], ['Plums', 'p2', 'me'], ['Figs', 'p3', null]].forEach(function(t) { cardFor('L2').find('.claire').append(taskRow({ id: t[1], title: t[0], status: 'needsAction', assignee: t[2] }, cardFor('L2'))); });
  chooseTab('L1'); true`);
const who = () => js(`cardFor('L2').find('.claire > li').map(function() { return $(this).children('.todo').val() + ':' + $(this).find('.who > span:not(.face)').text(); }).get()`); // the name, not the face's letter
check('in a shared list, who a task is for shows under it: their name, or You', await who(), ['Pears:Sam', 'Plums:You', 'Figs:']);
check('...and on a phone, Assigned to me is a tab before the lists, after Today, saying how many are yours', await js(`[$('#list-tabs .assigned-tab').text(), $('#list-tabs .assigned-tab').prev().hasClass('today-tab'), $('#list-tabs .assigned-tab').next().attr('data-list')]`),
  ['Assigned to me1, 1 open', true, 'L1']);
await js(`$('#p3').parent().find('.pick-person').click(); true`);
await wait(50);
check('Assign lists the people who’ve joined the list', await js(`[$('#p3').parent().find('.assign').hasClass('menu-open'), $('#p3').parent().find('.pick-person').attr('aria-expanded'),
  $('#p3').parent().find('.people-menu button').map(function() { return $(this).text(); }).get()]`), [true, 'true', ['AAlex Morgan (you)', 'SSam Morgan']]);
await js(`$('#p3').parent().find('[data-person=u2]').click(); true`);
await wait(50);
check('choosing Sam gives it to Sam, on the server too', [await js('assigned'), (await who())[2], await js(`$('#p3').parent().find('.assign').hasClass('menu-open')`),
  await js(`$('#p3').parent().find('.pick-person').text()`)], [['L2 p3 u2'], 'Figs:Sam', false, 'SSam']);
await js(`$('#p3').parent().find('.clear-person').click(); true`);
await wait(50);
check('...and the cross gives it to no one', [await js('assigned.slice(-1)'), (await who())[2], await js(`$('#p3').parent().find('.pick-person').text()`)], [['L2 p3 null'], 'Figs:', 'Assign']);
await js(`assignFails = 500; $('#p3').parent().find('.pick-person').click(); true`);
await wait(50);
await js(`$('#p3').parent().find('[data-person=me]').click(); true`);
await wait(50);
check('if the server can’t be told, it goes back, and says so', [(await who())[2], await js(`$('#message span').text().indexOf('Could not assign “Figs”') === 0`)], ['Figs:', true]);
await js(`assignFails = 409; hideMessage(); assignTask($('#p3'), 'me'); true`);
await wait(50);
check('...and a task the server doesn’t know yet waits', [(await who())[2], await js(`$('#message span').text()`)], ['Figs:', 'Could not assign it yet. Try again in a moment.']);
await js(`assignFails = 0; hideMessage(); showAssignee('L2', 'p1', 'me'); true`);
check('someone else gives you one: shown at once, and counted', [(await who())[0], await js(`$('#list-tabs .assigned-tab').find('.tab-count').text()`)], ['Pears:You', '2, 2 open']);
await js(`$('#list-tabs .assigned-tab').click(); true`);
await wait(100);
const view = () => js(`[$('body').hasClass('assigned-view'), $('#cards .card:visible').map(function() { return this.list; }).get(), $('#cards .claire > li:visible .todo').map(function() { return this.value; }).get(), $('#list-tabs .tab.on').text()]`);
check('Assigned to me shows only your tasks, under their list', await view(), [true, ['L2'], ['Pears', 'Plums'], 'Assigned to me']);
check('...without adding or Completed', await js(`[cardFor('L2').find('.new-task').is(':visible'), cardFor('L2').find('.done').is(':visible'), $('#fab').is(':visible')]`), [false, false, false]);
await js(`$('#list-tabs .tab[data-list=L1]').click(); true`);
await wait(100);
check('a list’s tab leaves it', await view(), [false, ['L1'], await js(`cardFor('L1').find('.claire > li:visible .todo').map(function() { return this.value; }).get()`), await js(`findList('L1').title`)]);
// Swiping: Assigned to me is the first page, before the lists, as Starred is in Google's app.
// While it comes in, it shows what it will: a copy, which the page's own code doesn't find
// among its tasks (see pageCopy).
{
  await js(`cardFor('L1').find('.claire').append(taskRow({ id: 'a1', title: 'Apples', status: 'needsAction' }, cardFor('L1'))); chooseTab('L1'); window.scrollTo(0, 0); true`);
  const copied = `(function() {
    var copy = $('#cards .page-copy')[0], root = copy && copy.shadowRoot;
    if (!root) return 'no copy';
    var shown = function(sel) { return $(root).find(sel).filter(function() { return this.getClientRects().length; }); };
    return [shown('.claire > li > .todo').map(function() { return this.value; }).get(), shown('.list-title').map(function() { return this.value; }).get(), $('.todo').length];
  })()`;
  const tasksThen = await js(`$('.todo').length`), l1 = await js(`[findList('L1').title, cardFor('L1').find('.claire > li > .todo').map(function() { return this.value; }).get()]`);
  const intoIt = await swipeAcross(200, 0, { during: `[${copied}, $('#list-tabs .assigned-tab').hasClass('coming')]` });
  check('from the first list, swiping right goes to Assigned to me, and says so', [await view(), await js(`$('#announce').text()`)], [[true, ['L2'], ['Pears', 'Plums'], 'Assigned to me'], 'Assigned to me']);
  check('...which comes in showing your tasks, under their list, its tab taking the colour', intoIt, [[['Pears', 'Plums'], [await js(`findList('L2').title`)], tasksThen], true]);
  check('...and the copy’s gone once it’s there, with nothing left moved', await js(`[$('#cards .page-copy').length, $('body').hasClass('swiping'), $('#cards .card, #none-assigned').filter(function() { return this.style.transform; }).length]`), [0, false, 0]);
  check('...where a list with none of yours, hidden between two with some, doesn’t take away the room between them, as it can’t in the copy', await js(`(function() {
    var made = $('<div class="card in-view"></div><div class="card"></div><div class="card in-view"></div>').appendTo('#cards'), room = getComputedStyle(made[2]).marginTop;
    made.remove();
    return room;
  })()`), '16px');
  check('...and the counts are as when it’s chosen: Assigned to me’s goes, the list left gets one', await js(`$('#list-tabs .tab').filter('.assigned-tab, [data-list]').map(function() { var c = $(this).find('.tab-count'); return c.is(':visible') ? c.children().first().text() : '-'; }).get()`),
    ['-', ...await js(`[findList('L1').count, findList('L2').count].map(function(n) { return n ? String(n) : '-'; })`)]);
  await swipeAcross(200);
  check('...and before it, Today', [await js('todayView()'), await js(`$('#list-tabs .tab.on').hasClass('today-tab')`)], [true, true]);
  await js(`viewAssigned(true); true`);
  await wait(100);
  const outOf = await swipeAcross(-200, 0, { during: `[${copied}, tabOf('L1').hasClass('coming')]` });
  check('from Assigned to me, swiping left goes to the first list, which comes in as it will be', [outOf, await view()],
    [[[l1[1], [l1[0]], tasksThen], true], [false, ['L1'], l1[1], l1[0]]]);
  check('...and nothing’s left of the copy', await js(`[$('#cards .page-copy').length, $('body').hasClass('swiping')]`), [0, false]);
  // Under its last task, down to the bottom of the screen, is the page too, as in Google's
  // app: a swipe there goes to another list, and a page that fits still doesn't scroll
  await swipeAcross(200);
  const under = await js(`(function() {
    var last = pageNow().last()[0].getBoundingClientRect().bottom, y = Math.round((last + innerHeight) / 2), hit = document.elementFromPoint(195, y);
    return [y, y > last + 40, $(hit).closest('#cards .card, #none-assigned').length, $(hit).is('body > main, #cards'),
      Math.round($('body > main')[0].getBoundingClientRect().bottom) >= innerHeight, document.documentElement.scrollHeight <= innerHeight];
  })()`);
  check('on Assigned to me, the page goes on under its tasks, to the bottom of the screen, and doesn’t scroll', [(await view())[0], ...under.slice(1)], [true, true, 0, true, true, true]);
  await swipeAcross(-200, 0, { at: under[0] });
  check('...and a swipe under its tasks goes to the first list', [await view(), await js(`$('body').hasClass('swiping')`)], [[false, ['L1'], l1[1], l1[0]], false]);
  // + tapped as it settles on Assigned to me, which has none: the tap goes with it, rather
  // than on to whatever was under it
  const fab = await box(`$('#fab')[0]`);
  await js(`window.downs = []; window.clicks = 0; window.noteDown = function() { downs.push($('body').hasClass('swiping')); }; window.noteClick = function() { clicks++; };
    addEventListener('pointerdown', noteDown, true); addEventListener('click', noteClick); true`);
  const [x, y] = await box(`$('#cards .card.current')[0]`);
  await touch('touchStart', x - 100, y);
  for (let i = 1; i <= 4; i++) await touch('touchMove', x - 100 + 50 * i, y);
  await touch('touchEnd');
  await tap(fab[0], fab[1]); // as it settles
  check('+ tapped as a swipe settles on Assigned to me, which hasn’t one, does nothing there', [await js(`[downs, clicks, taskPage.shown(), $('#fab').is(':visible')]`), (await view())[0]],
    [[[false, true], 0, false, false], true]);
  await js(`removeEventListener('pointerdown', noteDown, true); removeEventListener('click', noteClick); chooseTab('L1'); true`);
  await js(`$('#a1').parent().remove(); refreshRows(); true`);
}
await cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
await cdp('Emulation.clearDeviceMetricsOverride');
await wait(100);
check('on a computer, Assigned to me is above the lists, with how many, said as on a phone', await js(`[$('#assigned-view').is(':visible'), $('#assigned-view').text()]`), [true, 'Assigned to me2, 2 open']);
await js(`$('#assigned-view').click(); true`);
check('...and shows only yours', [await view(), await js(`$('#assigned-view').attr('aria-pressed')`)], [[true, ['L2'], ['Pears', 'Plums'], 'Assigned to me'], 'true']);
await js(`$('#assigned-view').click(); true`);
check('...until it’s clicked again', [(await view())[0], (await view())[1].length > 1], [false, true]);
// In Assigned to me, the others' tasks are hidden: the keys pass over them, as over those a
// search hides, and nothing joins or moves past them unseen (see showAssigned)
{
  const titles = () => js(`cardFor('L2').find('.claire > li > .todo').map(function() { return this.value; }).get()`);
  const said = () => js(`$('#message').is(':visible') ? $('#message span').text() : ''`);
  const soon = async expr => { for (let i = 0; i < 60; i++) { if (await js(`!!(${expr})`)) return true; await wait(50); } return false; };
  await js(`hideMessage(); [['Dates', 'p4', 'u2'], ['Limes', 'p5', 'me']].forEach(function(t) {
    cardFor('L2').find('.claire').append(taskRow({ id: t[1], title: t[0], status: 'needsAction', assignee: t[2], due: '${dayIso(0)}' }, cardFor('L2')));
  }); viewAssigned(true); true`);
  check('(Assigned to me, with others’ tasks between yours)', [(await view())[2], await titles()], [['Pears', 'Plums', 'Limes'], ['Pears', 'Plums', 'Figs', 'Dates', 'Limes']]);
  await js(`$('#p5').setCursorPosition(0); true`);
  await key('ArrowUp');
  check('Up passes over the tasks it hides', await js(`document.activeElement.value`), 'Plums');
  await key('ArrowDown');
  check('...and so does Down', await js(`document.activeElement.value`), 'Limes');
  await key('Backspace');
  check('Backspace at the start of a task doesn’t join it to one hidden above it, which would delete it, and says why', [await titles(), await said()],
    [['Pears', 'Plums', 'Figs', 'Dates', 'Limes'], 'Leave Assigned to me to join tasks.']);
  await js(`hideMessage(); $('#p2').setCursorPosition(5); true`);
  await key('Delete');
  check('...nor Delete at the end one below', [await titles(), await said()], [['Pears', 'Plums', 'Figs', 'Dates', 'Limes'], 'Leave Assigned to me to join tasks.']);
  await js(`hideMessage(); $('#p5').setCursorPosition(0); true`);
  await key('Tab');
  check('Tab doesn’t indent one under a hidden task: it moves on, as nothing can be indented there', [await js(`$('#p5').parent().hasClass('subtask')`), await said(), await js(`document.activeElement !== $('#p5')[0]`)], [false, '', true]);
  await js(`$('#p5').setCursorPosition(0); true`);
  await key('ArrowUp', ['alt']);
  check('...and Alt+Up doesn’t move one past a hidden task, and says why', [await titles(), await said()], [['Pears', 'Plums', 'Figs', 'Dates', 'Limes'], 'Leave Assigned to me to move or indent tasks.']);
  await js(`hideMessage(); $('#p5').setCursorPosition(5); true`);
  await key('Enter');
  check('Enter makes a task under it, shown while it’s there', await js(`[document.activeElement.value, $(document.activeElement).parent().is(':visible'), $(document.activeElement).parent().prev().children('.todo').val()]`), ['', true, 'Limes']);
  await key('Backspace');
  check('...and Backspace on it, blank, goes back to the one above', [await js(`document.activeElement.value`), await titles()], ['Limes', ['Pears', 'Plums', 'Figs', 'Dates', 'Limes']]);

  // Sorted by date, a day's heading is on its first task, which may be hidden: no headings
  // there, and each task's date under it instead
  await js(`document.activeElement.blur(); sorts.L2 = 'date'; sortRows(cardFor('L2'), true); refreshRows(); true`);
  check('in a list sorted by date, no day headings, as one may be over a hidden task, and each task’s date under it',
    await js(`[$('#p4').parent().attr('data-group'), $('#p1').parent().attr('data-group'), getComputedStyle($('#p1').parent()[0], ':before').content, $('#p5').parent().find('.when').is(':visible'), $('#p5').parent().find('.when').text()]`),
    ['Today', 'No date', 'none', true, 'Today']);
  await js(`delete sorts.L2; sortRows(cardFor('L2'), true); ['p1', 'p2', 'p3', 'p4', 'p5'].forEach(function(id) { $('#' + id).parent().appendTo(cardFor('L2').find('.claire')); }); refreshRows(); true`);

  // Searching in it: what it hides doesn't match
  await js(`$('#search input').val('figs'); applySearch(true); true`);
  await wait(100);
  check('searching for one of the tasks it hides: no matches, and it says so', await js(`[cardFor('L2').find('.no-matches').is(':visible'), $('#announce').text()]`), [true, 'No matching tasks']);
  await js(`$('#search input').val('limes'); applySearch(true); true`);
  await wait(100);
  check('...and one of yours: one', await js(`[cardFor('L2').find('.no-matches').is(':visible'), $('#announce').text(), $('#cards .claire > li:visible .todo').map(function() { return this.value; }).get()]`), [false, '1 task matches', ['Limes']]);
  await js(`$('#search input').val(''); applySearch(); true`);

  // Giving away the task being edited, or open on its page: it stays until it's left
  await js(`$('#p2').setCursorPosition(5); $('#p2').parent().find('.clear-person').click(); true`);
  await wait(150);
  check('unassigning yourself from the task being edited leaves it there, focused, saying it’s no longer yours', await js(`[$('#p2').parent().is(':visible'), document.activeElement === $('#p2')[0], $('#announce').text()]`), [true, true, 'No longer assigned to you']);
  await js(`document.activeElement.blur(); refreshRows(); true`);
  check('...until it’s left', (await view())[2], ['Pears', 'Limes']);
  await js(`taskPage.open($('#p5').parent()); true`);
  await soon(`$('li.on-page').length`);
  await js(`$('#p5').parent().find('.pick-person').click(); true`);
  await soon(`$('#p5').parent().find('[data-person=u2]').length`);
  await js(`$('#p5').parent().find('[data-person=u2]').click(); true`);
  await wait(150);
  check('...and giving the task open on its page to someone else leaves the page open', await js(`[$('#p5').parent().hasClass('on-page'), $('#p5').parent().is(':visible'), $('body').hasClass('task-open'), $('#announce').text()]`),
    [true, true, true, 'No longer assigned to you']);
  await js(`taskPage.close(); true`);
  check('...until it’s closed', [await soon(`!$('li.on-page').length && !$('body').hasClass('task-open')`), (await view())[2]], [true, ['Pears']]);
  // ...even when the list's loaded again meanwhile, and it's the only one shown there
  await js(`window.fetchWas = fetchAll; window.tokenWas = auth.token; auth.token = function() { return 'fake'; };
    window.l2Tasks = [['Pears', 'p1'], ['Plums', 'p2'], ['Figs', 'p3'], ['Dates', 'p4', 'u2'], ['Limes', 'p5', 'u2']].map(function(t, i) { return { id: t[1], title: t[0], status: 'needsAction', assignee: t[2] || null, position: String(i + 1) }; });
    fetchAll = function(list, query, done) { setTimeout(function() { done(list === 'L2' && /showCompleted=false/.test(query) ? l2Tasks : []); }, 0); };
    $('#p1').setCursorPosition(5); $('#p1').parent().find('.clear-person').click(); true`);
  await wait(150);
  await js(`reload(cardFor('L2')); true`);
  await wait(150);
  check('...and if the list’s loaded again meanwhile, with nothing else of yours in it, it stays, with the caret', await js(`[document.activeElement === $('#p1')[0], $('#p1').parent().is(':visible'), (showAssigned(), $('#p1').parent().is(':visible'))]`), [true, true, true]);
  await js(`document.activeElement.blur(); taskPage.open($('#p1').parent()); true`);
  await soon(`$('li.on-page').length`);
  await js(`reload(cardFor('L2')); true`);
  await wait(150);
  check('...and so does its page', await js(`[$('#p1').parent().hasClass('on-page'), $('#p1').parent().is(':visible')]`), [true, true]);
  await js(`taskPage.close(); true`);
  await soon(`!$('li.on-page').length && !$('body').hasClass('task-open')`);
  await js(`fetchAll = fetchWas; auth.token = tokenWas; showAssignee('L2', 'p1', 'me'); true`);
  check('(Pears is yours again)', [(await view())[2], await titles()], [['Pears'], ['Pears', 'Plums', 'Figs', 'Dates', 'Limes']]);

  // A ticked task of yours goes, and so does the one it's under, if that isn't yours
  await js(`$('#p3').parent().after(taskRow({ id: 'p6', title: 'Seeds', parent: 'p3', status: 'needsAction', assignee: 'me' }, cardFor('L2'))); refreshRows(); true`);
  check('a subtask of yours shows with the task it’s under', (await view())[2], ['Pears', 'Figs', 'Seeds']);
  await js(`$('#p6').addClass('checked'); refreshRows(); true`);
  check('...and once it’s ticked, neither does', (await view())[2], ['Pears']);
  await js(`$('#p6').parent().remove(); refreshRows(); true`);

  // A task made there is yours, as one made in Google's Starred view is starred: at once,
  // and on the server once it has the task, asked again until then (see giveToYou)
  const made = title => `$('.claire .todo').filter(function() { return this.value === '${title}'; })`;
  await js(`server.push({ id: 'p1' }, { id: 'p2' }, { id: 'p3' }, { id: 'p4' }, { id: 'p5' }); serverErrors = [];
    window.assignAsBefore = shared.assign; window.triesWere = FOR_YOU_TRIES; FOR_YOU_TRIES = [20, 20, 20];
    window.refusals = 2; assigned = [];
    shared.assign = function(l, t, u, done, failed) { assigned.push(l + ' ' + t + ' ' + u); setTimeout(function() { if (refusals-- > 0) failed(409); else done(); }, 0); };
    $('#p1').setCursorPosition(5); true`);
  await key('Enter');
  await cdp('Input.insertText', { text: 'Kiwis' });
  check('a task made in Assigned to me is yours at once, as one made in Google’s Starred view is starred', await js(`[document.activeElement.value, $(document.activeElement).parent().find('.who > span:not(.face)').text(), $(document.activeElement).parent().hasClass('mine')]`), ['Kiwis', 'You', true]);
  await js(`document.activeElement.blur(); true`);
  await soon(`assigned.length >= 3 && !Object.keys(forYou).length`);
  check('...and once Google’s made it, it’s given to you on the server, asked again while the server doesn’t have it yet', await js(`(function() { var id = ${made('Kiwis')}.attr('id'); return [!!id, assigned.join(), ${made('Kiwis')}.parent().find('.who > span:not(.face)').text(), serverErrors]; })()`),
    [true, await js(`['L2', ${made('Kiwis')}.attr('id'), 'me'].join(' ')`).then(a => [a, a, a].join()), 'You', []]);
  check('...so it stays when it’s left', await js(`(refreshRows(), ${made('Kiwis')}.parent().is(':visible'))`), true);
  await js(`refusals = 99; assigned = []; $('#p1').setCursorPosition(5); true`);
  await key('Enter');
  await cdp('Input.insertText', { text: 'Grapes' });
  await js(`document.activeElement.blur(); true`);
  await soon(`assigned.length >= 3 && !Object.keys(forYou).length`);
  check('if the server never has it, it’s no longer yours, and it says so, quietly', await js(`[$('#message').is(':visible') ? $('#message span').text() : '', ${made('Grapes')}.parent().find('.who > span:not(.face)').text(), ${made('Grapes')}.parent().hasClass('mine'), assigned.length]`),
    ['Couldn’t assign “Grapes” to you.', '', false, 3]);
  check('...but it stays in the view until that’s left', await js(`(refreshRows(), ${made('Grapes')}.parent().is(':visible'))`), true);
  await js(`viewAssigned(false); viewAssigned(true); true`);
  check('...and not after', (await view())[2], ['Pears', 'Kiwis']);
  // Deleted while it's being given to you, and the delete undone: it's still given to you
  await js(`hideMessage(); refusals = 99; assigned = []; FOR_YOU_TRIES = [150, 150, 150, 150, 150, 150]; $('#p1').setCursorPosition(5); true`);
  await key('Enter');
  await cdp('Input.insertText', { text: 'Melons' });
  await js(`document.activeElement.blur(); true`);
  await soon(`${made('Melons')}.attr('id') && assigned.length >= 1`);
  await js(`removeRow(${made('Melons')}); true`);
  await wait(400); // tries come round meanwhile
  await js(`refusals = 0; $('#message button').click(); true`);
  await soon(`!Object.keys(forYou).length`);
  check('a task deleted while it’s being given to you, and the delete undone, is still given to you', await js(`[${made('Melons')}.parent().is(':visible'), ${made('Melons')}.parent().find('.who > span:not(.face)').text(), assigned.slice(-1)[0] === 'L2 ' + ${made('Melons')}.attr('id') + ' me', $('#message').is(':visible') && /Couldn/.test($('#message span').text())]`),
    [true, 'You', true, false]);
  // Given to someone else before the server had it: theirs it stays, and nobody's told it failed
  await js(`hideMessage(); assigned = []; window.freeAsked = []; FOR_YOU_TRIES = [20, 20, 20, 20];
    shared.assign = function(l, t, u, done, failed, ifFree) { assigned.push(l + ' ' + t + ' ' + u); freeAsked.push(!!ifFree); setTimeout(function() { if (assigned.length < 2) failed(409); else failed(412, 'u2'); }, 0); };
    $('#p1').setCursorPosition(5); true`);
  await key('Enter');
  await cdp('Input.insertText', { text: 'Cherries' });
  await js(`document.activeElement.blur(); true`);
  await soon(`assigned.length >= 2 && !Object.keys(forYou).length`);
  await wait(150); // no more tries come
  check('a task given to someone else before the server had it stays theirs: it’s asked for only if it’s still no one’s', await js(`[assigned.length, freeAsked, ${made('Cherries')}.parent().find('.who > span:not(.face)').text(), ${made('Cherries')}.parent().hasClass('mine'), $('#message').is(':visible') && /Couldn/.test($('#message span').text())]`),
    [2, [true, true], 'Sam', false, false]);
  check('...and it stays in the view until that’s left', await js(`(refreshRows(), ${made('Cherries')}.parent().is(':visible'))`), true);
  // ...and so if the page hears of it another way first (Realtime, a reload)
  await js(`hideMessage(); assigned = []; FOR_YOU_TRIES = [60, 60, 60, 60, 60, 60];
    shared.assign = function(l, t, u, done, failed) { assigned.push(t); setTimeout(function() { failed(409); }, 0); };
    $('#p1').setCursorPosition(5); true`);
  await key('Enter');
  await cdp('Input.insertText', { text: 'Damsons' });
  await js(`document.activeElement.blur(); true`);
  await soon(`${made('Damsons')}.attr('id') && assigned.length >= 1`);
  await js(`showAssignee('L2', ${made('Damsons')}.attr('id'), 'u2'); true`);
  await soon(`!Object.keys(forYou).length`);
  await js(`window.triedThen = assigned.length; true`);
  await wait(200); // no more tries come
  check('...and so it does if the page hears of it another way first: no more asking, and it stays in the view', await js(`[assigned.length === triedThen, ${made('Damsons')}.parent().find('.who > span:not(.face)').text(), (refreshRows(), ${made('Damsons')}.parent().is(':visible')), $('#message').is(':visible') && /Couldn/.test($('#message span').text())]`),
    [true, 'Sam', true, false]);
  // A try never answered (dropped, as the server's session was made again) counts as a no,
  // so it doesn't stay "being given to you" for good
  await js(`hideMessage(); assigned = []; window.waitWas = FOR_YOU_WAIT; FOR_YOU_TRIES = [20, 20, 20]; FOR_YOU_WAIT = 150;
    shared.assign = function(l, t, u, done, failed) { assigned.push(t); if (assigned.length > 1) setTimeout(done, 0); }; // the first never answers
    $('#p1').setCursorPosition(5); true`);
  await key('Enter');
  await cdp('Input.insertText', { text: 'Quinces' });
  await js(`document.activeElement.blur(); true`);
  await soon(`assigned.length >= 2 && !Object.keys(forYou).length`);
  check('a try that’s never answered counts as a no after a while, and the next gives it to you', await js(`[assigned.length, ${made('Quinces')}.parent().find('.who > span:not(.face)').text(), $('#message').is(':visible') && /Couldn/.test($('#message span').text())]`),
    [2, 'You', false]);
  await js(`hideMessage(); shared.assign = assignAsBefore; FOR_YOU_TRIES = triesWere; FOR_YOU_WAIT = waitWas; ${made('Kiwis')}.add(${made('Grapes')}).add(${made('Melons')}).add(${made('Cherries')}).add(${made('Damsons')}).add(${made('Quinces')}).parent().remove(); refreshRows(); true`);

  // None of yours: said once it's known
  await js(`window.startedWas = shared.started; window.knownWas = cardFor('L2')[0].assigneesKnown; showAssignee('L2', 'p1', null); true`);
  await wait(100);
  check('someone else taking one of yours says so', [await js(`$('#announce').text()`), (await view())[2]], ['“Pears” is no longer assigned to you', []]);
  const none = () => js(`[$('#none-assigned').is(':visible'), $('#none-assigned').text()]`);
  await js(`shared.started = function() { return false; }; cardFor('L2')[0].assigneesKnown = false; showAssigned(); true`);
  check('with none of yours, nothing’s said before the server’s said who the tasks are for', await none(), [false, '']);
  await js(`shared.started = function() { return true; }; showAssigned(); true`);
  check('...nor before a shared list is shown with them', await none(), [false, '']);
  await js(`cardFor('L2')[0].assigneesKnown = true; showAssigned(); true`);
  check('...and then it says there are none', await none(), [true, 'No tasks in your shared lists are assigned to you.']);
  await js(`keptShown = Date.now(); showAssigned(); true`);
  check('without a connection, it says it needs one', await none(), [true, 'Assigned to me needs a connection.']);
  await js(`keptShown = 0; shared.started = startedWas; cardFor('L2')[0].assigneesKnown = knownWas; $('#p4, #p5').parent().remove(); viewAssigned(false); true`);

  // The copy kept for want of a connection keeps who each task is for: Google doesn't say
  const keptWho = await js(`(function() {
    var was = [accountHere, localStorage.getItem('tabandtick-account')], out = [];
    accountHere = 'kept@example.com'; localStorage.setItem('tabandtick-account', JSON.stringify('kept@example.com'));
    var who = function() { return kept.of('L2').map(function(t) { return t.title + ':' + (t.assignee || ''); }); };
    kept.tasks('L2', [{ id: 'k1', title: 'Pears', status: 'needsAction', assignee: 'u2' }, { id: 'k2', title: 'Plums', status: 'needsAction', assignee: 'me' }]);
    kept.saw('PATCH', 'lists/L2/tasks/k1', { id: 'k1', title: 'Ripe pears', status: 'needsAction' });
    out.push(who());
    kept.tasks('L2', [{ id: 'k1', title: 'Ripe pears', status: 'needsAction' }, { id: 'k2', title: 'Plums', status: 'needsAction' }]);
    out.push(who());
    kept.tasks('L2', [{ id: 'k1', title: 'Ripe pears', status: 'needsAction', assignee: null }, { id: 'k2', title: 'Plums', status: 'needsAction', assignee: 'me' }]);
    out.push(who());
    kept.assign('L2', 'k2', 'u2');
    out.push(who());
    kept.forget('kept@example.com');
    accountHere = was[0];
    if (was[1] === null) localStorage.removeItem('tabandtick-account'); else localStorage.setItem('tabandtick-account', was[1]);
    return out;
  })()`);
  check('the copy kept for want of a connection keeps who a task in a shared list is for, after a change Google’s answer doesn’t say it for', keptWho[0], ['Ripe pears:u2', 'Plums:me']);
  check('...and after a load before the server’s said', keptWho[1], ['Ripe pears:u2', 'Plums:me']);
  check('...but not once the server says it’s for no one', keptWho[2], ['Ripe pears:', 'Plums:me']);
  check('...and someone else once it’s given to them here', keptWho[3], ['Ripe pears:', 'Plums:u2']);
}
await js(`cardFor('L2').find('.claire').empty().append(keptL2); delete findList('L2').shared; Object.assign(shared, wasShared); assignedView(false); showTabs(); refreshRows(); true`);
check('with no shared list, there’s no Assigned to me', await js(`[$('#assigned-view').is(':visible'), $('#list-tabs .assigned-tab').length]`), [false, 0]);

// ---- Today: every list's tasks with a date that aren't done, each under its list's name,
// under Overdue, Today, Tomorrow and Later. On a phone the first tab; on a computer, above
// the lists (see todayPage).
{
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await wait(300);
  await js(`window.keptToday = [cardFor('L1').find('.claire').children().detach(), cardFor('L2').find('.claire').children().detach()];
    [['Rent', 't1', -2], ['Milk', 't2', null], ['Party', 't3', null], ['Cake', 't4', 1, 't3'], ['Trip', 't5', 9]].forEach(function(t, i) {
      cardFor('L1').find('.claire').append(taskRow({ id: t[1], title: t[0], status: 'needsAction', position: String(i), parent: t[3], due: t[2] === null ? undefined : dayFrom(t[2]) + 'T00:00:00.000Z' }, cardFor('L1')));
    });
    [['Pay', 't6', 0], ['Plan', 't7', null]].forEach(function(t, i) {
      cardFor('L2').find('.claire').append(taskRow({ id: t[1], title: t[0], status: 'needsAction', position: String(i), due: t[2] === null ? undefined : dayFrom(t[2]) + 'T00:00:00.000Z' }, cardFor('L2')));
    });
    cardFor('L1').find('.done-list').append(taskRow({ id: 't8', title: 'Bins', status: 'completed', due: dayFrom(0) + 'T00:00:00.000Z', completed: new Date().toISOString() }, cardFor('L1')));
    setServer([{ id: 't1' }, { id: 't2' }, { id: 't3' }, { id: 't4', parent: 't3' }, { id: 't5' }, { id: 't6' }, { id: 't7' }]);
    chooseTab('L1'); refreshRows(); window.scrollTo(0, 0); true`);
  // Each card shown, with its tasks as they're seen, top to bottom, and the headings over them
  const seen = (root = 'document') => js(`$(${root}).find('#cards .card').filter(function() { return this.getClientRects().length; }).map(function() {
    var rows = $(this).find('.claire > li').filter(function() { return this.getClientRects().length; }).get().sort(function(a, b) { return a.getBoundingClientRect().top - b.getBoundingClientRect().top; });
    return this.list + ': ' + rows.map(function(li) { var h = getComputedStyle(li, '::before').content.replace(/^"|"$/g, ''); return (h && h !== 'none' ? '[' + h + '] ' : '') + ($(li).hasClass('subtask') ? '-' : '') + $(li).children('.todo').val(); }).join(' ');
  }).get()`);
  const all = ['L1: [Overdue] Rent [Tomorrow] Party -Cake [Later] Trip', 'L2: [Today] Pay'];
  check('on a phone, Today is the first tab, saying how many are due today or before', await js(`$('#list-tabs .tab').first().text()`), 'Today2, 2 open');
  await tap(...(await box(`$('#list-tabs .today-tab')[0]`)).slice(0, 2));
  await wait(200);
  check('Today shows every list’s tasks with a date, under its list’s name, by date under Overdue, Today, Tomorrow and Later; a task over a subtask with one; none done',
    [await seen(), await js(`[$('body').hasClass('today-view'), $('#list-tabs .tab.on').text(), localStorage.getItem('tabandtick-view')]`)], [all, [true, 'Today', 'today']]);
  check('...without adding or Completed', await js(`[cardFor('L1').find('.new-task').is(':visible'), cardFor('L1').find('.done').is(':visible'), $('#fab').is(':visible')]`), [false, false, false]);
  check('...and the tasks stay in their lists’ order meanwhile, so nothing moves back on leaving', await js(`cardFor('L1').find('.claire > li > .todo').map(function() { return this.value; }).get()`),
    ['Rent', 'Milk', 'Party', 'Cake', 'Trip']);
  await js(`focusRow('Rent')`);
  await key('ArrowDown');
  check('the keys go from task to task as they’re seen', await js('document.activeElement.value'), 'Party');
  await key('ArrowUp');
  check('...both ways', await js('document.activeElement.value'), 'Rent');
  await js(`document.activeElement.blur(); true`);
  await wait(50);
  check('Do today is in a task’s menu, but not one already due today', await js(`[$(${rowOf('Trip')}).find('[data-move=today]').css('display') !== 'none', $(${rowOf('Pay')}).find('[data-move=today]').css('display'), $(${rowOf('Trip')}).find('[data-move=today]').text()]`),
    [true, 'none', 'Do today']);
  await js(`$(${rowOf('Trip')}).find('[data-move=today]').click(); true`);
  await wait(50);
  check('...where it makes it due today, saying so, and Today puts it there', [await js(`$(${rowOf('Trip')}).find('.due').val()`), await js(`$('#message span').text()`), await seen()],
    [await js('dayFrom(0)'), 'Due Today.', ['L1: [Overdue] Rent [Today] Trip [Tomorrow] Party -Cake', 'L2: [Today] Pay']]);
  await js(`$('#message button').click(); true`);
  await wait(50);
  check('...and Undo puts its date back', [await js(`$(${rowOf('Trip')}).find('.due').val()`), await seen()], [await js('dayFrom(9)'), all]);
  // A date changed in Today: it stays put until it's left, as in a list sorted by date
  await js(`focusRow('Pay'); $(${rowOf('Pay')}).find('.due').val(dayFrom(3)).trigger('change'); refreshRows(); true`);
  check('a date changed there leaves the task where it is until it’s left', (await seen())[1], 'L2: [Today] Pay');
  await js(`document.activeElement.blur(); true`);
  await wait(100);
  check('...and then it goes where it belongs', (await seen())[1], 'L2: [Later] Pay');
  await js(`$(${rowOf('Pay')}).find('.due').val(dayFrom(0)).trigger('change'); refreshRows(); true`);
  await wait(50);
  // A task made in Today, with Enter: due today, under the one it was made after until it's left
  await js(`focusRow('Rent')`);
  await key('Enter');
  await cdp('Input.insertText', { text: 'Gas' });
  check('Enter there makes a task due today, under the one it was made after while it’s written', [(await seen())[0], await js(`$(document.activeElement).parent().find('.due').val()`)],
    ['L1: [Overdue] Rent Gas [Tomorrow] Party -Cake [Later] Trip', await js('dayFrom(0)')]);
  await js(`document.activeElement.blur(); true`);
  await wait(700); // Google's made it
  check('...and once it’s left, it goes under Today', [(await seen())[0], await js(`!!$(${rowOf('Gas')}).children('.todo').attr('id')`)], ['L1: [Overdue] Rent [Today] Gas [Tomorrow] Party -Cake [Later] Trip', true]);
  check('...and it’s counted', await js('todayOpen'), 3);
  // Tapped, a task opens on its page, as in a list, where its menu has Do today
  await js(`window.scrollTo(0, 0); true`);
  const [tx, ty] = await box(`$(${rowOf('Trip')}).children('.todo')[0]`);
  await tap(tx, ty);
  await wait(400);
  check('tapping a task there opens its page', await js(`[taskPage.shown(), $('li.on-page > .todo').val()]`), [true, 'Trip']);
  await tap(...(await box(`$('li.on-page > .more')[0]`)).slice(0, 2));
  await wait(200);
  check('...whose menu has Do today', await js(`$('li.on-page > .menu [data-move=today]').is(':visible')`), true);
  await tap(...(await box(`$('li.on-page > .menu [data-move=today]')[0]`)).slice(0, 2));
  await wait(200);
  check('...which makes it due today there too', [await js(`$('li.on-page .due').val()`), await js(`$('li.on-page .when').text()`)], [await js('dayFrom(0)'), 'Today']);
  await js(`taskPage.back(); true`);
  await wait(400);
  check('...and back in Today, it’s under Today', (await seen())[0], 'L1: [Overdue] Rent [Today] Gas Trip [Tomorrow] Party -Cake');
  await js(`$(${rowOf('Trip')}).find('.due').val(dayFrom(9)).trigger('change'); hideMessage(); refreshRows(); true`);
  await wait(50);
  // Swiping: Today is the first page; while it comes in, a copy shows it as it will be
  await js(`chooseTab('L1'); window.scrollTo(0, 0); true`);
  await wait(100);
  const copy = `(function() {
    var page = $('#cards .page-copy')[0], root = page && page.shadowRoot;
    if (!root) return 'no copy';
    return $(root).find('.card').filter(function() { return this.getClientRects().length; }).map(function() {
      var rows = $(this).find('.claire > li').filter(function() { return this.getClientRects().length; }).get().sort(function(a, b) { return a.getBoundingClientRect().top - b.getBoundingClientRect().top; });
      return rows.map(function(li) { var h = getComputedStyle(li, '::before').content.replace(/^"|"$/g, ''); return (h && h !== 'none' ? '[' + h + '] ' : '') + $(li).children('.todo').val(); }).join(' ');
    }).get();
  })()`;
  const into = await swipeAcross(200, 0, { during: copy });
  check('from the first list, swiping right goes to Today, which comes in as it will be', [into, await js('todayView()'), await js(`$('#announce').text()`)],
    [['[Overdue] Rent [Today] Gas [Tomorrow] Party Cake [Later] Trip', '[Today] Pay'], true, 'Today']);
  const back = await swipeAcross(-200, 0, { during: copy });
  check('...and from it, swiping left goes to the first list, in its own order', [back, await onTab(), await seen()],
    [['Rent Gas Milk Party Cake Trip'], ['L1', 'L1'], ['L1: Rent Gas Milk Party -Cake Trip']]);
  check('...with nothing left of Today’s order or headings', await js(`$('#cards .claire > li').filter(function() { return this.style.order || this.hasAttribute('data-today'); }).length`), 0);
  // On a computer: above the lists, with how many
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cdp('Emulation.clearDeviceMetricsOverride');
  await wait(100);
  check('on a computer, Today is above the lists, with how many', await js(`[$('#today-view').is(':visible'), $('#today-view').text(), $('#today-view').next().is('#assigned-view')]`), [true, 'Today3, 3 due', true]);
  await js(`$('#today-view').click(); true`);
  await wait(100);
  check('...and clicked, shows Today', [await seen(), await js(`$('#today-view').attr('aria-pressed')`)], [['L1: [Overdue] Rent [Today] Gas [Tomorrow] Party -Cake [Later] Trip', 'L2: [Today] Pay'], 'true']);
  await js(`$(${rowOf('Gas')}).find('[data-move=up]').click(); true`);
  check('...where tasks can’t be moved, saying why', await js(`$('#message span').text()`), 'Leave Today to move or indent tasks.');
  check('...and with no task with a date, it says so', await js(`(function() {
    var a = cardFor('L1').find('.claire').children().detach(), b = cardFor('L2').find('.claire').children().detach(), was = tasksLoaded;
    tasksLoaded = true;
    var none = todayPage().none;
    tasksLoaded = was;
    cardFor('L1').find('.claire').append(a); cardFor('L2').find('.claire').append(b);
    return none;
  })()`), 'No tasks have a date. Give one a date, in any list, and it’s here.');
  await js(`$('#today-view').click(); true`);
  check('...until it’s clicked again', [await js(`$('body').hasClass('today-view')`), await js(`localStorage.getItem('tabandtick-view')`)], [false, '']);
  await wait(300); // saved
  await js(`hideMessage(); cardFor('L1').find('.claire').empty(); cardFor('L2').find('.claire').empty(); $('#t8').parent().remove();
    cardFor('L1').find('.claire').append(keptToday[0]); cardFor('L2').find('.claire').append(keptToday[1]); chooseTab('L1'); refreshRows(); true`);
}
check('swiping between lists: no page errors', pageErrors, []);

// ---- On a phone, a tapped task opens on a page of its own, as in Google Tasks' app, and the
// phone's Back button closes it (see taskpage.js). Touch events, as a finger's.
{
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const family = [{ id: 'g1', title: 'Alpha', position: '1', notes: 'Some notes' }, { id: 'g2', title: 'Bravo', position: '2' },
    { id: 'g3', title: 'Sub one', parent: 'g2', position: '1' }, { id: 'g4', title: 'Sub two', parent: 'g2', position: '2' }, { id: 'g5', title: 'Charlie', position: '3' }];
  const until = async expr => { for (let i = 0; i < 80; i++) { if (await js(`!!(${expr})`)) return true; await wait(50); } return false; };
  // The task whose page is open, what's focused, and how many pages the history holds
  const pageNow = async () => { await until(`((history.state || {}).taskPage || 0) === $('li.on-page').length + ($('li.on-page.subtask').length && history.state && history.state.taskPage > 1 ? 1 : 0)`);
    return js(`[$('li.on-page > .todo').map(function() { return this.value; }).get().join('+'), document.activeElement.tagName, (history.state || {}).taskPage || 0]`); };
  const press = async sel => { // and the page has had its click, which can take a slow computer a moment
    await js(`window.pressed = false; document.addEventListener('click', function() { setTimeout(function() { pressed = true; }); }, { capture: true, once: true }); true`);
    await tap(...(await box(`$(${JSON.stringify(sel)}).filter(':visible')[0]`)).slice(0, 2));
    await until('pressed');
  };
  const goBack = async () => { await js(`history.back(); true`); await wait(150); };
  // A keyboard, as a phone tells the page of one: what's in view is shorter, and may have slid up
  const keyboard = async (height, slid) => { await js(`(function() {
    [['height', ${height}], ['offsetTop', ${slid}]].forEach(function(v) { if (${height}) Object.defineProperty(visualViewport, v[0], { configurable: true, get: function() { return v[1]; } }); else delete visualViewport[v[0]]; });
    visualViewport.dispatchEvent(new Event('resize'));
  })(); true`); };
  const begin = async (tasks = family) => { await js(`taskPage.close(); finishRemovals(); hideMessage(); chooseTab('L1'); cardFor('L2').find('.claire').empty(); window.scrollTo(0, 0); true`); await until('!busy() && !(history.state || {}).taskPage'); await reset(tasks); await js(`serverErrors = []; window.log = []; true`); };
  await begin();

  await tap(...await at('Alpha'));
  check('on a phone, tapping a task opens its page, without the keyboard', await pageNow(), ['Alpha', 'BODY', 1]);
  check('...over everything, with its list, details and Mark completed', [await js(`[[20, 20], [200, 130], [200, 400], [370, 600], [30, 830]].every(function(p) { return $(document.elementFromPoint(p[0], p[1])).closest('li.on-page').length; })`),
    await js(`$('.page-where select').val()`), await js(`$('.on-page .notes').val()`), await js(`$('.page-tick').text()`), await js(`$('#fab')[0] !== document.elementFromPoint(350, 800)`)], [true, 'L1', 'Some notes', 'Mark completed', true]);
  await goBack();
  check('the phone’s Back button closes it, to the list', await pageNow(), ['', 'BODY', 0]);
  check('holding a task can’t select text around it, but a title’s can be', await js(`[getComputedStyle($('#g1').parent()[0]).userSelect, getComputedStyle($('#g1')[0]).userSelect]`), ['none', 'text']);
  check('...with its row as it was', await js(`(function() { var li = $('#g1').parent(); return [li.attr('role') || null, li.find('.page-top, .page-bar').length, li.css('position'), $('body').hasClass('task-open'), $('li.selected').length]; })()`), [null, 0, 'relative', false, 0]);
  await tap(...await at('Alpha'));
  await press('.page-back');
  check('so does the arrow, and the history goes back with it', await pageNow(), ['', 'BODY', 0]);

  await tap(...await at('Alpha'));
  await press('.on-page > .todo');
  check('tapping the title there edits it', (await pageNow()).slice(0, 2), ['Alpha', 'TEXTAREA']);
  await js(`document.activeElement.setSelectionRange(5, 5); window.patched = []; window.sendWas = send; send = function(method, path, body) { if (method === 'PATCH') patched.push(path.split('/').pop() + ' ' + JSON.stringify(body)); return sendWas.apply(this, arguments); }; true`);
  await cdp('Input.insertText', { text: ' two' });
  await goBack();
  check('...and going back saves it', [await until(`patched.length`), await js('patched'), (await s()).order.split(' -')[0]], [true, ['g1 {"title":"Alpha two"}'], 'Alpha two Bravo']);
  await js(`patched = []; true`);
  await tap(...await at('Alpha two'));
  await press('.on-page [data-due="1"]');
  check('Tomorrow there sets the date, without the keyboard', [await js(`$('#g1').parent().find('.due').val() === dayFrom(1)`), await pageNow()], [true, ['Alpha two', 'BODY', 1]]);
  await press('.on-page .clear-due');
  check('...and the cross clears it, without it too', [await js(`$('#g1').parent().find('.due').val()`), await pageNow()], ['', ['Alpha two', 'BODY', 1]]);
  await js(`send = sendWas; true`);

  // Subtasks
  await begin();
  const subs = () => js(`$('.on-page .page-sub').map(function() { return ($(this).hasClass('done') ? 'x ' : '') + $(this).find('.title').text(); }).get()`);
  await tap(...await at('Bravo'));
  check('a task’s page has its subtasks', await subs(), ['Sub one', 'Sub two']);
  await press('.page-sub-open');
  check('tapping one opens its own page, over it', [await pageNow(), await js(`$('.page-where span').text()`), await js(`$('.page-add').is(':visible')`)], [['Sub one', 'BODY', 2], 'Subtask of Bravo', false]);
  await goBack();
  check('Back goes to the task, not the list', await pageNow(), ['Bravo', 'BODY', 1]);
  await press('.page-sub-tick');
  check('its circle ticks it there', [await subs(), await js(`$('#g3').hasClass('checked')`)], [['x Sub one', 'Sub two'], true]);
  await press('.page-add');
  await cdp('Input.insertText', { text: 'Sub three' });
  await key('Enter');
  await cdp('Input.insertText', { text: 'Sub four' });
  check('a list isn’t loaded again while a subtask’s being typed', await js(`reload(cardFor('L1'))`), false);
  await goBack();
  check('Add subtasks adds one with Enter, and another as it’s left', [await pageNow(), (await s()).order], [['', 'BODY', 0], 'Alpha Bravo -Sub one -Sub two -Sub three -Sub four Charlie']);
  await until('!busy()');
  check('...which Google has, under their task', [await js('serverErrors'), await js(`server.filter(function(t) { return t.parent === 'g2'; }).length`)], [[], 4]);

  // A subtask's deadline shows there, next to its date, as under it in the list: red once it's gone
  const deadlineIn = n => { const d = dayIso(n).slice(0, 10).split('-'); return { date: { year: +d[0], month: +d[1], day: +d[2] } }; };
  await begin(family.map(t => t.id === 'g3' ? { ...t, due: dayIso(1), deadline: deadlineIn(-1) } : t.id === 'g4' ? { ...t, deadline: deadlineIn(30) } : t));
  await tap(...await at('Bravo'));
  const subDates = () => js(`$('.on-page .page-sub').map(function() { var u = $(this).find('.sub-until'); return [[$(this).find('.title').text(), $(this).find('.sub-when').text(), u.text(), u.hasClass('overdue')]]; }).get()`);
  check('a subtask’s deadline shows on its task’s page, as in the list: red once it’s gone', await subDates(),
    [['Sub one', 'Tomorrow', 'Deadline: Yesterday', true], ['Sub two', '', await js(`'Deadline: ' + dayName(dayFrom(30))`), false]]);
  check('...in the list’s colours, next to its date', await js(`(function() {
    var sub = function(i) { return $('.on-page .page-sub').eq(i); }, look = function(el) { return el ? getComputedStyle(el).color + ' ' + getComputedStyle(el).fontWeight : 'none'; };
    var top = function(el) { return el ? Math.round(el.getBoundingClientRect().top) : null; };
    return [look(sub(0).find('.sub-until')[0]) === look($('#g3').parent().find('.until')[0]), look(sub(1).find('.sub-until')[0]) === look($('#g4').parent().find('.until')[0]),
      !!sub(0).find('.sub-until').length && top(sub(0).find('.sub-until')[0]) === top(sub(0).find('.sub-when')[0])];
  })()`), [true, true, true]);
  await press('.page-sub-tick');
  check('...and goes once it’s ticked, as its date does', (await subDates())[0], ['Sub one', '', '', false]);
  await goBack();

  await begin();
  await tap(...await at('Bravo'));
  await press('.page-add');
  for (let n = 1; n <= 9; n++) {
    await cdp('Input.insertText', { text: 'More ' + n });
    await key('Enter');
  }
  const inView = () => js(`(function() {
    var top = visualViewport.offsetTop, end = top + visualViewport.height, r = function(s) { return $(s)[0].getBoundingClientRect(); };
    return { page: r('li.on-page').top === top && r('li.on-page').bottom === end, back: r('.page-back').top >= top, field: r('.page-add').top > r('.page-top').bottom && r('.page-add').bottom <= Math.min(end, $('.page-bar').is(':visible') ? r('.page-bar').top : end), bar: $('.page-bar').is(':visible') && Math.round(r('.page-bar').bottom) === end };
  })()`);
  const all = { page: true, back: true, field: true, bar: true };
  check('(a page full of subtasks)', await inView(), all);
  await keyboard(500, 0);
  check('with the keyboard up, the page is what’s left: Back, what’s typed in and Mark completed all in view', await inView(), all);
  await keyboard(500, 240);
  check('...and if the phone slides it up, it follows', await inView(), all);
  await keyboard(220, 0);
  check('...without Mark completed if there’s little room', await inView(), { ...all, bar: false });
  await keyboard(0);
  check('and with the keyboard away, it’s whole again', [await js(`document.documentElement.className.indexOf('keys') >= 0`), await inView()], [false, { ...all, field: await js(`$('.page-add')[0].getBoundingClientRect().bottom <= $('.page-bar')[0].getBoundingClientRect().top`) }]);
  await js(`$('.page-add')[0].scrollIntoView({ block: 'nearest' }); true`);
  check('after a page full of them, the field for another is still in view', [(await subs()).length, await js(`[document.activeElement.className, document.activeElement.value, $('.page-add')[0].getBoundingClientRect().bottom <= $('.page-bar')[0].getBoundingClientRect().top, $('li.on-page')[0].scrollTop > 0]`)], [11, ['page-add', '', true, true]]);
  await goBack();
  await until('!busy()');

  // Enter still cuts a task in two, and Backspace joins two: the page goes along
  await begin();
  await tap(...await at('Alpha'));
  await press('.on-page > .todo');
  await js(`document.activeElement.setSelectionRange(2, 2); true`);
  await key('Enter');
  check('Enter cuts the title in two, and opens the new task', [await pageNow(), (await s()).order.split(' Bravo')[0]], [['pha', 'TEXTAREA', 1], 'Al pha']);
  await key('Backspace');
  check('Backspace joins them, and opens the one they’re in', [await pageNow(), (await s()).order.split(' Bravo')[0]], [['Alpha', 'TEXTAREA', 1], 'Alpha']);
  await js(`document.activeElement.setSelectionRange(5, 5); true`);
  await key('Enter');
  await goBack();
  await wait(100);
  check('a new one left blank goes', [await pageNow(), (await s()).order], [['', 'BODY', 0], 'Alpha Bravo -Sub one -Sub two Charlie']);
  await tap(...await at('Bravo'));
  await press('.on-page > .todo');
  await js(`document.activeElement.setSelectionRange(5, 5); true`);
  await key('Enter');
  await cdp('Input.insertText', { text: 'First' });
  check('on a task with subtasks it starts the first of them, over its page', [await pageNow(), (await s()).order], [['First', 'TEXTAREA', 2], 'Alpha Bravo -First -Sub one -Sub two Charlie']);
  await goBack();
  check('...and Back is its task', [await pageNow(), await subs()], [['Bravo', 'BODY', 1], ['First', 'Sub one', 'Sub two']]);

  // Mark completed, its list, and Delete
  await begin();
  await tap(...await at('Alpha'));
  await press('.page-tick');
  check('Mark completed goes back to the list, with it ticked', [await pageNow(), await until(`$('.done-list #g1').length`), await js(`$('#message').text()`)], [['', 'BODY', 0], true, 'Task completed. Undo']);
  await js(`hideMessage(); if (!cardFor('L1').find('.done').hasClass('open')) cardFor('L1').find('.done').addClass('open'); true`);
  await press('#g1 ~ .meta');
  check('a completed one opens too, with Mark uncompleted', [await pageNow(), await js(`$('.page-tick').text()`), await js(`$('.on-page .when').is(':visible')`)], [['Alpha', 'BODY', 1], 'Mark uncompleted', true]);
  await press('.page-tick');
  check('...which brings it back', [await until(`$('.claire #g1').length`), (await pageNow())[0]], [true, '']);
  await js(`cardFor('L1').find('.done').removeClass('open'); hideMessage(); sent = []; true`);
  await tap(...await at('Charlie'));
  await js(`$('.page-where select').val('L2').trigger('change'); true`);
  check('choosing another list moves it there, and goes back', [(await pageNow())[0], await until(`sent.length`), await js(`/g5\\/move\\?destinationTasklist=L2/.test(sent[0])`)], ['', true, true]);
  await until(`!$('.claire #g5').length`);
  await begin();
  await tap(...await at('Bravo'));
  await press('.on-page > .more');
  check('its menu has only what makes sense there', await js(`$('.on-page > .menu > button:visible').map(function() { return $(this).text(); }).get()`), ['Do today', 'Make subtask', 'Delete']);
  await press('.on-page [data-move=delete]');
  check('Delete goes back to the list, with no keyboard', [await pageNow(), (await s()).order, await js(`$('#message').text()`)], [['', 'BODY', 0], 'Alpha Charlie', 'Task and 2 subtasks deleted. Undo']);
  await js(`undoRemoval(); true`);
  check('...and Undo brings it back there', [(await pageNow())[0], (await s()).order], ['', 'Alpha Bravo -Sub one -Sub two Charlie']);

  // In a list you can only view, the page shows who a task is for, as an editor's does, but
  // it can't be changed there (see showWho)
  await begin();
  await js(`window.sharedWas = { isShared: shared.isShared, viewOnly: shared.viewOnly, who: shared.who, me: shared.me, people: shared.people };
    shared.isShared = shared.viewOnly = function(l) { return l === 'L2'; };
    shared.who = function(l, u) { return l === 'L2' && u === 'u2' ? { user: 'u2', name: 'Sam Morgan', email: 'sam@example.com', type: 'user' } : null; };
    shared.me = function() { return 'me'; };
    shared.people = function(l, done) { done([]); }; // were Assign to open
    cardFor('L2').addClass('view-only').find('.claire').append(taskRow({ id: 'v1', title: 'Sam’s task', status: 'needsAction', assignee: 'u2' }, cardFor('L2')),
      taskRow({ id: 'v2', title: 'Nobody’s task', status: 'needsAction' }, cardFor('L2')));
    chooseTab('L2'); window.scrollTo(0, 0); true`);
  const whoLine = () => js(`(function() {
    var li = $('li.on-page'), line = li.find('.assign-line'), chip = line.find('.pick-person');
    return [li.children('.todo').val(), line.is(':visible'), chip.find('.person-face .face').length, chip.find('.person-label').text(), chip.prop('disabled'), li.find('.clear-person').is(':visible'), chip.attr('aria-label')];
  })()`);
  await tap(...await at('Sam’s task'));
  check('in a list you can only view, a task’s page shows who it’s for, face and name, as an editor’s does, with no cross', await whoLine(),
    ['Sam’s task', true, 1, 'Sam', true, false, 'Assigned to Sam Morgan']);
  await tap(...(await box(`$('li.on-page .pick-person')[0]`)).slice(0, 2));
  await wait(100);
  check('...but it can’t be pressed to give it to someone else', await js(`[$('li.on-page .assign').hasClass('menu-open'), $('li.on-page .pick-person').attr('aria-expanded'), $('li.on-page > .todo').val()]`), [false, 'false', 'Sam’s task']);
  await goBack();
  await tap(...await at('Nobody’s task'));
  check('...and one that’s nobody’s shows no one', (await whoLine()).slice(0, 2), ['Nobody’s task', false]);
  await goBack();
  await js(`Object.assign(shared, sharedWas); cardFor('L2').removeClass('view-only').find('.claire').empty(); chooseTab('L1'); true`);

  // The list loaded again, or changed by someone else, with a page open
  await begin();
  await tap(...await at('Bravo'));
  await js(`window.getWas = window.answerGet; window.now = ${JSON.stringify(family)}; now[1].title = 'Bravo 2'; now[3].title = 'Sub 2'; answerGet = function(path) { return /^lists\\/L1\\/tasks/.test(path) ? { items: now } : null; }; window.oldRow = $('#g2')[0]; reload(cardFor('L1')); true`);
  check('when its list is loaded again, the page stays open, up to date, with no keyboard', [await until(`$('#g2')[0] !== oldRow`), await pageNow(), await subs()], [true, ['Bravo 2', 'BODY', 1], ['Sub one', 'Sub 2']]);
  await js(`now = now.filter(function(t) { return t.id === 'g1' || t.id === 'g5'; }); reload(cardFor('L1')); true`);
  await until(`!$('#g2').length`);
  check('...and if the task’s gone, it goes back to the list', [await pageNow(), (await s()).order], [['', 'BODY', 0], 'Alpha Charlie']);
  await js(`answerGet = getWas; true`);

  // What else a finger does
  await begin();
  await hold(...await at('Bravo'));
  check('holding a task still picks it', [(await s()).picked, (await pageNow())[0]], ['Bravo', '']);
  await tap(...await at('Charlie'));
  await tap(...await at('Charlie'));
  await tap(...await at('Bravo'));
  await wait(100);
  check('...and taps then pick and unpick, opening nothing, even the last', [(await s()).picked, await bar(), (await pageNow())[0]], ['', 'hidden', '']);
  await wait(450);
  await tap(...await box(`$('#g1').siblings('input')[0]`).then(b => b.slice(0, 2)));
  check('tapping the circle ticks it, and opens nothing', [await js(`$('#g1').hasClass('checked')`), (await pageNow())[0]], [true, '']);
  await js(`hideMessage(); true`);
  await tap(...await at('Bravo'));
  await hold(200, 500);
  for (const [type, x] of [['touchStart', 300], ['touchMove', 200], ['touchMove', 80]]) await touch(type, x, 500);
  await wait(300); // the finger's still before it lifts: after a flick, the browser takes the next tap as stopping it
  await touch('touchMove', 79, 500);
  await touch('touchEnd');
  check('on its page, holding picks nothing and a swipe stays there', [await js('!!picked'), await onTab(), (await pageNow())[0]], [false, ['L1', 'L1'], 'Bravo']);
  await goBack();

  // + opens a panel for a new task, above the keyboard, with Save
  const panel = () => js(`(function() { var li = $('li.on-panel'), shows = function(s) { return li.find(s).is(':visible'); };
    return { title: li.children('.todo').val(), typing: $(document.activeElement).is('.on-panel textarea'), save: shows('.panel-save') && !li.find('.panel-save').prop('disabled'), lines: ['.notes', '.pick-date', '.pick-deadline'].filter(shows).join(' ') }; })()`);
  // What Google took for the tasks so called: whether it made them, their details, if they're for tomorrow, and the title
  const atGoogle = title => js(`$('.claire .todo').filter(function() { return this.value === '${title}'; }).map(function() { return [[server.some(t => t.id === this.id), this.saved.notes, this.saved.due === dayFrom(1), this.saved.title]]; }).get()`);
  const none = { typing: false, save: false, lines: '' };
  await begin();
  await js(`window.scrollTo(0, 40); true`);
  await press('#fab');
  check('+ opens a panel for a new task, ready to type in, with nothing to save yet', [await panel(), await js(`(history.state || {}).taskPage`), await js(`$('.page-back').is(':visible')`)], [{ title: '', typing: true, save: false, lines: '' }, 1, false]);
  check('...at the bottom, over the list', await js(`[Math.round($('li.on-panel')[0].getBoundingClientRect().bottom) === innerHeight, $(document.elementFromPoint(195, 300)).is('.panel-scrim'), $(document.elementFromPoint(195, 20)).is('.panel-scrim')]`), [true, true, true]);
  await keyboard(500, 0);
  check('...and on top of the keyboard', await js(`Math.round($('li.on-panel')[0].getBoundingClientRect().bottom)`), 500);
  await cdp('Input.insertText', { text: 'Milk' });
  check('typing there can be saved', (await panel()).save, true);
  await press('[data-line=dates]');
  check('its clock shows the dates, and typing goes on', [(await panel()).lines, (await panel()).typing], ['.pick-date', true]);
  await press('.on-panel [data-due="1"]');
  await press('[data-line=deadlines]');
  await press('[data-line=notes]');
  check('its other buttons show the deadline and details, to type in', [(await panel()).lines, await js(`$(document.activeElement).is('.on-panel .notes')`)], ['.notes .pick-date .pick-deadline', true]);
  await cdp('Input.insertText', { text: 'Two pints' });
  await press('.panel-save');
  await keyboard(0);
  check('Save puts it at the top of the list', [await pageNow(), (await s()).order.split(' Bravo')[0], await js(`$('.panel-scrim').length`)], [['', 'BODY', 0], 'Milk Alpha', 0]);
  await until('!busy()');
  check('...and at Google, with its details and date', await atGoogle('Milk'), [[true, 'Two pints', true, 'Milk']]);

  await press('#fab');
  await cdp('Input.insertText', { text: 'Bread' });
  await key('Enter');
  check('Enter goes on to another', await panel(), { title: '', typing: true, save: false, lines: '' });
  await cdp('Input.insertText', { text: 'Pay rent tomorrow' });
  await key('Enter');
  await key('Backspace');
  check('Backspace in a blank one goes back to the last', (await panel()).title, 'Pay rent');
  await js(`document.activeElement.setSelectionRange(4, 4); true`);
  await key('Enter');
  check('Enter still cuts a title in two', [(await panel()).title, (await s()).order.split(' Milk')[0]], ['rent', 'Bread Pay  rent']);
  await key('Backspace');
  await js(`document.activeElement.setSelectionRange(8, 8); true`);
  await key('Enter');
  await key('Enter');
  check('...and in a blank one is done', [await panel(), await pageNow(), (await s()).order.split(' Alpha')[0]], [{ ...none, title: undefined }, ['', 'BODY', 0], 'Bread Pay rent Milk']);
  await until('!busy()');
  check('a day typed in the title is its date there too', await atGoogle('Pay rent'), [[true, '', true, 'Pay rent']]);

  const before = (await s()).order;
  await press('#fab');
  await key('Backspace');
  await key('ArrowDown');
  check('no key there reaches the tasks below', [(await panel()).typing, (await panel()).title], [true, '']);
  await goBack();
  check('the phone’s Back button closes it, and a blank one goes', [await pageNow(), await (async () => { await wait(50); return (await s()).order; })()], [['', 'BODY', 0], before]);
  await press('#fab');
  await cdp('Input.insertText', { text: 'Eggs' });
  await press('.panel-scrim');
  check('tapping beside it closes it, and keeps what was typed', [await pageNow(), (await s()).order.split(' Bread')[0]], [['', 'BODY', 0], 'Eggs']);
  await until('!busy()');
  // Enter there leaves the focus in the field: on an iPhone, its keyboard would start again for
  // another, losing what's typed straight after Enter (tests/iphone types it for real). So its
  // task isn't sent to Google till it's left, even after a pause, or going on to its details.
  await press('#fab');
  await cdp('Input.insertText', { text: 'Tea' });
  await js(`window.field = document.activeElement; window.blurs = 0; field.addEventListener('blur', function() { blurs++; }); true`);
  await wait(1000); // longer than another row waits to be saved (saveSoon)
  await key('Enter');
  await cdp('Input.insertText', { text: 'Jam' });
  check('Enter in it keeps the focus in the same field, the task written going just above', [await js(`document.activeElement === field && !blurs`), await panel(), (await s()).order.split(' Eggs')[0]],
    [true, { title: 'Jam', typing: true, save: true, lines: '' }, 'Tea Jam']);
  await press('[data-line=dates]');
  await press('.on-panel [data-due="1"]');
  await press('[data-line=notes]');
  await cdp('Input.insertText', { text: 'Two' });
  await js(`field.focus(); field.setSelectionRange(1, 1); blurs = 0; true`);
  await wait(1000);
  check('...and its task isn’t sent yet', await js(`[field.id, server.some(function(t) { return t.title === 'Jam'; })]`), ['', false]);
  await key('Enter');
  check('...when it cuts a title in two too, its details and date going with the first part', [await js(`[document.activeElement === field && !blurs, field.selectionStart]`), await panel(), (await s()).order.split(' Eggs')[0], await js(`$(field).parent().prev().find('.due').val() === dayFrom(1)`)],
    [[true, 0], { title: 'am', typing: true, save: true, lines: '' }, 'Tea J am', true]);
  await press('.panel-save');
  await until('!busy()');
  check('...and each is a task of its own at Google once it’s left', [await atGoogle('Tea'), await atGoogle('J'), await atGoogle('am')], [[[true, '', false, 'Tea']], [[true, 'Two', true, 'J']], [[true, '', false, 'am']]]);
  await js(`openFromWidget({ list: 'L2', add: true }); true`);
  check('the widget’s + opens it on that list', [(await panel()).typing, await js(`$('li.on-panel').closest('.card')[0].list`)], [true, 'L2']);
  await goBack();
  await js(`chooseTab('L1'); true`);
  await tap(...await at('Charlie'));
  await until('!busy()');
  await js(`openFromWidget({ list: 'L1', task: 'g4' }); true`);
  await wait(200);
  check('a reminder’s tap opens its task’s page, in place of the one open', await pageNow(), ['Sub two', 'BODY', 1]);
  await goBack();
  check('...and Back is the list', await pageNow(), ['', 'BODY', 0]);
  await js(`history.forward(); true`);
  await wait(200);
  check('Forward does nothing', await pageNow(), ['', 'BODY', 0]);

  // An iPhone Duo: 466 by 678pt, its clock on the right, where iOS keeps 84pt for it
  // (env(safe-area-inset-right), which is --right in style.css: Chrome has none, so it's set
  // here). What can be tapped or read keeps clear of it, and backgrounds go to the edge.
  await begin();
  await cdp('Emulation.setDeviceMetricsOverride', { width: 466, height: 678, deviceScaleFactor: 1, mobile: true });
  await js(`document.documentElement.style.setProperty('--right', '84px'); window.scrollTo(0, 0); true`);
  await wait(300);
  // Anything shown that's in that room, or off the left, and where it ends; and the middle of something
  const inTheSide = sel => js(`$(${JSON.stringify(sel)}).filter(':visible').map(function() { var r = this.getBoundingClientRect();
    return r.width && (r.left < -1 || r.right > innerWidth - 84 + 1) ? (this.id || String(this.className).split(' ')[0]) + ' ' + Math.round(r.left) + '-' + Math.round(r.right) : null; }).get()`);
  const middle = sel => js(`(function() { var r = $(${JSON.stringify(sel)}).filter(':visible')[0].getBoundingClientRect(); return Math.round((r.left + r.right) / 2); })()`);
  check('on an iPhone Duo, with its clock at the side, the list, its tabs and + keep clear of the clock', await inTheSide('#header, #list-tabs, #cards .card.current, #fab'), []);
  await js(`openMenu($(${rowOf('Charlie')})); true`);
  check('...and a task’s menu', await inTheSide('li.menu-open > .menu'), []);
  await js(`closeMenu(); true`);
  await tap(...await at('Alpha'));
  await until(`$('li.on-page').length`);
  check('...and a task’s page, with Back, its title, its ⋮ and Mark completed, though the page goes to the edge',
    [await inTheSide('.on-page > .page-top, .page-back, .on-page > .todo, .on-page > .more, .page-tick'), await js(`[450, 300, 660].map(function(y, i) { return $(document.elementFromPoint(i ? 460 : 450, y)).closest('li.on-page').length; })`)],
    [[], [1, 1, 1]]);
  await press('.on-page > .more');
  check('...and its menu', [await js(`$('li.on-page').hasClass('menu-open')`), await inTheSide('li.on-page > .menu')], [true, []]);
  await press('.on-page > .more');
  await goBack();
  await press('#fab');
  check('...and the panel for a new task, though it goes to the edge', [await inTheSide('li.on-panel > .todo, .panel-save'), await js(`(function() { var r = $('li.on-panel')[0].getBoundingClientRect(); return [r.left, r.right]; })()`)],
    [[], [0, 466]]);
  await goBack();
  await until(`!$('li.on-page').length`);
  await hold(...await at('Charlie'));
  check('...and the bar for picked tasks, in the middle of what’s clear', [await bar(), await inTheSide('#pick-bar'), await middle('#pick-bar')], ['1 selected', [], 191]);
  await tap(...await box(`$('#pick-bar [data-pick=done]')[0]`).then(b => b.slice(0, 2)));
  await js(`ask({ title: 'Delete “Holiday ideas”?', text: 'Its tasks go from Google Tasks too, and this can’t be undone: words enough to reach the side.', button: 'Delete' }, function() {}); true`);
  check('...and a dialog, in the middle of what’s clear', [await inTheSide('#dialog'), await middle('#dialog')], [[], 191]);
  await js(`$('#dialog')[0].close(); $('#share')[0].showModal(); true`);
  check('...and the share dialog, the widest', [await inTheSide('#share'), await middle('#share')], [[], 191]);
  await js(`$('#share')[0].close(); showMessage('A message long enough to go right across the screen, and on under the clock if it could'); true`);
  check('...and a message', await inTheSide('#message'), []);
  await js(`hideMessage(); true`);
  // As an app on the home screen, the page keeps room at the top for a clock there, as iOS 26
  // says that's 0 (index.html), but not for a clock at the side
  const roomAtTheTop = () => js(`(function() {
    var root = document.documentElement.style;
    Object.defineProperty(navigator, 'standalone', { configurable: true, get: function() { return true; } });
    root.removeProperty('--top');
    eval($('script').filter(function() { return this.text.indexOf('navigator.standalone') >= 0; })[0].text);
    var top = root.getPropertyValue('--top');
    root.removeProperty('--top');
    delete navigator.standalone;
    return top;
  })()`);
  const duoTop = await roomAtTheTop();
  await js(`document.documentElement.style.removeProperty('--right'); true`);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await wait(200);
  check('as an app on the home screen, the page keeps room at the top for the clock, but not on an iPhone Duo, whose clock is at the side', [duoTop, await roomAtTheTop()], ['', '84px']);

  await begin();
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cdp('Emulation.clearDeviceMetricsOverride');
  await wait(200);
  await click(...await at('Bravo'));
  check('on a computer, a click still edits the task in the list', [await pageNow(), await js(`$('#g2').siblings('.details').is(':visible')`)], [['', 'TEXTAREA', 0], true]);
  await js(`document.activeElement.blur(); hideMessage(); true`);
  check('a task’s page: no page errors', pageErrors, []);
}

// ---- Clearing a repeating task's date: Google says yes but keeps it (a repeat needs a
// date), so the date is put back, and why is said.
{
  const day = dayIso(3);
  await reset([{ id: 'q1', title: 'Pay rent', position: '1', due: day }, { id: 'q2', title: 'Plain', position: '2', due: day }]);
  await js(`window.patches = 0; window.sendBefore = send; send = function(method, path, body, done) {
    if (method === 'PATCH') patches++;
    if (method === 'PATCH' && /q1$/.test(path) && body && body.due === null) return setTimeout(function() { done($.extend({}, body, { id: 'q1', due: '${day}' })); }, 10);
    return sendBefore.apply(this, arguments);
  }; hideMessage(); true`);
  const clearDate = async id => {
    await js(`var t = $('#${id}'); t.parent().find('.due').val('').trigger('change'); saveTask(t); true`);
    await wait(300);
    return js(`[$('#${id}').parent().find('.due').val(), $('#${id}')[0].saved.due, $('#${id}').parent().find('.meta').text() !== '', isUnsaved($('#${id}'))]`);
  };
  check('clearing a repeating task’s date puts it back, as Google keeps it', [await clearDate('q1'), await js(`$('#message span').text()`)],
    [[day.slice(0, 10), day.slice(0, 10), true, false], '“Pay rent” repeats, so Google Tasks keeps its date. To clear it, stop it repeating there.']);
  check('...and asks Google once, not again and again', await js('patches'), 1);
  await js(`hideMessage(); true`);
  check('clearing another task’s date clears it, saying nothing', [await clearDate('q2'), await js(`$('#message').is(':visible')`)], [['', '', false, false], false]);
  await js(`send = sendBefore; true`);
  check('clearing a repeating task’s date: no page errors', pageErrors, []);
}

// ---- Sorting a list by date or by title, as Google Tasks can: a view, kept on this
// device. Subtasks stay under their task; reordering needs My order.
{
  await js(`localStorage.removeItem('tabandtick-sort'); sorts = {}; window.scrollTo(0, 0); true`);
  const list = await js(`$('#cards .card').first()[0].list`);
  await reset([{ id: 'o1', title: 'Banana', position: '1', due: dayIso(2) }, { id: 'o2', title: 'apple', position: '2' },
    { id: 'o3', title: 'Cherry', position: '3', due: dayIso(-3) }, { id: 'o4', title: 'Zebra sub', parent: 'o3', position: '1' },
    { id: 'o5', title: 'date 10', position: '4', due: dayIso(0) }, { id: 'o6', title: 'date 9', position: '5', due: dayIso(0) }]);
  const order = async () => (await cardState(list)).open;
  const groups = () => js(`cardFor('${list}').find('.claire li[data-group]').map(function() { return $(this).attr('data-group') + ': ' + $(this).children('.todo').val(); }).get()`);
  const sortBy = async how => {
    await click(...(await box(`cardFor('${list}').find('.card-head .more')[0]`)).slice(0, 2));
    await click(...(await box(`cardFor('${list}').find('[data-sort="${how}"]')[0]`)).slice(0, 2));
    await wait(100);
  };
  const ticked = () => js(`cardFor('${list}').find('[data-sort]').filter('[aria-checked=true]').text()`);
  check('(a list in its own order)', [await order(), await ticked()], ['Banana apple Cherry -Zebra sub date 10 date 9', 'My order']);
  await sortBy('date');
  check('sorting by date: overdue first, then by day, no date last, each with its subtasks', [await order(), await ticked()],
    ['Cherry -Zebra sub date 10 date 9 Banana apple', 'Date']);
  check('...with a heading over each day, overdue ones under Past', await groups(),
    ['Past: Cherry', 'Today: date 10', (await js(`groupName('${dayIso(2).slice(0, 10)}')`)) + ': Banana', 'No date: apple']); // written out in another year, as at the end of December
  check('...and only an overdue task’s date shown under it, as the heading says it', await js(`cardFor('${list}').find('.claire .meta:visible').map(function() { return $(this).text(); }).get()`),
    [await js(`'Overdue: ' + dayName('${dayIso(-3).slice(0, 10)}')`)]);
  check('a date in another year is written out, as Google Tasks does', await js(`groupName((new Date().getFullYear() + 1) + '-01-01')`),
    await js(`new Date(new Date().getFullYear() + 1, 0, 1).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })`));
  await js(`$(${rowOf('apple')}).find('.deadline').val('${dayIso(1).slice(0, 10)}').trigger('change'); $(${rowOf('Banana')}).find('.deadline').val('${dayIso(-2).slice(0, 10)}').trigger('change'); true`);
  check('sorted by date, a task’s deadline still shows under it', await js(`$(${rowOf('apple')}).find('.until').is(':visible')`), true);
  await sortBy('deadline');
  check('sorting by deadline: gone by first, then by day, none last, with a heading over each', [await order(), await groups(), await ticked()],
    ['Banana apple Cherry -Zebra sub date 10 date 9', ['Past: Banana', 'Tomorrow: apple', 'No deadline: Cherry'], 'Deadline']);
  check('...and only a deadline that’s gone by shown under its task, with the date', await js(`cardFor('${list}').find('.claire .until:visible').map(function() { return $(this).closest('li').children('.todo').val(); }).get()`), ['Banana']);
  await sortBy('title');
  check('sorting by title: A to Z, whatever the case, numbers by value, no headings', [await order(), await groups(), await ticked()],
    ['apple Banana Cherry -Zebra sub date 9 date 10', [], 'Title']);
  await js(`showTasks(cardFor('${list}'), ${JSON.stringify([{ id: 'o1', title: 'Banana', position: '1', due: dayIso(2) }, { id: 'o2', title: 'apple', position: '2' }])}); true`);
  check('...and it stays sorted when the list loads again, as it’s kept', [await order(), await js(`JSON.parse(localStorage.getItem('tabandtick-sort'))['${list}']`)], ['apple Banana', 'title']);
  await reset([{ id: 'o1', title: 'Banana', position: '1', due: dayIso(2) }, { id: 'o2', title: 'apple', position: '2' }, { id: 'o5', title: 'Kiwi', position: '3', due: dayIso(1) }]);
  await sortBy('date');
  await js(`focusRow('Kiwi')`);
  check('Move up isn’t offered in a sorted list', await js(`$(${rowOf('Kiwi')}).find('[data-move=up]').css('display')`), 'none');
  await key('ArrowUp', ['alt']);
  check('...and Alt+Up says to sort by My order', [await order(), await js(`$('#message span').text()`)], ['Kiwi Banana apple', 'This list is sorted by date. To reorder tasks, sort it by My order.']);
  await js(`$(${rowOf('apple')}).find('.due').val('${dayIso(-1).slice(0, 10)}').trigger('change'); focusRow('apple'); refreshRows(); true`);
  check('a task being edited stays put', await order(), 'Kiwi Banana apple');
  await js(`focusRow('Kiwi')`);
  check('...and so it does while you’re still in the list', await order(), 'Kiwi Banana apple');
  await js(`document.activeElement.blur(); true`);
  await wait(100);
  check('...and goes to its place once you leave it', [await order(), (await groups())[0]], ['apple Kiwi Banana', 'Past: apple']);
  await js(`newTask(cardFor('${list}')); true`);
  check('a new task starts at the top, where you’re typing', [await order(), await js(`document.activeElement === cardFor('${list}').find('.claire .todo')[0]`)], [' apple Kiwi Banana', true]);
  await js(`var t = $(document.activeElement); t[0].deleted = true; t.parent().remove(); refreshRows(); true`);
  await sortBy('');
  for (let i = 0; i < 40 && await order() !== 'Banana apple Kiwi'; i++) await wait(100); // once apple's new date is saved
  check('My order puts Google’s order back, and forgets the sort', [await order(), await groups(), await ticked(), await js(`localStorage.getItem('tabandtick-sort')`)],
    ['Banana apple Kiwi', [], 'My order', '{}']);
  check('sorting lists: no page errors', pageErrors, []);
}

// ---- Where a task came from, as Google Tasks shows it: the email it was made from in
// Gmail, a Keep note or a Chat message, each opening it in a new tab
{
  const list = await js(`$('#cards .card').first()[0].list`);
  await reset([{ id: 'e1', title: 'Reply to Sam', position: '1', links: [{ type: 'email', description: 'Invoice 42 is overdue', link: 'https://mail.google.com/mail/#all/abc' }] },
    { id: 'e2', title: 'Buy milk', position: '2', links: [{ type: 'keep_note', description: '', link: 'https://keep.google.com/#NOTE/xyz' }] },
    { id: 'e3', title: 'Odd', position: '3', links: [{ type: 'email', description: 'Nope', link: 'javascript:alert(1)' }] },
    { id: 'e4', title: 'Plain', position: '4' }]);
  const chips = id => js(`$('#${id}').parent().find('.links a').map(function() { return [$(this).text(), $(this).attr('href'), $(this).attr('target'), $(this).attr('title')].join(' | '); }).get()`);
  check('a task made from an email shows it under the task, opening it in a new tab', await chips('e1'),
    ['Invoice 42 is overdue | https://mail.google.com/mail/#all/abc | _blank | Email: Invoice 42 is overdue']);
  check('...a Keep note with no description says what it is', await chips('e2'), ['Keep note | https://keep.google.com/#NOTE/xyz | _blank | Keep note']);
  check('...only web links are shown, and a task with none shows nothing', [await chips('e3'), await js(`$('#e4').parent().find('.links').is(':visible')`)], [[], false]);
  await js(`$('#e1').parent().find('.links a').on('click', function(event) { window.opened = this.href; event.preventDefault(); }); document.activeElement.blur(); true`);
  await click(...(await box(`$('#e1').parent().find('.links a')[0]`)).slice(0, 2));
  check('...and clicking it opens it, not the task as well', [await js('window.opened'), await js(`$('#e1').parent().children('.details').is(':visible')`)], ['https://mail.google.com/mail/#all/abc', false]);
  await js(`focusRow('Reply to Sam')`);
  check('...and it’s there while the task is edited, under its details', await js(`$('#e1').parent().find('.links a').is(':visible') && $('#e1').parent().children('.details').is(':visible')`), true);
  await js(`document.activeElement.blur(); true`);
  check('showing where tasks came from: no page errors', pageErrors, []);
}

// ---- Tasks assigned to you in a Google Doc or a Chat space: shown, as in Google Tasks,
// with where they're from. Google won't let one have subtasks or be one, nor one from a
// doc have notes, and deleting one deletes it there too.
{
  await reset([{ id: 'g1', title: 'Review the draft', position: '1', assignmentInfo: { surfaceType: 'DOCUMENT', linkToTask: 'https://docs.google.com/document/d/abc/edit', driveResourceInfo: { driveFileId: 'abc' } } },
    { id: 'g2', title: 'Book the room', position: '2', assignmentInfo: { surfaceType: 'SPACE', linkToTask: 'https://chat.google.com/room/xyz', spaceInfo: { space: 'spaces/xyz' } } },
    { id: 'g3', title: 'Plain', position: '3' }]);
  check('lists are asked for the tasks assigned to you too, which Google leaves out unless asked', await js(`(function() {
    var asked = [], was = send; send = function(m, p) { asked.push(p); }; fetchAll('L1', 'showCompleted=false', function() {}); send = was; return /showAssigned=true/.test(asked[0]); })()`), true);
  const order = () => js(`$('#cards .card').first().find('.claire li').map(function() { return $(this).children('.todo').val(); }).get().join(' ')`);
  const chip = id => js(`$('#${id}').parent().find('.links .assigned-from').map(function() { return [$(this).text(), $(this).attr('href'), $(this).attr('target'), $(this).attr('title')].join(' | '); }).get()`);
  check('one assigned in a doc says so under it, opening it there', await chip('g1'),
    ['Google Docs | https://docs.google.com/document/d/abc/edit | _blank | Assigned to you in Google Docs']);
  check('...and one from a Chat space', await chip('g2'), ['Google Chat | https://chat.google.com/room/xyz | _blank | Assigned to you in Google Chat']);
  await js(`focusRow('Review the draft')`);
  const notesShown = () => js(`$(document.activeElement).parent().find('.notes-line').is(':visible')`);
  const one = await notesShown();
  await js(`focusRow('Book the room')`);
  check('one from a doc has no notes, as Google won’t have them; one from Chat can', [one, await notesShown()], [false, true]);
  check('...and its menu doesn’t offer a subtask', await js(`$('#g2').parent().find('[data-move=subtask], [data-move=indent]').map(function() { return $(this).css('display'); }).get()`), ['none', 'none']);
  await key('Tab');
  check('Tab doesn’t make it a subtask, and says why', [await order(), await js(`$('#message span').text()`)],
    ['Review the draft Book the room Plain', 'Tasks assigned to you in Google Docs or Chat can’t be subtasks.']);
  await js(`focusRow('Plain')`);
  await key('Tab');
  check('...nor a task under one', [await order(), await js(`$('#message span').text()`)],
    ['Review the draft Book the room Plain', 'Tasks assigned to you in Google Docs or Chat can’t have subtasks.']);
  await caretIn('Book the room', 0);
  await key('Backspace');
  check('Backspace doesn’t join it to the one above, which would delete it in the doc', [await order(), await js(`$('#message span').text()`)],
    ['Review the draft Book the room Plain', 'Tasks assigned to you in Google Docs or Chat can’t be joined.']);
  await js(`window.wasShared2 = shared.isShared; shared.isShared = function(l) { return l === 'L2'; }; moveToList($('#g1'), 'L2'); shared.isShared = wasShared2; true`);
  check('it doesn’t go to a shared list, which copies and deletes', [await order(), await js(`$('#message span').text()`)],
    ['Review the draft Book the room Plain', 'Tasks assigned to you in Google Docs or Chat can’t go in a shared list.']);
  await js(`deleteAndMoveOn($('#g2')); true`);
  check('deleting one says it’s deleted there too, and can be undone', [await order(), await js(`$('#message span').text()`), await js(`$('#message button').text()`)],
    ['Review the draft Plain', 'Task deleted, in Google Chat too.', 'Undo']);
  await js(`undoRemoval(); hideMessage(); document.activeElement.blur(); true`);
  check('...and Undo brings it back before Google hears of it', [await order(), await js(`$('#g2').parent().hasClass('assigned')`)], ['Review the draft Book the room Plain', true]);
  check('tasks assigned to you: no page errors', pageErrors, []);
}

// ---- The website's sign-in. Logging in gets a one-time code from Google's window,
// which Tab & Tick Cloud swaps for a token; after that, the cloud renews it quietly.
// Last, as it loads the page again. Google's script and the cloud are replaced by fakes.
// (Marked as logged out, so the page doesn't try the made-up token on Google as it loads.)
await js(`localStorage.setItem('tabandtick-token', JSON.stringify({ token: 'old', until: Date.now() + 60000 }));
  localStorage.setItem('tabandtick-logged-out', '1'); true`);
await cdp('Page.navigate', { url: base + 'index.html' });
await loaded();
await js(`window.calls = [];
  window.google = { accounts: { oauth2: {
    hasGrantedAllScopes: function() { return true; },
    initCodeClient: function(config) {
      calls.push('hint:' + config.login_hint);
      window.renewPrompt = config.prompt;
      return { requestCode: function() { calls.push('choose:' + config.select_account); config.callback({ code: 'one-time' }); } };
    } } } };
  cloud.signIn = function(code, done) { calls.push('code:' + code); done({ access_token: 'new', expires_in: 3600, scope: '' }, 'alex@example.com'); };
  cloud.has = function() { return false; }; // logged in before the cloud: renewed with Google's window
  window.send = function(method, path, body, done) { setTimeout(function() { if (done) done({ items: [] }); }, 5); }; // not the real Google, with a made-up token
  localStorage.removeItem('tabandtick-logged-out'); auth.hint('alex@example.com'); true`);
await key('Escape');
check('without the cloud, a key in the last minutes renews the sign-in, for the same account, without asking', [await js('calls'), await js('auth.token()')],
  [['hint:alex@example.com', 'choose:false', 'code:one-time'], 'new']);
check('...and doesn’t ask to agree again', await js('window.renewPrompt === undefined'), true);
await key('Escape');
check('...and not again while the new one is fresh', await js('calls.length'), 3);
await js(`calls = []; cloud.has = function(email) { return email === 'alex@example.com'; };
  cloud.token = function(email, done) { calls.push('cloud:' + email); setTimeout(function() { done({ access_token: 'quiet', expires_in: 3600, scope: '' }); }, 5); };
  auth.expired(function(ok) { window.renewedQuietly = ok; }); true`);
await wait(100);
check('with the cloud, a refused token is renewed quietly, without Google’s window', [await js('renewedQuietly'), await js('auth.token()'),
  await js(`calls.length > 0 && calls.every(function(c) { return c === 'cloud:alex@example.com'; })`)], [true, 'quiet', true]);
await js(`calls = []; localStorage.setItem('tabandtick-token', JSON.stringify({ token: 'stale', until: Date.now() - 1000 })); true`);
await cdp('Page.reload');
await loaded(1200);
await js(`calls = []; cloud.has = function(email) { return email === 'alex@example.com'; };
  cloud.token = function(email, done) { calls.push('cloud:' + email); done({ access_token: 'morning', expires_in: 3600, scope: '' }); };
  auth.hint('alex@example.com'); auth.silent(function(ok) { window.silentOk = ok; }); true`);
check('opening it after the hour, it signs in again quietly', [await js('silentOk'), await js('auth.token()'), await js('calls')], [true, 'morning', ['cloud:alex@example.com']]);

// Once Google's window closes, the page says it's logging in, rather than sit on the
// home page while the server swaps the code; if the server can't, the home page is back.
await js(`localStorage.setItem('tabandtick-logged-out', '1'); localStorage.removeItem('tabandtick-token'); true`);
await cdp('Page.reload');
await loaded(1200);
await js(`window.google = { accounts: { oauth2: {
    hasGrantedAllScopes: function() { return true; },
    initCodeClient: function(config) { return { requestCode: function() { config.callback({ code: 'one-time' }); } }; } } } };
  cloud.signIn = function(code, done) { window.answerSignIn = done; };
  window.send = function(method, path, body, done) { setTimeout(function() { if (done) done({ items: [] }); }, 5); };
  true`);
const loggingIn = () => js(`[document.documentElement.classList.contains('home'), $('#status').is(':visible') ? $('#status').text() : '', $('body').hasClass('signed-in')]`);
check('logged out, the home page shows', await loggingIn(), [true, '', false]);
await js(`$('#home .log-in-button').click(); true`);
check('when Google’s window closes, it says “Logging in…” at once, while the server answers', await loggingIn(), [false, 'Logging in…', false]);
await js(`answerSignIn(null, 'error 500'); true`);
await wait(50);
check('...and if the server can’t, the home page is back, saying why', [await loggingIn(), await js(`$('#message span').text()`)],
  [[true, '', false], 'Google didn’t log you in (error 500).']);
await js(`$('#home .log-in-button').click(); answerSignIn({ access_token: 'new', expires_in: 3600, scope: '' }, 'alex@example.com'); true`);
await wait(100);
check('...and when it can, your lists', await loggingIn(), [false, '', true]);

// ---- cloud.js itself, against fakes of the server's functions and Supabase's sign-in
await js(`localStorage.setItem('tabandtick-logged-out', '1'); true`);
await cdp('Page.reload');
await loaded(1200);
check('cloud.js: signs in with the code, keeps a session, renews, syncs a shared list, says where reminders go, and signs out, with this device', await js(`(function() {
  var posted = [], stored = {};
  var payload = btoa(JSON.stringify({ email: 'kim@example.com', sub: '42' })).replace(/=+$/, '');
  window.fetch = function(url, options) {
    var name = String(url).split('/functions/v1/')[1];
    posted.push(name + ' ' + (options.headers.Authorization.indexOf('Bearer jwt-') === 0 ? 'session' : 'key') + ' ' + options.body);
    var answers = {
      'google-sign-in': [200, { access_token: 'g1', expires_in: 3600, scope: 's', id_token: 'h.' + payload + '.sig', kept: true }],
      'google-token': [200, { access_token: 'g2', expires_in: 3600, scope: 's' }],
      'google-copies': [200, { state: 'on', tasklist: 'T1' }],
      'reminders': [200, { on: true, at: 480, allowed: true }],
      'google-sign-out': [200, { ok: true }]
    }[name];
    return Promise.resolve(new Response(JSON.stringify(answers[1]), { status: answers[0] }));
  };
  window.supabase = { createClient: function(url, key, options) {
    var storageKey = options.auth.storageKey;
    return { auth: {
      signInWithIdToken: function(o) { localStorage.setItem(storageKey, 'x'); stored.session = 'jwt-1'; stored.idToken = o.token.split('.')[1] === payload; return Promise.resolve({}); },
      getSession: function() { return Promise.resolve({ data: { session: stored.session ? { access_token: stored.session } : null } }); },
      signOut: function() { stored.session = null; return Promise.resolve({}); },
      admin: { signOut: function(jwt, which) { posted.push('end ' + jwt + ' ' + which); return Promise.resolve({}); } }
    } };
  } };
  return new Promise(function(resolve) {
    cloud.signIn('code-9', function(answer, email) {
      var had = cloud.has('kim@example.com');
      cloud.token(email, function(fresh) {
        cloud.syncCopy(email, 'L1', function(synced) {
          cloud.reminders(email, { at: 480 }, function(when) {
            var hereWas = reminders.here;
            reminders.here = function() { return { kind: 'web', address: 'https://fcm.googleapis.com/fcm/send/abc' }; };
            cloud.signOut(email);
            setTimeout(function() {
              reminders.here = hereWas;
              resolve([answer.access_token, email, stored.idToken, had, fresh.access_token, synced.tasklist, when.at, cloud.has('kim@example.com'), posted]);
            }, 50);
          });
        });
      });
    });
  });
})()`), ['g1', 'kim@example.com', true, true, 'g2', 'T1', 480, false,
  ['google-sign-in key {"code":"code-9"}', 'google-token session {}', 'google-copies session {"list":"L1"}', 'reminders session {"at":480}',
    'google-sign-out session {"forget":false,"device":{"kind":"web","address":"https://fcm.googleapis.com/fcm/send/abc"}}', 'end jwt-1 local']]);
check('cloud.js: answers as soon as the server has, and makes the session meanwhile; what needs it waits for it', await js(`(function() {
  var order = [], finish, session = null;
  var payload = btoa(JSON.stringify({ email: 'lee@example.com', sub: '43' })).replace(/=+$/, '');
  window.fetch = function(url, options) {
    var name = String(url).split('/functions/v1/')[1];
    order.push(name + ' ' + (options.headers.Authorization === 'Bearer jwt-2' ? 'session' : 'key'));
    var a = name === 'google-sign-in' ? { access_token: 'g1', expires_in: 3600, id_token: 'h.' + payload + '.sig' } : { access_token: 'g2', expires_in: 3600 };
    return Promise.resolve(new Response(JSON.stringify(a), { status: 200 }));
  };
  window.supabase = { createClient: function(url, key, options) {
    return { auth: {
      signInWithIdToken: function() {
        order.push('making');
        return new Promise(function(resolve) {
          finish = function() { session = 'jwt-2'; localStorage.setItem(options.auth.storageKey, 'x'); order.push('made'); resolve({}); };
        });
      },
      getSession: function() { return Promise.resolve({ data: { session: session ? { access_token: session } : null } }); },
      signOut: function() { session = null; return Promise.resolve({}); },
      admin: { signOut: function() { return Promise.resolve({}); } }
    } };
  } };
  return new Promise(function(resolve) {
    cloud.signIn('code-11', function(answer, email) {
      order.push('answered');
      var meanwhile = [cloud.has(email), cloud.db(email)];
      cloud.ready(email, function() { order.push('ready'); });
      cloud.token(email, function(fresh) {
        order.push('token ' + fresh.access_token);
        var after = !!cloud.db(email);
        cloud.signOut(email);
        resolve([meanwhile, after, order.slice()]);
      });
      setTimeout(finish, 30);
    });
  });
})()`), [[true, null], true, ['google-sign-in key', 'making', 'answered', 'made', 'ready', 'google-token session', 'token g2']]);
check('cloud.js: if the server doesn’t answer, it asks once more and keeps the session; only “signed out” forgets it', await js(`(function() {
  var answers = [];
  window.fetch = function(url) {
    var name = String(url).split('/functions/v1/')[1];
    var payload = btoa(JSON.stringify({ email: 'kim@example.com', sub: '42' })).replace(/=+$/, '');
    var a = name === 'google-sign-in' ? [200, { access_token: 'g1', expires_in: 3600, id_token: 'h.' + payload + '.sig' }] : answers.shift();
    return a ? Promise.resolve(new Response(JSON.stringify(a[1]), { status: a[0] })) : Promise.reject(new TypeError('offline'));
  };
  function token() { return new Promise(function(resolve) { cloud.token('kim@example.com', function(fresh, reason) { resolve([fresh ? fresh.access_token : reason, cloud.has('kim@example.com'), answers.length]); }); }); }
  return new Promise(function(resolve) { cloud.signIn('code-10', function() { resolve(); }); }).then(function() {
    var out = [];
    answers = [[503, { error: 'server' }], [200, { access_token: 'g3', expires_in: 3600 }]];
    return token().then(function(r) { out.push(r); answers = [[500, { error: 'server' }], [500, { error: 'server' }]]; return token(); })
      .then(function(r) { out.push(r); answers = []; return token(); })
      .then(function(r) { out.push(r); answers = [[401, { error: 'signed_out' }]]; return token(); })
      .then(function(r) { out.push(r); return out; });
  });
})()`), [['g3', true, 0], ['error 500', true, 0], ['no connection', true, 0], ['signed_out', false, 0]]);

// ---- More than one Google account. A fake Google: its window gives the account asked
// for, or, when choosing, the one the test says; each account has its own lists. A fake
// cloud keeps each one's session.
await js(`localStorage.setItem('tabandtick-logged-out', '1'); localStorage.removeItem('tabandtick-token'); localStorage.removeItem('tabandtick-tokens'); true`);
await cdp('Page.navigate', { url: base + 'index.html' });
await loaded();
await js(`window.windows = 0; window.choose = ''; window.sessions = {}; window.renewals = 0;
  window.google = { accounts: { oauth2: {
    hasGrantedAllScopes: function() { return true; },
    initCodeClient: function(config) {
      window.lastConfig = config;
      return { requestCode: function() {
        windows++;
        var who = config.select_account || !config.login_hint ? choose : config.login_hint;
        config.callback({ code: 'code-' + who });
      } };
    } } } };
  cloud.signIn = function(code, done) { var who = code.slice(5); sessions[who] = true; done({ access_token: 'token-' + who, expires_in: 3600, scope: '' }, who); };
  cloud.has = function(email) { return !!sessions[email]; };
  cloud.token = function(email, done) { renewals++; done(sessions[email] ? { access_token: 'token-' + email, expires_in: 3600, scope: '' } : null, 'signed_out'); };
  window.signOuts = [];
  cloud.signOut = function(email, forget) { signOuts.push(email + (forget ? ' (forget)' : '')); delete sessions[email]; };
  var realFetch = window.fetch;
  window.fetch = function(url, options) {
    if (String(url).indexOf('userinfo') < 0) return realFetch.apply(this, arguments);
    var who = options.headers.Authorization.replace('Bearer token-', '');
    return Promise.resolve(new Response(JSON.stringify({ email: who, name: who.split('@')[0] })));
  };
  window.send = function(method, path, body, done) {
    var who = (auth.token() || '').replace('token-', ''), name = who.split('@')[0];
    var result = path.indexOf('users/@me/lists') === 0 ? { items: [{ id: name + '-list', title: name + '’s list' }], id: name + '-list' } : { items: [] };
    setTimeout(function() { if (done) done(result); }, 5);
  };
  true`);
const homeNow = () => js(`[$('#home').is(':visible'), $('#header').is(':visible'), $('html').hasClass('home')]`);
check('logged out, the website is Tab & Tick’s home page, not the app', await homeNow(), [true, false, true]);
check('...with, under Log in, a link for a school or work account its admin has blocked, to the page for IT admins, which is there',
  [await js(`$('#home .admin-help a').map(function() { return $(this).is(':visible') + ' ' + $(this).attr('href'); }).get()`),
    await js(`fetch('it-admins/').then(function(r) { return r.text().then(function(page) { return r.status + ' ' + (page.indexOf('<h1>For IT admins</h1>') >= 0); }); })`)],
  [['true it-admins/'], '200 true']);
check('...its video loaded only now: the light one, in light mode', await js(`$('#home video').filter(':visible').map(function() { return $(this).attr('src') + ' ' + $(this).attr('poster'); }).get()`),
  ['img/demo-light.mp4 img/demo-light-poster.png']);
await js(`window.sharedFor = []; window.realStart = shared.start; window.realInCloud = shared.inCloud;
  shared.start = function(done) { sharedFor.push(currentAccount()); setTimeout(done, 5); };
  shared.inCloud = function() { return !!currentAccount() && !window.noCloud; };
  window.realVisible = shared.visibleId; shared.visibleId = function(hub) { return hub === 'abc123' ? 'alex-list' : realVisible(hub); };
  linkToOpen = 'cloud:abc123'; true`);
await js(`localStorage.removeItem('tabandtick-logged-out'); choose = 'alex@example.com'; $('#home .log-in-button').click(); true`);
await wait(400);
check('its Log in button logs in, and the app replaces it', await homeNow(), [false, true, false]);
check('logging in here for the first time, a link to a shared list waits until it’s known who you are, then opens',
  [await js('sharedFor'), await js(`$('#message span').text()`), await js('linkToOpen')], [['alex@example.com'], 'Opened “alex’s list”.', null]);
await js(`noCloud = true; linkToOpen = 'cloud:other'; openLink(); true`);
check('a link with no session with the server asks you to log in again', [await js(`$('#message span').text()`), await js('linkToOpen')], ['To open shared lists, log in again.', 'cloud:other']);
await js(`hideMessage(); openLink(); true`);
check('...once, not each time you come back to the tab', [await js(`$('#message').is(':visible')`), await js('linkToOpen')], [false, 'cloud:other']);
await js(`noCloud = false; linkToOpen = 'cloud:abc123'; handleAuthClick(); true`);
await wait(200);
check('...which then opens it', [await js(`$('#message span').text()`), await js('linkToOpen')], ['Opened “alex’s list”.', null]);
await js(`shared.start = realStart; shared.inCloud = realInCloud; shared.visibleId = realVisible; noCloud = false; hideMessage(); cloud.db = function() { return null; }; true`);
const accountsNow = () => js(`({ lists: $('#lists .name').map(function() { return this.textContent; }).get().join(), others: $('#other-accounts .other-account').map(function() { return $(this).attr('data-email'); }).get(), me: $('#account-email').text(), all: accounts().map(function(a) { return a.email; }) })`);
check('logged in as one account', await accountsNow(), { lists: 'alex’s list', others: [], me: 'alex@example.com', all: ['alex@example.com'] });
check('logging in asks only for what Tab & Tick needs, as the server won’t keep more', await js('lastConfig.include_granted_scopes'), false);
check('...and asks Google to confirm it, so the server is given lasting permission again after logging out',
  await js('lastConfig.prompt'), 'consent');
check('the sign-in is kept, so closing the tab doesn’t log you out', await js(`JSON.parse(localStorage.getItem('tabandtick-token')).token`), 'token-alex@example.com');
await js(`window.expiredAt = windows; auth.expired(function() {}); true`);
await wait(100);
check('once the hour is up, it’s renewed quietly, for the same account, with no window', [await js(`auth.token()`), await js(`windows - expiredAt`)], ['token-alex@example.com', 0]);
// Away for two hours, as with the phone app in the background
await js(`window.realNow = Date.now; window.gets = 0; window.countedSend = send;
  send = function(method, path) { if (path === 'users/@me/lists' || path.indexOf('users/@me/lists?') === 0) gets++; return countedSend.apply(this, arguments); };
  $(window).trigger('blur'); Date.now = function() { return realNow() + 2 * 3600 * 1000; }; true`);
check('back after two hours, the sign-in has run out', await js(`auth.token()`), null);
await js(`window.quietly = renewals; $(window).trigger('focus'); true`);
await wait(300);
check('...so it’s renewed quietly, and your lists are shown as they are now', [await js(`auth.token()`), await js('renewals - quietly'), await js('gets')], ['token-alex@example.com', 1, 1]);
await js(`gets = 0; window.realRenew = cloud.token; cloud.token = function(email, done) { done(null, 'no connection'); };
  $(window).trigger('blur'); Date.now = function() { return realNow() + 4 * 3600 * 1000; }; $(window).trigger('focus'); true`);
await wait(200);
check('if it can’t be renewed, they wait', [await js(`auth.token()`), await js('gets')], [null, 0]);
await js(`window.realAsk = handleAuthClick; window.askedTo = 0; handleAuthClick = function() { askedTo++; }; newTask(cardFor('alex-list')); true`);
check('a new task can be started all the same, as from the widget, without Google’s sign-in page: it’s renewed as it’s saved',
  [await js('askedTo'), await js(`$(document.activeElement).is('.claire .todo')`)], [0, true]);
await js(`handleAuthClick = realAsk; document.activeElement.blur(); true`);
await wait(50);
await js(`cloud.token = realRenew; true`);
await click(700, 500);
await wait(300);
check('...for a tap, which renews it', [await js(`auth.token()`), await js('gets')], ['token-alex@example.com', 1]);
await js(`Date.now = realNow; send = countedSend; hideMessage(); true`);
// Lists that were shared last time show so at once, before the server has said
await js(`localStorage.setItem('tabandtick-copies:alex@example.com', JSON.stringify({ 'alex-list': ['hub1', false] }));
  shared.start = function() {}; resetSession(); useAccount('alex@example.com'); true`);
await wait(300);
check('a shared list is shown as one as soon as it’s shown, with who’s changed what since', await js(`(function() { var c = cardFor('alex-list');
  return [c.hasClass('shared'), $('#lists .shared-icon').length, c.find('[data-list-do=delete]').text(), c[0].seenBefore > 0]; })()`), [true, 1, 'Leave list', true]);
check('...and has its link, though the server hasn’t said', await js(`shared.link('alex-list').split('#')[1]`), 'list=hub1');
await js(`deleteList('alex-list'); true`);
check('...and to leave it, with no session with the server, you’re asked to log in, rather than nothing', [await js(`$('#message span').text()`), await js(`$('#dialog').prop('open')`)], ['To leave a shared list, log in again.', false]);
await js(`hideMessage(); shareList('alex-list'); true`);
check('...as to share it', [await js(`$('#message span').text()`), await js(`$('#share').prop('open')`)], ['To share lists, log in again.', false]);
await js(`hideMessage(); true`);
await js(`localStorage.removeItem('tabandtick-copies:alex@example.com'); shared.start = realStart; resetSession(); useAccount('alex@example.com'); true`);
await wait(300);
// Logging in again, when the hour's up and it can't be renewed, as someone else
await js(`window.realInit = google.accounts.oauth2.initCodeClient;
  google.accounts.oauth2.initCodeClient = function(config) { return { requestCode: function() { config.callback({ code: 'code-kim@example.com' }); } }; };
  window.realSwitch = switchAccount; switchAccount = function(email) { window.tokenThen = auth.token(); realSwitch(email); };
  handleAuthClick(); true`);
await wait(600);
check('...having saved and deleted what was still to be, with the first one’s sign-in', await js('tokenThen'), 'token-alex@example.com');
await js(`switchAccount = realSwitch; true`);
check('logging in again as someone else switches to their lists, not mixing the two', [await accountsNow(), await js('auth.token()'), await js('currentAccount()')],
  [{ lists: 'kim’s list', others: ['alex@example.com'], me: 'kim@example.com', all: ['alex@example.com', 'kim@example.com'] }, 'token-kim@example.com', 'kim@example.com']);
await js(`google.accounts.oauth2.initCodeClient = realInit; logOut(); true`);
await wait(400);
check('...and the first’s are as they were', [await accountsNow(), await js('auth.token()')], [{ lists: 'alex’s list', others: [], me: 'alex@example.com', all: ['alex@example.com'] }, 'token-alex@example.com']);
await js(`google.accounts.oauth2.initCodeClient = function(config) { return { requestCode: function() { config.callback({ code: 'code-kim@example.com' }); } }; };
  window.wentOn = false; allowServer(function() { wentOn = true; }); true`);
await wait(600);
check('so does pressing Allow and choosing someone else', [await accountsNow(), await js('auth.token()'), await js('wentOn')],
  [{ lists: 'kim’s list', others: ['alex@example.com'], me: 'kim@example.com', all: ['alex@example.com', 'kim@example.com'] }, 'token-kim@example.com', false]);
await js(`google.accounts.oauth2.initCodeClient = realInit; logOut(); true`);
await wait(400);
await js(`signOuts = []; true`);
check('the menu offers another account', await js(`$('#add-account').is(':visible') || $('#add-account').css('display') !== 'none'`), true);
await js(`choose = 'sam@example.com'; $('#add-account').click(); true`);
await wait(400);
check('adding one shows its lists, and lists the first', await accountsNow(), { lists: 'sam’s list', others: ['alex@example.com'], me: 'sam@example.com', all: ['alex@example.com', 'sam@example.com'] });
check('...with its name and email lined up on the left in the menu, not centred as the name under an assigned task is', await js(`(function() {
  var who = getComputedStyle($('#other-accounts .other-account .who')[0]);
  return [who.alignItems === 'center', who.marginRight, who.flexDirection];
})()`), [false, '0px', 'column']);
check('...having asked which account, and for lasting permission', await js('lastConfig.prompt'), 'select_account consent');
await js(`showList('sam-list', false); true`);
await wait(200);
const windowsBefore = await js('windows');
await js(`$('#other-accounts .other-account').first().click(); true`);
await wait(400);
check('switching back is at once, without Google’s window', [await accountsNow(), await js('windows') - windowsBefore],
  [{ lists: 'alex’s list', others: ['sam@example.com'], me: 'alex@example.com', all: ['alex@example.com', 'sam@example.com'] }, 0]);
// Another tab switches to Sam: this one's still Alex's
await js(`localStorage.setItem('tabandtick-account', JSON.stringify('sam@example.com')); loggedInAgain(); true`);
await wait(400);
check('switching in another tab leaves this one as it is, when its sign-in’s renewed too', [await js('currentAccount()'), await js('auth.token()'), (await accountsNow()).lists], ['alex@example.com', 'token-alex@example.com', 'alex’s list']);
check('...and the other, opened again, has its own sign-in, not the one just renewed here', await js(`(function() {
  document.head.appendChild = function() {}; // not Google's own script, in place of the fake
  var other = webAuth(), ok = null;
  delete document.head.appendChild;
  other.hint('sam@example.com');
  other.silent(function(yes) { ok = yes; });
  return [ok, other.token()];
})()`), [true, 'token-sam@example.com']);
check('logged out of in another tab, there’s no account here, so nothing logs it in again', await js(`(function() {
  var all = accounts();
  accounts(all.filter(function(a) { return a.email !== 'alex@example.com'; }));
  var here = currentAccount();
  accounts(all);
  return [here, currentAccount()];
})()`), ['', 'alex@example.com']);
await js(`localStorage.setItem('tabandtick-account', JSON.stringify('alex@example.com')); true`);
check('each account has its own hidden lists', await js(`$('#lists input').map(function() { return this.checked; }).get()`), [true]);
await js(`switchAccount('sam@example.com'); true`);
await wait(400);
check('...and Sam’s stay hidden', [await js(`$('#lists input').map(function() { return this.checked; }).get()`), await js(`$('#none-shown').is(':visible')`)], [[false], true]);
// A phone has no sidebar: a last tab opens the lists, to show a hidden one again
await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await wait(300);
const phoneTabs = () => js(`$('#list-tabs .tab:visible').map(function() { return $(this).text(); }).get()`);
check('on a phone, a hidden list leaves a Hidden lists tab', await phoneTabs(), ['New list', 'Hidden lists']);
await click(...(await box(`$('#list-tabs .hidden-tab')[0]`)).slice(0, 2));
check('...which opens the lists, under the tabs', await js(`[$('#side').is(':visible'), $('#side')[0].getBoundingClientRect().top >= $('#list-tabs')[0].getBoundingClientRect().bottom, $('.hidden-tab').attr('aria-expanded')]`),
  [true, true, 'true']);
await click(...(await box(`$('#lists input')[0]`)).slice(0, 2));
await wait(300);
check('...where ticking it shows it, on screen, and the tab goes', [await phoneTabs(), await js(`$('#list-tabs .tab.on').text()`), await js(`$('#none-shown').is(':visible')`)],
  [['Today', 'sam’s list', 'New list'], 'sam’s list', false]);
await click(...(await box(`$('#header h1')[0]`)).slice(0, 2));
check('tapping outside closes them', await js(`$('#side').is(':visible')`), false);
await click(...(await box(`$('.card.current .card-head .more')[0]`)).slice(0, 2));
await click(...(await box(`$('.card.current [data-list-do=hide]')[0]`)).slice(0, 2));
await wait(300);
check('hidden on the phone itself, it’s under Hidden lists again', await phoneTabs(), ['New list', 'Hidden lists']);
await cdp('Emulation.clearDeviceMetricsOverride');
await wait(200);
await js(`logOut(); true`);
await wait(400);
check('logging out of one goes to the other', await accountsNow(), { lists: 'alex’s list', others: [], me: 'alex@example.com', all: ['alex@example.com'] });
await js(`logOut(); true`);
await wait(300);
check('logging out ends the cloud sessions too', await js(`Object.keys(sessions)`), []);
check('...telling the server once each, without forgetting, so shared lists stay in sync', await js('signOuts'), ['sam@example.com', 'alex@example.com']);
check('logging out of the last shows the home page again', [await homeNow(), await js(`loggedOut()`), await js(`accounts().length`)], [[true, false, true], true, 0]);

// ---- Allow, for the server to add to your Google Tasks: logging in again makes a new
// session with the server, which what's next waits for
await js(`window.realAllow = auth.allowServer; window.realReady = cloud.ready; window.steps = [];
  auth.allowServer = function(email, done) { done(true); };
  cloud.ready = function(email, done) { steps.push('waits'); window.sessionMade = done; };
  currentAccount('alex@example.com');
  allowServer(function() { steps.push('goes on'); }); true`);
check('Allow waits for the server’s new session', await js('steps'), ['waits']);
await js(`sessionMade(); auth.allowServer = realAllow; cloud.ready = realReady; currentAccount(''); true`);
check('...then goes on', await js('steps'), ['waits', 'goes on']);

// ---- Deleting your account, from the account menu (functions/delete-account)
await js(`localStorage.removeItem('tabandtick-logged-out'); choose = 'alex@example.com'; $('#home .log-in-button').click(); true`);
await wait(400);
await js(`window.deletes = [];
  cloud.deleteAccount = function(email, done) { deletes.push(email); window.deleteDone = function(ok, reason) { if (ok) delete sessions[email]; done(ok, reason); }; };
  $('#account-button').click(); $('#delete-account-button').click(); true`);
check('Delete account asks first, saying what goes and what stays', await js(`[$('#dialog').prop('open'), $('#dialog h2').text(),
  $('#dialog p').text().indexOf('alex@example.com') > 0, /Google Tasks stay there/.test($('#dialog p').text()), $('#dialog .ok').text(), $('#dialog .ok').hasClass('danger')]`),
  [true, 'Delete your Tab & Tick account?', true, true, 'Delete account', true]);
await js(`$('#dialog .ok').click(); true`);
await wait(200);
check('...then asks the server to delete it', [await js('deletes'), await js(`$('#message span').text()`)], [['alex@example.com'], 'Deleting your account…']);
await js(`deleteDone(false, 'error 500'); true`);
check('if the server can’t, it says so, and you stay logged in', [await js(`$('#message span').text()`), await accountsNow()],
  ['Could not delete your account.', { lists: 'alex’s list', others: [], me: 'alex@example.com', all: ['alex@example.com'] }]);
await js(`$('#account-button').click(); $('#delete-account-button').click(); $('#dialog .ok').click(); true`);
await wait(200);
await js(`deleteDone(true); true`);
await wait(300);
check('once it’s deleted, you’re logged out, and told your tasks are still in Google Tasks',
  [await homeNow(), await js(`accounts().length`), await js(`$('#message span').text()`)],
  [[true, false, true], 0, 'Your Tab & Tick account is deleted. Your tasks are still in Google Tasks.']);

// ---- The home page from the start: the page decides before it's drawn, from whether
// this browser was logged in, so the app doesn't flash up first, or the home page
const homeProbe = await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `document.addEventListener('DOMContentLoaded', function() { window.homeAtStart = document.documentElement.classList.contains('home'); });` });
await cdp('Page.reload');
await loaded();
check('logged out, it opens on the home page', [await js('homeAtStart'), await homeNow()], [true, [true, false, true]]);
await js(`localStorage.setItem('tabandtick-token', JSON.stringify({ token: 'token-alex@example.com', until: 0, scope: '' })); localStorage.removeItem('tabandtick-logged-out'); true`);
await cdp('Page.reload');
await loaded();
check('logged in before, it opens on the app', await js('homeAtStart'), false);
await js(`localStorage.clear(); true`);
await cdp('Page.navigate', { url: base + '#list=abc123' }); // tabandtick.com/#list=…, as Copy link made before /join/
await loaded();
check('a link to a shared list, logged out: the home page says to log in for it', [await js('homeAtStart'), await js(`$('#home .invite').is(':visible')`), await js('linkToOpen'), await js('location.hash')],
  [true, true, 'cloud:abc123', '']);
await cdp('Page.navigate', { url: base + 'join/#list=abc123' }); // as Copy link makes: it opens the phone apps, if they're there
await loaded();
check('a link to a shared list at /join/ goes on to the list, without the app', [await js('location.pathname'), await js(`$('#home .invite').is(':visible')`), await js('linkToOpen')],
  ['/', true, 'cloud:abc123']);
await cdp('Page.navigate', { url: base + 'app/#list=abc123' }); // the old address, as the extension's Copy link made before 1.1.7
await loaded();
check('a link to the old address goes on to the same shared list', [await js('location.pathname'), await js(`$('#home .invite').is(':visible')`), await js('linkToOpen')],
  ['/', true, 'cloud:abc123']);
await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: homeProbe.result.identifier });

// ---- The extension: Chrome's account through Chrome, others through Google's page for
// extensions. A fake of both: Chrome's is main@, and Google's page answers with the
// account asked for, or when choosing, the one the test says; prompt=none fails if told to.
const fakeChrome = await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
  window.flows = []; window.chooseNext = ''; window.googleSession = true; window.chromeCalls = []; window.idFlows = []; window.codeFlows = [];
  window.chrome = { runtime: {}, identity: {
    getAuthToken: function(options, done) {
      chromeCalls.push((options.interactive ? 'ask ' : 'silent ') + options.scopes.length);
      var drive = options.scopes.indexOf('https://www.googleapis.com/auth/drive.file') >= 0;
      done({ token: 'token-main@example.com' + (drive ? '+drive' : ''), grantedScopes: options.scopes });
    },
    removeCachedAuthToken: function(options, done) { done(); },
    getRedirectURL: function() { return 'https://fake.chromiumapp.org/'; },
    launchWebAuthFlow: function(options, done) {
      var q = new URLSearchParams(options.url.split('?')[1]);
      if (q.get('response_type') === 'code') { // for the server's permission to keep shared lists in Google Tasks
        codeFlows.push([q.get('prompt'), q.get('access_type'), q.get('login_hint')]);
        return setTimeout(function() { done('https://fake.chromiumapp.org/?code=code-' + q.get('login_hint')); }, 5);
      }
      if (q.get('response_type') === 'id_token') { // for a session with Tab & Tick's server
        idFlows.push({ how: (q.get('prompt') || 'ask') + ' ' + q.get('login_hint'), scope: q.get('scope'), nonce: q.get('nonce'), client: q.get('client_id') });
        return setTimeout(function() { done('https://fake.chromiumapp.org/#id_token=id-' + q.get('login_hint')); }, 5);
      }
      flows.push((q.get('prompt') || 'ask') + ' ' + (q.get('login_hint') || '-'));
      if (q.get('prompt') === 'none' && !googleSession) return setTimeout(function() { done('https://fake.chromiumapp.org/#error=interaction_required'); }, 5);
      var who = q.get('prompt') === 'select_account' ? chooseNext : q.get('login_hint');
      setTimeout(function() { done('https://fake.chromiumapp.org/#access_token=token-' + who + '&expires_in=3600&scope=' + encodeURIComponent(q.get('scope'))); }, 5);
    }
  } };` });
await js(`localStorage.clear(); true`);
await cdp('Page.navigate', { url: base + 'index.html' });
await loaded(800);
await js(`var realFetch = window.fetch;
  window.fetch = function(url, options) {
    if (String(url).indexOf('userinfo') < 0) return realFetch.apply(this, arguments);
    var who = options.headers.Authorization.replace('Bearer token-', '').replace('+drive', '');
    return Promise.resolve(new Response(JSON.stringify({ email: who, name: who.split('@')[0] })));
  };
  window.idTokens = [];
  cloud.withIdToken = function(email, idToken, raw, done) {
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw)).then(function(hash) {
      idTokens.push({ email: email, idToken: idToken, hashed: Array.prototype.map.call(new Uint8Array(hash), function(b) { return ('0' + b.toString(16)).slice(-2); }).join('') });
      done(false);
    });
  };
  window.send = function(method, path, body, done) {
    var who = (auth.token() || '').replace('token-', '').replace('+drive', ''), name = who.split('@')[0];
    var result = path.indexOf('users/@me/lists') === 0 ? { items: [{ id: name + '-list', title: name + '’s list' }], id: name + '-list' } : { items: [] };
    setTimeout(function() { if (done) done(result); }, 5);
  };
  tasksLoaded = false; checkAuth(); true`);
await wait(500);
const ext = () => js(`({ lists: $('#lists .name').map(function() { return this.textContent; }).get().join(), me: $('#account-email').text(), others: $('#other-accounts .other-account').map(function() { return $(this).attr('data-email'); }).get() })`);
check('the sign-in screen the extension shows (#welcome) links to the page for IT admins too, in a new tab', await js(`$('#welcome .admin-help a').map(function() { return this.href + ' ' + this.target; }).get()`),
  ['https://tabandtick.com/it-admins/ _blank']);
check('the extension signs in with Chrome’s account, without asking', [await ext(), await js('chromeCalls.every(function(c) { return c.indexOf("silent") === 0; })')], [{ lists: 'main’s list', me: 'main@example.com', others: [] }, true]);
check('and offers to add another, and to share', await js(`[$('body').hasClass('can-switch'), $('body').hasClass('can-share')]`), [true, true]);
check('it asks Google, quietly, who it is, for a session with Tab & Tick’s server', await js(`idFlows.map(function(f) { return [f.how, f.scope, f.client === CLIENT_ID]; })`), [['none main@example.com', 'openid email profile', true]]);
check('and hands that to the server, with the nonce Google was given', await js(`idTokens.map(function(t) { return [t.email, t.idToken, t.hashed === idFlows[0].nonce]; })`), [['main@example.com', 'id-main@example.com', true]]);
await js(`window.allowed = []; cloud.allow = function(code, redirect, done) { allowed.push([code, redirect]); done(true); };
  auth.allowServer('main@example.com', function(ok) { window.allowOk = ok; }); true`);
await wait(100);
check('allowing the server to keep shared lists in Google Tasks asks Google for a code, which the server swaps', [await js('allowOk'), await js('codeFlows'), await js('allowed')],
  [true, [['consent', 'offline', 'main@example.com']], [['code-main@example.com', 'https://fake.chromiumapp.org/']]]);
await js(`window.realDelete = cloud.deleteAccount; window.realSession = auth.cloudSession; window.realEnd = endSession; window.steps = [];
  cloud.deleteAccount = function(email, done) { steps.push('delete ' + email); steps.length < 3 ? done(false, 'signed_out') : done(true); };
  auth.cloudSession = function(email, interactive, done) { steps.push((interactive ? 'ask ' : 'quietly ') + email); done(true); };
  endSession = function() { steps.push('logged out'); };
  deleteAccount(); $('#dialog .ok').click(); true`);
await wait(300);
check('deleting the account with no session with the server: Google’s page makes one first', await js('steps'),
  ['delete main@example.com', 'ask main@example.com', 'delete main@example.com', 'logged out']);
await js(`steps = []; auth.cloudSession = function(email, interactive, done) { steps.push('ask'); done(false); }; deleteAccount(); $('#dialog .ok').click(); true`);
await wait(300);
check('...and if that’s closed, it says so', [await js('steps'), await js(`$('#message span').text()`)],
  [['delete main@example.com', 'ask'], 'Could not delete your account: couldn’t connect to Tab & Tick’s server. Try again later.']);
await js(`cloud.deleteAccount = realDelete; auth.cloudSession = realSession; endSession = realEnd; hideMessage(); true`);
await js(`chooseNext = 'work@example.com'; $('#add-account').click(); true`);
await wait(500);
check('adding one goes through Google’s page, choosing the account', [await ext(), await js('flows')], [{ lists: 'work’s list', me: 'work@example.com', others: ['main@example.com'] }, ['select_account -']]);
await js(`flows = []; chromeCalls = []; switchAccount('main@example.com'); true`);
await wait(400);
check('switching back to Chrome’s account asks Chrome, quietly', [await ext(), await js('chromeCalls'), await js('flows')], [{ lists: 'main’s list', me: 'main@example.com', others: ['work@example.com'] }, ['silent 3'], []]);
await js(`switchAccount('work@example.com'); true`);
await wait(400);
check('switching to the added one uses its token, if fresh', [await ext(), await js('flows')], [{ lists: 'work’s list', me: 'work@example.com', others: ['main@example.com'] }, []]);
await js(`auth.expired(function(ok) { window.renewed = ok; }); true`);
await wait(200);
check('once its hour is up, it renews without asking', [await js('renewed'), await js('flows'), await js('auth.token()')], [true, ['none work@example.com'], 'token-work@example.com']);
await js(`flows = []; googleSession = false; auth.expired(function(ok) { window.renewed2 = ok; }); true`);
await wait(200);
check('...unless that account is no longer signed in to Google in Chrome', [await js('renewed2'), await js('flows')], [false, ['none work@example.com']]);
await js(`flows = []; auth.silent(function(ok) { window.silentWork = ok; }); true`);
await wait(200);
check('...when a new tab can’t sign it in quietly, it doesn’t open Google’s page, so it shows Log in', [await js('silentWork'), await js('flows')], [false, ['none work@example.com']]);
await js(`flows = []; auth.login(function(ok) { window.loginWork = ok; }); true`);
await wait(200);
check('...where Log in opens Google’s page for it', [await js('loginWork'), await js('flows'), await js('auth.token()')],
  [true, ['none work@example.com', 'ask work@example.com'], 'token-work@example.com']);
await js(`googleSession = true; switchAccount('main@example.com'); true`);
await wait(400);
await js(`chooseNext = 'main@example.com'; $('#add-account').click(); true`);
await wait(500);
check('choosing Chrome’s own account when adding one leaves it to Chrome', [(await ext()).me, await js(`stored('tabandtick-using')`), await js(`Object.keys(stored('tabandtick-tokens'))`)], ['main@example.com', '', ['work@example.com']]);
await js(`window.realGet = chrome.identity.getAuthToken; window.refuse = 2; chromeCalls = [];
  chrome.identity.getAuthToken = function(options, done) {
    if (refuse-- <= 0) return realGet(options, done);
    chromeCalls.push('refused');
    chrome.runtime.lastError = { message: 'not now' };
    done();
    delete chrome.runtime.lastError;
  };
  auth.silent(function(ok) { window.silentMain = ok; }); true`);
await wait(1800);
check('if Chrome can’t give its token for a moment, it’s asked again, quietly', [await js('silentMain'), await js('chromeCalls')], [true, ['refused', 'refused', 'silent 3']]);
await js(`refuse = 99; chromeCalls = []; auth.silent(function(ok) { window.silentMain = ok; }); true`);
await wait(4600);
check('...but not for ever: then it shows Log in', [await js('silentMain'), await js('chromeCalls.length')], [false, 4]);
await js(`chrome.identity.getAuthToken = realGet; true`);
await js(`window.chromeAnswers = []; chrome.identity.getAuthToken = function(options, done) { chromeAnswers.push(done); };
  auth.silent(function(ok) { window.lateMain = ok; }); auth.use('work@example.com', function() {});
  chromeAnswers[0]({ token: 'token-main@example.com', grantedScopes: [] }); true`);
await wait(100);
check('Chrome’s token coming after you’ve switched account isn’t used for the other one', [await js('lateMain'), await js('auth.token()')], [false, 'token-work@example.com']);
await js(`window.flowAnswer = null; chrome.identity.launchWebAuthFlow = function(options, done) { flowAnswer = done; };
  auth.expired(function() {}); auth.logout(); auth.forget('work@example.com');
  flowAnswer('https://fake.chromiumapp.org/#access_token=token-work@example.com&expires_in=3600&scope='); true`);
check('...nor is one that comes after logging out kept', [await js('auth.token()'), await js(`localStorage.getItem('tabandtick-tokens').indexOf('token-work') < 0`)], [null, true]);
await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: fakeChrome.result.identifier });

// ---- The website: answers that come late, and staying logged in once the server's lost its permission
await js(`localStorage.clear(); localStorage.setItem('tabandtick-logged-out', '1'); true`);
await cdp('Page.navigate', { url: base + 'index.html' });
await loaded();
await js(`localStorage.clear(); window.prompts = []; window.keptNow = false; window.hasNow = { 'a@example.com': true, 'b@example.com': true }; window.cloudAsked = {};
  window.google = { accounts: { oauth2: { hasGrantedAllScopes: function() { return true; },
    initCodeClient: function(config) { return { requestCode: function() { prompts.push(config.prompt || 'none'); config.callback({ code: 'c' }); } }; } } } };
  cloud.signIn = function(code, done) { done({ access_token: 'from-window', expires_in: 100, scope: '', kept: keptNow }, 'a@example.com'); };
  cloud.has = function(email) { return !!hasNow[email]; };
  cloud.signOut = function(email) { delete hasNow[email]; };
  cloud.token = function(email, done) { cloudAsked[email] = done; };
  true`);
await js(`auth.hint('a@example.com'); auth.silent(function() {}); auth.use('b@example.com', function(ok) { window.switched = ok; });
  cloudAsked['a@example.com']({ access_token: 'token-a', expires_in: 3600 });
  if (cloudAsked['b@example.com']) cloudAsked['b@example.com']({ access_token: 'token-b', expires_in: 3600 }); true`);
check('switching account while the other’s token is on its way gets its own, with no window', [await js('switched'), await js('auth.token()'), await js('prompts')], [true, 'token-b', []]);
await js(`auth.expired(function() {}); auth.logout(); auth.forget('b@example.com'); if (cloudAsked['b@example.com']) cloudAsked['b@example.com']({ access_token: 'token-late', expires_in: 3600 }); true`);
check('a token that comes after logging out isn’t kept in the browser', [await js('auth.token()'), await js(`JSON.stringify(localStorage).indexOf('token-late') < 0`)], [null, true]);
await js(`hasNow = {}; auth.hint('a@example.com'); auth.login(function() {}); prompts = []; keptNow = true; auth.renew(); auth.renew(); true`);
check('if the server has no lasting permission, renewing asks for it, once', await js('prompts'), ['consent', 'none']);
await js(`localStorage.setItem('tabandtick-account', JSON.stringify('a@example.com')); prompts = [];
  showMessage('Log in again.', 'Log in', function() { prompts.push('the button'); }); true`);
await click(...(await box(`$('#message button')[0]`)).slice(0, 2));
await wait(100);
check('a Log in button opens one window, not a second to renew', await js('prompts'), ['the button']);
await js(`var outcome = []; window.outcome = outcome; window.hereNow = { kind: 'web', address: 'x' };
  reminders.here = function() { return hereNow; }; reminders.forget = function() { hereNow = null; };
  cloud.signOut = function() { outcome.push(reminders.here()); };
  auth.silent = function(done) { window.lateSignIn = done; }; window.start = function() { outcome.push('showed lists'); };
  accounts([{ email: 'a@example.com', name: 'A', picture: '' }]); currentAccount('a@example.com'); auth.hint('a@example.com');
  checkAuth(); endSession(); lateSignIn(true); true`);
check('logging out tells the server which device, and a sign-in that answers after it shows nothing', [await js('outcome'), await js('loggedOut()')], [[{ kind: 'web', address: 'x' }], true]);
await js(`localStorage.clear(); window.reloads = 0; window.loadAgain = function() { reloads++; };
  accounts([{ email: 'a@example.com', name: 'A', picture: '' }, { email: 'b@example.com', name: 'B', picture: '' }]); currentAccount('a@example.com'); true`);
// Another tab of the same site: a frame, whose changes this page hears of as another tab's
await js(`new Promise(function(resolve) { var f = document.createElement('iframe'); f.src = 'style.css'; f.onload = function() { window.other = f.contentWindow.localStorage; resolve(true); }; document.body.append(f); })`);
await js(`other.setItem('tabandtick-accounts', JSON.stringify([{ email: 'a@example.com', name: 'A', picture: '' }])); true`);
await wait(500);
check('logging out of another account in another tab leaves this one', await js('reloads'), 0);
await js(`kept.lists([{ id: 'K1', title: 'Shopping' }]); other.setItem('tabandtick-accounts', '[]'); true`);
await wait(1500);
check('logging out of this one in another tab loads this tab again, and its lists aren’t kept', [await js('reloads'), await js(`localStorage.getItem('tabandtick-kept:a@example.com')`)], [1, null]);
await js(`localStorage.clear(); true`);

// ---- Opening with a kept copy: it shows at once, while the sign-in is slow, and what's
// done meanwhile waits for it.
async function openSlowly() {
  await js(`localStorage.clear(); localStorage.setItem('tabandtick-logged-out', '1'); true`);
  await cdp('Page.navigate', { url: base + 'index.html' });
  await loaded();
  await js(`localStorage.clear();
    localStorage.setItem('tabandtick-account', JSON.stringify('sam@example.com'));
    localStorage.setItem('tabandtick-accounts', JSON.stringify([{ email: 'sam@example.com', name: 'Sam', picture: '' }]));
    localStorage.setItem('tabandtick-kept:sam@example.com', JSON.stringify({ email: 'sam@example.com', at: Date.now() - 60000,
      lists: [{ id: 'K1', title: 'Shopping' }], tasks: { K1: [{ id: 'ka', title: 'Milk', position: '1' }, { id: 'kb', title: 'Bread', position: '2' }] } }));
    window.asked = []; window.tokenNow = null; window.askedSignIn = 0;
    window.google = [{ id: 'ka', title: 'Milk', position: '1', status: 'needsAction' }, { id: 'kb', title: 'Bread', position: '2', status: 'needsAction' }, { id: 'kn', title: 'New elsewhere', position: '3', status: 'needsAction' }];
    auth.token = function() { return tokenNow; };
    window.answerSignIn = null;
    auth.silent = function(done) { askedSignIn++; window.answerSignIn = window.answerSignIn || done; };
    window.fetch = function(url, options) {
      url = String(url); options = options || {};
      var say = function(body) { return Promise.resolve(new Response(JSON.stringify(body))); };
      if (url.indexOf('userinfo') >= 0) return say({ email: 'sam@example.com', name: 'Sam' });
      if (url.indexOf(API) !== 0 || url === API) return say({});
      var path = url.slice(API.length), method = options.method || 'GET';
      asked.push(method + ' ' + path.split('?')[0] + ' ' + options.headers.Authorization);
      if (method === 'PATCH') {
        var task = google.filter(function(t) { return t.id === path.split('/').pop(); })[0];
        return say(Object.assign(task, JSON.parse(options.body)));
      }
      if (path.indexOf('users/@me/lists/@default') === 0) return say({ id: 'K1' });
      if (path.indexOf('users/@me/lists') === 0) return say({ items: [{ id: 'K1', title: 'Shopping' }] });
      return say({ items: google });
    };
    checkAuth(); true`);
}
const openTitles = () => js(`$('.claire .todo').map(function() { return this.value; }).get().join()`);
await openSlowly();
check('opening with a kept copy shows it at once, before the sign-in answers, with no Loading or message', [await openTitles(), await js(`$('#status').text()`), await js(`$('#message').is(':visible')`), await js('asked')],
  ['Milk,Bread', '', false, []]);
await js(`var milk = $('.claire .todo').first(); milk.val('Oat milk'); saveTask(milk); true`);
await wait(200);
check('...an edit meanwhile isn’t sent without a sign-in, and is kept in the browser', [await js('asked'), await js(`stored('tabandtick-waiting:sam@example.com').changes.map(function(c) { return c.change.title; })`)], [[], ['Oat milk']]);
await js(`tokenNow = 'good'; answerSignIn(true); true`);
await wait(4500);
check('...signed in, it’s sent once, and Google’s tasks replace the copy', [await js(`asked.filter(function(a) { return a.indexOf('PATCH') === 0; })`), await openTitles(), await js('keptShown')],
  [['PATCH lists/K1/tasks/ka Bearer good'], 'Oat milk,Bread,New elsewhere', 0]);
check('...with nothing left waiting, and every request signed in', [await js('waiting.any()'), await js(`asked.every(function(a) { return / Bearer good$/.test(a); })`)], [false, true]);
await openSlowly();
await js(`answerSignIn(false, 'refused'); true`);
await wait(300);
check('if the sign-in fails, the lists stay, with Log in', [await openTitles(), await js(`$('#message span').text() === KEPT_LOG_IN`), await js(`$('#message button').text()`)], ['Milk,Bread', true, 'Log in']);
await js(`tokenNow = 'good'; refreshAll(); true`);
await wait(500);
check('...and once it’s signed in again, Google’s replace them and the message goes', [await openTitles(), await js(`$('#message').is(':visible') && $('#message span').text() === KEPT_LOG_IN`)], ['Milk,Bread,New elsewhere', false]);
await openSlowly();
await js(`newTask(cardFor('K1')); tokenNow = 'good'; answerSignIn(true); true`);
await wait(6000);
const typing = await openTitles();
await js(`$('.claire .todo').first().parent().remove(); true`);
await wait(3800);
check('a new task being typed isn’t lost to Google’s lists, which come once it’s done', [typing, await openTitles()], [',Milk,Bread', 'Milk,Bread,New elsewhere']);

// ---- In Tab & Tick's iPhone and Android app (mobile/), which shows this page and sets
// window.tabandtickApp before it loads. Google won't sign in inside the app, so the page
// asks the app to open Google's page in the phone's browser, which comes back through
// tabandtick.com/signed-in/ with a code that's no use without this page's secret (PKCE).
const fakeApp = await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
  window.tabandtickApp = { platform: 'ios', version: '1.0.0', post: function(m) { (window.appPosts = window.appPosts || []).push(m); } };` });
await js(`localStorage.clear(); localStorage.setItem('tabandtick-logged-out', '1'); true`);
await cdp('Page.navigate', { url: base + 'index.html' });
await loaded();
check('in the app, the page knows, and offers no Chrome Web Store, nor the app itself', await js(`[document.documentElement.classList.contains('in-app'),
  $('#home a').filter(function() { return /chromewebstore|apps\\.apple\\.com|play\\.google\\.com/.test(this.href); }).is(':visible'), $('#home .get-app').is(':visible')]`), [true, false, false]);
check('the app’s address for reminders goes to them', await js(`(function() {
  var got = [], was = reminders.fromApp;
  reminders.fromApp = function(m) { got.push(m.kind + ' ' + m.token); };
  tabandtickApp.tell({ type: 'push', kind: 'ios', token: 'abc' });
  reminders.fromApp = was;
  return got;
})()`), ['ios abc']);
check('...nor Print, which an app can’t do, nor a theme, until the app’s bars can follow it', await js(`[$('[data-list-do=print]').first().css('display'), $('#account .theme-choice').filter(function() { return $(this).css('display') !== 'none'; }).length]`), ['none', 0]);
check('...and in the iPhone app the home page’s video stays a still picture, as iOS would play it full screen', await js(`$('#home video').filter(':visible').map(function() { return [$(this).attr('poster'), !!$(this).attr('src'), this.paused]; }).get()`),
  ['img/demo-light-poster.png', false, true]);
await js(`window.signIns = [];
  cloud.signIn = function(code, done, from) { signIns.push([code, from]); done({ access_token: 'app-token', expires_in: 3600, scope: '', kept: true }, 'alex@example.com'); };
  auth.login(function(ok, reason) { window.loginResult = [ok, reason]; }); true`);
await wait(100);
const asked = await js(`(function() {
  var m = appPosts[0], u = new URL(m.url), q = u.searchParams;
  window.askedState = q.get('state'); window.askedChallenge = q.get('code_challenge'); window.askedId = m.id;
  return [m.type, u.origin + u.pathname, q.get('client_id') === CLIENT_ID, q.get('redirect_uri'), q.get('response_type'), q.get('access_type'), q.get('prompt'),
    q.get('code_challenge_method'), /^app-[\\w-]{20,}$/.test(q.get('state')), q.get('scope') === SCOPES];
})()`);
check('logging in asks the app to open Google’s page, coming back to tabandtick.com/signed-in/, with PKCE', asked,
  ['signIn', 'https://accounts.google.com/o/oauth2/v2/auth', true, 'https://tabandtick.com/signed-in/', 'code', 'offline', 'consent', 'S256', true, true]);
await js(`tabandtickApp.answer(askedId, 'tabandtick://signed-in?state=' + askedState + 'x&code=stolen&scope=' + encodeURIComponent(SCOPES)); true`);
check('a code for another sign-in isn’t taken', [await js('loginResult'), await js('signIns.length')], [[false, 'not this sign-in'], 0]);
await js(`appPosts = []; auth.login(function(ok, reason) { window.loginResult = [ok, reason]; }); true`);
await wait(100);
await js(`(function() { var q = new URL(appPosts[0].url).searchParams; window.askedState = q.get('state'); window.askedChallenge = q.get('code_challenge');
  tabandtickApp.answer(appPosts[0].id, 'tabandtick://signed-in?state=' + askedState + '&code=c1&scope=' + encodeURIComponent(SCOPES)); })(); true`);
await wait(100);
check('the app brings back the code: the server gets it with the secret and where it came back to', await js(`(function() {
  var from = signIns[0][1];
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(from.verifier)).then(function(h) {
    var challenge = btoa(String.fromCharCode.apply(null, new Uint8Array(h))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
    return [loginResult, signIns[0][0], from.redirect, challenge === askedChallenge, auth.token()];
  });
})()`), [[true, ''], 'c1', 'https://tabandtick.com/signed-in/', true, 'app-token']);
await js(`appPosts = []; auth.login(function(ok, reason) { window.loginResult = [ok, reason]; }); true`);
await wait(100);
await js(`tabandtickApp.answer(appPosts[0].id, null); true`);
check('closing Google’s page logs nothing in', await js('loginResult'), [false, 'closed']);
// Android's app takes a step in the page's history (see taskpage.js) for the page loading
// again, and tells it nothing more until it says it's ready
await js(`appPosts = []; inApp.ready(); inApp.moved(); true`);
await wait(600);
const readies = () => js(`appPosts.filter(function(m) { return m.type === 'ready'; }).length`);
check('a task’s page opened: the iPhone’s app needn’t hear', await readies(), 1);
await js(`tabandtickApp.platform = 'android'; inApp.moved(); inApp.moved(); true`);
await wait(600);
check('...but Android’s is told the page is still ready', await readies(), 2);
await wait(1700);
check('...and again, if it’s slow to hear of it, and then no more', await readies(), 3);
await js(`tabandtickApp.platform = 'ios'; true`);
await js(`appPosts = []; window.keyCalls = []; currentAccount('alex@example.com');
  window.keysMade = 0;
  window.keyRows = [];
  shared.voiceKeys = function(done) { done(keyRows); };
  shared.makeVoiceKey = function(list, label, done, failed, app) { keyCalls.push('make ' + label + (app ? ', the app’s own' : '') + (list ? ', for ' + list : '')); done({ id: 'k' + ++keysMade, key: 'tt_' + 'a'.repeat(48) }); };
  shared.removeVoiceKey = function(id, done) { keyCalls.push('remove ' + id); done(); };
  window.realReady = cloud.ready; cloud.ready = function(email, done) { keyCalls.push('ready ' + email); window.sessionMade = done; };
  tabandtickApp.tell({ type: 'needSiriKey' }); true`);
check('the iPhone app asks for a key for Siri: the page waits for the server’s session, if it’s still being made', await js('keyCalls'), ['ready alex@example.com']);
await js(`sessionMade(); cloud.ready = realReady; true`);
check('...then makes one, labelled, the app’s own (which the widget can use too), and gives it to the app', await js(`[keyCalls,
  appPosts.filter(function(m) { return m.type === 'siriKey'; }).map(function(m) { return /^tt_a{48}$/.test(m.key); })]`), [['ready alex@example.com', 'make iPhone app, the app’s own'], [true]]);
await js(`keyCalls = []; tabandtickApp.tell({ type: 'needSiriKey' }); true`);
check('if the app asks again, having lost it, the old one goes', await js('keyCalls'), ['make iPhone app, the app’s own', 'remove k1']);
await js(`appPosts = []; keyCalls = []; forgetAppSiriKey(function() { window.forgot = true; }); true`);
check('logging out removes it, and tells the app to forget it', await js(`[keyCalls, forgot, appPosts.map(function(m) { return m.type + ':' + m.key; })]`),
  [['remove k2'], true, ['siriKey:null']]);
await js(`keyCalls = []; window.realFetch = fetch; window.realLists = showLists; showLists = function() {};
  window.fetch = function() { return Promise.resolve(new Response(JSON.stringify({ email: 'alex@example.com', name: 'Alex' }))); };
  currentAccount(''); tabandtickApp.tell({ type: 'needSiriKey' }); window.early = keyCalls.slice(); loadProfile(); true`);
await wait(200);
check('asked just after logging in, before it’s known who you are, it makes one once it is', [await js('early'), await js('keyCalls')], [[], ['make iPhone app, the app’s own']]);
await js(`fetch = realFetch; showLists = realLists; keyCalls = []; keyRows = [{ id: 'k3', tasklist: 'L2' }]; checkAppSiriKey(); true`);
check('its key is still on the server: left alone', await js('keyCalls'), []);
await js(`keyRows = [{ id: 'other', tasklist: 'L2' }]; checkAppSiriKey(); true`);
check('its key was removed, on another device perhaps: a new one, for the list chosen for Siri', await js('keyCalls'), ['make iPhone app, the app’s own, for L2', 'remove k3']);
await js(`keyCalls = []; keyRows = []; window.realSettle = settle; window.realEnd = endSession; window.anyway = null;
  settle = function(text, done) { anyway = done; }; endSession = function() { keyCalls.push('logged out'); };
  logOut(); true`);
check('logging out with changes unsaved: Siri and the widget go on until you log out anyway', await js('keyCalls'), []);
await js(`anyway(); settle = realSettle; endSession = realEnd; true`);
check('...then stop', await js('keyCalls'), ['remove k4', 'logged out']);
await js(`keyCalls = []; giveAppSiriKey(); true`);
check('logged in again, Siri’s list is still the one you chose', await js('keyCalls'), ['make iPhone app, the app’s own, for L2']);
await js(`window.opened = []; window.realOpen = { chooseTab: chooseTab, newTask: newTask, showList: showList, findList: findList, cardFor: cardFor, isHidden: isHidden, currentCard: currentCard };
  findList = function(id) { return id === 'L2' || id === 'L3' ? { id: id } : null; };
  isHidden = function(id) { return id === 'L3'; };
  cardFor = function(id) { var c = $('<section class="card"></section>'); c[0].list = id; return c; };
  currentCard = function() { return cardFor('L1'); };
  showList = function(id) { opened.push('show ' + id); };
  chooseTab = function(id) { opened.push('tab ' + id); };
  newTask = function(card) { opened.push('new task in ' + card[0].list); };
  tabandtickApp.tell({ type: 'open', list: 'L2' }); true`);
check('the widget’s list tapped: the app shows that list', await js('opened'), ['tab L2']);
await js(`opened = []; tabandtickApp.tell({ type: 'open', list: 'L3', add: true }); true`);
check('its + tapped: a new task at its top, showing it if it was hidden', await js('opened'), ['show L3', 'tab L3', 'new task in L3']);
await js(`opened = []; tabandtickApp.tell({ type: 'open', list: 'gone' }); tabandtickApp.tell({ type: 'open', list: 'gone', add: true }); true`);
check('a list that isn’t here (another account’s, or deleted): just the list on screen', await js('opened'), ['new task in L1']);
await js(`opened = []; showOpened({ id: 'L3', title: 'Three' }); true`);
check('a shared list’s link, on a phone, shows that list', [await js('opened'), await js(`$('#message span').text()`)], [['show L3', 'tab L3'], 'Opened “Three”.']);
await js(`opened = []; showMessage(ALLOW_ASK, 'Allow', function() {}, 30000); showOpened({ id: 'L3', title: 'Three' }); true`);
check('...but if the server’s permission was asked for first, that stays, as it’s asked once a visit', [await js('opened'), await js(`$('#message span').text() === ALLOW_ASK`)], [['show L3', 'tab L3'], true]);
await js(`hideMessage(); true`);
await js(`$.each(realOpen, function(name, f) { window[name] = f; }); true`);
await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: fakeApp.result.identifier });
await cdp('Page.navigate', { url: base + 'signed-in/?state=app-abc_123&code=c2&scope=x' });
await wait(300);
check('tabandtick.com/signed-in/ hands an app sign-in on to the app', await js(`[back, !document.getElementById('back').hidden, document.querySelector('#back a').getAttribute('href')]`),
  ['tabandtick://signed-in?state=app-abc_123&code=c2&scope=x', true, 'tabandtick://signed-in?state=app-abc_123&code=c2&scope=x']);
await cdp('Page.navigate', { url: base + 'signed-in/?state=other&code=c3' });
await wait(300);
check('...and nothing else', await js(`[back, !document.getElementById('nothing').hidden]`), [null, true]);

// ---- Without a connection: the website opens from its kept files, and says it's offline.
// Chrome's offline mode is only for the page: what sw.js fetches itself would still get
// through, so the server stops answering too.
async function offline(on) {
  serverDown = on;
  await cdp('Network.emulateNetworkConditions', { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
}
await js(`localStorage.clear(); localStorage.setItem('tabandtick-logged-out', '1'); true`);
await cdp('Page.navigate', { url: base + 'index.html' });
await loaded(800);
check('the website keeps its files to open offline', await js(`navigator.serviceWorker.ready.then(function() { return caches.open('tabandtick-app'); }).then(function(c) { return c.keys(); }).then(function(k) { return k.length >= 10; })`), true);
await cdp('Page.reload'); // now through sw.js, which keeps the demo's still pictures as they're shown
await loaded(1500);
await cdp('Network.enable');
await offline(true);
await cdp('Page.reload');
await loaded(1500);
check('...and opens without a connection', await js(`[document.title, typeof checkAuth, $('#welcome h2').text()]`), ['Tab & Tick', 'function', 'A to-do list as fast as you can type']);
const kinds = files => js( // past the browser's own cache, to what sw.js has
  `Promise.all(${JSON.stringify(files)}.map(function(f) { return fetch(f, { cache: 'no-store' }).then(function(r) { return r.headers.get('content-type'); }, function() { return 'failed'; }); }))`);
check('...with the demo’s still pictures, in place of its video, which isn’t kept', [await kinds(['img/demo-light-poster.png', 'img/demo-dark-poster.png', 'img/demo-light.mp4']), await js(`$('#home video')[0].poster.split('/').pop()`)],
  [['image/png', 'image/png', 'failed'], 'demo-light-poster.png']);
await js(`caches.open('tabandtick-app').then(function(c) { return c.delete('img/demo-dark-poster.png'); })`);
check('...and a picture it hasn’t kept fails, rather than being the page', await kinds(['img/demo-dark-poster.png']), ['failed']);
await js(`window.dispatchEvent(new Event('offline')); true`);
check('going offline says so', await js(`$('#message span').text()`), 'You’re offline. Changes will be saved when you’re back.');
await offline(false);
await js(`window.dispatchEvent(new Event('online')); true`);
check('...and coming back clears it', await js(`$('#message').is(':visible')`), false);

// ...and shows your lists as they were when it last had one: a copy of each account's
// lists and unfinished tasks is kept in the browser
await js(`localStorage.clear();
  localStorage.setItem('tabandtick-account', JSON.stringify('sam@example.com'));
  localStorage.setItem('tabandtick-accounts', JSON.stringify([{ email: 'sam@example.com', name: 'Sam Smith', picture: '' }]));
  localStorage.setItem('tabandtick-kept:sam@example.com', JSON.stringify({ email: 'sam@example.com', at: Date.now() - 60000,
    lists: [{ id: 'K1', title: 'Shopping' }, { id: 'K2', title: 'Work' }],
    tasks: { K1: [{ id: 'kb', title: 'Bread', position: '2' }, { id: 'ka', title: 'Milk', position: '1' }, { id: 'kc', title: 'Brown', parent: 'kb', position: '1' }], K2: [] } }));
  true`);
await offline(true);
await cdp('Page.reload');
await loaded(2000);
const keptLists = () => js(`$('#cards .card').map(function() { return $(this).find('.list-title').val() + ': ' + $(this).find('.claire .todo').map(function() { return ($(this).parent().hasClass('subtask') ? '-' : '') + this.value; }).get().join(' '); }).get()`);
check('without a connection, your lists show as they were, in order, with subtasks', [await js(`$('body').hasClass('signed-in') && !$('html').hasClass('home')`), await keptLists()],
  [true, ['Shopping: Milk Bread -Brown', 'Work: ']]);
check('...saying so, and when they were from', await js(`$('#message span').text()`),
  await js(`'No connection. These are your lists as they were at ' + new Date(JSON.parse(localStorage.getItem('tabandtick-kept:sam@example.com')).at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) + '.'`));
check('...without Completed, which isn’t kept', await js(`$('#cards .card .done').is(':visible')`), false);
const keptOf = () => js(`inOrder(kept.of('K1')).map(function(t) { return (t.parent ? '-' : '') + t.title; }).join(' ')`);
await js(`kept.saw('PATCH', 'lists/K1/tasks/ka', { id: 'ka', title: 'Oat milk', status: 'needsAction', position: '1' }); true`);
check('what Google says yes to is kept: a change, in its place', await keptOf(), 'Oat milk Bread -Brown');
await js(`kept.saw('POST', 'lists/K1/tasks?previous=ka', { id: 'kd', title: 'Eggs', status: 'needsAction', position: '1a' }); kept.saw('PATCH', 'lists/K1/tasks/ka', { id: 'ka', title: 'Oat milk', status: 'completed' }); true`);
check('...a new task, and a ticked one gone', await keptOf(), 'Eggs Bread -Brown');
await js(`kept.saw('POST', 'lists/K1/tasks/kd/move?destinationTasklist=K2', { id: 'kd', title: 'Eggs', status: 'needsAction', position: '1' }); kept.saw('DELETE', 'lists/K1/tasks/kb', null); true`);
check('...moved to another list, and deleted with its subtasks', [await keptOf(), await js(`kept.of('K2').map(function(t) { return t.title; })`)], ['', ['Eggs']]);
await js(`kept.saw('POST', 'users/@me/lists', { id: 'K3', title: 'Trips' }); kept.saw('PATCH', 'users/@me/lists/K1', { id: 'K1', title: 'Shop' }); kept.saw('DELETE', 'users/@me/lists/K2', null); true`);
await wait(1200);
check('...and lists made, renamed and deleted, kept in the browser', await js(`JSON.parse(localStorage.getItem('tabandtick-kept:sam@example.com')).lists.map(function(l) { return l.title; })`), ['Shop', 'Trips']);
await offline(false);
await js(`auth.token = function() { return 'fake'; };
  send = function(method, path, body, done) {
    var answer = path.indexOf('users/@me/lists') === 0 ? { items: [{ id: 'K1', title: 'Shopping' }, { id: 'K2', title: 'Work' }] }
      : path.indexOf('lists/K1/tasks') === 0 ? { items: [{ id: 'ka', title: 'Milk', position: '1', status: 'needsAction' }, { id: 'ke', title: 'Cheese', position: '3', status: 'needsAction' }] } : { items: [] };
    setTimeout(function() { if (done) done(answer); }, 10);
  };
  refreshAll(); true`);
await wait(500);
check('once Google can be reached again, its lists replace the kept ones, and the message goes', [await keptLists(), await js(`$('#message').is(':visible')`), await js('keptShown')],
  [['Shopping: Milk Cheese', 'Work: '], false, 0]);
await js(`kept.forget('sam@example.com'); true`);
check('logging out deletes it', await js(`[localStorage.getItem('tabandtick-kept:sam@example.com'), kept.copy()]`), [null, null]);
await js(`localStorage.clear(); true`);

// What's done without a connection waits for one, kept in the browser even if the app is closed
{
  const sam = `localStorage.setItem('tabandtick-account', JSON.stringify('sam@example.com'));
    localStorage.setItem('tabandtick-accounts', JSON.stringify([{ email: 'sam@example.com', name: 'Sam Smith', picture: '' }]));`;
  await js(`localStorage.clear(); ${sam}
    localStorage.setItem('tabandtick-kept:sam@example.com', JSON.stringify({ email: 'sam@example.com', at: Date.now() - 60000,
      lists: [{ id: 'K1', title: 'Shopping' }, { id: 'K2', title: 'Work' }],
      tasks: { K1: [{ id: 'ka', title: 'Milk', position: '1' }, { id: 'kb', title: 'Bread', position: '2' }, { id: 'kc', title: 'Brown', parent: 'kb', position: '1' }, { id: 'kf', title: 'Jam', position: '3' }],
        K2: [{ id: 'kd', title: 'Call Sam', position: '1' }] } }));
    true`);
  await offline(true);
  await cdp('Page.reload');
  await loaded(2000);
  await js(`tickPause = closeTime = openTime = reopenDelay = 0; true`);
  const row = title => `$('#cards .todo').filter(function() { return this.value === ${JSON.stringify(title)}; })`;
  const waits = () => js(`(JSON.parse(localStorage.getItem('tabandtick-waiting:sam@example.com')) || { changes: [], made: [] })`);
  await js(`var b = ${row('Milk')}.siblings('input[type=checkbox]'); b.prop('checked', true); setCompleted(b); true`);
  await wait(600);
  check('without a connection, a ticked task goes to Completed, as it would with one', [await js(`${row('Milk')}.closest('ul').hasClass('done-list')`), await js(`${row('Milk')}.hasClass('checked')`)], [true, true]);
  check('...and waits to be sent, kept in the browser', (await waits()).changes.map(c => [c.list, c.id, c.change]), [['K1', 'ka', { status: 'completed' }]]);
  await js(`${row('Bread')}.val('Rye bread'); saveTask(${row('Rye bread')}); deleteTask(${row('Call Sam')}); moveRow(${row('Jam')}, 'top'); true`);
  await js(`var card = $('#cards .card').first(), r = taskRow({}, card); card.find('.claire').prepend(r); setValues(r.children('.todo'), { title: 'Eggs', notes: '', due: '' }); saveTask(r.children('.todo')); true`);
  await wait(1200); // after the move, which it waits for
  const w1 = await waits();
  check('...as do an edit, a delete, a move and a new task, in the order they were done', [w1.changes.map(c => [c.id, c.move !== undefined ? 'move' + c.move : c.change]), w1.made.map(n => [n.list, n.title, n.after])],
    [[['ka', { status: 'completed' }], ['kb', { title: 'Rye bread' }], ['kd', null], ['kf', 'move']], [['K1', 'Eggs', '']]]);
  check('...with no “Could not”', await js(`$('#message span').text().indexOf('Could not') < 0 || $('#message span').text()`), true);
  await js(`var card = $('#cards .card').first(), r = taskRow({}, card); card.find('.claire').prepend(r); setValues(r.children('.todo'), { title: 'Tea', notes: '', due: '' }); true`); // and closed at once
  await cdp('Page.reload');
  await loaded(2000);
  await js(`tickPause = closeTime = openTime = reopenDelay = 0; true`);
  await wait(500);
  check('closing the app and opening it again without a connection, they’re still done, even a task typed just before', await keptLists(), ['Shopping: Tea Eggs Jam Rye bread -Brown', 'Work: ']);
  check('...the new task still to be made, here', await js(`[${row('Eggs')}.attr('id') || '', (JSON.parse(localStorage.getItem('tabandtick-waiting:sam@example.com')).made[0] || {}).page === thisPage]`), ['', true]);
  await js(`var b = ${row('Rye bread')}.siblings('input[type=checkbox]'); b.prop('checked', true); setCompleted(b); true`);
  await wait(800);
  check('ticking a task without a connection ticks its subtasks too, as Google will', await js(`$('#cards .card').first().find('.done-list .todo').map(function() { return this.value; }).get().sort()`), ['Brown', 'Rye bread']);
  await cdp('Page.reload');
  await loaded(2000);
  await js(`tickPause = closeTime = openTime = reopenDelay = 0; true`);
  await wait(500);
  check('...and they stay ticked', await keptLists(), ['Shopping: Tea Eggs Jam', 'Work: ']);
  // The connection's back: sent, unless Google has heard of something newer
  await js(`window.calls = []; auth.token = function() { return 'fake'; };
    send = function(method, path, body, done, failed) {
      var answer = { items: [] };
      if (path.indexOf('users/@me/lists') === 0) answer = { items: [{ id: 'K1', title: 'Shopping' }, { id: 'K2', title: 'Work' }] };
      else if (/fields=updated/.test(path)) answer = { updated: /kd/.test(path) ? new Date(Date.now() + 60000).toISOString() : '2026-01-01T00:00:00.000Z' };
      else if (method === 'POST' && body) answer = { id: body.title === 'Tea' ? 'kt' : 'ke', title: body.title };
      else if (method !== 'GET') answer = method === 'DELETE' ? null : $.extend({ id: path.split('/').pop() }, body);
      if (/tasks.k|POST/.test(path + method)) calls.push(method + ' ' + path + (body ? ' ' + JSON.stringify(body) : ''));
      setTimeout(function() { if (method !== 'GET') waiting.saw(method, path, body); if (done) done(answer); }, 10);
    };
    true`);
  await offline(false);
  await js(`window.dispatchEvent(new Event('online')); true`); // which Chrome may or may not send itself
  await wait(800);
  check('once there’s a connection, what waited is sent in order, each once Google says its task hasn’t changed since', await js('calls'), [
    'POST lists/K1/tasks {"title":"Tea"}', 'POST lists/K1/tasks {"title":"Eggs"}',
    'GET lists/K1/tasks/ka?fields=updated', 'PATCH lists/K1/tasks/ka {"status":"completed"}',
    'GET lists/K1/tasks/kb?fields=updated', 'PATCH lists/K1/tasks/kb {"title":"Rye bread"}',
    'GET lists/K2/tasks/kd?fields=updated',
    'GET lists/K1/tasks/kf?fields=updated', 'POST lists/K1/tasks/kf/move',
    'PATCH lists/K1/tasks/kb {"status":"completed"}']);
  check('...not the delete, as Google has a newer change to that task; and then nothing waits', [await js(`localStorage.getItem('tabandtick-waiting:sam@example.com')`), await js(`${row('Eggs')}.attr('id')`)], [null, 'ke']);
  // Logging out would lose what's waiting: it says so first
  await js(`send = function(method, path, body, done, failed) { setTimeout(function() { if (failed) failed(); }, 10); };
    var t = ${row('Eggs')}, b = t.siblings('input[type=checkbox]'); b.prop('checked', true); setCompleted(b); true`);
  await wait(300);
  await js(`logOut(); true`);
  await wait(6000);
  check('logging out with changes waiting for a connection says they’d be lost', [await js(`$('#message span').text()`), await js(`$('#message button').text()`), await js(`$('body').hasClass('signed-in')`)],
    ['Some changes are waiting for a connection, and would be lost.', 'Log out anyway', true]);
  await js(`$('#message button').click(); true`);
  await wait(300);
  check('...and logging out anyway deletes them', await js(`localStorage.getItem('tabandtick-waiting:sam@example.com')`), null);
  await js(`localStorage.clear(); hideMessage(); true`);
}

// Moved to another of your lists without a connection: it's there at once, with its
// subtasks, and waits to be moved at Google
{
  await js(`localStorage.clear();
    localStorage.setItem('tabandtick-account', JSON.stringify('sam@example.com'));
    localStorage.setItem('tabandtick-accounts', JSON.stringify([{ email: 'sam@example.com', name: 'Sam Smith', picture: '' }]));
    localStorage.setItem('tabandtick-kept:sam@example.com', JSON.stringify({ email: 'sam@example.com', at: Date.now() - 60000,
      lists: [{ id: 'K1', title: 'Shopping' }, { id: 'K2', title: 'Work' }],
      tasks: { K1: [{ id: 'ka', title: 'Milk', position: '1' }, { id: 'kb', title: 'Bread', position: '2', notes: 'Rye', due: '2027-01-05T00:00:00.000Z' }, { id: 'kc', title: 'Brown', parent: 'kb', position: '1' }],
        K2: [{ id: 'kd', title: 'Call Sam', position: '1' }] } }));
    true`);
  await offline(true);
  await cdp('Page.reload');
  await loaded(2000);
  await js(`tickPause = closeTime = openTime = reopenDelay = 0; true`);
  const row = title => `$('#cards .todo').filter(function() { return this.value === ${JSON.stringify(title)}; })`;
  const waits = () => js(`(JSON.parse(localStorage.getItem('tabandtick-waiting:sam@example.com')) || { changes: [], made: [] })`);
  await js(`moveToList(${row('Bread')}, 'K2'); true`);
  await wait(800);
  check('without a connection, a task moved to another list goes there, with its subtasks', await keptLists(), ['Shopping: Milk', 'Work: Bread -Brown Call Sam']);
  check('...with its notes and date, saying so, with no “Could not”', [await js(`current(${row('Bread')})`), await js(`$('#message span').text()`)],
    [{ title: 'Bread', notes: 'Rye', due: '2027-01-05', deadline: '' }, 'Moved to Work.']);
  check('...and waits to be moved at Google, kept in the browser', (await waits()).changes.map(c => [c.list, c.id, c.move]),
    [['K1', 'kb', '?destinationTasklist=K2'], ['K1', 'kc', '?destinationTasklist=K2&parent=kb']]);
  await cdp('Page.reload');
  await loaded(2000);
  await wait(500);
  check('...and it’s still moved when the app opens again without one', await keptLists(), ['Shopping: Milk', 'Work: Bread -Brown Call Sam']);
  await js(`window.calls = []; window.movedAt = {}; auth.token = function() { return 'fake'; };
    send = function(method, path, body, done, failed) {
      var answer = { items: [] }, m = path.match(/^lists\\/(K\\d)\\/tasks\\/(k\\w)/);
      if (/tasks\\/k/.test(path)) calls.push(method + ' ' + path);
      if (m && movedAt[m[2]] && movedAt[m[2]] !== m[1]) return setTimeout(function() { failed(404); }, 10); // Google took it with its parent
      if (path.indexOf('users/@me/lists') === 0) answer = { items: [{ id: 'K1', title: 'Shopping' }, { id: 'K2', title: 'Work' }] };
      else if (/fields=updated/.test(path)) answer = { updated: '2026-01-01T00:00:00.000Z' };
      else if (/\\/move\\?destinationTasklist=K2/.test(path)) { movedAt.kb = movedAt.kc = 'K2'; answer = { id: m[2], title: 'Bread', status: 'needsAction' }; }
      else if (path.indexOf('lists/K1/tasks?') === 0) answer = { items: [{ id: 'ka', title: 'Milk', position: '1', status: 'needsAction' }] };
      else if (path.indexOf('lists/K2/tasks?') === 0) answer = { items: [{ id: 'kd', title: 'Call Sam', position: '2', status: 'needsAction' }] };
      setTimeout(function() { if (method !== 'GET') waiting.saw(method, path, body); if (done) done(answer); }, 10);
    };
    true`);
  await offline(false);
  await js(`window.dispatchEvent(new Event('online')); true`);
  await wait(800);
  check('once there’s a connection, it’s moved at Google; its subtask, which Google took with it, isn’t moved again', await js('calls'),
    ['GET lists/K1/tasks/kb?fields=updated', 'POST lists/K1/tasks/kb/move?destinationTasklist=K2', 'GET lists/K1/tasks/kc?fields=updated']);
  check('...and then nothing waits', await js(`localStorage.getItem('tabandtick-waiting:sam@example.com')`), null);
  await js(`localStorage.clear(); hideMessage(); true`);
}

// ---- Duplicate list and Send as text, in a list's menu, as Microsoft To Do has
{
  await cdp('Page.reload');
  await loaded();
  await js(`tickPause = closeTime = openTime = reopenDelay = 0; localStorage.clear(); COPY_WAITS = [10, 10, 10, 10, 10];
    window.g = { calls: [], lists: 0, made: 0, tasks: { L1: [
      { id: 'p1', title: 'Passport', position: '1', status: 'needsAction', due: '2027-03-01T00:00:00.000Z', notes: 'In the drawer' },
      { id: 'p2', title: 'Clothes', position: '2', status: 'needsAction' },
      { id: 'p3', title: 'Socks', parent: 'p2', position: '1', status: 'completed', hidden: true },
      { id: 'p4', title: 'Shirts', parent: 'p2', position: '2', status: 'needsAction', deadline: { date: { year: 2027, month: 3, day: 2 } } },
      { id: 'p5', title: 'Chargers', position: '3', status: 'completed' },
      { id: 'p6', title: 'From a doc', position: '4', status: 'needsAction', assignmentInfo: { surfaceType: 'DOCUMENT' } }] } };
    send = function(method, path, body, done, failed) {
      var p = decodeURIComponent(path), q = new URLSearchParams(p.split('?')[1] || ''), m;
      var later = function(f, v) { setTimeout(function() { if (f) f(v); }, 10); };
      if (method === 'GET' && (m = p.match(/^lists\\/(\\w+)\\/tasks\\?/))) return later(done, { items: (g.tasks[m[1]] || []).filter(function(t) {
        return (q.get('showCompleted') === 'true' || t.status === 'needsAction') && (q.get('showAssigned') === 'true' || !t.assignmentInfo);
      }) });
      if (method === 'POST' && p === 'users/@me/lists') {
        g.calls.push('make list ' + body.title);
        var list = { id: 'T' + (++g.lists), title: body.title };
        g.tasks[list.id] = [];
        return later(done, list);
      }
      if (method === 'POST' && (m = p.match(/^lists\\/(T\\d)\\/tasks(\\?.*)?$/))) {
        var line = 'make ' + body.title + (q.toString() ? ' ' + q.toString() : '') + (body.status !== 'needsAction' ? ' ' + body.status : '')
          + (body.notes ? ' notes:' + body.notes : '') + (body.due ? ' due:' + body.due.slice(0, 10) : '') + (body.deadline ? ' deadline:' + JSON.stringify(body.deadline.date) : '');
        if (g.tooFast) { g.tooFast--; g.calls.push(line + ' (too fast)'); return later(failed, 429); }
        if (g.refuse === body.title) { g.calls.push(line + ' (refused)'); return later(failed, 500); }
        g.calls.push(line);
        var task = $.extend({}, body, { id: 'c' + (++g.made), parent: q.get('parent') || undefined, position: String(g.made).padStart(4, '0') });
        g.tasks[m[1]].push(task);
        return later(done, task);
      }
      later(done, {});
    };
    $('body').addClass('signed-in'); lists = [{ id: 'L1', title: 'Packing' }]; showLists(); true`);
  await wait(400);
  const open = list => js(`cardFor('${list}').find('.claire li').map(function() { return ($(this).hasClass('subtask') ? '-' : '') + $(this).children('.todo').val() + ($(this).children('.todo').hasClass('checked') ? ' (ticked)' : ''); }).get().join(' ')`);
  check('a list’s menu has Duplicate list and, on a computer, Copy as text', await js(`cardFor('L1').find('[data-list-do=duplicate], [data-list-do=text]').map(function() { return $(this).text(); }).get()`),
    ['Duplicate list', 'Copy as text']);
  await js(`g.tooFast = 1; cardFor('L1').find('[data-list-do=duplicate]').click(); true`);
  await wait(600);
  check('Duplicate list makes “Packing (copy)” with the same tasks in order, subtasks under their task, with notes, dates and deadlines, all unticked; not one assigned from a doc; one refused for going too fast is tried again',
    await js('g.calls'), ['make list Packing (copy)',
      'make Passport notes:In the drawer due:2027-03-01 (too fast)', 'make Passport notes:In the drawer due:2027-03-01',
      'make Clothes previous=c1', 'make Socks parent=c2', 'make Shirts parent=c2&previous=c3 deadline:{"year":2027,"month":3,"day":2}', 'make Chargers previous=c2']);
  check('...and shows it once it’s all there, as a list of yours, not shared, saying so',
    [await js(`lists.map(function(l) { return l.title + (l.shared ? ' (shared)' : ''); })`), await open('T1'), await js(`$('#message span').text()`)],
    [['Packing', 'Packing (copy)'], 'Passport Clothes -Socks -Shirts Chargers', 'Made “Packing (copy)”.']);
  check('...and the list it came from is as it was, its ticked subtask under its task, as Google Tasks has it', await open('L1'), 'Passport Clothes -Socks (ticked) -Shirts From a doc');
  await js(`g.calls = []; g.refuse = 'Shirts'; duplicateList('L1'); true`);
  await wait(500);
  check('if Google won’t take a task, the copy stops there, says how far it got, and is shown',
    [await js('g.calls.slice(-1)'), await js(`$('#message span').text()`), await js(`lists.length`)],
    [['make Shirts parent=c7&previous=c8 deadline:{"year":2027,"month":3,"day":2} (refused)'], 'Copied 3 of 5 tasks to “Packing (copy)”; could not copy the rest.', 3]);
  await js(`hideMessage();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function(text) { window.copied = text; return Promise.resolve(); } } }); true`);
  await js(`cardFor('L1').find('[data-list-do=text]').click(); true`);
  await wait(100);
  const day = d => js(`plainDay('${d}')`);
  const wantText = 'Packing\n- Passport (' + await day('2027-03-01') + ')\n- Clothes\n    - Shirts (deadline ' + await day('2027-03-02') + ')\n- From a doc';
  check('Copy as text copies the list’s open tasks, subtasks indented, with their dates written out, and says so',
    [await js('window.copied'), await js(`$('#message span').text()`)], [wantText, 'Copied “Packing” as text. Paste it in a message or email.']);
  check('...with the dates written out, never “Tomorrow”, which a message read later gets wrong', await js(`plainDay(dayFrom(1)) !== 'Tomorrow' && plainDay(dayFrom(0)) !== 'Today'`), true);
  await js(`window.shareSheet = function() { return true; };
    Object.defineProperty(navigator, 'share', { configurable: true, value: function(data) { window.shared_ = data; return Promise.resolve(); } });
    showLists(); hideMessage(); cardFor('L1').find('[data-list-do=text]').click(); true`);
  await wait(100);
  check('on a phone, it’s Send as text, through the phone’s share sheet', [await js(`cardFor('L1').find('[data-list-do=text]').text()`), await js('window.shared_')],
    ['Send as text', { title: 'Packing', text: wantText }]);
  await js(`window.copied = null; Object.defineProperty(navigator, 'share', { configurable: true, value: function() { return Promise.reject(new DOMException('Cancelled', 'AbortError')); } });
    cardFor('L1').find('[data-list-do=text]').click(); true`);
  await wait(100);
  check('...and closing the share sheet copies nothing', await js('window.copied'), null);
  await js(`localStorage.clear(); hideMessage(); true`);
}

const errors = await js(`window.__errors || []`);
check('no errors in the page', pageErrors.slice(0, 3), []);
console.log(failures ? failures + ' failed' : 'all passed');
ws.close(); server.close();
process.exit(failures ? 1 : 0); // which stops Chrome (chrome.mjs)
