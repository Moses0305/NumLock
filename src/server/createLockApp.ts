import express from 'express';
import fs from 'fs';
import path from 'path';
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
} from '../lib/doorLockEngine';
import {
  interpretEsp32SerialLine,
  parseArduinoSketch,
} from '../lib/arduinoSketchParser';

const VALID_KEYS = new Set<string>(KEYPAD_LAYOUT.flat());

function resolveDataDir(): string {
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    return '/tmp/numlock-data';
  }
  return path.resolve(process.cwd(), '.data');
}

export function createLockApp(options: { enableBackgroundTimers?: boolean } = {}) {
  const DATA_DIR = resolveDataDir();
  const STATE_FILE = path.join(DATA_DIR, 'door-lock-state.json');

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

  function refreshTimers(): void {
    const next = tickTimers(doorState, Date.now());
    if (next !== doorState) {
      commitState(next);
    }
  }

  if (options.enableBackgroundTimers) {
    setInterval(() => {
      refreshTimers();
    }, 500);
  }

  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    refreshTimers();
    res.json({ ok: true, status: doorState.status });
  });

  app.get('/api/lock/state', (_req, res) => {
    refreshTimers();
    res.json(sanitizePublicState(doorState));
  });

  app.get('/api/lock/stream', (req, res) => {
    refreshTimers();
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

  app.post('/api/lock/keypad', (req, res) => {
    refreshTimers();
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

  app.post('/api/lock/toggle', (req, res) => {
    refreshTimers();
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

  app.post('/api/lock/settings', (req, res) => {
    refreshTimers();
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

  app.post('/api/lock/reset-log', (_req, res) => {
    refreshTimers();
    const next: DoorLockState = {
      ...doorState,
      events: [],
    };
    commitState(next);
    res.json(sanitizePublicState(doorState));
  });

  app.post('/api/esp32/sync', (req, res) => {
    refreshTimers();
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
    const defaultAngle = isUnlocked
      ? (doorState.customSketch?.parsed.unlockedServoAngle ?? 90)
      : (doorState.customSketch?.parsed.lockedServoAngle ?? 0);
    const autoLockMs =
      isUnlocked && doorState.settings.autoLockSeconds > 0
        ? now + doorState.settings.autoLockSeconds * 1000
        : null;

    const next: DoorLockState = {
      ...doorState,
      status: incomingStatus,
      pinInput: '',
      redLedOn: typeof body.redLedOn === 'boolean' ? body.redLedOn : !isUnlocked,
      greenLedOn: typeof body.greenLedOn === 'boolean' ? body.greenLedOn : isUnlocked,
      servoAngle: typeof body.servoAngle === 'number' ? body.servoAngle : defaultAngle,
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
            ? doorState.settings.autoLockSeconds > 0
              ? `Locks in ${doorState.settings.autoLockSeconds}s`
              : 'Door Unlocked'
            : '',
      failedAttempts: isUnlocked ? 0 : doorState.failedAttempts,
      lockoutUntilMs: isUnlocked ? null : doorState.lockoutUntilMs,
      unlockExpiresAtMs: autoLockMs,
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

  app.post('/api/esp32/heartbeat', (_req, res) => {
    refreshTimers();
    const iso = new Date().toISOString();
    const next: DoorLockState = {
      ...doorState,
      esp32Connected: true,
      lastHeartbeatAt: iso,
    };
    commitState(next);
    res.json(sanitizePublicState(doorState));
  });

  app.post('/api/esp32/disconnect', (_req, res) => {
    refreshTimers();
    const next: DoorLockState = {
      ...doorState,
      esp32Connected: false,
      lastHeartbeatAt: null,
    };
    commitState(next);
    res.json(sanitizePublicState(doorState));
  });

  app.post('/api/sketch/save', (req, res) => {
    refreshTimers();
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
        ...nextSettings,
        configuredPin: parsed.detectedPin,
      };
    }
    if (
      parsed.detectedAutoLockSeconds !== null &&
      parsed.detectedAutoLockSeconds >= 1 &&
      parsed.detectedAutoLockSeconds <= 300
    ) {
      nextSettings = {
        ...nextSettings,
        autoLockSeconds: parsed.detectedAutoLockSeconds,
      };
    }

    const next: DoorLockState = {
      ...doorState,
      customSketch: {
        code,
        updatedAt: iso,
        parsed,
      },
      servoAngle:
        doorState.status === 'UNLOCKED'
          ? parsed.unlockedServoAngle
          : parsed.lockedServoAngle,
      settings: nextSettings,
      lastUpdatedAt: iso,
    };

    commitState(next);
    res.json(sanitizePublicState(doorState));
  });

  app.post('/api/sketch/clear', (_req, res) => {
    refreshTimers();
    const next: DoorLockState = {
      ...doorState,
      customSketch: null,
      lastUpdatedAt: new Date().toISOString(),
    };
    commitState(next);
    res.json(sanitizePublicState(doorState));
  });

  app.post('/api/esp32/serial-line', (req, res) => {
    refreshTimers();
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
    const nextSettings =
      interpreted.detectedPin && /^\d{4,8}$/.test(interpreted.detectedPin)
        ? { ...doorState.settings, configuredPin: interpreted.detectedPin }
        : doorState.settings;

    if (!interpreted.matched || !interpreted.status) {
      if (interpreted.keypadChar) {
        const afterKey = handleKeypadPress(
          { ...doorState, settings: nextSettings },
          interpreted.keypadChar,
          'ESP32 Hardware',
          now
        );
        const next: DoorLockState = {
          ...afterKey,
          esp32Connected: true,
          lastHeartbeatAt: iso,
          serialLog: nextSerialLog,
        };
        commitState(next);
        res.json(sanitizePublicState(doorState));
        return;
      }

      const next: DoorLockState = {
        ...doorState,
        settings: nextSettings,
        esp32Connected: true,
        lastHeartbeatAt: iso,
        serialLog: nextSerialLog,
      };
      commitState(next);
      res.json(sanitizePublicState(doorState));
      return;
    }

    const isUnlocked = interpreted.status === 'UNLOCKED';
    const fallbackAngle = isUnlocked
      ? (doorState.customSketch?.parsed.unlockedServoAngle ?? 90)
      : (doorState.customSketch?.parsed.lockedServoAngle ?? 0);
    const autoLockMs =
      isUnlocked && nextSettings.autoLockSeconds > 0
        ? now + nextSettings.autoLockSeconds * 1000
        : null;

    const next: DoorLockState = {
      ...doorState,
      status: interpreted.status,
      pinInput: '',
      redLedOn: interpreted.redLedOn ?? !isUnlocked,
      greenLedOn: interpreted.greenLedOn ?? isUnlocked,
      servoAngle: interpreted.servoAngle ?? fallbackAngle,
      lcdLine1: interpreted.lcdLine1 ?? (isUnlocked ? 'Access Granted!' : 'Enter PIN:'),
      lcdLine2:
        interpreted.lcdLine2 ??
        (isUnlocked
          ? nextSettings.autoLockSeconds > 0
            ? `Locks in ${nextSettings.autoLockSeconds}s`
            : 'Door Unlocked'
          : ''),
      failedAttempts: isUnlocked
        ? 0
        : interpreted.action === 'DENIED'
          ? doorState.failedAttempts + 1
          : doorState.failedAttempts,
      lockoutUntilMs: isUnlocked ? null : doorState.lockoutUntilMs,
      unlockExpiresAtMs: autoLockMs,
      settings: nextSettings,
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

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const message = err instanceof Error ? err.message : 'Request failed';
      res.status(500).json({ error: message });
    }
  );

  return app;
}
