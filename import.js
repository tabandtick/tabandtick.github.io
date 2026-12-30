// ---- Import from Microsoft To Do, whose apps Microsoft retires on 30 June 2027. Each To Do
// list you pick becomes a new list in your Google Tasks, with its tasks: their titles,
// notes, due dates, whether they're done, and their steps, as subtasks. A reminder on a
// task's due date becomes its reminder time here (see taskTimes in tasks.js). What Google
// Tasks has no place for (repeats, importance, attachments, categories, a reminder on
// another day) is listed at the end, task by task. Nor has it list groups: each list comes
// across on its own.
//
// Microsoft's sign-in and your To Do lists go only between this page and Microsoft
// (Microsoft Graph): Tab & Tick's server sees none of them, and Microsoft's key is kept only
// while importing, never stored. The page signs in as a single-page app, with PKCE, as
// auth.js does for Google in the phone app, asking only to read To Do (Tasks.Read). On the
// website, Microsoft's page opens in a window of its own, which comes back to
// tabandtick.com/signed-in/ and hands the one-time code back here; in the phone app (from
// 1.1.7), the app opens it in the phone's browser, as it does Google's. Not in the Chrome
// extension, which hasn't this file (tools/build-store.py).
//
// What's been brought across is kept in this browser, for each account and To Do list, by
// short fingerprints of Microsoft's IDs and Google's own IDs only, so that importing again
// brings only what's new, and an import that stopped part-way, or a page closed in the
// middle, carries on where it was. Logging out of that account forgets it.
//
//   microsoftImport.available()     whether it can be used here
//   microsoftImport.show()          the dialog
//   microsoftImport.stop()          the account's changed: stop any import, and close it
//   microsoftImport.forget(email)   logging out of that account here
//   microsoftImport.signIn(done), .get(url, done, failed)  Microsoft's sign-in and Graph,
//                                   which the tests replace

// Tab & Tick's app registration at Microsoft (Microsoft Entra admin centre > App
// registrations): its "Application (client) ID", which is public, as any single-page app's
// is. It's for work, school and personal Microsoft accounts, with the single-page
// application redirect URI https://tabandtick.com/signed-in/, and only the delegated
// Microsoft Graph permission Tasks.Read. Until it's put here, there's nothing to sign in
// with, so the account menu doesn't offer importing.
var MICROSOFT_CLIENT_ID = 'PASTE-THE-APPLICATION-CLIENT-ID-HERE';

var microsoftImport = (function() {
  var AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0/'; // work, school and personal accounts
  var RETURN = 'https://tabandtick.com/signed-in/';
  var SCOPE = 'https://graph.microsoft.com/Tasks.Read';
  var GRAPH = 'https://graph.microsoft.com/v1.0/me/todo/';
  var BACK = 'tabandtick-microsoft-back'; // where signed-in/ hands the website's one-time code back
  var TITLE = 1024, NOTES = 8192; // Google's longest
  var extension = !!(window.chrome && chrome.identity && chrome.identity.getAuthToken); // as auth.js tells
  var token = null;       // Microsoft's, while importing
  var msLists = [];       // To Do's lists, once signed in
  var job = null;         // the import running: { session, stopped, made, failed, left, lists }
  var waitingFor = null;  // the website's sign-in, until Microsoft's window hands its code back
  var api;

  function available() {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(MICROSOFT_CLIENT_ID) && !extension && !!(window.crypto && crypto.subtle) && (!inApp || !!inApp.microsoft);
  }

  function dialog() { return $('#import'); }

  // ---- The dialog: sign in, pick lists, bring them across, and say what didn't come

  function show() {
    closeMenu();
    if (!available()) return;
    var d = dialog();
    if (!job) start();
    d.find('.cancel').off('click').on('click', cancel);
    d.find('.ok').off('click').on('click', ok);
    d.off('cancel').on('cancel', function(event) { // Escape
      event.preventDefault();
      cancel();
    });
    d.find('.import-lists').off('change').on('change', 'input', ticked);
    if (!d[0].open) d[0].showModal();
  }

  // Where it starts: what it does, and Sign in to Microsoft
  function start() {
    token = null;
    msLists = [];
    step('start');
    say('');
  }

  function step(name) {
    var d = dialog();
    d.attr('data-step', name);
    d.find('.import-intro').prop('hidden', name !== 'start');
    d.find('.import-lists').prop('hidden', name !== 'lists');
    d.find('.import-summary').prop('hidden', name !== 'done');
    d.find('.cancel').prop('hidden', name === 'done').prop('disabled', false).text(name === 'running' ? 'Stop' : 'Cancel');
    d.find('.ok').prop('hidden', name === 'running').prop('disabled', false)
      .text({ start: 'Sign in to Microsoft', lists: 'Import', done: 'Done' }[name] || '');
  }

  function say(text) {
    dialog().find('.import-status').text(text);
  }

  function ok() {
    var name = dialog().attr('data-step');
    if (name === 'start') return signInAndList();
    if (name === 'lists') return run(dialog().find('.import-lists input:checked').map(function() { return msLists[+this.value]; }).get());
    close();
  }

  function cancel() {
    if (job) { // Stop: after the task it's on
      job.stopped = true;
      dialog().find('.cancel').prop('disabled', true);
      return say('Stopping…');
    }
    close();
  }

  function close() {
    stopWaiting();
    token = null;
    msLists = [];
    if (dialog()[0].open) dialog()[0].close();
  }

  // (Sign in can be pressed again while Microsoft's window is open, should it have been
  // closed: only the last sign-in's answer counts.)
  function signInAndList() {
    var d = dialog(), attempt = {};
    signInAndList.attempt = attempt;
    say(inApp ? 'Signing in to Microsoft in your phone’s browser…' : 'Signing in to Microsoft in its own window…');
    api.signIn(function(got, reason) {
      if (signInAndList.attempt !== attempt || !d[0].open || d.attr('data-step') !== 'start') return;
      if (!got) return say(signInFailure(reason));
      token = got;
      say('Reading your lists in To Do…');
      d.find('.ok').prop('disabled', true);
      getAll('lists', function(found) {
        if (signInAndList.attempt !== attempt || !d[0].open || d.attr('data-step') !== 'start') return;
        msLists = found;
        showLists();
      }, function(status, why) {
        if (signInAndList.attempt !== attempt) return;
        d.find('.ok').prop('disabled', false);
        say(graphFailure('Couldn’t read your lists in To Do.', status, why));
      });
    });
  }

  function signInFailure(reason) {
    if (reason === 'blocked') return 'Your browser didn’t open Microsoft’s window. Allow pop-ups for tabandtick.com, then try again.';
    if (reason === 'closed' || reason === 'access_denied') return 'You didn’t sign in to Microsoft, so nothing was imported.';
    if (reason === 'no connection') return 'Couldn’t reach Microsoft. Check your connection, then try again.';
    if (reason === 'no crypto') return 'This browser can’t sign in to Microsoft. Try another, or update this one.';
    return 'Microsoft didn’t sign you in' + (reason ? ': ' + shorter(reason) : '.');
  }

  function graphFailure(text, status, why) {
    if (status === 401 || status === 403) return text + ' Sign in to Microsoft again, then try again.';
    if (!status) return text + ' Check your connection.';
    return text + (why ? ' Microsoft said: ' + shorter(why) : '');
  }

  // Microsoft's messages run on with codes and IDs: the first sentence will do
  function shorter(text) {
    text = String(text).replace(/^AADSTS\d+:\s*/, '').split(/\r?\n/)[0];
    var stop = text.search(/\.\s/);
    return (stop > 0 ? text.slice(0, stop + 1) : text).slice(0, 200);
  }

  // The lists to pick from: those not brought across before, or only part of the way, are ticked
  function showLists() {
    var ul = dialog().find('.import-lists').empty();
    step('lists');
    if (!msLists.length) {
      dialog().find('.ok').prop('disabled', true);
      return say('There are no lists in that Microsoft account.');
    }
    $.each(msLists, function(i, list) {
      var rec = record(list.id), partly = !!(rec && rec.google && !rec.done), before = !!(rec && rec.done);
      var notes = [];
      if (list.isShared) notes.push('Shared in To Do');
      if (partly) notes.push('Stopped part-way: importing it again carries on');
      if (before) notes.push('Imported before: only what’s new comes across');
      ul.append($('<li>').append($('<label>').append(
        $('<input type="checkbox">').val(i).prop('checked', !before),
        $('<span class="import-name">').text(list.displayName || 'Untitled list'),
        notes.length ? $('<span class="import-note">').text(notes.join('. ')) : null)));
    });
    say('Each list you tick comes across as a new list in your Google Tasks.');
    ticked();
  }

  function ticked() {
    if (dialog().attr('data-step') === 'lists') dialog().find('.ok').prop('disabled', !dialog().find('.import-lists input:checked').length);
  }

  // ---- Signing in to Microsoft: done(token), or done(null, reason)

  function randomText(bytes) {
    return btoa(String.fromCharCode.apply(null, crypto.getRandomValues(new Uint8Array(bytes)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function challengeOf(verifier) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)).then(function(hash) {
      return btoa(String.fromCharCode.apply(null, new Uint8Array(hash))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    });
  }

  function signInPage(state, challenge) {
    return AUTHORITY + 'authorize?' + $.param({ client_id: MICROSOFT_CLIENT_ID, response_type: 'code', redirect_uri: RETURN, response_mode: 'query',
      scope: SCOPE, state: state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' });
  }

  function signIn(done) {
    var verifier = randomText(48), state;
    if (inApp) { // in the phone's browser, back by way of signed-in/, whose "app-" states go on to the app
      state = 'app-ms-' + randomText(18);
      return challengeOf(verifier).then(function(challenge) {
        inApp.signIn(signInPage(state, challenge), function(back) {
          if (!back) return done(null, 'closed');
          swap(new URLSearchParams((back.split('?')[1] || '').split('#')[0]), state, verifier, done);
        });
      }, function() { done(null, 'no crypto'); });
    }
    // A window opened at once, as the click allows, and sent to Microsoft once the secret's ready
    state = 'ms-' + randomText(18);
    var win = window.open('', 'tabandtick-microsoft', 'popup,width=500,height=680');
    if (!win) return done(null, 'blocked');
    challengeOf(verifier).then(function(challenge) {
      try {
        win.location.href = signInPage(state, challenge);
      } catch (e) {
        return done(null, 'blocked');
      }
      waitFor(state, function(answer) { swap(answer, state, verifier, done); });
    }, function() {
      win.close();
      done(null, 'no crypto');
    });
  }

  // Microsoft's window comes back to signed-in/, which passes on what Microsoft said, by a
  // BroadcastChannel and in localStorage (Microsoft's page may cut the window off from this
  // one, so it can't be told directly). Only the answer to this sign-in counts.
  function waitFor(state, then) {
    stopWaiting();
    var w = waitingFor = { channel: window.BroadcastChannel ? new BroadcastChannel('tabandtick-microsoft') : null };
    function look(text) {
      if (waitingFor !== w || typeof text !== 'string') return;
      var answer = new URLSearchParams(text.replace(/^\?/, ''));
      if (answer.get('state') !== state) return;
      stopWaiting();
      then(answer);
    }
    w.storage = function(event) { if (event.key === BACK) look(event.newValue); };
    w.timer = setInterval(function() {
      var text = null;
      try { text = localStorage.getItem(BACK); } catch (e) { /* not ours */ }
      look(text);
    }, 500);
    if (w.channel) w.channel.onmessage = function(event) { look(event.data); };
    window.addEventListener('storage', w.storage);
  }

  function stopWaiting() {
    var w = waitingFor;
    if (!w) return;
    waitingFor = null;
    clearInterval(w.timer);
    if (w.channel) w.channel.close();
    window.removeEventListener('storage', w.storage);
    try { localStorage.removeItem(BACK); } catch (e) { /* not ours */ }
  }

  // The one-time code for Microsoft's key, which the secret only this page knows makes good
  function swap(answer, state, verifier, done) {
    if (answer.get('state') !== state) return done(null, 'not this sign-in');
    if (answer.get('error') || !answer.get('code')) return done(null, answer.get('error') === 'access_denied' ? 'access_denied' : answer.get('error_description') || answer.get('error') || 'no code');
    fetch(AUTHORITY + 'token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: MICROSOFT_CLIENT_ID, grant_type: 'authorization_code', code: answer.get('code'),
        redirect_uri: RETURN, code_verifier: verifier, scope: SCOPE }).toString()
    }).then(function(response) {
      return response.json().catch(function() { return {}; }).then(function(json) {
        if (response.ok && json.access_token) done(json.access_token);
        else done(null, json.error_description || json.error || 'refused');
      });
    }, function() { done(null, 'no connection'); });
  }

  // ---- Microsoft Graph: done(answer), or failed(status, why); waits and tries again when
  // asked to, or when Microsoft's busy

  function get(url, done, failed, tries) {
    tries = tries || 0;
    fetch(/^https:/.test(url) ? url : GRAPH + url, { headers: { Authorization: 'Bearer ' + token } }).then(function(response) {
      return response.json().catch(function() { return null; }).then(function(json) {
        return { ok: response.ok, status: response.status, json: json, wait: +response.headers.get('Retry-After') || 0 };
      });
    }, function() { return { ok: false, status: 0 }; }).then(function(answer) {
      if (answer.ok) return done(answer.json || {});
      if ((answer.status === 429 || answer.status >= 500 || !answer.status) && tries < 5) {
        return setTimeout(function() { get(url, done, failed, tries + 1); }, Math.min(60, answer.wait || Math.pow(2, tries)) * 1000);
      }
      failed(answer.status, answer.json && answer.json.error && answer.json.error.message);
    });
  }

  // Every page of it
  function getAll(url, done, failed, before) {
    api.get(url, function(page) {
      var all = (before || []).concat(page.value || []);
      if (page['@odata.nextLink']) return getAll(page['@odata.nextLink'], done, failed, all);
      done(all);
    }, failed);
  }

  // A list's tasks, each with its steps (checklistItems). Asked for with them; should
  // Microsoft not give them so, each task's are asked for by themselves.
  function readTasks(listId, done, failed) {
    var path = 'lists/' + encodeURIComponent(listId) + '/tasks';
    getAll(path + '?$expand=checklistItems', withSteps, function(status, why) {
      if (status === 400) return getAll(path, withSteps, failed);
      failed(status, why);
    });
    function withSteps(tasks) {
      var i = 0;
      (function next() {
        while (i < tasks.length && $.isArray(tasks[i].checklistItems)) i++;
        if (i >= tasks.length) return done(tasks);
        var task = tasks[i];
        getAll(path + '/' + encodeURIComponent(task.id) + '/checklistItems', function(steps) {
          task.checklistItems = steps;
          next();
        }, failed);
      })();
    }
  }

  // ---- What's been brought across: for each account and To Do list, kept by itself
  //   { google: the Google list's ID, tasks: { <task's fingerprint>: Google's ID },
  //     steps: { <step's fingerprint>: Google's ID }, pending: the one being made,
  //     { key, title, parent }, done: whether it all came across }

  // A short fingerprint of one of Microsoft's long IDs (cyrb53)
  function print(text) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
  }

  function prefix(email) { return 'tabandtick-imported:' + (email || currentAccount()) + ':'; }

  function record(listId, value) {
    var key = prefix() + print(listId);
    try {
      if (value !== undefined) localStorage.setItem(key, JSON.stringify(value));
      return JSON.parse(localStorage.getItem(key));
    } catch (e) { // storage is blocked, or full: it's kept only for now
      return value || null;
    }
  }

  function forget(email) {
    var p = prefix(email), keys = [];
    try {
      for (var i = 0; i < localStorage.length; i++) if (localStorage.key(i).indexOf(p) === 0) keys.push(localStorage.key(i));
      $.each(keys, function(i, key) { localStorage.removeItem(key); });
    } catch (e) { /* not ours */ }
  }

  // ---- Bringing lists across, one request at a time, which keeps well inside Google's
  // limits: send() waits and tries again when Google asks it to, and if Google still says
  // no, the import stops, to carry on later.

  function run(picked) {
    if (!picked.length) return;
    var j = job = { session: session, stopped: false, why: '', made: 0, failed: 0, left: [], lists: picked.length, at: 0 };
    step('running');
    say('Starting…');
    googleAll('users/@me/lists?maxResults=100', function(googleLists) { // to know which lists brought across before are still there
      if (!live(j)) return;
      (function next() {
        if (!live(j)) return;
        if (j.stopped || j.at >= picked.length) return finish(j);
        bringList(j, picked[j.at++], googleLists, next);
      })();
    }, function(status) {
      if (!live(j)) return;
      j.stopped = true;
      j.why = status ? 'Google wouldn’t show your lists.' : 'There’s no connection.';
      finish(j);
    });
  }

  function live(j) { return job === j && j.session === session; }

  // Every page of something at Google (lists, or a list's tasks)
  function googleAll(path, done, failed, before, pageToken) {
    send('GET', path + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''), null, function(result) {
      var all = (before || []).concat((result && result.items) || []);
      if (result && result.nextPageToken) return googleAll(path, done, failed, all, result.nextPageToken);
      done(all);
    }, failed);
  }

  function bringList(j, list, googleLists, next) {
    var name = list.displayName || 'Untitled list';
    say('Reading “' + name + '” in To Do…');
    readTasks(list.id, function(tasks) {
      if (!live(j)) return;
      var rec = record(list.id) || {};
      var there = rec.google && googleLists.some(function(g) { return g.id === rec.google; });
      if (!there) rec = { tasks: {}, steps: {} }; // new, or its Google list was deleted since
      rec.tasks = rec.tasks || {};
      rec.steps = rec.steps || {};
      rec.done = false;
      if (list.isShared) j.left.push({ list: name, task: null, what: ['who it’s shared with in To Do (share it again in Tab & Tick)'] });
      haveList(rec, name, function(googleId) {
        if (!live(j)) return;
        if (!googleId) {
          j.failed += tasks.length;
          j.left.push({ list: name, task: null, what: ['all of it, as Google wouldn’t make the list'] });
          return next();
        }
        rec.google = googleId;
        record(list.id, rec);
        adopt(rec, list.id, function() {
          if (!live(j)) return;
          bringTasks(j, list, name, tasks, rec, function(all) {
            if (all) {
              rec.done = true;
              record(list.id, rec);
            }
            next();
          });
        });
      });
    }, function(status, why) {
      if (!live(j)) return;
      if (status === 401 || status === 403) {
        j.stopped = true;
        j.why = 'Microsoft stopped letting Tab & Tick read your lists. Sign in to Microsoft again.';
      } else j.left.push({ list: name, task: null, what: [graphFailure('all of it, as it couldn’t be read in To Do.', status, why)] });
      next();
    });
  }

  // Its Google list: the one it came to before, or a new one with its name
  function haveList(rec, name, done) {
    if (rec.google) return done(rec.google);
    send('POST', 'users/@me/lists', { title: name.slice(0, TITLE) }, function(made) {
      done(made && made.id);
    }, function() { done(null); });
  }

  // A task or step being made when the page last stopped may have been made at Google
  // without its ID being kept: if one with its title is there, under the same task, and
  // isn't one brought across already, it's that one
  function adopt(rec, listId, done) {
    var p = rec.pending;
    if (!p) return done();
    googleAll('lists/' + encodeURIComponent(rec.google) + '/tasks?maxResults=100&showCompleted=true&showHidden=true', function(googleTasks) {
      var known = {};
      $.each([rec.tasks, rec.steps], function(i, ids) { $.each(ids, function(key, id) { known[id] = true; }); });
      var found = $.grep(googleTasks, function(t) { return !known[t.id] && !t.deleted && (t.title || '') === p.title && (t.parent || '') === (p.parent || ''); })[0];
      if (found) (p.key.charAt(0) === 's' ? rec.steps : rec.tasks)[p.key.slice(2)] = found.id;
      rec.pending = null;
      record(listId, rec);
      done();
    }, function() { done(); }); // couldn't look: it may come across twice
  }

  // In To Do's order, each after the one before it (or at the top), so that tasks and steps
  // new since the last import go where they are in To Do. done(whether they all came across)
  function bringTasks(j, list, name, tasks, rec, done) {
    var i = 0, all = true, prev = '';
    (function next() {
      if (!live(j)) return;
      if (j.stopped) return done(false);
      if (i >= tasks.length) return done(all);
      var task = tasks[i++], key = print(task.id), have = rec.tasks[key], title = task.title || 'Untitled task';
      say('“' + name + '”: ' + i + ' of ' + tasks.length + (j.lists > 1 ? ' (list ' + j.at + ' of ' + j.lists + ')' : ''));
      if (have) { // brought across before: only new steps
        prev = have;
        return bringSteps(have);
      }
      var left = leftOut(task);
      var body = googleTask(task.title, noteOf(task.body), dayOf(task.dueDateTime), task.status === 'completed', task.completedDateTime, left);
      make(j, rec, list.id, 't:' + key, body, '', prev, function(id) {
        if (!live(j)) return;
        if (!id) {
          all = false;
          if (j.stopped) return done(false);
          j.failed++;
          j.left.push({ list: name, task: title, what: ['the task itself, as ' + googleSaid()] });
          return next();
        }
        rec.tasks[key] = id;
        record(list.id, rec);
        j.made++;
        prev = id;
        remindAt(task, rec.google, id, body, left, function() {
          if (left.length) j.left.push({ list: name, task: title, what: left });
          bringSteps(id);
        });
      });
      function bringSteps(parent) {
        var steps = task.checklistItems || [], s = 0, prevStep = '';
        (function nextStep() {
          if (!live(j)) return;
          if (j.stopped) return done(false);
          if (s >= steps.length) return next();
          var item = steps[s++], skey = print(item.id);
          if (rec.steps[skey]) {
            prevStep = rec.steps[skey];
            return nextStep();
          }
          var stepLeft = [], stepName = title + ' › ' + (item.displayName || 'Untitled step');
          var body = googleTask(item.displayName, '', '', !!item.isChecked, item.checkedDateTime, stepLeft);
          make(j, rec, list.id, 's:' + skey, body, parent, prevStep, function(id) {
            if (!live(j)) return;
            if (!id) {
              all = false;
              if (j.stopped) return done(false);
              j.failed++;
              j.left.push({ list: name, task: stepName, what: ['the step itself, as ' + googleSaid()] });
              return nextStep();
            }
            rec.steps[skey] = id;
            record(list.id, rec);
            j.made++;
            prevStep = id;
            if (stepLeft.length) j.left.push({ list: name, task: stepName, what: stepLeft });
            nextStep();
          });
        })();
      }
    })();
  }

  function googleSaid() {
    var why = (lastReason || '').replace(/^\w+: /, '');
    return why ? 'Google said: ' + why : 'Google wouldn’t make it';
  }

  // Makes it at Google, after previous (or at the top of its list or task): done(its ID), or done(null). When
  // nothing more can be made now (logged out of Google, no connection, or too much for
  // Google today), it stops the import, to carry on later. Until Google's said, it's kept
  // as pending, in case the page closes in between.
  var lastMade = 0;
  function make(j, rec, listId, key, body, parent, previous, done) {
    var wait = lastMade + api.gap - Date.now(); // a few a second at most, as Google likes
    if (wait > 0) return setTimeout(function() {
      if (!live(j)) return;
      if (j.stopped) return done(null); // Stop was pressed
      make(j, rec, listId, key, body, parent, previous, done);
    }, wait);
    lastMade = Date.now();
    rec.pending = { key: key, title: body.title, parent: parent };
    record(listId, rec);
    var query = $.param($.extend(parent ? { parent: parent } : {}, previous ? { previous: previous } : {}));
    send('POST', 'lists/' + encodeURIComponent(rec.google) + '/tasks' + (query ? '?' + query : ''), body, function(made) {
      rec.pending = null; // kept as made by the caller, with its ID
      done(made && made.id);
    }, function(status) {
      if ((status === 400 || status === 404) && previous) { // the one before it was since deleted or moved, at Google
        return make(j, rec, listId, key, body, parent, '', done);
      }
      if (status === 400 && body.completed) { // when it was done is only nice to have
        delete body.completed;
        return make(j, rec, listId, key, body, parent, previous, done);
      }
      if (status >= 500 || status === undefined) { // it may have been made: left pending, so the next import looks
        j.stopped = true;
        j.why = status ? 'Google had a problem.' : 'There’s no connection.';
        return done(null);
      }
      rec.pending = null;
      record(listId, rec);
      if (status === 401 || status === 429 || (status === 403 && /rate|quota|limit/i.test(lastReason))) {
        j.stopped = true;
        j.why = status === 401 ? 'Google asked you to log in again.' : 'Google says that’s enough changes for now.';
      }
      done(null);
    });
  }

  // A task as Google has it, from To Do's: noting in left what had to be cut short
  function googleTask(title, notes, day, completed, completedAt, left) {
    title = String(title || '');
    if (title.length > TITLE) {
      left.push('the end of its title (Google takes ' + TITLE + ' characters)');
      title = title.slice(0, TITLE);
    }
    if (notes.length > NOTES) {
      left.push('the end of its notes (Google takes ' + NOTES + ' characters)');
      notes = notes.slice(0, NOTES);
    }
    var body = { title: title, status: completed ? 'completed' : 'needsAction' };
    if (notes) body.notes = notes;
    if (day) body.due = day + 'T00:00:00.000Z';
    var at = completed && instant(completedAt);
    if (at) body.completed = at.toISOString();
    return body;
  }

  // What Google Tasks has no place for
  function leftOut(task) {
    var left = [];
    if (task.recurrence) left.push('its repeat (set it again in Google’s Tasks app)');
    if (task.importance === 'high') left.push('being important');
    if (task.hasAttachments) left.push('its attachments');
    if (task.categories && task.categories.length) left.push('its ' + (task.categories.length > 1 ? 'categories' : 'category') + ' (' + task.categories.join(', ') + ')');
    return left;
  }

  // Its reminder, as the task's reminder time here, if it's on its due date; if not, it's left out
  function remindAt(task, googleList, id, body, left, done) {
    if (!task.isReminderOn || task.status === 'completed') return done();
    var at = instant(task.reminderDateTime);
    if (!at) return done();
    var when = at.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    if (!body.due || localDay(at) !== body.due.slice(0, 10)) {
      left.push('its reminder (' + when + (body.due ? '), on another day than it’s due' : '), as it has no due date'));
      return done();
    }
    if (!shared.inCloud()) {
      left.push('its reminder time (' + when + '), as Tab & Tick’s server can’t be reached');
      return done();
    }
    var minute = at.getHours() * 60 + at.getMinutes();
    shared.setTaskTime(googleList, id, minute, function() {
      if (window.taskTimes) taskTimes[id] = minute;
      done();
    }, function() {
      left.push('its reminder time (' + when + ')');
      done();
    });
  }

  // ---- Microsoft's dates and times: { dateTime: '2026-12-30T05:00:00.0000000', timeZone }

  function isUtc(when) { return /^(utc|etc\/utc|gmt|coordinated universal time|tzone:\/\/microsoft\/utc)$/i.test(String(when.timeZone || 'UTC')); }

  // As an instant, when it's in UTC (as To Do gives them, unless asked otherwise)
  function instant(when) {
    if (!when || !when.dateTime) return null;
    var text = String(when.dateTime).replace(/(\.\d{3})\d+$/, '$1');
    var at = new Date(isUtc(when) ? text.replace(/Z?$/, 'Z') : text);
    return isNaN(at) ? null : at;
  }

  function localDay(at) {
    return at.getFullYear() + '-' + ('0' + (at.getMonth() + 1)).slice(-2) + '-' + ('0' + at.getDate()).slice(-2);
  }

  // A due date, as a day (2026-12-30, or ''). To Do keeps it as the start of that day where
  // you are, in UTC: midnight UTC is taken as the day itself.
  function dayOf(when) {
    if (!when || !when.dateTime) return '';
    var text = String(when.dateTime);
    if (!isUtc(when) || /T00:00(:00(\.0+)?)?$/.test(text)) return /^\d{4}-\d\d-\d\d/.test(text) ? text.slice(0, 10) : '';
    var at = instant(when);
    return at ? localDay(at) : text.slice(0, 10);
  }

  // A task's notes, as plain text
  function noteOf(body) {
    if (!body || !body.content) return '';
    var text = String(body.content);
    if (String(body.contentType).toLowerCase() === 'html') {
      var doc = new DOMParser().parseFromString(text, 'text/html');
      Array.prototype.forEach.call(doc.body.querySelectorAll('br'), function(br) { br.replaceWith('\n'); });
      Array.prototype.forEach.call(doc.body.querySelectorAll('p, div, li, tr, h1, h2, h3, h4, h5, h6'), function(block) { block.append('\n'); });
      text = doc.body.textContent;
    }
    return text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  // ---- The end: how many came across, and what didn't

  function finish(j) {
    if (job !== j) return;
    job = null;
    token = null; // Microsoft's key is forgotten
    var d = dialog();
    step('done');
    var made = j.made === 1 ? '1 task' : j.made + ' tasks';
    say(j.stopped ? 'Stopped' + (j.why ? ': ' + j.why : '.') + ' ' + made + ' came across before then. Import again to carry on from there: nothing comes across twice.'
      : 'Done: ' + made + ' came across' + (j.failed ? ', and ' + j.failed + ' couldn’t.' : '.'));
    var ul = d.find('.import-summary ul').empty();
    $.each(j.left, function(i, l) {
      ul.append($('<li>').append($('<span class="import-task">').text(l.task === null ? l.list : l.list + ': ' + l.task),
        $('<span class="import-what">').text(l.what.join('; '))));
    });
    ul.prop('hidden', !j.left.length);
    d.find('.import-summary h3').prop('hidden', !j.left.length);
    refreshAll(); // the new lists, and their tasks, with their reminder times (see remindAt), if they're being shown
  }

  // Logged out, or another account: anything running stops, and it closes
  function stop() {
    if (job) job.stopped = true;
    job = null;
    signInAndList.attempt = null;
    if (dialog().length && dialog()[0].open) close();
    else {
      stopWaiting();
      token = null;
    }
  }

  // The account's lists are shown: if an import stopped part-way (the page was closed, say),
  // it says so
  function started() {
    if (!available() || job) return;
    var p = prefix(), partly = false;
    try {
      for (var i = 0; i < localStorage.length && !partly; i++) {
        var key = localStorage.key(i);
        if (key.indexOf(p) !== 0) continue;
        var rec = JSON.parse(localStorage.getItem(key));
        partly = !!(rec && rec.google && !rec.done);
      }
    } catch (e) { /* not ours */ }
    if (partly) showMessage('An import from Microsoft To Do stopped part-way.', 'Carry on', show, 15000);
  }

  // Leaving while it's bringing tasks across stops it, part-way
  $(window).on('beforeunload', function(event) {
    if (!job) return;
    event.preventDefault();
    event.originalEvent.returnValue = '';
  });

  try { localStorage.removeItem(BACK); } catch (e) { /* not ours */ } // one left by a sign-in from a page since closed

  $('#import-button').prop('hidden', !available()).on('click', show);

  api = {
    available: available,
    show: show,
    stop: stop,
    started: started,
    forget: forget,
    signIn: signIn,
    get: get,
    gap: 250 // ms between tasks made at Google
  };
  return api;
})();
