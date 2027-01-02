// Tab & Tick Cloud (Supabase), which keeps the website signed in. It keeps each Google
// account's refresh token, so a fresh hour-long Google token can be had without
// Google's window. Your own lists go between your browser and Google, as before. Lists
// you share are Google Tasks lists in each member's account, which the server keeps
// matched: see shared.js, and supabase/ for its functions and tables.
//
//   signIn(code, done, from)  after Google's window: done(answer, email) or done(null, reason);
//                         answer.kept says whether the server has the account's permission.
//                         The session is still being made then, so as not to hold up
//                         your lists: what needs it waits for it (ready)
//   ready(email, done)    done() once the session being made for that account is made, or
//                         couldn't be (at once if none is)
//   token(email, done)    a fresh Google token: done(answer) or done(null, reason)
//   has(email)            whether that account has a Tab & Tick session here, or is getting one
//   signOut(email, forget)  end the session here and on the server. The server keeps its
//                         permission while you're in a shared list, or logged in somewhere
//                         else, unless forget.
//   deleteAccount(email, done)  delete the account and all the server keeps about it
//                         (functions/delete-account): done(true), or done(false, reason)
//   db(email)            the Supabase client for that account, for shared lists; null while
//                         its session is being made
//   making(email)        whether it's being made
//   jwt(email)           that account's access to the server, at once, or null
//   url, key             where the server is, and the project's public key
//   withIdToken(email, idToken, nonce, done)  a session from Google's ID token, as the
//                         extension gets one: done(ok)
//   allow(code, redirect, done)  the extension's code from Google's page, so the server
//                         can keep its shared lists in its Google Tasks: done(kept)
//   syncCopy(email, list, done)  have the server sync your Google list for that shared
//                         list now: done({ state, tasklist }) or done(null)
//   reminders(email, body, done)  where and when reminders go (see reminders.js):
//                         done({ on, at, allowed }) or done(null)
// An answer is Google's { access_token, expires_in, scope }.

var cloud = (function() {
  var URL = 'https://kmaekpihwhuzsbumlafb.supabase.co';
  var KEY = 'sb_publishable_RNkKyMnnza-258qdH5Wb5Q_j18x80t1'; // public: it only names the project
  var clients = {};
  var making = {}; // email: what's waiting for the session being made for that account

  function storageKey(email) {
    return 'tabandtick-session:' + email;
  }

  // One Supabase session per Google account, kept side by side
  function client(email) {
    if (!window.supabase) return null;
    return clients[email] || (clients[email] = supabase.createClient(URL, KEY, {
      auth: { storageKey: storageKey(email), persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
    }));
  }

  // done(status, body); status 0 when the server couldn't be reached
  function call(name, body, jwt, done) {
    fetch(URL + '/functions/v1/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': KEY, 'Authorization': 'Bearer ' + (jwt || KEY) },
      body: JSON.stringify(body || {})
    }).then(function(response) {
      return response.json().catch(function() { return {}; }).then(function(json) { done(response.status, json); });
    }).catch(function() { done(0, {}); });
  }

  function emailOf(idToken) {
    try {
      return JSON.parse(atob(idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email || '';
    } catch (e) { return ''; }
  }

  function ready(email, done) {
    if (making[email]) making[email].push(done);
    else done();
  }

  function session(email, done) {
    var c = client(email);
    if (!c) return done(null);
    ready(email, function() {
      c.auth.getSession().then(function(result) { done(result.data && result.data.session); }, function() { done(null); });
    });
  }

  return {
    signIn: function(code, done, from) { // from: { redirect, verifier }, in the app (see auth.js)
      var body = from ? { code: code, redirect_uri: from.redirect, code_verifier: from.verifier } : { code: code };
      call('google-sign-in', body, null, function(status, answer) {
        if (status !== 200 || !answer.access_token) return done(null, answer.reason || answer.error || (status ? 'error ' + status : 'no connection'));
        var email = emailOf(answer.id_token), c = email && client(email);
        if (!c) return done(answer, email);
        // With the session, the server can renew this account's Google token later. It's
        // made while your lists load, as they need only the token. If it can't be had,
        // the token still works for its hour.
        var waiting = making[email] = [], old = cloud.jwt(email);
        function made() {
          if (making[email] === waiting) delete making[email];
          waiting.splice(0).forEach(function(f) { f(); });
        }
        c.auth.signInWithIdToken({ provider: 'google', token: answer.id_token }).then(function(result) {
          if (result.error) console.warn('Tab & Tick Cloud:', result.error.message);
          else if (old) end(c, old); // one session here, not two
          made();
        }, made);
        done(answer, email);
      });
    },

    token: function(email, done) { renew(email, done, true); },

    db: function(email) { return making[email] ? null : client(email); },

    making: function(email) { return !!making[email]; },

    jwt: function(email) {
      try { return JSON.parse(localStorage.getItem(storageKey(email))).access_token || null; } catch (e) { return null; }
    },

    url: URL,
    key: KEY,

    ready: ready,

    allow: function(code, redirect, done) {
      call('google-sign-in', { code: code, redirect_uri: redirect }, null, function(status, answer) {
        done(status === 200 && !!answer.kept);
      });
    },

    syncCopy: function(email, list, done) {
      session(email, function(s) {
        if (!s) return done(null);
        call('google-copies', { list: list }, s.access_token, function(status, answer) {
          done(status === 200 ? answer : null);
        });
      });
    },

    // Reminders (functions/reminders): what reminders.js says; done(answer) or done(null)
    reminders: function(email, body, done) {
      session(email, function(s) {
        if (!s) return done(null);
        call('reminders', body, s.access_token, function(status, answer) {
          done(status === 200 ? answer : null);
        });
      });
    },

    withIdToken: function(email, idToken, nonce, done) {
      var c = client(email);
      if (!c) return done(false);
      c.auth.signInWithIdToken({ provider: 'google', token: idToken, nonce: nonce }).then(function(result) {
        if (result.error) console.warn('Tab & Tick Cloud:', result.error.message);
        done(!result.error);
      }, function() { done(false); });
    },

    has: function(email) {
      if (email && making[email]) return true;
      try { return !!(email && localStorage.getItem(storageKey(email))); } catch (e) { return false; }
    },

    signOut: function(email, forgetIt) {
      var device = window.reminders && reminders.here(); // takes no more reminders for it (now, as logging out forgets it)
      session(email, function(s) {
        // The server's told first, as it's the session that says whose sign-in to delete
        var c = client(email);
        if (s) call('google-sign-out', { forget: !!forgetIt, device: device || undefined }, s.access_token, function() {
          c.auth.admin.signOut(s.access_token, 'local').catch(function() {});
        });
        forget(email);
      });
    },

    deleteAccount: function(email, done) {
      session(email, function(s) {
        if (!s) return done(false, 'signed_out');
        call('delete-account', {}, s.access_token, function(status, answer) {
          if (status === 401) forget(email); // so it can be made again
          if (status !== 200 || !answer.ok) return done(false, status === 401 ? 'signed_out' : status ? 'error ' + status : 'no connection');
          forget(email);
          done(true);
        });
      });
    }
  };

  // A fresh Google token from the server. Only a 401 means you're signed out; if the
  // server didn't answer, it's asked once more, a moment later, and the session is kept.
  function renew(email, done, again) {
    session(email, function(s) {
      if (!s) return done(null, 'signed_out');
      call('google-token', {}, s.access_token, function(status, answer) {
        if (status === 200 && answer.access_token) return done(answer);
        if (status === 401) {
          end(client(email), s.access_token); // or it would seem to be logged in here still (see …_logged_in_elsewhere.sql)
          forget(email);
        }
        if (again && (status === 0 || status >= 500)) return setTimeout(function() { renew(email, done, false); }, 1500);
        done(null, status === 401 ? 'signed_out' : status ? 'error ' + status : 'no connection');
      });
    });
  }

  // Ends a session on the server
  function end(c, jwt) {
    if (c && c.auth.admin) c.auth.admin.signOut(jwt, 'local').catch(function() {});
  }

  function forget(email) {
    var c = clients[email];
    if (c) c.auth.signOut({ scope: 'local' }).catch(function() {});
    try { localStorage.removeItem(storageKey(email)); } catch (e) { /* storage is blocked */ }
  }
})();
