import crypto from 'crypto';
import { ObjectId } from 'mongodb';
import { getCollection } from '../db/mongo.js';
import {
  buildGstMailSemanticKey,
  buildGstr10CancellationWorkTask,
  buildLitigationEmailMergedRecord,
  buildReturnLogSemanticKey,
  cleanDailyReturnFiledLogs,
  dedupeReturnChallanLogList,
  getQuarterMetaForMonth,
  GST_FY_QUARTERS,
  parseGstEmailMessage,
  parseLitigationDocumentText,
  resolveGstClientSchemeForPeriod,
  resolveGstRegistrationSyncUpsert,
  resolveLitigationEmailSyncPlan,
  resolveTargetChallanPeriodForClient,
} from '../../../shared/gstPortalParser.js';
import { extractPdfTextWithLayout } from './gst.controller.js';

export const VAULT_SETTINGS_KEY = 'clientify_google_vault_settings_v1';
export const PROCESSED_MAIL_IDS_KEY = 'clientify_processed_gst_mail_ids_v1';
export const CHALLAN_RETURN_LOG_KEY = 'clientify_gst_challan_return_mail_log_v1';
export const CLOUD_MAIL_QUEUE_KEY = 'clientify_cloud_mail_queue_v1';

const RETURN_STATUS_CODES = {
  PENDING: 0,
  CHALLAN_PAID: 1,
  FILED: 2,
};

function getReturnStatusLabel(val) {
  if (val === 'Filed' || val === true || val === RETURN_STATUS_CODES.FILED) return 'Filed';
  if (val === 'Challan Paid' || val === RETURN_STATUS_CODES.CHALLAN_PAID) return 'Challan Paid';
  return 'Pending';
}

function buildUserMatches(userId) {
  const matches = [];
  if (!userId) return matches;
  matches.push(userId);
  const str = userId.toString();
  if (!matches.includes(str)) matches.push(str);
  if (ObjectId.isValid(str)) {
    try {
      matches.push(new ObjectId(str));
    } catch {
      // ignore invalid ObjectId cast
    }
  }
  return matches;
}

function tokensEqualConstantTime(a, b) {
  const s1 = String(a || '').trim();
  const s2 = String(b || '').trim();
  if (!s1 || !s2 || s1.length !== s2.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(s1, 'utf8'), Buffer.from(s2, 'utf8'));
  } catch {
    return false;
  }
}

async function getAppDataVal(itemsColl, userMatches, key, fallback) {
  const doc = await itemsColl.findOne({
    name: `app_data_${key}`,
    createdBy: { $in: userMatches },
  });
  return doc && doc.data !== undefined ? doc.data : fallback;
}

async function saveAppDataVal(itemsColl, userMatches, creatorId, creatorName, key, data) {
  const existing = await itemsColl.findOne({
    name: `app_data_${key}`,
    createdBy: { $in: userMatches },
  });
  const now = new Date();
  if (existing) {
    await itemsColl.findOneAndUpdate(
      { _id: existing._id },
      { $set: { data, updatedAt: now } },
      { returnDocument: 'after' }
    );
  } else {
    await itemsColl.insertOne({
      name: `app_data_${key}`,
      data,
      createdBy: creatorId,
      creatorName: creatorName || 'cloud-watcher',
      createdAt: now,
      updatedAt: now,
    });
  }
}

async function patchAppDataVal(itemsColl, userMatches, creatorId, creatorName, key, updates) {
  if (!updates || Object.keys(updates).length === 0) return;
  const existing = await itemsColl.findOne({
    name: `app_data_${key}`,
    createdBy: { $in: userMatches },
  });
  const now = new Date();
  if (existing) {
    await itemsColl.findOneAndUpdate(
      { _id: existing._id },
      { $set: { ...updates, updatedAt: now } },
      { returnDocument: 'after' }
    );
  } else {
    await itemsColl.findOneAndUpdate(
      { name: `app_data_${key}`, createdBy: creatorId },
      {
        $set: { ...updates, updatedAt: now },
        $setOnInsert: {
          name: `app_data_${key}`,
          createdBy: creatorId,
          creatorName: creatorName || 'cloud-watcher',
          createdAt: now,
        },
      },
      { returnDocument: 'after', upsert: true }
    );
  }
}

function matchClientRecord(parsed, clients) {
  if (parsed?.gstin) {
    const exact = clients.find(
      (c) => String(c.gstProfile?.gstin || '').trim().toUpperCase() === parsed.gstin
    );
    if (exact) return exact;
  }
  if (parsed?.tradeName) {
    const q = parsed.tradeName.trim().toLowerCase();
    const byName = clients.find(
      (c) =>
        String(c.tradeName || '').trim().toLowerCase() === q ||
        String(c.legalName || '').trim().toLowerCase() === q
    );
    if (byName) return byName;
  }
  return null;
}

/**
 * Processes Gmail messages pushed either by a 24x7 Google Apps Script trigger
 * or automated backend watcher for a single tenant:
 * - Auto-updates Return & Challan statuses directly in MongoDB (`RETURN_FILED` / `CHALLAN_PAID`)
 * - Queues Notice / Reply / Order emails into `clientify_cloud_mail_queue_v1` for manual confirmation
 */
export async function processWebhookMessagesForTenant({
  itemsColl,
  userMatches,
  creatorId,
  creatorName,
  messages = [],
  io = null,
  regColl = null,
  workColl = null,
  litColl = null,
}) {
  const inputMsgs = Array.isArray(messages) ? messages.filter((m) => m && m.id) : [];
  if (inputMsgs.length === 0) {
    return {
      ok: true,
      receivedCount: 0,
      returnsUpdated: 0,
      challansLogged: 0,
      regUpdated: 0,
      gstr10Created: 0,
      litUpdated: 0,
      queuedLitigationMails: 0,
      alreadyProcessedSkipped: 0,
      syncedAt: new Date().toISOString(),
    };
  }

  const rawClientItems = await itemsColl
    .find({
      name: 'client',
      createdBy: { $in: userMatches },
    })
    .toArray();
  const clients = rawClientItems.map((it) => ({
    ...(it.data || {}),
    id: String(it.data?.id || it._id || ''),
  }));

  const [
    processedRaw,
    monthlyExisting,
    quarterlyExisting,
    compExisting,
    gstr4Existing,
    gstr9Existing,
    existingLogRaw,
    existingQueueRaw,
    vaultSettingsVal,
  ] = await Promise.all([
    getAppDataVal(itemsColl, userMatches, PROCESSED_MAIL_IDS_KEY, []),
    getAppDataVal(itemsColl, userMatches, 'clientify_monthly_filing_v3', {}),
    getAppDataVal(itemsColl, userMatches, 'clientify_quarterly_filing_v3', {}),
    getAppDataVal(itemsColl, userMatches, 'clientify_composition_filing_v3', {}),
    getAppDataVal(itemsColl, userMatches, 'clientify_gstr4_filing_v1', {}),
    getAppDataVal(itemsColl, userMatches, 'clientify_gstr9_filing_data_v2', {}),
    getAppDataVal(itemsColl, userMatches, CHALLAN_RETURN_LOG_KEY, []),
    getAppDataVal(itemsColl, userMatches, CLOUD_MAIL_QUEUE_KEY, []),
    getAppDataVal(itemsColl, userMatches, VAULT_SETTINGS_KEY, {}),
  ]);

  const processedSet = new Set(Array.isArray(processedRaw) ? processedRaw : []);
  const prevLog = cleanDailyReturnFiledLogs(Array.isArray(existingLogRaw) ? existingLogRaw : [], Date.now(), {
    monthlyExisting,
    quarterlyExisting,
    compExisting,
  });
  const loggedMailIds = new Set(prevLog.map((x) => x?.mailId).filter(Boolean));
  const loggedSemanticKeys = new Set(prevLog.map((x) => buildReturnLogSemanticKey(x)));
  const prevQueueRaw = Array.isArray(existingQueueRaw) ? existingQueueRaw : [];
  const queueIdxBySemKey = new Map();
  const prevQueue = [];
  for (const pq of prevQueueRaw) {
    if (!pq || !pq.id) continue;
    const sk = buildGstMailSemanticKey(pq, parseGstEmailMessage(pq));
    if (!queueIdxBySemKey.has(sk)) {
      queueIdxBySemKey.set(sk, prevQueue.length);
      prevQueue.push(pq);
    }
  }
  const queuedMailIds = new Set(prevQueue.map((x) => x?.id).filter(Boolean));

  const monthlyPatch = {};
  const quarterlyPatch = {};
  const compPatch = {};
  const gstr4Patch = {};
  const gstr9Patch = {};

  let needMonthly = false;
  let needQuarterly = false;
  let needComp = false;
  let needGstr4 = false;
  let needGstr9 = false;

  let returnsUpdated = 0;
  let challansLogged = 0;
  let regUpdated = 0;
  let gstr10Created = 0;
  let litUpdated = 0;
  let alreadyProcessedSkipped = 0;
  const appliedMailIds = [];
  const newLogEntries = [];
  const newQueueEntries = [];
  let cachedRegColl = regColl;
  let cachedWorkColl = workColl;
  let cachedLitColl = litColl;
  let loadedRegs = null;
  let loadedWorks = null;
  let loadedLit = null;
  const updatedClientIds = new Set();

  const sortedInputMsgs = [...inputMsgs].sort(
    (a, b) => Number(a?.internalDate || 0) - Number(b?.internalDate || 0)
  );

  for (const mail of sortedInputMsgs) {
    const mailId = String(mail.id || '').trim();
    if (!mailId) continue;

    if (processedSet.has(mailId)) {
      alreadyProcessedSkipped++;
      continue;
    }

    const parsed = parseGstEmailMessage(mail);

    if (parsed.emailType === 'GST_REG_EVENT' || (parsed.emailType === 'NOTICE_ISSUED' && parsed.registrationData?.eventType === 'CANCELLATION_NOTICE')) {
      const reg = parsed.registrationData;
      const isCancelNoticeOnly = parsed.emailType === 'NOTICE_ISSUED' && reg?.eventType === 'CANCELLATION_NOTICE';
      const matchedCli = matchClientRecord(parsed, clients);
      const regEntityName =
        matchedCli?.tradeName ||
        matchedCli?.legalName ||
        reg?.tradeName ||
        reg?.gstin ||
        (reg?.trn ? `TRN ${reg.trn}` : 'GST Applicant');

      const preRegSemKey = buildReturnLogSemanticKey({
        emailType: 'GST_REG_EVENT',
        gstin: reg?.gstin || parsed.gstin || matchedCli?.gstProfile?.gstin || '',
        trn: reg?.trn,
        arn: reg?.arn || parsed.arn,
        regEventType: reg?.eventType,
        eventDate: reg?.eventDate || parsed.eventDate,
        subject: mail.subject,
      });

      if (!loggedMailIds.has(mailId) && (!preRegSemKey || !loggedSemanticKeys.has(preRegSemKey))) {
        let labelType = 'Registration';
        let moduleDesc = 'GST Registration';
        let targetMod = 'registration';

        if (isCancelNoticeOnly) {
          labelType = `Cancel Notice (${reg.formType || 'REG-17'})`;
          moduleDesc = 'Litigation Alert (Cancellation SCN)';
          targetMod = 'litigation';
        } else if (reg) {
          if (!cachedRegColl) {
            try { cachedRegColl = getCollection('gst_registrations'); } catch { cachedRegColl = null; }
          }
          if (loadedRegs === null) {
            loadedRegs = cachedRegColl
              ? await cachedRegColl.find({ createdBy: { $in: userMatches } }).toArray().catch(() => [])
              : [];
          }
          const upsert = resolveGstRegistrationSyncUpsert(loadedRegs, reg, {
            mailId,
            internalDate: mail.internalDate,
            clientId: matchedCli?.id,
            clientName: regEntityName,
            mobile: matchedCli?.mobile,
          });
          if (upsert.action !== 'noop' && upsert.payload) {
            regUpdated++;
            const nowDt = new Date();
            if (upsert.action === 'update' && upsert.payload.id) {
              const idMatches = [upsert.payload.id];
              if (ObjectId.isValid(upsert.payload.id)) {
                try { idMatches.push(new ObjectId(upsert.payload.id)); } catch {}
              }
              const updBody = { ...upsert.payload, updatedAt: nowDt };
              delete updBody._id;
              delete updBody.id;
              if (cachedRegColl) {
                await cachedRegColl.findOneAndUpdate(
                  { _id: { $in: idMatches }, createdBy: { $in: userMatches } },
                  { $set: updBody },
                  { returnDocument: 'after' }
                ).catch(() => {});
              }
              loadedRegs = loadedRegs.map((r) => (String(r._id || r.id) === String(upsert.payload.id) ? { ...upsert.payload } : r));
            } else {
              const insBody = {
                ...upsert.payload,
                createdBy: creatorId,
                creatorName: creatorName || 'cloud-watcher',
                createdAt: nowDt,
                updatedAt: nowDt,
              };
              delete insBody._id;
              delete insBody.id;
              let newId = `reg_${Date.now()}_${regUpdated}`;
              if (cachedRegColl) {
                const res = await cachedRegColl.insertOne(insBody).catch(() => null);
                if (res?.insertedId) newId = res.insertedId;
              }
              loadedRegs = [{ ...insBody, _id: newId, id: newId }, ...loadedRegs];
            }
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

            if (matchedCli && isOrder && !updatedClientIds.has(matchedCli.id)) {
              const cancelDt = reg.cancellationDate || reg.eventDate || matchedCli.gstProfile?.cancelDate || '';
              if (matchedCli.gstProfile?.gstStatus !== 'Cancelled' || (!matchedCli.gstProfile?.cancelDate && cancelDt)) {
                updatedClientIds.add(matchedCli.id);
                const cidMatches = [matchedCli.id];
                if (ObjectId.isValid(matchedCli.id)) {
                  try { cidMatches.push(new ObjectId(matchedCli.id)); } catch {}
                }
                await itemsColl.findOneAndUpdate(
                  { name: 'client', createdBy: { $in: userMatches }, $or: [{ _id: { $in: cidMatches } }, { 'data.id': matchedCli.id }] },
                  {
                    $set: {
                      'data.gstProfile.gstStatus': 'Cancelled',
                      ...(cancelDt ? { 'data.gstProfile.cancelDate': cancelDt } : {}),
                      updatedAt: new Date(),
                    },
                  },
                  { returnDocument: 'after' }
                ).catch(() => {});
              }
            }

            if (!cachedWorkColl) {
              try { cachedWorkColl = getCollection('misc_work'); } catch { cachedWorkColl = null; }
            }
            if (loadedWorks === null) {
              loadedWorks = cachedWorkColl
                ? await cachedWorkColl.find({ createdBy: { $in: userMatches } }).toArray().catch(() => [])
                : [];
            }
            const gstr10Task = buildGstr10CancellationWorkTask(loadedWorks, {
              client: matchedCli,
              regData: reg,
              mailMeta: { mailId, internalDate: mail.internalDate, clientName: regEntityName },
            });
            if (gstr10Task.action !== 'noop' && gstr10Task.payload) {
              gstr10Created++;
              const nowDt = new Date();
              if (gstr10Task.action === 'update' && gstr10Task.payload.id) {
                const widMatches = [gstr10Task.payload.id];
                if (ObjectId.isValid(gstr10Task.payload.id)) {
                  try { widMatches.push(new ObjectId(gstr10Task.payload.id)); } catch {}
                }
                const updW = { ...gstr10Task.payload, updatedAt: nowDt };
                delete updW._id;
                delete updW.id;
                if (cachedWorkColl) {
                  await cachedWorkColl.findOneAndUpdate(
                    { _id: { $in: widMatches }, createdBy: { $in: userMatches } },
                    { $set: updW },
                    { returnDocument: 'after' }
                  ).catch(() => {});
                }
                loadedWorks = loadedWorks.map((w) => (String(w._id || w.id) === String(gstr10Task.payload.id) ? { ...gstr10Task.payload } : w));
              } else {
                const insW = {
                  ...gstr10Task.payload,
                  createdBy: creatorId,
                  creatorName: creatorName || 'cloud-watcher',
                  createdAt: nowDt,
                  updatedAt: nowDt,
                };
                delete insW._id;
                delete insW.id;
                let newWId = `work_${Date.now()}_${gstr10Created}`;
                if (cachedWorkColl) {
                  const resW = await cachedWorkColl.insertOne(insW).catch(() => null);
                  if (resW?.insertedId) newWId = resW.insertedId;
                }
                loadedWorks = [{ ...insW, _id: newWId, id: newWId }, ...loadedWorks];
              }
            }
            moduleDesc = `Work Log & Reminder: GSTR-10 Due ${gstr10Task.dueDate || '3m'}`;
          }
        }

        const regLogRow = {
          id: `${mailId}_${Date.now()}`,
          mailId,
          emailType: 'GST_REG_EVENT',
          gstin: reg?.gstin || parsed.gstin || matchedCli?.gstProfile?.gstin || '',
          ...(matchedCli?.id ? { clientId: matchedCli.id } : {}),
          clientName: regEntityName,
          returnType: labelType,
          regEventType: reg?.eventType || '',
          ...(reg?.trn ? { trn: reg.trn } : {}),
          periodLabel: reg?.dueDate
            ? `Due ${reg.dueDate}`
            : reg?.gstr10DueDate
              ? `GSTR-10 Due ${reg.gstr10DueDate}`
              : reg?.eventDate || parsed.eventDate || '',
          targetModule: targetMod,
          ...(reg?.arn || parsed.arn ? { arn: reg?.arn || parsed.arn } : {}),
          ...(reg?.eventDate || parsed.eventDate ? { eventDate: reg?.eventDate || parsed.eventDate } : {}),
          ...(mail.dateHeader ? { mailDate: String(mail.dateHeader) } : {}),
          ...(Number.isFinite(Number(mail.internalDate)) && Number(mail.internalDate) > 0
            ? { internalDate: Number(mail.internalDate) }
            : {}),
          subject: String(mail.subject || ''),
          gmailUrl: String(mail.gmailUrl || `https://mail.google.com/mail/u/0/#all/${mailId}`),
          appliedToModule: moduleDesc,
          syncedAt: new Date().toISOString(),
        };
        const sk = buildReturnLogSemanticKey(regLogRow);
        if (!loggedSemanticKeys.has(sk)) {
          loggedMailIds.add(mailId);
          loggedSemanticKeys.add(sk);
          newLogEntries.push(regLogRow);
        }
      }

      if (!isCancelNoticeOnly) {
        appliedMailIds.push(mailId);
        continue;
      }
    }

    if (parsed.emailType === 'RETURN_FILED' || parsed.emailType === 'CHALLAN_PAID') {
      if (loggedMailIds.has(mailId)) {
        alreadyProcessedSkipped++;
        continue;
      }
      const client = matchClientRecord(parsed, clients);
      if (!client || !client.id) continue;

      const preLogSemKey = buildReturnLogSemanticKey({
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
      if (preLogSemKey && loggedSemanticKeys.has(preLogSemKey)) {
        appliedMailIds.push(mailId);
        loggedMailIds.add(mailId);
        alreadyProcessedSkipped++;
        continue;
      }

      const fy = parsed.fy;
      const clientId = client.id;
      const clientName = client.tradeName || client.legalName || 'GST Taxpayer';
      const refNote = parsed.arn
        ? `Mail ARN ${parsed.arn}`
        : parsed.cpin
          ? `Challan CPIN ${parsed.cpin}`
          : '24x7 Gmail Watcher';
      let appliedToModule = '';
      let resolvedFy = parsed.fy || '';
      let resolvedPeriodLabel = parsed.monthName || parsed.quarterLabel || parsed.fy || '';
      let resolvedTargetModule = '';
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
          gstr4Existing[fy] = gstr4Existing[fy] || {};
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
          gstr9Existing[fy] = gstr9Existing[fy] || {};
          gstr9Existing[fy][clientId] = nextEntry;
          needGstr9 = true;
          returnsUpdated++;
          appliedToModule = `${rt} (${fy})`;
          resolvedTargetModule = 'annual';
          resolvedPeriodKey = fy;
        } else if (rt === 'CMP-08') {
          const qLabel = parsed.quarterLabel || (parsed.monthName ? getQuarterMetaForMonth(parsed.monthName)?.quarterLabel : GST_FY_QUARTERS[3]);
          if (qLabel) {
            const pKey = `${fy}_${qLabel}`;
            compPatch[`data.${pKey}.${clientId}.cmp08`] = 'Filed';
            compPatch[`data.${pKey}.${clientId}.remark`] =
              compExisting?.[pKey]?.[clientId]?.remark || refNote;
            compExisting[pKey] = compExisting[pKey] || {};
            compExisting[pKey][clientId] = {
              ...(compExisting[pKey][clientId] || {}),
              cmp08: 'Filed',
            };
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
            const scheme = resolveGstClientSchemeForPeriod(client, fy, initialMonth);
            const isQuarterly = scheme.regType === 'Regular' && scheme.filingFreq === 'Quarterly';
            const qMeta = isQuarterly ? getQuarterMetaForMonth(parsed.quarterLabel || initialMonth) : null;
            const targetMonth =
              isQuarterly && rt === 'GSTR-3B' && qMeta
                ? qMeta.r3bMonth
                : initialMonth;
            const pKey = `${fy}_${targetMonth}`;
            const store = isQuarterly ? quarterlyExisting : monthlyExisting;
            const patch = isQuarterly ? quarterlyPatch : monthlyPatch;
            const cur = store?.[pKey]?.[clientId] || { r1: false, r3b: 'Pending' };

            store[pKey] = store[pKey] || {};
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
            compExisting[resolved.pKey] = compExisting[resolved.pKey] || {};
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
            quarterlyExisting[resolved.pKey] = quarterlyExisting[resolved.pKey] || {};
            quarterlyExisting[resolved.pKey][clientId] = { ...cur, r3b: 'Challan Paid' };
            needQuarterly = true;
            appliedToModule = resolved.appliedToModule;
            resolvedTargetModule = 'quarterly';
          } else if (resolved.mode === 'monthly' && resolved.pKey) {
            const cur = monthlyExisting?.[resolved.pKey]?.[clientId] || { r1: false, r3b: 'Pending' };
            monthlyPatch[`data.${resolved.pKey}.${clientId}.r3b`] = 'Challan Paid';
            if (cur.r1 === undefined) monthlyPatch[`data.${resolved.pKey}.${clientId}.r1`] = false;
            if (!cur.remark) monthlyPatch[`data.${resolved.pKey}.${clientId}.remark`] = refNote;
            monthlyExisting[resolved.pKey] = monthlyExisting[resolved.pKey] || {};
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
        const logRow = {
          id: `${mailId}_${Date.now()}`,
          mailId,
          emailType: parsed.emailType,
          gstin: parsed.gstin || client.gstProfile?.gstin || '',
          clientId,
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
          ...(mail.dateHeader ? { mailDate: String(mail.dateHeader) } : {}),
          ...(Number.isFinite(Number(mail.internalDate)) && Number(mail.internalDate) > 0
            ? { internalDate: Number(mail.internalDate) }
            : {}),
          subject: String(mail.subject || ''),
          gmailUrl: String(mail.gmailUrl || `https://mail.google.com/mail/u/0/#all/${mailId}`),
          appliedToModule,
          syncedAt: new Date().toISOString(),
        };
        appliedMailIds.push(mailId);
        loggedMailIds.add(mailId);
        const semKey = buildReturnLogSemanticKey(logRow);
        if (!loggedSemanticKeys.has(semKey)) {
          loggedSemanticKeys.add(semKey);
          newLogEntries.push(logRow);
        } else {
          alreadyProcessedSkipped++;
        }
      }
      continue;
    }

    if (
      parsed.emailType === 'NOTICE_ISSUED' ||
      parsed.emailType === 'REPLY_FILED' ||
      parsed.emailType === 'ORDER_PASSED'
    ) {
      const stage = parsed.litigationStage || parsed.litigationData?.litigationStage || 'NEW_NOTICE';
      const isAutoUpdateStage = ['REPLY_FILED', 'ORDER_PASSED', 'APPEAL_FILED', 'APPEAL_ADMITTED', 'HEARING_NOTICE'].includes(stage);
      const matchedLitCli = matchClientRecord(parsed, clients);

      // Fresh NEW_NOTICE emails are never auto-removed without user review/action in Notice Mail Inbox
      if (matchedLitCli && isAutoUpdateStage) {
        let litParsed = { ...(parsed.litigationData || {}) };
        const incomingAtts = Array.isArray(mail.attachments) ? mail.attachments : [];
        const pdfAtt =
          incomingAtts.find((a) => String(a?.filename || '').toLowerCase().endsWith('.pdf') || String(a?.mimeType || '').includes('pdf')) ||
          incomingAtts.find((a) => /\.(jpg|jpeg|png)$/i.test(String(a?.filename || '')));
        let activeDocData = '';
        let activeDocName = '';
        const cloudPatch = {};
        if (pdfAtt) {
          activeDocName = String(pdfAtt.filename || 'gst_document.pdf');
          if (pdfAtt.driveId || pdfAtt.driveUrl) {
            cloudPatch.activeDocDriveId = String(pdfAtt.driveId || '');
            cloudPatch.activeDocDriveUrl = String(pdfAtt.driveUrl || '');
            cloudPatch.activeDocGmailId = mailId;
            cloudPatch.activeDocGmailUrl = String(mail.gmailUrl || `https://mail.google.com/mail/u/0/#all/${mailId}`);
            cloudPatch.activeDocSavedAt = new Date().toISOString();
          }
          if (pdfAtt.base64DataUrl) {
            activeDocData = String(pdfAtt.base64DataUrl);
            if (activeDocName.toLowerCase().endsWith('.pdf')) {
              try {
                const rawB64 = activeDocData.includes('base64,') ? activeDocData.split('base64,')[1] : activeDocData;
                const buf = Buffer.from(rawB64, 'base64');
                if (buf.length > 0) {
                  const pdfTxt = await extractPdfTextWithLayout(buf);
                  const hintCat = litParsed.isAppealContext || ['APPEAL_FILED', 'APPEAL_ADMITTED'].includes(stage) ? 'Appeal' : 'Notice';
                  const fromPdf = parseLitigationDocumentText(pdfTxt, hintCat);
                  if (fromPdf && typeof fromPdf === 'object') {
                    for (const [k, v] of Object.entries(fromPdf)) {
                      if (v !== undefined && v !== '') litParsed[k] = v;
                    }
                  }
                }
              } catch {
                // Non-blocking: still attach PDF & sync metadata from email body
              }
            }
          }
        }

        if (!cachedLitColl) {
          try { cachedLitColl = getCollection('litigation'); } catch { cachedLitColl = null; }
        }
        if (loadedLit === null) {
          let docs = cachedLitColl
            ? await cachedLitColl.find({ createdBy: { $in: userMatches } }).toArray().catch(() => [])
            : [];
          if (docs.length === 0) {
            const legacy = await itemsColl.find({ name: 'litigation', createdBy: { $in: userMatches } }).toArray().catch(() => []);
            docs = legacy.map((it) => ({ ...(it.data || {}), id: String(it.data?.id || it._id || ''), _legacyItemId: it._id }));
          } else {
            docs = docs.map((d) => ({ ...d, id: String(d.id || d._id || '') }));
          }
          loadedLit = docs;
        }

        const plan = resolveLitigationEmailSyncPlan({
          parsed,
          litData: litParsed,
          mail,
          client: matchedLitCli,
          existingRecords: loadedLit,
        });
        const mergedLit = buildLitigationEmailMergedRecord({
          plan,
          parsed,
          litData: litParsed,
          mail,
          client: matchedLitCli,
          activeDocData,
          activeDocName,
          cloudPatch,
        });

        const existingId = mergedLit.id || mergedLit._id;
        const nowDt = new Date();
        let savedLitRecord = { ...mergedLit };
        if (existingId && !mergedLit._legacyItemId && cachedLitColl) {
          const litIdMatches = [existingId];
          if (ObjectId.isValid(existingId)) {
            try { litIdMatches.push(new ObjectId(existingId)); } catch {}
          }
          const updLit = { ...mergedLit, updatedAt: nowDt };
          delete updLit._id;
          delete updLit.id;
          await cachedLitColl.findOneAndUpdate(
            { _id: { $in: litIdMatches }, createdBy: { $in: userMatches } },
            { $set: updLit },
            { returnDocument: 'after' }
          ).catch(() => {});
          savedLitRecord = { ...updLit, id: String(existingId), _id: existingId };
          loadedLit = loadedLit.map((r) => (String(r.id || r._id) === String(existingId) ? savedLitRecord : r));
        } else {
          const insLit = {
            ...mergedLit,
            createdBy: creatorId,
            creatorName: creatorName || 'cloud-watcher',
            createdAt: nowDt,
            updatedAt: nowDt,
          };
          delete insLit._id;
          delete insLit.id;
          delete insLit._legacyItemId;
          let newLitId = `lit_${Date.now()}_${litUpdated + 1}`;
          if (cachedLitColl) {
            const resL = await cachedLitColl.insertOne(insLit).catch(() => null);
            if (resL?.insertedId) newLitId = resL.insertedId;
          }
          savedLitRecord = { ...insLit, _id: newLitId, id: String(newLitId) };
          loadedLit = [savedLitRecord, ...loadedLit];
        }

        litUpdated++;
        appliedMailIds.push(mailId);
        loggedMailIds.add(mailId);

        const stageLabelMap = {
          REPLY_FILED: 'Reply Filed',
          ORDER_PASSED: savedLitRecord.status === 'Drop' ? 'Order (Dropped)' : 'Order (Demand)',
          APPEAL_FILED: 'Appeal Filed (APL-01)',
          APPEAL_ADMITTED: 'Appeal Admitted (APL-02)',
          HEARING_NOTICE: savedLitRecord.category === 'Appeal' ? 'Appeal PH Hearing' : 'Notice PH Hearing',
          NEW_NOTICE: litParsed.formType || 'New Notice',
        };
        const litLogRow = {
          id: `${mailId}_${Date.now()}`,
          mailId,
          emailType: 'GST_LIT_EVENT',
          gstin: parsed.gstin || matchedLitCli.gstProfile?.gstin || '',
          clientId: matchedLitCli.id,
          clientName: matchedLitCli.tradeName || matchedLitCli.legalName || 'GST Taxpayer',
          returnType: stageLabelMap[stage] || 'Notice/Appeal Update',
          litStage: stage,
          referenceNo: savedLitRecord.referenceNo,
          arn: savedLitRecord.arn || parsed.arn,
          periodLabel: savedLitRecord.taxPeriod || parsed.fy || '',
          targetModule: savedLitRecord.category === 'Appeal' ? 'appeal' : 'litigation',
          ...(parsed.eventDate ? { eventDate: parsed.eventDate } : {}),
          ...(mail.dateHeader ? { mailDate: String(mail.dateHeader) } : {}),
          ...(Number.isFinite(Number(mail.internalDate)) && Number(mail.internalDate) > 0
            ? { internalDate: Number(mail.internalDate) }
            : {}),
          subject: String(mail.subject || ''),
          gmailUrl: String(mail.gmailUrl || `https://mail.google.com/mail/u/0/#all/${mailId}`),
          appliedToModule: `${savedLitRecord.category} -> ${savedLitRecord.status}${savedLitRecord.hearingDate && stage === 'HEARING_NOTICE' ? ` (PH ${savedLitRecord.hearingDate})` : ''}`,
          syncedAt: new Date().toISOString(),
        };
        const skLit = buildReturnLogSemanticKey(litLogRow);
        if (!loggedSemanticKeys.has(skLit)) {
          loggedSemanticKeys.add(skLit);
          newLogEntries.push(litLogRow);
        }
        continue;
      }

      const mailSemKey = buildGstMailSemanticKey(mail, parsed);
      const existingSemIdx = queueIdxBySemKey.get(mailSemKey);
      if (queuedMailIds.has(mailId) || existingSemIdx !== undefined) {
        const incomingAtts = Array.isArray(mail.attachments) ? mail.attachments : [];
        if (existingSemIdx !== undefined && existingSemIdx < 0) {
          const newIdx = -1 - existingSemIdx;
          if (newIdx >= 0 && newIdx < newQueueEntries.length && incomingAtts.some((a) => a?.driveUrl) && !(newQueueEntries[newIdx]?.attachments || []).some((a) => a?.driveUrl)) {
            newQueueEntries[newIdx] = {
              ...newQueueEntries[newIdx],
              attachments: incomingAtts,
            };
          }
        } else {
          const existingIdx = existingSemIdx !== undefined ? existingSemIdx : prevQueue.findIndex((q) => q?.id === mailId);
          if (existingIdx >= 0 && incomingAtts.some((a) => a?.driveUrl) && !(prevQueue[existingIdx]?.attachments || []).some((a) => a?.driveUrl)) {
            prevQueue[existingIdx] = {
              ...prevQueue[existingIdx],
              attachments: incomingAtts,
            };
          }
        }
        if (!queuedMailIds.has(mailId)) {
          appliedMailIds.push(mailId);
        }
        alreadyProcessedSkipped++;
        continue;
      }
      queuedMailIds.add(mailId);
      const entryObj = {
        id: mailId,
        threadId: String(mail.threadId || mailId),
        internalDate: Number(mail.internalDate || Date.now()),
        subject: String(mail.subject || ''),
        from: String(mail.from || ''),
        to: String(mail.to || ''),
        dateHeader: String(mail.dateHeader || ''),
        snippet: String(mail.snippet || ''),
        bodyText: String(mail.bodyText || '').slice(0, 12000),
        bodyHtml: String(mail.bodyHtml || '').slice(0, 12000),
        attachments: (Array.isArray(mail.attachments) ? mail.attachments : []).map((a) => ({
          attachmentId: String(a.attachmentId || ''),
          filename: String(a.filename || 'document.pdf'),
          mimeType: String(a.mimeType || 'application/pdf'),
          size: Number(a.size || 0),
          ...(a.driveId ? { driveId: String(a.driveId) } : {}),
          ...(a.driveUrl ? { driveUrl: String(a.driveUrl) } : {}),
          ...(a.base64DataUrl && String(a.base64DataUrl).length <= 2_500_000
            ? { base64DataUrl: String(a.base64DataUrl) }
            : {}),
        })),
        gmailUrl: String(mail.gmailUrl || `https://mail.google.com/mail/u/0/#all/${mailId}`),
        queuedAt: new Date().toISOString(),
        source: 'cloud_webhook',
      };
      queueIdxBySemKey.set(mailSemKey, -1 - newQueueEntries.length);
      newQueueEntries.push(entryObj);
    }
  }

  const ops = [];
  if (needMonthly) ops.push(patchAppDataVal(itemsColl, userMatches, creatorId, creatorName, 'clientify_monthly_filing_v3', monthlyPatch));
  if (needQuarterly) ops.push(patchAppDataVal(itemsColl, userMatches, creatorId, creatorName, 'clientify_quarterly_filing_v3', quarterlyPatch));
  if (needComp) ops.push(patchAppDataVal(itemsColl, userMatches, creatorId, creatorName, 'clientify_composition_filing_v3', compPatch));
  if (needGstr4) ops.push(patchAppDataVal(itemsColl, userMatches, creatorId, creatorName, 'clientify_gstr4_filing_v1', gstr4Patch));
  if (needGstr9) ops.push(patchAppDataVal(itemsColl, userMatches, creatorId, creatorName, 'clientify_gstr9_filing_data_v2', gstr9Patch));

  const combinedLog = cleanDailyReturnFiledLogs([...newLogEntries, ...prevLog], Date.now(), {
    monthlyExisting,
    quarterlyExisting,
    compExisting,
  }).slice(0, 500);
  if (newLogEntries.length > 0 || combinedLog.length !== (Array.isArray(existingLogRaw) ? existingLogRaw.length : 0)) {
    ops.push(saveAppDataVal(itemsColl, userMatches, creatorId, creatorName, CHALLAN_RETURN_LOG_KEY, combinedLog));
  }

  if (appliedMailIds.length > 0) {
    appliedMailIds.forEach((id) => processedSet.add(id));
    const nextProcessed = Array.from(processedSet).slice(-2000);
    ops.push(saveAppDataVal(itemsColl, userMatches, creatorId, creatorName, PROCESSED_MAIL_IDS_KEY, nextProcessed));
  }

  if (newQueueEntries.length > 0 || prevQueue.length > 0) {
    const combinedQueue = [...newQueueEntries, ...prevQueue]
      .filter((q) => q && q.id && !processedSet.has(q.id))
      .slice(0, 1000);
    if (newQueueEntries.length > 0 || combinedQueue.length !== prevQueue.length) {
      ops.push(saveAppDataVal(itemsColl, userMatches, creatorId, creatorName, CLOUD_MAIL_QUEUE_KEY, combinedQueue));
    }
  }

  const syncedAt = new Date().toISOString();
  const summaryStr = `${returnsUpdated} Return(s), ${challansLogged} Challan(s), ${litUpdated} Notice/Appeal Update(s), ${regUpdated} Reg Update(s), ${gstr10Created} GSTR-10 Task(s), ${newQueueEntries.length} Notice/Order mail(s) queued`;
  ops.push(
    patchAppDataVal(itemsColl, userMatches, creatorId, creatorName, VAULT_SETTINGS_KEY, {
      'data.lastWebhookSyncAt': syncedAt,
      'data.lastWebhookSummary': summaryStr,
    })
  );

  await Promise.all(ops);

  if (io && (returnsUpdated > 0 || challansLogged > 0 || litUpdated > 0 || regUpdated > 0 || gstr10Created > 0 || newQueueEntries.length > 0)) {
    const room = `user_${creatorId.toString()}`;
    io.to(room).emit('db_item_change', {
      type: 'update',
      category: 'gst_mail_webhook',
      summary: summaryStr,
      entries: newLogEntries.map((e) => ({
        mailId: e.mailId,
        emailType: e.emailType,
        clientName: e.clientName,
        gstin: e.gstin,
        fy: e.fy,
        periodLabel: e.periodLabel,
        targetModule: e.targetModule,
        appliedToModule: e.appliedToModule,
      })),
      queuedCount: newQueueEntries.length,
      timestamp: new Date(),
    });
  }

  return {
    ok: true,
    receivedCount: inputMsgs.length,
    returnsUpdated,
    challansLogged,
    regUpdated,
    gstr10Created,
    litUpdated,
    queuedLitigationMails: newQueueEntries.length,
    alreadyProcessedSkipped,
    syncedAt,
    summary: summaryStr,
  };
}

export async function handleGstMailWebhook(req, res) {
  try {
    const token = String(
      req.headers['x-clientify-webhook-token'] || req.body?.webhookToken || ''
    ).trim();
    if (!token || token.length < 24) {
      return res.status(401).json({ error: 'Missing or invalid webhook token.' });
    }

    const itemsColl = getCollection('items');
    const vaultDocs = await itemsColl.find({ name: `app_data_${VAULT_SETTINGS_KEY}` }).toArray();
    const matchedVault = vaultDocs.find((doc) =>
      tokensEqualConstantTime(doc?.data?.mailWebhookToken, token)
    );

    if (!matchedVault) {
      return res.status(401).json({ error: 'Unauthorized webhook token.' });
    }

    const creatorId = matchedVault.createdBy;
    const creatorName = matchedVault.creatorName || 'cloud-watcher';
    const userMatches = buildUserMatches(creatorId);
    const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const io = req.app.get('io');

    const result = await processWebhookMessagesForTenant({
      itemsColl,
      userMatches,
      creatorId,
      creatorName,
      messages,
      io,
    });

    return res.status(200).json(result);
  } catch (err) {
    console.error('GST Mail Webhook Error:', err);
    return res.status(500).json({ error: err?.message || 'Failed to process Gmail webhook payload.' });
  }
}

export function buildGoogleAppsScriptSource({
  webhookUrl,
  webhookToken,
  senderFilter = 'gst.gov.in, cbic-gst.gov.in',
  noticeFolderName = 'Clientify GST Notices & Orders',
  certFolderName = 'Clientify GST Certificates',
  driveShareEmail = '',
  sendShareNotificationEmail = false,
}) {
  const cleanSenders = String(senderFilter || 'gst.gov.in, cbic-gst.gov.in')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const senderExpr = cleanSenders.length > 0 ? `(${cleanSenders.map((s) => `from:${s}`).join(' OR ')})` : '';
  const gstNoiseExclusions =
    '-"One Time Password" -"OTP for" -"EVC signature" -"bank account validation" -from:incometax.gov.in -from:efilingmail.incometax.gov.in -from:cpc.incometax.gov.in -from:tdscpc.gov.in -from:traces.gov.in -"ITR-V" -"Income Tax Return" -"143(1)"';
  const query = `newer_than:3d (${[
    senderExpr,
    'subject:(GSTR OR DRC OR ASMT OR APL OR SCN OR ARN OR TRN OR "Temporary Reference Number" OR REG OR "Registration" OR "Clarification" OR "Cancellation" OR "Hearing" OR "Admitted" OR "Reply" OR "Notice" OR "Order" OR "Challan" OR "Return" OR "GSTIN" OR "PMT" OR "REG-06" OR "Intimation" OR "Acknowledgment" OR "Acknowledgement")',
  ]
    .filter(Boolean)
    .join(' OR ')}) ${gstNoiseExclusions}`;

  return `// =========================================================================
// Clientify 24x7 Gmail Watcher (Runs Every 10 Minutes in Google Cloud)
// Paste at https://script.google.com -> Run installEvery10MinTrigger() ONCE!
// =========================================================================

const CLIENTIFY_WEBHOOK_URL = ${JSON.stringify(webhookUrl)};
const CLIENTIFY_WEBHOOK_TOKEN = ${JSON.stringify(webhookToken)};
const CERT_DRIVE_FOLDER = ${JSON.stringify(certFolderName || 'Clientify GST Certificates')};
const NOTICE_DRIVE_FOLDER = ${JSON.stringify(noticeFolderName || 'Clientify GST Notices & Orders')};
const SHARE_DRIVE_WITH_EMAIL = ${JSON.stringify(String(driveShareEmail || '').trim())};
const SEND_DRIVE_SHARE_EMAIL = ${JSON.stringify(Boolean(sendShareNotificationEmail))};
const GMAIL_QUERY = ${JSON.stringify(query)};

function shareFolderSafelyOnce_(folder, props) {
  if (!SHARE_DRIVE_WITH_EMAIL) return;
  var target = String(SHARE_DRIVE_WITH_EMAIL || '').trim().toLowerCase();
  if (!target) return;

  try {
    var owner = String(
      (folder.getOwner() && folder.getOwner().getEmail()) ||
      Session.getEffectiveUser().getEmail() ||
      ''
    ).trim().toLowerCase();
    if (owner && owner === target) return;
  } catch (e) {}

  var propStore = props || PropertiesService.getScriptProperties();
  var sharedMap = {};
  try {
    sharedMap = JSON.parse(propStore.getProperty('CLIENTIFY_SHARED_FOLDERS') || '{}') || {};
  } catch (e) {
    sharedMap = {};
  }
  var cacheKey = folder.getId() + ':' + target;
  if (sharedMap[cacheKey]) return;

  try {
    var editors = folder.getEditors() || [];
    for (var i = 0; i < editors.length; i++) {
      if (String(editors[i].getEmail() || '').trim().toLowerCase() === target) {
        sharedMap[cacheKey] = true;
        propStore.setProperty('CLIENTIFY_SHARED_FOLDERS', JSON.stringify(sharedMap));
        return;
      }
    }
  } catch (e) {}

  // Never trigger "has invited you to contribute to the following shared folder" unless explicitly enabled.
  if (!SEND_DRIVE_SHARE_EMAIL) {
    try {
      var permResp = UrlFetchApp.fetch(
        'https://www.googleapis.com/drive/v3/files/' +
          encodeURIComponent(folder.getId()) +
          '/permissions?sendNotificationEmail=false&supportsAllDrives=true',
        {
          method: 'post',
          contentType: 'application/json',
          headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
          payload: JSON.stringify({
            role: 'writer',
            type: 'user',
            emailAddress: SHARE_DRIVE_WITH_EMAIL
          }),
          muteHttpExceptions: true
        }
      );
      var code = permResp.getResponseCode();
      if ((code >= 200 && code < 300) || code === 403) {
        sharedMap[cacheKey] = true;
        propStore.setProperty('CLIENTIFY_SHARED_FOLDERS', JSON.stringify(sharedMap));
      }
    } catch (e) {}
    return;
  }

  try {
    folder.addEditor(SHARE_DRIVE_WITH_EMAIL);
    sharedMap[cacheKey] = true;
    propStore.setProperty('CLIENTIFY_SHARED_FOLDERS', JSON.stringify(sharedMap));
  } catch (e) {}
}

function ensureFolder_(folderName, props) {
  var folder;
  const it = DriveApp.getFoldersByName(folderName);
  if (it.hasNext()) {
    folder = it.next();
  } else {
    folder = DriveApp.createFolder(folderName);
  }
  shareFolderSafelyOnce_(folder, props);
  return folder;
}

function saveAttachmentIfNew_(folder, prefixName, attachment) {
  const rawName = (attachment.getName() || 'document.pdf').trim();
  const safeName = /^(order|notice|drc|asmt|apl|reg)/i.test(rawName) ? rawName : (prefixName + '_' + rawName);
  const existing = folder.getFilesByName(safeName);
  if (existing.hasNext()) {
    const f = existing.next();
    return { driveId: f.getId(), driveUrl: f.getUrl(), filename: safeName };
  }
  const f = folder.createFile(attachment.copyBlob().setName(safeName));
  return { driveId: f.getId(), driveUrl: f.getUrl(), filename: safeName };
}

function checkGstInboxEvery10Min() {
  const props = PropertiesService.getScriptProperties();
  let sentIds = [];
  try {
    sentIds = JSON.parse(props.getProperty('CLIENTIFY_SENT_MAIL_IDS') || '[]');
  } catch (e) {
    sentIds = [];
  }
  const sentSet = {};
  sentIds.forEach(function (id) { sentSet[id] = true; });

  const threads = GmailApp.search(GMAIL_QUERY, 0, 50);
  var certFolder = null;
  var noticeFolder = null;
  function getCertFolder_() {
    if (!certFolder) certFolder = ensureFolder_(CERT_DRIVE_FOLDER, props);
    return certFolder;
  }
  function getNoticeFolder_() {
    if (!noticeFolder) noticeFolder = ensureFolder_(NOTICE_DRIVE_FOLDER, props);
    return noticeFolder;
  }

  const payloadMsgs = [];
  const newlySentIds = [];

  for (var i = 0; i < threads.length; i++) {
    var msgs = threads[i].getMessages();
    for (var j = 0; j < msgs.length; j++) {
      var msg = msgs[j];
      var msgId = msg.getId();
      if (sentSet[msgId]) continue;

      var subject = msg.getSubject() || '';
      var bodyText = (msg.getPlainBody() || '').slice(0, 12000);
      var rawHtmlBody = msg.getBody() || '';
      var bodyHtml = (!bodyText || /<t[rdh]\\b/i.test(rawHtmlBody)) ? rawHtmlBody.slice(0, 18000) : '';
      var from = msg.getFrom() || '';
      var to = msg.getTo() || '';
      var dateMs = msg.getDate() ? msg.getDate().getTime() : Date.now();
      var combined = subject + ' ' + bodyText;

      var isLitigation = /\\b(DRC-?0?1A?|DRC-?0?[567]|ASMT-?1[012]|APL-?0[1245]|SCN|Show Cause|Intimation|Notice|Order|Adjudication|Appellate|Personal Hearing|Hearing|Adjournment|Admitted|Reply)\\b/i.test(combined);
      var isOrder = /\\b(DRC-?07|ASMT-?12|APL-?04|Order[-\\s]+in[-\\s]+(?:Original|Appeal)|Summary of Order|Demand Order|Proceedings Dropped)\\b/i.test(combined);
      var isCert = /\\b(REG-?06|Registration Certificate)\\b/i.test(combined);

      var attsOut = [];
      var rawAtts = msg.getAttachments({ includeInlineImages: false, includeAttachments: true }) || [];
      for (var k = 0; k < rawAtts.length; k++) {
        var att = rawAtts[k];
        var fName = att.getName() || 'document.pdf';
        var mime = att.getContentType() || 'application/pdf';
        var size = att.getSize() || 0;
        var isPdfOrImg = /\\.pdf$/i.test(fName) || mime.indexOf('pdf') >= 0 || /\\.(jpg|jpeg|png)$/i.test(fName);

        var entry = {
          attachmentId: String(k),
          filename: fName,
          mimeType: mime,
          size: size
        };

        if (isPdfOrImg && size > 0 && size <= 10 * 1024 * 1024) {
          if (isCert) {
            var cSaved = saveAttachmentIfNew_(getCertFolder_(), 'REG06', att);
            entry.driveId = cSaved.driveId;
            entry.driveUrl = cSaved.driveUrl;
            entry.filename = cSaved.filename;
          } else if (isLitigation) {
            var nSaved = saveAttachmentIfNew_(getNoticeFolder_(), isOrder ? 'ORDER' : 'NOTICE', att);
            entry.driveId = nSaved.driveId;
            entry.driveUrl = nSaved.driveUrl;
            entry.filename = nSaved.filename;
            if (size <= 1500000) {
              entry.base64DataUrl = 'data:' + mime + ';base64,' + Utilities.base64Encode(att.getBytes());
            }
          }
        }
        attsOut.push(entry);
      }

      payloadMsgs.push({
        id: msgId,
        threadId: threads[i].getId(),
        internalDate: dateMs,
        subject: subject,
        from: from,
        to: to,
        dateHeader: String(msg.getDate() || ''),
        snippet: bodyText.slice(0, 240),
        bodyText: bodyText,
        bodyHtml: bodyHtml,
        attachments: attsOut,
        gmailUrl: 'https://mail.google.com/mail/u/0/#all/' + msgId
      });
      newlySentIds.push(msgId);
    }
  }

  if (payloadMsgs.length === 0) return;

  var resp = UrlFetchApp.fetch(CLIENTIFY_WEBHOOK_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-clientify-webhook-token': CLIENTIFY_WEBHOOK_TOKEN },
    payload: JSON.stringify({ messages: payloadMsgs }),
    muteHttpExceptions: true
  });

  if (resp.getResponseCode() >= 200 && resp.getResponseCode() < 300) {
    var updated = sentIds.concat(newlySentIds).slice(-400);
    props.setProperty('CLIENTIFY_SENT_MAIL_IDS', JSON.stringify(updated));
  } else {
    throw new Error('Clientify webhook failed (' + resp.getResponseCode() + '): ' + resp.getContentText());
  }
}

function installEvery10MinTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'checkGstInboxEvery10Min') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger('checkGstInboxEvery10Min')
    .timeBased()
    .everyMinutes(10)
    .create();
  checkGstInboxEvery10Min();
}

function disable24x7Triggers() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'checkGstInboxEvery10Min') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
}
`;
}

export async function generateMailWebhookScript(req, res) {
  try {
    const itemsColl = getCollection('items');
    const userMatches = buildUserMatches(req.user._id);
    const rotate = Boolean(req.body?.rotate);

    const existingSettings = await getAppDataVal(itemsColl, userMatches, VAULT_SETTINGS_KEY, {});
    let webhookToken = String(existingSettings?.mailWebhookToken || '').trim();
    if (rotate || !webhookToken || webhookToken.length < 24) {
      webhookToken = crypto.randomBytes(32).toString('hex');
      await patchAppDataVal(
        itemsColl,
        userMatches,
        req.user._id,
        req.user.username,
        VAULT_SETTINGS_KEY,
        { 'data.mailWebhookToken': webhookToken }
      );
    }

    const hostHeader = String(req.get('host') || '');
    const clientApiOrigin = String(req.body?.apiOrigin || '').trim().replace(/\/$/, '');
    const isLocalHost = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(hostHeader);
    const resolvedBaseUrl =
      (clientApiOrigin && !/localhost|127\.0\.0\.1/i.test(clientApiOrigin) ? clientApiOrigin : '') ||
      (!isLocalHost && hostHeader ? `https://${hostHeader}` : '') ||
      process.env.CLIENTIFY_PUBLIC_API_URL ||
      'https://clientifyoffice.onrender.com';

    const webhookUrl = `${resolvedBaseUrl.replace(/\/$/, '')}/api/gst/mail-webhook`;
    const noticeFolderName =
      String(existingSettings?.noticeDriveFolderName || '').trim() || 'Clientify GST Notices & Orders';
    const certFolderName =
      String(existingSettings?.driveFolderName || '').trim() || 'Clientify GST Certificates';
    const senderFilter =
      String(existingSettings?.monitorSenderFilter || '').trim() || 'gst.gov.in, cbic-gst.gov.in';
    const driveShareEmail =
      String(existingSettings?.driveEmail || '').trim();
    const sendShareNotificationEmail = Boolean(existingSettings?.sendDriveShareEmail === true);

    const appsScriptCode = buildGoogleAppsScriptSource({
      webhookUrl,
      webhookToken,
      senderFilter,
      noticeFolderName,
      certFolderName,
      driveShareEmail,
      sendShareNotificationEmail,
    });

    return res.status(200).json({
      webhookUrl,
      webhookToken,
      noticeFolderName,
      certFolderName,
      appsScriptCode,
      lastWebhookSyncAt: existingSettings?.lastWebhookSyncAt || '',
      lastWebhookSummary: existingSettings?.lastWebhookSummary || '',
    });
  } catch (err) {
    console.error('Generate Mail Webhook Script Error:', err);
    return res.status(500).json({ error: err?.message || 'Failed to generate 10-min Apps Script.' });
  }
}
