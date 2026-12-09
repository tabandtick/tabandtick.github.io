// Android: reopened from Recents, or after Android closed it to save memory, an app is
// given again what first opened it. For Tab & Tick that could be a tap on the widget, or
// something shared from another app, which would be done again. This has it start as if
// from its icon instead, and keeps the latest tap, for one that comes as it's starting.
const { withMainActivity } = require('expo/config-plugins');

const START = `    // What first opened the app isn't done again (plugins/withFreshLaunch.js)
    if (savedInstanceState != null || (intent.flags and android.content.Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) {
      intent = android.content.Intent(android.content.Intent.ACTION_MAIN)
    }
`;
const LATEST = `  override fun onNewIntent(latest: android.content.Intent) {
    intent = latest
    super.onNewIntent(latest)
  }

`;

// Put before the only place in the file the text is; or if Expo has changed it, stop the build
function before(contents, text, add) {
  if (contents.split(text).length !== 2) throw new Error('withFreshLaunch: MainActivity has changed: no single "' + text.trim() + '"');
  return contents.replace(text, () => add + text);
}

module.exports = function withFreshLaunch(config) {
  return withMainActivity(config, (c) => {
    let contents = c.modResults.contents;
    if (!contents.includes('plugins/withFreshLaunch.js')) {
      contents = before(contents, '    super.onCreate(', START);
      contents = before(contents, '  override fun onCreate(', LATEST);
    }
    c.modResults.contents = contents;
    return c;
  });
};
