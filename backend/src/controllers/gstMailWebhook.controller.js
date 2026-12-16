import crypto from 'crypto';
import { ObjectId } from 'mongodb';
import { getCollection } from '../db/mongo.js';
import {
  buildGstMailSemanticKey,
  buildReturnLogSemanticKey,
  dedupeReturnChallanLogList,
  getQuarterMetaForMonth,
  GST_FY_QUARTERS,
  parseGstEmailMessage,
  resolveGstClientSchemeForPeriod,
  resolveTargetChallanPeriodForClient,
} from '../../../shared/gstPortalParser.js';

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
}) {
  const inputMsgs = Array.isArray(messages) ? messages.filter((m) => m && m.id) : [];
  if (inputMsgs.length === 0) {
    return {
      ok: true,
      receivedCount: 0,
      returnsUpdated: 0,
      challansLogged: 0,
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
  ] = await Promise.all([
    getAppDataVal(itemsColl, userMatches, PROCESSED_MAIL_IDS_KEY, []),
    getAppDataVal(itemsColl, userMatches, 'clientify_monthly_filing_v3', {}),
    getAppDataVal(itemsColl, userMatches, 'clientify_quarterly_filing_v3', {}),
    getAppDataVal(itemsColl, userMatches, 'clientify_composition_filing_v3', {}),
    getAppDataVal(itemsColl, userMatches, 'clientify_gstr4_filing_v1', {}),
    getAppDataVal(itemsColl, userMatches, 'clientify_gstr9_filing_data_v2', {}),
    getAppDataVal(itemsColl, userMatches, CHALLAN_RETURN_LOG_KEY, []),
    getAppDataVal(itemsColl, userMatches, CLOUD_MAIL_QUEUE_KEY, []),
  ]);

  const processedSet = new Set(Array.isArray(processedRaw) ? processedRaw : []);
  const prevLog = dedupeReturnChallanLogList(Array.isArray(existingLogRaw) ? existingLogRaw : []);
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
  let alreadyProcessedSkipped = 0;
  const appliedMailIds = [];
  const newLogEntries = [];
  const newQueueEntries = [];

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

  if (newLogEntries.length > 0 || prevLog.length !== (Array.isArray(existingLogRaw) ? existingLogRaw.length : 0)) {
    const combinedLog = dedupeReturnChallanLogList([...newLogEntries, ...prevLog]).slice(0, 250);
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
      .slice(0, 250);
    if (newQueueEntries.length > 0 || combinedQueue.length !== prevQueue.length) {
      ops.push(saveAppDataVal(itemsColl, userMatches, creatorId, creatorName, CLOUD_MAIL_QUEUE_KEY, combinedQueue));
    }
  }

  const syncedAt = new Date().toISOString();
  const summaryStr = `${returnsUpdated} Return(s), ${challansLogged} Challan(s), ${newQueueEntries.length} Notice/Order mail(s) queued`;
  ops.push(
    patchAppDataVal(itemsColl, userMatches, creatorId, creatorName, VAULT_SETTINGS_KEY, {
      'data.lastWebhookSyncAt': syncedAt,
      'data.lastWebhookSummary': summaryStr,
    })
  );

  await Promise.all(ops);

  if (io && (returnsUpdated > 0 || challansLogged > 0 || newQueueEntries.length > 0)) {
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
    'subject:(GSTR OR DRC OR ASMT OR APL OR SCN OR ARN OR "Notice" OR "Order" OR "Challan" OR "Return" OR "GSTIN" OR "PMT" OR "REG-06" OR "Intimation" OR "Acknowledgment" OR "Acknowledgement")',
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
const GMAIL_QUERY = ${JSON.stringify(query)};

function ensureFolder_(folderName) {
  var folder;
  const it = DriveApp.getFoldersByName(folderName);
  if (it.hasNext()) {
    folder = it.next();
  } else {
    folder = DriveApp.createFolder(folderName);
  }
  if (SHARE_DRIVE_WITH_EMAIL) {
    try { folder.addEditor(SHARE_DRIVE_WITH_EMAIL); } catch (e) {}
  }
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
  const certFolder = ensureFolder_(CERT_DRIVE_FOLDER);
  const noticeFolder = ensureFolder_(NOTICE_DRIVE_FOLDER);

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

      var isLitigation = /\\b(DRC-?0?1A?|DRC-?0?[567]|ASMT-?1[012]|APL-?0[1245]|SCN|Show Cause|Intimation|Notice|Order|Adjudication|Appellate)\\b/i.test(combined);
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
            var cSaved = saveAttachmentIfNew_(certFolder, 'REG06', att);
            entry.driveId = cSaved.driveId;
            entry.driveUrl = cSaved.driveUrl;
            entry.filename = cSaved.filename;
          } else if (isLitigation) {
            var nSaved = saveAttachmentIfNew_(noticeFolder, isOrder ? 'ORDER' : 'NOTICE', att);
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

    const appsScriptCode = buildGoogleAppsScriptSource({
      webhookUrl,
      webhookToken,
      senderFilter,
      noticeFolderName,
      certFolderName,
      driveShareEmail,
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
