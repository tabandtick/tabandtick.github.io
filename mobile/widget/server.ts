// The home-screen widget's part of Tab & Tick's server (supabase/functions/widget): one of
// your lists, and ticking its tasks off, with the app's own key. The Android widget uses
// this (widget/handler.tsx); the iPhone one has its own, in Swift (targets/widget).
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const SERVER = 'https://kmaekpihwhuzsbumlafb.supabase.co/functions/v1/widget';

// Where the app keeps its key (App.tsx), as Siri (siri/AddTaskIntent.swift) and the
// widgets read it: once the phone has been unlocked since starting, and on iPhone in the
// keychain of the App Group the app shares with its widget
export const KEY: SecureStore.SecureStoreOptions = {
  keychainService: 'tabandtick-siri',
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
  ...(Platform.OS === 'ios' ? { accessGroup: 'group.com.tabandtick.app' } : {}),
};

export type ListInfo = { id: string; title: string };
// deadline: not in what was kept by an app before 1.1.6
export type WidgetTask = { id: string; title: string; due: string | null; deadline?: string | null; sub: boolean };
export type Shown = { list: ListInfo; tasks: WidgetTask[]; more: number };
// login: no key, or Google's sign-in has gone; gone: the list was deleted; offline: the
// server can't be reached, or is busy
export type Problem = 'login' | 'gone' | 'offline';

export class Trouble extends Error {
  constructor(public problem: Problem) { super(problem); }
}

async function ask(path: string, body?: object): Promise<any> {
  const key = await SecureStore.getItemAsync('key', KEY).catch(() => null);
  if (!key) throw new Trouble('login');
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 15000);
  let answer: Response;
  try {
    answer = await fetch(SERVER + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: stop.signal,
    });
  } catch {
    throw new Trouble('offline');
  } finally {
    clearTimeout(timer);
  }
  if (answer.status === 200) return answer.json();
  if (answer.status === 401 || answer.status === 403) throw new Trouble('login');
  if (answer.status === 404) throw new Trouble('gone');
  throw new Trouble('offline');
}

export async function widgetLists(): Promise<ListInfo[]> {
  return (await ask('?lists')).lists;
}

// The list chosen, or with none, the one chosen for Siri, or your first
export async function widgetList(id: string | null): Promise<Shown> {
  return ask('?list=' + encodeURIComponent(id || ''));
}

export async function tick(list: string, task: string): Promise<void> {
  await ask('', { list, task, done: true });
}

// ---- Each widget's list, and what it last showed, for when the server can't be reached

const chosenKey = (widget: number) => 'widget:' + widget + ':list';
const shownKey = (widget: number) => 'widget:' + widget + ':shown';

export async function chosenList(widget: number): Promise<string | null> {
  return AsyncStorage.getItem(chosenKey(widget)).catch(() => null);
}

export async function chooseList(widget: number, list: string | null): Promise<void> {
  if (list) await AsyncStorage.setItem(chosenKey(widget), list);
  else await AsyncStorage.removeItem(chosenKey(widget));
  await AsyncStorage.removeItem(shownKey(widget));
}

export async function lastShown(widget: number): Promise<Shown | null> {
  try {
    const kept = await AsyncStorage.getItem(shownKey(widget));
    return kept ? JSON.parse(kept) : null;
  } catch {
    return null;
  }
}

export async function keepShown(widget: number, shown: Shown): Promise<void> {
  await AsyncStorage.setItem(shownKey(widget), JSON.stringify(shown)).catch(() => {});
}

// The app's key has changed, so it may be someone else who's logged in: what the widgets
// last showed isn't shown again
export async function forgetShown(): Promise<void> {
  const keys = await AsyncStorage.getAllKeys().catch(() => []);
  await AsyncStorage.multiRemove(keys.filter((key) => /^widget:\d+:shown$/.test(key))).catch(() => {});
}

export async function forgetWidget(widget: number): Promise<void> {
  await AsyncStorage.multiRemove([chosenKey(widget), shownKey(widget)]).catch(() => {});
}

// What the widget shows: the list, fresh if the server answers, else as last shown
export async function load(widget: number): Promise<{ shown: Shown | null; problem: Problem | null }> {
  try {
    const shown = await widgetList(await chosenList(widget));
    await keepShown(widget, shown);
    return { shown, problem: null };
  } catch (error) {
    const problem = error instanceof Trouble ? error.problem : 'offline';
    const kept = problem === 'offline' ? await lastShown(widget) : null;
    return kept ? { shown: kept, problem: null } : { shown: null, problem };
  }
}

// tabandtick://open?list=...: the app shows that list (App.tsx), and with add, starts a task
export function openURL(list: string | null | undefined, add = false): string {
  const query = [list ? 'list=' + encodeURIComponent(list) : '', add ? 'add=1' : ''].filter(Boolean).join('&');
  return 'tabandtick://open' + (query ? '?' + query : '');
}

// "Today", "Tomorrow", "Yesterday", or "Fri 5 Dec", as Tab & Tick says it; and whether it's past
export function dueLabel(due: string, now = new Date()): { label: string; past: boolean } {
  const [y, m, d] = due.split('-').map(Number);
  const day = new Date(y, m - 1, d), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((day.getTime() - today.getTime()) / 86400000);
  if (days === -1) return { label: 'Yesterday', past: true };
  if (days === 0) return { label: 'Today', past: false };
  if (days === 1) return { label: 'Tomorrow', past: false };
  const options: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };
  if (y !== today.getFullYear()) options.year = 'numeric';
  return { label: day.toLocaleDateString(undefined, options), past: days < 0 };
}
