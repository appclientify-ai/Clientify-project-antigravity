import { Client, InvoiceRecord, InvoiceSettings } from '../types';
import { api } from './api';

export type ReturnBillingScope =
  | 'itr'
  | 'tax_audit'
  | 'gst_monthly'
  | 'gst_quarterly'
  | 'gst_composition'
  | 'gst_gstr4'
  | 'gst_gstr9';

export interface ScopeBillingRule {
  enabled: boolean;
  defaultFee: number;
  itrFormFees?: Record<string, number>;
  hsn: string;
  descriptionTemplate: string;
  invoiceStatus: 'Sent' | 'Draft';
  invoiceType: 'Auto' | 'Tax Invoice' | 'Bill of Supply';
  taxRate: number;
  skipYearlyClients: boolean;
}

export interface ReturnBillingRules {
  scopes: Record<ReturnBillingScope, ScopeBillingRule>;
  clientFeeOverrides: Record<string, number>;
  excludedClientIds: Record<string, boolean>;
}

export const RETURN_BILLING_RULES_KEY = 'clientify_return_billing_rules_v1';

export const SCOPE_META: Record<
  ReturnBillingScope,
  { title: string; shortLabel: string; segment: 'IncomeTax' | 'Monthly' | 'Quarterly' | 'Composition' | 'All'; periodPrefix: 'AY' | 'FY' }
> = {
  itr: { title: 'ITR Return Filing', shortLabel: 'ITR Filing', segment: 'IncomeTax', periodPrefix: 'AY' },
  tax_audit: { title: 'Tax Audit & Balance Sheet', shortLabel: 'Tax Audit', segment: 'IncomeTax', periodPrefix: 'AY' },
  gst_monthly: { title: 'Monthly GST (GSTR-1 & 3B)', shortLabel: 'Monthly GST', segment: 'Monthly', periodPrefix: 'FY' },
  gst_quarterly: { title: 'Quarterly QRMP (IFF & 3B)', shortLabel: 'Quarterly QRMP', segment: 'Quarterly', periodPrefix: 'FY' },
  gst_composition: { title: 'Composition (CMP-08)', shortLabel: 'Composition', segment: 'Composition', periodPrefix: 'FY' },
  gst_gstr4: { title: 'Composition Annual (GSTR-4)', shortLabel: 'GSTR-4', segment: 'Composition', periodPrefix: 'FY' },
  gst_gstr9: { title: 'Annual Return (GSTR-9 / 9C)', shortLabel: 'GSTR-9/9C', segment: 'All', periodPrefix: 'FY' },
};

export function getDefaultReturnBillingRules(): ReturnBillingRules {
  return {
    scopes: {
      itr: {
        enabled: true,
        defaultFee: 1500,
        itrFormFees: {
          'ITR-1': 1500,
          'ITR-2': 2500,
          'ITR-3': 5000,
          'ITR-4': 2500,
          'N/A': 1500,
        },
        hsn: '998231',
        descriptionTemplate: 'Income Tax Return Filing ({{itrForm}}) for AY {{period}}',
        invoiceStatus: 'Sent',
        invoiceType: 'Auto',
        taxRate: 18,
        skipYearlyClients: true,
      },
      tax_audit: {
        enabled: false,
        defaultFee: 7500,
        hsn: '998231',
        descriptionTemplate: 'Tax Audit (Form 3CA/3CD) & Financial Statements for AY {{period}}',
        invoiceStatus: 'Sent',
        invoiceType: 'Auto',
        taxRate: 18,
        skipYearlyClients: true,
      },
      gst_monthly: {
        enabled: false,
        defaultFee: 1500,
        hsn: '998231',
        descriptionTemplate: 'Monthly GST Return Filing (GSTR-1 & GSTR-3B) - {{month}}',
        invoiceStatus: 'Sent',
        invoiceType: 'Auto',
        taxRate: 18,
        skipYearlyClients: true,
      },
      gst_quarterly: {
        enabled: false,
        defaultFee: 3000,
        hsn: '998231',
        descriptionTemplate: 'Quarterly GST Return Filing (QRMP / IFF & GSTR-3B) - {{month}}',
        invoiceStatus: 'Sent',
        invoiceType: 'Auto',
        taxRate: 18,
        skipYearlyClients: true,
      },
      gst_composition: {
        enabled: false,
        defaultFee: 1500,
        hsn: '998231',
        descriptionTemplate: 'GST Composition Return Filing (CMP-08) - {{month}}',
        invoiceStatus: 'Sent',
        invoiceType: 'Auto',
        taxRate: 18,
        skipYearlyClients: true,
      },
      gst_gstr4: {
        enabled: false,
        defaultFee: 2500,
        hsn: '998231',
        descriptionTemplate: 'GST Composition Annual Return (GSTR-4) for FY {{period}}',
        invoiceStatus: 'Sent',
        invoiceType: 'Auto',
        taxRate: 18,
        skipYearlyClients: true,
      },
      gst_gstr9: {
        enabled: false,
        defaultFee: 5000,
        hsn: '998231',
        descriptionTemplate: 'GST Annual Return & Reconciliation (GSTR-9 / 9C) for FY {{period}}',
        invoiceStatus: 'Sent',
        invoiceType: 'Auto',
        taxRate: 18,
        skipYearlyClients: true,
      },
    },
    clientFeeOverrides: {},
    excludedClientIds: {},
  };
}

export function mergeReturnBillingRules(raw: any): ReturnBillingRules {
  const defaults = getDefaultReturnBillingRules();
  if (!raw || typeof raw !== 'object') return defaults;
  const mergedScopes = { ...defaults.scopes };
  (Object.keys(defaults.scopes) as ReturnBillingScope[]).forEach(scope => {
    const incoming = raw.scopes?.[scope];
    if (incoming && typeof incoming === 'object') {
      mergedScopes[scope] = {
        ...defaults.scopes[scope],
        ...incoming,
        itrFormFees: defaults.scopes[scope].itrFormFees
          ? { ...defaults.scopes[scope].itrFormFees, ...(incoming.itrFormFees || {}) }
          : incoming.itrFormFees,
      };
    }
  });
  return {
    scopes: mergedScopes,
    clientFeeOverrides: { ...(raw.clientFeeOverrides || {}) },
    excludedClientIds: { ...(raw.excludedClientIds || {}) },
  };
}

export async function loadReturnBillingRules(): Promise<ReturnBillingRules> {
  try {
    const stored = await api.getAppData(RETURN_BILLING_RULES_KEY);
    return mergeReturnBillingRules(stored);
  } catch {
    return getDefaultReturnBillingRules();
  }
}

export async function saveReturnBillingRules(rules: ReturnBillingRules): Promise<ReturnBillingRules> {
  const merged = mergeReturnBillingRules(rules);
  await api.saveAppData(RETURN_BILLING_RULES_KEY, merged);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('clientify_return_billing_rules_changed', { detail: merged }));
  }
  return merged;
}

export function getShortFY(date = new Date()): string {
  const y = date.getFullYear();
  return date.getMonth() >= 3
    ? `${y}-${String(y + 1).slice(-2)}`
    : `${y - 1}-${String(y).slice(-2)}`;
}

export function buildPeriodLabel(scope: ReturnBillingScope, year: string, subPeriod?: string): string {
  if (scope === 'itr') return `AY ${year}`;
  if (scope === 'tax_audit') return `Audit AY ${year}`;
  if (scope === 'gst_gstr4') return `GSTR-4 FY ${year}`;
  if (scope === 'gst_gstr9') return `GSTR-9 FY ${year}`;
  return (subPeriod || '').trim() || `FY ${year}`;
}

export function buildSourcePeriodKey(scope: ReturnBillingScope, year: string, subPeriod?: string): string {
  return `${scope}::${year}::${(subPeriod || 'Annual').trim().toLowerCase()}`;
}

export function resolveFeeForClientScope(
  client: Client,
  scope: ReturnBillingScope,
  rules: ReturnBillingRules,
  itrFormOverride?: string
): number {
  const clientScopedKey = `${client.id}::${scope}`;
  if (rules.clientFeeOverrides?.[clientScopedKey] !== undefined) {
    return Math.max(0, Number(rules.clientFeeOverrides[clientScopedKey]) || 0);
  }
  if (rules.clientFeeOverrides?.[client.id] !== undefined && scope === 'itr') {
    return Math.max(0, Number(rules.clientFeeOverrides[client.id]) || 0);
  }

  const rule = rules.scopes[scope];
  if (scope === 'itr' && rule.itrFormFees) {
    const formKey = (itrFormOverride || client.itProfile?.itrFiled || 'N/A').toUpperCase();
    if (rule.itrFormFees[formKey] !== undefined) {
      return Math.max(0, Number(rule.itrFormFees[formKey]) || 0);
    }
  }
  return Math.max(0, Number(rule.defaultFee) || 0);
}

export function isYearlyRetainerCovered(
  existingInvoices: InvoiceRecord[],
  clientId: string,
  year: string
): InvoiceRecord | undefined {
  const normYear = (year || '').trim().toLowerCase();
  if (!normYear) return undefined;
  return existingInvoices.find(inv => {
    if (!inv || inv.status === 'Cancelled' || inv.clientId !== clientId) return undefined;
    return (inv.items || []).some(it => {
      const pMatch = (it.period || '').trim().toLowerCase() === normYear;
      const monthDesc = `${it.month || ''} ${it.description || ''}`.toLowerCase();
      const isYearly =
        /april.*to\s*march|annual\s*statutory|yearly\s*retainer|annual\s*retainer/i.test(monthDesc);
      return pMatch && isYearly;
    });
  });
}

export function findExistingReturnInvoice(
  existingInvoices: InvoiceRecord[],
  clientId: string,
  scope: ReturnBillingScope,
  year: string,
  subPeriod?: string
): InvoiceRecord | undefined {
  const sourceKey = buildSourcePeriodKey(scope, year, subPeriod);
  const targetLabel = buildPeriodLabel(scope, year, subPeriod).toLowerCase();
  const normYear = (year || '').trim().toLowerCase();
  const normSub = (subPeriod || '').trim().toLowerCase();

  return existingInvoices.find(inv => {
    if (!inv || inv.status === 'Cancelled' || inv.clientId !== clientId) return false;
    if (inv.sourceScope === scope && inv.sourcePeriodKey === sourceKey) return true;

    return (inv.items || []).some(it => {
      const p = (it.period || '').trim().toLowerCase();
      const m = (it.month || '').trim().toLowerCase();
      const d = (it.description || '').trim().toLowerCase();

      if (p !== normYear && m !== targetLabel) return false;

      if (scope === 'itr') {
        return m === targetLabel || /\bitr\b|income\s*tax\s*return/i.test(d);
      }
      if (scope === 'tax_audit') {
        return m === targetLabel || /tax\s*audit|3ca|3cd/i.test(d);
      }
      if (scope === 'gst_gstr4') {
        return m === targetLabel || /gstr[-\s]*4/i.test(d);
      }
      if (scope === 'gst_gstr9') {
        return m === targetLabel || /gstr[-\s]*9/i.test(d);
      }
      if (normSub && (m === normSub || m.includes(normSub))) {
        return true;
      }
      return false;
    });
  });
}

export function createInvoiceNoAllocator(
  existingInvoices: InvoiceRecord[],
  invDate: string,
  settings?: InvoiceSettings
): () => string {
  const shortFy = getShortFY(new Date(invDate || Date.now()));
  const rawPrefix = settings?.invoicePrefix || 'INV';
  const prefix = rawPrefix.replace(/^\/+|\/+$/g, '') || 'INV';
  const basePattern = `${prefix}/${shortFy}/`;

  const usedNums = new Set<number>();
  const existingNoSet = new Set<string>();
  existingInvoices.forEach(inv => {
    const cleanNo = (inv.invoiceNo || '').trim().toLowerCase();
    if (cleanNo) existingNoSet.add(cleanNo);
    if ((inv.invoiceNo || '').includes(basePattern)) {
      const parts = inv.invoiceNo.split('/');
      const n = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(n)) usedNums.add(n);
    }
  });

  let nextCounter = 1;
  return () => {
    while (
      usedNums.has(nextCounter) ||
      existingNoSet.has(`${basePattern}${String(nextCounter).padStart(2, '0')}`.toLowerCase())
    ) {
      nextCounter++;
    }
    const assigned = `${basePattern}${String(nextCounter).padStart(2, '0')}`;
    usedNums.add(nextCounter);
    existingNoSet.add(assigned.toLowerCase());
    nextCounter++;
    return assigned;
  };
}

export function resolveEffectiveBillingTax(
  ruleType: 'Auto' | 'Tax Invoice' | 'Bill of Supply',
  requestedRate: number,
  settings?: InvoiceSettings
): { invoiceType: 'Tax Invoice' | 'Bill of Supply'; taxRate: number } {
  const hasFirmGstin = Boolean(
    settings?.firmGstin &&
      settings.firmGstin.trim() !== '' &&
      settings.firmGstin.trim().toUpperCase() !== 'N/A'
  );
  const canChargeTax = Boolean(hasFirmGstin && settings?.isGstEnabled);
  const invoiceType: 'Tax Invoice' | 'Bill of Supply' =
    ruleType === 'Auto'
      ? settings?.defaultInvoiceType || (canChargeTax ? 'Tax Invoice' : 'Bill of Supply')
      : ruleType;
  const taxRate = canChargeTax && invoiceType !== 'Bill of Supply' ? Math.max(0, Number(requestedRate) || 0) : 0;
  return { invoiceType, taxRate };
}

export function formatBillingDescription(
  template: string,
  params: { period: string; month?: string; itrForm?: string }
): string {
  return (template || 'Professional Services')
    .replace(/\{\{period\}\}/g, params.period || '')
    .replace(/\{\{month\}\}/g, params.month || '')
    .replace(/\{\{itrForm\}\}/g, params.itrForm || 'ITR')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function generateReturnInvoicesBatch(params: {
  targets: Array<{
    client: Client;
    rate: number;
    description?: string;
    period?: string;
    month?: string;
    itrForm?: string;
  }>;
  scope?: ReturnBillingScope;
  year: string;
  subPeriod?: string;
  hsn?: string;
  invoiceType?: 'Auto' | 'Tax Invoice' | 'Bill of Supply';
  taxRate?: number;
  status?: 'Sent' | 'Draft';
  invDate?: string;
  sourceScopeTag?: string;
  sourcePeriodKey?: string;
}): Promise<InvoiceRecord[]> {
  if (!params.targets || params.targets.length === 0) return [];
  const [latestInvoices, settings] = await Promise.all([
    api.getInvoices(true),
    api.getInvoiceSettings().catch(() => undefined),
  ]);

  const invDate = params.invDate || new Date().toISOString().split('T')[0];
  const dDate = new Date(invDate || Date.now());
  dDate.setDate(dDate.getDate() + 15);
  const dueDateStr = dDate.toISOString().split('T')[0];

  const { invoiceType, taxRate } = resolveEffectiveBillingTax(
    params.invoiceType || 'Auto',
    params.taxRate ?? 18,
    settings
  );
  const allocateNo = createInvoiceNoAllocator(latestInvoices, invDate, settings);

  const created: InvoiceRecord[] = [];
  for (let i = 0; i < params.targets.length; i++) {
    const t = params.targets[i];
    const c = t.client;
    const rate = Math.max(0, Number(t.rate) || 0);
    const tax = Math.round((rate * taxRate) / 100);
    const total = rate + tax;
    const invNo = allocateNo();
    const itemPeriod = (t.period || params.year || getShortFY()).trim();
    const itemMonth = (t.month !== undefined
      ? t.month
      : params.scope
      ? buildPeriodLabel(params.scope, params.year, params.subPeriod)
      : params.subPeriod || '').trim();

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
      billingUnitType: itemMonth ? 'month' : 'quantity',
      showQuantity: true,
      items: [
        {
          id: `${Date.now()}-${i}`,
          period: itemPeriod,
          month: itemMonth,
          hsn: (params.hsn || '998231').trim(),
          description: (t.description || 'Professional Compliance Services').trim(),
          quantity: 1,
          rate,
          taxRate,
          amount: rate,
        },
      ],
      subTotal: rate,
      totalTax: tax,
      totalAmount: total,
      status: params.status || 'Sent',
      amountPaid: 0,
      balanceDue: total,
      ...(params.scope || params.sourceScopeTag ? { sourceScope: params.sourceScopeTag || params.scope } : {}),
      ...(params.scope || params.sourcePeriodKey
        ? { sourcePeriodKey: params.sourcePeriodKey || buildSourcePeriodKey(params.scope!, params.year, params.subPeriod) }
        : {}),
    };

    const saved = await api.saveInvoice(record);
    created.push(saved);
  }

  return created;
}

export async function autoBillForReturnFiling(params: {
  client: Client;
  scope: ReturnBillingScope;
  year: string;
  subPeriod?: string;
  itrForm?: string;
  forceIfDisabled?: boolean;
}): Promise<{
  status: 'created' | 'skipped_duplicate' | 'skipped_excluded' | 'skipped_yearly' | 'disabled';
  invoice?: InvoiceRecord;
}> {
  const rules = await loadReturnBillingRules();
  const rule = rules.scopes[params.scope];
  if (!rule.enabled && !params.forceIfDisabled) {
    return { status: 'disabled' };
  }

  if (rules.excludedClientIds?.[params.client.id] || rules.excludedClientIds?.[`${params.client.id}::${params.scope}`]) {
    return { status: 'skipped_excluded' };
  }

  const latestInvoices = await api.getInvoices(true);
  const existing = findExistingReturnInvoice(
    latestInvoices,
    params.client.id,
    params.scope,
    params.year,
    params.subPeriod
  );
  if (existing) {
    return { status: 'skipped_duplicate', invoice: existing };
  }

  if (
    rule.skipYearlyClients &&
    (params.scope === 'gst_monthly' || params.scope === 'gst_quarterly' || params.scope === 'gst_composition')
  ) {
    const yearlyCover = isYearlyRetainerCovered(latestInvoices, params.client.id, params.year);
    if (yearlyCover) {
      return { status: 'skipped_yearly', invoice: yearlyCover };
    }
  }

  const fee = resolveFeeForClientScope(params.client, params.scope, rules, params.itrForm);
  if (fee <= 0) {
    return { status: 'skipped_excluded' };
  }

  const monthLabel = buildPeriodLabel(params.scope, params.year, params.subPeriod);
  const description = formatBillingDescription(rule.descriptionTemplate, {
    period: params.year,
    month: monthLabel,
    itrForm: params.itrForm || params.client.itProfile?.itrFiled || 'ITR',
  });

  const created = await generateReturnInvoicesBatch({
    targets: [
      {
        client: params.client,
        rate: fee,
        description,
        period: params.year,
        month: monthLabel,
        itrForm: params.itrForm || params.client.itProfile?.itrFiled,
      },
    ],
    scope: params.scope,
    year: params.year,
    subPeriod: params.subPeriod,
    hsn: rule.hsn,
    invoiceType: rule.invoiceType,
    taxRate: rule.taxRate,
    status: rule.invoiceStatus,
  });

  return { status: 'created', invoice: created[0] };
}
