import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const require = createRequire(path.join(rootDir, 'package.json'));
const { jsPDF } = require('jspdf');

import {
  addMonthsToIsoDate,
  buildGstMailSemanticKey,
  buildGstr10CancellationWorkTask,
  buildIncrementalGmailDateFilter,
  buildLitigationEmailMergedRecord,
  buildReturnLogSemanticKey,
  cleanDailyReturnFiledLogs,
  computeGstr9EnrollmentPlan,
  dedupeReturnChallanLogList,
  evaluateFyTurnoverApplicability,
  extractGstEmailPeriod,
  formatInrTurnoverCompact,
  getClientEligibleTurnoverFys,
  makeGstr9FyConfigKey,
  mergeContiguousHistory,
  normalizeGstFinancialYear,
  parseGstEmailMessage,
  parseGstJurisdiction,
  parseGstTurnoverFromPortalText,
  parseLitigationDocumentText,
  resolveFyTurnoverEligibility,
  resolveGstRegistrationSyncUpsert,
  resolveLitigationEmailSyncPlan,
  shouldRunAppOpenMailWatch,
} from '../shared/gstPortalParser.js';
import {
  buildGoogleAppsScriptSource,
  CLOUD_MAIL_QUEUE_KEY,
  processWebhookMessagesForTenant,
} from '../backend/src/controllers/gstMailWebhook.controller.js';
import {
  buildAppealReliefRemark,
  buildLitigationDeadlineAlertMessage,
  buildParentNoticeAppealReliefPatch,
  calculateStatutoryAppealPreDeposit,
  computeDueDateDaysLeft,
  findExistingLitigationInvoice,
  findLinkedParentNoticeForAppeal,
  getDefaultLitigationBillingRules,
  mergeLitigationBillingRules,
} from '../shared/litigationHelpers.js';
import { mapReturnFilingDetails, parseLitigationPdf } from '../backend/src/controllers/gst.controller.js';
import {
  ayToFy,
  buildItPdfPasswordCandidates,
  extractAadhaarLinkStatus,
  inferItCategoryFromPan,
  inferNatureAndEmploymentFromItr,
  parseItAuditFormText,
  parseItFiledFormsMultiFy,
  parseItFiledReturnsMultiAy,
  parseItrDocumentText,
  parseItPrefillOrItrJson,
  parseItEmailMessage,
  stripItHtmlToText,
} from '../shared/itPortalParser.js';
import { normalizeItSyncPayload, parseItrDocumentPdf } from '../backend/src/controllers/it.controller.js';
import {
  downloadGstExtensionBundle,
  normalizeGstLoginExtraction,
  normalizeGstSyncPayload,
  resolveBrowserExecutable,
} from '../backend/src/controllers/gstLogin.controller.js';
import {
  normalizeGstNoticesSyncPayload,
  reconcilePortalNoticeCases,
} from '../backend/src/controllers/gstNoticeSync.controller.js';
import {
  buildChromeExtensionZipBuffer,
  collectChromeExtensionZipEntries,
  crc32,
} from '../shared/extensionZipBuilder.js';

// --- 1. GST Litigation Parser Tests (Notice DRC-01, DRC-07 Order, DRC-05 Drop, APL-01) ---
const drc01Text = `
FORM GST DRC-01
[See rule 100(2) & 142(1)(a)]
Show Cause Notice under section 73 of CGST Act
Reference No: ZD2703241234567
CBIC-DIN: 20240356YY000000999A
ARN: AA2703240011223
GSTIN: 27ABCDE1234F1Z5
Legal/Trade Name: M/S ACME TRADERS PRIVATE LIMITED
Tax Period: 2022-23
Issued By: Assistant Commissioner, Mumbai East Division III
Date of Issue: 15/03/2024
Due Date for Reply: 14/04/2024
Date of Personal Hearing: 22/04/2024
Tax: 1,50,000.00 Interest: 27,000.00 Penalty: 15,000.00 Total Demand: 1,92,000.00
`;
const parsedNotice = parseLitigationDocumentText(drc01Text, 'Notice');
assert.equal(parsedNotice.gstin, '27ABCDE1234F1Z5');
assert.equal(parsedNotice.docKind, 'Notice');
assert.equal(parsedNotice.formType, 'DRC-01');
assert.equal(parsedNotice.referenceNo, 'ZD2703241234567');
assert.equal(parsedNotice.din, '20240356YY000000999A');
assert.equal(parsedNotice.arn, 'AA2703240011223');
assert.equal(parsedNotice.section, '73');
assert.equal(parsedNotice.taxPeriod, '2022-23');
assert.equal(parsedNotice.issuedDate, '2024-03-15');
assert.equal(parsedNotice.dueDate, '2024-04-14');
assert.equal(parsedNotice.hearingDate, '2024-04-22');
assert.equal(parsedNotice.taxAmount, 150000);
assert.equal(parsedNotice.interestAmount, 27000);
assert.equal(parsedNotice.penaltyAmount, 15000);
assert.equal(parsedNotice.totalDemandAmount, 192000);
assert.equal(parsedNotice.suggestedStatus, 'Pending');

const drc07Text = `
FORM GST DRC-07
Summary of the Order
Order Reference No: ZD2706249876543
CBIC DIN: 20240656YY000088881B
GSTIN: 27ABCDE1234F1Z5
Order Date: 25/06/2024
Proceedings u/s 73 for FY 2022-23
Total Demand Confirmed: Rs. 1,92,000
`;
const parsedOrder = parseLitigationDocumentText(drc07Text, 'Notice');
assert.equal(parsedOrder.docKind, 'Order');
assert.equal(parsedOrder.formType, 'DRC-07');
assert.equal(parsedOrder.referenceNo, 'ZD2706249876543');
assert.equal(parsedOrder.din, '20240656YY000088881B');
assert.equal(parsedOrder.orderDate, '2024-06-25');
assert.equal(parsedOrder.totalDemandAmount, 192000);
assert.equal(parsedOrder.suggestedStatus, 'Demand');

const dropText = `
FORM GST DRC-05
Intimation of conclusion of proceedings
Reference No: ZD2705240001112
Order Date: 12-05-2024
proceedings dropped without any demand.
`;
const parsedDrop = parseLitigationDocumentText(dropText, 'Notice');
assert.equal(parsedDrop.docKind, 'Order');
assert.equal(parsedDrop.formType, 'DRC-05');
assert.equal(parsedDrop.suggestedStatus, 'Drop');

const apl01Text = `
FORM GST APL-01
Appeal to Appellate Authority under Section 107
ARN: MA2708240004321
Order-in-Original No: ZD2706249876543
OIO Date: 25/06/2024
Date of Filing: 20/08/2024
Tax Period: 2022-23
Pre-deposit Paid: Rs. 15,000.00
`;
const parsedAppeal = parseLitigationDocumentText(apl01Text, 'Appeal');
assert.equal(parsedAppeal.formType, 'APL-01');
assert.equal(parsedAppeal.arn, 'MA2708240004321');
assert.equal(parsedAppeal.oioRefNo, 'ZD2706249876543');
assert.equal(parsedAppeal.oioDate, '2024-06-25');
assert.equal(parsedAppeal.filedDate, '2024-08-20');
assert.equal(parsedAppeal.preDepositAmount, 15000);
assert.equal(parsedAppeal.suggestedStatus, 'Filed');

// --- 2. jsPDF -> parseLitigationPdf Round-Trip Test ---
const doc = new jsPDF();
doc.setFontSize(11);
[
  'FORM GST DRC-07',
  'Summary of the Order',
  'GSTIN: 27ABCDE1234F1Z5',
  'Reference No: ZD2709245556667',
  'ARN: AA2709245556667',
  'CBIC-DIN: 20240956ZZ000011223C',
  'Tax Period: 2023-24',
  'Order Date: 10/09/2024',
  'Tax: 50000 Interest: 5000 Penalty: 5000 Total Demand: 60000',
].forEach((line, i) => doc.text(line, 15, 20 + i * 8));

const pdfDataUri = doc.output('datauristring');
let capturedStatus = 0;
let capturedBody = null;
const mockRes = {
  status(code) {
    capturedStatus = code;
    return {
      json(payload) {
        capturedBody = payload;
        return payload;
      },
    };
  },
};

await parseLitigationPdf({ body: { base64: pdfDataUri, category: 'Notice' } }, mockRes);
assert.equal(capturedStatus, 200);
assert.equal(capturedBody.parsed.docKind, 'Order');
assert.equal(capturedBody.parsed.formType, 'DRC-07');
assert.equal(capturedBody.parsed.referenceNo, 'ZD2709245556667');
assert.equal(capturedBody.parsed.totalDemandAmount, 60000);

// --- 3. Gmail Parser Tests (Returns, Challan Paid, Notice, Reply, Order) ---
const pJan = extractGstEmailPeriod('GSTR-3B for January, 2026 (012026)');
assert.equal(pJan.fy, '2025-26');
assert.equal(pJan.monthName, 'January');
assert.equal(pJan.quarterLabel, 'January-March (Q4)');

const pApr = extractGstEmailPeriod('GSTR-1 for Apr-2026');
assert.equal(pApr.fy, '2026-27');
assert.equal(pApr.monthName, 'April');
assert.equal(pApr.quarterLabel, 'April-June (Q1)');

const r3bMail = parseGstEmailMessage({
  subject: 'Filing of Form GSTR-3B for the return period Jan-2026',
  bodyText:
    'Dear M/s ACME TRADERS, Your return Form GSTR-3B for GSTIN 27ABCDE1234F1Z5 for the tax period January 2026 has been successfully filed on 20/02/2026 with ARN AA2702260123456.',
});
assert.equal(r3bMail.emailType, 'RETURN_FILED');
assert.equal(r3bMail.returnType, 'GSTR-3B');
assert.equal(r3bMail.fy, '2025-26');
assert.equal(r3bMail.monthName, 'January');

const cmpMail = parseGstEmailMessage({
  subject: 'Form CMP-08 for Q3 (Oct-Dec 2025) filed successfully',
  bodyText: 'GSTIN: 27ABCDE1234F1Z5 CMP-08 successfully filed with ARN AA2701269998887 on 18/01/2026.',
});
assert.equal(cmpMail.emailType, 'RETURN_FILED');
assert.equal(cmpMail.returnType, 'CMP-08');
assert.equal(cmpMail.fy, '2025-26');

const challanMail = parseGstEmailMessage({
  subject: 'Challan Payment Confirmation - GST Portal',
  bodyText:
    'Payment of Rs. 45,000.00 against CPIN 26022700123456 for GSTIN 27ABCDE1234F1Z5 tax period Feb-2026 has been credited.',
});
assert.equal(challanMail.emailType, 'CHALLAN_PAID');
assert.equal(challanMail.cpin, '26022700123456');
assert.equal(challanMail.challanAmount, 45000);
assert.equal(challanMail.fy, '2025-26');

const noticeMail = parseGstEmailMessage({
  subject: 'Intimation of Show Cause Notice (FORM GST DRC-01) issued',
  bodyText:
    'GSTIN: 27ABCDE1234F1Z5 Reference No: ZD2703261234567 Show Cause Notice under section 73 for FY 2023-24 issued on 10/03/2026. Due Date: 09/04/2026.',
});
assert.equal(noticeMail.emailType, 'NOTICE_ISSUED');
assert.equal(noticeMail.litigationData?.formType, 'DRC-01');

const orderMail = parseGstEmailMessage({
  subject: 'Summary of Order in Form GST DRC-07 issued',
  bodyText:
    'GSTIN: 27ABCDE1234F1Z5 Order Reference No: ZD2703261234567 CBIC-DIN: 20260556YY000011223A Order Date: 15/05/2026 Total Demand Confirmed: Rs. 1,92,000',
});
assert.equal(orderMail.emailType, 'ORDER_PASSED');
assert.equal(orderMail.litigationData?.totalDemandAmount, 192000);

// --- 4. Repository Sanity Checks (4-state Challan Paid & Dynamic Deadlines) ---
const monthlyLogicSrc = fs.readFileSync(
  path.join(rootDir, 'pages/Compliance/GSTReturn/filinglogic/MonthlyFilingLogic.tsx'),
  'utf8'
);
assert.match(monthlyLogicSrc, /'Challan Paid'/);
assert.match(monthlyLogicSrc, /nextReturnChallanStatus/);

const statutorySrc = fs.readFileSync(
  path.join(rootDir, 'services/statutoryDeadlines.ts'),
  'utf8'
);
assert.match(statutorySrc, /getStatutoryFinancialYears/);
assert.doesNotMatch(statutorySrc, /const DEFAULT_YEARS = \['2024-2025', '2025-2026'\]/);

// --- 5. Income Tax Auto-Fetch & Return Sync Tests ---
assert.equal(inferItCategoryFromPan('AAATC1234F'), 'Trust');
assert.equal(inferItCategoryFromPan('ABCPK1234F'), 'Individual');
assert.equal(inferItCategoryFromPan('AABHF1234C'), 'HUF');
assert.equal(inferItCategoryFromPan('AABFA1234R'), 'Firm');
assert.equal(inferItCategoryFromPan('AAACC1234D'), 'Company');

const itrvText = `
INDIAN INCOME TAX RETURN ACKNOWLEDGEMENT
Assessment Year: 2025-26
PAN: ABCPK1234F
Name of Assessee: ROHAN KUMAR SHARMA
Father's Name: MAHESH KUMAR SHARMA
Date of Birth: 15/08/1990
Address: 42 MG ROAD, LUCKNOW, UTTAR PRADESH - 226001
Mobile No: 9876543210
Email: rohan.sharma@example.com
Form Number: ITR-4 (Sugam)
Acknowledgement No: 123456789012345
Date of Submission: 28/07/2025
`;
const parsedItrv = parseItrDocumentText(itrvText);
assert.equal(parsedItrv.pan, 'ABCPK1234F');
assert.equal(parsedItrv.category, 'Individual');
assert.equal(parsedItrv.legalName, 'ROHAN KUMAR SHARMA');
assert.equal(parsedItrv.fatherName, 'MAHESH KUMAR SHARMA');
assert.equal(parsedItrv.dob, '1990-08-15');
assert.equal(parsedItrv.mobile, '9876543210');
assert.equal(parsedItrv.email, 'rohan.sharma@example.com');
assert.equal(parsedItrv.itrForm, 'ITR-4');
assert.equal(parsedItrv.assessmentYear, '2025-26');
assert.equal(parsedItrv.acknowledgementNo, '123456789012345');
assert.equal(parsedItrv.filingDate, '2025-07-28');
assert.equal(parsedItrv.filedStatus, true);

const itPrefillJson = {
  ITR: {
    ITR1: {
      Form_ITR1: {
        FormName: 'ITR-1',
        AssessmentYear: '2026',
      },
      PersonalInfo: {
        AssesseeName: { FirstName: 'PRIYA', MiddleName: 'R', SurNameOrOrgName: 'VERMA' },
        PAN: 'ABCPV9876K',
        DOB: '1994-03-11',
        FatherName: 'RAJESH VERMA',
        Address: {
          ResidenceNo: '101',
          RoadOrStreet: 'Station Road',
          CityOrTownOrDistrict: 'Kanpur',
          PinCode: '208001',
          MobileNo: '9811223344',
          EmailAddress: 'priya@example.in',
        },
      },
      FilingStatus: {
        AcknowledgementNo: '998877665544332',
        OrigRetFiledDate: '2026-07-22',
      },
      Refund: {
        BankAccountDtls: {
          BankName: 'STATE BANK OF INDIA',
          BankAccountNo: '30112233445',
          IFSCCode: 'SBIN0001234',
        },
      },
    },
  },
};
const parsedJson = parseItPrefillOrItrJson(itPrefillJson);
assert.equal(parsedJson.pan, 'ABCPV9876K');
assert.equal(parsedJson.legalName, 'PRIYA R VERMA');
assert.equal(parsedJson.fatherName, 'RAJESH VERMA');
assert.equal(parsedJson.dob, '1994-03-11');
assert.equal(parsedJson.mobile, '9811223344');
assert.equal(parsedJson.email, 'priya@example.in');
assert.equal(parsedJson.itrForm, 'ITR-1');
assert.equal(parsedJson.assessmentYear, '2026-27');
assert.equal(parsedJson.acknowledgementNo, '998877665544332');
assert.equal(parsedJson.bankDetails?.bankName, 'STATE BANK OF INDIA');
assert.equal(parsedJson.bankDetails?.accountNo, '30112233445');
assert.equal(parsedJson.bankDetails?.ifsc, 'SBIN0001234');

const itGmail = parseItEmailMessage({
  from: 'efilingmail@incometax.gov.in',
  subject: 'ITR-V Acknowledgement for AY 2026-27 - PAN ABCPV9876K',
  bodyText:
    'Dear PRIYA R VERMA, Your return ITR-1 for Assessment Year 2026-27 (PAN ABCPV9876K) has been successfully filed with Acknowledgement No: 998877665544332 on 22/07/2026.',
  attachments: [{ filename: 'ABCPV9876K_ITR_V.pdf', mimeType: 'application/pdf' }],
});
assert.equal(itGmail.emailType, 'ITR_FILED');
assert.equal(itGmail.pan, 'ABCPV9876K');
assert.equal(itGmail.itrForm, 'ITR-1');
assert.equal(itGmail.assessmentYear, '2026-27');
assert.equal(itGmail.acknowledgementNo, '998877665544332');
assert.equal(itGmail.eventDate, '2026-07-22');
assert.equal(itGmail.hasPdfAttachment, true);

// Round-trip jsPDF -> parseItrDocumentPdf controller test
const itDoc = new jsPDF();
itDoc.setFontSize(11);
[
  'INDIAN INCOME TAX RETURN ACKNOWLEDGEMENT',
  'Assessment Year: 2026-27',
  'PAN: AABFA1234R',
  'Name of Assessee: APEX TRADERS LLP',
  'Form Number: ITR-5',
  'Acknowledgement No: 555666777888999',
  'Date of Submission: 14/09/2026',
].forEach((line, i) => itDoc.text(line, 15, 20 + i * 8));

let itStatus = 0;
let itBody = null;
await parseItrDocumentPdf(
  { body: { base64: itDoc.output('datauristring') } },
  {
    status(code) {
      itStatus = code;
      return {
        json(payload) {
          itBody = payload;
          return payload;
        },
      };
    },
  }
);
assert.equal(itStatus, 200);
assert.equal(itBody.parsed.pan, 'AABFA1234R');
assert.equal(itBody.parsed.category, 'Firm');
assert.equal(itBody.parsed.assessmentYear, '2026-27');
assert.equal(itBody.parsed.acknowledgementNo, '555666777888999');

// Multi-AY Portal HTML & Copy/Paste + PAN+DOB PDF Password Candidates Tests
const portalHtmlSample = `
  <html><body>
    <div>Assessee Name: ROHIT SHARMA | PAN: ABCDE1234F</div>
    <table>
      <tr><td>2026-27</td><td>ITR-3</td><td>778899001122334</td><td>28/07/2026</td><td>Processed with Refund</td></tr>
      <tr><td>2025-26</td><td>ITR-1</td><td>665544332211009</td><td>15/07/2025</td><td>Refund Issued</td></tr>
    </table>
  </body></html>
`;
const strippedPortal = stripItHtmlToText(portalHtmlSample);
assert.match(strippedPortal, /ROHIT SHARMA/);
const multiAyRows = parseItFiledReturnsMultiAy(portalHtmlSample);
assert.equal(multiAyRows.length, 2);
assert.equal(multiAyRows[0].assessmentYear, '2026-27');
assert.equal(multiAyRows[0].itrForm, 'ITR-3');
assert.equal(multiAyRows[0].acknowledgementNo, '778899001122334');
assert.equal(multiAyRows[0].filingDate, '2026-07-28');
assert.equal(multiAyRows[1].assessmentYear, '2025-26');
assert.equal(multiAyRows[1].refundStatus, 'Issued');

const pwdCandidates = buildItPdfPasswordCandidates('ABCDE1234F', '1990-08-15');
assert.ok(pwdCandidates.includes('abcde1234f15081990'));

const returnBillingSrc = fs.readFileSync(path.join(rootDir, 'services/returnBillingService.ts'), 'utf8');
assert.match(returnBillingSrc, /clientify_return_billing_rules_v1/);
assert.match(returnBillingSrc, /enabled:\s*true/);
assert.match(returnBillingSrc, /isYearlyRetainerCovered/);
assert.match(returnBillingSrc, /findExistingReturnInvoice/);

const itrReturnSrc = fs.readFileSync(path.join(rootDir, 'pages/Compliance/ITAudit/ITRReturn.tsx'), 'utf8');
assert.doesNotMatch(itrReturnSrc, /ReturnBillingToolbarButton/);
assert.match(itrReturnSrc, /ReturnClientBillButton/);
assert.match(itrReturnSrc, /ReturnBillingModal/);
assert.match(itrReturnSrc, /triggerAutoBillOnFiled/);
assert.match(itrReturnSrc, /ITPortalLoginModal/);

const settingsSrc = fs.readFileSync(path.join(rootDir, 'pages/Administration/Setting.tsx'), 'utf8');
assert.match(settingsSrc, /ReturnAutomationSettingsPanel/);
assert.match(settingsSrc, /getGstExtensionBundleUrl/);

// GST Interactive Login Sync & Auto-Extraction Normalization Tests
const browserPath = resolveBrowserExecutable();
assert.equal(typeof browserPath, 'string');

const normalizedGstSync = normalizeGstLoginExtraction(
  {
    viewUser: {
      gstin: '09AABCS1234F1Z5',
      lgnm: 'SHARMA TRADERS PRIVATE LIMITED',
      tradeNam: 'SHARMA TRADERS',
      ctb: 'Private Limited Company',
      dty: 'Regular',
      rgdt: '01/07/2023',
      pradr: {
        addr: {
          bno: '14',
          bnm: 'Kamdhenu Tower',
          st: 'MG Road',
          loc: 'Civil Lines',
          dst: 'Kanpur Nagar',
          stcd: 'Uttar Pradesh',
          pncd: '208001',
        },
      },
    },
    stakeholders: [
      {
        name: 'Amit Sharma',
        designation: 'Director',
        mobile: '9876543210',
        email: 'amit@sharmatraders.in',
        dob: '15/08/1985',
        pan: 'ABCDS1234K',
      },
      {
        name: 'Neha Verma',
        designation: 'Authorized Signatory',
        mobile: '9123456789',
        email: 'neha@sharmatraders.in',
        dob: '20/03/1990',
        pan: 'ABCDE5678P',
      },
    ],
    bankRows: [
      {
        accountNo: '309123456789',
        bankName: '',
        branchAddress: 'MG Road Branch, IFSC: SBIN0001234',
        ifsc: '',
        status: 'S',
      },
    ],
    returnRows: [
      { fy: '2023-24', rtntype: 'CMP-08', taxp: 'Jul-Sep', dof: '18/10/2023', status: 'Filed', arn: 'AA091023001' },
      { fy: '2023-24', rtntype: 'CMP-08', taxp: 'Oct-Dec', dof: '18/01/2024', status: 'Filed', arn: 'AA090124002' },
      { fy: '2024-25', rtntype: 'GSTR3B', taxp: 'April', dof: '18/05/2024', status: 'Filed', arn: 'AA090524001' },
      { fy: '2024-25', rtntype: 'GSTR-1/IFF/GSTR-1A', taxp: 'May', dof: '11/06/2024', status: 'Filed', arn: 'AA090624002' },
    ],
    reg06PdfBase64: 'data:application/pdf;base64,JVBERi0xLjQ=',
    reg06FileName: '09AABCS1234F1Z5_REG06.pdf',
  },
  {}
);

assert.equal(normalizedGstSync.gstin, '09AABCS1234F1Z5');
assert.equal(normalizedGstSync.pan, 'AABCS1234F');
assert.equal(normalizedGstSync.legalName, 'SHARMA TRADERS PRIVATE LIMITED');
assert.equal(normalizedGstSync.tradeName, 'SHARMA TRADERS');
assert.equal(normalizedGstSync.constitution, 'Pvt Ltd');
assert.equal(normalizedGstSync.regDate, '2023-07-01');
assert.equal(normalizedGstSync.regType, 'Regular');
assert.equal(normalizedGstSync.filingFreq, 'Monthly');
assert.equal(normalizedGstSync.mobile, '9876543210');
assert.equal(normalizedGstSync.email, 'amit@sharmatraders.in');
assert.equal(normalizedGstSync.dob, '1985-08-15');
assert.equal(normalizedGstSync.stakeholders.length, 2);
assert.equal(normalizedGstSync.stakeholders[0].dob, '1985-08-15');
assert.equal(normalizedGstSync.bankDetails?.accountNo, '309123456789');
assert.equal(normalizedGstSync.bankDetails?.ifsc, 'SBIN0001234');
assert.equal(normalizedGstSync.bankDetails?.bankName, 'State Bank of India');
assert.equal(normalizedGstSync.meta.hasReg06Pdf, true);
assert.equal(normalizedGstSync.meta.filedFrom, 'July-September (Q2) 2023-24');
assert.equal(normalizedGstSync.meta.filedTo, 'May 2024');
assert.ok(normalizedGstSync.filingHistory.some(h => h.regType === 'Composition'));
assert.ok(normalizedGstSync.filingHistory.some(h => h.regType === 'Regular'));

const gstFormSrc = fs.readFileSync(path.join(rootDir, 'pages/Clientform/GSTClientFormModal.tsx'), 'utf8');
assert.match(gstFormSrc, /GSTInteractiveLoginSyncBox/);

// Chrome Extension Manifest V3 & File Presence Tests
const extDir = path.join(rootDir, 'chrome-extension');
const extManifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
assert.equal(extManifest.manifest_version, 3);
assert.equal(extManifest.background?.service_worker, 'background.js');
assert.equal(extManifest.action?.default_popup, 'popup.html');
for (const relFile of ['background.js', 'content_clientify.js', 'popup.html', 'popup.js', 'icons/icon16.png', 'icons/icon48.png', 'icons/icon128.png']) {
  assert.ok(fs.existsSync(path.join(extDir, relFile)), `Missing extension file: ${relFile}`);
}
const extBgSrc = fs.readFileSync(path.join(extDir, 'background.js'), 'utf8');
assert.match(extBgSrc, /cancelFormEdit/);
assert.match(extBgSrc, /services\.gst\.gov\.in\/services\/logout|a\[href\*="\/services\/logout"\]/);

// POST /api/gst/normalize-sync controller test with real jsPDF REG-06 PDF payload
const regDoc = new jsPDF();
regDoc.text('FORM GST REG-06', 10, 20);
regDoc.text('Registration Number: 07AAACP1234A1Z5', 10, 30);
regDoc.text('1. Legal Name: PATEL ENTERPRISES', 10, 40);
regDoc.text('2. Trade Name, if any: PATEL TRADERS', 10, 50);
regDoc.text('3. Constitution of Business: Proprietorship', 10, 60);
regDoc.text('4. Address of Principal Place of Business: 22 Nehru Place, New Delhi 110019', 10, 70);
regDoc.text('6. Period of Validity: From: 01/04/2021 To: NA', 10, 80);
regDoc.text('7. Type of Registration: Regular', 10, 90);
const regPdfBase64 = regDoc.output('datauristring');

const subDoc = new jsPDF();
subDoc.text('FORM GST REG-01', 10, 20);
subDoc.text('Name: Rajesh Patel', 10, 30);
subDoc.text('Designation / Status: Proprietor', 10, 40);
subDoc.text('Date of Birth (DD/MM/YYYY)   19/07/1988', 10, 50);
subDoc.text('Mobile Number: 9811122233', 10, 60);
subDoc.text('Email Address: rajesh@patel.in', 10, 70);
const subPdfBase64 = subDoc.output('datauristring');

let normStatus = 200;
let normBody = null;
await normalizeGstSyncPayload(
  {
    body: {
      extracted: {
        reg06PdfBase64: regPdfBase64,
        reg06FileName: '07AAACP1234A1Z5_REG06.pdf',
        submissionPdfBase64: subPdfBase64,
        bankRows: [{ accountNo: '501001234567', bankName: 'HDFC Bank', ifsc: 'HDFC0000123', status: 'Validated' }],
      },
      fallbackInput: { gstin: '07AAACP1234A1Z5' },
    },
  },
  {
    status(c) {
      normStatus = c;
      return {
        json(p) {
          normBody = p;
          return p;
        },
      };
    },
    json(p) {
      normBody = p;
      return p;
    },
  }
);
assert.equal(normStatus, 200);
assert.equal(normBody?.data?.gstin, '07AAACP1234A1Z5');
assert.equal(normBody?.data?.legalName, 'PATEL ENTERPRISES');
assert.equal(normBody?.data?.tradeName, 'PATEL TRADERS');
assert.equal(normBody?.data?.constitution, 'Proprietorship');
assert.equal(normBody?.data?.regDate, '2021-04-01');
assert.equal(normBody?.data?.dob, '1988-07-19');
assert.equal(normBody?.data?.mobile, '9811122233');
assert.equal(normBody?.data?.email, 'rajesh@patel.in');
assert.equal(normBody?.data?.bankDetails?.ifsc, 'HDFC0000123');
assert.equal(normBody?.data?.meta?.hasReg06Pdf, true);

// Proprietorship deduplication & mobile-as-name sanitization test
const propSync = normalizeGstLoginExtraction({
  viewUser: {
    gstin: '09AAAPR1234P1Z2',
    lgnm: 'RAJESH KUMAR VERMA',
    tradeNam: 'VERMA ELECTRONICS',
    ctb: 'Proprietorship',
    dty: 'Regular',
    rgdt: '01/04/2020',
  },
  stakeholders: [
    { name: 'Shri Rajesh Kumar Verma', designation: 'Partner', mobile: '9811122233', email: 'rajesh@verma.in' },
    { name: 'RAJESH KUMAR VERMA', designation: 'Authorized Signatory', mobile: '9811122233', email: 'rajesh@verma.in' },
    { name: '9811122233', designation: 'Partner', mobile: '9811122233' },
    { name: 'CA Advisor', designation: 'Tax Professional', mobile: '9999988888' },
  ],
}, {});
assert.equal(propSync.constitution, 'Proprietorship');
assert.equal(propSync.stakeholders.length, 1);
assert.equal(propSync.stakeholders[0].name, 'RAJESH KUMAR VERMA');
assert.equal(propSync.stakeholders[0].designation, 'Proprietor');
assert.equal(propSync.stakeholders[0].mobile, '9811122233');

// Extension bundle ZIP export test
let zipHeaders = {};
let zipPayload = null;
let zipStatus = 200;
await downloadGstExtensionBundle(
  {},
  {
    setHeader(k, v) {
      zipHeaders[k.toLowerCase()] = v;
    },
    status(c) {
      zipStatus = c;
      return {
        json(p) {
          zipPayload = p;
          return p;
        },
        send(b) {
          zipPayload = b;
          return b;
        },
      };
    },
    send(b) {
      zipPayload = b;
      return b;
    },
  }
);
assert.equal(zipStatus, 200);
assert.equal(zipHeaders['content-type'], 'application/zip');
assert.match(String(zipHeaders['content-disposition'] || ''), /clientify-gst-extension\.zip/);
assert.ok(Buffer.isBuffer(zipPayload));
assert.equal(zipPayload.readUInt32LE(0), 0x04034b50); // PK\x03\x04 local file header
assert.ok(zipPayload.toString('utf8').includes('manifest.json'));
assert.ok(zipPayload.toString('utf8').includes('background.js'));
assert.ok(!zipPayload.toString('utf8').includes('clientify-gst-extension/manifest.json'));
// Verify first entry (manifest.json at root) decompresses cleanly
const firstMethod = zipPayload.readUInt16LE(8);
const firstNameLen = zipPayload.readUInt16LE(26);
const firstCompSize = zipPayload.readUInt32LE(18);
const firstDataOffset = 30 + firstNameLen;
const firstPayload = zipPayload.subarray(firstDataOffset, firstDataOffset + firstCompSize);
const firstInflated = firstMethod === 0 ? firstPayload : zlib.inflateRawSync(firstPayload);
const parsedExtManifest = JSON.parse(firstInflated.toString('utf8'));
assert.equal(parsedExtManifest.manifest_version, 3);

// --- GST Portal Incremental Notice, Reply & Order Sync + Watermark Tests ---
const extBgFull = fs.readFileSync(path.join(extDir, 'background.js'), 'utf8');
assert.match(extBgFull, /logoutGstPortalProperly/);
assert.match(extBgFull, /runNoticeOrderExtraction/);
assert.match(extBgFull, /OPEN_GST_NOTICE_LOGIN/);
assert.match(extBgFull, /START_GST_NOTICE_TAB_SYNC/);

const extContentSrc = fs.readFileSync(path.join(extDir, 'content_clientify.js'), 'utf8');
assert.match(extContentSrc, /CLIENTIFY_EXTENSION_OPEN_NOTICE_LOGIN/);
assert.match(extContentSrc, /CLIENTIFY_EXTENSION_NOTICE_RESULT/);

for (const nFile of [
  'pages/LitigationSuite/GSTNotices/NoticePending.tsx',
  'pages/LitigationSuite/GSTNotices/NoticeFiled.tsx',
  'pages/LitigationSuite/GSTNotices/NoticeDemand.tsx',
  'pages/LitigationSuite/GSTNotices/NoticeDrop.tsx',
]) {
  const nSrc = fs.readFileSync(path.join(rootDir, nFile), 'utf8');
  assert.match(nSrc, /GSTNoticeSyncModal/);
}

const sampleNoticeClient = {
  id: 'c-notice-1',
  tradeName: 'SHARMA TRADERS',
  legalName: 'SHARMA TRADERS',
  gstProfile: { gstin: '09AABCS1234F1Z5', lastNoticeSyncDate: '' },
};

// Pass 1: Initial sync captures notice dated 10/10/2026
const noticePass1 = await reconcilePortalNoticeCases({
  client: sampleNoticeClient,
  existingRecords: [],
  fallbackInput: { forceFullResync: false },
  extracted: {
    gstin: '09AABCS1234F1Z5',
    cases: [
      {
        caseId: 'ZD0910260012345',
        referenceNo: 'ZD0910260012345',
        formType: 'DRC-01',
        section: '73',
        taxPeriod: '2023-24',
        issuedDate: '2026-10-10',
        dueDate: '2026-11-10',
        statusText: 'Pending for Reply',
        notices: [
          {
            referenceNo: 'ZD0910260012345',
            formType: 'DRC-01',
            issuedDate: '2026-10-10',
            dueDate: '2026-11-10',
            section: '73',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKbm90aWNl',
            fileName: 'ZD0910260012345_Notice.pdf',
          },
        ],
        replies: [],
        orders: [],
      },
    ],
  },
});
assert.equal(noticePass1.stats.createdCount, 1);
assert.equal(noticePass1.stats.nextSyncDate, '2026-10-10');
const savedNoticeRec = { id: 'lit-rec-1', ...noticePass1.recordsToSave[0].record };
assert.equal(savedNoticeRec.status, 'Pending');
assert.equal(savedNoticeRec.issuedDate, '2026-10-10');
assert.equal(savedNoticeRec.activeDocType, 'Notice');

// Pass 2: Stored watermark = 2026-10-10; old notice 10/10/2026 + older 05/09/2026 skipped,
// while Order dated 11/11/2026 (+ Reply 25/10/2026) links to SAME Notice record without creating duplicate!
const noticePass2 = await reconcilePortalNoticeCases({
  client: {
    ...sampleNoticeClient,
    gstProfile: { ...sampleNoticeClient.gstProfile, lastNoticeSyncDate: '2026-10-10' },
  },
  existingRecords: [savedNoticeRec],
  fallbackInput: { lastNoticeSyncDate: '2026-10-10', forceFullResync: false },
  extracted: {
    gstin: '09AABCS1234F1Z5',
    cases: [
      {
        caseId: 'ZD0909260000111',
        referenceNo: 'ZD0909260000111',
        issuedDate: '2026-09-05',
        statusText: 'Pending for Reply',
        notices: [{ referenceNo: 'ZD0909260000111', issuedDate: '2026-09-05' }],
        replies: [],
        orders: [],
      },
      {
        caseId: 'ZD0910260012345',
        referenceNo: 'ZD0910260012345',
        formType: 'DRC-01',
        section: '73',
        taxPeriod: '2023-24',
        issuedDate: '2026-10-10',
        statusText: 'Order Issued',
        notices: [{ referenceNo: 'ZD0910260012345', issuedDate: '2026-10-10' }],
        replies: [
          {
            arn: 'AA0910269998887',
            filedDate: '2026-10-25',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKcmVwbHk=',
            fileName: 'AA0910269998887_Reply.pdf',
          },
        ],
        orders: [
          {
            oioRefNo: 'ZD0911260099887',
            referenceNo: 'ZD0911260099887',
            formType: 'DRC-07',
            orderDate: '2026-11-11',
            statusText: 'Demand Order DRC-07',
            totalDemandAmount: 75000,
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKb3JkZXI=',
            fileName: 'ZD0911260099887_Order.pdf',
          },
        ],
      },
    ],
  },
});
assert.equal(noticePass2.stats.skippedCount, 1); // Older 05/09/2026 skipped
assert.equal(noticePass2.stats.createdCount, 0); // Zero duplicate created!
assert.equal(noticePass2.stats.updatedCount, 1); // Existing 10/10/2026 notice updated cleanly!
assert.equal(noticePass2.stats.nextSyncDate, '2026-11-11');
const updatedRec = noticePass2.recordsToSave[0].record;
assert.equal(updatedRec.id, 'lit-rec-1');
assert.equal(updatedRec.issuedDate, '2026-10-10');
assert.equal(updatedRec.filedDate, '2026-10-25');
assert.equal(updatedRec.replyReferenceNo, 'AA0910269998887');
assert.equal(updatedRec.orderDate, '2026-11-11');
assert.equal(updatedRec.oioRefNo, 'ZD0911260099887');
assert.equal(updatedRec.totalDemandAmount, 75000);
assert.equal(updatedRec.status, 'Demand');
assert.equal(updatedRec.activeDocType, 'Order');
assert.equal(updatedRec.noticeDocClearedForOrder, true);
assert.ok(updatedRec.replyDocData);
assert.ok(updatedRec.orderDocData);

// Parser check: extract Demand ID + cross-referenced earlier Notice Ref from Order PDF text
const crossRefOrderParsed = parseLitigationDocumentText(
  'Form GST DRC-07 Demand Order No: ZD0912269990001 Dated 11/12/2026 Demand ID: D0912260004455 In reference to Show Cause Notice Ref No: ZD0910260012345 Dated 10/10/2026 u/s 73 Total Demand Rs. 1,25,000',
  'ZD0912269990001_Order.pdf'
);
assert.equal(crossRefOrderParsed.demandId, 'D0912260004455');
assert.ok(Array.isArray(crossRefOrderParsed.referencedNoticeRefs));
assert.ok(crossRefOrderParsed.referencedNoticeRefs.includes('ZD0910260012345'));
assert.equal(crossRefOrderParsed.totalDemandAmount, 125000);

// Cross-ARN Order matching back to same party's existing old Notice via referencedNoticeRefs + Demand ID
const crossArnOrderSync = await reconcilePortalNoticeCases({
  client: {
    ...sampleNoticeClient,
    gstProfile: { ...sampleNoticeClient.gstProfile, lastNoticeSyncDate: '2026-11-11' },
  },
  existingRecords: [savedNoticeRec],
  fallbackInput: { lastNoticeSyncDate: '2026-11-11', forceFullResync: false },
  extracted: {
    gstin: '09AABCS1234F1Z5',
    cases: [
      {
        caseId: 'ZD0912269990001',
        referenceNo: 'ZD0912269990001',
        demandId: 'D0912260004455',
        referencedNoticeRefs: ['ZD0912269990001', 'ZD0910260012345'],
        formType: 'DRC-07',
        section: '73',
        taxPeriod: '2023-24',
        issuedDate: '2026-12-11',
        statusText: 'Demand Order Issued',
        notices: [],
        replies: [],
        orders: [
          {
            oioRefNo: 'ZD0912269990001',
            referenceNo: 'ZD0912269990001',
            demandId: 'D0912260004455',
            formType: 'DRC-07',
            orderDate: '2026-12-11',
            statusText: 'Demand Order DRC-07',
            totalDemandAmount: 125000,
            referencedNoticeRefs: ['ZD0910260012345'],
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
            fileName: 'ZD0912269990001_Order.pdf',
          },
        ],
      },
    ],
  },
});
assert.equal(crossArnOrderSync.stats.createdCount, 0);
assert.equal(crossArnOrderSync.stats.updatedCount, 1);
assert.equal(crossArnOrderSync.recordsToSave[0].record.id, 'lit-rec-1');
assert.equal(crossArnOrderSync.recordsToSave[0].matchConfidence, 'exact');
assert.equal(crossArnOrderSync.recordsToSave[0].record.demandId, 'D0912260004455');
assert.equal(crossArnOrderSync.recordsToSave[0].hasOrderStage, true);
assert.equal(crossArnOrderSync.recordsToSave[0].suggestedOrderOutcome, 'Demand');

// Same-party Section + TaxPeriod probable matching & Reminder dueDate update detection
const probableDueUpdateSync = await reconcilePortalNoticeCases({
  client: {
    ...sampleNoticeClient,
    gstProfile: { ...sampleNoticeClient.gstProfile, lastNoticeSyncDate: '2026-10-10' },
  },
  existingRecords: [savedNoticeRec],
  fallbackInput: { lastNoticeSyncDate: '2026-10-10', forceFullResync: false },
  extracted: {
    gstin: '09AABCS1234F1Z5',
    cases: [
      {
        caseId: 'ZD0912268887777',
        referenceNo: 'ZD0912268887777',
        formType: 'DRC-07',
        section: '73',
        taxPeriod: '2023-24',
        issuedDate: '2026-11-18',
        dueDate: '2026-11-28',
        statusText: 'Adjournment / Hearing Notice',
        notices: [{ referenceNo: 'ZD0912268887777', issuedDate: '2026-11-18', dueDate: '2026-11-28' }],
        replies: [],
        orders: [],
      },
    ],
  },
});
assert.equal(probableDueUpdateSync.stats.updatedCount, 1);
assert.equal(probableDueUpdateSync.recordsToSave[0].matchConfidence, 'probable');
assert.equal(probableDueUpdateSync.recordsToSave[0].dueDateUpdated, true);
assert.equal(probableDueUpdateSync.recordsToSave[0].record.dueDate, '2026-11-28');
assert.ok(probableDueUpdateSync.candidateOldNotices.some(c => c.id === 'lit-rec-1'));

// Targeted per-notice fetch locks to targetNotice even if portal returns same case post-watermark
const targetedNoticeSync = await reconcilePortalNoticeCases({
  client: {
    ...sampleNoticeClient,
    gstProfile: { ...sampleNoticeClient.gstProfile, lastNoticeSyncDate: '2026-12-01' },
  },
  existingRecords: [savedNoticeRec],
  targetNotice: savedNoticeRec,
  fallbackInput: { lastNoticeSyncDate: '2026-12-01', forceFullResync: false },
  extracted: {
    gstin: '09AABCS1234F1Z5',
    cases: [
      {
        caseId: 'ZD0910260012345',
        referenceNo: 'ZD0910260012345',
        section: '73',
        taxPeriod: '2023-24',
        issuedDate: '2026-10-10',
        dueDate: '2026-12-05',
        statusText: 'Reply Filed',
        replies: [
          {
            arn: 'AA0911260011223',
            filedDate: '2026-11-15',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
            fileName: 'AA0911260011223_Reply.pdf',
          },
        ],
        orders: [],
      },
    ],
  },
});
assert.equal(targetedNoticeSync.stats.updatedCount, 1);
assert.equal(targetedNoticeSync.recordsToSave[0].matchConfidence, 'exact');
assert.equal(targetedNoticeSync.recordsToSave[0].dueDateUpdated, true);
assert.equal(targetedNoticeSync.recordsToSave[0].record.dueDate, '2026-12-05');

// Appeal scope category & Drop Order suggestion check
const appealDropSync = await reconcilePortalNoticeCases({
  client: {
    ...sampleNoticeClient,
    gstProfile: { ...sampleNoticeClient.gstProfile, lastAppealSyncDate: '' },
  },
  existingRecords: [],
  scopeCategory: 'Appeal',
  fallbackInput: { forceFullResync: false },
  extracted: {
    gstin: '09AABCS1234F1Z5',
    cases: [
      {
        caseId: 'APL0912260001111',
        referenceNo: 'APL0912260001111',
        formType: 'APL-04',
        section: '107',
        taxPeriod: '2023-24',
        issuedDate: '2026-12-01',
        statusText: 'Appeal Allowed / Relief Granted',
        orders: [
          {
            oioRefNo: 'APL0409122600999',
            orderDate: '2026-12-08',
            statusText: 'Appeal Allowed Drop Order',
            totalDemandAmount: 0,
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
            fileName: 'APL0409122600999.pdf',
          },
        ],
      },
    ],
  },
});
assert.equal(appealDropSync.stats.createdCount, 1);
assert.equal(appealDropSync.recordsToSave[0].record.category, 'Appeal');
assert.equal(appealDropSync.recordsToSave[0].suggestedOrderOutcome, 'Drop');
assert.equal(appealDropSync.stats.nextSyncDate, '2026-12-08');

// UI Wiring verification across NoticeForm, LitigationDetailModal, Batch Queue, Billing & all 4 GST Appeal pages
for (const relPath of [
  'pages/Clientform/NoticeForm.tsx',
  'components/LitigationDetailModal.tsx',
  'pages/LitigationSuite/GSTAppeals/AppealPending.tsx',
  'pages/LitigationSuite/GSTAppeals/AppealFiled.tsx',
  'pages/LitigationSuite/GSTAppeals/AppealDemand.tsx',
  'pages/LitigationSuite/GSTAppeals/AppealDrop.tsx',
]) {
  const srcText = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
  assert.ok(srcText.includes('GSTNoticeSyncModal'), `${relPath} must wire GSTNoticeSyncModal`);
}

// --- Litigation Automation, Pre-Deposit 10% u/s 107(6), Alerts, Billing & Additional Notices Tests ---
const preDepExact = calculateStatutoryAppealPreDeposit(150000, 225000);
assert.equal(preDepExact.amount, 15000);
assert.equal(preDepExact.basis, 'tax_10pct');
assert.equal(preDepExact.capped, false);

const preDepFallback = calculateStatutoryAppealPreDeposit(undefined, 100000);
assert.equal(preDepFallback.amount, 10000);
assert.equal(preDepFallback.basis, 'demand_est_10pct');

const preDepCap = calculateStatutoryAppealPreDeposit(6_000_000_000, 6_000_000_000);
assert.equal(preDepCap.amount, 500_000_000);
assert.equal(preDepCap.capped, true);

const daysLeftTest = computeDueDateDaysLeft('2026-12-12', new Date('2026-12-07T00:00:00'));
assert.equal(daysLeftTest, 5);

const alertMsg = buildLitigationDeadlineAlertMessage(
  {
    id: 'appeal-1',
    clientId: 'c-notice-1',
    clientName: 'SHARMA TRADERS',
    category: 'Appeal',
    status: 'Pending',
    formType: 'APL-01',
    referenceNo: 'ZD0912269990001',
    demandId: 'D0912260004455',
    section: '107',
    taxPeriod: '2023-24',
    dueDate: '2026-12-12',
    taxAmount: 150000,
    totalDemandAmount: 225000,
  },
  sampleNoticeClient,
  new Date('2026-12-07T00:00:00')
);
assert.ok(alertMsg.subject.includes('ZD0912269990001'));
assert.ok(alertMsg.body.includes('5 day(s) remaining'));
assert.ok(alertMsg.body.includes('15,000'));
assert.ok(alertMsg.body.includes('10% u/s 107(6)'));

const defaultLitRules = getDefaultLitigationBillingRules();
assert.equal(defaultLitRules.scopes.notice_reply.enabled, true);
assert.equal(defaultLitRules.scopes.notice_reply.invoiceStatus, 'Draft');
const mergedLitRules = mergeLitigationBillingRules({
  scopes: { appeal_filing: { enabled: false, defaultFee: 21000 } },
});
assert.equal(mergedLitRules.scopes.appeal_filing.enabled, false);
assert.equal(mergedLitRules.scopes.appeal_filing.defaultFee, 21000);
assert.equal(mergedLitRules.scopes.notice_drop.defaultFee, 5000);

const dupLitInv = findExistingLitigationInvoice(
  [
    {
      id: 'inv-1',
      clientId: 'c-notice-1',
      status: 'Draft',
      sourceScope: 'litigation_notice_reply',
      sourcePeriodKey: 'lit::zd0910260012345::notice_reply',
    },
  ],
  'c-notice-1',
  'notice_reply',
  { id: 'rec-new', referenceNo: 'ZD0910260012345' }
);
assert.equal(dupLitInv?.id, 'inv-1');

const bgExtSrc = fs.readFileSync(path.join(rootDir, 'chrome-extension/background.js'), 'utf8');
assert.ok(bgExtSrc.includes('/services/auth/adnotices'), 'Extension must support View Additional Notices and Orders');
assert.ok(bgExtSrc.includes('Additional Notices and Orders'), 'Extension must match Additional Notices link text');

const syncModalSrc = fs.readFileSync(path.join(rootDir, 'components/GSTNoticeSyncModal.tsx'), 'utf8');
assert.ok(syncModalSrc.includes('handleStartBatchQueue'), 'Sync modal must wire Batch Queue runner');
assert.ok(syncModalSrc.includes('calculateStatutoryAppealPreDeposit'), 'Sync modal must wire 10% u/s 107(6) pre-deposit');
assert.ok(syncModalSrc.includes('autoBillForLitigationStage'), 'Sync modal must wire litigation auto-billing');

const settingsPanelSrc = fs.readFileSync(path.join(rootDir, 'components/ReturnAutomationSettingsPanel.tsx'), 'utf8');
assert.ok(settingsPanelSrc.includes('litBillingRules'), 'Settings panel must expose Notice/Appeal auto-billing configuration');

const detailModalSrc = fs.readFileSync(path.join(rootDir, 'components/LitigationDetailModal.tsx'), 'utf8');
assert.ok(detailModalSrc.includes('WhatsApp Deadline Alert'), 'Detail modal must expose WhatsApp Deadline Alert');
assert.ok(detailModalSrc.includes('Create Fee Invoice'), 'Detail modal must expose direct Fee Invoice button');

// Endpoint controller smoke check
let nSyncStatus = 200;
let nSyncBody = null;
await normalizeGstNoticesSyncPayload(
  { body: { extracted: { cases: [] }, existingRecords: [], client: sampleNoticeClient, fallbackInput: {} } },
  {
    status(c) {
      nSyncStatus = c;
      return { json(p) { nSyncBody = p; return p; } };
    },
    json(p) { nSyncBody = p; return p; },
  }
);
assert.equal(nSyncStatus, 200);
assert.equal(nSyncBody?.data?.stats?.totalPortalCases, 0);

// ── 13. INCOME TAX PORTAL STEP SYNC, AUDIT BALANCE SHEET & UI FONT SCALE TESTS ──
assert.equal(ayToFy('2026-27'), '2025-26');
const parsedAuditSample = parseItAuditFormText(
  `FORM NO. 3CB\nForm No. 3CD Statement of Particulars u/s 44AB\nPAN: ABCDE1234F\nAssessment Year: 2026-27\nAcknowledgement Number: 987654321012345\nDate of Filing: 25/09/2026\nUDIN: 26123456ABCDEF1234\nCA RAJESH SHARMA`,
  'Audit_3CD.pdf'
);
assert.equal(parsedAuditSample.pan, 'ABCDE1234F');
assert.equal(parsedAuditSample.assessmentYear, '2026-27');
assert.equal(parsedAuditSample.fy, '2025-26');
assert.equal(parsedAuditSample.acknowledgementNo, '987654321012345');
assert.equal(parsedAuditSample.udin, '26123456ABCDEF1234');

const multiForms = parseItFiledFormsMultiFy(
  `Form 3CB-3CD A.Y. 2026-27 Ack No 112233445566778 Filed\nForm 10B A.Y. 2025-26 Ack No 998877665544332 Filed`
);
assert.ok(multiForms.length >= 2, 'Should parse multiple filed Tax Audit forms');

let itSyncStatus = 200;
let itSyncBody = null;
await normalizeItSyncPayload(
  {
    body: {
      extracted: {
        pan: 'ABCDE1234F',
        legalName: 'RAJESH TRADERS',
        fatherName: 'SURESH KUMAR',
        dob: '15/08/1988',
        mobile: '9876543210',
        email: 'rajesh@example.com',
        filedReturns: [
          {
            assessmentYear: '2026-27',
            itrForm: 'ITR-3',
            acknowledgementNo: '554433221100998',
            filingDate: '31/07/2026',
            portalStatus: 'Filed & Verified',
          },
        ],
        filedForms: [
          {
            formType: 'Form 3CB-3CD',
            assessmentYear: '2026-27',
            acknowledgementNo: '987654321012345',
          },
        ],
      },
      fallbackInput: { pan: 'ABCDE1234F' },
    },
  },
  {
    status(c) {
      itSyncStatus = c;
      return { json(p) { itSyncBody = p; return p; } };
    },
    json(p) { itSyncBody = p; return p; },
  }
);
assert.equal(itSyncStatus, 200);
assert.equal(itSyncBody?.data?.profile?.pan, 'ABCDE1234F');
assert.equal(itSyncBody?.data?.filedReturns?.[0]?.convertToFiled, true);
assert.equal(itSyncBody?.data?.filedReturns?.[0]?.assessmentYear, '2026-27');
assert.ok(itSyncBody?.data?.filedForms?.length >= 1);

const itExtManifestStr = fs.readFileSync(path.join(rootDir, 'chrome-extension/manifest.json'), 'utf8');
assert.ok(itExtManifestStr.includes('incometax.gov.in'), 'Manifest must grant IT Portal permission');
assert.ok(bgExtSrc.includes('runItPortalStepExtraction'), 'Extension must support step-by-step IT sync');
assert.ok(bgExtSrc.includes('view-filed-returns'), 'Extension must navigate to View Filed Returns');
assert.ok(bgExtSrc.includes('view-filed-forms'), 'Extension must navigate to View Filed Forms');

const itMasterPageSrc = fs.readFileSync(path.join(rootDir, 'pages/ClientHub/ItMasterPortfolio.tsx'), 'utf8');
assert.ok(itMasterPageSrc.includes('Fetch IT Profile Details Only'), 'IT Master Portfolio must wire Profile Details fetch');
assert.ok(itMasterPageSrc.includes('Fetch Filed ITRs (Auto-Mark Filed)'), 'IT Master Portfolio must wire Filed ITR fetch');

// ── 14. GST JURISDICTION, ADDRESS, SCHEME HISTORY (COMP <-> REGULAR), NOTICE TABS & SEPERATE IT PROFILE TESTS ──
const jurParsed = parseGstJurisdiction(
  'State - Uttar Pradesh, Zone - LUCKNOW II, Circle - Sector 10 (Jurisdictional Office)',
  'Commissionerate - LUCKNOW, Division - Division-II, Range - Range-08'
);
assert.equal(jurParsed.jurisdictionType, 'State');
assert.equal(jurParsed.sector, 'Sector 10');
assert.equal(jurParsed.range, 'Range-08');

const mappedGst = normalizeGstLoginExtraction(
  {
    viewUser: {
      gstin: '09ABCDE1234F1Z5',
      lgnm: 'SHARMA TRADERS',
      ctb: 'Partnership',
      rgdt: '01/07/2017',
      stj: 'Circle - Ward 4',
      ctj: 'Range - Range III (Jurisdictional Office)',
      pradr: { addr: { bno: '42', st: 'MG Road', dst: 'Lucknow', stcd: 'Uttar Pradesh', pncd: '226001' } },
    },
    returnRows: [
      { fy: '2018-19', rtntype: 'GSTR4', taxp: 'July-September', status: 'Filed', dof: '18/10/2018', arn: 'AA0910180001' },
      { fy: '2022-23', rtntype: 'GSTR3B', taxp: 'April', status: 'Filed', dof: '20/05/2022', arn: 'AA0905220001' },
    ],
    preferenceHistory: [
      { regType: 'Regular', filingFreq: 'Monthly', startDate: '2018-07-01', endDate: '2018-09-30', priority: 1 },
      { regType: 'Regular', filingFreq: 'Monthly', startDate: '2022-04-01', endDate: '2022-06-30', priority: 1 },
    ],
  },
  {}
);
assert.ok(mappedGst.address.includes('MG Road'), 'Normalized GST extraction must carry business address');
assert.equal(mappedGst.jurisdictionType, 'Center');
assert.equal(mappedGst.sector, 'Ward 4');
assert.equal(mappedGst.range, 'Range III');
assert.ok(
  mappedGst.filingHistory.some((h) => h.regType === 'Composition') &&
  mappedGst.filingHistory.some((h) => h.regType === 'Regular'),
  'Composition period (GSTR-4) must not be wiped out by generic Regular preference rows'
);

const qGstr4Lookup = mapReturnFilingDetails(
  [{ fy: '2018-19', rtntype: 'GSTR4', taxp: 'October-December', status: 'Filed', dof: '18/01/2019' }],
  '2018-19'
);
assert.ok(qGstr4Lookup.quarterly?.CMP08?.['October-December (Q3)']?.filed, 'Quarterly GSTR4 must map to quarterly Composition tracking');

const mergedMixedHist = mergeContiguousHistory(
  [
    { regType: 'Regular', filingFreq: 'Monthly', startDate: '2020-04-01', endDate: '2020-06-30', priority: 1 },
    { regType: 'Composition', filingFreq: 'Quarterly', startDate: '2020-04-01', endDate: '', priority: 2 },
    { regType: 'Regular', filingFreq: 'Monthly', startDate: '2022-04-01', endDate: '', priority: 2 },
  ],
  ''
);
assert.equal(mergedMixedHist[0].regType, 'Composition');
assert.equal(mergedMixedHist[0].endDate, '2022-03-31', 'Prior open-ended scheme segment must close cleanly before next scheme start date');

let multiTabBody = null;
await normalizeGstNoticesSyncPayload(
  {
    body: {
      extracted: {
        cases: [
          {
            referenceNo: 'ZD0910260099999',
            type: 'Notice',
            section: '73',
            issuedDate: '2026-10-10',
            intimations: [{ referenceNo: 'INT-1', issuedDate: '2026-10-01', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
            notices: [{ referenceNo: 'ZD0910260099999', issuedDate: '2026-10-10', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
            replies: [{ arn: 'AA0910260000123', filedDate: '2026-10-20', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
            orders: [{ oioRefNo: 'ZD0911260088888', orderDate: '2026-11-11', totalDemandAmount: 55000, pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
            portalDocuments: [
              { tab: 'Intimation', title: 'DRC-01A', refNo: 'INT-1', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' },
              { tab: 'Notice', title: 'DRC-01', refNo: 'ZD0910260099999', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' },
              { tab: 'Reply', title: 'DRC-06', refNo: 'AA0910260000123', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' },
              { tab: 'Order', title: 'DRC-07', refNo: 'ZD0911260088888', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' },
            ],
          },
        ],
      },
      existingRecords: [],
      client: sampleNoticeClient,
      fallbackInput: { forceFullResync: true },
    },
  },
  {
    status() { return { json(p) { multiTabBody = p; return p; } }; },
    json(p) { multiTabBody = p; return p; },
  }
);
const savedMulti = multiTabBody?.data?.recordsToSave?.[0]?.record;
assert.ok(savedMulti?.intimationDocData && savedMulti?.noticeDocData && savedMulti?.replyDocData && savedMulti?.orderDocData, 'All Notice/Intimation/Reply/Order PDFs must be preserved cleanly');
assert.equal(savedMulti?.portalDocuments?.length, 4);

const litDocModalSrc = fs.readFileSync(path.join(rootDir, 'components/LitigationDocumentModal.tsx'), 'utf8');
assert.ok(litDocModalSrc.includes('Folder Docs'), 'Litigation Document Modal must render tabs for Intimation/Notice/Reply/Order');

assert.ok(bgExtSrc.includes('myProfile'), 'Extension must check real ePortal myProfile SPA route & dropdown');
assert.ok(bgExtSrc.includes('Filter:Type:Appeal') && bgExtSrc.includes("addTypePass('Appeal')") && bgExtSrc.includes('findColFilterInput'), 'Extension must filter Type=Appeal directly inside View Notices and Orders');

const contentClientifySrc = fs.readFileSync(path.join(rootDir, 'chrome-extension/content_clientify.js'), 'utf8');
assert.ok(contentClientifySrc.includes('CLIENTIFY_EXTENSION_START_IT_SYNC'), 'Bridge must forward IT sync commands');

const indexHtmlSrc = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
assert.ok(indexHtmlSrc.includes('--ui-font-scale'), 'Global CSS must bind --ui-font-scale cleanly');
assert.ok(indexHtmlSrc.includes('table-layout: auto !important'), 'Tables must prevent column overlap collapse');
assert.ok(indexHtmlSrc.includes('min-width: max-content'), 'Sticky action column must expand to fit buttons cleanly');

const themeTsSrc = fs.readFileSync(path.join(rootDir, 'services/theme.ts'), 'utf8');
assert.ok(themeTsSrc.includes('--ui-font-scale'), 'Theme service must update --ui-font-scale');
assert.ok(themeTsSrc.includes("documentElement.style.fontSize = '16px'"), 'Theme service must keep root rem constant to stop layout blowup');

const itModalSrc = fs.readFileSync(path.join(rootDir, 'components/ITPortalSyncModal.tsx'), 'utf8');
assert.ok(itModalSrc.includes('saveSyncedItrReturnEntry'), 'IT Portal Sync modal must convert fetched AY to Filed');

const itrPageSrc = fs.readFileSync(path.join(rootDir, 'pages/Compliance/ITAudit/ITRReturn.tsx'), 'utf8');
assert.ok(itrPageSrc.includes('Share Filed ITR'), 'ITR page 3-dot menu must expose Share Filed ITR');
assert.ok(itrPageSrc.includes('Share Computation'), 'ITR page 3-dot menu must expose Share Computation');
assert.ok(itrPageSrc.includes('setIsPortalSyncOpen(true)'), 'ITR page must wire IT Portal fetch before View');
assert.ok(itrPageSrc.includes('Profile Fetch') && itrPageSrc.includes('setSelectedAY(nextAy)'), 'ITR page must expose separate Profile vs ITR fetch and switch to fetched AY');

const taxAuditPageSrc = fs.readFileSync(path.join(rootDir, 'pages/Compliance/ITAudit/TAXAudit.tsx'), 'utf8');
assert.ok(taxAuditPageSrc.includes('Upload Audited Balance Sheet'), 'Tax Audit must allow Balance Sheet upload');
assert.ok(taxAuditPageSrc.includes('Share Audited Balance Sheet'), 'Tax Audit must allow Balance Sheet sharing');
assert.ok(taxAuditPageSrc.includes('Fetch Audit &amp; BS'), 'Tax Audit must allow IT Portal Audit & BS fetch');

// ── 15. COMPOSITION -> REGULAR MULTI-FY TIMELINE & NON-CORE DOB REGRESSION TESTS ──
const cmpQuarterMapped = mapReturnFilingDetails(
  [
    { fy: '201920', rtntype: 'CMP-08', taxp: '062019', status: 'Valid', dof: '18/07/2019' },
    { fy: '2019-20', rtntype: 'CMP-08', taxp: 'September 2019', status: 'Filed', dof: '18/10/2019' },
  ],
  '2019-20'
);
assert.ok(cmpQuarterMapped.quarterly?.CMP08?.['April-June (Q1)']?.filed, 'CMP-08 with quarter-end MMYYYY must map to Q1 Composition');
assert.ok(cmpQuarterMapped.quarterly?.CMP08?.['July-September (Q2)']?.filed, 'CMP-08 with month-year string must map to Q2 Composition');

const compToRegFull = normalizeGstLoginExtraction(
  {
    viewUser: {
      gstin: '09GKFPK9970N1Z5',
      lgnm: 'MUVEEN KHAN',
      ctb: 'Proprietorship',
      rgdt: '20/12/2018',
      dty: 'Regular',
    },
    stakeholders: [
      { name: 'MUVEEN KHAN', designation: 'Proprietor', pan: 'GKFPK9970N', dob: '1988-05-12T00:00:00Z', mobile: '9876543210' },
    ],
    returnRows: [
      { fy: '2018-19', rtntype: 'CMP-08', taxp: 'Jan-Mar', status: 'Not Filed' },
      { fy: '2019-20', rtntype: 'CMP-08', taxp: '062019', status: 'Filed', dof: '18/07/2019', arn: 'AA0907190001' },
      { fy: '2020-21', rtntype: 'GSTR4', taxp: 'Annual', status: 'Filed', dof: '30/06/2021', arn: 'AA0906210001' },
      { fy: '2021-22', rtntype: 'CMP-08', taxp: 'Jan-Mar', status: 'Filed', dof: '18/04/2022', arn: 'AA0904220001' },
      { fy: '2022-23', rtntype: 'GSTR3B', taxp: 'April', status: 'Filed', dof: '20/05/2022', arn: 'AA0905220002' },
    ],
    preferenceHistory: [
      { regType: 'Regular', filingFreq: 'Monthly', startDate: '2021-04-01', endDate: '2021-06-30', priority: 1 },
      { regType: 'Regular', filingFreq: 'Monthly', startDate: '2022-04-01', endDate: '2022-06-30', priority: 1 },
    ],
  },
  {}
);
assert.equal(compToRegFull.dob, '1988-05-12', 'ISO timestamp Promoter DOB must normalize into client & proprietor DOB');
assert.equal(compToRegFull.stakeholders?.[0]?.dob, '1988-05-12');
assert.equal(compToRegFull.filingHistory?.length, 2, 'Timeline must preserve Composition -> Regular without mid-span QRMP corruption');
assert.equal(compToRegFull.filingHistory?.[0]?.regType, 'Composition');
assert.equal(compToRegFull.filingHistory?.[0]?.startDate, '2018-12-20');
assert.equal(compToRegFull.filingHistory?.[0]?.endDate, '2022-03-31');
assert.equal(compToRegFull.filingHistory?.[1]?.regType, 'Regular');
assert.equal(compToRegFull.filingHistory?.[1]?.startDate, '2022-04-01');
assert.equal(compToRegFull.meta?.totalFiledRecordsFound, 7, 'Unfiled Gap-FY dashboard tile probe must detect Composition scheme without inflating filed count');

const withdrawBackfill = normalizeGstLoginExtraction(
  {
    viewUser: {
      gstin: '09BHNPD6535Q1Z1',
      lgnm: 'TEST WITHDRAWAL',
      ctb: 'Proprietorship',
      rgdt: '01/07/2019',
      dty: 'Regular',
    },
    schemeHistory: [
      { regType: 'Regular', filingFreq: 'Monthly', startDate: '2022-04-01', endDate: '', priority: 3, fromWithdrawal: true },
    ],
    returnRows: [
      { fy: '2022-23', rtntype: 'GSTR3B', taxp: 'April', status: 'Filed', dof: '20/05/2022', arn: 'AA0905220003' },
    ],
  },
  {}
);
assert.equal(withdrawBackfill.filingHistory?.[0]?.regType, 'Composition', 'CMP-04 withdrawal must backfill prior Composition window from regDate');
assert.equal(withdrawBackfill.filingHistory?.[0]?.endDate, '2022-03-31');
assert.equal(withdrawBackfill.filingHistory?.[1]?.regType, 'Regular');

assert.ok(!bgExtSrc.includes('for (const fyOpt of options)'), 'Extension must NEVER cycle through every FY in View Filed Returns (efiledReturns)');
assert.ok(!bgExtSrc.includes('/returns/auth/profile'), 'Extension must NEVER jump directly to invalid /returns/auth/profile URL');
assert.ok(bgExtSrc.includes('navigateViaServicesMenu') && bgExtSrc.includes('clickDashboardLinkStepByStep'), 'Extension must navigate step-by-step via Dashboard and Services menus');
assert.ok(bgExtSrc.includes('openFromMySavedApplications') && bgExtSrc.includes('wasExistingDraft'), 'Extension must fall back to My Saved Applications -> Edit row when Non-Core prompts Saved Applications and keep pre-existing user drafts');
assert.ok(bgExtSrc.includes('startIsHome') && bgExtSrc.includes('alreadyOpen') && bgExtSrc.includes('readyOnNonCore'), 'Extension must prevent menu double-toggle Dashboard bouncing and verify Non-Core route before promoter extraction');
assert.ok(bgExtSrc.includes('readFieldByLabel') && bgExtSrc.includes('dobElForScope'), 'Extension Non-Core DOB extractor must inspect labeled inputs, child DOB scope, and date fields');
assert.ok(bgExtSrc.includes('Opt-in for Quarterly Return') || bgExtSrc.includes('opt[-\\s]*in'), 'Extension must inspect Services -> Returns -> Opt-in for Quarterly Return step-by-step');

// Exact screenshot File Returns table + Opt-in Quarterly->Monthly split + Please Note boilerplate exclusion
const screenshotAndOptIn = normalizeGstLoginExtraction(
  {
    gstin: '09EGOPK8054G1ZV',
    viewUser: {
      lgnm: 'SHIVAM KESHARWANI',
      ctb: 'Proprietorship',
      rgdt: '01/07/2017',
    },
    preferenceText: [
      'FROM DATE | TO DATE | STATUS',
      '01/07/2017 | 02/10/2025 | Composition',
      '03/10/2025 | 08/12/2026 | Regular',
      '*Last To-date in above table is current date',
      '**Please Note:',
      'For example: If the taxpayer was Regular from 1 July 2017 to 12 August 2017 and Opted in for Composition from 13 Aug 2017 onwards, he has to file GSTR1 and GSTR3B for July month.',
    ].join('\n'),
    preferenceHistory: [
      { regType: 'Regular', filingFreq: 'Quarterly', startDate: '2025-10-01', endDate: '2025-12-31', priority: 5, fromOptIn: true },
      { regType: 'Regular', filingFreq: 'Monthly', startDate: '2026-01-01', endDate: '2026-12-31', priority: 5, fromOptIn: true },
    ],
    activeFilingFreq: 'Monthly',
  },
  {}
);
assert.equal(screenshotAndOptIn.gstin, '09EGOPK8054G1ZV', 'GSTIN must auto-populate even when user leaves GSTIN empty before Login Sync');
assert.equal(screenshotAndOptIn.pan, 'EGOPK8054G');
assert.equal(screenshotAndOptIn.filingHistory?.length, 3, 'Must preserve Composition, intra-quarter Regular Quarterly, and Regular Monthly without Please Note pollution');
assert.equal(screenshotAndOptIn.filingHistory?.[0]?.regType, 'Composition');
assert.equal(screenshotAndOptIn.filingHistory?.[0]?.startDate, '2017-07-01');
assert.equal(screenshotAndOptIn.filingHistory?.[0]?.endDate, '2025-10-02');
assert.equal(screenshotAndOptIn.filingHistory?.[1]?.regType, 'Regular');
assert.equal(screenshotAndOptIn.filingHistory?.[1]?.filingFreq, 'Quarterly');
assert.equal(screenshotAndOptIn.filingHistory?.[1]?.startDate, '2025-10-03');
assert.equal(screenshotAndOptIn.filingHistory?.[1]?.endDate, '2025-12-31');
assert.equal(screenshotAndOptIn.filingHistory?.[2]?.regType, 'Regular');
assert.equal(screenshotAndOptIn.filingHistory?.[2]?.filingFreq, 'Monthly');
assert.equal(screenshotAndOptIn.filingHistory?.[2]?.startDate, '2026-01-01');
assert.equal(screenshotAndOptIn.filingHistory?.[2]?.endDate, '');

// Future selectable next-quarter option (e.g. next year's Jan-Mar showing Quarterly while open) must NEVER turn current ongoing Monthly into Quarterly
const nextYearNum = new Date().getFullYear() + 1;
const optInWithFutureNextQ = normalizeGstLoginExtraction(
  {
    gstin: '09EGOPK8054G1ZV',
    viewUser: { lgnm: 'SHIVAM KESHARWANI', ctb: 'Proprietorship', rgdt: '01/07/2017' },
    preferenceText: [
      '01/07/2017 | 02/10/2025 | Composition',
      '03/10/2025 | 08/12/2026 | Regular',
    ].join('\n'),
    preferenceHistory: [
      { regType: 'Regular', filingFreq: 'Monthly', startDate: '2025-10-01', endDate: '2025-12-31', priority: 5, fromOptIn: true },
      { regType: 'Regular', filingFreq: 'Monthly', startDate: '2026-01-01', endDate: '2026-12-31', priority: 5, fromOptIn: true },
      { regType: 'Regular', filingFreq: 'Quarterly', startDate: `${nextYearNum}-01-01`, endDate: `${nextYearNum}-03-31`, priority: 5, fromOptIn: true },
    ],
    activeFilingFreq: 'Monthly',
  },
  {}
);
assert.equal(optInWithFutureNextQ.filingHistory?.length, 2, 'Future selectable next quarter must be ignored so active Regular Monthly stays Ongoing');
assert.equal(optInWithFutureNextQ.filingHistory?.[1]?.filingFreq, 'Monthly');
assert.equal(optInWithFutureNextQ.filingHistory?.[1]?.endDate, '');
assert.ok(bgExtSrc.includes('isEditableRow') && bgExtSrc.includes('startDate > todayIso'), 'Extension Opt-in extractor must check only blocked/locked quarters up to today');

// Pre-2021 Regular Monthly gap preservation + Opt-in QRMP transition split
const pre2021RegSplit = mergeContiguousHistory(
  [
    { regType: 'Regular', filingFreq: 'Monthly', startDate: '2018-04-01', endDate: '2026-12-08', freqUnspecified: true, priority: 3 },
    { regType: 'Regular', filingFreq: 'Quarterly', startDate: '2021-01-01', endDate: '2022-03-31', priority: 5, fromOptIn: true },
    { regType: 'Regular', filingFreq: 'Monthly', startDate: '2022-04-01', endDate: '2026-12-31', priority: 5, fromOptIn: true },
  ],
  ''
);
assert.equal(pre2021RegSplit.length, 3);
assert.equal(pre2021RegSplit[0].startDate, '2018-04-01');
assert.equal(pre2021RegSplit[0].endDate, '2020-12-31');
assert.equal(pre2021RegSplit[0].filingFreq, 'Monthly');
assert.equal(pre2021RegSplit[1].startDate, '2021-01-01');
assert.equal(pre2021RegSplit[1].endDate, '2022-03-31');
assert.equal(pre2021RegSplit[1].filingFreq, 'Quarterly');
assert.equal(pre2021RegSplit[2].startDate, '2022-04-01');
assert.equal(pre2021RegSplit[2].filingFreq, 'Monthly');

const gstClientFormSrc = fs.readFileSync(path.join(rootDir, 'pages/Clientform/GSTClientFormModal.tsx'), 'utf8');
assert.ok(gstClientFormSrc.includes('Login & Fetch (incl. GSTIN)'), 'GST Client Form must unlock Login & Fetch even without GSTIN once User ID & Password are entered');

// File Returns screen text banner & table parsing regressions
const dashBannerParsed = normalizeGstLoginExtraction(
  {
    viewUser: {
      gstin: '09GKFPK9970N1Z5',
      lgnm: 'MUVEEN KHAN',
      ctb: 'Proprietorship',
      rgdt: '20/12/2018',
      dty: 'Regular',
    },
    preferenceText: [
      'You were under Composition Scheme from 20/12/2018 to 31/03/2023 and converted to Regular w.e.f. 01/04/2023.',
      'Composition | 20/12/2018 | 31/03/2023',
      'Regular | 01/04/2023 | Present',
    ].join('\n'),
    returnRows: [
      { fy: '2024-25', rtntype: 'GSTR3B', taxp: 'April', status: 'Filed', dof: '20/05/2024', arn: 'AA0905240001' },
    ],
  },
  {}
);
assert.equal(dashBannerParsed.filingHistory?.length, 2, 'Return screen banner must produce Composition + Regular intervals even when older returns missing');
assert.equal(dashBannerParsed.filingHistory?.[0]?.regType, 'Composition');
assert.equal(dashBannerParsed.filingHistory?.[0]?.startDate, '2018-12-20');
assert.equal(dashBannerParsed.filingHistory?.[0]?.endDate, '2023-03-31');
assert.equal(dashBannerParsed.filingHistory?.[1]?.regType, 'Regular');
assert.equal(dashBannerParsed.filingHistory?.[1]?.startDate, '2023-04-01');

// Withdrawal-only Return Dashboard banner must also backfill regDate -> (withdrawal - 1 day) as Composition
const dashWithdrawOnly = normalizeGstLoginExtraction(
  {
    viewUser: {
      gstin: '09BHNPD6535Q1Z1',
      lgnm: 'WITHDRAW BANNER TEST',
      ctb: 'Proprietorship',
      rgdt: '01/07/2019',
      dty: 'Regular',
    },
    preferenceText: 'You have opted out of Composition scheme with effect from 01/04/2024',
  },
  {}
);
assert.equal(dashWithdrawOnly.filingHistory?.length, 2);
assert.equal(dashWithdrawOnly.filingHistory?.[0]?.regType, 'Composition');
assert.equal(dashWithdrawOnly.filingHistory?.[0]?.startDate, '2019-07-01');
assert.equal(dashWithdrawOnly.filingHistory?.[0]?.endDate, '2024-03-31');
assert.equal(dashWithdrawOnly.filingHistory?.[1]?.regType, 'Regular');
assert.equal(dashWithdrawOnly.filingHistory?.[1]?.startDate, '2024-04-01');

// Later Regular return alone (without Composition evidence) must NOT stretch Regular back 4 years onto regDate
const laterRegularOnly = normalizeGstLoginExtraction(
  {
    viewUser: {
      gstin: '09ABCDE1234F1Z2',
      lgnm: 'LATER REG ONLY',
      ctb: 'Proprietorship',
      rgdt: '20/12/2018',
      dty: 'Regular',
    },
    returnRows: [
      { fy: '2023-24', rtntype: 'GSTR3B', taxp: 'April', status: 'Filed', dof: '20/05/2023', arn: 'AA0905230001' },
    ],
  },
  {}
);
assert.equal(laterRegularOnly.filingHistory?.[0]?.startDate, '2023-04-01', 'Later Regular return must NOT overwrite earlier unknown years back to regDate');

assert.ok(!bgExtSrc.includes('tileProbeRows'), 'Return Dashboard must NOT probe every FY tiles in a loop');
assert.ok(bgExtSrc.includes('savedapps') && bgExtSrc.includes('hadPreExistingDraftModal') && bgExtSrc.includes('botCreatedArn'), 'Extension must clean up bot-created Non-Core draft in My Saved Applications while preserving pre-existing user drafts');

assert.ok(bgExtSrc.includes("watchedSyncMode === 'login_only' || mode === 'login_only'") || (bgExtSrc.includes('login_only') && bgExtSrc.includes('CLIENTIFY_EXTENSION_LOGIN_READY')), 'Extension must support loginOnly Auto-Login mode stopping after ID/Password entry');
assert.ok(contentClientifySrc.includes('CLIENTIFY_EXTENSION_LOGIN_READY'), 'Extension bridge must forward CLIENTIFY_EXTENSION_LOGIN_READY');

const gstLoginModalSrc = fs.readFileSync(path.join(rootDir, 'components/GSTPortalLoginModal.tsx'), 'utf8');
assert.ok(
  gstLoginModalSrc.includes('Manual Login') &&
  gstLoginModalSrc.includes('Auto Login') &&
  gstLoginModalSrc.includes('loginOnly: true'),
  'GSTPortalLoginModal must prompt Manual Login vs Auto Login with loginOnly mode'
);

const returnSharedControlsSrc = fs.readFileSync(path.join(rootDir, 'components/ReturnSharedControls.tsx'), 'utf8');
assert.ok(returnSharedControlsSrc.includes('onPortalLogin'), 'InlinePasswordCell must support delegating inline login icons to GSTPortalLoginModal');

for (const pageRel of [
  'pages/Compliance/GSTReturn/MonthlyFiling.tsx',
  'pages/Compliance/GSTReturn/QuarterlyFiling.tsx',
  'pages/Compliance/GSTReturn/CompositionFiling.tsx',
  'pages/Compliance/AnnualReturns/GSTR4.tsx',
  'pages/Compliance/AnnualReturns/GSTR9_9C.tsx',
  'pages/ClientHub/GstMasterPortfolio.tsx',
]) {
  const src = fs.readFileSync(path.join(rootDir, pageRel), 'utf8');
  assert.ok(src.includes('setIsLoginBoxOpen(true)'), `${pageRel} must route login actions through GSTPortalLoginModal chooser`);
}

// ── 15. NOTICE & APPEAL LOOP-FREE EXTRACTION, SINGLE-SAVE DEDUP & LATEST HEARING DATE TESTS ──
// Duplicate portal rows for the exact same Notice across tabs must collapse into ONE save item
const dupNoticeDedup = await reconcilePortalNoticeCases({
  client: sampleNoticeClient,
  existingRecords: [],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Notice' },
  extracted: {
    gstin: '09AABCS1234F1Z5',
    cases: [
      {
        caseId: 'ZD0912260055555',
        referenceNo: 'ZD0912260055555',
        formType: 'DRC-01',
        section: '73',
        issuedDate: '2026-10-10',
        statusText: 'Pending for Reply',
        notices: [{ referenceNo: 'ZD0912260055555', issuedDate: '2026-10-10' }],
      },
      {
        caseId: 'ZD0912260055555',
        referenceNo: 'ZD0912260055555',
        formType: 'DRC-06',
        section: '73',
        issuedDate: '2026-10-10',
        replyDate: '2026-10-25',
        statusText: 'Reply Filed',
        replies: [{ arn: 'AA0910260055511', filedDate: '2026-10-25' }],
      },
      {
        caseId: 'ZD0912260055555',
        referenceNo: 'ZD0912260055555',
        formType: 'DRC-07',
        section: '73',
        issuedDate: '2026-10-10',
        orderDate: '2026-11-28',
        statusText: 'Demand Created',
        orders: [{ oioRefNo: 'ZD0911260055599', orderDate: '2026-11-28', totalDemandAmount: 42000 }],
      },
    ],
  },
});
assert.equal(dupNoticeDedup.recordsToSave.length, 1, 'Duplicate rows for same Notice must merge into strictly 1 recordsToSave item');
assert.equal(dupNoticeDedup.stats.createdCount, 1);
assert.equal(dupNoticeDedup.stats.updatedCount, 0);
assert.equal(dupNoticeDedup.recordsToSave[0].record.issuedDate, '2026-10-10');
assert.equal(dupNoticeDedup.recordsToSave[0].record.filedDate, '2026-10-25');
assert.equal(dupNoticeDedup.recordsToSave[0].record.orderDate, '2026-11-28');
assert.equal(dupNoticeDedup.recordsToSave[0].record.status, 'Demand');

// Duplicate rows matching an existing DB record must produce at most 1 update (never 2 saves)
const dupExistingUpdate = await reconcilePortalNoticeCases({
  client: sampleNoticeClient,
  existingRecords: [
    {
      id: 'rec-dup-1',
      clientId: 'c-notice-1',
      category: 'Notice',
      referenceNo: 'ZD0912260066666',
      issuedDate: '2026-09-01',
      status: 'Pending',
    },
  ],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Notice' },
  extracted: {
    gstin: '09AABCS1234F1Z5',
    cases: [
      { referenceNo: 'ZD0912260066666', issuedDate: '2026-09-01', replyDate: '2026-09-18', replies: [{ arn: 'AA090926001', filedDate: '2026-09-18' }] },
      { referenceNo: 'ZD0912260066666', issuedDate: '2026-09-01', replyDate: '2026-09-18', replies: [{ arn: 'AA090926001', filedDate: '2026-09-18' }] },
    ],
  },
});
assert.equal(dupExistingUpdate.recordsToSave.length, 1);
assert.equal(dupExistingUpdate.recordsToSave[0].action, 'update');
assert.equal(dupExistingUpdate.stats.updatedCount, 1);

// Appeal sync: extracts Appeal Filing Date, latest/last Hearing Date across multiple hearings, Order Date, without clobbering Notice record
const appealFullLifecycle = await reconcilePortalNoticeCases({
  client: {
    ...sampleNoticeClient,
    gstProfile: { ...sampleNoticeClient.gstProfile, lastAppealSyncDate: '' },
  },
  existingRecords: [
    {
      id: 'rec-old-notice-888',
      clientId: 'c-notice-1',
      category: 'Notice',
      referenceNo: 'ZD0912260088888',
      issuedDate: '2026-01-15',
      status: 'Demand',
    },
  ],
  fallbackInput: { forceFullResync: false, scopeCategory: 'Appeal' },
  extracted: {
    gstin: '09AABCS1234F1Z5',
    cases: [
      {
        caseId: 'AA0904260077777',
        referenceNo: 'AA0904260077777',
        formType: 'APL-01',
        section: '107',
        sourceSection: 'My Applications / Appeals',
        referencedNoticeRefs: ['ZD0912260088888'],
        appeals: [
          {
            arn: 'AA0904260077777',
            filedDate: '2026-04-12',
            textContent: 'FORM GST APL-01 | Impugned Order No: ZD0912260088888 | Date of Filing: 12/04/2026',
          },
        ],
        hearings: [
          { hearingDate: '2026-06-10', remarks: '10/06/2026 Adjourned' },
          { hearingDate: '2026-08-22', remarks: 'Personal Hearing Notice 10/08/2026 | Date of Personal Hearing: 22/08/2026' },
          { hearingDate: '2026-07-14', remarks: '14/07/2026 Adjourned' },
        ],
        orders: [
          {
            oioRefNo: 'ZD0909260099900',
            orderDate: '2026-09-30',
            statusText: 'Appeal Allowed',
            textContent: 'FORM GST APL-04 | Date of Order: 30/09/2026 | Appeal Allowed',
          },
        ],
      },
    ],
  },
});
assert.equal(appealFullLifecycle.recordsToSave.length, 1);
const appealSavedRec = appealFullLifecycle.recordsToSave[0].record;
assert.equal(appealSavedRec.category, 'Appeal');
assert.notEqual(appealSavedRec.id, 'rec-old-notice-888', 'Appeal must not clobber existing Notice record');
assert.equal(appealSavedRec.filedDate, '2026-04-12', 'Appeal must capture exact APL-01 filing date');
assert.equal(appealSavedRec.hearingDate, '2026-08-22', 'Appeal must keep the latest/last hearing date chronologically');
assert.equal(appealSavedRec.orderDate, '2026-09-30', 'Appeal must capture APL-04 order date');
assert.equal(appealSavedRec.status, 'Drop');

// Inline + multi-hearing parser verification
const parsedInlineAppeal = parseLitigationDocumentText(
  `FORM GST APL-01\nARN: AA0904260077777 Date of Filing of Appeal: 12/04/2026\nHearing Scheduled On: 10/06/2026\nLast Hearing Date: 22/08/2026\nImpugned Order No: ZD0912260088888`,
  'Appeal'
);
assert.equal(parsedInlineAppeal.filedDate, '2026-04-12');
assert.equal(parsedInlineAppeal.hearingDate, '2026-08-22');

// Verify extension + backend DB idempotent dedupe + UI double-save lock
assert.ok(
  bgExtSrc.includes('visitedCaseKeys') &&
  bgExtSrc.includes('collectedByKey') &&
  bgExtSrc.includes('navigateToNoticeSection'),
  'Extension must navigate step-by-step via menu and deduplicate scanned cases'
);
assert.ok(syncModalSrc.includes('savingLockRef') && syncModalSrc.includes('committedKeys'), 'GSTNoticeSyncModal must prevent double-save loops');
const itemsCtrlSrc = fs.readFileSync(path.join(rootDir, 'backend/src/controllers/items.controller.js'), 'utf8');
assert.ok(itemsCtrlSrc.includes("name === 'litigation'"), 'Backend createItem must idempotently merge duplicate GST Notices/Appeals');

// ── 16. MULTI-PAGE 3 NOTICES + 3 APPEALS BIDIRECTIONAL MERGE & LINKING TESTS ──
const fullThreeNoticesAndAppeals = await reconcilePortalNoticeCases({
  client: sampleNoticeClient,
  existingRecords: [],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Notice' },
  extracted: {
    gstin: '09AABCS1234F1Z5',
    cases: [
      {
        referenceNo: 'ZD0901250001001',
        formType: 'DRC-01',
        section: '73',
        taxPeriod: '2021-22',
        issuedDate: '2025-01-10',
        replyDate: '2025-02-05',
        orderDate: '2025-03-18',
        sourceSection: 'View Notices and Orders (Main)',
        notices: [{ referenceNo: 'ZD0901250001001', issuedDate: '2025-01-10', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
        replies: [{ arn: 'AA0902250001001', filedDate: '2025-02-05' }],
        orders: [{ oioRefNo: 'ZD0903250001009', orderDate: '2025-03-18', totalDemandAmount: 85000, statusText: 'Demand Order' }],
      },
      {
        referenceNo: 'ZD0904250002002',
        formType: 'DRC-01',
        section: '74',
        taxPeriod: '2022-23',
        issuedDate: '2025-04-02',
        orderDate: '2025-06-15',
        sourceSection: 'View Notices and Orders (Main) p2',
        notices: [{ referenceNo: 'ZD0904250002002', issuedDate: '2025-04-02' }],
        orders: [{ oioRefNo: 'ZD0906250002009', orderDate: '2025-06-15', totalDemandAmount: 140000, statusText: 'Demand Created' }],
      },
      {
        referenceNo: 'ZD0907250003003',
        formType: 'DRC-01',
        section: '61',
        taxPeriod: '2023-24',
        issuedDate: '2025-07-08',
        orderDate: '2025-09-10',
        sourceSection: 'View Additional Notices and Orders (Main) p3',
        notices: [{ referenceNo: 'ZD0907250003003', issuedDate: '2025-07-08' }],
        orders: [{ oioRefNo: 'ZD0909250003009', orderDate: '2025-09-10', totalDemandAmount: 55000, statusText: 'Demand Order' }],
      },
      {
        referenceNo: 'AA0905250011111',
        sourceSectionKind: 'Appeal',
        sourceSection: 'My Applications / Appeals (Main)',
        referencedNoticeRefs: ['ZD0903250001009'],
        appeals: [{ arn: 'AA0905250011111', filedDate: '2025-05-12', textContent: 'Application for Appeal | OIO: ZD0903250001009 | Date of Filing: 12/05/2025' }],
        hearings: [{ hearingDate: '2025-08-14', textContent: 'Personal Hearing: 14/08/2025' }],
        orders: [{ oioRefNo: 'ZD0910250011999', orderDate: '2025-10-20', statusText: 'Appeal Allowed', textContent: 'FORM GST APL-04 | Appeal Allowed' }],
      },
      {
        referenceNo: 'AA0908250022222',
        sourceSectionKind: 'Appeal',
        sourceSection: 'My Applications / Appeals (Main) p2',
        referencedNoticeRefs: ['ZD0906250002009'],
        appeals: [{ arn: 'AA0908250022222', filedDate: '2025-08-01' }],
        hearings: [{ hearingDate: '2025-11-05' }],
        orders: [{ oioRefNo: 'ZD0912250022999', orderDate: '2025-12-10', statusText: 'Demand Confirmed', totalDemandAmount: 120000, textContent: 'FORM GST APL-04' }],
      },
      {
        referenceNo: 'AA0911250033333',
        sourceSectionKind: 'Appeal',
        sourceSection: 'My Applications / Appeals (Main) p2',
        referencedNoticeRefs: ['ZD0909250003009'],
        appeals: [{ arn: 'AA0911250033333', filedDate: '2025-11-18' }],
        hearings: [{ hearingDate: '2026-01-22' }],
        orders: [{ oioRefNo: 'ZD0902260033999', orderDate: '2026-02-28', statusText: 'Appeal Allowed', textContent: 'FORM GST APL-04' }],
      },
    ],
  },
});

assert.equal(fullThreeNoticesAndAppeals.recordsToSave.length, 6, 'All 3 Notices + all 3 Appeals must be preserved cleanly without truncation or duplicates');
const savedNotices3 = fullThreeNoticesAndAppeals.recordsToSave.filter(x => x.record.category === 'Notice').map(x => x.record);
const savedAppeals3 = fullThreeNoticesAndAppeals.recordsToSave.filter(x => x.record.category === 'Appeal');
assert.equal(savedNotices3.length, 3);
assert.equal(savedAppeals3.length, 3);

// Appeal 1 must merge/link cleanly with Notice 1 + OIO 1 while NOT overwriting matchedNoticeSummary
const apl1 = savedAppeals3.find(a => a.record.referenceNo === 'AA0905250011111');
assert.equal(apl1?.record.previousNoticeRef, 'ZD0901250001001');
assert.equal(apl1?.record.oioRefNo, 'ZD0903250001009');
assert.equal(apl1?.record.taxPeriod, '2021-22');
assert.equal(apl1?.record.filedDate, '2025-05-12');
assert.equal(apl1?.record.hearingDate, '2025-08-14');
assert.equal(apl1?.record.orderDate, '2025-10-20');
assert.equal(apl1?.record.status, 'Drop');
assert.ok(apl1?.linkedNoticeSummary?.referenceNo === 'ZD0901250001001', 'Appeal item must expose linkedNoticeSummary');
assert.ok(apl1?.record.noticeDocData, 'Appeal must inherit parent Notice PDF when linked');
assert.equal(savedNotices3.find(n => n.referenceNo === 'ZD0901250001001')?.aioArn, 'AA0905250011111', 'Parent Notice must record linked Appeal ARN');
assert.equal(savedNotices3.find(n => n.referenceNo === 'ZD0901250001001')?.aioDate, '2025-10-20', 'Parent Notice must record Appeal Order Date');

// Verify pagination + strict ID matching + zero My Applications / date-range search loops in extension
assert.ok(
  bgExtSrc.includes('collectAllPagesForView') &&
  bgExtSrc.includes('targetPageNum') &&
  bgExtSrc.includes('taxPeriodFromHeader') &&
  !bgExtSrc.includes('prepareMyApplicationsAppealSearch') &&
  !bgExtSrc.includes('sweepOlderWindows') &&
  bgExtSrc.includes('isPlausibleIdToken'),
  'Extension must paginate across all Notice/Appeal pages, read Tax Period from Case Details header, avoid My Applications/date loops, and never collapse Type/Desc text as IDs'
);
assert.ok(syncModalSrc.includes('savedBatchRecords') && syncModalSrc.includes('appealRefTokensInBatch'), 'Sync modal must prevent duplicate Pending Appeal creation and link Appeal <-> Notice');

// ── 17. PDF FY NORMALIZATION, SEC 61 -> SEC 73 CONSOLIDATION, APPEAL HEARING MERGE & FY APPEAL MATCHING ──
assert.equal(normalizeGstFinancialYear('Apr 2021 to Mar 2022'), '2021-22');
assert.equal(normalizeGstFinancialYear('01/04/2021 to 31/03/2022'), '2021-22');
assert.equal(normalizeGstFinancialYear('01/07/2017 to 31/03/2018'), '2017-18');
assert.equal(normalizeGstFinancialYear('2022-2023'), '2022-23');

const parsedPdfFyText = parseLitigationDocumentText(
  `FORM GST DRC-01\nRef No: ZD0905250044321\nTax Period: Apr 2021 to Mar 2022\nUnder Section 73\nDate of Issue: 10/05/2025`,
  'Notice'
);
assert.equal(parsedPdfFyText.taxPeriod, '2021-22', 'PDF date-range tax period must normalize cleanly to 2021-22 FY');

// Consolidate Sec 61 (ASMT-10 without Order) -> Sec 73 (DRC-01) for SAME FY 2021-22, while keeping ordered Sec 61 (ASMT-12) separate for FY 2022-23,
// merge Appeal Hearing Notice into matching Appeal, and link Appeal -> Notice by FY even without explicit OIO Ref!
const sec61To73AndFyAppealSync = await reconcilePortalNoticeCases({
  client: sampleNoticeClient,
  existingRecords: [],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Notice' },
  extracted: {
    gstin: '09AABCS1234F1Z5',
    cases: [
      {
        referenceNo: 'ZD0901250061001',
        formType: 'ASMT-10',
        section: '61',
        issuedDate: '2025-01-12',
        replyDate: '2025-02-01',
        statusText: 'Reply Filed',
        notices: [{ referenceNo: 'ZD0901250061001', issuedDate: '2025-01-12', textContent: 'FORM GST ASMT-10 | Financial Year: Apr 2021 to Mar 2022 | u/s 61', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
        replies: [{ arn: 'AA0902250061001', filedDate: '2025-02-01' }],
      },
      {
        referenceNo: 'ZD0904250073001',
        formType: 'DRC-01',
        section: '73',
        issuedDate: '2025-04-15',
        replyDate: '2025-05-10',
        orderDate: '2025-07-20',
        statusText: 'Demand Order Issued',
        notices: [{ referenceNo: 'ZD0904250073001', issuedDate: '2025-04-15', textContent: 'FORM GST DRC-01 | F.Y. 2021-2022 | Section 73', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
        replies: [{ arn: 'AA0905250073001', filedDate: '2025-05-10' }],
        orders: [{ oioRefNo: 'ZD0907250073999', orderDate: '2025-07-20', totalDemandAmount: 95000, statusText: 'Demand Order' }],
      },
      {
        referenceNo: 'ZD0902250061222',
        formType: 'ASMT-10',
        section: '61',
        taxPeriod: '2022-23',
        issuedDate: '2025-02-10',
        orderDate: '2025-03-25',
        statusText: 'Order Passed Drop',
        notices: [{ referenceNo: 'ZD0902250061222', issuedDate: '2025-02-10' }],
        orders: [{ oioRefNo: 'ZD0903250061299', orderDate: '2025-03-25', formType: 'ASMT-12', statusText: 'Proceedings Dropped' }],
      },
      {
        referenceNo: 'AA0909250010701',
        formType: 'APL-01',
        sourceSectionKind: 'Appeal',
        sourceSection: 'View Notices and Orders (Filter:Appeal)',
        appeals: [{ arn: 'AA0909250010701', filedDate: '2025-09-18', textContent: 'Appeal Admitted | FORM GST APL-01 | Period: 01/04/2021 to 31/03/2022' }],
        orders: [{ oioRefNo: 'ZD0912250010799', orderDate: '2025-12-22', statusText: 'Appeal Allowed', textContent: 'FORM GST APL-04 | Appeal Allowed | Financial Year: 2021-22' }],
      },
      {
        referenceNo: 'ZD0911250099111',
        isAppealHearingNotice: true,
        taxPeriod: '2021-22',
        hearingDate: '2025-11-28',
        referencedNoticeRefs: ['AA0909250010701'],
        notices: [{ referenceNo: 'ZD0911250099111', issuedDate: '2025-11-10', textContent: 'Appeal Hearing Notice for AA0909250010701 | Hearing Date: 28/11/2025 | FY 2021-22' }],
      },
    ],
  },
});

// Expected saved items = ONLY 3:
// 1) Consolidated Sec 73 Notice for FY 2021-22 (absorbed un-ordered Sec 61 ASMT-10!)
// 2) Dropped Sec 61 ASMT-12 Notice for FY 2022-23
// 3) Appeal AA0909250010701 for FY 2021-22 (with absorbed Hearing Date 2025-11-28 + FY-matched Notice!)
assert.equal(sec61To73AndFyAppealSync.recordsToSave.length, 3, 'Un-ordered Sec 61 (same FY) and Appeal Hearing Notice must consolidate cleanly into Sec 73 & Appeal without duplicate entries');
const cons73Entry = sec61To73AndFyAppealSync.recordsToSave.find(s => s.record.referenceNo === 'ZD0904250073001');
assert.ok(cons73Entry, 'Sec 73 entry for FY 2021-22 must be kept');
assert.equal(cons73Entry.consolidatedFromSec61, true, 'Sec 73 entry must flag consolidatedFromSec61');
assert.equal(cons73Entry.record.previousNoticeRef, 'ZD0901250061001', 'Sec 73 must preserve prior Sec 61 notice ref');
assert.equal(cons73Entry.record.taxPeriod, '2021-22');
assert.equal(cons73Entry.record.aioArn, 'AA0909250010701', 'Sec 73 Notice must receive Appeal ARN from FY link');

const drop61Entry = sec61To73AndFyAppealSync.recordsToSave.find(s => s.record.referenceNo === 'ZD0902250061222');
assert.equal(drop61Entry?.record.status, 'Drop', 'Ordered Sec 61 (ASMT-12) for FY 2022-23 must stay separate as Drop');

const linkedAppealEntry = sec61To73AndFyAppealSync.recordsToSave.find(s => s.record.category === 'Appeal');
assert.equal(linkedAppealEntry?.record.referenceNo, 'AA0909250010701');
assert.equal(linkedAppealEntry?.record.taxPeriod, '2021-22', 'Appeal must normalize FY from APL-01 PDF text');
assert.equal(linkedAppealEntry?.record.hearingDate, '2025-11-28', 'Appeal must absorb standalone Appeal Hearing Notice date');
assert.equal(linkedAppealEntry?.record.previousNoticeRef, 'ZD0904250073001', 'Appeal must link to FY 2021-22 Sec 73 Notice automatically by FY match');
assert.equal(linkedAppealEntry?.record.orderDate, '2025-12-22');
assert.equal(linkedAppealEntry?.record.status, 'Drop');

assert.ok(
  bgExtSrc.includes('findColFilterInput') &&
  bgExtSrc.includes('Filter:Notice') &&
  bgExtSrc.includes('Filter:Type:Appeal') &&
  bgExtSrc.includes('readSummaryHeader') &&
  bgExtSrc.includes('hearingDateFromAppealNotices') &&
  bgExtSrc.includes('isAppealHearingNotice'),
  'Extension must filter Notice/Description=Notice and Type=Appeal on View Notices and Orders and extract header Tax Period + Status + Appeal Hearing dates cleanly'
);
assert.ok(
  syncModalSrc.includes('taxPeriodValue') &&
  syncModalSrc.includes('hearingDateValue') &&
  syncModalSrc.includes('Financial Year (FY)') &&
  syncModalSrc.includes('consolidatedFromSec61'),
  'GSTNoticeSyncModal review UI must display editable FY, Hearing Date, and Sec 61->73 consolidation clarity'
);

// 18) Sec 46 / GSTR-3A exclusion + Sec 125/Audit/Summons/73 retention + preferSingleStagePdf single-PDF rule + View Case Folder resilience
const sec46AndSinglePdfSync = await reconcilePortalNoticeCases({
  client: sampleNoticeClient,
  existingRecords: [],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Notice' },
  extracted: {
    gstin: '09EGOPK8054G1ZV',
    tradeName: 'Test Traders',
    cases: [
      {
        referenceNo: 'ZD0904250046001',
        formType: 'GSTR-3A',
        section: '46',
        description: 'Notice to a Return Defaulter u/s 46',
        issuedDate: '2025-04-05',
        notices: [{ referenceNo: 'ZD0904250046001', issuedDate: '2025-04-05', pdfBase64: 'data:application/pdf;base64,SEC46' }],
      },
      {
        referenceNo: 'ZD0905250125002',
        preferSingleStagePdf: true,
        formType: 'DRC-01',
        section: '125',
        description: 'General Penalty u/s 125 Show Cause Notice',
        taxPeriod: '2023-24',
        issuedDate: '2025-05-01',
        dueDate: '2025-05-31',
        notices: [{ referenceNo: 'ZD0905250125002', issuedDate: '2025-05-01', pdfBase64: 'data:application/pdf;base64,NOTICE125' }],
        replies: [{ filedDate: '2025-05-20', pdfBase64: 'data:application/pdf;base64,REPLY125' }],
      },
      {
        referenceNo: 'ZD0906250073003',
        preferSingleStagePdf: true,
        formType: 'DRC-07',
        section: '73',
        description: 'Audit / Enforcement Order u/s 73',
        taxPeriod: '2022-23',
        issuedDate: '2025-06-01',
        dueDate: '2025-07-01',
        orderDate: '2025-09-10',
        statusText: 'Order Passed Demand',
        notices: [{ referenceNo: 'ZD0906250073003', issuedDate: '2025-06-01', pdfBase64: 'data:application/pdf;base64,NOTICE73' }],
        replies: [{ filedDate: '2025-06-25', pdfBase64: 'data:application/pdf;base64,REPLY73' }],
        orders: [{ oioRefNo: 'ZD0909250073999', orderDate: '2025-09-10', statusText: 'Demand Order', pdfBase64: 'data:application/pdf;base64,ORDER73' }],
      },
    ],
  },
});

assert.equal(sec46AndSinglePdfSync.recordsToSave.length, 2, 'Sec 46 GSTR-3A Return Defaulter must be excluded while Sec 125 & Sec 73 are kept');
assert.ok(!sec46AndSinglePdfSync.recordsToSave.some((s) => s.record.referenceNo === 'ZD0904250046001'), 'Sec 46 notice must never be saved');
const sec125Unordered = sec46AndSinglePdfSync.recordsToSave.find((s) => s.record.referenceNo === 'ZD0905250125002');
assert.equal(sec125Unordered?.record.activeDocType, 'Notice');
assert.equal(sec125Unordered?.record.noticeDocData, 'data:application/pdf;base64,NOTICE125', 'Un-ordered notice must store Notice PDF');
assert.equal(sec125Unordered?.record.replyDocData, undefined, 'preferSingleStagePdf un-ordered notice must keep Reply date without Reply binary clutter');
assert.equal(sec125Unordered?.record.filedDate, '2025-05-20');

const sec73Ordered = sec46AndSinglePdfSync.recordsToSave.find((s) => s.record.referenceNo === 'ZD0906250073003');
assert.equal(sec73Ordered?.record.activeDocType, 'Order');
assert.equal(sec73Ordered?.record.orderDocData, 'data:application/pdf;base64,ORDER73', 'Ordered notice must store Order PDF');
assert.equal(sec73Ordered?.record.noticeDocData, undefined, 'Ordered notice with preferSingleStagePdf must not keep duplicate Notice PDF');
assert.equal(sec73Ordered?.record.replyDocData, undefined, 'Ordered notice with preferSingleStagePdf must keep only Order PDF');
assert.equal(sec73Ordered?.record.orderDate, '2025-09-10');

assert.ok(
  bgExtSrc.includes('isSec46Defaulter') &&
  bgExtSrc.includes('findRowViewTrigger') &&
  bgExtSrc.includes('rowMatchTokens') &&
  bgExtSrc.includes('dlMarkerId') &&
  bgExtSrc.includes('preferSingleStagePdf') &&
  bgExtSrc.includes('checkHasFolderDom') &&
  !bgExtSrc.includes('if (collectedByKey.size > 0 && !targetNotice) continue;'),
  'Extension must exclude Sec 46 GSTR-3A, always inspect Additional Notices View Case Folders with robust row/page matching, and tag preferSingleStagePdf'
);

// 19) Ensure CSV exports across ClientHub & Audit Trail use Blob-backed exportToCSV (never data:text/csv encodeURI which truncates at '#')
for (const relPath of [
  'pages/ClientHub/GSTPortfolio.tsx',
  'pages/ClientHub/GstMasterPortfolio.tsx',
  'pages/ClientHub/ITPortfolio.tsx',
  'pages/ClientHub/ItMasterPortfolio.tsx',
  'pages/Administration/Trash.tsx',
]) {
  const src = fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
  assert.ok(!src.includes('data:text/csv'), `${relPath} must use Blob exportToCSV instead of data:text/csv URI`);
  assert.ok(src.includes('exportToCSV('), `${relPath} must call shared exportToCSV`);
}
const exportUtilsSrc = fs.readFileSync(path.join(process.cwd(), 'exportUtils.ts'), 'utf8');
assert.ok(exportUtilsSrc.includes('new Blob') && exportUtilsSrc.includes('revokeObjectURL'), 'exportToCSV must use Blob + revokeObjectURL');

// 20) Separate Drive folders for GST Certificates vs Notices/Orders + Background Gmail Watcher
const googleWsSrc = fs.readFileSync(path.join(process.cwd(), 'services/googleWorkspace.ts'), 'utf8');
const vaultPanelSrc = fs.readFileSync(path.join(process.cwd(), 'components/GoogleVaultSettingsPanel.tsx'), 'utf8');
const litDocVaultSrc = fs.readFileSync(path.join(process.cwd(), 'components/LitigationDocumentModal.tsx'), 'utf8');
const dashboardSrc = fs.readFileSync(path.join(process.cwd(), 'pages/Primary/Dashboard.tsx'), 'utf8');

assert.ok(
  googleWsSrc.includes('noticeDriveFolderName') &&
  googleWsSrc.includes('Clientify GST Certificates') &&
  googleWsSrc.includes('Clientify GST Notices & Orders') &&
  googleWsSrc.includes('GOOGLE_TOKEN_EXPIRY_KEY') &&
  googleWsSrc.includes('GOOGLE_DRIVE_TOKEN_STORAGE_KEY') &&
  googleWsSrc.includes('connectGoogleDriveAccount') &&
  googleWsSrc.includes('getGoogleDriveAccessToken') &&
  googleWsSrc.includes('error_callback'),
  'googleWorkspace must configure separate Drive folders, support separate Drive and Gmail Watch OAuth slots, track token expiry, and handle OAuth error_callback without hanging'
);
assert.ok(
  vaultPanelSrc.includes('noticeDriveFolderName') &&
  vaultPanelSrc.includes('autoBackgroundMailWatch') &&
  vaultPanelSrc.includes('GST Certificate Drive Folder') &&
  vaultPanelSrc.includes('driveEmail') &&
  vaultPanelSrc.includes('handleConnectDrive'),
  'GoogleVaultSettingsPanel must expose separate Certificate/Notice folders, dual Drive/Mail Watch accounts, and background Gmail watch toggle'
);
assert.ok(
  syncModalSrc.includes('previousNoticeDriveId') &&
  syncModalSrc.includes('driveArchivedCount') &&
  litDocVaultSrc.includes('handleSyncActiveDocToDrive') &&
  dashboardSrc.includes('runAppOpenWatch') &&
  dashboardSrc.includes('shouldRunAppOpenMailWatch'),
  'Notice Sync modal, Document viewer, and Dashboard must support Drive Notice/Order archiving and app-open incremental Gmail watch'
);

// 21) 24x7 Google Apps Script 10-min webhook: Return/Challan auto-update + Notice/Order manual review queue
const mockItemsStore = [
  {
    _id: 'cli-web-1',
    name: 'client',
    createdBy: 'u1',
    data: {
      id: 'cli-web-1',
      tradeName: 'Shree Traders',
      gstProfile: { gstin: '09AABCS1234F1Z5', regType: 'Regular', filingFreq: 'Monthly' },
    },
  },
];
const setDeepMock = (obj, pathStr, val) => {
  const parts = pathStr.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = val;
};
const mockItemsColl = {
  async findOne(filter) {
    return mockItemsStore.find(d => d.name === filter.name && (!filter.createdBy?.$in || filter.createdBy.$in.includes(d.createdBy))) || null;
  },
  find(filter) {
    const res = mockItemsStore.filter(d => d.name === filter.name && (!filter.createdBy?.$in || filter.createdBy.$in.includes(d.createdBy)));
    return { toArray: async () => res };
  },
  async insertOne(doc) {
    mockItemsStore.push({ ...doc, _id: `doc_${mockItemsStore.length + 1}` });
    return { insertedId: `doc_${mockItemsStore.length}` };
  },
  async findOneAndUpdate(filter, upd, opts) {
    let doc = filter._id
      ? mockItemsStore.find(d => d._id === filter._id)
      : mockItemsStore.find(d => d.name === filter.name && d.createdBy === filter.createdBy);
    if (!doc && opts?.upsert) {
      doc = { _id: `doc_${mockItemsStore.length + 1}`, ...(upd.$setOnInsert || {}) };
      mockItemsStore.push(doc);
    }
    if (doc && upd.$set) {
      for (const [k, v] of Object.entries(upd.$set)) setDeepMock(doc, k, v);
    }
    return doc;
  },
};

const webhookRes = await processWebhookMessagesForTenant({
  itemsColl: mockItemsColl,
  userMatches: ['u1'],
  creatorId: 'u1',
  creatorName: 'tester',
  messages: [
    {
      id: 'mail_ret_1',
      subject: 'GSTR-3B for the period November 2025-26 successfully filed for GSTIN 09AABCS1234F1Z5',
      bodyText: 'Dear SHREE TRADERS, Your GSTR-3B for November 2025-26 has been filed on 20/12/2025 with ARN AA0912250099999.',
      internalDate: Date.now(),
      attachments: [],
    },
    {
      id: 'mail_not_1',
      subject: 'Notice u/s 73 Form GST DRC-01 issued for GSTIN 09AABCS1234F1Z5',
      bodyText: 'Show Cause Notice DRC-01 Ref ZD0912250088888 issued for FY 2022-23.',
      internalDate: Date.now(),
      attachments: [
        {
          attachmentId: '0',
          filename: 'NOTICE_DRC01_88888.pdf',
          mimeType: 'application/pdf',
          size: 12000,
          driveId: 'drv-notice-1',
          driveUrl: 'https://drive.google.com/file/d/drv-notice-1/view',
        },
      ],
    },
  ],
});

assert.equal(webhookRes.returnsUpdated, 1, 'Webhook must auto-update GSTR-3B return filing');
assert.equal(webhookRes.queuedLitigationMails, 1, 'Webhook must queue Notice mail for manual review instead of auto-saving Litigation record');
const monthlyDoc = mockItemsStore.find(d => d.name === 'app_data_clientify_monthly_filing_v3');
assert.equal(monthlyDoc?.data?.['2025-26_November']?.['cli-web-1']?.r3b, 'Filed', 'Monthly GSTR-3B must be marked Filed');
const cloudQueueDoc = mockItemsStore.find(d => d.name === `app_data_${CLOUD_MAIL_QUEUE_KEY}`);
assert.equal(cloudQueueDoc?.data?.length, 1);
assert.equal(cloudQueueDoc?.data?.[0]?.attachments?.[0]?.driveId, 'drv-notice-1', 'Queued Notice mail must preserve Drive file link');
assert.ok(!mockItemsStore.some(d => d.name === 'litigation'), 'Notice mail must NOT auto-create Litigation record before manual confirmation');

const generatedScript = buildGoogleAppsScriptSource({
  webhookUrl: 'https://clientifyoffice.onrender.com/api/gst/mail-webhook',
  webhookToken: 'test_token_123',
});
assert.ok(
  generatedScript.includes('everyMinutes(10)') &&
  generatedScript.includes('installEvery10MinTrigger') &&
  generatedScript.includes('Clientify GST Notices & Orders') &&
  generatedScript.includes('Clientify GST Certificates'),
  'Generated Google Apps Script must configure 10-minute trigger and separate Drive folders'
);

// 22) Null-safe Returns & Challans log handling in NoticeMailInbox (regression test for null amount crash + Mail Date column)
const noticeMailInboxSrc = fs.readFileSync(path.join(process.cwd(), 'pages/LitigationSuite/NoticeMailInbox.tsx'), 'utf8');
assert.ok(
  noticeMailInboxSrc.includes('function formatInrAmount') &&
  noticeMailInboxSrc.includes('function formatMailDateTime') &&
  noticeMailInboxSrc.includes('>Mail Date<') &&
  noticeMailInboxSrc.includes("Number.isFinite") &&
  !noticeMailInboxSrc.includes('log.amount.toLocaleString') &&
  !noticeMailInboxSrc.includes('lit.totalDemandAmount.toLocaleString'),
  'NoticeMailInbox must safely format nullable amount/demand numbers via formatInrAmount and render Mail Date columns in both tabs'
);

const sampleChallanEpoch = Date.UTC(2026, 11, 15, 18, 30, 0);
const challanOnlyRes = await processWebhookMessagesForTenant({
  itemsColl: mockItemsColl,
  userMatches: ['u1'],
  creatorId: 'u1',
  creatorName: 'tester',
  messages: [
    {
      id: 'mail_challan_no_amt',
      subject: 'Transaction Alert: GSTIN/ Temporary ID: 09AABCS1234F1Z5',
      bodyText: 'Payment against CPIN 26120900199999 recorded for GSTIN 09AABCS1234F1Z5.',
      dateHeader: 'Tue, 15 Dec 2026 18:30:00 +0000',
      internalDate: sampleChallanEpoch,
      attachments: [],
    },
  ],
});
assert.equal(challanOnlyRes.challansLogged, 1);
const challanLogDoc = mockItemsStore.find(d => d.name === 'app_data_clientify_gst_challan_return_mail_log_v1');
const savedChallanEntry = (challanLogDoc?.data || []).find(x => x?.mailId === 'mail_challan_no_amt');
assert.ok(savedChallanEntry, 'Challan log entry must be saved');
assert.equal('amount' in savedChallanEntry, false, 'Challan log entry without parsed amount must omit null amount key');
assert.equal(savedChallanEntry.internalDate, sampleChallanEpoch, 'Challan log entry must store mail internalDate');
assert.ok(savedChallanEntry.mailDate, 'Challan log entry must store mailDate header when provided');

// 23) Permanent server-side Google OAuth refresh_token encryption, callback, dual slots & invalid_grant handling
const {
  createGoogleOAuthHandlers,
  GOOGLE_OAUTH_TOKENS_KEY,
  GOOGLE_OAUTH_CLIENT_CONFIG_KEY,
  encryptSecret,
  decryptSecret,
} = await import('../backend/src/controllers/googleOAuth.controller.js');

const cipherSample = encryptSecret('GOCSPX-sample-secret-123');
assert.ok(cipherSample.startsWith('enc:v1:') && !cipherSample.includes('GOCSPX-sample'), 'Client secrets & refresh tokens must be AES-256-GCM encrypted');
assert.equal(decryptSecret(cipherSample), 'GOCSPX-sample-secret-123');

const oauthStore = [];
const oauthColl = {
  async findOne(query) {
    const names = query?.name ? [query.name] : [];
    const uids = query?.createdBy?.$in || [];
    return oauthStore.find(d => names.includes(d.name) && uids.some(u => String(u) === String(d.createdBy))) || null;
  },
  async findOneAndUpdate(filter, update) {
    const idx = oauthStore.findIndex(d => d._id === filter._id);
    if (idx >= 0 && update.$set) {
      oauthStore[idx] = { ...oauthStore[idx], ...update.$set };
      return { value: oauthStore[idx] };
    }
    return { value: null };
  },
  async insertOne(doc) {
    const entry = { _id: `oauth_${oauthStore.length + 1}`, ...doc };
    oauthStore.push(entry);
    return { insertedId: entry._id };
  },
};

function makeMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    contentType: '',
    status(c) { this.statusCode = c; return this; },
    type(t) { this.contentType = t; return this; },
    json(j) { this.body = j; return this; },
    send(s) { this.body = s; return this; },
  };
  return res;
}

let mockGoogleMode = 'normal';
let tokenFetchCalls = 0;
const oauthHandlers = createGoogleOAuthHandlers({
  getCollectionFn: () => oauthColl,
  getClientIdFn: () => 'test-client-id.apps.googleusercontent.com',
  fetchFn: async (url) => {
    if (String(url).includes('oauth2.googleapis.com/token')) {
      tokenFetchCalls++;
      if (mockGoogleMode === 'invalid_grant') {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }),
        };
      }
      if (mockGoogleMode === 'exchange_drive') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: 'drive-access-1',
            refresh_token: 'drive-refresh-1',
            expires_in: 3600,
            scope: 'https://www.googleapis.com/auth/drive.file',
          }),
        };
      }
      if (mockGoogleMode === 'refresh_primary') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: 'primary-access-refreshed-2',
            expires_in: 3600,
            scope: 'https://www.googleapis.com/auth/gmail.readonly',
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'primary-access-1',
          refresh_token: 'primary-refresh-1',
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send',
        }),
      };
    }
    if (String(url).includes('userinfo')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          email: mockGoogleMode === 'exchange_drive' ? 'clientifyoffice@gmail.com' : 'narendrarsrivastava@gmail.com',
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  },
});

const prevEnvSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;

const saveSecRes = makeMockRes();
await oauthHandlers.saveGoogleOAuthClientConfig(
  { user: { _id: 'u_oauth', username: 'tester' }, body: { clientSecret: 'GOCSPX-vault-secret-xyz' } },
  saveSecRes
);
assert.equal(saveSecRes.statusCode, 200);
assert.equal(saveSecRes.body.hasClientSecret, true);

const statusBeforeRes = makeMockRes();
await oauthHandlers.getGoogleOAuthStatus({ user: { _id: 'u_oauth', username: 'tester' } }, statusBeforeRes);
assert.equal(statusBeforeRes.body.hasClientSecret, true);
assert.equal(JSON.stringify(statusBeforeRes.body).includes('GOCSPX-vault-secret-xyz'), false, 'Status endpoint must never leak raw clientSecret');
assert.ok(oauthStore.find(d => d.name === `app_data_${GOOGLE_OAUTH_CLIENT_CONFIG_KEY}`)?.data?.clientSecretEnc?.startsWith('enc:v1:'));

// Start + callback for primary (narendrarsrivastava@gmail.com)
const startPrimRes = makeMockRes();
await oauthHandlers.startGoogleOAuth(
  {
    user: { _id: 'u_oauth', username: 'tester' },
    headers: { host: 'clientifyoffice.onrender.com', 'x-forwarded-proto': 'https' },
    body: {
      slot: 'primary',
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      loginHint: 'narendrarsrivastava@gmail.com',
      frontendOrigin: 'https://clientifyoffice.netlify.app',
    },
  },
  startPrimRes
);
assert.equal(startPrimRes.statusCode, 200);
const primUrl = new URL(startPrimRes.body.authUrl);
assert.equal(primUrl.searchParams.get('access_type'), 'offline');
assert.equal(primUrl.searchParams.get('prompt'), 'consent');
assert.equal(primUrl.searchParams.get('redirect_uri'), 'https://clientifyoffice.onrender.com/api/google-oauth/callback');
const primState = primUrl.searchParams.get('state');

const cbPrimRes = makeMockRes();
await oauthHandlers.handleGoogleOAuthCallback({ query: { code: 'auth_code_prim', state: primState } }, cbPrimRes);
assert.equal(cbPrimRes.statusCode, 200);
assert.ok(String(cbPrimRes.body).includes('narendrarsrivastava@gmail.com') && String(cbPrimRes.body).includes('primary-access-1'));

// Start + callback for drive slot (clientifyoffice@gmail.com)
mockGoogleMode = 'exchange_drive';
const startDriveRes = makeMockRes();
await oauthHandlers.startGoogleOAuth(
  {
    user: { _id: 'u_oauth', username: 'tester' },
    headers: { host: 'localhost:3000' },
    body: {
      slot: 'drive',
      scopes: ['https://www.googleapis.com/auth/drive.file'],
      loginHint: 'clientifyoffice@gmail.com',
      frontendOrigin: 'http://localhost:3000',
    },
  },
  startDriveRes
);
const driveState = new URL(startDriveRes.body.authUrl).searchParams.get('state');
const cbDriveRes = makeMockRes();
await oauthHandlers.handleGoogleOAuthCallback({ query: { code: 'auth_code_drive', state: driveState } }, cbDriveRes);
assert.equal(cbDriveRes.statusCode, 200);
assert.ok(String(cbDriveRes.body).includes('clientifyoffice@gmail.com') && String(cbDriveRes.body).includes('drive-access-1'));

// Simulate expiry of primary slot -> auto-refresh fetches brand-new token silently without touching drive slot
const tokensDoc = oauthStore.find(d => d.name === `app_data_${GOOGLE_OAUTH_TOKENS_KEY}`);
tokensDoc.data.primary.expiresAt = Date.now() - 10_000;
mockGoogleMode = 'refresh_primary';
const callsBeforeRefresh = tokenFetchCalls;
const refreshRes = makeMockRes();
await oauthHandlers.refreshGoogleOAuthTokens(
  { user: { _id: 'u_oauth', username: 'tester' }, body: { slot: 'all' } },
  refreshRes
);
assert.equal(refreshRes.statusCode, 200);
assert.equal(refreshRes.body.primary.ok, true);
assert.equal(refreshRes.body.primary.accessToken, 'primary-access-refreshed-2');
assert.equal(refreshRes.body.drive.ok, true);
assert.equal(refreshRes.body.drive.accessToken, 'drive-access-1', 'Drive slot must stay valid without redundant refresh');
assert.equal(tokenFetchCalls - callsBeforeRefresh, 1, 'Only expired slot should hit Google token endpoint');

// Invalid grant marks needsReauth without throwing HTTP 401
tokensDoc.data.primary.expiresAt = Date.now() - 10_000;
mockGoogleMode = 'invalid_grant';
const revRes = makeMockRes();
await oauthHandlers.refreshGoogleOAuthTokens(
  { user: { _id: 'u_oauth', username: 'tester' }, body: { slot: 'primary', force: true } },
  revRes
);
assert.equal(revRes.statusCode, 200);
assert.equal(revRes.body.ok, false);
assert.equal(revRes.body.needsReauth, true);

if (prevEnvSecret !== undefined) process.env.GOOGLE_OAUTH_CLIENT_SECRET = prevEnvSecret;

// 24) Transaction Alert Challan Paid -> oldest pending return inference (Monthly Oct-before-Nov & QRMP Quarterly) + Remove/Clear/Auto-Hide/Notifications
const { resolveTargetChallanPeriodForClient } = await import('../shared/gstPortalParser.js');

const challanStore = [
  {
    _id: 'c_mon_1',
    name: 'client',
    createdBy: 'u_chal',
    data: {
      id: 'c_mon_1',
      tradeName: 'Jai Ganesh Monthly',
      gstProfile: { gstin: '09INUPS4805J1Z0', regType: 'Regular', filingFreq: 'Monthly', regDate: '2023-01-01' },
    },
  },
  {
    _id: 'c_qtr_1',
    name: 'client',
    createdBy: 'u_chal',
    data: {
      id: 'c_qtr_1',
      tradeName: 'Raj Trading QRMP',
      gstProfile: { gstin: '09ABJPK6785A1ZG', regType: 'Regular', filingFreq: 'Quarterly', regDate: '2023-01-01' },
    },
  },
  {
    _id: 'app_mon',
    name: 'app_data_clientify_monthly_filing_v3',
    createdBy: 'u_chal',
    data: {
      '2025-26_December': { c_mon_1: { r1: true, r3b: 'Filed' } },
      '2025-26_January': { c_mon_1: { r1: true, r3b: 'Filed' } },
      '2025-26_February': { c_mon_1: { r1: true, r3b: 'Filed' } },
      '2025-26_March': { c_mon_1: { r1: true, r3b: 'Filed' } },
      '2026-27_April': { c_mon_1: { r1: true, r3b: 'Filed' } },
      '2026-27_May': { c_mon_1: { r1: true, r3b: 'Filed' } },
      '2026-27_June': { c_mon_1: { r1: true, r3b: 'Filed' } },
      '2026-27_July': { c_mon_1: { r1: true, r3b: 'Filed' } },
      '2026-27_August': { c_mon_1: { r1: true, r3b: 'Filed' } },
      '2026-27_September': { c_mon_1: { r1: true, r3b: 'Filed' } },
      // October & November both Pending -> Dec 15 Challan must pick October first!
    },
  },
  {
    _id: 'app_qtr',
    name: 'app_data_clientify_quarterly_filing_v3',
    data: {
      '2025-26_March': { c_qtr_1: { r1: true, r3b: 'Filed' } },
      '2026-27_June': { c_qtr_1: { r1: true, r3b: 'Filed' } },
      '2026-27_September': { c_qtr_1: { r1: true, r3b: 'Filed' } },
      // Q3 (December key) still Pending -> Dec 15 Challan must pick December (Q3)!
    },
    createdBy: 'u_chal',
  },
];

const challanColl = {
  find(query) {
    const names = query?.name ? [query.name] : [];
    const uids = query?.createdBy?.$in || [];
    const matched = challanStore.filter(d => names.includes(d.name) && uids.some(u => String(u) === String(d.createdBy)));
    return { async toArray() { return matched; } };
  },
  async findOne(query) {
    const arr = await this.find(query).toArray();
    return arr[0] || null;
  },
  async findOneAndUpdate(filter, update) {
    const doc = challanStore.find(d => (filter._id ? d._id === filter._id : d.name === filter.name));
    if (doc && update?.$set) {
      for (const [k, v] of Object.entries(update.$set)) {
        if (k === 'updatedAt') { doc.updatedAt = v; continue; }
        if (k.startsWith('data.')) {
          const parts = k.slice(5).split('.');
          let cur = doc.data;
          for (let i = 0; i < parts.length - 1; i++) {
            cur[parts[i]] = cur[parts[i]] || {};
            cur = cur[parts[i]];
          }
          cur[parts[parts.length - 1]] = v;
        } else {
          doc[k] = v;
        }
      }
      return { value: doc };
    }
    return { value: null };
  },
  async insertOne(doc) {
    const item = { _id: `ch_${challanStore.length + 1}`, ...doc };
    challanStore.push(item);
    return { insertedId: item._id };
  },
};

const freshClientPick = resolveTargetChallanPeriodForClient({
  client: { id: 'c_fresh', gstProfile: { gstin: '09FRESH1234F1Z5', regType: 'Regular', filingFreq: 'Monthly', regDate: '2020-01-01' } },
  parsed: { gstin: '09FRESH1234F1Z5' },
  paymentDateInput: Date.UTC(2026, 11, 15, 10, 0, 0),
  monthlyExisting: {},
  quarterlyExisting: {},
  compExisting: {},
});
assert.equal(freshClientPick?.monthName, 'November', 'Fresh client with zero Filed history must pick running filing month (November) on Dec 15 payment');

const directPick = resolveTargetChallanPeriodForClient({
  client: challanStore[0].data,
  parsed: { gstin: '09INUPS4805J1Z0' },
  paymentDateInput: Date.UTC(2026, 11, 15, 10, 0, 0),
  monthlyExisting: challanStore[2].data,
  quarterlyExisting: challanStore[3].data,
  compExisting: {},
});
assert.equal(directPick?.mode, 'monthly');
assert.equal(directPick?.fy, '2026-27');
assert.equal(directPick?.monthName, 'October', 'When October is still Pending while November is active, Dec Challan must mark October first');

const emittedEvents = [];
const mockIo = { to: () => ({ emit: (ev, payload) => emittedEvents.push({ ev, payload }) }) };

const chalWebhookRes = await processWebhookMessagesForTenant({
  itemsColl: challanColl,
  userMatches: ['u_chal'],
  creatorId: 'u_chal',
  creatorName: 'tester',
  io: mockIo,
  messages: [
    {
      id: 'm_chal_oct',
      subject: 'Transaction Alert: GSTIN/ Temporary ID: 09INUPS4805J1Z0',
      bodyText: 'Payment against CPIN 26120900193714 successful on 15/12/2026.',
      internalDate: Date.UTC(2026, 11, 15, 10, 0, 0),
      attachments: [],
    },
    {
      id: 'm_chal_nov',
      subject: 'Transaction Alert: GSTIN/ Temporary ID: 09INUPS4805J1Z0',
      bodyText: 'Payment against CPIN 26120900199998 successful on 16/12/2026.',
      internalDate: Date.UTC(2026, 11, 16, 10, 0, 0),
      attachments: [],
    },
    {
      id: 'm_chal_qtr',
      subject: 'Transaction Alert: GSTIN/ Temporary ID: 09ABJPK6785A1ZG',
      bodyText: 'Payment against CPIN 26120900152289 successful on 15/12/2026.',
      internalDate: Date.UTC(2026, 11, 15, 11, 0, 0),
      attachments: [],
    },
  ],
});

assert.equal(chalWebhookRes.challansLogged, 3);
assert.equal(challanStore[2].data['2026-27_October']?.c_mon_1?.r3b, 'Challan Paid', 'First challan must mark pending October GSTR-3B as Challan Paid');
assert.equal(challanStore[2].data['2026-27_November']?.c_mon_1?.r3b, 'Challan Paid', 'Second challan in same batch must advance to November GSTR-3B Challan Paid');
assert.equal(challanStore[3].data['2026-27_December']?.c_qtr_1?.r3b, 'Challan Paid', 'Quarterly QRMP challan must update Q3 (December key) to Challan Paid');
assert.equal(emittedEvents.length, 1, 'Webhook must emit socket notification event with entries');
assert.equal(emittedEvents[0].payload?.entries?.length, 3);

const inboxV2Src = fs.readFileSync(path.join(process.cwd(), 'pages/LitigationSuite/NoticeMailInbox.tsx'), 'utf8');
assert.ok(
  inboxV2Src.includes('handleRemoveReturnLog') &&
  inboxV2Src.includes('handleClearAllReturnLogs') &&
  inboxV2Src.includes('autoHideFiledChallans') &&
  inboxV2Src.includes('Hide Filed Challans') &&
  inboxV2Src.includes('handleApplyChallanToReturn'),
  'NoticeMailInbox must expose Remove, Clear Log, Hide Filed Challans toggle, and Mark Return action'
);

// 25. Regression tests for live Dec 2026 GSTN GSTR-1 & HTML GSTR-3B Return Filed emails (AB... ARNs & wording)
console.log('Running live GSTN GSTR-1 / GSTR-3B AB-prefix ARN & HTML Table regression tests...');

// 25a. Live GSTN GSTR-1 plain-text email (CAR POINT, AB0911263038934, Tax period :112026)
const liveGstr1CarPoint = parseGstEmailMessage({
  subject: 'Intimation of ARN generated on submission of Return of Outward Supplies - GSTR1',
  snippet: 'Acknowledgement Reference Number(ARN) AB0911263038934',
  bodyText: [
    'Dear Taxpayer,',
    '',
    'You have filed the Return/ Statement successfully at the GST Common Portal. Details of the Return/ Statement filed are below:',
    '',
    'GSTIN :09ACYPT0867G1ZR',
    'Trade Name, if any :CAR POINT',
    'Form No. :GSTR1',
    'Form Description :formDesc',
    'Tax period :112026',
    'Date and Time of filing :15/12/2026 20:29',
    'Acknowledgement Reference Number(ARN) AB0911263038934',
  ].join('\n'),
  internalDate: Date.UTC(2026, 11, 15, 14, 59, 0),
});
assert.equal(liveGstr1CarPoint.emailType, 'RETURN_FILED', 'Live GSTN GSTR-1 with AB ARN must classify as RETURN_FILED');
assert.equal(liveGstr1CarPoint.gstin, '09ACYPT0867G1ZR');
assert.equal(liveGstr1CarPoint.tradeName, 'CAR POINT');
assert.equal(liveGstr1CarPoint.arn, 'AB0911263038934');
assert.equal(liveGstr1CarPoint.returnType, 'GSTR-1');
assert.equal(liveGstr1CarPoint.fy, '2026-27');
assert.equal(liveGstr1CarPoint.monthName, 'November');
assert.equal(liveGstr1CarPoint.eventDate, '2026-12-15');

// 25b. Forwarded GSTR-1 email (must still extract Tax period :112026, not Forwarded header Dec 2026 date)
const liveFwdGstr1 = parseGstEmailMessage({
  subject: 'Fwd: Intimation of ARN generated on submission of Return of Outward Supplies - GSTR1',
  bodyText: [
    '---------- Forwarded message ---------',
    'From: <donotreply@gst.gov.in>',
    'Date: Mon, Dec 14, 2026 at 10:15 AM',
    'Subject: Intimation of ARN generated on submission of Return of Outward Supplies - GSTR1',
    '',
    'You have filed the Return/ Statement successfully at the GST Common Portal.',
    'GSTIN :09BBCPT1122G1Z9',
    'Trade Name, if any :TANISHKA ENTERPRISES',
    'Form No. :GSTR1',
    'Tax period :112026',
    'Date and Time of filing :11/12/2026 17:42',
    'Acknowledgement Reference Number(ARN) AB0911262100456',
  ].join('\n'),
  internalDate: Date.UTC(2026, 11, 14, 4, 45, 0),
});
assert.equal(liveFwdGstr1.emailType, 'RETURN_FILED');
assert.equal(liveFwdGstr1.arn, 'AB0911262100456');
assert.equal(liveFwdGstr1.monthName, 'November', 'Labeled Tax period :112026 must override forwarded header date');
assert.equal(liveFwdGstr1.fy, '2026-27');

// 25c. HTML-only GSTR-3B table email (JAI GANESH ENTERPRISES, boilerplate text/plain + HTML table)
const liveHtmlGstr3b = parseGstEmailMessage({
  subject: 'Acknowledgment (ARN) on filing of GSTR-3B',
  bodyText: 'Dear Taxpayer, Your return summary is enclosed in the HTML table.',
  bodyHtml: `
    <div>
      <p>Dear Sir/Madam,</p>
      <table>
        <tr><td>GSTIN</td><td>: 09INUPS4805J1Z0</td></tr>
        <tr><td>Trade Name</td><td>: JAI GANESH ENTERPRISES</td></tr>
        <tr><td>Form</td><td>: GSTR-3B</td></tr>
        <tr><td>Form Description</td><td>: Monthly</td></tr>
        <tr><td>Return Period</td><td>: 112026</td></tr>
        <tr><td>Financial Year</td><td>: 2026-27</td></tr>
        <tr><td>ARN</td><td>: AB0911263046672</td></tr>
      </table>
    </div>
  `,
  internalDate: Date.UTC(2026, 11, 15, 16, 10, 0),
});
assert.equal(liveHtmlGstr3b.emailType, 'RETURN_FILED', 'HTML table GSTR-3B with AB ARN must classify as RETURN_FILED');
assert.equal(liveHtmlGstr3b.gstin, '09INUPS4805J1Z0');
assert.equal(liveHtmlGstr3b.tradeName, 'JAI GANESH ENTERPRISES');
assert.equal(liveHtmlGstr3b.arn, 'AB0911263046672');
assert.equal(liveHtmlGstr3b.returnType, 'GSTR-3B');
assert.equal(liveHtmlGstr3b.fy, '2026-27');
assert.equal(liveHtmlGstr3b.monthName, 'November');

// 25d. Defaulter notice (FORM GST GSTR-3A) mentioning GSTR-3B non-filing must NOT mark RETURN_FILED
const gstr3aDefaulter = parseGstEmailMessage({
  subject: 'Notice to Return Defaulter u/s 46 - FORM GST GSTR-3A',
  bodyText: 'GSTIN: 09ACYPT0867G1ZR. Reference No: ZD0912260099111. You have not filed GSTR-3B for Return Period : 112026. Please file within 15 days.',
});
assert.equal(gstr3aDefaulter.emailType, 'NOTICE_ISSUED', 'GSTR-3A defaulter notice must classify as NOTICE_ISSUED, never RETURN_FILED');

// 25e. Quarter label in Tax Period must resolve quarter cleanly without mistaking Oct as monthly October
const qtrPeriodRes = extractGstEmailPeriod('Form No. :GSTR1\nTax period : Oct-Dec 2026\nFinancial Year : 2026-27');
assert.equal(qtrPeriodRes.quarterLabel, 'October-December (Q3)');
assert.equal(qtrPeriodRes.quarterEndMonth, 'December');
assert.equal(qtrPeriodRes.fy, '2026-27');

// 25f. End-to-end webhook sync marks CAR POINT r1=true and JAI GANESH r3b='Filed' for 2026-27_November
const g1SyncStore = [
  {
    _id: 'g1_c1',
    name: 'client',
    createdBy: 'u_g1',
    data: { id: 'cli_car', tradeName: 'CAR POINT', legalName: 'CAR POINT', gstProfile: { gstin: '09ACYPT0867G1ZR', regType: 'Regular', filingFreq: 'Monthly', regDate: '2020-01-01' } },
  },
  {
    _id: 'g1_c2',
    name: 'client',
    createdBy: 'u_g1',
    data: { id: 'cli_jai', tradeName: 'JAI GANESH ENTERPRISES', legalName: 'JAI GANESH ENTERPRISES', gstProfile: { gstin: '09INUPS4805J1Z0', regType: 'Regular', filingFreq: 'Monthly', regDate: '2020-01-01' } },
  },
  {
    _id: 'g1_mon',
    name: 'app_data_clientify_monthly_filing_v3',
    createdBy: 'u_g1',
    data: {},
  },
  {
    _id: 'g1_log',
    name: 'app_data_clientify_gst_challan_return_mail_log_v1',
    createdBy: 'u_g1',
    data: [],
  },
];
const g1Coll = {
  find(query) {
    const matched = g1SyncStore.filter(d => (!query.name || d.name === query.name) && (!query.createdBy?.$in || query.createdBy.$in.includes(d.createdBy)));
    return { async toArray() { return matched; } };
  },
  async findOne(query) {
    const arr = await this.find(query).toArray();
    return arr[0] || null;
  },
  async findOneAndUpdate(filter, update) {
    const doc = g1SyncStore.find(d => (filter._id ? d._id === filter._id : d.name === filter.name));
    if (doc && update?.$set) {
      for (const [k, v] of Object.entries(update.$set)) {
        if (k === 'updatedAt') { doc.updatedAt = v; continue; }
        if (k.startsWith('data.')) {
          const parts = k.slice(5).split('.');
          let cur = doc.data;
          for (let i = 0; i < parts.length - 1; i++) {
            cur[parts[i]] = cur[parts[i]] || {};
            cur = cur[parts[i]];
          }
          cur[parts[parts.length - 1]] = v;
        } else {
          doc[k] = v;
        }
      }
      return { value: doc };
    }
    return { value: null };
  },
  async insertOne(doc) {
    const item = { _id: `g1_${g1SyncStore.length + 1}`, ...doc };
    g1SyncStore.push(item);
    return { insertedId: item._id };
  },
};

const g1WebhookRes = await processWebhookMessagesForTenant({
  itemsColl: g1Coll,
  userMatches: ['u_g1'],
  creatorId: 'u_g1',
  creatorName: 'tester',
  messages: [
    {
      id: 'm_car_g1',
      subject: 'Intimation of ARN generated on submission of Return of Outward Supplies - GSTR1',
      bodyText: 'You have filed the Return/ Statement successfully at the GST Common Portal.\nGSTIN :09ACYPT0867G1ZR\nTrade Name, if any :CAR POINT\nForm No. :GSTR1\nTax period :112026\nDate and Time of filing :15/12/2026 20:29\nAcknowledgement Reference Number(ARN) AB0911263038934',
      internalDate: Date.UTC(2026, 11, 15, 14, 59, 0),
      attachments: [],
    },
    {
      id: 'm_jai_3b',
      subject: 'Acknowledgment (ARN) on filing of GSTR-3B',
      bodyText: '',
      bodyHtml: '<table><tr><td>GSTIN</td><td>: 09INUPS4805J1Z0</td></tr><tr><td>Form</td><td>: GSTR-3B</td></tr><tr><td>Return Period</td><td>: 112026</td></tr><tr><td>Financial Year</td><td>: 2026-27</td></tr><tr><td>ARN</td><td>: AB0911263046672</td></tr></table>',
      internalDate: Date.UTC(2026, 11, 15, 16, 10, 0),
      attachments: [],
    },
  ],
});
assert.equal(g1WebhookRes.returnsUpdated, 2, 'Both GSTR-1 and HTML GSTR-3B AB-ARN mails must auto-update returnsUpdated=2');
assert.equal(g1SyncStore[2].data['2026-27_November']?.cli_car?.r1, true, 'CAR POINT GSTR-1 (r1) for Nov 2026-27 must be marked true');
assert.equal(g1SyncStore[2].data['2026-27_November']?.cli_jai?.r3b, 'Filed', 'JAI GANESH GSTR-3B (r3b) for Nov 2026-27 must be marked Filed');

// 25g. Verify Gmail query & Apps Script template exclude EVC OTP spam, Income Tax mails & quota-burn IDs, and cap up to 500 mails
const gwSrc = fs.readFileSync(path.join(process.cwd(), 'services/googleWorkspace.ts'), 'utf8');
assert.ok(
  gwSrc.includes('-"One Time Password"') &&
  gwSrc.includes('-"EVC signature"') &&
  gwSrc.includes('-from:incometax.gov.in') &&
  gwSrc.includes('Math.min(500,') &&
  gwSrc.includes('skipIds'),
  'fetchGstGmailMessages/queryGmailMessages must exclude EVC OTP + Income Tax mails, skip processed IDs, and support 500 mails'
);
const appsScriptSrc2 = buildGoogleAppsScriptSource({
  webhookUrl: 'https://api.example.com/webhook',
  webhookToken: 'tok_123',
});
assert.ok(
  appsScriptSrc2.includes('-\\"One Time Password\\"') &&
  appsScriptSrc2.includes('-\\"EVC signature\\"') &&
  appsScriptSrc2.includes('-from:incometax.gov.in') &&
  appsScriptSrc2.includes('GmailApp.search(GMAIL_QUERY, 0, 50)'),
  'Apps Script cloud watcher must exclude OTP + Income Tax mails and search up to 50 threads'
);

// 25h. Income Tax / TDS mails must be ignored safely by parseGstEmailMessage even if forwarded
const itIntimationMail = parseGstEmailMessage({
  from: 'intimation@cpc.incometax.gov.in',
  subject: 'Intimation u/s 143(1) for PAN ABCDE1234F AY 2026-27',
  bodyText: 'CPC, Bengaluru: Income Tax Return ITR-V acknowledgement with payment Challan 280 Rs. 15,000.',
});
assert.equal(itIntimationMail.emailType, 'OTHER', 'Income Tax 143(1)/ITR-V/Challan 280 mail must be skipped by GST parser');

const inboxV3Src = fs.readFileSync(path.join(process.cwd(), 'pages/LitigationSuite/NoticeMailInbox.tsx'), 'utf8');
assert.ok(
  inboxV3Src.includes('value={180}') && inboxV3Src.includes('value={365}'),
  'NoticeMailInbox lookback dropdown must expose 180 and 365 day options'
);

// 26. Chrome Extension Tab Auto-Close, Wrong-Credentials Stop & Expired-Password Auto-Save Checks
console.log('Running Chrome Extension tab close, wrong-ID stop & password-expiry sync checks...');
const extBgSrcV2 = fs.readFileSync(path.join(process.cwd(), 'chrome-extension/background.js'), 'utf8');
assert.ok(
  extBgSrcV2.includes('closePortalTabAfterTask') &&
  extBgSrcV2.includes('handlePortalInvalidCredentials') &&
  extBgSrcV2.includes('commitCapturedPasswordIfReady') &&
  extBgSrcV2.includes('installPortalLoginWatcher') &&
  extBgSrcV2.includes('PORTAL_LOGIN_ERROR') &&
  extBgSrcV2.includes('PORTAL_PASSWORD_EXPIRED_SEEN') &&
  extBgSrcV2.includes('PORTAL_NEW_PASSWORD_CANDIDATE') &&
  extBgSrcV2.includes('PORTAL_PASSWORD_CHANGE_SUCCESS') &&
  extBgSrcV2.includes('CLIENTIFY_EXTENSION_PASSWORD_UPDATED') &&
  extBgSrcV2.includes('CLIENTIFY_EXTENSION_LOGIN_ERROR') &&
  extBgSrcV2.includes("errorCode: 'INVALID_CREDENTIALS'") &&
  extBgSrcV2.includes('updatedPassword:'),
  'Extension background worker must track/close portal tabs, stop on wrong credentials, capture expired passwords, and emit password updates'
);

const extBridgeSrcV2 = fs.readFileSync(path.join(process.cwd(), 'chrome-extension/content_clientify.js'), 'utf8');
assert.ok(
  extBridgeSrcV2.includes('CLIENTIFY_EXTENSION_PASSWORD_UPDATED') &&
  extBridgeSrcV2.includes('CLIENTIFY_EXTENSION_LOGIN_ERROR'),
  'Extension content bridge must forward password updates and login error events to Clientify'
);

const passSyncSrc = fs.readFileSync(path.join(process.cwd(), 'services/extensionPasswordSync.ts'), 'utf8');
const appSrc2 = fs.readFileSync(path.join(process.cwd(), 'App.tsx'), 'utf8');
const itLoginSrc = fs.readFileSync(path.join(process.cwd(), 'components/ITPortalLoginModal.tsx'), 'utf8');
assert.ok(
  passSyncSrc.includes('saveUpdatedPortalPasswordToClient') &&
  passSyncSrc.includes('registerExtensionPortalListeners') &&
  appSrc2.includes('registerExtensionPortalListeners') &&
  itLoginSrc.includes('CLIENTIFY_EXTENSION_OPEN_IT_LOGIN'),
  'Frontend App & IT Login modal must wire global extension password persistence and IT Auto-Login'
);

// 27. Appeal Admitted Personal Hearing PDFs, Fixed-Date Incremental Ph/Reminders & Targeted Single-Notice Isolation
console.log('Running Appeal Admitted Personal Hearing, Reminder & Targeted Notice Sync tests...');

// 27a. Active Appeal Admitted (filed before cutoff 2026-12-01) receiving a new Personal Hearing Notice PDF must NOT be skipped & must retain Hearing PDF
const appealPhSyncRes = await reconcilePortalNoticeCases({
  client: {
    id: 'cli_ap_1',
    tradeName: 'SUPREME TRADERS',
    gstProfile: { gstin: '09SUPTR1234F1Z5', lastNoticeSyncDate: '2026-12-01', lastAppealSyncDate: '2026-12-01' },
  },
  fallbackInput: {
    clientId: 'cli_ap_1',
    scopeCategory: 'Appeal',
    lastNoticeSyncDate: '2026-12-01',
    lastAppealSyncDate: '2026-12-01',
  },
  existingRecords: [
    {
      id: 'apl_rec_1',
      clientId: 'cli_ap_1',
      category: 'Appeal',
      referenceNo: 'AB0909260011223',
      arn: 'AB0909260011223',
      formType: 'APL-01',
      section: '107',
      taxPeriod: '2022-23',
      issuedDate: '2026-09-10',
      filedDate: '2026-09-10',
      status: 'Filed',
    },
  ],
  extracted: {
    gstin: '09SUPTR1234F1Z5',
    cases: [
      {
        sourceSectionKind: 'Appeal',
        preferSingleStagePdf: true,
        referenceNo: 'AB0909260011223',
        caseId: 'AB0909260011223',
        statusText: 'Appeal Admitted',
        issuedDate: '2026-09-10',
        appealFiledDate: '2026-09-10',
        hearingDate: '2026-12-24',
        latestHearingDate: '2026-12-24',
        taxPeriod: '2022-23',
        hearings: [
          {
            referenceNo: 'PH0912260011',
            hearingDate: '2026-12-24',
            remarks: 'Personal Hearing Notice',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
            fileName: 'PH0912260011_Hearing.pdf',
            textContent: 'Notice for Personal Hearing scheduled on 24/12/2026 for Appeal AB0909260011223 FY 2022-23',
          },
        ],
        portalDocuments: [
          {
            tab: 'Hearing',
            title: 'Personal Hearing',
            refNo: 'PH0912260011',
            date: '2026-12-24',
            fileName: 'PH0912260011_Hearing.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
            textContent: 'Notice for Personal Hearing scheduled on 24/12/2026',
          },
        ],
        orders: [],
      },
    ],
  },
});
assert.equal(appealPhSyncRes.recordsToSave.length, 1, 'Appeal Admitted with post-cutoff Personal Hearing must appear in sync result');
assert.equal(appealPhSyncRes.recordsToSave[0].record.hearingDate, '2026-12-24');
assert.equal(
  appealPhSyncRes.recordsToSave[0].record.portalDocuments?.find(d => d.tab === 'Hearing')?.dataUrl,
  'data:application/pdf;base64,JVBERi0xLjQK',
  'Personal Hearing PDF must NOT be stripped when preferSingleStagePdf is enabled'
);
assert.equal(
  appealPhSyncRes.recordsToSave[0].record.activeDocData,
  'data:application/pdf;base64,JVBERi0xLjQK',
  'Latest Personal Hearing PDF should be directly viewable when Appeal Order is not yet passed'
);

// 27b. Targeted single-notice fetch must discard any unrelated case rows and keep ONLY the selected targetNotice
const targetOnlyRes = await reconcilePortalNoticeCases({
  client: { id: 'cli_t_1', tradeName: 'TARGET ENTERPRISES', gstProfile: { gstin: '09TARGT1234F1Z5' } },
  fallbackInput: {
    clientId: 'cli_t_1',
    scopeCategory: 'Notice',
    targetNotice: {
      id: 'ntc_target_only',
      referenceNo: 'ZD0901260001111',
      section: '73',
      taxPeriod: '2021-22',
      category: 'Notice',
    },
  },
  existingRecords: [
    {
      id: 'ntc_target_only',
      clientId: 'cli_t_1',
      category: 'Notice',
      referenceNo: 'ZD0901260001111',
      section: '73',
      taxPeriod: '2021-22',
      issuedDate: '2026-01-10',
      status: 'Pending',
    },
    {
      id: 'ntc_unrelated_2',
      clientId: 'cli_t_1',
      category: 'Notice',
      referenceNo: 'ZD0905260009999',
      section: '73',
      taxPeriod: '2022-23',
      issuedDate: '2026-05-12',
      status: 'Pending',
    },
  ],
  extracted: {
    gstin: '09TARGT1234F1Z5',
    cases: [
      {
        referenceNo: 'ZD0901260001111',
        matchedTargetId: 'ntc_target_only',
        section: '73',
        taxPeriod: '2021-22',
        issuedDate: '2026-01-10',
        dueDate: '2026-02-20',
      },
      {
        referenceNo: 'ZD0905260009999',
        section: '73',
        taxPeriod: '2022-23',
        issuedDate: '2026-05-12',
        dueDate: '2026-06-15',
      },
    ],
  },
});
assert.equal(targetOnlyRes.recordsToSave.length, 1, 'Targeted fetch must keep ONLY the selected Notice/Appeal');
assert.equal(targetOnlyRes.recordsToSave[0].record.id, 'ntc_target_only');

// 27c. Personal Hearing & Reminder emails in Gmail parser must classify as NOTICE_ISSUED
const phReminderMail = parseGstEmailMessage({
  subject: 'Reminder for Personal Hearing scheduled - GSTIN 09SUPTR1234F1Z5',
  bodyText: 'Dear Taxpayer, Personal Hearing for Reference No ZD0911260055443 is fixed on 22/12/2026.',
});
assert.equal(phReminderMail.emailType, 'NOTICE_ISSUED', 'Personal Hearing Reminder email must classify as NOTICE_ISSUED');
assert.equal(phReminderMail.litigationData?.hearingDate, '2026-12-22');

// 27d. Verify extension no longer hardcodes skipBinaryDownload=true on Hearings & Reminders modal preserves targetRecord sync
assert.ok(
  extBgSrcV2.includes('incrementalAppealHearingOnly') &&
  extBgSrcV2.includes('isReminderRow') &&
  !extBgSrcV2.includes("captureListForBucket(\n                caseFolderScan.hearingItems,\n                'Hearing',\n                true"),
  'Extension must download Appeal Personal Hearing PDFs and support Reminder/Appeal Admitted incremental checks'
);
const remSrc = fs.readFileSync(path.join(process.cwd(), 'pages/Administration/Reminders.tsx'), 'utf8');
assert.ok(
  remSrc.includes('GSTNoticeSyncModal') && remSrc.includes('handleOpenTargetedSyncFromReminder'),
  'Reminders page must allow direct targeted GST Notice/Appeal fetch from reminders'
);

// 28. Edge GST Service Error prevention, strict PDF capture hook gating & lightweight Notice normalization payload
console.log('Running Edge GST Service Error prevention & compact Notice normalization tests...');

const bgSvcErrSrc = fs.readFileSync(path.join(process.cwd(), 'chrome-extension/background.js'), 'utf8');
assert.ok(
  bgSvcErrSrc.includes('__clientifyCapturingDocNow') &&
  !/document\|download\|pdf\|notice\|order\|reply\|litserv\|services/.test(bgSvcErrSrc) &&
  !/\|\|\s*\n\s*tr\.querySelector\('a, button'\)/.test(bgSvcErrSrc) &&
  bgSvcErrSrc.includes('recoverToDashboardCleanly') &&
  bgSvcErrSrc.includes('caseFolderScan?.portalError') &&
  !/go\\s\*back\|close/.test(bgSvcErrSrc),
  'background.js must gate DOM PDF hooks behind __clientifyCapturingDocNow, remove form/action-button hijacks, and recover cleanly from GST Service Error'
);

const modalCompactSrc = fs.readFileSync(path.join(process.cwd(), 'components/GSTNoticeSyncModal.tsx'), 'utf8');
assert.ok(
  modalCompactSrc.includes('compactExistingRecords') &&
  modalCompactSrc.includes('basePortalDocMap') &&
  modalCompactSrc.includes('_hasActiveDoc'),
  'GSTNoticeSyncModal must compact heavy base64 PDFs before /normalize-notices-sync and restore them on commit'
);

const compactNormRes = await reconcilePortalNoticeCases({
  client: { id: 'cli_cmp_1', tradeName: 'COMPACT TRADERS', gstProfile: { gstin: '09CMPCT1234F1Z5' } },
  fallbackInput: { clientId: 'cli_cmp_1', scopeCategory: 'Notice', forceFullResync: true },
  existingRecords: [
    {
      id: 'ntc_cmp_1',
      clientId: 'cli_cmp_1',
      category: 'Notice',
      referenceNo: 'ZD0904260004444',
      section: '73',
      taxPeriod: '2021-22',
      issuedDate: '2026-04-01',
      orderDate: '2026-08-15',
      status: 'Demand',
      activeDocType: 'Order',
      _hasActiveDoc: true,
      _hasOrderDoc: true,
      portalDocuments: [
        { tab: 'Order', title: 'DRC-07 Order', refNo: 'ZD0904260004444', date: '2026-08-15', fileName: 'DRC07.pdf', _hasDataUrl: true },
      ],
    },
  ],
  extracted: {
    gstin: '09CMPCT1234F1Z5',
    cases: [
      {
        referenceNo: 'ZD0904260004444',
        section: '73',
        taxPeriod: '2021-22',
        issuedDate: '2026-04-01',
        orderDate: '2026-08-15',
        dueDate: '2026-05-01',
        statusText: 'Demand Order Issued',
        portalDocuments: [
          { tab: 'Order', title: 'DRC-07 Order', refNo: 'ZD0904260004444', date: '2026-08-15', fileName: 'DRC07.pdf', textContent: 'DRC-07 summary text' },
        ],
      },
    ],
  },
});
assert.equal(compactNormRes.recordsToSave.length, 1);
const compactSaved = compactNormRes.recordsToSave[0].record;
assert.equal(compactSaved._hasActiveDoc, undefined, 'Temporary _hasActiveDoc helper flag must be stripped before response');
assert.equal(compactSaved._hasOrderDoc, undefined, 'Temporary _hasOrderDoc helper flag must be stripped before response');
assert.equal(compactSaved.portalDocuments?.[0]?._hasDataUrl, undefined, 'Temporary _hasDataUrl flag on portalDocuments must be stripped');

// 29. Chrome/Edge Extension ZIP integrity, root-level manifest.json layout & API download PKZIP guard
console.log('Running Chrome/Edge Extension ZIP integrity & runtime bridge tests...');

const extEntries = collectChromeExtensionZipEntries();
const extEntryNames = extEntries.map(e => e.name);
assert.ok(extEntryNames.includes('manifest.json'), 'Extension ZIP must place manifest.json directly at ZIP root (no nested folder)');
assert.ok(extEntryNames.includes('background.js'), 'Extension ZIP must include background.js at root');
assert.ok(extEntryNames.includes('content_clientify.js'), 'Extension ZIP must include content_clientify.js at root');
assert.ok(extEntryNames.includes('popup.html') && extEntryNames.includes('popup.js'), 'Extension ZIP must include popup files');
assert.ok(extEntryNames.includes('icons/icon16.png') && extEntryNames.includes('icons/icon128.png'), 'Extension ZIP must include icons');
assert.ok(!extEntryNames.some(n => n.startsWith('clientify-gst-extension/')), 'Extension ZIP must NOT double-nest under clientify-gst-extension/');

const extZipBuf = buildChromeExtensionZipBuffer();
assert.ok(Buffer.isBuffer(extZipBuf) && extZipBuf.length > 5000, 'Extension ZIP buffer must build non-empty');
assert.equal(extZipBuf.readUInt32LE(0), 0x04034b50, 'ZIP must start with PK\\x03\\x04 local header signature');

// Parse every Local File Header + Central Directory record cleanly (DOS date, CRC32 & decompress verify)
let ptr = 0;
const parsedNames = [];
while (ptr + 30 <= extZipBuf.length && extZipBuf.readUInt32LE(ptr) === 0x04034b50) {
  const method = extZipBuf.readUInt16LE(ptr + 8);
  const modDate = extZipBuf.readUInt16LE(ptr + 12);
  const crcExpected = extZipBuf.readUInt32LE(ptr + 14);
  const compSize = extZipBuf.readUInt32LE(ptr + 18);
  const rawSize = extZipBuf.readUInt32LE(ptr + 22);
  const nameLen = extZipBuf.readUInt16LE(ptr + 26);
  const extraLen = extZipBuf.readUInt16LE(ptr + 28);
  const fileName = extZipBuf.slice(ptr + 30, ptr + 30 + nameLen).toString('utf8');
  const month = (modDate >> 5) & 0x0f;
  const day = modDate & 0x1f;
  assert.ok(month >= 1 && month <= 12 && day >= 1 && day <= 31, `ZIP entry ${fileName} must carry valid MS-DOS date (got month=${month}, day=${day})`);
  const payload = extZipBuf.slice(ptr + 30 + nameLen + extraLen, ptr + 30 + nameLen + extraLen + compSize);
  const rawOut = method === 0 ? payload : zlib.inflateRawSync(payload);
  assert.equal(rawOut.length, rawSize, `Decompressed size mismatch for ${fileName}`);
  assert.equal(crc32(rawOut), crcExpected, `CRC-32 mismatch for ${fileName}`);
  if (fileName === 'manifest.json') {
    const mf = JSON.parse(rawOut.toString('utf8'));
    assert.equal(mf.manifest_version, 3);
    assert.equal(mf.background?.service_worker, 'background.js');
  }
  parsedNames.push(fileName);
  ptr += 30 + nameLen + extraLen + compSize;
}
assert.equal(parsedNames.length, extEntries.length, 'Every extension entry must appear cleanly in parsed PKZIP stream');

const apiTsSrc = fs.readFileSync(path.join(process.cwd(), 'services/api.ts'), 'utf8');
assert.ok(
  apiTsSrc.includes("this.getFullUrl('/gst/extension-bundle.zip')") &&
  apiTsSrc.includes('downloadGstExtensionZip') &&
  apiTsSrc.includes("'/clientify-gst-extension.zip'"),
  'api.ts must resolve extension ZIP via API_BASE_URL and verify PK signature with static fallback'
);

const contentBridgeSrc = fs.readFileSync(path.join(process.cwd(), 'chrome-extension/content_clientify.js'), 'utf8');
assert.ok(
  contentBridgeSrc.includes('__clientifyExtBridgeCleanup') &&
  contentBridgeSrc.includes('hasLiveRuntime'),
  'content_clientify.js must tear down stale listeners and handle live runtime cleanly across extension reloads'
);

// 30. Chronological earliest-first Notice->Appeal ordering, Appeal Admitted Matter-Khatam & ARN/Ref/Date target tiers
console.log('Running chronological Notice/Appeal order, Appeal Admitted & ARN/Date targeting tests...');

const bgFlowSrc = fs.readFileSync(path.join(process.cwd(), 'chrome-extension/background.js'), 'utf8');
assert.ok(
  bgFlowSrc.includes('targetMatchRank = 3') &&
  bgFlowSrc.includes('targetMatchRank = 2') &&
  bgFlowSrc.includes('isAppealAdmittedRow') &&
  bgFlowSrc.includes('isAppealAlreadyCompleted') &&
  bgFlowSrc.includes('skipExtraDownloadsBecauseOrder') &&
  bgFlowSrc.includes('latestAppealNoticePhIso') &&
  bgFlowSrc.includes("const aDate = a.issuedDate || a.replyDate || a.maxEventDate || '9999-12-31'"),
  'background.js must enforce earliest-first Notice->Appeal sorting, Appeal Admitted Order/PH logic & ARN/Date target ranking'
);

const modalTargetSrc = fs.readFileSync(path.join(process.cwd(), 'components/GSTNoticeSyncModal.tsx'), 'utf8');
assert.ok(
  modalTargetSrc.includes('filedDate: targetRecord.filedDate') &&
  modalTargetSrc.includes('hearingDate: targetRecord.hearingDate') &&
  modalTargetSrc.includes('orderDate: targetRecord.orderDate'),
  'GSTNoticeSyncModal must include Notice/Appeal dates alongside ARN & Ref No in targetNotice payload'
);

// 31. Income Tax Profile-Only vs ITR-Only separation, exact FY/AY PDF matching, Drive archival & 3-dot Manual Uploads
console.log('Running Income Tax Profile-only separation, exact FY/AY PDF & 3-dot upload tests...');

const bgItSrc = fs.readFileSync(path.join(process.cwd(), 'chrome-extension/background.js'), 'utf8');
assert.ok(
  bgItSrc.includes('dlTargetsByAy') &&
  bgItSrc.includes('returnPdfsByAy') &&
  bgItSrc.includes('dlTargetsByAy[wantedAY] ? [dlTargetsByAy[wantedAY]] : []') &&
  !bgItSrc.includes('const chosenBtn = bestDlBtn || fallbackDlBtn'),
  'Extension IT extraction must lock ITR download strictly to wantedAY/FY without wrong-AY fallback'
);

const itSyncModalSrc = fs.readFileSync(path.join(process.cwd(), 'components/ITPortalSyncModal.tsx'), 'utf8');
const itDetailSrc = fs.readFileSync(path.join(process.cwd(), 'components/ITDetailModal.tsx'), 'utf8');
const itReturnSrc = fs.readFileSync(path.join(process.cwd(), 'pages/Compliance/ITAudit/ITRReturn.tsx'), 'utf8');
const itMailSyncSrc = fs.readFileSync(path.join(process.cwd(), 'services/itMailSyncService.ts'), 'utf8');

assert.ok(
  itSyncModalSrc.includes('resolveEffectiveSteps') &&
  itSyncModalSrc.includes("return 'custom'") &&
  itSyncModalSrc.includes('returnPdfsByAy') &&
  itSyncModalSrc.includes('verifiedSingleAy') &&
  !itSyncModalSrc.includes('|| i === 0'),
  'ITPortalSyncModal must separate steps cleanly and never attach ITR PDF to wrong AY index'
);
assert.ok(
  itDetailSrc.includes("setPortalSyncMode('profile')") &&
  itDetailSrc.includes("setPortalSyncMode('itr')"),
  'ITDetailModal must expose separate Profile Fetch and ITR Fetch buttons'
);
assert.ok(
  itReturnSrc.includes('Upload ITR Copy (Manual PDF)') &&
  itReturnSrc.includes('Upload Computation (PDF / Excel)') &&
  itReturnSrc.includes('Replace ITR Copy (Manual PDF)') &&
  itReturnSrc.includes('Remove ITR Copy') &&
  itReturnSrc.includes('Replace Computation (PDF / Excel)') &&
  itReturnSrc.includes('Remove Computation') &&
  !itReturnSrc.includes('title="Replace ITR PDF"') &&
  !itReturnSrc.includes('title="Remove ITR PDF"') &&
  !itReturnSrc.includes('title="Replace Computation"') &&
  !itReturnSrc.includes('title="Remove Computation"') &&
  !itReturnSrc.includes("if (getGoogleDriveAccessToken() && hasGoogleDriveScope('drive.file'))"),
  'ITRReturn must keep ITR/Computation Replace & Remove inside 3-dot menu cleanly without direct inline row buttons'
);
assert.ok(
  itMailSyncSrc.includes('archiveItDocToGoogleVault') &&
  !itMailSyncSrc.includes('if (canDrive && params.itrFile)'),
  'saveSyncedItrReturnEntry must always invoke archiveItDocToGoogleVault so Drive sessions hydrate & archive cleanly'
);

// Functional check on normalizeItSyncPayload per-AY PDF scoping
let normItStatus = 0;
let normItJson = null;
await normalizeItSyncPayload(
  {
    body: {
      fallbackInput: { pan: 'ABCDE1234F', targetAY: '2025-26' },
      extracted: {
        pan: 'ABCDE1234F',
        legalName: 'RAJESH SHARMA',
        filedReturns: [
          { assessmentYear: '2026-27', itrForm: 'ITR-1', acknowledgementNo: '111111111111111', filingDate: '2026-07-15' },
          { assessmentYear: '2025-26', itrForm: 'ITR-3', acknowledgementNo: '222222222222222', filingDate: '2025-07-20' },
        ],
        returnPdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
        returnPdfFileName: 'ITR_AY_2025-26_FY_2024-25.pdf',
        returnPdfAy: '2025-26',
        returnPdfsByAy: {
          '2025-26': { base64: 'data:application/pdf;base64,JVBERi0xLjQK', fileName: 'ITR_AY_2025-26_FY_2024-25.pdf', ay: '2025-26' },
        },
      },
    },
  },
  {
    status(c) {
      normItStatus = c;
      return {
        json(j) {
          normItJson = j;
          return j;
        },
      };
    },
  }
);
assert.equal(normItStatus, 200);
assert.equal(normItJson?.data?.returnPdfAy, '2025-26');
assert.ok(normItJson?.data?.returnPdfsByAy?.['2025-26']?.base64, '2025-26 ITR PDF must remain keyed strictly under 2025-26');
assert.equal(normItJson?.data?.returnPdfsByAy?.['2026-27'], undefined, '2026-27 must NOT receive 2025-26 PDF');

// 32. GST Notices Type-by-Type workflow (100 rows, Scrutiny Of Returns -> Determination Of Tax -> Others/125 -> Appeal Admitted) & Sec 61->73 merge
console.log('Running GST Notices 100-row Type-discovery & Sec 61 due-date + FY merge tests...');

const bgTypeSrc = fs.readFileSync(path.join(process.cwd(), 'chrome-extension/background.js'), 'utf8');
assert.ok(
  bgTypeSrc.includes('discoverDistinctTypes') &&
  bgTypeSrc.includes("addTypePass('Scrutiny Of Returns')") &&
  bgTypeSrc.includes("addTypePass('Determination Of Tax')") &&
  bgTypeSrc.includes("addTypePass('Appeal')") &&
  bgTypeSrc.includes('isKnownOpenOrIncomplete') &&
  bgTypeSrc.includes('getPhaseWeight'),
  'background.js must discover Type column values, select 100 rows, execute ordered Type passes, and always inspect open/incomplete notices'
);

const sec61MergeRes = await reconcilePortalNoticeCases({
  client: { id: 'cli_61_73', tradeName: 'MERGED STEEL TRADERS', gstProfile: { gstin: '09MERGE1234F1Z5' } },
  fallbackInput: { clientId: 'cli_61_73', scopeCategory: 'Notice', forceFullResync: true },
  extracted: {
    gstin: '09MERGE1234F1Z5',
    cases: [
      {
        referenceNo: 'ZD0901250006101',
        formType: 'ASMT-10',
        section: '61',
        taxPeriod: '2021-22',
        issuedDate: '2025-01-10',
        dueDate: '2025-02-15',
        replyDate: '2025-02-10',
        notices: [
          {
            referenceNo: 'ZD0901250006101',
            formType: 'ASMT-10',
            issuedDate: '2025-01-10',
            dueDate: '2025-02-15',
            section: '61',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
            fileName: 'ASMT10_2122.pdf',
          },
        ],
        replies: [{ filedDate: '2025-02-10', referenceNo: 'AA0902250001111' }],
        orders: [],
      },
      {
        referenceNo: 'ZD0904250007301',
        formType: 'DRC-01',
        section: '73',
        taxPeriod: '2021-22',
        issuedDate: '2025-04-10',
        dueDate: '2025-05-10',
        notices: [
          {
            referenceNo: 'ZD0904250007301',
            formType: 'DRC-01',
            issuedDate: '2025-04-10',
            dueDate: '2025-05-10',
            section: '73',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
            fileName: 'DRC01_2122.pdf',
          },
        ],
        orders: [],
      },
      {
        referenceNo: 'ZD0906250006102',
        formType: 'ASMT-10',
        section: '61',
        taxPeriod: '2022-23',
        issuedDate: '2025-06-05',
        dueDate: '2025-07-05',
        notices: [
          {
            referenceNo: 'ZD0906250006102',
            formType: 'ASMT-10',
            issuedDate: '2025-06-05',
            dueDate: '2025-07-05',
            section: '61',
          },
        ],
        orders: [],
      },
    ],
  },
});
assert.equal(sec61MergeRes.recordsToSave.length, 2, 'Matching FY Sec 61 must merge into Sec 73 DRC-01 while non-matching FY Sec 61 remains separate');
const merged73 = sec61MergeRes.recordsToSave.find(s => s.record.referenceNo === 'ZD0904250007301');
const separate61 = sec61MergeRes.recordsToSave.find(s => s.record.referenceNo === 'ZD0906250006102');
assert.ok(merged73?.consolidatedFromSec61, 'Sec 73 must record consolidatedFromSec61 flag');
assert.equal(merged73?.record?.previousNoticeRef, 'ZD0901250006101');
assert.equal(merged73?.record?.previousNoticeSection, '61');
assert.ok(separate61, 'Sec 61 for non-matching FY 2022-23 must stay as a standalone Notice');

// 33. Edge Notice/Order Anti-Hang Guards (execMainTimeout, modular list phases, print blocker & strict Case Folder detection)
console.log('Running Edge Notice/Order Anti-Hang & Modular Phase guards...');

const bgAntiHangSrc = fs.readFileSync(path.join(process.cwd(), 'chrome-extension/background.js'), 'utf8');
assert.ok(
  bgAntiHangSrc.includes('execMainTimeout') &&
  bgAntiHangSrc.includes('activeSyncTabId') &&
  bgAntiHangSrc.includes('runListPhaseInPage') &&
  bgAntiHangSrc.includes('emptyMsgRe') &&
  bgAntiHangSrc.includes("el.getAttribute('aria-disabled') === 'true'") &&
  bgAntiHangSrc.includes('window.print = () => {}') &&
  bgAntiHangSrc.includes('notMainList') &&
  !bgAntiHangSrc.includes('ngModel.$setViewValue(opt100.value)'),
  'background.js must isolate list scans into timeout-guarded phases, avoid corrupting Angular ng-options, block print/alert dialogs, and reject main-list Case Folder false positives'
);

// 34. Top Yellow Header Banner Tax Period & Status Classification (ASMT-12 Acceptance Drop, Sec 73 Accepted Reply Drop & Recommended u/s 73)
console.log('Running Top Header Status (ASMT-12 Drop, Accepted Reply Drop & Recommended u/s 73) tests...');

assert.ok(
  bgAntiHangSrc.includes('summaryContainers') &&
  bgAntiHangSrc.includes('headerLooksRecommended73') &&
  bgAntiHangSrc.includes('headerLooksDropped') &&
  bgAntiHangSrc.includes('headerLooksDemand') &&
  bgAntiHangSrc.includes('headerLooksOnlyPending') &&
  bgAntiHangSrc.includes('needMainFallbackSweep') &&
  bgAntiHangSrc.includes('recommendedToSection'),
  'Extension readSummaryHeader must read top yellow banner Tax Period & full Status and shortcut tabs accurately without redundant Main sweeps'
);

const headerStatusSyncRes = await reconcilePortalNoticeCases({
  client: { id: 'cli_hdr_status', tradeName: 'HEADER STATUS TRADERS', gstProfile: { gstin: '09HDRST1234F1Z5' } },
  fallbackInput: { clientId: 'cli_hdr_status', scopeCategory: 'Notice', forceFullResync: true },
  extracted: {
    gstin: '09HDRST1234F1Z5',
    cases: [
      {
        referenceNo: 'ZD0901260006199',
        section: '61',
        taxPeriodFromHeader: 'Apr 2020 - Mar 2021',
        statusText: 'Order of acceptance of Reply against Notice u/s 61 (ASMT-12) issued',
        issuedDate: '2026-01-05',
        orders: [{ orderDate: '2026-02-10', remarks: 'ASMT-12 order' }],
      },
      {
        referenceNo: 'ZD0902260007399',
        section: '73',
        taxPeriodFromHeader: 'Apr 2020 - Mar 2021',
        statusText: 'Accepted reply submitted by taxpayer',
        issuedDate: '2026-02-01',
        orders: [{ orderDate: '2026-03-10' }],
      },
      {
        referenceNo: 'ZD0903260006188',
        formType: 'ASMT-10',
        section: '61',
        taxPeriodFromHeader: '2023-24',
        statusText: 'Recommended for action u/s 73',
        recommendedToSection: '73',
        issuedDate: '2026-03-01',
        dueDate: '2026-04-01',
      },
      {
        referenceNo: 'ZD0905260007388',
        formType: 'DRC-01',
        section: '73',
        taxPeriodFromHeader: '2023-24',
        statusText: 'Order creating demand issued',
        issuedDate: '2026-05-01',
        orders: [{ orderDate: '2026-06-15', totalDemandAmount: 42000 }],
      },
    ],
  },
});

assert.equal(headerStatusSyncRes.recordsToSave.length, 3, 'Recommended-to-73 Sec 61 must merge into FY 2023-24 Sec 73 leaving 3 clean records');
const rec61Drop = headerStatusSyncRes.recordsToSave.find(s => s.record.referenceNo === 'ZD0901260006199')?.record;
const rec73Drop = headerStatusSyncRes.recordsToSave.find(s => s.record.referenceNo === 'ZD0902260007399')?.record;
const rec73Demand = headerStatusSyncRes.recordsToSave.find(s => s.record.referenceNo === 'ZD0905260007388')?.record;
assert.equal(rec61Drop?.status, 'Drop', 'Sec 61 Order of acceptance (ASMT-12) must classify as Drop');
assert.equal(rec61Drop?.taxPeriod, '2020-21', 'Header Tax Period Apr 2020 - Mar 2021 must normalize to 2020-21');
assert.equal(rec73Drop?.status, 'Drop', 'Sec 73 Accepted reply must classify as Drop, not Demand');
assert.equal(rec73Demand?.status, 'Demand', 'Sec 73 Order creating demand must classify as Demand');
assert.equal(rec73Demand?.previousNoticeRef, 'ZD0903260006188', 'Sec 61 Recommended u/s 73 must link cleanly into FY 2023-24 Sec 73');

// 35. Extension Bundle Auto-Sync Integrity (zero blank/corrupt files), UI portalStatus Badge & Auto-Save Batch Queue Toggle
console.log('Running Extension Bundle Auto-Sync Integrity, portalStatus UI & Auto-Save Batch tests...');

const { verifyChromeExtensionDirectory, verifyZipArchiveIntegrity, syncExtensionBundles } = await import('../shared/extensionZipBuilder.js');
const extVerifyManifest = verifyChromeExtensionDirectory();
assert.equal(extVerifyManifest.manifest_version, 3, 'chrome-extension directory must stay non-blank & valid MV3');
const syncedBundle = syncExtensionBundles({ quiet: true });
const verifiedEntryNames = verifyZipArchiveIntegrity(syncedBundle.zipBuf);
assert.ok(
  verifiedEntryNames.includes('manifest.json') &&
  verifiedEntryNames.includes('background.js') &&
  verifiedEntryNames.includes('icons/icon128.png'),
  'Synced ZIP bundle must pass full CRC32 + inflate verification with zero blank/corrupt entries'
);

const litDocModalBadgeSrc = fs.readFileSync(path.join(process.cwd(), 'components/LitigationDocumentModal.tsx'), 'utf8');
const litDetailBadgeSrc = fs.readFileSync(path.join(process.cwd(), 'components/LitigationDetailModal.tsx'), 'utf8');
const syncAutoSaveSrc = fs.readFileSync(path.join(process.cwd(), 'components/GSTNoticeSyncModal.tsx'), 'utf8');
const serverStartupSrc = fs.readFileSync(path.join(process.cwd(), 'backend/src/server.js'), 'utf8');
assert.ok(
  litDocModalBadgeSrc.includes('LitigationPortalStatusBadge') &&
  litDocModalBadgeSrc.includes('Rec. u/s') &&
  litDetailBadgeSrc.includes('LitigationPortalStatusBadge') &&
  syncAutoSaveSrc.includes('autoSaveBatchResults') &&
  syncAutoSaveSrc.includes('commitReviewedItemsRef') &&
  serverStartupSrc.includes('syncExtensionBundles'),
  'Litigation UI must render portalStatus badge, GSTNoticeSyncModal must wire autoSaveBatchResults, and server startup must keep extension ZIP synced'
);

// 36. Duplicate Same-GSTIN Mail Deduplication & Moving Mail Icon into Administration Before Birthday Wishes
console.log('Running Duplicate GSTIN Mail Dedupe & Administration Mail Nav placement tests...');

const dupMail1 = {
  id: 'gmail_msg_100',
  subject: 'Intimation of DRC-01 Notice u/s 73 for GSTIN 09DUPML1234F1Z5',
  bodyText: 'Notice Ref No: ZD0911260012345 dated 15/11/2026 under Section 73.',
  internalDate: 1794700000000,
};
const dupMail2 = {
  id: 'gmail_msg_200',
  subject: 'Fwd: Intimation of DRC-01 Notice u/s 73 for GSTIN 09DUPML1234F1Z5',
  bodyText: 'Notice Ref No: ZD0911260012345 dated 15/11/2026 under Section 73.',
  internalDate: 1794700500000,
};
const diffMailSameGstin = {
  id: 'gmail_msg_300',
  subject: 'Order Passed DRC-07 against Notice ZD0911260012345 for GSTIN 09DUPML1234F1Z5',
  bodyText: 'DRC-07 Order Ref No: ZD0912260099999 dated 10/12/2026 Demand Rs. 25,000.',
  internalDate: 1796800000000,
};
assert.equal(
  buildGstMailSemanticKey(dupMail1, parseGstEmailMessage(dupMail1)),
  buildGstMailSemanticKey(dupMail2, parseGstEmailMessage(dupMail2)),
  'Original and forwarded duplicate mail for same GSTIN & Notice must share semantic key'
);
assert.notEqual(
  buildGstMailSemanticKey(dupMail1, parseGstEmailMessage(dupMail1)),
  buildGstMailSemanticKey(diffMailSameGstin, parseGstEmailMessage(diffMailSameGstin)),
  'Distinct Notice vs Order mail for same GSTIN must stay separate'
);

const dedupedLogs = dedupeReturnChallanLogList([
  {
    id: 'l1',
    mailId: 'm1',
    emailType: 'RETURN_FILED',
    gstin: '09DUPML1234F1Z5',
    clientId: 'c1',
    returnType: 'GSTR-3B',
    fy: '2026-27',
    periodLabel: 'October',
    periodKey: '2026-27_October',
    appliedToModule: 'GSTR-3B (2026-27_October)',
  },
  {
    id: 'l2',
    mailId: 'm2_fwd',
    emailType: 'RETURN_FILED',
    gstin: '09DUPML1234F1Z5',
    clientId: 'c1',
    returnType: 'GSTR-3B',
    fy: '2026-27',
    periodLabel: 'October',
    periodKey: '2026-27_October',
    arn: 'AA0911260011223',
    appliedToModule: 'GSTR-3B (2026-27_October)',
  },
  {
    id: 'l3',
    mailId: 'm3',
    emailType: 'RETURN_FILED',
    gstin: '09DUPML1234F1Z5',
    clientId: 'c1',
    returnType: 'GSTR-1',
    fy: '2026-27',
    periodLabel: 'October',
    periodKey: '2026-27_October',
    appliedToModule: 'GSTR-1 (2026-27_October)',
  },
]);
assert.equal(dedupedLogs.length, 2, 'Duplicate GSTR-3B mail log for same GSTIN must collapse while keeping GSTR-1 separate');
assert.equal(dedupedLogs.find(x => x.returnType === 'GSTR-3B')?.arn, 'AA0911260011223', 'Dedupe must retain the richer log entry with ARN');

const mailSyncSvcSrc = fs.readFileSync(path.join(rootDir, 'services/gstMailSyncService.ts'), 'utf8');
const mailInboxSrc = fs.readFileSync(path.join(rootDir, 'pages/LitigationSuite/NoticeMailInbox.tsx'), 'utf8');
assert.ok(
  mailSyncSvcSrc.includes('dedupeNoticeQueueItems') &&
  mailSyncSvcSrc.includes('duplicateMailIds') &&
  mailSyncSvcSrc.includes('activeMailScanPromise') &&
  mailInboxSrc.includes('dedupeReturnChallanLogList') &&
  mailInboxSrc.includes('dedupeNoticeQueueItems'),
  'gstMailSyncService and NoticeMailInbox must deduplicate duplicate mails/logs and concurrent scans cleanly'
);

const sidebarSrc = fs.readFileSync(path.join(rootDir, 'components/Sidebar.tsx'), 'utf8');
const adminBlockIdx = sidebarSrc.indexOf("group: 'Administration'");
const adminSection = adminBlockIdx >= 0 ? sidebarSrc.slice(adminBlockIdx) : '';
const mailIdxInAdmin = adminSection.indexOf("id: 'lit-notice-mail'");
const birthdayIdxInAdmin = adminSection.indexOf("id: 'admin-birthdays'");
const litSection = adminBlockIdx >= 0 ? sidebarSrc.slice(sidebarSrc.indexOf("group: 'Litigation & Appeals'"), adminBlockIdx) : '';
assert.ok(
  !litSection.includes("id: 'lit-notice-mail'") &&
  mailIdxInAdmin > 0 &&
  birthdayIdxInAdmin > mailIdxInAdmin,
  'Sidebar must move lit-notice-mail (Mail Inbox) out of Litigation & Appeals into Administration directly before admin-birthdays'
);

const dashMailNavSrc = fs.readFileSync(path.join(rootDir, 'pages/Primary/Dashboard.tsx'), 'utf8');
assert.ok(
  dashMailNavSrc.indexOf('viewId="lit-notice-mail"') > 0 &&
  dashMailNavSrc.indexOf('viewId="admin-birthdays"') > dashMailNavSrc.indexOf('viewId="lit-notice-mail"'),
  'Dashboard Office & Billing Administration cards must show Mail Inbox directly before Birthdays'
);

// Additional mail dedupe edge-case regressions (hearing dates on same ARN, pre-check vs resolved Challan key, CPIN collapsing)
const hear1 = {
  id: 'h1',
  subject: 'Personal Hearing Notice',
  bodyText: 'GSTIN: 09DUPML1234F1Z5 Notice for personal hearing ARN: AA0911250055555 dated 01/11/2025.',
};
const hear2 = {
  id: 'h2',
  subject: 'Personal Hearing Notice',
  bodyText: 'GSTIN: 09DUPML1234F1Z5 Notice for personal hearing ARN: AA0911250055555 dated 20/11/2025.',
};
assert.notEqual(
  buildGstMailSemanticKey(hear1, parseGstEmailMessage(hear1)),
  buildGstMailSemanticKey(hear2, parseGstEmailMessage(hear2)),
  'Distinct Personal Hearing dates sharing same ARN must stay separate'
);

const preChallanKey = buildReturnLogSemanticKey({
  emailType: 'CHALLAN_PAID',
  gstin: '09DUPML1234F1Z5',
  amount: 5400,
  eventDate: '2025-12-10',
  subject: 'GST Challan Payment Confirmation',
});
const resolvedChallanKey = buildReturnLogSemanticKey({
  emailType: 'CHALLAN_PAID',
  gstin: '09DUPML1234F1Z5',
  fy: '2025-26',
  periodLabel: 'November',
  periodKey: '2025-26_November',
  amount: 5400,
  eventDate: '2025-12-10',
  subject: 'Fwd: GST Challan Payment Confirmation',
});
assert.equal(
  preChallanKey,
  resolvedChallanKey,
  'Challan Paid semantic key without CPIN must match between pre-check and resolved period log'
);

const dedupedChallans = dedupeReturnChallanLogList([
  {
    id: 'c1',
    mailId: 'cm1',
    emailType: 'CHALLAN_PAID',
    gstin: '09DUPML1234F1Z5',
    fy: '2025-26',
    periodLabel: 'November',
    cpin: '25120900012345',
    amount: 10500,
    appliedToModule: 'Challan Paid Log',
  },
  {
    id: 'c2',
    mailId: 'cm2_fwd',
    emailType: 'CHALLAN_PAID',
    gstin: '09DUPML1234F1Z5',
    fy: '2025-26',
    periodLabel: 'November',
    periodKey: '2025-26_November',
    targetModule: 'monthly',
    cpin: '25120900012345',
    amount: 10500,
    appliedToModule: 'GSTR-3B Challan Paid (2025-26_November)',
  },
  {
    id: 'c3',
    mailId: 'cm3',
    emailType: 'CHALLAN_PAID',
    gstin: '09DUPML1234F1Z5',
    fy: '2025-26',
    periodLabel: 'November',
    cpin: '25120900099999',
    amount: 2500,
    appliedToModule: 'GSTR-3B Challan Paid (2025-26_November)',
  },
]);
assert.equal(dedupedChallans.length, 2, 'Same-CPIN Challan duplicate must collapse while distinct CPIN stays separate');
assert.equal(dedupedChallans[0].appliedToModule, 'GSTR-3B Challan Paid (2025-26_November)');

// 37. GST Registration Lifecycle (TRN -> ARN -> REG-03 Query -> REG-06 Approval), Cancellation Notice (REG-17),
//     Registration Cancellation -> GSTR-10 Work Log + 3m Reminder, and NoticeMailInbox Type Filters
console.log('Running GST Registration TRN/ARN/Query/Approval, Cancellation GSTR-10 Work Log & Mail Type Filter tests...');

const trnMail = parseGstEmailMessage({
  id: 'm_trn_1',
  subject: 'Temporary Reference Number (TRN) Generated for New GST Registration',
  bodyText: 'Dear SHARMA ENTERPRISES, Your Temporary Reference Number (TRN) 092600123456TRN has been generated on 01/12/2026. Mobile: 9876543210.',
  internalDate: 1796083200000,
});
assert.equal(trnMail.emailType, 'GST_REG_EVENT');
assert.equal(trnMail.registrationData?.eventType, 'TRN_GENERATED');
assert.equal(trnMail.registrationData?.trn, '092600123456TRN');

const arnMail = parseGstEmailMessage({
  id: 'm_arn_2',
  subject: 'Application for New Registration (FORM GST REG-01) - ARN Generated',
  bodyText: 'Trade Name: SHARMA ENTERPRISES. Against TRN: 092600123456TRN, Application Reference Number (ARN): AA0912260044556 submitted on 03/12/2026.',
  internalDate: 1796256000000,
});
assert.equal(arnMail.emailType, 'GST_REG_EVENT');
assert.equal(arnMail.registrationData?.eventType, 'ARN_GENERATED');
assert.equal(arnMail.registrationData?.trn, '092600123456TRN');
assert.equal(arnMail.registrationData?.arn, 'AA0912260044556');

const queryMail = parseGstEmailMessage({
  id: 'm_qry_3',
  subject: 'Notice Seeking Clarification in FORM GST REG-03',
  bodyText: 'Applicant Name: SHARMA ENTERPRISES. ARN: AA0912260044556 TRN: 092600123456TRN dated 05/12/2026. Submit clarification before 12/12/2026.',
  internalDate: 1796428800000,
});
assert.equal(queryMail.emailType, 'GST_REG_EVENT');
assert.equal(queryMail.registrationData?.eventType, 'QUERY_RAISED');
assert.equal(queryMail.registrationData?.dueDate, '2026-12-12');

const approvedMail = parseGstEmailMessage({
  id: 'm_app_4',
  subject: 'Approval of Application for Registration (FORM GST REG-06)',
  bodyText: 'Trade Name: SHARMA ENTERPRISES. Your application ARN: AA0912260044556 (TRN: 092600123456TRN) has been approved on 14/12/2026. GSTIN allotted: 09SHARM1234F1Z5.',
  internalDate: 1797206400000,
});
assert.equal(approvedMail.emailType, 'GST_REG_EVENT');
assert.equal(approvedMail.registrationData?.eventType, 'REG_APPROVED');
assert.equal(approvedMail.registrationData?.gstin, '09SHARM1234F1Z5');

// Test progressive upsert & duplicate TRN skip
let regList = [];
const up1 = resolveGstRegistrationSyncUpsert(regList, trnMail.registrationData, { mailId: 'm_trn_1' });
assert.equal(up1.action, 'insert');
assert.equal(up1.payload.status, 'TRN Generated');
regList.push({ ...up1.payload, id: 'reg_1' });

const up1Dup = resolveGstRegistrationSyncUpsert(regList, trnMail.registrationData, { mailId: 'm_trn_dup' });
assert.equal(up1Dup.action, 'noop', 'Duplicate TRN mail must not create a second GST Registration row');

const up2 = resolveGstRegistrationSyncUpsert(regList, arnMail.registrationData, { mailId: 'm_arn_2' });
assert.equal(up2.action, 'update');
assert.equal(up2.payload.id, 'reg_1');
assert.equal(up2.payload.status, 'ARN Generated');
assert.equal(up2.payload.arn, 'AA0912260044556');
regList = [up2.payload];

const up3 = resolveGstRegistrationSyncUpsert(regList, queryMail.registrationData, { mailId: 'm_qry_3' });
assert.equal(up3.action, 'update');
assert.equal(up3.payload.status, 'Query Raised');
assert.equal(up3.payload.dueDate, '2026-12-12');
regList = [up3.payload];

const up4 = resolveGstRegistrationSyncUpsert(regList, approvedMail.registrationData, { mailId: 'm_app_4' });
assert.equal(up4.action, 'update');
assert.equal(up4.payload.status, 'Completed');
assert.equal(up4.payload.gstin, '09SHARM1234F1Z5');

// Cancellation Notice REG-17 must keep NOTICE_ISSUED and set CANCELLATION_NOTICE metadata
const cancNoticeMail = parseGstEmailMessage({
  id: 'm_cn_17',
  subject: 'Show Cause Notice for Cancellation of Registration FORM GST REG-17',
  bodyText: 'GSTIN: 09AABCS1234F1Z5 Trade Name: SHREE TRADERS Ref No: ZD0912260077777 dated 10/12/2026 due date 17/12/2026 due to non-filing of GSTR-3B returns.',
});
assert.equal(cancNoticeMail.emailType, 'NOTICE_ISSUED');
assert.equal(cancNoticeMail.registrationData?.eventType, 'CANCELLATION_NOTICE');

// REG-20 Cancellation Proceedings Dropped must NOT cancel client or add GSTR-10
const cancDropMail = parseGstEmailMessage({
  id: 'm_cd_20',
  subject: 'Order for dropping the proceedings for cancellation of registration FORM GST REG-20',
  bodyText: 'GSTIN: 09AABCS1234F1Z5 Ref No: ZD0912260077777 dated 15/12/2026.',
});
assert.equal(cancDropMail.registrationData?.eventType, 'CANCELLATION_DROPPED');
assert.equal(
  buildGstr10CancellationWorkTask([], { regData: cancDropMail.registrationData, mailMeta: { mailId: 'm_cd_20' } }).action,
  'noop'
);

// Taxpayer Cancellation (REG-16) / Cancellation Order (REG-19) -> Work Log + 3-month Reminder (deduped)
const cancAppliedMail = parseGstEmailMessage({
  id: 'm_ca_16',
  subject: 'Application for Cancellation of Registration FORM GST REG-16',
  bodyText: 'Dear SHREE TRADERS, GSTIN: 09AABCS1234F1Z5. Application ARN: AA0912260088888 submitted on 10/12/2026. Effective date of cancellation: 01/12/2026.',
});
assert.equal(cancAppliedMail.emailType, 'GST_REG_EVENT');
assert.equal(cancAppliedMail.registrationData?.eventType, 'CANCELLATION_APPLIED');
assert.equal(cancAppliedMail.registrationData?.gstr10DueDate, '2027-03-01');
assert.equal(addMonthsToIsoDate('2026-11-30', 3), '2027-02-28');

const work1 = buildGstr10CancellationWorkTask([], {
  client: { id: 'c1', tradeName: 'SHREE TRADERS', mobile: '9999988888', gstProfile: { gstin: '09AABCS1234F1Z5' } },
  regData: cancAppliedMail.registrationData,
  mailMeta: { mailId: 'm_ca_16' },
});
assert.equal(work1.action, 'insert');
assert.ok(work1.payload.description.includes('GSTR-10 Final Return'));
assert.equal(work1.payload.dueDate, '2027-03-01');
assert.equal(work1.payload.priority, 'High');

const work1Dup = buildGstr10CancellationWorkTask([{ ...work1.payload, id: 'w1' }], {
  client: { id: 'c1', tradeName: 'SHREE TRADERS', gstProfile: { gstin: '09AABCS1234F1Z5' } },
  regData: cancAppliedMail.registrationData,
  mailMeta: { mailId: 'm_ca_16_fwd' },
});
assert.equal(work1Dup.action, 'noop', 'Duplicate GSTR-10 Work Log entry must never be created for same GSTIN');

// End-to-end 24x7 Cloud Webhook test for TRN -> ARN -> REG-19 Cancelled -> Client status + Work Log
const makeCollectionMock = (backing) => ({
  async findOne(filter) {
    return backing.find((d) => (!filter.name || d.name === filter.name) && (!filter.createdBy?.$in || filter.createdBy.$in.includes(d.createdBy))) || null;
  },
  find(filter) {
    const res = backing.filter((d) => (!filter.name || d.name === filter.name) && (!filter.createdBy?.$in || filter.createdBy.$in.includes(d.createdBy)));
    return { toArray: async () => res };
  },
  async insertOne(doc) {
    const newDoc = { ...doc, _id: `id_${backing.length + 1}` };
    backing.push(newDoc);
    return { insertedId: newDoc._id };
  },
  async findOneAndUpdate(filter, upd, opts) {
    const doc = backing.find((d) => {
      if (filter.$or) {
        return filter.$or.some((clause) =>
          (clause._id?.$in && clause._id.$in.includes(d._id)) ||
          (clause['data.id'] && d.data?.id === clause['data.id'])
        );
      }
      if (filter._id?.$in) return filter._id.$in.includes(d._id);
      if (filter._id) return d._id === filter._id;
      return d.name === filter.name && d.createdBy === filter.createdBy;
    });
    if (!doc && opts?.upsert) {
      const ins = { _id: `id_${backing.length + 1}`, ...(upd.$setOnInsert || {}) };
      if (upd.$set) for (const [k, v] of Object.entries(upd.$set)) setDeepMock(ins, k, v);
      backing.push(ins);
      return ins;
    }
    if (doc && upd.$set) {
      for (const [k, v] of Object.entries(upd.$set)) setDeepMock(doc, k, v);
    }
    return doc || null;
  },
});

const regWebhookItems = [
  {
    _id: 'cli_canc_1',
    name: 'client',
    createdBy: 'u_reg',
    data: { id: 'cli_canc_1', tradeName: 'CANCEL TRADERS', mobile: '9111122222', gstProfile: { gstin: '09CANCL1234F1Z5', gstStatus: 'Active' } },
  },
];
const regStore = [];
const workStore = [];
const regWhRes = await processWebhookMessagesForTenant({
  itemsColl: makeCollectionMock(regWebhookItems),
  regColl: makeCollectionMock(regStore),
  workColl: makeCollectionMock(workStore),
  userMatches: ['u_reg'],
  creatorId: 'u_reg',
  creatorName: 'tester',
  messages: [
    {
      id: 'w_trn_1',
      subject: 'Temporary Reference Number (TRN) for New Registration',
      bodyText: 'Dear ALPHA TRADERS, Temporary Reference Number (TRN): 092699998888TRN generated on 01/12/2026.',
      internalDate: 1796083200000,
    },
    {
      id: 'w_arn_2',
      subject: 'FORM GST REG-01 ARN Generated',
      bodyText: 'Trade Name: ALPHA TRADERS TRN: 092699998888TRN ARN: AA0912269988776 dated 02/12/2026.',
      internalDate: 1796169600000,
    },
    {
      id: 'w_canc_19',
      subject: 'Order for Cancellation of Registration (FORM GST REG-19)',
      bodyText: 'GSTIN: 09CANCL1234F1Z5 has been cancelled on 12/12/2026 effective date of cancellation: 10/12/2026.',
      internalDate: 1797033600000,
    },
  ],
});
assert.equal(regWhRes.regUpdated, 3, 'Webhook must track TRN insert, ARN update on same record, and Cancellation order');
assert.equal(regWhRes.gstr10Created, 1, 'Webhook must auto-create GSTR-10 Final Return Practice Work Log task');
const alphaReg = regStore.find((r) => r.trn === '092699998888TRN');
assert.ok(alphaReg && alphaReg.arn === 'AA0912269988776' && alphaReg.status === 'ARN Generated', 'TRN + ARN webhook updates must stay consolidated in one record');
assert.equal(regWebhookItems[0].data.gstProfile.gstStatus, 'Cancelled', 'REG-19 Order must update client GST status to Cancelled');
assert.equal(regWebhookItems[0].data.gstProfile.cancelDate, '2026-12-10');
assert.equal(workStore.length, 1);
assert.equal(workStore[0].dueDate, '2027-03-10');

const inboxTypeFilterSrc = fs.readFileSync(path.join(rootDir, 'pages/LitigationSuite/NoticeMailInbox.tsx'), 'utf8');
assert.ok(
  inboxTypeFilterSrc.includes('returnTypeFilter') &&
  inboxTypeFilterSrc.includes('noticeTypeFilter') &&
  inboxTypeFilterSrc.includes('Filter by Type') &&
  inboxTypeFilterSrc.includes('GSTR-3B') &&
  inboxTypeFilterSrc.includes('GSTR-1') &&
  inboxTypeFilterSrc.includes('CHALLAN_PAID'),
  'NoticeMailInbox must expose Type filters for GSTR-3B, GSTR-1, Challan Paid, Reg/Cancel, and Notice types'
);

// 38. Auto-Sync Notice Reply Filed, Order Passed, Appeal Filed (APL-01), Appeal Admitted (APL-02), and Personal Hearing Mails
console.log('Running Litigation Auto-Sync (Reply Filed, Order, Appeal Filed, Appeal Admitted & Personal Hearing) tests...');

const replyFiledMail = parseGstEmailMessage({
  id: 'm_lit_rep_1',
  subject: 'Reply in Form GST DRC-06 filed against Notice ZD0911260011111',
  bodyText: 'Dear LAXMI TRADERS, GSTIN: 09LAXMI1234F1Z5. Reply to SCN Ref No: ZD0911260011111 filed on 04/12/2026 with ARN: AA0912260011112.',
  internalDate: 1796342400000,
});
assert.equal(replyFiledMail.emailType, 'REPLY_FILED');
assert.equal(replyFiledMail.litigationStage, 'REPLY_FILED');
assert.equal(replyFiledMail.litigationData?.arn, 'AA0912260011112');

const demandOrderMail = parseGstEmailMessage({
  id: 'm_lit_ord_1',
  subject: 'Summary of Order in Form GST DRC-07 issued against SCN ZD0911260011111',
  bodyText: 'GSTIN: 09LAXMI1234F1Z5 Ref No: ZD0912260022222 SCN Ref No: ZD0911260011111 Order Date: 15/12/2026 Tax: Rs. 50,000 Interest: Rs. 5,000 Penalty: Rs. 5,000 Total Demand: Rs. 60,000.',
  internalDate: 1797292800000,
});
assert.equal(demandOrderMail.emailType, 'ORDER_PASSED');
assert.equal(demandOrderMail.litigationStage, 'ORDER_PASSED');
assert.equal(demandOrderMail.litigationData?.suggestedStatus, 'Demand');
assert.equal(demandOrderMail.litigationData?.totalDemandAmount, 60000);

const appealFiledMail = parseGstEmailMessage({
  id: 'm_apl_01',
  subject: 'Appeal Filed in Form GST APL-01 against Order ZD0912260022222',
  bodyText: 'GSTIN: 09LAXMI1234F1Z5. Appeal Application Form GST APL-01 filed on 20/12/2026. ARN: AB0912260033333 against Impugned Order No: ZD0912260022222 FY 2023-24.',
  internalDate: 1797724800000,
});
assert.equal(appealFiledMail.emailType, 'REPLY_FILED');
assert.equal(appealFiledMail.litigationStage, 'APPEAL_FILED');
assert.equal(appealFiledMail.litigationData?.formType, 'APL-01');
assert.equal(appealFiledMail.litigationData?.isAppealContext, true);

const appealAdmittedMail = parseGstEmailMessage({
  id: 'm_apl_02',
  subject: 'Final Acknowledgement in Form GST APL-02 - Appeal Admitted',
  bodyText: 'GSTIN: 09LAXMI1234F1Z5. Appeal has been admitted vide Form GST APL-02. ARN: AB0912260033333 Filing No: APL091226000777 dated 22/12/2026.',
  internalDate: 1797897600000,
});
assert.equal(appealAdmittedMail.emailType, 'REPLY_FILED');
assert.equal(appealAdmittedMail.litigationStage, 'APPEAL_ADMITTED');
assert.equal(appealAdmittedMail.litigationData?.formType, 'APL-02');
assert.equal(appealAdmittedMail.litigationData?.filingNo, 'APL091226000777');

const appealHearingMail = parseGstEmailMessage({
  id: 'm_apl_ph',
  subject: 'Intimation of Personal Hearing in Appeal Filing No APL091226000777',
  bodyText: 'GSTIN: 09LAXMI1234F1Z5. You are requested to appear before Appellate Authority for personal hearing on 28/12/2026. ARN: AB0912260033333.',
  internalDate: 1798070400000,
});
assert.equal(appealHearingMail.emailType, 'NOTICE_ISSUED');
assert.equal(appealHearingMail.litigationStage, 'HEARING_NOTICE');
assert.equal(appealHearingMail.litigationData?.hearingDate, '2026-12-28');
assert.equal(appealHearingMail.litigationData?.isAppealContext, true);

// Test end-to-end Webhook Litigation lifecycle:
// Notice Pending -> Reply Filed (shifts Pending -> Filed) -> DRC-07 Order (shifts Filed -> Demand)
// -> APL-01 Appeal Filed (creates linked Appeal in Filed while keeping Demand Notice intact!)
// -> APL-02 Admitted (updates Filing No on Appeal) -> Personal Hearing (updates hearingDate & keeps Filed!)
const litItems = [
  {
    _id: 'cli_lit_1',
    name: 'client',
    createdBy: 'u_lit',
    data: { id: 'cli_lit_1', tradeName: 'LAXMI TRADERS', gstProfile: { gstin: '09LAXMI1234F1Z5' } },
  },
];
const litCollBacking = [
  {
    _id: 'lit_rec_orig',
    id: 'lit_rec_orig',
    createdBy: 'u_lit',
    clientId: 'cli_lit_1',
    clientName: 'LAXMI TRADERS',
    category: 'Notice',
    status: 'Pending',
    formType: 'DRC-01',
    referenceNo: 'ZD0911260011111',
    section: '73',
    taxPeriod: '2023-24',
    issuedDate: '2026-11-20',
    dueDate: '2026-12-20',
  },
];

const litWebhookRes = await processWebhookMessagesForTenant({
  itemsColl: makeCollectionMock(litItems),
  litColl: makeCollectionMock(litCollBacking),
  userMatches: ['u_lit'],
  creatorId: 'u_lit',
  creatorName: 'tester',
  messages: [
    {
      id: 'm_lit_rep_1',
      subject: 'Reply in Form GST DRC-06 filed against Notice ZD0911260011111',
      bodyText: 'Dear LAXMI TRADERS, GSTIN: 09LAXMI1234F1Z5. Reply to SCN Ref No: ZD0911260011111 filed on 04/12/2026 with ARN: AA0912260011112.',
      internalDate: 1796342400000,
    },
    {
      id: 'm_lit_ord_1',
      subject: 'Summary of Order in Form GST DRC-07 issued against SCN ZD0911260011111',
      bodyText: 'GSTIN: 09LAXMI1234F1Z5 Ref No: ZD0912260022222 SCN Ref No: ZD0911260011111 Order Date: 15/12/2026 Total Demand: Rs. 60,000.',
      internalDate: 1797292800000,
    },
    {
      id: 'm_apl_01',
      subject: 'Appeal Filed in Form GST APL-01 against Order ZD0912260022222',
      bodyText: 'GSTIN: 09LAXMI1234F1Z5. Form GST APL-01 filed on 20/12/2026. ARN: AB0912260033333 against Impugned Order No: ZD0912260022222 FY 2023-24.',
      internalDate: 1797724800000,
    },
    {
      id: 'm_apl_02',
      subject: 'Final Acknowledgement in Form GST APL-02 - Appeal Admitted',
      bodyText: 'GSTIN: 09LAXMI1234F1Z5. Appeal admitted vide Form GST APL-02. ARN: AB0912260033333 Filing No: APL091226000777 dated 22/12/2026.',
      internalDate: 1797897600000,
    },
    {
      id: 'm_apl_ph',
      subject: 'Intimation of Personal Hearing in Appeal Filing No APL091226000777',
      bodyText: 'GSTIN: 09LAXMI1234F1Z5. Personal hearing on 28/12/2026 before Appellate Authority. ARN: AB0912260033333.',
      internalDate: 1798070400000,
    },
  ],
});

assert.equal(litWebhookRes.litUpdated, 5, 'Webhook must automatically process Reply Filed, Order Passed, Appeal Filed, Appeal Admitted & Hearing mails');
assert.equal(litWebhookRes.queuedLitigationMails, 0, 'Matched litigation update mails must auto-sync instead of queuing for manual clicks');
assert.equal(litCollBacking.length, 2, 'Notice must remain intact as Demand Order while creating 1 linked Appeal record (zero duplicate appeals)');

const origNoticeUpdated = litCollBacking.find((r) => r._id === 'lit_rec_orig');
assert.equal(origNoticeUpdated.status, 'Demand', 'Notice must stay at Demand status even after Appeal is filed');
assert.equal(origNoticeUpdated.replyReferenceNo, 'AA0912260011112', 'Notice must retain reply ARN from DRC-06 mail');
assert.equal(origNoticeUpdated.oioRefNo, 'ZD0912260022222', 'Notice must record Order Ref No while keeping SCN Ref No');
assert.equal(origNoticeUpdated.totalDemandAmount, 60000);

const createdAppeal = litCollBacking.find((r) => r.category === 'Appeal');
assert.ok(createdAppeal, 'APL-01/APL-02/Hearing sequence must create & update 1 Appeal record');
assert.equal(createdAppeal.status, 'Filed', 'Appeal Hearing must preserve Filed status and not regress to Pending');
assert.equal(createdAppeal.arn, 'AB0912260033333');
assert.equal(createdAppeal.filingNo, 'APL091226000777', 'APL-02 Admitted mail must feed Filing No into Appeal');
assert.equal(createdAppeal.hearingDate, '2026-12-28', 'Appeal Personal Hearing mail must feed hearingDate into Appeal');
assert.equal(createdAppeal.oioRefNo, 'ZD0912260022222', 'Appeal must link back to Demand Order ZD0912260022222');
assert.equal(createdAppeal.previousNoticeRef, 'ZD0911260011111', 'Appeal must link back to original SCN ZD0911260011111');
assert.ok(Array.isArray(createdAppeal.portalDocuments) && createdAppeal.portalDocuments.some((d) => d.tab === 'Hearing' && d.date === '2026-12-28'));

const remItemsCtrlSrc = fs.readFileSync(path.join(rootDir, 'backend/src/controllers/items.controller.js'), 'utf8');
assert.ok(
  remItemsCtrlSrc.includes("status: { $in: ['Pending', 'Filed'] }") &&
  remItemsCtrlSrc.includes('Boolean(r.hearingDate)'),
  'Reminders litigation controller must include Filed Notices & Appeals that have Personal Hearing dates'
);

// 39) Regression test: Drive folder sharing must NOT send "has invited you to contribute to the following shared folder" emails repeatedly
const silentShareScript = buildGoogleAppsScriptSource({
  webhookUrl: 'https://clientifyoffice.onrender.com/api/gst/mail-webhook',
  webhookToken: 'tok_silent_share_test',
  driveShareEmail: 'clientifyoffice@gmail.com',
});
assert.ok(
  silentShareScript.includes('const SEND_DRIVE_SHARE_EMAIL = false;') &&
  silentShareScript.includes('sendNotificationEmail=false') &&
  silentShareScript.includes('shareFolderSafelyOnce_') &&
  silentShareScript.includes('CLIENTIFY_SHARED_FOLDERS'),
  'Apps Script must disable Drive folder share invite email by default and guard with CLIENTIFY_SHARED_FOLDERS cache'
);

const runAppsScriptShareSimulation = ({ scriptSrc, initialEditors = [], fetchStatus = 200 }) => {
  let addEditorCalls = 0;
  let fetchCalls = [];
  const propsStore = new Map();
  const folder = {
    getId: () => 'fld_test_1',
    getOwner: () => ({ getEmail: () => 'narendrarsrivastava@gmail.com' }),
    getEditors: () => initialEditors.map((e) => ({ getEmail: () => e })),
    addEditor: () => { addEditorCalls += 1; },
  };
  const props = {
    getProperty: (k) => (propsStore.has(k) ? propsStore.get(k) : null),
    setProperty: (k, v) => { propsStore.set(k, String(v)); },
  };
  const Session = { getEffectiveUser: () => ({ getEmail: () => 'narendrarsrivastava@gmail.com' }) };
  const PropertiesService = { getScriptProperties: () => props };
  const DriveApp = {
    getFoldersByName: () => ({ hasNext: () => true, next: () => folder }),
    createFolder: () => folder,
  };
  const ScriptApp = { getOAuthToken: () => 'tok_oauth' };
  const UrlFetchApp = {
    fetch: (url, opts) => {
      fetchCalls.push({ url, opts });
      return { getResponseCode: () => fetchStatus, getContentText: () => '{}' };
    },
  };
  const fn = new Function(
    'Session',
    'PropertiesService',
    'DriveApp',
    'ScriptApp',
    'UrlFetchApp',
    `${scriptSrc}\nreturn { ensureFolder_ };`
  );
  const { ensureFolder_ } = fn(Session, PropertiesService, DriveApp, ScriptApp, UrlFetchApp);
  ensureFolder_('Clientify GST Certificates', props);
  ensureFolder_('Clientify GST Certificates', props);
  ensureFolder_('Clientify GST Certificates', props);
  return { addEditorCalls, fetchCalls };
};

const simSilent = runAppsScriptShareSimulation({ scriptSrc: silentShareScript, initialEditors: [] });
assert.equal(simSilent.addEditorCalls, 0, 'Silent share mode must NEVER call folder.addEditor (which triggers invite emails)');
assert.equal(simSilent.fetchCalls.length, 1, 'Silent share mode must call Drive permissions API with sendNotificationEmail=false ONLY ONCE and cache thereafter');
assert.ok(simSilent.fetchCalls[0].url.includes('sendNotificationEmail=false'), 'Drive permissions call must pass sendNotificationEmail=false');

const simAlreadyEditor = runAppsScriptShareSimulation({
  scriptSrc: silentShareScript,
  initialEditors: ['clientifyoffice@gmail.com'],
});
assert.equal(simAlreadyEditor.addEditorCalls, 0);
assert.equal(simAlreadyEditor.fetchCalls.length, 0, 'Existing editor on Drive folder must skip sharing completely');

const optInShareScript = buildGoogleAppsScriptSource({
  webhookUrl: 'https://clientifyoffice.onrender.com/api/gst/mail-webhook',
  webhookToken: 'tok_opt_in_share_test',
  driveShareEmail: 'clientifyoffice@gmail.com',
  sendShareNotificationEmail: true,
});
const simOptIn = runAppsScriptShareSimulation({ scriptSrc: optInShareScript, initialEditors: [] });
assert.equal(simOptIn.addEditorCalls, 1, 'Even if share invite email is explicitly enabled, folder.addEditor must run at most once per folder (not every 10 minutes)');

const gwSrcCheck = fs.readFileSync(path.join(rootDir, 'services/googleWorkspace.ts'), 'utf8');
assert.ok(
  gwSrcCheck.includes('autoSendToGmail: false') &&
  gwSrcCheck.includes('sendDriveShareEmail: false'),
  'Google Vault defaults must keep autoSendToGmail and sendDriveShareEmail disabled (OFF)'
);
const vaultPanelSrc39 = fs.readFileSync(path.join(rootDir, 'components/GoogleVaultSettingsPanel.tsx'), 'utf8');
assert.ok(
  vaultPanelSrc39.includes('sendDriveShareEmail') &&
  vaultPanelSrc39.includes('sendNotificationEmail=false'),
  'GoogleVaultSettingsPanel must expose sendDriveShareEmail toggle and Refresh Apps Script guidance'
);

// 40) Regression test: Notice sync must keep MV3 service worker alive while opening tab, fill login without race, and never open a duplicate tab over extension tab
const bgTabOpenSrc = fs.readFileSync(path.join(rootDir, 'chrome-extension/background.js'), 'utf8');
assert.ok(
  bgTabOpenSrc.includes('function createActivePortalTabSafely') &&
  bgTabOpenSrc.includes('chrome.windows.create({ url, focused: true }') &&
  bgTabOpenSrc.includes('CLIENTIFY_EXTENSION_NOTICE_TAB_OPENED') &&
  bgTabOpenSrc.includes('latest.autoFilledForPassVersion !== fillKey') &&
  bgTabOpenSrc.includes('return true;'),
  'Extension background.js must keep MV3 message port open, avoid tabId session race during auto-fill, and emit CLIENTIFY_EXTENSION_NOTICE_TAB_OPENED'
);
const bridgeTabSrc = fs.readFileSync(path.join(rootDir, 'chrome-extension/content_clientify.js'), 'utf8');
assert.ok(
  bridgeTabSrc.includes('resolveBridgeErrorType') &&
  bridgeTabSrc.includes("'CLIENTIFY_EXTENSION_NOTICE_ERROR'") &&
  bridgeTabSrc.includes("'CLIENTIFY_EXTENSION_NOTICE_TAB_OPENED'") &&
  bridgeTabSrc.includes('clientify_ext_bridge_mount') &&
  bridgeTabSrc.includes('resp?.tabId'),
  'Extension content_clientify.js must tear down old isolated-world bridges via CustomEvent, forward runtime errors to Notice modal, and relay CLIENTIFY_EXTENSION_NOTICE_TAB_OPENED'
);
const noticeModalTabSrc = fs.readFileSync(path.join(rootDir, 'components/GSTNoticeSyncModal.tsx'), 'utf8');
assert.ok(
  noticeModalTabSrc.includes('dispatchNoticeOpenWithFallback') &&
  noticeModalTabSrc.includes('showManualPortalHint') &&
  noticeModalTabSrc.includes('Tab nahi khula? Open Manually') &&
  noticeModalTabSrc.includes('CLIENTIFY_EXTENSION_NOTICE_TAB_OPENED') &&
  noticeModalTabSrc.includes('wasOpenRef') &&
  noticeModalTabSrc.includes('Open GST Portal Tab Manually') &&
  noticeModalTabSrc.includes('disabled={busy || (!selectedClient && !targetRecord)}'),
  'GSTNoticeSyncModal must never overwrite extension tab with delayed window.open, must show manual hint if unacked, and must preserve state across refetches'
);

// 41) Regression test: Notice sync must NOT bounce to Dashboard between notices and must survive per-row portal errors cleanly
assert.ok(
  bgTabOpenSrc.includes('Wait cleanly inside SPA until Back transition finishes & table rows actually mount') &&
  bgTabOpenSrc.includes('settledState.hasList && !settledState.stillFolder') &&
  bgTabOpenSrc.includes('directBackOk') &&
  bgTabOpenSrc.includes('catch (rowErr)') &&
  bgTabOpenSrc.includes('sec.required && collectedByKey.size === 0'),
  'runNoticeOrderExtraction must avoid Dashboard round-trips after each notice, wait for rows after Back, and isolate per-row errors'
);

// 42) Regression test (Ashish General Sales live sync findings): Tax Period(s) != "s(s)", generic "REPLY" never merges different FY/CaseIDs,
//     "No Records Found" reply never marks Filed with issuedDate, Sec 61->73 FY consolidation works, and Angular XHR/tab PDF capture works
const taxPeriodParsedFromBanner = parseLitigationDocumentText(
  `Case ID\nAD090823002192D\nGSTIN/UIN/Temporary ID\n09AEEPA8064L1ZA\nTax Period(s)\n\nJul 2017 to Mar 2018\nStatus\nRecommended for action u/s 73`,
  'Notice'
);
assert.equal(taxPeriodParsedFromBanner.taxPeriod, '2017-18', 'Tax Period(s) followed by Jul 2017 to Mar 2018 must parse to 2017-18, never "s(s)"');

const ashishReconciled = await reconcilePortalNoticeCases({
  client: {
    ...sampleNoticeClient,
    id: 'c-ashish',
    tradeName: 'M/S ASHISH GENERAL SALES',
    gstProfile: { gstin: '09AEEPA8064L1ZA', lastNoticeSyncDate: '', lastAppealSyncDate: '' },
  },
  existingRecords: [],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Notice' },
  extracted: {
    gstin: '09AEEPA8064L1ZA',
    tradeName: 'ASHISH AGRAWAL',
    cases: [
      {
        caseId: 'AD090823002192D',
        referenceNo: 'ZD0908230028649',
        formType: 'ASMT-10',
        section: '61',
        issuedDate: '2023-08-01',
        dueDate: '2023-08-31',
        statusText: 'Recommended for action u/s 73',
        recommendedToSection: '73',
        taxPeriodFromHeader: '',
        taxPeriod: '',
        bodySnippet: 'Case ID\nAD090823002192D\nTax Period(s)\n\nJul 2017 to Mar 2018\nStatus\nRecommended for action u/s 73',
        notices: [{ referenceNo: 'ZD0908230028649', issuedDate: '2023-08-01', dueDate: '2023-08-31', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
        replies: [{ arn: '', referenceNo: '', filedDate: '', remarks: 'REPLY-ASMT 11 No Records Found', textContent: 'Add Reply REPLY-ASMT 11 No Records Found' }],
        orders: [],
        portalDocuments: [{ tab: 'Reply', title: 'REPLIES', refNo: 'ZD0908230028649', fileName: 'ZD0908230028649_Reply_1.pdf', pdfBase64: '', textContent: 'No Records Found' }],
      },
      {
        caseId: 'AD0910230845245',
        referenceNo: 'ZD091023154205R',
        formType: 'ASMT-12',
        section: '61',
        issuedDate: '2023-10-19',
        statusText: 'Order of acceptance of Reply against Notice u/s 61 (ASMT-12) issued',
        taxPeriodFromHeader: 'Apr 2018 to Mar 2019',
        taxPeriod: 'Apr 2018 to Mar 2019',
        replies: [{ arn: 'REPLY-ASMT 11', referenceNo: 'REPLY-ASMT 11', filedDate: '2023-12-02', remarks: 'REPLY-ASMT 11 | ZD091023154205R | 02/12/2023' }],
        orders: [{ oioRefNo: 'ZD090124269341I', orderDate: '2024-01-30', statusText: 'Order of acceptance of Reply against Notice u/s 61 (ASMT-12) issued', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
      },
      {
        caseId: 'AD090326010084G',
        referenceNo: 'ZD0903260425287',
        formType: 'ASMT-12',
        section: '61',
        issuedDate: '2026-03-10',
        statusText: 'Order of acceptance of Reply against Notice u/s 61 (ASMT-12) issued',
        taxPeriodFromHeader: 'Apr 2022 to Mar 2023',
        taxPeriod: 'Apr 2022 to Mar 2023',
        replies: [{ arn: 'REPLY-ASMT 11', referenceNo: 'REPLY-ASMT 11', filedDate: '2026-04-07', remarks: 'REPLY-ASMT 11 | ZD0903260425287 | 07/04/2026' }],
        orders: [{ oioRefNo: 'ZD090526122799T', orderDate: '2026-05-14', statusText: 'Order of acceptance of Reply against Notice u/s 61 (ASMT-12) issued', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
      },
      {
        caseId: 'AD0909230001718',
        referenceNo: 'ZD0909231274728',
        formType: 'DRC-07',
        section: '73',
        issuedDate: '2023-09-16',
        dueDate: '2023-10-16',
        statusText: 'Order for Drop of proceedings issued',
        bodySnippet: 'Case ID\nAD0909230001718\nTax Period(s)\n\nJul 2017 to Mar 2018\nStatus\nOrder for Drop of proceedings issued',
        replies: [{ arn: 'REPLY', referenceNo: 'REPLY', filedDate: '2023-10-16', remarks: 'REPLY | ZD0909231274728 | 16/10/2023' }],
        orders: [{ oioRefNo: 'ZD0912236455178', orderDate: '2023-12-29', totalDemandAmount: 150000, statusText: 'DROP PROCEEDING', textContent: 'DROP PROCEEDING | Form GST DRC-07 proposed SCN tax Rs. 1,50,000 dropped', fileName: 'AMYDT_DRPRC_ZD0912236455178.pdf', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
      },
      {
        caseId: 'AD091124200145N',
        referenceNo: 'ZD091124428126K',
        formType: 'DRC-07',
        section: '73',
        issuedDate: '2024-11-26',
        dueDate: '2024-12-26',
        statusText: 'Order for creation of demand issued',
        taxPeriodFromHeader: 'Apr 2020 to Mar 2021',
        taxPeriod: 'Apr 2020 to Mar 2021',
        replies: [{ arn: 'REPLY', referenceNo: 'REPLY', filedDate: '2024-12-12', remarks: 'REPLY | ZD091124428126K | 12/12/2024' }],
        orders: [{ oioRefNo: 'ZD090225333235K', orderDate: '2025-02-24', totalDemandAmount: 185000, statusText: 'Assessment order and GST DRC-07', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
      },
      {
        caseId: 'ZD090622025444I',
        referenceNo: 'ZD090622025444I',
        type: 'Enforcement Case',
        description: 'MOV-07 Order',
        formType: 'MOV-07',
        section: '129',
        issuedDate: '2026-06-01',
        dueDate: '2026-06-04',
        statusText: 'Order Passed',
        orders: [{ oioRefNo: 'ZD090626008114K', orderDate: '2026-06-01', totalDemandAmount: 52000, statusText: 'Order Passed', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
      },
      {
        caseId: 'ZD091025066328A',
        referenceNo: 'ZD091025066328A',
        type: 'Voluntary Payment',
        description: 'Intimation Of Voluntary Payment DRC-03',
        formType: 'DRC-03',
        section: '73',
        issuedDate: '2025-10-13',
        dueDate: '2025-11-12',
        statusText: 'Submitted',
      },
      {
        caseId: 'ZD090525066611A',
        referenceNo: 'ZD090525066611A',
        sourceSectionKind: 'Appeal',
        formType: 'APL-04',
        section: '107',
        taxPeriodFromHeader: 'Apr 2020 to Mar 2021',
        taxPeriod: '2020-21',
        oioRefNo: '',
        appeals: [{ arn: 'AA0905250099999', filedDate: '2025-05-19', textContent: 'Date of Filing: 19/05/2025' }],
        orders: [{ oioRefNo: 'ZD090525066611A', orderDate: '2025-09-19', statusText: 'Appeal Allowed', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
      },
    ],
  },
});

const ashishRefs = ashishReconciled.recordsToSave.map((x) => `${x.record.category}:${x.record.referenceNo}:${x.record.taxPeriod}`).sort();
assert.equal(ashishReconciled.recordsToSave.length, 5, 'Must produce 5 separate records (Sec 61 FY17-18 consolidated into Sec 73 FY17-18; FY18-19 != FY22-23; FY17-18 != FY20-21; Appeal; and Enforcement + Voluntary Payment DRC-03 excluded): ' + JSON.stringify(ashishRefs));
const ashish61_1819 = ashishReconciled.recordsToSave.find((x) => x.record.referenceNo === 'ZD091023154205R')?.record;
const ashish61_2223 = ashishReconciled.recordsToSave.find((x) => x.record.referenceNo === 'ZD0903260425287')?.record;
const ashish73_1718 = ashishReconciled.recordsToSave.find((x) => x.record.referenceNo === 'ZD0909231274728');
const ashish73_2021 = ashishReconciled.recordsToSave.find((x) => x.record.referenceNo === 'ZD091124428126K')?.record;
const ashishAppeal = ashishReconciled.recordsToSave.find((x) => x.record.referenceNo === 'ZD090525066611A')?.record;
assert.equal(ashish61_1819?.taxPeriod, '2018-19');
assert.equal(ashish61_2223?.taxPeriod, '2022-23');
assert.equal(ashish73_1718?.record?.taxPeriod, '2017-18', 'Tax Period(s) must parse 2017-18 instead of s(s)');
assert.equal(ashish73_1718?.record?.status, 'Drop', 'Sec 73 DROP PROCEEDING / Order for Drop of proceedings must classify as Drop even if proposed SCN/DRC-07 amount appeared');
assert.equal(ashish73_1718?.suggestedOrderOutcome, 'Drop');
assert.equal(ashish73_1718?.record?.previousNoticeRef, 'ZD0908230028649', 'Recommended Sec 61 FY 2017-18 must consolidate into Sec 73 FY 2017-18');
assert.equal(ashish73_2021?.taxPeriod, '2020-21');
assert.equal(ashish73_2021?.status, 'Drop', 'Linked FY 2020-21 Demand Order must automatically shift to Drop when Appeal receives Relief (Allowed)');
assert.ok(/relief in appeal/i.test(String(ashish73_2021?.remarks || '')), 'Shifted FY 2020-21 Notice Drop remark must include Relief in Appeal');
assert.ok(ashishReconciled.skippedItems.some((s) => s.referenceNo === 'ZD090622025444I'), 'Enforcement Case (MOV-07 / Sec 129) must be skipped');
assert.ok(ashishReconciled.skippedItems.some((s) => s.referenceNo === 'ZD091025066328A'), 'Voluntary Payment (DRC-03) must be skipped');
assert.equal(ashishAppeal?.previousNoticeRef, 'ZD091124428126K', 'Appeal FY 2020-21 must link to Demand Order AD091124200145N');
assert.notEqual(ashishAppeal?.oioRefNo, 'ZD090525066611A', 'Appeal must not set its own APL-04 reference as Impugned OIO');
const bgSrc42 = fs.readFileSync(path.join(rootDir, 'chrome-extension/background.js'), 'utf8');
assert.ok(
  bgSrc42.includes('XMLHttpRequest.prototype.send') &&
  bgSrc42.includes('getClickablePdfTriggersInScope') &&
  bgSrc42.includes('isEnforcementRow') &&
  bgSrc42.includes('isVoluntaryPaymentRow') &&
  bgSrc42.includes('looksLikeDropOrderRow'),
  'Extension must hook XHR/fetch, relocate row triggers, guard Drop orders against demand misclassification, and skip Enforcement + Voluntary Payment DRC-03'
);

// 43. Multi-attachment Order PDFs, PDF viewer z-index above Detail modal, and zero unrendered FontAwesome <i> tags
const multiOrderPayload1 = 'data:application/pdf;base64,JVBERi0xLjQK' + 'A'.repeat(120) + '_SUMMARY_PDF';
const multiOrderPayload2 = 'data:application/pdf;base64,JVBERi0xLjQK' + 'B'.repeat(120) + '_SPEAKING_ORDER';

const multiAttachReconciled = await reconcilePortalNoticeCases({
  client: { id: 'c_multi', name: 'Ashish General Sales', gstin: '09ASHISH1234F1Z2' },
  existingRecords: [],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Notice' },
  extracted: {
    gstin: '09ASHISH1234F1Z2',
    cases: [
      {
        caseId: 'AD091023154205R',
        referenceNo: 'ZD091023154205R',
        sourceSectionKind: 'Notice',
        formType: 'ASMT-10',
        section: '61',
        issuedDate: '2023-10-19',
        taxPeriodFromHeader: 'Apr 2018 to Mar 2019',
        taxPeriod: '2018-19',
        statusText: 'Order of acceptance of Reply against Notice u/s 61 (ASMT-12) issued',
        orderDate: '2024-01-12',
        preferSingleStagePdf: true,
        orders: [
          {
            oioRefNo: 'ZD090124269341I',
            orderDate: '2024-01-12',
            statusText: 'Order for Drop of proceedings',
            fileName: 'SR_DrpProcd_ZD090124269341I_12012024.pdf',
            pdfBase64: multiOrderPayload1,
            textContent: 'Order Reference ZD090124269341I 12/01/2024 SR_DrpProcd_ZD090124269341I_12012024.pdf',
          },
          {
            oioRefNo: 'ZD090124269341I',
            orderDate: '2024-01-12',
            statusText: 'Order for Drop of proceedings',
            fileName: 'ASHISH GENERAL SALES 18-19 DP.pdf',
            pdfBase64: multiOrderPayload2,
            textContent: 'Order Reference ZD090124269341I 12/01/2024 SR_DrpProcd_ZD090124269341I_12012024.pdf',
          },
        ],
        portalDocuments: [
          {
            tab: 'Order',
            title: 'SR_DrpProcd_ZD090124269341I_12012024',
            refNo: 'ZD090124269341I',
            date: '2024-01-12',
            fileName: 'SR_DrpProcd_ZD090124269341I_12012024.pdf',
            pdfBase64: multiOrderPayload1,
            textContent: 'Order Reference ZD090124269341I 12/01/2024 SR_DrpProcd_ZD090124269341I_12012024.pdf',
          },
          {
            tab: 'Order',
            title: 'ASHISH GENERAL SALES 18-19 DP',
            refNo: 'ZD090124269341I',
            date: '2024-01-12',
            fileName: 'ASHISH GENERAL SALES 18-19 DP.pdf',
            pdfBase64: multiOrderPayload2,
            textContent: 'Order Reference ZD090124269341I 12/01/2024 SR_DrpProcd_ZD090124269341I_12012024.pdf',
          },
        ],
      },
    ],
  },
});

assert.equal(multiAttachReconciled.recordsToSave.length, 1, 'Multi-attachment order row must create 1 consolidated notice record');
const multiOrderDocs = (multiAttachReconciled.recordsToSave[0].record.portalDocuments || []).filter((d) => d.tab === 'Order' && d.dataUrl);
assert.equal(multiOrderDocs.length, 2, 'Both Order attachments (Summary + Speaking Order PDF) must be retained even with same refNo/date and preferSingleStagePdf=true');
assert.deepEqual(
  multiOrderDocs.map((d) => d.fileName).sort(),
  ['ASHISH GENERAL SALES 18-19 DP.pdf', 'SR_DrpProcd_ZD090124269341I_12012024.pdf']
);

// Also verify incremental resync merges missing 2nd attachment when existing record only had 1 PDF
const incrementalSecondAtt = await reconcilePortalNoticeCases({
  client: { id: 'c_multi', name: 'Ashish General Sales', gstin: '09ASHISH1234F1Z2', lastNoticeSyncDate: '2026-12-01' },
  existingRecords: [multiAttachReconciled.recordsToSave[0].record].map((r) => ({
    ...r,
    portalDocuments: r.portalDocuments.slice(0, 1),
  })),
  fallbackInput: { scopeCategory: 'Notice', storedLastNoticeSyncDate: '2026-12-01' },
  extracted: {
    gstin: '09ASHISH1234F1Z2',
    cases: [
      {
        caseId: 'AD091023154205R',
        referenceNo: 'ZD091023154205R',
        sourceSectionKind: 'Notice',
        issuedDate: '2023-10-19',
        taxPeriod: '2018-19',
        orderDate: '2024-01-12',
        statusText: 'Order for Drop of proceedings',
        preferSingleStagePdf: true,
        orders: [
          {
            oioRefNo: 'ZD090124269341I',
            orderDate: '2024-01-12',
            fileName: 'ASHISH GENERAL SALES 18-19 DP.pdf',
            pdfBase64: multiOrderPayload2,
            textContent: 'Order Reference ZD090124269341I 12/01/2024 SR_DrpProcd_ZD090124269341I_12012024.pdf',
          },
        ],
        portalDocuments: [
          {
            tab: 'Order',
            title: 'ASHISH GENERAL SALES 18-19 DP',
            refNo: 'ZD090124269341I',
            date: '2024-01-12',
            fileName: 'ASHISH GENERAL SALES 18-19 DP.pdf',
            pdfBase64: multiOrderPayload2,
            textContent: 'Order Reference ZD090124269341I 12/01/2024 SR_DrpProcd_ZD090124269341I_12012024.pdf',
          },
        ],
      },
    ],
  },
});
assert.equal(incrementalSecondAtt.recordsToSave.length, 1, 'Resync discovering missing 2nd Order PDF attachment must update instead of skipping');
assert.equal(
  (incrementalSecondAtt.recordsToSave[0].record.portalDocuments || []).filter((d) => d.dataUrl).length,
  2,
  'Incremental resync must preserve both Order PDFs'
);

// Verify extension multi-attachment capture, LitigationDocumentModal z-index > DetailModal, and zero unrendered <i> FontAwesome tags
assert.ok(
  bgSrc42.includes('triggerIndex') && bgSrc42.includes('maxAttachmentsForRow'),
  'Extension must support multi-attachment triggerIndex capture in Order/Notice/Appeal rows'
);
const docModalSrc43 = fs.readFileSync(path.join(rootDir, 'components/LitigationDocumentModal.tsx'), 'utf8');
const detailModalSrc43 = fs.readFileSync(path.join(rootDir, 'components/LitigationDetailModal.tsx'), 'utf8');
const extractZ = (src) => Math.max(0, ...[...src.matchAll(/z-\[(\d+)\]/g)].map((m) => Number(m[1])));
assert.ok(
  extractZ(docModalSrc43) > extractZ(detailModalSrc43),
  'LitigationDocumentModal z-index must be strictly higher than LitigationDetailModal so PDF opens in front'
);
assert.ok(docModalSrc43.includes('Open Tab'), 'LitigationDocumentModal must provide Open Tab PDF fallback');

let rawFaIconTags = 0;
for (const subDir of ['components', 'pages']) {
  const stack = [path.join(rootDir, subDir)];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (/\.(tsx|ts)$/.test(ent.name)) {
        const txt = fs.readFileSync(full, 'utf8');
        if (/<i\s+className=[^\n]*\bfa-/.test(txt)) rawFaIconTags++;
      }
    }
  }
}
assert.equal(rawFaIconTags, 0, 'No raw <i className="fa-..."> elements should remain in components/ or pages/');

// 44. Existing DB Pending Sec 61 notice (FY 2017-18, e.g. action/referred u/s 73) must merge into Sec 73 & emit supersededRecordIds for DB removal
const existingDbSec61Pending = {
  id: 'db_sec61_pending_1718',
  clientId: 'c_sec61_db',
  category: 'Notice',
  status: 'Pending',
  formType: 'ASMT-10',
  section: '61',
  referenceNo: 'ZD0908230028649',
  caseId: 'AD090823002192D',
  taxPeriod: '2017-18',
  issuedDate: '2023-08-01',
  dueDate: '2023-08-31',
  portalStatus: 'Action initiated u/s 73',
  remarks: 'Referred for adjudication u/s 73',
};
const existingDbSec73Order = {
  id: 'db_sec73_drop_1718',
  clientId: 'c_sec61_db',
  category: 'Notice',
  status: 'Drop',
  formType: 'DRC-07',
  section: '73',
  referenceNo: 'ZD0909231274728',
  caseId: 'AD090923015524F',
  taxPeriod: '2017-18',
  issuedDate: '2023-09-25',
  orderDate: '2024-04-29',
  oioRefNo: 'ZD0904240551123',
};

const cleanupReconcile = await reconcilePortalNoticeCases({
  client: { id: 'c_sec61_db', name: 'Ashish General Sales', gstin: '09ASHISH1234F1Z2', lastNoticeSyncDate: '2026-12-01' },
  existingRecords: [existingDbSec61Pending, existingDbSec73Order],
  fallbackInput: { scopeCategory: 'Notice', storedLastNoticeSyncDate: '2026-12-01' },
  extracted: {
    gstin: '09ASHISH1234F1Z2',
    cases: [],
  },
});

assert.ok(
  Array.isArray(cleanupReconcile.supersededRecordIds) &&
    cleanupReconcile.supersededRecordIds.includes('db_sec61_pending_1718'),
  'Old DB Pending Sec 61 FY 2017-18 notice must be marked in supersededRecordIds for removal when Sec 73 FY 2017-18 exists'
);
const updatedSec73FromSweep = cleanupReconcile.recordsToSave.find(
  (s) => s.record?.id === 'db_sec73_drop_1718'
);
assert.ok(
  updatedSec73FromSweep && updatedSec73FromSweep.record.previousNoticeRef === 'ZD0908230028649',
  'Sec 73 FY 2017-18 record must absorb previousNoticeRef from superseded Sec 61 record'
);
assert.equal(normalizeGstFinancialYear('17-18'), '2017-18');
const syncModalSrc44 = fs.readFileSync(path.join(rootDir, 'components/GSTNoticeSyncModal.tsx'), 'utf8');
assert.ok(
  syncModalSrc44.includes('supersededRecordIds') && syncModalSrc44.includes('deleteLitigationRecord'),
  'GSTNoticeSyncModal must delete supersededRecordIds via api.deleteLitigationRecord'
);

// 45. Appeal Admitted Order/APL-01 FY extraction (ignoring © 2026-27 footer), Challenge-in-Appeal linking to Demand Order, & Dropdown UI
const parsedAppealDoc45 = parseLitigationDocumentText(
  'FORM GST APL-04\nSummary of the Demand after Issue of Order by Appellate Authority\nOrder Ref No: ZD090525066611A\nAppeal Rejected — Demand Confirmed\nOrder pertaining to the Financial Year 2020-21 (01/04/2020 to 31/03/2021)\n© 2026-27 Goods and Services Tax Network'
);
assert.equal(parsedAppealDoc45.taxPeriod, '2020-21', 'Parser must extract 2020-21 from Appeal Order text and ignore © 2026-27 footer');
assert.equal(parsedAppealDoc45.suggestedStatus, 'Demand', 'Appeal Rejected / Demand Confirmed must classify as Demand');

const existingDbSec73Demand2021 = {
  id: 'db_sec73_demand_2021',
  clientId: 'c_apl_link',
  category: 'Notice',
  status: 'Demand',
  formType: 'DRC-07',
  section: '73',
  referenceNo: 'ZD091124428126K',
  oioRefNo: 'AD091124200145N',
  taxPeriod: '2020-21',
  issuedDate: '2024-05-15',
  orderDate: '2024-11-28',
  totalDemandAmount: 485000,
};

const appealChallengeReconcile = await reconcilePortalNoticeCases({
  client: { id: 'c_apl_link', name: 'Ashish General Sales', gstin: '09ASHISH1234F1Z2' },
  existingRecords: [existingDbSec73Demand2021],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Appeal' },
  extracted: {
    gstin: '09ASHISH1234F1Z2',
    cases: [
      {
        caseId: 'AP0905250099111',
        referenceNo: 'ZD090525066611A',
        sourceSectionKind: 'Appeal',
        formType: 'APL-04',
        section: '107',
        taxPeriodFromHeader: '',
        taxPeriod: '',
        statusText: 'Appeal Rejected',
        appeals: [
          {
            arn: 'AA0905250099999',
            filedDate: '2025-05-19',
            textContent: 'FORM GST APL-01 Date of Filing: 19/05/2025 Financial Year: 2020-21',
          },
        ],
        orders: [
          {
            oioRefNo: 'ZD090525066611A',
            orderDate: '2025-09-19',
            statusText: 'Appeal Rejected',
            fileName: 'APL04_ZD090525066611A.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
            textContent: 'Appellate Order APL-04 passed for period 01/04/2020 to 31/03/2021 Appeal Rejected Demand Upheld',
          },
        ],
        portalDocuments: [
          {
            tab: 'Order',
            title: 'APL04_ZD090525066611A',
            refNo: 'ZD090525066611A',
            date: '2025-09-19',
            fileName: 'APL04_ZD090525066611A.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
            textContent: 'Appellate Order APL-04 passed for period 01/04/2020 to 31/03/2021 Appeal Rejected Demand Upheld',
          },
        ],
      },
    ],
  },
});

const syncedAppeal45 = appealChallengeReconcile.recordsToSave.find((x) => x.record?.category === 'Appeal');
const linkedDemandUpdate45 = (appealChallengeReconcile.linkedParentNoticeUpdates || []).find((x) => x.record?.id === 'db_sec73_demand_2021')?.record;
assert.equal(syncedAppeal45?.record?.taxPeriod, '2020-21', 'Appeal with blank header Tax Period must extract 2020-21 from Order copy');
assert.equal(syncedAppeal45?.record?.status, 'Demand', 'Appeal Rejected must save as Demand (Sustained)');
assert.equal(syncedAppeal45?.record?.previousNoticeRef, 'ZD091124428126K', 'Appeal FY 2020-21 must match Sec 73 Demand Order via Tax Period');
assert.ok(linkedDemandUpdate45 && linkedDemandUpdate45.challengedInAppeal === true, 'Existing Sec 73 Demand Order in DB must be marked challengedInAppeal=true in linkedParentNoticeUpdates when linked Appeal is synced');
assert.equal(linkedDemandUpdate45?.aioArn, 'AA0905250099999');

const noticeDemandSrc45 = fs.readFileSync(path.join(rootDir, 'pages/LitigationSuite/GSTNotices/NoticeDemand.tsx'), 'utf8');
const appealDemandSrc45 = fs.readFileSync(path.join(rootDir, 'pages/LitigationSuite/GSTAppeals/AppealDemand.tsx'), 'utf8');
assert.ok(
  noticeDemandSrc45.includes('LitigationActionDropdown') &&
    noticeDemandSrc45.includes('Challenged in Appeal') &&
    !noticeDemandSrc45.includes("onClick={() => updateRecordStatus(rec, 'Drop', true)}"),
  'NoticeDemand must show Challenged in Appeal and use dropdown instead of instant auto-Paid click'
);
assert.ok(
  appealDemandSrc45.includes('LitigationActionDropdown') && appealDemandSrc45.includes('Escalate to GSTAT Tribunal'),
  'AppealDemand must group Paid, GSTAT Tribunal, and High Court actions inside LitigationActionDropdown'
);
assert.ok(
  !bgSrc42.includes('skipExtraDownloadsBecauseOrder || (isAppealFolder && !targetNotice)'),
  'Extension must allow APL-01 binary capture when Appeal Admitted has no Order yet'
);

// 46. Reminders page delete / remove & restore option across all reminder origins
const remindersSrc46 = fs.readFileSync(path.join(rootDir, 'pages/Administration/Reminders.tsx'), 'utf8');
const reminderStoreSrc46 = fs.readFileSync(path.join(rootDir, 'services/reminderStore.ts'), 'utf8');
const useModuleDataSrc46 = fs.readFileSync(path.join(rootDir, 'hooks/useModuleData.ts'), 'utf8');
assert.ok(
  remindersSrc46.includes('handleDeleteReminder') &&
    remindersSrc46.includes('handleRestoreDismissedReminders') &&
    remindersSrc46.includes('Delete Reminder'),
  'Reminders page must provide Delete Reminder and Restore actions'
);
assert.ok(
  reminderStoreSrc46.includes('dismissReminderItem') &&
    reminderStoreSrc46.includes('filterDismissedReminders') &&
    useModuleDataSrc46.includes('filterDismissedReminders'),
  'useModuleData must persistently filter dismissed/deleted reminders across all filter views'
);

// 47. Appeal Admitted -> Filed (not Pending), Drop orders not skipped <= cutoff, Registration Orders excluded, & Demand Order not auto-copied to Appeal Pending
const regAndDropAndAppealSync = await reconcilePortalNoticeCases({
  client: {
    id: 'c_reg_drop_apl',
    name: 'Ashish General Sales',
    gstin: '09ASHISH1234F1Z2',
    lastNoticeSyncDate: '2026-12-17',
    lastAppealSyncDate: '2026-12-17',
  },
  existingRecords: [
    {
      id: 'existing_wrong_demand_to_drop',
      clientId: 'c_reg_drop_apl',
      category: 'Notice',
      status: 'Demand',
      formType: 'DRC-07',
      section: '73',
      referenceNo: 'ZD0909231274728',
      taxPeriod: '2017-18',
      orderDate: '2024-04-29',
    },
  ],
  fallbackInput: {
    forceFullResync: false,
    scopeCategory: 'Notice',
    lastNoticeSyncDate: '2026-12-17',
    lastAppealSyncDate: '2026-12-17',
  },
  extracted: {
    gstin: '09ASHISH1234F1Z2',
    cases: [
      {
        caseId: 'AA0904250099123',
        referenceNo: 'AP0904250099123',
        sourceSectionKind: 'Appeal',
        formType: 'APL-02',
        section: '107',
        taxPeriod: '2020-21',
        statusText: 'Appeal Admitted',
        issuedDate: '2025-04-20',
      },
      {
        caseId: 'AD090923015524F',
        referenceNo: 'ZD0909231274728',
        sourceSectionKind: 'Notice',
        formType: 'DRC-07',
        section: '73',
        taxPeriod: '2017-18',
        statusText: 'Order for Drop of proceedings',
        orderDate: '2024-04-29',
        orders: [
          {
            oioRefNo: 'ZD0904240551123',
            orderDate: '2024-04-29',
            statusText: 'Order for Drop of proceedings',
            fileName: 'SR_DrpProcd_ZD0904240551123.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
          },
        ],
      },
      {
        caseId: 'AD0901240011223',
        referenceNo: 'ZD0901240011223',
        sourceSectionKind: 'Notice',
        formType: 'ASMT-12',
        section: '61',
        taxPeriod: '2019-20',
        statusText: 'Order of acceptance of Reply (ASMT-12) issued',
        orderDate: '2024-02-15',
        orders: [
          {
            oioRefNo: 'ZD0902240099111',
            orderDate: '2024-02-15',
            statusText: 'Drop of proceedings',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
          },
        ],
      },
      {
        caseId: 'AA0908220001112',
        referenceNo: 'ZA0908220001112',
        type: 'Registration',
        formType: 'REG-06',
        description: 'Order for Registration / Approval of Amendment of Core Fields',
        statusText: 'Registration Approved',
        orderDate: '2024-01-10',
      },
    ],
  },
});

const aplAdmitted47 = regAndDropAndAppealSync.recordsToSave.find((x) => x.record?.referenceNo === 'AP0904250099123')?.record;
assert.equal(aplAdmitted47?.category, 'Appeal');
assert.equal(aplAdmitted47?.status, 'Filed', 'Appeal Admitted from GST portal must save as Appeal Filed (not Appeal Pending)');

const correctedDrop47 = regAndDropAndAppealSync.recordsToSave.find((x) => x.record?.id === 'existing_wrong_demand_to_drop')?.record;
assert.equal(correctedDrop47?.status, 'Drop', 'Wrongly-saved Demand record receiving a Drop order must update to Drop even <= cutoff date');

const unsavedDrop47 = regAndDropAndAppealSync.recordsToSave.find((x) => x.record?.referenceNo === 'ZD0901240011223')?.record;
assert.equal(unsavedDrop47?.status, 'Drop', 'Unsaved Drop Order must NOT be skipped by <= lastNoticeSyncDate cutoff');

assert.ok(
  regAndDropAndAppealSync.skippedItems.some((s) => s.referenceNo === 'ZA0908220001112'),
  'Registration / Amendment order (REG-06) must be skipped'
);
const bgSrc47 = fs.readFileSync(path.join(rootDir, 'chrome-extension/background.js'), 'utf8');
const syncModalSrc47 = fs.readFileSync(path.join(rootDir, 'components/GSTNoticeSyncModal.tsx'), 'utf8');
assert.ok(bgSrc47.includes('isRegistrationOrderRow'), 'Extension must skip Registration / Amendment Orders');
assert.ok(
  syncModalSrc47.includes('createAppealOnDemand: Boolean(alreadyHasAppeal && false)'),
  'Demand Orders must default createAppealOnDemand to false instead of auto-creating Appeal Pending'
);

// 48. Sec 73 must NEVER turn into Sec 74 from digits like ZD0909231274728 or 73/74 boilerplate; no My Applications hijack; skippedItems breakdown
const parsedSec73With74Digits = parseLitigationDocumentText(
  'FORM GST DRC-07\nOrder Reference No: ZD0909231274728\nProceedings u/s 73 / 74 for Tax Period: 2017-18\nSummary of the Order'
);
assert.equal(parsedSec73With74Digits.section, '73', 'Sec 73/74 boilerplate without fraud or 74 digits in ZD ref must stay Section 73');

const sec73Vs74Sync = await reconcilePortalNoticeCases({
  client: { id: 'c_73v74', name: 'Ashish General Sales', gstin: '09ASHISH1234F1Z2' },
  existingRecords: [],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Notice' },
  extracted: {
    gstin: '09ASHISH1234F1Z2',
    skippedItems: [{ referenceNo: 'ZA0908220001112', date: '2024-01-10', reason: 'Excluded: Registration / Amendment Order' }],
    cases: [
      {
        caseId: 'AD090923015524F',
        referenceNo: 'ZD0909231274728',
        section: '74',
        formType: 'DRC-07',
        taxPeriod: '2017-18',
        statusText: 'Order for Drop of proceedings',
        orderDate: '2024-04-29',
        orders: [
          {
            oioRefNo: 'ZD0904240551123',
            orderDate: '2024-04-29',
            statusText: 'Order for Drop of proceedings u/s 73',
            textContent: 'Order Reference ZD0909231274728 passed under section 73 dropping proceedings',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
          },
        ],
      },
    ],
  },
});
const savedSec73Fix48 = sec73Vs74Sync.recordsToSave.find((x) => x.record?.referenceNo === 'ZD0909231274728')?.record;
assert.equal(savedSec73Fix48?.section, '73', 'PDF explicitly citing section 73 must override false rawCase.section=74');
assert.ok(
  sec73Vs74Sync.skippedItems.some((s) => s.referenceNo === 'ZA0908220001112'),
  'Backend must preserve portal skippedItems reasons cleanly'
);
const bgSrc48 = fs.readFileSync(path.join(rootDir, 'chrome-extension/background.js'), 'utf8');
const syncModalSrc48 = fs.readFileSync(path.join(rootDir, 'components/GSTNoticeSyncModal.tsx'), 'utf8');
assert.ok(
  bgSrc48.includes('explicitSec73InRow') &&
    bgSrc48.includes('redirectedToMyApps') &&
    bgSrc48.includes('portalSkippedItems') &&
    !bgSrc48.includes('(/74/i.test(fullRowText)'),
  'Extension must avoid false Sec 74 from digits, guard My Applications jumps, and emit skippedItems details'
);
assert.ok(syncModalSrc48.includes('Skipped Items Breakdown'), 'Sync modal must expose Skipped Items Breakdown UI');

// 49. Appeal Admitted step-by-step flow (APPLICATIONS OIO for Tax Period -> ORDERS or latest NOTICES Hearing, zero MyApps) & View Notice header overlap fixes
const appealAdmittedHearingFlow = await reconcilePortalNoticeCases({
  client: { id: 'c_app49', name: 'Jai Ambey Enterprises', gstin: '09JAIAMB1234F1Z9' },
  existingRecords: [],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Appeal' },
  extracted: {
    gstin: '09JAIAMB1234F1Z9',
    cases: [
      {
        caseId: 'AD090525009911A',
        referenceNo: 'AA090525009911A',
        sourceSectionKind: 'Appeal',
        section: '107',
        statusText: 'Appeal Admitted',
        preferSingleStagePdf: true,
        appeals: [
          {
            arn: 'AA090525009911A',
            filedDate: '2025-05-12',
            textContent: 'FORM GST APL-01 | ARN: AA090525009911A | Date of Filing: 12/05/2025',
            fileName: 'APL01_AA090525009911A.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
          },
          {
            filedDate: '2025-05-12',
            textContent: 'Order-in-Original Reference No: ZD0902250077123 dated 14/02/2025 u/s 73 for Financial Year 2017-18',
            fileName: 'OIO_ZD0902250077123.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKT0lP',
          },
        ],
        notices: [
          {
            referenceNo: 'ZD0908250011220',
            issuedDate: '2025-08-01',
            hearingDate: '2025-08-20',
            description: 'First Personal Hearing Notice | Hearing Date: 20/08/2025',
          },
          {
            referenceNo: 'ZD0910250033440',
            issuedDate: '2025-10-05',
            hearingDate: '2025-10-28',
            description: 'Last Personal Hearing Notice | Hearing Date: 28/10/2025',
            fileName: 'PH_2025_10_28.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKUEg=',
          },
        ],
        orders: [],
        portalDocuments: [
          { tab: 'Appeal', title: 'Attached 73/74 OIO', refNo: 'ZD0902250077123', date: '2025-02-14', fileName: 'OIO_ZD0902250077123.pdf', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKT0lP' },
          { tab: 'Notice', title: 'Latest Personal Hearing', refNo: 'ZD0910250033440', date: '2025-10-28', fileName: 'PH_2025_10_28.pdf', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKUEg=' },
        ],
      },
      {
        caseId: 'AD090624005566B',
        referenceNo: 'AA090624005566B',
        sourceSectionKind: 'Appeal',
        section: '73',
        statusText: 'Appeal Order Passed - Appeal Allowed',
        preferSingleStagePdf: true,
        appeals: [
          {
            arn: 'AA090624005566B',
            filedDate: '2024-06-15',
            textContent: 'Impugned Order No: ZD0903240044110 u/s 73 for Tax Period: 2018-19',
            fileName: 'OIO_ZD0903240044110.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKT0lPMg==',
          },
        ],
        orders: [
          {
            oioRefNo: 'ZD0911250088991',
            orderDate: '2025-11-20',
            statusText: 'Appeal Allowed',
            textContent: 'FORM GST APL-04 | Date of Order: 20/11/2025 | Appeal Allowed',
            fileName: 'APL04_ZD0911250088991.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKQVBMMDQ=',
          },
        ],
        portalDocuments: [
          { tab: 'Order', title: 'Appellate Order APL-04', refNo: 'ZD0911250088991', date: '2025-11-20', fileName: 'APL04_ZD0911250088991.pdf', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKQVBMMDQ=' },
        ],
      },
    ],
  },
});
const openAppealRec49 = appealAdmittedHearingFlow.recordsToSave.find((x) => x.record?.referenceNo === 'AA090525009911A')?.record;
assert.equal(openAppealRec49?.category, 'Appeal');
assert.equal(openAppealRec49?.section, '107', 'Appeal section must stay 107 even when attached OIO mentions u/s 73');
assert.equal(openAppealRec49?.taxPeriod, '2017-18', 'Pending Appeal Admitted must extract Tax Period from attached APPLICATIONS OIO');
assert.equal(openAppealRec49?.oioRefNo, 'ZD0902250077123', 'Pending Appeal Admitted must extract OIO ref across APPLICATIONS attachments');
assert.equal(openAppealRec49?.hearingDate, '2025-10-28', 'Pending Appeal Admitted must record latest Personal Hearing Date');
assert.equal(openAppealRec49?.activeDocName, 'PH_2025_10_28.pdf', 'Pending Appeal Admitted must keep latest Hearing notice active');
assert.ok(
  (openAppealRec49?.portalDocuments || []).some((d) => d.tab === 'Appeal' && d.dataUrl),
  'Pending Appeal Admitted must keep attached APPLICATIONS OIO PDF accessible in portalDocuments'
);

const orderPassedAppealRec49 = appealAdmittedHearingFlow.recordsToSave.find((x) => x.record?.referenceNo === 'AA090624005566B')?.record;
assert.equal(orderPassedAppealRec49?.category, 'Appeal');
assert.equal(orderPassedAppealRec49?.section, '107', 'Order-passed Appeal section must normalize to 107');
assert.equal(orderPassedAppealRec49?.taxPeriod, '2018-19', 'Order-passed Appeal must extract Tax Period from APPLICATIONS OIO');
assert.equal(orderPassedAppealRec49?.orderDate, '2025-11-20', 'Order-passed Appeal must capture APL-04 Order Date');
assert.equal(orderPassedAppealRec49?.status, 'Drop');
assert.equal(orderPassedAppealRec49?.activeDocType, 'Order');

const bgSrc49 = fs.readFileSync(path.join(rootDir, 'chrome-extension/background.js'), 'utf8');
assert.ok(
  bgSrc49.includes('appealOrderPassedInHeader') &&
    bgSrc49.includes('appealOrderClearlyPending') &&
    bgSrc49.includes('skipAppealApplicationPdf') &&
    bgSrc49.includes('isMyAppTrigger') &&
    bgSrc49.includes('pickLatestItemMeta') &&
    bgSrc49.includes('coveredAppealCaseIds'),
  'Extension must enforce exact Appeal Admitted workflow (APPLICATIONS OIO -> ORDERS or NOTICES Hearing, never MyApps)'
);

const detailModalSrc49 = fs.readFileSync(path.join(rootDir, 'components/LitigationDetailModal.tsx'), 'utf8');
const docModalSrc49 = fs.readFileSync(path.join(rootDir, 'components/LitigationDocumentModal.tsx'), 'utf8');
assert.ok(detailModalSrc49.includes('flex-wrap sm:flex-nowrap'), 'LitigationDetailModal header must wrap cleanly without overlap');
assert.ok(docModalSrc49.includes('inline-flex max-w-full min-w-0'), 'LitigationPortalStatusBadge must constrain width without overflowing header');
for (const noticePageFile of ['NoticePending.tsx', 'NoticeFiled.tsx', 'NoticeDrop.tsx', 'NoticeDemand.tsx']) {
  const npSrc = fs.readFileSync(path.join(rootDir, 'pages/LitigationSuite/GSTNotices', noticePageFile), 'utf8');
  assert.ok(
    npSrc.includes('sticky top-0 right-0 z-40') && npSrc.includes('w-[186px] min-w-[186px] whitespace-nowrap'),
    `${noticePageFile} sticky Actions th must align width (186px) and z-40 with td cells`
  );
}

// 50. Unsaved Sec 73 Demand Order & Appeal Order must NEVER be skipped <= cutoff; Appeal checks ORDERS before NOTICES & never reopens redundant Hearing rows
const demandAndAppealCutoffSync = await reconcilePortalNoticeCases({
  client: {
    id: 'c_sec73_cutoff',
    name: 'Shree Ganesh Enterprises',
    gstin: '09SHREE1234F1Z7',
    gstProfile: {
      gstin: '09SHREE1234F1Z7',
      lastNoticeSyncDate: '2026-01-01',
      lastAppealSyncDate: '2026-01-01',
    },
  },
  existingRecords: [],
  fallbackInput: { forceFullResync: false, scopeCategory: 'Notice', lastNoticeSyncDate: '2026-01-01', lastAppealSyncDate: '2026-01-01' },
  extracted: {
    gstin: '09SHREE1234F1Z7',
    cases: [
      {
        caseId: 'AD090124001122X',
        referenceNo: 'ZD090124001122X',
        type: 'Determination Of Tax',
        description: 'Order Creating Demand DRC-07',
        section: '73',
        formType: 'DRC-07',
        taxPeriod: '2018-19',
        issuedDate: '2024-01-10',
        orderDate: '2024-04-25',
        statusText: 'Demand Order Created',
        orders: [
          {
            oioRefNo: 'ZD090424009912X',
            orderDate: '2024-04-25',
            totalDemandAmount: 95000,
            statusText: 'Order for Creation of Demand u/s 73',
            textContent: 'FORM GST DRC-07 | Demand Created Rs. 95000 u/s 73 for Tax Period 2018-19',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK',
          },
        ],
      },
      {
        caseId: 'AD090624003344Y',
        referenceNo: 'AA090624003344Y',
        sourceSectionKind: 'Appeal',
        section: '107',
        taxPeriod: '2019-20',
        statusText: 'Order Passed - Appeal Rejected',
        orderDate: '2024-09-18',
        orders: [
          {
            oioRefNo: 'ZD090924005566Y',
            orderDate: '2024-09-18',
            statusText: 'Appeal Rejected - Demand Confirmed',
            textContent: 'FORM GST APL-04 | Appeal Rejected | Demand Confirmed',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKQVBMMDQ=',
          },
        ],
      },
    ],
  },
});
const savedSec73Demand50 = demandAndAppealCutoffSync.recordsToSave.find((x) => x.record?.referenceNo === 'ZD090124001122X')?.record;
const savedAppealDemand50 = demandAndAppealCutoffSync.recordsToSave.find((x) => x.record?.referenceNo === 'AA090624003344Y')?.record;
assert.equal(savedSec73Demand50?.status, 'Demand', 'Unsaved Sec 73 Demand Order <= cutoff must be SAVED, never skipped');
assert.equal(savedSec73Demand50?.section, '73');
assert.equal(savedSec73Demand50?.orderDate, '2024-04-25');
assert.equal(savedAppealDemand50?.status, 'Demand', 'Unsaved Appeal Order (Rejected/Demand) <= cutoff must be SAVED, never skipped');
assert.equal(savedAppealDemand50?.orderDate, '2024-09-18');
assert.equal(savedAppealDemand50?.category, 'Appeal');

const bgSrc50 = fs.readFileSync(path.join(rootDir, 'chrome-extension/background.js'), 'utf8');
assert.ok(
  bgSrc50.includes('hasPrimaryAppealInList') &&
    bgSrc50.includes('isAppealHearingOnlyRow') &&
    bgSrc50.includes('coveredAppealChildRefs') &&
    bgSrc50.includes('if (isStrictTok(refClean) && kids.some(isStrictTok)) return false;') &&
    bgSrc50.includes("if (tb.kind !== 'Appeal' && tb.kind !== 'Order' && buckets.Order.some(isFinalAppealOrderItem))"),
  'Extension must prevent same-date strict-ID collapse, check ORDERS before NOTICES in Appeal, and drop redundant standalone Hearing rows'
);

// 51. User Sync Scope selector (Notices Only / Appeals Only / Both) & post-cutoff new row auto-match + attach to existing Notice/Appeal
const existingSavedNotice51 = {
  id: 'rec-existing-notice-51',
  clientId: 'c_scope51',
  clientName: 'Saraswati Traders',
  category: 'Notice',
  status: 'Filed',
  section: '73',
  formType: 'DRC-01',
  referenceNo: 'ZD0904250088111',
  caseId: 'AD0904250088111',
  taxPeriod: '2021-22',
  issuedDate: '2025-04-10',
  portalDocuments: [{ tab: 'Notice', title: 'SCN', refNo: 'ZD0904250088111', date: '2025-04-10', fileName: 'SCN.pdf' }],
};
const existingSavedAppeal51 = {
  id: 'rec-existing-appeal-51',
  clientId: 'c_scope51',
  clientName: 'Saraswati Traders',
  category: 'Appeal',
  status: 'Filed',
  section: '107',
  formType: 'APL-01',
  referenceNo: 'AA0905250099222',
  arn: 'AA0905250099222',
  taxPeriod: '2019-20',
  issuedDate: '2025-05-12',
  filedDate: '2025-05-12',
  portalDocuments: [],
};

const postCutoffAutoAttachSync = await reconcilePortalNoticeCases({
  client: {
    id: 'c_scope51',
    name: 'Saraswati Traders',
    gstin: '09SARAS1234F1Z3',
    gstProfile: {
      gstin: '09SARAS1234F1Z3',
      lastNoticeSyncDate: '2026-06-01',
      lastAppealSyncDate: '2026-06-01',
    },
  },
  existingRecords: [existingSavedNotice51, existingSavedAppeal51],
  fallbackInput: { forceFullResync: false, scopeCategory: 'Both', lastNoticeSyncDate: '2026-06-01', lastAppealSyncDate: '2026-06-01' },
  extracted: {
    gstin: '09SARAS1234F1Z3',
    cases: [
      {
        referenceNo: 'ZD0912260044555',
        type: 'Appeal Hearing',
        description: 'Notice for Personal Hearing in Appeal AA0905250099222',
        section: '107',
        taxPeriod: '2019-20',
        issuedDate: '2026-12-05',
        hearingDate: '2026-12-22',
        isAppealHearingNotice: true,
        referencedNoticeRefs: ['AA0905250099222'],
        notices: [
          {
            referenceNo: 'ZD0912260044555',
            issuedDate: '2026-12-05',
            hearingDate: '2026-12-22',
            description: 'Personal Hearing for Appeal AA0905250099222',
            fileName: 'PH_Dec_2026.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKUEg=',
          },
        ],
        portalDocuments: [
          { tab: 'Hearing', title: 'Personal Hearing', refNo: 'ZD0912260044555', date: '2026-12-22', fileName: 'PH_Dec_2026.pdf', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKUEg=' },
        ],
      },
      {
        referenceNo: 'ZD0912260077888',
        caseId: 'AD0904250088111',
        type: 'Determination Of Tax',
        description: 'Reminder / Personal Hearing Notice against DRC-01',
        section: '73',
        taxPeriod: '2021-22',
        issuedDate: '2026-12-08',
        hearingDate: '2026-12-28',
        notices: [
          {
            referenceNo: 'ZD0912260077888',
            issuedDate: '2026-12-08',
            hearingDate: '2026-12-28',
            description: 'Personal Hearing Notice',
            fileName: 'Notice_PH_2026.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKTk9U',
          },
        ],
        portalDocuments: [
          { tab: 'Notice', title: 'Follow-up Hearing', refNo: 'ZD0912260077888', date: '2026-12-28', fileName: 'Notice_PH_2026.pdf', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKTk9U' },
        ],
      },
    ],
  },
});

assert.equal(postCutoffAutoAttachSync.recordsToSave.length, 2, 'Post-cutoff updates must attach onto existing Appeal and Notice with zero duplicate records created');
const attachedAppeal51 = postCutoffAutoAttachSync.recordsToSave.find((x) => x.record?.id === 'rec-existing-appeal-51');
assert.equal(attachedAppeal51?.action, 'update', 'Post-cutoff Appeal Hearing must update existing saved Appeal in DB');
assert.equal(attachedAppeal51?.record?.hearingDate, '2026-12-22');
assert.ok((attachedAppeal51?.record?.portalDocuments || []).some((d) => d.fileName === 'PH_Dec_2026.pdf'));

const attachedNotice51 = postCutoffAutoAttachSync.recordsToSave.find((x) => x.record?.id === 'rec-existing-notice-51');
assert.equal(attachedNotice51?.action, 'update', 'Post-cutoff Notice Reminder/Hearing must update existing saved Notice in DB');
assert.equal(attachedNotice51?.record?.hearingDate, '2026-12-28');
assert.ok((attachedNotice51?.record?.portalDocuments || []).some((d) => d.fileName === 'Notice_PH_2026.pdf'));

const syncModalSrc51 = fs.readFileSync(path.join(rootDir, 'components/GSTNoticeSyncModal.tsx'), 'utf8');
const bgSrc51 = fs.readFileSync(path.join(rootDir, 'chrome-extension/background.js'), 'utf8');
assert.ok(
  syncModalSrc51.includes('Kya Sync Karna Hai? (Sync Scope)') &&
    syncModalSrc51.includes('Notices Only') &&
    syncModalSrc51.includes('Appeals Only') &&
    syncModalSrc51.includes('Both (Notice + Appeal)'),
  'GSTNoticeSyncModal must provide explicit Sync Scope selector (Notices Only / Appeals Only / Both)'
);
assert.ok(
  bgSrc51.includes('allowNotices') &&
    bgSrc51.includes('allowAppeals') &&
    bgSrc51.includes('scopeAllowsNotices') &&
    bgSrc51.includes('scopeAllowsAppeals') &&
    bgSrc51.includes('postCutoffRows'),
  'Extension must honor Sync Scope and scan all post-cutoff new rows'
);

// 52. Full Chronological History Storage (Sec 61 Notice/Reply -> Sec 73 Notice/Reply/Hearing/Order -> Appeal Date -> Appeal Order Date)
const fullHistorySync52 = await reconcilePortalNoticeCases({
  client: { id: 'c_hist52', name: 'Verma & Sons', gstin: '09VERMA1234F1Z8' },
  existingRecords: [],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Both' },
  extracted: {
    gstin: '09VERMA1234F1Z8',
    cases: [
      {
        referenceNo: 'ZD0904220001001',
        type: 'Scrutiny Of Returns',
        description: 'ASMT-10 u/s 61',
        formType: 'ASMT-10',
        section: '61',
        taxPeriod: '2018-19',
        issuedDate: '2022-04-10',
        dueDate: '2022-05-10',
        replyDate: '2022-05-05',
        replyReferenceNo: 'ASMT11_20220505',
        statusText: 'Recommended for action u/s 73',
        recommendedToSection: '73',
        notices: [{ referenceNo: 'ZD0904220001001', issuedDate: '2022-04-10', dueDate: '2022-05-10' }],
        replies: [{ arn: 'ASMT11_20220505', filedDate: '2022-05-05' }],
      },
      {
        caseId: 'AD0912230002002',
        referenceNo: 'ZD0912230002002',
        type: 'Determination Of Tax',
        description: 'SCN DRC-01 u/s 73',
        formType: 'DRC-01',
        section: '73',
        taxPeriod: '2018-19',
        issuedDate: '2023-12-01',
        dueDate: '2024-01-01',
        replyDate: '2023-12-20',
        replyReferenceNo: 'AA0912230002002',
        hearingDate: '2024-02-15',
        orderDate: '2024-04-20',
        statusText: 'Order for Creation of Demand DRC-07',
        notices: [{ referenceNo: 'ZD0912230002002', issuedDate: '2023-12-01', dueDate: '2024-01-01' }],
        replies: [{ arn: 'AA0912230002002', filedDate: '2023-12-20' }],
        hearings: [{ hearingDate: '2024-02-15', remarks: 'Hearing Date: 15/02/2024' }],
        orders: [{ oioRefNo: 'ZD0904240002999', orderDate: '2024-04-20', totalDemandAmount: 185000, statusText: 'Demand Created', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
      },
      {
        caseId: 'AD0907240003003',
        referenceNo: 'AA0907240003003',
        sourceSectionKind: 'Appeal',
        section: '107',
        taxPeriod: '2018-19',
        oioRefNo: 'ZD0904240002999',
        statusText: 'Order Passed - Appeal Allowed',
        appeals: [{ arn: 'AA0907240003003', filedDate: '2024-07-10', textContent: 'Impugned Order No: ZD0904240002999 | Date of Filing: 10/07/2024' }],
        orders: [{ oioRefNo: 'ZD0903250003999', orderDate: '2025-03-15', statusText: 'Appeal Allowed', textContent: 'FORM GST APL-04 | Appeal Allowed', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
      },
    ],
  },
});

const histNotice52 = fullHistorySync52.recordsToSave.find((x) => x.record?.category === 'Notice')?.record;
const histAppeal52 = fullHistorySync52.recordsToSave.find((x) => x.record?.category === 'Appeal')?.record;

assert.equal(histNotice52?.priorNoticeDate, '2022-04-10', 'Notice must preserve consolidated Sec 61 Notice Date');
assert.equal(histNotice52?.priorReplyDate, '2022-05-05', 'Notice must preserve consolidated Sec 61 Reply Date');
assert.equal(histNotice52?.issuedDate, '2023-12-01', 'Notice must preserve Sec 73 Notice Date');
assert.equal(histNotice52?.filedDate, '2023-12-20', 'Notice must preserve Sec 73 Reply Date');
assert.equal(histNotice52?.hearingDate, '2024-02-15', 'Notice must preserve Personal Hearing Date');
assert.equal(histNotice52?.orderDate, '2024-04-20', 'Notice must preserve Order Date');
assert.equal(histNotice52?.appealFiledDate, '2024-07-10', 'Parent Notice must record Appeal Filed Date');
assert.equal(histNotice52?.appealOrderDate, '2025-03-15', 'Parent Notice must record Appeal Order Date');
assert.ok(
  String(histNotice52?.caseHistory || '').includes('2022-04-10') &&
    String(histNotice52?.caseHistory || '').includes('2022-05-05') &&
    String(histNotice52?.caseHistory || '').includes('2023-12-01') &&
    String(histNotice52?.caseHistory || '').includes('2023-12-20') &&
    String(histNotice52?.caseHistory || '').includes('2024-02-15') &&
    String(histNotice52?.caseHistory || '').includes('2024-04-20') &&
    String(histNotice52?.caseHistory || '').includes('2024-07-10') &&
    String(histNotice52?.caseHistory || '').includes('2025-03-15'),
  'Notice caseHistory must store complete chronology from Sec 61 through Appeal Order'
);

assert.equal(histAppeal52?.priorNoticeDate, '2022-04-10', 'Appeal must inherit original Sec 61 Notice Date');
assert.equal(histAppeal52?.priorReplyDate, '2022-05-05', 'Appeal must inherit original Sec 61 Reply Date');
assert.equal(histAppeal52?.oioDate, '2024-04-20', 'Appeal must store OIO Date');
assert.equal(histAppeal52?.filedDate, '2024-07-10', 'Appeal must store APL-01 Filing Date');
assert.equal(histAppeal52?.orderDate, '2025-03-15', 'Appeal must store APL-04 Appeal Order Date');
assert.ok(
  String(histAppeal52?.caseHistory || '').includes('2023-12-01') &&
    String(histAppeal52?.caseHistory || '').includes('2023-12-20') &&
    String(histAppeal52?.caseHistory || '').includes('2024-04-20') &&
    String(histAppeal52?.caseHistory || '').includes('2024-07-10') &&
    String(histAppeal52?.caseHistory || '').includes('2025-03-15'),
  'Appeal caseHistory must store complete chronology (Notice, Reply, OIO, Appeal Filed, Appeal Order)'
);

const detailModalSrc52 = fs.readFileSync(path.join(rootDir, 'components/LitigationDetailModal.tsx'), 'utf8');
assert.ok(
  detailModalSrc52.includes('record.priorNoticeDate') &&
    detailModalSrc52.includes('record.priorReplyDate') &&
    detailModalSrc52.includes('record.appealFiledDate') &&
    detailModalSrc52.includes('record.appealOrderDate'),
  'LitigationDetailModal must display all preserved historical dates'
);

// 53. Real GST Appeal Admitted Portal DOM fixes (Order Under Appeal for Tax Period -> ORDERS APL-04 + attached Order PDF, skip Rectification/Upload Offline, bottom-row Hearing on Pending Appeal)
const realAppealScreenshotFlow53 = await reconcilePortalNoticeCases({
  client: { id: 'c_ashish_app53', name: 'M/S ASHISH GENERAL SALES', gstin: '09AEEPA8064L1ZA' },
  existingRecords: [],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Appeal' },
  extracted: {
    gstin: '09AEEPA8064L1ZA',
    cases: [
      {
        caseId: 'AD0905250044844',
        referenceNo: 'ZD090525066611A',
        sourceSectionKind: 'Appeal',
        section: '107',
        statusText: 'Appeal Order Passed',
        preferSingleStagePdf: true,
        appeals: [
          {
            arn: 'AD0905250044844',
            filedDate: '2025-05-02',
            textContent: 'Order Under Appeal - Assessment Demand Order | DRC07_ORDER_ZD090225333235K_20250224043701.pdf | ASHISH GENERAL SALES 20-21 OD-73.pdf',
            fileName: 'DRC07_ORDER_ZD090225333235K_20250224043701.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKT0lPNTM=',
          },
        ],
        orders: [
          {
            oioRefNo: 'ZD090925218919M',
            orderDate: '2025-09-19',
            statusText: 'Appeal Order Passed',
            textContent: 'ZD090925218919M | APPEAL ORDER | 19/09/2025 | SHAMSHER JAMDAGNI | GST APL-04',
            fileName: 'GST APL-04.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKQVBMMDQ=',
          },
          {
            orderDate: '2025-09-19',
            statusText: 'Appeal Order Passed',
            textContent: 'order Ashish Sales | Appeal Allowed for Financial Year 2020-21',
            fileName: 'order Ashish Sales.pdf',
            pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKQVNISVNI',
          },
        ],
        portalDocuments: [
          { tab: 'Appeal', title: 'Order Under Appeal', refNo: 'ZD090225333235K', date: '2025-02-24', fileName: 'DRC07_ORDER_ZD090225333235K_20250224043701.pdf', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKT0lPNTM=' },
          { tab: 'Order', title: 'APPEAL ORDER', refNo: 'ZD090925218919M', date: '2025-09-19', fileName: 'GST APL-04.pdf', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKQVBMMDQ=' },
          { tab: 'Order', title: 'APPEAL ORDER', refNo: 'ZD090925218919M', date: '2025-09-19', fileName: 'order Ashish Sales.pdf', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQKQVNISVNI' },
        ],
      },
    ],
  },
});

const savedAshishAppeal53 = realAppealScreenshotFlow53.recordsToSave.find((x) => x.record?.referenceNo === 'ZD090525066611A')?.record;
assert.equal(savedAshishAppeal53?.category, 'Appeal');
assert.equal(savedAshishAppeal53?.taxPeriod, '2020-21', 'Appeal must extract FY 2020-21 from attached OIO/Order document');
assert.equal(savedAshishAppeal53?.filedDate, '2025-05-02', 'Appeal must store Date Of Application/Case Creation as Appeal Filed Date');
assert.equal(savedAshishAppeal53?.orderDate, '2025-09-19', 'Appeal must store APPEAL ORDER date');
assert.equal(savedAshishAppeal53?.aioRefNo, 'ZD090925218919M', 'Appeal must extract APL-04 order reference across multi-attachment Order row');
assert.equal(savedAshishAppeal53?.status, 'Drop');
assert.ok(
  (savedAshishAppeal53?.portalDocuments || []).some((d) => d.fileName === 'GST APL-04.pdf' && d.dataUrl) &&
    (savedAshishAppeal53?.portalDocuments || []).some((d) => d.fileName === 'order Ashish Sales.pdf' && d.dataUrl) &&
    (savedAshishAppeal53?.portalDocuments || []).some((d) => d.fileName === 'DRC07_ORDER_ZD090225333235K_20250224043701.pdf' && d.dataUrl),
  'Appeal must retain GST APL-04, attached Order PDF (order Ashish Sales), and Order Under Appeal OIO PDF'
);

const bgSrc53 = fs.readFileSync(path.join(rootDir, 'chrome-extension/background.js'), 'utf8');
assert.ok(
  bgSrc53.includes('isFinalAppealOrderItem') &&
    bgSrc53.includes('filedDateFromHeader') &&
    bgSrc53.includes('rowMarker') &&
    bgSrc53.includes('hasOrderUnderAppealRow') &&
    bgSrc53.includes('upload\\s*offline') &&
    bgSrc53.includes('Date\\s+[Oo]f\\s+Application'),
  'Extension must ignore Rectification/Upload Offline tabs, distinguish APL-02 admission from APPEAL ORDER, target Order Under Appeal & rowMarker, and parse Date Of Application + colSpan Hearing tables'
);

assert.ok(
  bgSrc53.indexOf('const ordersOut =') !== -1 &&
    bgSrc53.indexOf('const latestHearingDate =') !== -1 &&
    bgSrc53.indexOf('const ordersOut =') < bgSrc53.indexOf('const latestHearingDate ='),
  'ordersOut must be initialized before latestHearingDate to avoid TDZ ReferenceError during live portal sync'
);

// 54. Appeal Relief (Drop) must automatically shift linked Parent Demand Order -> Notice Drop with Remark "Relief in Appeal"
const noticeDemand54A = {
  id: 'n_dem_54a',
  clientId: 'c_rel_54',
  category: 'Notice',
  status: 'Demand',
  section: '73',
  taxPeriod: '2020-21',
  referenceNo: 'ZD0901250099001',
  oioRefNo: 'ZD0902250099009',
  orderDate: '2025-02-24',
  totalDemandAmount: 250000,
  remarks: 'OIO Demand created u/s 73',
};
const appealRelief54A = {
  id: 'a_drop_54a',
  clientId: 'c_rel_54',
  category: 'Appeal',
  status: 'Drop',
  taxPeriod: '2020-21',
  previousNoticeRef: 'ZD0901250099001',
  oioRefNo: 'ZD0902250099009',
  referenceNo: 'AD0905250099111',
  aioRefNo: 'ZD0909250099222',
  orderDate: '2025-09-19',
};
assert.equal(
  findLinkedParentNoticeForAppeal(appealRelief54A, [noticeDemand54A])?.id,
  'n_dem_54a',
  'Helper must locate linked Parent Demand Notice for Relief Appeal'
);
const reliefPatch54 = buildParentNoticeAppealReliefPatch(noticeDemand54A, appealRelief54A);
assert.equal(reliefPatch54?.status, 'Drop');
assert.equal(reliefPatch54?.isDemandPaid, false);
assert.equal(reliefPatch54?.appealStatus, 'Drop');
assert.ok(
  String(reliefPatch54?.remarks || '').includes('Relief in Appeal') &&
    String(reliefPatch54?.remarks || '').includes('ZD0909250099222') &&
    String(reliefPatch54?.remarks || '').includes('OIO Demand created u/s 73'),
  'Helper patch must prepend Relief in Appeal tag while preserving original remark'
);
assert.equal(
  buildAppealReliefRemark('Relief in Appeal (Appeal ZD0909250099222) | OIO Demand', appealRelief54A),
  'Relief in Appeal (Appeal ZD0909250099222) | OIO Demand',
  'buildAppealReliefRemark must be idempotent'
);
assert.equal(
  buildParentNoticeAppealReliefPatch(noticeDemand54A, { ...appealRelief54A, isDemandPaid: true }),
  null,
  'Paid Appeal demand closure must NOT be treated as Relief in Appeal'
);

// Portal Sync Pass 2 when Parent Demand Notice already exists in DB and only Appeals are synced
const reliefDbSync54 = await reconcilePortalNoticeCases({
  client: { id: 'c_rel_54', name: 'M/S RELIEF TEST TRADERS', gstin: '09RELIEF5401L1Z1' },
  existingRecords: [noticeDemand54A],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Appeal' },
  extracted: {
    gstin: '09RELIEF5401L1Z1',
    cases: [
      {
        caseId: 'AD0905250099111',
        referenceNo: 'AD0905250099111',
        sourceSectionKind: 'Appeal',
        section: '107',
        taxPeriod: '2020-21',
        oioRefNo: 'ZD0902250099009',
        statusText: 'Appeal Order Passed',
        appeals: [{ arn: 'AD0905250099111', filedDate: '2025-05-02', textContent: 'Impugned Order: ZD0902250099009 | Period: 2020-21' }],
        orders: [{ oioRefNo: 'ZD0909250099222', orderDate: '2025-09-19', statusText: 'Appeal Allowed', textContent: 'FORM GST APL-04 | Appeal Allowed with full relief', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
      },
    ],
  },
});
const linkedUpdate54 = reliefDbSync54.linkedParentNoticeUpdates.find((u) => u.record?.id === 'n_dem_54a');
assert.ok(linkedUpdate54, 'Syncing Appeal Relief must emit linkedParentNoticeUpdates entry for DB Demand Notice');
assert.equal(linkedUpdate54?.record.status, 'Drop', 'DB Demand Notice must shift to status Drop');
assert.equal(linkedUpdate54?.record.isDemandPaid, false);
assert.equal(linkedUpdate54?.record.appealStatus, 'Drop');
assert.ok(
  /relief in appeal/i.test(String(linkedUpdate54?.record.remarks || '')),
  'Shifted DB Notice must include Relief in Appeal in remarks'
);

// Portal Sync Pass 2 when Demand Order AND Appeal Relief are synced in the SAME batch
const reliefSameBatch54 = await reconcilePortalNoticeCases({
  client: { id: 'c_rel_54b', name: 'M/S BATCH RELIEF', gstin: '09BATCH5401L1Z2' },
  existingRecords: [],
  fallbackInput: { forceFullResync: true, scopeCategory: 'Both' },
  extracted: {
    gstin: '09BATCH5401L1Z2',
    cases: [
      {
        caseId: 'ZD0901250088001',
        referenceNo: 'ZD0901250088001',
        sourceSectionKind: 'Notice',
        section: '73',
        taxPeriod: '2021-22',
        issuedDate: '2025-01-05',
        orderDate: '2025-03-10',
        oioRefNo: 'ZD0903250088009',
        statusText: 'Order for Creation of Demand DRC-07',
        notices: [{ referenceNo: 'ZD0901250088001', issuedDate: '2025-01-05', dueDate: '2025-02-05' }],
        orders: [{ oioRefNo: 'ZD0903250088009', orderDate: '2025-03-10', totalDemandAmount: 95000, statusText: 'Demand Created', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
      },
      {
        caseId: 'AD0906250088111',
        referenceNo: 'AD0906250088111',
        sourceSectionKind: 'Appeal',
        section: '107',
        taxPeriod: '2021-22',
        oioRefNo: 'ZD0903250088009',
        statusText: 'Appeal Order Passed',
        appeals: [{ arn: 'AD0906250088111', filedDate: '2025-06-01', textContent: 'Impugned Order: ZD0903250088009' }],
        orders: [{ oioRefNo: 'ZD0911250088222', orderDate: '2025-11-20', statusText: 'Appeal Allowed', textContent: 'FORM GST APL-04 | Appeal Allowed', pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQK' }],
      },
    ],
  },
});
const batchNotice54 = reliefSameBatch54.recordsToSave.find((x) => x.record?.category === 'Notice');
assert.equal(batchNotice54?.record.status, 'Drop', 'Same-batch Parent Demand Notice must shift to Drop');
assert.equal(batchNotice54?.suggestedOrderOutcome, 'Drop', 'Review item suggestedOrderOutcome must also reflect Drop');
assert.equal(batchNotice54?.createAppealOnDemand, false, 'Must not queue duplicate Pending Appeal when Appeal Relief exists');
assert.ok(
  /relief in appeal/i.test(String(batchNotice54?.record.remarks || '')),
  'Same-batch shifted Notice must include Relief in Appeal in remarks'
);

// 55. Slow non-hanging Income Tax e-Portal Login + GSTIN Search Auto-Type across Extension & UI
const bgSrc55 = fs.readFileSync(path.join(rootDir, 'chrome-extension/background.js'), 'utf8');
const contentSrc55 = fs.readFileSync(path.join(rootDir, 'chrome-extension/content_clientify.js'), 'utf8');
const extSyncSrc55 = fs.readFileSync(path.join(rootDir, 'services/extensionPasswordSync.ts'), 'utf8');
assert.ok(
  bgSrc55.includes('scheduleDebouncedScan') &&
    bgSrc55.includes('__clyPortalAutoFilling') &&
    bgSrc55.includes('__clyItFillInProgress') &&
    bgSrc55.includes('activeItFillTabKeys') &&
    bgSrc55.includes('waitSpinnersClear') &&
    bgSrc55.includes('typeSlowly') &&
    bgSrc55.includes('waitEnabledContinueBtn') &&
    bgSrc55.includes('__clyItPwdContinueClickedVer') &&
    bgSrc55.includes('logoutItPortalProperly') &&
    bgSrc55.includes('findUncheckedSecureBox'),
  'Income Tax login must pause MutationObserver during autofill, wait for Angular spinners, type slowly char-by-char, toggle Secure Access checkbox wrapper, and prevent duplicate concurrent fills'
);
assert.ok(
  bgSrc55.includes("const GST_SEARCH_TP_URL = 'https://services.gst.gov.in/services/searchtp'") &&
    bgSrc55.includes("message.action === 'OPEN_GST_SEARCH'") &&
    bgSrc55.includes('fillGstSearchTaxpayerCleanly') &&
    bgSrc55.includes("document.getElementById('for_gstin')") &&
    bgSrc55.includes("document.getElementById('fo-captcha')"),
  'Extension background must support OPEN_GST_SEARCH to open searchtp, auto-type GSTIN into #for_gstin, and focus CAPTCHA'
);
assert.ok(
  contentSrc55.includes('CLIENTIFY_EXTENSION_OPEN_GST_SEARCH') &&
    contentSrc55.includes('CLIENTIFY_EXTENSION_GST_SEARCH_ACK') &&
    extSyncSrc55.includes('export function openGstSearchTaxpayerPage'),
  'Content bridge & extensionPasswordSync must expose openGstSearchTaxpayerPage with ACK + fallback'
);
for (const relFile of [
  'components/GSTDetailModal.tsx',
  'components/LitigationDetailModal.tsx',
  'components/GSTReturnFetchModal.tsx',
  'pages/ClientHub/GstMasterPortfolio.tsx',
  'pages/Clientform/GSTClientFormModal.tsx',
  'pages/Miscellaneous/GSTRegistration.tsx',
  'pages/Compliance/AnnualReturns/GSTR4.tsx',
  'pages/Compliance/AnnualReturns/GSTR9_9C.tsx',
  'pages/Compliance/GSTReturn/CompositionFiling.tsx',
  'pages/Compliance/GSTReturn/MonthlyFiling.tsx',
  'pages/Compliance/GSTReturn/QuarterlyFiling.tsx',
  'pages/Compliance/ITAudit/TAXAudit.tsx',
]) {
  const fTxt = fs.readFileSync(path.join(rootDir, relFile), 'utf8');
  assert.ok(
    fTxt.includes('openGstSearchTaxpayerPage') && !fTxt.includes("window.open('https://services.gst.gov.in/services/searchtp'"),
    `${relFile} must route GSTIN Search through shared openGstSearchTaxpayerPage helper`
  );
}

// 56. Add New Income Tax Client Modal must expose direct IT Portal Profile Fetch (Profile Only + Auto-Apply)
const itFormSrc56 = fs.readFileSync(path.join(rootDir, 'pages/Clientform/ITClientFormModal.tsx'), 'utf8');
const itAutoFetchSrc56 = fs.readFileSync(path.join(rootDir, 'components/ITAutoFetchPanel.tsx'), 'utf8');
assert.ok(
  itFormSrc56.includes('Fetch Profile (IT Portal)') &&
    itFormSrc56.includes('Fetch Profile') &&
    itFormSrc56.includes('defaultMode={autoFetchMode}') &&
    itFormSrc56.includes('autoStartProfileFetchKey={profileFetchTriggerKey}'),
  'Add New IT Client modal must render direct Fetch Profile (IT Portal) buttons and wire portal mode into ITAutoFetchPanel'
);
assert.ok(
  itAutoFetchSrc56.includes('Fetch Profile Only (Portal)') &&
    itAutoFetchSrc56.includes("stepMode: isProfileOnly ? 'profile' : 'all'") &&
    itAutoFetchSrc56.includes('autoApplyOnExtResultRef'),
  'ITAutoFetchPanel must support Profile-Only portal fetch and auto-apply extracted profile to form'
);

// 57. IT Portal Profile Extraction: Legal Name (First/Middle/Last), Father's Name (curly/straight), Aadhaar Link Status, Bank Details & Latest ITR Form
const aadhaarYes57 = extractAadhaarLinkStatus('PAN ABCDE1234F | Link Aadhaar Status: Linked | Aadhaar Number: XXXX XXXX 7890');
assert.equal(aadhaarYes57.aadhaarLinked, true);
assert.equal(aadhaarYes57.aadhaarStatus, 'Linked');
assert.equal(aadhaarYes57.aadhaarNumber, 'XXXX XXXX 7890');

const aadhaarNo57 = extractAadhaarLinkStatus('Link Aadhaar Status: Not Linked | Link Aadhaar to keep PAN operative');
assert.equal(aadhaarNo57.aadhaarLinked, false);
assert.equal(aadhaarNo57.aadhaarStatus, 'Not Linked');

const parsedProfileText57 = parseItrDocumentText(
  `Personal Details\nFirst Name\nEdit\nNARENDRA\nMiddle Name\nKUMAR\nLast Name\nSRIVASTAVA\nFather’s Name\nEdit\nMAHENDRA PRASAD SRIVASTAVA\nDate of Birth: 15/08/1982\nLink Aadhaar Status\nLinked\nAadhaar Number: XXXX XXXX 4321\nValidated Bank Accounts\nHDFC BANK LTD\nAccount Number: XXXXXXXX5678\nIFSC Code: HDFC0001234\nNominated for Refund`
);
assert.equal(parsedProfileText57.legalName, 'NARENDRA KUMAR SRIVASTAVA', 'Must join First/Middle/Last Name cleanly even with Edit label noise');
assert.equal(parsedProfileText57.fatherName, 'MAHENDRA PRASAD SRIVASTAVA', 'Must extract Father Name even with curly apostrophe & Edit noise');
assert.equal(parsedProfileText57.aadhaarLinked, true);
assert.equal(parsedProfileText57.aadhaarStatus, 'Linked');
assert.equal(parsedProfileText57.aadhaarNumber, 'XXXX XXXX 4321');
assert.equal(parsedProfileText57.bankDetails?.bankName, 'HDFC BANK LTD', 'Must ignore Validated Bank Accounts header and pick real Bank Name');
assert.equal(parsedProfileText57.bankDetails?.accountNo, 'XXXXXXXX5678', 'Must extract masked Bank Account Number');
assert.equal(parsedProfileText57.bankDetails?.ifsc, 'HDFC0001234', 'Must extract Bank IFSC');

let normRes57 = null;
await normalizeItSyncPayload(
  {
    body: {
      extracted: {
        pan: 'ABCDE1234F',
        profileText: `First Name: RAJESH\nMiddle Name: -\nLast Name: VERMA\nFather’s Name\nSURESH CHANDRA VERMA\nDate of Birth: 10/05/1985\nLink Aadhaar Status: Linked\nAadhaar: XXXX XXXX 9012`,
        bankText: `Added Bank Accounts\nSTATE BANK OF INDIA\nAccount No: XXXXXXX8910\nIFSC: SBIN0004567\nNominated for Refund`,
        filedReturns: [
          { assessmentYear: '2025-26', itrForm: 'ITR-3', acknowledgementNo: '451234567890123', filingDate: '2025-07-28' },
        ],
      },
      fallbackInput: { pan: 'ABCDE1234F' },
    },
  },
  {
    status: () => ({
      json: (d) => {
        normRes57 = d;
        return d;
      },
    }),
  }
);
assert.equal(normRes57?.data?.profile?.legalName, 'RAJESH VERMA', 'Backend normalizer must build clean Legal Name ignoring placeholder hyphen');
assert.equal(normRes57?.data?.profile?.fatherName, 'SURESH CHANDRA VERMA');
assert.equal(normRes57?.data?.profile?.aadhaarLinked, true);
assert.equal(normRes57?.data?.profile?.aadhaarStatus, 'Linked');
assert.equal(normRes57?.data?.profile?.aadhaarNumber, 'XXXX XXXX 9012');
assert.equal(normRes57?.data?.profile?.itrForm, 'ITR-3', 'Profile summary must record latest ITR Form Type from View Filed Returns');
assert.equal(normRes57?.data?.profile?.bankDetails?.bankName, 'STATE BANK OF INDIA');
assert.equal(normRes57?.data?.profile?.bankDetails?.accountNo, 'XXXXXXX8910');
assert.equal(normRes57?.data?.profile?.bankDetails?.ifsc, 'SBIN0004567');

const bgSrc57 = fs.readFileSync(path.join(rootDir, 'chrome-extension/background.js'), 'utf8');
const itDetailSrc57 = fs.readFileSync(path.join(rootDir, 'components/ITDetailModal.tsx'), 'utf8');
const itPortfolioSrc57 = fs.readFileSync(path.join(rootDir, 'pages/ClientHub/ItMasterPortfolio.tsx'), 'utf8');
assert.ok(
  bgSrc57.includes('if (stepsCfg.returns || stepsCfg.profile)') &&
    bgSrc57.includes('if (stepsCfg.returns) {') &&
    bgSrc57.includes('aadhaarStatus') &&
    bgSrc57.includes('bankText'),
  'Extension must run lightweight View Filed Returns summary for ITR Form Type even in Profile-Only mode and capture Aadhaar + Bank'
);
assert.ok(
  itDetailSrc57.includes('Aadhaar-PAN Link') &&
    itDetailSrc57.includes('Primary Refund Bank') &&
    itPortfolioSrc57.includes('ITR Form') &&
    !itPortfolioSrc57.includes('Aadhaar Linked') &&
    !itPortfolioSrc57.includes('🏦 '),
  'ITDetailModal must render Aadhaar link status & Bank summary, while ItMasterPortfolio stays clean without Bank/Aadhaar badges under Name/ITR Form'
);

// 58. Standalone Name label, Aadhaar-vs-Bank guard, Filed ITR JSON Father Name extraction & ITR -> Nature of Income + Employment Sector auto-selection
const parsedStandaloneName58 = parseItrDocumentText(
  `Personal Details\nName\nABHAY KESHARWANI\nPAN\nABCDE1234F\nLink Aadhaar Status\nLinked\nAadhaar\nXXXXXXXX6568\nMy Bank Account`
);
assert.equal(parsedStandaloneName58.legalName, 'ABHAY KESHARWANI', 'Must extract Legal Name after standalone "Name" line');
assert.equal(parsedStandaloneName58.aadhaarLinked, true);
assert.equal(parsedStandaloneName58.aadhaarNumber, 'XXXXXXXX6568');
assert.equal(parsedStandaloneName58.bankDetails, undefined, 'Must NOT confuse My Profile Aadhaar XXXXXXXX6568 with Bank Account');

assert.deepEqual(inferNatureAndEmploymentFromItr('ITR-3', '', 'Individual'), {
  natureOfWork: 'Business/Profession',
  employmentType: 'N/A',
});
assert.deepEqual(inferNatureAndEmploymentFromItr('ITR-4', '', 'Individual'), {
  natureOfWork: 'Business/Profession',
  employmentType: 'N/A',
});
assert.deepEqual(inferNatureAndEmploymentFromItr('ITR-2', '', 'Individual'), {
  natureOfWork: 'Capital Gains',
  employmentType: 'N/A',
});
assert.deepEqual(inferNatureAndEmploymentFromItr('ITR-1', 'Central Govt Pension', 'Individual'), {
  natureOfWork: 'Salaried',
  employmentType: 'Pensioner',
});
assert.deepEqual(inferNatureAndEmploymentFromItr('ITR-1', '', 'Individual'), {
  natureOfWork: 'Salaried',
  employmentType: 'Private',
});

let normRes58 = null;
await normalizeItSyncPayload(
  {
    body: {
      extracted: {
        pan: 'ABCDE1234F',
        profileText: `My Profile\nName\nABHAY KESHARWANI\nLink Aadhaar Status\nLinked\nAadhaar Number\nXXXXXXXX6568`,
        aadhaarStatus: 'Linked',
        aadhaarNumber: 'XXXXXXXX6568',
        bankDetails: { bankName: '', accountNo: 'XXXXXXXX6568', ifsc: '' },
        filedReturns: [{ assessmentYear: '2025-26', itrForm: 'ITR-3' }],
        filedItrJsonText: JSON.stringify({
          ITR: {
            ITR3: {
              PartA_GEN1: {
                PersonalInfo: {
                  AssesseeName: { FirstName: 'ABHAY', SurNameOrOrgName: 'KESHARWANI' },
                  PAN: 'ABCDE1234F',
                  FatherName: 'RAMESH CHANDRA KESHARWANI',
                },
              },
              Refund: {
                BankAccountDtls: {
                  AddtnlBankDetails: [
                    { IFSCCode: 'SBIN0001234', BankName: 'STATE BANK OF INDIA', BankAccountNo: '30123456789' },
                  ],
                },
              },
            },
          },
        }),
      },
      fallbackInput: { pan: 'ABCDE1234F' },
    },
  },
  {
    status: () => ({
      json: (d) => {
        normRes58 = d;
        return d;
      },
    }),
  }
);
assert.equal(normRes58?.data?.profile?.legalName, 'ABHAY KESHARWANI');
assert.equal(normRes58?.data?.profile?.fatherName, 'RAMESH CHANDRA KESHARWANI', 'Must recover Father Name from filed ITR JSON when My Profile lacks it');
assert.equal(normRes58?.data?.profile?.bankDetails?.ifsc, 'SBIN0001234', 'Must drop fake Aadhaar bankDetails and fall back to ITR JSON BankAccountDtls');
assert.equal(normRes58?.data?.profile?.bankDetails?.accountNo, '30123456789');
assert.equal(normRes58?.data?.profile?.natureOfWork, 'Business/Profession');
assert.equal(normRes58?.data?.profile?.employmentType, 'N/A');

const parsedDeclFather58 = parseItrDocumentText(
  `Verification\nI, ABHAY KESHARWANI son/ daughter of RAMESH CHANDRA KESHARWANI solemnly declare that to the best of my knowledge\nFiling Date : Aug 4, 2026`
);
assert.equal(parsedDeclFather58.fatherName, 'RAMESH CHANDRA KESHARWANI', 'Must parse Verification "son/ daughter of ... solemnly declare" Father Name');
assert.equal(parsedDeclFather58.filingDate, '2026-08-04', 'Must parse US/e-Portal month-first date "Aug 4, 2026"');

const itrFormDoc58 = new jsPDF();
itrFormDoc58.text('FORM ITR-3', 10, 15);
itrFormDoc58.text('Name: ABHAY KESHARWANI', 10, 25);
itrFormDoc58.text('PAN: DXHPK1579M', 10, 35);
itrFormDoc58.text('I, ABHAY KESHARWANI son/ daughter of RAMESH CHANDRA KESHARWANI solemnly declare', 10, 45);
const itrFormPdfB6458 = itrFormDoc58.output('datauristring');
let normFormPdf58 = null;
await normalizeItSyncPayload(
  {
    body: {
      extracted: {
        pan: 'DXHPK1579M',
        profileText: `Name\nABHAY KESHARWANI`,
        itrFormPdfBase64: itrFormPdfB6458,
        itrFormPdfFileName: 'ITR3_Form.pdf',
      },
      fallbackInput: { pan: 'DXHPK1579M' },
    },
  },
  {
    status: () => ({
      json: (d) => {
        normFormPdf58 = d;
        return d;
      },
    }),
  }
);
assert.equal(normFormPdf58?.data?.profile?.fatherName, 'RAMESH CHANDRA KESHARWANI', 'Must recover Father Name from Download Form PDF fallback');

const bgSrc58 = fs.readFileSync(path.join(rootDir, 'chrome-extension/background.js'), 'utf8');
const itFormSrc58 = fs.readFileSync(path.join(rootDir, 'pages/Clientform/ITClientFormModal.tsx'), 'utf8');
const itSyncModalSrc58 = fs.readFileSync(path.join(rootDir, 'components/ITPortalSyncModal.tsx'), 'utf8');
const itAutoFetchSrc58 = fs.readFileSync(path.join(rootDir, 'components/ITAutoFetchPanel.tsx'), 'utf8');
assert.ok(
  bgSrc58.includes('captureItJsonDownload') &&
    bgSrc58.includes('isOnBankPageCheck') &&
    bgSrc58.includes('isOnFiledReturnsDom') &&
    bgSrc58.includes('__clyItCapturedProfilePayloads') &&
    bgSrc58.includes('formTargetsByAy') &&
    bgSrc58.includes('itrFormPdfBase64'),
  'Extension must capture Filed ITR JSON, Form PDF fallback, verify strict Bank & View Filed Returns DOM navigation, and capture passive XHR profile payloads'
);
assert.ok(
  itFormSrc58.includes('inferNatureAndEmploymentFromItr') &&
    itFormSrc58.includes('handleItrFormChange') &&
    itSyncModalSrc58.includes('inferNatureAndEmploymentFromItr') &&
    itAutoFetchSrc58.includes('employmentType') &&
    !itFormSrc58.includes('<span>🔍</span>') &&
    !itAutoFetchSrc58.includes('Profile + ITRs') &&
    !itSyncModalSrc58.includes('Single Step (Open Tab)'),
  'Frontend ITClientFormModal, ITPortalSyncModal, and ITAutoFetchPanel must auto-select Nature of Income & Employment Sector from ITR Form without duplicate Fetch buttons'
);

// 59. Action-gated Gmail Notice retention (never auto-remove before action) & daily Return Filed cleanup keeping Paid Challans
const nowMs59 = Date.parse('2026-12-22T02:15:00+05:30');
const cleanedLogs59 = cleanDailyReturnFiledLogs(
  [
    {
      id: 'ret_yesterday',
      mailId: 'm_ret_yest',
      emailType: 'RETURN_FILED',
      gstin: '09LAXMI1234F1Z5',
      returnType: 'GSTR-3B',
      periodLabel: 'November',
      appliedToModule: 'Monthly GSTR-3B -> Filed',
      syncedAt: '2026-12-21T18:30:00+05:30',
    },
    {
      id: 'ret_today',
      mailId: 'm_ret_today',
      emailType: 'RETURN_FILED',
      gstin: '09LAXMI1234F1Z5',
      returnType: 'GSTR-1',
      periodLabel: 'November',
      appliedToModule: 'Monthly GSTR-1 -> Filed',
      syncedAt: '2026-12-22T00:30:00+05:30',
    },
    {
      id: 'chal_old',
      mailId: 'm_chal_old',
      emailType: 'CHALLAN_PAID',
      gstin: '09LAXMI1234F1Z5',
      returnType: 'Challan Paid',
      cpin: '26120900112233',
      periodLabel: 'November',
      appliedToModule: 'Monthly Return -> Challan Paid',
      syncedAt: '2026-12-10T11:00:00+05:30',
    },
  ],
  nowMs59
);
assert.equal(cleanedLogs59.length, 2, 'Daily clean must remove previous-day RETURN_FILED entries once updated');
assert.ok(!cleanedLogs59.some((l) => l.mailId === 'm_ret_yest'), 'Yesterday Return Filed log must be cleaned daily');
assert.ok(cleanedLogs59.some((l) => l.mailId === 'm_ret_today'), 'Same-day Return Filed log must stay visible today');
assert.ok(cleanedLogs59.some((l) => l.mailId === 'm_chal_old'), 'Paid Challan logs MUST be preserved across days');

const retentionStore59 = [
  {
    _id: 'cli_ret_59',
    name: 'client',
    createdBy: 'u_ret_59',
    data: { id: 'cli_ret_59', tradeName: 'SHREE TRADERS', gstProfile: { gstin: '09SHREE1234F1Z5' } },
  },
  {
    _id: 'cfg_59',
    name: 'app_data_clientify_google_vault_settings_v1',
    createdBy: 'u_ret_59',
    data: { autoSyncNewNotices: true },
  },
  {
    _id: 'log_old_59',
    name: 'app_data_clientify_gst_challan_return_mail_log_v1',
    createdBy: 'u_ret_59',
    data: [
      {
        id: 'old_r1',
        mailId: 'm_old_r1',
        emailType: 'RETURN_FILED',
        gstin: '09SHREE1234F1Z5',
        returnType: 'GSTR-1',
        periodLabel: 'October',
        appliedToModule: 'Monthly GSTR-1 -> Filed',
        syncedAt: '2020-01-01T10:00:00.000Z',
      },
      {
        id: 'old_ch1',
        mailId: 'm_old_ch1',
        emailType: 'CHALLAN_PAID',
        gstin: '09SHREE1234F1Z5',
        returnType: 'Challan Paid',
        cpin: '20010100001111',
        periodLabel: 'October',
        appliedToModule: 'Monthly Return -> Challan Paid',
        syncedAt: '2020-01-01T10:00:00.000Z',
      },
    ],
  },
];
const retentionWebhookRes59 = await processWebhookMessagesForTenant({
  itemsColl: makeCollectionMock(retentionStore59),
  litColl: makeCollectionMock([]),
  userMatches: ['u_ret_59'],
  creatorId: 'u_ret_59',
  creatorName: 'tester59',
  messages: [
    {
      id: 'm_new_scn_59',
      subject: 'Show Cause Notice in Form GST DRC-01 issued for FY 2023-24',
      bodyText: 'Dear Taxpayer, GSTIN: 09SHREE1234F1Z5. SCN Ref No: ZD0912269998888 issued under Section 73 for FY 2023-24. Due date: 20/01/2027.',
      internalDate: nowMs59,
    },
  ],
});
assert.equal(retentionWebhookRes59.queuedLitigationMails, 1, 'Fresh NEW_NOTICE must ALWAYS stay queued for user action even if autoSyncNewNotices was stored true');
const queueAfter59 = retentionStore59.find((d) => d.name === `app_data_${CLOUD_MAIL_QUEUE_KEY}`);
assert.equal(queueAfter59?.data?.[0]?.id, 'm_new_scn_59');
const logAfter59 = retentionStore59.find((d) => d.name === 'app_data_clientify_gst_challan_return_mail_log_v1');
assert.ok(!logAfter59?.data?.some((l) => l.mailId === 'm_old_r1'), 'Webhook must daily-clean old Return Filed log');
assert.ok(logAfter59?.data?.some((l) => l.mailId === 'm_old_ch1'), 'Webhook must keep old Paid Challan log untouched');

const syncSvcSrc59 = fs.readFileSync(path.join(rootDir, 'services/gstMailSyncService.ts'), 'utf8');
const gwsSrc59 = fs.readFileSync(path.join(rootDir, 'services/googleWorkspace.ts'), 'utf8');
assert.ok(
  syncSvcSrc59.includes('skipMarkProcessed: true') &&
    syncSvcSrc59.includes('cleanDailyReturnFiledLogs') &&
    syncSvcSrc59.includes('rawNoticeMsgsToPersist') &&
    gwsSrc59.includes('autoHideFiledChallans: false'),
  'gstMailSyncService must never auto-remove Notices before user action, persist unacted Notices, clean daily Return Filed logs, and keep Paid Challans visible'
);

// 60. Paid Challan Removed Immediately When Matching Return Filed Arrives
console.log('Checking paid challan removal upon Return Filed email/status...');
const novPeriodKey60 = '2025-26_November';
const decPeriodKey60 = '2025-26_December';
const todayMs60 = Date.UTC(2025, 11, 20, 6, 0, 0); // 20 Dec 2025 IST morning
const oldDayMs60 = Date.UTC(2025, 11, 10, 6, 0, 0); // 10 Dec 2025 (10 days ago)

const challanMixLogs60 = [
  {
    mailId: 'ch60-c1-nov',
    emailType: 'CHALLAN_PAID',
    clientId: 'c60_1',
    gstin: '09AAAC6001A1Z5',
    targetModule: 'monthly',
    fy: '2025-26',
    periodLabel: 'November',
    periodKey: novPeriodKey60,
    syncedAt: oldDayMs60,
  },
  {
    mailId: 'ret60-c1-gstr1-nov',
    emailType: 'RETURN_FILED',
    returnType: 'GSTR-1',
    clientId: 'c60_1',
    gstin: '09AAAC6001A1Z5',
    targetModule: 'monthly',
    fy: '2025-26',
    periodLabel: 'November',
    periodKey: novPeriodKey60,
    appliedToModule: 'monthly',
    syncedAt: todayMs60,
  },
  {
    mailId: 'ch60-c2-nov',
    emailType: 'CHALLAN_PAID',
    clientId: 'c60_2',
    gstin: '09AAAC6002A1Z5',
    targetModule: 'monthly',
    fy: '2025-26',
    periodLabel: 'November',
    periodKey: novPeriodKey60,
    syncedAt: oldDayMs60,
  },
  {
    mailId: 'ret60-c2-3b-nov',
    emailType: 'RETURN_FILED',
    returnType: 'GSTR-3B',
    clientId: 'c60_2',
    gstin: '09AAAC6002A1Z5',
    targetModule: 'monthly',
    fy: '2025-26',
    periodLabel: 'November',
    periodKey: novPeriodKey60,
    appliedToModule: 'monthly',
    syncedAt: todayMs60,
  },
  {
    mailId: 'ch60-c3-nov',
    emailType: 'CHALLAN_PAID',
    clientId: 'c60_3',
    gstin: '09AAAC6003A1Z5',
    cpin: '25120500003001',
    targetModule: 'monthly',
    fy: '2025-26',
    periodLabel: 'November',
    periodKey: novPeriodKey60,
    syncedAt: oldDayMs60,
  },
  {
    mailId: 'ch60-c3-dec',
    emailType: 'CHALLAN_PAID',
    clientId: 'c60_3',
    gstin: '09AAAC6003A1Z5',
    cpin: '25121000003002',
    targetModule: 'monthly',
    fy: '2025-26',
    periodLabel: 'December',
    periodKey: decPeriodKey60,
    syncedAt: oldDayMs60,
  },
  {
    mailId: 'ch60-c4-qrmp-nov',
    emailType: 'CHALLAN_PAID',
    clientId: 'c60_4',
    gstin: '09AAAC6004A1Z5',
    targetModule: 'quarterly',
    fy: '2025-26',
    periodLabel: 'November',
    periodKey: decPeriodKey60,
    syncedAt: oldDayMs60,
  },
  {
    mailId: 'ch60-c5-cmp08-dec',
    emailType: 'CHALLAN_PAID',
    clientId: 'c60_5',
    gstin: '09AAAC6005A1Z5',
    targetModule: 'composition',
    fy: '2025-26',
    periodLabel: 'December',
    periodKey: decPeriodKey60,
    syncedAt: oldDayMs60,
  },
];

const cleanedMix60 = cleanDailyReturnFiledLogs(challanMixLogs60, todayMs60, {
  monthlyExisting: {
    [novPeriodKey60]: {
      c60_1: { r1: 'Filed', r3b: 'Pending' },
      c60_2: { r3b: 'Filed' },
      c60_3: { r3b: 'Filed' },
    },
    [decPeriodKey60]: {
      c60_3: { r3b: 'Challan Paid' },
    },
  },
  quarterlyExisting: {
    [decPeriodKey60]: {
      c60_4: { r3b: 'Filed' },
    },
  },
  compExisting: {
    [decPeriodKey60]: {
      c60_5: { cmp08: 'Filed' },
    },
  },
});

const ids60 = new Set(cleanedMix60.map((x) => x.mailId));
assert.strictEqual(ids60.has('ch60-c1-nov'), true, 'Unfiled Nov challan with only GSTR-1 filed must remain');
assert.strictEqual(ids60.has('ret60-c1-gstr1-nov'), true, 'Today GSTR-1 RETURN_FILED stays for today');
assert.strictEqual(ids60.has('ch60-c2-nov'), false, 'Nov challan must be removed when GSTR-3B RETURN_FILED arrives');
assert.strictEqual(ids60.has('ret60-c2-3b-nov'), true, 'Today GSTR-3B RETURN_FILED stays for today');
assert.strictEqual(ids60.has('ch60-c3-nov'), false, 'Old Nov challan must be removed when monthlyExisting r3b is Filed');
assert.strictEqual(ids60.has('ch60-c3-dec'), true, 'Pending Dec challan for c3 must NOT be removed by Nov GSTR-3B Filed');
assert.strictEqual(ids60.has('ch60-c4-qrmp-nov'), false, 'QRMP Nov challan must be removed when Q3 Dec GSTR-3B is Filed');
assert.strictEqual(ids60.has('ch60-c5-cmp08-dec'), false, 'CMP-08 challan must be removed when cmp08 is Filed');

const challanWebhookStore60 = new Map();
const challanWebhookItemsColl60 = {
  find(query = {}) {
    if (query?.name === 'client') {
      return {
        async toArray() {
          return [{
            _id: 'c60_e2e',
            name: 'client',
            data: {
              id: 'c60_e2e',
              legalName: 'Challan Removal Traders',
              tradeName: 'Challan Removal Traders',
              regType: 'Regular',
              filingFreq: 'Monthly',
              gstProfile: { gstin: '09AAACH6099A1Z5' },
            },
          }];
        },
      };
    }
    return { async toArray() { return []; } };
  },
  async findOne(query = {}) {
    const keyName = query?.name || query?._id || query?.key;
    if (!keyName || !challanWebhookStore60.has(keyName)) return null;
    return { _id: keyName, name: keyName, data: challanWebhookStore60.get(keyName) };
  },
  async insertOne(doc = {}) {
    const keyName = doc?.name || doc?._id || doc?.key;
    if (keyName) challanWebhookStore60.set(keyName, doc.data);
    return { insertedId: keyName };
  },
  async findOneAndUpdate(filter = {}, update = {}) {
    const keyName = filter?.name || filter?._id || filter?.key;
    const prev = challanWebhookStore60.get(keyName);
    let nextData = prev !== undefined ? prev : update?.$setOnInsert?.data;
    const setObj = update?.$set || {};
    if (Object.prototype.hasOwnProperty.call(setObj, 'data')) {
      nextData = setObj.data;
    } else {
      nextData = nextData && typeof nextData === 'object' ? { ...nextData } : {};
      for (const [pathKey, val] of Object.entries(setObj)) {
        if (!pathKey.startsWith('data.')) continue;
        const parts = pathKey.slice(5).split('.');
        let cur = nextData;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
          cur = cur[parts[i]];
        }
        cur[parts[parts.length - 1]] = val;
      }
    }
    challanWebhookStore60.set(keyName, nextData);
    return { value: { _id: keyName, name: keyName, data: nextData } };
  },
};

await processWebhookMessagesForTenant({
  itemsColl: challanWebhookItemsColl60,
  userMatches: ['t_challan_ret_60'],
  creatorId: 't_challan_ret_60',
  creatorName: 'Test Admin',
  messages: [{
    id: 'msg-ch60-1',
    from: 'noreply@gst.gov.in',
    subject: 'GST PMT-06 Challan Payment Confirmation',
    snippet: 'Challan paid for GSTIN 09AAACH6099A1Z5 for Tax Period November 2025-26 CPIN 25120900012345 Amount Rs. 4500',
    bodyText: 'Dear Taxpayer, PMT-06 Challan paid for GSTIN 09AAACH6099A1Z5 Tax Period November FY 2025-26 CPIN 25120900012345 Amount Rs. 4500',
    internalDate: String(Date.now() - 3 * 86400000),
  }],
});
const logAfterChallan60 = challanWebhookStore60.get('app_data_clientify_gst_challan_return_mail_log_v1') || [];
assert.ok(logAfterChallan60.some((x) => x.mailId === 'msg-ch60-1' && x.emailType === 'CHALLAN_PAID'), 'Step 1: CHALLAN_PAID logged');

await processWebhookMessagesForTenant({
  itemsColl: challanWebhookItemsColl60,
  userMatches: ['t_challan_ret_60'],
  creatorId: 't_challan_ret_60',
  creatorName: 'Test Admin',
  messages: [{
    id: 'msg-ret60-g1',
    from: 'noreply@gst.gov.in',
    subject: 'GSTR-1 Successfully Filed for November 2025-26',
    snippet: 'Your GSTR-1 for GSTIN 09AAACH6099A1Z5 Return Period November 2025-26 has been successfully filed. ARN: AA0912250001234',
    bodyText: 'Your GSTR-1 for GSTIN 09AAACH6099A1Z5 Return Period November 2025-26 has been successfully filed. ARN: AA0912250001234',
    internalDate: String(Date.now() - 2 * 86400000),
  }],
});
const logAfterG1_60 = challanWebhookStore60.get('app_data_clientify_gst_challan_return_mail_log_v1') || [];
assert.ok(logAfterG1_60.some((x) => x.mailId === 'msg-ch60-1' && x.emailType === 'CHALLAN_PAID'), 'Step 2: GSTR-1 filed must keep pending GSTR-3B CHALLAN_PAID');

await processWebhookMessagesForTenant({
  itemsColl: challanWebhookItemsColl60,
  userMatches: ['t_challan_ret_60'],
  creatorId: 't_challan_ret_60',
  creatorName: 'Test Admin',
  messages: [{
    id: 'msg-ret60-3b',
    from: 'noreply@gst.gov.in',
    subject: 'GSTR-3B Successfully Filed for November 2025-26',
    snippet: 'Your GSTR-3B for GSTIN 09AAACH6099A1Z5 Return Period November 2025-26 has been successfully filed. ARN: AA0912250005678',
    bodyText: 'Your GSTR-3B for GSTIN 09AAACH6099A1Z5 Return Period November 2025-26 has been successfully filed. ARN: AA0912250005678',
    internalDate: String(Date.now()),
  }],
});
const logAfter3B_60 = challanWebhookStore60.get('app_data_clientify_gst_challan_return_mail_log_v1') || [];
assert.strictEqual(logAfter3B_60.some((x) => x.mailId === 'msg-ch60-1'), false, 'Step 3: GSTR-3B RETURN_FILED must automatically remove matching CHALLAN_PAID');
assert.ok(logAfter3B_60.some((x) => x.mailId === 'msg-ret60-3b' && x.emailType === 'RETURN_FILED'), 'Step 3: Today GSTR-3B RETURN_FILED remains visible');

// 61. App-Open Incremental Gmail Cursor & Idle-Sleep Watcher
console.log('Checking app-open incremental Gmail cursor & idle watcher cadence...');
const baseCursorMs61 = Date.UTC(2026, 11, 22, 10, 0, 0);
const firstEverFilter61 = buildIncrementalGmailDateFilter({
  lookbackDays: 45,
  lastCheckedAtMs: 0,
  nowMs: baseCursorMs61,
});
assert.strictEqual(firstEverFilter61.mode, 'full', 'First run uses lookback window');
assert.strictEqual(firstEverFilter61.dateExpr, 'newer_than:45d');

const nextDayOpenMs61 = baseCursorMs61 + 14 * 3600 * 1000; // opened 14 hrs later
const incFilter61 = buildIncrementalGmailDateFilter({
  lookbackDays: 45,
  lastCheckedAtMs: baseCursorMs61,
  lastCheckedEmail: 'office@gmail.com',
  activeEmail: 'office@gmail.com',
  nowMs: nextDayOpenMs61,
  overlapSeconds: 120,
});
assert.strictEqual(incFilter61.mode, 'incremental', 'Subsequent run uses incremental cursor');
assert.strictEqual(
  incFilter61.dateExpr,
  `after:${Math.floor((baseCursorMs61 - 120_000) / 1000)}`,
  'Incremental query searches strictly from last checked timestamp minus 120s overlap'
);

const switchedEmailFilter61 = buildIncrementalGmailDateFilter({
  lookbackDays: 30,
  lastCheckedAtMs: baseCursorMs61,
  lastCheckedEmail: 'old@gmail.com',
  activeEmail: 'new@gmail.com',
  nowMs: nextDayOpenMs61,
});
assert.strictEqual(switchedEmailFilter61.mode, 'full', 'Mailbox switch falls back to full lookback');
assert.strictEqual(switchedEmailFilter61.dateExpr, 'newer_than:30d');

const forcedFullFilter61 = buildIncrementalGmailDateFilter({
  lookbackDays: 90,
  lastCheckedAtMs: baseCursorMs61,
  lastCheckedEmail: 'office@gmail.com',
  activeEmail: 'office@gmail.com',
  forceFullLookback: true,
  nowMs: nextDayOpenMs61,
});
assert.strictEqual(forcedFullFilter61.mode, 'full');
assert.strictEqual(forcedFullFilter61.dateExpr, 'newer_than:90d');

// App-Open watcher schedule checks
assert.strictEqual(
  shouldRunAppOpenMailWatch({
    autoWatchEnabled: true,
    isVisible: false,
    isIdle: false,
    sessionCatchupDone: false,
    nowMs: nextDayOpenMs61,
    lastCheckedAtMs: baseCursorMs61,
  }),
  false,
  'Hidden/closed tab must NEVER hit Gmail or server'
);
assert.strictEqual(
  shouldRunAppOpenMailWatch({
    autoWatchEnabled: true,
    isVisible: true,
    isIdle: true,
    sessionCatchupDone: true,
    nowMs: nextDayOpenMs61,
    lastCheckedAtMs: baseCursorMs61,
  }),
  false,
  'Idle session must pause background polling so Render can sleep'
);
assert.strictEqual(
  shouldRunAppOpenMailWatch({
    autoWatchEnabled: true,
    isVisible: true,
    isIdle: false,
    sessionCatchupDone: false,
    nowMs: baseCursorMs61 + 3 * 60 * 1000, // reopened 3 mins later
    lastCheckedAtMs: baseCursorMs61,
  }),
  true,
  'Reopening app after closing immediately catches up from lastCheckedAtMs'
);
assert.strictEqual(
  shouldRunAppOpenMailWatch({
    autoWatchEnabled: true,
    isVisible: true,
    isIdle: false,
    sessionCatchupDone: true,
    nowMs: baseCursorMs61 + 5 * 60 * 1000, // only 5 mins elapsed while open
    lastCheckedAtMs: baseCursorMs61,
  }),
  false,
  'Open session must wait full 10 minutes between active polls'
);
assert.strictEqual(
  shouldRunAppOpenMailWatch({
    autoWatchEnabled: true,
    isVisible: true,
    isIdle: false,
    sessionCatchupDone: true,
    nowMs: baseCursorMs61 + 10 * 60 * 1000,
    lastCheckedAtMs: baseCursorMs61,
  }),
  true,
  'Open visible session polls every 10 minutes'
);

const generatedScript61 = buildGoogleAppsScriptSource({
  webhookUrl: 'https://example.onrender.com/api/gst/mail-webhook',
  webhookToken: 'tok_61_abcdef',
});
assert.ok(generatedScript61.includes('function disable24x7Triggers()'), 'Generated script exposes disable24x7Triggers helper');

// 62. GSTR-9C N/A Persistence, FY Turnover Eligibility/Parsing, Profile Body Identity & App Sync Guards
console.log('Checking GSTR-9C persistence, FY turnover fetch/eligibility & audit fixes...');
assert.strictEqual(resolveFyTurnoverEligibility('2023-07-15', '', '2022-23'), false, 'Pre-registration FY must NOT fetch turnover');
assert.strictEqual(resolveFyTurnoverEligibility('2023-07-15', '', '2023-24'), true, 'Registration year FY must be eligible');
assert.strictEqual(resolveFyTurnoverEligibility('2023-07-15', '2024-02-01', '2024-25'), false, 'Cancelled before FY must NOT fetch turnover');
assert.strictEqual(formatInrTurnoverCompact(18500000), '₹1.85 Cr');
assert.strictEqual(formatInrTurnoverCompact(4250000), '₹42.50 L');

const parsedTv62 = parseGstTurnoverFromPortalText(
  [
    'Annual Aggregate Turnover for FY 2022-23: Rs. 80,00,000',
    'Annual Aggregate Turnover for FY 2023-24: Rs. 1,85,00,000',
    'Annual Aggregate Turnover for FY 2024-25: Rs. 6.40 Cr',
  ].join('\n'),
  { regDate: '2023-07-15', targetFy: '2024-25' }
);
assert.strictEqual(Boolean(parsedTv62.fyTurnovers['2022-23']), false, 'Pre-registration FY 2022-23 turnover excluded cleanly');
assert.strictEqual(parsedTv62.fyTurnovers['2023-24']?.amount, 18500000);
assert.strictEqual(parsedTv62.fyTurnovers['2023-24']?.exceeds5Cr, false);
assert.strictEqual(parsedTv62.fyTurnovers['2024-25']?.amount, 64000000);
assert.strictEqual(parsedTv62.fyTurnovers['2024-25']?.exceeds5Cr, true);

const normTv62 = normalizeGstLoginExtraction(
  {
    gstin: '09AAACH6099A1Z5',
    viewUser: {
      gstin: '09AAACH6099A1Z5',
      lgnm: 'Turnover Test Proprietor',
      tradeNam: 'Turnover Test Traders',
      rgdt: '15/07/2023',
      ctb: 'Proprietorship',
    },
    aatoText: 'Annual Aggregate Turnover for FY 2022-23: Rs. 50,00,000\nAnnual Aggregate Turnover for FY 2024-25: Rs. 3,20,00,000',
  },
  { targetFy: '2024-25' }
);
assert.strictEqual(Boolean(normTv62.fyTurnovers['2022-23']), false, 'Normalized sync skips pre-registration turnover');
assert.strictEqual(normTv62.fyTurnovers['2024-25']?.amount, 32000000);
assert.strictEqual(normTv62.annualTurnover, 32000000);

const gstr9LogicSrc62 = fs.readFileSync(path.join(rootDir, 'pages/Compliance/AnnualReturns/GSTR9_9Clogic.tsx'), 'utf8');
const gstr9PageSrc62 = fs.readFileSync(path.join(rootDir, 'pages/Compliance/AnnualReturns/GSTR9_9C.tsx'), 'utf8');
const dueDateSrc62 = fs.readFileSync(path.join(rootDir, 'pages/Administration/DueDateSetting.tsx'), 'utf8');
const statDeadlinesSrc62 = fs.readFileSync(path.join(rootDir, 'services/statutoryDeadlines.ts'), 'utf8');
const reminderStoreSrc62 = fs.readFileSync(path.join(rootDir, 'services/reminderStore.ts'), 'utf8');
const useModuleDataSrc62 = fs.readFileSync(path.join(rootDir, 'hooks/useModuleData.ts'), 'utf8');
const appSrc62 = fs.readFileSync(path.join(rootDir, 'App.tsx'), 'utf8');
const apiSrc62 = fs.readFileSync(path.join(rootDir, 'services/api.ts'), 'utf8');
const gstDetailSrc62 = fs.readFileSync(path.join(rootDir, 'components/GSTDetailModal.tsx'), 'utf8');
const itDetailSrc62 = fs.readFileSync(path.join(rootDir, 'components/ITDetailModal.tsx'), 'utf8');

assert.ok(
  gstr9LogicSrc62.includes('persistConfigPatch') &&
  gstr9LogicSrc62.includes('api.patchAppData(STORAGE_KEY_CONFIG') &&
  gstr9LogicSrc62.includes('makeGstr9FyConfigKey') &&
  gstr9LogicSrc62.includes('pendingConfigWritesRef'),
  'GSTR9_9Clogic must persist GSTR-9C N/A applicability to backend DB across new client additions'
);
assert.ok(
  gstr9PageSrc62.includes('startFetchTurnoverForClient') &&
  gstr9PageSrc62.includes('CLIENTIFY_EXTENSION_TURNOVER_RESULT') &&
  gstr9PageSrc62.includes('Fetch T/O'),
  'GSTR9_9C page must expose FY turnover fetch & threshold status controls'
);
assert.ok(
  dueDateSrc62.includes('localStorage.setItem(STORAGE_KEY') &&
  statDeadlinesSrc62.includes('customDatesOverride') &&
  reminderStoreSrc62.includes('loadDismissedReminderKeysFromDb') &&
  useModuleDataSrc62.includes('COMPLIANCE_STORAGE_KEY') &&
  useModuleDataSrc62.includes('refetchOnWindowFocus: false') &&
  appSrc62.includes('refetchOnWindowFocus: false') &&
  apiSrc62.includes('fetchWithColdStartRetry'),
  'Audit fixes must sync DueDates/Reminders with DB, prevent window-focus Render spikes, and retry Render cold starts'
);
assert.ok(
  gstDetailSrc62.includes('Client Profile Identity') &&
  itDetailSrc62.includes('Client Profile Identity'),
  'GSTDetailModal & ITDetailModal must display Client Profile Identity inside the white profile body below the header'
);

// 63. GSTR-9 Auto-Enroll (> 2 Cr), View Profile Period-Targeted Turnover Fetch & Opt-In FY Preceding Mapping
console.log('Checking GSTR-9 > 2 Cr auto-enroll & View Profile FY turnover fetch...');

assert.deepStrictEqual(evaluateFyTurnoverApplicability(15000000), { exceeds2Cr: false, exceeds5Cr: false });
assert.deepStrictEqual(evaluateFyTurnoverApplicability(25000000), { exceeds2Cr: true, exceeds5Cr: false });
assert.deepStrictEqual(evaluateFyTurnoverApplicability(62000000), { exceeds2Cr: true, exceeds5Cr: true });
assert.deepStrictEqual(evaluateFyTurnoverApplicability(undefined, 'Slab: Rs. 2 Cr. to 5 Cr.'), {
  exceeds2Cr: true,
  exceeds5Cr: false,
});
assert.deepStrictEqual(evaluateFyTurnoverApplicability(undefined, 'Slab: Rs. 1.5 Cr. to 5 Cr.'), {
  exceeds5Cr: false,
});
assert.deepStrictEqual(evaluateFyTurnoverApplicability(undefined, 'Slab: Above Rs. 5 Cr.'), {
  exceeds2Cr: true,
  exceeds5Cr: true,
});

const optInPrecedingTv63 = parseGstTurnoverFromPortalText(
  '[OPTIN_FY:2024-25] Aggregate Annual Turnover in preceding financial year is above Rs. 5 Cr',
  {
    regDate: '2020-04-01',
    targetFy: '2023-24',
    aatoRecords: [{ aggreTurnOver: 'Slab: Rs. 0 to 1.5 Cr.', isFallbackProfileSlab: true }],
  }
);
assert.strictEqual(optInPrecedingTv63.fyTurnovers['2023-24']?.exceeds2Cr, true, 'Preceding FY from Opt-In 2024-25 must map to 2023-24');
assert.strictEqual(optInPrecedingTv63.fyTurnovers['2023-24']?.exceeds5Cr, true);
assert.strictEqual(Boolean(optInPrecedingTv63.fyTurnovers['2021-22']), false, 'Profile fallback slab must NOT overwrite historical targetFy');

const historicalFallbackGuard63 = normalizeGstLoginExtraction(
  {
    gstin: '09AAACH6099A1Z5',
    viewUser: {
      gstin: '09AAACH6099A1Z5',
      lgnm: 'Historical Guard User',
      tradeNam: 'Historical Guard Enterprises',
      rgdt: '01/04/2018',
      ctb: 'Proprietorship',
      aggreTurnOver: 'Slab: Above Rs. 5 Cr.',
    },
    aatoText: '',
  },
  { targetFy: '2019-20' }
);
assert.strictEqual(
  Boolean(historicalFallbackGuard63.fyTurnovers['2019-20']),
  false,
  'Current profile slab must NOT contaminate explicitly requested old FY 2019-20'
);

const enrollClientMid63 = {
  id: 'cli_9_auto_mid',
  status: 'Active',
  gstProfile: {
    gstin: '09ABCDE1234F1Z5',
    regDate: '2021-06-01',
    regType: 'Regular',
    filingFreq: 'Monthly',
    fyTurnovers: {
      '2024-25': { fy: '2024-25', amount: 32000000, slab: '₹3.20 Cr', exceeds2Cr: true, exceeds5Cr: false },
      '2023-24': { fy: '2023-24', amount: 15000000, slab: '₹1.50 Cr', exceeds2Cr: false, exceeds5Cr: false },
      '2020-21': { fy: '2020-21', amount: 45000000, slab: '₹4.50 Cr', exceeds2Cr: true, exceeds5Cr: false }, // pre-reg
    },
  },
};

const planMid63 = computeGstr9EnrollmentPlan(enrollClientMid63, {}, {}, { updateAllEligibleConfig: true });
assert.deepStrictEqual(planMid63.autoAddedFys, ['2024-25'], 'Only eligible FY > 2 Cr must auto-add into GSTR-9 watchlist');
assert.deepStrictEqual(planMid63.watchlistPatch['2024-25'], ['cli_9_auto_mid']);
assert.strictEqual(planMid63.watchlistPatch['2023-24'], undefined, '<= 2 Cr FY must NOT auto-add into GSTR-9');
assert.strictEqual(planMid63.watchlistPatch['2020-21'], undefined, 'Pre-reg FY must NOT auto-add into GSTR-9');
assert.strictEqual(
  planMid63.configPatch[makeGstr9FyConfigKey('2024-25', 'cli_9_auto_mid')]?.gstr9cApplicable,
  false,
  '2 Cr - 5 Cr must auto-add GSTR-9 while keeping GSTR-9C as N/A'
);
assert.strictEqual(
  planMid63.configPatch[makeGstr9FyConfigKey('2024-25', 'cli_9_auto_mid')]?.gstr9Applicable,
  true
);
assert.strictEqual(
  planMid63.configPatch[makeGstr9FyConfigKey('2023-24', 'cli_9_auto_mid')]?.gstr9Applicable,
  false
);

const planManualRemoval63 = computeGstr9EnrollmentPlan(
  enrollClientMid63,
  {},
  { [makeGstr9FyConfigKey('2024-25', 'cli_9_auto_mid')]: { gstr9cApplicable: false, excludedFromAutoAdd: true } },
  { respectManualRemoval: true }
);
assert.deepStrictEqual(planManualRemoval63.autoAddedFys, [], 'Manually deleted client must not re-enroll automatically');

const planExplicitOverride63 = computeGstr9EnrollmentPlan(
  enrollClientMid63,
  {},
  { [makeGstr9FyConfigKey('2024-25', 'cli_9_auto_mid')]: { gstr9cApplicable: false, excludedFromAutoAdd: true } },
  { respectManualRemoval: false }
);
assert.deepStrictEqual(planExplicitOverride63.autoAddedFys, ['2024-25'], 'Explicit Fetch Turnover > 2 Cr re-enrolls cleanly');

const compClient63 = {
  id: 'cli_comp_only',
  status: 'Active',
  gstProfile: {
    gstin: '09COMP1234F1Z5',
    regDate: '2021-04-01',
    regType: 'Composition',
    filingFreq: 'Quarterly',
    fyTurnovers: { '2024-25': { fy: '2024-25', amount: 25000000, exceeds2Cr: true } },
  },
};
const planComp63 = computeGstr9EnrollmentPlan(compClient63, {}, {});
assert.deepStrictEqual(planComp63.autoAddedFys, [], 'Composition-only clients file GSTR-4, not GSTR-9');

const eligFys63 = getClientEligibleTurnoverFys(enrollClientMid63, new Date('2026-12-22T00:00:00Z'));
assert.ok(eligFys63.includes('2024-25') && eligFys63.includes('2021-22') && !eligFys63.includes('2020-21'));

const gstFormSrc63 = fs.readFileSync(path.join(rootDir, 'pages/Clientform/GSTClientFormModal.tsx'), 'utf8');
const extBgSrc63 = fs.readFileSync(path.join(rootDir, 'chrome-extension/background.js'), 'utf8');
const gstr9AutoSrc63 = fs.readFileSync(path.join(rootDir, 'services/gstr9AutoEnroll.ts'), 'utf8');

assert.ok(
  gstDetailSrc62.includes('selectedTurnoverFy') &&
  gstDetailSrc62.includes('handleFetchTurnoverForSelectedFy') &&
  gstDetailSrc62.includes('applyPortalTurnoverExtractionToClient'),
  'View Profile (GSTDetailModal) must have FY selector + Fetch Turnover button'
);
assert.ok(
  gstr9PageSrc62.includes('autoEnrollAbove2CrForSelectedYear') &&
  gstr9PageSrc62.includes('applyPortalTurnoverExtractionToClient'),
  'GSTR9_9C page must auto-enroll > 2 Cr clients and use shared applyPortalTurnoverExtractionToClient'
);
assert.ok(
  gstFormSrc63.includes('syncClientTurnoverToGstr9') &&
  gstr9AutoSrc63.includes('syncClientTurnoverToGstr9') &&
  extBgSrc63.includes('runGstTurnoverExtraction') &&
  extBgSrc63.includes('requestedFy'),
  'Client Form & Chrome Extension must support FY-targeted turnover fetch & GSTR-9 > 2 Cr auto-enrollment'
);

console.log('ALL_CLIENTIFY_TESTS_PASSED');
