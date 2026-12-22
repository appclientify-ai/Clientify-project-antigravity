import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Client, LitigationCategory, LitigationRecord, LitigationStatus } from '../../types';
import { api } from '../../services/api';
import {
  clearProcessedGstMailIds,
  connectGoogleWithScopes,
  ALL_GOOGLE_SCOPES,
  ensureFreshGoogleSlot,
  getGoogleAccessToken,
  getGoogleAccountEmail,
  getGoogleVaultSettingsLocal,
  getLastMailCheckedCursorLocal,
  hasGoogleScope,
  hasServerRefreshToken,
  loadGoogleVaultSettings,
  markGstMailIdsProcessed,
  saveGoogleVaultSettings,
} from '../../services/googleWorkspace';
import {
  applyChallanLogToPendingReturn,
  ChallanReturnMailLogItem,
  CHALLAN_AND_RETURN_MAIL_LOG_KEY,
  clearReturnMailLogEntries,
  dedupeNoticeQueueItems,
  GstMailQueueItem,
  loadCloudMailQueueItems,
  notifyMailSyncUpdates,
  removeReturnMailLogEntry,
  scanGstMailboxAndSyncReturns,
  syncLitigationEmailItem,
} from '../../services/gstMailSyncService';
import { getStatusLabel } from '../Compliance/GSTReturn/filinglogic/MonthlyFilingLogic';
import { cleanDailyReturnFiledLogs, dedupeReturnChallanLogList, getQuarterMetaForMonth } from '../../shared/gstPortalParser';
import { syncDeadlineToGoogleCalendar } from '../../services/googleCalendar';
import { formatDate } from '../../dateUtils';
import { toast } from 'sonner';
import FaIcon from '../../components/FaIcon';

interface NoticeMailInboxProps {
  onViewChange?: (view: any) => void;
}

/** Formats finite numeric INR values safely; returns null for missing, null, or invalid values. */
function formatInrAmount(val: unknown): string | null {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val.toLocaleString('en-IN');
  }
  if (typeof val === 'string' && val.trim() !== '') {
    const num = Number(val.replace(/,/g, ''));
    if (Number.isFinite(num)) return num.toLocaleString('en-IN');
  }
  return null;
}

/** Formats a mail's received date & time cleanly for display in tables and cards. */
function formatMailDateTime(params: {
  internalDate?: number | string | null;
  dateHeader?: string | null;
  fallbackDate?: string | null;
  syncedAt?: string | null;
}): { dateText: string; timeText: string } {
  const epoch = Number(params.internalDate);
  if (Number.isFinite(epoch) && epoch > 0) {
    const d = new Date(epoch);
    if (!isNaN(d.getTime())) {
      return {
        dateText: formatDate(d),
        timeText: d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
    }
  }
  if (params.dateHeader) {
    const d = new Date(params.dateHeader);
    if (!isNaN(d.getTime())) {
      return {
        dateText: formatDate(d),
        timeText: d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
    }
  }
  if (params.fallbackDate) {
    const formatted = formatDate(params.fallbackDate);
    if (formatted !== '---') {
      let timeText = '';
      if (params.syncedAt) {
        const sd = new Date(params.syncedAt);
        if (!isNaN(sd.getTime())) {
          timeText = sd.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        }
      }
      return { dateText: formatted, timeText };
    }
  }
  if (params.syncedAt) {
    const d = new Date(params.syncedAt);
    if (!isNaN(d.getTime())) {
      return {
        dateText: formatDate(d),
        timeText: d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
    }
  }
  return { dateText: '—', timeText: '' };
}

export const NoticeMailInbox: React.FC<NoticeMailInboxProps> = ({ onViewChange }) => {
  const queryClient = useQueryClient();

  const [clients, setClients] = useState<Client[]>([]);
  const [litigation, setLitigation] = useState<LitigationRecord[]>([]);
  const [queueItems, setQueueItems] = useState<GstMailQueueItem[]>([]);
  const [recentLogs, setRecentLogs] = useState<ChallanReturnMailLogItem[]>([]);

  const [activeTab, setActiveTab] = useState<'notices' | 'returns'>('notices');
  const [showProcessed, setShowProcessed] = useState(false);
  const [includeAllMail, setIncludeAllMail] = useState(false);
  const [lookbackDays, setLookbackDays] = useState<number>(
    getGoogleVaultSettingsLocal().monitorLookbackDays || 45
  );
  const [search, setSearch] = useState('');
  const [returnTypeFilter, setReturnTypeFilter] = useState<string>('ALL');
  const [noticeTypeFilter, setNoticeTypeFilter] = useState<string>('ALL');

  const [isScanning, setIsScanning] = useState(false);
  const [isFetchingAll, setIsFetchingAll] = useState(false);
  const [syncingMailId, setSyncingMailId] = useState<string | null>(null);
  const [applyingLogId, setApplyingLogId] = useState<string | null>(null);
  const [calendarSyncingId, setCalendarSyncingId] = useState<string | null>(null);
  const [autoHideFiledChallans, setAutoHideFiledChallans] = useState<boolean>(
    getGoogleVaultSettingsLocal().autoHideFiledChallans ?? false
  );
  const [filingMaps, setFilingMaps] = useState<{
    monthly: Record<string, Record<string, any>>;
    quarterly: Record<string, Record<string, any>>;
    composition: Record<string, Record<string, any>>;
  }>({ monthly: {}, quarterly: {}, composition: {} });
  const [scanSummary, setScanSummary] = useState<{
    returnsUpdated: number;
    challansLogged: number;
    scannedAt?: string;
    scanMode?: 'incremental' | 'full';
  } | null>(null);
  const [mailCursorMs, setMailCursorMs] = useState<number>(() => getLastMailCheckedCursorLocal().timestamp);

  // Per-mail manual overrides (Client, Category, Target Status)
  const [overrides, setOverrides] = useState<
    Record<
      string,
      {
        clientId?: string;
        targetCategory?: LitigationCategory;
        targetStatus?: LitigationStatus;
      }
    >
  >({});

  const [vaultSettings, setVaultSettings] = useState(getGoogleVaultSettingsLocal());
  const [, setAuthRevision] = useState(0);
  const isGoogleConnected = Boolean(getGoogleAccessToken());
  const hasReadScope = hasGoogleScope('gmail.readonly');
  const hasPrimaryAutoRefresh = hasServerRefreshToken('primary');

  useEffect(() => {
    const onSessionChange = () => setAuthRevision(r => r + 1);
    window.addEventListener('clientify_google_session_changed', onSessionChange);
    return () => window.removeEventListener('clientify_google_session_changed', onSessionChange);
  }, []);

  const loadBaseData = useCallback(async () => {
    const [cList, lList, logs, monthlyRes, quarterlyRes, compRes] = await Promise.all([
      api.getClients().catch(() => []),
      api.getLitigationRecords().catch(() => []),
      api.getAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY).catch(() => []),
      api.getAppData('clientify_monthly_filing_v3').catch(() => ({})),
      api.getAppData('clientify_quarterly_filing_v3').catch(() => ({})),
      api.getAppData('clientify_composition_filing_v3').catch(() => ({})),
    ]);
    setClients(cList || []);
    setLitigation(lList || []);
    setFilingMaps({
      monthly: monthlyRes && typeof monthlyRes === 'object' ? monthlyRes : {},
      quarterly: quarterlyRes && typeof quarterlyRes === 'object' ? quarterlyRes : {},
      composition: compRes && typeof compRes === 'object' ? compRes : {},
    });
    if (Array.isArray(logs)) {
      const cleanedLogs = cleanDailyReturnFiledLogs(logs.filter(Boolean), Date.now(), {
        monthlyExisting: monthlyRes,
        quarterlyExisting: quarterlyRes,
        compExisting: compRes,
      });
      setRecentLogs(cleanedLogs);
      if (cleanedLogs.length < logs.filter(Boolean).length) {
        api.saveAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY, cleanedLogs).catch(() => {});
      }
    }
    const loadedVault = await loadGoogleVaultSettings();
    setVaultSettings(loadedVault);
    setAutoHideFiledChallans(loadedVault.autoHideFiledChallans ?? false);
    if (loadedVault.monitorLookbackDays) {
      setLookbackDays(loadedVault.monitorLookbackDays);
    }
    const cloudQueued = await loadCloudMailQueueItems({
      clients: cList || [],
      litigation: lList || [],
    }).catch(() => []);
    if (cloudQueued.length > 0) {
      setQueueItems(dedupeNoticeQueueItems(cloudQueued));
    }
    return { cList: cList || [], lList: lList || [] };
  }, []);

  const handleScanMailbox = useCallback(
    async (silent = false, forceFullLookback = false) => {
      setIsScanning(true);
      try {
        const { cList, lList } =
          clients.length > 0
            ? { cList: clients, lList: litigation }
            : await loadBaseData();

        const res = await scanGstMailboxAndSyncReturns({
          clients: cList,
          litigation: lList,
          lookbackDays,
          includeAllMail,
          autoApplyReturns: vaultSettings.autoSyncReturnMails ?? true,
          includeProcessed: showProcessed,
          forceFullLookback,
        });

        const [mMap, qMap, cMap] = await Promise.all([
          api.getAppData('clientify_monthly_filing_v3').catch(() => ({})),
          api.getAppData('clientify_quarterly_filing_v3').catch(() => ({})),
          api.getAppData('clientify_composition_filing_v3').catch(() => ({})),
        ]);
        const nextFilingMaps = {
          monthly: mMap && typeof mMap === 'object' ? mMap : {},
          quarterly: qMap && typeof qMap === 'object' ? qMap : {},
          composition: cMap && typeof cMap === 'object' ? cMap : {},
        };
        setFilingMaps(nextFilingMaps);
        setQueueItems(dedupeNoticeQueueItems(res.queueItems));
        const rawResLogs = Array.isArray(res.recentLogs) ? res.recentLogs.filter(Boolean) : [];
        const cleanedResLogs = cleanDailyReturnFiledLogs(rawResLogs, Date.now(), {
          monthlyExisting: nextFilingMaps.monthly,
          quarterlyExisting: nextFilingMaps.quarterly,
          compExisting: nextFilingMaps.composition,
        });
        setRecentLogs(cleanedResLogs);
        if (cleanedResLogs.length < rawResLogs.length) {
          api.saveAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY, cleanedResLogs).catch(() => {});
        }
        if (res.checkedToMs > 0) setMailCursorMs(res.checkedToMs);
        setScanSummary({
          returnsUpdated: res.returnsUpdated,
          challansLogged: res.challansLogged,
          scannedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          scanMode: res.scanMode,
        });

        queryClient.invalidateQueries();

        if (!silent) {
          const pendingCnt = dedupeNoticeQueueItems(res.queueItems).filter(x => !x.isProcessed).length;
          const litPart = res.litUpdated > 0 ? `, ${res.litUpdated} Notice/Appeal Update(s)` : '';
          const regPart = res.regUpdated > 0 ? `, ${res.regUpdated} Reg Update(s)` : '';
          const gstr10Part = res.gstr10Created > 0 ? `, ${res.gstr10Created} GSTR-10 Work Task(s)` : '';
          const modeLabel = res.scanMode === 'incremental' ? 'Incremental scan' : `Full ${lookbackDays}d scan`;
          toast.success(
            `${modeLabel} complete: ${pendingCnt} Pending Review, ${res.returnsUpdated} Return(s), ${res.challansLogged} Challan(s)${litPart}${regPart}${gstr10Part} auto-synced.`
          );
        } else if (res.returnsUpdated > 0 || res.challansLogged > 0 || res.regUpdated > 0 || res.gstr10Created > 0 || res.litUpdated > 0) {
          toast.success(
            `Auto-synced ${res.returnsUpdated} Return(s), ${res.challansLogged} Challan(s)${res.litUpdated > 0 ? `, ${res.litUpdated} Notice/Appeal` : ''}${res.regUpdated > 0 ? `, ${res.regUpdated} Reg` : ''}${res.gstr10Created > 0 ? `, ${res.gstr10Created} GSTR-10` : ''} from Gmail!`
          );
        }
      } catch (err: any) {
        if (!silent) {
          toast.error(err?.message || 'Failed to scan Gmail inbox');
        }
      } finally {
        setIsScanning(false);
      }
    },
    [
      clients,
      litigation,
      loadBaseData,
      lookbackDays,
      includeAllMail,
      showProcessed,
      vaultSettings.autoSyncReturnMails,
      queryClient,
    ]
  );

  useEffect(() => {
    let cancelled = false;
    loadBaseData().then(async ({ cList, lList }) => {
      if (cancelled) return;
      const loadedSettings = await loadGoogleVaultSettings().catch(() => getGoogleVaultSettingsLocal());
      if (cancelled) return;
      const latestCursor = Math.max(
        getLastMailCheckedCursorLocal().timestamp,
        Number(loadedSettings.lastMailCheckedAt || 0)
      );
      if (latestCursor > 0) setMailCursorMs(latestCursor);

      if (!getGoogleAccessToken()) {
        await ensureFreshGoogleSlot('primary').catch(() => null);
      }
      if (cancelled) return;
      // Avoid redundant Gmail hit if App-Open Watcher already checked < 2 minutes ago
      const recentlyChecked = latestCursor > 0 && Date.now() - latestCursor < 120_000;
      if (!recentlyChecked && getGoogleAccessToken() && hasGoogleScope('gmail.readonly')) {
        scanGstMailboxAndSyncReturns({
          clients: cList,
          litigation: lList,
          lookbackDays,
          includeAllMail,
          autoApplyReturns: getGoogleVaultSettingsLocal().autoSyncReturnMails ?? true,
        })
          .then(async res => {
            if (cancelled) return;
            const [mMap, qMap, cMap] = await Promise.all([
              api.getAppData('clientify_monthly_filing_v3').catch(() => ({})),
              api.getAppData('clientify_quarterly_filing_v3').catch(() => ({})),
              api.getAppData('clientify_composition_filing_v3').catch(() => ({})),
            ]);
            if (cancelled) return;
            const nextFilingMaps = {
              monthly: mMap && typeof mMap === 'object' ? mMap : {},
              quarterly: qMap && typeof qMap === 'object' ? qMap : {},
              composition: cMap && typeof cMap === 'object' ? cMap : {},
            };
            setFilingMaps(nextFilingMaps);
            setQueueItems(dedupeNoticeQueueItems(res.queueItems));
            const rawResLogs = Array.isArray(res.recentLogs) ? res.recentLogs.filter(Boolean) : [];
            const cleanedResLogs = cleanDailyReturnFiledLogs(rawResLogs, Date.now(), {
              monthlyExisting: nextFilingMaps.monthly,
              quarterlyExisting: nextFilingMaps.quarterly,
              compExisting: nextFilingMaps.composition,
            });
            setRecentLogs(cleanedResLogs);
            if (cleanedResLogs.length < rawResLogs.length) {
              api.saveAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY, cleanedResLogs).catch(() => {});
            }
            if (res.checkedToMs > 0) setMailCursorMs(res.checkedToMs);
            setScanSummary({
              returnsUpdated: res.returnsUpdated,
              challansLogged: res.challansLogged,
              scannedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              scanMode: res.scanMode,
            });
            if (res.returnsUpdated > 0 || res.challansLogged > 0) {
              toast.success(
                `Auto-updated ${res.returnsUpdated} Return(s) & ${res.challansLogged} Challan(s) from Gmail.`
              );
            }
          })
          .catch(() => {});
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleConnectGmail = async () => {
    try {
      await connectGoogleWithScopes(
        ALL_GOOGLE_SCOPES,
        'consent',
        vaultSettings.monitoredEmail || undefined
      );
      const updatedSettings = await loadGoogleVaultSettings();
      setVaultSettings(updatedSettings);
      toast.success(`Gmail connected (${getGoogleAccountEmail() || 'Active'}). Scanning inbox...`);
      await handleScanMailbox(false);
    } catch (err: any) {
      toast.error(err?.message || 'Gmail connection cancelled or failed');
    }
  };

  const handleFetchSingleMail = async (item: GstMailQueueItem) => {
    const ov = overrides[item.mail.id] || {};
    setSyncingMailId(item.mail.id);
    try {
      const result = await syncLitigationEmailItem(item, clients, {
        clientId: ov.clientId,
        targetCategory: ov.targetCategory,
        targetStatus: ov.targetStatus,
        matchedRecord: item.recommendation.matchedRecord,
      });

      // Remove immediately from active queue (including any collapsed duplicate mail IDs)
      const clearedIdSet = new Set([item.mail.id, ...(item.duplicateMailIds || [])]);
      setQueueItems(prev =>
        prev.map(q => (clearedIdSet.has(q.mail.id) ? { ...q, isProcessed: true } : q))
      );

      // Refresh litigation list so next items match updated records
      const freshLit = await api.getLitigationRecords().catch(() => litigation);
      setLitigation(freshLit);
      queryClient.invalidateQueries();

      if (result.warnings.length > 0) {
        toast.warning(result.warnings[0]);
      }
      toast.success(
        `Fetched & shifted to ${result.savedRecord.category} -> ${result.savedRecord.status}! Mail cleared from queue.`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Failed to fetch notice mail into Vault');
    } finally {
      setSyncingMailId(null);
    }
  };

  const handleDismissMail = async (itemOrId: GstMailQueueItem | string) => {
    const item = typeof itemOrId === 'string' ? queueItems.find(q => q.mail.id === itemOrId) : itemOrId;
    const idsToMark = item
      ? Array.from(new Set([item.mail.id, ...(item.duplicateMailIds || [])].filter(Boolean)))
      : [String(itemOrId)];
    await markGstMailIdsProcessed(idsToMark);
    const idSet = new Set(idsToMark);
    setQueueItems(prev =>
      prev.map(q => (idSet.has(q.mail.id) ? { ...q, isProcessed: true } : q))
    );
    toast.info('Mail dismissed from active queue');
  };

  const handleFetchAllReady = async () => {
    const ready = filteredQueue.filter(
      q =>
        !q.isProcessed &&
        (overrides[q.mail.id]?.clientId || q.matchedClient) &&
        q.recommendation.action !== 'ALREADY_EXISTS'
    );
    if (ready.length === 0) {
      toast.info('No unmatched/ready items to auto-fetch.');
      return;
    }

    setIsFetchingAll(true);
    let doneCount = 0;
    let currentLit = [...litigation];
    try {
      for (const item of ready) {
        const ov = overrides[item.mail.id] || {};
        try {
          const res = await syncLitigationEmailItem(item, clients, {
            clientId: ov.clientId,
            targetCategory: ov.targetCategory,
            targetStatus: ov.targetStatus,
            matchedRecord: item.recommendation.matchedRecord,
          });
          doneCount++;
          currentLit = [
            res.savedRecord,
            ...currentLit.filter(r => r.id !== res.savedRecord.id),
          ];
          const clearedSet = new Set([item.mail.id, ...(item.duplicateMailIds || [])]);
          setQueueItems(prev =>
            prev.map(q => (clearedSet.has(q.mail.id) ? { ...q, isProcessed: true } : q))
          );
        } catch {
          // Continue remaining items
        }
      }
      setLitigation(currentLit);
      queryClient.invalidateQueries();
      toast.success(`Fetched & updated ${doneCount} Notice/Order mail(s) into Litigation Vault!`);
    } finally {
      setIsFetchingAll(false);
    }
  };

  const handleResetProcessed = async () => {
    await clearProcessedGstMailIds();
    toast.success('Processed mail history cleared. Re-scanning inbox...');
    await handleScanMailbox(false);
  };

  const handleToggleAutoHideFiledChallans = async (nextVal: boolean) => {
    setAutoHideFiledChallans(nextVal);
    await saveGoogleVaultSettings({ autoHideFiledChallans: nextVal }).catch(() => {});
  };

  const handleRemoveReturnLog = async (log: ChallanReturnMailLogItem) => {
    try {
      const next = await removeReturnMailLogEntry(log);
      setRecentLogs(next);
      toast.info(`Removed ${log.clientName || 'entry'} from Auto-Synced list`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to remove entry');
    }
  };

  const handleClearAllReturnLogs = async () => {
    if (!window.confirm('Clear all entries from Auto-Synced Returns & Challans history?')) return;
    try {
      await clearReturnMailLogEntries();
      setRecentLogs([]);
      toast.info('Cleared Auto-Synced Returns & Challans log');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to clear log');
    }
  };

  const handleApplyChallanToReturn = async (log: ChallanReturnMailLogItem) => {
    setApplyingLogId(log.id || log.mailId);
    try {
      const res = await applyChallanLogToPendingReturn(log, clients);
      setRecentLogs(prev =>
        prev.map(x =>
          (x.id && x.id === log.id) || (x.mailId && x.mailId === log.mailId) ? res.updated : x
        )
      );
      const [mMap, qMap, cMap] = await Promise.all([
        api.getAppData('clientify_monthly_filing_v3').catch(() => ({})),
        api.getAppData('clientify_quarterly_filing_v3').catch(() => ({})),
        api.getAppData('clientify_composition_filing_v3').catch(() => ({})),
      ]);
      setFilingMaps({
        monthly: mMap && typeof mMap === 'object' ? mMap : {},
        quarterly: qMap && typeof qMap === 'object' ? qMap : {},
        composition: cMap && typeof cMap === 'object' ? cMap : {},
      });
      notifyMailSyncUpdates([res.updated]);
      queryClient.invalidateQueries();
      toast.success(`Marked Challan Paid in ${res.appliedToModule}!`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not match pending return period');
    } finally {
      setApplyingLogId(null);
    }
  };

  const openWhatsAppOrCopy = (rawPhone: string | undefined, message: string, label: string) => {
    const digits = (rawPhone || '').replace(/\D/g, '');
    if (digits.length >= 10) {
      const waPhone = digits.length === 10 ? `91${digits}` : digits;
      window.open(`https://wa.me/${waPhone}?text=${encodeURIComponent(message)}`, '_blank');
      return;
    }
    navigator.clipboard.writeText(message).then(() => {
      toast.info(`${label}: Phone number missing — update copied to clipboard!`);
    });
  };

  const handleNotifyLitigationMailClient = (item: GstMailQueueItem) => {
    const ov = overrides[item.mail.id] || {};
    const cid = ov.clientId ?? item.matchedClient?.id;
    const client = clients.find(c => c.id === cid) || item.matchedClient;
    const partyName = client?.tradeName || client?.legalName || 'Valued Client';
    const lit = item.parsed.litigationData;
    const kind =
      item.parsed.emailType === 'ORDER_PASSED'
        ? 'GST Order Update'
        : item.parsed.emailType === 'REPLY_FILED'
        ? 'GST Reply / Appeal Confirmation'
        : 'GST Notice Alert';
    const demandStr = formatInrAmount(lit?.totalDemandAmount);
    const lines = [
      `*${kind}*`,
      `Party: ${partyName}`,
      item.parsed.gstin ? `GSTIN: ${item.parsed.gstin}` : '',
      lit?.formType ? `Form: ${lit.formType}` : '',
      lit?.referenceNo || lit?.oioRefNo ? `Ref/Order No: ${lit?.referenceNo || lit?.oioRefNo}` : '',
      lit?.arn || item.parsed.arn ? `ARN: ${lit?.arn || item.parsed.arn}` : '',
      demandStr ? `Demand: Rs. ${demandStr}` : '',
      lit?.dueDate ? `Reply/Action Due: ${lit.dueDate}` : '',
    ].filter(Boolean);
    const phone = client?.mobile || client?.gstProfile?.stakeholders?.[0]?.mobile;
    openWhatsAppOrCopy(phone, lines.join('\n'), partyName);
  };

  const handleAddMailDueToCalendar = async (item: GstMailQueueItem) => {
    const lit = item.parsed.litigationData;
    const dueStr = lit?.dueDate || lit?.hearingDate || item.parsed.eventDate;
    if (!dueStr) {
      toast.error('No due date or hearing date found in this mail.');
      return;
    }
    const ov = overrides[item.mail.id] || {};
    const cid = ov.clientId ?? item.matchedClient?.id;
    const client = clients.find(c => c.id === cid) || item.matchedClient;
    const partyName = client?.tradeName || client?.legalName || item.parsed.gstin || 'GST Client';
    setCalendarSyncingId(item.mail.id);
    try {
      const ok = await syncDeadlineToGoogleCalendar(
        `${lit?.formType || 'GST Notice'} Due - ${partyName}`,
        `GSTIN: ${item.parsed.gstin || 'N/A'}\nRef: ${lit?.referenceNo || lit?.oioRefNo || 'N/A'}\nSection: ${lit?.section || 'N/A'}\nSubject: ${item.mail.subject}`,
        dueStr,
        `gst_mail_${item.mail.id}`
      );
      if (ok) toast.success(`Google Calendar reminder set for ${dueStr}!`);
    } finally {
      setCalendarSyncingId(null);
    }
  };

  const handleNotifyReturnLogClient = (log: ChallanReturnMailLogItem) => {
    const client = clients.find(c => c.id === log?.clientId);
    const phone = client?.mobile || client?.gstProfile?.stakeholders?.[0]?.mobile;
    const amtStr = formatInrAmount(log?.amount);
    const lines = [
      log?.emailType === 'CHALLAN_PAID' ? '*GST Challan Payment Update*' : '*GST Return Filing Update*',
      `Party: ${log?.clientName || 'Client'}`,
      log?.gstin ? `GSTIN: ${log.gstin}` : '',
      log?.returnType ? `Return: ${log.returnType}` : '',
      log?.periodLabel ? `Period: ${log.periodLabel}${log.fy && log.periodLabel !== log.fy ? ` (${log.fy})` : ''}` : log?.fy ? `FY: ${log.fy}` : '',
      log?.arn ? `ARN: ${log.arn}` : '',
      log?.cpin ? `CPIN: ${log.cpin}` : '',
      amtStr ? `Amount: Rs. ${amtStr}` : '',
      `Status Updated: ${log?.appliedToModule || 'Synced'}`,
    ].filter(Boolean);
    openWhatsAppOrCopy(phone, lines.join('\n'), log?.clientName || 'Client');
  };

  const activeQueue = useMemo(() => {
    const deduped = dedupeNoticeQueueItems(queueItems);
    return showProcessed ? deduped : deduped.filter(q => !q.isProcessed);
  }, [queueItems, showProcessed]);

  const noticeTypeCounts = useMemo(() => {
    return {
      ALL: activeQueue.length,
      NOTICE_ISSUED: activeQueue.filter(q => q.parsed?.emailType === 'NOTICE_ISSUED').length,
      CANCELLATION_NOTICE: activeQueue.filter(q => q.parsed?.registrationData?.eventType === 'CANCELLATION_NOTICE').length,
      HEARING_NOTICE: activeQueue.filter(q => (q.parsed?.litigationStage || q.parsed?.litigationData?.litigationStage) === 'HEARING_NOTICE').length,
      REPLY_FILED: activeQueue.filter(q => q.parsed?.emailType === 'REPLY_FILED').length,
      ORDER_PASSED: activeQueue.filter(q => q.parsed?.emailType === 'ORDER_PASSED').length,
    };
  }, [activeQueue]);

  const filteredQueue = useMemo(() => {
    let base = activeQueue;
    if (noticeTypeFilter === 'CANCELLATION_NOTICE') {
      base = base.filter(q => q.parsed?.registrationData?.eventType === 'CANCELLATION_NOTICE');
    } else if (noticeTypeFilter === 'HEARING_NOTICE') {
      base = base.filter(q => (q.parsed?.litigationStage || q.parsed?.litigationData?.litigationStage) === 'HEARING_NOTICE');
    } else if (noticeTypeFilter !== 'ALL') {
      base = base.filter(q => q.parsed?.emailType === noticeTypeFilter);
    }
    const s = search.toLowerCase().trim();
    if (!s) return base;
    return base.filter(item => {
      const cname = item.matchedClient?.tradeName || item.matchedClient?.legalName || '';
      const mailDt = formatMailDateTime({
        internalDate: item.mail?.internalDate,
        dateHeader: item.mail?.dateHeader,
        fallbackDate: item.parsed?.eventDate,
      }).dateText;
      return (
        (item.mail?.subject || '').toLowerCase().includes(s) ||
        (item.parsed?.gstin || '').toLowerCase().includes(s) ||
        cname.toLowerCase().includes(s) ||
        mailDt.toLowerCase().includes(s) ||
        (item.parsed?.litigationData?.referenceNo || '').toLowerCase().includes(s) ||
        (item.parsed?.litigationData?.formType || '').toLowerCase().includes(s) ||
        (item.parsed?.arn || '').toLowerCase().includes(s)
      );
    });
  }, [activeQueue, noticeTypeFilter, search]);

  const filedPeriodKeysFromLogs = useMemo(() => {
    const keys = new Set<string>();
    for (const l of (Array.isArray(recentLogs) ? recentLogs : [])) {
      if (!l || l.emailType !== 'RETURN_FILED') continue;
      if (!['GSTR-3B', 'CMP-08', 'GSTR-4'].includes(String(l.returnType || ''))) continue;
      const cid = l.clientId || l.gstin || '';
      if (cid && l.periodKey) keys.add(`${cid}|${l.periodKey}`);
      if (cid && l.fy && l.periodLabel) keys.add(`${cid}|${l.fy}_${l.periodLabel}`);
    }
    return keys;
  }, [recentLogs]);

  const isChallanLogFiled = useCallback(
    (log: ChallanReturnMailLogItem): boolean => {
      if (log?.emailType !== 'CHALLAN_PAID') return false;
      const cid = log.clientId || '';
      const pKey =
        log.periodKey ||
        (log.fy && log.periodLabel
          ? `${log.fy}_${
              log.targetModule === 'quarterly'
                ? getQuarterMetaForMonth(log.periodLabel)?.r3bMonth || log.periodLabel
                : log.periodLabel
            }`
          : '');
      if (cid && pKey) {
        if (filedPeriodKeysFromLogs.has(`${cid}|${pKey}`)) return true;
        if (log.fy && log.periodLabel && filedPeriodKeysFromLogs.has(`${cid}|${log.fy}_${log.periodLabel}`)) {
          return true;
        }
        if (log.targetModule === 'composition' || String(log.appliedToModule || '').includes('CMP-08')) {
          if (getStatusLabel(filingMaps.composition?.[pKey]?.[cid]?.cmp08) === 'Filed') return true;
        }
        if (log.targetModule === 'quarterly') {
          if (getStatusLabel(filingMaps.quarterly?.[pKey]?.[cid]?.r3b) === 'Filed') return true;
        }
        if (log.targetModule === 'monthly' || !log.targetModule) {
          if (getStatusLabel(filingMaps.monthly?.[pKey]?.[cid]?.r3b) === 'Filed') return true;
          const qMeta = log.periodLabel ? getQuarterMetaForMonth(log.periodLabel) : null;
          if (qMeta && log.fy && getStatusLabel(filingMaps.quarterly?.[`${log.fy}_${qMeta.r3bMonth}`]?.[cid]?.r3b) === 'Filed') {
            return true;
          }
        }
      }
      return false;
    },
    [filingMaps, filedPeriodKeysFromLogs]
  );

  const dedupedLogs = useMemo(() => {
    const safeList = (Array.isArray(recentLogs) ? recentLogs : []).filter(Boolean);
    return dedupeReturnChallanLogList(safeList);
  }, [recentLogs]);

  const visibleLogsBase = useMemo(() => {
    if (!autoHideFiledChallans) return dedupedLogs;
    return dedupedLogs.filter(l => !isChallanLogFiled(l));
  }, [dedupedLogs, autoHideFiledChallans, isChallanLogFiled]);

  const hiddenFiledChallanCount = useMemo(() => {
    return Math.max(0, dedupedLogs.length - visibleLogsBase.length);
  }, [dedupedLogs, visibleLogsBase]);

  const matchesReturnTypeFilter = useCallback((l: ChallanReturnMailLogItem, typeKey: string): boolean => {
    if (!typeKey || typeKey === 'ALL') return true;
    const rt = String(l.returnType || '').toUpperCase();
    if (typeKey === 'CHALLAN_PAID') return l.emailType === 'CHALLAN_PAID';
    if (typeKey === 'REG_EVENTS') return l.emailType === 'GST_REG_EVENT';
    if (typeKey === 'LIT_EVENTS') return l.emailType === 'GST_LIT_EVENT';
    if (typeKey === 'GSTR-9') return rt === 'GSTR-9' || rt === 'GSTR-9C';
    return rt === typeKey;
  }, []);

  const returnTypeCounts = useMemo(() => {
    const keys = ['ALL', 'GSTR-3B', 'GSTR-1', 'IFF', 'CMP-08', 'GSTR-4', 'GSTR-9', 'CHALLAN_PAID', 'LIT_EVENTS', 'REG_EVENTS'] as const;
    const counts: Record<string, number> = {};
    for (const k of keys) {
      counts[k] = visibleLogsBase.filter(l => matchesReturnTypeFilter(l, k)).length;
    }
    return counts;
  }, [visibleLogsBase, matchesReturnTypeFilter]);

  const filteredLogs = useMemo(() => {
    let base = visibleLogsBase;
    if (returnTypeFilter !== 'ALL') {
      base = base.filter(l => matchesReturnTypeFilter(l, returnTypeFilter));
    }
    const s = search.toLowerCase().trim();
    if (!s) return base;
    return base.filter(l => {
      const logDt = formatMailDateTime({
        internalDate: l.internalDate,
        dateHeader: l.mailDate,
        fallbackDate: l.eventDate,
        syncedAt: l.syncedAt,
      }).dateText;
      return (
        (l.clientName || '').toLowerCase().includes(s) ||
        (l.gstin || '').toLowerCase().includes(s) ||
        (l.returnType || '').toLowerCase().includes(s) ||
        (l.arn || '').toLowerCase().includes(s) ||
        (l.referenceNo || '').toLowerCase().includes(s) ||
        (l.cpin || '').toLowerCase().includes(s) ||
        (l.trn || '').toLowerCase().includes(s) ||
        logDt.toLowerCase().includes(s)
      );
    });
  }, [visibleLogsBase, returnTypeFilter, matchesReturnTypeFilter, search]);

  const pendingCount = useMemo(
    () => dedupeNoticeQueueItems(queueItems).filter(q => !q.isProcessed).length,
    [queueItems]
  );

  return (
    <div className="h-full flex flex-col gap-4 pb-6 animate-in fade-in duration-300">
      {/* Top Watcher Header Card */}
      <div className="bg-white/95 dark:bg-slate-900/95 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300">
                Gmail Auto-Watcher
              </span>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase ${
                  isGoogleConnected && hasReadScope
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                    : hasPrimaryAutoRefresh
                      ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                }`}
              >
                {isGoogleConnected && hasReadScope
                  ? `Monitoring: ${getGoogleAccountEmail() || vaultSettings.monitoredEmail || 'Active'}${hasPrimaryAutoRefresh ? ' (Auto-Refresh ✓)' : ''}`
                  : hasPrimaryAutoRefresh
                    ? 'Refreshing Gmail Session...'
                    : 'Gmail Inbox Permission Required'}
              </span>
              {mailCursorMs > 0 && (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                  title="Next scan checks strictly from this timestamp onwards until current time"
                >
                  Synced till: {new Date(mailCursorMs).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
              {vaultSettings.lastWebhookSyncAt && (
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300">
                  24x7 Cloud Watch: {new Date(vaultSettings.lastWebhookSyncAt).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
              {vaultSettings.monitoredEmail &&
                getGoogleAccountEmail() &&
                vaultSettings.monitoredEmail.toLowerCase() !==
                  getGoogleAccountEmail()!.toLowerCase() && (
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-700">
                    Settings target: {vaultSettings.monitoredEmail}
                  </span>
                )}
            </div>
            <h2 className="text-lg sm:text-xl font-black text-slate-900 dark:text-white tracking-tight">
              GST Notice, Order &amp; Return Mail Sync
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Party ke GST Notices, Replies, Orders aur Return/Challan confirmation mails yahan live scan hote hain.
              Fetch dabate hi Notice/Order sahi module mein shift ho kar yahan se hat jaayega.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              value={lookbackDays}
              onChange={e => setLookbackDays(Number(e.target.value) || 45)}
              className="h-10 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 outline-none"
            >
              <option value={7}>Last 7 Days</option>
              <option value={15}>Last 15 Days</option>
              <option value={30}>Last 30 Days</option>
              <option value={45}>Last 45 Days</option>
              <option value={90}>Last 90 Days</option>
              <option value={180}>Last 180 Days (6M)</option>
              <option value={365}>Last 365 Days (1Y)</option>
            </select>

            <label className="h-10 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={includeAllMail}
                onChange={e => setIncludeAllMail(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600"
              />
              <span>Forwarded Mails</span>
            </label>

            {(!isGoogleConnected || !hasReadScope) && (
              <button
                type="button"
                onClick={handleConnectGmail}
                className="h-10 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer"
              >
                <FaIcon className="fas fa-envelope-open-text mr-1.5" />
                Connect Monitored Gmail
              </button>
            )}

            <button
              type="button"
              disabled={isScanning}
              onClick={() => handleScanMailbox(false, false)}
              className="h-10 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-sm transition-all flex items-center gap-2 cursor-pointer disabled:opacity-60"
              title="Check mails from last synced timestamp up to now"
            >
              <FaIcon className={`fas ${isScanning ? 'fa-circle-notch fa-spin' : 'fa-sync-alt'}`} />
              <span>{isScanning ? 'Scanning Gmail...' : mailCursorMs > 0 ? 'Check New Mails' : 'Auto Scan Gmail'}</span>
            </button>

            {mailCursorMs > 0 && (
              <button
                type="button"
                disabled={isScanning}
                onClick={() => handleScanMailbox(false, true)}
                className="h-10 px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
                title={`Force full scan across Last ${lookbackDays} Days`}
              >
                Full {lookbackDays}d
              </button>
            )}

            {onViewChange && (
              <button
                type="button"
                onClick={() => onViewChange('settings')}
                className="h-10 px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 text-xs font-bold transition-colors cursor-pointer"
                title="Change monitored email in Settings"
              >
                <FaIcon className="fas fa-cog mr-1" />Mail Settings
              </button>
            )}
          </div>
        </div>

        {/* Sub-Toolbar: Tabs, Search, Batch Fetch */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('notices')}
              className={`px-3.5 py-2 rounded-xl text-xs font-black transition-all cursor-pointer ${
                activeTab === 'notices'
                  ? 'bg-slate-900 text-white dark:bg-indigo-600 shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200'
              }`}
            >
              📩 Notice / Order Mails ({pendingCount})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('returns')}
              className={`px-3.5 py-2 rounded-xl text-xs font-black transition-all cursor-pointer ${
                activeTab === 'returns'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200'
              }`}
            >
              ✅ Auto-Synced Returns &amp; Challans ({visibleLogsBase.length}{hiddenFiledChallanCount > 0 ? ` • ${hiddenFiledChallanCount} hidden` : ''})
            </button>

            {scanSummary?.scannedAt && (
              <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-1 rounded-lg">
                Last scan {scanSummary.scannedAt} • {scanSummary.returnsUpdated} Returns,{' '}
                {scanSummary.challansLogged} Challans synced
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search Party, GSTIN, ARN, Ref No..."
              className="h-9 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium outline-none focus:ring-2 focus:ring-indigo-500/20 w-56"
            />
            {activeTab === 'notices' && (
              <>
                <select
                  value={noticeTypeFilter}
                  onChange={e => setNoticeTypeFilter(e.target.value)}
                  className="h-9 px-3 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 outline-none cursor-pointer"
                  title="Filter mails by Notice / Reply / Order / Cancellation type"
                >
                  <option value="ALL">All Mail Types ({noticeTypeCounts.ALL})</option>
                  <option value="NOTICE_ISSUED">New Notices ({noticeTypeCounts.NOTICE_ISSUED})</option>
                  <option value="HEARING_NOTICE">Personal Hearing ({noticeTypeCounts.HEARING_NOTICE})</option>
                  <option value="CANCELLATION_NOTICE">Cancellation Notices REG-17/31 ({noticeTypeCounts.CANCELLATION_NOTICE})</option>
                  <option value="REPLY_FILED">Reply / Appeal Filed ({noticeTypeCounts.REPLY_FILED})</option>
                  <option value="ORDER_PASSED">Orders Passed ({noticeTypeCounts.ORDER_PASSED})</option>
                </select>
                <button
                  type="button"
                  onClick={() => setShowProcessed(s => !s)}
                  className={`h-9 px-3 rounded-xl border text-[11px] font-bold cursor-pointer ${
                    showProcessed
                      ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                      : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {showProcessed ? 'Hide Fetched' : 'Show Fetched History'}
                </button>
                {showProcessed && (
                  <button
                    type="button"
                    onClick={handleResetProcessed}
                    className="h-9 px-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold hover:bg-amber-100 cursor-pointer"
                  >
                    Re-queue Old Mails
                  </button>
                )}
                {pendingCount > 0 && (
                  <button
                    type="button"
                    disabled={isFetchingAll}
                    onClick={handleFetchAllReady}
                    className="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {isFetchingAll ? 'Fetching All...' : '⚡ Fetch All Matched'}
                  </button>
                )}
              </>
            )}
            {activeTab === 'returns' && (
              <>
                <select
                  value={returnTypeFilter}
                  onChange={e => setReturnTypeFilter(e.target.value)}
                  className={`h-9 px-3 rounded-xl border text-xs font-bold outline-none cursor-pointer ${
                    returnTypeFilter !== 'ALL'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200'
                      : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                  title="Filter synced mails by Return / Challan / Registration Type"
                >
                  <option value="ALL">All Types ({returnTypeCounts.ALL})</option>
                  <option value="GSTR-3B">GSTR-3B ({returnTypeCounts['GSTR-3B']})</option>
                  <option value="GSTR-1">GSTR-1 ({returnTypeCounts['GSTR-1']})</option>
                  <option value="CHALLAN_PAID">Challan Paid ({returnTypeCounts.CHALLAN_PAID})</option>
                  <option value="CMP-08">CMP-08 ({returnTypeCounts['CMP-08']})</option>
                  <option value="IFF">IFF ({returnTypeCounts.IFF})</option>
                  <option value="GSTR-4">GSTR-4 ({returnTypeCounts['GSTR-4']})</option>
                  <option value="GSTR-9">GSTR-9 / 9C ({returnTypeCounts['GSTR-9']})</option>
                  <option value="LIT_EVENTS">Notice / Reply / Order / Appeal ({returnTypeCounts.LIT_EVENTS})</option>
                  <option value="REG_EVENTS">Registration / Cancel ({returnTypeCounts.REG_EVENTS})</option>
                </select>
                <label
                  className={`h-9 px-3 rounded-xl border text-[11px] font-bold flex items-center gap-1.5 cursor-pointer ${
                autoHideFiledChallans
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                  : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
              }`}
              title="Paid Challans stay visible cleanly while Return Filed entries auto-clean daily; check to hide Paid Challans once return is filed"
            >
              <input
                type="checkbox"
                checked={autoHideFiledChallans}
                onChange={e => handleToggleAutoHideFiledChallans(e.target.checked)}
                className="rounded border-slate-300 text-emerald-600"
              />
              <span>
                Hide Filed Challans{hiddenFiledChallanCount > 0 ? ` (${hiddenFiledChallanCount})` : ''}
              </span>
            </label>
                {recentLogs.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearAllReturnLogs}
                    className="h-9 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-[11px] font-bold cursor-pointer"
                    title="Clear all Auto-Synced Returns & Challans rows"
                  >
                    Clear Log
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Main Tab Body */}
      <div className="flex-1 min-h-0 overflow-y-auto space-y-3 pr-1">
        {activeTab === 'notices' ? (
          filteredQueue.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-12 text-center space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 flex items-center justify-center text-2xl mx-auto">
                <FaIcon className="fas fa-inbox" />
              </div>
              <h3 className="text-sm font-black text-slate-900 dark:text-white">
                {!isGoogleConnected || !hasReadScope
                  ? 'Connect Gmail Account to Monitor GST Notices & Orders'
                  : 'All Caught Up — Koi Pending Notice / Order Mail Nahi Hai'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-lg mx-auto">
                {!isGoogleConnected || !hasReadScope
                  ? 'Settings > Gmail & Drive Vault me apni monitored email link karein ya upar Connect Monitored Gmail button dabayein.'
                  : 'Aapki monitored email par koi naya Notice, Reply ya Order mail aane par yahan details dikhenge aur Fetch dabate hi shift ho kar hat jayega.'}
              </p>
            </div>
          ) : (
            filteredQueue.map(item => {
              const ov = overrides[item.mail.id] || {};
              const selectedClientId = ov.clientId ?? item.matchedClient?.id ?? '';
              const targetCategory = ov.targetCategory ?? item.recommendation.targetCategory;
              const targetStatus = ov.targetStatus ?? item.recommendation.targetStatus;
              const lit = item.parsed.litigationData;
              const isBusy = syncingMailId === item.mail.id;
              const pdfAtt = item.mail.attachments.find(a =>
                a.filename.toLowerCase().endsWith('.pdf')
              );
              const mailDateInfo = formatMailDateTime({
                internalDate: item.mail?.internalDate,
                dateHeader: item.mail?.dateHeader,
                fallbackDate: item.parsed?.eventDate,
              });

              const typeBadgeClass =
                item.parsed.emailType === 'ORDER_PASSED'
                  ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                  : item.parsed.emailType === 'REPLY_FILED'
                  ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                  : 'bg-amber-100 text-amber-800 border-amber-200';

              const stage = item.parsed.litigationStage || lit?.litigationStage || '';
              const typeLabel =
                item.parsed.emailType === 'ORDER_PASSED'
                  ? '⚖️ Order Passed'
                  : stage === 'APPEAL_ADMITTED'
                    ? '🎓 Appeal Admitted (APL-02)'
                    : stage === 'APPEAL_FILED'
                      ? '📑 Appeal Filed (APL-01)'
                      : stage === 'HEARING_NOTICE'
                        ? lit?.isAppealContext
                          ? '🎤 Appeal Personal Hearing'
                          : '🎤 Notice Personal Hearing'
                        : item.parsed.emailType === 'REPLY_FILED'
                          ? '✅ Reply Filed'
                          : '📩 New Notice';

              return (
                <div
                  key={item.mail.id}
                  className={`bg-white dark:bg-slate-900 border rounded-2xl p-4 shadow-xs space-y-3 transition-all ${
                    item.isProcessed
                      ? 'border-slate-200 opacity-65'
                      : 'border-slate-200/90 dark:border-slate-800 hover:border-indigo-300'
                  }`}
                >
                  {/* Top Row: Badges, Subject & Mail Date */}
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase border ${typeBadgeClass}`}
                        >
                          {typeLabel}
                        </span>
                        {lit?.formType && (
                          <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white text-[10px] font-black uppercase">
                            {lit.formType}
                          </span>
                        )}
                        {item.parsed.registrationData?.eventType === 'CANCELLATION_NOTICE' && (
                          <span className="px-2 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-black uppercase">
                            🚨 Cancellation Notice
                          </span>
                        )}
                        <span
                          className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-[11px] font-bold"
                          title={item.mail?.dateHeader || ''}
                        >
                          <FaIcon className="far fa-calendar-alt mr-1 text-indigo-500" />
                          Mail Date: {mailDateInfo.dateText}
                          {mailDateInfo.timeText ? ` • ${mailDateInfo.timeText}` : ''}
                        </span>
                        {pdfAtt && (
                          <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-bold">
                            <FaIcon className="fas fa-file-pdf mr-1" />
                            {pdfAtt.filename}
                          </span>
                        )}
                      </div>
                      <h4 className="text-sm font-black text-slate-900 dark:text-white leading-snug">
                        {item.mail.subject || '(No Subject)'}
                      </h4>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">
                        {item.mail.snippet}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleNotifyLitigationMailClient(item)}
                        className="px-2.5 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold hover:bg-emerald-100 cursor-pointer"
                        title="Send WhatsApp / Copy client alert"
                      >
                        <FaIcon className="fab fa-whatsapp mr-1 text-[11px]" />Notify Client
                      </button>
                      {(lit?.dueDate || lit?.hearingDate || item.parsed.eventDate) && (
                        <button
                          type="button"
                          disabled={calendarSyncingId === item.mail.id}
                          onClick={() => handleAddMailDueToCalendar(item)}
                          className="px-2.5 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 text-[11px] font-bold hover:bg-indigo-100 cursor-pointer disabled:opacity-50"
                          title="Add reply/hearing deadline to Google Calendar"
                        >
                          <FaIcon className={`fas ${calendarSyncingId === item.mail.id ? 'fa-circle-notch fa-spin' : 'fa-calendar-plus'} mr-1 text-[10px]`} />
                          Calendar
                        </button>
                      )}
                      <a
                        href={item.mail.gmailUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-bold hover:bg-rose-100 shrink-0"
                      >
                        <FaIcon className="fas fa-external-link-alt mr-1 text-[10px]" />Open Mail
                      </a>
                    </div>
                  </div>

                  {/* Extracted Particulars Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-7 gap-3 bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl border border-slate-100 dark:border-slate-800 text-[11px]">
                    <div>
                      <span className="text-[10px] text-slate-400 block uppercase font-bold">Mail Date</span>
                      <span className="font-bold text-slate-900 dark:text-white block" title={item.mail?.dateHeader || ''}>
                        {mailDateInfo.dateText}
                      </span>
                      {mailDateInfo.timeText && (
                        <span className="text-[10px] font-mono text-slate-500 block">{mailDateInfo.timeText}</span>
                      )}
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block uppercase font-bold">GSTIN</span>
                      <span className="font-mono font-black text-indigo-700 dark:text-indigo-300">
                        {item.parsed.gstin || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block uppercase font-bold">Ref / Order No</span>
                      <span className="font-mono font-bold text-slate-800 dark:text-slate-200 break-all">
                        {lit?.referenceNo || lit?.oioRefNo || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block uppercase font-bold">ARN</span>
                      <span className="font-mono font-bold text-slate-800 dark:text-slate-200 break-all">
                        {lit?.arn || item.parsed.arn || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block uppercase font-bold">DIN</span>
                      <span className="font-mono font-bold text-slate-800 dark:text-slate-200 truncate block" title={lit?.din}>
                        {lit?.din || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block uppercase font-bold">Section / FY</span>
                      <span className="font-bold text-slate-800 dark:text-slate-200">
                        {lit?.section ? `U/s ${lit.section}` : '—'}
                        {lit?.taxPeriod || item.parsed.fy ? ` • ${lit?.taxPeriod || item.parsed.fy}` : ''}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block uppercase font-bold">Demand / Hearing / Due</span>
                      <span className="font-bold text-rose-700 dark:text-rose-400">
                        {formatInrAmount(lit?.totalDemandAmount) !== null
                          ? `₹${formatInrAmount(lit?.totalDemandAmount)}`
                          : lit?.hearingDate
                          ? `Hearing ${lit.hearingDate}`
                          : lit?.dueDate
                          ? `Due ${lit.dueDate}`
                          : '—'}
                      </span>
                    </div>
                  </div>

                  {/* Smart Match & Destination Shift Banner + Override Controls */}
                  <div className="bg-indigo-50/60 dark:bg-indigo-950/25 border border-indigo-200/80 dark:border-indigo-900 rounded-xl p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="space-y-1 flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded-md bg-indigo-600 text-white text-[10px] font-black uppercase">
                          {item.recommendation.badgeText}
                        </span>
                        {item.recommendation.matchedRecord && (
                          <span className="text-[11px] font-mono font-bold text-indigo-900 dark:text-indigo-200">
                            Matched Existing #{item.recommendation.matchedRecord.referenceNo} ({item.recommendation.matchedRecord.status})
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-700 dark:text-slate-300 font-medium">
                        {item.recommendation.targetDescription}
                      </p>
                    </div>

                    {/* Inline Party & Shift Target Controls */}
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <select
                        value={selectedClientId}
                        onChange={e =>
                          setOverrides(prev => ({
                            ...prev,
                            [item.mail.id]: { ...prev[item.mail.id], clientId: e.target.value },
                          }))
                        }
                        className={`h-9 px-2.5 rounded-xl border text-xs font-bold max-w-[200px] outline-none ${
                          selectedClientId
                            ? 'bg-white dark:bg-slate-800 border-emerald-300 text-slate-800 dark:text-slate-100'
                            : 'bg-rose-50 border-rose-300 text-rose-700'
                        }`}
                      >
                        <option value="">-- Select Party --</option>
                        {clients.map(c => (
                          <option key={c.id} value={c.id}>
                            {c.tradeName || c.legalName} ({c.gstProfile?.gstin || 'No GSTIN'})
                          </option>
                        ))}
                      </select>

                      <select
                        value={targetCategory}
                        onChange={e =>
                          setOverrides(prev => ({
                            ...prev,
                            [item.mail.id]: {
                              ...prev[item.mail.id],
                              targetCategory: e.target.value as LitigationCategory,
                            },
                          }))
                        }
                        className="h-9 px-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100 outline-none"
                      >
                        <option value="Notice">Notice</option>
                        <option value="Appeal">Appeal</option>
                        <option value="Tribunal">Tribunal</option>
                        <option value="HighCourt">High Court</option>
                      </select>

                      <select
                        value={targetStatus}
                        onChange={e =>
                          setOverrides(prev => ({
                            ...prev,
                            [item.mail.id]: {
                              ...prev[item.mail.id],
                              targetStatus: e.target.value as LitigationStatus,
                            },
                          }))
                        }
                        className="h-9 px-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100 outline-none"
                      >
                        <option value="Pending">Pending</option>
                        <option value="Filed">Filed (Reply/Appeal)</option>
                        <option value="Demand">Demand Order</option>
                        <option value="Drop">Dropped / Relieved</option>
                      </select>

                      {!item.isProcessed && (
                        <>
                          <button
                            type="button"
                            disabled={isBusy || !selectedClientId}
                            onClick={() => handleFetchSingleMail(item)}
                            className="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm transition-colors cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                          >
                            {isBusy ? (
                              <FaIcon className="fas fa-circle-notch fa-spin" />
                            ) : (
                              <FaIcon className="fas fa-bolt" />
                            )}
                            <span>
                              {item.recommendation.matchedRecord
                                ? `Fetch & Shift to ${targetStatus}`
                                : `Fetch into ${targetCategory} (${targetStatus})`}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDismissMail(item)}
                            className="h-9 px-3 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-rose-600 text-xs font-bold cursor-pointer"
                            title="Dismiss from inbox queue"
                          >
                            Ignore
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )
        ) : (
          /* TAB 2: AUTO-SYNCED RETURNS & CHALLANS LOG */
          <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
            {visibleLogsBase.length > 0 && (
              <div className="px-4 py-2.5 bg-slate-50/70 dark:bg-slate-800/40 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 mr-1">Type Filter:</span>
                {[
                  { key: 'ALL', label: 'All' },
                  { key: 'GSTR-3B', label: 'GSTR-3B' },
                  { key: 'GSTR-1', label: 'GSTR-1' },
                  { key: 'CHALLAN_PAID', label: 'Challan Paid' },
                  { key: 'CMP-08', label: 'CMP-08' },
                  { key: 'IFF', label: 'IFF' },
                  { key: 'GSTR-4', label: 'GSTR-4' },
                  { key: 'GSTR-9', label: 'GSTR-9/9C' },
                  { key: 'LIT_EVENTS', label: 'Reply / Order / Appeal' },
                  { key: 'REG_EVENTS', label: 'Reg / Cancel' },
                ]
                  .filter(opt => opt.key === 'ALL' || returnTypeCounts[opt.key] > 0 || returnTypeFilter === opt.key)
                  .map(opt => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setReturnTypeFilter(opt.key)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer border ${
                        returnTypeFilter === opt.key
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                          : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-emerald-300'
                      }`}
                    >
                      {opt.label} ({returnTypeCounts[opt.key] || 0})
                    </button>
                  ))}
              </div>
            )}
            {filteredLogs.length === 0 ? (
              <div className="p-12 text-center space-y-2">
                <p className="text-sm font-black text-slate-800 dark:text-white">
                  {returnTypeFilter !== 'ALL'
                    ? `No ${returnTypeFilter} Mails Found in Auto-Synced Log`
                    : 'No Auto-Synced Return or Challan Mails Yet'}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {returnTypeFilter !== 'ALL' ? (
                    <button
                      type="button"
                      onClick={() => setReturnTypeFilter('ALL')}
                      className="text-indigo-600 font-bold underline cursor-pointer"
                    >
                      Show All Types
                    </button>
                  ) : (
                    'Click "Auto Scan Gmail" to read GSTR-1, GSTR-3B, CMP-08, GSTR-4, GSTR-9, Challan, Registration TRN/ARN & Cancellation mails.'
                  )}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-[11px] uppercase font-bold text-slate-500">
                    <tr>
                      <th className="px-4 py-3 whitespace-nowrap">Mail Date</th>
                      <th className="px-4 py-3">Client / GSTIN</th>
                      <th className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span>Type</span>
                          <select
                            aria-label="Filter by Type"
                            value={returnTypeFilter}
                            onChange={e => setReturnTypeFilter(e.target.value)}
                            className="px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[10px] font-bold text-slate-700 dark:text-slate-200 normal-case cursor-pointer outline-none"
                          >
                            <option value="ALL">All</option>
                            <option value="GSTR-3B">GSTR-3B</option>
                            <option value="GSTR-1">GSTR-1</option>
                            <option value="CHALLAN_PAID">Challan</option>
                            <option value="CMP-08">CMP-08</option>
                            <option value="IFF">IFF</option>
                            <option value="GSTR-4">GSTR-4</option>
                            <option value="GSTR-9">GSTR-9</option>
                            <option value="LIT_EVENTS">Notice/Reply/Appeal</option>
                            <option value="REG_EVENTS">Reg/Cancel</option>
                          </select>
                        </div>
                      </th>
                      <th className="px-4 py-3">Period / FY</th>
                      <th className="px-4 py-3">ARN / CPIN / Amount</th>
                      <th className="px-4 py-3">Updated Module</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredLogs.map((log, idx) => {
                      const amtText = formatInrAmount(log.amount);
                      const logDate = formatMailDateTime({
                        internalDate: log.internalDate,
                        dateHeader: log.mailDate,
                        fallbackDate: log.eventDate,
                        syncedAt: log.syncedAt,
                      });
                      const badgeCls =
                        log.emailType === 'RETURN_FILED'
                          ? 'bg-emerald-100 text-emerald-800'
                          : log.emailType === 'GST_LIT_EVENT'
                            ? /ORDER/i.test(String(log.litStage || ''))
                              ? /Dropped/i.test(String(log.returnType || ''))
                                ? 'bg-teal-100 text-teal-800'
                                : 'bg-rose-100 text-rose-800'
                              : /HEARING/i.test(String(log.litStage || ''))
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-indigo-100 text-indigo-800'
                            : log.emailType === 'GST_REG_EVENT'
                              ? /CANCEL|REJECT/i.test(String(log.regEventType || ''))
                                ? 'bg-rose-100 text-rose-800'
                                : /QUERY/i.test(String(log.regEventType || ''))
                                  ? 'bg-orange-100 text-orange-800'
                                  : 'bg-cyan-100 text-cyan-800'
                              : 'bg-amber-100 text-amber-800';
                      return (
                      <tr key={log.id || log.mailId || idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3 whitespace-nowrap" title={log.mailDate || log.syncedAt || ''}>
                          <div className="font-bold text-slate-900 dark:text-white">{logDate.dateText}</div>
                          {logDate.timeText && (
                            <div className="text-[10px] font-mono text-slate-500">{logDate.timeText}</div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900 dark:text-white">{log.clientName || 'Client'}</div>
                          <div className="font-mono text-[11px] text-slate-500">{log.gstin || '—'}</div>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${badgeCls}`}>
                            {log.returnType || (log.emailType === 'CHALLAN_PAID' ? 'Challan Paid' : log.emailType === 'GST_REG_EVENT' ? 'Registration' : 'Return Filed')}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-semibold text-slate-700 dark:text-slate-300">
                          {log.periodLabel || log.fy || '—'} {log.fy && log.periodLabel !== log.fy ? `(${log.fy})` : ''}
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                          {log.referenceNo && <div>Ref: {log.referenceNo}</div>}
                          {log.trn && <div>TRN: {log.trn}</div>}
                          {log.arn && <div>ARN: {log.arn}</div>}
                          {log.cpin && <div>CPIN: {log.cpin}</div>}
                          {amtText !== null && (
                            <div className="font-bold text-emerald-700">₹{amtText}</div>
                          )}
                        </td>
                        <td className="px-4 py-3 font-bold text-indigo-700 dark:text-indigo-300">
                          ✓ {log.appliedToModule || 'Synced'}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {log.emailType === 'GST_LIT_EVENT' && onViewChange && (
                              <button
                                type="button"
                                onClick={() =>
                                  onViewChange(
                                    log.targetModule === 'appeal' ? 'lit-appeal-filed' : 'lit-notice-pending'
                                  )
                                }
                                className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold text-[11px] cursor-pointer"
                              >
                                {log.targetModule === 'appeal' ? 'Open Appeals ↗' : 'Open Notices ↗'}
                              </button>
                            )}
                            {log.emailType === 'GST_REG_EVENT' && onViewChange && (
                              <button
                                type="button"
                                onClick={() =>
                                  onViewChange(
                                    log.targetModule === 'work'
                                      ? 'misc-work'
                                      : log.targetModule === 'litigation'
                                        ? 'lit-notice-pending'
                                        : 'misc-gst-reg'
                                  )
                                }
                                className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold text-[11px] cursor-pointer"
                              >
                                {log.targetModule === 'work' ? 'Work Log ↗' : 'Open Reg ↗'}
                              </button>
                            )}
                            {log.emailType === 'CHALLAN_PAID' &&
                              (!log.targetModule || log.appliedToModule === 'Challan Paid Log') && (
                                <button
                                  type="button"
                                  disabled={applyingLogId === (log.id || log.mailId)}
                                  onClick={() => handleApplyChallanToReturn(log)}
                                  className="px-2.5 py-1 rounded-lg bg-cyan-50 hover:bg-cyan-100 text-cyan-800 border border-cyan-200 font-bold text-[11px] cursor-pointer disabled:opacity-50"
                                  title="Mark oldest pending GSTR-3B / CMP-08 return period as Challan Paid"
                                >
                                  {applyingLogId === (log.id || log.mailId) ? 'Marking...' : 'Mark Return'}
                                </button>
                              )}
                            <button
                              type="button"
                              onClick={() => handleNotifyReturnLogClient(log)}
                              className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold text-[11px] cursor-pointer"
                              title="Send WhatsApp / Copy filing confirmation to client"
                            >
                              Notify
                            </button>
                            {log.gmailUrl && (
                              <a
                                href={log.gmailUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 font-bold text-[11px]"
                              >
                                Gmail ↗
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => handleRemoveReturnLog(log)}
                              className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-[11px] cursor-pointer"
                              title="Remove / Dismiss from Auto-Synced list"
                            >
                              Remove
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default NoticeMailInbox;
