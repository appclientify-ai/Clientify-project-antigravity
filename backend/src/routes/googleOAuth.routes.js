import express from 'express';
import { authenticate } from '../auth/auth.middleware.js';
import {
  disconnectGoogleOAuthSlot,
  getGoogleOAuthStatus,
  handleGoogleOAuthCallback,
  refreshGoogleOAuthTokens,
  saveGoogleOAuthClientConfig,
  startGoogleOAuth,
} from '../controllers/googleOAuth.controller.js';

const router = express.Router();

// Public Google OAuth redirect callback (verified via signed short-lived state JWT)
router.get('/callback', handleGoogleOAuthCallback);

router.use(authenticate);

router.get('/status', getGoogleOAuthStatus);
router.post('/client-config', saveGoogleOAuthClientConfig);
router.post('/start', startGoogleOAuth);
router.post('/refresh', refreshGoogleOAuthTokens);
router.post('/disconnect', disconnectGoogleOAuthSlot);

export default router;
