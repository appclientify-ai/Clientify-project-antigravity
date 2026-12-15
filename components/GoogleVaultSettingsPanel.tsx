import React, { useState, useEffect } from 'react';
import {
  ALL_GOOGLE_SCOPES,
  clearGoogleSession,
  connectGoogleWithScopes,
  getGoogleAccessToken,
  getGoogleAccountEmail,
  getGoogleVaultSettingsLocal,
  hasGoogleScope,
  loadGoogleVaultSettings,
  saveGoogleVaultSettings,
} from '../services/googleWorkspace';
import { GoogleVaultSettings } from '../types';
import { CheckCircle2, FolderOpen, Globe, LogOut, Mail, RefreshCw, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';

interface GoogleVaultSettingsPanelProps {
  onShowMessage?: (msg: { type: 'success' | 'error'; text: string }) => void;
}

export const GoogleVaultSettingsPanel: React.FC<GoogleVaultSettingsPanelProps> = ({ onShowMessage }) => {
  const [settings, setSettings] = useState<GoogleVaultSettings>(getGoogleVaultSettingsLocal());
  const [connectedEmail, setConnectedEmail] = useState<string | null>(getGoogleAccountEmail());
  const [isConnected, setIsConnected] = useState<boolean>(Boolean(getGoogleAccessToken()));
  const [hasDriveScope, setHasDriveScope] = useState<boolean>(hasGoogleScope('drive.file'));
  const [hasGmailScope, setHasGmailScope] = useState<boolean>(hasGoogleScope('gmail.send'));
  const [hasGmailReadScope, setHasGmailReadScope] = useState<boolean>(hasGoogleScope('gmail.readonly'));
  const [isConnecting, setIsConnecting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const refreshAuthStatus = () => {
    setIsConnected(Boolean(getGoogleAccessToken()));
    setConnectedEmail(getGoogleAccountEmail());
    setHasDriveScope(hasGoogleScope('drive.file'));
    setHasGmailScope(hasGoogleScope('gmail.send'));
    setHasGmailReadScope(hasGoogleScope('gmail.readonly'));
  };

  useEffect(() => {
    refreshAuthStatus();
    loadGoogleVaultSettings().then(loaded => {
      setSettings(loaded);
    });
  }, []);

  const handleConnect = async (preferredEmail?: string) => {
    setIsConnecting(true);
    try {
      const hint = preferredEmail || settings.monitoredEmail || undefined;
      const auth = await connectGoogleWithScopes(ALL_GOOGLE_SCOPES, 'consent', hint);
      refreshAuthStatus();
      const nextEmail = auth.email || settings.archiveEmail;
      const updated = await saveGoogleVaultSettings({
        ...settings,
        connectedEmail: auth.email || '',
        archiveEmail: settings.archiveEmail || auth.email || '',
        monitoredEmail: settings.monitoredEmail || auth.email || '',
      });
      setSettings(updated);
      toast.success(nextEmail ? `Connected Gmail account: ${nextEmail}` : 'Google account connected!');
      onShowMessage?.({ type: 'success', text: `Gmail & Drive linked (${nextEmail || 'Active OAuth'})` });
    } catch (err: any) {
      const msg = err?.message || 'Failed to connect Gmail / Google account.';
      toast.error(msg);
      onShowMessage?.({ type: 'error', text: msg });
    } finally {
      setIsConnecting(false);
    }
  };

  const handleDisconnect = () => {
    clearGoogleSession();
    refreshAuthStatus();
    toast.info('Google / Gmail account disconnected.');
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

  return (
    <div className="max-w-3xl space-y-6 animate-in slide-in-from-bottom-4 duration-300">
      {/* Connected Gmail / Google Account Banner */}
      <section
        className={`p-6 rounded-3xl border transition-all ${
          isConnected && (hasDriveScope || hasGmailScope)
            ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800/60'
            : 'bg-slate-50/80 dark:bg-slate-800/40 border-slate-200/80 dark:border-slate-800'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div
              className={`h-12 w-12 rounded-2xl flex items-center justify-center shrink-0 shadow-sm ${
                isConnected && (hasDriveScope || hasGmailScope)
                  ? 'bg-emerald-600 text-white'
                  : 'bg-indigo-600 text-white'
              }`}
            >
              {isConnected && (hasDriveScope || hasGmailScope) ? (
                <CheckCircle2 className="h-6 w-6" />
              ) : (
                <Mail className="h-6 w-6" />
              )}
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-black text-slate-900 dark:text-white tracking-tight">
                  Gmail &amp; Google Drive Vault (Certificates, Notices &amp; Orders)
                </h3>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                    isConnected && (hasDriveScope || hasGmailScope)
                      ? 'bg-emerald-200/80 text-emerald-900 dark:bg-emerald-900 dark:text-emerald-200'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                  }`}
                >
                  {isConnected
                    ? (hasDriveScope || hasGmailScope ? 'Connected' : 'Re-auth Needed')
                    : (connectedEmail ? 'Session Expired — Reconnect' : 'Not Connected')}
                </span>
              </div>
              <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                {connectedEmail
                  ? `Linked Gmail Account: ${connectedEmail}${!isConnected ? ' (Token expire ho gaya hai — Reconnect par click karein)' : ''}`
                  : 'Connect your Gmail account to auto-save GST Certificates (REG-06) and Notice / Order PDFs in separate Google Drive folders, and monitor incoming GST alert mails.'}
              </p>
              {isConnected && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${hasDriveScope ? 'bg-white/80 dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' : 'bg-slate-100 text-slate-400 border-slate-200'}`}>
                    {hasDriveScope ? '✓ Google Drive' : 'Google Drive'}
                  </span>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${hasGmailScope ? 'bg-white/80 dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' : 'bg-slate-100 text-slate-400 border-slate-200'}`}>
                    {hasGmailScope ? '✓ Gmail Send' : 'Gmail Send'}
                  </span>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${hasGmailReadScope ? 'bg-white/80 dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                    {hasGmailReadScope ? '✓ Gmail Inbox Monitor' : 'Reconnect for Inbox Monitor'}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleConnect()}
              disabled={isConnecting}
              className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-sm transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {isConnecting ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Globe className="h-3.5 w-3.5" />}
              <span>
                {isConnected
                  ? hasGmailReadScope
                    ? 'Reconnect / Switch Gmail'
                    : 'Grant Inbox Monitor Permission'
                  : 'Connect Gmail Account'}
              </span>
            </button>

            {isConnected && (
              <button
                type="button"
                onClick={handleDisconnect}
                className="px-3 py-2.5 rounded-xl bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900 text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer"
                title="Disconnect Google Account"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Disconnect</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Vault Link Preferences Form */}
      <form
        onSubmit={handleSaveSettings}
        className="bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-5"
      >
        <div>
          <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-indigo-600" />
            <span>Separate Google Drive Folders &amp; Gmail Backup Archive</span>
          </h4>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            GST Certificates (REG-06) aur Notice / Order PDFs dono Google Drive me alag-alag folders me save honge aur direct link client/litigation record par jud jayega.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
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

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
              Gmail ID for PDF Backup Archive
            </label>
            <input
              type="email"
              value={settings.archiveEmail}
              onChange={e => setSettings(prev => ({ ...prev, archiveEmail: e.target.value.trim() }))}
              placeholder={connectedEmail || 'office.firm@gmail.com'}
              className="w-full h-11 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3.5 rounded-xl text-xs font-medium text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            />
            <p className="text-[11px] text-slate-400">
              Certificate / Notice / Order PDF ki copy is Gmail par bhi archive hogi.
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
              <div>
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  Auto-Watch Gmail Inbox in Background (Har 15 Min Jab App Open Rahe)
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  App open hote hi aur har 15 min me Gmail check karke naye Return/Challan auto-update karega aur naye Notice/Order mail aane par alert dega.
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.autoBackgroundMailWatch ?? true}
                onChange={e => setSettings(prev => ({ ...prev, autoBackgroundMailWatch: e.target.checked }))}
                className="h-4 w-4 text-indigo-600 rounded focus:ring-indigo-500 ml-3 shrink-0"
              />
            </label>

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
                Emails a copy with the PDF attachment + Google Drive link to your archive Gmail address for anytime backup.
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.autoSendToGmail}
              onChange={e => setSettings(prev => ({ ...prev, autoSendToGmail: e.target.checked }))}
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
