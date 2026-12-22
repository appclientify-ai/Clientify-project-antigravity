/**
 * Pure parser utilities for Indian Income Tax Portal documents, JSON exports,
 * ITR-V / Acknowledgement PDFs, Intimation u/s 143(1), and Income Tax Gmail alerts.
 * Runs identically in Node.js (backend) and browser (React frontend).
 */

function cleanText(val) {
  return String(val ?? '').replace(/\s+/g, ' ').trim();
}

function normalizeMultiline(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

/**
 * Strips HTML tags from a saved IT Portal page (Ctrl+S HTML) while preserving row/cell boundaries
 * so profile fields and "View Filed Returns" multi-AY tables parse cleanly.
 */
export function stripItHtmlToText(raw) {
  const str = String(raw ?? '');
  if (!/<(?:html|body|div|table|tr|td|th|p|span|br)\b/i.test(str)) {
    return str;
  }
  return str
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(?:tr|p|div|li|h[1-6]|section|header|footer|article)>/gi, '\n')
    .replace(/<(?:br)\s*\/?>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n\s+\n/g, '\n')
    .trim();
}

/**
 * Generates standard Income Tax / CPC PDF password candidates (`pan.toLowerCase() + ddmmyyyy`)
 * used on ITR-V Acknowledgements and Intimations u/s 143(1).
 */
export function buildItPdfPasswordCandidates(pan, dob) {
  const cleanPan = cleanText(pan).toUpperCase();
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cleanPan)) return [];
  const lowerPan = cleanPan.toLowerCase();
  const candidates = [];

  const iso = normalizeItDateToISO(dob);
  if (iso) {
    const [yyyy, mm, dd] = iso.split('-');
    candidates.push(`${lowerPan}${dd}${mm}${yyyy}`);
    candidates.push(`${cleanPan}${dd}${mm}${yyyy}`);
  }
  candidates.push(lowerPan);
  return Array.from(new Set(candidates));
}

export function inferNatureAndEmploymentFromItr(itrForm, contextText = '', category = '') {
  const form = cleanText(itrForm).toUpperCase().replace(/^ITR(\d)$/, 'ITR-$1');
  const txt = String(contextText || '').toLowerCase();
  const cat = cleanText(category).toLowerCase();

  if (form === 'ITR-3' || form === 'ITR-4' || form === 'ITR-5' || form === 'ITR-6') {
    return { natureOfWork: 'Business/Profession', employmentType: 'N/A' };
  }
  if (form === 'ITR-7') {
    return { natureOfWork: 'Other Sources', employmentType: 'N/A' };
  }
  if (form === 'ITR-2') {
    const emp = /pension/i.test(txt)
      ? 'Pensioner'
      : /\b(?:govt|government|central\s*govt|state\s*govt)\b/i.test(txt)
        ? 'Govt'
        : /\bpsu\b|public\s*sector/i.test(txt)
          ? 'PSU'
          : /\bsalary|employer\b/i.test(txt)
            ? 'Private'
            : 'N/A';
    return { natureOfWork: 'Capital Gains', employmentType: emp };
  }
  if (form === 'ITR-1') {
    const emp = /pension/i.test(txt)
      ? 'Pensioner'
      : /\b(?:govt|government|central\s*govt|state\s*govt)\b/i.test(txt)
        ? 'Govt'
        : /\bpsu\b|public\s*sector/i.test(txt)
          ? 'PSU'
          : 'Private';
    return { natureOfWork: 'Salaried', employmentType: emp };
  }

  if (cat === 'firm' || cat === 'company' || cat === 'llp') {
    return { natureOfWork: 'Business/Profession', employmentType: 'N/A' };
  }
  if (cat === 'trust') {
    return { natureOfWork: 'Other Sources', employmentType: 'N/A' };
  }
  if (/44ad|44ada|business|profession|proprietor/i.test(txt)) {
    return { natureOfWork: 'Business/Profession', employmentType: 'N/A' };
  }
  if (/capital\s*gain/i.test(txt)) {
    return { natureOfWork: 'Capital Gains', employmentType: 'N/A' };
  }
  return { natureOfWork: 'Salaried', employmentType: 'Private' };
}

export function inferItCategoryFromPan(pan) {
  const clean = cleanText(pan).toUpperCase();
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(clean)) return 'Individual';
  const fourth = clean.charAt(3);
  if (fourth === 'P') return 'Individual';
  if (fourth === 'H') return 'HUF';
  if (fourth === 'F') return 'Firm';
  if (fourth === 'C') return 'Company';
  if (fourth === 'T' || fourth === 'A' || fourth === 'B' || fourth === 'L' || fourth === 'J' || fourth === 'G') {
    return 'Trust';
  }
  return 'Individual';
}

export function normalizeItDateToISO(rawDate) {
  const s = cleanText(rawDate);
  if (!s) return '';

  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

  const dmyMatch = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (dmyMatch) {
    const [, dd, mm, yyyy] = dmyMatch;
    return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
  }

  const monthNames = {
    jan: '01', january: '01',
    feb: '02', february: '02',
    mar: '03', march: '03',
    apr: '04', april: '04',
    may: '05',
    jun: '06', june: '06',
    jul: '07', july: '07',
    aug: '08', august: '08',
    sep: '09', sept: '09', september: '09',
    oct: '10', october: '10',
    nov: '11', november: '11',
    dec: '12', december: '12',
  };

  const wordMatch = s.match(/^(\d{1,2})[\s\-\/]+([A-Za-z]+)[\s\-\/,]+(\d{4})$/);
  if (wordMatch) {
    const [, dd, monStr, yyyy] = wordMatch;
    const mm = monthNames[monStr.toLowerCase()];
    if (mm) return `${yyyy}-${mm}-${dd.padStart(2, '0')}`;
  }

  const mdyWordMatch = s.match(/^([A-Za-z]+)[\s\-\/]+(\d{1,2})[\s,]+(\d{4})$/);
  if (mdyWordMatch) {
    const [, monStr, dd, yyyy] = mdyWordMatch;
    const mm = monthNames[monStr.toLowerCase()];
    if (mm) return `${yyyy}-${mm}-${dd.padStart(2, '0')}`;
  }

  return '';
}

export function normalizeAssessmentYear(rawAy) {
  const s = cleanText(rawAy);
  if (!s) return '';
  const m = s.match(/\b(20\d{2})\s*[-–]\s*(?:20)?(\d{2})\b/);
  if (!m) return '';
  const startYear = Number(m[1]);
  const endTwo = String((startYear + 1) % 100).padStart(2, '0');
  if (m[2] !== endTwo && Number(m[2]) !== (startYear + 1) % 100) {
    return `${startYear}-${endTwo}`;
  }
  return `${startYear}-${m[2].padStart(2, '0')}`;
}

export function extractPan(rawText) {
  const m = String(rawText || '').toUpperCase().match(/\b([A-Z]{5}[0-9]{4}[A-Z])\b/);
  return m ? m[1] : '';
}

export function extractItrForm(rawText) {
  const m = String(rawText || '').toUpperCase().match(/\bITR[-\s]*([1-7])[A-Z]?\b/);
  return m ? `ITR-${m[1]}` : '';
}

export function extractAssessmentYear(rawText) {
  const src = String(rawText || '');
  const labelMatch = src.match(/(?:Assessment\s*Year|A\.?\s*Y\.?)\s*[:\-|]?\s*(20\d{2}\s*[-–]\s*(?:20)?\d{2})/i);
  if (labelMatch) {
    const norm = normalizeAssessmentYear(labelMatch[1]);
    if (norm) return norm;
  }
  const anyMatch = src.match(/\b(20\d{2}\s*[-–]\s*(?:20)?\d{2})\b/);
  if (anyMatch) return normalizeAssessmentYear(anyMatch[1]);
  return '';
}

export function extractAadhaarLinkStatus(rawText) {
  const text = normalizeMultiline(stripItHtmlToText(rawText || ''));
  if (!text) return { aadhaarLinked: undefined, aadhaarStatus: '', aadhaarNumber: '' };

  const numMatch =
    text.match(/(?:Aadhaar(?:\s*No\.?|\s*Number)?|UID)\s*[:\-|\n]*\s*((?:[X*]{4}[\s-]?){1,2}\d{4}|\d{4}[\s-]?\d{4}[\s-]?\d{4})\b/i) ||
    (/aadhaar|uidai/i.test(text) && !/ifsc|account\s*(?:no|number)/i.test(text)
      ? text.match(/\b([X*]{4,8}[\s-]?\d{4})\b/)
      : null);
  const aadhaarNumber = numMatch ? cleanText(numMatch[1]).toUpperCase() : '';

  const notLinkedRe =
    /(?:link\s*aadhaar\s*status|pan[-\s]*aadhaar\s*link(?:\s*status)?|aadhaar\s*(?:link(?:ing)?\s*)?status)\s*[:\-|\n]*\s*(?:not\s+linked|pending|unlinked|inoperative)|pan\s+is\s+not\s+linked\s+(?:to|with)\s+aadhaar|link\s+aadhaar\s+to\s+keep\s+pan\s+operative/i;
  if (notLinkedRe.test(text)) {
    return { aadhaarLinked: false, aadhaarStatus: 'Not Linked', aadhaarNumber };
  }

  const linkedRe =
    /(?:link\s*aadhaar\s*status|pan[-\s]*aadhaar\s*link(?:\s*status)?|aadhaar\s*(?:link(?:ing)?\s*)?status)\s*[:\-|\n]*\s*(?:already\s+)?linked\b|pan\s+is\s+(?:already\s+)?linked\s+(?:to|with)\s+aadhaar|aadhaar\s+seeded\s*(?::|-)?\s*(?:yes|linked)/i;
  if (linkedRe.test(text)) {
    return { aadhaarLinked: true, aadhaarStatus: 'Linked', aadhaarNumber };
  }

  if (aadhaarNumber && /aadhaar/i.test(text)) {
    return { aadhaarLinked: true, aadhaarStatus: 'Linked', aadhaarNumber };
  }

  return { aadhaarLinked: undefined, aadhaarStatus: '', aadhaarNumber };
}

function captureField(text, regexList) {
  for (const re of regexList) {
    const m = text.match(re);
    if (m && cleanText(m[1])) {
      return cleanText(m[1]).replace(/^[\s:|]+/, '').trim();
    }
  }
  return '';
}

/**
 * Parses text extracted from ITR-V, ITR Acknowledgement PDF, Intimation u/s 143(1),
 * or Income Tax e-Portal My Profile / Submission Receipt text.
 */
export function parseItrDocumentText(rawText) {
  const text = normalizeMultiline(stripItHtmlToText(rawText));
  const pan = extractPan(text);
  const category = inferItCategoryFromPan(pan);
  const itrForm = extractItrForm(text);
  const assessmentYear = extractAssessmentYear(text);

  const acknowledgementNo = captureField(text, [
    /(?:Acknowledgement|Ack\.?\s*No\.?|e-Filing\s*Acknowledgement\s*Number|Receipt\s*No\.?)\s*[:\-|]?\s*(\d{12,18})\b/i,
    /\b(\d{15})\b/,
  ]);

  const rawName = captureField(text, [
    /(?:Name\s+as\s+per\s+PAN|Name\s+of\s+(?:the\s+)?Assessee|Assessee\s*Name|Taxpayer\s*Name|Full\s*Name)\s*[:\-|\n]+(?:Edit\s*[\n:]+)?([^\n|]{2,90})/i,
    /(?:^|\n)\s*Name\s*(?:[:\-|]\s*|\n+\s*)(?:Edit\s*[\n:]+)?([A-Z][A-Za-z\s.&'-]{2,80}?)(?:\n|\||$)/i,
  ]);
  let legalName = rawName
    .replace(/\bPAN\s*[:\-]?.*$/i, '')
    .replace(/\b(?:Status|Form|A\.?Y\.?|Edit|Update|Save|Verify)\b.*$/i, '')
    .trim();
  if (/^(?:first\s+name|middle\s+name|last\s+name|as\s+per\s+pan|personal\s+details|my\s+profile|not\s+available|na|-|--)$/i.test(legalName)) {
    legalName = '';
  }
  if (!legalName) {
    const fn = captureField(text, [/\bFirst\s+Name\s*[:\-|\n]+(?:Edit\s*[\n:]+)?([^\n|]{2,50})/i]);
    const mn = captureField(text, [/\bMiddle\s+Name\s*[:\-|\n]+(?:Edit\s*[\n:]+)?([^\n|]{1,50})/i]);
    const ln = captureField(text, [/\b(?:Last\s+Name|Surname)\s*[:\-|\n]+(?:Edit\s*[\n:]+)?([^\n|]{2,50})/i]);
    const parts = [fn, mn, ln].filter(
      (p) => p && !/^(?:NA|N\/A|Not\s+Available|Not\s+Applicable|-|--|Edit|Middle\s+Name|Last\s+Name)$/i.test(p)
    );
    if (parts.length > 0) legalName = parts.join(' ').trim();
  }

  const fatherNameRaw = captureField(text, [
    /(?:Father(?:'s|’s|s)?\s*Name)\s*[:\-|\n]+(?:Edit\s*[\n:]+)?([^\n|]{2,85})/i,
    /(?:Son\s*\/\s*Daughter(?:\s*\/\s*Wife)?\s+of|Daughter\s+of|Wife\s+of|S\/O|D\/O|W\/O)\s*[:\-|\s,]+([^\n|]{2,85}(?:\n(?!\s*(?:solemnly|do\s+hereby|declare|Place|Date|PAN)\b)[A-Za-z][^\n|]{1,45})?)/i,
  ]);
  const cleanFatherCandidate = fatherNameRaw
    .replace(/\b(?:solemnly(?:\s+declare)?|do\s+hereby|resident\s+of|declare|having\s+PAN|PAN|DOB|Date|Gender|Aadhaar|Edit|Update)\b.*$/i, '')
    .replace(/^[\s.,:-]+|[\s.,:-]+$/g, '')
    .trim();
  const fatherName = /^(?:Not\s+Available|Not\s+Applicable|NA|N\/A|-|--|Edit|Add|Gender|Date\s+of\s+Birth|of)$/i.test(cleanFatherCandidate)
    ? ''
    : cleanFatherCandidate;

  const dobRaw = captureField(text, [
    /(?:Date\s+of\s+(?:Birth|Incorporation|Formation)|D\.?O\.?B\.?)\s*[:\-|]?\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[\s\-][A-Za-z]{3,9}[\s\-]\d{4})/i,
  ]);
  const dob = normalizeItDateToISO(dobRaw);

  const filingDateRaw = captureField(text, [
    /(?:Date\s+of\s+(?:Submission|Filing|e-Filing)|Filing\s+Date|Filed\s+On|Submitted\s+On|Verification\s+Date)\s*[:\-|]?\s*([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[\s\-][A-Za-z]{3,9}[\s\-]\d{4})/i,
    /(?:successfully\s+(?:filed|submitted|e-verified)|filed|e-verified)[^\n]{0,80}?\bon\s+([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[\s\-][A-Za-z]{3,9}[\s\-]\d{4})/i,
  ]);
  const filingDate = normalizeItDateToISO(filingDateRaw);

  const mobileMatch = text.match(/(?:Mobile(?:\s*No\.?|\s*Number)?|Phone|Contact)\s*[:\-|]?\s*(?:\+?91[\s\-]?)?([6-9]\d{9})\b/i);
  const mobile = mobileMatch ? mobileMatch[1] : '';

  const emailMatch = text.match(/\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/);
  const email = emailMatch && !/incometax\.gov\.in|cpc\.gov\.in/i.test(emailMatch[1])
    ? emailMatch[1].toLowerCase()
    : '';

  const address = captureField(text, [
    /(?:Address(?:\s+of\s+Assessee)?|Communication\s*Address|Residence\s*Address)\s*[:\-|]\s*([^\n]+(?:\n(?!(?:Status|Form|PAN|Mobile|Email|Bank|Ack|Assessment|Date)\b)[^\n]+){0,2})/i,
  ]);

  const ifscMatch = text.match(/(?:IFSC(?:\s*Code)?)\s*[:\-|\n]*\s*([A-Z]{4}0[A-Z0-9]{6})\b/i)
    || text.match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/i);
  const aadhaarInfo = extractAadhaarLinkStatus(text);
  const accMatch = text.match(/(?:Account\s*(?:No\.?|Number)|A\/c\s*(?:No\.?)?)\s*[:\-|\n]*\s*([0-9X*]{6,20})\b/i);
  const rawAccVal = accMatch ? accMatch[1] : '';
  const isAccAadhaarMatch =
    !ifscMatch &&
    Boolean(rawAccVal) &&
    Boolean(aadhaarInfo.aadhaarNumber) &&
    rawAccVal.replace(/[\s-]/g, '').toUpperCase() === aadhaarInfo.aadhaarNumber.replace(/[\s-]/g, '').toUpperCase();
  const safeAccNo = isAccAadhaarMatch ? '' : rawAccVal;
  const rawBankName = captureField(text, [
    /(?:Bank\s*Name|Name\s+of\s+Bank)\s*[:\-|\n]+\s*([^\n|]{3,70})/i,
  ]);
  const cleanedBankName =
    rawBankName && !/^(?:Added|Validated|Removed|Failed|My|Primary|Account)\s+Bank/i.test(rawBankName)
      ? rawBankName
      : '';
  const bankLineMatch = !cleanedBankName
    ? text
        .split('\n')
        .map((l) => cleanText(l))
        .find(
          (l) =>
            /\bBank\b/i.test(l) &&
            l.length <= 65 &&
            !/\b(?:Added|Validated|Removed|Failed|My|Update|Add|Validate|Primary|Nominated|Bank\s+Account|Bank\s+Details)\b/i.test(l)
        ) || ''
    : '';
  const bankName = cleanedBankName || bankLineMatch;

  const lower = text.toLowerCase();
  let refundStatus = 'N/A';
  if (/refund\s+(?:has\s+been\s+)?(?:issued|credited|paid)/i.test(text)) {
    refundStatus = 'Issued';
  } else if (/intimation\s+u\/s\s*143\(1\)|processed\s+u\/s\s*143\(1\)/i.test(text)) {
    if (/demand\s+determined|amount\s+payable/i.test(lower)) refundStatus = 'Adjusted';
    else if (/refund/i.test(lower)) refundStatus = 'Processed';
  } else if (/refund\s+claimed|net\s+refundable/i.test(lower)) {
    refundStatus = 'Pending';
  }

  const inferredWorkEnv = inferNatureAndEmploymentFromItr(itrForm, text, category);

  const bankDetails = bankName || safeAccNo || ifscMatch
    ? {
        bankName: bankName || '',
        accountNo: safeAccNo,
        ifsc: ifscMatch ? ifscMatch[1].toUpperCase() : '',
      }
    : undefined;

  return {
    pan,
    legalName,
    tradeName: '',
    fatherName,
    dob,
    aadhaarLinked: aadhaarInfo.aadhaarLinked,
    aadhaarStatus: aadhaarInfo.aadhaarStatus,
    aadhaarNumber: aadhaarInfo.aadhaarNumber,
    mobile,
    email,
    address,
    category,
    itrForm: itrForm || '',
    assessmentYear,
    acknowledgementNo,
    filingDate,
    filedStatus: Boolean(acknowledgementNo || /ITR[-\s]?V|Acknowledgement|Successfully\s+(?:Filed|Submitted|e-Verified)|Processed\s+with/i.test(text)),
    refundStatus,
    natureOfWork: inferredWorkEnv.natureOfWork,
    employmentType: inferredWorkEnv.employmentType,
    bankDetails,
    filedReturns: parseItFiledReturnsMultiAy(text),
  };
}

/**
 * Extracts multi-AY filed return rows from Income Tax e-Portal "View Filed Returns"
 * (copied text or saved Ctrl+S HTML), Form 26AS/AIS blocks, or combined acknowledgements.
 */
export function parseItFiledReturnsMultiAy(rawText) {
  const text = normalizeMultiline(stripItHtmlToText(rawText));
  if (!text) return [];

  const rows = [];
  const seenKeys = new Set();

  // Split by AY occurrences or lines containing AY + ITR/Ack
  const lines = text.split('\n').map(l => cleanText(l)).filter(Boolean);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const windowBlock = [line, lines[i + 1] || '', lines[i + 2] || ''].join(' ');
    const ayMatches = Array.from(line.matchAll(/\b(20\d{2}\s*[-–]\s*(?:20)?\d{2})\b/g));
    if (ayMatches.length === 0) continue;

    // Only treat as a return row if either the line or immediate next lines carry ITR form, ack no, or filing status keywords
    const hasItrSignal =
      /\bITR[-\s]*[1-7]\b/i.test(windowBlock) ||
      /\b\d{12,18}\b/.test(windowBlock) ||
      /\b(?:filed|e-?verified|processed|intimation|143\(1\)|refund)\b/i.test(windowBlock);
    if (!hasItrSignal) continue;

    // Avoid mistaking DOB/date strings or AY headers with Financial Year line when an Assessment Year row follows
    for (const m of ayMatches) {
      const ay = normalizeAssessmentYear(m[1]);
      if (!ay) continue;

      const itrForm = extractItrForm(line) || extractItrForm(windowBlock) || '';
      const ackMatch =
        line.match(/(?:Ack(?:nowledgement)?\.?\s*(?:No\.?|Number)?[:\s|-]*)?(\d{12,18})\b/i) ||
        windowBlock.match(/(?:Ack(?:nowledgement)?\.?\s*(?:No\.?|Number)?[:\s|-]*)?(\d{12,18})\b/i);
      const acknowledgementNo = ackMatch ? ackMatch[1] : '';

      const dateMatch =
        line.match(/(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[\s\-][A-Za-z]{3,9}[\s\-]\d{4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/) ||
        windowBlock.match(/(?:Filed\s+On|Date\s+of\s+Filing|Filing\s+Date|Submitted\s+On|Verification\s+Date)[:\s|-]*([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[\s\-][A-Za-z]{3,9}[\s\-]\d{4})/i);
      const filingDate = dateMatch ? normalizeItDateToISO(dateMatch[1]) : '';

      const statusText = `${line} ${lines[i + 1] || ''}`;
      let refundStatus = 'N/A';
      if (/refund\s*(?:issued|credited|paid)/i.test(statusText)) refundStatus = 'Issued';
      else if (/processed\s+with\s+(?:no\s+)?demand|no\s+demand\s+no\s+refund/i.test(statusText)) refundStatus = 'Processed';
      else if (/processed.*refund/i.test(statusText)) refundStatus = 'Processed';
      else if (/demand\s+(?:determined|raised|payable)/i.test(statusText)) refundStatus = 'Adjusted';
      else if (/refund/i.test(statusText)) refundStatus = 'Pending';

      const dedupeKey = `${ay}::${itrForm || 'ANY'}::${acknowledgementNo || filingDate || 'NA'}`;
      if (!seenKeys.has(dedupeKey) && (itrForm || acknowledgementNo || filingDate)) {
        seenKeys.add(dedupeKey);
        rows.push({
          assessmentYear: ay,
          itrForm,
          acknowledgementNo,
          filingDate,
          refundStatus,
        });
      }
    }
  }

  // Merge duplicate AY entries keeping the richest metadata per AY
  const byAy = new Map();
  for (const r of rows) {
    const prev = byAy.get(r.assessmentYear);
    if (!prev) {
      byAy.set(r.assessmentYear, r);
    } else {
      byAy.set(r.assessmentYear, {
        assessmentYear: r.assessmentYear,
        itrForm: prev.itrForm || r.itrForm,
        acknowledgementNo: prev.acknowledgementNo || r.acknowledgementNo,
        filingDate: prev.filingDate || r.filingDate,
        refundStatus: prev.refundStatus !== 'N/A' ? prev.refundStatus : r.refundStatus,
      });
    }
  }

  return Array.from(byAy.values()).sort((a, b) => b.assessmentYear.localeCompare(a.assessmentYear));
}

/**
 * Recursively locates keys in official Income Tax e-Portal Pre-fill JSON or ITR-1..7 JSON.
 */
function findNestedValue(obj, candidateKeys, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 7) return undefined;
  for (const key of candidateKeys) {
    if (obj[key] !== undefined && obj[key] !== null && obj[key] !== '') {
      return obj[key];
    }
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = findNestedValue(item, candidateKeys, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  for (const k of Object.keys(obj)) {
    const val = obj[k];
    if (val && typeof val === 'object') {
      const found = findNestedValue(val, candidateKeys, depth + 1);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

export function parseItPrefillOrItrJson(jsonObj) {
  if (!jsonObj || typeof jsonObj !== 'object') {
    throw new Error('Invalid Income Tax JSON structure.');
  }

  const root = jsonObj.ITR || jsonObj.personalInfo || jsonObj.prefillData || jsonObj;

  const pan = cleanText(
    findNestedValue(root, ['PAN', 'pan', 'assesseePan', 'AssesseePan'])
  ).toUpperCase();

  const assesseeNameObj = findNestedValue(root, ['AssesseeName', 'assesseeName']);
  let legalName = '';
  if (assesseeNameObj && typeof assesseeNameObj === 'object') {
    legalName = [
      assesseeNameObj.FirstName,
      assesseeNameObj.MiddleName,
      assesseeNameObj.SurNameOrOrgName || assesseeNameObj.LastName,
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
  }
  if (!legalName) {
    legalName = cleanText(
      findNestedValue(root, ['Name', 'legalName', 'AssesseeFullName', 'OrgName'])
    );
  }

  const rawFatherFromJson = cleanText(
    findNestedValue(root, ['FatherName', 'fatherName', 'FathersName', 'FthrName', 'father_name', 'Father_Name', 'FatherNameOfDeclarant']) ||
      findNestedValue(root?.Verification || root, ['FatherName', 'fatherName'])
  );
  const fatherName = /^(?:NA|N\/A|Not\s+Available|Not\s+Applicable|-|--)$/i.test(rawFatherFromJson) ? '' : rawFatherFromJson;

  const dobRaw = cleanText(
    findNestedValue(root, ['DOB', 'dob', 'DateOfBirth', 'DateOfIncorporation'])
  );
  const dob = normalizeItDateToISO(dobRaw);

  const mobile = cleanText(
    findNestedValue(root, ['MobileNo', 'mobileNo', 'Mobile', 'PhoneNo', 'PrimaryMobile'])
  ).replace(/^\+?91/, '').slice(-10);

  const email = cleanText(
    findNestedValue(root, ['EmailAddress', 'emailAddress', 'Email', 'PrimaryEmail'])
  ).toLowerCase();

  const addrObj = findNestedValue(root, ['Address', 'address', 'ResidenceAddress']);
  let address = '';
  if (addrObj && typeof addrObj === 'object') {
    const pin = addrObj.PinCode || addrObj.ZipCode || addrObj.pinCode;
    const parts = [
      addrObj.ResidenceNo,
      addrObj.ResidenceName,
      addrObj.RoadOrStreet,
      addrObj.LocalityOrArea,
      addrObj.CityOrTownOrDistrict,
      pin ? `PIN-${pin}` : '',
    ]
      .map(cleanText)
      .filter(Boolean);
    address = parts.join(', ');
  } else if (typeof addrObj === 'string') {
    address = cleanText(addrObj);
  }

  let itrForm = cleanText(findNestedValue(root, ['FormName', 'formName', 'ReturnType']));
  if (!itrForm) {
    const formKey = Object.keys(root || {}).find(k => /^Form_ITR[1-7]/i.test(k) || /^ITR[1-7]$/i.test(k));
    if (formKey) itrForm = formKey.replace(/^Form_/i, '').replace(/^(ITR)(\d)$/i, '$1-$2');
  } else {
    itrForm = itrForm.toUpperCase().replace(/^ITR(\d)$/, 'ITR-$1');
  }

  const ayRaw = cleanText(findNestedValue(root, ['AssessmentYear', 'assessmentYear', 'AY']));
  let assessmentYear = '';
  if (/^\d{4}$/.test(ayRaw)) {
    const startY = Number(ayRaw);
    assessmentYear = `${startY}-${String((startY + 1) % 100).padStart(2, '0')}`;
  } else {
    assessmentYear = normalizeAssessmentYear(ayRaw) || extractAssessmentYear(ayRaw);
  }

  const ackNo = cleanText(
    findNestedValue(root, ['AcknowledgementNo', 'AckNo', 'ReceiptNo', 'ackNumber'])
  );
  const filingDate = normalizeItDateToISO(
    cleanText(findNestedValue(root, ['FilingDate', 'DateOfSubmission', 'OrigRetFiledDate']))
  );

  const bankRaw = findNestedValue(root, ['AddtnlBankDetails', 'PriBankDetails', 'BankAccountDtls', 'BankDtls']);
  const bankList = Array.isArray(bankRaw)
    ? bankRaw
    : Array.isArray(bankRaw?.AddtnlBankDetails)
      ? bankRaw.AddtnlBankDetails
      : bankRaw && typeof bankRaw === 'object'
        ? [bankRaw]
        : [];
  const pickBank =
    bankList.find((b) => String(b?.UseForRefund || '').toLowerCase() === 'true') ||
    bankList.find((b) => b && (b.IFSCCode || b.ifsc || b.BankAccountNo || b.AccountNo || b.accountNo)) ||
    bankList[0];
  let bankDetails;
  if (pickBank && typeof pickBank === 'object') {
    const bName = cleanText(pickBank.BankName || pickBank.bankName);
    const bAcc = cleanText(pickBank.BankAccountNo || pickBank.AccountNo || pickBank.accountNo);
    const bIfsc = cleanText(pickBank.IFSCCode || pickBank.ifsc).toUpperCase();
    if (bName || bAcc || bIfsc) {
      bankDetails = { bankName: bName, accountNo: bAcc, ifsc: bIfsc };
    }
  }
  const cat = inferItCategoryFromPan(pan);
  const workEnv = inferNatureAndEmploymentFromItr(itrForm, '', cat);

  return {
    pan,
    legalName,
    tradeName: '',
    fatherName,
    dob,
    mobile: /^\d{10}$/.test(mobile) ? mobile : '',
    email,
    address,
    category: cat,
    itrForm: itrForm || '',
    natureOfWork: workEnv.natureOfWork,
    employmentType: workEnv.employmentType,
    assessmentYear,
    acknowledgementNo: ackNo,
    filingDate,
    filedStatus: Boolean(ackNo || filingDate),
    refundStatus: 'N/A',
    natureOfWork: itrForm === 'ITR-1' ? 'Salaried' : 'Business',
    bankDetails,
  };
}

/**
 * Classifies an Income Tax email from Gmail (`@incometax.gov.in`, CPC, e-Filing)
 * into ITR Filed / Verified / 143(1) Intimation / Refund Issued.
 */
export function parseItEmailMessage({
  subject = '',
  bodyText = '',
  bodyHtml = '',
  from = '',
  dateHeader = '',
  internalDate = 0,
  attachments = [],
} = {}) {
  const htmlStripped = String(bodyHtml || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&');

  const combined = `${subject}\n${bodyText}\n${htmlStripped}`.trim();
  const docParsed = parseItrDocumentText(combined);

  const lower = combined.toLowerCase();
  const subjectLower = String(subject || '').toLowerCase();

  let emailType = 'OTHER';
  if (/143\(1\)|intimation\s+(?:u\/s|under\s+section)\s*143\(1\)/i.test(combined)) {
    emailType = 'INTIMATION_143_1';
  } else if (/refund.*(?:issued|credited|ecs|neft|transferred)/i.test(subjectLower) || /your\s+refund\s+(?:of|for).*(?:issued|credited)/i.test(lower)) {
    emailType = 'REFUND_ISSUED';
  } else if (
    /(?:itr[-\s]?v|income\s*tax\s*return|acknowledgement|e-?verif|successfully\s+(?:filed|submitted|uploaded)|return\s+has\s+been\s+filed)/i.test(combined) &&
    (/incometax\.gov\.in|cpc|efiling|itr/i.test(`${from} ${combined}`))
  ) {
    emailType = /e-?verif/i.test(subjectLower) ? 'ITR_VERIFIED' : 'ITR_FILED';
  }

  let eventDate = docParsed.filingDate;
  if (!eventDate && internalDate) {
    try {
      eventDate = new Date(Number(internalDate)).toISOString().split('T')[0];
    } catch {
      eventDate = '';
    }
  } else if (!eventDate && dateHeader) {
    const parsedHdr = new Date(dateHeader);
    if (!isNaN(parsedHdr.getTime())) {
      eventDate = parsedHdr.toISOString().split('T')[0];
    }
  }

  const assesseeName = docParsed.legalName || captureField(combined, [
    /Dear\s+(?:Shri\/Smt\.?\s+|Mr\.?\/Ms\.?\s+|M\/s\.?\s+)?([A-Za-z][A-Za-z\s.&'-]{2,55})(?:,|\n)/i,
  ]);

  let refundStatus = docParsed.refundStatus;
  if (emailType === 'REFUND_ISSUED') refundStatus = 'Issued';
  else if (emailType === 'INTIMATION_143_1' && refundStatus === 'N/A') refundStatus = 'Processed';

  const hasPdfAttachment = Array.isArray(attachments) &&
    attachments.some(a => String(a?.filename || '').toLowerCase().endsWith('.pdf'));

  return {
    emailType,
    pan: docParsed.pan,
    assesseeName,
    fatherName: docParsed.fatherName,
    dob: docParsed.dob,
    address: docParsed.address,
    mobile: docParsed.mobile,
    email: docParsed.email,
    category: docParsed.category,
    itrForm: docParsed.itrForm,
    assessmentYear: docParsed.assessmentYear,
    acknowledgementNo: docParsed.acknowledgementNo,
    eventDate,
    refundStatus,
    hasPdfAttachment,
  };
}

export function ayToFy(ay) {
  const clean = normalizeAssessmentYear(ay);
  if (!clean) return '';
  const m = clean.match(/^(20\d{2})-(\d{2})$/);
  if (!m) return '';
  const start = parseInt(m[1], 10) - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}

/**
 * Extracts Tax Audit Form (Form 3CA-3CD / 3CB-3CD / 10B / 10BB) & Audited Balance Sheet metadata.
 */
export function parseItAuditFormText(rawText, fileName = '') {
  const combined = normalizeMultiline(stripItHtmlToText(`${rawText || ''}\n${fileName || ''}`));
  const pan = extractPan(combined);
  const ay = extractAssessmentYear(combined);
  const fy = ayToFy(ay);

  let formType = '';
  const formMatch = combined.match(/\b(?:Form\s*)?(3CA[-\s/]*3CD|3CB[-\s/]*3CD|3CA|3CB|3CD|10BB|10B|Balance\s*Sheet)\b/i);
  if (formMatch) {
    formType = formMatch[1].toUpperCase().replace(/\s+/g, ' ').trim();
    if (/3CA/i.test(formType) && !/3CD/i.test(formType) && /3CD/i.test(combined)) formType = 'Form 3CA-3CD';
    else if (/3CB/i.test(formType) && !/3CD/i.test(formType) && /3CD/i.test(combined)) formType = 'Form 3CB-3CD';
    else if (!/^Form\s/i.test(formType) && !/BALANCE/i.test(formType)) formType = `Form ${formType}`;
  }

  const ackMatch = combined.match(/(?:Ack(?:nowledgement)?\.?\s*(?:No\.?|Number)?|ARN|Form\s*Ref\.?)\s*[:\-|]?\s*(\d{12,18})\b/i)
    || combined.match(/\b(\d{15})\b/);
  const acknowledgementNo = ackMatch ? ackMatch[1] : '';

  const udinMatch = combined.match(/\bUDIN\s*[:\-|]?\s*(\d{18}|[0-9A-Z]{18})\b/i);
  const udin = udinMatch ? udinMatch[1].toUpperCase() : '';

  const dateRawMatch = combined.match(
    /(?:Date\s+of\s+(?:Submission|Filing|Report|Signing|Audit|e-Filing)|Filed\s+On|Submitted\s+On)\s*[:\-|]?\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[\s\-][A-Za-z]{3,9}[\s\-]\d{4})/i
  );
  const filingDate = dateRawMatch ? normalizeItDateToISO(dateRawMatch[1]) : '';

  const caMatch = combined.match(
    /(?:Name\s+of\s+(?:the\s+)?(?:Auditor|Chartered\s+Accountant|Accountant|CA|Signatory)|Audited\s+By)\s*[:\-|]\s*([^\n|]{2,70})/i
  );
  const caName = caMatch ? cleanText(caMatch[1]).replace(/\b(?:Membership|FRN|UDIN|PAN)\b.*$/i, '').trim() : '';

  const nameMatch = combined.match(/(?:Name\s+of\s+(?:the\s+)?(?:Assessee|Entity|Taxpayer|Company|Firm))\s*[:\-|]\s*([^\n|]{2,90})/i);
  const legalName = nameMatch ? cleanText(nameMatch[1]) : '';

  return {
    pan,
    legalName,
    formType,
    assessmentYear: ay,
    fy,
    acknowledgementNo,
    filingDate,
    caName,
    udin,
    auditFiled: Boolean(acknowledgementNo || filingDate || /accepted|filed|submitted|e-verified/i.test(combined)),
  };
}

/**
 * Extracts multi-AY/FY audit/statutory form rows from Income Tax "View Filed Forms".
 */
export function parseItFiledFormsMultiFy(rawText) {
  const text = normalizeMultiline(stripItHtmlToText(rawText));
  if (!text) return [];
  const lines = text.split('\n').map(l => cleanText(l)).filter(Boolean);
  const out = [];
  const seen = new Set();

  for (let i = 0; i < lines.length; i++) {
    const block = [lines[i], lines[i + 1] || '', lines[i + 2] || ''].join(' ');
    const formM = block.match(/\b(?:Form\s*)?(3CA[-\s/]*3CD|3CB[-\s/]*3CD|3CA|3CB|3CD|10BB|10B|10IE|10IEA|26AS)\b/i);
    const ayM = block.match(/\b(20\d{2}\s*[-–]\s*(?:20)?\d{2})\b/);
    if (!formM || !ayM) continue;

    const ay = normalizeAssessmentYear(ayM[1]);
    const fy = ayToFy(ay);
    const ackM = block.match(/\b(\d{12,18})\b/);
    const dtM = block.match(/\b(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[\s\-][A-Za-z]{3,9}[\s\-]\d{4})\b/);
    const formType = `Form ${formM[1].toUpperCase().replace(/\s+/g, '')}`;
    const key = `${ay}::${formType}::${ackM?.[1] || ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({
        assessmentYear: ay,
        fy,
        formType,
        acknowledgementNo: ackM?.[1] || '',
        filingDate: dtM ? normalizeItDateToISO(dtM[1]) : '',
        status: /reject/i.test(block) ? 'Rejected' : 'Filed',
      });
    }
  }
  return out;
}
