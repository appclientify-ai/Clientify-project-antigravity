const syncBtn = document.getElementById('syncBtn');
const openLoginBtn = document.getElementById('openLoginBtn');
const statusBox = document.getElementById('statusBox');

function renderStatus(stateObj) {
  if (!stateObj?.message) return;
  statusBox.textContent = stateObj.message;
  statusBox.className = 'status show';
  if (stateObj.state === 'completed') statusBox.classList.add('ok');
  else if (stateObj.state === 'error') statusBox.classList.add('err');
}

function pollState() {
  try {
    chrome.runtime.sendMessage({ action: 'GET_POPUP_STATE' }, (res) => {
      if (chrome.runtime?.lastError) return;
      if (res?.extSyncState) renderStatus(res.extSyncState);
    });
  } catch {}
}

pollState();
const iv = setInterval(pollState, 1000);
window.addEventListener('unload', () => clearInterval(iv));

syncBtn.addEventListener('click', () => {
  syncBtn.disabled = true;
  renderStatus({ state: 'running', message: 'Starting sync from logged-in GST Portal tab...' });
  chrome.runtime.sendMessage({ action: 'START_GST_TAB_SYNC' }, (resp) => {
    if (chrome.runtime?.lastError) {
      syncBtn.disabled = false;
      renderStatus({ state: 'error', message: chrome.runtime.lastError.message || 'Extension busy or inactive.' });
      return;
    }
    if (resp && resp.ok === false) {
      syncBtn.disabled = false;
      renderStatus({ state: 'error', message: resp.error });
    } else {
      setTimeout(() => { syncBtn.disabled = false; }, 3000);
    }
  });
});

openLoginBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'OPEN_GST_LOGIN' }, () => {
    void chrome.runtime?.lastError;
    window.close();
  });
});
