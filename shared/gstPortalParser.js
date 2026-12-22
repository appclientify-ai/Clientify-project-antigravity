const MONTH_NUM_MAP = {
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

const FY_QUARTER_DEFS = [
  { key: 'April-June (Q1)', months: ['April', 'May', 'June'], startMonth: 4, startYearOffset: 0, endMonth: 6, endDay: 30, endYearOffset: 0 },
  { key: 'July-September (Q2)', months: ['July', 'August', 'September'], startMonth: 7, startYearOffset: 0, endMonth: 9, endDay: 30, endYearOffset: 0 },
  { key: 'October-December (Q3)', months: ['October', 'November', 'December'], startMonth: 10, startYearOffset: 0, endMonth: 12, endDay: 31, endYearOffset: 0 },
  { key: 'January-March (Q4)', months: ['January', 'February', 'March'], startMonth: 1, startYearOffset: 1, endMonth: 3, endDay: 31, endYearOffset: 1 },
];

const FY_MONTH_DEFS = [
  { name: 'April', monthNum: 4, yearOffset: 0, days: 30 },
  { name: 'May', monthNum: 5, yearOffset: 0, days: 31 },
  { name: 'June', monthNum: 6, yearOffset: 0, days: 30 },
  { name: 'July', monthNum: 7, yearOffset: 0, days: 31 },
  { name: 'August', monthNum: 8, yearOffset: 0, days: 31 },
  { name: 'September', monthNum: 9, yearOffset: 0, days: 30 },
  { name: 'October', monthNum: 10, yearOffset: 0, days: 31 },
  { name: 'November', monthNum: 11, yearOffset: 0, days: 30 },
  { name: 'December', monthNum: 12, yearOffset: 0, days: 31 },
  { name: 'January', monthNum: 1, yearOffset: 1, days: 31 },
  { name: 'February', monthNum: 2, yearOffset: 1, days: 28 },
  { name: 'March', monthNum: 3, yearOffset: 1, days: 31 },
];

const IFSC_BANK_MAP = {
  SBIN: 'State Bank of India',
  HDFC: 'HDFC Bank',
  ICIC: 'ICICI Bank',
  UTIB: 'Axis Bank',
  KKBK: 'Kotak Mahindra Bank',
  PUNB: 'Punjab National Bank',
  BARB: 'Bank of Baroda',
  CNRB: 'Canara Bank',
  UBIN: 'Union Bank of India',
  IDIB: 'Indian Bank',
  BKID: 'Bank of India',
  IOBA: 'Indian Overseas Bank',
  INDB: 'IndusInd Bank',
  YESB: 'Yes Bank',
  FDRL: 'Federal Bank',
  UCBA: 'UCO Bank',
  CBIN: 'Central Bank of India',
  MAHB: 'Bank of Maharashtra',
  PSIB: 'Punjab & Sind Bank',
  IDFB: 'IDFC First Bank',
  AUBL: 'AU Small Finance Bank',
};

function cleanLine(val) {
  return String(val || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

export function normalizeGstDateToISO(input) {
  if (typeof input === 'number' && Number.isFinite(input) && input > 0) {
    const dt = new Date(input);
    if (!isNaN(dt.getTime())) {
      return dt.toISOString().split('T')[0];
    }
  }
  const s = cleanLine(input);
  if (!s) return '';

  const ymd = s.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})(?:[T\s].*)?$/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  }

  const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[T\s].*)?$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }

  const dMonY = s.match(/^(\d{1,2})[\s/.-]+([A-Za-z]{3,9})[\s/.,-]+(\d{4})$/);
  if (dMonY) {
    const mm = MONTH_NUM_MAP[dMonY[2].toLowerCase()];
    if (mm) {
      return `${dMonY[3]}-${mm}-${dMonY[1].padStart(2, '0')}`;
    }
  }

  return '';
}

export function stripHtmlToLines(raw) {
  let text = String(raw || '');
  if (!text.trim()) return [];

  if (/<[a-z][\s\S]*>/i.test(text)) {
    text = text
      .replace(/<script[\s\S]*?<\/script>/gi, '\n')
      .replace(/<style[\s\S]*?<\/style>/gi, '\n')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, '\n')
      .replace(/<(td|th)\b[^>]*>/gi, '\t')
      .replace(/<\/(tr|p|div|li|h[1-6]|section|article|header|footer|table|ul|ol)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/g, "'");
  }

  return text
    .split(/\r?\n/)
    .map(l => l.replace(/\t+/g, '  |  ').replace(/\u00a0/g, ' ').replace(/^[\s|]+|[\s|]+$/g, '').trim())
    .filter(Boolean);
}

function mapConstitutionLabel(raw) {
  const s = cleanLine(raw).toLowerCase();
  if (!s) return undefined;
  if (s.includes('proprietor')) return 'Proprietorship';
  if (s.includes('partnership') || s.includes('llp') || s.includes('limited liability')) return 'Partnership';
  if (s.includes('company') || s.includes('private') || s.includes('public limited')) return 'Company';
  if (s.includes('hindu undivided') || s === 'huf') return 'HUF';
  if (s.includes('trust')) return 'Trust';
  if (s.includes('society') || s.includes('club')) return 'Society';
  return 'Other';
}

function isNoiseName(candidate) {
  const s = cleanLine(candidate);
  if (!s || s.length < 2) return true;
  if (/\d{4,}|@/.test(s)) return true;
  if (!/[A-Za-z]{2,}/.test(s)) return true;
  if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i.test(s) || /^[A-Z]{5}[0-9]{4}[A-Z]$/i.test(s)) return true;
  return /^(na|n\/a|nil|none|not\s*applicable|not\s*available|no\s*(?:data|records?)|particulars|name|designation|status|resident|state|signature|valid|form gst|annexure|photograph|photo|page\s+\d+|details of|sr\.?\s*no|s\.?\s*no|mobile(?:\s*no\.?|\s*number)?|email(?:\s*(?:id|address))?|address(?:\s*details)?|tax\s*professional)$/i.test(s) ||
    /^(proprietor|partner|director|karta|trustee|member|authorised signatory|authorized signatory)$/i.test(s);
}

function normalizeDesignation(raw) {
  const s = cleanLine(raw);
  if (!s) return '';
  if (/proprietor/i.test(s)) return 'Proprietor';
  if (/managing\s*partner/i.test(s)) return 'Managing Partner';
  if (/partner/i.test(s)) return 'Partner';
  if (/managing\s*director/i.test(s)) return 'Managing Director';
  if (/director/i.test(s)) return 'Director';
  if (/karta/i.test(s)) return 'Karta';
  if (/trustee/i.test(s)) return 'Trustee';
  if (/signatory/i.test(s)) return 'Authorised Signatory';
  if (/member/i.test(s)) return 'Member';
  return s;
}

function extractAnnexureBStakeholders(fullText) {
  const lines = stripHtmlToLines(fullText);
  const startIdx = lines.findIndex(l =>
    /annexure\s*[-:]?\s*b\b/i.test(l) ||
    /details\s+of\s+(proprietor|partners?|karta|managing\s+director)/i.test(l)
  );
  if (startIdx < 0) return [];

  const slice = lines.slice(startIdx);
  const stakeholders = [];
  const seen = new Set();

  const pushStakeholder = (name, designation, address = '') => {
    const cleanName = cleanLine(name).replace(/^(Mr\.?|Mrs\.?|Ms\.?|Shri\.?|Smt\.?|Sri\.?)\s+/i, '');
    if (isNoiseName(cleanName)) return;
    if (/^\d+$/.test(cleanName)) return;
    const key = cleanName.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    stakeholders.push({
      id: `reg06_${stakeholders.length + 1}_${key.replace(/[^a-z0-9]/g, '').slice(0, 8)}`,
      name: cleanName,
      designation: normalizeDesignation(designation) || undefined,
      address: cleanLine(address),
      mobile: '',
      pan: '',
      email: '',
      dob: '',
    });
  };

  for (let i = 0; i < slice.length; i++) {
    const line = slice[i];
    if (/particulars\s+of\s+approving\s+authority|signature\s+not\s+verified|digitally\s+signed/i.test(line)) {
      break;
    }

    // Inline labeled card format (Name: XYZ)
    const labelName = line.match(/^Name\s*(?:of\s+[^:]+)?[:\-]\s*(.+)$/i);
    if (labelName) {
      let desig = '';
      for (let j = i + 1; j <= Math.min(i + 4, slice.length - 1); j++) {
        const dm = slice[j].match(/^(?:Designation\s*(?:\/\s*Status)?|Status|Role)\s*[:\-]\s*(.+)$/i);
        if (dm) {
          desig = dm[1];
          break;
        }
      }
      pushStakeholder(labelName[1], desig);
      continue;
    }

    // Tabular row starting with index "1  RAJESH KUMAR  Partner  ..."
    const numberedRow = line.match(/^(?:\d{1,2})\s+(?:\|\s*)?([A-Za-z][A-Za-z.\s']{2,60}?)(?:\s+\|\s*|\s{2,})(Managing Partner|Partner|Proprietor|Managing Director|Whole[- ]?time Director|Director|Karta|Trustee|Member|Authori[sz]ed Signatory)\b(.*)$/i);
    if (numberedRow) {
      pushStakeholder(numberedRow[1], numberedRow[2], numberedRow[3] || '');
      continue;
    }

    // PDF vertical block per person: "1" -> "NAME" -> "Designation/Status" -> "State"
    if (/^\d{1,2}$/.test(line) && i + 2 < slice.length) {
      const candidateName = slice[i + 1];
      const candidateNext = slice[i + 2];
      const candidateNext2 = slice[i + 3] || '';
      if (!isNoiseName(candidateName)) {
        const desigMatch =
          candidateNext.match(/^(Managing Partner|Partner|Proprietor|Managing Director|Whole[- ]?time Director|Director|Karta|Trustee|Member|Authori[sz]ed Signatory)/i) ||
          candidateNext2.match(/^(Managing Partner|Partner|Proprietor|Managing Director|Whole[- ]?time Director|Director|Karta|Trustee|Member|Authori[sz]ed Signatory)/i);
        if (desigMatch) {
          pushStakeholder(candidateName, desigMatch[1]);
        }
      }
    }

    // Single-line "JOHN DOE   Partner" (without row index)
    const directRow = line.match(/^([A-Z][A-Za-z.\s']{2,55}?)(?:\s+\|\s*|\s{2,})(Managing Partner|Partner|Proprietor|Managing Director|Whole[- ]?time Director|Director|Karta|Trustee|Member)\b/i);
    if (directRow && !/details of|particulars/i.test(directRow[1])) {
      pushStakeholder(directRow[1], directRow[2]);
    }
  }

  return stakeholders;
}

/**
 * Extracts structured GST profile fields and Annexure-B stakeholders from Form GST REG-06 text.
 */
export function parseReg06Text(rawText) {
  const text = String(rawText || '').replace(/\r/g, '\n');
  const flat = cleanLine(text);

  const gstinMatch = flat.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/i);
  const gstin = gstinMatch ? gstinMatch[1].toUpperCase() : '';
  const pan = gstin.length >= 12 ? gstin.substring(2, 12) : '';

  const extractBetween = (startRegex, stopRegex) => {
    const startMatch = text.match(startRegex);
    if (!startMatch) return '';
    const startPos = (startMatch.index || 0) + startMatch[0].length;
    const remainder = text.slice(startPos);
    const stopMatch = stopRegex ? remainder.match(stopRegex) : null;
    const chunk = stopMatch ? remainder.slice(0, stopMatch.index) : remainder.slice(0, 350);
    return cleanLine(chunk).replace(/^[:\-\s|]+/, '');
  };

  const legalName = extractBetween(
    /(?:1\.\s*)?Legal\s+Name\b\s*[:\-]?\s*/i,
    /\n\s*(?:2\.\s*Trade\s+Name|Trade\s+Name|3\.\s*Constitution|Annexure)/i
  );

  const tradeName = extractBetween(
    /(?:2\.\s*)?Trade\s+Name(?:,\s*if\s+any)?\b\s*[:\-]?\s*/i,
    /\n\s*(?:3\.\s*Constitution|Constitution\s+of\s+Business)/i
  );

  const rawConstitution = extractBetween(
    /(?:3\.\s*)?Constitution\s+of\s+Business\b\s*[:\-]?\s*/i,
    /\n\s*(?:4\.\s*Address|Address\s+of\s+Principal)/i
  );

  const address = extractBetween(
    /(?:4\.\s*)?Address\s+of\s+Principal\s+Place\s+of\s+Business\b\s*[:\-]?\s*/i,
    /\n\s*(?:5\.\s*Date\s+of\s+Liability|Date\s+of\s+Liability)/i
  );

  const validityRaw = extractBetween(
    /(?:6\.\s*)?Period\s+of\s+Validity\b/i,
    /\n\s*(?:7\.\s*Type\s+of\s+Registration|Type\s+of\s+Registration)/i
  );
  const validityFromMatch = validityRaw.match(/From\s*[:\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i);
  const liabilityRaw = extractBetween(
    /(?:5\.\s*)?Date\s+of\s+Liability\b\s*[:\-]?\s*/i,
    /\n\s*(?:6\.\s*Period\s+of\s+Validity|Period\s+of\s+Validity)/i
  );
  const regDateMatch = text.match(/Date\s+of\s+(?:issue\s+of\s+Certificate|Registration)\s*[:\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i);

  const regDate =
    normalizeGstDateToISO(validityFromMatch?.[1] || '') ||
    normalizeGstDateToISO(liabilityRaw.match(/(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/)?.[1] || '') ||
    normalizeGstDateToISO(regDateMatch?.[1] || '');

  const rawRegType = extractBetween(
    /(?:7\.\s*)?Type\s+of\s+Registration\b\s*[:\-]?\s*/i,
    /\n\s*(?:8\.\s*|Details\s+of\s+Approving|Jurisdictional|Name\s+and\s+Designation|This\s+is\s+a\s+system)/i
  );
  const regType = /composition/i.test(rawRegType) ? 'Composition' : rawRegType ? 'Regular' : undefined;

  const stakeholders = extractAnnexureBStakeholders(text);
  const constitution = mapConstitutionLabel(rawConstitution);

  if (constitution === 'Proprietorship' && legalName && stakeholders.length === 0) {
    stakeholders.push({
      id: 'reg06_proprietor',
      name: legalName,
      designation: 'Proprietor',
      address,
      mobile: '',
      pan,
      email: '',
      dob: '',
    });
  }

  return {
    source: 'reg06',
    gstin,
    pan,
    legalName: legalName === 'Not Applicable' ? '' : legalName,
    tradeName: tradeName === 'Not Applicable' ? '' : (tradeName || legalName),
    constitution,
    rawConstitution,
    address,
    regDate,
    regType,
    filingFreq: regType === 'Composition' ? 'Quarterly' : undefined,
    stakeholders,
  };
}

function inferBankNameFromIfsc(ifsc) {
  if (!ifsc || ifsc.length < 4) return '';
  return IFSC_BANK_MAP[ifsc.slice(0, 4).toUpperCase()] || '';
}

function stripJurisdictionalMarkerText(rawJur) {
  return cleanLine(String(rawJur || '').replace(/\(?\s*Jurisdictional\s+Office\s*\)?/gi, ''));
}

/**
 * Extracts concise Ward/Sector or Range/Division labels from GST Portal jurisdiction strings.
 */
export function extractShortGstJurisdiction(rawJur, preferredKeys = []) {
  const s = stripJurisdictionalMarkerText(rawJur);
  if (!s) return '';

  const segments = s.split(',').map(p => cleanLine(p)).filter(Boolean);
  for (const key of preferredKeys) {
    const re = new RegExp(`^${key}\\s*[-:]\\s*(.+)$`, 'i');
    const matched = segments.find(seg => re.test(seg));
    if (matched) {
      const val = cleanLine(matched.replace(re, '$1'));
      if (!val) continue;
      if (/^[0-9A-Za-z-]{1,6}$/.test(val) && !new RegExp(key, 'i').test(val)) {
        return `${key} ${val}`;
      }
      return val;
    }
  }

  if (segments.length > 1) {
    const lastSeg = segments[segments.length - 1];
    if (lastSeg) {
      const colonDash = lastSeg.match(/^[^-:]{2,20}\s*[-:]\s*(.+)$/);
      return colonDash ? cleanLine(colonDash[1]) : lastSeg;
    }
  }

  return segments[0] || s;
}

/**
 * Normalizes GST State and Center jurisdiction strings into `{ jurisdictionType, sector, range }`.
 */
export function parseGstJurisdiction(rawStateJurisdiction = '', rawCentreJurisdiction = '') {
  const cleanState = cleanLine(rawStateJurisdiction);
  const cleanCenter = cleanLine(rawCentreJurisdiction);
  const sector = extractShortGstJurisdiction(cleanState, ['Sector', 'Ward', 'Circle', 'Jurisdiction', 'Range']);
  const range = extractShortGstJurisdiction(cleanCenter, ['Range', 'Division', 'Commissionerate']);

  const isCenterAdmin = /jurisdictional\s+office/i.test(cleanCenter);
  const isStateAdmin = /jurisdictional\s+office/i.test(cleanState);
  const jurisdictionType = isCenterAdmin
    ? 'Center'
    : isStateAdmin
      ? 'State'
      : (!sector && range ? 'Center' : 'State');

  return {
    jurisdictionType,
    sector,
    range,
    rawStateJurisdiction: cleanState,
    rawCentreJurisdiction: cleanCenter,
  };
}

/**
 * Formats GST Portal `pradr` objects (including nested `.addr` and address strings) cleanly.
 */
export function formatGstAddressObject(pradr) {
  if (!pradr) return '';
  if (typeof pradr === 'string') return cleanLine(pradr);
  if (typeof pradr.adr === 'string' && pradr.adr.trim()) {
    return cleanLine(pradr.adr);
  }
  const a = pradr.addr || pradr;
  if (typeof a === 'string') return cleanLine(a);
  if (!a || typeof a !== 'object') return '';

  const rawParts = [
    a.flno,
    a.bno,
    a.bnm,
    a.st,
    a.loc,
    a.city,
    a.dst,
  ]
    .map(cleanLine)
    .filter(Boolean);

  const seen = new Set();
  const deduped = [];
  for (const part of rawParts) {
    const k = part.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(part);
  }
  const stcd = cleanLine(a.stcd);
  const pncd = cleanLine(a.pncd);
  if (stcd && !seen.has(stcd.toLowerCase())) {
    deduped.push(pncd ? `${stcd} - ${pncd}` : stcd);
  } else if (pncd) {
    deduped.push(pncd);
  }
  return deduped.join(', ');
}

/**
 * Extracts Profile, Proprietor/Partners (Name, DOB, Mobile, Email, PAN), Bank (Name, Account No, IFSC),
 * and Scheme/Frequency Preferences from copied GST Portal page text or saved HTML.
 */
export function parsePortalProfileText(rawInput) {
  const lines = stripHtmlToLines(rawInput);
  const joined = lines.join('\n');

  const gstinMatch = joined.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/i);
  const gstin = gstinMatch ? gstinMatch[1].toUpperCase() : '';
  const pan = gstin.length >= 12 ? gstin.substring(2, 12) : '';

  const isNoiseFieldVal = (v) =>
    !v ||
    /^(?:nil|na|-?n\/a-?|-+na-+|-|\(s\)|s\(s\)|status|select)$/i.test(cleanLine(v));

  const readLabeled = (regexList) => {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const re of regexList) {
        const m = line.match(re);
        if (m) {
          const inlineVal = cleanLine((m[1] || '').replace(/^[:|\-\s]+/, ''));
          if (!isNoiseFieldVal(inlineVal)) return inlineVal;
          const next = lines[i + 1];
          if (next && next.length < 180 && !/:$/.test(next)) {
            const nextClean = cleanLine(next.replace(/^\|+\s*/, ''));
            if (!isNoiseFieldVal(nextClean)) return nextClean;
          }
        }
      }
    }
    return '';
  };

  const legalName = readLabeled([
    /^(?:Legal\s+Name(?:\s+of\s+Business)?)\s*[:|\-]?\s*(.*)$/i,
  ]);
  const tradeName = readLabeled([
    /^(?:Trade\s+Name(?:,\s*if\s+any)?)\s*[:|\-]?\s*(.*)$/i,
  ]);
  const rawConstitution = readLabeled([
    /^(?:Constitution\s+of\s+Business)\s*[:|\-]?\s*(.*)$/i,
  ]);
  const constitution = mapConstitutionLabel(rawConstitution);

  const regDateRaw = readLabeled([
    /^(?:Date\s+of\s+Registration|Effective\s+Date\s+of\s+Registration)\s*[:|\-]?\s*(.*)$/i,
  ]);
  const regDate = normalizeGstDateToISO(regDateRaw);

  const cancelDateRaw = readLabeled([
    /^(?:Date\s+of\s+Cancellation|Cancellation\s+Date)\s*[:|\-]?\s*(.*)$/i,
  ]);
  const cancelDate = normalizeGstDateToISO(cancelDateRaw);

  let address = readLabeled([
    /^(?:Principal\s+Place\s+of\s+Business(?:\s+Address)?|Address\s+of\s+Principal\s+Place\s+of\s+Business)\s*[:|\-]?\s*(.*)$/i,
  ]);
  if (!address) {
    const idx = lines.findIndex(l =>
      /^(?:Principal\s+Place\s+of\s+Business(?:\s+Address)?|Address\s+of\s+Principal\s+Place\s+of\s+Business)$/i.test(l)
    );
    if (idx >= 0) {
      const addrLines = [];
      for (let j = idx + 1; j < Math.min(idx + 5, lines.length); j++) {
        const nxt = lines[j];
        if (/^(?:Additional\s+Place|State\s+Jurisdiction|Cent(?:er|ral)\s+Jurisdiction|Date\s+of|Taxpayer|Nature\s+of)/i.test(nxt)) break;
        if (nxt && !/:$/.test(nxt)) addrLines.push(nxt);
      }
      if (addrLines.length > 0) address = cleanLine(addrLines.join(', '));
    }
  }

  const rawStateJurisdiction = readLabeled([
    /^(?:State\s+Jurisdiction(?:\s+Details)?)\s*[:|\-]?\s*(.*)$/i,
  ]);
  const rawCentreJurisdiction = readLabeled([
    /^(?:Cent(?:re|er|ral)\s+Jurisdiction(?:\s+Details)?)\s*[:|\-]?\s*(.*)$/i,
  ]);
  const jurParsed = parseGstJurisdiction(rawStateJurisdiction, rawCentreJurisdiction);

  // Bank Details extraction
  let ifsc = '';
  const ifscLabeled = readLabeled([/^(?:IFSC(?:\s+Code)?)\s*[:|\-]?\s*(.*)$/i]);
  const ifscStrictMatch = (ifscLabeled || joined).match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/i);
  if (ifscStrictMatch) {
    ifsc = ifscStrictMatch[1].toUpperCase();
  }

  let accountNo = '';
  const accLabeled = readLabeled([
    /^(?:Bank\s+)?Account\s+(?:Number|No\.?|#)\s*[:|\-]?\s*(.*)$/i,
  ]);
  if (accLabeled) {
    const digitsMatch = accLabeled.match(/([0-9Xx*]{6,22})/);
    if (digitsMatch && digitsMatch[1].replace(/\D/g, '').length >= 4) {
      accountNo = digitsMatch[1].toUpperCase();
    }
  }
  if (!accountNo) {
    const bankContext = joined.match(/(?:Account\s*(?:No|Number)|A\/c\s*No)[^\d\n]{0,20}([0-9]{8,20})/i);
    if (bankContext) accountNo = bankContext[1];
  }

  let bankName = readLabeled([
    /^(?:Bank\s+Name|Name\s+of\s+(?:the\s+)?Bank)\s*[:|\-]?\s*(.*)$/i,
  ]);
  if (!bankName || /^[0-9]{6,}$/.test(bankName)) {
    const branchText = readLabeled([/^(?:Branch(?:\s+Name|\s+Details)?)\s*[:|\-]?\s*(.*)$/i]);
    bankName = inferBankNameFromIfsc(ifsc) || branchText || '';
  }

  const bankDetails = (bankName || accountNo || ifsc)
    ? { bankName, accountNo, ifsc }
    : undefined;

  // Stakeholder / Authorized Signatory / Partner / Proprietor extraction
  const stakeholders = [];
  const seenNames = new Set();
  const isSectionHeader = (l) =>
    /^(Promoters?\s*\/\s*Partners?|Details\s+of\s+Proprietor|Authorized\s+Signatory|Authorised\s+Signatory|Partner\s*#?\d*|Proprietor|Director\s*#?\d*|Stakeholder\s*#?\d*)/i.test(l);

  const pushPerson = (p) => {
    const cleanName = cleanLine(p.name).replace(/^(Mr\.?|Mrs\.?|Ms\.?|Shri\.?|Smt\.?)\s+/i, '');
    if (isNoiseName(cleanName)) return;
    const key = cleanName.toLowerCase();
    const existing = stakeholders.find(s => s.name.toLowerCase() === key);
    if (existing) {
      if (!existing.dob && p.dob) existing.dob = p.dob;
      if (!existing.mobile && p.mobile) existing.mobile = p.mobile;
      if (!existing.email && p.email) existing.email = p.email;
      if (!existing.pan && p.pan) existing.pan = p.pan;
      if (!existing.designation && p.designation) existing.designation = p.designation;
      return;
    }
    if (seenNames.has(key)) return;
    seenNames.add(key);
    stakeholders.push({
      id: `portal_${stakeholders.length + 1}_${Date.now().toString(36).slice(-4)}`,
      name: cleanName,
      mobile: p.mobile || '',
      email: p.email || '',
      dob: p.dob || '',
      pan: p.pan || '',
      designation: p.designation || '',
      address: '',
    });
  };

  // Block scan around Name / First Name labels
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nameMatch = line.match(/^(?:Full\s+Name|Name\s+of\s+(?:Partner|Proprietor|Director|Promoter|Signatory)|(?:Partner|Proprietor|Director|Promoter)\s+Name|Name)\s*[:|\-]\s*(.+)$/i);
    if (!nameMatch) continue;
    const candidateName = cleanLine(nameMatch[1].split('|')[0]);
    if (isNoiseName(candidateName)) continue;

    const windowText = lines.slice(i, Math.min(i + 14, lines.length)).join('\n');
    const mobMatch = windowText.match(/(?:Mobile(?:\s*No\.?|\s*Number)?|Phone)\s*[:|\-]?\s*(?:\+?91[\s-]?)?([6-9]\d{9})\b/i);
    const emailMatch = windowText.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
    const dobMatch = windowText.match(/(?:Date\s+of\s+Birth(?:\s*\([^)]+\))?|D\.?O\.?B\.?)\s*[:|\-\s]{0,16}(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i);
    const panMatch = windowText.match(/(?:PAN(?:\s*No\.?|\s*Number)?)\s*[:|\-]?\s*([A-Z]{5}[0-9]{4}[A-Z])\b/i);
    const desigMatch = windowText.match(/(?:Designation\s*(?:\/\s*Status)?|Designation|Status|Capacity)\s*[:|\-]?\s*(Managing Partner|Partner|Proprietor|Managing Director|Director|Karta|Trustee|Authori[sz]ed Signatory|Member)/i);

    pushPerson({
      name: candidateName,
      mobile: mobMatch?.[1] || '',
      email: emailMatch?.[1]?.toLowerCase() || '',
      dob: dobMatch ? normalizeGstDateToISO(dobMatch[1]) : '',
      pan: panMatch?.[1]?.toUpperCase() || '',
      designation: desigMatch ? normalizeDesignation(desigMatch[1]) : '',
    });
  }

  // Fallback global email / mobile / DOB scan for primary contacts
  const allMobiles = [...new Set([...joined.matchAll(/(?:\+?91[\s-]?)?([6-9]\d{9})\b/g)].map(m => m[1]))];
  const allEmails = [...new Set([...joined.matchAll(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g)].map(m => m[1].toLowerCase()))]
    .filter(e => !/@gst\.gov\.in$/i.test(e));
  const labeledDobMatch = joined.match(/(?:Date\s+of\s+Birth(?:\s*\([^)]+\))?|D\.?O\.?B\.?)\s*[:|\-\s]{0,16}(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i);
  const labeledDoiMatch = joined.match(/(?:Date\s+of\s+Incorporation|DOI)\s*[:|\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i);

  const primaryMobile = stakeholders[0]?.mobile || allMobiles[0] || '';
  const primaryEmail = stakeholders[0]?.email || allEmails[0] || '';
  const primaryDob = stakeholders[0]?.dob || (labeledDobMatch ? normalizeGstDateToISO(labeledDobMatch[1]) : '');
  const primaryDoi = labeledDoiMatch ? normalizeGstDateToISO(labeledDoiMatch[1]) : '';

  if (constitution === 'Proprietorship' && stakeholders.length > 0) {
    const consolidated = stakeholders.reduce((acc, item) => ({
      ...acc,
      name: cleanLine(legalName) || acc.name || item.name,
      designation: 'Proprietor',
      mobile: acc.mobile || item.mobile || primaryMobile,
      email: acc.email || item.email || primaryEmail,
      dob: acc.dob || item.dob || primaryDob,
      pan: acc.pan || item.pan || pan,
      address: acc.address || item.address || '',
    }), { ...stakeholders[0] });
    stakeholders.length = 0;
    stakeholders.push(consolidated);
  } else if (stakeholders.length > 0) {
    if (!stakeholders[0].mobile && primaryMobile) stakeholders[0].mobile = primaryMobile;
    if (!stakeholders[0].email && primaryEmail) stakeholders[0].email = primaryEmail;
    if (!stakeholders[0].dob && primaryDob) stakeholders[0].dob = primaryDob;
    if (!stakeholders[0].pan && pan && constitution === 'Proprietorship') stakeholders[0].pan = pan;
  }

  // Preference / Scheme Timeline extraction (handles My Profile, QRMP tables & File Returns Composition->Regular date banners)
  const timelineRaw = [];
  const dateTokenRegex = /(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s/.-]+[A-Za-z]{3,9}[\s/.,-]+\d{4})/;
  const dateTokenGlobalRegex = /(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s/.-]+[A-Za-z]{3,9}[\s/.,-]+\d{4})/g;

  const inferRegFreqFromText = (txt) => {
    const isWithdrawClause = /\b(?:opt(?:ed|ing)?\s*out|withdraw(?:n|al)?|migrat(?:ed|ion)|convert(?:ed)?\s*(?:into|to)\s*regular)\b/i.test(txt);
    const hasComp = /\b(?:Composition|CMP-?0?2|CMP-?0?8|GSTR-?4)\b/i.test(txt);
    const hasReg = /\b(?:Regular|Normal(?:\s+Taxpayer)?)\b/i.test(txt);
    let reg = null;
    if (isWithdrawClause && hasComp) reg = 'Regular';
    else if (hasComp && !hasReg) reg = 'Composition';
    else if (hasReg && !hasComp) reg = 'Regular';
    else if (hasComp && /\bRegular\b/i.test(txt) && txt.toLowerCase().indexOf('regular') < txt.toLowerCase().indexOf('composition')) reg = 'Regular';
    else if (hasComp) reg = 'Composition';
    if (!reg) return null;
    const freq = reg === 'Composition' ? 'Quarterly' : (/\b(?:qrmp|quarterly)\b/i.test(txt) ? 'Quarterly' : 'Monthly');
    return { regType: reg, filingFreq: freq, fromWithdrawal: isWithdrawClause && reg === 'Regular' };
  };

  const isSchemeExampleBoilerplate = (l) =>
    /^(?:\*{0,2}\s*please\s*note|for\s+example\s*:)/i.test(l) ||
    /\b(?:for\s+example\s*:|while\s+uploading\s+invoice|invoice\s+date\s+should\s+be|penal\s+action|if\s+the\s+taxpayer\s+was\s+regular\s+from|after\s+selecting\s+august\s+month|the\s+taxpayer\s+is\s+required\s+to\s+file\s+gstr3b)\b/i.test(l);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isSectionHeader(line) || isSchemeExampleBoilerplate(line)) continue;

    // 1) Tabular scheme rows e.g. "01/07/2017 | 02/10/2025 | Composition" or "03/10/2025 | 08/12/2026 | Regular"
    if (line.includes('|')) {
      const cells = line.split('|').map((c) => cleanLine(c)).filter(Boolean);
      const datesInCells = [];
      for (const cell of cells) {
        const dm = cell.match(dateTokenRegex);
        if (dm) {
          const iso = normalizeGstDateToISO(dm[1]);
          if (iso) datesInCells.push(iso);
        }
      }
      const schemeCell = cells.find((c) => /\b(?:Composition|Regular|Normal)\b/i.test(c));
      if (schemeCell && datesInCells.length >= 1) {
        const joinedCells = cells.join(' ');
        const inferred = inferRegFreqFromText(joinedCells);
        if (inferred) {
          const hasExplicitFreqWord = /\b(?:monthly|quarterly|qrmp)\b/i.test(joinedCells);
          const freqUnspecified = inferred.regType === 'Regular' && !hasExplicitFreqWord;
          timelineRaw.push({
            regType: inferred.regType,
            filingFreq: inferred.filingFreq,
            startDate: datesInCells[0],
            endDate: datesInCells[1] || '',
            priority: freqUnspecified ? 3 : 4,
            ...(freqUnspecified ? { freqUnspecified: true } : {}),
            ...(inferred.fromWithdrawal ? { fromWithdrawal: true } : {}),
          });
          continue;
        }
      }
    }

    // 2) Clause-by-clause scan (so single sentences containing BOTH Composition AND Regular periods extract both cleanly!)
    const clauses = line
      .split(/\s*(?:;|\band\b|\bthen\b|\bfollowed\s+by\b)\s*/i)
      .map((c) => c.trim())
      .filter(Boolean);

    let matchedAnyClause = false;
    for (const clause of clauses) {
      // Handle "Withdrawn/Opted out from Composition w.e.f. D1" OR "Converted from Composition to Regular from D1"
      const withdrawFromCompMatch = clause.match(
        /(?:opt(?:ed|ing)?\s*out\s*(?:of|from)?|withdraw(?:n|al)?\s*(?:from)?|ceas(?:ed|e)\s*to\s*be)\s*(?:the\s+)?(?:Composition|CMP-?02)[\s\S]{0,65}?(?:w\.?e\.?f\.?|with\s+effect\s+from|from|on|effective(?:\s+from)?)\s*[:\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s/.-]+[A-Za-z]{3,9}[\s/.,-]+\d{4})/i
      );
      if (withdrawFromCompMatch) {
        const sd = normalizeGstDateToISO(withdrawFromCompMatch[1]);
        if (sd) {
          timelineRaw.push({
            regType: 'Regular',
            filingFreq: /\b(?:qrmp|quarterly)\b/i.test(clause) ? 'Quarterly' : 'Monthly',
            startDate: sd,
            endDate: '',
            priority: 4,
            fromWithdrawal: true,
          });
          matchedAnyClause = true;
          continue;
        }
      }

      // Handle "Scheme ... from D1 (to D2)" OR "from D1 to D2 ... Scheme" OR "D1 - D2 ... Scheme"
      const hasSchemeWord = /\b(?:Composition|CMP-?0?2|CMP-?0?8|GSTR-?4|Regular|Normal(?:\s+Taxpayer)?)\b/i.test(clause);
      if (hasSchemeWord) {
        const dates = [];
        for (const m of clause.matchAll(dateTokenGlobalRegex)) {
          const iso = normalizeGstDateToISO(m[1]);
          if (iso) dates.push(iso);
        }
        const hasPeriodCue = /\b(?:from|effective|w\.?e\.?f\.?|between|period|upto|till|to|onwards|present|registered|opted|scheme|taxpayer|regular|composition)\b/i.test(clause);
        if (dates.length >= 1 && hasPeriodCue) {
          const isCompClause = /\b(?:Composition|CMP-?0?2|CMP-?0?8|GSTR-?4)\b/i.test(clause) &&
            !/\bconverted\s+(?:to|into)\s+Regular\b/i.test(clause);
          const isRegClause = /\b(?:Regular|Normal(?:\s+Taxpayer)?)\b/i.test(clause);
          if (isCompClause && !isRegClause) {
            timelineRaw.push({
              regType: 'Composition',
              filingFreq: 'Quarterly',
              startDate: dates[0],
              endDate: dates[1] || '',
              priority: 4,
            });
            matchedAnyClause = true;
            continue;
          }
          if (isRegClause && !isCompClause) {
            timelineRaw.push({
              regType: 'Regular',
              filingFreq: /\b(?:qrmp|quarterly)\b/i.test(clause) ? 'Quarterly' : 'Monthly',
              startDate: dates[0],
              endDate: dates[1] || '',
              priority: 4,
            });
            matchedAnyClause = true;
            continue;
          }
          // Both words appeared inside one clause (e.g. "Changed from Composition to Regular on 01/04/2023")
          if (isCompClause && isRegClause) {
            const compIdx = clause.search(/\b(?:Composition|CMP-?0?2)\b/i);
            const regIdx = clause.search(/\b(?:Regular|Normal(?:\s+Taxpayer)?)\b/i);
            if (dates.length >= 2 && compIdx < regIdx) {
              if (dates.length >= 3) {
                timelineRaw.push({ regType: 'Composition', filingFreq: 'Quarterly', startDate: dates[0], endDate: dates[1], priority: 4 });
                timelineRaw.push({ regType: 'Regular', filingFreq: /\b(?:qrmp|quarterly)\b/i.test(clause) ? 'Quarterly' : 'Monthly', startDate: dates[2], endDate: dates[3] || '', priority: 4 });
              } else {
                timelineRaw.push({ regType: 'Composition', filingFreq: 'Quarterly', startDate: dates[0], endDate: '', priority: 4 });
                timelineRaw.push({ regType: 'Regular', filingFreq: /\b(?:qrmp|quarterly)\b/i.test(clause) ? 'Quarterly' : 'Monthly', startDate: dates[1], endDate: '', priority: 4 });
              }
            } else {
              timelineRaw.push({
                regType: 'Regular',
                filingFreq: /\b(?:qrmp|quarterly)\b/i.test(clause) ? 'Quarterly' : 'Monthly',
                startDate: dates[0],
                endDate: dates[1] || '',
                priority: 4,
                fromWithdrawal: true,
              });
            }
            matchedAnyClause = true;
            continue;
          }
        }
      }
    }
    if (matchedAnyClause) continue;

    // 3) Preference row containing FY + Quarter + Monthly/Quarterly e.g. "2024-25 | Apr-Jun (Q1) | Quarterly"
    const fyMatch = line.match(/\b(20\d{2})\s*[-–]\s*(\d{2,4})\b/);
    const qMatch = line.match(/\b(Q[1-4]|Apr(?:il)?\s*-\s*Jun(?:e)?|Jul(?:y)?\s*-\s*Sep(?:t(?:ember)?)?|Oct(?:ober)?\s*-\s*Dec(?:ember)?|Jan(?:uary)?\s*-\s*Mar(?:ch)?)\b/i);
    const freqMatch = line.match(/\b(Quarterly|Monthly|Composition)\b/i);
    if (fyMatch && (qMatch || /From\s*:/i.test(line)) && freqMatch) {
      const startYr = parseInt(fyMatch[1], 10);
      const token = freqMatch[1].toLowerCase();
      const entryReg = token === 'composition' || /composition/i.test(line) ? 'Composition' : 'Regular';
      const entryFreq = entryReg === 'Composition' ? 'Quarterly' : (token === 'quarterly' ? 'Quarterly' : 'Monthly');
      if (qMatch) {
        const qt = qMatch[1].toLowerCase();
        const qDef = qt.includes('q1') || qt.includes('apr')
          ? FY_QUARTER_DEFS[0]
          : qt.includes('q2') || qt.includes('jul')
            ? FY_QUARTER_DEFS[1]
            : qt.includes('q3') || qt.includes('oct')
              ? FY_QUARTER_DEFS[2]
              : FY_QUARTER_DEFS[3];
        const sYr = startYr + qDef.startYearOffset;
        const eYr = startYr + qDef.endYearOffset;
        timelineRaw.push({
          regType: entryReg,
          filingFreq: entryFreq,
          startDate: `${sYr}-${String(qDef.startMonth).padStart(2, '0')}-01`,
          endDate: `${eYr}-${String(qDef.endMonth).padStart(2, '0')}-${String(qDef.endDay).padStart(2, '0')}`,
        });
      }
    }
  }

  const mergedTimeline = mergeContiguousHistory(timelineRaw, '');
  const inferredRegType = readLabeled([/^(?:Taxpayer\s+Type)\s*[:|\-]?\s*(.*)$/i]);
  const activeRegType = /composition/i.test(inferredRegType)
    ? 'Composition'
    : mergedTimeline.length > 0
      ? mergedTimeline[mergedTimeline.length - 1].regType
      : (inferredRegType ? 'Regular' : undefined);

  const freqLabel = readLabeled([/^(?:Return\s+Filing\s+Frequency|Selected\s+Frequency|Filing\s+Frequency(?:\s+Preference)?)\s*[:|\-]?\s*(.*)$/i]);
  const activeFreq = activeRegType === 'Composition'
    ? 'Quarterly'
    : /quarterly/i.test(freqLabel)
      ? 'Quarterly'
      : /monthly/i.test(freqLabel)
        ? 'Monthly'
        : (mergedTimeline.length > 0 ? mergedTimeline[mergedTimeline.length - 1].filingFreq : undefined);

  return {
    source: 'portal_profile',
    gstin,
    pan,
    legalName,
    tradeName: tradeName || legalName,
    constitution,
    regDate,
    cancelDate,
    address,
    jurisdictionType: rawStateJurisdiction || rawCentreJurisdiction ? jurParsed.jurisdictionType : undefined,
    sector: jurParsed.sector,
    range: jurParsed.range,
    rawStateJurisdiction: jurParsed.rawStateJurisdiction,
    rawCentreJurisdiction: jurParsed.rawCentreJurisdiction,
    mobile: primaryMobile,
    email: primaryEmail,
    dob: primaryDob,
    doi: primaryDoi,
    regType: activeRegType,
    filingFreq: activeFreq,
    bankDetails,
    stakeholders,
    filingHistory: mergedTimeline,
  };
}

function lastDayOfMonth(year, monthNum) {
  return new Date(year, monthNum, 0).getDate();
}

function shiftIsoDays(isoDate, deltaDays) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '';
  const dt = new Date(`${isoDate}T00:00:00Z`);
  if (isNaN(dt.getTime())) return '';
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().split('T')[0];
}

export function mergeContiguousHistory(entries, cancelDate = '') {
  if (!Array.isArray(entries) || entries.length === 0) return [];

  const normalized = entries
    .filter((e) => e?.startDate && /^\d{4}-\d{2}-\d{2}$/.test(e.startDate))
    .filter((e) => !e.endDate || e.endDate >= e.startDate)
    .map((e) => ({
      ...e,
      priority: Number(e.priority ?? (e.freqUnspecified ? 3 : (e.regType === 'Composition' ? 2 : 1))),
    }));

  // Split/trim any `freqUnspecified` Regular intervals (e.g. "Regular" row on File Returns table without Monthly/QRMP info)
  // around higher-priority Opt-in / explicit intervals so Quarterly (QRMP) and pre-2021 Regular Monthly gaps are both preserved.
  const expanded = [];
  for (const item of normalized) {
    if (!item.freqUnspecified) {
      expanded.push(item);
      continue;
    }
    const blockers = normalized
      .filter((o) => o !== item && o.priority > item.priority && o.startDate)
      .map((o) => ({ start: o.startDate, end: o.endDate || '9999-12-31' }))
      .sort((a, b) => a.start.localeCompare(b.start));

    let curStart = item.startDate;
    const rawEnd = item.endDate || '9999-12-31';
    for (const blk of blockers) {
      if (blk.end < curStart) continue;
      if (blk.start > rawEnd) break;
      if (blk.start > curStart) {
        const pieceEnd = shiftIsoDays(blk.start, -1);
        if (pieceEnd >= curStart) {
          expanded.push({ ...item, startDate: curStart, endDate: pieceEnd });
        }
      }
      if (blk.end >= '9999-12-31') {
        curStart = '9999-12-31';
        break;
      }
      const nextStart = shiftIsoDays(blk.end, 1);
      if (nextStart > curStart) curStart = nextStart;
      if (curStart > rawEnd) break;
    }
    if (curStart <= rawEnd && curStart < '9999-12-31') {
      expanded.push({ ...item, startDate: curStart, endDate: item.endDate || '' });
    }
  }

  // Drop lower-priority intervals (e.g., generic getfydtls Monthly rows) that fall inside
  // any higher-priority evidence span (e.g., actual CMP-08 / GSTR-4 / CMP-02 Composition spans).
  const filtered = expanded.filter((item) => {
    const itemEnd = item.endDate || item.startDate;
    return !expanded.some((other) => {
      if (other === item || other.priority <= item.priority) return false;
      const otherEnd = other.endDate || '9999-12-31';
      return item.startDate >= other.startDate && itemEnd <= otherEnd;
    });
  });

  // Deduplicate overlapping identical startDates by preferring higher priority
  // (explicit_scheme / Opt-in QRMP > generic preference)
  const byStart = new Map();
  for (const e of filtered) {
    const prev = byStart.get(e.startDate);
    if (!prev || e.priority >= prev.priority) {
      byStart.set(e.startDate, e);
    }
  }

  const sorted = Array.from(byStart.values()).sort((a, b) => a.startDate.localeCompare(b.startDate));

  const merged = [];
  for (const item of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && prev.regType === item.regType && prev.filingFreq === item.filingFreq) {
      prev.endDate = !item.endDate ? '' : (!prev.endDate || item.endDate > prev.endDate ? item.endDate : prev.endDate);
    } else {
      merged.push({
        id: `hist_${merged.length + 1}_${item.startDate}`,
        regType: item.regType,
        filingFreq: item.filingFreq,
        startDate: item.startDate,
        endDate: item.endDate || '',
      });
    }
  }

  // Close/trim preceding segments cleanly against the next transition startDate - 1 day
  for (let i = 0; i < merged.length - 1; i++) {
    if (!merged[i].endDate || merged[i].endDate >= merged[i + 1].startDate) {
      const clampedEnd = shiftIsoDays(merged[i + 1].startDate, -1);
      if (clampedEnd) merged[i].endDate = clampedEnd;
    }
  }

  const nonDegenerate = merged.filter((m) => !m.endDate || m.endDate >= m.startDate);

  // Keep open-ended active interval if entity is active (no cancelDate)
  if (!cancelDate && nonDegenerate.length > 0) {
    nonDegenerate[nonDegenerate.length - 1].endDate = '';
  }
  return nonDegenerate;
}

/**
 * Analyzes Multi-FY GST return results (from `taxpayerReturnDetails`) to determine:
 * 1) Contiguous scheme/frequency history (`Regular Monthly`, `Regular QRMP`, `Composition`)
 * 2) Earliest & latest filed return period ("kab se kahan tak return file hui")
 */
export function buildHistoryFromReturnRecords(fyResults, regDate = '', cancelDate = '') {
  const ordered = [...(fyResults || [])].sort((a, b) => String(a.fy).localeCompare(String(b.fy)));
  const quarterSegments = [];
  let earliestFiled = null;
  let latestFiled = null;
  let totalFiled = 0;

  for (const { fy, result } of ordered) {
    if (!result || !fy) continue;
    const startYear = parseInt(String(fy).split('-')[0], 10);
    if (isNaN(startYear)) continue;

    // Scan each month chronologically for filed range display
    for (const mDef of FY_MONTH_DEFS) {
      const calYear = startYear + mDef.yearOffset;
      const monthIsoStart = `${calYear}-${String(mDef.monthNum).padStart(2, '0')}-01`;
      const r1m = result.monthly?.GSTR1?.[mDef.name];
      const r3bm = result.monthly?.GSTR3B?.[mDef.name];
      const mFiled = Boolean(r1m?.filed || r3bm?.filed);
      if (mFiled) {
        totalFiled++;
        const label = `${mDef.name.slice(0, 3)} ${calYear}`;
        if (!earliestFiled || monthIsoStart < earliestFiled.iso) {
          earliestFiled = { iso: monthIsoStart, label, dof: r3bm?.dof || r1m?.dof || '' };
        }
        if (!latestFiled || monthIsoStart >= latestFiled.iso) {
          latestFiled = { iso: monthIsoStart, label, dof: r3bm?.dof || r1m?.dof || '' };
        }
      }
    }

    // Scan each quarter for scheme + quarterly filed range
    for (const qDef of FY_QUARTER_DEFS) {
      const sYr = startYear + qDef.startYearOffset;
      const eYr = startYear + qDef.endYearOffset;
      const qStart = `${sYr}-${String(qDef.startMonth).padStart(2, '0')}-01`;
      const qEnd = `${eYr}-${String(qDef.endMonth).padStart(2, '0')}-${String(lastDayOfMonth(eYr, qDef.endMonth)).padStart(2, '0')}`;

      if (regDate && qEnd < regDate) continue;
      if (cancelDate && qStart > cancelDate) continue;

      const qCmp = result.quarterly?.CMP08?.[qDef.key] || result.quarterly?.GSTR4?.[qDef.key];
      const qR3b = result.quarterly?.GSTR3B?.[qDef.key];
      const qR1 = result.quarterly?.GSTR1?.[qDef.key];
      const annGstr4 = result.annual?.GSTR4;
      const hasMonthlyR3b = qDef.months.some(m => Boolean(result.monthly?.GSTR3B?.[m]));
      const hasMonthlyR1 = qDef.months.some(m => Boolean(result.monthly?.GSTR1?.[m]));
      const qFiled = Boolean(qCmp?.filed || qR3b?.filed || qR1?.filed || (!hasMonthlyR3b && !qR3b && annGstr4?.filed));
      if (qFiled) {
        totalFiled++;
        const qLabel = `${qDef.key} ${fy}`;
        if (!earliestFiled || qStart < earliestFiled.iso) {
          earliestFiled = { iso: qStart, label: qLabel, dof: qCmp?.dof || qR3b?.dof || qR1?.dof || annGstr4?.dof || '' };
        }
        if (!latestFiled || qEnd >= latestFiled.iso) {
          latestFiled = { iso: qEnd, label: qLabel, dof: qCmp?.dof || qR3b?.dof || qR1?.dof || annGstr4?.dof || '' };
        }
      }

      let qRegType = null;
      let qFreq = null;

      if (qCmp) {
        qRegType = 'Composition';
        qFreq = 'Quarterly';
      } else if (qR3b || qR1) {
        qRegType = 'Regular';
        qFreq = 'Quarterly';
      } else if (hasMonthlyR3b || hasMonthlyR1) {
        qRegType = 'Regular';
        qFreq = 'Monthly';
      } else if (annGstr4) {
        qRegType = 'Composition';
        qFreq = 'Quarterly';
      }

      if (qRegType && qFreq) {
        const clampedStart = regDate && regDate > qStart ? regDate : qStart;
        const clampedEnd = cancelDate && cancelDate < qEnd ? cancelDate : qEnd;
        quarterSegments.push({
          regType: qRegType,
          filingFreq: qFreq,
          startDate: clampedStart,
          endDate: clampedEnd,
          priority: qRegType === 'Composition' ? 2 : 2,
        });
      }
    }
  }

  const filingHistory = mergeContiguousHistory(quarterSegments, cancelDate);
  const latestSegment = filingHistory[filingHistory.length - 1];

  return {
    filingHistory,
    activeRegType: latestSegment?.regType,
    activeFilingFreq: latestSegment?.filingFreq,
    filedFrom: earliestFiled?.label || '',
    filedTo: latestFiled?.label || '',
    latestDof: latestFiled?.dof || '',
    totalFiledRecordsFound: totalFiled,
  };
}

function parseIndianCurrencyNumber(str) {
  if (!str) return undefined;
  const cleaned = String(str).replace(/[₹RsINR,\s]/gi, '').replace(/\/-$/, '');
  const m = cleaned.match(/^(\d+(?:\.\d{1,2})?)$/);
  if (!m) return undefined;
  const num = Number(m[1]);
  return Number.isFinite(num) ? num : undefined;
}

export function normalizeGstFinancialYear(raw) {
  const s = cleanLine(String(raw || '').split('|')[0]);
  if (!s) return '';

  const fyPair = s.match(/\b(20\d{2})\s*[-–to/]+\s*(\d{2,4})\b/i);
  if (fyPair) {
    const startY = Number(fyPair[1]);
    const endRaw = fyPair[2];
    const endY = endRaw.length === 2 ? Number(`${String(startY).slice(0, 2)}${endRaw}`) : Number(endRaw);
    if (startY >= 2017 && endY >= startY && endY <= startY + 1) {
      return `${startY}-${String(startY + 1).slice(-2)}`;
    }
  }

  const shortFyPair = s.match(/\b(?:FY\s*)?([12]\d)\s*[-–/]\s*([12]\d)\b/i);
  if (shortFyPair) {
    const startY = 2000 + Number(shortFyPair[1]);
    const endY = 2000 + Number(shortFyPair[2]);
    if (startY >= 2017 && endY === startY + 1) {
      return `${startY}-${String(endY).slice(-2)}`;
    }
  }

  // ISO Date e.g. "2026-06-01"
  const isoDateM = s.match(/\b(20\d{2})[/.-](0?[1-9]|1[0-2])[/.-](0?[1-9]|[12]\d|3[01])\b/);
  if (isoDateM) {
    const y = Number(isoDateM[1]);
    const m = Number(isoDateM[2]);
    if (y >= 2017 && m >= 1 && m <= 12) {
      const fyStart = m >= 4 ? y : y - 1;
      return `${fyStart}-${String(fyStart + 1).slice(-2)}`;
    }
  }

  // Date range e.g. "01/04/2021 to 31/03/2022" or "Apr 2021 - Mar 2022" or "01/07/2017 to 31/03/2018"
  const mNames = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const dateRangeMatch = s.match(
    /(\d{1,2}[/.-]\d{1,2}[/.-](20\d{2})|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+(20\d{2}))/i
  );
  if (dateRangeMatch) {
    const token = dateRangeMatch[1];
    let monthNum = 0;
    let yrNum = 0;
    const dmyM = token.match(/^\d{1,2}[/.-](\d{1,2})[/.-](20\d{2})$/);
    if (dmyM) {
      monthNum = Number(dmyM[1]);
      yrNum = Number(dmyM[2]);
    } else {
      const mY = token.match(/([A-Za-z]{3})[a-z]*[\s,-]+(20\d{2})/);
      if (mY) {
        monthNum = mNames[mY[1].toLowerCase()] || 0;
        yrNum = Number(mY[2]);
      }
    }
    if (yrNum >= 2017 && monthNum >= 1 && monthNum <= 12) {
      const fyStart = monthNum >= 4 ? yrNum : yrNum - 1;
      return `${fyStart}-${String(fyStart + 1).slice(-2)}`;
    }
  }

  const mmYyyy = s.match(/\b(0?[1-9]|1[0-2])[/.-](20\d{2})\b/);
  if (mmYyyy) {
    const m = Number(mmYyyy[1]);
    const y = Number(mmYyyy[2]);
    if (y >= 2017) {
      const fyStart = m >= 4 ? y : y - 1;
      return `${fyStart}-${String(fyStart + 1).slice(-2)}`;
    }
  }

  return '';
}

const GST_ARN_LABELED_RE =
  /(?:Acknowledgement\s*Reference\s*Number\s*\(?ARN\)?|Application\s*Reference\s*Number\s*\(?ARN\)?|Acknowledgment\s*(?:\(?\s*ARN\s*\)?|No\.?)|Reply\s*(?:Ref(?:erence)?\s*No\.?|ARN)|APL-?01\s*ARN|\bA\.?R\.?N\.?)\s*(?:is|no\.?|number)?\s*[\s:|\-]+\s*([A-Z]{2}[0-9A-Z]{10,18})/i;
const GST_ARN_TOKEN_RE =
  /\b((?:[Aa][Aa]|[Aa][Bb]|[Mm][Aa]|[Mm][Bb])[0-9A-Za-z]{10,18}|(?!ZD\d)[A-Z]{2}\d{6}[0-9A-Z]{5,11})\b/;

/**
 * Extracts structured GST Notice / Appeal / Adjudication Order fields from
 * downloaded PDF text or copied GST Portal "Additional Notices & Orders" / "Appeals" text.
 */
export function parseLitigationDocumentText(rawInput, categoryHint = 'Notice') {
  const sanitizedInput = String(rawInput || '')
    .replace(/©\s*20\d{2}\s*[-–]\s*\d{2,4}\s*Goods\s+and\s+Services\s+Tax\s+Network[^\n]*/gi, '')
    .replace(/Site\s+Last\s+Updated\s+on\s+[^\n]*/gi, '')
    .replace(/Designed\s*&\s*Developed\s+by\s+GSTN[^\n]*/gi, '');
  const lines = stripHtmlToLines(sanitizedInput);
  const joined = lines.join('\n');
  const flat = cleanLine(joined);

  const gstinMatch = flat.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/i);
  const gstin = gstinMatch ? gstinMatch[1].toUpperCase() : '';

  const isNoiseFieldVal = (v) =>
    !v ||
    /^(?:nil|na|-?n\/a-?|-+na-+|-|\(s\)|s\(s\)|status|select)$/i.test(cleanLine(v));

  const readLabeled = (regexList) => {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const re of regexList) {
        const m = line.match(re);
        if (m) {
          const inlineVal = cleanLine((m[1] || '').replace(/^[:|\-\s]+/, ''));
          if (!isNoiseFieldVal(inlineVal)) return inlineVal;
          const next = lines[i + 1];
          if (next && next.length < 180 && !/:$/.test(next)) {
            const nextClean = cleanLine(next.replace(/^\|+\s*/, ''));
            if (!isNoiseFieldVal(nextClean)) return nextClean;
          }
        }
      }
    }
    return '';
  };

  const tradeName = readLabeled([
    /^(?:Trade\s*Name|Legal\s*Name|Name\s+of\s+(?:the\s+)?Taxpayer|Taxpayer\s*Name|M\/s\.?)\s*[:|\-]?\s*(.*)$/i,
  ]);

  // Detect Form Type e.g. DRC-01, DRC-01A, DRC-07, ASMT-10, ASMT-12, APL-01, APL-04, REG-17
  const formMatch = flat.match(
    /\b(?:FORM\s*(?:GST\s*)?)?(DRC-?01A|DRC-?01|DRC-?05|DRC-?06|DRC-?07|ASMT-?10|ASMT-?11|ASMT-?12|ASMT-?13|APL-?01|APL-?02|APL-?04|APL-?05|GSTR-?3A|REG-?03|REG-?17|MOV-?07|ADT-?01|RFD-?08)\b/i
  );
  const formType = formMatch ? formMatch[1].toUpperCase().replace(/^([A-Z]+)-?(\d+[A-Z]?)$/, '$1-$2') : '';

  const isOrderDocument = Boolean(
    /DRC-07|ASMT-12|DRC-05|APL-04/i.test(formType) ||
    /\b(?:Order[-\s]+in[-\s]+(?:Original|Appeal)|Summary\s+of\s+(?:the\s+)?Order|Adjudication\s+Order|Appellate\s+Order|Demand\s+Order|Drop\s+Order|Proceedings\s+Dropped)\b/i.test(joined)
  );
  const docKind = isOrderDocument ? 'Order' : 'Notice';

  // Notice / Case ID / Reference No (ZD... or RFN or labeled Reference No / SCN No)
  const labeledRef = readLabeled([
    /^(?:Notice\s*Ref(?:erence)?\s*No\.?|SCN\s*(?:Ref(?:erence)?\s*)?No\.?|Order\s*(?:Ref(?:erence)?\s*)?No\.?|Reference\s*(?:No\.?|Number|ID)|Ref\.?\s*No\.?|Case\s*ID)\s*[:|\-]?\s*(.*)$/i,
  ]);
  const inlineOrderOrPrimaryRef = flat.match(
    /\b(?:Order\s*(?:Ref(?:erence)?\s*)?No\.?|(?<!SCN\s)(?<!Notice\s)Ref\.?\s*No\.?|Reference\s*(?:No\.?|Number|ID)|Case\s*ID)\s*[:|\-]?\s*([A-Z0-9/-]{6,32})\b/i
  )?.[1];
  const zdRefMatch = flat.match(/\b(ZD\d{2}[0-9A-Z]{8,16})\b/i);
  const oioOrderMatch = readLabeled([
    /^(?:OIO\s*(?:No\.?|Ref)|Order[-\s]+in[-\s]+Original\s*No\.?|Impugned\s*Order\s*No\.?)\s*[:|\-]?\s*(.*)$/i,
  ]);
  const referenceNo =
    (labeledRef ? cleanLine(labeledRef.split('|')[0]) : '') ||
    (inlineOrderOrPrimaryRef && !/^(?:NA|NIL|NONE|NO|DATE|DATED)$/i.test(inlineOrderOrPrimaryRef)
      ? inlineOrderOrPrimaryRef.toUpperCase()
      : '') ||
    (zdRefMatch?.[1]?.toUpperCase() || '') ||
    oioOrderMatch ||
    '';

  // ARN / Reply Ref / Application Reference Number (AA... or MA... or labeled ARN)
  const labeledArn = readLabeled([
    /^(?:ARN|A\.R\.N\.?|Application\s+Reference\s+Number|Reply\s+(?:Ref(?:erence)?\s*No\.?|ARN)|APL-?01\s*ARN|Acknowledgment\s*No\.?)\s*[:|\-]?\s*(.*)$/i,
  ]);
  const arnTokenMatch = flat.match(GST_ARN_TOKEN_RE);
  const labeledArnRaw = labeledArn ? cleanLine(labeledArn.split('|')[0]).split(/\s+/)[0] : '';
  const labeledArnClean =
    labeledArnRaw &&
    labeledArnRaw.length >= 8 &&
    /\d{3,}/.test(labeledArnRaw) &&
    !/^(?:NA|NIL|NONE|PENDING|REPLY|NOTICE|ORDER|DROP|AGAINST|FILED|TYPE|DATE|DATED|STATUS)$/i.test(labeledArnRaw)
      ? labeledArnRaw.toUpperCase()
      : '';
  const arn = labeledArnClean || (arnTokenMatch?.[1]?.toUpperCase() || '');

  // DIN / RFN
  const labeledDin = readLabeled([
    /^(?:CBIC[-\s]?DIN|DIN|RFN|Document\s+Identification\s+Number)\s*[:|\-]?\s*(.*)$/i,
  ]);
  const cbicDinToken =
    flat.match(/(?:CBIC[-\s]?DIN|RFN|DIN)\s*[:|\-]?\s*([0-9A-Z][0-9A-Z/-]{9,28})\b/i)?.[1] ||
    flat.match(/\b(20\d{2}[0-9]{2}[A-Z]{2}\d{8,14}[A-Z0-9]*)\b/i)?.[1] ||
    '';
  const din = (labeledDin ? cleanLine(labeledDin.split('|')[0]) : '') || cbicDinToken.toUpperCase();

  const filingNo = readLabeled([
    /^(?:Filing\s*No\.?|Case\s*No\.?|Appeal\s*(?:No\.?|Case\s*No\.?)|APL-?02\s*Ref)\s*[:|\-]?\s*(.*)$/i,
  ]);

  // Section detection (73, 74, 61, 107, 112, 129, 130, 46, etc.)
  const labeledSection = readLabeled([
    /^(?:Section|Act\s*\/\s*Section|Provision|Under\s+Section)\s*[:|\-]?\s*(.*)$/i,
  ]);
  const explicitHeadingSecMatch = joined.match(
    /(?:Show\s+Cause\s+Notice|SCN|Order\s+(?:of|for)\s+(?:Determination|Creation\s+of\s+Demand|Drop)|Summary\s+of\s+(?:the\s+)?(?:Notice|Order)|Adjudication\s+Order|Determination\s+of\s+Tax|Proceedings?)\s*(?:u\/s|under\s+section|section|sec\.?)\s*(73(?:\(\d+\))?|74(?:\(\d+\))?|61(?:\(\d+\))?|107(?:\(\d+\))?|112(?:\(\d+\))?|125|129|130|46)\b/i
  );
  const labeledSecMatch = (labeledSection || '').match(/\b(?:u\/s|under\s+section|section|sec\.?)?\s*(73(?:\(\d+\))?|74(?:\(\d+\))?|61(?:\(\d+\))?|107(?:\(\d+\))?|112(?:\(\d+\))?|117|125|129|130|142|148|46|50)\b/i);
  const sectionInline = joined.match(/\b(?:u\/s|under\s+section|section|sec\.?)\s*(73(?:\(\d+\))?|74(?:\(\d+\))?|61(?:\(\d+\))?|107(?:\(\d+\))?|112(?:\(\d+\))?|117|125|129|130|142|148|46|50)\b/i);
  const sectionFallback = formType === 'ASMT-10' || formType === 'ASMT-12'
    ? '61'
    : formType === 'APL-01' || formType === 'APL-04'
      ? '107'
      : formType === 'APL-05'
        ? '112'
        : categoryHint === 'Appeal'
          ? '107'
          : '';
  let section =
    labeledSecMatch?.[1] ||
    explicitHeadingSecMatch?.[1] ||
    sectionInline?.[1] ||
    (labeledSection ? cleanLine(labeledSection.split('|')[0]) : '') ||
    sectionFallback;
  if (/^74/i.test(String(section || '')) && /\b(?:u\/s|under\s+section|section|sec\.?)\s*73\s*\/\s*74\b|\b73\s*\([^)]*\)/i.test(joined)) {
    if (!/\b(?:fraud|wilful|willful|suppression\s+of\s+facts|mis-?statement)\b/i.test(joined)) {
      section = '73';
    }
  }

  // Tax Period / Financial Year (normalize "2021-22", "2021-2022", "Apr 2021 - Mar 2022", "01/04/2021 to 31/03/2022", etc.)
  const periodLabeled = readLabeled([
    /^(?:Financial\s*Year(?:\s*\(s\)|s)?|F\.?\s*Y\.?|Tax\s*Period(?:\s*\(s\)|s)?(?:\s*\/\s*F\.?\s*Y\.?)?|Dispute\s*Period|Period(?:\s*\(s\)|s)?(?:\s+of\s+(?:Tax|Demand|Dispute|Assessment|Appeal))?)\s*[:|\-]?\s*(.*)$/i,
  ]);
  const inlinePeriodM =
    joined.match(/(?:Financial\s*Year(?:\s*\(s\)|s)?|F\.?\s*Y\.?|Tax\s*Period(?:\s*\(s\)|s)?|Dispute\s*Period|for\s+the\s+(?:Tax\s*)?Period|pertaining\s+to(?:\s+the)?(?:\s+(?:F\.?\s*Y\.?|Financial\s*Year|Tax\s*Period))?|during\s+(?:the\s+)?(?:F\.?\s*Y\.?|Financial\s*Year)|Period(?:\s+of\s+(?:Demand|Tax|Dispute|Assessment))?)\s*(?:[:|\-]\s*|\n\s*|\s+is\s+|\s+)([^\n]{4,70})/i) ||
    joined.match(/\b(0?[1-9]|[12]\d|3[01])[/.-](0?[1-9]|1[0-2])[/.-](20\d{2})\s*(?:to|-|–)\s*(?:0?[1-9]|[12]\d|3[01])[/.-](?:0?[1-9]|1[0-2])[/.-](20\d{2})\b/i) ||
    joined.match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[,\s]+(20\d{2})\s*(?:to|-|–)\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[,\s]+(20\d{2})\b/i);
  const fyMatch = (periodLabeled || inlinePeriodM?.[1] || joined).match(/\b((?:20\d{2}\s*[-–]\s*\d{2,4})|(?:FY\s*[12]\d\s*[-–]\s*[12]\d))\b/i);
  const normalizedFy =
    normalizeGstFinancialYear(periodLabeled) ||
    normalizeGstFinancialYear(inlinePeriodM?.[1] || '') ||
    normalizeGstFinancialYear(inlinePeriodM?.[0] || '') ||
    (fyMatch ? normalizeGstFinancialYear(fyMatch[1]) : '') ||
    '';
  const cleanLabeledPeriod = periodLabeled ? cleanLine(periodLabeled.split('|')[0]) : '';
  const taxPeriod =
    normalizedFy ||
    (cleanLabeledPeriod && /\b20\d{2}\b/.test(cleanLabeledPeriod) && !isNoiseFieldVal(cleanLabeledPeriod)
      ? cleanLabeledPeriod
      : '');

  const issuingAuthority = readLabeled([
    /^(?:Issued\s*By|Issuing\s*Authority|Designation(?:\s+of\s+Officer)?|Proper\s*Officer|Jurisdiction|Adjudicating\s*Authority|Appellate\s*Authority)\s*[:|\-]?\s*(.*)$/i,
  ]);

  // Date extractors (line-start label-value OR mid-line inline label-value)
  const DATE_TOKEN_RE = /(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})/i;
  const extractLabeledDate = (lineLabels, inlinePatterns = []) => {
    const raw = readLabeled(lineLabels);
    if (raw) {
      const iso = normalizeGstDateToISO(raw.match(DATE_TOKEN_RE)?.[1] || raw);
      if (iso) return iso;
    }
    for (const pat of inlinePatterns) {
      const m = joined.match(pat) || flat.match(pat);
      if (m?.[1]) {
        const iso = normalizeGstDateToISO(m[1]);
        if (iso) return iso;
      }
    }
    return '';
  };

  const issuedDate = extractLabeledDate(
    [/^(?:Date\s+of\s+(?:Issue|Issuance)|Notice\s*Date|Issue\s*Date|Issued\s*(?:On|Date)|Dated)\s*[:|\-]?\s*(.*)$/i],
    [/(?:Date\s+of\s+(?:Issue|Issuance)|Notice\s*Date|Issue\s*Date|SCN\s*Date)\s*[:|\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})/i]
  );
  const dueDate = extractLabeledDate(
    [/^(?:Due\s*Date(?:\s+for\s+(?:Reply|Filing))?|Last\s+Date(?:\s+to\s+Reply)?|Reply\s+Due\s*Date|Filing\s*Deadline)\s*[:|\-]?\s*(.*)$/i],
    [/(?:Due\s*Date(?:\s+for\s+(?:Reply|Filing))?|Reply\s+Due\s*Date|Last\s+Date\s+to\s+Reply)\s*[:|\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})/i]
  );
  const filedDate = extractLabeledDate(
    [/^(?:Date\s+of\s+Filing(?:\s+of\s+(?:Reply|Appeal))?|Reply\s*(?:Filed\s*|Submission\s*)?Date|Submission\s*Date|Appeal\s*Filing\s*Date|Application\s*Date|ARN\s*Date|Filed\s*(?:On|Date))\s*[:|\-]?\s*(.*)$/i],
    [/(?:Date\s+of\s+Filing(?:\s+of\s+(?:Reply|Appeal))?|Reply\s*(?:Filed\s*|Submission\s*)?Date|Appeal\s*Filing\s*Date|APL-?01\s*(?:Filing\s*)?Date|DRC-?06\s*(?:Filing\s*)?Date|ARN\s*Date)\s*[:|\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})/i]
  );

  // Pick the latest/last hearing date when multiple hearing dates appear in text/table
  const hearingIsoCandidates = [];
  const lineHearingDate = extractLabeledDate(
    [/^(?:(?:Last|Next|Personal)?\s*Hearing\s*Date|Date\s+of\s+(?:Personal\s+)?Hearing|Date\s+Fixed\s+for\s+(?:Personal\s+)?Hearing|Hearing\s*(?:Scheduled|Fixed)\s*(?:On|For|Date)|Adjourned\s*(?:To|Date)|PH\s*Date)\s*[:|\-]?\s*(.*)$/i]
  );
  if (lineHearingDate) hearingIsoCandidates.push(lineHearingDate);
  const hearingInlineRe =
    /(?:(?:Last|Next|Personal)?\s*Hearing\s*Date|Date\s+of\s+(?:Personal\s+)?Hearing|Date\s+Fixed\s+for\s+(?:Personal\s+)?Hearing|Hearing\s*(?:is\s+|will\s+be\s+|has\s+been\s+)?(?:Scheduled|Fixed|Held|Posted)\s*(?:On|For|To|Date)|Adjourned\s*(?:To|Date)|PH\s*Date)\s*[:|\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})/gi;
  const hearingClauseRe =
    /(?:personal\s+)?hearing\b[^\r\n]{0,85}?(?:\b(?:scheduled|fixed|adjourned|posted|held|conducted)\b[^\r\n]{0,25})?\b(?:on|for|to|date)\s*[:|\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})/gi;
  for (const m of [...joined.matchAll(hearingInlineRe), ...joined.matchAll(hearingClauseRe)]) {
    const iso = normalizeGstDateToISO(m[1]);
    if (iso) hearingIsoCandidates.push(iso);
  }
  const hearingDate = hearingIsoCandidates.sort().pop() || '';

  const oioDate = extractLabeledDate(
    [/^(?:OIO\s*Date|Order[-\s]+in[-\s]+Original\s*Date|Impugned\s*Order\s*Date)\s*[:|\-]?\s*(.*)$/i],
    [/(?:OIO\s*Date|Order[-\s]+in[-\s]+Original\s*Date|Impugned\s*Order\s*Date)\s*[:|\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})/i]
  );
  const orderDate = extractLabeledDate(
    [/^(?:Order\s*Date|Date\s+of\s+(?:the\s+)?Order(?:\s+in\s+(?:Original|Appeal))?|Adjudication\s*Order\s*Date|Appellate\s*Order\s*Date|OIA\s*Date|APL-?04\s*Date|DRC-?07\s*Date|DRC-?05\s*Date|ASMT-?12\s*Date)\s*[:|\-]?\s*(.*)$/i],
    [/(?:Order\s*Date|Date\s+of\s+(?:the\s+)?Order(?:\s+in\s+(?:Original|Appeal))?|Adjudication\s*Order\s*Date|Appellate\s*Order\s*Date|OIA\s*Date|APL-?04\s*Date|DRC-?07\s*Date)\s*[:|\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})/i]
  ) || (isOrderDocument ? (issuedDate || oioDate) : '');

  // Financial Amounts (supports single-line multi-field summaries AND label-above-value tables)
  const extractAmountByPattern = (inlineRegex, lineLabelRegexes) => {
    const inlineMatch = joined.match(inlineRegex);
    if (inlineMatch?.[1]) {
      const val = parseIndianCurrencyNumber(inlineMatch[1]);
      if (val !== undefined) return val;
    }
    const raw = readLabeled(lineLabelRegexes);
    if (!raw) return undefined;
    const m = raw.match(/(?:₹|Rs\.?|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i);
    return m ? parseIndianCurrencyNumber(m[1]) : undefined;
  };

  const taxAmount = extractAmountByPattern(
    /\b(?:Disputed\s+Tax|Tax\s+(?:Amount|Liability)|Tax)\s*(?:[:=\-]\s*(?:₹|Rs\.?|INR)?|\s+(?:₹|Rs\.?|INR))\s*([\d,]+(?:\.\d{1,2})?)/i,
    [/^(?:Disputed\s+Tax|Tax\s+(?:Amount|Liability))\s*[:|\-]?\s*(.*)$/i, /^Tax\s*[:|\-]\s*(.*)$/i]
  );
  const interestAmount = extractAmountByPattern(
    /\bInterest(?:\s+Amount)?\s*(?:[:=\-]\s*(?:₹|Rs\.?|INR)?|\s+(?:₹|Rs\.?|INR))\s*([\d,]+(?:\.\d{1,2})?)/i,
    [/^(?:Interest(?:\s+Amount)?)\s*[:|\-]\s*(.*)$/i]
  );
  const penaltyAmount = extractAmountByPattern(
    /\bPenalty(?:\s+Amount)?\s*(?:[:=\-]\s*(?:₹|Rs\.?|INR)?|\s+(?:₹|Rs\.?|INR))\s*([\d,]+(?:\.\d{1,2})?)/i,
    [/^(?:Penalty(?:\s+Amount)?)\s*[:|\-]\s*(.*)$/i]
  );
  const preDepositAmount = extractAmountByPattern(
    /\b(?:Pre[-\s]?Deposit(?:\s+(?:Paid|Amount))?|Amount\s+Deposited)\s*(?:[:=\-]\s*(?:₹|Rs\.?|INR)?|\s+(?:₹|Rs\.?|INR))\s*([\d,]+(?:\.\d{1,2})?)/i,
    [/^(?:Pre[-\s]?Deposit(?:\s+(?:Paid|Amount))?|Amount\s+Deposited)\s*[:|\-]?\s*(.*)$/i]
  );
  const labeledTotal = extractAmountByPattern(
    /\b(?:Total\s*Demand(?:\s*(?:Confirmed|Amount))?|Demand\s*Amount|Total\s*Liability)\s*(?:[:=\-]\s*(?:₹|Rs\.?|INR)?|\s+(?:₹|Rs\.?|INR))\s*([\d,]+(?:\.\d{1,2})?)/i,
    [/^(?:Total\s*(?:Demand|Amount|Liability)(?:\s*Confirmed)?|Demand\s*Amount)\s*[:|\-]\s*(.*)$/i]
  );
  const summed = (taxAmount || 0) + (interestAmount || 0) + (penaltyAmount || 0);
  const totalDemandAmount = labeledTotal ?? (summed > 0 ? summed : undefined);

  const demandId = readLabeled([
    /^(?:Demand\s*ID|Demand\s*(?:Ref(?:erence)?\s*)?No\.?|DRC-?07\s*Demand\s*ID)\s*[:|\-]?\s*(.*)$/i,
  ]) || (flat.match(/\b(?:Demand\s*ID)\s*[:|\-]?\s*([A-Z0-9/-]{6,26})\b/i)?.[1] || '');

  const refSet = new Set();
  for (const m of flat.matchAll(/\b(ZD\d{2}[0-9A-Z]{8,16})\b/gi)) {
    refSet.add(m[1].toUpperCase());
  }
  for (const m of flat.matchAll(new RegExp(GST_ARN_TOKEN_RE.source, 'g'))) {
    refSet.add(m[1].toUpperCase());
  }
  for (const m of joined.matchAll(/(?:SCN|Show\s+Cause\s+Notice|Notice|Intimation|ASMT-?10|DRC-?01A?|Impugned\s+Order)\s*(?:Ref(?:erence)?\s*)?(?:No\.?|ID)\s*[:|\-]?\s*([A-Z0-9/-]{6,28})/gi)) {
    if (m[1]) refSet.add(m[1].toUpperCase());
  }
  const referencedNoticeRefs = [...refSet].filter(
    token => token && !/^(?:NA|NIL|NONE|DATED|DATE)$/i.test(token)
  );

  const filingNoInline = flat.match(
    /(?:Filing\s*No\.?|Appeal\s*(?:Case\s*)?No\.?|APL-?02\s*Ref(?:\s*No\.?)?|Final\s+Acknowledg(?:e)?ment\s*No\.?)\s*[:|\-]?\s*([A-Z0-9/-]{6,32})\b/i
  )?.[1] || '';
  const oioInline = flat.match(
    /(?:Impugned\s+Order\s*(?:No\.?|Ref(?:\s*No\.?)?)?|Order\s+against\s+which\s+appeal\s+(?:is\s+)?filed\s*(?:No\.?|Ref)?|Details\s+of\s+Order\s+Appealed\s+Against|Order[-\s]+in[-\s]+Original\s*(?:No\.?|Ref)?|Against\s+Order\s*(?:No\.?|Ref)?|O\.?\s*I\.?\s*O\.?\s*(?:No\.?|Ref))\s*[:|\-]?\s*([A-Z0-9/-]{6,32})\b/i
  )?.[1] || '';

  let suggestedStatus = 'Pending';
  const hasExplicitDropInDoc = Boolean(
    /ASMT-?12|DRC-?05/i.test(formType) ||
    /\b(order\s+of\s+acceptance|accepted\s+reply|reply\s+accepted|acceptance\s+of\s+reply|proceedings?\s+(?:are\s+|hereby\s+)?drop(?:ped)?|drop\s*(?:of\s*)?proceeding[s]?|order\s+(?:for|of)\s+drop(?:ping)?(?:\s+of)?\s+proceeding[s]?|demand\s+dropped|order\s+dropped|drop\s+order|appeal\s+allowed|relief\s+granted|complete\s+relief|set\s+aside|quashed|annulled|no\s+further\s+action|nil\s+demand|zero\s+demand|drprc)\b/i.test(
      joined
    )
  );
  const hasExplicitDemandConfirmed = Boolean(
    /\b(demand\s*(?:order\s*)?(?:created|confirmed|sustained|determined|upheld)|order\s+for\s+creation\s+of\s+demand|order\s+creating\s+demand|liable\s+to\s+pay)\b/i.test(
      joined
    )
  );
  if (hasExplicitDropInDoc && !hasExplicitDemandConfirmed) {
    suggestedStatus = 'Drop';
  } else if (/DRC-07|APL-04/i.test(formType) || (isOrderDocument && totalDemandAmount)) {
    suggestedStatus = 'Demand';
  } else if (/DRC-06|ASMT-11|APL-01|APL-02/i.test(formType) || (arn && filedDate)) {
    suggestedStatus = 'Filed';
  }

  return {
    gstin,
    tradeName,
    docKind,
    formType,
    referenceNo,
    arn,
    din,
    demandId: cleanLine(demandId.split('|')[0]).toUpperCase(),
    referencedNoticeRefs,
    filingNo: cleanLine(filingNo.split('|')[0]) || cleanLine(filingNoInline).toUpperCase(),
    oioRefNo: oioOrderMatch || cleanLine(oioInline).toUpperCase(),
    oioDate,
    section,
    taxPeriod,
    issuingAuthority: cleanLine(issuingAuthority.split('|')[0]),
    issuedDate,
    dueDate,
    filedDate,
    hearingDate,
    orderDate,
    taxAmount,
    interestAmount,
    penaltyAmount,
    totalDemandAmount,
    preDepositAmount,
    suggestedStatus,
  };
}

const FULL_MONTH_LIST = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const SHORT_TO_FULL_MONTH = {
  jan: 'January', january: 'January',
  feb: 'February', february: 'February',
  mar: 'March', march: 'March',
  apr: 'April', april: 'April',
  may: 'May',
  jun: 'June', june: 'June',
  jul: 'July', july: 'July',
  aug: 'August', august: 'August',
  sep: 'September', sept: 'September', september: 'September',
  oct: 'October', october: 'October',
  nov: 'November', november: 'November',
  dec: 'December', december: 'December',
};

const MONTH_TO_QUARTER_META = {
  April: { quarterLabel: 'April-June (Q1)', quarterEndMonth: 'June' },
  May: { quarterLabel: 'April-June (Q1)', quarterEndMonth: 'June' },
  June: { quarterLabel: 'April-June (Q1)', quarterEndMonth: 'June' },
  July: { quarterLabel: 'July-September (Q2)', quarterEndMonth: 'September' },
  August: { quarterLabel: 'July-September (Q2)', quarterEndMonth: 'September' },
  September: { quarterLabel: 'July-September (Q2)', quarterEndMonth: 'September' },
  October: { quarterLabel: 'October-December (Q3)', quarterEndMonth: 'December' },
  November: { quarterLabel: 'October-December (Q3)', quarterEndMonth: 'December' },
  December: { quarterLabel: 'October-December (Q3)', quarterEndMonth: 'December' },
  January: { quarterLabel: 'January-March (Q4)', quarterEndMonth: 'March' },
  February: { quarterLabel: 'January-March (Q4)', quarterEndMonth: 'March' },
  March: { quarterLabel: 'January-March (Q4)', quarterEndMonth: 'March' },
};

function computeIndianFy(monthIndex1To12, calendarYear) {
  const startYr = monthIndex1To12 >= 4 ? calendarYear : calendarYear - 1;
  return `${startYr}-${String(startYr + 1).slice(-2)}`;
}

/**
 * Extracts FY, Month Name, and Quarter Label from GST portal emails.
 */
function parsePeriodSnippet(rawSnippet, explicitFy) {
  const snippetClean = cleanLine(rawSnippet)
    .replace(/\b\d{1,2}\s*[/.-]\s*\d{1,2}\s*[/.-]\s*20\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+20\d{2}\b/gi, ' ');

  // 0. Quarter range inside explicit Tax/Return Period e.g. "Oct-Dec 2026" or "Q3"
  const qMap = {
    q1: { quarterLabel: 'April-June (Q1)', quarterEndMonth: 'June' },
    q2: { quarterLabel: 'July-September (Q2)', quarterEndMonth: 'September' },
    q3: { quarterLabel: 'October-December (Q3)', quarterEndMonth: 'December' },
    q4: { quarterLabel: 'January-March (Q4)', quarterEndMonth: 'March' },
  };
  let snippetQ = '';
  if (/\bQ1\b|Apr(?:il)?\s*[-–to]+\s*Jun(?:e)?/i.test(snippetClean)) snippetQ = 'q1';
  else if (/\bQ2\b|Jul(?:y)?\s*[-–to]+\s*Sep(?:t(?:ember)?)?/i.test(snippetClean)) snippetQ = 'q2';
  else if (/\bQ3\b|Oct(?:ober)?\s*[-–to]+\s*Dec(?:ember)?/i.test(snippetClean)) snippetQ = 'q3';
  else if (/\bQ4\b|Jan(?:uary)?\s*[-–to]+\s*Mar(?:ch)?/i.test(snippetClean)) snippetQ = 'q4';
  if (snippetQ) {
    let fy = explicitFy;
    if (!fy) {
      const yrMatch = snippetClean.match(/\b(20\d{2})\b/);
      if (yrMatch) {
        const y = Number(yrMatch[1]);
        fy = snippetQ === 'q4' ? `${y - 1}-${String(y).slice(-2)}` : `${y}-${String(y + 1).slice(-2)}`;
      }
    }
    return {
      fy,
      monthName: '',
      quarterLabel: qMap[snippetQ].quarterLabel,
      quarterEndMonth: qMap[snippetQ].quarterEndMonth,
    };
  }

  // 1. Numeric MMYYYY or MM/YYYY or MM-YYYY e.g. "112026", "(012026)" or "03/2026"
  const numPeriodMatch = snippetClean.match(/\b(0[1-9]|1[0-2])\s*[/.-]?\s*(20\d{2})\b/);
  if (numPeriodMatch) {
    const mIdx = Number(numPeriodMatch[1]);
    const calYear = Number(numPeriodMatch[2]);
    const monthName = FULL_MONTH_LIST[mIdx - 1];
    if (monthName && calYear >= 2017) {
      const fy = explicitFy || computeIndianFy(mIdx, calYear);
      const qMeta = MONTH_TO_QUARTER_META[monthName];
      return {
        fy,
        monthName,
        quarterLabel: qMeta?.quarterLabel || '',
        quarterEndMonth: qMeta?.quarterEndMonth || '',
      };
    }
  }

  // 2. Month + Year e.g. "January 2026", "Jan-2026", "Jan, 26"
  const monthYrMatch = snippetClean.match(
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s*[,./-]?\s*(20\d{2}|\d{2})\b/i
  );
  if (monthYrMatch) {
    const key = monthYrMatch[1].toLowerCase().replace(/[^a-z]/g, '');
    const monthName = SHORT_TO_FULL_MONTH[key] || '';
    const yrRaw = monthYrMatch[2];
    const calYear = yrRaw.length === 2 ? 2000 + Number(yrRaw) : Number(yrRaw);
    if (monthName && calYear >= 2017 && calYear <= 2099) {
      const mIdx = FULL_MONTH_LIST.indexOf(monthName) + 1;
      const fy = explicitFy || computeIndianFy(mIdx, calYear);
      const qMeta = MONTH_TO_QUARTER_META[monthName];
      return {
        fy,
        monthName,
        quarterLabel: qMeta?.quarterLabel || '',
        quarterEndMonth: qMeta?.quarterEndMonth || '',
      };
    }
  }

  // 3. Standalone Month Name paired with an explicit Financial Year (e.g. "Return Period: November" + "Financial Year: 2026-27")
  if (explicitFy) {
    const monthOnlyMatch = snippetClean.match(
      /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b/i
    );
    if (monthOnlyMatch) {
      const key = monthOnlyMatch[1].toLowerCase().replace(/[^a-z]/g, '');
      const monthName = SHORT_TO_FULL_MONTH[key] || '';
      if (monthName) {
        const qMeta = MONTH_TO_QUARTER_META[monthName];
        return {
          fy: explicitFy,
          monthName,
          quarterLabel: qMeta?.quarterLabel || '',
          quarterEndMonth: qMeta?.quarterEndMonth || '',
        };
      }
    }
  }

  return null;
}

export function extractGstEmailPeriod(text) {
  const rawText = String(text || '');
  const clean = cleanLine(rawText);

  // Explicit FY e.g. 2025-26 or 2025-2026
  const fyRegexMatch = clean.match(/\b(?:FY\s*)?(20\d{2})\s*[-–]\s*(\d{2,4})\b/i);
  let explicitFy = '';
  if (fyRegexMatch) {
    const endPart = fyRegexMatch[2].slice(-2);
    explicitFy = `${fyRegexMatch[1]}-${endPart}`;
  }

  // Annual GST returns (GSTR-4, GSTR-9, GSTR-9C) use FY directly; ignore filing-date months
  if (explicitFy && /\bGSTR-?(?:4|9|9C)\b/i.test(clean)) {
    return {
      fy: explicitFy,
      monthName: '',
      quarterLabel: '',
      quarterEndMonth: '',
    };
  }

  // 0. Prioritize explicit Tax Period / Return Period labeled line first so filing/header dates never override it
  for (const m of rawText.matchAll(/(?:Tax\s*Period|Return\s*Period)\s*[\s:|\-]+\s*([^\r\n]{1,64})/gi)) {
    const fromLabel = parsePeriodSnippet(m[1], explicitFy);
    if (fromLabel) return fromLabel;
  }

  // Strip full DD/MM/YYYY and DD Month YYYY filing/issue dates so they never pose as a tax period
  const periodScanText = clean
    .replace(/\b\d{1,2}\s*[/.-]\s*\d{1,2}\s*[/.-]\s*20\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+20\d{2}\b/gi, ' ');

  // 1. Month + Year e.g. "January 2026", "Jan-2026", "Jan, 26"
  const monthYrMatch = periodScanText.match(
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s*[,./-]?\s*(20\d{2}|\d{2})\b/i
  );
  if (monthYrMatch) {
    const key = monthYrMatch[1].toLowerCase().replace(/[^a-z]/g, '');
    const monthName = SHORT_TO_FULL_MONTH[key] || '';
    const yrRaw = monthYrMatch[2];
    const calYear = yrRaw.length === 2 ? 2000 + Number(yrRaw) : Number(yrRaw);
    if (monthName && calYear >= 2017 && calYear <= 2099) {
      const mIdx = FULL_MONTH_LIST.indexOf(monthName) + 1;
      const fy = explicitFy || computeIndianFy(mIdx, calYear);
      const qMeta = MONTH_TO_QUARTER_META[monthName];
      return {
        fy,
        monthName,
        quarterLabel: qMeta?.quarterLabel || '',
        quarterEndMonth: qMeta?.quarterEndMonth || '',
      };
    }
  }

  // 2. Numeric MMYYYY or MM/YYYY or MM-YYYY e.g. "(012026)" or "03/2026"
  const numPeriodMatch = periodScanText.match(/\b(0[1-9]|1[0-2])\s*[/.-]?\s*(20\d{2})\b/);
  if (numPeriodMatch) {
    const mIdx = Number(numPeriodMatch[1]);
    const calYear = Number(numPeriodMatch[2]);
    const monthName = FULL_MONTH_LIST[mIdx - 1];
    if (monthName && calYear >= 2017) {
      const fy = explicitFy || computeIndianFy(mIdx, calYear);
      const qMeta = MONTH_TO_QUARTER_META[monthName];
      return {
        fy,
        monthName,
        quarterLabel: qMeta?.quarterLabel || '',
        quarterEndMonth: qMeta?.quarterEndMonth || '',
      };
    }
  }

  // 3. Explicit Quarter Q1..Q4 or Apr-Jun / Jul-Sep / Oct-Dec / Jan-Mar
  const qMap = {
    q1: { quarterLabel: 'April-June (Q1)', quarterEndMonth: 'June' },
    q2: { quarterLabel: 'July-September (Q2)', quarterEndMonth: 'September' },
    q3: { quarterLabel: 'October-December (Q3)', quarterEndMonth: 'December' },
    q4: { quarterLabel: 'January-March (Q4)', quarterEndMonth: 'March' },
  };
  let detectedQ = '';
  if (/\bQ1\b|Apr(?:il)?\s*[-–to]+\s*Jun(?:e)?/i.test(periodScanText)) detectedQ = 'q1';
  else if (/\bQ2\b|Jul(?:y)?\s*[-–to]+\s*Sep(?:t(?:ember)?)?/i.test(periodScanText)) detectedQ = 'q2';
  else if (/\bQ3\b|Oct(?:ober)?\s*[-–to]+\s*Dec(?:ember)?/i.test(periodScanText)) detectedQ = 'q3';
  else if (/\bQ4\b|Jan(?:uary)?\s*[-–to]+\s*Mar(?:ch)?/i.test(periodScanText)) detectedQ = 'q4';

  if (detectedQ) {
    let fy = explicitFy;
    if (!fy) {
      const yrMatch = clean.match(/\b(20\d{2})\b/);
      if (yrMatch) {
        const y = Number(yrMatch[1]);
        fy = detectedQ === 'q4' ? `${y - 1}-${String(y).slice(-2)}` : `${y}-${String(y + 1).slice(-2)}`;
      }
    }
    return {
      fy,
      monthName: '',
      quarterLabel: qMap[detectedQ].quarterLabel,
      quarterEndMonth: qMap[detectedQ].quarterEndMonth,
    };
  }

  return {
    fy: explicitFy,
    monthName: '',
    quarterLabel: '',
    quarterEndMonth: '',
  };
}

function addDaysToIsoDate(isoDate, days) {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || '').trim())
    ? new Date(`${String(isoDate).trim()}T00:00:00Z`)
    : new Date();
  if (isNaN(base.getTime())) return '';
  base.setUTCDate(base.getUTCDate() + Number(days || 0));
  return base.toISOString().slice(0, 10);
}

export function addMonthsToIsoDate(isoDate, months = 3) {
  const s = String(isoDate || '').trim();
  const base = /^\d{4}-\d{2}-\d{2}$/.test(s)
    ? new Date(`${s}T00:00:00Z`)
    : new Date();
  if (isNaN(base.getTime())) return '';
  const targetMonth = base.getUTCMonth() + Number(months || 0);
  const origDay = base.getUTCDate();
  base.setUTCDate(1);
  base.setUTCMonth(targetMonth);
  const lastDay = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)).getUTCDate();
  base.setUTCDate(Math.min(origDay, lastDay));
  return base.toISOString().slice(0, 10);
}

function extractGstRegistrationOrCancellationData({
  combinedText,
  flat,
  subject,
  gstin,
  tradeName,
  arn,
  eventDate,
}) {
  const trnLabeledMatch = flat.match(
    /(?:Temporary\s*Reference\s*Number\s*\(?TRN\)?|T\.?\s*R\.?\s*N\.?)\s*(?:generated|is|no\.?|number)?\s*[\s:|\-#]*([0-9]{10,16}(?:TRN)?|[0-9]{2}[0-9A-Z]{8,16}TRN)\b/i
  );
  const trnTokenMatch = flat.match(/\b([0-9]{10,15}TRN)\b/i);
  const rawTrn = (trnLabeledMatch?.[1] || trnTokenMatch?.[1] || '').toUpperCase();
  const trn = rawTrn && !/^RETURN/i.test(rawTrn) ? rawTrn : '';

  const regFormMatch = flat.match(
    /\b(?:FORM\s*(?:GST\s*)?)?(REG-?(?:01|02|03|04|05|06|14|16|17|19|20|31))\b/i
  );
  const formType = regFormMatch
    ? regFormMatch[1].toUpperCase().replace(/^REG-?(\d{2})$/, 'REG-$1')
    : '';

  const panMatch = flat.match(/\b(?:PAN\s*[\s:|\-]+)?([A-Z]{5}[0-9]{4}[A-Z])\b/i);
  const pan = panMatch ? panMatch[1].toUpperCase() : '';
  const mobMatch = flat.match(/(?:Mobile(?:\s*No\.?)?|Contact(?:\s*No\.?)?|Phone)\s*[\s:|\-]+(?:\+?91[\s-]?)?([6-9]\d{9})\b/i);
  const mobile = mobMatch ? mobMatch[1] : '';
  const zdRefMatch = flat.match(/\b(ZD\d{2}[0-9A-Z]{8,16})\b/i);
  const referenceNo = zdRefMatch ? zdRefMatch[1].toUpperCase() : '';

  const applicantMatch = combinedText.match(
    /^(?:\|\s*)?(?:Name\s+of\s+(?:the\s+)?Applicant|Applicant(?:'s)?\s+Name|Business\s+Name|Entity\s+Name)\s*[\s:|\-]+\s*(.+)$/im
  );
  const dearApplicantMatch = flat.match(
    /\bDear\s+(?:Sir\/Madam\s*,?\s*)?(?:M\/s\.?\s+)?([A-Z][A-Z0-9\s&.,()-]{2,70}?)(?:\s*,|\s+Your\b|\s+TRN\b|\s+ARN\b|\s+GSTIN\b)/i
  );
  const cleanedApplicant = applicantMatch?.[1]
    ? cleanLine(applicantMatch[1].replace(/^[\s:|\-]+/, ''))
    : dearApplicantMatch?.[1] && !/^(taxpayer|applicant|sir|madam|user)$/i.test(cleanLine(dearApplicantMatch[1]))
      ? cleanLine(dearApplicantMatch[1])
      : '';
  const resolvedTradeName = tradeName || cleanedApplicant || '';

  const dueDateMatch = flat.match(
    /(?:reply\s+(?:on\s+or\s+)?before|due\s*date(?:\s+for\s+reply)?|last\s+date(?:\s+for\s+(?:submission|reply))?|furnish\s+(?:the\s+)?reply\s+(?:within|by|before)|submit\s+clarification\s+by)\s*[\s:|\-]*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2})/i
  )?.[1];
  const parsedDueDate = dueDateMatch ? normalizeGstDateToISO(dueDateMatch) : '';

  const cancelEffMatch = flat.match(
    /(?:effective\s+date\s+of\s+cancellation|cancelled\s+(?:with\s+effect\s+from|w\.?\s*e\.?\s*f\.?)|date\s+of\s+cancellation)\s*[\s:|\-]+(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2})/i
  )?.[1];
  const cancellationDate = (cancelEffMatch ? normalizeGstDateToISO(cancelEffMatch) : '') || eventDate || '';

  const hasRegContext = Boolean(
    formType ||
    trn ||
    /\b(?:Temporary\s+Reference\s+Number|New\s+Registration|Application\s+for\s+(?:New\s+)?Registration|Registration\s+(?:Application|Approved|Rejected|Certificate|Cancelled)|Cancellation\s+of\s+Registration|Suo[-\s]?Moto\s+Cancellation|Seeking\s+(?:Additional\s+Information|Clarification)|Query\s+Raised|Part[-\s]?A\s+of\s+Registration)\b/i.test(
      flat
    )
  );
  if (!hasRegContext) return undefined;

  const isCancDropped = Boolean(
    formType === 'REG-20' ||
    /\bdropping\s+(?:the\s+)?proceedings\s+for\s+cancellation\b/i.test(flat)
  );
  const isCancNotice = Boolean(
    formType === 'REG-17' ||
    formType === 'REG-31' ||
    /\b(?:Show\s+Cause\s+Notice\s+for\s+Cancellation|Notice\s+for\s+Cancellation\s+of\s+Registration|Intimation\s+for\s+Suspension|registration\s+has\s+been\s+suspended)\b/i.test(
      flat
    ) ||
    (/\bcancellation\s+of\s+registration\b/i.test(flat) &&
      /\b(?:show\s+cause|\bscn\b|reply\s+within|suspended)\b/i.test(flat) &&
      formType !== 'REG-19')
  );
  const isCancOrder = Boolean(
    !isCancNotice &&
    !isCancDropped &&
    formType !== 'REG-16' &&
    (formType === 'REG-19' ||
      /\b(?:Order\s+for\s+Cancellation\s+of\s+Registration|registration\s+(?:bearing\s+GSTIN\s+[0-9A-Z]+\s+)?has\s+been\s+cancelled|order\s+of\s+cancellation\s+issued|suo[-\s]?moto\s+cancellation\s+order)\b/i.test(
        flat
      ))
  );
  const isCancApplied = Boolean(
    !isCancNotice &&
    !isCancOrder &&
    !isCancDropped &&
    (formType === 'REG-16' ||
      /\b(?:Application\s+for\s+Cancellation\s+of\s+Registration|applied\s+for\s+cancellation\s+of\s+(?:gst\s+)?registration|submission\s+of\s+cancellation\s+application)\b/i.test(
        flat
      ))
  );
  const isQueryRaised = Boolean(
    !isCancNotice &&
    !isCancOrder &&
    (formType === 'REG-03' ||
      /\b(?:Notice\s+(?:for\s+)?Seeking\s+(?:Additional\s+Information|Clarification)|Query\s+Raised|Clarification\s+Required|Deficiency\s+Memo)\b/i.test(
        flat
      ))
  );
  const isQueryReplied = Boolean(
    !isCancNotice &&
    (formType === 'REG-04' ||
      /\b(?:clarification|additional\s+information)\s+(?:has\s+been\s+)?(?:submitted|filed|replied)\b/i.test(flat))
  );
  const isRegRejected = Boolean(
    formType === 'REG-05' ||
    /\b(?:Order\s+of\s+Rejection\s+of\s+Application(?:\s+for\s+Registration)?|application\s+for\s+(?:new\s+)?registration[^\n.]{0,60}\brejected\b)\b/i.test(
      flat
    )
  );
  const isRegApproved = Boolean(
    !isCancOrder &&
    !isCancApplied &&
    !isCancNotice &&
    !isCancDropped &&
    !isRegRejected &&
    (formType === 'REG-06' ||
      /\b(?:Approval\s+of\s+Application\s+for\s+Registration|Application\s+for\s+(?:New\s+)?Registration[^\n.]{0,80}\bapproved\b|Registration\s+Approved|Certificate\s+of\s+Registration|GSTIN\s+(?:has\s+been\s+)?(?:generated|allotted))\b/i.test(
        flat
      ))
  );
  const isAmendmentReg = Boolean(
    formType === 'REG-14' ||
    /\b(?:Amendment\s+of\s+Registration|Core\s+Amendment|Non[-\s]?Core\s+Amendment)\b/i.test(flat)
  );
  const isArnGenReg = Boolean(
    !isQueryRaised &&
    !isQueryReplied &&
    !isRegApproved &&
    !isRegRejected &&
    !isCancApplied &&
    !isCancOrder &&
    !isCancNotice &&
    !isCancDropped &&
    arn &&
    (formType === 'REG-01' ||
      formType === 'REG-02' ||
      formType === 'REG-14' ||
      /\b(?:Application\s+for\s+(?:New\s+)?Registration|New\s+Registration|Amendment\s+of\s+Registration|Registration\s+Application|Part[-\s]?B)\b/i.test(
        flat
      ))
  );
  const isTrnGen = Boolean(
    !isArnGenReg &&
    !isQueryRaised &&
    !isQueryReplied &&
    !isRegApproved &&
    !isRegRejected &&
    !isCancApplied &&
    !isCancOrder &&
    !isCancNotice &&
    trn
  );

  let eventType = '';
  if (isCancDropped) eventType = 'CANCELLATION_DROPPED';
  else if (isCancOrder) eventType = 'CANCELLED_ORDER';
  else if (isCancNotice) eventType = 'CANCELLATION_NOTICE';
  else if (isCancApplied) eventType = 'CANCELLATION_APPLIED';
  else if (isRegApproved) eventType = 'REG_APPROVED';
  else if (isRegRejected) eventType = 'REG_REJECTED';
  else if (isQueryReplied) eventType = 'QUERY_REPLIED';
  else if (isQueryRaised) eventType = 'QUERY_RAISED';
  else if (isArnGenReg) eventType = 'ARN_GENERATED';
  else if (isTrnGen) eventType = 'TRN_GENERATED';

  if (!eventType) return undefined;

  const appType =
    eventType.startsWith('CANCEL')
      ? 'Cancellation'
      : isAmendmentReg
        ? 'Amendment'
        : 'New Registration';

  const dueDate =
    parsedDueDate ||
    (eventType === 'QUERY_RAISED' && eventDate ? addDaysToIsoDate(eventDate, 7) : '');

  const gstr10DueDate =
    eventType === 'CANCELLED_ORDER' || eventType === 'CANCELLATION_APPLIED'
      ? addMonthsToIsoDate(cancellationDate || eventDate, 3)
      : '';

  const initiatedBy =
    eventType === 'CANCELLATION_APPLIED' ||
    /\b(?:by\s+taxpayer|taxpayer\s+(?:application|initiated)|on\s+your\s+application|submitted\s+by\s+you|reg-?16)\b/i.test(
      flat
    )
      ? 'Taxpayer'
      : eventType === 'CANCELLATION_NOTICE' ||
          /\b(?:suo[-\s]?moto|proper\s+officer|department)\b/i.test(flat)
        ? 'Department'
        : 'Portal';

  return {
    eventType,
    appType,
    formType,
    trn,
    arn,
    gstin,
    referenceNo,
    tradeName: resolvedTradeName,
    mobile,
    pan,
    eventDate,
    cancellationDate,
    dueDate,
    gstr10DueDate,
    initiatedBy,
    summary: cleanLine(subject || flat.slice(0, 140)),
  };
}

/**
 * Classifies & extracts structured GST Return, Challan, Notice, Reply, Order,
 * Registration Lifecycle (TRN/ARN/Query/Approval), or Cancellation data from a GST Portal email.
 */
export function parseGstEmailMessage(input) {
  const subject = cleanLine(input?.subject || '');
  const snippet = cleanLine(input?.snippet || '');
  const textLines = stripHtmlToLines(input?.bodyText || '');
  const htmlLines = stripHtmlToLines(input?.bodyHtml || '');
  const seenBodyLines = new Set(textLines.map(l => l.toLowerCase()));
  const bodyLines = [
    ...textLines,
    ...htmlLines.filter(l => {
      const k = l.toLowerCase();
      if (seenBodyLines.has(k)) return false;
      seenBodyLines.add(k);
      return true;
    }),
  ];
  const combinedText = [subject, ...bodyLines, snippet].filter(Boolean).join('\n');
  const flat = cleanLine(combinedText);

  const fromLine = cleanLine(input?.from || '');
  const hasExplicitGstMarker = Boolean(
    /\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/i.test(flat) ||
    /\b(?:GSTR-?(?:1|3B|4|9|9C|3A)|CMP-?08|PMT-?06|DRC-?0|ASMT-?1|APL-?0|REG-?(?:06|17|31)|GST\s+Common\s+Portal|gst\.gov\.in)\b/i.test(
      `${fromLine} ${flat}`
    )
  );
  const isIncomeTaxOrTdsMail = Boolean(
    /(?:incometax\.gov\.in|tdscpc\.gov\.in|traces\.gov\.in|\bITR-?[1-7V]\b|\bIncome\s+Tax\s+(?:Return|Department|Intimation|Notice|Order)\b|\b(?:u\/s|section)\s*14(?:3\([1-3]\)|4|7|8A?)\b|\bChallan\s*(?:No\.?\s*)?280\b|\bITNS\s*280\b|\bCPC\s*,?\s*Bengaluru\b|\bCentralized\s+Processing\s+Cell\b)/i.test(
      `${fromLine} ${flat}`
    )
  );
  if (isIncomeTaxOrTdsMail && !hasExplicitGstMarker) {
    return {
      emailType: 'OTHER',
      gstin: '',
      tradeName: '',
      arn: '',
      cpin: '',
      returnType: '',
      fy: '',
      monthName: '',
      quarterLabel: '',
      quarterEndMonth: '',
      eventDate: '',
      challanAmount: undefined,
      litigationData: undefined,
    };
  }

  const gstinMatch = flat.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/i);
  const gstin = gstinMatch ? gstinMatch[1].toUpperCase() : '';

  let tradeName = '';
  const dearMsMatch = flat.match(/\bDear\s+(?:M\/s\.?\s+)?([A-Z][A-Z0-9\s&.,()-]{2,70}?)(?:\s*,|\s+Your\b|\s+GSTIN\b)/i);
  const labeledName = combinedText.match(
    /^(?:\|\s*)?(?:Trade\s*Name(?:\s*,?\s*if\s+any)?|Legal\s*Name|Taxpayer\s*Name|Name\s+of\s+(?:the\s+)?Taxpayer)\s*[\s:|\-]+\s*(.+)$/im
  );
  if (labeledName?.[1]) {
    const cleanedLabelName = cleanLine(labeledName[1].replace(/^[\s:|\-]+/, ''));
    if (cleanedLabelName && !/^(sir|madam|taxpayer|na|nil|-)$/i.test(cleanedLabelName)) {
      tradeName = cleanedLabelName;
    }
  }
  if (!tradeName && dearMsMatch?.[1] && !/^(taxpayer|sir|madam)$/i.test(cleanLine(dearMsMatch[1]))) {
    tradeName = cleanLine(dearMsMatch[1]);
  }

  const labeledArnMatch = flat.match(GST_ARN_LABELED_RE);
  const arnTokenMatch = flat.match(GST_ARN_TOKEN_RE);
  const arn = (labeledArnMatch?.[1] || arnTokenMatch?.[1] || '').toUpperCase();

  const cpinMatch = flat.match(/\bCPIN\s*[:|\-#]?\s*(\d{12,16})\b/i);
  const cpin = cpinMatch ? cpinMatch[1] : '';

  // Detect Return Form Type
  let returnType = '';
  if (/\bGSTR-?3B\b/i.test(flat)) returnType = 'GSTR-3B';
  else if (/\bGSTR-?1\b/i.test(flat)) returnType = 'GSTR-1';
  else if (/\bIFF\b|Invoice\s+Furnishing\s+Facility/i.test(flat)) returnType = 'IFF';
  else if (/\bCMP-?08\b/i.test(flat)) returnType = 'CMP-08';
  else if (/\bGSTR-?4\b/i.test(flat)) returnType = 'GSTR-4';
  else if (/\bGSTR-?9C\b/i.test(flat)) returnType = 'GSTR-9C';
  else if (/\bGSTR-?9\b/i.test(flat)) returnType = 'GSTR-9';

  const period = extractGstEmailPeriod(combinedText);

  const dateInBody = flat.match(
    /(?:filed\s+on|dated|on\s+date|date\s+(?:and\s+time\s+)?of\s+(?:filing|payment|issue|order|submission))\s*[\s:|\-]+\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2})/i
  )?.[1];
  let eventDate = dateInBody ? normalizeGstDateToISO(dateInBody) : '';
  if (!eventDate && input?.internalDate) {
    const d = new Date(Number(input.internalDate));
    if (!isNaN(d.getTime())) eventDate = d.toISOString().split('T')[0];
  }

  const challanAmtMatch = flat.match(
    /(?:amount|paid|payment\s+of|challan\s+amount|total)\s*[:|\-]?\s*(?:₹|Rs\.?|INR)\s*([\d,]+(?:\.\d{1,2})?)/i
  );
  const challanAmount = challanAmtMatch ? parseIndianCurrencyNumber(challanAmtMatch[1]) : undefined;

  const registrationData = extractGstRegistrationOrCancellationData({
    combinedText,
    flat,
    subject,
    gstin,
    tradeName,
    arn,
    eventDate,
  });

  // Email Intent Classification
  const hasExplicitRegLifecycleForm = Boolean(
    registrationData &&
    ['TRN_GENERATED', 'ARN_GENERATED', 'QUERY_RAISED', 'QUERY_REPLIED', 'REG_APPROVED', 'REG_REJECTED', 'CANCELLATION_APPLIED', 'CANCELLED_ORDER', 'CANCELLATION_DROPPED'].includes(
      registrationData.eventType
    )
  );
  const hasReturnForm = Boolean(returnType) && !registrationData;
  const isNonFilingNotice = /\b(?:not\s+(?:been\s+)?filed|non[-\s]?filing|failed\s+to\s+file|default(?:er)?\s+in\s+filing)\b/i.test(flat);
  const isReturnFiledText = Boolean(
    !isNonFilingNotice &&
    !registrationData &&
    /\b(?:successfully\s+(?:filed|submitted)|(?:has\s+been|have)\s+(?:successfully\s+)?(?:filed|submitted)|filed\b[^.\n]{0,40}\bsuccessfully|return(?:\/?\s*statement)?\s+filed|filing\s+confirmation|arn\s+generated\s+on\s+submission|acknowledg(?:e)?ment\s*(?:\(\s*arn\s*\))?\s+on\s+filing)\b/i.test(
      flat
    )
  );
  const isOrderMail = Boolean(
    /\b(?:FORM\s*(?:GST\s*)?(?:DRC-07|ASMT-12|DRC-05|APL-04))\b/i.test(flat) ||
    (!hasExplicitRegLifecycleForm &&
      /\b(?:Order[-\s]+in[-\s]+(?:Original|Appeal)|Summary\s+of\s+(?:the\s+)?Order|Adjudication\s+Order|Appellate\s+Order|Order\s+has\s+been\s+(?:passed|issued)|Proceedings\s+Dropped|Demand\s+Order|Order\s+of\s+Determination|Demand\s+Created)\b/i.test(
        flat
      ))
  );
  const isAppealAdmittedMail = Boolean(
    /\b(?:FORM\s*(?:GST\s*)?APL-?02|Final\s+Acknowledg(?:e)?ment(?:\s+of\s+Appeal)?|Provisional\s+Acknowledg(?:e)?ment(?:\s+of\s+Appeal)?|Appeal\s+(?:has\s+been\s+)?admitted|Admission\s+of\s+Appeal|Acknowledg(?:e)?ment\s+in\s+Form\s+(?:GST\s+)?APL-?02)\b/i.test(
      flat
    )
  );
  const isAppealFiledMail = Boolean(
    !isOrderMail &&
    !isAppealAdmittedMail &&
    (/\b(?:FORM\s*(?:GST\s*)?APL-?0[15])\b/i.test(flat) ||
      /\b(?:appeal\s+(?:application\s+)?(?:has\s+been\s+)?(?:successfully\s+)?(?:filed|submitted)|filing\s+of\s+appeal|acknowledg(?:e)?ment\s+(?:of|for)\s+appeal\s+(?:filing)?)\b/i.test(
        flat
      ))
  );
  const isNoticeReplyFiledMail = Boolean(
    !isOrderMail &&
    !isAppealAdmittedMail &&
    !isAppealFiledMail &&
    (/\b(?:FORM\s*(?:GST\s*)?(?:DRC-06|ASMT-11))\b/i.test(flat) ||
      /\b(?:reply\s+(?:to\s+(?:notice|scn|show\s+cause|intimation)|has\s+been\s+(?:successfully\s+)?(?:filed|submitted))|acknowledg(?:e)?ment\s+of\s+reply|submission\s+of\s+reply(?:\s+(?:successfully|recorded))?|additional\s+submission\s+(?:has\s+been\s+)?(?:filed|submitted))\b/i.test(
        flat
      ))
  );
  const isReplyOrAppealFiledMail = Boolean(isAppealAdmittedMail || isAppealFiledMail || isNoticeReplyFiledMail);
  const isHearingNoticeMail = Boolean(
    !isOrderMail &&
    !isReplyOrAppealFiledMail &&
    /\b(?:Intimation\s+(?:of|for)\s+(?:Personal\s+)?Hearing|Personal\s+Hearing(?:\s+(?:Notice|Intimation|Schedule(?:d)?|Reminder|Fixed))?|Notice\s+(?:of|for)\s+(?:Personal\s+)?Hearing|Hearing\s+(?:Notice|Reminder|Fixed|Scheduled)|Reminder\s+(?:for|of|Notice)\s+(?:Personal\s+)?Hearing|Adjournment\s+(?:of\s+)?Hearing|Opportunity\s+of\s+(?:Personal\s+)?Hearing)\b/i.test(
      flat
    )
  );
  const isNoticeMail = Boolean(
    registrationData?.eventType === 'CANCELLATION_NOTICE' ||
    isHearingNoticeMail ||
    /\b(?:FORM\s*(?:GST\s*)?(?:DRC-01A|DRC-01|ASMT-10|REG-17|REG-31|ADT-01|MOV-07|GSTR-?3A))\b/i.test(flat) ||
    /\b(?:Show\s+Cause\s+Notice|\bSCN\b|Intimation\s+of\s+(?:tax|personal\s+hearing)|Intimation\s+for\s+(?:personal\s+)?hearing|Notice\s+(?:u\/s|under\s+section|has\s+been\s+issued|issued|to\s+return\s+defaulter|for\s+personal\s+hearing|of\s+personal\s+hearing)|Additional\s+Notice|Reminder\s+(?:for|of|Notice)\s+(?:Reply|SCN|Show\s+Cause|Appeal|DRC|ASMT|APL))\b/i.test(
      flat
    )
  );
  const isChallanMail = Boolean(
    !hasExplicitRegLifecycleForm &&
    !isNoticeReplyFiledMail &&
    !isOrderMail &&
    (/\b(?:PMT-06|DRC-03|CPIN)\b/i.test(flat) ||
      /\b(?:challan\s+(?:paid|payment|generated|credited)|payment\s+(?:successfully\s+)?(?:received|credited|made|confirmed))\b/i.test(flat))
  );

  let emailType = 'OTHER';
  if (isOrderMail) emailType = 'ORDER_PASSED';
  else if (isReplyOrAppealFiledMail) emailType = 'REPLY_FILED';
  else if (isNoticeMail) emailType = 'NOTICE_ISSUED';
  else if (hasExplicitRegLifecycleForm) emailType = 'GST_REG_EVENT';
  else if (hasReturnForm && isReturnFiledText) emailType = 'RETURN_FILED';
  else if (isChallanMail && !isReturnFiledText) emailType = 'CHALLAN_PAID';
  else if (hasReturnForm && arn) emailType = 'RETURN_FILED';

  let litigationStage = '';
  if (emailType === 'ORDER_PASSED') litigationStage = 'ORDER_PASSED';
  else if (isAppealAdmittedMail) litigationStage = 'APPEAL_ADMITTED';
  else if (isAppealFiledMail) litigationStage = 'APPEAL_FILED';
  else if (isNoticeReplyFiledMail) litigationStage = 'REPLY_FILED';
  else if (isHearingNoticeMail) litigationStage = 'HEARING_NOTICE';
  else if (emailType === 'NOTICE_ISSUED') litigationStage = 'NEW_NOTICE';

  let litigationData = undefined;
  if (emailType === 'NOTICE_ISSUED' || emailType === 'REPLY_FILED' || emailType === 'ORDER_PASSED') {
    const categoryHint = /\b(?:APL-?0|Appeal|Appellate\s+Authority|OIA|Order[-\s]+in[-\s]+Appeal)\b/i.test(flat)
      ? 'Appeal'
      : 'Notice';
    litigationData = parseLitigationDocumentText(combinedText, categoryHint);
    if (!litigationData.gstin && gstin) litigationData.gstin = gstin;
    if (!litigationData.arn && arn) litigationData.arn = arn;
    if (!litigationData.taxPeriod && period.fy) litigationData.taxPeriod = period.fy;
    if (!litigationData.tradeName && tradeName) litigationData.tradeName = tradeName;
    if (!litigationData.formType && isAppealAdmittedMail) litigationData.formType = 'APL-02';
    if (!litigationData.formType && isAppealFiledMail) litigationData.formType = 'APL-01';
    if (emailType === 'ORDER_PASSED') litigationData.docKind = 'Order';
    litigationData.litigationStage = litigationStage;
    litigationData.isAppealContext = categoryHint === 'Appeal';
  }

  return {
    emailType,
    litigationStage,
    gstin,
    tradeName: tradeName || registrationData?.tradeName || '',
    arn,
    cpin,
    returnType,
    fy: period.fy,
    monthName: period.monthName,
    quarterLabel: period.quarterLabel,
    quarterEndMonth: period.quarterEndMonth,
    eventDate,
    challanAmount,
    litigationData,
    registrationData,
  };
}

export const GST_MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export const GST_FY_QUARTERS = [
  'April-June (Q1)',
  'July-September (Q2)',
  'October-December (Q3)',
  'January-March (Q4)',
];

function parseHistoryDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const s = dateStr.trim();
  const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dmy) {
    const d = new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]));
    return isNaN(d.getTime()) ? null : d;
  }
  const iso = normalizeGstDateToISO(s);
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [y, m, day] = iso.split('-').map(Number);
    const d = new Date(y, m - 1, day);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function fyMonthToDate(selectedYear, selectedMonth) {
  const startYr = parseInt(String(selectedYear || '').split('-')[0], 10);
  const monthIdx = GST_MONTH_NAMES.indexOf(selectedMonth);
  if (isNaN(startYr) || monthIdx < 0) return new Date();
  const actualYr = monthIdx < 3 ? startYr + 1 : startYr;
  return new Date(actualYr, monthIdx, 1);
}

/**
 * Resolves a client's effective GST scheme & filing frequency (Regular/Composition,
 * Monthly/Quarterly) for a specific FY + Month using filingHistory timeline.
 */
export function resolveGstClientSchemeForPeriod(client, selectedYear, selectedMonth) {
  const defaultScheme = {
    regType: client?.gstProfile?.regType || 'Regular',
    filingFreq: client?.gstProfile?.filingFreq || 'Monthly',
  };
  const history = client?.gstProfile?.filingHistory || client?.filingHistory;
  if (!Array.isArray(history) || history.length === 0) return defaultScheme;

  const periodDate = fyMonthToDate(selectedYear, selectedMonth);
  const sorted = [...history]
    .filter((h) => h?.startDate && String(h.startDate).trim() !== '')
    .sort((a, b) => (parseHistoryDate(a.startDate)?.getTime() || 0) - (parseHistoryDate(b.startDate)?.getTime() || 0));
  if (sorted.length === 0) return defaultScheme;

  for (const entry of sorted) {
    const start = parseHistoryDate(entry.startDate);
    if (!start) continue;
    const startMonth = new Date(start.getFullYear(), start.getMonth(), 1);
    let endMonth = null;
    if (entry.endDate && String(entry.endDate).trim() !== '') {
      const end = parseHistoryDate(entry.endDate);
      if (end) endMonth = new Date(end.getFullYear(), end.getMonth(), 1);
    }
    if (periodDate >= startMonth && (!endMonth || periodDate <= endMonth)) {
      return {
        regType: entry.regType || defaultScheme.regType,
        filingFreq: entry.filingFreq || defaultScheme.filingFreq,
      };
    }
  }

  const earliest = sorted[0];
  const earliestStart = parseHistoryDate(earliest.startDate);
  if (earliestStart && periodDate < new Date(earliestStart.getFullYear(), earliestStart.getMonth(), 1)) {
    return {
      regType: earliest.regType || defaultScheme.regType,
      filingFreq: earliest.filingFreq || defaultScheme.filingFreq,
    };
  }
  const latest = sorted[sorted.length - 1];
  return latest
    ? { regType: latest.regType || defaultScheme.regType, filingFreq: latest.filingFreq || defaultScheme.filingFreq }
    : defaultScheme;
}

const FY_MONTHS_ORDER = [
  'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December', 'January', 'February', 'March',
];

export const GST_QUARTER_META = [
  { key: 'Q1', quarterLabel: 'April-June (Q1)', r3bMonth: 'June', months: ['April', 'May', 'June'] },
  { key: 'Q2', quarterLabel: 'July-September (Q2)', r3bMonth: 'September', months: ['July', 'August', 'September'] },
  { key: 'Q3', quarterLabel: 'October-December (Q3)', r3bMonth: 'December', months: ['October', 'November', 'December'] },
  { key: 'Q4', quarterLabel: 'January-March (Q4)', r3bMonth: 'March', months: ['January', 'February', 'March'] },
];

export function getQuarterMetaForMonth(monthName) {
  const clean = String(monthName || '').trim().toLowerCase();
  return (
    GST_QUARTER_META.find(
      (q) =>
        q.quarterLabel.toLowerCase() === clean ||
        q.key.toLowerCase() === clean ||
        q.months.some((m) => m.toLowerCase() === clean)
    ) || null
  );
}

export function getFyAndMonthFromDateParts(year, monthIndex0) {
  const d = new Date(year, monthIndex0, 1);
  const y = d.getFullYear();
  const m = d.getMonth();
  const fy = m >= 3 ? `${y}-${String(y + 1).slice(-2)}` : `${y - 1}-${String(y).slice(-2)}`;
  return {
    fy,
    monthName: GST_MONTH_NAMES[m],
    year: y,
    monthIndex0: m,
    monthDate: new Date(y, m, 1),
  };
}

function toIndiaCalendarParts(input) {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}/.test(input.trim())) {
    const [y, m, d] = input.trim().slice(0, 10).split('-').map(Number);
    if (y && m && d) return { year: y, monthIndex0: m - 1, day: d };
  }
  const num = Number(input);
  if (Number.isFinite(num) && num > 0) {
    // Shift UTC ms by IST (+05:30) so cloud servers running in UTC match Indian GST payment calendar dates
    const ist = new Date(num + 5.5 * 60 * 60 * 1000);
    if (!isNaN(ist.getTime())) {
      return {
        year: ist.getUTCFullYear(),
        monthIndex0: ist.getUTCMonth(),
        day: ist.getUTCDate(),
      };
    }
  }
  const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  return {
    year: nowIst.getUTCFullYear(),
    monthIndex0: nowIst.getUTCMonth(),
    day: nowIst.getUTCDate(),
  };
}

function normalizeChallanReturnStatus(val) {
  if (val === true || val === 'Filed' || val === 2) return 'Filed';
  if (val === 'Challan Paid' || val === 1) return 'Challan Paid';
  if (val === 'Challan') return 'Challan';
  return 'Pending';
}

/**
 * Resolves which GST return period a Challan Paid email should update:
 * - If the email explicitly specifies FY + month/quarter, targets that period.
 * - Otherwise infers the running filing month from payment date (1-25 => previous month; 26-31 => current month)
 *   and scans chronologically back up to 12 months (respecting regDate/cancelDate) to mark the
 *   earliest Pending / Pending Challan return first (e.g., if Oct is still Pending while Nov is active, marks Oct).
 */
export function resolveTargetChallanPeriodForClient({
  client,
  parsed,
  paymentDateInput,
  monthlyExisting = {},
  quarterlyExisting = {},
  compExisting = {},
}) {
  const clientId = String(client?.id || client?._id || '').trim();
  if (!clientId) return null;

  const explicitFy = String(parsed?.fy || '').trim();
  const explicitMonth = String(parsed?.monthName || parsed?.quarterEndMonth || '').trim();
  const explicitQuarter = parsed?.quarterLabel ? getQuarterMetaForMonth(parsed.quarterLabel) : null;

  if (explicitFy && (explicitMonth || explicitQuarter)) {
    const targetMonth = explicitMonth || explicitQuarter.r3bMonth;
    const scheme = resolveGstClientSchemeForPeriod(client, explicitFy, targetMonth);
    if (scheme.regType === 'Composition') {
      const q = explicitQuarter || getQuarterMetaForMonth(targetMonth) || GST_QUARTER_META[3];
      const pKey = `${explicitFy}_${q.quarterLabel}`;
      const curLabel = normalizeChallanReturnStatus(compExisting?.[pKey]?.[clientId]?.cmp08);
      if (curLabel === 'Filed') {
        return {
          mode: 'none',
          fy: explicitFy,
          monthName: q.r3bMonth,
          quarterLabel: q.quarterLabel,
          periodLabel: q.quarterLabel,
          pKey,
          appliedToModule: 'Challan Paid Log',
        };
      }
      return {
        mode: 'composition',
        fy: explicitFy,
        monthName: q.r3bMonth,
        quarterLabel: q.quarterLabel,
        periodLabel: q.quarterLabel,
        pKey,
        appliedToModule: `CMP-08 Challan Paid (${pKey})`,
      };
    }
    if (scheme.regType === 'Regular' && scheme.filingFreq === 'Quarterly') {
      const q = explicitQuarter || getQuarterMetaForMonth(targetMonth) || GST_QUARTER_META[3];
      const pKey = `${explicitFy}_${q.r3bMonth}`;
      const curLabel = normalizeChallanReturnStatus(quarterlyExisting?.[pKey]?.[clientId]?.r3b);
      if (curLabel === 'Filed') {
        return {
          mode: 'none',
          fy: explicitFy,
          monthName: q.r3bMonth,
          quarterLabel: q.quarterLabel,
          periodLabel: q.quarterLabel,
          pKey,
          appliedToModule: 'Challan Paid Log',
        };
      }
      return {
        mode: 'quarterly',
        fy: explicitFy,
        monthName: q.r3bMonth,
        quarterLabel: q.quarterLabel,
        periodLabel: q.quarterLabel,
        pKey,
        appliedToModule: `GSTR-3B Challan Paid (${q.quarterLabel}, ${explicitFy})`,
      };
    }
    const pKey = `${explicitFy}_${targetMonth}`;
    const curLabel = normalizeChallanReturnStatus(monthlyExisting?.[pKey]?.[clientId]?.r3b);
    if (curLabel === 'Filed') {
      return {
        mode: 'none',
        fy: explicitFy,
        monthName: targetMonth,
        periodLabel: targetMonth,
        pKey,
        appliedToModule: 'Challan Paid Log',
      };
    }
    return {
      mode: 'monthly',
      fy: explicitFy,
      monthName: targetMonth,
      periodLabel: targetMonth,
      pKey,
      appliedToModule: `GSTR-3B Challan Paid (${pKey})`,
    };
  }

  const payParts = toIndiaCalendarParts(parsed?.eventDate || paymentDateInput);
  // 1-25 of month M typically settles Month M-1 (Nov paid by 20 Dec); 26-31 can settle Month M or prior backlog
  const capOffset = payParts.day <= 25 ? -1 : 0;
  const capInfo = getFyAndMonthFromDateParts(payParts.year, payParts.monthIndex0 + capOffset);

  const regParsed = parseHistoryDate(client?.gstProfile?.regDate);
  const regFloor = regParsed ? new Date(regParsed.getFullYear(), regParsed.getMonth(), 1) : null;
  const cancelParsed = parseHistoryDate(client?.gstProfile?.cancelDate);
  const cancelCeil = cancelParsed ? new Date(cancelParsed.getFullYear(), cancelParsed.getMonth(), 1) : null;

  const effectiveCap =
    cancelCeil && cancelCeil < capInfo.monthDate
      ? getFyAndMonthFromDateParts(cancelCeil.getFullYear(), cancelCeil.getMonth())
      : capInfo;

  let minMonthDate = new Date(effectiveCap.year, effectiveCap.monthIndex0 - 11, 1);
  if (regFloor && regFloor > minMonthDate) {
    minMonthDate = regFloor;
  }
  if (minMonthDate > effectiveCap.monthDate) {
    minMonthDate = effectiveCap.monthDate;
  }

  const candidates = [];
  const cursor = new Date(minMonthDate.getFullYear(), minMonthDate.getMonth(), 1);
  while (cursor <= effectiveCap.monthDate && candidates.length < 18) {
    candidates.push(getFyAndMonthFromDateParts(cursor.getFullYear(), cursor.getMonth()));
    cursor.setMonth(cursor.getMonth() + 1);
  }
  if (candidates.length === 0) {
    candidates.push(effectiveCap);
  }

  const seenPeriodKeys = new Set();
  const orderedPeriods = [];

  for (const cand of candidates) {
    const scheme = resolveGstClientSchemeForPeriod(client, cand.fy, cand.monthName);

    if (scheme.regType === 'Composition') {
      const q = getQuarterMetaForMonth(cand.monthName);
      if (!q) continue;
      const pKey = `${cand.fy}_${q.quarterLabel}`;
      if (seenPeriodKeys.has(`comp:${pKey}`)) continue;
      seenPeriodKeys.add(`comp:${pKey}`);

      const curLabel = normalizeChallanReturnStatus(compExisting?.[pKey]?.[clientId]?.cmp08);
      orderedPeriods.push({
        mode: 'composition',
        fy: cand.fy,
        monthName: q.r3bMonth,
        quarterLabel: q.quarterLabel,
        periodLabel: q.quarterLabel,
        pKey,
        curLabel,
        appliedToModule: `CMP-08 Challan Paid (${pKey})`,
      });
    } else if (scheme.regType === 'Regular' && scheme.filingFreq === 'Quarterly') {
      const q = getQuarterMetaForMonth(cand.monthName);
      if (!q) continue;
      const pKey = `${cand.fy}_${q.r3bMonth}`;
      if (seenPeriodKeys.has(`qtr:${pKey}`)) continue;
      seenPeriodKeys.add(`qtr:${pKey}`);

      const curLabel = normalizeChallanReturnStatus(quarterlyExisting?.[pKey]?.[clientId]?.r3b);
      orderedPeriods.push({
        mode: 'quarterly',
        fy: cand.fy,
        monthName: q.r3bMonth,
        quarterLabel: q.quarterLabel,
        periodLabel: q.quarterLabel,
        pKey,
        curLabel,
        appliedToModule: `GSTR-3B Challan Paid (${q.quarterLabel}, ${cand.fy})`,
      });
    } else {
      const pKey = `${cand.fy}_${cand.monthName}`;
      if (seenPeriodKeys.has(`mon:${pKey}`)) continue;
      seenPeriodKeys.add(`mon:${pKey}`);

      const curLabel = normalizeChallanReturnStatus(monthlyExisting?.[pKey]?.[clientId]?.r3b);
      orderedPeriods.push({
        mode: 'monthly',
        fy: cand.fy,
        monthName: cand.monthName,
        periodLabel: cand.monthName,
        pKey,
        curLabel,
        appliedToModule: `GSTR-3B Challan Paid (${pKey})`,
      });
    }
  }

  // Anchor scan right after the most recent Filed (or Challan Paid) period so newly onboarded
  // clients don't accidentally backfill untouched months from 12 months ago, while still picking
  // any pending gap right after the last Filed return (e.g., Sep Filed, Oct Pending, Nov running => picks Oct).
  let lastKnownIdx = -1;
  for (let i = orderedPeriods.length - 1; i >= 0; i--) {
    if (orderedPeriods[i].curLabel === 'Filed' || orderedPeriods[i].curLabel === 'Challan Paid') {
      lastKnownIdx = i;
      break;
    }
  }
  // If we stopped on Challan Paid, walk back slightly to catch any earlier Filed anchor if present
  if (lastKnownIdx >= 0 && orderedPeriods[lastKnownIdx].curLabel === 'Challan Paid') {
    let lastFiledIdx = -1;
    for (let i = orderedPeriods.length - 1; i >= 0; i--) {
      if (orderedPeriods[i].curLabel === 'Filed') {
        lastFiledIdx = i;
        break;
      }
    }
    if (lastFiledIdx >= 0) lastKnownIdx = lastFiledIdx;
  }

  const searchSlice =
    lastKnownIdx >= 0
      ? orderedPeriods.slice(lastKnownIdx + 1)
      : orderedPeriods.length > 0
        ? [orderedPeriods[orderedPeriods.length - 1]]
        : [];

  for (const item of searchSlice) {
    if (item.curLabel === 'Pending' || item.curLabel === 'Challan') {
      return item;
    }
  }

  // If latest known period wasn't after any pending gap, allow falling back to the running period if not Filed
  const runningItem = orderedPeriods[orderedPeriods.length - 1];
  if (runningItem && runningItem.curLabel !== 'Filed') {
    return runningItem;
  }

  return {
    mode: 'none',
    fy: effectiveCap.fy,
    monthName: effectiveCap.monthName,
    periodLabel: effectiveCap.monthName,
    pKey: `${effectiveCap.fy}_${effectiveCap.monthName}`,
    appliedToModule: 'Challan Paid Log',
  };
}

/**
 * Normalizes a GST email subject by stripping Re:/Fwd:/Fw: chains & collapsing whitespace
 * so forwarded/duplicate alerts share the exact canonical subject string.
 */
export function normalizeEmailSubjectForDedupe(subject = '') {
  let s = String(subject || '').trim();
  for (let i = 0; i < 6; i++) {
    const next = s.replace(/^(?:\[?(?:re|fwd?|fw|ext(?:ernal)?)\]?\s*[:\-]\s*|\[(?:ext(?:ernal)?|fwd?)\]\s*)/i, '').trim();
    if (next === s) break;
    s = next;
  }
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Builds a deterministic deduplication key for any GST email (Notice, Reply, Order, Return, Challan)
 * so duplicate copies / forwarded emails for the same GSTIN collapse to one canonical entry.
 */
export function buildGstMailSemanticKey(mail = {}, parsedInput = null) {
  const parsed = parsedInput || parseGstEmailMessage(mail || {});
  const gstin = String(parsed?.gstin || '').trim().toUpperCase();
  const emailType = String(parsed?.emailType || 'OTHER').trim().toUpperCase();
  const normSubj = normalizeEmailSubjectForDedupe(mail?.subject || '');
  const lit = parsed?.litigationData || {};
  const docSpecificId = String(lit.referenceNo || lit.oioRefNo || lit.din || '')
    .trim()
    .toUpperCase();
  const arnOrCpin = String(lit.arn || parsed?.arn || parsed?.cpin || '')
    .trim()
    .toUpperCase();
  const dateTok = String(parsed?.eventDate || '').slice(0, 10);
  // Document-specific Ref/DIN identifies a single notice/order uniquely; ARN alone can have multiple hearing reminders on different dates.
  const idTok = docSpecificId || (arnOrCpin ? `${arnOrCpin}|${dateTok}` : '');
  const periodSig = [parsed?.fy, parsed?.quarterLabel || parsed?.monthName]
    .filter(Boolean)
    .join('_')
    .toUpperCase();

  if (emailType === 'GST_REG_EVENT') {
    const reg = parsed?.registrationData || {};
    const regId = String(reg.trn || reg.arn || reg.gstin || gstin || idTok || dateTok).trim().toUpperCase();
    return `GST_REG|${reg.eventType || ''}|${regId}|${dateTok || normSubj.slice(0, 60)}`;
  }
  if (emailType === 'GST_LIT_EVENT') {
    const stageTok = String(parsed?.litigationStage || parsed?.litigationData?.litigationStage || '').toUpperCase();
    return `GST_LIT|${gstin || 'NO_GSTIN'}|${stageTok}|${idTok || dateTok}|${normSubj.slice(0, 70)}`;
  }
  if (emailType === 'RETURN_FILED' && gstin) {
    const rt = String(parsed?.returnType || '').trim().toUpperCase();
    const arnTok = String(parsed?.arn || '').trim().toUpperCase();
    return `${gstin}|RETURN_FILED|${rt}|${arnTok || periodSig || dateTok}`;
  }
  if (emailType === 'CHALLAN_PAID' && gstin) {
    const cpin = String(parsed?.cpin || parsed?.arn || '').trim().toUpperCase();
    return `${gstin}|CHALLAN_PAID|${cpin || `${parsed?.challanAmount ?? ''}|${dateTok}`}`;
  }
  if (gstin) {
    return `${gstin}|${emailType}|${idTok || dateTok}|${normSubj.slice(0, 90)}`;
  }
  if (idTok || (normSubj && dateTok)) {
    return `NO_GSTIN|${emailType}|${idTok || dateTok}|${normSubj.slice(0, 90)}`;
  }
  return String(mail?.id || `${emailType}_${Date.now()}`);
}

/**
 * Builds a deterministic deduplication key for Auto-Synced Return & Challan log rows
 * so one GSTIN's same Return Filing / Challan Paid / Reg Event mail never appears twice.
 */
export function buildReturnLogSemanticKey(log = {}) {
  const gstin = String(log?.gstin || log?.clientId || '').trim().toUpperCase();
  const emailType = String(log?.emailType || '').trim().toUpperCase();
  const rt = String(log?.returnType || '').trim().toUpperCase();
  const periodSig = String(
    log?.fy && log?.periodLabel ? `${log.fy}_${log.periodLabel}` : log?.periodKey || log?.fy || log?.periodLabel || ''
  )
    .trim()
    .toUpperCase();
  const cpin = String(log?.cpin || '').trim().toUpperCase();
  const arn = String(log?.arn || '').trim().toUpperCase();
  const trn = String(log?.trn || '').trim().toUpperCase();
  const dateTok = String(log?.eventDate || '').slice(0, 10);

  if (emailType === 'GST_REG_EVENT') {
    return `${gstin || trn || arn || 'NO_GSTIN'}|GST_REG_EVENT|${String(log?.regEventType || rt)}|${trn || arn || dateTok}`;
  }
  if (emailType === 'GST_LIT_EVENT') {
    const refTok = String(log?.referenceNo || arn || '').trim().toUpperCase();
    return `${gstin || 'NO_GSTIN'}|GST_LIT_EVENT|${String(log?.litStage || rt)}|${refTok || dateTok}`;
  }
  if (gstin && emailType === 'RETURN_FILED') {
    return `${gstin}|RETURN_FILED|${rt}|${periodSig || arn || dateTok}`;
  }
  if (gstin && emailType === 'CHALLAN_PAID') {
    return `${gstin}|CHALLAN_PAID|${cpin || arn || `${log?.amount ?? ''}|${dateTok}`}`;
  }
  const subj = normalizeEmailSubjectForDedupe(log?.subject || '');
  return `${gstin || 'NO_GSTIN'}|${emailType}|${arn || cpin || trn || dateTok}|${subj.slice(0, 80)}`;
}

/**
 * Collapses duplicate Auto-Synced Return/Challan log entries for the same GSTIN & mail/event,
 * always keeping the richest entry (preferring ARN/CPIN, resolved targetModule & real mail timestamp).
 */
export function dedupeReturnChallanLogList(logs = []) {
  if (!Array.isArray(logs)) return [];
  const scoreLog = (l) => {
    let s = 0;
    if (l?.arn) s += 4;
    if (l?.cpin) s += 4;
    if (l?.targetModule) s += 3;
    if (l?.appliedToModule && l.appliedToModule !== 'Challan Paid Log') s += 3;
    if (l?.internalDate) s += 2;
    if (l?.mailDate) s += 1;
    if (l?.amount !== undefined) s += 1;
    return s;
  };
  const byKey = new Map();
  const mailIdToKey = new Map();
  const arnToKey = new Map();

  for (const raw of logs) {
    if (!raw || typeof raw !== 'object') continue;
    const mailId = String(raw.mailId || '').trim();
    const semKey = buildReturnLogSemanticKey(raw);
    const gstin = String(raw.gstin || raw.clientId || '').trim().toUpperCase();
    const emailType = String(raw.emailType || '').trim().toUpperCase();
    const rt = String(raw.returnType || '').trim().toUpperCase();
    const arn = String(raw.arn || '').trim().toUpperCase();
    const arnKey = gstin && emailType === 'RETURN_FILED' && arn ? `${gstin}|${rt}|ARN:${arn}` : '';
    const canonicalKey =
      (mailId && mailIdToKey.get(mailId)) ||
      (arnKey && arnToKey.get(arnKey)) ||
      semKey;

    const prev = byKey.get(canonicalKey);
    if (!prev) {
      byKey.set(canonicalKey, raw);
      if (mailId) mailIdToKey.set(mailId, canonicalKey);
      if (arnKey) arnToKey.set(arnKey, canonicalKey);
      continue;
    }
    const prevMailId = String(prev.mailId || '').trim();
    const winner = scoreLog(raw) > scoreLog(prev) ? raw : prev;
    const loser = winner === raw ? prev : raw;
    byKey.set(canonicalKey, {
      ...loser,
      ...winner,
      arn: winner.arn || loser.arn,
      cpin: winner.cpin || loser.cpin,
      amount: winner.amount ?? loser.amount,
      targetModule: winner.targetModule || loser.targetModule,
      periodKey: winner.periodKey || loser.periodKey,
      appliedToModule:
        winner.appliedToModule && winner.appliedToModule !== 'Challan Paid Log'
          ? winner.appliedToModule
          : loser.appliedToModule || winner.appliedToModule,
      internalDate: winner.internalDate || loser.internalDate,
      mailDate: winner.mailDate || loser.mailDate,
      mailId: winner.mailId || loser.mailId || prevMailId,
    });
    if (mailId) mailIdToKey.set(mailId, canonicalKey);
    if (arnKey) arnToKey.set(arnKey, canonicalKey);
  }
  return Array.from(byKey.values());
}

/**
 * Computes YYYY-MM-DD in IST (+05:30) so daily log cleanup rolls cleanly at midnight IST
 * across both browser clients and UTC backend servers.
 */
function getIstCalendarDateKey(input) {
  let ms = NaN;
  if (typeof input === 'number' && Number.isFinite(input) && input > 0) {
    ms = input;
  } else if (typeof input === 'string' && input.trim()) {
    const s = input.trim();
    if (/^\d{10,14}$/.test(s)) {
      ms = Number(s);
    } else {
      ms = Date.parse(s);
    }
  }
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const ist = new Date(ms + 330 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Cleans auto-synced RETURN_FILED entries once a new calendar day arrives after they updated
 * the return register, and removes CHALLAN_PAID ("Paid Challan") entries as soon as the
 * matching GSTR-3B / CMP-08 / GSTR-4 Return is filed (by mail or filing status).
 */
function isReturnFiledStatusValue(val) {
  return val === 'Filed' || val === true || val === 2;
}

export function cleanDailyReturnFiledLogs(logs = [], nowMsOrOpts = Date.now(), extraOpts = {}) {
  const deduped = dedupeReturnChallanLogList(Array.isArray(logs) ? logs : []);
  const isObjSecondArg = nowMsOrOpts !== null && typeof nowMsOrOpts === 'object';
  const opts = isObjSecondArg
    ? nowMsOrOpts
    : (extraOpts && typeof extraOpts === 'object' ? extraOpts : {});
  const rawNowMs = isObjSecondArg ? opts.nowMs : nowMsOrOpts;
  const nowMs = typeof rawNowMs === 'number' && Number.isFinite(rawNowMs) ? rawNowMs : Date.now();
  const todayIst = getIstCalendarDateKey(nowMs);

  const monthlyExisting = opts.monthlyExisting && typeof opts.monthlyExisting === 'object' ? opts.monthlyExisting : null;
  const quarterlyExisting = opts.quarterlyExisting && typeof opts.quarterlyExisting === 'object' ? opts.quarterlyExisting : null;
  const compExisting = opts.compExisting && typeof opts.compExisting === 'object' ? opts.compExisting : null;

  const filedPeriodKeys = new Set();
  const filedReturnTypes = new Set(['GSTR-3B', 'CMP-08', 'GSTR-4']);

  for (const l of deduped) {
    if (!l || typeof l !== 'object') continue;
    const emailType = String(l.emailType || '').trim().toUpperCase();
    const retType = String(l.returnType || '').trim().toUpperCase();
    if (emailType !== 'RETURN_FILED' || !filedReturnTypes.has(retType)) continue;

    const cid = String(l.clientId || '').trim();
    const gstin = String(l.gstin || '').trim().toUpperCase();
    const idKeys = [cid, gstin].filter(Boolean);
    if (idKeys.length === 0) continue;

    const pKey = String(l.periodKey || '').trim();
    const fy = String(l.fy || (pKey.includes('_') ? pKey.split('_')[0] : '') || '').trim();
    const pLabel = String(l.periodLabel || (pKey.includes('_') ? pKey.split('_')[1] : '') || '').trim();
    const periodCandidates = [];
    if (pKey) periodCandidates.push(pKey);
    if (fy && pLabel) periodCandidates.push(`${fy}_${pLabel}`);
    if (l.targetModule === 'quarterly' && fy && pLabel) {
      const qMeta = getQuarterMetaForMonth(pLabel);
      if (qMeta?.r3bMonth) periodCandidates.push(`${fy}_${qMeta.r3bMonth}`);
    }

    for (const idKey of idKeys) {
      for (const pc of periodCandidates) {
        if (pc) filedPeriodKeys.add(`${idKey}|${pc}`);
      }
    }
  }

  return deduped.filter((item) => {
    if (!item || typeof item !== 'object') return false;
    const emailType = String(item.emailType || '').trim().toUpperCase();
    // Paid Challans stay across days until matching GSTR-3B / CMP-08 / GSTR-4 Return is filed
    if (emailType === 'CHALLAN_PAID') {
      const cid = String(item.clientId || '').trim();
      const gstin = String(item.gstin || '').trim().toUpperCase();
      const idKeys = [cid, gstin].filter(Boolean);
      const pKeyRaw = String(item.periodKey || '').trim();
      const fy = String(item.fy || (pKeyRaw.includes('_') ? pKeyRaw.split('_')[0] : '') || '').trim();
      const pLabel = String(item.periodLabel || (pKeyRaw.includes('_') ? pKeyRaw.split('_')[1] : '') || '').trim();
      const qMeta = (pLabel && getQuarterMetaForMonth(pLabel))
        || (pKeyRaw.includes('_') ? getQuarterMetaForMonth(pKeyRaw.split('_')[1]) : null);
      const qKey = fy && qMeta?.r3bMonth ? `${fy}_${qMeta.r3bMonth}` : '';
      const mapKey = pKeyRaw || (fy && pLabel ? `${fy}_${pLabel}` : '');

      const candidateKeys = [];
      if (pKeyRaw) candidateKeys.push(pKeyRaw);
      if (fy && pLabel) candidateKeys.push(`${fy}_${pLabel}`);
      if ((item.targetModule === 'quarterly' || /^Q[1-4]\b/i.test(pLabel)) && qKey) {
        candidateKeys.push(qKey);
      }

      for (const idKey of idKeys) {
        for (const ck of candidateKeys) {
          if (ck && filedPeriodKeys.has(`${idKey}|${ck}`)) return false;
        }
      }

      if (cid) {
        const mod = String(item.targetModule || '').trim().toLowerCase();
        if (mod === 'composition') {
          if (
            (mapKey && isReturnFiledStatusValue(compExisting?.[mapKey]?.[cid]?.cmp08))
            || (qKey && isReturnFiledStatusValue(compExisting?.[qKey]?.[cid]?.cmp08))
          ) {
            return false;
          }
        } else if (mod === 'quarterly') {
          if (
            (qKey && isReturnFiledStatusValue(quarterlyExisting?.[qKey]?.[cid]?.r3b))
            || (mapKey && isReturnFiledStatusValue(quarterlyExisting?.[mapKey]?.[cid]?.r3b))
          ) {
            return false;
          }
        } else if (mod === 'monthly') {
          if (mapKey && isReturnFiledStatusValue(monthlyExisting?.[mapKey]?.[cid]?.r3b)) {
            return false;
          }
        } else {
          if (
            (mapKey && (
              isReturnFiledStatusValue(monthlyExisting?.[mapKey]?.[cid]?.r3b)
              || isReturnFiledStatusValue(quarterlyExisting?.[mapKey]?.[cid]?.r3b)
              || isReturnFiledStatusValue(compExisting?.[mapKey]?.[cid]?.cmp08)
            ))
            || (qKey && (
              isReturnFiledStatusValue(quarterlyExisting?.[qKey]?.[cid]?.r3b)
              || isReturnFiledStatusValue(compExisting?.[qKey]?.[cid]?.cmp08)
            ))
          ) {
            return false;
          }
        }
      }
      return true;
    }

    // Daily clean RETURN_FILED logs from previous calendar days once Return status has updated
    if (todayIst && emailType === 'RETURN_FILED' && item.appliedToModule) {
      const syncedDay = getIstCalendarDateKey(item.syncedAt || item.internalDate || item.mailDate || item.eventDate);
      if (syncedDay && syncedDay < todayIst) return false;
    }
    return true;
  });
}

const REG_STATUS_RANK = {
  Pending: 0,
  'Data Requested': 0,
  'In Progress': 1,
  'TRN Generated': 1,
  'ARN Generated': 2,
  'Query Raised': 3,
  'Reply Filed': 4,
  Completed: 5,
  Rejected: 5,
};

function normRegEntityName(name = '') {
  return String(name || '')
    .toLowerCase()
    .replace(/\b(m\/s|shri|smt|mr|mrs|ms)\b\.?/g, ' ')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Resolves a clean upsert (insert / update / noop) for `gst_registrations` records from any
 * TRN, ARN (REG-01/14/16), Query (REG-03), Reply (REG-04), Approval (REG-06), Rejection (REG-05),
 * or Cancellation Order (REG-19) email without ever creating duplicate rows for the same TRN/ARN/GSTIN.
 */
export function resolveGstRegistrationSyncUpsert(existingList = [], regData = {}, mailMeta = {}) {
  if (!regData || !regData.eventType || regData.eventType === 'CANCELLATION_NOTICE') {
    return { action: 'noop', statusChanged: false, payload: null };
  }

  const list = Array.isArray(existingList) ? existingList.filter(Boolean) : [];
  const trn = String(regData.trn || '').trim().toUpperCase();
  const arn = String(regData.arn || '').trim().toUpperCase();
  const gstin = String(regData.gstin || '').trim().toUpperCase();
  const appType = regData.appType || 'New Registration';
  const normTrade = normRegEntityName(regData.tradeName || mailMeta.clientName || '');

  let existing = null;
  if (trn) {
    existing =
      list.find((r) => String(r.trn || '').trim().toUpperCase() === trn) ||
      list.find((r) => String(r.arn || '').trim().toUpperCase() === trn);
  }
  if (!existing && arn) {
    existing = list.find((r) => String(r.arn || '').trim().toUpperCase() === arn);
  }
  if (!existing && gstin) {
    existing =
      list.find(
        (r) =>
          String(r.gstin || '').trim().toUpperCase() === gstin &&
          String(r.appType || '') === appType
      ) ||
      (regData.eventType === 'REG_APPROVED'
        ? list.find(
            (r) =>
              r.appType === 'New Registration' &&
              normTrade &&
              normRegEntityName(r.clientName) === normTrade &&
              r.status !== 'Rejected'
          )
        : null);
  }
  if (!existing && normTrade) {
    existing = list.find(
      (r) =>
        String(r.appType || 'New Registration') === appType &&
        r.status !== 'Completed' &&
        r.status !== 'Rejected' &&
        normRegEntityName(r.clientName) === normTrade
    );
  }

  let nextStatus = 'In Progress';
  let statusTag = 'Updated';
  if (regData.eventType === 'TRN_GENERATED') {
    nextStatus = 'TRN Generated';
    statusTag = `TRN Generated (${trn || 'New'})`;
  } else if (regData.eventType === 'ARN_GENERATED' || regData.eventType === 'CANCELLATION_APPLIED') {
    nextStatus = 'ARN Generated';
    statusTag = `ARN Generated (${arn || 'Submitted'})`;
  } else if (regData.eventType === 'QUERY_RAISED') {
    nextStatus = 'Query Raised';
    statusTag = `REG-03 Query Raised${regData.dueDate ? ` (Due ${regData.dueDate})` : ''}`;
  } else if (regData.eventType === 'QUERY_REPLIED') {
    nextStatus = 'Reply Filed';
    statusTag = 'REG-04 Clarification Filed';
  } else if (regData.eventType === 'REG_APPROVED') {
    nextStatus = 'Completed';
    statusTag = `REG-06 Approved (${gstin || 'GSTIN Allotted'})`;
  } else if (regData.eventType === 'CANCELLED_ORDER') {
    nextStatus = 'Completed';
    statusTag = `REG-19 Cancelled (${gstin || ''})`;
  } else if (regData.eventType === 'CANCELLATION_DROPPED') {
    nextStatus = 'Completed';
    statusTag = 'REG-20 Cancellation Dropped';
  } else if (regData.eventType === 'REG_REJECTED') {
    nextStatus = 'Rejected';
    statusTag = `REG-05 Rejected`;
  }

  const eventIso =
    regData.eventDate ||
    (mailMeta.internalDate ? new Date(Number(mailMeta.internalDate)).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10));
  const mailId = String(mailMeta.mailId || mailMeta.id || '').trim();
  const noteLine = `[${eventIso}] ${statusTag}${regData.formType ? ` • ${regData.formType}` : ''}${arn ? ` • ARN: ${arn}` : ''}${trn ? ` • TRN: ${trn}` : ''}${gstin ? ` • GSTIN: ${gstin}` : ''}`;

  if (existing) {
    const existingStatus = existing.status || 'Pending';
    const curRank = REG_STATUS_RANK[existingStatus] ?? 0;
    const nextRank = REG_STATUS_RANK[nextStatus] ?? 0;
    // Allow transitions forward or cycling between Query Raised <-> Reply Filed <-> ARN Generated before Completed
    const allowStatusUpdate =
      nextRank > curRank ||
      (existingStatus === 'Query Raised' && nextStatus === 'Reply Filed') ||
      (existingStatus === 'Reply Filed' && nextStatus === 'Query Raised') ||
      (existingStatus === 'ARN Generated' && nextStatus === 'Query Raised') ||
      (existingStatus === 'Query Raised' && nextStatus === 'ARN Generated');

    const finalStatus = allowStatusUpdate ? nextStatus : existingStatus;
    const mergedTrn = existing.trn || trn;
    const mergedArn = (existing.arn && !existing.arn.endsWith('TRN') ? existing.arn : '') || arn || existing.arn || trn;
    const mergedGstin = existing.gstin || gstin;
    const rawCurName = String(existing.clientName || '').trim();
    const candidateName = String(regData.tradeName || mailMeta.clientName || '').trim();
    const mergedName =
      candidateName && (!rawCurName || /^TRN\s+/i.test(rawCurName)) ? candidateName : rawCurName || candidateName;
    const mergedMobile = existing.mobile || regData.mobile || mailMeta.mobile || '';
    const mergedDueDate =
      nextStatus === 'Query Raised'
        ? regData.dueDate || existing.dueDate
        : nextStatus === 'Completed' || nextStatus === 'Rejected' || nextStatus === 'Reply Filed'
          ? ''
          : existing.dueDate;
    const mergedCompletionDate =
      nextStatus === 'Completed' || nextStatus === 'Rejected'
        ? existing.completionDate || eventIso
        : existing.completionDate;

    const prevRemarks = String(existing.remarks || '').trim();
    const alreadyLogged =
      (mailId && existing.sourceMailId === mailId) ||
      prevRemarks.includes(noteLine) ||
      (regData.eventType === 'TRN_GENERATED' && Boolean(mergedTrn));

    const nothingNew =
      finalStatus === existingStatus &&
      mergedTrn === (existing.trn || '') &&
      mergedArn === (existing.arn || '') &&
      mergedGstin === (existing.gstin || '') &&
      mergedName === rawCurName &&
      mergedMobile === (existing.mobile || '') &&
      alreadyLogged;

    if (nothingNew) {
      return { action: 'noop', existingRecord: existing, statusChanged: false, payload: null };
    }

    const updatedRemarks = alreadyLogged
      ? prevRemarks
      : [prevRemarks, noteLine].filter(Boolean).join('\n');

    return {
      action: 'update',
      existingRecord: existing,
      statusChanged: finalStatus !== existingStatus,
      payload: {
        ...existing,
        id: existing.id || existing._id,
        clientId: existing.clientId || mailMeta.clientId || undefined,
        clientName: mergedName || `TRN ${mergedTrn || mergedArn || 'Applicant'}`,
        mobile: mergedMobile,
        appType: existing.appType || appType,
        status: finalStatus,
        appDate: existing.appDate || eventIso,
        trn: mergedTrn || undefined,
        arn: mergedArn || '',
        gstin: mergedGstin || undefined,
        dueDate: mergedDueDate || undefined,
        queryDetails: nextStatus === 'Query Raised' ? regData.summary : existing.queryDetails,
        completionDate: mergedCompletionDate || undefined,
        remarks: updatedRemarks,
        sourceMailId: mailId || existing.sourceMailId,
      },
    };
  }

  const displayName =
    String(regData.tradeName || mailMeta.clientName || '').trim() ||
    (trn ? `TRN ${trn}` : gstin ? `GSTIN ${gstin}` : `ARN ${arn || 'New Application'}`);

  return {
    action: 'insert',
    existingRecord: null,
    statusChanged: true,
    payload: {
      clientId: mailMeta.clientId || undefined,
      clientName: displayName,
      mobile: regData.mobile || mailMeta.mobile || '',
      appType,
      status: nextStatus,
      appDate: eventIso,
      trn: trn || undefined,
      arn: arn || trn || '',
      gstin: gstin || undefined,
      dueDate: regData.dueDate || undefined,
      queryDetails: nextStatus === 'Query Raised' ? regData.summary : undefined,
      completionDate: nextStatus === 'Completed' || nextStatus === 'Rejected' ? eventIso : undefined,
      remarks: noteLine,
      sourceMailId: mailId || undefined,
    },
  };
}

/**
 * Builds or updates a deduplicated Practice Work Log + Reminder task for GSTR-10 (Final Return)
 * whenever a taxpayer applies for cancellation (REG-16) or receives a cancellation order (REG-19).
 */
export function buildGstr10CancellationWorkTask(existingWorkList = [], { client = null, regData = {}, mailMeta = {} } = {}) {
  if (!regData || !['CANCELLATION_APPLIED', 'CANCELLED_ORDER'].includes(regData.eventType)) {
    return { action: 'noop', payload: null, dueDate: '' };
  }

  const list = Array.isArray(existingWorkList) ? existingWorkList.filter(Boolean) : [];
  const gstin = String(regData.gstin || client?.gstProfile?.gstin || '').trim().toUpperCase();
  const clientName = String(
    client?.tradeName || client?.legalName || regData.tradeName || mailMeta.clientName || gstin || 'Cancelled Taxpayer'
  ).trim();
  const mobile = String(client?.mobile || regData.mobile || '').trim();
  const mailId = String(mailMeta.mailId || mailMeta.id || '').trim();
  const normClient = normRegEntityName(clientName);

  const isGstr10Task = (w) => /gstr-?10|final\s+return|10\s*a\s+return/i.test(String(w?.description || w?.workType || ''));
  const existing = list.find((w) => {
    if (mailId && w.sourceMailId === mailId && isGstr10Task(w)) return true;
    if (!isGstr10Task(w)) return false;
    if (gstin && String(w.gstin || '').trim().toUpperCase() === gstin) return true;
    if (gstin && String(w.remarks || '').toUpperCase().includes(gstin)) return true;
    if (normClient && normRegEntityName(w.clientName) === normClient) return true;
    return false;
  });

  const cancelDate =
    regData.cancellationDate ||
    regData.eventDate ||
    (mailMeta.internalDate ? new Date(Number(mailMeta.internalDate)).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10));
  const dueDate = regData.gstr10DueDate || addMonthsToIsoDate(cancelDate, 3);
  const refPart = regData.arn || regData.referenceNo || regData.formType || 'Cancellation';
  const remarkLine = `GSTIN: ${gstin || 'N/A'} | Initiated By: ${regData.initiatedBy || 'Taxpayer'} (${regData.formType || 'REG'}) | Ref/ARN: ${refPart} | Cancel Date: ${cancelDate} | GSTR-10 Final Return Due (+3 Months u/s 45): ${dueDate}`;

  if (existing) {
    const canRefineDue =
      regData.eventType === 'CANCELLED_ORDER' &&
      existing.status !== 'Completed' &&
      dueDate &&
      existing.dueDate !== dueDate;
    if (!canRefineDue) {
      return { action: 'noop', existingRecord: existing, payload: null, dueDate: existing.dueDate || dueDate };
    }
    return {
      action: 'update',
      existingRecord: existing,
      dueDate,
      payload: {
        ...existing,
        id: existing.id || existing._id,
        dueDate,
        targetDate: dueDate,
        priority: 'High',
        gstin: existing.gstin || gstin || undefined,
        remarks: existing.remarks?.includes(remarkLine)
          ? existing.remarks
          : [existing.remarks, remarkLine].filter(Boolean).join('\n'),
      },
    };
  }

  return {
    action: 'insert',
    existingRecord: null,
    dueDate,
    payload: {
      clientName,
      mobile,
      workType: 'GSTR-10 Final Return',
      description: `File GSTR-10 Final Return (Post-Cancellation 10/10A)${gstin ? ` - ${gstin}` : ''}`,
      status: 'Pending',
      priority: 'High',
      assignedTo: 'GST Dept',
      startDate: cancelDate,
      dueDate,
      targetDate: dueDate,
      gstin: gstin || undefined,
      sourceMailId: mailId || undefined,
      remarks: remarkLine,
    },
  };
}

/**
 * Finds the best existing LitigationRecord (Notice / Appeal / Tribunal) matching a GST mail
 * and computes its exact transition plan without ever overwriting a Demand Notice on Appeal filing.
 */
export function resolveLitigationEmailSyncPlan({ parsed = {}, litData = null, mail = {}, client = null, existingRecords = [] } = {}) {
  const lit = litData || parsed?.litigationData || {};
  const list = Array.isArray(existingRecords) ? existingRecords.filter(Boolean) : [];
  const stage =
    parsed?.litigationStage ||
    lit.litigationStage ||
    (parsed?.emailType === 'ORDER_PASSED'
      ? 'ORDER_PASSED'
      : parsed?.emailType === 'REPLY_FILED'
        ? 'REPLY_FILED'
        : 'NEW_NOTICE');

  const contextStr = `${lit.formType || ''} ${lit.referenceNo || ''} ${mail?.subject || ''} ${lit.section || ''}`;
  const isTribunal = /\bAPL-?05\b|Appellate\s+Tribunal|\bGSTAT\b|\b112\b/i.test(contextStr);
  const isAppealContext =
    !isTribunal &&
    Boolean(
      lit.isAppealContext ||
        ['APPEAL_FILED', 'APPEAL_ADMITTED'].includes(stage) ||
        /\b(?:APL-?0[124]|Appeal|Appellate\s+Authority|OIA|First\s+Appeal|Order[-\s]+in[-\s]+Appeal)\b/i.test(contextStr)
    );
  const desiredCategory = isTribunal ? 'Tribunal' : isAppealContext ? 'Appeal' : 'Notice';

  const ref = String(lit.referenceNo || '').trim().toUpperCase();
  const arn = String(lit.arn || parsed?.arn || '').trim().toUpperCase();
  const filingNo = String(lit.filingNo || '').trim().toUpperCase();
  const oio = String(lit.oioRefNo || '').trim().toUpperCase();
  const demandId = String(lit.demandId || '').trim().toUpperCase();
  const referencedSet = new Set(
    [
      ref,
      oio,
      ...(Array.isArray(lit.referencedNoticeRefs) ? lit.referencedNoticeRefs : []),
    ]
      .map((x) => String(x || '').trim().toUpperCase())
      .filter(Boolean)
  );

  const scoreCandidate = (rec, poolPreferredCat) => {
    let score = 0;
    const recCat = rec.category || 'Notice';
    const recRef = String(rec.referenceNo || '').trim().toUpperCase();
    const recArn = String(rec.arn || '').trim().toUpperCase();
    const recFiling = String(rec.filingNo || '').trim().toUpperCase();
    const recReply = String(rec.replyReferenceNo || '').trim().toUpperCase();
    const recOio = String(rec.oioRefNo || '').trim().toUpperCase();
    const recPrev = String(rec.previousNoticeRef || '').trim().toUpperCase();
    const recDemand = String(rec.demandId || '').trim().toUpperCase();

    if (filingNo && (recFiling === filingNo || recRef === filingNo)) score += 130;
    if (ref && (recRef === ref || recOio === ref || recPrev === ref)) score += 120;
    if (oio && (recRef === oio || recOio === oio)) score += 110;
    if (demandId && recDemand === demandId) score += 110;
    if (arn && (recArn === arn || recReply === arn || recRef === arn)) score += 105;
    if (recRef && referencedSet.has(recRef)) score += 85;
    if (recOio && referencedSet.has(recOio)) score += 80;

    if (client && rec.clientId === client.id) {
      score += 35;
      if (recCat === poolPreferredCat) score += 20;
      if (lit.section && rec.section && String(lit.section).toLowerCase() === String(rec.section).toLowerCase()) {
        score += 18;
      }
      if (lit.taxPeriod && rec.taxPeriod && lit.taxPeriod === rec.taxPeriod) {
        score += 18;
      }
      if (stage === 'HEARING_NOTICE' || stage === 'APPEAL_ADMITTED' || stage === 'ORDER_PASSED') {
        if (rec.status === 'Filed') score += 18;
        else if (rec.status === 'Pending') score += 10;
      } else if (rec.status === 'Pending' || rec.status === 'Filed') {
        score += 14;
      }
    } else if (score < 100) {
      score = 0;
    }

    return score;
  };

  let matched = null;
  let sourceNoticeForAppeal = null;

  if (desiredCategory === 'Appeal') {
    let bestAppeal = null;
    for (const rec of list.filter((r) => (r.category || 'Notice') === 'Appeal')) {
      const s = scoreCandidate(rec, 'Appeal');
      if (s >= 60 && (!bestAppeal || s > bestAppeal.score)) {
        bestAppeal = { rec, score: s };
      }
    }
    matched = bestAppeal?.rec || null;

    if (!matched) {
      let bestNotice = null;
      for (const rec of list.filter((r) => (r.category || 'Notice') === 'Notice')) {
        const s = scoreCandidate(rec, 'Notice');
        if (s >= 65 && (!bestNotice || s > bestNotice.score)) {
          bestNotice = { rec, score: s };
        }
      }
      sourceNoticeForAppeal = bestNotice?.rec || null;
    }
  } else {
    let bestNotice = null;
    for (const rec of list) {
      const recCat = rec.category || 'Notice';
      if (desiredCategory === 'Notice' && recCat === 'Appeal') continue;
      const s = scoreCandidate(rec, desiredCategory);
      if (s >= 55 && (!bestNotice || s > bestNotice.score)) {
        bestNotice = { rec, score: s };
      }
    }
    matched = bestNotice?.rec || null;
  }

  const targetCategory = matched?.category || desiredCategory;
  const hearingIso = lit.hearingDate || (stage === 'HEARING_NOTICE' ? parsed?.eventDate || '' : '');

  if (stage === 'ORDER_PASSED' || parsed?.emailType === 'ORDER_PASSED') {
    const isDrop = lit.suggestedStatus === 'Drop';
    const targetStatus = isDrop ? 'Drop' : 'Demand';
    const portalStatus = isDrop
      ? targetCategory === 'Appeal'
        ? 'Appeal Allowed (Drop)'
        : lit.formType === 'ASMT-12'
          ? 'ASMT-12 Proceedings Dropped'
          : 'Proceedings Dropped'
      : targetCategory === 'Appeal'
        ? 'Order-in-Appeal (Demand)'
        : 'Order Creating Demand';
    return {
      stage: 'ORDER_PASSED',
      desiredCategory,
      targetCategory,
      targetStatus,
      action: matched ? (isDrop ? 'SHIFT_TO_DROP_ORDER' : 'SHIFT_TO_DEMAND_ORDER') : 'CREATE_ORDER',
      badgeText: isDrop ? 'Shift → Dropped / Relief' : 'Shift → Demand Order',
      targetDescription: matched
        ? `Match found (${matched.category} #${matched.referenceNo || matched.arn || 'Case'} • ${matched.status}). Move to ${isDrop ? 'Closed / Dropped' : 'Confirmed Demand'} & delete old Notice PDF.`
        : `No open ${targetCategory} found. Add directly to ${targetCategory} → ${isDrop ? 'Closed / Relieved' : 'Confirmed Demand'}.`,
      portalStatus,
      matchedRecord: matched,
      sourceNoticeForAppeal,
    };
  }

  if (stage === 'APPEAL_ADMITTED') {
    const keepStatus = matched?.status === 'Demand' || matched?.status === 'Drop' ? matched.status : 'Filed';
    return {
      stage: 'APPEAL_ADMITTED',
      desiredCategory: 'Appeal',
      targetCategory: matched?.category || 'Appeal',
      targetStatus: keepStatus,
      action: matched ? 'UPDATE_APPEAL_ADMITTED' : 'CREATE_APPEAL',
      badgeText: matched ? 'Appeal Admitted (APL-02)' : 'Add Admitted Appeal (APL-02)',
      targetDescription: matched
        ? `Matched Appeal (${matched.filingNo || matched.arn || matched.referenceNo}). Update APL-02 Admission & Filing No.`
        : `Create Appeal in GST Appeals → Filed with APL-02 Admission & Filing No.`,
      portalStatus: 'Appeal Admitted (APL-02)',
      matchedRecord: matched,
      sourceNoticeForAppeal,
    };
  }

  if (stage === 'APPEAL_FILED' || (parsed?.emailType === 'REPLY_FILED' && desiredCategory === 'Appeal')) {
    const keepStatus = matched?.status === 'Demand' || matched?.status === 'Drop' ? matched.status : 'Filed';
    return {
      stage: 'APPEAL_FILED',
      desiredCategory: 'Appeal',
      targetCategory: matched?.category || 'Appeal',
      targetStatus: keepStatus,
      action: matched ? 'SHIFT_TO_FILED' : 'CREATE_APPEAL',
      badgeText: matched ? 'Update Appeal Filed' : 'Add Appeal (Filed)',
      targetDescription: matched
        ? `Matched Appeal (#${matched.referenceNo || matched.arn}). Mark Filed with ARN & Filing Date.`
        : sourceNoticeForAppeal
          ? `Linked to Demand Order #${sourceNoticeForAppeal.referenceNo}. Add Appeal in GST Appeals → Filed.`
          : `Add new Appeal directly in GST Appeals → Filed.`,
      portalStatus: 'Appeal Filed (APL-01)',
      matchedRecord: matched,
      sourceNoticeForAppeal,
    };
  }

  if (stage === 'REPLY_FILED' || parsed?.emailType === 'REPLY_FILED') {
    const keepStatus = matched?.status === 'Demand' || matched?.status === 'Drop' ? matched.status : 'Filed';
    return {
      stage: 'REPLY_FILED',
      desiredCategory,
      targetCategory,
      targetStatus: keepStatus,
      action: matched ? 'SHIFT_TO_FILED' : 'CREATE_NOTICE',
      badgeText: matched ? 'Shift → Reply Filed' : 'Add Reply Filed Notice',
      targetDescription: matched
        ? `Match found (${matched.category} #${matched.referenceNo || 'Pending'}). Update Reply Filed with ARN & Date.`
        : `No pending notice matched. Add directly in GST Notices → Filed.`,
      portalStatus: 'Reply Filed',
      matchedRecord: matched,
      sourceNoticeForAppeal,
    };
  }

  if (stage === 'HEARING_NOTICE') {
    const keepStatus = matched?.status || (desiredCategory === 'Appeal' ? 'Filed' : 'Pending');
    const portalStatus = `${desiredCategory === 'Appeal' ? 'Appeal PH Fixed' : 'Personal Hearing'}${hearingIso ? ` (${hearingIso})` : ''}`;
    return {
      stage: 'HEARING_NOTICE',
      desiredCategory,
      targetCategory,
      targetStatus: keepStatus,
      action: matched ? 'UPDATE_HEARING_DATE' : desiredCategory === 'Appeal' ? 'CREATE_APPEAL' : 'CREATE_NOTICE',
      badgeText: hearingIso ? `Hearing Date: ${hearingIso}` : 'Personal Hearing Notice',
      targetDescription: matched
        ? `Update ${matched.category} #${matched.referenceNo || matched.arn} with Personal Hearing Date${hearingIso ? ` (${hearingIso})` : ''}.`
        : `Add ${desiredCategory} with scheduled Personal Hearing Date${hearingIso ? ` (${hearingIso})` : ''}.`,
      portalStatus,
      matchedRecord: matched,
      sourceNoticeForAppeal,
    };
  }

  if (matched) {
    return {
      stage: 'NEW_NOTICE',
      desiredCategory,
      targetCategory: matched.category || desiredCategory,
      targetStatus: matched.status || 'Pending',
      action: 'ALREADY_EXISTS',
      badgeText: `Already Tracked (${matched.status})`,
      targetDescription: `Same reference/period already exists under ${matched.category} (${matched.status}). Update with latest mail/PDF if needed.`,
      portalStatus: matched.portalStatus || (lit.formType ? `${lit.formType} Issued` : 'Notice Issued'),
      matchedRecord: matched,
      sourceNoticeForAppeal,
    };
  }

  return {
    stage: 'NEW_NOTICE',
    desiredCategory,
    targetCategory: desiredCategory,
    targetStatus: 'Pending',
    action: desiredCategory === 'Appeal' ? 'CREATE_APPEAL' : 'CREATE_NOTICE',
    badgeText: desiredCategory === 'Appeal' ? 'New Pending Appeal' : 'New Pending Notice',
    targetDescription: `Add new ${lit.formType || 'Notice'} under ${desiredCategory === 'Appeal' ? 'GST Appeals → Pending' : 'GST Notices → Pending Reply'}.`,
    portalStatus: lit.formType ? `${lit.formType} Issued` : 'Notice Issued',
    matchedRecord: null,
    sourceNoticeForAppeal,
  };
}

/**
 * Merges a new portalDocument entry cleanly without creating duplicate attachments/entries.
 */
export function mergeLitigationPortalDocEntry(existingDocs = [], newDoc = null) {
  const arr = Array.isArray(existingDocs) ? [...existingDocs] : [];
  if (!newDoc || (!newDoc.title && !newDoc.fileName && !newDoc.refNo)) return arr;
  const sig = (d) =>
    `${d?.tab || ''}|${String(d?.refNo || '').toUpperCase()}|${String(d?.date || '')}|${String(d?.fileName || '').toLowerCase()}|${String(d?.title || '').toLowerCase()}`;
  const targetSig = sig(newDoc);
  const idx = arr.findIndex((d) => sig(d) === targetSig);
  if (idx >= 0) {
    arr[idx] = {
      ...arr[idx],
      ...newDoc,
      dataUrl: newDoc.dataUrl || arr[idx].dataUrl,
      driveId: newDoc.driveId || arr[idx].driveId,
      driveUrl: newDoc.driveUrl || arr[idx].driveUrl,
    };
  } else {
    arr.push(newDoc);
  }
  return arr;
}

/**
 * Builds the merged LitigationRecord payload from a Gmail message + sync plan + optional PDF/Drive archive metadata.
 */
export function buildLitigationEmailMergedRecord({
  plan,
  parsed,
  litData = null,
  mail,
  client,
  activeDocData = '',
  activeDocName = '',
  cloudPatch = {},
}) {
  const lit = litData || parsed?.litigationData || {};
  const matchedRec = plan?.matchedRecord || null;
  const baseRecord = matchedRec ? { ...matchedRec } : {};
  const srcNotice = plan?.sourceNoticeForAppeal || null;
  const targetCategory = plan?.targetCategory || 'Notice';
  const targetStatus = plan?.targetStatus || 'Pending';
  const stage = plan?.stage || parsed?.litigationStage || '';
  const defaultDate = parsed?.eventDate || new Date().toISOString().split('T')[0];

  const isOrderStage = stage === 'ORDER_PASSED' || targetStatus === 'Demand' || targetStatus === 'Drop' || lit.docKind === 'Order';
  const docType = isOrderStage ? 'Order' : 'Notice';

  const existingOrderIso = normalizeGstDateToISO(baseRecord.orderDate || '');
  const incomingOrderIso = isOrderStage ? (lit.orderDate || defaultDate) : lit.orderDate || '';
  const finalOrderDate = existingOrderIso && incomingOrderIso ? (incomingOrderIso > existingOrderIso ? incomingOrderIso : existingOrderIso) : incomingOrderIso || existingOrderIso || undefined;

  const existingHearingIso = normalizeGstDateToISO(baseRecord.hearingDate || '');
  const incomingHearingIso = lit.hearingDate || (stage === 'HEARING_NOTICE' ? defaultDate : '');
  const finalHearingDate =
    existingHearingIso && incomingHearingIso
      ? (incomingHearingIso > existingHearingIso ? incomingHearingIso : existingHearingIso)
      : incomingHearingIso || existingHearingIso || undefined;

  const calcDueDate = (() => {
    if (lit.dueDate) return lit.dueDate;
    const base = lit.issuedDate || defaultDate;
    const d = new Date(base);
    if (isNaN(d.getTime())) return base;
    d.setDate(d.getDate() + (targetCategory === 'Appeal' ? 90 : 30));
    return d.toISOString().split('T')[0];
  })();

  const hadPriorNoticeDoc = Boolean(
    baseRecord.activeDocType === 'Notice' &&
      (baseRecord.activeDocData || baseRecord.activeDocDriveId || baseRecord.activeDocName)
  );

  // When an Order arrives with its own ref (e.g. ZD_ORDER), keep Notice Ref intact and populate oioRefNo cleanly
  const distinctOrderZdRef =
    isOrderStage && baseRecord.referenceNo && Array.isArray(lit.referencedNoticeRefs)
      ? lit.referencedNoticeRefs.find(
          (tok) => /^ZD\d{2}[0-9A-Z]{6,}$/i.test(tok) && tok.toUpperCase() !== String(baseRecord.referenceNo).toUpperCase()
        )
      : '';
  const resolvedOioRef =
    lit.oioRefNo ||
    (isOrderStage && baseRecord.referenceNo && lit.referenceNo && lit.referenceNo !== baseRecord.referenceNo
      ? lit.referenceNo
      : distinctOrderZdRef || baseRecord.oioRefNo) ||
    srcNotice?.oioRefNo ||
    srcNotice?.referenceNo ||
    undefined;

  const docTab =
    docType === 'Order'
      ? 'Order'
      : stage === 'HEARING_NOTICE'
        ? 'Hearing'
        : stage === 'APPEAL_ADMITTED' || stage === 'APPEAL_FILED' || targetCategory === 'Appeal'
          ? 'Appeal'
          : stage === 'REPLY_FILED'
            ? 'Reply'
            : 'Notice';

  const portalDoc = {
    tab: docTab,
    title: cleanLine(mail?.subject || `${docTab} Update`),
    refNo: lit.filingNo || lit.referenceNo || lit.arn || parsed?.arn || '',
    date: finalHearingDate || (isOrderStage ? finalOrderDate : '') || lit.filedDate || defaultDate,
    fileName: activeDocName || '',
    ...(activeDocData ? { dataUrl: activeDocData } : {}),
    ...(cloudPatch.activeDocDriveId ? { driveId: cloudPatch.activeDocDriveId } : {}),
    ...(cloudPatch.activeDocDriveUrl ? { driveUrl: cloudPatch.activeDocDriveUrl } : {}),
    textSummary: cleanLine(mail?.snippet || ''),
  };

  const mergedPortalDocs = mergeLitigationPortalDocEntry(baseRecord.portalDocuments, portalDoc);
  const remarkTag = `[Gmail Auto-Sync • ${stage || docTab}] ${mail?.subject || ''}`.trim();
  const nextRemarks = baseRecord.remarks
    ? baseRecord.remarks.includes(remarkTag)
      ? baseRecord.remarks
      : `${baseRecord.remarks}\n${remarkTag}`
    : remarkTag;

  const isFiledStage = targetStatus === 'Filed' || stage === 'REPLY_FILED' || stage === 'APPEAL_FILED' || stage === 'APPEAL_ADMITTED';
  const merged = {
    ...baseRecord,
    clientId: client.id,
    clientName: client.tradeName || client.legalName,
    category: targetCategory,
    status: targetStatus,
    formType: lit.formType || baseRecord.formType,
    referenceNo:
      baseRecord.referenceNo ||
      lit.referenceNo ||
      lit.filingNo ||
      lit.arn ||
      parsed?.arn ||
      srcNotice?.referenceNo ||
      lit.oioRefNo ||
      `MAIL-${String(mail?.id || Date.now()).slice(-8)}`,
    arn: lit.arn || parsed?.arn || baseRecord.arn,
    din: lit.din || baseRecord.din,
    filingNo: lit.filingNo || baseRecord.filingNo,
    demandId: lit.demandId || baseRecord.demandId || srcNotice?.demandId,
    oioRefNo: resolvedOioRef,
    oioDate: lit.oioDate || baseRecord.oioDate || srcNotice?.orderDate,
    previousNoticeRef: baseRecord.previousNoticeRef || srcNotice?.referenceNo,
    previousNoticeSection: baseRecord.previousNoticeSection || srcNotice?.section,
    section: lit.section || baseRecord.section || (targetCategory === 'Appeal' ? '107' : '73'),
    taxPeriod: lit.taxPeriod || parsed?.fy || baseRecord.taxPeriod || srcNotice?.taxPeriod,
    issuingAuthority: lit.issuingAuthority || baseRecord.issuingAuthority,
    issuedDate: baseRecord.issuedDate || lit.issuedDate || defaultDate,
    dueDate: baseRecord.dueDate || calcDueDate,
    filedDate: isFiledStage
      ? baseRecord.filedDate || lit.filedDate || defaultDate
      : lit.filedDate || baseRecord.filedDate,
    replyReferenceNo: isFiledStage
      ? lit.arn || parsed?.arn || lit.filingNo || baseRecord.replyReferenceNo
      : baseRecord.replyReferenceNo,
    hearingDate: finalHearingDate,
    orderDate: finalOrderDate,
    taxAmount: lit.taxAmount !== undefined ? lit.taxAmount : (baseRecord.taxAmount ?? srcNotice?.taxAmount),
    interestAmount: lit.interestAmount !== undefined ? lit.interestAmount : (baseRecord.interestAmount ?? srcNotice?.interestAmount),
    penaltyAmount: lit.penaltyAmount !== undefined ? lit.penaltyAmount : (baseRecord.penaltyAmount ?? srcNotice?.penaltyAmount),
    totalDemandAmount:
      lit.totalDemandAmount !== undefined ? lit.totalDemandAmount : (baseRecord.totalDemandAmount ?? srcNotice?.totalDemandAmount),
    preDepositAmount: lit.preDepositAmount !== undefined ? lit.preDepositAmount : baseRecord.preDepositAmount,
    portalStatus: plan?.portalStatus || baseRecord.portalStatus,
    portalLastEventDate: finalHearingDate || finalOrderDate || lit.filedDate || defaultDate,
    portalDocuments: mergedPortalDocs,
    remarks: nextRemarks,
  };

  // Attach stage-specific PDF slots so LitigationDocumentModal shows Notice, Reply, and Order tabs directly
  if (activeDocData) {
    if (docType === 'Order') {
      merged.orderDocData = activeDocData;
      merged.orderDocName = activeDocName || `Order_${merged.referenceNo}.pdf`;
    } else if (stage === 'REPLY_FILED' || stage === 'APPEAL_FILED' || stage === 'APPEAL_ADMITTED') {
      merged.replyDocData = activeDocData;
      merged.replyDocName = activeDocName || `Reply_${merged.referenceNo}.pdf`;
    } else if (!merged.noticeDocData) {
      merged.noticeDocData = activeDocData;
      merged.noticeDocName = activeDocName || `Notice_${merged.referenceNo}.pdf`;
    }
  }

  if (activeDocData || cloudPatch.activeDocDriveUrl) {
    merged.activeDocType = docType;
    if (activeDocData) merged.activeDocData = activeDocData;
    merged.activeDocName = activeDocName || `${docType}_${merged.referenceNo || Date.now()}.pdf`;
    merged.activeDocDriveId = cloudPatch.activeDocDriveId || '';
    merged.activeDocDriveUrl = cloudPatch.activeDocDriveUrl || '';
    merged.activeDocGmailId = cloudPatch.activeDocGmailId || mail?.id || '';
    merged.activeDocGmailUrl = cloudPatch.activeDocGmailUrl || mail?.gmailUrl || '';
    merged.activeDocGmailAccount = cloudPatch.activeDocGmailAccount || '';
    merged.activeDocSavedAt = cloudPatch.activeDocSavedAt || new Date().toISOString();
    merged.noticeDocClearedForOrder = docType === 'Order' && hadPriorNoticeDoc;
  } else if (docType === 'Order' && hadPriorNoticeDoc) {
    merged.activeDocType = 'Order';
    merged.activeDocData = '';
    merged.activeDocName = '';
    merged.activeDocDriveId = '';
    merged.activeDocDriveUrl = '';
    merged.activeDocGmailId = mail?.id || '';
    merged.activeDocGmailUrl = mail?.gmailUrl || '';
    merged.noticeDocClearedForOrder = true;
  } else if (!merged.activeDocGmailUrl && mail?.gmailUrl) {
    merged.activeDocGmailId = mail?.id || '';
    merged.activeDocGmailUrl = mail.gmailUrl;
  }

  return merged;
}

/**
 * Builds Gmail search date filter so open sessions scan strictly from the last checked cursor (`after:epochSec`)
 * with a small overlap buffer, falling back to `newer_than:Xd` only on first run, email switch, or full scan.
 */
export function buildIncrementalGmailDateFilter(options = {}) {
  const cleanLookback = Math.max(1, Math.min(365, Number(options.lookbackDays) || 45));
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const overlapSeconds = Math.max(0, Math.min(3600, Number(options.overlapSeconds ?? 120)));
  const lastEmail = String(options.lastCheckedEmail || '').trim().toLowerCase();
  const activeEmail = String(options.activeEmail || '').trim().toLowerCase();
  const sameMailbox = !lastEmail || !activeEmail || lastEmail === activeEmail;
  const cursorMs = Number(options.lastCheckedAtMs || 0);
  const minSaneEpochMs = Date.UTC(2020, 0, 1);

  if (!options.forceFullLookback && sameMailbox && Number.isFinite(cursorMs) && cursorMs > minSaneEpochMs) {
    const rawStartMs = Math.max(minSaneEpochMs, Math.min(nowMs, cursorMs) - overlapSeconds * 1000);
    const afterSeconds = Math.max(0, Math.floor(rawStartMs / 1000));
    return {
      mode: 'incremental',
      dateExpr: `after:${afterSeconds}`,
      afterSeconds,
      checkedFromMs: rawStartMs,
    };
  }

  return {
    mode: 'full',
    dateExpr: `newer_than:${cleanLookback}d`,
    afterSeconds: 0,
    checkedFromMs: nowMs - cleanLookback * 86400 * 1000,
  };
}

/**
 * Determines whether the in-app Gmail watcher should execute a scan right now.
 * Runs immediately on app open (catch-up since lastCheckedAtMs) and every 10 minutes ONLY while app is open,
 * visible, and user-active — never pinging when hidden, idle, or closed.
 */
export function shouldRunAppOpenMailWatch(options = {}) {
  if (options.autoWatchEnabled === false) return false;
  if (options.isVisible === false || options.isIdle === true) return false;

  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const intervalMs = Math.max(60_000, Number(options.intervalMs || 10 * 60 * 1000));
  const sessionMinGapMs = Math.max(5_000, Number(options.sessionMinGapMs ?? 60 * 1000));
  const lastCheckedMs = Number(options.lastCheckedAtMs || 0);

  if (!options.sessionCatchupDone) {
    if (!Number.isFinite(lastCheckedMs) || lastCheckedMs <= 0) return true;
    return nowMs - lastCheckedMs >= sessionMinGapMs;
  }

  if (!Number.isFinite(lastCheckedMs) || lastCheckedMs <= 0) return true;
  return nowMs - lastCheckedMs >= intervalMs;
}

/**
 * Checks whether a taxpayer's GST registration existed during a given Financial Year (e.g. "2024-25").
 * Only FYs where regDate <= fyEnd (YYYY-03-31) and (!cancelDate || cancelDate >= fyStart) are eligible.
 */
export function resolveFyTurnoverEligibility(regDate = '', cancelDate = '', fy = '') {
  const normFy = normalizeGstFinancialYear(fy);
  if (!normFy) return false;
  const startYear = parseInt(normFy.slice(0, 4), 10);
  if (!Number.isFinite(startYear)) return false;
  const fyStart = `${startYear}-04-01`;
  const fyEnd = `${startYear + 1}-03-31`;

  const normReg = regDate ? normalizeGstDateToISO(regDate) : '';
  const normCancel = cancelDate ? normalizeGstDateToISO(cancelDate) : '';
  if (normReg && normReg > fyEnd) return false;
  if (normCancel && normCancel < fyStart) return false;
  return true;
}

function parseTurnoverValueWithUnit(numStr = '', unitStr = '') {
  const cleaned = String(numStr || '').replace(/,/g, '').trim();
  if (!cleaned) return undefined;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return undefined;
  const u = String(unitStr || '').toLowerCase();
  if (/cr|crore/.test(u)) return Math.round(n * 10000000);
  if (/lakh|lac/.test(u)) return Math.round(n * 100000);
  if (/k\b|thousand/.test(u)) return Math.round(n * 1000);
  return Math.round(n);
}

function extractExactTurnoverAmountFromText(windowTxt = '') {
  const masked = String(windowTxt || '')
    .replace(
      /\b(?:above|more\s+than|greater\s+than|exceed(?:s|ing)?|up\s*to|upto|below|less\s+than|does\s+not\s+exceed|not\s+exceed|within)\s*(?:rs\.?|inr|₹)?\s*[\d,]+(?:\.\d+)?\s*(?:crores?|cr\.?|lakhs?|lacs?)/gi,
      ' '
    )
    .replace(
      /(?:rs\.?|inr|₹)?\s*[\d,]+(?:\.\d+)?\s*(?:crores?|cr\.?|lakhs?|lacs?)?\s*(?:to|[-–])\s*(?:rs\.?|inr|₹)?\s*[\d,]+(?:\.\d+)?\s*(?:crores?|cr\.?|lakhs?|lacs?)/gi,
      ' '
    );
  const amtMatch =
    masked.match(/(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)\s*(crores?|cr\.?|lakhs?|lacs?|k)?\b/i) ||
    masked.match(/\bturnover[^:\n]{0,35}[:\-]\s*([\d,]+(?:\.\d{1,2})?)\s*(crores?|cr\.?|lakhs?|lacs?)\b/i) ||
    masked.match(/\bturnover[^:\n]{0,35}[:\-]\s*(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?)\b/i);
  return amtMatch ? parseTurnoverValueWithUnit(amtMatch[1], amtMatch[2] || '') : undefined;
}

/**
 * Formats INR Annual Aggregate Turnover cleanly into compact Cr / Lakh / INR string.
 */
export function formatInrTurnoverCompact(amount, slab = '') {
  if (typeof amount === 'number' && Number.isFinite(amount) && amount > 0) {
    if (amount >= 10000000) return `₹${(amount / 10000000).toFixed(2)} Cr`;
    if (amount >= 100000) return `₹${(amount / 100000).toFixed(2)} L`;
    return `₹${Math.round(amount).toLocaleString('en-IN')}`;
  }
  const cleanSlab = String(slab || '').trim();
  return cleanSlab || '';
}

/**
 * GST Annual Return Turnover thresholds (INR):
 * - GSTR-9 mandatory > ₹2 Crore (20,000,000)
 * - GSTR-9C mandatory > ₹5 Crore (50,000,000)
 */
export const GST_GSTR9_TURNOVER_THRESHOLD = 20000000;
export const GST_GSTR9C_TURNOVER_THRESHOLD = 50000000;

/**
 * Shifts an Indian Financial Year string ("2024-25") by `deltaYears` (-1 => "2023-24").
 */
export function shiftIndianFy(fy = '', deltaYears = 0) {
  const normFy = normalizeGstFinancialYear(fy);
  if (!normFy) return '';
  const startYr = parseInt(normFy.slice(0, 4), 10);
  if (!Number.isFinite(startYr)) return '';
  const shifted = startYr + deltaYears;
  if (shifted < 2017) return '';
  return `${shifted}-${String(shifted + 1).slice(-2)}`;
}

/**
 * Evaluates GSTR-9 (> ₹2 Cr) & GSTR-9C (> ₹5 Cr) applicability from numeric INR turnover and/or portal slab text.
 */
export function evaluateFyTurnoverApplicability(amountOrEntry, slabArg = '') {
  const amount =
    typeof amountOrEntry === 'number'
      ? amountOrEntry
      : typeof amountOrEntry?.amount === 'number'
        ? amountOrEntry.amount
        : undefined;
  const explicitEx5 =
    typeof amountOrEntry === 'object' && amountOrEntry !== null && typeof amountOrEntry.exceeds5Cr === 'boolean'
      ? amountOrEntry.exceeds5Cr
      : undefined;
  const explicitEx2 =
    typeof amountOrEntry === 'object' && amountOrEntry !== null && typeof amountOrEntry.exceeds2Cr === 'boolean'
      ? amountOrEntry.exceeds2Cr
      : undefined;
  const slab = cleanLine(
    typeof amountOrEntry === 'object' && amountOrEntry !== null
      ? (amountOrEntry.slab || slabArg || '')
      : (slabArg || '')
  );

  let exceeds5Cr = explicitEx5;
  let exceeds2Cr = explicitEx2;

  if (typeof amount === 'number' && Number.isFinite(amount) && amount >= 0) {
    exceeds5Cr = amount > GST_GSTR9C_TURNOVER_THRESHOLD;
    exceeds2Cr = amount > GST_GSTR9_TURNOVER_THRESHOLD;
    return { exceeds2Cr, exceeds5Cr };
  }

  if (slab) {
    if (/\b(?:exceeds?|above|more\s+than|greater\s+than|>)\s*(?:rs\.?|inr|₹)?\s*5\s*(?:cr|crore)/i.test(slab)) {
      exceeds5Cr = true;
      exceeds2Cr = true;
    } else {
      if (/\b(?:up\s*to|upto|below|less\s+than|does\s+not\s+exceed|not\s+exceed|within|<=?)\s*(?:rs\.?|inr|₹)?\s*5\s*(?:cr|crore)|0\s*(?:to|-)\s*1\.5\s*(?:cr|crore)|1\.5\s*(?:cr\.?|crore)?\s*(?:to|-)\s*5\s*(?:cr|crore)|2\s*(?:cr\.?|crore)?\s*(?:to|-)\s*5\s*(?:cr|crore)/i.test(slab)) {
        if (exceeds5Cr === undefined) exceeds5Cr = false;
      }
      if (/\b(?:2\s*(?:cr\.?|crore)?\s*(?:to|-)\s*5\s*(?:cr|crore)|(?:exceeds?|above|more\s+than|greater\s+than|>)\s*(?:rs\.?|inr|₹)?\s*2\s*(?:cr|crore))/i.test(slab)) {
        exceeds2Cr = true;
        if (exceeds5Cr === undefined) exceeds5Cr = false;
      } else if (/\b(?:(?:up\s*to|upto|below|less\s+than|does\s+not\s+exceed|not\s+exceed|within|<=?)\s*(?:rs\.?|inr|₹)?\s*(?:1\.5|2)\s*(?:cr|crore)|0\s*(?:to|-)\s*(?:1\.5|2)\s*(?:cr|crore))/i.test(slab)) {
        exceeds2Cr = false;
        if (exceeds5Cr === undefined) exceeds5Cr = false;
      }
    }
  }

  if (exceeds5Cr === true) exceeds2Cr = true;

  return {
    ...(typeof exceeds2Cr === 'boolean' ? { exceeds2Cr } : {}),
    ...(typeof exceeds5Cr === 'boolean' ? { exceeds5Cr } : {}),
  };
}

/**
 * Extracts FY-wise Annual Aggregate Turnover (AATO) & ₹2 Cr / ₹5 Cr threshold hints from
 * GST Portal Dashboard / Returns / Opt-in text & structured AATO records, strictly gated
 * by registration dates when regDate is provided.
 */
export function parseGstTurnoverFromPortalText(rawText = '', options = {}) {
  const text = String(rawText || '').replace(/\u00a0/g, ' ');
  const lines = text.split(/\r?\n/).map(l => cleanLine(l)).filter(Boolean);
  const regDate = options.regDate || '';
  const cancelDate = options.cancelDate || '';
  const targetFy = normalizeGstFinancialYear(options.targetFy || '');
  const nowDt = new Date();
  const curFyStart = nowDt.getMonth() >= 3 ? nowDt.getFullYear() : nowDt.getFullYear() - 1;
  const defaultPrevFy = `${curFyStart - 1}-${String(curFyStart).slice(-2)}`;
  const defaultCurFy = `${curFyStart}-${String(curFyStart + 1).slice(-2)}`;

  const fyTurnovers = {};
  let fallbackSlab = '';

  const upsertEntry = (fyRaw, patch) => {
    const fy = normalizeGstFinancialYear(fyRaw);
    if (!fy) return;
    if (!resolveFyTurnoverEligibility(regDate, cancelDate, fy)) return;
    const prev = fyTurnovers[fy] || { fy };
    const nextAmt =
      typeof patch.amount === 'number' && Number.isFinite(patch.amount) && patch.amount >= 0
        ? patch.amount
        : prev.amount;

    const candidateEx = evaluateFyTurnoverApplicability(
      {
        amount: nextAmt,
        slab: patch.slab || prev.slab || '',
        exceeds5Cr: typeof patch.exceeds5Cr === 'boolean' ? patch.exceeds5Cr : prev.exceeds5Cr,
        exceeds2Cr: typeof patch.exceeds2Cr === 'boolean' ? patch.exceeds2Cr : prev.exceeds2Cr,
      }
    );

    const nextSlab =
      (patch.slab && (!prev.slab || typeof patch.amount === 'number' || !prev.isFallback))
        ? patch.slab
        : prev.slab ||
          (typeof nextAmt === 'number'
            ? formatInrTurnoverCompact(nextAmt)
            : candidateEx.exceeds5Cr === true
              ? 'Above ₹5 Cr'
              : candidateEx.exceeds2Cr === true && candidateEx.exceeds5Cr === false
                ? '₹2 Cr to ₹5 Cr'
                : candidateEx.exceeds5Cr === false
                  ? 'Up to ₹5 Cr'
                  : '');

    fyTurnovers[fy] = {
      fy,
      ...(typeof nextAmt === 'number' ? { amount: nextAmt } : {}),
      ...(nextSlab ? { slab: nextSlab } : {}),
      ...(typeof candidateEx.exceeds2Cr === 'boolean' ? { exceeds2Cr: candidateEx.exceeds2Cr } : {}),
      ...(typeof candidateEx.exceeds5Cr === 'boolean' ? { exceeds5Cr: candidateEx.exceeds5Cr } : {}),
      source: patch.source && !patch.isFallback ? patch.source : (prev.source || patch.source || 'GST Portal'),
      fetchedAt: patch.fetchedAt || prev.fetchedAt || new Date().toISOString(),
    };
  };

  const fallbackSlabRecords = [];

  if (Array.isArray(options.aatoRecords)) {
    for (const rec of options.aatoRecords) {
      if (!rec || typeof rec !== 'object') continue;
      if (rec.isFallbackProfileSlab) {
        fallbackSlabRecords.push(rec);
        continue;
      }
      const fy = rec.fy || rec.finYr || rec.year || targetFy || defaultPrevFy;
      const amtNum =
        typeof rec.amount === 'number'
          ? rec.amount
          : parseTurnoverValueWithUnit(String(rec.aato ?? rec.turnover ?? rec.amt ?? ''), String(rec.unit || ''));
      const slabStr = cleanLine(rec.slab || rec.aggreTurnOver || rec.turnoverText || '');
      const evalEx = evaluateFyTurnoverApplicability(
        {
          amount: amtNum,
          slab: slabStr,
          exceeds5Cr: typeof rec.exceeds5Cr === 'boolean' ? rec.exceeds5Cr : undefined,
          exceeds2Cr: typeof rec.exceeds2Cr === 'boolean' ? rec.exceeds2Cr : undefined,
        }
      );
      if (typeof amtNum === 'number' || slabStr || typeof evalEx.exceeds5Cr === 'boolean' || typeof evalEx.exceeds2Cr === 'boolean') {
        upsertEntry(fy, {
          amount: amtNum,
          slab: slabStr,
          exceeds2Cr: evalEx.exceeds2Cr,
          exceeds5Cr: evalEx.exceeds5Cr,
          source: rec.source || 'GST Portal AATO',
        });
      }
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const optTagMatch = rawLine.match(/^\[OPTIN_FY:(20\d{2}-\d{2})\]\s*(.*)$/i);
    const optInContextFy = optTagMatch ? normalizeGstFinancialYear(optTagMatch[1]) : '';
    const lineBody = optTagMatch ? optTagMatch[2] : rawLine;
    const nextRaw = lines[i + 1] || '';
    const nextOptRemoved = nextRaw.replace(/^\[OPTIN_FY:20\d{2}-\d{2}\]\s*/i, '');
    const windowTxt = [lineBody, nextOptRemoved].join(' ').trim();
    if (!/\b(?:turnover|aato|aggregate\s+annual|slab|9c|5\s*cr|2\s*cr)\b/i.test(windowTxt)) continue;

    const fyMatch = windowTxt.match(/\b((?:20\d{2})\s*[-–/]\s*(?:20\d{2}|\d{2}))\b/);
    let inferredFy = '';
    if (fyMatch) {
      inferredFy = normalizeGstFinancialYear(fyMatch[1]);
    } else if (/\b(?:previous|preceding|last)\s+(?:financial\s+)?year\b|\bpreceding\s+fy\b/i.test(windowTxt)) {
      inferredFy = optInContextFy ? shiftIndianFy(optInContextFy, -1) : defaultPrevFy;
    } else if (/\bcurrent\s+(?:financial\s+)?year\b/i.test(windowTxt)) {
      inferredFy = optInContextFy || defaultCurFy;
    } else if (optInContextFy) {
      inferredFy = shiftIndianFy(optInContextFy, -1) || optInContextFy;
    } else {
      inferredFy = targetFy;
    }

    const parsedAmt = extractExactTurnoverAmountFromText(windowTxt);

    const slabTxt =
      windowTxt.match(/\b(?:Slab\s*:\s*[^|;\n]{4,45}|(?:Up\s*to|Above|More\s+than|Exceeds?)\s*(?:Rs\.?|₹)?\s*[\d.]+\s*Cr[^|;\n]{0,20})/i)?.[0] ||
      '';
    if (slabTxt && !fallbackSlab) fallbackSlab = cleanLine(slabTxt);

    const evalEx = evaluateFyTurnoverApplicability(parsedAmt, `${slabTxt} ${windowTxt}`);

    if (inferredFy && (typeof parsedAmt === 'number' || slabTxt || typeof evalEx.exceeds5Cr === 'boolean' || typeof evalEx.exceeds2Cr === 'boolean')) {
      upsertEntry(inferredFy, {
        amount: parsedAmt,
        slab: cleanLine(slabTxt) || (typeof parsedAmt === 'number' ? formatInrTurnoverCompact(parsedAmt) : ''),
        exceeds2Cr: evalEx.exceeds2Cr,
        exceeds5Cr: evalEx.exceeds5Cr,
        source: optInContextFy ? 'GST Opt-In' : 'GST Portal',
      });
    }
  }

  for (const fbRec of fallbackSlabRecords) {
    const slabStr = cleanLine(fbRec.slab || fbRec.aggreTurnOver || fbRec.turnoverText || '');
    if (!slabStr) continue;
    if (!fallbackSlab) fallbackSlab = slabStr;
    const applyFy = targetFy && (targetFy === defaultPrevFy || targetFy === defaultCurFy)
      ? targetFy
      : (!targetFy ? defaultPrevFy : '');
    if (applyFy && !fyTurnovers[applyFy]) {
      const evalEx = evaluateFyTurnoverApplicability(undefined, slabStr);
      upsertEntry(applyFy, {
        slab: slabStr,
        exceeds2Cr: evalEx.exceeds2Cr,
        exceeds5Cr: evalEx.exceeds5Cr,
        source: 'GST Profile Slab',
        isFallback: true,
      });
    }
  }

  const orderedFys = Object.keys(fyTurnovers).sort();
  const preferredFy =
    (targetFy && fyTurnovers[targetFy]) ? fyTurnovers[targetFy] : fyTurnovers[orderedFys[orderedFys.length - 1]];

  return {
    fyTurnovers,
    annualTurnover: preferredFy?.amount,
    turnoverSlab: preferredFy?.slab || fallbackSlab || '',
  };
}

export function makeGstr9FyConfigKey(fy = '', clientId = '') {
  return `${normalizeGstFinancialYear(fy) || fy}::${clientId}`;
}

export function getDefaultPreviousIndianFy(nowDate = new Date()) {
  const m = nowDate.getMonth();
  const y = nowDate.getFullYear();
  const startYr = m >= 3 ? y - 1 : y - 2;
  return `${startYr}-${String(startYr + 1).slice(-2)}`;
}

export function getClientEligibleTurnoverFys(client, nowDate = new Date()) {
  const m = nowDate.getMonth();
  const y = nowDate.getFullYear();
  const latestStart = m >= 3 ? y : y - 1;
  const regDate = client?.gstProfile?.regDate || client?.regDate || '';
  const cancelDate = client?.gstProfile?.cancelDate || client?.cancelDate || '';
  const all = [];
  for (let yr = latestStart; yr >= 2017; yr--) {
    const fy = `${yr}-${String(yr + 1).slice(-2)}`;
    if (resolveFyTurnoverEligibility(regDate, cancelDate, fy)) {
      all.push(fy);
    }
  }
  return all;
}

export function isClientCompositionOnlyInFy(client, fy = '') {
  const normFy = normalizeGstFinancialYear(fy);
  const history = client?.gstProfile?.filingHistory || client?.filingHistory || [];
  if (normFy && Array.isArray(history) && history.length > 0) {
    const startYear = parseInt(normFy.slice(0, 4), 10);
    const fyStart = `${startYear}-04-01`;
    const fyEnd = `${startYear + 1}-03-31`;
    const overlapping = history.filter((h) => {
      if (!h) return false;
      const s = normalizeGstDateToISO(h.startDate || '');
      const e = normalizeGstDateToISO(h.endDate || '');
      if (!s) return false;
      return s <= fyEnd && (!e || e >= fyStart);
    });
    if (overlapping.length > 0) {
      return overlapping.every((h) => h.regType === 'Composition');
    }
  }
  return client?.gstProfile?.regType === 'Composition';
}

/**
 * Computes deterministic GSTR-9 watchlist auto-enrollment (> ₹2 Cr) & GSTR-9C (> ₹5 Cr) config updates
 * for a client's eligible FY turnovers.
 */
export function computeGstr9EnrollmentPlan(
  client,
  existingWatchlist = {},
  existingConfig = {},
  options = {}
) {
  const autoAddedFys = [];
  const updatedFys = [];
  const watchlistPatch = {};
  const configPatch = {};

  if (!client?.id || !client?.gstProfile) {
    return { autoAddedFys, updatedFys, watchlistPatch, configPatch };
  }
  if (client.status && client.status !== 'Active' && client.status !== 'Active Filing') {
    return { autoAddedFys, updatedFys, watchlistPatch, configPatch };
  }
  const fyTurnovers = client.gstProfile.fyTurnovers;
  if (!fyTurnovers || typeof fyTurnovers !== 'object') {
    return { autoAddedFys, updatedFys, watchlistPatch, configPatch };
  }

  const regDate = client.gstProfile.regDate || client.regDate || '';
  const cancelDate = client.gstProfile.cancelDate || client.cancelDate || '';
  const gstStatus = client.gstProfile.gstStatus || '';
  if ((gstStatus === 'Closed' || gstStatus === 'Cancelled') && !cancelDate) {
    return { autoAddedFys, updatedFys, watchlistPatch, configPatch };
  }

  const targetFysFilter = Array.isArray(options.targetFys) && options.targetFys.length > 0
    ? new Set(options.targetFys.map((f) => normalizeGstFinancialYear(f)).filter(Boolean))
    : null;
  const respectManualRemoval = options.respectManualRemoval !== false;

  for (const [rawFy, tv] of Object.entries(fyTurnovers)) {
    if (!tv || typeof tv !== 'object') continue;
    const fy = normalizeGstFinancialYear(tv.fy || rawFy);
    if (!fy) continue;
    if (targetFysFilter && !targetFysFilter.has(fy)) continue;
    if (!resolveFyTurnoverEligibility(regDate, cancelDate, fy)) continue;
    if (isClientCompositionOnlyInFy(client, fy)) continue;

    const { exceeds2Cr, exceeds5Cr } = evaluateFyTurnoverApplicability(tv);
    const fyKey = makeGstr9FyConfigKey(fy, client.id);
    const prevFyEntry = existingConfig[fyKey];
    const prevFallbackEntry = existingConfig[client.id];
    const prevBase = prevFyEntry || prevFallbackEntry || { gstr9cApplicable: true };

    const curWatch = Array.isArray(existingWatchlist[fy]) ? existingWatchlist[fy] : [];
    const alreadyInWatchlist = curWatch.includes(client.id);
    const manuallyExcluded = respectManualRemoval && prevFyEntry?.excludedFromAutoAdd === true;
    const shouldAutoAdd = exceeds2Cr === true && !alreadyInWatchlist && !manuallyExcluded;

    if (shouldAutoAdd) {
      autoAddedFys.push(fy);
      watchlistPatch[fy] = [...curWatch, client.id];
    }

    const shouldUpdateConfig =
      shouldAutoAdd ||
      alreadyInWatchlist ||
      Boolean(prevFyEntry) ||
      Boolean(options.updateAllEligibleConfig);

    if (!shouldUpdateConfig) continue;

    const nextTurnover =
      typeof tv.amount === 'number' && Number.isFinite(tv.amount) && tv.amount >= 0
        ? tv.amount
        : prevBase.turnover;
    const nextSlab =
      tv.slab ||
      prevBase.turnoverSlab ||
      (typeof nextTurnover === 'number' ? formatInrTurnoverCompact(nextTurnover) : '');
    const next9C = typeof exceeds5Cr === 'boolean' ? exceeds5Cr : prevBase.gstr9cApplicable;
    const next9 = typeof exceeds2Cr === 'boolean' ? exceeds2Cr : prevBase.gstr9Applicable;

    const nextEntry = {
      ...prevBase,
      ...(typeof nextTurnover === 'number' ? { turnover: nextTurnover } : {}),
      ...(nextSlab ? { turnoverSlab: nextSlab } : {}),
      ...(tv.source ? { turnoverSource: tv.source } : {}),
      ...(tv.fetchedAt ? { turnoverUpdatedAt: tv.fetchedAt } : {}),
      gstr9cApplicable: next9C,
      ...(typeof next9 === 'boolean' ? { gstr9Applicable: next9 } : {}),
      ...(shouldAutoAdd ? { excludedFromAutoAdd: false } : {}),
    };

    const changed =
      !prevFyEntry ||
      prevFyEntry.turnover !== nextEntry.turnover ||
      prevFyEntry.turnoverSlab !== nextEntry.turnoverSlab ||
      prevFyEntry.gstr9cApplicable !== nextEntry.gstr9cApplicable ||
      prevFyEntry.gstr9Applicable !== nextEntry.gstr9Applicable ||
      prevFyEntry.excludedFromAutoAdd !== nextEntry.excludedFromAutoAdd;

    if (changed) {
      configPatch[fyKey] = nextEntry;
      updatedFys.push(fy);
    }
  }

  return { autoAddedFys, updatedFys, watchlistPatch, configPatch };
}







