// Bridge between Clientify Web App (page) and Clientify Chrome/Edge Extension Service Worker

(() => {
  const isClientifyDom = () =>
    Boolean(
      document.title?.toLowerCase().includes('clientify') ||
      document.querySelector('#root')
    );

  const hasLiveRuntime = () => {
    try {
      return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  };

  const BRIDGE_INSTANCE_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const announceReady = () => {
    if (!hasLiveRuntime()) return;
    try {
      document.documentElement.dataset.clientifyExtVersion = '1.0.0';
      document.documentElement.dataset.clientifyExtBuild = '2026-12-22f';
    } catch {}
    window.postMessage(
      {
        type: 'CLIENTIFY_EXTENSION_READY',
        version: '1.0.0',
        bridgeBuild: '2026-12-22f',
      },
      '*'
    );
  };

  const resolveBridgeErrorType = (action) => {
    if (action === 'OPEN_GST_NOTICE_LOGIN' || action === 'START_GST_NOTICE_TAB_SYNC' || action === 'GET_LAST_NOTICE_EXTRACTION') {
      return 'CLIENTIFY_EXTENSION_NOTICE_ERROR';
    }
    if (action === 'OPEN_GST_TURNOVER_LOGIN' || action === 'START_GST_TURNOVER_TAB_SYNC') {
      return 'CLIENTIFY_EXTENSION_TURNOVER_ERROR';
    }
    if (action === 'OPEN_IT_LOGIN' || action === 'START_IT_TAB_SYNC' || action === 'GET_LAST_IT_EXTRACTION') {
      return 'CLIENTIFY_EXTENSION_IT_ERROR';
    }
    if (action === 'OPEN_GST_SEARCH') {
      return 'CLIENTIFY_EXTENSION_GST_SEARCH_ERROR';
    }
    return 'CLIENTIFY_EXTENSION_ERROR';
  };

  const safeSendMessage = (payload, cb) => {
    const errType = resolveBridgeErrorType(payload?.action);
    if (!hasLiveRuntime()) {
      const msg = 'Extension was reloaded — please refresh (F5) this Clientify tab once.';
      window.postMessage({ type: errType, error: msg }, '*');
      if (errType !== 'CLIENTIFY_EXTENSION_ERROR') {
        window.postMessage({ type: 'CLIENTIFY_EXTENSION_ERROR', error: msg }, '*');
      }
      if (typeof cb === 'function') cb(null, msg);
      return;
    }
    try {
      chrome.runtime.sendMessage(payload, (resp) => {
        if (chrome.runtime?.lastError) {
          const msg = chrome.runtime.lastError.message;
          if (typeof cb === 'function') {
            cb(null, msg);
          } else {
            window.postMessage({ type: errType, error: msg }, '*');
          }
          return;
        }
        if (typeof cb === 'function') cb(resp || null, null);
      });
    } catch {
      const msg = 'Extension context invalidated — please refresh (F5) this Clientify tab once.';
      if (typeof cb === 'function') {
        cb(null, msg);
      } else {
        window.postMessage({ type: errType, error: msg }, '*');
      }
    }
  };

  // Tear down any previous extension bridge listeners from an earlier extension version/reload on this tab
  if (typeof window.__clientifyExtBridgeCleanup === 'function') {
    try {
      window.__clientifyExtBridgeCleanup();
    } catch {}
  }

  const initBridge = () => {
    if (!hasLiveRuntime() || !isClientifyDom()) return;
    if (window.__clientifyExtRuntimeId === chrome.runtime.id && window.__clientifyExtBridgeActive) {
      announceReady();
      return;
    }
    if (typeof window.__clientifyExtBridgeCleanup === 'function') {
      try {
        window.__clientifyExtBridgeCleanup();
      } catch {}
    }

    window.__clientifyExtRuntimeId = chrome.runtime.id;
    window.__clientifyExtBridgeActive = true;
    try {
      document.dispatchEvent(new CustomEvent('clientify_ext_bridge_mount', { detail: BRIDGE_INSTANCE_ID }));
    } catch {}
    announceReady();

    const onWindowMessage = (event) => {
      if (event.source !== window || !event.data || typeof event.data !== 'object') return;
      if (!hasLiveRuntime()) return;
      const msg = event.data;

      if (msg.type === 'CLIENTIFY_EXTENSION_PING') {
        announceReady();
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_OPEN_LOGIN') {
        safeSendMessage({
          action: 'OPEN_GST_LOGIN',
          payload: msg.payload || {},
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_START_SYNC') {
        safeSendMessage({
          action: 'START_GST_TAB_SYNC',
          payload: msg.payload || {},
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_OPEN_TURNOVER_LOGIN') {
        safeSendMessage({
          action: 'OPEN_GST_TURNOVER_LOGIN',
          payload: msg.payload || {},
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_START_TURNOVER_SYNC') {
        safeSendMessage({
          action: 'START_GST_TURNOVER_TAB_SYNC',
          payload: msg.payload || {},
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_OPEN_NOTICE_LOGIN') {
        safeSendMessage(
          {
            action: 'OPEN_GST_NOTICE_LOGIN',
            payload: msg.payload || {},
          },
          (resp, err) => {
            if (err || resp?.ok === false) {
              window.postMessage(
                {
                  type: 'CLIENTIFY_EXTENSION_NOTICE_ERROR',
                  error: err || resp?.error || 'Could not open GST Portal login tab from extension.',
                },
                '*'
              );
            } else if (resp?.ok && resp?.tabId) {
              window.postMessage(
                {
                  type: 'CLIENTIFY_EXTENSION_NOTICE_TAB_OPENED',
                  tabId: resp.tabId,
                },
                '*'
              );
            }
          }
        );
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_START_NOTICE_SYNC') {
        safeSendMessage(
          {
            action: 'START_GST_NOTICE_TAB_SYNC',
            payload: msg.payload || {},
          },
          (resp, err) => {
            if (err || resp?.ok === false) {
              window.postMessage(
                {
                  type: 'CLIENTIFY_EXTENSION_NOTICE_ERROR',
                  error: err || resp?.error || 'Could not start Notice sync on active GST Portal tab.',
                },
                '*'
              );
            }
          }
        );
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_GET_LAST_NOTICE') {
        safeSendMessage({ action: 'GET_LAST_NOTICE_EXTRACTION' }, (resp) => {
          if (resp?.extracted) {
            window.postMessage(
              {
                type: 'CLIENTIFY_EXTENSION_NOTICE_RESULT',
                extracted: resp.extracted,
                fallbackInput: resp.fallbackInput || {},
              },
              '*'
            );
          } else {
            window.postMessage(
              {
                type: 'CLIENTIFY_EXTENSION_NOTICE_ERROR',
                error: 'No saved GST Notice sync data found yet in extension memory. Log in on GST Portal and click Sync!',
              },
              '*'
            );
          }
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_OPEN_GST_SEARCH') {
        safeSendMessage(
          {
            action: 'OPEN_GST_SEARCH',
            payload: msg.payload || {},
          },
          (resp, err) => {
            if (!err && resp?.ok) {
              window.postMessage(
                {
                  type: 'CLIENTIFY_EXTENSION_GST_SEARCH_ACK',
                  ok: true,
                  requestId: msg.requestId || '',
                  tabId: resp.tabId || null,
                },
                '*'
              );
            } else {
              window.postMessage(
                {
                  type: 'CLIENTIFY_EXTENSION_GST_SEARCH_ERROR',
                  requestId: msg.requestId || '',
                  error: err || resp?.error || 'Could not open GST Taxpayer Search tab.',
                },
                '*'
              );
            }
          }
        );
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_OPEN_IT_LOGIN') {
        safeSendMessage({
          action: 'OPEN_IT_LOGIN',
          payload: msg.payload || {},
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_START_IT_SYNC') {
        safeSendMessage({
          action: 'START_IT_TAB_SYNC',
          payload: msg.payload || {},
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_GET_LAST_IT') {
        safeSendMessage({ action: 'GET_LAST_IT_EXTRACTION' }, (resp) => {
          if (resp?.extracted) {
            window.postMessage(
              {
                type: 'CLIENTIFY_EXTENSION_IT_RESULT',
                extracted: resp.extracted,
                fallbackInput: resp.fallbackInput || {},
              },
              '*'
            );
          } else {
            window.postMessage(
              {
                type: 'CLIENTIFY_EXTENSION_IT_ERROR',
                error: 'No saved Income Tax sync data found yet in extension memory. Log into IT e-Portal and run Sync!',
              },
              '*'
            );
          }
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_GET_LAST') {
        safeSendMessage({ action: 'GET_LAST_EXTRACTION' }, (resp) => {
          if (resp?.extracted) {
            window.postMessage(
              {
                type: 'CLIENTIFY_EXTENSION_RESULT',
                extracted: resp.extracted,
                fallbackInput: resp.fallbackInput || {},
              },
              '*'
            );
          } else {
            window.postMessage(
              {
                type: 'CLIENTIFY_EXTENSION_ERROR',
                error: 'No saved GST sync data found yet in extension memory. Log in on GST Portal and click Sync!',
              },
              '*'
            );
          }
        });
      }
    };

    const onRuntimeMessage = (message) => {
      if (!message || typeof message !== 'object') return;
      if (
        message.type === 'CLIENTIFY_EXTENSION_PROGRESS' ||
        message.type === 'CLIENTIFY_EXTENSION_RESULT' ||
        message.type === 'CLIENTIFY_EXTENSION_ERROR' ||
        message.type === 'CLIENTIFY_EXTENSION_LOGIN_READY' ||
        message.type === 'CLIENTIFY_EXTENSION_LOGIN_ERROR' ||
        message.type === 'CLIENTIFY_EXTENSION_PASSWORD_UPDATED' ||
        message.type === 'CLIENTIFY_EXTENSION_NOTICE_PROGRESS' ||
        message.type === 'CLIENTIFY_EXTENSION_NOTICE_TAB_OPENED' ||
        message.type === 'CLIENTIFY_EXTENSION_NOTICE_RESULT' ||
        message.type === 'CLIENTIFY_EXTENSION_NOTICE_ERROR' ||
        message.type === 'CLIENTIFY_EXTENSION_TURNOVER_PROGRESS' ||
        message.type === 'CLIENTIFY_EXTENSION_TURNOVER_RESULT' ||
        message.type === 'CLIENTIFY_EXTENSION_TURNOVER_ERROR' ||
        message.type === 'CLIENTIFY_EXTENSION_IT_PROGRESS' ||
        message.type === 'CLIENTIFY_EXTENSION_IT_RESULT' ||
        message.type === 'CLIENTIFY_EXTENSION_IT_ERROR'
      ) {
        window.postMessage(message, '*');
      }
    };

    const onSupersededMount = (ev) => {
      if (ev?.detail && ev.detail !== BRIDGE_INSTANCE_ID && typeof window.__clientifyExtBridgeCleanup === 'function') {
        try {
          window.__clientifyExtBridgeCleanup();
        } catch {}
      }
    };

    document.addEventListener('clientify_ext_bridge_mount', onSupersededMount);
    window.addEventListener('message', onWindowMessage);
    try {
      chrome.runtime.onMessage.addListener(onRuntimeMessage);
    } catch {}

    window.__clientifyExtBridgeCleanup = () => {
      try {
        document.removeEventListener('clientify_ext_bridge_mount', onSupersededMount);
      } catch {}
      try {
        window.removeEventListener('message', onWindowMessage);
      } catch {}
      try {
        chrome.runtime?.onMessage?.removeListener(onRuntimeMessage);
      } catch {}
      window.__clientifyExtBridgeActive = false;
    };
  };

  initBridge();
  // Retry briefly if SPA root renders slightly after script starts
  setTimeout(initBridge, 800);
})();
