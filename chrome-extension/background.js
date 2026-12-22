// Clientify GST Portal Auto-Sync - Manifest V3 Background Orchestrator (Zero-Redirect + Reliable Pacing)

const GST_LOGIN_URL = 'https://services.gst.gov.in/services/login';
const GST_SEARCH_TP_URL = 'https://services.gst.gov.in/services/searchtp';
const GST_RETURNS_DASH_URL = 'https://return.gst.gov.in/returns/auth/dashboard';
const GST_RETURNS_URL = 'https://return.gst.gov.in/returns/auth/efiledReturns';
const IT_LOGIN_URL = 'https://eportal.incometax.gov.in/iec/foservices/#/login';
const IT_DASHBOARD_URL = 'https://eportal.incometax.gov.in/iec/foservices/#/dashboard';

const WATCHED_SESSION_KEY = 'clientifyWatchedSessionState';
const OPENED_TABS_KEY = 'clientifyExtensionOpenedTabIds';
const PENDING_GST_SEARCH_KEY = 'clientifyPendingGstSearchState';

let watchedLoginTabId = null;
let watchedOriginClientifyTabId = null;
let watchedFallbackInput = {};
let watchedSyncMode = 'profile';
let watchedLoginCheckInProgress = false;
let activeSyncInProgress = false;
let activeSyncStartedAt = 0;
let activeSyncTabId = null;
const activeItFillTabKeys = new Set();
const activeGstSearchFillTabIds = new Set();

let watchedSession = {
  tabId: null,
  originClientifyTabId: null,
  syncMode: 'profile',
  portal: 'gst',
  fallbackInput: {},
  passVersion: 0,
  autoFilledForPassVersion: '',
  passwordExpiredActive: false,
  candidateNewPassword: '',
  committedNewPassword: '',
  abortedForInvalidCreds: false,
  updatedAt: 0,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function resolvePortalFromMode(mode) {
  return mode === 'it' || mode === 'it_login_only' ? 'it' : 'gst';
}

function resolveErrorEventForMode(mode) {
  if (mode === 'notices') return 'CLIENTIFY_EXTENSION_NOTICE_ERROR';
  if (mode === 'turnover') return 'CLIENTIFY_EXTENSION_TURNOVER_ERROR';
  if (mode === 'it') return 'CLIENTIFY_EXTENSION_IT_ERROR';
  if (mode === 'login_only' || mode === 'it_login_only') return 'CLIENTIFY_EXTENSION_LOGIN_ERROR';
  return 'CLIENTIFY_EXTENSION_ERROR';
}

function resolveProgressEventForMode(mode) {
  if (mode === 'notices') return 'CLIENTIFY_EXTENSION_NOTICE_PROGRESS';
  if (mode === 'turnover') return 'CLIENTIFY_EXTENSION_TURNOVER_PROGRESS';
  if (mode === 'it') return 'CLIENTIFY_EXTENSION_IT_PROGRESS';
  return 'CLIENTIFY_EXTENSION_PROGRESS';
}

function applySessionToLegacyGlobals(s) {
  watchedSession = { ...s };
  watchedLoginTabId = s.tabId || null;
  watchedOriginClientifyTabId = s.originClientifyTabId || null;
  watchedFallbackInput = s.fallbackInput || {};
  watchedSyncMode = s.syncMode || 'profile';
}

async function saveWatchedSession(patch) {
  const next = {
    ...watchedSession,
    ...patch,
    updatedAt: Date.now(),
  };
  applySessionToLegacyGlobals(next);
  await chrome.storage.local.set({ [WATCHED_SESSION_KEY]: next }).catch(() => {});
  return next;
}

async function loadWatchedSession() {
  try {
    const res = await chrome.storage.local.get([WATCHED_SESSION_KEY]);
    const stored = res?.[WATCHED_SESSION_KEY];
    if (stored && typeof stored === 'object') {
      if (stored.updatedAt && Date.now() - stored.updatedAt > 45 * 60 * 1000) {
        await clearWatchedSession();
        return watchedSession;
      }
      if (!watchedSession.tabId || (stored.updatedAt || 0) >= (watchedSession.updatedAt || 0)) {
        applySessionToLegacyGlobals(stored);
      }
    }
  } catch {}
  return watchedSession;
}

async function clearWatchedSession() {
  const empty = {
    tabId: null,
    originClientifyTabId: watchedSession.originClientifyTabId || watchedOriginClientifyTabId || null,
    syncMode: 'profile',
    portal: 'gst',
    fallbackInput: {},
    passVersion: 0,
    autoFilledForPassVersion: '',
    passwordExpiredActive: false,
    candidateNewPassword: '',
    committedNewPassword: '',
    abortedForInvalidCreds: false,
    updatedAt: Date.now(),
  };
  applySessionToLegacyGlobals(empty);
  await chrome.storage.local.remove([WATCHED_SESSION_KEY]).catch(() => {});
  return empty;
}

async function markExtensionOpenedTab(tabId) {
  if (!tabId) return;
  try {
    const res = await chrome.storage.local.get([OPENED_TABS_KEY]);
    const list = Array.isArray(res?.[OPENED_TABS_KEY]) ? res[OPENED_TABS_KEY] : [];
    const next = Array.from(new Set([...list, tabId])).slice(-30);
    await chrome.storage.local.set({ [OPENED_TABS_KEY]: next });
  } catch {}
}

async function unmarkExtensionOpenedTab(tabId) {
  if (!tabId) return;
  try {
    const res = await chrome.storage.local.get([OPENED_TABS_KEY]);
    const list = Array.isArray(res?.[OPENED_TABS_KEY]) ? res[OPENED_TABS_KEY] : [];
    const next = list.filter((id) => id !== tabId);
    await chrome.storage.local.set({ [OPENED_TABS_KEY]: next });
  } catch {}
}

async function isExtensionOpenedTab(tabId) {
  if (!tabId) return false;
  try {
    const res = await chrome.storage.local.get([OPENED_TABS_KEY]);
    const list = Array.isArray(res?.[OPENED_TABS_KEY]) ? res[OPENED_TABS_KEY] : [];
    return list.includes(tabId);
  } catch {
    return false;
  }
}

async function closePortalTabAfterTask(portalTabId, fallbackInput = {}, loggedOutCleanly = true) {
  if (!portalTabId || fallbackInput?.autoCloseTab === false) return false;
  if (fallbackInput?.autoLogoutAfterSync === false) return false;
  const wasOpenedByExt = await isExtensionOpenedTab(portalTabId);
  if (!wasOpenedByExt && !loggedOutCleanly) return false;
  await sleep(450);
  await chrome.tabs.remove(portalTabId).catch(() => {});
  await unmarkExtensionOpenedTab(portalTabId);
  return true;
}

async function savePopupStatus(state, message, extra = {}) {
  await chrome.storage.local.set({
    extSyncState: {
      state,
      message,
      updatedAt: Date.now(),
      ...extra,
    },
  });
}

async function notifyClientify(tabId, message) {
  if (tabId) {
    try {
      await chrome.tabs.sendMessage(tabId, message);
      return tabId;
    } catch {
      // Fallback to candidate tabs
    }
  }
  const tabs = await chrome.tabs.query({});
  const candidates = tabs.filter(
    (t) =>
      t.id &&
      t.url &&
      !t.url.includes('gst.gov.in') &&
      !t.url.includes('incometax.gov.in') &&
      (/clientify|localhost|127\.0\.0\.1|netlify\.app|vercel\.app|onrender\.com/i.test(`${t.title || ''} ${t.url}`))
  );
  let deliveredTabId = null;
  for (const t of candidates) {
    try {
      await chrome.tabs.sendMessage(t.id, message);
      deliveredTabId = deliveredTabId || t.id;
    } catch {
      // Ignore tabs without content script
    }
  }
  return deliveredTabId;
}

async function clearStaleGstCookies() {
  try {
    const allCookies = await chrome.cookies.getAll({});
    for (const c of allCookies) {
      if (c.domain && /gst\.gov\.in$/i.test(c.domain.replace(/^\./, ''))) {
        const protocol = c.secure ? 'https:' : 'http:';
        const host = c.domain.startsWith('.') ? c.domain.slice(1) : c.domain;
        const url = `${protocol}//${host}${c.path || '/'}`;
        await chrome.cookies.remove({ url, name: c.name }).catch(() => {});
      }
    }
  } catch {
    // Ignore cookie errors
  }
}

async function waitForTabComplete(tabId, timeoutMs = 28000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error('GST Portal tab was closed.');
    if (tab.status === 'complete') {
      await sleep(1200);
      return tab;
    }
    await sleep(350);
  }
  return chrome.tabs.get(tabId);
}

async function navigateInPageAndWait(tabId, url, timeoutMs = 28000) {
  await execMain(
    tabId,
    (targetUrl) => {
      try {
        const u = new URL(targetUrl);
        const link = Array.from(document.querySelectorAll('a[href]')).find((a) =>
          (a.getAttribute('href') || '').includes(u.pathname)
        );
        if (link) {
          link.removeAttribute('target');
          link.click();
          return;
        }
      } catch {}
      window.location.assign(targetUrl);
    },
    [url]
  ).catch(async () => {
    await chrome.tabs.update(tabId, { url });
  });
  await sleep(1800);
  return waitForTabComplete(tabId, timeoutMs);
}

/**
 * Clicks the visible Dashboard link/breadcrumb on GST Portal cleanly without cold URL jumps.
 */
async function clickDashboardLinkStepByStep(gstTabId, timeoutMs = 24000) {
  const alreadyHome = await execMain(
    gstTabId,
    () => /^https:\/\/services\.gst\.gov\.in\/services\/auth\/fowelcome/i.test(window.location.href)
  ).catch(() => false);
  if (alreadyHome) return true;

  const clicked = await execMain(gstTabId, () => {
    document.querySelectorAll('.modal.in button.close, .modal.show button.close, .modal [data-dismiss="modal"]').forEach((b) => {
      try { b.click(); } catch {}
    });
    document.body?.classList?.remove('modal-open');
    document.querySelectorAll('.modal-backdrop').forEach((el) => {
      try { el.remove(); } catch {}
    });

    const dashEl =
      document.querySelector('ul.nav a[href*="/services/auth/fowelcome"], .navbar a[href*="/services/auth/fowelcome"], .breadcrumb a[href*="/services/auth/fowelcome"], a[href*="/services/auth/fowelcome"]') ||
      Array.from(document.querySelectorAll('ul.nav a, nav a, .navbar a, .breadcrumb a, header a')).find((el) =>
        /^\s*dashboard\s*$/i.test((el.textContent || '').trim())
      );
    if (dashEl && !dashEl.closest('.disabled') && !dashEl.classList.contains('disabledanchor')) {
      if (dashEl.tagName === 'A') dashEl.setAttribute('target', '_self');
      dashEl.click();
      return true;
    }
    return false;
  }).catch(() => false);

  if (clicked) {
    await sleep(1800);
    await waitForTabComplete(gstTabId, timeoutMs).catch(() => {});
    return true;
  }

  await navigateInPageAndWait(gstTabId, 'https://services.gst.gov.in/services/auth/fowelcome', timeoutMs).catch(() => {});
  return false;
}

/**
 * Step-by-step top navbar click: Services -> <Submenu> -> <Target Menu Link>.
 * Never toggles Bootstrap dropdowns closed and never loops back to Dashboard if already on Dashboard.
 */
async function navigateViaServicesMenu(
  gstTabId,
  { subMenuPattern, itemPattern, hrefHint = '', returnToDashboardFirst = false, timeoutMs = 26000 } = {}
) {
  const startHref = await execMain(gstTabId, () => window.location.href).catch(() => '');
  const startIsHome = /^https:\/\/services\.gst\.gov\.in\/services\/auth\/fowelcome/i.test(startHref);
  if (returnToDashboardFirst && !startIsHome) {
    await clickDashboardLinkStepByStep(gstTabId, timeoutMs);
    await sleep(1100);
  }

  const attemptMenuClick = async () =>
    execMain(
      gstTabId,
      async ({ subSrc, itemSrc, hrefFrag }) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const subRx = subSrc ? new RegExp(subSrc, 'i') : null;
        const itemRx = itemSrc ? new RegExp(itemSrc, 'i') : null;

        document.querySelectorAll('.modal.in button.close, .modal.show button.close, .modal [data-dismiss="modal"]').forEach((b) => {
          try { b.click(); } catch {}
        });
        document.body?.classList?.remove('modal-open');
        document.querySelectorAll('.modal-backdrop').forEach((el) => {
          try { el.remove(); } catch {}
        });
        await wait(200);

        const navRoot = document.querySelector('header nav, header .navbar, nav.navbar, .navbar') || document;
        const servicesToggle = Array.from(navRoot.querySelectorAll('a, button')).find(
          (el) => /^\s*services\s*$/i.test((el.textContent || '').replace(/\s+/g, ' ').trim()) && !el.closest('.disabled')
        );
        const servicesLi = servicesToggle ? servicesToggle.closest('li') : null;

        if (servicesToggle) {
          const alreadyOpen = Boolean(servicesLi?.classList?.contains('open'));
          if (!alreadyOpen) {
            try { servicesToggle.click(); } catch {}
            await wait(300);
          }
          if (servicesLi) {
            servicesLi.classList.add('open');
            servicesLi.querySelectorAll(':scope > ul.dropdown-menu').forEach((u) => {
              u.style.display = 'block';
            });
          }
          try {
            servicesToggle.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
            servicesToggle.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          } catch {}
          await wait(250);
        }

        const menuScope = servicesLi || navRoot;
        let subLi = null;
        if (subRx) {
          const subToggle = Array.from(menuScope.querySelectorAll('a, button')).find((el) => {
            if (el.closest('.disabled') || el.classList.contains('disabledanchor')) return false;
            const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
            return subRx.test(txt);
          });
          if (subToggle) {
            subLi = subToggle.closest('li');
            try {
              if (subLi) {
                subLi.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
                subLi.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
                subLi.classList.add('open');
                subLi.querySelectorAll(':scope > ul, :scope > .dropdown-menu').forEach((u) => {
                  u.style.display = 'block';
                });
              }
              subToggle.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
              subToggle.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
            } catch {}
            // Only click subToggle if it has no child list mounted yet (avoids closing Bootstrap parent dropdown)
            if (subLi && subLi.querySelectorAll('a').length <= 1) {
              try { subToggle.click(); } catch {}
            }
            await wait(300);
          }
        }

        const leafScope = subLi || menuScope;
        const leafAnchors = Array.from(leafScope.querySelectorAll('a, button')).filter(
          (el) => !el.closest('.disabled') && !el.classList.contains('disabledanchor')
        );
        const matchByText = itemRx
          ? leafAnchors.find((el) => itemRx.test((el.textContent || '').replace(/\s+/g, ' ').trim()))
          : null;
        const matchByHref = !matchByText && hrefFrag
          ? leafAnchors.find((el) => (el.getAttribute('href') || '').toLowerCase().includes(hrefFrag.toLowerCase()))
          : null;
        const target = matchByText || matchByHref || null;

        if (target) {
          const beforeHref = window.location.href;
          if (target.tagName === 'A') target.setAttribute('target', '_self');
          target.click();
          return { clicked: true, beforeHref };
        }
        return { clicked: false };
      },
      [
        {
          subSrc: subMenuPattern?.source || '',
          itemSrc: itemPattern?.source || '',
          hrefFrag: hrefHint || '',
        },
      ]
    ).catch(() => ({ clicked: false }));

  let res = await attemptMenuClick();
  if (!res?.clicked && !startIsHome && !returnToDashboardFirst) {
    // Subdomain navbars sometimes omit Registration / User Services — return to Dashboard ONCE then click Services menu
    await clickDashboardLinkStepByStep(gstTabId, timeoutMs);
    await sleep(1100);
    res = await attemptMenuClick();
  }

  if (res?.clicked) {
    // Wait calmly up to 7s for URL change OR in-page modal popup before declaring transition settled
    const waitStart = Date.now();
    while (Date.now() - waitStart < 7000) {
      await sleep(450);
      const state = await execMain(gstTabId, (prevUrl) => ({
        changed: window.location.href !== prevUrl,
        hasModal: Array.from(document.querySelectorAll('.modal.in, .modal.show')).some(
          (m) => m.offsetParent !== null || window.getComputedStyle(m).display !== 'none'
        ),
      }), [res.beforeHref || '']).catch(() => ({ changed: true, hasModal: false }));
      if (state?.changed || state?.hasModal) break;
    }
    await waitForTabComplete(gstTabId, timeoutMs).catch(() => {});
    await sleep(600);
    return true;
  }
  return false;
}

async function navigateViaHeaderToMyProfile(gstTabId) {
  const alreadyOnProfile = await execMain(gstTabId, () => /\/auth\/myprofile/i.test(window.location.pathname)).catch(
    () => false
  );
  if (alreadyOnProfile) return true;

  const clicked = await execMain(gstTabId, async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    // Dismiss any blocking Bootstrap modal overlays first
    document.querySelectorAll('.modal.in button.close, .modal.show button.close, .modal [data-dismiss="modal"]').forEach((b) => {
      try { b.click(); } catch {}
    });
    document.body?.classList?.remove('modal-open');
    document.querySelectorAll('.modal-backdrop').forEach((el) => {
      try { el.remove(); } catch {}
    });
    await wait(250);

    // Primary path: Click top-right Business Name dropdown -> click "My Profile" (<a target="_self" href=".../services/auth/myprofile">)
    const toggle =
      document.querySelector('header .mlinks a.dropdown-toggle.lang-dpwn') ||
      document.querySelector('a.dropdown-toggle.lang-dpwn');
    if (toggle) {
      toggle.click();
      await wait(600);
    }

    const myProfileLink =
      document.querySelector('#myPrflDis a[href*="/services/auth/myprofile"]') ||
      document.querySelector('a[href*="/services/auth/myprofile"]');
    if (myProfileLink && !myProfileLink.closest('.disabled')) {
      myProfileLink.setAttribute('target', '_self');
      myProfileLink.click();
      return 'header_myprofile';
    }

    // Secondary fallback: Right-side Dashboard "View Profile" link (<a ng-click="viewUserFn()">)
    const dashViewBtn = document.querySelector('a[ng-click="viewUserFn()"], a.tp-pfl-lnk[alt="vp"]');
    if (dashViewBtn && !dashViewBtn.closest('.disabled')) {
      dashViewBtn.setAttribute('target', '_self');
      dashViewBtn.click();
      return 'dash_view_profile';
    }

    return '';
  }).catch(() => '');

  if (!clicked) {
    // Fallback direct same-origin navigation if no link found
    await navigateInPageAndWait(gstTabId, 'https://services.gst.gov.in/services/auth/myprofile', 28000);
  } else {
    await sleep(2200);
    await waitForTabComplete(gstTabId, 28000).catch(() => {});
  }

  // Confirm tab actually landed on /auth/myprofile
  for (let i = 0; i < 16; i++) {
    const ok = await execMain(gstTabId, () => /\/auth\/myprofile/i.test(window.location.pathname)).catch(() => false);
    if (ok) return true;
    await sleep(500);
  }
  return false;
}

async function execMain(tabId, func, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func,
    args,
  });
  return results?.[0]?.result;
}

async function execMainTimeout(tabId, func, args = [], timeoutMs = 28000, label = 'Portal script') {
  let timerId = null;
  try {
    return await Promise.race([
      execMain(tabId, func, args),
      new Promise((_, reject) => {
        timerId = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timerId) clearTimeout(timerId);
  }
}

async function execIsolated(tabId, func, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'ISOLATED',
    func,
    args,
  });
  return results?.[0]?.result;
}

async function handlePortalInvalidCredentials(tabId, sessionState, errorDetail) {
  const state = sessionState || (await loadWatchedSession());
  if (state.abortedForInvalidCreds) return;
  const mode = state.syncMode || 'profile';
  const originTabId = state.originClientifyTabId;
  const fbInput = state.fallbackInput || {};
  const portalLabel = state.portal === 'it' ? 'Income Tax e-Portal' : 'GST Portal';
  const cleanDetail = String(errorDetail || 'Invalid User ID or Password').trim().slice(0, 220);
  const fullError = `Wrong User ID / Password on ${portalLabel}: "${cleanDetail}" — Process stopped cleanly to prevent account lock. Update ID/Password in Clientify & retry.`;

  await saveWatchedSession({
    tabId: null,
    abortedForInvalidCreds: true,
    passwordExpiredActive: false,
    candidateNewPassword: '',
  });
  activeSyncInProgress = false;
  watchedLoginCheckInProgress = false;

  await savePopupStatus('error', fullError, { errorCode: 'INVALID_CREDENTIALS' });
  await notifyClientify(originTabId, {
    type: resolveErrorEventForMode(mode),
    errorCode: 'INVALID_CREDENTIALS',
    portal: state.portal || resolvePortalFromMode(mode),
    clientId: fbInput?.clientId || '',
    gstin: fbInput?.gstin || '',
    pan: fbInput?.pan || '',
    username: fbInput?.username || '',
    error: fullError,
  });

  if (originTabId) {
    await chrome.tabs.update(originTabId, { active: true }).catch(() => {});
  }
  if (tabId && fbInput?.autoCloseTab !== false) {
    const wasExtTab = await isExtensionOpenedTab(tabId);
    if (wasExtTab) {
      await sleep(350);
      await chrome.tabs.remove(tabId).catch(() => {});
      await unmarkExtensionOpenedTab(tabId);
    }
  }
}

async function commitCapturedPasswordIfReady(sessionState, reason = 'confirmed') {
  const state = sessionState || (await loadWatchedSession());
  const nextPass = String(state?.candidateNewPassword || '').trim();
  if (!nextPass) return null;
  if (state.committedNewPassword === nextPass && !state.passwordExpiredActive) {
    return state;
  }

  const fbInput = {
    ...(state.fallbackInput || {}),
    password: nextPass,
    _committedNewPassword: nextPass,
  };
  const updated = await saveWatchedSession({
    fallbackInput: fbInput,
    committedNewPassword: nextPass,
    candidateNewPassword: '',
    passwordExpiredActive: false,
    passVersion: Number(state.passVersion || 0) + 1,
    autoFilledForPassVersion: '',
    abortedForInvalidCreds: false,
  });

  const progressMsg =
    reason === 'relogin_redirect'
      ? 'New Password auto-saved to Clientify! Auto-filling updated password on Login page — enter CAPTCHA/OTP to finish sync...'
      : 'New Password auto-saved to Clientify! Completing portal sync...';

  await savePopupStatus('running', progressMsg);
  await notifyClientify(updated.originClientifyTabId, {
    type: 'CLIENTIFY_EXTENSION_PASSWORD_UPDATED',
    portal: updated.portal,
    clientId: fbInput?.clientId || '',
    gstin: fbInput?.gstin || '',
    pan: fbInput?.pan || '',
    username: fbInput?.username || '',
    newPassword: nextPass,
  });
  await notifyClientify(updated.originClientifyTabId, {
    type: resolveProgressEventForMode(updated.syncMode),
    stageMessage: progressMsg,
  });

  return updated;
}

async function installPortalLoginWatcher(tabId, portalKind, opts = {}) {
  if (!tabId || opts?.aborted) return;
  await execIsolated(
    tabId,
    (cfgInput) => {
      window.__clientifyPortalWatcherCfg = {
        portalKind: cfgInput.portalKind || 'gst',
        oldPassword: String(cfgInput.oldPassword || ''),
        passVersion: Number(cfgInput.passVersion || 0),
        aborted: Boolean(cfgInput.aborted),
      };

      const safeSend = (msg) => {
        try {
          chrome.runtime.sendMessage(msg, () => {
            void chrome.runtime.lastError;
          });
        } catch {}
      };

      if (window.__clientifyPortalWatcherActive) {
        if (typeof window.__clientifyRunPortalWatchPass === 'function') {
          window.__clientifyRunPortalWatchPass();
        }
        return;
      }
      window.__clientifyPortalWatcherActive = true;

      let sentInvalidCredKey = '';
      let sentExpiredKey = '';
      let sentSuccessVer = -1;
      let oldAutoFilledVer = -1;
      let lastCandidateSent = '';
      let cachedNewEl = null;
      let cachedConfirmEl = null;

      const CAPTCHA_OR_OTP_RE =
        /\b(?:captcha|letters\s+shown|characters\s+shown|security\s+code|\botp\b|one\s*time\s*password|verification\s+code|resend\s+otp)\b/i;
      const INVALID_CRED_RE =
        /\b(?:invalid\s+(?:user\s*(?:name|id)|pan|tan|credentials|password|login)|incorrect\s+(?:user\s*(?:name|id)|pan|credentials|password)|wrong\s+(?:user\s*(?:name|id)|password)|user\s*(?:id|name)\s+(?:does\s+not\s+exist|not\s+found|is\s+inactive|disabled)|password\s+(?:is\s+)?(?:invalid|incorrect|wrong)|authentication\s+failed|account\s+(?:has\s+been\s+|is\s+)?(?:locked|deactivated|blocked|suspended)|attempts?\s+(?:left|remaining)|remaining\s+attempts?|please\s+check\s+your\s+(?:user\s*id|pan|password))\b/i;
      const CHANGE_PWD_URL_RE = /changepassword|forcechangepassword|update-?password|reset-?password|password-?expire/i;
      const CHANGE_PWD_TEXT_RE =
        /\b(?:password\s+(?:has\s+)?expired|change\s+(?:your\s+)?password|update\s+(?:your\s+)?password|reset\s+expired\s+password|set\s+new\s+password)\b/i;
      const CHANGE_PWD_ERR_RE =
        /\b(?:old|current)\s+password\s+is\s+(?:incorrect|invalid|wrong)|new\s+password\s+(?:cannot|must|should|does\s+not|doesn't)|password\s+(?:mismatch|do\s+not\s+match|policy|complexity)\b/i;
      const CHANGE_PWD_SUCCESS_RE =
        /\bpassword\s+(?:has\s+been\s+)?(?:changed|updated|reset)\s+successfully\b/i;

      const setNative = (el, val) => {
        if (!el) return;
        try {
          el.focus();
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
          if (setter) setter.call(el, val);
          else el.value = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          el.dispatchEvent(new Event('blur', { bubbles: true }));
        } catch {}
      };

      const getVisiblePasswordInputs = () =>
        Array.from(
          document.querySelectorAll(
            'input[type="password"], input[id*="pass" i], input[name*="pass" i], input[formcontrolname*="pass" i], input[placeholder*="password" i]'
          )
        ).filter((el) => {
          if (!el || el.offsetParent === null) return false;
          const sig = `${el.id || ''} ${el.name || ''} ${el.placeholder || ''}`;
          return !/captcha/i.test(sig);
        });

      const getFieldHint = (el) => {
        if (!el) return '';
        const explicitLabel = el.labels?.[0]?.innerText || '';
        const tightBox = el.closest('.form-group, .mat-form-field, mat-form-field, td, .input-field, .field');
        let boxLabel = '';
        if (tightBox && tightBox.querySelectorAll('input').length <= 1) {
          boxLabel = tightBox.querySelector('label, mat-label, .control-label')?.innerText || '';
        }
        return [
          explicitLabel,
          boxLabel,
          el.id || '',
          el.name || '',
          el.getAttribute('formcontrolname') || '',
          el.placeholder || '',
          el.getAttribute('aria-label') || '',
        ]
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();
      };

      const scan = () => {
        const cfg = window.__clientifyPortalWatcherCfg || {};
        if (cfg.aborted || window.__clyPortalAutoFilling) return;

        const href = String(window.location.href || '');
        const bodyText = String(document.body?.innerText || '').slice(0, 4500);
        const pwdInputs = getVisiblePasswordInputs();

        const isOnDashboard =
          cfg.portalKind === 'it'
            ? /#\/dashboard/i.test(href) && !CHANGE_PWD_URL_RE.test(href) && pwdInputs.length === 0
            : /^https:\/\/(?:services|services2|return|litserv|registration)\.gst\.gov\.in\/.*\/auth\//i.test(href) &&
              !CHANGE_PWD_URL_RE.test(href) &&
              !/\/login|\/otpforauth/i.test(href) &&
              pwdInputs.length === 0;

        if (isOnDashboard) return;

        const isChangePwdScreen =
          CHANGE_PWD_URL_RE.test(href) ||
          (pwdInputs.length >= 2 && CHANGE_PWD_TEXT_RE.test(bodyText)) ||
          pwdInputs.length >= 3;

        // 1. Check Change Password / Expired Password screen
        if (isChangePwdScreen) {
          const expKey = `${cfg.passVersion}:${href.split('?')[0]}`;
          if (sentExpiredKey !== expKey) {
            sentExpiredKey = expKey;
            safeSend({ action: 'PORTAL_PASSWORD_EXPIRED_SEEN', portal: cfg.portalKind });
          }

          let oldEl = null;
          let newEl = null;
          let confirmEl = null;

          for (const inp of pwdInputs) {
            const hint = getFieldHint(inp);
            if (!oldEl && /\b(?:old|current|existing|prev)\b/i.test(hint)) {
              oldEl = inp;
            } else if (!confirmEl && /\b(?:confirm|re-?enter|retype|verify|cnfm|match)\b/i.test(hint)) {
              confirmEl = inp;
            } else if (!newEl && /\b(?:new|change)\b/i.test(hint)) {
              newEl = inp;
            }
          }
          if (pwdInputs.length >= 3) {
            oldEl = oldEl || pwdInputs[0];
            newEl = newEl || pwdInputs[1];
            confirmEl = confirmEl || pwdInputs[2];
          } else if (pwdInputs.length === 2 && (!newEl || !confirmEl)) {
            if (!oldEl) {
              newEl = newEl || pwdInputs[0];
              confirmEl = confirmEl || pwdInputs[1];
            } else {
              newEl = newEl || pwdInputs.find((x) => x !== oldEl) || null;
            }
          }

          cachedNewEl = newEl;
          cachedConfirmEl = confirmEl;

          if (oldEl && !oldEl.value && cfg.oldPassword && oldAutoFilledVer !== cfg.passVersion) {
            oldAutoFilledVer = cfg.passVersion;
            setNative(oldEl, cfg.oldPassword);
            setTimeout(() => {
              try {
                if (newEl && !newEl.value) newEl.focus();
              } catch {}
            }, 150);
          }

          const checkAndEmitCandidate = (submittedFlag = false) => {
            const c = window.__clientifyPortalWatcherCfg || {};
            const nv = String(cachedNewEl?.value || '');
            const cv = String(cachedConfirmEl?.value || '');
            if (nv.length >= 6 && nv !== c.oldPassword && (!cachedConfirmEl || nv === cv)) {
              const sendSig = `${c.passVersion}:${nv}:${submittedFlag ? 'S' : 'I'}`;
              if (submittedFlag || lastCandidateSent !== sendSig) {
                lastCandidateSent = sendSig;
                safeSend({
                  action: 'PORTAL_NEW_PASSWORD_CANDIDATE',
                  portal: c.portalKind,
                  newPassword: nv,
                  submitted: Boolean(submittedFlag),
                });
              }
            }
          };

          [newEl, confirmEl].forEach((inp) => {
            if (!inp || inp.dataset.clyPwdCaptureHooked) return;
            inp.dataset.clyPwdCaptureHooked = '1';
            inp.addEventListener('input', () => checkAndEmitCandidate(false));
            inp.addEventListener('change', () => checkAndEmitCandidate(false));
          });

          checkAndEmitCandidate(false);
        }

        // Check Change Password Success banner
        if (CHANGE_PWD_SUCCESS_RE.test(bodyText) && !CHANGE_PWD_ERR_RE.test(bodyText)) {
          if (sentSuccessVer !== cfg.passVersion) {
            sentSuccessVer = cfg.passVersion;
            safeSend({ action: 'PORTAL_PASSWORD_CHANGE_SUCCESS', portal: cfg.portalKind });
          }
          return;
        }

        // 2. Check Wrong Credentials ONLY on Login state (never on Change Password or OTP)
        const isLoginContext =
          !isChangePwdScreen &&
          (/\/login\b|#\/login\b/i.test(href) ||
            Boolean(document.querySelector('#username, #user_pass, #panAdhaarUserId, #loginPasswordField')));

        if (!isLoginContext) return;

        const errEls = Array.from(
          document.querySelectorAll(
            '.alert-danger, .alert-error, .err-msg, .err, .error-msg, .errorMsg, .text-danger, .has-error .help-block, .mat-error, .validation-error, .cdk-overlay-container .mat-snack-bar-container, [role="alert"], .toast-message, .ui-messages-error, .modal.in .modal-body, .modal.show .modal-body, .mat-dialog-container'
          )
        );
        for (const el of errEls) {
          if (!el) continue;
          const visible = el.offsetParent !== null || Boolean(el.closest('.cdk-overlay-container'));
          if (!visible) continue;
          const txt = String(el.innerText || el.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (!txt || txt.length > 360) continue;
          if (CAPTCHA_OR_OTP_RE.test(txt)) continue;
          if (CHANGE_PWD_TEXT_RE.test(txt)) continue;
          if (INVALID_CRED_RE.test(txt)) {
            const key = `${cfg.passVersion}:${txt.toLowerCase().slice(0, 120)}`;
            if (sentInvalidCredKey !== key) {
              sentInvalidCredKey = key;
              cfg.aborted = true;
              safeSend({
                action: 'PORTAL_LOGIN_ERROR',
                portal: cfg.portalKind,
                errorText: txt,
              });
            }
            return;
          }
        }
      };

      const captureBeforeSubmit = (submittedFlag) => {
        const c = window.__clientifyPortalWatcherCfg || {};
        if (!cachedNewEl || c.aborted) return;
        const nv = String(cachedNewEl.value || '');
        const cv = String(cachedConfirmEl?.value || '');
        if (nv.length >= 6 && nv !== c.oldPassword && (!cachedConfirmEl || nv === cv)) {
          safeSend({
            action: 'PORTAL_NEW_PASSWORD_CANDIDATE',
            portal: c.portalKind,
            newPassword: nv,
            submitted: Boolean(submittedFlag),
          });
        }
      };

      document.addEventListener(
        'submit',
        () => captureBeforeSubmit(true),
        true
      );
      document.addEventListener(
        'keydown',
        (ev) => {
          if (ev.key === 'Enter') captureBeforeSubmit(true);
        },
        true
      );
      document.addEventListener(
        'mousedown',
        (ev) => {
          const btn = ev.target?.closest?.('button, input[type="submit"], a.btn');
          if (!btn) return;
          const bTxt = String(btn.innerText || btn.value || btn.textContent || '');
          if (/\b(?:submit|update|save|change|confirm|proceed|continue)\b/i.test(bTxt)) {
            captureBeforeSubmit(true);
          }
        },
        true
      );

      window.__clientifyRunPortalWatchPass = scan;
      let mutScanTimer = null;
      const scheduleDebouncedScan = () => {
        if (mutScanTimer) clearTimeout(mutScanTimer);
        mutScanTimer = setTimeout(() => {
          mutScanTimer = null;
          scan();
        }, 380);
      };
      const obs = new MutationObserver(() => scheduleDebouncedScan());
      if (document.body) {
        obs.observe(document.body, { childList: true, subtree: true });
      }
      const iv = setInterval(() => {
        const c = window.__clientifyPortalWatcherCfg || {};
        if (c.aborted) {
          clearInterval(iv);
          if (mutScanTimer) clearTimeout(mutScanTimer);
          obs.disconnect();
          return;
        }
        scan();
      }, 950);
      scan();
    },
    [
      {
        portalKind: portalKind || 'gst',
        oldPassword: String(opts?.oldPassword || ''),
        passVersion: Number(opts?.passVersion || 0),
        aborted: Boolean(opts?.aborted),
      },
    ]
  ).catch(() => {});
}

async function fillLoginCredentialsCleanly(tabId, username, password) {
  if (!username && !password) return;
  await sleep(900);
  await execIsolated(
    tabId,
    async (userVal, passVal) => {
      if (/changepassword|forcechangepassword|update-?password|reset-?password/i.test(window.location.href)) {
        return;
      }
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      let userEl = null;
      let passEl = null;
      for (let i = 0; i < 25; i++) {
        userEl =
          document.getElementById('username') ||
          document.querySelector('input[name="user_name"], input[name="username"], input[placeholder*="Username" i]');
        passEl =
          document.getElementById('user_pass') ||
          document.querySelector('input[name="user_pass"], input[type="password"]');
        if (userEl && passEl) break;
        await wait(300);
      }
      if (!userEl) return;

      // Never re-fill if Invalid Username / Password error is already displayed
      const errNodeTexts = Array.from(
        document.querySelectorAll('.alert-danger, .err-msg, .err, .error-msg, .text-danger, [role="alert"]')
      )
        .filter((e) => e.offsetParent !== null)
        .map((e) => (e.innerText || '').trim())
        .join(' ');
      if (
        !/captcha|letters\s+shown/i.test(errNodeTexts) &&
        /\b(?:invalid\s+(?:user|credentials|password)|incorrect\s+(?:user|password)|account\s+locked)\b/i.test(errNodeTexts)
      ) {
        return;
      }

      const typeLikeUser = async (el, val) => {
        if (!el || !val) return;
        const targetVal = String(val);
        const curVal = String(el.value || '');
        if (curVal === targetVal) return;
        el.focus();
        el.dispatchEvent(new Event('focus', { bubbles: true }));
        if (curVal) {
          try {
            el.select?.();
            document.execCommand('delete', false);
          } catch {}
          el.value = '';
          el.dispatchEvent(new InputEvent('input', { inputType: 'deleteContentBackward', bubbles: true }));
          await wait(60);
        }
        for (const ch of targetVal) {
          const code = ch.charCodeAt(0);
          el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, keyCode: code, which: code, bubbles: true }));
          el.dispatchEvent(new KeyboardEvent('keypress', { key: ch, keyCode: code, charCode: code, which: code, bubbles: true }));
          let inserted = false;
          try {
            inserted = document.execCommand('insertText', false, ch);
          } catch {}
          if (!inserted) {
            el.value = (el.value || '') + ch;
            el.dispatchEvent(new InputEvent('input', { data: ch, inputType: 'insertText', bubbles: true }));
          }
          el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, keyCode: code, which: code, bubbles: true }));
          await wait(24);
        }
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };

      if (userVal) await typeLikeUser(userEl, userVal);
      if (passVal && passEl) await typeLikeUser(passEl, passVal);

      for (let cTry = 0; cTry < 12; cTry++) {
        const cap = document.getElementById('captcha');
        if (cap) {
          cap.focus();
          break;
        }
        await wait(220);
      }
    },
    [username || '', password || '']
  );
}

async function runFullGstExtraction(gstTabId, originClientifyTabId, fallbackInput = {}) {
  if (activeSyncInProgress) return;
  activeSyncInProgress = true;

  const progress = async (stageMessage) => {
    await savePopupStatus('running', stageMessage);
    await notifyClientify(originClientifyTabId, {
      type: 'CLIENTIFY_EXTENSION_PROGRESS',
      stageMessage,
    });
  };

  try {
    await progress('Checking logged-in GST Portal session...');
    const checkAuth = await execMain(gstTabId, () => ({
      href: window.location.href,
      hasLoginForm: Boolean(document.querySelector('#username, #user_pass')),
      denied: /Access\s*Denied|Request\s*Rejected|\/error\/accessdenied/i.test(
        `${window.location.href} ${document.body?.innerText || ''}`
      ),
    }));

    if (!checkAuth || checkAuth.hasLoginForm || /\/services\/login/i.test(checkAuth.href)) {
      throw new Error('GST Portal is not logged in yet. Please log in with User ID, Password & CAPTCHA first.');
    }
    if (checkAuth.denied) {
      throw new Error(
        'GST Portal tab currently shows Access Denied / Session Expired. Open GST Portal fresh, login manually, then click "Already Logged In? Sync Open GST Tab".'
      );
    }

    if (/^https:\/\/return\.gst\.gov\.in/i.test(checkAuth.href)) {
      await progress('Returning step-by-step from Returns view to Dashboard...');
      await clickDashboardLinkStepByStep(gstTabId, 22000);
      await sleep(1200);
    }

    const stepWarnings = [];

    // STAGE 1: Same-Origin Authenticated APIs (with GST `at` header) + Registration/Submission DOB & REG-06 Certificate
    await progress('Step 1/4: Fetching Business Profile, Mobile, Email, Promoters, Bank & Certificate slowly...');
    const directApiResult = await execMain(gstTabId, async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      let ajax = null;
      try {
        if (window.angular) {
          const el =
            document.querySelector('[data-ng-view], [ng-view], .content-pane') ||
            document.body;
          const inj = window.angular.element(document).injector() || window.angular.element(el).injector();
          if (inj && inj.has('ajax')) ajax = inj.get('ajax');
        }
      } catch {}

      // Close any blocking popups/modals on dashboard first
      document.querySelectorAll('.modal.in button.close, .modal.show button.close, .modal [data-dismiss="modal"]').forEach((b) => {
        try { b.click(); } catch {}
      });
      document.body?.classList?.remove('modal-open');
      document.querySelectorAll('.modal-backdrop').forEach((el) => {
        try { el.remove(); } catch {}
      });

      const getAtToken = () => {
        try {
          if (typeof window.$ === 'function') {
            return window.$().getConstant?.('at') || window.jQuery?.fn?.getConstant?.('at') || '';
          }
        } catch {}
        return '';
      };

      const syncAtToken = (resp) => {
        try {
          const nextAt = resp?.headers?.get?.('at');
          if (nextAt && typeof window.$ === 'function') {
            window.$().setConstant?.('at', nextAt);
          }
        } catch {}
      };

      const unwrap = (res) => (res && typeof res === 'object' && 'data' in res && Object.keys(res).length <= 3 ? res.data : res);

      const blobToPdfDataUrl = async (blob, fnHint) => {
        try {
          if (!blob || blob.size < 400) return null;
          const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
          if (String.fromCharCode(...head) !== '%PDF' && !/pdf/i.test(blob.type || '')) return null;
          const dataUrl = await new Promise((resolve) => {
            const fr = new FileReader();
            fr.onloadend = () => resolve(fr.result || '');
            fr.readAsDataURL(blob);
          });
          return typeof dataUrl === 'string' && dataUrl.startsWith('data:')
            ? { base64: dataUrl.replace(/^data:[^;]+;/, 'data:application/pdf;'), fileName: fnHint }
            : null;
        } catch {
          return null;
        }
      };

      const callPost = async (path, payload = undefined) => {
        if (ajax?.post) {
          try {
            const r = payload === undefined ? await ajax.post(path) : await ajax.post(path, payload);
            if (r) return unwrap(r);
          } catch {}
        }
        try {
          const at = getAtToken();
          const headers = {
            'Content-Type': 'application/json;charset=UTF-8',
            Accept: 'application/json, text/plain, */*',
            'X-Requested-With': 'XMLHttpRequest',
          };
          if (at) headers.at = at;
          const resp = await fetch(path, {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify(payload ?? {}),
          });
          syncAtToken(resp);
          if (resp.ok) {
            const ct = resp.headers.get('content-type') || '';
            if (ct.includes('json')) return unwrap(await resp.json());
          }
        } catch {}
        return null;
      };

      const callGet = async (path) => {
        if (ajax?.get) {
          try {
            const r = await ajax.get(path);
            if (r) return unwrap(r);
          } catch {}
        }
        try {
          const at = getAtToken();
          const headers = {
            Accept: 'application/json, text/plain, */*',
            'X-Requested-With': 'XMLHttpRequest',
          };
          if (at) headers.at = at;
          const resp = await fetch(path, {
            method: 'GET',
            credentials: 'include',
            headers,
          });
          syncAtToken(resp);
          if (resp.ok) {
            const ct = resp.headers.get('content-type') || '';
            if (ct.includes('json')) return unwrap(await resp.json());
          }
        } catch {}
        return null;
      };

      // Sequential calls with calm pauses so GST session & WAF stay happy
      const detail = await callPost('/services/auth/profile/detail');
      await wait(450);
      const contacts = await callPost('/services/auth/profile/contacts');
      await wait(450);
      const busplaces = await callPost('/services/auth/profile/busplaces');
      await wait(450);
      const bankList = await callGet('/services/auth/api/bank/account');
      await wait(400);
      const adharList = await callGet('/services/auth/api/adhar/profileadhrsts');
      await wait(400);

      // Direct Form GST REG-06 fetch via viewuserctrl1.1.js API (/services/auth/api/get/regcert -> /document/{docid}/{applnId})
      let reg06Direct = null;
      try {
        const regCert = await callGet('/services/auth/api/get/regcert');
        if (regCert?.docid && regCert?.applnId) {
          await wait(350);
          const docUrl = `/document/${encodeURIComponent(regCert.docid)}/${encodeURIComponent(regCert.applnId)}`;
          const docResp = await fetch(docUrl, { credentials: 'include' });
          if (docResp.ok) {
            const cd = docResp.headers.get('content-disposition') || '';
            const fnMatch = cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i)?.[1];
            const gstinHint = detail?.gstin || 'GST';
            reg06Direct = await blobToPdfDataUrl(await docResp.blob(), fnMatch || `${gstinHint}_REG06.pdf`);
          }
        }
      } catch {}

      // Try submitted REG-01 / Amendment PDF (View My Submissions) to capture Proprietor/Partner DOB & PAN when available
      // plus inspect CMP-02 / CMP-04 scheme opt-in / withdrawal records for accurate Composition vs Regular dates
      let submissionPdf = null;
      const schemeHistoryFromSubs = [];
      try {
        await wait(350);
        const subs = await (async () => {
          const r1 = await callPost('/services/auth/api/get/submissions', {});
          if (Array.isArray(r1) && r1.length > 0) return r1;
          const nowD = new Date();
          const toDt = `${String(nowD.getDate()).padStart(2, '0')}/${String(nowD.getMonth() + 1).padStart(2, '0')}/${nowD.getFullYear()}`;
          const r2 = await callPost('/services/auth/api/get/submissions', { frmDt: '01/07/2017', toDt });
          return Array.isArray(r2) ? r2 : [];
        })();
        if (Array.isArray(subs) && subs.length > 0) {
          for (const s of subs) {
            const cd = String(
              s?.applnCd || s?.formType || s?.formDesc || s?.desc || s?.appDesc || s?.applnDesc || ''
            ).toUpperCase();
            const dt = String(s?.effDt || s?.aprDt || s?.subDt || s?.dt || s?.statusDt || '').trim();
            if (!dt) continue;
            if (/CMP[-_]?04|WITHDRAW.*COMP|OPT[-\s]*OUT.*COMP/i.test(cd)) {
              schemeHistoryFromSubs.push({ regType: 'Regular', filingFreq: 'Monthly', rawDate: dt, priority: 3, fromWithdrawal: true });
            } else if (/CMP[-_]?02|OPT.*COMP|APCMP|COMPOSITION/i.test(cd)) {
              schemeHistoryFromSubs.push({ regType: 'Composition', filingFreq: 'Quarterly', rawDate: dt, priority: 3 });
            }
          }
          const cand =
            subs.find((s) => /^(?:APLRG|APLFC|APLAC|APLAN|APLMD)$/i.test(String(s?.applnCd || '')) && s?.arn) ||
            subs.find((s) => s?.arn && s?.applnId && s?.applnCd);
          if (cand?.applnCd && cand?.applnId && cand?.arn) {
            const qs =
              `applnCd=${encodeURIComponent(cand.applnCd)}` +
              `&applnId=${encodeURIComponent(cand.applnId)}` +
              `&arn=${encodeURIComponent(cand.arn)}` +
              `&gstRefId=${encodeURIComponent(cand.gstRefId || '')}` +
              `&updateTmstmp=${encodeURIComponent(cand.updateTmstmp || '')}`;
            let dlMeta = await callGet(`/services/auth/api/download/submissions?${qs}`);
            if (dlMeta && !dlMeta.url && (dlMeta.status === 'REQ_SUB' || dlMeta.REQ_INPROG === 'FO8007')) {
              await wait(3200);
              dlMeta = await callGet(`/services/auth/api/download/submissions?${qs}`);
            }
            if (dlMeta?.url) {
              const subUrl = `/bodocument/dir/${dlMeta.url}/${encodeURIComponent(cand.arn)}`;
              const subResp = await fetch(subUrl, { credentials: 'include' });
              if (subResp.ok) {
                submissionPdf = await blobToPdfDataUrl(await subResp.blob(), `${cand.arn}_submission.pdf`);
              }
            }
          }
        }
      } catch {}

      const isValidPersonName = (raw) => {
        const s = String(raw || '').replace(/\s+/g, ' ').trim();
        if (!s || s.length < 2) return false;
        if (/\d{4,}|@/.test(s)) return false;
        if (!/[A-Za-z]{2,}/.test(s)) return false;
        if (/^(?:na|n\/a|nil|none|not\s*applicable|not\s*available|no\s*(?:data|records?)|name|mobile(?:\s*no\.?|\s*number)?|email(?:\s*(?:id|address))?|address(?:\s*details)?|proprietor|partner|director|authori[sz]ed\s*signatory)$/i.test(s)) {
          return false;
        }
        return true;
      };

      const stakeholders = [];
      const addPersonList = (arr, defaultRole) => {
        if (!Array.isArray(arr)) return;
        for (const p of arr) {
          if (!p) continue;
          // Plain string entries in detail.mbr
          if (typeof p === 'string') {
            if (isValidPersonName(p)) {
              stakeholders.push({
                name: p.replace(/\s+/g, ' ').trim(),
                designation: defaultRole || '',
                mobile: '',
                email: '',
                dob: '',
                pan: '',
                address: '',
              });
            }
            continue;
          }
          // GST contacts API (`promotorpartnerDetl` & `authorisedSignatoryDetl`) returns tuple arrays: [name, mobile, email, address]
          if (Array.isArray(p)) {
            const flatStrs = p.map((v) => String(v ?? '').trim());
            const name = flatStrs[0] || '';
            if (!isValidPersonName(name)) continue;
            const joined = flatStrs.join(' | ');
            const mobM = joined.match(/(?:\+?91[\s-]?)?([6-9]\d{9})\b/);
            const mailM = joined.match(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/);
            const dobM = joined.match(/\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2})\b/);
            const panM = joined.match(/\b([A-Z]{5}[0-9]{4}[A-Z])\b/);
            stakeholders.push({
              name,
              designation: defaultRole || '',
              mobile: mobM?.[1] || '',
              email: mailM?.[1]?.toLowerCase() || '',
              dob: dobM?.[1] || '',
              pan: panM?.[1] || '',
              address: flatStrs[3] || '',
            });
            continue;
          }

          if (typeof p === 'object') {
            const composedName = [
              p.fname || p.firstName || '',
              p.mname || p.middleName || '',
              p.lname || p.lastName || '',
            ]
              .filter(Boolean)
              .join(' ')
              .trim();
            const name =
              composedName ||
              p.fn ||
              p.name ||
              p.nm ||
              p.authSignNm ||
              p.signatoryName ||
              p.promoterName ||
              '';
            if (!isValidPersonName(name)) continue;
            const roleHint =
              p.dg ||
              p.desig ||
              p.designation ||
              p.role ||
              (p.isasg === 'Y' ? 'Authorized Signatory' : '') ||
              (p.ispas === 'Y' ? 'Partner' : '') ||
              defaultRole ||
              '';
            stakeholders.push({
              name: String(name).trim(),
              designation: String(roleHint).trim(),
              mobile: String(p.mobNum || p.mobNo || p.mbno || p.mobile || p.mob || p.mbl || p.phone || '').trim(),
              email: String(p.email || p.emailId || p.em || p.mail || '').trim(),
              dob: String(p.dob || p.dateOfBirth || p.dtOfBirth || '').trim(),
              pan: String(p.pan || p.panNo || p.panNum || '').trim(),
              address: String(p.addr || p.resAddr || '').trim(),
            });
          }
        }
      };

      addPersonList(detail?.mbr, '');
      addPersonList(detail?.prmt, 'Partner');
      addPersonList(contacts?.promotorpartnerDetl, 'Partner');
      addPersonList(contacts?.authorisedSignatoryDetl, 'Authorized Signatory');
      addPersonList(contacts?.promoterDetails, '');
      addPersonList(contacts?.partnerDetails, 'Partner');
      addPersonList(adharList?.mbrdtls, '');

      const bankRows = [];
      const rawBanks = Array.isArray(bankList)
        ? bankList
        : Array.isArray(bankList?.bankDetails)
          ? bankList.bankDetails
          : Array.isArray(bankList?.data)
            ? bankList.data
            : [];
      for (const b of rawBanks) {
        if (!b || typeof b !== 'object') continue;
        const addr = String(b.brad || b.branchAddr || b.branchAddress || b.bnkAddr || '').trim();
        const rawIfsc = String(b.ifsc || b.ifscCd || b.ifscCode || '').trim().toUpperCase();
        const addrIfscMatch = `${rawIfsc} ${addr}`.toUpperCase().match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/);
        bankRows.push({
          accountNo: String(b.acno || b.accNo || b.accno || b.accountNo || b.accountNumber || b.acctNum || '').trim(),
          bankName: String(b.bknm || b.bnknm || b.bkNm || b.bankNm || b.bankName || '').trim(),
          ifsc: addrIfscMatch?.[1] || rawIfsc,
          branchAddress: addr,
          status: String(b.bankStatus || b.status || b.valStatus || b.acctStatus || '').trim(),
        });
      }

      const dashReturns = [];
      try {
        if (window.angular) {
          document.querySelectorAll('[ng-controller], [data-ng-controller], .content-pane').forEach((el) => {
            const sc = window.angular.element(el).scope();
            if (Array.isArray(sc?.responseArray)) {
              for (const r of sc.responseArray) {
                if (r && (r.rtntype || r.returnType)) dashReturns.push(r);
              }
            }
          });
        }
      } catch {}

      const headerTextNow = String(document.querySelector('header, .header, .mlinks')?.innerText || '');
      const headerGstin =
        headerTextNow.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/)?.[1] ||
        (document.body?.innerText || '').match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/)?.[1] ||
        '';

      const mergedViewUser = detail && typeof detail === 'object'
        ? {
            ...detail,
            gstin: detail.gstin || headerGstin || '',
            stj: detail.stj || detail.stjCd || busplaces?.stj || '',
            ctj: detail.ctj || detail.ctjCd || busplaces?.ctj || '',
            pradr: detail.pradr || busplaces?.pradr || busplaces?.data?.pradr || null,
          }
        : (headerGstin ? { gstin: headerGstin } : null);

      // Capture FY Annual Aggregate Turnover (AATO) cleanly from Dashboard AATO endpoints / DOM / Angular scope
      const aatoRecords = [];
      const aatoLines = [];
      const collectAatoObj = (rootVal, srcLabel, defaultFyHint = '') => {
        const visited = new Set();
        const walk = (val, depth, inheritedFy) => {
          if (!val || depth > 5) return;
          if (typeof val === 'string') {
            const clean = val.replace(/\s+/g, ' ').trim();
            if (clean && clean.length <= 280 && /Annual\s*Aggregate|Aggregate\s*Turnover|AATO|\b[25]\s*Cr/i.test(clean)) {
              if (!aatoLines.includes(clean)) aatoLines.push(clean);
            }
            return;
          }
          if (Array.isArray(val)) {
            if (val.length <= 40) val.forEach((it) => walk(it, depth + 1, inheritedFy));
            return;
          }
          if (typeof val === 'object') {
            if (visited.has(val)) return;
            visited.add(val);
            const fyRaw = val.fy || val.finYr || val.finYear || val.financialYear || val.year || inheritedFy || '';
            const amtRaw =
              val.aato ??
              val.turnover ??
              val.aggTurnover ??
              val.aggreTurnover ??
              val.aggTurnOver ??
              val.sysCompTurnOver ??
              val.tpUpdTurnOver ??
              val.declaredTurnover ??
              val.computedTurnover ??
              val.amount;
            const slabRaw = val.aggreTurnOver || val.turnoverSlab || val.aatoSlab || val.slab || val.turnoverText || '';
            const ex5 = typeof val.exceeds5Cr === 'boolean' ? val.exceeds5Cr : undefined;
            if ((amtRaw !== undefined && amtRaw !== null && amtRaw !== '') || slabRaw || typeof ex5 === 'boolean') {
              aatoRecords.push({
                fy: String(fyRaw || ''),
                aato: amtRaw,
                slab: String(slabRaw || ''),
                ...(typeof ex5 === 'boolean' ? { exceeds5Cr: ex5 } : {}),
                source: srcLabel,
              });
            }
            for (const [k, v] of Object.entries(val)) {
              if (!k || k.startsWith('$') || /note|help|example/i.test(k)) continue;
              const kFy = /^(20\d{2}-\d{2})$/.test(k) ? k : inheritedFy;
              try {
                if ((typeof v === 'number' || typeof v === 'string') && /aato|turn[oO]ver|prevFy|curFy/i.test(k)) {
                  const sVal = String(v).trim();
                  if (sVal && !/^\s*$/.test(sVal)) {
                    aatoLines.push(`${k}${kFy ? ` (${kFy})` : ''}: ${sVal}`);
                  }
                } else {
                  walk(v, depth + 1, kFy);
                }
              } catch {}
            }
          }
        };
        walk(rootVal, 0, defaultFyHint);
      };

      try {
        for (const aatoPath of ['/services/auth/api/get/aato', '/services/auth/api/dashboard/aato']) {
          const aRes = await callGet(aatoPath).catch(() => null);
          if (aRes) collectAatoObj(aRes, 'GST AATO API');
        }
        document.querySelectorAll('.card, .panel, .box, .alert, .dashboard-tile, div, tr').forEach((el) => {
          if (el.children.length > 8) return;
          const t = String(el.innerText || '').replace(/\s+/g, ' ').trim();
          if (t && t.length <= 280 && /Annual\s*Aggregate\s*Turnover|Aggregate\s*Turnover|AATO/i.test(t)) {
            if (!aatoLines.includes(t)) aatoLines.push(t);
          }
        });
        if (window.angular) {
          document.querySelectorAll('[ng-controller], [data-ng-controller], .content-pane').forEach((el) => {
            try {
              const sc = window.angular.element(el).scope();
              for (const k of ['aato', 'aggreTurnOver', 'turnover', 'turnoverData', 'aatoDtls', 'prevFyTurnover', 'curFyTurnover']) {
                if (sc?.[k]) collectAatoObj(sc[k], 'GST Dashboard Scope');
              }
            } catch {}
          });
        }
      } catch {}

      return {
        viewUser: mergedViewUser,
        headerGstin,
        stakeholders,
        bankRows,
        dashReturns,
        schemeHistoryFromSubs,
        reg06Direct,
        submissionPdf,
        aatoRecords,
        aatoText: aatoLines.join('\n'),
        bodyText: document.body?.innerText || '',
      };
    });

    // STAGE 2: Open real My Profile via top-right Business Name dropdown -> "My Profile", extract Address & Contacts + Bank + REG-06 PDF
    let reg06Pdf = directApiResult?.reg06Direct || null;
    let profileDomText = directApiResult?.bodyText || '';
    let domStakeholders = [];
    let domViewUser = directApiResult?.viewUser || null;
    let extraBankRows = [];
    let profileDomAddress = '';

    await progress('Step 2/4: Opening My Profile (Top Name -> My Profile), Contacts & Registration Certificate...');

    // Track browser downloads & popup tabs opened when rcdownload() fires
    let capturedDownloadUrl = null;
    let capturedDownloadFilename = 'GST_REG06_Certificate.pdf';
    let openedPopupTabId = null;

    const onDownloadCreated = (dlItem) => {
      const u = dlItem?.finalUrl || dlItem?.url || '';
      if (u && (/gst\.gov\.in/i.test(u) || /\.pdf/i.test(dlItem.filename || '') || !capturedDownloadUrl)) {
        capturedDownloadUrl = u;
        if (dlItem.filename) {
          const base = dlItem.filename.split(/[\\/]/).pop();
          if (base) capturedDownloadFilename = base;
        }
      }
    };
    const onPopupCreated = (newTab) => {
      if (newTab?.id && newTab.id !== gstTabId) {
        openedPopupTabId = newTab.id;
      }
    };

    chrome.downloads.onCreated.addListener(onDownloadCreated);
    chrome.tabs.onCreated.addListener(onPopupCreated);

    try {
      await navigateViaHeaderToMyProfile(gstTabId);
      await sleep(1600);

      const spaProfile = await execMain(
        gstTabId,
        async (alreadyHavePdf, alreadyHaveBanks) => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));

          const getAtToken = () => {
            try {
              if (typeof window.$ === 'function') {
                return window.$().getConstant?.('at') || window.jQuery?.fn?.getConstant?.('at') || '';
              }
            } catch {}
            return '';
          };

          const callProfilePost = async (path) => {
            try {
              const inj =
                window.angular?.element(document)?.injector?.() ||
                window.angular?.element(document.querySelector('[data-ng-view], .content-pane') || document.body)?.injector?.();
              const ajax = inj?.has('ajax') ? inj.get('ajax') : null;
              if (ajax?.post) {
                const r = await ajax.post(path);
                if (r) return r;
              }
            } catch {}
            try {
              const at = getAtToken();
              const headers = {
                'Content-Type': 'application/json;charset=UTF-8',
                Accept: 'application/json, text/plain, */*',
                'X-Requested-With': 'XMLHttpRequest',
              };
              if (at) headers.at = at;
              const resp = await fetch(path, { method: 'POST', credentials: 'include', headers, body: '{}' });
              if (resp.ok && (resp.headers.get('content-type') || '').includes('json')) return await resp.json();
            } catch {}
            return null;
          };

          const callProfileGet = async (path) => {
            try {
              const inj =
                window.angular?.element(document)?.injector?.() ||
                window.angular?.element(document.querySelector('[data-ng-view], .content-pane') || document.body)?.injector?.();
              const ajax = inj?.has('ajax') ? inj.get('ajax') : null;
              if (ajax?.get) {
                const r = await ajax.get(path);
                if (r) return r;
              }
            } catch {}
            try {
              const at = getAtToken();
              const headers = {
                Accept: 'application/json, text/plain, */*',
                'X-Requested-With': 'XMLHttpRequest',
              };
              if (at) headers.at = at;
              const resp = await fetch(path, { method: 'GET', credentials: 'include', headers });
              if (resp.ok && (resp.headers.get('content-type') || '').includes('json')) return await resp.json();
            } catch {}
            return null;
          };

          // Calm wait for My Profile template + viewuserctrl AJAX to finish loading
          const start = Date.now();
          while (Date.now() - start < 16000) {
            const txt = document.body?.innerText || '';
            if (/Access\s*Denied|Request\s*Rejected|\/services\/login/i.test(`${window.location.href} ${txt}`)) {
              return { blocked: true };
            }
            if (
              document.querySelector('[data-ng-click*="rcdownload"], #pills-tabContent') &&
              /Legal\s+Name|Trade\s+Name|Constitution/i.test(txt)
            ) {
              break;
            }
            await wait(500);
          }
          await wait(1500);

          document.querySelectorAll('.modal.in button.close, .modal.show button.close, [data-dismiss="modal"]').forEach((b) => {
            try { b.click(); } catch {}
          });

          const tabs = ['#pills-business-tab', '#pills-partners-tab', '#pills-partner-tab', '#pills-auth-tab'];
          const tabTextBlocks = [];
          const rowsFound = [];
          const pushedKeys = new Set();
          const pushRow = (r) => {
            const k = `${String(r.name || '').toLowerCase()}|${String(r.designation || '').toLowerCase()}|${r.mobile || ''}|${r.email || ''}`;
            if (!r.name || pushedKeys.has(k)) return;
            pushedKeys.add(k);
            rowsFound.push(r);
          };

          let vuSnap = null;
          let domAddress = '';
          let domStateJur = '';
          let domCenterJur = '';
          const getVuScope = () => {
            if (!window.angular) return null;
            const root =
              document.querySelector('[data-ng-controller*="viewuser"], [ng-controller*="viewuser"]') ||
              document.querySelector('#pills-tabContent');
            return root ? window.angular.element(root).scope() : null;
          };

          for (const sel of tabs) {
            try {
              const el = document.querySelector(sel);
              if (!el) continue;
              el.click();
              await wait(sel === '#pills-auth-tab' ? 2200 : 1400);
              const sc = getVuScope();
              if (!vuSnap && sc?.viewuser && typeof sc.viewuser === 'object' && sc.viewuser.lgnm) {
                const vu = sc.viewuser;
                vuSnap = {
                  gstin: vu.gstin || '',
                  lgnm: vu.lgnm || '',
                  tradeNam: vu.tradeNam || '',
                  ctb: vu.ctb || '',
                  dty: vu.dty || '',
                  rgdt: vu.rgdt || '',
                  canclDt: vu.canclDt || vu.cxdt || '',
                  cxdt: vu.cxdt || '',
                  stj: vu.stj || '',
                  ctj: vu.ctj || '',
                  pradr: vu.pradr || null,
                  mbr: Array.isArray(vu.mbr) ? vu.mbr : [],
                };
              }
              if (sel === '#pills-business-tab') {
                const paneTxt = (document.querySelector('#pills-business')?.innerText || document.querySelector('#pills-tabContent .tab-pane.active')?.innerText || document.body?.innerText || '');
                const readPair = (rx) => {
                  const m = paneTxt.match(rx);
                  return m?.[1] ? m[1].replace(/\s+/g, ' ').trim() : '';
                };
                if (!domAddress) {
                  domAddress = readPair(/(?:Address\s+of\s+Principal\s+Place\s+of\s+Business|Principal\s+Place\s+of\s+Business)\s*[:\-\n]+\s*([^\n]{8,260})/i);
                }
                if (!domStateJur) {
                  domStateJur = readPair(/State\s+Jurisdiction(?:\s+Details)?\s*[:\-\n]+\s*([^\n]{3,160})/i);
                }
                if (!domCenterJur) {
                  domCenterJur = readPair(/Cent(?:re|er|ral)\s+Jurisdiction(?:\s+Details)?\s*[:\-\n]+\s*([^\n]{3,160})/i);
                }
              }
              if (sel === '#pills-auth-tab') {
                // Force viewcontacts() if arrays haven't arrived yet
                if (sc && !sc.promotorpartnerDetl?.length && !sc.authorisedSignatoryDetl?.length) {
                  try {
                    if (typeof sc.viewcontacts === 'function') sc.viewcontacts();
                  } catch {}
                  await wait(1600);
                }

                // Also call /services/auth/profile/contacts directly from within My Profile if still missing
                let directContacts = null;
                if (!sc?.promotorpartnerDetl?.length && !sc?.authorisedSignatoryDetl?.length) {
                  directContacts = await callProfilePost('/services/auth/profile/contacts');
                }

                // Expand Promoter & Signatory accordions (exclude external Tax Professional CA tab)
                document
                  .querySelectorAll('a[href="#collapsePromoter"], a[href="#collapseAuthSign"]')
                  .forEach((acc) => {
                    try { acc.click(); } catch {}
                  });
                await wait(1100);

                const isValidDomName = (raw) => {
                  const s = String(raw || '').replace(/\s+/g, ' ').trim();
                  if (!s || s.length < 2) return false;
                  if (/\d{4,}|@/.test(s)) return false;
                  if (!/[A-Za-z]{2,}/.test(s)) return false;
                  if (/^(?:na|n\/a|nil|none|not\s*applicable|not\s*available|no\s*(?:data|records?)|name|mobile(?:\s*no\.?|\s*number)?|email(?:\s*(?:id|address))?|address(?:\s*details)?|proprietor|partner|director|authori[sz]ed\s*signatory)$/i.test(s)) {
                    return false;
                  }
                  return true;
                };

                const pushTupleArr = (arr, role) => {
                  if (!Array.isArray(arr)) return;
                  for (const item of arr) {
                    if (Array.isArray(item) && isValidDomName(item[0])) {
                      pushRow({
                        name: String(item[0] || '').trim(),
                        designation: role,
                        mobile: String(item[1] || '').trim(),
                        email: String(item[2] || '').trim(),
                        address: String(item[3] || '').trim(),
                      });
                    }
                  }
                };
                pushTupleArr(sc?.promotorpartnerDetl || directContacts?.promotorpartnerDetl, 'Partner');
                pushTupleArr(sc?.authorisedSignatoryDetl || directContacts?.authorisedSignatoryDetl, 'Authorized Signatory');

                // Scrape rendered table rows inside accordions as rock-solid backup
                const scrapeAccordionTable = (containerId, role) => {
                  document.querySelectorAll(`${containerId} table tbody tr`).forEach((tr) => {
                    const cells = Array.from(tr.querySelectorAll('td')).map((td) =>
                      (td.textContent || '').replace(/\s+/g, ' ').trim()
                    );
                    if (cells[0] && isValidDomName(cells[0])) {
                      pushRow({
                        name: cells[0],
                        designation: role,
                        mobile: cells[1] || '',
                        email: cells[2] || '',
                        address: cells[3] || '',
                      });
                    }
                  });
                };
                scrapeAccordionTable('#collapsePromoter', 'Partner');
                scrapeAccordionTable('#collapseAuthSign', 'Authorized Signatory');
              }
              tabTextBlocks.push(document.body?.innerText || '');
            } catch {}
          }

          if (!vuSnap) {
            const fallbackDetail = await callProfilePost('/services/auth/profile/detail');
            if (fallbackDetail && typeof fallbackDetail === 'object' && fallbackDetail.lgnm) {
              vuSnap = fallbackDetail;
            }
          }

          let bankRowsHere = [];
          if (!alreadyHaveBanks) {
            const bList = await callProfileGet('/services/auth/api/bank/account');
            const rawB = Array.isArray(bList)
              ? bList
              : Array.isArray(bList?.bankDetails)
                ? bList.bankDetails
                : Array.isArray(bList?.data)
                  ? bList.data
                  : [];
            for (const b of rawB) {
              if (!b || typeof b !== 'object') continue;
              const addr = String(b.brad || b.branchAddr || b.branchAddress || '').trim();
              const rawIfsc = String(b.ifsc || b.ifscCd || b.ifscCode || '').trim().toUpperCase();
              const ifscM = `${rawIfsc} ${addr}`.toUpperCase().match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/);
              bankRowsHere.push({
                accountNo: String(b.acno || b.accNo || b.accountNo || '').trim(),
                bankName: String(b.bknm || b.bnknm || b.bankName || '').trim(),
                ifsc: ifscM?.[1] || rawIfsc,
                branchAddress: addr,
                status: String(b.bankStatus || b.status || '').trim(),
              });
            }
          }

          // REG-06 PDF download from inside My Profile: exact `viewuserctrl1.1.js` rcdownload() API first!
          window.__clientifyPdfResult = null;
          const toDataUrl = (blob) =>
            new Promise((resolve) => {
              const fr = new FileReader();
              fr.onloadend = () => resolve(fr.result || '');
              fr.readAsDataURL(blob);
            });
          const inspectBlob = async (blob, nameHint) => {
            try {
              if (!blob || blob.size < 400) return;
              const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
              if (String.fromCharCode(...head) === '%PDF' || /pdf/i.test(blob.type || '')) {
                const dataUrl = await toDataUrl(blob);
                if (typeof dataUrl === 'string' && dataUrl.startsWith('data:')) {
                  window.__clientifyPdfResult = {
                    base64: dataUrl.replace(/^data:[^;]+;/, 'data:application/pdf;'),
                    fileName: nameHint || 'GST_REG06_Certificate.pdf',
                  };
                }
              }
            } catch {}
          };

          if (!alreadyHavePdf) {
            try {
              const certMeta = await callProfileGet('/services/auth/api/get/regcert');
              if (certMeta?.docid && certMeta?.applnId) {
                const docUrl = `/document/${encodeURIComponent(certMeta.docid)}/${encodeURIComponent(certMeta.applnId)}`;
                const docResp = await fetch(docUrl, { credentials: 'include' });
                if (docResp.ok) {
                  const cd = docResp.headers.get('content-disposition') || '';
                  const fn =
                    cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i)?.[1] ||
                    `${vuSnap?.gstin || 'GST'}_REG06.pdf`;
                  await inspectBlob(await docResp.blob(), fn);
                }
              }
            } catch {}
          }

          // Fallback DOM rcdownload click + interception hooks only if direct /services/auth/api/get/regcert didn't already get PDF
          if (!alreadyHavePdf && !window.__clientifyPdfResult) {
            if (!window.__clientifyHooksInstalled) {
              window.__clientifyHooksInstalled = true;
              const origCreateObj = URL.createObjectURL.bind(URL);
              URL.createObjectURL = function (obj) {
                if (obj instanceof Blob) inspectBlob(obj, 'GST_REG06_Certificate.pdf');
                return origCreateObj(obj);
              };

              const origFormSubmit = HTMLFormElement.prototype.submit;
              HTMLFormElement.prototype.submit = function () {
                try {
                  const action = this.getAttribute('action') || window.location.href;
                  const method = (this.getAttribute('method') || 'GET').toUpperCase();
                  if (/cert|rcdownload|pdf|download|reg|services|document/i.test(action)) {
                    const fd = new FormData(this);
                    const opts = { method, credentials: 'include' };
                    let fetchUrl = action;
                    if (method === 'GET') {
                      const qs = new URLSearchParams(fd).toString();
                      if (qs) fetchUrl += (fetchUrl.includes('?') ? '&' : '?') + qs;
                    } else {
                      opts.body = new URLSearchParams(fd);
                    }
                    fetch(fetchUrl, opts)
                      .then(async (r) => {
                        const cd = r.headers.get('content-disposition') || '';
                        const fn =
                          cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i)?.[1] || 'GST_REG06_Certificate.pdf';
                        const b = await r.blob();
                        await inspectBlob(b, fn);
                      })
                      .catch(() => {});
                    return;
                  }
                } catch {}
                return origFormSubmit.apply(this, arguments);
              };

              const origOpen = window.open;
              window.open = function (url) {
                if (typeof url === 'string' && /cert|rcdownload|pdf|download|reg|document/i.test(url)) {
                  fetch(url, { credentials: 'include' })
                    .then((r) => r.blob())
                    .then((b) => inspectBlob(b, 'GST_REG06_Certificate.pdf'))
                    .catch(() => {});
                  return null;
                }
                return origOpen.apply(this, arguments);
              };

              const origAnchorClick = HTMLAnchorElement.prototype.click;
              HTMLAnchorElement.prototype.click = function () {
                try {
                  const href = this.getAttribute('href') || '';
                  if (href && (href.startsWith('blob:') || /rcdownload|cert|reg06|download|document/i.test(href))) {
                    fetch(href, { credentials: 'include' })
                      .then((r) => r.blob())
                      .then((b) => inspectBlob(b, this.getAttribute('download') || 'GST_REG06_Certificate.pdf'))
                      .catch(() => {});
                  }
                } catch {}
                return origAnchorClick.apply(this, arguments);
              };
            }

            await wait(800);
            const rcEl =
              document.querySelector('[data-ng-click*="rcdownload"]') ||
              document.querySelector('[ng-click*="rcdownload"]') ||
              Array.from(document.querySelectorAll('a, button')).find((a) =>
                /registration\s*certificate|download\s*certificate/i.test(a.textContent || '')
              );
            if (rcEl) {
              rcEl.click();
              const w = Date.now();
              while (!window.__clientifyPdfResult && Date.now() - w < 6000) {
                await wait(350);
              }
            }
          }

          return {
            blocked: false,
            profileText: tabTextBlocks.join('\n\n'),
            viewUser: vuSnap,
            address: domAddress,
            rawStateJurisdiction: domStateJur,
            rawCentreJurisdiction: domCenterJur,
            stakeholders: rowsFound,
            bankRows: bankRowsHere,
            pdf: window.__clientifyPdfResult,
          };
        },
        [Boolean(reg06Pdf?.base64), Boolean(directApiResult?.bankRows?.length)]
      );

      if (spaProfile?.blocked) {
        stepWarnings.push('My Profile view blocked; kept direct API profile details.');
      } else if (spaProfile) {
        if (spaProfile.profileText) profileDomText = spaProfile.profileText;
        if (spaProfile.viewUser) {
          domViewUser = {
            ...(domViewUser || {}),
            ...spaProfile.viewUser,
            stj: domViewUser?.stj || spaProfile.viewUser.stj || spaProfile.rawStateJurisdiction || '',
            ctj: domViewUser?.ctj || spaProfile.viewUser.ctj || spaProfile.rawCentreJurisdiction || '',
            pradr: domViewUser?.pradr || spaProfile.viewUser.pradr || null,
          };
        }
        if (spaProfile.address) {
          profileDomAddress = spaProfile.address;
          if (domViewUser && !domViewUser.pradr) domViewUser.pradr = spaProfile.address;
        }
        if (Array.isArray(spaProfile.stakeholders)) domStakeholders = spaProfile.stakeholders;
        if (Array.isArray(spaProfile.bankRows) && spaProfile.bankRows.length > 0) {
          extraBankRows = spaProfile.bankRows;
        }
        if (!reg06Pdf?.base64 && spaProfile.pdf?.base64) reg06Pdf = spaProfile.pdf;
      }

      // If rcdownload triggered a Chrome download OR popup tab rather than JS Blob, fetch those PDF bytes calmly!
      if (!reg06Pdf?.base64) {
        const dlWaitStart = Date.now();
        while (!capturedDownloadUrl && !openedPopupTabId && Date.now() - dlWaitStart < 5500) {
          await sleep(350);
        }

        if (openedPopupTabId && !capturedDownloadUrl) {
          await waitForTabComplete(openedPopupTabId, 12000).catch(() => {});
          const popupTab = await chrome.tabs.get(openedPopupTabId).catch(() => null);
          if (popupTab?.url && /^https?:\/\//i.test(popupTab.url)) {
            capturedDownloadUrl = popupTab.url;
          }
        }

        if (capturedDownloadUrl && !capturedDownloadUrl.startsWith('blob:')) {
          reg06Pdf = await execMain(
            gstTabId,
            async (dlUrl, fnHint) => {
              try {
                const r = await fetch(dlUrl, { credentials: 'include' });
                if (!r.ok) return null;
                const b = await r.blob();
                if (!b || b.size < 400) return null;
                const head = new Uint8Array(await b.slice(0, 4).arrayBuffer());
                if (String.fromCharCode(...head) !== '%PDF' && !/pdf/i.test(b.type || '')) return null;
                const dataUrl = await new Promise((resolve) => {
                  const fr = new FileReader();
                  fr.onloadend = () => resolve(fr.result || '');
                  fr.readAsDataURL(b);
                });
                return typeof dataUrl === 'string' && dataUrl.startsWith('data:')
                  ? { base64: dataUrl.replace(/^data:[^;]+;/, 'data:application/pdf;'), fileName: fnHint }
                  : null;
              } catch {
                return null;
              }
            },
            [capturedDownloadUrl, capturedDownloadFilename]
          ).catch(() => null);
        }

        if (openedPopupTabId) {
          await chrome.tabs.remove(openedPopupTabId).catch(() => {});
        }
      }
    } catch {
      stepWarnings.push('Could not extract REG-06 PDF automatically.');
    } finally {
      chrome.downloads.onCreated.removeListener(onDownloadCreated);
      chrome.tabs.onCreated.removeListener(onPopupCreated);
    }

    // Fallback Bank Page Navigation via My Profile / Menu Link if API bank list didn't return rows
    if (!directApiResult?.bankRows?.length && !extraBankRows.length) {
      try {
        await progress('Step 3/4: Checking Bank Account Status calmly...');
        await navigateViaMenuOrAssign(
          gstTabId,
          ['/services/auth/bankaccvalidstatus', 'Bank Account Status'],
          'https://services.gst.gov.in/services/auth/bankaccvalidstatus',
          24000
        );
        await sleep(2200);
        const bankSpa = await execMain(gstTabId, async () => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          await wait(1200);
          const rows = [];
          try {
            const tbl = document.querySelector('table');
            const sc = tbl && window.angular ? window.angular.element(tbl).scope() : null;
            if (Array.isArray(sc?.bankDetails)) {
              for (const b of sc.bankDetails) {
                const addr = String(b.brad || '').trim();
                const ifscM = addr.toUpperCase().match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/);
                rows.push({
                  accountNo: String(b.acno || '').trim(),
                  bankName: String(b.bknm || '').trim(),
                  ifsc: ifscM?.[1] || '',
                  branchAddress: addr,
                  status: String(b.bankStatus || '').trim(),
                });
              }
            }
            if (rows.length === 0) {
              document.querySelectorAll('table tbody tr').forEach((tr) => {
                const cells = Array.from(tr.querySelectorAll('td')).map((td) =>
                  (td.textContent || '').replace(/\s+/g, ' ').trim()
                );
                const rowText = cells.join(' ');
                const ifscM = rowText.toUpperCase().match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/);
                const accCell = cells.find((c) => /^\d{6,20}$/.test(c.replace(/\s+/g, '')));
                if (accCell || ifscM) {
                  rows.push({
                    accountNo: (accCell || '').replace(/\s+/g, ''),
                    bankName: cells.find((c) => /bank/i.test(c) && !ifscM?.[0]?.includes(c)) || '',
                    ifsc: ifscM?.[1] || '',
                    branchAddress: rowText,
                    status: 'S',
                  });
                }
              });
            }
          } catch {}
          return rows;
        });
        if (Array.isArray(bankSpa) && bankSpa.length > 0) extraBankRows = bankSpa;
      } catch {}
    }

    // STAGE 3 (Step-by-Step): Dashboard -> File Returns (Scheme History Table + Current Period Monthly/Quarterly)
    // followed by Services -> Returns -> Opt-in for Quarterly Return (Regular Monthly vs Quarterly QRMP history).
    // NEVER loops through every FY on View Filed Returns (efiledReturns) and NEVER jumps directly to raw URLs.
    const returnsExtract = { returnRows: Array.isArray(directApiResult?.dashReturns) ? directApiResult.dashReturns : [] };
    let preferenceHistory = [];
    let dashboardTextBlocks = [];
    let dashboardSchemeHistory = [];
    let activeFilingFreq;
    let activeSchemeFromDashboard = '';
    let detectedGstinFromDash = '';

    try {
      await progress('Step 4/5: Opening File Returns for Scheme Table & Current Period...');
      // If Services -> Returns -> Returns Dashboard is directly in navbar (e.g. on My Profile), use it directly without extra Dashboard hop;
      // on Dashboard, click RETURN DASHBOARD button directly.
      const onHomeDash = await execMain(
        gstTabId,
        () => /^https:\/\/services\.gst\.gov\.in\/services\/auth\/fowelcome/i.test(window.location.href)
      ).catch(() => false);

      let openedFileReturns = false;
      if (onHomeDash) {
        const clickedDashBtn = await execMain(gstTabId, async () => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          document.querySelectorAll('.modal.in button.close, .modal.show button.close, .modal [data-dismiss="modal"]').forEach((b) => {
            try { b.click(); } catch {}
          });
          document.body?.classList?.remove('modal-open');
          document.querySelectorAll('.modal-backdrop').forEach((el) => {
            try { el.remove(); } catch {}
          });
          await wait(200);

          const dashBtn =
            document.querySelector('a[href*="returns/auth/dashboard"], button[ng-click*="returnDash" i], button[data-ng-click*="returnDash" i]') ||
            Array.from(document.querySelectorAll('button, a')).find((el) =>
              /^\s*(?:return\s*dashboard|file\s*returns?)\s*$/i.test((el.textContent || '').replace(/\s+/g, ' ').trim())
            );
          if (dashBtn && !dashBtn.closest('.disabled') && !dashBtn.classList.contains('disabledanchor')) {
            if (dashBtn.tagName === 'A') dashBtn.setAttribute('target', '_self');
            dashBtn.click();
            return true;
          }
          return false;
        }).catch(() => false);
        if (clickedDashBtn) {
          await sleep(2200);
          await waitForTabComplete(gstTabId, 26000).catch(() => {});
          openedFileReturns = true;
        }
      }

      if (!openedFileReturns) {
        openedFileReturns = await navigateViaServicesMenu(gstTabId, {
          subMenuPattern: /^\s*returns\s*$/i,
          itemPattern: /returns\s*dashboard|file\s*returns/i,
          hrefHint: 'returns/auth/dashboard',
          timeoutMs: 26000,
        });
      }
      if (!openedFileReturns) {
        await navigateInPageAndWait(gstTabId, GST_RETURNS_DASH_URL, 26000);
      }
      await sleep(1200);

      // Read File Returns screen Scheme Table ("FROM DATE | TO DATE | STATUS") + check ONLY the current pre-selected period!
      const dashCheck = await execMain(gstTabId, async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const s0 = Date.now();
        while (Date.now() - s0 < 12000) {
          const txtNow = document.body?.innerText || '';
          if (/Access\s*Denied|Request\s*Rejected|The\s+requested\s+URL\s+was\s+rejected|\/services\/login/i.test(`${window.location.href} ${txtNow}`)) {
            return { blocked: true };
          }
          if (document.querySelector('select') && /Financial\s*Year|Return\s*Filing|File\s*Returns/i.test(txtNow)) {
            break;
          }
          await wait(350);
        }
        await wait(1100);

        const isBoilerplateNote = (line) =>
          /^(?:\*{0,2}\s*please\s*note|for\s+example\s*:)/i.test(line) ||
          /\b(?:for\s+example\s*:|while\s+uploading\s+invoice|invoice\s+date\s+should\s+be|penal\s+action|if\s+the\s+taxpayer\s+was\s+regular\s+from|after\s+selecting\s+august\s+month|the\s+taxpayer\s+is\s+required\s+to\s+file\s+gstr3b)\b/i.test(line);

        const bodyTxt = document.body?.innerText || '';
        const blocked = /Access\s*Denied|Request\s*Rejected|The\s+requested\s+URL\s+was\s+rejected|\/services\/login/i.test(
          `${window.location.href} ${bodyTxt}`
        );
        if (blocked) return { blocked: true };

        let detectedGstin = '';
        const gstinM = bodyTxt.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/);
        if (gstinM) detectedGstin = gstinM[1];

        const dashLinesSet = new Set();
        const pushTextLine = (raw) => {
          const cleaned = String(raw || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
          if (!cleaned || cleaned.length < 6 || cleaned.length > 500) return;
          if (isBoilerplateNote(cleaned)) return;
          if (
            /\b(?:Composition|Regular|CMP-?0?[248]|GSTR-?[134]|QRMP|Opted|Withdraw|Effective|w\.e\.f|Return\s+Filing\s+Preference|Taxpayer\s+Type|Converted|Scheme)\b/i.test(
              cleaned
            ) &&
            /(?:\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s*,?\s*\d{4}|20\d{2}\s*[-–]\s*\d{2,4}|\bQ[1-4]\b|Regular|Composition)/i.test(
              cleaned
            )
          ) {
            dashLinesSet.add(cleaned);
          }
        };

        const tableSchemeRows = [];
        const container =
          document.querySelector('.content-pane, [data-ng-view], [ng-view], main') || document.body;
        if (container) {
          container.querySelectorAll('table tr').forEach((tr) => {
            const cells = Array.from(tr.querySelectorAll('th, td'))
              .map((c) => (c.textContent || '').replace(/\s+/g, ' ').trim())
              .filter(Boolean);
            if (cells.length >= 2) {
              const joinedRow = cells.join(' | ');
              pushTextLine(joinedRow);
              const rowDates = joinedRow.match(/\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{4})\b/g) || [];
              const hasComp = /\bComposition\b/i.test(joinedRow);
              const hasReg = /\bRegular\b/i.test(joinedRow);
              if (rowDates.length >= 1 && (hasComp || hasReg) && !isBoilerplateNote(joinedRow)) {
                const isComp = hasComp && !hasReg;
                const explicitQ = /\b(?:qrmp|quarterly)\b/i.test(joinedRow);
                const explicitM = /\bmonthly\b/i.test(joinedRow);
                tableSchemeRows.push({
                  regType: isComp ? 'Composition' : 'Regular',
                  filingFreq: isComp ? 'Quarterly' : (explicitQ ? 'Quarterly' : 'Monthly'),
                  rawStart: rowDates[0],
                  rawEnd: rowDates[1] || '',
                  freqUnspecified: !isComp && !explicitQ && !explicitM,
                  priority: isComp || explicitQ || explicitM ? 4 : 3,
                });
              }
            }
          });
          container
            .querySelectorAll('.alert, .alert-info, .alert-warning, .panel, .card, p, li, div, span')
            .forEach((el) => {
              if (el.children.length <= 4 && !el.querySelector('select')) {
                pushTextLine(el.innerText || '');
              }
            });
          (container.innerText || '')
            .split(/\r?\n/)
            .forEach((l) => pushTextLine(l));
        }

        // Deep-walk Angular scopes for structured scheme items (skip static help objects)
        const scopeSchemeItems = [];
        if (window.angular) {
          try {
            const visited = new Set();
            const queue = [];
            document
              .querySelectorAll('[data-ng-view], [ng-view], .content-pane, [ng-controller], [data-ng-controller]')
              .forEach((el) => {
                try {
                  const s = window.angular.element(el).scope();
                  if (s) queue.push(s);
                } catch {}
              });
            try {
              const rs = window.angular.element(document.body).injector()?.get?.('$rootScope');
              if (rs) queue.push(rs);
            } catch {}

            const walkVal = (val, depth) => {
              if (!val || depth > 4) return;
              if (typeof val === 'string') {
                pushTextLine(val);
                return;
              }
              if (Array.isArray(val)) {
                if (val.length <= 40) {
                  for (const item of val) walkVal(item, depth + 1);
                }
                return;
              }
              if (typeof val === 'object') {
                if (visited.has(val)) return;
                visited.add(val);
                const startRaw = val.frmDt || val.fromDt || val.fromDate || val.startDate || val.stDt || val.effDt || val.wefDt || val.optInDt || '';
                const endRaw = val.toDt || val.toDate || val.endDate || val.optOutDt || val.withdrawalDt || '';
                const typeRaw = String(val.regType || val.taxpayerType || val.tpType || val.scheme || val.dty || val.statusDesc || '').trim();
                if (startRaw && typeRaw && /comp|reg/i.test(typeRaw)) {
                  const isComp = /comp/i.test(typeRaw);
                  const freqHint = String(val.freq || val.preference || typeRaw);
                  const hasExpFreq = /\b(?:qrmp|qtr|quarter|monthly)\b/i.test(freqHint);
                  scopeSchemeItems.push({
                    regType: isComp ? 'Composition' : 'Regular',
                    filingFreq: isComp ? 'Quarterly' : (/qrmp|qtr|quarter/i.test(freqHint) ? 'Quarterly' : 'Monthly'),
                    rawStart: startRaw,
                    rawEnd: endRaw,
                    freqUnspecified: !isComp && !hasExpFreq,
                    priority: isComp || hasExpFreq ? 4 : 3,
                  });
                }
                const keys = Object.keys(val).filter((k) => !k.startsWith('$') && !/note|help|example/i.test(k)).slice(0, 35);
                for (const k of keys) {
                  try { walkVal(val[k], depth + 1); } catch {}
                }
              }
            };

            let scSteps = 0;
            while (queue.length > 0 && scSteps < 20) {
              const sc = queue.shift();
              if (!sc || visited.has(sc)) continue;
              visited.add(sc);
              scSteps++;
              const keys = Object.keys(sc).filter((k) => !k.startsWith('$') && k !== 'this' && k !== 'constructor' && !/note|help|example/i.test(k));
              for (const k of keys) {
                try { walkVal(sc[k], 0); } catch {}
              }
              if (sc.$$childHead) {
                let ch = sc.$$childHead;
                while (ch) {
                  queue.push(ch);
                  ch = ch.$$nextSibling;
                }
              }
            }
          } catch {}
        }

        // Click SEARCH ONLY ONCE for the CURRENT period already pre-selected (NEVER cycle all FYs!)
        const findDashSelect = (labelRx, selList, posIdx) => {
          for (const s of selList) {
            const el = document.querySelector(s);
            if (el && el.tagName === 'SELECT') return el;
          }
          for (const lbl of Array.from(document.querySelectorAll('label'))) {
            if (!labelRx.test((lbl.textContent || '').trim())) continue;
            const fid = lbl.getAttribute('for');
            if (fid) {
              const t = document.getElementById(fid);
              if (t && t.tagName === 'SELECT') return t;
            }
            const box = lbl.closest('.form-group, .row, div') || lbl.parentElement;
            const sEl = box?.querySelector('select');
            if (sEl) return sEl;
          }
          const allSelects = Array.from(document.querySelectorAll('.content-pane select, [data-ng-view] select, [ng-view] select, form select'));
          return allSelects[posIdx] || null;
        };

        const searchBtn =
          document.querySelector('button[type="submit"], button[data-ng-click*="search" i], button[ng-click*="search" i]') ||
          Array.from(document.querySelectorAll('button')).find((b) => /^\s*search\s*$/i.test(b.textContent || ''));
        if (searchBtn) {
          try { searchBtn.click(); } catch {}
          await wait(1600);
        }

        const pSel = findDashSelect(/period|month/i, ['select[name="month"]', 'select[name="mon"]', 'select[name="period"]', 'select[data-ng-model*="month" i]', 'select[data-ng-model*="period" i]', '#month'], 2);
        const selectedPeriodLabel = pSel && pSel.selectedIndex >= 0 ? (pSel.options[pSel.selectedIndex]?.textContent || '').trim() : '';
        const periodOptsText = pSel ? Array.from(pSel.options).map((o) => (o.textContent || '').trim()).join(' ') : '';

        const scopeTypes = [];
        if (window.angular) {
          try {
            document.querySelectorAll('[data-ng-view], [ng-view], .content-pane, [ng-controller], [data-ng-controller]').forEach((el) => {
              const sc = window.angular.element(el).scope();
              if (Array.isArray(sc?.responseArray)) {
                for (const r of sc.responseArray) {
                  if (r && (r.rtntype || r.returnType)) scopeTypes.push(String(r.rtntype || r.returnType));
                }
              }
            });
          } catch {}
        }
        const tileText = Array.from(
          document.querySelectorAll('.content-pane .box, .content-pane .panel, .content-pane .card, [data-ng-repeat*="responseArray"], [ng-repeat*="responseArray"]')
        )
          .map((el) => el.innerText || '')
          .join(' ');
        const currentTileSource = `${scopeTypes.join(' ')} ${tileText}`;

        let currentScheme = '';
        let freq;
        if (/\b(?:CMP-?0?8|GSTR-?4)\b/i.test(currentTileSource) && !/\bGSTR-?3B\b/i.test(currentTileSource)) {
          currentScheme = 'Composition';
          freq = 'Quarterly';
        } else if (/\b(?:GSTR-?1|GSTR-?3B|IFF)\b/i.test(currentTileSource)) {
          currentScheme = 'Regular';
          if (/\bQuarterly\s*\(?QRMP\)?|\bIFF\b|Apr-Jun|Jul-Sep|Oct-Dec|Jan-Mar|Quarter\s*[1-4]/i.test(`${currentTileSource} ${selectedPeriodLabel}`)) {
            freq = 'Quarterly';
          } else {
            freq = 'Monthly';
          }
        } else if (/\b(?:Apr-Jun|Jul-Sep|Oct-Dec|Jan-Mar|Quarter\s*[1-4])\b/i.test(selectedPeriodLabel)) {
          freq = 'Quarterly';
        } else if (/\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\b/i.test(`${selectedPeriodLabel} ${periodOptsText}`)) {
          freq = 'Monthly';
        }

        return {
          blocked: false,
          freq,
          currentScheme,
          detectedGstin,
          dashTexts: Array.from(dashLinesSet),
          scopeSchemeItems: [...tableSchemeRows, ...scopeSchemeItems],
        };
      }).catch(() => ({ blocked: true }));

      if (dashCheck?.blocked) {
        stepWarnings.push('File Returns screen showed Request Rejected / Access Denied; Profile, Bank & REG-06 preserved.');
      } else {
        activeFilingFreq = dashCheck?.freq;
        activeSchemeFromDashboard = dashCheck?.currentScheme || '';
        if (dashCheck?.detectedGstin) detectedGstinFromDash = dashCheck.detectedGstin;
        if (Array.isArray(dashCheck?.dashTexts)) dashboardTextBlocks.push(...dashCheck.dashTexts);
        if (Array.isArray(dashCheck?.scopeSchemeItems)) dashboardSchemeHistory.push(...dashCheck.scopeSchemeItems);

        const toIsoDateQuick = (raw) => {
          const dmy = String(raw || '').trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
          if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
          const ymd = String(raw || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
          return ymd ? `${ymd[1]}-${ymd[2]}-${ymd[3]}` : '';
        };
        const toIndianFyStartYear = (iso) => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || '')) return 0;
          const y = parseInt(iso.slice(0, 4), 10);
          const m = parseInt(iso.slice(5, 7), 10);
          return m >= 4 ? y : y - 1;
        };

        const knownCompSpans = dashboardSchemeHistory
          .filter((s) => s?.regType === 'Composition' && s?.rawStart)
          .map((s) => ({
            start: toIsoDateQuick(s.rawStart),
            end: toIsoDateQuick(s.rawEnd) || '',
          }))
          .filter((s) => s.start);

        const regularStartsIso = dashboardSchemeHistory
          .filter((s) => s?.regType === 'Regular' && s?.rawStart)
          .filter((s) => {
            const endIso = toIsoDateQuick(s.rawEnd);
            return !endIso || endIso >= '2021-01-01';
          })
          .map((s) => toIsoDateQuick(s.rawStart))
          .filter(Boolean)
          .sort();

        const hasAnyRegularSince2020 = Boolean(
          regularStartsIso.length > 0 ||
          activeSchemeFromDashboard === 'Regular' ||
          /regular/i.test(String(domViewUser?.dty || ''))
        );

        // Step-by-step: Services -> Returns -> Opt-in for Quarterly Return (ONLY if entity had Regular period(s) >= FY 2020-21)
        if (hasAnyRegularSince2020) {
          await progress('Step 4/5: Opening Services -> Returns -> Opt-in for Quarterly Return for Monthly vs Quarterly timeline...');
          const openedOptIn = await navigateViaServicesMenu(gstTabId, {
            subMenuPattern: /^\s*returns\s*$/i,
            itemPattern: /opt[-\s]*in\s+(?:for\s+)?quarterly\s+return/i,
            hrefHint: 'optin',
            timeoutMs: 24000,
          });

          if (openedOptIn) {
            await sleep(1400);
            const nowDt = new Date();
            const curFyStartYr = nowDt.getMonth() + 1 >= 4 ? nowDt.getFullYear() : nowDt.getFullYear() - 1;
            const regStartFyFromTable = regularStartsIso[0] ? toIndianFyStartYear(regularStartsIso[0]) : 0;
            const regDtFy = toIndianFyStartYear(toIsoDateQuick(domViewUser?.rgdt || fallbackInput?.regDate || ''));
            const minOptInFyYr = Math.max(2020, regStartFyFromTable || regDtFy || 2020);

            const optInRes = await execMain(
              gstTabId,
              async (minYr, maxYr) => {
                const wait = (ms) => new Promise((r) => setTimeout(r, ms));
                const s0 = Date.now();
                while (Date.now() - s0 < 11000) {
                  const txtNow = document.body?.innerText || '';
                  if (/Access\s*Denied|Request\s*Rejected|The\s+requested\s+URL\s+was\s+rejected|\/services\/login/i.test(`${window.location.href} ${txtNow}`)) {
                    return { blocked: true, entries: [], mandatoryMonthly: false };
                  }
                  if (
                    document.querySelector('select') ||
                    /Opt-?in\s+for\s+Quarterly|Selected\s+Frequency|Aggregate\s+Annual\s+Turnover/i.test(txtNow)
                  ) {
                    break;
                  }
                  await wait(350);
                }
                await wait(900);

                const bodyTxt = document.body?.innerText || '';
                if (/Access\s*Denied|Request\s*Rejected|The\s+requested\s+URL\s+was\s+rejected|\/services\/login/i.test(`${window.location.href} ${bodyTxt}`)) {
                  return { blocked: true, entries: [], mandatoryMonthly: false };
                }

                // Install non-invasive XHR/Fetch capture while UI Search runs
                if (!window.__clientifyOptInHooked) {
                  window.__clientifyOptInHooked = true;
                  window.__clientifyOptInCaptures = [];
                  const pushCap = (d) => {
                    try { if (d && typeof d === 'object') window.__clientifyOptInCaptures.push(d); } catch {}
                  };
                  const oOpen = XMLHttpRequest.prototype.open;
                  XMLHttpRequest.prototype.open = function (_m, u) {
                    try { this.__cOptU = String(u || ''); } catch {}
                    return oOpen.apply(this, arguments);
                  };
                  const oSend = XMLHttpRequest.prototype.send;
                  XMLHttpRequest.prototype.send = function () {
                    this.addEventListener('load', () => {
                      try {
                        if (/getfydtls|optin|qrmp|pref/i.test(this.__cOptU || '') && this.responseText?.trim().startsWith('{')) {
                          pushCap(JSON.parse(this.responseText));
                        }
                      } catch {}
                    });
                    return oSend.apply(this, arguments);
                  };
                  const oFetch = window.fetch;
                  window.fetch = async function () {
                    const r = await oFetch.apply(this, arguments);
                    try {
                      const u = typeof arguments[0] === 'string' ? arguments[0] : arguments[0]?.url || '';
                      if (/getfydtls|optin|qrmp|pref/i.test(u) && r.ok && (r.headers.get('content-type') || '').includes('json')) {
                        r.clone().json().then(pushCap).catch(() => {});
                      }
                    } catch {}
                    return r;
                  };
                }

                const mandatoryMonthly = /turnover\s+(?:is\s+)?(?:more|greater)\s+than\s+5|above\s*5\s*cr|not\s+eligible\s+for\s+quarterly|exceeds?\s+5\s*cr/i.test(
                  bodyTxt
                );

                const qMap = {
                  q1: { startMonth: 4, endMonth: 6, endDay: 30, yOff: 0 },
                  q2: { startMonth: 7, endMonth: 9, endDay: 30, yOff: 0 },
                  q3: { startMonth: 10, endMonth: 12, endDay: 31, yOff: 0 },
                  q4: { startMonth: 1, endMonth: 3, endDay: 31, yOff: 1 },
                };

                const nowLocal = new Date();
                const todayIso = `${nowLocal.getFullYear()}-${String(nowLocal.getMonth() + 1).padStart(2, '0')}-${String(nowLocal.getDate()).padStart(2, '0')}`;

                const normQuarterBucket = (qRaw) => {
                  const lk = String(qRaw || '').toLowerCase();
                  if (lk.includes('apr') || lk.includes('q1') || lk.includes('quarter 1') || /^06/.test(lk)) return 'q1';
                  if (lk.includes('jul') || lk.includes('q2') || lk.includes('quarter 2') || /^09/.test(lk)) return 'q2';
                  if (lk.includes('oct') || lk.includes('q3') || lk.includes('quarter 3') || /^12/.test(lk)) return 'q3';
                  if (lk.includes('jan') || lk.includes('q4') || lk.includes('quarter 4') || /^03/.test(lk)) return 'q4';
                  return '';
                };

                const entries = [];
                const seenQ = new Set();
                const pushQuarterPref = (fyStartYr, qKeyRaw, freqStr, isEditableOption = false) => {
                  // Only keep blocked/locked periods! Skip any quarter currently open for selection (e.g. next upcoming quarter).
                  if (isEditableOption) return;
                  const fNorm = String(freqStr || '').trim().toUpperCase();
                  if (!fNorm || /^N\/?A$|^NONE$/i.test(fNorm)) return;
                  const isQ = /^Q|QUARTER/i.test(fNorm);
                  const isM = /^M|MONTH/i.test(fNorm);
                  if (!isQ && !isM) return;

                  const qBucket = normQuarterBucket(qKeyRaw);
                  const def = qBucket ? qMap[qBucket] : null;
                  if (!def) return;
                  const yr = fyStartYr + def.yOff;
                  // QRMP Monthly vs Quarterly opt-in applies from Q4 FY 2020-21 (Jan 2021) onwards
                  if (yr < 2021) return;
                  const startDate = `${yr}-${String(def.startMonth).padStart(2, '0')}-01`;
                  const endDate = `${yr}-${String(def.endMonth).padStart(2, '0')}-${String(def.endDay).padStart(2, '0')}`;
                  // Ignore future quarters that have not even started yet
                  if (startDate > todayIso) return;
                  if (seenQ.has(startDate)) return;
                  seenQ.add(startDate);
                  entries.push({
                    regType: 'Regular',
                    filingFreq: isQ ? 'Quarterly' : 'Monthly',
                    startDate,
                    endDate,
                    priority: 5,
                    fromOptIn: true,
                  });
                };

                const extractTableAndScopeForFy = (fyStartYr, capOffset) => {
                  const rowEditableByBucket = {};
                  // 1) Read rendered Opt-in table rows cleanly — ONLY record locked/blocked rows, NEVER open/selectable option rows
                  document.querySelectorAll('table tbody tr').forEach((tr) => {
                    const cells = Array.from(tr.querySelectorAll('td')).map((td) =>
                      (td.textContent || '').replace(/\s+/g, ' ').trim()
                    );
                    const rowTxt = cells.join(' | ');
                    const qCell =
                      cells.find((c) => /apr|jul|oct|jan|q[1-4]|quarter\s*[1-4]/i.test(c)) || '';
                    if (!qCell) return;
                    const qBucket = normQuarterBucket(qCell);

                    // Detect if this row is unlocked / editable for selection (radio/checkbox/select/button NOT disabled)
                    const rowControls = Array.from(tr.querySelectorAll('input[type="radio"], input[type="checkbox"], select'));
                    const hasEnabledControl = rowControls.some(
                      (c) => !c.disabled && !c.hasAttribute('disabled') && !c.readOnly && !c.closest('[disabled], .disabled')
                    );
                    const hasActionBtn = Array.from(tr.querySelectorAll('button, a.btn')).some(
                      (b) => !b.disabled && !b.hasAttribute('disabled') && /save|opt|submit|select/i.test(b.textContent || '')
                    );
                    const isEditableRow = (rowControls.length > 0 && hasEnabledControl) || hasActionBtn;
                    if (qBucket && isEditableRow) {
                      rowEditableByBucket[qBucket] = true;
                      return;
                    }

                    let detectedFreq = '';
                    const checkedRadio = tr.querySelector('input[type="radio"]:checked, input[type="checkbox"]:checked');
                    if (checkedRadio) {
                      const radioCtx = `${checkedRadio.value || ''} ${checkedRadio.closest('label, td')?.textContent || ''}`;
                      if (/quarter/i.test(radioCtx)) detectedFreq = 'Quarterly';
                      else if (/month/i.test(radioCtx)) detectedFreq = 'Monthly';
                    }
                    if (!detectedFreq) {
                      const rowSel = tr.querySelector('select');
                      if (rowSel && rowSel.selectedIndex >= 0) {
                        const selTxt = rowSel.options[rowSel.selectedIndex]?.textContent || '';
                        if (/quarter/i.test(selTxt)) detectedFreq = 'Quarterly';
                        else if (/month/i.test(selTxt)) detectedFreq = 'Monthly';
                      }
                    }
                    if (!detectedFreq) {
                      const exactFreqCell = cells.find((c) => /^\s*(?:Monthly|Quarterly)\s*$/i.test(c));
                      if (exactFreqCell) detectedFreq = exactFreqCell;
                    }
                    if (!detectedFreq && /\bnot\s+applicable\b|\bna\b/i.test(rowTxt)) return;
                    if (!detectedFreq && window.angular) {
                      try {
                        const rSc = window.angular.element(tr).scope();
                        for (const val of Object.values(rSc || {})) {
                          if (val && typeof val === 'object' && !Array.isArray(val)) {
                            const f = String(val.preference || val.profile || val.freq || val.selFreq || val.currOpt || '').trim();
                            if (/^m|^q|month|quarter/i.test(f)) {
                              detectedFreq = f;
                              break;
                            }
                          }
                        }
                      } catch {}
                    }
                    if (detectedFreq) pushQuarterPref(fyStartYr, qCell, detectedFreq, isEditableRow);
                  });

                  // 2) Read captured XHR payloads triggered by Search button (still enforcing locked-only & <= todayIso!)
                  const caps = (window.__clientifyOptInCaptures || []).slice(capOffset);
                  for (const cap of caps) {
                    const qRaw = cap?.data?.quarters || cap?.quarters || cap?.data?.fyDtls?.[0]?.quarters;
                    const pairs = Array.isArray(qRaw)
                      ? qRaw.map((qv) => [String(qv?.qtr || qv?.quarter || qv?.rtnPrd || qv?.period || ''), qv])
                      : qRaw && typeof qRaw === 'object'
                        ? Object.entries(qRaw)
                        : [];
                    for (const [qk, qv] of pairs) {
                      const qb = normQuarterBucket(qk);
                      const isOpenInApi = typeof qv === 'object' && (
                        qv?.editable === true ||
                        qv?.isEditable === true ||
                        qv?.isEnabled === true ||
                        qv?.disabled === false ||
                        String(qv?.disabled || '').toUpperCase() === 'N'
                      );
                      if ((qb && rowEditableByBucket[qb]) || isOpenInApi) continue;
                      const pr = String(typeof qv === 'object' ? (qv?.preference || qv?.profile || qv?.freq || '') : qv);
                      const sr = String(typeof qv === 'object' ? (qv?.regType || qv?.taxpayerType || qv?.scheme || '') : '');
                      if (/comp|^c$/i.test(`${pr} ${sr}`)) continue;
                      pushQuarterPref(fyStartYr, qk, pr, false);
                    }
                  }
                };

                const fySel =
                  document.getElementById('finYr') ||
                  document.querySelector('select[data-ng-model*="fy" i], select[ng-model*="fy" i], select[data-ng-model*="yr" i], select[ng-model*="yr" i], select[name*="fy" i], select[id*="fy" i], .content-pane select, form select');
                if (fySel) {
                  const fyOpts = Array.from(fySel.options)
                    .map((opt, idx) => {
                      const label = (opt.textContent || '').trim();
                      const m = label.match(/^(20\d{2})/);
                      return { idx, label, startYr: m ? parseInt(m[1], 10) : 0 };
                    })
                    .filter((o) => o.startYr >= minYr && o.startYr <= maxYr);

                  for (const fyOpt of fyOpts) {
                    try {
                      const curSel =
                        document.getElementById('finYr') ||
                        document.querySelector('select[data-ng-model*="fy" i], select[ng-model*="fy" i], select[data-ng-model*="yr" i], select[ng-model*="yr" i], select[name*="fy" i], select[id*="fy" i], .content-pane select, form select');
                      if (!curSel) break;
                      const capIdx = window.__clientifyOptInCaptures?.length || 0;
                      curSel.selectedIndex = fyOpt.idx;
                      curSel.dispatchEvent(new Event('input', { bubbles: true }));
                      curSel.dispatchEvent(new Event('change', { bubbles: true }));
                      if (window.angular) {
                        try {
                          window.angular.element(curSel).triggerHandler('change');
                          const sc = window.angular.element(curSel).scope();
                          if (sc && !sc.$$phase && !sc.$root?.$$phase) sc.$apply();
                        } catch {}
                      }
                      await wait(450);
                      const btn =
                        document.querySelector('button[type="submit"], button[data-ng-click*="search" i], button[ng-click*="search" i]') ||
                        Array.from(document.querySelectorAll('button')).find((b) => /^\s*search\s*$/i.test(b.textContent || ''));
                      if (btn) {
                        btn.click();
                        await wait(1200);
                      }
                      extractTableAndScopeForFy(fyOpt.startYr, capIdx);
                    } catch {}
                  }
                } else {
                  extractTableAndScopeForFy(maxYr, 0);
                }

                return { blocked: false, entries, mandatoryMonthly };
              },
              [minOptInFyYr, curFyStartYr]
            ).catch(() => ({ blocked: true, entries: [] }));

            if (optInRes?.blocked) {
              stepWarnings.push('Opt-in for Quarterly Return page was blocked/rejected; kept File Returns scheme table & current period.');
            } else if (Array.isArray(optInRes?.entries) && optInRes.entries.length > 0) {
              // Clamp Opt-in quarter entries strictly outside Composition spans from File Returns
              const shiftDay = (iso, delta) => {
                const d = new Date(`${iso}T00:00:00Z`);
                if (isNaN(d.getTime())) return '';
                d.setUTCDate(d.getUTCDate() + delta);
                return d.toISOString().split('T')[0];
              };
              const clippedOptIn = [];
              for (const item of optInRes.entries) {
                let s = item.startDate;
                const e = item.endDate;
                let insideComp = false;
                for (const c of knownCompSpans) {
                  const cEnd = c.end || '9999-12-31';
                  if (s <= cEnd && e >= c.start) {
                    if (c.end) {
                      const nextStart = shiftDay(c.end, 1);
                      if (nextStart > s) s = nextStart;
                    } else {
                      insideComp = true;
                    }
                  }
                }
                if (!insideComp && s <= e) {
                  clippedOptIn.push({ ...item, startDate: s });
                }
              }
              preferenceHistory = clippedOptIn;
              if (clippedOptIn.length > 0) {
                const latestOpt = clippedOptIn[clippedOptIn.length - 1];
                activeFilingFreq = activeFilingFreq || latestOpt.filingFreq;
              }
            } else if (optInRes?.mandatoryMonthly && !activeFilingFreq) {
              activeFilingFreq = 'Monthly';
            }
          } else {
            stepWarnings.push('Could not open Opt-in for Quarterly Return menu; used File Returns current period.');
          }
        }
      }
    } catch {
      stepWarnings.push('Returns scheme check skipped; Profile, Bank & REG-06 preserved.');
    }

    // STAGE 4 (Read-Only): Fetch missing Proprietor/Partner DOB, PAN, Mobile & Email via GST Non-Core Amendment
    // Step-by-step: Dashboard -> Services -> Registration -> Amendment of Registration Non - Core Fields
    // If GST asks to go to My Saved Applications (or already has a draft), open Services -> User Services -> My Saved Applications -> Edit row -> fetch DOB & PAN cleanly!
    const preMergedPeople = [...(directApiResult?.stakeholders || []), ...domStakeholders];
    const allHaveDobAndPan =
      preMergedPeople.length > 0 && preMergedPeople.every((s) => Boolean(s?.dob && String(s.dob).trim() && s?.pan));
    let nonCoreStakeholders = [];
    if (!allHaveDobAndPan && fallbackInput?.fetchDobViaNonCore !== false) {
      try {
        await progress('Step 5/5: Opening Services -> Registration -> Non-Core Amendment for Promoter DOB & PAN...');
        await clickDashboardLinkStepByStep(gstTabId, 24000);
        await sleep(900);

        const clickedNonCore = await navigateViaServicesMenu(gstTabId, {
          subMenuPattern: /^\s*registration\s*$/i,
          itemPattern: /Amendment\s+of\s+Registration\s+Non\s*[-\s]*Core/i,
          hrefHint: 'amend/noncore',
          timeoutMs: 28000,
        });

        await sleep(1400);

        const nonCoreEntryState = await execMain(gstTabId, async () => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          // Calmly wait up to 5s for reg.gst.gov.in route OR modal prompt (never misread navbar menu text!)
          const wait0 = Date.now();
          while (Date.now() - wait0 < 5000) {
            if (/reg\.gst\.gov\.in|amend\/noncore|\/services\/auth\/savedapps/i.test(window.location.href)) break;
            const visibleModals = Array.from(document.querySelectorAll('.modal.in, .modal.show')).filter(
              (m) => m.offsetParent !== null || window.getComputedStyle(m).display !== 'none'
            );
            if (visibleModals.length > 0) break;
            await wait(350);
          }

          let hasSavedAppPrompt = /\/services\/auth\/savedapps/i.test(window.location.pathname);
          let hasExistingDraftPrompt = false;
          const savedPromptRx = /(?:go\s+to|visit|open|refer|pending\s+in|exists?\s+in|saved\s+in|complete\s+or\s+discard)\s+(?:my\s+)?saved\s*applications?|saved\s*application\s+already|draft\s+(?:application\s+)?already\s+exists/i;

          const modals = Array.from(document.querySelectorAll('.modal.in, .modal.show')).filter(
            (m) => m.offsetParent !== null || window.getComputedStyle(m).display !== 'none'
          );
          for (const m of modals) {
            const mTxt = (m.textContent || '').replace(/\s+/g, ' ').trim();
            if (savedPromptRx.test(mTxt)) {
              hasSavedAppPrompt = true;
            }
            if (/existing\s+draft|already\s+exists|saved\s+draft|already\s+initiated|draft\s+is\s+already/i.test(mTxt)) {
              hasExistingDraftPrompt = true;
            }
            const proceedBtn = Array.from(m.querySelectorAll('button, a')).find((b) =>
              /^\s*(?:yes|proceed|continue)\s*$/i.test((b.textContent || '').trim())
            );
            const okBtn = Array.from(m.querySelectorAll('button, a')).find((b) =>
              /^\s*(?:ok|close)\s*$/i.test((b.textContent || '').trim())
            );
            if (!hasSavedAppPrompt && proceedBtn) {
              try { proceedBtn.click(); } catch {}
              await wait(900);
            } else if (okBtn) {
              try { okBtn.click(); } catch {}
              await wait(500);
            }
          }

          // Check explicit alert/error banners outside navbar/header
          const alertText = Array.from(
            document.querySelectorAll('.alert-danger, .alert-warning, .err, .error, #msg, [data-ng-bind*="msg" i], [data-ng-bind*="err" i]')
          )
            .filter((el) => !el.closest('nav, header, .navbar, .dropdown-menu'))
            .map((el) => el.textContent || '')
            .join(' ');
          if (savedPromptRx.test(alertText)) {
            hasSavedAppPrompt = true;
          }

          const bodyTxt = document.body?.innerText || '';
          const href = window.location.href;
          const onNonCore = /reg\.gst\.gov\.in|amend\/noncore/i.test(href) &&
            !/Access\s*Denied|Request\s*Rejected|The\s+requested\s+URL\s+was\s+rejected/i.test(bodyTxt);
          return {
            href,
            onNonCore,
            hasSavedAppPrompt,
            hasExistingDraftPrompt,
            rejected: /Access\s*Denied|Request\s*Rejected|The\s+requested\s+URL\s+was\s+rejected/i.test(bodyTxt),
          };
        }).catch(() => ({ onNonCore: false, hasSavedAppPrompt: false, hasExistingDraftPrompt: false }));

        let openedViaSavedApps = false;
        let preExistingDraftFound = Boolean(nonCoreEntryState?.hasExistingDraftPrompt || nonCoreEntryState?.hasSavedAppPrompt);

        const openFromMySavedApplications = async () => {
          openedViaSavedApps = true;
          preExistingDraftFound = true;
          await progress('Opening Services -> User Services -> My Saved Applications to open saved Non-Core draft...');
          const alreadyOnSaved = await execMain(gstTabId, () => /\/services\/auth\/savedapps/i.test(window.location.pathname)).catch(() => false);
          const openedSavedAppsMenu = alreadyOnSaved || await navigateViaServicesMenu(gstTabId, {
            subMenuPattern: /^\s*user\s+services\s*$/i,
            itemPattern: /my\s*saved\s*applications?/i,
            hrefHint: 'savedapps',
            timeoutMs: 26000,
          });
          if (!openedSavedAppsMenu) return false;
          await sleep(1600);
          const editSavedRes = await execMain(gstTabId, async () => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const s0 = Date.now();
            while (Date.now() - s0 < 12000) {
              const txt = document.body?.innerText || '';
              if (/Access\s*Denied|Request\s*Rejected|The\s+requested\s+URL\s+was\s+rejected|\/services\/login/i.test(`${window.location.href} ${txt}`)) {
                return { opened: false, reason: 'blocked' };
              }
              if (document.querySelector('table tbody tr') || /no\s+saved\s+applications?|no\s+records\s+found/i.test(txt)) {
                break;
              }
              await wait(400);
            }
            await wait(900);

            const rows = Array.from(document.querySelectorAll('table tbody tr'));
            const nonCoreRows = rows.filter((tr) => {
              const rowTxt = (tr.innerText || tr.textContent || '').replace(/\s+/g, ' ').trim();
              if (!rowTxt) return false;
              return (
                /non\s*[-\s]*core|reg-?14/i.test(rowTxt) ||
                (/amendment\s+of\s+registration/i.test(rowTxt) && !/\bcore\s+fields\b/i.test(rowTxt.replace(/non\s*[-\s]*core/gi, '')))
              );
            });

            for (const tr of nonCoreRows) {
              const editBtn = Array.from(tr.querySelectorAll('a, button')).find((el) => {
                if (el.closest('.disabled') || el.classList.contains('disabledanchor')) return false;
                const cls = (el.className || '') + ' ' + (el.innerHTML || '');
                const ttl = (el.getAttribute('title') || el.getAttribute('aria-label') || '').toLowerCase();
                const txt = (el.textContent || '').trim().toLowerCase();
                const ngc = (el.getAttribute('data-ng-click') || el.getAttribute('ng-click') || '').toLowerCase();
                const sig = `${cls} ${ttl} ${txt} ${ngc}`;
                if (/fa-trash|glyphicon-trash|delete|trash|remove|discard/i.test(sig)) return false;
                return /fa-pencil|fa-edit|glyphicon-pencil|edit|modify|resume|open|action/i.test(sig);
              });
              if (editBtn) {
                if (editBtn.tagName === 'A') editBtn.setAttribute('target', '_self');
                editBtn.click();
                return { opened: true };
              }
            }
            return { opened: false, reason: nonCoreRows.length > 0 ? 'no_edit_button' : 'no_saved_noncore' };
          }).catch(() => ({ opened: false, reason: 'error' }));

          if (editSavedRes?.opened) {
            await sleep(2400);
            await waitForTabComplete(gstTabId, 28000).catch(() => {});
            await sleep(1400);
            return true;
          }
          return false;
        };

        // If Non-Core didn't open OR pointed to My Saved Applications, open Services -> User Services -> My Saved Applications -> Edit row!
        if (!clickedNonCore || !nonCoreEntryState?.onNonCore || nonCoreEntryState?.hasSavedAppPrompt) {
          await openFromMySavedApplications();
        }

        const extractNonCorePromotersNow = () => execMain(gstTabId, async (primaryNameHint) => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const formatDob = (val) => {
              if (!val) return '';
              if (val instanceof Date && !isNaN(val.getTime())) {
                return `${String(val.getDate()).padStart(2, '0')}/${String(val.getMonth() + 1).padStart(2, '0')}/${val.getFullYear()}`;
              }
              if (typeof val === 'number') {
                const d = new Date(val);
                if (!isNaN(d.getTime())) {
                  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
                }
              }
              return String(val).trim();
            };
            const isValidPerson = (n) => {
              const s = String(n || '').replace(/\s+/g, ' ').trim();
              return Boolean(s && s.length >= 2 && !/\d{4,}|@/.test(s) && /[A-Za-z]{2,}/.test(s));
            };
            const findScope = () => {
              if (!window.angular) return null;
              const els = document.querySelectorAll(
                '[data-ng-controller*="noncore" i], [ng-controller*="noncore" i], [data-ng-view], [ng-view], [ui-view], .content-pane, body'
              );
              for (const el of els) {
                try {
                  const sc = window.angular.element(el).scope();
                  if (sc && ('rpayload' in sc || 'errorFlag' in sc || 'isAmendRestricted' in sc || 'pd' in sc)) return sc;
                } catch {}
              }
              try {
                const root = window.angular.element(document.body).injector()?.get?.('$rootScope');
                const queue = [root];
                const seenSc = new Set();
                while (queue.length > 0 && seenSc.size < 60) {
                  const cur = queue.shift();
                  if (!cur || seenSc.has(cur)) continue;
                  seenSc.add(cur);
                  if ('rpayload' in cur || 'errorFlag' in cur || 'isAmendRestricted' in cur || 'pd' in cur) return cur;
                  if (cur.$$childHead) {
                    let ch = cur.$$childHead;
                    while (ch) {
                      queue.push(ch);
                      ch = ch.$$nextSibling;
                    }
                  }
                }
              } catch {}
              return null;
            };

            let hadPreExistingDraftModal = false;
            const handleNonCoreModal = async () => {
              const modals = Array.from(document.querySelectorAll('.modal.in, .modal.show')).filter(
                (m) => m.offsetParent !== null || window.getComputedStyle(m).display !== 'none'
              );
              for (const m of modals) {
                const mTxt = (m.textContent || '').trim();
                if (/existing\s+draft|already\s+exists|saved\s+draft/i.test(mTxt)) {
                  hadPreExistingDraftModal = true;
                }
                if (/existing\s+draft|already\s+exists|saved\s+draft|proceed|warning|information/i.test(mTxt)) {
                  const okBtn = Array.from(m.querySelectorAll('button, a')).find((b) =>
                    /^\s*(?:yes|proceed|ok|continue)\s*$/i.test((b.textContent || '').trim())
                  );
                  if (okBtn) {
                    try { okBtn.click(); } catch {}
                    await wait(900);
                    continue;
                  }
                }
                const closeBtn = m.querySelector('button.close, [data-dismiss="modal"]');
                if (closeBtn) {
                  try { closeBtn.click(); } catch {}
                  await wait(400);
                }
              }
            };

            // Wait calmly for noncoreamendctrl or tab DOM to mount
            const start = Date.now();
            let sc = null;
            while (Date.now() - start < 16000) {
              const txt = document.body?.innerText || '';
              if (/Access\s*Denied|Request\s*Rejected|The\s+requested\s+URL\s+was\s+rejected|\/services\/login/i.test(`${window.location.href} ${txt}`)) {
                return { blocked: true, reason: 'Access Denied / Session Redirect', people: [] };
              }
              await handleNonCoreModal();
              sc = findScope();
              const alertBoxTxt = Array.from(
                document.querySelectorAll('.modal.in, .modal.show, .alert-danger, .alert-warning, .err, .error')
              )
                .filter((el) => !el.closest('nav, header, .navbar'))
                .map((el) => el.textContent || '')
                .join(' ');
              const combinedMsg = `${sc?.statusMsg || ''} ${alertBoxTxt}`;
              if (/(?:go\s+to|visit|open|refer|pending\s+in|exists?\s+in)\s+(?:my\s+)?saved\s*applications?|saved\s*application\s+already|draft\s+already\s+exists\s+in\s+(?:my\s+)?saved/i.test(combinedMsg)) {
                return { needSavedAppsFallback: true, people: [] };
              }
              if (sc?.errorFlag || sc?.isAmendRestricted) {
                return {
                  blocked: true,
                  needSavedAppsFallback: /saved/i.test(sc?.statusMsg || ''),
                  reason: sc?.statusMsg || 'Non-Core Amendment restricted',
                  people: [],
                };
              }
              const hasPromoLinkInDom = Boolean(
                Array.from(document.querySelectorAll('a, li, button')).find((el) =>
                  /promoter\s*\/?\s*partner|proprietor|amendment\s+of\s+registration/i.test(el.textContent || '')
                )
              );
              if (sc?.rpayload && (Array.isArray(sc.rpayload.opdtls) || Array.isArray(sc.rpayload.asgdtls))) {
                break;
              }
              if (hasPromoLinkInDom && Date.now() - start > 3500) break;
              await wait(450);
            }
            await wait(800);

            const people = [];
            const pushRecord = (item, fallbackRole) => {
              if (!item || typeof item !== 'object') return;
              const fullName =
                [item.fn, item.mn, item.ln].map((v) => String(v || '').trim()).filter(Boolean).join(' ') ||
                [item.fname, item.mname, item.lname].map((v) => String(v || '').trim()).filter(Boolean).join(' ') ||
                String(item.name || item.nm || '').trim();
              const resolvedName = isValidPerson(fullName) ? fullName : (isValidPerson(primaryNameHint) ? primaryNameHint : '');
              const dobVal = formatDob(item.dob || item.dtOfBirth || item.dateOfBirth || item.dtbr || item.birthDt);
              const panVal = String(item.pan?.num || (typeof item.pan === 'string' ? item.pan : '') || item.panNo || '').trim().toUpperCase();
              const mobVal = String(item.mbno || item.mobile || item.mob || item.mobNum || '').trim();
              const mailVal = String(item.em || item.email || item.mail || '').trim().toLowerCase();
              if (!resolvedName && !dobVal && !panVal) return;
              people.push({
                name: resolvedName,
                designation: String(item.dg || item.desig || (item.isasg === 'Y' ? 'Authorized Signatory' : '') || fallbackRole || '').trim(),
                dob: dobVal,
                pan: panVal,
                mobile: mobVal,
                email: mailVal,
              });
            };

            sc = findScope();
            // Direct read-only API check for Non-Core Draft JSON if scope payload hasn't hydrated yet
            if (!sc?.rpayload) {
              try {
                const draftResp = await fetch('/registration/auth/api/amendnoncoredraft', {
                  method: 'GET',
                  credentials: 'include',
                  headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
                }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
                const draftObj = draftResp?.data || draftResp;
                if (draftObj && (Array.isArray(draftObj.opdtls) || Array.isArray(draftObj.asgdtls))) {
                  draftObj.opdtls?.forEach((p) => pushRecord(p, 'Promoter'));
                  draftObj.asgdtls?.forEach((a) => pushRecord(a, 'Authorized Signatory'));
                }
              } catch {}
            }

            if (Array.isArray(sc?.rpayload?.opdtls)) {
              sc.rpayload.opdtls.forEach((p) => pushRecord(p, 'Promoter'));
            }
            if (Array.isArray(sc?.rpayload?.asgdtls)) {
              sc.rpayload.asgdtls.forEach((a) => pushRecord(a, 'Authorized Signatory'));
            }

            // Open Promoter / Partners tab & click Edit in front of EACH partner/proprietor to read DOB, PAN, Mobile & Email
            if (window.angular || document.querySelector('a, button, li')) {
              try {
                const rootEl = document.querySelector('[data-ng-view], [ng-view], [ui-view], .content-pane') || document.body;

                // Click visible Promoter / Partners tab directly FIRST (triggers Angular UI-Router natively)
                const promoTab = Array.from(document.querySelectorAll('.nav-tabs a, ul.nav a, a, li > a, button')).find((el) =>
                  !el.closest('header nav, .dropdown-menu') &&
                  /promoter\s*\/?\s*partners?|promoters?\s*&?\s*partners?|proprietor/i.test((el.textContent || '').trim())
                );
                if (promoTab) {
                  try { promoTab.click(); } catch {}
                  await wait(1600);
                } else if (window.angular) {
                  try {
                    const inj = window.angular.element(rootEl).injector() || window.angular.element(document.body).injector();
                    inj.get('$rootScope').$apply(() => {
                      inj.get('$location').path('/auth/amend/noncore/promoters');
                    });
                    await wait(1600);
                  } catch {}
                }
                await handleNonCoreModal();

                // Wait calmly up to 5s for Promoter table / Edit triggers to mount
                const pw0 = Date.now();
                while (Date.now() - pw0 < 5000) {
                  if (document.querySelector('[data-ng-click*="edit" i], [ng-click*="edit" i], table tbody tr .fa-pencil, table tbody tr .fa-edit')) {
                    break;
                  }
                  await wait(350);
                }

                sc = findScope() || (window.angular ? window.angular.element(rootEl).scope() : null);

                const findEditTriggers = () => {
                  const direct = Array.from(
                    document.querySelectorAll(
                      '[data-ng-click*="editPartner" i], [ng-click*="editPartner" i], [data-ng-click*="editPromoter" i], [ng-click*="editPromoter" i], [data-ng-click*="editPrm" i], [ng-click*="editPrm" i]'
                    )
                  );
                  if (direct.length > 0) return direct;
                  const out = [];
                  document.querySelectorAll('table tbody tr').forEach((tr) => {
                    const btn = Array.from(tr.querySelectorAll('a, button')).find((el) => {
                      const cls = (el.className || '') + ' ' + (el.innerHTML || '');
                      const ttl = (el.getAttribute('title') || el.getAttribute('aria-label') || '').toLowerCase();
                      const txt = (el.textContent || '').trim().toLowerCase();
                      const ngc = (el.getAttribute('data-ng-click') || el.getAttribute('ng-click') || '').toLowerCase();
                      return /fa-pencil|fa-edit|glyphicon-pencil|edit/i.test(`${cls} ${ttl} ${txt} ${ngc}`);
                    });
                    if (btn) out.push(btn);
                  });
                  return out;
                };

                const tableRowSummaries = Array.from(document.querySelectorAll('table tbody tr')).map((tr) => {
                  const cells = Array.from(tr.querySelectorAll('td')).map((td) => (td.textContent || '').replace(/\s+/g, ' ').trim());
                  const rowPan = cells.join(' ').toUpperCase().match(/\b([A-Z]{5}[0-9]{4}[A-Z])\b/)?.[1] || '';
                  const rowName = cells.find((c) => isValidPerson(c) && !/promoter|partner|proprietor|director|edit|delete/i.test(c)) || '';
                  return { name: rowName, pan: rowPan };
                });

                const readDomInputVal = (selectors) => {
                  for (const sel of selectors) {
                    const els = Array.from(document.querySelectorAll(sel));
                    for (const el of els) {
                      const raw = 'value' in el ? el.value : (el.getAttribute('value') || el.textContent || '');
                      const v = String(raw || '').trim();
                      if (v && !/^select\b/i.test(v)) return v;
                    }
                  }
                  return '';
                };

                const readFieldByLabel = (labelRegex, valueFilterRegex = null) => {
                  const labels = Array.from(document.querySelectorAll('label, th, td, strong, dt'));
                  for (const lbl of labels) {
                    const lblTxt = (lbl.textContent || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
                    if (!lblTxt || lblTxt.length > 60 || !labelRegex.test(lblTxt)) continue;
                    const forId = lbl.getAttribute('for');
                    if (forId) {
                      const target = document.getElementById(forId);
                      if (target) {
                        const v = String('value' in target ? target.value : (target.textContent || '')).trim();
                        if (v && !/^select\b/i.test(v) && (!valueFilterRegex || valueFilterRegex.test(v))) return v;
                      }
                    }
                    const colBox = lbl.closest('.form-group, td, [class*="col-"]') || lbl.parentElement;
                    if (colBox) {
                      const ctrls = Array.from(colBox.querySelectorAll('input, select, textarea, div.form-control-static, p, span'));
                      for (const ctrl of ctrls) {
                        if (ctrl === lbl || lbl.contains(ctrl)) continue;
                        if (ctrl.tagName === 'SPAN' && (!ctrl.textContent || /^\s*\*?\s*$/.test(ctrl.textContent))) continue;
                        const v = String('value' in ctrl ? ctrl.value : (ctrl.textContent || '')).trim();
                        if (v && v !== lblTxt && !/^select\b/i.test(v) && (!valueFilterRegex || valueFilterRegex.test(v))) return v;
                      }
                    }
                  }
                  return '';
                };

                const initialBtns = findEditTriggers();
                for (let idx = 0; idx < initialBtns.length; idx++) {
                  try {
                    const currentBtns = findEditTriggers();
                    const btn = currentBtns[idx];
                    if (!btn) continue;
                    btn.click();

                    // Wait up to 4.5s for Edit form DOB input to mount AND hydrate its value
                    const ew0 = Date.now();
                    while (Date.now() - ew0 < 4500) {
                      const dobInp = document.querySelector('#pd_dob, input[id*="dob" i], input[data-ng-model*="dob" i], input[ng-model*="dob" i], input[name*="dob" i]');
                      const dobValNow = dobInp && 'value' in dobInp ? String(dobInp.value || '').trim() : '';
                      if (dobValNow && Date.now() - ew0 >= 400) break;
                      if (dobInp && Date.now() - ew0 >= 1800) break;
                      await wait(250);
                    }

                    const dobElForScope = document.querySelector('#pd_dob, input[data-ng-model*="dob" i], input[ng-model*="dob" i], input[id*="dob" i]');
                    let curSc = null;
                    try {
                      if (dobElForScope && window.angular) curSc = window.angular.element(dobElForScope).scope();
                    } catch {}
                    if (!curSc || !('pd' in curSc || 'partner' in curSc || 'promoter' in curSc || 'prm' in curSc || 'pdtls' in curSc)) {
                      curSc = findScope() || sc;
                    }
                    const pd = curSc?.pd || curSc?.partner || curSc?.promoter || curSc?.prm || curSc?.pdtls || {};

                    const fn = pd.fn || pd.fname || readDomInputVal(['#pd_fn', 'input[data-ng-model*="pd.fn"]', 'input[ng-model*="pd.fn"]', 'input[id*="fn" i]', 'input[name*="firstName" i]']) || readFieldByLabel(/^first\s*name$/i);
                    const mn = pd.mn || pd.mname || readDomInputVal(['#pd_mn', 'input[data-ng-model*="pd.mn"]', 'input[ng-model*="pd.mn"]', 'input[name*="middleName" i]']) || readFieldByLabel(/^middle\s*name$/i);
                    const ln = pd.ln || pd.lname || readDomInputVal(['#pd_ln', 'input[data-ng-model*="pd.ln"]', 'input[ng-model*="pd.ln"]', 'input[id*="ln" i]', 'input[name*="lastName" i]']) || readFieldByLabel(/^last\s*name$/i);
                    const rawComposedName = [fn, mn, ln].map((v) => String(v || '').trim()).filter(Boolean).join(' ') || String(pd.name || '').trim();
                    const fallbackRowName = tableRowSummaries[idx]?.name || (initialBtns.length === 1 ? primaryNameHint : '');
                    const pdName = isValidPerson(rawComposedName) ? rawComposedName : (isValidPerson(fallbackRowName) ? fallbackRowName : '');

                    const pdDob = String(
                      readDomInputVal(['#pd_dob', 'input[id*="dob" i]', 'input[data-ng-model*="dob" i]', 'input[ng-model*="dob" i]', 'input[name*="dob" i]', 'input[placeholder*="DD/MM" i]']) ||
                      readFieldByLabel(/date\s*of\s*birth|\bd\.?o\.?b\.?\b/i, /\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4}/) ||
                      formatDob(pd.dob || pd.dtOfBirth || pd.dateOfBirth || pd.dtbr) ||
                      ''
                    ).trim();
                    const pdPan = String(
                      pd.pan?.num ||
                      (typeof pd.pan === 'string' ? pd.pan : '') ||
                      readDomInputVal(['#pd_pan', 'input[id*="pan" i]', 'input[data-ng-model*="pan" i]', 'input[ng-model*="pan" i]', 'input[name*="pan" i]']) ||
                      readFieldByLabel(/\bpermanent\s*account|\bpan\b/i, /\b[A-Z]{5}[0-9]{4}[A-Z]\b/i) ||
                      tableRowSummaries[idx]?.pan ||
                      ''
                    ).trim().toUpperCase();
                    const pdMob = String(
                      pd.mbno ||
                      pd.mobile ||
                      readDomInputVal(['#pd_mbno', '#pd_mob', 'input[id*="mob" i]', 'input[data-ng-model*="mbno" i]', 'input[ng-model*="mbno" i]', 'input[data-ng-model*="mobile" i]', 'input[ng-model*="mobile" i]']) ||
                      readFieldByLabel(/mobile\s*(?:no|number)?/i) ||
                      ''
                    ).trim();
                    const pdEmail = String(
                      pd.em ||
                      pd.email ||
                      readDomInputVal(['#pd_em', '#pd_email', 'input[id*="email" i]', 'input[data-ng-model*="pd.em"]', 'input[ng-model*="pd.em"]', 'input[type="email"]']) ||
                      readFieldByLabel(/e-?mail/i) ||
                      ''
                    ).trim().toLowerCase();
                    const pdDesig = String(
                      pd.dg ||
                      pd.desig ||
                      readDomInputVal(['#pd_dg', 'input[id*="desig" i]', 'input[data-ng-model*="pd.dg"]', 'input[ng-model*="pd.dg"]']) ||
                      readFieldByLabel(/^designation|status$/i) ||
                      'Promoter'
                    ).trim();

                    if (pdName || pdDob || pdPan) {
                      const existing = people.find(
                        (x) =>
                          (pdName && x.name && x.name.toLowerCase() === pdName.toLowerCase()) ||
                          (pdPan && x.pan && x.pan === pdPan) ||
                          (initialBtns.length === 1 && people.length === 1)
                      );
                      if (existing) {
                        if (!existing.name && pdName) existing.name = pdName;
                        if (!existing.dob && pdDob) existing.dob = pdDob;
                        if (!existing.pan && pdPan) existing.pan = pdPan;
                        if (!existing.mobile && pdMob) existing.mobile = pdMob;
                        if (!existing.email && pdEmail) existing.email = pdEmail;
                        if (!existing.designation && pdDesig) existing.designation = pdDesig;
                      } else {
                        people.push({
                          name: pdName || primaryNameHint || '',
                          designation: pdDesig,
                          dob: pdDob,
                          pan: pdPan,
                          mobile: pdMob,
                          email: pdEmail,
                        });
                      }
                    }

                    // Always click GST Portal's Cancel button so no edit remains open
                    try {
                      const cancelBtn =
                        document.querySelector('[data-ng-click*="cancelFormEdit" i], [ng-click*="cancelFormEdit" i]') ||
                        Array.from(document.querySelectorAll('button, a')).find((b) =>
                          /^\s*cancel\s*$/i.test((b.textContent || '').trim())
                        );
                      if (cancelBtn) {
                        cancelBtn.click();
                      } else if (typeof curSc?.cancelFormEdit === 'function') {
                        curSc.$apply(() => curSc.cancelFormEdit('pd'));
                      } else if (typeof curSc?.showList === 'function') {
                        curSc.$apply(() => curSc.showList());
                      }
                    } catch {}
                    await wait(650);
                  } catch {}
                }
              } catch {}
            }

            // Capture bot-created Non-Core draft Reference/ARN before resetting session state
            let botCreatedArn = '';
            try {
              const latestSc = findScope() || sc;
              botCreatedArn = String(
                window.sessionStorage?.getItem('nonCoreArnNumber') ||
                latestSc?.rpayload?.arn ||
                latestSc?.rpayload?.refId ||
                latestSc?.arn ||
                ''
              ).trim().toUpperCase();
              if (latestSc) {
                latestSc.$apply(() => {
                  try { latestSc.cancelFormEdit?.('pd'); } catch {}
                  try { latestSc.cancelEdit?.(); } catch {}
                  try { latestSc.cancelExt?.(); } catch {}
                  try { latestSc.nonCoreForm?.$setPristine?.(); } catch {}
                  try { latestSc.nonCoreForm?.$setUntouched?.(); } catch {}
                });
              }
              try {
                window.sessionStorage?.removeItem('nonCoreArnNumber');
                window.sessionStorage?.removeItem('nonCoreApplnCd');
              } catch {}
              window.onbeforeunload = null;
              document.querySelectorAll('[data-ng-click*="cancelMultiReg"], .modal.in button.close, .modal.show button.close, .modal [data-dismiss="modal"]').forEach((b) => {
                try { b.click(); } catch {}
              });
            } catch {}

            return { blocked: false, people, hadPreExistingDraftModal, botCreatedArn };
          }, [preMergedPeople[0]?.name || domViewUser?.lgnm || '']).catch(() => ({ blocked: true, people: [] }));

        const readyOnNonCore = await execMain(gstTabId, () => /reg\.gst\.gov\.in|amend\/noncore/i.test(window.location.href)).catch(() => false);
        let ncResult = readyOnNonCore
          ? await extractNonCorePromotersNow()
          : { blocked: true, reason: 'Could not open Non-Core Amendment or saved Non-Core draft.', people: [] };
        if (ncResult?.needSavedAppsFallback && !openedViaSavedApps) {
          const openedSaved = await openFromMySavedApplications();
          if (openedSaved) {
            ncResult = await extractNonCorePromotersNow();
          }
        }

          if (ncResult?.blocked) {
            stepWarnings.push(ncResult?.reason || 'Non-Core Amendment DOB check unavailable for this GSTIN; other synced fields preserved.');
          } else if (Array.isArray(ncResult?.people)) {
            nonCoreStakeholders = ncResult.people;
            if (!ncResult.people.some((p) => p?.dob)) {
              stepWarnings.push('Opened Non-Core Amendment, but GST Portal did not expose Promoter DOB text.');
            }
          }

          // Exit Non-Core Amendment cleanly back to GST Dashboard via step-by-step Dashboard click;
          // ONLY delete temporary draft if we created a fresh draft (never delete pre-existing Saved Applications!)
          try {
            const wasExistingDraft = Boolean(ncResult?.hadPreExistingDraftModal || preExistingDraftFound || openedViaSavedApps);
            await progress(
              wasExistingDraft
                ? 'Preserving your existing Non-Core draft & returning to Dashboard...'
                : 'Returning to Dashboard & cleaning temporary Non-Core draft in My Saved Applications...'
            );
            await clickDashboardLinkStepByStep(gstTabId, 22000);
            await sleep(1200);

            if (!ncResult?.blocked && !wasExistingDraft) {
              const clickedSavedApps = await navigateViaServicesMenu(gstTabId, {
                subMenuPattern: /^\s*user\s+services\s*$/i,
                itemPattern: /my\s*saved\s*applications?/i,
                hrefHint: 'savedapps',
                timeoutMs: 22000,
              });
              if (clickedSavedApps) {
                await sleep(1200);
                const cleanupRes = await execMain(
                gstTabId,
                async (targetArn) => {
                  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
                  const s0 = Date.now();
                  while (Date.now() - s0 < 10000) {
                    const bodyTxt = document.body?.innerText || '';
                    if (/Access\s*Denied|Request\s*Rejected|\/services\/login/i.test(`${window.location.href} ${bodyTxt}`)) {
                      return { deleted: false, reason: 'blocked' };
                    }
                    if (
                      document.querySelector('table tbody tr') ||
                      /no\s+saved\s+applications?|no\s+records\s+found|saved\s+applications/i.test(bodyTxt)
                    ) {
                      break;
                    }
                    await wait(400);
                  }
                  await wait(900);

                  const now = new Date();
                  const dd = String(now.getDate()).padStart(2, '0');
                  const mm = String(now.getMonth() + 1).padStart(2, '0');
                  const yyyy = String(now.getFullYear());
                  const monthsShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                  const monShort = monthsShort[now.getMonth()] || '';
                  const todaySlash = `${dd}/${mm}/${yyyy}`;
                  const todayDash = `${dd}-${mm}-${yyyy}`;
                  const todayIso = `${yyyy}-${mm}-${dd}`;
                  const todayMon = monShort ? `${dd} ${monShort} ${yyyy}`.toLowerCase() : '';

                  const rows = Array.from(document.querySelectorAll('table tbody tr'));
                  const targetRow = rows.find((tr) => {
                    const rowTxt = (tr.innerText || tr.textContent || '').replace(/\s+/g, ' ').trim();
                    if (!rowTxt) return false;
                    const upper = rowTxt.toUpperCase();
                    if (targetArn && upper.includes(targetArn)) return true;
                    const isNonCoreRow =
                      /non\s*[-\s]*core|reg-?14/i.test(rowTxt) ||
                      (/amendment\s+of\s+registration/i.test(rowTxt) && !/\bcore\s+fields\b/i.test(rowTxt.replace(/non\s*[-\s]*core/gi, '')));
                    if (!isNonCoreRow) return false;
                    const lower = rowTxt.toLowerCase();
                    return (
                      rowTxt.includes(todaySlash) ||
                      rowTxt.includes(todayDash) ||
                      rowTxt.includes(todayIso) ||
                      (todayMon && lower.includes(todayMon))
                    );
                  });

                  if (!targetRow) return { deleted: false, reason: 'not_found' };

                  const delTrigger = Array.from(targetRow.querySelectorAll('a, button')).find((el) => {
                    const cls = (el.className || '') + ' ' + (el.innerHTML || '');
                    const ttl = (el.getAttribute('title') || el.getAttribute('aria-label') || '').toLowerCase();
                    const txt = (el.textContent || '').trim().toLowerCase();
                    const ngc = (el.getAttribute('data-ng-click') || el.getAttribute('ng-click') || '').toLowerCase();
                    const sig = `${cls} ${ttl} ${txt} ${ngc}`;
                    if (/edit|pencil|resume/i.test(sig) && !/delete|trash|remove|discard/i.test(sig)) return false;
                    return /fa-trash|glyphicon-trash|delete|trash|remove|discard/i.test(sig);
                  });
                  if (!delTrigger) return { deleted: false, reason: 'no_delete_button' };

                  delTrigger.click();
                  await wait(700);

                  // Handle confirmation popup ("Are you sure you want to delete...?" -> Yes / Delete / Confirm / Proceed / OK)
                  for (let p = 0; p < 10; p++) {
                    const modals = Array.from(document.querySelectorAll('.modal.in, .modal.show')).filter(
                      (m) => m.offsetParent !== null || window.getComputedStyle(m).display !== 'none'
                    );
                    if (modals.length > 0) {
                      for (const m of modals) {
                        const confirmBtn = Array.from(m.querySelectorAll('button, a')).find((b) =>
                          /^\s*(?:yes|delete|confirm|proceed|ok)\s*$/i.test((b.textContent || '').trim())
                        );
                        if (confirmBtn) {
                          confirmBtn.click();
                          await wait(1100);
                          break;
                        }
                      }
                      break;
                    }
                    await wait(350);
                  }

                  // Dismiss any post-delete success alert modal cleanly
                  document.querySelectorAll('.modal.in button, .modal.show button').forEach((b) => {
                    if (/^\s*(?:ok|close)\s*$/i.test((b.textContent || '').trim())) {
                      try { b.click(); } catch {}
                    }
                  });
                  await wait(500);
                  return { deleted: true };
                },
                [ncResult?.botCreatedArn || '']
              ).catch(() => ({ deleted: false, reason: 'error' }));

                if (cleanupRes?.deleted) {
                  await progress('Deleted temporary Non-Core Amendment draft cleanly; returning to Dashboard...');
                }
              }
              await clickDashboardLinkStepByStep(gstTabId, 20000);
              await sleep(1000);
            } else if (wasExistingDraft) {
              stepWarnings.push('Fetched Partner DOB/PAN from your saved Non-Core application and left it untouched.');
            }
          } catch {
            // Best-effort return to dashboard before logout
          }
      } catch {
        stepWarnings.push('Non-Core Amendment DOB check skipped; other synced fields preserved.');
      }
    }

    const combinedStakeholders = [
      ...(Array.isArray(directApiResult?.stakeholders) ? directApiResult.stakeholders : []),
      ...domStakeholders,
      ...nonCoreStakeholders,
    ];

    const combinedBankRows = [
      ...(Array.isArray(directApiResult?.bankRows) ? directApiResult.bankRows : []),
      ...extraBankRows,
    ];

    const normalizeRawSubDate = (rawD) => {
      if (typeof rawD === 'number' && Number.isFinite(rawD) && rawD > 0) {
        const dt = new Date(rawD);
        if (!isNaN(dt.getTime())) return dt.toISOString().split('T')[0];
      }
      const s = String(rawD || '').trim();
      if (!s) return '';
      const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[T\s].*)?$/);
      if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
      const ymd = s.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})(?:[T\s].*)?$/);
      if (ymd) return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
      const monMap = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', sept: '09', oct: '10', nov: '11', dec: '12' };
      const dMonY = s.match(/^(\d{1,2})[\s/.-]+([A-Za-z]{3,9})[\s/.,-]+(\d{4})$/);
      if (dMonY && monMap[dMonY[2].toLowerCase()]) {
        return `${dMonY[3]}-${monMap[dMonY[2].toLowerCase()]}-${dMonY[1].padStart(2, '0')}`;
      }
      return '';
    };
    const subSchemeHistory = [
      ...(Array.isArray(directApiResult?.schemeHistoryFromSubs) ? directApiResult.schemeHistoryFromSubs : []).map((s) => ({
        regType: s.regType,
        filingFreq: s.filingFreq,
        startDate: normalizeRawSubDate(s.rawDate),
        endDate: '',
        priority: 3,
        ...(s.fromWithdrawal ? { fromWithdrawal: true } : {}),
      })),
      ...dashboardSchemeHistory.map((s) => ({
        regType: s.regType,
        filingFreq: s.filingFreq,
        startDate: normalizeRawSubDate(s.rawStart),
        endDate: normalizeRawSubDate(s.rawEnd),
        ...(s.freqUnspecified ? { freqUnspecified: true } : {}),
        priority: s.priority ?? (s.freqUnspecified ? 3 : 4),
      })),
    ].filter((s) => s.startDate);

    const detectedGstinOverall =
      domViewUser?.gstin ||
      directApiResult?.headerGstin ||
      detectedGstinFromDash ||
      fallbackInput?.gstin ||
      '';

    const extracted = {
      gstin: detectedGstinOverall,
      profileText: profileDomText,
      aatoText: directApiResult?.aatoText || '',
      aatoRecords: Array.isArray(directApiResult?.aatoRecords) ? directApiResult.aatoRecords : [],
      preferenceText: Array.from(new Set(dashboardTextBlocks)).join('\n'),
      viewUser: domViewUser ? { ...domViewUser, gstin: detectedGstinOverall || domViewUser.gstin || '' } : (detectedGstinOverall ? { gstin: detectedGstinOverall } : null),
      address: profileDomAddress,
      rawStateJurisdiction: domViewUser?.stj || '',
      rawCentreJurisdiction: domViewUser?.ctj || '',
      stakeholders: combinedStakeholders,
      primaryDob: combinedStakeholders.find((s) => s?.dob)?.dob || '',
      reg06PdfBase64: reg06Pdf?.base64 || '',
      reg06FileName: reg06Pdf?.fileName || '',
      submissionPdfBase64: directApiResult?.submissionPdf?.base64 || '',
      bankText: '',
      bankRows: combinedBankRows,
      returnRows: returnsExtract?.returnRows || [],
      preferenceHistory,
      schemeHistory: subSchemeHistory,
      activeFilingFreq,
      stepWarnings,
    };

    const hasAnything = Boolean(
      extracted.gstin ||
      extracted.viewUser?.lgnm ||
      extracted.viewUser?.tradeNam ||
      extracted.profileText.match(/Legal\s+Name/i) ||
      extracted.stakeholders.length > 0 ||
      extracted.bankRows.length > 0 ||
      extracted.returnRows.length > 0 ||
      extracted.reg06PdfBase64 ||
      extracted.submissionPdfBase64
    );

    if (!hasAnything) {
      throw new Error(
        'Could not fetch taxpayer details from this GST tab. Make sure you are logged in on GST Portal Dashboard (services.gst.gov.in) and retry.'
      );
    }

    await chrome.storage.local.set({
      lastGstExtraction: {
        extracted: {
          ...extracted,
          ...(fallbackInput?._committedNewPassword ? { updatedPassword: fallbackInput._committedNewPassword } : {}),
        },
        fallbackInput,
        capturedAt: Date.now(),
      },
    });

    const finalExtracted = fallbackInput?._committedNewPassword
      ? { ...extracted, updatedPassword: fallbackInput._committedNewPassword }
      : extracted;

    // Proper GST Portal logout after extraction & amendment cleanup (default ON)
    const loggedOutCleanly = await logoutGstPortalProperly(gstTabId, progress, stepWarnings, fallbackInput);

    await savePopupStatus(
      'completed',
      loggedOutCleanly
        ? 'Sync complete & GST Portal logged out properly! Details sent to Clientify.'
        : 'Sync complete! Details sent to Clientify.'
    );
    await notifyClientify(originClientifyTabId, {
      type: 'CLIENTIFY_EXTENSION_RESULT',
      extracted: finalExtracted,
      fallbackInput,
    });

    if (originClientifyTabId) {
      await chrome.tabs.update(originClientifyTabId, { active: true }).catch(() => {});
    }
    await closePortalTabAfterTask(gstTabId, fallbackInput, loggedOutCleanly);
  } catch (err) {
    const msg = err?.message || 'GST Extension Sync failed.';
    await savePopupStatus('error', msg);
    await notifyClientify(originClientifyTabId, {
      type: 'CLIENTIFY_EXTENSION_ERROR',
      error: msg,
    });
  } finally {
    activeSyncInProgress = false;
  }
}

/**
 * Shared safe GST Portal logout routine used by both Profile Sync and Notice/Order Sync.
 * Exits registration/returns/litserv subdomains back to services.gst.gov.in, clicks official
 * /services/logout (with clearPostPP / $().logout fallback), and clears stale .gst.gov.in cookies.
 */
async function logoutGstPortalProperly(gstTabId, progress, stepWarnings, fallbackInput = {}) {
  if (fallbackInput?.autoLogoutAfterSync === false) return false;
  try {
    await progress('Returning to GST Dashboard & logging out properly...');
    const portalStateForLogout = await execMain(gstTabId, () => ({
      href: window.location.href,
      hasErr: /Service\s*Error|Service\s*Unavailable|Error\s*Page|HTTP\s*Status\s*5\d{2}|Access\s*Denied|Request\s*Rejected|\/error\/|\/services\/error|\/litserv\/error/i.test(
        `${window.location.href} ${document.body?.innerText || ''}`
      ),
    })).catch(() => ({ href: '', hasErr: false }));
    if (
      portalStateForLogout.hasErr ||
      /^https:\/\/(?:reg|return|payment)\.gst\.gov\.in|\/litserv\//i.test(String(portalStateForLogout.href || ''))
    ) {
      await clickDashboardLinkStepByStep(gstTabId, 20000);
      await sleep(1000);
    }

    const logoutMethod = await execMain(gstTabId, async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      window.onbeforeunload = null;
      document.querySelectorAll('.modal.in button.close, .modal.show button.close, .modal [data-dismiss="modal"]').forEach((b) => {
        try { b.click(); } catch {}
      });
      document.body?.classList?.remove('modal-open');
      document.querySelectorAll('.modal-backdrop').forEach((el) => {
        try { el.remove(); } catch {}
      });
      await wait(250);

      const toggle =
        document.querySelector('header .mlinks a.dropdown-toggle.lang-dpwn') ||
        document.querySelector('a.dropdown-toggle.lang-dpwn');
      if (toggle) {
        try { toggle.click(); } catch {}
        await wait(450);
      }

      const logoutLink = document.querySelector('a[href*="/services/logout"]');
      if (logoutLink) {
        logoutLink.setAttribute('target', '_self');
        logoutLink.click();
        return 'header_link';
      }

      try {
        if (typeof window.$ === 'function' && typeof window.$().logout === 'function') {
          window.$().logout();
          return 'jq_logout';
        }
      } catch {}

      window.location.assign('https://services.gst.gov.in/services/logout');
      return 'direct_assign';
    }).catch(() => '');

    if (logoutMethod) {
      await sleep(1600);
      await waitForTabComplete(gstTabId, 12000).catch(() => {});
      await sleep(700);
      await clearStaleGstCookies();
      return true;
    }
  } catch {
    stepWarnings.push('Auto-logout of GST Portal did not complete; please logout manually if needed.');
  }
  return false;
}

/**
 * Clicks an official menu/header link matching `pathFragment` cleanly in the current tab,
 * falling back to direct `targetUrl` navigation only if no anchor is mounted.
 */
async function navigateViaMenuOrAssign(gstTabId, pathFragments, targetUrl, timeoutMs = 26000) {
  const clicked = await execMain(
    gstTabId,
    (frags) => {
      document.querySelectorAll('.modal.in button.close, .modal.show button.close, .modal [data-dismiss="modal"]').forEach((b) => {
        try { b.click(); } catch {}
      });
      document.body?.classList?.remove('modal-open');
      document.querySelectorAll('.modal-backdrop').forEach((el) => {
        try { el.remove(); } catch {}
      });

      const anchors = Array.from(document.querySelectorAll('a, button'));
      for (const frag of frags) {
        const f = String(frag || '').trim();
        if (!f) continue;
        const isUrlFrag = f.startsWith('/') || f.startsWith('http');
        const hit = anchors.find((a) => {
          if (a.closest('.disabled') || a.classList.contains('disabledanchor')) return false;
          const href = a.getAttribute('href') || '';
          const txt = (a.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
          if (isUrlFrag) return href.includes(f);
          return href.toLowerCase().includes(f.toLowerCase()) || txt.includes(f.toLowerCase());
        });
        if (hit) {
          if (hit.tagName === 'A') hit.setAttribute('target', '_self');
          hit.click();
          return true;
        }
      }
      return false;
    },
    [pathFragments]
  ).catch(() => false);

  if (clicked) {
    await sleep(1800);
    await waitForTabComplete(gstTabId, timeoutMs).catch(() => {});
  } else {
    await navigateInPageAndWait(gstTabId, targetUrl, timeoutMs);
  }
}

/**
 * Helper to trigger a click on a document/download/print trigger inside GST Portal
 * and capture either a downloaded binary PDF data URL OR inline #pdf-content print text.
 */
async function clickAndCaptureGstDocument(gstTabId, triggerSelectorOrIndex) {
  let capturedDownloadUrl = null;
  const optTriggerIdx =
    typeof triggerSelectorOrIndex === 'object' && Number.isInteger(triggerSelectorOrIndex?.triggerIndex) && triggerSelectorOrIndex.triggerIndex >= 0
      ? triggerSelectorOrIndex.triggerIndex
      : null;
  let capturedDownloadFilename =
    (typeof triggerSelectorOrIndex === 'object' &&
      ((optTriggerIdx !== null && triggerSelectorOrIndex?.attachmentNames?.[optTriggerIdx]) ||
        triggerSelectorOrIndex?.attachmentNames?.[0])) ||
    'GST_Document.pdf';
  let openedPopupTabId = null;

  const onDownloadCreated = (dlItem) => {
    const u = dlItem?.finalUrl || dlItem?.url || '';
    if (u && (/gst\.gov\.in|incometax\.gov\.in|^blob:/i.test(u) || /\.pdf/i.test(dlItem.filename || '') || !capturedDownloadUrl)) {
      capturedDownloadUrl = u;
      if (dlItem.filename) {
        const base = dlItem.filename.split(/[\\/]/).pop();
        if (base) capturedDownloadFilename = base;
      }
    }
  };
  const onPopupCreated = (newTab) => {
    if (newTab?.id && newTab.id !== gstTabId) openedPopupTabId = newTab.id;
  };

  chrome.downloads.onCreated.addListener(onDownloadCreated);
  chrome.tabs.onCreated.addListener(onPopupCreated);

  try {
    const inPageRes = await execMainTimeout(
      gstTabId,
      async (arg) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const specificIdx =
          typeof arg === 'object' && Number.isInteger(arg?.triggerIndex) && arg.triggerIndex >= 0
            ? arg.triggerIndex
            : null;
        window.__clientifyDocCapture = null;
        window.__clientifyPreferredFileName =
          (typeof arg === 'object' &&
            Array.isArray(arg?.attachmentNames) &&
            ((specificIdx !== null && arg.attachmentNames[specificIdx]) || arg.attachmentNames[0])) ||
          'GST_Document.pdf';
        try {
          window.onbeforeunload = null;
          window.print = () => {};
          window.alert = () => {};
          window.confirm = () => true;
        } catch {}

        const toDataUrl = (blob) =>
          new Promise((resolve) => {
            const fr = new FileReader();
            fr.onloadend = () => resolve(fr.result || '');
            fr.readAsDataURL(blob);
          });

        const bytesToPdfCapture = async (bufOrBlob, nameHint) => {
          try {
            if (!bufOrBlob) return;
            const blob =
              bufOrBlob instanceof Blob
                ? bufOrBlob
                : new Blob([bufOrBlob], { type: 'application/pdf' });
            if (!blob || blob.size < 200) return;
            const head = new Uint8Array(await blob.slice(0, 5).arrayBuffer());
            const headStr = String.fromCharCode(...head);
            if (headStr.startsWith('%PDF') || /pdf/i.test(blob.type || '')) {
              const dataUrl = await toDataUrl(blob);
              if (typeof dataUrl === 'string' && dataUrl.startsWith('data:')) {
                window.__clientifyDocCapture = {
                  base64: dataUrl.replace(/^data:[^;]+;/, 'data:application/pdf;'),
                  fileName: nameHint || window.__clientifyPreferredFileName || 'GST_Document.pdf',
                };
              }
            }
          } catch {}
        };

        const inspectPossibleJsonPdf = (txt, nameHint) => {
          try {
            const s = String(txt || '').trim();
            if (!s) return;
            const b64M = s.match(/(JVBERi0[0-9A-Za-z+/=]{120,})/);
            if (b64M?.[1]) {
              window.__clientifyDocCapture = {
                base64: `data:application/pdf;base64,${b64M[1]}`,
                fileName: nameHint || window.__clientifyPreferredFileName || 'GST_Document.pdf',
              };
            }
          } catch {}
        };

        if (!window.__clientifyDocHooksInstalled) {
          window.__clientifyDocHooksInstalled = true;
          const origCreateObj = URL.createObjectURL.bind(URL);
          URL.createObjectURL = function (obj) {
            if (window.__clientifyCapturingDocNow && obj instanceof Blob) {
              bytesToPdfCapture(obj, window.__clientifyPreferredFileName);
            }
            return origCreateObj(obj);
          };
          if (typeof navigator.msSaveOrOpenBlob === 'function') {
            const origMsSave = navigator.msSaveOrOpenBlob.bind(navigator);
            navigator.msSaveOrOpenBlob = function (blob, fn) {
              if (window.__clientifyCapturingDocNow && blob instanceof Blob) {
                bytesToPdfCapture(blob, fn || window.__clientifyPreferredFileName);
              }
              return origMsSave(blob, fn);
            };
          }
          if (typeof window.fetch === 'function') {
            const origFetch = window.fetch.bind(window);
            window.fetch = async function (...fArgs) {
              const resp = await origFetch(...fArgs);
              try {
                if (window.__clientifyCapturingDocNow && resp?.ok) {
                  const u = typeof fArgs[0] === 'string' ? fArgs[0] : fArgs[0]?.url || '';
                  const ct = (resp.headers?.get('content-type') || '').toLowerCase();
                  if (/pdf|octet-stream/i.test(ct) || /\/(?:document|bodocument)\/|download|pdf|getdoc|viewdoc|attach/i.test(u)) {
                    const cd = resp.headers?.get('content-disposition') || '';
                    const fn = cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i)?.[1] || window.__clientifyPreferredFileName;
                    const cl = resp.clone();
                    if (/json|text/i.test(ct)) {
                      inspectPossibleJsonPdf(await cl.text(), fn);
                    } else {
                      await bytesToPdfCapture(await cl.blob(), fn);
                    }
                  }
                }
              } catch {}
              return resp;
            };
          }
          const origXhrOpen = XMLHttpRequest.prototype.open;
          const origXhrSend = XMLHttpRequest.prototype.send;
          XMLHttpRequest.prototype.open = function (method, url) {
            try { this.__clientifyXhrUrl = String(url || ''); } catch {}
            return origXhrOpen.apply(this, arguments);
          };
          XMLHttpRequest.prototype.send = function () {
            try {
              this.addEventListener('load', function () {
                try {
                  if (!window.__clientifyCapturingDocNow || this.status < 200 || this.status >= 400) return;
                  const u = this.__clientifyXhrUrl || '';
                  const ct = (this.getResponseHeader('content-type') || '').toLowerCase();
                  const cd = this.getResponseHeader('content-disposition') || '';
                  const fn = cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i)?.[1] || window.__clientifyPreferredFileName;
                  if (this.response instanceof Blob) {
                    bytesToPdfCapture(this.response, fn);
                  } else if (this.response instanceof ArrayBuffer) {
                    bytesToPdfCapture(this.response, fn);
                  } else if (
                    (/pdf|octet-stream/i.test(ct) || /\/(?:document|bodocument)\/|download|pdf|getdoc|viewdoc|attach|file/i.test(u)) &&
                    typeof this.responseText === 'string'
                  ) {
                    if (this.responseText.startsWith('%PDF')) {
                      bytesToPdfCapture(new Blob([this.responseText], { type: 'application/pdf' }), fn);
                    } else {
                      inspectPossibleJsonPdf(this.responseText, fn);
                    }
                  }
                } catch {}
              });
            } catch {}
            return origXhrSend.apply(this, arguments);
          };
          const origOpen = window.open;
          window.open = function (url) {
            if (
              window.__clientifyCapturingDocNow &&
              typeof url === 'string' &&
              /\/(?:document|bodocument)\/|download|pdf|getdoc|viewdoc|attach/i.test(url) &&
              !/fowelcome|\/services\/auth\/notices|adnotices|\/services\/login/i.test(url)
            ) {
              fetch(url, { credentials: 'include' })
                .then(async (r) => {
                  const cd = r.headers.get('content-disposition') || '';
                  const fn = cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i)?.[1] || window.__clientifyPreferredFileName;
                  await bytesToPdfCapture(await r.blob(), fn);
                })
                .catch(() => {});
              return null;
            }
            return origOpen.apply(this, arguments);
          };
          const origFormSubmit = HTMLFormElement.prototype.submit;
          HTMLFormElement.prototype.submit = function () {
            try {
              const action = this.getAttribute('action') || window.location.href;
              // Gate form interception strictly to active document download clicks & explicit PDF/document endpoints
              // so normal Angular navigation / Return / Reply / Case forms NEVER lose CSRF/Angular state!
              if (
                window.__clientifyCapturingDocNow &&
                /\/(?:document|bodocument)\/|download|pdf|getdoc|viewdoc|attach/i.test(action)
              ) {
                const method = (this.getAttribute('method') || 'GET').toUpperCase();
                const fd = new FormData(this);
                let u = action;
                const opts = { method, credentials: 'include' };
                if (method === 'GET') {
                  const qs = new URLSearchParams(fd).toString();
                  if (qs) u += (u.includes('?') ? '&' : '?') + qs;
                } else {
                  opts.body = new URLSearchParams(fd);
                }
                fetch(u, opts)
                  .then(async (r) => {
                    const cd = r.headers.get('content-disposition') || '';
                    const fn = cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i)?.[1] || window.__clientifyPreferredFileName;
                    await bytesToPdfCapture(await r.blob(), fn);
                  })
                  .catch(() => {});
                return;
              }
            } catch {}
            return origFormSubmit.apply(this, arguments);
          };
          const origAnchorClick = HTMLAnchorElement.prototype.click;
          HTMLAnchorElement.prototype.click = function () {
            try {
              const href = this.getAttribute('href') || '';
              if (window.__clientifyCapturingDocNow && href && href.startsWith('blob:')) {
                fetch(href, { credentials: 'include' })
                  .then(async (r) => {
                    const cd = r.headers.get('content-disposition') || '';
                    const fn = cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i)?.[1] || this.getAttribute('download') || window.__clientifyPreferredFileName;
                    await bytesToPdfCapture(await r.blob(), fn);
                  })
                  .catch(() => {});
              }
            } catch {}
            return origAnchorClick.apply(this, arguments);
          };
        }

        const getClickablePdfTriggersInScope = (rootEl) => {
          if (!rootEl) return [];
          const findDocColIdx = (tbl) => {
            if (!tbl) return -1;
            const hr0 = tbl.querySelector('thead tr');
            if (!hr0) return -1;
            let colCursor = 0;
            let hitIdx = -1;
            Array.from(hr0.querySelectorAll('th, td')).forEach((cell) => {
              const span = Math.max(1, Number(cell.colSpan) || 1);
              const t = (cell.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
              if (/document|view\s*doc|attachment|notice.*copy|order.*copy/i.test(t) && !/action/i.test(t)) {
                hitIdx = colCursor;
              }
              colCursor += span;
            });
            return hitIdx;
          };
          return Array.from(
            rootEl.querySelectorAll(
              'a, button, span[ng-click], span[data-ng-click], div[ng-click], div[data-ng-click], i[ng-click], i[data-ng-click], [onclick], [role="button"]'
            )
          ).filter((el) => {
            if (el.closest('header, nav.navbar, footer')) return false;
            const st = window.getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden' || el.offsetParent === null) return false;
            const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
            const meta = `${el.className || ''} ${el.innerHTML || ''} ${txt} ${el.getAttribute('title') || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('ng-click') || ''} ${el.getAttribute('data-ng-click') || ''} ${el.getAttribute('href') || ''}`;
            const hasIcon = /fa-file-pdf|fa-download|glyphicon-download/i.test(meta);
            if (/\b(?:initiate\s*rectification|reply|file\s+appeal|adjourn|submit|edit|delete|cancel|back|pay|create|apply|print|view\s+case)\b/i.test(txt) && !hasIcon && !/\.pdf\b/i.test(txt)) {
              return false;
            }
            const td = el.closest('td');
            const tr = td?.closest('tr');
            const tbl = tr?.closest('table');
            let isInDocCell = false;
            if (td && tr && tbl) {
              const tdIdx = Array.from(tr.children).indexOf(td);
              const docColIdx = findDocColIdx(tbl);
              if (docColIdx >= 0 && tdIdx >= docColIdx && tdIdx < tr.children.length - (/action/i.test((tbl.querySelector('thead tr th:last-child')?.textContent || '')) ? 1 : 0)) {
                isInDocCell = true;
              }
            }
            return (
              hasIcon ||
              isInDocCell ||
              /\.pdf\b|\b(?:download|pdf|document|preview|view\s+(?:pdf|doc|notice|order|document)|gst\s*apl-?0[1245]|notice\s+for\s+personal\s+hearing)\b|getdoc|downloaddoc/i.test(meta)
            );
          });
        };

        // Re-locate target triggers cleanly even when AngularJS re-rendered the tab DOM and stripped data-clientify-dl-id!
        const candidateTriggers = [];
        const addTrigger = (el) => {
          if (!el) return;
          const clickable = ['A', 'BUTTON'].includes(el.tagName) ? el : el.closest('a, button') || el;
          if (!candidateTriggers.includes(clickable)) candidateTriggers.push(clickable);
        };

        if (typeof arg === 'string') {
          addTrigger(document.querySelector(arg));
        } else if (arg && typeof arg === 'object') {
          const marked = arg.markerId ? document.querySelector(`[data-clientify-dl-id="${arg.markerId}"]`) : null;
          const rowByMarker = arg.rowMarker ? document.querySelector(`[data-clientify-row-id="${arg.rowMarker}"]`) : null;
          const normTxt = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
          const rowRefUp = String(arg.rowRef || '').replace(/\s+/g, '').toUpperCase();
          const attNames = Array.isArray(arg.attachmentNames) ? arg.attachmentNames.filter(Boolean) : [];
          const activePane =
            document.querySelector('.tab-pane.active, [ng-view], [data-ng-view], main') || document.body;
          const visibleTrs = Array.from(activePane.querySelectorAll('table tbody tr')).filter(
            (tr) => !tr.closest('header, nav.navbar, footer') && tr.offsetParent !== null
          );
          const matchedTr =
            rowByMarker ||
            (marked && marked.closest('tr')) ||
            (attNames.length > 0 && visibleTrs.find((tr) => attNames.some((n) => normTxt(tr.innerText).includes(normTxt(n))))) ||
            (rowRefUp && visibleTrs.find((tr) => String(tr.innerText || '').replace(/\s+/g, '').toUpperCase().includes(rowRefUp))) ||
            null;

          if (matchedTr) {
            const rowTriggers = getClickablePdfTriggersInScope(matchedTr);
            // Prefer exact attachment filenames (already sorted statutory-first), then other row triggers
            for (const an of attNames) {
              const hit = rowTriggers.find((el) => normTxt(el.textContent).includes(normTxt(an)));
              if (hit) addTrigger(hit);
            }
            if (marked && document.contains(marked)) addTrigger(marked);
            rowTriggers.forEach(addTrigger);
          } else {
            if (marked && document.contains(marked)) addTrigger(marked);
            getClickablePdfTriggersInScope(activePane).slice(0, 3).forEach(addTrigger);
          }
        }

        if (candidateTriggers.length === 0) return { cap: null, textFallback: '', docPortalError: false };
        if (specificIdx !== null && specificIdx >= candidateTriggers.length) {
          return { cap: null, textFallback: '', docPortalError: false, outOfRange: true };
        }

        const errRe = /Service\s*Error|Service\s*Unavailable|Error\s*Page|HTTP\s*Status\s*5\d{2}|Internal\s*Server\s*Error|An\s+error\s+occurred\s+while\s+processing|Sorry\s+for\s+the\s+inconvenience|Unable\s+to\s+process\s+your\s+request|Request\s*Rejected|Access\s*Denied/i;
        let docPortalError = false;

        const startIdx = specificIdx !== null ? specificIdx : 0;
        const endIdx = specificIdx !== null ? specificIdx + 1 : Math.min(2, candidateTriggers.length);
        for (let tIdx = startIdx; tIdx < endIdx; tIdx++) {
          const targetEl = candidateTriggers[tIdx];
          if (window.__clientifyDocCapture?.base64 || docPortalError) break;
          const clickedLabel = (targetEl.textContent || '').replace(/\s+/g, ' ').trim();
          const pdfNameM = clickedLabel.match(/([^|\n\r;,]{2,120}?\.pdf)\b/i);
          const cleanClickedPdfName = pdfNameM?.[1]?.replace(/^(?:download|view|open)\s+/i, '').trim() || '';
          const fallbackLabelPdf = clickedLabel ? `${clickedLabel.replace(/[^\w.\-\s()]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)}.pdf` : '';
          window.__clientifyPreferredFileName = cleanClickedPdfName || fallbackLabelPdf || '';
          const directHref = targetEl.getAttribute?.('href') || '';

          window.__clientifyCapturingDocNow = true;
          try {
            try {
              targetEl.scrollIntoView?.({ block: 'center' });
              targetEl.click();
            } catch {}
            const w0 = Date.now();
            while (!window.__clientifyDocCapture && Date.now() - w0 < 6500) {
              if (errRe.test(`${window.location.href} ${document.body?.innerText || ''}`)) {
                docPortalError = true;
                break;
              }
              const frame = document.querySelector('.modal.in iframe[src], .modal.show iframe[src], iframe[src*="/document/"], iframe[src^="blob:"], embed[src], object[data]');
              const fSrc = frame?.getAttribute('src') || frame?.getAttribute('data') || '';
              if (fSrc && (fSrc.startsWith('blob:') || /\/document\/|\/bodocument\/|pdf/i.test(fSrc))) {
                try {
                  const fr = await fetch(fSrc, { credentials: 'include' });
                  if (fr.ok) {
                    await bytesToPdfCapture(await fr.blob(), window.__clientifyPreferredFileName);
                    if (window.__clientifyDocCapture) break;
                  }
                } catch {}
              }
              await wait(300);
            }

            if (
              !window.__clientifyDocCapture &&
              !docPortalError &&
              directHref &&
              !/^(?:javascript:|#)/i.test(directHref) &&
              /\/(?:document|bodocument)\/|download|pdf|getdoc|viewdoc|attach/i.test(directHref)
            ) {
              try {
                const r = await fetch(directHref, { credentials: 'include' });
                if (r.ok) {
                  const cd = r.headers.get('content-disposition') || '';
                  const fn = cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i)?.[1] || targetEl.getAttribute?.('download') || window.__clientifyPreferredFileName;
                  await bytesToPdfCapture(await r.blob(), fn);
                }
              } catch {}
            }

            document.querySelectorAll('.modal.in button.close, .modal.show button.close, .modal [data-dismiss="modal"]').forEach((b) => {
              try { b.click(); } catch {}
            });
            document.body?.classList?.remove('modal-open');
            document.querySelectorAll('.modal-backdrop').forEach((bd) => {
              try { bd.remove(); } catch {}
            });
          } finally {
            window.__clientifyCapturingDocNow = false;
          }
        }

        let textFallback = '';
        const pdfDom = document.getElementById('pdf-content');
        if (pdfDom && (pdfDom.innerText || '').trim().length > 40) {
          textFallback = pdfDom.innerText.trim();
        }
        return { cap: window.__clientifyDocCapture, textFallback, docPortalError };
      },
      [triggerSelectorOrIndex],
      18000,
      'Capture GST Document'
    ).catch(() => ({ cap: null, textFallback: '', docPortalError: false }));

    if (inPageRes?.cap?.base64) {
      return { ...inPageRes.cap, textFallback: inPageRes.textFallback || '' };
    }
    if (inPageRes?.docPortalError) {
      return { base64: '', fileName: '', textFallback: inPageRes.textFallback || '', portalError: true };
    }

    const dlWaitStart = Date.now();
    while (!capturedDownloadUrl && !openedPopupTabId && Date.now() - dlWaitStart < 2500) {
      await sleep(250);
    }

    if (openedPopupTabId && !capturedDownloadUrl) {
      await waitForTabComplete(openedPopupTabId, 6000).catch(() => {});
      const popupTab = await chrome.tabs.get(openedPopupTabId).catch(() => null);
      const cleanPopupUrl = (popupTab?.url || '').replace(/^chrome-extension:\/\/[^/]+\//i, '');
      if (cleanPopupUrl && /^https?:\/\//i.test(cleanPopupUrl)) {
        capturedDownloadUrl = cleanPopupUrl;
      }
    }

    if (capturedDownloadUrl && /^https?:\/\//i.test(capturedDownloadUrl)) {
      const dlCap = await execMainTimeout(
        gstTabId,
        async (dlUrl, fnHint) => {
          try {
            const r = await fetch(dlUrl, { credentials: 'include' });
            if (!r.ok) return null;
            const b = await r.blob();
            if (!b || b.size < 200) return null;
            const head = new Uint8Array(await b.slice(0, 5).arrayBuffer());
            if (!String.fromCharCode(...head).startsWith('%PDF') && !/pdf/i.test(b.type || '')) return null;
            const dataUrl = await new Promise((resolve) => {
              const fr = new FileReader();
              fr.onloadend = () => resolve(fr.result || '');
              fr.readAsDataURL(b);
            });
            return typeof dataUrl === 'string' && dataUrl.startsWith('data:')
              ? { base64: dataUrl.replace(/^data:[^;]+;/, 'data:application/pdf;'), fileName: fnHint }
              : null;
          } catch {
            return null;
          }
        },
        [capturedDownloadUrl, capturedDownloadFilename],
        12000,
        'Fetch Downloaded GST PDF'
      ).catch(() => null);

      if (dlCap?.base64) {
        return { ...dlCap, textFallback: inPageRes?.textFallback || '' };
      }
    }

    if (inPageRes?.textFallback) {
      return { base64: '', fileName: '', textFallback: inPageRes.textFallback };
    }
    return null;
  } finally {
    chrome.downloads.onCreated.removeListener(onDownloadCreated);
    chrome.tabs.onCreated.removeListener(onPopupCreated);
    if (openedPopupTabId) {
      await chrome.tabs.remove(openedPopupTabId).catch(() => {});
    }
  }
}

/**
 * Automated GST Notices, Replies & Orders incremental sync orchestrator.
 * Visits View Notices & Orders (including Additional Notices tabs) and Notices/Intimations,
 * filters rows by stored `lastNoticeSyncDate` watermark BEFORE entering Case Folders,
 * extracts Notice / Reply / Order tabs & PDFs without duplicating past notices,
 * cancels/exits back to Dashboard cleanly, and performs proper GST Portal logout.
 */
async function runNoticeOrderExtraction(gstTabId, originClientifyTabId, fallbackInput = {}) {
  if (activeSyncInProgress) {
    const staleMs = Date.now() - Number(activeSyncStartedAt || 0);
    const activeTabStillAlive = activeSyncTabId
      ? Boolean(await chrome.tabs.get(activeSyncTabId).catch(() => null))
      : false;
    if (activeTabStillAlive && staleMs < 5 * 60 * 1000 && !fallbackInput?.forceRestart) {
      const busyMsg = 'Previous GST Notice Sync is still running. Wait for it to finish or close that GST tab and retry.';
      await savePopupStatus('running', busyMsg);
      await notifyClientify(originClientifyTabId, {
        type: 'CLIENTIFY_EXTENSION_NOTICE_ERROR',
        error: busyMsg,
      });
      return;
    }
    activeSyncInProgress = false;
  }
  activeSyncInProgress = true;
  activeSyncStartedAt = Date.now();
  activeSyncTabId = gstTabId;

  const progress = async (stageMessage) => {
    await savePopupStatus('running', stageMessage);
    await notifyClientify(originClientifyTabId, {
      type: 'CLIENTIFY_EXTENSION_NOTICE_PROGRESS',
      stageMessage,
    });
  };

  try {
    await progress('Checking logged-in GST Portal session for Notice & Order Sync...');
    await execMainTimeout(
      gstTabId,
      () => {
        try {
          window.onbeforeunload = null;
          window.print = () => {};
          window.alert = () => {};
          window.confirm = () => true;
        } catch {}
      },
      [],
      5000,
      'Install Notice Sync dialog guard'
    ).catch(() => {});

    const readAuthAndErrorState = () =>
      execMainTimeout(
        gstTabId,
        () => ({
          href: window.location.href,
          hasLoginForm: Boolean(document.querySelector('#username, #user_pass')),
          denied: /Service\s*Error|Service\s*Unavailable|Error\s*Page|HTTP\s*Status\s*5\d{2}|Internal\s*Server\s*Error|An\s+error\s+occurred\s+while\s+processing|Sorry\s+for\s+the\s+inconvenience|Unable\s+to\s+process\s+your\s+request|Access\s*Denied|Request\s*Rejected|\/error\/accessdenied|\/services\/error|\/litserv\/error/i.test(
            `${window.location.href} ${document.body?.innerText || ''}`
          ),
        }),
        [],
        12000,
        'Check GST Auth State'
      );

    let checkAuth = await readAuthAndErrorState();
    if (!checkAuth || checkAuth.hasLoginForm || /\/services\/login/i.test(checkAuth.href)) {
      throw new Error('GST Portal is not logged in yet. Please log in with User ID, Password & CAPTCHA first.');
    }
    if (checkAuth.denied) {
      // Auto-recover if an earlier GST page sat on Service Error while the session cookie is still valid
      await progress('GST Portal showed Service Error — recovering cleanly via Dashboard...');
      await clickDashboardLinkStepByStep(gstTabId, 20000).catch(() => false);
      await sleep(1600);
      await waitForTabComplete(gstTabId, 16000).catch(() => {});
      checkAuth = await readAuthAndErrorState();
      if (!checkAuth || checkAuth.hasLoginForm || /\/services\/login/i.test(checkAuth.href)) {
        throw new Error('GST Portal session expired or logged out. Please log in with User ID, Password & CAPTCHA first.');
      }
      if (checkAuth.denied) {
        throw new Error('GST Portal tab shows Service Error / Access Denied. Open GST Portal fresh, login, and retry.');
      }
    }

    if (/^https:\/\/(?:return|reg)\.gst\.gov\.in/i.test(checkAuth.href)) {
      await progress('Switching cleanly to GST Services Dashboard...');
      await clickDashboardLinkStepByStep(gstTabId, 22000);
      await sleep(1400);
    }

    const stepWarnings = [];

    // Guard against syncing wrong taxpayer GSTIN into selected client
    const identity = await execMain(gstTabId, async () => {
      let gstin = '';
      let tradeName = '';
      const txt = document.body?.innerText || '';
      const m = txt.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/);
      if (m) gstin = m[1];
      const hdrName = document.querySelector('header .mlinks .username, header .user-name, a.dropdown-toggle.lang-dpwn');
      if (hdrName?.textContent) {
        tradeName = hdrName.textContent.replace(/\s+/g, ' ').trim();
      }
      if (!gstin) {
        try {
          const resp = await fetch('/services/auth/profile/detail', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json;charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
            body: '{}',
          });
          if (resp.ok && (resp.headers.get('content-type') || '').includes('json')) {
            const d = await resp.json();
            gstin = d?.gstin || gstin;
            tradeName = d?.tradeNam || d?.lgnm || tradeName;
          }
        } catch {}
      }
      return { gstin: String(gstin || '').toUpperCase(), tradeName: String(tradeName || '').trim() };
    }).catch(() => ({ gstin: '', tradeName: '' }));

    const expectedGstin = String(fallbackInput?.gstin || '').trim().toUpperCase();
    if (expectedGstin && identity?.gstin && identity.gstin !== expectedGstin) {
      throw new Error(
        `GSTIN Mismatch: Portal is logged into ${identity.gstin} (${identity.tradeName || 'Other Client'}), not selected client ${expectedGstin}. Please logout or clear cookies first.`
      );
    }

    const targetNotice = fallbackInput?.targetNotice || null;
    const scopeCategory = ['Notice', 'Appeal', 'Both'].includes(fallbackInput?.scopeCategory)
      ? fallbackInput.scopeCategory
      : 'Notice';
    const cutoffNoticeIso =
      !fallbackInput?.forceFullResync && !targetNotice
        ? String(fallbackInput?.lastNoticeSyncDate || '').trim()
        : '';
    const cutoffAppealIso =
      !fallbackInput?.forceFullResync && !targetNotice
        ? String(fallbackInput?.lastAppealSyncDate || '').trim()
        : '';
    const cutoffIso =
      scopeCategory === 'Appeal'
        ? cutoffAppealIso
        : scopeCategory === 'Both'
          ? ([cutoffNoticeIso, cutoffAppealIso].filter(Boolean).sort()[0] || '')
          : cutoffNoticeIso;
    const isFullOrInitialScan = Boolean(fallbackInput?.forceFullResync) || !cutoffNoticeIso || !cutoffAppealIso;
    const knownCases = Array.isArray(fallbackInput?.knownCases) ? fallbackInput.knownCases : [];
    const collectedByKey = new Map();
    const visitedCaseKeys = new Set();
    const scannedSections = [];
    const portalSkippedItems = [];
    const pushPortalSkip = (item) => {
      if (!item) return;
      const rNo = String(item.referenceNo || 'Case').trim() || 'Case';
      const rsn = String(item.reason || 'Skipped').trim();
      if (!portalSkippedItems.some((x) => x.referenceNo === rNo && x.reason === rsn)) {
        portalSkippedItems.push({ referenceNo: rNo, date: item.date || '', reason: rsn });
      }
    };
    let skippedCount = 0;

    // Step-by-step on the unified "View Notices and Orders" page (no My Applications jumps, no date-range loops):
    // 1) Open "View Notices and Orders" from Dashboard hyperlink or Services -> User Services
    // 2) Filter Notice/Description = "Notice" (opens Notices -> downloads Notice, Reply & Order PDFs + reads Tax Period & Status)
    // 3) Filter Type = "Appeal" on the SAME page (opens Appeal Admitted cases -> reads Application, Hearing Notice, Reply, Order APL-04 & links by FY)
    const portalSections = [
      {
        label: 'View Notices and Orders',
        sectionKind: 'Notice',
        menuSub: /User\s*Services/i,
        menuItem: /^\s*View\s*Notices\s*(?:and|&)\s*Orders/i,
        hrefHint: '/services/auth/notices',
        urlPat: /\/services\/auth\/notices(?:$|[?#])/i,
        frags: ['View Notices and Orders', 'Notices and Orders', '/services/auth/notices'],
        url: 'https://services.gst.gov.in/services/auth/notices',
        skip: false,
        required: true,
        alwaysTryOnTargetMiss: false,
      },
      {
        label: 'View Additional Notices and Orders',
        sectionKind: 'Notice',
        menuSub: /User\s*Services/i,
        menuItem: /Additional\s*Notices\s*(?:and|&)\s*Orders/i,
        hrefHint: '/services/auth/adnotices',
        urlPat: /adnotices(?:$|[?#])/i,
        frags: [
          'View Additional Notices and Orders',
          'Additional Notices and Orders',
          '/services/auth/adnotices',
          '/litserv/auth/adnotices',
        ],
        url: 'https://services.gst.gov.in/services/auth/adnotices',
        skip: false,
        required: false,
        alwaysTryOnTargetMiss: false,
      },
    ];

    const recoverToDashboardCleanly = async () => {
      await clickDashboardLinkStepByStep(gstTabId, 22000).catch(() => false);
      await sleep(1600);
      await waitForTabComplete(gstTabId, 16000).catch(() => {});
      const errLeft = await execMain(gstTabId, () =>
        /Service\s*Error|Service\s*Unavailable|Error\s*Page|HTTP\s*Status\s*5\d{2}|Internal\s*Server\s*Error|An\s+error\s+occurred\s+while\s+processing|Sorry\s+for\s+the\s+inconvenience|Unable\s+to\s+process\s+your\s+request|Access\s*Denied|Request\s*Rejected|\/error\/|\/services\/error|\/litserv\/error/i.test(
          `${window.location.href} ${document.body?.innerText || ''}`
        )
      ).catch(() => false);
      if (errLeft) {
        await navigateInPageAndWait(gstTabId, 'https://services.gst.gov.in/services/auth/fowelcome', 22000).catch(() => {});
        await sleep(1500);
      }
    };

    const navigateToNoticeSection = async (sec, useDashboardReset = false) => {
      const checkSectionState = () =>
        execMain(
          gstTabId,
          (urlPatSrc) => {
            const href = window.location.href;
            const txt = document.body?.innerText || '';
            const isErr = /Service\s*Error|Service\s*Unavailable|Error\s*Page|HTTP\s*Status\s*5\d{2}|Internal\s*Server\s*Error|An\s+error\s+occurred\s+while\s+processing|Sorry\s+for\s+the\s+inconvenience|Unable\s+to\s+process\s+your\s+request|Access\s*Denied|Request\s*Rejected|\/error\/|\/services\/error|\/litserv\/error|\/services\/login/i.test(
              `${href} ${txt}`
            );
            const stillFolder = Boolean(
              document.querySelector('.left-menu, .side-menu') && /INTIMATION|REPLIES|HEARING|ORDERS/i.test(txt)
            );
            const hasTable = Array.from(document.querySelectorAll('table')).some(
              (t) => !t.querySelector('table') && !t.closest('header, nav, footer') && t.offsetParent !== null
            );
            const hasEmptyNoticeMsg = /no\s+(?:record|notice|order|appeal|data)s?\s+(?:found|available)/i.test(txt);
            const matchesUrl = urlPatSrc ? new RegExp(urlPatSrc, 'i').test(href) : false;
            return { href, isErr, stillFolder, hasList: hasTable || hasEmptyNoticeMsg, matchesUrl };
          },
          [sec.urlPat ? sec.urlPat.source : '']
        ).catch(() => ({ href: '', isErr: false, stillFolder: false, hasList: false, matchesUrl: false }));

      const curState = await checkSectionState();
      if (curState.matchesUrl && !curState.isErr && !curState.stillFolder && curState.hasList) {
        return true;
      }

      // If we are already on the target Notices/Orders URL and table rows are still loading, wait calmly instead of bouncing to Dashboard!
      if (curState.matchesUrl && !curState.isErr && !curState.stillFolder) {
        for (let w = 0; w < 6; w++) {
          await sleep(650);
          const settledState = await checkSectionState();
          if (settledState.isErr) break;
          if (settledState.hasList && !settledState.stillFolder) return true;
        }
      }

      // If still inside a Case Folder without an error, try clicking Back / section breadcrumb directly first (avoid Dashboard loop!)
      if (!useDashboardReset && !curState.isErr && curState.stillFolder) {
        const directBackOk = await execMain(
          gstTabId,
          async (frags) => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const backBtn = Array.from(document.querySelectorAll('a, button, input[type="button"], input[type="submit"]')).find((el) => {
              if (el.closest('header, nav.navbar, table, .modal') || el.offsetParent === null) return false;
              const txt = (el.textContent || el.value || '').replace(/\s+/g, ' ').trim();
              return (
                /^\s*(?:<\s*|«\s*|←\s*)?(?:back(?:\s+to\s+(?:list|search|cases|notices?))?|go\s*back|return\s+to\s+list)\s*$/i.test(txt) ||
                Boolean(el.querySelector('.fa-arrow-left, .glyphicon-arrow-left, .fa-chevron-left'))
              );
            });
            if (backBtn) {
              backBtn.click();
            } else {
              const bcHit = Array.from(document.querySelectorAll('.breadcrumb a, ol.breadcrumb a')).find((a) =>
                frags.some((f) => String(f || '').startsWith('/') && (a.getAttribute('href') || '').includes(f))
              );
              if (bcHit) {
                bcHit.setAttribute('target', '_self');
                bcHit.click();
              } else {
                return false;
              }
            }
            for (let t = 0; t < 16; t++) {
              await wait(400);
              const rows = Array.from(document.querySelectorAll('table tbody tr')).filter((tr) => tr.offsetParent !== null);
              const hasFilters = Array.from(document.querySelectorAll('table thead input')).some((el) => el.offsetParent !== null);
              if (hasFilters && rows.length > 0) return true;
            }
            return false;
          },
          [sec.frags]
        ).catch(() => false);
        if (directBackOk) {
          return true;
        }
      }

      if (useDashboardReset || curState.isErr) {
        await recoverToDashboardCleanly();
      }

      // If on Dashboard (fowelcome), click the right-hand / bottom quick hyperlink "View Notices and Orders" step-by-step first
      const curAfterReset = await execMain(gstTabId, () => window.location.href).catch(() => '');
      const onDashboard = /\/services\/auth\/fowelcome/i.test(curAfterReset);
      if (onDashboard && sec.sectionKind === 'Notice') {
        const dashClicked = await execMain(
          gstTabId,
          (frags) => {
            const scope = document.querySelector('[ng-view], [data-ng-view], .content-wrapper, .main-content, main') || document.body;
            const links = Array.from(scope.querySelectorAll('a, button, span[ng-click], li[ng-click]')).filter(
              (el) => !el.closest('header, nav.navbar, .disabled') && el.offsetParent !== null
            );
            for (const f of frags) {
              const s = String(f || '').trim().toLowerCase();
              if (!s) continue;
              const hit = links.find((a) => {
                const href = (a.getAttribute('href') || '').toLowerCase();
                const txt = (a.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
                return s.startsWith('/') ? href.includes(s) : href.includes(s) || txt.includes(s);
              });
              if (hit) {
                if (hit.tagName === 'A') hit.setAttribute('target', '_self');
                hit.click();
                return true;
              }
            }
            return false;
          },
          [sec.frags]
        ).catch(() => false);
        if (dashClicked) {
          await sleep(1600);
          await waitForTabComplete(gstTabId, 20000).catch(() => {});
          const postDash = await checkSectionState();
          if (postDash.isErr) return 'SERVICE_ERROR';
          return true;
        }
      }

      let viaMenu = await navigateViaServicesMenu(gstTabId, {
        subMenuPattern: sec.menuSub,
        itemPattern: sec.menuItem,
        hrefHint: sec.hrefHint,
        returnToDashboardFirst: false,
        timeoutMs: 26000,
      }).catch(() => false);
      if (!viaMenu) {
        const afterMenuTry = await checkSectionState();
        if (afterMenuTry.matchesUrl && !afterMenuTry.isErr && !afterMenuTry.stillFolder) {
          for (let w = 0; w < 6; w++) {
            await sleep(600);
            const st = await checkSectionState();
            if (st.hasList && !st.stillFolder) return true;
          }
        }
      }
      if (!viaMenu && !onDashboard) {
        await recoverToDashboardCleanly();
        viaMenu = await navigateViaServicesMenu(gstTabId, {
          subMenuPattern: sec.menuSub,
          itemPattern: sec.menuItem,
          hrefHint: sec.hrefHint,
          returnToDashboardFirst: false,
          timeoutMs: 26000,
        }).catch(() => false);
      }
      if (viaMenu) {
        await sleep(1400);
        await waitForTabComplete(gstTabId, 20000).catch(() => {});
        const postMenu = await checkSectionState();
        if (postMenu.isErr) return 'SERVICE_ERROR';
        return true;
      }
      if (sec.required) {
        await navigateViaMenuOrAssign(gstTabId, sec.frags, sec.url, 26000);
        await sleep(1600);
        const postAssign = await checkSectionState();
        if (postAssign.isErr) return 'SERVICE_ERROR';
        return true;
      }
      return false;
    };

    for (let secIdx = 0; secIdx < portalSections.length; secIdx++) {
      const sec = portalSections[secIdx];
      if (sec.skip) continue;
      const secCutoffIso =
        sec.sectionKind === 'Appeal'
          ? cutoffAppealIso
          : scopeCategory === 'Both'
            ? ([cutoffNoticeIso, cutoffAppealIso].filter(Boolean).sort()[0] || '')
            : cutoffNoticeIso;

      if (!sec.required) {
        // Visit View Additional Notices and Orders only when its link is visibly enabled cleanly
        const hasLink = await execMain(
          gstTabId,
          (frags) =>
            Array.from(document.querySelectorAll('a, button')).some((a) => {
              if (a.closest('.disabled') || a.classList.contains('disabledanchor')) return false;
              const href = a.getAttribute('href') || '';
              const txt = (a.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
              return frags.some((f) => {
                const s = String(f || '').trim();
                if (!s) return false;
                return s.startsWith('/') || s.startsWith('http')
                  ? href.includes(s)
                  : href.toLowerCase().includes(s.toLowerCase()) || txt.includes(s.toLowerCase());
              });
            }),
          [sec.frags]
        ).catch(() => false);
        if (!hasLink) continue;
      }

      await progress(`Step 1/4: Opening GST Portal "${sec.label}"...`);
      let moved = await navigateToNoticeSection(sec, secIdx > 0 && scannedSections.length > 0);
      if (moved === 'SERVICE_ERROR') {
        if (sec.required) {
          await progress(`"${sec.label}" showed GST Service Error — recovering cleanly via Dashboard & retrying once...`);
          await recoverToDashboardCleanly();
          await sleep(1200);
          moved = await navigateToNoticeSection(sec, false);
        } else {
          stepWarnings.push(`"${sec.label}" showed GST Portal Service Error — skipped cleanly.`);
          await recoverToDashboardCleanly();
          continue;
        }
      }
      if (moved !== true) {
        if (sec.required) {
          await recoverToDashboardCleanly();
          throw new Error(`GST Portal "${sec.label}" showed Service Error / could not load. Please retry.`);
        }
        continue;
      }
      await sleep(1900);

      // Modular timeout-safe list scan on "View Notices and Orders":
      // 1) Sets 100 entries/page cleanly (without corrupting Angular ng-options) & discovers distinct Types
      // 2) Executes each Type filter pass (Scrutiny Of Returns -> Determination Of Tax -> Others/125 -> Appeal) in short steps with live progress
      // 3) Avoids 12s dead stalls on "No matching records found" or disabled pagination buttons
      const runListPhaseInPage = async (secLabel, secKind, cutoff, knownList, inspectAllRows, targetRec, phaseCfg = {}) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        try {
          window.onbeforeunload = null;
          window.print = () => {};
          window.alert = () => {};
          window.confirm = () => true;
        } catch {}

        const portalErrRe = /Service\s*Error|Service\s*Unavailable|Error\s*Page|HTTP\s*Status\s*5\d{2}|Internal\s*Server\s*Error|An\s+error\s+occurred\s+while\s+processing|Sorry\s+for\s+the\s+inconvenience|Unable\s+to\s+process\s+your\s+request|Access\s*Denied|Request\s*Rejected|\/error\/|\/services\/error|\/litserv\/error|\/services\/login/i;
        const txt0 = document.body?.innerText || '';
        if (portalErrRe.test(`${window.location.href} ${txt0}`)) {
          return { blocked: true, serviceError: true, rows: [], totalPagesScanned: 0 };
        }

        const isDimmerHidden = () => {
          const dimmer = document.getElementById('dimmer') || document.querySelector('.dimmer-holder');
          if (!dimmer) return true;
          const st = window.getComputedStyle(dimmer);
          return st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0' || dimmer.offsetParent === null;
        };

        const emptyMsgRe = /no\s+(?:matching\s+)?(?:record|notice|order|appeal|case|data)s?\s*(?:found|available)?|nothing\s+to\s+display|0\s+records?/i;
        const waitTableSettled = async (prevSig = '', maxWaitMs = 6500) => {
          const s0 = Date.now();
          let emptySince = 0;
          while (Date.now() - s0 < maxWaitMs) {
            const dimmerHidden = isDimmerHidden();
            const curTrs = Array.from(document.querySelectorAll('table tbody tr')).filter((tr) => tr.offsetParent !== null);
            const curSig = curTrs.map((tr) => (tr.innerText || '').slice(0, 60)).join('||');
            const bodyNow = document.body?.innerText || '';
            if (curTrs.length === 0 && dimmerHidden) {
              if (!emptySince) emptySince = Date.now();
            } else {
              emptySince = 0;
            }
            const hasContent =
              curTrs.length > 0 ||
              emptyMsgRe.test(bodyNow) ||
              (emptySince > 0 && Date.now() - emptySince >= 1300);
            if (dimmerHidden && hasContent && (!prevSig || curSig !== prevSig)) break;
            await wait(320);
          }
          await wait(350);
        };

        const findColFilterInput = (tblEl, colRegex) => {
          if (!tblEl) return null;
          const allHeaderRows = Array.from(tblEl.querySelectorAll('thead tr'));
          const titleCells = allHeaderRows[0]
            ? Array.from(allHeaderRows[0].querySelectorAll('th, td'))
            : Array.from(tblEl.querySelectorAll('thead th, thead td'));
          for (let cIdx = 0; cIdx < titleCells.length; cIdx++) {
            const hTxt = (titleCells[cIdx]?.textContent || '').replace(/\s+/g, ' ').trim();
            if (!colRegex.test(hTxt)) continue;
            const directInp = titleCells[cIdx]?.querySelector('input[type="text"], input:not([type])');
            if (directInp) return directInp;
            for (let rIdx = 1; rIdx < allHeaderRows.length; rIdx++) {
              const rowCells = Array.from(allHeaderRows[rIdx].querySelectorAll('th, td'));
              const inp = rowCells[cIdx]?.querySelector('input[type="text"], input:not([type])');
              if (inp) return inp;
            }
          }
          return (
            Array.from(tblEl.querySelectorAll('thead input')).find((inp) => {
              const ph = `${inp.placeholder || ''} ${inp.name || ''} ${inp.id || ''} ${inp.getAttribute('ng-model') || ''}`;
              return colRegex.test(ph);
            }) || null
          );
        };

        const setFilterVal = (inp, val) => {
          if (!inp) return;
          try {
            const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
            if (nativeSetter) nativeSetter.call(inp, val);
            else inp.value = val;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            inp.dispatchEvent(new Event('change', { bubbles: true }));
            inp.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: val ? 'a' : 'Backspace' }));
            if (window.angular) {
              const ngEl = window.angular.element(inp);
              const ngModel = ngEl.controller('ngModel');
              const sc = ngEl.scope?.() || ngEl.isolateScope?.();
              if (ngModel && sc && typeof sc.$applyAsync === 'function') {
                sc.$applyAsync(() => {
                  ngModel.$setViewValue(val);
                  ngModel.$render();
                });
              } else {
                ngEl.triggerHandler('change');
              }
            }
          } catch {}
        };

        const toIso = (raw) => {
          const s = String(raw || '').trim();
          if (!s) return '';
          const ymd = s.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})/);
          if (ymd) return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
          const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
          if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
          const mNames = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
          const txtM = s.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s,-]+(\d{4})/);
          if (txtM) {
            const mm = mNames[txtM[2].slice(0, 3).toLowerCase()];
            if (mm) return `${txtM[3]}-${mm}-${txtM[1].padStart(2, '0')}`;
          }
          return '';
        };

        const matchKnown = (rowRef, rowSec, rowIss, isAppealRow = false) => {
          const refClean = String(rowRef || '').trim().toUpperCase();
          const isStrictTok = (s) => /^(?:ZD|ZA|AD|AA|AB|MA|MB)[0-9A-Z]{8,}$/i.test(s);
          return knownList.find((k) => {
            const kIsApp = k.category === 'Appeal';
            if (isAppealRow ? !kIsApp : kIsApp) return false;
            const kids = [k.referenceNo, k.caseNo, k.arn, k.oioRefNo, k.replyReferenceNo]
              .map((x) => String(x || '').trim().toUpperCase())
              .filter(Boolean);
            if (refClean && kids.includes(refClean)) return true;
            // Never collapse two different strict GST Reference/Order IDs just because both share the same date
            if (isStrictTok(refClean) && kids.some(isStrictTok)) return false;
            if (rowIss && k.issuedDate === rowIss && rowSec && k.section && String(rowSec).includes(k.section)) return true;
            return false;
          });
        };

        const parseVisibleRows = (subTabName, pageNum = 1, dateFrom = '', dateTo = '') => {
          const rowsOut = [];
          const tables = Array.from(document.querySelectorAll('table')).filter((tbl) => {
            if (tbl.querySelector('table')) return false;
            if (tbl.closest('header, nav, footer, .modal')) return false;
            const st = window.getComputedStyle(tbl);
            if (st.display === 'none' || st.visibility === 'hidden' || tbl.offsetParent === null) return false;
            return true;
          });
          tables.forEach((tbl, tIdx) => {
            const headers = Array.from(tbl.querySelectorAll('thead th, thead td')).map((th) =>
              (th.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()
            );
            const bodyTrs = Array.from(tbl.querySelectorAll('tbody tr')).filter((tr) => {
              const st = window.getComputedStyle(tr);
              return st.display !== 'none' && st.visibility !== 'hidden' && tr.offsetParent !== null;
            });
            bodyTrs.forEach((tr, rIdx) => {
              const cells = Array.from(tr.querySelectorAll('td')).map((td) =>
                (td.textContent || '').replace(/\s+/g, ' ').trim()
              );
              const fullRowText = cells.join(' | ');
              if (!cells.length || emptyMsgRe.test(fullRowText)) return;

              const pickCol = (patterns, fallbackIdx = -1, excludeRe = null) => {
                const idx = headers.findIndex(
                  (h) => patterns.some((p) => p.test(h)) && (!excludeRe || !excludeRe.test(h))
                );
                if (idx >= 0 && cells[idx] !== undefined) return cells[idx];
                return fallbackIdx >= 0 && cells[fallbackIdx] !== undefined ? cells[fallbackIdx] : '';
              };

              // Strict GST ID matching: NEVER confuse "Notice Type / Description / Status / Appeal" text with Reference No!
              const idHeaderRe = [
                /(?:notice|order)\s*\/?\s*(?:demand\s*order\s*)?(?:id|ref(?:erence)?\s*(?:no|number|id)?)/i,
                /ref(?:erence)?\s*(?:no|number|id)/i,
                /case\s*id|\barn\b|application\s*(?:no|id|ref)|appeal\s*(?:no|id|ref)/i,
              ];
              const nonIdHeaderRe = /type|desc|subject|detail|section|status|stage|authority|issued\s*by|date|remark|amount|action/i;
              const strictIdCellRaw = pickCol(idHeaderRe, 0, nonIdHeaderRe).split(/\s+/)[0] || '';
              const isPlausibleIdToken = (tok) =>
                Boolean(
                  tok &&
                  tok.length >= 6 &&
                  /\d{3,}/.test(tok) &&
                  !/^(?:notice|appeal|order|pending|filed|dropped|demand|regular|drc-?0\d|asmt-?\d+|apl-?0\d)$/i.test(tok)
                );
              const strictCellId = isPlausibleIdToken(strictIdCellRaw) ? strictIdCellRaw.toUpperCase() : '';
              const regexRefMatch = fullRowText.match(
                /\b(ZD\d{2}[0-9A-Z]{8,16}|(?:AA|MA)[0-9A-Z]{10,18}|(?:AD|AS|RF|IN|AP|CA)[0-9A-Z]{8,18}|[A-Z]{2}\d{10,18})\b/i
              );
              const regexRef = regexRefMatch?.[1] ? regexRefMatch[1].toUpperCase() : '';
              const refVal = regexRef || strictCellId || '';
              if (!refVal && !fullRowText.match(/\d{2}[/.-]\d{2}[/.-]\d{4}/)) return;

              const typeVal = pickCol([/\btype\b|category|form|application\s*type/i], 1);
              const descVal = pickCol([/desc|subject|detail|section/i], 2);
              const issuedRaw = pickCol([/issu.*date|date\s+of\s+issu|notice\s*date|arn.*date|date\s+of\s+filing|filing\s*date|date$/i], 3);
              const dueRaw = pickCol([/due\s*date|reply\s*by/i], 4);
              const statusVal = pickCol([/status|stage/i], Math.max(0, cells.length - 2));
              const orderDateRaw = pickCol([/order\s*date|adjudicat.*date|oia\s*date/i], -1);
              const replyDateRaw = pickCol([/reply\s*date|filed\s*date|submission\s*date/i], -1);
              const hearingDateRaw = pickCol([/hearing\s*date/i], -1);

              const allDatesInRow = [...fullRowText.matchAll(/\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})\b/gi)]
                .map((m) => toIso(m[1]))
                .filter(Boolean);

              const issuedDate = toIso(issuedRaw) || allDatesInRow[0] || '';
              const dueDate = toIso(dueRaw) || '';
              const orderDate = toIso(orderDateRaw) || (/order|drc-?07|asmt-?12|apl-?04/i.test(`${typeVal} ${descVal}`) ? issuedDate : '');
              const replyDate =
                toIso(replyDateRaw) ||
                (!/order|apl-?04|hearing|adjourn|reminder/i.test(`${typeVal} ${descVal} ${statusVal}`) &&
                /apl-?01|appeal\s*filed/i.test(`${typeVal} ${descVal} ${statusVal}`)
                  ? issuedDate
                  : '');
              const hearingDate = toIso(hearingDateRaw) || '';
              const maxEventDate = [issuedDate, orderDate, replyDate, hearingDate].filter(Boolean).sort().pop() || '';

              const explicitSec73InRow = /\b(?:u\/s|under\s*section|sec(?:tion)?\.?)\s*73\b/i.test(`${typeVal} ${descVal} ${statusVal} ${fullRowText}`);
              const explicitSec74InRow = /\b(?:u\/s|under\s*section|sec(?:tion)?\.?)\s*74\b/i.test(`${typeVal} ${descVal} ${statusVal} ${fullRowText}`);
              const secM = `${descVal} ${typeVal} ${fullRowText}`.match(/\b(?:u\/s|under\s*section|sec(?:tion)?\.?)\s*(\d+[A-Z]?(?:\(\d+\))?)/i);
              const inferredSection =
                (explicitSec73InRow ? '73' : secM?.[1]) ||
                (/scrutiny\s+of\s+returns|asmt-?1[012]/i.test(`${typeVal} ${descVal}`)
                  ? '61'
                  : /determination\s+of\s+tax|drc-?01/i.test(`${typeVal} ${descVal}`)
                    ? (explicitSec74InRow && !explicitSec73InRow ? '74' : '73')
                    : /general\s*penalty|\bpenalty\b.*\b125\b|\bsec(?:tion)?\s*125\b/i.test(`${typeVal} ${descVal}`)
                      ? '125'
                      : '');
              const formM = fullRowText.match(/\b(DRC-?01A|DRC-?01B|DRC-?01C|DRC-?01|DRC-?05|DRC-?06|DRC-?07|ASMT-?10|ASMT-?11|ASMT-?12|APL-?01|APL-?02|APL-?04|APL-?05|GSTR-?3A|REG-?17|ADT-?01|ADT-?02)\b/i);
              const inferredFormType =
                (formM ? formM[1].toUpperCase() : '') ||
                (/intimating\s+discrepancies.*ASMT-?10/i.test(descVal)
                  ? 'ASMT-10'
                  : /show\s+cause\s+notice.*DRC-?01/i.test(descVal)
                    ? 'DRC-01'
                    : '');

              // Strictly skip Section 46 Defaulter, Enforcement Case (MOV / Sec 129/130), Voluntary Payment (DRC-03), and Registration/Amendment Orders: never fetch and never open!
              const isSec46Defaulter = Boolean(
                inferredSection === '46' ||
                /\bGSTR-?3A\b|return\s*defaulter|notice\s+to\s+(?:a\s+)?(?:return\s+)?defaulter|defaulter\s+notice|assessment\s+of\s+non[\s-]*filers|\b(?:u\/s|sec(?:tion)?\.?|section)\s*46\b/i.test(
                  `${typeVal} ${descVal} ${fullRowText}`
                )
              );
              const isEnforcementRow = Boolean(
                inferredSection === '129' ||
                inferredSection === '130' ||
                (/\benforcement\s*case\b|\bMOV-?\d{1,2}\b|\b(?:u\/s|sec(?:tion)?\.?|section)\s*(?:129|130)\b/i.test(
                  `${typeVal} ${descVal} ${fullRowText}`
                ) &&
                  !/^(?:61|73|74|107|112|125)$/i.test(inferredSection) &&
                  !/\b(?:drc-?01\b|drc-?07|asmt-?1[02]|apl-?0[14])\b/i.test(inferredFormType))
              );
              const isVoluntaryPaymentRow = Boolean(
                /(?:intimation\s+(?:of|for)\s+)?voluntary\s*payment|\bform\s*(?:gst\s*)?drc-?03[a-b]?\b|\bDRC-?03\b/i.test(
                  `${typeVal} ${descVal} ${statusVal}`
                ) &&
                !/\b(?:show\s*cause\s*notice|asmt-?1[02]|drc-?01\b|drc-?07|apl-?0[14])\b/i.test(`${typeVal} ${descVal}`)
              );
              const isRegistrationOrderRow = Boolean(
                (/\bREG-?(?:0[1-9]|1[0-689]|2\d|30)\b|\b(?:new\s+|suo\s*moto\s+)?registration\b|\border\s*(?:for|of)\s*(?:new\s*)?(?:registration|amendment|cancellation\s+of\s+registration|revocation)\b|\bamendment\s+of\s+(?:core|non[-\s]?core|registration)\b|\bapplication\s+for\s+(?:new\s+)?(?:registration|amendment)\b|\bapproval\s+of\s+registration\b|\bregistration\s*certificate\b/i.test(
                  `${typeVal} ${descVal} ${statusVal} ${fullRowText}`
                ) || /^\s*(?:new\s*registration|registration|amendment)\s*$/i.test(typeVal)) &&
                !/\b(?:show\s*cause\s*notice|drc-?01[a-c]?\b|drc-?07|asmt-?1[02]|apl-?0[14]|demand\s*order|order\s*(?:for|of)\s*determination|order\s*creating\s*demand|determination\s*of\s*tax|scrutiny\s*of\s*returns|general\s*penalty|audit|summon)\b/i.test(
                  `${inferredFormType} ${typeVal} ${descVal} ${statusVal}`
                )
              );
              if (isSec46Defaulter || isEnforcementRow || isVoluntaryPaymentRow || isRegistrationOrderRow) {
                rowsOut.push({
                  skippedByPolicy: true,
                  referenceNo: refVal || strictIdCellRaw || typeVal || 'Row',
                  date: orderDate || issuedDate || '',
                  skipReason: isSec46Defaulter
                    ? 'Excluded: Return Defaulter (Sec 46 / GSTR-3A)'
                    : isEnforcementRow
                      ? 'Excluded: Enforcement Case (MOV / Sec 129-130)'
                      : isVoluntaryPaymentRow
                        ? 'Excluded: Voluntary Payment (DRC-03)'
                        : 'Excluded: Registration / Amendment Order',
                });
                return;
              }

              const amtM = fullRowText.match(/(?:Rs\.?|INR|₹|Demand)\s*[:\-]?\s*([\d,]+(?:\.\d{1,2})?)/i);
              const dmdM = fullRowText.match(/\b(?:Demand\s*ID)\s*[:\-]?\s*([A-Z0-9/-]{6,26})\b/i);

              const findRowViewTrigger = (trEl) => {
                const candidates = Array.from(
                  trEl.querySelectorAll(
                    'a, button, span[ng-click], span[data-ng-click], i[ng-click], td[ng-click], td[data-ng-click], [onclick], [role="button"]'
                  )
                );
                const isMyAppTrigger = (c) =>
                  /myapp|my\s*applications?|openApp|viewApp|appStatus|appTrack|trackApp/i.test(
                    `${c.getAttribute('href') || ''} ${c.getAttribute('ng-click') || ''} ${c.getAttribute('data-ng-click') || ''} ${c.getAttribute('onclick') || ''} ${c.getAttribute('title') || ''} ${c.textContent || ''}`
                  );
                const isDlOnly = (c) =>
                  /download|fa-download|fa-file-pdf|\bpdf\b/i.test(
                    `${c.className || ''} ${c.innerHTML || ''} ${c.getAttribute('ng-click') || ''} ${c.getAttribute('title') || ''} ${c.getAttribute('href') || ''}`
                  ) && !/view|open|detail|case|notice/i.test(`${c.textContent || ''} ${c.getAttribute('title') || ''} ${c.getAttribute('ng-click') || ''} ${c.getAttribute('data-ng-click') || ''}`);
                const nonDl = candidates.filter((c) => !isDlOnly(c) && !isMyAppTrigger(c));
                const refNormStr = String(refVal || strictIdCellRaw || '').replace(/\s+/g, '').toUpperCase();
                return (
                  nonDl.find((c) => /^\s*view(?:\s+case|\s+details)?\s*$/i.test((c.textContent || '').trim())) ||
                  nonDl.find((c) => Boolean(c.querySelector('i.fa-eye, span.glyphicon-eye-open'))) ||
                  nonDl.find((c) =>
                    /view|case|detail|proceed|openNotice|noticeDetail|getNotice|getOrder|folder/i.test(
                      `${c.getAttribute('ng-click') || ''} ${c.getAttribute('data-ng-click') || ''} ${c.getAttribute('onclick') || ''} ${c.getAttribute('title') || ''}`
                    )
                  ) ||
                  nonDl.find((c) => /case|notice|order|adjud|detail/i.test(c.getAttribute('href') || '')) ||
                  (refNormStr && refNormStr.length >= 6
                    ? nonDl.find((c) => String(c.textContent || '').replace(/\s+/g, '').toUpperCase().includes(refNormStr))
                    : null) ||
                  nonDl[0] ||
                  null
                );
              };

              const findRowDownloadFallback = (trEl) =>
                trEl.querySelector('a[href*="/document/"], a[href*="/bodocument/"], a[ng-click*="download" i], a[data-ng-click*="download" i], button[ng-click*="download" i]') ||
                Array.from(trEl.querySelectorAll('a, button, span[ng-click], span[data-ng-click], div[ng-click], i[ng-click], [onclick], [role="button"]')).find((c) =>
                  /\.pdf\b|download|fa-download|fa-file-pdf|getdoc/i.test(`${c.textContent || ''} ${c.className || ''} ${c.innerHTML || ''} ${c.getAttribute('title') || ''} ${c.getAttribute('ng-click') || ''} ${c.getAttribute('data-ng-click') || ''}`)
                ) ||
                null;

              const effectiveRef = refVal || `ROW-${issuedDate || pageNum}-${tIdx}-${rIdx}`;
              const viewEl = findRowViewTrigger(tr);
              const dlFallbackEl = findRowDownloadFallback(tr);
              const markerId = `cly_view_${secLabel.replace(/\W+/g, '')}_${subTabName.replace(/\W+/g, '')}_p${pageNum}_${tIdx}_${rIdx}`;
              const dlMarkerId = `cly_rowdl_${secLabel.replace(/\W+/g, '')}_${subTabName.replace(/\W+/g, '')}_p${pageNum}_${tIdx}_${rIdx}`;
              if (viewEl) viewEl.setAttribute('data-clientify-view-id', markerId);
              if (dlFallbackEl) dlFallbackEl.setAttribute('data-clientify-dl-id', dlMarkerId);
              const rowMatchTokens = [
                refVal,
                strictIdCellRaw,
                issuedRaw,
                typeVal,
                descVal.slice(0, 40),
              ]
                .map((x) => String(x || '').replace(/\s+/g, ' ').trim())
                .filter((x) => x && x.length >= 3);

              const rowIsAppeal = Boolean(
                /Filter:(?:Type:)?Appeal/i.test(subTabName) ||
                /\bappeal\b|appeal\s*admitted|apl-?0[1245]/i.test(`${typeVal} ${descVal} ${statusVal}`)
              );
              const known = matchKnown(effectiveRef, inferredSection, issuedDate, rowIsAppeal);
              const knownStage = known ? (known.status === 'Drop' || known.status === 'Demand' ? 3 : known.status === 'Filed' ? 2 : 1) : 0;
              const rowStatusStage = /order|drop|demand|adjudicat|drc-?07|asmt-?12|apl-?04/i.test(`${statusVal} ${typeVal}`)
                ? 3
                : /reply\s*filed|submitted|hearing|appeal\s*(?:filed|admitted)|apl-?0[12]/i.test(`${statusVal} ${typeVal}`)
                  ? 2
                  : 1;
              const isStatusUpgrade = Boolean(known && rowStatusStage > knownStage);
              const isAfterCutoff = !cutoff || (maxEventDate && maxEventDate > cutoff);
              const rowLooksDropClosed = /\b(?:ASMT-?12|DRC-?05|DRPRC|drop(?:ped)?|drop\s*order|order\s+of\s+acceptance|accepted\s+reply|appeal\s+allowed)\b/i.test(
                `${statusVal} ${typeVal} ${descVal}`
              );
              const needsOutcomeOrMultiAttRefresh = Boolean(
                known &&
                ((known.status === 'Demand' && rowLooksDropClosed) ||
                  (!known.syncedMultiOrder && Number(known.orderDocCount || 0) <= 1))
              );
              const isKnownFullyClosedAndComplete = Boolean(
                known &&
                (known.status === 'Drop' || known.status === 'Demand') &&
                known.hasOrderDoc &&
                known.taxPeriod &&
                !needsOutcomeOrMultiAttRefresh
              );
              const rowStatusClean = String(statusVal || '').trim().toLowerCase();
              const knownPortalClean = String(known?.portalStatus || '').trim().toLowerCase();
              const portalStatusChanged = Boolean(known && rowStatusClean && knownPortalClean && rowStatusClean !== knownPortalClean);
              const rowShowsOrderOrEscalate = /\border|drop|demand|accept|asmt-?12|drc-?07|apl-?04|recommend|73|74|dispos|adjud/i.test(`${statusVal} ${typeVal}`);
              const isKnownOpenOrIncomplete = Boolean(
                !known ||
                (!known.hasNoticeDoc && !known.hasOrderDoc) ||
                !known.taxPeriod ||
                (!cutoff && known.status !== 'Drop' && known.status !== 'Demand') ||
                portalStatusChanged ||
                needsOutcomeOrMultiAttRefresh ||
                (rowShowsOrderOrEscalate && !known.hasOrderDoc)
              );

              let isTargetRelevant = false;
              let matchedTargetId = '';
              let targetMatchRank = 0;
              if (targetRec) {
                const normTok = (v) => String(v || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
                const targetIdsRaw = [
                  targetRec.referenceNo,
                  targetRec.arn,
                  targetRec.replyReferenceNo,
                  targetRec.caseNo,
                  targetRec.oioRefNo,
                  targetRec.demandId,
                ]
                  .map((x) => String(x || '').trim().toUpperCase())
                  .filter((x) => x && x.length >= 4);
                const targetIdsNorm = targetIdsRaw.map(normTok).filter((x) => x.length >= 4);
                const refUp = String(effectiveRef || '').trim().toUpperCase();
                const refNorm = normTok(effectiveRef);
                const rowNorm = normTok(fullRowText);
                const rowUp = String(fullRowText || '').toUpperCase();

                const hitId =
                  (refUp && targetIdsRaw.includes(refUp)) ||
                  (refNorm && targetIdsNorm.includes(refNorm));
                const rowHasAnyTargetId =
                  targetIdsRaw.some((tid) => rowUp.includes(tid)) ||
                  targetIdsNorm.some((tid) => rowNorm.includes(tid));

                const targetDates = [
                  targetRec.issuedDate,
                  targetRec.filedDate,
                  targetRec.orderDate,
                  targetRec.hearingDate,
                ]
                  .map((d) => toIso(d))
                  .filter(Boolean);
                const rowDateSet = new Set([issuedDate, orderDate, replyDate, hearingDate, ...allDatesInRow].filter(Boolean));
                const matchedByDate = targetDates.length > 0 && targetDates.some((td) => rowDateSet.has(td));

                const targetCat = targetRec.category === 'Appeal' ? 'Appeal' : 'Notice';
                const sameCategory = targetCat === 'Appeal' ? rowIsAppeal : !rowIsAppeal;
                const sameSection =
                  inferredSection && targetRec.section && String(targetRec.section).toUpperCase().includes(String(inferredSection).toUpperCase());
                const tFyM = String(targetRec.taxPeriod || '').match(/(20\d{2})/);
                const rFyM = String(fullRowText || '').match(/(20\d{2})\s*[-–]\s*\d{2,4}/);
                const sameFyOrNoConflict = !tFyM?.[1] || !rFyM?.[1] || tFyM[1] === rFyM[1];

                if (hitId || rowHasAnyTargetId) {
                  matchedTargetId = targetRec.id || '';
                  targetMatchRank = 3;
                  isTargetRelevant = true;
                } else if (matchedByDate && sameCategory) {
                  targetMatchRank = 2;
                  isTargetRelevant = true;
                } else if (matchedByDate && !isAfterCutoff) {
                  targetMatchRank = 2;
                  isTargetRelevant = true;
                } else if (sameCategory && sameSection && sameFyOrNoConflict) {
                  targetMatchRank = 1;
                  isTargetRelevant = true;
                }
              }

              const isReminderRow = Boolean(
                /\breminder\b|\bfirst\s*reminder\b|\bsecond\s*reminder\b|\bthird\s*reminder\b|\bpersonal\s*hearing\b/i.test(
                  `${typeVal} ${descVal} ${statusVal}`
                )
              );
              const isAppealAdmittedRow = Boolean(
                rowIsAppeal &&
                !/\bnot\s+admitted\b|\bdeficiency\b|\brejected\s+as\s+deficien|\bwithdrawn\b/i.test(`${typeVal} ${descVal} ${statusVal}`) &&
                /(?:\bappeal\s*(?:admitted|submitted|filed|pending|under\s*process)\b|\badmitted\b|\bapl-?0[12]\b|\bpending(?:\s+for\s+(?:personal\s+)?(?:hearing|order))?\b|\bhearing\s*(?:fixed|scheduled|notice)?\b|\bnotice\s+issued\b|\bsubmitted\b)/i.test(
                  `${typeVal} ${descVal} ${statusVal} ${fullRowText}`
                )
              );
              const isAppealOrderRow = Boolean(
                rowIsAppeal &&
                (orderDate ||
                  rowStatusStage >= 3 ||
                  /order\s*(?:passed|issued|confirmed|modified)|appellate\s*order|order\s*(?:in|for)\s*appeal|disposed|adjudicated|decided|apl-?04|appeal\s*(?:allowed|rejected|dismissed|partly\s*allowed|remanded)/i.test(`${typeVal} ${descVal} ${statusVal}`))
              );
              const isAppealHearingOnlyRow = Boolean(
                rowIsAppeal &&
                !isAppealOrderRow &&
                !/\bappeal\s*(?:admitted|submitted|filed)\b|\bapl-?0[124]\b/i.test(`${typeVal} ${descVal}`) &&
                /\b(?:personal\s+hearing|hearing\s*(?:notice|fixed|scheduled)|adjourn|reminder)\b/i.test(`${typeVal} ${descVal} ${statusVal}`)
              );
              const isAppealAlreadyCompleted = Boolean(
                rowIsAppeal &&
                known &&
                (known.status === 'Drop' || known.status === 'Demand') &&
                known.hasOrderDoc &&
                known.taxPeriod &&
                (known.syncedMultiOrder || Number(known.orderDocCount || 0) >= 2)
              );
              const isOpenAppealAdmitted = Boolean(
                rowIsAppeal &&
                !isAppealOrderRow &&
                !isAppealAlreadyCompleted &&
                isAppealAdmittedRow
              );
              const incrementalAppealHearingOnly = Boolean(
                !targetRec &&
                cutoff &&
                !inspectAllRows &&
                !isAfterCutoff &&
                !isStatusUpgrade &&
                known &&
                isOpenAppealAdmitted
              );

              // NEVER skip open / incomplete / post-cutoff rows ("jb last date ke baad koi bhi new column dikhe usko open kr ke check kre")!
              const needsInspect = targetRec
                ? isTargetRelevant
                : rowIsAppeal
                  ? Boolean(
                      !isAppealAlreadyCompleted &&
                      (isAfterCutoff || isAppealAdmittedRow || isAppealOrderRow || isReminderRow)
                    )
                  : Boolean(
                      inspectAllRows ||
                      isAfterCutoff ||
                      isStatusUpgrade ||
                      isReminderRow ||
                      !isKnownFullyClosedAndComplete ||
                      isKnownOpenOrIncomplete
                    );

              const skipReason = needsInspect
                ? ''
                : isKnownFullyClosedAndComplete
                  ? `Already complete in Vault (${known.status}${known.taxPeriod ? ` • FY ${known.taxPeriod}` : ''})`
                  : isAppealAlreadyCompleted
                    ? `Appeal already complete (${known.status})`
                    : rowIsAppeal
                      ? `Appeal status "${statusVal || 'Excluded'}" did not need open-folder scan`
                      : cutoff && !isAfterCutoff
                        ? `Older than cutoff <= ${cutoff}`
                        : 'Skipped by filter';

              rowsOut.push({
                markerId: viewEl ? markerId : '',
                dlMarkerId: dlFallbackEl ? dlMarkerId : '',
                rowMatchTokens,
                subTabName,
                pageNum,
                dateFrom,
                dateTo,
                referenceNo: effectiveRef,
                caseId: strictCellId || effectiveRef,
                demandId: dmdM?.[1] || '',
                matchedTargetId,
                targetMatchRank,
                type: typeVal,
                formType: inferredFormType,
                description: descVal,
                section: inferredSection,
                issuedDate,
                dueDate,
                orderDate,
                replyDate,
                hearingDate,
                maxEventDate,
                statusText: statusVal,
                demandAmount: amtM ? Number(amtM[1].replace(/,/g, '')) : undefined,
                sourceSection: `${secLabel}${subTabName ? ` (${subTabName})` : ''}${pageNum > 1 ? ` p${pageNum}` : ''}`,
                isReminderRow,
                isAppealHearingOnlyRow,
                isAppealOrderRow,
                isAfterCutoff,
                isOpenAppealAdmitted,
                incrementalAppealHearingOnly,
                needsInspect,
                skipReason,
                isStatusUpgrade,
                knownCaseSummary: known || null,
              });
            });
          });
          return rowsOut;
        };

        const getTablePageSignature = () =>
          Array.from(document.querySelectorAll('table tbody tr'))
            .filter((tr) => tr.offsetParent !== null)
            .map((tr) => (tr.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80))
            .join('||');

        const collectAllPagesForView = async (subTabName, filterTag = null) => {
          const seenPageSigs = new Set();
          const out = [];
          let pagesHere = 1;
          for (let pageNum = 1; pageNum <= 15; pageNum++) {
            await waitTableSettled('', 4200);
            const sig = getTablePageSignature();
            if (!sig || (pageNum > 1 && seenPageSigs.has(sig))) break;
            seenPageSigs.add(sig);
            pagesHere = Math.max(pagesHere, pageNum);
            const taggedRows = parseVisibleRows(subTabName, pageNum, '', '').map((r) => ({
              ...r,
              ...(filterTag
                ? {
                    filterCol: filterTag.col,
                    filterVal: filterTag.val,
                    sourceSectionKind:
                      filterTag.val === 'Appeal' || /appeal\s*admitted|apl-?0[14]|appeal/i.test(`${r.type} ${r.description} ${r.statusText}`)
                        ? 'Appeal'
                        : r.sourceSectionKind,
                  }
                : {}),
            }));
            out.push(...taggedRows);

            const pagControls = Array.from(
              document.querySelectorAll(
                '.pagination a, .pagination button, ul.pagination li a, .dir-pagination-controls a, .dataTables_paginate a, [ng-click*="page" i], [ng-click*="Page" i], a[aria-label*="Next" i]'
              )
            ).filter((el) => {
              if (el.closest('header, nav.navbar, footer, .disabled, li.disabled, li.active')) return false;
              if (
                el.disabled ||
                el.classList.contains('disabled') ||
                el.getAttribute('aria-disabled') === 'true' ||
                el.getAttribute('ng-disabled') === 'true' ||
                el.offsetParent === null
              ) {
                return false;
              }
              const st = window.getComputedStyle(el);
              if (st.pointerEvents === 'none' || st.opacity === '0') return false;
              return true;
            });

            const exactNextNum = pagControls.find(
              (el) => (el.textContent || '').replace(/\s+/g, '').trim() === String(pageNum + 1)
            );
            const nextArrow =
              exactNextNum ||
              pagControls.find((el) => {
                const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
                const lbl = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`;
                return /^(?:next|›|»|>)$/i.test(t) || /\bnext\b/i.test(lbl);
              });
            if (!nextArrow) break;

            try { nextArrow.scrollIntoView?.({ block: 'nearest' }); } catch {}
            try { nextArrow.click(); } catch { break; }
            await wait(700);
            await waitTableSettled(sig, 4200);
            const newSig = getTablePageSignature();
            if (!newSig || newSig === sig) break;
          }
          return { rows: out, pagesHere };
        };

        const visibleTableForFilters = Array.from(document.querySelectorAll('table')).find(
          (t) => !t.querySelector('table') && !t.closest('header, nav, footer') && t.offsetParent !== null
        );
        const typeInp = visibleTableForFilters ? findColFilterInput(visibleTableForFilters, /\btype\b/i) : null;
        const descInp = visibleTableForFilters ? findColFilterInput(visibleTableForFilters, /notice\s*\/?\s*desc|description/i) : null;

        if (phaseCfg.kind === 'prep') {
          await waitTableSettled('', 7000);
          // Select 100 entries per page cleanly without breaking Angular ng-options select values
          const pageSizeSelect = Array.from(document.querySelectorAll('select')).find((sel) => {
            if (sel.closest('header, nav, footer') || sel.offsetParent === null) return false;
            const opts = Array.from(sel.options).map((o) => (o.textContent || o.value || '').trim());
            const looksLikeYearOrMonth = opts.some((x) => /\b(?:20\d{2}|jan|feb|mar|apr)\b/i.test(x));
            if (looksLikeYearOrMonth) return false;
            return opts.some((x) => /\b(?:100|50)\b/.test(x)) && opts.some((x) => /\b(?:10|25|20)\b/.test(x));
          });
          if (pageSizeSelect) {
            const opt100 =
              Array.from(pageSizeSelect.options).find((o) => /\b100\b/.test((o.textContent || o.value || '').trim())) ||
              Array.from(pageSizeSelect.options)
                .filter((o) => /\d+/.test((o.textContent || o.value || '').trim()))
                .sort((a, b) => {
                  const na = Number(((b.textContent || b.value || '').match(/\d+/) || [0])[0]);
                  const nb = Number(((a.textContent || a.value || '').match(/\d+/) || [0])[0]);
                  return na - nb;
                })[0];
            if (opt100 && pageSizeSelect.value !== opt100.value) {
              try {
                opt100.selected = true;
                pageSizeSelect.value = opt100.value;
                pageSizeSelect.dispatchEvent(new Event('input', { bubbles: true }));
                pageSizeSelect.dispatchEvent(new Event('change', { bubbles: true }));
                if (window.angular) {
                  const sc = window.angular.element(pageSizeSelect).scope?.();
                  if (sc && typeof sc.$applyAsync === 'function') sc.$applyAsync();
                }
                await wait(900);
                await waitTableSettled('', 5000);
              } catch {}
            }
          } else {
            const btn100 = Array.from(document.querySelectorAll('a, button')).find((b) => {
              if (b.closest('header, nav, footer, .modal') || b.offsetParent === null) return false;
              if (!/^\s*100\s*$/.test((b.textContent || '').trim())) return false;
              const pTxt = (b.parentElement?.innerText || '').replace(/\s+/g, ' ');
              return /\b10\b/.test(pTxt) && /\b25\b/.test(pTxt) && /\b50\b/.test(pTxt);
            });
            if (btn100 && !btn100.classList.contains('active') && btn100.getAttribute('disabled') === null) {
              try {
                btn100.click();
                await wait(900);
                await waitTableSettled('', 5000);
              } catch {}
            }
          }

          const discoverDistinctTypes = () => {
            if (!visibleTableForFilters) return [];
            const allHeaderRows = Array.from(visibleTableForFilters.querySelectorAll('thead tr'));
            const headerTitles = allHeaderRows[0]
              ? Array.from(allHeaderRows[0].querySelectorAll('th, td')).map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase())
              : [];
            const typeColIdx = headerTitles.findIndex((h) => /\btype\b|category|application\s*type/i.test(h));
            const found = [];
            const seenLow = new Set();
            if (typeColIdx >= 0) {
              Array.from(visibleTableForFilters.querySelectorAll('tbody tr')).forEach((tr) => {
                if (tr.offsetParent === null) return;
                const tds = Array.from(tr.querySelectorAll('td'));
                const val = (tds[typeColIdx]?.textContent || '').replace(/\s+/g, ' ').trim();
                if (!val || emptyMsgRe.test(val)) return;
                if (/return\s*defaulter|assessment\s+of\s+non[\s-]*filers|\bsec(?:tion)?\.?\s*46\b|\benforcement\s*case\b|voluntary\s*payment|\bdrc-?03\b/i.test(val)) return;
                const low = val.toLowerCase();
                if (!seenLow.has(low)) {
                  seenLow.add(low);
                  found.push(val);
                }
              });
            }
            return found;
          };

          const discoveredTypes = discoverDistinctTypes();
          const hasNextPage = Array.from(
            document.querySelectorAll(
              '.pagination a, .pagination button, ul.pagination li a, .dir-pagination-controls a, .dataTables_paginate a, [ng-click*="page" i], [ng-click*="Page" i], a[aria-label*="Next" i]'
            )
          ).some((el) => {
            if (el.closest('header, nav.navbar, footer, .disabled, li.disabled, li.active')) return false;
            if (el.disabled || el.classList.contains('disabled') || el.getAttribute('aria-disabled') === 'true' || el.offsetParent === null) return false;
            const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
            const lbl = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`;
            return /^(?:2|next|›|»|>)$/i.test(t) || /\bnext\b/i.test(lbl);
          });
          const refInp = visibleTableForFilters
            ? findColFilterInput(visibleTableForFilters, /ref(?:erence)?\s*(?:no|number|id)|case\s*id|\barn\b|notice\s*\/?\s*(?:demand\s*|order\s*)?(?:id|ref)|(?:notice|order)\s*(?:id|ref)/i)
            : null;
          const tabNames = Array.from(document.querySelectorAll('.nav-tabs a, [role="tab"]'))
            .filter((el) => {
              if (el.closest('header, nav.navbar')) return false;
              const t = (el.textContent || '').trim();
              return t && /notice|order|additional|intimation|asmt|drc|appeal/i.test(t) && !el.closest('li.active');
            })
            .map((el) => (el.textContent || '').trim())
            .filter(Boolean);

          const postCutoffRows = cutoff
            ? parseVisibleRows('Main', 1).filter((r) => Boolean(r && r.isAfterCutoff))
            : [];

          return {
            blocked: false,
            hasTypeInp: Boolean(typeInp),
            hasDescInp: Boolean(descInp),
            hasRefInp: Boolean(refInp),
            hasNextPage,
            discoveredTypes,
            tabNames: Array.from(new Set(tabNames)),
            postCutoffRows,
            rows: [],
            totalPagesScanned: 1,
          };
        }

        if (phaseCfg.kind === 'ref' && phaseCfg.val) {
          const refInp = visibleTableForFilters
            ? findColFilterInput(visibleTableForFilters, /ref(?:erence)?\s*(?:no|number|id)|case\s*id|\barn\b|notice\s*\/?\s*(?:demand\s*|order\s*)?(?:id|ref)|(?:notice|order)\s*(?:id|ref)/i)
            : null;
          if (refInp) {
            setFilterVal(refInp, String(phaseCfg.val));
            await wait(1100);
            await waitTableSettled('', 4500);
            const collected = await collectAllPagesForView('Main');
            setFilterVal(refInp, '');
            await wait(900);
            await waitTableSettled('', 3500);
            return {
              blocked: portalErrRe.test(`${window.location.href} ${document.body?.innerText || ''}`),
              rows: collected.rows,
              totalPagesScanned: collected.pagesHere,
            };
          }
          return { blocked: false, rows: [], totalPagesScanned: 1 };
        }

        if (phaseCfg.kind === 'type' && typeInp) {
          const tp = String(phaseCfg.val || '');
          setFilterVal(typeInp, tp);
          await wait(1100);
          await waitTableSettled('', 4500);
          const tagCol = /appeal/i.test(tp) ? `Filter:Type:Appeal` : `Filter:Type:${tp}`;
          const collected = await collectAllPagesForView(tagCol, { col: 'type', val: tp });
          if (!phaseCfg.skipClearAfter) {
            setFilterVal(typeInp, '');
            await wait(900);
            await waitTableSettled('', 3500);
          }
          return {
            blocked: portalErrRe.test(`${window.location.href} ${document.body?.innerText || ''}`),
            rows: collected.rows,
            totalPagesScanned: collected.pagesHere,
          };
        }

        if (phaseCfg.kind === 'desc' && descInp) {
          const dv = String(phaseCfg.val || 'Notice');
          setFilterVal(descInp, dv);
          await wait(1100);
          await waitTableSettled('', 4500);
          const descTag = /^notice$/i.test(dv) ? 'Filter:Notice' : `Filter:${dv}`;
          const collected = await collectAllPagesForView(descTag, { col: 'desc', val: dv });
          setFilterVal(descInp, '');
          await wait(950);
          await waitTableSettled('', 3800);
          return {
            blocked: portalErrRe.test(`${window.location.href} ${document.body?.innerText || ''}`),
            rows: collected.rows,
            totalPagesScanned: collected.pagesHere,
          };
        }

        if (phaseCfg.kind === 'tab' && phaseCfg.tabName) {
          const tb = Array.from(document.querySelectorAll('.nav-tabs a, [role="tab"]')).find(
            (el) => !el.closest('header, nav.navbar') && (el.textContent || '').trim().toLowerCase() === phaseCfg.tabName.toLowerCase()
          );
          if (tb) {
            try { tb.click(); } catch {}
            await wait(1300);
            await waitTableSettled('', 4500);
            const collected = await collectAllPagesForView(phaseCfg.tabName);
            return {
              blocked: portalErrRe.test(`${window.location.href} ${document.body?.innerText || ''}`),
              rows: collected.rows,
              totalPagesScanned: collected.pagesHere,
            };
          }
          return { blocked: false, rows: [], totalPagesScanned: 1 };
        }

        // 'main' phase: reset any leftover column filters, collect unfiltered pages, and reset back to Page 1
        if (visibleTableForFilters) {
          let cleared = false;
          visibleTableForFilters.querySelectorAll('thead input').forEach((inp) => {
            if (inp.value) {
              setFilterVal(inp, '');
              cleared = true;
            }
          });
          if (cleared) {
            await wait(650);
            await waitTableSettled('', 3500);
          }
        }
        const collected = await collectAllPagesForView(phaseCfg.subTabName || 'Main');
        const p1ResetBtn = Array.from(
          document.querySelectorAll('.pagination a, .pagination button, ul.pagination li a, .dir-pagination-controls a, .dataTables_paginate a')
        ).find((el) => !el.closest('header, nav.navbar, .disabled, li.disabled, li.active') && el.offsetParent !== null && /^(?:1|first|«)$/i.test((el.textContent || '').replace(/\s+/g, '').trim()));
        if (p1ResetBtn) {
          try { p1ResetBtn.click(); await wait(550); } catch {}
        }
        return {
          blocked: portalErrRe.test(`${window.location.href} ${document.body?.innerText || ''}`),
          rows: collected.rows,
          totalPagesScanned: collected.pagesHere,
        };
      };

      const runListScan = async () => {
        const execPhase = (phaseCfg, timeoutMs = 26000) =>
          execMainTimeout(
            gstTabId,
            runListPhaseInPage,
            [sec.label, sec.sectionKind, secCutoffIso, knownCases, isFullOrInitialScan, targetNotice, phaseCfg],
            timeoutMs,
            `List Scan (${phaseCfg.label || phaseCfg.kind})`
          ).catch(() => ({ blocked: true, serviceError: true, rows: [], totalPagesScanned: 0 }));

        const prep = await execPhase({ kind: 'prep', label: '100 rows & Type discovery' }, 24000);
        if (prep?.blocked) return prep;

        const mergedRowMap = new Map();
        let totalPagesScanned = Number(prep?.totalPagesScanned || 1);
        const mergePhaseRows = (list) => {
          for (const r of list || []) {
            const key = String(r.referenceNo || r.caseId || r.demandId || `${r.issuedDate}|${r.section}|${r.type}`)
              .replace(/\s+/g, '')
              .toUpperCase();
            const prev = mergedRowMap.get(key);
            if (!prev) {
              mergedRowMap.set(key, r);
            } else {
              const useNewDom = Boolean(r.markerId || r.dlMarkerId);
              mergedRowMap.set(key, {
                ...prev,
                markerId: useNewDom ? (r.markerId || prev.markerId) : prev.markerId,
                dlMarkerId: useNewDom ? (r.dlMarkerId || prev.dlMarkerId) : prev.dlMarkerId,
                rowMatchTokens: r.rowMatchTokens?.length ? r.rowMatchTokens : prev.rowMatchTokens,
                pageNum: useNewDom ? r.pageNum : prev.pageNum,
                subTabName: useNewDom ? r.subTabName : prev.subTabName,
                filterCol: useNewDom ? (r.filterCol || '') : (prev.filterCol || ''),
                filterVal: useNewDom ? (r.filterVal || '') : (prev.filterVal || ''),
                sourceSectionKind:
                  prev.sourceSectionKind === 'Appeal' || r.sourceSectionKind === 'Appeal'
                    ? 'Appeal'
                    : (r.sourceSectionKind || prev.sourceSectionKind),
                issuedDate: prev.issuedDate || r.issuedDate,
                dueDate: prev.dueDate || r.dueDate,
                orderDate: [prev.orderDate, r.orderDate].filter(Boolean).sort().pop() || '',
                replyDate: [prev.replyDate, r.replyDate].filter(Boolean).sort().pop() || '',
                hearingDate: [prev.hearingDate, r.hearingDate].filter(Boolean).sort().pop() || '',
                maxEventDate: [prev.maxEventDate, r.maxEventDate].filter(Boolean).sort().pop() || '',
                matchedTargetId: prev.matchedTargetId || r.matchedTargetId || '',
                targetMatchRank: Math.max(Number(prev.targetMatchRank || 0), Number(r.targetMatchRank || 0)),
                needsInspect: Boolean(prev.needsInspect || r.needsInspect),
                isStatusUpgrade: Boolean(prev.isStatusUpgrade || r.isStatusUpgrade),
                demandAmount: prev.demandAmount ?? r.demandAmount,
              });
            }
          }
        };

        const hasRelevantTargetFound = () =>
          Array.from(mergedRowMap.values()).some((r) => Boolean(r.matchedTargetId || (r.targetMatchRank && r.targetMatchRank >= 2)));
        const isTargetOnlyAppeal = targetNotice?.category === 'Appeal';
        const isTargetOnlyNotice = Boolean(targetNotice && targetNotice.category !== 'Appeal');
        const allowNotices = targetNotice ? !isTargetOnlyAppeal : (scopeCategory === 'Notice' || scopeCategory === 'Both');
        const allowAppeals = targetNotice ? !isTargetOnlyNotice : (scopeCategory === 'Appeal' || scopeCategory === 'Both');
        const discoveredTypes = Array.isArray(prep?.discoveredTypes) ? prep.discoveredTypes : [];
        if (Array.isArray(prep?.postCutoffRows) && prep.postCutoffRows.length > 0) {
          const matchingPostCutoff = prep.postCutoffRows.filter((r) => {
            if (!r || r.skippedByPolicy) return true;
            const rApp = /appeal|appeal\s*admitted|apl-?0[1245]/i.test(`${r.type || ''} ${r.description || ''} ${r.statusText || ''}`);
            return rApp ? allowAppeals : allowNotices;
          });
          mergePhaseRows(matchingPostCutoff);
        }

        if (targetNotice && prep?.hasRefInp) {
          const targetRefToken = targetNotice.referenceNo || targetNotice.oioRefNo || targetNotice.arn || '';
          if (targetRefToken && targetRefToken.length >= 6) {
            await progress(`Step 1/4: Searching Ref No "${targetRefToken}" directly...`);
            const refRes = await execPhase({ kind: 'ref', val: targetRefToken, label: `Ref:${targetRefToken}` }, 18000);
            if (!refRes?.blocked) {
              mergePhaseRows(refRes?.rows);
            }
          }
        }

        if (prep?.hasTypeInp && !(targetNotice && hasRelevantTargetFound())) {
          const orderedTypePasses = [];
          const addTypePass = (label) => {
            if (!orderedTypePasses.some((x) => x.toLowerCase() === label.toLowerCase())) {
              orderedTypePasses.push(label);
            }
          };
          const hasTypeMatching = (rx) => discoveredTypes.some((t) => rx.test(t));

          if (allowNotices) {
            if (discoveredTypes.length === 0 || hasTypeMatching(/scrutiny\s+of\s+returns/i)) {
              addTypePass('Scrutiny Of Returns');
            }
            if (discoveredTypes.length === 0 || hasTypeMatching(/determination\s+of\s+tax/i)) {
              addTypePass('Determination Of Tax');
            }
            for (const dt of discoveredTypes) {
              if (
                !/scrutiny\s+of\s+returns|determination\s+of\s+tax|\bappeal\b|new\s*registration|registration|amendment|enforcement|voluntary\s*payment|refund|lut|letter\s*of\s*undertaking|return\s*defaulter/i.test(
                  dt
                )
              ) {
                addTypePass(dt);
              }
            }
          }
          if (allowAppeals && (discoveredTypes.length === 0 || prep.hasNextPage || hasTypeMatching(/\bappeal\b/i))) {
            addTypePass('Appeal');
          }

          for (let tpIdx = 0; tpIdx < orderedTypePasses.length; tpIdx++) {
            const tp = orderedTypePasses[tpIdx];
            if (targetNotice && hasRelevantTargetFound()) break;
            const isLastPass = tpIdx === orderedTypePasses.length - 1;
            const skipClearAfter = Boolean(isLastPass && !prep.hasNextPage && discoveredTypes.length > 0 && !(targetNotice && !hasRelevantTargetFound()));
            await progress(`Step 1/4: Filtering "${sec.label}" by Type = "${tp}"...`);
            const res = await execPhase({ kind: 'type', val: tp, skipClearAfter, label: `Type:${tp}` }, 24000);
            if (res?.blocked) return res;
            totalPagesScanned = Math.max(totalPagesScanned, Number(res?.totalPagesScanned || 1));
            mergePhaseRows(res?.rows);
          }
        } else if (prep?.hasDescInp && allowNotices && !(targetNotice && hasRelevantTargetFound())) {
          await progress(`Step 1/4: Filtering "${sec.label}" by Notice...`);
          const res = await execPhase({ kind: 'desc', val: 'Notice', label: 'Desc:Notice' }, 24000);
          if (res?.blocked) return res;
          totalPagesScanned = Math.max(totalPagesScanned, Number(res?.totalPagesScanned || 1));
          mergePhaseRows(res?.rows);
        }

        // Only run unfiltered Main sweep when Type filter wasn't active, returned 0 rows, >100 rows existed, or target wasn't found yet
        const needMainFallbackSweep =
          !prep?.hasTypeInp ||
          (mergedRowMap.size === 0 && (allowNotices || !prep?.hasTypeInp)) ||
          Boolean(prep?.hasNextPage && allowNotices) ||
          Boolean(targetNotice && !hasRelevantTargetFound());
        if (needMainFallbackSweep) {
          await progress(`Step 1/4: Reading remaining "${sec.label}" rows...`);
          const mainRes = await execPhase({ kind: 'main', subTabName: 'Main', label: 'Main List' }, 24000);
          if (mainRes?.blocked) return mainRes;
          totalPagesScanned = Math.max(totalPagesScanned, Number(mainRes?.totalPagesScanned || 1));
          mergePhaseRows(mainRes?.rows);
        }

        const tabNames = Array.isArray(prep?.tabNames) ? prep.tabNames : [];
        if (tabNames.length > 0 && !prep?.hasTypeInp && !(targetNotice && hasRelevantTargetFound())) {
          for (const tabName of tabNames) {
            await progress(`Step 1/4: Scanning tab "${tabName}"...`);
            const tabRes = await execPhase({ kind: 'tab', tabName, label: tabName }, 22000);
            if (tabRes?.blocked) continue;
            totalPagesScanned = Math.max(totalPagesScanned, Number(tabRes?.totalPagesScanned || 1));
            mergePhaseRows(tabRes?.rows);
          }
          await execPhase({ kind: 'main', subTabName: 'Main', label: 'Reset Main' }, 18000).catch(() => {});
        }

        return { blocked: false, rows: Array.from(mergedRowMap.values()), totalPagesScanned };
      };

      let listScan = await runListScan();
      if (listScan?.blocked && sec.required) {
        await progress(`"${sec.label}" showed GST Service Error — resetting cleanly via Dashboard & retrying once...`);
        await recoverToDashboardCleanly();
        await sleep(1200);
        const retriedMove = await navigateToNoticeSection(sec, false);
        if (retriedMove === true) {
          await sleep(1400);
          listScan = await runListScan();
        }
      }

      if (listScan?.blocked) {
        stepWarnings.push(`"${sec.label}" showed GST Portal Service Error / unavailable.`);
        await recoverToDashboardCleanly();
        if (sec.required && collectedByKey.size === 0) {
          throw new Error(`GST Portal "${sec.label}" returned Service Error / Access Denied. Please reopen Dashboard and retry.`);
        }
        continue;
      }

      scannedSections.push(sec.label);
      const rawAllRows = Array.isArray(listScan?.rows) ? listScan.rows : [];
      // Preserve Filter:Appeal sourceSectionKind ('Appeal') cleanly so Notices & Appeals never clash
      const scopeAllowsNotices = targetNotice ? targetNotice.category !== 'Appeal' : (scopeCategory === 'Notice' || scopeCategory === 'Both');
      const scopeAllowsAppeals = targetNotice ? targetNotice.category === 'Appeal' : (scopeCategory === 'Appeal' || scopeCategory === 'Both');
      const allRows = [];
      for (const r of rawAllRows) {
        if (r?.skippedByPolicy) {
          pushPortalSkip({ referenceNo: r.referenceNo, date: r.date, reason: r.skipReason });
          continue;
        }
        const rawId = String(r.referenceNo || r.caseId || r.demandId || `${r.issuedDate}|${r.section}|${r.type}`)
          .replace(/\s+/g, '')
          .toUpperCase();
        if (!rawId) continue;
        const effectiveKind =
          r.sourceSectionKind ||
          (/appeal|appeal\s*admitted|apl-?0[1245]/i.test(`${r.type || ''} ${r.description || ''} ${r.statusText || ''}`)
            ? 'Appeal'
            : sec.sectionKind || 'Notice');
        if (!targetNotice) {
          if (effectiveKind === 'Appeal' && !scopeAllowsAppeals) continue;
          if (effectiveKind !== 'Appeal' && !scopeAllowsNotices) continue;
        }
        const cKey = `${effectiveKind}::${rawId}`;
        if (collectedByKey.has(cKey) || visitedCaseKeys.has(cKey)) continue;
        allRows.push({ ...r, sourceSectionKind: effectiveKind, _canonKey: cKey });
      }
      const rawToInspectAll = allRows.filter((r) => r.needsInspect);
      const hasPrimaryAppealInList = rawToInspectAll.some((r) => r.sourceSectionKind === 'Appeal' && !r.isAppealHearingOnlyRow);
      // Do NOT open redundant standalone Personal Hearing rows under Type=Appeal when Primary Appeal (Admitted / Order) rows already exist —
      // UNLESS a post-cutoff hearing row has no primary Appeal in this batch (e.g., new PH issued after last sync date for an old Appeal)!
      let rawToInspect = rawToInspectAll;
      if (!targetNotice) {
        const nonHearingOrPrimary = rawToInspectAll.filter((r) => !(r.sourceSectionKind === 'Appeal' && r.isAppealHearingOnlyRow));
        const postCutoffAppealHearings = hasPrimaryAppealInList
          ? []
          : rawToInspectAll.filter((r) => r.sourceSectionKind === 'Appeal' && r.isAppealHearingOnlyRow && r.isAfterCutoff);
        if (hasPrimaryAppealInList) {
          rawToInspect = nonHearingOrPrimary;
        } else if (postCutoffAppealHearings.length > 0) {
          rawToInspect = [...nonHearingOrPrimary, ...postCutoffAppealHearings];
        } else {
          const soloAppealHearings = rawToInspectAll
            .filter((r) => r.sourceSectionKind === 'Appeal' && r.isAppealHearingOnlyRow)
            .sort((a, b) => (b.hearingDate || b.issuedDate || '').localeCompare(a.hearingDate || a.issuedDate || ''));
          rawToInspect = soloAppealHearings.length > 0 ? [...nonHearingOrPrimary, soloAppealHearings[0]] : nonHearingOrPrimary;
        }
      }
      let toInspect = rawToInspect;
      if (targetNotice && rawToInspect.length > 0) {
        const bestRank = Math.max(...rawToInspect.map((r) => Number(r.targetMatchRank || 0)));
        if (bestRank >= 2) {
          toInspect = rawToInspect.filter((r) => Number(r.targetMatchRank || 0) === bestRank);
        } else {
          const exactTargetHits = rawToInspect.filter((r) => Boolean(r.matchedTargetId));
          if (exactTargetHits.length > 0) toInspect = exactTargetHits;
        }
      } else {
        // Ordered Phase Workflow:
        // Phase 1: Scrutiny Of Returns (Sec 61 ASMT-10 first)
        // Phase 2: Determination Of Tax (Sec 73/74 DRC-01 SCN -> Demand/Drop Order -> PH Reminder)
        // Phase 3: Other Notice Types (Sec 125 / Audit / Summons)
        // Phase 4: Appeal (Order Passed / Appeal Admitted FIRST -> never re-open older Hearings)
        const getPhaseWeight = (r) => {
          if (r.sourceSectionKind === 'Appeal') {
            if (/\bappeal\s*admitted\b|\badmitted\b/i.test(`${r.description || ''} ${r.statusText || ''}`)) return 40;
            if (r.isAppealOrderRow) return 42;
            if (!r.isAppealHearingOnlyRow) return 41;
            return 45;
          }
          const meta = `${r.type || ''} ${r.description || ''} ${r.formType || ''} Sec${r.section || ''}`;
          if (/scrutiny\s+of\s+returns|\bsec\s*61\b|Sec61\b|ASMT-?1[012]/i.test(meta)) {
            return /intimating\s+discrepancies|ASMT-?10/i.test(meta) ? 10 : 12;
          }
          if (/determination\s+of\s+tax|\bsec\s*7[34]\b|Sec7[34]\b|DRC-?0[17]/i.test(meta)) {
            if (/show\s*cause\s*notice|DRC-?01\b/i.test(meta)) return 20;
            if (r.isReminderRow && !r.orderDate) return 28;
            return 22;
          }
          return r.isReminderRow && !r.orderDate ? 35 : 30;
        };
        toInspect = [...rawToInspect].sort((a, b) => {
          const wa = getPhaseWeight(a);
          const wb = getPhaseWeight(b);
          if (wa !== wb) return wa - wb;
          const aDate = a.issuedDate || a.replyDate || a.maxEventDate || '9999-12-31';
          const bDate = b.issuedDate || b.replyDate || b.maxEventDate || '9999-12-31';
          return aDate.localeCompare(bDate);
        });
      }
      const skippedHere = allRows.length - rawToInspectAll.length;
      skippedCount += skippedHere;
      if (skippedHere > 0) {
        const inspectedSet = new Set(toInspect);
        for (const r of allRows) {
          if (!inspectedSet.has(r)) {
            pushPortalSkip({
              referenceNo: r.referenceNo || r.caseId || 'Case',
              date: r.orderDate || r.issuedDate || '',
              reason: r.skipReason || (secCutoffIso ? `Skipped <= ${secCutoffIso}` : 'Skipped'),
            });
          }
        }
      }

      await progress(
        `"${sec.label}" (${listScan.totalPagesScanned || 1} page(s)): Found ${allRows.length} unique item(s), inspecting ${toInspect.length} one-by-one (skipped ${skippedHere} <= ${secCutoffIso || 'none'})...`
      );

      const coveredFolderCaseIds = new Set();
      const coveredFolderRefKeys = new Set();
      const coveredAppealCaseIds = new Set();
      const coveredAppealChildRefs = new Set();

      for (let i = 0; i < toInspect.length; i++) {
        const row = toInspect[i];
        const rowCanonKey = row._canonKey || String(row.referenceNo || row.caseId || i).toUpperCase();
        const rowCidUp = String(row.caseId || '').replace(/\s+/g, '').toUpperCase();
        const rowRefCleanUp = String(row.referenceNo || '').replace(/\s+/g, '').toUpperCase();
        if (visitedCaseKeys.has(rowCanonKey) || collectedByKey.has(rowCanonKey)) continue;
        if (row.sourceSectionKind !== 'Appeal' && (coveredFolderRefKeys.has(rowCanonKey) || (rowCidUp && coveredFolderCaseIds.has(rowCidUp)))) continue;
        if (
          row.sourceSectionKind === 'Appeal' &&
          ((rowCidUp && coveredAppealCaseIds.has(rowCidUp)) ||
            (rowRefCleanUp && coveredAppealChildRefs.has(rowRefCleanUp)))
        ) {
          continue;
        }
        visitedCaseKeys.add(rowCanonKey);

        try {
        await progress(
          `Step 2/4: Opening Case Folder ${i + 1}/${toInspect.length} (${row.referenceNo || row.type || 'Case'}${row.pageNum > 1 ? ` • Page ${row.pageNum}` : ''})...`
        );

        let listReadyCheck = { portalError: false, hasRows: false, stillInFolder: false };
        for (let lr = 0; lr < 4; lr++) {
          listReadyCheck = await execMainTimeout(
            gstTabId,
            () => {
              const txt = document.body?.innerText || '';
              const portalError = /Service\s*Error|Service\s*Unavailable|Error\s*Page|HTTP\s*Status\s*5\d{2}|Internal\s*Server\s*Error|An\s+error\s+occurred\s+while\s+processing|Sorry\s+for\s+the\s+inconvenience|Unable\s+to\s+process\s+your\s+request|Access\s*Denied|Request\s*Rejected|\/error\/|\/services\/error|\/litserv\/error/i.test(
                `${window.location.href} ${txt}`
              );
              const hasListFilters = Array.from(document.querySelectorAll('table thead input')).some((el) => el.offsetParent !== null);
              const folderTabHit = Array.from(
                document.querySelectorAll('.left-menu a, .side-menu a, .nav-tabs a, .nav-pills a, .list-group a, .list-group li, [role="tab"]')
              ).some((el) => !el.closest('header, nav.navbar') && el.offsetParent !== null && /\b(?:intimation|replies|hearing|orders)\b/i.test(el.textContent || ''));
              const hasBackOnly = Array.from(document.querySelectorAll('a, button, input[type="button"], input[type="submit"]')).some(
                (el) => !el.closest('header, nav.navbar, table') && el.offsetParent !== null && /^\s*(?:<\s*)?back(?:\s+to\s+(?:list|search|cases|notices?))?\s*$/i.test((el.textContent || el.value || '').trim())
              );
              const stillInFolder = Boolean((folderTabHit && !hasListFilters) || (hasBackOnly && /Case\s*(?:Details|Reference|ID)|Proceeding\s*Details/i.test(txt) && !hasListFilters));
              const visibleRows = Array.from(document.querySelectorAll('table tbody tr')).filter((tr) => tr.offsetParent !== null);
              const hasEmptyMsg = /no\s+(?:matching\s+)?(?:record|notice|order|appeal|case|data)s?/i.test(txt);
              return {
                portalError,
                hasRows: !stillInFolder && (visibleRows.length > 0 || hasEmptyMsg || hasListFilters),
                stillInFolder,
              };
            },
            [],
            12000,
            'Check List Ready'
          ).catch(() => ({ portalError: false, hasRows: false, stillInFolder: false }));
          if (listReadyCheck.portalError || listReadyCheck.stillInFolder || listReadyCheck.hasRows) break;
          await sleep(600);
        }

        if (listReadyCheck.portalError || listReadyCheck.stillInFolder || !listReadyCheck.hasRows) {
          const recMove = await navigateToNoticeSection(sec, Boolean(listReadyCheck.portalError));
          if (recMove === 'SERVICE_ERROR') {
            await recoverToDashboardCleanly();
            await sleep(1000);
            await navigateToNoticeSection(sec, false);
          }
          await sleep(900);
        }

        let caseDetails = null;
        let folderPortalError = false;

        if (row.markerId || row.referenceNo || (Array.isArray(row.rowMatchTokens) && row.rowMatchTokens.length > 0)) {
          const clickedView = await execMainTimeout(
            gstTabId,
            async (mId, refNoHint, rowTokensHint, subTabHint, targetPageNum, filterColHint, filterValHint) => {
              const wait = (ms) => new Promise((r) => setTimeout(r, ms));
              const norm = (v) => String(v || '').replace(/\s+/g, '').toUpperCase();
              try {
                window.onbeforeunload = null;
                window.print = () => {};
                window.alert = () => {};
                window.confirm = () => true;
              } catch {}
              const waitSettledQuick = async (maxMs = 4000) => {
                const s0 = Date.now();
                while (Date.now() - s0 < maxMs) {
                  const dm = document.getElementById('dimmer') || document.querySelector('.dimmer-holder');
                  const dmHide = !dm || ['none', 'hidden', '0'].includes(window.getComputedStyle(dm).display) || window.getComputedStyle(dm).opacity === '0' || dm.offsetParent === null;
                  if (dmHide) break;
                  await wait(280);
                }
                await wait(350);
              };
              const applyInputSafe = (inp, val) => {
                if (!inp) return;
                try {
                  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
                  if (setter) setter.call(inp, val);
                  else inp.value = val;
                  inp.dispatchEvent(new Event('input', { bubbles: true }));
                  inp.dispatchEvent(new Event('change', { bubbles: true }));
                  if (window.angular) {
                    const ngEl = window.angular.element(inp);
                    const ngModel = ngEl.controller('ngModel');
                    const sc = ngEl.scope?.() || ngEl.isolateScope?.();
                    if (ngModel && sc && typeof sc.$applyAsync === 'function') {
                      sc.$applyAsync(() => {
                        ngModel.$setViewValue(val);
                        ngModel.$render();
                      });
                    } else {
                      ngEl.triggerHandler('change');
                    }
                  }
                } catch {}
              };
              const findHeaderInp = (tbl, colRe) => {
                if (!tbl) return null;
                const rows = Array.from(tbl.querySelectorAll('thead tr'));
                const titles = rows[0] ? Array.from(rows[0].querySelectorAll('th, td')) : [];
                for (let c = 0; c < titles.length; c++) {
                  if (!colRe.test((titles[c]?.textContent || '').trim())) continue;
                  const direct = titles[c]?.querySelector('input[type="text"], input:not([type])');
                  if (direct) return direct;
                  for (let r = 1; r < rows.length; r++) {
                    const inp = rows[r]?.querySelectorAll('th, td')[c]?.querySelector('input[type="text"], input:not([type])');
                    if (inp) return inp;
                  }
                }
                return null;
              };
              const isDownloadTrigger = (c) => {
                if (!c) return false;
                if (c.hasAttribute('download')) return true;
                const meta = `${c.textContent || ''} ${c.getAttribute('title') || ''} ${c.getAttribute('aria-label') || ''} ${c.getAttribute('ng-click') || ''} ${c.getAttribute('data-ng-click') || ''} ${c.getAttribute('onclick') || ''} ${c.getAttribute('href') || ''}`;
                if (/\b(?:download|export|pdf)\b|fa-download|glyphicon-download|downloadDoc|downloadPdf/i.test(meta) && !/\bview\b|viewCase|caseDetail/i.test(meta)) return true;
                if (c.querySelector('i.fa-download, span.glyphicon-download, i.fa-file-pdf-o')) return true;
                return false;
              };
              const findRefRowEl = () => {
                const visibleRows = Array.from(document.querySelectorAll('table tbody tr')).filter(
                  (tr) => tr.offsetParent !== null && !tr.closest('.left-menu, .side-menu')
                );
                const refUpper = norm(refNoHint);
                if (refUpper && !/^ROW-/.test(refUpper)) {
                  const direct = visibleRows.find((tr) => norm(tr.innerText).includes(refUpper));
                  if (direct) return direct;
                }
                const tokens = (Array.isArray(rowTokensHint) ? rowTokensHint : []).map(norm).filter((t) => t.length >= 4);
                if (tokens.length > 0) {
                  let bestRow = null;
                  let bestScore = 0;
                  for (const tr of visibleRows) {
                    const rowTxt = norm(tr.innerText);
                    let score = 0;
                    for (const tok of tokens) {
                      if (rowTxt.includes(tok)) score++;
                    }
                    if (score === tokens.length && score > 0) return tr;
                    if (score >= Math.min(2, tokens.length) && score > bestScore) {
                      bestScore = score;
                      bestRow = tr;
                    }
                  }
                  if (bestRow) return bestRow;
                }
                return null;
              };

              await waitSettledQuick(3500);

              if (subTabHint && subTabHint !== 'Main' && !subTabHint.startsWith('Filter:')) {
                const tb = Array.from(document.querySelectorAll('.nav-tabs a, [role="tab"]')).find((el) =>
                  !el.closest('header, nav.navbar') &&
                  (el.textContent || '').trim().toLowerCase() === subTabHint.toLowerCase()
                );
                if (tb && !tb.closest('li.active')) {
                  try { tb.click(); } catch {}
                  await wait(700);
                  await waitSettledQuick(3000);
                }
              }

              // Clear stale column filters BEFORE selecting 100 rows so an old Ref filter doesn't hide remaining notices
              const tblForFilter = Array.from(document.querySelectorAll('table')).find((t) => !t.querySelector('table') && t.offsetParent !== null);
              if (!findRefRowEl() && tblForFilter) {
                let clearedAny = false;
                tblForFilter.querySelectorAll('thead input').forEach((inp) => {
                  if (inp.value) {
                    applyInputSafe(inp, '');
                    clearedAny = true;
                  }
                });
                if (clearedAny) {
                  await wait(650);
                  await waitSettledQuick(3000);
                }
              }

              // Re-select 100/50/max rows per page cleanly without breaking Angular ng-options select values
              if (!findRefRowEl()) {
                const pgSel = Array.from(document.querySelectorAll('select')).find((sel) => {
                  if (sel.closest('header, nav, footer') || sel.offsetParent === null) return false;
                  const opts = Array.from(sel.options).map((o) => (o.textContent || o.value || '').trim());
                  if (opts.some((x) => /\b(?:20\d{2}|jan|feb|mar|apr)\b/i.test(x))) return false;
                  return opts.some((x) => /\b(?:100|50)\b/.test(x)) && opts.some((x) => /\b(?:10|25|20)\b/.test(x));
                });
                const opt100 = pgSel
                  ? Array.from(pgSel.options).find((o) => /\b100\b/.test((o.textContent || o.value || '').trim())) ||
                    Array.from(pgSel.options)
                      .filter((o) => /\d+/.test((o.textContent || o.value || '').trim()))
                      .sort((a, b) => Number(((b.textContent || b.value || '').match(/\d+/) || [0])[0]) - Number(((a.textContent || a.value || '').match(/\d+/) || [0])[0]))[0]
                  : null;
                if (pgSel && opt100 && pgSel.value !== opt100.value) {
                  try {
                    opt100.selected = true;
                    pgSel.value = opt100.value;
                    pgSel.dispatchEvent(new Event('input', { bubbles: true }));
                    pgSel.dispatchEvent(new Event('change', { bubbles: true }));
                    if (window.angular) {
                      const sc = window.angular.element(pgSel).scope?.();
                      if (sc && typeof sc.$applyAsync === 'function') sc.$applyAsync();
                    }
                    await wait(1150);
                    await waitSettledQuick(4500);
                  } catch {}
                } else if (!pgSel) {
                  const btn100 = Array.from(document.querySelectorAll('a, button')).find((b) => {
                    if (b.closest('header, nav, footer, .modal') || b.offsetParent === null) return false;
                    if (!/^\s*100\s*$/.test((b.textContent || '').trim())) return false;
                    const pTxt = (b.parentElement?.innerText || '').replace(/\s+/g, ' ');
                    return /\b10\b/.test(pTxt) && /\b25\b/.test(pTxt) && /\b50\b/.test(pTxt);
                  });
                  if (btn100 && !btn100.classList.contains('active') && btn100.getAttribute('disabled') === null) {
                    try {
                      btn100.click();
                      await wait(1150);
                      await waitSettledQuick(4500);
                    } catch {}
                  }
                }
              }

              // Re-apply Type / Desc filter if row still not mounted on current page
              if (!findRefRowEl() && filterColHint && filterValHint && tblForFilter) {
                const colRe = filterColHint === 'type' ? /\btype\b/i : /notice\s*\/?\s*desc|description/i;
                const inp = findHeaderInp(tblForFilter, colRe);
                if (inp) {
                  applyInputSafe(inp, filterValHint);
                  await wait(1100);
                  await waitSettledQuick(4500);
                }
              }

              // Shortcut: filter directly by Reference No / Case ID / Notice-Order ID column if still not found on Page 1
              if (!findRefRowEl() && refNoHint && !/^ROW-/i.test(String(refNoHint)) && tblForFilter) {
                const refInp = findHeaderInp(tblForFilter, /ref(?:erence)?\s*(?:no|number|id)|case\s*id|\barn\b|notice\s*\/?\s*(?:demand\s*|order\s*)?(?:id|ref)|(?:notice|order)\s*(?:id|ref)/i);
                if (refInp) {
                  applyInputSafe(refInp, refNoHint);
                  await wait(1100);
                  await waitSettledQuick(4000);
                }
              }

              let el = mId ? document.querySelector(`[data-clientify-view-id="${mId}"]`) : null;
              if (el && isDownloadTrigger(el)) el = null;
              // Navigate cleanly by currentPage vs desiredPage without spinning infinitely when pagination cannot advance
              if ((!el || el.offsetParent === null) && !findRefRowEl()) {
                const desiredPage = Math.max(1, Number(targetPageNum) || 1);
                let prevPageNumSeen = -1;
                for (let step = 1; step <= 15; step++) {
                  if (findRefRowEl()) break;
                  const activeEl = document.querySelector(
                    '.pagination li.active, ul.pagination li.active, .dir-pagination-controls li.active, .dataTables_paginate .paginate_button.current'
                  );
                  const curPage = Number((activeEl?.textContent || '').replace(/\D/g, '')) || 1;
                  if (curPage === desiredPage && step > 1) break;
                  if (step > 1 && !numBtnHitPrev && curPage === prevPageNumSeen) break;
                  prevPageNumSeen = curPage;
                  const pagBtns = Array.from(
                    document.querySelectorAll(
                      '.pagination a, .pagination button, ul.pagination li a, .dir-pagination-controls a, .dataTables_paginate a, [ng-click*="page" i]'
                    )
                  ).filter(
                    (b) =>
                      !b.closest('header, nav, .disabled, li.disabled, li.active') &&
                      !b.disabled &&
                      b.getAttribute('aria-disabled') !== 'true' &&
                      b.offsetParent !== null
                  );
                  const numBtn = pagBtns.find((b) => (b.textContent || '').replace(/\s+/g, '').trim() === String(desiredPage));
                  var numBtnHitPrev = Boolean(numBtn);
                  const navBtn =
                    numBtn ||
                    (desiredPage < curPage
                      ? pagBtns.find((b) => /^(?:prev(?:ious)?|‹|<|first|«)$/i.test((b.textContent || '').trim()) || /prev|first/i.test(b.getAttribute('aria-label') || ''))
                      : pagBtns.find((b) => /^(?:next|›|»|>)$/i.test((b.textContent || '').trim()) || /next/i.test(b.getAttribute('aria-label') || '')));
                  if (!navBtn) break;
                  const beforeSig = Array.from(document.querySelectorAll('table tbody tr')).map((r) => r.innerText.slice(0, 40)).join('|');
                  navBtn.click();
                  await wait(700);
                  let changed = false;
                  for (let w = 0; w < 7; w++) {
                    const afterSig = Array.from(document.querySelectorAll('table tbody tr')).map((r) => r.innerText.slice(0, 40)).join('|');
                    if (afterSig && afterSig !== beforeSig) {
                      changed = true;
                      break;
                    }
                    await wait(300);
                  }
                  if (findRefRowEl() || numBtn || !changed) break;
                }
              }

              if (!el || el.offsetParent === null) {
                const trHit = findRefRowEl();
                if (trHit) {
                  const rawCandidates = Array.from(
                    trHit.querySelectorAll(
                      'a, button, span[ng-click], span[data-ng-click], i[ng-click], td[ng-click], td[data-ng-click], [onclick], [role="button"]'
                    )
                  ).filter((c) => c.offsetParent !== null && !isDownloadTrigger(c));
                  const isMyAppCandidate = (c) =>
                    /myapp|my\s*applications?|openApp|viewApp|appStatus|appTrack|trackApp/i.test(
                      `${c.getAttribute('href') || ''} ${c.getAttribute('ng-click') || ''} ${c.getAttribute('data-ng-click') || ''} ${c.getAttribute('onclick') || ''} ${c.getAttribute('title') || ''} ${c.textContent || ''}`
                    );
                  const candidates = rawCandidates.filter((c) => !isMyAppCandidate(c));
                  const refUpper = norm(refNoHint);
                  el =
                    candidates.find((c) => /^\s*view(?:\s+case|\s+details)?\s*$/i.test((c.textContent || '').trim())) ||
                    candidates.find((c) => Boolean(c.querySelector('i.fa-eye, span.glyphicon-eye-open'))) ||
                    candidates.find((c) =>
                      /view|caseDetail|openCase|proceed|openNotice|noticeDetail|getNotice|getOrder/i.test(
                        `${c.getAttribute('ng-click') || ''} ${c.getAttribute('data-ng-click') || ''} ${c.getAttribute('onclick') || ''} ${c.getAttribute('title') || ''}`
                      )
                    ) ||
                    (refUpper && !/^ROW-/.test(refUpper) ? candidates.find((c) => norm(c.textContent).includes(refUpper)) : null) ||
                    candidates[0] ||
                    null;
                }
              }
              if (!el) return false;
              el.scrollIntoView?.({ block: 'center' });
              el.click();
              return true;
            },
            [row.markerId, row.referenceNo, row.rowMatchTokens || [], row.subTabName || 'Main', row.pageNum || 1, row.filterCol || '', row.filterVal || ''],
            38000,
            'Open Case Folder Row'
          ).catch(() => false);

          if (clickedView) {
            await sleep(1100);
            const postClickTab = await chrome.tabs.get(gstTabId).catch(() => null);
            if (postClickTab && postClickTab.status !== 'complete') {
              await waitForTabComplete(gstTabId, 16000).catch(() => {});
            }

            const caseFolderScan = await execMainTimeout(
              gstTabId,
              async (isAppealRowHint, isTargetedCaseHint, hasListReplyDateHint) => {
                const wait = (ms) => new Promise((r) => setTimeout(r, ms));
                try {
                  window.onbeforeunload = null;
                  window.print = () => {};
                  window.alert = () => {};
                  window.confirm = () => true;
                } catch {}
                const folderErrRe = /Service\s*Error|Service\s*Unavailable|Error\s*Page|HTTP\s*Status\s*5\d{2}|Internal\s*Server\s*Error|An\s+error\s+occurred\s+while\s+processing|Sorry\s+for\s+the\s+inconvenience|Unable\s+to\s+process\s+your\s+request|Access\s*Denied|Request\s*Rejected|\/error\/|\/services\/error|\/litserv\/error/i;
                const checkHasFolderDom = () => {
                  const hrefNow = window.location.href;
                  const txt = document.body?.innerText || '';
                  const visibleTabs = Array.from(
                    document.querySelectorAll('.left-menu a, .side-menu a, .nav-tabs a, .nav-pills a, .nav-stacked a, .tab-left a, .list-group a, .list-group li, [role="tab"], aside a, .sidebar a')
                  ).filter((el) => !el.closest('header, nav.navbar, footer, table') && el.offsetParent !== null);
                  const explicitFolderTabs = visibleTabs.filter((el) =>
                    /\b(?:applications?|intimation|notices?|repl(?:y|ies)|hearing|submissions?|orders?|appeal)\b/i.test(el.textContent || '')
                  );
                  const folderTabHit =
                    explicitFolderTabs.some((el) => /\b(?:intimation|repl(?:y|ies)|hearing|submissions?|applications?)\b/i.test(el.textContent || '')) ||
                    explicitFolderTabs.length >= 2 ||
                    visibleTabs.some((el) => Boolean(el.closest('.left-menu, .side-menu, .nav-stacked')) && /\b(?:notices?|orders?|appeal|applications?)\b/i.test(el.textContent || ''));
                  if (
                    /\/services\/auth\/myapps\b/i.test(hrefNow) ||
                    (!folderTabHit && /\bSelect\s+Application\s+Type\b|\bApplication\s+Status\b.*\bSearch\b/i.test(txt))
                  ) {
                    return { txt, hasListFilters: true, inFolderNow: false, redirectedToMyApps: true };
                  }
                  const hasListFilters = Array.from(document.querySelectorAll('table thead input')).some((el) => el.offsetParent !== null);
                  const hasBackBtnNow = Array.from(document.querySelectorAll('a, button, input[type="button"], input[type="submit"]')).some(
                    (b) => b.offsetParent !== null && !b.closest('header, nav, table') && /^\s*(?:<\s*)?(?:back(?:\s+to\s+(?:list|search|cases|notices?))?|go\s*back)\s*$/i.test((b.textContent || b.value || '').trim())
                  );
                  const strictHeading = /Case\s*(?:Reference|Details|ID)|Proceeding\s*Details|Tax\s*Period(?:\s*\(s\))?|\bTax\s*Period\b|Date\s+of\s+Filing|Order\s*Details|Order\s+against\s+which\s+appeal|Appeal\s*(?:Details|Admitted)|Application\s*Details|\bAPL-?0[1245]\b|Show\s+Cause\s+Notice/i.test(txt);
                  const urlIsDetail = /\/(?:case|folder|notice|order|appeal|view)\b/i.test(hrefNow) && !/\/services\/auth\/notices(?:$|\?)/i.test(hrefNow);
                  const notMainList = !hasListFilters || (folderTabHit && hasBackBtnNow);
                  return {
                    txt,
                    hasListFilters,
                    inFolderNow: notMainList && (folderTabHit || ((hasBackBtnNow || urlIsDetail) && strictHeading)),
                  };
                };

                let bodyTxt = '';
                let portalErrorHit = false;
                for (let t = 0; t < 16; t++) {
                  const st = checkHasFolderDom();
                  bodyTxt = st.txt;
                  if (st.redirectedToMyApps) return { inFolder: false, redirectedToMyApps: true };
                  if (folderErrRe.test(`${window.location.href} ${bodyTxt}`)) {
                    portalErrorHit = true;
                    break;
                  }
                  if (st.inFolderNow) break;
                  await wait(600);
                }
                if (portalErrorHit) return { inFolder: false, portalError: true };
                await wait(1000);
                const finalDomCheck = checkHasFolderDom();
                bodyTxt = finalDomCheck.txt;
                if (folderErrRe.test(`${window.location.href} ${bodyTxt}`)) {
                  return { inFolder: false, portalError: true };
                }
                if (!finalDomCheck.inFolderNow) return { inFolder: false };

                const toIso = (raw) => {
                  const s = String(raw || '').trim();
                  if (!s) return '';
                  const ymd = s.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})/);
                  if (ymd) return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
                  const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
                  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
                  const mNames = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
                  const txtM = s.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s,-]+(\d{4})/);
                  if (txtM) {
                    const mm = mNames[txtM[2].slice(0, 3).toLowerCase()];
                    if (mm) return `${txtM[3]}-${mm}-${txtM[1].padStart(2, '0')}`;
                  }
                  return '';
                };

                const extractAllIso = (txt) => {
                  const out = [];
                  for (const m of String(txt || '').matchAll(/\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})\b/gi)) {
                    const iso = toIso(m[1]);
                    if (iso) out.push(iso);
                  }
                  return Array.from(new Set(out)).sort();
                };

                // Scoped Case-Folder tab discovery: NEVER inspect navbar header, footer, or inner tables
                const getTabButtons = () => {
                  let rawTabs = Array.from(
                    document.querySelectorAll(
                      '.nav-tabs a, .nav-pills a, .nav-stacked a, .tab-left a, .left-menu a, .side-menu a, .list-group a, .list-group li, [role="tab"], aside a, .sidebar a'
                    )
                  ).filter((el) => !el.closest('header, nav.navbar, footer, table, .breadcrumb'));
                  if (rawTabs.length === 0) {
                    const mainScope = document.querySelector('[ng-view], [data-ng-view], .content-wrapper, .main-content, main, .container-fluid') || document.body;
                    rawTabs = Array.from(mainScope.querySelectorAll('a, button, li')).filter(
                      (el) => !el.closest('header, nav.navbar, footer, table, .breadcrumb')
                    );
                  }
                  const out = [];
                  const seenLabel = new Set();
                  const classify = (txt) => {
                    if (
                      /^\s*(?:back|close|cancel|home|dashboard|services|download|print|search|logout|rectification|additional\s*document|withdrawal|remand|upload\s*offline)\b/i.test(
                        txt
                      )
                    ) {
                      return null;
                    }
                    if (
                      /^\s*(?:personal\s+)?hearings?(?:\s*(?:details|notices?|schedule|intimation))?\b|\b(?:personal\s+)?hearing\s*(?:notices?|schedule|intimation|details)\b|\bnotice\s+(?:for|of)\s+(?:personal\s+)?hearing\b|\bph\s*notices?\b|\badjournment\b/i.test(
                        txt
                      )
                    ) {
                      return 'Hearing';
                    }
                    if (/^\s*(?:intimations?|drc-?01a|asmt-?10)\b/i.test(txt)) return 'Intimation';
                    if (/^\s*notices?(?:\s*details|\s*\/\s*intimations?|\s*issued)?\s*$|\bshow\s*cause\s*notices?\b|\breminders?\b|\bscn\b/i.test(txt)) {
                      return 'Notice';
                    }
                    if (/^\s*repl(?:y|ies)(?:\s*details)?\b|\bsubmissions?\b|\bcounter\s*reply\b|\bwritten\s*submission/i.test(txt)) return 'Reply';
                    if (/^\s*appeal(?:\s*application|\s*details|\s*form|\s*admitted)?\b|\bapl-?0[125]\b/i.test(txt)) return 'Appeal';
                    if (/^\s*applications?\b/i.test(txt)) {
                      return isAppealRowHint || /\bapl-?0[1245]\b|appeal\s*admitted/i.test(bodyTxt) ? 'Appeal' : 'Notice';
                    }
                    if (/^\s*orders?(?:\s*details)?\s*$|^\s*adjudication\s*orders?\s*$|^\s*appellate\s*orders?\s*$/i.test(txt)) return 'Order';
                    return null;
                  };
                  rawTabs.forEach((el, idx) => {
                    const st = window.getComputedStyle(el);
                    if (st.display === 'none' || st.visibility === 'hidden' || el.offsetParent === null) return;
                    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
                    if (!txt || txt.length > 64) return;
                    const href = (el.getAttribute('href') || '').trim();
                    if (/^https?:\/\//i.test(href) && !href.includes('#')) return;
                    const kind = classify(txt);
                    if (!kind) return;
                    const k = `${kind}::${txt.toLowerCase()}`;
                    if (seenLabel.has(k)) return;
                    seenLabel.add(k);
                    const tabMarker = `cly_tab_${idx}_${Date.now().toString(36).slice(-3)}`;
                    el.setAttribute('data-clientify-tab-id', tabMarker);
                    out.push({ kind, label: txt, tabMarker });
                  });
                  return out;
                };

                const readActivePanelText = () => {
                  const activePane =
                    document.querySelector('.tab-pane.active, .right-panel, .detail-panel, .case-details, [ng-view], [data-ng-view], main') ||
                    document.body;
                  const clone = activePane.cloneNode(true);
                  clone.querySelectorAll('header, nav.navbar, footer, .left-menu, .side-menu, .sidebar, aside, script, style').forEach((n) => n.remove());
                  return (clone.innerText || clone.textContent || '').replace(/\s+/g, ' ').trim();
                };

                const parsePanelCardDates = (panelTxt) => {
                  const pull = (re) => {
                    const m = panelTxt.match(re);
                    return m?.[1] ? toIso(m[1]) : '';
                  };
                  const hearingMatches = [];
                  for (const m of panelTxt.matchAll(/(?:(?:Last|Next|Personal)?\s*Hearing\s*Date|Date\s+of\s+(?:Personal\s+)?Hearing|Hearing\s*(?:On|Fixed|Scheduled)\s*(?:On|Date)?|Adjourned\s*(?:To|Date))\s*[:|\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})/gi)) {
                    const iso = toIso(m[1]);
                    if (iso) hearingMatches.push(iso);
                  }
                  return {
                    issuedDate: pull(/(?:Notice\s*Date|Issue\s*Date|Date\s+of\s+(?:Issue|Issuance)|SCN\s*Date)\s*[:|\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})/i),
                    dueDate: pull(/(?:Due\s*Date(?:\s+for\s+(?:Reply|Filing))?|Reply\s+Due\s*Date)\s*[:|\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})/i),
                    filedDate: pull(/(?:Date\s+[Oo]f\s+Application(?:\s*\/\s*Case\s*Creation)?|Date\s+of\s+Filing(?:\s+of\s+(?:Reply|Appeal))?|Reply\s*(?:Filed\s*)?Date|Submission\s*Date|Appeal\s*Filing\s*Date|Application\s*Date|ARN\s*Date)\s*[:|\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})/i),
                    hearingDate: hearingMatches.sort().pop() || '',
                    orderDate: pull(/(?:Order\s*Date|Date\s+of\s+(?:the\s+)?Order(?:\s+in\s+(?:Original|Appeal))?|Adjudication\s*Order\s*Date|Appellate\s*Order\s*Date|OIA\s*Date|APL-?04\s*Date|DRC-?07\s*Date)\s*[:|\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})/i),
                  };
                };

                const scrapeTabTableAndMarkDl = (prefix, tabLabel, tabKind) => {
                  const items = [];
                  const tables = Array.from(document.querySelectorAll('table')).filter((tbl) => {
                    if (tbl.querySelector('table')) return false;
                    if (tbl.closest('header, nav.navbar, footer')) return false;
                    const st = window.getComputedStyle(tbl);
                    return st.display !== 'none' && st.visibility !== 'hidden' && tbl.offsetParent !== null;
                  });
                  tables.forEach((tbl, tIdx) => {
                    // Build colSpan/rowSpan-aware visual header titles (e.g. Hearing [colspan=2] -> Date | Place)
                    const headerRows = Array.from(tbl.querySelectorAll('thead tr'));
                    const colTitles = [];
                    const occupied = [];
                    headerRows.forEach((hr, rIdx) => {
                      if (!occupied[rIdx]) occupied[rIdx] = [];
                      let colCursor = 0;
                      Array.from(hr.querySelectorAll('th, td')).forEach((cell) => {
                        while (occupied[rIdx][colCursor]) colCursor++;
                        const cs = Math.max(1, Number(cell.colSpan) || 1);
                        const rs = Math.max(1, Number(cell.rowSpan) || 1);
                        const label = (cell.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
                        for (let r = 0; r < rs; r++) {
                          if (!occupied[rIdx + r]) occupied[rIdx + r] = [];
                          for (let c = 0; c < cs; c++) {
                            if (r === 0) {
                              colTitles[colCursor + c] = colTitles[colCursor + c]
                                ? `${colTitles[colCursor + c]} ${label}`.trim()
                                : label;
                            }
                            occupied[rIdx + r][colCursor + c] = true;
                          }
                        }
                        colCursor += cs;
                      });
                    });
                    const headers = colTitles.length > 0
                      ? colTitles
                      : Array.from(tbl.querySelectorAll('thead th, thead td')).map((th) =>
                          (th.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()
                        );
                    const docsColIdx = headers.findIndex(
                      (h) => /document|view\s*doc|attachment|notice.*copy|order.*copy/i.test(h) && !/^action/i.test(h)
                    );
                    const actionColIdx = headers.findIndex((h) => /^\s*actions?\s*$/i.test(h));
                    const pickCol = (cells, patterns, excludeRe = null) => {
                      const idx = headers.findIndex((h) => patterns.some((p) => p.test(h)) && (!excludeRe || !excludeRe.test(h)));
                      return idx >= 0 && cells[idx] !== undefined ? cells[idx] : '';
                    };
                    tbl.querySelectorAll('tbody tr').forEach((tr, rIdx) => {
                      const st = window.getComputedStyle(tr);
                      if (st.display === 'none' || tr.offsetParent === null) return;
                      const cells = Array.from(tr.querySelectorAll('td')).map((td) =>
                        (td.textContent || '').replace(/\s+/g, ' ').trim()
                      );
                      const fullRowTxt = cells.join(' | ');
                      if (!cells.length || /no\s+record|no\s+data/i.test(fullRowTxt)) return;

                      const rowDates = extractAllIso(fullRowTxt);
                      const colIssued = toIso(pickCol(cells, [/issued\s*on|issu.*date|notice\s*date|scn\s*date/i], /previous/i));
                      const colDue = toIso(pickCol(cells, [/due\s*date|reply\s*by/i]));
                      const colFiled = toIso(pickCol(cells, [/filing\s*date|date\s+of\s+filing|reply\s*date|submission\s*date|arn\s*date|application\s*date/i]));
                      const colHearing = toIso(pickCol(cells, [/^hearing(?:\s*date)?$|date\s+of\s+(?:personal\s+)?hearing|adjourned|next\s*date/i], /previous|place|status/i));
                      const colOrder = toIso(pickCol(cells, [/order\s*date|date\s+of\s+order|oia\s*date|apl-?04/i]));
                      const rawColRef = pickCol(cells, [/ref.*no|notice.*no|order.*no|reply\s*filed\s*against|arn|case.*id|oio/i]).split(/\s+/)[0] || '';
                      const strictRowRefM = fullRowTxt.match(/\b(ZD\d{2}[0-9A-Z]{8,16}|ZA\d{2}[0-9A-Z]{8,16}|AD\d{2}[0-9A-Z]{8,16}|(?:AA|AB|MA|MB)[0-9A-Z]{10,18})\b/i);
                      const isCleanId = (tok) =>
                        Boolean(
                          tok &&
                          tok.length >= 7 &&
                          !/\s/.test(tok) &&
                          /(?:.*\d){3,}/.test(tok) &&
                          !/^(?:REPLY|NOTICE|ORDERS?|DROP|ADJOURN|INTIMATION|ASMT|DRC|APL|MOV)-?/i.test(tok)
                        );
                      const colRef = isCleanId(rawColRef.toUpperCase())
                        ? rawColRef.toUpperCase()
                        : strictRowRefM?.[1]?.toUpperCase() || '';
                      const colDemandId = pickCol(cells, [/demand\s*id/i]);
                      const colStatus = pickCol(cells, [/status|stage|action\s*taken/i], /previous/i);

                      const rowTriggerEls = Array.from(
                        tr.querySelectorAll(
                          'a, button, span[ng-click], span[data-ng-click], div[ng-click], div[data-ng-click], i[ng-click], i[data-ng-click], [onclick], [role="button"]'
                        )
                      ).filter((el) => {
                        const td = el.closest('td');
                        const tdIdx = td ? Array.from(tr.children).indexOf(td) : -1;
                        if (actionColIdx >= 0 && tdIdx === actionColIdx) return false;
                        const cls = `${el.className || ''} ${el.innerHTML || ''}`;
                        const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
                        const ttl = `${el.getAttribute('title') || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('ng-click') || ''} ${el.getAttribute('data-ng-click') || ''} ${el.getAttribute('href') || ''}`;
                        const meta = `${cls} ${txt} ${ttl}`;
                        const hasPdfOrDlIcon = /fa-file-pdf|fa-download|glyphicon-download/i.test(meta);
                        const isExplicitDocAction = /\b(?:download|view|open)\s+(?:order|oio|document|pdf|notice|apl(?:-?0[1245])?|attachment)\b|getdoc|downloaddoc|downloadorder|openpdf/i.test(meta);
                        const isActionFormBtn = /\b(?:initiate\s*rectification|reply|file\s+appeal|adjourn|submit|edit|delete|cancel|back|pay|create|apply|print|view\s+case)\b/i.test(txt);
                        if (isActionFormBtn && !hasPdfOrDlIcon && !isExplicitDocAction && !/\.pdf\b/i.test(txt)) return false;
                        const inDocsColumn = Boolean(docsColIdx >= 0 && tdIdx === docsColIdx);
                        return (
                          hasPdfOrDlIcon ||
                          isExplicitDocAction ||
                          inDocsColumn ||
                          /\.pdf\b|\b(?:download|pdf|document|preview|view\s+(?:pdf|doc|notice|order|document)|gst\s*apl-?0[1245]|notice\s+for\s+personal\s+hearing)\b/i.test(meta)
                        );
                      });
                      const sortTriggerEls = [...rowTriggerEls].sort((a, b) => {
                        const ta = (a.textContent || '').trim();
                        const tb = (b.textContent || '').trim();
                        const score = (t) =>
                          /\bapl-?04\b/i.test(t)
                            ? 0
                            : /^(?:SR_|DOT_|DRC|AMYDT_|ADJDT_|MOV|APL)/i.test(t)
                              ? 1
                              : /\.pdf\b/i.test(t)
                                ? 2
                                : /\border\b/i.test(t)
                                  ? 3
                                  : 4;
                        return score(ta) - score(tb);
                      });
                      const attachmentNames = Array.from(
                        new Set(
                          sortTriggerEls
                            .map((el) => {
                              const rawT = (el.textContent || '').replace(/\s+/g, ' ').trim();
                              const pdfM = rawT.match(/([^|\n\r;,]{2,120}?\.pdf)\b/i)?.[1] || '';
                              return (pdfM || rawT).replace(/^(?:download|view|open)\s+/i, '').trim();
                            })
                            .filter(Boolean)
                        )
                      );
                      const dlEl = sortTriggerEls[0] || null;
                      const markerId = `${prefix}_${tIdx}_${rIdx}_${Date.now().toString(36).slice(-3)}`;
                      const rowMarker = `row_${prefix}_${tIdx}_${rIdx}_${Date.now().toString(36).slice(-3)}`;
                      tr.setAttribute('data-clientify-row-id', rowMarker);
                      if (dlEl) dlEl.setAttribute('data-clientify-dl-id', markerId);

                      items.push({
                        tabLabel,
                        cells,
                        text: fullRowTxt,
                        rowDates,
                        attachmentNames,
                        triggerCount: sortTriggerEls.length,
                        rowMarker,
                        colFields: {
                          referenceNo: colRef,
                          demandId: colDemandId,
                          statusText: colStatus,
                          issuedDate: colIssued || (tabKind === 'Notice' || tabKind === 'Intimation' ? rowDates[0] || '' : ''),
                          dueDate: colDue || '',
                          filedDate: colFiled || (tabKind === 'Reply' || tabKind === 'Appeal' ? rowDates[rowDates.length - 1] || '' : ''),
                          hearingDate: colHearing || (tabKind === 'Hearing' ? rowDates[rowDates.length - 1] || '' : ''),
                          orderDate: colOrder || (tabKind === 'Order' ? rowDates[rowDates.length - 1] || '' : ''),
                        },
                        markerId: dlEl ? markerId : '',
                      });
                    });
                  });

                  const panelTxt = readActivePanelText();
                  const cardFields = parsePanelCardDates(panelTxt);

                  // Detect standalone PDF download links on Case Details cards/panels (especially Appeal APPLICATIONS attached 73/74 OIO & APL-01 PDFs!)
                  if (items.length === 0 || tabKind === 'Appeal' || tabKind === 'Order') {
                    const activeScope =
                      document.querySelector('.tab-pane.active, [ng-view], [data-ng-view], main') || document.body;
                    const standaloneDl = Array.from(
                      activeScope.querySelectorAll('a[href*="/document/"], a[href*="/bodocument/"], a[ng-click*="download" i], a[data-ng-click*="download" i], a[ng-click*="pdf" i], a[ng-click*="order" i], button[ng-click*="download" i], button[ng-click*="pdf" i], span[ng-click*="download" i], a')
                    ).filter((el) => {
                      if (el.closest('header, nav.navbar, footer, .left-menu, .side-menu') || el.offsetParent === null) return false;
                      if (el.closest('table tbody tr') && items.length > 0) return false;
                      if (el.getAttribute('data-clientify-dl-id')) return false;
                      const meta = `${el.textContent || ''} ${el.className || ''} ${el.innerHTML || ''} ${el.getAttribute('href') || ''} ${el.getAttribute('ng-click') || ''} ${el.getAttribute('data-ng-click') || ''} ${el.getAttribute('title') || ''}`;
                      return /fa-file-pdf|fa-download|glyphicon-download|\.pdf\b|\/document\/|\/bodocument\/|download|getdoc|openpdf|view\s+(?:order|oio|document|pdf|apl)/i.test(meta);
                    });
                    standaloneDl.forEach((dlEl, sIdx) => {
                      const markerId = `${prefix}_solo_${sIdx}_${Date.now().toString(36).slice(-3)}`;
                      dlEl.setAttribute('data-clientify-dl-id', markerId);
                      const parentTxt = (dlEl.closest('.panel, .card, tr, .row')?.innerText || dlEl.textContent || panelTxt || '').replace(/\s+/g, ' ').trim();
                      const cardFromParent = parsePanelCardDates(parentTxt);
                      const soloName = (dlEl.textContent || '').match(/([^\s|]+\.pdf)\b/i)?.[1] || '';
                      items.push({
                        tabLabel,
                        cells: [parentTxt.slice(0, 120)],
                        text: parentTxt.slice(0, 1200),
                        rowDates: extractAllIso(parentTxt),
                        attachmentNames: soloName ? [soloName] : [],
                        colFields: {
                          issuedDate: cardFromParent.issuedDate || cardFields.issuedDate,
                          dueDate: cardFromParent.dueDate || cardFields.dueDate,
                          filedDate: cardFromParent.filedDate || cardFields.filedDate,
                          hearingDate: cardFromParent.hearingDate || cardFields.hearingDate,
                          orderDate: cardFromParent.orderDate || cardFields.orderDate,
                        },
                        markerId,
                      });
                    });
                  }

                  // Capture summary card dates ONLY when real dates/filing exist and NEVER on "No Records Found" empty tabs
                  const looksEmptyPanel = /\bno\s+(?:matching\s+)?(?:record|data)s?\s*(?:found|available)?\b/i.test(panelTxt);
                  const hasConcreteSummaryEvidence = Boolean(
                    cardFields.filedDate ||
                    cardFields.hearingDate ||
                    cardFields.orderDate ||
                    (/\b((?:AA|AB|MA|MB)[0-9A-Z]{10,18})\b/i.test(panelTxt) && !looksEmptyPanel)
                  );
                  const cleanedSummaryTxt = panelTxt.replace(/\bOption\s+for\s+Personal\s+Hearing\b/gi, '');
                  if (
                    items.length === 0 &&
                    panelTxt &&
                    !looksEmptyPanel &&
                    (hasConcreteSummaryEvidence || /Date\s+of\s+Filing|Order\s*Date|APL-?0[14]|DRC-?0[167]/i.test(cleanedSummaryTxt))
                  ) {
                    items.push({
                      tabLabel,
                      cells: [],
                      text: panelTxt.slice(0, 1800),
                      rowDates: extractAllIso(panelTxt),
                      attachmentNames: [],
                      colFields: cardFields,
                      markerId: '',
                    });
                  } else if (items.length > 0 && (cardFields.hearingDate || cardFields.filedDate || cardFields.orderDate || cardFields.issuedDate)) {
                    // Enrich table rows with card-level dates if table lacked dedicated columns
                    items.forEach((it) => {
                      it.colFields = {
                        ...it.colFields,
                        issuedDate: it.colFields.issuedDate || cardFields.issuedDate,
                        dueDate: it.colFields.dueDate || cardFields.dueDate,
                        filedDate: it.colFields.filedDate || cardFields.filedDate,
                        hearingDate: it.colFields.hearingDate || cardFields.hearingDate,
                        orderDate: it.colFields.orderDate || cardFields.orderDate,
                      };
                    });
                  }
                  return items;
                };

                // Read top yellow Case Details summary banner / table / label-value cards directly for Tax Period (FY), Date Of Application & full Status
                const readSummaryHeader = () => {
                  let hdrCaseRef = '';
                  let hdrStatus = '';
                  let hdrTaxPeriod = '';
                  let hdrFiledDate = '';
                  const cleanHdrVal = (raw) =>
                    String(raw || '')
                      .replace(/\s+/g, ' ')
                      .split(/\b(?:Tax\s*Period(?:\s*\(s\)|s)?|Financial\s*Year|Case\s*(?:ID|Ref(?:erence)?)|Reference\s*No\.?|SCN\s*No\.?|Due\s*Date|Issued\s*Date|Date\s+[Oo]f\s+Application|Appeal\s*Assigned|Taxpayer\s*(?:Administration|Jurisdiction)|GSTIN|Legal\s*Name|Trade\s*Name)\b/i)[0]
                      .replace(/^[:|\-\s]+/, '')
                      .trim();
                  const isUsableHdrPeriod = (v) =>
                    Boolean(v && v.length >= 4 && !/^(?:\(s\)|s\(s\)|-?na-?|n\/a|nil|none|-+|status|select)$/i.test(v));

                  // 1) Yellow / highlighted summary cards & label-adjacent DOM pairs at top of Case Folder
                  const summaryContainers = Array.from(
                    document.querySelectorAll('.well, .alert, .alert-warning, .bg-warning, .callout, .summary, .case-details, .panel-heading, .box-header, [style*="background" i], [class*="yellow" i], [class*="highlight" i]')
                  ).filter((el) => !el.closest('header, nav.navbar, footer, .left-menu, .side-menu') && el.offsetParent !== null);
                  const rootLabelScope = summaryContainers.length > 0 ? summaryContainers : [document.body];
                  for (const scopeNode of rootLabelScope) {
                    const labels = Array.from(scopeNode.querySelectorAll('label, th, strong, b, span, dt, p, div')).filter((el) => {
                      if (!el.offsetParent || el.closest('header, nav.navbar, footer, .left-menu, .side-menu')) return false;
                      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
                      return t.length > 0 && t.length <= 46;
                    });
                    for (const lblEl of labels) {
                      const lblTxt = (lblEl.textContent || '').replace(/\s+/g, ' ').trim();
                      const nextEl =
                        lblEl.nextElementSibling ||
                        lblEl.parentElement?.nextElementSibling ||
                        null;
                      const valTxt = cleanHdrVal(nextEl?.innerText || nextEl?.textContent || '');
                      if (!valTxt || valTxt.length < 2) continue;
                      if (!hdrTaxPeriod && /^(?:tax\s*period(?:\s*\(s\)|s)?|financial\s*year(?:\s*\(s\)|s)?|f\.?\s*y\.?|period(?:\s*\(s\))?)\s*[:\-]?$/i.test(lblTxt)) {
                        if (isUsableHdrPeriod(valTxt)) hdrTaxPeriod = valTxt.slice(0, 60);
                      } else if (!hdrStatus && /^(?:case\s*status|current\s*status|status(?:\s+of\s+(?:the\s+)?case)?)\s*[:\-]?$/i.test(lblTxt)) {
                        hdrStatus = valTxt.slice(0, 180);
                      } else if (!hdrCaseRef && /^(?:case\s*(?:id|ref(?:erence)?\s*(?:no|number)?)|reference\s*no\.?|scn\s*no\.?|arn)\s*[:\-]?$/i.test(lblTxt)) {
                        const tok = valTxt.split(/\s+/)[0] || '';
                        if (tok.length >= 6) hdrCaseRef = tok;
                      } else if (!hdrFiledDate && /^date\s+of\s+application(?:\s*\/\s*case\s*creation)?\s*[:\-]?$/i.test(lblTxt)) {
                        const iso = toIso(valTxt);
                        if (iso) hdrFiledDate = iso;
                      }
                    }
                    if (hdrTaxPeriod && hdrStatus && hdrFiledDate) break;
                  }

                  // 2) Top summary tables (both thead->tbody and borderless key-value <td> pairs)
                  const hdrTables = Array.from(document.querySelectorAll('table')).filter(
                    (t) => !t.querySelector('table') && !t.closest('header, nav, footer, .left-menu, .side-menu') && t.offsetParent !== null
                  );
                  for (const t of hdrTables) {
                    const ths = Array.from(t.querySelectorAll('thead th, thead td')).map((el) =>
                      (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()
                    );
                    if (ths.some((h) => /tax\s*period|financial\s*year|case\s*(?:id|ref)|status/i.test(h))) {
                      const firstTr = t.querySelector('tbody tr');
                      if (firstTr) {
                        const tds = Array.from(firstTr.querySelectorAll('td')).map((el) =>
                          (el.textContent || '').replace(/\s+/g, ' ').trim()
                        );
                        const tpIdx = ths.findIndex((h) => /tax\s*period|financial\s*year|\bfy\b|\bperiod\b/i.test(h));
                        const stIdx = ths.findIndex((h) => /case\s*status|\bstatus\b|stage/i.test(h));
                        const refIdx = ths.findIndex((h) => /case\s*(?:id|ref)|reference\s*no|arn|notice.*id/i.test(h));
                        if (!hdrTaxPeriod && tpIdx >= 0 && isUsableHdrPeriod(tds[tpIdx])) hdrTaxPeriod = tds[tpIdx];
                        if (!hdrStatus && stIdx >= 0 && tds[stIdx]) hdrStatus = tds[stIdx].slice(0, 180);
                        if (!hdrCaseRef && refIdx >= 0 && tds[refIdx]) hdrCaseRef = tds[refIdx];
                      }
                    }
                    if (!hdrTaxPeriod || !hdrStatus) {
                      t.querySelectorAll('tr').forEach((tr) => {
                        const cells = Array.from(tr.querySelectorAll('th, td'));
                        for (let cIdx = 0; cIdx + 1 < cells.length; cIdx += 1) {
                          const kTxt = (cells[cIdx]?.textContent || '').replace(/\s+/g, ' ').trim();
                          const vTxt = cleanHdrVal(cells[cIdx + 1]?.textContent || '');
                          if (!vTxt) continue;
                          if (!hdrTaxPeriod && /^(?:tax\s*period(?:\s*\(s\)|s)?|financial\s*year(?:\s*\(s\)|s)?|f\.?\s*y\.?)\s*[:\-]?$/i.test(kTxt) && isUsableHdrPeriod(vTxt)) {
                            hdrTaxPeriod = vTxt.slice(0, 60);
                          }
                          if (!hdrStatus && /^(?:case\s*status|current\s*status|\bstatus\b)\s*[:\-]?$/i.test(kTxt)) hdrStatus = vTxt.slice(0, 180);
                          if (!hdrCaseRef && /^(?:case\s*(?:id|ref)|reference\s*no\.?|arn)\s*[:\-]?$/i.test(kTxt) && vTxt.length >= 6) hdrCaseRef = vTxt.split(/\s+/)[0];
                        }
                      });
                    }
                    if (hdrTaxPeriod && hdrStatus) break;
                  }

                  // 3) Top text fallback (supports Tax Period(s), colon/dash OR newline separation)
                  const topTxt = bodyTxt.slice(0, 2200);
                  if (!hdrTaxPeriod) {
                    const tpM = topTxt.match(/(?:Tax\s*Period(?:\s*\(s\)|s)?|Financial\s*Year(?:\s*\(s\)|s)?|F\.?\s*Y\.?)\s*(?:[:|\-]\s*|\n\s*|\s{2,})([^\n|]{4,55})/i);
                    const cand = tpM?.[1] ? cleanHdrVal(tpM[1]) : '';
                    if (isUsableHdrPeriod(cand)) hdrTaxPeriod = cand;
                  }
                  if (!hdrStatus) {
                    const stM = topTxt.match(/(?:Case\s*Status|Status\s+of\s+(?:the\s+)?Case|Current\s*Status|\bStatus\b)\s*(?:[:|\-]\s*|\n\s*|\s{2,})([^\n|]{3,180})/i);
                    if (stM?.[1]) hdrStatus = cleanHdrVal(stM[1]).slice(0, 180);
                  }
                  if (!hdrCaseRef) {
                    const rfM = topTxt.match(/(?:Case\s*(?:ID|Reference\s*Number)|Reference\s*No\.?|SCN\s*No\.?|ARN)\s*(?:[:|\-]\s*|\n\s*)([A-Z0-9/-]{6,26})/i);
                    if (rfM?.[1]) hdrCaseRef = rfM[1].trim();
                  }
                  if (!hdrFiledDate) {
                    const fdM = topTxt.match(/(?:Date\s+[Oo]f\s+Application(?:\s*\/\s*Case\s*Creation)?)\s*(?:[:|\-]\s*|\n\s*)(\d{1,2}[/.-]\d{1,2}[/.-]\d{4})/i);
                    if (fdM?.[1]) hdrFiledDate = toIso(fdM[1]);
                  }
                  return { hdrCaseRef, hdrStatus, hdrTaxPeriod, hdrFiledDate };
                };

                const hdrSummary = readSummaryHeader();
                const headerStatusStr = String(hdrSummary.hdrStatus || '');
                const headerHasExplicitOrderToken = /(?:order\s+of\s+acceptance|accepted\s+reply|\bASMT-?12\b|\bDRC-?05\b|\bDRC-?07\b|\bDRC-?08\b|\bAPL-?04\b|demand\s*(?:created|confirmed)|drop(?:ped)?\s*proceeding)/i.test(headerStatusStr);
                const headerLooksRecommended73 = !headerHasExplicitOrderToken && /(?:\b(?:recommend(?:ed|ation)?|refer(?:red|ral)?|forward(?:ed)?|initiat(?:ed|ion)|transfer(?:red)?|intimat(?:ed|ion))\b.{0,50}\b(?:73|74|u\/s\s*7[34]|adjudicat|drc-?01)\b|\b(?:u\/s|sec(?:tion)?\.?)\s*7[34]\s*(?:initiat|recommend|proceed|issued|refer)|\b(?:73|74)\s+initiated)/i.test(headerStatusStr);
                const headerLooksDropped = !headerLooksRecommended73 && /(?:order\s+of\s+acceptance|accepted\s+reply|reply\s+accepted|proceedings?\s+dropped|order\s+dropped|drop\s+order|no\s+further\s+action|\bASMT-?12\b|\bDRC-?05\b|appeal\s+allowed|relief\s+granted|set\s+aside|quashed|demand\s*dropped|\bdrop(?:ped)?\b)/i.test(headerStatusStr);
                const headerLooksDemand = !headerLooksRecommended73 && !headerLooksDropped && /(?:demand\s*(?:order|created|confirmed|sustained|upheld|reduced)|order\s+of\s+determination|order\s+creating\s+demand|\bDRC-?07\b|\bDRC-?08\b|\bAPL-?04\b|appeal\s*(?:rejected|dismissed|disallowed|disposed|partly\s+allowed|partially\s+allowed|remanded)|appellate\s*order|order\s*(?:in|for)\s*appeal|order\s*(?:passed|issued|confirmed|upheld|modified)|\bOIA\b\s*issued|adjudicated)/i.test(headerStatusStr);
                const headerHasFinalOrder = Boolean(headerLooksDropped || headerLooksDemand);
                const headerLooksOnlyPending = Boolean(
                  !headerHasFinalOrder &&
                  !headerLooksRecommended73 &&
                  /\bpending\b|notice\s+issued|scn\s+issued/i.test(headerStatusStr) &&
                  !/\breply|submitted|filed|hearing|adjourn|adjudicat|admitted/i.test(headerStatusStr)
                );
                const tabsFound = getTabButtons();
                const buckets = {
                  Intimation: [],
                  Notice: [],
                  Reply: [],
                  Hearing: [],
                  Appeal: [],
                  Order: [],
                };

                if (tabsFound.length > 0) {
                  const appealOrderPassedInHeader = Boolean(
                    isAppealRowHint &&
                    (headerHasFinalOrder ||
                      /\b(?:appeal\s*order|appellate\s*order|order\s*(?:in|for)\s*appeal|apl-?04|order\s*(?:passed|issued|confirmed|modified)|appeal\s*(?:allowed|rejected|dismissed|partly\s*allowed|remanded|disposed|confirmed|upheld)|\boia\b\s*issued|adjudicated)\b/i.test(
                        headerStatusStr
                      ))
                  );
                  const appealOrderClearlyPending = Boolean(
                    isAppealRowHint &&
                    !appealOrderPassedInHeader &&
                    /\b(?:admitted|pending\s+for\s+(?:hearing|order)|hearing|submitted|under\s*(?:consideration|process)|apl-?0[12])\b/i.test(
                      headerStatusStr
                    )
                  );
                  void appealOrderClearlyPending;
                  // Appeal workflow:
                  // 1) APPLICATIONS (attached 73/74 OIO for Tax Period) FIRST
                  // 2) ORDERS tab ALWAYS checked next — if Appeal Order exists (or header says passed), STOP immediately (DO NOT check NOTICES / Hearing Dates!)
                  // 3) ONLY when ORDERS is empty AND Order not passed -> check NOTICES / HEARING tab for latest Personal Hearing Date!
                  const orderedTabs = isAppealRowHint
                    ? [
                        ...tabsFound.filter((tb) => tb.kind === 'Appeal'),
                        ...tabsFound.filter((tb) => tb.kind === 'Order'),
                        ...tabsFound.filter((tb) => tb.kind === 'Notice' || tb.kind === 'Hearing'),
                      ]
                    : [
                        ...tabsFound.filter((tb) => tb.kind === 'Order'),
                        ...tabsFound.filter((tb) => tb.kind !== 'Order'),
                      ];
                  const isFinalAppealOrderItem = (it) => {
                    const s = `${it?.text || ''} ${(it?.attachmentNames || []).join(' ')}`;
                    if (/\badmit\s+appeal\b|\bapl-?02\b/i.test(s) && !/\bappeal\s*order\b|\bapl-?04\b/i.test(s)) return false;
                    return /\bappeal\s*order\b|\bapl-?04\b|\bappellate\s*order\b|\bappeal\s*(?:allowed|rejected|dismissed|partly\s*allowed|remanded)\b/i.test(s);
                  };
                  for (const tb of orderedTabs) {
                    if (isAppealRowHint) {
                      if (appealOrderPassedInHeader && tb.kind !== 'Appeal' && tb.kind !== 'Order') {
                        continue;
                      }
                      if (tb.kind !== 'Appeal' && tb.kind !== 'Order' && buckets.Order.some(isFinalAppealOrderItem)) {
                        continue;
                      }
                    } else {
                      if (headerLooksRecommended73 && (tb.kind === 'Order' || tb.kind === 'Hearing' || tb.kind === 'Appeal')) {
                        continue;
                      }
                      if (!isTargetedCaseHint && headerLooksOnlyPending && (tb.kind === 'Order' || tb.kind === 'Hearing' || tb.kind === 'Appeal')) {
                        continue;
                      }
                      if (!isTargetedCaseHint && tb.kind === 'Intimation' && buckets.Notice.length > 0) {
                        continue;
                      }
                    }
                    const el = document.querySelector(`[data-clientify-tab-id="${tb.tabMarker}"]`);
                    if (el) {
                      try { el.click(); } catch {}
                      await wait(950);
                      const tabWaitStart = Date.now();
                      while (Date.now() - tabWaitStart < 3500) {
                        const dm = document.getElementById('dimmer') || document.querySelector('.dimmer-holder');
                        const dmHide = !dm || ['none', 'hidden', '0'].includes(window.getComputedStyle(dm).display) || window.getComputedStyle(dm).opacity === '0' || dm.offsetParent === null;
                        if (dmHide) break;
                        await wait(250);
                      }
                      await wait(350);
                    }
                    const items = scrapeTabTableAndMarkDl(`tb_${tb.kind.toLowerCase()}`, tb.label, tb.kind);
                    for (const it of items) {
                      buckets[tb.kind].push({ ...it, tabMarker: tb.tabMarker });
                    }
                  }
                } else {
                  const defaultKind = isAppealRowHint || /appeal|apl-?0/i.test(bodyTxt) ? 'Appeal' : 'Notice';
                  const hasListFiltersNow = Array.from(document.querySelectorAll('table thead input')).some((el) => el.offsetParent !== null);
                  if (!hasListFiltersNow) {
                    const flatItems = scrapeTabTableAndMarkDl('flat_ntc', defaultKind, defaultKind);
                    if (flatItems.length <= 12) {
                      buckets[defaultKind].push(...flatItems);
                    }
                  }
                }

                return {
                  inFolder: true,
                  caseRefFromHeader: hdrSummary.hdrCaseRef || '',
                  caseStatusFromHeader: hdrSummary.hdrStatus || '',
                  taxPeriodFromHeader: hdrSummary.hdrTaxPeriod || '',
                  filedDateFromHeader: hdrSummary.hdrFiledDate || '',
                  headerLooksRecommended73,
                  headerHasFinalOrder,
                  bodySnippet: bodyTxt.slice(0, 3500),
                  intimationItems: buckets.Intimation,
                  noticeItems: buckets.Notice,
                  replyItems: buckets.Reply,
                  hearingItems: buckets.Hearing,
                  appealItems: buckets.Appeal,
                  orderItems: buckets.Order,
                };
              },
              [row.sourceSectionKind === 'Appeal', Boolean(targetNotice), Boolean(row.replyDate)],
              28000,
              'Scan Case Folder'
            ).catch(() => ({ inFolder: false }));

            if (caseFolderScan?.inFolder) {
              const extractAllIsoFromText = (txt) => {
                const mNames = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
                const toIsoLocal = (s) => {
                  const ymd = s.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})/);
                  if (ymd) return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
                  const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
                  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
                  const txtM = s.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s,-]+(\d{4})/);
                  if (txtM) {
                    const mm = mNames[txtM[2].slice(0, 3).toLowerCase()];
                    if (mm) return `${txtM[3]}-${mm}-${txtM[1].padStart(2, '0')}`;
                  }
                  return '';
                };
                const res = [];
                for (const m of String(txt || '').matchAll(/\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4})\b/gi)) {
                  const iso = toIsoLocal(m[1]);
                  if (iso) res.push(iso);
                }
                return Array.from(new Set(res)).sort();
              };

              const extractFirstIso = (txt) => extractAllIsoFromText(txt)[0] || '';
              const extractLatestIso = (txt) => {
                const list = extractAllIsoFromText(txt);
                return list.length ? list[list.length - 1] : '';
              };

              const activateTabByMarker = async (tabMarker) => {
                if (!tabMarker) return;
                await execMain(
                  gstTabId,
                  (tm) => {
                    const el = document.querySelector(`[data-clientify-tab-id="${tm}"]`);
                    try { el?.click(); } catch {}
                  },
                  [tabMarker]
                ).catch(() => {});
                await sleep(1250);
              };

              const portalDocuments = [];
              const knownHearingSet = new Set(
                Array.isArray(row.knownCaseSummary?.knownHearingRefs)
                  ? row.knownCaseSummary.knownHearingRefs.map((x) => String(x || '').trim().toUpperCase())
                  : []
              );
              const isIncrementalAppealOnly = Boolean(row.incrementalAppealHearingOnly);

              let folderDocPortalError = false;
              const captureListForBucket = async (items, docTabName, skipBinaryDownload = false) => {
                const results = [];
                for (let k = 0; k < (items || []).length; k++) {
                  const it = items[k];
                  const firstIso = extractFirstIso(it.text);
                  const latestIso = extractLatestIso(it.text);
                  const bestDocIso =
                    docTabName === 'Hearing'
                      ? (it.colFields?.hearingDate || latestIso)
                      : docTabName === 'Order'
                        ? (it.colFields?.orderDate || latestIso)
                        : docTabName === 'Reply' || docTabName === 'Appeal'
                          ? (it.colFields?.filedDate || latestIso)
                          : (it.colFields?.issuedDate || firstIso);
                  const docRefUpper = String(it.colFields?.referenceNo || it.cells?.[0] || '').trim().toUpperCase();
                  const isHearingOrReminderDoc =
                    docTabName === 'Hearing' ||
                    /hearing|personal\s*hearing|reminder|adjourn|\bph\b/i.test(`${it.tabLabel || ''} ${it.text || ''}`);
                  const isNewAfterCutoffDoc = Boolean(
                    !secCutoffIso ||
                    (bestDocIso && bestDocIso > secCutoffIso) ||
                    (isHearingOrReminderDoc && docRefUpper && !knownHearingSet.has(docRefUpper)) ||
                    (isHearingOrReminderDoc && bestDocIso && !knownHearingSet.has(bestDocIso))
                  );
                  const shouldSkipThisDownload =
                    folderDocPortalError ||
                    (typeof skipBinaryDownload === 'function'
                      ? Boolean(skipBinaryDownload({ item: it, bestDocIso, isHearingOrReminderDoc, isNewAfterCutoffDoc }))
                      : Boolean(skipBinaryDownload));

                  const maxAttachmentsForRow =
                    !shouldSkipThisDownload && (docTabName === 'Order' || docTabName === 'Notice' || docTabName === 'Appeal')
                      ? Math.min(4, Math.max(it.triggerCount || 1, (it.attachmentNames || []).length || 1))
                      : 1;
                  const seenRowPayloadSigs = new Set();
                  let pushedRowAny = false;

                  for (let attIdx = 0; attIdx < maxAttachmentsForRow; attIdx++) {
                    if (attIdx > 0 && folderDocPortalError) break;
                    let doc = null;
                    if (it.markerId && !shouldSkipThisDownload) {
                      if (it.tabMarker) await activateTabByMarker(it.tabMarker);
                      if (attIdx > 0) await sleep(220);
                      await progress(
                        `Step 3/4: Downloading ${docTabName} PDF ${k + 1}/${items.length}${maxAttachmentsForRow > 1 ? ` (Attachment ${attIdx + 1}/${maxAttachmentsForRow})` : ''}...`
                      );
                      doc = await clickAndCaptureGstDocument(gstTabId, {
                        markerId: attIdx === 0 ? it.markerId : '',
                        rowMarker: it.rowMarker || '',
                        rowRef: it.colFields?.referenceNo || row.referenceNo || '',
                        attachmentNames: it.attachmentNames || [],
                        triggerIndex: maxAttachmentsForRow > 1 ? attIdx : undefined,
                        docTabName,
                      }).catch(() => null);
                      if (doc?.portalError) {
                        folderDocPortalError = true;
                        folderPortalError = true;
                        stepWarnings.push(
                          `PDF download inside "${row.referenceNo || 'Case'}" (${docTabName}) hit GST Service Error — skipped remaining PDFs for this folder.`
                        );
                      }
                    }
                    const pdfBase64 = doc?.base64 || '';
                    if (attIdx > 0 && !pdfBase64) continue;

                    const payloadSig =
                      pdfBase64 && pdfBase64.length > 80
                        ? `${pdfBase64.length}|${pdfBase64.slice(0, 120)}|${pdfBase64.slice(-64)}`
                        : '';
                    if (attIdx > 0 && payloadSig && seenRowPayloadSigs.has(payloadSig)) continue;
                    if (payloadSig) seenRowPayloadSigs.add(payloadSig);

                    const preferredAttName =
                      (Array.isArray(it.attachmentNames) && it.attachmentNames[attIdx]) ||
                      (attIdx === 0 && Array.isArray(it.attachmentNames) ? it.attachmentNames[0] : '') ||
                      '';
                    const fileName =
                      doc?.fileName ||
                      preferredAttName ||
                      `${it.colFields?.referenceNo || row.referenceNo || 'GST'}_${docTabName}_${k + 1}${attIdx > 0 ? `_att${attIdx + 1}` : ''}.pdf`;
                    const textContent = doc?.textFallback || it.text;
                    const isEmptyNoRecordText = /\bno\s+(?:matching\s+)?(?:record|data)s?\s*(?:found|available)?\b/i.test(
                      String(textContent || '')
                    );
                    if (pdfBase64 || (!pushedRowAny && textContent && !isEmptyNoRecordText)) {
                      const docKey = `${docTabName}|${fileName}`;
                      if (!portalDocuments.some((pd) => `${pd.tab}|${pd.fileName}` === docKey)) {
                        portalDocuments.push({
                          tab: docTabName,
                          title: preferredAttName ? preferredAttName.replace(/\.pdf$/i, '') : (it.tabLabel || docTabName),
                          refNo: it.colFields?.referenceNo || row.referenceNo || '',
                          date: bestDocIso || row.issuedDate || '',
                          fileName,
                          pdfBase64,
                          textContent,
                        });
                      }
                    }
                    results.push({ item: it, firstIso, latestIso, bestDocIso, pdfBase64, fileName, textContent });
                    pushedRowAny = true;
                  }
                }
                return results;
              };

              // 1) Order PDF FIRST: if Order passed, download Order copy & Matter Khatam (skip Notice/Intimation/PH PDFs)
              // 2) For Appeal Admitted: ALWAYS capture APPLICATIONS attached OIO (73/74) / APL-01 PDF for Tax Period, then:
              //    - if Order passed -> download Order copy ONLY (from ORDERS tab);
              //    - if Order NOT passed -> download ONLY latest Personal Hearing notice PDF from NOTICES/HEARING & update hearingDate!
              // 3) For Notice without Order: download active Notice / Intimation PDF + capture Reply date/ARN!
              const isAppealFolder = row.sourceSectionKind === 'Appeal';
              const isFinalAppealOrderItem = (it) => {
                const s = `${it?.text || ''} ${(it?.attachmentNames || []).join(' ')}`;
                if (/\badmit\s+appeal\b|\bapl-?02\b/i.test(s) && !/\bappeal\s*order\b|\bapl-?04\b/i.test(s)) return false;
                return /\bappeal\s*order\b|\bapl-?04\b|\bappellate\s*order\b|\bappeal\s*(?:allowed|rejected|dismissed|partly\s*allowed|remanded)\b/i.test(s);
              };
              const hasFinalOrderRowInOrders = isAppealFolder
                ? (caseFolderScan.orderItems || []).some(isFinalAppealOrderItem)
                : (caseFolderScan.orderItems || []).length > 0;
              const capOrders = caseFolderScan.headerLooksRecommended73
                ? []
                : await captureListForBucket(
                    caseFolderScan.orderItems,
                    'Order',
                    isAppealFolder && hasFinalOrderRowInOrders
                      ? ({ item }) => !isFinalAppealOrderItem(item)
                      : isAppealFolder && !caseFolderScan.headerHasFinalOrder
                        ? true
                        : false
                  );
              const hasOrderPdf = capOrders.some((x) => Boolean(x.pdfBase64));
              const hasOrderMeta = Boolean(hasOrderPdf || caseFolderScan.headerHasFinalOrder || hasFinalOrderRowInOrders || row.orderDate);
              const skipExtraDownloadsBecauseOrder = Boolean(
                hasOrderPdf ||
                (!caseFolderScan.headerLooksRecommended73 && caseFolderScan.headerHasFinalOrder) ||
                (isAppealFolder && hasOrderMeta)
              );

              // On Appeal APPLICATIONS tab, prioritize downloading ONLY the "Order Under Appeal" row (DRC-07 / OIO) for Tax Period,
              // skipping bulky row-1 enclosures (Annexure / Trading Pl / Vakalatnama)!
              const hasOrderUnderAppealRow = (caseFolderScan.appealItems || []).some((it) =>
                /\border\s+under\s+appeal\b|\bassessment\s+demand\s+order\b/i.test(`${it.text || ''}`)
              );
              const skipAppealApplicationPdf = Boolean(
                !isAppealFolder
                  ? skipExtraDownloadsBecauseOrder
                  : isIncrementalAppealOnly && row.knownCaseSummary?.taxPeriod && row.knownCaseSummary?.oioRefNo
              );
              const capAppeals = await captureListForBucket(
                caseFolderScan.appealItems,
                'Appeal',
                skipAppealApplicationPdf
                  ? true
                  : isAppealFolder && hasOrderUnderAppealRow
                    ? ({ item }) => !/\border\s+under\s+appeal\b|\bassessment\s+demand\s+order\b/i.test(`${item.text || ''}`)
                    : false
              );

              // Helper: pick ONLY the latest Personal Hearing notice index & ISO date
              const pickLatestItemMeta = (arr, filterFn) => {
                let idx = -1;
                let iso = '';
                (arr || []).forEach((x, pos) => {
                  if (filterFn && !filterFn(x)) return;
                  const candIso = x.colFields?.hearingDate || x.colFields?.issuedDate || extractLatestIso(x.text) || '';
                  if (idx === -1 || (candIso && (!iso || candIso >= iso))) {
                    idx = pos;
                    if (candIso) iso = candIso;
                  }
                });
                return { idx, iso };
              };
              const { idx: latestAppealNoticePhIdx, iso: latestAppealNoticePhIso } = pickLatestItemMeta(
                caseFolderScan.noticeItems,
                (x) =>
                  Boolean(x.colFields?.hearingDate) ||
                  /hearing|personal\s*hearing|adjourn|\bph\b|reminder/i.test(`${x.tabLabel || ''} ${x.text || ''}`)
              );
              const { idx: latestHearingBucketIdx, iso: latestHearingBucketIso } = pickLatestItemMeta(caseFolderScan.hearingItems);
              void latestAppealNoticePhIso;
              void latestHearingBucketIso;

              const capNotices =
                isAppealFolder && skipExtraDownloadsBecauseOrder
                  ? []
                  : await captureListForBucket(
                      caseFolderScan.noticeItems,
                      'Notice',
                      skipExtraDownloadsBecauseOrder
                        ? true
                        : isAppealFolder && !targetNotice
                          ? ({ item }) => {
                              const itemIdx = (caseFolderScan.noticeItems || []).indexOf(item);
                              return !(latestAppealNoticePhIdx >= 0 && itemIdx === latestAppealNoticePhIdx);
                            }
                          : isIncrementalAppealOnly
                            ? ({ isHearingOrReminderDoc, isNewAfterCutoffDoc }) =>
                                !(isHearingOrReminderDoc && isNewAfterCutoffDoc)
                            : false
                    );
              const capIntimations = await captureListForBucket(
                caseFolderScan.intimationItems,
                'Intimation',
                skipExtraDownloadsBecauseOrder || isAppealFolder || Boolean(capNotices.some((x) => Boolean(x.pdfBase64)))
              );
              const capReplies = await captureListForBucket(
                caseFolderScan.replyItems,
                'Reply',
                true
              );
              const capHearings =
                isAppealFolder && skipExtraDownloadsBecauseOrder
                  ? []
                  : await captureListForBucket(
                      caseFolderScan.hearingItems,
                      'Hearing',
                      skipExtraDownloadsBecauseOrder
                        ? true
                        : isAppealFolder && !targetNotice
                          ? ({ item, isNewAfterCutoffDoc }) => {
                              const itemIdx = (caseFolderScan.hearingItems || []).indexOf(item);
                              return Boolean(
                                (latestHearingBucketIdx >= 0 && itemIdx !== latestHearingBucketIdx) ||
                                (isIncrementalAppealOnly && !isNewAfterCutoffDoc)
                              );
                            }
                          : isIncrementalAppealOnly
                            ? ({ isNewAfterCutoffDoc }) => !isNewAfterCutoffDoc
                            : false
                    );
              void hasOrderMeta;

              const intimationsOut = capIntimations.map(({ item, firstIso, pdfBase64, fileName, textContent }) => ({
                referenceNo: item.colFields?.referenceNo || item.cells?.[0] || row.referenceNo,
                formType: row.formType || 'DRC-01A',
                issuedDate: item.colFields?.issuedDate || firstIso || row.issuedDate,
                dueDate: item.colFields?.dueDate || row.dueDate,
                section: row.section,
                description: item.text || row.description,
                pdfBase64,
                fileName,
                textContent,
              }));

              const noticesOut = capNotices.map(({ item, firstIso, latestIso, pdfBase64, fileName, textContent }) => ({
                referenceNo: item.colFields?.referenceNo || (item.text || '').match(/\b(ZD\d{2}[0-9A-Z]{8,16}|ZA\d{2}[0-9A-Z]{8,16})\b/i)?.[1]?.toUpperCase() || row.referenceNo,
                formType: row.formType,
                issuedDate: item.colFields?.issuedDate || firstIso || row.issuedDate,
                dueDate: item.colFields?.dueDate || row.dueDate,
                hearingDate:
                  item.colFields?.hearingDate ||
                  (/hearing|personal\s*hearing|adjourn|\bph\b|reminder/i.test(`${item.text || ''} ${textContent || ''}`)
                    ? latestIso
                    : ''),
                section: row.section,
                description: item.text || row.description,
                pdfBase64,
                fileName,
                textContent,
              }));

              const repliesOut = capReplies
                .filter(({ item, pdfBase64 }) => Boolean(pdfBase64) || !/\bno\s+(?:matching\s+)?(?:record|data)s?\s*(?:found|available)?\b/i.test(item.text || ''))
                .map(({ item, latestIso, pdfBase64, fileName, textContent }) => {
                  const arnM = (item.text || '').match(/\b((?:AA|AB|MA|MB)[0-9A-Z]{10,18})\b/i);
                  return {
                    arn: arnM?.[1]?.toUpperCase() || '',
                    referenceNo: arnM?.[1]?.toUpperCase() || '',
                    filedDate: item.colFields?.filedDate || latestIso || row.replyDate,
                    remarks: item.text,
                    pdfBase64,
                    fileName,
                    textContent,
                  };
                });

              const hearingsOut = capHearings.map(({ item, latestIso, pdfBase64, fileName, textContent }) => {
                const hDate = item.colFields?.hearingDate || latestIso || '';
                return {
                  referenceNo: item.colFields?.referenceNo || item.cells?.[0] || row.referenceNo,
                  hearingDate: hDate,
                  remarks: item.text,
                  pdfBase64,
                  fileName,
                  textContent,
                };
              });
              const folderSnippet = String(caseFolderScan.bodySnippet || '');
              const isAppealCase = Boolean(
                sec.sectionKind === 'Appeal' ||
                row.sourceSectionKind === 'Appeal' ||
                /appeal|appeal\s*admitted|apl-?0[1245]/i.test(`${row.type || ''} ${row.description || ''} ${row.statusText || ''} ${folderSnippet.slice(0, 700)}`)
              );
              const appealNoticeHearings = isAppealCase
                ? noticesOut.filter((n) =>
                    Boolean(n.hearingDate) ||
                    /hearing|personal\s*hearing|adjourn|\bph\b|reminder/i.test(`${n.description || ''} ${n.textContent || ''}`)
                  )
                : [];
              for (const hn of appealNoticeHearings) {
                const hDate = hn.hearingDate || extractLatestIso(`${hn.description || ''} ${hn.textContent || ''}`);
                const alreadyInH = hearingsOut.some(
                  (h) =>
                    (hn.referenceNo && h.referenceNo === hn.referenceNo) ||
                    (hDate && h.hearingDate === hDate)
                );
                if (!alreadyInH) {
                  hearingsOut.push({
                    referenceNo: hn.referenceNo || row.referenceNo,
                    hearingDate: hDate,
                    remarks: hn.description || 'Personal Hearing Notice',
                    pdfBase64: hn.pdfBase64 || '',
                    fileName: hn.fileName || '',
                    textContent: hn.textContent || '',
                  });
                }
              }
              const hearingDateFromAppealNotices = appealNoticeHearings
                .map((n) => n.hearingDate || extractLatestIso(`${n.description || ''} ${n.textContent || ''}`))
                .filter(Boolean);
              const ordersOut = capOrders.map(({ item, latestIso, pdfBase64, fileName, textContent }) => {
                const oRefM = (item.text || '').match(/\b(ZD\d{2}[0-9A-Z]{8,16}|ZA\d{2}[0-9A-Z]{8,16})\b/i);
                const oDmdM = (item.text || '').match(/\b(?:Demand\s*ID)\s*[:\-]?\s*([A-Z0-9/-]{6,26})\b/i);
                const oAmtM = (item.text || '').match(/(?:Rs\.?|INR|₹|Demand)\s*[:\-]?\s*([\d,]+(?:\.\d{1,2})?)/i);
                const orderStatusCombined = `${item.colFields?.statusText || ''} ${item.text || ''} ${fileName || ''} ${caseFolderScan.caseStatusFromHeader || ''} ${row.statusText || ''}`;
                const looksLikeDropOrderRow = Boolean(
                  caseFolderScan.headerLooksDropped ||
                  /\b(?:ASMT-?12|DRC-?05|DRPRC|drop(?:ped)?|drop\s*(?:of\s*)?proceeding[s]?|acceptance|appeal\s+allowed|relief\s+granted|nil\s+demand|zero\s+demand)\b/i.test(
                    orderStatusCombined
                  )
                ) && !/\b(?:demand\s*(?:order\s*)?(?:created|confirmed|sustained)|order\s+for\s+creation\s+of\s+demand)\b/i.test(orderStatusCombined);
                return {
                  oioRefNo: oRefM?.[1]?.toUpperCase() || item.colFields?.referenceNo || '',
                  referenceNo: oRefM?.[1]?.toUpperCase() || item.colFields?.referenceNo || '',
                  demandId: item.colFields?.demandId || oDmdM?.[1] || row.demandId || '',
                  orderDate: item.colFields?.orderDate || latestIso || row.orderDate,
                  statusText: item.colFields?.statusText || caseFolderScan.caseStatusFromHeader || row.statusText,
                  totalDemandAmount:
                    looksLikeDropOrderRow ? undefined : oAmtM ? Number(oAmtM[1].replace(/,/g, '')) : undefined,
                  remarks: item.text,
                  pdfBase64,
                  fileName,
                  textContent,
                };
              });

              const latestHearingDate =
                isAppealCase && (ordersOut.length > 0 || caseFolderScan.headerHasFinalOrder)
                  ? ''
                  : hearingsOut
                      .map((h) => h.hearingDate)
                      .concat([row.hearingDate || ''])
                      .concat(hearingDateFromAppealNotices)
                      .filter(Boolean)
                      .sort()
                      .pop() || '';
              const isAppealHearingNotice = Boolean(
                !isAppealCase &&
                /appeal\s*hearing|hearing.*appeal|apl-?0/i.test(`${row.type || ''} ${row.description || ''} ${folderSnippet}`)
              );

              const appealsOut = capAppeals.map(({ item, latestIso, pdfBase64, fileName, textContent }) => {
                const arnM = (item.text || '').match(/\b((?:AA|AB|MA|MB)[0-9A-Z]{10,18})\b/i);
                return {
                  arn: arnM?.[1]?.toUpperCase() || item.colFields?.referenceNo || '',
                  referenceNo: arnM?.[1]?.toUpperCase() || item.colFields?.referenceNo || row.referenceNo,
                  filedDate: item.colFields?.filedDate || latestIso || row.replyDate || row.issuedDate,
                  remarks: item.text,
                  pdfBase64,
                  fileName,
                  textContent,
                };
              });
              const appealFiledDate =
                caseFolderScan.filedDateFromHeader ||
                appealsOut
                  .map((a) => a.filedDate)
                  .filter(Boolean)
                  .sort()
                  .pop() ||
                '';

              const folderCombinedTxt = [
                folderSnippet,
                ...noticesOut.map((x) => `${x.referenceNo || ''} ${x.textContent || ''}`),
                ...repliesOut.map((x) => `${x.referenceNo || ''} ${x.textContent || ''}`),
                ...appealsOut.map((x) => `${x.referenceNo || ''} ${x.textContent || ''}`),
                ...ordersOut.map((x) => `${x.oioRefNo || ''} ${x.referenceNo || ''} ${x.textContent || ''}`),
              ].join(' ');
              const folderRefSet = new Set(Array.isArray(row.referencedNoticeRefs) ? row.referencedNoticeRefs : []);
              for (const rm of folderCombinedTxt.matchAll(/\b(ZD\d{2}[0-9A-Z]{8,16}|(?:AA|AB|MA|MB)[0-9A-Z]{10,18})\b/gi)) {
                folderRefSet.add(rm[1].toUpperCase());
              }
              for (const lm of folderCombinedTxt.matchAll(/(?:Impugned\s*Order\s*No\.?|OIO\s*(?:No\.?|Ref)|Order[-\s]+in[-\s]+Original\s*No\.?|SCN\s*(?:Ref(?:erence)?\s*)?No\.?|Notice\s*Ref(?:erence)?\s*No\.?)\s*[:|\-]?\s*([A-Z0-9/-]{6,28})/gi)) {
                if (lm[1] && !/^(?:NA|NIL|NONE|DATE|DATED)$/i.test(lm[1])) {
                  folderRefSet.add(lm[1].toUpperCase());
                }
              }
              const hdrOioM = folderSnippet.match(/(?:Impugned\s*Order\s*No\.?|OIO\s*(?:No\.?|Ref)|Order[-\s]+in[-\s]+Original\s*No\.?)\s*[:|\-]?\s*([A-Z0-9/-]{6,28})/i);
              const hdrSecM = folderSnippet.match(/\b(?:u\/s|under\s+section|section|sec\.?)\s*(73|74|61|107|112|125|129|130)\b/i);
              const explicit73InFolder = /\b(?:u\/s|under\s+section|section|sec\.?)\s*73\b/i.test(`${row.type || ''} ${row.description || ''} ${folderSnippet}`);
              const explicit74InFolder = /\b(?:u\/s|under\s+section|section|sec\.?)\s*74\b/i.test(`${row.type || ''} ${row.description || ''} ${folderSnippet}`);
              const cleanFolderSnippetForFy = folderSnippet
                .replace(/©\s*20\d{2}\s*[-–]\s*\d{2,4}[^\n]*/gi, '')
                .replace(/Site\s+Last\s+Updated[^\n]*/gi, '');
              const hdrFyM =
                cleanFolderSnippetForFy.match(/(?:Financial\s*Year(?:\s*\(s\)|s)?|F\.?\s*Y\.?|Tax\s*Period(?:\s*\(s\)|s)?|Dispute\s*Period)\s*[:|\-]?\s*(20\d{2}\s*[-–]\s*\d{2,4})/i) ||
                cleanFolderSnippetForFy.match(/\b(20\d{2}\s*[-–]\s*\d{2,4})\b/);

              const appealImpugnedOio =
                (hdrOioM?.[1] && !/^(?:NA|NIL|NONE)$/i.test(hdrOioM[1]) ? hdrOioM[1].toUpperCase() : '') ||
                appealsOut.map((a) => a.remarks || a.fileName || '').join(' ').match(/\b(ZD\d{2}[0-9A-Z]{8,16})\b/i)?.[1]?.toUpperCase() ||
                '';

              const resolvedFolderSection = isAppealCase
                ? (hdrSecM?.[1] === '112' ? '112' : '107')
                : ((explicit73InFolder && (!explicit74InFolder || /\b73\s*\/\s*74\b/i.test(folderSnippet))
                    ? '73'
                    : hdrSecM?.[1]) ||
                  row.section ||
                  '');

              caseDetails = {
                ...row,
                preferSingleStagePdf: true,
                sourceSectionKind: isAppealCase ? 'Appeal' : row.sourceSectionKind || sec.sectionKind || 'Notice',
                isAppealHearingNotice,
                caseId: caseFolderScan.caseRefFromHeader || row.caseId || row.referenceNo,
                statusText: caseFolderScan.caseStatusFromHeader || row.statusText,
                portalStatus: caseFolderScan.caseStatusFromHeader || row.statusText || '',
                recommendedToSection: caseFolderScan.headerLooksRecommended73
                  ? (/\b(?:u\/s|sec(?:tion)?\.?)\s*74\b/i.test(caseFolderScan.caseStatusFromHeader || '') && !/\b73\b/.test(caseFolderScan.caseStatusFromHeader || '') ? '74' : '73')
                  : '',
                oioRefNo: isAppealCase
                  ? (appealImpugnedOio && appealImpugnedOio !== String(row.referenceNo || '').toUpperCase() ? appealImpugnedOio : '')
                  : (hdrOioM?.[1] || ordersOut[0]?.oioRefNo || row.oioRefNo || '').toUpperCase(),
                section: resolvedFolderSection,
                taxPeriodFromHeader: caseFolderScan.taxPeriodFromHeader || '',
                taxPeriod:
                  caseFolderScan.taxPeriodFromHeader ||
                  row.taxPeriod ||
                  (hdrFyM?.[1] ? `${hdrFyM[1].slice(0, 4)}-${hdrFyM[1].replace(/^\d{4}\s*[-–]\s*/, '').slice(-2)}` : ''),
                referencedNoticeRefs: Array.from(folderRefSet),
                bodySnippet: folderSnippet.slice(0, 2500),
                hearingDate: latestHearingDate || row.hearingDate || '',
                latestHearingDate: latestHearingDate || row.hearingDate || '',
                appealFiledDate: appealFiledDate || '',
                intimations: intimationsOut,
                notices: noticesOut.length > 0 ? noticesOut : intimationsOut,
                replies: repliesOut,
                hearings: hearingsOut,
                appeals: appealsOut,
                orders: ordersOut,
                portalDocuments,
              };
              if (!folderPortalError && (noticesOut.length > 0 || ordersOut.length > 0 || appealsOut.length > 0 || hearingsOut.length > 0)) {
                const cid = String(caseDetails.caseId || '').trim().toUpperCase();
                if (!isAppealCase) {
                  if (/^AD\d{2}/i.test(cid)) coveredFolderCaseIds.add(cid);
                  [...noticesOut, ...intimationsOut, ...ordersOut].forEach((entry) => {
                    const rUp = String(entry?.referenceNo || entry?.oioRefNo || '').replace(/\s+/g, '').toUpperCase();
                    if (/^Z[AD]\d{2}[0-9A-Z]{6,}/.test(rUp)) {
                      coveredFolderRefKeys.add(`Notice::${rUp}`);
                    }
                  });
                } else {
                  if (/^(?:AD|AA|AB|MA|MB)[0-9A-Z]{8,}/i.test(cid)) coveredAppealCaseIds.add(cid);
                  [
                    ...(caseFolderScan.noticeItems || []).map((x) => x?.colFields?.referenceNo),
                    ...(caseFolderScan.hearingItems || []).map((x) => x?.colFields?.referenceNo),
                    ...(caseFolderScan.orderItems || []).map((x) => x?.colFields?.referenceNo),
                    ...noticesOut.map((x) => x?.referenceNo),
                    ...hearingsOut.map((x) => x?.referenceNo),
                    ...ordersOut.map((x) => x?.oioRefNo || x?.referenceNo),
                    ...appealsOut.map((x) => x?.arn || x?.referenceNo),
                    ...(Array.isArray(caseDetails.referencedNoticeRefs) ? caseDetails.referencedNoticeRefs : []),
                  ].forEach((tok) => {
                    const rUp = String(tok || '').replace(/\s+/g, '').toUpperCase();
                    if (/^(?:ZD|ZA|AD|AA|AB|MA|MB)[0-9A-Z]{8,}$/i.test(rUp)) {
                      coveredAppealChildRefs.add(rUp);
                    }
                  });
                }
              }
            } else if (caseFolderScan?.portalError || caseFolderScan?.redirectedToMyApps) {
              folderPortalError = Boolean(caseFolderScan?.portalError);
              stepWarnings.push(
                caseFolderScan?.redirectedToMyApps
                  ? `Row "${row.referenceNo || 'Appeal'}" jumped to My Applications — returned cleanly to Notices & Orders list.`
                  : `Row "${row.referenceNo || 'Case'}" showed GST Portal Service Error when opened — recovered list cleanly.`
              );
              await navigateToNoticeSection(sec, true);
              await sleep(1400);
            }

            if (!caseFolderScan?.portalError && !caseFolderScan?.redirectedToMyApps) {
              // Always return cleanly to the Case List before opening next row (even if SPA URL stayed constant!)
              if (!folderPortalError) {
                await execMainTimeout(
                  gstTabId,
                  async (secFrags) => {
                    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
                    const backBtn = Array.from(document.querySelectorAll('a, button, input[type="button"], input[type="submit"]')).find((el) => {
                      if (el.closest('header, nav.navbar, table, .modal') || el.offsetParent === null) return false;
                      const txt = (el.textContent || el.value || '').replace(/\s+/g, ' ').trim();
                      return (
                        /^\s*(?:<\s*|«\s*|←\s*)?(?:back(?:\s+to\s+(?:list|search|cases|notices?))?|go\s*back|return\s+to\s+list)\s*$/i.test(txt) ||
                        Boolean(el.querySelector('.fa-arrow-left, .glyphicon-arrow-left, .fa-chevron-left'))
                      );
                    });
                    if (backBtn) {
                      backBtn.click();
                    } else {
                      const bcLink = Array.from(document.querySelectorAll('.breadcrumb a, ol.breadcrumb a')).find((a) =>
                        (secFrags || []).some((f) => String(f || '').startsWith('/') && (a.getAttribute('href') || '').includes(f))
                      );
                      if (bcLink) {
                        bcLink.setAttribute('target', '_self');
                        bcLink.click();
                      } else if (window.history.length > 1) {
                        window.history.back();
                      }
                    }

                    // Wait cleanly inside SPA until Back transition finishes & table rows actually mount
                    const s0 = Date.now();
                    while (Date.now() - s0 < 9000) {
                      await wait(600);
                      const hasListFilters = Array.from(document.querySelectorAll('table thead input')).some((el) => el.offsetParent !== null);
                      const visibleRows = Array.from(document.querySelectorAll('table tbody tr')).filter((tr) => tr.offsetParent !== null);
                      const emptyList = /no\s+(?:matching\s+)?(?:record|notice|order|appeal|case|data)s?/i.test(document.body?.innerText || '');
                      const dm = document.getElementById('dimmer') || document.querySelector('.dimmer-holder');
                      const dmHide = !dm || ['none', 'hidden', '0'].includes(window.getComputedStyle(dm).display) || window.getComputedStyle(dm).opacity === '0' || dm.offsetParent === null;
                      if (dmHide && hasListFilters && (visibleRows.length > 0 || emptyList)) break;
                    }
                  },
                  [sec.frags || []],
                  18000,
                  'Back to GST Notice List'
                ).catch(() => {});
                await sleep(850);
                const postBackTab = await chrome.tabs.get(gstTabId).catch(() => null);
                if (postBackTab && postBackTab.status !== 'complete') {
                  await waitForTabComplete(gstTabId, 10000).catch(() => {});
                }
              }

              let curAfterBack = { href: '', portalError: false, hasListRows: false, stillFolder: false };
              for (let ab = 0; ab < 4; ab++) {
                curAfterBack = await execMainTimeout(
                  gstTabId,
                  () => {
                    const txt = document.body?.innerText || '';
                    const portalError = /Service\s*Error|Service\s*Unavailable|Error\s*Page|HTTP\s*Status\s*5\d{2}|Internal\s*Server\s*Error|An\s+error\s+occurred\s+while\s+processing|Sorry\s+for\s+the\s+inconvenience|Unable\s+to\s+process\s+your\s+request|Access\s*Denied|Request\s*Rejected|\/error\/|\/services\/error|\/litserv\/error/i.test(
                      `${window.location.href} ${txt}`
                    );
                    const hasListFilters = Array.from(document.querySelectorAll('table thead input')).some((el) => el.offsetParent !== null);
                    const folderTabHit = Array.from(
                      document.querySelectorAll('.left-menu a, .side-menu a, .nav-tabs a, .nav-pills a, .list-group a, .list-group li, [role="tab"]')
                    ).some((el) => !el.closest('header, nav.navbar') && el.offsetParent !== null && /\b(?:intimation|replies|hearing|orders)\b/i.test(el.textContent || ''));
                    const hasBackOnly = Array.from(document.querySelectorAll('a, button, input[type="button"], input[type="submit"]')).some(
                      (el) => !el.closest('header, nav.navbar, table') && el.offsetParent !== null && /^\s*(?:<\s*)?back(?:\s+to\s+(?:list|search|cases|notices?))?\s*$/i.test((el.textContent || el.value || '').trim())
                    );
                    const stillFolder = Boolean((folderTabHit && !hasListFilters) || (hasBackOnly && /Case\s*(?:Details|Reference|ID)|Proceeding\s*Details/i.test(txt) && !hasListFilters));
                    const hasRows = Array.from(document.querySelectorAll('table tbody tr')).some((tr) => tr.offsetParent !== null);
                    return { href: window.location.href, portalError, hasListRows: !stillFolder && (hasRows || hasListFilters), stillFolder };
                  },
                  [],
                  10000,
                  'Check State After Back'
                ).catch(() => ({ href: '', portalError: false, hasListRows: false, stillFolder: false }));
                if (curAfterBack.portalError || curAfterBack.hasListRows) break;
                await sleep(550);
              }

              if (folderPortalError || curAfterBack.portalError) {
                await navigateToNoticeSection(sec, true);
                await sleep(1300);
              } else if ((curAfterBack.stillFolder || !curAfterBack.hasListRows) && i + 1 < toInspect.length) {
                await navigateToNoticeSection(sec, false);
                await sleep(1300);
              }
            }
          }
        }

        if (!caseDetails) {
          let rowPdfDoc = null;
          if (row.dlMarkerId && !folderPortalError) {
            await progress(`Step 3/4: Downloading ${row.orderDate ? 'Order' : 'Notice'} PDF (${row.referenceNo || 'Row'})...`);
            rowPdfDoc = await clickAndCaptureGstDocument(gstTabId, { markerId: row.dlMarkerId }).catch(() => null);
            if (rowPdfDoc?.portalError) {
              stepWarnings.push(
                `Row "${row.referenceNo || 'Case'}" PDF download triggered GST Service Error — recovered list.`
              );
              await navigateToNoticeSection(sec, true);
              await sleep(1000);
            }
          }
          const isOrderRowFallback = Boolean(
            row.orderDate ||
            /order|drc-?07|asmt-?12|apl-?04/i.test(`${row.type || ''} ${row.formType || ''} ${row.description || ''} ${row.statusText || ''}`)
          );
          const rowPdfBase64 = rowPdfDoc?.base64 || '';
          const rowFileName = rowPdfDoc?.fileName || `${row.referenceNo || 'GST'}_${isOrderRowFallback ? 'Order' : 'Notice'}.pdf`;
          const rowTextContent = rowPdfDoc?.textFallback || `${row.description || ''} ${row.statusText || ''}`.trim();
          caseDetails = {
            ...row,
            preferSingleStagePdf: true,
            notices: row.orderDate && !row.issuedDate ? [] : [{
              referenceNo: row.referenceNo,
              formType: row.formType,
              issuedDate: row.issuedDate,
              dueDate: row.dueDate,
              section: row.section,
              description: row.description,
              ...(isOrderRowFallback ? {} : { pdfBase64: rowPdfBase64, fileName: rowFileName, textContent: rowTextContent }),
            }],
            replies: row.replyDate ? [{ filedDate: row.replyDate }] : [],
            hearings: row.hearingDate ? [{ hearingDate: row.hearingDate }] : [],
            orders: row.orderDate || isOrderRowFallback
              ? [{
                  orderDate: row.orderDate || row.issuedDate,
                  statusText: row.statusText,
                  totalDemandAmount: row.demandAmount,
                  pdfBase64: rowPdfBase64,
                  fileName: rowFileName,
                  textContent: rowTextContent,
                }]
              : [],
          };
        }

        const dedupSaveKey = `${sec.sectionKind || 'Notice'}::${String(
          caseDetails.referenceNo || caseDetails.caseId || caseDetails.demandId || rowCanonKey
        )
          .replace(/\s+/g, '')
          .toUpperCase()}`;
        if (!collectedByKey.has(dedupSaveKey)) {
          collectedByKey.set(dedupSaveKey, caseDetails);
        }
        } catch (rowErr) {
          stepWarnings.push(
            `Row "${row.referenceNo || 'Case'}" skipped due to portal step error: ${rowErr?.message || 'Timeout/Error'}`
          );
          await navigateToNoticeSection(sec, false).catch(() => {});
          await sleep(600);
        }
      }

      // When fetching one particular Notice or Appeal, stop immediately once found without scanning remaining portal sections
      if (targetNotice && collectedByKey.size > 0) {
        break;
      }
    }

    const collectedCases = Array.from(collectedByKey.values());

    const extracted = {
      gstin: identity?.gstin || expectedGstin,
      tradeName: identity?.tradeName || '',
      cases: collectedCases,
      skippedCount: Math.max(skippedCount, portalSkippedItems.length),
      skippedItems: portalSkippedItems,
      cutoffIso,
      scannedSections,
      stepWarnings,
    };

    const finalNoticeExtracted = fallbackInput?._committedNewPassword
      ? { ...extracted, updatedPassword: fallbackInput._committedNewPassword }
      : extracted;

    try {
      await chrome.storage.local.set({
        lastNoticeExtraction: {
          extracted: finalNoticeExtracted,
          fallbackInput,
          capturedAt: Date.now(),
        },
      });
    } catch {
      // Fallback if 10MB MV3 storage quota is exceeded by heavy PDF blobs
      const compactExtracted = {
        ...finalNoticeExtracted,
        cases: (finalNoticeExtracted.cases || []).map((c) => ({
          ...c,
          portalDocuments: Array.isArray(c.portalDocuments)
            ? c.portalDocuments.map(({ pdfBase64: _drop, ...rest }) => rest)
            : [],
        })),
      };
      await chrome.storage.local
        .set({
          lastNoticeExtraction: {
            extracted: compactExtracted,
            fallbackInput,
            capturedAt: Date.now(),
          },
        })
        .catch(() => {});
    }

    const loggedOutCleanly = await logoutGstPortalProperly(gstTabId, progress, stepWarnings, fallbackInput);

    await savePopupStatus(
      'completed',
      loggedOutCleanly
        ? `Notice Sync complete (${collectedCases.length} new/updated, ${skippedCount} skipped) & logged out properly!`
        : `Notice Sync complete (${collectedCases.length} new/updated, ${skippedCount} skipped)!`
    );

    await notifyClientify(originClientifyTabId, {
      type: 'CLIENTIFY_EXTENSION_NOTICE_RESULT',
      extracted: finalNoticeExtracted,
      fallbackInput,
    });

    if (originClientifyTabId) {
      await chrome.tabs.update(originClientifyTabId, { active: true }).catch(() => {});
    }
    await closePortalTabAfterTask(gstTabId, fallbackInput, loggedOutCleanly);
  } catch (err) {
    const msg = err?.message || 'GST Notice & Order Extension Sync failed.';
    await savePopupStatus('error', msg);
    await notifyClientify(originClientifyTabId, {
      type: 'CLIENTIFY_EXTENSION_NOTICE_ERROR',
      error: msg,
    });
  } finally {
    activeSyncInProgress = false;
    activeSyncStartedAt = 0;
    activeSyncTabId = null;
  }
}

// ---------------------------------------------------------------------------
// INCOME TAX E-PORTAL STEP-BY-STEP AUTOMATION (Profile, Multi-AY ITR, Audit/BS)
// ---------------------------------------------------------------------------

async function clearStaleItCookies() {
  try {
    const allCookies = await chrome.cookies.getAll({});
    for (const c of allCookies) {
      if (c.domain && /incometax\.gov\.in$/i.test(c.domain.replace(/^\./, ''))) {
        const protocol = c.secure ? 'https:' : 'http:';
        const host = c.domain.startsWith('.') ? c.domain.slice(1) : c.domain;
        const url = `${protocol}//${host}${c.path || '/'}`;
        await chrome.cookies.remove({ url, name: c.name }).catch(() => {});
      }
    }
  } catch {}
}

async function savePendingGstSearch(data) {
  const rec = { ...data, updatedAt: Date.now() };
  await chrome.storage.local.set({ [PENDING_GST_SEARCH_KEY]: rec }).catch(() => {});
  return rec;
}

async function loadPendingGstSearch() {
  try {
    const res = await chrome.storage.local.get([PENDING_GST_SEARCH_KEY]);
    const rec = res?.[PENDING_GST_SEARCH_KEY];
    if (!rec || typeof rec !== 'object') return null;
    if (rec.updatedAt && Date.now() - rec.updatedAt > 3 * 60 * 1000) {
      await chrome.storage.local.remove([PENDING_GST_SEARCH_KEY]).catch(() => {});
      return null;
    }
    return rec;
  } catch {
    return null;
  }
}

async function clearPendingGstSearch() {
  await chrome.storage.local.remove([PENDING_GST_SEARCH_KEY]).catch(() => {});
}

async function fillGstSearchTaxpayerCleanly(tabId, valueVal, mode = 'gstin') {
  const cleanVal = String(valueVal || '').trim().toUpperCase();
  if (!tabId || !cleanVal) return false;
  await sleep(900);
  const ok = await execIsolated(
    tabId,
    async (targetText, searchMode) => {
      if (window.__clyGstSearchFilledFor === targetText) return true;
      if (window.__clyGstSearchFillingNow) return false;
      window.__clyGstSearchFillingNow = true;
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      try {
        // Switch mode radio/link cleanly if ARN/TRN search requested and toggle is present
        if (searchMode === 'arn') {
          const arnSwitch = Array.from(document.querySelectorAll('a, button, label, input[type="radio"]')).find((el) =>
            /\b(?:search\s*temp|trn|arn)\b/i.test(
              `${el.innerText || el.textContent || ''} ${el.value || ''} ${el.getAttribute('aria-label') || ''}`
            )
          );
          if (arnSwitch) {
            try { arnSwitch.click(); } catch {}
            await wait(450);
          }
        }

        const findInput = () =>
          document.getElementById('for_gstin') ||
          document.querySelector(
            'input[name="for_gstin"], input[name*="gstin" i], input[id*="gstin" i], input[placeholder*="GSTIN" i], input[placeholder*="UIN" i]'
          ) ||
          (searchMode === 'arn'
            ? document.querySelector(
                'input[name*="arn" i], input[id*="arn" i], input[name*="trn" i], input[placeholder*="ARN" i], input[placeholder*="TRN" i]'
              )
            : null);

        let inp = null;
        for (let i = 0; i < 30; i++) {
          const candidate = findInput();
          if (candidate && candidate.offsetParent !== null && !candidate.disabled) {
            inp = candidate;
            break;
          }
          await wait(300);
        }
        if (!inp) return false;

        const curVal = String(inp.value || '').trim().toUpperCase();
        if (curVal !== targetText) {
          inp.scrollIntoView?.({ block: 'center' });
          inp.focus();
          inp.dispatchEvent(new Event('focus', { bubbles: true }));
          await wait(160);
          if (inp.value) {
            try {
              inp.select?.();
              document.execCommand('delete', false);
            } catch {}
            inp.value = '';
            inp.dispatchEvent(new InputEvent('input', { inputType: 'deleteContentBackward', bubbles: true }));
            await wait(90);
          }
          for (const ch of targetText) {
            const code = ch.charCodeAt(0);
            inp.dispatchEvent(new KeyboardEvent('keydown', { key: ch, keyCode: code, which: code, bubbles: true }));
            inp.dispatchEvent(
              new KeyboardEvent('keypress', { key: ch, keyCode: code, charCode: code, which: code, bubbles: true })
            );
            let inserted = false;
            try {
              inserted = document.execCommand('insertText', false, ch);
            } catch {}
            if (!inserted) {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
              const nextVal = (inp.value || '') + ch;
              if (setter) setter.call(inp, nextVal);
              else inp.value = nextVal;
              inp.dispatchEvent(new InputEvent('input', { data: ch, inputType: 'insertText', bubbles: true }));
            }
            inp.dispatchEvent(new KeyboardEvent('keyup', { key: ch, keyCode: code, which: code, bubbles: true }));
            await wait(38);
          }
          await wait(180);
          inp.dispatchEvent(new Event('change', { bubbles: true }));
        }

        window.__clyGstSearchFilledFor = targetText;

        // AngularJS on GST searchtp reveals CAPTCHA right after valid GSTIN entry — focus CAPTCHA box cleanly!
        for (let cTry = 0; cTry < 16; cTry++) {
          const cap =
            document.getElementById('fo-captcha') ||
            document.getElementById('captcha') ||
            document.querySelector(
              'input[name="fo-captcha"], input[name*="captcha" i], input[id*="captcha" i], input[placeholder*="characters shown" i], input[placeholder*="captcha" i]'
            );
          if (cap && cap.offsetParent !== null && !cap.disabled) {
            await wait(200);
            cap.focus();
            break;
          }
          await wait(250);
        }
        return true;
      } finally {
        window.__clyGstSearchFillingNow = false;
      }
    },
    [cleanVal, mode]
  ).catch(() => false);
  return Boolean(ok);
}

async function fillItLoginCredentialsCleanly(tabId, pan, password, passVersion = 0) {
  const cleanPan = String(pan || '').trim().toUpperCase();
  const cleanPass = String(password || '');
  if (!cleanPan && !cleanPass) return;

  // Give Angular SPA time to finish booting & settle telemetry before interacting (prevents login spinner lock)
  await sleep(2000);

  await execMain(
    tabId,
    async (panVal, passVal, pVer) => {
      if (window.__clyItFillInProgress) return;
      window.__clyItFillInProgress = true;
      window.__clyPortalAutoFilling = true;
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      try {
        if (/changepassword|forcechangepassword|update-?password|reset-?password/i.test(window.location.href)) {
          return;
        }

        const hasErrorBanner = () => {
          const errNodeTexts = Array.from(
            document.querySelectorAll('.alert-danger, .err-msg, .error-msg, .mat-error, .text-danger, [role="alert"], .mat-snack-bar-container')
          )
            .filter((e) => e.offsetParent !== null || e.closest('.cdk-overlay-container'))
            .map((e) => (e.innerText || '').trim())
            .join(' ');
          return (
            !/captcha|otp|one\s*time\s*password/i.test(errNodeTexts) &&
            /\b(?:invalid\s+(?:user|pan|credentials|password)|incorrect\s+(?:user|pan|password)|does\s+not\s+exist|account\s+locked)\b/i.test(
              errNodeTexts
            )
          );
        };
        if (hasErrorBanner()) return;

        const isSpinnerVisible = () =>
          Array.from(
            document.querySelectorAll(
              '.ngx-spinner-overlay, mat-progress-spinner, mat-spinner, [role="progressbar"], .spinner-border, .loading-overlay, .loader'
            )
          ).some((el) => {
            if (!el) return false;
            const st = window.getComputedStyle(el);
            if (!st || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          });

        const waitSpinnersClear = async (maxMs = 14000) => {
          const t0 = Date.now();
          while (Date.now() - t0 < maxMs) {
            if (!isSpinnerVisible()) {
              await wait(250);
              if (!isSpinnerVisible()) return true;
            }
            await wait(350);
          }
          return false;
        };

        const typeSlowly = async (el, val, charDelayMs = 68) => {
          if (!el) return;
          const targetVal = String(val || '');
          const curVal = String(el.value || '');
          if (curVal === targetVal) return;
          try {
            el.scrollIntoView?.({ block: 'center' });
            el.focus();
            el.click();
            el.dispatchEvent(new Event('focus', { bubbles: true }));
            await wait(320);

            if (curVal) {
              try {
                el.select?.();
                document.execCommand('delete', false);
              } catch {}
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
              if (setter) setter.call(el, '');
              else el.value = '';
              el.dispatchEvent(new InputEvent('input', { inputType: 'deleteContentBackward', bubbles: true }));
              await wait(180);
            }

            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
            for (const ch of targetVal) {
              const code = ch.charCodeAt(0);
              el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, keyCode: code, which: code, bubbles: true }));
              el.dispatchEvent(
                new KeyboardEvent('keypress', { key: ch, keyCode: code, charCode: code, which: code, bubbles: true })
              );
              let inserted = false;
              try {
                inserted = document.execCommand('insertText', false, ch);
              } catch {}
              if (!inserted) {
                const next = (el.value || '') + ch;
                if (setter) setter.call(el, next);
                else el.value = next;
                el.dispatchEvent(new InputEvent('input', { data: ch, inputType: 'insertText', bubbles: true }));
              }
              el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, keyCode: code, which: code, bubbles: true }));
              await wait(charDelayMs);
            }
            await wait(350);
            el.dispatchEvent(new Event('change', { bubbles: true }));
          } catch {}
        };

        const panInputNow = () =>
          document.querySelector(
            '#panAdhaarUserId, input[name="panAdhaarUserId"], input[formcontrolname*="userId" i], input[placeholder*="PAN" i]'
          );
        const passInputNow = () =>
          document.querySelector('#loginPasswordField, input[type="password"], input[formcontrolname*="pass" i]');

        const waitEnabledContinueBtn = async (maxMs = 5500) => {
          const bStart = Date.now();
          while (Date.now() - bStart < maxMs) {
            const btn = Array.from(document.querySelectorAll('button')).find(
              (b) =>
                /continue|login/i.test((b.textContent || '').trim()) &&
                !/forgot|back|cancel|register/i.test((b.textContent || '').trim()) &&
                b.offsetParent !== null &&
                !b.disabled &&
                b.getAttribute('aria-disabled') !== 'true' &&
                !b.classList.contains('mat-button-disabled')
            );
            if (btn) return btn;
            await wait(300);
          }
          return null;
        };

        await waitSpinnersClear(12000);

        // Wait patiently until Angular mounts Step 1 (PAN) or Step 2 (Password)
        const mountStart = Date.now();
        while (!panInputNow() && !passInputNow() && Date.now() - mountStart < 12000) {
          await wait(350);
        }

        window.__clyItContinueClickedVer = window.__clyItContinueClickedVer ?? -1;
        window.__clyItPwdContinueClickedVer = window.__clyItPwdContinueClickedVer ?? -1;
        if (!passInputNow() && panVal && window.__clyItContinueClickedVer !== pVer) {
          const panInput = panInputNow();
          if (panInput && !panInput.disabled) {
            await typeSlowly(panInput, panVal, 68);
            // Let Angular async validators settle gently before enabling/clicking Continue
            await wait(1200);

            const contBtn = await waitEnabledContinueBtn(5500);
            if (contBtn && !hasErrorBanner()) {
              await wait(450);
              window.__clyItContinueClickedVer = pVer;
              contBtn.click();
              await wait(2200);
            }
          }
        }

        if (passVal) {
          const w0 = Date.now();
          while (Date.now() - w0 < 16000) {
            if (hasErrorBanner()) return;
            const spinnerActive = isSpinnerVisible();
            const pEl = passInputNow();
            if (!spinnerActive && pEl && pEl.offsetParent !== null) break;
            await wait(400);
          }

          const pwdEl = passInputNow();
          if (pwdEl && pwdEl.offsetParent !== null && !hasErrorBanner()) {
            // Let Angular Screen 2 (Secure Access checkbox + password field) settle completely
            await wait(900);

            const findUncheckedSecureBox = () =>
              Array.from(document.querySelectorAll('input[type="checkbox"]')).find((c) => !c.checked);

            const chk = findUncheckedSecureBox();
            if (chk) {
              const clickTarget =
                chk.closest('mat-checkbox')?.querySelector('label, .mat-checkbox-inner-container') ||
                chk.closest('label') ||
                chk;
              try { clickTarget.click(); } catch {}
              await wait(950);
              if (findUncheckedSecureBox() || pwdEl.disabled) {
                try { chk.click(); } catch {}
                await wait(900);
              }
            }

            // Wait until password input becomes enabled after checkbox confirmation
            const eStart = Date.now();
            while (pwdEl.disabled && Date.now() - eStart < 4500) {
              await wait(250);
            }

            if (!pwdEl.disabled && !pwdEl.readOnly) {
              if (pwdEl.value !== passVal) {
                await typeSlowly(pwdEl, passVal, 68);
              }
              await wait(950);

              const hasEmptyCaptcha = Array.from(
                document.querySelectorAll('input[name*="captcha" i], input[id*="captcha" i], input[placeholder*="captcha" i]')
              ).some((c) => c.offsetParent !== null && !String(c.value || '').trim());

              if (
                window.__clyItPwdContinueClickedVer !== pVer &&
                pwdEl.value === passVal &&
                !findUncheckedSecureBox() &&
                !hasEmptyCaptcha &&
                !hasErrorBanner()
              ) {
                const submitBtn = await waitEnabledContinueBtn(5500);
                if (submitBtn && !hasErrorBanner()) {
                  await wait(400);
                  window.__clyItPwdContinueClickedVer = pVer;
                  submitBtn.click();
                }
              }
            }
          }
        }
      } finally {
        window.__clyItFillInProgress = false;
        window.__clyPortalAutoFilling = false;
      }
    },
    [cleanPan, cleanPass, Number(passVersion || 0)]
  ).catch(() => {});
}

async function navigateItSpaView(itTabId, menuPathHints, targetHashUrl, waitMs = 2400) {
  await execMain(
    itTabId,
    async (hints, hashUrl) => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const findMatches = (rx) => {
        const els = Array.from(
          document.querySelectorAll('a, button, span, li, div[role="menuitem"], [role="button"], .dropdown-item, .mat-menu-item')
        ).filter((el) => {
          if (!el || el.offsetParent === null) return false;
          const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
          return t && t.length <= 80 && rx.test(t);
        });
        return els.filter((el) => !els.some((other) => other !== el && el.contains(other)));
      };
      const clickByText = (rx) => {
        const hits = findMatches(rx);
        const exact = hits.find((el) => {
          const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
          return t.length <= 45;
        }) || hits[0];
        if (exact) {
          const host = exact.closest('a, button, li, [role="menuitem"], .mat-menu-item') || exact;
          try { host.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true })); } catch {}
          try { host.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); } catch {}
          try { exact.click(); } catch {}
          try { if (host !== exact) host.click(); } catch {}
          return true;
        }
        return false;
      };

      // If starting from a compact sub-page like My Bank Accounts where "e-File" is collapsed behind "menu" or Dashboard breadcrumb, restore menu visibility first
      const firstHintRx = hints?.[0] ? new RegExp(hints[0], 'i') : null;
      if (firstHintRx && findMatches(firstHintRx).length === 0) {
        const menuToggle = Array.from(document.querySelectorAll('button, a, span')).find(
          (el) => el.offsetParent !== null && /^\s*menu\s*$/i.test((el.textContent || '').replace(/\s+/g, ' ').trim())
        );
        if (menuToggle) {
          try { menuToggle.click(); } catch {}
          await wait(700);
        }
      }
      if (firstHintRx && findMatches(firstHintRx).length === 0) {
        const dashBtn = findMatches(/^\s*Dashboard\s*$/i)[0];
        if (dashBtn) {
          try { dashBtn.click(); } catch {}
        } else {
          window.location.assign('https://eportal.incometax.gov.in/iec/foservices/#/dashboard');
        }
        const t0 = Date.now();
        while (Date.now() - t0 < 5000) {
          if (findMatches(firstHintRx).length > 0) break;
          await wait(350);
        }
      }

      let clickedLast = false;
      for (const h of hints) {
        const rx = new RegExp(h, 'i');
        clickedLast = clickByText(rx);
        await wait(550);
      }

      if (!clickedLast && hashUrl) {
        if (!window.location.href.includes(hashUrl.split('#')[1] || hashUrl)) {
          window.location.assign(hashUrl);
        }
      }
    },
    [menuPathHints, targetHashUrl]
  ).catch(() => {});

  await sleep(waitMs);
}

/**
 * Captures an official Income Tax JSON download (e.g. "Download JSON" on View Filed Returns)
 * via in-page fetch/XHR/Blob hooks or Chrome download fallback, returning raw JSON text.
 */
async function captureItJsonDownload(itTabId, triggerSelector) {
  let capturedDownloadUrl = '';
  let capturedDownloadId = null;

  const onDownloadCreated = (dlItem) => {
    const u = dlItem?.finalUrl || dlItem?.url || '';
    const fn = dlItem?.filename || '';
    if (u && (/json/i.test(fn) || /incometax\.gov\.in|^blob:|^data:/i.test(u))) {
      capturedDownloadUrl = u;
      capturedDownloadId = dlItem?.id ?? null;
    }
  };
  chrome.downloads.onCreated.addListener(onDownloadCreated);

  try {
    const jsonText = await execMainTimeout(
      itTabId,
      async (sel) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const tryStoreJson = (rawTxt) => {
          const s = String(rawTxt || '').trim();
          if (s.length < 40 || s.length > 1500000) return false;
          if (!s.startsWith('{') && !s.startsWith('[')) return false;
          if (/^\s*\{\s*"(?:error|statusCode|message)"\s*:/i.test(s) && s.length < 400) return false;
          if (/ITR|Assessee|Father|PAN|PartA_GEN|Form_ITR|PersonalInfo|BankAccount|Verification/i.test(s)) {
            window.__clyItJsonCapture = s;
            return true;
          }
          return false;
        };

        if (!window.__clyItJsonHooksInstalled) {
          window.__clyItJsonHooksInstalled = true;
          const prevCreateObj = URL.createObjectURL.bind(URL);
          URL.createObjectURL = function (obj) {
            try {
              if (window.__clyCapturingItJsonNow && obj instanceof Blob && obj.size > 20 && obj.size <= 1500000) {
                obj.text().then((t) => tryStoreJson(t)).catch(() => {});
              }
            } catch {}
            return prevCreateObj(obj);
          };
          if (typeof window.fetch === 'function') {
            const prevFetch = window.fetch.bind(window);
            window.fetch = async function (...args) {
              const resp = await prevFetch(...args);
              try {
                if (window.__clyCapturingItJsonNow && resp?.ok) {
                  const ct = (resp.headers?.get('content-type') || '').toLowerCase();
                  if (/json|text|octet-stream/i.test(ct)) {
                    resp.clone().text().then((t) => tryStoreJson(t)).catch(() => {});
                  }
                }
              } catch {}
              return resp;
            };
          }
          const prevXhrSend = XMLHttpRequest.prototype.send;
          XMLHttpRequest.prototype.send = function () {
            try {
              this.addEventListener('load', function () {
                try {
                  if (!window.__clyCapturingItJsonNow || this.status < 200 || this.status >= 400) return;
                  if (this.response instanceof Blob && this.response.size <= 1500000) {
                    this.response.text().then((t) => tryStoreJson(t)).catch(() => {});
                  } else if (typeof this.responseText === 'string') {
                    tryStoreJson(this.responseText);
                  }
                } catch {}
              });
            } catch {}
            return prevXhrSend.apply(this, arguments);
          };
        }

        window.__clyItJsonCapture = '';
        window.__clyCapturingItJsonNow = true;
        try {
          const btn = document.querySelector(sel);
          if (!btn) return '';
          try { btn.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch {}
          try { btn.click(); } catch {}
          const start = Date.now();
          while (Date.now() - start < 5500) {
            if (window.__clyItJsonCapture) break;
            await wait(220);
          }
          return window.__clyItJsonCapture || '';
        } finally {
          window.__clyCapturingItJsonNow = false;
        }
      },
      [triggerSelector],
      12000
    ).catch(() => '');

    if (jsonText && jsonText.trim().startsWith('{')) {
      if (capturedDownloadId !== null) {
        chrome.downloads.cancel(capturedDownloadId).catch(() => {});
      }
      return jsonText;
    }

    if (capturedDownloadUrl && /^(?:https?|blob|data):/i.test(capturedDownloadUrl)) {
      const fetched = await execMainTimeout(
        itTabId,
        async (u) => {
          try {
            if (/^data:.*?;base64,/i.test(u)) {
              const b64 = u.split(',')[1] || '';
              return atob(b64).slice(0, 1500000);
            }
            const r = await fetch(u, { credentials: 'include' });
            return r.ok ? (await r.text()).slice(0, 1500000) : '';
          } catch {
            return '';
          }
        },
        [capturedDownloadUrl],
        8000
      ).catch(() => '');
      if (capturedDownloadId !== null) {
        chrome.downloads.cancel(capturedDownloadId).catch(() => {});
      }
      if (fetched && fetched.trim().startsWith('{')) return fetched;
    }
    return '';
  } finally {
    chrome.downloads.onCreated.removeListener(onDownloadCreated);
  }
}

async function runItPortalStepExtraction(itTabId, originClientifyTabId, fallbackInput = {}) {
  if (activeSyncInProgress) return;
  activeSyncInProgress = true;

  const emitIt = async (type, extra = {}) => {
    await notifyClientify(originClientifyTabId, { type, ...extra });
  };
  const progress = async (msg) => {
    await savePopupStatus('running', msg);
    await emitIt('CLIENTIFY_EXTENSION_IT_PROGRESS', { stageMessage: msg });
  };

  try {
    const stepMode = String(fallbackInput?.stepMode || 'all').toLowerCase();
    const rawSteps = fallbackInput?.steps && typeof fallbackInput.steps === 'object' ? fallbackInput.steps : null;
    const stepsCfg = rawSteps
      ? {
          profile: Boolean(rawSteps.profile),
          returns: Boolean(rawSteps.returns),
          audit: Boolean(rawSteps.audit),
          logout: rawSteps.logout !== false && fallbackInput?.autoLogoutAfterSync !== false,
        }
      : {
          profile: stepMode === 'all' || stepMode === 'profile',
          returns: stepMode === 'all' || stepMode === 'returns',
          audit: stepMode === 'all' || stepMode === 'audit',
          logout: stepMode === 'all' || stepMode === 'logout' || fallbackInput?.autoLogoutAfterSync !== false,
        };

    const normalizeAyLocal = (raw) => {
      const m = String(raw || '').trim().match(/\b(20\d{2})\s*[-–]\s*(?:20)?(\d{2})\b/);
      if (!m) return '';
      const sy = Number(m[1]);
      return `${sy}-${String((sy + 1) % 100).padStart(2, '0')}`;
    };
    const fyToAyLocal = (raw) => {
      const m = String(raw || '').trim().match(/\b(20\d{2})\s*[-–]\s*(?:20)?(\d{2})\b/);
      if (!m) return '';
      const sy = Number(m[1]) + 1;
      return `${sy}-${String((sy + 1) % 100).padStart(2, '0')}`;
    };

    const sessionProbe = await execMain(itTabId, () => {
      const href = window.location.href;
      const body = document.body?.innerText || '';
      const hasLogin = Boolean(
        document.querySelector('#panAdhaarUserId, #loginPasswordField') || /\/login\b/i.test(href)
      );
      const denied = /access\s*denied|session\s*expired|unauthorized/i.test(`${href} ${body}`);
      const panM = body.match(/\b([A-Z]{5}[0-9]{4}[A-Z])\b/);
      return { href, hasLogin, denied, pan: panM?.[1] || '' };
    });

    if (!sessionProbe || sessionProbe.hasLogin) {
      throw new Error('Income Tax Portal is not logged in yet. Complete PAN/Password/OTP login first.');
    }
    if (sessionProbe.denied) {
      throw new Error('Income Tax Portal shows Session Expired / Access Denied. Re-login cleanly and retry.');
    }

    const expectedPan = String(fallbackInput?.pan || '').trim().toUpperCase();
    if (expectedPan && sessionProbe.pan && sessionProbe.pan !== expectedPan) {
      throw new Error(
        `PAN Mismatch: Portal is logged into ${sessionProbe.pan}, not selected client ${expectedPan}. Logout or switch account first.`
      );
    }

    const targetAYRaw = String(fallbackInput?.targetAY || fallbackInput?.selectedAY || '').trim();
    const targetFY = String(fallbackInput?.targetFY || fallbackInput?.selectedYear || '').trim();
    const targetAY = normalizeAyLocal(targetAYRaw) || fyToAyLocal(targetFY) || '';
    const warnings = [];
    const extracted = {
      pan: sessionProbe.pan || expectedPan,
      legalName: '',
      fatherName: '',
      dob: '',
      aadhaarLinked: undefined,
      aadhaarStatus: '',
      aadhaarNumber: '',
      aadhaarText: '',
      mobile: '',
      email: '',
      address: '',
      category: '',
      bankDetails: null,
      bankText: '',
      profileText: '',
      filedItrJsonText: '',
      itrFormPdfBase64: '',
      itrFormPdfFileName: '',
      filedReturns: [],
      filedReturnsText: '',
      returnPdfBase64: '',
      returnPdfFileName: '',
      returnPdfAy: '',
      returnPdfsByAy: {},
      filedForms: [],
      filedFormsText: '',
      auditPdfBase64: '',
      auditPdfFileName: '',
      warnings,
      completedSteps: [],
    };

    // STEP 1: Capture Dashboard Greeting/Aadhaar -> My Profile -> My Bank Account
    if (stepsCfg.profile) {
      await progress('Step 1/4: Checking Dashboard & opening IT Portal -> My Profile...');

      // Snapshot header greeting / Dashboard Aadhaar status & attach passive JSON listener before navigating
      await execMain(itTabId, () => {
        if (window.__clyItPassiveProfileListenerInstalled) return;
        window.__clyItPassiveProfileListenerInstalled = true;
        window.__clyItCapturedProfilePayloads = [];
        const stashIfInteresting = (txt) => {
          try {
            const s = String(txt || '').trim();
            if (s.length < 25 || s.length > 250000 || (!s.startsWith('{') && !s.startsWith('['))) return;
            if (/fthrName|fatherName|father_name|nameAsPerPan|firstName|assesseeName|bankAcc|ifsc|aadhaar/i.test(s)) {
              window.__clyItCapturedProfilePayloads.push(s);
              if (window.__clyItCapturedProfilePayloads.length > 12) {
                window.__clyItCapturedProfilePayloads.shift();
              }
            }
          } catch {}
        };
        if (typeof window.fetch === 'function') {
          const prevFetch = window.fetch.bind(window);
          window.fetch = async function (...args) {
            const r = await prevFetch(...args);
            try {
              if (r?.ok && /json/i.test(r.headers?.get('content-type') || '')) {
                r.clone().text().then(stashIfInteresting).catch(() => {});
              }
            } catch {}
            return r;
          };
        }
        const prevSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.send = function () {
          try {
            this.addEventListener('load', function () {
              try {
                if (this.status >= 200 && this.status < 400 && typeof this.responseText === 'string') {
                  stashIfInteresting(this.responseText);
                }
              } catch {}
            });
          } catch {}
          return prevSend.apply(this, arguments);
        };
      }).catch(() => {});

      const dashSnapshot = await execMain(itTabId, () => {
        const raw = document.body?.innerText || '';
        const welcomeM = raw.match(/Welcome,?\s+([A-Z][A-Za-z\s.&'-]{2,70}?)(?:\n|\(|PAN|\b[A-Z]{5}\d{4}[A-Z]\b)/i);
        let welcomeName = welcomeM ? welcomeM[1].replace(/\s+/g, ' ').trim() : '';
        if (/^(?:taxpayer|user|back|dashboard|to\s+e-?filing)$/i.test(welcomeName)) welcomeName = '';
        return { raw, welcomeName };
      }).catch(() => ({ raw: '', welcomeName: '' }));

      // First try opening the top-right user profile dropdown / avatar so "My Profile" is visible
      await execMain(itTabId, async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const hasVisibleMyProfile = () =>
          Array.from(document.querySelectorAll('a, button, span[role="menuitem"], .dropdown-item, li, .mat-menu-item')).some(
            (el) => /\bMy\s+Profile\b/i.test((el.textContent || '').trim()) && el.offsetParent !== null
          );
        if (!hasVisibleMyProfile()) {
          const triggers = Array.from(
            document.querySelectorAll(
              'header button, header a, .header button, .user-menu, .profile-menu, [aria-haspopup="menu"], .mat-menu-trigger, button.dropdown-toggle'
            )
          ).filter((el) => el.offsetParent !== null);
          const avatarBtn =
            triggers.find((el) => /welcome|profile|\b[A-Z]{5}\d{4}[A-Z]\b/i.test(`${el.textContent || ''} ${el.getAttribute('aria-label') || ''}`)) ||
            triggers.find((el) => el.querySelector('mat-icon, .fa-user, .user-icon, .avatar')) ||
            triggers[triggers.length - 1] ||
            null;
          if (avatarBtn) {
            try { avatarBtn.click(); } catch {}
            await wait(700);
          }
        }
      }).catch(() => {});

      await navigateItSpaView(
        itTabId,
        ['My Profile'],
        'https://eportal.incometax.gov.in/iec/foservices/#/dashboard/myProfile/profileDetails',
        2800
      );

      const checkProfileLanded = await execMain(itTabId, () => {
        const t = document.body?.innerText || '';
        return /Personal\s+Details|Contact\s+Details|Name\s+as\s+per\s+PAN|First\s+Name|Father(?:'s|’s)?\s*Name|Jurisdiction\s+Details/i.test(t);
      }).catch(() => false);
      if (!checkProfileLanded) {
        await navigateItSpaView(
          itTabId,
          ['My Profile', 'Personal Details', 'View Profile'],
          'https://eportal.incometax.gov.in/iec/foservices/#/dashboard/myProfile',
          2600
        );
      }

      const profData = await execMain(itTabId, async (dashRaw, dashWelcomeName) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const t0 = Date.now();
        while (Date.now() - t0 < 11000) {
          const txt = document.body?.innerText || '';
          const spinning = Array.from(document.querySelectorAll('.ngx-spinner-overlay, mat-progress-spinner, [role="progressbar"]')).some(
            (el) => el.offsetParent !== null && el.getBoundingClientRect().width > 0
          );
          if (
            !spinning &&
            /Personal\s+Details|Name\s+as\s+per\s+PAN|First\s+Name|Father(?:'s|’s)?\s*Name|Date\s+of\s+Birth|Permanent\s+Account\s+Number/i.test(txt)
          ) {
            break;
          }
          await wait(400);
        }
        await wait(900);

        // Ensure Personal Details tab/accordion is expanded if present
        const personalTab = Array.from(document.querySelectorAll('a, button, li, span, .mat-tab-label')).find(
          (el) => /^\s*Personal\s+Details\s*$/i.test((el.textContent || '').replace(/\s+/g, ' ').trim()) && el.offsetParent !== null
        );
        if (personalTab) {
          try { personalTab.click(); } catch {}
          await wait(900);
        }

        const isPlaceholderVal = (v) =>
          !v ||
          /^(?:Edit|Update|Verify|Save|Cancel|Add|NA|N\/A|Not\s+Available|Not\s+Applicable|-|--|\*+)$/i.test(v.trim());

        const cleanExtractedVal = (v) =>
          String(v || '')
            .replace(/\b(?:Edit|Update|Save|Verify|Add)\b/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        const scrapeCurrentPane = () => {
          const raw = document.body?.innerText || '';
          const kvPairs = [];
          document
            .querySelectorAll(
              'mat-form-field, .form-group, .detail-item, .info-row, .profile-row, .mat-list-item, [class*="detail" i], [class*="field" i], .row > div, tr'
            )
            .forEach((box) => {
              if (!box || box.offsetParent === null) return;
              const inp = box.querySelector('input, textarea, select');
              const explicitLbl =
                box.querySelector('mat-label, label, .label, .field-label, th, strong, .text-muted, small, p')?.innerText ||
                inp?.getAttribute('aria-label') ||
                inp?.getAttribute('placeholder') ||
                inp?.getAttribute('formcontrolname') ||
                inp?.getAttribute('name') ||
                '';
              if (inp && explicitLbl) {
                const v = cleanExtractedVal(inp.value);
                const l = cleanExtractedVal(explicitLbl);
                if (l && !isPlaceholderVal(v) && l !== v) kvPairs.push({ lbl: l, val: v });
                return;
              }
              const boxLines = (box.innerText || '')
                .split(/\r?\n/)
                .map((x) => cleanExtractedVal(x))
                .filter((x) => x && !/^(?:Edit|Update|Verify|Save|Cancel|Add)$/i.test(x));
              if (boxLines.length === 2 && !isPlaceholderVal(boxLines[1]) && boxLines[0].length <= 45) {
                kvPairs.push({ lbl: boxLines[0], val: boxLines[1] });
              } else if (boxLines.length >= 2 && explicitLbl) {
                const l = cleanExtractedVal(explicitLbl);
                const cand = boxLines.find((ln) => ln.toLowerCase() !== l.toLowerCase() && !isPlaceholderVal(ln)) || '';
                if (l && cand) kvPairs.push({ lbl: l, val: cand });
              } else if (boxLines.length === 1 && boxLines[0].includes(':')) {
                const parts = boxLines[0].split(':');
                const l = cleanExtractedVal(parts[0]);
                const v = cleanExtractedVal(parts.slice(1).join(':'));
                if (l && !isPlaceholderVal(v)) kvPairs.push({ lbl: l, val: v });
              }
            });

          const rawLines = raw.split(/\r?\n/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
          const isNoiseLine = (s) =>
            !s ||
            isPlaceholderVal(s) ||
            /^(?:My\s+Profile|Personal\s+Details|Contact\s+Details|Jurisdiction\s+Details|Profile\s+Details|Bank\s+Account|My\s+Bank\s+Account)$/i.test(s);

          const pickKvOrText = (patterns) => {
            for (const p of patterns) {
              const rx = new RegExp(p, 'i');
              const hit = kvPairs.find((kv) => rx.test(kv.lbl));
              if (hit?.val && !isPlaceholderVal(hit.val)) return hit.val;
            }
            for (const p of patterns) {
              const rx = new RegExp(`(?:${p})\\s*[:\\-\\n]+\\s*(?:Edit\\s*[\\n:]+)?([^\\n]{2,110})`, 'i');
              const m = raw.match(rx);
              const val = cleanExtractedVal(m?.[1] || '');
              if (val && !isPlaceholderVal(val) && !isNoiseLine(val)) return val;
            }
            // Fallback: exact stacked label line followed by value line (ignoring inline Edit/Update buttons)
            for (const p of patterns) {
              const rx = new RegExp(p, 'i');
              for (let idx = 0; idx < rawLines.length - 1; idx++) {
                if (rawLines[idx].length <= 50 && rx.test(rawLines[idx])) {
                  for (let offset = 1; offset <= 2 && idx + offset < rawLines.length; offset++) {
                    const cand = cleanExtractedVal(rawLines[idx + offset]);
                    if (!isNoiseLine(cand)) return cand;
                  }
                }
              }
            }
            return '';
          };
          return { raw, pickKvOrText };
        };

        const p1 = scrapeCurrentPane();
        const combinedTexts = [p1.raw];

        const findPayloadKey = (obj, keys, depth = 0) => {
          if (!obj || typeof obj !== 'object' || depth > 7) return '';
          for (const k of keys) {
            const v = obj[k];
            if (typeof v === 'string' && v.trim() && !isPlaceholderVal(v)) return v.trim();
          }
          const children = Array.isArray(obj) ? obj : Object.values(obj);
          for (const c of children) {
            if (c && typeof c === 'object') {
              const hit = findPayloadKey(c, keys, depth + 1);
              if (hit) return hit;
            }
          }
          return '';
        };
        const payloadObjs = (Array.isArray(window.__clyItCapturedProfilePayloads) ? window.__clyItCapturedProfilePayloads : [])
          .map((s) => { try { return JSON.parse(s); } catch { return null; } })
          .filter(Boolean);
        const pickFromPayloads = (keys) => {
          for (const obj of payloadObjs) {
            const hit = findPayloadKey(obj, keys);
            if (hit) return hit;
          }
          return '';
        };

        let legalName = p1.pickKvOrText([
          '^Name\\s+as\\s+per\\s+PAN$',
          'Name\\s+as\\s+per\\s+PAN',
          'Full\\s+Name',
          'Assessee\\s+Name',
          'Taxpayer\\s+Name',
          '^\\s*Name\\s*$',
        ]);
        if (/^(?:My\s+Profile|Personal\s+Details|Contact\s+Details|Profile|Details|Dashboard)$/i.test(legalName)) {
          legalName = '';
        }
        if (!legalName) {
          const fn = p1.pickKvOrText(['^First\\s+Name$', 'First\\s+Name']) || pickFromPayloads(['firstName', 'frstName']);
          const mn = p1.pickKvOrText(['^Middle\\s+Name$', 'Middle\\s+Name']) || pickFromPayloads(['middleName', 'midName']);
          const ln = p1.pickKvOrText(['^Last\\s+Name$', 'Last\\s+Name', 'Sur\\s*name']) || pickFromPayloads(['lastName', 'surName', 'surname']);
          const joined = [fn, mn, ln].filter((x) => x && !isPlaceholderVal(x)).join(' ').trim();
          if (joined) legalName = joined;
        }
        if (!legalName) {
          legalName = pickFromPayloads(['nameAsPerPan', 'assesseeName', 'fullName', 'taxpayerName', 'name']);
        }
        if (!legalName) {
          const cardTitle = Array.from(
            document.querySelectorAll('.profile-name, .user-name, .taxpayer-name, aside h3, aside h4, .left-panel h3, .left-panel h4, .card-title')
          )
            .map((el) => cleanExtractedVal(el.innerText))
            .find(
              (t) =>
                t &&
                t.length >= 3 &&
                t.length <= 75 &&
                !/^(?:My\s+Profile|Personal\s+Details|Contact\s+Details|Profile|Details|Dashboard|\b[A-Z]{5}\d{4}[A-Z]\b)$/i.test(t)
            );
          if (cardTitle) legalName = cardTitle;
        }
        if (!legalName && dashWelcomeName) legalName = dashWelcomeName;

        let fatherName =
          p1.pickKvOrText(["Father(?:'s|’s|s)?\\s*Name", "Father\\s+Name", "S\\/O|D\\/O|W\\/O"]) ||
          pickFromPayloads(['fatherName', 'fthrName', 'father_name', 'fathersName']);
        let dob =
          p1.pickKvOrText(['Date\\s+of\\s+Birth', 'Date\\s+of\\s+Incorporation', 'D\\.?O\\.?B']) ||
          pickFromPayloads(['dob', 'dateOfBirth', 'birthDate']);
        let pan =
          p1.raw.match(/\b([A-Z]{5}[0-9]{4}[A-Z])\b/)?.[1] ||
          pickFromPayloads(['pan', 'panNo', 'panNumber']) ||
          '';
        let mobile =
          p1.raw.match(/\b(?:\+?91[\s-]?)?([6-9]\d{9})\b/)?.[1] ||
          pickFromPayloads(['mobile', 'mobileNo', 'priMobNo']) ||
          '';
        let email =
          p1.raw.match(/\b([a-z0-9._%+-]+@(?!incometax\.gov\.in)[a-z0-9.-]+\.[a-z]{2,})\b/i)?.[1]?.toLowerCase() ||
          pickFromPayloads(['email', 'emailId', 'priEmailId']).toLowerCase() ||
          '';
        let address = p1.pickKvOrText(['Communication\\s+Address', 'Permanent\\s+Address', 'Residence\\s+Address', 'Flat\\s*/\\s*Door', '^Address']);

        // Extract Aadhaar link status from My Profile text / dedicated Aadhaar tab or Dashboard snapshot
        let aadhaarRawVal = p1.pickKvOrText([
          'Link\\s*Aadhaar\\s*Status',
          'PAN[-\\s]*Aadhaar\\s*Link',
          'Aadhaar\\s*(?:Link(?:ing)?\\s*)?Status',
          'Aadhaar\\s*(?:Number|No\\.?)',
        ]);
        const aadhaarNumM = p1.raw.match(/(?:Aadhaar(?:\s*No\.?|\s*Number)?|UID)\s*[:\-|\n]*\s*((?:[X*]{4}[\s-]?){1,2}\d{4}|\d{4}[\s-]?\d{4}[\s-]?\d{4})\b/i)
          || p1.raw.match(/\b([X*]{4,8}[\s-]?\d{4})\b/);
        let aadhaarNumber = aadhaarNumM?.[1]?.replace(/\s+/g, ' ').trim() || '';

        const aadhaarTab = Array.from(document.querySelectorAll('a, button, li, span, .mat-tab-label')).find((el) =>
          /\b(?:Aadhaar\s+Details|Link\s+Aadhaar\s+Status)\b/i.test((el.textContent || '').replace(/\s+/g, ' ').trim()) &&
          el.offsetParent !== null &&
          !personalTab?.contains(el)
        );
        if (aadhaarTab && !aadhaarRawVal) {
          try { aadhaarTab.click(); } catch {}
          await wait(1200);
          const pa = scrapeCurrentPane();
          combinedTexts.push(pa.raw);
          aadhaarRawVal = pa.pickKvOrText(['Link\\s*Aadhaar\\s*Status', 'Aadhaar\\s*Status', 'Aadhaar']);
          if (!aadhaarNumber) {
            const mA = pa.raw.match(/\b([X*]{4,8}[\s-]?\d{4})\b/);
            if (mA) aadhaarNumber = mA[1].trim();
          }
        }

        const aadhaarCombined = [aadhaarRawVal, p1.raw, dashRaw || ''].join('\n');
        let aadhaarStatus = '';
        let aadhaarLinked;
        if (
          /(?:link\s*aadhaar\s*status|pan[-\s]*aadhaar|aadhaar\s*status)\s*[:\-|\n]*\s*(?:not\s+linked|pending|unlinked|inoperative)|not\s+linked\s+(?:to|with)\s+aadhaar/i.test(
            aadhaarCombined
          )
        ) {
          aadhaarStatus = 'Not Linked';
          aadhaarLinked = false;
        } else if (
          /(?:link\s*aadhaar\s*status|pan[-\s]*aadhaar|aadhaar\s*status)\s*[:\-|\n]*\s*(?:already\s+)?linked\b|(?:already\s+)?linked\s+(?:to|with)\s+aadhaar|\bLinked\b(?=.*Aadhaar)|(?:Aadhaar\s*:\s*Linked)/i.test(
            aadhaarCombined
          ) ||
          (aadhaarNumber && /aadhaar/i.test(aadhaarCombined))
        ) {
          aadhaarStatus = 'Linked';
          aadhaarLinked = true;
        }

        // Also click "Contact Details" inside My Profile sidebar so Primary Mobile / Email / Address load cleanly
        const contactTab = Array.from(document.querySelectorAll('a, button, li, span, .mat-tab-label')).find((el) =>
          /^\s*Contact\s+Details\s*$/i.test((el.textContent || '').replace(/\s+/g, ' ').trim()) && el.offsetParent !== null
        );
        if (contactTab) {
          try { contactTab.click(); } catch {}
          await wait(1400);
          const p2 = scrapeCurrentPane();
          combinedTexts.push(p2.raw);
          if (!mobile) mobile = p2.raw.match(/\b(?:\+?91[\s-]?)?([6-9]\d{9})\b/)?.[1] || '';
          if (!email) email = p2.raw.match(/\b([a-z0-9._%+-]+@(?!incometax\.gov\.in)[a-z0-9.-]+\.[a-z]{2,})\b/i)?.[1]?.toLowerCase() || '';
          const cAddr = p2.pickKvOrText(['Communication\\s+Address', 'Address\\s+Line', 'Flat\\s*/\\s*Door', '^Address']);
          if (cAddr && (!address || cAddr.length > address.length)) address = cAddr;
        }

        return {
          pan,
          legalName,
          fatherName,
          dob,
          aadhaarLinked,
          aadhaarStatus,
          aadhaarNumber,
          aadhaarText: aadhaarCombined.slice(0, 3000),
          mobile,
          email,
          address,
          profileText: combinedTexts.join('\n\n'),
        };
      }, [dashSnapshot.raw, dashSnapshot.welcomeName]).catch(() => null);

      if (profData) {
        extracted.pan = profData.pan || extracted.pan;
        extracted.legalName = profData.legalName || extracted.legalName;
        extracted.fatherName = profData.fatherName || extracted.fatherName;
        extracted.dob = profData.dob || extracted.dob;
        extracted.aadhaarLinked = typeof profData.aadhaarLinked === 'boolean' ? profData.aadhaarLinked : extracted.aadhaarLinked;
        extracted.aadhaarStatus = profData.aadhaarStatus || extracted.aadhaarStatus;
        extracted.aadhaarNumber = profData.aadhaarNumber || extracted.aadhaarNumber;
        extracted.aadhaarText = profData.aadhaarText || extracted.aadhaarText;
        extracted.mobile = profData.mobile || extracted.mobile;
        extracted.email = profData.email || extracted.email;
        extracted.address = profData.address || extracted.address;
        extracted.profileText = profData.profileText || '';
        extracted.completedSteps.push('profile');
      }

      // Check My Bank Account for IFSC / Primary Refund Account
      await progress('Step 1B/4: Opening My Bank Account (Bank Name, A/c No & IFSC)...');
      await execMain(itTabId, () => {
        try {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          document.querySelectorAll('.cdk-overlay-backdrop').forEach((b) => { try { b.click(); } catch {} });
        } catch {}
      }).catch(() => {});

      const isOnBankPageCheck = () => {
        const href = window.location.href || '';
        const txt = document.body?.innerText || '';
        return (
          /bank/i.test(href) ||
          /\b(?:Added\s+Bank\s+Accounts|Removed\s+Bank\s+Accounts|Failed\s+Bank\s+Accounts|Nominated\s+for\s+Refund|Validate\s+Bank\s+Account|Add\s+Bank\s+Account)\b/i.test(txt)
        );
      };

      // Click left sidebar leaf "My Bank Account" directly first (real Angular router link), then URL fallbacks
      await execMain(itTabId, async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const bankLinks = Array.from(
          document.querySelectorAll('a, button, li, [role="listitem"], [role="button"], mat-list-item, span, div')
        ).filter((el) => {
          if (!el || el.offsetParent === null) return false;
          const t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
          return /^\s*My\s+Bank\s+Account\s*$/i.test(t);
        });
        const leaf = bankLinks[bankLinks.length - 1] || null;
        if (leaf) {
          const host = leaf.closest('a, button, li, [role="listitem"], [role="button"], mat-list-item') || leaf;
          try { host.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch {}
          try { host.click(); } catch {}
          try { leaf.click(); } catch {}
          await wait(500);
        }
      }).catch(() => {});
      await sleep(2200);

      let bankLanded = await execMain(itTabId, isOnBankPageCheck).catch(() => false);
      if (!bankLanded) {
        await navigateItSpaView(
          itTabId,
          ['My Bank Account'],
          'https://eportal.incometax.gov.in/iec/foservices/#/dashboard/myBankAccount',
          2600
        );
        bankLanded = await execMain(itTabId, isOnBankPageCheck).catch(() => false);
      }
      if (!bankLanded) {
        await navigateItSpaView(
          itTabId,
          ['Services', 'My Bank Account'],
          'https://eportal.incometax.gov.in/iec/foservices/#/dashboard/myBankAccounts',
          2600
        );
        bankLanded = await execMain(itTabId, isOnBankPageCheck).catch(() => false);
      }
      if (!bankLanded) {
        await navigateItSpaView(
          itTabId,
          ['My Bank Account'],
          'https://eportal.incometax.gov.in/iec/foservices/#/dashboard/my-bank-account',
          2600
        );
        bankLanded = await execMain(itTabId, isOnBankPageCheck).catch(() => false);
      }

      if (bankLanded) {
        const bankData = await execMain(
          itTabId,
          async (knownAadhaar) => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const t0 = Date.now();
            while (Date.now() - t0 < 10000) {
              const rawNow = document.body?.innerText || '';
              const spinning = Array.from(document.querySelectorAll('.ngx-spinner-overlay, mat-progress-spinner, [role="progressbar"]')).some(
                (el) => el.offsetParent !== null && el.getBoundingClientRect().width > 0
              );
              if (
                !spinning &&
                (/\b[A-Z]{4}0[A-Z0-9]{6}\b/i.test(rawNow) ||
                  /Nominated\s+for\s+Refund|Added\s+Bank\s+Accounts|Removed\s+Bank\s+Accounts|No\s+Bank\s+Account/i.test(rawNow))
              ) {
                break;
              }
              await wait(400);
            }
            await wait(900);

            const addedTab = Array.from(document.querySelectorAll('a, button, .mat-tab-label, [role="tab"]')).find(
              (el) => /\bAdded\s+Bank/i.test((el.textContent || '').trim()) && el.offsetParent !== null
            );
            if (addedTab) {
              try { addedTab.click(); } catch {}
              await wait(800);
            }

            const rawPage = document.body?.innerText || '';
            // Safety guard: never scrape My Profile text as Bank Details if SPA stayed on Profile
            if (
              !/bank/i.test(window.location.href || '') &&
              !/\b(?:Added\s+Bank\s+Accounts|Removed\s+Bank\s+Accounts|Nominated\s+for\s+Refund)\b/i.test(rawPage)
            ) {
              return null;
            }

            const allCards = Array.from(document.querySelectorAll('.card, mat-card, tr, .bank-card, .panel, .mat-expansion-panel')).filter((el) => {
              if (el.offsetParent === null) return false;
              const t = el.innerText || '';
              return /\b[A-Z]{4}0[A-Z0-9]{6}\b/i.test(t) || /\b(?:Nominated\s+for\s+Refund|Validated)\b/i.test(t);
            });
            const leafCards = allCards.filter(
              (el) => !allCards.some((other) => other !== el && el.contains(other))
            );
            const preferred =
              leafCards.find((c) => /nominated\s+for\s+refund/i.test(c.innerText || '')) ||
              leafCards.find((c) => /\bprimary\b|\bvalidated\b/i.test(c.innerText || '')) ||
              leafCards[0] ||
              document.body;

            const raw = preferred?.innerText || rawPage;
            const ifsc = raw.match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/i)?.[1]?.toUpperCase() || '';
            let acc =
              raw.match(/(?:Account\s*(?:No\.?|Number)|A\/c\s*(?:No\.?)?)\s*[:\-|\n]*([0-9X*]{6,20})\b/i)?.[1] || '';
            if (!acc) {
              const maskedM = raw.match(/\b([X*]{4,14}\d{3,6})\b/i);
              const digitsM = !maskedM ? raw.match(/\b(\d{9,18})\b/) : null;
              acc = maskedM?.[1] || digitsM?.[1] || '';
            }
            const cleanKnownAadhaar = String(knownAadhaar || '').replace(/[\s-]/g, '').toUpperCase();
            const cleanAcc = String(acc || '').replace(/[\s-]/g, '').toUpperCase();
            if (cleanAcc && cleanKnownAadhaar && cleanAcc === cleanKnownAadhaar && !ifsc) {
              acc = '';
            }

            const headerTitleBlacklistRe =
              /\b(?:Added\s+Bank|Validated\s+Bank|Removed\s+Bank|Failed\s+Bank|My\s+Bank|Primary\s+Bank|Bank\s+Account|Bank\s+Details|Validate\s+Bank|Link\s+Bank)\b/i;
            const cardLines = raw
              .split(/\r?\n/)
              .map((l) => l.replace(/\s+/g, ' ').trim())
              .filter(Boolean);
            let bankName =
              cardLines.find((l) => /\bBank\b/i.test(l) && l.length <= 65 && !headerTitleBlacklistRe.test(l)) || '';
            if (!bankName) {
              const labeledM = raw.match(/(?:Bank\s*Name|Name\s+of\s+Bank)\s*[:\-|\n]+\s*([^\n]{3,60})/i);
              if (labeledM?.[1] && !headerTitleBlacklistRe.test(labeledM[1])) bankName = labeledM[1].trim();
            }
            if (!bankName) {
              const imgAlt = preferred?.querySelector?.('img[alt]')?.getAttribute?.('alt') || '';
              if (/bank/i.test(imgAlt) && !headerTitleBlacklistRe.test(imgAlt)) bankName = imgAlt.trim();
            }

            return {
              bankDetails: ifsc || acc || bankName ? { bankName: bankName || '', accountNo: acc || '', ifsc } : null,
              bankText: rawPage.slice(0, 4000),
            };
          },
          [extracted.aadhaarNumber]
        ).catch(() => null);
        if (bankData?.bankDetails) extracted.bankDetails = bankData.bankDetails;
        if (bankData?.bankText) extracted.bankText = bankData.bankText;
      } else {
        warnings.push('Could not navigate into My Bank Account view; check Bank Details manually if missing.');
      }
    }

    // STEP 2: View Filed Returns (Summary runs even in Profile-Only mode so latest ITR Form Type ITR-1/2/3/4 is detected!)
    if (stepsCfg.returns || stepsCfg.profile) {
      await progress(
        !stepsCfg.returns
          ? 'Step 1C/4: Detecting latest ITR Form Type (View Filed Returns summary)...'
          : targetAY
            ? `Step 2/4: Opening e-File -> Income Tax Returns -> View Filed Returns (Target AY ${targetAY})...`
            : 'Step 2/4: Opening e-File -> Income Tax Returns -> View Filed Returns...'
      );
      await execMain(itTabId, () => {
        try {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          document.querySelectorAll('.mat-dialog-container button, .modal.show button').forEach((b) => {
            if (b.offsetParent !== null && /^(?:cancel|close|×|✕)$/i.test((b.textContent || '').trim())) {
              try { b.click(); } catch {}
            }
          });
        } catch {}
      }).catch(() => {});

      await navigateItSpaView(
        itTabId,
        ['e-File', 'Income Tax Returns', 'View Filed Returns'],
        'https://eportal.incometax.gov.in/iec/foservices/#/dashboard/e-file/incometax/view-filed-returns',
        2800
      );

      const isOnFiledReturnsDom = () => {
        const txt = document.body?.innerText || '';
        if (/Added\s+Bank\s+Accounts|My\s+Bank\s+Accounts/i.test(txt) && !/Filings\s+till\s+date/i.test(txt)) return false;
        return /Filings\s+till\s+date|ITR\s*:\s*ITR-|Download\s+Receipt|Download\s+JSON|No\s+returns?\s+filed/i.test(txt);
      };
      let landedReturns = await execMain(itTabId, isOnFiledReturnsDom).catch(() => false);
      if (!landedReturns) {
        await navigateItSpaView(
          itTabId,
          ['Dashboard'],
          'https://eportal.incometax.gov.in/iec/foservices/#/dashboard',
          2200
        );
        await navigateItSpaView(
          itTabId,
          ['e-File', 'Income Tax Returns', 'View Filed Returns'],
          'https://eportal.incometax.gov.in/iec/foservices/#/dashboard/e-file/incometax/view-filed-returns',
          2800
        );
      }

      const retScan = await execMain(
        itTabId,
        async (wantedAY) => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const t0 = Date.now();
          while (Date.now() - t0 < 10000) {
            const raw = document.body?.innerText || '';
            if (/A\.?Y\.?\s*20\d{2}|Assessment\s*Year\s*20\d{2}|\bITR\s*:\s*ITR-\d|\bITR-\d\b|No\s+returns?\s+filed/i.test(raw)) break;
            await wait(450);
          }
          await wait(800);

          // Click "View More" / expand buttons if older AY cards are collapsed
          Array.from(document.querySelectorAll('button, a')).forEach((b) => {
            if (/^\s*(?:view\s*more|load\s*more|show\s*more)\s*$/i.test((b.textContent || '').trim()) && b.offsetParent !== null) {
              try { b.click(); } catch {}
            }
          });
          await wait(600);

          const rawText = document.body?.innerText || '';
          const rawCards = Array.from(
            document.querySelectorAll('.card, mat-card, .filed-return-card, tr, .accordion, .panel')
          );
          // Filter innermost containers so parent wrapper cards don't capture child AYs' buttons
          const cards = rawCards.filter((el) => {
            const hasChildWithItr = Array.from(
              el.querySelectorAll('.card, mat-card, .filed-return-card, tr, .accordion, .panel')
            ).some((ch) => ch !== el && /\bITR[-\s]?[1-7][A-Z]?\b/i.test(ch.innerText || ''));
            return !hasChildWithItr;
          });

          const normAyStr = (s, isFyLabel = false) => {
            const m = String(s || '').match(/\b(20\d{2})\s*[-–]\s*(?:20)?(\d{2})\b/);
            if (!m) return '';
            const sy = Number(m[1]) + (isFyLabel ? 1 : 0);
            return `${sy}-${String((sy + 1) % 100).padStart(2, '0')}`;
          };

          const rows = [];
          const seen = new Set();
          const dlTargetsByAy = {};
          const jsonTargetsByAy = {};
          const formTargetsByAy = {};

          cards.forEach((card, cIdx) => {
            const t = (card.innerText || '').replace(/\s+/g, ' ').trim();
            if (!t || t.length > 2500) return;

            const ayExplicit = t.match(/(?:Assessment\s*Year|A\.?\s*Y\.?)\s*[:\-]?\s*(20\d{2}\s*[-–]\s*(?:20)?\d{2})/i);
            const fyExplicit = !ayExplicit
              ? t.match(/(?:Financial\s*Year|F\.?\s*Y\.?)\s*[:\-]?\s*(20\d{2}\s*[-–]\s*(?:20)?\d{2})/i)
              : null;
            const bareAy = !ayExplicit && !fyExplicit ? t.match(/\b(20\d{2}-\d{2})\b/) : null;
            const ayNorm = ayExplicit
              ? normAyStr(ayExplicit[1], false)
              : fyExplicit
                ? normAyStr(fyExplicit[1], true)
                : bareAy
                  ? normAyStr(bareAy[1], false)
                  : '';

            const formM = t.match(/\b(ITR[-\s]?[1-7][A-Z]?)\b/i);
            if (!ayNorm || !formM) return;

            const btnMeta = (b) => `${b.textContent || ''} ${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''}`.replace(/\s+/g, ' ').trim();
            const jsonBtn = Array.from(card.querySelectorAll('button, a')).find((b) =>
              /\bdownload\s*json\b|^\s*json\s*$/i.test(btnMeta(b))
            );
            if (jsonBtn && !jsonTargetsByAy[ayNorm]) {
              const jMarker = `cly_it_ret_json_${cIdx}`;
              jsonBtn.setAttribute('data-clientify-json-id', jMarker);
              jsonTargetsByAy[ayNorm] = { ayNorm, selector: `[data-clientify-json-id="${jMarker}"]` };
            }

            const actionBtns = Array.from(card.querySelectorAll('button, a')).filter((b) => {
              const txt = btnMeta(b);
              if (/json|xml/i.test(txt)) return false;
              return /download|itr-?v|receipt|view\s*(?:receipt|form)/i.test(txt);
            });
            const formPdfBtn =
              actionBtns.find((b) => /download\s*form/i.test(btnMeta(b))) ||
              actionBtns.find((b) => /download\s*(?:receipt|ack(?:nowledgement)?)|itr-?v/i.test(btnMeta(b))) ||
              null;
            if (formPdfBtn && !formTargetsByAy[ayNorm]) {
              const fMarker = `cly_it_ret_form_${cIdx}`;
              formPdfBtn.setAttribute('data-clientify-form-id', fMarker);
              formTargetsByAy[ayNorm] = { ayNorm, selector: `[data-clientify-form-id="${fMarker}"]` };
            }

            // Strictly prefer "Download Receipt" / "ITR-V" PDF over general "Download Form"
            const receiptBtn =
              actionBtns.find((b) => /download\s*(?:receipt|ack(?:nowledgement)?)|itr-?v/i.test((b.textContent || '').trim())) ||
              actionBtns.find((b) => /download\s*form/i.test((b.textContent || '').trim())) ||
              actionBtns[0] ||
              null;

            if (receiptBtn && !dlTargetsByAy[ayNorm]) {
              const marker = `cly_it_ret_dl_${cIdx}`;
              receiptBtn.setAttribute('data-clientify-dl-id', marker);
              dlTargetsByAy[ayNorm] = { ayNorm, selector: `[data-clientify-dl-id="${marker}"]` };
            }

            const ackM = t.match(/\b(\d{12,18})\b/);
            const dtM = t.match(
              /(?:Filed\s*On|Date\s*of\s*Filing|Filing\s*Date|Submitted\s*On)\s*[:\-]?\s*([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}[\s\/\-][A-Za-z]{3,9}[\s\/\-]\d{4}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{4}-\d{2}-\d{2})/i
            );
            const key = `${ayNorm}::${formM[1].toUpperCase()}`;
            if (!seen.has(key)) {
              seen.add(key);
              rows.push({
                assessmentYear: ayNorm,
                itrForm: formM[1].toUpperCase().replace(/\s+/g, '').replace(/^ITR(\d)$/, 'ITR-$1'),
                acknowledgementNo: ackM?.[1] || '',
                filingDate: dtM?.[1] || '',
                portalStatus: /e-?verified|processed|refund/i.test(t) ? 'Filed & Verified' : 'Filed',
              });
            }
          });

          return {
            rows,
            rawText,
            dlTargets: wantedAY
              ? (dlTargetsByAy[wantedAY] ? [dlTargetsByAy[wantedAY]] : [])
              : Object.values(dlTargetsByAy).sort((a, b) => b.ayNorm.localeCompare(a.ayNorm)).slice(0, 6),
            jsonTargets: wantedAY
              ? (jsonTargetsByAy[wantedAY] ? [jsonTargetsByAy[wantedAY]] : Object.values(jsonTargetsByAy).sort((a, b) => b.ayNorm.localeCompare(a.ayNorm)).slice(0, 1))
              : Object.values(jsonTargetsByAy).sort((a, b) => b.ayNorm.localeCompare(a.ayNorm)).slice(0, 2),
            formTargets: wantedAY
              ? (formTargetsByAy[wantedAY] ? [formTargetsByAy[wantedAY]] : Object.values(formTargetsByAy).sort((a, b) => b.ayNorm.localeCompare(a.ayNorm)).slice(0, 1))
              : Object.values(formTargetsByAy).sort((a, b) => b.ayNorm.localeCompare(a.ayNorm)).slice(0, 1),
          };
        },
        [targetAY]
      ).catch(() => ({ rows: [], rawText: '', dlTargets: [], jsonTargets: [], formTargets: [] }));

      extracted.filedReturns = retScan?.rows || [];
      extracted.filedReturnsText = retScan?.rawText || '';

      // When Father Name, Legal Name, or Bank IFSC is still missing, read latest filed ITR JSON first, then Download Form PDF fallback
      if ((!extracted.fatherName || !extracted.legalName || !extracted.bankDetails?.ifsc) && Array.isArray(retScan?.jsonTargets) && retScan.jsonTargets.length > 0) {
        for (const jt of retScan.jsonTargets) {
          await progress(`Step 1D/4: Reading Father/PAN/Bank details from Filed ITR JSON (AY ${jt.ayNorm})...`);
          const jsonStr = await captureItJsonDownload(itTabId, jt.selector).catch(() => '');
          if (jsonStr && jsonStr.trim().startsWith('{')) {
            extracted.filedItrJsonText = jsonStr;
            break;
          }
        }
      }
      const jsonHasFather = /"(?:FatherName|fthrName|fatherName|FathersName|father_name)"\s*:\s*"[A-Za-z]/i.test(extracted.filedItrJsonText || '');
      if (!jsonHasFather && (!extracted.fatherName || !extracted.bankDetails?.ifsc) && Array.isArray(retScan?.formTargets) && retScan.formTargets.length > 0) {
        const ft = retScan.formTargets[0];
        await progress(`Step 1E/4: Reading Father/Bank details from Filed ITR Form PDF (AY ${ft.ayNorm})...`);
        const formDl = await clickAndCaptureGstDocument(itTabId, ft.selector).catch(() => null);
        if (formDl?.base64) {
          extracted.itrFormPdfBase64 = formDl.base64;
          extracted.itrFormPdfFileName = formDl.fileName || `ITR_Form_AY_${ft.ayNorm}.pdf`;
        }
      }

      if (stepsCfg.returns) {
        const dlTargets = Array.isArray(retScan?.dlTargets) ? retScan.dlTargets : [];
        if (targetAY && dlTargets.length === 0) {
          warnings.push(
            `Filed ITR Receipt PDF for requested AY ${targetAY} was not found on IT Portal — no wrong-AY PDF was attached.`
          );
        }
        for (const dlTarget of dlTargets) {
          await progress(`Step 2B/4: Downloading ITR Receipt PDF for AY ${dlTarget.ayNorm}...`);
          const dl = await clickAndCaptureGstDocument(itTabId, dlTarget.selector).catch(() => null);
          if (dl?.base64) {
            const fyPair = `${Number(dlTarget.ayNorm.slice(0, 4)) - 1}-${dlTarget.ayNorm.slice(2, 4)}`;
            const baseName = dl.fileName && !/^GST_/i.test(dl.fileName) ? dl.fileName : `ITR_AY_${dlTarget.ayNorm}_FY_${fyPair}.pdf`;
            const scopedName = baseName.includes(dlTarget.ayNorm)
              ? baseName
              : `ITR_${dlTarget.ayNorm}_${baseName}`;
            extracted.returnPdfsByAy[dlTarget.ayNorm] = {
              base64: dl.base64,
              fileName: scopedName,
              ay: dlTarget.ayNorm,
            };
            if (!extracted.returnPdfBase64) {
              extracted.returnPdfBase64 = dl.base64;
              extracted.returnPdfFileName = scopedName;
              extracted.returnPdfAy = dlTarget.ayNorm;
            }
          } else {
            warnings.push(`ITR Receipt click for AY ${dlTarget.ayNorm} did not return a direct PDF (AY status row synced cleanly).`);
          }
        }
        extracted.completedSteps.push('returns');
      }
    }

    // STEP 3: View Filed Forms (Tax Audit 3CA/3CD/3CB/10B & Audited Balance Sheet)
    if (stepsCfg.audit) {
      await progress('Step 3/4: Opening e-File -> Income Tax Forms -> View Filed Forms (3CA/3CB-3CD & Balance Sheet)...');
      await navigateItSpaView(
        itTabId,
        ['e-File', 'Income Tax Forms', 'View Filed Forms'],
        'https://eportal.incometax.gov.in/iec/foservices/#/dashboard/e-file/incometax/view-filed-forms',
        2500
      );

      const formScan = await execMain(
        itTabId,
        async (wantedFY) => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const t0 = Date.now();
          while (Date.now() - t0 < 10000) {
            const raw = document.body?.innerText || '';
            if (/3CA|3CB|3CD|10B|Form\s+Name|No\s+forms?\s+filed/i.test(raw)) break;
            await wait(450);
          }
          await wait(600);
          const rawText = document.body?.innerText || '';
          const cards = Array.from(document.querySelectorAll('.card, mat-card, tr, .panel'));
          const rows = [];
          let bestAuditBtn = null;
          let fallbackAuditBtn = null;

          cards.forEach((c) => {
            const t = (c.innerText || '').replace(/\s+/g, ' ').trim();
            if (!t || t.length > 2500) return;
            const formM = t.match(/\b(?:Form\s*)?(3CA[-\s/]*3CD|3CB[-\s/]*3CD|3CA|3CB|3CD|10B|10BB)\b/i);
            const ayM = t.match(/\b(20\d{2}[-–](?:20)?\d{2})\b/);
            if (!formM) return;
            const dlBtn = Array.from(c.querySelectorAll('button, a')).find((b) =>
              /download|view\s*(?:form|pdf|attachment)/i.test((b.textContent || '').trim())
            );
            if (dlBtn) {
              if (!fallbackAuditBtn) fallbackAuditBtn = dlBtn;
              if (wantedFY && t.includes(wantedFY)) bestAuditBtn = dlBtn;
            }
            const ackM = t.match(/\b(\d{12,18})\b/);
            rows.push({
              formType: `Form ${formM[1].toUpperCase().replace(/\s+/g, '')}`,
              assessmentYear: ayM?.[1] || '',
              acknowledgementNo: ackM?.[1] || '',
              status: 'Filed',
            });
          });

          const chosen = bestAuditBtn || fallbackAuditBtn;
          if (chosen) chosen.setAttribute('data-clientify-view-id', 'cly_it_audit_dl');
          return { rows, rawText, hasDlBtn: Boolean(chosen) };
        },
        [targetFY]
      ).catch(() => ({ rows: [], rawText: '', hasDlBtn: false }));

      extracted.filedForms = formScan?.rows || [];
      extracted.filedFormsText = formScan?.rawText || '';
      if (formScan?.hasDlBtn) {
        await progress('Step 3B/4: Downloading Filed Tax Audit Form / Balance Sheet PDF...');
        const dl = await clickAndCaptureGstDocument(itTabId, '[data-clientify-view-id="cly_it_audit_dl"]').catch(() => null);
        if (dl?.base64) {
          extracted.auditPdfBase64 = dl.base64;
          extracted.auditPdfFileName = dl.fileName || `TaxAudit_${targetFY || 'Latest'}.pdf`;
        }
      }
      extracted.completedSteps.push('audit');
    }

    // STEP 4: Clean Logout from Income Tax Portal before closing tab
    let loggedOut = false;
    if (stepsCfg.logout && fallbackInput?.autoLogoutAfterSync !== false) {
      loggedOut = await logoutItPortalProperly(itTabId, progress, warnings, fallbackInput);
    }

    const finalItExtracted = fallbackInput?._committedNewPassword
      ? { ...extracted, updatedPassword: fallbackInput._committedNewPassword }
      : extracted;

    await chrome.storage.local.set({
      lastItExtraction: { extracted: finalItExtracted, fallbackInput, savedAt: Date.now() },
    });
    await savePopupStatus(
      'completed',
      loggedOut
        ? `IT Sync complete (${extracted.filedReturns.length} AY return(s), ${extracted.filedForms.length} form(s)) & logged out cleanly!`
        : `IT Sync complete (${extracted.filedReturns.length} AY return(s), ${extracted.filedForms.length} form(s)).`
    );
    await emitIt('CLIENTIFY_EXTENSION_IT_RESULT', { extracted: finalItExtracted, fallbackInput });

    if (originClientifyTabId) {
      await chrome.tabs.update(originClientifyTabId, { active: true }).catch(() => {});
    }
    await closePortalTabAfterTask(itTabId, fallbackInput, loggedOut);
  } catch (err) {
    const msg = err?.message || 'Income Tax Portal Extension Sync failed.';
    await savePopupStatus('error', msg);
    await notifyClientify(originClientifyTabId, {
      type: 'CLIENTIFY_EXTENSION_IT_ERROR',
      error: msg,
    });
  } finally {
    activeSyncInProgress = false;
  }
}

async function logoutItPortalProperly(itTabId, progress, warnings, fallbackInput = {}) {
  if (fallbackInput?.autoLogoutAfterSync === false || fallbackInput?.steps?.logout === false) {
    return false;
  }
  try {
    await progress('Step 4/4: Logging out of Income Tax e-Portal cleanly...');
    const clickedLogout = await execMain(itTabId, async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      window.onbeforeunload = null;

      // Close any blocking backdrop/dialog before touching header menu
      document
        .querySelectorAll('.mat-dialog-container button[aria-label*="close" i], .modal.show button.close, .modal [data-dismiss="modal"]')
        .forEach((b) => {
          try { b.click(); } catch {}
        });
      await wait(250);

      const isLogoutCandidate = (el) => {
        if (!el || el.offsetParent === null) return false;
        const t = `${el.innerText || el.textContent || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`
          .replace(/\s+/g, ' ')
          .trim();
        return /\b(?:log\s*out|logout|sign\s*out)\b/i.test(t) && t.length <= 45;
      };

      const findVisibleLogoutBtn = () =>
        Array.from(
          document.querySelectorAll(
            '.cdk-overlay-container a, .cdk-overlay-container button, .cdk-overlay-container span, .cdk-overlay-container li, .cdk-overlay-container div[role="menuitem"], .mat-menu-panel button, .mat-menu-panel a, header a, header button, nav a, nav button, a.dropdown-item, button.dropdown-item, [role="menuitem"]'
          )
        ).find(isLogoutCandidate);

      let logoutBtn = findVisibleLogoutBtn();
      if (!logoutBtn) {
        const headerTriggers = Array.from(
          document.querySelectorAll(
            'header button, header a, header div[role="button"], .header button, .header a, .header div[role="button"], nav [aria-haspopup="menu"], .user-menu, .profile-menu, .user-name, [aria-haspopup="menu"], .mat-menu-trigger, button.dropdown-toggle'
          )
        ).filter((el) => el.offsetParent !== null);

        const profileTrigger =
          headerTriggers.find((el) =>
            /welcome|profile|avatar|account|\b[A-Z]{5}\d{4}[A-Z]\b/i.test(
              `${el.textContent || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`
            )
          ) ||
          headerTriggers.find((el) => {
            try { return el.getBoundingClientRect().left > window.innerWidth * 0.45; } catch { return false; }
          }) ||
          headerTriggers.find((el) => el.querySelector('mat-icon, .fa-user, .user-icon, .avatar')) ||
          headerTriggers[headerTriggers.length - 1] ||
          null;

        if (profileTrigger) {
          try { profileTrigger.click(); } catch {}
          await wait(700);
          logoutBtn = findVisibleLogoutBtn();
        }
      }

      if (logoutBtn) {
        try { logoutBtn.click(); } catch {}
        await wait(650);
        // Handle confirmation modal if e-Portal shows "Are you sure you want to logout?"
        const confirmBtn = Array.from(
          document.querySelectorAll('.mat-dialog-container button, .cdk-overlay-container button, .modal.show button')
        ).find((b) => {
          if (!b || b.offsetParent === null) return false;
          const bt = (b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim();
          return /^(?:yes|confirm|ok|proceed|log\s*out|logout)$/i.test(bt);
        });
        if (confirmBtn) {
          try { confirmBtn.click(); } catch {}
        }
        return true;
      }
      return false;
    }).catch(() => false);

    if (clickedLogout) {
      const waitStart = Date.now();
      while (Date.now() - waitStart < 6000) {
        await sleep(500);
        const curTab = await chrome.tabs.get(itTabId).catch(() => null);
        if (!curTab?.id) break;
        if (/#\/(?:login|logout)/i.test(curTab.url || '')) break;
      }
      await sleep(700);
    }

    await clearStaleItCookies();
    if (!clickedLogout) {
      warnings.push('Header Logout button not detected on e-Portal; cleared IT Portal session cookies cleanly before closing tab.');
    }
    return true;
  } catch {
    await clearStaleItCookies().catch(() => {});
    warnings.push('Auto-logout of Income Tax Portal encountered a timeout; cleared IT cookies & closed tab.');
    return true;
  }
}

async function findLoggedInItTab() {
  const tabs = await chrome.tabs.query({});
  return tabs.find(
    (t) =>
      t.id &&
      t.url &&
      /^https:\/\/[a-z0-9.-]*incometax\.gov\.in\/iec\/foservices\//i.test(t.url) &&
      !/#\/login/i.test(t.url)
  );
}

async function findLoggedInGstTab() {
  const tabs = await chrome.tabs.query({});
  const authTab = tabs.find(
    (t) =>
      t.id &&
      t.url &&
      /^https:\/\/[a-z0-9.-]*gst\.gov\.in\/(?:services|services2|litserv|returns|registration)\/auth\//i.test(t.url) &&
      !/\/login|\/otpforauth|\/error/i.test(t.url)
  );
  if (authTab) return authTab;
  return tabs.find(
    (t) => t.id && t.url && /^https:\/\/[a-z0-9.-]*gst\.gov\.in\//i.test(t.url) && !/\/login|\/error/i.test(t.url)
  );
}

chrome.tabs.onRemoved.addListener((removedTabId) => {
  unmarkExtensionOpenedTab(removedTabId).catch(() => {});
  activeGstSearchFillTabIds.delete(removedTabId);
  loadPendingGstSearch()
    .then((pending) => {
      if (pending?.tabId === removedTabId) return clearPendingGstSearch();
    })
    .catch(() => {});
  if (activeSyncTabId && activeSyncTabId === removedTabId) {
    activeSyncInProgress = false;
    activeSyncStartedAt = 0;
    activeSyncTabId = null;
  }
  loadWatchedSession()
    .then((session) => {
      if (session?.tabId === removedTabId) {
        return saveWatchedSession({ tabId: null });
      }
    })
    .catch(() => {});
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' || changeInfo.url) {
    const pendingSearch = await loadPendingGstSearch();
    const curUrl = changeInfo.url || tab.url || '';
    if (
      pendingSearch?.tabId === tabId &&
      pendingSearch.value &&
      !pendingSearch.filled &&
      /gst\.gov\.in\/services\/searcht[pr]/i.test(curUrl) &&
      !activeGstSearchFillTabIds.has(tabId)
    ) {
      activeGstSearchFillTabIds.add(tabId);
      try {
        const filledOk = await fillGstSearchTaxpayerCleanly(tabId, pendingSearch.value, pendingSearch.mode || 'gstin');
        if (filledOk) {
          await clearPendingGstSearch();
        }
      } finally {
        activeGstSearchFillTabIds.delete(tabId);
      }
    }
  }

  const session = await loadWatchedSession();
  if (!session.tabId || tabId !== session.tabId || session.abortedForInvalidCreds) return;
  if (changeInfo.status !== 'complete' && !changeInfo.url) return;
  const url = changeInfo.url || tab.url || '';
  const CHANGE_PWD_URL_RE = /changepassword|forcechangepassword|update-?password|reset-?password|password-?expire/i;

  if (CHANGE_PWD_URL_RE.test(url)) {
    const updSession = await saveWatchedSession({ passwordExpiredActive: true });
    await installPortalLoginWatcher(tabId, updSession.portal, {
      oldPassword: updSession.committedNewPassword || updSession.fallbackInput?.password || '',
      passVersion: updSession.passVersion,
      aborted: updSession.abortedForInvalidCreds,
    });
    await savePopupStatus(
      'awaiting_login',
      'Password Expired screen detected! Update your New Password on portal — Clientify will auto-save it & continue.'
    );
    return;
  }

  if (session.syncMode === 'it' || session.syncMode === 'it_login_only') {
    if (!/^https:\/\/[a-z0-9.-]*incometax\.gov\.in\//i.test(url)) return;
    if (/#\/login/i.test(url) || !/#\/dashboard/i.test(url)) {
      let curSession = session;
      if (curSession.passwordExpiredActive && curSession.candidateNewPassword && /#\/login/i.test(url)) {
        await sleep(600);
        const committed = await commitCapturedPasswordIfReady(curSession, 'relogin_redirect');
        if (committed) curSession = committed;
      }

      const activePass = curSession.committedNewPassword || curSession.fallbackInput?.password || '';
      await installPortalLoginWatcher(tabId, 'it', {
        oldPassword: activePass,
        passVersion: curSession.passVersion,
        aborted: curSession.abortedForInvalidCreds,
      });

      const fillKey = `${tabId}:${curSession.passVersion}`;
      if (
        !curSession.abortedForInvalidCreds &&
        /#\/login/i.test(url) &&
        !activeItFillTabKeys.has(fillKey) &&
        (curSession.autoFilledForPassVersion !== fillKey || changeInfo.status === 'complete')
      ) {
        const needsFill = curSession.autoFilledForPassVersion !== fillKey;
        if (needsFill) {
          activeItFillTabKeys.add(fillKey);
          try {
            await saveWatchedSession({ autoFilledForPassVersion: fillKey });
            await fillItLoginCredentialsCleanly(
              tabId,
              curSession.fallbackInput?.pan || curSession.fallbackInput?.username || '',
              activePass,
              curSession.passVersion
            ).catch(() => {});
          } finally {
            activeItFillTabKeys.delete(fillKey);
          }
        }
      }
      return;
    }

    if (watchedLoginCheckInProgress) return;
    watchedLoginCheckInProgress = true;
    try {
      const start = Date.now();
      let settled = false;
      while (Date.now() - start < 15000) {
        await sleep(900);
        const probe = await execMain(tabId, () => {
          const href = window.location.href;
          const body = document.body?.innerText || '';
          const hasLogin = Boolean(document.querySelector('#panAdhaarUserId, #loginPasswordField'));
          const hasChangePwd =
            /changepassword|forcechangepassword|update-?password|reset-?password/i.test(href) ||
            document.querySelectorAll('input[type="password"]').length >= 2;
          return {
            href,
            hasLogin,
            hasChangePwd,
            ready:
              /#\/dashboard/i.test(href) &&
              !hasChangePwd &&
              (/e-File|My\s*Profile|Welcome/i.test(body) || /\b[A-Z]{5}\d{4}[A-Z]\b/.test(body)),
          };
        }).catch(() => null);
        if (!probe) break;
        if (probe.hasChangePwd) {
          const sNow = await saveWatchedSession({ passwordExpiredActive: true });
          await installPortalLoginWatcher(tabId, 'it', {
            oldPassword: sNow.committedNewPassword || sNow.fallbackInput?.password || '',
            passVersion: sNow.passVersion,
            aborted: sNow.abortedForInvalidCreds,
          });
          return;
        }
        if (!probe.hasLogin && probe.ready) {
          settled = true;
          break;
        }
      }
      if (settled) {
        let curSession = await loadWatchedSession();
        if (curSession.abortedForInvalidCreds) return;
        if (curSession.candidateNewPassword) {
          const committed = await commitCapturedPasswordIfReady(curSession, 'dashboard_reached');
          if (committed) curSession = committed;
        }
        const originTabId = curSession.originClientifyTabId;
        const fbInput = curSession.fallbackInput || {};
        const mode = curSession.syncMode;
        await saveWatchedSession({ tabId: null });

        if (mode === 'it_login_only') {
          await notifyClientify(originTabId, {
            type: 'CLIENTIFY_EXTENSION_LOGIN_READY',
            stageMessage: 'Income Tax e-Portal Auto-Login complete! You can continue working on IT Portal.',
          });
          await savePopupStatus('completed', 'Income Tax Portal logged in! Ready for your manual work.');
          return;
        }

        await notifyClientify(originTabId, {
          type: 'CLIENTIFY_EXTENSION_IT_PROGRESS',
          stageMessage: 'IT e-Portal Login detected! Waiting 5.5s for Dashboard & session initialization...',
        });
        await sleep(5500);
        await runItPortalStepExtraction(tabId, originTabId, fbInput);
      }
    } finally {
      watchedLoginCheckInProgress = false;
    }
    return;
  }

  if (/\/services\/login/i.test(url) && changeInfo.status === 'complete') {
    let curSession = await loadWatchedSession();
    if (curSession.abortedForInvalidCreds) return;
    if (curSession.passwordExpiredActive && curSession.candidateNewPassword) {
      await sleep(600);
      const committed = await commitCapturedPasswordIfReady(curSession, 'relogin_redirect');
      if (committed) curSession = committed;
    }
    const activePass = curSession.committedNewPassword || curSession.fallbackInput?.password || '';
    const fillKey = `${tabId}:${curSession.passVersion}`;
    if (curSession.autoFilledForPassVersion === fillKey) return;
    await saveWatchedSession({ autoFilledForPassVersion: fillKey });
    await installPortalLoginWatcher(tabId, 'gst', {
      oldPassword: activePass,
      passVersion: curSession.passVersion,
      aborted: curSession.abortedForInvalidCreds,
    });
    await fillLoginCredentialsCleanly(
      tabId,
      curSession.fallbackInput?.username || '',
      activePass
    ).catch(() => {});
    return;
  }

  if (/\/login|\/otpforauth/i.test(url)) {
    const curSession = await loadWatchedSession();
    if (!curSession.abortedForInvalidCreds) {
      await installPortalLoginWatcher(tabId, 'gst', {
        oldPassword: curSession.committedNewPassword || curSession.fallbackInput?.password || '',
        passVersion: curSession.passVersion,
        aborted: curSession.abortedForInvalidCreds,
      });
    }
    return;
  }

  const isAuthPath =
    /^https:\/\/[a-z0-9.-]*gst\.gov\.in\/(?:services|services2|litserv|returns|registration)\/auth\//i.test(url) &&
    !/\/login|\/otpforauth|\/logout|\/error|changepassword|forcechangepassword|update-?password|reset-?password/i.test(url);

  if (!isAuthPath || watchedLoginCheckInProgress) return;
  watchedLoginCheckInProgress = true;

  try {
    const start = Date.now();
    let settled = false;
    while (Date.now() - start < 16000) {
      await sleep(900);
      const probe = await execMain(tabId, () => {
        const href = window.location.href;
        const txt = document.body?.innerText || '';
        const gstinVisible = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/.test(txt);
        const visiblePwdCount = Array.from(document.querySelectorAll('input[type="password"]')).filter(
          (el) => el.offsetParent !== null
        ).length;
        const hasChangePwd =
          /changepassword|forcechangepassword|update-?password|reset-?password/i.test(href) || visiblePwdCount >= 2;
        return {
          href,
          denied: /Access\s*Denied|Request\s*Rejected/i.test(txt),
          hasLogin: Boolean(document.querySelector('#username, #user_pass')),
          hasChangePwd,
          visiblePwdCount,
          ready: gstinVisible || /Annual\s*Aggregate\s*Turnover|Return\s*Calendar|Quick\s*Links|View\s*Profile/i.test(txt),
        };
      }).catch(() => null);

      if (!probe) break;
      if (probe.hasChangePwd) {
        const sNow = await saveWatchedSession({ passwordExpiredActive: true });
        await installPortalLoginWatcher(tabId, 'gst', {
          oldPassword: sNow.committedNewPassword || sNow.fallbackInput?.password || '',
          passVersion: sNow.passVersion,
          aborted: sNow.abortedForInvalidCreds,
        });
        return;
      }
      if (probe.denied) {
        const curSession = await loadWatchedSession();
        const mode = curSession.syncMode;
        const originTabId = curSession.originClientifyTabId;
        await saveWatchedSession({ tabId: null });
        await notifyClientify(originTabId, {
          type: resolveErrorEventForMode(mode),
          fallbackInput: curSession.fallbackInput || {},
          error:
            'GST Portal showed Access Denied. Open GST Portal manually in Edge (or Reset Cookies), log in to Dashboard, and click "Already Logged In? Sync Open GST Tab".',
        });
        return;
      }
      if (!probe.hasLogin && !probe.hasChangePwd && probe.visiblePwdCount === 0 && probe.ready && /\/auth\//i.test(probe.href)) {
        settled = true;
        break;
      }
    }

    if (settled) {
      let curSession = await loadWatchedSession();
      if (curSession.abortedForInvalidCreds) return;
      if (curSession.candidateNewPassword) {
        const committed = await commitCapturedPasswordIfReady(curSession, 'dashboard_reached');
        if (committed) curSession = committed;
      }
      const mode = curSession.syncMode;
      const originTabId = curSession.originClientifyTabId;
      const fbInput = curSession.fallbackInput || {};
      await saveWatchedSession({ tabId: null });

      if (mode === 'login_only') {
        await notifyClientify(originTabId, {
          type: 'CLIENTIFY_EXTENSION_LOGIN_READY',
          stageMessage: 'GST Portal Auto-Login complete! You can continue working on GST Portal.',
        });
        await savePopupStatus('completed', 'GST Portal logged in! Ready for your manual work.');
        return;
      }

      await notifyClientify(originTabId, {
        type:
          mode === 'notices'
            ? 'CLIENTIFY_EXTENSION_NOTICE_PROGRESS'
            : mode === 'turnover'
              ? 'CLIENTIFY_EXTENSION_TURNOVER_PROGRESS'
              : 'CLIENTIFY_EXTENSION_PROGRESS',
        fallbackInput: fbInput,
        stageMessage: 'Login successful! Waiting 5 seconds for GST Dashboard session to stabilize...',
      });
      await savePopupStatus('running', 'Login successful! Waiting 5s on Dashboard before fetching data...');
      await sleep(5000);
      if (mode === 'notices') {
        await runNoticeOrderExtraction(tabId, originTabId, fbInput);
      } else if (mode === 'turnover') {
        await runGstTurnoverExtraction(tabId, originTabId, fbInput);
      } else {
        await runFullGstExtraction(tabId, originTabId, fbInput);
      }
    }
  } finally {
    watchedLoginCheckInProgress = false;
  }
});

async function createActivePortalTabSafely(url) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.create({ url, active: true }, (newTab) => {
        const err = chrome.runtime.lastError;
        if (!err && newTab?.id) {
          resolve({ tab: newTab, error: null });
          return;
        }
        // Fallback if no focused normal window exists when invoked
        try {
          chrome.windows.create({ url, focused: true }, (newWin) => {
            const wErr = chrome.runtime.lastError;
            const firstTab = Array.isArray(newWin?.tabs) ? newWin.tabs[0] : null;
            if (!wErr && firstTab?.id) {
              resolve({ tab: firstTab, error: null });
            } else {
              resolve({
                tab: null,
                error: err?.message || wErr?.message || 'Unable to open browser tab for portal.',
              });
            }
          });
        } catch (wEx) {
          resolve({ tab: null, error: err?.message || wEx?.message || 'Unable to open browser tab.' });
        }
      });
    } catch (ex) {
      resolve({ tab: null, error: ex?.message || 'chrome.tabs.create failed.' });
    }
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.action === 'PORTAL_LOGIN_ERROR') {
    loadWatchedSession().then((session) => {
      const targetTabId = sender?.tab?.id || session.tabId;
      handlePortalInvalidCredentials(targetTabId, session, message.errorText || 'Invalid Credentials').catch(() => {});
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.action === 'PORTAL_PASSWORD_EXPIRED_SEEN') {
    loadWatchedSession().then(async (session) => {
      const portalLabel = message.portal === 'it' ? 'Income Tax Portal' : 'GST Portal';
      const upd = await saveWatchedSession({ passwordExpiredActive: true });
      const progressMsg = `Password Expired on ${portalLabel}! Set your New Password on portal tab — Clientify will auto-save it & continue sync.`;
      await savePopupStatus('awaiting_login', progressMsg);
      await notifyClientify(upd.originClientifyTabId, {
        type: resolveProgressEventForMode(upd.syncMode),
        stageMessage: progressMsg,
      });
      if (sender?.tab?.id) {
        await chrome.tabs.update(sender.tab.id, { active: true }).catch(() => {});
      }
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.action === 'PORTAL_NEW_PASSWORD_CANDIDATE') {
    const candidate = String(message.newPassword || '').trim();
    if (candidate) {
      saveWatchedSession({ candidateNewPassword: candidate, passwordExpiredActive: true }).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.action === 'PORTAL_PASSWORD_CHANGE_SUCCESS') {
    loadWatchedSession().then((session) => {
      if (session.candidateNewPassword) {
        commitCapturedPasswordIfReady(session, 'success_banner').catch(() => {});
      }
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.action === 'OPEN_GST_SEARCH') {
    const payload = message.payload || {};
    const searchMode = payload.mode === 'arn' ? 'arn' : 'gstin';
    const rawTarget = searchMode === 'arn' ? payload.arn || payload.gstin || '' : payload.gstin || '';
    const cleanVal = String(rawTarget || '').trim().toUpperCase();
    (async () => {
      await savePendingGstSearch({
        tabId: null,
        value: cleanVal,
        mode: searchMode,
        filled: false,
      });
      const { tab: newTab, error: tabErr } = await createActivePortalTabSafely(GST_SEARCH_TP_URL);
      if (newTab?.id) {
        await savePendingGstSearch({
          tabId: newTab.id,
          value: cleanVal,
          mode: searchMode,
          filled: false,
        });
        if (cleanVal) {
          await savePopupStatus('running', `Opening GST Search & typing ${cleanVal}...`);
        }
        sendResponse({ ok: true, tabId: newTab.id });

        // Safety fill in case searchtp reached status=complete before pendingGstSearch.tabId was committed
        await sleep(1700);
        const curTab = await chrome.tabs.get(newTab.id).catch(() => null);
        const latest = await loadPendingGstSearch();
        if (
          curTab?.id &&
          curTab.status === 'complete' &&
          /\/services\/searcht[pr]/i.test(curTab.url || '') &&
          latest?.tabId === newTab.id &&
          !latest.filled &&
          !activeGstSearchFillTabIds.has(newTab.id)
        ) {
          activeGstSearchFillTabIds.add(newTab.id);
          try {
            const ok = await fillGstSearchTaxpayerCleanly(newTab.id, latest.value, latest.mode || 'gstin');
            if (ok) await clearPendingGstSearch();
          } finally {
            activeGstSearchFillTabIds.delete(newTab.id);
          }
        }
      } else {
        await clearPendingGstSearch();
        sendResponse({ ok: false, error: tabErr || 'Could not open GST Taxpayer Search tab.' });
      }
    })();
    return true;
  }

  if (message.action === 'OPEN_IT_LOGIN') {
    const syncMode = message.payload?.loginOnly ? 'it_login_only' : 'it';
    const originTabId = sender?.tab?.id || watchedOriginClientifyTabId;
    const payload = message.payload || {};
    watchedLoginCheckInProgress = false;
    savePopupStatus(
      'awaiting_login',
      syncMode === 'it_login_only'
        ? 'Opening Income Tax e-Portal Auto-Login... PAN & Password filling slowly; enter OTP & work freely!'
        : 'Opening Income Tax e-Portal... Verify PAN/Password & OTP, then Clientify syncs step by step.'
    );
    (async () => {
      if (payload?.clearCookies === true) {
        await clearStaleItCookies();
      }
      // Pre-seed session BEFORE creating tab so fast/cached loads never race watchedSession
      await saveWatchedSession({
        tabId: null,
        originClientifyTabId: originTabId,
        syncMode,
        portal: 'it',
        fallbackInput: payload,
        passVersion: 0,
        autoFilledForPassVersion: '',
        passwordExpiredActive: false,
        candidateNewPassword: '',
        committedNewPassword: '',
        abortedForInvalidCreds: false,
      });
      const { tab: newTab, error: tabErr } = await createActivePortalTabSafely(IT_LOGIN_URL);
      if (newTab?.id) {
        await saveWatchedSession({ tabId: newTab.id });
        markExtensionOpenedTab(newTab.id).catch(() => {});
        sendResponse({ ok: true, tabId: newTab.id });

        // Safety fill if /#/login settled before watchedSession.tabId was committed
        await sleep(1800);
        const curTab = await chrome.tabs.get(newTab.id).catch(() => null);
        const latest = await loadWatchedSession();
        const fillKey = `${newTab.id}:${latest.passVersion}`;
        if (
          curTab?.id &&
          curTab.status === 'complete' &&
          /#\/login/i.test(curTab.url || '') &&
          latest.tabId === newTab.id &&
          !latest.abortedForInvalidCreds &&
          latest.autoFilledForPassVersion !== fillKey &&
          !activeItFillTabKeys.has(fillKey)
        ) {
          activeItFillTabKeys.add(fillKey);
          try {
            await saveWatchedSession({ autoFilledForPassVersion: fillKey });
            await installPortalLoginWatcher(newTab.id, 'it', {
              oldPassword: latest.committedNewPassword || latest.fallbackInput?.password || '',
              passVersion: latest.passVersion,
              aborted: latest.abortedForInvalidCreds,
            });
            await fillItLoginCredentialsCleanly(
              newTab.id,
              latest.fallbackInput?.pan || latest.fallbackInput?.username || '',
              latest.committedNewPassword || latest.fallbackInput?.password || '',
              latest.passVersion
            ).catch(() => {});
          } finally {
            activeItFillTabKeys.delete(fillKey);
          }
        }
      } else {
        const errMsg = tabErr || 'Could not open Income Tax e-Portal tab.';
        await notifyClientify(originTabId, {
          type: resolveErrorEventForMode(syncMode),
          error: errMsg,
        });
        sendResponse({ ok: false, error: errMsg });
      }
    })();
    return true;
  }

  if (message.action === 'START_IT_TAB_SYNC') {
    const clientifyTabId = sender?.tab?.id || message.clientifyTabId || watchedOriginClientifyTabId;
    const fallbackInput = message.payload || watchedFallbackInput || {};
    findLoggedInItTab().then(async (itTab) => {
      if (!itTab?.id) {
        const msg = 'No logged-in Income Tax e-Portal tab found. Log into eportal.incometax.gov.in first!';
        await savePopupStatus('error', msg);
        await notifyClientify(clientifyTabId, { type: 'CLIENTIFY_EXTENSION_IT_ERROR', error: msg });
        sendResponse({ ok: false, error: msg });
        return;
      }
      sendResponse({ ok: true });
      await runItPortalStepExtraction(itTab.id, clientifyTabId, fallbackInput);
    });
    return true;
  }

  if (message.action === 'GET_LAST_IT_EXTRACTION') {
    chrome.storage.local.get(['lastItExtraction'], (res) => {
      sendResponse(res?.lastItExtraction || {});
    });
    return true;
  }

  if (message.action === 'OPEN_GST_LOGIN' || message.action === 'OPEN_GST_NOTICE_LOGIN' || message.action === 'OPEN_GST_TURNOVER_LOGIN') {
    const syncMode =
      message.action === 'OPEN_GST_NOTICE_LOGIN'
        ? 'notices'
        : message.action === 'OPEN_GST_TURNOVER_LOGIN'
          ? 'turnover'
          : message.payload?.loginOnly
            ? 'login_only'
            : 'profile';
    const originTabId = sender?.tab?.id || watchedOriginClientifyTabId;
    const payload = message.payload || {};
    watchedLoginCheckInProgress = false;
    savePopupStatus(
      'awaiting_login',
      syncMode === 'notices'
        ? 'Opening GST Login for Notice & Order Sync... Enter CAPTCHA & Login, then Clientify fetches new notices/orders.'
        : syncMode === 'turnover'
          ? `Opening GST Login to fetch FY ${payload?.targetFy || ''} Turnover... Enter CAPTCHA & Login.`
          : syncMode === 'login_only'
            ? 'Opening GST Portal Auto-Login... ID & Password filled; enter CAPTCHA & work freely!'
            : 'Opening GST Login tab... Enter CAPTCHA & Login, then Clientify waits 5s & syncs.'
    );
    (async () => {
      if (payload?.clearCookies === true) {
        await clearStaleGstCookies();
      }
      // Pre-seed session state BEFORE creating the tab so fast/cached page loads never hit a null session
      await saveWatchedSession({
        tabId: null,
        originClientifyTabId: originTabId,
        syncMode,
        portal: 'gst',
        fallbackInput: payload,
        passVersion: 0,
        autoFilledForPassVersion: '',
        passwordExpiredActive: false,
        candidateNewPassword: '',
        committedNewPassword: '',
        abortedForInvalidCreds: false,
      });
      const { tab: newTab, error: tabErr } = await createActivePortalTabSafely(GST_LOGIN_URL);
      if (newTab?.id) {
        await saveWatchedSession({ tabId: newTab.id });
        markExtensionOpenedTab(newTab.id).catch(() => {});
        if (syncMode === 'notices') {
          notifyClientify(originTabId, {
            type: 'CLIENTIFY_EXTENSION_NOTICE_TAB_OPENED',
            tabId: newTab.id,
          }).catch(() => {});
        }
        sendResponse({ ok: true, tabId: newTab.id });

        // Safety fill if /services/login reached status=complete before watchedSession.tabId was committed
        await sleep(1100);
        const curTab = await chrome.tabs.get(newTab.id).catch(() => null);
        const latest = await loadWatchedSession();
        const fillKey = `${newTab.id}:${latest.passVersion}`;
        if (
          curTab?.id &&
          curTab.status === 'complete' &&
          /\/services\/login/i.test(curTab.url || '') &&
          latest.tabId === newTab.id &&
          !latest.abortedForInvalidCreds &&
          latest.autoFilledForPassVersion !== fillKey
        ) {
          const activePass = latest.committedNewPassword || payload?.password || '';
          await saveWatchedSession({ autoFilledForPassVersion: fillKey });
          await installPortalLoginWatcher(newTab.id, 'gst', {
            oldPassword: activePass,
            passVersion: latest.passVersion,
            aborted: latest.abortedForInvalidCreds,
          });
          await fillLoginCredentialsCleanly(
            newTab.id,
            payload?.username || '',
            activePass
          ).catch(() => {});
        }
      } else {
        const errMsg = tabErr || 'Could not open GST Portal login tab.';
        await notifyClientify(originTabId, {
          type: resolveErrorEventForMode(syncMode),
          fallbackInput: payload,
          error: errMsg,
        });
        sendResponse({ ok: false, error: errMsg });
      }
    })();
    return true;
  }

  if (message.action === 'START_GST_TAB_SYNC' || message.action === 'START_GST_NOTICE_TAB_SYNC' || message.action === 'START_GST_TURNOVER_TAB_SYNC') {
    const mode =
      message.action === 'START_GST_NOTICE_TAB_SYNC'
        ? 'notices'
        : message.action === 'START_GST_TURNOVER_TAB_SYNC'
          ? 'turnover'
          : 'profile';
    const clientifyTabId = sender?.tab?.id || message.clientifyTabId || watchedOriginClientifyTabId;
    const fallbackInput = message.payload || watchedFallbackInput || {};
    const errEvent = resolveErrorEventForMode(mode);
    findLoggedInGstTab().then(async (gstTab) => {
      if (!gstTab?.id) {
        const msg = 'No logged-in GST Portal tab found. Log into GST Portal Dashboard first, then click Sync!';
        await savePopupStatus('error', msg);
        await notifyClientify(clientifyTabId, { type: errEvent, fallbackInput, error: msg });
        sendResponse({ ok: false, error: msg });
        return;
      }
      sendResponse({ ok: true });
      if (mode === 'notices') {
        await runNoticeOrderExtraction(gstTab.id, clientifyTabId, fallbackInput);
      } else if (mode === 'turnover') {
        await runGstTurnoverExtraction(gstTab.id, clientifyTabId, fallbackInput);
      } else {
        await runFullGstExtraction(gstTab.id, clientifyTabId, fallbackInput);
      }
    });
    return true;
  }

  if (message.action === 'GET_LAST_EXTRACTION') {
    chrome.storage.local.get(['lastGstExtraction'], (res) => {
      sendResponse(res?.lastGstExtraction || {});
    });
    return true;
  }

  if (message.action === 'GET_LAST_NOTICE_EXTRACTION') {
    chrome.storage.local.get(['lastNoticeExtraction'], (res) => {
      sendResponse(res?.lastNoticeExtraction || {});
    });
    return true;
  }

  if (message.action === 'GET_POPUP_STATE') {
    injectIntoOpenClientifyTabs().catch(() => {});
    chrome.storage.local.get(['extSyncState', 'lastGstExtraction', 'lastNoticeExtraction'], (res) => {
      sendResponse(res || {});
    });
    return true;
  }

  return false;
});

async function injectIntoOpenClientifyTabs() {
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    if (!t.id || !t.url) continue;
    if (!/^https?:\/\//i.test(t.url) || t.url.includes('gst.gov.in') || t.url.includes('incometax.gov.in')) continue;
    if (/clientify|localhost|127\.0\.0\.1|netlify\.app|vercel\.app|onrender\.com|192\.168\.|10\.0\./i.test(`${t.title || ''} ${t.url}`)) {
      await chrome.scripting
        .executeScript({
          target: { tabId: t.id },
          files: ['content_clientify.js'],
        })
        .catch(() => {});
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  injectIntoOpenClientifyTabs().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  injectIntoOpenClientifyTabs().catch(() => {});
});

async function runGstTurnoverExtraction(gstTabId, originClientifyTabId, fallbackInput = {}) {
  if (activeSyncInProgress) return;
  activeSyncInProgress = true;
  const targetFy = String(fallbackInput?.targetFy || '').trim();
  const normFy = (raw) => {
    const m = String(raw || '').trim().match(/^(20\d{2})\s*[-–/]\s*(20\d{2}|\d{2})$/);
    if (!m) return '';
    return `${m[1]}-${m[2].slice(-2)}`;
  };
  const reqFyNorm = normFy(targetFy);
  const progress = async (stageMessage) => {
    await savePopupStatus('running', stageMessage);
    await notifyClientify(originClientifyTabId, {
      type: 'CLIENTIFY_EXTENSION_TURNOVER_PROGRESS',
      fallbackInput,
      stageMessage,
    });
  };
  try {
    await progress(`Fetching ${reqFyNorm ? `FY ${reqFyNorm}` : 'Eligible FY'} Turnover from GST Dashboard...`);
    if (/^https:\/\/(?:return|reg)\.gst\.gov\.in|\/litserv\//i.test(String((await chrome.tabs.get(gstTabId).catch(() => null))?.url || ''))) {
      await clickDashboardLinkStepByStep(gstTabId, 20000);
      await sleep(1200);
    }

    const dashExtract = await execMain(
      gstTabId,
      async (requestedFy) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const normFyLocal = (raw) => {
          const m = String(raw || '').trim().match(/^(20\d{2})\s*[-–/]\s*(20\d{2}|\d{2})$/);
          return m ? `${m[1]}-${m[2].slice(-2)}` : '';
        };
        const getAtToken = () => {
          try {
            if (typeof window.$ === 'function') {
              return window.$().getConstant?.('at') || window.jQuery?.fn?.getConstant?.('at') || '';
            }
          } catch {}
          return '';
        };
        const callJson = async (path, method = 'GET') => {
          try {
            const at = getAtToken();
            const headers = {
              Accept: 'application/json, text/plain, */*',
              'X-Requested-With': 'XMLHttpRequest',
              ...(method === 'POST' ? { 'Content-Type': 'application/json;charset=UTF-8' } : {}),
            };
            if (at) headers.at = at;
            const resp = await fetch(path, {
              method,
              credentials: 'include',
              headers,
              ...(method === 'POST' ? { body: '{}' } : {}),
            });
            if (resp.ok && (resp.headers.get('content-type') || '').includes('json')) {
              return await resp.json();
            }
          } catch {}
          return null;
        };

        const detail = await callJson('/services/auth/profile/detail', 'POST');
        const aatoRecords = [];
        const aatoLines = [];

        const collectAatoObj = (rootVal, srcLabel, defaultFyHint = '') => {
          const visited = new Set();
          const walk = (val, depth, inheritedFy) => {
            if (!val || depth > 5) return;
            if (typeof val === 'string') {
              const clean = val.replace(/\s+/g, ' ').trim();
              if (clean && clean.length <= 320 && /Annual\s*Aggregate|Aggregate\s*Turnover|AATO|\b[25]\s*Cr/i.test(clean)) {
                if (!aatoLines.includes(clean)) aatoLines.push(clean);
              }
              return;
            }
            if (Array.isArray(val)) {
              if (val.length <= 45) val.forEach((it) => walk(it, depth + 1, inheritedFy));
              return;
            }
            if (typeof val === 'object') {
              if (visited.has(val)) return;
              visited.add(val);
              const fyRaw = val.fy || val.finYr || val.finYear || val.financialYear || val.year || inheritedFy || '';
              const amtRaw =
                val.aato ??
                val.turnover ??
                val.aggTurnover ??
                val.aggreTurnover ??
                val.aggTurnOver ??
                val.sysCompTurnOver ??
                val.tpUpdTurnOver ??
                val.declaredTurnover ??
                val.computedTurnover ??
                val.amount;
              const slabRaw = val.aggreTurnOver || val.turnoverSlab || val.aatoSlab || val.slab || val.turnoverText || '';
              const ex5 = typeof val.exceeds5Cr === 'boolean' ? val.exceeds5Cr : undefined;
              if ((amtRaw !== undefined && amtRaw !== null && amtRaw !== '') || slabRaw || typeof ex5 === 'boolean') {
                aatoRecords.push({
                  fy: String(fyRaw || ''),
                  aato: amtRaw,
                  slab: String(slabRaw || ''),
                  ...(typeof ex5 === 'boolean' ? { exceeds5Cr: ex5 } : {}),
                  source: srcLabel,
                });
              }
              for (const [k, v] of Object.entries(val)) {
                if (!k || k.startsWith('$') || /note|help|example/i.test(k)) continue;
                const kFy = /^(20\d{2}-\d{2})$/.test(k) ? k : inheritedFy;
                try {
                  if ((typeof v === 'number' || typeof v === 'string') && /aato|turn[oO]ver|prevFy|curFy/i.test(k)) {
                    const sVal = String(v).trim();
                    if (sVal && !aatoLines.includes(`${k}${kFy ? ` (${kFy})` : ''}: ${sVal}`)) {
                      aatoLines.push(`${k}${kFy ? ` (${kFy})` : ''}: ${sVal}`);
                    }
                  } else {
                    walk(v, depth + 1, kFy);
                  }
                } catch {}
              }
            }
          };
          walk(rootVal, 0, defaultFyHint);
        };

        for (const p of ['/services/auth/api/get/aato', '/services/auth/api/dashboard/aato']) {
          const aRes = await callJson(p, 'GET');
          if (aRes) collectAatoObj(aRes, 'GST AATO API');
        }

        if (window.angular) {
          document.querySelectorAll('[ng-controller], [data-ng-controller], .content-pane').forEach((el) => {
            try {
              const sc = window.angular.element(el).scope();
              for (const k of ['aato', 'aggreTurnOver', 'turnover', 'turnoverData', 'aatoDtls', 'prevFyTurnover', 'curFyTurnover']) {
                if (sc?.[k]) collectAatoObj(sc[k], 'GST Dashboard Scope');
              }
            } catch {}
          });
        }

        const harvestDomLines = () => {
          document.querySelectorAll('.card, .panel, .box, .alert, div, table tr').forEach((el) => {
            if (el.children.length > 8) return;
            const t = String(el.innerText || '').replace(/\s+/g, ' ').trim();
            if (t && t.length <= 360 && /Annual\s*Aggregate\s*Turnover|Aggregate\s*Turnover|AATO|System\s*Computed|Taxpayer\s*Updated/i.test(t)) {
              if (!aatoLines.includes(t)) aatoLines.push(t);
            }
            if (el.tagName === 'TR') {
              const rowTxt = t;
              if (/\b20\d{2}\s*[-–/]\s*(?:20)?\d{2}\b/.test(rowTxt) && /(?:Rs\.?|₹|Cr|Lakh|\d{1,3}(?:,\d{2,3})+)/i.test(rowTxt)) {
                if (!aatoLines.includes(rowTxt)) aatoLines.push(rowTxt);
              }
            }
          });
        };
        harvestDomLines();

        // Check if Dashboard has an Annual Aggregate Turnover (AATO) view trigger/modal (strictly read-only)
        try {
          const aatoBtn = Array.from(document.querySelectorAll('a, button')).find((el) => {
            const txt = String(el.textContent || '').replace(/\s+/g, ' ').trim();
            const href = String(el.getAttribute('href') || '');
            const ngc = String(el.getAttribute('ng-click') || el.getAttribute('data-ng-click') || '');
            if (/save|submit|update|confirm|edit/i.test(txt) && !/aato|annual\s*aggregate/i.test(txt)) return false;
            return (/annual\s*aggregate\s*turnover|view\s*(?:\/\s*update\s*)?aato|\baato\b/i.test(txt) || /aato/i.test(`${href} ${ngc}`));
          });
          if (aatoBtn) {
            aatoBtn.click();
            await wait(1600);
            if (requestedFy) {
              const modalFySel = Array.from(document.querySelectorAll('select')).find((s) =>
                Array.from(s.options).some((o) => normFyLocal(o.textContent || o.value))
              );
              if (modalFySel) {
                const matchIdx = Array.from(modalFySel.options).findIndex(
                  (o) => normFyLocal(o.textContent || o.value) === requestedFy
                );
                if (matchIdx >= 0) {
                  modalFySel.selectedIndex = matchIdx;
                  modalFySel.dispatchEvent(new Event('change', { bubbles: true }));
                  if (window.angular) {
                    try {
                      window.angular.element(modalFySel).triggerHandler('change');
                      const sc = window.angular.element(modalFySel).scope();
                      if (sc && !sc.$$phase && !sc.$root?.$$phase) sc.$apply();
                    } catch {}
                  }
                  await wait(1000);
                }
              }
            }
            harvestDomLines();
            if (window.angular) {
              document.querySelectorAll('.modal, .modal-content, [ng-controller], [data-ng-controller]').forEach((el) => {
                try {
                  const sc = window.angular.element(el).scope();
                  for (const k of ['aato', 'aggreTurnOver', 'turnover', 'turnoverData', 'aatoDtls', 'finYrList']) {
                    if (sc?.[k]) collectAatoObj(sc[k], 'GST AATO Modal', requestedFy);
                  }
                } catch {}
              });
            }
          }
        } catch {}

        return {
          viewUser: detail || null,
          bodyText: document.body?.innerText || '',
          aatoText: aatoLines.join('\n'),
          aatoRecords,
        };
      },
      [reqFyNorm]
    );

    const optInTextLines = [];
    const optInRecords = [...(dashExtract?.aatoRecords || [])];
    const isCompTaxpayer = /composition/i.test(String(dashExtract?.viewUser?.dty || ''));

    if (!isCompTaxpayer) {
      await progress(`Checking GST Opt-in Turnover details for ${reqFyNorm ? `FY ${reqFyNorm}` : 'selected FY'}...`);
      const optInOpened = await navigateViaServicesMenu(gstTabId, {
        subMenuPattern: /^\s*returns\s*$/i,
        itemPattern: /opt[-\s]*in\s+(?:for\s+)?quarterly\s+return/i,
        hrefHint: 'optin',
        timeoutMs: 18000,
      }).catch(() => false);

      if (optInOpened) {
        await sleep(1400);
        const optRes = await execMain(
          gstTabId,
          async (requestedFy, regDateArg, cancelDateArg) => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const normFyLocal = (raw) => {
              const m = String(raw || '').trim().match(/^(20\d{2})\s*[-–/]\s*(20\d{2}|\d{2})$/);
              return m ? `${m[1]}-${m[2].slice(-2)}` : '';
            };
            const shiftFyLocal = (fyStr, delta) => {
              const nf = normFyLocal(fyStr);
              if (!nf) return '';
              const y = parseInt(nf.slice(0, 4), 10) + delta;
              return y >= 2017 ? `${y}-${String(y + 1).slice(-2)}` : '';
            };

            if (!window.__clientifyOptInHooked) {
              window.__clientifyOptInHooked = true;
              window.__clientifyOptInCaptures = [];
              const pushCap = (d) => {
                try { if (d && typeof d === 'object') window.__clientifyOptInCaptures.push(d); } catch {}
              };
              const oOpen = XMLHttpRequest.prototype.open;
              XMLHttpRequest.prototype.open = function (_m, u) {
                try { this.__cOptU = String(u || ''); } catch {}
                return oOpen.apply(this, arguments);
              };
              const oSend = XMLHttpRequest.prototype.send;
              XMLHttpRequest.prototype.send = function () {
                this.addEventListener('load', () => {
                  try {
                    if (/getfydtls|optin|qrmp|pref|aato/i.test(this.__cOptU || '') && this.responseText?.trim().startsWith('{')) {
                      pushCap(JSON.parse(this.responseText));
                    }
                  } catch {}
                });
                return oSend.apply(this, arguments);
              };
              const oFetch = window.fetch;
              window.fetch = async function () {
                const r = await oFetch.apply(this, arguments);
                try {
                  const u = typeof arguments[0] === 'string' ? arguments[0] : arguments[0]?.url || '';
                  if (/getfydtls|optin|qrmp|pref|aato/i.test(u) && r.ok && (r.headers.get('content-type') || '').includes('json')) {
                    r.clone().json().then(pushCap).catch(() => {});
                  }
                } catch {}
                return r;
              };
            }

            const lines = [];
            const records = [];
            const collectOptObj = (rootVal, fyCtx) => {
              const seen = new Set();
              const walk = (val, depth) => {
                if (!val || depth > 5 || typeof val !== 'object') return;
                if (Array.isArray(val)) {
                  if (val.length <= 40) val.forEach((v) => walk(v, depth + 1));
                  return;
                }
                if (seen.has(val)) return;
                seen.add(val);
                const fyVal = normFyLocal(val.fy || val.finYr || val.finYear || '') || '';
                const amtRaw = val.aato ?? val.turnover ?? val.aggTurnover ?? val.aggTurnOver ?? val.amount;
                const slabRaw = val.aggreTurnOver || val.turnoverSlab || val.aatoSlab || val.slab || '';
                const ex5 = typeof val.exceeds5Cr === 'boolean' ? val.exceeds5Cr : undefined;
                if ((amtRaw !== undefined && amtRaw !== null && amtRaw !== '') || slabRaw || typeof ex5 === 'boolean') {
                  records.push({
                    fy: fyVal || fyCtx || '',
                    aato: amtRaw,
                    slab: String(slabRaw || ''),
                    ...(typeof ex5 === 'boolean' ? { exceeds5Cr: ex5 } : {}),
                    source: 'GST Opt-In API',
                  });
                }
                for (const [k, v] of Object.entries(val)) {
                  if (!k || k.startsWith('$') || /quarters/i.test(k)) continue;
                  try {
                    if (typeof v === 'string' && /turnover|5\s*cr|2\s*cr|aato/i.test(`${k} ${v}`)) {
                      lines.push(`[OPTIN_FY:${fyCtx || ''}] ${v.replace(/\s+/g, ' ').trim()}`);
                    } else if (v && typeof v === 'object') {
                      walk(v, depth + 1);
                    }
                  } catch {}
                }
              };
              walk(rootVal, 0);
            };

            const collectScreenForFy = (fyCtx, capStartIdx) => {
              document.querySelectorAll('.alert, .panel, .box, .card, p, div').forEach((el) => {
                if (el.children.length > 5) return;
                const t = String(el.innerText || '').replace(/\s+/g, ' ').trim();
                if (t && t.length <= 360 && /Turnover|5\s*Cr|2\s*Cr|Aggregate|AATO/i.test(t)) {
                  const tag = fyCtx ? `[OPTIN_FY:${fyCtx}] ` : '';
                  const entry = `${tag}${t}`;
                  if (!lines.includes(entry)) lines.push(entry);
                }
              });
              const caps = (window.__clientifyOptInCaptures || []).slice(capStartIdx);
              caps.forEach((c) => collectOptObj(c, fyCtx));
            };

            const fySel =
              document.getElementById('finYr') ||
              document.querySelector('select[data-ng-model*="fy" i], select[ng-model*="fy" i], select[data-ng-model*="yr" i], select[name*="fy" i], select[id*="fy" i], .content-pane select, form select');

            if (fySel) {
              const allOpts = Array.from(fySel.options)
                .map((o, idx) => ({ idx, label: (o.textContent || '').trim(), fy: normFyLocal(o.textContent || o.value || '') }))
                .filter((o) => Boolean(o.fy));

              let targetOpts = [];
              if (requestedFy) {
                const nextFy = shiftFyLocal(requestedFy, 1);
                targetOpts = allOpts.filter((o) => o.fy === requestedFy || (nextFy && o.fy === nextFy));
              } else {
                const regYr = String(regDateArg || '').match(/^(\d{4})/)?.[1];
                const regStartFy = regYr ? parseInt(regYr, 10) - 1 : 2017;
                const canYr = String(cancelDateArg || '').match(/^(\d{4})/)?.[1];
                const maxYr = canYr ? parseInt(canYr, 10) + 1 : 2099;
                targetOpts = allOpts.filter((o) => {
                  const y = parseInt(o.fy.slice(0, 4), 10);
                  return y >= Math.max(2020, regStartFy) && y <= maxYr;
                });
              }

              for (const opt of targetOpts) {
                try {
                  const curSel =
                    document.getElementById('finYr') ||
                    document.querySelector('select[data-ng-model*="fy" i], select[ng-model*="fy" i], select[data-ng-model*="yr" i], select[name*="fy" i], select[id*="fy" i], .content-pane select, form select');
                  if (!curSel) break;
                  const capIdx = window.__clientifyOptInCaptures?.length || 0;
                  curSel.selectedIndex = opt.idx;
                  curSel.dispatchEvent(new Event('input', { bubbles: true }));
                  curSel.dispatchEvent(new Event('change', { bubbles: true }));
                  if (window.angular) {
                    try {
                      window.angular.element(curSel).triggerHandler('change');
                      const sc = window.angular.element(curSel).scope();
                      if (sc && !sc.$$phase && !sc.$root?.$$phase) sc.$apply();
                    } catch {}
                  }
                  await wait(450);
                  const btn =
                    document.querySelector('button[type="submit"], button[data-ng-click*="search" i], button[ng-click*="search" i]') ||
                    Array.from(document.querySelectorAll('button')).find((b) => /^\s*search\s*$/i.test(b.textContent || ''));
                  if (btn) {
                    btn.click();
                    await wait(1400);
                  }
                  collectScreenForFy(opt.fy, capIdx);
                } catch {}
              }
            } else {
              collectScreenForFy(requestedFy || '', 0);
            }
            return { lines, records };
          },
          [reqFyNorm, fallbackInput?.regDate || '', fallbackInput?.cancelDate || '']
        ).catch(() => ({ lines: [], records: [] }));

        if (Array.isArray(optRes?.lines)) optInTextLines.push(...optRes.lines);
        if (Array.isArray(optRes?.records)) optInRecords.push(...optRes.records);
      }
    }

    const extracted = {
      gstin: dashExtract?.viewUser?.gstin || fallbackInput?.gstin || '',
      viewUser: dashExtract?.viewUser || null,
      profileText: dashExtract?.bodyText || '',
      aatoText: dashExtract?.aatoText || '',
      aatoRecords: optInRecords,
      preferenceText: optInTextLines.join('\n'),
      ...(fallbackInput?._committedNewPassword ? { updatedPassword: fallbackInput._committedNewPassword } : {}),
    };

    const loggedOutCleanly = await logoutGstPortalProperly(gstTabId, progress, [], fallbackInput);
    await savePopupStatus('completed', `${reqFyNorm ? `FY ${reqFyNorm}` : 'FY'} Turnover fetched & logged out cleanly!`);
    await notifyClientify(originClientifyTabId, {
      type: 'CLIENTIFY_EXTENSION_TURNOVER_RESULT',
      extracted,
      fallbackInput,
    });
    if (originClientifyTabId) {
      await chrome.tabs.update(originClientifyTabId, { active: true }).catch(() => {});
    }
    await closePortalTabAfterTask(gstTabId, fallbackInput, loggedOutCleanly);
  } catch (err) {
    const msg = err?.message || 'Failed to fetch Turnover from GST Portal.';
    await savePopupStatus('error', msg);
    await notifyClientify(originClientifyTabId, {
      type: 'CLIENTIFY_EXTENSION_TURNOVER_ERROR',
      fallbackInput,
      error: msg,
    });
  } finally {
    activeSyncInProgress = false;
  }
}
