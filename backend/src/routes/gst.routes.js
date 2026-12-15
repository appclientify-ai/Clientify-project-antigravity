import express from 'express';
import { authenticate } from '../auth/auth.middleware.js';
import {
  getGstCaptcha,
  getGstinFinYears,
  lookupGstin,
  lookupGstinReturns,
  parseReg06Pdf,
  parseLitigationPdf,
} from '../controllers/gst.controller.js';
import {
  startGstLoginSession,
  refreshGstLoginCaptcha,
  submitGstLoginCredentials,
  submitGstLoginOtp,
  getGstLoginSessionStatus,
  closeGstLoginSession,
  normalizeGstSyncPayload,
  downloadGstExtensionBundle,
} from '../controllers/gstLogin.controller.js';
import { normalizeGstNoticesSyncPayload } from '../controllers/gstNoticeSync.controller.js';

const router = express.Router();

// Public download of the MV3 Chrome/Edge Extension zip (static extension assets, zero user/tenant data)
router.get('/extension-bundle.zip', downloadGstExtensionBundle);

router.use(authenticate);

router.get('/captcha', getGstCaptcha);
router.get('/finyears', getGstinFinYears);
router.post('/lookup', lookupGstin);
router.post('/returns', lookupGstinReturns);
router.post('/parse-reg06', parseReg06Pdf);
router.post('/parse-litigation-pdf', parseLitigationPdf);
router.post('/login-session/start', startGstLoginSession);
router.post('/login-session/:sessionId/refresh-captcha', refreshGstLoginCaptcha);
router.post('/login-session/:sessionId/submit', submitGstLoginCredentials);
router.post('/login-session/:sessionId/submit-otp', submitGstLoginOtp);
router.get('/login-session/:sessionId/status', getGstLoginSessionStatus);
router.post('/login-session/:sessionId/close', closeGstLoginSession);
router.post('/normalize-sync', normalizeGstSyncPayload);
router.post('/normalize-notices-sync', normalizeGstNoticesSyncPayload);

export default router;
