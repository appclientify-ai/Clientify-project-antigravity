/**
 * Litigation Suite Helper
 * Handles robust CSV line parsing (quotes, commas), deduplication by referenceNo,
 * and universal WhatsApp direct link dispatch with phone prefill.
 */

import { LitigationRecord } from '../types';

export function parseCSVLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' || ch === "'") {
      if (inQuotes && line[i + 1] === ch) {
        current += ch;
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim().replace(/^["']|["']$/g, ''));
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim().replace(/^["']|["']$/g, ''));
  return result;
}

export function openWhatsAppShare(message: string, phone?: string): void {
  const digits = (phone || '').replace(/\D/g, '');
  let formattedPhone = '';
  if (digits.length === 10) {
    formattedPhone = `91${digits}`;
  } else if (digits.length === 11 && digits.startsWith('0')) {
    formattedPhone = `91${digits.slice(1)}`;
  } else if (digits.length >= 11) {
    formattedPhone = digits;
  }

  const encoded = encodeURIComponent(message);
  const url = formattedPhone
    ? `https://api.whatsapp.com/send?phone=${formattedPhone}&text=${encoded}`
    : `https://api.whatsapp.com/send?text=${encoded}`;

  window.open(url, '_blank');
}

export function findExistingLitigationRecord(
  records: LitigationRecord[],
  referenceNo?: string
): LitigationRecord | undefined {
  if (!referenceNo || !records || records.length === 0) return undefined;
  const cleanRef = referenceNo.trim().toLowerCase();
  if (!cleanRef) return undefined;
  return records.find(r => r.referenceNo && r.referenceNo.trim().toLowerCase() === cleanRef);
}

export function normalizeLitigationFy(raw?: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/\b(20\d{2})\s*[-–to/]+\s*(\d{2,4})\b/i);
  if (m) {
    const sy = Number(m[1]);
    return `${sy}-${String(sy + 1).slice(-2)}`;
  }
  const shortM = s.match(/\b(?:FY\s*)?([12]\d)\s*[-–/]\s*([12]\d)\b/i);
  if (shortM) {
    const sy = 2000 + Number(shortM[1]);
    return `${sy}-${shortM[2]}`;
  }
  return s.toUpperCase();
}

export function findLinkedAppealForNotice(
  noticeRec: LitigationRecord,
  allRecords: LitigationRecord[]
): LitigationRecord | undefined {
  if (!noticeRec || !Array.isArray(allRecords) || allRecords.length === 0) return undefined;
  const appeals = allRecords.filter(
    r =>
      r &&
      r.category === 'Appeal' &&
      (!noticeRec.clientId || !r.clientId || r.clientId === noticeRec.clientId)
  );
  if (appeals.length === 0) return undefined;

  const nTokens = new Set(
    [noticeRec.referenceNo, noticeRec.oioRefNo, noticeRec.demandId, noticeRec.caseId]
      .map(v => String(v || '').trim().toUpperCase())
      .filter(v => v.length >= 4)
  );
  const aioTok = String(noticeRec.aioArn || '').trim().toUpperCase();

  const exact = appeals.find(a => {
    const aRefTokens = [a.previousNoticeRef, a.oioRefNo, a.demandId]
      .map(v => String(v || '').trim().toUpperCase())
      .filter(Boolean);
    if (aRefTokens.some(t => nTokens.has(t))) return true;
    if (aioTok) {
      const aSelf = [a.arn, a.referenceNo, a.replyReferenceNo]
        .map(v => String(v || '').trim().toUpperCase())
        .filter(Boolean);
      if (aSelf.includes(aioTok)) return true;
    }
    return false;
  });
  if (exact) return exact;

  const nFy = normalizeLitigationFy(noticeRec.taxPeriod);
  if (!nFy) return undefined;
  const fyMatches = appeals.filter(a => normalizeLitigationFy(a.taxPeriod) === nFy);
  return fyMatches.length === 1 ? fyMatches[0] : fyMatches[0];
}

export function findLinkedEscalationForAppeal(
  appealRec: LitigationRecord,
  allRecords: LitigationRecord[]
): LitigationRecord | undefined {
  if (!appealRec || !Array.isArray(allRecords) || allRecords.length === 0) return undefined;
  const higher = allRecords.filter(
    r =>
      r &&
      (r.category === 'Tribunal' || r.category === 'HighCourt') &&
      (!appealRec.clientId || !r.clientId || r.clientId === appealRec.clientId)
  );
  if (higher.length === 0) return undefined;

  const aTokens = new Set(
    [appealRec.referenceNo, appealRec.arn, appealRec.oioRefNo, appealRec.demandId]
      .map(v => String(v || '').trim().toUpperCase())
      .filter(v => v.length >= 4)
  );
  const tioTok = String(appealRec.tioRefNo || '').trim().toUpperCase();
  const exact = higher.find(h => {
    const hTokens = [h.previousNoticeRef, h.oioRefNo, h.demandId]
      .map(v => String(v || '').trim().toUpperCase())
      .filter(Boolean);
    if (hTokens.some(t => aTokens.has(t))) return true;
    if (tioTok && String(h.referenceNo || '').trim().toUpperCase() === tioTok) return true;
    return false;
  });
  if (exact) return exact;

  const aFy = normalizeLitigationFy(appealRec.taxPeriod);
  if (!aFy) return undefined;
  return higher.find(h => normalizeLitigationFy(h.taxPeriod) === aFy);
}

