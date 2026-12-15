import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import puppeteer from 'puppeteer';
import {
  buildHistoryFromReturnRecords,
  formatGstAddressObject,
  mergeContiguousHistory,
  normalizeGstDateToISO,
  parseGstJurisdiction,
  parsePortalProfileText,
  parseReg06Text,
} from '../../../shared/gstPortalParser.js';
import {
  extractPdfTextWithLayout,
  mapReturnFilingDetails,
} from './gst.controller.js';

const SESSION_TTL_MS = 10 * 60 * 1000;
const DESKTOP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const loginSessions = new Map();

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function cleanText(val) {
  return String(val ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeMobile(val) {
  const digits = String(val || '').replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return '';
}

function normalizeEmail(val) {
  const s = cleanText(val).toLowerCase();
  if (!s || /@gst\.gov\.in$/i.test(s)) return '';
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(s) ? s : '';
}

function normalizePan(val) {
  const s = cleanText(val).toUpperCase();
  return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(s) ? s : '';
}

function formatGstinAddressObj(pradr) {
  return formatGstAddressObject(pradr);
}

function mapConstitutionFromPortal(raw) {
  const s = cleanText(raw).toLowerCase();
  if (!s) return undefined;
  if (s.includes('propriet')) return 'Proprietorship';
  if (s.includes('llp') || s.includes('limited liability')) return 'LLP';
  if (s.includes('partner')) return 'Partnership';
  if (s.includes('private')) return 'Pvt Ltd';
  if (s.includes('public limited')) return 'Public Ltd';
  if (s.includes('huf') || s.includes('hindu undivided')) return 'HUF';
  if (s.includes('trust') || s.includes('society')) return 'Trust/Society';
  return undefined;
}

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

function inferBankName(ifsc, rawName = '') {
  const cleanName = cleanText(rawName);
  if (
    cleanName &&
    !/^\d+$/.test(cleanName) &&
    !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(cleanName) &&
    !/\bIFSC\s*:/i.test(cleanName)
  ) {
    return cleanName;
  }
  const code = cleanText(ifsc).slice(0, 4).toUpperCase();
  return IFSC_BANK_MAP[code] || cleanName;
}

function purgeExpiredLoginSessions() {
  const now = Date.now();
  for (const [id, session] of loginSessions.entries()) {
    if (now - session.updatedAt > SESSION_TTL_MS && session.status !== 'extracting') {
      cleanupSessionResources(session).catch(() => {});
      loginSessions.delete(id);
    }
  }
}

setInterval(purgeExpiredLoginSessions, 60 * 1000).unref();

async function cleanupSessionResources(session) {
  if (!session) return;
  session.page = null;
  if (session.browser) {
    const b = session.browser;
    session.browser = null;
    try {
      if (b.connected) await b.close();
    } catch {
      // Ignore already closed browser
    }
  }
  if (session.downloadDir) {
    const dir = session.downloadDir;
    session.downloadDir = '';
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup failure
    }
  }
}

/**
 * Resolves an installed Chromium/Chrome/Edge binary path without triggering runtime downloads.
 */
export function resolveBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
  ].filter(Boolean);

  try {
    const bundled = puppeteer.executablePath?.();
    if (typeof bundled === 'string' && bundled) candidates.push(bundled);
  } catch {
    // Fallback to OS browser binaries
  }

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(localAppData, 'Google\\Chrome\\Application\\chrome.exe'),
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      path.join(localAppData, 'Microsoft\\Edge\\Application\\msedge.exe')
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge'
    );
  }

  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Continue searching
    }
  }
  return '';
}

function buildBankDetailsFromExtracted(rawBanks, parsedProfileBank) {
  if (Array.isArray(rawBanks) && rawBanks.length > 0) {
    const preferred =
      rawBanks.find(b => /valid|^s$/i.test(String(b.status || '')) && (b.accountNo || b.ifsc || b.bankName)) ||
      rawBanks.find(b => b.accountNo || b.ifsc || b.bankName) ||
      rawBanks[0];

    if (preferred) {
      const combinedAddrIfsc = `${preferred.ifsc || ''} ${preferred.branchAddress || ''}`.toUpperCase();
      const ifsc = combinedAddrIfsc.match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/)?.[1] || cleanText(preferred.ifsc).toUpperCase();
      const accountNo = cleanText(preferred.accountNo).replace(/[^0-9A-Za-zXx*]/g, '');
      const bankName = inferBankName(ifsc, preferred.bankName) || cleanText(preferred.branchAddress);
      if (bankName || accountNo || ifsc) {
        return {
          bankName: bankName || parsedProfileBank?.bankName || '',
          accountNo: accountNo || parsedProfileBank?.accountNo || '',
          ifsc: ifsc || parsedProfileBank?.ifsc || '',
        };
      }
    }
  }
  return parsedProfileBank;
}

function isValidPersonName(raw) {
  const s = cleanText(raw);
  if (!s || s.length < 2) return false;
  if (/\d{4,}|@/.test(s)) return false;
  if (!/[A-Za-z]{2,}/.test(s)) return false;
  if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i.test(s) || /^[A-Z]{5}[0-9]{4}[A-Z]$/i.test(s)) return false;
  return !/^(?:nil|na|n\/a|none|not\s*applicable|not\s*available|no\s*(?:data|records?)|name|address(?:\s*details)?|state|city|mobile(?:\s*no\.?|\s*number)?|email(?:\s*(?:id|address))?|phone|dob|date|proprietor|partner|director|authori[sz]ed\s*signatory|tax\s*professional)$/i.test(s);
}

function mergeStakeholderLists(...lists) {
  const merged = [];
  const cleanRole = (d) => {
    const s = cleanText(d);
    if (!s) return '';
    if (/propriet/i.test(s)) return 'Proprietor';
    if (/managing\s*partner/i.test(s)) return 'Managing Partner';
    if (/partner/i.test(s)) return 'Partner';
    if (/managing\s*director/i.test(s)) return 'Managing Director';
    if (/director/i.test(s)) return 'Director';
    if (/karta/i.test(s)) return 'Karta';
    if (/trustee/i.test(s)) return 'Trustee';
    if (/authori[sz]ed\s*signatory/i.test(s)) return 'Authorized Signatory';
    return s;
  };
  const canonicalKey = (n) =>
    cleanText(n)
      .toLowerCase()
      .replace(/^(?:mr|mrs|ms|shri|smt|sri|late|dr)\.?\s+/i, '')
      .replace(/[^a-z\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const person of list) {
      if (!person || !cleanText(person.name)) continue;
      if (/tax\s*professional/i.test(String(person.designation || ''))) continue;
      const name = cleanText(person.name).replace(/^(Mr\.?|Mrs\.?|Ms\.?|Shri\.?|Smt\.?|Sri\.?|Dr\.?)\s+/i, '');
      if (!isValidPersonName(name)) {
        continue;
      }

      const key = canonicalKey(name);
      const nextDob = normalizeGstDateToISO(person.dob) || (/^\d{4}-\d{2}-\d{2}$/.test(String(person.dob || '')) ? String(person.dob) : '');
      const nextMob = normalizeMobile(person.mobile);
      const nextEmail = normalizeEmail(person.email);
      const nextPan = normalizePan(person.pan);
      const nextRole = cleanRole(person.designation);
      const nextAddr = cleanText(person.address);

      const existing = merged.find((s) => {
        const sk = canonicalKey(s.name);
        if (sk === key) return true;
        if (nextPan && s.pan && s.pan === nextPan) return true;
        if (nextMob && s.mobile && s.mobile === nextMob && (!nextEmail || !s.email || s.email === nextEmail)) return true;
        return false;
      });

      if (existing) {
        if (name.length > existing.name.length && (!existing.name || name.toLowerCase().includes(existing.name.toLowerCase()))) {
          existing.name = name;
        }
        if (!existing.dob && nextDob) existing.dob = nextDob;
        if (!existing.mobile && nextMob) existing.mobile = nextMob;
        if (!existing.email && nextEmail) existing.email = nextEmail;
        if (!existing.pan && nextPan) existing.pan = nextPan;
        if ((!existing.designation || existing.designation === 'Authorized Signatory') && nextRole) {
          existing.designation = nextRole;
        }
        if (!existing.address && nextAddr) existing.address = nextAddr;
      } else {
        merged.push({
          id: `gst_auth_${merged.length + 1}_${Date.now().toString(36).slice(-4)}`,
          name,
          designation: nextRole,
          mobile: nextMob,
          email: nextEmail,
          dob: nextDob,
          pan: nextPan,
          address: nextAddr,
        });
      }
    }
  }
  return merged;
}

/**
 * Normalizes combined post-login extracted portal state, REG-06 PDF text, bank accounts,
 * stakeholders, and multi-FY return records into Clientify's DeepSyncApplyPayload shape.
 */
export function normalizeGstLoginExtraction(extracted = {}, fallbackInput = {}) {
  const reg06Parsed = extracted.reg06Text ? parseReg06Text(extracted.reg06Text) : null;
  const combinedPortalText = [
    extracted.profileText || '',
    extracted.bankText || '',
    extracted.preferenceText || '',
    extracted.submissionText || '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const portalParsed = combinedPortalText.trim() ? parsePortalProfileText(combinedPortalText) : null;
  const scopeUser = extracted.viewUser && typeof extracted.viewUser === 'object' ? extracted.viewUser : {};

  const gstin = cleanText(
    scopeUser.gstin ||
    extracted.gstin ||
    reg06Parsed?.gstin ||
    portalParsed?.gstin ||
    fallbackInput.gstin
  ).toUpperCase();

  const pan = gstin.length >= 12 ? gstin.substring(2, 12) : (reg06Parsed?.pan || portalParsed?.pan || '');
  const legalName = cleanText(scopeUser.lgnm || portalParsed?.legalName || reg06Parsed?.legalName);
  const tradeName = cleanText(scopeUser.tradeNam || portalParsed?.tradeName || reg06Parsed?.tradeName || legalName);
  const constitution =
    mapConstitutionFromPortal(scopeUser.ctb) ||
    portalParsed?.constitution ||
    reg06Parsed?.constitution;

  const regDate =
    normalizeGstDateToISO(scopeUser.rgdt) ||
    reg06Parsed?.regDate ||
    portalParsed?.regDate ||
    cleanText(fallbackInput.regDate);

  const cancelDate =
    normalizeGstDateToISO(scopeUser.canclDt || scopeUser.cxdt) ||
    portalParsed?.cancelDate ||
    cleanText(fallbackInput.cancelDate);

  const address =
    formatGstinAddressObj(scopeUser.pradr) ||
    formatGstinAddressObj(scopeUser.pradr?.addr) ||
    cleanText(extracted.address) ||
    reg06Parsed?.address ||
    portalParsed?.address ||
    '';

  const rawStateJurisdiction = cleanText(
    scopeUser.stj || extracted.rawStateJurisdiction || portalParsed?.rawStateJurisdiction || ''
  );
  const rawCentreJurisdiction = cleanText(
    scopeUser.ctj || extracted.rawCentreJurisdiction || portalParsed?.rawCentreJurisdiction || ''
  );
  const parsedJur = parseGstJurisdiction(rawStateJurisdiction, rawCentreJurisdiction);
  const jurisdictionType =
    (rawStateJurisdiction || rawCentreJurisdiction)
      ? parsedJur.jurisdictionType
      : (portalParsed?.jurisdictionType || undefined);
  const sector = parsedJur.sector || portalParsed?.sector || '';
  const range = parsedJur.range || portalParsed?.range || '';

  let stakeholders = mergeStakeholderLists(
    extracted.stakeholders,
    portalParsed?.stakeholders,
    reg06Parsed?.stakeholders
  );

  const scopeMobile = normalizeMobile(scopeUser.mobNum || scopeUser.mobile);
  const scopeEmail = normalizeEmail(scopeUser.email);

  const mobile =
    stakeholders.find(s => s.mobile)?.mobile ||
    scopeMobile ||
    portalParsed?.mobile ||
    '';

  const email =
    stakeholders.find(s => s.email)?.email ||
    scopeEmail ||
    portalParsed?.email ||
    '';

  const dob =
    stakeholders.find(s => s.dob)?.dob ||
    normalizeGstDateToISO(extracted.primaryDob || extracted.dob) ||
    portalParsed?.dob ||
    '';

  const doi =
    portalParsed?.doi ||
    (constitution && constitution !== 'Proprietorship' ? regDate : '');

  if (constitution === 'Proprietorship') {
    const soleOwner = stakeholders.reduce(
      (acc, item) => ({
        ...acc,
        name: legalName || acc.name || item.name,
        designation: 'Proprietor',
        mobile: acc.mobile || item.mobile || mobile,
        email: acc.email || item.email || email,
        dob: acc.dob || item.dob || dob,
        pan: acc.pan || item.pan || pan,
        address: acc.address || item.address || address,
      }),
      stakeholders[0] ? { ...stakeholders[0] } : {
        id: 'gst_proprietor_1',
        name: legalName,
        designation: 'Proprietor',
        mobile,
        email,
        dob,
        pan,
        address,
      }
    );
    stakeholders = soleOwner.name ? [soleOwner] : [];
  } else if (stakeholders.length > 0) {
    if (!stakeholders[0].mobile && mobile) stakeholders[0].mobile = mobile;
    if (!stakeholders[0].email && email) stakeholders[0].email = email;
    if (!stakeholders[0].dob && dob) stakeholders[0].dob = dob;
  }

  const bankDetails = buildBankDetailsFromExtracted(extracted.bankRows, portalParsed?.bankDetails);

  const fyReturnResults = [];
  const rawReturnRows = Array.isArray(extracted.returnRows) ? extracted.returnRows : [];
  if (rawReturnRows.length > 0) {
    const byFy = new Map();
    for (const row of rawReturnRows) {
      const fy = cleanText(row.fy);
      if (!fy) continue;
      if (!byFy.has(fy)) byFy.set(fy, []);
      byFy.get(fy).push({
        ...row,
        status: cleanText(row.status) || ((row.arn || row.dof) ? 'Filed' : 'Not Filed'),
      });
    }
    for (const [fy, rows] of byFy.entries()) {
      const mapped = mapReturnFilingDetails(rows, fy);
      if (mapped.records.length > 0) {
        fyReturnResults.push({ fy, result: mapped });
      }
    }
  }

  const returnAnalysis = fyReturnResults.length > 0
    ? buildHistoryFromReturnRecords(fyReturnResults, regDate, cancelDate)
    : null;

  const dty = cleanText(scopeUser.dty).toLowerCase();
  const inferredRegType = dty.includes('comp')
    ? 'Composition'
    : dty
      ? 'Regular'
      : undefined;

  const regType =
    returnAnalysis?.activeRegType ||
    portalParsed?.regType ||
    inferredRegType ||
    reg06Parsed?.regType;

  const filingFreq =
    regType === 'Composition'
      ? 'Quarterly'
      : (extracted.activeFilingFreq || returnAnalysis?.activeFilingFreq || portalParsed?.filingFreq || reg06Parsed?.filingFreq);

  // Expand higher-priority explicit/return evidence segments across quarters before fallback getfydtls preferences
  const explicitSchemeEntries = Array.isArray(extracted.schemeHistory)
    ? [...extracted.schemeHistory]
    : [];

  const portalTextEntries = (portalParsed?.filingHistory || []).map(e => ({
    ...e,
    ...(e.regType === 'Regular' && e.freqUnspecified && extracted.activeFilingFreq
      ? { filingFreq: extracted.activeFilingFreq }
      : {}),
    priority: e.priority ?? (e.freqUnspecified ? 3 : 4),
  }));

  // If a taxpayer has a formal Withdrawal from Composition (CMP-04 or Return screen withdrawal banner) effective on X
  // and no explicit earlier Composition entry was recorded between regDate and X, backfill regDate -> (X - 1 day) as Composition.
  const portalHasWithdrawalSignal = /\b(?:opt(?:ed|ing)?\s*out\s*(?:of|from)?|withdraw(?:n|al)?\s*(?:from)?|ceas(?:ed|e)\s*to\s*be|convert(?:ed)?\s*(?:into|to)\s*regular)\b[\s\S]{0,60}\b(?:Composition|CMP-?02)\b|\b(?:Composition|CMP-?02)\b[\s\S]{0,60}\b(?:to|into)\s+Regular\b/i.test(
    combinedPortalText
  );
  const withdrawEntry =
    explicitSchemeEntries.find((e) => e?.fromWithdrawal && e?.regType === 'Regular' && e?.startDate) ||
    (portalHasWithdrawalSignal ? portalTextEntries.find((e) => e?.regType === 'Regular' && e?.startDate) : null);
  if (
    withdrawEntry &&
    regDate &&
    regDate < withdrawEntry.startDate &&
    !explicitSchemeEntries.some((e) => e?.regType === 'Composition' && e?.startDate < withdrawEntry.startDate) &&
    !portalTextEntries.some((e) => e?.regType === 'Composition' && e?.startDate < withdrawEntry.startDate) &&
    !(returnAnalysis?.filingHistory || []).some((e) => e?.regType === 'Composition' && e?.startDate < withdrawEntry.startDate)
  ) {
    const wdDt = new Date(`${withdrawEntry.startDate}T00:00:00Z`);
    let prevEnd = '';
    if (!isNaN(wdDt.getTime())) {
      wdDt.setUTCDate(wdDt.getUTCDate() - 1);
      prevEnd = wdDt.toISOString().split('T')[0];
    }
    explicitSchemeEntries.push({
      regType: 'Composition',
      filingFreq: 'Quarterly',
      startDate: regDate,
      endDate: prevEnd,
      priority: 4,
    });
  }

  const returnEntries = (returnAnalysis?.filingHistory || []).map(e => ({
    ...e,
    priority: 2,
  }));

  const knownCompositionSpans = [...returnEntries, ...portalTextEntries, ...explicitSchemeEntries]
    .filter((e) => e?.regType === 'Composition' && e?.startDate)
    .map((e) => ({ startDate: e.startDate, endDate: e.endDate || '' }));

  const clipIsoDay = (iso, deltaDays) => {
    const d = new Date(`${iso}T00:00:00Z`);
    if (isNaN(d.getTime())) return '';
    d.setUTCDate(d.getUTCDate() + deltaDays);
    return d.toISOString().split('T')[0];
  };

  const nowLocal = new Date();
  const todayIso = `${nowLocal.getFullYear()}-${String(nowLocal.getMonth() + 1).padStart(2, '0')}-${String(nowLocal.getDate()).padStart(2, '0')}`;

  const earliestEvidenceRegStart = [...returnEntries, ...portalTextEntries, ...explicitSchemeEntries]
    .filter(e => e?.startDate)
    .map(e => e.startDate)
    .sort()[0];
  const preferenceEntries = (Array.isArray(extracted.preferenceHistory) ? extracted.preferenceHistory : [])
    .map((raw) => {
      if (!raw?.startDate) return null;
      const e = { ...raw };
      if (e.fromOptIn || (e.priority ?? 1) >= 5) {
        // Ignore future / not-yet-started Opt-in quarters (open selection window for next quarter must not flip ongoing scheme)
        if (e.startDate > todayIso) return null;
        for (const comp of knownCompositionSpans) {
          const cEnd = comp.endDate || '9999-12-31';
          const pEnd = e.endDate || '9999-12-31';
          if (e.startDate <= cEnd && pEnd >= comp.startDate) {
            if (comp.endDate) {
              const afterComp = clipIsoDay(comp.endDate, 1);
              if (afterComp > e.startDate) e.startDate = afterComp;
            } else {
              return null;
            }
          }
        }
        if (e.endDate && e.startDate > e.endDate) return null;
        return { ...e, priority: e.priority ?? 5 };
      }
      // Do not allow generic pre-evidence Regular QRMP preferences to create false Regular blocks before known returns
      if (
        e.regType === 'Regular' &&
        (e.priority ?? 1) <= 1 &&
        earliestEvidenceRegStart &&
        e.startDate < earliestEvidenceRegStart
      ) {
        return null;
      }
      return {
        ...e,
        priority: e.priority ?? (e.regType === 'Composition' ? 3 : 1),
      };
    })
    .filter(Boolean);

  let combinedHistory = mergeContiguousHistory(
    [
      ...preferenceEntries,
      ...returnEntries,
      ...portalTextEntries,
      ...explicitSchemeEntries,
    ],
    cancelDate
  );

  // Anchor the initial scheme interval to GST Registration Date ONLY for initial Composition segment or same-quarter gaps (<= 100 days),
  // never dragging a later Regular transition backwards across prior Composition years!
  if (combinedHistory.length > 0 && regDate && combinedHistory[0].startDate > regDate) {
    const dReg = new Date(`${regDate}T00:00:00Z`).getTime();
    const dFirst = new Date(`${combinedHistory[0].startDate}T00:00:00Z`).getTime();
    const gapDays = (!isNaN(dReg) && !isNaN(dFirst)) ? (dFirst - dReg) / 86400000 : 9999;
    if (combinedHistory[0].regType === 'Composition' || gapDays <= 100) {
      combinedHistory[0] = {
        ...combinedHistory[0],
        id: `hist_1_${regDate}`,
        startDate: regDate,
      };
    }
  }

  // Guarantee at least the active baseline scheme period when regDate/scheme is known
  if (combinedHistory.length === 0 && (regType || filingFreq) && regDate) {
    combinedHistory = mergeContiguousHistory(
      [
        {
          regType: regType || 'Regular',
          filingFreq: filingFreq || (regType === 'Composition' ? 'Quarterly' : 'Monthly'),
          startDate: regDate,
          endDate: cancelDate || '',
        },
      ],
      cancelDate
    );
  }

  const latestSegment = combinedHistory[combinedHistory.length - 1];
  const resolvedRegType = regType || latestSegment?.regType;
  const resolvedFilingFreq = resolvedRegType === 'Composition'
    ? 'Quarterly'
    : (filingFreq || latestSegment?.filingFreq);

  return {
    gstin,
    pan,
    legalName,
    tradeName,
    constitution,
    regDate,
    cancelDate,
    address,
    jurisdictionType,
    sector,
    range,
    rawStateJurisdiction,
    rawCentreJurisdiction,
    mobile,
    email,
    dob,
    doi,
    regType: resolvedRegType,
    filingFreq: resolvedFilingFreq,
    bankDetails,
    stakeholders,
    filingHistory: combinedHistory,
    gstCertificate: extracted.reg06PdfBase64 || undefined,
    gstCertificateName: extracted.reg06FileName || undefined,
    meta: {
      filedFrom: returnAnalysis?.filedFrom || '',
      filedTo: returnAnalysis?.filedTo || '',
      latestDof: returnAnalysis?.latestDof || '',
      totalFiledRecordsFound: returnAnalysis?.totalFiledRecordsFound || 0,
      hasReg06Pdf: Boolean(extracted.reg06PdfBase64),
      fyCountSynced: fyReturnResults.length,
    },
  };
}

async function clearAndTypeField(page, selector, value) {
  const selectAllModifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.focus(selector);
  await page.keyboard.down(selectAllModifier);
  await page.keyboard.press('KeyA');
  await page.keyboard.up(selectAllModifier);
  await page.keyboard.press('Backspace');
  if (value) {
    await page.type(selector, value, { delay: 10 });
  }
}

async function captureCaptchaImage(page, triggerRefresh = false) {
  await page.waitForSelector('#username', { timeout: 12000 });

  let prevSrc = '';
  const isCaptchaDomPresent = await page.$('#captcha').catch(() => null);
  if (!isCaptchaDomPresent) {
    const existingVal = await page.$eval('#username', el => el.value || '').catch(() => '');
    await clearAndTypeField(page, '#username', existingVal || 'a');
    await page.waitForSelector('#imgCaptcha, img[src*="captcha"]', { timeout: 12000 });
  } else if (triggerRefresh) {
    prevSrc = await page.evaluate(() => {
      const capImg = document.querySelector('#imgCaptcha, img[src*="captcha"]');
      const oldSrc = capImg?.getAttribute('src') || '';
      const refreshBtn = document.querySelector(
        'button[ng-click*="refreshCaptcha"], button[data-ng-click*="refreshCaptcha"], [data-captcha] i.fa-refresh'
      );
      if (refreshBtn) {
        const clickable = refreshBtn.closest('button, a') || refreshBtn;
        clickable.click();
        return oldSrc;
      }
      if (capImg && window.angular) {
        const sc = window.angular.element(capImg).scope();
        if (typeof sc?.loadCaptcha === 'function') {
          sc.$apply(() => sc.loadCaptcha());
          return oldSrc;
        }
      }
      if (capImg) {
        capImg.setAttribute('src', `/services/captcha?rnd=${Math.random()}`);
      }
      return oldSrc;
    }).catch(() => '');

    await page.waitForFunction(
      (oldSrc) => {
        const img = document.querySelector('#imgCaptcha, img[src*="captcha"]');
        if (!img) return false;
        const curSrc = img.getAttribute('src') || '';
        return (!oldSrc || curSrc !== oldSrc) && img.complete && img.naturalWidth > 20 && !img.classList.contains('captcha-loading');
      },
      { timeout: 10000 },
      prevSrc
    ).catch(() => {});
    await sleep(250);
  }

  await page.waitForFunction(
    () => {
      const img = document.querySelector('#imgCaptcha, img[src*="captcha"]');
      return Boolean(img && img.complete && img.naturalWidth > 20 && !img.classList.contains('captcha-loading'));
    },
    { timeout: 12000 }
  ).catch(() => {});
  await sleep(150);

  const imgEl = (await page.$('#imgCaptcha')) || (await page.$('img[src*="captcha"]'));
  if (!imgEl) {
    throw new Error('Could not load CAPTCHA image from GST Portal.');
  }
  const b64 = await imgEl.screenshot({ encoding: 'base64' });
  return `data:image/png;base64,${b64}`;
}

async function dismissPortalModals(page) {
  await page.evaluate(() => {
    const closeBtns = document.querySelectorAll(
      '.modal.in button.close, .modal.show button.close, .modal.in button[data-dismiss="modal"], .modal.show button[data-dismiss="modal"]'
    );
    closeBtns.forEach(btn => {
      try {
        btn.click();
      } catch {
        // Ignore
      }
    });
    document.querySelectorAll('button, a').forEach(el => {
      const txt = (el.textContent || '').trim().toLowerCase();
      if (txt === 'remind me later' || (txt === 'no' && el.closest('.modal'))) {
        try {
          el.click();
        } catch {
          // Ignore
        }
      }
    });
  }).catch(() => {});
}

async function waitForAngularIdle(page, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const busy = await page.evaluate(() => {
      const dimmer = document.getElementById('dimmer') || document.querySelector('.dimmer-holder');
      if (dimmer) {
        const style = window.getComputedStyle(dimmer);
        if (style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0') {
          return true;
        }
      }
      return false;
    }).catch(() => false);
    if (!busy) return;
    await sleep(250);
  }
}

async function waitForNewPdfCapture(session, previousFiles, timeoutMs = 9000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (session.capturedPdf?.buffer?.length > 500) {
      return session.capturedPdf;
    }

    if (session.downloadDir && fs.existsSync(session.downloadDir)) {
      const entries = fs.readdirSync(session.downloadDir);
      const completedPdf = entries.find(
        name => /\.pdf$/i.test(name) && !previousFiles.has(name)
      );
      if (completedPdf) {
        const fullPath = path.join(session.downloadDir, completedPdf);
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size > 500) {
            const buf = fs.readFileSync(fullPath);
            if (buf.slice(0, 4).toString() === '%PDF') {
              return { buffer: buf, fileName: completedPdf };
            }
          }
        } catch {
          // File may still be flushing
        }
      }
    }
    await sleep(350);
  }
  return null;
}

function attachPdfInterceptor(session, targetPage) {
  if (!targetPage || targetPage.__clientifyPdfAttached) return;
  targetPage.__clientifyPdfAttached = true;

  targetPage.on('response', async (response) => {
    try {
      const headers = response.headers();
      const ct = String(headers['content-type'] || '').toLowerCase();
      const cd = String(headers['content-disposition'] || '');
      const url = response.url();
      const looksPdf = ct.includes('application/pdf') || /\.pdf(\?|$)/i.test(cd) || /\.pdf(\?|$)/i.test(url);
      if (!looksPdf || response.status() >= 400) return;

      const buf = await response.buffer();
      if (buf && buf.length > 500 && buf.slice(0, 4).toString() === '%PDF') {
        const nameMatch = cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i);
        const fileName = cleanText(nameMatch?.[1]) || 'GST_REG06_Certificate.pdf';
        if (!session.capturedPdf || /reg|rc|cert/i.test(url + ' ' + fileName)) {
          session.capturedPdf = { buffer: buf, fileName };
        }
      }
    } catch {
      // Response body may not be available on redirects
    }
  });
}

async function extractMyProfileAndReg06(session, page) {
  session.stageMessage = 'Login confirmed! Fetching My Profile, Partners, DOB, Mobile & Email...';
  session.updatedAt = Date.now();

  await page.goto('https://services.gst.gov.in/services/auth/myprofile', {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });
  await waitForAngularIdle(page, 10000);
  await dismissPortalModals(page);

  const landedUrl = page.url() || '';
  const bodySample = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
  if (/\/services\/login/i.test(landedUrl) || /Request Rejected/i.test(bodySample)) {
    throw new Error(
      'GST Portal blocked or redirected headless My Profile session. Use the Clientify Chrome Extension Sync for 100% reliable extraction.'
    );
  }

  await page.waitForFunction(
    () => /Legal\s+Name|Trade\s+Name|Constitution|Principal\s+Place/i.test(document.body.innerText || ''),
    { timeout: 15000 }
  ).catch(() => {});

  const tabSelectors = [
    '#pills-business-tab',
    '#pills-partners-tab',
    '#pills-partner-tab',
    '#pills-auth-tab',
  ];

  const tabTextBlocks = [];
  const extractedStakeholders = [];
  let viewUserSnapshot = null;

  for (const sel of tabSelectors) {
    try {
      const exists = await page.$(sel);
      if (exists) {
        await exists.click();
        await sleep(600);
        await waitForAngularIdle(page, 5000);
      }

      const tabData = await page.evaluate((currentSel) => {
        const result = {
          text: document.body?.innerText || '',
          viewUser: null,
          rows: [],
        };

        try {
          if (window.angular) {
            const rootEl =
              document.querySelector('[data-ng-controller*="viewuser"]') ||
              document.querySelector('[ng-controller*="viewuser"]') ||
              document.querySelector('#pills-tabContent') ||
              document.querySelector('.content-pane');
            const scope = rootEl ? window.angular.element(rootEl).scope() : null;
            if (scope?.viewuser && typeof scope.viewuser === 'object') {
              const vu = scope.viewuser;
              result.viewUser = {
                gstin: vu.gstin || '',
                lgnm: vu.lgnm || '',
                tradeNam: vu.tradeNam || '',
                ctb: vu.ctb || '',
                dty: vu.dty || '',
                rgdt: vu.rgdt || '',
                canclDt: vu.canclDt || vu.cxdt || '',
                cxdt: vu.cxdt || '',
                pradr: vu.pradr || null,
                mbr: Array.isArray(vu.mbr) ? vu.mbr : [],
                mobNum: vu.mobNum || vu.mobile || '',
                email: vu.email || '',
              };
            }
          }
        } catch {
          // Ignore angular scope read failures
        }

        const activePane =
          document.querySelector('#pills-tabContent .tab-pane.active') ||
          document.querySelector('#pills-tabContent') ||
          document.body;

        if (activePane && (currentSel === '#pills-partner-tab' || currentSel === '#pills-auth-tab')) {
          const isAuthTab = currentSel === '#pills-auth-tab';
          activePane.querySelectorAll('table').forEach(tbl => {
            const headers = Array.from(tbl.querySelectorAll('thead th, tr:first-child th')).map(th =>
              (th.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()
            );
            tbl.querySelectorAll('tbody tr').forEach(tr => {
              const cells = Array.from(tr.querySelectorAll('td')).map(td =>
                (td.textContent || '').replace(/\s+/g, ' ').trim()
              );
              if (cells.length < 2) return;
              const obj = { designation: isAuthTab ? 'Authorized Signatory' : '' };
              cells.forEach((val, idx) => {
                const h = headers[idx] || '';
                if (!val || /^(nil|na|n\/a|-)$/i.test(val)) return;
                if (h.includes('name') && !h.includes('father') && !obj.name) obj.name = val;
                else if ((h.includes('designation') || h.includes('status') || h.includes('capacity')) && !obj.designation) obj.designation = val;
                else if (h.includes('mobile') || h.includes('phone')) obj.mobile = val;
                else if (h.includes('email') || h.includes('mail')) obj.email = val;
                else if (h.includes('birth') || h.includes('dob')) obj.dob = val;
                else if (h.includes('pan')) obj.pan = val;
                else if (h.includes('address')) obj.address = val;

                if (!obj.email && /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(val)) obj.email = val;
                if (!obj.mobile && /(?:\+?91[\s-]?)?[6-9]\d{9}/.test(val)) obj.mobile = val;
                if (!obj.pan && /\b[A-Z]{5}[0-9]{4}[A-Z]\b/.test(val)) obj.pan = val.match(/\b[A-Z]{5}[0-9]{4}[A-Z]\b/)[0];
                if (!obj.dob && /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{4}\b/.test(val)) obj.dob = val.match(/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{4}\b/)[0];
              });
              if (obj.name) result.rows.push(obj);
            });
          });

          const cards = activePane.querySelectorAll('.panel, .card, .row.ng-scope, div[ng-repeat], div[data-ng-repeat]');
          cards.forEach(card => {
            const cardText = (card.innerText || '').trim();
            if (!cardText || cardText.length < 10 || cardText.length > 2500) return;
            const nameM = cardText.match(/(?:Full\s+Name|Name(?:\s+of\s+(?:Partner|Proprietor|Director|Signatory))?)\s*[:\n]+\s*([^\n]+)/i);
            if (!nameM?.[1]) return;
            const candidate = nameM[1].trim();
            if (!candidate || /^(father|husband|address|mobile|email|pan|dob|date)/i.test(candidate)) return;
            result.rows.push({
              name: candidate,
              designation: isAuthTab
                ? 'Authorized Signatory'
                : (cardText.match(/(?:Designation|Status)\s*[:\n]+\s*([^\n]+)/i)?.[1] || ''),
              mobile: cardText.match(/(?:\+?91[\s-]?)?([6-9]\d{9})\b/)?.[1] || '',
              email: cardText.match(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/)?.[1] || '',
              dob: cardText.match(/(?:Date\s+of\s+Birth|DOB)\s*[:\n]+\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i)?.[1] || '',
              pan: cardText.match(/\b([A-Z]{5}[0-9]{4}[A-Z])\b/)?.[1] || '',
            });
          });
        }

        return result;
      }, sel);

      if (tabData.text) tabTextBlocks.push(tabData.text);
      if (tabData.viewUser && !viewUserSnapshot) viewUserSnapshot = tabData.viewUser;
      if (Array.isArray(tabData.rows) && tabData.rows.length > 0) {
        extractedStakeholders.push(...tabData.rows);
      }
    } catch {
      // Continue through tabs
    }
  }

  session.stageMessage = 'Downloading Form GST REG-06 Registration Certificate PDF...';
  session.updatedAt = Date.now();
  session.capturedPdf = null;

  const beforeFiles = new Set(
    session.downloadDir && fs.existsSync(session.downloadDir)
      ? fs.readdirSync(session.downloadDir)
      : []
  );

  const clickedProfileRc = await page.evaluate(() => {
    const el =
      document.querySelector('[data-ng-click*="rcdownload"]') ||
      document.querySelector('[ng-click*="rcdownload"]') ||
      Array.from(document.querySelectorAll('a, button')).find(a =>
        /registration\s*certificate|download\s*certificate/i.test(a.textContent || '')
      );
    if (el) {
      el.click();
      return true;
    }
    return false;
  }).catch(() => false);

  let pdfCapture = clickedProfileRc ? await waitForNewPdfCapture(session, beforeFiles, 8000) : null;

  if (!pdfCapture) {
    try {
      await page.goto('https://services.gst.gov.in/services/auth/certs', {
        waitUntil: 'domcontentloaded',
        timeout: 25000,
      });
      await waitForAngularIdle(page, 8000);
      await page.waitForSelector('table tbody tr, a[ng-click*="download"], i.fa-download', { timeout: 10000 }).catch(() => {});

      const beforeCertFiles = new Set(
        session.downloadDir && fs.existsSync(session.downloadDir)
          ? fs.readdirSync(session.downloadDir)
          : []
      );
      session.capturedPdf = null;

      const clickedCert = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('table tbody tr'));
        const regRow =
          rows.find(r => /REG-?06|Certificate\s+of\s+Registration/i.test(r.innerText || '')) ||
          rows[0];
        const target =
          regRow?.querySelector('a, button, i.fa-download, [ng-click], [data-ng-click]') ||
          document.querySelector('a[ng-click*="download"], a[data-ng-click*="download"], button[ng-click*="download"], i.fa-download');
        if (target) {
          target.click();
          return true;
        }
        return false;
      }).catch(() => false);

      if (clickedCert) {
        pdfCapture = await waitForNewPdfCapture(session, beforeCertFiles, 10000);
      }
    } catch {
      // Proceed even if certificate unavailable
    }
  }

  let reg06Text = '';
  let reg06PdfBase64 = '';
  let reg06FileName = '';
  if (pdfCapture?.buffer) {
    try {
      reg06Text = await extractPdfTextWithLayout(pdfCapture.buffer);
    } catch {
      // Keep PDF binary
    }
    const baseName = cleanText(pdfCapture.fileName) || 'GST_REG06_Certificate.pdf';
    reg06FileName = baseName.toLowerCase().endsWith('.pdf') ? baseName : `${baseName}.pdf`;
    reg06PdfBase64 = `data:application/pdf;base64,${pdfCapture.buffer.toString('base64')}`;
  }

  return {
    profileText: tabTextBlocks.join('\n\n'),
    viewUser: viewUserSnapshot,
    stakeholders: extractedStakeholders,
    reg06Text,
    reg06PdfBase64,
    reg06FileName,
  };
}

async function extractBankDetails(session, page) {
  session.stageMessage = 'Fetching Linked Bank Account Name, Account No & IFSC...';
  session.updatedAt = Date.now();

  try {
    await page.goto('https://services.gst.gov.in/services/auth/bankaccvalidstatus', {
      waitUntil: 'domcontentloaded',
      timeout: 25000,
    });
    await waitForAngularIdle(page, 8000);
    await page.waitForFunction(
      () =>
        document.querySelectorAll('table tbody tr').length > 0 ||
        /Account\s+Number|No\s+records|IFSC|Bank/i.test(document.body.innerText || ''),
      { timeout: 10000 }
    ).catch(() => {});

    return await page.evaluate(() => {
      const bankRows = [];
      try {
        if (window.angular) {
          const el =
            document.querySelector('[data-ng-init*="getbnkStatus"]') ||
            document.querySelector('table') ||
            document.body;
          const sc = el ? window.angular.element(el).scope() : null;
          if (Array.isArray(sc?.bankDetails)) {
            for (const b of sc.bankDetails) {
              bankRows.push({
                accountNo: b.acno || b.accNo || b.accountNumber || '',
                bankName: b.bnknm || b.bankName || b.bkNm || '',
                ifsc: b.ifsc || b.ifscCode || '',
                status: b.status || b.valStatus || '',
              });
            }
          }
        }
      } catch {
        // Fallback to table parsing
      }

      if (bankRows.length === 0) {
        const headers = Array.from(document.querySelectorAll('table thead th')).map(th =>
          (th.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()
        );
        document.querySelectorAll('table tbody tr').forEach(tr => {
          const cells = Array.from(tr.querySelectorAll('td')).map(td =>
            (td.textContent || '').replace(/\s+/g, ' ').trim()
          );
          if (cells.length < 3) return;
          const row = { accountNo: '', bankName: '', ifsc: '', status: '' };
          cells.forEach((val, idx) => {
            const h = headers[idx] || '';
            if (h.includes('account number') || h.includes('accn')) row.accountNo = val;
            else if (h.includes('bank name') || h === 'bank') row.bankName = val;
            else if (h.includes('ifsc')) row.ifsc = val;
            else if (h.includes('status')) row.status = val;

            const ifscM = val.match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/i);
            if (!row.ifsc && ifscM) row.ifsc = ifscM[1].toUpperCase();
            if (!row.accountNo && /^\d{8,20}$/.test(val)) row.accountNo = val;
          });
          if (row.accountNo || row.ifsc || row.bankName) bankRows.push(row);
        });
      }

      return {
        bankText: document.body?.innerText || '',
        bankRows,
      };
    });
  } catch {
    return { bankText: '', bankRows: [] };
  }
}

async function extractMultiFyReturns(session, page, regDate = '') {
  session.stageMessage = 'Syncing Multi-FY Return History & Filing Frequency (Monthly / QRMP / Composition)...';
  session.updatedAt = Date.now();

  const capturedApiRows = [];
  let activeFilingFreq;

  const returnResponseHandler = async (response) => {
    try {
      const ct = String(response.headers()['content-type'] || '').toLowerCase();
      if (!ct.includes('application/json') || response.status() >= 400) return;
      const url = response.url();
      if (!/return/i.test(url)) return;
      const json = await response.json().catch(() => null);
      if (!json || typeof json !== 'object') return;
      const list =
        json.data?.EFiledlist ||
        json.EFiledlist ||
        json.efiledlist ||
        json.data?.filingStatus?.flat?.() ||
        (Array.isArray(json.data) ? json.data : null);
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && typeof item === 'object' && (item.rtntype || item.returnType || item.arn)) {
            capturedApiRows.push(item);
          }
        }
      }
    } catch {
      // Ignore
    }
  };

  page.on('response', returnResponseHandler);

  try {
    await page.goto('https://return.gst.gov.in/returns/auth/efiledReturns', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await waitForAngularIdle(page, 10000);
    await page.waitForSelector('#finYr', { timeout: 15000 }).catch(() => {});

    const fyMeta = await page.evaluate(() => {
      const sel = document.getElementById('finYr');
      if (!sel) return { options: [] };
      const options = Array.from(sel.options)
        .map((opt, idx) => ({ idx, label: (opt.textContent || '').trim() }))
        .filter(o => /^20\d{2}\s*-\s*\d{2,4}$/.test(o.label));
      return { options };
    }).catch(() => ({ options: [] }));

    const regYearNum = regDate && /^\d{4}/.test(regDate) ? parseInt(regDate.slice(0, 4), 10) : 0;
    const minRegFyStartYear = regYearNum > 0 ? regYearNum - 1 : 0;

    const relevantFys = fyMeta.options
      .filter(o => {
        const y = parseInt(o.label.slice(0, 4), 10);
        return !minRegFyStartYear || y >= minRegFyStartYear;
      })
      .slice(0, 6);

    const domRows = [];
    for (let i = 0; i < relevantFys.length; i++) {
      const fyOpt = relevantFys[i];
      session.stageMessage = `Syncing Filed Returns for FY ${fyOpt.label} (${i + 1}/${relevantFys.length})...`;
      session.updatedAt = Date.now();

      try {
        await page.evaluate((optionIdx) => {
          const sel = document.getElementById('finYr');
          if (!sel) return;
          sel.selectedIndex = optionIdx;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          if (window.angular) {
            window.angular.element(sel).triggerHandler('change');
          }
        }, fyOpt.idx);

        await sleep(350);

        await page.evaluate(() => {
          const btn = document.getElementById('lotsearch');
          if (btn) btn.click();
        });

        await sleep(800);
        await waitForAngularIdle(page, 6000);

        const pageRows = await page.evaluate((fyLabel) => {
          const rows = [];
          try {
            if (window.angular) {
              const tbl = document.querySelector('[ng-table="efiledTableParams"]') || document.querySelector('table');
              const sc = tbl ? window.angular.element(tbl).scope() : null;
              const arr = sc?.efiledTableParams?.data || sc?.$data || sc?.tdata;
              if (Array.isArray(arr)) {
                for (const r of arr) {
                  if (r && (r.rtntype || r.returnType)) {
                    rows.push({
                      fy: r.fy || fyLabel,
                      rtntype: r.rtntype || r.returnType,
                      taxp: r.taxp || r.taxPeriod || '',
                      arn: r.arn || '',
                      dof: r.dof || r.dateOfFiling || '',
                      mof: r.mof || '',
                      status: r.status || 'Filed',
                    });
                  }
                }
              }
            }
          } catch {
            // Fallback to DOM
          }

          if (rows.length === 0) {
            document.querySelectorAll('table tbody tr').forEach(tr => {
              const cells = Array.from(tr.querySelectorAll('td')).map(td =>
                (td.textContent || '').replace(/\s+/g, ' ').trim()
              );
              if (cells.length >= 4 && /GSTR|CMP|ITC/i.test(cells[0])) {
                rows.push({
                  fy: fyLabel,
                  rtntype: cells[0],
                  taxp: cells[2] || cells[1] || '',
                  arn: cells[3] || '',
                  dof: cells[4] || '',
                  mof: cells[5] || '',
                  status: 'Filed',
                });
              }
            });
          }
          return rows;
        }, fyOpt.label);

        if (Array.isArray(pageRows)) {
          domRows.push(...pageRows);
        }
      } catch {
        // Continue
      }
    }

    try {
      await page.goto('https://return.gst.gov.in/returns/auth/dashboard', {
        waitUntil: 'domcontentloaded',
        timeout: 20000,
      });
      await waitForAngularIdle(page, 6000);
      const prefText = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
      if (/\bQuarterly\s*\(?QRMP\)?|\bQuarterly\b/i.test(prefText)) activeFilingFreq = 'Quarterly';
      else if (/\bMonthly\b/i.test(prefText)) activeFilingFreq = 'Monthly';
    } catch {
      // Optional
    }

    const seen = new Set();
    const combinedRows = [];
    for (const r of [...capturedApiRows, ...domRows]) {
      const k = `${cleanText(r.rtntype).toUpperCase()}|${cleanText(r.fy)}|${cleanText(r.taxp)}|${cleanText(r.arn)}`;
      if (!seen.has(k)) {
        seen.add(k);
        combinedRows.push(r);
      }
    }

    return { returnRows: combinedRows, activeFilingFreq };
  } catch {
    return { returnRows: capturedApiRows, activeFilingFreq };
  } finally {
    page.off('response', returnResponseHandler);
  }
}

async function runPostLoginExtraction(session) {
  const page = session.page;
  try {
    await sleep(1400);
    await waitForAngularIdle(page, 6000);

    const profileAndCert = await extractMyProfileAndReg06(session, page);
    const bankData = await extractBankDetails(session, page);
    const inferredRegDate =
      normalizeGstDateToISO(profileAndCert.viewUser?.rgdt) ||
      cleanText(session.inputParams?.regDate);
    const returnData = await extractMultiFyReturns(session, page, inferredRegDate);

    session.stageMessage = 'Finalizing extracted profile, partners, bank & return timeline...';
    session.updatedAt = Date.now();

    const normalized = normalizeGstLoginExtraction(
      {
        ...profileAndCert,
        ...bankData,
        ...returnData,
      },
      session.inputParams || {}
    );

    const hasMeaningfulData = Boolean(
      normalized.legalName ||
      normalized.tradeName ||
      normalized.mobile ||
      normalized.email ||
      normalized.dob ||
      normalized.gstCertificate ||
      (normalized.stakeholders && normalized.stakeholders.length > 0) ||
      (normalized.bankDetails && (normalized.bankDetails.accountNo || normalized.bankDetails.ifsc)) ||
      (normalized.filingHistory && normalized.filingHistory.length > 0)
    );

    if (!hasMeaningfulData) {
      session.status = 'failed';
      session.error =
        'GST Portal did not expose profile/certificate details to background headless browser. Please use the Clientify Chrome Extension Sync button above (works directly in your logged-in Chrome tab).';
      session.stageMessage = session.error;
      session.updatedAt = Date.now();
      return;
    }

    session.result = normalized;
    session.status = 'completed';
    session.stageMessage = 'All GST Portal details & REG-06 fetched successfully!';
    session.updatedAt = Date.now();
  } catch (err) {
    session.status = 'failed';
    session.error = err?.message || 'Unexpected error during GST portal extraction.';
    session.stageMessage = session.error;
    session.updatedAt = Date.now();
  } finally {
    await cleanupSessionResources(session);
  }
}

async function inspectLoginOutcomeAndRespond(session) {
  const page = session.page;
  const maxWaitMs = 15000;
  const startedAt = Date.now();

  while (Date.now() - startedAt < maxWaitMs) {
    const url = page.url() || '';

    // 1) Authenticated route reached!
    const isAuthenticatedRoute =
      /^https:\/\/[a-z0-9.-]*gst\.gov\.in\/(?:services|returns|registration)\/auth\//i.test(url) &&
      !/\/login|\/otpforauth|\/logout|\/error/i.test(url);

    if (isAuthenticatedRoute) {
      const hasAuthDom = await page.evaluate(() => {
        const text = (document.body?.innerText || '').trim();
        const hasLoginInput = Boolean(document.querySelector('#username, #user_pass'));
        return !hasLoginInput && text.length > 80;
      }).catch(() => false);

      if (hasAuthDom) {
        session.status = 'extracting';
        session.stageMessage = 'Login confirmed! Starting full GST Portal auto-extraction...';
        session.updatedAt = Date.now();
        runPostLoginExtraction(session);
        return {
          sessionId: session.id,
          status: session.status,
          stageMessage: session.stageMessage,
        };
      }
    }

    // 2) OTP required screen reached!
    const isOtpScreen =
      /\/otpforauth/i.test(url) ||
      Boolean(await page.$('#fo-user').catch(() => null));
    if (isOtpScreen) {
      session.status = 'awaiting_otp';
      session.stageMessage =
        'GST Portal requires 6-digit OTP verification. Enter the OTP sent to your registered mobile/email.';
      session.updatedAt = Date.now();
      return {
        sessionId: session.id,
        status: session.status,
        stageMessage: session.stageMessage,
      };
    }

    // 3) Login error visible on login form (invalid CAPTCHA, wrong password, locked, etc.)
    const loginErrorText = await page.evaluate(() => {
      const candidates = [
        ...document.querySelectorAll('.err, .alert-danger'),
      ];
      for (const el of candidates) {
        if (!el) continue;
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') continue;
        const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt && txt.length > 3 && !/^loading/i.test(txt)) {
          return txt;
        }
      }
      return '';
    }).catch(() => '');

    if (loginErrorText && Date.now() - startedAt > 900) {
      session.status = 'awaiting_login';
      const freshCaptcha = await captureCaptchaImage(page, true).catch(() => null);
      session.stageMessage = 'Please check details, enter the new CAPTCHA, and try again.';
      session.updatedAt = Date.now();
      return {
        sessionId: session.id,
        status: session.status,
        stageMessage: session.stageMessage,
        captchaImage: freshCaptcha || undefined,
        error: loginErrorText,
      };
    }

    await sleep(400);
  }

  // Timeout waiting for transition -> refresh CAPTCHA and let user retry cleanly
  session.status = 'awaiting_login';
  const freshCaptcha = await captureCaptchaImage(page, true).catch(() => null);
  session.stageMessage = 'GST Portal took too long or rejected the login attempt. Enter the new CAPTCHA to retry.';
  session.updatedAt = Date.now();
  return {
    sessionId: session.id,
    status: session.status,
    stageMessage: session.stageMessage,
    captchaImage: freshCaptcha || undefined,
    error: 'Login did not complete. Please verify User ID, Password & CAPTCHA.',
  };
}

/**
 * POST /api/gst/login-session/start
 * Starts an in-app GST Portal login session in a headless browser, loads the official
 * GST Portal CAPTCHA image, and returns it for the human user to view and enter inside Clientify.
 */
export async function startGstLoginSession(req, res) {
  let session = null;
  let launchedBrowser = null;
  let downloadDir = '';
  try {
    const executablePath = resolveBrowserExecutable();
    if (!executablePath) {
      return res.status(503).json({
        code: 'NO_LOCAL_BROWSER',
        error:
          'Chrome/Edge browser executable was not found on this host. Use Steps 2–4 below instead.',
      });
    }

    const {
      gstin = '',
      username = '',
      password = '',
      regDate = '',
      cancelDate = '',
    } = req.body || {};

    const sessionId = crypto.randomBytes(12).toString('hex');
    downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clientify-gst-'));

    const browser = await puppeteer.launch({
      executablePath,
      headless: 'new',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled',
      ],
    });
    launchedBrowser = browser;

    const page = await browser.newPage();
    page.setDefaultTimeout(25000);
    await page.setUserAgent(DESKTOP_USER_AGENT);
    await page.setViewport({ width: 1280, height: 900 });

    session = {
      id: sessionId,
      userId: req.user?.id || null,
      status: 'awaiting_login',
      stageMessage: 'CAPTCHA loaded from GST Portal! Enter the CAPTCHA letters/numbers above and click Login.',
      browser,
      page,
      downloadDir,
      capturedPdf: null,
      inputParams: { gstin, regDate, cancelDate },
      result: null,
      error: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    loginSessions.set(sessionId, session);

    try {
      const cdp = await page.target().createCDPSession();
      await cdp.send('Page.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: downloadDir,
      });
    } catch {
      try {
        const browserCdp = await browser.target().createCDPSession();
        await browserCdp.send('Browser.setDownloadBehavior', {
          behavior: 'allow',
          downloadPath: downloadDir,
        });
      } catch {
        // Backup PDF response listener remains active
      }
    }

    attachPdfInterceptor(session, page);
    browser.on('targetcreated', async (target) => {
      try {
        const popup = await target.page();
        if (popup) attachPdfInterceptor(session, popup);
      } catch {
        // Ignore
      }
    });

    await page.goto('https://services.gst.gov.in/services/login', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForSelector('#username', { timeout: 18000 });

    if (cleanText(username)) {
      await clearAndTypeField(page, '#username', cleanText(username));
    }
    const captchaImage = await captureCaptchaImage(page, false);
    if (String(password || '')) {
      await clearAndTypeField(page, '#user_pass', String(password));
    }

    return res.json({
      sessionId,
      status: session.status,
      stageMessage: session.stageMessage,
      captchaImage,
    });
  } catch (err) {
    console.error('[GST Login Sync Start Error]:', err);
    if (session?.id) {
      loginSessions.delete(session.id);
    }
    await cleanupSessionResources(session || { browser: launchedBrowser, downloadDir }).catch(() => {});
    return res.status(500).json({
      error: err?.message || 'Failed to load GST Portal Login CAPTCHA.',
    });
  }
}

/**
 * POST /api/gst/login-session/:sessionId/refresh-captcha
 */
export async function refreshGstLoginCaptcha(req, res) {
  const { sessionId } = req.params;
  const session = loginSessions.get(sessionId);
  if (!session || !session.page) {
    return res.status(404).json({ error: 'GST sync session expired. Please reload CAPTCHA.' });
  }
  if (session.userId && req.user?.id && String(session.userId) !== String(req.user.id)) {
    return res.status(403).json({ error: 'Access denied to this GST sync session.' });
  }

  try {
    const captchaImage = await captureCaptchaImage(session.page, true);
    session.updatedAt = Date.now();
    return res.json({ sessionId, captchaImage });
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Failed to refresh CAPTCHA image.' });
  }
}

/**
 * POST /api/gst/login-session/:sessionId/submit
 * Types the human user's Username, Password & manually entered CAPTCHA into the GST Portal form
 * and clicks Login.
 */
export async function submitGstLoginCredentials(req, res) {
  const { sessionId } = req.params;
  const session = loginSessions.get(sessionId);
  if (!session || !session.page) {
    return res.status(404).json({ error: 'GST sync session expired. Please reload CAPTCHA.' });
  }
  if (session.userId && req.user?.id && String(session.userId) !== String(req.user.id)) {
    return res.status(403).json({ error: 'Access denied to this GST sync session.' });
  }

  const username = cleanText(req.body?.username);
  const password = String(req.body?.password || '');
  const captcha = cleanText(req.body?.captcha);

  if (!username || !password || !captcha) {
    return res.status(400).json({ error: 'GST User ID, Password, and CAPTCHA are all required.' });
  }

  try {
    const page = session.page;
    await page.waitForSelector('#username', { timeout: 8000 });
    await clearAndTypeField(page, '#username', username);
    await clearAndTypeField(page, '#user_pass', password);
    await page.waitForSelector('#captcha', { timeout: 8000 });
    await clearAndTypeField(page, '#captcha', captcha);

    session.stageMessage = 'Submitting credentials & CAPTCHA to GST Portal...';
    session.updatedAt = Date.now();

    const submitted = await page.evaluate(() => {
      const btn =
        document.querySelector('form[name="loginform"] button[type="submit"]') ||
        document.querySelector('button[type="submit"]');
      if (btn) {
        btn.click();
        return true;
      }
      return false;
    });

    if (!submitted) {
      throw new Error('GST Portal login submit button was not found.');
    }

    const outcome = await inspectLoginOutcomeAndRespond(session);
    return res.json(outcome);
  } catch (err) {
    const freshCaptcha = await captureCaptchaImage(session.page, true).catch(() => null);
    return res.status(500).json({
      error: err?.message || 'Failed to submit GST Portal login.',
      captchaImage: freshCaptcha || undefined,
    });
  }
}

/**
 * POST /api/gst/login-session/:sessionId/submit-otp
 */
export async function submitGstLoginOtp(req, res) {
  const { sessionId } = req.params;
  const session = loginSessions.get(sessionId);
  if (!session || !session.page) {
    return res.status(404).json({ error: 'GST sync session expired. Please start again.' });
  }
  if (session.userId && req.user?.id && String(session.userId) !== String(req.user.id)) {
    return res.status(403).json({ error: 'Access denied to this GST sync session.' });
  }

  const otp = cleanText(req.body?.otp);
  if (!otp || otp.length < 4) {
    return res.status(400).json({ error: 'Please enter the valid OTP received from GST Portal.' });
  }

  try {
    const page = session.page;
    await page.waitForSelector('#fo-user', { timeout: 8000 });
    await clearAndTypeField(page, '#fo-user', otp);

    await page.evaluate(() => {
      const btn =
        document.querySelector('form[name="authRbaotp"] button[type="submit"]') ||
        document.querySelector('button[type="submit"]');
      if (btn) btn.click();
    });

    const outcome = await inspectLoginOutcomeAndRespond(session);
    return res.json(outcome);
  } catch (err) {
    return res.status(500).json({
      error: err?.message || 'Failed to verify GST Portal OTP.',
    });
  }
}

/**
 * GET /api/gst/login-session/:sessionId/status
 */
export async function getGstLoginSessionStatus(req, res) {
  const { sessionId } = req.params;
  const session = loginSessions.get(sessionId);
  if (!session) {
    return res.status(404).json({ error: 'GST sync session not found or expired.' });
  }
  if (session.userId && req.user?.id && String(session.userId) !== String(req.user.id)) {
    return res.status(403).json({ error: 'Access denied to this GST sync session.' });
  }

  return res.json({
    sessionId: session.id,
    status: session.status,
    stageMessage: session.stageMessage,
    error: session.error || undefined,
    data: session.status === 'completed' ? session.result : undefined,
  });
}

/**
 * POST /api/gst/login-session/:sessionId/close
 */
export async function closeGstLoginSession(req, res) {
  const { sessionId } = req.params;
  const session = loginSessions.get(sessionId);
  if (!session) {
    return res.json({ closed: true });
  }
  if (session.userId && req.user?.id && String(session.userId) !== String(req.user.id)) {
    return res.status(403).json({ error: 'Access denied to this GST sync session.' });
  }

  session.status = 'cancelled';
  session.stageMessage = 'GST browser sync cancelled by user.';
  session.updatedAt = Date.now();
  await cleanupSessionResources(session);
  loginSessions.delete(sessionId);

  return res.json({ closed: true });
}

/**
 * Pure Node PKZIP builder (no external npm deps) for bundling chrome-extension/ files.
 */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function buildZipArchive(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const compressed = zlib.deflateRawSync(raw);
    const nameBuf = Buffer.from(name.replace(/\\/g, '/'), 'utf8');
    const crc = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

/**
 * GET /api/gst/extension-bundle.zip
 * Downloads the Clientify Edge/Chrome MV3 Extension as a ready-to-unzip ZIP archive for any laptop.
 */
export async function downloadGstExtensionBundle(_req, res) {
  try {
    const extRoot = path.resolve(process.cwd(), 'chrome-extension');
    const relFiles = [
      'manifest.json',
      'background.js',
      'content_clientify.js',
      'popup.html',
      'popup.js',
      'icons/icon16.png',
      'icons/icon48.png',
      'icons/icon128.png',
    ];
    const entries = [];
    for (const rel of relFiles) {
      const fullPath = path.join(extRoot, rel);
      if (fs.existsSync(fullPath)) {
        entries.push({
          name: `clientify-gst-extension/${rel}`,
          data: fs.readFileSync(fullPath),
        });
      }
    }
    if (entries.length === 0) {
      return res.status(404).json({ error: 'Extension files not found on server.' });
    }
    const zipBuffer = buildZipArchive(entries);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="clientify-gst-extension.zip"');
    res.setHeader('Content-Length', String(zipBuffer.length));
    res.setHeader('Cache-Control', 'no-store');
    return res.send(zipBuffer);
  } catch (err) {
    console.error('[GST Extension Zip Error]:', err);
    return res.status(500).json({ error: err?.message || 'Failed to package extension bundle.' });
  }
}

/**
 * POST /api/gst/normalize-sync
 * Normalizes raw DOM/Angular/PDF data captured by Clientify Chrome Extension inside the user's real browser tab.
 */
export async function normalizeGstSyncPayload(req, res) {
  try {
    const extracted = { ...(req.body?.extracted || {}) };
    const fallbackInput = req.body?.fallbackInput || {};

    if (extracted.reg06PdfBase64 && !extracted.reg06Text) {
      try {
        const rawB64 = String(extracted.reg06PdfBase64).includes(',')
          ? String(extracted.reg06PdfBase64).split(',')[1]
          : String(extracted.reg06PdfBase64);
        const buf = Buffer.from(rawB64, 'base64');
        if (buf.length > 200) {
          extracted.reg06Text = await extractPdfTextWithLayout(buf);
        }
      } catch {
        // Preserve raw PDF binary even if layout extraction fails
      }
    }

    if (extracted.submissionPdfBase64 && !extracted.submissionText) {
      try {
        const rawSubB64 = String(extracted.submissionPdfBase64).includes(',')
          ? String(extracted.submissionPdfBase64).split(',')[1]
          : String(extracted.submissionPdfBase64);
        const subBuf = Buffer.from(rawSubB64, 'base64');
        if (subBuf.length > 200) {
          extracted.submissionText = await extractPdfTextWithLayout(subBuf);
        }
      } catch {
        // Optional submitted REG-01 / Amendment PDF fallback for DOB/PAN
      }
    }

    const normalized = normalizeGstLoginExtraction(extracted, fallbackInput);
    return res.json({ data: normalized });
  } catch (err) {
    console.error('[GST Normalize Sync Error]:', err);
    return res.status(500).json({
      error: err?.message || 'Failed to normalize GST Portal extraction payload.',
    });
  }
}
