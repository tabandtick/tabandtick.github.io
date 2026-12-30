// Tab & Tick on iPhone and Android: the website (tabandtick.com), shown full screen, with
// what only an app can do. The page asks by message (see inApp in ../auth.js):
//   { type: 'signIn', id, url }  Google won't sign in inside an app's view of a page, so
//     its page opens in the phone's browser, until it comes back to tabandtick://signed-in
//     (by way of tabandtick.com/signed-in/); the page is answered with that address, or null.
// The app tells the page (tabandtickApp.tell) of what's come to it, once the page has
// said { type: 'ready' }:
//   { type: 'share', text, url, title }  something shared to Tab & Tick from another app
//   { type: 'needSiriKey' }  if the app has no key of its own, which the page then makes
//     and sends: { type: 'siriKey', key } (null to forget it). Siri uses it on iPhone
//     ("Hey Siri, add a task in Tab & Tick": siri/AddTaskIntent.swift), and the
//     home-screen widget on both (targets/widget on iPhone, widget/ on Android).
//   { type: 'open', list, add }  the widget's list was tapped (tabandtick://open?list=),
//     or its + (&add=1): the page shows that list, and starts a task there.
//   { type: 'push', kind, token }  the phone's address for reminders, from Apple or
//     Google, once you've allowed notifications (asked when your lists first show). The
//     page gives it to Tab & Tick's server, which sends a reminder on the day a task is due.
//   { type: 'open', list, task }  a reminder was tapped: the page shows its task.
// Links away from the app itself (help, privacy, other sites) open in the phone's browser.
// When the app is left, the widgets fetch their list again, to show any changes.
// If the page can't be loaded, as with no signal, it says so, and tries again when asked
// or when the app's next opened.
import { ExtensionStorage } from '@bacons/apple-targets';
import Constants from 'expo-constants';
import { StatusBar } from 'expo-status-bar';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { useShareIntent } from 'expo-share-intent';
import { type ComponentType, type Ref, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Linking, Platform, Pressable, StyleSheet, Text, useColorScheme, View } from 'react-native';
import { WebView as NativeWebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';
import type { ShouldStartLoadRequest, WebViewNavigation, WebViewOpenWindowEvent } from 'react-native-webview/lib/WebViewTypes';
import { updateWidgets } from './widget/handler';
import { forgetShown, KEY } from './widget/server';

// react-native-webview 14 types its props as never (its class's P defaults to undefined)
type WebViewHandle = { goBack(): void; injectJavaScript(script: string): void };
const WebView = NativeWebView as unknown as ComponentType<WebViewProps & { ref?: Ref<WebViewHandle> }>;

const SITE = new URL(process.env.EXPO_PUBLIC_SITE || 'https://tabandtick.com/');
const SIGNED_IN = 'tabandtick://signed-in';
// Where the app's key was kept before the widget (iPhone build 2): only the app's own
// keychain, which the widget can't read
const OLD_KEY = { keychainService: 'tabandtick-siri' };

// Set before the page's own scripts run: how it talks to the app
const BRIDGE = `window.tabandtickApp = {
  platform: ${JSON.stringify(Platform.OS)},
  version: ${JSON.stringify(Constants.expoConfig?.version || '')},
  post: function(message) { window.ReactNativeWebView.postMessage(JSON.stringify(message)); }
}; true;`;

// The app itself: the site's front page, whatever follows # (a shared list's link)
function isApp(url: string): boolean {
  try {
    const u = new URL(url);
    return u.origin === SITE.origin && (u.pathname === SITE.pathname || u.pathname === SITE.pathname + 'index.html');
  } catch {
    return false;
  }
}

// tabandtick://open?list=<id>&add=1, from the widget: what to tell the page
function fromWidget(url: string | null | undefined): { type: 'open'; list: string; add: boolean } | null {
  const m = (url || '').match(/^tabandtick:\/\/open\/?(?:\?(.*))?$/);
  if (!m) return null;
  const asked: Record<string, string> = {};
  for (const part of (m[1] || '').split('&')) {
    const [name, value = ''] = part.split('=');
    try { if (name) asked[decodeURIComponent(name)] = decodeURIComponent(value); } catch { /* not a real one */ }
  }
  return { type: 'open', list: asked.list || '', add: asked.add === '1' };
}

// tabandtick.com/join/#list=<id>, a link to a shared list (Copy link makes them): the
// list's id, to open the page with. The phone opens the app with these (associatedDomains
// and intentFilters in app.json, and the site's .well-known).
function fromInvite(url: string | null | undefined): string | null {
  try {
    const u = new URL(url || '');
    if (u.origin !== SITE.origin || !u.pathname.startsWith(SITE.pathname + 'join')) return null;
    const m = u.hash.match(/^#list=([\w-]+)$/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// Reminders show even with the app open, as they come
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

// The phone's address for reminders, asking for permission if it never has: or null
async function pushAddress(): Promise<{ type: 'push'; kind: 'ios' | 'android'; token: string } | null> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('reminders', { name: 'Reminders', importance: Notifications.AndroidImportance.HIGH });
  }
  let { status, canAskAgain } = await Notifications.getPermissionsAsync();
  if (status !== 'granted' && canAskAgain) ({ status } = await Notifications.requestPermissionsAsync());
  if (status !== 'granted') return null;
  const token = await Notifications.getDevicePushTokenAsync();
  return typeof token.data === 'string' ? { type: 'push', kind: Platform.OS === 'ios' ? 'ios' : 'android', token: token.data } : null;
}

// A reminder's task: { list, task }, as the server sends it (supabase/functions/_shared/push.ts)
function fromReminder(response: Notifications.NotificationResponse | null | undefined): { type: 'open'; list: string; task: string } | null {
  const data = response?.notification.request.content.data as { list?: unknown; task?: unknown } | null | undefined;
  if (!data || typeof data.list !== 'string' || !data.list) return null;
  return { type: 'open', list: data.list, task: typeof data.task === 'string' ? data.task : '' };
}

// The widgets fetch their list again
function reloadWidgets() {
  if (Platform.OS === 'ios') ExtensionStorage.reloadWidget('TaskList');
  else updateWidgets().catch(() => {});
}

function openOutside(url: string) {
  if (/^https?:/.test(url)) WebBrowser.openBrowserAsync(url).catch(() => Linking.openURL(url));
  else if (/^(mailto|tel):/.test(url)) Linking.openURL(url).catch(() => {});
}

export default function App() {
  const web = useRef<WebViewHandle>(null);
  const back = useRef(false);
  const ready = useRef(false); // the page has shown its lists, so can be told things
  const waiting = useRef<object[]>([]);
  const [round, setRound] = useState(0); // goes up to load the page afresh
  const [start, setStart] = useState(SITE.href); // where it loads: the site, or a shared list's link
  const [failed, setFailed] = useState(false); // it couldn't be loaded
  const goneAt = useRef(0);
  const device = useColorScheme() === 'dark';
  const [pageDark, setPageDark] = useState<boolean | null>(null); // the theme the page last said it shows, chosen there
  const dark = pageDark ?? device;
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntent();
  const reminder = Notifications.useLastNotificationResponse();
  const askedPush = useRef(false);

  function tell(message: object) {
    if (!ready.current) {
      waiting.current.push(message);
      return;
    }
    web.current?.injectJavaScript(`window.tabandtickApp && tabandtickApp.tell(${JSON.stringify(message)}); true;`);
  }

  // No page now, until it's loaded again: what it's told waits, and back leaves the app
  function noPage() {
    ready.current = false;
    back.current = false;
  }

  function couldNotLoad() {
    noPage();
    setFailed(true);
  }

  function loadAgain(at: string = SITE.href) {
    noPage();
    setFailed(false);
    setStart(at);
    setRound((n) => n + 1);
  }

  // A link to a shared list: the page, loaded afresh at it, opens the list once you're
  // logged in, as the site does (after joining it, if it was shared with you since)
  function openInvite(list: string) {
    loadAgain(SITE.href + '#list=' + list);
  }

  // The phone closes the page's process if it's short of memory, or it crashes, which
  // leaves the app blank: loaded again, unless that's just happened
  function pageGone() {
    const justNow = Date.now() - goneAt.current < 10000;
    goneAt.current = Date.now();
    if (justNow) couldNotLoad();
    else loadAgain();
  }

  useEffect(() => {
    if (!failed) return;
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') loadAgain();
    });
    return () => listener.remove();
  }, [failed]);

  // Shared to Tab & Tick from another app
  useEffect(() => {
    if (!hasShareIntent) return;
    tell({ type: 'share', text: shareIntent.text || '', url: shareIntent.webUrl || '', title: shareIntent.meta?.title || '' });
    resetShareIntent();
  }, [hasShareIntent]);

  // The widget, tapped, or a link to a shared list: the app opened by it, or brought back
  useEffect(() => {
    function opened(url: string | null | undefined) {
      const asked = fromWidget(url);
      if (asked) tell(asked);
      const list = fromInvite(url);
      if (list) openInvite(list);
    }
    Linking.getInitialURL().then(opened).catch(() => {});
    const listener = Linking.addEventListener('url', ({ url }) => opened(url));
    return () => listener.remove();
  }, []);

  // A reminder tapped, the app opened by it or brought back: its task
  useEffect(() => {
    const asked = fromReminder(reminder);
    if (!asked) return;
    tell(asked);
    Notifications.clearLastNotificationResponse();
  }, [reminder]);

  // The phone's address for reminders changes now and then: the page tells the server
  useEffect(() => {
    const listener = Notifications.addPushTokenListener((token) => {
      if (typeof token.data === 'string') tell({ type: 'push', kind: Platform.OS === 'ios' ? 'ios' : 'android', token: token.data });
    });
    return () => listener.remove();
  }, []);

  // Left: the widgets show what's changed
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'background') reloadWidgets();
    });
    return () => listener.remove();
  }, []);

  // Android's back: back in the page if it went somewhere, as a browser would
  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!back.current) return false;
      web.current?.goBack();
      return true;
    });
    return () => listener.remove();
  }, []);

  async function onMessage(event: WebViewMessageEvent) {
    let message: { type?: string; id?: string; url?: string; key?: string | null; dark?: boolean };
    try {
      message = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    if (message.type === 'ready') {
      ready.current = true;
      waiting.current.splice(0).forEach(tell);
      if (!askedPush.current) { // once a launch: your lists show, so reminders make sense now
        askedPush.current = true;
        pushAddress().then((address) => address && tell(address)).catch(() => {});
      }
      if (!(await SecureStore.getItemAsync('key', KEY).catch(() => null))) {
        // On iPhone, a key kept where the widget can't read it is made again (the page
        // removes the old one from the server)
        if (Platform.OS === 'ios') await SecureStore.deleteItemAsync('key', OLD_KEY).catch(() => {});
        tell({ type: 'needSiriKey' });
      }
    }
    if (message.type === 'theme' && typeof message.dark === 'boolean') setPageDark(message.dark); // the bars follow
    if (message.type === 'siriKey') {
      if (typeof message.key === 'string' && /^tt_[0-9a-f]{48}$/.test(message.key)) await SecureStore.setItemAsync('key', message.key, KEY).catch(() => {});
      else if (message.key === null) await SecureStore.deleteItemAsync('key', KEY).catch(() => {});
      await forgetShown(); // (the iPhone widget sees for itself)
      reloadWidgets();
    }
    // Google's sign-in, and from 1.1.7 Microsoft's, for importing from To Do (import.js)
    if (message.type === 'signIn' && typeof message.url === 'string' && /^https:\/\/(accounts\.google\.com|login\.microsoftonline\.com)\//.test(message.url)) {
      let answer: string | null = null;
      try {
        const result = await WebBrowser.openAuthSessionAsync(message.url, SIGNED_IN);
        if (result.type === 'success') answer = result.url;
      } catch {
        answer = null;
      }
      web.current?.injectJavaScript(`window.tabandtickApp && tabandtickApp.answer(${JSON.stringify(message.id || '')}, ${JSON.stringify(answer)}); true;`);
    }
  }

  function onShouldStartLoadWithRequest(request: ShouldStartLoadRequest): boolean {
    if (request.isTopFrame === false || request.url === 'about:blank' || isApp(request.url)) return true;
    if (request.url.startsWith('tabandtick:')) return false;
    const list = fromInvite(request.url); // tapped in the app: opened here, not in the browser
    if (list) {
      openInvite(list);
      return false;
    }
    openOutside(request.url);
    return false;
  }

  if (failed) {
    const ink = { color: dark ? '#e3e3e3' : '#1f1f1f' };
    return (
      <View style={[styles.page, styles.failed, { backgroundColor: dark ? '#1b1b1b' : '#f8fafd' }]}>
        <StatusBar style={dark ? 'light' : 'dark'} />
        <Text style={[styles.sorry, ink]} accessibilityRole="header">Tab &amp; Tick couldn’t load</Text>
        <Text style={[styles.why, ink]}>Check your connection, then try again.</Text>
        <Pressable accessibilityRole="button" onPress={() => loadAgain()} style={({ pressed }) => [styles.again, { backgroundColor: dark ? '#bea8fa' : '#6d4bd8', opacity: pressed ? 0.8 : 1 }]}>
          <Text style={[styles.againText, { color: dark ? '#131314' : '#fff' }]}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={[styles.page, { backgroundColor: dark ? '#1b1b1b' : '#f8fafd' }]}>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <WebView
        key={round}
        ref={web}
        source={{ uri: start }}
        style={styles.page}
        injectedJavaScriptBeforeContentLoaded={BRIDGE}
        onMessage={onMessage}
        onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
        onOpenWindow={(event: WebViewOpenWindowEvent) => openOutside(event.nativeEvent.targetUrl)}
        setSupportMultipleWindows={false}
        onNavigationStateChange={(state: WebViewNavigation) => { back.current = state.canGoBack; }}
        onLoadStart={() => { ready.current = false; }}
        onError={couldNotLoad}
        onHttpError={couldNotLoad}
        renderError={() => <View />} // not its own, for the moment before ours
        onContentProcessDidTerminate={pageGone} // iPhone
        onRenderProcessGone={pageGone} // Android
        originWhitelist={['https://*', 'http://*']}
        // The page draws under the status bar and home indicator, and keeps clear of
        // them itself (viewport-fit=cover)
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        bounces={false}
        overScrollMode="never"
        // It focuses the task you're about to type in, as on a computer
        keyboardDisplayRequiresUserAction={false}
        allowsBackForwardNavigationGestures={false}
        pullToRefreshEnabled={false}
        domStorageEnabled
        // tabandtick.com is the app's own (WKAppBoundDomains in app.json), which is what lets
        // an iPhone web view run its service worker (sw.js), so it opens without a connection
        limitsNavigationsToAppBoundDomains
        webviewDebuggingEnabled={__DEV__}
        applicationNameForUserAgent={'TabAndTick/' + (Constants.expoConfig?.version || '')}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: 'transparent' },
  failed: { alignItems: 'center', justifyContent: 'center', padding: 24 },
  sorry: { fontSize: 22, textAlign: 'center' },
  why: { fontSize: 16, marginTop: 8, textAlign: 'center' },
  again: { borderRadius: 24, marginTop: 24, paddingHorizontal: 24, paddingVertical: 14 },
  againText: { fontSize: 16, fontWeight: '500' },
});
