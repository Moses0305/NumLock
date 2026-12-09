import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  createInitialDoorLockState,
  DoorLockState,
  EventAction,
  EventSource,
  handleKeypadPress,
  KeypadKey,
  KEYPAD_LAYOUT,
  lockDoor,
  LockStatus,
  tickTimers,
  unlockDoorDirect,
  updateDoorSettings,
} from './src/lib/doorLockEngine.ts';
import {
  interpretEsp32SerialLine,
  parseArduinoSketch,
} from './src/lib/arduinoSketchParser.ts';

const PORT = 3000;
const DATA_DIR = path.resolve(process.cwd(), '.data');
const STATE_FILE = path.join(DATA_DIR, 'door-lock-state.json');

const VALID_KEYS = new Set<string>(KEYPAD_LAYOUT.flat());

function loadPersistedState(): DoorLockState {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as DoorLockState;
      if (parsed && (parsed.status === 'LOCKED' || parsed.status === 'UNLOCKED') && parsed.settings) {
        const normalized: DoorLockState = {
          ...parsed,
          customSketch: parsed.customSketch ?? null,
          serialLog: Array.isArray(parsed.serialLog) ? parsed.serialLog : [],
        };
        return tickTimers(normalized, Date.now());
      }
    }
  } catch (err) {
    console.warn('Could not load persisted lock state, initializing fresh state:', err);
  }
  return createInitialDoorLockState(Date.now());
}

function savePersistedState(state: DoorLockState): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Failed to persist door lock state:', err);
  }
}

let doorState: DoorLockState = loadPersistedState();
const sseClients = new Set<express.Response>();

function sanitizePublicState(state: DoorLockState): DoorLockState {
  // Keep esp32Connected fresh: true if heartbeat within last 20s
  const heartbeatFresh =
    state.lastHeartbeatAt !== null &&
    Date.now() - Date.parse(state.lastHeartbeatAt) < 20_000;

  return {
    ...state,
    esp32Connected: heartbeatFresh,
  };
}

function broadcastState(): void {
  const payload = `data: ${JSON.stringify(sanitizePublicState(doorState))}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function commitState(next: DoorLockState): void {
  doorState = next;
  savePersistedState(doorState);
  broadcastState();
}

// Background timer loop for auto-lock and lockout countdowns
setInterval(() => {
  const now = Date.now();
  const next = tickTimers(doorState, now);
  if (next !== doorState) {
    commitState(next);
  }
}, 500);

async function startServer() {
  const app = express();
  app.use(express.json());

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, status: doorState.status });
  });

  // Get current door lock state (used by UI and ESP32 polling)
  app.get('/api/lock/state', (_req, res) => {
    const next = tickTimers(doorState, Date.now());
    if (next !== doorState) {
      commitState(next);
    }
    res.json(sanitizePublicState(doorState));
  });

  // Server-Sent Events stream for instant UI updates
  app.get('/api/lock/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    sseClients.add(res);
    res.write(`data: ${JSON.stringify(sanitizePublicState(doorState))}\n\n`);

    const keepAlive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 15_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  // Simulate or process keypad press
  app.post('/api/lock/keypad', (req, res) => {
    const { key, source } = req.body ?? {};
    if (typeof key !== 'string' || !VALID_KEYS.has(key)) {
      res.status(400).json({ error: 'Invalid keypad key.' });
      return;
    }
    const eventSource: EventSource =
      source === 'ESP32 Hardware' || source === 'Web Console' ? source : 'Keypad';

    const next = handleKeypadPress(doorState, key as KeypadKey, eventSource, Date.now());
    commitState(next);
    res.json(sanitizePublicState(doorState));
  });

  // Direct Lock / Unlock command from Web Console
  app.post('/api/lock/toggle', (req, res) => {
    const { action, source } = req.body ?? {};
    const eventSource: EventSource =
      source === 'ESP32 Hardware' ? 'ESP32 Hardware' : 'Web Console';

    if (action === 'LOCK') {
      const next = lockDoor(doorState, eventSource, Date.now());
      commitState(next);
      res.json(sanitizePublicState(doorState));
      return;
    }

    if (action === 'UNLOCK') {
      const next = unlockDoorDirect(doorState, eventSource, Date.now());
      commitState(next);
      res.json(sanitizePublicState(doorState));
      return;
    }

    res.status(400).json({ error: 'Action must be LOCK or UNLOCK.' });
  });

  // Update lock settings (PIN, auto-lock timer, lockout rules)
  app.post('/api/lock/settings', (req, res) => {
    const body = req.body ?? {};
    const patch: Record<string, unknown> = {};
    if (typeof body.configuredPin === 'string') patch.configuredPin = body.configuredPin;
    if (typeof body.autoLockSeconds === 'number') patch.autoLockSeconds = body.autoLockSeconds;
    if (typeof body.maxFailedAttempts === 'number') patch.maxFailedAttempts = body.maxFailedAttempts;
    if (typeof body.lockoutDurationSeconds === 'number') {
      patch.lockoutDurationSeconds = body.lockoutDurationSeconds;
    }
    if (typeof body.lcdBacklight === 'boolean') patch.lcdBacklight = body.lcdBacklight;

    const result = updateDoorSettings(doorState, patch, Date.now());
    if (result.error) {
      res.status(400).json({ error: result.error });
      return;
    }

    commitState(result.nextState);
    res.json(sanitizePublicState(doorState));
  });

  // Clear access log events
  app.post('/api/lock/reset-log', (_req, res) => {
    const next: DoorLockState = {
      ...doorState,
      events: [],
    };
    commitState(next);
    res.json(sanitizePublicState(doorState));
  });

  // Physical ESP32 Hardware Sync Endpoint
  app.post('/api/esp32/sync', (req, res) => {
    const now = Date.now();
    const iso = new Date(now).toISOString();
    const body = req.body ?? {};
    const incomingStatus: LockStatus | undefined =
      body.status === 'UNLOCKED' || body.status === 'LOCKED' ? body.status : undefined;

    if (!incomingStatus) {
      res.status(400).json({ error: 'status must be LOCKED or UNLOCKED' });
      return;
    }

    const action: EventAction =
      body.action === 'DENIED' ||
      body.action === 'LOCKOUT' ||
      body.action === 'AUTO_LOCKED' ||
      body.action === 'UNLOCKED' ||
      body.action === 'LOCKED'
        ? body.action
        : incomingStatus;

    const detail =
      typeof body.detail === 'string' && body.detail.trim().length > 0
        ? body.detail.trim().slice(0, 140)
        : `ESP32 reported ${incomingStatus} state`;

    const isUnlocked = incomingStatus === 'UNLOCKED';
    const next: DoorLockState = {
      ...doorState,
      status: incomingStatus,
      pinInput: '',
      redLedOn: typeof body.redLedOn === 'boolean' ? body.redLedOn : !isUnlocked,
      greenLedOn: typeof body.greenLedOn === 'boolean' ? body.greenLedOn : isUnlocked,
      servoAngle: typeof body.servoAngle === 'number' ? body.servoAngle : isUnlocked ? 90 : 0,
      lcdLine1:
        typeof body.lcdLine1 === 'string'
          ? body.lcdLine1.slice(0, 16)
          : isUnlocked
            ? 'Access Granted!'
            : 'Enter PIN:',
      lcdLine2:
        typeof body.lcdLine2 === 'string'
          ? body.lcdLine2.slice(0, 16)
          : isUnlocked
            ? 'Door Unlocked'
            : '',
      unlockExpiresAtMs:
        isUnlocked && doorState.settings.autoLockSeconds > 0
          ? now + doorState.settings.autoLockSeconds * 1000
          : null,
      lastUpdatedAt: iso,
      lastSource: 'ESP32 Hardware',
      esp32Connected: true,
      lastHeartbeatAt: iso,
      events: [
        {
          id: `evt-esp32-${now}`,
          timestamp: iso,
          action,
          source: 'ESP32 Hardware' as EventSource,
          detail,
          statusAfter: incomingStatus,
        },
        ...doorState.events,
      ].slice(0, 100),
    };

    commitState(next);
    res.json(sanitizePublicState(doorState));
  });

  // Save & parse user's existing Arduino/ESP32 sketch
  app.post('/api/sketch/save', (req, res) => {
    const code = req.body?.code;
    if (typeof code !== 'string' || code.trim().length === 0) {
      res.status(400).json({ error: 'Please paste your Arduino/ESP32 sketch code before saving.' });
      return;
    }

    const now = Date.now();
    const iso = new Date(now).toISOString();
    const parsed = parseArduinoSketch(code);

    let nextSettings = doorState.settings;
    if (parsed.detectedPin && /^\d{4,8}$/.test(parsed.detectedPin)) {
      nextSettings = {
        ...doorState.settings,
        configuredPin: parsed.detectedPin,
      };
    }

    const next: DoorLockState = {
      ...doorState,
      customSketch: {
        code,
        updatedAt: iso,
        parsed,
      },
      settings: nextSettings,
      lastUpdatedAt: iso,
    };

    commitState(next);
    res.json(sanitizePublicState(doorState));
  });

  // Clear saved custom Arduino sketch
  app.post('/api/sketch/clear', (_req, res) => {
    const next: DoorLockState = {
      ...doorState,
      customSketch: null,
      lastUpdatedAt: new Date().toISOString(),
    };
    commitState(next);
    res.json(sanitizePublicState(doorState));
  });

  // Process incoming Serial monitor line (from USB Web Serial or test feed)
  app.post('/api/esp32/serial-line', (req, res) => {
    const rawLine = req.body?.line;
    if (typeof rawLine !== 'string' || rawLine.trim().length === 0) {
      res.status(400).json({ error: 'Serial line cannot be empty.' });
      return;
    }

    const now = Date.now();
    const iso = new Date(now).toISOString();
    const cleanLine = rawLine.trim().slice(0, 200);
    const unlockKws = doorState.customSketch?.parsed.unlockKeywords ?? [];
    const lockKws = doorState.customSketch?.parsed.lockKeywords ?? [];

    const interpreted = interpretEsp32SerialLine(cleanLine, unlockKws, lockKws);

    const serialEntry = {
      id: `ser-${now}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: iso,
      line: cleanLine,
      matchedStatus: interpreted.matched ? interpreted.status : undefined,
    };

    const nextSerialLog = [serialEntry, ...doorState.serialLog].slice(0, 40);

    if (!interpreted.matched || !interpreted.status) {
      const next: DoorLockState = {
        ...doorState,
        esp32Connected: true,
        lastHeartbeatAt: iso,
        serialLog: nextSerialLog,
      };
      commitState(next);
      res.json(sanitizePublicState(doorState));
      return;
    }

    const isUnlocked = interpreted.status === 'UNLOCKED';
    const next: DoorLockState = {
      ...doorState,
      status: interpreted.status,
      pinInput: '',
      redLedOn: !isUnlocked,
      greenLedOn: isUnlocked,
      servoAngle: isUnlocked ? 90 : 0,
      lcdLine1: interpreted.lcdLine1 ?? (isUnlocked ? 'Access Granted!' : 'Enter PIN:'),
      lcdLine2: interpreted.lcdLine2 ?? '',
      unlockExpiresAtMs:
        isUnlocked && doorState.settings.autoLockSeconds > 0
          ? now + doorState.settings.autoLockSeconds * 1000
          : null,
      lastUpdatedAt: iso,
      lastSource: 'ESP32 Hardware',
      esp32Connected: true,
      lastHeartbeatAt: iso,
      serialLog: nextSerialLog,
      events: [
        {
          id: `evt-serial-${now}`,
          timestamp: iso,
          action: interpreted.action ?? interpreted.status,
          source: 'ESP32 Hardware' as EventSource,
          detail: interpreted.detail,
          statusAfter: interpreted.status,
        },
        ...doorState.events,
      ].slice(0, 100),
    };

    commitState(next);
    res.json(sanitizePublicState(doorState));
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ESP32 Door Lock server listening on http://localhost:${PORT}`);
  });
}

startServer();
