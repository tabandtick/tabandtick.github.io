// Shared lists. Google Tasks can't share a list with another account, so each person in
// a shared list has it as a normal Google Tasks list in their own account, and Tab &
// Tick's server (Supabase) keeps them matched, through a record of the list in the
// middle: see supabase/functions/_shared/copies.ts. Here, a shared list is then just
// your Google list (linked), with people. After each change to it the server is told
// (poke), and when someone else changes it, Realtime says so: the change is shown at
// once, the server is asked to bring your Google list up to date, and it's shown again.
//
// Until your Google list is made (or if you deleted it, or the server hasn't your
// permission), the list is shown from the server instead, with the id 'cloud:' and its
// id there: send() hands its requests here, and they're answered as Google Tasks would
// answer them, from a copy kept in the page. Changes are saved straight away, in order,
// and other people's arrive through Realtime.
//
// The server decides who sees what: see supabase/migrations/…_shared_lists.sql. People
// are invited by email, and see the list once they open Tab & Tick with that account.
// Each is its owner, an editor or a viewer (…_viewers.sql), as in Google Docs: a viewer
// sees the list, and has it in their Google Tasks named "… (view only)", but can't change
// it. Nothing's sent for them here (see viewOnly), and what they change in Google Tasks
// is put back by the server. The owner can make someone else the owner, and is an editor
// then (…_make_owner.sql), and can let anyone with the list's link join it, as an editor or
// a viewer (…_link_access.sql). Anyone in a list can mute its notifications, for themself
// alone (…_mute_lists.sql).

var shared = (function() {
  var PREFIX = 'cloud:';
  var known = {}; // by list id on the server: see entry()
  var me = null; // your user id on the server
  var db = null; // the Supabase client for the account in use
  var said = ''; // the last save problem shown, so it isn't shown again and again
  var copies = {}; // your Google lists for shared lists, by list id on the server:
                   // { tasklist, wanted, state }; state: new, on, needs_permission, off, error
  var linked = {}; // the other way: server list id by Google list id
  var started = false; // whether copies are known yet (until then, as last time)
  var roles = {}; // yours in each list, by server list id: owner, editor or viewer
  var mutes = null; // the lists you've muted, by server list id, once the server's said (…_mute_lists.sql)
  var links = {}; // lists anyone can join with their link, by server list id: { role, key } (…_link_access.sql)

  var self = {
    inCloud: available,
    isShared: isShared,
    isCloud: isCloud,
    withGoogle: withGoogle,
    adopt: adopt,
    poke: poke,
    told: told,
    googleIdOf: googleIdOf,
    showing: showing,
    editing: editing,
    here: here,
    annotate: annotate,
    copyOf: copyOf,
    addBack: addBack,
    needsPermission: needsPermission,
    permitted: permitted,
    hubOf: hubOf,
    visibleId: visibleId,
    request: request,
    lists: sharedLists,
    start: start,
    started: function() { return started; }, // which lists are shared is known: see setCopies
    remove: remove,
    move: move,
    unsaved: unsaved,
    flush: flush,
    check: check,
    link: link,
    linkAccess: linkAccess,
    readLinkAccess: readLinkAccess,
    setLinkAccess: setLinkAccess,
    joinByLink: joinByLink,
    people: people,
    who: who,
    assign: assign,
    me: function() { return me; },
    invite: invite,
    voiceKeys: voiceKeys,
    makeVoiceKey: makeVoiceKey,
    setVoiceList: setVoiceList,
    removeVoiceKey: removeVoiceKey,
    listOrder: listOrder,
    setListOrder: setListOrder,
    taskTimes: taskTimes,
    setTaskTime: setTaskTime,
    uninvite: uninvite,
    setRole: setRole,
    makeOwner: makeOwner,
    viewOnly: viewOnly,
    muted: muted,
    mutesKnown: function() { return !!mutes; },
    setMuted: setMuted,
    reset: reset,
    between: between
  };

  // Whether this account can keep lists here: on the website, once Tab & Tick's
  // server has a session for it.
  function available() {
    var email = currentAccount();
    return !!(window.cloud && cloud.db && email && cloud.has(email) && cloud.db(email));
  }

  function client() {
    var c = available() ? cloud.db(currentAccount()) : null;
    // While the session is made again, as when you press Allow on the website, what's known
    // is kept. (Switching account or logging out forgets it: see resetSession.)
    if (!c && db && window.cloud && cloud.making && cloud.making(currentAccount())) return null;
    if (c !== db) {
      reset();
      db = c;
    }
    return db;
  }

  function reset() {
    $.each(known, function(id, f) { unlisten(f); });
    known = {};
    me = null;
    db = null;
    said = '';
    copies = {};
    linked = {};
    roles = {};
    mutes = null;
    links = {};
    started = false;
    $.each(poking, function(hub, p) { clearTimeout(p.timer); });
    poking = {};
  }

  // Shown from the server, as your Google list isn't there
  function isCloud(list) {
    return typeof list === 'string' && list.indexOf(PREFIX) === 0;
  }

  // Shared: from the server, or your Google list for it
  function isShared(list) {
    return isCloud(list) || !!(typeof list === 'string' && linked[list]);
  }

  // The list's id on the server, given either
  function hubOf(list) {
    if (isCloud(list)) return list.slice(PREFIX.length);
    if (typeof list !== 'string') return null;
    var was = !started && !linked[list] && cached()[list]; // before the server's said: as last time
    return linked[list] || (was && was[0]) || null;
  }

  // The id it's shown with: your Google list's, if you have it here
  function visibleId(hub) {
    var c = copies[hub];
    if (c && c.wanted && c.tasklist && window.findList && findList(c.tasklist)) return c.tasklist;
    return PREFIX + hub;
  }

  function copyOf(list) {
    var hub = hubOf(list);
    if (!hub) return null;
    return $.extend({ hub: hub }, copies[hub] || (isCloud(list) ? {} : { wanted: true, tasklist: list }));
  }

  // Whether it's a shared list you can only view: nothing in it is changed from here
  function viewOnly(list) {
    var hub = hubOf(list);
    if (!hub) return false;
    if (roles[hub]) return roles[hub] === 'viewer';
    var was = !started && typeof list === 'string' && cached()[list]; // before the server's said: as last time
    return !!(was && was[2]);
  }

  // Whether you've muted the list's notifications (…_mute_lists.sql): then you aren't told
  // when you're given a task in it or made its owner, nor reminded on its tasks' days
  function muted(list) {
    var hub = hubOf(list);
    if (!hub) return false;
    if (mutes) return !!mutes[hub];
    var was = typeof list === 'string' && cached()[list]; // before the server's said: as last time
    return !!(was && was[3]);
  }

  // on: mute it, or unmute it. done() once the server has it.
  function setMuted(list, on, done, failed) {
    var hub = hubOf(list);
    if (!hub || !client()) return later(failed, 401);
    answer(db.rpc('set_list_muted', { l: hub, muted: !!on }), function() {
      if (!mutes) mutes = {};
      if (on) mutes[hub] = true;
      else delete mutes[hub];
      relink();
      if (done) done();
    }, failed);
  }

  // Yours in a list, as the server now says: the list is shown again if that's changed.
  // Whoever's role is owner is the list's owner (make_owner changes both at once).
  function setMyRole(hub, role) {
    if (!role || roles[hub] === role) return;
    var was = roles[hub];
    roles[hub] = role;
    var f = known[hub];
    if (f) {
      f.list.viewOnly = role === 'viewer';
      f.list.owned = role === 'owner';
    }
    relink();
    if (was && window.roleChanged) roleChanged(visibleId(hub), role, was);
  }

  // ---- Your Google lists for shared lists

  function cacheKey() {
    return 'tabandtick-copies:' + currentAccount();
  }

  // As last time, so they show as shared before the server answers: { tasklist: [id, owned, view only] }
  function cached() {
    try { return JSON.parse(localStorage.getItem(cacheKey())) || {}; } catch (e) { return {}; }
  }

  function setCopies(rows) {
    copies = {};
    $.each(rows || [], function(i, c) { copies[c.list_id] = c; });
    relink();
    started = true;
  }

  function relink() {
    linked = {};
    var keep = {};
    $.each(copies, function(hub, c) {
      if (!c.wanted || !c.tasklist) return;
      linked[c.tasklist] = hub;
      keep[c.tasklist] = [hub, !!(known[hub] && known[hub].list.owned), roles[hub] === 'viewer', !!(mutes && mutes[hub])];
    });
    try { localStorage.setItem(cacheKey(), JSON.stringify(keep)); } catch (e) { /* storage is blocked */ }
  }

  var VIEW_ONLY_NAME = / \(view only\)$/; // as copies.ts names it

  // Your Google lists, those that are shared marked so, and the shared lists whose
  // Google list you don't have here, from the server.
  function withGoogle(googleLists) {
    var here = {}, before = started ? {} : cached(), out = [];
    $.each(googleLists, function(i, list) {
      if (list.cloud) return;
      here[list.id] = true;
      var was = before[list.id], hub = linked[list.id] || (was && was[0]), f = hub && known[hub];
      if (hub && !(f && f.gone)) {
        list.shared = true;
        list.hub = hub;
        list.canShare = true;
        list.owned = f && f.list.title ? f.list.owned : !!(was && was[1]);
        list.viewOnly = viewOnly(list.id);
        // Your Google list for it is named "… (view only)": here, the list's own name,
        // with View only by it (see showLists). So too once you can change it, till the
        // server has named your Google list as the list again.
        var named = f && f.list.title, plain = list.title.replace(VIEW_ONLY_NAME, '');
        if (list.viewOnly) list.title = named || plain;
        else if (named && plain === named) list.title = named;
      } else {
        delete list.shared; delete list.hub; delete list.canShare; delete list.owned; delete list.viewOnly;
      }
      out.push(list);
    });
    $.each(known, function(id, f) {
      if (f.gone || !f.list.title) return;
      var c = copies[id];
      if (c && c.wanted && c.tasklist && here[c.tasklist]) return; // shown as your Google list
      if (c && c.wanted && c.tasklist && started) poke(PREFIX + id); // gone from Google: the server checks
      out.push(f.list);
    });
    return out;
  }

  // Shares one of your Google lists: it becomes the shared list, so nothing's copied.
  function adopt(list, done, failed) {
    if (!client()) return later(failed, 401);
    whoAmI(function() {
      answer(db.rpc('share_list', { title: list.title, tasklist: list.id }), function(hub) {
        answer(db.from('lists').select('id,title,owner').eq('id', hub).single(), function(row) {
          roles[hub] = 'owner';
          know(row);
          copies[hub] = { list_id: hub, tasklist: list.id, wanted: true, state: 'new' };
          relink();
          poke(list.id); // its tasks join the shared list
          done();
        }, failed);
      }, failed);
    });
  }

  // Whether a shared list waits for your permission before it can be in your Google Tasks
  function needsPermission() {
    var any = false;
    $.each(copies, function(hub, c) { if (c.wanted && c.state === 'needs_permission') any = true; });
    return any;
  }

  // You've allowed it: those lists are made in your Google Tasks now. Said so at once,
  // rather than once the server has done it.
  function permitted() {
    $.each(copies, function(hub, c) {
      if (!c.wanted || c.state !== 'needs_permission') return;
      c.state = 'new';
      poke(PREFIX + hub);
    });
  }

  // Back into your Google Tasks, after you deleted it there
  function addBack(list, done, failed) {
    var hub = hubOf(list);
    if (!hub || !client()) return later(failed, 401);
    answer(db.rpc('add_back', { l: hub }), function() {
      copies[hub] = $.extend(copies[hub] || { list_id: hub }, { wanted: true, tasklist: null, state: 'new' });
      poke(PREFIX + hub);
      done();
    }, failed);
  }

  // Ask the server to bring your Google list for a shared list up to date with the
  // others, and theirs with yours: after you change it, when someone else did, and when
  // you come back to the page. A moment after the last ask; then(answer) once done.
  var poking = {}; // by server list id: { timer, running, again, thens }

  function poke(list, then) {
    var hub = hubOf(list);
    if (!hub || !window.cloud || !cloud.syncCopy || !currentAccount()) return then ? later(then, null) : null;
    var p = poking[hub] || (poking[hub] = { timer: null, running: false, again: false, thens: [] });
    if (then) p.thens.push(then);
    clearTimeout(p.timer);
    p.timer = setTimeout(function() { syncNow(hub); }, 300);
  }

  function syncNow(hub) {
    var p = poking[hub], began = session;
    if (!p) return;
    if (p.running) {
      p.again = true;
      return;
    }
    p.running = true;
    p.again = false;
    var thens = p.thens.splice(0);
    cloud.syncCopy(currentAccount(), hub, function(answer) {
      p.running = false;
      if (began !== session) return;
      if (answer) synced(hub, answer);
      if (answer) madeKnown(hub);
      $.each(thens, function(i, f) { f(answer); });
      if (p.again || p.thens.length) syncNow(hub);
    });
  }

  function synced(hub, answer) {
    var c = copies[hub] || (copies[hub] = { list_id: hub, wanted: true });
    var before = c.tasklist + ' ' + c.wanted;
    c.state = answer.state;
    if (answer.state === 'off') {
      c.wanted = false;
      c.tasklist = null;
    } else if (answer.tasklist) c.tasklist = answer.tasklist;
    relink();
    if (before !== c.tasklist + ' ' + c.wanted && window.refreshAll) refreshAll(); // its Google list was made, or deleted
    if (window.copyChanged) copyChanged(hub);
    if (answer.state === 'needs_permission' && window.askToAllow) askToAllow();
  }

  // Shared lists already shown from your Google Tasks before it was known they're
  // shared: heard from as others change them, and shown again, with who changed what
  function follow() {
    $.each(linked, function(tasklist, hub) {
      var card = cardFor(tasklist);
      if (card.length && !(known[hub] && known[hub].channel)) {
        load(hub, function() { if (card[0].loaded) reloadSoon(card); }, function() {});
      }
    });
  }

  // Shared lists whose Google list is still to be made: made now
  function makeMissing() {
    $.each(copies, function(hub, c) {
      if (c.wanted && !c.tasklist && c.state !== 'needs_permission') poke(PREFIX + hub);
    });
  }

  // Who last changed each task in your Google list for a shared list, and who it's for,
  // from the server (Google doesn't say): sets changedBy and assignee on the tasks Google
  // gave, then done().
  function annotate(path, items, done) {
    var m = path.match(/^lists\/([^/?]+)\/tasks/), id = m && decodeURIComponent(m[1]), hub = id && linked[id];
    if (!hub || !client()) return done();
    load(hub, function(f) {
      answerAll('task_id', function() { return db.from('google_copy_tasks').select('task_id,google_id', { count: 'exact' }).eq('list_id', hub).eq('user_id', me); }, function(rows) {
        var byGoogle = {};
        f.googleIds = {}; // and the other way, for showing others' changes at once: see heard()
        $.each(rows || [], function(i, r) {
          if (!r.google_id) return;
          byGoogle[r.google_id] = r.task_id;
          f.googleIds[r.task_id] = r.google_id;
        });
        f.hubIds = byGoogle; // for telling the others of yours: see told()
        $.each(items, function(i, item) {
          var t = f.tasks[byGoogle[item.id]];
          if (t && t.changedBy) item.changedBy = t.changedBy;
          if (t) item.assignee = t.assignee || null; // null: for no one, as the server says (see kept.tasks)
        });
        done();
      }, function() { done(); });
    }, function() { done(); });
  }

  function entry(id) {
    return known[id] || (known[id] = {
      id: id,
      list: { id: PREFIX + id, title: '', shared: true, cloud: true, canShare: true },
      tasks: null,    // the copy in the page, by task id
      waiting: [],    // callers waiting for it to load
      queue: [],      // changes not yet saved, in order
      saving: false,
      channel: null, live: false,
      behind: false,  // to catch up once what's waiting is saved
      stale: false,   // changed by someone else, and not yet shown
      gone: false
    });
  }

  function sharedLists() {
    return $.map(known, function(f) { return f.gone || !f.list.title ? null : f.list; });
  }

  var closing = false; // the page is closing, so there's no later: see flush()

  function later(f, value, more) {
    if (f && closing) f(value, more);
    else if (f) setTimeout(function() { f(value, more); }, 0);
  }

  // A Supabase answer as done(data) or failed(status): status is undefined when the
  // server couldn't be reached, as for Google.
  function answer(query, done, failed) {
    var started = session, c = db;
    query.then(function(result) {
      if (started !== session || c !== db) return;
      if (result.error) {
        var status = result.status || undefined;
        console.info('Tab & Tick Cloud: ' + (status || 'no connection') + ' ' + (result.error.code || '') + ' ' + result.error.message);
        if (failed) failed(status, result.error.code, result.error.message);
      } else if (done) done(result.data, result.count);
    }, function() {
      if (started === session && c === db && failed) failed(undefined);
    });
  }

  // All the rows a query has, however many: the server gives at most so many (1,000) at
  // a time, and counts the rest. key: a column that's different in each.
  function answerAll(key, query, done, failed, rows) {
    rows = rows || [];
    var q = query();
    if (rows.length) q = q.gt(key, rows[rows.length - 1][key]);
    answer(q.order(key).limit(1000), function(more, count) {
      more = more || [];
      rows = rows.concat(more);
      if (more.length && more.length < count) return answerAll(key, query, done, failed, rows);
      done(rows);
    }, failed);
  }

  function whoAmI(done) {
    if (me) return done(me);
    db.auth.getSession().then(function(result) {
      var s = result.data && result.data.session;
      me = s ? s.user.id : null;
      done(me);
    }, function() { done(null); });
  }

  // ---- Which lists there are

  // Join any lists shared with this account since, then ask which you have. Lists
  // gone since last time (deleted, or you were removed) go from the page.
  var tried = {}; // accounts whose quiet session was tried, in the extension

  function start(done, made) {
    var email = currentAccount();
    // Just after logging in on the website, the server's session is still being made
    if (!made && email && window.cloud && cloud.ready) return cloud.ready(email, function() { start(done, true); });
    if (!available() && auth.cloudSession && email && !tried[email]) {
      tried[email] = true;
      return auth.cloudSession(email, false, function() { start(done, true); });
    }
    if (!client()) return later(done);
    whoAmI(function() {
      answer(db.rpc('join_lists'), next, next);
    });
    function next() {
      var left = 4, rows = null, mine = null, places = null, quiet = null;
      function both() {
        if (--left) return;
        if (quiet) {
          mutes = {};
          $.each(quiet, function(i, m) { mutes[m.list_id] = true; });
        }
        if (places) $.each(places, function(i, m) { setMyRole(m.list_id, m.role); });
        if (rows) {
          var seen = {};
          $.each(rows, function(i, row) { seen[row.id] = true; know(row); });
          $.each(known, function(id, f) { if (!seen[id] && f.list.title) lost(f); });
        }
        if (mine) setCopies(mine);
        if (mine && window.askToAllow) askToAllow();
        if (done) done();
        makeMissing();
        follow();
        readLinks();
      }
      answer(db.from('lists').select('id,title,owner').order('created_at'), function(r) { rows = r || []; both(); }, both);
      answer(db.from('google_copies').select('list_id,tasklist,wanted,state').eq('user_id', me), function(r) { mine = r || []; both(); }, both);
      answer(db.from('list_members').select('list_id,role').eq('user_id', me), function(r) { places = r || []; both(); }, both);
      answer(db.from('list_mutes').select('list_id'), function(r) { quiet = r || []; both(); }, both);
    }
  }

  // Asks the server what you are in a list again, as its owner has just changed someone's
  // (see setRole)
  function checkRole(f) {
    if (!client() || !me) return;
    answer(db.from('list_members').select('role').eq('list_id', f.id).eq('user_id', me), function(r) {
      if (r && r[0]) setMyRole(f.id, r[0].role);
    });
  }

  function know(row) {
    var f = entry(row.id), title = row.title || '';
    f.gone = false;
    if (f.list.title && f.list.title !== title) f.list.renamed = true;
    f.list.title = title;
    f.list.owned = row.owner === me;
    // Made its owner (…_make_owner.sql), or, if it was yours, someone else is now: what you
    // are in it is asked again
    if (f.list.owned) setMyRole(row.id, 'owner');
    else if (roles[row.id] === 'owner') checkRole(f);
    f.list.viewOnly = roles[row.id] === 'viewer';
    if (f.list.renamed) show(f);
    return f;
  }

  // The list's tasks, loaded once, then kept up to date. done(f), or failed(status).
  function load(id, done, failed) {
    var f = entry(id);
    if (f.tasks) return done(f);
    if (!client()) return later(failed, 401);
    f.waiting.push([done, failed]);
    if (f.waiting.length > 1) return;
    listen(f);
    // Its people too, to say who changed what; the list shows without them if need be
    var left = 2, failure = null;
    function one() {
      if (--left) return;
      $.each(f.waiting.splice(0), function(i, w) {
        if (failure === null) w[0](f);
        else if (w[1]) w[1](failure);
      });
    }
    fetchTasks(f, one, function(status) { failure = status; one(); });
    people(f.list.id, one, one);
  }

  function fetchTasks(f, done, failed) {
    answerAll('id', function() { return db.from('tasks').select('*', { count: 'exact' }).eq('list_id', f.id).is('deleted_at', null); }, function(rows) {
      var tasks = {};
      $.each(rows || [], function(i, row) { tasks[row.id] = taskOf(row); });
      // Changes not yet saved stay as they are here
      if (f.tasks) $.each(f.queue, function(i, op) { if (f.tasks[op.task]) tasks[op.task] = f.tasks[op.task]; else delete tasks[op.task]; });
      var changed = !f.tasks || canon(tasks) !== canon(f.tasks);
      f.tasks = tasks;
      if (changed) f.stale = true;
      done(changed);
    }, failed);
  }

  // Other people's changes, as they're made.
  function listen(f) {
    if (f.channel) return;
    f.channel = db.channel('list:' + f.id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks', filter: 'list_id=eq.' + f.id }, function(change) {
        heard(f, change.new);
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'lists', filter: 'id=eq.' + f.id }, function(change) {
        if (change.new && change.new.title !== undefined) know(change.new);
        var shown = visibleId(f.id);
        if (!isCloud(shown)) poke(shown, function() { if (window.refreshAll) refreshAll(); }); // renamed: your Google list too
      })
      // Changes are heard only once Realtime says it's listening, which can take a
      // few seconds: then catch up on any made before, or while it was away.
      .on('system', {}, function(message) {
        if (message && message.extension === 'postgres_changes' && message.status === 'ok') {
          f.live = true;
          refresh(f);
        }
      })
      .subscribe(function(status) {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') f.live = false;
      });
    // ...and as they're made, ahead of the sync: see told() and heardLive(). It's a
    // private channel, so it's joined with your sign-in, which Realtime is given first:
    // otherwise it joins with just the app's key, and isn't let in.
    // Who has it open is told there too: see track().
    var c = db, began = session;
    c.realtime.setAuth().then(function() {
      if (c !== db || began !== session || !f.channel || f.wire) return; // gone since
      join(f);
    }, function() {});
  }

  function join(f) {
    var wire = f.wire = db.channel('live:' + f.id, { config: { private: true, broadcast: { self: false } } })
      .on('broadcast', { event: 'task' }, function(message) { heardLive(f, message.payload || {}); })
      .on('broadcast', { event: 'here' }, function(message) { heardHere(f, message.payload || {}); })
      .on('broadcast', { event: 'people' }, function() { checkRole(f); }) // someone's role changed: perhaps yours
      .subscribe(function(status) {
        if (f.wire !== wire) return; // left
        f.joined = status === 'SUBSCRIBED';
        clearTimeout(f.hereTimer);
        if (f.joined) {
          f.told = '';
          return track(f);
        }
        // Closed by the server (Realtime gives up on a channel it closes): joined afresh
        if (status !== 'CLOSED') return;
        f.wire = null;
        db.removeChannel(wire);
        setTimeout(function() { if (f.channel && !f.wire && db) join(f); }, 5000);
      });
  }

  function unlisten(f) {
    var wire = f.wire;
    if (wire && f.joined && f.told) sayHere(f, { open: false }); // gone, if it gets there in time
    clearTimeout(f.hereTimer);
    clearTimeout(f.sweep);
    f.wire = null;
    f.joined = false;
    f.here = null;
    if (db) $.each([f.channel, wire], function(i, c) { if (c) db.removeChannel(c); });
    f.channel = null;
  }

  // ---- Who's here, as in Google Docs: the others with a shared list open now, and
  // the task each is typing in. You're here while its card is on your screen and the
  // page isn't hidden (with the extension, every new tab has it, so that alone would say
  // little), and editing a task once you've typed in it, until you leave it.
  //
  // Each page says so on the list's live channel when it changes, and again every 20
  // seconds while it has the list open; anyone not heard from for a minute has gone.
  // (Realtime's own presence lets each page change it only 5 times in 30 seconds, then
  // closes the channel: switching tabs does that.)
  var HERE_EVERY = 20000, HERE_FOR = 60000;

  function track(f, again) {
    if (!f.wire || !f.joined || !me) return;
    var open = !document.hidden && !!window.cardFor && cardFor(visibleId(f.id)).filter(':visible').length > 0;
    var state = open ? JSON.stringify(f.editing || null) : '';
    clearTimeout(f.hereTimer);
    if (open) f.hereTimer = setTimeout(function() { track(f, true); }, HERE_EVERY);
    if (state === f.told && !again) return;
    var opened = open && !f.told; // and so asks who else is here
    f.told = state;
    sayHere(f, { open: open, editing: open ? f.editing || null : null, ask: opened });
  }

  function sayHere(f, message) {
    message.by = me;
    try {
      f.wire.send({ type: 'broadcast', event: 'here', payload: message }).then(null, function() {});
    } catch (e) { /* said again in 20 seconds */ }
  }

  // Cards shown or hidden, or the page: who's here changes
  function showing() {
    $.each(known, function(id, f) { track(f); });
  }
  document.addEventListener('visibilitychange', showing);

  // The task you're typing in, by its id here, or null once you've left it
  function editing(listId, taskId) {
    var hub = hubOf(listId), f = hub && known[hub];
    if (!f) return;
    f.editing = !taskId ? null : isCloud(listId) ? { id: taskId } : (f.hubIds && refOf(f, taskId)) || null;
    track(f);
  }

  function heardHere(f, message) {
    var by = message.by;
    if (typeof by !== 'string' || !by || by === me) return; // you, in another tab
    var here = f.here || (f.here = {});
    if (message.open) here[by] = { editing: message.editing || null, at: Date.now() };
    else delete here[by];
    if (message.ask && f.told) track(f, true); // someone has just opened it: say you're here
    sweep(f);
    if (window.showHere) showHere(visibleId(f.id));
  }

  // Those not heard from for a while have gone
  function sweep(f) {
    clearTimeout(f.sweep);
    if (!f.here || !Object.keys(f.here).length) return;
    f.sweep = setTimeout(function() {
      var gone = false;
      $.each(f.here || {}, function(by, h) {
        if (Date.now() - h.at < HERE_FOR) return;
        delete f.here[by];
        gone = true;
      });
      if (gone && window.showHere) showHere(visibleId(f.id));
      sweep(f);
    }, 10000);
  }

  // The others with a list open: [{ person, row }], row being the task they're typing
  // in, as rowFor() in tasks.js finds it, or null
  function here(listId) {
    var hub = hubOf(listId), f = hub && known[hub], cloud = isCloud(listId);
    if (!f || !f.here) return [];
    return $.map(Object.keys(f.here), function(user) {
      var person = f.people && f.people[user], at = f.here[user].editing, row = null;
      if (!person) return null;
      if (at && cloud) row = typeof at.id === 'string' ? { id: at.id } : null;
      else if (at && f.googleIds) row = rowRef(f, user, at) || null;
      return { person: person, row: row };
    });
  }

  function heard(f, row) {
    if (!f.tasks || !row || !row.id) return;
    // A change of ours not yet saved here wins; ours are saved in order after theirs
    if ($.grep(f.queue, function(op) { return op.task === row.id; }).length) return;
    var was = f.tasks[row.id], before = was ? JSON.stringify(was) : '';
    var shown = visibleId(f.id), theirs = row.updated_by && row.updated_by !== me;
    // Someone else's: say what they did (see heardChange in tasks.js)
    if (theirs && window.heardChange) {
      var what = !was ? (row.deleted_at ? '' : 'added') : row.deleted_at ? 'deleted' :
        was.status !== row.status ? (row.status === 'completed' ? 'ticked' : 'unticked') :
        was.title !== (row.title || '') || (was.notes || '') !== (row.notes || '') || (was.due || '') !== (row.due || '') ||
          deadlineDay(was.deadline) !== (row.deadline || '') ? 'changed' : '';
      if (!what && was && row.assignee && row.assignee === me && was.assignee !== me) what = 'assigned';
      if (what) {
        var listId = shown, user = row.updated_by, taskId = row.id, title = row.title || (was && was.title) || '';
        var tell = function() { heardChange(listId, user, taskId, what, title); };
        if (f.people && f.people[user]) tell();
        else people(listId, tell, function() {}); // someone new to this page
      }
    }
    if (row.deleted_at) delete f.tasks[row.id];
    else f.tasks[row.id] = taskOf(row);
    var after = f.tasks[row.id] ? JSON.stringify(f.tasks[row.id]) : '';
    if (before === after) return; // our own, coming back
    if (!isCloud(shown)) {
      // Who it's for isn't in Google, so isn't brought by the sync: shown now, even if it
      // was you, on another device
      var assignedTo = f.googleIds && f.googleIds[row.id];
      if (was && assignedTo && (was.assignee || null) !== (row.assignee || null) && window.showAssignee) showAssignee(shown, assignedTo, row.assignee || null);
      if (!theirs) return;
      // Shown as your Google list: shown at once (see heardTask in tasks.js), then again
      // once the server has brought your Google list up to date. New tasks, and moves,
      // wait for that: they're not in your Google list yet.
      var googleId = f.googleIds && f.googleIds[row.id];
      if (!was && !row.deleted_at && window.heardAdded) heardAdded(shown, row.updated_by, row.id, row.title || '');
      if (googleId && window.heardTask) {
        heardTask(shown, googleId, { title: row.title || '', notes: row.notes || '', due: row.due || '', deadline: row.deadline || '', status: row.status,
          completed: row.completed, deleted: !!row.deleted_at, by: row.updated_by, at: row.updated });
      }
      poke(shown, function() { var card = cardFor(shown); if (card.length && card[0].loaded) reloadSoon(card); });
      return;
    }
    f.stale = true;
    show(f);
  }

  // ---- Changes as they're made, ahead of the sync

  // A change you made to your Google list for a shared list, Google having said yes: the
  // others' open pages are told at once (see heardLive), as the sync takes a few seconds
  // to reach their Google lists. A task is named by its id on the server or, until the
  // sync has given a new one an id there, by its id in your Google list (key). Moves to
  // or from another list, and changes to tasks the server doesn't know yet, wait for the
  // sync.
  function told(method, path, result) {
    var m = path.match(/^lists\/([^/?]+)\/tasks(?:\/([^/?]+))?(\/move)?(?:\?(.*))?$/);
    var hub = m && linked[decodeURIComponent(m[1])], f = hub && known[hub];
    if (!f || !f.wire || !f.hubIds || !me) return;
    var query = {}, task = m[2] && decodeURIComponent(m[2]);
    $.each((m[4] || '').split('&'), function(i, pair) {
      var kv = pair.split('=');
      if (kv[0]) query[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || '');
    });
    if (query.destinationTasklist) return;
    var ref = task ? refOf(f, task) : null, parent = refOf(f, query.parent), previous = refOf(f, query.previous);
    if (method === 'POST' && !task) {
      if (!result || !result.id || parent === undefined || previous === undefined) return;
      if (result.status === 'completed') return; // one moved here: they show open tasks as they arrive
      (f.made || (f.made = {}))[result.id] = Date.now();
      return say(f, { op: 'add', ref: { key: result.id }, parent: parent, previous: previous, change: fieldsOf(result) });
    }
    if (!ref) return;
    if (method === 'POST' && m[3]) {
      if (parent === undefined || previous === undefined) return;
      return say(f, { op: 'move', ref: ref, parent: parent, previous: previous });
    }
    if (method === 'DELETE') return say(f, { op: 'change', ref: ref, change: { deleted: true } });
    if ((method === 'PATCH' || method === 'PUT') && result) say(f, { op: 'change', ref: ref, change: fieldsOf(result) });
  }

  // A task of yours as the others know it: null for none, undefined if they can't yet
  function refOf(f, googleId) {
    if (!googleId) return null;
    if (f.hubIds[googleId]) return { id: f.hubIds[googleId] };
    if (f.made && f.made[googleId]) return { key: googleId };
    return undefined;
  }

  function fieldsOf(task) {
    return { title: task.title || '', notes: task.notes || '', due: task.due || '', deadline: deadlineDay(task.deadline), status: task.status, completed: task.completed || null };
  }

  function say(f, message) {
    message.by = me;
    try {
      f.wire.send({ type: 'broadcast', event: 'task', payload: message }).then(null, function() {});
    } catch (e) { /* the sync brings it anyway */ }
  }

  // New tasks of yours the sync has now given an id on the server: the others are told,
  // so that what they show for them meanwhile gives way to the real thing.
  function madeKnown(hub) {
    var f = known[hub], keys = f && f.made ? Object.keys(f.made) : [];
    if (!keys.length || !client() || !f.hubIds) return;
    answer(db.from('google_copy_tasks').select('task_id,google_id').eq('list_id', hub).eq('user_id', me).in('google_id', keys), function(rows) {
      $.each(rows || [], function(i, r) {
        if (!f.made[r.google_id]) return;
        delete f.made[r.google_id];
        f.hubIds[r.google_id] = r.task_id;
        f.googleIds[r.task_id] = r.google_id;
        say(f, { op: 'made', ref: { key: r.google_id }, id: r.task_id });
      });
      $.each(f.made, function(key, when) { if (Date.now() - when > 60000) delete f.made[key]; });
    });
  }

  // Someone else's change, told by their page a moment ago (see told): shown at once in
  // your Google list as shown (see heardTask and the rest in tasks.js), and again once
  // the sync has brought it to your Google list. Shown from the server instead, a list
  // has their changes as they reach the server, which is as soon.
  function heardLive(f, message) {
    var shown = visibleId(f.id), by = message.by;
    if (isCloud(shown) || !f.googleIds || !by || by === me || !window.heardTask) return;
    // Not from someone who can only view it, whose page is from before there were viewers:
    // what they changed in their Google list is put back, and reaches no one
    if (f.people && f.people[by] && f.people[by].role === 'reader') return;
    var ref = rowRef(f, by, message.ref), change = message.change || {};
    var parent = message.parent ? rowRef(f, by, message.parent) : null, previous = message.previous ? rowRef(f, by, message.previous) : null;
    if (!ref || parent === undefined || previous === undefined) return; // not here yet: the sync brings it
    if (message.op === 'add' && ref.arriving) heardNew(shown, ref.arriving, change, parent, previous, by);
    else if (message.op === 'move') heardMove(shown, ref, parent, previous);
    else if (message.op === 'made' && ref.arriving && typeof message.id === 'string') heardMade(shown, ref, message.id);
    else if (message.op === 'change') {
      heardTask(shown, ref, { title: String(change.title || ''), notes: String(change.notes || ''), due: String(change.due || ''),
        deadline: change.deadline === undefined ? undefined : String(change.deadline || ''), // (a page from before shared lists had them doesn't say)
        status: change.status, completed: change.completed, deleted: !!change.deleted, by: by, at: new Date().toISOString() });
    }
  }

  // Their name for a task, as found here: { id } of yours in Google, or { arriving } for
  // one of theirs still on its way. undefined if it isn't here.
  function rowRef(f, by, ref) {
    if (!ref) return undefined;
    if (typeof ref.id === 'string') return f.googleIds[ref.id] ? { id: f.googleIds[ref.id] } : undefined;
    if (typeof ref.key === 'string') return { arriving: by + ':' + ref.key };
    return undefined;
  }

  // Your id in Google for a task of a shared list, by its id on the server
  function googleIdOf(listId, taskId) {
    var hub = hubOf(listId), f = hub && known[hub];
    return (f && f.googleIds && f.googleIds[taskId]) || null;
  }

  function reloadSoon(card) {
    if (!reload(card)) setTimeout(function() { reloadSoon(card); }, 1000); // not while you're typing in it
  }

  function refresh(f) {
    if (!f.tasks || f.gone) return;
    if (f.queue.length) {
      f.behind = true;
      return;
    }
    fetchTasks(f, function(changed) { if (changed) show(f); }, function() {});
  }

  // Show what others changed, unless that would get in the way: then try again soon.
  function show(f) {
    if (f.list.renamed) {
      f.list.renamed = false;
      showLists();
    }
    if (!f.stale) return;
    var shown = visibleId(f.id);
    if (!isCloud(shown)) { // your Google list: once the server has brought it up to date
      f.stale = false;
      var mine = cardFor(shown);
      if (mine.length && mine[0].loaded) poke(shown, function() { reloadSoon(mine); });
      return;
    }
    var card = cardFor(f.list.id);
    if (!card.length || !card[0].loaded) {
      f.stale = false;
      return;
    }
    if (reload(card)) f.stale = false;
    else setTimeout(function() { show(f); }, 1000);
  }

  // Deleted, or you're no longer in it.
  function lost(f) {
    if (f.gone) return;
    f.gone = true;
    unlisten(f);
    var shown = visibleId(f.id);
    lists = $.grep(lists, function(list) { return list.id !== f.list.id && list.id !== shown; });
    showLists();
    showMessage('“' + f.list.title + '” was deleted, or is no longer shared with you.', null, null, 8000);
  }

  // Back to the page after a while, or back online: save what's waiting, and catch up.
  function check() {
    if (!signedIn() || document.hidden || !db) return;
    $.each(known, function(id, f) {
      if (f.gone || !f.tasks) return;
      if (f.queue.length) return pump(f);
      if (!f.live) refresh(f);
    });
    // Changes made in Google's own apps reach the server within a minute; this is now
    $.each(linked, function(tasklist) {
      var card = cardFor(tasklist);
      if (card.length) poke(tasklist, function(answer) { if (answer && card[0].loaded) reloadSoon(card); });
    });
  }

  // ---- Answering as Google Tasks would

  // As Google Tasks has a task, and changedBy: who last changed it (Tab & Tick's own)
  function taskOf(row) {
    var task = { kind: 'tasks#task', id: row.id, title: row.title || '', status: row.status, position: row.position, updated: row.updated, changedBy: row.updated_by || undefined };
    $.each(['parent', 'notes', 'due', 'completed'], function(i, key) { if (row[key]) task[key] = row[key]; });
    if (row.deadline) task.deadline = deadlineOf(row.deadline); // kept as a day
    if (row.assignee) task.assignee = row.assignee; // Tab & Tick's own: see assign()
    return task;
  }

  function rowOf(task) {
    return { parent: task.parent || null, title: task.title || '', notes: task.notes || null, due: task.due || null, deadline: deadlineDay(task.deadline) || null,
      status: task.status, completed: task.completed || null, position: task.position };
  }

  function canon(tasks) {
    return JSON.stringify($.map(Object.keys(tasks).sort(), function(id) {
      var t = $.extend({}, tasks[id]);
      delete t.updated;
      t.deadline = deadlineDay(t.deadline); // only a task's own fields are compared
      return [[id, JSON.stringify(t, Object.keys(t).sort())]];
    }));
  }

  function newId() {
    return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function siblings(tasks, parent, not) {
    return $.grep($.map(tasks, function(task) { return task; }), function(task) {
      return (task.parent || '') === (parent || '') && task.id !== not;
    }).sort(function(a, b) {
      return a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : 1;
    });
  }

  // A position after previous among the parent's tasks, or first.
  function place(tasks, parent, previous, not) {
    var list = siblings(tasks, parent, not), at = -1;
    $.each(list, function(i, task) { if (task.id === previous) at = i; });
    var a = at >= 0 ? list[at].position : '', next = list[at + 1];
    return between(a, next ? next.position : null);
  }

  // A string of digits that sorts after a and before b (or anywhere after a when b is
  // null), read as the digits of a fraction. It never ends in 0, so no two differ only
  // by trailing zeros.
  function between(a, b) {
    a = a || '';
    if (b !== null && b !== undefined && b <= a) b = null; // two people put tasks in the same place
    var out = '';
    for (var i = 0; ; i++) {
      var x = i < a.length ? +a.charAt(i) : 0;
      var y = b === null || b === undefined ? 10 : i < b.length ? +b.charAt(i) : 0;
      if (y - x > 1) return out + Math.floor((x + y) / 2);
      out += x;
      if (y - x === 1) b = null; // anything after a's digits from here on is before b
    }
  }

  function request(method, path, body, done, failed) {
    var m = path.match(/^(users\/@me\/)?lists\/cloud%3A([^/?]+)(?:\/tasks(?:\/([^/?]+))?(\/move)?)?(?:\?(.*))?$/);
    if (!m) return later(failed, 400);
    var id = decodeURIComponent(m[2]), whole = !!m[1], taskId = m[3] && decodeURIComponent(m[3]);
    var q = new URLSearchParams(m[5] || '');
    if (method !== 'GET' && roles[id] === 'viewer') return later(failed, 403); // you can only view it (see tasks.js, which says so)
    if (whole && method === 'PATCH') return rename(id, (body && body.title) || '', done, failed);
    if (whole) return later(failed, 400);
    load(id, function(f) {
      var tasks = f.tasks, task = taskId && tasks[taskId], result = null;
      if (taskId && !task) return later(failed, 404);
      if (method === 'GET' && !taskId) {
        var min = q.get('updatedMin') || '';
        result = { kind: 'tasks#tasks', items: $.map(tasks, function(t) {
          if (q.get('showCompleted') === 'false' && t.status === 'completed') return null;
          if (min && (t.updated || '') < min) return null;
          return $.extend({}, t);
        }) };
      } else if (method === 'GET') {
        result = $.extend({}, task);
      } else if (method === 'POST' && !taskId) {
        var parent = q.get('parent') || undefined;
        if (parent && (!tasks[parent] || tasks[parent].parent)) return later(failed, 400);
        task = { kind: 'tasks#task', id: newId(), title: '', status: 'needsAction' };
        if (parent) task.parent = parent;
        task.position = place(tasks, parent, q.get('previous'));
        change(task, body || {});
        tasks[task.id] = task;
        save(f, { task: task.id, insert: $.extend({ list_id: f.id, id: task.id }, rowOf(task)) });
        result = $.extend({}, task);
      } else if (method === 'PATCH') {
        change(task, body || {});
        save(f, { task: task.id, update: rowOf(task) });
        result = $.extend({}, task);
      } else if (method === 'DELETE') {
        var gone = $.grep(Object.keys(tasks), function(other) { return other === taskId || tasks[other].parent === taskId; });
        $.each(gone, function(i, other) { delete tasks[other]; });
        $.each(gone, function(i, other) { save(f, { task: other, update: { deleted_at: new Date().toISOString() } }); });
      } else if (method === 'POST' && m[4]) {
        var to = q.get('parent') || undefined;
        if (q.get('destinationTasklist')) return later(failed, 400); // see move()
        if (to && (to === taskId || !tasks[to] || tasks[to].parent)) return later(failed, 400);
        task.position = place(tasks, to, q.get('previous'), taskId);
        if (to) task.parent = to;
        else delete task.parent;
        task.updated = new Date().toISOString();
        task.changedBy = me;
        save(f, { task: task.id, update: { parent: task.parent || null, position: task.position } });
        result = $.extend({}, task);
      } else {
        return later(failed, 400);
      }
      later(done, result);
    }, failed);
  }

  function change(task, body) {
    $.each(['title', 'notes', 'due', 'deadline', 'status', 'completed'], function(i, key) {
      if (!(key in body)) return;
      if (body[key] === null || body[key] === '') delete task[key];
      else task[key] = body[key];
    });
    if (!task.title) task.title = '';
    if (task.status !== 'completed') {
      task.status = 'needsAction';
      delete task.completed;
    } else if (!task.completed) task.completed = new Date().toISOString();
    task.updated = new Date().toISOString();
    task.changedBy = me;
  }

  // Moving a task between a shared list and another list: made in the one, then
  // deleted from the other, as neither the server nor Google can move it across.
  // first(copy, ok, bad), if given, does what's needed before the task's deleted from where it was.
  function move(from, taskId, to, previous, done, failed, first) {
    var base = 'lists/' + encodeURIComponent(from) + '/tasks/' + encodeURIComponent(taskId);
    send('GET', base, null, function(task) {
      var body = { title: task.title || '', notes: task.notes || null, due: task.due || null, status: task.status };
      if (task.deadline) body.deadline = task.deadline;
      if (task.status === 'completed' && task.completed) body.completed = task.completed;
      send('POST', 'lists/' + encodeURIComponent(to) + '/tasks' + (previous ? '?previous=' + encodeURIComponent(previous) : ''), body, function(made) {
        function undo(status) { // not both
          send('DELETE', 'lists/' + encodeURIComponent(to) + '/tasks/' + encodeURIComponent(made.id), null);
          failed(status);
        }
        function finish() {
          send('DELETE', base, null, function() { done(made); }, function(status) {
            if (status === 404) return done(made);
            if (status && status < 500) return undo(status);
            // No answer, so it may have been deleted all the same. The copy's only deleted
            // if it's known to be still there.
            send('GET', base, null, function(task) { task.deleted ? done(made) : undo(status); }, function(again) {
              if (again === 404) done(made);
              else failed(status);
            });
          });
        }
        if (first) first(made, finish, undo);
        else finish();
      }, failed);
    }, failed);
  }

  // ---- Saving: one change at a time, in the order made

  function save(f, op) {
    f.queue.push(op);
    pump(f);
  }

  function pump(f) {
    if (f.saving || !f.queue.length || !db) return;
    var op = f.queue[0];
    f.saving = true;
    var table = db.from('tasks');
    // A change the rules don't allow changes no rows, without a word: so the rows are asked
    // for, and if there are none, it's seen whether you can only view the list now
    var query = op.insert ? table.insert(op.insert) : table.update(op.update).eq('list_id', f.id).eq('id', op.task).select('id');
    answer(query, function(rows) {
      if (op.update && rows && !rows.length) return answer(db.from('list_members').select('role').eq('list_id', f.id).eq('user_id', me), function(r) {
        if (!r || !r[0] || r[0].role !== 'viewer') return saved(); // the task's gone, as before
        setMyRole(f.id, 'viewer');
        refused(403, '', 'only viewing');
      }, refused);
      saved();
    }, refused);
    function saved() {
      f.saving = false;
      f.queue.shift();
      said = '';
      if (f.queue.length) return pump(f);
      if (f.behind) {
        f.behind = false;
        refresh(f);
      }
    }
    function refused(status, code, why) {
      f.saving = false;
      if (status === undefined || status >= 500 || status === 401) {
        // Not reached: kept, and tried again when back online or back to the page
        var text = 'Could not save “' + f.list.title + '”.';
        if (said !== text) {
          said = text;
          lastReason = '';
          showFailure(text + ' It’ll be saved when the connection’s back.', status === 401 ? undefined : status);
        }
        return;
      }
      if (op.insert && code === '23505') { // saved already, before a lost answer
        f.queue.shift();
        return pump(f);
      }
      // Refused: perhaps the list was deleted, you were removed, or you can only view it
      // now. Show it as it is.
      f.queue = [];
      lastReason = '';
      if (status === 403 && (why === 'only viewing' || code === '42501') && roles[f.id] === 'viewer') showMessage('You can only view “' + f.list.title + '”, so that change wasn’t saved.', null, null, 6000);
      else showFailure('Could not save that change to “' + f.list.title + '”.', status);
      if (code === '42501') checkRole(f);
      fetchTasks(f, function() { f.stale = true; show(f); }, function() { start(); });
    }
  }

  // The page is closing, or this account's being left. last() makes the last changes,
  // and then all that's waiting is sent in requests that outlive the page. They're sent
  // at once, so may arrive in any order: each task's changes are put together. A new
  // task's are in what makes it, and sent too, in case it had been made already.
  function flush(last) {
    closing = true;
    try {
      last();
    } finally {
      closing = false;
    }
    var jwt = window.cloud && cloud.jwt && cloud.jwt(currentAccount());
    if (!jwt) return;
    function ask(method, query, row) {
      fetch(cloud.url + '/rest/v1/tasks' + query, { method: method, keepalive: true, body: JSON.stringify(row), headers: {
        'apikey': cloud.key, 'Authorization': 'Bearer ' + jwt, 'Content-Type': 'application/json',
        'Prefer': 'return=minimal' + (method === 'POST' ? ',resolution=ignore-duplicates' : '')
      } }).catch(function() {});
    }
    $.each(known, function(id, f) {
      var made = {}, changed = {};
      $.each(f.queue, function(i, op) {
        if (op.insert) made[op.task] = op.insert;
        else changed[op.task] = $.extend(changed[op.task] || {}, op.update);
      });
      $.each(made, function(task, row) { ask('POST', '', $.extend({}, row, changed[task])); });
      $.each(changed, function(task, row) { ask('PATCH', '?list_id=eq.' + id + '&id=eq.' + encodeURIComponent(task), row); });
    });
  }

  function unsaved() {
    return $.map(known, function(f) { return f.queue.length ? f : null; }).length > 0;
  }

  // ---- Renaming and removing lists

  function rename(id, title, done, failed) {
    if (!client()) return later(failed, 401);
    answer(db.from('lists').update({ title: title }).eq('id', id).select('id,title,owner').single(), function(row) {
      var f = know(row);
      f.list.renamed = false;
      done(f.list);
    }, failed);
  }

  // Yours is deleted, for everyone; one shared with you is left.
  function remove(listId, asked) {
    var hub = hubOf(listId);
    if (!hub) return;
    var f = entry(hub), list = f.list, mine = isCloud(listId) ? null : listId;
    if (list.owned === undefined) { // the server hasn't said whose it is yet
      if (!asked) return start(function() { remove(listId, true); });
      lastReason = '';
      return showFailure('Could not reach Tab & Tick’s server.', client() ? undefined : 401);
    }
    ask(list.owned ? {
      title: 'Delete “' + list.title + '”?',
      text: 'It’s deleted for everyone it’s shared with, from Tab & Tick and their Google Tasks, and can’t be got back.',
      button: 'Delete', danger: true
    } : {
      title: 'Leave “' + list.title + '”?',
      text: 'It’s removed from your lists and your Google Tasks. Whoever shared it can share it with you again.',
      button: 'Leave', danger: true
    }, function() {
      function gone() {
        f.gone = true;
        unlisten(f);
        lists = $.grep(lists, function(other) { return other.id !== listId; });
        delete copies[hub];
        relink();
        showLists();
        showMessage(list.owned ? 'List deleted.' : 'You’ve left “' + list.title + '”.', null, null, 4000);
        // Your Google list for it, now (the server would, within a minute)
        if (mine) send('DELETE', 'users/@me/lists/' + encodeURIComponent(mine), null, function() {}, function() {});
      }
      function failed(status) {
        lastReason = '';
        showFailure('Could not ' + (list.owned ? 'delete' : 'leave') + ' that list.', status);
      }
      if (!client()) return failed(401);
      whoAmI(function(userId) {
        answer(list.owned ? db.from('lists').delete().eq('id', f.id) :
          db.from('list_members').delete().eq('list_id', f.id).eq('user_id', userId), gone, failed);
      });
    });
  }

  // ---- Sharing

  // tabandtick.com/join/#list=<id>: it opens the iPhone or Android app if it's there
  // (see .well-known), and otherwise goes on to the site, at /#list=<id>
  // The list's link: with its key, when anyone with the link can join (see linkAccess)
  function link(listId) {
    var site = location.protocol === 'chrome-extension:' ? 'https://tabandtick.com/' : location.origin + location.pathname.replace(/[^/]*$/, '');
    var hub = hubOf(listId) || '', open = links[hub];
    return site + 'join/#list=' + encodeURIComponent(hub) + (open ? '&key=' + encodeURIComponent(open.key) : '');
  }

  // Which of your lists anyone can join with their link
  function readLinks() {
    answer(db.from('list_links').select('list_id,role,key'), function(r) {
      links = {};
      $.each(r || [], function(i, k) { links[k.list_id] = { role: k.role, key: k.key }; });
    });
  }

  // Whether anyone with the list's link can join it, as Google Docs' General access:
  // { role: editor or viewer, key }, or null when only the people added can (Restricted)
  function linkAccess(listId) {
    return links[hubOf(listId)] || null;
  }

  // Asks the server again, as it may have been changed on another device: done(linkAccess)
  function readLinkAccess(listId, done, failed) {
    var hub = hubOf(listId);
    if (!hub || !client()) return later(failed, 401);
    answer(db.from('list_links').select('role,key').eq('list_id', hub), function(rows) {
      if (rows && rows[0]) links[hub] = { role: rows[0].role, key: rows[0].key };
      else delete links[hub];
      done(links[hub] || null);
    }, failed);
  }

  // The owner lets anyone with the link join, as an editor or a viewer (role), or only the
  // people added (null). Turned on again, it's a new link. done(linkAccess)
  function setLinkAccess(listId, role, done, failed) {
    var hub = hubOf(listId);
    if (!hub || !client()) return later(failed, 401);
    answer(db.rpc('set_link_access', { l: hub, role: role || null }), function(key) {
      if (role && key) links[hub] = { role: role, key: key };
      else delete links[hub];
      done(links[hub] || null);
    }, failed);
  }

  // Joins the list with its link's key: done(your role in it). failed(404) when the link
  // doesn't let anyone join (turned off, or changed), 403 without a Google sign-in, 409 when
  // the list is full, 429 after joining too many lists with links today.
  function joinByLink(hub, key, done, failed) {
    if (!client()) return later(failed, 401);
    whoAmI(function() {
      answer(db.rpc('join_by_link', { l: hub, key: key }), done, failed);
    });
  }

  // Who's in the list: done([{ id, user, name, email, role, type, photo, pending, viaLink }]), role
  // being owner, writer (an editor) or reader (a viewer), as Google Drive has them.
  // Kept, to say who changed what: see who().
  function people(listId, done, failed) {
    var hub = hubOf(listId);
    if (!client() || !hub) return later(failed, 401);
    var f = entry(hub);
    answer(db.rpc('list_people', { l: f.id }), function(rows) {
      var all = $.map(rows || [], function(p) {
        return { id: p.email, user: p.user_id || '', name: p.name || '', email: p.email, role: p.role === 'owner' ? 'owner' : p.role === 'viewer' ? 'reader' : 'writer', type: 'user', photo: p.photo || '', pending: !p.joined, viaLink: !!p.via_link };
      });
      f.people = {};
      $.each(all, function(i, p) { if (p.user) f.people[p.user] = p; });
      $.each(rows || [], function(i, p) { if (me && p.user_id === me) setMyRole(f.id, p.role); });
      done(all);
    }, failed);
  }

  // Gives a task in a shared list to one of its people, by their user id, or to no one
  // (null). Kept only here, as Google Tasks can't be told: see …_assignees.sql, which
  // also tells them. taskId is as the list's shown: your Google list's, or the server's.
  // done(), or failed(status): 409 if the server doesn't know the task yet (a new one,
  // until the sync has brought it). ifFree: only if it's no one's, or already that person's
  // (a task given to you as you make it, asked for again till the server has it): if
  // someone has given it to another meanwhile, failed(412, theirs), and it stays theirs.
  function assign(listId, taskId, user, done, failed, ifFree) {
    var hub = hubOf(listId), f = hub && known[hub];
    if (!f || !f.tasks || !client()) return later(failed, 401);
    if (isCloud(listId)) {
      if (!f.tasks[taskId]) return later(failed, 409);
      var theirs = f.tasks[taskId].assignee; // (this page has every change to a list it shows, in order)
      if (ifFree && theirs && theirs !== user) return later(failed, 412, theirs);
      setAssignee(f, taskId, user);
      save(f, { task: taskId, update: { assignee: user || null } }); // in order with the rest
      return later(done);
    }
    if (!f.hubIds) return later(failed, 409);
    if (f.hubIds[taskId]) return assignOnServer(f, f.hubIds[taskId], user, done, failed, ifFree);
    // Not known when the list was shown: one someone else added since, which the sync
    // may well have brought to your Google list by now (see annotate)
    answer(db.from('google_copy_tasks').select('task_id,google_id').eq('list_id', f.id).eq('user_id', me).eq('google_id', taskId), function(rows) {
      var r = rows && rows[0];
      if (!r || !r.task_id) return failed(409);
      f.hubIds[r.google_id] = r.task_id;
      if (f.googleIds) f.googleIds[r.task_id] = r.google_id;
      assignOnServer(f, r.task_id, user, done, failed, ifFree);
    }, failed);
  }

  function assignOnServer(f, id, user, done, failed, ifFree) {
    var task = f.tasks[id], was = task && task.assignee;
    setAssignee(f, id, user);
    var undo = function() { if (task && f.tasks[id] === task) setAssignee(f, id, was); }; // not one heard since
    // Not a task deleted meanwhile: nothing would show it. If ifFree, the server decides,
    // as only it knows for sure who has it now
    var query = db.from('tasks').update({ assignee: user || null }).eq('list_id', f.id).eq('id', id).is('deleted_at', null);
    if (ifFree && user) query = query.or('assignee.is.null,assignee.eq.' + user);
    answer(query.select('id'), function(rows) {
      if (rows && rows.length) return done();
      undo();
      if (!ifFree) return failed(409);
      // Not there yet, or someone else's
      answer(db.from('tasks').select('assignee').eq('list_id', f.id).eq('id', id).is('deleted_at', null), function(rows) {
        var theirs = rows && rows[0] && rows[0].assignee;
        if (theirs && theirs !== user) failed(412, theirs);
        else failed(409);
      }, function(status) { failed(status); }); // (not its error code, which isn't whose)
    }, function(status) {
      undo();
      failed(status);
    });
  }

  function setAssignee(f, id, user) {
    var task = f.tasks[id];
    if (!task) return; // not heard of yet: it comes with who it's for
    if (user) task.assignee = user;
    else delete task.assignee;
  }

  // The person with that user id in a list, if known.
  function who(listId, user) {
    var f = known[hubOf(listId)];
    return (f && f.people && f.people[user]) || null;
  }

  // ---- Siri: keys for the shortcut that adds tasks (see supabase/functions/voice)

  // Yours: done([{ id, tasklist, label, created_at, last_used_at }])
  function voiceKeys(done, failed) {
    if (!client()) return later(failed, 401);
    answer(db.from('voice_keys').select('id,tasklist,label,created_at,last_used_at').order('created_at'), done, failed);
  }

  // A new one, given this once: done({ id, key }). label says where it's used, if Tab
  // & Tick made it there ('iPhone app'). app: the phone app's own key, which its
  // home-screen widget also uses to show a list (supabase/functions/widget).
  // failed(status, code, why), why being 'no_google' if the server doesn't have your
  // Google sign-in to add tasks with.
  function makeVoiceKey(tasklist, label, done, failed, app) {
    if (!client()) return later(failed, 401);
    var args = { tasklist: tasklist || null, label: label || null };
    if (app) args.app = true;
    answer(db.rpc('make_voice_key', args), done, failed);
  }

  // The list they add to, for all your keys (one per device, but one choice)
  function setVoiceList(tasklist, done, failed) {
    if (!client()) return later(failed, 401);
    answer(db.from('voice_keys').update({ tasklist: tasklist || null }).not('id', 'is', null), done, failed);
  }

  function removeVoiceKey(id, done, failed) {
    if (!client()) return later(failed, 401);
    answer(db.from('voice_keys').delete().eq('id', id), done, failed);
  }

  // ---- The order of your lists, kept so it's the same on all your devices

  // done({ ids, at }), at being when it was kept; or done(null) if none is
  function listOrder(done, failed) {
    if (!client()) return later(failed, 401);
    answer(db.from('list_orders').select('list_ids,updated_at').limit(1), function(rows) {
      var row = rows && rows[0];
      done(row ? { ids: row.list_ids || [], at: row.updated_at } : null);
    }, failed);
  }

  // done(at): when it was kept
  function setListOrder(ids, done, failed) {
    if (!client()) return later(failed, 401);
    answer(db.rpc('set_list_order', { ids: ids }), done, failed);
  }

  // ---- A task's own reminder time (see …_task_reminders.sql)

  // done({ <task id>: minutes after midnight }, { <task id>: days before its date, for those
  // reminded of on a day before it (…_remind_days_before.sql) })
  function taskTimes(done, failed) {
    if (!client()) return later(failed, 401);
    answerAll('task', function() { return db.from('task_reminders').select('task,at_minute,days_before', { count: 'exact' }); }, function(rows) {
      var times = {}, days = {};
      $.each(rows, function(i, row) {
        times[row.task] = row.at_minute;
        if (row.days_before) days[row.task] = row.days_before;
      });
      done(times, days);
    }, failed);
  }

  // minute: after midnight, or null to take the time off. days: how many days before the
  // task's date to remind of it (0 on the day), or undefined to keep it as it is.
  function setTaskTime(tasklist, task, minute, done, failed, days) {
    if (!client()) return later(failed, 401);
    var args = { tasklist: tasklist, task: task, at_minute: minute };
    if (days !== undefined && minute !== null) args.days_before = days;
    answer(db.rpc('set_task_reminder', args), done, failed);
  }

  // Adds their email, as an editor or a viewer. They see the list when they next open
  // Tab & Tick with it, and are emailed and notified, unless quiet (Notify people
  // unticked: see …_share_notices.sql). Someone in it already keeps their role, unless
  // you're its owner: then it's the one chosen, as in Google Docs. done(added): whether
  // they're new to it (only then are they told).
  function invite(listId, email, role, done, failed, quiet) {
    if (!client()) return later(failed, 401);
    role = role === 'viewer' ? 'viewer' : 'editor';
    var hub = hubOf(listId), row = { list_id: hub, email: email.toLowerCase(), role: role };
    if (quiet) row.notify = false; // only said when unticked: ticked is the server's own default
    answer(db.from('list_members').insert(row), function() { told(); done(true); }, function(status, code) {
      if (code !== '23505') return failed(status);
      if (roles[hub] !== 'owner') return done(false); // invited already
      setRole(listId, email, role, function() { done(false); }, function() { done(false); });
    });
    function told() { var f = known[hub]; if (f) sayPeople(f); }
  }

  // The owner makes someone an editor or a viewer (see set_role in …_viewers.sql)
  function setRole(listId, email, role, done, failed) {
    var hub = hubOf(listId);
    if (!client() || !hub) return later(failed, 401);
    answer(db.rpc('set_role', { l: hub, email: email.toLowerCase(), role: role }), function() {
      var f = known[hub];
      if (f) sayPeople(f);
      done();
    }, failed);
  }

  // The owner makes someone who has opened the list its owner, and is an editor then (see
  // make_owner in …_make_owner.sql). The server tells them, on their phones and browsers.
  function makeOwner(listId, email, done, failed) {
    var hub = hubOf(listId);
    if (!client() || !hub) return later(failed, 401);
    answer(db.rpc('make_owner', { l: hub, email: email.toLowerCase() }), function() {
      var f = known[hub];
      roles[hub] = 'editor'; // not through setMyRole: you know, as you did it
      if (f) {
        f.list.owned = false;
        f.list.viewOnly = false;
        sayPeople(f);
      }
      relink();
      done();
    }, failed);
  }

  // Tells the others' open pages that who's in the list, or what they can do, has changed
  function sayPeople(f) {
    if (!f.wire || !f.joined) return;
    try {
      f.wire.send({ type: 'broadcast', event: 'people', payload: { by: me } }).then(null, function() {});
    } catch (e) { /* they find out when they next come back to the page */ }
  }

  function uninvite(listId, email, done, failed) {
    if (!client()) return later(failed, 401);
    var hub = hubOf(listId);
    answer(db.from('list_members').delete().eq('list_id', hub).eq('email', email), function() {
      if (known[hub]) sayPeople(known[hub]);
      done();
    }, failed);
  }

  return self;
})();
