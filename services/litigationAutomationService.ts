import { Client, InvoiceRecord, InvoiceSettings, LitigationRecord } from '../types';
import { api } from './api';
import {
  createInvoiceNoAllocator,
  getShortFY,
  resolveEffectiveBillingTax,
} from './returnBillingService';
import {
  LITIGATION_BILLING_RULES_KEY,
  LITIGATION_SCOPE_META,
  LitigationBillingRules,
  LitigationBillingScope,
  buildParentNoticeAppealReliefPatch,
  findExistingLitigationInvoice,
  findLinkedParentNoticeForAppeal,
  mergeLitigationBillingRules,
} from '../shared/litigationHelpers.js';

export * from '../shared/litigationHelpers.js';

export async function loadLitigationBillingRules(): Promise<LitigationBillingRules> {
  try {
    const stored = await api.getAppData(LITIGATION_BILLING_RULES_KEY);
    return mergeLitigationBillingRules(stored);
  } catch {
    return mergeLitigationBillingRules(null);
  }
}

export async function saveLitigationBillingRules(
  rules: LitigationBillingRules
): Promise<LitigationBillingRules> {
  const merged = mergeLitigationBillingRules(rules);
  await api.saveAppData(LITIGATION_BILLING_RULES_KEY, merged);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('clientify_litigation_billing_rules_changed', { detail: merged })
    );
  }
  return merged;
}

function formatLitigationInvoiceDesc(
  template: string,
  record: Partial<LitigationRecord>
): string {
  const ref = record.oioRefNo || record.referenceNo || record.replyReferenceNo || 'N/A';
  return (template || 'GST Litigation Professional Services')
    .replace(/\{\{form\}\}/g, record.formType || (record.category === 'Appeal' ? 'APL-01' : 'DRC-01'))
    .replace(/\{\{ref\}\}/g, ref)
    .replace(/\{\{section\}\}/g, record.section || 'GST')
    .replace(/\{\{period\}\}/g, record.taxPeriod || getShortFY())
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Creates a non-duplicate professional fee invoice for a GST Notice/Appeal litigation milestone
 * (Reply Filed, Drop Order, Appeal Filing, or Appellate Relief).
 */
export async function autoBillForLitigationStage(params: {
  client?: Client | null;
  record: Partial<LitigationRecord>;
  scope: LitigationBillingScope;
  forceIfDisabled?: boolean;
  customFee?: number;
}): Promise<{
  status: 'created' | 'skipped_duplicate' | 'disabled' | 'skipped_no_fee';
  invoice?: InvoiceRecord;
}> {
  const [rules, settings, existingInvoices] = await Promise.all([
    loadLitigationBillingRules(),
    api.getInvoiceSettings().catch(() => undefined as InvoiceSettings | undefined),
    api.getInvoices(true),
  ]);

  const rule = rules.scopes[params.scope];
  if (!rule.enabled && !params.forceIfDisabled) {
    return { status: 'disabled' };
  }

  let client = params.client || null;
  if (!client && params.record.clientId) {
    const allClients = await api.getClients().catch(() => []);
    client = allClients.find(c => c.id === params.record.clientId) || null;
  }

  const clientId = client?.id || params.record.clientId || '';
  if (!clientId) return { status: 'skipped_no_fee' };

  const duplicate = findExistingLitigationInvoice(
    existingInvoices,
    clientId,
    params.scope,
    params.record
  );
  if (duplicate) {
    return { status: 'skipped_duplicate', invoice: duplicate };
  }

  const fee = Math.max(
    0,
    params.customFee !== undefined ? Number(params.customFee) : Number(rule.defaultFee)
  );
  if (fee <= 0) {
    return { status: 'skipped_no_fee' };
  }

  const invDate = new Date().toISOString().split('T')[0];
  const dDate = new Date(invDate);
  dDate.setDate(dDate.getDate() + 15);
  const dueDate = dDate.toISOString().split('T')[0];

  const { invoiceType, taxRate } = resolveEffectiveBillingTax(
    rule.invoiceType,
    rule.taxRate,
    settings
  );
  const allocateNo = createInvoiceNoAllocator(existingInvoices, invDate, settings);
  const invNo = allocateNo();
  const tax = Math.round((fee * taxRate) / 100);
  const total = fee + tax;
  const dedupeId = (params.record.referenceNo || params.record.id || params.record.oioRefNo || invNo)
    .trim()
    .toLowerCase();

  const invPayload: Partial<InvoiceRecord> = {
    clientId,
    clientName: (client?.legalName || client?.tradeName || params.record.clientName || 'Client').trim(),
    clientTradeName: (client?.tradeName || '').trim(),
    clientGstin: (client?.gstProfile?.gstin || client?.itProfile?.pan || client?.pan || '').trim(),
    isMiscClient: false,
    miscMobile: (client?.mobile || '').trim(),
    miscAddress: (client?.gstProfile?.address || client?.address || '').trim(),
    invoiceNo: invNo,
    invoiceType,
    date: invDate,
    dueDate,
    billingUnitType: 'quantity',
    showQuantity: true,
    items: [
      {
        id: `${Date.now()}-lit`,
        period: params.record.taxPeriod || getShortFY(),
        month: LITIGATION_SCOPE_META[params.scope].shortLabel,
        hsn: rule.hsn || '998231',
        description: formatLitigationInvoiceDesc(rule.descriptionTemplate, params.record),
        quantity: 1,
        rate: fee,
        taxRate,
        amount: fee,
      },
    ],
    subTotal: fee,
    totalTax: tax,
    totalAmount: total,
    status: rule.invoiceStatus || 'Draft',
    amountPaid: 0,
    balanceDue: total,
    sourceScope: `litigation_${params.scope}`,
    sourcePeriodKey: `lit::${dedupeId}::${params.scope}`,
  };

  const saved = await api.saveInvoice(invPayload);
  return { status: 'created', invoice: saved };
}

/**
 * Shifts the linked parent Notice Demand Order to 'Drop' with "Relief in Appeal" remark
 * whenever a GST Appeal receives relief (status === 'Drop' && !isDemandPaid).
 */
export async function syncParentNoticeOnAppealRelief(
  savedAppeal: Partial<LitigationRecord>,
  existingPool?: Partial<LitigationRecord>[]
): Promise<LitigationRecord | null> {
  if (
    !savedAppeal ||
    (savedAppeal.category && savedAppeal.category !== 'Appeal') ||
    savedAppeal.status !== 'Drop' ||
    savedAppeal.isDemandPaid
  ) {
    return null;
  }

  const pool =
    Array.isArray(existingPool) && existingPool.length > 0
      ? existingPool
      : await api.getLitigationRecords().catch(() => []);

  const parentNotice = findLinkedParentNoticeForAppeal(savedAppeal, pool) as LitigationRecord | null;
  if (!parentNotice?.id) return null;

  const patch = buildParentNoticeAppealReliefPatch(parentNotice, savedAppeal);
  if (!patch) return null;

  const orderDt = patch.appealOrderDate ? ` • ${patch.appealOrderDate}` : '';
  const historyEntry = `• Appeal Relief Granted (Drop) • ${
    patch.aioRefNo || patch.aioArn || savedAppeal.referenceNo || 'APL-04'
  }${orderDt} → Demand Shifted to Drop`;
  const existingLines = String(parentNotice.caseHistory || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const alreadyHasHistory = existingLines.some(
    (l) => l.toLowerCase().includes('appeal relief granted') && (!orderDt || l.includes(patch.appealOrderDate || ''))
  );
  const nextHistory = alreadyHasHistory ? parentNotice.caseHistory : [...existingLines, historyEntry].join('\n');

  const alreadySynced =
    parentNotice.status === 'Drop' &&
    !parentNotice.isDemandPaid &&
    Boolean(parentNotice.challengedInAppeal) &&
    parentNotice.appealStatus === 'Drop' &&
    /\brelief\s+in\s+appeal\b/i.test(String(parentNotice.remarks || '')) &&
    (!patch.aioArn || parentNotice.aioArn === patch.aioArn) &&
    (!patch.aioRefNo || parentNotice.aioRefNo === patch.aioRefNo) &&
    (!patch.appealOrderDate || parentNotice.appealOrderDate === patch.appealOrderDate);

  if (alreadySynced && alreadyHasHistory) {
    return parentNotice;
  }

  return await api.saveLitigationRecord({
    ...parentNotice,
    ...patch,
    caseHistory: nextHistory,
  });
}
