'use no memo';
// The Android home-screen widget, as it looks: one of your lists, as Google Tasks' own
// widget shows one, in Tab & Tick's purple. A circle ticks a task off (TICK, in
// widget/handler.tsx); the list opens it in the app, and + starts a task there
// (tabandtick://open, in App.tsx). Widgets are drawn from these shapes, not React Native's
// own views, and can't use hooks.
import { FlexWidget, ListWidget, SvgWidget, TextWidget } from 'react-native-android-widget';
import { dueLabel, openURL, type Problem, type Shown, type WidgetTask } from './server';

const LIGHT = { background: '#ffffff', text: '#1f1f1f', muted: '#444746', accent: '#6d4bd8', onAccent: '#ffffff', red: '#b3261e' } as const;
const DARK = { background: '#1e1f20', text: '#e3e3e3', muted: '#c4c7c5', accent: '#bea8fa', onAccent: '#131314', red: '#f2b8b5' } as const;
type Colours = typeof LIGHT | typeof DARK;

type Props = { shown: Shown | null; problem: Problem | null; dark: boolean };

const circle = (colour: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="${colour}" stroke-width="2"/></svg>`;
const plus = (colour: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" stroke="${colour}" stroke-width="2.4" stroke-linecap="round"/></svg>`;

function say(problem: Problem): string {
  if (problem === 'login') return 'Open Tab & Tick and log in to see your list here.';
  if (problem === 'gone') return 'This list was deleted. Hold the widget, then choose another.';
  return 'Can’t reach Tab & Tick just now. It’ll try again soon.';
}

// A date under a task's title, red once it's past
function Day({ label, past, c }: { label: string; past: boolean; c: Colours }) {
  return <TextWidget text={label} maxLines={1} style={{ fontSize: 12, color: past ? c.red : c.muted, fontWeight: past ? '600' : 'normal' }} />;
}

function Row({ task, list, c }: { task: WidgetTask; list: string; c: Colours }) {
  const due = task.due ? dueLabel(task.due) : null, deadline = task.deadline ? dueLabel(task.deadline) : null;
  return (
    <FlexWidget style={{ width: 'match_parent', height: 44, flexDirection: 'row', alignItems: 'center', paddingLeft: task.sub ? 28 : 0 }}>
      <FlexWidget
        clickAction="TICK"
        clickActionData={{ list, task: task.id }}
        accessibilityLabel={'Tick off ' + task.title}
        style={{ width: 40, height: 44, alignItems: 'center', justifyContent: 'center' }}
      >
        <SvgWidget svg={circle(c.muted)} style={{ width: 22, height: 22 }} />
      </FlexWidget>
      <FlexWidget
        clickAction="OPEN_URI"
        clickActionData={{ uri: openURL(list) }}
        style={{ flex: 1, height: 44, flexDirection: 'column', justifyContent: 'center', paddingRight: 4 }}
      >
        <TextWidget text={task.title} maxLines={1} truncate="END" style={{ fontSize: 15, color: c.text }} />
        {due || deadline ? (
          <FlexWidget style={{ flexDirection: 'row', flexGap: 10 }}>
            {due ? <Day label={due.label} past={due.past} c={c} /> : null}
            {deadline ? <Day label={'Deadline: ' + deadline.label} past={deadline.past} c={c} /> : null}
          </FlexWidget>
        ) : null}
      </FlexWidget>
    </FlexWidget>
  );
}

export function TaskWidget({ shown, problem, dark }: Props) {
  const c = dark ? DARK : LIGHT;
  const list = shown ? shown.list.id : '';
  return (
    <FlexWidget
      clickAction="OPEN_URI"
      clickActionData={{ uri: openURL(list) }}
      style={{ width: 'match_parent', height: 'match_parent', flexDirection: 'column', backgroundColor: c.background, borderRadius: 24, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6 }}
    >
      <FlexWidget style={{ width: 'match_parent', height: 40, flexDirection: 'row', alignItems: 'center', paddingLeft: 8 }}>
        <FlexWidget style={{ flex: 1, height: 40, justifyContent: 'center' }}>
          <TextWidget text={shown ? shown.list.title : 'Tab & Tick'} maxLines={1} truncate="END" style={{ fontSize: 17, fontWeight: '600', color: c.text }} />
        </FlexWidget>
        {shown && !problem ? (
          <FlexWidget
            clickAction="OPEN_URI"
            clickActionData={{ uri: openURL(list, true) }}
            accessibilityLabel="Add a task"
            style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' }}
          >
            <SvgWidget svg={plus(c.onAccent)} style={{ width: 20, height: 20 }} />
          </FlexWidget>
        ) : null}
      </FlexWidget>
      {problem ? (
        <FlexWidget style={{ width: 'match_parent', paddingHorizontal: 8, paddingTop: 6 }}>
          <TextWidget text={say(problem)} style={{ fontSize: 14, color: c.muted }} />
        </FlexWidget>
      ) : shown && shown.tasks.length ? (
        // The space under the header, scrolling
        <FlexWidget style={{ width: 'match_parent', flex: 1 }}>
        <ListWidget style={{ width: 'match_parent', height: 'match_parent' }}>
          {shown.tasks.map((task) => (
            <Row key={task.id} task={task} list={list} c={c} />
          ))}
          {shown.more ? (
            <FlexWidget clickAction="OPEN_URI" clickActionData={{ uri: openURL(list) }} style={{ width: 'match_parent', height: 36, paddingLeft: 40, justifyContent: 'center' }}>
              <TextWidget text={shown.more + ' more in Tab & Tick'} style={{ fontSize: 13, color: c.muted }} />
            </FlexWidget>
          ) : null}
        </ListWidget>
        </FlexWidget>
      ) : (
        <FlexWidget style={{ width: 'match_parent', paddingHorizontal: 8, paddingTop: 6 }}>
          <TextWidget text="Nothing to do" style={{ fontSize: 14, color: c.muted }} />
        </FlexWidget>
      )}
    </FlexWidget>
  );
}

// Both looks, for the phone to pick by its dark mode
export function bothLooks(shown: Shown | null, problem: Problem | null) {
  return { light: <TaskWidget shown={shown} problem={problem} dark={false} />, dark: <TaskWidget shown={shown} problem={problem} dark />};
}
