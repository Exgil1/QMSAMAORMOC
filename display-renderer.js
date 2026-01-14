const { ipcRenderer } = require('electron');

// DOM Elements
const currentTicket = document.getElementById('current-ticket');
const currentName = document.getElementById('current-name');
const nextTickets = document.getElementById('next-tickets');
const currentTime = document.getElementById('current-time');

// Dual mode elements
const singleModeDisplay = document.getElementById('single-mode-display');
const dualModeDisplay = document.getElementById('dual-mode-display');

// Voice announcement settings
let voiceEnabled = JSON.parse(localStorage.getItem('voiceEnabled') || 'true');
let voiceVolume = parseFloat(localStorage.getItem('voiceVolume') || '1');
let voiceRate = parseFloat(localStorage.getItem('voiceRate') || '1');
let voiceRepeat = parseInt(localStorage.getItem('voiceRepeat') || '1', 10);

// User ticket tracking variables
let userTicketNumber = null;
let lastSnapshot = null;
let dualModeEnabled = false;
 let lastAnnouncedCounter1Ticket = null;
 let lastAnnouncedCounter2Ticket = null;

// Voice announcement function
function clearSpeechQueue() {
  try {
    if (window.speechSynthesis) window.speechSynthesis.cancel();
  } catch (_) {}
}

function speak(text) {
  if (!window.speechSynthesis || !voiceEnabled) return;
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

// Listen for voice announcements from counter
ipcRenderer.on('announce-serving', (event, announcement) => {
  speak(announcement);
});

function formatWaitTime(seconds) {
  if (!seconds || seconds < 0) return 'Serving soon!';
  const mins = Math.round(seconds / 60);
  if (mins < 1) return 'Less than 1 min';
  if (mins === 1) return '1 minute';
  if (mins < 60) return `${mins} minutes`;
  const hours = Math.round(mins / 60);
  if (hours === 1) return '~1 hour';
  return `~${hours} hours`;
}

function updateUserWaitCard() {
  if (!userTicketNumber || !lastSnapshot) return;
  
  const avgServiceTime = lastSnapshot.avgServiceTime || 180;
  const nextQueue = lastSnapshot.next || [];
  
  console.log('[DISPLAY] Updating wait card. Ticket:', userTicketNumber, 'Queue size:', nextQueue.length);
  
  // Find user's ticket position
  let position = nextQueue.findIndex(t => t.ticket_number === userTicketNumber);
  if (position >= 0) {
    position = position + 1; // 1-indexed position in waiting queue
  } else if (lastSnapshot.serving && lastSnapshot.serving.ticket_number === userTicketNumber) {
    position = 0; // currently being served
  } else {
    position = -1; // not found
  }
  
  const card = document.getElementById('user-wait-card');
  if (!card) {
    console.log('[DISPLAY] Wait card element not found!');
    return;
  }
  
  if (position < 0) {
    card.style.display = 'none';
    console.log('[DISPLAY] Ticket not in queue, hiding card');
  } else {
    card.style.display = 'block';
    const estimatedSeconds = position * avgServiceTime;
    document.getElementById('user-wait-estimate').textContent = formatWaitTime(estimatedSeconds);
    document.getElementById('user-queue-position').textContent = position === 0 ? 'Now Serving!' : position;
    console.log('[DISPLAY] Card shown. Position:', position, 'Estimated:', formatWaitTime(estimatedSeconds));
  }
}

function setupDragFunctionality() {
  const card = document.getElementById('user-wait-card');
  console.log('[DISPLAY] Setting up drag. Card found:', !!card);
  if (!card) return;
  
  const header = card.querySelector('.user-card-header');
  console.log('[DISPLAY] Card header found:', !!header);
  if (!header) return;

  let isDragging = false;
  let offsetX = 0;
  let offsetY = 0;
  
  header.addEventListener('mousedown', (e) => {
    isDragging = true;
    const rect = card.getBoundingClientRect();
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;
    header.style.cursor = 'grabbing';
  });

  document.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    card.style.position = 'fixed';
    card.style.right = 'auto';
    card.style.bottom = 'auto';
    card.style.left = (e.clientX - offsetX) + 'px';
    card.style.top = (e.clientY - offsetY) + 'px';
  });

  document.addEventListener('mouseup', () => {
    isDragging = false;
    header.style.cursor = 'grab';
  });

  // Close button
  const closeBtn = card.querySelector('.user-card-close');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      card.style.display = 'none';
      localStorage.removeItem('userActiveTicket');
      userTicketNumber = null;
    });
  }
}

// Update clock
function updateClock() {
  const now = new Date();
  const timeStr = now.toLocaleTimeString('en-US', { 
    hour: '2-digit', 
    minute: '2-digit',
    second: '2-digit',
    hour12: true 
  });
  const dateStr = now.toLocaleDateString('en-US', { 
    weekday: 'long', 
    year: 'numeric', 
    month: 'long', 
    day: 'numeric' 
  });
  currentTime.textContent = `${dateStr} • ${timeStr}`;
}

// Update display
async function updateDisplay() {
  try {
    // Get current serving and dual mode setting
    const pausedRes = await ipcRenderer.invoke('get-queue-paused');
    const settingsRes = await ipcRenderer.invoke('get-settings');
    const isPaused = !!pausedRes?.paused;
    const dualMode = !!settingsRes?.dual_mode_enabled;
    
    if (dualMode !== dualModeEnabled) {
      dualModeEnabled = dualMode;
      if (dualModeEnabled) {
        singleModeDisplay.style.display = 'none';
        dualModeDisplay.style.display = 'block';
      } else {
        singleModeDisplay.style.display = 'block';
        dualModeDisplay.style.display = 'none';
      }
    }
    
    const pauseOverlay = document.getElementById('pause-overlay');
    const pauseReason = document.getElementById('pause-reason');
    if (pauseOverlay) {
      if (isPaused) {
        pauseOverlay.style.display = 'flex';
        if (pauseReason) pauseReason.textContent = 'Break in progress';
      } else {
        pauseOverlay.style.display = 'none';
      }
    }

    if (dualModeEnabled) {
      await updateDualModeDisplay(isPaused, lastSnapshot);
    } else {
      await updateSingleModeDisplay(isPaused);
    }
    
    // Update user's wait card if they have active ticket
    updateUserWaitCard();
  } catch (e) {
    console.error('Error updating display:', e);
  }
}

async function updateSingleModeDisplay(isPaused) {
  const serving = isPaused ? null : await ipcRenderer.invoke('get-current-serving');
  
  console.log('[DISPLAY] Single mode. Serving:', serving);
  
  const currentDisplay = currentTicket.textContent;
  const newDisplay = serving ? serving.ticket_number : '----';
  
  if (isPaused) {
    currentTicket.textContent = '⏸';
    currentName.textContent = 'Queue Paused';
    currentTicket.classList.remove('blink');
  } else if (serving) {
    currentTicket.textContent = serving.ticket_number;
    currentName.textContent = serving.name;
    
    if (currentDisplay !== newDisplay) {
      currentTicket.classList.remove('blink');
      void currentTicket.offsetWidth;
      currentTicket.classList.add('blink');
      setTimeout(() => {
        currentTicket.classList.remove('blink');
      }, 3000);
    }
  } else {
    currentTicket.textContent = '----';
    currentName.textContent = 'Please Wait';
    currentTicket.classList.remove('blink');
  }
  
  // Get next 3 in queue
  const queue = await ipcRenderer.invoke('get-queue');
  const next3 = queue.slice(0, 3);
  
  nextTickets.innerHTML = '';
  if (next3.length === 0) {
    nextTickets.innerHTML = '<div class="next-ticket-item">----</div><div class="next-ticket-item">----</div><div class="next-ticket-item">----</div>';
  } else {
    next3.forEach(item => {
      const div = document.createElement('div');
      div.className = 'next-ticket-item';
      div.textContent = item.ticket_number;
      nextTickets.appendChild(div);
    });
    for (let i = next3.length; i < 3; i++) {
      const div = document.createElement('div');
      div.className = 'next-ticket-item';
      div.textContent = '----';
      nextTickets.appendChild(div);
    }
  }
}

async function updateDualModeDisplay(isPaused) {
  if (isPaused) {
    document.getElementById('counter1-ticket').textContent = '⏸';
    document.getElementById('counter1-name').textContent = 'Queue Paused';
    document.getElementById('counter2-ticket').textContent = '⏸';
    document.getElementById('counter2-name').textContent = 'Queue Paused';
    return;
  }
  
  // Get serving array from snapshot
  const serving = lastSnapshot?.servingArray || [null, null];
  
  const shouldAnnounce1 = serving[0] && serving[0].ticket_number !== lastAnnouncedCounter1Ticket;
  const shouldAnnounce2 = serving[1] && serving[1].ticket_number !== lastAnnouncedCounter2Ticket;
  if (shouldAnnounce1 || shouldAnnounce2) clearSpeechQueue();

  // Update Counter 1
  if (serving[0]) {
    document.getElementById('counter1-ticket').textContent = serving[0].ticket_number;
    document.getElementById('counter1-name').textContent = serving[0].name;
    if (shouldAnnounce1) {
      lastAnnouncedCounter1Ticket = serving[0].ticket_number;
      const namePart = serving[0].name ? ` for ${serving[0].name}` : '';
      speak(`Counter 1 now serving ${serving[0].ticket_number}${namePart}.`);
    }
  } else {
    document.getElementById('counter1-ticket').textContent = '----';
    document.getElementById('counter1-name').textContent = 'Please Wait';
  }
  
  // Update Counter 2
  if (serving[1]) {
    document.getElementById('counter2-ticket').textContent = serving[1].ticket_number;
    document.getElementById('counter2-name').textContent = serving[1].name;
    if (shouldAnnounce2) {
      lastAnnouncedCounter2Ticket = serving[1].ticket_number;
      const namePart = serving[1].name ? ` for ${serving[1].name}` : '';
      speak(`Counter 2 now serving ${serving[1].ticket_number}${namePart}.`);
    }
  } else {
    document.getElementById('counter2-ticket').textContent = '----';
    document.getElementById('counter2-name').textContent = 'Please Wait';
  }
  
  // Get next tickets
  const queue = await ipcRenderer.invoke('get-queue');
  const next3 = queue.slice(0, 3);
  
  const nextTicketsDual = document.getElementById('next-tickets-dual');
  nextTicketsDual.innerHTML = '';
  if (next3.length === 0) {
    nextTicketsDual.innerHTML = '<div class="next-ticket-item">----</div><div class="next-ticket-item">----</div><div class="next-ticket-item">----</div>';
  } else {
    next3.forEach(item => {
      const div = document.createElement('div');
      div.className = 'next-ticket-item';
      div.textContent = item.ticket_number;
      nextTicketsDual.appendChild(div);
    });
    for (let i = next3.length; i < 3; i++) {
      const div = document.createElement('div');
      div.className = 'next-ticket-item';
      div.textContent = '----';
      nextTicketsDual.appendChild(div);
    }
  }
}

// Load user ticket from localStorage if exists
function loadUserTicketIfExists() {
  const ticketData = localStorage.getItem('userActiveTicket');
  console.log('[DISPLAY] Loading user ticket from localStorage:', ticketData);
  if (ticketData) {
    try {
      const data = JSON.parse(ticketData);
      userTicketNumber = data.ticket_number;
      const card = document.getElementById('user-wait-card');
      console.log('[DISPLAY] Found card element:', !!card);
      if (card && userTicketNumber) {
        card.style.display = 'block';
        console.log('[DISPLAY] Showing wait card for ticket:', userTicketNumber);
      }
    } catch (e) {
      console.error('[DISPLAY] Error parsing userActiveTicket:', e);
    }
  } else {
    console.log('[DISPLAY] No active ticket in localStorage');
  }
}

// Listen for snapshot updates (contains avgServiceTime)
ipcRenderer.on('snapshot-update', (event, snapshot) => {
  lastSnapshot = snapshot;
  updateUserWaitCard();
});

// Initialize
updateClock();
updateDisplay();
loadUserTicketIfExists();
setupDragFunctionality();

// Auto-refresh
setInterval(updateClock, 1000);
setInterval(updateDisplay, 1500);

// Debounce for IPC updates (prevent multiple rapid calls)
let updateScheduled = false;
ipcRenderer.on('queue-updated', () => {
  if (!updateScheduled) {
    updateScheduled = true;
    // Immediate update
    updateDisplay();
    // Prevent rapid consecutive updates
    setTimeout(() => {
      updateScheduled = false;
    }, 500);
  }
});
