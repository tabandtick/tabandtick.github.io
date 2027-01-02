// Signing in to Google. In the Chrome extension, Chrome does it; on the website,
// Google's script does. Each way offers the same five functions:
//   silent(done)   sign in without asking      login(done)  ask if need be
//   expired(done)  replace a refused token     token()      the token, or null
//   logout()       forget the token
// and, on the website, renew() and hint(email): see below. For more than one account:
//   canSwitch      whether it can be done here
//   remember(email)  keep the token as this account's   use(email, done)  switch to it
//   add(done)      ask Google for another account       forget(email)
//   back(email)    it's still this account that's in use, though another was just logged in to
// For shared lists:
//   canShare       whether they can be used here
//   cloudSession(email, interactive, done)  in the extension: a session with Tab &
//                  Tick's server, for lists kept there (the website gets one on login)
//   allowServer(email, done)  ask Google to let the server keep shared lists in this
//                  account's Google Tasks while you're away: done(ok)
// done is called with true or false, and the reason if false.

var SCOPE = 'https://www.googleapis.com/auth/tasks';
// Your name, email and picture, for the account button
var SCOPES = SCOPE + ' https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/userinfo.email';
var CLIENT_ID = '719894949389-8mfcps2du7nup1g0a14nfniul2fp812j.apps.googleusercontent.com';

// In the extension, the account Chrome is signed in to is Chrome's to look after, so it
// stays signed in. Other accounts you add sign in through Google's page for extensions,
// whose hour-long token can be renewed without asking, as long as that account is
// signed in to Google in Chrome.
function extensionAuth() {
  var token = null, granted = '', until = 0;
  var mainEmail = stored('tabandtick-main') || ''; // the email of Chrome's account
  var using = stored('tabandtick-using') || '';    // an added account in use, or '' for Chrome's
  var tokens = stored('tabandtick-tokens') || {};   // added accounts': { email: { token, until, scope } }
  var hint = '';
  var outs = 0; // goes up on logging out

  // Says whether an answer that was asked for now has come too late: you've switched
  // account or logged out since, so it mustn't become the token in use, or be kept.
  function lateness() {
    var was = using, before = outs;
    return function() { return using !== was || outs !== before; };
  }

  function stored(key, value) {
    try {
      if (value !== undefined) localStorage.setItem(key, JSON.stringify(value));
      return JSON.parse(localStorage.getItem(key));
    } catch (e) { return value; }
  }

  // Chrome's account
  function chromeToken(interactive, done) {
    var late = lateness();
    chrome.identity.getAuthToken({ interactive: interactive, scopes: SCOPES.split(' ') }, function(result) {
      var reason = chrome.runtime.lastError && chrome.runtime.lastError.message;
      if (reason) console.warn('Sign-in:', reason);
      if (late()) return done(false, 'switched');
      token = (result && result.token) || (typeof result === 'string' && result) || null;
      granted = (result && result.grantedScopes || []).join(' ');
      until = Infinity; // Chrome renews it
      done(!!token, reason);
    });
  }

  // Chrome sometimes can't give a token for a moment, such as just after it starts or the
  // computer wakes, though you're still signed in. If its account has been used here
  // before, it's asked again, quietly, a few times over about four seconds, before you're
  // asked to log in.
  var AGAIN = [300, 1000, 2500];
  function chromeQuietly(done, tries) {
    tries = tries || 0;
    chromeToken(false, function(ok, reason) {
      if (ok || using || !mainEmail || tries >= AGAIN.length || navigator.onLine === false) return done(ok, reason);
      setTimeout(function() {
        if (using || !mainEmail) return done(false, reason); // switched account or logged out meanwhile
        chromeQuietly(done, tries + 1);
      }, AGAIN[tries]);
    });
  }

  function dropChromeToken(done) {
    var old = using ? null : token;
    if (!using) token = null;
    if (!old) return done();
    chrome.identity.removeCachedAuthToken({ token: old }, done);
  }

  // An added account, through Google's page: done(ok, reason). Not interactive, it
  // succeeds only if Google can answer without showing anything.
  function webToken(email, interactive, done, choose) {
    var late = lateness();
    var params = {
      client_id: CLIENT_ID, response_type: 'token', redirect_uri: chrome.identity.getRedirectURL(),
      scope: SCOPES
    };
    if (email) params.login_hint = email;
    if (!interactive) params.prompt = 'none';
    else if (choose) params.prompt = 'select_account';
    chrome.identity.launchWebAuthFlow({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + $.param(params), interactive: interactive }, function(redirect) {
      var reason = chrome.runtime.lastError && chrome.runtime.lastError.message;
      var answer = new URLSearchParams(((redirect || '').split('#')[1]) || '');
      if (reason || !answer.get('access_token')) return done(false, reason || answer.get('error') || 'no token');
      if (late()) return done(false, 'switched');
      token = answer.get('access_token');
      granted = answer.get('scope') || '';
      until = Date.now() + (Number(answer.get('expires_in')) - 60) * 1000;
      if (email) keep(email);
      done(true);
    });
  }

  // A session with Tab & Tick's server, for shared lists kept there: Google's page
  // gives an ID token saying who you are, which the server checks. The nonce ties
  // the token to this request.
  function cloudSession(email, interactive, done) {
    if (!window.cloud || !email) return done(false);
    if (cloud.has(email)) return done(true);
    var raw = Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(16)), function(b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw)).then(function(hash) {
      var nonce = Array.prototype.map.call(new Uint8Array(hash), function(b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      var params = { client_id: CLIENT_ID, response_type: 'id_token', redirect_uri: chrome.identity.getRedirectURL(),
        scope: 'openid email profile', nonce: nonce, login_hint: email };
      if (!interactive) params.prompt = 'none';
      chrome.identity.launchWebAuthFlow({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + $.param(params), interactive: !!interactive }, function(redirect) {
        var reason = chrome.runtime.lastError && chrome.runtime.lastError.message;
        var idToken = new URLSearchParams(((redirect || '').split('#')[1]) || '').get('id_token');
        if (reason || !idToken) return done(false);
        cloud.withIdToken(email, idToken, raw, done);
      });
    }, function() { done(false); });
  }

  // Google's page, asking for a code the server swaps for lasting permission
  function allowServer(email, done) {
    if (!window.cloud) return done(false);
    var params = { client_id: CLIENT_ID, response_type: 'code', redirect_uri: chrome.identity.getRedirectURL(),
      scope: SCOPES, access_type: 'offline', prompt: 'consent', login_hint: email || '' };
    chrome.identity.launchWebAuthFlow({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + $.param(params), interactive: true }, function(redirect) {
      var reason = chrome.runtime.lastError && chrome.runtime.lastError.message;
      var code = new URLSearchParams(((redirect || '').split('?')[1] || '').split('#')[0]).get('code');
      if (reason || !code) return done(false);
      cloud.allow(code, chrome.identity.getRedirectURL(), done);
    });
  }

  function keep(email) {
    tokens[email] = { token: token, until: until, scope: granted };
    stored('tabandtick-tokens', tokens);
  }

  // quiet: never show Google's page (a new tab opening), so if Google can't answer
  // without it, done(false) shows Log in
  function use(email, done, quiet) {
    hint = email;
    if (!email || email === mainEmail) { // Chrome's
      using = '';
      stored('tabandtick-using', '');
      return chromeToken(false, done);
    }
    using = email;
    stored('tabandtick-using', email);
    var kept = tokens[email];
    if (kept && kept.until > Date.now()) {
      token = kept.token; granted = kept.scope; until = kept.until;
      return done(true);
    }
    webToken(email, false, function(ok, reason) {
      if (ok || quiet) return done(ok, reason);
      webToken(email, true, done); // Google needs to ask
    });
  }

  return {
    silent: function(done) { using ? use(using, done, true) : chromeQuietly(done); },
    login: function(done) { use(using || mainEmail, function(ok, reason) { if (ok || using) return done(ok, reason); chromeToken(true, done); }); },
    expired: function(done) {
      if (!using) return dropChromeToken(function() { chromeQuietly(done); });
      delete tokens[using];
      webToken(using, false, done);
    },
    token: function() { return token && until > Date.now() ? token : null; },
    logout: function() {
      outs++;
      if (window.cloud && hint) cloud.signOut(hint);
      if (using) token = null;
      else dropChromeToken(function() {});
    },
    hint: function(email) { hint = email || ''; },
    canSwitch: true,
    // The token in use is this account's. Chrome's account is the one got from Chrome.
    remember: function(email) {
      hint = email || '';
      if (!email) return;
      if (!using) {
        mainEmail = email;
        stored('tabandtick-main', email);
      } else if (email === mainEmail) { // Chrome's own, chosen in Google's page: Chrome looks after it
        delete tokens[using];
        stored('tabandtick-tokens', tokens);
        using = '';
        stored('tabandtick-using', '');
      } else if (using !== email) { // Google's page was answered with another one
        delete tokens[using];
        using = email;
        stored('tabandtick-using', email);
        keep(email);
      }
    },
    back: function(email) {
      hint = email;
      token = null;
      using = email === mainEmail ? '' : email;
      stored('tabandtick-using', using);
    },
    use: use,
    add: function(done) {
      using = 'new';
      webToken('', true, function(ok, reason) {
        if (!ok) using = '';
        done(ok, reason);
      }, true);
    },
    // After logout(), which signed it out of the server: forget it in this browser too
    forget: function(email) {
      if (window.cloud && email !== hint) cloud.signOut(email); // logout() signed out another
      delete tokens[email];
      stored('tabandtick-tokens', tokens);
      if (email === mainEmail) {
        mainEmail = '';
        stored('tabandtick-main', '');
      }
      if (using === email) {
        using = '';
        stored('tabandtick-using', '');
      }
    },
    canShare: true,
    cloudSession: cloudSession,
    allowServer: allowServer
  };
}

// ---- In Tab & Tick's iPhone and Android app (mobile/), which shows this page and, before
// it loads, sets window.tabandtickApp = { platform, version, post(message) }. The page
// asks the app, by message, for what only an app can do; the app answers by calling
// tabandtickApp.answer(id, value). It also says which theme it shows, { type: 'theme',
// dark }, for the app's bars to match. The app also tells the page, by calling
// tabandtickApp.tell(message), of what's come to it: { type: 'share', text, url, title }
// for something shared to Tab & Tick from another app, { type: 'needSiriKey' } if it has
// no key of its own, for Siri and the widget (see giveAppSiriKey in tasks.js), and
// { type: 'open', list, add } when the home-screen widget's list, or its +, was tapped
// (see openFromWidget), or { type: 'open', list, task } when a reminder was; and, from
// 1.1.5, { type: 'push', kind, token }, the phone's address for reminders (reminders.js).
// It waits until the page says it's ready (its lists are shown) to tell it.
var inApp = (function() {
  var app = window.tabandtickApp;
  if (!app || typeof app.post !== 'function') return null;
  var asked = {}, last = 0, told = false, again = null;
  function ready() { told = true; app.post({ type: 'ready' }); }
  app.answer = function(id, value) {
    var done = asked[id];
    delete asked[id];
    if (done) done(value);
  };
  app.tell = function(message) {
    if (message && message.type === 'share' && window.addFromShare) addFromShare(message);
    if (message && message.type === 'needSiriKey' && window.giveAppSiriKey) giveAppSiriKey();
    if (message && message.type === 'open' && window.openFromWidget) openFromWidget(message);
    if (message && message.type === 'push' && window.reminders) reminders.fromApp(message);
  };
  document.documentElement.classList.add('in-app');
  // From 1.1.4 the app's own bars follow the theme chosen here (see theme.js), so it can
  // be chosen; before then they follow the phone, and so does the page.
  var themes = newer(app.version, '1.1.4');
  if (themes) document.documentElement.classList.add('app-themes');
  else theme.choose('');
  function newer(version, than) { // at least than
    var a = String(version || '').split('.'), b = than.split('.');
    for (var i = 0; i < b.length; i++) {
      if ((+a[i] || 0) !== +b[i]) return (+a[i] || 0) > +b[i];
    }
    return true;
  }
  return {
    platform: app.platform,
    reminds: newer(app.version, '1.1.5'), // gives its address for reminders (reminders.js)
    ready: ready,
    // The page's history has gone on or back (see taskpage.js). Android's app takes that for
    // the page loading again, and then tells it nothing until it's ready: so it says so,
    // once the app has heard of it, and again in case the phone's slow
    moved: function() {
      if (!told || app.platform !== 'android') return;
      clearTimeout(again);
      again = setTimeout(function() {
        ready();
        again = setTimeout(ready, 1600);
      }, 400);
    },
    theme: function(dark) { if (themes) app.post({ type: 'theme', dark: dark }); },
    giveSiriKey: function(key) { app.post({ type: 'siriKey', key: key }); }, // null to forget it
    // Opens a page in the phone's browser, made for signing in, until it goes to
    // tabandtick://...: done(that address), or done(null) if it was closed
    signIn: function(url, done) {
      var id = String(++last);
      asked[id] = done;
      app.post({ type: 'signIn', id: id, url: url });
    }
  };
})();

// Google gives a website a token that lasts an hour. Logging in gets a one-time code
// instead, which Tab & Tick Cloud (cloud.js) swaps for the token and keeps a refresh
// token, so a fresh one comes quietly from there before each hour is up. Without the
// cloud (if it can't be reached, or for an account logged in before it), the next
// click or key near the end of the hour opens Google's window to renew it: see renew().
// The token is kept in the browser, so closing the tab doesn't log you out.
function webAuth() {
  var KEY = 'tabandtick-token';
  var TOKENS = 'tabandtick-tokens'; // each account's, by email, to switch back without asking
  var waiting = [];
  var ready = false;
  var saved = null; // {token, until, scope}
  var tokens = {};

  try {
    saved = JSON.parse(localStorage.getItem(KEY));
    tokens = JSON.parse(localStorage.getItem(TOKENS)) || {};
  } catch (e) { /* storage is blocked, or not ours */ }

  var timer = null;

  // Renew it quietly a few minutes before it runs out
  function renewLater() {
    clearTimeout(timer);
    if (saved && saved.until > Date.now() && hint && cloud.has(hint)) {
      timer = setTimeout(function() { fromCloud(function() {}); }, Math.max(0, saved.until - Date.now() - 4 * 60 * 1000));
    }
  }

  function keep(value) {
    saved = value;
    renewLater();
    try {
      if (value) localStorage.setItem(KEY, JSON.stringify(value));
      else localStorage.removeItem(KEY);
    } catch (e) { /* storage is blocked */ }
    if (value && hint) {
      tokens[hint] = value;
      keepTokens();
    }
  }

  function keepTokens() {
    try { localStorage.setItem(TOKENS, JSON.stringify(tokens)); } catch (e) { /* storage is blocked */ }
  }

  function token() {
    return saved && saved.token && saved.until > Date.now() ? saved.token : null;
  }

  var script = document.createElement('script');
  script.src = 'https://accounts.google.com/gsi/client';
  script.onload = function() {
    ready = true;
    $.each(waiting.splice(0), function(i, f) { f(); });
  };
  script.onerror = function() {
    waiting.failed = true;
    $.each(waiting.splice(0), function(i, f) { f('blocked'); });
  };
  document.head.appendChild(script);

  var hint = ''; // the account's email, so renewing doesn't ask which account
  var renewing = false;

  // A fresh token from Tab & Tick Cloud, for the account in use
  var fetching = {}; // by email: what waits for the one on its way
  var outs = 0;      // goes up on logging out, after which one on its way isn't kept
  function fromCloud(done) {
    if (!hint || !cloud.has(hint)) return done(false, 'not kept');
    var email = hint, before = outs, key = before + ' ' + email;
    if (fetching[key]) return fetching[key].push(done);
    fetching[key] = [done];
    cloud.token(email, function(answer, reason) {
      var waiting = fetching[key], ours = email === hint && before === outs;
      delete fetching[key];
      if (reason === 'signed_out' && before === outs) askNext(email, true);
      if (answer && ours) keep({ token: answer.access_token, until: Date.now() + (answer.expires_in - 60) * 1000, scope: answer.scope || '' });
      $.each(waiting, function(i, f) { f(!!answer && ours, reason); });
    });
  }

  // Accounts the server has no lasting permission for, as it's said: the next renewal in
  // Google's window asks for it again, or each would last only an hour.
  function askNext(email, value) {
    var all = {};
    try { all = JSON.parse(localStorage.getItem('tabandtick-ask')) || {}; } catch (e) { /* none */ }
    if (value === undefined || !email) return !!all[email];
    if (value) all[email] = true;
    else delete all[email];
    try { localStorage.setItem('tabandtick-ask', JSON.stringify(all)); } catch (e) { /* storage is blocked */ }
  }

  // ask: ask again (prompt=consent), which is what makes Google give the server lasting
  // permission once it's been given before. Logging in always asks: logging out takes
  // that permission away (unless you're in a shared list), and Google gives it again
  // only when asked, so without asking you'd be logged out an hour later.
  function login(done, choose, blocked, ask) {
    if (inApp) return appLogin(done, choose, ask);
    if (blocked || waiting.failed) return done(false, 'Google\u2019s sign-in script was blocked');
    if (!ready && window.google && google.accounts) ready = true;
    if (!ready) return waiting.push(function(blocked) { login(done, choose, blocked, ask); });
    google.accounts.oauth2.initCodeClient({
      client_id: CLIENT_ID,
      scope: SCOPES,
      // Only what Tab & Tick asks for, not what else this Google Cloud project has been
      // given (as to publish to the Chrome Web Store): the server won't keep a sign-in with
      // more, so you'd be logged out an hour later (see ALLOWED in
      // supabase/functions/_shared/common.ts). Google's script adds it unless told not to.
      include_granted_scopes: false,
      ux_mode: 'popup',
      select_account: !!choose,
      prompt: ask ? (choose ? 'select_account consent' : 'consent') : undefined,
      login_hint: choose ? '' : hint,
      callback: function(response) {
        if (response.error) return done(false, response.error);
        if (!google.accounts.oauth2.hasGrantedAllScopes(response, SCOPE)) return done(false, 'access to tasks wasn\u2019t ticked');
        if (window.loggingIn) loggingIn();
        cloud.signIn(response.code, function(answer, email) {
          if (!answer) return done(false, email); // the reason, then
          if (email) hint = email; // whichever account was chosen in Google's window
          askNext(hint, answer.kept === false);
          keep({ token: answer.access_token, until: Date.now() + (answer.expires_in - 60) * 1000, scope: answer.scope || '' });
          done(true, '', answer.kept);
        });
      },
      error_callback: function(error) { done(false, error && error.type); }
    }).requestCode();
  }

  // In the app, Google won't sign in inside its view of this page, so the app opens
  // Google's page in the phone's browser. That comes back to tabandtick.com/signed-in/,
  // which hands the one-time code on to the app, and so here. As anything else on the
  // phone could see the code on its way, it's useless without a secret only this page
  // knows (PKCE), which the server sends Google with it.
  var APP_RETURN = 'https://tabandtick.com/signed-in/';

  function randomText(bytes) {
    return btoa(String.fromCharCode.apply(null, crypto.getRandomValues(new Uint8Array(bytes)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function appLogin(done, choose, ask) {
    var verifier = randomText(48), state = 'app-' + randomText(18);
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)).then(function(hash) {
      var challenge = btoa(String.fromCharCode.apply(null, new Uint8Array(hash))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      var params = { client_id: CLIENT_ID, response_type: 'code', redirect_uri: APP_RETURN, scope: SCOPES, access_type: 'offline',
        state: state, code_challenge: challenge, code_challenge_method: 'S256' };
      var prompt = $.trim((choose ? 'select_account ' : '') + (ask ? 'consent' : ''));
      if (prompt) params.prompt = prompt;
      if (!choose && hint) params.login_hint = hint;
      inApp.signIn('https://accounts.google.com/o/oauth2/v2/auth?' + $.param(params), function(back) {
        if (!back) return done(false, 'closed');
        var q = new URLSearchParams((back.split('?')[1] || '').split('#')[0]);
        if (q.get('state') !== state) return done(false, 'not this sign-in');
        if (q.get('error') || !q.get('code')) return done(false, q.get('error') || 'no code');
        if ((q.get('scope') || '').split(' ').indexOf(SCOPE) < 0) return done(false, 'access to tasks wasn\u2019t ticked');
        if (window.loggingIn) loggingIn();
        cloud.signIn(q.get('code'), function(answer, email) {
          if (!answer) return done(false, email);
          if (email) hint = email;
          askNext(hint, answer.kept === false);
          keep({ token: answer.access_token, until: Date.now() + (answer.expires_in - 60) * 1000, scope: answer.scope || '' });
          done(true, '', answer.kept);
        }, { redirect: APP_RETURN, verifier: verifier });
      });
    }, function() { done(false, 'no crypto'); });
  }

  return {
    silent: function(done) {
      // Another tab, using another account, may have kept that one's token since
      $.each(tokens, function(other, kept) {
        if (hint && other !== hint && saved && kept.token === saved.token) saved = tokens[hint] || null;
      });
      if (token()) {
        renewLater(); // kept from last time
        return done(true);
      }
      fromCloud(function(ok, reason) { done(ok, reason || 'no token'); });
    },
    login: function(done, choose) { login(done, choose, false, true); },
    expired: function(done) {
      if (saved) keep($.extend({}, saved, { until: 0 }));
      fromCloud(function(ok) { done(ok, ok ? '' : 'expired'); }); // without it, a new token needs a click: see renew()
    },
    token: token,
    logout: function() {
      outs++;
      if (hint) cloud.signOut(hint);
      keep(null);
    },
    canSwitch: true,
    // The token just got is this account's: called once Google says whose it is.
    remember: function(email) {
      hint = email || '';
      if (hint && token()) {
        $.each(tokens, function(other, kept) { // got for another, if Google's window was answered with this one
          if (other !== hint && kept.token === saved.token) delete tokens[other];
        });
        tokens[hint] = saved;
        keepTokens();
      }
    },
    back: function(email) {
      var kept = tokens[email];
      hint = email;
      keep(kept && kept.until > Date.now() ? kept : null); // (the other's is still kept for it: see remember)
    },
    // Switch to an account added before: at once if its token is fresh, or Google's
    // window, which closes by itself as that account agreed before.
    use: function(email, done) {
      hint = email;
      var kept = tokens[email];
      if (kept && kept.until > Date.now()) {
        keep(kept);
        return done(true);
      }
      keep(null);
      if (cloud.has(email)) return fromCloud(function(ok) { ok ? done(true) : login(done, false, false, true); });
      login(done, false, false, true);
    },
    add: function(done) {
      hint = '';
      keep(null);
      login(done, true, false, true);
    },
    // After logout(), which signed it out of the server: forget it in this browser too
    forget: function(email) {
      if (email !== hint) cloud.signOut(email); // logout() signed out another
      delete tokens[email];
      askNext(email, false);
      keepTokens();
    },
    canShare: true,
    allowServer: function(email, done) {
      login(function(ok, reason, kept) { done(!!ok && !!kept); }, false, false, true);
    },
    // The token lasts an hour. Google's window can only open on a click or a key, so
    // in its last few minutes, or once it has gone, the next one renews it. Having
    // agreed before, you aren't asked again: the window closes by itself. done(ok).
    renew: function(done) {
      if (renewing || !saved || !hint || saved.until - Date.now() > 5 * 60 * 1000) return;
      if (cloud.has(hint)) return fromCloud(function(ok) { if (done) done(ok); }); // quietly, no window
      renewing = true;
      login(function(ok) {
        renewing = false;
        if (done) done(ok);
      }, false, false, askNext(hint));
    },
    hint: function(email) { hint = email || ''; }
  };
}

var auth = window.chrome && chrome.identity && chrome.identity.getAuthToken ? extensionAuth() : webAuth();
