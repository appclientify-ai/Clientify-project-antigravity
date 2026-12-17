import React, { useMemo, useRef, useState } from 'react';
import { Client, LitigationCategory, LitigationStatus } from '../types';
import { api } from '../services/api';
import {
  ParsedLitigationData,
  parseLitigationDocumentText,
} from '../shared/gstPortalParser';
import {
  archiveLitigationDocToGoogleVault,
  deleteFileFromDrive,
  getGoogleDriveAccessToken,
  getGoogleVaultSettingsLocal,
} from '../services/googleWorkspace';
import { toast } from 'sonner';
import FaIcon from './FaIcon';

export interface LitigationSyncApplyPayload {
  matchedClientId?: string;
  docKind?: 'Notice' | 'Order';
  formType?: string;
  referenceNo?: string;
  arn?: string;
  din?: string;
  filingNo?: string;
  oioRefNo?: string;
  oioDate?: string;
  section?: string;
  taxPeriod?: string;
  issuingAuthority?: string;
  issuedDate?: string;
  dueDate?: string;
  filedDate?: string;
  hearingDate?: string;
  orderDate?: string;
  taxAmount?: number;
  interestAmount?: number;
  penaltyAmount?: number;
  totalDemandAmount?: number;
  preDepositAmount?: number;
  suggestedStatus?: LitigationStatus;
  activeDocType?: 'Notice' | 'Order';
  activeDocData?: string;
  activeDocName?: string;
  activeDocDriveId?: string;
  activeDocDriveUrl?: string;
  activeDocGmailId?: string;
  activeDocGmailUrl?: string;
  activeDocGmailAccount?: string;
  activeDocSavedAt?: string;
  noticeDocClearedForOrder?: boolean;
}

interface LitigationPortalSyncPanelProps {
  category: LitigationCategory;
  client?: Client | null;
  clients: Client[];
  existingDocType?: 'Notice' | 'Order';
  existingDocName?: string;
  existingDocDriveId?: string;
  onApply: (payload: LitigationSyncApplyPayload) => void;
  onClose: () => void;
}

export const LitigationPortalSyncPanel: React.FC<LitigationPortalSyncPanelProps> = ({
  category,
  client,
  clients,
  existingDocType,
  existingDocName,
  existingDocDriveId,
  onApply,
  onClose,
}) => {
  const isGoogleLinked = Boolean(getGoogleDriveAccessToken());
  const vaultSettings = getGoogleVaultSettingsLocal();
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const htmlInputRef = useRef<HTMLInputElement>(null);

  const [docStageOverride, setDocStageOverride] = useState<'Auto' | 'Notice' | 'Order'>('Auto');
  const [isParsingPdf, setIsParsingPdf] = useState(false);
  const [pdfDataUrl, setPdfDataUrl] = useState('');
  const [pdfFileName, setPdfFileName] = useState('');
  const [rawText, setRawText] = useState('');
  const [parsed, setParsed] = useState<ParsedLitigationData | null>(null);
  const [saveToGoogleVault, setSaveToGoogleVault] = useState<boolean>(isGoogleLinked);
  const [isApplying, setIsApplying] = useState(false);
  const [showPass, setShowPass] = useState(true);

  const parserHint = category === 'Appeal' ? 'Appeal' : 'Notice';
  const effectiveDocType: 'Notice' | 'Order' =
    docStageOverride === 'Auto' ? parsed?.docKind || 'Notice' : docStageOverride;

  const matchedClient = useMemo(() => {
    const g = (parsed?.gstin || '').trim().toUpperCase();
    if (!g) return client || null;
    return (
      clients.find(
        c => (c.gstProfile?.gstin || '').trim().toUpperCase() === g
      ) ||
      client ||
      null
    );
  }, [parsed?.gstin, clients, client]);

  const portalUsername = matchedClient?.gstProfile?.username || '';
  const portalPassword = matchedClient?.gstProfile?.password || '';
  const gstinLabel = parsed?.gstin || matchedClient?.gstProfile?.gstin || '';

  const copyText = (value: string, label: string) => {
    if (!value) {
      toast.error(`${label} is not saved for this client yet`);
      return;
    }
    navigator.clipboard.writeText(value);
    toast.success(`${label} copied to clipboard`);
  };

  const openGstPortal = () => {
    if (portalUsername) {
      navigator.clipboard.writeText(portalUsername).catch(() => {});
    }
    window.open('https://services.gst.gov.in/services/login', '_blank', 'noopener,noreferrer');
    toast.info(
      category === 'Appeal'
        ? 'GST Portal opened. Go to Services -> User Services -> My Applications -> Download Notice / Appeal / APL-04 Order PDF.'
        : 'GST Portal opened. Go to Services -> User Services -> View Additional Notices / Orders -> Download Notice or Order PDF.'
    );
  };

  const readFileAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read selected file'));
      reader.readAsDataURL(file);
    });

  const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 15 * 1024 * 1024) {
      toast.error('PDF file size must be under 15MB');
      return;
    }

    setIsParsingPdf(true);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setPdfDataUrl(dataUrl);
      setPdfFileName(file.name);

      try {
        const res = await api.parseLitigationPdf(dataUrl, file.name, category);
        setParsed(res.parsed);
        if (res.textPreview && !rawText) {
          setRawText(res.textPreview);
        }
        const detected = docStageOverride === 'Auto' ? res.parsed.docKind : docStageOverride;
        toast.success(
          detected === 'Order'
            ? `Order Copy parsed (${res.parsed.formType || 'Order'}). Notice copy will be replaced on Apply.`
            : `Notice Copy parsed (${res.parsed.formType || 'Notice'}). Review fields and click Apply.`
        );
      } catch (err: any) {
        toast.warning(err?.message || 'PDF attached, but auto-extraction could not read all text.');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to read PDF file');
    } finally {
      setIsParsingPdf(false);
    }
  };

  const handleParseText = (inputText?: string) => {
    const src = (inputText !== undefined ? inputText : rawText).trim();
    if (!src) {
      toast.error('Paste GST Portal Notice / Appeal / Order text or upload HTML first');
      return;
    }
    const result = parseLitigationDocumentText(src, parserHint);
    setParsed(result);
    toast.success(
      `Extracted ${result.docKind}${result.formType ? ` (${result.formType})` : ''}${
        result.referenceNo ? ` • Ref ${result.referenceNo}` : ''
      }`
    );
  };

  const handleHtmlUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = ev => {
      const content = String(ev.target?.result || '');
      setRawText(content);
      handleParseText(content);
    };
    reader.readAsText(file);
  };

  const handleApplyToForm = async () => {
    if (!parsed && !pdfDataUrl) {
      toast.error('Upload a Notice/Order PDF or extract copied Portal text first');
      return;
    }

    setIsApplying(true);
    try {
      const payload: LitigationSyncApplyPayload = {
        matchedClientId: matchedClient?.id,
        docKind: effectiveDocType,
        formType: parsed?.formType || undefined,
        referenceNo: parsed?.referenceNo || undefined,
        arn: parsed?.arn || undefined,
        din: parsed?.din || undefined,
        filingNo: parsed?.filingNo || undefined,
        oioRefNo: parsed?.oioRefNo || undefined,
        oioDate: parsed?.oioDate || undefined,
        section: parsed?.section || undefined,
        taxPeriod: parsed?.taxPeriod || undefined,
        issuingAuthority: parsed?.issuingAuthority || undefined,
        issuedDate: parsed?.issuedDate || undefined,
        dueDate: parsed?.dueDate || undefined,
        filedDate: parsed?.filedDate || undefined,
        hearingDate: parsed?.hearingDate || undefined,
        orderDate: parsed?.orderDate || undefined,
        taxAmount: parsed?.taxAmount,
        interestAmount: parsed?.interestAmount,
        penaltyAmount: parsed?.penaltyAmount,
        totalDemandAmount: parsed?.totalDemandAmount,
        preDepositAmount: parsed?.preDepositAmount,
        suggestedStatus: parsed?.suggestedStatus as LitigationStatus | undefined,
      };

      const isReplacingNoticeWithOrder =
        effectiveDocType === 'Order' && existingDocType === 'Notice';

      if (pdfDataUrl) {
        payload.activeDocType = effectiveDocType;
        payload.activeDocData = pdfDataUrl;
        payload.activeDocName = pdfFileName || `${effectiveDocType}_${Date.now()}.pdf`;
        payload.activeDocSavedAt = new Date().toISOString();
        if (effectiveDocType === 'Order') {
          payload.noticeDocClearedForOrder = Boolean(isReplacingNoticeWithOrder || existingDocName);
        }

        if (saveToGoogleVault && isGoogleLinked) {
          const archived = await archiveLitigationDocToGoogleVault({
            dataUrl: pdfDataUrl,
            fileName: payload.activeDocName,
            gstin: gstinLabel,
            clientName: matchedClient?.tradeName || matchedClient?.legalName || parsed?.tradeName || 'Client',
            category,
            docType: effectiveDocType,
            formType: payload.formType,
            referenceNo: payload.referenceNo,
            arn: payload.arn,
            previousNoticeDriveId:
              effectiveDocType === 'Order' ? existingDocDriveId : undefined,
          });
          payload.activeDocDriveId = archived.driveId;
          payload.activeDocDriveUrl = archived.driveUrl;
          payload.activeDocGmailId = archived.gmailId;
          payload.activeDocGmailUrl = archived.gmailUrl;
          payload.activeDocGmailAccount = archived.gmailAccount;
          if (archived.savedAt) payload.activeDocSavedAt = archived.savedAt;
          if (archived.warnings.length > 0) {
            toast.warning(archived.warnings[0]);
          } else if (archived.driveUrl || archived.gmailUrl) {
            toast.success('Document archived to Gmail & Google Drive Vault');
          }
        } else if (effectiveDocType === 'Order' && existingDocDriveId) {
          const del = await deleteFileFromDrive(existingDocDriveId, { interactive: false });
          if (del.deleted) {
            toast.info('Prior Notice PDF deleted from Google Drive.');
          }
        }
      }

      onApply(payload);
      toast.success(
        effectiveDocType === 'Order' && pdfDataUrl
          ? 'Order Copy applied & prior Notice PDF cleared!'
          : 'Extracted Notice / Appeal fields applied to form!'
      );
      onClose();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to apply synced document');
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div className="bg-gradient-to-br from-indigo-50/90 via-white to-slate-50 border border-indigo-200 rounded-2xl p-4 shadow-sm space-y-4">
      {/* Header & Portal Launch */}
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-indigo-100">
        <div>
          <h4 className="text-xs font-extrabold text-indigo-950 flex items-center gap-2 uppercase tracking-wider">
            <span className="w-6 h-6 rounded-lg bg-indigo-600 text-white flex items-center justify-center text-[11px]">
              <FaIcon className="fas fa-bolt" />
            </span>
            GST Portal Login & Notice / Order PDF Sync
          </h4>
          <p className="text-[11px] text-slate-600 mt-1">
            Login on GST Portal with your CAPTCHA, download the Notice or Order PDF (or copy portal text), and drop it here.
            Uploading an <span className="font-bold text-emerald-700">Order PDF</span> automatically deletes the prior Notice copy.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-slate-400 hover:text-slate-600 text-xs font-semibold px-2 py-1 rounded-lg hover:bg-slate-100"
        >
          Close
        </button>
      </div>

      {/* Step 1: Portal Credentials & Navigation */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="text-[11px] text-slate-700 flex flex-wrap items-center gap-2">
          <span className="font-bold text-slate-800">1. GST Portal:</span>
          {portalUsername ? (
            <>
              <span className="px-2 py-0.5 rounded bg-slate-100 font-mono text-slate-800">
                ID: {portalUsername}
              </span>
              <button
                type="button"
                onClick={() => copyText(portalUsername, 'Portal Username')}
                className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-[10px] font-bold text-slate-700"
              >
                <FaIcon className="fas fa-copy mr-1" />Copy ID
              </button>
            </>
          ) : (
            <span className="text-slate-400 italic">No portal ID saved on selected client</span>
          )}
          {portalPassword && (
            <>
              <span className="px-2 py-0.5 rounded bg-slate-100 font-mono text-slate-800">
                Pass: {showPass ? portalPassword : '••••••••'}
              </span>
              <button
                type="button"
                onClick={() => setShowPass(s => !s)}
                className="px-1.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-[10px] text-slate-600"
                title={showPass ? 'Hide password' : 'Show password'}
              >
                <FaIcon className={`fas ${showPass ? 'fa-eye-slash' : 'fa-eye'}`} />
              </button>
              <button
                type="button"
                onClick={() => copyText(portalPassword, 'Portal Password')}
                className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-[10px] font-bold text-slate-700"
              >
                <FaIcon className="fas fa-key mr-1" />Copy Pass
              </button>
            </>
          )}
        </div>
        <button
          type="button"
          onClick={openGstPortal}
          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold shadow-sm transition-colors flex items-center gap-1.5"
        >
          <FaIcon className="fas fa-external-link-alt text-[10px]" />
          Open GST Portal Login
        </button>
      </div>

      {/* Step 2: Upload PDF + Paste Portal Text */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {/* 2A: PDF Upload */}
        <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-slate-800">
              2A. Upload Notice / Order PDF
            </span>
            <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg text-[10px] font-bold">
              {(['Auto', 'Notice', 'Order'] as const).map(mode => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setDocStageOverride(mode)}
                  className={`px-2 py-0.5 rounded-md transition-all ${
                    docStageOverride === mode
                      ? mode === 'Order'
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  {mode === 'Auto' ? 'Auto-Detect' : mode}
                </button>
              ))}
            </div>
          </div>

          <input
            ref={pdfInputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={handlePdfUpload}
          />
          <button
            type="button"
            onClick={() => pdfInputRef.current?.click()}
            disabled={isParsingPdf}
            className="w-full py-3 px-3 rounded-xl border-2 border-dashed border-indigo-200 hover:border-indigo-400 bg-indigo-50/40 hover:bg-indigo-50 text-indigo-800 text-xs font-bold transition-all flex flex-col items-center justify-center gap-1"
          >
            {isParsingPdf ? (
              <>
                <FaIcon className="fas fa-circle-notch fa-spin text-indigo-600" />
                <span>Extracting Notice / Order PDF fields...</span>
              </>
            ) : pdfFileName ? (
              <>
                <FaIcon className="fas fa-file-pdf text-rose-500 text-sm" />
                <span className="truncate max-w-full">{pdfFileName}</span>
                <span className="text-[10px] text-indigo-600 font-semibold">Click to change PDF</span>
              </>
            ) : (
              <>
                <FaIcon className="fas fa-cloud-upload-alt text-indigo-500 text-sm" />
                <span>Drop / Upload DRC-01, DRC-07, ASMT, APL-01 or APL-04 PDF</span>
              </>
            )}
          </button>

          {effectiveDocType === 'Order' && (existingDocType === 'Notice' || existingDocName) && (
            <div className="text-[10px] bg-amber-50 border border-amber-200 text-amber-800 px-2.5 py-1.5 rounded-lg flex items-center gap-1.5 font-semibold">
              <FaIcon className="fas fa-trash-alt text-amber-600" />
              <span>
                Prior Notice copy ({existingDocName || 'Notice PDF'}) will be automatically deleted on Apply.
              </span>
            </div>
          )}

          <label className="flex items-center justify-between text-[11px] text-slate-600 pt-1">
            <span className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={saveToGoogleVault}
                disabled={!isGoogleLinked}
                onChange={e => setSaveToGoogleVault(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600"
              />
              <span>Save active PDF to Gmail & Drive Vault</span>
            </span>
            {!isGoogleLinked && (
              <span className="text-[10px] text-amber-600 font-semibold">Connect in Settings</span>
            )}
            {isGoogleLinked && vaultSettings.archiveEmail && (
              <span className="text-[10px] text-emerald-700 font-semibold truncate max-w-[140px]">
                {vaultSettings.archiveEmail}
              </span>
            )}
          </label>
        </div>

        {/* 2B: Paste Portal Text / HTML */}
        <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-slate-800">
              2B. Or Paste Portal Table / Notice Text
            </span>
            <input
              ref={htmlInputRef}
              type="file"
              accept=".html,.htm,.txt"
              className="hidden"
              onChange={handleHtmlUpload}
            />
            <button
              type="button"
              onClick={() => htmlInputRef.current?.click()}
              className="text-[10px] font-bold text-indigo-600 hover:underline"
            >
              Load .HTML
            </button>
          </div>
          <textarea
            value={rawText}
            onChange={e => setRawText(e.target.value)}
            rows={3}
            placeholder="Paste text copied from GST Portal (Reference ID, ARN, DIN, Dates, Tax/Penalty, Order Summary)..."
            className="w-full px-2.5 py-2 text-[11px] font-mono bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
          />
          <button
            type="button"
            onClick={() => handleParseText()}
            className="w-full py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-[11px] font-bold transition-colors"
          >
            <FaIcon className="fas fa-magic mr-1.5" />Extract Fields from Text
          </button>
        </div>
      </div>

      {/* Step 3: Parsed Preview & Apply */}
      {parsed && (
        <div className="bg-white border border-emerald-200 rounded-xl p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase ${
                  effectiveDocType === 'Order'
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {effectiveDocType} Copy
              </span>
              {parsed.formType && (
                <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[10px] font-bold">
                  {parsed.formType}
                </span>
              )}
              {matchedClient && (
                <span className="text-[11px] font-bold text-slate-700">
                  Client: {matchedClient.tradeName || matchedClient.legalName}
                </span>
              )}
            </div>
            <span className="text-[10px] font-bold text-slate-500">
              Suggested Status: <span className="text-indigo-700">{parsed.suggestedStatus}</span>
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] bg-slate-50 p-2.5 rounded-lg border border-slate-100">
            <div>
              <span className="text-[10px] text-slate-400 block">Ref No / Order ID</span>
              <span className="font-mono font-bold text-slate-800">{parsed.referenceNo || '—'}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">ARN</span>
              <span className="font-mono font-bold text-slate-800">{parsed.arn || '—'}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">DIN / RFN</span>
              <span className="font-mono font-bold text-slate-800 truncate block" title={parsed.din}>
                {parsed.din || '—'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">Total Demand</span>
              <span className="font-bold text-rose-700">
                {parsed.totalDemandAmount !== undefined
                  ? `₹${parsed.totalDemandAmount.toLocaleString('en-IN')}`
                  : '—'}
              </span>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={handleApplyToForm}
              disabled={isApplying}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-colors flex items-center gap-1.5"
            >
              {isApplying ? (
                <FaIcon className="fas fa-circle-notch fa-spin" />
              ) : (
                <FaIcon className="fas fa-check-double" />
              )}
              <span>
                {effectiveDocType === 'Order'
                  ? 'Apply Order Details & Delete Notice PDF'
                  : 'Apply Extracted Details to Form'}
              </span>
            </button>
          </div>
        </div>
      )}

      {!parsed && pdfDataUrl && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={handleApplyToForm}
            disabled={isApplying}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-sm"
          >
            Attach {effectiveDocType} PDF to Form
          </button>
        </div>
      )}
    </div>
  );
};
