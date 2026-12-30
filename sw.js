// So the website opens without a connection. Its own files are fetched as usual and
// kept; when the network fails, the kept copy is used. Nothing else is touched: your
// tasks go to and from Google as before, and aren't kept here. It also shows reminders
// sent to this browser (see reminders.js), and opens their task when one's clicked.
var CACHE = 'tabandtick-app';
var FILES = ['./', 'index.html', 'style.css', 'theme.js', 'jquery.js', 'auth.js', 'script.js', 'taskpage.js', 'tasks.js', 'shared.js', 'reminders.js', 'import.js', 'supabase.js', 'cloud.js',
  'site.css', 'app.webmanifest', 'icons/logo.svg', 'icons/icon-32.png', 'icons/icon-192.png', 'icons/apple-touch-icon.png'];
// Kept once they've been shown, rather than fetched for everyone: the home page's still
// pictures of its demo, which show in place of the video (that isn't kept) without one
var SEEN = ['img/demo-light-poster.png', 'img/demo-dark-poster.png'];

self.addEventListener('install', function(event) {
  event.waitUntil(caches.open(CACHE).then(function(cache) { return cache.addAll(FILES); }).then(function() { return self.skipWaiting(); }));
});

self.addEventListener('activate', function(event) {
  event.waitUntil(self.clients.claim());
});

function ours(request) {
  var url = new URL(request.url), scope = new URL(self.registration.scope);
  if (request.method !== 'GET' || url.origin !== scope.origin || url.pathname.indexOf(scope.pathname) !== 0) return false;
  var path = url.pathname.slice(scope.pathname.length) || './';
  return FILES.indexOf(path) >= 0 || SEEN.indexOf(path) >= 0;
}

self.addEventListener('fetch', function(event) {
  if (!ours(event.request)) return;
  event.respondWith(fetch(event.request).then(function(response) {
    if (response.ok) {
      var copy = response.clone();
      caches.open(CACHE).then(function(cache) { cache.put(event.request, copy); });
    }
    return response;
  }).catch(function() {
    return caches.match(event.request, { ignoreSearch: true }).then(function(kept) {
      if (kept) return kept;
      return event.request.mode === 'navigate' ? caches.match('index.html') : Response.error(); // not the page, for a picture
    });
  }));
});

// A reminder from Tab & Tick's server: { title, body, tag, list, task }
self.addEventListener('push', function(event) {
  var m = {};
  try { m = event.data ? event.data.json() : {}; } catch (e) { /* not ours */ }
  event.waitUntil(self.registration.showNotification(m.title || 'Tab & Tick', {
    body: m.body || '', tag: m.tag || 'tabandtick', icon: 'icons/icon-192.png', data: { list: m.list || '', task: m.task || '' }
  }));
});

// Clicked: Tab & Tick, if it's open, shows its task; if not, it opens on it
self.addEventListener('notificationclick', function(event) {
  var data = event.notification.data || {}, url = new URL('./', self.registration.scope);
  event.notification.close();
  if (data.list) url.searchParams.set('list', data.list);
  if (data.task) url.searchParams.set('task', data.task);
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(open) {
    for (var i = 0; i < open.length; i++) {
      if (new URL(open[i].url).origin === url.origin && 'focus' in open[i]) {
        open[i].postMessage({ type: 'open', list: data.list, task: data.task });
        return open[i].focus();
      }
    }
    return self.clients.openWindow(url.href);
  }));
});
