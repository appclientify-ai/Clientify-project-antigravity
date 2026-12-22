import firebaseConfig from '../firebase-applet-config.json';
import { GoogleVaultSettings, LitigationCategory } from '../types';
import { api } from './api';
import { buildIncrementalGmailDateFilter } from '../shared/gstPortalParser';

export const GOOGLE_CLIENT_ID =
  import.meta.env.VITE_GOOGLE_CLIENT_ID ||
  (firebaseConfig as any).oAuthClientId ||
  '112765895636-t3jeg1ju5rs0bbl2to80omcus0pd9bei.apps.googleusercontent.com';

export type GoogleAuthSlot = 'primary' | 'drive';

export const GOOGLE_TOKEN_STORAGE_KEY = 'clientify_google_access_token';
export const GOOGLE_TOKEN_EXPIRY_KEY = 'clientify_google_token_expires_at';
export const GOOGLE_ACCOUNT_EMAIL_KEY = 'clientify_google_account_email';
export const GOOGLE_GRANTED_SCOPES_KEY = 'clientify_google_granted_scopes';
export const GOOGLE_HAS_REFRESH_KEY = 'clientify_google_has_refresh';

export const GOOGLE_DRIVE_TOKEN_STORAGE_KEY = 'clientify_google_drive_access_token';
export const GOOGLE_DRIVE_TOKEN_EXPIRY_KEY = 'clientify_google_drive_token_expires_at';
export const GOOGLE_DRIVE_ACCOUNT_EMAIL_KEY = 'clientify_google_drive_account_email';
export const GOOGLE_DRIVE_GRANTED_SCOPES_KEY = 'clientify_google_drive_granted_scopes';
export const GOOGLE_DRIVE_HAS_REFRESH_KEY = 'clientify_google_drive_has_refresh';

export const SERVER_CLIENT_SECRET_CACHE_KEY = 'clientify_google_oauth_has_secret';
export const GOOGLE_VAULT_SETTINGS_KEY = 'clientify_google_vault_settings_v1';
export const LAST_MAIL_CHECKED_AT_KEY = 'clientify_gst_mail_last_checked_at_v1';
export const LAST_MAIL_CHECKED_EMAIL_KEY = 'clientify_gst_mail_last_checked_email_v1';

const SLOT_KEYS = {
  primary: {
    token: GOOGLE_TOKEN_STORAGE_KEY,
    expiry: GOOGLE_TOKEN_EXPIRY_KEY,
    email: GOOGLE_ACCOUNT_EMAIL_KEY,
    scopes: GOOGLE_GRANTED_SCOPES_KEY,
    hasRefresh: GOOGLE_HAS_REFRESH_KEY,
  },
  drive: {
    token: GOOGLE_DRIVE_TOKEN_STORAGE_KEY,
    expiry: GOOGLE_DRIVE_TOKEN_EXPIRY_KEY,
    email: GOOGLE_DRIVE_ACCOUNT_EMAIL_KEY,
    scopes: GOOGLE_DRIVE_GRANTED_SCOPES_KEY,
    hasRefresh: GOOGLE_DRIVE_HAS_REFRESH_KEY,
  },
} as const;

export const CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/userinfo.email',
];

export const DRIVE_VAULT_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/userinfo.email',
];

export const VAULT_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
];

export const ALL_GOOGLE_SCOPES = Array.from(new Set([...CALENDAR_SCOPES, ...VAULT_SCOPES]));

export const DEFAULT_GOOGLE_VAULT_SETTINGS: GoogleVaultSettings = {
  archiveEmail: '',
  driveEmail: '',
  driveConnectedEmail: '',
  driveFolderName: 'Clientify GST Certificates',
  noticeDriveFolderName: 'Clientify GST Notices & Orders',
  autoSaveToDrive: true,
  autoSendToGmail: false,
  sendDriveShareEmail: false,
  connectedEmail: '',
  monitoredEmail: '',
  monitorSenderFilter: 'gst.gov.in, cbic-gst.gov.in',
  monitorLookbackDays: 45,
  autoSyncReturnMails: true,
  autoSyncNewNotices: false,
  autoDownloadMailPdfs: true,
  autoBackgroundMailWatch: true,
  autoHideFiledChallans: false,
  lastMailCheckedAt: 0,
  lastMailCheckedEmail: '',
};

const autoRefreshTimers: Partial<Record<GoogleAuthSlot, number>> = {};
const inflightSlotRefreshes: Partial<Record<GoogleAuthSlot, Promise<string | null>>> = {};
let inflightHydrationPromise: Promise<void> | null = null;

function notifyGoogleSessionChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('clientify_google_session_changed'));
  }
}

export function hasServerRefreshToken(slot: GoogleAuthSlot = 'primary'): boolean {
  return localStorage.getItem(SLOT_KEYS[slot].hasRefresh) === '1';
}

function scheduleSlotAutoRefresh(slot: GoogleAuthSlot, expiresAt: number): void {
  if (typeof window === 'undefined' || !hasServerRefreshToken(slot)) return;
  if (autoRefreshTimers[slot]) {
    window.clearTimeout(autoRefreshTimers[slot]);
  }
  const delay = Math.max(15_000, Math.min(expiresAt - Date.now() - 240_000, 55 * 60_000));
  autoRefreshTimers[slot] = window.setTimeout(() => {
    refreshSlotFromServer(slot, true).catch(() => {});
  }, delay);
}

function persistSlotSession(
  slot: GoogleAuthSlot,
  payload: {
    accessToken: string;
    expiresAt: number;
    email?: string | null;
    scopes?: string[];
    hasRefreshToken?: boolean;
  }
): void {
  const keys = SLOT_KEYS[slot];
  sessionStorage.setItem(keys.token, payload.accessToken);
  localStorage.setItem(keys.token, payload.accessToken);
  localStorage.setItem(keys.expiry, String(payload.expiresAt));
  if (Array.isArray(payload.scopes)) {
    localStorage.setItem(keys.scopes, JSON.stringify(payload.scopes));
  }
  if (payload.email) {
    localStorage.setItem(keys.email, payload.email);
  }
  if (payload.hasRefreshToken !== undefined) {
    if (payload.hasRefreshToken) {
      localStorage.setItem(keys.hasRefresh, '1');
    } else {
      localStorage.removeItem(keys.hasRefresh);
    }
  }
  if (payload.hasRefreshToken || hasServerRefreshToken(slot)) {
    scheduleSlotAutoRefresh(slot, payload.expiresAt);
  }
  notifyGoogleSessionChanged();
}

function clearExpiredSlotToken(slot: GoogleAuthSlot): void {
  const keys = SLOT_KEYS[slot];
  sessionStorage.removeItem(keys.token);
  localStorage.removeItem(keys.token);
  localStorage.removeItem(keys.expiry);
  localStorage.removeItem(keys.scopes);
}

function getSlotAccessToken(slot: GoogleAuthSlot): string | null {
  const keys = SLOT_KEYS[slot];
  const token = sessionStorage.getItem(keys.token) || localStorage.getItem(keys.token);
  if (!token) {
    if (hasServerRefreshToken(slot) && api.hasToken()) {
      void refreshSlotFromServer(slot, false);
    }
    return null;
  }
  const expRaw = localStorage.getItem(keys.expiry);
  if (expRaw) {
    const exp = Number(expRaw);
    if (Number.isFinite(exp) && Date.now() > exp - 30_000) {
      clearExpiredSlotToken(slot);
      if (hasServerRefreshToken(slot) && api.hasToken()) {
        void refreshSlotFromServer(slot, true);
      }
      return null;
    }
  }
  return token;
}

function getSlotAccountEmail(slot: GoogleAuthSlot): string | null {
  return localStorage.getItem(SLOT_KEYS[slot].email);
}

function getSlotGrantedScopes(slot: GoogleAuthSlot): string[] {
  try {
    const raw = localStorage.getItem(SLOT_KEYS[slot].scopes);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function hasSlotScope(slot: GoogleAuthSlot, scopeSubstr: string): boolean {
  const token = getSlotAccessToken(slot);
  if (!token) return false;
  return getSlotGrantedScopes(slot).some(s => s.includes(scopeSubstr));
}

function clearSlotSession(slot: GoogleAuthSlot): void {
  clearExpiredSlotToken(slot);
  localStorage.removeItem(SLOT_KEYS[slot].email);
  localStorage.removeItem(SLOT_KEYS[slot].hasRefresh);
  if (typeof window !== 'undefined' && autoRefreshTimers[slot]) {
    window.clearTimeout(autoRefreshTimers[slot]);
    delete autoRefreshTimers[slot];
  }
  if (api.hasToken()) {
    api.disconnectGoogleOAuth(slot).catch(() => {});
  }
  notifyGoogleSessionChanged();
}

export async function refreshSlotFromServer(
  slot: GoogleAuthSlot,
  force = false
): Promise<string | null> {
  if (!api.hasToken()) return null;
  if (inflightSlotRefreshes[slot]) {
    return inflightSlotRefreshes[slot]!;
  }
  const task = (async () => {
    try {
      const res = await api.refreshGoogleOAuth(slot, force);
      if (typeof res?.hasClientSecret === 'boolean') {
        localStorage.setItem(SERVER_CLIENT_SECRET_CACHE_KEY, res.hasClientSecret ? '1' : '0');
      }
      if (res?.ok && res?.accessToken) {
        persistSlotSession(slot, {
          accessToken: res.accessToken,
          expiresAt: Number(res.expiresAt) || Date.now() + 3500_000,
          email: res.email || undefined,
          scopes: Array.isArray(res.scopes) ? res.scopes : undefined,
          hasRefreshToken: Boolean(res.hasRefreshToken),
        });
        return String(res.accessToken);
      }
      if (res?.needsReauth) {
        localStorage.removeItem(SLOT_KEYS[slot].hasRefresh);
        clearExpiredSlotToken(slot);
        notifyGoogleSessionChanged();
      }
      return null;
    } catch {
      return null;
    } finally {
      delete inflightSlotRefreshes[slot];
    }
  })();
  inflightSlotRefreshes[slot] = task;
  return task;
}

export async function ensureFreshGoogleSlot(slot: GoogleAuthSlot = 'primary'): Promise<string | null> {
  const current = getSlotAccessToken(slot);
  if (current) return current;
  return refreshSlotFromServer(slot, true);
}

export async function hydrateGoogleSessionsFromServer(force = false): Promise<void> {
  if (!api.hasToken()) return;
  if (!force && inflightHydrationPromise) {
    return inflightHydrationPromise;
  }
  inflightHydrationPromise = (async () => {
    try {
      const res = await api.refreshGoogleOAuth('all', force);
      if (typeof res?.hasClientSecret === 'boolean') {
        localStorage.setItem(SERVER_CLIENT_SECRET_CACHE_KEY, res.hasClientSecret ? '1' : '0');
      }
      for (const slot of ['primary', 'drive'] as const) {
        const entry = res?.[slot];
        if (entry?.ok && entry?.accessToken) {
          persistSlotSession(slot, {
            accessToken: entry.accessToken,
            expiresAt: Number(entry.expiresAt) || Date.now() + 3500_000,
            email: entry.email || undefined,
            scopes: Array.isArray(entry.scopes) ? entry.scopes : undefined,
            hasRefreshToken: Boolean(entry.hasRefreshToken),
          });
        } else if (entry?.needsReauth) {
          localStorage.removeItem(SLOT_KEYS[slot].hasRefresh);
          clearExpiredSlotToken(slot);
        }
      }
      notifyGoogleSessionChanged();
    } catch {
      // Offline or older backend fallback: ignore silently
    } finally {
      inflightHydrationPromise = null;
    }
  })();
  return inflightHydrationPromise;
}

export async function getGoogleOAuthServerStatus() {
  if (!api.hasToken()) return null;
  try {
    const status = await api.getGoogleOAuthStatus();
    if (typeof status?.hasClientSecret === 'boolean') {
      localStorage.setItem(SERVER_CLIENT_SECRET_CACHE_KEY, status.hasClientSecret ? '1' : '0');
    }
    if (status?.primary?.hasRefreshToken) {
      localStorage.setItem(SLOT_KEYS.primary.hasRefresh, '1');
    }
    if (status?.drive?.hasRefreshToken) {
      localStorage.setItem(SLOT_KEYS.drive.hasRefresh, '1');
    }
    return status;
  } catch {
    return null;
  }
}

export async function saveGoogleOAuthClientSecret(clientSecret: string) {
  const res = await api.saveGoogleOAuthClientConfig(clientSecret);
  if (res?.hasClientSecret) {
    localStorage.setItem(SERVER_CLIENT_SECRET_CACHE_KEY, '1');
  }
  return res;
}

export function clearExpiredGoogleToken(): void {
  clearExpiredSlotToken('primary');
}

export function getGoogleAccessToken(): string | null {
  return getSlotAccessToken('primary');
}

export function getGoogleAccountEmail(): string | null {
  return getSlotAccountEmail('primary');
}

export function getGrantedGoogleScopes(): string[] {
  return getSlotGrantedScopes('primary');
}

export function hasGoogleScope(scopeSubstr: string): boolean {
  return hasSlotScope('primary', scopeSubstr);
}

export function clearGoogleSession(): void {
  clearSlotSession('primary');
}

export function clearGoogleDriveSession(): void {
  clearSlotSession('drive');
}

function readConfiguredDriveEmailLocal(): string {
  try {
    const raw = localStorage.getItem(GOOGLE_VAULT_SETTINGS_KEY);
    if (!raw) return '';
    return String(JSON.parse(raw)?.driveEmail || '').trim().toLowerCase();
  } catch {
    return '';
  }
}

function shouldIsolateDriveFromPrimary(): boolean {
  const configuredDrive = readConfiguredDriveEmailLocal();
  if (!configuredDrive) return false;
  const primaryEmail = (getSlotAccountEmail('primary') || '').trim().toLowerCase();
  return configuredDrive !== primaryEmail;
}

export function getGoogleDriveAccountEmail(): string | null {
  const dedicated = getSlotAccountEmail('drive');
  if (dedicated) return dedicated;
  if (shouldIsolateDriveFromPrimary()) return null;
  return getSlotAccountEmail('primary');
}

export function getGoogleDriveAccessToken(): string | null {
  const dedicated = getSlotAccessToken('drive');
  if (dedicated) return dedicated;
  if (shouldIsolateDriveFromPrimary()) return null;
  return getSlotAccessToken('primary');
}

export function hasGoogleDriveScope(scopeSubstr = 'drive.file'): boolean {
  if (getSlotAccessToken('drive')) {
    return hasSlotScope('drive', scopeSubstr);
  }
  if (shouldIsolateDriveFromPrimary()) return false;
  return hasSlotScope('primary', scopeSubstr);
}

function getDriveAuthSource(): { token: string | null; slot: GoogleAuthSlot } {
  const dedicated = getSlotAccessToken('drive');
  if (dedicated) return { token: dedicated, slot: 'drive' };
  if (shouldIsolateDriveFromPrimary()) return { token: null, slot: 'drive' };
  return { token: getSlotAccessToken('primary'), slot: 'primary' };
}

function getGmailSendAuthSource(): { token: string | null; slot: GoogleAuthSlot } {
  const settings = getGoogleVaultSettingsLocal();
  const targetArchive = (settings.archiveEmail || settings.driveEmail || '').trim().toLowerCase();
  const driveEmail = (getSlotAccountEmail('drive') || '').trim().toLowerCase();
  const primaryEmail = (getSlotAccountEmail('primary') || '').trim().toLowerCase();

  if (targetArchive && driveEmail && targetArchive === driveEmail && hasSlotScope('drive', 'gmail.send')) {
    return { token: getSlotAccessToken('drive'), slot: 'drive' };
  }
  if (targetArchive && primaryEmail && targetArchive === primaryEmail && hasSlotScope('primary', 'gmail.send')) {
    return { token: getSlotAccessToken('primary'), slot: 'primary' };
  }
  if (hasSlotScope('drive', 'gmail.send')) {
    return { token: getSlotAccessToken('drive'), slot: 'drive' };
  }
  if (hasSlotScope('primary', 'gmail.send')) {
    return { token: getSlotAccessToken('primary'), slot: 'primary' };
  }
  return { token: null, slot: targetArchive && targetArchive === readConfiguredDriveEmailLocal() ? 'drive' : 'primary' };
}

export function loadGsiScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if ((window as any).google?.accounts?.oauth2) {
      resolve();
      return;
    }
    const existing = document.getElementById('google-gsi-script');
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('Failed to load Google Identity Services SDK.')));
      return;
    }
    const script = document.createElement('script');
    script.id = 'google-gsi-script';
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load Google Identity Services SDK.'));
    document.head.appendChild(script);
  });
}

async function connectGoogleOfflineViaBackend(
  scopes: string[],
  loginHint: string | undefined,
  targetSlot: GoogleAuthSlot
): Promise<{ accessToken: string; email: string | null; scopes: string[]; hasRefreshToken: boolean }> {
  const popupWidth = 520;
  const popupHeight = 680;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - popupWidth) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - popupHeight) / 2));
  const popup = window.open(
    'about:blank',
    'clientify_google_offline_oauth',
    `width=${popupWidth},height=${popupHeight},left=${left},top=${top},resizable=yes,scrollbars=yes`
  );

  if (!popup) {
    throw new Error('Google login popup was blocked by browser. Please allow popups for this site and retry.');
  }

  try {
    popup.document.write(
      '<html><body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;color:#334155;"><p>Connecting securely to Google OAuth...</p></body></html>'
    );
  } catch {
    // ignore cross-document write failure
  }

  let authUrl = '';
  try {
    const started = await api.startGoogleOAuth({
      slot: targetSlot,
      scopes,
      loginHint,
      frontendOrigin: window.location.origin,
    });
    authUrl = started.authUrl;
  } catch (err: any) {
    try {
      popup.close();
    } catch {
      // ignore
    }
    throw err;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let pollClosedTimer: number | undefined;
    let timeoutId: number | undefined;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      if (pollClosedTimer) window.clearInterval(pollClosedTimer);
      if (timeoutId) window.clearTimeout(timeoutId);
    };

    const finishResolve = (val: {
      accessToken: string;
      email: string | null;
      scopes: string[];
      hasRefreshToken: boolean;
    }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onMessage = (event: MessageEvent) => {
      const data = event?.data;
      if (!data || data.type !== 'clientify_google_oauth_result') return;
      if (data.slot && data.slot !== targetSlot) return;
      if (!data.ok) {
        finishReject(new Error(data.error || 'Google authentication failed or was cancelled.'));
        return;
      }
      const accessToken = String(data.accessToken || '');
      if (!accessToken) {
        finishReject(new Error('No access token returned from server OAuth callback.'));
        return;
      }
      const expiresAt = Number(data.expiresAt) || Date.now() + 3500_000;
      const grantedScopes = Array.isArray(data.scopes) && data.scopes.length > 0 ? data.scopes : scopes;
      const email = data.email ? String(data.email) : getSlotAccountEmail(targetSlot);
      const hasRefreshToken = Boolean(data.hasRefreshToken);

      persistSlotSession(targetSlot, {
        accessToken,
        expiresAt,
        email,
        scopes: grantedScopes,
        hasRefreshToken,
      });

      finishResolve({ accessToken, email, scopes: grantedScopes, hasRefreshToken });
    };

    window.addEventListener('message', onMessage);

    timeoutId = window.setTimeout(() => {
      finishReject(new Error('Google Sign-In popup timed out before completion.'));
    }, 180_000);

    pollClosedTimer = window.setInterval(() => {
      try {
        if (popup.closed) {
          // Wait briefly in case postMessage arrived just before popup closed
          window.setTimeout(() => {
            if (!settled) {
              finishReject(new Error('Google Sign-In window was closed before completing authorization.'));
            }
          }, 450);
        }
      } catch {
        // COOP or cross-origin edge
      }
    }, 500);

    popup.location.href = authUrl;
  });
}

export async function connectGoogleWithScopes(
  scopes: string[] = ALL_GOOGLE_SCOPES,
  promptMode: 'consent' | 'select_account' | '' = 'consent',
  loginHint?: string,
  targetSlot: GoogleAuthSlot = 'primary'
): Promise<{ accessToken: string; email: string | null; scopes: string[] }> {
  const cachedHasSecret = localStorage.getItem(SERVER_CLIENT_SECRET_CACHE_KEY);
  if (api.hasToken() && cachedHasSecret !== '0') {
    try {
      const offlineRes = await connectGoogleOfflineViaBackend(scopes, loginHint, targetSlot);
      return {
        accessToken: offlineRes.accessToken,
        email: offlineRes.email,
        scopes: offlineRes.scopes,
      };
    } catch (offlineErr: any) {
      const msg = String(offlineErr?.message || '');
      const isMissingSecret = /Client Secret is not configured/i.test(msg);
      if (isMissingSecret) {
        localStorage.setItem(SERVER_CLIENT_SECRET_CACHE_KEY, '0');
        // Fall through cleanly to browser GIS popup when server secret is unavailable
      } else if (/Connection Failed|404|Endpoint not found/i.test(msg)) {
        // Older backend deployment fallback
      } else {
        throw offlineErr;
      }
    }
  }

  await loadGsiScript();

  if (!(window as any).google?.accounts?.oauth2) {
    throw new Error('Google Identity Services script failed to initialize.');
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(
        new Error(
          `Google Sign-In popup timed out or stayed open in background. If Google showed "Error 400: origin_mismatch", register "${window.location.origin}" in Google Cloud Console Authorized JavaScript origins.`
        )
      );
    }, 90_000);

    const finishResolve = (val: { accessToken: string; email: string | null; scopes: string[] }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      resolve(val);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      reject(err);
    };

    const oauth2 = (window as any).google.accounts.oauth2;
    const tokenClient = oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: scopes.join(' '),
      ...(loginHint ? { hint: loginHint } : {}),
      error_callback: (err: any) => {
        const errType = String(err?.type || err?.error || '');
        if (errType === 'popup_failed_to_open') {
          finishReject(new Error('Google login popup was blocked by browser. Please allow popups for this site and retry.'));
          return;
        }
        if (errType === 'popup_closed') {
          finishReject(
            new Error(
              `Google login popup closed before completion. If Google showed "Error 400: origin_mismatch", add "${window.location.origin}" under Authorized JavaScript origins in Google Cloud Console (or use the 24x7 Apps Script setup below without OAuth).`
            )
          );
          return;
        }
        finishReject(new Error(err?.message || errType || 'Google authentication failed.'));
      },
      callback: async (response: any) => {
        if (response?.error) {
          finishReject(new Error(response.error_description || response.error || 'Google authentication was cancelled.'));
          return;
        }
        if (!response?.access_token) {
          finishReject(new Error('No access token received from Google.'));
          return;
        }

        const accessToken: string = response.access_token;
        const expiresInSec = Number(response.expires_in) || 3500;
        const grantedScopes = typeof response.scope === 'string'
          ? response.scope.split(/\s+/).filter(Boolean)
          : scopes;

        let email: string | null = getSlotAccountEmail(targetSlot);
        try {
          const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (userRes.ok) {
            const userData = await userRes.json();
            if (userData?.email) {
              email = userData.email;
            }
          }
        } catch {
          // Non-fatal if userinfo fails
        }

        persistSlotSession(targetSlot, {
          accessToken,
          expiresAt: Date.now() + expiresInSec * 1000,
          email,
          scopes: grantedScopes,
        });

        finishResolve({ accessToken, email, scopes: grantedScopes });
      },
    });

    try {
      tokenClient.requestAccessToken({
        prompt: promptMode,
        ...(loginHint ? { login_hint: loginHint } : {}),
      });
    } catch (reqErr: any) {
      finishReject(new Error(reqErr?.message || 'Failed to launch Google Sign-In popup.'));
    }
  });
}

export async function connectGoogleDriveAccount(
  preferredEmail?: string
): Promise<{ accessToken: string; email: string | null; scopes: string[] }> {
  const hint = preferredEmail || getGoogleVaultSettingsLocal().driveEmail || undefined;
  return connectGoogleWithScopes(DRIVE_VAULT_SCOPES, 'consent', hint, 'drive');
}

export function getLastMailCheckedCursorLocal(): { timestamp: number; email: string } {
  try {
    const rawTs = Number(localStorage.getItem(LAST_MAIL_CHECKED_AT_KEY) || 0);
    const rawEmail = String(localStorage.getItem(LAST_MAIL_CHECKED_EMAIL_KEY) || '').trim().toLowerCase();
    if (Number.isFinite(rawTs) && rawTs > 0) {
      return { timestamp: rawTs, email: rawEmail };
    }
    const rawSettings = localStorage.getItem(GOOGLE_VAULT_SETTINGS_KEY);
    if (rawSettings) {
      const parsed = JSON.parse(rawSettings);
      const ts = Number(parsed?.lastMailCheckedAt || 0);
      const email = String(parsed?.lastMailCheckedEmail || parsed?.monitoredEmail || parsed?.connectedEmail || '')
        .trim()
        .toLowerCase();
      if (Number.isFinite(ts) && ts > 0) return { timestamp: ts, email };
    }
  } catch {
    // ignore storage errors
  }
  return { timestamp: 0, email: '' };
}

export async function saveLastMailCheckedCursor(
  timestampMs: number,
  email = '',
  syncRemote = true
): Promise<void> {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return;
  const cleanEmail = String(email || getSlotAccountEmail('primary') || '').trim().toLowerCase();
  const prev = getLastMailCheckedCursorLocal();
  const sameMail = !prev.email || !cleanEmail || prev.email === cleanEmail;
  const nextTs = sameMail ? Math.max(prev.timestamp || 0, Math.floor(timestampMs)) : Math.floor(timestampMs);

  try {
    localStorage.setItem(LAST_MAIL_CHECKED_AT_KEY, String(nextTs));
    if (cleanEmail) localStorage.setItem(LAST_MAIL_CHECKED_EMAIL_KEY, cleanEmail);
    const currentSettings = getGoogleVaultSettingsLocal();
    const updatedSettings: GoogleVaultSettings = {
      ...currentSettings,
      lastMailCheckedAt: nextTs,
      lastMailCheckedEmail: cleanEmail || currentSettings.lastMailCheckedEmail || '',
    };
    localStorage.setItem(GOOGLE_VAULT_SETTINGS_KEY, JSON.stringify(updatedSettings));
    if (syncRemote && api.hasToken() && (!sameMail || nextTs > (prev.timestamp || 0))) {
      await api.saveAppData(GOOGLE_VAULT_SETTINGS_KEY, updatedSettings);
    }
  } catch {
    // keep local cursor even if remote save fails transiently
  }
}

export async function resetLastMailCheckedCursor(): Promise<void> {
  try {
    localStorage.removeItem(LAST_MAIL_CHECKED_AT_KEY);
    localStorage.removeItem(LAST_MAIL_CHECKED_EMAIL_KEY);
    await saveGoogleVaultSettings({ lastMailCheckedAt: 0, lastMailCheckedEmail: '' });
  } catch {
    // ignore
  }
}

export function getGoogleVaultSettingsLocal(): GoogleVaultSettings {
  try {
    const raw = localStorage.getItem(GOOGLE_VAULT_SETTINGS_KEY);
    const primaryEmail = getSlotAccountEmail('primary') || '';
    const driveSlotEmail = getSlotAccountEmail('drive') || '';
    const rawCursorTs = Number(localStorage.getItem(LAST_MAIL_CHECKED_AT_KEY) || 0);
    const rawCursorEmail = String(localStorage.getItem(LAST_MAIL_CHECKED_EMAIL_KEY) || '').trim().toLowerCase();
    if (raw) {
      const parsed = JSON.parse(raw);
      const settingsTs = Number(parsed.lastMailCheckedAt || 0);
      const effectiveTs = Math.max(
        Number.isFinite(rawCursorTs) ? rawCursorTs : 0,
        Number.isFinite(settingsTs) ? settingsTs : 0
      );
      return {
        ...DEFAULT_GOOGLE_VAULT_SETTINGS,
        ...parsed,
        driveEmail: parsed.driveEmail || driveSlotEmail || '',
        driveConnectedEmail: driveSlotEmail || parsed.driveConnectedEmail || '',
        archiveEmail: parsed.archiveEmail || parsed.driveEmail || driveSlotEmail || primaryEmail,
        connectedEmail: primaryEmail || parsed.connectedEmail || '',
        monitoredEmail: parsed.monitoredEmail || primaryEmail || '',
        lastMailCheckedAt: effectiveTs,
        lastMailCheckedEmail: rawCursorEmail || parsed.lastMailCheckedEmail || '',
      };
    }
    return {
      ...DEFAULT_GOOGLE_VAULT_SETTINGS,
      driveEmail: driveSlotEmail,
      driveConnectedEmail: driveSlotEmail,
      archiveEmail: driveSlotEmail || primaryEmail,
      connectedEmail: primaryEmail,
      monitoredEmail: primaryEmail,
      lastMailCheckedAt: Number.isFinite(rawCursorTs) ? rawCursorTs : 0,
      lastMailCheckedEmail: rawCursorEmail,
    };
  } catch {
    return { ...DEFAULT_GOOGLE_VAULT_SETTINGS };
  }
}

export async function loadGoogleVaultSettings(): Promise<GoogleVaultSettings> {
  const local = getGoogleVaultSettingsLocal();
  try {
    const remote = await api.getAppData(GOOGLE_VAULT_SETTINGS_KEY);
    if (remote && typeof remote === 'object') {
      const primaryEmail = getSlotAccountEmail('primary') || '';
      const driveSlotEmail = getSlotAccountEmail('drive') || '';
      const activeCursorEmail = (primaryEmail || remote.monitoredEmail || local.lastMailCheckedEmail || '').trim().toLowerCase();
      const localCursorTs = Number(local.lastMailCheckedAt || 0);
      const remoteCursorTs = Number(remote.lastMailCheckedAt || 0);
      const localMatches = !local.lastMailCheckedEmail || !activeCursorEmail || local.lastMailCheckedEmail.toLowerCase() === activeCursorEmail;
      const remoteMatches = !remote.lastMailCheckedEmail || !activeCursorEmail || String(remote.lastMailCheckedEmail).toLowerCase() === activeCursorEmail;
      const mergedCursorTs = Math.max(
        localMatches && Number.isFinite(localCursorTs) ? localCursorTs : 0,
        remoteMatches && Number.isFinite(remoteCursorTs) ? remoteCursorTs : 0
      );
      const merged: GoogleVaultSettings = {
        ...DEFAULT_GOOGLE_VAULT_SETTINGS,
        ...remote,
        driveEmail: remote.driveEmail || driveSlotEmail || '',
        driveConnectedEmail: driveSlotEmail || remote.driveConnectedEmail || '',
        connectedEmail: primaryEmail || remote.connectedEmail || '',
        archiveEmail: remote.archiveEmail || remote.driveEmail || driveSlotEmail || primaryEmail || '',
        monitoredEmail: remote.monitoredEmail || primaryEmail || '',
        lastMailCheckedAt: mergedCursorTs,
        lastMailCheckedEmail: activeCursorEmail || remote.lastMailCheckedEmail || local.lastMailCheckedEmail || '',
      };
      if (mergedCursorTs > 0) {
        localStorage.setItem(LAST_MAIL_CHECKED_AT_KEY, String(mergedCursorTs));
        if (merged.lastMailCheckedEmail) {
          localStorage.setItem(LAST_MAIL_CHECKED_EMAIL_KEY, merged.lastMailCheckedEmail);
        }
      }
      localStorage.setItem(GOOGLE_VAULT_SETTINGS_KEY, JSON.stringify(merged));
      return merged;
    }
  } catch {
    // Offline/unauthenticated fallback uses localStorage
  }
  return local;
}

export async function saveGoogleVaultSettings(patch: Partial<GoogleVaultSettings>): Promise<GoogleVaultSettings> {
  const current = getGoogleVaultSettingsLocal();
  const updated: GoogleVaultSettings = {
    ...current,
    ...patch,
    connectedEmail:
      patch.connectedEmail !== undefined
        ? patch.connectedEmail
        : getSlotAccountEmail('primary') || current.connectedEmail || '',
    driveConnectedEmail:
      patch.driveConnectedEmail !== undefined
        ? patch.driveConnectedEmail
        : getSlotAccountEmail('drive') || current.driveConnectedEmail || '',
  };
  localStorage.setItem(GOOGLE_VAULT_SETTINGS_KEY, JSON.stringify(updated));
  try {
    await api.saveAppData(GOOGLE_VAULT_SETTINGS_KEY, updated);
  } catch {
    // Keep local setting even if backend save is transiently unreachable
  }
  return updated;
}

export function dataUrlToBlob(dataUrl: string): Blob {
  if (!dataUrl.startsWith('data:')) {
    return new Blob([dataUrl], { type: 'application/pdf' });
  }
  const [header, base64 = ''] = dataUrl.split(';base64,');
  const mime = header.replace('data:', '') || 'application/pdf';
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to convert file blob to Data URL.'));
    reader.readAsDataURL(blob);
  });
}

async function ensureAuthorizedToken(requiredScope: string): Promise<string> {
  await ensureFreshGoogleSlot('primary');
  const token = getGoogleAccessToken();
  if (token && hasGoogleScope(requiredScope)) {
    return token;
  }
  const settings = getGoogleVaultSettingsLocal();
  const auth = await connectGoogleWithScopes(ALL_GOOGLE_SCOPES, 'consent', settings.monitoredEmail || undefined, 'primary');
  return auth.accessToken;
}

async function ensureAuthorizedDriveToken(
  requiredScope = 'drive.file'
): Promise<{ accessToken: string; slot: GoogleAuthSlot }> {
  const initialSource = getDriveAuthSource();
  await ensureFreshGoogleSlot(initialSource.slot);
  const { token, slot } = getDriveAuthSource();
  if (token && hasGoogleDriveScope(requiredScope)) {
    return { accessToken: token, slot };
  }
  const settings = getGoogleVaultSettingsLocal();
  if (settings.driveEmail || getSlotAccountEmail('primary')) {
    const auth = await connectGoogleDriveAccount(settings.driveEmail || undefined);
    return { accessToken: auth.accessToken, slot: 'drive' };
  }
  const auth = await connectGoogleWithScopes(ALL_GOOGLE_SCOPES, 'consent', undefined, 'primary');
  return { accessToken: auth.accessToken, slot: 'primary' };
}

async function ensureAuthorizedGmailSendToken(): Promise<{ accessToken: string; slot: GoogleAuthSlot }> {
  const initialSource = getGmailSendAuthSource();
  await ensureFreshGoogleSlot(initialSource.slot);
  const { token, slot } = getGmailSendAuthSource();
  if (token) {
    return { accessToken: token, slot };
  }
  if (slot === 'drive') {
    const auth = await connectGoogleDriveAccount(getGoogleVaultSettingsLocal().driveEmail || undefined);
    return { accessToken: auth.accessToken, slot: 'drive' };
  }
  const auth = await connectGoogleWithScopes(ALL_GOOGLE_SCOPES, 'consent', getGoogleVaultSettingsLocal().monitoredEmail || undefined, 'primary');
  return { accessToken: auth.accessToken, slot: 'primary' };
}

function handleGoogleApiError(
  status: number,
  body: any,
  serviceLabel: string,
  slot: GoogleAuthSlot = 'primary'
): never {
  const msg = body?.error?.message || `${serviceLabel} error (${status})`;
  if (status === 401) {
    clearExpiredSlotToken(slot);
    throw new Error(
      slot === 'drive'
        ? 'Google Drive OAuth session expired. Please reconnect your Drive Account in Settings.'
        : 'Google OAuth session expired. Please reconnect your Gmail in Settings.'
    );
  }
  if (status === 403 && (/not enabled|has not been used|disabled/i.test(msg))) {
    throw new Error(
      `${serviceLabel} is not enabled in Google Cloud Console for project OAuth client. Enable it or turn off ${serviceLabel} sync in Settings.`
    );
  }
  throw new Error(msg);
}

async function ensureDriveFolder(
  accessToken: string,
  folderName: string,
  slot: GoogleAuthSlot = 'drive'
): Promise<string> {
  const safeName = (folderName || 'Clientify GST Certificates').replace(/'/g, "\\'");
  const q = `mimeType='application/vnd.google-apps.folder' and name='${safeName}' and trashed=false`;
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!searchRes.ok) {
    const err = await searchRes.json().catch(() => ({}));
    handleGoogleApiError(searchRes.status, err, 'Google Drive API', slot);
  }
  const searchData = await searchRes.json();
  if (Array.isArray(searchData.files) && searchData.files.length > 0) {
    return searchData.files[0].id;
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: folderName || 'Clientify GST Certificates',
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (!createRes.ok) {
    const err = await createRes.json().catch(() => ({}));
    handleGoogleApiError(createRes.status, err, 'Google Drive API', slot);
  }
  const created = await createRes.json();
  return created.id;
}

export async function uploadCertificateToDrive(params: {
  blob: Blob;
  fileName: string;
  folderName?: string;
  gstin?: string;
  clientName?: string;
  description?: string;
}): Promise<{ fileId: string; webViewLink: string }> {
  const { accessToken, slot } = await ensureAuthorizedDriveToken('drive.file');
  const folderId = await ensureDriveFolder(accessToken, params.folderName || 'Clientify GST Certificates', slot);

  const metadata = {
    name: params.fileName,
    parents: [folderId],
    description:
      params.description ||
      `Form GST REG-06 Certificate for ${params.clientName || 'Client'} (${params.gstin || 'No GSTIN'})`,
  };

  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', params.blob, params.fileName);

  const uploadRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,webContentLink',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      body: form,
    }
  );
  if (!uploadRes.ok) {
    const err = await uploadRes.json().catch(() => ({}));
    handleGoogleApiError(uploadRes.status, err, 'Google Drive API', slot);
  }
  const data = await uploadRes.json();
  return {
    fileId: data.id,
    webViewLink: data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`,
  };
}

async function fetchDriveBlobAsDataUrl(fileId: string, accessToken: string, slot: GoogleAuthSlot): Promise<string> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    handleGoogleApiError(res.status, err, 'Google Drive API', slot);
  }
  const blob = await res.blob();
  return blobToDataUrl(blob);
}

export async function downloadCertificateFromDrive(fileId: string): Promise<string> {
  const { accessToken, slot } = await ensureAuthorizedDriveToken('drive.file');
  try {
    return await fetchDriveBlobAsDataUrl(fileId, accessToken, slot);
  } catch (primaryErr) {
    // Fallback cleanly if file was originally archived under the primary/Apps-Script Drive account
    const fallbackPrimaryToken = getSlotAccessToken('primary');
    if (slot === 'drive' && fallbackPrimaryToken && hasSlotScope('primary', 'drive.file')) {
      try {
        return await fetchDriveBlobAsDataUrl(fileId, fallbackPrimaryToken, 'primary');
      } catch {
        // Rethrow original Drive error if neither account owns the file
      }
    }
    throw primaryErr;
  }
}

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  const chunkSize = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunkSize)));
  }
  return window.btoa(bin);
}

function blobToRawBase64(blob: Blob): Promise<string> {
  return blobToDataUrl(blob).then(url => (url.includes('base64,') ? url.split('base64,')[1] : url));
}

export async function sendCertificateEmailViaGmail(params: {
  toEmail: string;
  subject: string;
  bodyText: string;
  fileName: string;
  blob: Blob;
}): Promise<{ messageId: string; gmailUrl: string }> {
  const { accessToken, slot } = await ensureAuthorizedGmailSendToken();
  const rawPdfBase64 = await blobToRawBase64(params.blob);
  const wrappedPdfBase64 = (rawPdfBase64.match(/.{1,76}/g) || []).join('\r\n');
  const boundary = `clientify_boundary_${Date.now()}`;
  const encodedSubject = `=?UTF-8?B?${encodeBase64Utf8(params.subject)}?=`;
  const safeFileName = params.fileName.replace(/["\r\n]/g, '_');

  const mimeMessage = [
    `To: ${params.toEmail}`,
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit',
    '',
    params.bodyText,
    '',
    `--${boundary}`,
    `Content-Type: ${params.blob.type || 'application/pdf'}; name="${safeFileName}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${safeFileName}"`,
    '',
    wrappedPdfBase64,
    '',
    `--${boundary}--`,
  ].join('\r\n');

  const rawUrlSafe = encodeBase64Utf8(mimeMessage)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  const sendRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw: rawUrlSafe }),
  });

  if (!sendRes.ok) {
    const err = await sendRes.json().catch(() => ({}));
    handleGoogleApiError(sendRes.status, err, 'Gmail API', slot);
  }

  const data = await sendRes.json();
  return {
    messageId: data.id,
    gmailUrl: `https://mail.google.com/mail/u/0/#sent/${data.id}`,
  };
}

export async function deleteFileFromDrive(
  fileId?: string,
  options?: { interactive?: boolean }
): Promise<{ deleted: boolean; warning?: string }> {
  if (!fileId) return { deleted: false };
  try {
    const initialSource = getDriveAuthSource();
    await ensureFreshGoogleSlot(initialSource.slot);
    let { token: accessToken } = getDriveAuthSource();
    if (!accessToken || !hasGoogleDriveScope('drive.file')) {
      if (options?.interactive) {
        const auth = await ensureAuthorizedDriveToken('drive.file');
        accessToken = auth.accessToken;
      } else {
        return {
          deleted: false,
          warning: 'Old Notice file in Google Drive was skipped because Drive is disconnected.',
        };
      }
    }

    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    // 204 = deleted, 404 = already absent
    if (res.ok || res.status === 404) {
      return { deleted: true };
    }
    const err = await res.json().catch(() => ({}));
    return {
      deleted: false,
      warning: `Could not delete old Notice Drive file: ${err?.error?.message || res.status}`,
    };
  } catch (err: any) {
    return {
      deleted: false,
      warning: `Could not delete old Notice Drive file: ${err?.message || 'Delete failed'}`,
    };
  }
}

export interface VaultArchiveResult {
  driveId?: string;
  driveUrl?: string;
  gmailId?: string;
  gmailUrl?: string;
  gmailAccount?: string;
  savedAt?: string;
  priorDriveDeleted?: boolean;
  warnings: string[];
}

async function archivePdfToGoogleVault(params: {
  dataUrl: string;
  fileName: string;
  gstin: string;
  clientName: string;
  folderName: string;
  driveDescription: string;
  emailSubject: string;
  emailBodyLines: string[];
  disconnectedWarning: string;
  previousDriveFileIdToDelete?: string;
}): Promise<VaultArchiveResult> {
  await hydrateGoogleSessionsFromServer();
  const settings = await loadGoogleVaultSettings();
  const warnings: string[] = [];
  const driveToken = getGoogleDriveAccessToken();
  const canDrive = Boolean(driveToken) && hasGoogleDriveScope('drive.file');
  const sendAuth = getGmailSendAuthSource();
  const accountEmail =
    settings.archiveEmail ||
    getGoogleDriveAccountEmail() ||
    settings.driveEmail ||
    settings.connectedEmail ||
    getGoogleAccountEmail() ||
    '';

  if (!canDrive && !sendAuth.token) {
    if (settings.driveEmail && shouldIsolateDriveFromPrimary() && getGoogleAccessToken()) {
      return {
        warnings: [
          `Google Drive account (${settings.driveEmail}) is not linked yet in Settings > Gmail Vault & Watcher. File saved in App Vault only.`,
        ],
      };
    }
    return { warnings: [params.disconnectedWarning] };
  }

  let priorDriveDeleted = false;
  if (params.previousDriveFileIdToDelete) {
    const delRes = await deleteFileFromDrive(params.previousDriveFileIdToDelete, { interactive: false });
    priorDriveDeleted = delRes.deleted;
    if (delRes.warning) {
      warnings.push(delRes.warning);
    }
  }

  const blob = dataUrlToBlob(params.dataUrl);
  let driveId: string | undefined;
  let driveUrl: string | undefined;
  let gmailId: string | undefined;
  let gmailUrl: string | undefined;

  if (settings.autoSaveToDrive) {
    if (!canDrive) {
      warnings.push(
        settings.driveEmail
          ? `Google Drive (${settings.driveEmail}) not linked in Settings — Drive upload skipped.`
          : 'Google Drive scope not granted — Drive upload skipped.'
      );
    } else {
      try {
        const driveRes = await uploadCertificateToDrive({
          blob,
          fileName: params.fileName,
          folderName: params.folderName,
          gstin: params.gstin,
          clientName: params.clientName,
          description: params.driveDescription,
        });
        driveId = driveRes.fileId;
        driveUrl = driveRes.webViewLink;
      } catch (err: any) {
        warnings.push(`Google Drive: ${err?.message || 'Upload failed'}`);
      }
    }
  }

  if (settings.autoSendToGmail && accountEmail && sendAuth.token) {
    try {
      const gmailRes = await sendCertificateEmailViaGmail({
        toEmail: accountEmail,
        subject: params.emailSubject,
        bodyText: [
          ...params.emailBodyLines,
          driveUrl ? `Google Drive Link: ${driveUrl}` : '',
          `Saved At: ${new Date().toLocaleString()}`,
        ]
          .filter(Boolean)
          .join('\n'),
        fileName: params.fileName,
        blob,
      });
      gmailId = gmailRes.messageId;
      gmailUrl = gmailRes.gmailUrl;
    } catch (err: any) {
      warnings.push(`Gmail Archive: ${err?.message || 'Send failed'}`);
    }
  }

  return {
    driveId,
    driveUrl,
    gmailId,
    gmailUrl,
    gmailAccount: accountEmail || undefined,
    savedAt: driveUrl || gmailUrl ? new Date().toISOString() : undefined,
    priorDriveDeleted,
    warnings,
  };
}

export async function archiveCertificateToGoogleVault(params: {
  dataUrl: string;
  fileName: string;
  gstin: string;
  clientName: string;
}): Promise<VaultArchiveResult> {
  const settings = await loadGoogleVaultSettings();
  return archivePdfToGoogleVault({
    dataUrl: params.dataUrl,
    fileName: params.fileName,
    gstin: params.gstin,
    clientName: params.clientName,
    folderName: settings.driveFolderName || 'Clientify GST Certificates',
    driveDescription: `Form GST REG-06 Certificate for ${params.clientName} (${params.gstin})`,
    emailSubject: `GST Registration Certificate (REG-06) - ${params.clientName} (${params.gstin})`,
    emailBodyLines: [
      `Form GST REG-06 Registration Certificate archived from Clientify Vault.`,
      ``,
      `Client: ${params.clientName}`,
      `GSTIN: ${params.gstin}`,
    ],
    disconnectedWarning:
      'Google Account not connected in Settings > Gmail & Drive Vault. Certificate saved in App Vault only.',
  });
}

export async function archiveLitigationDocToGoogleVault(params: {
  dataUrl: string;
  fileName: string;
  gstin: string;
  clientName: string;
  category: LitigationCategory;
  docType: 'Notice' | 'Order';
  formType?: string;
  referenceNo?: string;
  arn?: string;
  previousNoticeDriveId?: string;
}): Promise<VaultArchiveResult> {
  const settings = await loadGoogleVaultSettings();
  const certFolder = (settings.driveFolderName || 'Clientify GST Certificates').trim();
  const rawNoticeFolder = (settings.noticeDriveFolderName || '').trim() || 'Clientify GST Notices & Orders';
  const noticeFolder =
    rawNoticeFolder.toLowerCase() === certFolder.toLowerCase()
      ? `${rawNoticeFolder} - Notices & Orders`
      : rawNoticeFolder;
  const refLabel = params.referenceNo || params.arn || 'Case Document';
  const formTag = params.formType ? ` (${params.formType})` : '';
  const docLabel = params.docType === 'Order' ? 'Order Copy' : `${params.category} / Notice Copy`;
  const cleanOriginalName = (params.fileName || `${params.docType}_${refLabel}.pdf`).trim();
  const driveFileName = /^(?:order|notice|drc|asmt|apl)/i.test(cleanOriginalName)
    ? cleanOriginalName
    : `${params.docType.toUpperCase()}_${cleanOriginalName}`;

  return archivePdfToGoogleVault({
    dataUrl: params.dataUrl,
    fileName: driveFileName,
    gstin: params.gstin,
    clientName: params.clientName,
    folderName: noticeFolder,
    driveDescription: `${docLabel}${formTag} Ref: ${refLabel} for ${params.clientName} (${params.gstin || 'No GSTIN'})`,
    emailSubject: `GST ${docLabel}${formTag} - ${params.clientName} [${refLabel}]`,
    emailBodyLines: [
      `${docLabel}${formTag} archived from Clientify Litigation & Appeals Vault.`,
      ``,
      `Client: ${params.clientName}`,
      params.gstin ? `GSTIN: ${params.gstin}` : '',
      params.referenceNo ? `Reference No: ${params.referenceNo}` : '',
      params.arn ? `ARN: ${params.arn}` : '',
      params.docType === 'Order' && params.previousNoticeDriveId
        ? `Note: Prior Notice Copy was deleted and replaced by this Order Copy.`
        : '',
    ],
    disconnectedWarning:
      'Google Account not connected in Settings > Gmail Vault & Watcher. Document saved in App Vault only.',
    // Delete prior Notice Copy from Drive when replacing with Order Copy
    previousDriveFileIdToDelete:
      params.docType === 'Order' ? params.previousNoticeDriveId : undefined,
  });
}

export async function archiveItDocToGoogleVault(params: {
  dataUrl: string;
  fileName: string;
  pan: string;
  clientName: string;
  ay: string;
  docKind: 'ITR' | 'Computation' | 'BalanceSheet' | 'TaxAuditReport';
  ackNo?: string;
}): Promise<VaultArchiveResult> {
  const settings = await loadGoogleVaultSettings();
  const baseFolder = settings.driveFolderName || 'Clientify GST Certificates';
  const kindLabel =
    params.docKind === 'Computation'
      ? 'Tax Computation'
      : params.docKind === 'BalanceSheet'
        ? 'Audited Balance Sheet'
        : params.docKind === 'TaxAuditReport'
          ? 'Tax Audit Report (3CA/3CB-3CD)'
          : 'ITR Acknowledgement';
  return archivePdfToGoogleVault({
    dataUrl: params.dataUrl,
    fileName: params.fileName,
    gstin: params.pan,
    clientName: params.clientName,
    folderName: `${baseFolder} - Income Tax`,
    driveDescription: `${kindLabel} AY ${params.ay} for ${params.clientName} (PAN: ${params.pan || 'N/A'})`,
    emailSubject: `IT ${kindLabel} (AY ${params.ay}) - ${params.clientName} [${params.pan || 'PAN'}]`,
    emailBodyLines: [
      `${kindLabel} archived from Clientify Income Tax Vault.`,
      ``,
      `Client: ${params.clientName}`,
      params.pan ? `PAN: ${params.pan}` : '',
      `Assessment Year: ${params.ay}`,
      params.ackNo ? `Acknowledgement No: ${params.ackNo}` : '',
    ],
    disconnectedWarning:
      'Google Account not connected in Settings > Gmail & Drive Vault. File saved in App Vault only.',
  });
}

// ── GMAIL INBOX MONITORING (READ GST NOTICES, ORDERS, RETURNS, CHALLANS & INCOME TAX) ──

export const PROCESSED_GST_MAIL_IDS_KEY = 'clientify_processed_gst_mail_ids_v1';

export interface GmailAttachmentMeta {
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
  driveId?: string;
  driveUrl?: string;
  base64DataUrl?: string;
}

export interface RawGmailMessage {
  id: string;
  threadId: string;
  internalDate: number;
  subject: string;
  from: string;
  to: string;
  dateHeader: string;
  snippet: string;
  bodyText: string;
  bodyHtml: string;
  attachments: GmailAttachmentMeta[];
  gmailUrl: string;
}

function decodeBase64UrlToUint8(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const binary = window.atob(b64 + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64UrlUtf8(b64url: string): string {
  try {
    return new TextDecoder('utf-8').decode(decodeBase64UrlToUint8(b64url));
  } catch {
    return '';
  }
}

function extractGmailParts(
  payload: any,
  out: { textParts: string[]; htmlParts: string[]; attachments: GmailAttachmentMeta[] }
) {
  if (!payload) return;
  const mime = String(payload.mimeType || '').toLowerCase();
  const filename = String(payload.filename || '').trim();
  const bodyData = payload.body?.data;
  const attachmentId = payload.body?.attachmentId;

  if (filename && attachmentId) {
    out.attachments.push({
      attachmentId,
      filename,
      mimeType: mime || 'application/octet-stream',
      size: Number(payload.body?.size || 0),
    });
  } else if (bodyData) {
    const decoded = decodeBase64UrlUtf8(bodyData);
    if (decoded) {
      if (mime.includes('text/html')) out.htmlParts.push(decoded);
      else if (mime.includes('text/plain') || !mime) out.textParts.push(decoded);
    }
  }

  if (Array.isArray(payload.parts)) {
    for (const child of payload.parts) {
      extractGmailParts(child, out);
    }
  }
}

async function queryGmailMessages(
  q: string,
  options?: { maxResults?: number; interactive?: boolean; skipIds?: Set<string> }
): Promise<RawGmailMessage[]> {
  await ensureFreshGoogleSlot('primary');
  let accessToken = getGoogleAccessToken();
  if (!accessToken || !hasGoogleScope('gmail.readonly')) {
    if (options?.interactive === false) {
      return [];
    }
    const settings = getGoogleVaultSettingsLocal();
    const auth = await connectGoogleWithScopes(
      ALL_GOOGLE_SCOPES,
      'consent',
      settings.monitoredEmail || undefined
    );
    accessToken = auth.accessToken;
  }

  const maxTotal = Math.min(500, Math.max(1, options?.maxResults || 150));
  const refs: Array<{ id: string }> = [];
  let pageToken = '';

  while (refs.length < maxTotal) {
    const pageLimit = Math.min(100, maxTotal - refs.length);
    const url =
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(q)}&maxResults=${pageLimit}` +
      (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
    const listRes = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!listRes.ok) {
      const err = await listRes.json().catch(() => ({}));
      handleGoogleApiError(listRes.status, err, 'Gmail API');
    }
    const listData = await listRes.json();
    const pageMsgs: Array<{ id: string }> = Array.isArray(listData.messages) ? listData.messages : [];
    for (const m of pageMsgs) {
      if (m?.id) refs.push(m);
    }
    pageToken = listData.nextPageToken || '';
    if (!pageToken || pageMsgs.length === 0) break;
  }

  if (refs.length === 0) return [];

  const targetRefs = options?.skipIds
    ? refs.filter(r => !options.skipIds!.has(r.id))
    : refs;
  if (targetRefs.length === 0) return [];

  const results: RawGmailMessage[] = [];
  const batchSize = 5;
  const paceDelayMs = targetRefs.length > 25 ? 150 : 0;
  let rateLimitFailure: { status: number; err: any } | null = null;

  const fetchFullMsg = async (refId: string, allowRetry = true): Promise<Response> => {
    const res = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(refId)}?format=full`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if ((res.status === 429 || res.status === 403) && allowRetry) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      return fetchFullMsg(refId, false);
    }
    return res;
  };

  for (let i = 0; i < targetRefs.length; i += batchSize) {
    if (i > 0 && paceDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, paceDelayMs));
    }
    const chunk = targetRefs.slice(i, i + batchSize);
    const fetched = await Promise.all(
      chunk.map(async ref => {
        const msgRes = await fetchFullMsg(ref.id);
        if (!msgRes.ok) {
          if (msgRes.status === 401 || msgRes.status === 403 || msgRes.status === 429) {
            const errBody = await msgRes.json().catch(() => ({}));
            if (!rateLimitFailure) rateLimitFailure = { status: msgRes.status, err: errBody };
          }
          return null;
        }
        const msg = await msgRes.json();
        const headers: Array<{ name: string; value: string }> = msg?.payload?.headers || [];
        const getHeader = (name: string) =>
          headers.find(h => String(h.name || '').toLowerCase() === name.toLowerCase())?.value || '';

        const parsed = { textParts: [] as string[], htmlParts: [] as string[], attachments: [] as GmailAttachmentMeta[] };
        extractGmailParts(msg.payload, parsed);

        return {
          id: msg.id,
          threadId: msg.threadId || msg.id,
          internalDate: Number(msg.internalDate || Date.now()),
          subject: getHeader('Subject'),
          from: getHeader('From'),
          to: getHeader('To'),
          dateHeader: getHeader('Date'),
          snippet: msg.snippet || '',
          bodyText: parsed.textParts.join('\n').trim(),
          bodyHtml: parsed.htmlParts.join('\n').trim(),
          attachments: parsed.attachments,
          gmailUrl: `https://mail.google.com/mail/u/0/#all/${msg.id}`,
        } satisfies RawGmailMessage;
      })
    );
    for (const item of fetched) {
      if (item) results.push(item);
    }
    if (rateLimitFailure) break;
  }

  if (results.length === 0 && rateLimitFailure) {
    const f = rateLimitFailure as { status: number; err: any };
    handleGoogleApiError(f.status, f.err, 'Gmail API');
  }

  return results.sort((a, b) => b.internalDate - a.internalDate);
}

export async function fetchGstGmailMessages(options?: {
  lookbackDays?: number;
  senderFilter?: string;
  maxResults?: number;
  includeAllMail?: boolean;
  interactive?: boolean;
  skipIds?: Set<string>;
  forceFullLookback?: boolean;
  lastCheckedAtMs?: number;
}): Promise<RawGmailMessage[]> {
  const settings = getGoogleVaultSettingsLocal();
  const cursor = getLastMailCheckedCursorLocal();
  const activeEmail = getSlotAccountEmail('primary') || settings.monitoredEmail || settings.connectedEmail || '';
  const lookback = Math.max(1, Math.min(365, options?.lookbackDays ?? settings.monitorLookbackDays ?? 45));
  const rawSenders = (options?.senderFilter ?? settings.monitorSenderFilter ?? 'gst.gov.in, cbic-gst.gov.in')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  const senderExpr =
    rawSenders.length > 0
      ? `(${rawSenders.map(s => `from:${s}`).join(' OR ')})`
      : '';

  // Exclude EVC OTP spam and Income Tax / TDS mails so GST scans only inspect GST traffic
  const gstNoiseExclusions =
    '-"One Time Password" -"OTP for" -"EVC signature" -"bank account validation" -from:incometax.gov.in -from:efilingmail.incometax.gov.in -from:cpc.incometax.gov.in -from:tdscpc.gov.in -from:traces.gov.in -"ITR-V" -"Income Tax Return" -"143(1)"';

  const gstKeywords =
    '(subject:(GSTR OR DRC OR ASMT OR APL OR SCN OR ARN OR TRN OR "Temporary Reference Number" OR REG OR "Registration" OR "Clarification" OR "Cancellation" OR "Notice" OR "Order" OR "Challan" OR "Return" OR "GSTIN" OR "PMT" OR "Intimation" OR "Acknowledgment" OR "Acknowledgement"))';

  const dateFilter = buildIncrementalGmailDateFilter({
    lookbackDays: lookback,
    lastCheckedAtMs: options?.lastCheckedAtMs ?? cursor.timestamp ?? settings.lastMailCheckedAt ?? 0,
    lastCheckedEmail: cursor.email || settings.lastMailCheckedEmail || '',
    activeEmail,
    forceFullLookback: Boolean(options?.forceFullLookback),
  });

  const q = options?.includeAllMail
    ? `${dateFilter.dateExpr} ${gstKeywords} ${gstNoiseExclusions}`
    : `${dateFilter.dateExpr} (${[senderExpr, gstKeywords].filter(Boolean).join(' OR ')}) ${gstNoiseExclusions}`;

  return queryGmailMessages(q, {
    maxResults: options?.maxResults ?? 500,
    interactive: options?.interactive,
    skipIds: options?.skipIds,
  });
}

export async function fetchItGmailMessages(options?: {
  lookbackDays?: number;
  panFilter?: string;
  maxResults?: number;
  interactive?: boolean;
}): Promise<RawGmailMessage[]> {
  const settings = getGoogleVaultSettingsLocal();
  const lookback = Math.max(1, Math.min(365, options?.lookbackDays ?? Math.max(settings.monitorLookbackDays || 90, 120)));
  const cleanPan = (options?.panFilter || '').trim().toUpperCase();

  const senderOrKeywordExpr =
    '(from:incometax.gov.in OR from:efilingmail.incometax.gov.in OR from:cpc.incometax.gov.in OR subject:(ITR OR "ITR-V" OR "Income Tax" OR "143(1)" OR "e-Filing" OR "Acknowledgement"))';

  const q = cleanPan
    ? `newer_than:${lookback}d ${senderOrKeywordExpr} "${cleanPan}"`
    : `newer_than:${lookback}d ${senderOrKeywordExpr}`;

  return queryGmailMessages(q, {
    maxResults: options?.maxResults || 60,
    interactive: options?.interactive,
  });
}

export async function fetchGmailAttachmentAsDataUrl(
  messageId: string,
  attachmentId: string,
  mimeType = 'application/pdf'
): Promise<string> {
  const accessToken = await ensureAuthorizedToken('gmail.readonly');
  const res = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    handleGoogleApiError(res.status, err, 'Gmail API');
  }
  const json = await res.json();
  const data = String(json?.data || '');
  if (!data) throw new Error('Gmail attachment payload is empty.');
  const standardB64 = data.replace(/-/g, '+').replace(/_/g, '/');
  return `data:${mimeType};base64,${standardB64}`;
}

export async function loadProcessedGstMailIds(): Promise<Set<string>> {
  let localList: string[] = [];
  try {
    const raw = localStorage.getItem(PROCESSED_GST_MAIL_IDS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) localList = arr;
    }
  } catch {
    // ignore
  }
  try {
    const remote = await api.getAppData(PROCESSED_GST_MAIL_IDS_KEY);
    if (Array.isArray(remote)) {
      const merged = Array.from(new Set([...localList, ...remote]));
      localStorage.setItem(PROCESSED_GST_MAIL_IDS_KEY, JSON.stringify(merged));
      return new Set(merged);
    }
  } catch {
    // offline fallback
  }
  return new Set(localList);
}

export async function markGstMailIdsProcessed(ids: string[]): Promise<Set<string>> {
  const existing = await loadProcessedGstMailIds();
  ids.forEach(id => {
    if (id) existing.add(id);
  });
  const arr = Array.from(existing).slice(-2000);
  localStorage.setItem(PROCESSED_GST_MAIL_IDS_KEY, JSON.stringify(arr));
  try {
    await api.saveAppData(PROCESSED_GST_MAIL_IDS_KEY, arr);
  } catch {
    // keep local even if backend offline
  }
  return new Set(arr);
}

export async function clearProcessedGstMailIds(): Promise<void> {
  localStorage.removeItem(PROCESSED_GST_MAIL_IDS_KEY);
  try {
    await api.saveAppData(PROCESSED_GST_MAIL_IDS_KEY, []);
  } catch {
    // ignore
  }
}
