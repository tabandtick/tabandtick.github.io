// The task count, buttons and keys. tasks.js does everything that talks to Google.

$.fn.setCursorPosition = function(start, end) {
    if(!end) end = start;
    return this.each(function() {
        if (this.setSelectionRange) {
            this.focus();
            this.setSelectionRange(start, end);
        } else if (this.createTextRange) {
            var range = this.createTextRange();
            range.collapse(true);
            range.moveEnd('character', end);
            range.moveStart('character', start);
            range.select();
        }
    });
};

function updateToDoCount() {
	$('#cards .card').each(function() {
		var card = $(this), list = findList(this.list);
		if (!this.loaded || !list) return;
		card.find('.empty').toggle(!card.find('.claire li').length);
		list.count = card.find('.claire .todo').not('.checked').filter(function() { return this.value.length > 0; }).length;
		showCount(list);
	});
	showTabCounts();
	showAssigned();
}

// A row can only be dragged once it has a title.
function toggleToDoCheckboxes() {
	$('.todo').each(function() {
		$(this).parent().toggleClass('unhide', this.value.length > 0);
	});
}

var selected = $();
var tabbing = false;

// The card last used, for the Create button.
// The list a new task goes in: the one being edited, or on a phone the one shown.
function currentCard() {
	var card = selected.closest('.card:visible');
	if (card.length) return card;
	card = $('#cards .card.current:visible');
	return card.length ? card : $('#cards .card').first();
}

// Delete one task or several, and their subtasks, and go to the row after them.
function deleteAndMoveOn(todos) {
	if (!todos.length || cantChange(todos[0].card)) return;
	if (todos.toArray().some(function(el) { return hasOpenSubtasks($(el)); })) return;
	var rows = todos.parent();
	todos.each(function() { rows = rows.add(subtaskRows($(this))); });
	var row = rows.last().nextAll('li:not(.no-match, .out-of-view)').not(rows).first();
	if (!row.length) row = rows.first().prevAll('li:not(.no-match, .out-of-view)').not(rows).first();
	// The last completed ones: to the last open task, just above them
	if (!row.length && rows.parent().is('.done-list')) row = rows.closest('.card').find('ul.list').not('.done-list').children('li:visible').last();
	var following = row.children('.todo');
	removeRow(todos);
	selected = $();
	// Ready to delete the next one. Caret at the end, so Backspace edits its text.
	if (following.length) following.setCursorPosition(following.val().length);
}

// A new task left blank goes when you leave it, as in Google Tasks. Not when its
// notes or menu are opened, another window is used, or rows are being picked.
function dropIfBlank(el) {
	var todo = $(el), row = todo.parent();
	if (!$.contains(document, el) || el.deleted || el.id || el.saving || !document.hasFocus()) return;
	if (row.has(document.activeElement).length || (picked && picked.list === row.parent()[0]) || taskPage.has(el)) return;
	var values = current(todo);
	if (values.title || values.notes || values.due || values.deadline || subtaskRows(todo).length) return;
	if (selected[0] === el) selected = $();
	row.remove();
	refreshRows();
}

// Any left behind while rows were picked
function dropBlanks() {
	$('.claire .todo:not([id])').each(function() { dropIfBlank(this); });
}

// Several lines pasted into a task: the first goes where the caret is, and each of
// the others becomes a task below, as if Enter had been pressed between them. List
// markers such as "- ", "* " and "[ ] " are left out.
function pasteLines(todo, text) {
	var lines = $.map(text.split(/\r\n?|\n/), function(line) {
		line = $.trim(line).replace(/^([-*\u2022]|\[[ xX]?\]|\d+[.)])\s+/, '');
		return line ? line : null;
	});
	var el = todo[0];
	if (lines.length < 2 || todo.closest('.done-list').length) { // one task, as before
		lines = [lines.join(' ')];
		el.setRangeText(lines.join(''), el.selectionStart, el.selectionEnd, 'end');
		return todo.trigger('input');
	}
	var title = todo.val(), before = title.slice(0, el.selectionStart), rest = title.slice(el.selectionEnd);
	var parent = subtaskRows(todo).length ? taskKey(el) : el.parentTask; // as Enter would
	var at = todo.parent(), made = [];
	todo.val(before + lines[0]);
	$.each(lines.slice(1), function(i, line) {
		var row = taskRow({ parent: parent }, el.card);
		var added = row.children('.todo').val(line + (i === lines.length - 2 ? rest : ''));
		at.after(row);
		at = row;
		madeForYou(added); // in Assigned to me, yours
		made.push(added[0]);
	});
	refreshRows();
	saveSoon(todo);
	$.each(made, function(i, added) { saveSoon($(added)); });
	var last = $(made[made.length - 1]);
	last.setCursorPosition(last.val().length - rest.length);
	canUndo(function() { return live(todo).length; }, function() {
		setValues(todo, $.extend(current(todo), { title: title }));
		saveTask(todo);
		var still = $($.map(made, function(added) { return live($(added)).get(); }));
		if (still.length) removeRow(still, 'Paste undone.');
		todo.setCursorPosition(before.length);
	});
}

// Split a row in two. If the task has subtasks, the new one is the first of them.
function splitRow(todo) {
	if (taskPage.adding() && taskPage.on(todo.parent()) && splitInPanel(todo)) return;
	var position = todo[0].selectionStart, title = todo.val();
	var parent = subtaskRows(todo).length ? taskKey(todo[0]) : todo[0].parentTask;
	var row = taskRow({ parent: parent }, todo[0].card);
	var added = row.children('.todo').val(title.slice(position));
	todo.parent().after(row);
	todo.val(title.slice(0, position));
	madeForYou(added); // in Assigned to me, yours
	refreshRows();
	added.setCursorPosition(0);
	saveSoon(todo);
	saveSoon(added);
	canUndo(function() { return live(todo).length && live(added).length; }, function() { mergeRows(live(todo), live(added)); });
}

// In a phone's panel for new tasks (see taskpage.js), Enter leaves the focus where it is:
// what's before the caret becomes a task of its own, just above, with the details and dates
// written for it, and the field goes on as the next new task. Were the focus to move to
// another field, an iPhone's keyboard would start again for that one, and what's typed
// straight after Enter would be lost meanwhile. Only while Google hasn't been sent the
// field's task, which would be this row's (see taskPage.writing): then it's split as
// anywhere else. Says whether it's done.
function splitInPanel(todo) {
	var el = todo[0], position = el.selectionStart, values = current(todo), row = todo.parent();
	if (el.id || el.saving || el.waitKey) return false;
	var head = $.extend({}, values, { title: values.title.slice(0, position) }), rest = values.title.slice(position);
	if (!head.title) return true; // at its start: nothing, as a blank one would go, and its details and dates stay
	var made = taskRow({ parent: el.parentTask }, el.card).children('.todo');
	row.before(made.parent());
	setValues(made, head);
	madeForYou(made); // in Assigned to me, yours
	made[0].titleWas = el.titleWas; // for takeDate, as if it had been left: a date that was undone isn't read again
	made[0].keptTitle = el.keptTitle;
	row.find('.notes, .due, .deadline').val('');
	if (position) { // deleted as if by hand: were it set, an iPhone would lose what's typed fast after that too (see taskPage.add)
		el.setSelectionRange(0, position);
		document.execCommand('delete');
		if (todo.val() !== rest) { // (a browser that can't)
			todo.val(rest).trigger('input');
			el.setSelectionRange(0, 0);
		}
	}
	el.titleWas = todo.val(); // a new task's from here
	el.keptTitle = undefined;
	renderMeta(row);
	taskPage.wrote(made[0]);
	refreshRows();
	takeDate(made); // "Pay rent fri", as leaving it does
	saveTask(made);
	canUndo(function() { return live(made).length && live(todo).length; }, function() { mergeRows(live(made), live(todo)); });
	return true;
}

function keydown(event) {
	if (event.originalEvent && event.originalEvent.isComposing) return;
	var todo = $(event.currentTarget), el = todo[0], row = todo.parent();
	if (el.arriving) return event.preventDefault(); // someone else's, not in your Google list yet: see heardNew
	var fixed = viewOnly(el.card); // in a list you can only view: the arrows go about it, and nothing changes (see cantChange)
	var position = el.selectionStart, length = todo.val().length;
	var caret = el.selectionEnd === position; // nothing selected
	var modified = event.shiftKey || event.metaKey || event.altKey || event.ctrlKey;
	var completed = row.parent().is('.done-list');
	// Not rows on their way from someone else: they can't be changed, or joined, yet. Nor
	// those a search or Assigned to me hides.
	var beside = seenBeside(row, 'li:not(.no-match, .arriving, .out-of-view)'), previous = beside.previous.children('.todo'), next = beside.next.children('.todo'); // as they're seen, in Today
	var searching = $('body').hasClass('searching'), viewing = $('body').hasClass('assigned-view');
	var wrapped = el.clientHeight > 1.5 * parseFloat($(el).css('line-height'));

	var code = event.which || event.keyCode;
	var command = event.metaKey || event.ctrlKey;
	// In a phone's panel for a new task (see taskpage.js), Enter goes on to another, or is done
	// if it's blank, and no key reaches the tasks that were there before
	if (taskPage.adding()) {
		if (code === 13 && (command || !length)) {
			event.preventDefault();
			return taskPage.close();
		}
		if (code !== 13 && !(code === 8 && taskPage.added(previous[0]))) return;
	}
	var how = event.altKey && !command ? { 38: 'up', 40: 'down' }[code]
		: command && !event.altKey && !event.shiftKey ? { 221: 'indent', 219: 'outdent' }[code] : null;
	if (how) {
		event.preventDefault();
		if (cantChange(el.card)) return;
		var wasSub = row.hasClass('subtask'), wasAt = row.index();
		moveRow(todo, how);
		announceMove(todo, how, wasSub, wasAt);
		return;
	}

	// Tab indents and Shift+Tab moves out, wherever the caret is. If that can't be
	// done, or the row was reached by Tab, they move focus as usual.
	if (code === 9) {
		if (command || event.altKey || el.tabbedTo || viewing || fixed) return; // nothing's indented in Assigned to me (see moveRow), so it only moves focus there
		var pressed = tabbing;
		tabbing = false; // moving the row focuses it again, which isn't reaching it by Tab
		var sub = row.hasClass('subtask');
		if (moveRow(todo, event.shiftKey ? 'outdent' : 'indent')) {
			event.preventDefault();
			announceMove(todo, 'indent', sub, row.index());
		}
		else tabbing = pressed;
		return;
	}

	// Cmd/Ctrl+Enter ticks the task, or reopens it, and goes on to the next one
	if (code === 13 && command && !event.altKey && !event.shiftKey) {
		event.preventDefault();
		if (!el.id && !todo.val() || cantChange(el.card)) return;
		var box = row.children('input[type=checkbox]');
		var after = row.nextAll('li:not(.no-match, .out-of-view)').not(subtaskRows(todo)).first();
		if (!after.length) after = row.prevAll('li:not(.no-match, .out-of-view)').first();
		box.prop('checked', !box.prop('checked')).trigger('change');
		var go = after.children('.todo');
		if (go.length) go.setCursorPosition(go.val().length);
		return;
	}

	// Shift+Up/Down picks rows, once the caret can't go further in a wrapped title
	if (event.shiftKey && !command && !event.altKey && (code === 38 || code === 40)) {
		var down = code === 40;
		if (wrapped && (down ? el.selectionEnd !== length : el.selectionStart !== 0)) return;
		event.preventDefault();
		startPicking(row, down ? 1 : -1);
		return;
	}

	switch (code) {

		case 13: //enter
			event.preventDefault();
			if (fixed) break;
			if (completed) todo.blur();
			else splitRow(todo);
		break;

		case 8: //backspace
			if (fixed || position !== 0 || !caret) break;
			if (previous.length && (searching || viewing) && length) {
				event.preventDefault();
				showMessage(searching ? 'Clear the search to join tasks.' : 'Leave ' + viewName() + ' to join tasks.', null, null, 4000);
			}
			else if (previous.length) {
				event.preventDefault();
				mergeRows(previous, todo);
			}
			else if (!length && (next.length || el.id)) {
				event.preventDefault();
				// If its subtasks go too, the next row is the one after them
				next = row.nextAll('li:not(.no-match, .arriving, .out-of-view)').not(subtaskRows(todo)).first().children('.todo');
				removeBlank(todo, next, 0);
			}
		break;

		case 46: //delete
			if (fixed || position !== length || !caret || !next.length) break;
			event.preventDefault();
			if ((searching || viewing) && next.val()) showMessage(searching ? 'Clear the search to join tasks.' : 'Leave ' + viewName() + ' to join tasks.', null, null, 4000);
			else mergeRows(todo, next);
		break;

		case 40: //down arrow
			if (modified || !next.length || (wrapped && position !== length)) break;
			event.preventDefault();
			next.setCursorPosition(position);
		break;

		case 38: //up arrow
			if (modified || !previous.length || (wrapped && position !== 0)) break;
			event.preventDefault();
			previous.setCursorPosition(position);
		break;
	}
}

// ---- Several rows, picked with Shift+Up/Down, Shift+click or Cmd+click. Focus
// moves to their list, so typing can't change a title. Picked rows can be deleted,
// moved, indented and copied together; anything else goes back to editing.

// { list, base, anchor, head }: the list's element, rows picked one at a time with
// Cmd+click, and the rows a range runs between, if there is one
var picked = null;
var heldUntil = 0; // while a task is held, and just after, the touch that ends it is ignored
var held = false;
var pickHinted = false; // the keys to use are said once

// The picked rows, in order, without stopping if there are none.
function pickedSet() {
	if (!picked) return $();
	var rows = $(picked.list).children('li');
	var a = rows.index(picked.anchor), b = rows.index(picked.head);
	if (a < 0 || b < 0) picked.anchor = picked.head = null; // refreshed, or moved away
	var range = picked.anchor ? rows.slice(Math.min(a, b), Math.max(a, b) + 1) : $();
	return rows.filter(function() { return $.inArray(this, picked.base) >= 0; }).add(range).not('.no-match, .out-of-view'); // never hidden ones
}

function pickedRows() {
	var rows = pickedSet();
	if (picked && !rows.length) stopPicking();
	return rows;
}

function showPicked() {
	$('li.picked').removeClass('picked');
	var rows = pickedRows().addClass('picked');
	$('#pick-bar .count').text(rows.length + ' selected');
	$('#pick-bar').toggleClass('view-only', !!picked && viewOnly($(picked.list).closest('.card'))); // only Done
	if (picked && rows.length !== picked.told) { // say how many, and the first time what to do
		picked.told = rows.length;
		announce(rows.length + (rows.length === 1 ? ' task' : ' tasks') + ' picked' + (pickHinted ? '' :
			'. Backspace deletes them, ' + (mac ? 'Command' : 'Control') + ' Enter ticks them, Escape goes back.'));
		pickHinted = true;
	}
	if (picked && picked.head) picked.head.scrollIntoView({ block: 'nearest' });
}

function startPicking(row, by) {
	var head = by > 0 ? row.nextAll('li:not(.no-match, .out-of-view)').first() : row.prevAll('li:not(.no-match, .out-of-view)').first();
	picked = { list: row.parent()[0], base: [], anchor: row[0], head: head[0] || row[0] };
	$('li.selected').removeClass('selected');
	$(picked.list).attr('tabindex', '-1')[0].focus({ preventScroll: true });
	showPicked();
}

// Shift+Up/Down moves the end of the range, or starts one from the last row picked.
function extendPicking(by) {
	var rows = pickedRows();
	if (!picked.head) picked.anchor = picked.head = (by > 0 ? rows.last() : rows.first())[0];
	var next = by > 0 ? $(picked.head).nextAll('li:not(.no-match, .out-of-view)').first() : $(picked.head).prevAll('li:not(.no-match, .out-of-view)').first();
	if (next.length) picked.head = next[0];
	showPicked();
}

// On a touch screen: start picking with one task, by holding it or from its menu.
// Taps then add or take away tasks, and a bar at the bottom acts on them.
function touchPick(row) {
	picked = { list: row.parent()[0], base: [row[0]], anchor: null, head: null };
	pickHinted = true; // the keys mean nothing on a phone
	$('body').addClass('touch-picking');
	$('li.selected').removeClass('selected');
	$(picked.list).attr('tabindex', '-1');
	refocusPicked();
}

function togglePick(row) {
	if (!picked || picked.list !== row.parent()[0]) return touchPick(row); // another list starts again
	var base = pickedSet().get(), at = $.inArray(row[0], base);
	if (at >= 0) base.splice(at, 1);
	else base.push(row[0]);
	picked.base = base;
	picked.anchor = picked.head = null;
	if (!base.length) return stopPicking();
	refocusPicked();
}

// Stop, and put the caret at the 'start' or end of a row, if one is given.
function stopPicking(row, where) {
	$('body').removeClass('touch-picking');
	picked = null;
	setTimeout(dropBlanks); // once focus has landed
	$('li.picked').removeClass('picked');
	var todo = row && row.children('.todo');
	if (todo && todo.length) todo.setCursorPosition(where === 'start' ? 0 : todo.val().length);
}

// The picked tasks that aren't subtasks of another picked one, which they move with.
function pickedTops() {
	var todos = pickedRows().children('.todo');
	var ids = todos.map(function() { return taskKey(this); }).get();
	return todos.filter(function() { return $.inArray(this.parentTask, ids) < 0; });
}

// Whether the picked rows are in a list you can only view: then they're only to copy
function pickedFixed() {
	return !!picked && cantChange($(picked.list).closest('.card'));
}

function movePicked(how) {
	var todos = pickedTops().get();
	if (pickedFixed() || (todos.length && sortedHere($(todos[0])))) return;
	announce(how === 'down' ? 'Moved down' : how === 'top' ? 'Moved to the top' : 'Moved up');
	if (how === 'down' || how === 'top') todos.reverse(); // the bottom one makes room first
	asOneUndo(function() {
		$.each(todos, function(i, el) {
			var row = $(el).parent(), at = row.index();
			moveRow($(el), how);
			return row.index() !== at; // stop at the top or bottom
		});
	});
	refocusPicked();
}

// Back to the list after a menu or a drag, which took focus or might have.
function refocusPicked() {
	if (picked) picked.list.focus({ preventScroll: true });
	showPicked();
}

function indentPicked(how) {
	if (pickedFixed()) return;
	var todos = pickedRows().children('.todo').get();
	if (how === 'outdent') todos.reverse(); // each goes after its family, so the bottom one first
	asOneUndo(function() {
		$.each(todos, function(i, el) { moveRow($(el), how); });
	});
	refocusPicked();
}

function movePickedToList(id) {
	if (pickedFixed()) return;
	var todos = pickedTops();
	if (todos.toArray().some(function(el) { return hasOpenSubtasks($(el), 'moved'); })) return;
	stopPicking();
	moveToList(todos, id);
}

// Whether a row is one of several picked, so its menu and handle act on them all.
function isPicked(row) {
	return pickedRows().length > 1 && row.hasClass('picked');
}

// Tick all of them, or reopen them if they are all ticked already
function tickPicked() {
	if (pickedFixed()) return;
	var rows = pickedRows(), todos = pickedTops();
	var after = rows.last().nextAll('li:not(.no-match, .out-of-view)').not(rows).first();
	var done = !todos.toArray().every(function(el) { return $(el).hasClass('checked'); });
	stopPicking(after.length ? after : null, 'end');
	tickAll(todos, done);
}

function deletePicked() {
	if (pickedFixed()) return;
	var todos = pickedRows().children('.todo');
	picked = null; // deleting moves on to the next row
	$('li.picked').removeClass('picked');
	if (todos.length) deleteAndMoveOn(todos);
}

function pickingKey(event) {
	if (!picked || event.target !== picked.list || event.defaultPrevented) return;
	var code = event.which, command = event.metaKey || event.ctrlKey;
	var rows = pickedRows();
	if (!rows.length) return;
	var head = picked.head ? $(picked.head) : rows.last();
	var arrow = code === 38 || code === 40;
	if (/^(Shift|Meta|Control|Alt)$/.test(event.key)) return;
	if (command && /^[cxz]$/i.test(event.key) && !event.altKey) { // copy, cut, undo
		if (event.key.toLowerCase() === 'z') stopPicking();
		return;
	}
	event.preventDefault();
	if (arrow && event.shiftKey && !command && !event.altKey) extendPicking(code === 40 ? 1 : -1);
	else if (arrow && event.altKey && !command) movePicked(code === 38 ? 'up' : 'down');
	else if (code === 9 && !command && !event.altKey) indentPicked(event.shiftKey ? 'outdent' : 'indent');
	else if (command && !event.altKey && (code === 221 || code === 219)) indentPicked(code === 221 ? 'indent' : 'outdent');
	else if ((code === 8 || code === 46) && !command && !event.altKey) deletePicked();
	else if (code === 13 && command && !event.altKey) tickPicked();
	else if (code === 38) stopPicking(rows.first(), 'start');
	else if (code === 40) stopPicking(rows.last(), 'end');
	else stopPicking(head, 'end');
}

var mac = /Mac|iPhone|iPad/.test(navigator.platform);

// On an iPhone or iPad, showPicker() opens nothing (WebKit makes no picker for it there),
// so the date field itself takes the tap, laid over the button: see .ios .due
if (/iPhone|iPad|iPod/.test(navigator.platform) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
	document.documentElement.classList.add('ios');
}

// Shift+click picks from the row being edited, or the last one picked, to this one.
// Cmd+click (Ctrl+click elsewhere) adds a row, or takes it away.
function clickPick(event) {
	var command = mac ? event.metaKey : event.ctrlKey;
	if (event.button || event.altKey || event.shiftKey === command || (mac && event.ctrlKey)) return;
	var target = $(event.target);
	var row = target.closest('ul.list > li');
	if (!row.length || target.closest('input[type=checkbox], .handle, .more, .menu, .details').length) return;
	var list = row.parent()[0];
	event.preventDefault(); // no caret or text selection
	if (!picked || picked.list !== list) {
		var editing = $(document.activeElement).closest('ul.list > li').filter(function() { return this.parentNode === list; })[0];
		picked = { list: list, base: [], anchor: editing || null, head: editing || null };
	}
	if (event.shiftKey) {
		if (!picked.anchor) picked.anchor = row[0];
		picked.head = row[0];
	} else {
		var base = pickedSet().get(), at = $.inArray(row[0], base);
		if (at >= 0) base.splice(at, 1);
		else base.push(row[0]);
		picked.base = base;
		picked.anchor = picked.head = at >= 0 ? null : row[0]; // a range would start from here
		if (!base.length) return stopPicking();
	}
	$('li.selected').removeClass('selected');
	$(list).attr('tabindex', '-1');
	refocusPicked();
}

// Copying gives the titles, one to a line.
function copyPicked(event) {
	if (!picked || document.activeElement !== picked.list) return;
	var titles = pickedRows().children('.todo').map(function() { return this.value; }).get();
	event.clipboardData.setData('text/plain', titles.join('\n'));
	event.preventDefault();
	if (event.type === 'cut' && !viewOnly($(picked.list).closest('.card'))) deletePicked(); // only copied, from a list you can only view
}

// ---- Search. Tasks whose title and notes don't hold every word are hidden; a
// matching subtask keeps its task, and new and focused rows always show.
// Moving, indenting and joining wait until the search is cleared.

function searchWords() {
	return $.trim($('#search input').val() || '').toLowerCase().split(/\s+/).filter(Boolean);
}

function applySearch(say) {
	var words = searchWords(), viewing = assignedView() || todayView();
	$('body').toggleClass('searching', words.length > 0);
	if (viewing) showAssigned(); // what Assigned to me or Today hides doesn't match either
	$('#cards .card').each(function() {
		var card = $(this);
		card.find('ul.list > li').each(function() {
			var el = $(this).children('.todo')[0];
			var text = (el.value + ' ' + $(this).find('.notes').val()).toLowerCase();
			var keep = !words.length || !el.id || el === document.activeElement || taskPage.has(el) || words.every(function(w) { return text.indexOf(w) >= 0; });
			$(this).toggleClass('no-match', !keep);
		});
		card.find('ul.list > li.subtask:not(.no-match, .out-of-view)').each(function() {
			byKey($(this).children('.todo')[0].parentTask).parent().removeClass('no-match');
		});
		card.find('.no-matches').toggle(words.length > 0 && !card.find(viewing ? '.claire > li:not(.no-match, .out-of-view)' : 'ul.list > li:not(.no-match)').length);
	});
	if (say && words.length) { // only when typed, not each time rows change
		var n = $(viewing ? '.claire > li:not(.no-match, .out-of-view)' : 'ul.list > li:not(.no-match)').length;
		announce(n ? n + (n === 1 ? ' task matches' : ' tasks match') : 'No matching tasks');
	}
}

// Tell screen readers what just happened, when nothing they read would say so
function announce(text) {
	var box = $('#announce');
	box.text('');
	setTimeout(function() { box.text(text); }, 50); // a change, even if the words are the same
}

function announceMove(todo, how, wasSub, wasAt) {
	var row = todo.parent(), sub = row.hasClass('subtask');
	if (sub !== wasSub) {
		var parent = sub ? byKey(todo[0].parentTask) : $();
		announce(sub ? 'Subtask of ' + ($.trim(parent.val()) || 'new task') : 'Moved out, not a subtask');
	} else if (row.index() !== wasAt) announce(how === 'down' ? 'Moved down' : 'Moved up');
}

// To its title, so that the task being edited stays open. One on a page of its own does
// anyway, and there it would only bring up the keyboard.
function backToTitle(todo) {
	if (!taskPage.on(todo.parent())) todo.setCursorPosition(todo.val().length);
}

// The details show while a task is being edited, so going to its notes shows them.
function openDetails(row) {
	var notes = row.find('.notes');
	notes.setCursorPosition(notes.val().length);
	autosize(notes);
}

// Whether a task can go to another list. Open tasks, and completed ones, which go to the
// other list's Completed. Not a ticked subtask under an open task, which stays with its
// family, nor a completed task with open subtasks, which Google would take too.
function movable(row) {
	var todo = row.children('.todo');
	if (viewOnly(todo[0] && todo[0].card)) return false; // nor one in a list you can only view (see cantChange)
	return row.parent().is('.done-list') ? !hasOpenSubtasks(todo, 'moved', true) : row.parent().is('.claire') && !todo.hasClass('checked');
}

function openMenu(row) {
	row.addClass('menu-open').children('.more').attr('aria-expanded', 'true');
	var menu = row.children('.menu');
	menu.children('[data-to]').remove();
	var todo = row.children('.todo');
	if (todo[0] && movable(row)) {
		menu.children('[data-move=delete]').before($.map(lists, function(list) {
			if (list.id === todo[0].card[0].list || list.viewOnly) return null;
			return $('<button type="button" role="menuitem"></button>').attr('data-to', list.id).text('Move to ' + list.title);
		}));
	}
	placeMenu(menu);
}

// A menu opens below its button, or above it if it only fits there. On a phone a task's
// menu, with a Move to for each list, can be too tall for either: then it goes where there's
// more room, only as tall as that, and scrolls. Never under an iPhone's clock and battery.
function placeMenu(menu) {
	menu.removeClass('up').css({ maxHeight: '', overflowY: '', overscrollBehavior: '' }).scrollTop(0);
	var seen = inSight(), top = seen.top + 8, bottom = seen.bottom - 8, below = menu[0].getBoundingClientRect();
	if (below.bottom <= bottom) return;
	var above = menu.addClass('up')[0].getBoundingClientRect();
	if (above.top >= top && above.bottom <= bottom) return;
	if (bottom - below.top >= above.bottom - top) menu.removeClass('up');
	var box = menu[0].getBoundingClientRect(), over = Math.max(0, box.bottom - bottom) + Math.max(0, top - box.top);
	menu.css({ maxHeight: Math.max(0, box.height - over) + 'px', overflowY: 'auto', overscrollBehavior: 'contain' });
}

// The part of the window that can be seen: below an iPhone's clock and battery (--top: see
// index.html) and above its home bar, and above the keyboard while it's up
function inSight() {
	var probe = $('<div style="position:fixed;top:var(--top);bottom:env(safe-area-inset-bottom,0px);visibility:hidden"></div>').appendTo('body');
	var box = probe[0].getBoundingClientRect(), top = box.top, bottom = Math.min(box.bottom, window.innerHeight), seen = window.visualViewport;
	probe.remove();
	if (seen) {
		top = Math.max(top, seen.offsetTop);
		bottom = Math.min(bottom, seen.offsetTop + seen.height);
	}
	return { top: top, bottom: bottom };
}

function closeMenu() {
	$('.menu-open').removeClass('menu-open').children('.more, #account-button, .pick-person').attr('aria-expanded', 'false');
}

// ---- Printing: a plain copy of what's shown, in #print, which is all that's printed (see
// @media print in style.css). Print in a list's menu prints that list; the browser's own
// Print, every list that's shown. Its tasks are as on the page, with their subtasks, dates
// and notes, and the completed ones if Completed is open.
var printing = null; // the list chosen to print

function printList(card) {
	printing = card;
	window.print();
}

function fillPrint() {
	var out = $('#print').empty(), cards = printing || $('#cards > .card').filter(function() { return $(this).is(':visible'); });
	function add(ul, row) {
		var todo = row.children('.todo'), values = current(todo);
		if (!$.trim(values.title)) return;
		if (row.attr('data-group') && !$('body').is('.searching, .assigned-view')) ul.append($('<li class="print-group"></li>').text(row.attr('data-group'))); // as on screen
		var item = $('<li></li>').toggleClass('print-sub', row.hasClass('subtask')).toggleClass('print-ticked', todo.hasClass('checked'))
			.append($('<span class="print-title"></span>').text(values.title));
		var when = row.find('.when').text();
		if (when) item.append($('<span class="print-when"></span>').text(when));
		var until = row.find('.until').text();
		if (until) item.append($('<span class="print-when"></span>').text(until));
		if ($.trim(values.notes)) item.append($('<span class="print-notes"></span>').text(values.notes));
		ul.append(item);
	}
	cards.each(function() {
		var card = $(this), section = $('<section></section>').appendTo(out);
		section.append($('<h1></h1>').text(card.find('.list-title').val()));
		var open = $('<ul></ul>').appendTo(section), done = card.find('.done-list > li:not(.no-match)');
		card.find('.claire > li:not(.no-match, .out-of-view)').each(function() { add(open, $(this)); });
		if (!open.children().length) open.replaceWith($('<p class="print-none"></p>').text('Nothing to do'));
		if (!card.find('.done').hasClass('open') || !done.length) return;
		section.append($('<h2></h2>').text('Completed'));
		var ticked = $('<ul></ul>').appendTo(section);
		done.each(function() { add(ticked, $(this)); });
	});
}

// A dialog with a title, some text, perhaps a field, and Cancel. Calls done with the
// field's value.
// Closed, a dialog gives the focus back to what had it. If that's a menu (a <select>, as
// when Make owner is chosen from someone's in the share dialog), an iPhone opens it again,
// as the tap on Cancel focused it. So the menu isn't left with the focus to give back, and
// gets it again only where focusing a menu doesn't open it: not on a phone or tablet.
function ask(options, done) {
	var dialog = $('#dialog'), field = dialog.find('input'), button = dialog.find('.ok');
	var menu = document.activeElement && document.activeElement.tagName === 'SELECT' ? document.activeElement : null;
	if (menu) menu.blur();
	dialog.off('close.ask').on('close.ask', function() {
		if (dialog[0].open) return; // from closing what was asked before, done with by asking this
		dialog.off('close.ask');
		if (!menu || menu.disabled || !document.contains(menu)) return;
		if (document.documentElement.classList.contains('ios') || matchMedia('(pointer: coarse)').matches) return;
		menu.focus();
	});
	dialog.find('h2').text(options.title);
	dialog.find('p').text(options.text || '').toggle(!!options.text);
	field.toggle(options.field !== undefined).val(options.field || '').attr('placeholder', options.placeholder || '');
	button.text(options.button).toggleClass('danger', !!options.danger);
	function ready() { button.prop('disabled', options.field !== undefined && !$.trim(field.val())); }
	field.off('input').on('input', ready);
	ready();
	dialog.find('form').off('submit').on('submit', function(event) {
		event.preventDefault();
		dialog[0].close();
		done($.trim(field.val()));
	});
	dialog[0].showModal();
	if (options.field !== undefined) field.focus().select();
	else dialog.find('.cancel').focus();
}

// ---- The keyboard shortcuts, opened with ? or Cmd/Ctrl+/

var SHORTCUTS = [
	['Writing', [
		[['Enter'], 'New task below, or the first subtask of one that has them'],
		[['Backspace'], 'At the start: join to the task above, or delete an empty one'],
		[['Delete'], 'At the end: join the next task on'],
		[['Tab'], 'Make it a subtask, with any subtasks of its own'],
		[['Shift', 'Tab'], 'Move it out, taking the subtasks below it'],
		[['Cmd', ']'], 'Make a subtask, from anywhere in the title'],
		[['Cmd', '['], 'Move out, from anywhere in the title'],
		[['Alt', '\u2191'], 'Move up'], [['Alt', '\u2193'], 'Move down'],
		[['Cmd', 'Enter'], 'Tick it, or reopen it'],
		[['\u2191'], 'Previous task'], [['\u2193'], 'Next task'],
		[['Cmd', 'Z'], 'Undo'],
		[['Esc'], 'From notes or a date: back to the title']]],
	['Several tasks', [
		[['Shift', '\u2191'], 'Pick tasks in a run, upwards'], [['Shift', '\u2193'], 'Pick tasks in a run, downwards'],
		[['Shift', 'Click'], 'Pick a run of tasks'],
		[['Cmd', 'Click'], 'Pick or unpick one task'],
		[['Backspace'], 'Delete the picked tasks'],
		[['Cmd', 'Enter'], 'Tick them all'],
		[['Tab'], 'Make them subtasks'], [['Alt', '\u2191'], 'Move them up'],
		[['Cmd', 'C'], 'Copy their titles'], [['Cmd', 'X'], 'Cut them'],
		[['Esc'], 'Back to typing']]],
	['Anywhere', [
		[['/'], 'Search tasks, when not typing'],
		[['Esc'], 'In the search: clear it'],
		[['?'], 'These shortcuts, when not typing'], [['Cmd', '/'], 'These shortcuts']]]
];

function showShortcuts() {
	var names = mac ? { Cmd: '\u2318', Alt: '\u2325', Shift: '\u21e7', Enter: '\u21a9' } : { Cmd: 'Ctrl' };
	var dialog = $('#shortcuts');
	dialog.find('.shortcut-groups').empty().append($.map(SHORTCUTS, function(group) {
		return $('<section></section>').append($('<h3></h3>').text(group[0]), $('<dl></dl>').append($.map(group[1], function(item) {
			return [$('<dt></dt>').append($.map(item[0], function(k) { return $('<kbd></kbd>').text(names[k] || k)[0]; })), $('<dd></dd>').text(item[1])];
		})));
	}));
	closeMenu();
	dialog[0].showModal();
	dialog.find('.close').focus();
}

// ---- Swiping between lists on a phone, as in Google Tasks' app: the list follows the
// finger, with the next one (or the one before) beside it, and goes the rest of the way
// when let go far enough along or fast enough; otherwise it goes back. With no list on
// that side it gives a little. The next list is shown from its top. Assigned to me, when
// it's shown, is the first page, as Google's app has Starred.

var GAP = 16; // between the two lists as they move
var settling = null; // ends the swipe let go of at once

// The page shown: the list's card, or Assigned to me's cards, under what it says if none
// of the tasks are yours
function pageNow() {
	return assignedView() || todayView() ? $('#none-assigned').filter(':visible').add('#cards .card.in-view') : $('#cards .card.current');
}

function startSwipe(s) {
	var tabs = $('#list-tabs .tab').filter('.today-tab, .assigned-tab, [data-list]'), at = tabs.index(tabs.filter('.on'));
	s.cur = pageNow();
	if (at < 0 || (!s.cur.length && !assignedView() && !todayView())) return false;
	s.from = tabPage(tabs[at]);
	s.lists = { '1': at + 1 < tabs.length ? tabPage(tabs[at + 1]) : null, '-1': at > 0 ? tabPage(tabs[at - 1]) : null };
	if (s.cur.is(function() { return $.contains(this, document.activeElement); })) document.activeElement.blur();
	closeMenu();
	$('body').addClass('swiping');
	$('#list-tabs').addClass('sliding');
	s.line = $('<span class="tab-line" aria-hidden="true"></span>').appendTo('#list-tabs');
	s.scrolled = $('#list-tabs')[0].scrollLeft; // (see slideLine)
	// Where this page is among the cards, and so where the next one goes beside it: from its
	// top, or from 8px down the screen once that's scrolled past
	var cards = $('#cards')[0].getBoundingClientRect(), page = s.cur.length ? s.cur : $('#cards');
	var first = page[0].getBoundingClientRect(), last = page[page.length - 1].getBoundingClientRect();
	s.left = first.left - cards.left;
	s.width = first.width;
	s.pageTop = first.top - cards.top;
	s.top = s.pageTop + Math.max(0, 8 - first.top);
	s.height = s.cur.length ? last.bottom - first.top : 0;
	s.pageHeight = document.documentElement.scrollHeight; // (see settleSwipe)
	return true;
}

function moveSwipe(s, dx) {
	var by = dx < 0 ? 1 : -1, id = s.lists[by];
	if (id !== s.nextId || (s.next && !$.contains(document, s.next[0]))) {
		if (s.next) unpeek(s.next);
		s.next = id ? beside(s, id) : null;
		s.nextId = id;
	}
	if (!s.next) dx /= 3;
	s.by = by;
	s.dx = dx;
	s.cur.css('transform', 'translateX(' + dx + 'px)');
	if (s.next) s.next.css('transform', 'translateX(' + (dx + by * (s.width + GAP)) + 'px)');
	slideLine(s, s.next ? Math.abs(dx) / (s.width + GAP) : 0);
}

// The page swiped towards, beside this one: the list's own card; or for Assigned to me, or
// a list from there, a copy of how it will look (see pageCopy)
function beside(s, id) {
	var copy = id === ASSIGNED || s.from === ASSIGNED || id === TODAY || s.from === TODAY;
	if (!pageThere(id)) return null; // gone meanwhile
	var page = copy ? pageCopy(id).appendTo('#cards') : cardFor(id).addClass('peek');
	page.css({ top: s.top, left: s.left, width: s.width });
	// Its tasks as tall as their titles: they're measured only when shown
	var rows = (copy ? $(page[0].shadowRoot) : page).find('.todo');
	rows.css('height', 'auto');
	var heights = rows.map(function() { return this.scrollHeight; }).get();
	rows.each(function(i) { this.style.height = heights[i] + 'px'; });
	return page;
}

// Back as it was: the list's own card, or a copy gone
function unpeek(page) {
	if (page.hasClass('page-copy')) page.remove();
	else page.removeClass('peek').css({ transform: '', top: '', left: '', width: '' });
}

// Assigned to me, or a list from there, as it will look once it's chosen. The cards can't
// show it themselves: a shared list's can be on both pages, and how a page looks depends
// on which it's on (body.assigned-view). So it's a copy of them, in a shadow root of its
// own, where the app, which finds tasks by their class (as $('.todo')), never comes across
// it; styled by the same stylesheet, under copies of what the cards are under, which make
// no boxes.
var copySheet = null; // style.css's rules, read once

function pageCopy(id) {
	var host = $('<div class="page-copy" aria-hidden="true"></div>'), root = host[0].attachShadow({ mode: 'open' });
	host[0].inert = true;
	if (!copySheet) {
		var text = '';
		$.each(document.styleSheets, function() {
			if (/(^|\/)style\.css$/.test((this.href || '').replace(/[?#].*$/, ''))) {
				try { text = $.map(this.cssRules, function(rule) { return rule.cssText; }).join('\n'); } catch (e) { /* not readable */ }
			}
		});
		try {
			copySheet = new CSSStyleSheet();
			copySheet.replaceSync(text);
		} catch (e) { copySheet = text; } // Safari before 16.4 can't make one: a <style> instead
	}
	if (typeof copySheet === 'string') root.appendChild($('<style></style>').text(copySheet)[0]);
	else root.adoptedStyleSheets = [copySheet];
	var html = $('<div></div>').attr('class', document.documentElement.className);
	var body = $(document.createElement('body')).attr('class', document.body.className).toggleClass('assigned-view', id === ASSIGNED || id === TODAY).toggleClass('today-view', id === TODAY);
	var main = $('<main></main>'), cards = $('<div id="cards"></div>').css('padding', 0);
	function copy(card) { // as it is, not as it's moving: it can be on the page being swiped from
		return $(card.cloneNode(true)).removeClass('peek').css({ transform: '', top: '', left: '', width: '' }).appendTo(cards);
	}
	if (id === ASSIGNED || id === TODAY) {
		var page = id === TODAY ? todayPage() : assignedPage();
		if (page.none) main.append($('<p id="none-assigned"></p>').text(page.none).css('display', 'block'));
		$.each(page.cards, function(i, c) {
			if (c.any) copy(c.card[0]).addClass('in-view').find('.claire > li').each(function(j) {
				$(this).toggleClass('out-of-view', !c.shown[j]).css('order', id === TODAY ? c.order[j] : '').attr('data-today', id === TODAY && c.group[j] || null);
			});
		});
	} else copy(cardFor(id)[0]).addClass('current').removeClass('in-view').find('.out-of-view').removeClass('out-of-view');
	html.add(body).add(main).css('display', 'contents');
	root.appendChild(html.append(body.append(main.append(cards)))[0]);
	return host;
}

// The line under the tabs goes from this list's tab towards the next one's as far as the
// list has gone (0 to 1), and the next tab is the one in colour once it's over halfway,
// as in Google's app.
function tabOf(id) {
	return id === ASSIGNED ? $('#list-tabs .assigned-tab') : id === TODAY ? $('#list-tabs .today-tab') : $('#list-tabs .tab[data-list]').filter(function() { return $(this).attr('data-list') === id; });
}

function slideLine(s, part) {
	var from = tabOf(s.from)[0], to = s.next ? tabOf(s.lists[s.by])[0] : from, strip = $('#list-tabs')[0];
	if (!from || !to) return;
	if (!$.contains(document, s.line[0])) s.line.appendTo(strip); // the tabs were made again
	var left = from.offsetLeft + (to.offsetLeft - from.offsetLeft) * part, width = from.offsetWidth + (to.offsetWidth - from.offsetWidth) * part;
	s.line.css({ width: Math.max(0, width - 28) + 'px', transform: 'translateX(' + (left + 14) + 'px)' });
	// The tabs scroll along with it, as Android's do (TabLayout): from where they were
	// towards having the next tab in the middle, as far as they go; or its start, if it's
	// wider than they are. So the line stays in sight, and once that tab's chosen, nothing
	// moves (see scrollToTab, which does the same).
	var wide = to.getBoundingClientRect().width > strip.getBoundingClientRect().width;
	var middle = Math.max(0, Math.min(strip.scrollWidth - strip.clientWidth, to.offsetLeft + (wide ? 0 : (to.offsetWidth - strip.clientWidth) / 2)));
	strip.scrollLeft = s.scrolled + (middle - s.scrolled) * part;
	$(from).toggleClass('going', part > 0.5);
	$('#list-tabs .tab.coming').not(to).removeClass('coming');
	if (to !== from) $(to).toggleClass('coming', part > 0.5);
}

// A tab's count, and the room it takes beside the name (see growCount)
function countOf(el) {
	return el ? { el: el, room: el.offsetWidth + (parseFloat(getComputedStyle(el.parentNode).columnGap) || 0) } : null;
}

// A count coming (k from 0 to 1) or going (1 to 0) as a swipe settles: it grows out of the
// end of its tab's name, taking more room as it does, so the tabs after it move along
// rather than jump
function growCount(count, k) {
	if (count) $(count.el).css({ marginLeft: -count.room * (1 - k) + 'px', transform: 'scale(' + k + ')', transformOrigin: 'right center', opacity: k });
}

// CSS's cubic-bezier(0.25, 0.46, 0.45, 0.94): quick at first, as the finger was, and slowing.
// t is how far through it is, 0 to 1.
function easeOut(t) {
	var u = t;
	for (var i = 0; i < 8; i++) { // u for which the curve's x is t (Newton's method)
		var x = 3 * (1 - u) * (1 - u) * u * 0.25 + 3 * (1 - u) * u * u * 0.45 + u * u * u - t;
		var slope = 3 * (1 - u) * (1 - u) * 0.25 + 6 * (1 - u) * u * (0.45 - 0.25) + 3 * u * u * (1 - 0.45);
		if (Math.abs(x) < 1e-6) break;
		u = Math.max(0, Math.min(1, u - x / slope));
	}
	return 3 * (1 - u) * (1 - u) * u * 0.46 + 3 * (1 - u) * u * u * 0.94 + u * u * u;
}

// Let go: to the next page, or back. Each frame moves the pages, the line and the tabs
// under it, and the page up or down if it's to scroll, all together (a CSS transition
// can't scroll).
function settleSwipe(s, go) {
	var dx = s.dx, end = go ? -s.by * (s.width + GAP) : 0, id = s.lists[s.by];
	var ms = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : Math.max(200, Math.min(400, 480 * Math.abs(end - dx) / s.width));
	var over = false, timer, started = performance.now();
	// Going on: the next page's top stays where it is, and once this one's gone the page is
	// scrolled to keep it there (see done). Unless the page will then be too short to: it
	// goes where it will be now instead, the page scrolling with it and the tabs coming back
	// into sight, so nothing jumps at the end.
	var scrolled = window.scrollY, scroll = scrolled, rise = 0;
	if (go) {
		var stay = scrolled + s.pageTop - s.top, most = Math.max(0, s.pageHeight - s.height + s.next[0].offsetHeight - window.innerHeight);
		if (stay > most) {
			scroll = most;
			rise = s.pageTop - s.top;
		}
	}
	// Going on, the tabs' counts change now, as they will once it's chosen: its own goes, and
	// this one gets one. Each grows or shrinks meanwhile (see growCount), and the line goes
	// to where its tab will be.
	var coming = null, going = null;
	if (go) {
		going = countOf(tabOf(id).find('.tab-count').filter(':visible').addClass('leaving')[0]);
		tabComing = id;
		showTabCounts();
		coming = countOf(tabOf(s.from).find('.tab-count').filter(':visible')[0]);
	}
	// The tabs made again meanwhile (by a sync, say): the counts are found again, and the
	// one going put back to shrink away
	function counts() {
		if (coming && !$.contains(document, coming.el)) coming = countOf(tabOf(s.from).find('.tab-count').filter(':visible')[0]);
		if (going && !$.contains(document, going.el)) {
			var el = tabOf(id).find('.tab-count')[0];
			going = el ? countOf($(el).addClass('leaving').empty().append($(going.el).contents()).show()[0]) : null;
		}
	}
	function frame(k) { // how far it's gone, 0 to 1
		var x = dx + (end - dx) * k;
		counts();
		growCount(coming, k);
		growCount(going, 1 - k);
		s.cur.css('transform', 'translateX(' + x + 'px)');
		if (s.next) s.next.css('transform', 'translate(' + (x + s.by * (s.width + GAP)) + 'px, ' + rise * k + 'px)');
		slideLine(s, s.next ? Math.abs(x) / (s.width + GAP) : 0);
		if (scroll !== scrolled) window.scrollTo(window.scrollX, scrolled + (scroll - scrolled) * k);
	}
	function done() {
		if (over) return;
		over = true;
		settling = null;
		clearTimeout(timer);
		frame(1); // where it ends, if the last frame didn't come
		var shown = go ? s.next[0].getBoundingClientRect().top : 0;
		tabComing = null;
		s.cur.css('transform', '');
		if (s.next) unpeek(s.next);
		$('body').removeClass('swiping');
		s.line.remove();
		$('#list-tabs').removeClass('sliding').find('.going, .coming').removeClass('going coming');
		$('#list-tabs .tab-count').removeClass('leaving').css({ marginLeft: '', transform: '', transformOrigin: '', opacity: '' });
		if (!go) return;
		// Gone meanwhile, or another one chosen: the counts as they are
		if (!pageThere(id) || pageOn() !== s.from) return showTabCounts();
		if (id === ASSIGNED) viewAssigned(true, true); // which says so
		else if (id === TODAY) viewToday(true, true);
		else {
			chooseTab(id);
			announce($('#list-tabs .tab.on').text());
		}
		// Its top stays where it was last shown, the page scrolled under it
		var page = pageNow();
		window.scrollBy(0, (page[0] || $('#cards')[0]).getBoundingClientRect().top - shown);
	}
	settling = done;
	if (!ms) return done();
	frame(0);
	requestAnimationFrame(function next(now) {
		if (over) return;
		var t = Math.max(0, now - started) / ms;
		if (t >= 1) return done();
		frame(easeOut(t));
		requestAnimationFrame(next);
	});
	timer = setTimeout(done, ms + 1000); // if the frames stop, as in a page that's hidden
}

function askNewList() {
	ask({ title: 'New list', field: '', placeholder: 'List name', button: 'Create' }, createList);
}

// ---- Dragging. The row goes where the pointer does, and a line shows where it will
// land; moving right or left makes it a subtask or not. Its place among the others
// doesn't change until it is dropped.
//
// A completed task dropped among its list's open tasks is reopened there. Dropped
// on another list it goes to that list's Completed, still done, and the list is
// outlined instead. Back over its own Completed, it stays where it was.

var drag = null;

// How far the lists have been scrolled sideways: on a wide screen, in their own area (see
// #cards in style.css), and the page as well, in case it ever is
function scrolledSideways() {
	return $('#cards')[0].scrollLeft + window.scrollX;
}

function dropPlace(x, y, dx) {
	var area = $('#cards')[0].getBoundingClientRect(); // a list scrolled partly out of it is cut off there
	var card = $('#cards .card').filter(function() {
		var box = this.getBoundingClientRect();
		return x >= Math.max(box.left, area.left) && x <= Math.min(box.right, area.right) && y >= box.top && y <= box.bottom;
	});
	if (!card.length || !card[0].loaded || viewOnly(card)) card = drag.card; // nothing goes in a list you can only view
	var other = !card.is(drag.card);
	if (drag.done) {
		if (other) return { card: card, other: true, into: true };
		var done = card.find('.done');
		if (done.is(':visible') && y >= done[0].getBoundingClientRect().top) return null;
	}
	if (!other && !drag.done && sortOf(card)) return null; // reordering needs My order
	var rows = card.find('.claire li').not(drag.rows);
	var i = rows.filter(function() {
		var box = this.getBoundingClientRect();
		return box.top + box.height / 2 < y;
	}).length;
	// Several tasks with subtasks of their own stay at the top level; one can be
	// nested, and its subtasks come too, as Tab does. A completed one's subtasks
	// are completed too, and Google won't put those under another task.
	var whole = drag.family && (drag.picked || drag.done);
	// One assigned in Google Docs or Chat can't be a subtask, nor have one (see assignedFrom)
	var assigned = drag.rows.children('.todo').is(function() { return this.assigned; });
	if (whole || other || assigned) while (i < rows.length && rows.eq(i).hasClass('subtask')) i++; // stay out of another family
	var above = rows.eq(i - 1), below = rows.eq(i);
	if (i === 0) above = $();
	var level = drag.level + (dx > 24 ? 1 : dx < -24 ? -1 : 0);
	var adopt = $();
	if (below.hasClass('subtask')) {
		// Dragged out to the left among subtasks: the ones below become its own, as
		// Shift+Tab does. Otherwise it joins them.
		if (dx < -24 && drag.level === 1 && !drag.picked && !other) adopt = below.add(below.nextUntil('li:not(.subtask)'));
		else level = 1;
	}
	var todo = above.children('.todo');
	if (whole || !above.length || other || assigned || (todo[0] && todo[0].assigned)) level = 0;
	if (level > 0) adopt = $();
	var parent = level > 0 ? (above.hasClass('subtask') ? todo[0].parentTask : taskKey(todo[0])) : undefined;
	var list = card.find('.claire')[0].getBoundingClientRect();
	var box = below[0] || above[0] ? (below[0] || above[0]).getBoundingClientRect() : list;
	// The task it goes after in another list: the nearest open one that isn't a subtask
	var after = above.add(above.prevAll()).not('.subtask').children('.todo[id]').not('.checked').last().attr('id');
	return { card: card, other: other, below: below, parent: parent, after: after, adopt: adopt, top: below.length || !above.length ? box.top : box.bottom,
		left: Math.max(list.left, area.left), right: Math.min(list.right, area.right) };
}

function dragMove(event) {
	if (!drag) return;
	if (!drag.moved && Math.abs(event.clientY - drag.y) < 5 && Math.abs(event.clientX - drag.x) < 5) return;
	if (!drag.moved) {
		drag.scrolledX = scrolledSideways();
		drag.scrolledY = window.scrollY;
		drag.lowest = document.documentElement.scrollHeight - window.innerHeight; // before the row's moved, which can lengthen the page
	}
	drag.moved = true;
	event.preventDefault();
	drag.rows.addClass('dragging');
	if (event.clientY < 60) window.scrollBy(0, -12);
	if (event.clientY > window.innerHeight - 60) window.scrollTo(window.scrollX, Math.min(window.scrollY + 12, Math.max(drag.lowest, window.scrollY)));
	drag.rows.css('transform', 'translate(' + (event.clientX - drag.x + scrolledSideways() - drag.scrolledX) + 'px, ' + (event.clientY - drag.y + window.scrollY - drag.scrolledY) + 'px)');
	var place = drag.place = dropPlace(event.clientX, event.clientY, event.clientX - drag.x);
	$('#cards .card.drop-into').not(place && place.into ? place.card : null).removeClass('drop-into');
	if (!place || place.into) {
		if (place) place.card.addClass('drop-into');
		return $('#drop-line').hide();
	}
	var left = place.left + (place.parent ? 34 : 0);
	$('#drop-line').css({ top: place.top - 1, left: left, width: place.right - left, height: '' }).show();
}

function dragEnd(event) {
	if (!drag) return;
	var d = drag;
	drag = null;
	$('#drop-line').hide();
	$('#cards .card.drop-into').removeClass('drop-into');
	d.rows.removeClass('dragging').css('transform', '');
	if (event && event.type === 'pointerup' && d.moved && !d.place && !d.done) sortedHere(d.todo); // dropped in its own sorted list
	if (!event || event.type !== 'pointerup' || !d.place || !$.contains(document, d.todo[0])) return;
	if (d.done) {
		if (d.place.other) moveToList(d.todo, d.place.card[0].list);
		else reopenAt(d.todo, d.place);
		return;
	}
	if (d.picked) {
		if (d.place.other) {
			stopPicking();
			moveToList(d.picked, d.place.card[0].list, d.place.after);
		} else {
			asOneUndo(function() {
				d.picked.each(function() { place($(this), d.place.below, d.place.parent); });
			});
			refocusPicked();
		}
	}
	else if (d.place.other) moveToList(d.todo, d.place.card[0].list, d.place.after);
	else dropOne(d.todo, d.place);
}

// Put one dragged task where it was dropped, with what Tab or Shift+Tab would do
// to the subtasks around it.
function dropOne(todo, p) {
	var own = subtaskRows(todo);
	if (p.parent && own.length) { // nested, with its own subtasks: they go under the new parent too
		if (own.children('.todo.checked').length) {
			return showMessage('That task has completed subtasks, so it can\u2019t become one.', null, null, 4000);
		}
		asOneUndo(function() { // its subtasks first: Google won't put a task that has some under another
			own.each(function() { place($(this).children('.todo'), p.below, p.parent); });
			place(todo, own.first(), p.parent);
		});
	} else if (p.adopt.length) { // out among its old family: the subtasks below become its own
		var open = p.adopt.filter(function() { return !$(this).children('.todo').hasClass('checked'); });
		asOneUndo(function() {
			place(todo, p.below, undefined);
			todo.parent().before(p.adopt.not(open)); // Google won't put a completed task under another
			open.each(function() { place($(this).children('.todo'), $(this).next(), taskKey(todo[0])); });
		});
	} else place(todo, p.below, p.parent);
}

// A ticked subtask under an open task stays with its family.
function draggable(row) {
	if (viewOnly(row.closest('.card'))) return false;
	return !drag && (row.parent().is('.done-list') || !row.children('.todo').hasClass('checked'));
}

// Drag a row from where the pointer went down: by its handle, or on a touch screen by
// holding the task and then moving.
function startDrag(row, x, y) {
	var todo = row.children('.todo'), done = row.parent().is('.done-list');
	if ($('body').hasClass('searching')) return showMessage('Clear the search to move tasks.', null, null, 4000);
	if ($('body').hasClass('assigned-view')) return showMessage('Leave ' + viewName() + ' to move tasks.', null, null, 4000);
	if (done && (!todo.attr('id') || hasOpenSubtasks(todo, 'moved'))) return;
	// A completed one starts at the top level, wherever it is in Completed
	drag = { todo: todo, card: todo[0].card, rows: row.add(subtaskRows(todo)), x: x, y: y, level: !done && row.hasClass('subtask') ? 1 : 0, done: done };
	if (!done && isPicked(row)) { // all of them, and their subtasks
		drag.picked = pickedTops().not('.checked');
		drag.picked.each(function() { drag.rows = drag.rows.add($(this).parent()).add(subtaskRows($(this))); });
	}
	else if (picked) stopPicking();
	drag.family = drag.rows.length > (drag.picked ? drag.picked.length : 1); // a task with subtasks can't become one
}

document.addEventListener('pointerdown', function(event) {
	var handle = $(event.target).closest('.claire .handle, .done-list .handle');
	if (!handle.length || event.button || !draggable(handle.parent())) return;
	event.preventDefault(); // no text selection
	startDrag(handle.parent(), event.clientX, event.clientY);
});
document.addEventListener('pointermove', dragMove);
document.addEventListener('pointerup', dragEnd);

// ---- Dragging a whole list to another place, on this device (see moveList): by its
// heading with a mouse, or on a phone by holding its tab and then moving, as in Google
// Tasks' app. It goes where the pointer does, and a line shows where it'll be put. In the
// sidebar it's dragged by its name: below.

var listDrag = null; // { el: the card or tab, tab: whether it's a tab, x, y, fromX, fromY, moved, place }

// Lists as they're dragged among: the cards side by side, or the phone's tabs
function dragAmong(d) {
	return d.tab ? $('#list-tabs .tab[data-list]') : $('#cards .card:visible');
}

function dragId(el) { return el.list || $(el).attr('data-list'); }

// Where a list is, or for the one being dragged, the place it left
function dragBox(d, el) {
	var r = el.getBoundingClientRect();
	if (el !== d.el || !d.dx && !d.dy) return r;
	return { left: r.left - d.dx, right: r.right - d.dx, top: r.top - d.dy, bottom: r.bottom - d.dy, width: r.width, height: r.height };
}

// The dragged list follows the pointer: a card anywhere, a tab along its row
function followPointer() {
	var d = listDrag;
	if (d.tab) {
		d.dx = d.x - d.fromX + $('#list-tabs')[0].scrollLeft - d.scrolledX;
		d.dy = 0;
		d.el.style.transform = 'translateX(' + d.dx + 'px) scale(1.06)';
	} else {
		d.dx = d.x - d.fromX + scrolledSideways() - d.scrolledX;
		d.dy = d.y - d.fromY + window.scrollY - d.scrolledY;
		d.el.style.transform = 'translate(' + d.dx + 'px, ' + d.dy + 'px)';
	}
}

// Where the list would go: beside which other, or null where it is already
function listPlace(d) {
	var all = dragAmong(d), from = all.index(d.el), best = null, near = Infinity;
	all.each(function(i) { // the one under the pointer, or the nearest
		var r = dragBox(d, this);
		var away = Math.max(r.left - d.x, d.x - r.right, 0) + (d.tab ? 0 : Math.max(r.top - d.y, d.y - r.bottom, 0));
		if (away < near) { near = away; best = { el: this, at: i, box: r }; }
	});
	if (!best || best.at === from) return null;
	// One above another, in a narrow window: above or below it. Otherwise left or right.
	var first = dragBox(d, all[0]);
	best.stacked = !d.tab && all.toArray().every(function(el) { return Math.abs(dragBox(d, el).left - first.left) < 2; });
	best.after = best.stacked ? d.y > best.box.top + Math.min(best.box.height / 2, 200) : d.x > best.box.left + best.box.width / 2;
	if (best.at + (best.after ? 1 : -1) === from) return null; // beside it there already
	return best;
}

function showListPlace() {
	var d = listDrag, p = d.place = listPlace(d), line = $('#drop-line');
	if (!p) return line.hide();
	var r = p.box;
	if (p.stacked) line.css({ top: (p.after ? r.bottom + 3 : r.top - 5), left: r.left, width: r.width, height: '' });
	else line.css({ top: r.top, left: p.after ? r.right + (d.tab ? 1 : 3) : r.left - (d.tab ? 3 : 6), width: 3, height: Math.min(r.height, window.innerHeight - r.top) });
	line.show();
}

// The finger or pointer by an edge: more lists come into view, for as long as it's there.
// The cards scroll in their own area (see #cards in style.css), not the page.
function scrollLists() {
	var d = listDrag, strip = $('#list-tabs')[0], cards = $('#cards')[0], box = (d.tab ? strip : cards).getBoundingClientRect();
	var by = d.x < box.left + 40 ? -8 : d.x > Math.min(box.right, window.innerWidth) - 40 ? 8 : 0, area = d.tab ? strip : cards;
	if (!by) return;
	area.scrollLeft = Math.min(area.scrollLeft + by, Math.max(d.furthest, area.scrollLeft)); // no further than the lists go
	followPointer();
	showListPlace();
}

function listDragMove(x, y) {
	var d = listDrag;
	d.x = x;
	d.y = y;
	if (!d.moved) {
		d.moved = true;
		if ($.contains(document.getElementById('cards'), document.activeElement)) document.activeElement.blur(); // saves what's being typed
		closeMenu();
		d.scrolledX = d.tab ? $('#list-tabs')[0].scrollLeft : scrolledSideways();
		d.scrolledY = window.scrollY;
		var area = $(d.tab ? '#list-tabs' : '#cards')[0];
		d.furthest = area.scrollWidth - area.clientWidth; // before the list's moved, which can widen what scrolls
		$(d.el).addClass('list-dragged');
		$('body').addClass('dragging-list');
		d.timer = setInterval(scrollLists, 16);
	}
	followPointer();
	showListPlace();
}

// Puts it there, or leaves it if drop is false (Escape, or the phone took the touch)
function listDragEnd(drop) {
	var d = listDrag;
	if (!d) return;
	listDrag = null;
	clearInterval(d.timer);
	$('#drop-line').hide().css('height', '');
	$(d.el).removeClass('list-dragged list-held').css('transform', '');
	$('body').removeClass('dragging-list');
	var id = dragId(d.el), p = d.place;
	if (drop && d.moved && p && findList(id) && findList(dragId(p.el))) {
		var left = !p.after;
		moveBeside(id, dragId(p.el), p.after);
		announce(left ? 'Moved left' : 'Moved right');
	} else if (d.tab) showTabs(); // anything that changed while it was held: see showTabs
	if (!d.tab) return;
	var tab = $('#list-tabs .tab[data-list]').filter(function() { return dragId(this) === id; })[0];
	if (tab && d.moved) scrollToTab(tab);
}
document.addEventListener('pointercancel', dragEnd);
document.addEventListener('keydown', function(event) {
	if (event.key !== 'Escape') return;
	dragEnd();
	listDragEnd(false);
	closeMenu();
	if (picked && $(document.activeElement).closest('li.picked').length) refocusPicked(); // from its menu
	var details = $(document.activeElement).closest('ul.list li .details');
	if (details.length) { // back to the title
		var todo = details.siblings('.todo');
		todo.setCursorPosition(todo.val().length);
	}
});

$(document).ready(function() {

	$('#cards')
		.on('keydown', '.todo', keydown)
		.on('focusin', 'ul.list li', function(event) {
			if (picked && $(event.target).closest('.more, .menu').length && isPicked($(this))) return; // its menu
			if (picked && Date.now() < heldUntil) return; // the tap that ends holding a task
			if (picked) stopPicking();
			$('li.selected').removeClass('selected');
			selected = $(this).addClass('selected').children('.todo');
			if (selected[0]) selected[0].tabbedTo = tabbing;
			if (selected.val()) selected[0].lastTitle = selected.val(); // for undo, if it's then cleared
		})
		.on('focusin', '.todo', function() { this.titleWas = this.value; }) // for takeDate
		.on('focusout', '.todo, .notes, .due, .deadline', function(event) {
			var todo = $(this).closest('li').children('.todo');
			if ($(this).is('.todo')) takeDate(todo); // "Pay rent fri"
			if (taskPage.writing(todo[0]) && $(this).closest('li').has(event.relatedTarget).length) return; // on to its details or a date in a phone's panel: saved once it's left
			saveTask(todo);
		})
		.on('focusout', '.claire li', function(event) {
			var el = $(this).children('.todo')[0];
			if (el && !$(this).has(event.relatedTarget).length) setTimeout(function() { dropIfBlank(el); }); // once focus has landed
		})
		.on('focusout', 'ul.list', function(event) { // clicked elsewhere, not just another window
			if (!picked || event.target !== picked.list || !document.hasFocus()) return;
			var to = $(event.relatedTarget);
			if (to.closest('.more, .menu').length && isPicked(to.closest('li'))) return; // its menu
			if (to.closest('#pick-bar').length) return;
			stopPicking();
		})
		.on('input', '.todo', function() {
			autosize($(this));
			updateToDoCount();
			toggleToDoCheckboxes();
		})
		.on('paste', '.todo', function(event) {
			if (viewOnly(this.card)) return; // read only, so nothing's pasted
			var data = event.originalEvent && event.originalEvent.clipboardData;
			var pasted = data && data.getData('text');
			if (!pasted || !/[\r\n]/.test(pasted)) return;
			event.preventDefault(); // a task is one line
			pasteLines($(this), pasted);
		})
		.on('input', '.todo, .notes, .due, .deadline', function() { typed = true; })
		.on('input change', '.todo, .notes, .due, .deadline', function(event) {
			var row = $(this).closest('li');
			if (event.type === 'change' && $(this).is('.due') && !this.value) setTaskTime(row.children('.todo'), null); // no date, no time on it
			renderMeta(row);
			saveSoon(row.children('.todo'));
			tellEditing(row.children('.todo')[0].card, row); // in a shared list, the others see your face on it
		})
		.on('focusout', 'ul.list li', function(event) {
			var el = $(this).children('.todo')[0];
			if (el && !$(this).has(event.relatedTarget).length) tellEditing(el.card, null); // left it
		})
		// Pressing the circle doesn't take the focus: if it did, the task being edited would
		// close up (or go, if empty), moving the circle before the click lands
		.on('mousedown', 'ul.list input[type=checkbox]', function(event) { event.preventDefault(); })
		// Nor does pressing Today, Tomorrow or the cross: Safari and the iPhone don't focus a
		// button you press, so the task would close, and the button go before the click lands
		.on('mousedown', 'ul.list .details button', function(event) { event.preventDefault(); })
		.on('mousedown', 'ul.list .links a', function(event) { event.preventDefault(); }) // opening an email doesn't open the task too
		.on('change', 'ul.list input[type=checkbox]', function() {
			var todo = $(this).siblings('.todo');
			if (todo.attr('id') || todo.val() || todo[0].saving || viewOnly(todo[0].card)) return setCompleted($(this)); // (which says you can only view it)
			// Never made at Google, so there's nothing to complete: it just goes
			todo[0].deleted = true; // removing it fires focusout, which mustn't save it
			todo.parent().remove();
			refreshRows();
		})
		.on('click', '.more', function() {
			var row = $(this).parent(), open = row.hasClass('menu-open'); // a task, or a card's heading
			closeMenu();
			if (!open) openMenu(row);
		})
		.on('click', '.meta', function() { if (!taskPage.phone()) openDetails($(this).parent()); }) // a phone opens its page
		.on('focusin', 'ul.list li', function() { autosize($(this).find('.notes')); }) // shown now
		.on('input', '.notes', function() { autosize($(this)); })
		.on('click', '[data-due]', function() { // Today or Tomorrow, or off again
			var due = $(this).closest('li').find('.due'), day = dayFrom(+$(this).attr('data-due'));
			due.val(due.val() === day ? '' : day).trigger('change');
		})
		.on('click', '.pick-date', function() {
			var due = $(this).siblings('.due')[0];
			try { due.showPicker(); } catch (e) { due.focus(); }
		})
		.on('click', '.pick-time', function() {
			var time = $(this).siblings('.remind-at')[0];
			try { time.showPicker(); } catch (e) { time.focus(); }
		})
		.on('change', '.remind-at', function() {
			var at = this.value.split(':'), todo = $(this).closest('li').children('.todo');
			setTaskTime(todo, this.value ? +at[0] * 60 + +at[1] : null);
		})
		.on('change', '.remind-day', function() {
			var todo = $(this).closest('li').children('.todo'), minute = taskTimes[todo[0].id];
			if (minute !== undefined) setTaskTime(todo, minute, +this.value);
		})
		.on('click', '.clear-time', function() {
			var todo = $(this).closest('li').children('.todo');
			setTaskTime(todo, null);
			backToTitle(todo);
		})
		.on('click', '.pick-deadline', function() {
			var deadline = $(this).siblings('.deadline')[0];
			try { deadline.showPicker(); } catch (e) { deadline.focus(); }
		})
		.on('click', '.clear-deadline', function() {
			var row = $(this).closest('li'), todo = row.children('.todo');
			row.find('.deadline').val('').trigger('change');
			backToTitle(todo);
		})
		.on('click', '.pick-person', function() { // who it's for, in a shared list
			var row = $(this).closest('li'), open = $(this).parent().hasClass('menu-open');
			closeMenu();
			if (!open) openAssign(row);
		})
		.on('click', '[data-person]', function() {
			var todo = $(this).closest('li').children('.todo');
			closeMenu();
			assignTask(todo, $(this).attr('data-person'));
			backToTitle(todo);
		})
		.on('click', '.clear-person', function() {
			var todo = $(this).closest('li').children('.todo');
			assignTask(todo, null);
			backToTitle(todo);
		})
		.on('click', '.clear-due', function() {
			var row = $(this).closest('li'), todo = row.children('.todo');
			row.find('.due').val('').trigger('change');
			backToTitle(todo); // the cross goes, and focus with it
		});

	$('#cards').on('click', 'ul.list [data-move]', function() {
		var row = $(this).closest('li'), todo = row.children('.todo'), how = $(this).attr('data-move');
		closeMenu();
		if (taskPage.on(row) && how === 'delete') taskPage.remove();
		else if (isPicked(row) && how === 'delete') deletePicked();
		else if (isPicked(row) && /^(up|down|top)$/.test(how)) movePicked(how);
		else if (isPicked(row) && /^(indent|outdent)$/.test(how)) indentPicked(how);
		else if (how === 'select') touchPick(row);
		else if (how === 'details') openDetails(row);
		else if (how === 'today') doToday(todo);
		else if (how === 'delete') deleteAndMoveOn(todo);
		else moveRow(todo, how);
	}).on('click', '[data-to]', function() {
		var row = $(this).closest('li'), to = $(this).attr('data-to');
		closeMenu();
		if (isPicked(row)) movePickedToList(to);
		else moveToList(row.children('.todo'), to);
	}).on('click', '[data-list-do]', function() {
		var card = $(this).closest('.card'), how = $(this).attr('data-list-do');
		closeMenu();
		if (how === 'share') shareList(card[0].list);
		else if (how === 'rename') card.find('.list-title').focus().select();
		else if (how === 'hide') showList(card[0].list, false);
		else if (how === 'left' || how === 'right') moveCard(card, how === 'left' ? -1 : 1);
		else if (how === 'print') printList(card);
		else if (how === 'duplicate') duplicateList(card[0].list);
		else if (how === 'text') sendAsText(card);
		else if (how === 'delete-done') deleteCompleted(card[0].list);
		else if (how === 'mute') muteList(card[0].list);
		else deleteList(card[0].list);
	}).on('click', '[data-sort]', function() {
		var card = $(this).closest('.card');
		closeMenu();
		chooseSort(card, $(this).attr('data-sort'));
	}).on('focusout', '.claire li', function(event) { // a sorted list sorts again once you're done in it
		var card = $(this).closest('.card');
		if (card.hasClass('sorted') && !$.contains(card.find('.claire')[0], event.relatedTarget)) setTimeout(function() { sortRows(card); });
		if ($('body').hasClass('today-view') && !$.contains(card.find('.claire')[0], event.relatedTarget)) setTimeout(showAssigned); // and Today puts it in its place
	}).on('click', '.card-head .share, .card-head .sharers', function() {
		shareList($(this).closest('.card')[0].list);
	}).on('click', '.new-task, .empty-new', function() {
		newTask($(this).closest('.card'));
	}).on('click', '.done-toggle', function() {
		toggleDone($(this).closest('.card'));
	}).on('click', '.done-more', function() {
		loadDone($(this).closest('.card'));
	}).on('change', '.list-title', function() {
		renameList($(this).closest('.card'), $.trim(this.value));
	}).on('keydown', '.list-title', function(event) {
		if (event.which === 13) this.blur();
		if (event.which === 27) {
			$(this).val((findList($(this).closest('.card')[0].list) || {}).title || '');
			this.blur();
		}
	});
	$(document).on('click', function(event) {
		if (!$(event.target).closest('.menu, .more, #account-button, .pick-person, .people-menu').length) closeMenu();
	});
	$('#authorize-button, #home .log-in-button').click(handleAuthClick);
	$('#lists').on('change', 'input', function() { showList($(this).attr('data-list'), this.checked); });
	$('#assigned-view').on('click', function() { viewAssigned(!assignedView()); });
	$('#today-view').on('click', function() { viewToday(!todayView()); });
	// Dragging a list in the sidebar puts it in another place, on this device: see moveList.
	// A line shows where, above or below the list it's over.
	var draggedList = null;
	function dropLines() { $('#lists li').removeClass('drop-before drop-after dragged'); }
	$('#lists').on('dragstart', 'li', function(event) {
		draggedList = $(this).find('input').attr('data-list');
		var data = event.originalEvent.dataTransfer;
		data.effectAllowed = 'move';
		data.setData('application/x-tabandtick-list', draggedList); // Firefox drags only with some data
		$(this).addClass('dragged');
	}).on('dragover', 'li', function(event) {
		if (!draggedList) return;
		event.preventDefault();
		var r = this.getBoundingClientRect(), below = event.originalEvent.clientY > r.top + r.height / 2;
		if ($(this).hasClass(below ? 'drop-after' : 'drop-before')) return;
		$('#lists li').removeClass('drop-before drop-after');
		$(this).addClass(below ? 'drop-after' : 'drop-before');
	}).on('drop', 'li', function(event) {
		if (!draggedList) return;
		event.preventDefault();
		var li = $(this), before = li.hasClass('drop-after') ? li.next().find('input').attr('data-list') : li.find('input').attr('data-list');
		var id = draggedList;
		draggedList = null;
		dropLines();
		moveList(id, before || null);
	}).on('dragend', 'li', function() {
		draggedList = null;
		dropLines();
	});
	// ...or by its heading, with a mouse. Its name is also where it's renamed: a click there
	// still puts the cursor in it, and while it's being renamed the mouse picks its words.
	var pressed = null;
	$('#cards').on('mousedown', '.card-head', function(event) {
		var target = $(event.target);
		if (event.button || drag || target.closest('button, .menu').length || target.is(document.activeElement)) return;
		if (Date.now() - touchedAt < 1000) return; // a tap's
		event.preventDefault(); // so moving doesn't pick its words; a click focuses it below
		pressed = { card: $(this).closest('.card')[0], title: target.is('.list-title') ? event.target : null, x: event.clientX, y: event.clientY };
		if (!pressed.title && $.contains(this, document.activeElement)) document.activeElement.blur();
	});
	var touchedAt = 0;
	document.addEventListener('touchend', function() { touchedAt = Date.now(); }, { capture: true, passive: true });
	document.addEventListener('mousemove', function(event) {
		if (!event.buttons) { // let go outside the window
			pressed = null;
			if (listDrag && !listDrag.tab) listDragEnd(false);
			return;
		}
		if (pressed && (Math.abs(event.clientX - pressed.x) >= 5 || Math.abs(event.clientY - pressed.y) >= 5)) {
			if ($('#cards .card:visible').length > 1 && $.contains(document, pressed.card)) listDrag = { el: pressed.card, tab: false, fromX: pressed.x, fromY: pressed.y };
			pressed = null;
		}
		if (listDrag && !listDrag.tab) listDragMove(event.clientX, event.clientY);
	});
	document.addEventListener('mouseup', function(event) {
		var p = pressed;
		pressed = null;
		if (listDrag && !listDrag.tab) return listDragEnd(true);
		if (!p || !p.title) return;
		p.title.focus();
		// Where it was clicked, if the browser says; or the end
		var caret = document.caretPositionFromPoint && document.caretPositionFromPoint(event.clientX, event.clientY);
		var at = caret && caret.offsetNode === p.title ? caret.offset : p.title.value.length;
		p.title.setSelectionRange(at, at);
	});

	// On a phone, by holding its tab: it lifts, and then goes where the finger does
	var tabHold = null, tabHeldUntil = 0;
	document.getElementById('list-tabs').addEventListener('pointerdown', function(event) {
		var tab = $(event.target).closest('.tab[data-list]')[0];
		if (event.pointerType !== 'touch' || !event.isPrimary || !tab || listDrag) return;
		tabHold = { x: event.clientX, y: event.clientY, timer: setTimeout(function() {
			var x = tabHold.x, y = tabHold.y;
			tabHold = null;
			if (!$.contains(document, tab)) return; // the lists were shown again meanwhile
			listDrag = { el: tab, tab: true, x: x, y: y, fromX: x, fromY: y };
			tabHeldUntil = Date.now() + 60000;
			$(tab).addClass('list-held');
			if (navigator.vibrate) navigator.vibrate(10);
		}, 450) };
	});
	function dropHold() {
		if (tabHold) clearTimeout(tabHold.timer);
		tabHold = null;
	}
	document.addEventListener('pointermove', function(event) {
		if (event.pointerType !== 'touch' || !event.isPrimary) return;
		if (tabHold && (Math.abs(event.clientX - tabHold.x) >= 8 || Math.abs(event.clientY - tabHold.y) >= 8)) dropHold(); // scrolling the tabs
		var d = listDrag;
		if (d && d.tab && (d.moved || Math.abs(event.clientX - d.fromX) >= 8)) listDragMove(event.clientX, event.clientY);
	});
	function tabLetGo(event) {
		if (event.pointerType !== 'touch' || !event.isPrimary) return;
		dropHold();
		var d = listDrag;
		if (!d || !d.tab) return;
		tabHeldUntil = Date.now() + 400; // the click that follows
		listDragEnd(event.type === 'pointerup');
		if (event.type === 'pointerup' && !d.moved) chooseTab(dragId(d.el)); // only a slow tap
	}
	document.addEventListener('pointerup', tabLetGo);
	document.addEventListener('pointercancel', tabLetGo);
	$('#list-tabs').on('scroll', dropHold).on('contextmenu', function(event) {
		if (tabHold || Date.now() < tabHeldUntil) event.preventDefault(); // the phone's own menu
	});
	// While it's held, the finger moves the tab, not the row of them (so not passive)
	document.getElementById('list-tabs').addEventListener('touchmove', function(event) {
		if (listDrag && event.cancelable) event.preventDefault();
	}, { passive: false });
	// The chevron by Lists folds them away, and they stay that way next time
	function foldLists(folded) {
		$('body').toggleClass('lists-folded', folded);
		$('#lists-toggle').attr('aria-expanded', String(!folded));
		try { localStorage.setItem('tabandtick-lists-folded', folded ? '1' : '0'); } catch (e) { /* storage is blocked */ }
	}
	try { if (localStorage.getItem('tabandtick-lists-folded') === '1') foldLists(true); } catch (e) { /* storage is blocked */ }
	$('#lists-toggle').click(function() { foldLists(!$('body').hasClass('lists-folded')); });
	// On a narrow screen the lists open over the page; on a wide one they hide, and
	// stay hidden next time.
	var narrow = window.matchMedia('(max-width: 960px)');
	function sideShown() {
		return narrow.matches ? $('body').hasClass('side-open') : !$('body').hasClass('side-closed');
	}
	try { $('body').toggleClass('side-closed', localStorage.getItem('tabandtick-side-closed') === '1'); } catch (e) { /* storage is blocked */ }
	$('#side-toggle').attr('aria-expanded', String(sideShown())).click(function() {
		if (narrow.matches) $('body').toggleClass('side-open');
		else {
			var closed = !$('body').hasClass('side-closed');
			$('body').toggleClass('side-closed', closed);
			try { localStorage.setItem('tabandtick-side-closed', closed ? '1' : '0'); } catch (e) { /* storage is blocked */ }
		}
		$(this).attr('aria-expanded', String(sideShown()));
	});
	narrow.addEventListener('change', function() { $('#side-toggle').attr('aria-expanded', String(sideShown())); });
	$('#create').click(function() {
		$('body').removeClass('side-open');
		newTask(currentCard());
	});
	$('#new-list').click(askNewList);
	$('#list-tabs').on('click', '.tab[data-list]', function() { if (Date.now() >= tabHeldUntil) chooseTab($(this).attr('data-list')); })
		.on('click', '.assigned-tab', function() { if (!assignedView()) viewAssigned(true); })
		.on('click', '.today-tab', function() { if (!todayView()) viewToday(true); })
		.on('click', '.new-list-tab', askNewList)
		.on('click', '.hidden-tab', function() { // on a phone: the lists' panel, to show a hidden one
			$('body').toggleClass('side-open');
			$(this).attr('aria-expanded', String($('body').hasClass('side-open')));
		});
	$('#fab').click(function() { newTask(currentCard()); });
	$('#new-shared').click(askSharedList);
	$('#dialog .cancel').click(function() { $('#dialog')[0].close(); });
	$('#shortcuts .close').click(function() { $('#shortcuts')[0].close(); });
	var searchTimer;
	// Escape, or the cross a phone shows while there's a search: everything shows again
	function clearSearch() {
		var field = $('#search input').val('');
		clearTimeout(searchTimer);
		applySearch();
		field.blur();
	}
	$('#search .search-clear').on('click', clearSearch);
	$('#search input').on('input', function() {
		clearTimeout(searchTimer);
		searchTimer = setTimeout(function() { applySearch(true); }, 120);
	}).on('keydown', function(event) {
		if (event.key === 'Escape') {
			event.stopPropagation();
			clearSearch();
		} else if (event.key === 'Enter') { // to the first match
			event.preventDefault();
			clearTimeout(searchTimer);
			applySearch();
			var first = $('#cards .claire > li:not(.no-match, .out-of-view)').first().children('.todo');
			if (first.length) first.setCursorPosition(first.val().length);
		}
	});
	document.addEventListener('keydown', function(event) {
		var typing = $(event.target).is('input:not([type=checkbox]), textarea, [contenteditable]');
		if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey && !event.altKey && $('body').hasClass('signed-in') && !$('dialog[open]').length) {
			event.preventDefault();
			$('#search input').focus().select();
		}
	});
	$('#shortcuts-button').click(showShortcuts);
	$('#siri-button').click(showSiri);
	$('#reminders-button').click(function() { reminders.show(); });
	// Light, dark, or as the device is: see theme.js
	$('#account').on('click', '[data-theme]', function() {
		closeMenu();
		theme.choose($(this).attr('data-theme'));
	});
	theme.follow(function(dark) {
		$('[data-theme]').each(function() { $(this).attr('aria-checked', String($(this).attr('data-theme') === theme.chosen())); });
		if (inApp) inApp.theme(dark);
	});
	window.addEventListener('beforeprint', fillPrint);
	window.addEventListener('afterprint', function() {
		printing = null;
		$('#print').empty();
	});
	document.addEventListener('keydown', function(event) {
		var typing = $(event.target).is('input:not([type=checkbox]), textarea, [contenteditable]');
		var slash = event.key === '/' && (mac ? event.metaKey : event.ctrlKey);
		if ((event.key === '?' && !typing && !event.metaKey && !event.ctrlKey) || slash) {
			if ($('dialog[open]').length) return;
			event.preventDefault();
			showShortcuts();
		}
	});
	$('#other-accounts').on('click', '.other-account', function() {
		switchAccount($(this).attr('data-email'));
	});
	$('#add-account').click(addAccount);
	$('#log-out-button').click(function() {
		closeMenu();
		logOut();
	});
	$('#delete-account-button').click(function() {
		closeMenu();
		deleteAccount();
	});
	$('#account-button').click(function() {
		var account = $('#account'), open = account.hasClass('menu-open');
		closeMenu();
		account.toggleClass('menu-open', !open);
		$(this).attr('aria-expanded', String(!open));
	});
	// Cmd+Z, unless it should undo typing
	document.addEventListener('keydown', function(event) {
		if (event.key.toLowerCase() !== 'z' || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
		var field = $(event.target).is('input:not([type=checkbox]), textarea');
		if (field && (typed || !$(event.target).closest('ul.list').length)) return;
		if (undoLast()) event.preventDefault();
	});

	document.addEventListener('pointerdown', clickPick, true);

	// Holding a task for a moment, by touch, starts picking with it. Moving it then, as in
	// Google Tasks' app, drags it instead: the phone has no handle to drag by.
	var hold = null, lifted = null;
	document.addEventListener('pointerdown', function(event) {
		if (event.pointerType !== 'touch' || picked) return;
		var target = $(event.target), row = target.closest('.claire > li, .done-list > li');
		if (!row.length || taskPage.shown() || target.closest('input[type=checkbox], .handle, .more, .menu, .details').length) return;
		var start = hold = { x: event.clientX, y: event.clientY, timer: setTimeout(function() {
			hold = null;
			held = true; // the finger is still down: its lifting is ignored
			heldUntil = Date.now() + 60000;
			touchPick(row);
			lifted = { row: row, x: start.x, y: start.y };
			if (navigator.vibrate) navigator.vibrate(10);
		}, 450) };
	}, true);
	function letGo(event) {
		if (event.type !== 'pointermove') lifted = null;
		if (!hold) return;
		if (event.type === 'pointermove' && Math.abs(event.clientX - hold.x) < 8 && Math.abs(event.clientY - hold.y) < 8) return;
		clearTimeout(hold.timer);
		hold = null;
	}
	['pointermove', 'pointerup', 'pointercancel', 'scroll'].forEach(function(type) { document.addEventListener(type, letGo, true); });
	document.addEventListener('pointermove', function(event) {
		var l = lifted;
		if (!l || event.pointerType !== 'touch' || (Math.abs(event.clientX - l.x) < 8 && Math.abs(event.clientY - l.y) < 8)) return;
		lifted = null;
		if (!$.contains(document, l.row[0]) || !draggable(l.row)) return;
		stopPicking();
		startDrag(l.row, l.x, l.y);
	}, true);
	// While a task is held, the finger moves it, not the page. (Not passive, to be able to
	// say so; only in the lists.)
	document.getElementById('cards').addEventListener('touchmove', function(event) {
		if (held && event.cancelable) event.preventDefault();
	}, { passive: false });

	// On a phone, a swipe sideways across the list goes to the next list or the one
	// before (see startSwipe): anywhere on its page, under its last task too, as the page
	// goes down to the bottom of the screen (see main in style.css, from --main-top, which
	// is kept to where it starts as what's above it changes). Touch events, as they come
	// even while the page scrolls. Not while a task is held, dragged or picked, nor in the
	// text being typed; a move that's more up and down than across scrolls the page instead.
	var phone = window.matchMedia('(max-width: 600px)'), swipe = null;
	var area = document.querySelector('body > main');
	if (window.ResizeObserver) {
		var starts = new ResizeObserver(function() {
			document.documentElement.style.setProperty('--main-top', (area.getBoundingClientRect().top + window.scrollY) + 'px');
		});
		$('#home, #header, #list-tabs').each(function() { starts.observe(this); }); // (the extension has no #home)
	}
	area.addEventListener('touchstart', function(event) {
		if (settling) settling(); // the last one, at once
		if (swipe && swipe.cur) { // one under way: back, for a second finger, or if its end never came
			settleSwipe(swipe, false);
			if (event.touches.length === 1 && settling) settling(); // a new one: at once
		}
		var t = event.touches[0], typing = $(event.target).closest('input:not([type=checkbox]), textarea').is(document.activeElement);
		swipe = event.touches.length === 1 && phone.matches && !typing && !taskPage.shown() ? { x: t.clientX, y: t.clientY, at: event.timeStamp, v: 0 } : null;
	}, { passive: true });
	area.addEventListener('touchmove', function(event) {
		var s = swipe;
		if (!s) return;
		var t = event.touches[0], dx = t.clientX - s.x, dy = t.clientY - s.y;
		if (event.touches.length > 1 || held || drag || picked || Date.now() < heldUntil) return s.cur ? null : (swipe = null);
		if (!s.cur) {
			if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
			if (Math.abs(dx) <= 1.5 * Math.abs(dy) || !event.cancelable || !startSwipe(s)) return (swipe = null);
		}
		if (event.cancelable) event.preventDefault();
		var ms = event.timeStamp - s.at;
		if (ms > 0) s.v = 0.6 * ((t.clientX - (s.lastX === undefined ? s.x : s.lastX)) / ms) + 0.4 * s.v; // px a ms, smoothed
		s.lastX = t.clientX;
		s.at = event.timeStamp;
		moveSwipe(s, dx);
	}, { passive: false });
	function letGoSwipe(event) {
		var s = swipe;
		swipe = null;
		if (!s || !s.cur) return;
		if (event.timeStamp - s.at > 100) s.v = 0; // held still before letting go
		var along = -s.by * s.dx, fast = -s.by * s.v;
		// Far enough, or flicked that way; not if flicked back
		var go = event.type === 'touchend' && !!s.next && along > 30 && (fast > 0.3 || (along > s.width / 3 && fast > -0.3));
		settleSwipe(s, go);
	}
	area.addEventListener('touchend', letGoSwipe, { passive: true });
	area.addEventListener('touchcancel', letGoSwipe, { passive: true });
	// A tap or key while one settles (+, Create, a tab) ends it at once, to act on the list it ends on.
	// Not a key on a tab, as that would make the tabs again under it (settleSwipe leaves a tab chosen meanwhile).
	// If what was tapped goes as it ends (+, on Assigned to me), the tap's click is let go:
	// it would land on whatever was under it, a task, say.
	['pointerdown', 'keydown'].forEach(function(type) {
		document.addEventListener(type, function(event) {
			if (!settling || (type === 'keydown' && $(event.target).closest('#list-tabs').length)) return;
			settling();
			if (type === 'pointerdown' && !$(event.target).is(':visible')) noClick();
		}, true);
	});
	function noClick() { // this tap's: not one after it
		var timer = setTimeout(off, 1000);
		function stop(event) {
			event.preventDefault();
			event.stopPropagation();
			off();
		}
		function off() {
			clearTimeout(timer);
			document.removeEventListener('click', stop, true);
			document.removeEventListener('pointerdown', off, true);
		}
		document.addEventListener('click', stop, true);
		document.addEventListener('pointerdown', off, true);
	}
	document.addEventListener('contextmenu', function(event) { // the phone's own menu after holding
		if (Date.now() < heldUntil) event.preventDefault();
	}, true);

	// While picking by touch, a tap adds a task or takes it away. On the tap's end, so
	// that scrolling doesn't; and the touch mustn't put the caret in it either.
	function tappable(target) {
		target = $(target);
		var row = target.closest('ul.list > li');
		return row.length && !target.closest('input[type=checkbox], .handle, .more, .menu, .details').length ? row : null;
	}
	var tapping = null;
	document.addEventListener('pointerdown', function(event) {
		var row = event.pointerType === 'touch' && $('body').hasClass('touch-picking') && tappable(event.target);
		if (!row) return;
		event.preventDefault(); // no caret
		tapping = { row: row[0], x: event.clientX, y: event.clientY, at: Date.now() };
	}, true);
	document.addEventListener('pointerup', function(event) {
		if (held) { // the end of a hold: what follows it is ignored briefly
			held = false;
			heldUntil = Date.now() + 120;
			return;
		}
		var t = tapping;
		tapping = null;
		if (!t || event.pointerType !== 'touch' || Date.now() < heldUntil) return;
		taskPage.pickTapped();
		var still = Math.abs(event.clientX - t.x) < 8 && Math.abs(event.clientY - t.y) < 8 && Date.now() - t.at < 500;
		var row = tappable(document.elementFromPoint(event.clientX, event.clientY));
		if (still && row && row[0] === t.row) togglePick(row);
	}, true);
	document.addEventListener('pointercancel', function() { tapping = null; }, true); // it was a scroll
	document.addEventListener('touchend', function(event) { // the end of a hold: no caret, no keyboard
		if (Date.now() < heldUntil && tappable(event.target)) event.preventDefault();
	}, { capture: true, passive: false });

	$('#pick-bar').on('pointerdown', function(event) { event.preventDefault(); }) // keeps the picking
		.on('click', '[data-pick]', function() {
			var what = $(this).attr('data-pick');
			if (what === 'tick') tickPicked();
			else if (what === 'delete') deletePicked();
			else stopPicking();
		});

	// On a narrow screen, tapping outside the lists' panel closes it
	$(document).on('click', function(event) {
		if ($('body').hasClass('side-open') && !$(event.target).closest('#side, #side-toggle, .hidden-tab').length) {
			$('body').removeClass('side-open');
			$('#side-toggle, .hidden-tab').attr('aria-expanded', 'false');
		}
	});
	document.addEventListener('keydown', pickingKey);
	document.addEventListener('copy', copyPicked);
	document.addEventListener('cut', copyPicked);

	// On the website, the sign-in is renewed on a click or a key near the end of its hour
	if (auth.renew) {
		var renewed = function(ok) {
			if (!ok || loggedOut()) return;
			if ($('#message button').text() === 'Log in') hideMessage(); // asked to, when it ran out
			if (tasksLoaded) loggedInAgain(); // saves what couldn't be
			else handleAuthResult(true); // loads your lists
		};
		// On a button that logs in itself: one window is enough
		var logsIn = function(event) {
			var button = $(event.target).closest('button');
			return button.is('#authorize-button, .log-in-button') || (button.is('#message button') && button.text() === 'Log in');
		};
		document.addEventListener('pointerdown', function(event) {
			if (!logsIn(event)) auth.renew(renewed);
		}, true);
		document.addEventListener('keydown', function(event) { if (!logsIn(event)) auth.renew(renewed); }, true);
	}

	// Back after a while, from another tab or window: show what changed meanwhile
	var away = 0;
	function left() { away = away || Date.now(); }
	function back() {
		if (document.hidden || !away) return;
		var gone = Date.now() - away;
		away = 0;
		if (gone > 3000) {
			refreshAll();
			checkAppSiriKey();
		}
	}
	document.addEventListener('visibilitychange', function() { if (document.hidden) left(); else back(); });
	$(window).on('blur', left).on('focus', back);

	// Was focus moved here by the Tab key? Any other key or a click says no.
	document.addEventListener('keydown', function(event) {
		tabbing = event.key === 'Tab';
		if (!tabbing && event.key !== 'Shift' && event.target) event.target.tabbedTo = false;
	}, true);
	document.addEventListener('pointerdown', function(event) {
		tabbing = false;
		event.target.tabbedTo = false;
	}, true);
	$(window).on('resize', autosizeAll).on('scroll resize', loadMoreIfNear);

	updateToDoCount();
	if ($('html').hasClass('home')) showHome(true); // not logged in on this browser: see index.html
	checkAuth();

	// Without a connection: the website still opens (sw.js), and changes wait
	var local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
	if ('serviceWorker' in navigator && (location.protocol === 'https:' || local)) {
		navigator.serviceWorker.register('sw.js').catch(function() { /* only a convenience */ });
		// A reminder clicked while Tab & Tick is open: its task (see sw.js)
		navigator.serviceWorker.addEventListener('message', function(event) {
			if (event.data && event.data.type === 'open' && tasksLoaded) openFromWidget(event.data);
		});
	}
	var offlineShown = false;
	$(window).on('offline', function() {
		offlineShown = true;
		showMessage('You\u2019re offline. Changes will be saved when you\u2019re back.');
	}).on('online', function() {
		if (offlineShown) hideMessage();
		offlineShown = false;
		if (!tasksLoaded) return checkAuth();
		saveAll();
		refreshAll();
	});

});
