# QMS Application System Flowchart

## System Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────┐
│                        ELECTRON MAIN PROCESS                         │
│  ┌───────────────────────────────────────────────────────────────┐  │
│  │                      Database (SQLite)                         │  │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐        │  │
│  │  │    queue     │  │queue_archive │  │   settings   │        │  │
│  │  │              │  │              │  │              │        │  │
│  │  │ Active       │  │ Historical   │  │ ticket_counter│       │  │
│  │  │ Tickets      │  │ Tickets      │  │ max_queue_size│       │  │
│  │  └──────────────┘  └──────────────┘  └──────────────┘        │  │
│  └───────────────────────────────────────────────────────────────┘  │
│                                                                       │
│  ┌───────────────────────────────────────────────────────────────┐  │
│  │                      IPC Handlers                              │  │
│  │  • add-to-queue      • get-statistics    • reset-counter      │  │
│  │  • get-queue         • set-max-queue     • full-reset         │  │
│  │  • call-next         • generate-batch    • get-logs           │  │
│  │  • complete-current  • get-settings                           │  │
│  └───────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────┘
                                    │
                    ┌───────────────┼───────────────┐
                    │               │               │
                    ▼               ▼               ▼
        ┌──────────────────┐ ┌──────────────┐ ┌──────────────────┐
        │  Action Menu     │ │ Admin Panel  │ │ Display Monitor  │
        │  (action.html)   │ │ (index.html) │ │ (display.html)   │
        └──────────────────┘ └──────────────┘ └──────────────────┘
```

## Application Startup Flow

```
START
  │
  ▼
┌─────────────────────┐
│ Initialize Database │
│ • Create tables     │
│ • Load settings     │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Open Action Menu    │
│ (action.html)       │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Open Display        │
│ Monitor Window      │
└─────────────────────┘
  │
  ▼
User Selects Option
```

## Action Menu Flow

```
┌──────────────────┐
│  Action Menu     │
│  Start Page      │
└──────────────────┘
         │
    ┌────┼────┬────────┬────────┐
    │    │    │        │        │
    ▼    ▼    ▼        ▼        ▼
┌────────┐ ┌──────┐ ┌──────┐ ┌─────────┐
│Counter │ │ Logs │ │Accts │ │Settings │
└────────┘ └──────┘ └──────┘ └─────────┘
    │         │        │          │
    ▼         ▼        ▼          ▼
index.html  index   (coming   index.html
          .html#logs  soon)   #settings
```

## Admin Panel - Add Customer Flow

```
START: User enters customer name
  │
  ▼
┌─────────────────────┐
│ Click "Add to Queue"│
└─────────────────────┘
  │
  ▼
┌─────────────────────┐      ┌──────────────┐
│ Check max queue     │─────▶│ Max reached? │─── YES ──▶ Show error
└─────────────────────┘      └──────────────┘
  │ NO                              │
  ▼                                 │
┌─────────────────────┐            │
│ Increment counter   │            │
└─────────────────────┘            │
  │                                 │
  ▼                                 │
┌─────────────────────┐            │
│ Generate ticket:    │            │
│ Q0001, Q0002, etc.  │            │
└─────────────────────┘            │
  │                                 │
  ▼                                 │
┌─────────────────────┐            │
│ Insert to queue DB  │            │
│ status = 'waiting'  │            │
└─────────────────────┘            │
  │                                 │
  ▼                                 │
┌─────────────────────┐            │
│ Display ticket      │            │
│ for 3 seconds       │            │
└─────────────────────┘            │
  │                                 │
  ▼                                 │
┌─────────────────────┐            │
│ Update queue list   │◀───────────┘
│ Update statistics   │
└─────────────────────┘
  │
  ▼
END
```

## Call Next Customer Flow

```
START: User clicks "Call Next"
  │
  ▼
┌─────────────────────┐
│ Get first waiting   │
│ ticket from queue   │
└─────────────────────┘
  │
  ├─── No tickets? ──▶ Show "No customers in queue"
  │
  ▼ Has ticket
┌─────────────────────┐
│ Update status to    │
│ 'serving'           │
│ Set called_at time  │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Display on Admin:   │
│ • Ticket number     │
│ • Customer name     │
│ • Show Complete btn │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Notify Display      │
│ Monitor (IPC)       │
│ • Update NOW SERVING│
│ • Update Next 3     │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Update statistics   │
│ Update queue list   │
└─────────────────────┘
  │
  ▼
END
```

## Complete Customer Flow

```
START: User clicks "Complete"
  │
  ▼
┌─────────────────────┐
│ Update ticket:      │
│ status = 'completed'│
│ Set completed_at    │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Clear serving info  │
│ on Admin Panel      │
│ Hide Complete btn   │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Notify Display      │
│ Monitor (IPC)       │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Update statistics   │
│ Update queue list   │
└─────────────────────┘
  │
  ▼
END
```

## Batch Generation Flow

```
START: User enters count (e.g., 100)
  │
  ▼
┌─────────────────────┐      ┌──────────────┐
│ Validate count      │─────▶│ Invalid or   │─── YES ──▶ Show error
│ (1 to 2000)         │      │ > 2000?      │
└─────────────────────┘      └──────────────┘
  │ Valid                           │
  ▼                                 │
┌─────────────────────┐            │
│ Check max queue     │            │
│ limit               │            │
└─────────────────────┘            │
  │                                 │
  ├─── Truncate if needed          │
  │                                 │
  ▼                                 │
┌─────────────────────┐            │
│ Start transaction   │            │
└─────────────────────┘            │
  │                                 │
  ▼                                 │
┌─────────────────────┐            │
│ Loop: Generate      │            │
│ • Increment counter │            │
│ • Format number     │            │
│ • Add Q prefix?     │            │
│ • Insert to queue   │            │
└─────────────────────┘            │
  │                                 │
  ▼                                 │
┌─────────────────────┐            │
│ Commit transaction  │            │
│ Save database       │            │
└─────────────────────┘            │
  │                                 │
  ▼                                 │
┌─────────────────────┐            │
│ Display generated   │◀───────────┘
│ ticket numbers      │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Update queue list   │
│ Update statistics   │
│ Update settings     │
└─────────────────────┘
  │
  ▼
END
```

## Reset Counter Flow

```
START: User clicks "Reset Counter"
  │
  ▼
┌─────────────────────┐
│ Show confirmation   │
│ dialog              │
└─────────────────────┘
  │
  ├─── Cancel ────▶ END
  │
  ▼ Confirm
┌─────────────────────┐
│ Start transaction   │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Archive all tickets │
│ INSERT INTO         │
│ queue_archive       │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Clear queue table   │
│ DELETE FROM queue   │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Reset counter to 0  │
│ UPDATE settings     │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Commit transaction  │
│ Save database       │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Notify Display      │
│ Update UI           │
└─────────────────────┘
  │
  ▼
END
Next ticket = Q0001
History preserved in archive
```

## Full Reset Flow

```
START: User clicks "Full Reset"
  │
  ▼
┌─────────────────────┐
│ Show confirmation   │
│ "Clear ALL tickets" │
└─────────────────────┘
  │
  ├─── Cancel ────▶ END
  │
  ▼ Confirm
┌─────────────────────┐
│ Start transaction   │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ DELETE FROM queue   │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Reset counter to 0  │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Commit & Save       │
└─────────────────────┘
  │
  ▼
END
Fresh start, no history
```

## View Logs/History Flow

```
START: User clicks "History / Logs" or "View Logs / History"
  │
  ▼
┌─────────────────────┐
│ Open Logs Modal     │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Select Filters:     │
│ • Type: All/        │
│   Completed/Serving │
│ • Date (optional)   │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Fetch from DB:      │
│ • Query queue       │
│ • Query queue_archive│
│ • UNION results     │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Display logs:       │
│ • Ticket number     │
│ • Status            │
│ • Timestamp         │
└─────────────────────┘
  │
  ▼
User can refresh or change filters
```

## Display Monitor Update Flow

```
Every 2 seconds:
  │
  ▼
┌─────────────────────┐
│ Fetch current       │
│ serving ticket      │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Update NOW SERVING: │
│ • Ticket number     │
│ • Customer name     │
│ • Blink animation   │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Fetch next 3        │
│ waiting tickets     │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Update NEXT section │
│ Show next 3 numbers │
└─────────────────────┘
  │
  ▼
┌─────────────────────┐
│ Update clock        │
│ (every second)      │
└─────────────────────┘

Also updates when:
• IPC event 'queue-updated' received
• New ticket added
• Next called
• Current completed
```

## Database Schema

```
┌─────────────────────────────────────┐
│            queue (Active)            │
├─────────────────────────────────────┤
│ id                 INTEGER PK       │
│ name               TEXT             │
│ ticket_number      TEXT UNIQUE      │
│ status             TEXT             │
│                    ('waiting',      │
│                     'serving',      │
│                     'completed')    │
│ created_at         DATETIME         │
│ called_at          DATETIME         │
│ completed_at       DATETIME         │
└─────────────────────────────────────┘

┌─────────────────────────────────────┐
│       queue_archive (History)        │
├─────────────────────────────────────┤
│ id                 INTEGER PK       │
│ name               TEXT             │
│ ticket_number      TEXT             │
│ status             TEXT             │
│ created_at         DATETIME         │
│ called_at          DATETIME         │
│ completed_at       DATETIME         │
│ archived_at        DATETIME         │
└─────────────────────────────────────┘

┌─────────────────────────────────────┐
│            settings                  │
├─────────────────────────────────────┤
│ key                TEXT PK          │
│ value              TEXT             │
│                                      │
│ Keys:                                │
│ • ticket_counter   (INTEGER)        │
│ • max_queue_size   (INTEGER, -1=∞)  │
└─────────────────────────────────────┘
```

## User Navigation Map

```
                    ┌──────────────┐
                    │ Action Menu  │
                    │ (Start Page) │
                    └──────────────┘
                           │
        ┌──────────────────┼──────────────────┬────────────┐
        │                  │                  │            │
        ▼                  ▼                  ▼            ▼
  ┌──────────┐      ┌───────────┐     ┌──────────┐  ┌──────────┐
  │ Counter  │      │   Logs    │     │ Accounts │  │ Settings │
  └──────────┘      └───────────┘     └──────────┘  └──────────┘
        │                  │                  │            │
        ▼                  │                  │            │
  ┌──────────────────────────────────────────────────────────┐
  │                  Admin Panel (index.html)                 │
  ├──────────────────────────────────────────────────────────┤
  │ Top Nav: Counter | History/Logs | Accounts | Settings |  │
  │          Action Menu                                      │
  ├──────────────────────────────────────────────────────────┤
  │ • Add to Queue                                            │
  │ • Now Serving (Call Next, Complete)                       │
  │ • Waiting Queue List                                      │
  │ • Queue Settings (Max, Reset, Full Reset)                 │
  │ • Batch Generate Tickets                                  │
  │ • View Logs / History (Modal)                             │
  └──────────────────────────────────────────────────────────┘
                           │
                           ▼
                Back to Action Menu anytime
```

## Key Features Summary

### Ticket Management
- ✅ Sequential numbering (Q0001, Q0002, ...)
- ✅ Never repeats (until reset)
- ✅ Configurable max queue size
- ✅ Batch generation (1-2000 tickets)
- ✅ Custom prefix option

### Queue Operations
- ✅ Add individual customers
- ✅ Call next customer
- ✅ Complete current customer
- ✅ View waiting queue
- ✅ Real-time statistics

### Reset Options
- ✅ **Reset Counter**: Archives tickets, clears queue, restarts at Q0001
- ✅ **Full Reset**: Clears everything (no history)

### History & Logging
- ✅ Archive system preserves all tickets
- ✅ Filter by type (all/completed/serving)
- ✅ Filter by date
- ✅ View from both active queue and archive

### Display System
- ✅ Separate monitor window
- ✅ Shows NOW SERVING (large, blinking)
- ✅ Shows next 3 in queue
- ✅ Auto-updates every 2 seconds
- ✅ Real-time clock and date

### Navigation
- ✅ Action Menu start page
- ✅ Top navigation bar
- ✅ Quick access to all sections
- ✅ Deep linking support (#logs, #settings)
