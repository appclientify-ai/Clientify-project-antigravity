import {
  normalizeGstDateToISO,
  normalizeGstFinancialYear,
  parseLitigationDocumentText,
} from '../../../shared/gstPortalParser.js';
import { buildParentNoticeAppealReliefPatch } from '../../../shared/litigationHelpers.js';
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

function mergeCaseHistoryLines(existingText, newLines = []) {
  const existing = String(existingText || '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  const out = [...existing];
  const seenNorm = new Set(existing.map(l => l.replace(/^•\s*/, '').toLowerCase()));
  for (const rawLine of newLines) {
    const clean = cleanStr(rawLine);
    if (!clean) continue;
    const norm = clean.replace(/^•\s*/, '').toLowerCase();
    if (seenNorm.has(norm)) continue;
    seenNorm.add(norm);
    out.push(clean.startsWith('•') ? clean : `• ${clean}`);
  }
  return out.join('\n');
}

function buildTimelineLinesFromDates({
  sec61Ref = '',
  sec61Issued = '',
  sec61Due = '',
  sec61Reply = '',
  intimationRef = '',
  intimationDate = '',
  noticeForm = '',
  noticeRef = '',
  noticeIssued = '',
  noticeDue = '',
  replyDate = '',
  replyRef = '',
  hearingDates = [],
  orderDate = '',
  orderRef = '',
  orderStatus = '',
  isAppeal = false,
  priorNoticeDate = '',
  priorReplyDate = '',
  priorReplyRef = '',
  oioDate = '',
  oioRef = '',
  appealFiledDate = '',
  appealArn = '',
  appealOrderDate = '',
  appealOrderRef = '',
  appealStatus = '',
} = {}) {
  const lines = [];
  if (sec61Issued || sec61Reply) {
    lines.push(
      `Sec 61 Scrutiny (${sec61Ref || 'ASMT-10'}): Notice ${sec61Issued || '—'}${sec61Due ? `, Due ${sec61Due}` : ''}${sec61Reply ? `, Reply ${sec61Reply}` : ''}`
    );
  }
  if (intimationDate && intimationDate !== noticeIssued) {
    lines.push(`Intimation (DRC-01A/ASMT-10${intimationRef ? ` • ${intimationRef}` : ''}): ${intimationDate}`);
  }
  if (!isAppeal && noticeIssued) {
    lines.push(
      `Notice Issued (${noticeForm || 'SCN'}${noticeRef ? ` • ${noticeRef}` : ''}): ${noticeIssued}${noticeDue ? ` (Due: ${noticeDue})` : ''}`
    );
  }
  if (!isAppeal && replyDate) {
    lines.push(`Reply Filed${replyRef ? ` (${replyRef})` : ''}: ${replyDate}`);
  }
  if (isAppeal && (priorNoticeDate || priorReplyDate || noticeRef)) {
    lines.push(
      `Original Notice${noticeRef ? ` (${noticeRef})` : ''}: Issued ${priorNoticeDate || '—'}${priorReplyDate ? `, Reply ${priorReplyDate}${priorReplyRef ? ` (${priorReplyRef})` : ''}` : ''}`
    );
  }
  const uniqHearings = Array.from(new Set((hearingDates || []).map(d => normalizeGstDateToISO(d)).filter(Boolean))).sort();
  for (const hd of uniqHearings) {
    lines.push(`${isAppeal ? 'Appeal Personal Hearing' : 'Personal Hearing'}: ${hd}`);
  }
  if (!isAppeal && orderDate) {
    lines.push(`Order / OIO Passed${orderRef ? ` (${orderRef})` : ''}: ${orderDate}${orderStatus ? ` • ${orderStatus}` : ''}`);
  }
  if (isAppeal && (oioDate || oioRef)) {
    lines.push(`Impugned OIO Order${oioRef ? ` (${oioRef})` : ''}: ${oioDate || '—'}`);
  }
  if (appealFiledDate) {
    lines.push(`Appeal Filed (APL-01${appealArn ? ` • ${appealArn}` : ''}): ${appealFiledDate}`);
  }
  if (isAppeal && orderDate) {
    lines.push(`Appeal Order (APL-04${appealOrderRef ? ` • ${appealOrderRef}` : ''}): ${orderDate}${appealStatus ? ` • ${appealStatus}` : ''}`);
  } else if (!isAppeal && appealOrderDate && appealOrderDate !== appealFiledDate) {
    lines.push(`Appeal Order (APL-04${appealOrderRef ? ` • ${appealOrderRef}` : ''}): ${appealOrderDate}${appealStatus ? ` • ${appealStatus}` : ''}`);
  }
  return lines;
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

function isStrictGstinRefId(val) {
  const s = cleanStr(val).toUpperCase();
  if (!s || s.length < 6 || /\s/.test(s)) return false;
  if (s.startsWith('PORTAL-') || /^ROW-/.test(s)) return false;
  if (
    /^(?:NA|-?N\/A-?|NIL|NONE|PENDING|REPLY|NOTICE|ORDERS?|DROP|ADJOURN(?:MENT)?|INTIMATION|APPEALS?|HEARING|APPLICATIONS?|REMINDER|STATUS)$/i.test(
      s
    )
  ) {
    return false;
  }
  if (/^(?:ASMT|DRC|APL|GSTR|MOV|ADT|REG|RFD)-?\d+[A-Z]?$/i.test(s)) return false;
  return /(?:.*\d){3,}/.test(s);
}

function isPlaceholderNoRecordEntry(obj) {
  if (!obj || typeof obj !== 'object') return true;
  if (obj.pdfBase64 && /^data:|^JVBERi/i.test(String(obj.pdfBase64))) return false;
  const combined = cleanStr(
    `${obj.remarks || ''} ${obj.textContent || ''} ${obj.description || ''} ${obj.referenceNo || ''} ${obj.arn || ''}`
  );
  if (/\bno\s+(?:matching\s+)?records?\s+found\b|\bno\s+data\s+(?:found|available)\b/i.test(combined)) {
    const hasRealRef = isStrictGstinRefId(obj.arn) || isStrictGstinRefId(obj.referenceNo);
    const hasExplicitDate = Boolean(
      normalizeGstDateToISO(obj.filedDate || obj.orderDate || obj.hearingDate || obj.issuedDate)
    );
    if (!hasRealRef && !hasExplicitDate) return true;
  }
  return false;
}

function hasCaseOrFyConflict(a, b) {
  if (!a || !b) return false;
  if ((a.category || 'Notice') === 'Appeal' || (b.category || 'Notice') === 'Appeal') {
    if ((a.category || 'Notice') !== (b.category || 'Notice')) return false;
  }
  const fyA = normalizeGstFinancialYear(a.taxPeriod);
  const fyB = normalizeGstFinancialYear(b.taxPeriod);
  if (fyA && fyB && fyA !== fyB) return true;
  const cidA = cleanStr(a.caseId || a.caseNo).toUpperCase();
  const cidB = cleanStr(b.caseId || b.caseNo).toUpperCase();
  if (/^(?:AD|AP|AC|EN)\d{2}/i.test(cidA) && /^(?:AD|AP|AC|EN)\d{2}/i.test(cidB) && cidA !== cidB) {
    return true;
  }
  return false;
}

function docDedupSignature(doc) {
  if (!doc || typeof doc !== 'object') return '';
  const tab = cleanStr(doc.tab || 'Notice');
  const fn = cleanStr(doc.fileName || '').toUpperCase();
  const dIso = normalizeGstDateToISO(doc.date) || '';
  const isGenericFn = !fn || /^(?:GST_DOCUMENT|DOCUMENT|ORDER|NOTICE|REPLY|APPEAL)(?:_\d+)?\.PDF$/i.test(fn);
  if (!isGenericFn) {
    return `${tab}|FILE:${fn}|${dIso || cleanStr(doc.refNo || '').toUpperCase()}`;
  }
  const sum = cleanStr(doc.textSummary || doc.textContent || '');
  const attachPdfM = sum.match(/\b((?:SR|DOT|AMYDT|ADJDT|DRC07|APL04|MOV)[A-Z0-9_.-]+\.pdf)\b/i);
  if (attachPdfM?.[1]) return `${tab}|PDF:${attachPdfM[1].toUpperCase()}`;
  const zdInSum = sum.match(/\b(ZD\d{2}[0-9A-Z]{8,16}|(?:AA|AB|MA|MB)[0-9A-Z]{10,18})\b/i);
  if (zdInSum?.[1] && dIso) return `${tab}|REF:${zdInSum[1].toUpperCase()}|${dIso}`;
  return `${tab}|FN:${cleanStr(doc.fileName || doc.refNo || '').toUpperCase()}|${dIso}`;
}

function findMatchingLitigationRecord(records, clientId, keys, targetNotice = null) {
  const cleanUpper = v => cleanStr(v).toUpperCase();
  const isUsefulId = v => isStrictGstinRefId(v);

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
    if (hasCaseOrFyConflict(rec, keys)) continue;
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

      // Never probabilistically merge two different-section or different-FY proceedings
      if (!matchedId && ((keySec && recSec && keySec !== recSec) || (keyPeriod && recPeriod && keyPeriod !== recPeriod))) {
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
  const portalAndOrderHeaderText = [
    statusText,
    summaryText,
    ...orderObjs.map(o => `${o.formType || ''} ${o.statusText || ''} ${o.fileName || ''} ${(o.remarks || '').slice(0, 260)}`),
  ].join(' ');
  const combinedText = [
    statusText,
    summaryText,
    ...orderObjs.map(o => `${o.formType || ''} ${o.statusText || ''} ${o.fileName || ''} ${o.remarks || ''} ${o.textContent || ''}`),
  ].join(' ');

  const dropRegex =
    /\b(?:ASMT-?12|DRC-?05|DRPRC|order\s+of\s+acceptance|accepted\s+reply|reply\s+accepted|acceptance\s+of\s+reply|proceedings?\s+(?:are\s+|hereby\s+)?drop(?:ped)?|drop\s*(?:of\s*)?proceeding[s]?|order\s+(?:for|of)\s+drop(?:ping)?(?:\s+of)?\s+proceeding[s]?|demand\s+dropped|order\s+dropped|drop\s+order|dropped|no\s+further\s+action|satisfactory|appeal\s+allowed|relief\s+granted|complete\s+relief|set\s+aside|quashed|annulled|nil\s+demand|zero\s+demand)\b/i;
  const demandConfirmedRegex =
    /\b(?:demand\s*(?:order\s*)?(?:created|confirmed|sustained|upheld)|order\s+for\s+creation\s+of\s+demand|order\s+creating\s+demand|appeal\s+(?:rejected|dismissed|disallowed|disposed|partly\s+allowed|partially\s+allowed|remanded)|order\s+(?:confirmed|upheld|modified))\b/i;

  const authoritativePortalDrop = Boolean(
    dropRegex.test(portalAndOrderHeaderText) && !demandConfirmedRegex.test(portalAndOrderHeaderText)
  );
  if (authoritativePortalDrop) {
    return 'Drop';
  }

  const explicitOrderDemand = orderObjs
    .map(o => parseNumericAmount(o.totalDemandAmount))
    .find(v => v !== undefined && v > 0);
  const parsedDemand = parsedList.map(p => parseNumericAmount(p.totalDemandAmount)).find(v => v !== undefined && v > 0);

  const hasDropHint = Boolean(
    parsedList.some(p => p.suggestedStatus === 'Drop') || dropRegex.test(combinedText)
  );

  const hasDemandForm = Boolean(
    demandConfirmedRegex.test(combinedText) ||
    /DRC-?07|DRC-?08|APL-?04/i.test(combinedText) ||
    parsedList.some(p => /DRC-07|APL-04/i.test(p.formType || ''))
  );

  if (hasDropHint && !(explicitOrderDemand && hasDemandForm && !dropRegex.test(combinedText))) {
    return 'Drop';
  }
  if (hasDropHint && !demandConfirmedRegex.test(combinedText) && !(explicitOrderDemand && parsedDemand && hasDemandForm)) {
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
  const scopeCategory = ['Notice', 'Appeal', 'Both'].includes(fallbackInput?.scopeCategory)
    ? fallbackInput.scopeCategory
    : 'Notice';
  const targetNotice = fallbackInput?.targetNotice || null;
  const rawStoredNoticeDate =
    scopeCategory === 'Appeal'
      ? client?.gstProfile?.lastNoticeSyncDate || ''
      : fallbackInput?.lastNoticeSyncDate || client?.gstProfile?.lastNoticeSyncDate || '';
  const rawStoredAppealDate =
    scopeCategory === 'Appeal'
      ? fallbackInput?.lastAppealSyncDate || fallbackInput?.lastNoticeSyncDate || client?.gstProfile?.lastAppealSyncDate || ''
      : fallbackInput?.lastAppealSyncDate || client?.gstProfile?.lastAppealSyncDate || '';
  const cutoffNoticeIso = !forceFullResync && !targetNotice ? normalizeGstDateToISO(rawStoredNoticeDate) : '';
  const cutoffAppealIso = !forceFullResync && !targetNotice ? normalizeGstDateToISO(rawStoredAppealDate) : '';
  const cutoffIso =
    scopeCategory === 'Appeal'
      ? cutoffAppealIso
      : scopeCategory === 'Both'
        ? ([cutoffNoticeIso, cutoffAppealIso].filter(Boolean).sort()[0] || '')
        : cutoffNoticeIso;

  const clientId = cleanStr(client?.id || fallbackInput?.clientId);
  const clientName =
    cleanStr(client?.tradeName || client?.legalName || extracted?.tradeName || fallbackInput?.clientName) ||
    'GST Taxpayer';

  const rawCases = Array.isArray(extracted?.cases) ? extracted.cases : [];
  const workingRecords = [...(Array.isArray(existingRecords) ? existingRecords : [])];

  const recordsToSave = [];
  const initialPortalSkipped = Array.isArray(extracted?.skippedItems)
    ? extracted.skippedItems.map(s => ({
        referenceNo: cleanStr(s?.referenceNo || s?.caseId || 'N/A'),
        date: cleanStr(s?.date || ''),
        reason: cleanStr(s?.reason || 'Skipped on portal'),
      }))
    : [];
  const skippedItems = [...initialPortalSkipped];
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
      .filter(isStrictGstinRefId);
    for (const idToken of ids) {
      if (!queuedIndexByKey.has(`${cat}|${idToken}`)) {
        queuedIndexByKey.set(`${cat}|${idToken}`, qIdx);
      }
    }
  };

  for (const rawCase of rawCases) {
    if (!rawCase || typeof rawCase !== 'object') continue;

    // Exclude Section 46 (Return Defaulter), Enforcement Case (MOV / Sec 129/130), Voluntary Payment (DRC-03),
    // and Registration / Amendment Orders (REG-05/06/15/19/New Registration/Amendment) cleanly
    const listMetaText = `${rawCase.section || ''} ${rawCase.formType || ''} ${rawCase.type || ''} ${rawCase.description || ''}`;
    const combinedRawSec46Text = `${listMetaText} ${rawCase.bodySnippet || ''}`;
    const isSec46Defaulter = Boolean(
      /^46(?:\b|\()/i.test(cleanStr(rawCase.section)) ||
      /\bGSTR-?3A\b|return\s*defaulter|notice\s+to\s+(?:a\s+)?(?:return\s+)?defaulter|defaulter\s+notice|\b(?:u\/s|sec(?:tion)?\.?|section)\s*46\b/i.test(
        combinedRawSec46Text
      )
    );
    const isEnforcementCase = Boolean(
      /^(?:129|130)(?:\b|\()/i.test(cleanStr(rawCase.section)) ||
      (/\b(?:enforcement\s*case|MOV-?\d{1,2}|u\/s\s*(?:129|130)|section\s*(?:129|130))\b/i.test(listMetaText) &&
        !/\b(?:show\s*cause\s*notice|drc-?01\b|drc-?07|asmt-?1[02]|apl-?0[14])\b/i.test(`${rawCase.formType || ''}`) &&
        !/^(?:61|73|74|107|112|125)$/i.test(cleanStr(rawCase.section)))
    );
    const isVoluntaryPayment = Boolean(
      /(?:intimation\s+(?:of|for)\s+)?voluntary\s*payment|\bform\s*(?:gst\s*)?drc-?03[a-b]?\b|\bDRC-?03\b/i.test(
        listMetaText
      ) && !/\b(?:show\s*cause\s*notice|asmt-?10|drc-?01\b|drc-?07|apl-?0[14]|adjudicat)/i.test(`${rawCase.formType || ''} ${rawCase.description || ''}`)
    );
    const isRegistrationOrder = Boolean(
      /\bREG-?(?:0[1-9]|1[0-689]|2\d|30)\b|\b(?:new\s+|suo\s*moto\s+)?registration\s*(?:order|certificate|approval)?\b|\border\s*(?:for|of)\s*(?:new\s*)?(?:registration|amendment|cancellation\s+of\s+registration|revocation)\b|\bamendment\s+of\s+(?:core|non[-\s]?core|registration)\b|\bapplication\s+for\s+(?:new\s+)?(?:registration|amendment)\b/i.test(
        `${listMetaText} ${rawCase.statusText || ''}`
      ) &&
        !/\b(?:show\s*cause\s*notice|drc-?01[a-c]?\b|drc-?07|asmt-?1[02]|apl-?0[14]|demand\s*order|order\s*(?:for|of)\s*determination|order\s*creating\s*demand|determination\s*of\s*tax|scrutiny\s*of\s*returns|general\s*penalty|audit|summon)\b/i.test(`${rawCase.formType || ''} ${rawCase.type || ''} ${rawCase.description || ''} ${rawCase.statusText || ''}`)
    );
    if (isSec46Defaulter || isEnforcementCase || isVoluntaryPayment || isRegistrationOrder) {
      skippedCount++;
      skippedItems.push({
        referenceNo: cleanStr(rawCase.referenceNo || rawCase.caseId || rawCase.demandId || ''),
        reason: isSec46Defaulter
          ? 'Skipped Return Defaulter notice (Sec 46 / GSTR-3A)'
          : isEnforcementCase
            ? 'Skipped Enforcement Case (MOV / Sec 129/130)'
            : isVoluntaryPayment
              ? 'Skipped Voluntary Payment Intimation (DRC-03)'
              : 'Skipped Registration / Amendment Order',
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

    const intimations = (Array.isArray(rawCase.intimations) ? rawCase.intimations : []).filter(
      x => !isPlaceholderNoRecordEntry(x)
    );
    const notices = (Array.isArray(rawCase.notices) ? rawCase.notices : []).filter(
      x => !isPlaceholderNoRecordEntry(x)
    );
    const replies = (Array.isArray(rawCase.replies) ? rawCase.replies : []).filter(
      x => !isPlaceholderNoRecordEntry(x)
    );
    const hearings = (Array.isArray(rawCase.hearings) ? rawCase.hearings : []).filter(
      x => !isPlaceholderNoRecordEntry(x)
    );
    const appeals = (Array.isArray(rawCase.appeals) ? rawCase.appeals : []).filter(
      x => !isPlaceholderNoRecordEntry(x)
    );
    const orders = (Array.isArray(rawCase.orders) ? rawCase.orders : []).filter(
      x => !isPlaceholderNoRecordEntry(x)
    );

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
    const latestOrder =
      parsedOrders.filter(p => p.raw?.pdfBase64).slice(-1)[0] ||
      parsedOrders[parsedOrders.length - 1] ||
      null;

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

    const pickStrictId = (...cands) => cands.map(cleanStr).find(isStrictGstinRefId) || '';

    const noticePrimaryRef = pickStrictId(
      latestNotice?.raw?.referenceNo,
      latestNotice?.parsed?.referenceNo,
      latestIntimation?.raw?.referenceNo,
      latestIntimation?.parsed?.referenceNo
    );
    const appealPrimaryRef =
      category === 'Appeal'
        ? pickStrictId(
            !/hearing|adjourn|reminder|\bph\b/i.test(`${rawCase.type || ''} ${rawCase.description || ''}`)
              ? rawCase.referenceNo
              : '',
            ...parsedAppeals.map(p => p.parsed?.arn || p.raw?.arn),
            rawCase.arn,
            rawCase.referenceNo,
            rawCase.caseId
          )
        : '';
    const referenceNo =
      appealPrimaryRef ||
      (category !== 'Appeal' &&
      rawCase.referenceNo &&
      isStrictGstinRefId(rawCase.referenceNo) &&
      !/order|adjourn|drc-?07|asmt-?12/i.test(`${rawCase.type || ''} ${rawCase.description || ''}`)
        ? cleanStr(rawCase.referenceNo)
        : '') ||
      noticePrimaryRef ||
      cleanStr(rawCase.referenceNo) ||
      cleanStr(rawCase.caseId) ||
      pickStrictId(latestOrder?.raw?.referenceNo, latestOrder?.parsed?.referenceNo) ||
      '';

    const caseId = cleanStr(rawCase.caseId || rawCase.caseNo || '');
    const orderTabRef = pickStrictId(
      ...parsedOrders.map(p => p.raw?.oioRefNo || p.raw?.referenceNo || p.parsed?.oioRefNo || p.parsed?.referenceNo),
      latestOrder?.raw?.oioRefNo,
      latestOrder?.raw?.referenceNo,
      latestOrder?.parsed?.oioRefNo,
      latestOrder?.parsed?.referenceNo
    );
    const oioRefNo = category === 'Appeal' ? '' : orderTabRef;
    const replyReferenceNo = pickStrictId(
      latestReply?.raw?.arn,
      latestReply?.raw?.referenceNo,
      latestReply?.parsed?.arn,
      latestAppeal?.raw?.arn,
      latestAppeal?.parsed?.arn,
      latestAppeal?.raw?.referenceNo,
      rawCase.replyReferenceNo
    );
    const pdfSectionNorm = normalizeSectionToken(
      latestNotice?.parsed?.section ||
        latestOrder?.parsed?.section ||
        latestNotice?.raw?.section ||
        latestOrder?.raw?.section ||
        bodyParsed?.section ||
        ''
    );
    const rawSecNorm = normalizeSectionToken(rawCase.section || '');
    const section =
      category === 'Appeal'
        ? (normalizeSectionToken(rawCase.section) === '112' ? '112' : '107')
        : (pdfSectionNorm === '73' && rawSecNorm === '74'
            ? '73'
            : normalizeSectionToken(
                rawCase.section ||
                  latestNotice?.raw?.section ||
                  latestNotice?.parsed?.section ||
                  latestOrder?.parsed?.section ||
                  bodyParsed?.section ||
                  '73'
              ));
    const pdfExtractedPeriodCandidates = [
      ...parsedOrders.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
      ...parsedAppeals.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
      ...parsedNotices.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
      ...parsedIntimations.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
      ...parsedReplies.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
      ...parsedHearings.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
      bodyParsed?.taxPeriod,
    ];
    const taxPeriodCandidates = (
      category === 'Appeal'
        ? [rawCase.taxPeriodFromHeader, ...pdfExtractedPeriodCandidates, rawCase.taxPeriod]
        : [
            rawCase.taxPeriodFromHeader,
            rawCase.taxPeriod,
            ...parsedNotices.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
            ...parsedIntimations.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
            ...parsedOrders.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
            ...parsedAppeals.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
            ...parsedReplies.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
            ...parsedHearings.map(p => p.parsed?.taxPeriod || p.raw?.taxPeriod),
            bodyParsed?.taxPeriod,
          ]
    )
      .map(cleanStr)
      .filter(
        t =>
          t &&
          !/^\s*(?:\(s\)|s\(s\)|-?n\/a-?|nil|none|status|select|-)\s*$/i.test(t)
      );
    const normalizedTaxFy = taxPeriodCandidates.map(t => normalizeGstFinancialYear(t)).find(Boolean) || '';
    const validRawPeriodFallback = taxPeriodCandidates.find(t => /\b20\d{2}\b/.test(t)) || '';
    const eventBasedFyFallback =
      !normalizedTaxFy &&
      !validRawPeriodFallback &&
      (/^(?:129|130)$/.test(section) || /MOV-?0[1-9]|DRC-?03/i.test(`${rawCase.formType || ''} ${rawCase.description || ''}`))
        ? normalizeGstFinancialYear(noticeIssuedIso || orderIso || '')
        : '';
    const taxPeriod = cleanStr(normalizedTaxFy || validRawPeriodFallback || eventBasedFyFallback || '');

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
    const recommended73Re = /(?:\b(?:recommend(?:ed|ation)?|refer(?:red|ral)?|forward(?:ed)?|initiat(?:ed|ion)|transfer(?:red)?|intimat(?:ed|ion))\b.{0,50}\b(?:73|74|u\/s\s*7[34]|adjudicat|drc-?01)\b|\b(?:u\/s|sec(?:tion)?\.?)\s*7[34]\s*(?:initiat|recommend|proceed|issued|refer)|\b(?:73|74)\s+initiated)/i;
    const isRecommendedSec73 = Boolean(
      rawCase.recommendedToSection ||
      (!/(?:\bASMT-?12\b|\bDRC-?05\b|\bDRC-?07\b|\bAPL-?04\b|order\s+of\s+acceptance|accepted\s+reply)/i.test(portalStatusRaw) &&
        recommended73Re.test(portalStatusRaw))
    );
    // Appeal Admitted / Appeal from GST Portal is ALWAYS already filed ('Filed' / Appeal Admitted) unless an APL-04 Order exists;
    // Appeal 'Pending' is strictly for unappealed Demand Orders awaiting appeal filing.
    const hasReplyEvidence = Boolean(
      replies.length > 0 ||
        appeals.length > 0 ||
        appealFiledIso ||
        replyFiledIso ||
        replyReferenceNo ||
        category === 'Appeal' ||
        /\b(?:reply\s*(?:filed|submitted|acknowledged)|appeal\s*(?:filed|admitted|submitted|acknowledged)|admitted\b|apl-?0[12]|hearing|submission|pending\s+for\s+(?:personal\s+)?(?:hearing|order)|under\s+appeal|accepted\s+reply|reply\s+accepted)/i.test(
          `${portalStatusRaw} ${rawCase.type || ''} ${rawCase.formType || ''} ${rawCase.description || ''}`
        )
    );
    const hasOrderEvidence = Boolean(
      orders.length > 0 ||
        orderIso ||
        oioRefNo ||
        (!isRecommendedSec73 &&
          /(?:order\s+of\s+acceptance|accepted\s+reply|reply\s+accepted|acceptance\s+of\s+reply|order\s*(?:issued|passed|dropped|confirmed)|adjudicat|dropped|drop\s*(?:of\s*)?proceeding|drop\s+order|drprc|appeal\s+allowed|relief\s+granted|demand\s*(?:order|created|confirmed)|order\s+of\s+determination|order\s+creating\s+demand|drc-?07|drc-?05|asmt-?12|apl-?04)/i.test(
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
    const isOutcomeCorrection = Boolean(
      matched &&
        hasOrderEvidence &&
        matched.status &&
        incomingTargetStatus !== matched.status &&
        (incomingTargetStatus === 'Drop' || incomingTargetStatus === 'Demand')
    );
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
    const existingDocSigsWithPdf = new Set(
      (Array.isArray(matched?.portalDocuments) ? matched.portalDocuments : [])
        .filter(d => d && (d.dataUrl || d._hasDataUrl))
        .map(docDedupSignature)
        .filter(Boolean)
    );
    const hasNewPortalPdfAttachment = Boolean(
      matched &&
        Array.isArray(rawCase.portalDocuments) &&
        rawCase.portalDocuments.some(d => {
          if (!d || !d.pdfBase64) return false;
          const sig = docDedupSignature(d);
          return Boolean(sig && !existingDocSigsWithPdf.has(sig));
        })
    );
    const hasNewOrderPdfForExisting = Boolean(
      matched &&
        ((latestOrder?.raw?.pdfBase64 && !(matched.orderDocData || matched._hasOrderDoc)) ||
          hasNewPortalPdfAttachment)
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
    // Never collapse two different GST Case IDs or different Financial Years together!
    const lookupQueueIdx = () => {
      if (matched && queuedIndexByRecordObj.has(matched)) return queuedIndexByRecordObj.get(matched);
      const tokenList = [
        matched?.id ? `ID|${matched.id}` : '',
        isStrictGstinRefId(referenceNo) ? `${category}|${cleanStr(referenceNo).toUpperCase()}` : '',
        isStrictGstinRefId(caseId) ? `${category}|${cleanStr(caseId).toUpperCase()}` : '',
        isStrictGstinRefId(oioRefNo) ? `${category}|${cleanStr(oioRefNo).toUpperCase()}` : '',
        isStrictGstinRefId(replyReferenceNo) ? `${category}|${cleanStr(replyReferenceNo).toUpperCase()}` : '',
        isStrictGstinRefId(demandId) ? `${category}|${cleanStr(demandId).toUpperCase()}` : '',
      ].filter(Boolean);
      const incomingShape = { category, caseId, caseNo: caseId, referenceNo, taxPeriod };
      for (const tok of tokenList) {
        if (!queuedIndexByKey.has(tok)) continue;
        const candidateIdx = queuedIndexByKey.get(tok);
        const queuedRec = recordsToSave[candidateIdx]?.record;
        if (queuedRec && hasCaseOrFyConflict(queuedRec, incomingShape)) continue;
        return candidateIdx;
      }
      return undefined;
    };
    const alreadyQueuedIdx = lookupQueueIdx();

    // Strict cutoff guard: skip only ALREADY-known unchanged records <= cutoff,
    // while NEVER discarding unsaved Demand Orders (Sec 73/74), Drop Orders, Appeals, or outcome corrections!
    const exemptFromHistoricalSkip = Boolean(
      (!matched &&
        (incomingTargetStatus === 'Drop' ||
          incomingTargetStatus === 'Demand' ||
          category === 'Appeal' ||
          Boolean(latestOrder?.raw?.pdfBase64 || orderIso || oioRefNo))) ||
        isOutcomeCorrection
    );
    const missingCoreDataOnMatched = Boolean(
      matched &&
        (!cleanStr(matched.taxPeriod) ||
          (!matched.orderDate && Boolean(orderIso)))
    );
    if (
      alreadyQueuedIdx === undefined &&
      !forceFullResync &&
      !targetNotice &&
      !exemptFromHistoricalSkip &&
      !missingCoreDataOnMatched &&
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
      !isOutcomeCorrection &&
      !missingCoreDataOnMatched &&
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
      arn: pickStrictId(
        latestAppeal?.parsed?.arn,
        latestAppeal?.raw?.arn,
        latestNotice?.parsed?.arn,
        latestReply?.parsed?.arn,
        matched?.arn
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
        undefined,
      replyReferenceNo: replyReferenceNo || pickStrictId(matched?.replyReferenceNo) || undefined,
      orderDate:
        maxIsoDate(orderIso, matched?.orderDate) ||
        ((finalStatus === 'Drop' || finalStatus === 'Demand') && !matched?.orderDate
          ? caseMaxEventIso
          : matched?.orderDate) ||
        undefined,
      aioRefNo:
        category === 'Appeal' && orderTabRef && orderTabRef !== cleanStr(referenceNo).toUpperCase()
          ? orderTabRef
          : matched?.aioRefNo || undefined,
      oioRefNo:
        (category === 'Appeal'
          ? pickStrictId(
              rawCase.oioRefNo &&
                cleanStr(rawCase.oioRefNo).toUpperCase() !== cleanStr(referenceNo).toUpperCase() &&
                cleanStr(rawCase.oioRefNo).toUpperCase() !== orderTabRef
                ? rawCase.oioRefNo
                : '',
              bodyParsed?.oioRefNo,
              ...parsedAppeals.map(p => p.parsed?.oioRefNo),
              referencedNoticeRefs.find(
                r =>
                  isStrictGstinRefId(r) &&
                  cleanStr(r).toUpperCase() !== cleanStr(referenceNo).toUpperCase() &&
                  cleanStr(r).toUpperCase() !== orderTabRef &&
                  /^Z[AD]/i.test(r)
              ),
              matched?.oioRefNo
            )
          : cleanStr(oioRefNo || latestAppeal?.parsed?.oioRefNo || matched?.oioRefNo || '')) || undefined,
      oioDate:
        (category === 'Appeal'
          ? maxIsoDate(rawCase.oioDate, bodyParsed?.oioDate, ...parsedAppeals.map(p => p.parsed?.oioDate), matched?.oioDate)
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
        const appealFallbackPdf = category === 'Appeal' ? (latestAppeal?.raw?.pdfBase64 || '') : '';
        const chosenNoticePdf =
          category === 'Appeal'
            ? (latestHearingPdf?.pdfBase64 || noticePdf || intimationPdf || appealFallbackPdf)
            : (noticePdf || intimationPdf || latestHearingPdf?.pdfBase64 || '');
        const chosenNoticeName =
          category === 'Appeal'
            ? (latestHearingPdf?.pdfBase64
                ? (cleanStr(latestHearingPdf?.fileName) || `${merged.referenceNo}_Hearing_Notice.pdf`)
                : noticePdf
                  ? noticePdfName
                  : intimationPdf
                    ? intimationPdfName
                    : cleanStr(latestAppeal?.raw?.fileName) || `${merged.referenceNo}_Appeal_OIO.pdf`)
            : (noticePdf
                ? noticePdfName
                : intimationPdf
                  ? intimationPdfName
                  : cleanStr(latestHearingPdf?.fileName) || `${merged.referenceNo}_Hearing_Notice.pdf`);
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
    const rawPortalDocs = (Array.isArray(rawCase.portalDocuments) ? rawCase.portalDocuments : []).filter(
      d =>
        d &&
        (Boolean(d.pdfBase64) ||
          !/\bno\s+(?:matching\s+)?records?\s+found\b|\bno\s+data\s+(?:found|available)\b/i.test(
            String(d.textContent || '')
          ))
    );
    const existingPortalDocs = Array.isArray(matched?.portalDocuments) ? matched.portalDocuments : [];
    const combinedPortalDocs = preferSingleStagePdf && orderPdf
      ? existingPortalDocs.filter(d => d && (d.tab === 'Order' || (category === 'Appeal' && d.tab === 'Appeal')))
      : [...existingPortalDocs];
    const docKeys = new Set(combinedPortalDocs.map(docDedupSignature).filter(Boolean));
    for (const d of rawPortalDocs) {
      if (!d || (!d.pdfBase64 && !d.textContent)) continue;
      const keepPdfData = preferSingleStagePdf
        ? (orderPdf
            ? (d.tab === 'Order' || (category === 'Appeal' && d.tab === 'Appeal'))
            : (d.tab === 'Notice' ||
               d.tab === 'Hearing' ||
               (category === 'Appeal' && d.tab === 'Appeal') ||
               (!noticePdf && d.tab === 'Intimation')))
        : true;
      const effectivePdf = keepPdfData ? (d.pdfBase64 || undefined) : undefined;
      if (preferSingleStagePdf && !effectivePdf && !d.textContent) continue;
      const cleanDocCandidate = {
        tab: d.tab || 'Notice',
        title: cleanStr(d.title || d.tab || 'Document'),
        refNo: cleanStr(d.refNo),
        date: normalizeGstDateToISO(d.date) || undefined,
        fileName: cleanStr(d.fileName),
        dataUrl: effectivePdf,
        textSummary: cleanStr(d.textContent).slice(0, 600) || undefined,
      };
      const key = docDedupSignature(cleanDocCandidate);
      if (docKeys.has(key)) {
        const idx = combinedPortalDocs.findIndex(x => docDedupSignature(x) === key);
        if (idx >= 0 && !combinedPortalDocs[idx].dataUrl && !combinedPortalDocs[idx]._hasDataUrl && effectivePdf) {
          combinedPortalDocs[idx] = {
            ...combinedPortalDocs[idx],
            dataUrl: effectivePdf,
            fileName: cleanDocCandidate.fileName || combinedPortalDocs[idx].fileName,
          };
        }
        continue;
      }
      docKeys.add(key);
      combinedPortalDocs.push(cleanDocCandidate);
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

    const allStageHearings = [
      merged.hearingDate,
      ...parsedHearings.map(p => p.raw?.hearingDate || p.parsed?.hearingDate),
      ...hearingDatesFromNotices,
      ...(Array.isArray(rawCase.portalDocuments)
        ? rawCase.portalDocuments
            .filter(d => d && (d.tab === 'Hearing' || /hearing/i.test(d.title || '')))
            .map(d => d.date)
        : []),
    ];
    const generatedHistoryLines = buildTimelineLinesFromDates({
      intimationRef: latestIntimation?.raw?.referenceNo || latestIntimation?.parsed?.referenceNo,
      intimationDate: normalizeGstDateToISO(latestIntimation?.raw?.issuedDate || latestIntimation?.parsed?.issuedDate),
      noticeForm: merged.formType,
      noticeRef: merged.previousNoticeRef || merged.referenceNo,
      noticeIssued: merged.issuedDate,
      noticeDue: merged.dueDate,
      replyDate: category === 'Appeal' ? '' : merged.filedDate,
      replyRef: category === 'Appeal' ? '' : merged.replyReferenceNo,
      hearingDates: allStageHearings,
      orderDate: merged.orderDate,
      orderRef: category === 'Appeal' ? merged.aioRefNo : (merged.oioRefNo || merged.referenceNo),
      orderStatus: merged.status,
      isAppeal: category === 'Appeal',
      priorNoticeDate: merged.priorNoticeDate || matched?.priorNoticeDate,
      priorReplyDate: merged.priorReplyDate || matched?.priorReplyDate,
      priorReplyRef: merged.priorReplyRef || matched?.priorReplyRef,
      oioDate: merged.oioDate,
      oioRef: merged.oioRefNo,
      appealFiledDate: category === 'Appeal' ? (appealFiledIso || merged.filedDate) : merged.appealFiledDate,
      appealArn: category === 'Appeal' ? (merged.arn || merged.replyReferenceNo || merged.referenceNo) : merged.aioArn,
      appealOrderDate: category === 'Appeal' ? merged.orderDate : merged.appealOrderDate,
      appealOrderRef: category === 'Appeal' ? merged.aioRefNo : undefined,
      appealStatus: merged.appealStatus || merged.status,
    });
    const combinedCaseHistory = mergeCaseHistoryLines(
      merged.caseHistory || matched?.caseHistory || '',
      generatedHistoryLines
    );
    if (combinedCaseHistory) merged.caseHistory = combinedCaseHistory;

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
      // Merge in-place into already queued save entry (same Case Folder) — NEVER push duplicates!
      const prevEntry = recordsToSave[alreadyQueuedIdx];
      const prevRec = prevEntry.record;
      const mergedDocsList = [];
      const seenDocSigs = new Set();
      for (const doc of [...(prevRec.portalDocuments || []), ...(merged.portalDocuments || [])]) {
        if (!doc) continue;
        const sig = docDedupSignature(doc);
        if (seenDocSigs.has(sig)) {
          const exIdx = mergedDocsList.findIndex(x => docDedupSignature(x) === sig);
          if (exIdx >= 0 && !mergedDocsList[exIdx].dataUrl && doc.dataUrl) {
            mergedDocsList[exIdx] = { ...mergedDocsList[exIdx], dataUrl: doc.dataUrl, fileName: doc.fileName || mergedDocsList[exIdx].fileName };
          }
          continue;
        }
        seenDocSigs.add(sig);
        mergedDocsList.push(doc);
      }
      const prevLooksOrderOrAdj = Boolean(
        prevRec.oioRefNo && cleanStr(prevRec.referenceNo).toUpperCase() === cleanStr(prevRec.oioRefNo).toUpperCase()
      );
      const preferredRef =
        (!prevLooksOrderOrAdj && prevRec.referenceNo) ||
        merged.referenceNo ||
        prevRec.referenceNo;
      const combinedMerged = {
        ...prevRec,
        ...merged,
        id: prevRec.id || merged.id,
        referenceNo: preferredRef,
        oioRefNo: merged.oioRefNo || prevRec.oioRefNo,
        taxPeriod: normalizeGstFinancialYear(prevRec.taxPeriod) ? prevRec.taxPeriod : merged.taxPeriod || prevRec.taxPeriod,
        issuedDate: maxIsoDate(prevRec.issuedDate) ? (prevRec.issuedDate <= (merged.issuedDate || '9999') ? prevRec.issuedDate : merged.issuedDate) : merged.issuedDate,
        dueDate: prevRec.dueDate || merged.dueDate,
        filedDate: maxIsoDate(prevRec.filedDate, merged.filedDate) || undefined,
        hearingDate: maxIsoDate(prevRec.hearingDate, merged.hearingDate) || undefined,
        orderDate: maxIsoDate(prevRec.orderDate, merged.orderDate) || undefined,
        orderDocData: merged.orderDocData || prevRec.orderDocData,
        orderDocName: merged.orderDocName || prevRec.orderDocName,
        noticeDocData: merged.orderDocData || prevRec.orderDocData ? undefined : merged.noticeDocData || prevRec.noticeDocData,
        activeDocData: merged.orderDocData || prevRec.orderDocData || merged.activeDocData || prevRec.activeDocData,
        activeDocName:
          merged.orderDocData || prevRec.orderDocData
            ? merged.orderDocName || prevRec.orderDocName
            : merged.activeDocName || prevRec.activeDocName,
        activeDocType:
          merged.orderDocData || prevRec.orderDocData ? 'Order' : merged.activeDocType || prevRec.activeDocType,
        caseHistory: mergeCaseHistoryLines(prevRec.caseHistory, String(merged.caseHistory || '').split(/\r?\n/)),
        portalDocuments: mergedDocsList.length > 0 ? mergedDocsList : undefined,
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
    const seen = new Set(out.map(docDedupSignature).filter(Boolean));
    for (const d of srcDocs) {
      if (!d) continue;
      const key = docDedupSignature(d);
      if (seen.has(key)) {
        const idx = out.findIndex(x => docDedupSignature(x) === key);
        if (idx >= 0 && !out[idx].dataUrl && d.dataUrl) {
          out[idx] = { ...out[idx], dataUrl: d.dataUrl, fileName: d.fileName || out[idx].fileName };
        }
        continue;
      }
      seen.add(key);
      out.push(d);
    }
    return out;
  };

  // Pass 1.5A: Absorb standalone "Appeal Hearing Notice" items into their matching Appeal (in THIS batch OR existing DB Vault!)
  // so post-sync Appeal Hearings automatically update Hearing Date & attach onto the related Appeal without duplicates!
  const hearingIndicesToRemove = new Set();
  const findAppealTargetForHearing = (hRec) => {
    const hFy = normalizeGstFinancialYear(hRec.taxPeriod);
    const hTokens = new Set(
      [hRec.arn, hRec.replyReferenceNo, hRec.referenceNo, hRec.caseId, ...(hRec._referencedNoticeRefs || [])]
        .map(x => cleanStr(x).toUpperCase())
        .filter(Boolean)
    );
    const matchesAppealRec = (rec) =>
      rec &&
      rec.category === 'Appeal' &&
      (!clientId || !rec.clientId || rec.clientId === clientId) &&
      ([rec.arn, rec.replyReferenceNo, rec.referenceNo, rec.caseId, rec.caseNo, rec.oioRefNo]
        .some(tok => tok && hTokens.has(cleanStr(tok).toUpperCase())) ||
        (hFy && normalizeGstFinancialYear(rec.taxPeriod) === hFy));

    const queuedTarget = recordsToSave.find(x => x?.record !== hRec && matchesAppealRec(x?.record));
    if (queuedTarget) return { saveEntry: queuedTarget, rec: queuedTarget.record };
    const existingTarget = workingRecords.find(w => w !== hRec && matchesAppealRec(w));
    return existingTarget ? { saveEntry: null, rec: existingTarget } : null;
  };
  for (let i = 0; i < recordsToSave.length; i++) {
    const item = recordsToSave[i];
    const hRec = item?.record;
    if (!hRec || !hRec._isAppealHearingNotice) continue;
    const hit = findAppealTargetForHearing(hRec);
    if (hit) {
      const aRec = { ...hit.rec };
      aRec.hearingDate = maxIsoDate(aRec.hearingDate, hRec.hearingDate, hRec.issuedDate) || aRec.hearingDate;
      const hDocs = (Array.isArray(hRec.portalDocuments) ? hRec.portalDocuments : []).map(d => ({ ...d, tab: 'Hearing' }));
      if (hDocs.length > 0) aRec.portalDocuments = mergeDocsUnique(aRec.portalDocuments, hDocs);
      if (hRec.remarks) {
        aRec.remarks = String(aRec.remarks || '').includes(hRec.referenceNo || hRec.remarks)
          ? aRec.remarks
          : [aRec.remarks, hRec.remarks].filter(Boolean).join('\n');
      }
      if (hit.saveEntry) {
        hit.saveEntry.record = aRec;
      } else {
        recordsToSave.push({
          action: 'update',
          record: aRec,
          matchConfidence: 'exact',
          matchReason: `Attached new Hearing Notice (${hRec.referenceNo || aRec.hearingDate || 'Update'}) to existing Appeal (${aRec.referenceNo || aRec.arn})`,
          matchedNoticeSummary: {
            id: aRec.id,
            referenceNo: aRec.referenceNo,
            formType: aRec.formType,
            issuedDate: aRec.issuedDate,
            dueDate: aRec.dueDate,
            section: aRec.section,
            taxPeriod: aRec.taxPeriod,
            status: aRec.status,
          },
          hasOrderStage: Boolean(aRec.orderDate || aRec.status === 'Drop' || aRec.status === 'Demand'),
          dueDateUpdated: false,
        });
        updatedCount++;
        const wIdx = workingRecords.indexOf(hit.rec);
        if (wIdx >= 0) workingRecords[wIdx] = aRec;
      }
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

  // Pass 1.5C: For any NEW standalone post-cutoff Notice / Hearing / Addendum row still marked 'create',
  // check related existing Notices/Appeals in Vault (by Case ID, referenced SCN/OIO refs, or same Section + FY for Hearing/Reminder) and attach automatically!
  const attachedStandaloneIndices = new Set();
  for (let i = 0; i < recordsToSave.length; i++) {
    const newItem = recordsToSave[i];
    const nRec = newItem?.record;
    if (!nRec || newItem.action !== 'create' || (nRec.category || 'Notice') !== 'Notice') continue;
    const isFollowUpRow = Boolean(
      !newItem.hasOrderStage &&
      (/\b(?:personal\s+hearing|hearing\s*notice|reminder|adjourn|corrigendum|addendum)\b/i.test(
        `${nRec.remarks || ''} ${nRec.portalStatus || ''} ${nRec.formType || ''}`
      ) ||
        (Array.isArray(nRec._referencedNoticeRefs) && nRec._referencedNoticeRefs.length > 0))
    );
    const nCid = cleanStr(nRec.caseId || nRec.caseNo).toUpperCase();
    const nRefs = new Set(
      [nRec.oioRefNo, ...(Array.isArray(nRec._referencedNoticeRefs) ? nRec._referencedNoticeRefs : [])]
        .map(x => cleanStr(x).toUpperCase())
        .filter(x => x && x.length >= 6 && x !== cleanStr(nRec.referenceNo).toUpperCase())
    );
    const nFy = normalizeGstFinancialYear(nRec.taxPeriod);
    const nSec = normalizeSectionToken(nRec.section);

    const isRelatedCandidate = (cand) => {
      if (!cand || cand === nRec || (cand.category || 'Notice') !== 'Notice') return false;
      if (clientId && cand.clientId && cand.clientId !== clientId) return false;
      if (hasCaseOrFyConflict(cand, nRec)) return false;
      if (newItem.hasOrderStage && (cand.status === 'Drop' || cand.status === 'Demand') && cand.referenceNo && cand.referenceNo !== nRec.referenceNo) {
        return false;
      }
      const cCid = cleanStr(cand.caseId || cand.caseNo).toUpperCase();
      if (/^(?:AD|AP|AC)\d{2}/i.test(nCid) && cCid && nCid === cCid && (isFollowUpRow || !cand.orderDate)) return true;
      const cToks = [cand.referenceNo, cand.oioRefNo, cand.caseId, cand.arn, cand.demandId]
        .map(x => cleanStr(x).toUpperCase())
        .filter(Boolean);
      if (isFollowUpRow && cToks.some(t => nRefs.has(t))) return true;
      if (isFollowUpRow && nFy && normalizeGstFinancialYear(cand.taxPeriod) === nFy && (!nSec || normalizeSectionToken(cand.section) === nSec)) {
        return true;
      }
      return false;
    };

    const queuedRel = recordsToSave.find((x, j) => j !== i && !attachedStandaloneIndices.has(j) && isRelatedCandidate(x?.record));
    const existingRel = queuedRel ? null : workingRecords.find(w => isRelatedCandidate(w));
    const relTargetRec = queuedRel?.record || existingRel;
    if (!relTargetRec) continue;

    const updatedTarget = {
      ...relTargetRec,
      hearingDate: maxIsoDate(relTargetRec.hearingDate, nRec.hearingDate) || relTargetRec.hearingDate,
      filedDate: maxIsoDate(relTargetRec.filedDate, nRec.filedDate) || relTargetRec.filedDate,
      orderDate: maxIsoDate(relTargetRec.orderDate, nRec.orderDate) || relTargetRec.orderDate,
      portalDocuments: mergeDocsUnique(relTargetRec.portalDocuments, nRec.portalDocuments || []),
      remarks: String(relTargetRec.remarks || '').includes(nRec.referenceNo || nRec.remarks || '')
        ? relTargetRec.remarks
        : [relTargetRec.remarks, `Attached post-sync row ${nRec.referenceNo || ''} (${nRec.issuedDate || ''})`]
            .filter(Boolean)
            .join('\n'),
    };
    if (newItem.hasOrderStage && !relTargetRec.orderDocData && nRec.orderDocData) {
      updatedTarget.orderDocData = nRec.orderDocData;
      updatedTarget.orderDocName = nRec.orderDocName;
      updatedTarget.activeDocType = 'Order';
      updatedTarget.activeDocData = nRec.orderDocData;
      updatedTarget.activeDocName = nRec.orderDocName;
    }

    if (queuedRel) {
      queuedRel.record = updatedTarget;
      queuedRel.matchReason = `${queuedRel.matchReason ? `${queuedRel.matchReason} • ` : ''}Attached follow-up ${nRec.referenceNo || ''}`.trim();
    } else {
      recordsToSave.push({
        action: 'update',
        record: updatedTarget,
        matchConfidence: 'exact',
        matchReason: `Attached new portal row (${nRec.referenceNo || 'Update'}) to related Notice (${relTargetRec.referenceNo})`,
        matchedNoticeSummary: {
          id: relTargetRec.id,
          referenceNo: relTargetRec.referenceNo,
          formType: relTargetRec.formType,
          issuedDate: relTargetRec.issuedDate,
          dueDate: relTargetRec.dueDate,
          section: relTargetRec.section,
          taxPeriod: relTargetRec.taxPeriod,
          status: relTargetRec.status,
        },
        hasOrderStage: Boolean(updatedTarget.orderDate || updatedTarget.status === 'Drop' || updatedTarget.status === 'Demand'),
        dueDateUpdated: false,
      });
      updatedCount++;
      const wIdx = workingRecords.indexOf(existingRel);
      if (wIdx >= 0) workingRecords[wIdx] = updatedTarget;
    }
    attachedStandaloneIndices.add(i);
    createdCount = Math.max(0, createdCount - 1);
  }
  if (attachedStandaloneIndices.size > 0) {
    for (let idx = recordsToSave.length - 1; idx >= 0; idx--) {
      if (attachedStandaloneIndices.has(idx)) recordsToSave.splice(idx, 1);
    }
  }

  // Pass 1.5B: Consolidate Sec 61 (ASMT-10 WITHOUT Order or "Recommended to 73") -> Sec 73/74 (DRC-01) for SAME Financial Year (FY)
  // Handles BOTH newly-synced Sec 61 items AND old Pending/Filed Sec 61 records already saved in DB (`existingRecords`),
  // emitting `supersededRecordIds` so removed Pending Sec 61 records are deleted from DB cleanly!
  const recommended73TextRe = /(?:\b(?:recommend(?:ed|ation)?|refer(?:red|ral)?|forward(?:ed)?|initiat(?:ed|ion)|transfer(?:red)?|intimat(?:ed|ion))\b.{0,50}\b(?:73|74|u\/s\s*7[34]|adjudicat|drc-?01)\b|\b(?:u\/s|sec(?:tion)?\.?)\s*7[34]\s*(?:initiat|recommend|proceed|issued|refer)|\b(?:73|74)\s+initiated)/i;
  const hasRecommended73Hint = (rec) =>
    Boolean(rec && recommended73TextRe.test(`${rec.remarks || ''} ${rec.portalStatus || ''} ${rec.caseHistory || ''}`));
  const isSec61NoOrder = (rec) => {
    if (!rec || (rec.category || 'Notice') !== 'Notice') return false;
    const secNorm = normalizeSectionToken(rec.section);
    const meta61 = `${rec.formType || ''} ${rec.referenceNo || ''} ${rec.portalStatus || ''} ${rec.remarks || ''}`;
    const is61 =
      secNorm === '61' ||
      /ASMT-?1[01]\b|scrutiny\s+of\s+returns|\bu\/s\s*61\b|\bsec(?:tion)?\.?\s*61\b/i.test(meta61);
    if (!is61) return false;
    if (hasRecommended73Hint(rec)) return true;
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
    if (isSec61NoOrder(rec)) return false;
    const secNorm = normalizeSectionToken(rec.section);
    if (secNorm === '73' || secNorm === '74') return true;
    return /\bDRC-?0[17]\b/i.test(`${rec.formType || ''}`);
  };

  const supersededMap = new Map();
  const findSec73Target = (rec61, fy61, excludeSaveIdx = -1) => {
    const d61Issued = normalizeGstDateToISO(rec61.issuedDate);
    const d61Due = normalizeGstDateToISO(rec61.dueDate) || d61Issued;
    const rec61Hint73 = hasRecommended73Hint(rec61);
    const isEligible73 = (r73) => {
      if (!r73 || r73 === rec61) return false;
      if (rec61.id && r73.id && rec61.id === r73.id) return false;
      const fy73 = normalizeGstFinancialYear(r73.taxPeriod);
      if (!fy73 || fy73 !== fy61) return false;
      if (rec61Hint73) return true;
      const hasOrder73 = Boolean(r73.orderDate || r73.orderDocData || r73.status === 'Drop' || r73.status === 'Demand');
      const d73 = normalizeGstDateToISO(r73.issuedDate || r73.oioDate);
      if (!d73 || !d61Issued) return true;
      return d73 >= d61Issued || hasOrder73;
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

    const candidates73Save = sortBySec61Match(
      recordsToSave.filter(
        (s, j) =>
          j !== excludeSaveIdx &&
          !mergedSec61Indices.has(j) &&
          isSec73Or74(s?.record) &&
          (!clientId || !s.record.clientId || s.record.clientId === clientId) &&
          isEligible73(s.record)
      )
    );
    const target73Save = candidates73Save[0] || null;
    const candidates73Existing = !target73Save
      ? sortBySec61Match(
          workingRecords.filter(
            w =>
              w &&
              isSec73Or74(w) &&
              (!clientId || !w.clientId || w.clientId === clientId) &&
              isEligible73(w)
          )
        )
      : [];
    const target73Existing = candidates73Existing[0] || null;
    return { target73Save, target73Rec: target73Save?.record || target73Existing || null };
  };

  const applySec61Consolidation = (rec61, target73Rec, target73Save, fy61) => {
    const mergeNote = `Merged Sec 61 ASMT-10 (${rec61.referenceNo || 'Sec 61'}${rec61.issuedDate ? `, Notice ${rec61.issuedDate}` : ''}${rec61.dueDate ? `, Due ${rec61.dueDate}` : ''}${rec61.filedDate ? `, Reply ${rec61.filedDate}` : ''}) into Sec 73 (${target73Rec.referenceNo || 'DRC-01'}) for Tax Period FY ${fy61}.`;
    const nextRemarks = String(target73Rec.remarks || '').includes(rec61.referenceNo || mergeNote)
      ? target73Rec.remarks
      : [target73Rec.remarks, mergeNote].filter(Boolean).join('\n');

    const sec61Timeline = buildTimelineLinesFromDates({
      sec61Ref: rec61.referenceNo || 'ASMT-10',
      sec61Issued: normalizeGstDateToISO(rec61.issuedDate),
      sec61Due: normalizeGstDateToISO(rec61.dueDate),
      sec61Reply: normalizeGstDateToISO(rec61.filedDate),
    });

    const mergeInto73 = {
      ...target73Rec,
      previousNoticeRef: target73Rec.previousNoticeRef || rec61.referenceNo,
      previousNoticeSection: target73Rec.previousNoticeSection || '61',
      priorNoticeDate: target73Rec.priorNoticeDate || normalizeGstDateToISO(rec61.issuedDate) || undefined,
      priorNoticeDueDate: target73Rec.priorNoticeDueDate || normalizeGstDateToISO(rec61.dueDate) || undefined,
      priorReplyDate: target73Rec.priorReplyDate || normalizeGstDateToISO(rec61.filedDate) || undefined,
      priorReplyRef: target73Rec.priorReplyRef || rec61.replyReferenceNo || undefined,
      caseHistory: mergeCaseHistoryLines(
        mergeCaseHistoryLines(target73Rec.caseHistory, String(rec61.caseHistory || '').split(/\r?\n/)),
        sec61Timeline
      ),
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
      remarks: nextRemarks,
    };
    delete mergeInto73._hasActiveDoc;
    delete mergeInto73._hasNoticeDoc;
    delete mergeInto73._hasReplyDoc;
    delete mergeInto73._hasOrderDoc;
    delete mergeInto73._hasIntimationDoc;
    Object.keys(mergeInto73).forEach(k => {
      if (mergeInto73[k] === undefined || mergeInto73[k] === '') delete mergeInto73[k];
    });

    if (target73Save) {
      target73Save.record = mergeInto73;
      target73Save.consolidatedFromSec61 = true;
      if (!String(target73Save.matchReason || '').includes(rec61.referenceNo || 'Sec 61')) {
        target73Save.matchReason = `${target73Save.matchReason ? `${target73Save.matchReason} • ` : ''}Consolidated Sec 61 (${rec61.referenceNo}) -> Sec 73 (Same FY ${fy61})`;
      }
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

    const workingIdx = workingRecords.indexOf(target73Rec);
    if (workingIdx >= 0) workingRecords[workingIdx] = mergeInto73;

    if (rec61.id && rec61.id !== mergeInto73.id) {
      supersededMap.set(rec61.id, {
        id: rec61.id,
        referenceNo: rec61.referenceNo || '',
        mergedIntoId: mergeInto73.id || '',
        mergedIntoRef: mergeInto73.referenceNo || '',
        taxPeriod: fy61,
        reason: `Consolidated Sec 61 (${rec61.referenceNo || rec61.id}) into Sec 73 (${mergeInto73.referenceNo || 'DRC-01'}) for FY ${fy61}`,
      });
    }
  };

  const mergedSec61Indices = new Set();
  const linkedParentNoticeUpdates = [];
  const queuedParentUpdateIds = new Set();
  for (let i = 0; i < recordsToSave.length; i++) {
    const item61 = recordsToSave[i];
    const rec61 = item61?.record;
    if (!isSec61NoOrder(rec61)) continue;
    const fy61 = normalizeGstFinancialYear(rec61.taxPeriod);
    if (!fy61) continue;
    const { target73Save, target73Rec } = findSec73Target(rec61, fy61, i);
    if (!target73Rec) continue;

    applySec61Consolidation(rec61, target73Rec, target73Save, fy61);
    mergedSec61Indices.add(i);
    if (item61.action === 'create') createdCount = Math.max(0, createdCount - 1);
    else updatedCount = Math.max(0, updatedCount - 1);
  }
  if (mergedSec61Indices.size > 0) {
    for (let idx = recordsToSave.length - 1; idx >= 0; idx--) {
      if (mergedSec61Indices.has(idx)) recordsToSave.splice(idx, 1);
    }
  }

  // Sweep existing DB records (`workingRecords`) so an old Pending/Filed Sec 61 Notice in DB
  // (skipped by cutoff or already saved before this sync) is ALSO merged & removed cleanly when
  // a Sec 73/74 Notice or Order exists for the exact same FY!
  for (const old61 of [...workingRecords]) {
    if (!old61 || !old61.id || supersededMap.has(old61.id)) continue;
    if (clientId && old61.clientId && old61.clientId !== clientId) continue;
    if (!isSec61NoOrder(old61)) continue;
    const fy61 = normalizeGstFinancialYear(old61.taxPeriod);
    if (!fy61) continue;
    const { target73Save, target73Rec } = findSec73Target(old61, fy61, -1);
    if (!target73Rec) continue;
    applySec61Consolidation(old61, target73Rec, target73Save, fy61);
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
      appealRec.priorNoticeDate = appealRec.priorNoticeDate || normalizeGstDateToISO(parentNotice.priorNoticeDate || parentNotice.issuedDate) || undefined;
      appealRec.priorNoticeDueDate = appealRec.priorNoticeDueDate || normalizeGstDateToISO(parentNotice.priorNoticeDueDate || parentNotice.dueDate) || undefined;
      appealRec.priorReplyDate = appealRec.priorReplyDate || normalizeGstDateToISO(parentNotice.priorReplyDate || parentNotice.filedDate) || undefined;
      appealRec.priorReplyRef = appealRec.priorReplyRef || parentNotice.priorReplyRef || parentNotice.replyReferenceNo || undefined;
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

      const combinedAppealTimeline = buildTimelineLinesFromDates({
        sec61Ref: parentNotice.previousNoticeSection === '61' ? parentNotice.previousNoticeRef : '',
        sec61Issued: parentNotice.previousNoticeSection === '61' ? parentNotice.priorNoticeDate : '',
        sec61Due: parentNotice.previousNoticeSection === '61' ? parentNotice.priorNoticeDueDate : '',
        sec61Reply: parentNotice.previousNoticeSection === '61' ? parentNotice.priorReplyDate : '',
        noticeRef: parentNotice.referenceNo,
        priorNoticeDate: normalizeGstDateToISO(parentNotice.issuedDate),
        priorReplyDate: normalizeGstDateToISO(parentNotice.filedDate),
        priorReplyRef: parentNotice.replyReferenceNo,
        oioDate: appealRec.oioDate || normalizeGstDateToISO(parentNotice.orderDate),
        oioRef: appealRec.oioRefNo,
        hearingDates: [parentNotice.hearingDate, appealRec.hearingDate],
        appealFiledDate: normalizeGstDateToISO(appealRec.filedDate),
        appealArn: appealRec.arn || appealRec.replyReferenceNo || appealRec.referenceNo,
        orderDate: normalizeGstDateToISO(appealRec.orderDate),
        appealOrderRef: appealRec.aioRefNo,
        appealStatus: appealRec.status,
        isAppeal: true,
      });
      appealRec.caseHistory = mergeCaseHistoryLines(
        mergeCaseHistoryLines(appealRec.caseHistory, String(parentNotice.caseHistory || '').split(/\r?\n/)),
        combinedAppealTimeline
      );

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

      // Enrich Parent Notice (either in current save batch OR existing in DB) with complete Appeal dates, ARN, Order/Hearing docs & Case History
      const nextAioArn = appealRec.arn || appealRec.replyReferenceNo || appealRec.referenceNo || '';
      const nextAppealFiled = normalizeGstDateToISO(appealRec.filedDate) || undefined;
      const nextAppealOrderDate = normalizeGstDateToISO(appealRec.orderDate) || undefined;
      const nextAioDate = maxIsoDate(parentNotice.aioDate, nextAppealOrderDate, nextAppealFiled) || undefined;
      const parentAppealHistoryLines = buildTimelineLinesFromDates({
        appealFiledDate: nextAppealFiled,
        appealArn: nextAioArn,
        hearingDates: [appealRec.hearingDate],
        appealOrderDate: nextAppealOrderDate,
        appealOrderRef: appealRec.aioRefNo,
        appealStatus: appealRec.status,
      });
      const appealDocs = Array.isArray(appealRec.portalDocuments)
        ? appealRec.portalDocuments.filter(d => d.tab === 'Appeal' || d.tab === 'Hearing' || d.tab === 'Order')
        : [];
      const reliefPatch = buildParentNoticeAppealReliefPatch(parentNotice, appealRec);
      const queuedParentSave = recordsToSave.find(
        x => x.record === parentNotice || (parentNotice.id && x.record?.id === parentNotice.id)
      );
      if (queuedParentSave) {
        const nRec = queuedParentSave.record;
        nRec.challengedInAppeal = true;
        nRec.appealStatus = appealRec.status || nRec.appealStatus;
        nRec.aioArn = nRec.aioArn || nextAioArn;
        nRec.aioRefNo = appealRec.aioRefNo || nRec.aioRefNo;
        nRec.appealFiledDate = nextAppealFiled || nRec.appealFiledDate;
        nRec.appealOrderDate = nextAppealOrderDate || nRec.appealOrderDate;
        nRec.aioDate = nextAioDate || nRec.aioDate;
        if (reliefPatch) {
          Object.assign(nRec, reliefPatch);
          queuedParentSave.suggestedOrderOutcome = 'Drop';
          queuedParentSave.hasOrderStage = true;
          queuedParentSave.createAppealOnDemand = false;
          if (!/\brelief\s+in\s+appeal\b/i.test(String(queuedParentSave.matchReason || ''))) {
            queuedParentSave.matchReason = `${
              queuedParentSave.matchReason ? `${queuedParentSave.matchReason} • ` : ''
            }Relief in Appeal → Shifted to Drop`;
          }
        }
        nRec.caseHistory = mergeCaseHistoryLines(nRec.caseHistory, parentAppealHistoryLines);
        if (appealDocs.length > 0) {
          nRec.portalDocuments = mergeDocsUnique(nRec.portalDocuments, appealDocs);
        }
      } else if (
        parentNotice.id &&
        !queuedParentUpdateIds.has(parentNotice.id) &&
        (!parentNotice.challengedInAppeal ||
          parentNotice.appealStatus !== appealRec.status ||
          (nextAioArn && parentNotice.aioArn !== nextAioArn) ||
          (nextAioDate && parentNotice.aioDate !== nextAioDate) ||
          (nextAppealFiled && parentNotice.appealFiledDate !== nextAppealFiled) ||
          (nextAppealOrderDate && parentNotice.appealOrderDate !== nextAppealOrderDate) ||
          Boolean(
            reliefPatch &&
              (parentNotice.status !== 'Drop' ||
                parentNotice.isDemandPaid ||
                !/\brelief\s+in\s+appeal\b/i.test(String(parentNotice.remarks || '')))
          ))
      ) {
        const updatedParentNotice = {
          ...parentNotice,
          challengedInAppeal: true,
          appealStatus: appealRec.status || parentNotice.appealStatus,
          aioArn: parentNotice.aioArn || nextAioArn,
          aioRefNo: appealRec.aioRefNo || parentNotice.aioRefNo,
          appealFiledDate: nextAppealFiled || parentNotice.appealFiledDate,
          appealOrderDate: nextAppealOrderDate || parentNotice.appealOrderDate,
          aioDate: nextAioDate || parentNotice.aioDate,
          ...(reliefPatch || {}),
          caseHistory: mergeCaseHistoryLines(parentNotice.caseHistory, parentAppealHistoryLines),
          portalDocuments:
            appealDocs.length > 0
              ? mergeDocsUnique(parentNotice.portalDocuments, appealDocs)
              : parentNotice.portalDocuments,
        };
        delete updatedParentNotice._hasActiveDoc;
        delete updatedParentNotice._hasNoticeDoc;
        delete updatedParentNotice._hasReplyDoc;
        delete updatedParentNotice._hasOrderDoc;
        delete updatedParentNotice._hasIntimationDoc;
        queuedParentUpdateIds.add(parentNotice.id);
        linkedParentNoticeUpdates.push({
          action: 'update',
          record: updatedParentNotice,
          matchConfidence: 'exact',
          matchReason: reliefPatch
            ? `Shifted Demand to Drop • Relief in Appeal (${nextAioArn || appealRec.referenceNo || 'APL-04'})`
            : `Marked Challenged in Appeal (${nextAioArn || appealRec.referenceNo || 'APL-01'})`,
          matchedNoticeSummary: {
            id: parentNotice.id,
            referenceNo: parentNotice.referenceNo,
            formType: parentNotice.formType,
            issuedDate: parentNotice.issuedDate,
            dueDate: parentNotice.dueDate,
            section: parentNotice.section,
            taxPeriod: parentNotice.taxPeriod,
            status: updatedParentNotice.status,
          },
          suggestedOrderOutcome: reliefPatch ? 'Drop' : undefined,
          hasOrderStage: Boolean(updatedParentNotice.orderDate || updatedParentNotice.status === 'Drop' || updatedParentNotice.status === 'Demand'),
          dueDateUpdated: false,
        });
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
      const recTokens = [rec.referenceNo, rec.caseId, rec.caseNo, rec.arn, rec.oioRefNo, rec.replyReferenceNo, rec.demandId, rec.previousNoticeRef, rec.aioArn]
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
    supersededRecordIds: Array.from(supersededMap.keys()),
    supersededNotices: Array.from(supersededMap.values()),
    linkedParentNoticeUpdates,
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
