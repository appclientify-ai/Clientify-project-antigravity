import React, { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Client } from '../types';
import { api } from '../services/api';
import {
  ALL_GOOGLE_SCOPES,
  connectGoogleWithScopes,
  ensureFreshGoogleSlot,
  getGoogleAccessToken,
  getGoogleVaultSettingsLocal,
  hasGoogleScope,
  hasServerRefreshToken,
} from '../services/googleWorkspace';
import { scanGstMailboxAndSyncReturns } from '../services/gstMailSyncService';
import { toast } from 'sonner';
import FaIcon from './FaIcon';

const LAST_AUTO_MAIL_SYNC_KEY = 'clientify_last_return_mail_sync_ts';
const AUTO_SYNC_COOLDOWN_MS = 2 * 60 * 1000; // 2 minutes

interface ReturnMailSyncButtonProps {
  clients: Client[];
  onSynced?: () => void;
  silentOnly?: boolean;
  label?: string;
}

export const ReturnMailSyncButton: React.FC<ReturnMailSyncButtonProps> = ({
  clients,
  onSynced,
  silentOnly = false,
  label = 'Sync Return Mails Now',
}) => {
  const queryClient = useQueryClient();
  const [isSyncing, setIsSyncing] = useState(false);

  const runSync = async (interactive: boolean) => {
    if (clients.length === 0) return;
    setIsSyncing(true);
    try {
      if (interactive && (!getGoogleAccessToken() || !hasGoogleScope('gmail.readonly'))) {
        const settings = getGoogleVaultSettingsLocal();
        await connectGoogleWithScopes(
          ALL_GOOGLE_SCOPES,
          'consent',
          settings.monitoredEmail || undefined
        );
      }

      const litigation = await api.getLitigationRecords().catch(() => []);
      const res = await scanGstMailboxAndSyncReturns({
        clients,
        litigation,
        autoApplyReturns: true,
      });

      sessionStorage.setItem(LAST_AUTO_MAIL_SYNC_KEY, String(Date.now()));
      if (res.returnsUpdated > 0 || res.challansLogged > 0) {
        queryClient.invalidateQueries();
        onSynced?.();
        toast.success(
          `Gmail Auto-Sync: Updated ${res.returnsUpdated} Return(s) & ${res.challansLogged} Challan(s)! Check Notice & Mail Inbox to send client updates.`
        );
      } else if (interactive) {
        toast.info('Gmail checked — koi naya GSTR filing ya Challan paid mail nahi mila.');
      }
    } catch (err: any) {
      if (interactive) {
        toast.error(err?.message || 'Gmail Return Sync failed');
      }
    } finally {
      setIsSyncing(false);
    }
  };

  // Optional silent auto-sync when page opens & Gmail Watch is already authorized
  useEffect(() => {
    if (clients.length === 0) return;
    const settings = getGoogleVaultSettingsLocal();
    if (!(settings.autoSyncReturnMails ?? true)) return;

    const lastTs = Number(sessionStorage.getItem(LAST_AUTO_MAIL_SYNC_KEY) || 0);
    if (Date.now() - lastTs < AUTO_SYNC_COOLDOWN_MS) return;

    (async () => {
      if (!getGoogleAccessToken() && hasServerRefreshToken('primary')) {
        await ensureFreshGoogleSlot('primary');
      }
      if (!getGoogleAccessToken() || !hasGoogleScope('gmail.readonly')) return;
      sessionStorage.setItem(LAST_AUTO_MAIL_SYNC_KEY, String(Date.now()));
      runSync(false);
    })();
  }, [clients.length]);

  if (silentOnly) {
    return null;
  }

  return (
    <button
      type="button"
      disabled={isSyncing}
      onClick={() => runSync(true)}
      title="Scan monitored Gmail inbox to auto-update GSTR Return & Challan Paid statuses"
      className="h-9 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:hover:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 disabled:opacity-60 whitespace-nowrap"
    >
      <FaIcon className={`fas ${isSyncing ? 'fa-circle-notch fa-spin' : 'fa-envelope-open-text'} text-[11px]`} />
      <span>{isSyncing ? 'Syncing Mail...' : label}</span>
    </button>
  );
};

export default ReturnMailSyncButton;
