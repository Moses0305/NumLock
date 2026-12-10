import { EventAction, KeypadKey, KEYPAD_LAYOUT, LockStatus } from './doorLockEngine';

export interface ParsedSketchConfig {
  hasSetupAndLoop: boolean;
  boardType: 'ESP32' | 'Arduino Uno' | 'Unknown';
  detectedPin: string | null;
  detectedAutoLockSeconds: number | null;
  lcdAddress: string | null;
  servoPin: string | null;
  redLedPin: string | null;
  greenLedPin: string | null;
  buzzerPin: string | null;
  relayPin: string | null;
  unlockedServoAngle: number;
  lockedServoAngle: number;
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
  servoAngle?: number;
  redLedOn?: boolean;
  greenLedOn?: boolean;
  detectedPin?: string;
  detail: string;
}

export function describeUsbDevice(info?: {
  usbVendorId?: number;
  usbProductId?: number;
}): string {
  if (!info || typeof info.usbVendorId !== 'number') {
    return 'USB Serial Device';
  }
  switch (info.usbVendorId) {
    case 0x10c4:
      return 'ESP32 (CP210x USB-UART)';
    case 0x1a86:
      return 'ESP32 / Arduino (CH340 USB)';
    case 0x303a:
      return 'ESP32 (Native USB CDC)';
    case 0x0403:
      return 'ESP32 / Arduino (FTDI USB)';
    case 0x2341:
    case 0x2a03:
      return 'Arduino Uno / AVR USB';
    default:
      return `USB Serial (0x${info.usbVendorId.toString(16).toUpperCase()})`;
  }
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
  'servo 180',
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

function resolvePinDeclaration(code: string, rawToken: string): string {
  const token = rawToken.trim();
  if (/^(?:\d+|A\d+|D\d+|GPIO_NUM_\d+)$/i.test(token)) {
    return token;
  }
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const decl = code.match(
    new RegExp(
      `(?:const\\s+)?(?:int|byte|uint8_t|#define)\\s+${escaped}\\s*=?\\s*(\\d+|A\\d+|D\\d+|GPIO_NUM_\\d+)`,
      'i'
    )
  );
  return decl?.[1] ?? token;
}

export function parseArduinoSketch(code: string): ParsedSketchConfig {
  const trimmed = code.trim();
  const lineCount = trimmed.length === 0 ? 0 : code.split(/\r?\n/).length;

  const hasSetupAndLoop =
    /\bvoid\s+setup\s*\(/.test(code) && /\bvoid\s+loop\s*\(/.test(code);

  // Detect board type (ESP32 vs Arduino Uno)
  let boardType: ParsedSketchConfig['boardType'] = 'Unknown';
  if (/WiFi\.h|ESP32Servo|GPIO_NUM_|esp_|\bESP32\b/i.test(code)) {
    boardType = 'ESP32';
  } else if (/LiquidCrystal_I2C|<Servo\.h>|Arduino\s*Uno|\bA[0-5]\b/i.test(code)) {
    boardType = 'Arduino Uno';
  }

  // Detect PIN / Password variables
  let detectedPin: string | null = null;
  const pinPatterns = [
    /(?:String|char\s*\*?|const\s+char\s*\*?)\s+\w*(?:pin|pass(?:word)?|code|secret)\w*(?:\[\s*\d*\s*\])?\s*=\s*"(\d{3,10})"/i,
    /#define\s+\w*(?:PIN|PASS(?:WORD)?|CODE)\w*\s+"?(\d{3,10})"?/i,
    /strcmp\s*\(\s*\w+\s*,\s*"(\d{3,10})"\s*\)/i,
  ];
  for (const rx of pinPatterns) {
    const m = code.match(rx);
    if (m?.[1]) {
      detectedPin = m[1];
      break;
    }
  }

  // Detect auto-lock duration (explicit constant or unlock delay(ms))
  let detectedAutoLockSeconds: number | null = null;
  const autoLockConstMatch = code.match(
    /(?:AUTO_LOCK|UNLOCK_DURATION|OPEN_TIME|LOCK_DELAY)\w*\s*=?\s*(\d+)(?:UL)?/i
  );
  if (autoLockConstMatch?.[1]) {
    const rawVal = Number(autoLockConstMatch[1]);
    if (Number.isFinite(rawVal) && rawVal > 0) {
      const sec = rawVal >= 1000 ? Math.round(rawVal / 1000) : rawVal;
      if (sec >= 1 && sec <= 300) {
        detectedAutoLockSeconds = sec;
      }
    }
  } else {
    // Check for delay(3000..30000) following servo.write(90/180) or unlock phrase
    const unlockDelayMatch = code.match(
      /(?:write\s*\(\s*(?:90|180)\s*\)|unlocked|granted)[\s\S]{0,220}?\bdelay\s*\(\s*(\d{4,6})\s*\)/i
    );
    if (unlockDelayMatch?.[1]) {
      const sec = Math.round(Number(unlockDelayMatch[1]) / 1000);
      if (sec >= 1 && sec <= 300) {
        detectedAutoLockSeconds = sec;
      }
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
    /(?:(?:const\s+)?(?:int|byte|uint8_t)|#define)\s+\w*servo\w*pin\w*\s*=?\s*(\d+|A\d+|D\d+|GPIO_NUM_\d+)/i
  );
  const servoAttachMatch = code.match(/\w*servo\w*\.attach\s*\(\s*([^,\)]+)/i);
  if (servoConstMatch?.[1]) {
    servoPin = servoConstMatch[1];
  } else if (servoAttachMatch?.[1]) {
    servoPin = resolvePinDeclaration(code, servoAttachMatch[1]);
  }

  // Detect Servo angles (e.g. 90 vs 180)
  const writeAngles = Array.from(code.matchAll(/\.write\s*\(\s*(\d{1,3})\s*\)/g))
    .map((m) => Number(m[1]))
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= 180);
  const unlockedServoAngle = writeAngles.includes(180)
    ? 180
    : writeAngles.find((a) => a >= 45) ?? 90;
  const lockedServoAngle = writeAngles.includes(0)
    ? 0
    : writeAngles.find((a) => a < 45) ?? 0;

  // Detect Red LED, Green LED, Buzzer, and Relay pins
  const redLedMatch = code.match(
    /(?:(?:const\s+)?(?:int|byte|uint8_t)|#define)\s+\w*red\w*(?:led)?\w*\s*=?\s*(\d+|A\d+|D\d+)/i
  );
  const greenLedMatch = code.match(
    /(?:(?:const\s+)?(?:int|byte|uint8_t)|#define)\s+\w*green\w*(?:led)?\w*\s*=?\s*(\d+|A\d+|D\d+)/i
  );
  const buzzerMatch = code.match(
    /(?:(?:const\s+)?(?:int|byte|uint8_t)|#define)\s+\w*(?:buzzer|buzz|piezo|tone)\w*\s*=?\s*(\d+|A\d+|D\d+)/i
  );
  const relayMatch = code.match(
    /(?:(?:const\s+)?(?:int|byte|uint8_t)|#define)\s+\w*(?:relay|solenoid|lockPin)\w*\s*=?\s*(\d+|A\d+|D\d+)/i
  );

  // Detect Keypad row & col pins
  const rowMatch = code.match(/\w*row(?:Pins|s)?\s*\[\s*\w*\s*\]\s*=\s*\{([^}]+)\}/i);
  const colMatch = code.match(/\w*col(?:Pins|s)?\s*\[\s*\w*\s*\]\s*=\s*\{([^}]+)\}/i);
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
    boardType,
    detectedPin,
    detectedAutoLockSeconds,
    lcdAddress,
    servoPin,
    redLedPin: redLedMatch?.[1] ?? null,
    greenLedPin: greenLedMatch?.[1] ?? null,
    buzzerPin: buzzerMatch?.[1] ?? null,
    relayPin: relayMatch?.[1] ?? null,
    unlockedServoAngle,
    lockedServoAngle,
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

  // Try JSON payload first (e.g., {"status":"UNLOCKED","servoAngle":90,"pin":"4321"})
  if (clean.startsWith('{') && clean.endsWith('}')) {
    try {
      const parsed = JSON.parse(clean) as Record<string, unknown>;
      const rawStatus =
        typeof parsed.status === 'string' ? parsed.status.toUpperCase() : '';
      const servoAngle =
        typeof parsed.servoAngle === 'number' ? parsed.servoAngle : undefined;
      const detectedPin =
        typeof parsed.pin === 'string' && /^\d{4,8}$/.test(parsed.pin)
          ? parsed.pin
          : undefined;
      if (rawStatus === 'UNLOCKED' || rawStatus === 'LOCKED') {
        return {
          matched: true,
          status: rawStatus,
          action: rawStatus,
          servoAngle,
          redLedOn:
            typeof parsed.redLedOn === 'boolean' ? parsed.redLedOn : undefined,
          greenLedOn:
            typeof parsed.greenLedOn === 'boolean' ? parsed.greenLedOn : undefined,
          detectedPin,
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

  // Extract explicit servo angle if present (e.g., "Servo: 90" or "Angle = 180")
  const angleMatch = clean.match(/(?:servo|angle)\s*[:=]\s*(\d{1,3})/i);
  const explicitAngle = angleMatch?.[1] ? Number(angleMatch[1]) : undefined;

  // Check denied / wrong PIN first (so "Access Denied" doesn't match lock/unlock)
  if (DEFAULT_DENIED_KEYWORDS.some((kw) => lower.includes(kw))) {
    return {
      matched: true,
      status: 'LOCKED',
      action: 'DENIED',
      servoAngle: explicitAngle ?? 0,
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
      servoAngle: explicitAngle,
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
      servoAngle: explicitAngle ?? 0,
      lcdLine1: 'Enter PIN:',
      lcdLine2: '',
      detail: `ESP32: ${clean}`,
    };
  }

  // Check startup PIN announcement (e.g., "PIN: 4321" or "ACTIVE_PIN=4321")
  const pinConfigMatch = clean.match(/^(?:active_?pin|config_?pin|pin)\s*[:=]\s*(\d{4,8})$/i);
  if (pinConfigMatch?.[1]) {
    return {
      matched: false,
      detectedPin: pinConfigMatch[1],
      detail: `ESP32 Config PIN: ${pinConfigMatch[1]}`,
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
