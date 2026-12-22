import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Client, GstReturnLookupResult } from '../types';
import { api } from '../services/api';
import { openGstSearchTaxpayerPage } from '../services/extensionPasswordSync';
import { toast } from 'sonner';

export type ReturnFetchMode = 'monthly' | 'quarterly' | 'composition' | 'gstr4' | 'gstr9';

interface GSTReturnFetchButtonProps {
  client: Client;
  onClick: (client: Client) => void;
  compact?: boolean;
  title?: string;
}

export const GSTReturnFetchButton: React.FC<GSTReturnFetchButtonProps> = ({
  client,
  onClick,
  compact = false,
  title = 'Fetch Return Status from GST Portal',
}) => {
  const hasValidGstin = Boolean(client?.gstProfile?.gstin && client.gstProfile.gstin.trim().length === 15);
  return (
    <button
      type="button"
      disabled={!hasValidGstin}
      onClick={(e) => {
        e.stopPropagation();
        if (hasValidGstin) onClick(client);
      }}
      title={hasValidGstin ? title : '15-digit GSTIN required to fetch return status'}
      className={`${compact ? 'h-7 w-7' : 'h-8 w-8'} rounded-lg border transition-all flex items-center justify-center shadow-2xs shrink-0 ${
        hasValidGstin
          ? 'bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white border-emerald-200 hover:border-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/80 dark:hover:bg-emerald-600 dark:hover:text-white cursor-pointer active:scale-95'
          : 'bg-slate-100 text-slate-300 border-slate-200 dark:bg-slate-800/50 dark:text-slate-600 dark:border-slate-700 cursor-not-allowed'
      }`}
    >
      <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2.2}
          d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
        />
      </svg>
    </button>
  );
};

interface GSTReturnFetchModalProps {
  isOpen: boolean;
  onClose: () => void;
  client: Client | null;
  mode: ReturnFetchMode;
  selectedYear: string;
  selectedPeriod: string;
  onApplyUpdates: (result: GstReturnLookupResult, applyFullFy: boolean) => Promise<number>;
}

const MODE_META: Record<ReturnFetchMode, { label: string; returns: string }> = {
  monthly: { label: 'Monthly Regular Returns', returns: 'GSTR-1 & GSTR-3B' },
  quarterly: { label: 'Quarterly QRMP Returns', returns: 'IFF / GSTR-1 & GSTR-3B' },
  composition: { label: 'Composition Quarterly', returns: 'CMP-08' },
  gstr4: { label: 'Composition Annual Return', returns: 'GSTR-4 (Annual)' },
  gstr9: { label: 'Regular Annual Return', returns: 'GSTR-9 & GSTR-9C' },
};

const FILTER_RELEVANT_TYPES: Record<ReturnFetchMode, Set<string>> = {
  monthly: new Set(['GSTR1', 'GSTR3B', 'GSTR1A']),
  quarterly: new Set(['GSTR1', 'GSTR3B', 'GSTR1A']),
  composition: new Set(['CMP08']),
  gstr4: new Set(['GSTR4X', 'GSTR4']),
  gstr9: new Set(['GSTR9', 'GSTR9C']),
};

export const GSTReturnFetchModal: React.FC<GSTReturnFetchModalProps> = ({
  isOpen,
  onClose,
  client,
  mode,
  selectedYear,
  selectedPeriod,
  onApplyUpdates,
}) => {
  const [sessionId, setSessionId] = useState('');
  const [captchaImage, setCaptchaImage] = useState('');
  const [captchaInput, setCaptchaInput] = useState('');
  const [isLoadingCaptcha, setIsLoadingCaptcha] = useState(false);
  const [isFetching, setIsFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GstReturnLookupResult | null>(null);
  const [updatedCount, setUpdatedCount] = useState<number>(0);

  const isSinglePeriodMode =
    (mode === 'monthly' && selectedPeriod !== 'All Months') ||
    ((mode === 'quarterly' || mode === 'composition') && selectedPeriod !== 'All Quarters');

  const [applyFullFy, setApplyFullFy] = useState<boolean>(!isSinglePeriodMode);
  const captchaInputRef = useRef<HTMLInputElement>(null);

  const loadCaptcha = useCallback(async (focusInput = true, preserveError = false) => {
    setIsLoadingCaptcha(true);
    if (!preserveError) setError(null);
    setCaptchaInput('');
    try {
      const res = await api.getGstCaptcha();
      setSessionId(res.sessionId);
      setCaptchaImage(res.captchaImage);
      if (focusInput) {
        setTimeout(() => captchaInputRef.current?.focus(), 60);
      }
    } catch (err: any) {
      setSessionId('');
      setCaptchaImage('');
      setError(err?.message || 'Unable to load CAPTCHA from GST Portal.');
    } finally {
      setIsLoadingCaptcha(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setResult(null);
    setUpdatedCount(0);
    setError(null);
    setApplyFullFy(!isSinglePeriodMode);
    loadCaptcha(true);
  }, [isOpen, isSinglePeriodMode, loadCaptcha]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !client) return null;
  if (typeof document === 'undefined') return null;

  const gstin = (client.gstProfile?.gstin || '').trim().toUpperCase();
  const meta = MODE_META[mode];

  const handleSubmit = async () => {
    if (gstin.length !== 15) {
      setError('Valid 15-character GSTIN is missing for this client.');
      return;
    }
    if (!sessionId) {
      await loadCaptcha(true);
      return;
    }
    if (!captchaInput.trim()) {
      setError('Please enter the CAPTCHA characters shown above.');
      captchaInputRef.current?.focus();
      return;
    }

    setIsFetching(true);
    setError(null);
    try {
      const data = await api.lookupGstinReturns({
        gstin,
        fy: selectedYear,
        captcha: captchaInput.trim(),
        sessionId,
      });

      const appliedCount = await onApplyUpdates(data, applyFullFy);
      setResult(data);
      setUpdatedCount(appliedCount);
      setSessionId('');
      setCaptchaImage('');
      setCaptchaInput('');

      if (data.noRecords) {
        toast.info(`GST Portal returned 0 filing records for FY ${selectedYear}.`);
      } else {
        toast.success(
          `Synced ${appliedCount} status${appliedCount === 1 ? '' : 'es'} from GST Portal for ${client.tradeName || client.legalName}!`
        );
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to fetch return filing status.';
      setError(msg);
      if (err?.code === 'INVALID_CAPTCHA' || err?.code === 'SESSION_EXPIRED' || err?.code === 'PORTAL_TIMEOUT') {
        await loadCaptcha(true, true);
      } else {
        setSessionId('');
        setCaptchaImage('');
        setCaptchaInput('');
      }
    } finally {
      setIsFetching(false);
    }
  };

  const displayRecords = result
    ? (() => {
        const relevant = result.records.filter(r => FILTER_RELEVANT_TYPES[mode].has(r.rtntype));
        return relevant.length > 0 ? relevant : result.records;
      })()
    : [];

  return createPortal(
    <div
      className="fixed inset-0 z-[999999] flex items-center justify-center p-3 sm:p-4 bg-slate-950/75 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <header className="px-5 py-4 bg-slate-900 dark:bg-slate-950 text-white flex items-center justify-between gap-3 border-b border-slate-800 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                {meta.label}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] font-mono text-indigo-300">
                FY {selectedYear}
              </span>
            </div>
            <h3 className="text-sm sm:text-base font-bold truncate mt-0.5">
              {client.tradeName || client.legalName}
            </h3>
            <p className="text-[11px] font-mono text-slate-400 truncate">
              {gstin || 'NO GSTIN'} · Fetching {meta.returns}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 rounded-xl bg-white/10 hover:bg-white/20 text-slate-300 hover:text-white flex items-center justify-center transition-colors shrink-0 cursor-pointer"
            title="Close (Esc)"
          >
            ✕
          </button>
        </header>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto no-scrollbar">
          {/* Scope indicator */}
          <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/70 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                Sync Scope:
              </span>
              <span className="font-bold text-indigo-600 dark:text-indigo-400">
                {applyFullFy
                  ? `Full FY ${selectedYear}`
                  : `${selectedPeriod} (FY ${selectedYear})`}
              </span>
            </div>

            {isSinglePeriodMode && (
              <label className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer select-none pt-1 border-t border-slate-200/70 dark:border-slate-700/60">
                <input
                  type="checkbox"
                  checked={applyFullFy}
                  onChange={(e) => setApplyFullFy(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>Also update all visible periods in FY {selectedYear}</span>
              </label>
            )}
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-xs text-rose-600 dark:text-rose-400 flex flex-wrap items-center justify-between gap-2">
              <span>⚠️ {error}</span>
              <button
                type="button"
                onClick={() => openGstSearchTaxpayerPage(client?.gstProfile?.gstin)}
                className="text-[11px] font-semibold underline shrink-0 cursor-pointer"
              >
                Open GST Portal ↗
              </button>
            </div>
          )}

          {/* CAPTCHA Input Form */}
          {!result && (
            <div className="space-y-3">
              <div className="flex items-center gap-2.5">
                <div className="h-12 flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white flex items-center justify-center overflow-hidden">
                  {isLoadingCaptcha ? (
                    <span className="text-xs text-slate-500 font-medium animate-pulse">
                      Loading GST CAPTCHA...
                    </span>
                  ) : captchaImage ? (
                    <img
                      src={captchaImage}
                      alt="GST Portal CAPTCHA"
                      className="h-full w-full object-contain select-none"
                    />
                  ) : (
                    <span className="text-xs text-slate-400">CAPTCHA unavailable</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => loadCaptcha(true)}
                  disabled={isLoadingCaptcha || isFetching}
                  className="h-12 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer shrink-0"
                >
                  ↻ Refresh
                </button>
              </div>

              <div className="flex items-center gap-2">
                <input
                  ref={captchaInputRef}
                  type="text"
                  value={captchaInput}
                  onChange={(e) => setCaptchaInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSubmit();
                    }
                  }}
                  disabled={isLoadingCaptcha || isFetching}
                  placeholder="Enter CAPTCHA code shown above"
                  autoComplete="off"
                  className="flex-1 h-11 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3.5 rounded-xl font-mono font-bold text-sm tracking-widest text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={handleSubmit}
                  disabled={isLoadingCaptcha || isFetching || !captchaInput.trim()}
                  className="h-11 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold shadow-sm transition-all cursor-pointer shrink-0"
                >
                  {isFetching ? 'Fetching...' : 'Fetch & Update'}
                </button>
              </div>
            </div>
          )}

          {/* Live Result Summary & Preview */}
          {result && (
            <div className="space-y-3 animate-in fade-in duration-150">
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/80 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
                <div>
                  <p className="font-bold">
                    ✅ {result.noRecords ? 'No filed returns returned on GST Portal' : `Updated ${updatedCount} status cell${updatedCount === 1 ? '' : 's'} in app!`}
                  </p>
                  <p className="text-[11px] opacity-85">
                    Fetched from GST Portal for FY {result.fy} ({displayRecords.length} portal entries)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setResult(null);
                    loadCaptcha(true);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white/80 dark:bg-slate-900/60 border border-emerald-200 dark:border-emerald-700 text-[11px] font-semibold hover:bg-white cursor-pointer shrink-0"
                >
                  Fetch Again
                </button>
              </div>

              {displayRecords.length > 0 && (
                <div className="max-h-60 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700/80 divide-y divide-slate-100 dark:divide-slate-800">
                  {displayRecords.map((rec, i) => (
                    <div
                      key={`${rec.rtntype}_${rec.period}_${i}`}
                      className="px-3 py-2 flex items-center justify-between gap-2 text-xs bg-white dark:bg-slate-900"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-mono text-[10px] font-bold shrink-0">
                          {rec.rtntype}
                        </span>
                        <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                          {rec.period}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {rec.dof && (
                          <span className="text-[10px] font-mono text-slate-400">
                            {rec.dof}
                          </span>
                        )}
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border ${
                            rec.isFiled
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                              : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                          }`}
                        >
                          {rec.status}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <footer className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer transition-colors"
          >
            {result ? 'Done' : 'Cancel'}
          </button>
        </footer>
      </div>
    </div>,
    document.body
  );
};
