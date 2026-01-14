const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const initSqlJs = require('sql.js');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

let mainWindow;
let displayWindow;
let db;
let onlineServer = null;
let io = null;
let onlinePort = 3000;

// Initialize database
async function initDatabase() {
  const wasmPath = path.join(__dirname, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
  const wasmBinary = fs.readFileSync(wasmPath);
  const SQL = await initSqlJs({ wasmBinary });
  const dbPath = path.join(app.getPath('userData'), 'qms.db');
  
  let data;
  try {
    data = fs.readFileSync(dbPath);
  } catch (err) {
    data = null;
  }
  
  db = new SQL.Database(data);
  
  // Create tables
  db.run(`
    CREATE TABLE IF NOT EXISTS queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      ticket_number TEXT NOT NULL UNIQUE,
      status TEXT DEFAULT 'waiting',
      note TEXT,
      serving_counter INTEGER,
      device_id TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      called_at DATETIME,
      completed_at DATETIME
    );
  `);
  
  db.run(`
    CREATE TABLE IF NOT EXISTS queue_archive (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      ticket_number TEXT NOT NULL,
      status TEXT,
      created_at DATETIME,
      called_at DATETIME,
      completed_at DATETIME,
      archived_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
  
  db.run(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  // Create users table for login authentication
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Create login_logs table for tracking login attempts
  db.run(`
    CREATE TABLE IF NOT EXISTS login_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      status TEXT NOT NULL,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
      ip_address TEXT
    );
  `);
  
  // Initialize default admin user if not exists
  const { createHash } = require('crypto');
  const adminExists = db.exec('SELECT id FROM users WHERE username = "admin"');
  if (!adminExists || adminExists.length === 0 || adminExists[0].values.length === 0) {
    const hashedPassword = createHash('sha256').update('admin').digest('hex');
    db.run('INSERT INTO users (username, password_hash) VALUES (?, ?)', ['admin', hashedPassword]);
    console.log('[Startup] Created default admin user (username: admin, password: admin)');
  }
  
  // Initialize counter if not exists
  const counter = db.exec('SELECT value FROM settings WHERE key = "ticket_counter"');
  if (!counter || counter.length === 0 || counter[0].values.length === 0) {
    db.run('INSERT INTO settings (key, value) VALUES (?, ?)', ['ticket_counter', '0']);
  }
  // Initialize max queue size if not exists (default unlimited -> -1)
  const maxQueue = db.exec('SELECT value FROM settings WHERE key = "max_queue_size"');
  if (!maxQueue || maxQueue.length === 0 || maxQueue[0].values.length === 0) {
    db.run('INSERT INTO settings (key, value) VALUES (?, ?)', ['max_queue_size', '-1']);
  }
  
  // Initialize estimate override if not exists (0 = use automatic calculation)
  const estimateOverride = db.exec('SELECT value FROM settings WHERE key = "estimate_override"');
  if (!estimateOverride || estimateOverride.length === 0 || estimateOverride[0].values.length === 0) {
    db.run('INSERT INTO settings (key, value) VALUES (?, ?)', ['estimate_override', '0']);
    global.estimateOverride = '0';
  } else {
    global.estimateOverride = String(estimateOverride[0].values[0][0]);
  }

  // Initialize dual mode (serving two tickets at once) if not exists
  const dualMode = db.exec('SELECT value FROM settings WHERE key = "dual_mode_enabled"');
  if (!dualMode || dualMode.length === 0 || dualMode[0].values.length === 0) {
    db.run('INSERT INTO settings (key, value) VALUES (?, ?)', ['dual_mode_enabled', 'false']);
    global.dualModeEnabled = false;
  } else {
    global.dualModeEnabled = String(dualMode[0].values[0][0]) === 'true';
  }

  // Initialize auto-call settings if not exists
  const autoCallEnabled = db.exec('SELECT value FROM settings WHERE key = "auto_call_enabled"');
  if (!autoCallEnabled || autoCallEnabled.length === 0 || autoCallEnabled[0].values.length === 0) {
    db.run('INSERT INTO settings (key, value) VALUES (?, ?)', ['auto_call_enabled', 'false']);
    global.autoCallEnabled = false;
  } else {
    global.autoCallEnabled = String(autoCallEnabled[0].values[0][0]) === 'true';
  }

  const autoCallDelay = db.exec('SELECT value FROM settings WHERE key = "auto_call_delay_minutes"');
  if (!autoCallDelay || autoCallDelay.length === 0 || autoCallDelay[0].values.length === 0) {
    db.run('INSERT INTO settings (key, value) VALUES (?, ?)', ['auto_call_delay_minutes', '1']);
    global.autoCallDelayMinutes = 1;
  } else {
    global.autoCallDelayMinutes = parseInt(autoCallDelay[0].values[0][0], 10) || 1;
  }

    // Initialize queue pause state if not exists (false = queue running)
    const queuePaused = db.exec('SELECT value FROM settings WHERE key = "queue_paused"');
    if (!queuePaused || queuePaused.length === 0 || queuePaused[0].values.length === 0) {
      db.run('INSERT INTO settings (key, value) VALUES (?, ?)', ['queue_paused', 'false']);
      global.queuePaused = false;
    } else {
      global.queuePaused = String(queuePaused[0].values[0][0]) === 'true';
    }
  
  // IMPORTANT: Clean up any stuck "serving" records on startup
  // Only one ticket should be serving at a time. If there are multiple, complete the old ones
  const servingRecords = db.exec('SELECT id FROM queue WHERE status = "serving"');
  if (servingRecords && servingRecords.length > 0 && servingRecords[0].values.length > 1) {
    // Multiple tickets stuck as "serving" - this shouldn't happen
    // Keep the most recent one, complete the others
    const allServing = servingRecords[0].values.map(row => row[0]);
    for (let i = 0; i < allServing.length - 1; i++) {
      db.run(`UPDATE queue SET status = 'completed', completed_at = CURRENT_TIMESTAMP WHERE id = ${allServing[i]}`);
    }
  }
  
  // Save database
  saveDatabase();

  // Ensure indexes for new columns
  try {
    db.run('CREATE INDEX IF NOT EXISTS idx_queue_device_status ON queue(device_id, status)');
  } catch (_) {}

  // Ensure columns exist for existing databases
  try {
    const info = db.exec('PRAGMA table_info(queue)');
    const cols = info[0]?.values?.map(r => r[1]) || [];
    const hasDevice = cols.includes('device_id');
    const hasNote = cols.includes('note');
    const hasServingCounter = cols.includes('serving_counter');
    if (!hasDevice) {
      db.run('ALTER TABLE queue ADD COLUMN device_id TEXT');
    }
    if (!hasNote) {
      db.run('ALTER TABLE queue ADD COLUMN note TEXT');
    }
    if (!hasServingCounter) {
      db.run('ALTER TABLE queue ADD COLUMN serving_counter INTEGER');
      try { db.run('CREATE INDEX IF NOT EXISTS idx_queue_serving_counter ON queue(serving_counter)'); } catch (_) {}
    }
  } catch (e) {
    console.error('Failed to ensure queue columns:', e);
  }
}

function saveDatabase() {
  const dbPath = path.join(app.getPath('userData'), 'qms.db');
  const data = db.export();
  const buffer = Buffer.from(data);
  fs.writeFileSync(dbPath, buffer);
}

function notifyQueueUpdated() {
  try {
    if (displayWindow) displayWindow.webContents.send('queue-updated');
    if (mainWindow) mainWindow.webContents.send('queue-updated');
  } catch (_) {}
}

// Build a snapshot of current queue state
function buildSnapshot() {
  let servingArray = [null, null]; // [counter1, counter2]

  if (global.dualModeEnabled) {
    // Map serving by serving_counter to avoid order shifts
    const servingRes = db.exec('SELECT * FROM queue WHERE status = "serving" AND serving_counter IN (1,2)');
    const cols = servingRes[0]?.columns || [];
    const rows = servingRes[0]?.values || [];
    rows.forEach(row => {
      const obj = {};
      cols.forEach((c, i) => { obj[c] = row[i]; });
      const idx = (obj.serving_counter === 2) ? 1 : 0; // 1->index0, 2->index1
      servingArray[idx] = obj;
    });
  } else {
    // Single mode: get the most recent serving (no counter)
    const servingRes = db.exec('SELECT * FROM queue WHERE status = "serving" ORDER BY called_at DESC LIMIT 1');
    const servingRow = servingRes[0]?.values?.[0];
    if (servingRow) {
      servingArray[0] = Object.fromEntries(servingRes[0].columns.map((c, i) => [c, servingRow[i]]));
    }
  }

  // Get next 3 for display
  const waitingRes = db.exec('SELECT * FROM queue WHERE status = "waiting" ORDER BY created_at ASC LIMIT 3');
  const waiting = waitingRes[0]?.values?.map(row => Object.fromEntries(waitingRes[0].columns.map((c, i) => [c, row[i]]))) || [];

  // Get ALL waiting ticket numbers for position tracking
  const allWaitingRes = db.exec('SELECT ticket_number, created_at FROM queue WHERE status = "waiting" ORDER BY created_at ASC');
  const allWaiting = allWaitingRes[0]?.values?.map(row => ({ ticket_number: row[0], created_at: row[1] })) || [];

  // Get in_progress tickets
  const inProgressRes = db.exec('SELECT * FROM queue WHERE status = "in_progress" ORDER BY called_at ASC');
  const inProgress = inProgressRes[0]?.values?.map(row => Object.fromEntries(inProgressRes[0].columns.map((c, i) => [c, row[i]]))) || [];

  const total = db.exec('SELECT COUNT(*) as count FROM queue WHERE date(created_at) = date("now")');
  const waitingCount = db.exec('SELECT COUNT(*) as count FROM queue WHERE status = "waiting"');
  const completed = db.exec('SELECT COUNT(*) as count FROM queue WHERE status = "completed" AND date(completed_at) = date("now")');

  // Calculate average service time (in seconds) - check for override first
  let avgServiceTime = 180; // default 3 minutes
  
  // Check if there's a manual override in localStorage (sent from settings)
  try {
    // For now, we'll check if this was set - in production, you'd pass this via IPC
    const estimateOverrideString = global.estimateOverride || '0';
    const estimateOverride = parseInt(estimateOverrideString, 10);
    if (estimateOverride > 0) {
      avgServiceTime = estimateOverride;
    } else {
      // Use calculated average from completed tickets today
      const avgRes = db.exec(`
        SELECT AVG((strftime('%s', completed_at) - strftime('%s', called_at))) as avg_seconds
        FROM queue 
        WHERE status = 'completed' 
        AND called_at IS NOT NULL 
        AND completed_at IS NOT NULL 
        AND date(completed_at) = date('now')
      `);
      const avg = avgRes[0]?.values?.[0]?.[0];
      if (avg && !isNaN(avg)) {
        avgServiceTime = Math.max(60, Math.round(avg)); // at least 1 minute
      }
    }
  } catch (_) {}

  return {
    serving: servingArray[0], // For backwards compatibility
    servingArray, // New: array of serving tickets for dual mode
    inProgress, // New: tickets in progress
    dualModeEnabled: !!global.dualModeEnabled,
    next: waiting, // Next 3 for display
    allWaiting, // All waiting tickets for position tracking
    avgServiceTime, // Include average for wait time calculation
    paused: !!global.queuePaused,
    stats: {
      total: total[0]?.values?.[0]?.[0] || 0,
      waiting: waitingCount[0]?.values?.[0]?.[0] || 0,
      completed: completed[0]?.values?.[0]?.[0] || 0
    }
  };
}

function broadcastSnapshot() {
  const snapshot = buildSnapshot();
  if (io) {
    io.emit('snapshot', snapshot);
  }
  // Also send to Electron display window
  if (displayWindow && !displayWindow.isDestroyed()) {
    displayWindow.webContents.send('snapshot-update', snapshot);
  }
}

function getLocalUrl(port) {
  const nets = os.networkInterfaces();
  let host = 'localhost';
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        host = net.address;
        break;
      }
    }
    if (host !== 'localhost') break;
  }
  return `http://${host}:${port}`;
}

function findAvailablePort(startPort = 3000, attempts = 5) {
  return new Promise((resolve, reject) => {
    const tryPort = (p, remaining) => {
      const tester = net.createServer();
      tester.once('error', (err) => {
        tester.close();
        if ((err.code === 'EADDRINUSE' || err.code === 'EACCES') && remaining > 0) {
          tryPort(p + 1, remaining - 1);
        } else {
          reject(err);
        }
      });
      tester.once('listening', () => {
        tester.close(() => resolve(p));
      });
      tester.listen(p, '0.0.0.0');
    };
    tryPort(startPort, attempts);
  });
}

async function startOnlineServer(port = 3000) {
  if (onlineServer) return { ok: true, port: onlinePort };
  const targetPort = await findAvailablePort(port, 5);
  const appExpress = express();
  const server = http.createServer(appExpress);
  io = new Server(server, { cors: { origin: '*' } });
  onlinePort = targetPort;

  // Serve only needed static files for web clients
  appExpress.use('/assets', express.static(path.join(__dirname, 'assets')));
  appExpress.get('/display-styles.css', (req, res) => {
    res.sendFile(path.join(__dirname, 'display-styles.css'));
  });
  appExpress.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'web-display.html'));
  });

  // Public ticket page
  appExpress.get('/ticket', (req, res) => {
    res.sendFile(path.join(__dirname, 'web-ticket.html'));
  });

  // Public ticket API: enforce one active ticket per device
  appExpress.post('/api/public/ticket', express.json(), (req, res) => {
    try {
      const deviceId = String(req.body?.deviceId || req.headers['x-device-id'] || '').trim();
      const name = String(req.body?.name || '').trim() || 'Guest';
      const note = String(req.body?.note || '').trim();
      if (!deviceId || deviceId.length < 6) {
        return res.status(400).json({ error: 'missing_device_id' });
      }
      if (!note) {
        return res.status(400).json({ error: 'missing_note' });
      }
      const active = db.exec(`SELECT ticket_number FROM queue WHERE device_id = '${deviceId.replace(/'/g, "''")}' AND status IN ('waiting','serving') LIMIT 1`);
      if (active && active[0] && active[0].values.length) {
        return res.status(409).json({ error: 'active_ticket', ticket_number: active[0].values[0][0] });
      }
      // Generate next ticket using existing settings counter
      db.run(`UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'ticket_counter'`);
      const counterValue = parseInt(db.exec('SELECT value FROM settings WHERE key = "ticket_counter"')[0].values[0][0], 10);
      const ticketNumber = `Q${String(counterValue).padStart(4, '0')}`;
      const escapedName = name.replace(/'/g, "''");
      const escapedTicket = ticketNumber.replace(/'/g, "''");
      const escapedDevice = deviceId.replace(/'/g, "''");
      const escapedNote = note.replace(/'/g, "''");
      db.run(`INSERT INTO queue (name, ticket_number, status, device_id, note) VALUES ('${escapedName}', '${escapedTicket}', 'waiting', '${escapedDevice}', '${escapedNote}')`);
      saveDatabase();
      broadcastSnapshot();
      notifyQueueUpdated();
      return res.json({ ok: true, ticket_number: ticketNumber });
    } catch (err) {
      console.error('Public ticket error:', err);
      return res.status(500).json({ error: 'server_error', detail: String(err) });
    }
  });

  io.on('connection', (socket) => {
    socket.emit('snapshot', buildSnapshot());
  });

  return new Promise((resolve, reject) => {
    try {
      server
        .once('listening', () => {
          onlineServer = server;
          resolve({ ok: true, port: targetPort });
        })
        .once('error', (err) => {
          try { server.close(); } catch (_) {}
          reject(err);
        })
        .listen(targetPort);
    } catch (err) {
      try { server.close(); } catch (_) {}
      reject(err);
    }
  });
}

async function stopOnlineServer() {
  if (!onlineServer) return { ok: true };
  return new Promise((resolve) => {
    onlineServer.close(() => {
      onlineServer = null;
      io = null;
      resolve({ ok: true });
    });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    icon: path.join(__dirname, 'assets', 'ACLC-QMS-FAV-LOGO.png'),
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false
    }
  });

  // Start at Action Menu
  mainWindow.loadFile('action.html');
  mainWindow.webContents.openDevTools();
  
  // Apply fullscreen setting if saved
  try {
    const fs = require('fs');
    const settingsPath = require('path').join(app.getPath('userData'), 'settings.json');
    if (fs.existsSync(settingsPath)) {
      const stored = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      if (stored.appFullscreen) {
        mainWindow.setFullScreen(true);
      }
    }
  } catch (_) {}
}

function createDisplayWindow() {
  displayWindow = new BrowserWindow({
    width: 1280,
    height: 720,
    icon: path.join(__dirname, 'assets', 'ACLC-QMS-FAV-LOGO.png'),
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false
    }
  });

  displayWindow.loadFile('display.html');
  
  displayWindow.on('closed', () => {
    displayWindow = null;
  });
}

app.whenReady().then(async () => {
  await initDatabase();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    if (db) saveDatabase();
    app.quit();
  }
});

// IPC Handlers
ipcMain.handle('add-to-queue', (event, name) => {
  // Check max queue size
  const maxRes = db.exec('SELECT value FROM settings WHERE key = "max_queue_size"');
  const maxQueueSize = parseInt(maxRes[0].values[0][0], 10);
  const currentCounterRes = db.exec('SELECT value FROM settings WHERE key = "ticket_counter"');
  const currentCounter = parseInt(currentCounterRes[0].values[0][0], 10);

  if (maxQueueSize >= 0 && currentCounter >= maxQueueSize) {
    return { error: 'max_reached', message: 'Maximum queue size reached. Reset counter to start over.' };
  }
  // Increment counter
  db.run(`UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'ticket_counter'`);
  let counterValue = parseInt(db.exec('SELECT value FROM settings WHERE key = "ticket_counter"')[0].values[0][0], 10);
  let ticketNumber = `Q${String(counterValue).padStart(4, '0')}`;

  const escapedName = name.replace(/'/g, "''");
  const escapedTicket = ticketNumber.replace(/'/g, "''");
  db.run(`INSERT INTO queue (name, ticket_number) VALUES ('${escapedName}', '${escapedTicket}')`);
  const result = db.exec('SELECT last_insert_rowid()');
  const id = result[0].values[0][0];
  notifyQueueUpdated();
  
  
  saveDatabase();
  broadcastSnapshot();
  
  return {
    id,
    name,
    ticket_number: ticketNumber,
    status: 'waiting'
  };
});

ipcMain.handle('get-queue', () => {
  const result = db.exec('SELECT * FROM queue WHERE status = "waiting" ORDER BY created_at ASC');
  
  if (!result || result.length === 0 || result[0].values.length === 0) {
    return [];
  }
  
  const columns = result[0].columns;
  return result[0].values.map(row => {
    const obj = {};
    columns.forEach((col, idx) => {
      obj[col] = row[idx];
    });
    return obj;
  });
});

// Get a full queue snapshot (serving, waiting, dual mode flags)
ipcMain.handle('get-queue-snapshot', () => {
  return buildSnapshot();
});

ipcMain.handle('call-next', () => {
  if (global.queuePaused) {
    return { error: 'paused', message: 'Queue is paused' };
  }
  
  if (global.dualModeEnabled) {
    return { error: 'dual_mode', message: 'Use call-next-dual for dual mode' };
  }
  
  const result = db.exec('SELECT * FROM queue WHERE status = "waiting" ORDER BY created_at ASC LIMIT 1');
  
  if (!result || result.length === 0 || result[0].values.length === 0) {
    return null;
  }
  
  const columns = result[0].columns;
  const row = result[0].values[0];
  const next = {};
  columns.forEach((col, idx) => {
    next[col] = row[idx];
  });
  
  // CRITICAL: First, mark ALL currently "serving" tickets as completed
  console.log('Completing any previously serving tickets...');
  db.run(`UPDATE queue SET status = 'completed', completed_at = CURRENT_TIMESTAMP WHERE status = 'serving'`);
  
  // Now mark the new ticket as serving
  db.run(`UPDATE queue SET status = 'serving', serving_counter = NULL, called_at = CURRENT_TIMESTAMP WHERE id = ${next.id}`);
  console.log(`Now serving: ${next.ticket_number} (id: ${next.id})`);
  
  notifyQueueUpdated();
  
  saveDatabase();
  broadcastSnapshot();
  
  return { ...next, status: 'serving' };
});

// Dual mode: Call next for both counters (fill 2 slots)
ipcMain.handle('call-next-dual', () => {
  if (global.queuePaused) {
    return { error: 'paused', message: 'Queue is paused' };
  }
  
  // Get up to 2 waiting tickets
  const result = db.exec('SELECT * FROM queue WHERE status = "waiting" ORDER BY created_at ASC LIMIT 2');
  if (!result || result.length === 0 || result[0].values.length === 0) {
    return { error: 'none', message: 'No customers in queue' };
  }
  
  // Complete any previously serving tickets per counter
  db.run(`UPDATE queue SET status = 'completed', completed_at = CURRENT_TIMESTAMP WHERE status = 'serving' AND serving_counter IN (1,2)`);
  
  const columns = result[0].columns;
  const serving = [];
  
  // Mark the tickets as serving
  result[0].values.forEach((row, idx) => {
    if (idx < 2) {
      const ticket = {};
      columns.forEach((col, i) => {
        ticket[col] = row[i];
      });
      const counterNum = idx + 1;
      db.run(`UPDATE queue SET status = 'serving', serving_counter = ${counterNum}, called_at = CURRENT_TIMESTAMP WHERE id = ${ticket.id}`);
      serving.push(ticket);
      console.log(`Counter ${idx + 1} now serving: ${ticket.ticket_number} (id: ${ticket.id})`);
    }
  });
  
  notifyQueueUpdated();
  saveDatabase();
  broadcastSnapshot();
  
  return { ok: true, serving };
});

// Dual mode: Call next for a single counter (counter: 1 or 2)
ipcMain.handle('call-next-single', (event, counter) => {
  if (global.queuePaused) {
    return { error: 'paused', message: 'Queue is paused' };
  }
  
  const cnt = parseInt(counter, 10);
  if (cnt !== 1 && cnt !== 2) {
    return { error: 'invalid', message: 'Counter must be 1 or 2' };
  }
  
  // Get current serving for this specific counter only
  const servingRes = db.exec(`SELECT * FROM queue WHERE status = "serving" AND serving_counter = ${cnt} LIMIT 1`);
  const currentServingRow = servingRes[0]?.values?.[0];
  if (currentServingRow) {
    const servingTicket = {};
    servingRes[0].columns.forEach((col, i) => {
      servingTicket[col] = currentServingRow[i];
    });
    db.run(`UPDATE queue SET status = 'completed', completed_at = CURRENT_TIMESTAMP WHERE id = ${servingTicket.id}`);
    console.log(`Completed counter ${cnt}: ${servingTicket.ticket_number}`);
  }
  
  // Get next waiting ticket
  const nextRes = db.exec('SELECT * FROM queue WHERE status = "waiting" ORDER BY created_at ASC LIMIT 1');
  if (!nextRes || nextRes.length === 0 || nextRes[0].values.length === 0) {
    return { error: 'none', message: 'No customers in queue' };
  }
  
  const columns = nextRes[0].columns;
  const row = nextRes[0].values[0];
  const ticket = {};
  columns.forEach((col, i) => {
    ticket[col] = row[i];
  });
  
  db.run(`UPDATE queue SET status = 'serving', serving_counter = ${cnt}, called_at = CURRENT_TIMESTAMP WHERE id = ${ticket.id}`);
  console.log(`Counter ${cnt} now serving: ${ticket.ticket_number} (id: ${ticket.id})`);
  
  notifyQueueUpdated();
  saveDatabase();
  broadcastSnapshot();
  
  return { ok: true, serving: ticket };
});

// Settings handlers
ipcMain.handle('get-settings', () => {
  const maxRes = db.exec('SELECT value FROM settings WHERE key = "max_queue_size"');
  const counterRes = db.exec('SELECT value FROM settings WHERE key = "ticket_counter"');
  return {
    max_queue_size: parseInt((maxRes[0]?.values[0]?.[0] ?? '-1'), 10),
    ticket_counter: parseInt((counterRes[0]?.values[0]?.[0] ?? '0'), 10),
    auto_call_enabled: !!global.autoCallEnabled,
    auto_call_delay_minutes: global.autoCallDelayMinutes || 1,
    dual_mode_enabled: !!global.dualModeEnabled
  };
});

ipcMain.handle('set-max-queue', (event, size) => {
  const s = Number(size);
  if (!Number.isInteger(s) || s < -1) {
    return { ok: false, message: 'Invalid size. Use -1 for unlimited or a non-negative integer.' };
  }
  db.run(`UPDATE settings SET value = '${String(s)}' WHERE key = 'max_queue_size'`);
  saveDatabase();
  return { ok: true };
});

ipcMain.handle('set-estimate-override', (event, seconds) => {
  const s = Number(seconds);
  if (!Number.isInteger(s) || s < 0) {
    return { ok: false, message: 'Invalid value. Use 0 to disable override, or positive seconds.' };
  }
  global.estimateOverride = String(s);
  db.run(`UPDATE settings SET value = '${s}' WHERE key = 'estimate_override'`);
  saveDatabase();
  broadcastSnapshot(); // Update displays immediately
  return { ok: true };
});

ipcMain.handle('set-auto-call-settings', (event, enabled, delayMinutes) => {
  const delay = Number(delayMinutes);
  if (!Number.isFinite(delay) || delay <= 0) {
    return { ok: false, message: 'Delay must be a positive number of minutes.' };
  }
  global.autoCallEnabled = !!enabled;
  global.autoCallDelayMinutes = delay;
  db.run(`UPDATE settings SET value = '${enabled ? 'true' : 'false'}' WHERE key = 'auto_call_enabled'`);
  db.run(`UPDATE settings SET value = '${delay}' WHERE key = 'auto_call_delay_minutes'`);
  saveDatabase();
  return { ok: true };
});

ipcMain.handle('set-dual-mode-enabled', (event, enabled) => {
  global.dualModeEnabled = !!enabled;
  db.run(`UPDATE settings SET value = '${enabled ? 'true' : 'false'}' WHERE key = 'dual_mode_enabled'`);
  saveDatabase();
  broadcastSnapshot();
  return { ok: true, dual_mode_enabled: global.dualModeEnabled };
});

ipcMain.handle('reset-counter', () => {
  try {
    db.run('BEGIN TRANSACTION');
    // Archive all tickets to queue_archive
    db.run('INSERT INTO queue_archive (name, ticket_number, status, created_at, called_at, completed_at) SELECT name, ticket_number, status, created_at, called_at, completed_at FROM queue');
    // Clear queue table
    db.run('DELETE FROM queue');
    // Reset counter to 0
    db.run(`UPDATE settings SET value = '0' WHERE key = 'ticket_counter'`);
    db.run('COMMIT');
    saveDatabase();
    broadcastSnapshot();
    notifyQueueUpdated();
    return { ok: true };
  } catch (e) {
    try { db.run('ROLLBACK'); } catch (_) {}
    return { ok: false, message: 'Reset failed', error: String(e) };
  }
});

ipcMain.handle('toggle-queue-pause', () => {
  global.queuePaused = !global.queuePaused;
  db.run(`UPDATE settings SET value = '${String(global.queuePaused)}' WHERE key = 'queue_paused'`);
  saveDatabase();
  broadcastSnapshot();
  notifyQueueUpdated();
  return { ok: true, paused: global.queuePaused };
});

ipcMain.handle('get-queue-paused', () => {
  return { paused: global.queuePaused };
});

// Authentication handlers
ipcMain.handle('login', (event, username, password) => {
  const { createHash } = require('crypto');
  const hashedPassword = createHash('sha256').update(password).digest('hex');
  
  const userRes = db.exec('SELECT id, password_hash FROM users WHERE username = ?', [username]);
  const success = userRes && userRes[0]?.values?.length > 0 && userRes[0].values[0][1] === hashedPassword;
  
  // Log the attempt
  db.run('INSERT INTO login_logs (username, status) VALUES (?, ?)', [username, success ? 'success' : 'failed']);
  saveDatabase();
  
  if (success) {
    console.log(`[Login] Success: ${username}`);
    return { ok: true, message: 'Login successful' };
  } else {
    console.log(`[Login] Failed: ${username}`);
    return { ok: false, message: 'Invalid username or password' };
  }
});

ipcMain.handle('change-password', (event, username, oldPassword, newPassword) => {
  const { createHash } = require('crypto');
  const oldHash = createHash('sha256').update(oldPassword).digest('hex');
  const newHash = createHash('sha256').update(newPassword).digest('hex');
  
  // Verify old password
  const userRes = db.exec('SELECT id FROM users WHERE username = ? AND password_hash = ?', [username, oldHash]);
  if (!userRes || userRes.length === 0 || userRes[0].values.length === 0) {
    console.log(`[Change Password] Failed: ${username} - incorrect old password`);
    return { ok: false, message: 'Current password is incorrect' };
  }
  
  // Update password
  db.run('UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE username = ?', [newHash, username]);
  db.run('INSERT INTO login_logs (username, status) VALUES (?, ?)', [username, 'password_changed']);
  saveDatabase();
  
  console.log(`[Change Password] Success: ${username}`);
  return { ok: true, message: 'Password changed successfully' };
});

ipcMain.handle('get-login-logs', () => {
  const logsRes = db.exec('SELECT username, status, timestamp FROM login_logs ORDER BY timestamp DESC LIMIT 100');
  const logs = logsRes[0]?.values?.map(row => ({
    username: row[0],
    status: row[1],
    timestamp: row[2]
  })) || [];
  return logs;
});

ipcMain.handle('update-admin-credentials', (event, newUsername, newPassword) => {
  const { createHash } = require('crypto');
  
  if (!newUsername || newUsername.length < 4) {
    return { ok: false, message: 'Username must be at least 4 characters' };
  }
  
  if (newPassword && newPassword.length < 4) {
    return { ok: false, message: 'Password must be at least 4 characters' };
  }

  try {
    db.run('BEGIN TRANSACTION');
    
    // Check if we're changing the username
    const currentAdmin = db.exec('SELECT id, username FROM users WHERE id = 1');
    const oldUsername = currentAdmin[0]?.values?.[0]?.[1];
    
    if (newUsername !== oldUsername) {
      // Check if new username already exists
      const exists = db.exec('SELECT id FROM users WHERE username = ?', [newUsername]);
      if (exists && exists[0]?.values?.length > 0) {
        db.run('ROLLBACK');
        return { ok: false, message: 'Username already exists' };
      }
      db.run('UPDATE users SET username = ? WHERE id = 1', [newUsername]);
    }
    
    // Update password if provided
    if (newPassword) {
      const hashedPassword = createHash('sha256').update(newPassword).digest('hex');
      db.run('UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1', [hashedPassword]);
    }
    
    db.run('COMMIT');
    saveDatabase();
    console.log(`[Admin Update] Changed to username: ${newUsername}`);
    return { ok: true, message: 'Admin credentials updated successfully' };
  } catch (e) {
    try { db.run('ROLLBACK'); } catch (_) {}
    console.error('[Admin Update] Error:', e);
    return { ok: false, message: 'Failed to update credentials: ' + String(e) };
  }
});


// Full reset: clears all tickets and resets counter
ipcMain.handle('full-reset', () => {
  try {
    db.run('BEGIN TRANSACTION');
    db.run('DELETE FROM queue');
    db.run(`UPDATE settings SET value = '0' WHERE key = 'ticket_counter'`);
    db.run('COMMIT');
    saveDatabase();
    broadcastSnapshot();
    notifyQueueUpdated();
    return { ok: true };
  } catch (e) {
    try { db.run('ROLLBACK'); } catch (_) {}
    return { ok: false, message: 'Full reset failed', error: String(e) };
  }
});

ipcMain.handle('complete-current', (event, id) => {
  // Update status to completed with timestamp
  console.log(`Completing ticket id: ${id}`);
  db.run(`UPDATE queue SET status = 'completed', completed_at = CURRENT_TIMESTAMP WHERE id = ${id}`);
  
  // Verify the update happened
  const result = db.exec(`SELECT * FROM queue WHERE id = ${id}`);
  console.log('Verification after complete:', result);
  
  // Save immediately
  saveDatabase();
  broadcastSnapshot();
  
  notifyQueueUpdated();
  
  return true;
});

// Set ticket status to 'in_progress' or 'completed'
ipcMain.handle('set-ticket-status', (event, id, newStatus) => {
  if (!['in_progress', 'completed'].includes(newStatus)) {
    return { ok: false, message: 'Invalid status' };
  }
  console.log(`Setting ticket id: ${id} to status: ${newStatus}`);
  if (newStatus === 'completed') {
    db.run(`UPDATE queue SET status = 'completed', completed_at = CURRENT_TIMESTAMP WHERE id = ${id}`);
  } else {
    db.run(`UPDATE queue SET status = '${newStatus}' WHERE id = ${id}`);
  }
  
  saveDatabase();
  broadcastSnapshot();
  notifyQueueUpdated();
  
  return { ok: true };
});

// Call back a completed ticket
ipcMain.handle('call-back-ticket', (event, id) => {
  try {
    console.log(`Calling back ticket id: ${id}`);
    // First try to update in active queue
    db.run(`UPDATE queue SET status = 'waiting', called_at = NULL, completed_at = NULL WHERE id = ${id}`);
    // If not present in queue, try to restore from archive
    const updated = db.exec(`SELECT changes()`);
    const changed = updated?.[0]?.values?.[0]?.[0] || 0;
    if (!changed) {
      const rowRes = db.exec(`SELECT id, name, ticket_number FROM queue_archive WHERE id = ${id}`);
      if (rowRes && rowRes[0] && rowRes[0].values.length) {
        const [aid, aname, aticket] = rowRes[0].values[0];
        const escName = String(aname || '').replace(/'/g, "''");
        const escTicket = String(aticket || '').replace(/'/g, "''");
        db.run(`INSERT INTO queue (name, ticket_number, status, created_at) VALUES ('${escName}', '${escTicket}', 'waiting', CURRENT_TIMESTAMP)`);
      }
    }
    saveDatabase();
    broadcastSnapshot();
    notifyQueueUpdated();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: 'Failed to call back ticket', error: String(e) };
  }
});

ipcMain.handle('get-current-serving', () => {
  const result = db.exec('SELECT * FROM queue WHERE status = "serving"');
  console.log('get-current-serving result:', result); // DEBUG
  
  if (!result || result.length === 0 || result[0].values.length === 0) {
    console.log('No one serving'); // DEBUG
    return null;
  }
  
  const columns = result[0].columns;
  const row = result[0].values[0];
  const serving = {};
  columns.forEach((col, idx) => {
    serving[col] = row[idx];
  });
  
  console.log('Returning serving:', serving); // DEBUG
  return serving;
});

ipcMain.handle('get-statistics', () => {
  const total = db.exec('SELECT COUNT(*) as count FROM queue WHERE date(created_at) = date("now")');
  const waiting = db.exec('SELECT COUNT(*) as count FROM queue WHERE status = "waiting"');
  const completed = db.exec('SELECT COUNT(*) as count FROM queue WHERE status = "completed" AND date(completed_at) = date("now")');
  
  return {
    total: total[0]?.values[0]?.[0] || 0,
    waiting: waiting[0]?.values[0]?.[0] || 0,
    completed: completed[0]?.values[0]?.[0] || 0
  };
});

// Logs/history handler
ipcMain.handle('get-logs', (event, opts) => {
  // opts: { type: 'all' | 'completed' | 'served' | 'waiting', date: 'YYYY-MM-DD' }
  try {
    let where = '';
    const type = (opts?.type || '').toLowerCase();
    if (type === 'completed') {
      where = "WHERE status = 'completed'";
    } else if (type === 'served' || type === 'serving') {
      where = "WHERE status = 'serving'";
    } else if (type === 'waiting') {
      where = "WHERE status = 'waiting'";
    }
    if (opts?.date) {
      const date = String(opts.date).slice(0, 10); // safety
      if (type === 'completed') {
        where += (where ? ' AND ' : 'WHERE ') + `date(completed_at) = date('${date}')`;
      } else {
        where += (where ? ' AND ' : 'WHERE ') + `date(created_at) = date('${date}')`;
      }
    }
    // Combine current queue and archive, ensuring columns match
    const query = `SELECT id, name, ticket_number, status, note, device_id, created_at, called_at, completed_at, COALESCE(completed_at, created_at) as sort_time FROM queue ${where} UNION ALL SELECT id, name, ticket_number, status, NULL as note, NULL as device_id, created_at, called_at, completed_at, COALESCE(completed_at, created_at) as sort_time FROM queue_archive ${where} ORDER BY sort_time DESC`;
    console.log('[get-logs] opts:', opts);
    console.log('[get-logs] query:', query);
    const result = db.exec(query);
    console.log('[get-logs] result:', result);
    if (!result || result.length === 0 || result[0].values.length === 0) {
      console.log('[get-logs] no results returned');
      return [];
    }
    const columns = result[0].columns;
    const data = result[0].values.map(row => {
      const obj = {};
      columns.forEach((col, idx) => {
        obj[col] = row[idx];
      });
      return obj;
    });
    console.log('[get-logs] final data:', data);
    return data;
  } catch (err) {
    console.error('[get-logs] error:', err);
    return [];
  }
});

// Batch generate tickets
ipcMain.handle('generate-batch', (event, opts) => {
  try {
    const { count, prefix = true } = opts || {};
    let n = parseInt(count, 10);
    if (!Number.isInteger(n) || n <= 0) {
      return { ok: false, message: 'Count must be a positive integer.' };
    }
    // Hard upper safety limit to avoid UI freeze
    const HARD_LIMIT = 2000;
    if (n > HARD_LIMIT) {
      return { ok: false, message: `Requested count too large. Max allowed per batch is ${HARD_LIMIT}.` };
    }
    const originalRequested = n; // store before truncation
    // Get current counter and max
    const counterRes = db.exec('SELECT value FROM settings WHERE key = "ticket_counter"');
    let currentCounter = parseInt(counterRes[0].values[0][0], 10);
    const maxRes = db.exec('SELECT value FROM settings WHERE key = "max_queue_size"');
    const maxQueueSize = parseInt(maxRes[0].values[0][0], 10);
    if (maxQueueSize >= 0 && currentCounter >= maxQueueSize) {
      return { ok: false, error: 'max_reached', message: 'Maximum queue size already reached.' };
    }
    let remaining = maxQueueSize >= 0 ? (maxQueueSize - currentCounter) : n;
    if (maxQueueSize >= 0 && n > remaining) {
      n = remaining; // truncate
    }
    if (n <= 0) {
      return { ok: false, error: 'none_allowed', message: 'No tickets can be generated.' };
    }
    const tickets = [];
    // Determine padding width based on target last number
    const targetLast = currentCounter + n;
    const width = Math.max(3, String(targetLast).length);
    // Transaction for performance
    db.run('BEGIN TRANSACTION');
    for (let i = 1; i <= n; i++) {
      currentCounter += 1;
      const raw = String(currentCounter).padStart(width, '0');
      const ticketNumber = prefix ? `Q${raw}` : raw;
      // Escape single quotes for SQL
      const escaped = ticketNumber.replace(/'/g, "''");
      db.run(`INSERT INTO queue (name, ticket_number) VALUES ('${escaped}', '${escaped}')`);
      tickets.push(ticketNumber);
    }
    // Update settings counter with final value
    db.run(`UPDATE settings SET value = '${String(currentCounter)}' WHERE key = 'ticket_counter'`);
    db.run('COMMIT');
    saveDatabase();
    broadcastSnapshot();
    notifyQueueUpdated();
    return {
      ok: true,
      generated: tickets,
      requested_count: originalRequested,
      generated_count: tickets.length,
      truncated: tickets.length < originalRequested,
      counter_after: currentCounter
    };
  } catch (err) {
    try { db.run('ROLLBACK'); } catch (_) {}
    return { ok: false, message: 'Batch generation failed unexpectedly.', error: String(err) };
  }
});

// Emergency fix: Clear stuck serving records
ipcMain.handle('fix-stuck-serving', () => {
  try {
    db.run('BEGIN TRANSACTION');
    // Get all serving records
    const servingRecords = db.exec('SELECT id, ticket_number FROM queue WHERE status = "serving"');
    if (servingRecords && servingRecords.length > 0 && servingRecords[0].values.length > 0) {
      // Mark all as completed
      servingRecords[0].values.forEach(row => {
        const id = row[0];
        db.run(`UPDATE queue SET status = 'completed', completed_at = CURRENT_TIMESTAMP WHERE id = ${id}`);
      });
    }
    db.run('COMMIT');
    saveDatabase();
    broadcastSnapshot();
    notifyQueueUpdated();
    return { ok: true, message: 'Stuck serving records fixed.' };
  } catch (e) {
    try { db.run('ROLLBACK'); } catch (_) {}
    return { ok: false, message: 'Failed to fix stuck records', error: String(e) };
  }
});

// Online hosting handlers
ipcMain.handle('online-status', () => {
  return {
    running: !!onlineServer,
    port: onlinePort,
    url: getLocalUrl(onlinePort)
  };
});

ipcMain.handle('online-start', async (event, port) => {
  try {
    const targetPort = port || onlinePort || 3000;
    const result = await startOnlineServer(targetPort);
    broadcastSnapshot();
    return { ok: true, port: result.port, url: getLocalUrl(result.port), requested: targetPort };
  } catch (err) {
    return { ok: false, message: err.message || 'Failed to start online server.' };
  }
});

ipcMain.handle('online-stop', async () => {
  try {
    await stopOnlineServer();
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message || 'Failed to stop online server.' };
  }
});

// Toggle fullscreen
ipcMain.handle('toggle-fullscreen', (event, enabled) => {
  try {
    if (mainWindow) {
      mainWindow.setFullScreen(enabled);
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message };
  }
});

// Open display window
ipcMain.handle('open-display-window', () => {
  try {
    if (displayWindow) {
      displayWindow.focus();
      return { ok: true, message: 'Display window already open' };
    }
    createDisplayWindow();
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message };
  }
});

// Broadcast voice announcement to display window
ipcMain.on('announce-serving', (event, announcement) => {
  if (displayWindow && !displayWindow.isDestroyed()) {
    displayWindow.webContents.send('announce-serving', announcement);
  }
});

