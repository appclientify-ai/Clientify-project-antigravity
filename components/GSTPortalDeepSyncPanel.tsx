import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  BankDetails,
  ConstitutionType,
  GSTFilingHistoryEntry,
  GstFilingFreq,
  GstRegType,
  GstReturnLookupResult,
  Stakeholder,
} from '../types';
import { api } from '../services/api';
import {
  buildHistoryFromReturnRecords,
  parsePortalProfileText,
  ParsedPortalProfileData,
  ParsedReg06Data,
} from '../shared/gstPortalParser';
import {
  archiveCertificateToGoogleVault,
  getGoogleDriveAccessToken,
  getGoogleVaultSettingsLocal,
} from '../services/googleWorkspace';
import { toast } from 'sonner';

export interface DeepSyncApplyPayload {
  gstin?: string;
  pan?: string;
  legalName?: string;
  tradeName?: string;
  constitution?: ConstitutionType;
  regDate?: string;
  cancelDate?: string;
  address?: string;
  jurisdictionType?: 'State' | 'Center';
  sector?: string;
  range?: string;
  rawStateJurisdiction?: string;
  rawCentreJurisdiction?: string;
  mobile?: string;
  email?: string;
  dob?: string;
  doi?: string;
  regType?: GstRegType;
  filingFreq?: GstFilingFreq;
  bankDetails?: BankDetails;
  stakeholders?: Stakeholder[];
  filingHistory?: GSTFilingHistoryEntry[];
  filingRangeSummary?: string;
  fyTurnovers?: Record<string, { fy: string; amount?: number; slab?: string; exceeds5Cr?: boolean; source?: string; fetchedAt?: string }>;
  aggregateTurnoverSlab?: string;
  gstCertificate?: string;
  gstCertificateName?: string;
  gstCertificateDriveId?: string;
  gstCertificateDriveUrl?: string;
  gstCertificateGmailId?: string;
  gstCertificateGmailUrl?: string;
  gstCertificateGmailAccount?: string;
  gstCertificateSavedAt?: string;
}

interface GSTPortalDeepSyncPanelProps {
  gstin: string;
  username?: string;
  password?: string;
  regDate?: string;
  cancelDate?: string;
  legalName?: string;
  tradeName?: string;
  onApply: (payload: DeepSyncApplyPayload) => void;
  onClose: () => void;
}

export const GSTPortalDeepSyncPanel: React.FC<GSTPortalDeepSyncPanelProps> = ({
  gstin,
  username,
  password,
  regDate,
  cancelDate,
  legalName,
  tradeName,
  onApply,
  onClose,
}) => {
  const cleanGstin = (gstin || '').trim().toUpperCase();
  const vaultSettings = getGoogleVaultSettingsLocal();
  const isGoogleLinked = Boolean(getGoogleDriveAccessToken());

  // 1. REG-06 PDF upload + Cloud Backup state
  const [isParsingPdf, setIsParsingPdf] = useState(false);
  const [pdfDataUrl, setPdfDataUrl] = useState('');
  const [pdfFileName, setPdfFileName] = useState('');
  const [parsedReg06, setParsedReg06] = useState<ParsedReg06Data | null>(null);
  const [saveToGoogleVault, setSaveToGoogleVault] = useState<boolean>(isGoogleLinked);
  const [cloudResult, setCloudResult] = useState<{
    driveId?: string;
    driveUrl?: string;
    gmailId?: string;
    gmailUrl?: string;
    gmailAccount?: string;
    savedAt?: string;
    warnings: string[];
  } | null>(null);

  // 2. Copied Portal Profile / Bank / Preference Text / HTML state
  const [portalRawText, setPortalRawText] = useState('');
  const [parsedProfile, setParsedProfile] = useState<ParsedPortalProfileData | null>(null);
  const htmlInputRef = useRef<HTMLInputElement>(null);

  // 3. Multi-FY Public Return & Scheme History Detector
  const [availableFys, setAvailableFys] = useState<string[]>([]);
  const [selectedFy, setSelectedFy] = useState<string>('');
  const [isLoadingFys, setIsLoadingFys] = useState(false);
  const [fyResults, setFyResults] = useState<Array<{ fy: string; result: GstReturnLookupResult }>>([]);
  const [captchaSessionId, setCaptchaSessionId] = useState('');
  const [captchaImage, setCaptchaImage] = useState('');
  const [captchaInput, setCaptchaInput] = useState('');
  const [isLoadingCaptcha, setIsLoadingCaptcha] = useState(false);
  const [isFetchingReturns, setIsFetchingReturns] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const fetchedFySet = useMemo(() => new Set(fyResults.map(r => r.fy)), [fyResults]);

  const loadAvailableFys = async () => {
    if (cleanGstin.length !== 15) return;
    setIsLoadingFys(true);
    setSyncError(null);
    try {
      const res = await api.getGstinFinYears(cleanGstin);
      const yrs = (res.finYears || []).map(f => f.year).filter(Boolean);
      setAvailableFys(yrs);
      if (yrs.length > 0 && !selectedFy) {
        setSelectedFy(yrs[0]);
      }
    } catch (err: any) {
      setSyncError(err?.message || 'Unable to load available Financial Years.');
    } finally {
      setIsLoadingFys(false);
    }
  };

  const loadReturnCaptcha = async (preserveError = false) => {
    setIsLoadingCaptcha(true);
    if (!preserveError) setSyncError(null);
    setCaptchaInput('');
    try {
      const res = await api.getGstCaptcha();
      setCaptchaSessionId(res.sessionId);
      setCaptchaImage(res.captchaImage);
    } catch (err: any) {
      setCaptchaSessionId('');
      setCaptchaImage('');
      setSyncError(err?.message || 'Failed to load CAPTCHA.');
    } finally {
      setIsLoadingCaptcha(false);
    }
  };

  useEffect(() => {
    if (cleanGstin.length === 15) {
      loadAvailableFys();
      loadReturnCaptcha(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleanGstin]);

  useEffect(() => {
    if (!portalRawText.trim()) {
      setParsedProfile(null);
      return;
    }
    setParsedProfile(parsePortalProfileText(portalRawText));
  }, [portalRawText]);

  const returnAnalysis = useMemo(() => {
    if (fyResults.length === 0) return null;
    const effectiveRegDate = regDate || parsedReg06?.regDate || parsedProfile?.regDate || '';
    const effectiveCancelDate = cancelDate || parsedProfile?.cancelDate || '';
    return buildHistoryFromReturnRecords(fyResults, effectiveRegDate, effectiveCancelDate);
  }, [fyResults, regDate, cancelDate, parsedReg06, parsedProfile]);

  const handleOpenPortalLogin = async () => {
    const idToCopy = (username || cleanGstin || '').trim();
    if (idToCopy && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(idToCopy);
        toast.info(`GST User ID "${idToCopy}" copied. Note: Use the green Auto-Sync button above for automatic post-login fetch, or manually upload/paste in Steps 2–4 below.`);
      } catch {
        toast.info('Opening GST Portal Login in separate browser tab (manual fallback)...');
      }
    }
    window.open('https://services.gst.gov.in/services/login', '_blank', 'noopener,noreferrer');
  };

  const handleCopyPassword = async () => {
    if (!password) return toast.error('GST Password is empty.');
    try {
      await navigator.clipboard.writeText(password);
      toast.success('GST Password copied!');
    } catch {
      toast.info(`Password: ${password}`);
    }
  };

  const handleReg06Upload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 15 * 1024 * 1024) {
      toast.error('PDF file must be under 15 MB.');
      return;
    }

    setIsParsingPdf(true);
    setCloudResult(null);
    const reader = new FileReader();
    reader.onload = async (evt) => {
      const dataUrl = String(evt.target?.result || '');
      setPdfDataUrl(dataUrl);
      setPdfFileName(file.name);

      try {
        const res = await api.parseReg06Pdf(dataUrl, file.name);
        setParsedReg06(res.parsed);
        toast.success(`Extracted details from ${file.name}!`);
      } catch (err: any) {
        toast.warning(err?.message || 'PDF attached, though auto-text parsing failed.');
      }

      if (saveToGoogleVault && isGoogleLinked) {
        try {
          const uploaded = await archiveCertificateToGoogleVault({
            dataUrl,
            fileName: file.name || `GST_Certificate_${cleanGstin}.pdf`,
            gstin: cleanGstin || 'GST',
            clientName: tradeName || legalName || 'Client',
          });
          setCloudResult(uploaded);
          if (uploaded.driveUrl || uploaded.gmailUrl) {
            toast.success('Certificate saved & linked in Google Drive / Gmail!');
          } else if (uploaded.warnings.length > 0) {
            toast.warning(uploaded.warnings[0]);
          }
        } catch (err: any) {
          toast.warning(err?.message || 'Google backup skipped; certificate stored in App Vault.');
        }
      }

      setIsParsingPdf(false);
    };
    reader.readAsDataURL(file);
  };

  const handlePortalHtmlUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = evt => {
      const txt = String(evt.target?.result || '');
      setPortalRawText(txt);
      toast.success(`Loaded ${file.name} for parsing!`);
    };
    reader.readAsText(file);
  };

  const handleFetchFyReturns = async () => {
    if (!selectedFy) {
      setSyncError('Select a Financial Year to fetch.');
      return;
    }
    if (!captchaSessionId) {
      await loadReturnCaptcha();
      return;
    }
    if (!captchaInput.trim()) {
      setSyncError('Please enter CAPTCHA characters.');
      return;
    }

    setIsFetchingReturns(true);
    setSyncError(null);
    try {
      const res = await api.lookupGstinReturns({
        gstin: cleanGstin,
        fy: selectedFy,
        captcha: captchaInput.trim(),
        sessionId: captchaSessionId,
      });

      setFyResults(prev => {
        const filtered = prev.filter(x => x.fy !== selectedFy);
        return [...filtered, { fy: selectedFy, result: res }];
      });

      const nextUnfetched = availableFys.find(y => y !== selectedFy && !fetchedFySet.has(y));
      if (nextUnfetched) setSelectedFy(nextUnfetched);
      toast.success(`Synced FY ${selectedFy} (${res.records.length} portal records).`);
      await loadReturnCaptcha(true);
    } catch (err: any) {
      const msg = err?.message || 'Failed to fetch returns for selected FY.';
      setSyncError(msg);
      if (err?.code === 'INVALID_CAPTCHA' || err?.code === 'SESSION_EXPIRED' || err?.code === 'PORTAL_TIMEOUT') {
        await loadReturnCaptcha(true);
      }
    } finally {
      setIsFetchingReturns(false);
    }
  };

  const buildCombinedPreview = (): DeepSyncApplyPayload => {
    const mergedStakeholders: Stakeholder[] = [];
    const mergePerson = (incoming: Stakeholder) => {
      const key = (incoming.name || '').trim().toLowerCase();
      if (!key) return;
      const existing = mergedStakeholders.find(s => s.name.trim().toLowerCase() === key);
      if (existing) {
        if (!existing.dob && incoming.dob) existing.dob = incoming.dob;
        if (!existing.mobile && incoming.mobile) existing.mobile = incoming.mobile;
        if (!existing.email && incoming.email) existing.email = incoming.email;
        if (!existing.pan && incoming.pan) existing.pan = incoming.pan;
        if (!existing.designation && incoming.designation) existing.designation = incoming.designation;
        if (!existing.address && incoming.address) existing.address = incoming.address;
      } else {
        mergedStakeholders.push({ ...incoming });
      }
    };

    parsedReg06?.stakeholders?.forEach(mergePerson);
    parsedProfile?.stakeholders?.forEach(mergePerson);

    const filingHistory =
      returnAnalysis?.filingHistory && returnAnalysis.filingHistory.length > 0
        ? returnAnalysis.filingHistory
        : parsedProfile?.filingHistory && parsedProfile.filingHistory.length > 0
          ? parsedProfile.filingHistory
          : undefined;

    const filingRangeSummary = returnAnalysis?.filedFrom
      ? `${returnAnalysis.filedFrom} → ${returnAnalysis.filedTo} (${returnAnalysis.totalFiledRecordsFound} filed)`
      : undefined;

    return {
      gstin: parsedProfile?.gstin || parsedReg06?.gstin || cleanGstin || undefined,
      pan: parsedProfile?.pan || parsedReg06?.pan || undefined,
      legalName: parsedProfile?.legalName || parsedReg06?.legalName || undefined,
      tradeName: parsedProfile?.tradeName || parsedReg06?.tradeName || undefined,
      constitution: parsedProfile?.constitution || parsedReg06?.constitution,
      regDate: parsedProfile?.regDate || parsedReg06?.regDate || undefined,
      cancelDate: parsedProfile?.cancelDate || undefined,
      address: parsedProfile?.address || parsedReg06?.address || undefined,
      mobile: parsedProfile?.mobile || mergedStakeholders[0]?.mobile || undefined,
      email: parsedProfile?.email || mergedStakeholders[0]?.email || undefined,
      dob: parsedProfile?.dob || mergedStakeholders[0]?.dob || undefined,
      doi: parsedProfile?.doi || undefined,
      regType: returnAnalysis?.activeRegType || parsedProfile?.regType || parsedReg06?.regType,
      filingFreq: returnAnalysis?.activeFilingFreq || parsedProfile?.filingFreq || parsedReg06?.filingFreq,
      bankDetails: parsedProfile?.bankDetails,
      stakeholders: mergedStakeholders.length > 0 ? mergedStakeholders : undefined,
      filingHistory,
      filingRangeSummary,
      ...(pdfDataUrl
        ? {
            gstCertificate: pdfDataUrl,
            gstCertificateName: pdfFileName || `GST_Certificate_${cleanGstin}.pdf`,
            gstCertificateDriveId: cloudResult?.driveId,
            gstCertificateDriveUrl: cloudResult?.driveUrl,
            gstCertificateGmailId: cloudResult?.gmailId,
            gstCertificateGmailUrl: cloudResult?.gmailUrl,
            gstCertificateGmailAccount: cloudResult?.gmailAccount,
            gstCertificateSavedAt: cloudResult?.savedAt,
          }
        : {}),
    };
  };

  const preview = buildCombinedPreview();
  const hasAnyExtractedData = Boolean(
    parsedReg06 ||
    parsedProfile ||
    fyResults.length > 0 ||
    pdfDataUrl
  );

  return (
    <div className="mt-2 p-4 rounded-2xl bg-slate-900/[0.03] dark:bg-slate-900 border border-emerald-300/80 dark:border-emerald-800/80 shadow-sm space-y-4 animate-in fade-in duration-150">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-slate-200/80 dark:border-slate-800">
        <div className="space-y-0.5">
          <h4 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <span>🔐</span>
            <span>GST Portal Login &amp; Complete Data Sync Workspace</span>
          </h4>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Browser security restricts silent cross-tab reading from GST Portal. Log in via your Chrome tab below, upload <strong>REG-06 PDF</strong> / paste <strong>My Profile + Bank</strong> text, &amp; scan FY return history to fill all 4 form steps automatically.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-xs text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 px-2 py-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
        >
          ✕
        </button>
      </div>

      {/* Step 1: Guided Portal Launch */}
      <div className="p-3 rounded-xl bg-white dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
        <div className="text-[11px] space-y-0.5">
          <div className="font-bold text-slate-800 dark:text-slate-200">
            Step 1: Open Official GST Portal in Chrome &amp; Log In
          </div>
          <div className="text-slate-500 dark:text-slate-400 font-mono text-[10px]">
            User ID: <span className="text-indigo-600 dark:text-indigo-400 font-bold">{username || cleanGstin || '—'}</span>
            {password && (
              <>
                {' • '}Pass: <span className="text-emerald-700 dark:text-emerald-300 font-bold select-all">{password}</span>
              </>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {password && (
            <button
              type="button"
              onClick={handleCopyPassword}
              className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold cursor-pointer"
            >
              📋 Copy Password
            </button>
          )}
          <button
            type="button"
            onClick={handleOpenPortalLogin}
            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold shadow-2xs cursor-pointer flex items-center gap-1.5"
          >
            <span>🚀 Copy ID &amp; Open GST Portal</span>
          </button>
        </div>
      </div>

      {/* Step 2 & 3 Grid: REG-06 PDF + Profile/Bank Paste */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        {/* Step 2: Form GST REG-06 PDF Upload + Gmail/Drive Link */}
        <div className="p-3.5 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/60 space-y-2.5 flex flex-col justify-between">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-emerald-900 dark:text-emerald-300">
                Step 2: Upload REG-06 Certificate PDF
              </span>
              {pdfDataUrl && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-200/80 dark:bg-emerald-900 text-emerald-900 dark:text-emerald-200 text-[10px] font-bold">
                  Parsed ✓
                </span>
              )}
            </div>
            <p className="text-[11px] text-emerald-800/80 dark:text-emerald-400/90">
              Portal: <em>Services → User Services → View/Download Certificates</em>. Auto-extracts Annexure-B Partners/Proprietor, Reg Date &amp; Address.
            </p>
          </div>

          <div className="space-y-2">
            <label className="flex items-center gap-2 text-[11px] font-medium text-emerald-900 dark:text-emerald-200 cursor-pointer">
              <input
                type="checkbox"
                checked={saveToGoogleVault}
                disabled={!isGoogleLinked}
                onChange={e => setSaveToGoogleVault(e.target.checked)}
                className="h-3.5 w-3.5 rounded text-emerald-600"
              />
              <span>
                {isGoogleLinked
                  ? `Also save & link in Drive (${vaultSettings.driveConnectedEmail || vaultSettings.driveEmail || vaultSettings.archiveEmail || vaultSettings.connectedEmail || 'Linked'}) & Gmail`
                  : 'Connect Drive Account in Settings > Gmail Vault & Watcher to auto-save cloud link'}
              </span>
            </label>

            <label className="w-full py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer flex items-center justify-center gap-2 shadow-2xs transition-colors">
              <span>{isParsingPdf ? '⏳ Parsing PDF & Syncing...' : pdfFileName ? `📎 Replace (${pdfFileName})` : '📜 Select Downloaded REG-06 PDF'}</span>
              <input
                type="file"
                accept=".pdf"
                disabled={isParsingPdf}
                onChange={handleReg06Upload}
                className="hidden"
              />
            </label>

            {cloudResult && (cloudResult.driveUrl || cloudResult.gmailUrl) && (
              <div className="flex flex-wrap items-center gap-2 text-[10px]">
                {cloudResult.driveUrl && (
                  <a
                    href={cloudResult.driveUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 font-semibold hover:underline"
                  >
                    📂 Drive Link Saved ↗
                  </a>
                )}
                {cloudResult.gmailUrl && (
                  <a
                    href={cloudResult.gmailUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 font-semibold hover:underline"
                  >
                    ✉️ Gmail Archive Saved ↗
                  </a>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Step 3: Paste My Profile / Bank / Preference Text or HTML */}
        <div className="p-3.5 rounded-xl bg-white dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-2 flex flex-col">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
              Step 3: Paste Profile / Bank / Preference Text
            </span>
            <button
              type="button"
              onClick={() => htmlInputRef.current?.click()}
              className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[10px] font-semibold text-indigo-600 dark:text-indigo-400 cursor-pointer"
            >
              📄 Load Saved HTML
            </button>
            <input
              ref={htmlInputRef}
              type="file"
              accept=".html,.htm,.txt"
              onChange={handlePortalHtmlUpload}
              className="hidden"
            />
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            In GST Portal <em>My Profile / Bank Account / Filing Preference</em>, press <kbd className="px-1 py-0.5 bg-slate-100 dark:bg-slate-800 rounded text-[10px]">Ctrl+A</kbd> then <kbd className="px-1 py-0.5 bg-slate-100 dark:bg-slate-800 rounded text-[10px]">Ctrl+C</kbd> &amp; paste here to auto-fill Partners DOB, Mobile, Email, Bank A/c &amp; IFSC.
          </p>
          <textarea
            value={portalRawText}
            onChange={e => setPortalRawText(e.target.value)}
            placeholder="Paste copied My Profile, Bank Account, Promoters/Partners, or Filing Preference text here..."
            className="w-full h-24 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-2.5 text-[11px] font-mono text-slate-800 dark:text-slate-200 outline-none focus:ring-2 focus:ring-indigo-500/20 resize-none"
          />
        </div>
      </div>

      {/* Step 4: Public Multi-FY Scheme & Return Filing Range Detector */}
      <div className="p-3.5 rounded-xl bg-white dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
              Step 4: Multi-FY Return Range &amp; Scheme Timeline (Public Search CAPTCHA)
            </span>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Select FY &amp; solve CAPTCHA to detect exact filed period dates (kb se kha tk return file hui) and Regular Monthly / QRMP / Composition transitions.
            </p>
          </div>
          {availableFys.length > 0 && (
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
              {fyResults.length} / {availableFys.length} FYs scanned
            </span>
          )}
        </div>

        {syncError && (
          <div className="p-2 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-[11px] text-rose-600 dark:text-rose-400">
            ⚠️ {syncError}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedFy}
            onChange={e => setSelectedFy(e.target.value)}
            disabled={isLoadingFys || availableFys.length === 0}
            className="h-9 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 text-xs font-semibold text-slate-800 dark:text-slate-100 outline-none"
          >
            {availableFys.length === 0 ? (
              <option value="">{isLoadingFys ? 'Loading FYs...' : 'Enter 15-digit GSTIN'}</option>
            ) : (
              availableFys.map(fy => (
                <option key={fy} value={fy}>
                  FY {fy} {fetchedFySet.has(fy) ? '✓' : ''}
                </option>
              ))
            )}
          </select>

          <div className="h-9 w-32 rounded-lg border border-slate-300 dark:border-slate-700 bg-white flex items-center justify-center overflow-hidden shrink-0">
            {isLoadingCaptcha ? (
              <span className="text-[10px] text-slate-400 animate-pulse">Loading...</span>
            ) : captchaImage ? (
              <img src={captchaImage} alt="CAPTCHA" className="h-full w-full object-contain" />
            ) : (
              <span className="text-[10px] text-slate-400">No CAPTCHA</span>
            )}
          </div>

          <button
            type="button"
            onClick={() => loadReturnCaptcha()}
            disabled={isLoadingCaptcha || isFetchingReturns}
            className="h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
            title="Refresh CAPTCHA"
          >
            ↻
          </button>

          <input
            type="text"
            value={captchaInput}
            onChange={e => setCaptchaInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleFetchFyReturns();
              }
            }}
            placeholder="Enter CAPTCHA"
            className="flex-1 min-w-[140px] h-9 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 rounded-lg font-mono text-xs font-bold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500/20"
          />

          <button
            type="button"
            onClick={handleFetchFyReturns}
            disabled={isFetchingReturns || !selectedFy || !captchaInput.trim()}
            className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shrink-0"
          >
            {isFetchingReturns ? 'Fetching...' : 'Fetch FY History'}
          </button>
        </div>

        {returnAnalysis && (
          <div className="p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 text-[11px] space-y-1.5">
            <div className="flex flex-wrap items-center gap-3 font-semibold text-emerald-900 dark:text-emerald-200">
              <span>
                📅 Filed Returns:{' '}
                {returnAnalysis.filedFrom
                  ? `${returnAnalysis.filedFrom} → ${returnAnalysis.filedTo} (${returnAnalysis.totalFiledRecordsFound} returns filed)`
                  : '0 filed returns in scanned FYs'}
              </span>
              {returnAnalysis.activeRegType && (
                <span className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 text-[10px]">
                  Active: {returnAnalysis.activeRegType} ({returnAnalysis.activeFilingFreq})
                </span>
              )}
            </div>
            {returnAnalysis.filingHistory.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {returnAnalysis.filingHistory.map((h, i) => (
                  <span
                    key={i}
                    className="px-2 py-0.5 rounded-md bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700 text-[10px] font-mono text-slate-700 dark:text-slate-300"
                  >
                    {h.regType} ({h.filingFreq}): {h.startDate} → {h.endDate || 'Ongoing'}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Extracted Data Summary & Apply Button */}
      {hasAnyExtractedData && (
        <div className="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 flex flex-wrap items-center justify-between gap-3">
          <div className="text-[11px] text-indigo-950 dark:text-indigo-200 space-y-0.5">
            <div className="font-bold">Ready to Populate GST Form:</div>
            <div className="flex flex-wrap gap-2 text-[10px] font-medium">
              {preview.legalName && <span>✓ Names</span>}
              {preview.stakeholders && <span>✓ {preview.stakeholders.length} Partner/Proprietor(s)</span>}
              {preview.dob && <span>✓ DOB ({preview.dob})</span>}
              {preview.mobile && <span>✓ Mobile ({preview.mobile})</span>}
              {preview.email && <span>✓ Email ({preview.email})</span>}
              {preview.bankDetails && <span>✓ Bank ({preview.bankDetails.ifsc || preview.bankDetails.bankName || 'A/c'})</span>}
              {preview.filingHistory && <span>✓ {preview.filingHistory.length} Scheme Timeline(s)</span>}
              {preview.gstCertificate && <span>✓ REG-06 PDF Attached</span>}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              onApply(preview);
              onClose();
            }}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-sm cursor-pointer shrink-0"
          >
            ✅ Apply All Extracted Data to Form
          </button>
        </div>
      )}
    </div>
  );
};
