/**
 * Persistent store for reminders dismissed / deleted from the Reminders queue.
 * Removes clutter from the Reminders view without deleting underlying client/litigation records.
 */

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

export function dismissReminderItem(item: { origin?: string; id?: string; key?: string }): number {
  const k = getReminderStorageKey(item);
  const current = getDismissedReminderKeys();
  if (k) {
    current.add(k);
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(DISMISSED_REMINDERS_STORAGE_KEY, JSON.stringify(Array.from(current)));
      } catch {}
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
}

export function filterDismissedReminders<T extends { origin?: string; id?: string; key?: string }>(items: T[]): T[] {
  const dismissed = getDismissedReminderKeys();
  if (dismissed.size === 0) return items;
  return (items || []).filter(item => {
    const k = getReminderStorageKey(item);
    return !k || !dismissed.has(k);
  });
}
