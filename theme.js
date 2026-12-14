// Light or dark: as the device is set (the default), or as chosen in the account menu,
// which is kept in this browser. It's here in <head> so the page is drawn that way from
// the start: the dark class on <html> gives style.css's dark colours. The home page
// (site.css) follows the device.
var theme = (function() {
  var KEY = 'tabandtick-theme', device = window.matchMedia('(prefers-color-scheme: dark)'), heard = [], now = read();
  function read() {
    try {
      var value = localStorage.getItem(KEY);
      return value === 'light' || value === 'dark' ? value : '';
    } catch (e) { return ''; }
  }
  function chosen() { // 'light', 'dark' or '' for the device's
    return now;
  }
  function isDark() {
    return chosen() ? chosen() === 'dark' : device.matches;
  }
  function apply() {
    var dark = isDark(), root = document.documentElement;
    root.classList.toggle('dark', dark);
    root.classList.toggle('light', !dark);
    // The browser's bar, as the page: each colour for its own setting if it's the device's
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) {
      var forDark = /dark/.test(metas[i].media);
      metas[i].content = (chosen() ? dark : forDark) ? '#1b1b1b' : '#f8fafd';
    }
    for (var j = 0; j < heard.length; j++) heard[j](dark);
  }
  if (device.addEventListener) device.addEventListener('change', apply);
  else if (device.addListener) device.addListener(apply); // Safari before 14
  window.addEventListener('storage', function(event) { // chosen in another tab
    if (event.key !== KEY) return;
    now = read();
    apply();
  });
  apply();
  return {
    chosen: chosen,
    isDark: isDark,
    choose: function(value) {
      now = value || '';
      try {
        if (value) localStorage.setItem(KEY, value);
        else localStorage.removeItem(KEY);
      } catch (e) { /* storage is blocked: just while the page is open, then */ }
      apply();
    },
    // then(dark) now, and whenever it changes
    follow: function(then) {
      heard.push(then);
      then(isDark());
    }
  };
})();
