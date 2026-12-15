export const LITIGATION_BILLING_RULES_KEY = 'clientify_litigation_billing_rules_v1';

export const STATUTORY_PRE_DEPOSIT_CAP_INR = 500_000_000; // ₹25 Cr CGST + ₹25 Cr SGST = ₹50 Cr u/s 107(6)

export const LITIGATION_SCOPE_META = {
  notice_reply: {
    title: 'GST Notice Reply Filed (DRC-06 / ASMT-11)',
    shortLabel: 'Notice Reply',
    triggerHint: 'Triggers when a Notice moves to Filed / Reply submitted',
  },
  notice_drop: {
    title: 'GST Notice Dropped / Relief Order (ASMT-12)',
    shortLabel: 'Notice Drop / Relief',
    triggerHint: 'Triggers when adjudication order drops/closes proceedings',
  },
  appeal_filing: {
    title: 'GST First Appeal Filing u/s 107 (APL-01)',
    shortLabel: 'Appeal Filing',
    triggerHint: 'Triggers when APL-01 Appeal is filed or queued from Demand Order',
  },
  appeal_drop: {
    title: 'GST Appellate Relief Order (APL-04 Allowed)',
    shortLabel: 'Appeal Relief',
    triggerHint: 'Triggers when Appellate Authority allows relief / drops demand',
  },
};

export function getDefaultLitigationBillingRules() {
  return {
    scopes: {
      notice_reply: {
        enabled: true,
        defaultFee: 3500,
        hsn: '998231',
        descriptionTemplate:
          'GST Notice Reply Drafting & Portal Submission ({{form}} Ref {{ref}}, U/s {{section}}, {{period}})',
        invoiceStatus: 'Draft',
        invoiceType: 'Auto',
        taxRate: 18,
      },
      notice_drop: {
        enabled: true,
        defaultFee: 5000,
        hsn: '998231',
        descriptionTemplate:
          'GST Adjudication Representation & Drop Order Closure ({{form}} Ref {{ref}}, U/s {{section}}, {{period}})',
        invoiceStatus: 'Draft',
        invoiceType: 'Auto',
        taxRate: 18,
      },
      appeal_filing: {
        enabled: true,
        defaultFee: 15000,
        hsn: '998231',
        descriptionTemplate:
          'GST First Appeal Preparation & Filing in Form APL-01 u/s 107 (Order Ref {{ref}}, {{period}})',
        invoiceStatus: 'Draft',
        invoiceType: 'Auto',
        taxRate: 18,
      },
      appeal_drop: {
        enabled: true,
        defaultFee: 15000,
        hsn: '998231',
        descriptionTemplate:
          'GST Appellate Representation & Relief Order u/s 107 ({{form}} Ref {{ref}}, {{period}})',
        invoiceStatus: 'Draft',
        invoiceType: 'Auto',
        taxRate: 18,
      },
    },
  };
}

export function mergeLitigationBillingRules(raw) {
  const defaults = getDefaultLitigationBillingRules();
  if (!raw || typeof raw !== 'object') return defaults;
  const mergedScopes = { ...defaults.scopes };
  Object.keys(defaults.scopes).forEach((sc) => {
    const inc = raw.scopes?.[sc];
    if (inc && typeof inc === 'object') {
      mergedScopes[sc] = {
        ...defaults.scopes[sc],
        ...inc,
      };
    }
  });
  return { scopes: mergedScopes };
}

/**
 * Computes mandatory 10% pre-deposit for GST First Appeal u/s 107(6) CGST/SGST Act
 * (10% of disputed tax, capped at statutory Rs. 50 Cr combined ceiling).
 */
export function calculateStatutoryAppealPreDeposit(taxAmount, totalDemandAmount) {
  const cleanTax = Number(taxAmount);
  if (Number.isFinite(cleanTax) && cleanTax > 0) {
    const raw = Math.round(cleanTax * 0.1);
    const capped = raw > STATUTORY_PRE_DEPOSIT_CAP_INR;
    return {
      amount: Math.min(raw, STATUTORY_PRE_DEPOSIT_CAP_INR),
      basis: 'tax_10pct',
      capped,
    };
  }
  const cleanTotal = Number(totalDemandAmount);
  if (Number.isFinite(cleanTotal) && cleanTotal > 0) {
    const raw = Math.round(cleanTotal * 0.1);
    const capped = raw > STATUTORY_PRE_DEPOSIT_CAP_INR;
    return {
      amount: Math.min(raw, STATUTORY_PRE_DEPOSIT_CAP_INR),
      basis: 'demand_est_10pct',
      capped,
    };
  }
  return { amount: 0, basis: 'unknown', capped: false };
}

/**
 * Returns integer days left until `dueDate` (negative = overdue, null = invalid/missing).
 */
export function computeDueDateDaysLeft(dueDate, referenceDate = new Date()) {
  if (!dueDate) return null;
  const clean = String(dueDate).split('T')[0].trim();
  const parts = clean.split(/[-/]/);
  let d = null;
  if (parts.length === 3) {
    if (parts[0].length === 4) {
      d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
    } else if (parts[2].length === 4) {
      d = new Date(parseInt(parts[2], 10), parseInt(parts[1], 10) - 1, parseInt(parts[0], 10));
    }
  }
  if (!d || isNaN(d.getTime())) d = new Date(dueDate);
  if (isNaN(d.getTime())) return null;
  const today = new Date(referenceDate);
  today.setHours(0, 0, 0, 0);
  d.setHours(0, 0, 0, 0);
  return Math.ceil((d.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

function formatIsoDisplay(d) {
  if (!d) return 'Pending Confirmation';
  const clean = String(d).split('T')[0];
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : clean;
}

/**
 * Builds ready-to-send WhatsApp / Email deadline intimation containing Reference,
 * Section, Statutory Due Date, Urgent Days Left, and 10% Pre-Deposit u/s 107(6).
 */
export function buildLitigationDeadlineAlertMessage(record, client, referenceDate = new Date()) {
  const tradeName = client?.tradeName || record?.clientName || 'Valued Client';
  const gstin = client?.gstProfile?.gstin || 'N/A';
  const cat = record?.category || 'Notice';
  const ref = record?.referenceNo || record?.oioRefNo || 'N/A';
  const sectionLabel = record?.section ? `Section ${record.section}` : 'GST Provisions';
  const dueDisplay = formatIsoDisplay(record?.dueDate);
  const daysLeft = computeDueDateDaysLeft(record?.dueDate, referenceDate);
  const urgencyLine =
    daysLeft === null
      ? ''
      : daysLeft < 0
        ? `OVERDUE by ${Math.abs(daysLeft)} day(s)`
        : daysLeft === 0
          ? 'DUE TODAY'
          : `${daysLeft} day(s) remaining`;

  const preDep =
    record?.preDepositAmount && record.preDepositAmount > 0
      ? { amount: record.preDepositAmount, basis: 'tax_10pct' }
      : calculateStatutoryAppealPreDeposit(record?.taxAmount, record?.totalDemandAmount);

  const lines = [
    `GST ${cat.toUpperCase()} STATUTORY ALERT`,
    `Taxpayer: ${tradeName} (GSTIN: ${gstin})`,
    `Case / Ref No: ${ref}${record?.formType ? ` (${record.formType})` : ''}`,
    ...(record?.demandId ? [`Demand ID: ${record.demandId}`] : []),
    `Provision: ${sectionLabel}${record?.taxPeriod ? ` • Period: ${record.taxPeriod}` : ''}`,
    `Action / Due Date: ${dueDisplay}${urgencyLine ? ` [${urgencyLine}]` : ''}`,
  ];

  if (record?.totalDemandAmount && record.totalDemandAmount > 0) {
    lines.push(`Total Demand: Rs. ${Number(record.totalDemandAmount).toLocaleString('en-IN')}`);
  }
  if ((cat === 'Appeal' || record?.status === 'Demand') && preDep.amount > 0) {
    lines.push(
      `Mandatory Pre-Deposit (10% u/s 107(6)${preDep.basis === 'demand_est_10pct' ? ' est.' : ''}): Rs. ${preDep.amount.toLocaleString('en-IN')}`
    );
  }

  lines.push(
    '',
    'Please share required supporting documents / instructions at the earliest so we can file before the statutory deadline on the GST Portal.'
  );

  return {
    subject: `GST ${cat} Reminder: ${tradeName} (${ref}) - Due ${dueDisplay}`,
    body: lines.join('\n'),
  };
}

export function findExistingLitigationInvoice(invoices, clientId, scope, record) {
  const sourceScope = `litigation_${scope}`;
  const candidateTokens = [record?.id, record?.referenceNo, record?.oioRefNo]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);

  return (Array.isArray(invoices) ? invoices : []).find((inv) => {
    if (!inv || inv.status === 'Cancelled' || inv.clientId !== clientId) return false;
    if (inv.sourceScope !== sourceScope) return false;
    const key = String(inv.sourcePeriodKey || '').toLowerCase();
    return candidateTokens.some((tok) => key === `lit::${tok}::${scope}` || key.includes(`::${tok}::`));
  });
}
