# Tab & Tick

A fast to-do list that works with Google Tasks. It runs as a website and as a
Chrome extension that opens in every new tab, from the same files, and as an iPhone and
Android app that shows the website (`mobile/`). There is no
server or build step. Not made or endorsed by Google.

## Using it

- **Add a task** adds one at the top. It is saved once it has a title.
- **Typing** in a row edits its title, and saves shortly after you stop.
- **The circle** completes a task, or reopens it. A completed subtask stays under its
  task until that is completed too, and reopening it reopens that.
- **Editing a task** shows its details under it: notes, and **Today**, **Tomorrow** or
  any date as its due date, and **Add deadline** sets a second date, the day it must be done by, as in
  Google Tasks (not for a repeating task). A list can be sorted by deadline, and reminders come on a deadline's day too.
  On the website and in the phone apps, **Add time** gives a dated task a reminder time of its own, in place of the time for all tasks: Google's API
  has no time for a task, so Tab & Tick's server keeps it, and Google's own apps don't show it. Elsewhere a line shows the date, the deadline and the start of the notes.
  A task made from an email in Gmail shows the email under it, to open it, as do ones
  from a Keep note or a Chat message.
- **On a phone,** tapping a task opens it on a page of its own, as in Google Tasks' app: its list, which
  can be changed there, title, details, dates and subtasks, and **Mark completed** at the bottom. The
  arrow at the top, or the phone's Back button, goes back to the list. **+** opens a panel above the
  keyboard for a new task, with details, date and deadline a tap away: **Save** adds it, and Enter
  adds it and starts another.
- **The dots on the right** of a row open its menu: notes and due date, subtasks,
  moving and deleting.
- **Delete** in the menu deletes a task and any subtasks, and moves on to the next.
  Deleting a task that repeats in Google Tasks deletes all of it, past and future, as
  Google Tasks does (not in a shared list).
- **Cmd/Ctrl+Enter** ticks a task, or reopens it, and moves on to the next. With
  several tasks picked, it ticks them all.
- **Pasting several lines** makes a task of each.
- **A date at the end of a title** becomes its due date when you leave it: "Pay rent
  fri", "Dentist tomorrow", "Birthday on 5 dec", "Taxes 31/1", "in 2 weeks", "next
  week", and as you'd say it, "on the 5th of December", "this Friday", "in two weeks".
  "sun", "sat" and "wed", being words too, count only after "on", "by", "due", "this"
  or "next" ("Football on sat"). Undo, or Cmd/Ctrl+Z, puts the words back, and they're then left alone.
- **Coming back** to the tab after a while shows any changes made elsewhere.
- **Without a connection,** the website still opens (`sw.js` keeps its files), says
  you're offline, and shows your lists as they were when it last had one: a copy of each
  account's lists and unfinished tasks is kept in the browser. Ticking, deleting, moving
  within a list, new tasks and changes to titles, notes and dates are done at once, kept
  in the browser until Google has them (so closing the app doesn't lose them), and sent
  in the order they were done when there's a connection, each unless Google has a newer
  change to that task by then. So is moving a task to another of your Google lists, with
  its subtasks. Moving one to or from a shared list, or moving a completed task within its
  list, needs the connection. Logging out of an account deletes what's kept for it, and says
  first if anything's still waiting.
- **On a phone or tablet,** hold a task, or choose **Select** in its menu, to pick it; tap others
  to add them, then **Tick** or **Delete** them from the bar at the bottom.
- **Search** at the top, or **/**, shows only the tasks whose title or notes have every word.
  Moving and indenting wait until it's cleared.
- **Enter** splits a row in two. **Backspace** at the start joins it to the row
  above, and **Delete** at the end joins the next one to it.
- **Drag the handle** to move a task: right to make it a subtask, left to move out.
  A phone has no handle: hold the task, then move it.
- **Tab** makes a task a subtask, along with any subtasks of its own, and **Shift+Tab**
  moves it out, taking the subtasks below it as its own.
- **Shift+up/down** or **Shift+click** picks several tasks in a row, and **Cmd/Ctrl+click**
  adds or takes away one at a time. Then **Delete** or **Backspace** deletes them,
  **Tab**, **Shift+Tab** and **Alt+up/down** move them, and **Cmd/Ctrl+C** copies their
  titles. **Escape**, an arrow key or a click goes back to typing.
- **Alt+up/down** moves a task. **Cmd/Ctrl+]** and **[** indent it from anywhere.
- **Completed** tasks load as you scroll. Drag one up among the open tasks to reopen it
  there. Drag it onto another list, or use **Move to** in its menu, to move it there,
  still completed. **Delete all completed tasks**, in a list's menu, deletes them after
  asking, except any with open subtasks.
- **Lists** appear side by side. Untick one in the sidebar to hide it, and the chevron by
  Lists folds them away. **☰** hides the sidebar. The menu on a
  card renames, hides or deletes it, and a task's menu, or dragging, moves it to
  another list. It also sorts the list by date, under a heading for each day, or by
  title, as Google Tasks can; this device remembers it, and My order puts Google's
  order back. Tasks are reordered in My order. A phone shows one list at a time, with a tab for each, and swiping
  sideways goes to the next list or the one before; once a list is hidden, **Hidden
  lists** at the end of the tabs opens the lists, to show it again. Drag a list by its
  heading or in the sidebar, or on a phone hold its tab and then move it, or use
  **Move left** and **Move right** in its menu, to put your lists in another order. Google Tasks keeps no order for lists, so Tab & Tick remembers it: on the website and in the phone apps for all your devices,
  and in the extension on that browser. A list made since goes last.

**Shared lists** can be shared with anyone with a Google
account, to see and change together, such as a household's shopping. Google Tasks can't
share a list, so each person has it as a normal list in their own Google Tasks, and Tab
& Tick's server keeps them matched. So a shared list is in Gmail, Calendar, Google's
Tasks app and "Hey Google" too. **Share** on any list but your first shares that list;
**Create shared list** in the sidebar makes a new one. You add people by their Google
email and send them the link; the list appears in their Google Tasks once they open it.
Changes made in Tab & Tick reach the others in moments, and those made in Google's own
apps within about a minute. As in Google Docs, the faces by **Share** are ringed for
those who have the list open now, and a face on a task shows who is typing in it. When two people change the same task at once, both changes
are kept unless they changed the same thing, when the later wins; an edit beats a
delete. Until the server has your permission to reach your Google Tasks (the share
dialog asks), or if you delete your copy there, Tab & Tick shows the list from the
server instead.

**More than one Google account:** the account menu lists the others
under yours, and **Add another account** adds one. Switching is at once for an account
used in this tab within the hour, and otherwise Google's window opens and closes by
itself. Each account keeps its own hidden lists. **Log out** logs out of the one in use
and goes to the next.

In the extension, Chrome's own account signs in through Chrome and stays signed in;
others sign in through Google's page for extensions, and renew by themselves while
they're signed in to Google in Chrome. For shared lists, it gets its own session with
Tab & Tick's server from Google's page, quietly, and gives the server permission to keep
them in your Google Tasks when you click **Allow**.

**Reminders:** on the day a task is due, at 9:00 unless you choose another time, as
Google's own apps do. **Reminders** in the account menu turns them off or moves them, for
the account on every device. Tab & Tick's server sends them to the phone app and to
browsers that allow notifications (Web Push; `sw.js` shows them), and the Chrome extension
reminds by itself with `chrome.alarms` (`background.js`), from the tasks with dates the page
last saw. Clicking one opens its task. See `reminders.js`.

**Siri:** "Hey Siri, add a task" on an iPhone, iPad or Mac runs a shortcut (`siri/`), which
asks what, and adds it to your Google Tasks through Tab & Tick's server: "Milk to Shopping"
names a list, and a date at the end is read as when typed. **Add tasks with Siri** in the
account menu makes the key it needs, and chooses the list it adds to otherwise. In the
iPhone app, "Hey Siri, add a task in Tab & Tick" needs no shortcut: the app gets a key of
its own when you log in (`mobile/siri/`).

**Import from Microsoft To Do**, in the account menu on the website and in the phone app
(from 1.1.7): sign in to Microsoft, pick lists, and each becomes a new Google Tasks list,
with its tasks' titles, notes, due dates, steps (as subtasks), whether they're done, and a
reminder on the due date as the task's reminder time. Microsoft's lists are read in the
browser (Microsoft Graph, Tasks.Read only) and never reach the server. At the end it lists,
task by task, what Google Tasks has no place for. Importing again brings only what's new,
and carries on after an import that stopped part-way. Not in the extension. It isn't
offered until the client ID of Tab & Tick's app registration at Microsoft is in `import.js`.

**?** or **Cmd/Ctrl+/** shows all the keyboard shortcuts, as does the account menu.

**Cmd/Ctrl+Z** undoes completing, moving, indenting and splitting, and deleting and
joining within 7 seconds. If you have typed since, it undoes typing instead. Google is only told
to delete anything once that time is up, or when the page closes.

## Known limits

- Stars, repeats, times of day, attachments and Google's own reminders aren't in
  Google's API. Tab & Tick's reminders (below) are its own.
- A task that repeats keeps its date, as Google won't clear it; Tab & Tick says so.
- Google has no deadline for a task that repeats. In a shared list, if someone has made their
  own copy of a task repeat in Google Tasks, the others have its deadline and they don't.
- A task with subtasks can't be moved to another list.
- On the website, Google's sign-in lasts an hour. Tab & Tick's server (below) keeps
  you logged in by getting a fresh one before each hour is up. Without it, your next
  click or key near the end of the hour renews it in a Google window that closes by
  itself. The extension stays signed in, as Chrome looks after it.

## Files

| File | What it does |
| --- | --- |
| `index.html`, `style.css` | The page. On the website it starts as Tab & Tick's home page (`#home`) until you log in |
| `site.css`, `privacy/`, `terms/`, `support/`, `it-admins/`, `img/` | The website's own pages, and the home page's styles and video; not in the extension |
| `siri/` | The Siri shortcut, and how to set it up. `tools/make-shortcut.py` makes and signs the shortcut, on a Mac signed in to iCloud; its signature lasts until December 2027, so make it again before then |
| `auth.js` | Signing in, as a website or as an extension |
| `tasks.js` | Lists, tasks, and everything that talks to Google Tasks |
| `sw.js` | Keeps the website's own files, so it opens offline, and shows reminders sent to the browser |
| `reminders.js` | Reminders: says where they go and when, and the Reminders dialog |
| `import.js` | Import from Microsoft To Do: Microsoft's sign-in, reading To Do, and making the lists in Google Tasks; website and phone app only |
| `background.js` | The extension's own reminders |
| `cloud.js`, `supabase.js` | The link to Tab & Tick's server, and Supabase's library (2.49.4) |
| `supabase/` | The server: Google sign-in tokens and the functions that use them, and shared lists, with their rules and tests |
| `shared.js` | Shared lists: which of your Google lists are shared, telling the server of changes, and showing a list from the server (answering as Google Tasks would) until it's in your Google Tasks |
| `script.js` | Buttons, keys, dragging and counts |
| `taskpage.js` | On a phone, a task on a page of its own, the panel for a new one, and the phone's Back button |
| `manifest.json`, `icons/` | The Chrome extension. The add-task icon is from Material Symbols, under the Apache License 2.0 in `icons/LICENSE-material-symbols.txt` |
| `mobile/` | The iPhone and Android app: the website, shown full screen, signing in through the phone's browser (see `mobile/README.md`). `signed-in/` hands Google's answer on to it, and on the website hands Microsoft's back to the page (`import.js`) |
| `jquery.js` | jQuery 3.7.1 |

## The extension

Published on the Chrome Web Store as
[Tab & Tick](https://chromewebstore.google.com/detail/tab-tick/amidicalcieolbecimlogomhnokopigp).
The store package is made by `tools/build-store.py`. To work on it locally:

1. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**
   and pick this folder.
2. `oauth2.client_id` in `manifest.json` must be an OAuth client of type **Chrome
   Extension** whose item ID matches the extension's. The `key` in the manifest
   fixes that ID as `jaanjobpenabcgjkjehbplfcgadikbbm`.

After changing a file, press reload on `chrome://extensions`.

## Tests

    node tests/app.test.mjs
    node tests/shared.test.mjs
    deno test -A supabase/tests/copies.test.ts
    deno test -A supabase/tests/session.test.ts
    deno test -A supabase/tests/sign_in.test.ts
    deno test -A supabase/tests/voice.test.ts
    deno test -A supabase/tests/widget.test.ts

The first two run the app in headless Chrome (Node 22 or later), pressing keys and
clicking as a person would. The first is against a small fake of Google Tasks that
refuses what the real one refuses; the second has two people, each in their own tab,
sharing a list through a local copy of Tab & Tick's server and the sync, with Google
Tasks in memory (`supabase/tests/sync_server.ts`, Deno), and a stranger who must see
none of it. The third tests the sync on its own, against Google Tasks in memory
(`supabase/tests/fake_google.ts`, which behaves as Google was seen to). The second and
third need Docker and the local server (see their first lines), and Deno.
`session.test.ts` and `sign_in.test.ts` check logging in and staying logged in, against
a Supabase and a Google that exist only in the test: a refresh token never leaves the
server, and no one is logged out because something didn't answer. `voice.test.ts` and
`widget.test.ts` test Siri's and the home-screen widget's parts of the server. These
four need nothing else running.
`supabase/tests/shared_lists.sql` checks the server's rules on their own.
`SHOTS=folder` saves pictures of the screens. GitHub runs them all on every push.

## Releasing

Change `version` in `manifest.json`, commit, then push a tag to match:

    git tag v1.1.5 && git push origin main v1.1.5

`.github/workflows/publish.yml` then builds the package, uploads it to the Chrome Web
Store and submits it for review. It needs four repository secrets, listed at the top of
that file. Changes to the store listing or privacy answers are still made in the
dashboard, before tagging.

## The website

    python3 -m http.server 8080

Pushes to `main` are published by GitHub Pages at https://tabandtick.com (the `CNAME`
file; DNS is at Squarespace). This repo is the organisation's Pages site, so
tabandtick.github.io also redirects there. The home page, privacy, terms, support and
IT admins' pages are here too: `tabandtick.com` is the home page until you log in, then
the app, and the parts marked `<!-- site -->` in `index.html` are left out of the extension.
`app/` only sends the app's old address (`/app/`, which old share links use) on to `/`.
Links to shared lists are `tabandtick.com/join/#list=<id>`. On a phone with the iPhone
or Android app, they open the app: `.well-known/` says the app may (Apple's
`apple-app-site-association` and Google's `assetlinks.json`, with the fingerprints of Play's
signing key, for the store's copy, and of the EAS key the builds are signed with, for a
build installed directly), and `_config.yml` has GitHub Pages include it. Anywhere else, `join/` sends
the link on to `/`, as `app/` does.

Google sign-in only works from addresses listed under "Authorised JavaScript
origins" for the OAuth client in `auth.js`, and the server's functions only answer the
addresses in `ORIGINS` (`supabase/functions/_shared/common.ts`).

## The server

Tab & Tick's server is a Supabase project (`tabandtick`, London) that keeps the website
signed in. Logging in gets a one-time code from Google's window; the function
`google-sign-in` swaps it for Google's tokens and keeps the refresh token, encrypted
(AES-GCM, with `TOKEN_KEY`, a function secret). `google-token` returns a fresh
hour-long Google token for a signed-in Supabase session, and `google-sign-out` forgets
it unless you're in a shared list, have a Siri key, or get reminders on another device. `delete-account` deletes an account and everything
kept for it, when you choose Delete account in the account menu (`forget_account`, then
the account itself). Only tokens limited to Tab & Tick's own scopes are kept, and ones
unused for six months are deleted daily.

It also keeps shared lists: their people, and a record of each list in the middle,
which is how `google-copies` keeps everyone's Google list for it matched
(`supabase/functions/_shared/copies.ts`). It reads and changes those lists and no
others. It runs when someone changes a shared list in Tab & Tick, when the database
sees a change (a trigger, through `pg_net`), and every minute (`pg_cron`), for changes
made in Google's own apps, which Google doesn't announce.

While a shared list is open, its people's pages also tell each other of each change as
it's made, on the list's private Realtime channel (`live:` and the list's id), so it
shows at once, ahead of the sync. Only the list's people may use it
(`…_live_channels.sql`). Each page also says there whether it has the list open, and
which task it's typing in, when that changes and every 20 seconds. (Realtime's own
presence allows each page only 5 changes in 30 seconds, then closes the channel.)

For Siri, the function `voice` takes what was said, with a key made in Tab & Tick
(`make_voice_key`; only its hash is kept), and adds it to that person's Google Tasks with
their kept token, waking the sync if it's a shared list (`supabase/functions/_shared/voice.ts`).

For the phone app's home-screen widget, the function `widget` takes the app's own key
(made with `app` set: a shortcut's key can't read tasks) and sends one list's open tasks,
or your lists' names to choose one, or ticks a task, waking the sync if it's a shared
list. It keeps none of it (`supabase/functions/_shared/widget.ts`).

Reminders: each phone and browser that takes them says so to `reminders`, with its push
address and time zone. Every minute, `pg_cron` wakes the same function with the vault's
`reminders_key`; `claim_reminders` gives it the devices whose chosen time has come
(within two hours, once a day), and it reads what's due that day from Google Tasks and
sends it: through Apple (APNs) to iPhones, Firebase Cloud Messaging to Android, and Web
Push (RFC 8291, signed with VAPID) to browsers (`supabase/functions/_shared/reminders.ts`,
`push.ts`). A device the push service says is gone is forgotten, as is one unseen for three
months.

    supabase db push --remote                 # the tables, in supabase/migrations
    supabase functions deploy google-copies   # each function in supabase/functions

Function secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (the Website sign-in
client's), `TOKEN_KEY`; for reminders, `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (its
public half is in `reminders.js`), `APNS_KEY_ID`, `APNS_TEAM_ID` and `APNS_KEY` (an Apple
push key, .p8), and `FIREBASE_SERVICE_ACCOUNT` (a service account's JSON key, for FCM).
Without one, reminders to those devices are skipped. Google is turned on as a sign-in provider in Supabase with the
same client ID. In the database's vault, `project_url` is the project's address, for the
trigger and the cron to reach `google-copies`; the key they send is made by the
migration.

## Copyright

Copyright © 2026 STARTBOOK LTD, trading as Tab & Tick. All rights reserved. The code is published so that anyone can
see what the app does; it isn't licensed for reuse. The add-task icon is from Material
Symbols, under its own licence in `icons/LICENSE-material-symbols.txt`.
