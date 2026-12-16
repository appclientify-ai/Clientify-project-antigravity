import { Client, ITProfile, RefundStatus } from '../types';
import { api } from './api';
import {
  archiveItDocToGoogleVault,
  downloadCertificateFromDrive,
  fetchGmailAttachmentAsDataUrl,
  fetchItGmailMessages,
  getGoogleDriveAccessToken,
  hasGoogleDriveScope,
  RawGmailMessage,
} from './googleWorkspace';
import {
  buildItPdfPasswordCandidates,
  extractPan,
  ParsedItDocumentData,
  ParsedItEmailResult,
  parseItEmailMessage,
  parseItPrefillOrItrJson,
  parseItrDocumentText,
  stripItHtmlToText,
} from '../shared/itPortalParser';

const ITR_FILING_STORAGE_KEY = 'clientify_itr_filing_data_v2';

export interface ItMailSyncCandidate {
  mail: RawGmailMessage;
  parsed: ParsedItEmailResult;
  matchedClient?: Client;
  pdfAttachment?: {
    attachmentId: string;
    filename: string;
    mimeType: string;
  };
}

export interface ItSyncApplySummary {
  totalMailsScanned: number;
  matchedMails: number;
  returnsUpdated: number;
  clientsAdded: number;
  pdfsDownloaded: number;
  updatedItems: Array<{
    clientId: string;
    clientName: string;
    pan: string;
    ay: string;
    itrForm?: string;
    ackNo?: string;
    filingDate?: string;
    hasPdf: boolean;
  }>;
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Unable to read file: ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Unable to read text file: ${file.name}`));
    reader.readAsText(file);
  });
}

/**
 * Parses an uploaded Income Tax document (ITR-V / Ack PDF, 26AS/AIS PDF,
 * e-Portal Prefill/ITR JSON, or saved Ctrl+S Portal HTML).
 * Automatically tries known PAN+DOB passwords when `clientsForUnlock` or `fallbackPasswords` are given.
 */
export async function parseItUploadedFile(
  file: File,
  pdfPassword?: string,
  options?: { fallbackPasswords?: string[]; clientsForUnlock?: Client[] }
): Promise<{
  parsed: ParsedItDocumentData;
  dataUrl?: string;
  fileName: string;
  isPdf: boolean;
  isJson: boolean;
  unlockedWith?: string;
}> {
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.json') || file.type.includes('json')) {
    const text = await readFileAsText(file);
    const jsonObj = JSON.parse(text);
    const parsed = parseItPrefillOrItrJson(jsonObj);
    return {
      parsed,
      fileName: file.name,
      isPdf: false,
      isJson: true,
    };
  }

  const dataUrl = await readFileAsDataUrl(file);
  if (lowerName.endsWith('.pdf') || file.type.includes('pdf')) {
    const tryList: Array<string | undefined> = [];
    if (pdfPassword && pdfPassword.trim()) {
      tryList.push(pdfPassword.trim());
    } else {
      tryList.push(undefined);
      const namePan = extractPan(file.name);
      if (namePan && options?.clientsForUnlock) {
        const matched = options.clientsForUnlock.find(
          c => (c.itProfile?.pan || c.pan || '').toUpperCase() === namePan
        );
        const dob = matched?.itProfile?.dob || matched?.dob;
        if (dob) {
          buildItPdfPasswordCandidates(namePan, dob).forEach(p => tryList.push(p));
        }
      }
      if (Array.isArray(options?.fallbackPasswords)) {
        options.fallbackPasswords.forEach(p => p && tryList.push(p));
      }
    }

    const uniqueTries = Array.from(new Set(tryList));
    let lastErr: any;
    for (const candidatePass of uniqueTries) {
      try {
        const res = await api.parseItrDocumentPdf(dataUrl, file.name, candidatePass);
        return {
          parsed: res.parsed,
          dataUrl,
          fileName: file.name,
          isPdf: true,
          isJson: false,
          unlockedWith: candidatePass,
        };
      } catch (err: any) {
        lastErr = err;
        const msg = String(err?.message || '').toLowerCase();
        if (!msg.includes('password')) {
          throw err;
        }
      }
    }
    throw lastErr || new Error('PDF is password protected.');
  }

  const plainText = await readFileAsText(file);
  const readable = lowerName.endsWith('.html') || lowerName.endsWith('.htm')
    ? stripItHtmlToText(plainText)
    : plainText;
  return {
    parsed: parseItrDocumentText(readable),
    fileName: file.name,
    isPdf: false,
    isJson: false,
  };
}

export function findItClientByPanOrName(
  clients: Client[],
  pan?: string,
  name?: string
): Client | undefined {
  const cleanPan = (pan || '').trim().toUpperCase();
  if (cleanPan) {
    const exactPan = clients.find(
      c =>
        c.itProfile?.pan?.toUpperCase() === cleanPan ||
        c.pan?.toUpperCase() === cleanPan ||
        c.gstProfile?.pan?.toUpperCase() === cleanPan ||
        (c.gstProfile?.gstin && c.gstProfile.gstin.substring(2, 12).toUpperCase() === cleanPan)
    );
    if (exactPan) return exactPan;
  }

  const cleanName = (name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (cleanName && cleanName.length >= 4) {
    return clients.find(c => {
      const l = (c.legalName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const t = (c.tradeName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      return (l && (l === cleanName || l.includes(cleanName) || cleanName.includes(l))) ||
             (t && (t === cleanName || t.includes(cleanName)));
    });
  }
  return undefined;
}

/**
 * Ensures an IT Client exists or enriches missing IT Profile details cleanly without overwriting existing edits.
 */
export async function upsertItClientFromParsedData(
  parsed: Partial<ParsedItDocumentData>,
  existingClients: Client[],
  options?: { allowCreate?: boolean }
): Promise<{ client: Client; created: boolean }> {
  const cleanPan = (parsed.pan || '').trim().toUpperCase();
  const matched = findItClientByPanOrName(existingClients, cleanPan, parsed.legalName);

  const validItr = parsed.itrForm && ['ITR-1', 'ITR-2', 'ITR-3', 'ITR-4'].includes(parsed.itrForm)
    ? (parsed.itrForm as ITProfile['itrFiled'])
    : undefined;

  if (matched) {
    const prevIt: Partial<ITProfile> = matched.itProfile || {};
    const mergedIt: ITProfile = {
      ...prevIt,
      pan: prevIt.pan || cleanPan,
      username: prevIt.username || cleanPan,
      category: prevIt.category || parsed.category || 'Individual',
      fatherName: prevIt.fatherName || parsed.fatherName || '',
      dob: prevIt.dob || parsed.dob || matched.dob || '',
      natureOfWork: (prevIt.natureOfWork || parsed.natureOfWork || 'Business') as any,
      employmentType: prevIt.employmentType || 'Private',
      businessName: prevIt.businessName || matched.tradeName || parsed.legalName || '',
      itrFiled: prevIt.itrFiled || validItr || 'ITR-1',
      stakeholders: prevIt.stakeholders || matched.gstProfile?.stakeholders || [],
    };

    const needsSave =
      !matched.itProfile ||
      (!prevIt.fatherName && parsed.fatherName) ||
      (!prevIt.dob && parsed.dob) ||
      (!matched.mobile && parsed.mobile) ||
      (!matched.email && parsed.email) ||
      (!matched.address && parsed.address) ||
      (!matched.bankDetails?.accountNo && parsed.bankDetails?.accountNo);

    if (!needsSave) {
      return { client: matched, created: false };
    }

    const updatedPayload: Partial<Client> = {
      ...matched,
      legalName: matched.legalName || parsed.legalName || cleanPan,
      mobile: matched.mobile || parsed.mobile || '',
      email: matched.email || parsed.email || '',
      address: matched.address || parsed.address || '',
      dob: matched.dob || parsed.dob || '',
      pan: matched.pan || cleanPan,
      bankDetails: matched.bankDetails?.accountNo ? matched.bankDetails : parsed.bankDetails,
      itProfile: mergedIt,
    };

    const saved = await api.saveClient(updatedPayload);
    return { client: saved, created: false };
  }

  if (options?.allowCreate === false) {
    throw new Error(`No matching IT Client found for PAN ${cleanPan || 'unknown'}.`);
  }

  const newClientPayload: Partial<Client> = {
    legalName: parsed.legalName || cleanPan || 'IT Assessee',
    tradeName: parsed.tradeName || parsed.legalName || '',
    mobile: parsed.mobile || '',
    email: parsed.email || '',
    address: parsed.address || '',
    dob: parsed.dob || '',
    pan: cleanPan,
    status: 'Active',
    bankDetails: parsed.bankDetails || { bankName: '', accountNo: '', ifsc: '' },
    itProfile: {
      pan: cleanPan,
      username: cleanPan,
      password: '',
      category: parsed.category || 'Individual',
      fatherName: parsed.fatherName || '',
      dob: parsed.dob || '',
      natureOfWork: (parsed.natureOfWork || 'Salaried') as any,
      employmentType: 'Private',
      businessName: parsed.tradeName || parsed.legalName || '',
      itrFiled: validItr || 'ITR-1',
      stakeholders: [],
    },
    remarks: 'Auto-added via Income Tax Sync',
  };

  const saved = await api.saveClient(newClientPayload);
  return { client: saved, created: true };
}

/**
 * Fetches recent Income Tax emails (ITR-V, Ack, 143(1), Refund) from Gmail.
 */
export async function scanItMailboxCandidates(params: {
  clients: Client[];
  panFilter?: string;
  lookbackDays?: number;
  interactive?: boolean;
}): Promise<{ candidates: ItMailSyncCandidate[]; totalScanned: number }> {
  const mails = await fetchItGmailMessages({
    panFilter: params.panFilter,
    lookbackDays: params.lookbackDays,
    maxResults: 60,
    interactive: params.interactive,
  });

  const candidates: ItMailSyncCandidate[] = [];
  for (const mail of mails) {
    const parsed = parseItEmailMessage({
      subject: mail.subject,
      bodyText: mail.bodyText,
      bodyHtml: mail.bodyHtml,
      from: mail.from,
      dateHeader: mail.dateHeader,
      internalDate: mail.internalDate,
      attachments: mail.attachments,
    });

    if (parsed.emailType === 'OTHER' && !parsed.pan && !parsed.acknowledgementNo) {
      continue;
    }

    const matchedClient = findItClientByPanOrName(params.clients, parsed.pan, parsed.assesseeName);
    const pdfAtt = mail.attachments.find(a => a.filename.toLowerCase().endsWith('.pdf'));

    candidates.push({
      mail,
      parsed,
      matchedClient,
      pdfAttachment: pdfAtt
        ? { attachmentId: pdfAtt.attachmentId, filename: pdfAtt.filename, mimeType: pdfAtt.mimeType || 'application/pdf' }
        : undefined,
    });
  }

  return { candidates, totalScanned: mails.length };
}

/**
 * Saves a filed ITR return record (plus optional downloaded PDF & Drive archive) into `clientify_itr_filing_data_v2`.
 */
export async function saveSyncedItrReturnEntry(params: {
  client: Client;
  ay: string;
  filingDate?: string;
  ackNo?: string;
  itrForm?: string;
  refundStatus?: RefundStatus;
  itrFile?: string;
  itrFileName?: string;
  syncedFrom?: string;
  existingEntry?: Record<string, any>;
}): Promise<Record<string, any>> {
  let driveId: string | undefined = params.existingEntry?.itrDriveId;
  let driveUrl: string | undefined = params.existingEntry?.itrDriveUrl;
  let driveWarnings: string[] = [];

  if (params.itrFile) {
    try {
      const vaultRes = await archiveItDocToGoogleVault({
        dataUrl: params.itrFile,
        fileName: params.itrFileName || `${params.client.itProfile?.pan || params.client.legalName}_AY_${params.ay}_ITR.pdf`,
        pan: params.client.itProfile?.pan || params.client.pan || '',
        clientName: params.client.legalName || params.client.tradeName || 'IT Client',
        ay: params.ay,
        docKind: 'ITR',
        ackNo: params.ackNo,
      });
      if (vaultRes.driveId) driveId = vaultRes.driveId;
      if (vaultRes.driveUrl) driveUrl = vaultRes.driveUrl;
      if (Array.isArray(vaultRes.warnings) && vaultRes.warnings.length > 0) {
        driveWarnings = vaultRes.warnings;
      }
    } catch (err: any) {
      driveWarnings = [err?.message || 'Google Drive upload skipped; stored in App Vault.'];
    }
  }

  const nextEntry = {
    ...(params.existingEntry || {}),
    filed: true,
    prepared: false,
    date: params.filingDate || params.existingEntry?.date || new Date().toISOString().split('T')[0],
    refundStatus: params.refundStatus && params.refundStatus !== 'N/A'
      ? params.refundStatus
      : (params.existingEntry?.refundStatus || 'N/A'),
    ackNo: params.ackNo || params.existingEntry?.ackNo,
    itrForm: params.itrForm || params.existingEntry?.itrForm || params.client.itProfile?.itrFiled,
    ...(params.itrFile ? { itrFile: params.itrFile } : {}),
    ...(params.itrFileName ? { itrFileName: params.itrFileName } : {}),
    ...(driveId ? { itrDriveId: driveId } : {}),
    ...(driveUrl ? { itrDriveUrl: driveUrl } : {}),
    syncedFrom: params.syncedFrom || 'gmail',
  };

  await api.patchAppData(ITR_FILING_STORAGE_KEY, {
    [`data.${params.ay}.${params.client.id}`]: nextEntry,
  });

  return { ...nextEntry, _driveWarnings: driveWarnings };
}

/**
 * Auto-syncs Income Tax Returns from Gmail (downloading ITR-V PDFs and optionally adding missing clients).
 */
export async function syncSelectedItCandidates(params: {
  candidates: ItMailSyncCandidate[];
  clients: Client[];
  defaultAY: string;
  existingFilingData?: Record<string, Record<string, any>>;
  autoCreateMissingClients?: boolean;
  downloadPdfs?: boolean;
}): Promise<ItSyncApplySummary> {
  let workingClients = [...params.clients];
  let returnsUpdated = 0;
  let clientsAdded = 0;
  let pdfsDownloaded = 0;
  const updatedItems: ItSyncApplySummary['updatedItems'] = [];

  for (const item of params.candidates) {
    let client = item.matchedClient || findItClientByPanOrName(workingClients, item.parsed.pan, item.parsed.assesseeName);
    let pdfDataUrl: string | undefined;
    let pdfParsedFromAttachment: ParsedItDocumentData | undefined;

    if (params.downloadPdfs !== false && item.pdfAttachment) {
      try {
        pdfDataUrl = await fetchGmailAttachmentAsDataUrl(
          item.mail.id,
          item.pdfAttachment.attachmentId,
          item.pdfAttachment.mimeType || 'application/pdf'
        );
        pdfsDownloaded++;

        // Try extracting deeper ITR-V details (Name, Father Name, DOB, Address, Ack, AY)
        try {
          const passwordGuess =
            item.parsed.pan && (item.parsed.dob || client?.dob || client?.itProfile?.dob)
              ? (() => {
                  const dobIso = item.parsed.dob || client?.dob || client?.itProfile?.dob || '';
                  const m = dobIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
                  return m ? `${item.parsed.pan.toLowerCase()}${m[3]}${m[2]}${m[1]}` : undefined;
                })()
              : undefined;
          const res = await api.parseItrDocumentPdf(pdfDataUrl, item.pdfAttachment.filename, passwordGuess);
          pdfParsedFromAttachment = res.parsed;
        } catch {
          // Email text parsing alone is still usable if PDF is password-locked
        }
      } catch {
        // Proceed with return status update even if attachment download failed
      }
    }

    const mergedInfo: Partial<ParsedItDocumentData> = {
      pan: pdfParsedFromAttachment?.pan || item.parsed.pan,
      legalName: pdfParsedFromAttachment?.legalName || item.parsed.assesseeName,
      fatherName: pdfParsedFromAttachment?.fatherName || item.parsed.fatherName,
      dob: pdfParsedFromAttachment?.dob || item.parsed.dob,
      mobile: pdfParsedFromAttachment?.mobile || item.parsed.mobile,
      email: pdfParsedFromAttachment?.email || item.parsed.email,
      address: pdfParsedFromAttachment?.address || item.parsed.address,
      category: pdfParsedFromAttachment?.category || item.parsed.category,
      itrForm: pdfParsedFromAttachment?.itrForm || item.parsed.itrForm,
      bankDetails: pdfParsedFromAttachment?.bankDetails,
    };

    if (!client) {
      if (!params.autoCreateMissingClients || (!mergedInfo.pan && !mergedInfo.legalName)) {
        continue;
      }
      const res = await upsertItClientFromParsedData(mergedInfo, workingClients, { allowCreate: true });
      client = res.client;
      if (res.created) {
        clientsAdded++;
        workingClients = [client, ...workingClients];
      }
    } else if (pdfParsedFromAttachment) {
      // Enrich missing PAN fields on existing client cleanly
      const enriched = await upsertItClientFromParsedData(mergedInfo, workingClients, { allowCreate: false });
      client = enriched.client;
    }

    const targetAy =
      pdfParsedFromAttachment?.assessmentYear ||
      item.parsed.assessmentYear ||
      params.defaultAY;
    const ackNo = pdfParsedFromAttachment?.acknowledgementNo || item.parsed.acknowledgementNo;
    const filingDate = pdfParsedFromAttachment?.filingDate || item.parsed.eventDate;
    const itrForm = pdfParsedFromAttachment?.itrForm || item.parsed.itrForm;
    const refundStatus = (item.parsed.refundStatus || pdfParsedFromAttachment?.refundStatus || 'N/A') as RefundStatus;

    const existingEntry = params.existingFilingData?.[targetAy]?.[client.id];

    await saveSyncedItrReturnEntry({
      client,
      ay: targetAy,
      filingDate,
      ackNo,
      itrForm,
      refundStatus,
      itrFile: pdfDataUrl,
      itrFileName: item.pdfAttachment?.filename,
      syncedFrom: 'gmail',
      existingEntry,
    });

    returnsUpdated++;
    updatedItems.push({
      clientId: client.id,
      clientName: client.legalName || client.tradeName || mergedInfo.pan || 'Client',
      pan: client.itProfile?.pan || mergedInfo.pan || '',
      ay: targetAy,
      itrForm,
      ackNo,
      filingDate,
      hasPdf: Boolean(pdfDataUrl),
    });
  }

  return {
    totalMailsScanned: params.candidates.length,
    matchedMails: params.candidates.length,
    returnsUpdated,
    clientsAdded,
    pdfsDownloaded,
    updatedItems,
  };
}

/**
 * Triggers clean browser file download from either stored Base64 Data URL or Google Drive.
 */
export async function downloadStoredItFile(params: {
  dataUrl?: string;
  driveId?: string;
  driveUrl?: string;
  fileName: string;
}): Promise<void> {
  let finalDataUrl = params.dataUrl;
  if (!finalDataUrl && params.driveId) {
    finalDataUrl = await downloadCertificateFromDrive(params.driveId);
  }
  if (finalDataUrl) {
    const a = document.createElement('a');
    a.href = finalDataUrl;
    a.download = params.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return;
  }
  if (params.driveUrl) {
    window.open(params.driveUrl, '_blank', 'noopener,noreferrer');
    return;
  }
  throw new Error('No downloadable file or Drive link is attached yet.');
}
