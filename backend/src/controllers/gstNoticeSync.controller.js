import {
  normalizeGstDateToISO,
  normalizeGstFinancialYear,
  parseLitigationDocumentText,
} from '../../../shared/gstPortalParser.js';
import { extractPdfTextWithLayout } from './gst.controller.js';

function cleanStr(val) {
  return String(val ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseNumericAmount(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const cleaned = cleanStr(val).replace(/,/g, '').replace(/[^\d.]/g, '');
  if (!cleaned) return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : undefined;
}

function normalizeSectionToken(raw) {
  const s = cleanStr(raw);
  if (!s) return '';
  const m = s.match(/\b(?:u\/s|section|sec\.?|rule)?\s*(73|74|75|61|62|63|64|107|112|122|125|129|130|142|46|50|16|17)\b/i);
  return m ? m[1] : s.replace(/^u\/s\s*/i, '').trim();
}

function normalizeFormToken(raw) {
  const s = cleanStr(raw).toUpperCase();
  if (!s) return '';
  const m = s.match(/\b(?:GST\s*)?(DRC-?01A|DRC-?01B|DRC-?01C|DRC-?01|DRC-?03|DRC-?04|DRC-?05|DRC-?06|DRC-?07|DRC-?08|ASMT-?10|ASMT-?11|ASMT-?12|ASMT-?13|APL-?01|APL-?02|APL-?04|APL-?05|GSTR-?3A|REG-?03|REG-?17|REG-?18|REG-?19|REG-?31|MOV-?07|ADT-?01|RFD-?08)\b/i);
  if (m) return m[1].toUpperCase().replace(/^([A-Z]+)-?(\d+[A-Z]?)$/, '$1-$2');
  return s;
}

function maxIsoDate(...dates) {
  let best = '';
  for (const d of dates) {
    const iso = normalizeGstDateToISO(d);
    if (iso && (!best || iso > best)) best = iso;
  }
  return best;
}

function extractAllDatesMaxIso(txt) {
  let best = '';
  const raw = String(txt || '');
  for (const m of raw.matchAll(/\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})\b/gi)) {
    const iso = normalizeGstDateToISO(m[1]);
    if (iso && (!best || iso > best)) best = iso;
  }
  return best;
}

function computeDefaultDueDate(issuedIso, category = 'Notice') {
  const base = normalizeGstDateToISO(issuedIso);
  if (!base) return '';
  const dt = new Date(`${base}T00:00:00Z`);
  if (isNaN(dt.getTime())) return base;
  dt.setUTCDate(dt.getUTCDate() + (category === 'Appeal' ? 90 : 30));
  return dt.toISOString().split('T')[0];
}

async function parseBase64LitigationDoc(base64, textFallback, categoryHint) {
  let text = cleanStr(textFallback) ? String(textFallback) : '';
  if (base64 && /^data:|^JVBERi/i.test(String(base64))) {
    try {
      const rawB64 = String(base64).includes(',') ? String(base64).split(',')[1] : String(base64);
      const buf = Buffer.from(rawB64, 'base64');
      if (buf.length > 200) {
        const extracted = await extractPdfTextWithLayout(buf);
        if (extracted) text = `${text}\n${extracted}`.trim();
      }
    } catch {
      // Fall back to DOM/row metadata when scanned PDF cannot yield text
    }
  }
  if (!text) return {};
  try {
    return parseLitigationDocumentText(text, categoryHint) || {};
  } catch {
    return {};
  }
}

function findMatchingLitigationRecord(records, clientId, keys, targetNotice = null) {
  const cleanUpper = v => cleanStr(v).toUpperCase();
  const isUsefulId = v => Boolean(v && v.length >= 4 && !/^(?:NA|NIL|NONE|PENDING)$/i.test(v));

  const incomingIds = new Set(
    [
      keys.referenceNo,
      keys.caseId,
      keys.caseNo,
      keys.oioRefNo,
      keys.replyReferenceNo,
      keys.arn,
      keys.demandId,
      ...(Array.isArray(keys.referencedNoticeRefs) ? keys.referencedNoticeRefs : []),
    ]
      .map(cleanUpper)
      .filter(isUsefulId)
  );

  // If invoked via Per-Notice "Fetch Case" button, prefer matching targetNotice directly when plausible
  if (targetNotice?.id) {
    const targetRec = records.find(r => r && (r.id === targetNotice.id || r._id === targetNotice.id)) || targetNotice;
    const tIds = [
      targetRec.referenceNo,
      targetRec.caseId,
      targetRec.caseNo,
      targetRec.oioRefNo,
      targetRec.replyReferenceNo,
      targetRec.arn,
      targetRec.demandId,
      targetRec.filingNo,
    ]
      .map(cleanUpper)
      .filter(isUsefulId);

    const exactHit = tIds.find(id => incomingIds.has(id));
    if (exactHit || keys.matchedTargetId === targetNotice.id) {
      return {
        record: targetRec,
        confidence: 'exact',
        reason: exactHit
          ? `Linked to selected notice via Ref/ID (${exactHit})`
          : `Fetched directly from selected notice's GST folder`,
      };
    }
    const tSec = normalizeSectionToken(targetRec.section);
    const kSec = normalizeSectionToken(keys.section);
    if (tSec && kSec && tSec === kSec && (!keys.taxPeriod || !targetRec.taxPeriod || cleanStr(keys.taxPeriod) === cleanStr(targetRec.taxPeriod))) {
      return {
        record: targetRec,
        confidence: 'probable',
        reason: `Same Section U/s ${tSec}${targetRec.taxPeriod ? ` • ${targetRec.taxPeriod}` : ''} on selected notice`,
      };
    }
  }

  let best = null;
  let tiedCount = 0;

  for (const rec of records) {
    if (!rec || typeof rec !== 'object') continue;
    if (keys.category && rec.category && rec.category !== keys.category) continue;
    let score = 0;
    let reason = '';

    const recIds = [
      rec.referenceNo,
      rec.caseId,
      rec.caseNo,
      rec.oioRefNo,
      rec.replyReferenceNo,
      rec.arn,
      rec.demandId,
      rec.filingNo,
    ]
      .map(cleanUpper)
      .filter(isUsefulId);

    const matchedId = recIds.find(id => incomingIds.has(id));
    if (matchedId) {
      score += 130;
      reason = `Matched Ref/ARN/Demand ID (${matchedId})`;
    }

    if (!matchedId && keys.skipProbableMatch) {
      continue;
    }

    if (clientId && rec.clientId === clientId) {
      const recSec = normalizeSectionToken(rec.section);
      const keySec = normalizeSectionToken(keys.section);
      const recPeriod = (normalizeGstFinancialYear(rec.taxPeriod) || cleanStr(rec.taxPeriod)).toLowerCase();
      const keyPeriod = (normalizeGstFinancialYear(keys.taxPeriod) || cleanStr(keys.taxPeriod)).toLowerCase();

      // Never probabilistically merge two different-section proceedings (e.g. Sec 61 ASMT-10 vs Sec 73 DRC-01)
      if (!matchedId && keySec && recSec && keySec !== recSec) {
        score = 0;
      } else {
        score += 30;
        if (keySec && recSec && recSec === keySec) {
          score += 25;
          if (!reason) reason = `Matched Section U/s ${recSec}`;
        }
        if (keyPeriod && recPeriod && keyPeriod === recPeriod) {
          score += 20;
          reason = reason ? `${reason} • FY ${normalizeGstFinancialYear(rec.taxPeriod) || rec.taxPeriod}` : `Matched FY ${normalizeGstFinancialYear(rec.taxPeriod) || rec.taxPeriod}`;
        }
        const recIss = normalizeGstDateToISO(rec.issuedDate);
        if (keys.issuedDate && recIss && keys.issuedDate === recIss) {
          score += 15;
        }
        if (!matchedId && (rec.status === 'Pending' || rec.status === 'Filed')) {
          score += 15;
        }
      }
    } else if (score < 130) {
      score = 0;
    }

    // Require explicit Section + FY corroboration (>= 75) when IDs differ, preventing cross-FY/section collapses
    if (score >= 75) {
      if (!best || score > best.score) {
        best = { record: rec, score, reason: reason || 'Same taxpayer case match' };
        tiedCount = 1;
      } else if (score === best.score) {
        tiedCount++;
      }
    }
  }

  if (!best) return null;
  const confidence = best.score >= 130 ? 'exact' : tiedCount > 1 ? 'ambiguous' : 'probable';
  return { record: best.record, confidence, reason: best.reason };
}

const STATUS_STAGE_ORDER = { Pending: 1, Filed: 2, Drop: 3, Demand: 3 };

function classifyOrderOutcome(orderObjs, parsedList, statusText, summaryText) {
  const combinedText = [
    statusText,
    summaryText,
    ...orderObjs.map(o => `${o.formType || ''} ${o.statusText || ''} ${o.remarks || ''} ${o.textContent || ''}`),
  ].join(' ');

  const explicitOrderDemand = orderObjs
    .map(o => parseNumericAmount(o.totalDemandAmount))
    .find(v => v !== undefined && v > 0);
  const totalDemand =
    explicitOrderDemand ??
    parsedList.map(p => parseNumericAmount(p.totalDemandAmount)).find(v => v !== undefined);

  const hasDropHint = Boolean(
    parsedList.some(p => p.suggestedStatus === 'Drop') ||
    /ASMT-?12|DRC-?05/i.test(combinedText) ||
    /\b(?:order\s+of\s+acceptance|accepted\s+reply|reply\s+accepted|acceptance\s+of\s+reply|proceedings?\s+dropped|order\s+dropped|drop\s+order|dropped|no\s+further\s+action|satisfactory|appeal\s+allowed|relief\s+granted|complete\s+relief|set\s+aside|quashed|annulled|nil\s+demand)\b/i.test(combinedText)
  );

  const hasDemandForm = Boolean(
    /DRC-?07|DRC-?08|APL-?04/i.test(combinedText) ||
    parsedList.some(p => /DRC-07|APL-04/i.test(p.formType || ''))
  );

  if (hasDropHint && !(explicitOrderDemand && hasDemandForm)) {
    return 'Drop';
  }
  return 'Demand';
}

/**
 * Normalizes and reconciles GST Portal Notices, Replies & Orders extracted by the
 * Chrome/Edge Extension against existing Clientify LitigationRecords and lastNoticeSyncDate.
 *
 * Strictly enforces incremental cutoff (`lastNoticeSyncDate`): unchanged items dated <= cutoff
 * are skipped, while newer events (Notice, Reply, or Order > cutoff) on new OR existing cases
 * are linked into unified LitigationRecords with zero duplicate conflicts.
 */
export async function reconcilePortalNoticeCases({
  extracted = {},
  existingRecords = [],
  client = null,
  fallbackInput = {},
}) {
  const forceFullResync = Boolean(fallbackInput?.forceFullResync);
  const scopeCategory = fallbackInput?.scopeCategory === 'Appeal' ? 'Appeal' : 'Notice';
  const targetNotice = fallbackInput?.targetNotice || null;
  const rawStoredNoticeDate =
    fallbackInput?.scopeCategory === 'Appeal'
      ? client?.gstProfile?.lastNoticeSyncDate || ''
      : fallbackInput?.lastNoticeSyncDate || client?.gstProfile?.lastNoticeSyncDate || '';
  const rawStoredAppealDate =
    fallbackInput?.scopeCategory === 'Appeal'
      ? fallbackInput?.lastAppealSyncDate || fallbackInput?.lastNoticeSyncDate || client?.gstProfile?.lastAppealSyncDate || ''
      : fallbackInput?.lastAppealSyncDate || client?.gstProfile?.lastAppealSyncDate || '';
  const cutoffNoticeIso = !forceFullResync && !targetNotice ? normalizeGstDateToISO(rawStoredNoticeDate) : '';
  const cutoffAppealIso = !forceFullResync && !targetNotice ? normalizeGstDateToISO(rawStoredAppealDate) : '';
  const cutoffIso = scopeCategory === 'Appeal' ? cutoffAppealIso : cutoffNoticeIso;

  const clientId = cleanStr(client?.id || fallbackInput?.clientId);
  const clientName =
    cleanStr(client?.tradeName || client?.legalName || extracted?.tradeName || fallbackInput?.clientName) ||
    'GST Taxpayer';

  const rawCases = Array.isArray(extracted?.cases) ? extracted.cases : [];
  const workingRecords = [...(Array.isArray(existingRecords) ? existingRecords : [])];

  const recordsToSave = [];
  const skippedItems = [];
  const syncedDates = [];
  const queuedIndexByRecordObj = new WeakMap();
  const queuedIndexByKey = new Map();
  let createdCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let pdfAttachedCount = 0;

  const registerQueuedKeys = (record, qIdx, categoryVal) => {
    if (!record || typeof record !== 'object') return;
    queuedIndexByRecordObj.set(record, qIdx);
    const cat = cleanStr(categoryVal || record.category || 'Notice');
    if (record.id) queuedIndexByKey.set(`ID|${record.id}`, qIdx);
    const ids = [
      record.referenceNo,
      record.caseId,
      record.caseNo,
      record.oioRefNo,
      record.replyReferenceNo,
      record.arn,
      record.demandId,
    ]
      .map(x => cleanStr(x).toUpperCase())
      .filter(x => x && x.length >= 4 && !/^(?:NA|NIL|NONE|PENDING)$/i.test(x) && !x.startsWith('PORTAL-'));
    for (const idToken of ids) {
      queuedIndexByKey.set(`${cat}|${idToken}`, qIdx);
    }
  };

  for (const rawCase of rawCases) {
    if (!rawCase || typeof rawCase !== 'object') continue;

    // Exclude Section 46 / Form GSTR-3A Return Defaulter notices cleanly at reconciliation too
    const combinedRawSec46Text = `${rawCase.section || ''} ${rawCase.formType || ''} ${rawCase.type || ''} ${rawCase.description || ''} ${rawCase.bodySnippet || ''}`;
    const isSec46Defaulter = Boolean(
      /^46(?:\b|\()/i.test(cleanStr(rawCase.section)) ||
      /\bGSTR-?3A\b|return\s*defaulter|notice\s+to\s+(?:a\s+)?(?:return\s+)?defaulter|defaulter\s+notice|\b(?:u\/s|sec(?:tion)?\.?|section)\s*46\b/i.test(
        combinedRawSec46Text
      )
    );
    if (isSec46Defaulter) {
      skippedCount++;
      skippedItems.push({
        referenceNo: cleanStr(rawCase.referenceNo || rawCase.caseId || rawCase.demandId || ''),
        reason: 'Skipped Return Defaulter notice (Sec 46 / GSTR-3A)',
      });
      continue;
    }

    const category =
      rawCase.sourceSectionKind === 'Appeal' ||
      /APL-?0|My Applications|\/\s*Appeals|Appeal\s+to\s+Appellate/i.test(
        `${rawCase.formType || ''} ${rawCase.referenceNo || ''} ${rawCase.type || ''} ${rawCase.sourceSection || ''}`
      ) ||
      (targetNotice?.category === 'Appeal')
        ? 'Appeal'
        : scopeCategory === 'Appeal' && /appeal|hearing|107|oia/i.test(`${rawCase.sourceSection || ''} ${rawCase.description || ''}`)
          ? 'Appeal'
          : 'Notice';

    const effectiveCutoffIso = category === 'Appeal' ? cutoffAppealIso : cutoffNoticeIso;
    const bodyParsed = rawCase.bodySnippet
      ? parseLitigationDocumentText(String(rawCase.bodySnippet), category)
      : {};

    const intimations = Array.isArray(rawCase.intimations) ? rawCase.intimations : [];
    const notices = Array.isArray(rawCase.notices) ? rawCase.notices : [];
    const replies = Array.isArray(rawCase.replies) ? rawCase.replies : [];
    const hearings = Array.isArray(rawCase.hearings) ? rawCase.hearings : [];
    const appeals = Array.isArray(rawCase.appeals) ? rawCase.appeals : [];
    const orders = Array.isArray(rawCase.orders) ? rawCase.orders : [];

    // Parse any PDF/HTML content lazily (only present for rows selected after portal pre-filter)
    const parsedIntimations = [];
    for (const im of intimations) {
      const parsed = await parseBase64LitigationDoc(im.pdfBase64, im.textContent, category);
      parsedIntimations.push({ raw: im, parsed });
    }
    const parsedNotices = [];
    for (const n of notices) {
      const parsed = await parseBase64LitigationDoc(n.pdfBase64, n.textContent, category);
      parsedNotices.push({ raw: n, parsed });
    }
    const parsedReplies = [];
    for (const r of replies) {
      const parsed = await parseBase64LitigationDoc(r.pdfBase64, r.textContent, category);
      parsedReplies.push({ raw: r, parsed });
    }
    const parsedHearings = [];
    for (const h of hearings) {
      const parsed = await parseBase64LitigationDoc(h.pdfBase64, h.textContent || h.remarks, category);
      parsedHearings.push({ raw: h, parsed });
    }
    const parsedAppeals = [];
    for (const a of appeals) {
      const parsed = await parseBase64LitigationDoc(a.pdfBase64, a.textContent || a.remarks, 'Appeal');
      parsedAppeals.push({ raw: a, parsed });
    }
    const parsedOrders = [];
    for (const o of orders) {
      const parsed = await parseBase64LitigationDoc(o.pdfBase64, o.textContent, category);
      parsedOrders.push({ raw: o, parsed });
    }

    const latestIntimation = parsedIntimations[parsedIntimations.length - 1] || null;
    const latestNotice = parsedNotices[parsedNotices.length - 1] || latestIntimation || null;
    const latestReply = parsedReplies[parsedReplies.length - 1] || null;
    const latestHearing = parsedHearings[parsedHearings.length - 1] || null;
    const latestAppeal = parsedAppeals[parsedAppeals.length - 1] || null;
    const latestOrder = parsedOrders[parsedOrders.length - 1] || null;

    const noticeIssuedIso = maxIsoDate(
      rawCase.issuedDate,
      ...parsedNotices.map(p => p.raw?.issuedDate || p.parsed?.issuedDate),
      ...parsedIntimations.map(p => p.raw?.issuedDate || p.parsed?.issuedDate)
    );

    const appealFiledIso =
      category === 'Appeal'
        ? maxIsoDate(
            rawCase.appealFiledDate,
            ...parsedAppeals.map(p => p.raw?.filedDate || p.parsed?.filedDate),
            rawCase.replyDate,
            ...parsedReplies.map(p => p.raw?.filedDate || p.parsed?.filedDate)
          )
        : '';

    const replyFiledIso = maxIsoDate(
      rawCase.replyDate,
      ...parsedReplies.map(p => p.raw?.filedDate || p.parsed?.filedDate),
      appealFiledIso
    );

    const hearingDatesFromNotices = parsedNotices
      .filter(
        p =>
          p.raw?.hearingDate ||
          /hearing|personal\s*hearing|adjourn|\bph\b|reminder/i.test(
            `${p.raw?.description || ''} ${p.raw?.textContent || ''}`
          )
      )
      .map(
        p =>
          p.raw?.hearingDate ||
          p.parsed?.hearingDate ||
          extractAllDatesMaxIso(p.raw?.textContent || p.raw?.description)
      );

    const latestHearingIso = maxIsoDate(
      rawCase.latestHearingDate,
      rawCase.hearingDate,
      ...parsedHearings.map(
        p => p.raw?.hearingDate || p.parsed?.hearingDate || extractAllDatesMaxIso(p.raw?.textContent || p.raw?.remarks)
      ),
      ...hearingDatesFromNotices,
      latestOrder?.parsed?.hearingDate
    );

    const orderIso = maxIsoDate(
      rawCase.orderDate,
      ...parsedOrders.map(p => p.raw?.orderDate || p.parsed?.orderDate)
    );

    const referenceNo = cleanStr(
      rawCase.referenceNo ||
        latestNotice?.raw?.referenceNo ||
        latestNotice?.parsed?.referenceNo ||
        rawCase.caseId ||
        latestOrder?.raw?.referenceNo ||
        latestOrder?.parsed?.referenceNo ||
        ''
    );

    const caseId = cleanStr(rawCase.caseId || rawCase.caseNo || '');
    const oioRefNo = cleanStr(
      latestOrder?.raw?.oioRefNo ||
        latestOrder?.raw?.referenceNo ||
        latestOrder?.parsed?.oioRefNo ||
        latestOrder?.parsed?.referenceNo ||
        ''
    );
    const replyReferenceNo = cleanStr(
      latestReply?.raw?.arn ||
        latestReply?.raw?.referenceNo ||
        latestReply?.parsed?.arn ||
        latestAppeal?.raw?.arn ||
        latestAppeal?.parsed?.arn ||
        latestAppeal?.raw?.referenceNo ||
        rawCase.replyReferenceNo ||
        ''
    );
    const section = normalizeSectionToken(
      rawCase.section ||
        latestNotice?.raw?.section ||
        latestNotice?.parsed?.section ||
        latestOrder?.parsed?.section ||
        bodyParsed?.section ||
        (category === 'Appeal' ? '107' : '73')
    );
    const taxPeriodCandidates = [
      rawCase.taxPeriodFromHeader,
      rawCase.taxPeriod,
      ...parsedNotices.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
      ...parsedIntimations.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
      ...parsedOrders.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
      ...parsedAppeals.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
      ...parsedReplies.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
      ...parsedHearings.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
      bodyParsed?.taxPeriod,
    ].filter(Boolean);
    const normalizedTaxFy = taxPeriodCandidates.map(t => normalizeGstFinancialYear(t)).find(Boolean) || '';
    const taxPeriod = cleanStr(normalizedTaxFy || taxPeriodCandidates[0] || '');

    const demandId = cleanStr(
      rawCase.demandId ||
        latestOrder?.raw?.demandId ||
        latestOrder?.parsed?.demandId ||
        latestNotice?.parsed?.demandId ||
        bodyParsed?.demandId ||
        ''
    ).toUpperCase();

    const referencedNoticeRefs = Array.from(
      new Set([
        ...(Array.isArray(rawCase.referencedNoticeRefs) ? rawCase.referencedNoticeRefs : []),
        ...(Array.isArray(bodyParsed?.referencedNoticeRefs) ? bodyParsed.referencedNoticeRefs : []),
        ...(Array.isArray(latestOrder?.parsed?.referencedNoticeRefs)
          ? latestOrder.parsed.referencedNoticeRefs
          : []),
        ...(Array.isArray(latestNotice?.parsed?.referencedNoticeRefs)
          ? latestNotice.parsed.referencedNoticeRefs
          : []),
        ...(Array.isArray(latestReply?.parsed?.referencedNoticeRefs)
          ? latestReply.parsed.referencedNoticeRefs
          : []),
        ...(Array.isArray(latestAppeal?.parsed?.referencedNoticeRefs)
          ? latestAppeal.parsed.referencedNoticeRefs
          : []),
      ])
    ).filter(Boolean);

    const matchInfo = findMatchingLitigationRecord(
      workingRecords,
      clientId,
      {
        category,
        referenceNo,
        caseId,
        caseNo: caseId,
        oioRefNo,
        replyReferenceNo,
        arn: replyReferenceNo || latestNotice?.parsed?.arn || latestAppeal?.parsed?.arn || latestOrder?.parsed?.arn,
        demandId,
        referencedNoticeRefs,
        matchedTargetId: rawCase.matchedTargetId,
        section,
        taxPeriod,
        issuedDate: noticeIssuedIso,
        skipProbableMatch: Boolean(rawCase.isAppealHearingNotice),
      },
      targetNotice
    );
    const matched = matchInfo?.record || null;

    const portalStatusRaw = cleanStr(rawCase.statusText || rawCase.portalStatus || '');
    const isRecommendedSec73 = Boolean(
      rawCase.recommendedToSection ||
      /\brecommend(?:ed|ation)?\b.*\b(?:73|74|u\/s\s*7[34]|adjudicat|drc-?01)\b|\b(?:73|74)\s+initiated/i.test(portalStatusRaw)
    );
    const hasReplyEvidence = Boolean(
      replies.length > 0 ||
        appeals.length > 0 ||
        appealFiledIso ||
        replyFiledIso ||
        replyReferenceNo ||
        /reply\s*(?:filed|submitted|acknowledged)|appeal\s*filed|apl-?0[12]|hearing|submission|accepted\s+reply|reply\s+accepted/i.test(portalStatusRaw)
    );
    const hasOrderEvidence = Boolean(
      orders.length > 0 ||
        orderIso ||
        oioRefNo ||
        (!isRecommendedSec73 &&
          /(?:order\s+of\s+acceptance|accepted\s+reply|reply\s+accepted|acceptance\s+of\s+reply|order\s*(?:issued|passed|dropped|confirmed)|adjudicat|dropped|drop\s+order|appeal\s+allowed|relief\s+granted|demand\s*(?:order|created|confirmed)|order\s+of\s+determination|order\s+creating\s+demand|drc-?07|asmt-?12|apl-?04)/i.test(
            `${portalStatusRaw} ${rawCase.type || ''} ${rawCase.formType || ''}`
          ))
    );

    const caseMaxEventIso = maxIsoDate(
      noticeIssuedIso,
      appealFiledIso,
      replyFiledIso,
      latestHearingIso,
      orderIso,
      rawCase.lastUpdatedDate
    );

    // Check which transitions are strictly newer than cutoff or upgrade an existing open case
    const existingStage = matched ? STATUS_STAGE_ORDER[matched.status] || 1 : 0;
    const incomingTargetStatus = hasOrderEvidence
      ? classifyOrderOutcome(
          orders,
          parsedOrders.map(x => x.parsed),
          portalStatusRaw,
          `${rawCase.description || ''} ${rawCase.formType || ''}`
        )
      : hasReplyEvidence
        ? 'Filed'
        : 'Pending';

    const incomingStage = STATUS_STAGE_ORDER[incomingTargetStatus] || 1;
    const isStageUpgrade = Boolean(matched && incomingStage > existingStage);
    const hasNewEventAfterCutoff = Boolean(
      !effectiveCutoffIso ||
        (noticeIssuedIso && noticeIssuedIso > effectiveCutoffIso) ||
        (appealFiledIso && appealFiledIso > effectiveCutoffIso) ||
        (replyFiledIso && replyFiledIso > effectiveCutoffIso) ||
        (latestHearingIso && latestHearingIso > effectiveCutoffIso) ||
        (orderIso && orderIso > effectiveCutoffIso) ||
        (rawCase.lastUpdatedDate && normalizeGstDateToISO(rawCase.lastUpdatedDate) > effectiveCutoffIso)
    );

    const existingHearingDocKeys = new Set(
      (Array.isArray(matched?.portalDocuments) ? matched.portalDocuments : [])
        .filter(d => d && /hearing|reminder/i.test(`${d.tab || ''} ${d.title || ''}`))
        .map(d => `${cleanStr(d.refNo || '').toUpperCase()}|${normalizeGstDateToISO(d.date)}|${cleanStr(d.fileName || '').toLowerCase()}`)
    );
    const hasNewHearingDocForExisting = Boolean(
      matched &&
        Array.isArray(rawCase.portalDocuments) &&
        rawCase.portalDocuments.some(d => {
          if (!d) return false;
          const isH =
            d.tab === 'Hearing' ||
            /hearing|personal\s*hearing|reminder/i.test(`${d.title || ''} ${d.textContent || ''}`);
          if (!isH) return false;
          const dk = `${cleanStr(d.refNo || '').toUpperCase()}|${normalizeGstDateToISO(d.date)}|${cleanStr(d.fileName || '').toLowerCase()}`;
          return !existingHearingDocKeys.has(dk) && Boolean(d.pdfBase64 || d.refNo || d.date);
        })
    );
    const hasNewHearingDateForExisting = Boolean(
      (matched && latestHearingIso && latestHearingIso !== normalizeGstDateToISO(matched.hearingDate)) ||
      hasNewHearingDocForExisting
    );
    const hasNewFiledDateForExisting = Boolean(
      matched && (appealFiledIso || replyFiledIso) && (appealFiledIso || replyFiledIso) !== normalizeGstDateToISO(matched.filedDate)
    );
    const hasNewReplyPdfForExisting = Boolean(
      matched && (latestReply?.raw?.pdfBase64 || latestAppeal?.raw?.pdfBase64) && !(matched.replyDocData || matched._hasReplyDoc)
    );
    const hasNewOrderPdfForExisting = Boolean(
      matched && latestOrder?.raw?.pdfBase64 && !(matched.orderDocData || matched._hasOrderDoc)
    );
    const portalDueCandidate =
      normalizeGstDateToISO(rawCase.dueDate) ||
      normalizeGstDateToISO(latestNotice?.raw?.dueDate) ||
      normalizeGstDateToISO(latestNotice?.parsed?.dueDate) ||
      '';
    const dueDateUpdated = Boolean(
      matched && portalDueCandidate && portalDueCandidate !== normalizeGstDateToISO(matched.dueDate)
    );

    // Determine if this Notice/Appeal was ALREADY queued in recordsToSave during this sync run
    const lookupQueueIdx = () => {
      if (matched && queuedIndexByRecordObj.has(matched)) return queuedIndexByRecordObj.get(matched);
      const tokenList = [
        matched?.id ? `ID|${matched.id}` : '',
        referenceNo ? `${category}|${cleanStr(referenceNo).toUpperCase()}` : '',
        caseId ? `${category}|${cleanStr(caseId).toUpperCase()}` : '',
        oioRefNo ? `${category}|${cleanStr(oioRefNo).toUpperCase()}` : '',
        replyReferenceNo ? `${category}|${cleanStr(replyReferenceNo).toUpperCase()}` : '',
        demandId ? `${category}|${cleanStr(demandId).toUpperCase()}` : '',
      ].filter(Boolean);
      for (const tok of tokenList) {
        if (queuedIndexByKey.has(tok)) return queuedIndexByKey.get(tok);
      }
      return undefined;
    };
    const alreadyQueuedIdx = lookupQueueIdx();

    // Strict cutoff guard: skip unchanged items <= lastNoticeSyncDate / lastAppealSyncDate
    if (
      alreadyQueuedIdx === undefined &&
      !forceFullResync &&
      !targetNotice &&
      effectiveCutoffIso &&
      !hasNewEventAfterCutoff &&
      !isStageUpgrade &&
      !hasNewReplyPdfForExisting &&
      !hasNewOrderPdfForExisting &&
      !hasNewHearingDateForExisting &&
      !hasNewFiledDateForExisting &&
      !dueDateUpdated
    ) {
      skippedCount++;
      skippedItems.push({
        referenceNo: referenceNo || oioRefNo || caseId || 'N/A',
        date: caseMaxEventIso || effectiveCutoffIso,
        reason: `Already synced <= ${effectiveCutoffIso}`,
      });
      continue;
    }

    if (
      alreadyQueuedIdx === undefined &&
      matched &&
      !isStageUpgrade &&
      !hasNewEventAfterCutoff &&
      !hasNewReplyPdfForExisting &&
      !hasNewOrderPdfForExisting &&
      !hasNewHearingDateForExisting &&
      !hasNewFiledDateForExisting &&
      !dueDateUpdated
    ) {
      skippedCount++;
      skippedItems.push({
        referenceNo: referenceNo || caseId || 'N/A',
        date: caseMaxEventIso,
        reason: 'Already up to date in Litigation Vault',
      });
      continue;
    }

    const formType = normalizeFormToken(
      latestOrder?.raw?.formType ||
        latestOrder?.parsed?.formType ||
        rawCase.formType ||
        latestNotice?.raw?.formType ||
        latestNotice?.parsed?.formType ||
        matched?.formType ||
        ''
    );

    const dueIso =
      normalizeGstDateToISO(rawCase.dueDate) ||
      normalizeGstDateToISO(latestNotice?.raw?.dueDate) ||
      normalizeGstDateToISO(latestNotice?.parsed?.dueDate) ||
      matched?.dueDate ||
      computeDefaultDueDate(noticeIssuedIso || orderIso || replyFiledIso, category);

    const issuedFinal =
      matched?.issuedDate ||
      noticeIssuedIso ||
      replyFiledIso ||
      orderIso ||
      cutoffIso ||
      new Date().toISOString().split('T')[0];

    const finalStatus =
      matched && existingStage > incomingStage ? matched.status : incomingTargetStatus;

    const merged = {
      ...(matched || {}),
      clientId: clientId || matched?.clientId || '',
      clientName: matched?.clientName || clientName,
      category: matched?.category || category,
      status: finalStatus,
      formType: formType || matched?.formType,
      referenceNo:
        matched?.referenceNo ||
        referenceNo ||
        oioRefNo ||
        caseId ||
        `PORTAL-${Date.now().toString(36).slice(-6)}`,
      caseId: caseId || matched?.caseId,
      caseNo: caseId || matched?.caseNo,
      demandId: demandId || matched?.demandId,
      arn: cleanStr(
        latestAppeal?.parsed?.arn ||
          latestAppeal?.raw?.arn ||
          latestNotice?.parsed?.arn ||
          latestReply?.parsed?.arn ||
          matched?.arn ||
          ''
      ),
      din: cleanStr(
        latestOrder?.parsed?.din ||
          latestNotice?.parsed?.din ||
          rawCase.din ||
          matched?.din ||
          ''
      ),
      section: section || matched?.section || (category === 'Appeal' ? '107' : '73'),
      taxPeriod: taxPeriod || matched?.taxPeriod,
      issuingAuthority: cleanStr(
        rawCase.issuingAuthority ||
          latestOrder?.parsed?.issuingAuthority ||
          latestNotice?.parsed?.issuingAuthority ||
          matched?.issuingAuthority ||
          ''
      ),
      issuedDate: issuedFinal,
      dueDate: dueIso || issuedFinal,
      filedDate:
        maxIsoDate(category === 'Appeal' ? appealFiledIso : '', replyFiledIso, matched?.filedDate) ||
        (finalStatus === 'Filed' && !matched?.filedDate ? caseMaxEventIso : matched?.filedDate) ||
        undefined,
      replyReferenceNo: replyReferenceNo || matched?.replyReferenceNo || undefined,
      orderDate:
        maxIsoDate(orderIso, matched?.orderDate) ||
        ((finalStatus === 'Drop' || finalStatus === 'Demand') && !matched?.orderDate
          ? caseMaxEventIso
          : matched?.orderDate) ||
        undefined,
      oioRefNo:
        (category === 'Appeal'
          ? cleanStr(
              rawCase.oioRefNo ||
                bodyParsed?.oioRefNo ||
                latestAppeal?.parsed?.oioRefNo ||
                referencedNoticeRefs.find(r => r !== referenceNo && /^ZD/i.test(r)) ||
                matched?.oioRefNo ||
                ''
            )
          : cleanStr(oioRefNo || latestAppeal?.parsed?.oioRefNo || matched?.oioRefNo || '')) || undefined,
      oioDate:
        (category === 'Appeal'
          ? maxIsoDate(rawCase.oioDate, bodyParsed?.oioDate, latestAppeal?.parsed?.oioDate, matched?.oioDate)
          : maxIsoDate(orderIso, latestAppeal?.parsed?.oioDate, matched?.oioDate)) || undefined,
      previousNoticeRef: cleanStr(matched?.previousNoticeRef || '') || undefined,
      _referencedNoticeRefs: referencedNoticeRefs.length > 0 ? referencedNoticeRefs : undefined,
      _isAppealHearingNotice: rawCase.isAppealHearingNotice ? true : undefined,
      hearingDate: maxIsoDate(latestHearingIso, matched?.hearingDate) || undefined,
      taxAmount:
        parseNumericAmount(latestOrder?.raw?.taxAmount) ??
        latestOrder?.parsed?.taxAmount ??
        matched?.taxAmount,
      interestAmount:
        parseNumericAmount(latestOrder?.raw?.interestAmount) ??
        latestOrder?.parsed?.interestAmount ??
        matched?.interestAmount,
      penaltyAmount:
        parseNumericAmount(latestOrder?.raw?.penaltyAmount) ??
        latestOrder?.parsed?.penaltyAmount ??
        matched?.penaltyAmount,
      totalDemandAmount:
        parseNumericAmount(latestOrder?.raw?.totalDemandAmount) ??
        parseNumericAmount(rawCase.demandAmount) ??
        latestOrder?.parsed?.totalDemandAmount ??
        latestNotice?.parsed?.totalDemandAmount ??
        matched?.totalDemandAmount,
      preDepositAmount:
        latestOrder?.parsed?.preDepositAmount ?? matched?.preDepositAmount,
      portalStatus: portalStatusRaw || matched?.portalStatus,
      portalLastEventDate: caseMaxEventIso || matched?.portalLastEventDate || issuedFinal,
    };

    const intimationPdf = latestIntimation?.raw?.pdfBase64 || '';
    const intimationPdfName =
      cleanStr(latestIntimation?.raw?.fileName) || `${merged.referenceNo}_Intimation.pdf`;
    const noticePdf = latestNotice?.raw?.pdfBase64 || '';
    const noticePdfName = cleanStr(latestNotice?.raw?.fileName) || `${merged.referenceNo}_Notice.pdf`;
    const replyPdf = latestReply?.raw?.pdfBase64 || (category === 'Appeal' ? latestAppeal?.raw?.pdfBase64 || '' : '');
    const replyPdfName =
      cleanStr(latestReply?.raw?.fileName || (category === 'Appeal' ? latestAppeal?.raw?.fileName : '')) ||
      `${replyReferenceNo || merged.referenceNo}_${category === 'Appeal' ? 'Appeal' : 'Reply'}.pdf`;
    const orderPdf = latestOrder?.raw?.pdfBase64 || '';
    const orderPdfName =
      cleanStr(latestOrder?.raw?.fileName) || `${oioRefNo || merged.referenceNo}_Order.pdf`;

    const latestHearingPdf =
      parsedHearings.map(p => p.raw).filter(r => r && r.pdfBase64).pop() || null;

    const preferSingleStagePdf = Boolean(rawCase.preferSingleStagePdf);
    if (preferSingleStagePdf) {
      if (orderPdf) {
        delete merged.intimationDocData;
        delete merged.intimationDocName;
        delete merged.noticeDocData;
        delete merged.noticeDocName;
        delete merged.replyDocData;
        delete merged.replyDocName;
        merged.orderDocData = orderPdf;
        merged.orderDocName = orderPdfName;
        merged.activeDocType = 'Order';
        merged.activeDocData = orderPdf;
        merged.activeDocName = orderPdfName;
        merged.activeDocSavedAt = new Date().toISOString();
        merged.noticeDocClearedForOrder = true;
        pdfAttachedCount++;
      } else {
        const chosenNoticePdf = noticePdf || intimationPdf || latestHearingPdf?.pdfBase64 || '';
        const chosenNoticeName = noticePdf
          ? noticePdfName
          : intimationPdf
            ? intimationPdfName
            : cleanStr(latestHearingPdf?.fileName) || `${merged.referenceNo}_Hearing_Notice.pdf`;
        delete merged.intimationDocData;
        delete merged.intimationDocName;
        delete merged.replyDocData;
        delete merged.replyDocName;
        if (chosenNoticePdf && (!(matched?.activeDocData || matched?._hasActiveDoc) || matched.activeDocType !== 'Order')) {
          merged.noticeDocData = chosenNoticePdf;
          merged.noticeDocName = chosenNoticeName;
          merged.activeDocType = 'Notice';
          merged.activeDocData = chosenNoticePdf;
          merged.activeDocName = chosenNoticeName;
          merged.activeDocSavedAt = new Date().toISOString();
          pdfAttachedCount++;
        } else if ((finalStatus === 'Drop' || finalStatus === 'Demand') && matched?.activeDocType === 'Notice') {
          delete merged.noticeDocData;
          delete merged.noticeDocName;
          merged.activeDocType = 'Order';
          merged.noticeDocClearedForOrder = true;
        }
      }
    } else {
      if (intimationPdf) {
        merged.intimationDocData = intimationPdf;
        merged.intimationDocName = intimationPdfName;
        pdfAttachedCount++;
      }
      if (noticePdf) {
        merged.noticeDocData = noticePdf;
        merged.noticeDocName = noticePdfName;
        pdfAttachedCount++;
      }
      if (replyPdf) {
        merged.replyDocData = replyPdf;
        merged.replyDocName = replyPdfName;
        pdfAttachedCount++;
      }
      if (orderPdf) {
        merged.orderDocData = orderPdf;
        merged.orderDocName = orderPdfName;
        merged.activeDocType = 'Order';
        merged.activeDocData = orderPdf;
        merged.activeDocName = orderPdfName;
        merged.activeDocSavedAt = new Date().toISOString();
        if (matched?.activeDocType === 'Notice') merged.noticeDocClearedForOrder = true;
        pdfAttachedCount++;
      } else if (noticePdf && (!(matched?.activeDocData || matched?._hasActiveDoc) || matched.activeDocType !== 'Order')) {
        merged.activeDocType = 'Notice';
        merged.activeDocData = noticePdf;
        merged.activeDocName = noticePdfName;
        merged.activeDocSavedAt = new Date().toISOString();
      } else if (intimationPdf && !(matched?.activeDocData || matched?._hasActiveDoc)) {
        merged.activeDocType = 'Notice';
        merged.activeDocData = intimationPdf;
        merged.activeDocName = intimationPdfName;
        merged.activeDocSavedAt = new Date().toISOString();
      } else if (replyPdf && !(matched?.activeDocData || matched?._hasActiveDoc)) {
        merged.activeDocType = 'Notice';
        merged.activeDocData = replyPdf;
        merged.activeDocName = replyPdfName;
        merged.activeDocSavedAt = new Date().toISOString();
      } else if ((finalStatus === 'Drop' || finalStatus === 'Demand') && matched?.activeDocType === 'Notice') {
        merged.activeDocType = 'Order';
        merged.noticeDocClearedForOrder = true;
      }
    }

    // Merge all multi-tab portal documents (Intimation, Notice, Reply, Hearing, Appeal, Order) without overwriting prior tabs
    const rawPortalDocs = Array.isArray(rawCase.portalDocuments) ? rawCase.portalDocuments : [];
    const existingPortalDocs = Array.isArray(matched?.portalDocuments) ? matched.portalDocuments : [];
    const combinedPortalDocs = preferSingleStagePdf && orderPdf
      ? existingPortalDocs.filter(d => d && d.tab === 'Order')
      : [...existingPortalDocs];
    const docKeys = new Set(combinedPortalDocs.map(d => `${d.tab}|${d.fileName || d.refNo || ''}`));
    for (const d of rawPortalDocs) {
      if (!d || (!d.pdfBase64 && !d.textContent)) continue;
      const keepPdfData = preferSingleStagePdf
        ? (orderPdf
            ? d.tab === 'Order'
            : (d.tab === 'Notice' || d.tab === 'Hearing' || (!noticePdf && d.tab === 'Intimation')))
        : true;
      const effectivePdf = keepPdfData ? (d.pdfBase64 || undefined) : undefined;
      if (preferSingleStagePdf && !effectivePdf && !d.textContent) continue;
      const key = `${d.tab || 'Notice'}|${d.fileName || d.refNo || ''}`;
      if (docKeys.has(key)) {
        const idx = combinedPortalDocs.findIndex(x => `${x.tab}|${x.fileName || x.refNo || ''}` === key);
        if (idx >= 0 && !combinedPortalDocs[idx].dataUrl && !combinedPortalDocs[idx]._hasDataUrl && effectivePdf) {
          combinedPortalDocs[idx] = {
            ...combinedPortalDocs[idx],
            dataUrl: effectivePdf,
            fileName: d.fileName || combinedPortalDocs[idx].fileName,
          };
        }
        continue;
      }
      docKeys.add(key);
      combinedPortalDocs.push({
        tab: d.tab || 'Notice',
        title: cleanStr(d.title || d.tab || 'Document'),
        refNo: cleanStr(d.refNo),
        date: normalizeGstDateToISO(d.date) || undefined,
        fileName: cleanStr(d.fileName),
        dataUrl: effectivePdf,
        textSummary: cleanStr(d.textContent).slice(0, 600) || undefined,
      });
    }
    if (combinedPortalDocs.length > 0) {
      merged.portalDocuments = combinedPortalDocs.map(d => {
        if (!d || typeof d !== 'object') return d;
        const { _hasDataUrl: _drop, ...clean } = d;
        return clean;
      });
    } else if (latestAppeal?.raw?.textContent && !merged.caseHistory) {
      merged.caseHistory = cleanStr(latestAppeal.raw.textContent).slice(0, 600);
    }

    const summaryTag = `[GST Portal Sync ${caseMaxEventIso || new Date().toISOString().split('T')[0]}] ${
      rawCase.description || formType || merged.status
    }`.trim();
    if (!matched?.remarks || !String(matched.remarks).includes(summaryTag)) {
      merged.remarks = matched?.remarks ? `${matched.remarks}\n${summaryTag}` : summaryTag;
    }

    // Remove temporary compaction flags & empty undefined fields cleanly
    delete merged._hasActiveDoc;
    delete merged._hasNoticeDoc;
    delete merged._hasReplyDoc;
    delete merged._hasOrderDoc;
    delete merged._hasIntimationDoc;
    Object.keys(merged).forEach(k => {
      if (merged[k] === undefined || merged[k] === '') delete merged[k];
    });

    if (alreadyQueuedIdx !== undefined && recordsToSave[alreadyQueuedIdx]) {
      // Merge in-place into already queued save entry — NEVER push a duplicate Notice or Appeal!
      const prevEntry = recordsToSave[alreadyQueuedIdx];
      const prevRec = prevEntry.record;
      const combinedMerged = {
        ...prevRec,
        ...merged,
        id: prevRec.id || merged.id,
        referenceNo: prevRec.referenceNo || merged.referenceNo,
        issuedDate: maxIsoDate(prevRec.issuedDate) ? (prevRec.issuedDate <= (merged.issuedDate || '9999') ? prevRec.issuedDate : merged.issuedDate) : merged.issuedDate,
        filedDate: maxIsoDate(prevRec.filedDate, merged.filedDate) || undefined,
        hearingDate: maxIsoDate(prevRec.hearingDate, merged.hearingDate) || undefined,
        orderDate: maxIsoDate(prevRec.orderDate, merged.orderDate) || undefined,
        status: (STATUS_STAGE_ORDER[prevRec.status] || 1) >= (STATUS_STAGE_ORDER[merged.status] || 1) ? prevRec.status : merged.status,
      };
      Object.keys(combinedMerged).forEach(k => {
        if (combinedMerged[k] === undefined || combinedMerged[k] === '') delete combinedMerged[k];
      });
      prevEntry.record = combinedMerged;
      prevEntry.hasOrderStage = Boolean(prevEntry.hasOrderStage || hasOrderEvidence);
      if (prevEntry.hasOrderStage) {
        prevEntry.suggestedOrderOutcome = combinedMerged.status === 'Drop' ? 'Drop' : 'Demand';
      }
      prevEntry.dueDateUpdated = Boolean(prevEntry.dueDateUpdated || dueDateUpdated);
      prevEntry.newDueDate = combinedMerged.dueDate || prevEntry.newDueDate;

      const wIdx = workingRecords.findIndex(w => w === prevRec || w === matched);
      if (wIdx >= 0) workingRecords[wIdx] = combinedMerged;
      registerQueuedKeys(combinedMerged, alreadyQueuedIdx, combinedMerged.category);
    } else {
      const qIdx = recordsToSave.length;
      recordsToSave.push({
        action: matched ? 'update' : 'create',
        record: merged,
        matchConfidence: matched ? matchInfo?.confidence || 'exact' : 'new',
        matchReason: matched
          ? matchInfo?.reason || 'Matched existing notice'
          : hasOrderEvidence
            ? 'New Order (no existing Notice linked automatically — select one if related)'
            : category === 'Appeal'
              ? 'New GST Appeal'
              : 'New Notice / Intimation',
        matchedNoticeSummary: matched
          ? {
              id: matched.id,
              referenceNo: matched.referenceNo,
              formType: matched.formType,
              issuedDate: matched.issuedDate,
              dueDate: matched.dueDate,
              section: matched.section,
              taxPeriod: matched.taxPeriod,
              status: matched.status,
            }
          : null,
        hasOrderStage: hasOrderEvidence,
        suggestedOrderOutcome: hasOrderEvidence
          ? incomingTargetStatus === 'Drop'
            ? 'Drop'
            : 'Demand'
          : undefined,
        dueDateUpdated,
        previousDueDate: matched?.dueDate || '',
        newDueDate: merged.dueDate || '',
      });

      registerQueuedKeys(merged, qIdx, merged.category || category);

      // Update workingRecords in-memory so subsequent tabs (e.g. Intimations + Main Notices)
      // in the exact same sync pass merge into this record without duplicates!
      if (matched) {
        const idx = workingRecords.indexOf(matched);
        if (idx >= 0) workingRecords[idx] = merged;
        updatedCount++;
      } else {
        workingRecords.push(merged);
        createdCount++;
      }
    }

    if (caseMaxEventIso) syncedDates.push(caseMaxEventIso);
  }

  const mergeDocsUnique = (destDocs = [], srcDocs = []) => {
    const out = Array.isArray(destDocs) ? [...destDocs] : [];
    const seen = new Set(out.map(d => `${d.tab}|${d.fileName || d.refNo || ''}`));
    for (const d of srcDocs) {
      if (!d) continue;
      const key = `${d.tab || 'Notice'}|${d.fileName || d.refNo || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(d);
    }
    return out;
  };

  // Pass 1.5A: Absorb standalone "Appeal Hearing Notice" items into their matching Appeal (by ARN or FY)
  // so Appeal Hearing Date is filled directly and no duplicate Notice row is added!
  const hearingIndicesToRemove = new Set();
  for (let i = 0; i < recordsToSave.length; i++) {
    const item = recordsToSave[i];
    const hRec = item?.record;
    if (!hRec || !hRec._isAppealHearingNotice) continue;
    const hFy = normalizeGstFinancialYear(hRec.taxPeriod);
    const hTokens = new Set(
      [hRec.arn, hRec.replyReferenceNo, hRec.referenceNo, ...(hRec._referencedNoticeRefs || [])]
        .map(x => cleanStr(x).toUpperCase())
        .filter(Boolean)
    );
    const targetAppealEntry = recordsToSave.find(
      x =>
        x !== item &&
        x.record?.category === 'Appeal' &&
        ([x.record.arn, x.record.replyReferenceNo, x.record.referenceNo].some(tok => tok && hTokens.has(cleanStr(tok).toUpperCase())) ||
          (hFy && normalizeGstFinancialYear(x.record.taxPeriod) === hFy))
    );
    if (targetAppealEntry) {
      const aRec = targetAppealEntry.record;
      aRec.hearingDate = maxIsoDate(aRec.hearingDate, hRec.hearingDate, hRec.issuedDate) || aRec.hearingDate;
      const hDocs = (Array.isArray(hRec.portalDocuments) ? hRec.portalDocuments : []).map(d => ({ ...d, tab: 'Hearing' }));
      if (hDocs.length > 0) aRec.portalDocuments = mergeDocsUnique(aRec.portalDocuments, hDocs);
      hearingIndicesToRemove.add(i);
      if (item.action === 'create') createdCount = Math.max(0, createdCount - 1);
      else updatedCount = Math.max(0, updatedCount - 1);
    }
  }
  if (hearingIndicesToRemove.size > 0) {
    for (let idx = recordsToSave.length - 1; idx >= 0; idx--) {
      if (hearingIndicesToRemove.has(idx)) recordsToSave.splice(idx, 1);
    }
  }

  // Pass 1.5B: Consolidate Sec 61 (ASMT-10 WITHOUT Order or "Recommended to 73") -> Sec 73/74 (DRC-01) for SAME Financial Year (FY)
  // so a Sec 61 scrutiny notice escalated to Sec 73 in the same FY is NOT created twice!
  const isSec61NoOrder = (rec) => {
    if (!rec || (rec.category || 'Notice') !== 'Notice') return false;
    const secNorm = normalizeSectionToken(rec.section);
    const is61 = secNorm === '61' || /ASMT-?1[01]/i.test(`${rec.formType || ''} ${rec.referenceNo || ''}`);
    if (!is61) return false;
    if (/\brecommend(?:ed|ation)?\b.*\b(?:73|74|adjudicat|drc-?01)\b/i.test(`${rec.remarks || ''} ${rec.portalStatus || ''}`)) {
      return true;
    }
    const hasFinalOrder = Boolean(
      rec.orderDate ||
        rec.orderDocData ||
        rec.status === 'Drop' ||
        rec.status === 'Demand' ||
        /ASMT-?12/i.test(rec.formType || '')
    );
    return !hasFinalOrder;
  };
  const isSec73Or74 = (rec) => {
    if (!rec || (rec.category || 'Notice') !== 'Notice') return false;
    const secNorm = normalizeSectionToken(rec.section);
    return secNorm === '73' || secNorm === '74' || /DRC-?01/i.test(`${rec.formType || ''}`);
  };

  const mergedSec61Indices = new Set();
  for (let i = 0; i < recordsToSave.length; i++) {
    const item61 = recordsToSave[i];
    const rec61 = item61?.record;
    if (!isSec61NoOrder(rec61)) continue;
    const fy61 = normalizeGstFinancialYear(rec61.taxPeriod);
    if (!fy61) continue;

    const d61Issued = normalizeGstDateToISO(rec61.issuedDate);
    const d61Due = normalizeGstDateToISO(rec61.dueDate) || d61Issued;
    const isAfterSec61Timeline = (r73) => {
      const d73 = normalizeGstDateToISO(r73?.issuedDate || r73?.oioDate);
      if (!d73 || !d61Issued) return true;
      return d73 >= d61Issued;
    };
    const sortBySec61Match = (list) =>
      [...list].sort((a, b) => {
        const ra = a?.record || a;
        const rb = b?.record || b;
        const da = normalizeGstDateToISO(ra?.issuedDate || '');
        const db = normalizeGstDateToISO(rb?.issuedDate || '');
        const pa = d61Due && da && da >= d61Due ? 1 : 0;
        const pb = d61Due && db && db >= d61Due ? 1 : 0;
        if (pa !== pb) return pb - pa;
        return da.localeCompare(db);
      });

    // Look for a matching Sec 73/74 Notice (DRC-01) in SAME client, SAME Tax Period (FY), issued after Sec 61
    const candidates73Save = sortBySec61Match(
      recordsToSave.filter(
        (s, j) =>
          j !== i &&
          !mergedSec61Indices.has(j) &&
          isSec73Or74(s?.record) &&
          (!clientId || !s.record.clientId || s.record.clientId === clientId) &&
          normalizeGstFinancialYear(s.record.taxPeriod) === fy61 &&
          isAfterSec61Timeline(s.record)
      )
    );
    const target73Save = candidates73Save[0] || null;
    const candidates73Existing = !target73Save
      ? sortBySec61Match(
          workingRecords.filter(
            w =>
              w &&
              w !== rec61 &&
              isSec73Or74(w) &&
              (!clientId || !w.clientId || w.clientId === clientId) &&
              normalizeGstFinancialYear(w.taxPeriod) === fy61 &&
              isAfterSec61Timeline(w)
          )
        )
      : [];
    const target73Existing = candidates73Existing[0] || null;

    const target73Rec = target73Save?.record || target73Existing || null;
    if (!target73Rec) continue;

    const mergeInto73 = {
      ...target73Rec,
      previousNoticeRef: target73Rec.previousNoticeRef || rec61.referenceNo,
      previousNoticeSection: target73Rec.previousNoticeSection || '61',
      intimationDocData: target73Rec.intimationDocData || rec61.noticeDocData || rec61.intimationDocData,
      intimationDocName: target73Rec.intimationDocName || rec61.noticeDocName || rec61.intimationDocName,
      portalDocuments: mergeDocsUnique(target73Rec.portalDocuments, [
        ...(Array.isArray(rec61.portalDocuments) ? rec61.portalDocuments : []),
        ...(rec61.noticeDocData
          ? [{ tab: 'Intimation', title: `Sec 61 ASMT-10 (${rec61.referenceNo})`, refNo: rec61.referenceNo, date: rec61.issuedDate, fileName: rec61.noticeDocName || `${rec61.referenceNo}_ASMT10.pdf`, dataUrl: rec61.noticeDocData }]
          : []),
        ...(rec61.replyDocData
          ? [{ tab: 'Reply', title: `Sec 61 Reply (${rec61.referenceNo})`, refNo: rec61.replyReferenceNo || rec61.referenceNo, date: rec61.filedDate, fileName: rec61.replyDocName || `${rec61.referenceNo}_ASMT11.pdf`, dataUrl: rec61.replyDocData }]
          : []),
      ]),
      remarks: [
        target73Rec.remarks,
        `Merged Sec 61 ASMT-10 (${rec61.referenceNo || 'Sec 61'}${rec61.issuedDate ? `, Notice ${rec61.issuedDate}` : ''}${rec61.dueDate ? `, Due ${rec61.dueDate}` : ''}${rec61.filedDate ? `, Reply ${rec61.filedDate}` : ''}) into Sec 73 (${target73Rec.referenceNo || 'DRC-01'}) for Tax Period FY ${fy61}.`,
      ]
        .filter(Boolean)
        .join('\n'),
    };
    Object.keys(mergeInto73).forEach(k => {
      if (mergeInto73[k] === undefined || mergeInto73[k] === '') delete mergeInto73[k];
    });

    if (target73Save) {
      target73Save.record = mergeInto73;
      target73Save.consolidatedFromSec61 = true;
      target73Save.matchReason = `${target73Save.matchReason ? `${target73Save.matchReason} • ` : ''}Consolidated Sec 61 (${rec61.referenceNo}) -> Sec 73 (Same FY ${fy61})`;
    } else {
      recordsToSave.push({
        action: 'update',
        record: mergeInto73,
        matchConfidence: 'exact',
        matchReason: `Consolidated Sec 61 (${rec61.referenceNo}) -> Sec 73 (${target73Rec.referenceNo}) for FY ${fy61}`,
        matchedNoticeSummary: {
          id: target73Rec.id,
          referenceNo: target73Rec.referenceNo,
          formType: target73Rec.formType,
          issuedDate: target73Rec.issuedDate,
          dueDate: target73Rec.dueDate,
          section: target73Rec.section,
          taxPeriod: target73Rec.taxPeriod,
          status: target73Rec.status,
        },
        hasOrderStage: Boolean(mergeInto73.orderDate || mergeInto73.status === 'Drop' || mergeInto73.status === 'Demand'),
        consolidatedFromSec61: true,
        dueDateUpdated: false,
      });
      updatedCount++;
    }

    mergedSec61Indices.add(i);
    if (item61.action === 'create') createdCount = Math.max(0, createdCount - 1);
    else updatedCount = Math.max(0, updatedCount - 1);
  }
  if (mergedSec61Indices.size > 0) {
    for (let idx = recordsToSave.length - 1; idx >= 0; idx--) {
      if (mergedSec61Indices.has(idx)) recordsToSave.splice(idx, 1);
    }
  }

  // Pass 2: Bidirectionally merge & cross-link fetched Appeals <-> Parent Notices/OIOs
  // so Notice, Reply, OIO Order, APL-01, Hearings, and APL-04 Order stay properly connected!
  const noticePool = [];
  const seenPoolObjs = new Set();
  for (const r of [...recordsToSave.map(s => s.record), ...workingRecords]) {
    if (!r || typeof r !== 'object' || seenPoolObjs.has(r)) continue;
    if ((r.category || 'Notice') !== 'Notice') continue;
    seenPoolObjs.add(r);
    noticePool.push(r);
  }

  for (const saveItem of recordsToSave) {
    const appealRec = saveItem?.record;
    if (!appealRec || appealRec.category !== 'Appeal') continue;

    const refTokens = new Set(
      [
        appealRec.oioRefNo,
        appealRec.previousNoticeRef,
        appealRec.demandId,
        ...(Array.isArray(appealRec._referencedNoticeRefs) ? appealRec._referencedNoticeRefs : []),
      ]
        .map(x => cleanStr(x).toUpperCase())
        .filter(x => x && x.length >= 4 && x !== cleanStr(appealRec.referenceNo).toUpperCase())
    );

    let parentNotice = null;
    if (refTokens.size > 0) {
      parentNotice = noticePool.find(n => {
        if (clientId && n.clientId && n.clientId !== clientId) return false;
        const nTokens = [n.referenceNo, n.oioRefNo, n.caseId, n.caseNo, n.demandId, n.arn]
          .map(x => cleanStr(x).toUpperCase())
          .filter(Boolean);
        return nTokens.some(t => refTokens.has(t));
      }) || null;
    }

    if (!parentNotice && appealRec.oioDate) {
      const dateMatches = noticePool.filter(
        n =>
          (!clientId || !n.clientId || n.clientId === clientId) &&
          (normalizeGstDateToISO(n.orderDate) === appealRec.oioDate || normalizeGstDateToISO(n.oioDate) === appealRec.oioDate)
      );
      if (dateMatches.length === 1) parentNotice = dateMatches[0];
    }

    // Match by normalized Financial Year (FY extracted from PDF / table) when ARN/OIO ref is missing!
    const appealFy = normalizeGstFinancialYear(appealRec.taxPeriod) || cleanStr(appealRec.taxPeriod);
    if (!parentNotice && appealFy) {
      const fyCandidates = noticePool.filter(n => {
        if (clientId && n.clientId && n.clientId !== clientId) return false;
        const nFy = normalizeGstFinancialYear(n.taxPeriod) || cleanStr(n.taxPeriod);
        return nFy && nFy.toLowerCase() === appealFy.toLowerCase();
      });
      if (fyCandidates.length === 1) {
        parentNotice = fyCandidates[0];
      } else if (fyCandidates.length > 1) {
        const amtMatch = appealRec.totalDemandAmount
          ? fyCandidates.find(
              n =>
                (n.totalDemandAmount && Math.abs(Number(n.totalDemandAmount) - Number(appealRec.totalDemandAmount)) <= 5) ||
                (appealRec.taxAmount && n.taxAmount && Math.abs(Number(n.taxAmount) - Number(appealRec.taxAmount)) <= 5)
            )
          : null;
        const demandOrdered = fyCandidates.filter(n => n.status === 'Demand' || n.oioRefNo || n.orderDate);
        parentNotice = amtMatch || (demandOrdered.length === 1 ? demandOrdered[0] : demandOrdered[0] || fyCandidates[0]);
      }
    }

    if (parentNotice) {
      appealRec.previousNoticeRef = parentNotice.referenceNo || appealRec.previousNoticeRef;
      appealRec.previousNoticeSection = appealRec.previousNoticeSection || parentNotice.section;
      appealRec.oioRefNo = appealRec.oioRefNo || parentNotice.oioRefNo || parentNotice.referenceNo;
      appealRec.oioDate = appealRec.oioDate || normalizeGstDateToISO(parentNotice.orderDate || parentNotice.oioDate) || undefined;
      if (appealRec.oioDate && (!appealRec.issuedDate || appealRec.issuedDate === appealRec.orderDate)) {
        appealRec.issuedDate = appealRec.oioDate;
      }
      appealRec.taxPeriod = appealRec.taxPeriod || parentNotice.taxPeriod;
      appealRec.demandId = appealRec.demandId || parentNotice.demandId;
      appealRec.taxAmount = appealRec.taxAmount ?? parentNotice.taxAmount;
      appealRec.interestAmount = appealRec.interestAmount ?? parentNotice.interestAmount;
      appealRec.penaltyAmount = appealRec.penaltyAmount ?? parentNotice.penaltyAmount;
      appealRec.totalDemandAmount = appealRec.totalDemandAmount ?? parentNotice.totalDemandAmount;
      if (!appealRec.noticeDocData && parentNotice.noticeDocData) {
        appealRec.noticeDocData = parentNotice.noticeDocData;
        appealRec.noticeDocName = parentNotice.noticeDocName;
      }

      const parentExtras = [...(Array.isArray(parentNotice.portalDocuments) ? parentNotice.portalDocuments : [])];
      if (parentNotice.noticeDocData) {
        parentExtras.push({
          tab: 'Notice',
          title: `Original Notice (${parentNotice.referenceNo || 'SCN'})`,
          refNo: parentNotice.referenceNo,
          date: parentNotice.issuedDate,
          fileName: parentNotice.noticeDocName || `${parentNotice.referenceNo}_Notice.pdf`,
          dataUrl: parentNotice.noticeDocData,
        });
      }
      if (parentNotice.orderDocData) {
        parentExtras.push({
          tab: 'Order',
          title: `Impugned OIO (${parentNotice.oioRefNo || parentNotice.referenceNo || 'Order'})`,
          refNo: parentNotice.oioRefNo || parentNotice.referenceNo,
          date: parentNotice.orderDate,
          fileName: parentNotice.orderDocName || `${parentNotice.oioRefNo || parentNotice.referenceNo}_OIO.pdf`,
          dataUrl: parentNotice.orderDocData,
        });
      }
      const mergedAppealDocs = mergeDocsUnique(appealRec.portalDocuments, parentExtras);
      if (mergedAppealDocs.length > 0) appealRec.portalDocuments = mergedAppealDocs;

      saveItem.linkedNoticeSummary = {
        id: parentNotice.id,
        referenceNo: parentNotice.referenceNo,
        oioRefNo: appealRec.oioRefNo || parentNotice.oioRefNo,
        formType: parentNotice.formType,
        issuedDate: parentNotice.issuedDate,
        orderDate: parentNotice.orderDate,
        section: parentNotice.section,
        taxPeriod: parentNotice.taxPeriod,
        status: parentNotice.status,
      };
      if (!String(saveItem.matchReason || '').includes(parentNotice.referenceNo || '')) {
        saveItem.matchReason = `${saveItem.matchReason ? `${saveItem.matchReason} • ` : ''}Merged Notice ${parentNotice.referenceNo}${appealRec.oioRefNo ? ` (OIO ${appealRec.oioRefNo})` : ''}`;
      }

      // Enrich queued parent Notice with Appeal ARN / Order-in-Appeal Date if that Notice is in the current save batch
      const queuedParentSave = recordsToSave.find(
        x => x.record === parentNotice || (parentNotice.id && x.record?.id === parentNotice.id)
      );
      if (queuedParentSave) {
        const nRec = queuedParentSave.record;
        nRec.aioArn = nRec.aioArn || appealRec.arn || appealRec.replyReferenceNo || appealRec.referenceNo;
        nRec.aioDate = maxIsoDate(nRec.aioDate, appealRec.orderDate, appealRec.filedDate) || nRec.aioDate;
        const appealDocs = Array.isArray(appealRec.portalDocuments)
          ? appealRec.portalDocuments.filter(d => d.tab === 'Appeal' || d.tab === 'Hearing' || d.tab === 'Order')
          : [];
        if (appealDocs.length > 0) {
          nRec.portalDocuments = mergeDocsUnique(nRec.portalDocuments, appealDocs);
        }
      }
    }
  }

  // Strict target isolation: when fetching one specific Notice/Appeal, keep ONLY entries matching that target!
  if (targetNotice && (targetNotice.id || targetNotice.referenceNo)) {
    const targetId = cleanStr(targetNotice.id);
    const targetRefTokens = new Set(
      [
        targetNotice.referenceNo,
        targetNotice.caseNo,
        targetNotice.arn,
        targetNotice.oioRefNo,
        targetNotice.replyReferenceNo,
        targetNotice.demandId,
      ]
        .map(x => cleanStr(x).toUpperCase())
        .filter(x => x && x.length >= 4)
    );
    const directMatches = recordsToSave.filter(saveItem => {
      const rec = saveItem?.record;
      if (!rec) return false;
      if (targetId && (rec.id === targetId || saveItem.matchedNoticeSummary?.id === targetId)) return true;
      const recTokens = [rec.referenceNo, rec.caseId, rec.caseNo, rec.arn, rec.oioRefNo, rec.replyReferenceNo, rec.demandId]
        .map(x => cleanStr(x).toUpperCase())
        .filter(Boolean);
      return recTokens.some(t => targetRefTokens.has(t));
    });
    if (directMatches.length > 0) {
      recordsToSave.length = 0;
      recordsToSave.push(...directMatches);
    } else if (recordsToSave.length > 1) {
      const sameCatOnly = recordsToSave.filter(s => (s.record?.category || 'Notice') === (targetNotice.category || scopeCategory));
      const picked = (sameCatOnly.length > 0 ? sameCatOnly : recordsToSave).slice(0, 1);
      recordsToSave.length = 0;
      recordsToSave.push(...picked);
    }
  }

  for (const saveItem of recordsToSave) {
    if (saveItem?.record) {
      if ('_referencedNoticeRefs' in saveItem.record) delete saveItem.record._referencedNoticeRefs;
      if ('_isAppealHearingNotice' in saveItem.record) delete saveItem.record._isAppealHearingNotice;
    }
  }

  const nextSyncDate = maxIsoDate(cutoffIso, ...syncedDates);

  const candidateOldNotices = (Array.isArray(existingRecords) ? existingRecords : [])
    .filter(r => !clientId || r.clientId === clientId)
    .map(r => ({
      id: r.id,
      referenceNo: r.referenceNo,
      formType: r.formType,
      section: r.section,
      taxPeriod: r.taxPeriod,
      issuedDate: r.issuedDate,
      dueDate: r.dueDate,
      status: r.status,
      category: r.category,
    }));

  return {
    recordsToSave,
    skippedItems,
    candidateOldNotices,
    stats: {
      totalPortalCases: rawCases.length,
      createdCount,
      updatedCount,
      skippedCount,
      pdfAttachedCount,
      dueDatesUpdatedCount: recordsToSave.filter(x => x.dueDateUpdated).length,
      previousSyncDate: cutoffIso || '',
      nextSyncDate: nextSyncDate || cutoffIso || new Date().toISOString().split('T')[0],
    },
  };
}

/**
 * POST /api/gst/normalize-notices-sync
 * Normalizes, deduplicates, links (Notice -> Reply -> Order), and incremental-date-filters
 * GST Notices/Orders captured by the Chrome/Edge Extension.
 */
export async function normalizeGstNoticesSyncPayload(req, res) {
  try {
    const extracted = req.body?.extracted || {};
    const existingRecords = Array.isArray(req.body?.existingRecords) ? req.body.existingRecords : [];
    const client = req.body?.client || null;
    const fallbackInput = req.body?.fallbackInput || {};

    const result = await reconcilePortalNoticeCases({
      extracted,
      existingRecords,
      client,
      fallbackInput,
    });

    return res.json({ data: result });
  } catch (err) {
    console.error('[GST Normalize Notices Sync Error]:', err);
    return res.status(500).json({
      error: err?.message || 'Failed to normalize GST Notices/Orders sync payload.',
    });
  }
}
