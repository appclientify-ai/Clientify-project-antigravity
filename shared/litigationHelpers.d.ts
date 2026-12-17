import { Client, InvoiceRecord, LitigationRecord } from '../types';

export type LitigationBillingScope =
  | 'notice_reply'
  | 'notice_drop'
  | 'appeal_filing'
  | 'appeal_drop';

export interface LitigationScopeRule {
  enabled: boolean;
  defaultFee: number;
  hsn: string;
  descriptionTemplate: string;
  invoiceStatus: 'Draft' | 'Sent';
  invoiceType: 'Auto' | 'Tax Invoice' | 'Bill of Supply';
  taxRate: number;
}

export interface LitigationBillingRules {
  scopes: Record<LitigationBillingScope, LitigationScopeRule>;
}

export declare const LITIGATION_BILLING_RULES_KEY: string;
export declare const STATUTORY_PRE_DEPOSIT_CAP_INR: number;
export declare const LITIGATION_SCOPE_META: Record<
  LitigationBillingScope,
  { title: string; shortLabel: string; triggerHint: string }
>;

export declare function getDefaultLitigationBillingRules(): LitigationBillingRules;
export declare function mergeLitigationBillingRules(raw: any): LitigationBillingRules;
export declare function calculateStatutoryAppealPreDeposit(
  taxAmount?: number,
  totalDemandAmount?: number
): { amount: number; basis: 'tax_10pct' | 'demand_est_10pct' | 'unknown'; capped: boolean };
export declare function computeDueDateDaysLeft(
  dueDate?: string,
  referenceDate?: Date
): number | null;
export declare function buildLitigationDeadlineAlertMessage(
  record: Partial<LitigationRecord>,
  client?: Client | null,
  referenceDate?: Date
): { subject: string; body: string };
export declare function findExistingLitigationInvoice(
  invoices: InvoiceRecord[],
  clientId: string,
  scope: LitigationBillingScope,
  record: Partial<LitigationRecord>
): InvoiceRecord | undefined;
export declare function buildAppealReliefRemark(
  existingRemarks?: string,
  appealRecord?: Partial<LitigationRecord> | null
): string;
export declare function findLinkedParentNoticeForAppeal(
  appealRecord?: Partial<LitigationRecord> | null,
  candidateRecords?: Partial<LitigationRecord>[]
): Partial<LitigationRecord> | null;
export declare function buildParentNoticeAppealReliefPatch(
  parentNotice?: Partial<LitigationRecord> | null,
  appealRecord?: Partial<LitigationRecord> | null
): Partial<LitigationRecord> | null;
