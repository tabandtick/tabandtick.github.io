// ---- On a phone, a tapped task opens on a page of its own, as in Google Tasks' app: Back
// and its menu at the top, its list, a large title, details, dates and subtasks, and Mark
// completed at the bottom. A computer or tablet edits tasks in the list instead.
//
// The page is the task's own row (its li), shown over everything by .on-page, so all that's
// done to a row works there too: typing, saving, dates, undo, and other people's changes.
// Only what a row doesn't have is added to it: see parts().
//
// Each page is an entry in the browser's history, so that the phone's Back button closes it
// rather than leaving Tab & Tick: a task is one entry, and a subtask opened from its page
// another. What's open is put right at once, and the history follows: see step().
//
// The + button's panel, above the keyboard with Save, as in Google's app too, is the same
// thing by another look (.on-panel): the new task's own row, and an entry in the history.
// Enter there leaves the focus in its field, which goes on as the next one: see splitInPanel.
var taskPage = (function() {
  var phone = window.matchMedia('(max-width: 600px) and (pointer: coarse)');
  // The tasks open, { el, at }: el its .todo, at how far it's scrolled. The last is on show.
  // In the panel, also { added, open }: the .todos written there, and which of the lines for
  // details and dates are open.
  var trail = [];
  var listAt = 0;         // how far the list under them is scrolled
  var going = null;       // until the history has gone back: a timer, in case it never says so
  var next = null;        // a task to open then, { el, adding }
  // An Android WebView older than 139 doesn't say where the keyboard is, so the panel would be
  // under it: a new task's written in the list there
  var blind = /; wv\)/.test(navigator.userAgent) && +(/Chrome\/(\d+)/.exec(navigator.userAgent) || [0, 0])[1] < 139;
  var tapAt = 0;          // when a tap last picked a task: its click isn't for opening it
  var made = null;        // see parts()

  function top() { return trail.length ? trail[trail.length - 1].el : null; }
  function row() { return $(top()).parent(); }
  function shown() { return trail.length > 0; }
  function adding() { return shown() && trail[trail.length - 1].added ? trail[trail.length - 1] : null; }
  function wasAdded(el) { return !!el && !!adding() && adding().added.some(function(a) { return a === el || (a.id && a.id === el.id); }); }
  function has(el) { return trail.some(function(t) { return t.el === el || (!!el && !!el.id && t.el.id === el.id); }); } // (or its row made again: see sync)
  function push() {
    history.pushState({ taskPage: trail.length }, '');
    if (window.inApp && inApp.moved) inApp.moved();
  }

  // Go back so many pages in the history, what's shown having gone back already
  function step(n) {
    clearTimeout(going);
    going = setTimeout(arrived, 1000);
    history.go(-n);
  }

  function arrived() {
    var then = next;
    clearTimeout(going);
    going = next = null;
    if (then) open(live($(then.el)).parent(), then.adding);
  }

  window.addEventListener('popstate', function(event) {
    var depth = (event.state && event.state.taskPage) || 0;
    if (window.inApp && inApp.moved) inApp.moved();
    if (depth > trail.length) return history.go(trail.length - depth); // not there yet; or Forward, to a task that's closed
    var more = depth < trail.length ? leave(trail.length - depth) : 0; // the phone's Back button
    if (more) step(more);
    else if (going) arrived();
  });

  // A reload leaves the history on a task's page, which isn't open any more
  if (history.state && history.state.taskPage) step(history.state.taskPage);

  // While the phone's keyboard is up, the page is only as tall as what that leaves in view:
  // otherwise the phone slides all of it up to show what's typed in, with Back off the top.
  // And the panel sits on the keyboard.
  var seen = window.visualViewport, tall = 0;

  function fit() {
    if (!seen) return;
    var root = document.documentElement, up = shown() && seen.scale < 1.05 && root.clientHeight - seen.height > 120;
    var now = up ? Math.round(seen.height) : 0, active = document.activeElement;
    root.classList.toggle('keys', up);
    root.classList.toggle('keys-short', up && now < 300); // a phone on its side: no room for the bar too
    if (up) {
      root.style.setProperty('--seen-top', Math.round(seen.offsetTop) + 'px');
      root.style.setProperty('--seen', now + 'px');
    }
    if (up && now !== tall && active && $.contains(row()[0], active)) active.scrollIntoView({ block: 'nearest' });
    tall = now;
  }

  if (seen) {
    seen.addEventListener('resize', fit);
    seen.addEventListener('scroll', fit);
  }

  // Opens a task, over the list or over the task it's a subtask of. Or a new one, in the panel.
  function open(li, isNew) {
    var el = li.children('.todo')[0], active = document.activeElement;
    if (!el || el.arriving || has(el)) return;
    if (going) { next = { el: el, adding: isNew }; return; }
    if (active && active !== document.body) active.blur(); // saves what was being typed; and no keyboard
    if (!$.contains(document, el)) return; // it was blank, so it went
    if (!shown()) listAt = window.scrollY;
    trail.push(isNew ? { el: el, at: 0, added: [el], open: {} } : { el: el, at: 0 });
    push();
    show(true);
    if (isNew) $(el).focus();
  }

  // Focus has gone to another row, as Enter and Backspace do: its page now. A subtask of
  // the one shown opens over it.
  function follow(li) {
    var el = li.children('.todo')[0], at = trail.map(function(t) { return t.el; }).indexOf(el), was = top();
    if (li.parent()[0] !== row().parent()[0]) return close(true);
    if (adding()) { // on to the next new one, or back to the last; not to one that was there before
      if (!wasAdded(el) && el.id) return close(true);
      if (!wasAdded(el)) adding().added.push(el);
      trail[trail.length - 1] = { el: el, at: 0, added: adding().added, open: {} };
      return show();
    }
    if (at >= 0) {
      var n = trail.length - 1 - at;
      trail.length = at + 1;
      step(n);
    } else if (el.parentTask && el.parentTask === taskKey(was) && !going) {
      trail.push({ el: el, at: 0 });
      push();
    } else trail[trail.length - 1] = { el: el, at: 0 };
    show();
  }

  // Closes the last n pages. Gives how many more went with them, as their tasks have gone.
  function leave(n, focused) {
    var active = document.activeElement, li = row(), el = top(), more = 0;
    if (!focused && active && li.length && $.contains(li[0], active)) active.blur(); // saves
    if (adding() && adding().added.some(function(a) { return $.trim(a.value); })) listAt = 0; // where they are: the top
    trail.length = Math.max(0, trail.length - n);
    while (shown() && !find(trail[trail.length - 1])) {
      trail.pop();
      more++;
    }
    if (shown()) show();
    else hide(focused);
    if (el) setTimeout(function() { dropIfBlank(el); });
    return more;
  }

  function back() {
    if (shown()) step(1 + leave(1));
  }

  function close(focused) {
    var n = trail.length;
    if (!n) return;
    leave(n, focused);
    step(n);
  }

  // A task's row as it is now: the list makes new ones when it's loaded again
  function find(t) {
    var now = live($(t.el));
    if (!now.length || !now.closest('ul.list').length) return false;
    t.el = now[0];
    return true;
  }

  // What the page has that a row in the list doesn't. Made once, and moved from row to row.
  function parts() {
    function svg(d) { return '<svg class="icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>'; }
    if (!made) made = {
      top: $('<div class="page-top"><button type="button" class="page-back" aria-label="Back">' + svg('M20 12H5M11.5 5.5L5 12l6.5 6.5') + '</button></div>'),
      where: $('<div class="page-where"><label><select aria-label="List"></select>' + svg('M7 10l5 5 5-5') + '</label><span></span></div>'),
      subs: $('<div class="page-subs">' + svg('M5 5v8a3 3 0 0 0 3 3h11M15.5 12.5L19 16l-3.5 3.5') + '<div class="page-sub-list"></div><input type="text" class="page-add" placeholder="Add subtasks" aria-label="Add subtasks" autocomplete="off" enterkeyhint="done" maxlength="1024"/></div>'),
      bar: $('<div class="page-bar"><button type="button" class="page-tick"></button></div>'),
      panel: $('<div class="page-panel"><button type="button" data-line="notes" aria-label="Add details">' + svg('M4 7h16M4 12h16M4 17h10') + '</button>'
        + '<button type="button" data-line="dates" aria-label="Add date">' + svg('M12 3.5a8.5 8.5 0 1 1 0 17a8.5 8.5 0 0 1 0-17M12 7.5V12l3 2') + '</button>'
        + '<button type="button" data-line="deadlines" aria-label="Add deadline">' + svg('M6 21V4M6 4.5h12l-2.8 4.2L18 13H6') + '</button>'
        + '<button type="button" class="panel-save">Save</button></div>'),
      scrim: $('<div class="panel-scrim"></div>').on('click', function() { close(); })
    };
    return made;
  }

  function show(opened) {
    var li = row(), p = parts(), t = trail[trail.length - 1];
    $('ul.list > li.on-page').not(li).each(function() { plain($(this)); });
    if (!li.hasClass('on-page') || !$.contains(li[0], (t.added ? p.panel : p.top)[0])) {
      li.addClass('on-page').toggleClass('on-panel', !!t.added).attr({ role: 'dialog', 'aria-modal': 'true', 'aria-label': t.added ? 'New task' : 'Task' });
      if (t.added) {
        li.append(p.panel).children('.todo').attr('placeholder', 'New task');
        $('body').append(p.scrim);
      } else li.prepend(p.top, p.where).append(p.subs, p.bar);
      p.subs.find('.page-add').val('');
    }
    if (opened) {
      $('li.selected').removeClass('selected');
      selected = $();
      li.addClass('page-in').one('animationend', function() { li.removeClass('page-in'); });
    }
    $('body').addClass('task-open');
    closeMenu();
    refresh();
    autosize(li.children('.todo'));
    autosize(li.find('.notes'));
    fit();
    li[0].scrollTop = t.at;
  }

  // Back to a row in the list
  function plain(li) {
    li.removeClass('on-page on-panel page-in with-notes with-dates with-deadlines').removeAttr('role aria-modal aria-label').children('.todo').attr('placeholder', 'Title');
  }

  function hide(focused) {
    $.each(parts(), function(name, part) { part.detach(); });
    $('ul.list > li.on-page').each(function() { plain($(this)); });
    $('body').removeClass('task-open');
    fit();
    closeMenu();
    if (!focused) {
      $('li.selected').removeClass('selected');
      selected = $();
    }
    refreshRows(); // their sizes, and its place in a sorted list
    window.scrollTo(0, listAt);
  }

  // What's in those parts: only changed if it's different, or a tap under way would be lost
  function refresh() {
    if (!shown()) return;
    var el = top(), todo = $(el), li = row(), p = parts(), ticked = todo.hasClass('checked'), panel = adding();
    if (panel) {
      var has = current(todo), filled = { notes: has.notes, dates: has.due, deadlines: has.deadline };
      $.each(filled, function(line, value) {
        li.toggleClass('with-' + line, !!(value || panel.open[line]));
        p.panel.children('[data-line=' + line + ']').toggleClass('on', !!value).attr('aria-expanded', String(!!(value || panel.open[line])));
      });
      p.panel.children('.panel-save').prop('disabled', !($.trim(has.title) || has.notes || has.due || has.deadline));
      return;
    }
    var parent = li.hasClass('subtask') ? byKey(el.parentTask) : $();
    function differs(part, now) {
      now = JSON.stringify(now);
      if (part[0].drawn === now) return false;
      part[0].drawn = now;
      return true;
    }
    var listId = el.card[0].list, can = movable(li);
    var names = $.map(lists, function(list) { return list.viewOnly && list.id !== listId ? null : { id: list.id, title: list.title }; }); // nothing goes in one you can only view
    if (differs(p.where, [names, listId, can, parent.val()])) {
      p.where.find('select').empty().append($.map(names, function(list) { return $('<option></option>').val(list.id).text(list.title); })).val(listId).prop('disabled', !can);
      p.where.find('label').toggle(!parent.length);
      p.where.find('span').text(parent.length ? 'Subtask of ' + ($.trim(parent.val()) || 'new task') : '');
    }
    var subs = subtaskRows(todo).get();
    // Each one's date and deadline as its row says them under it in the list (see renderMeta)
    var drawn = $.map(subs, function(sub) {
      var t = $(sub).children('.todo'), done = t.hasClass('checked'), when = $(sub).find('.when'), until = $(sub).find('.until');
      return { key: taskKey(t[0]), title: $.trim(t.val()), done: done, when: done ? '' : when.text(), late: when.hasClass('overdue'),
        until: done ? '' : until.text(), gone: until.hasClass('overdue') };
    });
    if (differs(p.subs, drawn)) {
      p.subs.children('.page-sub-list').empty().append($.map(drawn, function(sub) {
        return $('<div class="page-sub"></div>').toggleClass('done', sub.done).attr('data-key', sub.key).append(
          $('<button type="button" class="page-sub-tick" role="checkbox"></button>').attr({ 'aria-checked': String(sub.done), 'aria-label': (sub.done ? 'Reopen ' : 'Complete ') + (sub.title || 'new task') }),
          $('<button type="button" class="page-sub-open"></button>').append($('<span class="title"></span>').text(sub.title || 'No title'),
            sub.when ? $('<span class="sub-when"></span>').toggleClass('overdue', sub.late).text(sub.when) : null,
            sub.until ? $('<span class="sub-until"></span>').toggleClass('overdue', sub.gone).text(sub.until) : null));
      }));
    }
    var adds = !li.hasClass('subtask') && !ticked && !el.assigned && !viewOnly(el.card);
    p.subs.toggleClass('adds', adds).toggle(adds || subs.length > 0);
    p.bar.children('.page-tick').text(ticked ? 'Mark uncompleted' : 'Mark completed');
  }

  // The rows were made again, or some went (see refreshRows): the task's new row, or back
  // from it if it's not there any more
  function sync() {
    if (!shown()) return;
    if (!find(trail[trail.length - 1])) {
      var last = adding() && adding().added.filter(function(a) { return live($(a)).length; }).pop();
      if (last) { // a blank one went, with Backspace: back to the one before, which has the focus next
        trail[trail.length - 1] = { el: live($(last))[0], at: 0, added: adding().added, open: {} };
        return show();
      }
      var n = leave(1, true);
      return step(1 + n);
    }
    if (row().hasClass('on-page') && $.contains(row()[0], (adding() ? parts().panel : parts().top)[0])) return refresh();
    show();
  }

  function tick() {
    var box = row().children('input[type=checkbox]');
    back();
    box.prop('checked', !box.prop('checked')).trigger('change');
    refresh(); // back on the page of the task it's under
  }

  function remove() {
    var todo = $(top());
    if (cantChange(todo[0].card) || hasOpenSubtasks(todo)) return;
    back();
    removeRow(todo);
  }

  // The subtask typed at the end of the page, when Enter's pressed or it's left
  function add(another) {
    var input = parts().subs.find('.page-add'), title = $.trim(input.val());
    if (!title || !shown()) return;
    if (another) { // deleted as if by hand: just set to nothing, an iPhone loses what's typed fast after it
      input[0].select();
      document.execCommand('delete');
    }
    if (input.val()) input.val('');
    addSubtaskCalled($(top()), title);
    if (another) input[0].scrollIntoView({ block: 'nearest' }); // the new one has moved it down
  }

  document.addEventListener('scroll', function(event) {
    if (shown() && event.target === row()[0]) trail[trail.length - 1].at = event.target.scrollTop;
  }, true);

  // The panel's task, which is saved once it's left (see writing), is saved too if the app goes
  // into the background, where the phone may close it without a word
  document.addEventListener('visibilitychange', function() {
    if (document.hidden && adding()) saveTask($(top()));
  });

  $(document).ready(function() {
    // What in a row isn't for opening its task
    var OTHER = 'input, button, a, select, .menu, .handle, .details';
    $('#cards')
      // Pressing a task doesn't take the focus from one being written: if it did, that would
      // close up, and the tasks move before the tap lands
      .on('mousedown', 'ul.list > li', function(event) {
        if (phone.matches && !shown() && !$(event.target).closest(OTHER + ', textarea').length) event.preventDefault();
      })
      .on('click', 'ul.list > li', function(event) {
        if (!phone.matches || shown() || picked || Date.now() < heldUntil || Date.now() - tapAt < 400) return;
        if ($(event.target).closest(OTHER).length || $(this).has('.todo:focus, .details :focus').length) return; // or it's being written here
        open($(this));
      })
      .on('focusin', 'ul.list > li', function() {
        if (shown() && this !== row()[0]) follow($(this));
      })
      // Nor do the page's buttons take it, or the keyboard would come and go
      .on('mousedown', '.page-top button, .page-sub button, .page-bar button, .page-panel button', function(event) { event.preventDefault(); })
      .on('click', '.page-back', back)
      .on('click', '.page-tick', tick)
      .on('click', '.panel-save', function() { close(); }) // which saves it, as leaving a task does
      .on('click', '.page-panel [data-line]', function() {
        var line = $(this).attr('data-line'), now = !row().hasClass('with-' + line);
        adding().open[line] = now;
        refresh();
        if (line === 'notes') row().find(now ? '.notes' : '.todo').focus();
      })
      .on('change', '.page-where select', function() {
        var todo = $(top()), id = this.value;
        close();
        made.where[0].drawn = null; // it says the other list, which it may not go to
        moveToList(todo, id);
      })
      .on('click', '.page-sub-tick', function() {
        var box = byKey($(this).parent().attr('data-key')).siblings('input[type=checkbox]');
        box.prop('checked', !box.prop('checked')).trigger('change');
        refresh();
      })
      .on('click', '.page-sub-open', function() { open(byKey($(this).parent().attr('data-key')).parent()); })
      .on('keydown', '.page-add', function(event) {
        if (event.key !== 'Enter' || (event.originalEvent && event.originalEvent.isComposing)) return;
        event.preventDefault();
        add(true);
      })
      .on('focusout', '.page-add', function() { add(); });
  });

  return {
    phone: function() { return phone.matches; },
    // The panel: for a new task, where there's room to show it; whether it's open; and
    // whether a task was written there
    canAdd: function() { return phone.matches && !blind; },
    add: function(li) { open(li, true); },
    adding: function() { return !!adding(); },
    added: wasAdded,
    // A task written in the panel and now just above it, as its field goes on as the next
    // one (see splitInPanel): that one's details and dates start closed
    wrote: function(el) {
      var t = adding();
      if (!t) return;
      t.added.push(el);
      t.open = {};
      refresh();
    },
    // Its field, while its task is only here: saved once it's left, as Google's panel does,
    // so that Enter can leave the focus in it (see saveSoon)
    writing: function(el) { return !!el && !el.id && !!adding() && top() === el; },
    shown: shown, has: has, open: open, back: back, close: function() { close(); }, sync: sync, refresh: refresh, remove: remove,
    // Whether the page is of this row, or of one in this list
    on: function(li) { return shown() && li[0] === row()[0]; },
    within: function(list) { return shown() && $.contains(list, top()); },
    // A subtask's being typed: the list isn't loaded again meanwhile (see busy)
    typing: function() { return shown() && !!parts().subs.find('.page-add').val(); },
    pickTapped: function() { tapAt = Date.now(); }
  };
})();
