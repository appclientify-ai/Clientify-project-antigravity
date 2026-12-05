import crypto from 'crypto';
import https from 'https';
import zlib from 'zlib';

const GST_PORTAL_BASE = 'https://services.gst.gov.in';
const GST_SEARCH_PAGE_URL = `${GST_PORTAL_BASE}/services/searchtp`;
const GST_CAPTCHA_URL = `${GST_PORTAL_BASE}/services/captcha`;
const GST_TAXPAYER_URL = `${GST_PORTAL_BASE}/services/api/search/taxpayerDetails`;
const GST_DROPDOWN_FY_URL = `${GST_PORTAL_BASE}/services/api/dropdownfinyear`;
const GST_RETURN_DETAILS_URL = `${GST_PORTAL_BASE}/services/api/search/taxpayerReturnDetails`;

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SESSION_TTL_MS = 5 * 60 * 1000;
const MAX_SESSIONS = 500;
const REQUEST_TIMEOUT_MS = 15000;

/** @type {Map<string, { jar: Map<string, string>, createdAt: number }>} */
const gstSessions = new Map();

function pruneExpiredSessions() {
  const now = Date.now();
  for (const [id, entry] of gstSessions.entries()) {
    if (now - entry.createdAt > SESSION_TTL_MS) {
      gstSessions.delete(id);
    }
  }
  while (gstSessions.size >= MAX_SESSIONS) {
    const oldestKey = gstSessions.keys().next().value;
    if (!oldestKey) break;
    gstSessions.delete(oldestKey);
  }
}

function mergeCookiesFromArray(cookies, jar) {
  if (!Array.isArray(cookies)) return;
  for (const raw of cookies) {
    const firstPart = String(raw).split(';')[0]?.trim();
    if (!firstPart) continue;
    const eqIndex = firstPart.indexOf('=');
    if (eqIndex <= 0) continue;
    const name = firstPart.slice(0, eqIndex).trim();
    const value = firstPart.slice(eqIndex + 1).trim();
    if (name) {
      jar.set(name, value);
    }
  }
}

function serializeCookieJar(jar) {
  return Array.from(jar.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}

function cleanStr(val) {
  if (val === null || val === undefined) return '';
  const s = String(val).trim();
  if (!s || /^(na|n\/a|null|undefined|-)$/i.test(s)) return '';
  return s;
}

/**
 * Converts GST portal date strings (DD/MM/YYYY or DD-MM-YYYY or YYYY-MM-DD)
 * into HTML input[type="date"] format (YYYY-MM-DD).
 */
function convertGstDateToISO(dateStr) {
  const s = cleanStr(dateStr);
  if (!s) return '';

  const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dmy) {
    const day = dmy[1].padStart(2, '0');
    const month = dmy[2].padStart(2, '0');
    const year = dmy[3];
    return `${year}-${month}-${day}`;
  }

  const ymd = s.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})/);
  if (ymd) {
    const year = ymd[1];
    const month = ymd[2].padStart(2, '0');
    const day = ymd[3].padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  return '';
}

function mapConstitution(rawCtb) {
  const lower = cleanStr(rawCtb).toLowerCase();
  if (!lower) return 'Proprietorship';
  if (lower.includes('proprietor')) return 'Proprietorship';
  if (lower.includes('partnership') || lower.includes('llp') || lower.includes('limited liability')) {
    return 'Partnership';
  }
  if (lower.includes('company') || lower.includes('corporation') || lower.includes('undertaking')) {
    return 'Company';
  }
  if (lower.includes('hindu undivided') || lower === 'huf') return 'HUF';
  if (lower.includes('society') || lower.includes('club')) return 'Society';
  if (lower.includes('trust')) return 'Trust';
  return 'Other';
}

function mapGstStatus(rawSts) {
  const lower = cleanStr(rawSts).toLowerCase();
  if (!lower || lower === 'active' || lower === 'provisional') return 'Active';
  if (lower.includes('suspend')) return 'Suspended';
  if (lower.includes('cancel') || lower.includes('close') || lower.includes('inact') || lower.includes('suo')) {
    return 'Closed';
  }
  return 'Active';
}

function mapRegType(rawDty) {
  const lower = cleanStr(rawDty).toLowerCase();
  if (lower.includes('comp')) return 'Composition';
  return 'Regular';
}

function formatGstAddress(pradr) {
  if (!pradr) return '';
  if (typeof pradr === 'string') return cleanStr(pradr);

  // Official GST Portal searchtp response stores formatted address string in `pradr.adr`
  const adrStr = cleanStr(pradr.adr);
  if (adrStr) {
    const parts = adrStr.split(',').map(p => cleanStr(p)).filter(Boolean);
    const seen = new Set();
    const deduped = [];
    for (const part of parts) {
      const key = part.toLowerCase().replace(/\s+/g, ' ');
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(part);
    }
    return deduped.join(', ');
  }

  const addr = pradr.addr || pradr;
  if (typeof addr === 'string') return cleanStr(addr);
  if (!addr || typeof addr !== 'object') return '';

  const rawParts = [
    cleanStr(addr.flno),
    cleanStr(addr.bno),
    cleanStr(addr.bnm),
    cleanStr(addr.st),
    cleanStr(addr.loc),
    cleanStr(addr.city),
    cleanStr(addr.dst),
  ].filter(Boolean);

  // Deduplicate adjacent/repeated segments case-insensitively
  const seen = new Set();
  const deduped = [];
  for (const part of rawParts) {
    const key = part.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(part);
  }

  const state = cleanStr(addr.stcd);
  const pin = cleanStr(addr.pncd);
  if (state && !seen.has(state.toLowerCase())) {
    deduped.push(pin ? `${state} - ${pin}` : state);
  } else if (pin) {
    deduped.push(pin);
  }

  return deduped.join(', ');
}

function stripJurisdictionalMarker(rawJur) {
  return cleanStr(
    String(rawJur || '').replace(/\(?\s*Jurisdictional\s+Office\s*\)?/gi, '')
  );
}

function extractShortJurisdiction(rawJur, preferredKeys = []) {
  const s = stripJurisdictionalMarker(rawJur);
  if (!s) return '';

  const segments = s.split(',').map(p => cleanStr(p)).filter(Boolean);
  for (const key of preferredKeys) {
    const re = new RegExp(`^${key}\\s*[-:]\\s*(.+)$`, 'i');
    const matched = segments.find(seg => re.test(seg));
    if (matched) {
      const val = cleanStr(matched.replace(re, '$1'));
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
      return colonDash ? cleanStr(colonDash[1]) : lastSeg;
    }
  }

  return segments[0] || s;
}

export function mapTaxpayerDetails(raw, requestedGstin) {
  const info = raw?.data || raw?.taxpayerInfo || raw || {};
  const gstin = cleanStr(info.gstin || requestedGstin).toUpperCase();
  const pan = gstin.length >= 12 ? gstin.substring(2, 12) : '';
  const legalName = cleanStr(info.lgnm);
  const tradeName = cleanStr(info.tradeNam) || legalName;
  const constitution = mapConstitution(info.ctb);
  const gstStatus = mapGstStatus(info.sts);
  const regType = mapRegType(info.dty);
  const filingFreq = regType === 'Composition' ? 'Quarterly' : undefined;
  const regDate = convertGstDateToISO(info.rgdt);
  const cancelDate = convertGstDateToISO(info.cxdt);
  const address = formatGstAddress(info.pradr);
  const rawStateJurisdiction = cleanStr(info.stj);
  const rawCentreJurisdiction = cleanStr(info.ctj);
  const sector = extractShortJurisdiction(rawStateJurisdiction, ['Sector', 'Ward', 'Circle', 'Jurisdiction']);
  const range = extractShortJurisdiction(rawCentreJurisdiction, ['Range', 'Division']);

  // GST Portal marks the taxpayer's Administrative Office by placing "(Jurisdictional Office)" in ctj or stj
  const isCenterAdmin = /jurisdictional\s+office/i.test(rawCentreJurisdiction);
  const isStateAdmin = /jurisdictional\s+office/i.test(rawStateJurisdiction);
  const jurisdictionType = isCenterAdmin
    ? 'Center'
    : isStateAdmin
      ? 'State'
      : (!sector && range ? 'Center' : 'State');

  return {
    gstin,
    pan,
    legalName,
    tradeName,
    constitution,
    rawConstitution: cleanStr(info.ctb),
    gstStatus,
    rawStatus: cleanStr(info.sts),
    regType,
    rawTaxpayerType: cleanStr(info.dty),
    filingFreq,
    regDate,
    cancelDate,
    address,
    sector,
    range,
    rawStateJurisdiction,
    rawCentreJurisdiction,
    jurisdictionType,
    einvoiceStatus: cleanStr(info.einvoiceStatus),
    nba: Array.isArray(info.nba) ? info.nba.map(cleanStr).filter(Boolean) : [],
  };
}

const MONTH_CANONICAL_MAP = {
  april: 'April', apr: 'April', '04': 'April',
  may: 'May', '05': 'May',
  june: 'June', jun: 'June', '06': 'June',
  july: 'July', jul: 'July', '07': 'July',
  august: 'August', aug: 'August', '08': 'August',
  september: 'September', sep: 'September', sept: 'September', '09': 'September',
  october: 'October', oct: 'October', '10': 'October',
  november: 'November', nov: 'November', '11': 'November',
  december: 'December', dec: 'December', '12': 'December',
  january: 'January', jan: 'January', '01': 'January',
  february: 'February', feb: 'February', '02': 'February',
  march: 'March', mar: 'March', '03': 'March',
};

function normalizeQuarterLabel(taxp) {
  const s = cleanStr(taxp).toLowerCase().replace(/\s+/g, '');
  if (!s) return null;
  if (s.includes('apr-jun') || s.includes('april-june') || s === 'q1' || s.includes('(q1)')) {
    return 'April-June (Q1)';
  }
  if (s.includes('jul-sep') || s.includes('july-sept') || s === 'q2' || s.includes('(q2)')) {
    return 'July-September (Q2)';
  }
  if (s.includes('oct-dec') || s.includes('october-dec') || s === 'q3' || s.includes('(q3)')) {
    return 'October-December (Q3)';
  }
  if (s.includes('jan-mar') || s.includes('january-mar') || s === 'q4' || s.includes('(q4)')) {
    return 'January-March (Q4)';
  }
  return null;
}

function normalizeMonthName(taxp) {
  const s = cleanStr(taxp).toLowerCase();
  if (!s) return null;
  if (MONTH_CANONICAL_MAP[s]) return MONTH_CANONICAL_MAP[s];
  // Handle MMYYYY such as "042024" or "04-2024"
  const mmyyyy = s.match(/^(0?[1-9]|1[0-2])[-/]?\d{4}$/);
  if (mmyyyy) {
    const mm = mmyyyy[1].padStart(2, '0');
    return MONTH_CANONICAL_MAP[mm] || null;
  }
  return null;
}

function normalizeReturnType(rtntype) {
  const raw = cleanStr(rtntype).toUpperCase().replace(/[\s_-]/g, '');
  if (!raw) return '';
  if (raw === 'GSTR1' || raw === 'GSTR1IFF') return 'GSTR1';
  return raw;
}

export function mapReturnFilingDetails(rawFiling, requestedFy = '') {
  const rows = Array.isArray(rawFiling)
    ? (Array.isArray(rawFiling[0]) ? rawFiling.flat() : rawFiling)
    : [];

  const reqStartYear = cleanStr(requestedFy).split('-')[0];
  const monthly = { GSTR1: {}, GSTR3B: {} };
  const quarterly = { GSTR1: {}, GSTR3B: {}, CMP08: {} };
  const annual = {};
  const records = [];

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;

    const rowFy = cleanStr(row.fy) || cleanStr(requestedFy);
    if (reqStartYear && rowFy && !rowFy.startsWith(reqStartYear)) {
      continue;
    }

    const rtntype = normalizeReturnType(row.rtntype || row.returnType);
    if (!rtntype) continue;

    const rawStatus = cleanStr(row.status) || 'Not Filed';
    const isFiled = rawStatus.toLowerCase() === 'filed';
    const dof = isFiled ? convertGstDateToISO(row.dof || row.dateOfFiling) : '';
    const arn = cleanStr(row.arn);
    const mof = cleanStr(row.mof || row.modeOfFiling);
    const rawPeriod = cleanStr(row.taxp || row.taxPeriod);

    const quarterLabel = normalizeQuarterLabel(rawPeriod);
    const monthName = quarterLabel ? null : normalizeMonthName(rawPeriod);
    const periodType = quarterLabel ? 'quarter' : monthName ? 'month' : 'annual';
    const period = quarterLabel || monthName || (rawPeriod || rowFy || 'Annual');

    const statusObj = {
      filed: isFiled,
      ...(dof ? { dof } : {}),
      ...(arn ? { arn } : {}),
      status: rawStatus,
    };

    records.push({
      rtntype,
      period,
      periodType,
      fy: rowFy,
      status: rawStatus,
      isFiled,
      ...(dof ? { dof } : {}),
      ...(arn ? { arn } : {}),
      ...(mof ? { mof } : {}),
    });

    if (rtntype === 'GSTR1') {
      if (monthName) monthly.GSTR1[monthName] = statusObj;
      else if (quarterLabel) quarterly.GSTR1[quarterLabel] = statusObj;
    } else if (rtntype === 'GSTR3B') {
      if (monthName) monthly.GSTR3B[monthName] = statusObj;
      else if (quarterLabel) quarterly.GSTR3B[quarterLabel] = statusObj;
    } else if (rtntype === 'CMP08') {
      if (quarterLabel) quarterly.CMP08[quarterLabel] = statusObj;
    } else if (rtntype === 'GSTR4X') {
      annual.GSTR4 = statusObj;
    } else if (rtntype === 'GSTR4') {
      if (!annual.GSTR4 && periodType !== 'quarter') {
        annual.GSTR4 = statusObj;
      }
    } else if (rtntype === 'GSTR9') {
      annual.GSTR9 = statusObj;
    } else if (rtntype === 'GSTR9C') {
      annual.GSTR9C = statusObj;
    }
  }

  return {
    records,
    monthly,
    quarterly,
    annual,
  };
}

function decodeBodyBuffer(buffer, encoding) {
  const enc = String(encoding || '').toLowerCase();
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(buffer);
    if (enc.includes('deflate')) return zlib.inflateSync(buffer);
    if (enc.includes('br') && typeof zlib.brotliDecompressSync === 'function') {
      return zlib.brotliDecompressSync(buffer);
    }
  } catch {
    // Fall back to raw buffer if decompression header was misleading
  }
  return buffer;
}

/**
 * Performs an HTTPS request against GST Portal using Node's native `https` module
 * with isolated connections (`agent: false`), explicit body draining, redirect tracking,
 * IPv4 preference (`family: 4`), and persistent cookie-jar merging.
 */
async function portalHttpsRequest({ url, method = 'GET', headers = {}, body = null, jar, redirectsLeft = 4 }) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const cookieHeader = jar && jar.size > 0 ? serializeCookieJar(jar) : '';
    const finalHeaders = {
      'User-Agent': BROWSER_USER_AGENT,
      'Accept-Language': 'en-US,en;q=0.9',
      'Connection': 'close',
      ...headers,
      ...(cookieHeader ? { 'Cookie': cookieHeader } : {}),
    };

    let bodyBuf = null;
    if (body !== null && body !== undefined) {
      bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf-8');
      finalHeaders['Content-Length'] = String(bodyBuf.length);
    }

    const req = https.request(
      {
        protocol: parsedUrl.protocol,
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || 443,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method,
        headers: finalHeaders,
        agent: false,
        family: 4,
      },
      (res) => {
        if (jar) {
          mergeCookiesFromArray(res.headers['set-cookie'], jar);
        }

        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', async () => {
          const status = res.statusCode || 0;
          const location = res.headers.location;
          if ([301, 302, 303, 307, 308].includes(status) && location && redirectsLeft > 0) {
            try {
              const nextUrl = new URL(location, parsedUrl).toString();
              const nextMethod = status === 307 || status === 308 ? method : 'GET';
              const nextBody = status === 307 || status === 308 ? body : null;
              const redirected = await portalHttpsRequest({
                url: nextUrl,
                method: nextMethod,
                headers,
                body: nextBody,
                jar,
                redirectsLeft: redirectsLeft - 1,
              });
              resolve(redirected);
            } catch (redirectErr) {
              reject(redirectErr);
            }
            return;
          }

          const rawBuf = Buffer.concat(chunks);
          const decodedBuf = decodeBodyBuffer(rawBuf, res.headers['content-encoding']);
          resolve({
            status,
            ok: status >= 200 && status < 300,
            headers: res.headers,
            buffer: decodedBuf,
          });
        });
        res.on('error', reject);
      }
    );

    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      const timeoutErr = new Error('Request timed out');
      timeoutErr.code = 'ETIMEDOUT';
      req.destroy(timeoutErr);
    });

    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function sendPortalConnectError(res, step, err, timeoutMsg, connectMsg) {
  const errCode = err?.code || err?.cause?.code || '';
  const isTimeout = errCode === 'ETIMEDOUT' || err?.name === 'AbortError';
  console.error(`GST Portal Request Error (${step}):`, {
    code: errCode,
    message: err?.message,
    cause: err?.cause,
  });
  return res.status(502).json({
    error: isTimeout
      ? timeoutMsg
      : `${connectMsg}${errCode ? ` (${errCode})` : ''}. Check internet or use Open GST Portal.`,
    code: isTimeout ? 'PORTAL_TIMEOUT' : 'PORTAL_CONNECT_ERROR',
    detailCode: errCode || undefined,
  });
}

/**
 * GET /api/gst/captcha
 * Fetches an official GST portal CAPTCHA image and preserves its session cookies server-side
 * so the human user can enter the CAPTCHA directly in the Clientify UI.
 */
export const getGstCaptcha = async (req, res) => {
  pruneExpiredSessions();

  const jar = new Map();
  let step = 'init_searchtp';
  try {
    // 1. Initialize GST Portal search session cookies & fully drain response
    await portalHttpsRequest({
      url: GST_SEARCH_PAGE_URL,
      method: 'GET',
      headers: {
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      jar,
    });

    // 2. Fetch live CAPTCHA image bound to that session
    step = 'fetch_captcha';
    const captchaRes = await portalHttpsRequest({
      url: `${GST_CAPTCHA_URL}?rnd=${Math.random()}`,
      method: 'GET',
      headers: {
        'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        'Referer': GST_SEARCH_PAGE_URL,
      },
      jar,
    });

    if (!captchaRes.ok) {
      console.error('GST Captcha HTTP Error:', { status: captchaRes.status, headers: captchaRes.headers });
      return res.status(502).json({
        error: `GST Portal returned HTTP ${captchaRes.status} while loading CAPTCHA.`,
        code: 'PORTAL_UNAVAILABLE',
      });
    }

    const contentType = String(captchaRes.headers['content-type'] || '').toLowerCase();
    const buffer = captchaRes.buffer;

    const isPng = buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    const isJpeg = buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isGif = buffer.length > 4 && buffer.slice(0, 3).toString('ascii') === 'GIF';

    if (!contentType.includes('image') && !isPng && !isJpeg && !isGif) {
      return res.status(502).json({
        error: 'GST Portal did not return a valid CAPTCHA image. Please try again or use Search Taxpayer on gst.gov.in.',
        code: 'INVALID_CAPTCHA_IMAGE',
      });
    }

    const mimeType = contentType.includes('image/') ? contentType.split(';')[0] : 'image/png';
    const sessionId = crypto.randomUUID();
    gstSessions.set(sessionId, { jar, createdAt: Date.now() });

    return res.status(200).json({
      sessionId,
      captchaImage: `data:${mimeType};base64,${buffer.toString('base64')}`,
    });
  } catch (err) {
    return sendPortalConnectError(
      res,
      step,
      err,
      'GST Portal timed out while loading CAPTCHA. Please try again.',
      'Unable to connect to GST Portal right now'
    );
  }
};

function consumeValidatedLookupParams(req, res) {
  pruneExpiredSessions();

  const cleanGstin = String(req.body?.gstin || '').trim().toUpperCase();
  const cleanCaptcha = String(req.body?.captcha || '').trim();
  const sessionId = String(req.body?.sessionId || '').trim();

  if (cleanGstin.length !== 15 || !/^[0-9]{2}[A-Z0-9]{13}$/.test(cleanGstin)) {
    res.status(400).json({
      error: 'Please enter a valid 15-character GSTIN before fetching.',
      code: 'INVALID_GSTIN',
    });
    return null;
  }

  if (!cleanCaptcha) {
    res.status(400).json({
      error: 'Please enter the CAPTCHA characters shown in the image.',
      code: 'CAPTCHA_REQUIRED',
    });
    return null;
  }

  const session = gstSessions.get(sessionId);
  if (!session || Date.now() - session.createdAt > SESSION_TTL_MS) {
    gstSessions.delete(sessionId);
    res.status(400).json({
      error: 'CAPTCHA session expired. A new CAPTCHA is required.',
      code: 'SESSION_EXPIRED',
    });
    return null;
  }

  // Consume one-time CAPTCHA session immediately so retries never reuse stale cookies
  gstSessions.delete(sessionId);
  return { cleanGstin, cleanCaptcha, session };
}

function parseAndCheckPortalResponse(portalRes, cleanGstin, res) {
  const responseText = portalRes.buffer.toString('utf-8');
  let parsed;
  try {
    parsed = responseText ? JSON.parse(responseText) : {};
  } catch {
    res.status(502).json({
      error: 'GST Portal returned an unexpected non-JSON response. Please refresh CAPTCHA and retry.',
      code: 'PORTAL_PARSE_ERROR',
    });
    return null;
  }

  const portalErrCode = cleanStr(parsed?.errorCode || parsed?.error?.error_cd);
  const portalMsg = cleanStr(parsed?.message || parsed?.error?.message);

  if (
    portalErrCode === 'SWEB_9000' ||
    /captcha/i.test(portalMsg) ||
    /invalid security code/i.test(portalMsg)
  ) {
    res.status(400).json({
      error: portalMsg || 'Incorrect CAPTCHA entered. Please enter the new CAPTCHA.',
      code: 'INVALID_CAPTCHA',
      errorCode: portalErrCode || undefined,
    });
    return null;
  }

  if (
    portalErrCode === 'SWEB_9014' ||
    portalErrCode === 'SWEB_9032' ||
    portalErrCode === 'SWEB_9035' ||
    /no record|not found|invalid gstin|does not exist/i.test(portalMsg)
  ) {
    res.status(404).json({
      error: portalMsg || `No taxpayer record found on GST Portal for ${cleanGstin}.`,
      code: 'NOT_FOUND',
      errorCode: portalErrCode || undefined,
    });
    return null;
  }

  if (portalErrCode || parsed?.status === 0 || !portalRes.ok) {
    res.status(400).json({
      error: portalMsg || `GST Portal rejected request (${portalErrCode || `HTTP ${portalRes.status}`}).`,
      code: portalErrCode || 'PORTAL_ERROR',
    });
    return null;
  }

  return parsed;
}

async function resolvePortalFinYear(cleanGstin, cleanFy) {
  const startYear = cleanStr(cleanFy).split('-')[0];
  if (!startYear) return cleanFy;

  try {
    const tempJar = new Map();
    const res = await portalHttpsRequest({
      url: `${GST_DROPDOWN_FY_URL}?gstin=${encodeURIComponent(cleanGstin)}`,
      method: 'GET',
      headers: {
        'Accept': 'application/json, text/plain, */*',
        'Referer': GST_SEARCH_PAGE_URL,
      },
      jar: tempJar,
    });
    if (!res.ok) return cleanFy;
    const parsed = JSON.parse(res.buffer.toString('utf-8') || '{}');
    const items = Array.isArray(parsed?.data) ? parsed.data : [];
    const match = items.find(
      item =>
        String(item?.year || '').startsWith(startYear) ||
        String(item?.value || '').startsWith(startYear)
    );
    return cleanStr(match?.value) || cleanFy;
  } catch {
    return cleanFy;
  }
}

/**
 * POST /api/gst/lookup
 * Submits GSTIN + human-solved CAPTCHA to the official GST Portal search API
 * and returns both raw and Clientify-normalized fields.
 */
export const lookupGstin = async (req, res) => {
  const validated = consumeValidatedLookupParams(req, res);
  if (!validated) return;
  const { cleanGstin, cleanCaptcha, session } = validated;

  try {
    const portalRes = await portalHttpsRequest({
      url: GST_TAXPAYER_URL,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json;charset=UTF-8',
        'Accept': 'application/json, text/plain, */*',
        'Origin': GST_PORTAL_BASE,
        'Referer': GST_SEARCH_PAGE_URL,
      },
      body: JSON.stringify({
        gstin: cleanGstin,
        captcha: cleanCaptcha,
      }),
      jar: session.jar,
    });

    const parsed = parseAndCheckPortalResponse(portalRes, cleanGstin, res);
    if (!parsed) return;

    const info = parsed?.data || parsed?.taxpayerInfo || parsed;
    if (!info || (!info.lgnm && !info.gstin)) {
      return res.status(404).json({
        error: `No taxpayer details returned by GST Portal for ${cleanGstin}.`,
        code: 'NOT_FOUND',
      });
    }

    const mapped = mapTaxpayerDetails(parsed, cleanGstin);
    return res.status(200).json({
      raw: info,
      mapped,
    });
  } catch (err) {
    return sendPortalConnectError(
      res,
      'lookup',
      err,
      'GST Portal timed out while fetching taxpayer details. Please refresh CAPTCHA and retry.',
      'Unable to reach GST Portal right now'
    );
  }
};

/**
 * POST /api/gst/returns
 * Submits GSTIN + Financial Year + human-solved CAPTCHA to the official GST Portal
 * `taxpayerReturnDetails` endpoint and returns parsed return statuses across returns.
 */
export const lookupGstinReturns = async (req, res) => {
  const cleanFy = cleanStr(req.body?.fy);
  if (!cleanFy) {
    return res.status(400).json({
      error: 'Financial Year (fy) is required to fetch return filing status.',
      code: 'FY_REQUIRED',
    });
  }

  const validated = consumeValidatedLookupParams(req, res);
  if (!validated) return;
  const { cleanGstin, cleanCaptcha, session } = validated;

  try {
    const portalFy = await resolvePortalFinYear(cleanGstin, cleanFy);
    const portalRes = await portalHttpsRequest({
      url: GST_RETURN_DETAILS_URL,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json;charset=UTF-8',
        'Accept': 'application/json, text/plain, */*',
        'Origin': GST_PORTAL_BASE,
        'Referer': GST_SEARCH_PAGE_URL,
      },
      body: JSON.stringify({
        gstin: cleanGstin,
        captcha: cleanCaptcha,
        fy: portalFy,
      }),
      jar: session.jar,
    });

    const parsed = parseAndCheckPortalResponse(portalRes, cleanGstin, res);
    if (!parsed) return;

    const mapped = mapReturnFilingDetails(parsed?.filingStatus, cleanFy);
    return res.status(200).json({
      gstin: cleanGstin,
      fy: cleanFy,
      portalFy,
      noRecords: mapped.records.length === 0,
      ...mapped,
    });
  } catch (err) {
    return sendPortalConnectError(
      res,
      'returns_lookup',
      err,
      'GST Portal timed out while fetching return filing details. Please refresh CAPTCHA and retry.',
      'Unable to reach GST Portal right now'
    );
  }
};
