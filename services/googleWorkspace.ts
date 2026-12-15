import firebaseConfig from '../firebase-applet-config.json';
import { GoogleVaultSettings, LitigationCategory } from '../types';
import { api } from './api';

export const GOOGLE_CLIENT_ID =
  import.meta.env.VITE_GOOGLE_CLIENT_ID ||
  (firebaseConfig as any).oAuthClientId ||
  '112765895636-t3jeg1ju5rs0bbl2to80omcus0pd9bei.apps.googleusercontent.com';

export const GOOGLE_TOKEN_STORAGE_KEY = 'clientify_google_access_token';
export const GOOGLE_TOKEN_EXPIRY_KEY = 'clientify_google_token_expires_at';
export const GOOGLE_ACCOUNT_EMAIL_KEY = 'clientify_google_account_email';
export const GOOGLE_GRANTED_SCOPES_KEY = 'clientify_google_granted_scopes';
export const GOOGLE_VAULT_SETTINGS_KEY = 'clientify_google_vault_settings_v1';

export const CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/calendar.events',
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
  driveFolderName: 'Clientify GST Certificates',
  noticeDriveFolderName: 'Clientify GST Notices & Orders',
  autoSaveToDrive: true,
  autoSendToGmail: true,
  connectedEmail: '',
  monitoredEmail: '',
  monitorSenderFilter: 'gst.gov.in, cbic-gst.gov.in',
  monitorLookbackDays: 45,
  autoSyncReturnMails: true,
  autoDownloadMailPdfs: true,
  autoBackgroundMailWatch: true,
};

export function clearExpiredGoogleToken(): void {
  sessionStorage.removeItem(GOOGLE_TOKEN_STORAGE_KEY);
  localStorage.removeItem(GOOGLE_TOKEN_STORAGE_KEY);
  localStorage.removeItem(GOOGLE_TOKEN_EXPIRY_KEY);
  localStorage.removeItem(GOOGLE_GRANTED_SCOPES_KEY);
}

export function getGoogleAccessToken(): string | null {
  const token = sessionStorage.getItem(GOOGLE_TOKEN_STORAGE_KEY) || localStorage.getItem(GOOGLE_TOKEN_STORAGE_KEY);
  if (!token) return null;
  const expRaw = localStorage.getItem(GOOGLE_TOKEN_EXPIRY_KEY);
  if (expRaw) {
    const exp = Number(expRaw);
    if (Number.isFinite(exp) && Date.now() > exp - 30_000) {
      clearExpiredGoogleToken();
      return null;
    }
  }
  return token;
}

export function getGoogleAccountEmail(): string | null {
  return localStorage.getItem(GOOGLE_ACCOUNT_EMAIL_KEY);
}

export function getGrantedGoogleScopes(): string[] {
  try {
    const raw = localStorage.getItem(GOOGLE_GRANTED_SCOPES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function hasGoogleScope(scopeSubstr: string): boolean {
  const token = getGoogleAccessToken();
  if (!token) return false;
  const granted = getGrantedGoogleScopes();
  return granted.some(s => s.includes(scopeSubstr));
}

export function clearGoogleSession(): void {
  clearExpiredGoogleToken();
  localStorage.removeItem(GOOGLE_ACCOUNT_EMAIL_KEY);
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

export async function connectGoogleWithScopes(
  scopes: string[] = ALL_GOOGLE_SCOPES,
  promptMode: 'consent' | 'select_account' | '' = 'consent',
  loginHint?: string
): Promise<{ accessToken: string; email: string | null; scopes: string[] }> {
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

        sessionStorage.setItem(GOOGLE_TOKEN_STORAGE_KEY, accessToken);
        localStorage.setItem(GOOGLE_TOKEN_STORAGE_KEY, accessToken);
        localStorage.setItem(GOOGLE_TOKEN_EXPIRY_KEY, String(Date.now() + expiresInSec * 1000));
        localStorage.setItem(GOOGLE_GRANTED_SCOPES_KEY, JSON.stringify(grantedScopes));

        let email: string | null = getGoogleAccountEmail();
        try {
          const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (userRes.ok) {
            const userData = await userRes.json();
            if (userData?.email) {
              email = userData.email;
              localStorage.setItem(GOOGLE_ACCOUNT_EMAIL_KEY, userData.email);
            }
          }
        } catch {
          // Non-fatal if userinfo fails
        }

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

export function getGoogleVaultSettingsLocal(): GoogleVaultSettings {
  try {
    const raw = localStorage.getItem(GOOGLE_VAULT_SETTINGS_KEY);
    const email = getGoogleAccountEmail() || '';
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_GOOGLE_VAULT_SETTINGS,
        ...parsed,
        archiveEmail: parsed.archiveEmail || email,
        connectedEmail: email || parsed.connectedEmail || '',
        monitoredEmail: parsed.monitoredEmail || email || parsed.archiveEmail || '',
      };
    }
    return {
      ...DEFAULT_GOOGLE_VAULT_SETTINGS,
      archiveEmail: email,
      connectedEmail: email,
      monitoredEmail: email,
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
      const email = getGoogleAccountEmail() || '';
      const merged: GoogleVaultSettings = {
        ...DEFAULT_GOOGLE_VAULT_SETTINGS,
        ...remote,
        connectedEmail: email || remote.connectedEmail || '',
        archiveEmail: remote.archiveEmail || email || '',
        monitoredEmail: remote.monitoredEmail || email || remote.archiveEmail || '',
      };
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
    connectedEmail: getGoogleAccountEmail() || patch.connectedEmail || current.connectedEmail || '',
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
  const token = getGoogleAccessToken();
  if (token && hasGoogleScope(requiredScope)) {
    return token;
  }
  const auth = await connectGoogleWithScopes(ALL_GOOGLE_SCOPES, 'consent');
  return auth.accessToken;
}

function handleGoogleApiError(status: number, body: any, serviceLabel: string): never {
  const msg = body?.error?.message || `${serviceLabel} error (${status})`;
  if (status === 401) {
    clearExpiredGoogleToken();
    throw new Error(`Google OAuth session expired. Please reconnect your Gmail in Settings.`);
  }
  if (status === 403 && (/not enabled|has not been used|disabled/i.test(msg))) {
    throw new Error(
      `${serviceLabel} is not enabled in Google Cloud Console for project OAuth client. Enable it or turn off ${serviceLabel} sync in Settings.`
    );
  }
  throw new Error(msg);
}

async function ensureDriveFolder(accessToken: string, folderName: string): Promise<string> {
  const safeName = (folderName || 'Clientify GST Certificates').replace(/'/g, "\\'");
  const q = `mimeType='application/vnd.google-apps.folder' and name='${safeName}' and trashed=false`;
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!searchRes.ok) {
    const err = await searchRes.json().catch(() => ({}));
    handleGoogleApiError(searchRes.status, err, 'Google Drive API');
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
    handleGoogleApiError(createRes.status, err, 'Google Drive API');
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
  const accessToken = await ensureAuthorizedToken('drive.file');
  const folderId = await ensureDriveFolder(accessToken, params.folderName || 'Clientify GST Certificates');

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
    handleGoogleApiError(uploadRes.status, err, 'Google Drive API');
  }
  const data = await uploadRes.json();
  return {
    fileId: data.id,
    webViewLink: data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`,
  };
}

export async function downloadCertificateFromDrive(fileId: string): Promise<string> {
  const accessToken = await ensureAuthorizedToken('drive.file');
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    handleGoogleApiError(res.status, err, 'Google Drive API');
  }
  const blob = await res.blob();
  return blobToDataUrl(blob);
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
  const accessToken = await ensureAuthorizedToken('gmail.send');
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
    handleGoogleApiError(sendRes.status, err, 'Gmail API');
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
    let accessToken = getGoogleAccessToken();
    if (!accessToken || !hasGoogleScope('drive.file')) {
      if (options?.interactive) {
        accessToken = await ensureAuthorizedToken('drive.file');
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
  const settings = await loadGoogleVaultSettings();
  const warnings: string[] = [];
  const token = getGoogleAccessToken();
  const accountEmail = settings.archiveEmail || settings.connectedEmail || getGoogleAccountEmail() || '';

  if (!token) {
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

  if (settings.autoSendToGmail && accountEmail) {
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
  options?: { maxResults?: number; interactive?: boolean }
): Promise<RawGmailMessage[]> {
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

  const maxResults = Math.min(100, options?.maxResults || 50);
  const listRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(q)}&maxResults=${maxResults}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!listRes.ok) {
    const err = await listRes.json().catch(() => ({}));
    handleGoogleApiError(listRes.status, err, 'Gmail API');
  }
  const listData = await listRes.json();
  const refs: Array<{ id: string }> = Array.isArray(listData.messages) ? listData.messages : [];
  if (refs.length === 0) return [];

  const results: RawGmailMessage[] = [];
  const batchSize = 8;
  for (let i = 0; i < refs.length; i += batchSize) {
    const chunk = refs.slice(i, i + batchSize);
    const fetched = await Promise.all(
      chunk.map(async ref => {
        const msgRes = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(ref.id)}?format=full`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (!msgRes.ok) return null;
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
  }

  return results.sort((a, b) => b.internalDate - a.internalDate);
}

export async function fetchGstGmailMessages(options?: {
  lookbackDays?: number;
  senderFilter?: string;
  maxResults?: number;
  includeAllMail?: boolean;
  interactive?: boolean;
}): Promise<RawGmailMessage[]> {
  const settings = getGoogleVaultSettingsLocal();
  const lookback = Math.max(1, Math.min(365, options?.lookbackDays ?? settings.monitorLookbackDays ?? 45));
  const rawSenders = (options?.senderFilter ?? settings.monitorSenderFilter ?? 'gst.gov.in, cbic-gst.gov.in')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  const senderExpr =
    rawSenders.length > 0
      ? `(${rawSenders.map(s => `from:${s}`).join(' OR ')})`
      : '';

  const gstKeywords =
    '(subject:(GSTR OR DRC OR ASMT OR APL OR SCN OR ARN OR "Notice" OR "Order" OR "Challan" OR "Return" OR "GSTIN" OR "PMT"))';

  const q = options?.includeAllMail
    ? `newer_than:${lookback}d ${gstKeywords}`
    : `newer_than:${lookback}d (${[senderExpr, gstKeywords].filter(Boolean).join(' OR ')})`;

  return queryGmailMessages(q, {
    maxResults: options?.maxResults,
    interactive: options?.interactive,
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
