import express from 'express';
import { authenticate } from '../auth/auth.middleware.js';
import { getGstCaptcha, lookupGstin, lookupGstinReturns } from '../controllers/gst.controller.js';

const router = express.Router();

router.use(authenticate);

router.get('/captcha', getGstCaptcha);
router.post('/lookup', lookupGstin);
router.post('/returns', lookupGstinReturns);

export default router;
