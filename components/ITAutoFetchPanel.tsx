import React, { useEffect, useRef, useState } from 'react';
import { Client } from '../types';
import { api } from '../services/api';
import {
  ALL_GOOGLE_SCOPES,
  connectGoogleWithScopes,
  fetchGmailAttachmentAsDataUrl,
  fetchItGmailMessages,
  getGoogleAccessToken,
  getGoogleVaultSettingsLocal,
  hasGoogleScope,
  RawGmailMessage,
} from '../services/googleWorkspace';
import {
  buildItPdfPasswordCandidates,
  ParsedItDocumentData,
  parseItEmailMessage,
  parseItrDocumentText,
} from '../shared/itPortalParser';
import { parseItUploadedFile } from '../services/itMailSyncService';
import { toast } from 'sonner';

export interface ItAutoFetchApplyPayload {
  parsed: ParsedItDocumentData;
  itrPdfDataUrl?: string;
  itrPdfFileName?: string;
}

interface ITAutoFetchPanelProps {
  pan?: string;
  dob?: string;
  username?: string;
  password?: string;
  clients?: Client[];
  defaultMode?: 'file' | 'gmail' | 'portal';
  autoStartProfileFetchKey?: number;
  onApply: (payload: ItAutoFetchApplyPayload) => void;
  onClose?: () => void;
}

export const ITAutoFetchPanel: React.FC<ITAutoFetchPanelProps> = ({
  pan = '',
  dob = '',
  username = '',
  password = '',
  clients = [],
  defaultMode = 'file',
  autoStartProfileFetchKey = 0,
  onApply,
  onClose,
}) => {
  const [activeMode, setActiveMode] = useState<'file' | 'gmail' | 'portal'>(defaultMode);
  const autoApplyOnExtResultRef = useRef(false);
  const onApplyRef = useRef(onApply);
  onApplyRef.current = onApply;
  const lastAutoTriggerKeyRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const portalHtmlInputRef = useRef<HTMLInputElement>(null);

  const [pdfPassword, setPdfPassword] = useState('');
  const [lastFile, setLastFile] = useState<File | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [isParsingFile, setIsParsingFile] = useState(false);

  const [isScanningGmail, setIsScanningGmail] = useState(false);
  const [gmailResults, setGmailResults] = useState<
    Array<{ mail: RawGmailMessage; parsed: ReturnType<typeof parseItEmailMessage> }>
  >([]);
  const [busyMailId, setBusyMailId] = useState<string | null>(null);

  const [pastedText, setPastedText] = useState('');
  const [previewResult, setPreviewResult] = useState<ItAutoFetchApplyPayload | null>(null);
  const [extBusy, setExtBusy] = useState(false);
  const [extStage, setExtStage] = useState('');

  const cleanPan = (pan || '').trim().toUpperCase();

  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      if (event.source !== window || !event.data || typeof event.data !== 'object') return;
      const msg = event.data;
      if (msg.type === 'CLIENTIFY_EXTENSION_IT_PROGRESS') {
        setExtBusy(true);
        setExtStage(msg.stageMessage || 'Fetching from Income Tax Portal...');
      } else if (msg.type === 'CLIENTIFY_EXTENSION_IT_ERROR') {
        setExtBusy(false);
        setExtStage('');
        toast.error(msg.error || 'IT Portal extension fetch failed.');
      } else if (msg.type === 'CLIENTIFY_EXTENSION_IT_RESULT' && msg.extracted) {
        setExtBusy(true);
        setExtStage('Normalizing Profile & Multi-AY Returns...');
        try {
          const resp = await api.normalizeItPortalSync(msg.extracted, { pan: cleanPan, dob });
          const d = resp?.data || {};
          const rawB64 = d.returnPdfBase64 ? String(d.returnPdfBase64).trim() : '';
          const pdfDataUrl = rawB64
            ? rawB64.startsWith('data:')
              ? rawB64
              : `data:application/pdf;base64,${rawB64}`
            : undefined;
          const payload: ItAutoFetchApplyPayload = {
            parsed: {
              pan: d.profile?.pan || cleanPan,
              legalName: d.profile?.legalName || '',
              tradeName: '',
              fatherName: d.profile?.fatherName || '',
              dob: d.profile?.dob || '',
              aadhaarLinked: d.profile?.aadhaarLinked,
              aadhaarStatus: d.profile?.aadhaarStatus || '',
              aadhaarNumber: d.profile?.aadhaarNumber || '',
              mobile: d.profile?.mobile || '',
              email: d.profile?.email || '',
              address: d.profile?.address || '',
              category: d.profile?.category || 'Individual',
              itrForm: d.profile?.itrForm || d.filedReturns?.[0]?.itrForm || '',
              natureOfWork: d.profile?.natureOfWork || '',
              employmentType: d.profile?.employmentType || '',
              assessmentYear: d.filedReturns?.[0]?.assessmentYear || '',
              acknowledgementNo: d.filedReturns?.[0]?.acknowledgementNo || '',
              filingDate: d.filedReturns?.[0]?.filingDate || '',
              filedStatus: (d.filedReturns?.length || 0) > 0,
              refundStatus: d.filedReturns?.[0]?.refundStatus || 'N/A',
              bankDetails: d.profile?.bankDetails,
              filedReturns: d.filedReturns || [],
            } as any,
            itrPdfDataUrl: pdfDataUrl,
            itrPdfFileName: d.returnPdfFileName || undefined,
          };
          setPreviewResult(payload);
          toast.success(
            `Fetched IT Profile${d.filedReturns?.length ? ` + ${d.filedReturns.length} Filed AY(s)` : ''} via Extension!`
          );
          if (autoApplyOnExtResultRef.current && (payload.parsed.legalName || payload.parsed.pan || payload.parsed.mobile || payload.parsed.email)) {
            autoApplyOnExtResultRef.current = false;
            onApplyRef.current(payload);
          }
        } catch (err: any) {
          toast.error(err?.message || 'Failed to parse extension IT extraction.');
        } finally {
          setExtBusy(false);
          setExtStage('');
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [cleanPan, dob]);

  const handleExtensionStepFetch = (
    modeType: 'open' | 'active',
    stepScope: 'profile' | 'all' = 'all',
    autoApplyOnSuccess: boolean = false
  ) => {
    const autoLogout = localStorage.getItem('clientify_it_auto_logout') !== 'false';
    const isProfileOnly = stepScope === 'profile';
    autoApplyOnExtResultRef.current = autoApplyOnSuccess;
    setExtBusy(true);
    setExtStage(
      modeType === 'open'
        ? isProfileOnly
          ? 'Opening Income Tax Portal for Profile Only Fetch... Log in cleanly; Name, DOB, Father Name, Mobile, Email, Address & Bank will auto-fill.'
          : 'Opening Income Tax Portal... Complete login/OTP; Extension will fetch Profile & Filed Returns automatically.'
        : isProfileOnly
          ? 'Fetching Profile & Bank Details from active logged-in IT Portal tab...'
          : 'Scanning open logged-in Income Tax Portal tab step by step...'
    );
    window.postMessage(
      {
        type: modeType === 'open' ? 'CLIENTIFY_EXTENSION_OPEN_IT_LOGIN' : 'CLIENTIFY_EXTENSION_START_IT_SYNC',
        payload: {
          pan: cleanPan,
          username: username || cleanPan,
          password: password || '',
          dob: dob || '',
          stepMode: isProfileOnly ? 'profile' : 'all',
          steps: isProfileOnly
            ? { profile: true, returns: false, audit: false, logout: autoLogout }
            : { profile: true, returns: true, audit: true, logout: autoLogout },
          autoLogoutAfterSync: autoLogout,
        },
      },
      '*'
    );
  };

  useEffect(() => {
    setActiveMode(defaultMode);
  }, [defaultMode]);

  useEffect(() => {
    if (autoStartProfileFetchKey > 0 && autoStartProfileFetchKey !== lastAutoTriggerKeyRef.current) {
      lastAutoTriggerKeyRef.current = autoStartProfileFetchKey;
      setActiveMode('portal');
      if (cleanPan.length === 10) {
        handleExtensionStepFetch('open', 'profile', true);
      }
    }
  }, [autoStartProfileFetchKey, cleanPan]);

  const handleFileProcess = async (file: File, passOverride?: string) => {
    setLastFile(file);
    setIsParsingFile(true);
    setNeedsPassword(false);
    try {
      const fallbackPasswords = buildItPdfPasswordCandidates(cleanPan, dob);
      const res = await parseItUploadedFile(file, passOverride ?? (pdfPassword || undefined), {
        fallbackPasswords,
        clientsForUnlock: clients,
      });
      const payload: ItAutoFetchApplyPayload = {
        parsed: res.parsed,
        itrPdfDataUrl: res.isPdf ? res.dataUrl : undefined,
        itrPdfFileName: res.isPdf ? res.fileName : undefined,
      };
      setPreviewResult(payload);
      toast.success(
        `Extracted IT details for ${res.parsed.legalName || res.parsed.pan || file.name}${
          res.unlockedWith ? ' (auto-unlocked)' : ''
        }!`
      );
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.toLowerCase().includes('password')) {
        setNeedsPassword(true);
        toast.warning('PDF is password protected. Enter password (lowercase PAN + DDMMYYYY) and click Unlock.');
      } else {
        toast.error(msg || 'Failed to parse selected IT document');
      }
    } finally {
      setIsParsingFile(false);
    }
  };

  const handleScanGmail = async () => {
    setIsScanningGmail(true);
    try {
      if (!getGoogleAccessToken() || !hasGoogleScope('gmail.readonly')) {
        const settings = getGoogleVaultSettingsLocal();
        await connectGoogleWithScopes(
          ALL_GOOGLE_SCOPES,
          'consent',
          settings.monitoredEmail || undefined
        );
      }

      const mails = await fetchItGmailMessages({
        panFilter: cleanPan.length === 10 ? cleanPan : undefined,
        lookbackDays: 180,
        maxResults: 40,
        interactive: true,
      });

      const items = mails
        .map(mail => ({
          mail,
          parsed: parseItEmailMessage({
            subject: mail.subject,
            bodyText: mail.bodyText,
            bodyHtml: mail.bodyHtml,
            from: mail.from,
            dateHeader: mail.dateHeader,
            internalDate: mail.internalDate,
            attachments: mail.attachments,
          }),
        }))
        .filter(x => x.parsed.emailType !== 'OTHER' || x.parsed.pan || x.parsed.acknowledgementNo);

      setGmailResults(items);
      if (items.length === 0) {
        toast.info(
          cleanPan
            ? `No Income Tax / ITR emails found in Gmail for PAN ${cleanPan}.`
            : 'No Income Tax / ITR emails found in Gmail.'
        );
      } else {
        toast.success(`Found ${items.length} Income Tax mail(s) in Gmail.`);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Unable to scan Gmail for IT emails');
    } finally {
      setIsScanningGmail(false);
    }
  };

  const handlePickGmailItem = async (item: {
    mail: RawGmailMessage;
    parsed: ReturnType<typeof parseItEmailMessage>;
  }) => {
    setBusyMailId(item.mail.id);
    try {
      let mergedParsed: ParsedItDocumentData = {
        pan: item.parsed.pan,
        legalName: item.parsed.assesseeName,
        tradeName: '',
        fatherName: item.parsed.fatherName,
        dob: item.parsed.dob,
        mobile: item.parsed.mobile,
        email: item.parsed.email,
        address: item.parsed.address,
        category: item.parsed.category,
        itrForm: item.parsed.itrForm,
        assessmentYear: item.parsed.assessmentYear,
        acknowledgementNo: item.parsed.acknowledgementNo,
        filingDate: item.parsed.eventDate,
        filedStatus: item.parsed.emailType === 'ITR_FILED' || item.parsed.emailType === 'ITR_VERIFIED',
        refundStatus: item.parsed.refundStatus,
        natureOfWork: item.parsed.itrForm === 'ITR-1' ? 'Salaried' : 'Business',
      };

      let pdfDataUrl: string | undefined;
      let pdfFileName: string | undefined;
      const pdfAtt = item.mail.attachments.find(a => a.filename.toLowerCase().endsWith('.pdf'));

      if (pdfAtt) {
        try {
          pdfDataUrl = await fetchGmailAttachmentAsDataUrl(
            item.mail.id,
            pdfAtt.attachmentId,
            pdfAtt.mimeType || 'application/pdf'
          );
          pdfFileName = pdfAtt.filename;
          const pdfRes = await api.parseItrDocumentPdf(
            pdfDataUrl,
            pdfAtt.filename,
            pdfPassword || undefined
          );
          mergedParsed = {
            ...mergedParsed,
            pan: pdfRes.parsed.pan || mergedParsed.pan,
            legalName: pdfRes.parsed.legalName || mergedParsed.legalName,
            fatherName: pdfRes.parsed.fatherName || mergedParsed.fatherName,
            dob: pdfRes.parsed.dob || mergedParsed.dob,
            mobile: pdfRes.parsed.mobile || mergedParsed.mobile,
            email: pdfRes.parsed.email || mergedParsed.email,
            address: pdfRes.parsed.address || mergedParsed.address,
            category: pdfRes.parsed.category || mergedParsed.category,
            itrForm: pdfRes.parsed.itrForm || mergedParsed.itrForm,
            assessmentYear: pdfRes.parsed.assessmentYear || mergedParsed.assessmentYear,
            acknowledgementNo: pdfRes.parsed.acknowledgementNo || mergedParsed.acknowledgementNo,
            filingDate: pdfRes.parsed.filingDate || mergedParsed.filingDate,
            bankDetails: pdfRes.parsed.bankDetails || mergedParsed.bankDetails,
          };
        } catch {
          // Still keep Gmail email parsed fields + PDF dataUrl if attachment downloaded
        }
      }

      const payload: ItAutoFetchApplyPayload = {
        parsed: mergedParsed,
        itrPdfDataUrl: pdfDataUrl,
        itrPdfFileName: pdfFileName,
      };
      setPreviewResult(payload);
      toast.success('Fetched IT client details & ITR PDF from Gmail!');
    } finally {
      setBusyMailId(null);
    }
  };

  const handleParsePasted = () => {
    if (!pastedText.trim()) {
      toast.error('Paste copied IT Portal Profile or ITR-V text first.');
      return;
    }
    const parsed = parseItrDocumentText(pastedText);
    const payload: ItAutoFetchApplyPayload = { parsed };
    setPreviewResult(payload);
    toast.success(`Extracted fields${parsed.pan ? ` for PAN ${parsed.pan}` : ''}!`);
  };

  return (
    <div className="bg-indigo-50/60 dark:bg-indigo-950/25 border border-indigo-200 dark:border-indigo-800/70 rounded-2xl p-4 space-y-3 animate-in fade-in duration-200">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-xs font-black uppercase tracking-wider text-indigo-800 dark:text-indigo-300 flex items-center gap-1.5">
            <span>⚡</span> Income Tax Auto-Fetch (Client & Return Extractor)
          </h4>
          <p className="text-[11px] text-slate-600 dark:text-slate-400">
            Upload ITR-V PDF / e-Portal JSON, pull from Gmail ITR emails, or import copied IT Portal profile.
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="text-xs font-bold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 px-2 py-1 rounded-lg cursor-pointer"
          >
            Hide
          </button>
        )}
      </div>

      {/* Mode Switcher */}
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setActiveMode('file')}
          className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
            activeMode === 'file'
              ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
              : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
          }`}
        >
          📄 ITR-V PDF / Portal JSON
        </button>
        <button
          type="button"
          onClick={() => setActiveMode('gmail')}
          className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
            activeMode === 'gmail'
              ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
              : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
          }`}
        >
          📧 Fetch from Gmail
        </button>
        <button
          type="button"
          onClick={() => setActiveMode('portal')}
          className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
            activeMode === 'portal'
              ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
              : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
          }`}
        >
          🌐 IT Portal Assist & Paste
        </button>
      </div>

      {/* TAB 1: PDF / JSON Upload */}
      {activeMode === 'file' && (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-indigo-100 dark:border-slate-800 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] text-slate-600 dark:text-slate-300">
              Upload <strong>ITR-V / Acknowledgement PDF</strong>, <strong>143(1) / 26AS PDF</strong>, <strong>Pre-fill / ITR JSON</strong>, or saved <strong>Portal HTML</strong>.
            </div>
            <button
              type="button"
              disabled={isParsingFile}
              onClick={() => {
                if (fileInputRef.current) {
                  fileInputRef.current.value = '';
                  fileInputRef.current.click();
                }
              }}
              className="h-9 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer disabled:opacity-50 flex items-center gap-1.5 shrink-0"
            >
              {isParsingFile ? 'Reading...' : 'Select PDF / JSON / HTML'}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.json,.html,.htm,.txt,application/pdf,application/json,text/html"
              className="hidden"
              onChange={e => {
                const f = e.target.files?.[0];
                if (f) handleFileProcess(f);
              }}
            />
          </div>

          {needsPassword && lastFile && (
            <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
              <input
                type="text"
                value={pdfPassword}
                onChange={e => setPdfPassword(e.target.value)}
                placeholder="PDF Password (e.g. abcde1234f15081990)"
                className="flex-1 min-w-[200px] h-8 px-3 rounded-lg bg-white dark:bg-slate-800 border border-amber-300 text-xs font-mono"
              />
              <button
                type="button"
                onClick={() => handleFileProcess(lastFile, pdfPassword)}
                className="h-8 px-3 rounded-lg bg-amber-600 text-white text-xs font-bold cursor-pointer"
              >
                Unlock &amp; Extract
              </button>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Gmail ITR Search */}
      {activeMode === 'gmail' && (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-indigo-100 dark:border-slate-800 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-slate-600 dark:text-slate-300">
              {cleanPan.length === 10
                ? `Searching monitored Gmail for PAN ${cleanPan}...`
                : 'Scan connected Gmail for recent Income Tax / ITR-V mails (or enter PAN above to filter).'}
            </span>
            <button
              type="button"
              disabled={isScanningGmail}
              onClick={handleScanGmail}
              className="h-8 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {isScanningGmail ? 'Scanning Gmail...' : 'Scan Gmail Mails'}
            </button>
          </div>

          {gmailResults.length > 0 && (
            <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-100 dark:border-slate-800 rounded-xl">
              {gmailResults.slice(0, 12).map(item => (
                <div
                  key={item.mail.id}
                  className="p-2.5 flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/50 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-bold text-slate-800 dark:text-slate-100 truncate">
                      {item.parsed.assesseeName || item.parsed.pan || item.mail.subject}
                    </div>
                    <div className="text-[10.5px] font-mono text-slate-500 truncate">
                      PAN: {item.parsed.pan || '—'} • {item.parsed.itrForm || 'ITR'} • AY {item.parsed.assessmentYear || '—'}
                      {item.parsed.hasPdfAttachment ? ' • 📎 PDF' : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busyMailId === item.mail.id}
                    onClick={() => handlePickGmailItem(item)}
                    className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    {busyMailId === item.mail.id ? 'Fetching...' : 'Use Mail'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Assisted IT Portal + Paste */}
      {activeMode === 'portal' && (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-indigo-100 dark:border-slate-800 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-slate-600 dark:text-slate-300">
              Log in to <strong>eportal.incometax.gov.in</strong> with Clientify Extension to auto-fetch Profile (Name, DOB, Father Name, Mobile, Email, Address &amp; Bank) — or copy-paste My Profile text below:
            </span>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => handleExtensionStepFetch('open', 'profile', true)}
                disabled={extBusy}
                className="h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer shrink-0 disabled:opacity-50"
                title="Open IT Portal, auto-fill PAN/Password slowly & fetch Personal Profile + Bank Details only"
              >
                👤 Fetch Profile Only (Portal)
              </button>
              <button
                type="button"
                onClick={() => handleExtensionStepFetch('active', 'profile', true)}
                disabled={extBusy}
                className="h-8 px-3 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold cursor-pointer shrink-0 disabled:opacity-50"
                title="Already logged in to eportal.incometax.gov.in? Click to extract Profile immediately"
              >
                Sync Open Tab (Profile)
              </button>
              <input
                ref={portalHtmlInputRef}
                type="file"
                accept=".html,.htm,.txt"
                className="hidden"
                onChange={e => {
                  const f = e.target.files?.[0];
                  if (f) handleFileProcess(f);
                }}
              />
            </div>
          </div>
          {extBusy && (
            <div className="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-xs font-semibold text-indigo-700 dark:text-indigo-300 flex items-center gap-2">
              <span className="h-3.5 w-3.5 rounded-full border-2 border-indigo-600 border-t-transparent animate-spin shrink-0" />
              <span>{extStage || 'Syncing Income Tax Portal...'}</span>
            </div>
          )}
          <textarea
            rows={3}
            value={pastedText}
            onChange={e => setPastedText(e.target.value)}
            placeholder="Paste copied My Profile or View Filed Returns table text here (Name, PAN, Father Name, DOB, Mobile, Email, Address, AYs & Ack Numbers)..."
            className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono outline-none focus:border-indigo-500"
          />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => portalHtmlInputRef.current?.click()}
              className="h-8 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Upload Saved HTML
            </button>
            <button
              type="button"
              onClick={handleParsePasted}
              className="h-8 px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
            >
              Extract Fields &amp; AY History
            </button>
          </div>
        </div>
      )}

      {/* Extracted Summary & Apply CTA */}
      {previewResult && (
        <div className="bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-xl p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-black uppercase text-emerald-800 dark:text-emerald-300">
              ✓ Ready to Auto-Fill Client Profile
            </span>
            <button
              type="button"
              onClick={() => onApply(previewResult)}
              className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer shadow-xs"
            >
              Apply to Form →
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
            <div>
              <span className="text-slate-400 text-[9px] uppercase font-bold block">PAN / Category</span>
              <span className="font-mono font-bold text-slate-900 dark:text-white">
                {previewResult.parsed.pan || '—'} ({previewResult.parsed.category})
              </span>
            </div>
            <div>
              <span className="text-slate-400 text-[9px] uppercase font-bold block">Assessee Name</span>
              <span className="font-bold text-slate-900 dark:text-white truncate block">
                {previewResult.parsed.legalName || '—'}
              </span>
            </div>
            <div>
              <span className="text-slate-400 text-[9px] uppercase font-bold block">DOB / Father / Aadhaar</span>
              <span className="font-semibold text-slate-700 dark:text-slate-300 truncate block">
                {previewResult.parsed.dob || '—'}
                {previewResult.parsed.fatherName ? ` • S/o ${previewResult.parsed.fatherName}` : ''}
                {previewResult.parsed.aadhaarStatus ? ` • Aadhaar: ${previewResult.parsed.aadhaarStatus}` : ''}
              </span>
            </div>
            <div>
              <span className="text-slate-400 text-[9px] uppercase font-bold block">ITR Form / Bank</span>
              <span className="font-semibold text-slate-700 dark:text-slate-300 truncate block">
                {previewResult.parsed.itrForm || '—'}
                {previewResult.parsed.bankDetails?.bankName || previewResult.parsed.bankDetails?.accountNo
                  ? ` • ${[previewResult.parsed.bankDetails.bankName, previewResult.parsed.bankDetails.accountNo].filter(Boolean).join(' ')}`
                  : ''}
              </span>
            </div>
          </div>
          {previewResult.parsed.filedReturns && previewResult.parsed.filedReturns.length > 0 && (
            <div className="pt-1.5 border-t border-emerald-200/70 dark:border-emerald-800/50 flex flex-wrap gap-1.5 items-center">
              <span className="text-[10px] font-bold uppercase text-emerald-800 dark:text-emerald-300">
                Detected Filed AYs:
              </span>
              {previewResult.parsed.filedReturns.slice(0, 6).map(row => (
                <span
                  key={`${row.assessmentYear}-${row.acknowledgementNo}`}
                  className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 text-[10px] font-mono font-bold text-slate-700 dark:text-slate-200"
                >
                  AY {row.assessmentYear} {row.itrForm ? `(${row.itrForm})` : ''}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ITAutoFetchPanel;
