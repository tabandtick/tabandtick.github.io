# Tab & Tick for iPhone and Android

An Expo app (SDK 58) that shows Tab & Tick (tabandtick.com) full screen, with what only
an app can do. Everything else is the website's own code, so it changes as the website
does, without a new app.

- **Signing in.** Google won't sign in inside an app's view of a page, so the page asks
  the app (`inApp` in `../auth.js`) to open Google's page in the phone's browser. Google
  sends it back to `tabandtick.com/signed-in/`, which hands the one-time code on to the
  app (`tabandtick://signed-in`), and so to the page, which swaps it at the server as
  the website does. The code is useless without the page's own secret (PKCE).
- **Share to Tab & Tick.** Sharing a link or some text from another app (Safari, Notes,
  Mail...) adds it as a task, in the list on screen: named by the page's title or the
  text's first line, with the link in its notes (`expo-share-intent`, then `addFromShare`
  in `../tasks.js`, once the page has said it's ready).
- **Siri, on iPhone.** "Hey Siri, add a task in Tab & Tick": Siri asks what, and the
  server adds it (`supabase/functions/voice`), without opening the app. The App Intent is
  `siri/AddTaskIntent.swift`, put in the app's own target by `plugins/withSiri.js`. It
  uses the app's own key, which the page makes when the app asks for one after logging
  in, kept in the keychain (`expo-secure-store`); logging out removes it.
- **The home-screen widget.** One of your lists, chosen in the widget's settings, with a
  circle to tick each task off, as Google Tasks' widget has, and each one's date and deadline
  (not on the smallest iPhone size); tapping the list opens it in the app, and + starts a
  task there (`tabandtick://open?list=…&add=1`, which the app hands to the page). It asks the server (`supabase/functions/widget`) with the app's key, which
  the page makes when the app asks for one and is kept on iPhone in the keychain of the App
  Group the app shares with the widget (`widget/server.ts`). On iPhone it's Swift
  (`targets/widget`, made a target by `@bacons/apple-targets`), fetching every 15 minutes
  or so, and when you leave the app; on Android it's `react-native-android-widget`
  (`widget/`), every 30 minutes, and when you leave the app.
- **Reopened on Android.** From Recents, or after closing an app to save memory, Android
  gives it again whatever first opened it. `plugins/withFreshLaunch.js` stops a tap on
  the widget, or something shared, being done again.
- **Links** away from the app itself (help, privacy, other sites) open in the phone's
  browser.

## Building

Built on GitHub's machines, for free: Actions > Build the phone apps > Run workflow
(`.github/workflows/phone-apps.yml`). With "send", it goes on to TestFlight and Play's
internal track.

Or by EAS, under the Startbook Expo account, as Startbook's app is (`eas.json`). The two
share its free plan's 15 builds a month for each kind of phone:

    npm install
    eas build --profile preview --platform android    # an .apk to try
    eas build --platform all --auto-submit             # to TestFlight and Play's internal track

`EXPO_PUBLIC_SITE` points it at another copy of the site, such as a local one.
