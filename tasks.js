var API = 'https://tasks.googleapis.com/tasks/v1/';
var tasksLoaded = false;
var session = 0; // goes up on log out or changing list, so late answers are ignored

function checkAuth() {
  if (loggedOut()) return showLogIn();
  if (auth.hint) auth.hint(currentAccount()); // so renewing asks for the same one
  keptFirst();
  var started = session;
  auth.silent(function(ok, reason) {
    if (started === session) handleAuthResult(ok, reason); // not once you've logged out, or switched account
  });
}

function handleAuthResult(ok, reason) {
  signInAnswered(ok);
  if (!ok && keptQuiet) return keptStays(reason);
  if (!ok) return ifOffline(reason, showLogIn);
  showHome(false);
  if (tasksLoaded) { // logged in again: save what couldn't be saved, and show what's changed
    saveAll();
    if (linkToOpen) startShared(); // a shared list it was needed for
    if (outOfDate) onceSaved(function() { if (outOfDate) refreshAll(); }); // lists being saved aren't refreshed
    return;
  }
  showStatus('Loading\u2026');
  start();
}

function handleAuthClick() {
  auth.login(function(ok, reason) {
    if (ok) loggedOut(false);
    if (ok && tasksLoaded) loggedInAgain();
    else handleAuthResult(ok);
    if (!ok) showMessage('Google didn\u2019t log you in' + (reason ? ' (' + reason + ').' : '.'), null, null, 10000);
  }, loggedOut());
}

// Logged in with your lists on screen.
function loggedInAgain() {
  linkAsked = false;
  ifSameAccount(function() { handleAuthResult(true); });
}

// After Google's window, with your lists on screen: goes on if it's this account's. If
// that was as someone else, as you can choose there, these aren't their lists: it's
// switching account.
function ifSameAccount(then) {
  var started = session, was = currentAccount();
  fetchProfile(function(profile) {
    if (started !== session) return;
    var email = profile && profile.email;
    if (!was || !email || email === was) return then();
    auth.remember(email); // it's theirs
    auth.back(was);       // and not for what's on screen, whose last changes need its own
    var gone = false;
    function go() {
      if (gone || started !== session) return;
      gone = true;
      switchAccount(email);
    }
    auth.silent(go);
    setTimeout(go, 5000); // as it sometimes never answers
  });
}

// Google's window has closed, and Tab & Tick's server is logging you in (see auth.js):
// say so at once, rather than leave the home page as it was for those seconds. If it
// fails, handleAuthResult shows the home page again.
function loggingIn() {
  if (tasksLoaded) return; // renewing, or adding an account: the lists stay as they are
  showHome(false);
  showStatus('Logging in\u2026');
}

// Whether you chose to log out, so a refresh doesn't log you straight back in.
// Pass true or false to set it.
var loggedOutHere = false;

function loggedOut(value) {
  try {
    if (value === true) localStorage.setItem('tabandtick-logged-out', '1');
    if (value === false) localStorage.removeItem('tabandtick-logged-out');
    return localStorage.getItem('tabandtick-logged-out') === '1';
  } catch (e) { // storage is blocked
    if (value !== undefined) loggedOutHere = value;
    return loggedOutHere;
  }
}

// Shows a message in place of the Log In button; '' shows neither.
function showStatus(message) {
  $('#status').text(message);
  $('#authorize-div').hide();
}

function showLogIn() {
  if (tasksLoaded) return;
  $('#status').text('');
  $('#authorize-div').show();
  showHome(true);
}

// On the website, tabandtick.com is Tab & Tick's home page until you log in, then the
// app (as facebook.com is): #home in index.html. The page starts with whichever this
// browser was last logged in to (the script at its top). The extension has no #home.
function showHome(on) {
  var home = $('#home');
  if (!home.length) return;
  $('html').toggleClass('home', on);
  home.find('video').each(function() {
    if (!on) return this.pause();
    if (!this.poster) this.poster = $(this).data('poster');
    // The iPhone app's web view plays a video only in its full-screen player, which
    // covers the page, so there it stays a still picture
    if (inApp && inApp.platform !== 'android') return;
    if (!this.src) this.src = $(this).data('src');
    // The light or the dark one, whichever is shown
    if (this.offsetParent && !matchMedia('(prefers-reduced-motion: reduce)').matches) this.play().catch(function() {});
  });
}

// The silent sign-in sometimes never answers, so don't wait for it forever.
setTimeout(function() {
  if (!signedIn()) showLogIn();
}, 6000);

function signedIn() {
  return !!auth.token();
}

var messageTimer;
var undoShown = false; // whether the message is for undoing a removal

function showMessage(text, button, onClick, ms) {
  clearTimeout(messageTimer);
  undoShown = false;
  $('#message span').text(text);
  $('#message button').toggle(!!button).text(button || '').off('click').on('click', function() {
    hideMessage();
    onClick();
  });
  $('#message').show();
  if (ms) messageTimer = setTimeout(hideMessage, ms);
}

function hideMessage() {
  clearTimeout(messageTimer);
  undoShown = false;
  $('#message').hide();
}

var lastReason = ''; // why Google last refused something
var retryWait = 1000;

// Is Google only asking us to wait? A new task isn't sent again after a server
// fault, as it may have been made.
function shouldRetry(method, answer) {
  if (answer.status === 429) return true;
  if (answer.status === 403) return /rate|quota|limit/i.test(answer.reason);
  return answer.status >= 500 && method !== 'POST';
}

// Calls Google. done(result) on success, failed(status) if not; status is undefined
// when Google couldn't be reached. A refused token is replaced and tried once more,
// and it waits its turn when there have been too many requests.
function send(method, path, body, done, failed, again, tries) {
  var started = session;
  if (method !== 'GET' && changesViewOnly(method, path)) { // one you can only view: put back by the server if it were sent
    return setTimeout(function() {
      if (started !== session) return;
      lastReason = VIEW_ONLY;
      if (failed) failed(403);
    });
  }
  if (signingIn) { // until it's known whether you're signed in: see keptFirst
    return signingIn.push(function(ok) {
      if (started !== session) return;
      if (ok) send(method, path, body, done, failed, again, tries);
      else if (failed) failed(); // as without a connection, so a change waits
    });
  }
  if (/^(users\/@me\/)?lists\/cloud%3A/.test(path)) { // a shared list: see shared.js
    return shared.request(method, path, body, function(result) {
      if (started === session && done) done(result);
    }, function(status) {
      if (started === session && failed) failed(status);
    });
  }
  var options = { method: method, headers: { 'Authorization': 'Bearer ' + auth.token() } };
  if (body) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  fetch(API + path, options).then(function(response) {
    return response.text().then(function(text) {
      var answer = { ok: response.ok, status: response.status };
      var data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch (e) {
        if (response.ok) throw e;
      }
      if (response.ok) answer.result = data;
      else {
        var error = (data && data.error) || {};
        answer.reason = [error.errors && error.errors[0] && error.errors[0].reason, error.message].filter(Boolean).join(': ');
      }
      return answer;
    });
  }).catch(function(error) {
    return { ok: false, reason: String(error) };
  }).then(function(answer) {
    if (started !== session) return;
    if (answer.ok) {
      if (method !== 'GET') {
        shared.told(method, path, answer.result);
        pokeShared(path);
        kept.saw(method, path, answer.result);
        waiting.saw(method, path, body);
      }
      if (method === 'GET' && answer.result && answer.result.items && /^lists\//.test(path)) { // who changed what, in a shared list
        return shared.annotate(path, answer.result.items, function() { if (started === session && done) done(answer.result); });
      }
      if (done) done(answer.result);
      return;
    }
    if (answer.status === 401 && !again) {
      auth.expired(function(ok) {
        if (started !== session) return;
        if (ok) send(method, path, body, done, failed, true, tries);
        else if (failed) failed(401);
      });
      return;
    }
    tries = tries || 0;
    if (tries < 5 && shouldRetry(method, answer)) {
      setTimeout(function() {
        if (started === session) send(method, path, body, done, failed, again, tries + 1);
      }, retryWait * Math.pow(2, tries) * (1 + Math.random() / 2));
      return;
    }
    lastReason = answer.reason || '';
    console.info('Google: ' + method + ' ' + (answer.status || '') + ' ' + lastReason);
    if (failed) failed(answer.status);
  });
}

// ---- A shared list you can only view (see shared.js): shown as any other, but nothing
// in it is changed from here, as in a Google Doc you can only view. Each way of changing
// tasks asks first, and says so; and anything that gets as far as send() isn't sent.

var VIEW_ONLY = 'view only'; // lastReason, for showFailure

// Whether a list (its id, or its card) is one you can only view
function viewOnly(list) {
  var id = list && list.jquery ? list[0] && list[0].list : list;
  return typeof id === 'string' && shared.viewOnly(id);
}

// So, and says so unless quiet: for the ways of changing tasks to ask first
function cantChange(list, quiet) {
  if (!viewOnly(list)) return false;
  if (!quiet) {
    var id = list && list.jquery ? list[0].list : list, found = findList(id);
    showMessage('You can only view “' + (found ? found.title : 'that list') + '”.', null, null, 4000);
  }
  return true;
}

// Whether a request to Google would change a list you can only view, or put a task in one.
// Not deleting it, which is how it's left (see shared.remove).
function changesViewOnly(method, path) {
  var m = path.match(/^(users\/@me\/)?lists\/([^/?]+)/), to = path.match(/[?&]destinationTasklist=([^&]+)/);
  if (m && m[1] && method === 'DELETE') return false;
  return !!((m && viewOnly(decodeURIComponent(m[2]))) || (to && viewOnly(decodeURIComponent(to[1]))));
}

// What you can do in a list has changed (see setMyRole in shared.js), from was: it's shown
// so, and once the server has brought your Google list up to date (and named it so), again
// from there. Its owner can make you the owner too (…_make_owner.sql).
function roleChanged(listId, role, was) {
  if (!tasksLoaded) return;
  lists = withShared(lists);
  showLists();
  var list = findList(listId), title = list ? '“' + list.title + '”' : 'a shared list';
  showMessage(role === 'owner' ? 'You’re the owner of ' + title + ' now.' : role === 'viewer' ? 'You can only view ' + title + ' now.'
    : was === 'owner' ? 'You’re an editor of ' + title + ' now, not its owner.' : 'You can change ' + title + ' now.', null, null, 6000);
  if (!shared.isCloud(listId)) shared.poke(listId, function() { refreshAll(); });
}

// A change to a shared list: the server brings everyone else's up to date.
function pokeShared(path) {
  var m = path.match(/^(?:users\/@me\/)?lists\/([^/?]+)/), to = path.match(/[?&]destinationTasklist=([^&]+)/);
  $.each([m && m[1], to && to[1]], function(i, id) {
    id = id && decodeURIComponent(id);
    if (id && shared.isShared(id) && !shared.isCloud(id)) shared.poke(id);
  });
}

// Calls Google about a task, in its own list.
// Once a change you made to it is saved, the task is last changed by you, so a shared
// list stops saying whoever changed it before ("Completed: Today, by Sam").
// A tick, an edit or a delete that can't be sent for want of a connection is done
// here, and waits to be sent (see waiting).
function api(todo, method, path, body, done, failed) {
  var list = todo[0].card[0].list, id = (path.match(/^\/([^/?]+)$/) || [])[1];
  var waits = !!id && (method === 'PATCH' || method === 'DELETE') && !shared.isCloud(list);
  function did(result) {
    var el = todo[0];
    if (method !== 'GET' && result && result.id && (result.id === el.id || !el.id)) {
      el.changedBy = shared.me();
      el.changedAt = result.updated || new Date().toISOString();
      showChanger(todo.parent());
      renderMeta(todo.parent());
    }
    if (done) done(result);
  }
  if (waits) waiting.add(list, id, method === 'DELETE' ? null : body);
  send(method, 'lists/' + encodeURIComponent(list) + '/tasks' + path, body, function(result) {
    if (waits) waiting.heard(list, id);
    did(result);
  }, function(status) {
    if (!waits) return failed && failed(status);
    waiting.heard(list, id);
    if (!status) { // as though Google had it
      retrySoon();
      var now = new Date().toISOString();
      return did(method === 'DELETE' ? null : $.extend({ id: id, updated: now }, body, body.status === 'completed' ? { completed: now } : {}));
    }
    waiting.saw(method, 'lists/' + encodeURIComponent(list) + '/tasks/' + id, body); // Google said no: it needn't wait
    if (failed) failed(status);
  });
}

// Google's access runs out after about an hour, which shows up as a 401.
function showFailure(text, status, retry) {
  if (status === 403 && lastReason === VIEW_ONLY) return showMessage('You can only view that list, so it wasn’t changed.', null, null, 6000);
  if (status === 401) return showMessage(text + ' Please log in again.', 'Log in', handleAuthClick);
  if (!status) text += ' Check your connection.';
  else if (lastReason) text += ' Google said: ' + lastReason.replace(/^\w+: /, '');
  showMessage(text, retry && 'Retry', retry, retry ? 0 : 6000);
}

// ---- Lists. Each one on screen is a card, whose element holds:
//   list  its id       loaded  whether its tasks are shown
//   doneShown, doneWaiting  see Completed tasks

var lists = [];
var defaultList; // the id of the one that Google won't delete

// The ids of the lists you've chosen not to show. Pass them to set them.
var hiddenHere = [];

function hiddenLists(ids) {
  var key = 'tabandtick-hidden' + (currentAccount() ? ':' + currentAccount() : '');
  try {
    if (ids) localStorage.setItem(key, JSON.stringify(ids));
    return JSON.parse(localStorage.getItem(key)) || [];
  } catch (e) { // storage is blocked, or not ours
    if (ids) hiddenHere = ids;
    return hiddenHere;
  }
}

function isHidden(id) {
  return $.inArray(id, hiddenLists()) >= 0;
}

// The order you've put your lists in: Google Tasks keeps none. It's kept on this device,
// and on Tab & Tick's server where the account has a session there, so it's the same on
// your other devices (see syncListOrder). Pass the ids, all of them, to set it. Until
// it's set, lists are in Google's order.
var orderHere = [];

function listOrder(ids) {
  var key = 'tabandtick-order' + (currentAccount() ? ':' + currentAccount() : '');
  try {
    if (ids) localStorage.setItem(key, JSON.stringify(ids));
    return JSON.parse(localStorage.getItem(key)) || [];
  } catch (e) { // storage is blocked, or not ours
    if (ids) orderHere = ids;
    return orderHere;
  }
}

// What this device knows of the order the server keeps: { at: when the order it has was
// kept there, waiting: true if it's been changed here since }
function orderKept(now) {
  var key = 'tabandtick-order-kept' + (currentAccount() ? ':' + currentAccount() : '');
  try {
    if (now) localStorage.setItem(key, JSON.stringify(now));
    return JSON.parse(localStorage.getItem(key)) || {};
  } catch (e) { return {}; }
}

// Matches the order here with the one the server keeps. Changed here since: the server
// takes this one. Otherwise, if the server's is another (changed on another device, or
// this device never had it), it's taken from there. The first device with an order
// gives the server its own.
function syncListOrder() {
  if (!shared.inCloud()) return;
  var started = session;
  function send() {
    var ids = listOrder();
    shared.setListOrder(ids, function(at) {
      if (started !== session || listOrder().join() !== ids.join()) return; // changed again meanwhile: that's sent too
      orderKept({ at: at });
    });
  }
  if (orderKept().waiting) return send();
  shared.listOrder(function(kept) {
    if (started !== session || orderKept().waiting) return;
    if (!kept) {
      if (listOrder().length) send();
      return;
    }
    if (kept.at === orderKept().at) return;
    if (typeof listDrag !== 'undefined' && listDrag) return; // not under a list that's being dragged: next time
    orderKept({ at: kept.at });
    if (kept.ids.join() === listOrder().join()) return;
    listOrder(kept.ids);
    var open = $('#cards .card.current')[0];
    if (open) chosenTab(open.list);
    showLists();
  });
}

// Sorts lists into your order. Any not in it, as a list made since, go last, in Google's order.
function putInOrder(all) {
  var order = listOrder(), at = {};
  if (!order.length) return all;
  $.each(all, function(i, list) {
    var n = $.inArray(list.id, order);
    at[list.id] = n < 0 ? order.length + i : n;
  });
  return all.sort(function(a, b) { return at[a.id] - at[b.id]; });
}

// Your Google Tasks lists. Google returns at most 100 at a time.
function fetchLists(done, failed, before, pageToken) {
  send('GET', 'users/@me/lists?maxResults=100' + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''), null, function(result) {
    var all = (before || []).concat((result && result.items) || []);
    if (result && result.nextPageToken) return fetchLists(done, failed, all, result.nextPageToken);
    kept.lists(all);
    waiting.lists(all);
    done(all);
  }, failed);
}

function start() {
  fetchLists(function(googleLists) {
    if (tasksLoaded) return; // a late silent sign-in must not show them twice
    tasksLoaded = true;
    lists = withShared(googleLists); // those that were last time, until the server says
    showStatus('');
    $('body').addClass('signed-in').toggleClass('can-share', !!auth.canShare).toggleClass('can-switch', !!auth.canSwitch);
    showAccounts();
    showLists();
    openFromAddress(); // a reminder clicked
    loadProfile();
    if (inApp) inApp.ready(); // for anything shared to it meanwhile
    if (currentAccount()) startShared(); // the first time, once it's known who you are: see loadProfile
    send('GET', 'users/@me/lists/@default', null, function(list) { defaultList = list.id; });
    waiting.send(); // what was done without a connection last time
  }, function(status) {
    if (!status && startKept()) return;
    showLogIn();
    showMessage('Logged in, but your lists couldn’t be loaded (' + (status || 'no connection') + ').', 'Retry', checkAuth);
  });
}

// ---- Without a connection. A copy of your lists and their open tasks is kept in this
// browser for each account, as Google last had them, with what Tab & Tick has changed
// since. When Google can't be reached it's shown instead, and what's done meanwhile waits
// for a connection (see waiting). Logging out of the account deletes its copy.

var kept = (function() {
  var copy = null, timer = null;
  function key(email) { return 'tabandtick-kept:' + email; }
  function mine() {
    var email = currentAccount();
    if (!email) return null; // not known yet, the first time: next time
    if (!copy || copy.email !== email) {
      try { copy = JSON.parse(localStorage.getItem(key(email))); } catch (e) { copy = null; }
      if (!copy || copy.email !== email || !copy.tasks) copy = { email: email, lists: null, tasks: {} };
    }
    return copy;
  }
  function save() {
    var c = copy;
    clearTimeout(timer);
    timer = setTimeout(function() {
      if (!knownHere(c.email)) return; // logged out of in another tab, which deleted it
      c.at = Date.now();
      try { localStorage.setItem(key(c.email), JSON.stringify(c)); } catch (e) { // too big: none, rather than an old one
        try { localStorage.removeItem(key(c.email)); } catch (e2) { /* storage is blocked */ }
      }
      if (window.reminders) reminders.saw(c); // the extension reminds from it
    }, 1000);
  }
  function open(task) {
    return !!task && !!task.id && task.status !== 'completed' && !task.deleted && !task.hidden;
  }
  function slim(task) {
    var a = task.assignmentInfo;
    return { id: task.id, title: task.title, notes: task.notes, due: task.due, deadline: task.deadline, parent: task.parent, position: task.position, links: task.links,
      assignmentInfo: a ? { surfaceType: a.surfaceType, linkToTask: a.linkToTask } : undefined, assignee: task.assignee || undefined };
  }
  function without(tasks, id, subtasks) {
    return $.grep(tasks, function(task) { return task.id !== id && !(subtasks && task.parent === id); });
  }
  // Who each task is for, by id. Google doesn't say: Tab & Tick's server does (see
  // annotate), so a task Google gives without one is as it was, unless the server said
  // it's for no one (null), or the list's known not to be shared any more.
  function assignees(tasks) {
    var by = {};
    $.each(tasks || [], function(i, task) { if (task.assignee) by[task.id] = task.assignee; });
    return by;
  }
  return {
    lists: function(all) {
      var c = mine();
      if (!c) return;
      c.lists = $.map(all, function(list) { return { id: list.id, title: list.title }; });
      $.each(c.tasks, function(id) { if (!findIn(c.lists, id)) delete c.tasks[id]; });
      save();
    },
    tasks: function(list, tasks) {
      var c = mine();
      if (!c || shared.isCloud(list)) return;
      var was = shared.started() && !shared.isShared(list) ? {} : assignees(c.tasks[list]);
      c.tasks[list] = $.map($.grep(tasks, open), function(task) {
        var now = slim(task);
        if (task.assignee === undefined && was[task.id]) now.assignee = was[task.id];
        return now;
      });
      save();
    },
    // Who a task in a shared list is for, changed here or by someone else (see assignTask)
    assign: function(list, id, user) {
      var c = mine();
      if (!c || !c.tasks[list]) return;
      $.each(c.tasks[list], function(i, task) { if (task.id === id) task.assignee = user || undefined; });
      save();
    },
    // What Google said yes to: kept the same
    saw: function(method, path, result) {
      var c = mine(), m = path.match(/^lists\/([^/?]+)\/tasks(?:\/([^/?]+))?/);
      if (!c || method === 'GET') return;
      if (m) {
        var list = decodeURIComponent(m[1]), to = path.match(/[?&]destinationTasklist=([^&]+)/);
        to = to ? decodeURIComponent(to[1]) : list;
        if (!c.tasks[list]) return; // not kept
        if (method === 'DELETE') c.tasks[list] = without(c.tasks[list], decodeURIComponent(m[2] || ''), true);
        else if (result && result.id) {
          var at = -1, now = slim(result);
          $.each(c.tasks[list], function(i, task) {
            if (task.id !== result.id) return;
            at = i;
            if (to === list && result.assignee === undefined && task.assignee) now.assignee = task.assignee; // (see assignees)
          });
          c.tasks[list] = without(c.tasks[list], result.id);
          if (open(result) && c.tasks[to]) c.tasks[to].splice(to === list && at >= 0 ? at : c.tasks[to].length, 0, now);
        }
        return save();
      }
      m = path.match(/^users\/@me\/lists(?:\/([^/?]+))?(\?|$)/);
      if (!m || !c.lists) return;
      var id = m[1] && decodeURIComponent(m[1]);
      if (method === 'POST' && !id && result && result.id) {
        c.lists.push({ id: result.id, title: result.title });
        c.tasks[result.id] = [];
      } else if (id && method === 'DELETE') {
        c.lists = $.grep(c.lists, function(list) { return list.id !== id; });
        delete c.tasks[id];
      } else if (id && result && result.title !== undefined) {
        $.each(c.lists, function(i, list) { if (list.id === id) list.title = result.title; });
      }
      save();
    },
    // The copy, if there's one for this account: { at, lists, tasks: { list: [task] } }
    copy: function() {
      var c = mine();
      return c && c.lists ? c : null;
    },
    of: function(list) {
      var c = mine();
      return c && c.tasks[list] ? c.tasks[list].slice() : null;
    },
    forget: function(email) {
      if (copy && copy.email === email) {
        clearTimeout(timer);
        copy = null;
      }
      try { localStorage.removeItem(key(email)); } catch (e) { /* storage is blocked */ }
    }
  };
})();

function findIn(lists, id) {
  return $.grep(lists, function(list) { return list.id === id; })[0];
}

// ---- Changes that wait for a connection. A tick, an edit or a delete that Google can't
// be reached for is done here as though it had been, and kept in this browser for the
// account until Google has it, so that closing the app doesn't lose it. It's shown on
// whatever's loaded meanwhile (see fetchAll and the kept copy), and sent once there's a
// connection (see refreshAll), unless Google has heard of something newer since. So is
// a move within a list (see nextMove), and to another of your Google lists (see
// moveToList), which keeps the task as it was, to show it in that list meanwhile.
// They're sent in the order they were made: Google won't move a completed task, say, so
// a move before a tick goes first.
// New tasks are kept too, from just before each try to make one until it's made. Those
// a closed page left are made by the next one to show their list (see adopt); a page
// that's still open holds a lock while it has any, so that only it makes them.
//   changes: [{ n, list, id, at, change }], change being what to PATCH, or null to
//     DELETE; or for a move, [{ n, list, id, at, move, task }], move being where to
//     (?previous=…, or ?destinationTasklist=… to another list, with task as it was)
//   made: [{ list, key, title, notes, due, parent, after, at, page }]
var waiting = (function() {
  var flying = {}, sending = false, letGo = null, held = null, count = 0;
  function key() {
    return 'tabandtick-waiting:' + currentAccount();
  }
  function read() {
    var w = currentAccount() ? stored(key()) : null;
    return { changes: (w && w.changes) || [], made: (w && w.made) || [] };
  }
  function write(w) {
    if (!currentAccount()) return;
    try {
      if (w.changes.length || w.made.length) localStorage.setItem(key(), JSON.stringify(w));
      else localStorage.removeItem(key());
    } catch (e) { /* storage is blocked, or full: it waits only while the page is open */ }
    if (letGo && !$.grep(w.made, function(n) { return n.page === thisPage; }).length) {
      letGo();
      letGo = held = null;
    }
  }
  function lock(page) {
    return 'tabandtick-page:' + page;
  }
  function hold() { // resolves once this page's lock is held
    if (!navigator.locks) return Promise.resolve();
    if (!held) held = new Promise(function(granted) {
      navigator.locks.request(lock(thisPage), function() {
        granted();
        return new Promise(function(release) { letGo = release; });
      });
    });
    return held;
  }
  // What a change leaves of one that was waiting: a delete stays a delete, and a field
  // already sent with the same value isn't sent again.
  function minus(c, method, body) {
    if (method === 'DELETE') return false;
    if (c.change === null || c.move !== undefined) return true;
    $.each(body || {}, function(field, value) {
      if (JSON.stringify(c.change[field]) === JSON.stringify(value)) delete c.change[field];
    });
    return !$.isEmptyObject(c.change);
  }
  function rowFor(todo) {
    return todo[0].waitKey || (todo[0].waitKey = thisPage + ':' + todo[0].localId);
  }
  function goesTo(c) { // the list a move goes to, if it's another
    var m = c.move && c.move.match(/[?&]destinationTasklist=([^&]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  }
  function renamed(changes, moved, id) { // Google gave a task a new id as it moved it to another list
    var list = goesTo(moved), was = encodeURIComponent(moved.id);
    $.each(changes, function(i, c) {
      if (c.list === list && c.id === moved.id) c.id = id;
      if (c.move) c.move = c.move.replace(new RegExp('([?&](?:parent|previous)=)' + was.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=&|$)', 'g'), '$1' + encodeURIComponent(id));
    });
  }
  return {
    // A change about to be sent, or with move, a move: kept until Google has it. An
    // edit straight after another to the same task joins it, as typing does.
    add: function(list, id, change, move, task) {
      var w = read(), last = w.changes[w.changes.length - 1];
      if (move === undefined && change && last && last.list === list && last.id === id && last.change && last.move === undefined) {
        $.extend(last.change, change);
        last.at = Date.now();
      } else {
        var c = { n: thisPage + ':' + (++count), list: list, id: id, at: Date.now() };
        if (move === undefined) c.change = change;
        else c.move = move;
        if (task) c.task = task;
        w.changes.push(c);
      }
      flying[list + ' ' + id] = (flying[list + ' ' + id] || 0) + 1;
      write(w);
    },
    // An answer to it, of yes (or no, which there's no point sending again)
    heard: function(list, id) {
      if (!--flying[list + ' ' + id]) delete flying[list + ' ' + id];
    },
    // Google has a change to a task: it needn't wait any more
    saw: function(method, path, body) {
      var m = path.match(/^lists\/([^/?]+)\/tasks\/([^/?]+)(\/move)?(\?.*)?$/);
      if (!m || (m[3] ? method !== 'POST' : m[4] || (method !== 'PATCH' && method !== 'DELETE'))) return;
      var list = decodeURIComponent(m[1]), id = decodeURIComponent(m[2]), w = read(), before = w.changes.length, found = false;
      w.changes = $.grep(w.changes, function(c) {
        if (c.list !== list || c.id !== id) return true;
        if (m[3]) return found || c.move !== (m[4] || '') || !(found = true); // that move (the first, if it was made twice)
        return minus(c, method, body);
      });
      if (w.changes.length !== before || method === 'PATCH') write(w);
    },
    // Lists that are gone: what was waiting for them goes too
    lists: function(all) {
      var w = read();
      function there(n) { return !!findIn(all, n.list); }
      if ($.grep(w.changes, there).length === w.changes.length && $.grep(w.made, there).length === w.made.length) return;
      write({ changes: $.grep(w.changes, there), made: $.grep(w.made, there) });
    },
    // A list's tasks, as they'll be once Google has what's waiting
    on: function(list, tasks, completed) {
      var mine = $.grep(read().changes, function(c) { return c.list === list || goesTo(c) === list; });
      if (!mine.length) return tasks;
      var byId = {}, children = { '': [] }, moved = false, added = [];
      $.each(inOrder(tasks), function(i, task) {
        byId[task.id] = $.extend({}, task);
        (children[task.parent || ''] = children[task.parent || ''] || []).push(task.id);
      });
      $.each(mine, function(i, c) {
        var task = byId[c.id], other = goesTo(c);
        if (other && other !== list) { // to another list, its subtasks with it
          if (task) task.gone = true;
          return;
        }
        if (other && c.list !== list) { // from another list: as it was then, unless it's here already
          if (task) delete task.gone;
          else if (c.task) added.push(task = byId[c.id] = $.extend({}, c.task, { id: c.id, parent: undefined }));
        }
        if (!task) return;
        if (c.change === null) {
          task.gone = true;
        } else if (c.move !== undefined) { // out of its place, and after the one it went after
          var q = new URLSearchParams(c.move.replace(/^\?/, '')), to = q.get('parent') || '', after = q.get('previous');
          if (to && !byId[to]) return; // (its new parent was deleted)
          var from = children[task.parent || ''] || [];
          if ($.inArray(task.id, from) >= 0) from.splice($.inArray(task.id, from), 1);
          var into = children[to] = children[to] || [];
          into.splice(after && $.inArray(after, into) >= 0 ? $.inArray(after, into) + 1 : 0, 0, task.id);
          task.parent = to || undefined;
          moved = true;
        } else {
          $.extend(task, c.change);
          if (task.due === null) delete task.due;
          if (task.deadline === null) delete task.deadline;
          if (c.change.status === 'completed' && !task.completed) task.completed = new Date(c.at).toISOString();
        }
      });
      if (moved) { // places that sort as they now are
        $.each(children, function(parent, ids) {
          $.each(ids, function(i, id) { byId[id].position = ('0000000000' + i).slice(-10) + '0000000000'; });
        });
      }
      var shown = $.grep($.map(tasks.concat(added), function(task) { return byId[task.id]; }), function(task) {
        var parent = task.parent && byId[task.parent];
        if (task.gone || (parent && parent.gone)) return false;
        return completed || (task.status !== 'completed' && !(parent && parent.status === 'completed'));
      });
      return $.map(shown, function(task) { delete task.gone; return task; });
    },
    // Sends what's waiting, one at a time and in order, each only if Google hasn't had a
    // change to its task since it was made (as when a change was saved as the page closed,
    // and that wasn't heard). then(sent) once it's done, or can't be for now.
    send: function(then) {
      var w = read(), fixed = function(c) { return viewOnly(c.list) || viewOnly(goesTo(c)); };
      if ($.grep(w.changes, fixed).length) { // to a list you can only view now: not sent, as the server would put them back
        w.changes = $.grep(w.changes, fixed, true);
        write(w);
      }
      var todo = $.grep(w.changes, function(c) { return !shared.isCloud(c.list); }), started = session, sent = false, before = {};
      if (sending || !todo.length) return then && then(false);
      sending = true;
      function stop() {
        sending = false;
        if (then) then(sent);
      }
      (function next(i) {
        if (started !== session) return;
        if (i === todo.length) return stop();
        var c = todo[i], task = c.list + ' ' + c.id, path = 'lists/' + encodeURIComponent(c.list) + '/tasks/' + encodeURIComponent(c.id);
        if (flying[task]) return stop(); // what's after it waits for it
        function drop(all) { // just this one, or all of its task's
          var w = read();
          w.changes = $.grep(w.changes, function(other) {
            if (other.list !== c.list || other.id !== c.id) return true;
            if (all) return false;
            return other.n !== c.n || (c.change ? minus(other, 'PATCH', c.change) : false);
          });
          write(w);
          next(i + 1);
        }
        function failed(status) {
          if (!status || status === 401 || shouldRetry('GET', { status: status, reason: lastReason })) return stop(); // not now
          if (status !== 404) showFailure('Could not save a change made without a connection.', status);
          drop(status === 404);
        }
        function go() {
          if (c.at <= before[task]) return drop(); // Google has something newer
          sent = true;
          if (c.move !== undefined) send('POST', path + '/move' + c.move, null, function(result) {
            if (goesTo(c) && result && result.id && result.id !== c.id) { // what follows is for its new id
              var w = read();
              renamed(todo.slice(i + 1), c, result.id);
              renamed(w.changes, c, result.id);
              write(w);
            }
            next(i + 1);
          }, failed);
          else send(c.change ? 'PATCH' : 'DELETE', path, c.change, function() { next(i + 1); }, failed);
        }
        if (task in before) return go();
        send('GET', path + '?fields=updated', null, function(found) {
          before[task] = Date.parse(found && found.updated) || 0;
          go();
        }, failed);
      })(0);
    },
    // Whether anything's waiting, for this account; with here, only what this page can send
    any: function(here) {
      var w = read();
      return w.changes.length > 0 || $.grep(w.made, function(n) { return !here || n.page === thisPage; }).length > 0;
    },
    // A new task about to be sent, or that couldn't be: kept until it's made
    newTask: function(todo, values) {
      var el = todo[0], list = el.card[0].list, k = rowFor(todo), w = read();
      if (shared.isCloud(list)) return;
      var above = siblingAbove(todo, function(other) { return other.id && !$(other).hasClass('checked') && other.googleParent === el.parentTask; });
      var entry = { list: list, key: k, title: values.title, notes: values.notes, due: values.due, deadline: values.deadline,
        parent: isLocal(el.parentTask) ? '' : el.parentTask || '', after: above ? above.id : '', at: el.madeAt || (el.madeAt = Date.now()), page: thisPage };
      var at = $.inArray(k, $.map(w.made, function(n) { return n.key; }));
      if (at >= 0) w.made[at] = entry; // in its place, as they're made in order
      else w.made.push(entry);
      write(w);
      hold();
    },
    // It's made, or it's gone
    saved: function(todo) {
      var k = todo[0].waitKey;
      if (!k) return;
      var w = read();
      w.made = $.grep(w.made, function(n) { return n.key !== k; });
      write(w);
    },
    // Rows for the new tasks that a closed page left in this list, which are then made.
    // Not one that Google made as the page closed: it's there already.
    adopt: function(card, tasks) {
      var list = card[0].list;
      if (!navigator.locks || !$.grep(read().made, function(n) { return n.list === list && n.page !== thisPage; }).length) return;
      var started = session;
      navigator.locks.request('tabandtick-adopt', function() {
        return navigator.locks.query().then(function(state) {
          if (started !== session || !$.contains(document, card[0])) return;
          var alive = {}, w = read(), mine = [];
          $.each(state.held || [], function(i, l) { alive[l.name] = true; });
          w.made = $.grep(w.made, function(n) {
            if (n.list !== list || n.page === thisPage || alive[lock(n.page)]) return true;
            var there = $.grep(tasks, function(task) {
              return $.trim(text(task.title)) === $.trim(n.title) && Date.parse(task.updated) > n.at - 300000; // (clocks differ)
            });
            if (there.length) return false;
            n.page = thisPage;
            mine.push(n);
            return true;
          });
          write(w);
          if (!mine.length) return;
          return hold().then(function() {
            $.each(mine, function(i, n) {
              var parent = n.parent && document.getElementById(n.parent) ? n.parent : undefined;
              var row = taskRow({ parent: parent }, card), todo = row.children('.todo'), after = n.after && document.getElementById(n.after);
              todo[0].waitKey = n.key;
              todo[0].madeAt = n.at;
              if (after && $.contains(card[0], after) && after.parentTask === parent) family($(after).parent()).last().after(row);
              else if (parent) $(document.getElementById(parent)).parent().after(row);
              else card.find('.claire').prepend(row);
              setValues(todo, { title: n.title, notes: n.notes, due: n.due, deadline: n.deadline });
              saveTask(todo);
            });
            refreshRows();
          });
        });
      });
    },
    forget: function(email) {
      try { localStorage.removeItem('tabandtick-waiting:' + email); } catch (e) { /* storage is blocked */ }
      flying = {};
      sending = false;
    }
  };
})();

// While anything here waits for a connection: tried again every 20 seconds, as the
// 'online' event doesn't always come. And while the kept copy shows, Google's lists.
var retryTimer;

function retrySoon() {
  if (retryTimer) return;
  retryTimer = setInterval(function() {
    if (!keptShown && !waiting.any(true) && !$('.todo').filter(function() { return this.failed && isUnsaved($(this)); }).length) {
      clearInterval(retryTimer);
      retryTimer = null;
      return;
    }
    saveAll();
    if (keptShown) refreshAll();
    else waiting.send();
  }, 20000);
}

var keptShown = 0; // when the copy shown was kept, while it's shown instead of Google's

// Couldn't log in: if that's for want of a connection, the kept copy, or else(). The
// server says so; Google is asked as well, as a sign-in that's been away a while may
// not know.
function ifOffline(reason, orElse) {
  if (tasksLoaded || !kept.copy()) return orElse();
  if (reason === 'no connection' || navigator.onLine === false) return startKept() || orElse();
  fetch(API, { mode: 'no-cors', cache: 'no-store' }).then(function() { orElse(); }, function() { startKept() || orElse(); });
}

// Opening Tab & Tick: the kept copy shows at once, while you're signed in and Google's
// lists are fetched, rather than Loading. What's asked of Google meanwhile (see send)
// waits for the sign-in, and a change is kept in the browser too (see waiting). Then
// Google's lists replace the copy (see refreshAll), each once nothing in it is being edited.
var signingIn = null;  // what waits for the sign-in's answer, while it's awaited
var keptQuiet = false; // the kept copy shows, without a message, as Google's is on its way
var toFinish = false;  // what start() does besides showing the lists is still to do

function keptFirst() {
  if (tasksLoaded || signingIn || !kept.copy()) return;
  var started = session;
  signingIn = [];
  keptQuiet = toFinish = true;
  startKept();
  setTimeout(function() { // the sign-in sometimes never answers
    if (started === session && signingIn) handleAuthResult(false, 'no answer');
  }, 10000);
}

function signInAnswered(ok) {
  var waits = signingIn || [];
  signingIn = null;
  $.each(waits, function(i, f) { f(ok); });
}

// Couldn't sign in, with the kept copy on screen: it stays, saying why, and signing in
// is tried again every so often (see retrySoon).
function keptStays(reason) {
  var started = session;
  function offline() {
    if (started !== session || !keptQuiet) return;
    keptQuiet = false;
    sayKept();
  }
  function logIn() {
    if (started !== session || !keptQuiet) return;
    keptQuiet = false;
    showMessage(KEPT_LOG_IN, 'Log in', handleAuthClick);
  }
  retrySoon();
  if (reason === 'no connection' || navigator.onLine === false) return offline();
  fetch(API, { mode: 'no-cors', cache: 'no-store' }).then(logIn, offline);
}

var KEPT_LOG_IN = 'To see what’s new and save changes, log in again.';

// Google's tasks in place of the kept ones, in each list: those being edited are tried
// again until they aren't.
function freshen() {
  var started = session;
  if (!$('#cards .card').filter(function() { return this.keptTasks; }).length) return;
  setTimeout(function() {
    if (started !== session) return;
    $('#cards .card').each(function() { if (this.keptTasks) reload($(this)); });
    freshen();
  }, 3000);
}

// The kept copy, as start() shows Google's: says whether there was one.
function startKept() {
  var copy = kept.copy(), email = currentAccount();
  if (tasksLoaded || !copy) return false;
  tasksLoaded = true;
  outOfDate = true; // Google's, once it can be: see refreshAll
  keptShown = copy.at || Date.now();
  lists = withShared(copy.lists);
  showHome(false);
  showStatus('');
  $('body').addClass('signed-in').toggleClass('can-share', !!auth.canShare).toggleClass('can-switch', !!auth.canSwitch);
  showAccounts();
  showProfile($.grep(accounts(), function(a) { return a.email === email; })[0] || null);
  showLists(); // each list's tasks: see loadCard
  if (inApp) inApp.ready();
  if (keptQuiet) return true;
  sayKept();
  retrySoon();
  return true;
}

function sayKept() {
  var at = new Date(keptShown), today = isoDay(at) === dayFrom(0);
  var when = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) + (today ? '' : ', ' + dayName(isoDay(at)));
  showMessage('No connection. These are your lists as they were at ' + when + '.');
}

// Google's lists are back: Google's tasks replace the kept ones (see reload).
function keptGone() {
  if (!keptShown) return;
  keptShown = 0;
  keptQuiet = false;
  var says = $('#message span').text();
  if (/^No connection\./.test(says) || says === KEPT_LOG_IN) hideMessage();
}

// Your Google Tasks lists, with those that are shared marked so, and then shared lists
// not (yet) in your Google Tasks: see shared.js.
function withShared(googleLists) {
  return shared.withGoogle(googleLists);
}

function startShared() {
  var started = session;
  shared.start(function() {
    if (started !== session) return;
    lists = withShared(lists);
    showLists();
    syncListOrder();
    loadTaskTimes();
    $('#cards .card.shared').each(function() { if (!this.sharers) showSharers($(this)); });
    openLink();
  });
}

function findList(id) {
  return $.grep(lists, function(list) { return list.id === id; })[0];
}

function cardFor(id) {
  return $('#cards .card').filter(function() { return this.list === id; });
}

// The sidebar, and a card for each list that isn't hidden.
function showLists() {
  putInOrder(lists);
  $('#lists').empty().append($.map(lists, function(list) {
    return $('<li draggable="true"></li>').append($('<label></label>').append(
      $('<input type="checkbox"/>').prop('checked', !isHidden(list.id)).attr('data-list', list.id),
      $('<span class="name"></span>').text(list.title),
      list.shared ? $(PEOPLE).attr('aria-label', 'Shared').attr('role', 'img') : null,
      $('<span class="count"></span>').text(list.count === undefined ? '' : list.count)
    ));
  }));
  var hidden = $.grep(lists, function(list) { return isHidden(list.id); }).length;
  $('#none-shown').toggle(tasksLoaded && lists.length > 0 && hidden === lists.length);
  $('#cards .card').each(function() {
    if (!findList(this.list) || isHidden(this.list)) $(this).remove();
  });
  var last = null; // the card before, once it's in its place
  $.each(lists, function(i, list) {
    if (isHidden(list.id)) return countHidden(list);
    var card = cardFor(list.id), made = !card.length;
    if (made) card = newCard(list);
    if (list.shared && !card[0].seenBefore) card[0].seenBefore = lastSeen(list.id);
    if (made || !card.is(last ? last.next() : $('#cards').children().first())) {
      if (last) last.after(card);
      else $('#cards').prepend(card);
    }
    last = card;
    if (!card.find('.list-title').is(':focus')) card.find('.list-title').val(list.title);
    card.find('.claire').attr('aria-label', list.title);
    card.toggleClass('shared', !!list.shared);
    var fixed = !!list.viewOnly && !!list.shared;
    if (card.hasClass('view-only') !== fixed) card.toggleClass('view-only', fixed).find('ul.list > li').each(function() { lockRow($(this), fixed); });
    card.find('.list-title').prop('readOnly', fixed);
    card.find('[data-list-do=delete]').text(list.shared && !list.owned ? 'Leave list' : 'Delete list');
    showMute(card, list);
    card.find('[data-list-do=text]').text(shareSheet() ? 'Send as text' : 'Copy as text');
    if (made && list.shared) showSharers(card);
    card.find('.done-list').attr('aria-label', 'Completed in ' + list.title);
    if (made) loadCard(card);
  });
  var cards = $('#cards .card');
  cards.each(function(i) {
    $(this).find('[data-list-do=left]').prop('hidden', i === 0);
    $(this).find('[data-list-do=right]').prop('hidden', i === cards.length - 1);
  });
  showTabs();
  refreshRows();
}

// ---- On a phone: a tab for each list shown, and only the chosen list's card, as in
// Google's Tasks app. The tabs are always made; the stylesheet shows them on phones.
// Phones have no sidebar, so once a list is hidden, a last tab opens the lists' panel,
// where it can be ticked to show it again.

function chosenTab(id) {
  try {
    if (id) localStorage.setItem('tabandtick-tab', id);
    return localStorage.getItem('tabandtick-tab');
  } catch (e) { return id || null; }
}

function showTabs() {
  var cards = $('#cards .card'), want = chosenTab(), viewing = assignedView(), today = todayView();
  if (!cards.filter(function() { return this.list === want; }).length) want = cards.length ? cards[0].list : null;
  cards.each(function() { $(this).toggleClass('current', this.list === want); });
  showAssigned();
  if (listDrag && listDrag.tab) return; // the finger's on a tab: made again when it's let go
  $('#list-tabs').empty().append(cards.length ? $('<button type="button" role="tab" class="tab today-tab"></button>')
    .attr('aria-selected', String(today)).toggleClass('on', today).append(TODAY_TAB, $('<span class="label">Today</span>'), $('<span class="tab-count"></span>')) : null,
  anyShared() ? $('<button type="button" role="tab" class="tab assigned-tab"></button>')
    .attr('aria-selected', String(viewing)).toggleClass('on', viewing).append(PERSON_TAB, $('<span class="label">Assigned to me</span>'), $('<span class="tab-count"></span>')) : null,
  cards.map(function() {
    var list = findList(this.list) || {}, on = this.list === want && !viewing && !today;
    return $('<button type="button" role="tab" class="tab"></button>').attr({ 'data-list': this.list, 'aria-selected': String(on) })
      .toggleClass('on', on).append($('<span class="label"></span>').text(list.title || ''), list.shared ? $(PEOPLE).attr('aria-hidden', 'true') : null,
        $('<span class="tab-count"></span>'))[0];
  }).get(), $('<button type="button" class="tab new-list-tab"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>New list</button>'),
  lists.some(function(list) { return isHidden(list.id); })
    ? $('<button type="button" class="tab hidden-tab" aria-controls="side"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/><path d="M4 4l16 16"/></svg>Hidden lists</button>')
      .attr('aria-expanded', String($('body').hasClass('side-open')))
    : null);
  showTabCounts();
  showAssigned();
  var on = $('#list-tabs .tab.on')[0];
  if (on) scrollToTab(on);
  shared.showing(); // a shared list on screen, or no longer
}

// Brings a tab into sight along the tabs, as scrollIntoView would, but only by scrolling
// them sideways: scrollIntoView also scrolls the page to them, which jumps when it's
// scrolled down a list. One wider than the tabs shows its start.
function scrollToTab(tab) {
  var strip = tab.parentNode, box = strip.getBoundingClientRect(), at = tab.getBoundingClientRect();
  if (at.left < box.left || at.width > box.width) strip.scrollLeft += at.left - box.left;
  else if (at.right > box.right) strip.scrollLeft += at.right - box.right;
}

// Assigned to me and Today, where a page can be a list's or theirs: in place of a list's
// id (see startSwipe). Not ones Google would give a list.
var ASSIGNED = '*', TODAY = '+';

// The page a tab is for, and the one whose tab is on: a list's id, ASSIGNED or TODAY
function tabPage(tab) {
  return $(tab).hasClass('assigned-tab') ? ASSIGNED : $(tab).hasClass('today-tab') ? TODAY : $(tab).attr('data-list');
}

// While a swipe to another page settles, that page: the counts are as if it's chosen
// already (see settleSwipe)
var tabComing = null;

function pageOn() {
  return tabComing || tabPage($('#list-tabs .tab.on'));
}

// How many open tasks in shared lists are yours, and how many are due today or before
// (see showAssigned)
var yoursOpen = 0, todayOpen = 0;

// On a phone, each other list's tab says how many open tasks it has, as in Google's app
// (see updateToDoCount), Assigned to me's how many are yours, and Today's how many are
// due today or before; not the one shown, nor one with none. One going as a swipe
// settles is left as it is (see settleSwipe).
function showTabCount(tab, on) {
  var id = tabPage(tab), list = id !== ASSIGNED && id !== TODAY && findList(id), count = $(tab).find('.tab-count');
  var n = id !== on && (id === ASSIGNED ? yoursOpen : id === TODAY ? todayOpen : list && list.count);
  if (count.hasClass('leaving')) return;
  count.toggle(!!n).empty().append(n ? [$('<span aria-hidden="true"></span>').text(n)[0], $('<span class="sr-only"></span>').text(', ' + n + ' open')[0]] : null);
}

function showTabCounts() {
  var on = pageOn();
  $('#list-tabs .tab').filter('.today-tab, .assigned-tab, [data-list]').each(function() { showTabCount(this, on); });
}

function chooseTab(id) {
  chosenTab(id);
  assignedView(false);
  showTabs();
  refreshRows();
}

// ---- Assigning a task in a shared list to one of its people, as Google Chat does in a
// space: their face and name under it, and Assign in its details. Kept on Tab & Tick's
// server, as Google Tasks can't be told (see shared.assign): they're told, and only they
// are reminded of it on its day.

var PERSON_ICON = '<svg class="icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="6.5" cy="5.5" r="2.5" stroke="currentColor" stroke-width="1.4" fill="none"/><path d="M2 13.5c.5-2.4 2.3-3.7 4.5-3.7s4 1.3 4.5 3.7M12.5 4.5v4M10.5 6.5h4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" fill="none"/></svg>';
// The chevron of a dropdown, as the task page's list has (see .role-menu)
var CHEVRON = '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>';
// A calendar, for Today
var TODAY_TAB = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>';
var PERSON_TAB = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 20c.8-3.8 4-6 8-6s7.2 2.2 8 6"/></svg>';

// Who a task is for, if it's in a shared list and they're known: their person
function assigneeOf(el) {
  var list = el && el.card && el.card[0].list;
  if (!el || !el.assignee || !list || !shared.isShared(list)) return null;
  return shared.who(list, el.assignee);
}

// Their face and name under the task, and on the Assign chip; the task's yours or not
// (see showAssigned). In a list you can only view, the chip still shows in its details and
// on its page, as its dates do, but can't be pressed (see lockRow). Says whether it's for anyone.
function showWho(row, completed) {
  var el = row.children('.todo')[0], person = assigneeOf(el), shared_ = !!(el.card && shared.isShared(el.card[0].list));
  var name = person && (person.user === shared.me() ? 'You' : firstName(person)), key = person ? person.user : '', fixed = viewOnly(el.card);
  row.toggleClass('mine', !!person && person.user === shared.me()).toggleClass('can-assign', shared_ && !completed && !fixed)
    .toggleClass('who-only', shared_ && !completed && fixed && !!person);
  var who = row.children('.meta').find('.who'), chip = row.find('.pick-person');
  if (who[0].drawn !== key) { // not made again each time: its picture would load again
    who[0].drawn = key;
    who.empty().append(person ? [face(person, 16)[0], $('<span></span>').text(name)[0]] : null);
    chip.children('.person-face').empty().append(person ? face(person, 20) : PERSON_ICON);
  }
  who.attr('title', person ? 'Assigned to ' + (person.name || person.email) : null);
  chip.toggleClass('on', !!person).attr('aria-label', person ? 'Assigned to ' + (person.name || person.email) + (fixed ? '' : ', change') : 'Assign to someone')
    .children('.person-label').text(person ? name : 'Assign');
  row.find('.clear-person').toggle(!!person);
  return !!person;
}

// The list's people, to choose from: those who've joined it, and can change it
function openAssign(row) {
  var el = row.children('.todo')[0], pick = row.find('.assign'), menu = pick.children('.people-menu');
  if (!el.card) return;
  shared.people(el.card[0].list, function(all) {
    var me = shared.me();
    menu.empty().append($.map(all, function(p) {
      if (!p.user || p.pending || p.role === 'reader') return null; // nor those who can only view it
      return $('<button type="button" role="menuitemradio"></button>').attr({ 'data-person': p.user, 'aria-checked': String(p.user === el.assignee) })
        .append(face(p, 24), $('<span class="name"></span>').text((p.name || p.email) + (p.user === me ? ' (you)' : '')))[0];
    }));
    closeMenu();
    pick.addClass('menu-open').children('.pick-person').attr('aria-expanded', 'true');
    // Above, if it would go past the foot of the window, as a task's menu does (see openMenu):
    // on a wide screen the lists' area scrolls sideways, and so cuts off what goes past its foot
    menu.removeClass('up').toggleClass('up', menu[0].getBoundingClientRect().bottom > window.innerHeight);
  }, function(status) { showFailure('Could not load who’s in this list.', status); });
}

// Gives the task to someone (their user id), or to no one (null)
function assignTask(todo, user) {
  var el = todo[0], list = el.card && el.card[0].list, was = el.assignee || null;
  user = user || null;
  if (!list || user === was || cantChange(list)) return;
  if (!el.id) return showMessage('Try again in a moment, once it’s saved.');
  var pending = forYou[el.id]; // being given to you (see giveToYou): this instead, unless it can't be
  delete forYou[el.id];
  el.assignee = user;
  renderMeta(todo.parent());
  showAssigned(); // it stays in Assigned to me until it's left
  shared.assign(list, el.id, user, function() {
    var person = assigneeOf(el);
    kept.assign(list, el.id, user);
    if (assignedView() && was === shared.me()) announce('No longer assigned to you');
    else announce(person ? 'Assigned to ' + (person.name || person.email) : 'Unassigned');
  }, function(status) {
    el.assignee = was;
    if (pending && was === shared.me()) { // still to be given to you: asked again from the start
      forYou[el.id] = { el: el, list: pending.list };
      giveToYou(el.id, 0, session);
    }
    renderMeta(todo.parent());
    showAssigned();
    if (status === 409) showMessage('Could not assign it yet. Try again in a moment.');
    else showFailure('Could not assign “' + $.trim(todo.val()) + '”.', status);
  });
}

// Someone gave a task in a shared list to someone else, or to no one: see heard() in
// shared.js. ref: your id for it in Google.
function showAssignee(listId, ref, user) {
  var todo = rowFor(cardFor(listId), { id: ref }).children('.todo'), was = todo.length && todo[0].assignee;
  kept.assign(listId, ref, user);
  if (!todo.length) return;
  todo[0].assignee = user || null;
  renderMeta(todo.parent());
  showAssigned();
  if (assignedView() && was === shared.me() && user !== was) announce('“' + $.trim(todo.val()) + '” is no longer assigned to you');
}

// A task made in Assigned to me, in a shared list, is yours, as one made in Google's
// Starred view is starred: yours at once, and on the server once it can be. That's once
// Google has made it (see nowMade) and the sync has copied it to the server, which can
// take a while, so it's asked again and again for about half a minute (FOR_YOU_TRIES),
// while the task's still there and no one's given it to anyone else. The server is asked
// to give it to you only if it's still no one's, so a choice someone else made meanwhile
// stays: then it shows as theirs. If it never works, it says so, and either way the task
// stays in the view until that's left.

var FOR_YOU_TRIES = [1000, 2000, 3000, 5000, 8000, 12000]; // the waits before each try, in ms
var FOR_YOU_WAIT = 15000; // a try not answered by then counts as a no, and the next comes: an answer is dropped if the server's session is made again meanwhile (see answer in shared.js)
var forYou = {}; // being given to you, by task id: { el, list }. Shown as yours meanwhile (see taskRow)
var stayInView = {}; // made in the view, but couldn't be given to you, by task id

function madeForYou(todo) {
  var el = todo[0], list = el && el.card && el.card[0].list, me = shared.me();
  if (el && $('body').hasClass('today-view')) { // in Today, it's due today: a date typed in it is read still (see takeDate)
    if (!current(todo).due) {
      todo.parent().find('.due').val(el.dueOfView = dayFrom(0));
      renderMeta(todo.parent());
    }
    return;
  }
  if (!list || !$('body').hasClass('assigned-view') || !shared.isShared(list) || !me || el.assignee) return; // (as this page shows it: see keydown)
  el.assignee = me;
  el.forYou = true; // until Google's made it
  renderMeta(todo.parent());
}

function giveToYou(id, tries, began) {
  setTimeout(function() {
    var g = forYou[id], me = shared.me();
    if (began !== session || !g) return;
    var el = document.getElementById(id) || g.el; // (its row's made again when the list's loaded)
    if (el.deleted && !el.gone) return giveToYou(id, tries, began); // deleted or moved, which can still be undone: once that's settled
    if (el.gone || !$.contains(document, el) || !el.card || el.card[0].list !== g.list || el.assignee !== me) { // gone, or given to someone else meanwhile
      delete forYou[id];
      if (!el.gone && el.assignee && el.assignee !== me && $.contains(document, el)) { // someone else's, heard of another way (a reload, Realtime): as for 412 below
        stayInView[id] = true;
        showAssigned();
      }
      return;
    }
    g.el = el;
    var answered = false, watch;
    var once = function(f) { // the answer, or the wait running out, whichever comes first
      return function(status, theirs) {
        if (answered) return;
        answered = true;
        clearTimeout(watch);
        f(status, theirs);
      };
    };
    var failed = once(function(status, theirs) {
      if (began !== session || forYou[id] !== g) return;
      if (status === 412 && theirs) { // someone gave it to another meanwhile: theirs it stays
        delete forYou[id];
        var it = document.getElementById(id);
        if (it && it.assignee === me) {
          stayInView[id] = true;
          showAssignee(g.list, id, theirs);
        }
        return;
      }
      if (tries + 1 < FOR_YOU_TRIES.length) return giveToYou(id, tries + 1, began);
      delete forYou[id];
      var now = document.getElementById(id);
      if (!now || now.assignee !== me) return;
      now.assignee = null;
      stayInView[id] = true;
      renderMeta($(now).parent());
      showAssigned();
      var text = 'Couldn’t assign “' + $.trim(now.value) + '” to you.';
      if (undoShown || ($('#message').is(':visible') && $('#message button').is(':visible'))) announce(text); // not over Undo, Retry or Log in
      else showMessage(text, null, null, 5000);
    });
    watch = setTimeout(function() { failed(); }, FOR_YOU_WAIT); // (if it went through after all, the next try finds it yours already, and that's done)
    shared.assign(g.list, id, me, once(function() {
      if (forYou[id] === g) delete forYou[id];
      var now = document.getElementById(id);
      if (now && now.assignee === me) kept.assign(g.list, id, me);
    }), failed, true); // only if it's still no one's
  }, FOR_YOU_TRIES[tries]);
}

// ---- Assigned to me: only your tasks, from every shared list, each under its list's
// name, as Google's app has Starred. On a phone, a tab before the lists; on a computer,
// above them. Chosen on this device.

// (Leaving it, to a list, leaves Today too: see chooseTab)
function assignedView(on) {
  try {
    if (on !== undefined) localStorage.setItem('tabandtick-view', on ? 'assigned' : '');
    return localStorage.getItem('tabandtick-view') === 'assigned' && anyShared();
  } catch (e) { return !!on && anyShared(); }
}

function anyShared() {
  return lists.some(function(list) { return list.shared; });
}

// Swiped to, the page stays where it is (see settleSwipe); otherwise it goes to the top
function viewAssigned(on, swiped) {
  goToView(function() { assignedView(on); }, on && 'Assigned to me', swiped);
}

function viewToday(on, swiped) {
  goToView(function() { todayView(on); }, on && 'Today', swiped);
}

function goToView(choose, name, swiped) {
  taskPage.close();
  closeMenu();
  var active = $(document.activeElement);
  if (active.closest('#cards ul.list').length) active.blur(); // a task being edited is left, or it'd stay (see showAssigned)
  choose();
  showTabs();
  refreshRows();
  if (!swiped) window.scrollTo(0, 0);
  announce(name || $('#list-tabs .tab.on').text() || 'All lists');
}

// Whether a page, a list's id, ASSIGNED or TODAY, is there to be shown (see startSwipe)
function pageThere(id) {
  return id === ASSIGNED ? anyShared() : id === TODAY ? lists.length > 0 && $('#cards .card').length > 0 : cardFor(id).length > 0;
}

// Which of the two is on: what the page says of what can't be done there
function viewName() {
  return todayView() ? 'Today' : 'Assigned to me';
}

// ---- Today: the tasks with a date that aren't done, from every list, each under its
// list's name, as Assigned to me has them: under Overdue, Today, Tomorrow and Later, by
// date. Google Tasks' own apps have no such view (only Starred); Microsoft To Do has My
// Day and Planned. Dates are Google's own; a reminder time doesn't change where one goes.
// On a phone, the first tab; on a computer, above the lists. Chosen on this device.

function todayView(on) {
  try {
    if (on !== undefined) localStorage.setItem('tabandtick-view', on ? 'today' : '');
    return localStorage.getItem('tabandtick-view') === 'today' && lists.length > 0;
  } catch (e) { return !!on; }
}

// What Today shows, whether it's on or not: for each card, its rows, whether each is
// shown, its place (a CSS order: the rows stay in the list's order, so nothing's moved
// back on leaving), and the heading over it, if any; and how many are due today or
// before. A task and its subtasks go together, by the first date among them; one with
// none of its own is shown over a subtask that has one, as Assigned to me does. As a
// search does, a task being edited there, or open on its page, stays until it's left.
function todayPage() {
  var today = dayFrom(0), tomorrow = dayFrom(1), n = 0, any = false, active = document.activeElement, cards = [];
  $('#cards .card').each(function() {
    var card = $(this), rows = card.find('.claire > li'), families = [], shown = [], order = [], group = [];
    rows.each(function(i) {
      var row = $(this), todo = row.children('.todo'), due = !todo.hasClass('checked') && current(todo).due || '';
      if (!row.hasClass('subtask') || !families.length) families.push({ at: families.length, rows: [], due: '' });
      var f = families[families.length - 1];
      f.rows.push(i);
      if (due && (!f.due || due < f.due)) f.due = due;
      if (due && due <= today) n++;
      var el = todo[0];
      shown[i] = !!due || (!el.id && !el.arriving) || taskPage.has(el) || $.contains(this, active);
      group[i] = null;
    });
    // Where each goes: by its date; but one being edited, open on its page, or new, stays
    // where it was until it's left (see the focusout in script.js), as a sorted list's
    // does, and a new one goes after the one it was made after
    $.each(families, function(i, f) {
      var first = $(rows[f.rows[0]]).children('.todo')[0], held = f.rows.some(function(at) {
        var el = $(rows[at]).children('.todo')[0];
        return !el.id || taskPage.has(el) || $.contains(rows[at], active);
      });
      if (f.due) shown[f.rows[0]] = true; // over its subtasks
      f.key = !held ? f.due : first.todayKey !== undefined ? first.todayKey : i ? families[i - 1].key : f.due;
      first.todayKey = f.key;
    });
    var sorted = families.slice().sort(function(a, b) {
      if (a.key !== b.key) return !a.key ? 1 : !b.key ? -1 : a.key < b.key ? -1 : 1;
      return a.at - b.at;
    }), k = 0, heading = null;
    $.each(sorted, function(i, f) {
      var name = !f.key ? null : f.key < today ? 'Overdue' : f.key === today ? 'Today' : f.key === tomorrow ? 'Tomorrow' : 'Later';
      if (name && name !== heading) group[f.rows[0]] = heading = name;
      $.each(f.rows, function(j, at) { order[at] = k++; });
    });
    var some = shown.indexOf(true) >= 0;
    any = any || some;
    cards.push({ card: card, rows: rows, shown: shown, order: order, group: group, any: some });
  });
  var none = tasksLoaded && !any ? 'No tasks have a date. Give one a date, in any list, and it’s here.' : '';
  return { cards: cards, n: n, none: none };
}

// The rows either side of this one, of those filtered, as they're seen: in Today, in its
// order (see todayPage)
function seenBeside(row, filter) {
  if (!$('body').hasClass('today-view')) return { previous: row.prevAll(filter).first(), next: row.nextAll(filter).first() };
  var seen = row.parent().children(filter).add(row).get().sort(function(a, b) { return (+a.style.order || 0) - (+b.style.order || 0); });
  var at = seen.indexOf(row[0]);
  return { previous: $(seen[at - 1] || []).not(row), next: $(seen[at + 1] || []).not(row) };
}

// Do today, in a task's menu (and so on its page, on a phone): its date is today, as if
// chosen, so a repeating one's is as Google keeps it then (see keptDate). With an undo.
function doToday(todo) {
  var el = todo[0], row = todo.parent(), was = current(todo).due, today = dayFrom(0);
  if (!el || cantChange(el.card) || todo.hasClass('checked') || was === today) return;
  row.find('.due').val(today).trigger('change');
  showAssigned(); // in Today, it goes under Today
  var undone = false;
  function undo() {
    undone = true;
    row.find('.due').val(was).trigger('change');
    showAssigned();
  }
  canUndo(function() { return !undone && $.contains(document, el) && current(todo).due === today; }, undo);
  showMessage('Due Today.', 'Undo', undo, 5000);
}

// What Assigned to me shows, whether it's on or not: for each card, its rows and whether
// each is shown, and whether any is; how many open tasks are yours; and what it says if
// none are. Your open tasks, and those they're under; and, as a search does, a task made
// or being edited there, or open on its page, until it's left.
function assignedPage() {
  var n = 0, known = shared.started(), active = document.activeElement, cards = [];
  $('#cards .card').each(function() {
    var card = $(this), rows = card.find('.claire > li'), inShared = shared.isShared(this.list), under = {};
    function yours(row) { return row.hasClass('mine') && !row.children('.todo').hasClass('checked'); }
    rows.each(function() {
      if (!yours($(this))) return;
      var parent = $(this).children('.todo')[0].parentTask;
      if (parent) under[parent] = true;
      n++;
    });
    var shown = rows.map(function() {
      var row = $(this), el = row.children('.todo')[0];
      return inShared && !!(yours(row) || under[taskKey(el)] || (!el.id && !el.arriving) || stayInView[el.id] || taskPage.has(el) || $.contains(this, active)); // (not someone else's new one: see heardNew)
    }).get();
    cards.push({ card: card, rows: rows, shown: shown, any: shown.indexOf(true) >= 0 });
    if (inShared && !this.assigneesKnown) known = false;
  });
  // None of yours: once that's known (see shared.started). Without a connection, who's
  // in the lists isn't, so neither is who their tasks are for.
  var none = tasksLoaded && !n ? (keptShown && !keptQuiet ? 'Assigned to me needs a connection.' : known ? 'No tasks in your shared lists are assigned to you.' : '') : '';
  return { cards: cards, n: n, none: none };
}

// Which tasks and lists it shows (see assignedPage), and how many are yours: on its tab
// when it isn't chosen. The others are .out-of-view: the keys pass over them (see
// keydown), and they can't be joined or moved past meanwhile.
//
// Today (see todayPage) is shown the same way, body.assigned-view and .out-of-view, with
// body.today-view for what's its own: its order and headings.
function showAssigned() {
  var today = todayView(), mine = assignedView(), on = mine || today;
  $('body').toggleClass('assigned-view', on).toggleClass('today-view', today);
  if (!mine) stayInView = {}; // until it's left (see giveToYou)
  var page = assignedPage(), day = todayPage(), n = page.n, view = today ? day : page, none = on ? view.none : '';
  $.each(view.cards, function(i, c) {
    c.rows.each(function(j) {
      $(this).toggleClass('out-of-view', on && !c.shown[j]);
      var order = today ? String(c.order[j]) : '', heading = today ? c.group[j] : null;
      if (this.style.order !== order) this.style.order = order;
      if ($(this).attr('data-today') !== (heading || undefined)) $(this).attr('data-today', heading);
    });
    c.card.find('.done-list > li.out-of-view').removeClass('out-of-view'); // ticked while it was on
    c.card.find('.done-list > li[data-today]').removeAttr('data-today').css('order', '');
    c.card.toggleClass('in-view', on && c.any);
  });
  $('#none-assigned').text(none).css('display', none ? 'block' : 'none');
  function count(button, n, said) {
    button.find('.count').empty().append(n ? [$('<span aria-hidden="true"></span>').text(n)[0], $('<span class="sr-only"></span>').text(', ' + n + ' ' + said)[0]] : null);
  }
  count($('#assigned-view').prop('hidden', !anyShared()).attr('aria-pressed', String(mine)), n, 'open');
  count($('#today-view').prop('hidden', !lists.length).attr('aria-pressed', String(today)), day.n, 'due');
  yoursOpen = n;
  todayOpen = day.n;
  $('#list-tabs .assigned-tab, #list-tabs .today-tab').each(function() { showTabCount(this, pageOn()); });
}

function newCard(list) {
  var card = $('#card-template').children().clone();
  card[0].list = list.id;
  card[0].loaded = false;
  card[0].doneShown = 0;
  card[0].doneWaiting = [];
  return card;
}

function loadCard(card) {
  var list = card[0].list;
  var mine = signingIn && kept.of(list);
  if (mine) { // as it was, until Google's are here: see keptFirst
    card[0].loaded = card[0].keptTasks = true;
    card.find('.note').hide();
    showTasks(card, waiting.on(list, mine, false));
    card.find('.done').hide();
    return;
  }
  card.find('.note').show().text('Loading…');
  fetchAll(list, 'showCompleted=false', function(tasks) {
    if (card[0].loaded || !$.contains(document, card[0])) return;
    card[0].loaded = true;
    card.find('.note').hide();
    kept.tasks(list, tasks);
    showTasks(card, tasks);
    loadTicked(card);
    countDone(card);
  }, function(status) {
    if (status === 404) { // deleted elsewhere
      lists = $.grep(lists, function(other) { return other.id !== list; });
      return showLists();
    }
    var tasks = !status && kept.of(list) && waiting.on(list, kept.of(list), false);
    if (tasks && !card[0].loaded && $.contains(document, card[0])) { // no connection: as it was
      card[0].loaded = true;
      card.find('.note').hide();
      showTasks(card, tasks);
      card.find('.done').hide(); // until Google's are shown
      if (!keptShown) {
        keptShown = kept.copy().at || Date.now();
        sayKept();
      }
      return;
    }
    card.find('.note').text('Couldn’t load this list (' + (status || 'no connection') + '). ')
      .append($('<button type="button">Retry</button>').click(function() { loadCard(card); }));
  });
}

function countHidden(list) {
  if (list.count !== undefined) return;
  list.count = ''; // asked for
  fetchAll(list.id, 'showCompleted=false', function(tasks) {
    list.count = tasks.length;
    showCount(list);
  });
}

function showCount(list) {
  $('#lists input').filter(function() { return $(this).attr('data-list') === list.id; }).siblings('.count').text(list.count);
}

// Wait for everything to be saved, then go on.
// With all, also what's waiting for a connection, which logging out would lose.
function settle(anyway, done, all) {
  saveAll();
  if (all) waiting.send();
  var tries = 0;
  (function wait() {
    var waits = all && waiting.any();
    if (!anyUnsaved() && !waits) return done();
    if (tries++ < 20) return setTimeout(wait, 250);
    showMessage(waits ? 'Some changes are waiting for a connection, and would be lost.' : 'Some changes couldn’t be saved.', anyway, done);
  })();
}

// Goes on once nothing's being saved, or in a few seconds if something still is.
function onceSaved(then) {
  var started = session, tries = 0;
  (function wait() {
    if (started !== session) return;
    if (busy() && tries++ < 20) return setTimeout(wait, 250);
    then();
  })();
}

function anyUnsaved() {
  return shared.unsaved() || moves.length > 0 || ticking > 0 || $('.todo').filter(function() { return this.saving || isUnsaved($(this)); }).length > 0;
}

function finishRemovals() {
  while (removals.length) finishRemoval(removals[0]);
}

function showList(id, show) {
  if (show) {
    hiddenLists($.grep(hiddenLists(), function(other) { return other !== id; }));
    chosenTab(id); // on a phone, the list just shown is the one on screen
    return showLists();
  }
  settle('Hide anyway', function() {
    finishRemovals();
    hiddenLists(hiddenLists().concat(id));
    showLists();
  });
}

// Puts a list just before another, or last, on this device.
function moveList(id, before) {
  if (id === before) return;
  var ids = $.map(lists, function(list) { return list.id === id ? null : list.id; }), at = before ? $.inArray(before, ids) : -1;
  ids.splice(at < 0 ? ids.length : at, 0, id);
  listOrder(ids);
  orderKept({ at: orderKept().at, waiting: true });
  syncListOrder();
  var open = $('#cards .card.current')[0];
  if (open) chosenTab(open.list); // on a phone, the list that's open stays open, though it's no longer first
  showLists();
}

// Puts a list just before another, or just after it.
function moveBeside(id, other, after) {
  var next = after ? lists[$.inArray(findList(other), lists) + 1] : findList(other);
  moveList(id, next ? next.id : null);
}

// Moves a list's card past the card beside it, -1 to the left and 1 to the right. Hidden
// lists between them stay where they are.
function moveCard(card, by) {
  var cards = $('#cards .card'), other = cards[cards.index(card) + by];
  if (!other) return;
  moveBeside(card[0].list, other.list, by > 0);
  card.find('.card-head .more').focus();
  announce(by < 0 ? 'Moved left' : 'Moved right');
}

function createList(title) {
  send('POST', 'users/@me/lists', { title: title }, function(list) {
    lists.push(list);
    chosenTab(list.id); // its tab, on a phone
    showLists();
    newTask(cardFor(list.id));
  }, function(status) {
    showFailure('Could not create that list.', status);
  });
}

// ---- Duplicate list, as Microsoft To Do has, for a list used as a template (packing,
// a weekly shop): "Name (copy)", a plain list of yours, with the same tasks, subtasks,
// notes, dates and deadlines, all unticked. Not tasks assigned from Docs or Chat, which
// belong to those, nor a repeat, which Google's API can't set. Made one task at a time,
// in order, which keeps to Google's limits on how fast; one refused for going too fast
// (403 or 429) is tried again after a wait. The copy shows once it's all there.
var COPY_WAITS = [1000, 2000, 4000, 8000, 16000];

function duplicateList(id) {
  var list = findList(id);
  if (!list) return;
  settle('Go on anyway', function() {
    showMessage('Copying “' + list.title + '”…');
    fetchAll(id, 'showCompleted=true&showHidden=true&showAssigned=false', function(tasks) {
      tasks = inOrder($.grep(tasks, function(task) { return !task.deleted && !task.assignmentInfo; }));
      var title = (list.title || 'List') + ' (copy)';
      sendCopy('POST', 'users/@me/lists', { title: title }, function(copy) {
        var made = {}, last = {}, top = {}, ids = {}, n = 0; // new ids by old; the last made under each parent; the task each is under
        $.each(tasks, function(i, task) { ids[task.id] = true; });
        (function next(i) {
          if (i >= tasks.length) return copied();
          var task = tasks[i], over = ids[task.parent] ? top[task.parent] || task.parent : null; // a subtask's subtask goes under the task (Google Tasks has one level)
          if (over) top[task.id] = over;
          var parent = over && made[over];
          if (over && !parent) return next(i + 1);
          var body = { title: task.title || '', status: 'needsAction' };
          if (task.notes) body.notes = task.notes;
          if (task.due) body.due = task.due;
          if (task.deadline) body.deadline = task.deadline;
          var query = [], under = parent || '';
          if (parent) query.push('parent=' + encodeURIComponent(parent));
          if (last[under]) query.push('previous=' + encodeURIComponent(last[under]));
          if (tasks.length > 20) showMessage('Copying “' + list.title + '”: ' + (i + 1) + ' of ' + tasks.length + '…');
          sendCopy('POST', 'lists/' + encodeURIComponent(copy.id) + '/tasks' + (query.length ? '?' + query.join('&') : ''), body, function(result) {
            made[task.id] = last[under] = result.id;
            n++;
            next(i + 1);
          }, function(status) {
            copied(status);
          });
        })(0);
        function copied(status) {
          if (!findList(copy.id)) lists.push(copy);
          chosenTab(copy.id); // its tab, on a phone
          showLists();
          if (status !== undefined) return showFailure('Copied ' + n + ' of ' + tasks.length + ' tasks to “' + title + '”; could not copy the rest.', status);
          var card = cardFor(copy.id);
          if (card.length && card[0].scrollIntoView) card[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
          showMessage('Made “' + title + '”.', null, null, 4000);
        }
      }, function(status) {
        showFailure('Could not copy that list.', status);
      });
    }, function(status) {
      showFailure('Could not copy that list.', status);
    });
  });
}

// send, trying again after a wait when Google says it's going too fast
function sendCopy(method, path, body, done, failed, tries) {
  tries = tries || 0;
  send(method, path, body, done, function(status) {
    if ((status === 403 || status === 429) && tries < COPY_WAITS.length) {
      return setTimeout(function() { sendCopy(method, path, body, done, failed, tries + 1); }, COPY_WAITS[tries]);
    }
    if (failed) failed(status);
  });
}

// ---- Send as text: a list's open tasks as lines to paste in a message, its subtasks
// indented, with dates written out (not "Tomorrow", which a message read later gets
// wrong). On a phone or tablet, through its share sheet; on a computer, or with no share
// sheet (Android's app), copied.
function shareSheet() {
  return !!navigator.share && !!window.matchMedia && matchMedia('(pointer: coarse)').matches;
}

function plainDay(day) {
  var d = day.split('-'), options = { weekday: 'short', day: 'numeric', month: 'short' };
  if (+d[0] !== new Date().getFullYear()) options.year = 'numeric';
  return new Date(d[0], d[1] - 1, d[2]).toLocaleDateString(undefined, options);
}

function listText(card) {
  var lines = [card.find('.list-title').val() || (findList(card[0].list) || {}).title || ''];
  card.find('.claire > li').each(function() {
    var row = $(this), todo = row.children('.todo'), values = current(todo);
    if (!$.trim(values.title) || todo.hasClass('checked') || row.hasClass('leaving')) return;
    var dates = [values.due ? plainDay(values.due) : '', values.deadline ? 'deadline ' + plainDay(values.deadline) : ''].filter(Boolean);
    lines.push((row.hasClass('subtask') ? '    - ' : '- ') + $.trim(values.title) + (dates.length ? ' (' + dates.join(', ') + ')' : ''));
  });
  if (lines.length === 1) lines.push('Nothing to do');
  return lines.join('\n');
}

function sendAsText(card) {
  if (!card[0].loaded) return showMessage('That list is still loading.', null, null, 3000);
  var text = listText(card), title = text.split('\n')[0];
  if (shareSheet()) {
    return navigator.share({ title: title, text: text }).catch(function(e) {
      if (!e || e.name !== 'AbortError') copyText(text, title); // not if you closed it
    });
  }
  copyText(text, title);
}

function copyText(text, title) {
  function copied() { showMessage('Copied “' + title + '” as text. Paste it in a message or email.', null, null, 4000); }
  function byHand() { // no clipboard to write to (an older web view): the page's own copy
    var area = $('<textarea readonly></textarea>').val(text).css({ position: 'fixed', top: 0, left: 0, opacity: 0 }).appendTo('body');
    area[0].select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    area.remove();
    if (ok) copied();
    else showMessage('Could not copy that list.', null, null, 4000);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(copied, byHand);
  byHand();
}

function renameList(card, title) {
  var list = findList(card[0].list), field = card.find('.list-title');
  if (!list) return;
  if (!title || title === list.title || cantChange(card)) return field.val(list.title);
  send('PATCH', 'users/@me/lists/' + encodeURIComponent(list.id), { title: title }, function() {
    list.title = title;
    showLists();
  }, function(status) {
    field.val(list.title);
    showFailure('Could not rename that list.', status);
  });
}

// Ask, saying what is in it. Deleting a list would also delete the originals of
// any tasks in it assigned from Docs or Chat, so don't.
// A shared list's menu offers to mute its notifications, once the server has said whether
// you have (…_mute_lists.sql)
function showMute(card, list) {
  card.find('[data-list-do=mute]').prop('hidden', !list.shared || !shared.mutesKnown())
    .text(shared.muted(list.id) ? 'Unmute notifications' : 'Mute notifications');
}

// Mutes a shared list's notifications for you, or unmutes them: muted, you aren't told when
// you're given a task in it or made its owner, nor reminded on its tasks' days. A reminder
// at a time you set yourself still comes. Nobody else in it is told, and your other lists
// are as they were.
function muteList(id) {
  var list = findList(id), on = !shared.muted(id);
  if (!list || !list.shared) return;
  shared.setMuted(id, on, function() {
    var card = cardFor(id);
    if (card.length) showMute(card, list);
    if (window.reminders && kept.copy()) reminders.saw(kept.copy()); // the extension's reminders too
    showMessage((on ? 'Notifications muted for “' : 'Notifications unmuted for “') + list.title + '”.', 'Undo', function() { muteList(id); }, 6000);
  }, function(status) {
    showFailure(on ? 'Could not mute that list.' : 'Could not unmute that list.', status);
  });
}

function deleteList(id) {
  var list = findList(id);
  if (list && list.shared) return settle('Go on anyway', function() {
    finishRemovals();
    forNewShared(function() { shared.remove(id); }, (list.owned ? 'delete' : 'leave') + ' a shared list');
  });
  if (id === defaultList) return showMessage('Google doesn’t let your first list be deleted.', null, null, 5000);
  settle('Go on anyway', function() {
    finishRemovals();
    fetchAll(id, 'showCompleted=true&showHidden=true&showAssigned=true', function(tasks) {
      if (tasks.some(function(task) { return task.assignmentInfo; })) {
        return showMessage('That list has tasks assigned from Docs or Chat, so delete it in Google Tasks instead.', null, null, 8000);
      }
      var done = $.grep(tasks, function(task) { return task.status === 'completed'; }).length;
      if (tasks.length - done < cardFor(id).find('.claire .todo[id]').not('.checked').length) {
        return showMessage('That list has changed, so it hasn\u2019t been deleted. Refresh and try again.', null, null, 8000);
      }
      ask({
        title: 'Delete “' + list.title + '”?',
        text: tasks.length ? 'It has ' + (tasks.length - done) + ' open and ' + done + ' completed tasks. They’ll be deleted from Google Tasks too, and this can’t be undone.' : 'It has no tasks. This can’t be undone.',
        button: 'Delete', danger: true
      }, function() {
        send('DELETE', 'users/@me/lists/' + encodeURIComponent(id), null, function() {
          lists = $.grep(lists, function(other) { return other.id !== id; });
          showLists();
          showMessage('List deleted.', null, null, 4000);
        }, function(status) {
          showFailure('Could not delete that list.', status);
        });
      });
    }, function(status) {
      showFailure('Could not check that list, so it hasn’t been deleted.', status);
    });
  });
}

// Google Tasks' "Delete all completed tasks", after asking. Google's API can only hide
// them at once, and Tab & Tick shows hidden ones, so each is deleted. Not one with open
// subtasks, which would go with it; completed subtasks go with their parent.
function deleteCompleted(id) {
  var list = findList(id);
  if (!list || cantChange(id)) return;
  settle('Go on anyway', function() {
    finishRemovals();
    fetchAll(id, 'showCompleted=true&showHidden=true', function(tasks) {
      var open = {}, gone = {}, ids = [], kept = 0, total = 0, assigned = 0;
      tasks = $.grep(tasks, function(task) { // deleting those would delete them where they were assigned too
        if (task.assignmentInfo && task.status === 'completed') assigned++;
        return !task.assignmentInfo;
      });
      $.each(tasks, function(i, task) { if (task.parent && task.status !== 'completed') open[task.parent] = true; });
      $.each(tasks, function(i, task) { // tasks first, then subtasks, which may go with them
        if (task.parent || task.status !== 'completed') return;
        if (open[task.id]) return kept++;
        gone[task.id] = true;
        ids.push(task.id);
      });
      $.each(tasks, function(i, task) {
        if (!task.parent || task.status !== 'completed') return;
        if (!gone[task.parent]) ids.push(task.id);
        total++;
      });
      total += Object.keys(gone).length;
      var some = function(n) { return n + ' completed task' + (n > 1 ? 's' : ''); };
      var stays = kept ? ' ' + some(kept) + (kept > 1 ? ' have open subtasks, so they stay.' : ' has open subtasks, so it stays.') : '';
      if (assigned) stays += ' ' + some(assigned) + (assigned > 1 ? ' were' : ' was') + ' assigned to you in Google Docs or Chat, so ' + (assigned > 1 ? 'they stay' : 'it stays') + '.';
      if (!total) return showMessage(kept ? stays.slice(1) : 'There are no completed tasks in “' + list.title + '”.', null, null, 5000);
      ask({
        title: 'Delete all completed tasks?',
        text: some(total) + ' in “' + list.title + '” will be deleted' + (list.shared ? ' for everyone who shares it' : ' from Google Tasks too') + '. This can’t be undone.' + stays,
        button: 'Delete', danger: true
      }, function() { deleteEach(cardFor(id), id, ids, some(total)); });
    }, function(status) {
      showFailure('Could not check that list, so nothing’s been deleted.', status);
    });
  });
}

// A few at a time, each going from the screen as Google deletes it.
function deleteEach(card, list, ids, said) {
  var waiting = ids.slice(), running = 0, failed = 0, status;
  showMessage('Deleting ' + said + '…');
  function next() {
    if (!waiting.length) return running || finish();
    var id = waiting.shift();
    running++;
    send('DELETE', 'lists/' + encodeURIComponent(list) + '/tasks/' + encodeURIComponent(id), null, function() { took(id); }, function(s) {
      if (s === 404) return took(id); // deleted already
      failed++;
      status = s;
      took();
    });
  }
  function took(id) {
    running--;
    var todo = id && card.find('.todo').filter(function() { return this.id === id; });
    if (todo && todo.length) {
      todo.parent().add(subtaskRows(todo)).remove();
      card[0].doneWaiting = $.grep(card[0].doneWaiting, function(task) { return task.id !== id && task.parent !== id; });
    }
    next();
  }
  function finish() {
    if (!$.contains(document, card[0])) return;
    reload(card); // a repeating one, deleted ticked, has its next one now
    countDone(card);
    refreshRows();
    if (failed) showFailure('Could not delete ' + failed + ' of the ' + said + '.', status);
    else showMessage('Deleted ' + said + '.', null, null, 4000);
  }
  for (var i = 0; i < 4; i++) next();
}

// ---- Sharing. Google Tasks can't share lists, so each person has a shared list in
// their own Google Tasks, and Tab & Tick's server keeps them matched: see shared.js.

var PEOPLE = '<svg class="shared-icon" width="18" height="18" viewBox="0 0 20 20"><circle cx="7.5" cy="7" r="3" fill="currentColor"/><path d="M1.5 16.5c.6-3 3-4.6 6-4.6s5.4 1.6 6 4.6z" fill="currentColor"/><circle cx="14" cy="7.5" r="2.4" fill="currentColor" opacity=".7"/><path d="M14.6 11.4c2 .3 3.5 1.8 3.9 4.1h-3.3c-.3-1.6-1-3-2.2-3.9.5-.1 1-.2 1.6-.2z" fill="currentColor" opacity=".7"/></svg>';

// Shared lists need a session with Tab & Tick's server. The website gets one on
// logging in, so one logged in before it existed logs in again; the extension asks
// Google's page, which this click can open.
function forNewShared(then, toDoWhat) {
  if (shared.inCloud()) return then();
  function again() { showMessage('To ' + (toDoWhat || 'share lists') + ', log in again.', 'Log in', handleAuthClick); }
  // Just after logging in on the website, the server's session is still being made
  if (window.cloud && cloud.making && cloud.making(currentAccount())) return cloud.ready(currentAccount(), function() { forNewShared(then, toDoWhat); });
  if (!auth.cloudSession) return again();
  connectServer(then, function() { showMessage('Couldn’t connect to Tab & Tick’s server to share lists. Try again later.', null, null, 8000); });
}

function askSharedList() {
  forNewShared(function() {
    ask({ title: 'New shared list', text: 'Share it with anyone with a Google account.', field: '', placeholder: 'List name', button: 'Create' }, function(title) {
      send('POST', 'users/@me/lists', { title: title }, function(list) {
        lists.push(list);
        shareGoogleList(list);
      }, function(status) {
        showFailure('Could not create that list.', status);
      });
    });
  });
}

// One of your Google lists becomes shared: it's the shared list, in your Google Tasks
function shareGoogleList(list) {
  shared.adopt(list, function() {
    lists = withShared(lists);
    addShared(findList(list.id) || list);
    shareList(list.id);
  }, function(status) {
    showLists();
    showFailure('Could not share “' + list.title + '”.', status);
  });
}

function addShared(list) {
  if (!findList(list.id)) lists.push(list);
  hiddenLists($.grep(hiddenLists(), function(other) { return other !== list.id; }));
  chosenTab(list.id); // its tab, on a phone
  showLists();
}

// Sharing one of your Google lists. Your first list stays yours: Google won't let it
// be deleted, as a shared list can be.
function offerShare(id) {
  var list = findList(id);
  if (!list) return;
  if (id === defaultList) return showMessage('Google keeps your first list just for you. Make a new list to share.', null, null, 6000);
  forNewShared(function() { shareGoogleList(list); });
}

// Who has the list, and what each can do; a field to add someone, as an editor or a
// viewer, and whether to notify them; and its link. As in Google Docs, its owner changes
// what each can do by their name, or makes someone who has opened it the owner, and a
// viewer can't add anyone.
var ROLES = { writer: ['editor', 'Editor'], reader: ['viewer', 'Viewer'] };

function shareList(id, connected) {
  var list = findList(id), dialog = $('#share'), field = dialog.find('input[type=email]'), people = dialog.find('.people');
  if (!list) return;
  if (!list.shared) return offerShare(id);
  closeMenu();
  if (!connected && !shared.inCloud()) return forNewShared(function() { shareList(id, true); });
  var fixed = viewOnly(id);
  dialog.find('h2').text('Share “' + list.title + '”');
  dialog.find('.share-note').text(fixed ? 'You can only view it, in Tab & Tick and in your Google Tasks. Its owner can make you an editor.'
    : 'People you add can see it, and editors can change it too, in Tab & Tick and in their Google Tasks, once they log in with that Google account.');
  showCopyState(id);
  dialog.find('.share-add, .share-notify').toggle(!fixed);
  dialog.find('.share-role').val('editor');
  dialog.find('.share-notify input').prop('checked', true);
  field.val('').prop('disabled', list.canShare === false || fixed);
  dialog.find('.share-add button').prop('disabled', true);
  function showPeople() {
    people.empty().append($('<li class="loading"></li>').text('Loading…'));
    shared.people(id, function(all) {
      people.empty().append($.map(all, function(p) {
        var row = $('<li></li>').append(face(p, 36), $('<span class="who"></span>').append(
          $('<span class="name"></span>').text(p.name || p.email),
          // Someone added who uses Tab & Tick, so has a name already: their address too, as in Google Docs
          p.pending && p.name ? $('<span class="email invited"></span>').append(
            $('<span class="address"></span>').text(p.email), $('<span class="not-yet"></span>').text(' · Hasn’t opened it yet')) :
          p.pending ? $('<span class="email"></span>').text('Hasn’t opened it yet') :
          // Joined with the list's link, rather than added (see showAccess)
          p.viaLink ? $('<span class="email"></span>').text(p.name && p.email ? p.email + ' · Joined with the link' : 'Joined with the link') :
          p.name && p.email ? $('<span class="email"></span>').text(p.email) : null));
        var role = ROLES[p.role];
        if (p.role === 'owner') row.append($('<span class="role"></span>').text('Owner'));
        else if (list.owned && p.type === 'user' && role) row.append($('<span class="role-menu"></span>').append(rolePick(p, role[0]), CHEVRON));
        else if (role) row.append($('<span class="role"></span>').text(role[1]));
        return row[0];
      }));
      showSharers(cardFor(id), all);
    }, function() {
      people.empty();
    });
  }
  // The owner's choice for each of the others: Editor, Viewer, Make owner (once they've
  // opened it), or Remove access
  function rolePick(p, now) {
    var who = p.name || p.email;
    return $('<select class="role-pick"></select>').attr('aria-label', 'What ' + who + ' can do').append(
      '<option value="editor">Editor</option>', '<option value="viewer">Viewer</option>',
      p.pending ? null : '<option value="owner">Make owner</option>', '<option value="remove">Remove access</option>'
    ).val(now).on('change', function() {
      var pick = $(this), to = pick.val();
      pick.prop('disabled', true);
      function failed(text) {
        return function(status) {
          pick.val(now).prop('disabled', false);
          showFailure(text, status);
        };
      }
      if (to === 'owner') return makeOwner(p, pick.val(now).prop('disabled', false), failed('Could not make ' + who + ' the owner.'));
      if (to === 'remove') return shared.uninvite(id, p.id, showPeople, failed('Could not stop sharing with them.'));
      var theirs = p.user && to === 'viewer' ? cardFor(id).find('.claire .todo').not('.checked').filter(function() { return this.assignee === p.user; }).length : 0;
      shared.setRole(id, p.email, to, function() {
        showPeople();
        if (to === 'viewer') showMessage(firstName(p) + ' can only view “' + list.title + '” now.' + (theirs ? ' Tasks assigned to ' + firstName(p) + ' are no longer assigned to anyone.' : ''), null, null, 8000);
        else showMessage(firstName(p) + ' can change “' + list.title + '” now.', null, null, 5000);
      }, failed('Could not change what ' + who + ' can do.'));
    });
  }
  // Asked first, as it can't be undone from here: only they can make you the owner again
  function makeOwner(p, pick, failed) {
    var name = firstName(p);
    ask({
      title: 'Make ' + (p.name || p.email) + ' the owner?',
      text: '“' + list.title + '” will be ' + name + '’s: only ' + name + ' will be able to say who can do what in it, or delete it. ' +
        'You’ll be an editor, and only ' + name + ' can make you the owner again.',
      button: 'Make owner'
    }, function() {
      pick.prop('disabled', true);
      shared.makeOwner(id, p.email, function() {
        list.owned = false;
        lists = withShared(lists);
        showLists();
        showPeople();
        showMessage(name + ' is the owner of “' + list.title + '” now. You’re an editor.', null, null, 8000);
      }, function(status) {
        failed(status);
        showPeople(); // they may have left meanwhile
      });
    });
  }
  field.off('input').on('input', function() {
    dialog.find('.share-add button').prop('disabled', !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test($.trim(field.val())));
  });
  dialog.find('form').off('submit').on('submit', function(event) {
    event.preventDefault();
    var email = $.trim(field.val()), role = dialog.find('.share-role').val(), notify = dialog.find('.share-notify input').prop('checked');
    if (!email) return;
    dialog.find('.share-add button').prop('disabled', true);
    shared.invite(id, email, role, function(added) {
      field.val('');
      showPeople();
      var said = 'Shared with ' + email + (role === 'viewer' ? ', to view only' : '') + '.';
      announce(said);
      // Someone new, notified, is emailed by the server (…_share_notices.sql); otherwise
      // nobody's told, so you send them the link
      showMessage(said + (added && notify ? ' They’ll get an email, and a notification if they use Tab & Tick.' : ' Send them the link so they know.'),
        'Copy link', function() { copyLink(id); }, 12000);
    }, function(status) {
      dialog.find('.share-add button').prop('disabled', false);
      if (status === 400) showMessage('Could not share with ' + email + '. Check it’s a Google account.', null, null, 8000);
      else showFailure('Could not share that list.', status);
    }, !notify);
  });
  // General access, as in Google Docs: Restricted, or Anyone with the link, who joins as an
  // editor or a viewer. Only the owner chooses; the others see which. See …_link_access.sql.
  var access = dialog.find('.general-access');
  function showAccess() {
    var open = shared.linkAccess(id), owned = !!list.owned;
    access.find('.access-icon').toggleClass('on', !!open);
    access.find('.access-pick').val(open ? 'anyone' : '').prop('disabled', false).closest('.role-menu').toggle(owned);
    access.find('.access-fixed').text(owned ? '' : open ? 'Anyone with the link' : 'Restricted');
    access.find('.access-note').text(open ? 'Anyone with the link who logs in with Google can join' : 'Only people added can open it with the link');
    access.find('.access-role').val(open ? open.role : 'viewer').prop('disabled', false).closest('.role-menu').toggle(owned && !!open);
    access.find('.access-role-fixed').text(!owned && open ? (open.role === 'viewer' ? 'Viewer' : 'Editor') : '');
  }
  function setAccess(role) {
    access.find('select').prop('disabled', true);
    shared.setLinkAccess(id, role, function() {
      showAccess();
      if (role) showMessage('Anyone with the link can join “' + list.title + '” now, ' + (role === 'viewer' ? 'to view it.' : 'and change it.'), 'Copy link', function() { copyLink(id); }, 10000);
      else showMessage('Only people added can open “' + list.title + '” now. Anyone who joined with the link is still in it.', null, null, 8000);
    }, function(status) {
      showAccess();
      showFailure('Could not change who can join with the link.', status);
    });
  }
  access.find('.access-pick').off('change').on('change', function() { setAccess(this.value ? access.find('.access-role').val() || 'viewer' : null); });
  access.find('.access-role').off('change').on('change', function() { setAccess(this.value); });
  showAccess();
  shared.readLinkAccess(id, function() { if (dialog[0].open) showAccess(); }); // as it is now, changed on another device perhaps
  dialog.find('.copy-link').off('click').on('click', function() { copyLink(id, $(this)); });
  dialog.find('.close').off('click').on('click', function() { dialog[0].close(); });
  showPeople();
  dialog[0].showModal();
  if (!field.prop('disabled')) field.focus();
}

// Your shared lists can only be kept in your Google Tasks once you let Tab & Tick's
// server reach them (in the extension, signing in doesn't). The share dialog has an
// Allow, but it's easy to miss, so when one is waiting this asks, once a visit.
var ALLOW_ASK = 'To keep shared lists in your Google Tasks too, Tab & Tick needs your permission.';
var askedToAllow = false;

function askToAllow() {
  if (askedToAllow || !auth.allowServer || !shared.needsPermission()) return;
  askedToAllow = true;
  showMessage(ALLOW_ASK, 'Allow', function() { allowServer(); }, 30000);
}

// Asks Google to let the server keep your shared lists in your Google Tasks: then()
// once it has, as they're being made there.
function allowServer(then) {
  if (!auth.allowServer) return;
  var token = auth.token();
  auth.allowServer(currentAccount(), function(ok) {
    // On the website that logged you in again, so perhaps as someone else
    if (auth.token() === token) answered(ok);
    else ifSameAccount(function() { answered(ok); });
  });
  function answered(ok) {
    if (!ok) return showMessage('Without permission, Tab & Tick can’t keep shared lists in your Google Tasks.', null, null, 8000);
    if ($('#message span').text() === ALLOW_ASK) hideMessage();
    // On the website that logged you in again, and the server's session is still being made
    if (window.cloud && cloud.ready) return cloud.ready(currentAccount(), allowed);
    allowed();
  }
  function allowed() {
    shared.permitted();
    if (then) then();
  }
}

// The server said how your Google list for a shared list is: if it's in the share
// dialog, it's shown.
function copyChanged(hub) {
  var dialog = $('#share')[0], id = dialog.list;
  if (dialog.open && id && shared.hubOf(id) === hub) showCopyState(findList(id) ? id : shared.visibleId(hub));
}

// Whether the list is in your Google Tasks, and if not, a button to put it there
function showCopyState(id) {
  $('#share')[0].list = id;
  var line = $('#share .copy-state'), c = shared.copyOf(id), button = line.find('button'), text = '', label = '', action = null;
  if (!c) return line.hide();
  if (c.state === 'needs_permission') {
    text = 'To keep it in your Google Tasks, Tab & Tick needs your permission.';
    label = 'Allow';
    action = function() { allowServer(function() { showCopyState(id); }); };
  } else if (c.wanted === false) {
    text = 'It’s not in your Google Tasks.';
    label = 'Add it back';
    action = function() {
      shared.addBack(id, function() { showCopyState(id); }, function(status) { showFailure('Could not add it back.', status); });
    };
  } else if (!c.tasklist) {
    text = 'Adding it to your Google Tasks…';
  } else {
    text = 'It’s in your Google Tasks too, kept up to date.';
  }
  line.show().children('span').text(text);
  button.toggle(!!action).text(label).off('click').on('click', function() { if (action) action(); });
}

// ---- Siri: "Hey Siri, add a task" runs a shortcut that sends what you said to Tab &
// Tick's server with a key of yours (supabase/functions/voice). The key is made here,
// shown once, and can be removed; the server keeps only its hash.

function showSiri() {
  closeMenu();
  var dialog = $('#siri');
  dialog.find('.key-made').prop('hidden', true).find('.key').text('');
  dialog.find('.make').prop('disabled', false);
  siriNote('');
  showSiriKeys();
  dialog.find('.make').off('click').on('click', makeSiriKey);
  dialog.find('.copy').off('click').on('click', function() {
    var button = $(this);
    navigator.clipboard.writeText(dialog.find('.key').text()).then(function() {
      button.text('Copied');
      setTimeout(function() { button.text('Copy'); }, 2000);
    }, function() { /* it's there to select */ });
  });
  dialog.find('select').off('change').on('change', function() {
    var list = $(this).val();
    shared.setVoiceList(list, function() { siriList(list); }, function(status) { showFailure('Couldn’t change the list.', status); });
  });
  dialog.find('.close').off('click').on('click', function() { dialog[0].close(); });
  dialog[0].showModal();
}

// The list tasks go to, and your keys
function showSiriKeys() {
  var dialog = $('#siri'), keys = dialog.find('.siri-keys'), select = dialog.find('select');
  function fill(chosen) {
    var mine = $.grep(lists, function(list) { return !shared.isCloud(list.id) && !list.viewOnly; }); // not one you can only view
    select.empty().append($('<option value=""></option>').text(mine.length ? mine[0].title + ' (your first list)' : 'Your first list'))
      .append($.map(mine.slice(1), function(list) { return $('<option></option>').val(list.id).text(list.title)[0]; }));
    select.val(chosen && $.grep(mine, function(list) { return list.id === chosen; }).length ? chosen : '');
  }
  fill(select.val());
  shared.voiceKeys(function(rows) {
    if (rows.length) fill(siriList(rows[0].tasklist || ''));
    keys.empty().append($.map(rows, function(k) {
      var made = new Date(k.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
      var said = (k.label ? k.label + ': key' : 'Key') + ' made ' + made + (k.last_used_at ? ', last used ' + ago(Date.parse(k.last_used_at)) : ', not used yet');
      return $('<li></li>').append($('<span></span>').text(said), $('<button type="button">Remove</button>').attr('aria-label', 'Remove the key made ' + made).click(function() {
        shared.removeVoiceKey(k.id, showSiriKeys, function(status) { showFailure('Couldn’t remove that key.', status); });
      }))[0];
    }));
  }, function() { keys.empty(); });
}

function makeSiriKey() {
  var dialog = $('#siri'), make = dialog.find('.make').prop('disabled', true);
  siriNote('');
  shared.makeVoiceKey(dialog.find('select').val(), null, function(made) {
    siriList(dialog.find('select').val());
    make.prop('disabled', false);
    dialog.find('.key').text(made.key);
    dialog.find('.key-made').prop('hidden', false);
    showSiriKeys();
  }, function(status, code, why) {
    make.prop('disabled', false);
    if (why === 'too_many') return siriNote('You have 10 keys already. Remove one you no longer use first.');
    // In the extension there may be no session with the server yet
    if (status === 401 && auth.cloudSession && !shared.inCloud()) return siriNote('Tab & Tick’s server needs to know it’s you.', 'Continue', function() {
      connectServer(makeSiriKey, function() { siriNote('Couldn’t connect to Tab & Tick’s server. Try again later.'); });
    });
    if (why === 'no_google' || status === 401) {
      // The server adds tasks with your Google sign-in: in the extension, once you allow it
      if (auth.allowServer) return siriNote('Tab & Tick’s server needs your permission to add tasks to your Google Tasks.', 'Allow', function() { allowServer(makeSiriKey); });
      return siriNote('Log out of Tab & Tick and log in again, then make a key.');
    }
    siriNote('Couldn’t make a key (' + (status || 'no connection') + '). Try again.');
  });
}

// The extension's session with Tab & Tick's server, through Google's page
function connectServer(then, failed) {
  auth.cloudSession(currentAccount(), true, function(ok) {
    if (!ok) return failed();
    startShared();
    then();
  });
}

// The list Siri adds to, '' being your first: the choice is for all your keys, and kept
// here too, as logging out of the phone app removes its key, which may be the only one.
// Pass it to set it.
function siriList(id) {
  return stored('tabandtick-siri-list:' + currentAccount(), id) || '';
}

function siriNote(text, label, action) {
  var note = $('#siri .siri-note').prop('hidden', !text);
  note.children('span').text(text);
  note.children('button').toggle(!!label).text(label || '').off('click').on('click', function() { if (action) action(); });
}

function copyLink(id, button) {
  navigator.clipboard.writeText(shared.link(id)).then(function() {
    if (!button) return showMessage('Link copied.', null, null, 3000);
    button.text('Link copied');
    setTimeout(function() { button.text('Copy link'); }, 2000);
  }, function() {
    showMessage(shared.link(id), null, null, 15000);
  });
}

// A person's Google picture, or their initial if there's none or it won't load.
function face(person, size) {
  var initial = $('<span class="face" aria-hidden="true"></span>').text((person.name || person.email || '?').charAt(0).toUpperCase())
    .css({ width: size, height: size, fontSize: Math.round(size * 0.45) });
  if (!person.photo) return initial;
  var img = $('<img class="face" alt="" referrerpolicy="no-referrer">').attr({ src: person.photo, width: size, height: size });
  img.on('error', function() { img.replaceWith(initial.attr({ 'class': img.attr('class'), title: img.attr('title') || null })); });
  return img;
}

// The faces of who else has a shared list, by its Share button, as in Google Docs:
// those who have it open now first, ringed. Pass who if already known.
function showSharers(card, who) {
  if (!card.length || !card.hasClass('shared')) return;
  if (!who) return shared.people(card[0].list, function(all) { showSharers(card, all); }, function() {});
  card[0].sharers = who;
  var me = shared.me(), email = currentAccount(), open = {};
  $.each(shared.here(card[0].list), function(i, h) { open[h.person.email] = true; });
  var others = $.grep(who, function(p) { return p.type === 'user' && (me ? p.user !== me : p.email !== email); });
  others = $.grep(others, function(p) { return open[p.email]; }).concat($.grep(others, function(p) { return !open[p.email]; }));
  var shown = others.slice(0, 3), more = others.length - shown.length;
  var names = $.map(others, function(p) { return p.name || p.email; });
  var here = $.map($.grep(others, function(p) { return open[p.email]; }), function(p) { return p.name || p.email; });
  var said = names.length ? 'Shared with ' + names.join(', ') + (here.length ? '. ' + here.join(', ') + (here.length === 1 ? ' has' : ' have') + ' it open now' : '') : null;
  card.find('.sharers').empty().attr({ title: said, 'aria-label': said })
    .append($.map(shown, function(p) { return face(p, 28).toggleClass('here', !!open[p.email])[0]; }))
    .append(more > 0 ? $('<span class="face more-people" aria-hidden="true"></span>').text('+' + more) : null)
    // ...or, where there's less room, the first face and how many more (see .card-name in style.css)
    .append(others.length > 2 ? $('<span class="face more-people fewer" aria-hidden="true"></span>').text('+' + (others.length - 1)) : null);
}

// Who has a shared list open has changed, or the task one of them is typing in
function showHere(listId) {
  var card = cardFor(listId);
  if (!card.length) return;
  if (card[0].sharers) showSharers(card, card[0].sharers);
  showEditors(card);
}

// The face of whoever is typing in a task, on it (see shared.here)
function showEditors(card) {
  card.find('.face.editor').remove();
  if (!card.hasClass('shared')) return;
  $.each(shared.here(card[0].list), function(i, h) {
    var row = rowFor(card, h.row), said = (h.person.name || h.person.email) + ' is editing this';
    if (!row.length) return;
    row.children('.more').before(face(h.person, 18).addClass('editor').attr({ title: said, role: 'img', 'aria-label': said, 'aria-hidden': null }));
  });
}

// Tell the others in a shared list which task you're typing in, or (with no row) that
// you've left it
function tellEditing(card, row) {
  if (!card || !card.length || !shared.isShared(card[0].list)) return;
  shared.editing(card[0].list, row ? row.children('.todo').attr('id') || null : null);
}

// A link to a shared list: tabandtick.com/#list=<its id>, and &key=<its key> when anyone
// with the link can join it (see joinWithLink). Kept until you're logged in, then opened.
// Until then, the home page says to log in for it.
var linkKey = null;
var linkToOpen = (function() {
  var m = location.hash.match(/^#list=([\w-]+)(?:&key=([\w-]+))?$/);
  if (!m) return null;
  history.replaceState(null, '', location.pathname + location.search);
  $('#home .invite').prop('hidden', false);
  linkKey = m[2] || null;
  return 'cloud:' + m[1];
})();
var linkAsked = false; // you've been asked to log in for it

// You're in a list if it was shared with this account's email: shared.start() has
// joined it already.
function openLink() {
  var id = linkToOpen;
  if (!id || !tasksLoaded) return;
  var known = findList(id) || findList(shared.visibleId(id.replace(/^cloud:/, '')));
  if (!known && !shared.inCloud()) { // it's opened once you've logged in again
    if (!linkAsked) showMessage('To open shared lists, log in again.', 'Log in', handleAuthClick);
    linkAsked = true;
    return;
  }
  linkToOpen = null;
  if (known) return showOpened(known);
  if (linkKey) return joinWithLink(id, linkKey);
  notShared();
}

function notShared(text) {
  ask({ title: 'This list isn’t shared with ' + currentAccount(), text: text || 'Ask whoever sent the link to share it with this account, or switch to the account they shared it with.', button: 'Switch account' }, function() { $('#account-button').click(); });
}

// A link anyone can join with, as its owner chose in the share dialog (…_link_access.sql):
// you join it, as an editor or a viewer, and it's shown and opened, as if it had been
// shared with you. The link tells nothing of the list until then.
function joinWithLink(id, key) {
  var started = session;
  linkKey = null;
  shared.joinByLink(id.replace(/^cloud:/, ''), key, function() {
    if (started !== session) return;
    linkToOpen = id;
    startShared(); // which opens it (see openLink)
  }, function(status) {
    if (started !== session) return;
    if (status === 404) return notShared('Its link no longer lets anyone join. Ask whoever sent it for a new link, or to share the list with this account.');
    if (status === 409) return showMessage('That list has as many people as a list can have, so nobody more can join it.', null, null, 10000);
    if (status === 429) return showMessage('This account has joined too many lists with links today. Try again tomorrow.', null, null, 10000);
    if (status === 403) return notShared('Only a Google account can join with a link.');
    showFailure('Could not open that list.', status);
  });
}

function showOpened(list) {
  bringUp(list.id);
  if ($('#message span').text() === ALLOW_ASK) return; // asked once a visit, so it stays
  showMessage('Opened “' + list.title + '”.', null, null, 4000);
}

// Back to the tab after a while: show what changed in other tabs or on other
// devices. Lists that are being edited or saved are left until next time.
var outOfDate = false; // until it can be: the sign-in's hour is up

function refreshAll() {
  if (!tasksLoaded) return;
  var started = session;
  outOfDate = !signedIn();
  if (outOfDate) { // renewed without asking, if it can be; if not, on your next click (see handleAuthResult)
    return auth.silent(function(ok) { if (ok && started === session && outOfDate && signedIn()) refreshAll(); });
  }
  if (toFinish) { // see keptFirst
    toFinish = false;
    openFromAddress();
    loadProfile();
    send('GET', 'users/@me/lists/@default', null, function(list) { defaultList = list.id; });
    retrySoon(); // if Google's lists can't be had now
    freshen();
  }
  waiting.send();
  fetchLists(function(googleLists) {
    if (started !== session) return;
    keptGone();
    var fresh = withShared(googleLists);
    var same = fresh.length === lists.length && fresh.every(function(list, i) { return list.id === lists[i].id && list.title === lists[i].title; });
    if (!same) {
      lists = fresh;
      showLists();
    }
  }, function(status) {
    if (started !== session || !keptQuiet || status) return;
    keptQuiet = false;
    sayKept();
  });
  $('#cards .card').each(function() {
    if (this.loaded) reload($(this));
    else if (/no connection/.test($(this).find('.note').text())) loadCard($(this)); // couldn't be, without
    if ($(this).hasClass('shared')) showSharers($(this));
  });
  shared.check();
  startShared(); // any opened elsewhere since, such as on the website from the extension
}

// Tick tasks, or untick them, as one: one message, and one undo.
function tickAll(todos, done) {
  todos = todos.filter(function() { return this.id || this.value; }); // not a blank new row
  if (!todos.length || cantChange(todos[0].card)) return;
  todos.each(function() {
    var box = $(this).siblings('input[type=checkbox]');
    if (box.prop('checked') === done) return;
    box.prop('checked', done);
    setCompleted(box, null, true);
  });
  var list = todos.get();
  function can() { return list.some(function(el) { return live($(el)).hasClass('checked') === done; }); }
  function undo() { tickAll($($.map(list, function(el) { return live($(el)).get(); })), !done); }
  canUndo(can, undo);
  if (removals.length) return; // keep the button for a delete
  showMessage((list.length > 1 ? list.length + ' tasks ' : 'Task ') + (done ? 'completed.' : 'marked uncompleted.'), 'Undo', function() { if (can()) undo(); }, 7000);
}

function logOut() {
  settle('Log out anyway', function() { forgetAppSiriKey(endSession); }, true); // which you may not press
}

// Delete this account's Tab & Tick account: everything the server keeps about it, and the
// shared lists it owns, for everyone in them (supabase/functions/delete-account). Its own
// Google Tasks stay as they are. Then it's logged out here.
function deleteAccount() {
  var email = currentAccount();
  if (!email) return;
  ask({
    title: 'Delete your Tab & Tick account?',
    text: 'Everything Tab & Tick keeps for ' + email + ' is deleted: the account, its sign-in, its Siri keys, ' +
      'and the shared lists it owns, for everyone in them. It leaves the lists others shared with it. ' +
      'Its lists and tasks in Google Tasks stay there. This can’t be undone.',
    button: 'Delete account', danger: true
  }, function() {
    settle('Delete anyway', function() {
      function failed(status) {
        lastReason = '';
        showFailure('Could not delete your account.', status);
      }
      if (!window.cloud || !cloud.deleteAccount) return failed(0);
      (function deleteIt(connected) {
        showMessage('Deleting your account…');
        cloud.deleteAccount(email, function(ok, reason) {
          // In the extension, logging in makes no session with the server: Google's page does
          if (!ok && reason === 'signed_out' && auth.cloudSession && !connected) {
            return connectServer(function() { deleteIt(true); }, function() {
              showMessage('Could not delete your account: couldn’t connect to Tab & Tick’s server. Try again later.', null, null, 8000);
            });
          }
          if (!ok) return failed(reason === 'signed_out' ? 401 : /^error/.test(reason || '') ? 500 : 0);
          // The phone app's key went with the account: the app forgets it too
          try {
            localStorage.removeItem(appSiriKey());
            localStorage.removeItem('tabandtick-siri-list:' + email);
          } catch (e) { /* storage is blocked */ }
          if (inApp) inApp.giveSiriKey(null);
          endSession();
          showMessage('Your Tab & Tick account is deleted. Your tasks are still in Google Tasks.', null, null, 10000);
        });
      })(false);
    });
  });
}

// ---- The phone app's own key. On an iPhone, "Hey Siri, add a task in Tab & Tick" adds
// it through the server (supabase/functions/voice), and on both phones the home-screen
// widget shows a list and ticks its tasks (supabase/functions/widget), with a key of the
// app's own, made here when the app asks for one (see inApp in auth.js) and kept by the
// app. Logging out removes it, so that Siri and the widget stop, and the server forgets
// your sign-in if nothing else needs it.
function appSiriKey() {
  return 'tabandtick-app-siri:' + currentAccount();
}

var keyWanted = false; // the app asked before it was known whose account this is
var keyComing = false; // one's being made

function giveAppSiriKey() {
  var email = currentAccount();
  if (!inApp) return;
  // The app asks as soon as your lists show. Just after logging in, that can be before
  // Google has said who you are (loadProfile then calls this again), and before the
  // server's session is made (see cloud.signIn).
  keyWanted = !email;
  if (keyWanted) return;
  if (window.cloud && cloud.ready) return cloud.ready(email, look);
  look();
  function look() { // your other keys have the list you chose for Siri
    shared.voiceKeys(function(rows) {
      make(siriList(rows.length ? rows[0].tasklist || '' : undefined));
    }, function() { make(siriList()); });
  }
  function make(list) {
    var before = null; // the app's last key, if it lost it (as when an update moved where it's kept)
    try { before = localStorage.getItem(appSiriKey()); } catch (e) { /* storage is blocked */ }
    if (keyComing) return; // the app asked again meanwhile (see inApp.moved in auth.js)
    keyComing = true;
    shared.makeVoiceKey(list, inApp.platform === 'ios' ? 'iPhone app' : 'Android app', function(made) {
      try { localStorage.setItem(appSiriKey(), made.id); } catch (e) { /* storage is blocked */ }
      keyComing = false;
      inApp.giveSiriKey(made.key);
      if (before && before !== made.id) shared.removeVoiceKey(before, $.noop, $.noop);
    }, function() { keyComing = false; /* without one, Siri and the widget say to open Tab & Tick, which asks again */ }, true);
  }
}

// If its key has been removed from the server, in the Siri dialog here or on another
// device, the app doesn't know: it's given a new one when you open it.
function checkAppSiriKey() {
  function id() {
    try { return localStorage.getItem(appSiriKey()); } catch (e) { return null; }
  }
  var key = id();
  if (!inApp || !key || !currentAccount()) return;
  shared.voiceKeys(function(rows) {
    if (rows.length) siriList(rows[0].tasklist || '');
    if (id() === key && !rows.some(function(k) { return k.id === key; })) giveAppSiriKey();
  }, $.noop);
}

function forgetAppSiriKey(done) {
  var id = null;
  try { id = localStorage.getItem(appSiriKey()); localStorage.removeItem(appSiriKey()); } catch (e) { /* storage is blocked */ }
  if (!inApp || !id) return done();
  inApp.giveSiriKey(null);
  shared.removeVoiceKey(id, done, done);
}

// Forget everything on screen, as for logging out or switching account.
function resetSession() {
  undoStack = [];
  ticking = 0;
  flush(); // finishes any deletes
  session++;
  taskTimes = {};
  timesKnown = false;
  moves = [];
  shared.reset();
  tasksLoaded = false;
  keptShown = 0;
  signingIn = null;
  keptQuiet = toFinish = false;
  forYou = {};
  stayInView = {};
  clearInterval(retryTimer);
  retryTimer = null;
  selected = $();
  picked = null;
  lists = [];
  defaultList = undefined;
  hideMessage();
  closeMenu();
  taskPage.close();
  $('#cards, #lists').empty();
  $('#none-shown').hide();
  $('body').removeClass('signed-in side-open');
  showProfile(null);
}

// Log out of this account. If you've added others, it goes to the next of them.
function endSession() {
  var email = currentAccount(), others = $.grep(accounts(), function(a) { return a.email !== email; });
  resetSession(); // which may keep what's unsaved, as the page closing does
  if (email) {
    kept.forget(email);
    waiting.forget(email);
  }
  apart([]);
  auth.logout();
  if (auth.forget && email) auth.forget(email);
  if (email && window.reminders) reminders.forget(email, !others.length); // after logout(), which tells the server this device
  accounts(others);
  currentAccount('');
  if (others.length && auth.canSwitch) return useAccount(others[0].email);
  loggedOut(true);
  showLogIn();
}

// Logged out of this account in another tab: this one mustn't go on showing its lists. It
// loads again, which saves what it can as it goes (see flush), and then is as the other.
window.addEventListener('storage', function(event) {
  if (event.key && event.key !== 'tabandtick-accounts') return; // (no key: everything was cleared)
  setTimeout(function() { // once the other tab has finished logging out
    if (accountHere && !knownHere(accountHere)) loadAgain();
  }, 200);
});

function loadAgain() { location.reload(); }

function knownHere(email) {
  return accounts().some(function(a) { return a.email === email; });
}

// ---- More than one Google account. Those you've added are kept in this browser, with
// the one in use; each has its own sign-in, kept as on a single account.

function stored(key, value) {
  try {
    if (value !== undefined) localStorage.setItem(key, JSON.stringify(value));
    return JSON.parse(localStorage.getItem(key));
  } catch (e) { // storage is blocked, or not ours
    return value;
  }
}

// [{ email, name, picture }]. Pass them to set them.
function accounts(list) {
  return stored('tabandtick-accounts', list) || [];
}

// The email of the one in use, or ''. Pass it to set it. It's this tab's, as another tab
// may be using another; a new tab starts with the last one chosen.
var accountHere;

function currentAccount(email) {
  if (email !== undefined || accountHere === undefined) accountHere = stored('tabandtick-account', email) || '';
  // Logged out of in another tab: none
  if (stored('tabandtick-account') !== accountHere && !accounts().some(function(a) { return a.email === accountHere; })) return '';
  return accountHere;
}

// Show the other one. Its own sign-in is used if it's fresh; if not, Google's window
// opens, which needs the click this is called from, so nothing is waited for first
// unless something is still being saved.
function switchAccount(email) {
  closeMenu();
  if (email === currentAccount()) return;
  settle('Switch anyway', function() {
    finishRemovals();
    resetSession();
    useAccount(email);
  });
}

function useAccount(email) {
  currentAccount(email);
  showStatus('Loading…');
  auth.use(email, function(ok, reason) {
    if (ok) return start();
    showLogIn();
    showMessage('Couldn’t switch to ' + email + (reason ? ' (' + reason + ').' : '.') + ' Log in to use it.', null, null, 10000);
  });
}

function addAccount() {
  closeMenu();
  var was = currentAccount();
  settle('Go on anyway', function() {
    finishRemovals();
    resetSession();
    currentAccount('');
    showStatus('Loading…');
    auth.add(function(ok) {
      if (ok) return start();
      if (was) return useAccount(was); // you closed Google's window: back to the one you had
      showLogIn();
    });
  });
}

// Your accounts, in the account menu: the one in use at the top, the others under it.
function showAccounts() {
  var email = currentAccount();
  $('#other-accounts').empty().append($.map(accounts(), function(a) {
    if (a.email === email) return null;
    var face = a.picture ? $('<img class="face" alt="" width="28" height="28" referrerpolicy="no-referrer">').attr('src', a.picture)
      : $('<span class="face" aria-hidden="true"></span>').text((a.name || a.email).charAt(0).toUpperCase());
    return $('<button type="button" role="menuitem" class="other-account"></button>').attr('data-email', a.email).append(
      face, $('<span class="who"></span>').append($('<span class="name"></span>').text(a.name || a.email), a.name ? $('<span class="email"></span>').text(a.email) : null)
    )[0];
  }));
}

// Your name, email and picture, for the account button. Nothing else uses them,
// and if Google won't give them, the button just has no picture.
function loadProfile() {
  var started = session, token = auth.token();
  function unknown() { if (!currentAccount()) startShared(); } // for a link to a shared list
  if (!token) {
    showProfile(null);
    return unknown();
  }
  fetchProfile(function(profile) {
    if (started !== session) return;
    showProfile(profile);
    if (!profile || !profile.email) return unknown();
    if (auth.hint) auth.hint(profile.email);
    if (auth.remember) auth.remember(profile.email);
    var was = currentAccount();
    var all = accounts();
    var at = all.map(function(a) { return a.email; }).indexOf(profile.email);
    var me = { email: profile.email, name: profile.name || '', picture: profile.picture || '' };
    if (at >= 0) all[at] = me; else all.push(me);
    accounts(all);
    currentAccount(profile.email);
    showAccounts();
    if (was !== profile.email) showLists(); // its own hidden lists
    if (keyWanted) giveAppSiriKey();
    else checkAppSiriKey();
    if (window.reminders) reminders.start(); // this device takes them, for this account
    // Now it's known who this is, shared lists on Tab & Tick's server can be looked for
    if (was !== profile.email || (auth.cloudSession && !shared.inCloud())) startShared();
  });
}

// Whose sign-in it is: done({ email, name, picture }), or done(null) if Google won't say.
function fetchProfile(done) {
  fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { 'Authorization': 'Bearer ' + auth.token() } })
    .then(function(response) { return response.ok ? response.json() : null; })
    .catch(function() { return null; })
    .then(done);
}

function showProfile(profile) {
  profile = profile || {};
  var name = profile.name || '', email = profile.email || '';
  var avatar = $('#avatar');
  avatar.off('error').on('error', function() { avatar.prop('hidden', true); }); // shows the initial instead
  avatar.prop('hidden', !profile.picture).attr('src', profile.picture || null);
  $('#initial').text((name || email).charAt(0).toUpperCase());
  $('#account-name').text(name).toggle(!!name);
  $('#account-email').text(email).toggle(!!email);
  $('#account').toggleClass('has-profile', !!(name || email));
  $('#account-button').attr('aria-label', email ? 'Account: ' + email : 'Account').attr('title', email || null);
}

// ---- Tasks

// Google returns at most 100 tasks at a time.
function fetchAll(list, query, done, failed, tasks, pageToken) {
  var path = 'lists/' + encodeURIComponent(list) + '/tasks?maxResults=100&' + query + (/showAssigned=/.test(query) ? '' : '&showAssigned=true'); // (see assignedFrom)
  send('GET', path + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''), null, function(result) {
    var all = (tasks || []).concat((result && result.items) || []);
    if (result && result.nextPageToken) return fetchAll(list, query, done, failed, all, result.nextPageToken);
    done(waiting.on(list, all, /showCompleted=true/.test(query)));
  }, failed);
}

// Google doesn't send tasks in order. Position sorts tasks that share a parent,
// so put each task's subtasks straight after it.
function inOrder(tasks) {
  var ids = {}, children = {}, sorted = [];
  $.each(tasks, function(i, task) { ids[task.id] = true; });
  $.each(tasks, function(i, task) {
    var parent = ids[task.parent] ? task.parent : '';
    (children[parent] = children[parent] || []).push(task);
  });
  (function add(parent) {
    var list = (children[parent] || []).sort(function(a, b) {
      return a.position < b.position ? -1 : a.position > b.position ? 1 : 0;
    });
    $.each(list, function(i, task) {
      sorted.push(task);
      add(task.id);
    });
  })('');
  return sorted;
}

function rows(card, tasks) {
  return $.map(tasks, function(task) { return taskRow(task, card); });
}

function showTasks(card, tasks) {
  var open = card.find('.claire'), active = document.activeElement;
  card[0].assigneesKnown = shared.started(); // who its tasks are for, if they're in a shared list: from then on (see annotate, showAssigned)
  var arriving = open.children('.arriving').each(function() { // added by someone else: see heardNew
    var above = $(this).prev().children('.todo')[0];
    $(this).children('.todo')[0].after = above ? taskKey(above) : null;
  }).detach();
  var ticked = open.children().filter(function() { return $(this).children('.todo').hasClass('checked'); }).detach();
  var unmade = open.children().filter(function() { return !$(this).children('.todo').attr('id'); }).detach(); // added while loading
  var focused = unmade.find('.todo').filter(function() { return this === active; });
  open.empty().append(unmade, rows(card, inOrder(tasks)));
  focused.focus();
  open.find('.todo').each(function() { // not indented if its parent isn't here
    if (this.parentTask && !document.getElementById(this.parentTask)) $(this).parent().removeClass('subtask');
  });
  ticked.each(function() {
    var todo = $(this).children('.todo');
    if (!document.getElementById(todo.attr('id')) && openParent(todo).length) placeSubtask(todo);
  });
  arriving.each(function() { // back where they were, unless they're here for real now
    var row = $(this), el = row.children('.todo')[0], above = el.after ? byKey(el.after).parent() : $();
    if (arrived(card, el) || Date.now() - el.arrivedAt > ARRIVING_FOR) return;
    if (above.length && above.closest('.claire')[0] === open[0]) (row.hasClass('subtask') || above.hasClass('subtask') ? above : family(above).last()).after(row);
    else open.prepend(row);
  });
  card.find('.done').show();
  showEditors(card);
  sortRows(card, true);
  refreshRows();
  rejoin(card, tasks);
  waiting.adopt(card, tasks);
}

// The open task that this one is a subtask of, if it is on screen.
function openParent(todo) {
  var id = todo[0].parentTask;
  return todo[0].card.find('.claire .todo').not('.checked').filter(function() { return id && this.id === id; });
}

// Put a row among its parent's other subtasks.
function placeSubtask(todo) {
  var parent = openParent(todo), row = todo.parent().addClass('subtask');
  var before = subtaskRows(parent).not(row).filter(function() {
    return ($(this).children('.todo')[0].position || '') < (todo[0].position || '');
  }).last();
  (before.length ? before : parent.parent()).after(row);
}

// Ticked subtasks stay under their parent until it is done too. Returns the tasks
// that don't belong under an open one.
function placeTicked(card, tasks) {
  var rest = $.grep(tasks, function(task) {
    if (task.status !== 'completed' || document.getElementById(task.id) || isRemoved(task.id)) return false;
    if (!task.parent) return true;
    var row = taskRow(task, card), todo = row.children('.todo');
    if (!openParent(todo).length) return true;
    placeSubtask(todo);
    return false;
  });
  refreshRows();
  return rest;
}

// Google can't be asked for these alone, so look at what has changed in a year.
function loadTicked(card) {
  if (!card.find('.claire li').length) return;
  fetchAll(card[0].list, 'showCompleted=true&showHidden=true&updatedMin=' + encodeURIComponent(new Date(Date.now() - 365 * 864e5).toISOString()), function(tasks) {
    if ($.contains(document, card[0])) placeTicked(card, tasks);
  });
}

function refreshRows() {
  $('#cards .card.sorted').each(function() { sortRows($(this)); });
  if (searchWords().length) applySearch(); // rows made or moved since
  autosizeAll();
  updateToDoCount();
  toggleToDoCheckboxes();
  updateDoneCount();
  taskPage.sync(); // a task open on a page of its own, on a phone
}

// Measure every row before changing any: mixing the two is slow with many rows.
function autosizeAll() {
  var shown = $('.todo').filter(function() { return this.offsetParent; });
  shown.css('height', 'auto');
  var heights = shown.map(function() { return this.scrollHeight; }).get();
  shown.each(function(i) { this.style.height = heights[i] + 'px'; });
}

// ---- Sorting a list by date or by title, as Google Tasks can. It's a view, kept on
// this device: Google keeps the list's own order (My order), which shows again when
// it's chosen. Subtasks stay under their task. Reordering needs My order, as in
// Google Tasks, but tasks can still be made, indented and moved to other lists.

var sorts = (function() {
  try { return JSON.parse(localStorage.getItem('tabandtick-sort')) || {}; } catch (e) { return {}; }
})();
var byTitle = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function sortOf(card) {
  return sorts[card[0].list] || '';
}

function chooseSort(card, how) {
  var was = sortOf(card);
  if (how) sorts[card[0].list] = how;
  else delete sorts[card[0].list];
  try { localStorage.setItem('tabandtick-sort', JSON.stringify(sorts)); } catch (e) {}
  sortRows(card, true, was && !how);
  if (was && !how) inMyOrder(card, 30);
  announce(how ? 'Sorted by ' + how : 'In my order');
}

// Google's order is back at once, as it was when the list came, then for sure with the
// list itself, once nothing is waiting to be saved.
function inMyOrder(card, tries) {
  if (sortOf(card) || !$.contains(document, card[0]) || reload(card) || !tries) return;
  setTimeout(function() { inMyOrder(card, tries - 1); }, 1000);
}

// Put the rows in order: sorted, or back in Google's (mine). Not while a task in the
// list is being edited, unless asked: it would jump away. Ones still being made, or
// that Google's order has no place for yet, stay where they are.
function sortRows(card, now, mine) {
  var how = sortOf(card) || (mine ? 'mine' : ''), open = card.find('.claire');
  card.toggleClass('sorted', !!sortOf(card)).attr('data-sorted', sortOf(card) || null);
  card.find('[data-sort]').each(function() { $(this).attr('aria-checked', String($(this).attr('data-sort') === sortOf(card))); });
  if (!now && (typeof drag !== 'undefined' && drag || $.contains(open[0], document.activeElement) || taskPage.within(open[0]))) return;
  open.children('[data-group]').removeAttr('data-group');
  if (!how) return;
  var families = [], dated = false, today = dayFrom(0);
  open.children().each(function() {
    var last = families[families.length - 1];
    if ($(this).hasClass('subtask') && last) return last.rows.push(this);
    var todo = $(this).children('.todo');
    var family = { rows: [this], at: families.length, title: todo.val(), due: (how === 'deadline' ? current(todo).deadline : current(todo).due) || '', position: todo[0].position || '' };
    family.made = !!todo.attr('id') && (how !== 'mine' || !!family.position);
    dated = dated || !!family.due;
    families.push(family);
  });
  var sorted = $.grep(families, function(f) { return f.made; }).sort(function(a, b) {
    if ((how === 'date' || how === 'deadline') && a.due !== b.due) return !a.due ? 1 : !b.due ? -1 : a.due < b.due ? -1 : 1;
    if (how === 'title' && !a.title !== !b.title) return a.title ? -1 : 1; // no title last
    if (how === 'mine' && a.position !== b.position) return a.position < b.position ? -1 : 1;
    return (how === 'title' && byTitle.compare(a.title, b.title)) || a.at - b.at;
  });
  $.each(families, function(i, f) { if (!f.made) sorted.splice(i, 0, f); });
  var order = $.map(sorted, function(f) { return f.rows; });
  if (order.some(function(el, i) { return el !== open[0].children[i]; })) {
    var active = document.activeElement, caret = active && [active.selectionStart, active.selectionEnd];
    open.append(order);
    if ($.contains(open[0], active) && document.activeElement !== active) {
      active.focus({ preventScroll: true });
      if (caret && caret[0] != null) active.setSelectionRange(caret[0], caret[1]);
    }
  }
  if ((how !== 'date' && how !== 'deadline') || !dated) return;
  var group = null, none = how === 'date' ? 'No date' : 'No deadline';
  $.each(sorted, function(i, f) { // a heading over each day, as in Google Tasks: overdue ones under Past
    if (!f.made) return;
    var name = !f.due ? none : f.due < today ? 'Past' : groupName(f.due);
    if (name !== group) $(f.rows[0]).attr('data-group', group = name);
  });
}

// As Google Tasks names them: Today, Tomorrow, Thu 17 Dec, or 1 January 2027 in
// another year.
function groupName(due) {
  var d = due.split('-');
  if (+d[0] === new Date().getFullYear()) return dayName(due);
  return new Date(d[0], d[1] - 1, d[2]).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

// Show the list as Google now has it, unless that would lose something. Says
// whether it went ahead.
function reload(card) {
  if (!signedIn() || busy() || !card[0].loaded) return false;
  fetchAll(card[0].list, 'showCompleted=false', function(tasks) {
    if (busy() || !$.contains(document, card[0])) return;
    var active = $(document.activeElement), open = card.find('.claire');
    var id = active.closest(open.children()).children('.todo').attr('id');
    var field = active.is('.notes') ? '.notes' : active.is('.page-add') ? '.page-add' : '.todo';
    if (taskPage.within(open[0]) && !active.is('textarea, .page-add')) id = null; // or the keyboard would come up
    var start = active[0] && active[0].selectionStart, titleWas = active[0] && active[0].titleWas, title = active.val();
    kept.tasks(card[0].list, tasks);
    card[0].keptTasks = false;
    keptGone();
    showTasks(card, tasks);
    open.find('.todo').each(function() {
      var row = $(this).parent();
      if (!id || this.id !== id) return;
      row.removeClass('out-of-view').closest('.card').addClass('in-view'); // still being edited, so Assigned to me shows it until it's left (see showAssigned)
      row.find(field).setCursorPosition(start || 0);
      if (field === '.todo' && this.value === title) this.titleWas = titleWas; // (someone else's new one isn't yours)
    });
    loadTicked(card);
    countDone(card);
  });
  return true;
}

function busy() {
  return taskPage.typing() || removals.length > 0 || moves.length > 0 || ticking > 0 || $('li.leaving').length > 0 || $('.claire .todo').filter(function() {
    return (!this.id && !this.arriving) || this.saving || isUnsaved($(this));
  }).length > 0;
}

// ---- Completed tasks, loaded only when asked for, newest first, ten at a time

var doneDays = [30, 365, 0]; // how far back each request goes; 0 is everything
// On the card: doneShown is how many of those have been made, and doneWaiting is
// what has been loaded but not shown yet.

function toggleDone(card) {
  var open = !card.find('.done').hasClass('open');
  card.find('.done').toggleClass('open', open);
  card.find('.done-toggle').attr('aria-expanded', String(open));
  if (open && !card[0].doneShown) loadDone(card);
  refreshRows();
  loadMoreIfNear();
}

function loadDone(card) {
  var el = card[0], more = card.find('.done-more');
  if (el.doneWaiting.length >= 10 || el.doneShown === doneDays.length) return showDone(card);
  var days = doneDays[el.doneShown];
  more.prop('disabled', true).text('Loading\u2026').show();
  // Not completedMin: subtasks completed along with their parent may have no date.
  var since = days ? '&updatedMin=' + encodeURIComponent(new Date(Date.now() - days * 864e5).toISOString()) : '';
  fetchAll(el.list, 'showCompleted=true&showHidden=true' + since, function(tasks) {
    el.doneShown++;
    el.doneWaiting = inDoneOrder(placeTicked(card, tasks));
    loadDone(card);
  }, function(status) {
    more.prop('disabled', false).text('Try again').show();
    showFailure('Could not load completed tasks.', status);
  });
}

function isRemoved(id) {
  return removals.some(function(r) { return r.todos.is(function() { return this.id === id; }); });
}

function doneDate(task) {
  return task.completed || task.updated || '';
}

// Newest first, with subtasks straight after their parent if it is there too.
function inDoneOrder(tasks) {
  var byId = {}, children = {}, top = [];
  $.each(tasks, function(i, task) { byId[task.id] = task; });
  $.each(tasks, function(i, task) {
    if (byId[task.parent]) (children[task.parent] = children[task.parent] || []).push(task);
    else top.push(task);
  });
  top.sort(function(a, b) { return doneDate(a) < doneDate(b) ? 1 : doneDate(a) > doneDate(b) ? -1 : 0; });
  return $.map(top, function(task) {
    return [task].concat((children[task.id] || []).sort(function(a, b) {
      return a.position < b.position ? -1 : a.position > b.position ? 1 : 0;
    }));
  });
}

function showDone(card) {
  var el = card[0], waiting = el.doneWaiting, next = waiting.splice(0, 10);
  while (next.length && waiting.length && waiting[0].parent && next.some(function(task) { return task.id === waiting[0].parent; })) {
    next.push(waiting.shift()); // don't split a family
  }
  card.find('.done-list').append(rows(card, $.grep(next, function(task) { return !document.getElementById(task.id); })));
  var more = waiting.length > 0 || el.doneShown < doneDays.length;
  card.find('.done-more').prop('disabled', false).text('Load more').toggle(more);
  sortDone(card);
  card.find('.done-none').toggle(!card.find('.done-list li').length);
  setTimeout(loadMoreIfNear, 0);
}

// Load more when the end of a list is near the bottom of the window.
var autoDone = true;

function loadMoreIfNear() {
  if (!autoDone) return;
  $('#cards .card').each(function() {
    var card = $(this), more = card.find('.done-more');
    if (!card.find('.done').hasClass('open') || !this.doneShown || !more.is(':visible')) return;
    if (more.prop('disabled') || more.text() === 'Try again') return;
    if (more[0].getBoundingClientRect().top < window.innerHeight + 300) loadDone(card);
  });
}

// "Completed (3)", or nothing at all when there are none, as in Google Tasks. The
// total is counted by countDone, or known once everything has been loaded. A tick or
// untick changes it at once, as in Google Tasks, without waiting for Google: see
// expectDone.
function updateDoneCount() {
  $('#cards .card').each(function() {
    var el = this, list = $(this).find('.done-list');
    var loaded = list.children('li').length + el.doneWaiting.length;
    var all = el.doneShown === doneDays.length, total = all ? loaded : el.doneTotal, change = 0;
    $.each(el.pendingDone || {}, function(id, p) {
      var there = list.find('.todo').filter(function() { return this.id === id; }).length > 0;
      if (!all) change += p.done ? 1 : -1;
      else if (p.done && !there) change++; // still on its way to the list
      else if (!p.done && there) change--; // still on its way out
    });
    if (typeof total === 'number') total = Math.max(0, total + change);
    $(this).find('.done-toggle').text('Completed' + (typeof total === 'number' ? ' (' + total + ')' : ''));
    $(this).find('.done').toggle(!!el.loaded && (total > 0 || loaded > 0 || change > 0));
  });
}

// A task ticked (done) or unticked, counted until Google's count includes it.
function expectDone(card, id, done) {
  var el = card && card[0];
  if (!el) return;
  (el.pendingDone = el.pendingDone || {})[id] = { done: done, saved: false };
  updateDoneCount();
}

function settledDone(card, id, ok) {
  var el = card && card[0], p = el && el.pendingDone && el.pendingDone[id];
  if (!p) return;
  if (ok) p.saved = true; // the next count includes it
  else delete el.pendingDone[id];
  updateDoneCount();
}

// Ask Google how many completed tasks a list has: their ids only, a page at a time.
// Not completedMin, as subtasks completed with their parent may have no date.
function countDone(card) {
  var el = card && card[0];
  if (!el) return;
  clearTimeout(el.countTimer);
  var started = session;
  el.countTimer = setTimeout(function() {
    if (started !== session) return; // logged out, or another account, since
    var count = 0, saved = $.grep(Object.keys(el.pendingDone || {}), function(id) { return el.pendingDone[id].saved; });
    (function page(token) {
      send('GET', 'lists/' + encodeURIComponent(el.list) + '/tasks?showCompleted=true&showHidden=true&maxResults=100&fields=items(id,status),nextPageToken' +
        (token ? '&pageToken=' + encodeURIComponent(token) : ''), null, function(result) {
        count += $.grep((result && result.items) || [], function(task) { return task.status === 'completed' && !isRemoved(task.id); }).length;
        if (result && result.nextPageToken) return page(result.nextPageToken);
        el.doneTotal = count;
        $.each(saved, function(i, id) { delete el.pendingDone[id]; }); // counted now
        updateDoneCount();
      });
    })();
  }, 500); // once a burst of changes has settled
}

function sortDone(card) {
  var list = card.find('.done-list'), all = list.children(), ids = {}, top = [];
  function el(row) { return $(row).children('.todo')[0]; }
  all.each(function() { ids[el(this).id] = true; });
  all.each(function() {
    var child = !!(el(this).parentTask && ids[el(this).parentTask]);
    $(this).toggleClass('subtask', child);
    if (!child) top.push(this);
  });
  top.sort(function(a, b) {
    var x = el(a).completedAt || '', y = el(b).completedAt || '';
    return x < y ? 1 : x > y ? -1 : 0;
  });
  $.each(top, function(i, row) {
    var id = el(row).id;
    list.append(row, id ? all.filter('.subtask').filter(function() { return el(this).parentTask === id; }) : null);
  });
  if (all.length) card.find('.done-none').hide();
  refreshRows();
  updateDoneCount();
}

// ---- Completed tasks moved to another list (see moveToList)

// What a completed task's row shows, to make it again in the other list
function doneValues(todo) {
  var now = current(todo);
  return { title: now.title, notes: now.notes, due: now.due, deadline: now.deadline, status: 'completed', completed: todo[0].completedAt };
}

// Counted in or out of a list's Completed at once, until Google's count, asked
// for when ask is set, has them.
function countMovedDone(card, ids, done, ask) {
  if (!card.length) return;
  $.each(ids, function(i, id) {
    expectDone(card, id, done);
    settledDone(card, id, true);
  });
  if (ask) countDone(card);
}

// One has arrived, with its subtasks: shown in the list's Completed if that has
// been loaded, and counted. result is { id, kids } there.
function arriveDone(card, values, result) {
  if (!card.length) return;
  if (card[0].doneShown) {
    var tasks = [$.extend({ id: result.id }, values.task)].concat($.map(values.kids, function(kid, i) {
      return $.extend({ id: result.kids[i], parent: result.id }, kid);
    }));
    card.find('.done-list').append(rows(card, $.grep(tasks, function(task) { return !document.getElementById(task.id); })));
    sortDone(card);
  }
  countMovedDone(card, [result.id].concat(result.kids), true, true);
}

// And gone again, when the move is undone
function leaveDone(card, result) {
  if (!card.length) return;
  var ids = [result.id].concat(result.kids);
  card.find('.done-list .todo').filter(function() { return ids.indexOf(this.id) >= 0; }).parent().remove();
  sortDone(card);
  countMovedDone(card, ids, false, true);
}

// Tick or untick. The row moves between the lists once Google agrees, except that
// a ticked subtask stays with its open parent.
var ticking = 0; // ticks Google hasn't answered yet

// As in Google Tasks (measured there): a ticked task stays a moment, ticked but not
// struck through. Then the tasks below slide up over it, 150ms with ease, and it goes
// to Completed. It doesn't shrink or fade: it's covered. Tests set these to 0.
var tickPause = 400, closeTime = 150, openTime = 300, reopenDelay = 100;

// Moves like Google Tasks' own (measured there): the rows glide by transform, which the
// graphics card does without laying the page out again each frame, and only the list's
// height animates with them. "rows" start offset by "from" pixels and glide to where
// they are; the list goes from "fromHeight" to its own height. done() when finished.
function glide(list, rows, from, fromHeight, ms, done) {
  var toHeight = list.offsetHeight;
  rows.addClass('covering').css({ transition: 'none', transform: 'translateY(' + from + 'px)' });
  $(list).css({ transition: 'none', height: fromHeight + 'px', overflow: 'visible' });
  list.offsetHeight; // so the changes below are animated
  rows.css({ transition: 'transform ' + ms + 'ms ease', transform: '' });
  $(list).css({ transition: 'height ' + ms + 'ms ease', height: toHeight + 'px' });
  return setTimeout(function() {
    rows.removeClass('covering').css({ transition: '', transform: '' });
    $(list).css({ transition: '', height: '', overflow: '' });
    if (done) done();
  }, ms);
}

function still() {
  return window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Unticked, as in Google Tasks: it's put back under the tasks already there, which
// glide down off it over 300ms with ease, as the list grows.
function slideOpen(block, done) {
  if (still() || !openTime || !block.length || !block[0].offsetParent) return done && done();
  var list = block.parent()[0];
  var height = block.get().reduce(function(sum, el) { return sum + el.getBoundingClientRect().height; }, 0);
  block.addClass('covered');
  glide(list, block.last().nextAll(), -height, list.offsetHeight - height, openTime, function() {
    block.removeClass('covered');
    if (done) done();
  });
}

// The ripple from the tick, and, when ticking, sparks bursting out of it: Google Tasks'
// "checkmark pop", drawn our own way. Purple where Google has blue.
var SPARKS = ['var(--accent)', '#ef6f6c', '#ef6f6c', '#f4b740', '#3fbf8f', '#ef6f6c', '#f4b740', '#ef6f6c'];
function pop(checkbox, sparks) {
  var row = checkbox.parent(), box = checkbox[0];
  if (!box.offsetParent) return;
  var burst = $('<span class="pop" aria-hidden="true"><span class="ripple"></span></span>').css({
    left: box.offsetLeft + box.offsetWidth / 2, top: box.offsetTop + box.offsetHeight / 2
  });
  if (sparks) $.each(SPARKS, function(i, colour) {
    burst.append($('<span class="spark"></span>').css({ background: colour, '--a': (i * 45) + 'deg' }));
  });
  row.append(burst);
  setTimeout(function() { burst.remove(); }, 500);
}

// Ticked: from the moment it's ticked, not when Google replies, as Google Tasks doesn't
// wait either. After the pause the rows below slide up over it, and it stays covered
// until Google has said yes too: then it goes to Completed (see landed).
function startLeaving(row, checkbox) {
  var el = row[0];
  if (still() || !closeTime) return;
  clearTimeout(el.leaveTimer);
  el.leaveTimer = setTimeout(function() {
    if (!checkbox.prop('checked') || !$.contains(document, el) || !row.hasClass('leaving')) return;
    var list = row.parent()[0], oldHeight = list.offsetHeight;
    var block = row.add(row.hasClass('subtask') ? $() : subtaskRows(row.children('.todo')));
    var height = block.get().reduce(function(sum, b) { return sum + b.getBoundingClientRect().height; }, 0);
    // Out of the list's flow, where it is, under the rows that will cover it
    $(list).css('position', 'relative'); // first, so offsetTop is within the list
    var tops = block.map(function() { return this.offsetTop; }).get();
    block.each(function(i) { $(this).css({ position: 'absolute', top: tops[i] + 'px', left: 0, right: 0 }); });
    block.addClass('covered');
    var below = block.last().nextAll();
    el.leaving = { block: block, below: below, list: list };
    el.leaveTimer = glide(list, below, height, oldHeight, closeTime, function() {
      el.leaving.gone = true;
      if (el.landing) el.landing();
    });
  }, tickPause);
}

// Put a leaving row back as it was, its slide undone.
function stopLeaving(row) {
  var el = row[0], l = el.leaving;
  clearTimeout(el.leaveTimer);
  el.leaveTimer = el.leaving = el.landing = null;
  row.removeClass('leaving');
  if (!l) return;
  l.block.removeClass('covered').css({ position: '', top: '', left: '', right: '' });
  l.below.removeClass('covering').css({ transition: '', transform: '' });
  $(l.list).css({ position: '', transition: '', height: '', overflow: '' });
}

// Google has said yes: move it once it has slid away (or now, if it wasn't going to).
function landed(row, checkbox, move) {
  var el = row[0];
  function land() {
    stopLeaving(row);
    if (checkbox.prop('checked')) move();
    renderMeta(row);
    refreshRows();
  }
  if (!row.hasClass('leaving') || !el.leaveTimer) return land();
  if (el.leaving && el.leaving.gone) return land();
  el.landing = land; // when the slide is done
}

// "Task marked uncompleted", as Google Tasks says, with Undo.
function untickedMessage(todo, undone) {
  var can = function() { return live(todo).length && !live(todo).hasClass('checked'); };
  var undo = undone || function() { undoTick([todo], true); };
  canUndo(can, undo);
  if (!removals.length) showMessage('Task marked uncompleted.', 'Undo', function() { if (can()) undo(); }, 7000);
}

// Reopened: straight back to the open tasks, under those there, which slide down off it.
function reopenRow(row, todo, card) {
  var along = subtaskRows(todo);
  row.removeClass('selected');
  if (openParent(todo).length) placeSubtask(todo);
  else card.find('.claire').prepend(row.removeClass('subtask'), along.addClass('subtask'));
  sortDone(card);
  renderMeta(row);
  autosize(todo); // its own size: the rest waits until it has slid open
  slideOpen(row.add(along), refreshRows);
}

function setCompleted(checkbox, after, quiet, failed) {
  var todo = checkbox.siblings('.todo');
  var row = todo.parent();
  if (cantChange(todo[0].card, quiet)) return checkbox.prop('checked', todo.hasClass('checked')); // as it was
  var done = checkbox.prop('checked');
  row[0].tickedAt = Date.now();
  if (done && row.parent().is('.claire') && !openParent(todo).length) {
    row.addClass('leaving');
    startLeaving(row, checkbox);
  } else if (!done && row.hasClass('leaving')) stopLeaving(row); // unticked during the pause
  if (!quiet || done) pop(checkbox, done);
  var id = todo.attr('id');
  var card = todo[0].card;
  if (!done && id && todo[0].parentTask && row.parent().is('.done-list')) return reopenParent(checkbox, after, quiet);
  todo.toggleClass('checked', done);
  if (!id) return; // saveTask sends it once the task exists
  var wasDone = row.parent().is('.done-list'), completedAt = todo[0].completedAt;
  if (done && !wasDone && row.parent().is('.claire') && !openParent(todo).length) expectDone(card, id, true);
  else if (!done && wasDone) expectDone(card, id, false);
  // Said at once, as Google Tasks does; a task with open subtasks waits to hear what
  // Google did with them
  var told = !quiet && (!done || !subtaskRows(todo).children('.todo').not('.checked').length);
  if (told) {
    if (done) offerUntick(checkbox, [], quiet);
    else untickedMessage(todo);
  }
  if (!done && wasDone) { // at once, as Google Tasks does (after its ripple): put back if Google says no
    todo[0].completedAt = undefined; // so no "Completed" line
    clearTimeout(row[0].reopenTimer);
    row[0].reopenTimer = setTimeout(function() {
      if (!checkbox.prop('checked') && row.parent().is('.done-list')) reopenRow(row, todo, card);
    }, reopenDelay);
  }
  ticking++;
  api(todo, 'PATCH', '/' + id, done ? { status: 'completed' } : { status: 'needsAction', completed: null }, function(result) {
    ticking--;
    settledDone(card, id, true);
    if (checkbox.prop('checked') !== done) return; // changed again since
    todo[0].completedAt = done ? (result && result.completed) || new Date().toISOString() : undefined;
    if (todo[0].deleted) return;
    var here = row.parent().is('.claire');
    if (here && (!done || openParent(todo).length)) {
      refreshRows();
      if (done) offerUntick(checkbox, [], quiet);
    } else if (done) {
      var subtasks = subtaskRows(todo).children('.todo');
      var open = subtasks.not('.checked').get();
      if (open.length) followSubtasks(checkbox, open, quiet);
      else if (!told) offerUntick(checkbox, [], quiet);
      landed(row, checkbox, function() {
        row.removeClass('selected');
        card.find('.done-list').prepend(row, subtaskRows(todo).children('.todo.checked').parent().removeClass('selected'));
        sortDone(card);
      });
    } else if (row.parent().is('.done-list')) {
      clearTimeout(row[0].reopenTimer);
      reopenRow(row, todo, card);
    }
    renderMeta(row);
    countDone(card);
    if (!done && !quiet && !told) untickedMessage(todo);
    if (after) after();
    if (!here && !done) reload(card); // puts it back in its place, unless more are on the way
  }, function(status) {
    ticking--;
    settledDone(card, id, false);
    if (row[0].leaving || row.hasClass('leaving')) stopLeaving(row);
    checkbox.prop('checked', !done);
    todo.toggleClass('checked', !done);
    taskPage.refresh();
    if (!done && wasDone) { // back to Completed
      clearTimeout(row[0].reopenTimer);
      todo[0].completedAt = completedAt;
      if (row.parent().is('.claire')) card.find('.done-list').prepend(row.add(subtaskRows(todo)));
      sortDone(card);
      renderMeta(row);
      refreshRows();
    }
    showFailure('Could not update that task.', status);
    if (failed) failed();
  });
}

// Unticking a completed subtask reopens its parent too. The others come back with
// it, still ticked. The parent goes first: Google shouldn't see an open subtask
// under a completed task.
function reopenParent(checkbox, after, quiet) {
  var todo = checkbox.siblings('.todo'), id = todo[0].parentTask, card = todo[0].card;
  var parent = card.find('.done-list .todo').filter(function() { return this.id === id; });
  function undo() { // the subtask first, then its parent
    var sub = live(todo).siblings('input[type=checkbox]'), top = live(parent).siblings('input[type=checkbox]');
    setCompleted(sub.prop('checked', true), function() {
      if (top.length) setCompleted(top.prop('checked', true), null, true);
    }, true);
  }
  function subtask() {
    untick(function() {
      if (!quiet) canUndo(function() { return live(todo).length && !live(todo).hasClass('checked'); }, undo);
      if (after) after();
      reload(card);
    });
  }
  function untick(then) {
    var was = todo[0].parentTask, list = todo.closest('ul');
    if (list.is('.done-list')) todo[0].parentTask = undefined; // its parent isn't on screen
    setCompleted(checkbox, then, true);
    todo[0].parentTask = was;
  }
  function back() {
    checkbox.prop('checked', true);
  }
  if (parent.length) return setCompleted(parent.siblings('input[type=checkbox]').prop('checked', false), subtask, true, back);
  api(todo, 'GET', '/' + id, null, function(task) {
    if (!task || task.status !== 'completed') return subtask();
    api(todo, 'PATCH', '/' + id, { status: 'needsAction', completed: null }, function() {
      card[0].doneWaiting = $.grep(card[0].doneWaiting, function(waiting) { return waiting.id !== id; });
      subtask();
    }, function(status) {
      back();
      showFailure('Could not update that task.', status);
    });
  }, subtask); // gone: reopen it on its own
}

// A completed task dropped among the open ones (see dropPlace): reopened there at
// once, as unticking is, with any completed subtasks still ticked under it. Google
// only moves a completed task to the top level, with no place in it, so a subtask
// there is moved out first; then it's reopened, and then put in its place.
function reopenAt(todo, p) {
  var el = todo[0], id = el.id, row = todo.parent(), card = el.card;
  var checkbox = row.children('input[type=checkbox]'), along = subtaskRows(todo), completedAt = el.completedAt;
  if (!id || !row.parent().is('.done-list')) return;
  checkbox.prop('checked', false);
  todo.removeClass('checked');
  el.completedAt = undefined; // so no "Completed" line
  el.parentTask = p.parent;
  row.removeClass('selected').toggleClass('subtask', !!p.parent);
  along.removeClass('selected').addClass('subtask');
  if (p.below.length) p.below.before(row.add(along));
  else card.find('.claire').append(row.add(along));
  expectDone(card, id, false);
  sortDone(card);
  renderMeta(row);
  untickedMessage(todo, function() { completeAgain(todo); });
  ticking++;
  el.reopening = true;
  function failed(status) {
    ticking--;
    el.reopening = false;
    settledDone(card, id, false);
    checkbox.prop('checked', true);
    todo.addClass('checked');
    el.completedAt = completedAt;
    el.parentTask = el.googleParent;
    card.find('.done-list').prepend(row.add(along));
    sortDone(card);
    renderMeta(row);
    showFailure('Could not update that task.', status);
  }
  function reopen() {
    api(todo, 'PATCH', '/' + id, { status: 'needsAction', completed: null }, function() {
      ticking--;
      el.reopening = false;
      settledDone(card, id, true);
      countDone(card);
      if (!checkbox.prop('checked')) moveTask(todo); // unless ticked again since
    }, failed);
  }
  if (!el.googleParent) return reopen();
  api(todo, 'POST', '/' + id + '/move', null, function() {
    el.googleParent = undefined;
    reopen();
  }, failed);
}

// Undoes reopenAt: ticked again, and back in Completed. Ticked under an open task it'd
// stay there, so it's moved out of that family first, and Google is told of that before
// the tick, as it won't place a completed task. (A subtask of a completed task goes back
// to Completed on its own, as Google won't have it under that one again.)
function completeAgain(todo) {
  todo = live(todo);
  if (!todo.length) return;
  var el = todo[0], parent = openParent(todo);
  if (parent.length) {
    var last = family(parent.parent()).last();
    if (el.reopening) { // not put there at Google yet, nor will it be, once it's ticked
      if (last[0] !== todo.parent()[0]) last.after(todo.parent());
      el.parentTask = undefined;
      todo.parent().removeClass('subtask');
    } else withoutUndo(function() { place(todo, last.next(), undefined); });
  }
  (function tick() {
    if (moves.length) return setTimeout(tick, 100);
    if (live(todo).length && !live(todo).hasClass('checked')) undoTick([todo], true);
  })();
}

function offerUntick(checkbox, subtasks, quiet) {
  var todos = $.map([checkbox[0]].concat(subtasks), function(box) { return $(box).siblings('.todo'); });
  function can() { return live(todos[0]).hasClass('checked'); }
  function undo() { undoTick(todos, false); }
  if (quiet) return;
  canUndo(can, undo);
  if (removals.length) return; // keep the button for a delete
  var count = subtasks.length;
  showMessage('Task ' + (count ? 'and ' + count + ' subtask' + (count > 1 ? 's ' : ' ') : '') + 'completed.', 'Undo', function() {
    if (can()) undo();
  }, 7000);
}

// Google decides whether completing a task completes its subtasks, so ask it.
function followSubtasks(checkbox, subtasks, quiet) {
  var left = subtasks.length, moved = [], card = subtasks[0].card;
  function next() {
    if (--left) return;
    if (moved.length) sortDone(card);
    offerUntick(checkbox, moved, quiet);
    reload(card);
  }
  $.each(subtasks, function(i, el) {
    var todo = $(el), row = todo.parent();
    if (!el.id) return next();
    api(todo, 'GET', '/' + el.id, null, follow, function(status) {
      if (status) return next();
      follow({ status: 'completed', completed: new Date().toISOString() }); // without a connection: as Google will once it has the tick
    });
    function follow(task) {
      var open = row.parent().is('.claire') && !el.deleted;
      if (open && task && task.status === 'completed') {
        saveTask(todo);
        el.completedAt = doneDate(task);
        todo.addClass('checked');
        moved.push(todo.siblings('input[type=checkbox]').prop('checked', true)[0]);
        card.find('.done-list').append(row.removeClass('selected'));
        renderMeta(row);
      }
      next();
    }
  });
}

// ---- Rows

function text(value) {
  return (value || '').replace(/\r\n?/g, '\n');
}

// A task Google hasn't made yet has a key of its own, so that rows can be put under
// it straight away. Its subtasks are made, and moved, once it has an id.
var newRows = 0;

function taskKey(el) {
  return el.id || el.localId;
}

function isLocal(key) {
  return /^new-/.test(key || '');
}

function byKey(key) {
  return $('ul.list .todo').filter(function() { return taskKey(this) === key; });
}

// Where Google says a task came from, as Google Tasks shows it: the email it was made
// from in Gmail, a Keep note or a Chat message. Each opens it, in a new tab.
var LINK_KINDS = {
  email: ['Email', '<path d="M3 5.5h12v8H3z M3.5 6l5.5 4.2L14.5 6" stroke-linejoin="round"/>'],
  keep_note: ['Keep note', '<path d="M6.5 13.5h5M7 15.5h4M9 2.5a4.5 4.5 0 0 0-2.5 8.2V12h5v-1.3A4.5 4.5 0 0 0 9 2.5z" stroke-linejoin="round"/>'],
  chat_message: ['Chat message', '<path d="M3 4h12v8H7l-4 3z" stroke-linejoin="round"/>'],
  generic: ['Link', '<path d="M7.5 10.5l3-3M8 5.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M10 12.5l-1 1a2.8 2.8 0 0 1-4-4l1-1"/>']
};

function sourceLinks(links, assigned) {
  return $('<div class="links"></div>').append(assignedLink(assigned), $.map(links || [], function(link) {
    if (!link || !/^https:\/\//.test(link.link || '')) return null;
    var kind = LINK_KINDS[link.type] || LINK_KINDS.generic, about = $.trim(link.description || '');
    return $('<a class="chip" target="_blank" rel="noopener noreferrer"></a>').attr({ href: link.link, title: kind[0] + (about ? ': ' + about : '') }).append(
      '<svg class="icon" width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">' + kind[1] + '</svg>',
      $('<span class="label"></span>').text(about || kind[0]))[0];
  }));
}

// ---- Tasks assigned to you in a Google Doc or a Chat space, which Google Tasks shows
// with the others (Google's API leaves them out unless asked: see fetchAll). Google won't
// let one have subtasks or be one, nor one from a doc have notes. Deleting one deletes it
// where it was assigned too, so they stay when all completed tasks are deleted, and don't
// go to or from a shared list, as that copies and deletes. Each shows where it's from,
// and opens it there.
var ASSIGNED_IN = { DOCUMENT: 'Google Docs', SPACE: 'Google Chat' };

// Where it was assigned: 'Google Docs', 'Google Chat', or '' if it wasn't
function assignedFrom(task) {
  var a = task && task.assignmentInfo;
  return a ? ASSIGNED_IN[a.surfaceType] || 'Google Docs or Chat' : '';
}

function assignedLink(info) {
  if (!info) return null;
  var where = assignedFrom({ assignmentInfo: info }), link = /^https:\/\//.test(info.linkToTask || '') ? info.linkToTask : null;
  var icon = info.surfaceType === 'SPACE' ? LINK_KINDS.chat_message[1] : '<path d="M5 2.5h5.5l3 3v10H5z M10.5 2.5v3h3 M7 9h5M7 11.5h5"/>';
  return $(link ? '<a class="chip assigned-from" target="_blank" rel="noopener noreferrer"></a>' : '<span class="chip assigned-from"></span>')
    .attr({ href: link, title: 'Assigned to you in ' + where }).append(
      '<svg class="icon" width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icon + '</svg>',
      $('<span class="label"></span>').text(where))[0];
}

// Whether Google would refuse these tasks under parent (a task's key), as one is
// assigned: said, if so
function cantNest(todos, parent) {
  var under = parent && byKey(parent)[0];
  var text = todos.filter(function() { return this.assigned; }).length ? 'Tasks assigned to you in Google Docs or Chat can\u2019t be subtasks.'
    : under && under.assigned ? 'Tasks assigned to you in Google Docs or Chat can\u2019t have subtasks.' : '';
  if (text) showMessage(text, null, null, 4000);
  return !!text;
}

// Values are set with .val() and .text(), so quotes and HTML stay as text.
function taskRow(task, card) {
  var done = task.status === 'completed';
  var todo = $('<textarea class="todo" rows="1" placeholder="Title" aria-label="Task"></textarea>').toggleClass('checked', done)
    .val(text(task.title));
  var notes = $('<textarea class="notes" rows="1" placeholder="Details" aria-label="Details"></textarea>').val(text(task.notes));
  var due = $('<input type="date" class="due" aria-label="Due date" min="2000-01-01" max="2999-12-31"/>').val((task.due || '').slice(0, 10));
  var deadline = $('<input type="date" class="deadline" aria-label="Deadline" min="2000-01-01" max="2999-12-31"/>').val(deadlineDay(task.deadline));
  var row = $('<li></li>').toggleClass('subtask', !!task.parent).toggleClass('assigned', !!assignedFrom(task))
    .toggleClass('no-notes', !!task.assignmentInfo && task.assignmentInfo.surfaceType === 'DOCUMENT').append(
    $('<span class="handle" title="Drag to move" aria-hidden="true">&#8942;&#8942;</span>'),
    $('<input type="checkbox" aria-label="Completed"/>').prop('checked', done),
    todo,
    $('<button type="button" class="more" aria-label="Task options" aria-haspopup="true" aria-expanded="false">&#8942;</button>'),
    $('<div class="meta"><span class="when"></span><span class="until"></span><span class="who"></span><span class="preview"></span></div>'),
    // Shown while the task is being edited, as in Google Tasks
    $('<div class="details"></div>').append(
      $('<label class="notes-line"><svg class="icon" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M3 5h12M3 9h12M3 13h8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/></svg></label>').append(notes),
      $('<div class="dates"></div>').append(
        '<button type="button" class="chip" data-due="0">Today</button>',
        '<button type="button" class="chip" data-due="1">Tomorrow</button>',
        $('<span class="pick"></span>').append('<button type="button" class="chip pick-date" aria-label="Pick a date"><svg class="icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="3.5" width="11" height="10" rx="2" stroke="currentColor" stroke-width="1.4" fill="none"/><path d="M2.5 7h11M5.5 2v3M10.5 2v3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg><span class="pick-label"></span></button>', due),
        '<button type="button" class="chip clear-due" aria-label="Clear date">&times;</button>',
        // A time to be reminded at on that day, in place of the time for all tasks: see taskTimes
        $('<span class="pick time-pick"></span>').append('<button type="button" class="chip pick-time"><svg class="icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.4" fill="none"/><path d="M8 5v3.2l2 1.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg><span class="time-label"></span></button>',
          '<input type="time" class="remind-at" aria-label="Reminder time"/>'),
        // ...or on a day before it (see setTaskTime)
        $('<span class="pick day-pick"></span>').append('<span class="chip pick-day" aria-hidden="true"><span class="day-label"></span></span>',
          $('<select class="remind-day" aria-label="Reminder day"></select>').append($.map(REMIND_DAYS, function(n) { return $('<option></option>').val(n).text(remindDayName(n))[0]; }))),
        '<button type="button" class="chip clear-time" aria-label="Clear reminder time">&times;</button>'),
      // A second date, as in Google Tasks: when it must be done by, while the date above is when you'll do it
      $('<div class="dates deadlines"></div>').append(
        $('<span class="pick"></span>').append('<button type="button" class="chip pick-deadline"><svg class="icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 14V2.5M4 3h7.5l-1.8 2.75L11.5 8.5H4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg><span class="deadline-label"></span></button>', deadline),
        '<button type="button" class="chip clear-deadline" aria-label="Clear deadline">&times;</button>'),
      // In a shared list, who it's for: see assignTask
      $('<div class="dates assign-line"></div>').append(
        $('<span class="pick assign"></span>').append('<button type="button" class="chip pick-person" aria-haspopup="true" aria-expanded="false"><span class="person-face"></span><span class="person-label"></span></button>',
          '<div class="people-menu" role="menu" aria-label="Assign to"></div>'),
        '<button type="button" class="chip clear-person" aria-label="Unassign">&times;</button>')),
    sourceLinks(task.links, task.assignmentInfo),
    $('<div class="menu" role="menu"></div>').append($.map([
      ['select', 'Select'], ['details', 'Notes and due date'], ['today', 'Do today'], ['subtask', 'Add a subtask'], ['indent', 'Make subtask'], ['outdent', 'Move out'],
      ['top', 'Move to top'], ['up', 'Move up'], ['down', 'Move down'], ['delete', 'Delete']
    ], function(item) {
      return $('<button type="button" role="menuitem"></button>').attr('data-move', item[0]).text(item[1]);
    }))
  );
  if (task.id) todo.attr('id', task.id);
  else todo[0].localId = 'new-' + (++newRows);
  todo[0].card = card;
  todo[0].parentTask = todo[0].googleParent = task.parent;
  todo[0].position = task.position;
  todo[0].completedAt = done ? doneDate(task) : undefined;
  todo[0].changedBy = task.changedBy;
  todo[0].changedAt = task.updated;
  todo[0].assigned = assignedFrom(task);
  todo[0].assignee = task.assignee || (task.id && forYou[task.id] && forYou[task.id].list === card[0].list ? shared.me() : null) || null; // in a shared list: Tab & Tick's own (see assignTask, giveToYou)
  todo[0].saved = { title: todo.val(), notes: notes.val(), due: due.val(), deadline: deadline.val() };
  todo[0].lastTitle = todo.val();
  if (viewOnly(card)) lockRow(row, true);
  renderMeta(row);
  showChanger(row);
  return row;
}

// A task in a list you can only view: read, but not written in (see viewOnly)
function lockRow(row, locked) {
  var todo = row.children('.todo');
  if (!todo.length || todo[0].arriving) return; // so already, till it's in your Google list
  todo.prop('readOnly', locked);
  row.find('.notes').prop('readOnly', locked);
  row.find('input[type=checkbox], .due, .deadline, .remind-at, .remind-day, .details button').prop('disabled', locked);
}

// ---- Who did what, in a shared list

// When you last looked at a shared list, so changes since show whose they were. The
// first time, that's now: what was there before isn't news. Kept as you leave.
function lastSeen(listId) {
  var key = 'tabandtick-seen:' + currentAccount() + ':' + listId, was = null;
  try {
    was = Number(localStorage.getItem(key)) || null;
    localStorage.setItem(key, String(Date.now()));
  } catch (e) { /* storage is blocked */ }
  return was || Date.now();
}

document.addEventListener('visibilitychange', function() {
  if (!document.hidden) return;
  $('#cards .card').each(function() {
    if (!shared.isShared(this.list)) return;
    try { localStorage.setItem('tabandtick-seen:' + currentAccount() + ':' + this.list, String(Date.now())); } catch (e) { /* storage is blocked */ }
  });
});

// Someone else in the list, if they changed this task.
function changer(todo) {
  var el = todo[0], list = el && el.card && el.card[0] && el.card[0].list;
  if (!el.changedBy || !shared.isShared(list) || el.changedBy === shared.me()) return null;
  return shared.who(list, el.changedBy);
}

function firstName(person) {
  return (person.name || '').split(' ')[0] || person.email.split('@')[0];
}

function ago(when) {
  var minutes = Math.round((Date.now() - when) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + ' min ago';
  var hours = Math.round(minutes / 60);
  return hours + (hours === 1 ? ' hour ago' : ' hours ago');
}

// Their face, on a task they changed since you last looked.
function showChanger(row) {
  var todo = row.children('.todo'), person = changer(todo), when = Date.parse(todo[0].changedAt || '');
  var card = todo[0].card;
  row.children('.changer').remove();
  if (!person || !card || !(when > card[0].seenBefore)) return;
  var said = (person.name || person.email) + (todo.hasClass('checked') ? ' ticked this, ' : ' changed this, ') + ago(when);
  row.children('.more').before(face(person, 18).addClass('changer').attr({ title: said, role: 'img', 'aria-label': said, 'aria-hidden': null }));
}

// What someone else just did, said at the bottom as Google Tasks says what you did:
// "Justin ticked “Milk”". Changes close together are said at once. Not over a
// message with Undo in it, and not while the page is hidden.
var heard = { list: null, user: null, changes: {}, order: [], timer: null };

function heardChange(listId, user, taskId, what, title) {
  if (document.hidden || !cardFor(listId).length) return;
  if (heard.list !== listId || heard.user !== user) {
    clearTimeout(heard.timer);
    heard = { list: listId, user: user, changes: {}, order: [], timer: null };
  }
  var change = heard.changes[taskId];
  if (!change) {
    heard.changes[taskId] = { what: what, title: title };
    heard.order.push(taskId);
  } else {
    if (change.what !== 'added' || what === 'deleted') change.what = what; // added, then named: still added
    if (title) change.title = title;
  }
  clearTimeout(heard.timer);
  heard.timer = setTimeout(sayHeard, 1200);
}

function sayHeard() {
  var person = shared.who(heard.list, heard.user), list = findList(heard.list);
  if (!person || !list) return;
  var changes = $.map(heard.order, function(id) { return heard.changes[id]; });
  heard.order = [];
  heard.changes = {};
  var name = firstName(person), text;
  if (changes.length === 1) {
    var c = changes[0], verb = { added: 'added', ticked: 'ticked', unticked: 'unticked', changed: 'changed', deleted: 'deleted', assigned: 'assigned you' }[c.what];
    text = name + ' ' + verb + ' ' + (c.title ? '“' + c.title + '”' : 'a task');
  } else {
    text = name + ' changed ' + changes.length + ' tasks in “' + list.title + '”';
  }
  if (undoShown || ($('#message').is(':visible') && $('#message button').is(':visible'))) return announce(text + '.'); // not over Undo, Retry or Log in
  showMessage(text + '.', null, null, 5000);
}

// Someone else's change to a task in a shared list, shown at once: your own Google list
// takes a few seconds more to catch up, and is then shown again (see heard() and
// heardLive() in shared.js). ref: your id for it in Google, or { id } or { arriving }
// (see rowFor). change: { title, notes, due, deadline, status, completed, deleted, by, at }.
// A task you're in the middle of is left for then. So are unticks: a ticked task isn't on show.
function heardTask(listId, ref, change) {
  if (typeof ref === 'string') ref = { id: ref };
  var card = cardFor(listId), todo = rowFor(card, ref).children('.todo');
  if (!todo.length || !card[0].loaded || (ref.id && isRemoved(ref.id))) return;
  var el = todo[0], row = todo.parent();
  if (el.saving || el.deleted || isUnsaved(todo) || row.hasClass('leaving') || $.contains(row[0], document.activeElement)) return;
  if (el.changedBy === shared.me() && Date.parse(el.changedAt) > Date.parse(change.at)) return; // yours is newer: it'll win
  var open = row.closest('.claire').length > 0, done = todo.hasClass('checked');
  if (change.deleted || (open && !done && change.status === 'completed' && !(row.hasClass('subtask') && openParent(todo).length))) {
    // Gone from the open tasks, as when it's loaded again: its subtasks stay, not indented
    var kids = open ? subtaskRows(todo).filter(function() { return !$(this).children('.todo').hasClass('checked'); }) : $();
    subtaskRows(todo).not(kids).remove();
    kids.removeClass('subtask').each(function() { $(this).children('.todo')[0].parentTask = undefined; });
    row.remove();
    refreshRows(); // Completed's count follows with the reload: Google can't say it yet
    return;
  }
  if (open && !done && change.status === 'completed') { // a subtask: it stays under its parent, ticked
    todo.addClass('checked');
    row.children('input[type=checkbox]').prop('checked', true);
    el.completedAt = change.completed || new Date().toISOString();
  }
  var due = (change.due || '').slice(0, 10);
  todo.val(text(change.title));
  row.find('.notes').val(text(change.notes));
  row.find('.due').val(due);
  if (change.deadline !== undefined) row.find('.deadline').val(change.deadline);
  el.saved = { title: todo.val(), notes: row.find('.notes').val(), due: due, deadline: row.find('.deadline').val() };
  el.lastTitle = todo.val();
  el.changedBy = change.by;
  el.changedAt = change.at;
  renderMeta(row);
  showChanger(row);
  refreshRows();
}

// A row of a card: { id } of a task in your Google list, or { arriving } for one someone
// else has just added (see heardNew).
function rowFor(card, ref) {
  if (!ref || !card.length) return $();
  return card.find('.todo').filter(function() { return ref.id ? this.id === ref.id : this.arriving === ref.arriving; }).first().parent();
}

// A task someone else has just added to a shared list: shown at once, faded, until it's
// in your Google list too and shown from there, a second or two later (see heardMade).
// Until then it can't be changed here: there's nothing in Google to change yet. If it
// never comes, it goes after half a minute, and the next load shows what there is.
var ARRIVING_FOR = 30000;
function heardNew(listId, key, change, parent, previous, by) {
  var card = cardFor(listId);
  if (!card.length || !card[0].loaded || rowFor(card, { arriving: key }).length) return;
  if (change.status === 'completed') return; // not one of the open tasks
  var parentRow = rowFor(card, parent), previousRow = rowFor(card, previous);
  if ((parent && !parentRow.length) || (previous && !previousRow.length)) return;
  if (parentRow.length && (!parentRow.closest('.claire').length || parentRow.children('.todo').hasClass('checked'))) return;
  var row = taskRow({ title: String(change.title || ''), notes: String(change.notes || ''), due: String(change.due || ''), deadline: deadlineOf(change.deadline), status: 'needsAction',
    parent: parentRow.length ? taskKey(parentRow.children('.todo')[0]) : undefined, changedBy: by, updated: new Date().toISOString() }, card);
  var todo = row.children('.todo'), el = todo[0];
  el.arriving = key;
  el.arrivedAt = Date.now();
  todo.prop('readOnly', true).attr({ tabindex: '-1', 'aria-disabled': 'true' });
  row.addClass('arriving').children('input[type=checkbox], .more').prop('disabled', true);
  putRows(card, row, parentRow, previousRow);
  refreshRows();
  setTimeout(function() {
    if (!el.arriving || !$.contains(document, el)) return;
    row.remove();
    refreshRows();
  }, ARRIVING_FOR);
}

// The server has it now, as taskId: once your Google list has it too, it's shown from there.
function heardMade(listId, ref, taskId) {
  var card = cardFor(listId), row = rowFor(card, ref), el = row.children('.todo')[0];
  if (!el || !el.arriving) return;
  el.hub = taskId;
  if (!arrived(card, el)) return;
  row.remove();
  refreshRows();
}

// The server has someone's new task: if it's one shown as on its way with no word yet of
// its id there (see heardMade), it's taken to be that one.
function heardAdded(listId, by, taskId, title) {
  var el = cardFor(listId).find('.todo').filter(function() {
    return this.arriving && !this.hub && this.arriving.indexOf(by + ':') === 0 && this.value === title;
  })[0];
  if (el) heardMade(listId, { arriving: el.arriving }, taskId);
}

// Whether a task someone else added is in your Google list now, and shown from there
function arrived(card, el) {
  var id = el.hub && shared.googleIdOf(card[0].list, el.hub);
  return !!id && card.find('.todo').is(function() { return this.id === id; });
}

// Someone else moved a task: moved here at once, the sync moving it in your Google list
// after. One you're in the middle of, or one you're moving, waits for that.
function heardMove(listId, ref, parent, previous) {
  var card = cardFor(listId), row = rowFor(card, ref), todo = row.children('.todo'), el = todo[0];
  if (!el || !card[0].loaded || !row.closest('.claire').length || todo.hasClass('checked') || moves.length) return;
  if (el.saving || isUnsaved(todo) || row.hasClass('leaving') || $.contains(row[0], document.activeElement)) return;
  var parentRow = rowFor(card, parent), previousRow = rowFor(card, previous), rows = row.add(subtaskRows(todo));
  if ((parent && !parentRow.length) || (previous && !previousRow.length)) return;
  if (rows.filter(parentRow).length || rows.filter(previousRow).length) return;
  if (parentRow.length && rows.length > 1) return; // a task with subtasks can't be one
  putRows(card, rows, parentRow, previousRow);
  el.parentTask = el.googleParent = parentRow.length ? taskKey(parentRow.children('.todo')[0]) : undefined;
  row.toggleClass('subtask', !!parentRow.length);
  renderMeta(row);
  refreshRows();
}

// Rows (a task, and its subtasks) after the task above, and that one's subtasks; or
// first under their parent; or first of all.
function putRows(card, rows, parentRow, previousRow) {
  if (previousRow.length) (previousRow.hasClass('subtask') ? previousRow : family(previousRow).not(rows).last()).after(rows);
  else if (parentRow.length) parentRow.after(rows);
  else card.find('.claire').prepend(rows);
}

function autosize(todo) {
  var el = todo[0];
  if (!el || !el.offsetParent) return; // hidden
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
}

function isoDay(date) {
  function two(n) { return (n < 10 ? '0' : '') + n; }
  return date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate());
}

// ---- Dates typed at the end of a title: "Pay rent fri", "Dentist tomorrow",
// "Mum's birthday on 5 dec", and as said to Siri, "on the 5th of December", "in two
// weeks". Read when you leave the title, if the task has no date.

var WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
var MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// The title without the date, and the date as 2026-11-25, or null if it doesn't end
// in one. now is for tests.
function typedDate(text, now) {
  now = now || new Date();
  var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  function after(days) { return new Date(today.getFullYear(), today.getMonth(), today.getDate() + days); }
  var weekday = '(sun|mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat)(?:day|nesday|rsday|urday|sday)?';
  // Whole names or their short forms only: "Buy 4 marbles" or "Read 3 novels" aren't dates
  var month = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
  var NUMBERS = ['a', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  var rules = [
    [/^(?:today|tod)$/, function() { return today; }],
    [/^(?:tomorrow|tmrw|tmr|tomorow)$/, function() { return after(1); }],
    [/^next week$/, function() { return after(((8 - today.getDay()) % 7) || 7); }], // Monday
    [new RegExp('^(next |this )?' + weekday + '$'), function(m, before) {
      // "sun", "sat" and "wed" are words too ("Enjoy the sun"): alone, only after on, by or due
      if (!m[1] && /^(sun|sat|wed)$/.test(m[0]) && !/^(on|by|due)$/.test(before)) return null;
      var want = WEEKDAYS.indexOf(m[2].slice(0, 3)), ahead = ((want - today.getDay() + 7) % 7) || 7;
      return after(ahead + (m[1] === 'next ' ? 7 : 0));
    }],
    [/^in (\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten) (day|days|week|weeks)$/, function(m) {
      var n = /^\d/.test(m[1]) ? +m[1] : Math.max(1, NUMBERS.indexOf(m[1]));
      return after(n * (m[2].charAt(0) === 'w' ? 7 : 1));
    }],
    [new RegExp('^(?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ' + month + '$'), function(m) { return dayOf(+m[1], m[2]); }],
    [new RegExp('^' + month + ' (?:the )?(\\d{1,2})(?:st|nd|rd|th)?$'), function(m) { return dayOf(+m[2], m[1]); }],
    [/^(\d{1,2})\/(\d{1,2})$/, function(m) { return dayOf(+m[1], MONTHS[+m[2] - 1]); }] // day/month, as in the UK
  ];
  // The next such day, from today: this year, or the next that has it (29 February); none
  // if it isn't a real date
  function dayOf(day, name) {
    var m = MONTHS.indexOf((name || '').slice(0, 3));
    if (m < 0 || day < 1 || day > 31) return null;
    for (var year = today.getFullYear(); year <= today.getFullYear() + 8; year++) {
      var d = new Date(year, m, day);
      if (d.getMonth() === m && d >= today) return d;
    }
    return null;
  }
  var words = text.replace(/\s+$/, '').split(/\s+/);
  for (var take = Math.min(4, words.length - 1); take >= 1; take--) { // the longest ending first
    var end = words.slice(-take).join(' ').toLowerCase(), rest = words.slice(0, -take);
    var before = (rest[rest.length - 1] || '').toLowerCase();
    if (/^(every|each)$/.test(before)) continue; // "Bins every monday" repeats, which can't be set here: it stays as typed
    for (var i = 0; i < rules.length; i++) {
      var m = end.match(rules[i][0]), date = m && rules[i][1](m, before);
      if (!date) continue;
      if (/^(on|by|due)$/i.test(rest[rest.length - 1] || '') && rest.length > 1) rest.pop();
      return { title: rest.join(' '), due: isoDay(date) };
    }
  }
  return null;
}

// ---- Times typed with them, as Microsoft To Do reads: "Dentist tomorrow 5pm", "Call
// Mum fri at 5:30pm", "Train 17:30", "Lunch at noon", or a time alone, which is today
// (tomorrow, if that time's gone today). It's the task's reminder time (see setTaskTime).
// A time is 5pm, 5 p.m., 5:30am, noon, midday or midnight; 17:30 or 09:00 (two figures
// before the colon, or "at": "at 9:30"); or "at" and a number, where 7 to 12 are the
// morning and noon and 1 to 6 the afternoon ("at 9", "at 3"). Numbers that aren't times
// stay: "Buy 2 apples", "Room 101", "Platform 9", "John 3:16". So does a repeat, which
// can't be set here: "Bins every monday at 7pm".

// { title, due, minute } (minutes after midnight), or null if the title doesn't end in a
// time, with or without a date. now is for tests.
function typedTime(text, now) {
  now = now || new Date();
  function timeAtEnd(words) {
    var m = words.match(/^(.*?)\s+(at\s+)?(?:(\d{1,2})(?::(\d{2}))?\s?([ap])\.?m\.?|(\d{1,2}):(\d{2})|(noon|midday|midnight)|(\d{1,2}))$/i);
    if (!m || !$.trim(m[1])) return null;
    var at = !!m[2], hour, minute = 0, rest = m[1];
    if (m[8]) hour = /midnight/i.test(m[8]) ? 0 : 12;
    else if (m[5]) { // 5pm, 5:30 a.m.
      hour = +m[3]; minute = +(m[4] || 0);
      if (hour < 1 || hour > 12) return null;
      hour = hour % 12 + (m[5].toLowerCase() === 'p' ? 12 : 0);
    } else if (m[6]) { // 17:30; "at 9:30"
      if (m[6].length < 2 && !at) return null;
      hour = +m[6]; minute = +m[7];
    } else { // at 9
      if (!at) return null;
      hour = +m[9];
      if (hour < 1 || hour > 12) return null;
      if (hour <= 6) hour += 12;
    }
    if (hour > 23 || minute > 59) return null;
    if (/\bevery\b/i.test(rest) || /\beach\s+\S+$/i.test(rest)) return null; // a repeat
    return { rest: rest, minute: hour * 60 + minute };
  }
  var whole = text.replace(/\s+$/, ''), date = typedDate(whole, now);
  if (date) { // "Dentist 5pm tomorrow"
    var before = timeAtEnd(date.title);
    return before ? { title: before.rest, due: date.due, minute: before.minute } : null;
  }
  var time = timeAtEnd(whole);
  if (!time) return null;
  var day = typedDate(time.rest, now); // "Dentist tomorrow at 5pm"
  if (day) return day.title ? { title: day.title, due: day.due, minute: time.minute } : null;
  var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (now.getHours() * 60 + now.getMinutes() >= time.minute) today.setDate(today.getDate() + 1); // gone today
  return { title: time.rest, due: isoDay(today), minute: time.minute };
}

// Whether a reminder time can be kept for it: as for its Add time (see renderMeta)
function timeCanBeKept(el) {
  return shared.inCloud() && timesKnown && !!el.card && !shared.isCloud(el.card[0].list) && !viewOnly(el.card);
}

// On leaving a title you changed (from titleWas, as it was when you came to it: it may
// have been saved since): take a date off its end, and a time, with an undo.
function takeDate(todo) {
  var el = todo[0];
  if (!el || el.deleted || todo.hasClass('checked')) return;
  var now = current(todo), was = el.titleWas === undefined ? el.saved && el.saved.title : el.titleWas, given = now.due && now.due === el.dueOfView ? now.due : '';
  if ((now.due && !given) || now.title === was || now.title === el.keptTitle) return;
  var found = (timeCanBeKept(el) && typedTime(now.title)) || typedDate(now.title);
  if (!found || !found.title) return;
  var minute = found.minute;
  delete el.dueOfView;
  setValues(todo, $.extend({}, now, { title: found.title, due: found.due }));
  if (minute !== undefined) {
    if (el.id) setTaskTime(todo, minute);
    else el.pendingTime = minute; // once Google's made it (see nowMade)
  }
  var undone = false;
  function undo() {
    undone = true;
    el.keptTitle = now.title; // as you want it: not read again unless you change it
    delete el.pendingTime;
    if (minute !== undefined && el.id) setTaskTime(todo, null);
    setValues(todo, $.extend(current(todo), { title: now.title, due: given }));
    el.lastTitle = now.title;
    saveSoon(todo);
  }
  canUndo(function() { return !undone && $.contains(document, el) && current(todo).due === found.due; }, undo);
  showMessage('Due ' + dayName(found.due) + (minute !== undefined ? ', ' + timeName(minute) : '') + '.', 'Undo', undo, 5000);
}

// Today, or so many days from it, as 2026-11-25.
function dayFrom(days) {
  var now = new Date();
  return isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
}

function dayName(due) {
  var now = new Date();
  for (var i = -1; i <= 1; i++) {
    if (due === isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + i))) return ['Yesterday', 'Today', 'Tomorrow'][i + 1];
  }
  var d = due.split('-');
  var options = { weekday: 'short', day: 'numeric', month: 'short' };
  if (+d[0] !== now.getFullYear()) options.year = 'numeric';
  return new Date(d[0], d[1] - 1, d[2]).toLocaleDateString(undefined, options);
}

function renderMeta(row) {
  var values = current(row.children('.todo'));
  var overdue = values.due && values.due < isoDay(new Date()) && !row.children('input[type=checkbox]').prop('checked');
  var completedAt = !row.hasClass('leaving') && row.children('.todo')[0].completedAt; // not until it's in Completed
  var by = completedAt && changer(row.children('.todo'));
  var when = completedAt ? 'Completed: ' + dayName(isoDay(new Date(completedAt))) + (by ? ', by ' + firstName(by) : '')
    : values.due ? (overdue ? 'Overdue: ' : '') + dayName(values.due) : '';
  // Its own reminder time, where the server keeps those: offered once it has a date and Google has it
  var el = row.children('.todo')[0], minute = values.due && el.id ? taskTimes[el.id] : undefined;
  var timed = minute !== undefined, canTime = !!values.due && !!el.id && timesKnown && !completedAt && el.card && !shared.isCloud(el.card[0].list) && !viewOnly(el.card);
  var before = timed ? taskDays[el.id] || 0 : 0; // days before its date
  if (timed && !completedAt) when += before ? ', reminder ' + remindDayName(before).toLowerCase() + ' at ' + timeName(minute) : ', ' + timeName(minute);
  row.find('.time-pick').toggle(canTime).find('.pick-time').toggleClass('on', timed)
    .attr('aria-label', timed ? 'Reminder at ' + timeName(minute) + ', pick another time' : 'Add a reminder time')
    .find('.time-label').text(timed ? timeName(minute) : 'Add time');
  row.find('.remind-at').val(timed ? ('0' + Math.floor(minute / 60)).slice(-2) + ':' + ('0' + minute % 60).slice(-2) : '');
  var day = row.find('.remind-day');
  if (timed && !day.children('option[value="' + before + '"]').length) day.append($('<option></option>').val(before).text(remindDayName(before))); // set elsewhere
  day.val(String(before));
  row.find('.day-pick').toggle(canTime && timed).find('.pick-day').toggleClass('on', !!before).find('.day-label').text(remindDayName(before));
  row.find('.clear-time').toggle(canTime && timed);
  row.find('.when').text(when).toggleClass('overdue', !!overdue);
  row.toggleClass('due-today', values.due === isoDay(new Date())); // Do today, in its menu, isn't
  // Its deadline, if it has one: red once that day has gone
  var late = values.deadline && values.deadline < isoDay(new Date()) && !completedAt;
  var until = !completedAt && values.deadline ? 'Deadline: ' + dayName(values.deadline) : '';
  row.find('.until').text(until).toggleClass('overdue', !!late);
  row.find('.preview').text(values.notes.split('\n')[0]);
  var who = showWho(row, !!completedAt);
  // Set outright: jQuery 3's toggle() can't show what the stylesheet hides in a row not yet on the page
  row.children('.meta').css('display', when || until || who || values.notes ? 'block' : 'none');
  row.find('.pick-deadline').toggleClass('on', !!values.deadline).toggleClass('overdue', !!late)
    .attr('aria-label', values.deadline ? 'Deadline ' + dayName(values.deadline) + ', pick another' : 'Add a deadline')
    .find('.deadline-label').text(values.deadline ? 'Deadline: ' + dayName(values.deadline) : 'Add deadline');
  row.find('.clear-deadline').toggle(!!values.deadline);
  var other = values.due && values.due !== dayFrom(0) && values.due !== dayFrom(1);
  row.find('[data-due]').each(function() { $(this).toggleClass('on', values.due === dayFrom(+$(this).attr('data-due'))); });
  row.find('.pick-date').toggleClass('on', !!other).toggleClass('overdue', !!(other && overdue)).find('.pick-label').text(other ? dayName(values.due) : '');
  row.find('.clear-due').toggle(!!values.due);
  row.children('.handle').toggleClass('off', row.children('.todo').hasClass('checked'));
  // What a screen reader says: which task each control is for, and what's switched on
  var todo = row.children('.todo'), title = $.trim(values.title) || 'new task', meta = row.children('.meta');
  if (!meta.attr('id')) meta.attr('id', 'meta-' + (++metas));
  todo.attr({ 'aria-label': row.hasClass('subtask') ? 'Subtask' : 'Task', 'aria-describedby': meta.attr('id') });
  row.children('input[type=checkbox]').attr('aria-label', (todo.hasClass('checked') ? 'Reopen ' : 'Complete ') + title);
  row.children('.more').attr('aria-label', 'Options for ' + title);
  row.find('[data-due]').each(function() { $(this).attr('aria-pressed', String($(this).hasClass('on'))); });
  row.find('.pick-date').attr('aria-label', other ? 'Due ' + dayName(values.due) + ', pick another date' : 'Pick a date');
  if (taskPage.shown() && $.contains(document, row[0]) && (taskPage.on(row) || row.hasClass('subtask'))) taskPage.refresh();
}
var metas = 0;

function subtaskRows(todo) {
  var id = todo[0] && taskKey(todo[0]);
  return todo.closest('ul').find('.todo').filter(function() { return id && this.parentTask === id; }).parent();
}

// A completed task whose subtasks are still open: deleting or moving it could take
// them too. Says so, unless quiet.
function hasOpenSubtasks(todo, doing, quiet) {
  var id = todo.attr('id');
  if (!todo.closest('.done-list').length) return false;
  if (!todo[0].card.find('.claire .todo').filter(function() { return id && this.parentTask === id; }).length) return false;
  if (!quiet) showMessage('That task still has open subtasks, so it can\u2019t be ' + (doing || 'removed') + '.', null, null, 4000);
  return true;
}

// ---- Saving. State lives on the .todo element, not in .data():
//   saved    what Google has          saving   a save is in progress
//   deleted  hidden, can be undone    gone     no longer undoable

function current(todo) {
  var row = todo.parent();
  var due = row.find('.due')[0], deadline = row.find('.deadline')[0];
  return {
    title: todo.val(),
    notes: row.find('.notes').val(),
    due: due.validity.valid ? due.value : todo[0].saved.due, // ignore half-typed dates
    deadline: deadline.validity.valid ? deadline.value : todo[0].saved.deadline
  };
}

// ---- A task's own reminder time: Google's API has no time for a task, so Tab & Tick's
// server keeps one, to remind you then on the day it's due, in place of the time for
// all tasks, or on a day before. Only where the account has a session there (the website
// and the phone apps).

var taskTimes = {}, timesKnown = false; // minutes after midnight by task id; and whether the server's said
var taskDays = {}; // by task id, how many days before its date, for those reminded of on a day before it

// The days its reminder can be on, as days before its date (…_remind_days_before.sql): on
// a day before, it's still reminded of on its day with the rest, at the time for all tasks
var REMIND_DAYS = [0, 1, 2, 7];

function remindDayName(days) {
  return days === 0 ? 'On the day' : days === 1 ? 'The day before' : days === 7 ? 'A week before' : days + ' days before';
}

function timeName(minute) {
  return new Date(2000, 0, 1, Math.floor(minute / 60), minute % 60).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function loadTaskTimes() {
  if (!shared.inCloud()) return;
  var started = session;
  shared.taskTimes(function(times, days) {
    if (started !== session) return;
    taskTimes = times;
    taskDays = days || {};
    timesKnown = true;
    $('#cards ul.list li').each(function() { renderMeta($(this)); });
  });
}

// Sets it (minutes after midnight), or takes it off (null); days: how many days before its
// date (0 on the day), or left out to keep it as it is. Shown at once, and put back if the
// server can't keep it.
function setTaskTime(todo, minute, days) {
  var el = todo[0], id = el.id, was = taskTimes[id], wasDays = taskDays[id] || 0, row = todo.parent();
  var now = minute === null ? 0 : days === undefined ? wasDays : days;
  if (!id || (was === (minute === null ? undefined : minute) && now === wasDays) || cantChange(el.card, minute === null)) return;
  if (minute === null) delete taskTimes[id];
  else taskTimes[id] = minute;
  if (now) taskDays[id] = now;
  else delete taskDays[id];
  renderMeta(row);
  shared.setTaskTime(el.card[0].list, id, minute, null, function(status) {
    if (was === undefined) delete taskTimes[id];
    else taskTimes[id] = was;
    if (wasDays) taskDays[id] = wasDays;
    else delete taskDays[id];
    if ($.contains(document, el)) renderMeta(todo.parent());
    showFailure('Could not save the reminder time.', status);
  }, minute === null || days === undefined ? undefined : days);
}

// A deadline as Google has it, { date: { year, month, day } }, as a day (2026-12-24, or ''); and back
function deadlineDay(deadline) {
  var d = deadline && deadline.date;
  if (!d || !d.year || !d.month || !d.day) return '';
  return ('000' + d.year).slice(-4) + '-' + ('0' + d.month).slice(-2) + '-' + ('0' + d.day).slice(-2);
}

function deadlineOf(day) {
  var d = String(day || '').split('-');
  return d.length === 3 ? { date: { year: +d[0], month: +d[1], day: +d[2] } } : null;
}

function changes(todo) {
  var now = current(todo), saved = todo[0].saved, body = {};
  if (now.title !== saved.title) body.title = now.title;
  if (now.notes !== saved.notes) body.notes = now.notes;
  if (now.due !== saved.due) body.due = now.due ? now.due + 'T00:00:00.000Z' : null;
  if (now.deadline !== (saved.deadline || '')) body.deadline = deadlineOf(now.deadline); // null clears it
  return body;
}

function isUnsaved(todo) {
  if (!todo[0] || todo[0].deleted) return false;
  if (!todo.attr('id') && !todo.val()) return false;
  return !$.isEmptyObject(changes(todo));
}

// The nearest row above with the same parent that matches, as an element.
function siblingAbove(todo, matches) {
  var parent = todo[0].parentTask;
  return todo.parent().prevAll().children('.todo').filter(function() {
    return this.parentTask === parent && matches(this);
  }).first()[0];
}

// Where to create or move a task: after the sibling above it, or first. Google
// hides ticked ones, and refuses one that it doesn't have under the same parent
// yet, as it is still waiting to be moved there.
function placement(todo) {
  var parent = todo[0].parentTask;
  var above = siblingAbove(todo, function(el) { return el.id && !$(el).hasClass('checked') && el.googleParent === parent; });
  var query = [];
  if (above) query.push('previous=' + encodeURIComponent(above.id));
  if (parent) query.push('parent=' + encodeURIComponent(parent));
  return query.length ? '?' + query.join('&') : '';
}

// A new row waits for a new row above it, so that they are created in order.
function mustWait(todo) {
  var above = siblingAbove(todo, function(el) { return el.id || isUnsaved($(el)); });
  if (!above || above.id || above.failed) return false;
  saveTask($(above));
  return true;
}

// Save what changed in a row, creating the task the first time.
function saveTask(todo) {
  var el = todo[0];
  if (!el) return;
  clearTimeout(el.timer);
  var id = todo.attr('id');
  if (!id && !el.saving && !todo.val()) waiting.saved(todo); // emptied before it was made
  if (el.saving || !isUnsaved(todo)) return;
  if (viewOnly(el.card)) { // changed just as you were made a viewer: put back
    if (!id) {
      todo.parent().remove();
      refreshRows();
    } else setValues(todo, el.saved);
    return cantChange(el.card);
  }
  if (!id && mustWait(todo)) return saveSoon(todo);
  // A new task goes after the one above it at Google, so wait for moves among the
  // tasks around it to land first: one moved there a moment ago may not be there yet.
  // (Only those: a move waiting for this task to be made must not hold it up.)
  if (!id && moves.some(function(other) {
    var o = other[0];
    return o !== el && o.parentTask === el.parentTask && o.card && el.card && o.card[0] === el.card[0];
  })) return saveSoon(todo);
  if (!id && isLocal(el.parentTask)) { // its parent is still being made
    var parent = byKey(el.parentTask);
    if (parent.length) {
      saveFirst(parent);
      return saveSoon(todo);
    }
    el.parentTask = undefined; // it went
    todo.parent().removeClass('subtask');
  }
  var sent = current(todo), body = changes(todo);
  el.saving = true;
  el.sending = sent;
  if (!id) waiting.newTask(todo, sent);
  api(todo, id ? 'PATCH' : 'POST', id ? '/' + id : placement(todo), body, function(result) {
    el.saving = el.failed = false;
    el.saved = sent;
    if (!id) {
      waiting.saved(todo);
      nowMade(todo, result);
    }
    if (body.due === null && result && result.due) keptDate(todo, result.due.slice(0, 10));
    saveTask(todo); // it may have changed while saving
  }, function(status) {
    el.saving = false;
    // Google takes no deadline for a repeating task, and the API can't say which those are.
    // So it's taken off again, and the rest is saved.
    if (status === 400 && body.deadline && current(todo).deadline === sent.deadline) {
      todo.parent().find('.deadline').val(el.saved.deadline || '');
      renderMeta(todo.parent());
      showMessage('Google Tasks wouldn\u2019t take that deadline. A repeating task can\u2019t have one.', null, null, 8000);
      return saveTask(todo);
    }
    el.failed = true;
    if (!status && !id && !shared.isCloud(el.card[0].list)) return retrySoon(); // made once there's a connection
    if (!id && status !== 401) waiting.saved(todo); // (logged in again, it's made)
    if (!el.gone) showFailure('Could not save your changes.', status, saveAll);
  });
}

// Google says yes to clearing a repeating task's date, but keeps it: a repeat needs one.
// So it's put back, unless another date has been chosen since, and why is said.
function keptDate(todo, day) {
  todo[0].saved.due = day;
  var due = todo.parent().find('.due');
  if (!due.val()) {
    due.val(day);
    renderMeta(todo.parent());
  }
  var text = '“' + (todo.val() || 'This task') + '” repeats, so Google Tasks keeps its date. To clear it, stop it repeating there.';
  if (undoShown || ($('#message').is(':visible') && $('#message button').is(':visible'))) announce(text); // not over Undo, Retry or Log in
  else showMessage(text, null, null, 8000);
}

// Save a new task that others are waiting for. If it couldn't be, that's for Retry: asking
// again and again could make it many times, as Google may have made it and not said.
function saveFirst(todo) {
  if (!todo[0].failed) saveTask(todo);
}

// Google has made a new task: what was waiting for that.
function nowMade(todo, result) {
  var el = todo[0];
  todo.attr('id', result.id);
  el.googleParent = result.parent;
  if (el.forYou) { // made in Assigned to me: see madeForYou
    el.forYou = false;
    forYou[result.id] = { el: el, list: el.card[0].list };
    giveToYou(result.id, 0, session);
  }
  $('ul.list .todo').each(function() { if (this.parentTask === el.localId) this.parentTask = result.id; });
  if (el.gone) return deleteTask(todo);
  if (el.pendingTime !== undefined) { // typed with its date: see takeDate
    var minute = el.pendingTime;
    delete el.pendingTime;
    if (current(todo).due) setTaskTime(todo, minute);
  }
  if ($('body').hasClass('today-view')) showAssigned(); // made there: in its place, once it's left (see todayPage)
  if (el.parentTask !== result.parent) moveTask(todo); // indented or moved out while being made
  var box = todo.siblings('input[type=checkbox]');
  if (box.prop('checked')) setCompleted(box);
}

// Save shortly after typing stops, so closing the tab loses nothing. Not a phone's panel's
// field, while its task is only there: that's saved once it's left (see splitInPanel).
function saveSoon(todo) {
  var el = todo[0];
  if (!el) return;
  clearTimeout(el.timer);
  el.timer = setTimeout(function() { if (!taskPage.writing(el)) saveTask(todo); }, 800);
}

function saveAll() {
  $('.todo').each(function() { saveTask($(this)); });
}

// ---- Cmd+Z. Each entry has run(), and can() to say whether it still makes sense.

var undoStack = [];
var typed = false;   // typing since the last entry, which the browser undoes itself
var undoing = false; // so that undoing isn't itself added

function canUndo(can, run) {
  if (undoing) return;
  typed = false;
  undoStack.push({ can: can, run: run });
  if (undoStack.length > 100) undoStack.shift();
}

// Make whatever fn adds to the undo list one entry, which undoes it last first.
function asOneUndo(fn) {
  var start = undoStack.length;
  fn();
  var entries = undoStack.splice(start);
  if (!entries.length) return;
  canUndo(function() {
    return entries.some(function(entry) { return entry.can(); });
  }, function() {
    entries.slice().reverse().forEach(function(entry) { if (entry.can()) entry.run(); });
  });
}

// Do something without adding it to the undo list, as part of something that is.
function withoutUndo(fn) {
  var was = undoing;
  undoing = true;
  try {
    fn();
  } finally {
    undoing = was;
  }
}

// Undo the latest thing that can be. Returns whether anything was.
function undoLast() {
  while (undoStack.length) {
    var entry = undoStack.pop();
    if (!entry.can()) continue;
    undoing = true;
    if ($('#message button').text() === 'Undo') hideMessage();
    try {
      entry.run();
      showUndo(); // for any deletes still waiting
    } finally {
      undoing = false;
    }
    return true;
  }
  return false;
}

// The row on screen for a task, as refreshing the list makes new ones.
function live(todo) {
  var el = todo && todo[0];
  if (!el || el.gone) return $();
  if ($.contains(document, el)) return todo;
  return el.id && !el.deleted ? $('ul.list .todo').filter(function() { return this.id === el.id; }) : $();
}

function undoTick(todos, done) {
  var boxes = $.map(todos, function(todo) { return live(todo).siblings('input[type=checkbox]').get(); });
  if (!boxes.length) return;
  $(boxes[0]).prop('checked', done);
  setCompleted($(boxes[0]), function() { // then its subtasks, which come back with it
    $.each(boxes.slice(1), function(i, box) {
      $(box).prop('checked', done);
      setCompleted($(box), function() { reload($(box).siblings('.todo')[0].card); }, true);
    });
  }, true);
}

// ---- Deleting and joining, with undo

var removals = []; // rows hidden but not yet deleted from Google, oldest first

// Hide tasks and their subtasks now, and delete them in a few seconds, unless undone.
function removeRow(todo, message, onUndo) {
  var rows = todo.parent();
  todo.each(function() { rows = rows.add(subtaskRows($(this))); });
  var subtasks = rows.length - 1;
  var removal = { todos: rows.children('.todo'), list: todo.first().parent().parent(), onUndo: onUndo };
  rows.each(function() { // where each goes back, as they needn't be next to each other
    this.wasAfter = this.previousElementSibling;
    this.wasBefore = $(this).nextAll('li').not(rows)[0];
  });
  removal.text = message || (todo.length > 1 ? rows.length + ' tasks deleted.'
    : 'Task ' + (subtasks ? 'and ' + subtasks + ' subtask' + (subtasks > 1 ? 's ' : ' ') : '') + 'deleted.');
  var from = [];
  rows.children('.todo').each(function() { if (this.assigned && $.inArray(this.assigned, from) < 0) from.push(this.assigned); });
  if (from.length) removal.text = removal.text.replace(/\.$/, ', in ' + (from.length > 1 ? 'Google Docs and Chat' : from[0]) + ' too.');
  removal.todos.each(function() {
    clearTimeout(this.timer);
    this.deleted = true; // before detaching, which fires focusout
  });
  rows.removeClass('selected').detach();
  removals.push(removal);
  removal.timer = setTimeout(function() { finishRemoval(removal); }, 7000);
  lookBefore(removal);
  canUndo(function() { return removals[removals.length - 1] === removal; }, undoRemoval);
  showUndo();
  refreshRows();
}

function showUndo() {
  var last = removals[removals.length - 1];
  var more = removals.length > 1 ? ' ' + removals.length + ' changes can be undone.' : '';
  if (!last) return;
  showMessage(last.text + more, 'Undo', undoRemoval);
  undoShown = true;
}

// Undo the latest removal. Earlier ones can be undone after it.
function undoRemoval() {
  var r = removals.pop();
  if (!r) return;
  clearTimeout(r.timer);
  putBack(r, r.todos);
  if (r.onUndo) r.onUndo();
  r.todos.each(function() { saveTask($(this)); });
  showUndo();
}

function putBack(r, todos) {
  todos.each(function() { this.deleted = this.gone = false; });
  todos.each(function() { // in order, so a row's neighbour above is back before it
    var row = this.parentNode;
    if (row.wasAfter && $.contains(r.list[0], row.wasAfter)) $(row.wasAfter).after(row);
    else if (row.wasBefore && $.contains(r.list[0], row.wasBefore)) $(row.wasBefore).before(row);
    else r.list.append(row);
  });
  if (r.list.is('.done-list')) sortDone(r.todos[0].card);
  else refreshRows();
}

function finishRemoval(r) {
  removals.splice($.inArray(r, removals), 1);
  clearTimeout(r.timer);
  if (undoShown) { // leave any other message up
    hideMessage();
    showUndo();
  }
  var left = r.todos.filter(function() { return this.id; }).length;
  $(r.todos.get().reverse()).each(function() { // subtasks before their parent
    this.gone = true;
    deleteTask($(this), r, function() { if (!--left) endRepeats(r); });
  });
  if (r.list.is('.done-list')) countDone(r.todos[0].card);
}

// after(): once Google has answered, either way.
function deleteTask(todo, removal, after) {
  var id = todo.attr('id');
  if (!id) return waiting.saved(todo); // never saved, or saveTask deletes it once it has an id
  api(todo, 'DELETE', '/' + id, null, after, function(status) {
    if (after) after();
    if (status === 404) return; // already deleted
    if (removal) putBack(removal, todo);
    showFailure('Could not delete that task.', status);
  });
}

// ---- Repeating tasks. Google's API doesn't say that a task repeats, and deleting one
// there deletes only that one: Google adds the next at once, as a new task. Google's own
// Delete takes all of them, past and future, and so does deleting a list that holds one.
// So when dated tasks are deleted, their list is looked at before and after: a new task
// with the same title and a later date is the next of one, and goes into a list of its
// own, which is then deleted. Not in a shared list, where the server keeps the tasks.

// While it can still be undone: what's open in the list, to tell the next of a repeating
// task from one that was there already.
function lookBefore(removal) {
  var card = removal.todos[0].card;
  if (!card || shared.isShared(card[0].list) || !removal.todos.is(function() { return this.id && this.saved.due; })) return;
  fetchAll(card[0].list, 'showCompleted=false&fields=items(id),nextPageToken', function(tasks) {
    removal.before = $.map(tasks, function(task) { return task.id; });
  });
}

// Once its tasks are deleted.
function endRepeats(r) {
  var card = r.todos[0].card, before = r.before;
  if (!before || !$.contains(document, card[0])) return;
  var list = card[0].list, dated = r.todos.filter(function() { return this.id && this.saved.due; }).get();
  fetchAll(list, 'showCompleted=false&fields=items(id,title,due),nextPageToken', function(tasks) {
    var shown = card.find('.claire .todo').not('.checked').map(function() { return this.value; }).get(); // yours, maybe just made
    var next = $.grep(tasks, function(task) {
      return $.inArray(task.id, before) < 0 && $.inArray(task.title, shown) < 0 && task.due && dated.some(function(el) {
        return el.saved.title === task.title && task.due.slice(0, 10) > el.saved.due;
      });
    });
    (function end(i) {
      if (i === next.length) return next.length && ended(card, next);
      endSeries(list, next[i], function() { end(i + 1); }, function(status) {
        reload(card); // the next one is there to see
        showFailure('“' + next[i].title + '” repeats, and Google added the next one, which couldn’t be deleted.', status);
      });
    })(0);
  });
}

function endSeries(list, task, done, failed) {
  send('POST', 'users/@me/lists', { title: 'Deleting a repeating task' }, function(temp) {
    var path = 'users/@me/lists/' + encodeURIComponent(temp.id);
    send('POST', 'lists/' + encodeURIComponent(list) + '/tasks/' + encodeURIComponent(task.id) + '/move?destinationTasklist=' + encodeURIComponent(temp.id), null, function() {
      send('DELETE', path, null, done, failed);
    }, function(status) {
      send('DELETE', path); // empty
      failed(status);
    });
  }, failed);
}

// Said, and gone from the screen: those that were ticked went too.
function ended(card, next) {
  var text = next.length > 1 ? next.length + ' tasks repeat, so all of them are deleted, past and future.'
    : '“' + next[0].title + '” repeats, so all of it is deleted, past and future.';
  if (undoShown || ($('#message').is(':visible') && $('#message button').is(':visible'))) announce(text); // not over Undo, Retry or Log in
  else showMessage(text, null, null, 6000);
  reload(card);
  fetchAll(card[0].list, 'showCompleted=true&showHidden=true&fields=items(id),nextPageToken', function(tasks) {
    var have = {};
    $.each(tasks, function(i, task) { have[task.id] = true; });
    card.find('.done-list .todo').filter(function() { return this.id && !have[this.id]; }).parent().remove();
    card[0].doneWaiting = $.grep(card[0].doneWaiting, function(task) { return have[task.id]; });
    countDone(card);
    refreshRows();
  });
}

// Join a row's text, notes and date onto the one before it, and remove it. Its
// subtasks go to the joined task, or to that task's parent if it is a subtask, as
// Google has one level.
function mergeRows(target, source) {
  if (cantChange(source[0].card) || hasOpenSubtasks(source)) return;
  var subtasks = subtaskRows(source);
  if (subtasks.children('.todo.checked').length) { // Google won't move a completed task under another
    showMessage('That task has completed subtasks, so it can\u2019t be joined.', null, null, 4000);
    return;
  }
  var before = current(target), from = current(source), key = taskKey(source[0]);
  // One assigned in Docs or Chat would be deleted there; under one, or its notes on one from a doc, Google won't have
  if (source[0].assigned || (target[0].assigned && (subtasks.length || (from.notes && target.parent().hasClass('no-notes'))))) {
    showMessage('Tasks assigned to you in Google Docs or Chat can\u2019t be joined.', null, null, 4000);
    return;
  }
  var parent = target.parent().hasClass('subtask') ? target[0].parentTask : taskKey(target[0]);
  var todos = subtasks.children('.todo');
  function adopt(todos, parent) { // where they are, so the undo list only has the join
    withoutUndo(function() {
      todos.each(function() { place($(this), $(this).parent().next(), parent); });
    });
  }
  adopt(todos, parent);
  function giveBack() {
    adopt($($.map(todos.get(), function(el) { return live($(el)).get(); })), key);
  }
  if (!from.title) return removeBlank(source, target, before.title.length, giveBack); // its notes and date go with it
  setValues(target, {
    title: before.title + from.title,
    notes: before.notes + (before.notes && from.notes ? '\n' : '') + from.notes,
    due: before.due || from.due,
    deadline: before.deadline || from.deadline
  });
  source[0].deleted = true; // moving focus mustn't save it first
  target.setCursorPosition(before.title.length);
  saveTask(target);
  removeRow(source, 'Tasks joined.', function() {
    setValues(target, before);
    saveTask(target);
    giveBack();
  });
}

// Delete a row with no title, and any notes or date. Undo brings back the title it
// had, and then calls onUndo.
function removeBlank(todo, next, caret, onUndo) {
  var el = todo[0];
  if (cantChange(el.card) || hasOpenSubtasks(todo)) return;
  var values = current(todo);
  if (!todo.attr('id') && !el.saving && !values.notes && !values.due && !values.deadline) { // nothing to undo
    todo.parent().remove();
    refreshRows();
  } else {
    var title = el.lastTitle || '';
    removeRow(todo, null, function() {
      setValues(todo, $.extend(current(todo), { title: title }));
      if (onUndo) onUndo();
    });
  }
  next.setCursorPosition(caret);
}

function setValues(todo, values) {
  var row = todo.parent();
  todo.val(values.title);
  row.find('.notes').val(values.notes);
  row.find('.due').val(values.due);
  row.find('.deadline').val(values.deadline || '');
  renderMeta(row);
  autosize(todo);
}

// ---- Moving. Rows are put in place first, then Google is told one move at a time,
// each to where the row is by then. A task's googleParent is its parent at Google.

var moves = [];

function moveTask(todo) {
  moves.push(todo);
  if (moves.length === 1) nextMove();
}

function nextMove() {
  var todo = moves[0];
  if (!todo) return;
  var id = todo.attr('id'), parent = todo[0].parentTask;
  if (isLocal(parent) && byKey(parent).length) { // wait for its new parent to be made
    saveFirst(byKey(parent));
    return setTimeout(nextMove, 250);
  }
  // A new parent must be at the top level at Google first
  var first = parent && $.grep(moves, function(other) { return other.attr('id') === parent && other[0].googleParent; })[0];
  if (first) {
    moves.splice($.inArray(first, moves), 1);
    moves.unshift(first);
    return nextMove();
  }
  function done() {
    moves.shift();
    nextMove();
  }
  if (!id || todo[0].deleted) return done(); // a new task is created in its place
  var list = todo[0].card[0].list, to = placement(todo), waits = !shared.isCloud(list);
  if (waits) waiting.add(list, id, undefined, to); // until Google has it (see waiting)
  api(todo, 'POST', '/' + id + '/move' + to, null, function() {
    if (waits) waiting.heard(list, id);
    todo[0].googleParent = parent;
    done();
  }, function(status) {
    if (waits) waiting.heard(list, id);
    if (waits && !status) { // as though Google had it
      retrySoon();
      todo[0].googleParent = parent;
      return done();
    }
    if (waits) waiting.saw('POST', 'lists/' + encodeURIComponent(list) + '/tasks/' + id + '/move' + to); // Google said no
    moves = [];
    showFailure('Could not move that task.', status);
    reload(todo[0].card); // back to how Google has it
  });
}

// Put a row, with its subtasks, before another row (or last) under a parent (or none).
function place(todo, before, parent) {
  var rows = todo.parent().add(subtaskRows(todo));
  var was = { above: todo.parent().prev()[0], parent: todo[0].parentTask };
  var above = todo.parent().prev().children('.todo'), below = rows.last().next().children('.todo');
  if (before && before.length) before.before(rows);
  else todo[0].card.find('.claire').append(rows);
  todo[0].parentTask = parent;
  todo.parent().toggleClass('subtask', !!parent);
  renderMeta(todo.parent()); // "Task" or "Subtask"
  refreshRows();
  if (was.above === todo.parent().prev()[0] && was.parent === parent) return;
  moveTask(todo);
  canUndo(function() { return live(todo).closest('.claire').length; }, function() {
    var back = live(above).closest('.claire li'), next = live(below).closest('.claire li');
    var row = live(todo);
    place(row, next.length ? next : back.length ? back.nextAll('li').not(row.parent().add(subtaskRows(row))).first() : above.length ? $() : row[0].card.find('.claire li').first(), was.parent);
    row.focus();
  });
}

// The rows of a top-level task and its subtasks, in order.
function family(row) {
  return row.add(row.nextUntil('li:not(.subtask)'));
}

// Google only lets a completed task move to the top level, with no place in it, so
// moving one out of its family puts it among the completed tasks.
function moveOutTicked(todo) {
  var row = todo.parent(), el = todo[0], parent = el.parentTask, list = row.parent();
  if (!parent || !el.id) return false;
  el.parentTask = undefined;
  row.removeClass('selected');
  var card = el.card;
  card.find('.done-list').append(row);
  sortDone(card);
  showMessage('Moved to Completed.', null, null, 4000);
  api(todo, 'POST', '/' + el.id + '/move', null, function() { el.googleParent = undefined; }, function(status) {
    el.parentTask = parent;
    if (list.is('.claire') && openParent(todo).length) placeSubtask(todo);
    sortDone(card);
    showFailure('Could not move that task.', status);
  });
  return true;
}

// Reordering needs My order, as in Google Tasks: says so if the list is sorted.
function sortedHere(todo) {
  var card = todo[0].card, how = card && sortOf(card);
  if (how) showMessage('This list is sorted by ' + how + '. To reorder tasks, sort it by My order.', null, null, 5000);
  return !!how;
}

function moveRow(todo, how) {
  var row = todo.parent();
  if (cantChange(todo[0].card)) return true;
  if (searchWords().length && how !== 'subtask') { // the tasks it would move past may be hidden
    showMessage('Clear the search to move or indent tasks.', null, null, 4000);
    return true;
  }
  if ($('body').hasClass('assigned-view') && how !== 'subtask') { // so may they in Assigned to me, and Today
    showMessage('Leave ' + viewName() + ' to move or indent tasks.', null, null, 4000);
    return true;
  }
  if (/^(top|up|down)$/.test(how) && sortedHere(todo)) return true;
  if (how === 'outdent' && todo.hasClass('checked') && row.hasClass('subtask')) return moveOutTicked(todo);
  if (!row.parent().is('.claire') || todo.hasClass('checked')) return;
  var sub = row.hasClass('subtask');
  var caret = document.activeElement === todo[0] ? [todo[0].selectionStart, todo[0].selectionEnd] : null;
  var titleWas = todo[0].titleWas, other, above, moved = false;
  if (how === 'subtask') return addSubtask(todo);
  if (how === 'top') {
    other = sub ? row.prevUntil('li:not(.subtask)').last() : row.siblings().first();
    if (other.length && other.index() < row.index()) place(todo, other, todo[0].parentTask);
  } else if (how === 'up') {
    other = sub ? row.prev('.subtask') : row.prevAll('li:not(.subtask)').first();
    if (other.length) place(todo, other, todo[0].parentTask);
  } else if (how === 'down') {
    other = sub ? row.next('.subtask') : family(row).last().next();
    if (other.length) place(todo, (sub ? other : family(other).last()).next(), todo[0].parentTask);
  } else if (how === 'indent' && !sub) {
    above = row.prev().children('.todo');
    if (!above.length) return;
    var parent = row.prev().hasClass('subtask') ? above[0].parentTask : taskKey(above[0]);
    if (!parent) return;
    // Google has one level, so its own subtasks become the new parent's, where they are
    var own = family(row).not(row);
    if (cantNest(todo, parent)) return true;
    if (own.children('.todo.checked').length) { // Google won't move a completed task under another
      showMessage('That task has completed subtasks, so it can\u2019t become one.', null, null, 4000);
      return true; // dealt with: don't move focus as well
    }
    asOneUndo(function() { // its subtasks first: Google won't put a task that has some under another
      own.each(function() { place($(this).children('.todo'), $(this).next(), parent); });
      place(todo, row.next(), parent);
    });
    moved = true;
  } else if (how === 'outdent' && sub) {
    // It stays where it is, and the subtasks below it become its own
    var below = row.nextUntil('li:not(.subtask)'), open = below.filter(function() { return !$(this).children('.todo').hasClass('checked'); });
    asOneUndo(function() {
      row.before(below.not(open)); // Google won't put a completed task under another, so those stay
      place(todo, row.next(), undefined);
      open.each(function() { place($(this).children('.todo'), $(this).next(), taskKey(todo[0])); });
    });
    moved = true;
  }
  if (caret) {
    todo.setCursorPosition(caret[0], caret[1]);
    todo[0].titleWas = titleWas; // you haven't left it
  }
  return moved;
}

function addSubtask(todo) {
  var id = taskKey(todo[0]);
  if (todo.parent().hasClass('subtask') || cantChange(todo[0].card)) return; // Google only has one level
  if (cantNest($(), id)) return;
  var row = taskRow({ parent: id }, todo[0].card);
  family(todo.parent()).last().after(row);
  madeForYou(row.children('.todo'));
  refreshRows();
  row.children('.todo').focus();
}

// The same from the task's page on a phone (see taskpage.js), with the subtask's title
function addSubtaskCalled(todo, title) {
  var id = taskKey(todo[0]);
  if (todo.parent().hasClass('subtask') || cantNest($(), id) || cantChange(todo[0].card)) return;
  var row = taskRow({ parent: id }, todo[0].card), added = row.children('.todo').val(title);
  family(todo.parent()).last().after(row);
  takeDate(added); // "Pay rent fri"
  madeForYou(added);
  renderMeta(row);
  refreshRows();
  saveTask(added);
}

// Move tasks to another list, under the given task there or at the top. Several go
// one at a time, the last first, so that they keep their order.
function moveToList(todos, id, previous) {
  var from = todos[0].card, to = cardFor(id);
  if (id === from[0].list || cantChange(from) || cantChange(id)) return;
  // A task's subtasks go with it, as in Google Tasks, so they aren't moved on their own too
  var picked = todos.map(function() { return this.id; }).get();
  todos = todos.filter(function() { return !this.parentTask || picked.indexOf(this.parentTask) < 0; });
  var several = todos.length > 1;
  var kidRows = todos.map(function() { return [subtaskRows($(this)).get()]; }).get(); // each one's, in order
  if ((shared.isShared(id) || shared.isShared(from[0].list)) && todos.filter(function() { return this.assigned; }).length) { // it'd be copied, and deleted where it was assigned
    return showMessage('Tasks assigned to you in Google Docs or Chat can\u2019t go in a shared list.', null, null, 5000);
  }
  var unmade = todos.add($($.map(kidRows, function(r) { return r; })).children('.todo')).filter(function() { return !this.id; });
  if (unmade.length) return showMessage(unmade.val() ? 'Still saving that task. Try again in a moment.' : 'Give that task a title first.', null, null, 4000);

  // Moves a task and its subtasks to the other list: done({ id, kids }) with their ids there.
  // Google moves a task between its own lists; to or from a shared list on the server,
  // it's copied and then deleted. So is a completed one to or from any shared list: the
  // sync sees those come and go, but not a completed one that Google moved.
  // Between your Google lists without a connection, it's moved here, and waits to be moved
  // there (see waiting).
  var ticked = todos.first().closest('ul').is('.done-list'), offline = false, els = {};
  todos.add($($.map(kidRows, function(r) { return r; })).children('.todo')).each(function() { els[this.id] = this; });
  function asItIs(id) { // a task, to show in the other list until Google has moved it
    var el = document.getElementById(id) || els[id];
    if (!el) return null;
    var values = current($(el)), done = $(el).hasClass('checked');
    return { title: values.title, notes: values.notes || undefined, due: values.due ? values.due + 'T00:00:00.000Z' : undefined,
      deadline: deadlineOf(values.deadline) || undefined, status: done ? 'completed' : 'needsAction', completed: done ? new Date(el.completedAt || Date.now()).toISOString() : undefined };
  }
  function call(source, what, kids, target, after, done, failed) {
    var copying = shared.isCloud(source) || shared.isCloud(target) || (ticked && (shared.isShared(source) || shared.isShared(target)));
    var base = 'lists/' + encodeURIComponent(source) + '/tasks/';
    function moveOne(taskId, parent, prev, ok, bad) {
      if (copying) return shared.move(source, taskId, target, prev, ok, bad);
      var to = '?destinationTasklist=' + encodeURIComponent(target) + (parent ? '&parent=' + encodeURIComponent(parent) : '') + (prev ? '&previous=' + encodeURIComponent(prev) : '');
      waiting.add(source, taskId, undefined, to, asItIs(taskId)); // until Google has it
      send('POST', base + encodeURIComponent(taskId) + '/move' + to, null, function(result) {
        waiting.heard(source, taskId);
        ok(result);
      }, function(status) {
        waiting.heard(source, taskId);
        if (!status) { // as though Google had it
          offline = true;
          retrySoon();
          return ok({ id: taskId });
        }
        waiting.saw('POST', base + encodeURIComponent(taskId) + '/move' + to); // Google said no
        bad(status);
      });
    }
    function moveKids(top, i, prev, made) { // between Google lists: each under its parent there
      if (i >= kids.length) return done({ id: top, kids: made });
      moveOne(kids[i], top, prev, function(result) {
        var kid = (result && result.id) || kids[i];
        moveKids(top, i + 1, kid, made.concat(kid));
      }, function(status) {
        if (status === 404) return moveKids(top, i + 1, kids[i], made.concat(kids[i])); // Google took it with its parent
        failed(status);
      });
    }
    function copyKids(top, bodies, i, made, ok, bad) { // made under the copy
      if (i >= bodies.length) return ok(made);
      send('POST', 'lists/' + encodeURIComponent(target) + '/tasks?parent=' + encodeURIComponent(top) + (i ? '&previous=' + encodeURIComponent(made[i - 1]) : ''), bodies[i], function(result) {
        copyKids(top, bodies, i + 1, made.concat(result.id), ok, bad);
      }, bad);
    }
    if (!kids.length || !copying) {
      return moveOne(what, null, after, function(result) { moveKids((result && result.id) || what, 0, null, []); }, failed);
    }
    // The subtasks are copied before their parent's deleted from this list, as that deletes them too
    var bodies = [], made = [];
    (function read(i) {
      if (i >= kids.length) return shared.move(source, what, target, after, function(result) {
        $.each(kids, function(j, kid) { send('DELETE', base + encodeURIComponent(kid), null); }); // gone already with their parent, usually
        done({ id: result.id, kids: made });
      }, failed, function(copy, ok, bad) {
        copyKids(copy.id, bodies, 0, [], function(ids) { made = ids; ok(); }, bad);
      });
      send('GET', base + encodeURIComponent(kids[i]), null, function(task) {
        var body = { title: task.title || '', notes: task.notes || null, due: task.due || null, status: task.status };
        if (task.deadline) body.deadline = task.deadline;
        if (task.status === 'completed' && task.completed) body.completed = task.completed;
        bodies.push(body);
        read(i + 1);
      }, failed);
    })(0);
  }

  settle('Move anyway', function() {
    var families = todos.map(function(i) { return [[this.parentNode].concat(kidRows[i])]; }).get(); // each row, then its subtasks'
    var rows = $($.map(families, function(f) { return f; })), after = rows.last().next(), home = rows.first().parent();
    // Completed ones go from Completed to Completed, still done, so the other list's
    // count of open tasks stays as it was
    var done = home.is('.done-list');
    var values = done ? todos.map(function(i) { return [{ task: doneValues($(this)), kids: $(kidRows[i]).children('.todo').map(function() { return doneValues($(this)); }).get() }]; }).get() : [];
    var was = siblingAbove(todos.first(), function(el) { return el.id && !$(el).hasClass('checked'); });
    var list = findList(id), name = (list || {}).title, moved = [];
    function count(by) {
      if (!done && list && !to.length && typeof list.count === 'number') list.count += by;
    }
    rows.children('.todo').each(function() { this.deleted = true; }); // on their way
    rows.removeClass('selected').detach();
    if (done) countMovedDone(from, rows.children('.todo').map(function() { return this.id; }).get(), false);
    refreshRows();
    function step(i) {
      if (i < 0) return arrived();
      var el = todos[i], kids = $(kidRows[i]).children('.todo');
      call(from[0].list, el.id, kids.map(function() { return this.id; }).get(), id, previous, function(result) {
        el.gone = true;
        kids.each(function() { this.gone = true; });
        moved.unshift(result);
        count(1);
        step(i - 1);
      }, function(status) {
        var left = $($.map(families.slice(0, i + 1), function(f) { return f; })); // not moved
        left.children('.todo').each(function() { this.deleted = false; });
        if (after.length && $.contains(document, after[0])) after.before(left);
        else home.append(left);
        if (done) {
          left.children('.todo').each(function() { settledDone(from, this.id, false); }); // counted again
          sortDone(from);
        }
        refreshRows();
        if (list) showCount(list);
        if (to.length) reload(to);
        reload(from);
        showFailure('Could not move ' + (several ? 'those tasks.' : 'that task.'), status);
      });
    }
    function again(card) { // as Google has it now, or without a connection, as it'll be
      if (!offline) return reload(card);
      onceSaved(function() {
        var tasks = kept.of(card[0].list);
        if (tasks && card[0].loaded && $.contains(document, card[0]) && !busy()) showTasks(card, waiting.on(card[0].list, tasks, false));
      });
    }
    function arrived() {
      if (list) showCount(list);
      if (to.length) again(to);
      if (done) {
        countDone(from);
        $.each(moved, function(i, result) { arriveDone(to, values[i], result); });
      }
      var used = false;
      function back() { // the last first again, each under the task that was above them
        used = true;
        function stepBack(i) {
          if (i < 0) {
            if (list) showCount(list);
            if (to.length) again(to);
            return again(from);
          }
          call(id, moved[i].id, moved[i].kids, from[0].list, was && was.id, function(result) {
            count(-1);
            if (done) {
              leaveDone(to, moved[i]);
              arriveDone(from, values[i], result);
            }
            stepBack(i - 1);
          }, function(status) {
            showFailure('Could not move ' + (several ? 'them' : 'it') + ' back.', status);
            if (to.length) reload(to);
            reload(from);
          });
        }
        stepBack(moved.length - 1);
      }
      canUndo(function() { return !used; }, back);
      showMessage('Moved ' + (several ? moved.length + ' tasks ' : '') + 'to ' + name + '.', 'Undo', back, 7000);
    }
    step(todos.length - 1);
  });
}

// Last chance as the page closes: requests that outlive it.
var unanswered = 0; // how many of those saving tasks haven't been answered

function flush() {
  if (!signedIn()) return keepLast();
  shared.flush(sendLast);
  if (undoShown) hideMessage();
}

// Not signed in, as when the kept copy shows without a connection: what isn't saved yet
// can't be sent as the page closes, so it waits for one (see waiting).
function keepLast() {
  function keep(el, id, change, move) {
    waiting.add(el.card[0].list, id, change, move);
    waiting.heard(el.card[0].list, id);
  }
  function ours(el) { return el.card && !shared.isCloud(el.card[0].list); }
  $('.todo').each(function() {
    var el = this, todo = $(el), id = todo.attr('id');
    if (!ours(el) || el.saving || !isUnsaved(todo)) return;
    if (id) keep(el, id, changes(todo));
    else waiting.newTask(todo, current(todo));
  });
  $.each(moves, function(i, todo) {
    var el = todo[0], id = todo.attr('id');
    if (i && ours(el) && id && !el.deleted && !isLocal(el.parentTask)) keep(el, id, undefined, placement(todo)); // (the first is on its way)
  });
  $.each(removals, function(i, r) {
    r.todos.each(function() { if (ours(this) && this.id) keep(this, this.id, null); });
  });
}

function sendLast() {
  var started = session, notes = [];
  var headers = { 'Authorization': 'Bearer ' + auth.token(), 'Content-Type': 'application/json' };
  function url(el) { return API + 'lists/' + encodeURIComponent(el.card[0].list) + '/tasks'; }
  function isSharedRow(el) { return el.card && shared.isCloud(el.card[0].list); }
  function keep(el, id, change, move) { // waits, unless it's heard of (see waiting)
    waiting.add(el.card[0].list, id, change, move);
    waiting.heard(el.card[0].list, id);
  }
  // A new task's title at Google, which hasn't been told what's typed since it was sent
  function titleOf(el) { return el.saving ? el.sending.title : el.value; }
  function note(el, more) { // if its task is being made
    var under = byKey(el.parentTask)[0], title = under && $.trim(titleOf(under));
    if (title) notes.push($.extend({ list: el.card[0].list, under: title, when: Date.now(), page: thisPage }, more));
  }
  var queued = moves; // which new tasks in a shared list needn't wait for
  moves = [];
  $('.todo').each(function() {
    var el = this, todo = $(el), id = todo.attr('id'), sent = current(todo);
    if (isSharedRow(el)) return saveTask(todo); // made in the page at once, and saved by shared.flush
    if (!isUnsaved(todo)) return;
    if (!id && isLocal(el.parentTask)) note(el, { title: titleOf(el) });
    if (el.saving && !id) { // being made, so what's changed since can't be sent
      var since = {};
      $.each(sent, function(key, value) { if (value !== el.sending[key]) since[key] = value; });
      if (!$.isEmptyObject(since)) notes.push({ list: el.card[0].list, title: el.sending.title, since: since, when: Date.now(), page: thisPage });
      return;
    }
    clearTimeout(el.timer);
    el.saving = true;
    el.sending = sent;
    if (id) keep(el, id, changes(todo)); // in case it isn't heard
    else waiting.newTask(todo, sent);
    unanswered++;
    // (Under a task that isn't saved yet, it's made on its own, and goes under it later:
    // see rejoin)
    fetch(url(el) + (id ? '/' + id : isLocal(el.parentTask) ? '' : placement(todo)), { method: id ? 'PATCH' : 'POST', headers: headers, keepalive: true, body: JSON.stringify(changes(todo)) })
      .then(function(r) { if (!r.ok) throw r; return r.json(); })
      .then(function(task) { // only heard if you came Back, to the page as it was left
        unanswered--;
        el.saved = sent;
        el.saving = false;
        if (started !== session) return; // or it was for changing account
        if (!id) {
          waiting.saved(todo);
          nowMade(todo, task);
        }
        saveTask(todo);
      }, function() {
        unanswered--;
        el.saving = false;
      });
  });
  moves = $.grep(queued, function(todo, i) { // leaving those that haven't been sent
    var el = todo[0], id = todo.attr('id');
    if (isSharedRow(el)) {
      if (id && !el.deleted && !isLocal(el.parentTask)) api(todo, 'POST', '/' + id + '/move' + placement(todo), null, function() { el.googleParent = el.parentTask; });
      return !i;
    }
    if (isLocal(el.parentTask)) { // under a task that isn't made yet: later too
      if (id && !el.deleted) note(el, { id: id, from: el.googleParent });
      return true;
    }
    if (!i) return true; // already on its way
    if (id && !el.deleted) {
      keep(el, id, undefined, placement(todo));
      fetch(url(el) + '/' + id + '/move' + placement(todo), { method: 'POST', headers: headers, keepalive: true }).catch(function() {});
    }
    return false;
  });
  if (notes.length) apart(apart().concat(notes));
  $.each(removals.splice(0), function(i, r) {
    clearTimeout(r.timer);
    $(r.todos.get().reverse()).each(function() {
      this.gone = true;
      if (isSharedRow(this)) return deleteTask($(this));
      if (!this.id) return waiting.saved($(this));
      keep(this, this.id, null);
      fetch(url(this) + '/' + this.id, { method: 'DELETE', headers: headers, keepalive: true }).catch(function() {});
    });
  });
}

$(window).on('pagehide', flush);

// What couldn't be done as the page closed, as a task wasn't at Google yet. Left out of
// that task: a new subtask, made on its own, { list, title, under, when, page }, under
// being the task's title; or one that was there already, { list, id, from, ... }, from
// being the task it was under, if any. And changed as it was being made: { list, title,
// since, ... }, title being what it's made with, and since what's to change. Kept in this
// browser for each account, until the list is next loaded (see rejoin) or it's logged out
// of. Pass them to set them.
var thisPage = String(Math.random()).slice(2); // whose notes they are

function apart(notes) {
  var key = 'tabandtick-apart:' + currentAccount();
  if (!currentAccount()) return [];
  if (!notes || notes.length) return stored(key, notes) || [];
  try { localStorage.removeItem(key); } catch (e) { /* storage is blocked */ }
  return [];
}

// Back to the page as it was left: they're still under their tasks here, so go there
// once made (see flush). But Firefox doesn't pass on an answer that came while it was
// away, so then it starts afresh.
$(window).on('pageshow', function(event) {
  if (!event.originalEvent.persisted) return;
  var tries = 0;
  (function wait() {
    if (unanswered > 0) return tries++ < 20 ? setTimeout(wait, 250) : startAfresh();
    apart($.grep(apart(), function(note) { return note.page !== thisPage; }));
  })();
});

function startAfresh() {
  location.reload();
}

// A list just loaded: those go under their tasks, or are changed, if it's sure which they are.
function rejoin(card, tasks) {
  var notes = apart(), again = false;
  if (!notes.length) return;
  apart($.grep(notes, function(note) { // those to keep
    var since = Date.now() - note.when;
    if (since > 7 * 864e5) return false;
    if (note.list !== card[0].list) return true;
    function made(title) { // the only new one called that (to be moved, not a subtask already)
      var found = $.grep(tasks, function(task) {
        return $.trim(text(task.title)) === $.trim(title) && Date.parse(task.updated) > note.when - 300000; // (clocks differ)
      });
      return found.length === 1 && (note.since || !found[0].parent) ? byKey(found[0].id) : $();
    }
    function still() { // the one that was there already, if it's where it was
      return $.grep(tasks, function(task) { return task.id === note.id && (task.parent || '') === (note.from || ''); }).length ? byKey(note.id) : $();
    }
    var todo = note.id ? still() : made(note.title), parent = note.since ? todo : made(note.under);
    if (!todo.length || !parent.length) { // Google may not have made them yet
      again = again || since < 10000;
      return since < 60000;
    }
    if (note.since) {
      setValues(todo, $.extend(current(todo), note.since));
      saveTask(todo);
      return false;
    }
    if (subtaskRows(todo).length) return false;
    withoutUndo(function() {
      place(todo, family(parent.parent()).last().nextAll('li').not(todo.parent()).first(), taskKey(parent[0]));
    });
    return false;
  }));
  if (again) setTimeout(function() { if ($.contains(document, card[0])) reload(card); }, 5000);
}

// Something shared to Tab & Tick from another app on the phone (see inApp in auth.js):
// { text, url, title }. A new task at the top of the list on screen, named by the
// page's title or the text's first line, with the rest of the text and the link in its
// notes, saved at once.
function addFromShare(shared) {
  var url = String(shared.url || ''), text = String(shared.text || ''), title = String(shared.title || '');
  if (url) text = text.split(url).join(' ');
  var lines = $.grep($.map(text.split(/\r?\n/), $.trim), function(line) { return !!line; });
  if (!title) title = lines.shift() || url;
  title = $.trim(title).slice(0, 1024);
  if (!title) return;
  var notes = lines.concat(url ? [url] : []).join('\n').slice(0, 8192);
  var card = $('#cards .card.current').first();
  if (!card.length || !card.is(':visible')) card = $('#cards .card').first();
  if (!card.length) return showMessage('Show a list first, then share again.', null, null, 6000);
  if (cantChange(card, true)) return showMessage('You can only view “' + ((findList(card[0].list) || {}).title || 'that list') + '”, so “' + title + '” wasn’t added.', null, null, 6000);
  var row = taskRow({}, card), todo = row.children('.todo');
  card.find('.claire').prepend(row);
  setValues(todo, { title: title, notes: notes, due: '' });
  refreshRows();
  saveTask(todo);
  var list = findList(card[0].list);
  showMessage('Added “' + title + '” to ' + (list ? list.title : 'your list') + '.', null, null, 5000);
}

// The phone's home-screen widget was tapped (see inApp in auth.js): { list, add }. Shows
// that list, on a phone as its tab, and with add, starts a new task at its top.
function openFromWidget(asked, starting) {
  var id = String(asked.list || '');
  // A list shared with you, from its notification: by the id it's shown with, or, not here
  // yet, joined and opened as its link would be (see openLink). starting: the page is about
  // to ask the server for its shared lists anyway (see start).
  var hub = /^cloud:([\w-]+)$/.exec(id);
  if (hub && !findList(id)) {
    if (!findList(shared.visibleId(hub[1]))) {
      linkToOpen = id;
      if (!starting && currentAccount()) startShared();
      return;
    }
    id = shared.visibleId(hub[1]);
  }
  if (!id || !findList(id)) return asked.add ? newTask(currentCard()) : undefined; // another account's, or gone
  taskPage.close();
  var card = bringUp(id);
  if (card.length && asked.add) newTask(card);
  if (card.length && asked.task) showTask(card, String(asked.task));
}

// A reminder was tapped: its task, once its list has loaded
function showTask(card, task, tries) {
  var todo = card.find('.claire .todo').filter(function() { return this.id === task; }).first();
  if (!todo.length) {
    if ((tries || 0) < 40 && !card[0].loaded) setTimeout(function() { showTask(card, task, (tries || 0) + 1); }, 250);
    return;
  }
  if (todo[0].scrollIntoView) todo[0].scrollIntoView({ block: 'center' });
  if (taskPage.phone()) return taskPage.open(todo.parent());
  todo.setCursorPosition(todo.val().length);
}

// Opened from a reminder in a browser, or a notice: ?list=&task= (see sw.js and background.js)
function openFromAddress() {
  var q = new URLSearchParams(location.search), list = q.get('list');
  if (!list) return;
  if (history.replaceState) history.replaceState(null, '', location.pathname + location.hash);
  openFromWidget({ list: list, task: q.get('task') || '' }, true);
}

// Shows a list, if it's hidden or on a phone isn't the one on screen: its card
function bringUp(id) {
  if (isHidden(id)) showList(id, true);
  chooseTab(id);
  var card = cardFor(id);
  if (card.length && card[0].scrollIntoView) card[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return card;
}

function newTask(card) {
  if (!signedIn()) {
    if (!tasksLoaded) return handleAuthClick();
    auth.silent(function() {}); // its hour is up: renewed, usually without asking, for when the task's saved
  }
  if (!card || !card.length) card = $('#cards .card').first();
  if (!card.length) return showMessage('Show a list first.', null, null, 4000);
  if (cantChange(card)) return;
  taskPage.close();
  var row = taskRow({}, card);
  card.find('.claire').prepend(row);
  refreshRows();
  if (taskPage.canAdd()) return taskPage.add(row); // a phone's panel for it, above the keyboard
  row.children('.todo').focus();
}
