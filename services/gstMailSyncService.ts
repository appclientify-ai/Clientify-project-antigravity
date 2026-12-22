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
  getGoogleAccountEmail,
  getGoogleDriveAccessToken,
  getGoogleVaultSettingsLocal,
  getLastMailCheckedCursorLocal,
  hasGoogleDriveScope,
  hasGoogleScope,
  loadGoogleVaultSettings,
  loadProcessedGstMailIds,
  markGstMailIdsProcessed,
  RawGmailMessage,
  saveLastMailCheckedCursor,
} from './googleWorkspace';
import {
  buildGstMailSemanticKey,
  buildGstr10CancellationWorkTask,
  buildIncrementalGmailDateFilter,
  buildLitigationEmailMergedRecord,
  buildReturnLogSemanticKey,
  cleanDailyReturnFiledLogs,
  dedupeReturnChallanLogList,
  getQuarterMetaForMonth,
  ParsedGstEmail,
  parseGstEmailMessage,
  resolveGstRegistrationSyncUpsert,
  resolveLitigationEmailSyncPlan,
  resolveTargetChallanPeriodForClient,
} from '../shared/gstPortalParser';
import { triggerInAppNotification } from '../components/NotificationCenter';

export const CHALLAN_AND_RETURN_MAIL_LOG_KEY = 'clientify_gst_challan_return_mail_log_v1';
export const CLOUD_MAIL_QUEUE_KEY = 'clientify_cloud_mail_queue_v1';
const NOTIFIED_MAIL_SYNC_IDS_KEY = 'clientify_notified_mail_sync_ids_v1';

export interface ChallanReturnMailLogItem {
  id: string;
  mailId: string;
  emailType: 'RETURN_FILED' | 'CHALLAN_PAID' | 'GST_REG_EVENT' | 'GST_LIT_EVENT';
  gstin: string;
  clientId?: string;
  clientName: string;
  returnType?: string;
  regEventType?: string;
  litStage?: string;
  referenceNo?: string;
  trn?: string;
  fy?: string;
  periodLabel?: string;
  targetModule?: 'monthly' | 'quarterly' | 'composition' | 'annual' | 'registration' | 'work' | 'litigation' | 'appeal' | '';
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
  | 'UPDATE_APPEAL_ADMITTED'
  | 'UPDATE_HEARING_DATE'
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
  existingRecords: LitigationRecord[],
  subject = ''
): LitigationRecord | undefined {
  const plan = resolveLitigationEmailSyncPlan({
    parsed,
    mail: { subject },
    client,
    existingRecords,
  });
  return (plan?.matchedRecord as LitigationRecord) || undefined;
}

export function recommendLitigationAction(
  parsed: ParsedGstEmail,
  client: Client | null,
  existingRecords: LitigationRecord[],
  subject = ''
): LitigationRecommendation {
  const plan = resolveLitigationEmailSyncPlan({
    parsed,
    mail: { subject },
    client,
    existingRecords,
  });
  return {
    action: plan.action as LitigationShiftAction,
    targetCategory: plan.targetCategory as LitigationCategory,
    targetStatus: plan.targetStatus as LitigationStatus,
    badgeText: plan.badgeText,
    targetDescription: plan.targetDescription,
    matchedRecord: (plan.matchedRecord as LitigationRecord) || undefined,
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
    existingRecordsPool?: LitigationRecord[];
    skipDbChangeDispatch?: boolean;
    skipMarkProcessed?: boolean;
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

  let lit = { ...(item.parsed.litigationData || {}) };
  let activeDocData = '';
  let activeDocName = '';

  const att = getPreferredPdfAttachment(item.mail);
  let preSavedDriveId = att?.driveId || '';
  let preSavedDriveUrl = att?.driveUrl || '';

  const hintCategory =
    override?.targetCategory || item.recommendation.targetCategory || (lit.isAppealContext ? 'Appeal' : 'Notice');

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
          const parsedRes = await api.parseLitigationPdf(activeDocData, activeDocName, hintCategory);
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

  // Re-evaluate smart match after PDF text extraction (PDFs often carry Filing No, OIO No, Demand Amount, Hearing Date)
  const freshPlan = resolveLitigationEmailSyncPlan({
    parsed: item.parsed,
    litData: lit,
    mail: item.mail,
    client: targetClient,
    existingRecords:
      override?.existingRecordsPool ||
      (override?.matchedRecord ? [override.matchedRecord] : item.recommendation.matchedRecord ? [item.recommendation.matchedRecord] : []),
  });

  const resolvedPlan = {
    ...freshPlan,
    targetCategory: override?.targetCategory || freshPlan.targetCategory || hintCategory,
    targetStatus: override?.targetStatus || freshPlan.targetStatus || 'Pending',
    matchedRecord:
      override?.matchedRecord !== undefined
        ? override.matchedRecord
        : freshPlan.matchedRecord || item.recommendation.matchedRecord || null,
  };

  const isOrderStage =
    resolvedPlan.stage === 'ORDER_PASSED' ||
    item.parsed.emailType === 'ORDER_PASSED' ||
    resolvedPlan.targetStatus === 'Demand' ||
    resolvedPlan.targetStatus === 'Drop' ||
    lit.docKind === 'Order';
  const docType: 'Notice' | 'Order' = isOrderStage ? 'Order' : 'Notice';

  const priorNoticeDriveId =
    docType === 'Order' && resolvedPlan.matchedRecord?.activeDocType === 'Notice'
      ? resolvedPlan.matchedRecord.activeDocDriveId
      : undefined;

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
        category: resolvedPlan.targetCategory as LitigationCategory,
        docType,
        formType: lit.formType,
        referenceNo: lit.referenceNo || resolvedPlan.matchedRecord?.referenceNo,
        arn: lit.arn || item.parsed.arn || resolvedPlan.matchedRecord?.arn,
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

  const mergedRecord = buildLitigationEmailMergedRecord({
    plan: resolvedPlan,
    parsed: item.parsed,
    litData: lit,
    mail: item.mail,
    client: targetClient,
    activeDocData,
    activeDocName,
    cloudPatch,
  });

  const saved = await api.saveLitigationRecord(mergedRecord);
  if (!override?.skipMarkProcessed) {
    const allMailIdsToMark = Array.from(
      new Set([item.mail.id, ...(item.duplicateMailIds || [])].filter(Boolean))
    );
    await markGstMailIdsProcessed(allMailIdsToMark);
  }
  if (!override?.skipDbChangeDispatch) {
    window.dispatchEvent(new Event('clientify_db_change'));
  }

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
  regUpdated: number;
  gstr10Created: number;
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

  const candidateItems: Array<{ mail: RawGmailMessage; parsed: ParsedGstEmail; client: Client | null }> = [];
  let hasRegEvents = false;
  let hasCancellationWorkEvents = false;

  for (const mail of rawMessages) {
    if (processedIds.has(mail.id)) continue;
    const parsed = parseGstEmailMessage(mail);
    const isRegOrCancelNotice = Boolean(
      parsed.emailType === 'GST_REG_EVENT' ||
      (parsed.emailType === 'NOTICE_ISSUED' && parsed.registrationData?.eventType === 'CANCELLATION_NOTICE')
    );
    if (parsed.emailType !== 'RETURN_FILED' && parsed.emailType !== 'CHALLAN_PAID' && !isRegOrCancelNotice) {
      continue;
    }
    const client = matchClientForGstEmail(parsed, clients);
    if (!client && !isRegOrCancelNotice) continue;
    if (parsed.registrationData) {
      hasRegEvents = true;
      if (['CANCELLATION_APPLIED', 'CANCELLED_ORDER'].includes(parsed.registrationData.eventType)) {
        hasCancellationWorkEvents = true;
      }
    }
    candidateItems.push({ mail, parsed, client });
  }

  if (candidateItems.length === 0) {
    return {
      returnsUpdated: 0,
      challansLogged: 0,
      regUpdated: 0,
      gstr10Created: 0,
      processedReturnMailIds: [],
      newLogEntries: [],
    };
  }

  const [
    monthlyExisting,
    quarterlyExisting,
    compExisting,
    gstr4Existing,
    gstr9Existing,
    existingLog,
    existingRegsRaw,
    existingWorkRaw,
  ] = await Promise.all([
    api.getAppData('clientify_monthly_filing_v3').catch(() => ({})),
    api.getAppData('clientify_quarterly_filing_v3').catch(() => ({})),
    api.getAppData('clientify_composition_filing_v3').catch(() => ({})),
    api.getAppData('clientify_gstr4_filing_v1').catch(() => ({})),
    api.getAppData('clientify_gstr9_filing_data_v2').catch(() => ({})),
    api.getAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY).catch(() => []),
    hasRegEvents ? api.getGSTRegistrations(true).catch(() => []) : Promise.resolve([]),
    hasCancellationWorkEvents ? api.getMiscWork(true).catch(() => []) : Promise.resolve([]),
  ]);

  let regListWorking: any[] = Array.isArray(existingRegsRaw) ? [...existingRegsRaw] : [];
  let workListWorking: any[] = Array.isArray(existingWorkRaw) ? [...existingWorkRaw] : [];
  const prevLogCleaned = cleanDailyReturnFiledLogs(Array.isArray(existingLog) ? existingLog : [], Date.now(), {
    monthlyExisting,
    quarterlyExisting,
    compExisting,
  });
  const existingMailIdsInLog = new Set(prevLogCleaned.map((x: any) => String(x?.mailId || '')).filter(Boolean));
  const existingSemanticKeysInLog = new Set(prevLogCleaned.map((x: any) => buildReturnLogSemanticKey(x)));

  let returnsUpdated = 0;
  let challansLogged = 0;
  let regUpdated = 0;
  let gstr10Created = 0;
  const regSaves: Promise<any>[] = [];
  const workSaves: Promise<any>[] = [];
  const clientSaves: Promise<any>[] = [];
  const updatedClientIds = new Set<string>();

  const orderedCandidates = [...candidateItems].sort(
    (a, b) => Number(a.mail?.internalDate || 0) - Number(b.mail?.internalDate || 0)
  );

  for (const { mail, parsed, client } of orderedCandidates) {
    const isCancelNoticeOnly =
      parsed.emailType === 'NOTICE_ISSUED' && parsed.registrationData?.eventType === 'CANCELLATION_NOTICE';

    if (parsed.emailType === 'GST_REG_EVENT' || isCancelNoticeOnly) {
      const reg = parsed.registrationData!;
      const regEntityName =
        client?.tradeName ||
        client?.legalName ||
        reg.tradeName ||
        reg.gstin ||
        (reg.trn ? `TRN ${reg.trn}` : 'GST Applicant');
      const logEmailType = 'GST_REG_EVENT';
      const preKey = buildReturnLogSemanticKey({
        emailType: logEmailType,
        gstin: reg.gstin || parsed.gstin || client?.gstProfile?.gstin || '',
        trn: reg.trn,
        arn: reg.arn || parsed.arn,
        regEventType: reg.eventType,
        eventDate: reg.eventDate || parsed.eventDate,
        subject: mail.subject,
      });

      if (existingMailIdsInLog.has(mail.id) || (preKey && existingSemanticKeysInLog.has(preKey))) {
        if (!isCancelNoticeOnly) appliedMailIds.push(mail.id);
        continue;
      }

      let moduleDesc = 'GST Registration';
      let labelType = 'Registration';
      let targetMod: ChallanReturnMailLogItem['targetModule'] = 'registration';

      if (isCancelNoticeOnly) {
        labelType = `Cancel Notice (${reg.formType || 'REG-17'})`;
        moduleDesc = 'Litigation Alert (Cancellation SCN)';
        targetMod = 'litigation';
      } else {
        const upsert = resolveGstRegistrationSyncUpsert(regListWorking, reg, {
          mailId: mail.id,
          internalDate: mail.internalDate,
          clientId: client?.id,
          clientName: regEntityName,
          mobile: client?.mobile,
        });
        if (upsert.action !== 'noop' && upsert.payload) {
          regUpdated++;
          const savedId = upsert.payload.id || `temp_${Date.now()}_${regUpdated}`;
          if (upsert.action === 'update') {
            regListWorking = regListWorking.map(r =>
              (r.id || r._id) === savedId ? { ...upsert.payload, id: savedId } : r
            );
          } else {
            regListWorking = [{ ...upsert.payload, id: savedId }, ...regListWorking];
          }
          regSaves.push(
            api
              .saveGSTRegistration({ ...upsert.payload, id: upsert.action === 'update' ? upsert.payload.id : undefined })
              .catch(() => null)
          );
        }

        if (reg.eventType === 'TRN_GENERATED') {
          labelType = 'New Reg (TRN)';
          moduleDesc = `GST Reg (${reg.trn || 'TRN Added'})`;
        } else if (reg.eventType === 'ARN_GENERATED') {
          labelType = `Reg ARN (${reg.formType || 'REG-01'})`;
          moduleDesc = 'GST Registration (ARN)';
        } else if (reg.eventType === 'QUERY_RAISED') {
          labelType = `Reg Query (${reg.formType || 'REG-03'})`;
          moduleDesc = `Query Raised${reg.dueDate ? ` • Due ${reg.dueDate}` : ''}`;
        } else if (reg.eventType === 'QUERY_REPLIED') {
          labelType = `Reg Reply (${reg.formType || 'REG-04'})`;
          moduleDesc = 'GST Reg Clarification Replied';
        } else if (reg.eventType === 'REG_APPROVED') {
          labelType = `Reg Approved (${reg.formType || 'REG-06'})`;
          moduleDesc = `Approved${reg.gstin ? ` • ${reg.gstin}` : ''}`;
        } else if (reg.eventType === 'REG_REJECTED') {
          labelType = `Reg Rejected (${reg.formType || 'REG-05'})`;
          moduleDesc = 'GST Registration Rejected';
        } else if (reg.eventType === 'CANCELLATION_DROPPED') {
          labelType = 'Cancel Dropped (REG-20)';
          moduleDesc = 'Cancellation Proceedings Dropped';
        } else if (reg.eventType === 'CANCELLATION_APPLIED' || reg.eventType === 'CANCELLED_ORDER') {
          const isOrder = reg.eventType === 'CANCELLED_ORDER';
          labelType = isOrder
            ? `Cancelled (${reg.formType || 'REG-19'})`
            : `Cancel Applied (${reg.formType || 'REG-16'})`;
          targetMod = 'work';

          if (client && !updatedClientIds.has(client.id) && isOrder) {
            const curStatus = client.gstProfile?.gstStatus;
            const cancelDate = reg.cancellationDate || reg.eventDate || client.gstProfile?.cancelDate || '';
            if (curStatus !== 'Cancelled' || (!client.gstProfile?.cancelDate && cancelDate)) {
              updatedClientIds.add(client.id);
              clientSaves.push(
                api
                  .saveClient({
                    ...client,
                    gstProfile: {
                      ...client.gstProfile,
                      gstStatus: 'Cancelled',
                      ...(cancelDate ? { cancelDate } : {}),
                    },
                  })
                  .catch(() => null)
              );
            }
          }

          const gstr10Task = buildGstr10CancellationWorkTask(workListWorking, {
            client,
            regData: reg,
            mailMeta: { mailId: mail.id, internalDate: mail.internalDate, clientName: regEntityName },
          });
          if (gstr10Task.action !== 'noop' && gstr10Task.payload) {
            gstr10Created++;
            if (gstr10Task.action === 'update') {
              workListWorking = workListWorking.map(w =>
                (w.id || w._id) === gstr10Task.payload.id ? gstr10Task.payload : w
              );
            } else {
              workListWorking = [gstr10Task.payload, ...workListWorking];
            }
            workSaves.push(api.saveMiscWork(gstr10Task.payload).catch(() => null));
          }
          moduleDesc = `Work Log & Reminder: GSTR-10 Due ${gstr10Task.dueDate || '3m'}`;
        }
      }

      const regLogEntry: ChallanReturnMailLogItem = {
        id: `${mail.id}_${Date.now()}`,
        mailId: mail.id,
        emailType: 'GST_REG_EVENT',
        gstin: reg.gstin || parsed.gstin || client?.gstProfile?.gstin || '',
        ...(client?.id ? { clientId: client.id } : {}),
        clientName: regEntityName,
        returnType: labelType,
        regEventType: reg.eventType,
        ...(reg.trn ? { trn: reg.trn } : {}),
        periodLabel: reg.dueDate
          ? `Due ${reg.dueDate}`
          : reg.gstr10DueDate
            ? `GSTR-10 Due ${reg.gstr10DueDate}`
            : reg.eventDate || parsed.eventDate || '',
        targetModule: targetMod,
        ...(reg.arn || parsed.arn ? { arn: reg.arn || parsed.arn } : {}),
        ...(reg.eventDate || parsed.eventDate ? { eventDate: reg.eventDate || parsed.eventDate } : {}),
        ...(mail.dateHeader ? { mailDate: mail.dateHeader } : {}),
        ...(typeof mail.internalDate === 'number' && Number.isFinite(mail.internalDate) && mail.internalDate > 0
          ? { internalDate: mail.internalDate }
          : {}),
        subject: mail.subject,
        gmailUrl: mail.gmailUrl,
        appliedToModule: moduleDesc,
        syncedAt: new Date().toISOString(),
      };
      if (!isCancelNoticeOnly) {
        appliedMailIds.push(mail.id);
      }
      const entrySemKey = buildReturnLogSemanticKey(regLogEntry);
      if (!existingSemanticKeysInLog.has(entrySemKey)) {
        existingMailIdsInLog.add(mail.id);
        existingSemanticKeysInLog.add(entrySemKey);
        newLogEntries.push(regLogEntry);
      }
      continue;
    }

    if (!client) continue;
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

  const combinedLog = cleanDailyReturnFiledLogs([...newLogEntries, ...prevLogCleaned], Date.now(), {
    monthlyExisting,
    quarterlyExisting,
    compExisting,
  }).slice(0, 500);
  if (newLogEntries.length > 0 || combinedLog.length !== (Array.isArray(existingLog) ? existingLog.length : 0)) {
    saves.push(api.saveAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY, combinedLog));
  }

  await Promise.all([...saves, ...regSaves, ...workSaves, ...clientSaves]);

  if (appliedMailIds.length > 0 || newLogEntries.length > 0) {
    if (appliedMailIds.length > 0) {
      await markGstMailIdsProcessed(appliedMailIds);
    }
    if (newLogEntries.length > 0) {
      notifyMailSyncUpdates(newLogEntries);
    }
    window.dispatchEvent(new Event('clientify_db_change'));
  }

  return {
    returnsUpdated,
    challansLogged,
    regUpdated,
    gstr10Created,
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
  const regEvents = fresh.filter(e => e.emailType === 'GST_REG_EVENT');
  const cancelNotices = regEvents.filter(e => e.regEventType === 'CANCELLATION_NOTICE');
  const cancelledOrders = regEvents.filter(
    e => e.regEventType === 'CANCELLED_ORDER' || e.regEventType === 'CANCELLATION_APPLIED'
  );
  const regUpdatesOnly = regEvents.filter(
    e =>
      e.regEventType !== 'CANCELLATION_NOTICE' &&
      e.regEventType !== 'CANCELLED_ORDER' &&
      e.regEventType !== 'CANCELLATION_APPLIED'
  );

  if (cancelNotices.length > 0) {
    const sum = cancelNotices
      .slice(0, 2)
      .map(e => `${e.clientName || e.gstin} (${e.returnType || 'REG-17/31'})`)
      .join(' • ');
    triggerInAppNotification(
      `🚨 GST Cancellation Notice (${cancelNotices.length})`,
      sum,
      'urgent',
      '/lit-notice-mail',
      'system'
    );
  }
  if (cancelledOrders.length > 0) {
    const sum = cancelledOrders
      .slice(0, 2)
      .map(e => `${e.clientName || e.gstin} -> GSTR-10 Added to Work Log & Reminder`)
      .join(' • ');
    triggerInAppNotification(
      `⚠️ GST Registration Cancelled + GSTR-10 Added (${cancelledOrders.length})`,
      sum,
      'urgent',
      '/misc-work',
      'system'
    );
  }
  if (regUpdatesOnly.length > 0) {
    const sum = regUpdatesOnly
      .slice(0, 2)
      .map(e => `${e.clientName || e.trn || 'Applicant'} (${e.appliedToModule || e.returnType})`)
      .join(' • ');
    triggerInAppNotification(
      `🆔 GST Registration Updated from Gmail (${regUpdatesOnly.length})`,
      sum,
      'info',
      '/misc-gst-reg',
      'system'
    );
  }

  const litEvents = fresh.filter(e => e.emailType === 'GST_LIT_EVENT');
  if (litEvents.length > 0) {
    const appealOnly = litEvents.every(e => e.targetModule === 'appeal');
    const sum = litEvents
      .slice(0, 2)
      .map(e => `${e.clientName || e.gstin} (${e.returnType || e.litStage || 'Updated'})`)
      .join(' • ');
    const more = litEvents.length > 2 ? ` +${litEvents.length - 2} more` : '';
    triggerInAppNotification(
      `⚖️ Auto-Synced Notice / Appeal Updates (${litEvents.length})`,
      `${sum}${more}`,
      litEvents.some(e => e.litStage === 'ORDER_PASSED' || e.litStage === 'HEARING_NOTICE') ? 'urgent' : 'success',
      appealOnly ? '/lit-appeal-filed' : '/lit-notice-pending',
      'system'
    );
  }

  const retAndChallan = [...challans, ...returns];
  if (retAndChallan.length === 0) return;

  const firstMod = retAndChallan.find(e => e.targetModule)?.targetModule;
  const route =
    firstMod === 'quarterly'
      ? '/compliance-quarterly'
      : firstMod === 'composition'
        ? '/compliance-composition'
        : '/compliance-monthly';

  const summaryItems = retAndChallan
    .slice(0, 3)
    .map(e => `${e.clientName || e.gstin || 'Client'} (${e.appliedToModule || e.periodLabel || 'Updated'})`)
    .join(' • ');
  const moreSuffix = retAndChallan.length > 3 ? ` +${retAndChallan.length - 3} more` : '';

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
  regUpdated: number;
  gstr10Created: number;
  litUpdated: number;
  recentLogs: ChallanReturnMailLogItem[];
  scanMode: 'incremental' | 'full';
  checkedFromMs: number;
  checkedToMs: number;
}> | null = null;
let activeMailScanIncludeProcessed = false;

/**
 * Loads Gmail inbox incrementally from lastMailCheckedAt (or full lookback when forced / first run),
 * auto-syncs Return/Challan/Registration & Litigation updates, and builds the actionable Notice Mail Queue.
 */
export async function scanGstMailboxAndSyncReturns(options?: {
  clients: Client[];
  litigation: LitigationRecord[];
  lookbackDays?: number;
  includeAllMail?: boolean;
  autoApplyReturns?: boolean;
  includeProcessed?: boolean;
  forceFullLookback?: boolean;
}): Promise<{
  queueItems: GstMailQueueItem[];
  returnsUpdated: number;
  challansLogged: number;
  regUpdated: number;
  gstr10Created: number;
  litUpdated: number;
  recentLogs: ChallanReturnMailLogItem[];
  scanMode: 'incremental' | 'full';
  checkedFromMs: number;
  checkedToMs: number;
}> {
  const wantProcessed = Boolean(options?.includeProcessed);
  const wantFull = Boolean(options?.forceFullLookback);
  if (
    activeMailScanPromise &&
    (!wantProcessed || activeMailScanIncludeProcessed) &&
    !wantFull
  ) {
    return activeMailScanPromise;
  }

  activeMailScanIncludeProcessed = wantProcessed;
  activeMailScanPromise = (async () => {
    const scanStartedAt = Date.now();
    const [processedIds, vaultSettings] = await Promise.all([
      loadProcessedGstMailIds(),
      loadGoogleVaultSettings().catch(() => getGoogleVaultSettingsLocal()),
    ]);
    const localCursor = getLastMailCheckedCursorLocal();
    const activeEmail = String(
      getGoogleAccountEmail() || vaultSettings.monitoredEmail || vaultSettings.connectedEmail || ''
    )
      .trim()
      .toLowerCase();
    const cursorEmail = String(
      localCursor.email || vaultSettings.lastMailCheckedEmail || ''
    )
      .trim()
      .toLowerCase();
    const sameMailbox = !cursorEmail || !activeEmail || cursorEmail === activeEmail;
    const effectiveCursorMs = sameMailbox
      ? Math.max(Number(localCursor.timestamp || 0), Number(vaultSettings.lastMailCheckedAt || 0))
      : 0;

    const dateFilter = buildIncrementalGmailDateFilter({
      lookbackDays: options?.lookbackDays ?? vaultSettings.monitorLookbackDays ?? 45,
      lastCheckedAtMs: effectiveCursorMs,
      lastCheckedEmail: cursorEmail,
      activeEmail,
      forceFullLookback: wantFull,
      nowMs: scanStartedAt,
    });

    const skipIds = options?.includeProcessed ? undefined : processedIds;
    const interactive = !getGoogleAccessToken() || !hasGoogleScope('gmail.readonly');

    const raw = await fetchGstGmailMessages({
      lookbackDays: options?.lookbackDays,
      includeAllMail: options?.includeAllMail,
      maxResults: 500,
      interactive,
      skipIds,
      forceFullLookback: wantFull,
      lastCheckedAtMs: effectiveCursorMs,
    });

    // Coordinate scan cooldown with Dashboard background watcher so opening Notice & Mail Inbox doesn't trigger a duplicate scan
    try {
      localStorage.setItem('clientify_bg_mail_watch_last_ts', String(Date.now()));
    } catch {
      // ignore storage errors
    }

    const built = await buildQueueFromMessages(raw, {
      ...options,
      clients: options?.clients || [],
      litigation: options?.litigation || [],
      processedIdsOverride: processedIds,
    });

    const maxMsgInternalDate = raw.reduce(
      (maxTs, m) => Math.max(maxTs, Number(m?.internalDate || 0)),
      0
    );
    const nextCursorMs = Math.max(effectiveCursorMs || 0, maxMsgInternalDate, scanStartedAt);
    await saveLastMailCheckedCursor(nextCursorMs, activeEmail, true);

    return {
      ...built,
      scanMode: dateFilter.mode,
      checkedFromMs: dateFilter.checkedFromMs,
      checkedToMs: nextCursorMs,
    };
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
  let workingLitigation = [...(options?.litigation || [])];
  let processedIds = options?.processedIdsOverride || (await loadProcessedGstMailIds());

  let returnsUpdated = 0;
  let challansLogged = 0;
  let regUpdated = 0;
  let gstr10Created = 0;
  let litUpdated = 0;

  if (options?.autoApplyReturns ?? getGoogleVaultSettingsLocal().autoSyncReturnMails ?? true) {
    const syncRes = await applyReturnAndChallanEmailsToAppData(rawMessages, clients, processedIds);
    returnsUpdated = syncRes.returnsUpdated;
    challansLogged = syncRes.challansLogged;
    regUpdated = syncRes.regUpdated;
    gstr10Created = syncRes.gstr10Created;
    if (syncRes.processedReturnMailIds.length > 0) {
      processedIds = await loadProcessedGstMailIds();
    }
  }

  const [recentLogsRaw, cloudQueueRaw] = await Promise.all([
    api.getAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY).catch(() => []),
    options?.skipCloudMerge ? Promise.resolve([]) : api.getAppData(CLOUD_MAIL_QUEUE_KEY).catch(() => []),
  ]);
  const rawLogEntries = Array.isArray(recentLogsRaw) ? recentLogsRaw.filter(Boolean) : [];
  const hasChallanLogs = rawLogEntries.some((x: any) => String(x?.emailType || '').toUpperCase() === 'CHALLAN_PAID');
  const [monthlyExistingForClean, quarterlyExistingForClean, compExistingForClean] = hasChallanLogs
    ? await Promise.all([
        api.getAppData('clientify_monthly_filing_v3').catch(() => ({})),
        api.getAppData('clientify_quarterly_filing_v3').catch(() => ({})),
        api.getAppData('clientify_composition_filing_v3').catch(() => ({})),
      ])
    : [{}, {}, {}];
  let recentLogs: ChallanReturnMailLogItem[] = cleanDailyReturnFiledLogs(rawLogEntries, Date.now(), {
    monthlyExisting: monthlyExistingForClean,
    quarterlyExisting: quarterlyExistingForClean,
    compExisting: compExistingForClean,
  });
  if (Array.isArray(recentLogsRaw) && recentLogs.length < rawLogEntries.length) {
    api.saveAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY, recentLogs).catch(() => {});
  }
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

  const allMsgsDesc = Array.from(mergedById.values()).sort((a, b) => b.internalDate - a.internalDate);

  // Auto-sync follow-up Litigation updates only — NEVER auto-remove Notice/Order/Hearing mails before user acts in NoticeMailInbox
  const settings = getGoogleVaultSettingsLocal();
  const shouldAutoSyncUpdates = (options?.autoApplyReturns ?? settings.autoSyncReturnMails ?? true) && !options?.skipCloudMerge;
  if (shouldAutoSyncUpdates) {
    const chronoMsgs = [...allMsgsDesc].sort((a, b) => Number(a.internalDate || 0) - Number(b.internalDate || 0));
    const litCandidates: Array<{ mail: RawGmailMessage; parsed: ParsedGstEmail; matchedClient: Client }> = [];
    for (const mail of chronoMsgs) {
      if (processedIds.has(mail.id)) continue;
      const parsed = parseGstEmailMessage(mail);
      if (parsed.emailType !== 'NOTICE_ISSUED' && parsed.emailType !== 'REPLY_FILED' && parsed.emailType !== 'ORDER_PASSED') {
        continue;
      }
      const stage = parsed.litigationStage || parsed.litigationData?.litigationStage || 'NEW_NOTICE';
      const isAutoUpdateStage = ['REPLY_FILED', 'ORDER_PASSED', 'APPEAL_FILED', 'APPEAL_ADMITTED', 'HEARING_NOTICE'].includes(stage);
      if (!isAutoUpdateStage) continue;
      const matchedClient = matchClientForGstEmail(parsed, clients);
      if (!matchedClient) continue;
      litCandidates.push({ mail, parsed, matchedClient });
    }

    if (litCandidates.length > 0) {
      const existingLitSemKeys = new Set(recentLogs.map(x => buildReturnLogSemanticKey(x)));
      const newLitLogs: ChallanReturnMailLogItem[] = [];
      for (const { mail, parsed, matchedClient } of litCandidates) {
        if (processedIds.has(mail.id)) continue;
        const plan = resolveLitigationEmailSyncPlan({
          parsed,
          mail,
          client: matchedClient,
          existingRecords: workingLitigation,
        });
        const queueProxy: GstMailQueueItem = {
          mail,
          parsed,
          matchedClient,
          recommendation: {
            action: plan.action as LitigationShiftAction,
            targetCategory: plan.targetCategory as LitigationCategory,
            targetStatus: plan.targetStatus as LitigationStatus,
            badgeText: plan.badgeText,
            targetDescription: plan.targetDescription,
            matchedRecord: (plan.matchedRecord as LitigationRecord) || undefined,
          },
          isProcessed: false,
        };
        try {
          const syncOut = await syncLitigationEmailItem(queueProxy, clients, {
            existingRecordsPool: workingLitigation,
            skipDbChangeDispatch: true,
            skipMarkProcessed: true,
          });
          litUpdated++;
          const savedRec = syncOut.savedRecord;
          workingLitigation = [
            savedRec,
            ...workingLitigation.filter(r => r.id !== savedRec.id),
          ];
          const stageLabelMap: Record<string, string> = {
            REPLY_FILED: 'Reply Filed',
            ORDER_PASSED: savedRec.status === 'Drop' ? 'Order (Dropped)' : 'Order (Demand)',
            APPEAL_FILED: 'Appeal Filed (APL-01)',
            APPEAL_ADMITTED: 'Appeal Admitted (APL-02)',
            HEARING_NOTICE: savedRec.category === 'Appeal' ? 'Appeal PH Hearing' : 'Notice PH Hearing',
            NEW_NOTICE: parsed.litigationData?.formType || 'New Notice',
          };
          const litStage = plan.stage || parsed.litigationStage || 'NEW_NOTICE';
          const logEntry: ChallanReturnMailLogItem = {
            id: `${mail.id}_${Date.now()}`,
            mailId: mail.id,
            emailType: 'GST_LIT_EVENT',
            gstin: parsed.gstin || matchedClient.gstProfile?.gstin || '',
            clientId: matchedClient.id,
            clientName: matchedClient.tradeName || matchedClient.legalName,
            returnType: stageLabelMap[litStage] || 'Notice/Appeal Update',
            litStage,
            referenceNo: savedRec.referenceNo || parsed.litigationData?.referenceNo,
            arn: savedRec.arn || parsed.arn,
            periodLabel: savedRec.taxPeriod || parsed.fy || '',
            targetModule: savedRec.category === 'Appeal' ? 'appeal' : 'litigation',
            eventDate: parsed.eventDate,
            mailDate: mail.dateHeader,
            internalDate: mail.internalDate,
            subject: mail.subject,
            gmailUrl: mail.gmailUrl,
            appliedToModule: `${savedRec.category} -> ${savedRec.status}${savedRec.hearingDate && litStage === 'HEARING_NOTICE' ? ` (PH ${savedRec.hearingDate})` : ''}`,
            syncedAt: new Date().toISOString(),
          };
          const semKey = buildReturnLogSemanticKey(logEntry);
          if (!existingLitSemKeys.has(semKey)) {
            existingLitSemKeys.add(semKey);
            newLitLogs.push(logEntry);
          }
        } catch {
          // Leave in manual queue if saving fails
        }
      }

      if (newLitLogs.length > 0) {
        recentLogs = cleanDailyReturnFiledLogs([...newLitLogs, ...recentLogs]).slice(0, 500);
        await api.saveAppData(CHALLAN_AND_RETURN_MAIL_LOG_KEY, recentLogs).catch(() => {});
        notifyMailSyncUpdates(newLitLogs);
      }
      if (litUpdated > 0) {
        window.dispatchEvent(new Event('clientify_db_change'));
      }
    }
  }

  const rawQueueItems: GstMailQueueItem[] = [];
  const rawNoticeMsgsToPersist: RawGmailMessage[] = [];
  for (const mail of allMsgsDesc) {
    const parsed = parseGstEmailMessage(mail);
    if (
      parsed.emailType !== 'NOTICE_ISSUED' &&
      parsed.emailType !== 'REPLY_FILED' &&
      parsed.emailType !== 'ORDER_PASSED'
    ) {
      continue;
    }

    const matchedClient = matchClientForGstEmail(parsed, clients);
    const recommendation = recommendLitigationAction(parsed, matchedClient, workingLitigation, mail.subject);
    const isProcessed = processedIds.has(mail.id);

    if (!isProcessed) {
      rawNoticeMsgsToPersist.push(mail);
    }

    rawQueueItems.push({
      mail,
      parsed,
      matchedClient,
      recommendation,
      isProcessed,
    });
  }

  // Persist unacted Notice/Order mails so lookback expiry never removes notices before the user acts
  if (!options?.skipCloudMerge && rawNoticeMsgsToPersist.length > 0) {
    const existingPersistIds = new Set(cloudMsgs.map(m => m?.id).filter(Boolean));
    const newlyDiscoveredNotices = rawNoticeMsgsToPersist.filter(m => !existingPersistIds.has(m.id));
    if (newlyDiscoveredNotices.length > 0) {
      const mergedQueueMsgs = [...newlyDiscoveredNotices, ...cloudMsgs]
        .filter(q => q && q.id && !processedIds.has(q.id))
        .slice(0, 1000);
      api.saveAppData(CLOUD_MAIL_QUEUE_KEY, mergedQueueMsgs).catch(() => {});
    }
  }

  return {
    queueItems: dedupeNoticeQueueItems(rawQueueItems),
    returnsUpdated,
    challansLogged,
    regUpdated,
    gstr10Created,
    litUpdated,
    recentLogs,
  };
}
