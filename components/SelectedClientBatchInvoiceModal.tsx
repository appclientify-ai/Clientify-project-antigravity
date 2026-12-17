import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Client, InvoiceRecord, InvoiceSettings } from '../types';
import { createInvoiceNoAllocator } from '../services/returnBillingService';
import { api } from '../services/api';
import { toast } from 'sonner';
import FaIcon from './FaIcon';

type BillingPlanMode = 'Yearly' | 'Quarterly' | 'Monthly' | 'ITR' | 'Custom';
type ClientSegmentFilter = 'All' | 'Monthly' | 'Quarterly' | 'Composition' | 'IncomeTax';

interface SelectedClientBatchInvoiceModalProps {
  clients: Client[];
  existingInvoices: InvoiceRecord[];
  settings?: InvoiceSettings;
  onClose: () => void;
  onGenerated: (created: InvoiceRecord[]) => void;
}

function getShortFY(date = new Date()): string {
  const y = date.getFullYear();
  return date.getMonth() >= 3
    ? `${y}-${String(y + 1).slice(-2)}`
    : `${y - 1}-${String(y).slice(-2)}`;
}

function getPresetDefaults(mode: BillingPlanMode): {
  period: string;
  month: string;
  description: string;
  defaultRate: number;
} {
  const now = new Date();
  const y = now.getFullYear();
  const mIdx = now.getMonth(); // 0-11
  const fyStart = mIdx >= 3 ? y : y - 1;
  const fyEnd = fyStart + 1;
  const shortFy = `${fyStart}-${String(fyEnd).slice(-2)}`;

  if (mode === 'Yearly') {
    return {
      period: shortFy,
      month: `April ${fyStart} to March ${fyEnd}`,
      description: 'Annual Statutory Compliance & Retainer Professional Fee',
      defaultRate: 12000,
    };
  }
  if (mode === 'Quarterly') {
    let qSpan = `Oct - Dec ${fyStart} (Q3)`;
    if (mIdx >= 3 && mIdx <= 5) qSpan = `Apr - Jun ${fyStart} (Q1)`;
    else if (mIdx >= 6 && mIdx <= 8) qSpan = `Jul - Sep ${fyStart} (Q2)`;
    else if (mIdx >= 0 && mIdx <= 2) qSpan = `Jan - Mar ${fyEnd} (Q4)`;
    return {
      period: shortFy,
      month: qSpan,
      description: 'Quarterly GST Return (QRMP / CMP-08) Compliance Fee',
      defaultRate: 3000,
    };
  }
  if (mode === 'Monthly') {
    const monthNames = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    return {
      period: shortFy,
      month: `${monthNames[mIdx]} ${y}`,
      description: 'Monthly GST Filing (GSTR-1 & GSTR-3B) & Accounting Retainer Fee',
      defaultRate: 1500,
    };
  }
  if (mode === 'ITR') {
    return {
      period: shortFy,
      month: `AY ${shortFy}`,
      description: 'Income Tax Return Filing & Computation Professional Fee',
      defaultRate: 1500,
    };
  }
  return {
    period: shortFy,
    month: '',
    description: 'Statutory Compliance & Advisory Services',
    defaultRate: 2500,
  };
}

export const SelectedClientBatchInvoiceModal: React.FC<SelectedClientBatchInvoiceModalProps> = ({
  clients,
  existingInvoices,
  settings,
  onClose,
  onGenerated,
}) => {
  const hasFirmGstin = Boolean(
    settings?.firmGstin &&
      settings.firmGstin.trim() !== '' &&
      settings.firmGstin.trim().toUpperCase() !== 'N/A'
  );
  const canChargeTax = Boolean(hasFirmGstin && settings?.isGstEnabled);

  const initialPreset = getPresetDefaults('Yearly');
  const [planMode, setPlanMode] = useState<BillingPlanMode>('Yearly');
  const [period, setPeriod] = useState<string>(initialPreset.period);
  const [month, setMonth] = useState<string>(initialPreset.month);
  const [description, setDescription] = useState<string>(initialPreset.description);
  const [hsn, setHsn] = useState<string>('998231');
  const [defaultRate, setDefaultRate] = useState<number>(initialPreset.defaultRate);
  const [taxRate, setTaxRate] = useState<number>(canChargeTax ? 18 : 0);
  const [invoiceType, setInvoiceType] = useState<'Tax Invoice' | 'Bill of Supply'>(
    settings?.defaultInvoiceType || (canChargeTax ? 'Tax Invoice' : 'Bill of Supply')
  );
  const [invDate, setInvDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [status, setStatus] = useState<'Draft' | 'Sent'>('Sent');
  const [allowDuplicates, setAllowDuplicates] = useState<boolean>(false);

  const [search, setSearch] = useState<string>('');
  const [segment, setSegment] = useState<ClientSegmentFilter>('All');
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [customRates, setCustomRates] = useState<Record<string, number>>({});
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [progressText, setProgressText] = useState<string>('');

  const handlePlanChange = (mode: BillingPlanMode) => {
    setPlanMode(mode);
    const p = getPresetDefaults(mode);
    setPeriod(p.period);
    setMonth(p.month);
    setDescription(p.description);
    setDefaultRate(p.defaultRate);
    if (mode === 'ITR') setSegment('IncomeTax');
    else if (mode === 'Monthly') setSegment('Monthly');
    else if (mode === 'Quarterly') setSegment('Quarterly');
  };

  // Detect clients that already have an invoice with matching period & month
  const duplicateClientSet = useMemo(() => {
    const normPeriod = period.trim().toLowerCase();
    const normMonth = month.trim().toLowerCase();
    const set = new Set<string>();
    if (!normPeriod && !normMonth) return set;

    existingInvoices.forEach(inv => {
      if (inv.status === 'Cancelled' || !inv.clientId) return;
      const matches = (inv.items || []).some(it => {
        const pMatch = !normPeriod || (it.period || '').trim().toLowerCase() === normPeriod;
        const mMatch = !normMonth || (it.month || '').trim().toLowerCase() === normMonth;
        return pMatch && mMatch;
      });
      if (matches) set.add(inv.clientId);
    });
    return set;
  }, [existingInvoices, period, month]);

  const filteredClients = useMemo(() => {
    const s = search.trim().toLowerCase();
    return clients
      .filter(c => {
        if (segment === 'Monthly') {
          if (!c.gstProfile?.gstin || c.gstProfile.regType === 'Composition' || c.gstProfile.filingFreq === 'Quarterly') {
            return false;
          }
        } else if (segment === 'Quarterly') {
          if (!c.gstProfile?.gstin || c.gstProfile.regType === 'Composition' || c.gstProfile.filingFreq !== 'Quarterly') {
            return false;
          }
        } else if (segment === 'Composition') {
          if (!c.gstProfile?.gstin || c.gstProfile.regType !== 'Composition') {
            return false;
          }
        } else if (segment === 'IncomeTax') {
          if (!c.itProfile?.pan && !c.pan) return false;
        }

        if (!s) return true;
        return (
          (c.tradeName || '').toLowerCase().includes(s) ||
          (c.legalName || '').toLowerCase().includes(s) ||
          (c.gstProfile?.gstin || '').toLowerCase().includes(s) ||
          (c.itProfile?.pan || c.pan || '').toLowerCase().includes(s)
        );
      })
      .sort((a, b) => (a.tradeName || a.legalName || '').localeCompare(b.tradeName || b.legalName || ''));
  }, [clients, segment, search]);

  const selectedClients = useMemo(() => {
    return clients.filter(c => selectedIds[c.id]);
  }, [clients, selectedIds]);

  const effectiveTaxRate = canChargeTax && invoiceType !== 'Bill of Supply' ? taxRate : 0;

  const toggleClient = (id: string) => {
    setSelectedIds(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const selectAllFiltered = () => {
    const next = { ...selectedIds };
    filteredClients.forEach(c => {
      if (!allowDuplicates && duplicateClientSet.has(c.id)) return;
      next[c.id] = true;
    });
    setSelectedIds(next);
  };

  const clearSelection = () => setSelectedIds({});

  const applyDefaultRateToSelected = () => {
    setCustomRates(prev => {
      const next = { ...prev };
      selectedClients.forEach(c => {
        next[c.id] = defaultRate;
      });
      return next;
    });
    toast.success(`Applied ₹${defaultRate.toLocaleString('en-IN')} to selected clients`);
  };

  const totalPreviewAmount = useMemo(() => {
    return selectedClients.reduce((sum, c) => {
      const rate = customRates[c.id] !== undefined ? customRates[c.id] : defaultRate;
      const tax = Math.round((rate * effectiveTaxRate) / 100);
      return sum + rate + tax;
    }, 0);
  }, [selectedClients, customRates, defaultRate, effectiveTaxRate]);

  const handleGenerate = async () => {
    if (selectedClients.length === 0) {
      toast.error('Please select at least 1 client.');
      return;
    }
    if (!description.trim()) {
      toast.error('Please enter a service description.');
      return;
    }

    const targets = allowDuplicates
      ? selectedClients
      : selectedClients.filter(c => !duplicateClientSet.has(c.id));

    if (targets.length === 0) {
      toast.warning('All selected clients already have an invoice for this period. Enable "Allow Duplicate Period" if intentional.');
      return;
    }

    setIsGenerating(true);
    setProgressText('Preparing sequential invoice numbers...');

    try {
      const latestInvoices = await api.getInvoices(true);
      const shortFy = getShortFY(new Date(invDate || Date.now()));
      const allocateInvoiceNo = createInvoiceNoAllocator(latestInvoices, invDate, settings);

      const dDate = new Date(invDate || Date.now());
      dDate.setDate(dDate.getDate() + 15);
      const dueDateStr = dDate.toISOString().split('T')[0];

      const created: InvoiceRecord[] = [];
      for (let idx = 0; idx < targets.length; idx++) {
        const c = targets[idx];
        setProgressText(`Creating invoice ${idx + 1} of ${targets.length}...`);
        const rate = Number(customRates[c.id] !== undefined ? customRates[c.id] : defaultRate) || 0;
        const tax = Math.round((rate * effectiveTaxRate) / 100);
        const total = rate + tax;
        const invNo = allocateInvoiceNo();

        const record: Partial<InvoiceRecord> = {
          clientId: c.id,
          clientName: (c.legalName || c.tradeName || 'Client').trim(),
          clientTradeName: (c.tradeName || '').trim(),
          clientGstin: (c.gstProfile?.gstin || c.itProfile?.pan || c.pan || '').trim(),
          isMiscClient: false,
          miscMobile: (c.mobile || '').trim(),
          miscAddress: (c.gstProfile?.address || c.address || '').trim(),
          invoiceNo: invNo,
          invoiceType,
          date: invDate,
          dueDate: dueDateStr,
          billingUnitType: month.trim() ? 'month' : 'quantity',
          showQuantity: true,
          items: [
            {
              id: `${Date.now()}-${idx}`,
              period: period.trim() || shortFy,
              month: month.trim(),
              hsn: hsn.trim() || '998231',
              description: description.trim(),
              quantity: 1,
              rate,
              taxRate: effectiveTaxRate,
              amount: rate,
            },
          ],
          subTotal: rate,
          totalTax: tax,
          totalAmount: total,
          status,
          amountPaid: 0,
          balanceDue: total,
        };

        const saved = await api.saveInvoice(record);
        created.push(saved);
      }

      toast.success(`Generated ${created.length} invoice(s) for selected clients!`);
      onGenerated(created);
      onClose();
    } catch (err: any) {
      console.error('Batch invoice generation error:', err);
      toast.error(err?.message || 'Failed to generate batch invoices');
    } finally {
      setIsGenerating(false);
      setProgressText('');
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[130] flex items-center justify-center p-3 sm:p-5 bg-slate-900/70 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-5xl max-h-[92vh] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-950/60">
          <div>
            <h3 className="text-base font-black text-slate-900 dark:text-white tracking-tight flex items-center gap-2">
              <span className="h-7 w-7 rounded-xl bg-indigo-600 text-white flex items-center justify-center text-xs">
                <FaIcon className="fas fa-layer-group" />
              </span>
              Selected-Client Batch Invoice Generator
            </h3>
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-0.5">
              Invoices generate ONLY for explicitly checked clients — ideal for Yearly, Quarterly & Monthly retainers.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isGenerating}
            className="h-8 w-8 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-rose-600 flex items-center justify-center cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {/* Template Controls */}
          <div className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/80 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 mr-1">Billing Preset:</span>
                {(['Yearly', 'Quarterly', 'Monthly', 'ITR', 'Custom'] as BillingPlanMode[]).map(mode => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => handlePlanChange(mode)}
                    className={`px-3 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer ${
                      planMode === mode
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                        : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>

              <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={allowDuplicates}
                  onChange={e => setAllowDuplicates(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600"
                />
                Allow Duplicate Period
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">Period / FY</label>
                <input
                  type="text"
                  value={period}
                  onChange={e => setPeriod(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold outline-none focus:border-indigo-500"
                  placeholder="2026-27"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">Month / Span</label>
                <input
                  type="text"
                  value={month}
                  onChange={e => setMonth(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold outline-none focus:border-indigo-500"
                  placeholder="April 2026 to March 2027"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">Invoice Date</label>
                <input
                  type="date"
                  value={invDate}
                  onChange={e => setInvDate(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">HSN / SAC</label>
                <input
                  type="text"
                  value={hsn}
                  onChange={e => setHsn(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold outline-none focus:border-indigo-500"
                  placeholder="998231"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
              <div className="lg:col-span-5">
                <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">Service Description</label>
                <input
                  type="text"
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold outline-none focus:border-indigo-500"
                />
              </div>
              <div className="lg:col-span-3">
                <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">Default Fee (₹)</label>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    min={0}
                    value={defaultRate}
                    onChange={e => setDefaultRate(Number(e.target.value) || 0)}
                    className="w-full h-9 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold outline-none focus:border-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={applyDefaultRateToSelected}
                    className="px-2.5 h-9 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-100 text-[10px] font-bold hover:bg-indigo-100 cursor-pointer shrink-0"
                    title="Overwrite custom rates of selected clients"
                  >
                    Apply
                  </button>
                </div>
              </div>
              <div className="lg:col-span-2">
                <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">Document</label>
                <select
                  value={invoiceType}
                  onChange={e => setInvoiceType(e.target.value as 'Tax Invoice' | 'Bill of Supply')}
                  className="w-full h-9 px-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold outline-none"
                >
                  <option value="Tax Invoice">Tax Invoice</option>
                  <option value="Bill of Supply">Bill of Supply</option>
                </select>
              </div>
              <div className="lg:col-span-2">
                <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                  Status / GST ({effectiveTaxRate}%)
                </label>
                <div className="flex gap-1.5">
                  <select
                    value={status}
                    onChange={e => setStatus(e.target.value as 'Draft' | 'Sent')}
                    className="w-full h-9 px-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold outline-none"
                  >
                    <option value="Sent">Sent</option>
                    <option value="Draft">Draft</option>
                  </select>
                  {canChargeTax && invoiceType !== 'Bill of Supply' && (
                    <select
                      value={taxRate}
                      onChange={e => setTaxRate(Number(e.target.value))}
                      className="w-16 h-9 px-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold outline-none"
                    >
                      {[0, 5, 12, 18].map(r => (
                        <option key={r} value={r}>{r}%</option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Client Picker Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['All', 'Monthly', 'Quarterly', 'Composition', 'IncomeTax'] as ClientSegmentFilter[]).map(seg => (
                <button
                  key={seg}
                  type="button"
                  onClick={() => setSegment(seg)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                    segment === seg
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-indigo-600 dark:border-indigo-600'
                      : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {seg === 'IncomeTax' ? 'Income Tax' : seg}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 flex-1 sm:flex-initial">
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search party / GSTIN / PAN..."
                className="h-8 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium outline-none focus:border-indigo-500 flex-1 sm:w-52"
              />
              <button
                type="button"
                onClick={selectAllFiltered}
                className="h-8 px-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 text-[11px] font-bold cursor-pointer whitespace-nowrap"
              >
                Select Visible
              </button>
              <button
                type="button"
                onClick={clearSelection}
                className="h-8 px-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-bold cursor-pointer whitespace-nowrap"
              >
                Clear
              </button>
            </div>
          </div>

          {/* Client Table */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
            <div className="max-h-72 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800 text-[10px] font-black uppercase text-slate-500 border-b border-slate-200 dark:border-slate-700">
                  <tr>
                    <th className="p-2.5 w-10 text-center">Pick</th>
                    <th className="p-2.5">Client Name / GSTIN</th>
                    <th className="p-2.5">Scheme</th>
                    <th className="p-2.5">Period Check</th>
                    <th className="p-2.5 w-32 text-right">Fee (₹)</th>
                    <th className="p-2.5 w-28 text-right">Total (incl. Tax)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredClients.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-8 text-center text-slate-400 font-bold">
                        No clients match this filter.
                      </td>
                    </tr>
                  ) : (
                    filteredClients.map(c => {
                      const isChecked = !!selectedIds[c.id];
                      const isDup = duplicateClientSet.has(c.id);
                      const rate = customRates[c.id] !== undefined ? customRates[c.id] : defaultRate;
                      const total = rate + Math.round((rate * effectiveTaxRate) / 100);

                      return (
                        <tr
                          key={c.id}
                          onClick={() => toggleClient(c.id)}
                          className={`cursor-pointer transition-colors ${
                            isChecked
                              ? 'bg-indigo-50/60 dark:bg-indigo-950/30'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="p-2.5 text-center" onClick={e => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleClient(c.id)}
                              className="h-4 w-4 rounded border-slate-300 text-indigo-600 cursor-pointer"
                            />
                          </td>
                          <td className="p-2.5">
                            <div className="font-bold text-slate-900 dark:text-slate-100 uppercase">
                              {c.tradeName || c.legalName}
                            </div>
                            <div className="text-[10.5px] font-mono text-slate-500">
                              {c.gstProfile?.gstin || c.itProfile?.pan || c.pan || 'No GSTIN/PAN'}
                            </div>
                          </td>
                          <td className="p-2.5">
                            {c.gstProfile?.gstin ? (
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-700 dark:text-slate-300">
                                {c.gstProfile.regType === 'Composition'
                                  ? 'Composition'
                                  : c.gstProfile.filingFreq === 'Quarterly'
                                  ? 'QRMP'
                                  : 'Monthly'}
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-500">
                                IT / Other
                              </span>
                            )}
                          </td>
                          <td className="p-2.5">
                            {isDup ? (
                              <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-bold">
                                Already Billed
                              </span>
                            ) : (
                              <span className="text-[10.5px] text-emerald-600 font-bold">Ready</span>
                            )}
                          </td>
                          <td className="p-2.5 text-right" onClick={e => e.stopPropagation()}>
                            <input
                              type="number"
                              min={0}
                              value={rate}
                              onChange={e =>
                                setCustomRates(prev => ({
                                  ...prev,
                                  [c.id]: Number(e.target.value) || 0,
                                }))
                              }
                              className="w-24 h-7 px-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-right font-mono font-bold text-xs outline-none focus:border-indigo-500"
                            />
                          </td>
                          <td className="p-2.5 text-right font-mono font-black text-slate-900 dark:text-slate-100">
                            ₹{total.toLocaleString('en-IN')}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
            Selected: <span className="text-indigo-600 font-black">{selectedClients.length} client(s)</span>
            <span className="mx-2 text-slate-300">|</span>
            Est. Total: <span className="font-mono font-black text-slate-900 dark:text-white">₹{totalPreviewAmount.toLocaleString('en-IN')}</span>
            {progressText && <span className="ml-3 text-[11px] text-indigo-600">{progressText}</span>}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isGenerating}
              className="h-9 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleGenerate}
              disabled={isGenerating || selectedClients.length === 0}
              className="h-9 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm cursor-pointer disabled:opacity-50 flex items-center gap-2"
            >
              {isGenerating && <FaIcon className="fas fa-circle-notch fa-spin" />}
              <span>
                {isGenerating
                  ? 'Generating...'
                  : `Generate ${selectedClients.length} Invoice${selectedClients.length === 1 ? '' : 's'}`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default SelectedClientBatchInvoiceModal;
