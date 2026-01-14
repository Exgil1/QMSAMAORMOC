const { ipcRenderer } = require('electron');

let currentServing = null;
let lastAnnouncedCounter1Ticket = null;
let lastAnnouncedCounter2Ticket = null;
let lastAnnouncedTicket = null; // single-mode tracking
let voiceEnabled = JSON.parse(localStorage.getItem('voiceEnabled') || 'true');
let voiceVolume = parseFloat(localStorage.getItem('voiceVolume') || '1');
let voiceRate = parseFloat(localStorage.getItem('voiceRate') || '1');
let voiceRepeat = parseInt(localStorage.getItem('voiceRepeat') || '1', 10);
let voiceLocation = localStorage.getItem('voiceLocation') || 'counter';
let autoCallEnabled = false;
let autoCallDelayMinutes = 1;
let autoCallTimer = null;
let autoCallCountdownInterval = null;
let autoCallNextTime = null;
let dualModeEnabled = false;
let servingArray = [null, null]; // [counter1, counter2]

// DOM Elements
const customerNameInput = document.getElementById('customer-name');
const addBtn = document.getElementById('add-btn');
const ticketDisplay = document.getElementById('ticket-display');
const generatedTicket = document.getElementById('generated-ticket');
const callNextBtn = document.getElementById('call-next-btn');
const completeBtn = document.getElementById('complete-btn');
const pauseBtn = document.getElementById('pause-btn');
const servingNumber = document.getElementById('serving-number');
const servingName = document.getElementById('serving-name');
const queueList = document.getElementById('queue-list');
const statTotal = document.getElementById('stat-total');
const statWaiting = document.getElementById('stat-waiting');
const statCompleted = document.getElementById('stat-completed');

// Dual mode elements
const singleModeServing = document.getElementById('single-mode-serving');
const dualModeServing = document.getElementById('dual-mode-serving');

// Switch between single and dual serving displays
function updateServingDisplay() {
  if (dualModeEnabled) {
    singleModeServing.style.display = 'none';
    singleModeServing.classList.add('hidden');
    dualModeServing.style.display = 'block';
    dualModeServing.classList.remove('hidden');
  } else {
    singleModeServing.style.display = 'block';
    singleModeServing.classList.remove('hidden');
    dualModeServing.style.display = 'none';
    dualModeServing.classList.add('hidden');
  }
}

// Initialize pause button state from backend
(async () => {
  if (pauseBtn) {
    try {
      const res = await ipcRenderer.invoke('get-queue-paused');
      const paused = !!res?.paused;
      pauseBtn.textContent = paused ? '▶ Resume Queue' : '⏸ Pause Queue';
      pauseBtn.style.background = paused ? '#0ea5e9' : '#f59e0b';
      pauseBtn.title = paused ? 'Queue is paused. Click to resume.' : 'Queue is running. Click to pause.';
    } catch (e) {
      console.error('Failed to read pause state', e);
    }
  }
})();

// Load auto-call settings on startup
(async () => {
  try {
    const settings = await ipcRenderer.invoke('get-settings');
    autoCallEnabled = !!settings.auto_call_enabled;
    autoCallDelayMinutes = settings.auto_call_delay_minutes || 1;
    dualModeEnabled = !!settings.dual_mode_enabled;
    updateServingDisplay();
  } catch (e) {
    console.error('Failed to load settings', e);
  }
})();

// Settings elements
const maxQueueInput = document.getElementById('max-queue-input');
const saveMaxBtn = document.getElementById('save-max-btn');
const resetCounterBtn = document.getElementById('reset-counter-btn');
const fullResetBtn = document.getElementById('full-reset-btn');
const currentCounterEl = document.getElementById('current-counter');
const currentMaxEl = document.getElementById('current-max');
// Batch elements
const batchCountInput = document.getElementById('batch-count-input');
const batchPrefixCheckbox = document.getElementById('batch-prefix-checkbox');
const generateBatchBtn = document.getElementById('generate-batch-btn');
const batchResultEl = document.getElementById('batch-result');
// Voice settings elements
const voiceEnableCheckbox = document.getElementById('voice-enable-checkbox');
const voiceVolumeInput = document.getElementById('voice-volume');
const voiceRateInput = document.getElementById('voice-rate');
const voiceTestBtn = document.getElementById('voice-test-btn');

// Add to queue
addBtn.addEventListener('click', async () => {
  const name = customerNameInput.value.trim();
  
  if (!name) {
    alert('Please enter customer name');
    return;
  }
  
  const ticket = await ipcRenderer.invoke('add-to-queue', name);
  
  if (ticket?.error === 'max_reached') {
    alert(ticket.message);
    return;
  }
  
  // Show ticket
  generatedTicket.textContent = ticket.ticket_number;
  ticketDisplay.classList.remove('hidden');
  
  // Clear input
  customerNameInput.value = '';
  
  // Hide ticket after 3 seconds
  setTimeout(() => {
    ticketDisplay.classList.add('hidden');
  }, 3000);
  
  // Refresh displays
  await updateQueue();
  await updateStatistics();
  scheduleAutoCall();
});

// Call next customer
callNextBtn.addEventListener('click', async () => {
  const next = await ipcRenderer.invoke('call-next');
  
  if (next?.error === 'paused') {
    alert('Queue is paused. Resume the queue to call next.');
    return;
  }

  if (next) {
    currentServing = next;
    servingNumber.textContent = next.ticket_number;
    servingName.textContent = next.name;
    const servingNote = document.getElementById('serving-note');
    if (servingNote) {
      servingNote.textContent = next.note ? `Note: ${next.note}` : '';
      servingNote.style.display = next.note ? 'block' : 'none';
    }
    statusSelect.classList.remove('hidden');
    try { maybeAnnounceServing(next); } catch (_) {}
    
    await updateQueue();
    await updateStatistics();
    scheduleAutoCall();
  } else {
    alert('No customers in queue');
  }
});

// Pause/Resume queue
pauseBtn?.addEventListener('click', async () => {
  try {
    const res = await ipcRenderer.invoke('toggle-queue-pause');
    const paused = !!res?.paused;
    pauseBtn.textContent = paused ? '▶ Resume Queue' : '⏸ Pause Queue';
    pauseBtn.style.background = paused ? '#0ea5e9' : '#f59e0b';
    pauseBtn.title = paused ? 'Queue is paused. Click to resume.' : 'Queue is running. Click to pause.';
    // Broadcast snapshot update for displays/web
    try { ipcRenderer.send('queue-updated'); } catch (_) {}
    if (paused) {
      // Optional: reflect paused state in UI
      servingName.textContent = 'Queue paused';
      servingNumber.textContent = '⏸';
      clearAutoCallTimer();
    } else if (currentServing) {
      servingNumber.textContent = currentServing.ticket_number || '----';
      servingName.textContent = currentServing.name || '';
      scheduleAutoCall();
    }
  } catch (e) {
    alert('Failed to toggle queue: ' + e.message);
  }
});

// Status select for single mode
const statusSelect = document.getElementById('status-select');
if (statusSelect) {
  statusSelect.addEventListener('change', async () => {
    const status = statusSelect.value;
    if (!status) return;
    if (currentServing) {
      const result = await ipcRenderer.invoke('set-ticket-status', currentServing.id, status);
      if (result.ok) {
        if (status === 'completed') {
          currentServing = null;
          servingNumber.textContent = '----';
          servingName.textContent = 'No one in queue';
          const servingNote = document.getElementById('serving-note');
          if (servingNote) {
            servingNote.textContent = '';
            servingNote.style.display = 'none';
          }
          statusSelect.classList.add('hidden');
        } // else keep currentServing for in_progress
        await updateQueue();
        await updateStatistics();
        await updateInProgressList();
      } else {
        alert(result.message || 'Failed to update status');
      }
      statusSelect.value = '';
    }
  });
}

// Update queue display
async function updateQueue() {
  const queue = await ipcRenderer.invoke('get-queue');
  
  if (queue.length === 0) {
    queueList.innerHTML = '<p class="empty-state">No customers in queue</p>';
  } else {
    queueList.innerHTML = queue.map(item => `
      <div class="queue-item">
        <div class="queue-item-number">${item.ticket_number}</div>
        <div class="queue-item-name">${item.name}</div>
        ${item.note ? `<div style="color:#64748b; font-size:0.95em; margin-top:6px;">Note: ${item.note}</div>` : ''}
      </div>
    `).join('');
  }
  
  // Update completed tickets list for call back
  await updateCompletedList();

  scheduleAutoCall(queue);
}

function clearAutoCallTimer() {
  if (autoCallTimer) {
    clearTimeout(autoCallTimer);
    autoCallTimer = null;
  }
}

// Update auto-call countdown display
function updateAutoCallCountdown() {
  if (!autoCallNextTime) return;
  
  const countdownDiv = document.getElementById('auto-call-countdown');
  if (!countdownDiv) return;
  
  const now = new Date();
  const diff = Math.max(0, autoCallNextTime - now);
  const totalSeconds = Math.floor(diff / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  
  countdownDiv.textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function startAutoCallCountdownDisplay() {
  const statusDiv = document.getElementById('auto-call-status');
  if (!statusDiv) return;
  
  if (autoCallEnabled) {
    statusDiv.style.display = 'block';
    
    if (autoCallNextTime) {
      if (autoCallCountdownInterval) clearInterval(autoCallCountdownInterval);
      autoCallCountdownInterval = setInterval(() => {
        updateAutoCallCountdown();
      }, 500); // Update every 500ms for smooth countdown
    } else {
      // Show status but indicate waiting
      const countdownDiv = document.getElementById('auto-call-countdown');
      if (countdownDiv) countdownDiv.textContent = 'Waiting...';
    }
  } else {
    statusDiv.style.display = 'none';
    if (autoCallCountdownInterval) {
      clearInterval(autoCallCountdownInterval);
      autoCallCountdownInterval = null;
    }
  }
}

async function scheduleAutoCall(latestQueue) {
  if (!autoCallEnabled) return;
  clearAutoCallTimer();
  try {
    const pausedRes = await ipcRenderer.invoke('get-queue-paused');
    if (pausedRes?.paused) return;
    const serving = await ipcRenderer.invoke('get-current-serving');
    if (serving) return; // someone is being served
    const queue = Array.isArray(latestQueue) ? latestQueue : await ipcRenderer.invoke('get-queue');
    if (!queue || queue.length === 0) return; // nothing to call
    
    // Set next call time
    autoCallNextTime = new Date(Date.now() + autoCallDelayMinutes * 60 * 1000);
    startAutoCallCountdownDisplay();
    
    autoCallTimer = setTimeout(async () => {
      try {
        const res = await ipcRenderer.invoke('call-next');
        if (res?.error === 'paused') return;
        if (res) {
          currentServing = res;
          servingNumber.textContent = res.ticket_number;
          servingName.textContent = res.name;
          const servingNote = document.getElementById('serving-note');
          if (servingNote) {
            servingNote.textContent = res.note ? `Note: ${res.note}` : '';
            servingNote.style.display = res.note ? 'block' : 'none';
          }
          statusSelect.classList.remove('hidden');
          try { maybeAnnounceServing(res); } catch (_) {}
          await updateQueue();
          await updateStatistics();
          scheduleAutoCall();
        }
      } catch (e) {
        console.error('Auto call failed:', e);
      }
    }, autoCallDelayMinutes * 60 * 1000);
  } catch (e) {
    console.error('Failed to schedule auto call:', e);
  }
}

// Update completed tickets list
async function updateCompletedList() {
  const completedList = document.getElementById('completed-list');
  if (!completedList) return;
  
  const logs = await ipcRenderer.invoke('get-logs', { type: 'completed', date: '' });
  const todayCompleted = logs;
  
  // Store original list for search
  window.completedTicketsList = todayCompleted;
  
  renderCompletedList(todayCompleted);
}

function renderCompletedList(tickets) {
  const completedList = document.getElementById('completed-list');
  if (!completedList) return;
  
  if (tickets.length === 0) {
    completedList.innerHTML = '<p class="empty-state">No completed tickets</p>';
    return;
  }
  
  completedList.innerHTML = tickets.map(item => `
    <div class="queue-item" style="display:grid; grid-template-columns:1fr auto; align-items:center; gap:15px;">
      <div>
        <div class="queue-item-number">${item.ticket_number}</div>
        <div class="queue-item-name">${item.name}</div>
        ${item.note ? `<div style="color:#64748b; font-size:0.95em; margin-top:6px;">Note: ${item.note}</div>` : ''}
      </div>
      <button onclick="callBackTicketFromList(${item.id}, '${item.ticket_number}')" 
              class="btn btn-success" 
              style="padding:10px 20px; font-size:0.9em;">
        Call Back
      </button>
    </div>
  `).join('');
}

// Search completed tickets
const completedSearchInput = document.getElementById('completed-search');
if (completedSearchInput) {
  completedSearchInput.addEventListener('input', (e) => {
    const query = e.target.value.toLowerCase();
    if (!window.completedTicketsList) return;
    
    const filtered = window.completedTicketsList.filter(item => 
      item.ticket_number.toLowerCase().includes(query) || 
      item.name.toLowerCase().includes(query)
    );
    
    renderCompletedList(filtered);
  });
}

// Call back from main list
window.callBackTicketFromList = async function(id, ticketNumber) {
  const ok = confirm(`Call back ticket ${ticketNumber}? This will move it back to the waiting queue.`);
  if (!ok) return;
  try {
    const res = await ipcRenderer.invoke('call-back-ticket', id);
    if (!res.ok) {
      alert(res.message || 'Failed to call back ticket');
      return;
    }
    await updateQueue();
    await updateStatistics();
  } catch (e) {
    console.error('Call back error:', e);
    alert('Unexpected error calling back ticket.');
  }
};

// Update statistics
async function updateStatistics() {
  const stats = await ipcRenderer.invoke('get-statistics');
  
  statTotal.textContent = stats.total;
  statWaiting.textContent = stats.waiting;
  statCompleted.textContent = stats.completed;
}

// Update in progress list
async function updateInProgressList() {
  const snapshot = await ipcRenderer.invoke('get-queue-snapshot');
  const inProgressList = document.getElementById('in-progress-list');
  if (!inProgressList) return;
  
  const inProgress = snapshot.inProgress || [];
  if (inProgress.length === 0) {
    inProgressList.innerHTML = '<p class="empty-state">No tickets in progress</p>';
  } else {
    inProgressList.innerHTML = inProgress.map(item => `
      <div class="queue-item" style="background:#fff3cd; border-left:4px solid #ffc107; display:grid; grid-template-columns:1fr auto; align-items:center; gap:15px;">
        <div>
          <div class="queue-item-number">${item.ticket_number}</div>
          <div class="queue-item-name">${item.name}</div>
          ${item.note ? `<div style="color:#64748b; font-size:0.95em; margin-top:6px;">Note: ${item.note}</div>` : ''}
          <div style="margin-top:8px; font-size:0.9em; color:#856404;">In Progress</div>
        </div>
        <button onclick="callBackTicket(${item.id}, '${item.ticket_number}')" 
                class="btn btn-success" 
                style="padding:10px 20px; font-size:0.9em;">
          Call Back
        </button>
      </div>
    `).join('');
  }
}

// Settings
async function loadSettings() {
  const settings = await ipcRenderer.invoke('get-settings');
  currentCounterEl.textContent = settings.ticket_counter;
  currentMaxEl.textContent = settings.max_queue_size >= 0 ? settings.max_queue_size : 'Unlimited';
  maxQueueInput.value = settings.max_queue_size;
}

saveMaxBtn.addEventListener('click', async () => {
  const size = parseInt(maxQueueInput.value, 10);
  const res = await ipcRenderer.invoke('set-max-queue', isNaN(size) ? -1 : size);
  if (!res.ok) {
    alert(res.message || 'Failed to save');
    return;
  }
  await loadSettings();
});

if (resetCounterBtn) {
  resetCounterBtn.addEventListener('click', async () => {
    if (!confirm('Reset ticket counter to 0? Numbers will start from Q0001 next.')) return;
    const res = await ipcRenderer.invoke('reset-counter');
    if (res.ok) {
      await loadSettings();
      await updateStatistics();
    }
  });
}

if (fullResetBtn) {
  fullResetBtn.addEventListener('click', async () => {
    const ok = confirm('FULL RESET: This will clear ALL tickets and reset numbering. Are you sure?');
    if (!ok) return;
    const res = await ipcRenderer.invoke('full-reset');
    if (!res.ok) {
      alert(res.message || 'Full reset failed');
      return;
    }
    await updateQueue();
    await updateStatistics();
    await loadSettings();
    alert('All tickets cleared and counter reset.');
  });
}

// Emergency Fix: Clear stuck serving
const fixStuckBtn = document.createElement('button');
fixStuckBtn.id = 'fix-stuck-btn';
fixStuckBtn.className = 'btn btn-complete';
fixStuckBtn.textContent = '🔧 Fix Stuck Display';
fixStuckBtn.style.marginLeft = '10px';
fixStuckBtn.style.background = 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)';

if (fullResetBtn && fullResetBtn.parentNode) {
  fullResetBtn.parentNode.insertBefore(fixStuckBtn, fullResetBtn.nextSibling);
  
  fixStuckBtn.addEventListener('click', async () => {
    const res = await ipcRenderer.invoke('fix-stuck-serving');
    if (res.ok) {
      alert('✓ Fixed! All stuck serving records have been completed.');
      await updateQueue();
      await updateStatistics();
    } else {
      alert('Error: ' + (res.message || 'Unknown error'));
    }
  });
}

// Batch generation
if (generateBatchBtn) {
  generateBatchBtn.addEventListener('click', async () => {
    const count = parseInt(batchCountInput.value, 10);
    if (!Number.isInteger(count) || count <= 0) {
      alert('Enter a positive number to generate.');
      return;
    }
    generateBatchBtn.disabled = true;
    generateBatchBtn.textContent = 'Generating...';
    const prefix = batchPrefixCheckbox.checked;
    try {
      const res = await ipcRenderer.invoke('generate-batch', { count, prefix });
      if (!res.ok) {
        alert(res.message || 'Batch generation failed');
      } else {
        if (res.truncated) {
          alert('Only part of the requested batch was generated due to max limit.');
        }
        batchResultEl.textContent = res.generated.join(', ');
        await updateQueue();
        await updateStatistics();
        await loadSettings();
      }
    } catch (e) {
      console.error('Batch generation error:', e);
      alert('Unexpected error during batch generation.');
    } finally {
      generateBatchBtn.disabled = false;
      generateBatchBtn.textContent = 'Generate Batch';
    }
  });
}

// Check for current serving on load
async function checkCurrentServing() {
  // Refresh dual mode flag before loading serving data
  try {
    const settings = await ipcRenderer.invoke('get-settings');
    dualModeEnabled = !!settings.dual_mode_enabled;
    updateServingDisplay();
  } catch (e) {
    console.error('Failed to refresh dual mode flag:', e);
  }

  // Load serving data from backend
  const serving = await ipcRenderer.invoke('get-current-serving');
  
  if (dualModeEnabled) {
    // In dual mode, get the full serving array from a snapshot
    try {
      const snapshot = await ipcRenderer.invoke('get-queue-snapshot');
      if (snapshot && snapshot.servingArray) {
        servingArray = snapshot.servingArray;
        updateDualServingDisplay();
      }
    } catch (e) {
      console.error('Failed to load serving array:', e);
    }
  } else {
    // Single mode
    if (serving) {
      currentServing = serving;
      servingNumber.textContent = serving.ticket_number;
      servingName.textContent = serving.name;
      statusSelect.classList.remove('hidden');
      try { maybeAnnounceServing(serving); } catch (_) {}
    }
  }
}

// Initialize
async function init() {
  await checkCurrentServing();
  await updateQueue();
  await updateStatistics();
  await updateInProgressList();
  await loadSettings();
  
  // Initialize auto-call display
  const configSpan = document.getElementById('auto-call-config-minutes');
  if (configSpan) configSpan.textContent = autoCallDelayMinutes;
  
  // Schedule auto-call if enabled
  if (autoCallEnabled) {
    scheduleAutoCall();
  }
  startAutoCallCountdownDisplay();
  
  // Auto-refresh every 5 seconds
  setInterval(async () => {
    await updateQueue();
    await updateStatistics();
    await updateInProgressList();
  }, 5000);
}

// Allow Enter key to add customer
customerNameInput.addEventListener('keypress', (e) => {
  if (e.key === 'Enter') {
    addBtn.click();
  }
});

init();

// Update immediately when queue changes from main process
ipcRenderer.on('queue-updated', async () => {
  try {
    await updateQueue();
    await updateStatistics();
    await updateInProgressList();
    await updateCompletedList();
    await checkCurrentServing();
  } catch (e) {
    console.error('Failed to refresh after update:', e);
  }
});

// Deep link support based on URL hash
window.addEventListener('DOMContentLoaded', () => {
  if (window.location.hash === '#logs') {
    setTimeout(() => {
      if (typeof openLogsModal === 'function') openLogsModal();
    }, 300);
  } else if (window.location.hash === '#settings') {
    setTimeout(() => {
      const settingsHeader = Array.from(document.querySelectorAll('section h2')).find(h => h.textContent.includes('Queue Settings'));
      (settingsHeader || document.body).scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 300);
  }
});

// Navigation Bar Logic
const navLogsBtn = document.getElementById('nav-logs-btn');
const navCounterBtn = document.getElementById('nav-counter-btn');
const navSettingsBtn = document.getElementById('nav-settings-btn');
const navMenuBtn = document.getElementById('nav-menu-btn');

// Listen for auto-call settings updates from settings page
ipcRenderer.on('auto-call-settings-updated', (event, data) => {
  if (data) {
    autoCallEnabled = !!data.enabled;
    autoCallDelayMinutes = data.delay || 1;
    
    const configSpan = document.getElementById('auto-call-config-minutes');
    if (configSpan) configSpan.textContent = autoCallDelayMinutes;
    
    // Schedule auto-call if enabled, or clear if disabled
    if (autoCallEnabled) {
      scheduleAutoCall();
    } else {
      clearAutoCallTimer();
      autoCallNextTime = null;
    }
    startAutoCallCountdownDisplay();
  }
});

if (navLogsBtn) {
  navLogsBtn.addEventListener('click', () => {
    window.location.href = 'history.html';
  });
}

if (navCounterBtn) {
  navCounterBtn.addEventListener('click', () => {
    window.location.href = 'index.html';
  });
}

if (navSettingsBtn) {
  navSettingsBtn.addEventListener('click', () => {
    window.location.href = 'settings.html';
  });
}

if (navMenuBtn) {
  navMenuBtn.addEventListener('click', () => {
    window.location.href = 'action.html';
  });
}

// Sync online status in nav
async function syncOnlineStatusNav() {
  try {
    const res = await ipcRenderer.invoke('online-status');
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


// Logs/History Modal Logic
const viewLogsBtn = document.getElementById('view-logs-btn');
const logsModal = document.getElementById('logs-modal');
const closeLogsBtn = document.getElementById('close-logs-btn');
const logsList = document.getElementById('logs-list');
const logsTypeSelect = document.getElementById('logs-type-select');
const logsDateInput = document.getElementById('logs-date-input');
const refreshLogsBtn = document.getElementById('refresh-logs-btn');

function openLogsModal() {
  logsModal.style.display = 'flex';
  fetchAndRenderLogs();
}

function closeLogsModal() {
  logsModal.style.display = 'none';
}

if (viewLogsBtn && logsModal && closeLogsBtn && logsList && logsTypeSelect && logsDateInput && refreshLogsBtn) {
  viewLogsBtn.addEventListener('click', openLogsModal);
  closeLogsBtn.addEventListener('click', closeLogsModal);
  refreshLogsBtn.addEventListener('click', fetchAndRenderLogs);
  logsTypeSelect.addEventListener('change', fetchAndRenderLogs);
  logsDateInput.addEventListener('change', fetchAndRenderLogs);
}

// -------- Voice Announcements --------
function clearSpeechQueue() {
  try {
    if (window.speechSynthesis) window.speechSynthesis.cancel();
  } catch (_) {}
}

function speak(text) {
  if (!window.speechSynthesis) return;
  for (let i = 0; i < voiceRepeat; i++) {
    const utter = new SpeechSynthesisUtterance(text);
    utter.volume = Math.min(1, Math.max(0, voiceVolume || 1));
    utter.rate = Math.min(2, Math.max(0.5, voiceRate || 1));
    try {
      const voices = window.speechSynthesis.getVoices();
      const en = voices.find(v => /en/i.test(v.lang));
      if (en) utter.voice = en;
    } catch (_) {}
    window.speechSynthesis.speak(utter);
  }
}

function maybeAnnounceServing(serving, counterNum = null, opts = {}) {
  const { cancel = true } = opts;
  if (!voiceEnabled || !serving) return;
  if (cancel) clearSpeechQueue();
  
  // For dual mode with counter number, use separate tracking per counter
  if (dualModeEnabled && counterNum) {
    const trackingKey = counterNum === 1 ? 'lastAnnouncedCounter1Ticket' : 'lastAnnouncedCounter2Ticket';
    if (serving.ticket_number === (counterNum === 1 ? lastAnnouncedCounter1Ticket : lastAnnouncedCounter2Ticket)) {
      return; // Already announced
    }
    
    if (counterNum === 1) {
      lastAnnouncedCounter1Ticket = serving.ticket_number;
    } else {
      lastAnnouncedCounter2Ticket = serving.ticket_number;
    }
    
    const namePart = serving.name ? ` for ${serving.name}` : '';
    const announcement = `Counter ${counterNum} now serving ${serving.ticket_number}${namePart}.`;
    
    if (voiceLocation === 'counter' || voiceLocation === 'both') speak(announcement);
    if (voiceLocation === 'display' || voiceLocation === 'both') {
      try { ipcRenderer.send('announce-serving', announcement); } catch (e) { console.error('Failed to broadcast announcement:', e); }
    }
  } else {
    // Single mode - use original logic
    if (serving.ticket_number && serving.ticket_number === lastAnnouncedTicket) return;
    lastAnnouncedTicket = serving.ticket_number;
    const namePart = serving.name ? ` for ${serving.name}` : '';
    const announcement = `Now serving ${serving.ticket_number}${namePart}.`;
    
    if (voiceLocation === 'counter' || voiceLocation === 'both') {
      speak(announcement);
    }
    
    if (voiceLocation === 'display' || voiceLocation === 'both') {
      try {
        ipcRenderer.send('announce-serving', announcement);
      } catch (e) {
        console.error('Failed to broadcast announcement:', e);
      }
    }
  }
}

// Wire up voice settings UI
if (voiceEnableCheckbox) {
  voiceEnableCheckbox.checked = !!voiceEnabled;
  voiceEnableCheckbox.addEventListener('change', (e) => {
    voiceEnabled = !!e.target.checked;
    localStorage.setItem('voiceEnabled', JSON.stringify(voiceEnabled));
  });
}
if (voiceVolumeInput) {
  voiceVolumeInput.value = String(voiceVolume);
  voiceVolumeInput.addEventListener('input', (e) => {
    voiceVolume = parseFloat(e.target.value);
    localStorage.setItem('voiceVolume', String(voiceVolume));
  });
}
if (voiceRateInput) {
  voiceRateInput.value = String(voiceRate);
  voiceRateInput.addEventListener('input', (e) => {
    voiceRate = parseFloat(e.target.value);
    localStorage.setItem('voiceRate', String(voiceRate));
  });
}
if (voiceTestBtn) {
  voiceTestBtn.addEventListener('click', () => {
    speak('This is a test. Voice announcements are enabled.');
  });
}
async function fetchAndRenderLogs() {
  const type = logsTypeSelect.value;
  const date = logsDateInput.value;
  // IPC: get-logs, pass type/date as filter
  let logs = [];
  try {
    logs = await ipcRenderer.invoke('get-logs', { type, date });
  } catch (e) {
    console.error('[fetchAndRenderLogs] Error:', e);
    logsList.innerHTML = '<div style="color:#c00;">Error loading logs: ' + e.message + '</div>';
    return;
  }
  renderLogs(logs);
}

function renderLogs(logs) {
  if (!logs || logs.length === 0) {
    logsList.innerHTML = '<div style="color:#888; font-size:1.1em;">No logs found for selected filter.</div>';
    return;
  }
  logsList.innerHTML = logs.map(log => `
    <div style="padding:10px 0; border-bottom:1px solid #e2e8f0;">
      <div style="display:flex; align-items:center; justify-content:space-between;">
        <div>
          <strong style="color:#001a66;">${log.ticket_number}</strong>
          <span style="margin-left:12px; color:#4a5568;">${log.name}</span>
          <span style="margin-left:12px; color:#4a5568;">${log.status}</span>
          <span style="margin-left:18px; color:#a0aec0;">${log.completed_at ? new Date(log.completed_at).toLocaleString() : ''}</span>
        </div>
        ${log.status === 'completed' ? `<button class="btn btn-primary" onclick="callBackTicket(${log.id}, '${log.ticket_number}')" style="padding:6px 12px; font-size:0.85em;">Call Back</button>` : ''}
      </div>
      ${log.note ? `<div style="color:#64748b; font-size:0.9em; margin-top:6px; margin-left:4px;">Note: ${log.note}</div>` : ''}
    </div>
  `).join('');
}

// Call back a completed ticket
window.callBackTicket = async function(id, ticketNumber) {
  const ok = confirm(`Call back ticket ${ticketNumber}? This will move it back to the waiting queue.`);
  if (!ok) return;
  try {
    const res = await ipcRenderer.invoke('call-back-ticket', id);
    if (!res.ok) {
      alert(res.message || 'Failed to call back ticket');
      return;
    }
    await fetchAndRenderLogs();
    await updateQueue();
    await updateStatistics();
    scheduleAutoCall();
    alert(`Ticket ${ticketNumber} has been called back to the waiting queue.`);
  } catch (e) {
    console.error('Call back error:', e);
    alert('Unexpected error calling back ticket.');
  }
};

// Dual Mode Event Listeners
const callNextDualBtn = document.getElementById('call-next-dual-btn');
const callCounter1Btn = document.getElementById('call-counter-1-btn');
const callCounter2Btn = document.getElementById('call-counter-2-btn');
const pauseBtnDual = document.getElementById('pause-btn-dual');

if (callNextDualBtn) {
  callNextDualBtn.addEventListener('click', async () => {
    const result = await ipcRenderer.invoke('call-next-dual');
    if (result?.error === 'paused') {
      alert('Queue is paused. Resume the queue to call next.');
      return;
    }
    if (result?.ok) {
      servingArray = result.serving || [null, null];
      updateDualServingDisplay();
      try {
        clearSpeechQueue();
        if (result.serving[0]) maybeAnnounceServing(result.serving[0], 1, { cancel: false });
        if (result.serving[1]) maybeAnnounceServing(result.serving[1], 2, { cancel: false });
      } catch (_) {}
      await updateQueue();
      await updateStatistics();
      scheduleAutoCall();
    } else {
      alert(result?.message || 'Could not call next tickets');
    }
  });
}

if (callCounter1Btn) {
  callCounter1Btn.addEventListener('click', async () => {
    const result = await ipcRenderer.invoke('call-next-single', 1);
    if (result?.error === 'paused') {
      alert('Queue is paused. Resume the queue to call next.');
      return;
    }
    if (result?.ok) {
      servingArray[0] = result.serving;
      updateDualServingDisplay();
      try { if (result.serving) maybeAnnounceServing(result.serving, 1); } catch (_) {}
      await updateQueue();
      await updateStatistics();
      scheduleAutoCall();
    } else {
      alert(result?.message || 'Could not call next for Counter 1');
    }
  });
}

if (callCounter2Btn) {
  callCounter2Btn.addEventListener('click', async () => {
    const result = await ipcRenderer.invoke('call-next-single', 2);
    if (result?.error === 'paused') {
      alert('Queue is paused. Resume the queue to call next.');
      return;
    }
    if (result?.ok) {
      servingArray[1] = result.serving;
      updateDualServingDisplay();
      try { if (result.serving) maybeAnnounceServing(result.serving, 2); } catch (_) {}
      await updateQueue();
      await updateStatistics();
      scheduleAutoCall();
    } else {
      alert(result?.message || 'Could not call next for Counter 2');
    }
  });
}

if (pauseBtnDual) {
  pauseBtnDual.addEventListener('click', async () => {
    try {
      const res = await ipcRenderer.invoke('toggle-queue-pause');
      const paused = !!res?.paused;
      pauseBtnDual.textContent = paused ? '▶ Resume Queue' : '⏸ Pause Queue';
      pauseBtnDual.style.background = paused ? '#0ea5e9' : '#f59e0b';
    } catch (e) {
      alert('Failed to toggle queue: ' + e.message);
    }
  });
}

// Dual status selects
document.querySelectorAll('.dual-status').forEach(select => {
  select.addEventListener('change', async (e) => {
    const counter = parseInt(e.target.dataset.counter, 10);
    const status = e.target.value;
    if (!status) return; // No selection
    const ticket = servingArray[counter - 1];
    if (!ticket) {
      alert('No customer at this counter');
      e.target.value = '';
      return;
    }
    const result = await ipcRenderer.invoke('set-ticket-status', ticket.id, status);
    if (result.ok) {
      if (status === 'completed') {
        servingArray[counter - 1] = null;
      } // else keep in servingArray for in_progress
      updateDualServingDisplay();
      await updateQueue();
      await updateStatistics();
      await updateInProgressList();
    } else {
      alert(result.message || 'Failed to update status');
    }
    e.target.value = ''; // Reset select
  });
});

// Update dual serving display
function updateDualServingDisplay() {
  ['1', '2'].forEach(idx => {
    const ticket = servingArray[parseInt(idx, 10) - 1];
    const numEl = document.getElementById(`serving-number-${idx}`);
    const nameEl = document.getElementById(`serving-name-${idx}`);
    const noteEl = document.getElementById(`serving-note-${idx}`);
    
    if (ticket) {
      numEl.textContent = ticket.ticket_number || '----';
      nameEl.textContent = ticket.name || '';
      if (noteEl) {
        noteEl.textContent = ticket.note ? `Note: ${ticket.note}` : '';
        noteEl.style.display = ticket.note ? 'block' : 'none';
      }
    } else {
      numEl.textContent = '----';
      nameEl.textContent = 'No one';
      if (noteEl) {
        noteEl.textContent = '';
        noteEl.style.display = 'none';
      }
    }
  });
}

