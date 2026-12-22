/**
 * Persistent store for reminders dismissed / deleted from the Reminders queue.
 * Removes clutter from the Reminders view without deleting underlying client/litigation records.
 */

import { api } from './api';

const DISMISSED_REMINDERS_STORAGE_KEY = 'clientify_dismissed_reminders_v1';

export function getReminderStorageKey(item: { origin?: string; id?: string; key?: string }): string {
  const origin = String(item?.origin || 'other').trim();
  const id = String(item?.id || item?.key || '').trim();
  return id ? `${origin}::${id}` : '';
}

export function getDismissedReminderKeys(): Set<string> {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return new Set();
  }
  try {
    const raw = localStorage.getItem(DISMISSED_REMINDERS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String).filter(Boolean)) : new Set();
  } catch {
    return new Set();
  }
}

export async function loadDismissedReminderKeysFromDb(): Promise<Set<string>> {
  const localSet = getDismissedReminderKeys();
  if (!api.hasToken()) return localSet;
  try {
    const remote = await api.getAppData(DISMISSED_REMINDERS_STORAGE_KEY);
    if (Array.isArray(remote)) {
      const merged = new Set<string>([...localSet, ...remote.map(String).filter(Boolean)]);
      try {
        localStorage.setItem(DISMISSED_REMINDERS_STORAGE_KEY, JSON.stringify(Array.from(merged)));
      } catch {}
      return merged;
    }
  } catch {}
  return localSet;
}

export function dismissReminderItem(item: { origin?: string; id?: string; key?: string }): number {
  const k = getReminderStorageKey(item);
  const current = getDismissedReminderKeys();
  if (k) {
    current.add(k);
    const list = Array.from(current);
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(DISMISSED_REMINDERS_STORAGE_KEY, JSON.stringify(list));
      } catch {}
    }
    if (api.hasToken()) {
      api.saveAppData(DISMISSED_REMINDERS_STORAGE_KEY, list).catch(() => {});
    }
  }
  return current.size;
}

export function restoreAllDismissedReminders(): void {
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(DISMISSED_REMINDERS_STORAGE_KEY);
    } catch {}
  }
  if (api.hasToken()) {
    api.saveAppData(DISMISSED_REMINDERS_STORAGE_KEY, []).catch(() => {});
  }
}

export function filterDismissedReminders<T extends { origin?: string; id?: string; key?: string }>(
  items: T[],
  dismissedOverride?: Set<string>
): T[] {
  const dismissed = dismissedOverride || getDismissedReminderKeys();
  if (dismissed.size === 0) return items;
  return (items || []).filter(item => {
    const k = getReminderStorageKey(item);
    return !k || !dismissed.has(k);
  });
}
