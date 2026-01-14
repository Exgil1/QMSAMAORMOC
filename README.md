# Queue Management System (QMS)

An offline desktop application for managing customer queues efficiently.

## Features

- ✅ **Offline Operation** – Local embedded SQLite (via sql.js) file persistence
- 🎫 **Sequential Ticketing** – Never repeats unless you reset; configurable max
- 🧩 **Batch Generation** – Generate ranges: e.g. enter 4 → 001–004, 100 → 001–100 (adaptive padding, optional `Q` prefix)
- 📊 **Real-time Statistics** – Today's total, waiting, completed
- 👤 **Named Tickets** – Add customers with their name & auto ticket assignment
- 🖥️ **Public Display Monitor** – Separate window shows NOW SERVING + next 3
- 🔧 **Admin Controls** – Set max tickets, reset counter, bulk generate
- ⚡ **Live Updates** – Auto refresh queue & display window

## Installation

```bash
npm install
```

## Running

```bash
npm start
```
This opens the Admin Panel plus the Display Monitor window.

## Usage

### Add Single Customer
1. Enter customer name.
2. Click "Add to Queue" – a new sequential ticket (e.g. Q0005).

### Batch Generate Tickets
1. In "Queue Settings" enter how many (e.g. 4 or 100).
2. Choose whether to include the `Q` prefix.
3. Click "Generate Batch" – tickets inserted with placeholder names (their own number).
4. If a max limit is set, generation truncates automatically.

### Set / Remove Maximum
- Enter a number in Max tickets and click Save. Use `-1` for unlimited.

### Reset Counter
- Click "Reset Counter" to start numbering again from Q0001 (or Q0000 internally).

### Serve Queue
- "Call Next" moves earliest waiting to SERVING.
- "Complete" marks current as completed and frees slot.

### Display Monitor
- Shows: NOW SERVING (blinking), next three upcoming tickets, scrolling marquee.
- Put this window on an external screen for customer visibility.

## Ticket Numbering Rules
- Padding adapts to highest number requested (minimum width 3).
- Batch without prefix produces pure numerics (001, 002...). With prefix: Q001, Q002...
- No number repeats unless you reset counter.

## Database

Stored in `qms.db` under the Electron user data directory:
- `queue` (id, name, ticket_number, status, timestamps)
- `settings` (`ticket_counter`, `max_queue_size`)

## Technology Stack

- **Electron** – Desktop shell
- **sql.js (SQLite/WASM)** – Zero native build, portable persistence
- **HTML / CSS / JavaScript** – UI & renderer logic

## File Structure

```
QMS APPLICATION/
├── main.js              # Electron main process & IPC + DB logic
├── index.html           # Admin panel UI
├── display.html         # Public monitor window
├── styles.css           # Admin styles
├── display-styles.css   # Monitor styles
├── renderer.js          # Admin renderer & settings logic
├── display-renderer.js  # Monitor renderer logic
├── package.json         # App metadata & deps
├── qms.db               # SQLite database (created on first run)
└── README.md            # Documentation
```

## Notes
- Use `-1` max to allow infinite ticket generation.
- Batch generation uses placeholder names equal to ticket number. You can extend logic later to attach names.

## License

MIT
