import { BankDetails, NatureOfWork, RefundStatus } from '../types';

export interface ParsedMultiAyReturnRow {
  assessmentYear: string;
  itrForm: string;
  acknowledgementNo: string;
  filingDate: string;
  refundStatus: string;
}

export interface ParsedItDocumentData {
  pan: string;
  legalName: string;
  tradeName: string;
  fatherName: string;
  dob: string;
  aadhaarLinked?: boolean;
  aadhaarStatus?: string;
  aadhaarNumber?: string;
  mobile: string;
  email: string;
  address: string;
  category: string;
  itrForm: string;
  assessmentYear: string;
  acknowledgementNo: string;
  filingDate: string;
  filedStatus: boolean;
  refundStatus: string;
  natureOfWork: NatureOfWork | string;
  employmentType?: string;
  bankDetails?: BankDetails;
  filedReturns?: ParsedMultiAyReturnRow[];
}

export type ItEmailType =
  | 'ITR_FILED'
  | 'ITR_VERIFIED'
  | 'INTIMATION_143_1'
  | 'REFUND_ISSUED'
  | 'OTHER';

export interface ParsedItEmailResult {
  emailType: ItEmailType;
  pan: string;
  assesseeName: string;
  fatherName: string;
  dob: string;
  address: string;
  mobile: string;
  email: string;
  category: string;
  itrForm: string;
  assessmentYear: string;
  acknowledgementNo: string;
  eventDate: string;
  refundStatus: RefundStatus | string;
  hasPdfAttachment: boolean;
}

export interface ParsedAuditFormData {
  pan: string;
  legalName: string;
  formType: string;
  assessmentYear: string;
  fy: string;
  acknowledgementNo: string;
  filingDate: string;
  caName: string;
  udin: string;
  auditFiled: boolean;
}

export interface ParsedMultiFyFormRow {
  assessmentYear: string;
  fy: string;
  formType: string;
  acknowledgementNo: string;
  filingDate: string;
  status: string;
}

export function ayToFy(ay: string): string;
export function parseItAuditFormText(rawText: string, fileName?: string): ParsedAuditFormData;
export function parseItFiledFormsMultiFy(rawText: string): ParsedMultiFyFormRow[];
export function stripItHtmlToText(raw: string): string;
export function buildItPdfPasswordCandidates(pan?: string, dob?: string): string[];
export function inferItCategoryFromPan(pan: string): string;
export function inferNatureAndEmploymentFromItr(
  itrForm?: string,
  contextText?: string,
  category?: string
): { natureOfWork: string; employmentType: string };
export function normalizeItDateToISO(rawDate: string): string;
export function normalizeAssessmentYear(rawAy: string): string;
export function extractPan(rawText: string): string;
export function extractItrForm(rawText: string): string;
export function extractAssessmentYear(rawText: string): string;
export function extractAadhaarLinkStatus(rawText: string): {
  aadhaarLinked?: boolean;
  aadhaarStatus: string;
  aadhaarNumber: string;
};
export function parseItrDocumentText(rawText: string): ParsedItDocumentData;
export function parseItFiledReturnsMultiAy(rawText: string): ParsedMultiAyReturnRow[];
export function parseItPrefillOrItrJson(jsonObj: any): ParsedItDocumentData;
export function parseItEmailMessage(params: {
  subject?: string;
  bodyText?: string;
  bodyHtml?: string;
  from?: string;
  dateHeader?: string;
  internalDate?: number;
  attachments?: Array<{ filename?: string; mimeType?: string }>;
}): ParsedItEmailResult;
