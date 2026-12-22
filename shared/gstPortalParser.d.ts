import type {
  BankDetails,
  ConstitutionType,
  GSTFilingHistoryEntry,
  GstFilingFreq,
  GstRegType,
  GstReturnLookupResult,
  Stakeholder,
} from '../types';

export interface ParsedReg06Data {
  source: 'reg06';
  gstin: string;
  pan: string;
  legalName: string;
  tradeName: string;
  constitution?: ConstitutionType;
  rawConstitution: string;
  address: string;
  regDate: string;
  regType?: GstRegType;
  filingFreq?: GstFilingFreq;
  stakeholders: Stakeholder[];
}

export interface ParsedPortalProfileData {
  source: 'portal_profile';
  gstin: string;
  pan: string;
  legalName: string;
  tradeName: string;
  constitution?: ConstitutionType;
  regDate: string;
  cancelDate: string;
  address: string;
  jurisdictionType?: 'State' | 'Center';
  sector?: string;
  range?: string;
  rawStateJurisdiction?: string;
  rawCentreJurisdiction?: string;
  mobile: string;
  email: string;
  dob: string;
  doi: string;
  regType?: GstRegType;
  filingFreq?: GstFilingFreq;
  bankDetails?: BankDetails;
  stakeholders: Stakeholder[];
  filingHistory: GSTFilingHistoryEntry[];
}

export interface ReturnHistoryAnalysis {
  filingHistory: GSTFilingHistoryEntry[];
  activeRegType?: GstRegType;
  activeFilingFreq?: GstFilingFreq;
  filedFrom: string;
  filedTo: string;
  latestDof: string;
  totalFiledRecordsFound: number;
}

export interface ParsedLitigationData {
  gstin: string;
  tradeName: string;
  docKind: 'Notice' | 'Order';
  formType: string;
  referenceNo: string;
  arn: string;
  din: string;
  demandId?: string;
  referencedNoticeRefs?: string[];
  filingNo: string;
  oioRefNo: string;
  oioDate: string;
  section: string;
  taxPeriod: string;
  issuingAuthority: string;
  issuedDate: string;
  dueDate: string;
  filedDate: string;
  hearingDate: string;
  orderDate: string;
  taxAmount?: number;
  interestAmount?: number;
  penaltyAmount?: number;
  totalDemandAmount?: number;
  preDepositAmount?: number;
  suggestedStatus: 'Pending' | 'Filed' | 'Demand' | 'Drop';
}

export type GstEmailType =
  | 'RETURN_FILED'
  | 'CHALLAN_PAID'
  | 'NOTICE_ISSUED'
  | 'REPLY_FILED'
  | 'ORDER_PASSED'
  | 'GST_REG_EVENT'
  | 'GST_LIT_EVENT'
  | 'OTHER';

export type GstLitigationMailStage =
  | 'NEW_NOTICE'
  | 'REPLY_FILED'
  | 'APPEAL_FILED'
  | 'APPEAL_ADMITTED'
  | 'HEARING_NOTICE'
  | 'ORDER_PASSED'
  | '';

export type GstRegistrationMailEventType =
  | 'TRN_GENERATED'
  | 'ARN_GENERATED'
  | 'QUERY_RAISED'
  | 'QUERY_REPLIED'
  | 'REG_APPROVED'
  | 'REG_REJECTED'
  | 'CANCELLATION_NOTICE'
  | 'CANCELLATION_APPLIED'
  | 'CANCELLED_ORDER'
  | 'CANCELLATION_DROPPED';

export interface ParsedGstRegistrationEvent {
  eventType: GstRegistrationMailEventType;
  appType: 'New Registration' | 'Amendment' | 'Cancellation';
  formType: string;
  trn: string;
  arn: string;
  gstin: string;
  referenceNo: string;
  tradeName: string;
  mobile: string;
  pan: string;
  eventDate: string;
  cancellationDate: string;
  dueDate: string;
  gstr10DueDate: string;
  initiatedBy: string;
  summary: string;
}

export interface ParsedGstEmail {
  emailType: GstEmailType;
  litigationStage?: GstLitigationMailStage;
  gstin: string;
  tradeName: string;
  arn: string;
  cpin: string;
  returnType: string;
  fy: string;
  monthName: string;
  quarterLabel: string;
  quarterEndMonth: string;
  eventDate: string;
  challanAmount?: number;
  litigationData?: ParsedLitigationData & {
    litigationStage?: GstLitigationMailStage;
    isAppealContext?: boolean;
  };
  registrationData?: ParsedGstRegistrationEvent;
}

export function extractGstEmailPeriod(text: string): {
  fy: string;
  monthName: string;
  quarterLabel: string;
  quarterEndMonth: string;
};

export function parseGstEmailMessage(input: {
  subject?: string;
  bodyText?: string;
  bodyHtml?: string;
  snippet?: string;
  dateHeader?: string;
  internalDate?: number;
}): ParsedGstEmail;

export function normalizeGstDateToISO(input: string): string;
export function stripHtmlToLines(raw: string): string[];
export function extractShortGstJurisdiction(rawJur: string, preferredKeys?: string[]): string;
export function parseGstJurisdiction(
  rawStateJurisdiction?: string,
  rawCentreJurisdiction?: string
): {
  jurisdictionType: 'State' | 'Center';
  sector: string;
  range: string;
  rawStateJurisdiction: string;
  rawCentreJurisdiction: string;
};
export function formatGstAddressObject(pradr: any): string;
export function parseReg06Text(rawText: string): ParsedReg06Data;
export function parsePortalProfileText(rawInput: string): ParsedPortalProfileData;
export function parseLitigationDocumentText(
  rawInput: string,
  categoryHint?: string
): ParsedLitigationData;
export function mergeContiguousHistory(
  entries: Array<Partial<GSTFilingHistoryEntry>>,
  cancelDate?: string
): GSTFilingHistoryEntry[];
export function buildHistoryFromReturnRecords(
  fyResults: Array<{ fy: string; result: GstReturnLookupResult }>,
  regDate?: string,
  cancelDate?: string
): ReturnHistoryAnalysis;

export const GST_MONTH_NAMES: string[];
export const GST_FY_QUARTERS: string[];
export const GST_QUARTER_META: Array<{
  key: string;
  quarterLabel: string;
  r3bMonth: string;
  months: string[];
}>;
export function getQuarterMetaForMonth(monthName: string): {
  key: string;
  quarterLabel: string;
  r3bMonth: string;
  months: string[];
} | null;
export function resolveGstClientSchemeForPeriod(
  client: any,
  selectedYear: string,
  selectedMonth: string
): { regType: 'Regular' | 'Composition'; filingFreq: 'Monthly' | 'Quarterly' };
export interface ChallanPeriodResolution {
  mode: 'monthly' | 'quarterly' | 'composition' | 'none';
  fy: string;
  monthName: string;
  quarterLabel?: string;
  periodLabel: string;
  pKey: string;
  curLabel?: string;
  appliedToModule: string;
}
export function resolveTargetChallanPeriodForClient(params: {
  client: any;
  parsed?: Partial<ParsedGstEmail> & { fy?: string; monthName?: string; quarterLabel?: string; quarterEndMonth?: string; eventDate?: string };
  paymentDateInput?: number | string | null;
  monthlyExisting?: Record<string, Record<string, any>>;
  quarterlyExisting?: Record<string, Record<string, any>>;
  compExisting?: Record<string, Record<string, any>>;
}): ChallanPeriodResolution | null;
export function normalizeEmailSubjectForDedupe(subject?: string): string;
export function buildGstMailSemanticKey(mail?: Record<string, any>, parsedInput?: ParsedGstEmail | null): string;
export function buildReturnLogSemanticKey(log?: Record<string, any>): string;
export function dedupeReturnChallanLogList<T extends Record<string, any>>(logs?: T[]): T[];
export interface CleanDailyReturnFiledLogsOptions {
  nowMs?: number;
  monthlyExisting?: Record<string, any> | null;
  quarterlyExisting?: Record<string, any> | null;
  compExisting?: Record<string, any> | null;
}
export function cleanDailyReturnFiledLogs<T extends Record<string, any>>(
  logs?: T[],
  nowMsOrOpts?: number | CleanDailyReturnFiledLogsOptions,
  extraOpts?: CleanDailyReturnFiledLogsOptions
): T[];
export function addMonthsToIsoDate(isoDate?: string, months?: number): string;
export function resolveGstRegistrationSyncUpsert(
  existingList: any[],
  regData: Partial<ParsedGstRegistrationEvent>,
  mailMeta?: Record<string, any>
): {
  action: 'insert' | 'update' | 'noop';
  existingRecord?: any;
  statusChanged: boolean;
  payload: any;
};
export function buildGstr10CancellationWorkTask(
  existingWorkList: any[],
  params: { client?: any; regData?: Partial<ParsedGstRegistrationEvent>; mailMeta?: Record<string, any> }
): {
  action: 'insert' | 'update' | 'noop';
  existingRecord?: any;
  dueDate: string;
  payload: any;
};
export function resolveLitigationEmailSyncPlan(params: {
  parsed?: Partial<ParsedGstEmail> | any;
  litData?: any;
  mail?: any;
  client?: any;
  existingRecords?: any[];
}): {
  stage: GstLitigationMailStage;
  desiredCategory: 'Notice' | 'Appeal' | 'Tribunal';
  targetCategory: 'Notice' | 'Appeal' | 'Tribunal' | 'HighCourt';
  targetStatus: 'Pending' | 'Filed' | 'Demand' | 'Drop';
  action: string;
  badgeText: string;
  targetDescription: string;
  portalStatus: string;
  matchedRecord?: any;
  sourceNoticeForAppeal?: any;
};
export function mergeLitigationPortalDocEntry(existingDocs?: any[], newDoc?: any): any[];
export function buildLitigationEmailMergedRecord(params: {
  plan: any;
  parsed: any;
  litData?: any;
  mail: any;
  client: any;
  activeDocData?: string;
  activeDocName?: string;
  cloudPatch?: Record<string, any>;
}): any;
export function buildIncrementalGmailDateFilter(options?: {
  lookbackDays?: number;
  lastCheckedAtMs?: number;
  lastCheckedEmail?: string;
  activeEmail?: string;
  forceFullLookback?: boolean;
  nowMs?: number;
  overlapSeconds?: number;
}): {
  mode: 'incremental' | 'full';
  dateExpr: string;
  afterSeconds: number;
  checkedFromMs: number;
};
export function shouldRunAppOpenMailWatch(options?: {
  autoWatchEnabled?: boolean;
  isVisible?: boolean;
  isIdle?: boolean;
  sessionCatchupDone?: boolean;
  nowMs?: number;
  lastCheckedAtMs?: number;
  intervalMs?: number;
  sessionMinGapMs?: number;
}): boolean;
export const GST_GSTR9_TURNOVER_THRESHOLD: number;
export const GST_GSTR9C_TURNOVER_THRESHOLD: number;
export interface GstFyTurnoverEntryParsed {
  fy: string;
  amount?: number;
  slab?: string;
  exceeds2Cr?: boolean;
  exceeds5Cr?: boolean;
  source?: string;
  fetchedAt?: string;
}
export function normalizeGstFinancialYear(raw?: string): string;
export function shiftIndianFy(fy?: string, deltaYears?: number): string;
export function evaluateFyTurnoverApplicability(
  amountOrEntry?: number | Partial<GstFyTurnoverEntryParsed>,
  slabArg?: string
): { exceeds2Cr?: boolean; exceeds5Cr?: boolean };
export function resolveFyTurnoverEligibility(regDate?: string, cancelDate?: string, fy?: string): boolean;
export function formatInrTurnoverCompact(amount?: number, slab?: string): string;
export function parseGstTurnoverFromPortalText(
  rawText?: string,
  options?: {
    regDate?: string;
    cancelDate?: string;
    targetFy?: string;
    aatoRecords?: Array<Record<string, any>>;
  }
): {
  fyTurnovers: Record<string, GstFyTurnoverEntryParsed>;
  annualTurnover?: number;
  turnoverSlab?: string;
};
export function makeGstr9FyConfigKey(fy?: string, clientId?: string): string;
export function getDefaultPreviousIndianFy(nowDate?: Date): string;
export function getClientEligibleTurnoverFys(client: any, nowDate?: Date): string[];
export function isClientCompositionOnlyInFy(client: any, fy?: string): boolean;
export function computeGstr9EnrollmentPlan(
  client: any,
  existingWatchlist?: Record<string, string[]>,
  existingConfig?: Record<string, any>,
  options?: {
    targetFys?: string[];
    respectManualRemoval?: boolean;
    updateAllEligibleConfig?: boolean;
  }
): {
  autoAddedFys: string[];
  updatedFys: string[];
  watchlistPatch: Record<string, string[]>;
  configPatch: Record<string, any>;
};

