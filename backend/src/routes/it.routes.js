import express from 'express';
import { authenticate } from '../auth/auth.middleware.js';
import { normalizeItSyncPayload, parseItrDocumentPdf } from '../controllers/it.controller.js';

const router = express.Router();

router.use(authenticate);

router.post('/parse-document', parseItrDocumentPdf);
router.post('/normalize-sync', normalizeItSyncPayload);

export default router;
