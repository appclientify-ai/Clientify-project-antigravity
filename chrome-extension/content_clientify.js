// Bridge between Clientify Web App (page) and Clientify Chrome/Edge Extension Service Worker

(() => {
  const isClientifyDom = () =>
    Boolean(
      document.title?.toLowerCase().includes('clientify') ||
      document.querySelector('#root')
    );

  const announceReady = () => {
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

  if (window.__clientifyExtBridgeLoaded) {
    if (isClientifyDom()) announceReady();
    return;
  }

  const initBridge = () => {
    if (window.__clientifyExtBridgeLoaded) {
      announceReady();
      return;
    }
    if (!isClientifyDom()) return;
    window.__clientifyExtBridgeLoaded = true;
    announceReady();

    window.addEventListener('message', (event) => {
      if (event.source !== window || !event.data || typeof event.data !== 'object') return;
      const msg = event.data;

      if (msg.type === 'CLIENTIFY_EXTENSION_PING') {
        announceReady();
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_OPEN_LOGIN') {
        chrome.runtime.sendMessage({
          action: 'OPEN_GST_LOGIN',
          payload: msg.payload || {},
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_START_SYNC') {
        chrome.runtime.sendMessage({
          action: 'START_GST_TAB_SYNC',
          payload: msg.payload || {},
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_OPEN_NOTICE_LOGIN') {
        chrome.runtime.sendMessage({
          action: 'OPEN_GST_NOTICE_LOGIN',
          payload: msg.payload || {},
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_START_NOTICE_SYNC') {
        chrome.runtime.sendMessage({
          action: 'START_GST_NOTICE_TAB_SYNC',
          payload: msg.payload || {},
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_GET_LAST_NOTICE') {
        chrome.runtime.sendMessage({ action: 'GET_LAST_NOTICE_EXTRACTION' }, (resp) => {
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
        chrome.runtime.sendMessage({
          action: 'OPEN_IT_LOGIN',
          payload: msg.payload || {},
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_START_IT_SYNC') {
        chrome.runtime.sendMessage({
          action: 'START_IT_TAB_SYNC',
          payload: msg.payload || {},
        });
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_GET_LAST_IT') {
        chrome.runtime.sendMessage({ action: 'GET_LAST_IT_EXTRACTION' }, (resp) => {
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
        chrome.runtime.sendMessage({ action: 'GET_LAST_EXTRACTION' }, (resp) => {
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
    });

    chrome.runtime.onMessage.addListener((message) => {
      if (!message || typeof message !== 'object') return;
      if (
        message.type === 'CLIENTIFY_EXTENSION_PROGRESS' ||
        message.type === 'CLIENTIFY_EXTENSION_RESULT' ||
        message.type === 'CLIENTIFY_EXTENSION_ERROR' ||
        message.type === 'CLIENTIFY_EXTENSION_LOGIN_READY' ||
        message.type === 'CLIENTIFY_EXTENSION_NOTICE_PROGRESS' ||
        message.type === 'CLIENTIFY_EXTENSION_NOTICE_RESULT' ||
        message.type === 'CLIENTIFY_EXTENSION_NOTICE_ERROR' ||
        message.type === 'CLIENTIFY_EXTENSION_IT_PROGRESS' ||
        message.type === 'CLIENTIFY_EXTENSION_IT_RESULT' ||
        message.type === 'CLIENTIFY_EXTENSION_IT_ERROR'
      ) {
        window.postMessage(message, '*');
      }
    });
  };

  initBridge();
  // Retry briefly if SPA root renders slightly after script starts
  setTimeout(initBridge, 800);
})();
