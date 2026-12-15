import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Client, InvoiceRecord, InvoiceSettings } from '../types';
import { useModuleData } from '../hooks/useModuleData';
import {
  autoBillForReturnFiling,
  buildPeriodLabel,
  findExistingReturnInvoice,
  formatBillingDescription,
  generateReturnInvoicesBatch,
  getDefaultReturnBillingRules,
  isYearlyRetainerCovered,
  loadReturnBillingRules,
  resolveEffectiveBillingTax,
  resolveFeeForClientScope,
  ReturnBillingRules,
  ReturnBillingScope,
  saveReturnBillingRules,
  SCOPE_META,
} from '../services/returnBillingService';
import { toast } from 'sonner';

interface UseReturnBillingParams {
  scope: ReturnBillingScope;
  year: string;
  subPeriod?: string;
  clients: Client[];
}

export function useReturnBilling({ scope, year, subPeriod }: UseReturnBillingParams) {
  const queryClient = useQueryClient();
  const { data: invoicesRaw = [] } = useModuleData<InvoiceRecord[]>('invoices');
  const { data: invoiceSettings } = useModuleData<InvoiceSettings>('invoice_settings');
  const [rules, setRules] = useState<ReturnBillingRules>(getDefaultReturnBillingRules);
  const [rulesLoaded, setRulesLoaded] = useState(false);

  const reloadRules = useCallback(async () => {
    const loaded = await loadReturnBillingRules();
    setRules(loaded);
    setRulesLoaded(true);
  }, []);

  useEffect(() => {
    reloadRules();
    const handler = (e: Event) => {
      const ce = e as CustomEvent<ReturnBillingRules>;
      if (ce.detail) setRules(ce.detail);
      else reloadRules();
    };
    window.addEventListener('clientify_return_billing_rules_changed', handler);
    return () => window.removeEventListener('clientify_return_billing_rules_changed', handler);
  }, [reloadRules]);

  const invoices = useMemo(() => (Array.isArray(invoicesRaw) ? invoicesRaw : []), [invoicesRaw]);

  const getClientInvoice = useCallback(
    (clientId: string, periodOverride?: string): InvoiceRecord | undefined =>
      findExistingReturnInvoice(invoices, clientId, scope, year, periodOverride ?? subPeriod),
    [invoices, scope, year, subPeriod]
  );

  const getYearlyCover = useCallback(
    (clientId: string): InvoiceRecord | undefined => isYearlyRetainerCovered(invoices, clientId, year),
    [invoices, year]
  );

  const invalidateInvoices = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['invoices'] });
    queryClient.invalidateQueries({ queryKey: ['category_items', 'invoice'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard_summary'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard_data'] });
  }, [queryClient]);

  const billSingleClient = useCallback(
    async (client: Client, options?: { periodOverride?: string; itrForm?: string }) => {
      const pLabel = options?.periodOverride ?? subPeriod;
      const toastId = toast.loading(`Creating ${SCOPE_META[scope].shortLabel} invoice for ${client.tradeName || client.legalName}...`);
      try {
        const res = await autoBillForReturnFiling({
          client,
          scope,
          year,
          subPeriod: pLabel,
          itrForm: options?.itrForm || client.itProfile?.itrFiled,
          forceIfDisabled: true,
        });
        toast.dismiss(toastId);
        if (res.status === 'created' && res.invoice) {
          invalidateInvoices();
          toast.success(
            `Invoice ${res.invoice.invoiceNo} (₹${(res.invoice.totalAmount || 0).toLocaleString('en-IN')}) created!`
          );
        } else if (res.status === 'skipped_duplicate' && res.invoice) {
          toast.info(`Already billed: ${res.invoice.invoiceNo} (₹${(res.invoice.totalAmount || 0).toLocaleString('en-IN')})`);
        } else if (res.status === 'skipped_yearly' && res.invoice) {
          toast.info(`Covered under Annual Retainer invoice ${res.invoice.invoiceNo}.`);
        } else if (res.status === 'skipped_excluded') {
          toast.warning('Client is set to Skip Auto-Bill / Fee is ₹0. Open Billing Setup to adjust fee.');
        }
        return res;
      } catch (err: any) {
        toast.dismiss(toastId);
        toast.error(err?.message || 'Failed to generate invoice');
        return null;
      }
    },
    [scope, year, subPeriod, invalidateInvoices]
  );

  const triggerAutoBillOnFiled = useCallback(
    async (client: Client, options?: { periodOverride?: string; itrForm?: string }) => {
      try {
        const latestRules = rulesLoaded ? rules : await loadReturnBillingRules();
        if (!latestRules.scopes[scope]?.enabled) return null;

        const res = await autoBillForReturnFiling({
          client,
          scope,
          year,
          subPeriod: options?.periodOverride ?? subPeriod,
          itrForm: options?.itrForm || client.itProfile?.itrFiled,
        });

        if (res.status === 'created' && res.invoice) {
          invalidateInvoices();
          toast.success(
            `Auto-Billed ${client.tradeName || client.legalName}: ${res.invoice.invoiceNo} (₹${(
              res.invoice.totalAmount || 0
            ).toLocaleString('en-IN')})`
          );
        } else if (res.status === 'skipped_duplicate' && res.invoice) {
          toast.info(`Already billed earlier (${res.invoice.invoiceNo}) — duplicate prevented.`);
        } else if (res.status === 'skipped_yearly' && res.invoice) {
          toast.info(`Skipped auto-bill: covered by Yearly Retainer (${res.invoice.invoiceNo}).`);
        }
        return res;
      } catch (err: any) {
        console.warn('[Auto-Bill] skipped cleanly:', err);
        return null;
      }
    },
    [rulesLoaded, rules, scope, year, subPeriod, invalidateInvoices]
  );

  const isAutoEnabled = Boolean(rules.scopes[scope]?.enabled);

  return {
    rules,
    setRules,
    isAutoEnabled,
    invoices,
    invoiceSettings,
    getClientInvoice,
    getYearlyCover,
    billSingleClient,
    triggerAutoBillOnFiled,
    invalidateInvoices,
  };
}

interface ReturnClientBillButtonProps {
  client: Client;
  scope: ReturnBillingScope;
  year: string;
  subPeriod?: string;
  existingInvoice?: InvoiceRecord;
  yearlyCover?: InvoiceRecord;
  fee?: number;
  compact?: boolean;
  onBill: () => void;
}

export const ReturnClientBillButton: React.FC<ReturnClientBillButtonProps> = ({
  existingInvoice,
  yearlyCover,
  fee = 1500,
  onBill,
}) => {
  if (existingInvoice) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          navigator.clipboard?.writeText(existingInvoice.invoiceNo || '').catch(() => {});
          toast.success(
            `Billed: ${existingInvoice.invoiceNo} (₹${(existingInvoice.totalAmount || 0).toLocaleString('en-IN')}) — No. copied!`
          );
        }}
        title={`Billed: ${existingInvoice.invoiceNo} (₹${(existingInvoice.totalAmount || 0).toLocaleString('en-IN')}) — Click to copy`}
        className="h-7 w-7 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition-all flex items-center justify-center shadow-2xs cursor-pointer shrink-0 active:scale-95"
      >
        <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M9 12l2 2 4-4m6 2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 12V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
        </svg>
      </button>
    );
  }

  if (yearlyCover) {
    return (
      <span
        title={`Covered under Annual Invoice ${yearlyCover.invoiceNo}`}
        className="h-7 w-7 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 inline-flex items-center justify-center shrink-0"
      >
        <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
        </svg>
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onBill();
      }}
      title={`Create Bill (₹${fee.toLocaleString('en-IN')})`}
      className="h-7 w-7 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-600 hover:text-white hover:border-indigo-600 transition-all flex items-center justify-center shadow-2xs cursor-pointer shrink-0 active:scale-95"
    >
      <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 14l6-6m-5.5.5h.01m4.99 5h.01M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16l3.5-2 3.5 2 3.5-2 3.5 2z" />
      </svg>
    </button>
  );
};

interface ReturnBillingToolbarButtonProps {
  isAutoEnabled: boolean;
  unbilledFiledCount: number;
  onClick: () => void;
  title?: string;
}

export const ReturnBillingToolbarButton: React.FC<ReturnBillingToolbarButtonProps> = ({
  isAutoEnabled,
  unbilledFiledCount,
  onClick,
  title = 'Return Auto-Bill Settings & Batch Invoice Generator',
}) => {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={`h-9 px-2.5 sm:px-3 rounded-lg border text-xs font-bold flex items-center gap-1.5 shadow-2xs transition-all cursor-pointer shrink-0 whitespace-nowrap active:scale-95 ${
        isAutoEnabled
          ? 'bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-600'
          : 'bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-750 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
      }`}
    >
      <span>🧾</span>
      <span className="hidden md:inline">Auto-Bill:</span>
      <span className={`px-1.5 py-0.5 rounded text-[10px] font-black leading-none ${
        isAutoEnabled
          ? 'bg-emerald-400 text-slate-950'
          : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
      }`}>
        {isAutoEnabled ? 'ON' : 'OFF'}
      </span>
      {unbilledFiledCount > 0 && (
        <span
          className={`px-1.5 py-0.5 rounded-full text-[10px] font-black leading-none ${
            isAutoEnabled ? 'bg-amber-300 text-slate-950' : 'bg-indigo-100 text-indigo-700'
          }`}
          title={`${unbilledFiledCount} Filed client(s) unbilled for selected period`}
        >
          {unbilledFiledCount} Due
        </span>
      )}
    </button>
  );
};

export interface ReturnBillingClientRow {
  client: Client;
  isFiled: boolean;
  itrForm?: string;
}

interface ReturnBillingModalProps {
  isOpen: boolean;
  onClose: () => void;
  scope: ReturnBillingScope;
  year: string;
  subPeriod?: string;
  rows: ReturnBillingClientRow[];
  rules: ReturnBillingRules;
  invoices: InvoiceRecord[];
  invoiceSettings?: InvoiceSettings;
  onRulesSaved: (rules: ReturnBillingRules) => void;
  onInvoicesCreated: () => void;
}

export const ReturnBillingModal: React.FC<ReturnBillingModalProps> = ({
  isOpen,
  onClose,
  scope,
  year,
  subPeriod,
  rows,
  rules,
  invoices,
  invoiceSettings,
  onRulesSaved,
  onInvoicesCreated,
}) => {
  const meta = SCOPE_META[scope];
  const [activeTab, setActiveTab] = useState<'batch' | 'rules'>('batch');
  const [draftRules, setDraftRules] = useState<ReturnBillingRules>(rules);
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'FiledUnbilled' | 'Unbilled' | 'All'>('FiledUnbilled');
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [customFees, setCustomFees] = useState<Record<string, number>>({});
  const [invDate, setInvDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [isSavingRules, setIsSavingRules] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setDraftRules(rules);
    const initialSel: Record<string, boolean> = {};
    rows.forEach(r => {
      if (!r.isFiled) return;
      const existing = findExistingReturnInvoice(invoices, r.client.id, scope, year, subPeriod);
      const excluded = rules.excludedClientIds?.[r.client.id] || rules.excludedClientIds?.[`${r.client.id}::${scope}`];
      const yearly =
        rules.scopes[scope]?.skipYearlyClients &&
        (scope === 'gst_monthly' || scope === 'gst_quarterly' || scope === 'gst_composition')
          ? isYearlyRetainerCovered(invoices, r.client.id, year)
          : undefined;
      if (!existing && !excluded && !yearly) {
        initialSel[r.client.id] = true;
      }
    });
    setSelectedIds(initialSel);
  }, [isOpen, rules, rows, invoices, scope, year, subPeriod]);

  const rule = draftRules.scopes[scope];
  const periodLabel = buildPeriodLabel(scope, year, subPeriod);
  const { invoiceType: effType, taxRate: effTax } = resolveEffectiveBillingTax(
    rule.invoiceType,
    rule.taxRate,
    invoiceSettings
  );

  const enrichedRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows
      .map(r => {
        const existingInv = findExistingReturnInvoice(invoices, r.client.id, scope, year, subPeriod);
        const yearlyCover =
          rule.skipYearlyClients &&
          (scope === 'gst_monthly' || scope === 'gst_quarterly' || scope === 'gst_composition')
            ? isYearlyRetainerCovered(invoices, r.client.id, year)
            : undefined;
        const excluded = Boolean(
          draftRules.excludedClientIds?.[r.client.id] ||
            draftRules.excludedClientIds?.[`${r.client.id}::${scope}`]
        );
        const fee =
          customFees[r.client.id] !== undefined
            ? customFees[r.client.id]
            : resolveFeeForClientScope(r.client, scope, draftRules, r.itrForm);

        return {
          ...r,
          existingInv,
          yearlyCover,
          excluded,
          fee,
        };
      })
      .filter(r => {
        if (filterMode === 'FiledUnbilled' && (!r.isFiled || r.existingInv || r.yearlyCover)) {
          return false;
        }
        if (filterMode === 'Unbilled' && (r.existingInv || r.yearlyCover)) {
          return false;
        }
        if (!q) return true;
        return (
          (r.client.legalName || '').toLowerCase().includes(q) ||
          (r.client.tradeName || '').toLowerCase().includes(q) ||
          (r.client.itProfile?.pan || '').toLowerCase().includes(q) ||
          (r.client.gstProfile?.gstin || '').toLowerCase().includes(q)
        );
      });
  }, [rows, invoices, scope, year, subPeriod, rule.skipYearlyClients, draftRules, customFees, filterMode, search]);

  const selectedTargets = useMemo(() => {
    return rows.filter(r => selectedIds[r.client.id]);
  }, [rows, selectedIds]);

  const previewTotal = useMemo(() => {
    return selectedTargets.reduce((sum, r) => {
      const fee =
        customFees[r.client.id] !== undefined
          ? customFees[r.client.id]
          : resolveFeeForClientScope(r.client, scope, draftRules, r.itrForm);
      return sum + fee + Math.round((fee * effTax) / 100);
    }, 0);
  }, [selectedTargets, customFees, scope, draftRules, effTax]);

  if (!isOpen || typeof document === 'undefined') return null;

  const handleSaveRules = async () => {
    setIsSavingRules(true);
    try {
      const saved = await saveReturnBillingRules(draftRules);
      onRulesSaved(saved);
      toast.success(`${meta.shortLabel} Auto-Bill rules saved!`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save Auto-Bill settings');
    } finally {
      setIsSavingRules(false);
    }
  };

  const handleToggleSkipClient = async (clientId: string) => {
    const key = clientId;
    const nextExcluded = { ...draftRules.excludedClientIds };
    if (nextExcluded[key]) delete nextExcluded[key];
    else nextExcluded[key] = true;

    const updated = { ...draftRules, excludedClientIds: nextExcluded };
    setDraftRules(updated);
    if (nextExcluded[key]) {
      setSelectedIds(prev => {
        const n = { ...prev };
        delete n[clientId];
        return n;
      });
    }
    try {
      const saved = await saveReturnBillingRules(updated);
      onRulesSaved(saved);
    } catch {
      // ignore offline
    }
  };

  const handleGenerateSelected = async () => {
    if (selectedTargets.length === 0) {
      toast.error('Select at least 1 client to bill.');
      return;
    }

    setIsGenerating(true);
    try {
      const created = await generateReturnInvoicesBatch({
        targets: selectedTargets.map(r => {
          const fee =
            customFees[r.client.id] !== undefined
              ? customFees[r.client.id]
              : resolveFeeForClientScope(r.client, scope, draftRules, r.itrForm);
          return {
            client: r.client,
            rate: fee,
            period: year,
            month: periodLabel,
            itrForm: r.itrForm || r.client.itProfile?.itrFiled,
            description: formatBillingDescription(rule.descriptionTemplate, {
              period: year,
              month: periodLabel,
              itrForm: r.itrForm || r.client.itProfile?.itrFiled || 'ITR',
            }),
          };
        }),
        scope,
        year,
        subPeriod,
        hsn: rule.hsn,
        invoiceType: rule.invoiceType,
        taxRate: rule.taxRate,
        status: rule.invoiceStatus,
        invDate,
      });

      toast.success(`Generated ${created.length} ${meta.shortLabel} invoice(s)!`);
      onInvoicesCreated();
      onClose();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to generate invoices');
    } finally {
      setIsGenerating(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center p-3 sm:p-5 bg-slate-950/75 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        onClick={e => e.stopPropagation()}
        className="w-full max-w-5xl max-h-[92vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 bg-slate-900 dark:bg-slate-950 text-white flex items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="h-7 w-7 rounded-xl bg-indigo-600 flex items-center justify-center text-xs">🧾</span>
              <h3 className="text-base font-black tracking-tight">
                {meta.title} — Return Billing &amp; Auto-Invoice
              </h3>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                rule.enabled ? 'bg-emerald-500 text-slate-950' : 'bg-slate-700 text-slate-200'
              }`}>
                Auto-Bill {rule.enabled ? 'ON' : 'OFF'}
              </span>
            </div>
            <p className="text-[11px] text-slate-300 mt-0.5">
              Period: <strong>{periodLabel}</strong> ({meta.periodPrefix} {year}) • Automatically bill when filed or generate batch invoices for unbilled filed returns.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 flex items-center justify-center cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Tabs */}
        <div className="px-5 py-2.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveTab('batch')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                activeTab === 'batch'
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                  : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              📄 Bill Filed Clients ({rows.filter(r => r.isFiled && !findExistingReturnInvoice(invoices, r.client.id, scope, year, subPeriod)).length} Due)
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('rules')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                activeTab === 'rules'
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                  : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              ⚙️ Auto-Bill Rules &amp; Fees
            </button>
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={rule.enabled}
              onChange={async e => {
                const updated: ReturnBillingRules = {
                  ...draftRules,
                  scopes: {
                    ...draftRules.scopes,
                    [scope]: { ...rule, enabled: e.target.checked },
                  },
                };
                setDraftRules(updated);
                const saved = await saveReturnBillingRules(updated);
                onRulesSaved(saved);
                toast.success(`${meta.shortLabel} Auto-Bill ${e.target.checked ? 'ENABLED' : 'PAUSED'}`);
              }}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600 cursor-pointer"
            />
            <span>Auto-Bill Immediately When Marked Filed</span>
          </label>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {activeTab === 'batch' ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'FiledUnbilled', label: 'Filed & Unbilled' },
                      { id: 'Unbilled', label: 'All Unbilled' },
                      { id: 'All', label: 'All Clients' },
                    ] as const
                  ).map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setFilterMode(opt.id)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                        filterMode === opt.id
                          ? 'bg-slate-900 text-white border-slate-900 dark:bg-indigo-600 dark:border-indigo-600'
                          : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="date"
                    value={invDate}
                    onChange={e => setInvDate(e.target.value)}
                    className="h-8 px-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold"
                    title="Invoice Date"
                  />
                  <input
                    type="text"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    placeholder="Search client / PAN / GSTIN..."
                    className="h-8 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs w-48 outline-none focus:border-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const next: Record<string, boolean> = {};
                      enrichedRows.forEach(r => {
                        if (!r.existingInv && !r.yearlyCover && !r.excluded) {
                          next[r.client.id] = true;
                        }
                      });
                      setSelectedIds(next);
                    }}
                    className="h-8 px-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 text-[11px] font-bold cursor-pointer"
                  >
                    Select Ready
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedIds({})}
                    className="h-8 px-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-bold cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                <div className="max-h-72 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800 text-[10px] font-black uppercase text-slate-500 border-b border-slate-200 dark:border-slate-700">
                      <tr>
                        <th className="p-2.5 w-10 text-center">Pick</th>
                        <th className="p-2.5">Client / ID</th>
                        <th className="p-2.5">Return Status</th>
                        <th className="p-2.5">Billing Status</th>
                        <th className="p-2.5 w-28 text-right">Fee (₹)</th>
                        <th className="p-2.5 w-28 text-center">Skip Auto</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {enrichedRows.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="p-8 text-center text-slate-400 font-bold">
                            No matching clients in this view.
                          </td>
                        </tr>
                      ) : (
                        enrichedRows.map(r => {
                          const disabled = Boolean(r.existingInv || r.yearlyCover);
                          const checked = Boolean(selectedIds[r.client.id]) && !disabled;
                          return (
                            <tr
                              key={r.client.id}
                              onClick={() => {
                                if (!disabled) {
                                  setSelectedIds(prev => ({ ...prev, [r.client.id]: !prev[r.client.id] }));
                                }
                              }}
                              className={
                                checked
                                  ? 'bg-indigo-50/60 dark:bg-indigo-950/30 cursor-pointer'
                                  : 'hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer'
                              }
                            >
                              <td className="p-2.5 text-center" onClick={e => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  disabled={disabled}
                                  checked={checked}
                                  onChange={e =>
                                    setSelectedIds(prev => ({ ...prev, [r.client.id]: e.target.checked }))
                                  }
                                />
                              </td>
                              <td className="p-2.5">
                                <div className="font-bold text-slate-900 dark:text-white uppercase">
                                  {r.client.tradeName || r.client.legalName}
                                </div>
                                <div className="text-[10.5px] font-mono text-slate-500">
                                  {r.client.itProfile?.pan || r.client.gstProfile?.gstin || '—'}
                                  {r.itrForm ? ` • ${r.itrForm}` : ''}
                                </div>
                              </td>
                              <td className="p-2.5">
                                <span
                                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                                    r.isFiled ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                                  }`}
                                >
                                  {r.isFiled ? 'Filed' : 'Pending'}
                                </span>
                              </td>
                              <td className="p-2.5">
                                {r.existingInv ? (
                                  <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-bold font-mono">
                                    ✓ {r.existingInv.invoiceNo}
                                  </span>
                                ) : r.yearlyCover ? (
                                  <span className="px-2 py-0.5 rounded-md bg-slate-200 text-slate-700 text-[10px] font-bold">
                                    Yearly ({r.yearlyCover.invoiceNo})
                                  </span>
                                ) : r.excluded ? (
                                  <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 text-[10px] font-bold">
                                    Excluded (Manual)
                                  </span>
                                ) : (
                                  <span className="text-[10.5px] text-indigo-600 font-bold">Ready to Bill</span>
                                )}
                              </td>
                              <td className="p-2.5 text-right" onClick={e => e.stopPropagation()}>
                                <input
                                  type="number"
                                  min={0}
                                  disabled={disabled}
                                  value={r.fee}
                                  onChange={e =>
                                    setCustomFees(prev => ({
                                      ...prev,
                                      [r.client.id]: Number(e.target.value) || 0,
                                    }))
                                  }
                                  className="w-24 h-7 px-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-right font-mono font-bold text-xs disabled:opacity-50"
                                />
                              </td>
                              <td className="p-2.5 text-center" onClick={e => e.stopPropagation()}>
                                <button
                                  type="button"
                                  onClick={() => handleToggleSkipClient(r.client.id)}
                                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold border cursor-pointer ${
                                    r.excluded
                                      ? 'bg-amber-100 border-amber-300 text-amber-800'
                                      : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500'
                                  }`}
                                  title="Toggle whether this client is excluded from Auto-Bill (e.g. yearly package)"
                                >
                                  {r.excluded ? 'Skipped' : 'Auto OK'}
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-slate-50 dark:bg-slate-800/50 p-4 rounded-2xl border border-slate-200/80 dark:border-slate-700/80">
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">Default Fee (₹)</label>
                  <input
                    type="number"
                    min={0}
                    value={rule.defaultFee}
                    onChange={e =>
                      setDraftRules(prev => ({
                        ...prev,
                        scopes: {
                          ...prev.scopes,
                          [scope]: { ...rule, defaultFee: Number(e.target.value) || 0 },
                        },
                      }))
                    }
                    className="w-full h-9 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">HSN / SAC Code</label>
                  <input
                    type="text"
                    value={rule.hsn}
                    onChange={e =>
                      setDraftRules(prev => ({
                        ...prev,
                        scopes: { ...prev.scopes, [scope]: { ...rule, hsn: e.target.value } },
                      }))
                    }
                    className="w-full h-9 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">Invoice Type</label>
                  <select
                    value={rule.invoiceType}
                    onChange={e =>
                      setDraftRules(prev => ({
                        ...prev,
                        scopes: { ...prev.scopes, [scope]: { ...rule, invoiceType: e.target.value as any } },
                      }))
                    }
                    className="w-full h-9 px-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold"
                  >
                    <option value="Auto">Auto (Use Firm Settings)</option>
                    <option value="Tax Invoice">Tax Invoice</option>
                    <option value="Bill of Supply">Bill of Supply</option>
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                    Status / GST ({effTax}%)
                  </label>
                  <div className="flex gap-1.5">
                    <select
                      value={rule.invoiceStatus}
                      onChange={e =>
                        setDraftRules(prev => ({
                          ...prev,
                          scopes: {
                            ...prev.scopes,
                            [scope]: { ...rule, invoiceStatus: e.target.value as 'Sent' | 'Draft' },
                          },
                        }))
                      }
                      className="flex-1 h-9 px-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold"
                    >
                      <option value="Sent">Sent (Adds to Ledger)</option>
                      <option value="Draft">Draft (Review First)</option>
                    </select>
                    <select
                      value={rule.taxRate}
                      onChange={e =>
                        setDraftRules(prev => ({
                          ...prev,
                          scopes: { ...prev.scopes, [scope]: { ...rule, taxRate: Number(e.target.value) } },
                        }))
                      }
                      className="w-16 h-9 px-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold"
                    >
                      {[0, 5, 12, 18].map(r => (
                        <option key={r} value={r}>{r}%</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="sm:col-span-2 lg:col-span-4">
                  <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                    Line Item Description Template (tokens: {'{{itrForm}}'}, {'{{period}}'}, {'{{month}}'})
                  </label>
                  <input
                    type="text"
                    value={rule.descriptionTemplate}
                    onChange={e =>
                      setDraftRules(prev => ({
                        ...prev,
                        scopes: {
                          ...prev.scopes,
                          [scope]: { ...rule, descriptionTemplate: e.target.value },
                        },
                      }))
                    }
                    className="w-full h-9 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold"
                  />
                </div>
              </div>

              {scope === 'itr' && rule.itrFormFees && (
                <div className="bg-slate-50 dark:bg-slate-800/50 p-4 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 space-y-2">
                  <h4 className="text-[11px] font-black uppercase text-slate-600 dark:text-slate-300">
                    Form-Wise ITR Fee Slab (₹)
                  </h4>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {(['ITR-1', 'ITR-2', 'ITR-3', 'ITR-4'] as const).map(form => (
                      <div key={form}>
                        <label className="text-[10px] font-bold text-slate-500 block mb-1">{form} Fee</label>
                        <input
                          type="number"
                          min={0}
                          value={rule.itrFormFees?.[form] ?? rule.defaultFee}
                          onChange={e =>
                            setDraftRules(prev => ({
                              ...prev,
                              scopes: {
                                ...prev.scopes,
                                itr: {
                                  ...rule,
                                  itrFormFees: {
                                    ...(rule.itrFormFees || {}),
                                    [form]: Number(e.target.value) || 0,
                                  },
                                },
                              },
                            }))
                          }
                          className="w-full h-9 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <label className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rule.skipYearlyClients}
                  onChange={e =>
                    setDraftRules(prev => ({
                      ...prev,
                      scopes: { ...prev.scopes, [scope]: { ...rule, skipYearlyClients: e.target.checked } },
                    }))
                  }
                  className="rounded border-slate-300 text-indigo-600"
                />
                <span>Protect Yearly-Retainer clients from duplicate period auto-billing</span>
              </label>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={isSavingRules}
                  onClick={handleSaveRules}
                  className="h-9 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
                >
                  {isSavingRules ? 'Saving...' : 'Save Auto-Bill Rules'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs font-bold text-slate-600 dark:text-slate-300">
            Selected: <span className="text-indigo-600 font-black">{selectedTargets.length} client(s)</span>
            <span className="mx-2 text-slate-300">|</span>
            Est. Total ({effType}): <span className="font-mono font-black text-slate-900 dark:text-white">₹{previewTotal.toLocaleString('en-IN')}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              Close
            </button>
            {activeTab === 'batch' && (
              <button
                type="button"
                disabled={isGenerating || selectedTargets.length === 0}
                onClick={handleGenerateSelected}
                className="h-9 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
              >
                {isGenerating ? 'Generating...' : `Generate ${selectedTargets.length} Invoice(s)`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
