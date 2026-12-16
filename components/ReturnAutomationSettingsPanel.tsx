import React, { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Download,
  Laptop,
  LogOut,
  Mail,
  Puzzle,
  ReceiptIndianRupee,
  RefreshCw,
  Scale,
  ShieldCheck,
  Sliders,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { Client, GoogleVaultSettings, InvoiceRecord, InvoiceSettings } from '../types';
import { api } from '../services/api';
import { useModuleData } from '../hooks/useModuleData';
import {
  ALL_GOOGLE_SCOPES,
  connectGoogleWithScopes,
  getGoogleAccessToken,
  getGoogleAccountEmail,
  getGoogleVaultSettingsLocal,
  hasGoogleScope,
  loadGoogleVaultSettings,
  saveGoogleVaultSettings,
} from '../services/googleWorkspace';
import {
  findExistingReturnInvoice,
  getDefaultReturnBillingRules,
  isYearlyRetainerCovered,
  loadReturnBillingRules,
  resolveEffectiveBillingTax,
  ReturnBillingRules,
  ReturnBillingScope,
  saveReturnBillingRules,
  SCOPE_META,
} from '../services/returnBillingService';
import {
  getDefaultLitigationBillingRules,
  LITIGATION_SCOPE_META,
  LitigationBillingRules,
  LitigationBillingScope,
  loadLitigationBillingRules,
  saveLitigationBillingRules,
} from '../services/litigationAutomationService';
import { ReturnBillingClientRow, ReturnBillingModal } from './ReturnBillingControls';
import { ReturnMailSyncButton } from './ReturnMailSyncButton';
import {
  FY_MONTHS,
  FY_QUARTERS,
  getDefaultPeriod,
  getStatusLabel,
  hasClientSchemeInFY,
  isClientVisibleInFY,
  YEARS,
} from '../pages/Compliance/GSTReturn/filinglogic/MonthlyFilingLogic';

interface ReturnAutomationSettingsPanelProps {
  onShowMessage?: (msg: { type: 'success' | 'error'; text: string }) => void;
}

const SCOPE_ORDER: ReturnBillingScope[] = [
  'gst_monthly',
  'gst_quarterly',
  'gst_composition',
  'gst_gstr4',
  'gst_gstr9',
  'itr',
  'tax_audit',
];

const QUARTER_R3B_MONTH: Record<string, string> = {
  'April-June (Q1)': 'June',
  'July-September (Q2)': 'September',
  'October-December (Q3)': 'December',
  'January-March (Q4)': 'March',
};

const SCOPE_DATA_KEY: Record<ReturnBillingScope, string> = {
  gst_monthly: 'monthly_filing_page_data',
  gst_quarterly: 'quarterly_filing_page_data',
  gst_composition: 'composition_filing_page_data',
  gst_gstr4: 'gstr4_filing_page_data',
  gst_gstr9: 'gstr9_filing_page_data',
  itr: 'itr_filing_page_data',
  tax_audit: 'tax_audit_filing_page_data',
};

export const NONCORE_DOB_STORAGE_KEY = 'clientify_gst_fetch_noncore_dob';
export const AUTO_LOGOUT_STORAGE_KEY = 'clientify_gst_auto_logout';

/**
 * Centralized Settings hub for Gmail Return Mail Sync, Auto-Bill Rules & Batch Invoicing,
 * and portable GST Extension bundle downloads across laptops and mobile devices.
 */
export const ReturnAutomationSettingsPanel: React.FC<ReturnAutomationSettingsPanelProps> = ({
  onShowMessage,
}) => {
  const queryClient = useQueryClient();
  const defaultPeriod = useMemo(() => getDefaultPeriod(), []);

  // Client, invoice, and active scope filing state
  const { data: clientsRaw = [] } = useModuleData<Client[]>('clients');
  const clients = useMemo(() => (Array.isArray(clientsRaw) ? clientsRaw : []), [clientsRaw]);
  const { data: invoicesRaw = [] } = useModuleData<InvoiceRecord[]>('invoices');
  const invoices = useMemo(() => (Array.isArray(invoicesRaw) ? invoicesRaw : []), [invoicesRaw]);
  const { data: invoiceSettings } = useModuleData<InvoiceSettings>('invoice_settings');

  const [activeScope, setActiveScope] = useState<ReturnBillingScope>('gst_monthly');
  const [selectedYear, setSelectedYear] = useState<string>(defaultPeriod.year);
  const [selectedMonth, setSelectedMonth] = useState<string>(defaultPeriod.month);
  const [selectedQuarter, setSelectedQuarter] = useState<string>(defaultPeriod.quarter);

  const { data: scopePageData } = useModuleData<any>(SCOPE_DATA_KEY[activeScope]);

  // Billing rules state
  const [billingRules, setBillingRules] = useState<ReturnBillingRules>(getDefaultReturnBillingRules);
  const [isSavingRules, setIsSavingRules] = useState(false);
  const [isBatchModalOpen, setIsBatchModalOpen] = useState(false);

  // Litigation Notice & Appeal Billing rules state
  const [litBillingRules, setLitBillingRules] = useState<LitigationBillingRules>(
    getDefaultLitigationBillingRules
  );
  const [activeLitScope, setActiveLitScope] = useState<LitigationBillingScope>('notice_reply');
  const [isSavingLitRules, setIsSavingLitRules] = useState(false);

  // Gmail Return Mail Sync settings
  const [vaultSettings, setVaultSettings] = useState<GoogleVaultSettings>(getGoogleVaultSettingsLocal());
  const [gmailEmail, setGmailEmail] = useState<string | null>(getGoogleAccountEmail());
  const [isGmailReady, setIsGmailReady] = useState<boolean>(
    Boolean(getGoogleAccessToken()) && hasGoogleScope('gmail.readonly')
  );
  const [isConnectingGmail, setIsConnectingGmail] = useState(false);
  const [isSavingMailSettings, setIsSavingMailSettings] = useState(false);

  // GST Extension & Non-Core Amendment DOB state
  const [extVersion, setExtVersion] = useState<string | null>(() => {
    if (typeof document === 'undefined') return null;
    return document.documentElement?.dataset?.clientifyExtVersion || null;
  });
  const [fetchDobViaNonCore, setFetchDobViaNonCore] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return localStorage.getItem(NONCORE_DOB_STORAGE_KEY) !== 'false';
  });
  const [autoLogoutAfterSync, setAutoLogoutAfterSync] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return localStorage.getItem(AUTO_LOGOUT_STORAGE_KEY) !== 'false';
  });

  useEffect(() => {
    loadReturnBillingRules().then(setBillingRules);
    loadLitigationBillingRules().then(setLitBillingRules);
    loadGoogleVaultSettings().then(setVaultSettings);

    const refreshExt = () => {
      if (typeof document !== 'undefined') {
        setExtVersion(document.documentElement?.dataset?.clientifyExtVersion || null);
      }
    };
    refreshExt();
    const timer = window.setInterval(refreshExt, 2500);
    return () => window.clearInterval(timer);
  }, []);

  const refreshGmailState = () => {
    setGmailEmail(getGoogleAccountEmail());
    setIsGmailReady(Boolean(getGoogleAccessToken()) && hasGoogleScope('gmail.readonly'));
  };

  const handleConnectGmail = async () => {
    setIsConnectingGmail(true);
    try {
      const auth = await connectGoogleWithScopes(
        ALL_GOOGLE_SCOPES,
        'consent',
        vaultSettings.monitoredEmail || undefined
      );
      refreshGmailState();
      const updated = await saveGoogleVaultSettings({
        ...vaultSettings,
        connectedEmail: auth.email || vaultSettings.connectedEmail || '',
        monitoredEmail: vaultSettings.monitoredEmail || auth.email || '',
        archiveEmail: vaultSettings.archiveEmail || auth.email || '',
      });
      setVaultSettings(updated);
      toast.success(auth.email ? `Gmail connected: ${auth.email}` : 'Gmail Return Sync connected!');
      onShowMessage?.({ type: 'success', text: 'Gmail connected for Return Auto-Sync' });
    } catch (err: any) {
      const msg = err?.message || 'Failed to connect Gmail.';
      toast.error(msg);
      onShowMessage?.({ type: 'error', text: msg });
    } finally {
      setIsConnectingGmail(false);
    }
  };

  const handleToggleAutoSyncMail = async (enabled: boolean) => {
    setVaultSettings(prev => ({ ...prev, autoSyncReturnMails: enabled }));
    try {
      const saved = await saveGoogleVaultSettings({ autoSyncReturnMails: enabled });
      setVaultSettings(saved);
      toast.success(enabled ? 'Auto-Sync Return Mails enabled' : 'Auto-Sync Return Mails paused');
    } catch (err: any) {
      toast.error(err?.message || 'Could not update Gmail sync setting');
    }
  };

  const handleSaveMailSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingMailSettings(true);
    try {
      const saved = await saveGoogleVaultSettings({
        monitoredEmail: vaultSettings.monitoredEmail,
        monitorLookbackDays: Number(vaultSettings.monitorLookbackDays) || 45,
        autoSyncReturnMails: vaultSettings.autoSyncReturnMails,
      });
      setVaultSettings(saved);
      toast.success('Return Mail Sync settings saved!');
      onShowMessage?.({ type: 'success', text: 'Return Mail Sync preferences saved.' });
    } catch (err: any) {
      const msg = err?.message || 'Failed to save Return Mail Sync preferences';
      toast.error(msg);
      onShowMessage?.({ type: 'error', text: msg });
    } finally {
      setIsSavingMailSettings(false);
    }
  };

  const currentRule = billingRules.scopes[activeScope];
  const { taxRate: effTax } = resolveEffectiveBillingTax(
    currentRule.invoiceType,
    currentRule.taxRate,
    invoiceSettings
  );

  const updateCurrentScopeRule = (patch: Partial<typeof currentRule>) => {
    setBillingRules(prev => ({
      ...prev,
      scopes: {
        ...prev.scopes,
        [activeScope]: { ...prev.scopes[activeScope], ...patch },
      },
    }));
  };

  const handleToggleScopeAutoBill = async (enabled: boolean) => {
    const next: ReturnBillingRules = {
      ...billingRules,
      scopes: {
        ...billingRules.scopes,
        [activeScope]: { ...billingRules.scopes[activeScope], enabled },
      },
    };
    setBillingRules(next);
    try {
      const saved = await saveReturnBillingRules(next);
      setBillingRules(saved);
      toast.success(
        `${SCOPE_META[activeScope].shortLabel} Auto-Bill ${enabled ? 'Enabled' : 'Disabled'}`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update Auto-Bill toggle');
    }
  };

  const handleSaveBillingRules = async () => {
    setIsSavingRules(true);
    try {
      const saved = await saveReturnBillingRules(billingRules);
      setBillingRules(saved);
      toast.success(`${SCOPE_META[activeScope].shortLabel} Auto-Bill rules saved!`);
      onShowMessage?.({
        type: 'success',
        text: `${SCOPE_META[activeScope].shortLabel} Auto-Bill rules saved`,
      });
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save Auto-Bill rules');
    } finally {
      setIsSavingRules(false);
    }
  };

  const currentLitRule = litBillingRules.scopes[activeLitScope];
  const litEffTax = resolveEffectiveBillingTax(
    currentLitRule.invoiceType,
    currentLitRule.taxRate,
    invoiceSettings
  ).taxRate;

  const updateCurrentLitRule = (patch: Partial<LitigationBillingRules['scopes'][LitigationBillingScope]>) => {
    setLitBillingRules(prev => ({
      ...prev,
      scopes: {
        ...prev.scopes,
        [activeLitScope]: {
          ...prev.scopes[activeLitScope],
          ...patch,
        },
      },
    }));
  };

  const handleToggleLitScope = async (enabled: boolean) => {
    const next: LitigationBillingRules = {
      ...litBillingRules,
      scopes: {
        ...litBillingRules.scopes,
        [activeLitScope]: {
          ...litBillingRules.scopes[activeLitScope],
          enabled,
        },
      },
    };
    setLitBillingRules(next);
    try {
      const saved = await saveLitigationBillingRules(next);
      setLitBillingRules(saved);
      toast.success(
        `${LITIGATION_SCOPE_META[activeLitScope].shortLabel} Auto-Bill ${enabled ? 'Enabled' : 'Disabled'}`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update litigation billing rule');
    }
  };

  const handleSaveLitBillingRules = async () => {
    setIsSavingLitRules(true);
    try {
      const saved = await saveLitigationBillingRules(litBillingRules);
      setLitBillingRules(saved);
      toast.success(`${LITIGATION_SCOPE_META[activeLitScope].shortLabel} Auto-Bill rules saved!`);
      onShowMessage?.({
        type: 'success',
        text: `${LITIGATION_SCOPE_META[activeLitScope].shortLabel} Auto-Bill rules saved`,
      });
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save litigation billing rules');
    } finally {
      setIsSavingLitRules(false);
    }
  };

  // Determine active billing sub-period and filed status rows for the batch modal
  const activeSubPeriod = useMemo(() => {
    if (activeScope === 'gst_monthly') return selectedMonth;
    if (activeScope === 'gst_quarterly' || activeScope === 'gst_composition') return selectedQuarter;
    if (activeScope === 'gst_gstr4') return `GSTR-4 FY ${selectedYear}`;
    if (activeScope === 'gst_gstr9') return `GSTR-9 FY ${selectedYear}`;
    if (activeScope === 'itr') return `AY ${selectedYear}`;
    return `Audit AY ${selectedYear}`;
  }, [activeScope, selectedMonth, selectedQuarter, selectedYear]);

  const batchRows = useMemo<ReturnBillingClientRow[]>(() => {
    const filingData = scopePageData?.filingData || {};
    const scopeClients: Client[] = Array.isArray(scopePageData?.clients) ? scopePageData.clients : clients;

    if (activeScope === 'gst_monthly') {
      const pKey = `${selectedYear}_${selectedMonth}`;
      return scopeClients
        .filter(c => c.gstProfile?.gstin && isClientVisibleInFY(c, selectedYear))
        .map(c => ({
          client: c,
          isFiled: getStatusLabel(filingData?.[pKey]?.[c.id]?.r3b) === 'Filed',
        }));
    }

    if (activeScope === 'gst_quarterly') {
      const targetMonth = QUARTER_R3B_MONTH[selectedQuarter] || 'June';
      const pKey = `${selectedYear}_${targetMonth}`;
      return scopeClients
        .filter(c => c.gstProfile?.gstin && isClientVisibleInFY(c, selectedYear))
        .map(c => ({
          client: c,
          isFiled: getStatusLabel(filingData?.[pKey]?.[c.id]?.r3b) === 'Filed',
        }));
    }

    if (activeScope === 'gst_composition') {
      const pKey = `${selectedYear}_${selectedQuarter}`;
      return scopeClients
        .filter(
          c =>
            c.gstProfile?.gstin &&
            isClientVisibleInFY(c, selectedYear) &&
            hasClientSchemeInFY(c, selectedYear, 'Composition')
        )
        .map(c => ({
          client: c,
          isFiled: getStatusLabel(filingData?.[pKey]?.[c.id]?.cmp08) === 'Filed',
        }));
    }

    if (activeScope === 'gst_gstr4') {
      return scopeClients
        .filter(c => isClientVisibleInFY(c, selectedYear) && hasClientSchemeInFY(c, selectedYear, 'Composition'))
        .map(c => ({
          client: c,
          isFiled: Boolean(filingData?.[selectedYear]?.[c.id]?.filed),
        }));
    }

    if (activeScope === 'gst_gstr9') {
      const watchlistIds: string[] = scopePageData?.watchlist?.[selectedYear] || [];
      return scopeClients
        .filter(c => (watchlistIds.length > 0 ? watchlistIds.includes(c.id) : Boolean(c.gstProfile?.gstin)))
        .map(c => ({
          client: c,
          isFiled: Boolean(filingData?.[selectedYear]?.[c.id]?.gstr9),
        }));
    }

    if (activeScope === 'itr') {
      return scopeClients
        .filter(c => Boolean(c.itProfile?.pan))
        .map(c => {
          const st = filingData?.[selectedYear]?.[c.id] || {};
          return {
            client: c,
            isFiled: Boolean(st.filed),
            itrForm: st.itrForm || c.itProfile?.itrFiled,
          };
        });
    }

    // tax_audit
    return scopeClients
      .filter(c => Boolean(c.itProfile?.auditApplicable || filingData?.[selectedYear]?.[c.id]))
      .map(c => ({
        client: c,
        isFiled: Boolean(filingData?.[selectedYear]?.[c.id]?.auditFiled),
      }));
  }, [activeScope, clients, scopePageData, selectedMonth, selectedQuarter, selectedYear]);

  const unbilledFiledCount = useMemo(() => {
    return batchRows.filter(r => {
      if (!r.isFiled) return false;
      if (findExistingReturnInvoice(invoices, r.client.id, activeScope, selectedYear, activeSubPeriod)) {
        return false;
      }
      if (
        currentRule.skipYearlyClients &&
        (activeScope === 'gst_monthly' || activeScope === 'gst_quarterly' || activeScope === 'gst_composition') &&
        isYearlyRetainerCovered(invoices, r.client.id, selectedYear)
      ) {
        return false;
      }
      return true;
    }).length;
  }, [activeScope, activeSubPeriod, batchRows, currentRule.skipYearlyClients, invoices, selectedYear]);

  const handleToggleNonCoreDob = (enabled: boolean) => {
    setFetchDobViaNonCore(enabled);
    if (typeof window !== 'undefined') {
      localStorage.setItem(NONCORE_DOB_STORAGE_KEY, enabled ? 'true' : 'false');
    }
    toast.success(
      enabled
        ? 'Non-Core Amendment DOB check enabled for GST Sync'
        : 'Non-Core Amendment DOB check paused'
    );
  };

  const handleToggleAutoLogout = (enabled: boolean) => {
    setAutoLogoutAfterSync(enabled);
    if (typeof window !== 'undefined') {
      localStorage.setItem(AUTO_LOGOUT_STORAGE_KEY, enabled ? 'true' : 'false');
    }
    toast.success(
      enabled
        ? 'Proper GST Portal Logout after sync enabled'
        : 'GST Portal will remain logged in after sync'
    );
  };

  return (
    <div className="max-w-5xl space-y-8 animate-in slide-in-from-bottom-4 duration-300">
      {/* 1. RETURN MAIL SYNC SECTION */}
      <section className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
        <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-gradient-to-r from-emerald-50/70 via-white to-white dark:from-emerald-950/20 dark:via-slate-900 dark:to-slate-900">
          <div className="flex items-start gap-3.5">
            <div className="h-11 w-11 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm">
              <Mail className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-black text-slate-900 dark:text-white tracking-tight">
                  Mail Sync of Returns & Challans (Gmail)
                </h3>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                    isGmailReady
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                  }`}
                >
                  {isGmailReady ? `Connected${gmailEmail ? ` (${gmailEmail})` : ''}` : 'Gmail Not Linked'}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Automatically scans GST Portal filing & PMT-06 challan confirmation mails in your Gmail and updates all return modules in the background.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <ReturnMailSyncButton
              clients={clients}
              label="Sync Return Mails Now"
              onSynced={() => queryClient.invalidateQueries()}
            />
            <button
              type="button"
              onClick={handleConnectGmail}
              disabled={isConnectingGmail}
              className="h-9 px-3.5 rounded-xl bg-slate-900 hover:bg-indigo-600 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isConnectingGmail ? 'animate-spin' : ''}`} />
              <span>{isGmailReady ? 'Reconnect Gmail' : 'Connect Gmail'}</span>
            </button>
          </div>
        </div>

        <form onSubmit={handleSaveMailSettings} className="p-6 space-y-4">
          <div className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 gap-4">
            <div>
              <p className="text-xs font-black text-slate-800 dark:text-white">
                Silent Background Auto-Sync When Opening Return Pages
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                When enabled, opening Monthly, Quarterly, Composition, GSTR-4, or GSTR-9 silently syncs new GST mails (cooldown: 2 mins).
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleToggleAutoSyncMail(!(vaultSettings.autoSyncReturnMails ?? true))}
              className={`h-7 px-3.5 rounded-full text-[11px] font-black uppercase transition-all cursor-pointer shrink-0 ${
                (vaultSettings.autoSyncReturnMails ?? true)
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              {(vaultSettings.autoSyncReturnMails ?? true) ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
            <div className="sm:col-span-2">
              <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                Monitored Gmail Address (GST Alerts Mailbox)
              </label>
              <input
                type="email"
                value={vaultSettings.monitoredEmail || ''}
                onChange={e =>
                  setVaultSettings(prev => ({ ...prev, monitoredEmail: e.target.value }))
                }
                placeholder="officegst@gmail.com"
                className="w-full h-10 px-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold outline-none focus:border-indigo-500"
              />
            </div>
            <div>
              <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                Lookback Window (Days)
              </label>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={vaultSettings.monitorLookbackDays || 45}
                  onChange={e =>
                    setVaultSettings(prev => ({
                      ...prev,
                      monitorLookbackDays: Number(e.target.value) || 45,
                    }))
                  }
                  className="w-24 h-10 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold outline-none focus:border-indigo-500"
                />
                <button
                  type="submit"
                  disabled={isSavingMailSettings}
                  className="flex-1 h-10 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isSavingMailSettings ? 'Saving...' : 'Save Mail Config'}
                </button>
              </div>
            </div>
          </div>
        </form>
      </section>

      {/* 2. AUTO-BILL RULES & BATCH INVOICE GENERATOR SECTION */}
      <section className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
        <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-gradient-to-r from-indigo-50/70 via-white to-white dark:from-indigo-950/20 dark:via-slate-900 dark:to-slate-900">
          <div className="flex items-start gap-3.5">
            <div className="h-11 w-11 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-sm">
              <ReceiptIndianRupee className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-black text-slate-900 dark:text-white tracking-tight">
                Return Auto-Bill Rules & Batch Invoicing
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Configure automatic invoice creation when a return is marked Filed, or run batch billing per module from one clean workspace. Per-row invoice icons remain right after the View button.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setIsBatchModalOpen(true)}
            className="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 shadow-xs"
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>
              Batch Generator{unbilledFiledCount > 0 ? ` (${unbilledFiledCount} Unbilled)` : ''}
            </span>
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* Scope Selector */}
          <div className="flex flex-wrap gap-2">
            {SCOPE_ORDER.map(sc => {
              const scRule = billingRules.scopes[sc];
              const active = activeScope === sc;
              return (
                <button
                  key={sc}
                  type="button"
                  onClick={() => setActiveScope(sc)}
                  className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-2 border transition-all cursor-pointer ${
                    active
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                      : 'bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
                  }`}
                >
                  <span>{SCOPE_META[sc].shortLabel}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[9px] font-black uppercase ${
                      active
                        ? 'bg-white/20 text-white'
                        : scRule.enabled
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-slate-200 text-slate-500 dark:bg-slate-700 dark:text-slate-400'
                    }`}
                  >
                    {scRule.enabled ? 'ON' : 'OFF'}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Active Scope Enable Toggle & Batch Period Selector */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-black text-slate-900 dark:text-white">
                  {SCOPE_META[activeScope].title} — Auto-Create Invoice When Marked Filed
                </span>
                <button
                  type="button"
                  onClick={() => handleToggleScopeAutoBill(!currentRule.enabled)}
                  className={`h-6 px-3 rounded-full text-[10px] font-black uppercase transition-colors cursor-pointer ${
                    currentRule.enabled
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {currentRule.enabled ? 'Auto-Bill ON' : 'Auto-Bill OFF'}
                </button>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Pick period to inspect Filed & Unbilled clients or run batch invoice generation:
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <select
                value={selectedYear}
                onChange={e => setSelectedYear(e.target.value)}
                className="h-9 px-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold"
              >
                {YEARS.map(y => (
                  <option key={y} value={y}>
                    {SCOPE_META[activeScope].periodPrefix} {y}
                  </option>
                ))}
              </select>

              {activeScope === 'gst_monthly' && (
                <select
                  value={selectedMonth}
                  onChange={e => setSelectedMonth(e.target.value)}
                  className="h-9 px-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold"
                >
                  {FY_MONTHS.map(m => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              )}

              {(activeScope === 'gst_quarterly' || activeScope === 'gst_composition') && (
                <select
                  value={selectedQuarter}
                  onChange={e => setSelectedQuarter(e.target.value)}
                  className="h-9 px-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold"
                >
                  {FY_QUARTERS.map(q => (
                    <option key={q} value={q}>
                      {q}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Inline Scope Rule Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                Default Fee (₹)
              </label>
              <input
                type="number"
                min={0}
                value={currentRule.defaultFee}
                onChange={e => updateCurrentScopeRule({ defaultFee: Number(e.target.value) || 0 })}
                className="w-full h-9 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold"
              />
            </div>

            <div>
              <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                HSN / SAC Code
              </label>
              <input
                type="text"
                value={currentRule.hsn}
                onChange={e => updateCurrentScopeRule({ hsn: e.target.value })}
                className="w-full h-9 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold"
              />
            </div>

            <div>
              <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                Invoice Type
              </label>
              <select
                value={currentRule.invoiceType}
                onChange={e => updateCurrentScopeRule({ invoiceType: e.target.value as any })}
                className="w-full h-9 px-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold"
              >
                <option value="Auto">Auto (Use Firm Settings)</option>
                <option value="Tax Invoice">Tax Invoice</option>
                <option value="Bill of Supply">Bill of Supply</option>
              </select>
            </div>

            <div>
              <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                Status & Tax ({effTax}%)
              </label>
              <div className="flex gap-1.5">
                <select
                  value={currentRule.invoiceStatus}
                  onChange={e =>
                    updateCurrentScopeRule({ invoiceStatus: e.target.value as 'Sent' | 'Draft' })
                  }
                  className="flex-1 h-9 px-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold"
                >
                  <option value="Sent">Sent (Ledger)</option>
                  <option value="Draft">Draft (Review)</option>
                </select>
                <select
                  value={currentRule.taxRate}
                  onChange={e => updateCurrentScopeRule({ taxRate: Number(e.target.value) })}
                  className="w-16 h-9 px-1 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold"
                >
                  {[0, 5, 12, 18].map(r => (
                    <option key={r} value={r}>
                      {r}%
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="sm:col-span-2 lg:col-span-4">
              <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                Description Template (tokens: {'{{itrForm}}'}, {'{{period}}'}, {'{{month}}'})
              </label>
              <input
                type="text"
                value={currentRule.descriptionTemplate}
                onChange={e => updateCurrentScopeRule({ descriptionTemplate: e.target.value })}
                className="w-full h-9 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold"
              />
            </div>
          </div>

          {activeScope === 'itr' && currentRule.itrFormFees && (
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/80 space-y-2">
              <h4 className="text-[11px] font-black uppercase text-slate-600 dark:text-slate-300">
                Form-Wise ITR Fee Slab (₹)
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {(['ITR-1', 'ITR-2', 'ITR-3', 'ITR-4'] as const).map(form => (
                  <div key={form}>
                    <label className="text-[10px] font-bold text-slate-500 block mb-1">{form}</label>
                    <input
                      type="number"
                      min={0}
                      value={currentRule.itrFormFees?.[form] ?? currentRule.defaultFee}
                      onChange={e =>
                        updateCurrentScopeRule({
                          itrFormFees: {
                            ...(currentRule.itrFormFees || {}),
                            [form]: Number(e.target.value) || 0,
                          },
                        })
                      }
                      className="w-full h-9 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={currentRule.skipYearlyClients}
                onChange={e => updateCurrentScopeRule({ skipYearlyClients: e.target.checked })}
                className="rounded border-slate-300 text-indigo-600"
              />
              <span>Protect Yearly-Retainer clients from duplicate period auto-billing</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsBatchModalOpen(true)}
                className="h-9 px-4 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-xs font-black cursor-pointer"
              >
                Client Fee Overrides & Batch
              </button>
              <button
                type="button"
                disabled={isSavingRules}
                onClick={handleSaveBillingRules}
                className="h-9 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
              >
                {isSavingRules ? 'Saving...' : 'Save Auto-Bill Rules'}
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 2B. GST NOTICE, REPLY & APPEAL AUTO-BILLING RULES */}
      <section className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
        <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-gradient-to-r from-amber-50/70 via-white to-white dark:from-amber-950/20 dark:via-slate-900 dark:to-slate-900">
          <div className="flex items-start gap-3.5">
            <div className="h-11 w-11 rounded-2xl bg-amber-600 text-white flex items-center justify-center shrink-0 shadow-sm">
              <Scale className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-black text-slate-900 dark:text-white tracking-tight">
                Notice, Reply &amp; Appeal Auto-Billing Rules
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Automatically create Draft/Sent fee invoices in Invoices Ledger when Notice Reply (DRC-06), Drop Order Relief, or GST Appeal (APL-01) is filed or synced.
              </p>
            </div>
          </div>
          <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 shrink-0">
            Active GST Rules:{' '}
            <span className="text-amber-600 dark:text-amber-400 font-black">
              {Object.values(litBillingRules.scopes).filter(s => s.enabled).length}/4
            </span>
          </div>
        </div>

        <div className="p-6 space-y-5">
          <div className="flex flex-wrap gap-2">
            {(['notice_reply', 'notice_drop', 'appeal_filing', 'appeal_drop'] as LitigationBillingScope[]).map(sc => {
              const active = activeLitScope === sc;
              const scRule = litBillingRules.scopes[sc];
              return (
                <button
                  key={sc}
                  type="button"
                  onClick={() => setActiveLitScope(sc)}
                  className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-2 border transition-all cursor-pointer ${
                    active
                      ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                      : 'bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-amber-300'
                  }`}
                >
                  <span>{LITIGATION_SCOPE_META[sc].shortLabel}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[9px] font-black uppercase ${
                      active
                        ? 'bg-white/20 text-white'
                        : scRule.enabled
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-slate-200 text-slate-500 dark:bg-slate-700 dark:text-slate-400'
                    }`}
                  >
                    {scRule.enabled ? 'ON' : 'OFF'}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-black text-slate-900 dark:text-white">
                  {LITIGATION_SCOPE_META[activeLitScope].title}
                </span>
                <button
                  type="button"
                  onClick={() => handleToggleLitScope(!currentLitRule.enabled)}
                  className={`h-6 px-3 rounded-full text-[10px] font-black uppercase transition-colors cursor-pointer ${
                    currentLitRule.enabled
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {currentLitRule.enabled ? 'Auto-Bill ON' : 'Auto-Bill OFF'}
                </button>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {LITIGATION_SCOPE_META[activeLitScope].triggerHint}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                Default Professional Fee (₹)
              </label>
              <input
                type="number"
                min={0}
                value={currentLitRule.defaultFee}
                onChange={e => updateCurrentLitRule({ defaultFee: Number(e.target.value) || 0 })}
                className="w-full h-9 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold"
              />
            </div>

            <div>
              <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                HSN / SAC Code
              </label>
              <input
                type="text"
                value={currentLitRule.hsn}
                onChange={e => updateCurrentLitRule({ hsn: e.target.value })}
                className="w-full h-9 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold"
              />
            </div>

            <div>
              <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                Invoice Type
              </label>
              <select
                value={currentLitRule.invoiceType}
                onChange={e => updateCurrentLitRule({ invoiceType: e.target.value as any })}
                className="w-full h-9 px-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold"
              >
                <option value="Auto">Auto (Use Firm Settings)</option>
                <option value="Tax Invoice">Tax Invoice</option>
                <option value="Bill of Supply">Bill of Supply</option>
              </select>
            </div>

            <div>
              <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                Status &amp; Tax ({litEffTax}%)
              </label>
              <div className="flex gap-1.5">
                <select
                  value={currentLitRule.invoiceStatus}
                  onChange={e =>
                    updateCurrentLitRule({ invoiceStatus: e.target.value as 'Draft' | 'Sent' })
                  }
                  className="flex-1 h-9 px-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold"
                >
                  <option value="Draft">Draft (Review First)</option>
                  <option value="Sent">Sent (Ledger)</option>
                </select>
                <select
                  value={currentLitRule.taxRate}
                  onChange={e => updateCurrentLitRule({ taxRate: Number(e.target.value) })}
                  className="w-16 h-9 px-1 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold"
                >
                  {[0, 5, 12, 18].map(r => (
                    <option key={r} value={r}>
                      {r}%
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="sm:col-span-2 lg:col-span-4">
              <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                Description Template (tokens: {'{{form}}'}, {'{{ref}}'}, {'{{section}}'}, {'{{period}}'})
              </label>
              <input
                type="text"
                value={currentLitRule.descriptionTemplate}
                onChange={e => updateCurrentLitRule({ descriptionTemplate: e.target.value })}
                className="w-full h-9 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold"
              />
            </div>
          </div>

          <div className="flex items-center justify-end">
            <button
              type="button"
              disabled={isSavingLitRules}
              onClick={handleSaveLitBillingRules}
              className="h-9 px-5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
            >
              {isSavingLitRules ? 'Saving...' : 'Save Litigation Billing Rules'}
            </button>
          </div>
        </div>
      </section>

      {/* 3. GST EXTENSION BUNDLE, NON-CORE DOB & MULTI-DEVICE SETUP */}
      <section className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
        <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-gradient-to-r from-violet-50/70 via-white to-white dark:from-violet-950/20 dark:via-slate-900 dark:to-slate-900">
          <div className="flex items-start gap-3.5">
            <div className="h-11 w-11 rounded-2xl bg-violet-600 text-white flex items-center justify-center shrink-0 shadow-sm">
              <Puzzle className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-black text-slate-900 dark:text-white tracking-tight">
                  GST Portal Extension (.zip) & Multi-Device Access
                </h3>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase flex items-center gap-1 ${
                    extVersion
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {extVersion ? (
                    <>
                      <CheckCircle2 className="w-3 h-3" /> Active in This Browser (v{extVersion})
                    </>
                  ) : (
                    'Not Installed on This Browser'
                  )}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Download the self-contained Extension ZIP directly from this server to install Clientify GST Sync on any office or home laptop without copying project folders manually.
              </p>
            </div>
          </div>

          <a
            href={api.getGstExtensionBundleUrl()}
            download="clientify-gst-extension.zip"
            onClick={async (e) => {
              e.preventDefault();
              try {
                await api.downloadGstExtensionZip();
                toast.success('Extension ZIP downloaded! Right-click -> Extract All -> Load unpacked (select folder with manifest.json).');
              } catch (err: any) {
                toast.error(err?.message || 'Extension ZIP download failed.');
              }
            }}
            className="h-10 px-4 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-black flex items-center gap-2 transition-colors shrink-0 shadow-sm"
          >
            <Download className="w-4 h-4" />
            <span>Download Extension (.zip)</span>
          </a>
        </div>

        <div className="p-6 space-y-5">
          {/* Non-Core Amendment DOB Toggle */}
          <div className="flex items-center justify-between p-4 rounded-2xl bg-indigo-50/60 dark:bg-indigo-950/25 border border-indigo-200/80 dark:border-indigo-800/50 gap-4">
            <div className="flex items-start gap-3">
              <Sparkles className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-black text-slate-900 dark:text-white">
                  Auto-Fetch Missing Proprietor / Partner DOB via Non-Core Amendment (Read-Only)
                </p>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                  When DOB is missing from My Profile / Registration PDF, Extension v1.0.0 opens Non-Core Amendment -&gt; Promoters/Partners, reads Edit Promoter DOB (`#pd_dob` / `opdtls`), and exits without clicking Save Draft or Submit.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleToggleNonCoreDob(!fetchDobViaNonCore)}
              className={`h-7 px-3.5 rounded-full text-[11px] font-black uppercase transition-colors cursor-pointer shrink-0 ${
                fetchDobViaNonCore
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              {fetchDobViaNonCore ? 'Enabled' : 'Disabled'}
            </button>
          </div>

          {/* Proper Exit & Logout Toggle */}
          <div className="flex items-center justify-between p-4 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200/80 dark:border-emerald-800/50 gap-4">
            <div className="flex items-start gap-3">
              <LogOut className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-black text-slate-900 dark:text-white">
                  Cancel Amendment View, Return to Dashboard & Properly Logout After Sync
                </p>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                  Automatically clicks Cancel inside Promoter Edit (`cancelFormEdit`), returns to GST Services Dashboard, clicks Logout (`/services/logout`), and clears stale session cookies so the next client login succeeds cleanly.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleToggleAutoLogout(!autoLogoutAfterSync)}
              className={`h-7 px-3.5 rounded-full text-[11px] font-black uppercase transition-colors cursor-pointer shrink-0 ${
                autoLogoutAfterSync
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              {autoLogoutAfterSync ? 'Enabled' : 'Disabled'}
            </button>
          </div>

          {/* Laptop vs Mobile Guides */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/80 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-black text-slate-900 dark:text-white uppercase">
                <Laptop className="w-4 h-4 text-indigo-600" />
                <span>Other Laptops / Staff PCs (Windows / Mac)</span>
              </div>
              <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-1.5 list-decimal pl-4">
                <li>
                  Open Clientify on the new laptop and click <strong>Download Extension (.zip)</strong> above.
                </li>
                <li>
                  Right-click <strong>clientify-gst-extension.zip</strong> -&gt; <strong>Extract All</strong>.
                </li>
                <li>
                  Open <code className="px-1 py-0.5 rounded bg-slate-200 dark:bg-slate-700 font-mono text-[10px]">edge://extensions</code> (or <code className="px-1 py-0.5 rounded bg-slate-200 dark:bg-slate-700 font-mono text-[10px]">chrome://extensions</code>) and enable <strong>Developer mode</strong>.
                </li>
                <li>
                  Click <strong>Load unpacked</strong> and select the extracted folder that contains <code className="font-mono text-[10px]">manifest.json</code> (plus <code className="font-mono text-[10px]">background.js</code> and <code className="font-mono text-[10px]">icons/</code>).
                </li>
                <li>
                  In Edge/Chrome <strong>Settings -&gt; Downloads</strong>, keep <em>"Ask me what to do with each download"</em> turned <strong>OFF</strong> so Notice/Order PDFs capture silently.
                </li>
                <li>Reload the Clientify tab (works on any domain or office LAN URL automatically).</li>
              </ol>
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/80 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-black text-slate-900 dark:text-white uppercase">
                <Smartphone className="w-4 h-4 text-emerald-600" />
                <span>Mobile / Tablet Access (Android vs iPhone)</span>
              </div>
              <div className="text-xs text-slate-600 dark:text-slate-300 space-y-2">
                <p>
                  <strong>Android Phones / Tablets:</strong> Standard Chrome/Edge mobile apps do not support desktop extensions. To run the extension on Android, install <strong>Kiwi Browser</strong> or <strong>Lemur Browser</strong>, open Menu -&gt; <strong>Extensions</strong> -&gt; <strong>+(from .zip)</strong> and select the downloaded <code className="font-mono text-[10px]">clientify-gst-extension.zip</code>.
                </p>
                <p className="flex items-start gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  <ShieldCheck className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
                  <span>
                    <strong>iPhone / iPad (iOS):</strong> Apple blocks Chrome/Edge extensions on iOS. Sync clients once from your laptop; all GST profiles, DOBs, bank details, certificates, return statuses & invoices sync automatically to mobile PWA.
                  </span>
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <ReturnBillingModal
        isOpen={isBatchModalOpen}
        onClose={() => setIsBatchModalOpen(false)}
        scope={activeScope}
        year={selectedYear}
        subPeriod={activeSubPeriod}
        rows={batchRows}
        rules={billingRules}
        invoices={invoices}
        invoiceSettings={invoiceSettings}
        onRulesSaved={setBillingRules}
        onInvoicesCreated={() => {
          queryClient.invalidateQueries({ queryKey: ['invoices'] });
          queryClient.invalidateQueries({ queryKey: ['category_items', 'invoice'] });
          queryClient.invalidateQueries({ queryKey: ['dashboard_summary'] });
          queryClient.invalidateQueries({ queryKey: ['dashboard_data'] });
        }}
      />
    </div>
  );
};

export default ReturnAutomationSettingsPanel;
