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
  | 'OTHER';

export interface ParsedGstEmail {
  emailType: GstEmailType;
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
  litigationData?: ParsedLitigationData;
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

