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

function normalizeToken(val) {
  return String(val ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Ensures the parent Notice remarks cleanly carry "Relief in Appeal" without duplicating it.
 * @param {string | undefined} existingRemarks
 * @param {any} [appealRecord]
 * @returns {string}
 */
export function buildAppealReliefRemark(existingRemarks, appealRecord) {
  const existing = normalizeToken(existingRemarks);
  if (/\brelief\s+in\s+appeal\b/i.test(existing)) {
    return existing;
  }
  const refTok = normalizeToken(
    appealRecord?.aioRefNo || appealRecord?.arn || appealRecord?.referenceNo
  );
  const orderDt = normalizeToken(appealRecord?.orderDate || appealRecord?.aioDate).split('T')[0];
  const metaParts = [refTok ? `Appeal ${refTok}` : '', orderDt].filter(Boolean);
  const tag = metaParts.length > 0 ? `Relief in Appeal (${metaParts.join(' • ')})` : 'Relief in Appeal';
  return existing ? `${tag} | ${existing}` : tag;
}

/**
 * Finds the linked parent GST Notice (prioritizing Demand Order notices) against which an Appeal was filed.
 * @param {any} appealRecord
 * @param {any[]} candidateRecords
 * @returns {any | null}
 */
export function findLinkedParentNoticeForAppeal(appealRecord, candidateRecords) {
  if (!appealRecord || !Array.isArray(candidateRecords) || candidateRecords.length === 0) {
    return null;
  }
  const targetCid = normalizeToken(appealRecord.clientId);
  const refSet = new Set(
    [appealRecord.previousNoticeRef, appealRecord.oioRefNo, appealRecord.demandId]
      .map((v) => normalizeToken(v).toUpperCase())
      .filter((v) => v && v.length >= 4)
  );
  const fyToken = normalizeToken(appealRecord.taxPeriod).toUpperCase();

  const noticePool = candidateRecords.filter(
    (r) =>
      r &&
      (r.category || 'Notice') === 'Notice' &&
      (!targetCid || !r.clientId || normalizeToken(r.clientId) === targetCid)
  );

  const matchesRef = (r) =>
    [r.referenceNo, r.oioRefNo, r.caseId, r.demandId].some(
      (tok) => tok && refSet.has(normalizeToken(tok).toUpperCase())
    );

  if (refSet.size > 0) {
    const exactDemand = noticePool.find((r) => r.status === 'Demand' && matchesRef(r));
    if (exactDemand) return exactDemand;
    const exactAny = noticePool.find(matchesRef);
    if (exactAny) return exactAny;
  }

  if (fyToken) {
    const fyDemand = noticePool.find(
      (r) => r.status === 'Demand' && normalizeToken(r.taxPeriod).toUpperCase() === fyToken
    );
    if (fyDemand) return fyDemand;
    const fyAny = noticePool.find(
      (r) => normalizeToken(r.taxPeriod).toUpperCase() === fyToken
    );
    if (fyAny) return fyAny;
  }

  return null;
}

/**
 * Builds the patch to shift a linked Parent Notice Demand Order to Drop ("Relief in Appeal")
 * whenever the corresponding Appeal u/s 107 receives relief (status === 'Drop' && !isDemandPaid).
 * @param {any} parentNotice
 * @param {any} appealRecord
 * @returns {Record<string, any> | null}
 */
export function buildParentNoticeAppealReliefPatch(parentNotice, appealRecord) {
  if (!parentNotice || !appealRecord || appealRecord.status !== 'Drop' || Boolean(appealRecord.isDemandPaid)) {
    return null;
  }
  const nextAioArn =
    normalizeToken(parentNotice.aioArn) ||
    normalizeToken(appealRecord.arn) ||
    normalizeToken(appealRecord.replyReferenceNo) ||
    normalizeToken(appealRecord.referenceNo) ||
    '';
  const nextAioRefNo = normalizeToken(appealRecord.aioRefNo) || normalizeToken(parentNotice.aioRefNo) || '';
  const nextAppealOrderDate =
    normalizeToken(appealRecord.orderDate || parentNotice.appealOrderDate).split('T')[0] || undefined;
  const nextAppealFiled =
    normalizeToken(appealRecord.filedDate || parentNotice.appealFiledDate).split('T')[0] || undefined;
  const nextAioDate =
    nextAppealOrderDate || normalizeToken(parentNotice.aioDate).split('T')[0] || nextAppealFiled || undefined;

  return {
    status: 'Drop',
    isDemandPaid: false,
    challengedInAppeal: true,
    appealStatus: 'Drop',
    aioArn: nextAioArn || undefined,
    aioRefNo: nextAioRefNo || undefined,
    appealFiledDate: nextAppealFiled,
    appealOrderDate: nextAppealOrderDate,
    aioDate: nextAioDate,
    remarks: buildAppealReliefRemark(parentNotice.remarks, appealRecord),
  };
}
