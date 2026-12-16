import { Client, LitigationCategory, LitigationRecord, LitigationStatus } from '../types';
import { api } from './api';
import {
  FY_QUARTERS,
  getClientSchemeForPeriod,
  MONTHS,
} from '../pages/Compliance/GSTReturn/filinglogic/MonthlyFilingLogic';
import {
  archiveLitigationDocToGoogleVault,
  deleteFileFromDrive,
  downloadCertificateFromDrive,
  fetchGmailAttachmentAsDataUrl,
  fetchGstGmailMessages,
  getGoogleAccessToken,
  getGoogleDriveAccessToken,
  getGoogleVaultSettingsLocal,
  hasGoogleDriveScope,
  hasGoogleScope,
  loadProcessedGstMailIds,
  markGstMailIdsProcessed,
  RawGmailMessage,
} from './googleWorkspace';
import {
  buildGstMailSemanticKey,
  buildReturnLogSemanticKey,
  dedupeReturnChallanLogList,
  getQuarterMetaForMonth,
  ParsedGstEmail,
  parseGstEmailMessage,
  resolveTargetChallanPeriodForClient,
} from '../shared/gstPortalParser';
import { triggerInAppNotification } from '../components/NotificationCenter';

export const CHALLAN_AND_RETURN_MAIL_LOG_KEY = 'clientify_gst_challan_return_mail_log_v1';
export const CLOUD_MAIL_QUEUE_KEY = 'clientify_cloud_mail_queue_v1';
const NOTIFIED_MAIL_SYNC_IDS_KEY = 'clientify_notified_mail_sync_ids_v1';

export interface ChallanReturnMailLogItem {
  id: string;
  mailId: string;
  emailType: 'RETURN_FILED' | 'CHALLAN_PAID';
  gstin: string;
  clientId?: string;
  clientName: string;
  returnType?: string;
  fy?: string;
  periodLabel?: string;
  targetModule?: 'monthly' | 'quarterly' | 'composition' | 'annual' | '';
  periodKey?: string;
  arn?: string;
  cpin?: string;
  amount?: number;
  eventDate?: string;
  mailDate?: string;
  internalDate?: number;
  subject: string;
  gmailUrl: string;
  appliedToModule?: string;
  syncedAt: string;
}

export type LitigationShiftAction =
  | 'CREATE_NOTICE'
  | 'CREATE_APPEAL'
  | 'SHIFT_TO_FILED'
  | 'SHIFT_TO_DEMAND_ORDER'
  | 'SHIFT_TO_DROP_ORDER'
  | 'CREATE_ORDER'
  | 'ALREADY_EXISTS';

export interface LitigationRecommendation {
  action: LitigationShiftAction;
  targetCategory: LitigationCategory;
  targetStatus: LitigationStatus;
  badgeText: string;
  targetDescription: string;
  matchedRecord?: LitigationRecord;
}

export interface GstMailQueueItem {
  mail: RawGmailMessage;
  parsed: ParsedGstEmail;
  matchedClient: Client | null;
  recommendation: LitigationRecommendation;
  isProcessed: boolean;
  duplicateMailIds?: string[];
}

/**
 * Collapses duplicate Notice / Reply / Order emails for the same GSTIN (e.g., forwarded copies,
 * multi-recipient alerts, or Cloud Webhook + live Gmail overlap) into one canonical queue card.
 */
export function dedupeNoticeQueueItems(items: GstMailQueueItem[]): GstMailQueueItem[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const scoreItem = (q: GstMailQueueItem) => {
    let s = 0;
    const atts = Array.isArray(q.mail?.attachments) ? q.mail.attachments : [];
    if (atts.some(a => a.driveUrl || a.driveId)) s += 4;
    if (atts.some(a => a.filename?.toLowerCase().endsWith('.pdf') || a.mimeType?.includes('pdf'))) s += 3;
    if (q.matchedClient) s += 2;
    if ((q.mail?.bodyText || '').length > 120) s += 1;
    return s;
  };
  const byKey = new Map<string, GstMailQueueItem>();

  for (const item of items) {
    if (!item?.mail?.id) continue;
    const effectiveParsed =
      item.parsed?.gstin || !item.matchedClient
        ? item.parsed
        : {
            ...item.parsed,
            gstin: item.matchedClient.gstProfile?.gstin || item.matchedClient.id || '',
          };
    const semKey = buildGstMailSemanticKey(item.mail, effectiveParsed);
    const prev = byKey.get(semKey);
    if (!prev) {
      byKey.set(semKey, {
        ...item,
        duplicateMailIds: Array.from(new Set([item.mail.id, ...(item.duplicateMailIds || [])])),
      });
      continue;
    }

    const winner = scoreItem(item) > scoreItem(prev) ? item : prev;
    const loser = winner === item ? prev : item;
    const allIds = Array.from(
      new Set([
        prev.mail.id,
        item.mail.id,
        ...(prev.duplicateMailIds || []),
        ...(item.duplicateMailIds || []),
      ])
    ).filter(Boolean);

    const winAtts = Array.isArray(winner.mail.attachments) ? winner.mail.attachments : [];
    const loseAtts = Array.isArray(loser.mail.attachments) ? loser.mail.attachments : [];
    const mergedAtts = winAtts.map((a, idx) => ({
      ...a,
      ...(!a.driveUrl && loseAtts[idx]?.driveUrl ? { driveId: loseAtts[idx].driveId, driveUrl: loseAtts[idx].driveUrl } : {}),
    }));

    byKey.set(semKey, {
      ...winner,
      mail: {
        ...winner.mail,
        attachments: mergedAtts.length > 0 ? mergedAtts : loseAtts,
      },
      matchedClient: winner.matchedClient || loser.matchedClient,
      isProcessed: Boolean(prev.isProcessed || item.isProcessed),
      duplicateMailIds: allIds,
    });
  }

  return Array.from(byKey.values());
}

export function matchClientForGstEmail(parsed: ParsedGstEmail, clients: Client[]): Client | null {
  if (parsed.gstin) {
    const exact = clients.find(
      c => (c.gstProfile?.gstin || '').trim().toUpperCase() === parsed.gstin
    );
    if (exact) return exact;
  }
  if (parsed.tradeName) {
    const q = parsed.tradeName.trim().toLowerCase();
    const byName = clients.find(
      c =>
        (c.tradeName || '').trim().toLowerCase() === q ||
        (c.legalName || '').trim().toLowerCase() === q
    );
    if (byName) return byName;
  }
  return null;
}

function findBestLitigationMatch(
  parsed: ParsedGstEmail,
  client: Client | null,
  existingRecords: LitigationRecord[]
): LitigationRecord | undefined {
  const lit = parsed.litigationData;
  if (!lit) return undefined;

  const ref = (lit.referenceNo || '').trim().toUpperCase();
  const arn = (lit.arn || parsed.arn || '').trim().toUpperCase();
  const oio = (lit.oioRefNo || '').trim().toUpperCase();

  let best: { record: LitigationRecord; score: number } | undefined;

  for (const rec of existingRecords) {
    let score = 0;
    const recRef = (rec.referenceNo || '').trim().toUpperCase();
    const recArn = (rec.arn || '').trim().toUpperCase();
    const recReply = (rec.replyReferenceNo || '').trim().toUpperCase();
    const recOio = (rec.oioRefNo || '').trim().toUpperCase();

    if (ref && (recRef === ref || recOio === ref)) score += 120;
    if (oio && (recRef === oio || recOio === oio)) score += 110;
    if (arn && (recArn === arn || recReply === arn)) score += 100;

    if (client && rec.clientId === client.id) {
      score += 35;
      if (lit.section && rec.section && lit.section.toLowerCase() === rec.section.toLowerCase()) {
        score += 20;
      }
      if (lit.taxPeriod && rec.taxPeriod && lit.taxPeriod === rec.taxPeriod) {
        score += 15;
      }
      if (rec.status === 'Pending' || rec.status === 'Filed') {
        score += 15;
      }
    } else if (!client) {
      // Cross-client exact ref matches only when unambiguous ref is present
      if (score < 100) score = 0;
    } else {
      // Different client
      if (score < 100) score = 0;
    }

    if (score >= 55 && (!best || score > best.score)) {
      best = { record: rec, score };
    }
  }

  return best?.record;
}

export function recommendLitigationAction(
  parsed: ParsedGstEmail,
  client: Client | null,
  existingRecords: LitigationRecord[]
): LitigationRecommendation {
  const lit = parsed.litigationData;
  const isAppealForm = Boolean(
    /\bAPL-0|Appeal\b/i.test(lit?.formType || '') || /\bAPL-0/i.test(lit?.referenceNo || '')
  );
  const matched = findBestLitigationMatch(parsed, client, existingRecords);
  const defaultCat: LitigationCategory = matched?.category || (isAppealForm ? 'Appeal' : 'Notice');

  if (parsed.emailType === 'ORDER_PASSED') {
    const isDrop = lit?.suggestedStatus === 'Drop';
    const targetStatus: LitigationStatus = isDrop ? 'Drop' : 'Demand';
    if (matched) {
      return {
        action: isDrop ? 'SHIFT_TO_DROP_ORDER' : 'SHIFT_TO_DEMAND_ORDER',
        targetCategory: matched.category || defaultCat,
        targetStatus,
        badgeText: isDrop ? 'Shift → Dropped / Relief' : 'Shift → Demand Order',
        targetDescription: `Match found (${matched.category} #${matched.referenceNo || matched.arn || 'Case'} • ${matched.status}). Move to ${isDrop ? 'Closed / Dropped' : 'Confirmed Demand'} & delete old Notice PDF.`,
        matchedRecord: matched,
      };
    }
    return {
      action: 'CREATE_ORDER',
      targetCategory: defaultCat,
      targetStatus,
      badgeText: isDrop ? 'New Dropped Order' : 'New Demand Order',
      targetDescription: `No open Notice found. Add directly to ${defaultCat} → ${isDrop ? 'Closed / Relieved' : 'Confirmed Demand'}.`,
    };
  }

  if (parsed.emailType === 'REPLY_FILED') {
    if (matched) {
      if (matched.status === 'Filed') {
        return {
          action: 'ALREADY_EXISTS',
          targetCategory: matched.category,
          targetStatus: 'Filed',
          badgeText: 'Already Marked Filed',
          targetDescription: `Existing ${matched.category} (${matched.referenceNo || matched.arn}) is already in Filed status.`,
          matchedRecord: matched,
        };
      }
      return {
        action: 'SHIFT_TO_FILED',
        targetCategory: matched.category,
        targetStatus: 'Filed',
        badgeText: matched.category === 'Appeal' ? 'Shift → Appeal Filed' : 'Shift → Reply Filed',
        targetDescription: `Match found (${matched.category} #${matched.referenceNo || 'Pending'}). Move from ${matched.status} → Filed with ARN & Filing Date.`,
        matchedRecord: matched,
      };
    }
    return {
      action: isAppealForm ? 'CREATE_APPEAL' : 'CREATE_NOTICE',
      targetCategory: isAppealForm ? 'Appeal' : 'Notice',
      targetStatus: 'Filed',
      badgeText: isAppealForm ? 'Add Appeal (Filed)' : 'Add Reply Filed Notice',
      targetDescription: `No pending case matched. Add new record directly in ${isAppealForm ? 'GST Appeals → Filed' : 'GST Notices → Filed'}.`,
    };
  }

  // NOTICE_ISSUED (or OTHER litigation fallback)
  if (matched) {
    return {
      action: 'ALREADY_EXISTS',
      targetCategory: matched.category,
      targetStatus: matched.status,
      badgeText: `Already Tracked (${matched.status})`,
      targetDescription: `Same reference/period already exists under ${matched.category} (${matched.status}). Update with latest mail/PDF if needed.`,
      matchedRecord: matched,
    };
  }

  return {
    action: isAppealForm ? 'CREATE_APPEAL' : 'CREATE_NOTICE',
    targetCategory: isAppealForm ? 'Appeal' : 'Notice',
    targetStatus: 'Pending',
    badgeText: isAppealForm ? 'New Pending Appeal' : 'New Pending Notice',
    targetDescription: `Add new ${lit?.formType || 'Notice'} under ${isAppealForm ? 'GST Appeals → Pending' : 'GST Notices → Pending Reply'}.`,
  };
}

function getPreferredPdfAttachment(mail: RawGmailMessage) {
  return (
    mail.attachments.find(a => a.filename.toLowerCase().endsWith('.pdf') || a.mimeType.includes('pdf')) ||
    mail.attachments.find(a => /\.(jpg|jpeg|png)$/i.test(a.filename))
  );
}

/**
 * Fetches & parses a Notice/Appeal/Order email into Clientify Litigation Vault,
 * handles PDF attachment parsing, deletes old Notice PDF on Order arrival,
 * saves record, and marks Gmail message ID as processed so it clears from queue.
 */
export async function syncLitigationEmailItem(
  item: GstMailQueueItem,
  allClients: Client[],
  override?: {
    clientId?: string;
    targetCategory?: LitigationCategory;
    targetStatus?: LitigationStatus;
    matchedRecord?: LitigationRecord;
  }
): Promise<{ savedRecord: LitigationRecord; warnings: string[] }> {
  const settings = getGoogleVaultSettingsLocal();
  const warnings: string[] = [];

  const targetClient =
    (override?.clientId ? allClients.find(c => c.id === override.clientId) : null) ||
    item.matchedClient;

  if (!targetClient) {
    throw new Error('Please match or select a Client / Taxpayer before fetching into Litigation Vault.');
  }

  const targetCategory = override?.targetCategory || item.recommendation.targetCategory || 'Notice';
  const targetStatus = override?.targetStatus || item.recommendation.targetStatus || 'Pending';
  const matchedRec = override?.matchedRecord !== undefined ? override.matchedRecord : item.recommendation.matchedRecord;

  let lit = { ...(item.parsed.litigationData || {}) };
  let activeDocData = '';
  let activeDocName = '';

  const att = getPreferredPdfAttachment(item.mail);
  let preSavedDriveId = att?.driveId || '';
  let preSavedDriveUrl = att?.driveUrl || '';

  if (att && (settings.autoDownloadMailPdfs ?? true)) {
    try {
      activeDocName = att.filename || 'gst_document.pdf';
      if (att.base64DataUrl) {
        activeDocData = att.base64DataUrl;
      } else if (getGoogleAccessToken() && hasGoogleScope('gmail.readonly') && att.attachmentId) {
        activeDocData = await fetchGmailAttachmentAsDataUrl(
          item.mail.id,
          att.attachmentId,
          att.mimeType || 'application/pdf'
        );
      } else if (preSavedDriveId && getGoogleDriveAccessToken() && hasGoogleDriveScope('drive.file')) {
        activeDocData = await downloadCertificateFromDrive(preSavedDriveId);
      }
      if (activeDocData && activeDocName.toLowerCase().endsWith('.pdf')) {
        try {
          const parsedRes = await api.parseLitigationPdf(activeDocData, activeDocName, targetCategory);
          lit = {
            ...lit,
            ...Object.fromEntries(
              Object.entries(parsedRes.parsed || {}).filter(([, v]) => v !== undefined && v !== '')
            ),
          };
        } catch {
          // Non-blocking: PDF bytes still attached cleanly
        }
      }
    } catch (err: any) {
      warnings.push(`Attachment download skipped: ${err?.message || 'Error reading email PDF'}`);
    }
  }

  const isOrderStage =
    item.parsed.emailType === 'ORDER_PASSED' ||
    targetStatus === 'Demand' ||
    targetStatus === 'Drop' ||
    lit.docKind === 'Order';
  const docType: 'Notice' | 'Order' = isOrderStage ? 'Order' : 'Notice';

  const priorNoticeDriveId =
    docType === 'Order' && matchedRec?.activeDocType === 'Notice' ? matchedRec.activeDocDriveId : undefined;
  const hadPriorNoticeDoc = Boolean(
    matchedRec?.activeDocType === 'Notice' && (matchedRec?.activeDocData || matchedRec?.activeDocDriveId || matchedRec?.activeDocName)
  );

  const isSeparateDriveConfigured = Boolean(
    settings.driveEmail &&
    settings.monitoredEmail &&
    settings.driveEmail.trim().toLowerCase() !== settings.monitoredEmail.trim().toLowerCase()
  );

  let cloudPatch: Partial<LitigationRecord> = {};
  if (preSavedDriveId && preSavedDriveUrl && !(isSeparateDriveConfigured && activeDocData && getGoogleDriveAccessToken())) {
    cloudPatch = {
      activeDocDriveId: preSavedDriveId,
      activeDocDriveUrl: preSavedDriveUrl,
      activeDocGmailId: item.mail.id,
      activeDocGmailUrl: item.mail.gmailUrl,
      activeDocSavedAt: new Date().toISOString(),
    };
    if (priorNoticeDriveId && priorNoticeDriveId !== preSavedDriveId && getGoogleDriveAccessToken()) {
      await deleteFileFromDrive(priorNoticeDriveId, { interactive: false });
    }
  } else if (activeDocData && getGoogleDriveAccessToken()) {
    try {
      const archived = await archiveLitigationDocToGoogleVault({
        dataUrl: activeDocData,
        fileName: activeDocName || `${docType}_${Date.now()}.pdf`,
        gstin: targetClient.gstProfile?.gstin || item.parsed.gstin || '',
        clientName: targetClient.tradeName || targetClient.legalName,
        category: targetCategory,
        docType,
        formType: lit.formType,
        referenceNo: lit.referenceNo || matchedRec?.referenceNo,
        arn: lit.arn || item.parsed.arn || matchedRec?.arn,
        previousNoticeDriveId: priorNoticeDriveId,
      });
      cloudPatch = {
        activeDocDriveId: archived.driveId || '',
        activeDocDriveUrl: archived.driveUrl || '',
        activeDocGmailId: archived.gmailId || '',
        activeDocGmailUrl: archived.gmailUrl || item.mail.gmailUrl,
        activeDocGmailAccount: archived.gmailAccount || '',
        activeDocSavedAt: archived.savedAt || new Date().toISOString(),
      };
      if (archived.warnings.length > 0) warnings.push(...archived.warnings);
    } catch (err: any) {
      warnings.push(`Vault sync warning: ${err?.message || 'Failed'}`);
    }
  } else if (priorNoticeDriveId && !activeDocData) {
    // Even if Order arrived cleanly without new PDF attachment, purge old Notice PDF on Order transition!
    await deleteFileFromDrive(priorNoticeDriveId, { interactive: false });
  }

  const defaultDate = item.parsed.eventDate || new Date().toISOString().split('T')[0];
  const calcDueDate = (() => {
    if (lit.dueDate) return lit.dueDate;
    const base = lit.issuedDate || defaultDate;
    const d = new Date(base);
    if (isNaN(d.getTime())) return base;
    d.setDate(d.getDate() + (targetCategory === 'Appeal' ? 90 : 30));
    return d.toISOString().split('T')[0];
  })();

  const baseRecord: Partial<LitigationRecord> = matchedRec ? { ...matchedRec } : {};
  const mergedRecord: Partial<LitigationRecord> = {
    ...baseRecord,
    clientId: targetClient.id,
    clientName: targetClient.tradeName || targetClient.legalName,
    category: targetCategory,
    status: targetStatus,
    formType: lit.formType || baseRecord.formType,
    referenceNo: baseRecord.referenceNo || lit.referenceNo || lit.oioRefNo || item.parsed.arn || `MAIL-${item.mail.id.slice(-8)}`,
    arn: lit.arn || item.parsed.arn || baseRecord.arn,
    din: lit.din || baseRecord.din,
    filingNo: lit.filingNo || baseRecord.filingNo,
    oioRefNo: lit.oioRefNo || baseRecord.oioRefNo,
    oioDate: lit.oioDate || baseRecord.oioDate,
    section: lit.section || baseRecord.section || (targetCategory === 'Appeal' ? '107' : '73'),
    taxPeriod: lit.taxPeriod || item.parsed.fy || baseRecord.taxPeriod,
    issuingAuthority: lit.issuingAuthority || baseRecord.issuingAuthority,
    issuedDate: baseRecord.issuedDate || lit.issuedDate || defaultDate,
    dueDate: baseRecord.dueDate || calcDueDate,
    filedDate:
      targetStatus === 'Filed'
        ? lit.filedDate || defaultDate
        : lit.filedDate || baseRecord.filedDate,
    replyReferenceNo:
      targetStatus === 'Filed'
        ? lit.arn || item.parsed.arn || baseRecord.replyReferenceNo
        : baseRecord.replyReferenceNo,
    hearingDate: lit.hearingDate || baseRecord.hearingDate,
    orderDate:
      docType === 'Order'
        ? lit.orderDate || defaultDate
        : lit.orderDate || baseRecord.orderDate,
    taxAmount: lit.taxAmount !== undefined ? lit.taxAmount : baseRecord.taxAmount,
    interestAmount: lit.interestAmount !== undefined ? lit.interestAmount : baseRecord.interestAmount,
    penaltyAmount: lit.penaltyAmount !== undefined ? lit.penaltyAmount : baseRecord.penaltyAmount,
    totalDemandAmount:
      lit.totalDemandAmount !== undefined ? lit.totalDemandAmount : baseRecord.totalDemandAmount,
    preDepositAmount:
      lit.preDepositAmount !== undefined ? lit.preDepositAmount : baseRecord.preDepositAmount,
    remarks: baseRecord.remarks
      ? `${baseRecord.remarks}\n[Gmail Sync] ${item.mail.subject}`
      : `[Gmail Sync] ${item.mail.subject}`,
  };

  if (activeDocData || cloudPatch.activeDocDriveUrl) {
    mergedRecord.activeDocType = docType;
    if (activeDocData) mergedRecord.activeDocData = activeDocData;
    mergedRecord.activeDocName = activeDocName || `${docType}_${mergedRecord.referenceNo || Date.now()}.pdf`;
    mergedRecord.activeDocDriveId = cloudPatch.activeDocDriveId || '';
    mergedRecord.activeDocDriveUrl = cloudPatch.activeDocDriveUrl || '';
    mergedRecord.activeDocGmailId = cloudPatch.activeDocGmailId || item.mail.id;
    mergedRecord.activeDocGmailUrl = cloudPatch.activeDocGmailUrl || item.mail.gmailUrl;
    mergedRecord.activeDocGmailAccount = cloudPatch.activeDocGmailAccount || '';
    mergedRecord.activeDocSavedAt = cloudPatch.activeDocSavedAt || new Date().toISOString();
    mergedRecord.noticeDocClearedForOrder = docType === 'Order' && hadPriorNoticeDoc;
  } else if (docType === 'Order' && hadPriorNoticeDoc) {
    // Final order confirmed -> clear previous Notice PDF even before new PDF is attached manually
    mergedRecord.activeDocType = 'Order';
    mergedRecord.activeDocData = '';
    mergedRecord.activeDocName = '';
    mergedRecord.activeDocDriveId = '';
    mergedRecord.activeDocDriveUrl = '';
    mergedRecord.activeDocGmailId = item.mail.id;
    mergedRecord.activeDocGmailUrl = item.mail.gmailUrl;
    mergedRecord.noticeDocClearedForOrder = true;
  } else if (!mergedRecord.activeDocGmailUrl) {
    mergedRecord.activeDocGmailId = item.mail.id;
    mergedRecord.activeDocGmailUrl = item.mail.gmailUrl;
  }

  const saved = await api.saveLitigationRecord(mergedRecord);
  const allMailIdsToMark = Array.from(
    new Set([item.mail.id, ...(item.duplicateMailIds || [])].filter(Boolean))
  );
  await markGstMailIdsProcessed(allMailIdsToMark);
  window.dispatchEvent(new Event('clientify_db_change'));

  return { savedRecord: saved || (mergedRecord as LitigationRecord), warnings };
}

/**
 * Automatically updates Monthly, Quarterly, Composition, GSTR-4, and GSTR-9/9C
 * return registers in App Data for every Return Filed / Challan Paid GST email.
 */
export async function applyReturnAndChallanEmailsToAppData(
  rawMessages: RawGmailMessage[],
  clients: Client[],
  processedIds: Set<string>
): Promise<{
  returnsUpdated: number;
  challansLogged: number;
  processedReturnMailIds: string[];
  newLogEntries: ChallanReturnMailLogItem[];
}> {
  const monthlyPatch: Record<string, any> = {};
  const quarterlyPatch: Record<string, any> = {};
  const compPatch: Record<string, any> = {};
  const gstr4Patch: Record<string, any> = {};
  const gstr9Patch: Record<string, any> = {};
  const appliedMailIds: string[] = [];
  const newLogEntries: ChallanReturnMailLogItem[] = [];

  let needMonthly = false;
  let needQuarterly = false;
  let needComp = false;
  let needGstr4 = false;
  let needGstr9 = false;

  const candidateItems: Array<{ mail: RawGmailMessage; parsed: ParsedGstEmail; client: Client }> = [];

  for (const mail of rawMessages) {
    if (processedIds.has(mail.id)) continue;
    const parsed = parseGstEmailMessage(mail);
    if (parsed.emailType !== 'RETURN_FILED' && parsed.emailType !== 'CHALLAN_PAID') continue;
    const client = matchClientForGstEmail(parsed, clients);
    if (!client) continue;
    candidateItems.push({ mail, parsed, client });
  }

  if (candidateItems.length === 0) {
    return { returnsUpdated: 0, challansLogged: 0, processedReturnMailIds: [], newLogEntries: [] };
  }

  const [monthlyExisting, quarterlyExisting, compExisting, gstr4Existing, gstr9Existing, existingLog] =
    await Promise.all([
      api.getAppData('clientify_monthly_filing_v3').catch(() => ({})),
      api.getAppData('clientify_quarterly_filing_v3').catch(() => ({})),
      api.getAppData('clientify_composition_filing_v3').catch(() => ({})),
      api.getAppData('clientify_gstr4_filing_v1').catch(() => ({})),
      api.getAppData('clientify_gstr9_filing_data_v2').catch(() => ({})),
      api.getAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY).catch(() => []),
    ]);

  const prevLogCleaned = dedupeReturnChallanLogList(Array.isArray(existingLog) ? existingLog : []);
  const existingMailIdsInLog = new Set(prevLogCleaned.map((x: any) => String(x?.mailId || '')).filter(Boolean));
  const existingSemanticKeysInLog = new Set(prevLogCleaned.map((x: any) => buildReturnLogSemanticKey(x)));

  let returnsUpdated = 0;
  let challansLogged = 0;

  const orderedCandidates = [...candidateItems].sort(
    (a, b) => Number(a.mail?.internalDate || 0) - Number(b.mail?.internalDate || 0)
  );

  for (const { mail, parsed, client } of orderedCandidates) {
    if (existingMailIdsInLog.has(mail.id)) {
      appliedMailIds.push(mail.id);
      continue;
    }
    const candidatePreKey = buildReturnLogSemanticKey({
      emailType: parsed.emailType,
      gstin: parsed.gstin || client.gstProfile?.gstin || '',
      clientId: client.id,
      returnType: parsed.returnType,
      fy: parsed.fy,
      periodLabel: parsed.monthName || parsed.quarterLabel || parsed.fy || '',
      arn: parsed.arn,
      cpin: parsed.cpin,
      amount: parsed.challanAmount,
      eventDate: parsed.eventDate,
      subject: mail.subject,
    });
    if (candidatePreKey && existingSemanticKeysInLog.has(candidatePreKey)) {
      appliedMailIds.push(mail.id);
      continue;
    }
    const fy = parsed.fy;
    const clientId = client.id;
    const clientName = client.tradeName || client.legalName;
    const refNote = parsed.arn
      ? `Mail ARN ${parsed.arn}`
      : parsed.cpin
        ? `Challan CPIN ${parsed.cpin}`
        : 'Gmail Sync';

    let appliedToModule = '';
    let resolvedFy = parsed.fy || '';
    let resolvedPeriodLabel = parsed.monthName || parsed.quarterLabel || parsed.fy || '';
    let resolvedTargetModule: ChallanReturnMailLogItem['targetModule'] = '';
    let resolvedPeriodKey = '';

    if (parsed.emailType === 'RETURN_FILED' && fy) {
      const rt = parsed.returnType;
      if (rt === 'GSTR-4') {
        const cur = gstr4Existing?.[fy]?.[clientId] || {};
        const nextEntry = {
          ...cur,
          filed: true,
          date: parsed.eventDate || cur.date || new Date().toISOString().split('T')[0],
          remark: cur.remark || refNote,
        };
        gstr4Patch[`data.${fy}.${clientId}`] = nextEntry;
        if (!gstr4Existing[fy]) gstr4Existing[fy] = {};
        gstr4Existing[fy][clientId] = nextEntry;
        needGstr4 = true;
        returnsUpdated++;
        appliedToModule = `GSTR-4 (${fy})`;
        resolvedTargetModule = 'composition';
        resolvedPeriodKey = fy;
      } else if (rt === 'GSTR-9' || rt === 'GSTR-9C') {
        const cur = gstr9Existing?.[fy]?.[clientId] || { gstr9: false, gstr9c: false };
        const field = rt === 'GSTR-9C' ? 'gstr9c' : 'gstr9';
        const dField = rt === 'GSTR-9C' ? 'gstr9cDate' : 'gstr9Date';
        const nextEntry = {
          ...cur,
          [field]: true,
          [dField]: parsed.eventDate || cur[dField] || new Date().toISOString().split('T')[0],
          remark: cur.remark || refNote,
        };
        gstr9Patch[`data.${fy}.${clientId}`] = nextEntry;
        if (!gstr9Existing[fy]) gstr9Existing[fy] = {};
        gstr9Existing[fy][clientId] = nextEntry;
        needGstr9 = true;
        returnsUpdated++;
        appliedToModule = `${rt} (${fy})`;
        resolvedTargetModule = 'annual';
        resolvedPeriodKey = fy;
      } else if (rt === 'CMP-08') {
        const qLabel = parsed.quarterLabel || (parsed.monthName ? getQuarterMetaForMonth(parsed.monthName)?.quarterLabel : FY_QUARTERS[3]);
        if (qLabel) {
          const pKey = `${fy}_${qLabel}`;
          compPatch[`data.${pKey}.${clientId}.cmp08`] = 'Filed';
          compPatch[`data.${pKey}.${clientId}.remark`] =
            compExisting?.[pKey]?.[clientId]?.remark || refNote;
          if (!compExisting[pKey]) compExisting[pKey] = {};
          compExisting[pKey][clientId] = { ...(compExisting[pKey][clientId] || {}), cmp08: 'Filed' };
          needComp = true;
          returnsUpdated++;
          appliedToModule = `CMP-08 (${pKey})`;
          resolvedTargetModule = 'composition';
          resolvedPeriodKey = pKey;
          resolvedPeriodLabel = qLabel;
        }
      } else if (rt === 'GSTR-1' || rt === 'GSTR-3B' || rt === 'IFF') {
        const initialMonth = parsed.monthName || parsed.quarterEndMonth;
        if (initialMonth) {
          const scheme = getClientSchemeForPeriod(client, fy, initialMonth);
          const isQuarterly = scheme.regType === 'Regular' && scheme.filingFreq === 'Quarterly';
          const qMeta = isQuarterly ? getQuarterMetaForMonth(parsed.quarterLabel || initialMonth) : null;
          const targetMonth = isQuarterly && rt === 'GSTR-3B' && qMeta ? qMeta.r3bMonth : initialMonth;
          const pKey = `${fy}_${targetMonth}`;
          const store = isQuarterly ? quarterlyExisting : monthlyExisting;
          const patch = isQuarterly ? quarterlyPatch : monthlyPatch;
          const cur = store?.[pKey]?.[clientId] || { r1: false, r3b: 'Pending' };

          if (!store[pKey]) store[pKey] = {};
          store[pKey][clientId] = { ...cur };

          if (rt === 'GSTR-1' || rt === 'IFF') {
            patch[`data.${pKey}.${clientId}.r1`] = true;
            store[pKey][clientId].r1 = true;
            if (!cur.r3b) {
              patch[`data.${pKey}.${clientId}.r3b`] = 'Pending';
              store[pKey][clientId].r3b = 'Pending';
            }
          } else {
            patch[`data.${pKey}.${clientId}.r3b`] = 'Filed';
            store[pKey][clientId].r3b = 'Filed';
            if (cur.r1 === undefined) {
              patch[`data.${pKey}.${clientId}.r1`] = false;
              store[pKey][clientId].r1 = false;
            }
          }
          if (!cur.remark && refNote) {
            patch[`data.${pKey}.${clientId}.remark`] = refNote;
          }
          if (isQuarterly) needQuarterly = true;
          else needMonthly = true;
          returnsUpdated++;
          appliedToModule = isQuarterly && rt === 'GSTR-3B' && qMeta
            ? `${rt} (${qMeta.quarterLabel}, ${fy})`
            : `${rt} (${pKey})`;
          resolvedTargetModule = isQuarterly ? 'quarterly' : 'monthly';
          resolvedPeriodKey = pKey;
          resolvedPeriodLabel = isQuarterly && rt === 'GSTR-3B' && qMeta ? qMeta.quarterLabel : targetMonth;
        }
      }
    } else if (parsed.emailType === 'CHALLAN_PAID') {
      challansLogged++;
      const resolved = resolveTargetChallanPeriodForClient({
        client,
        parsed,
        paymentDateInput: mail.internalDate,
        monthlyExisting,
        quarterlyExisting,
        compExisting,
      });

      if (resolved) {
        resolvedFy = resolved.fy || resolvedFy;
        resolvedPeriodLabel = resolved.periodLabel || resolvedPeriodLabel;
        resolvedPeriodKey = resolved.pKey || '';

        if (resolved.mode === 'composition' && resolved.pKey) {
          compPatch[`data.${resolved.pKey}.${clientId}.cmp08`] = 'Challan Paid';
          compPatch[`data.${resolved.pKey}.${clientId}.remark`] =
            compExisting?.[resolved.pKey]?.[clientId]?.remark || refNote;
          if (!compExisting[resolved.pKey]) compExisting[resolved.pKey] = {};
          compExisting[resolved.pKey][clientId] = {
            ...(compExisting[resolved.pKey][clientId] || {}),
            cmp08: 'Challan Paid',
          };
          needComp = true;
          appliedToModule = resolved.appliedToModule;
          resolvedTargetModule = 'composition';
        } else if (resolved.mode === 'quarterly' && resolved.pKey) {
          const cur = quarterlyExisting?.[resolved.pKey]?.[clientId] || { r1: false, r3b: 'Pending' };
          quarterlyPatch[`data.${resolved.pKey}.${clientId}.r3b`] = 'Challan Paid';
          if (cur.r1 === undefined) quarterlyPatch[`data.${resolved.pKey}.${clientId}.r1`] = false;
          if (!cur.remark) quarterlyPatch[`data.${resolved.pKey}.${clientId}.remark`] = refNote;
          if (!quarterlyExisting[resolved.pKey]) quarterlyExisting[resolved.pKey] = {};
          quarterlyExisting[resolved.pKey][clientId] = { ...cur, r3b: 'Challan Paid' };
          needQuarterly = true;
          appliedToModule = resolved.appliedToModule;
          resolvedTargetModule = 'quarterly';
        } else if (resolved.mode === 'monthly' && resolved.pKey) {
          const cur = monthlyExisting?.[resolved.pKey]?.[clientId] || { r1: false, r3b: 'Pending' };
          monthlyPatch[`data.${resolved.pKey}.${clientId}.r3b`] = 'Challan Paid';
          if (cur.r1 === undefined) monthlyPatch[`data.${resolved.pKey}.${clientId}.r1`] = false;
          if (!cur.remark) monthlyPatch[`data.${resolved.pKey}.${clientId}.remark`] = refNote;
          if (!monthlyExisting[resolved.pKey]) monthlyExisting[resolved.pKey] = {};
          monthlyExisting[resolved.pKey][clientId] = { ...cur, r3b: 'Challan Paid' };
          needMonthly = true;
          appliedToModule = resolved.appliedToModule;
          resolvedTargetModule = 'monthly';
        } else {
          appliedToModule = resolved.appliedToModule || 'Challan Paid Log';
        }
      }
      if (!appliedToModule) appliedToModule = 'Challan Paid Log';
    }

    if (appliedToModule) {
      const candidateEntry: ChallanReturnMailLogItem = {
        id: `${mail.id}_${Date.now()}`,
        mailId: mail.id,
        emailType: parsed.emailType as 'RETURN_FILED' | 'CHALLAN_PAID',
        gstin: parsed.gstin || client.gstProfile?.gstin || '',
        clientId: client.id,
        clientName,
        ...(parsed.returnType ? { returnType: parsed.returnType } : {}),
        ...(resolvedFy ? { fy: resolvedFy } : {}),
        periodLabel: resolvedPeriodLabel,
        ...(resolvedTargetModule ? { targetModule: resolvedTargetModule } : {}),
        ...(resolvedPeriodKey ? { periodKey: resolvedPeriodKey } : {}),
        ...(parsed.arn ? { arn: parsed.arn } : {}),
        ...(parsed.cpin ? { cpin: parsed.cpin } : {}),
        ...(typeof parsed.challanAmount === 'number' && Number.isFinite(parsed.challanAmount)
          ? { amount: parsed.challanAmount }
          : {}),
        ...(parsed.eventDate ? { eventDate: parsed.eventDate } : {}),
        ...(mail.dateHeader ? { mailDate: mail.dateHeader } : {}),
        ...(typeof mail.internalDate === 'number' && Number.isFinite(mail.internalDate) && mail.internalDate > 0
          ? { internalDate: mail.internalDate }
          : {}),
        subject: mail.subject,
        gmailUrl: mail.gmailUrl,
        appliedToModule,
        syncedAt: new Date().toISOString(),
      };
      appliedMailIds.push(mail.id);
      const entrySemKey = buildReturnLogSemanticKey(candidateEntry);
      if (existingSemanticKeysInLog.has(entrySemKey)) {
        continue;
      }
      existingMailIdsInLog.add(mail.id);
      existingSemanticKeysInLog.add(entrySemKey);
      newLogEntries.push(candidateEntry);
    }
  }

  const saves: Promise<any>[] = [];
  if (needMonthly) saves.push(api.patchAppData('clientify_monthly_filing_v3', monthlyPatch));
  if (needQuarterly) saves.push(api.patchAppData('clientify_quarterly_filing_v3', quarterlyPatch));
  if (needComp) saves.push(api.patchAppData('clientify_composition_filing_v3', compPatch));
  if (needGstr4) saves.push(api.patchAppData('clientify_gstr4_filing_v1', gstr4Patch));
  if (needGstr9) saves.push(api.patchAppData('clientify_gstr9_filing_data_v2', gstr9Patch));

  if (newLogEntries.length > 0 || prevLogCleaned.length !== (Array.isArray(existingLog) ? existingLog.length : 0)) {
    const combinedLog = dedupeReturnChallanLogList([...newLogEntries, ...prevLogCleaned]).slice(0, 250);
    saves.push(api.saveAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY, combinedLog));
  }

  await Promise.all(saves);

  if (appliedMailIds.length > 0) {
    await markGstMailIdsProcessed(appliedMailIds);
    notifyMailSyncUpdates(newLogEntries);
    window.dispatchEvent(new Event('clientify_db_change'));
  }

  return {
    returnsUpdated,
    challansLogged,
    processedReturnMailIds: appliedMailIds,
    newLogEntries,
  };
}

/**
 * Emits deduplicated in-app notification banners & bell alerts whenever Return or Challan mails auto-update.
 */
export function notifyMailSyncUpdates(entries: Array<Partial<ChallanReturnMailLogItem>>): void {
  if (typeof window === 'undefined' || !Array.isArray(entries) || entries.length === 0) return;

  let seenSet = new Set<string>();
  try {
    const raw = localStorage.getItem(NOTIFIED_MAIL_SYNC_IDS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) seenSet = new Set(arr);
    }
  } catch {
    seenSet = new Set();
  }

  const dedupedEntries = dedupeReturnChallanLogList(entries as any[]);
  const fresh = dedupedEntries.filter(e => {
    const mid = String(e?.mailId || '').trim();
    const semKey = buildReturnLogSemanticKey(e);
    if (mid && seenSet.has(mid)) return false;
    if (semKey && seenSet.has(`sem:${semKey}`)) return false;
    return Boolean(mid || semKey);
  });
  if (fresh.length === 0) return;

  fresh.forEach(e => {
    if (e.mailId) seenSet.add(String(e.mailId));
    const semKey = buildReturnLogSemanticKey(e);
    if (semKey) seenSet.add(`sem:${semKey}`);
  });
  try {
    localStorage.setItem(NOTIFIED_MAIL_SYNC_IDS_KEY, JSON.stringify(Array.from(seenSet).slice(-500)));
  } catch {
    // ignore storage quota errors
  }

  const challans = fresh.filter(e => e.emailType === 'CHALLAN_PAID');
  const returns = fresh.filter(e => e.emailType === 'RETURN_FILED');
  const firstMod = fresh.find(e => e.targetModule)?.targetModule;
  const route =
    firstMod === 'quarterly'
      ? '/compliance-quarterly'
      : firstMod === 'composition'
        ? '/compliance-composition'
        : '/compliance-monthly';

  const summaryItems = fresh
    .slice(0, 3)
    .map(e => `${e.clientName || e.gstin || 'Client'} (${e.appliedToModule || e.periodLabel || 'Updated'})`)
    .join(' • ');
  const moreSuffix = fresh.length > 3 ? ` +${fresh.length - 3} more` : '';

  const title =
    challans.length > 0 && returns.length === 0
      ? `💳 Challan Paid Auto-Updated (${challans.length})`
      : returns.length > 0 && challans.length === 0
        ? `✅ GST Return Filed Auto-Updated (${returns.length})`
        : `⚡ Gmail Auto-Sync: ${returns.length} Return(s), ${challans.length} Challan(s)`;

  triggerInAppNotification(title, `${summaryItems}${moreSuffix}`, 'success', route, 'system');
}

/**
 * Re-applies an existing Challan Paid log row (e.g. legacy "Challan Paid Log") onto the client's oldest pending Return period.
 */
export async function applyChallanLogToPendingReturn(
  log: ChallanReturnMailLogItem,
  clients: Client[]
): Promise<{ updated: ChallanReturnMailLogItem; appliedToModule: string }> {
  const client =
    clients.find(c => c.id === log.clientId) ||
    clients.find(c => (c.gstProfile?.gstin || '').trim().toUpperCase() === (log.gstin || '').trim().toUpperCase());
  if (!client) {
    throw new Error('Matching GST Client record not found in Portfolio.');
  }

  const [monthlyExisting, quarterlyExisting, compExisting, existingLogRaw] = await Promise.all([
    api.getAppData('clientify_monthly_filing_v3').catch(() => ({})),
    api.getAppData('clientify_quarterly_filing_v3').catch(() => ({})),
    api.getAppData('clientify_composition_filing_v3').catch(() => ({})),
    api.getAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY).catch(() => []),
  ]);

  const resolved = resolveTargetChallanPeriodForClient({
    client,
    parsed: {
      gstin: log.gstin,
      fy: log.fy,
      monthName: log.periodLabel,
      eventDate: log.eventDate,
    },
    paymentDateInput: log.internalDate || log.mailDate || log.syncedAt,
    monthlyExisting: monthlyExisting || {},
    quarterlyExisting: quarterlyExisting || {},
    compExisting: compExisting || {},
  });

  if (!resolved || resolved.mode === 'none' || !resolved.pKey) {
    throw new Error('No pending or unfiled GSTR-3B / CMP-08 return period found for this payment date.');
  }

  const refNote = log.cpin ? `Challan CPIN ${log.cpin}` : 'Challan Mail Sync';
  if (resolved.mode === 'composition') {
    await api.patchAppData('clientify_composition_filing_v3', {
      [`data.${resolved.pKey}.${client.id}.cmp08`]: 'Challan Paid',
      [`data.${resolved.pKey}.${client.id}.remark`]:
        compExisting?.[resolved.pKey]?.[client.id]?.remark || refNote,
    });
  } else if (resolved.mode === 'quarterly') {
    const cur = quarterlyExisting?.[resolved.pKey]?.[client.id] || { r1: false, r3b: 'Pending' };
    await api.patchAppData('clientify_quarterly_filing_v3', {
      [`data.${resolved.pKey}.${client.id}.r3b`]: 'Challan Paid',
      ...(cur.r1 === undefined ? { [`data.${resolved.pKey}.${client.id}.r1`]: false } : {}),
      ...(!cur.remark ? { [`data.${resolved.pKey}.${client.id}.remark`]: refNote } : {}),
    });
  } else {
    const cur = monthlyExisting?.[resolved.pKey]?.[client.id] || { r1: false, r3b: 'Pending' };
    await api.patchAppData('clientify_monthly_filing_v3', {
      [`data.${resolved.pKey}.${client.id}.r3b`]: 'Challan Paid',
      ...(cur.r1 === undefined ? { [`data.${resolved.pKey}.${client.id}.r1`]: false } : {}),
      ...(!cur.remark ? { [`data.${resolved.pKey}.${client.id}.remark`]: refNote } : {}),
    });
  }

  const updatedLog: ChallanReturnMailLogItem = {
    ...log,
    fy: resolved.fy || log.fy,
    periodLabel: resolved.periodLabel || log.periodLabel,
    targetModule: resolved.mode,
    periodKey: resolved.pKey,
    appliedToModule: resolved.appliedToModule,
  };

  const prevArr: ChallanReturnMailLogItem[] = Array.isArray(existingLogRaw) ? existingLogRaw.filter(Boolean) : [];
  const nextArr = prevArr.map(item =>
    (item.id && item.id === log.id) || (item.mailId && item.mailId === log.mailId) ? updatedLog : item
  );
  await api.saveAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY, nextArr);
  window.dispatchEvent(new Event('clientify_db_change'));

  return { updated: updatedLog, appliedToModule: resolved.appliedToModule };
}

export async function removeReturnMailLogEntry(
  log: Partial<ChallanReturnMailLogItem>
): Promise<ChallanReturnMailLogItem[]> {
  const raw = await api.getAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY).catch(() => []);
  const list: ChallanReturnMailLogItem[] = Array.isArray(raw) ? raw.filter(Boolean) : [];
  const targetSemKey = buildReturnLogSemanticKey(log);
  const next = dedupeReturnChallanLogList(
    list.filter(item => {
      if (log.id && item.id === log.id) return false;
      if (log.mailId && item.mailId === log.mailId) return false;
      if (targetSemKey && buildReturnLogSemanticKey(item) === targetSemKey) return false;
      return true;
    })
  );
  await api.saveAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY, next);
  return next;
}

export async function clearReturnMailLogEntries(): Promise<void> {
  await api.saveAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY, []);
}

/**
 * Loads Notice / Order emails queued by the 24x7 Google Apps Script Cloud Watcher
 * (works even when the user's browser does not currently hold a Google OAuth token).
 */
export async function loadCloudMailQueueItems(options?: {
  clients: Client[];
  litigation: LitigationRecord[];
}): Promise<GstMailQueueItem[]> {
  const [cloudRaw, processedIds] = await Promise.all([
    api.getAppData(CLOUD_MAIL_QUEUE_KEY).catch(() => []),
    loadProcessedGstMailIds(),
  ]);
  const cloudMsgs: RawGmailMessage[] = Array.isArray(cloudRaw) ? cloudRaw : [];
  if (cloudMsgs.length === 0) return [];
  const res = await buildQueueFromMessages(cloudMsgs, {
    clients: options?.clients || [],
    litigation: options?.litigation || [],
    autoApplyReturns: false,
    skipCloudMerge: true,
    processedIdsOverride: processedIds,
  });
  return res.queueItems;
}

let activeMailScanPromise: Promise<{
  queueItems: GstMailQueueItem[];
  returnsUpdated: number;
  challansLogged: number;
  recentLogs: ChallanReturnMailLogItem[];
}> | null = null;
let activeMailScanIncludeProcessed = false;

/**
 * Loads full Gmail inbox scan, optionally auto-syncs Return/Challan statuses,
 * and builds the actionable Notice / Reply / Order Mail Queue (hiding processed items).
 */
export async function scanGstMailboxAndSyncReturns(options?: {
  clients: Client[];
  litigation: LitigationRecord[];
  lookbackDays?: number;
  includeAllMail?: boolean;
  autoApplyReturns?: boolean;
  includeProcessed?: boolean;
}): Promise<{
  queueItems: GstMailQueueItem[];
  returnsUpdated: number;
  challansLogged: number;
  recentLogs: ChallanReturnMailLogItem[];
}> {
  const wantProcessed = Boolean(options?.includeProcessed);
  if (activeMailScanPromise && (!wantProcessed || activeMailScanIncludeProcessed)) {
    return activeMailScanPromise;
  }

  activeMailScanIncludeProcessed = wantProcessed;
  activeMailScanPromise = (async () => {
    const processedIds = await loadProcessedGstMailIds();
    const skipIds = options?.includeProcessed ? undefined : processedIds;
    const interactive = !getGoogleAccessToken() || !hasGoogleScope('gmail.readonly');

    const raw = await fetchGstGmailMessages({
      lookbackDays: options?.lookbackDays,
      includeAllMail: options?.includeAllMail,
      maxResults: 500,
      interactive,
      skipIds,
    });

    // Coordinate scan cooldown with Dashboard background watcher so opening Notice & Mail Inbox doesn't trigger a duplicate scan
    try {
      localStorage.setItem('clientify_bg_mail_watch_last_ts', String(Date.now()));
    } catch {
      // ignore storage errors
    }

    return buildQueueFromMessages(raw, {
      ...options,
      clients: options?.clients || [],
      litigation: options?.litigation || [],
      processedIdsOverride: processedIds,
    });
  })();

  try {
    return await activeMailScanPromise;
  } finally {
    activeMailScanPromise = null;
  }
}

async function buildQueueFromMessages(
  rawMessages: RawGmailMessage[],
  options?: {
    clients: Client[];
    litigation: LitigationRecord[];
    autoApplyReturns?: boolean;
    skipCloudMerge?: boolean;
    processedIdsOverride?: Set<string>;
  }
) {
  const clients = options?.clients || [];
  const litigation = options?.litigation || [];
  let processedIds = options?.processedIdsOverride || (await loadProcessedGstMailIds());

  let returnsUpdated = 0;
  let challansLogged = 0;

  if (options?.autoApplyReturns ?? getGoogleVaultSettingsLocal().autoSyncReturnMails ?? true) {
    const syncRes = await applyReturnAndChallanEmailsToAppData(rawMessages, clients, processedIds);
    returnsUpdated = syncRes.returnsUpdated;
    challansLogged = syncRes.challansLogged;
    if (syncRes.processedReturnMailIds.length > 0) {
      processedIds = await loadProcessedGstMailIds();
    }
  }

  const [recentLogsRaw, cloudQueueRaw] = await Promise.all([
    api.getAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY).catch(() => []),
    options?.skipCloudMerge ? Promise.resolve([]) : api.getAppData(CLOUD_MAIL_QUEUE_KEY).catch(() => []),
  ]);
  const recentLogs: ChallanReturnMailLogItem[] = dedupeReturnChallanLogList(
    Array.isArray(recentLogsRaw) ? recentLogsRaw.filter(Boolean) : []
  );
  const cloudMsgs: RawGmailMessage[] = Array.isArray(cloudQueueRaw) ? cloudQueueRaw : [];

  const mergedById = new Map<string, RawGmailMessage>();
  for (const cm of cloudMsgs) {
    if (cm && cm.id) mergedById.set(cm.id, cm);
  }
  for (const rm of rawMessages) {
    if (!rm || !rm.id) continue;
    const prev = mergedById.get(rm.id);
    if (!prev) {
      mergedById.set(rm.id, rm);
    } else {
      // Preserve Drive pre-archived metadata from 24x7 Apps Script if live Gmail item lacks driveUrl
      const prevAtts = Array.isArray(prev.attachments) ? prev.attachments : [];
      const mergedAtts = (rm.attachments || []).map((a, idx) => ({
        ...a,
        ...(prevAtts[idx]?.driveId ? { driveId: prevAtts[idx].driveId, driveUrl: prevAtts[idx].driveUrl } : {}),
      }));
      mergedById.set(rm.id, { ...prev, ...rm, attachments: mergedAtts.length > 0 ? mergedAtts : prevAtts });
    }
  }

  const allMsgs = Array.from(mergedById.values()).sort((a, b) => b.internalDate - a.internalDate);

  const rawQueueItems: GstMailQueueItem[] = [];
  for (const mail of allMsgs) {
    const parsed = parseGstEmailMessage(mail);
    if (
      parsed.emailType !== 'NOTICE_ISSUED' &&
      parsed.emailType !== 'REPLY_FILED' &&
      parsed.emailType !== 'ORDER_PASSED'
    ) {
      continue;
    }

    const matchedClient = matchClientForGstEmail(parsed, clients);
    const recommendation = recommendLitigationAction(parsed, matchedClient, litigation);
    const isProcessed = processedIds.has(mail.id);

    rawQueueItems.push({
      mail,
      parsed,
      matchedClient,
      recommendation,
      isProcessed,
    });
  }

  return {
    queueItems: dedupeNoticeQueueItems(rawQueueItems),
    returnsUpdated,
    challansLogged,
    recentLogs,
  };
}
