import { EventAction, KeypadKey, KEYPAD_LAYOUT, LockStatus } from './doorLockEngine';

export interface ParsedSketchConfig {
  hasSetupAndLoop: boolean;
  detectedPin: string | null;
  lcdAddress: string | null;
  servoPin: string | null;
  redLedPin: string | null;
  greenLedPin: string | null;
  rowPins: string[];
  colPins: string[];
  usesWifiHttp: boolean;
  usesSerial: boolean;
  baudRate: number | null;
  unlockKeywords: string[];
  lockKeywords: string[];
  lineCount: number;
}

export interface SerialLineInterpretation {
  matched: boolean;
  status?: LockStatus;
  action?: EventAction;
  lcdLine1?: string;
  lcdLine2?: string;
  keypadChar?: KeypadKey;
  detail: string;
}

const VALID_KEYPAD_CHARS = new Set<string>(KEYPAD_LAYOUT.flat());

const DEFAULT_UNLOCK_KEYWORDS = [
  'unlocked',
  'door open',
  'door opened',
  'open door',
  'lock open',
  'access granted',
  'granted',
  'welcome',
  'pin correct',
  'correct pin',
  'valid pin',
  'pin accepted',
  'authorized',
  'servo: 90',
  'servo 90',
  'servo: 180',
];

const DEFAULT_LOCK_KEYWORDS = [
  'locked',
  'door closed',
  'auto-lock',
  'auto lock',
  'relocked',
  'relock',
  'enter pin',
  'system ready',
  'locking',
  'servo: 0',
  'servo 0',
];

const DEFAULT_DENIED_KEYWORDS = [
  'wrong pin',
  'invalid pin',
  'wrong password',
  'invalid password',
  'access denied',
  'incorrect',
  'denied',
  'try again',
];

function uniqueStrings(items: string[]): string[] {
  return Array.from(new Set(items.filter(Boolean)));
}

export function parseArduinoSketch(code: string): ParsedSketchConfig {
  const trimmed = code.trim();
  const lineCount = trimmed.length === 0 ? 0 : code.split(/\r?\n/).length;

  const hasSetupAndLoop =
    /\bvoid\s+setup\s*\(/.test(code) && /\bvoid\s+loop\s*\(/.test(code);

  // Detect PIN / Password variables
  let detectedPin: string | null = null;
  const pinPatterns = [
    /(?:String|char\s*\*?|const\s+char\s*\*?)\s+\w*(?:pin|pass(?:word)?|code)\w*(?:\[\s*\])?\s*=\s*"(\d{3,10})"/i,
    /#define\s+\w*(?:PIN|PASS(?:WORD)?|CODE)\w*\s+"?(\d{3,10})"?/i,
  ];
  for (const rx of pinPatterns) {
    const m = code.match(rx);
    if (m?.[1]) {
      detectedPin = m[1];
      break;
    }
  }

  // Detect LCD I2C address
  const lcdMatch = code.match(
    /LiquidCrystal_I2C\s+\w+\s*\(\s*(0x[0-9a-fA-F]+|\d+)/i
  );
  const lcdAddress = lcdMatch?.[1] ?? null;

  // Detect Servo pin
  let servoPin: string | null = null;
  const servoConstMatch = code.match(
    /(?:const\s+int|int|#define)\s+\w*servo\w*pin\w*\s*=?\s*(\d+|A\d+|D\d+|GPIO_NUM_\d+)/i
  );
  const servoAttachMatch = code.match(/\w*servo\w*\.attach\s*\(\s*([^,\)]+)/i);
  if (servoConstMatch?.[1]) {
    servoPin = servoConstMatch[1];
  } else if (servoAttachMatch?.[1]) {
    const arg = servoAttachMatch[1].trim();
    if (/^\d+$/.test(arg)) {
      servoPin = arg;
    } else {
      const varDecl = code.match(
        new RegExp(
          `(?:const\\s+int|int|#define)\\s+${arg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=?\\s*(\\d+)`,
          'i'
        )
      );
      servoPin = varDecl?.[1] ?? arg;
    }
  }

  // Detect Red & Green LED pins
  const redLedMatch = code.match(
    /(?:const\s+int|int|#define)\s+\w*red\w*(?:led)?\w*\s*=?\s*(\d+|A\d+|D\d+)/i
  );
  const greenLedMatch = code.match(
    /(?:const\s+int|int|#define)\s+\w*green\w*(?:led)?\w*\s*=?\s*(\d+|A\d+|D\d+)/i
  );

  // Detect Keypad row & col pins
  const rowMatch = code.match(/rowPins\s*\[\s*\w*\s*\]\s*=\s*\{([^}]+)\}/i);
  const colMatch = code.match(/colPins\s*\[\s*\w*\s*\]\s*=\s*\{([^}]+)\}/i);
  const rowPins = rowMatch?.[1]
    ? rowMatch[1].split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  const colPins = colMatch?.[1]
    ? colMatch[1].split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  // Detect Wi-Fi / HTTP vs Serial
  const usesWifiHttp =
    /WiFi\.h|HTTPClient\.h|ESP8266HTTPClient|http\.POST|WiFiClient/i.test(code);
  const usesSerial = /Serial\.(?:begin|print|println)/i.test(code);

  const baudMatch = code.match(/Serial\.begin\s*\(\s*(\d+)\s*\)/i);
  const baudRate = baudMatch?.[1] ? Number(baudMatch[1]) : null;

  // Scan string literals in Serial.print / lcd.print to auto-learn status phrases
  const stringLiterals = Array.from(code.matchAll(/"([^"\r\n]{2,40})"/g)).map(
    (m) => m[1]
  );

  const foundUnlock = stringLiterals.filter((lit) => {
    const low = lit.toLowerCase();
    return (
      low.includes('unlock') ||
      low.includes('granted') ||
      low.includes('door open') ||
      low.includes('welcome') ||
      low.includes('authorized')
    );
  });

  const foundLock = stringLiterals.filter((lit) => {
    const low = lit.toLowerCase();
    return (
      (low.includes('locked') && !low.includes('unlock')) ||
      low.includes('door closed') ||
      low.includes('enter pin')
    );
  });

  return {
    hasSetupAndLoop,
    detectedPin,
    lcdAddress,
    servoPin,
    redLedPin: redLedMatch?.[1] ?? null,
    greenLedPin: greenLedMatch?.[1] ?? null,
    rowPins,
    colPins,
    usesWifiHttp,
    usesSerial,
    baudRate,
    unlockKeywords: uniqueStrings([...foundUnlock, ...DEFAULT_UNLOCK_KEYWORDS]),
    lockKeywords: uniqueStrings([...foundLock, ...DEFAULT_LOCK_KEYWORDS]),
    lineCount,
  };
}

export function interpretEsp32SerialLine(
  line: string,
  customUnlockKeywords: string[] = [],
  customLockKeywords: string[] = []
): SerialLineInterpretation {
  const clean = line.trim();
  if (!clean) {
    return { matched: false, detail: 'Empty line' };
  }

  // Try JSON payload first (e.g., {"status":"UNLOCKED"})
  if (clean.startsWith('{') && clean.endsWith('}')) {
    try {
      const parsed = JSON.parse(clean) as Record<string, unknown>;
      const rawStatus =
        typeof parsed.status === 'string' ? parsed.status.toUpperCase() : '';
      if (rawStatus === 'UNLOCKED' || rawStatus === 'LOCKED') {
        return {
          matched: true,
          status: rawStatus,
          action: rawStatus,
          lcdLine1:
            typeof parsed.lcdLine1 === 'string'
              ? parsed.lcdLine1.slice(0, 16)
              : rawStatus === 'UNLOCKED'
                ? 'Access Granted!'
                : 'Enter PIN:',
          lcdLine2:
            typeof parsed.lcdLine2 === 'string'
              ? parsed.lcdLine2.slice(0, 16)
              : '',
          detail:
            typeof parsed.detail === 'string'
              ? parsed.detail
              : `ESP32 JSON: ${rawStatus}`,
        };
      }
    } catch {
      // Fall through to keyword matching
    }
  }

  const lower = clean.toLowerCase();

  // Check denied / wrong PIN first (so "Access Denied" doesn't match lock/unlock)
  if (DEFAULT_DENIED_KEYWORDS.some((kw) => lower.includes(kw))) {
    return {
      matched: true,
      status: 'LOCKED',
      action: 'DENIED',
      lcdLine1: 'Wrong PIN!',
      lcdLine2: 'Access Denied',
      detail: `ESP32: ${clean}`,
    };
  }

  // Check unlock keywords BEFORE lock keywords ("unlocked" contains "locked")
  const allUnlock = uniqueStrings([
    ...customUnlockKeywords.map((k) => k.toLowerCase()),
    ...DEFAULT_UNLOCK_KEYWORDS,
  ]);
  if (allUnlock.some((kw) => kw.length >= 3 && lower.includes(kw))) {
    return {
      matched: true,
      status: 'UNLOCKED',
      action: 'UNLOCKED',
      lcdLine1: 'Access Granted!',
      lcdLine2: clean.slice(0, 16),
      detail: `ESP32: ${clean}`,
    };
  }

  // Check lock keywords
  const allLock = uniqueStrings([
    ...customLockKeywords.map((k) => k.toLowerCase()),
    ...DEFAULT_LOCK_KEYWORDS,
  ]);
  if (allLock.some((kw) => kw.length >= 3 && lower.includes(kw))) {
    return {
      matched: true,
      status: 'LOCKED',
      action: 'LOCKED',
      lcdLine1: 'Enter PIN:',
      lcdLine2: '',
      detail: `ESP32: ${clean}`,
    };
  }

  // Check keypad digit/character echoes (e.g. "Key: 1", "Key pressed: *", or single digit "4")
  const keyMatch = clean.match(/^(?:key(?:\s+pressed)?|pressed|digit)\s*[:=]\s*([0-9A-D*#])$/i);
  if (keyMatch?.[1]) {
    const ch = keyMatch[1].toUpperCase();
    if (VALID_KEYPAD_CHARS.has(ch)) {
      return {
        matched: false,
        keypadChar: ch as KeypadKey,
        detail: `ESP32 Keypad: ${ch}`,
      };
    }
  }

  if (clean.length === 1 && VALID_KEYPAD_CHARS.has(clean.toUpperCase())) {
    return {
      matched: false,
      keypadChar: clean.toUpperCase() as KeypadKey,
      detail: `ESP32 Keypad: ${clean.toUpperCase()}`,
    };
  }

  return {
    matched: false,
    detail: clean,
  };
}
