import { extractPdfTextWithLayout } from './gst.controller.js';
import {
  buildItPdfPasswordCandidates,
  inferItCategoryFromPan,
  normalizeAssessmentYear,
  normalizeItDateToISO,
  parseItAuditFormText,
  parseItFiledFormsMultiFy,
  parseItFiledReturnsMultiAy,
  parseItrDocumentText,
} from '../../../shared/itPortalParser.js';

const cleanStr = (val) => String(val ?? '').trim();

/**
 * POST /api/it/parse-document
 * Parses uploaded Income Tax PDF documents (ITR-V, ITR Acknowledgement, Intimation u/s 143(1))
 * using layout-aware PDF extraction. Supports optional PDF password for protected CPC PDFs.
 */
export const parseItrDocumentPdf = async (req, res) => {
  const rawBase64 = cleanStr(req.body?.base64);
  const password = cleanStr(req.body?.password);
  if (!rawBase64) {
    return res.status(400).json({ error: 'PDF content is required.' });
  }

  try {
    const cleanB64 = rawBase64.includes('base64,')
      ? rawBase64.split('base64,')[1]
      : rawBase64;
    const buffer = Buffer.from(cleanB64, 'base64');
    if (buffer.length === 0) {
      return res.status(400).json({ error: 'Uploaded PDF is empty or corrupted.' });
    }

    const extractedText = await extractPdfTextWithLayout(buffer, password || undefined);
    const parsed = parseItrDocumentText(extractedText);

    return res.status(200).json({
      parsed,
      textPreview: extractedText.slice(0, 1200),
    });
  } catch (err) {
    const msg = String(err?.message || '');
    const isPasswordIssue =
      err?.name === 'PasswordException' ||
      /password/i.test(msg);

    console.error('[IT Document Parse Error]:', err);
    return res.status(422).json({
      error: isPasswordIssue
        ? 'This IT PDF is password protected (usually lowercase PAN + DDMMYYYY DOB). Enter the PDF password to extract details.'
        : msg || 'Unable to parse Income Tax PDF text. You can still attach it directly.',
      code: isPasswordIssue ? 'PDF_PASSWORD_REQUIRED' : 'IT_PDF_PARSE_ERROR',
    });
  }
};

async function tryParsePdfBase64WithCandidates(base64Str, fileName, pan, dob) {
  if (!base64Str) return null;
  const cleanB64 = String(base64Str).includes('base64,') ? String(base64Str).split('base64,')[1] : String(base64Str);
  const buffer = Buffer.from(cleanB64, 'base64');
  if (!buffer.length) return null;
  const tries = [undefined, ...buildItPdfPasswordCandidates(pan, dob)];
  for (const pwd of tries) {
    try {
      const text = await extractPdfTextWithLayout(buffer, pwd);
      if (text) return text;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

/**
 * POST /api/it/normalize-sync
 * Normalizes step-by-step Income Tax Portal data (My Profile, Bank Account,
 * Multi-AY Filed Returns + ITR PDF, and Tax Audit / Audited Balance Sheet Forms)
 * extracted via Chrome/Edge Extension.
 */
export const normalizeItSyncPayload = async (req, res) => {
  try {
    const ext = req.body?.extracted && typeof req.body.extracted === 'object' ? req.body.extracted : req.body || {};
    const fb = req.body?.fallbackInput && typeof req.body.fallbackInput === 'object' ? req.body.fallbackInput : {};

    const profParsed = ext.profileText ? parseItrDocumentText(ext.profileText) : {};
    const pan = cleanStr(ext.pan || profParsed.pan || fb.pan).toUpperCase();
    const dob = normalizeItDateToISO(ext.dob || profParsed.dob || fb.dob || '');

    let returnPdfParsed = {};
    if (ext.returnPdfBase64) {
      const pdfText = await tryParsePdfBase64WithCandidates(
        ext.returnPdfBase64,
        ext.returnPdfFileName || 'ITR_Ack.pdf',
        pan,
        dob
      );
      if (pdfText) returnPdfParsed = parseItrDocumentText(pdfText);
    }

    const rawByAy = ext.returnPdfsByAy && typeof ext.returnPdfsByAy === 'object' ? ext.returnPdfsByAy : {};
    const returnPdfsByAy = {};
    for (const [declAy, docObj] of Object.entries(rawByAy)) {
      if (!docObj?.base64) continue;
      let verifiedAy = '';
      try {
        const txt = await tryParsePdfBase64WithCandidates(
          docObj.base64,
          docObj.fileName || `ITR_${declAy}.pdf`,
          pan,
          dob
        );
        if (txt) {
          const p = parseItrDocumentText(txt);
          if (p.assessmentYear) verifiedAy = normalizeAssessmentYear(p.assessmentYear);
        }
      } catch {}
      const targetKey = verifiedAy || normalizeAssessmentYear(docObj.ay || declAy);
      if (!targetKey) continue;
      returnPdfsByAy[targetKey] = {
        base64: docObj.base64,
        fileName: docObj.fileName || `ITR_${targetKey}.pdf`,
        parsedAy: verifiedAy || targetKey,
      };
    }

    const returnPdfParsedAy = returnPdfParsed.assessmentYear
      ? normalizeAssessmentYear(returnPdfParsed.assessmentYear)
      : '';
    const returnPdfAy =
      returnPdfParsedAy ||
      normalizeAssessmentYear(ext.returnPdfAy || '') ||
      Object.keys(returnPdfsByAy)[0] ||
      '';

    let auditPdfParsed = {};
    if (ext.auditPdfBase64) {
      const auditText = await tryParsePdfBase64WithCandidates(
        ext.auditPdfBase64,
        ext.auditPdfFileName || 'Audit_Form.pdf',
        pan,
        dob
      );
      if (auditText) auditPdfParsed = parseItAuditFormText(auditText, ext.auditPdfFileName || '');
    }

    const domRows = Array.isArray(ext.filedReturns) ? ext.filedReturns : [];
    const textRows = ext.filedReturnsText ? parseItFiledReturnsMultiAy(ext.filedReturnsText) : [];
    const byAy = new Map();
    for (const row of [...domRows, ...textRows]) {
      const ay = normalizeAssessmentYear(row.assessmentYear || row.ay || '');
      if (!ay) continue;
      const prev = byAy.get(ay) || {};
      byAy.set(ay, {
        assessmentYear: ay,
        itrForm: cleanStr(row.itrForm || prev.itrForm),
        acknowledgementNo: cleanStr(row.acknowledgementNo || row.ackNo || prev.acknowledgementNo),
        filingDate: normalizeItDateToISO(row.filingDate || prev.filingDate || ''),
        refundStatus: cleanStr(row.refundStatus || prev.refundStatus || 'N/A') || 'N/A',
        portalStatus: cleanStr(row.portalStatus || prev.portalStatus || 'Filed'),
        convertToFiled: true,
      });
    }
    if (returnPdfParsed.assessmentYear) {
      const ay = normalizeAssessmentYear(returnPdfParsed.assessmentYear);
      const prev = byAy.get(ay) || {};
      byAy.set(ay, {
        assessmentYear: ay,
        itrForm: cleanStr(returnPdfParsed.itrForm || prev.itrForm),
        acknowledgementNo: cleanStr(returnPdfParsed.acknowledgementNo || prev.acknowledgementNo),
        filingDate: normalizeItDateToISO(returnPdfParsed.filingDate || prev.filingDate || ''),
        refundStatus: cleanStr(returnPdfParsed.refundStatus || prev.refundStatus || 'N/A') || 'N/A',
        portalStatus: prev.portalStatus || 'Filed',
        convertToFiled: true,
      });
    }

    const domFormRows = Array.isArray(ext.filedForms) ? ext.filedForms : [];
    const textFormRows = ext.filedFormsText ? parseItFiledFormsMultiFy(ext.filedFormsText) : [];
    const mergedForms = [...domFormRows, ...textFormRows].map((f) => ({
      assessmentYear: normalizeAssessmentYear(f.assessmentYear || ''),
      fy: cleanStr(f.fy),
      formType: cleanStr(f.formType),
      acknowledgementNo: cleanStr(f.acknowledgementNo || f.ackNo),
      filingDate: normalizeItDateToISO(f.filingDate || ''),
      status: cleanStr(f.status || 'Filed'),
    }));
    if (auditPdfParsed.formType || auditPdfParsed.acknowledgementNo) {
      mergedForms.unshift({
        assessmentYear: auditPdfParsed.assessmentYear || '',
        fy: auditPdfParsed.fy || '',
        formType: auditPdfParsed.formType || '',
        acknowledgementNo: auditPdfParsed.acknowledgementNo || '',
        filingDate: auditPdfParsed.filingDate || '',
        caName: auditPdfParsed.caName || '',
        udin: auditPdfParsed.udin || '',
        status: 'Filed',
      });
    }

    const sortedReturns = Array.from(byAy.values()).sort((a, b) =>
      b.assessmentYear.localeCompare(a.assessmentYear)
    );
    const latestItrForm = sortedReturns[0]?.itrForm || returnPdfParsed.itrForm || profParsed.itrForm || '';

    const normalizedProfile = {
      pan,
      legalName: cleanStr(ext.legalName || profParsed.legalName || returnPdfParsed.legalName),
      fatherName: cleanStr(ext.fatherName || profParsed.fatherName || returnPdfParsed.fatherName),
      dob: dob || returnPdfParsed.dob || '',
      mobile: cleanStr(ext.mobile || profParsed.mobile || returnPdfParsed.mobile).replace(/\D/g, '').slice(-10),
      email: cleanStr(ext.email || profParsed.email || returnPdfParsed.email).toLowerCase(),
      address: cleanStr(ext.address || profParsed.address || returnPdfParsed.address),
      category: cleanStr(ext.category || profParsed.category || (pan ? inferItCategoryFromPan(pan) : 'Individual')),
      itrForm: latestItrForm,
      bankDetails: ext.bankDetails?.accountNo ? ext.bankDetails : profParsed.bankDetails || returnPdfParsed.bankDetails,
    };

    return res.status(200).json({
      data: {
        profile: normalizedProfile,
        filedReturns: sortedReturns,
        returnPdfBase64: ext.returnPdfBase64 || '',
        returnPdfFileName: ext.returnPdfFileName || '',
        returnPdfAy,
        returnPdfParsedAy,
        returnPdfsByAy,
        filedForms: mergedForms,
        auditPdfBase64: ext.auditPdfBase64 || '',
        auditPdfFileName: ext.auditPdfFileName || '',
        balanceSheetPdfBase64: ext.balanceSheetPdfBase64 || ext.auditPdfBase64 || '',
        balanceSheetPdfFileName: ext.balanceSheetPdfFileName || ext.auditPdfFileName || '',
        warnings: Array.isArray(ext.warnings) ? ext.warnings : [],
      },
    });
  } catch (err) {
    console.error('[Normalize IT Sync Error]:', err);
    return res.status(500).json({ error: err?.message || 'Failed to normalize IT Portal sync payload.' });
  }
};
