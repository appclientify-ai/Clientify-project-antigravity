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

  const announceReady = () => {
    if (!hasLiveRuntime()) return;
    try {
      document.documentElement.dataset.clientifyExtVersion = '1.0.0';
    } catch {}
    window.postMessage(
      {
        type: 'CLIENTIFY_EXTENSION_READY',
        version: '1.0.0',
      },
      '*'
    );
  };

  const safeSendMessage = (payload, cb) => {
    if (!hasLiveRuntime()) {
      window.postMessage(
        {
          type: 'CLIENTIFY_EXTENSION_ERROR',
          error: 'Extension was reloaded — please refresh (F5) this Clientify tab once.',
        },
        '*'
      );
      return;
    }
    try {
      chrome.runtime.sendMessage(payload, (resp) => {
        if (chrome.runtime?.lastError) {
          if (typeof cb === 'function') cb(null, chrome.runtime.lastError.message);
          return;
        }
        if (typeof cb === 'function') cb(resp || null, null);
      });
    } catch {
      if (typeof cb === 'function') cb(null, 'Extension context invalidated');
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

      if (msg.type === 'CLIENTIFY_EXTENSION_OPEN_NOTICE_LOGIN') {
        safeSendMessage({
          action: 'OPEN_GST_NOTICE_LOGIN',
          payload: msg.payload || {},
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_START_NOTICE_SYNC') {
        safeSendMessage({
          action: 'START_GST_NOTICE_TAB_SYNC',
          payload: msg.payload || {},
        });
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
        message.type === 'CLIENTIFY_EXTENSION_NOTICE_RESULT' ||
        message.type === 'CLIENTIFY_EXTENSION_NOTICE_ERROR' ||
        message.type === 'CLIENTIFY_EXTENSION_IT_PROGRESS' ||
        message.type === 'CLIENTIFY_EXTENSION_IT_RESULT' ||
        message.type === 'CLIENTIFY_EXTENSION_IT_ERROR'
      ) {
        window.postMessage(message, '*');
      }
    };

    window.addEventListener('message', onWindowMessage);
    try {
      chrome.runtime.onMessage.addListener(onRuntimeMessage);
    } catch {}

    window.__clientifyExtBridgeCleanup = () => {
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
