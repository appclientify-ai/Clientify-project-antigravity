import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Client, LitigationCategory, LitigationRecord } from '../types';
import { api } from '../services/api';
import { formatDate } from '../dateUtils';
import { useModuleData } from '../hooks/useModuleData';
import {
  archiveLitigationDocToGoogleVault,
  getGoogleDriveAccessToken,
} from '../services/googleWorkspace';
import { AUTO_LOGOUT_STORAGE_KEY } from './ReturnAutomationSettingsPanel';
import {
  autoBillForLitigationStage,
  buildParentNoticeAppealReliefPatch,
  calculateStatutoryAppealPreDeposit,
  syncParentNoticeOnAppealRelief,
} from '../services/litigationAutomationService';
import FaIcon from './FaIcon';

interface ReviewSyncItem {
  key: string;
  include: boolean;
  record: Partial<LitigationRecord>;
  targetRecordId: string; // '' = create new, else existing LitigationRecord.id
  matchConfidence: 'exact' | 'probable' | 'ambiguous' | 'new';
  matchReason: string;
  hasOrderStage: boolean;
  orderOutcome: 'Drop' | 'Demand';
  createAppealOnDemand: boolean;
  dueDateValue: string;
  dueDateUpdated: boolean;
  taxPeriodValue: string;
  sectionValue: string;
  filedDateValue: string;
  hearingDateValue: string;
  orderDateValue: string;
  consolidatedFromSec61?: boolean;
  linkedNoticeSummary?: {
    id?: string;
    referenceNo?: string;
    oioRefNo?: string;
    taxPeriod?: string;
  } | null;
}

interface GSTNoticeSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  clients: Client[];
  existingRecords: LitigationRecord[];
  defaultClientId?: string;
  scopeCategory?: 'Notice' | 'Appeal';
  targetRecord?: LitigationRecord | null;
  onSynced?: () => void;
}

function addDaysIso(isoDate?: string, days = 90): string {
  const base = isoDate && /^\d{4}-\d{2}-\d{2}/.test(isoDate) ? isoDate.slice(0, 10) : new Date().toISOString().split('T')[0];
  const dt = new Date(`${base}T00:00:00Z`);
  if (isNaN(dt.getTime())) return base;
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().split('T')[0];
}

/**
 * Reusable Chrome/Edge Extension Sync modal for GST Notices, Replies, Orders & Appeals.
 * - Supports both Party-Wide incremental sync (skipping <= lastNoticeSyncDate) and Per-Notice targeted fetch.
 * - Matches different-ARN Orders back to existing party Notices & lets user confirm Drop vs Demand (+ Appeal U/s 107).
 * - Automatically updates Notice/Appeal Reply Due Dates (Reminders) and logs out of GST Portal properly.
 */
export const GSTNoticeSyncModal: React.FC<GSTNoticeSyncModalProps> = ({
  isOpen,
  onClose,
  clients,
  existingRecords,
  defaultClientId,
  scopeCategory = 'Notice',
  targetRecord = null,
  onSynced,
}) => {
  const queryClient = useQueryClient();
  const { data: fullLitData } = useModuleData<{ clients: Client[]; litigation: LitigationRecord[] }>(
    'litigation_filing_page_data'
  );
  const consolidatedRecords = useMemo(() => {
    const base = fullLitData?.litigation?.length ? fullLitData.litigation : existingRecords;
    return Array.isArray(base) ? base : [];
  }, [fullLitData, existingRecords]);

  const gstClients = useMemo(
    () =>
      clients
        .filter(c => Boolean(c.gstProfile?.gstin))
        .sort((a, b) => (a.tradeName || a.legalName || '').localeCompare(b.tradeName || b.legalName || '')),
    [clients]
  );

  const [selectedClientId, setSelectedClientId] = useState<string>(defaultClientId || '');
  const [clientSearch, setClientSearch] = useState('');
  const [syncMode, setSyncMode] = useState<'single' | 'batch'>('single');
  const [syncScope, setSyncScope] = useState<'Notice' | 'Appeal' | 'Both'>(
    targetRecord?.category === 'Appeal' ? 'Appeal' : scopeCategory || 'Notice'
  );
  const effectiveSyncScope: 'Notice' | 'Appeal' | 'Both' = targetRecord
    ? (targetRecord.category === 'Appeal' ? 'Appeal' : 'Notice')
    : syncScope;
  const [batchSelectedIds, setBatchSelectedIds] = useState<string[]>([]);
  const [batchQueueIds, setBatchQueueIds] = useState<string[]>([]);
  const [batchIndex, setBatchIndex] = useState<number>(0);
  const [batchRunning, setBatchRunning] = useState<boolean>(false);
  const [batchResults, setBatchResults] = useState<
    Array<{
      clientId: string;
      clientName: string;
      gstin: string;
      status: 'completed' | 'skipped' | 'error';
      detail: string;
      created: number;
      updated: number;
      appeals: number;
      billed: number;
    }>
  >([]);
  const [autoFillOnOpen, setAutoFillOnOpen] = useState(true);
  const [autoBillOnSync, setAutoBillOnSync] = useState(true);
  const [autoSaveBatchResults, setAutoSaveBatchResults] = useState(false);
  const [clearCookies, setClearCookies] = useState(false);
  const [forceFullResync, setForceFullResync] = useState(false);
  const [customFromDate, setCustomFromDate] = useState<string>('');
  const [autoLogoutAfterSync, setAutoLogoutAfterSync] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return localStorage.getItem(AUTO_LOGOUT_STORAGE_KEY) !== 'false';
  });

  const [extensionInstalled, setExtensionInstalled] = useState<boolean>(() => {
    if (typeof document === 'undefined') return false;
    return Boolean(document.documentElement?.dataset?.clientifyExtVersion);
  });
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'review' | 'saving' | 'completed' | 'error'>('idle');
  const savingLockRef = useRef(false);
  const tabOpenAckTimerRef = useRef<number | null>(null);
  const wasOpenRef = useRef(false);
  const prevTargetIdRef = useRef<string | null>(null);
  const [showManualPortalHint, setShowManualPortalHint] = useState(false);
  const commitReviewedItemsRef = useRef<((itemsToSave: ReviewSyncItem[], ctx: NonNullable<typeof pendingContext>) => Promise<void>) | null>(null);
  const [stageMessage, setStageMessage] = useState('');
  const [errorText, setErrorText] = useState('');

  // Pending extracted data awaiting user review (Order Drop vs Demand & Notice Linking)
  const [reviewItems, setReviewItems] = useState<ReviewSyncItem[]>([]);
  const [pendingContext, setPendingContext] = useState<{
    targetClient: Client | null;
    portalGstin: string;
    portalSkipped: number;
    backendSkipped: number;
    nextDate: string;
    previousSyncDate: string;
    scannedSections: string[];
    warnings: string[];
    skippedDetails?: Array<{ referenceNo?: string; date?: string; reason?: string }>;
    supersededRecordIds?: string[];
    supersededNotices?: Array<{ id: string; referenceNo?: string; mergedIntoId?: string; mergedIntoRef?: string; taxPeriod?: string }>;
    linkedParentNoticeUpdates?: Array<{ record: Partial<LitigationRecord> }>;
  } | null>(null);

  const [showSkippedDetails, setShowSkippedDetails] = useState(false);

  const renderSkippedBreakdownPanel = (
    list?: Array<{ referenceNo?: string; date?: string; reason?: string }>
  ) => {
    if (!showSkippedDetails || !list || list.length === 0) return null;
    return (
      <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-1 max-h-44 overflow-y-auto">
        <div className="text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">
          Skipped Items Breakdown ({list.length}):
        </div>
        {list.map((sd, si) => (
          <div
            key={`${sd.referenceNo || 'sk'}_${si}`}
            className="flex flex-wrap items-center justify-between gap-2 text-[11px] py-1 border-b border-slate-100 dark:border-slate-800 last:border-0"
          >
            <span className="font-mono font-bold text-slate-800 dark:text-slate-200">{sd.referenceNo || 'Case'}</span>
            {sd.date && <span className="font-mono text-slate-500">{formatDate(sd.date)}</span>}
            <span className="text-slate-600 dark:text-slate-400 font-semibold">{sd.reason}</span>
          </div>
        ))}
      </div>
    );
  };

  const [resultSummary, setResultSummary] = useState<{
    createdCount: number;
    updatedCount: number;
    appealsCreatedCount: number;
    billedCount: number;
    skippedCount: number;
    pdfAttachedCount: number;
    previousSyncDate?: string;
    nextSyncDate?: string;
    scannedSections?: string[];
    warnings?: string[];
    skippedDetails?: Array<{ referenceNo?: string; date?: string; reason?: string }>;
  } | null>(null);

  const selectedClient = useMemo(
    () =>
      gstClients.find(c => c.id === selectedClientId) ||
      clients.find(c => c.id === (selectedClientId || targetRecord?.clientId)) ||
      null,
    [gstClients, clients, selectedClientId, targetRecord?.clientId]
  );

  const filteredClients = useMemo(() => {
    const q = clientSearch.trim().toLowerCase();
    if (!q) return gstClients;
    return gstClients.filter(
      c =>
        (c.tradeName || '').toLowerCase().includes(q) ||
        (c.legalName || '').toLowerCase().includes(q) ||
        (c.gstProfile?.gstin || '').toLowerCase().includes(q)
    );
  }, [gstClients, clientSearch]);

  const storedWatermarkForClient = useMemo(() => {
    if (!selectedClient?.gstProfile) return '';
    const noticeWm = selectedClient.gstProfile.lastNoticeSyncDate || '';
    const appealWm = selectedClient.gstProfile.lastAppealSyncDate || '';
    if (effectiveSyncScope === 'Appeal') {
      return appealWm || noticeWm;
    }
    if (effectiveSyncScope === 'Both') {
      if (noticeWm && appealWm) return noticeWm <= appealWm ? noticeWm : appealWm;
      return noticeWm || appealWm;
    }
    return noticeWm;
  }, [selectedClient, effectiveSyncScope]);

  useEffect(() => {
    const targetId = targetRecord?.id || null;
    if (!isOpen) {
      wasOpenRef.current = false;
      prevTargetIdRef.current = null;
      if (tabOpenAckTimerRef.current) {
        window.clearTimeout(tabOpenAckTimerRef.current);
        tabOpenAckTimerRef.current = null;
      }
      return;
    }

    const justOpened = !wasOpenRef.current || prevTargetIdRef.current !== targetId;
    wasOpenRef.current = true;
    prevTargetIdRef.current = targetId;

    if (targetRecord?.clientId && (gstClients.some(c => c.id === targetRecord.clientId) || clients.some(c => c.id === targetRecord.clientId))) {
      setSelectedClientId(targetRecord.clientId);
      setSyncMode('single');
    } else if (defaultClientId && gstClients.some(c => c.id === defaultClientId)) {
      setSelectedClientId(defaultClientId);
    } else if (!selectedClientId && gstClients.length > 0) {
      setSelectedClientId(gstClients[0].id);
    }

    if (!justOpened) return;

    setErrorText('');
    setSyncState('idle');
    setStageMessage('');
    setShowManualPortalHint(false);
    setReviewItems([]);
    setPendingContext(null);
    setResultSummary(null);
    setBatchRunning(false);
    setBatchQueueIds([]);
    setBatchIndex(0);
    setBatchResults([]);
    setSyncScope(targetRecord?.category === 'Appeal' ? 'Appeal' : scopeCategory || 'Notice');
  }, [isOpen, defaultClientId, targetRecord, gstClients, clients, selectedClientId, scopeCategory]);

  useEffect(() => {
    setCustomFromDate(storedWatermarkForClient);
  }, [storedWatermarkForClient]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const effectiveCutoffDate =
    forceFullResync || targetRecord ? '' : customFromDate || storedWatermarkForClient;

  const clientExistingNotices = useMemo(() => {
    const cid = pendingContext?.targetClient?.id || selectedClient?.id;
    return consolidatedRecords
      .filter(r => (!cid || r.clientId === cid))
      .sort((a, b) => (b.issuedDate || '').localeCompare(a.issuedDate || ''));
  }, [consolidatedRecords, pendingContext, selectedClient]);

  const getClientStoredWatermark = (client: Client | null) => {
    if (!client?.gstProfile) return '';
    const noticeWm = client.gstProfile.lastNoticeSyncDate || '';
    const appealWm = client.gstProfile.lastAppealSyncDate || '';
    if (effectiveSyncScope === 'Appeal') {
      return appealWm || noticeWm;
    }
    if (effectiveSyncScope === 'Both') {
      if (noticeWm && appealWm) return noticeWm <= appealWm ? noticeWm : appealWm;
      return noticeWm || appealWm;
    }
    return noticeWm;
  };

  const buildPayloadForClient = (client: Client | null, explicitCutoff?: string) => {
    const cId = client?.id || targetRecord?.clientId || '';
    const clientRecords = consolidatedRecords.filter(r => !cId || r.clientId === cId);
    const cutoffToUse =
      explicitCutoff !== undefined
        ? explicitCutoff
        : forceFullResync || targetRecord
          ? ''
          : customFromDate || getClientStoredWatermark(client);
    const clearCutoff = explicitCutoff !== undefined ? !explicitCutoff : Boolean(forceFullResync || targetRecord);

    return {
      clientId: cId,
      clientName: client?.tradeName || client?.legalName || targetRecord?.clientName || '',
      gstin: (client?.gstProfile?.gstin || '').trim().toUpperCase(),
      username: autoFillOnOpen
        ? (client?.gstProfile?.username || client?.gstProfile?.gstin || '').trim()
        : '',
      password: autoFillOnOpen ? client?.gstProfile?.password || '' : '',
      clearCookies,
      forceFullResync,
      autoLogoutAfterSync,
      scopeCategory: effectiveSyncScope,
      lastNoticeSyncDate:
        clearCutoff
          ? ''
          : effectiveSyncScope === 'Appeal'
            ? (client?.gstProfile?.lastNoticeSyncDate || cutoffToUse)
            : cutoffToUse,
      lastAppealSyncDate:
        clearCutoff
          ? ''
          : effectiveSyncScope === 'Notice'
            ? (client?.gstProfile?.lastAppealSyncDate || '')
            : cutoffToUse,
      targetNotice: targetRecord
        ? {
            id: targetRecord.id,
            referenceNo: targetRecord.referenceNo,
            caseNo: targetRecord.caseNo || targetRecord.caseId || '',
            arn: targetRecord.arn || '',
            replyReferenceNo: targetRecord.replyReferenceNo || '',
            oioRefNo: targetRecord.oioRefNo || '',
            demandId: targetRecord.demandId || '',
            issuedDate: targetRecord.issuedDate || '',
            filedDate: targetRecord.filedDate || '',
            hearingDate: targetRecord.hearingDate || '',
            orderDate: targetRecord.orderDate || '',
            dueDate: targetRecord.dueDate || '',
            section: targetRecord.section || '',
            taxPeriod: targetRecord.taxPeriod || '',
            category: targetRecord.category || scopeCategory,
          }
        : null,
      knownCases: clientRecords.slice(0, 150).map(r => ({
        id: r.id,
        referenceNo: r.referenceNo,
        caseNo: r.caseNo || r.caseId || '',
        arn: r.arn || '',
        replyReferenceNo: r.replyReferenceNo || '',
        oioRefNo: r.oioRefNo || '',
        demandId: r.demandId || '',
        issuedDate: r.issuedDate || '',
        filedDate: r.filedDate || '',
        orderDate: r.orderDate || '',
        status: r.status,
        portalStatus: (r as any).portalStatus || '',
        section: r.section || '',
        taxPeriod: r.taxPeriod || '',
        hasNoticeDoc: Boolean(r.activeDocData || r.activeDocDriveId),
        hasReplyDoc: Boolean(r.replyDocData),
        hasOrderDoc: Boolean(r.orderDocData || (r.activeDocType === 'Order' && r.activeDocData)),
        orderDocCount: Array.isArray(r.portalDocuments)
          ? r.portalDocuments.filter(d => d && d.tab === 'Order' && (d.dataUrl || d.driveId || d.driveUrl)).length
          : (r.orderDocData ? 1 : 0),
        syncedMultiOrder: Boolean(r.multiAttachmentSynced),
        category: r.category,
        hearingDate: r.hearingDate || '',
        knownHearingRefs: Array.isArray(r.portalDocuments)
          ? r.portalDocuments
              .filter(d => d && /hearing|reminder/i.test(`${d.tab || ''} ${d.title || ''}`))
              .map(d => String(d.refNo || d.date || d.fileName || '').trim().toUpperCase())
              .filter(Boolean)
          : [],
      })),
    };
  };

  const advanceBatchQueue = (
    entry: {
      clientId: string;
      clientName: string;
      gstin: string;
      status: 'completed' | 'skipped' | 'error';
      detail: string;
      created: number;
      updated: number;
      appeals: number;
      billed: number;
    }
  ) => {
    setBatchResults(prev => [...prev, entry]);
    const nextIdx = batchIndex + 1;
    if (nextIdx < batchQueueIds.length) {
      const nextId = batchQueueIds[nextIdx];
      const nextClient = gstClients.find(c => c.id === nextId) || null;
      if (nextClient) {
        setBatchIndex(nextIdx);
        setSelectedClientId(nextClient.id);
        setReviewItems([]);
        setPendingContext(null);
        setErrorText('');
        setSyncState('syncing');
        const clientCutoff = forceFullResync ? '' : getClientStoredWatermark(nextClient);
        setStageMessage(
          `Batch Queue (${nextIdx + 1}/${batchQueueIds.length}): Opening GST Portal for ${nextClient.tradeName || nextClient.legalName}... Solve CAPTCHA & click Login.`
        );
        window.setTimeout(() => {
          dispatchNoticeOpenWithFallback(nextClient, clientCutoff);
        }, 1200);
        return;
      }
    }
    setBatchRunning(false);
    setSyncState('completed');
    setStageMessage(
      `Batch Sync Queue Finished (${batchQueueIds.length} client(s) processed)!`
    );
  };

  const commitReviewedItems = async (
    itemsToSave: ReviewSyncItem[],
    ctx: NonNullable<typeof pendingContext>
  ) => {
    if (savingLockRef.current) return;
    savingLockRef.current = true;
    try {
    setSyncState('saving');
    setStageMessage('Saving Notice/Order links, updating Reply/Appeal Reminders & saving Sync Date...');

    let createdCount = 0;
    let updatedCount = 0;
    let appealsCreatedCount = 0;
    let billedCount = 0;
    let pdfAttachedCount = 0;
    let driveArchivedCount = 0;
    const driveWarnings: string[] = [];

    const targetClient = ctx.targetClient;
    const committedKeys = new Set<string>();
    const savedBatchRecords: Partial<LitigationRecord>[] = [];

    for (const item of itemsToSave) {
      if (!item.include) continue;

      const canonRef = String(item.record?.referenceNo || item.record?.oioRefNo || item.record?.caseId || '').trim().toUpperCase();
      const dedupeKey = `${item.targetRecordId || canonRef || item.key}::${item.record?.category || scopeCategory}`;
      if (dedupeKey && committedKeys.has(dedupeKey)) continue;
      if (dedupeKey) committedKeys.add(dedupeKey);

      // Re-merge with chosen target old notice if user changed the linked notice manually
      const baseExisting = item.targetRecordId
        ? consolidatedRecords.find(r => r.id === item.targetRecordId)
        : consolidatedRecords.find(
            r =>
              canonRef &&
              r.clientId === (item.record?.clientId || targetClient?.id) &&
              r.category === (item.record?.category || scopeCategory) &&
              String(r.referenceNo || '').trim().toUpperCase() === canonRef
          );

      const finalStatus = item.hasOrderStage
        ? item.orderOutcome
        : (item.record.status || baseExisting?.status || 'Pending');

      // Restore stripped base64 PDFs from baseExisting / linked parent record after lightweight server normalization
      const basePortalDocMap = new Map<string, string>();
      (Array.isArray(baseExisting?.portalDocuments) ? baseExisting.portalDocuments : []).forEach((d: any) => {
        if (!d?.dataUrl) return;
        const k1 = `${d.tab || 'Notice'}|${d.fileName || d.refNo || ''}`;
        const k2 = `${d.tab || 'Notice'}|${d.refNo || ''}|${d.date || ''}`;
        if (!basePortalDocMap.has(k1)) basePortalDocMap.set(k1, d.dataUrl);
        if (!basePortalDocMap.has(k2)) basePortalDocMap.set(k2, d.dataUrl);
      });

      const rawCombinedPortalDocs = Array.isArray(item.record?.portalDocuments)
        ? item.record.portalDocuments.map((d: any) => {
            if (!d) return d;
            const k1 = `${d.tab || 'Notice'}|${d.fileName || d.refNo || ''}`;
            const k2 = `${d.tab || 'Notice'}|${d.refNo || ''}|${d.date || ''}`;
            const restoredDataUrl = d.dataUrl || basePortalDocMap.get(k1) || basePortalDocMap.get(k2) || undefined;
            const { _hasDataUrl: _drop, ...cleanDoc } = d;
            return restoredDataUrl ? { ...cleanDoc, dataUrl: restoredDataUrl } : cleanDoc;
          })
        : baseExisting?.portalDocuments;

      const mergedRecord: Partial<LitigationRecord> = {
        ...(baseExisting || {}),
        ...item.record,
        ...(baseExisting
          ? {
              id: baseExisting.id,
              clientId: baseExisting.clientId,
              clientName: baseExisting.clientName,
              referenceNo: baseExisting.referenceNo || item.record.referenceNo,
              issuedDate: baseExisting.issuedDate || item.record.issuedDate,
            }
          : {}),
        ...(rawCombinedPortalDocs ? { portalDocuments: rawCombinedPortalDocs } : {}),
        status: finalStatus,
        dueDate: item.dueDateValue || item.record.dueDate || baseExisting?.dueDate || '',
        taxPeriod: (item.taxPeriodValue || item.record.taxPeriod || baseExisting?.taxPeriod || '').trim() || undefined,
        section: (item.sectionValue || item.record.section || baseExisting?.section || '').trim() || '73',
        filedDate: (item.filedDateValue || item.record.filedDate || baseExisting?.filedDate || '') || undefined,
        hearingDate: (item.hearingDateValue || item.record.hearingDate || baseExisting?.hearingDate || '') || undefined,
        orderDate: (item.orderDateValue || item.record.orderDate || baseExisting?.orderDate || '') || undefined,
        multiAttachmentSynced: Boolean(
          item.hasOrderStage ||
            item.record.orderDocData ||
            (Array.isArray(rawCombinedPortalDocs) && rawCombinedPortalDocs.some((d: any) => d?.tab === 'Order' && d?.dataUrl))
        ) || undefined,
      };
      delete (mergedRecord as any)._hasActiveDoc;
      delete (mergedRecord as any)._hasNoticeDoc;
      delete (mergedRecord as any)._hasReplyDoc;
      delete (mergedRecord as any)._hasOrderDoc;
      delete (mergedRecord as any)._hasIntimationDoc;

      // Re-attach parent Notice/OIO PDF if parent was stripped during normalize payload compaction
      if (mergedRecord.category === 'Appeal' && (item.linkedNoticeSummary?.id || mergedRecord.previousNoticeRef)) {
        const parentExisting = consolidatedRecords.find(
          r =>
            (item.linkedNoticeSummary?.id && r.id === item.linkedNoticeSummary.id) ||
            (mergedRecord.previousNoticeRef &&
              String(r.referenceNo || '').trim().toUpperCase() ===
                String(mergedRecord.previousNoticeRef).trim().toUpperCase() &&
              (r.category || 'Notice') === 'Notice')
        );
        if (parentExisting) {
          if (!mergedRecord.noticeDocData && parentExisting.noticeDocData) {
            mergedRecord.noticeDocData = parentExisting.noticeDocData;
            mergedRecord.noticeDocName = mergedRecord.noticeDocName || parentExisting.noticeDocName;
          }
          const extras: any[] = [...(Array.isArray(parentExisting.portalDocuments) ? parentExisting.portalDocuments : [])];
          if (parentExisting.noticeDocData) {
            extras.push({
              tab: 'Notice',
              title: `Original Notice (${parentExisting.referenceNo || 'SCN'})`,
              refNo: parentExisting.referenceNo,
              date: parentExisting.issuedDate,
              fileName: parentExisting.noticeDocName || `${parentExisting.referenceNo}_Notice.pdf`,
              dataUrl: parentExisting.noticeDocData,
            });
          }
          if (parentExisting.orderDocData) {
            extras.push({
              tab: 'Order',
              title: `Impugned OIO (${parentExisting.oioRefNo || parentExisting.referenceNo || 'Order'})`,
              refNo: parentExisting.oioRefNo || parentExisting.referenceNo,
              date: parentExisting.orderDate,
              fileName: parentExisting.orderDocName || `${parentExisting.oioRefNo || parentExisting.referenceNo}_OIO.pdf`,
              dataUrl: parentExisting.orderDocData,
            });
          }
          if (extras.length > 0) {
            const curDocs = [...(Array.isArray(mergedRecord.portalDocuments) ? mergedRecord.portalDocuments : [])];
            const seenKeys = new Set(curDocs.map((d: any) => `${d.tab || ''}|${d.refNo || ''}|${d.fileName || ''}`));
            extras.forEach((ex: any) => {
              const ek = `${ex.tab || ''}|${ex.refNo || ''}|${ex.fileName || ''}`;
              if (!seenKeys.has(ek)) {
                seenKeys.add(ek);
                curDocs.push(ex);
              } else {
                const idx = curDocs.findIndex((d: any) => `${d.tab || ''}|${d.refNo || ''}|${d.fileName || ''}` === ek);
                if (idx >= 0 && !curDocs[idx].dataUrl && ex.dataUrl) {
                  curDocs[idx] = { ...curDocs[idx], dataUrl: ex.dataUrl };
                }
              }
            });
            mergedRecord.portalDocuments = curDocs;
          }
        }
      }

      if (item.hasOrderStage && item.orderOutcome === 'Demand' && item.createAppealOnDemand && mergedRecord.category !== 'Appeal') {
        mergedRecord.oioRefNo = mergedRecord.oioRefNo || item.record.oioRefNo || item.record.referenceNo;
        mergedRecord.oioDate = mergedRecord.oioDate || item.record.orderDate;
      }

      if (mergedRecord.category === 'Appeal' && !mergedRecord.preDepositAmount) {
        const preDep = calculateStatutoryAppealPreDeposit(mergedRecord.taxAmount, mergedRecord.totalDemandAmount);
        if (preDep.amount > 0) mergedRecord.preDepositAmount = preDep.amount;
      }

      if (!mergedRecord.clientId && targetClient) mergedRecord.clientId = targetClient.id;
      if (!mergedRecord.clientName && targetClient) {
        mergedRecord.clientName = targetClient.tradeName || targetClient.legalName;
      }

      if (mergedRecord.activeDocData) pdfAttachedCount++;
      if (mergedRecord.replyDocData) pdfAttachedCount++;

      if (mergedRecord.activeDocData && getGoogleDriveAccessToken() && targetClient) {
        try {
          const archived = await archiveLitigationDocToGoogleVault({
            dataUrl: mergedRecord.activeDocData,
            fileName:
              mergedRecord.activeDocName ||
              `${mergedRecord.activeDocType || 'Notice'}_${mergedRecord.referenceNo}.pdf`,
            gstin: targetClient.gstProfile?.gstin || ctx.portalGstin || '',
            clientName: targetClient.tradeName || targetClient.legalName,
            category: (mergedRecord.category as LitigationCategory) || 'Notice',
            docType: mergedRecord.activeDocType || 'Notice',
            formType: mergedRecord.formType,
            referenceNo: mergedRecord.referenceNo || mergedRecord.oioRefNo,
            arn: mergedRecord.arn || mergedRecord.replyReferenceNo,
            previousNoticeDriveId:
              baseExisting?.activeDocType === 'Notice' && mergedRecord.activeDocType === 'Order'
                ? baseExisting.activeDocDriveId
                : undefined,
          });
          if (archived.driveUrl) driveArchivedCount++;
          if (archived.warnings?.length) driveWarnings.push(...archived.warnings);
          mergedRecord.activeDocDriveId = archived.driveId || mergedRecord.activeDocDriveId || '';
          mergedRecord.activeDocDriveUrl = archived.driveUrl || mergedRecord.activeDocDriveUrl || '';
          mergedRecord.activeDocGmailId = archived.gmailId || mergedRecord.activeDocGmailId || '';
          mergedRecord.activeDocGmailUrl = archived.gmailUrl || mergedRecord.activeDocGmailUrl || '';
          mergedRecord.activeDocGmailAccount = archived.gmailAccount || mergedRecord.activeDocGmailAccount || '';
        } catch (err: any) {
          driveWarnings.push(err?.message || 'Google Drive upload failed');
        }
      } else if (mergedRecord.activeDocData && !getGoogleDriveAccessToken()) {
        driveWarnings.push('Google Drive not connected — PDF saved in App Vault only (connect in Settings > Gmail Vault & Watcher).');
      }

      const savedNotice = await api.saveLitigationRecord(mergedRecord);
      savedBatchRecords.push(savedNotice);
      if (baseExisting) updatedCount++;
      else createdCount++;

      // Bidirectional merge: when an Appeal saves with parent Notice / OIO ref (or FY match),
      // attach Appeal ARN/Order Date onto parent Notice AND shift Demand Notice -> Drop ("Relief in Appeal") on Appeal Drop!
      if (mergedRecord.category === 'Appeal') {
        const refSet = new Set(
          [mergedRecord.previousNoticeRef, mergedRecord.oioRefNo, mergedRecord.demandId]
            .map(v => String(v || '').trim().toUpperCase())
            .filter(Boolean)
        );
        const targetCid = mergedRecord.clientId || targetClient?.id;
        const appealFyToken = String(mergedRecord.taxPeriod || '').trim().toUpperCase();
        const noticePoolForParent = [...savedBatchRecords, ...consolidatedRecords].filter(
          r => (r.category || 'Notice') === 'Notice' && (!targetCid || r.clientId === targetCid) && r.id
        );
        const parentNotice =
          (refSet.size > 0
            ? noticePoolForParent.find(
                r =>
                  r.status === 'Demand' &&
                  [r.referenceNo, r.oioRefNo, r.caseId, r.demandId].some(
                    tok => tok && refSet.has(String(tok).trim().toUpperCase())
                  )
              ) ||
              noticePoolForParent.find(r =>
                [r.referenceNo, r.oioRefNo, r.caseId, r.demandId].some(
                  tok => tok && refSet.has(String(tok).trim().toUpperCase())
                )
              )
            : undefined) ||
          (appealFyToken
            ? noticePoolForParent.find(
                r =>
                  r.status === 'Demand' &&
                  String(r.taxPeriod || '').trim().toUpperCase() === appealFyToken
              ) ||
              noticePoolForParent.find(r => String(r.taxPeriod || '').trim().toUpperCase() === appealFyToken)
            : undefined);
        const appealArnVal = mergedRecord.arn || mergedRecord.replyReferenceNo || mergedRecord.referenceNo || '';
        const appealOrderVal = mergedRecord.orderDate || mergedRecord.filedDate || '';
        const reliefPatch =
          savedNotice.status === 'Drop' && !savedNotice.isDemandPaid && parentNotice
            ? buildParentNoticeAppealReliefPatch(parentNotice, savedNotice)
            : null;
        if (
          parentNotice &&
          (!parentNotice.challengedInAppeal ||
            parentNotice.appealStatus !== savedNotice.status ||
            (appealArnVal && parentNotice.aioArn !== appealArnVal) ||
            (appealOrderVal && parentNotice.aioDate !== appealOrderVal) ||
            Boolean(
              reliefPatch &&
                (parentNotice.status !== 'Drop' ||
                  parentNotice.isDemandPaid ||
                  !/\brelief\s+in\s+appeal\b/i.test(String(parentNotice.remarks || '')))
            ))
        ) {
          if (reliefPatch) {
            const shiftedParent = await syncParentNoticeOnAppealRelief(savedNotice, noticePoolForParent).catch(
              () => null
            );
            if (shiftedParent) savedBatchRecords.push(shiftedParent);
          } else {
            const updatedParentOnly = await api
              .saveLitigationRecord({
                ...parentNotice,
                challengedInAppeal: true,
                appealStatus: savedNotice.status || parentNotice.appealStatus,
                aioArn: parentNotice.aioArn || appealArnVal,
                aioDate: appealOrderVal || parentNotice.aioDate,
              })
              .catch(() => null);
            if (updatedParentOnly) savedBatchRecords.push(updatedParentOnly);
          }
        }
      }

      if (autoBillOnSync && targetClient) {
        const cat = (mergedRecord.category || 'Notice') as LitigationCategory;
        if (cat === 'Notice' && finalStatus === 'Filed' && baseExisting?.status !== 'Filed') {
          const bRes = await autoBillForLitigationStage({ client: targetClient, record: savedNotice, scope: 'notice_reply' }).catch(() => null);
          if (bRes?.status === 'created') billedCount++;
        } else if (cat === 'Notice' && finalStatus === 'Drop' && baseExisting?.status !== 'Drop') {
          const bRes = await autoBillForLitigationStage({ client: targetClient, record: savedNotice, scope: 'notice_drop' }).catch(() => null);
          if (bRes?.status === 'created') billedCount++;
        } else if (cat === 'Appeal' && finalStatus === 'Filed' && baseExisting?.status !== 'Filed') {
          const bRes = await autoBillForLitigationStage({ client: targetClient, record: savedNotice, scope: 'appeal_filing' }).catch(() => null);
          if (bRes?.status === 'created') billedCount++;
        } else if (cat === 'Appeal' && finalStatus === 'Drop' && baseExisting?.status !== 'Drop') {
          const bRes = await autoBillForLitigationStage({ client: targetClient, record: savedNotice, scope: 'appeal_drop' }).catch(() => null);
          if (bRes?.status === 'created') billedCount++;
        }
      }

      // If Demand Order & user wants Appeal U/s 107 tracked -> create Pending Appeal + 90-day Reminder!
      if (
        item.hasOrderStage &&
        item.orderOutcome === 'Demand' &&
        item.createAppealOnDemand &&
        (mergedRecord.category || 'Notice') === 'Notice'
      ) {
        const orderRef = mergedRecord.oioRefNo || item.record.referenceNo || '';
        const noticeRef = mergedRecord.referenceNo || '';
        const orderDt = mergedRecord.orderDate || new Date().toISOString().split('T')[0];
        const appealDue = addDaysIso(orderDt, 90);
        const preDep = calculateStatutoryAppealPreDeposit(mergedRecord.taxAmount, mergedRecord.totalDemandAmount);

        const existingAppeal = [...consolidatedRecords, ...savedBatchRecords, ...itemsToSave.map(x => x.record)].find(
          r =>
            r &&
            r.category === 'Appeal' &&
            (!r.clientId || r.clientId === (mergedRecord.clientId || targetClient?.id)) &&
            ((orderRef && (r.oioRefNo === orderRef || r.referenceNo === orderRef || r.previousNoticeRef === orderRef)) ||
              (noticeRef && (r.previousNoticeRef === noticeRef || r.oioRefNo === noticeRef)))
        );

        if (existingAppeal) {
          continue;
        }

        const appealPayload: Partial<LitigationRecord> = {
          ...(existingAppeal || {}),
          clientId: mergedRecord.clientId || targetClient?.id || '',
          clientName: mergedRecord.clientName || targetClient?.tradeName || targetClient?.legalName || '',
          category: 'Appeal',
          status: existingAppeal?.status || 'Pending',
          formType: 'APL-01',
          referenceNo: existingAppeal?.referenceNo || orderRef || `APL-${noticeRef}`,
          oioRefNo: orderRef || noticeRef,
          oioDate: orderDt,
          previousNoticeRef: noticeRef,
          previousNoticeSection: mergedRecord.section,
          section: '107',
          taxPeriod: mergedRecord.taxPeriod,
          issuingAuthority: 'Appellate Authority (JC / ADC Appeals)',
          issuedDate: orderDt,
          dueDate: existingAppeal?.dueDate || appealDue,
          taxAmount: mergedRecord.taxAmount,
          interestAmount: mergedRecord.interestAmount,
          penaltyAmount: mergedRecord.penaltyAmount,
          totalDemandAmount: mergedRecord.totalDemandAmount,
          preDepositAmount: existingAppeal?.preDepositAmount || (preDep.amount > 0 ? preDep.amount : undefined),
          activeDocType: 'Order',
          activeDocData: mergedRecord.orderDocData || mergedRecord.activeDocData,
          activeDocName: mergedRecord.orderDocName || mergedRecord.activeDocName,
          activeDocDriveId: mergedRecord.activeDocDriveId,
          activeDocDriveUrl: mergedRecord.activeDocDriveUrl,
          remarks: `Appeal u/s 107 against Demand Order ${orderRef || noticeRef}. 90-day filing due: ${appealDue}.${
            preDep.amount > 0
              ? ` Pre-Deposit (10% u/s 107(6)${preDep.basis === 'demand_est_10pct' ? ' est.' : ''}): Rs.${preDep.amount.toLocaleString('en-IN')}.`
              : ''
          }`,
        };

        const savedAppeal = await api.saveLitigationRecord(appealPayload);
        if (savedNotice?.id) {
          await api.saveLitigationRecord({
            ...savedNotice,
            challengedInAppeal: true,
            appealStatus: savedAppeal.status || 'Pending',
            aioArn: savedNotice.aioArn || savedAppeal.arn || savedAppeal.referenceNo,
          }).catch(() => {});
        }
        if (!existingAppeal) {
          appealsCreatedCount++;
          if (autoBillOnSync && targetClient) {
            const bRes = await autoBillForLitigationStage({ client: targetClient, record: savedAppeal, scope: 'appeal_filing' }).catch(() => null);
            if (bRes?.status === 'created') billedCount++;
          }
        }
        void savedNotice;
      }
    }

    let deletedSupersededCount = 0;
    const savedIdsSet = new Set(savedBatchRecords.map(r => r.id).filter(Boolean));
    for (const parentUpd of ctx.linkedParentNoticeUpdates || []) {
      const pRec = parentUpd?.record;
      if (!pRec?.id || savedIdsSet.has(pRec.id)) continue;
      const overridingAppeal = savedBatchRecords.find(
        r =>
          r.category === 'Appeal' &&
          ((pRec.aioArn && (r.arn === pRec.aioArn || r.referenceNo === pRec.aioArn)) ||
            (pRec.aioRefNo && r.aioRefNo === pRec.aioRefNo))
      );
      if (overridingAppeal && overridingAppeal.status !== 'Drop' && pRec.status === 'Drop') continue;
      const existingFull = consolidatedRecords.find(r => r.id === pRec.id);
      const mergedParent = existingFull
        ? {
            ...existingFull,
            ...pRec,
            portalDocuments: pRec.portalDocuments?.length ? pRec.portalDocuments : existingFull.portalDocuments,
          }
        : pRec;
      await api.saveLitigationRecord(mergedParent).catch(() => {});
    }
    for (const delId of ctx.supersededRecordIds || []) {
      if (!delId || savedIdsSet.has(delId)) continue;
      try {
        await api.deleteLitigationRecord(delId);
        deletedSupersededCount++;
      } catch (err) {
        console.warn('[GSTNoticeSync] Failed to delete superseded Sec 61 record:', delId, err);
      }
    }

    const totalSkipped = ctx.portalSkipped + ctx.backendSkipped;
    const summaryText = `${createdCount} new • ${updatedCount} linked/updated${deletedSupersededCount ? ` • ${deletedSupersededCount} Sec 61 removed` : ''} • ${totalSkipped} skipped`;

    // Never shift client-wide lastNoticeSyncDate / lastAppealSyncDate when syncing one particular Notice or Appeal!
    if (targetClient && targetClient.gstProfile && !targetRecord) {
      const hasNoticeSaved =
        savedBatchRecords.some(r => (r.category || 'Notice') === 'Notice') ||
        effectiveSyncScope === 'Notice' ||
        effectiveSyncScope === 'Both';
      const hasAppealSaved =
        savedBatchRecords.some(r => r.category === 'Appeal') ||
        effectiveSyncScope === 'Appeal' ||
        effectiveSyncScope === 'Both';
      const nextPatch: Record<string, string> = {};
      if (hasNoticeSaved) {
        nextPatch.lastNoticeSyncDate = ctx.nextDate;
        nextPatch.lastNoticeSyncAt = new Date().toISOString();
        nextPatch.lastNoticeSyncSummary = summaryText;
      }
      if (hasAppealSaved) {
        nextPatch.lastAppealSyncDate = ctx.nextDate;
        nextPatch.lastAppealSyncAt = new Date().toISOString();
      }

      const freshClients = await api.getClients(true).catch(() => [targetClient]);
      const latestTarget = freshClients.find(c => c.id === targetClient.id) || targetClient;
      await api.saveClient({
        ...latestTarget,
        gstProfile: {
          ...latestTarget.gstProfile,
          ...nextPatch,
        },
      });
    }

    queryClient.invalidateQueries({ queryKey: ['gst_notice_pending'] });
    queryClient.invalidateQueries({ queryKey: ['gst_notice_filed'] });
    queryClient.invalidateQueries({ queryKey: ['gst_notice_demand'] });
    queryClient.invalidateQueries({ queryKey: ['gst_notice_drop'] });
    queryClient.invalidateQueries({ queryKey: ['gst_appeal_pending'] });
    queryClient.invalidateQueries({ queryKey: ['gst_appeal_filed'] });
    queryClient.invalidateQueries({ queryKey: ['gst_appeal_demand'] });
    queryClient.invalidateQueries({ queryKey: ['gst_appeal_drop'] });
    queryClient.invalidateQueries({ queryKey: ['litigation_filing_page_data'] });
    queryClient.invalidateQueries({ queryKey: ['litigationRecords'] });
    queryClient.invalidateQueries({ queryKey: ['reminders_data'] });
    queryClient.invalidateQueries({ queryKey: ['invoices'] });
    queryClient.invalidateQueries({ queryKey: ['category_items', 'invoice'] });
    queryClient.invalidateQueries({ queryKey: ['clients'] });
    window.dispatchEvent(new Event('clientify_db_change'));

    if (batchRunning) {
      advanceBatchQueue({
        clientId: targetClient?.id || '',
        clientName: targetClient?.tradeName || targetClient?.legalName || ctx.portalGstin || 'Client',
        gstin: targetClient?.gstProfile?.gstin || ctx.portalGstin || '',
        status: 'completed',
        detail: `${summaryText}${appealsCreatedCount ? ` • ${appealsCreatedCount} Appeal` : ''}${billedCount ? ` • ${billedCount} Invoice` : ''}`,
        created: createdCount,
        updated: updatedCount,
        appeals: appealsCreatedCount,
        billed: billedCount,
      });
      return;
    }

    onSynced?.();
    setReviewItems([]);
    setPendingContext(null);
    const uniqueDriveWarnings = Array.from(new Set(driveWarnings.filter(Boolean)));
    const combinedWarnings = [...(ctx.warnings || []), ...uniqueDriveWarnings];
    setResultSummary({
      createdCount,
      updatedCount,
      appealsCreatedCount,
      billedCount,
      skippedCount: totalSkipped,
      pdfAttachedCount,
      previousSyncDate: ctx.previousSyncDate,
      nextSyncDate: ctx.nextDate,
      scannedSections: ctx.scannedSections,
      warnings: combinedWarnings,
      skippedDetails: ctx.skippedDetails || [],
    });
    setSyncState('completed');
    setStageMessage(
      `Saved cleanly! ${createdCount} new, ${updatedCount} linked/updated${deletedSupersededCount ? `, ${deletedSupersededCount} old Sec 61 removed` : ''}${driveArchivedCount ? `, ${driveArchivedCount} PDF(s) saved to Drive` : ''}${appealsCreatedCount ? `, ${appealsCreatedCount} Appeal + 90-day Reminder` : ''}${billedCount ? `, ${billedCount} Fee Invoice created` : ''} (${totalSkipped} skipped). Watermark: ${ctx.nextDate}`
    );
    if (driveArchivedCount > 0) {
      toast.success(`Notices/Orders updated & ${driveArchivedCount} PDF(s) archived to Google Drive!`);
    } else {
      toast.success('Notices, Replies, Orders & Reminders updated cleanly!');
      if (pdfAttachedCount > 0 && uniqueDriveWarnings.length > 0) {
        toast.info(uniqueDriveWarnings[0]);
      }
    }
    } finally {
      savingLockRef.current = false;
    }
  };

  // Keep ref pointing at latest commitReviewedItems closure for optional auto-save without stale state
  commitReviewedItemsRef.current = commitReviewedItems;

  // Bridge listener for GST Notice Sync messages from Chrome/Edge Extension
  useEffect(() => {
    if (!isOpen) return;

    const pingExt = () => {
      if (document.documentElement?.dataset?.clientifyExtVersion) {
        setExtensionInstalled(true);
      }
      window.postMessage({ type: 'CLIENTIFY_EXTENSION_PING' }, '*');
    };

    const handleMessage = async (event: MessageEvent) => {
      if (event.source !== window || !event.data || typeof event.data !== 'object') return;
      const msg = event.data;

      if (msg.type === 'CLIENTIFY_EXTENSION_READY') {
        setExtensionInstalled(true);
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_NOTICE_TAB_OPENED') {
        if (tabOpenAckTimerRef.current) {
          window.clearTimeout(tabOpenAckTimerRef.current);
          tabOpenAckTimerRef.current = null;
        }
        setShowManualPortalHint(false);
        setErrorText('');
        setSyncState('syncing');
        setStageMessage('GST Portal tab opened & filling User ID / Password... Enter CAPTCHA & click Login!');
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_NOTICE_PROGRESS') {
        if (tabOpenAckTimerRef.current) {
          window.clearTimeout(tabOpenAckTimerRef.current);
          tabOpenAckTimerRef.current = null;
        }
        setShowManualPortalHint(false);
        setErrorText('');
        setSyncState('syncing');
        setStageMessage(msg.stageMessage || 'Fetching GST Notices & Orders...');
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_NOTICE_ERROR' || msg.type === 'CLIENTIFY_EXTENSION_ERROR') {
        if (tabOpenAckTimerRef.current) {
          window.clearTimeout(tabOpenAckTimerRef.current);
          tabOpenAckTimerRef.current = null;
        }
        setShowManualPortalHint(true);
        setSyncState('error');
        if (msg.errorCode === 'INVALID_CREDENTIALS') {
          setBatchRunning(false);
        }
        const m = msg.error || 'GST Notice & Order sync failed.';
        setErrorText(m);
        toast.error(m);
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_NOTICE_RESULT' && msg.extracted) {
        setErrorText('');
        setSyncState('syncing');
        setStageMessage('Cross-matching Notice Ref / ARN / Demand IDs across party records...');

        try {
          const portalGstin = String(msg.extracted.gstin || '').trim().toUpperCase();
          const targetClient =
            selectedClient ||
            gstClients.find(
              c => (c.gstProfile?.gstin || '').trim().toUpperCase() === portalGstin
            ) ||
            null;

          const targetRecords = targetClient
            ? consolidatedRecords.filter(r => r.clientId === targetClient.id)
            : consolidatedRecords;

          // Strip heavy base64 PDF blobs from existingRecords before hitting /normalize-notices-sync
          // while keeping boolean flags & portalDocuments metadata so server reconciliation stays exact and fast.
          const compactExistingRecords = targetRecords.map((r: any) => {
            const {
              activeDocData,
              noticeDocData,
              replyDocData,
              orderDocData,
              intimationDocData,
              portalDocuments,
              ...rest
            } = r || {};
            return {
              ...rest,
              _hasActiveDoc: Boolean(activeDocData),
              _hasNoticeDoc: Boolean(noticeDocData),
              _hasReplyDoc: Boolean(replyDocData),
              _hasOrderDoc: Boolean(orderDocData),
              _hasIntimationDoc: Boolean(intimationDocData),
              ...(Array.isArray(portalDocuments)
                ? {
                    portalDocuments: portalDocuments.map((d: any) => {
                      if (!d) return d;
                      const { dataUrl, ...meta } = d;
                      return { ...meta, _hasDataUrl: Boolean(dataUrl) };
                    }),
                  }
                : {}),
            };
          });

          const normRes = await api.normalizeGstNoticesSyncPayload(msg.extracted, {
            existingRecords: compactExistingRecords as any,
            client: targetClient,
            fallbackInput: msg.fallbackInput || buildPayloadForClient(targetClient),
          });

          const data = normRes.data || {};
          const rawItems = Array.isArray(data.recordsToSave) ? data.recordsToSave : [];
          const stats = data.stats || {};
          const mergedSkippedMap = new Map<string, { referenceNo?: string; date?: string; reason?: string }>();
          [
            ...(Array.isArray(msg.extracted?.skippedItems) ? msg.extracted.skippedItems : []),
            ...(Array.isArray(data.skippedItems) ? data.skippedItems : []),
          ].forEach((s: any) => {
            if (!s) return;
            const k = `${String(s.referenceNo || '').trim().toUpperCase()}|${String(s.reason || '').trim()}`;
            if (!mergedSkippedMap.has(k)) {
              mergedSkippedMap.set(k, {
                referenceNo: s.referenceNo || s.caseId || 'Case',
                date: s.date || '',
                reason: s.reason || 'Skipped',
              });
            }
          });
          const mergedSkippedDetails = Array.from(mergedSkippedMap.values());
          setShowSkippedDetails(false);
          const ctx = {
            targetClient,
            portalGstin,
            portalSkipped: Number(msg.extracted?.skippedCount || 0),
            backendSkipped: Number(stats.skippedCount || 0),
            nextDate:
              stats.nextSyncDate ||
              effectiveCutoffDate ||
              new Date().toISOString().split('T')[0],
            previousSyncDate: stats.previousSyncDate || effectiveCutoffDate,
            scannedSections: msg.extracted?.scannedSections || [],
            warnings: msg.extracted?.stepWarnings || [],
            skippedDetails: mergedSkippedDetails,
            supersededRecordIds: Array.isArray(data.supersededRecordIds) ? data.supersededRecordIds : [],
            supersededNotices: Array.isArray(data.supersededNotices) ? data.supersededNotices : [],
            linkedParentNoticeUpdates: Array.isArray(data.linkedParentNoticeUpdates) ? data.linkedParentNoticeUpdates : [],
          };

          if (rawItems.length === 0) {
            await commitReviewedItems([], ctx);
            return;
          }

          const appealRefTokensInBatch = new Set<string>();
          rawItems.forEach((it: any) => {
            if (it?.record?.category === 'Appeal') {
              [it.record.previousNoticeRef, it.record.oioRefNo, it.record.demandId, it.record.referenceNo].forEach(tok => {
                const clean = String(tok || '').trim().toUpperCase();
                if (clean) appealRefTokensInBatch.add(clean);
              });
            }
          });
          targetRecords.forEach(r => {
            if (r.category === 'Appeal') {
              [r.previousNoticeRef, r.oioRefNo, r.demandId].forEach(tok => {
                const clean = String(tok || '').trim().toUpperCase();
                if (clean) appealRefTokensInBatch.add(clean);
              });
            }
          });

          const seenReviewKeys = new Set<string>();
          const preparedReview: ReviewSyncItem[] = [];
          rawItems.forEach((it: any, idx: number) => {
            const cat = String(it.record?.category || scopeCategory || 'Notice');
            const idKey = String(
              it.matchedNoticeSummary?.id ||
                it.record?.id ||
                it.record?.referenceNo ||
                it.record?.oioRefNo ||
                idx
            )
              .trim()
              .toUpperCase();
            const dedupeKey = `${cat}::${idKey}`;
            if (seenReviewKeys.has(dedupeKey)) return;
            seenReviewKeys.add(dedupeKey);

            const outcome: 'Drop' | 'Demand' =
              it.suggestedOrderOutcome === 'Drop' ? 'Drop' : 'Demand';
            const noticeRefMatchTokens = [
              it.record?.referenceNo,
              it.record?.oioRefNo,
              it.record?.demandId,
            ]
              .map(t => String(t || '').trim().toUpperCase())
              .filter(Boolean);
            const alreadyHasAppeal = noticeRefMatchTokens.some(t => appealRefTokensInBatch.has(t));
            const targetIdSameCategory =
              it.matchedNoticeSummary?.id && (!it.matchedNoticeSummary?.category || it.matchedNoticeSummary.category === cat)
                ? it.matchedNoticeSummary.id
                : it.record?.id || '';
            preparedReview.push({
              key: `${cat}_${idKey}_${idx}`,
              include: true,
              record: it.record,
              targetRecordId: targetIdSameCategory,
              matchConfidence: it.matchConfidence || (it.matchedNoticeSummary ? 'exact' : 'new'),
              matchReason: it.matchReason || '',
              hasOrderStage: Boolean(it.hasOrderStage),
              orderOutcome: outcome,
              // Keep unappealed Demand Orders strictly on Demand Orders page by default;
              // Appeal Pending is created only when user chooses "Challenge in First Appeal" (or explicitly checks this toggle).
              createAppealOnDemand: Boolean(alreadyHasAppeal && false),
              dueDateValue: it.record?.dueDate || '',
              dueDateUpdated: Boolean(it.dueDateUpdated),
              taxPeriodValue: it.record?.taxPeriod || '',
              sectionValue: it.record?.section || (cat === 'Appeal' ? '107' : ''),
              filedDateValue: it.record?.filedDate || '',
              hearingDateValue: it.record?.hearingDate || '',
              orderDateValue: it.record?.orderDate || '',
              consolidatedFromSec61: Boolean(it.consolidatedFromSec61),
              linkedNoticeSummary: it.linkedNoticeSummary || null,
            });
          });

          const canAutoSaveAll = Boolean(
            autoSaveBatchResults &&
              preparedReview.length > 0 &&
              preparedReview.every(item => item.matchConfidence !== 'ambiguous') &&
              commitReviewedItemsRef.current
          );
          if (canAutoSaveAll && commitReviewedItemsRef.current) {
            await commitReviewedItemsRef.current(preparedReview, ctx);
            return;
          }

          setPendingContext(ctx);
          setReviewItems(preparedReview);
          setSyncState('review');
          setStageMessage(
            `Found ${preparedReview.length} new/updated item(s). Review Order type (Drop vs Demand -> Appeal) & linked Notice below before saving!`
          );
        } catch (err: any) {
          setSyncState('error');
          const m = err?.message || 'Failed to process extracted GST Notices/Orders.';
          setErrorText(m);
          toast.error(m);
        }
      }
    };

    window.addEventListener('message', handleMessage);
    window.addEventListener('focus', pingExt);
    pingExt();
    const t = window.setTimeout(pingExt, 600);
    return () => {
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('focus', pingExt);
      window.clearTimeout(t);
    };
  }, [isOpen, selectedClient, gstClients, effectiveCutoffDate, forceFullResync, autoLogoutAfterSync, autoFillOnOpen, autoBillOnSync, autoSaveBatchResults, clearCookies, targetRecord, scopeCategory, effectiveSyncScope, consolidatedRecords, batchRunning, batchQueueIds, batchIndex]);

  if (!isOpen || typeof document === 'undefined') return null;

  const openFallbackPortalTab = (reasonMessage: string, clientOverride?: Client | null) => {
    const activeClient = clientOverride || selectedClient;
    const loginId = (activeClient?.gstProfile?.username || activeClient?.gstProfile?.gstin || '').trim();
    if (loginId && typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(loginId).catch(() => {});
    }
    const openedWin = window.open('https://services.gst.gov.in/services/login', '_blank', 'noopener,noreferrer');
    if (openedWin) {
      setSyncState('idle');
      setErrorText('');
      setStageMessage(reasonMessage);
      toast.info('GST Portal opened in new tab. Login karein, phir "Already Logged In? Sync Open Tab" dabayein.');
    } else {
      setSyncState('error');
      setErrorText(`${reasonMessage} (Browser popup blocked — niche "Open GST Portal Tab Manually" button par click karein.)`);
      toast.warning('Extension ne tab nahi khola aur browser ne popup block kar diya — "Open GST Portal Tab Manually" dabayein.');
    }
  };

  const dispatchNoticeOpenWithFallback = (clientObj: Client | null, explicitCutoff?: string) => {
    if (tabOpenAckTimerRef.current) {
      window.clearTimeout(tabOpenAckTimerRef.current);
      tabOpenAckTimerRef.current = null;
    }
    setShowManualPortalHint(false);

    const isExtReady =
      extensionInstalled ||
      (typeof document !== 'undefined' && Boolean(document.documentElement?.dataset?.clientifyExtVersion));

    if (!isExtReady) {
      openFallbackPortalTab(
        'Extension connected nahi hai — GST Portal naye tab me khol diya gaya hai (User ID copied). Auto-fill & Auto-fetch ke liye Extension ZIP install / reload karein, ya login karke "Already Logged In? Sync Open Tab" dabayein.',
        clientObj
      );
      return;
    }

    window.postMessage(
      {
        type: 'CLIENTIFY_EXTENSION_OPEN_NOTICE_LOGIN',
        payload: buildPayloadForClient(clientObj, explicitCutoff),
      },
      '*'
    );

    // Never hijack or open a duplicate blank tab via delayed window.open!
    // Unlock retry/manual button after 3s if no ack arrives so UI never stays frozen.
    tabOpenAckTimerRef.current = window.setTimeout(() => {
      tabOpenAckTimerRef.current = null;
      setSyncState('idle');
      setShowManualPortalHint(true);
      setStageMessage(
        'Extension se naya tab confirmation nahi mili — agar tab nahi khula hai to edge://extensions me Clientify extension Reload ↻ + page F5 refresh karein, ya "Open Manually ↗" click karein.'
      );
    }, 3000);
  };

  const handleStartBatchQueue = () => {
    const queue = batchSelectedIds.filter(id => gstClients.some(c => c.id === id));
    if (queue.length === 0) {
      toast.error('Please select at least 1 GST client for the batch queue.');
      return;
    }
    const firstClient = gstClients.find(c => c.id === queue[0]) || null;
    if (!firstClient) return;

    setBatchQueueIds(queue);
    setBatchIndex(0);
    setBatchResults([]);
    setBatchRunning(true);
    setSelectedClientId(firstClient.id);
    setErrorText('');
    setResultSummary(null);
    setReviewItems([]);
    setSyncState('syncing');
    const cutoff = forceFullResync ? '' : getClientStoredWatermark(firstClient);
    setStageMessage(
      `Batch Queue (1/${queue.length}): Opening GST Portal for ${firstClient.tradeName || firstClient.legalName}... Solve CAPTCHA & click Login.`
    );
    dispatchNoticeOpenWithFallback(firstClient, cutoff);
  };

  const handleOpenLoginAndSync = () => {
    if (!selectedClient && !targetRecord) {
      toast.error('Please select a GST client first.');
      return;
    }
    setErrorText('');
    setResultSummary(null);
    setReviewItems([]);
    setSyncState('syncing');
    setStageMessage(
      targetRecord
        ? `Opening GST Portal & targeting Notice/Case "${targetRecord.referenceNo}" (checking internal Replies & Orders)...`
        : autoFillOnOpen
          ? 'Opening GST Portal & filling User ID / Password... Solve CAPTCHA & click Login; Clientify fetches only after last synced date!'
          : 'Opening GST Portal... Log in & wait 5s for incremental Notice/Order fetch!'
    );
    dispatchNoticeOpenWithFallback(selectedClient);
  };

  const handleSyncActiveTab = () => {
    setErrorText('');
    setResultSummary(null);
    setReviewItems([]);
    setSyncState('syncing');
    setStageMessage(
      targetRecord
        ? `Scanning active GST tab specifically for Case "${targetRecord.referenceNo}"...`
        : 'Scanning active GST Portal tab for new Notices, Replies & Orders...'
    );
    window.postMessage(
      {
        type: 'CLIENTIFY_EXTENSION_START_NOTICE_SYNC',
        payload: buildPayloadForClient(selectedClient),
      },
      '*'
    );
  };

  const handleApplyLastSync = () => {
    setErrorText('');
    window.postMessage({ type: 'CLIENTIFY_EXTENSION_GET_LAST_NOTICE' }, '*');
  };

  const busy = syncState === 'syncing' || syncState === 'saving';

  return createPortal(
    <div className="fixed inset-0 z-[1000050] bg-slate-950/65 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 animate-in fade-in duration-150">
      <div className={`bg-white dark:bg-slate-900 rounded-3xl w-full border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[92vh] ${syncState === 'review' ? 'max-w-5xl' : 'max-w-3xl'}`}>
        {/* Header */}
        <div className="px-6 py-4 bg-gradient-to-r from-indigo-950 via-slate-900 to-slate-900 text-white flex items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-pulse" />
              <h3 className="text-base font-black tracking-tight">
                {targetRecord
                  ? `Fetch Updates for Case ${targetRecord.referenceNo || targetRecord.oioRefNo}`
                  : effectiveSyncScope === 'Both'
                    ? 'GST Portal Notice + Appeal Complete Auto-Sync'
                    : effectiveSyncScope === 'Appeal'
                      ? 'GST Portal Appeal, Hearing & Order Auto-Sync'
                      : 'GST Portal Notice, Reply & Order Auto-Sync'}
              </h3>
            </div>
            <p className="text-[11px] text-indigo-200 mt-0.5">
              {targetRecord
                ? 'Directly opens this Notice/Appeal on GST Portal to check internal Replies & Orders (including different-ARN Orders) and updates Reminders.'
                : 'Skips unchanged items up to last fetched date, cross-matches Orders back to old Notices, and confirms Drop vs Demand Appeal.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {/* Extension Status Banner */}
          <div
            className={`p-3 rounded-2xl border flex flex-wrap items-center justify-between gap-2 ${
              extensionInstalled
                ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                : 'bg-amber-50/80 dark:bg-amber-950/25 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
            }`}
          >
            <span className="font-bold">
              {extensionInstalled
                ? '● Edge/Chrome GST Sync Extension Connected & Ready'
                : '⚪ Extension Not Detected — Install / Reload from Settings or Download ZIP'}
            </span>
            {!extensionInstalled && (
              <a
                href={api.getGstExtensionBundleUrl()}
                download="clientify-gst-extension.zip"
                onClick={async (e) => {
                  e.preventDefault();
                  try {
                    await api.downloadGstExtensionZip();
                    toast.success('Extension ZIP downloaded! Extract All -> Load unpacked (select folder with manifest.json).');
                  } catch (err: any) {
                    toast.error(err?.message || 'Extension ZIP download failed.');
                  }
                }}
                className="px-3 py-1 rounded-lg bg-violet-600 text-white font-black text-[11px]"
              >
                Download Extension (.zip)
              </a>
            )}
          </div>

          {/* Targeted Registered Case Card OR Client Picker */}
          {targetRecord ? (
            <div className="p-4 rounded-2xl bg-indigo-50/80 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10px] font-black uppercase text-indigo-700 dark:text-indigo-300">
                  Registered Case Lock ({targetRecord.category} • {targetRecord.status})
                </span>
                <span className="font-mono text-[11px] font-bold text-slate-700 dark:text-slate-200">
                  {selectedClient?.gstProfile?.gstin || 'GSTIN on Client'}
                </span>
              </div>
              <p className="text-sm font-black text-slate-900 dark:text-white">
                {selectedClient?.tradeName || targetRecord.clientName} — Ref: {targetRecord.referenceNo}
              </p>
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                U/s {targetRecord.section || '---'} • FY {targetRecord.taxPeriod || '---'} • Issued: {formatDate(targetRecord.issuedDate)} • Reply Due: {formatDate(targetRecord.dueDate)}
              </p>
            </div>
          ) : (
            <div className="space-y-3 bg-slate-50 dark:bg-slate-800/50 p-4 rounded-2xl border border-slate-200/80 dark:border-slate-700/80">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
                  <button
                    type="button"
                    disabled={busy || batchRunning}
                    onClick={() => setSyncMode('single')}
                    className={`px-3 py-1 rounded-lg text-[11px] font-black cursor-pointer transition-colors ${
                      syncMode === 'single'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Single Client
                  </button>
                  <button
                    type="button"
                    disabled={busy || batchRunning}
                    onClick={() => setSyncMode('batch')}
                    className={`px-3 py-1 rounded-lg text-[11px] font-black cursor-pointer transition-colors ${
                      syncMode === 'batch'
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Batch Queue ({gstClients.length} Clients)
                  </button>
                </div>

                <input
                  type="text"
                  value={clientSearch}
                  onChange={e => setClientSearch(e.target.value)}
                  placeholder="Filter client / GSTIN..."
                  className="h-7 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] w-48 outline-none focus:border-indigo-500"
                />
              </div>

              {syncMode === 'single' ? (
                <>
                  <select
                    value={selectedClientId}
                    onChange={e => setSelectedClientId(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold"
                  >
                    <option value="">-- Choose GST Client --</option>
                    {filteredClients.map(c => {
                      const lastDt =
                        effectiveSyncScope === 'Appeal'
                          ? c.gstProfile?.lastAppealSyncDate || c.gstProfile?.lastNoticeSyncDate
                          : effectiveSyncScope === 'Both'
                            ? ([c.gstProfile?.lastNoticeSyncDate, c.gstProfile?.lastAppealSyncDate].filter(Boolean).sort()[0] || '')
                            : c.gstProfile?.lastNoticeSyncDate;
                      return (
                        <option key={c.id} value={c.id}>
                          {(c.tradeName || c.legalName)} • {c.gstProfile?.gstin}
                          {lastDt ? ` (Last: ${formatDate(lastDt)})` : ' (Never Synced)'}
                        </option>
                      );
                    })}
                  </select>

                  {selectedClient && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-600 dark:text-slate-300">
                      <div>
                        <span className="font-bold">Saved Login ID:</span>{' '}
                        <span className="font-mono">
                          {selectedClient.gstProfile?.username || selectedClient.gstProfile?.gstin || '—'}
                        </span>
                        <span className="mx-2 text-slate-300">|</span>
                        <span className="font-bold">Password:</span>{' '}
                        <span>{selectedClient.gstProfile?.password ? 'Saved ✓' : 'Manual entry needed'}</span>
                      </div>
                      <div className="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 font-bold">
                        {storedWatermarkForClient
                          ? `Last Fetched Up To: ${formatDate(storedWatermarkForClient)}`
                          : `First Full ${scopeCategory} Scan`}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-bold text-slate-600 dark:text-slate-300">
                      Selected: <strong className="text-emerald-600">{batchSelectedIds.length}</strong> client(s)
                      {batchRunning && ` • Running ${batchIndex + 1}/${batchQueueIds.length}`}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy || batchRunning}
                        onClick={() =>
                          setBatchSelectedIds(
                            filteredClients
                              .filter(c => !getClientStoredWatermark(c))
                              .map(c => c.id)
                          )
                        }
                        className="px-2 py-1 rounded-lg bg-amber-100 text-amber-800 font-bold hover:bg-amber-200 cursor-pointer"
                      >
                        Select Unsynced
                      </button>
                      <button
                        type="button"
                        disabled={busy || batchRunning}
                        onClick={() => setBatchSelectedIds(filteredClients.map(c => c.id))}
                        className="px-2 py-1 rounded-lg bg-indigo-100 text-indigo-800 font-bold hover:bg-indigo-200 cursor-pointer"
                      >
                        Select All
                      </button>
                      <button
                        type="button"
                        disabled={busy || batchRunning}
                        onClick={() => setBatchSelectedIds([])}
                        className="px-2 py-1 rounded-lg bg-slate-200 text-slate-700 font-bold hover:bg-slate-300 cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  <div className="max-h-44 overflow-y-auto space-y-1 pr-1 bg-white dark:bg-slate-900 p-2 rounded-xl border border-slate-200 dark:border-slate-700">
                    {filteredClients.map(c => {
                      const checked = batchSelectedIds.includes(c.id);
                      const lastDt = getClientStoredWatermark(c);
                      return (
                        <label
                          key={c.id}
                          className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer text-[11px]"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              disabled={batchRunning}
                              checked={checked}
                              onChange={e =>
                                setBatchSelectedIds(prev =>
                                  e.target.checked ? [...prev, c.id] : prev.filter(id => id !== c.id)
                                )
                              }
                            />
                            <span className="font-bold text-slate-800 dark:text-slate-200 truncate">
                              {c.tradeName || c.legalName}
                            </span>
                            <span className="font-mono text-slate-400 shrink-0">
                              {c.gstProfile?.gstin}
                            </span>
                          </div>
                          <span
                            className={`px-1.5 py-0.5 rounded font-bold shrink-0 ${
                              lastDt
                                ? 'bg-slate-100 text-slate-600'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {lastDt ? formatDate(lastDt) : 'Never Synced'}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Cutoff & Options */}
          {syncState !== 'review' && (
            <div className="space-y-3">
              {!targetRecord && (
                <div className="p-3 rounded-2xl border border-indigo-200/80 dark:border-indigo-900/60 bg-indigo-50/40 dark:bg-indigo-950/20 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[10px] font-black uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                      Kya Sync Karna Hai? (Sync Scope)
                    </span>
                    <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                      Choose Notices Only, Appeals Only, or Both
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {[
                      { id: 'Notice' as const, label: 'Notices Only', desc: 'ASMT-10, 73, 74, 125 & Orders' },
                      { id: 'Appeal' as const, label: 'Appeals Only', desc: 'Appeal Admitted, APL-04 & PH' },
                      { id: 'Both' as const, label: 'Both (Notice + Appeal)', desc: 'Complete Litigation & Auto-Link' },
                    ].map(opt => {
                      const active = syncScope === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={busy || batchRunning}
                          onClick={() => setSyncScope(opt.id)}
                          className={`text-left px-3 py-2 rounded-xl border transition-all cursor-pointer disabled:opacity-50 ${
                            active
                              ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                              : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
                          }`}
                        >
                          <div className="text-xs font-black leading-tight">{opt.label}</div>
                          <div className={`text-[10px] mt-0.5 ${active ? 'text-indigo-100' : 'text-slate-400'}`}>
                            {opt.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {!targetRecord && (
                <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-2">
                  <label className="text-[10px] font-black uppercase text-slate-500 block">
                    Fetch New Portal Activity After Date
                  </label>
                  <input
                    type="date"
                    disabled={forceFullResync}
                    value={customFromDate}
                    onChange={e => setCustomFromDate(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold disabled:opacity-50"
                  />
                  <label className="flex items-center gap-2 text-[11px] font-bold text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={forceFullResync}
                      onChange={e => setForceFullResync(e.target.checked)}
                    />
                    <span>Force Full Re-Sync (Ignore last fetched date)</span>
                  </label>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                    Last date ke baad jo bhi naya Notice / Hearing / Order aayega use open karke related Notice/Appeal se match karke attach karega.
                  </p>
                </div>
              )}

              <div className={`p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-2 text-[11px] font-bold text-slate-700 dark:text-slate-300 ${targetRecord ? 'sm:col-span-2' : ''}`}>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoFillOnOpen}
                    onChange={e => setAutoFillOnOpen(e.target.checked)}
                  />
                  <span>Auto-fill Saved User ID & Password on Login</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={clearCookies}
                    onChange={e => setClearCookies(e.target.checked)}
                  />
                  <span>Clear Previous GST Cookies Before Opening</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoLogoutAfterSync}
                    onChange={e => {
                      const next = e.target.checked;
                      setAutoLogoutAfterSync(next);
                      localStorage.setItem(AUTO_LOGOUT_STORAGE_KEY, next ? 'true' : 'false');
                    }}
                  />
                  <span>Properly Logout GST Portal After Sync</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoBillOnSync}
                    onChange={e => setAutoBillOnSync(e.target.checked)}
                  />
                  <span>Auto-Create Fee Invoice on Filed / Relief / Appeal (Per Settings)</span>
                </label>
                {!targetRecord && (
                  <label className="flex items-center gap-2 cursor-pointer text-emerald-700 dark:text-emerald-300">
                    <input
                      type="checkbox"
                      checked={autoSaveBatchResults}
                      onChange={e => setAutoSaveBatchResults(e.target.checked)}
                    />
                    <span>Auto-Save Confident Drop / Demand Results (Skip Manual Review in Batch)</span>
                  </label>
                )}
              </div>
              </div>
            </div>
          )}

          {/* Action Buttons */}
          {syncState !== 'review' && (
            <div className="flex flex-wrap items-center gap-2">
              {syncMode === 'batch' && !targetRecord ? (
                <>
                  <button
                    type="button"
                    disabled={!extensionInstalled || busy || batchSelectedIds.length === 0 || batchRunning}
                    onClick={handleStartBatchQueue}
                    className="flex-1 min-w-[210px] h-10 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 shadow-sm"
                  >
                    <span>Start Batch Sync Queue ({batchSelectedIds.length} Clients)</span>
                  </button>
                  {batchRunning && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          advanceBatchQueue({
                            clientId: selectedClient?.id || '',
                            clientName: selectedClient?.tradeName || selectedClient?.legalName || 'Skipped Client',
                            gstin: selectedClient?.gstProfile?.gstin || '',
                            status: 'skipped',
                            detail: 'Skipped by user',
                            created: 0,
                            updated: 0,
                            appeals: 0,
                            billed: 0,
                          })
                        }
                        className="h-10 px-3.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs cursor-pointer"
                      >
                        Skip Client -&gt; Next
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBatchRunning(false);
                          setSyncState('idle');
                          setStageMessage('Batch Queue stopped by user.');
                        }}
                        className="h-10 px-3.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs cursor-pointer"
                      >
                        Stop Queue
                      </button>
                    </>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy || (!selectedClient && !targetRecord)}
                  onClick={handleOpenLoginAndSync}
                  className="flex-1 min-w-[210px] h-10 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 shadow-sm"
                >
                  <span>
                    {targetRecord
                      ? extensionInstalled
                        ? 'Auto-Login & Fetch This Case (Replies / Orders)'
                        : 'Open GST Portal & Fetch This Case'
                      : extensionInstalled
                        ? effectiveSyncScope === 'Both'
                          ? 'Auto-Login & Fetch Notices + Appeals'
                          : `Auto-Login & Fetch ${effectiveSyncScope}s / Orders`
                        : effectiveSyncScope === 'Both'
                          ? 'Open GST Portal & Sync Notices + Appeals'
                          : `Open GST Portal & Sync ${effectiveSyncScope}s`}
                  </span>
                </button>
              )}

              <button
                type="button"
                disabled={!extensionInstalled || busy}
                onClick={handleSyncActiveTab}
                className="h-10 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
              >
                Already Logged In? Sync Open Tab
              </button>

              <button
                type="button"
                disabled={!extensionInstalled || busy}
                onClick={handleApplyLastSync}
                className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                Pull Last
              </button>
            </div>
          )}

          {/* Stage Status */}
          {stageMessage && (
            <div
              className={`p-3 rounded-2xl border text-xs font-bold flex flex-wrap items-center justify-between gap-2 ${
                syncState === 'completed'
                  ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 text-emerald-800 dark:text-emerald-200'
                  : 'bg-indigo-50 dark:bg-indigo-950/30 border-indigo-200 text-indigo-800 dark:text-indigo-200'
              }`}
            >
              <span className="flex-1 min-w-[220px]">
                {busy && <FaIcon className="fas fa-circle-notch fa-spin mr-2" />}
                {stageMessage}
              </span>
              {showManualPortalHint && syncState !== 'review' && syncState !== 'completed' && (
                <button
                  type="button"
                  onClick={() =>
                    openFallbackPortalTab(
                      'Manual GST Portal tab khol diya hai — login karke "Already Logged In? Sync Open Tab" dabayein.',
                      selectedClient
                    )
                  }
                  className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] shrink-0 cursor-pointer"
                >
                  Tab nahi khula? Open Manually ↗
                </button>
              )}
            </div>
          )}

          {errorText && (
            <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 text-rose-700 dark:text-rose-300 text-xs font-bold flex flex-wrap items-center justify-between gap-2">
              <span className="flex-1 min-w-[220px]">{errorText}</span>
              <a
                href="https://services.gst.gov.in/services/login"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  const loginId = (selectedClient?.gstProfile?.username || selectedClient?.gstProfile?.gstin || '').trim();
                  if (loginId && typeof navigator !== 'undefined' && navigator.clipboard) {
                    navigator.clipboard.writeText(loginId).catch(() => {});
                    toast.success('GST User ID copied! Log in & click "Already Logged In? Sync Open Tab".');
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-black text-[11px] shrink-0"
              >
                Open GST Portal Tab Manually ↗
              </a>
            </div>
          )}

          {/* INTERACTIVE REVIEW & CONFIRMATION PANEL (Drop Order vs Demand -> Appeal, Notice Linking, FY & Full Date Timeline) */}
          {syncState === 'review' && pendingContext && reviewItems.length > 0 && (
            <div className="space-y-3 border border-indigo-200 dark:border-indigo-800 rounded-2xl p-4 bg-slate-50 dark:bg-slate-800/40">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-black uppercase text-indigo-700 dark:text-indigo-300">
                    Review &amp; Confirm Fetched Entries ({reviewItems.filter(r => r.include).length}/{reviewItems.length} selected)
                  </h4>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                    Verify <strong>FY (Tax Period)</strong>, Section, Notice/Reply/Hearing/Order Dates, downloaded PDFs &amp; Notice-Appeal linking before saving.
                  </p>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] font-bold">
                  <span className="px-2 py-0.5 rounded-lg bg-blue-100 text-blue-800">
                    Notices: {reviewItems.filter(r => (r.record.category || 'Notice') === 'Notice').length}
                  </span>
                  <span className="px-2 py-0.5 rounded-lg bg-emerald-100 text-emerald-800">
                    Appeals: {reviewItems.filter(r => r.record.category === 'Appeal').length}
                  </span>
                  {pendingContext.skippedDetails && pendingContext.skippedDetails.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowSkippedDetails(s => !s)}
                      className="px-2 py-0.5 rounded-lg bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 hover:bg-indigo-100 cursor-pointer"
                    >
                      Skipped: {pendingContext.skippedDetails.length} {showSkippedDetails ? '▲' : '▼'}
                    </button>
                  )}
                </div>
              </div>

              {renderSkippedBreakdownPanel(pendingContext.skippedDetails)}

              <div className="space-y-3 max-h-[54vh] overflow-y-auto pr-1">
                {reviewItems.map((item, idx) => {
                  const isAppealItem = item.record.category === 'Appeal';
                  const docList = Array.isArray(item.record.portalDocuments) ? item.record.portalDocuments : [];
                  return (
                  <div
                    key={item.key}
                    className={`p-4 rounded-2xl border bg-white dark:bg-slate-900 space-y-3 shadow-2xs ${
                      item.include
                        ? 'border-indigo-200 dark:border-indigo-800'
                        : 'border-slate-200 dark:border-slate-800 opacity-60'
                    }`}
                  >
                    {/* Header Badge Row */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <label className="flex items-start gap-2.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={item.include}
                          onChange={e =>
                            setReviewItems(prev =>
                              prev.map((x, i) => (i === idx ? { ...x, include: e.target.checked } : x))
                            )
                          }
                          className="mt-1 h-4 w-4"
                        />
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded-lg text-[10px] font-black uppercase ${
                                isAppealItem
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-indigo-600 text-white'
                              }`}
                            >
                              {isAppealItem ? 'Appeal' : 'Notice'}
                            </span>
                            <span className="font-mono font-black text-sm text-slate-900 dark:text-white">
                              {item.record.referenceNo || item.record.oioRefNo || 'GST Case'}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-lg text-[10px] font-black ${
                                item.taxPeriodValue
                                  ? 'bg-amber-100 text-amber-900 border border-amber-300'
                                  : 'bg-rose-100 text-rose-800 border border-rose-300 animate-pulse'
                              }`}
                            >
                              {item.taxPeriodValue ? `FY ${item.taxPeriodValue}` : 'FY Missing!'}
                            </span>
                            {item.record.formType && (
                              <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[10px] font-black text-slate-700 dark:text-slate-200">
                                {item.record.formType}
                              </span>
                            )}
                            <span
                              className={`px-2 py-0.5 rounded-lg text-[10px] font-black ${
                                item.hasOrderStage
                                  ? 'bg-purple-100 text-purple-800'
                                  : item.record.status === 'Filed'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-blue-100 text-blue-800'
                              }`}
                            >
                              {item.hasOrderStage
                                ? isAppealItem
                                  ? 'Appeal Order Passed'
                                  : 'Order Passed'
                                : item.record.status === 'Filed'
                                  ? isAppealItem
                                    ? 'Appeal Filed'
                                    : 'Reply Filed'
                                  : 'Pending'}
                            </span>
                            {item.consolidatedFromSec61 && (
                              <span className="px-2 py-0.5 rounded-lg bg-teal-100 text-teal-800 text-[10px] font-black">
                                ✓ Merged Sec 61 → Sec 73
                              </span>
                            )}
                            {isAppealItem &&
                              (item.linkedNoticeSummary?.referenceNo ||
                                item.record.previousNoticeRef ||
                                (item.record.oioRefNo && item.record.oioRefNo !== item.record.referenceNo)) && (
                              <span className="px-2 py-0.5 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold">
                                Merged Notice:{' '}
                                {item.linkedNoticeSummary?.referenceNo ||
                                  item.record.previousNoticeRef ||
                                  item.record.oioRefNo}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] font-semibold text-slate-500">
                            {item.targetRecordId ? '🔄 Will Update Existing Record' : '✨ New Entry'}
                            {item.matchReason ? ` • ${item.matchReason}` : ''}
                            {item.record.totalDemandAmount !== undefined
                              ? ` • Demand: ₹${Number(item.record.totalDemandAmount).toLocaleString('en-IN')}`
                              : ''}
                          </p>
                        </div>
                      </label>
                    </div>

                    {item.include && (
                      <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                        {/* Primary Identifiers + FY + Section + Link Target */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div>
                            <label className="text-[10px] font-black uppercase text-amber-700 dark:text-amber-400 block mb-1">
                              Financial Year (FY) *
                            </label>
                            <input
                              type="text"
                              placeholder="e.g. 2021-22"
                              value={item.taxPeriodValue}
                              onChange={e =>
                                setReviewItems(prev =>
                                  prev.map((x, i) => (i === idx ? { ...x, taxPeriodValue: e.target.value } : x))
                                )
                              }
                              className={`w-full h-8 px-2.5 rounded-lg border text-xs font-mono font-bold bg-slate-50 dark:bg-slate-800 ${
                                item.taxPeriodValue
                                  ? 'border-slate-200 dark:border-slate-700'
                                  : 'border-rose-400 ring-1 ring-rose-300'
                              }`}
                            />
                          </div>

                          <div>
                            <label className="text-[10px] font-black uppercase text-slate-400 block mb-1">
                              Section
                            </label>
                            <input
                              type="text"
                              placeholder="73 / 61 / 107"
                              value={item.sectionValue}
                              onChange={e =>
                                setReviewItems(prev =>
                                  prev.map((x, i) => (i === idx ? { ...x, sectionValue: e.target.value } : x))
                                )
                              }
                              className="w-full h-8 px-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold"
                            />
                          </div>

                          <div className="col-span-2">
                            <label className="text-[10px] font-black uppercase text-slate-400 block mb-1">
                              Link / Merge With Existing Party Record
                            </label>
                            <select
                              value={item.targetRecordId}
                              onChange={e =>
                                setReviewItems(prev =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, targetRecordId: e.target.value } : x
                                  )
                                )
                              }
                              className="w-full h-8 px-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-bold"
                            >
                              <option value="">+ Create as New Separate Record</option>
                              {clientExistingNotices.map(n => (
                                <option key={n.id} value={n.id}>
                                  [{n.category || 'Notice'}] {n.referenceNo} • FY {n.taxPeriod || '?'} • U/s {n.section || '?'} [{n.status}]
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        {/* Step-by-Step Dates Timeline (Issued | Due Date | Reply/APL-01 | Hearing Date | Order Date) */}
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                          <div>
                            <label className="text-[10px] font-black uppercase text-slate-400 block mb-1">
                              {isAppealItem ? 'OIO / Issue Date' : 'Notice Issued'}
                            </label>
                            <div className="h-8 px-2 rounded-lg bg-slate-100/80 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700 flex items-center text-[11px] font-mono font-bold text-slate-700 dark:text-slate-200">
                              {item.record.issuedDate ? formatDate(item.record.issuedDate) : '—'}
                            </div>
                          </div>

                          <div>
                            <label className="text-[10px] font-black uppercase text-slate-400 block mb-1">
                              Due Date
                              {item.dueDateUpdated && <span className="ml-1 text-emerald-600">(New!)</span>}
                            </label>
                            <input
                              type="date"
                              value={item.dueDateValue}
                              onChange={e =>
                                setReviewItems(prev =>
                                  prev.map((x, i) => (i === idx ? { ...x, dueDateValue: e.target.value } : x))
                                )
                              }
                              className="w-full h-8 px-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-mono font-bold"
                            />
                          </div>

                          <div>
                            <label className="text-[10px] font-black uppercase text-slate-400 block mb-1">
                              {isAppealItem ? 'APL-01 Filed' : 'Reply Filed'}
                            </label>
                            <input
                              type="date"
                              value={item.filedDateValue}
                              onChange={e =>
                                setReviewItems(prev =>
                                  prev.map((x, i) => (i === idx ? { ...x, filedDateValue: e.target.value } : x))
                                )
                              }
                              className="w-full h-8 px-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-mono font-bold"
                            />
                          </div>

                          <div>
                            <label className="text-[10px] font-black uppercase text-indigo-600 block mb-1">
                              {isAppealItem ? 'Appeal Hearing' : 'Hearing Date'}
                            </label>
                            <input
                              type="date"
                              value={item.hearingDateValue}
                              onChange={e =>
                                setReviewItems(prev =>
                                  prev.map((x, i) => (i === idx ? { ...x, hearingDateValue: e.target.value } : x))
                                )
                              }
                              className="w-full h-8 px-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-indigo-200 dark:border-indigo-700 text-[11px] font-mono font-bold"
                            />
                          </div>

                          <div>
                            <label className="text-[10px] font-black uppercase text-purple-600 block mb-1">
                              {isAppealItem ? 'APL-04 Order' : 'Order Date'}
                            </label>
                            <input
                              type="date"
                              value={item.orderDateValue}
                              onChange={e =>
                                setReviewItems(prev =>
                                  prev.map((x, i) => (i === idx ? { ...x, orderDateValue: e.target.value } : x))
                                )
                              }
                              className="w-full h-8 px-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-purple-200 dark:border-purple-700 text-[11px] font-mono font-bold"
                            />
                          </div>
                        </div>

                        {/* ARN / OIO Reference & Fetched Documents Pills */}
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                          {(item.record.arn || item.record.replyReferenceNo) && (
                            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-slate-700 dark:text-slate-200">
                              ARN: {item.record.arn || item.record.replyReferenceNo}
                            </span>
                          )}
                          {item.record.oioRefNo && (
                            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-slate-700 dark:text-slate-200">
                              OIO: {item.record.oioRefNo}
                            </span>
                          )}
                          {item.record.previousNoticeRef && (
                            <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-mono">
                              Prev Notice: {item.record.previousNoticeRef}
                            </span>
                          )}
                          {docList.map((pd, pIdx) => (
                            <span
                              key={`${pd.tab}-${pIdx}`}
                              title={pd.fileName || pd.title || pd.tab}
                              className={`px-2 py-0.5 rounded border ${
                                pd.dataUrl
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-slate-50 text-slate-600 border-slate-200'
                              }`}
                            >
                              {pd.dataUrl ? '📄 ' : '📝 '}
                              {pd.title || pd.tab}
                            </span>
                          ))}
                        </div>

                        {/* EXPLICIT QUESTION FOR ORDER OUTCOME: Drop Order vs Demand (+ Appeal!) */}
                        {item.hasOrderStage && (
                          <div className="p-2.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-800/70 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] font-black text-slate-800 dark:text-white">
                                Order Kis Type Ka Hai? (Confirm Destination):
                              </span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReviewItems(prev =>
                                      prev.map((x, i) =>
                                        i === idx
                                          ? { ...x, orderOutcome: 'Drop', createAppealOnDemand: false }
                                          : x
                                      )
                                    )
                                  }
                                  className={`px-2.5 py-1 rounded-lg text-[11px] font-black border cursor-pointer ${
                                    item.orderOutcome === 'Drop'
                                      ? 'bg-emerald-600 text-white border-emerald-600'
                                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200'
                                  }`}
                                >
                                  ✓ Drop Order (Closed / Relief)
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReviewItems(prev =>
                                      prev.map((x, i) =>
                                        i === idx
                                          ? {
                                              ...x,
                                              orderOutcome: 'Demand',
                                              createAppealOnDemand: false,
                                            }
                                          : x
                                      )
                                    )
                                  }
                                  className={`px-2.5 py-1 rounded-lg text-[11px] font-black border cursor-pointer ${
                                    item.orderOutcome === 'Demand'
                                      ? 'bg-rose-600 text-white border-rose-600'
                                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200'
                                  }`}
                                >
                                  ⚠ Demand Order ({isAppealItem ? 'Demand Sustained' : 'Save to Demand Orders'})
                                </button>
                              </div>
                            </div>

                            {item.orderOutcome === 'Demand' && !isAppealItem && (() => {
                              const preDep = calculateStatutoryAppealPreDeposit(
                                item.record.taxAmount,
                                item.record.totalDemandAmount
                              );
                              return (
                                <div className="space-y-1.5">
                                  <label className="flex items-center gap-2 text-[11px] font-bold text-rose-800 dark:text-rose-200 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={item.createAppealOnDemand}
                                      onChange={e =>
                                        setReviewItems(prev =>
                                          prev.map((x, i) =>
                                            i === idx
                                              ? { ...x, createAppealOnDemand: e.target.checked }
                                              : x
                                          )
                                        )
                                      }
                                    />
                                    <span>
                                      Also Create Pending GST Appeal (APL-01) &amp; 90-Day Reminder (Due:{' '}
                                      {formatDate(addDaysIso(item.orderDateValue || item.record.orderDate, 90))})
                                    </span>
                                  </label>
                                  {preDep.amount > 0 && (
                                    <div className="px-2.5 py-1 rounded-lg bg-rose-100/80 dark:bg-rose-950/60 text-rose-900 dark:text-rose-200 text-[11px] font-bold inline-block">
                                      Mandatory Pre-Deposit (10% u/s 107(6)
                                      {preDep.basis === 'demand_est_10pct' ? ' est.' : ''}): ₹
                                      {preDep.amount.toLocaleString('en-IN')}
                                    </div>
                                  )}
                                </div>
                              );
                            })()}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                {batchRunning ? (
                  <span className="text-[11px] font-black text-emerald-700 dark:text-emerald-300">
                    Batch Queue Client {batchIndex + 1} of {batchQueueIds.length}
                  </span>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSyncState('idle');
                      setReviewItems([]);
                      setBatchRunning(false);
                    }}
                    className="h-9 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busy || savingLockRef.current}
                    onClick={() => commitReviewedItems(reviewItems, pendingContext)}
                    className="h-9 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer shadow-sm disabled:opacity-50"
                  >
                    {batchRunning && batchIndex + 1 < batchQueueIds.length
                      ? `Save (${reviewItems.filter(r => r.include).length}) & Next Client ->`
                      : `Confirm & Save (${reviewItems.filter(r => r.include).length}) + Update Reminders`}
                  </button>
                </div>
              </div>
            </div>
          )}

          {batchResults.length > 0 && (
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2">
              <div className="text-[11px] font-black uppercase text-slate-500">
                Batch Queue Progress Log ({batchResults.length}/{batchQueueIds.length})
              </div>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {batchResults.map((br, i) => (
                  <div
                    key={`${br.clientId}_${i}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/70 text-[11px]"
                  >
                    <span className="font-bold text-slate-800 dark:text-slate-100">
                      {br.clientName} ({br.gstin || '—'})
                    </span>
                    <span className="text-emerald-700 dark:text-emerald-300 font-semibold">
                      {br.detail}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {resultSummary && (
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
                <div className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/70">
                  <div className="text-lg font-black text-indigo-600">{resultSummary.createdCount}</div>
                  <div className="text-[10px] font-bold uppercase text-slate-400">New Cases</div>
                </div>
                <div className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/70">
                  <div className="text-lg font-black text-emerald-600">{resultSummary.updatedCount}</div>
                  <div className="text-[10px] font-bold uppercase text-slate-400">Reply/Order Linked</div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowSkippedDetails(s => !s)}
                  className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/70 hover:border-indigo-300 transition-colors cursor-pointer text-center"
                  title="Click to inspect which items were skipped & why"
                >
                  <div className="text-lg font-black text-slate-600 dark:text-slate-300">{resultSummary.skippedCount}</div>
                  <div className="text-[10px] font-bold uppercase text-indigo-600 dark:text-indigo-400">
                    Skipped {resultSummary.skippedDetails?.length ? (showSkippedDetails ? '▲' : '▼ Details') : ''}
                  </div>
                </button>
                <div className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/70">
                  <div className="text-lg font-black text-rose-600">{resultSummary.appealsCreatedCount}</div>
                  <div className="text-[10px] font-bold uppercase text-slate-400">Appeals Queued</div>
                </div>
                <div className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/70">
                  <div className="text-lg font-black text-amber-600">{resultSummary.billedCount}</div>
                  <div className="text-[10px] font-bold uppercase text-slate-400">Invoices Created</div>
                </div>
              </div>
              {resultSummary.nextSyncDate && (
                <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                  Saved Next Sync Cutoff Date:{' '}
                  <span className="font-mono text-indigo-600">{formatDate(resultSummary.nextSyncDate)}</span>
                </p>
              )}
              {renderSkippedBreakdownPanel(resultSummary.skippedDetails)}
              {resultSummary.warnings && resultSummary.warnings.length > 0 && (
                <ul className="text-[11px] text-amber-700 dark:text-amber-300 list-disc pl-4">
                  {resultSummary.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default GSTNoticeSyncModal;
