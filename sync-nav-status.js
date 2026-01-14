// Sync online status indicator in navigation bar (for all pages)
(function () {
  let navIpc = null;
  try {
    const req = window.require || require;
    navIpc = req('electron').ipcRenderer;
  } catch (e) {
    console.warn('ipcRenderer not available for nav status', e);
  }

  async function syncOnlineStatusNav() {
    if (!navIpc) return;
    try {
      const res = await navIpc.invoke('online-status');
      const statusDiv = document.getElementById('nav-status');
      if (statusDiv) {
        if (res?.running) {
          statusDiv.innerHTML = 'Online <span style="display:inline-block; width:8px; height:8px; background:#4ade80; border-radius:50%; margin-left:6px; vertical-align:middle;"></span>';
        } else {
          statusDiv.innerHTML = 'Offline <span style="display:inline-block; width:8px; height:8px; background:#ef4444; border-radius:50%; margin-left:6px; vertical-align:middle;"></span>';
        }
      }
    } catch (e) {
      console.error('Error syncing online status:', e);
    }
  }

  window.addEventListener('DOMContentLoaded', syncOnlineStatusNav);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncOnlineStatusNav();
  });
  setInterval(syncOnlineStatusNav, 2000);
})();
