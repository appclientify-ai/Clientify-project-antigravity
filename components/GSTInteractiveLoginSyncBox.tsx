import React, { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api } from '../services/api';
import {
  archiveCertificateToGoogleVault,
  getGoogleDriveAccessToken,
} from '../services/googleWorkspace';
import { DeepSyncApplyPayload } from './GSTPortalDeepSyncPanel';

interface GSTInteractiveLoginSyncBoxProps {
  gstin: string;
  username?: string;
  password?: string;
  regDate?: string;
  cancelDate?: string;
  legalName?: string;
  tradeName?: string;
  onCredentialsChange?: (username: string, password: string) => void;
  onApply: (payload: DeepSyncApplyPayload) => void;
}

type SyncState =
  | 'idle'
  | 'loading_captcha'
  | 'awaiting_login'
  | 'submitting_login'
  | 'awaiting_otp'
  | 'extracting'
  | 'archiving'
  | 'completed'
  | 'error';

const EXTENSION_FOLDER_PATH = 'e:\\CLIENTIFY\\Clientify project antigravity\\chrome-extension';

export const GSTInteractiveLoginSyncBox: React.FC<GSTInteractiveLoginSyncBoxProps> = ({
  gstin,
  username,
  password,
  regDate,
  cancelDate,
  legalName,
  tradeName,
  onCredentialsChange,
  onApply,
}) => {
  const [loginUser, setLoginUser] = useState(username || gstin || '');
  const [loginPass, setLoginPass] = useState(password || '');
  const [captchaInput, setCaptchaInput] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [captchaImage, setCaptchaImage] = useState<string>('');
  const [extensionInstalled, setExtensionInstalled] = useState(false);
  const [autoFillOnOpen, setAutoFillOnOpen] = useState(true);
  const [showInAppCaptchaMode, setShowInAppCaptchaMode] = useState(false);
  const [syncState, setSyncState] = useState<SyncState>('idle');
  const [stageMessage, setStageMessage] = useState('');
  const [errorText, setErrorText] = useState('');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [syncedSummary, setSyncedSummary] = useState<{
    gstin?: string;
    legalName?: string;
    stakeholdersCount: number;
    bankSummary?: string;
    filingRange?: string;
    hasReg06: boolean;
    vaultLinked: boolean;
    driveUrl?: string;
    gmailUrl?: string;
    mobile?: string;
    email?: string;
    dob?: string;
    stepWarnings?: string[];
  } | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const activeSessionRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof username === 'string' && username !== loginUser) {
      setLoginUser(username);
    } else if (!username && gstin && !loginUser) {
      setLoginUser(gstin);
    }
  }, [username, gstin]);

  useEffect(() => {
    if (typeof password === 'string' && password !== loginPass) {
      setLoginPass(password);
    }
  }, [password]);

  const stopPolling = () => {
    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const handleFinalizeExtraction = async (rawData: Record<string, any>, stepWarnings?: string[]) => {
    const filingRangeSummary = rawData.meta?.filedFrom
      ? `${rawData.meta.filedFrom} → ${rawData.meta.filedTo || 'Present'}`
      : undefined;

    const payload: DeepSyncApplyPayload = {
      gstin: rawData.gstin || gstin,
      pan: rawData.pan,
      legalName: rawData.legalName,
      tradeName: rawData.tradeName,
      constitution: rawData.constitution,
      regDate: rawData.regDate,
      cancelDate: rawData.cancelDate,
      address: rawData.address,
      jurisdictionType: rawData.jurisdictionType,
      sector: rawData.sector,
      range: rawData.range,
      rawStateJurisdiction: rawData.rawStateJurisdiction,
      rawCentreJurisdiction: rawData.rawCentreJurisdiction,
      mobile: rawData.mobile,
      email: rawData.email,
      dob: rawData.dob,
      doi: rawData.doi,
      regType: rawData.regType,
      filingFreq: rawData.filingFreq,
      bankDetails: rawData.bankDetails,
      stakeholders: Array.isArray(rawData.stakeholders) ? rawData.stakeholders : undefined,
      filingHistory: Array.isArray(rawData.filingHistory) ? rawData.filingHistory : undefined,
      filingRangeSummary,
      fyTurnovers: rawData.fyTurnovers && typeof rawData.fyTurnovers === 'object' ? rawData.fyTurnovers : undefined,
      aggregateTurnoverSlab: rawData.aggregateTurnoverSlab || undefined,
      gstCertificate: rawData.gstCertificate,
      gstCertificateName: rawData.gstCertificateName,
    };

    const hasMeaningfulData = Boolean(
      payload.gstin ||
      payload.legalName ||
      payload.tradeName ||
      payload.mobile ||
      payload.email ||
      payload.dob ||
      payload.gstCertificate ||
      (payload.stakeholders && payload.stakeholders.length > 0) ||
      (payload.bankDetails && (payload.bankDetails.accountNo || payload.bankDetails.ifsc || payload.bankDetails.bankName)) ||
      (payload.filingHistory && payload.filingHistory.length > 0)
    );

    if (!hasMeaningfulData) {
      setSyncState('error');
      setErrorText(
        'GST Portal did not return profile, mobile, email, REG-06, bank or return data. Make sure you are logged into a taxpayer GST Portal tab and try syncing via the Clientify Chrome Extension.'
      );
      toast.error('No GST data extracted — please use Chrome Extension Sync!');
      return;
    }

    let vaultLinked = false;
    let driveUrl: string | undefined;
    let gmailUrl: string | undefined;

    if (payload.gstCertificate && getGoogleDriveAccessToken()) {
      setSyncState('archiving');
      setStageMessage('Saving Form GST REG-06 PDF to your configured Gmail & Google Drive Vault...');
      try {
        const archived = await archiveCertificateToGoogleVault({
          dataUrl: payload.gstCertificate,
          fileName: payload.gstCertificateName || `${payload.gstin || 'GST'}_REG06.pdf`,
          gstin: payload.gstin || gstin || 'GST',
          clientName: payload.tradeName || payload.legalName || tradeName || legalName || 'GST Client',
        });
        payload.gstCertificateDriveId = archived.driveId;
        payload.gstCertificateDriveUrl = archived.driveUrl;
        payload.gstCertificateGmailId = archived.gmailId;
        payload.gstCertificateGmailUrl = archived.gmailUrl;
        payload.gstCertificateGmailAccount = archived.gmailAccount;
        payload.gstCertificateSavedAt = archived.savedAt;
        driveUrl = archived.driveUrl;
        gmailUrl = archived.gmailUrl;
        vaultLinked = Boolean(driveUrl || gmailUrl);
      } catch {
        // Keep REG-06 PDF locally attached
      }
    }

    onApply(payload);

    const bankStr = payload.bankDetails?.accountNo
      ? `${payload.bankDetails.bankName || 'Bank'} • A/c ${payload.bankDetails.accountNo}${payload.bankDetails.ifsc ? ` (${payload.bankDetails.ifsc})` : ''}`
      : payload.bankDetails?.bankName || payload.bankDetails?.ifsc || '';

    setSyncedSummary({
      gstin: payload.gstin,
      legalName: payload.legalName || payload.tradeName,
      stakeholdersCount: payload.stakeholders?.length || 0,
      bankSummary: bankStr || undefined,
      filingRange: filingRangeSummary,
      hasReg06: Boolean(payload.gstCertificate),
      vaultLinked,
      driveUrl,
      gmailUrl,
      mobile: payload.mobile,
      email: payload.email,
      dob: payload.dob,
      stepWarnings: stepWarnings?.length ? stepWarnings : undefined,
    });
    setSyncState('completed');
    setStageMessage('All extracted GST Portal details applied across all 4 form steps!');
    toast.success(
      vaultLinked
        ? 'GST Sync Complete! Form updated & REG-06 archived to Gmail/Drive.'
        : 'GST Sync Complete! Profile, Partners, Bank & Return History updated.'
    );
  };

  // Chrome Extension Bridge Listener
  useEffect(() => {
    const checkDatasetConnected = () => {
      if (document.documentElement?.dataset?.clientifyExtVersion) {
        setExtensionInstalled(true);
        return true;
      }
      return false;
    };

    const pingExtension = () => {
      checkDatasetConnected();
      window.postMessage({ type: 'CLIENTIFY_EXTENSION_PING' }, '*');
    };

    const handleExtensionMessage = async (event: MessageEvent) => {
      if (event.source !== window || !event.data || typeof event.data !== 'object') return;
      const msg = event.data;

      if (msg.type === 'CLIENTIFY_EXTENSION_READY') {
        setExtensionInstalled(true);
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_PASSWORD_UPDATED' && msg.portal === 'gst' && msg.newPassword) {
        const cleanNew = String(msg.newPassword).trim();
        if (cleanNew) {
          setLoginPass(cleanNew);
          onCredentialsChange?.(loginUser.trim(), cleanNew);
        }
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_PROGRESS') {
        setErrorText('');
        setSyncState('extracting');
        setStageMessage(msg.stageMessage || 'Extracting GST Portal data from Chrome...');
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_ERROR') {
        setSyncState('error');
        setErrorText(msg.error || 'Chrome Extension sync failed.');
        toast.error(msg.error || 'Chrome Extension sync failed.');
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_RESULT' && msg.extracted) {
        if (msg.extracted.updatedPassword) {
          const cleanNew = String(msg.extracted.updatedPassword).trim();
          if (cleanNew) {
            setLoginPass(cleanNew);
            onCredentialsChange?.(msg.fallbackInput?.username || loginUser.trim(), cleanNew);
          }
        }
        setErrorText('');
        setSyncState('extracting');
        setStageMessage('Normalizing extracted GST Profile, REG-06 PDF, Partners, Bank & Return Timeline...');
        try {
          const normalizedResp = await api.normalizeGstSyncPayload(
            msg.extracted,
            msg.fallbackInput || {
              gstin: gstin.trim().toUpperCase(),
              regDate,
              cancelDate,
            }
          );
          await handleFinalizeExtraction(
            normalizedResp.data || {},
            Array.isArray(msg.extracted?.stepWarnings) ? msg.extracted.stepWarnings : undefined
          );
        } catch (err: any) {
          setSyncState('error');
          const m = err?.message || 'Failed to process extracted Chrome data.';
          setErrorText(m);
          toast.error(m);
        }
      }
    };

    window.addEventListener('message', handleExtensionMessage);
    window.addEventListener('focus', pingExtension);
    pingExtension();
    const retryTimer = window.setTimeout(pingExtension, 600);

    return () => {
      window.removeEventListener('message', handleExtensionMessage);
      window.removeEventListener('focus', pingExtension);
      window.clearTimeout(retryTimer);
    };
  }, [gstin, regDate, cancelDate, tradeName, legalName]);

  useEffect(() => {
    return () => {
      stopPolling();
      if (activeSessionRef.current) {
        api.closeGstLoginSession(activeSessionRef.current).catch(() => {});
        activeSessionRef.current = null;
      }
    };
  }, []);

  // Chrome Extension Actions
  const handleExtOpenGstLogin = (clearCookies = false) => {
    onCredentialsChange?.(loginUser.trim(), loginPass);
    setErrorText('');
    setSyncState('extracting');
    setStageMessage(
      autoFillOnOpen
        ? 'GST Login tab opened & ID/Password filling... Enter CAPTCHA & click Login; after login we wait 5s and fetch via direct GST APIs!'
        : 'GST Login tab opened! Log in manually there & Clientify will wait 5s and fetch via direct GST APIs!'
    );
    window.postMessage(
      {
        type: 'CLIENTIFY_EXTENSION_OPEN_LOGIN',
        payload: {
          gstin: gstin.trim().toUpperCase(),
          username: autoFillOnOpen ? loginUser.trim() : '',
          password: autoFillOnOpen ? loginPass : '',
          clearCookies,
          regDate,
          cancelDate,
          fetchDobViaNonCore: localStorage.getItem('clientify_gst_fetch_noncore_dob') !== 'false',
          autoLogoutAfterSync: localStorage.getItem('clientify_gst_auto_logout') !== 'false',
        },
      },
      '*'
    );
  };

  const handleExtSyncActiveTab = () => {
    onCredentialsChange?.(loginUser.trim(), loginPass);
    setErrorText('');
    setSyncState('extracting');
    setStageMessage('Reading logged-in GST Portal tab in Chrome...');
    window.postMessage(
      {
        type: 'CLIENTIFY_EXTENSION_START_SYNC',
        payload: {
          gstin: gstin.trim().toUpperCase(),
          regDate,
          cancelDate,
          fetchDobViaNonCore: localStorage.getItem('clientify_gst_fetch_noncore_dob') !== 'false',
          autoLogoutAfterSync: localStorage.getItem('clientify_gst_auto_logout') !== 'false',
        },
      },
      '*'
    );
  };

  const handleExtPullLast = () => {
    setErrorText('');
    window.postMessage({ type: 'CLIENTIFY_EXTENSION_GET_LAST' }, '*');
  };

  const handleCopyExtPath = async () => {
    try {
      await navigator.clipboard.writeText(EXTENSION_FOLDER_PATH);
      toast.success('Chrome Extension folder path copied! Paste it in Chrome > Load unpacked.');
    } catch {
      toast.info(EXTENSION_FOLDER_PATH);
    }
  };

  // In-App Headless CAPTCHA fallback actions
  const initCaptchaSession = async () => {
    stopPolling();
    if (activeSessionRef.current) {
      await api.closeGstLoginSession(activeSessionRef.current).catch(() => {});
      activeSessionRef.current = null;
    }

    setShowInAppCaptchaMode(true);
    setErrorText('');
    setCaptchaInput('');
    setOtpInput('');
    setSyncedSummary(null);
    setSyncState('loading_captcha');
    setStageMessage('Loading live CAPTCHA from GST Portal...');

    try {
      const started = await api.startGstLoginSession({
        gstin: gstin.trim().toUpperCase(),
        username: (loginUser || username || gstin || '').trim(),
        password: loginPass || password || '',
        regDate,
        cancelDate,
      });

      activeSessionRef.current = started.sessionId;
      setSessionId(started.sessionId);
      setCaptchaImage(started.captchaImage || '');
      setStageMessage(started.stageMessage || 'Enter CAPTCHA letters/numbers shown and click Login.');
      setSyncState('awaiting_login');
    } catch (err: any) {
      setSyncState('error');
      setErrorText(err?.message || 'Could not load CAPTCHA from GST Portal.');
    }
  };

  const beginExtractionPolling = (sid: string) => {
    stopPolling();
    setSyncState('extracting');

    pollTimerRef.current = window.setInterval(async () => {
      try {
        const st = await api.getGstLoginSessionStatus(sid);
        setStageMessage(st.stageMessage || 'Auto-fetching GST details...');

        if (st.status === 'completed' && st.data) {
          stopPolling();
          activeSessionRef.current = null;
          setSessionId(null);
          await handleFinalizeExtraction(st.data);
        } else if (st.status === 'failed' || st.status === 'cancelled') {
          stopPolling();
          activeSessionRef.current = null;
          setSessionId(null);
          setSyncState('error');
          setErrorText(st.error || st.stageMessage || 'GST Portal extraction failed.');
          toast.error(st.error || 'GST Portal extraction failed.');
        }
      } catch (pollErr: any) {
        stopPolling();
        activeSessionRef.current = null;
        setSessionId(null);
        setSyncState('error');
        setErrorText(pollErr?.message || 'Lost connection to GST extraction session.');
      }
    }, 1000);
  };

  const handleRefreshCaptcha = async () => {
    const sid = sessionId || activeSessionRef.current;
    if (!sid) {
      await initCaptchaSession();
      return;
    }
    try {
      setErrorText('');
      const refreshed = await api.refreshGstLoginCaptcha(sid);
      setCaptchaImage(refreshed.captchaImage);
      setCaptchaInput('');
    } catch {
      await initCaptchaSession();
    }
  };

  const handleSubmitLogin = async () => {
    const sid = sessionId || activeSessionRef.current;
    if (!sid) {
      await initCaptchaSession();
      return;
    }
    const cleanUser = loginUser.trim();
    const cleanPass = loginPass;
    const cleanCap = captchaInput.trim();

    if (!cleanUser || !cleanPass || !cleanCap) {
      toast.error('Please enter User ID, Password, and CAPTCHA');
      return;
    }

    onCredentialsChange?.(cleanUser, cleanPass);
    setErrorText('');
    setSyncState('submitting_login');
    setStageMessage('Logging into GST Portal with your CAPTCHA...');

    try {
      const res = await api.submitGstLoginCredentials(sid, {
        username: cleanUser,
        password: cleanPass,
        captcha: cleanCap,
      });

      if (res.status === 'extracting') {
        setStageMessage(res.stageMessage);
        beginExtractionPolling(sid);
      } else if (res.status === 'awaiting_otp') {
        setSyncState('awaiting_otp');
        setStageMessage(res.stageMessage);
        toast.info('GST Portal sent a 6-digit OTP to your email/mobile.');
      } else {
        setSyncState('awaiting_login');
        if (res.captchaImage) setCaptchaImage(res.captchaImage);
        setCaptchaInput('');
        setStageMessage(res.stageMessage || 'Enter new CAPTCHA and retry.');
        if (res.error) {
          setErrorText(res.error);
          toast.error(res.error);
        }
      }
    } catch (err: any) {
      setSyncState('awaiting_login');
      const msg = err?.message || 'GST login attempt failed.';
      setErrorText(msg);
      toast.error(msg);
      await handleRefreshCaptcha().catch(() => {});
    }
  };

  const handleSubmitOtp = async () => {
    const sid = sessionId || activeSessionRef.current;
    if (!sid) return;
    if (!otpInput.trim()) {
      toast.error('Please enter the OTP');
      return;
    }

    setErrorText('');
    setSyncState('submitting_login');
    setStageMessage('Verifying OTP on GST Portal...');

    try {
      const res = await api.submitGstLoginOtp(sid, otpInput.trim());
      if (res.status === 'extracting') {
        setStageMessage(res.stageMessage);
        beginExtractionPolling(sid);
      } else if (res.status === 'awaiting_otp') {
        setSyncState('awaiting_otp');
        if (res.error) setErrorText(res.error);
      } else {
        setSyncState('awaiting_login');
        if (res.captchaImage) setCaptchaImage(res.captchaImage);
        setCaptchaInput('');
        if (res.error) setErrorText(res.error);
      }
    } catch (err: any) {
      setSyncState('awaiting_otp');
      setErrorText(err?.message || 'OTP verification failed.');
    }
  };

  const isBusy =
    syncState === 'loading_captcha' ||
    syncState === 'submitting_login' ||
    syncState === 'extracting' ||
    syncState === 'archiving';

  return (
    <div className="bg-gradient-to-br from-emerald-50 via-white to-indigo-50/70 dark:from-slate-900 dark:via-slate-900 dark:to-emerald-950/30 border-2 border-emerald-300/90 dark:border-emerald-700/70 rounded-2xl p-4 sm:p-5 space-y-4 shadow-md">
      {/* Header & Extension Status Badge */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-emerald-600 text-white">
              🧩 Chrome Extension Real-Browser Auto-Sync
            </span>
            {extensionInstalled ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300">
                🟢 Extension Connected
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                ⚪ Extension Not Loaded Yet
              </span>
            )}
          </div>
          <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-1.5">
            Direct GST Portal Sync via Chrome Browser Extension (100% Reliable)
          </h4>
          <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
            GST Portal headless requests ko block karta hai — isliye Chrome Extension aapke apne Chrome tab me login ke baad seedhe <strong>My Profile, Partners/Proprietor (DOB, Mobile, Email), REG-06 PDF (+ Gmail/Drive Link), Bank A/c &amp; IFSC, aur Return History Timeline</strong> fetch karke yahan bhej deta hai.
          </p>
        </div>
      </div>

      {/* Credentials Bar (Visible Password per user preference) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-white/90 dark:bg-slate-800/80 p-3 rounded-xl border border-slate-200/80 dark:border-slate-700/70">
        <div className="space-y-1">
          <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            GST Portal User ID
          </label>
          <input
            type="text"
            value={loginUser}
            onChange={(e) => {
              setLoginUser(e.target.value);
              onCredentialsChange?.(e.target.value, loginPass);
            }}
            placeholder="GST Portal Username"
            className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-emerald-500/20"
          />
        </div>
        <div className="space-y-1">
          <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            GST Portal Password (Visible)
          </label>
          <input
            type="text"
            value={loginPass}
            onChange={(e) => {
              setLoginPass(e.target.value);
              onCredentialsChange?.(loginUser, e.target.value);
            }}
            placeholder="GST Portal Password"
            className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono font-medium text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-emerald-500/20"
          />
        </div>
      </div>

      {/* Primary Chrome Extension Flow */}
      {extensionInstalled ? (
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={syncState === 'archiving'}
            onClick={() => handleExtOpenGstLogin(false)}
            className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm transition-colors flex items-center gap-2"
          >
            <span>🌐</span>
            <span>Open GST Login in Edge/Chrome &amp; Auto-Sync</span>
          </button>
          <button
            type="button"
            disabled={syncState === 'archiving'}
            onClick={handleExtSyncActiveTab}
            className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm transition-colors flex items-center gap-2"
          >
            <span>⚡</span>
            <span>Already Logged In? Sync Open GST Tab</span>
          </button>
          <button
            type="button"
            disabled={syncState === 'archiving'}
            onClick={() => handleExtOpenGstLogin(true)}
            className="px-3 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 hover:bg-amber-100 text-amber-800 dark:text-amber-200 text-xs font-semibold"
            title="Use if GST Portal keeps showing Access Denied due to stale session cookies"
          >
            🧹 Reset GST Cookies &amp; Open Login
          </button>
          <button
            type="button"
            onClick={handleExtPullLast}
            className="px-3 py-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 text-slate-700 dark:text-slate-200 text-xs font-semibold"
          >
            📥 Pull Last Extension Sync
          </button>
          <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 cursor-pointer pl-1">
            <input
              type="checkbox"
              checked={autoFillOnOpen}
              onChange={(e) => setAutoFillOnOpen(e.target.checked)}
              className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            <span>Auto-fill ID &amp; Password on GST Login</span>
          </label>
        </div>
      ) : (
        <div className="bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl p-3.5 space-y-2.5">
          <div className="text-xs font-bold text-amber-900 dark:text-amber-200">
            1-Time Edge / Chrome Extension Setup (Takes 20 Seconds):
          </div>
          <ol className="text-[11px] text-amber-800 dark:text-amber-300 space-y-1 list-decimal list-inside leading-relaxed">
            <li>
              <strong>Kisi bhi doosre laptop par setup karne ke liye:</strong> neeche <strong>Download Extension (.zip)</strong> dabayein &amp; extract karein (ya is PC par direct path copy karein).
            </li>
            <li>
              Edge me kholein:{' '}
              <span className="font-mono font-bold bg-white/80 dark:bg-slate-900 px-1.5 py-0.5 rounded">
                edge://extensions
              </span>{' '}
              (Chrome me <span className="font-mono font-bold">chrome://extensions</span>)
            </li>
            <li>Top-right / Left sidebar par <strong>Developer mode</strong> toggle ON karein.</li>
            <li>
              <strong>Load unpacked</strong> click karke extracted folder select karein (is laptop par direct path:{' '}
              <span className="font-mono font-bold bg-white/80 dark:bg-slate-900 px-1.5 py-0.5 rounded break-all">
                {EXTENSION_FOLDER_PATH}
              </span>).
            </li>
            <li>
              Extension load/reload hone ke baad <strong>is Clientify tab ko ek baar Refresh (F5)</strong> karein (<em>Service worker (Inactive)</em> idle state normal hota hai — Settings &gt; Browser Extension me bhi download &amp; mobile guide mil jayega).
            </li>
          </ol>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <a
              href={api.getGstExtensionBundleUrl()}
              download="clientify-gst-extension.zip"
              onClick={async (e) => {
                e.preventDefault();
                try {
                  await api.downloadGstExtensionZip();
                  toast.success('Extension ZIP downloaded! Extract All -> Load unpacked (folder containing manifest.json).');
                } catch (err: any) {
                  toast.error(err?.message || 'Extension ZIP download failed.');
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs inline-flex items-center gap-1.5 no-underline"
            >
              📥 Download Extension (.zip)
            </a>
            <button
              type="button"
              onClick={handleCopyExtPath}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-xs"
            >
              📋 Copy Local Path
            </button>
            <button
              type="button"
              onClick={() => {
                if (document.documentElement?.dataset?.clientifyExtVersion) {
                  setExtensionInstalled(true);
                  toast.success('Clientify Extension Connected!');
                  return;
                }
                window.postMessage({ type: 'CLIENTIFY_EXTENSION_PING' }, '*');
                window.setTimeout(() => {
                  if (!document.documentElement?.dataset?.clientifyExtVersion) {
                    toast.info('Agar extension Edge me load ho chuka hai to please is Clientify tab ko ek baar F5 Refresh karein (ya edge://extensions me Reload ↻ dabayein).');
                  }
                }, 400);
              }}
              className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200 text-xs font-semibold"
            >
              🔄 Re-Check Connection
            </button>
            <button
              type="button"
              onClick={initCaptchaSession}
              className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold"
            >
              Try In-App CAPTCHA Instead
            </button>
          </div>
        </div>
      )}

      {/* Optional In-App Headless CAPTCHA Section */}
      {extensionInstalled && !showInAppCaptchaMode && (
        <div>
          <button
            type="button"
            onClick={initCaptchaSession}
            className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 underline"
          >
            Or open In-App CAPTCHA login box (secondary)
          </button>
        </div>
      )}

      {showInAppCaptchaMode && syncState !== 'completed' && (
        <div className="space-y-3 bg-white/90 dark:bg-slate-800/80 p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-700/70">
          {syncState !== 'awaiting_otp' ? (
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
              <div className="sm:col-span-5 space-y-1">
                <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                  Live GST Portal CAPTCHA
                </label>
                <div className="flex items-center gap-2">
                  <div className="h-10 min-w-[145px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 flex items-center justify-center overflow-hidden">
                    {captchaImage ? (
                      <img src={captchaImage} alt="GST Login CAPTCHA" className="h-9 w-auto object-contain" />
                    ) : (
                      <span className="text-[11px] text-slate-400">
                        {syncState === 'loading_captcha' ? 'Loading CAPTCHA...' : 'Click Refresh'}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={handleRefreshCaptcha}
                    className="h-10 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 text-xs font-semibold text-slate-700 dark:text-slate-300 disabled:opacity-50"
                    title="Refresh GST CAPTCHA"
                  >
                    🔄
                  </button>
                </div>
              </div>

              <div className="sm:col-span-4 space-y-1">
                <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                  Type CAPTCHA *
                </label>
                <input
                  type="text"
                  disabled={syncState !== 'awaiting_login'}
                  value={captchaInput}
                  onChange={(e) => setCaptchaInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSubmitLogin();
                    }
                  }}
                  placeholder="Enter CAPTCHA numbers"
                  className="w-full h-10 px-3 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-xs font-mono font-bold tracking-wider text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-emerald-500/30 disabled:opacity-60"
                />
              </div>

              <div className="sm:col-span-3">
                <button
                  type="button"
                  disabled={syncState !== 'awaiting_login' || !loginUser.trim() || !loginPass || !captchaInput.trim()}
                  onClick={handleSubmitLogin}
                  className="w-full h-10 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm transition-colors flex items-center justify-center gap-1.5"
                >
                  <span>🔐</span>
                  <span>Login &amp; Auto-Fetch</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end bg-amber-50/70 dark:bg-amber-950/30 p-3 rounded-xl border border-amber-200 dark:border-amber-800">
              <div className="sm:col-span-8 space-y-1">
                <label className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
                  GST Portal 6-Digit OTP *
                </label>
                <input
                  type="text"
                  value={otpInput}
                  onChange={(e) => setOtpInput(e.target.value.trim())}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSubmitOtp();
                    }
                  }}
                  placeholder="Enter 6-digit OTP"
                  maxLength={8}
                  className="w-full h-10 px-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-xs font-mono font-bold tracking-widest text-slate-900 dark:text-slate-100 outline-none"
                />
              </div>
              <div className="sm:col-span-4 flex gap-2">
                <button
                  type="button"
                  onClick={handleSubmitOtp}
                  disabled={!otpInput.trim()}
                  className="flex-1 h-10 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm"
                >
                  ✓ Verify OTP &amp; Sync
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Live Progress */}
      {isBusy && stageMessage && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-800 dark:text-indigo-200 text-xs font-semibold">
          <span className="h-3.5 w-3.5 rounded-full border-2 border-indigo-600 border-t-transparent animate-spin shrink-0" />
          <span>{stageMessage}</span>
        </div>
      )}

      {errorText && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 font-medium flex items-center justify-between gap-2">
          <span>⚠️ {errorText}</span>
        </div>
      )}

      {/* Completed Summary */}
      {syncState === 'completed' && syncedSummary && (
        <div className="p-3.5 rounded-xl bg-emerald-100/70 dark:bg-emerald-950/50 border border-emerald-300 dark:border-emerald-700/70 space-y-2">
          <div className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
            ✅ Auto-Fetch Complete — All Form Steps Updated Automatically!
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] text-emerald-800 dark:text-emerald-300">
            {syncedSummary.gstin && (
              <div><strong>GSTIN:</strong> <span className="font-mono font-bold">{syncedSummary.gstin}</span></div>
            )}
            {syncedSummary.legalName && (
              <div><strong>Business:</strong> {syncedSummary.legalName}</div>
            )}
            {syncedSummary.mobile && (
              <div><strong>Mobile:</strong> {syncedSummary.mobile}</div>
            )}
            {syncedSummary.email && (
              <div><strong>Email:</strong> {syncedSummary.email}</div>
            )}
            {syncedSummary.dob && (
              <div><strong>DOB:</strong> {syncedSummary.dob}</div>
            )}
            <div><strong>Partners / Signatories:</strong> {syncedSummary.stakeholdersCount} synced</div>
            {syncedSummary.bankSummary && (
              <div><strong>Bank Details:</strong> {syncedSummary.bankSummary}</div>
            )}
            {syncedSummary.filingRange && (
              <div><strong>Filed Return Range:</strong> {syncedSummary.filingRange}</div>
            )}
            <div>
              <strong>REG-06 Certificate PDF:</strong>{' '}
              {syncedSummary.hasReg06
                ? (syncedSummary.vaultLinked ? 'Downloaded & Saved to Gmail/Drive ✓' : 'Downloaded & Attached to Step 2 ✓')
                : 'Not found on portal'}
            </div>
          </div>
          {(syncedSummary.driveUrl || syncedSummary.gmailUrl) && (
            <div className="flex flex-wrap gap-2 pt-1">
              {syncedSummary.driveUrl && (
                <a
                  href={syncedSummary.driveUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold hover:underline"
                >
                  📂 Open Drive REG-06 ↗
                </a>
              )}
              {syncedSummary.gmailUrl && (
                <a
                  href={syncedSummary.gmailUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300 text-[11px] font-bold hover:underline"
                >
                  ✉️ Open Gmail Saved Copy ↗
                </a>
              )}
            </div>
          )}
          {syncedSummary.stepWarnings && syncedSummary.stepWarnings.length > 0 && (
            <div className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50/90 dark:bg-amber-950/40 px-2.5 py-1.5 rounded-lg border border-amber-200 dark:border-amber-800">
              ℹ️ {syncedSummary.stepWarnings.join(' | ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
