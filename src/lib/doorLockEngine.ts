import { ParsedSketchConfig } from './arduinoSketchParser';

export type LockStatus = 'LOCKED' | 'UNLOCKED';

export type EventAction = 'UNLOCKED' | 'LOCKED' | 'DENIED' | 'LOCKOUT' | 'PIN_CHANGED' | 'AUTO_LOCKED';

export type EventSource = 'Keypad' | 'Web Console' | 'ESP32 Hardware' | 'Auto-Lock';

export interface AccessEvent {
  id: string;
  timestamp: string;
  action: EventAction;
  source: EventSource;
  detail: string;
  statusAfter: LockStatus;
}

export interface CustomArduinoSketch {
  code: string;
  updatedAt: string;
  parsed: ParsedSketchConfig;
}

export interface SerialLogEntry {
  id: string;
  timestamp: string;
  line: string;
  matchedStatus?: LockStatus;
}

export interface DoorLockSettings {
  configuredPin: string;
  autoLockSeconds: number; // 0 means manual lock only
  maxFailedAttempts: number;
  lockoutDurationSeconds: number;
  lcdBacklight: boolean;
}

export interface DoorLockState {
  status: LockStatus;
  pinInput: string;
  showPinDigits: boolean;
  lcdLine1: string;
  lcdLine2: string;
  redLedOn: boolean;
  greenLedOn: boolean;
  servoAngle: number; // 0 = locked, 90 = unlocked
  failedAttempts: number;
  lockoutUntilMs: number | null;
  unlockExpiresAtMs: number | null;
  lastUpdatedAt: string;
  lastSource: EventSource;
  esp32Connected: boolean;
  lastHeartbeatAt: string | null;
  customSketch: CustomArduinoSketch | null;
  serialLog: SerialLogEntry[];
  settings: DoorLockSettings;
  events: AccessEvent[];
}

export type KeypadKey =
  | '1' | '2' | '3' | 'A'
  | '4' | '5' | '6' | 'B'
  | '7' | '8' | '9' | 'C'
  | '*' | '0' | '#' | 'D';

export const KEYPAD_LAYOUT: KeypadKey[][] = [
  ['1', '2', '3', 'A'],
  ['4', '5', '6', 'B'],
  ['7', '8', '9', 'C'],
  ['*', '0', '#', 'D'],
];

export const DEFAULT_PIN = '1234';
export const MAX_PIN_LENGTH = 8;
export const MIN_PIN_LENGTH = 4;

export function formatLcdLine(text: string): string {
  return text.slice(0, 16).padEnd(16, ' ');
}

export function createInitialDoorLockState(nowMs: number = Date.now()): DoorLockState {
  const iso = new Date(nowMs).toISOString();
  return {
    status: 'LOCKED',
    pinInput: '',
    showPinDigits: false,
    lcdLine1: 'Enter PIN:',
    lcdLine2: '',
    redLedOn: true,
    greenLedOn: false,
    servoAngle: 0,
    failedAttempts: 0,
    lockoutUntilMs: null,
    unlockExpiresAtMs: null,
    lastUpdatedAt: iso,
    lastSource: 'ESP32 Hardware',
    esp32Connected: false,
    lastHeartbeatAt: null,
    customSketch: null,
    serialLog: [],
    settings: {
      configuredPin: DEFAULT_PIN,
      autoLockSeconds: 10,
      maxFailedAttempts: 3,
      lockoutDurationSeconds: 15,
      lcdBacklight: true,
    },
    events: [
      {
        id: `evt-boot-${nowMs}`,
        timestamp: iso,
        action: 'LOCKED',
        source: 'ESP32 Hardware',
        detail: 'System initialized in locked state (Servo 0°, Red LED active)',
        statusAfter: 'LOCKED',
      },
    ],
  };
}

function makeEvent(
  action: EventAction,
  source: EventSource,
  detail: string,
  statusAfter: LockStatus,
  nowMs: number
): AccessEvent {
  return {
    id: `evt-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date(nowMs).toISOString(),
    action,
    source,
    detail,
    statusAfter,
  };
}

function appendEvent(events: AccessEvent[], event: AccessEvent): AccessEvent[] {
  return [event, ...events].slice(0, 100);
}

export function isLockedOut(state: DoorLockState, nowMs: number): boolean {
  return state.lockoutUntilMs !== null && nowMs < state.lockoutUntilMs;
}

export function getRemainingLockoutSeconds(state: DoorLockState, nowMs: number): number {
  if (state.lockoutUntilMs === null || nowMs >= state.lockoutUntilMs) {
    return 0;
  }
  return Math.ceil((state.lockoutUntilMs - nowMs) / 1000);
}

export function getRemainingAutoLockSeconds(state: DoorLockState, nowMs: number): number | null {
  if (state.status !== 'UNLOCKED' || state.unlockExpiresAtMs === null) {
    return null;
  }
  const diff = Math.ceil((state.unlockExpiresAtMs - nowMs) / 1000);
  return Math.max(0, diff);
}

export function formatMaskedPin(pinInput: string, showDigits: boolean): string {
  if (!pinInput) return '';
  return showDigits ? pinInput : '*'.repeat(pinInput.length);
}

export function lockDoor(
  state: DoorLockState,
  source: EventSource,
  nowMs: number = Date.now(),
  detail?: string
): DoorLockState {
  const iso = new Date(nowMs).toISOString();
  const action: EventAction = source === 'Auto-Lock' ? 'AUTO_LOCKED' : 'LOCKED';
  const message =
    detail ??
    (source === 'Auto-Lock'
      ? 'Auto-lock timer expired; deadbolt engaged (Servo 0°)'
      : `Door locked via ${source} (Servo 0°)`);

  return {
    ...state,
    status: 'LOCKED',
    pinInput: '',
    lcdLine1: 'Enter PIN:',
    lcdLine2: '',
    redLedOn: true,
    greenLedOn: false,
    servoAngle: 0,
    unlockExpiresAtMs: null,
    lastUpdatedAt: iso,
    lastSource: source,
    events: appendEvent(
      state.events,
      makeEvent(action, source, message, 'LOCKED', nowMs)
    ),
  };
}

export function unlockDoorDirect(
  state: DoorLockState,
  source: EventSource,
  nowMs: number = Date.now(),
  detail?: string
): DoorLockState {
  const iso = new Date(nowMs).toISOString();
  const autoLockMs =
    state.settings.autoLockSeconds > 0
      ? nowMs + state.settings.autoLockSeconds * 1000
      : null;

  return {
    ...state,
    status: 'UNLOCKED',
    pinInput: '',
    lcdLine1: 'Access Granted!',
    lcdLine2:
      state.settings.autoLockSeconds > 0
        ? `Locks in ${state.settings.autoLockSeconds}s`
        : 'Door Unlocked',
    redLedOn: false,
    greenLedOn: true,
    servoAngle: 90,
    failedAttempts: 0,
    lockoutUntilMs: null,
    unlockExpiresAtMs: autoLockMs,
    lastUpdatedAt: iso,
    lastSource: source,
    events: appendEvent(
      state.events,
      makeEvent(
        'UNLOCKED',
        source,
        detail ?? `Door unlocked via ${source} (Servo 90°)`,
        'UNLOCKED',
        nowMs
      )
    ),
  };
}

export function verifyPinAndUnlock(
  state: DoorLockState,
  pin: string,
  source: EventSource,
  nowMs: number = Date.now()
): { nextState: DoorLockState; granted: boolean; reason?: string } {
  const iso = new Date(nowMs).toISOString();

  if (isLockedOut(state, nowMs)) {
    const remaining = getRemainingLockoutSeconds(state, nowMs);
    const nextState: DoorLockState = {
      ...state,
      pinInput: '',
      lcdLine1: 'Keypad Locked',
      lcdLine2: `Wait ${remaining}s`,
      lastUpdatedAt: iso,
    };
    return {
      nextState,
      granted: false,
      reason: `Locked out for ${remaining}s`,
    };
  }

  if (pin.length === 0) {
    return {
      nextState: {
        ...state,
        lcdLine1: 'Enter PIN:',
        lcdLine2: 'PIN required',
      },
      granted: false,
      reason: 'Empty PIN',
    };
  }

  if (pin === state.settings.configuredPin) {
    return {
      nextState: unlockDoorDirect(
        state,
        source,
        nowMs,
        `Valid PIN accepted via ${source} (Servo 90°)`
      ),
      granted: true,
    };
  }

  const newFailed = state.failedAttempts + 1;
  const reachedMax = newFailed >= state.settings.maxFailedAttempts;

  if (reachedMax) {
    const lockoutUntilMs = nowMs + state.settings.lockoutDurationSeconds * 1000;
    const nextState: DoorLockState = {
      ...state,
      status: 'LOCKED',
      pinInput: '',
      lcdLine1: 'Max Attempts!',
      lcdLine2: `Wait ${state.settings.lockoutDurationSeconds}s`,
      redLedOn: true,
      greenLedOn: false,
      servoAngle: 0,
      failedAttempts: newFailed,
      lockoutUntilMs,
      lastUpdatedAt: iso,
      lastSource: source,
      events: appendEvent(
        state.events,
        makeEvent(
          'LOCKOUT',
          source,
          `Keypad locked out for ${state.settings.lockoutDurationSeconds}s after ${newFailed} failed attempts`,
          'LOCKED',
          nowMs
        )
      ),
    };
    return {
      nextState,
      granted: false,
      reason: 'Max failed attempts reached',
    };
  }

  const remainingTries = state.settings.maxFailedAttempts - newFailed;
  const nextState: DoorLockState = {
    ...state,
    status: 'LOCKED',
    pinInput: '',
    lcdLine1: 'Wrong PIN!',
    lcdLine2: `${remainingTries} tries left`,
    redLedOn: true,
    greenLedOn: false,
    servoAngle: 0,
    failedAttempts: newFailed,
    lastUpdatedAt: iso,
    lastSource: source,
    events: appendEvent(
      state.events,
      makeEvent(
        'DENIED',
        source,
        `Invalid PIN attempt (${newFailed}/${state.settings.maxFailedAttempts})`,
        'LOCKED',
        nowMs
      )
    ),
  };

  return {
    nextState,
    granted: false,
    reason: 'Invalid PIN',
  };
}

export function handleKeypadPress(
  state: DoorLockState,
  key: KeypadKey,
  source: EventSource = 'Keypad',
  nowMs: number = Date.now()
): DoorLockState {
  // B toggles LCD backlight regardless of lock state
  if (key === 'B') {
    return {
      ...state,
      settings: {
        ...state.settings,
        lcdBacklight: !state.settings.lcdBacklight,
      },
    };
  }

  // D toggles masked vs visible PIN digits
  if (key === 'D') {
    const nextShow = !state.showPinDigits;
    return {
      ...state,
      showPinDigits: nextShow,
      lcdLine2:
        state.status === 'LOCKED' && state.pinInput.length > 0
          ? formatMaskedPin(state.pinInput, nextShow)
          : state.lcdLine2,
    };
  }

  // A immediately locks the door
  if (key === 'A') {
    if (state.status === 'UNLOCKED') {
      return lockDoor(state, source, nowMs, `Quick-locked via Keypad [A]`);
    }
    return {
      ...state,
      pinInput: '',
      lcdLine1: 'Enter PIN:',
      lcdLine2: '',
    };
  }

  // If currently locked out, show remaining cooldown
  if (isLockedOut(state, nowMs)) {
    const remaining = getRemainingLockoutSeconds(state, nowMs);
    return {
      ...state,
      pinInput: '',
      lcdLine1: 'Keypad Locked',
      lcdLine2: `Wait ${remaining}s`,
    };
  }

  // If unlocked and '#' is pressed, lock the door immediately
  if (state.status === 'UNLOCKED') {
    if (key === '#') {
      return lockDoor(state, source, nowMs, 'Door locked via Keypad [#]');
    }
    return state;
  }

  // C clears the entire input
  if (key === 'C') {
    return {
      ...state,
      pinInput: '',
      lcdLine1: 'Enter PIN:',
      lcdLine2: '',
    };
  }

  // '*' deletes last character (backspace)
  if (key === '*') {
    const trimmed = state.pinInput.slice(0, -1);
    return {
      ...state,
      pinInput: trimmed,
      lcdLine1: 'Enter PIN:',
      lcdLine2: formatMaskedPin(trimmed, state.showPinDigits),
    };
  }

  // '#' submits PIN
  if (key === '#') {
    return verifyPinAndUnlock(state, state.pinInput, source, nowMs).nextState;
  }

  // Numeric digits 0-9
  if (/^[0-9]$/.test(key)) {
    if (state.pinInput.length >= MAX_PIN_LENGTH) {
      return state;
    }
    const nextInput = state.pinInput + key;
    return {
      ...state,
      pinInput: nextInput,
      lcdLine1: 'Enter PIN:',
      lcdLine2: formatMaskedPin(nextInput, state.showPinDigits),
    };
  }

  return state;
}

export function tickTimers(state: DoorLockState, nowMs: number = Date.now()): DoorLockState {
  let next = state;

  // Check lockout expiry
  if (next.lockoutUntilMs !== null) {
    if (nowMs >= next.lockoutUntilMs) {
      next = {
        ...next,
        lockoutUntilMs: null,
        failedAttempts: 0,
        lcdLine1: next.status === 'LOCKED' ? 'Enter PIN:' : next.lcdLine1,
        lcdLine2: next.status === 'LOCKED' ? '' : next.lcdLine2,
      };
    } else {
      const rem = getRemainingLockoutSeconds(next, nowMs);
      const expectedLine2 = `Wait ${rem}s`;
      if (next.lcdLine2 !== expectedLine2) {
        next = {
          ...next,
          lcdLine1: 'Keypad Locked',
          lcdLine2: expectedLine2,
        };
      }
    }
  }

  // Check auto-lock expiry
  if (next.status === 'UNLOCKED' && next.unlockExpiresAtMs !== null) {
    if (nowMs >= next.unlockExpiresAtMs) {
      next = lockDoor(next, 'Auto-Lock', nowMs);
    } else {
      const rem = getRemainingAutoLockSeconds(next, nowMs);
      const expectedLine2 = `Locks in ${rem}s`;
      if (next.lcdLine2 !== expectedLine2) {
        next = {
          ...next,
          lcdLine2: expectedLine2,
        };
      }
    }
  }

  return next;
}

export function updateDoorSettings(
  state: DoorLockState,
  patch: Partial<DoorLockSettings>,
  nowMs: number = Date.now()
): { nextState: DoorLockState; error?: string } {
  const nextPin = patch.configuredPin ?? state.settings.configuredPin;
  if (!/^\d{4,8}$/.test(nextPin)) {
    return {
      nextState: state,
      error: 'PIN must be 4 to 8 numeric digits (0-9).',
    };
  }

  const autoLockSeconds = patch.autoLockSeconds ?? state.settings.autoLockSeconds;
  if (autoLockSeconds < 0 || autoLockSeconds > 300) {
    return {
      nextState: state,
      error: 'Auto-lock timer must be between 0 and 300 seconds.',
    };
  }

  const maxFailedAttempts = patch.maxFailedAttempts ?? state.settings.maxFailedAttempts;
  if (maxFailedAttempts < 1 || maxFailedAttempts > 10) {
    return {
      nextState: state,
      error: 'Max failed attempts must be between 1 and 10.',
    };
  }

  const lockoutDurationSeconds =
    patch.lockoutDurationSeconds ?? state.settings.lockoutDurationSeconds;
  if (lockoutDurationSeconds < 5 || lockoutDurationSeconds > 300) {
    return {
      nextState: state,
      error: 'Lockout duration must be between 5 and 300 seconds.',
    };
  }

  const pinChanged = nextPin !== state.settings.configuredPin;
  const nextSettings: DoorLockSettings = {
    ...state.settings,
    ...patch,
    configuredPin: nextPin,
    autoLockSeconds,
    maxFailedAttempts,
    lockoutDurationSeconds,
  };

  let unlockExpiresAtMs = state.unlockExpiresAtMs;
  if (state.status === 'UNLOCKED') {
    unlockExpiresAtMs =
      autoLockSeconds > 0 ? nowMs + autoLockSeconds * 1000 : null;
  }

  const events = pinChanged
    ? appendEvent(
        state.events,
        makeEvent(
          'PIN_CHANGED',
          'Web Console',
          `Access PIN updated (${nextPin.length} digits)`,
          state.status,
          nowMs
        )
      )
    : state.events;

  return {
    nextState: {
      ...state,
      settings: nextSettings,
      unlockExpiresAtMs,
      lastUpdatedAt: new Date(nowMs).toISOString(),
      events,
    },
  };
}
