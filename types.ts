
export interface Message {
  id: string;
  sender: string;
  content: string;
  timestamp: number;
}

export interface MetricData {
  label: string;
  value: number;
  trend: 'up' | 'down' | 'stable';
}

export interface UISettings {
  fontSize: number; // in px, default 16 (13-22)
  fontStyle: 'sans' | 'serif' | 'mono' | 'rounded' | 'condensed' | 'slab';
  themeColor: 'indigo' | 'emerald' | 'blue' | 'violet' | 'slate' | 'amber' | 'rose' | 'teal';
  themeMode: 'light' | 'dark' | 'parchment' | 'glass' | 'neo';
  compactMode?: boolean;
}

export interface User {
  id: string;
  username: string;
  user_id: string;
  email_id: string;
  mobile_no?: string;
  firm_name?: string | null;
  gstn?: string | null;
  status: 'online' | 'away' | 'offline';
  avatar?: string; // base64 string for DP
  uiSettings?: UISettings;
}

export type ActiveView = string;

export type ClientStatus = 'Active' | 'Active Filing' | 'Litigation' | 'Consulting' | 'Suspended' | 'Inactive';
export type GstStatus = 'Active' | 'Suspended' | 'Closed' | 'Cancelled';
export type GstRegType = 'Regular' | 'Composition';
export type GstFilingFreq = 'Monthly' | 'Quarterly';
export type ConstitutionType = 'Proprietorship' | 'Partnership' | 'HUF' | 'Company' | 'Trust' | 'Society' | 'Other';
export type JurisdictionType = 'Center' | 'State';

export interface GSTFilingHistoryEntry {
  id?: string;
  regType: GstRegType;      // 'Regular' | 'Composition'
  filingFreq: GstFilingFreq; // 'Monthly' | 'Quarterly'
  startDate: string;        // YYYY-MM-DD
  endDate?: string;         // YYYY-MM-DD (empty/undefined means current / ongoing)
}

export interface Stakeholder {
  id: string;
  name: string;
  mobile: string;
  pan: string;
  email?: string;
  itPassword?: string;
  address?: string;
  dob?: string;
  designation?: string;
}

export interface GstFyTurnoverInfo {
  fy: string;
  amount?: number;
  slab?: string;
  exceeds2Cr?: boolean;
  exceeds5Cr?: boolean;
  source?: string;
  fetchedAt?: string;
}

export interface GSTProfile {
  gstin: string;
  pan?: string;
  username: string;
  password?: string;
  gstStatus: GstStatus;
  regDate: string;
  cancelDate?: string;
  regType: GstRegType;
  filingFreq: GstFilingFreq;
  constitution: ConstitutionType;
  stakeholders: Stakeholder[];
  accountantName?: string;
  accountantMobile?: string;
  address?: string;
  jurisdictionType?: JurisdictionType;
  sector?: string;
  range?: string;
  rawStateJurisdiction?: string;
  rawCentreJurisdiction?: string;
  ewayBillId?: string;
  ewayBillPass?: string;
  gstatId?: string;
  gstatPass?: string;
  gstCertificate?: string;
  gstCertificateName?: string;
  gstCertificateDriveId?: string;
  gstCertificateDriveUrl?: string;
  gstCertificateGmailId?: string;
  gstCertificateGmailUrl?: string;
  gstCertificateGmailAccount?: string;
  gstCertificateSavedAt?: string;
  lastNoticeSyncDate?: string;
  lastNoticeSyncAt?: string;
  lastNoticeSyncSummary?: string;
  lastAppealSyncDate?: string;
  lastAppealSyncAt?: string;
  filingRangeSummary?: string;
  dob?: string;
  doi?: string;
  filingHistory?: GSTFilingHistoryEntry[];
  aggregateTurnoverSlab?: string;
  fyTurnovers?: Record<string, GstFyTurnoverInfo>;
}

export type RefundStatus = 'Pending' | 'Processed' | 'Issued' | 'Adjusted' | 'Rejected' | 'N/A';

export type NatureOfWork =
  | 'Salaried'
  | 'Business'
  | 'Profession'
  | 'Business/Profession'
  | 'House Property'
  | 'Capital Gain'
  | 'Capital Gains'
  | 'Other Sources'
  | 'Others';

export interface ITProfile {
  pan: string;
  category: string;
  username: string;
  password?: string;
  tracesPassword?: string;
  fatherName?: string;
  dob?: string;
  aadhaarLinked?: boolean;
  aadhaarStatus?: 'Linked' | 'Not Linked' | 'Pending' | 'Unknown';
  aadhaarNumber?: string;
  natureOfWork?: NatureOfWork;
  employmentType?: string;
  businessName?: string;
  itrFiled?: 'ITR-1' | 'ITR-2' | 'ITR-3' | 'ITR-4' | 'ITR-5' | 'ITR-6' | 'ITR-7' | 'N/A';
  advisoryWork?: {
    itrFiling: boolean;
    taxAudit: boolean;
    balanceSheet: boolean;
    appeals: boolean;
  };
  fileType?: string;
  auditApplicable?: boolean;
  stakeholders?: Stakeholder[];
  lastSyncAt?: string;
}

export interface BankDetails {
  accountName?: string;
  bankName: string;
  accountNo: string;
  ifsc: string;
}

export interface Client {
  id: string;
  legalName: string;
  tradeName: string;
  mobile: string;
  email: string;
  pan?: string;
  address?: string; // Client address
  dob?: string;
  doi?: string;
  status: ClientStatus;
  gstProfile?: GSTProfile;
  itProfile?: ITProfile;
  bankDetails?: BankDetails;
  remarks?: string;
  createdAt: number;
  services?: string[];
  filingHistory?: GSTFilingHistoryEntry[];
}

export interface InvoiceLineItem {
  id: string;
  period?: string;
  month?: string;
  hsn?: string;
  description: string;
  quantity: number;
  rate: number;
  taxRate: number;
  amount: number;
}

export interface InvoiceRecord {
  id: string;
  clientId: string;
  clientName: string;
  clientTradeName?: string;
  clientGstin?: string;
  invoiceNo: string;
  invoiceType?: 'Tax Invoice' | 'Bill of Supply';
  date: string;
  dueDate: string;
  items: InvoiceLineItem[];
  subTotal: number;
  totalTax: number;
  totalAmount: number;
  amountPaid?: number;
  balanceDue?: number;
  discount?: number;
  status: 'Draft' | 'Sent' | 'Paid' | 'Overdue' | 'Cancelled' | 'Partial';
  paymentMode?: string;
  paymentDate?: string;
  miscMobile?: string;
  miscAddress?: string;
  isMiscClient?: boolean;
  billingUnitType?: 'quantity' | 'month' | 'both';
  showQuantity?: boolean;
  sourceScope?: string;
  sourcePeriodKey?: string;
}

export interface InvoiceSettings {
  firmName: string;
  designation?: string;
  professionType?: 'CA' | 'Advocate';
  registrationNo?: string;
  firmServices?: string;
  firmAddress: string;
  firmMobile: string;
  firmEmail: string;
  firmGstin: string;
  defaultInvoiceType?: 'Tax Invoice' | 'Bill of Supply';
  accountName?: string;
  bankName: string;
  accountNo: string;
  ifsc: string;
  upiId: string;
  invoicePrefix: string;
  terms: string;
  isGstEnabled: boolean;
  firmLogo?: string;
  firmSignature?: string;
  watermark?: string;
  whatsappNumber?: string;
}

export interface PaymentRecord {
  id: string;
  clientId: string;
  clientName: string;
  clientTradeName?: string;
  clientGstin?: string;
  invoiceNo?: string;
  invoiceDate?: string;
  date: string;
  amount: number;
  discount?: number;
  mode: 'Cash' | 'Bank Transfer' | 'Cheque' | 'UPI' | 'Online';
  referenceNo?: string;
  originalItems?: InvoiceLineItem[];
  chequeNo?: string;
}

export type LitigationCategory = 'Notice' | 'Appeal' | 'Tribunal' | 'HighCourt';
export type LitigationStatus = 'Pending' | 'Filed' | 'Drop' | 'Demand';

export interface LitigationRecord {
  id: string;
  clientId: string;
  clientName: string;
  category: LitigationCategory;
  status: LitigationStatus;
  formType?: string;
  referenceNo: string;
  din?: string;
  arn?: string;
  filingNo?: string;
  caseNo?: string;
  section: string;
  taxPeriod?: string;
  issuingAuthority?: string;
  issuedDate: string;
  dueDate: string;
  filedDate?: string;
  replyReferenceNo?: string;
  orderDate?: string;
  taxAmount?: number;
  interestAmount?: number;
  penaltyAmount?: number;
  totalDemandAmount?: number;
  preDepositAmount?: number;
  remarks?: string;
  isReissued?: boolean;
  previousNoticeRef?: string;
  previousNoticeSection?: string;
  isDemandPaid?: boolean;
  hearingDate?: string;
  oioRefNo?: string;
  oioDate?: string;
  aioRefNo?: string;
  aioArn?: string;
  aioDate?: string;
  priorNoticeDate?: string;
  priorNoticeDueDate?: string;
  priorReplyDate?: string;
  priorReplyRef?: string;
  appealFiledDate?: string;
  appealOrderDate?: string;
  challengedInAppeal?: boolean;
  appealStatus?: LitigationStatus;
  tioRefNo?: string;
  tioDate?: string;
  caseHistory?: string;
  isCalendarSynced?: boolean;
  activeDocType?: 'Notice' | 'Order';
  activeDocData?: string;
  activeDocName?: string;
  activeDocDriveId?: string;
  activeDocDriveUrl?: string;
  activeDocGmailId?: string;
  activeDocGmailUrl?: string;
  activeDocGmailAccount?: string;
  activeDocSavedAt?: string;
  noticeDocClearedForOrder?: boolean;
  caseId?: string;
  demandId?: string;
  intimationDocData?: string;
  intimationDocName?: string;
  noticeDocData?: string;
  noticeDocName?: string;
  replyDocData?: string;
  replyDocName?: string;
  orderDocData?: string;
  orderDocName?: string;
  portalDocuments?: Array<{
    tab: 'Intimation' | 'Notice' | 'Reply' | 'Order' | 'Hearing' | 'Appeal' | 'Rectification';
    title: string;
    refNo?: string;
    date?: string;
    fileName?: string;
    dataUrl?: string;
    driveId?: string;
    driveUrl?: string;
    textSummary?: string;
  }>;
  portalLastEventDate?: string;
  portalStatus?: string;
  multiAttachmentSynced?: boolean;
}

export type GSTRegistrationType = 'New Registration' | 'Amendment' | 'Cancellation';
export type GSTRegistrationStatus =
  | 'Pending'
  | 'Data Requested'
  | 'In Progress'
  | 'TRN Generated'
  | 'ARN Generated'
  | 'Query Raised'
  | 'Reply Filed'
  | 'Completed'
  | 'Rejected';

export interface GSTRegistrationRecord {
  id: string;
  clientId?: string;
  clientName: string;
  mobile: string;
  appType: GSTRegistrationType;
  status: GSTRegistrationStatus;
  appDate: string;
  trn?: string;
  arn: string;
  gstin?: string;
  dueDate?: string;
  queryDetails?: string;
  completionDate?: string;
  remarks?: string;
  sourceMailId?: string;
}

export type FoodLicenseType = 'FSSAI Basic Registration' | 'State License' | 'Central License';
export type FoodLicenseStatus = 'Pending' | 'Applied' | 'Completed' | 'Rejected';

export interface FoodLicenseRecord {
  id: string;
  clientName: string;
  tradeName?: string;
  legalName?: string;
  mobile: string;
  licenseType: FoodLicenseType;
  status: FoodLicenseStatus;
  appDate: string;
  licenseNo: string;
  password?: string;
  expiryDate?: string;
  dueDate?: string;
  remarks?: string;
}

export type MSMERegistrationStatus = 'Pending' | 'In Progress' | 'Completed' | 'Failed';

export interface MSMERegistrationRecord {
  id: string;
  clientName: string;
  mobile: string;
  email?: string;
  regType: string;
  status: MSMERegistrationStatus;
  appDate: string;
  udyamNumber: string;
  remarks?: string;
}

export type MiscWorkStatus = 'Pending' | 'In Progress' | 'Completed' | 'On Hold';

export interface MiscWorkRecord {
  id: string;
  clientName: string;
  mobile: string;
  description: string;
  workType?: string;
  status: MiscWorkStatus;
  priority?: 'High' | 'Medium' | 'Low';
  assignedTo: string;
  startDate: string;
  dueDate?: string;
  targetDate?: string;
  completionDate?: string;
  gstin?: string;
  sourceMailId?: string;
  remarks?: string;
}

export type PortalCategory = 
  | 'GST Portal' 
  | 'Income Tax' 
  | 'GSTAT Portal' 
  | 'E-Way Bill / E-Invoice' 
  | 'TRACES / TDS' 
  | 'FSSAI / Food' 
  | 'MSME / Udyam' 
  | 'MCA / ROC V3' 
  | 'ICEGATE / Customs' 
  | 'DGFT' 
  | 'PF & ESIC' 
  | 'App User Credential'
  | 'Other';

export interface PortalCredentialRecord {
  id: string;
  clientId?: string;
  clientName: string;
  category: PortalCategory;
  identifier: string;
  username: string;
  password?: string;
  portalUrl?: string;
  associatedMobile?: string;
  associatedEmail?: string;
  securityKey?: string;
  remarks?: string;
  updatedAt?: number;
}

export interface GstLookupMappedData {
  gstin: string;
  pan: string;
  legalName: string;
  tradeName: string;
  constitution: ConstitutionType;
  rawConstitution?: string;
  gstStatus: GstStatus;
  rawStatus?: string;
  regType: GstRegType;
  rawTaxpayerType?: string;
  filingFreq?: GstFilingFreq;
  regDate: string;
  cancelDate: string;
  address: string;
  sector: string;
  range: string;
  rawStateJurisdiction?: string;
  rawCentreJurisdiction?: string;
  jurisdictionType: JurisdictionType;
  einvoiceStatus?: string;
  aggregateTurnoverSlab?: string;
  nba?: string[];
}

export interface GstReturnEntry {
  rtntype: string;
  period: string;
  periodType: 'month' | 'quarter' | 'annual';
  fy: string;
  status: string;
  isFiled: boolean;
  dof?: string;
  arn?: string;
  mof?: string;
}

export interface GstReturnPeriodStatus {
  filed: boolean;
  dof?: string;
  arn?: string;
  status: string;
}

export interface GstReturnLookupResult {
  gstin: string;
  fy: string;
  portalFy: string;
  noRecords?: boolean;
  records: GstReturnEntry[];
  monthly: {
    GSTR1: Record<string, GstReturnPeriodStatus>;
    GSTR3B: Record<string, GstReturnPeriodStatus>;
  };
  quarterly: {
    GSTR1: Record<string, GstReturnPeriodStatus>;
    GSTR3B: Record<string, GstReturnPeriodStatus>;
    CMP08: Record<string, GstReturnPeriodStatus>;
  };
  annual: {
    GSTR4?: GstReturnPeriodStatus;
    GSTR9?: GstReturnPeriodStatus;
    GSTR9C?: GstReturnPeriodStatus;
  };
}

export interface GoogleVaultSettings {
  archiveEmail: string;
  driveEmail?: string;
  driveConnectedEmail?: string;
  driveFolderName: string;
  noticeDriveFolderName?: string;
  autoSaveToDrive: boolean;
  autoSendToGmail: boolean;
  sendDriveShareEmail?: boolean;
  connectedEmail?: string;
  monitoredEmail?: string;
  monitorSenderFilter?: string;
  monitorLookbackDays?: number;
  autoSyncReturnMails?: boolean;
  autoSyncNewNotices?: boolean;
  autoDownloadMailPdfs?: boolean;
  autoBackgroundMailWatch?: boolean;
  autoHideFiledChallans?: boolean;
  lastMailCheckedAt?: number;
  lastMailCheckedEmail?: string;
  mailWebhookToken?: string;
  lastWebhookSyncAt?: string;
  lastWebhookSummary?: string;
}

