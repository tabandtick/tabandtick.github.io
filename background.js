// The Chrome extension's reminders, as the website's and the phone apps' come from Tab &
// Tick's server: at the time chosen (9:00 to start), a notification for each open task
// due that day, in every account you use here. What's due is what the page last saw of
// your lists, which it saves whenever they change (reminders.js: reminderTasks, and
// reminderChoice); nothing goes to a server. Chrome shows them only once you've let it:
// "notifications" is an optional permission, asked for by Turn on.

var ALONE = 3; // up to this many due tasks get one each; more get one for them all

function today() {
  var d = new Date();
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
}

// The next alarm at the time chosen, or now if that was under two hours ago and today's
// haven't been shown (Chrome was closed then)
function schedule() {
  chrome.storage.local.get(['reminderChoice', 'remindedOn'], function(got) {
    var choice = got.reminderChoice || { on: true, at: 540 };
    chrome.alarms.clear('remind', function() {
      if (!choice.on) return;
      var now = new Date(), minutes = now.getHours() * 60 + now.getMinutes();
      if (got.remindedOn !== today() && minutes >= choice.at && minutes < choice.at + 120) return remind();
      var next = new Date(now);
      next.setHours(Math.floor(choice.at / 60), choice.at % 60, 0, 0);
      if (next <= now) next.setDate(next.getDate() + 1);
      chrome.alarms.create('remind', { when: next.getTime() });
    });
  });
}

function remind() {
  chrome.storage.local.get(['reminderTasks', 'reminderChoice', 'remindedOn'], function(got) {
    var day = today(), choice = got.reminderChoice || { on: true, at: 540 };
    if (!choice.on || got.remindedOn === day) return schedule();
    chrome.storage.local.set({ remindedOn: day }, schedule);
    if (!chrome.notifications) return; // not allowed to show them
    var due = [], all = got.reminderTasks || {};
    Object.keys(all).forEach(function(email) {
      (all[email] || []).forEach(function(t) { if (t.day === day) due.push(Object.assign({ email: email }, t)); });
    });
    if (due.length <= ALONE) {
      due.forEach(function(t) {
        chrome.notifications.create('task ' + JSON.stringify([t.email, t.list, t.task]), {
          type: 'basic', iconUrl: 'icons/icon-128.png', title: t.title, message: (t.deadline ? 'Deadline today' : 'Due today') + (t.listTitle ? ' · ' + t.listTitle : ''), priority: 1
        });
      });
    } else {
      var lists = {};
      due.forEach(function(t) { lists[t.list] = true; });
      var one = Object.keys(lists).length === 1 ? due[0] : null;
      chrome.notifications.create('task ' + JSON.stringify([one ? one.email : '', one ? one.list : '', '']), {
        type: 'basic', iconUrl: 'icons/icon-128.png', title: due.length + ' tasks due today',
        message: due.slice(0, 3).map(function(t) { return t.title; }).join(', ') + ' and ' + (due.length - 3) + ' more', priority: 1
      });
    }
  });
}

// Clicked: a new tab, on its task
function opened(id) {
  if (id.indexOf('task ') !== 0) return;
  var what = [];
  try { what = JSON.parse(id.slice(5)); } catch (e) { /* not ours */ }
  var q = new URLSearchParams();
  if (what[1]) q.set('list', what[1]);
  if (what[2]) q.set('task', what[2]);
  chrome.tabs.create({ url: chrome.runtime.getURL('index.html') + (q.toString() ? '?' + q : '') });
  chrome.notifications.clear(id);
}

function listen() {
  if (chrome.notifications && !chrome.notifications.onClicked.hasListener(opened)) chrome.notifications.onClicked.addListener(opened);
}

chrome.alarms.onAlarm.addListener(function(alarm) { if (alarm.name === 'remind') remind(); });
chrome.runtime.onStartup.addListener(schedule);
chrome.runtime.onInstalled.addListener(schedule);
chrome.storage.onChanged.addListener(function(changes, area) { if (area === 'local' && changes.reminderChoice) schedule(); });
chrome.permissions.onAdded.addListener(listen);
listen();
