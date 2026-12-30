// ---- Reminders: on the day a task is due, at 9:00 unless you choose another time, as
// Google's own apps do. They're on to start with, and can be turned off or moved in
// Reminders, in the account menu; the choice is the account's, on every device. Being told
// when someone assigns you a task in a shared list has a switch of its own there, on to
// start with, and so has being told when someone shares a list with you: each can be on
// without the others. All come to the same phones and browsers, so this device says it
// takes them whichever is on, and nothing here stops it taking them but logging out
// (forget).
//
// Tab & Tick's server sends them (supabase/functions/_shared/reminders.ts), reading what's
// due from Google Tasks then, to each phone and browser that's said it takes them, at
// that time where it is. Here, each tells the server so:
//   in the phone app, the app has asked the phone for permission, and gives the page its
//   address from Apple or Google ({ type: 'push', kind, token }: see auth.js)
//   in a browser, once you've let it show notifications (asked once, by a message), the
//   browser gives an address of its own (Web Push), which sw.js listens on
//   in the Chrome extension, the extension reminds by itself instead (background.js),
//   from the tasks with dates the page last saw, and nothing goes to the server
//
//   reminders.start()       the account's lists are shown: say this device takes them
//   reminders.fromApp(m)    the app's { kind, token }
//   reminders.here()        this device, as last said to the server: logging out says so
//                           (cloud.signOut), and it takes no more for that account
//   reminders.forget(email, last)  logging out of that account here (last: of the last one)
//   reminders.show()        the Reminders dialog
//   reminders.choice()      the account's choice, as last known here (see choice)
//   reminders.saw(copy)     (in the extension) the account's tasks as kept (see kept)
var reminders = (function() {
  // The server's public key, which browsers' push services check its messages against
  var VAPID = 'BLfZfgHI-4pZ6tHJ-Eej1XBQiQ6QainiXVaSRRpfkSzmNGZ2QmlusMpYtm-MXKngVO3xmU5uHrIBVdecB-SA-Qo';
  var ASK = 'Get a reminder on the day a task is due?';
  var ASK_TOLD = 'Get a notification when someone assigns you a task?';
  var ASK_SHARED = 'Get a notification when someone shares a list with you?';
  var app = null;      // the phone app's { kind, token }
  var here = null;     // { kind, address }, as last said to the server
  var allowed = true;  // whether the server may read the account's tasks, as it last said
  var extension = !!(window.chrome && chrome.identity && chrome.identity.getAuthToken && chrome.storage); // as auth.js tells

  function choiceKey(email) { return 'tabandtick-reminders:' + (email || currentAccount()); }

  // The account's choice, as last known here: { on, at, assigned, shared } (at: minutes
  // after midnight; assigned: whether to be told when someone assigns you a task, there only
  // once the server has said, as one from before …_assign_notices_switch.sql doesn't know
  // it; shared: when someone shares a list with you, likewise for …_share_notices.sql)
  function choice(value) {
    var c = stored(choiceKey(), value);
    return c && typeof c.at === 'number' ? c : { on: true, at: 540 };
  }

  // Whether being told when someone assigns you a task, or shares a list with you, is on,
  // and shows (see showChoice), so a browser can be asked to show them with reminders off
  function toldHere(c) {
    return assignedHere(c) || (!extension && c.shared === true);
  }

  function assignedHere(c) {
    return !extension && c.assigned === true && inShared();
  }

  function zone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; }
  }

  function canPush() {
    return !inApp && !extension && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!window.cloud;
  }

  // Tells the server, as this account: done(answer) or done(null)
  function tell(body, done) {
    var email = currentAccount();
    if (!email || !window.cloud || !cloud.reminders) return done && done(null);
    if (body.device) here = { kind: body.device.kind, address: body.device.address };
    cloud.reminders(email, body, function(answer) {
      if (answer && email === currentAccount()) {
        choice({ on: answer.on, at: answer.at, assigned: answer.assigned, shared: answer.shared });
        allowed = answer.allowed !== false;
        showChoice();
      }
      if (done) done(answer);
    });
  }

  function key() {
    var raw = atob(VAPID.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, function(c) { return c.charCodeAt(0); });
  }

  // This browser's push address: done({ kind, address, keys }) or done(null). Only asks for
  // one (subscribe) once notifications are allowed.
  function browserDevice(done) {
    if (!canPush() || Notification.permission !== 'granted') return done(null);
    navigator.serviceWorker.ready.then(function(sw) {
      return sw.pushManager.getSubscription().then(function(had) {
        return had || sw.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key() });
      });
    }).then(function(sub) {
      var json = sub && sub.toJSON();
      done(json && json.endpoint ? { kind: 'web', address: json.endpoint, keys: json.keys } : null);
    }, function() { done(null); });
  }

  function thisDevice(done) {
    if (app) return done({ kind: app.kind, address: app.token });
    browserDevice(done);
  }

  function start() {
    if (!currentAccount()) return; // loadProfile calls again, once it's known
    showChoice();
    if (extension) return askOnce();
    thisDevice(function(device) {
      if (device) return tell({ device: $.extend(device, { zone: zone() }) }, afterTold);
      tell({}, afterTold); // the choice, and whether the server may read the tasks
      askOnce();
    });
  }

  function afterTold(answer) {
    if (answer && answer.on && answer.allowed === false) askToAllowReminders();
  }

  // Once, in a browser that's never been asked: a message to turn them on, as a browser
  // only asks for permission when you click something. With reminders off, it's asked for
  // being told of tasks given to you, if that's on and you're in a shared list, or else of
  // lists shared with you, if that's on (not in the extension, which isn't told: only
  // phones and browsers are).
  function askOnce() {
    var c = choice();
    if (!(c.on || toldHere(c)) || stored('tabandtick-reminders-asked')) return;
    if (extension ? !chrome.permissions : !(canPush() && Notification.permission === 'default')) return;
    if (extension && notificationsAllowed === true) return;
    if (extension && notificationsAllowed === null) return checkExtension(askOnce);
    stored('tabandtick-reminders-asked', true);
    showMessage(c.on ? ASK : assignedHere(c) ? ASK_TOLD : ASK_SHARED, 'Turn on', function() { turnOnHere(null, !c.on); }, 30000);
  }

  function inShared() {
    return !!(window.anyShared && anyShared());
  }

  // The extension may show notifications only once you've said so (optional_permissions)
  var notificationsAllowed = null;
  function checkExtension(then) {
    if (!chrome.permissions) return;
    chrome.permissions.contains({ permissions: ['notifications'] }, function(yes) {
      notificationsAllowed = !!yes;
      if (then) then();
    });
  }

  // From a click: lets this browser show them, and says so to the server. In the dialog,
  // with reminders off, that's taken to mean reminders, unless being told of tasks given to
  // you shows as on (being told of lists shared with you is on for nearly everyone, so
  // doesn't count). told: it was asked about being told, so reminders stay as they are.
  function turnOnHere(then, told) {
    if (extension) {
      return chrome.permissions.request({ permissions: ['notifications'] }, function(yes) {
        notificationsAllowed = !!yes;
        if (yes && !choice().on) setChoice(true, choice().at);
        showHere();
        if (then) then();
      });
    }
    if (!canPush()) return;
    Notification.requestPermission().then(function(answer) {
      if (answer !== 'granted') return showHere();
      if (!choice().on && !told && !assignedHere(choice())) setChoice(true, choice().at);
      browserDevice(function(device) {
        if (device) tell({ device: $.extend(device, { zone: zone() }) }, afterTold);
        showHere();
        if (then) then();
      });
    });
  }

  var REMINDERS_ALLOW = 'For reminders, Tab & Tick needs your permission to see which tasks are due.';
  var askedAllow = false;
  function askToAllowReminders() {
    if (askedAllow || !auth.allowServer) return;
    askedAllow = true;
    showMessage(REMINDERS_ALLOW, 'Allow', allowNow, 30000);
  }

  function allowNow() {
    allowServer(function() { tell({}, function() { showHere(); }); });
  }

  function setChoice(on, at) {
    choice($.extend(choice(), { on: on, at: at }));
    showChoice();
    if (extension) return saveForExtension();
    tell({ on: on, at: at });
  }

  // Being told when someone assigns you a task, or shares a list with you: the server's to
  // know (the extension isn't told, and doesn't show the switches)
  function setTold(change) {
    choice($.extend(choice(), change));
    showChoice();
    tell(change);
  }

  // The server's told by logging out (here()). In the extension, that account's tasks go;
  // in a browser logged out of altogether, its push address too, so none can come.
  function forget(email, last) {
    if (extension) {
      try { chrome.storage.local.get('reminderTasks', function(got) {
        var all = (got && got.reminderTasks) || {};
        delete all[email];
        chrome.storage.local.set({ reminderTasks: all });
      }); } catch (e) { /* not there */ }
      return;
    }
    if (!last || !canPush()) return;
    here = null;
    navigator.serviceWorker.ready.then(function(sw) { return sw.pushManager.getSubscription(); })
      .then(function(sub) { return sub && sub.unsubscribe(); }).catch(function() { /* it goes when the server next sends to it */ });
  }

  // ---- The dialog

  function hhmm(at) {
    return ('0' + Math.floor(at / 60)).slice(-2) + ':' + ('0' + at % 60).slice(-2);
  }

  // The switch for being told of tasks given to you shows once the server has said it has
  // one, and while you're in a shared list; the one for lists shared with you, once the
  // server has said it has it
  function showChoice() {
    var c = choice(), dialog = $('#reminders');
    dialog.find('.reminders-on').prop('checked', c.on);
    var time = dialog.find('.reminders-at');
    if (!time.is(':focus')) time.val(hhmm(c.at));
    time.prop('disabled', !c.on);
    dialog.find('.reminders-assigned').prop('checked', c.assigned === true);
    dialog.find('.reminders-told').prop('hidden', extension || typeof c.assigned !== 'boolean' || !inShared());
    dialog.find('.reminders-shared').prop('checked', c.shared === true);
    dialog.find('.reminders-shares').prop('hidden', extension || typeof c.shared !== 'boolean');
    $('#reminders-button .reminders-when').text(c.on ? hhmm(c.at) : 'Off');
  }

  // What this phone or browser does with them
  function showHere() {
    var here = $('#reminders .reminders-here'), button = here.find('button').hide().off('click'), say = here.find('span');
    function offer(text, label, action) {
      say.text(text);
      if (label) button.text(label).show().on('click', action);
    }
    if (!allowed && !extension && choice().on) return offer('Tab & Tick needs your permission to see which tasks are due.', auth.allowServer ? 'Allow' : '', allowNow);
    if (inApp) {
      return offer(app ? 'This device gets them.' : inApp.reminds ? 'To get them on this phone, allow notifications for Tab & Tick in its settings.'
        : 'To get them on this phone, update Tab & Tick’s app.');
    }
    if (extension) {
      if (notificationsAllowed === null) return checkExtension(showHere);
      return notificationsAllowed ? offer('Chrome shows them on this computer, from your lists as they were when you last opened a new tab.')
        : offer('Chrome can show them on this computer.', 'Turn on', function() { turnOnHere(); });
    }
    if (!canPush()) {
      return offer(/iPhone|iPad/.test(navigator.userAgent) ? 'To get them on this iPhone, use Tab & Tick’s app, or add this page to your Home Screen.'
        : 'This browser can’t get them. Your phone can, with Tab & Tick’s app.');
    }
    if (Notification.permission === 'granted') return offer('This browser gets them too.');
    if (Notification.permission === 'denied') return offer('This browser’s notifications are blocked for Tab & Tick. Allow them in its settings for this site.');
    offer('This browser can get them too.', 'Turn on', function() { turnOnHere(); });
  }

  function show() {
    closeMenu();
    var dialog = $('#reminders');
    showChoice();
    showHere();
    dialog.find('.reminders-on').off('change').on('change', function() { setChoice(this.checked, choice().at); });
    dialog.find('.reminders-assigned').off('change').on('change', function() { setTold({ assigned: this.checked }); });
    dialog.find('.reminders-shared').off('change').on('change', function() { setTold({ shared: this.checked }); });
    dialog.find('.reminders-at').off('change').on('change', function() {
      var m = /^(\d\d):(\d\d)/.exec(this.value);
      if (m) setChoice(choice().on, +m[1] * 60 + +m[2]);
    });
    dialog.find('.close').off('click').on('click', function() { dialog[0].close(); });
    dialog[0].showModal();
    if (!extension) tell({}, function() { showHere(); }); // as it is now, set on another device perhaps
  }

  // ---- In the extension: background.js reminds from what's saved here, for each account
  // you use: the open tasks due in the next few weeks, and the choice

  var savedFor = null;
  function saw(copy) {
    if (!extension || !copy || !copy.lists) return;
    var soon = new Date(Date.now() + 35 * 86400000).toISOString().slice(0, 10), due = [], me = shared.me();
    $.each(copy.lists, function(i, list) {
      if (shared.viewOnly(list.id)) return; // a shared list you can only view: no reminders, as the server sends none (see assigned_elsewhere)
      if (shared.muted(list.id)) return; // nor one you've muted (…_mute_lists.sql)
      $.each(copy.tasks[list.id] || [], function(j, t) {
        if (t.assignee && me && t.assignee !== me) return; // in a shared list, someone else's to be reminded of
        var day = (t.due || '').slice(0, 10), title = $.trim(t.title || '');
        if (day && title && day <= soon) due.push({ list: list.id, listTitle: list.title || '', task: t.id, title: title.slice(0, 200), day: day });
        var by = deadlineDay(t.deadline); // on its deadline's day too, unless that's the same day
        if (by && by !== day && title && by <= soon) due.push({ list: list.id, listTitle: list.title || '', task: t.id, title: title.slice(0, 200), day: by, deadline: true });
      });
    });
    savedFor = { email: copy.email, due: due };
    saveForExtension();
  }

  function saveForExtension() {
    if (!extension) return;
    try {
      chrome.storage.local.get('reminderTasks', function(got) {
        var all = (got && got.reminderTasks) || {};
        if (savedFor) all[savedFor.email] = savedFor.due;
        chrome.storage.local.set({ reminderTasks: all, reminderChoice: { on: choice().on, at: choice().at } }); // reminders only
      });
    } catch (e) { /* not there */ }
  }

  return {
    start: start,
    fromApp: function(message) {
      if (!message || !/^(ios|android)$/.test(message.kind) || !message.token) return;
      app = { kind: message.kind, token: String(message.token) };
      if (currentAccount()) tell({ device: { kind: app.kind, address: app.token, zone: zone() } }, afterTold);
    },
    here: function() { return here; },
    forget: forget,
    show: show,
    saw: saw,
    choice: choice
  };
})();
