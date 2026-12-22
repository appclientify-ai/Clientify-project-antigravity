import React, { useState, useEffect } from 'react';
import {
  ALL_GOOGLE_SCOPES,
  clearGoogleDriveSession,
  clearGoogleSession,
  connectGoogleDriveAccount,
  connectGoogleWithScopes,
  getGoogleAccessToken,
  getGoogleAccountEmail,
  getGoogleDriveAccessToken,
  getGoogleDriveAccountEmail,
  getGoogleOAuthServerStatus,
  getGoogleVaultSettingsLocal,
  GOOGLE_CLIENT_ID,
  hasGoogleDriveScope,
  hasGoogleScope,
  hasServerRefreshToken,
  hydrateGoogleSessionsFromServer,
  loadGoogleVaultSettings,
  resetLastMailCheckedCursor,
  saveGoogleOAuthClientSecret,
  saveGoogleVaultSettings,
} from '../services/googleWorkspace';
import { api } from '../services/api';
import { GoogleVaultSettings } from '../types';
import { CheckCircle2, Clock, Copy, FolderOpen, Globe, KeyRound, LogOut, Mail, RefreshCw, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';

interface GoogleVaultSettingsPanelProps {
  onShowMessage?: (msg: { type: 'success' | 'error'; text: string }) => void;
}

export const GoogleVaultSettingsPanel: React.FC<GoogleVaultSettingsPanelProps> = ({ onShowMessage }) => {
  const [settings, setSettings] = useState<GoogleVaultSettings>(getGoogleVaultSettingsLocal());
  const [connectedEmail, setConnectedEmail] = useState<string | null>(getGoogleAccountEmail());
  const [isConnected, setIsConnected] = useState<boolean>(Boolean(getGoogleAccessToken()));
  const [driveConnectedEmail, setDriveConnectedEmail] = useState<string | null>(getGoogleDriveAccountEmail());
  const [isDriveConnected, setIsDriveConnected] = useState<boolean>(Boolean(getGoogleDriveAccessToken()));
  const [hasDriveScope, setHasDriveScope] = useState<boolean>(hasGoogleDriveScope('drive.file'));
  const [hasGmailScope, setHasGmailScope] = useState<boolean>(hasGoogleScope('gmail.send'));
  const [hasGmailReadScope, setHasGmailReadScope] = useState<boolean>(hasGoogleScope('gmail.readonly'));
  const [hasPrimaryRefresh, setHasPrimaryRefresh] = useState<boolean>(hasServerRefreshToken('primary'));
  const [hasDriveRefresh, setHasDriveRefresh] = useState<boolean>(hasServerRefreshToken('drive'));
  const [serverStatus, setServerStatus] = useState<Awaited<ReturnType<typeof getGoogleOAuthServerStatus>>>(null);
  const [clientSecretInput, setClientSecretInput] = useState('');
  const [isSavingSecret, setIsSavingSecret] = useState(false);
  const [connectingRole, setConnectingRole] = useState<'primary' | 'drive' | null>(null);
  const isConnecting = connectingRole !== null;
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isGeneratingScript, setIsGeneratingScript] = useState(false);
  const [webhookScriptData, setWebhookScriptData] = useState<{
    webhookUrl: string;
    webhookToken: string;
    noticeFolderName: string;
    certFolderName: string;
    appsScriptCode: string;
    lastWebhookSyncAt?: string;
    lastWebhookSummary?: string;
  } | null>(null);
  const [copiedScript, setCopiedScript] = useState(false);

  const refreshAuthStatus = () => {
    setIsConnected(Boolean(getGoogleAccessToken()));
    setConnectedEmail(getGoogleAccountEmail());
    setIsDriveConnected(Boolean(getGoogleDriveAccessToken()));
    setDriveConnectedEmail(getGoogleDriveAccountEmail());
    setHasDriveScope(hasGoogleDriveScope('drive.file'));
    setHasGmailScope(hasGoogleScope('gmail.send'));
    setHasGmailReadScope(hasGoogleScope('gmail.readonly'));
    setHasPrimaryRefresh(hasServerRefreshToken('primary'));
    setHasDriveRefresh(hasServerRefreshToken('drive'));
  };

  useEffect(() => {
    refreshAuthStatus();
    const onSessionChange = () => refreshAuthStatus();
    window.addEventListener('clientify_google_session_changed', onSessionChange);
    hydrateGoogleSessionsFromServer()
      .then(() => getGoogleOAuthServerStatus())
      .then(st => {
        if (st) setServerStatus(st);
        refreshAuthStatus();
      });
    loadGoogleVaultSettings().then(loaded => {
      setSettings(loaded);
      refreshAuthStatus();
    });
    return () => window.removeEventListener('clientify_google_session_changed', onSessionChange);
  }, []);

  const handleSaveClientSecret = async () => {
    const trimmed = clientSecretInput.trim();
    if (!trimmed || trimmed.length < 12) {
      toast.error('Please enter valid Google OAuth Client Secret (GOCSPX-...).');
      return;
    }
    setIsSavingSecret(true);
    try {
      await saveGoogleOAuthClientSecret(trimmed);
      setClientSecretInput('');
      const st = await getGoogleOAuthServerStatus();
      if (st) setServerStatus(st);
      toast.success('Permanent Auto-Refresh Client Secret saved securely on server!');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save Client Secret.');
    } finally {
      setIsSavingSecret(false);
    }
  };

  const handleConnect = async (preferredEmail?: string) => {
    setConnectingRole('primary');
    setOauthError(null);
    try {
      const hint = (preferredEmail !== undefined ? preferredEmail : settings.monitoredEmail) || undefined;
      const auth = await connectGoogleWithScopes(ALL_GOOGLE_SCOPES, 'consent', hint, 'primary');
      const nextEmail = auth.email || settings.monitoredEmail || '';
      const updated = await saveGoogleVaultSettings({
        ...settings,
        connectedEmail: auth.email || settings.connectedEmail || '',
        monitoredEmail: auth.email || settings.monitoredEmail || '',
        archiveEmail: settings.archiveEmail || settings.driveEmail || auth.email || '',
      });
      setSettings(updated);
      getGoogleOAuthServerStatus().then(st => { if (st) setServerStatus(st); });
      refreshAuthStatus();
      toast.success(nextEmail ? `Connected Gmail Inbox Watcher: ${nextEmail}` : 'Gmail account connected!');
      onShowMessage?.({ type: 'success', text: `Gmail Inbox Watcher linked (${nextEmail || 'Active OAuth'})` });
    } catch (err: any) {
      const msg = err?.message || 'Failed to connect Gmail Inbox account.';
      setOauthError(msg);
      toast.error(msg);
      onShowMessage?.({ type: 'error', text: msg });
    } finally {
      setConnectingRole(null);
    }
  };

  const handleConnectDrive = async (preferredEmail?: string) => {
    setConnectingRole('drive');
    setOauthError(null);
    try {
      const hint = (preferredEmail !== undefined ? preferredEmail : settings.driveEmail) || undefined;
      const auth = await connectGoogleDriveAccount(hint);
      const nextDriveEmail = auth.email || settings.driveEmail || '';
      const updated = await saveGoogleVaultSettings({
        ...settings,
        driveEmail: auth.email || settings.driveEmail || '',
        driveConnectedEmail: auth.email || settings.driveConnectedEmail || '',
        archiveEmail: auth.email || settings.archiveEmail || '',
      });
      setSettings(updated);
      getGoogleOAuthServerStatus().then(st => { if (st) setServerStatus(st); });
      refreshAuthStatus();
      toast.success(
        nextDriveEmail
          ? `Connected Google Drive PDF Vault: ${nextDriveEmail}`
          : 'Google Drive account connected!'
      );
      onShowMessage?.({
        type: 'success',
        text: `Google Drive PDF storage linked (${nextDriveEmail || 'Active OAuth'})`,
      });
    } catch (err: any) {
      const msg = err?.message || 'Failed to connect Google Drive storage account.';
      setOauthError(msg);
      toast.error(msg);
      onShowMessage?.({ type: 'error', text: msg });
    } finally {
      setConnectingRole(null);
    }
  };

  const handleDisconnect = async () => {
    clearGoogleSession();
    setOauthError(null);
    const updated = await saveGoogleVaultSettings({
      ...settings,
      connectedEmail: '',
    }).catch(() => settings);
    setSettings(updated);
    refreshAuthStatus();
    toast.info('Gmail Inbox Monitor disconnected.');
  };

  const handleDisconnectDrive = async () => {
    clearGoogleDriveSession();
    setOauthError(null);
    const updated = await saveGoogleVaultSettings({
      ...settings,
      driveConnectedEmail: '',
    }).catch(() => settings);
    setSettings(updated);
    refreshAuthStatus();
    toast.info('Google Drive PDF storage account disconnected.');
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const saved = await saveGoogleVaultSettings(settings);
      setSettings(saved);
      toast.success('Gmail & Drive certificate vault settings saved!');
      onShowMessage?.({ type: 'success', text: 'Gmail & Drive Certificate Vault preferences saved.' });
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save Google Vault settings.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleGenerateCloudScript = async (rotate = false) => {
    setIsGeneratingScript(true);
    try {
      // Save current folder / filter settings first so generated Apps Script embeds latest folder names
      const saved = await saveGoogleVaultSettings(settings);
      setSettings(saved);
      const res = await api.generateMailWebhookScript(rotate);
      setWebhookScriptData(res);
      setSettings(prev => ({
        ...prev,
        mailWebhookToken: res.webhookToken,
        lastWebhookSyncAt: res.lastWebhookSyncAt || prev.lastWebhookSyncAt,
        lastWebhookSummary: res.lastWebhookSummary || prev.lastWebhookSummary,
      }));
      toast.success(
        rotate
          ? 'New 24x7 Watcher token rotated & Apps Script regenerated!'
          : '24x7 Google Apps Script (Every 10 Min) ready — copy and paste at script.google.com!'
      );
    } catch (err: any) {
      toast.error(err?.message || 'Failed to generate 24x7 Apps Script.');
    } finally {
      setIsGeneratingScript(false);
    }
  };

  const handleCopyAppsScript = async () => {
    if (!webhookScriptData?.appsScriptCode) return;
    try {
      await navigator.clipboard.writeText(webhookScriptData.appsScriptCode);
      setCopiedScript(true);
      toast.success('Apps Script copied! Paste at script.google.com & run installEvery10MinTrigger().');
      setTimeout(() => setCopiedScript(false), 3000);
    } catch {
      toast.error('Copy failed — please select and copy the script box manually.');
    }
  };

  return (
    <div className="max-w-3xl space-y-6 animate-in slide-in-from-bottom-4 duration-300">
      {/* Connected Gmail Inbox & Separate Drive PDF Vault Banner */}
      <section
        className={`p-6 rounded-3xl border transition-all space-y-4 ${
          (isConnected && hasGmailReadScope) || (isDriveConnected && hasDriveScope)
            ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800/60'
            : 'bg-slate-50/80 dark:bg-slate-800/40 border-slate-200/80 dark:border-slate-800'
        }`}
      >
        <div className="flex items-start gap-4">
          <div
            className={`h-12 w-12 rounded-2xl flex items-center justify-center shrink-0 shadow-sm ${
              (isConnected && hasGmailReadScope) && (isDriveConnected && hasDriveScope)
                ? 'bg-emerald-600 text-white'
                : 'bg-indigo-600 text-white'
            }`}
          >
            {(isConnected && hasGmailReadScope) && (isDriveConnected && hasDriveScope) ? (
              <CheckCircle2 className="h-6 w-6" />
            ) : (
              <Mail className="h-6 w-6" />
            )}
          </div>
          <div className="space-y-1 flex-1">
            <h3 className="text-base font-black text-slate-900 dark:text-white tracking-tight">
              Gmail Watcher &amp; Google Drive PDF Vault (Dual-Account Supported)
            </h3>
            <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
              Aap <strong>PDF Storage (Drive)</strong> aur <strong>Email Read (Inbox Watcher)</strong> ke liye alag-alag Gmail IDs link kar sakte hain, ya dono ke liye ek hi account use kar sakte hain.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Card 1: Gmail Inbox Watcher (Read Mails) */}
          <div className="p-4 rounded-2xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/90 dark:border-slate-700/80 flex flex-col justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-slate-900 dark:text-white uppercase tracking-wide">
                  1. Gmail Inbox Read (Watcher)
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                    isConnected && hasGmailReadScope
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200'
                      : hasPrimaryRefresh
                        ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900 dark:text-indigo-200'
                        : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                  }`}
                >
                  {isConnected
                    ? hasGmailReadScope
                      ? hasPrimaryRefresh
                        ? 'Connected • Auto-Refresh ✓'
                        : 'Connected (1-Hr Token)'
                      : 'Re-auth Needed'
                    : hasPrimaryRefresh
                      ? 'Auto-Refreshing...'
                      : connectedEmail
                        ? 'Expired — Re-Link for Permanent'
                        : 'Not Linked'}
                </span>
              </div>
              <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300 break-all">
                Inbox: <span className="font-mono font-bold text-slate-900 dark:text-white">{connectedEmail || settings.monitoredEmail || 'Not linked'}</span>
              </p>
              <div className="flex flex-wrap gap-1.5">
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${isConnected && hasGmailReadScope ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' : 'bg-slate-50 dark:bg-slate-800 text-slate-400 border-slate-200 dark:border-slate-700'}`}>
                  {isConnected && hasGmailReadScope ? '✓ Gmail Read' : 'Gmail Read'}
                </span>
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${isConnected && hasGmailScope ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' : 'bg-slate-50 dark:bg-slate-800 text-slate-400 border-slate-200 dark:border-slate-700'}`}>
                  {isConnected && hasGmailScope ? '✓ Gmail Send' : 'Gmail Send'}
                </span>
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${hasPrimaryRefresh ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                  {hasPrimaryRefresh ? '✓ Server Refresh Token' : '1-Hr Browser Only'}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleConnect(settings.monitoredEmail)}
                disabled={isConnecting}
                className="flex-1 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {connectingRole === 'primary' ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />}
                <span>{isConnected ? 'Reconnect Mail Read' : 'Link Mail Read Account'}</span>
              </button>
              {isConnected && (
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900 text-xs font-bold transition-colors cursor-pointer"
                  title="Disconnect Gmail Read Account"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Card 2: Dedicated Google Drive Storage (Certificates, Notices & Orders) */}
          <div className="p-4 rounded-2xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/90 dark:border-slate-700/80 flex flex-col justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-slate-900 dark:text-white uppercase tracking-wide">
                  2. PDF Storage (Google Drive)
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                    isDriveConnected && hasDriveScope
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200'
                      : hasDriveRefresh
                        ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900 dark:text-indigo-200'
                        : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                  }`}
                >
                  {isDriveConnected
                    ? hasDriveScope
                      ? hasDriveRefresh
                        ? 'Connected • Auto-Refresh ✓'
                        : 'Connected (1-Hr Token)'
                      : 'Drive Scope Needed'
                    : hasDriveRefresh
                      ? 'Auto-Refreshing...'
                      : driveConnectedEmail || settings.driveEmail
                        ? 'Link Needed'
                        : 'Not Linked'}
                </span>
              </div>
              <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300 break-all">
                Drive: <span className="font-mono font-bold text-slate-900 dark:text-white">{driveConnectedEmail || settings.driveEmail || connectedEmail || 'Same as Mail / Not linked'}</span>
              </p>
              <div className="flex flex-wrap gap-1.5">
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${isDriveConnected && hasDriveScope ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' : 'bg-slate-50 dark:bg-slate-800 text-slate-400 border-slate-200 dark:border-slate-700'}`}>
                  {isDriveConnected && hasDriveScope ? '✓ Google Drive PDF Vault' : 'Google Drive PDF Vault'}
                </span>
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${hasDriveRefresh ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                  {hasDriveRefresh ? '✓ Server Refresh Token' : '1-Hr Browser Only'}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleConnectDrive(settings.driveEmail)}
                disabled={isConnecting}
                className="flex-1 px-3 py-2 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white text-xs font-bold shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {connectingRole === 'drive' ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <FolderOpen className="h-3.5 w-3.5" />}
                <span>{isDriveConnected ? 'Reconnect Drive Vault' : 'Link Drive Account'}</span>
              </button>
              {isDriveConnected && driveConnectedEmail !== connectedEmail && (
                <button
                  type="button"
                  onClick={handleDisconnectDrive}
                  className="px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900 text-xs font-bold transition-colors cursor-pointer"
                  title="Disconnect Drive Storage Account"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {serverStatus?.hasClientSecret ? (
          <div className="px-3.5 py-2.5 rounded-2xl bg-emerald-100/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-[11px] text-emerald-900 dark:text-emerald-200 flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong>Permanent Offline Auto-Refresh Active:</strong> Ek baar <strong>Link Mail Read Account</strong> / <strong>Link Drive Account</strong> karne par tokens har 1 ghante me server se automatic renew honge.
            </span>
            <span className="text-[10px] font-mono opacity-80">
              Secret: {serverStatus.clientSecretSource === 'env' ? 'Server Env' : 'Encrypted Vault'}
            </span>
          </div>
        ) : serverStatus && !serverStatus.hasClientSecret ? (
          <div className="p-3.5 rounded-2xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-2">
            <div className="text-xs font-bold text-amber-900 dark:text-amber-200">
              Permanent Auto-Refresh Enable Karne Ke Liye OAuth Client Secret Save Karein (1 Baar)
            </div>
            <div className="text-[11px] text-amber-800 dark:text-amber-300">
              Render server par <code className="font-mono font-bold">GOOGLE_OAUTH_CLIENT_SECRET</code> set karein ya yahan paste karein (AES-256 encrypted save hoga):
            </div>
            <div className="flex gap-2">
              <input
                type="password"
                value={clientSecretInput}
                onChange={e => setClientSecretInput(e.target.value)}
                placeholder="GOCSPX-..."
                className="flex-1 h-9 px-3 rounded-xl bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-xs font-mono outline-none"
              />
              <button
                type="button"
                disabled={isSavingSecret}
                onClick={handleSaveClientSecret}
                className="px-3.5 h-9 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {isSavingSecret ? 'Saving...' : 'Save Secret'}
              </button>
            </div>
          </div>
        ) : null}

        {oauthError && (
          <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 space-y-1">
            <div className="font-bold">Gmail OAuth Error: {oauthError}</div>
            <div className="text-[11px] opacity-90">
              Google Cloud Console me OAuth Client <code className="font-mono font-bold">{GOOGLE_CLIENT_ID}</code> ke <strong>Authorized JavaScript origins</strong> me <code className="font-mono font-bold">{typeof window !== 'undefined' ? window.location.origin : 'https://clientifyoffice.netlify.app'}</code> add karein — ya bina Google Cloud Console ke niche wala <strong>24×7 Cloud Apps Script Watcher</strong> use karein.
            </div>
          </div>
        )}
      </section>

      {/* Vault Link Preferences Form */}
      <form
        onSubmit={handleSaveSettings}
        className="bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-5"
      >
        <div>
          <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-indigo-600" />
            <span>Separate Google Drive Account, Folders &amp; Gmail Backup Archive</span>
          </h4>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            GST Certificates (REG-06) aur Notice / Order PDFs aapke select kiye hue Google Drive account me alag-alag folders me save honge.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
              Google Drive Account (Jis Account Me PDF Save Karna Hai)
            </label>
            <div className="flex gap-2">
              <input
                type="email"
                value={settings.driveEmail || ''}
                onChange={e => setSettings(prev => ({ ...prev, driveEmail: e.target.value.trim() }))}
                placeholder="clientifyoffice@gmail.com"
                className="flex-1 h-11 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3.5 rounded-xl text-xs font-medium text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
              <button
                type="button"
                onClick={() => handleConnectDrive(settings.driveEmail)}
                disabled={isConnecting}
                className="px-3.5 h-11 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white text-[11px] font-bold shrink-0 cursor-pointer transition-colors disabled:opacity-50"
              >
                Link Drive Account
              </button>
            </div>
            <p className="text-[11px] text-slate-400">
              Active Drive Vault: <span className="font-mono font-bold text-slate-600 dark:text-slate-300">{driveConnectedEmail || 'Not linked'}</span> (Certificates &amp; Notice/Order PDFs yahan save honge).
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
              Gmail ID for PDF Backup Archive
            </label>
            <input
              type="email"
              value={settings.archiveEmail}
              onChange={e => setSettings(prev => ({ ...prev, archiveEmail: e.target.value.trim() }))}
              placeholder={settings.driveEmail || connectedEmail || 'clientifyoffice@gmail.com'}
              className="w-full h-11 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3.5 rounded-xl text-xs font-medium text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            />
            <p className="text-[11px] text-slate-400">
              Certificate / Notice / Order PDF ki email backup copy is Gmail par bhi bheji jayegi.
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
              GST Certificate Drive Folder
            </label>
            <input
              type="text"
              value={settings.driveFolderName}
              onChange={e => setSettings(prev => ({ ...prev, driveFolderName: e.target.value }))}
              placeholder="Clientify GST Certificates"
              className="w-full h-11 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3.5 rounded-xl text-xs font-medium text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            />
            <p className="text-[11px] text-slate-400">
              REG-06 GST Certificates is folder me alag save honge.
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
              Notices &amp; Orders Drive Folder
            </label>
            <input
              type="text"
              value={settings.noticeDriveFolderName ?? 'Clientify GST Notices & Orders'}
              onChange={e => setSettings(prev => ({ ...prev, noticeDriveFolderName: e.target.value }))}
              placeholder="Clientify GST Notices & Orders"
              className="w-full h-11 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3.5 rounded-xl text-xs font-medium text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            />
            <p className="text-[11px] text-slate-400">
              Sabhi Notices &amp; Orders ke PDFs is alag Drive folder me save honge.
            </p>
          </div>
        </div>

        {/* GST Portal Mail Watcher (Monitored Gmail ID) */}
        <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-4">
          <div>
            <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Mail className="h-4 w-4 text-rose-500" />
              <span>GST Alert Email Watcher (Notice, Order, Return &amp; Challan Mails)</span>
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Jis Gmail ID par aapke parties ke GST Portal ke mails (Notice, Order, Return Filed, Challan Paid) aate hain, us par nazar rakhne ke liye yahan configure karein.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5 md:col-span-2">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
                Monitored Gmail ID (Jis Mail ID par Nazar Rakhna Hai)
              </label>
              <div className="flex gap-2">
                <input
                  type="email"
                  value={settings.monitoredEmail || ''}
                  onChange={e => setSettings(prev => ({ ...prev, monitoredEmail: e.target.value.trim() }))}
                  placeholder={connectedEmail || 'ca.alerts@gmail.com'}
                  className="flex-1 h-11 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3.5 rounded-xl text-xs font-medium text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => handleConnect(settings.monitoredEmail)}
                  disabled={isConnecting}
                  className="px-3.5 h-11 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white text-[11px] font-bold shrink-0 cursor-pointer transition-colors"
                >
                  Link This Mail
                </button>
              </div>
              <p className="text-[11px] text-slate-400">
                Active OAuth Inbox: <span className="font-mono font-bold text-slate-600 dark:text-slate-300">{connectedEmail || 'Not linked'}</span> (Alag mail watch karna ho to email daal kar &quot;Link This Mail&quot; dabayein).
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
                Mail Scan Window (Days)
              </label>
              <select
                value={settings.monitorLookbackDays || 45}
                onChange={e => setSettings(prev => ({ ...prev, monitorLookbackDays: Number(e.target.value) || 45 }))}
                className="w-full h-11 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3.5 rounded-xl text-xs font-bold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              >
                <option value={7}>Last 7 Days</option>
                <option value={15}>Last 15 Days</option>
                <option value={30}>Last 30 Days</option>
                <option value={45}>Last 45 Days</option>
                <option value={90}>Last 90 Days</option>
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
              GST Sender Domains / Filter (Comma Separated)
            </label>
            <input
              type="text"
              value={settings.monitorSenderFilter || ''}
              onChange={e => setSettings(prev => ({ ...prev, monitorSenderFilter: e.target.value }))}
              placeholder="gst.gov.in, cbic-gst.gov.in"
              className="w-full h-10 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3.5 rounded-xl text-xs font-mono text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            />
          </div>

          <div className="space-y-2.5">
            <label className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 cursor-pointer">
              <div>
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  Auto-Update GST Return Status &amp; Challan Paid from Gmail Alerts
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Jab bhi kisi party ka GSTR-1 / 3B / CMP-08 / GSTR-4 / GSTR-9 filing ya Challan paid ka mail aaye, status app me auto update ho jayega.
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.autoSyncReturnMails ?? true}
                onChange={e => setSettings(prev => ({ ...prev, autoSyncReturnMails: e.target.checked }))}
                className="h-4 w-4 text-indigo-600 rounded focus:ring-indigo-500 ml-3 shrink-0"
              />
            </label>

            <label className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 cursor-pointer">
              <div>
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  Auto-Attach PDF from Notice / Order Mails when Fetching
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Email ke saath aaya hua Notice ya Order PDF extract aur Vault me save karega (Order aane par purana Notice delete hoga).
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.autoDownloadMailPdfs ?? true}
                onChange={e => setSettings(prev => ({ ...prev, autoDownloadMailPdfs: e.target.checked }))}
                className="h-4 w-4 text-indigo-600 rounded focus:ring-indigo-500 ml-3 shrink-0"
              />
            </label>
            <label className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 cursor-pointer">
              <div className="space-y-1">
                <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-2 flex-wrap">
                  <span>App-Open Only Incremental Gmail &amp; Socket Watcher (Har 10 Min Sirf Jab App Open Ho)</span>
                  {Number(settings.lastMailCheckedAt || 0) > 0 && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300">
                      Last Check: {new Date(Number(settings.lastMailCheckedAt)).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Jab app band ya idle rahegi to zero hits honge (server aaram se sleep ho jayega). App open karte hi last check timestamp se abhi tak ke naye mails scan honge, aur app khule rehne par har 10 min me sirf naye mails check karega.
                </div>
                {Number(settings.lastMailCheckedAt || 0) > 0 && (
                  <button
                    type="button"
                    onClick={e => {
                      e.preventDefault();
                      resetLastMailCheckedCursor().then(() => {
                        setSettings(prev => ({ ...prev, lastMailCheckedAt: 0, lastMailCheckedEmail: '' }));
                        toast.info('Mail scan cursor reset — next scan will check full lookback window.');
                      });
                    }}
                    className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                  >
                    Reset Cursor (Agli baar full {settings.monitorLookbackDays || 45} days scan karein)
                  </button>
                )}
              </div>
              <input
                type="checkbox"
                checked={settings.autoBackgroundMailWatch ?? true}
                onChange={e => setSettings(prev => ({ ...prev, autoBackgroundMailWatch: e.target.checked }))}
                className="h-4 w-4 text-indigo-600 rounded focus:ring-indigo-500 ml-3 shrink-0"
              />
            </label>

            {/* 24x7 Cloud Apps Script Watcher (Optional — Disable for App-Open Only / Free Render Sleep) */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-slate-900 to-indigo-950 text-white border border-indigo-500/30 space-y-3 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Clock className="h-4 w-4 text-emerald-400" />
                    <span className="text-xs font-black tracking-wide uppercase">
                      Optional: 24×7 Cloud Gmail Watcher (App Band Hone Par Bhi Server Hit Karega)
                    </span>
                    {settings.lastWebhookSyncAt ? (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                        Active • Last Sync {new Date(settings.lastWebhookSyncAt).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                      </span>
                    ) : settings.mailWebhookToken ? (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-200 border border-amber-400/30">
                        Token Ready — Trigger Pending
                      </span>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    Google ke Cloud par har 10 minute me chalega: <strong>Return &amp; Challan</strong> seedha database me auto-update honge, aur <strong>Notice / Order PDFs</strong> seedhe <strong>{settings.noticeDriveFolderName || 'Clientify GST Notices & Orders'}</strong> Drive folder me save hokar <strong>Notice &amp; Mail Inbox</strong> me review ke liye aa jayenge.
                  </p>
                  {settings.lastWebhookSummary && (
                    <p className="text-[10px] font-mono text-emerald-300">
                      Last 24×7 Run: {settings.lastWebhookSummary}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleGenerateCloudScript(false)}
                    disabled={isGeneratingScript}
                    className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {isGeneratingScript ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
                    <span>{webhookScriptData ? 'Refresh 10-Min Script' : 'Generate 10-Min Apps Script'}</span>
                  </button>
                  {webhookScriptData && (
                    <button
                      type="button"
                      onClick={() => handleGenerateCloudScript(true)}
                      disabled={isGeneratingScript}
                      className="px-2.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-[11px] font-bold transition-colors cursor-pointer"
                      title="Generate new secret webhook token (invalidates previous script)"
                    >
                      Rotate Key
                    </button>
                  )}
                </div>
              </div>

              {webhookScriptData && (
                <div className="space-y-2.5 pt-2 border-t border-white/10">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
                    <span>
                      Webhook URL: <code className="text-emerald-300 font-mono">{webhookScriptData.webhookUrl}</code>
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyAppsScript}
                      className="px-3 py-1 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Copy className="h-3 w-3" />
                      <span>{copiedScript ? 'Copied!' : 'Copy Full Script'}</span>
                    </button>
                  </div>

                  <textarea
                    readOnly
                    value={webhookScriptData.appsScriptCode}
                    rows={7}
                    className="w-full rounded-xl bg-slate-950/90 border border-white/15 p-3 text-[11px] font-mono text-emerald-200 outline-none select-all"
                  />

                  <div className="text-[11px] text-slate-300 space-y-0.5 bg-white/5 rounded-xl p-2.5">
                    <div className="font-bold text-white">Setup Steps (Sirf 1 Baar Karna Hai):</div>
                    <div>1. Apne Gmail account se <a href="https://script.google.com" target="_blank" rel="noopener noreferrer" className="underline text-emerald-300 font-bold">script.google.com</a> kholein → <strong>New Project</strong> click karein.</div>
                    <div>2. Purana code hata kar upar wala copied script paste karein aur <strong>Save (Ctrl+S)</strong> dabayein.</div>
                    <div>3. Function dropdown me <code className="text-emerald-300">installEvery10MinTrigger</code> select karke <strong>Run</strong> dabayein → Google Permissions (Gmail + Drive) <strong>Allow</strong> karein.</div>
                    <div>4. Done! Ab laptop/browser band hone par bhi har 10 min me automatic watch &amp; update chalega.</div>
                    <div className="pt-1 text-amber-300 font-semibold">
                      Render Free Hours Save Tip: Agar aap chahte hain ki app band hone par Render par koi 10-min background hit na ho (taaki 750 free hours pure mahine chalein), to script.google.com par <code>disable24x7Triggers()</code> run karke 24×7 trigger band rakhein — upar wala App-Open Incremental Watcher akela kaafi hai.
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/70 dark:border-indigo-800/60 text-[11px] text-indigo-900 dark:text-indigo-200 space-y-1">
              <div className="font-bold">Mail Par Nazar Rakhne Ke Liye 3-Step Link Guide:</div>
              <div>1. Upar <strong>Monitored Gmail ID</strong> daal kar <strong>Link This Mail</strong> (ya <strong>Connect Gmail Account</strong>) dabayein.</div>
              <div>2. Google sign-in popup me <strong>Google Drive</strong>, <strong>Gmail Read</strong>, aur <strong>Gmail Send</strong> permissions Allow karein.</div>
              <div>3. <strong>Save Gmail Vault Settings</strong> click karein — ab app background me mail watch karegi, aur <strong>Notice &amp; Mail Inbox</strong> se ek click me PDF + Order/Notice import kar sakte hain.</div>
            </div>
          </div>
        </div>

        <div className="space-y-2.5 pt-1">
          <label className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 cursor-pointer">
            <div>
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                Auto-Save GST Certificates &amp; Notices/Orders to Separate Google Drive Folders
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Certificates ko <strong>{settings.driveFolderName || 'Clientify GST Certificates'}</strong> me aur Notice/Order PDFs ko <strong>{settings.noticeDriveFolderName || 'Clientify GST Notices & Orders'}</strong> me alag save karta hai (Order aane par purana Notice hata kar Order save hota hai).
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.autoSaveToDrive}
              onChange={e => setSettings(prev => ({ ...prev, autoSaveToDrive: e.target.checked }))}
              className="h-4 w-4 text-indigo-600 rounded focus:ring-indigo-500 ml-3 shrink-0"
            />
          </label>

          <label className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 cursor-pointer">
            <div>
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                Auto-Send Certificate, Notice &amp; Order PDF Copy to Configured Gmail Address
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Emails a copy with the PDF attachment + Google Drive link to your archive Gmail address for anytime backup (Default: OFF — band rakhein agar backup mail nahi chahiye).
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(settings.autoSendToGmail)}
              onChange={e => setSettings(prev => ({ ...prev, autoSendToGmail: e.target.checked }))}
              className="h-4 w-4 text-indigo-600 rounded focus:ring-indigo-500 ml-3 shrink-0"
            />
          </label>

          <label className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 cursor-pointer">
            <div>
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                Send Google Drive Shared Folder Invitation Email (&ldquo;invited you to contribute&rdquo;)
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Default: OFF (Band) — 24×7 Apps Script silent mode (<code>sendNotificationEmail=false</code>) aur 1-time editor check use karta hai taaki bar-bar &ldquo;has invited you to contribute to the following shared folder&rdquo; mail na aaye.
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(settings.sendDriveShareEmail)}
              onChange={e => setSettings(prev => ({ ...prev, sendDriveShareEmail: e.target.checked }))}
              className="h-4 w-4 text-indigo-600 rounded focus:ring-indigo-500 ml-3 shrink-0"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div className="flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400 max-w-md">
            <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
            <span>
              App Vault me local copy hamesha safe rahegi; Google Drive &amp; Gmail APIs enabled hone par cloud links bhi automatic jud jaate hain.
            </span>
          </div>

          <button
            type="submit"
            disabled={isSaving}
            className="px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-sm transition-all cursor-pointer disabled:opacity-50"
          >
            {isSaving ? 'Saving...' : 'Save Gmail Vault Settings'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default GoogleVaultSettingsPanel;
