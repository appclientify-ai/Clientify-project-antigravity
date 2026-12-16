import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import { fileURLToPath } from 'url';
import { ObjectId } from 'mongodb';
import { getCollection } from '../db/mongo.js';
import { verifyToken } from '../auth/jwt.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const GOOGLE_OAUTH_TOKENS_KEY = 'clientify_google_oauth_tokens_server_v1';
export const GOOGLE_OAUTH_CLIENT_CONFIG_KEY = 'clientify_google_oauth_client_config_v1';
export const VAULT_SETTINGS_KEY = 'clientify_google_vault_settings_v1';

const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v3/userinfo';
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';

const JWT_SECRET = process.env.JWT_SECRET || 'clientify-secret-key-change-in-production';
const TOKEN_REFRESH_BUFFER_MS = 120_000;

function readFirebaseClientId() {
  try {
    const cfgPath = path.resolve(__dirname, '../../../firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (parsed?.oAuthClientId) return String(parsed.oAuthClientId).trim();
    }
  } catch {
    // Fallback cleanly to env var
  }
  return '';
}

function getGoogleClientId() {
  return (
    String(
      process.env.GOOGLE_OAUTH_CLIENT_ID ||
        process.env.VITE_GOOGLE_CLIENT_ID ||
        readFirebaseClientId() ||
        ''
    ).trim()
  );
}

function getEncryptionKey() {
  const material =
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY ||
    process.env.JWT_SECRET ||
    'clientify-secret-key-change-in-production';
  return crypto.createHash('sha256').update(String(material)).digest();
}

export function encryptSecret(plainText) {
  const value = String(plainText || '');
  if (!value) return '';
  const iv = crypto.randomBytes(12);
  const key = getEncryptionKey();
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(encoded) {
  const raw = String(encoded || '').trim();
  if (!raw || !raw.startsWith('enc:v1:')) return '';
  const parts = raw.split(':');
  if (parts.length !== 5) return '';
  try {
    const iv = Buffer.from(parts[2], 'hex');
    const tag = Buffer.from(parts[3], 'hex');
    const ciphertext = Buffer.from(parts[4], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function buildUserMatches(userId) {
  const matches = [];
  if (!userId) return matches;
  matches.push(userId);
  const str = userId.toString();
  if (!matches.includes(str)) matches.push(str);
  if (ObjectId.isValid(str)) {
    try {
      matches.push(new ObjectId(str));
    } catch {
      // ignore invalid ObjectId cast
    }
  }
  return matches;
}

async function getAppDataDoc(itemsColl, userMatches, key) {
  return itemsColl.findOne({
    name: `app_data_${key}`,
    createdBy: { $in: userMatches },
  });
}

async function saveAppDataVal(itemsColl, userMatches, creatorId, creatorName, key, data) {
  const existing = await getAppDataDoc(itemsColl, userMatches, key);
  const now = new Date();
  if (existing) {
    await itemsColl.findOneAndUpdate(
      { _id: existing._id },
      { $set: { data, updatedAt: now } },
      { returnDocument: 'after' }
    );
  } else {
    await itemsColl.insertOne({
      name: `app_data_${key}`,
      data,
      createdBy: creatorId,
      creatorName: creatorName || 'google-oauth',
      createdAt: now,
      updatedAt: now,
    });
  }
}

function isAllowedOrigin(origin) {
  const s = String(origin || '').trim().replace(/\/$/, '');
  if (!s) return false;
  if (/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(s)) return true;
  if (/^https:\/\/[a-z0-9-]+\.netlify\.app$/i.test(s)) return true;
  if (/^https:\/\/[a-z0-9-]+\.onrender\.com$/i.test(s)) return true;
  const extra = String(process.env.CLIENTIFY_FRONTEND_URL || '').trim().replace(/\/$/, '');
  return Boolean(extra && s === extra);
}

function resolveCallbackUrl(req, frontendOrigin) {
  const explicit = String(process.env.GOOGLE_OAUTH_REDIRECT_URI || '').trim();
  if (explicit) return explicit;

  const forwardedHost = String(req.get?.('x-forwarded-host') || req.headers?.['x-forwarded-host'] || '')
    .split(',')[0]
    .trim();
  const rawHost = forwardedHost || String(req.get?.('host') || req.headers?.host || '').trim();

  // If Vite dev proxy (e.g. :3000 -> :3001) rewrote Host header, align local callback to localhost frontend port
  if (
    /^localhost:3001$/i.test(rawHost) &&
    /^http:\/\/(?:localhost|127\.0\.0\.1):3000$/i.test(String(frontendOrigin || '').trim())
  ) {
    return `${String(frontendOrigin).trim().replace(/\/$/, '')}/api/google-oauth/callback`;
  }

  const cleanHost = rawHost || 'localhost:3000';
  const isLocal = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(cleanHost);
  const forwardedProto = String(req.get?.('x-forwarded-proto') || req.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim();
  const proto = isLocal ? forwardedProto || req.protocol || 'http' : 'https';
  return `${proto}://${cleanHost}/api/google-oauth/callback`;
}

async function resolveClientSecret(itemsColl, userMatches) {
  const envSecret = String(process.env.GOOGLE_OAUTH_CLIENT_SECRET || '').trim();
  if (envSecret) {
    return { secret: envSecret, source: 'env' };
  }
  const cfgDoc = await getAppDataDoc(itemsColl, userMatches, GOOGLE_OAUTH_CLIENT_CONFIG_KEY);
  const decrypted = decryptSecret(cfgDoc?.data?.clientSecretEnc);
  if (decrypted) {
    return { secret: decrypted, source: 'vault' };
  }
  return { secret: '', source: 'none' };
}

function sanitizeSlotStatus(slotData) {
  if (!slotData || typeof slotData !== 'object') {
    return {
      connected: false,
      email: '',
      scopes: [],
      expiresAt: 0,
      hasRefreshToken: false,
      needsReauth: false,
      reauthReason: '',
    };
  }
  const hasRefreshToken = Boolean(slotData.refreshTokenEnc);
  const needsReauth = Boolean(slotData.needsReauth);
  return {
    connected: Boolean(slotData.email && (hasRefreshToken || Number(slotData.expiresAt || 0) > Date.now())),
    email: String(slotData.email || ''),
    scopes: Array.isArray(slotData.scopes) ? slotData.scopes : [],
    expiresAt: Number(slotData.expiresAt || 0),
    hasRefreshToken,
    lastRefreshedAt: slotData.lastRefreshedAt || '',
    needsReauth,
    reauthReason: String(slotData.reauthReason || ''),
  };
}

function renderPopupCallbackHtml({ ok, slot, email = '', accessToken = '', expiresAt = 0, scopes = [], hasRefreshToken = false, error = '', returnOrigin }) {
  const payload = {
    type: 'clientify_google_oauth_result',
    ok: Boolean(ok),
    slot: slot === 'drive' ? 'drive' : 'primary',
    email,
    accessToken,
    expiresAt,
    scopes,
    hasRefreshToken: Boolean(hasRefreshToken),
    error: error ? String(error) : '',
  };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const safeTargetOrigin = JSON.stringify(isAllowedOrigin(returnOrigin) ? returnOrigin : '*');
  const titleText = ok
    ? `Connected ${email || 'Google Account'} (Auto-Refresh Active)`
    : 'Google OAuth Connection Failed';
  const bodyText = ok
    ? `Account "${email}" is linked cleanly with offline auto-refresh. You can close this window if it does not close automatically.`
    : error || 'Authentication did not complete. Please close this window and retry.';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Clientify Google OAuth</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #f8fafc; color: #0f172a; }
    .card { max-width: 420px; background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 24px; box-shadow: 0 10px 25px rgba(15,23,42,0.06); text-align: center; }
    h2 { font-size: 16px; margin: 0 0 8px; }
    p { font-size: 13px; color: #475569; line-height: 1.5; margin: 0 0 16px; }
    button { background: #4f46e5; color: #fff; border: 0; border-radius: 10px; padding: 8px 16px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h2>${titleText.replace(/</g, '&lt;')}</h2>
    <p>${bodyText.replace(/</g, '&lt;')}</p>
    <button onclick="window.close()">Close Window</button>
  </div>
  <script>
    (function () {
      var payload = ${safeJson};
      var targetOrigin = ${safeTargetOrigin};
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(payload, targetOrigin);
        }
      } catch (e) {}
      setTimeout(function () { window.close(); }, ${ok ? 400 : 2500});
    })();
  </script>
</body>
</html>`;
}

export function createGoogleOAuthHandlers({
  getCollectionFn = getCollection,
  fetchFn = globalThis.fetch,
  getClientIdFn = getGoogleClientId,
} = {}) {
  const inflightRefreshes = new Map();

  async function syncVaultEmailMetadata(itemsColl, userMatches, creatorId, creatorName, slot, email) {
    if (!email) return;
    const existingDoc = await getAppDataDoc(itemsColl, userMatches, VAULT_SETTINGS_KEY);
    const cur = existingDoc?.data && typeof existingDoc.data === 'object' ? existingDoc.data : {};
    const next =
      slot === 'drive'
        ? {
            ...cur,
            driveEmail: email,
            driveConnectedEmail: email,
            archiveEmail: email || cur.archiveEmail || '',
          }
        : {
            ...cur,
            connectedEmail: email,
            monitoredEmail: email,
            archiveEmail: cur.archiveEmail || cur.driveEmail || email,
          };
    await saveAppDataVal(itemsColl, userMatches, creatorId, creatorName, VAULT_SETTINGS_KEY, next);
  }

  async function refreshSingleSlot({ itemsColl, userMatches, creatorId, creatorName, slot, force = false }) {
    const tokensDoc = await getAppDataDoc(itemsColl, userMatches, GOOGLE_OAUTH_TOKENS_KEY);
    const store = tokensDoc?.data && typeof tokensDoc.data === 'object' ? { ...tokensDoc.data } : {};
    const slotEntry = store[slot];

    if (!slotEntry || typeof slotEntry !== 'object') {
      return { ok: false, slot, connected: false, hasRefreshToken: false, needsReauth: false };
    }

    const now = Date.now();
    if (
      !force &&
      slotEntry.accessToken &&
      Number(slotEntry.expiresAt || 0) > now + TOKEN_REFRESH_BUFFER_MS &&
      !slotEntry.needsReauth
    ) {
      return {
        ok: true,
        slot,
        connected: true,
        email: String(slotEntry.email || ''),
        accessToken: String(slotEntry.accessToken),
        expiresAt: Number(slotEntry.expiresAt),
        scopes: Array.isArray(slotEntry.scopes) ? slotEntry.scopes : [],
        hasRefreshToken: Boolean(slotEntry.refreshTokenEnc),
        needsReauth: false,
      };
    }

    const refreshToken = decryptSecret(slotEntry.refreshTokenEnc);
    if (!refreshToken) {
      return {
        ok: false,
        slot,
        connected: false,
        email: String(slotEntry.email || ''),
        hasRefreshToken: false,
        needsReauth: Boolean(slotEntry.needsReauth),
        reauthReason: String(slotEntry.reauthReason || 'No offline refresh token saved yet. Click Link Account once.'),
      };
    }

    const lockKey = `${String(creatorId)}:${slot}`;
    if (inflightRefreshes.has(lockKey)) {
      return inflightRefreshes.get(lockKey);
    }

    const task = (async () => {
      const clientId = getClientIdFn();
      const { secret: clientSecret } = await resolveClientSecret(itemsColl, userMatches);
      if (!clientId || !clientSecret) {
        return {
          ok: false,
          slot,
          connected: false,
          email: String(slotEntry.email || ''),
          hasRefreshToken: true,
          needsReauth: false,
          error: 'Google OAuth Client Secret is not configured on backend server.',
        };
      }

      const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      });

      const tokenRes = await fetchFn(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const tokenJson = await tokenRes.json().catch(() => ({}));

      if (!tokenRes.ok || !tokenJson?.access_token) {
        const errCode = String(tokenJson?.error || '');
        const errDesc = String(tokenJson?.error_description || tokenJson?.error || `HTTP ${tokenRes.status}`);
        const isInvalidGrant = errCode === 'invalid_grant' || /expired|revoked/i.test(errDesc);
        if (isInvalidGrant) {
          store[slot] = {
            ...slotEntry,
            accessToken: '',
            expiresAt: 0,
            refreshTokenEnc: '',
            needsReauth: true,
            reauthReason: errDesc || 'Google refresh token expired or was revoked. Please link once again.',
          };
          await saveAppDataVal(itemsColl, userMatches, creatorId, creatorName, GOOGLE_OAUTH_TOKENS_KEY, store);
        }
        return {
          ok: false,
          slot,
          connected: false,
          email: String(slotEntry.email || ''),
          hasRefreshToken: !isInvalidGrant,
          needsReauth: isInvalidGrant,
          reauthReason: errDesc,
          error: errDesc,
        };
      }

      const expiresInSec = Number(tokenJson.expires_in) || 3500;
      const nextExpiresAt = Date.now() + expiresInSec * 1000;
      const nextScopes =
        typeof tokenJson.scope === 'string'
          ? tokenJson.scope.split(/\s+/).filter(Boolean)
          : Array.isArray(slotEntry.scopes)
            ? slotEntry.scopes
            : [];

      const updatedSlot = {
        ...slotEntry,
        accessToken: String(tokenJson.access_token),
        expiresAt: nextExpiresAt,
        scopes: nextScopes,
        ...(tokenJson.refresh_token ? { refreshTokenEnc: encryptSecret(tokenJson.refresh_token) } : {}),
        lastRefreshedAt: new Date().toISOString(),
        needsReauth: false,
        reauthReason: '',
      };
      store[slot] = updatedSlot;
      await saveAppDataVal(itemsColl, userMatches, creatorId, creatorName, GOOGLE_OAUTH_TOKENS_KEY, store);

      return {
        ok: true,
        slot,
        connected: true,
        email: String(updatedSlot.email || ''),
        accessToken: updatedSlot.accessToken,
        expiresAt: updatedSlot.expiresAt,
        scopes: updatedSlot.scopes,
        hasRefreshToken: true,
        needsReauth: false,
      };
    })();

    inflightRefreshes.set(lockKey, task);
    try {
      return await task;
    } finally {
      inflightRefreshes.delete(lockKey);
    }
  }

  async function getGoogleOAuthStatus(req, res) {
    try {
      const itemsColl = getCollectionFn('items');
      const userMatches = buildUserMatches(req.user._id);
      const clientId = getClientIdFn();
      const { secret, source } = await resolveClientSecret(itemsColl, userMatches);
      const tokensDoc = await getAppDataDoc(itemsColl, userMatches, GOOGLE_OAUTH_TOKENS_KEY);
      const store = tokensDoc?.data && typeof tokensDoc.data === 'object' ? tokensDoc.data : {};

      return res.status(200).json({
        clientIdConfigured: Boolean(clientId),
        hasClientSecret: Boolean(secret),
        clientSecretSource: source,
        primary: sanitizeSlotStatus(store.primary),
        drive: sanitizeSlotStatus(store.drive),
      });
    } catch (err) {
      console.error('Google OAuth status error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to read Google OAuth status.' });
    }
  }

  async function saveGoogleOAuthClientConfig(req, res) {
    try {
      const clientSecret = String(req.body?.clientSecret || '').trim();
      if (!clientSecret || clientSecret.length < 12) {
        return res.status(400).json({ error: 'Please provide a valid Google OAuth Client Secret.' });
      }
      const itemsColl = getCollectionFn('items');
      const userMatches = buildUserMatches(req.user._id);
      await saveAppDataVal(
        itemsColl,
        userMatches,
        req.user._id,
        req.user.username,
        GOOGLE_OAUTH_CLIENT_CONFIG_KEY,
        {
          clientSecretEnc: encryptSecret(clientSecret),
          updatedAt: new Date().toISOString(),
        }
      );
      return res.status(200).json({ hasClientSecret: true, clientSecretSource: 'vault' });
    } catch (err) {
      console.error('Save Google OAuth Client Secret error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to store OAuth Client Secret.' });
    }
  }

  async function startGoogleOAuth(req, res) {
    try {
      const slot = req.body?.slot === 'drive' ? 'drive' : 'primary';
      const scopes = Array.isArray(req.body?.scopes)
        ? req.body.scopes.map(s => String(s).trim()).filter(Boolean)
        : [];
      const loginHint = String(req.body?.loginHint || '').trim();
      const frontendOrigin = String(req.body?.frontendOrigin || req.get?.('origin') || '').trim().replace(/\/$/, '');

      if (scopes.length === 0) {
        return res.status(400).json({ error: 'OAuth scopes are required.' });
      }
      if (!isAllowedOrigin(frontendOrigin)) {
        return res.status(400).json({ error: 'Unsupported frontend origin for OAuth popup.' });
      }

      const clientId = getClientIdFn();
      if (!clientId) {
        return res.status(400).json({ error: 'Google OAuth Client ID is not configured on backend.' });
      }

      const itemsColl = getCollectionFn('items');
      const userMatches = buildUserMatches(req.user._id);
      const { secret } = await resolveClientSecret(itemsColl, userMatches);
      if (!secret) {
        return res.status(400).json({
          code: 'MISSING_CLIENT_SECRET',
          error: 'Google OAuth Client Secret is not configured on server yet (required for permanent auto-refresh).',
        });
      }

      const redirectUri = resolveCallbackUrl(req, frontendOrigin);
      const stateToken = jwt.sign(
        {
          purpose: 'google_oauth_link',
          userId: req.user._id.toString(),
          username: req.user.username || '',
          slot,
          returnOrigin: frontendOrigin,
          redirectUri,
          nonce: crypto.randomBytes(12).toString('hex'),
        },
        JWT_SECRET,
        { expiresIn: '10m' }
      );

      const authParams = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: scopes.join(' '),
        access_type: 'offline',
        prompt: 'consent',
        include_granted_scopes: 'true',
        state: stateToken,
      });
      if (loginHint) {
        authParams.set('login_hint', loginHint);
      }

      return res.status(200).json({
        authUrl: `${GOOGLE_AUTH_ENDPOINT}?${authParams.toString()}`,
        redirectUri,
      });
    } catch (err) {
      console.error('Start Google OAuth error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to initiate Google OAuth flow.' });
    }
  }

  async function handleGoogleOAuthCallback(req, res) {
    const rawState = String(req.query?.state || '').trim();
    const statePayload = verifyToken(rawState);

    if (!statePayload || statePayload.purpose !== 'google_oauth_link' || !statePayload.userId) {
      return res
        .status(400)
        .type('html')
        .send(
          renderPopupCallbackHtml({
            ok: false,
            slot: 'primary',
            error: 'Invalid or expired OAuth state parameter. Please click Link Account again.',
            returnOrigin: '*',
          })
        );
    }

    const slot = statePayload.slot === 'drive' ? 'drive' : 'primary';
    const returnOrigin = statePayload.returnOrigin;
    const redirectUri = statePayload.redirectUri || resolveCallbackUrl(req, returnOrigin);

    if (req.query?.error) {
      const errMsg = String(req.query.error_description || req.query.error || 'Access denied.');
      return res
        .status(200)
        .type('html')
        .send(
          renderPopupCallbackHtml({
            ok: false,
            slot,
            error: errMsg,
            returnOrigin,
          })
        );
    }

    const code = String(req.query?.code || '').trim();
    if (!code) {
      return res
        .status(400)
        .type('html')
        .send(
          renderPopupCallbackHtml({
            ok: false,
            slot,
            error: 'Authorization code was missing from Google callback.',
            returnOrigin,
          })
        );
    }

    try {
      const itemsColl = getCollectionFn('items');
      const userMatches = buildUserMatches(statePayload.userId);
      const clientId = getClientIdFn();
      const { secret: clientSecret } = await resolveClientSecret(itemsColl, userMatches);
      if (!clientId || !clientSecret) {
        throw new Error('Server Google OAuth Client ID/Secret not configured.');
      }

      const tokenRes = await fetchFn(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }).toString(),
      });
      const tokenJson = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenJson?.access_token) {
        throw new Error(tokenJson?.error_description || tokenJson?.error || 'Failed to exchange Google OAuth code.');
      }

      const accessToken = String(tokenJson.access_token);
      const expiresInSec = Number(tokenJson.expires_in) || 3500;
      const expiresAt = Date.now() + expiresInSec * 1000;
      const scopes =
        typeof tokenJson.scope === 'string' ? tokenJson.scope.split(/\s+/).filter(Boolean) : [];

      let email = '';
      try {
        const userRes = await fetchFn(GOOGLE_USERINFO_ENDPOINT, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (userRes.ok) {
          const userInfo = await userRes.json();
          if (userInfo?.email) email = String(userInfo.email);
        }
      } catch {
        // Non-fatal
      }

      const tokensDoc = await getAppDataDoc(itemsColl, userMatches, GOOGLE_OAUTH_TOKENS_KEY);
      const store = tokensDoc?.data && typeof tokensDoc.data === 'object' ? { ...tokensDoc.data } : {};
      const prevSlot = store[slot] && typeof store[slot] === 'object' ? store[slot] : {};
      const refreshTokenEnc = tokenJson.refresh_token
        ? encryptSecret(tokenJson.refresh_token)
        : prevSlot.refreshTokenEnc || '';

      store[slot] = {
        email: email || prevSlot.email || '',
        scopes,
        accessToken,
        expiresAt,
        refreshTokenEnc,
        connectedAt: prevSlot.connectedAt || new Date().toISOString(),
        lastRefreshedAt: new Date().toISOString(),
        needsReauth: false,
        reauthReason: '',
      };

      const creatorObjId = ObjectId.isValid(statePayload.userId)
        ? new ObjectId(statePayload.userId)
        : statePayload.userId;

      await saveAppDataVal(
        itemsColl,
        userMatches,
        creatorObjId,
        statePayload.username || 'google-oauth',
        GOOGLE_OAUTH_TOKENS_KEY,
        store
      );

      await syncVaultEmailMetadata(
        itemsColl,
        userMatches,
        creatorObjId,
        statePayload.username || 'google-oauth',
        slot,
        store[slot].email
      );

      return res
        .status(200)
        .type('html')
        .send(
          renderPopupCallbackHtml({
            ok: true,
            slot,
            email: store[slot].email,
            accessToken,
            expiresAt,
            scopes,
            hasRefreshToken: Boolean(refreshTokenEnc),
            returnOrigin,
          })
        );
    } catch (err) {
      console.error('Google OAuth callback error:', err);
      return res
        .status(200)
        .type('html')
        .send(
          renderPopupCallbackHtml({
            ok: false,
            slot,
            error: err?.message || 'Google token exchange failed.',
            returnOrigin,
          })
        );
    }
  }

  async function refreshGoogleOAuthTokens(req, res) {
    try {
      const requestedSlot = String(req.body?.slot || 'all');
      const force = Boolean(req.body?.force);
      const itemsColl = getCollectionFn('items');
      const userMatches = buildUserMatches(req.user._id);
      const { secret } = await resolveClientSecret(itemsColl, userMatches);

      if (requestedSlot === 'primary' || requestedSlot === 'drive') {
        const result = await refreshSingleSlot({
          itemsColl,
          userMatches,
          creatorId: req.user._id,
          creatorName: req.user.username,
          slot: requestedSlot,
          force,
        });
        return res.status(200).json({
          hasClientSecret: Boolean(secret),
          ...result,
        });
      }

      const [primary, drive] = await Promise.all([
        refreshSingleSlot({
          itemsColl,
          userMatches,
          creatorId: req.user._id,
          creatorName: req.user.username,
          slot: 'primary',
          force,
        }),
        refreshSingleSlot({
          itemsColl,
          userMatches,
          creatorId: req.user._id,
          creatorName: req.user.username,
          slot: 'drive',
          force,
        }),
      ]);

      return res.status(200).json({
        hasClientSecret: Boolean(secret),
        primary,
        drive,
      });
    } catch (err) {
      console.error('Refresh Google OAuth error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to refresh Google OAuth token.' });
    }
  }

  async function disconnectGoogleOAuthSlot(req, res) {
    try {
      const slot = req.body?.slot === 'drive' ? 'drive' : 'primary';
      const itemsColl = getCollectionFn('items');
      const userMatches = buildUserMatches(req.user._id);
      const tokensDoc = await getAppDataDoc(itemsColl, userMatches, GOOGLE_OAUTH_TOKENS_KEY);
      const store = tokensDoc?.data && typeof tokensDoc.data === 'object' ? { ...tokensDoc.data } : {};
      const existing = store[slot];

      if (existing) {
        const tokenToRevoke = decryptSecret(existing.refreshTokenEnc) || existing.accessToken;
        if (tokenToRevoke && fetchFn) {
          fetchFn(`${GOOGLE_REVOKE_ENDPOINT}?token=${encodeURIComponent(tokenToRevoke)}`, {
            method: 'POST',
          }).catch(() => {});
        }
        delete store[slot];
        await saveAppDataVal(
          itemsColl,
          userMatches,
          req.user._id,
          req.user.username,
          GOOGLE_OAUTH_TOKENS_KEY,
          store
        );
      }

      return res.status(200).json({ ok: true, slot });
    } catch (err) {
      console.error('Disconnect Google OAuth error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to disconnect Google OAuth slot.' });
    }
  }

  return {
    getGoogleOAuthStatus,
    saveGoogleOAuthClientConfig,
    startGoogleOAuth,
    handleGoogleOAuthCallback,
    refreshGoogleOAuthTokens,
    disconnectGoogleOAuthSlot,
  };
}

const defaultHandlers = createGoogleOAuthHandlers();
export const {
  getGoogleOAuthStatus,
  saveGoogleOAuthClientConfig,
  startGoogleOAuth,
  handleGoogleOAuthCallback,
  refreshGoogleOAuthTokens,
  disconnectGoogleOAuthSlot,
} = defaultHandlers;
