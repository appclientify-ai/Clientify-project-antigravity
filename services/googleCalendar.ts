import { triggerInAppNotification } from '../components/NotificationCenter';
import { toast } from 'sonner';
import {
  CALENDAR_SCOPES,
  clearGoogleSession,
  connectGoogleWithScopes,
  getGoogleAccessToken,
  getGoogleAccountEmail,
  loadGsiScript,
  GOOGLE_TOKEN_STORAGE_KEY,
} from './googleWorkspace';

export { getGoogleAccessToken, getGoogleAccountEmail, loadGsiScript };

export interface GoogleCalendarPreferences {
  reminders1DayBefore: boolean;
  reminders3DaysBefore: boolean;
  reminders7DaysBefore: boolean;
  timeZone: string;
  autoSyncStatutory: boolean;
}

export const DEFAULT_CALENDAR_PREFS: GoogleCalendarPreferences = {
  reminders1DayBefore: true,
  reminders3DaysBefore: true,
  reminders7DaysBefore: false,
  timeZone: 'Asia/Kolkata',
  autoSyncStatutory: false
};

const PREFS_STORAGE_KEY = 'clientify_google_calendar_prefs_v1';
const TOKEN_STORAGE_KEY = GOOGLE_TOKEN_STORAGE_KEY;
const SYNCED_EVENTS_LOG_KEY = 'clientify_google_synced_event_ids_v1';

export function getCalendarPreferences(): GoogleCalendarPreferences {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (raw) return { ...DEFAULT_CALENDAR_PREFS, ...JSON.parse(raw) };
  } catch (e) {
    console.error('Failed to parse calendar preferences:', e);
  }
  return DEFAULT_CALENDAR_PREFS;
}

export function saveCalendarPreferences(prefs: Partial<GoogleCalendarPreferences>) {
  const current = getCalendarPreferences();
  const updated = { ...current, ...prefs };
  localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(updated));
  return updated;
}

export function isGoogleCalendarConnected(): boolean {
  return !!getGoogleAccessToken();
}

export function disconnectGoogleCalendar(): void {
  clearGoogleSession();
  toast.info('Google Calendar disconnected.');
}

export function getSyncedEventIds(): string[] {
  try {
    const raw = localStorage.getItem(SYNCED_EVENTS_LOG_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) {
    console.error(e);
  }
  return [];
}

export function markEventAsSynced(id: string) {
  const synced = getSyncedEventIds();
  if (!synced.includes(id)) {
    synced.push(id);
    localStorage.setItem(SYNCED_EVENTS_LOG_KEY, JSON.stringify(synced));
  }
}

// Prompt OAuth popup to acquire Access Token and fetch user email
export async function connectGoogleAccount(): Promise<string> {
  try {
    const { accessToken } = await connectGoogleWithScopes(CALENDAR_SCOPES, 'consent');
    triggerInAppNotification(
      '✅ Google Calendar Linked',
      `Connected securely to Google Calendar. Ready to schedule deadlines.`,
      'success'
    );
    return accessToken;
  } catch (err: any) {
    triggerInAppNotification('❌ Google Auth Failed', err?.message || 'Authentication denied.', 'urgent');
    throw err;
  }
}

interface CalendarEventPayload {
  summary: string;
  description: string;
  start: { date: string };
  end: { date: string };
  reminders: {
    useDefault: boolean;
    overrides: Array<{ method: string; minutes: number }>;
  };
}

function parseDateRobust(dateString: string): Date | null {
  if (!dateString) return null;
  
  // Standard parse first
  const parsed = new Date(dateString);
  if (!isNaN(parsed.getTime())) return parsed;

  // Handle DD/MM/YYYY or DD-MM-YYYY or YYYY/MM/DD
  const parts = dateString.trim().split(/[\/\-\.]/);
  if (parts.length === 3) {
    if (parts[0].length <= 2 && parts[1].length <= 2 && parts[2].length === 4) {
      const day = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10) - 1;
      const year = parseInt(parts[2], 10);
      const d = new Date(year, month, day);
      if (!isNaN(d.getTime())) return d;
    }
    if (parts[0].length === 4 && parts[1].length <= 2 && parts[2].length <= 2) {
      const year = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10) - 1;
      const day = parseInt(parts[2], 10);
      const d = new Date(year, month, day);
      if (!isNaN(d.getTime())) return d;
    }
  }

  return null;
}

function formatDateOnly(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Single Deadline Sync
export async function syncDeadlineToGoogleCalendar(
  title: string,
  body: string,
  dateString: string,
  eventId?: string
): Promise<boolean> {
  try {
    let token = getGoogleAccessToken();
    if (!token) {
      token = await connectGoogleAccount();
    }

    await createCalendarEvent(token, title, body, dateString);
    if (eventId) {
      markEventAsSynced(eventId);
    }
    return true;
  } catch (error: any) {
    console.error('Google Calendar Sync Error:', error);
    toast.error(error.message || 'Failed to sync to Google Calendar');
    return false;
  }
}

async function createCalendarEvent(
  accessToken: string,
  title: string,
  body: string,
  dateString: string
): Promise<void> {
  const formattedDate = parseDateRobust(dateString);
  if (!formattedDate) {
    throw new Error(`Invalid deadline date provided: ${dateString}`);
  }

  const prefs = getCalendarPreferences();
  const dateOnlyStr = formatDateOnly(formattedDate);

  const reminderOverrides: Array<{ method: string; minutes: number }> = [];
  if (prefs.reminders1DayBefore) {
    reminderOverrides.push({ method: 'popup', minutes: 24 * 60 });
  }
  if (prefs.reminders3DaysBefore) {
    reminderOverrides.push({ method: 'popup', minutes: 3 * 24 * 60 });
  }
  if (prefs.reminders7DaysBefore) {
    reminderOverrides.push({ method: 'popup', minutes: 7 * 24 * 60 });
  }
  if (reminderOverrides.length === 0) {
    reminderOverrides.push({ method: 'popup', minutes: 24 * 60 });
  }

  const nextDay = new Date(formattedDate);
  nextDay.setDate(nextDay.getDate() + 1);
  const endDayStr = formatDateOnly(nextDay);

  const event: CalendarEventPayload = {
    summary: `📆 Clientify Compliance: ${title}`,
    description: `${body}\n\n━━━━━━━━━━━━━━━━━━━━━━━━━━\nSynced securely from Clientify Legal Tech Vault.\nPractice Management & Compliance Hub.`,
    start: {
      date: dateOnlyStr
    },
    end: {
      date: endDayStr
    },
    reminders: {
      useDefault: false,
      overrides: reminderOverrides,
    },
  };

  const response = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(event),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    const message = errorData.error?.message || `Google Calendar API Error (${response.status})`;
    
    if (response.status === 401) {
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      throw new Error('Google OAuth session expired. Please reconnect your Google account.');
    }

    if (response.status === 403) {
      if (message.toLowerCase().includes('disabled') || message.toLowerCase().includes('has not been used')) {
        throw new Error('Google Calendar API is not enabled in your Google Cloud Console. Please enable "Google Calendar API" in Google Cloud Console.');
      }
      throw new Error(`Google Calendar Access Error: ${message}`);
    }

    throw new Error(message);
  }

  toast.success(`📅 Synced "${title}" to Google Calendar!`);
  triggerInAppNotification(
    '📅 Google Calendar Synced!',
    `Successfully added "${title}" deadline (${dateOnlyStr}) with automated alerts.`,
    'success'
  );
}

export interface DeadlineSyncItem {
  id: string;
  title: string;
  client?: string;
  category?: string;
  date: string;
}

// Batch Sync Multiple Deadlines
export async function batchSyncDeadlinesToGoogleCalendar(
  items: DeadlineSyncItem[],
  onProgress?: (current: number, total: number) => void
): Promise<{ successCount: number; failedCount: number }> {
  let token = getGoogleAccessToken();
  if (!token) {
    token = await connectGoogleAccount();
  }

  let successCount = 0;
  let failedCount = 0;
  const total = items.length;

  for (let i = 0; i < total; i++) {
    const item = items[i];
    if (onProgress) onProgress(i + 1, total);

    try {
      const body = `Compliance Item: ${item.title}\nEntity/Client: ${item.client || 'General Firm Portfolio'}\nModule Category: ${item.category || 'General Compliance'}\nDue Date: ${item.date}`;
      await createCalendarEvent(token, item.title, body, item.date);
      markEventAsSynced(item.id);
      successCount++;
    } catch (e: any) {
      console.error(`Failed to sync item ${item.title}:`, e);
      failedCount++;
      // If token expired, abort and notify
      if (e.message?.includes('expired') || e.message?.includes('OAuth')) {
        break;
      }
    }
  }

  return { successCount, failedCount };
}
