import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  createInitialDoorLockState,
  DoorLockSettings,
  DoorLockState,
  handleKeypadPress as applyKeypadPressLocal,
  KEYPAD_LAYOUT,
  KeypadKey,
  tickTimers,
} from './lib/doorLockEngine';
import {
  describeUsbDevice,
  interpretEsp32SerialLine,
  parseArduinoSketch,
} from './lib/arduinoSketchParser';
import { generateEsp32ArduinoSketch } from './lib/esp32Firmware';
import { ActiveTab, TopBar } from './components/TopBar';
import { LockStatusBanner } from './components/LockStatusBanner';
import { HardwareCircuitStage } from './components/HardwareCircuitStage';
import { LiveControlsSidebar } from './components/LiveControlsSidebar';
import { AccessLogView } from './components/AccessLogView';
import { FirmwareView } from './components/FirmwareView';
import { SettingsView } from './components/SettingsView';

const VALID_KEY_SET = new Set<string>(KEYPAD_LAYOUT.flat());
const SKETCH_STORAGE_KEY = 'numlock_custom_sketch_v1';

export const COMMON_BAUD_RATES = [115200, 9600, 57600, 38400, 19200] as const;

interface SerialPortLike {
  open: (options: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable?: WritableStream<Uint8Array> | null;
  getInfo?: () => { usbVendorId?: number; usbProductId?: number };
}

interface NavigatorSerialLike {
  requestPort: () => Promise<SerialPortLike>;
  getPorts?: () => Promise<SerialPortLike[]>;
  addEventListener?: (type: string, listener: (e: Event) => void) => void;
  removeEventListener?: (type: string, listener: (e: Event) => void) => void;
}

function loadSavedSketchCode(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(SKETCH_STORAGE_KEY);
    return raw && raw.trim().length > 0 ? raw : null;
  } catch {
    return null;
  }
}

function saveSketchCodeLocally(code: string | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (code && code.trim().length > 0) {
      window.localStorage.setItem(SKETCH_STORAGE_KEY, code);
    } else {
      window.localStorage.removeItem(SKETCH_STORAGE_KEY);
    }
  } catch {
    // Ignore localStorage quota/privacy errors
  }
}

function applySketchToState(prev: DoorLockState, code: string): DoorLockState {
  const parsed = parseArduinoSketch(code);
  const iso = new Date().toISOString();
  let nextSettings = prev.settings;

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

  return {
    ...prev,
    customSketch: {
      code,
      updatedAt: iso,
      parsed,
    },
    servoAngle:
      prev.status === 'UNLOCKED'
        ? parsed.unlockedServoAngle
        : parsed.lockedServoAngle,
    settings: nextSettings,
    lastUpdatedAt: iso,
  };
}

export default function App() {
  const [state, setState] = useState<DoorLockState>(() => {
    const base = createInitialDoorLockState();
    const localCode = loadSavedSketchCode();
    return localCode ? applySketchToState(base, localCode) : base;
  });
  const [activeTab, setActiveTab] = useState<ActiveTab>('monitor');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [isBusy, setIsBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Web Serial state for reading/writing live ESP32/Arduino output over USB
  const [usbConnected, setUsbConnected] = useState(false);
  const [usbDeviceName, setUsbDeviceName] = useState<string | null>(null);
  const [usbError, setUsbError] = useState<string | null>(null);
  const [baudRate, setBaudRate] = useState<number>(() => {
    const localCode = loadSavedSketchCode();
    if (localCode) {
      return parseArduinoSketch(localCode).baudRate ?? 115200;
    }
    return 115200;
  });
  const [manualBaudOverride, setManualBaudOverride] = useState(false);

  const usbPortRef = useRef<SerialPortLike | null>(null);
  const usbReaderCancelRef = useRef<(() => Promise<void>) | null>(null);
  const stateRef = useRef<DoorLockState>(state);
  stateRef.current = state;
  const autoLockSyncPendingRef = useRef(false);

  const usbSupported =
    typeof navigator !== 'undefined' && 'serial' in navigator;

  // Sync baud rate automatically from parsed sketch unless manually overridden
  useEffect(() => {
    const sketchBaud = state.customSketch?.parsed.baudRate;
    if (!manualBaudOverride && sketchBaud && sketchBaud > 0) {
      setBaudRate(sketchBaud);
    }
  }, [state.customSketch?.parsed.baudRate, manualBaudOverride]);

  const writeUsbCommand = useCallback(async (command: string) => {
    const port = usbPortRef.current;
    if (!port?.writable) return;
    const writer = port.writable.getWriter();
    try {
      const encoded = new TextEncoder().encode(`${command}\n`);
      await writer.write(encoded);
    } catch {
      // Ignore write errors if firmware only opens Serial RX or port closed
    } finally {
      writer.releaseLock();
    }
  }, []);

  // Merge incoming server state without losing locally cached sketch or active newer timers
  const mergeServerState = useCallback((incoming: DoorLockState) => {
    const localCode = loadSavedSketchCode();
    setState((prev) => {
      let merged = incoming;
      if (!merged.customSketch && localCode) {
        merged = applySketchToState(merged, localCode);
      }
      const prevTs = Date.parse(prev.lastUpdatedAt) || 0;
      const nextTs = Date.parse(merged.lastUpdatedAt) || 0;
      // Avoid overwriting a newer client/USB state with an older cold-start serverless snapshot
      if (prevTs > nextTs + 500 && prev.events.length >= merged.events.length) {
        return prev;
      }
      return merged;
    });
  }, []);

  // Initial load + live SSE stream subscription
  useEffect(() => {
    let active = true;
    let eventSource: EventSource | null = null;

    const fetchInitial = async () => {
      try {
        const res = await fetch('/api/lock/state');
        if (!res.ok) throw new Error('Failed to load door lock state');
        const data = (await res.json()) as DoorLockState;
        if (active) {
          const localCode = loadSavedSketchCode();
          if (!data.customSketch && localCode) {
            void fetch('/api/sketch/save', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ code: localCode }),
            }).catch(() => {});
          }
          mergeServerState(data);
          setLoadError(null);
        }
      } catch (err) {
        if (active) {
          setLoadError(
            err instanceof Error ? err.message : 'Unable to reach door controller'
          );
        }
      }
    };

    void fetchInitial();

    if (typeof window !== 'undefined' && 'EventSource' in window) {
      eventSource = new EventSource('/api/lock/stream');
      eventSource.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data) as DoorLockState;
          if (active) {
            mergeServerState(parsed);
            setNowMs(Date.now());
            setLoadError(null);
          }
        } catch {
          // Ignore malformed keepalive frames
        }
      };
      eventSource.onerror = () => {
        eventSource?.close();
        eventSource = null;
      };
    }

    const pollTimer = setInterval(() => {
      if (!eventSource) {
        void fetchInitial();
      }
    }, 2500);

    return () => {
      active = false;
      clearInterval(pollTimer);
      eventSource?.close();
    };
  }, [mergeServerState]);

  // Client-side clock tick + exact-second auto-lock execution (works both locally and on serverless hosts)
  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      setNowMs(now);

      const current = stateRef.current;
      const shouldTick =
        (current.status === 'UNLOCKED' && current.unlockExpiresAtMs !== null) ||
        current.lockoutUntilMs !== null;

      if (!shouldTick) {
        autoLockSyncPendingRef.current = false;
        return;
      }

      const ticked = tickTimers(current, now);
      if (ticked !== current) {
        const autoLockedJustNow =
          current.status === 'UNLOCKED' && ticked.status === 'LOCKED';
        setState(ticked);

        if (autoLockedJustNow && !autoLockSyncPendingRef.current) {
          autoLockSyncPendingRef.current = true;
          if (usbPortRef.current?.writable) {
            void writeUsbCommand('LOCK');
          }
          void fetch('/api/lock/state')
            .then(async (res) => {
              if (res.ok) {
                const serverNext = (await res.json()) as DoorLockState;
                if (serverNext.status === 'LOCKED') {
                  mergeServerState(serverNext);
                }
              }
            })
            .catch(() => {})
            .finally(() => {
              autoLockSyncPendingRef.current = false;
            });
        }
      }
    }, 500);

    return () => clearInterval(interval);
  }, [mergeServerState, writeUsbCommand]);

  const applyOptimisticSerialLine = useCallback((rawLine: string) => {
    const cleanLine = rawLine.trim().slice(0, 200);
    if (!cleanLine) return;

    const current = stateRef.current;
    const unlockKws = current.customSketch?.parsed.unlockKeywords ?? [];
    const lockKws = current.customSketch?.parsed.lockKeywords ?? [];
    const interpreted = interpretEsp32SerialLine(cleanLine, unlockKws, lockKws);
    const now = Date.now();
    const iso = new Date(now).toISOString();

    const serialEntry = {
      id: `ser-local-${now}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: iso,
      line: cleanLine,
      matchedStatus: interpreted.matched ? interpreted.status : undefined,
    };

    setState((prev) => {
      const nextSerialLog = [serialEntry, ...prev.serialLog].slice(0, 40);
      const nextSettings =
        interpreted.detectedPin && /^\d{4,8}$/.test(interpreted.detectedPin)
          ? { ...prev.settings, configuredPin: interpreted.detectedPin }
          : prev.settings;

      if (!interpreted.matched || !interpreted.status) {
        if (interpreted.keypadChar) {
          const afterKey = applyKeypadPressLocal(
            { ...prev, settings: nextSettings },
            interpreted.keypadChar,
            'ESP32 Hardware',
            now
          );
          return {
            ...afterKey,
            esp32Connected: true,
            lastHeartbeatAt: iso,
            serialLog: nextSerialLog,
          };
        }
        return {
          ...prev,
          settings: nextSettings,
          esp32Connected: true,
          lastHeartbeatAt: iso,
          serialLog: nextSerialLog,
        };
      }

      const isUnlocked = interpreted.status === 'UNLOCKED';
      const fallbackAngle = isUnlocked
        ? (prev.customSketch?.parsed.unlockedServoAngle ?? 90)
        : (prev.customSketch?.parsed.lockedServoAngle ?? 0);
      const autoLockMs =
        isUnlocked && nextSettings.autoLockSeconds > 0
          ? now + nextSettings.autoLockSeconds * 1000
          : null;

      return {
        ...prev,
        status: interpreted.status,
        pinInput: '',
        redLedOn: interpreted.redLedOn ?? !isUnlocked,
        greenLedOn: interpreted.greenLedOn ?? isUnlocked,
        servoAngle: interpreted.servoAngle ?? fallbackAngle,
        lcdLine1:
          interpreted.lcdLine1 ?? (isUnlocked ? 'Access Granted!' : 'Enter PIN:'),
        lcdLine2:
          interpreted.lcdLine2 ??
          (isUnlocked
            ? nextSettings.autoLockSeconds > 0
              ? `Locks in ${nextSettings.autoLockSeconds}s`
              : 'Door Unlocked'
            : ''),
        unlockExpiresAtMs: autoLockMs,
        settings: nextSettings,
        lastUpdatedAt: iso,
        lastSource: 'ESP32 Hardware',
        esp32Connected: true,
        lastHeartbeatAt: iso,
        serialLog: nextSerialLog,
      };
    });
    setNowMs(now);
  }, []);

  const handleSendSerialLine = useCallback(
    async (line: string): Promise<{ error?: string }> => {
      applyOptimisticSerialLine(line);
      try {
        const res = await fetch('/api/esp32/serial-line', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ line }),
        });
        const contentType = res.headers.get('content-type') || '';
        const data = contentType.includes('application/json')
          ? await res.json()
          : null;
        if (!res.ok) {
          return { error: data?.error || 'Failed to process serial line' };
        }
        if (data) {
          mergeServerState(data as DoorLockState);
        }
        setNowMs(Date.now());
        return {};
      } catch {
        // Optimistic serial reflection already applied cleanly
        return {};
      }
    },
    [applyOptimisticSerialLine, mergeServerState]
  );

  const handleDisconnectUsb = useCallback(async () => {
    try {
      await usbReaderCancelRef.current?.();
      await usbPortRef.current?.close();
    } catch {
      // Ignore close errors
    } finally {
      usbReaderCancelRef.current = null;
      usbPortRef.current = null;
      setUsbConnected(false);
      setUsbDeviceName(null);
      void fetch('/api/esp32/disconnect', { method: 'POST' }).catch(() => {});
    }
  }, []);

  const attachSerialPort = useCallback(
    async (port: SerialPortLike, targetBaudRate: number) => {
      if (usbPortRef.current && usbPortRef.current !== port) {
        await handleDisconnectUsb();
      } else if (usbPortRef.current === port) {
        await usbReaderCancelRef.current?.();
        try {
          await port.close();
        } catch {
          // Ignore if already closed
        }
      }

      try {
        await port.open({ baudRate: targetBaudRate });
      } catch (err) {
        if (!(err instanceof DOMException && err.name === 'InvalidStateError')) {
          throw err;
        }
      }

      usbPortRef.current = port;
      setUsbConnected(true);
      setUsbDeviceName(describeUsbDevice(port.getInfo?.()));
      setUsbError(null);
      void fetch('/api/esp32/heartbeat', { method: 'POST' }).catch(() => {});

      if (port.readable) {
        const decoder = new TextDecoderStream();
        const pipeClosed = port.readable.pipeTo(
          decoder.writable as unknown as WritableStream<Uint8Array>
        );
        const reader = decoder.readable.getReader();

        let buffer = '';
        let flushTimer: ReturnType<typeof setTimeout> | null = null;

        const clearFlushTimer = () => {
          if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
          }
        };

        usbReaderCancelRef.current = async () => {
          clearFlushTimer();
          try {
            await reader.cancel();
            await pipeClosed.catch(() => {});
          } catch {
            // Ignore cancel errors
          }
        };

        const flushRemainingBuffer = () => {
          clearFlushTimer();
          const pending = buffer.trim();
          buffer = '';
          if (pending.length > 0) {
            void handleSendSerialLine(pending);
          }
        };

        void (async () => {
          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              if (value) {
                clearFlushTimer();
                buffer += value;
                const lines = buffer.split(/\r?\n/);
                buffer = lines.pop() ?? '';
                for (const line of lines) {
                  if (line.trim().length > 0) {
                    await handleSendSerialLine(line);
                  }
                }
                if (buffer.trim().length > 0) {
                  flushTimer = setTimeout(flushRemainingBuffer, 180);
                }
              }
            }
          } catch {
            // Stream closed or USB disconnected
          } finally {
            clearFlushTimer();
            if (usbPortRef.current === port) {
              usbReaderCancelRef.current = null;
              usbPortRef.current = null;
              setUsbConnected(false);
              setUsbDeviceName(null);
              void fetch('/api/esp32/disconnect', { method: 'POST' }).catch(() => {});
            }
          }
        })();
      }
    },
    [handleDisconnectUsb, handleSendSerialLine]
  );

  const handleSelectBaudRate = useCallback(
    (nextBaud: number) => {
      setManualBaudOverride(true);
      setBaudRate(nextBaud);
      // If USB port is currently open, reopen cleanly at the newly selected baud rate
      const activePort = usbPortRef.current;
      if (usbConnected && activePort) {
        void attachSerialPort(activePort, nextBaud).catch((err) => {
          setUsbError(
            err instanceof Error ? err.message : 'Failed to switch USB baud rate'
          );
        });
      }
    },
    [usbConnected, attachSerialPort]
  );

  const handleConnectUsb = useCallback(async () => {
    setUsbError(null);
    if (!usbSupported) {
      setUsbError('Web Serial is not supported in this browser.');
      return;
    }

    try {
      const navSerial = (navigator as unknown as { serial: NavigatorSerialLike })
        .serial;
      const port = await navSerial.requestPort();
      await attachSerialPort(port, baudRate);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotFoundError') {
        return;
      }
      setUsbError(
        err instanceof Error ? err.message : 'Could not open ESP32 USB serial port'
      );
      setUsbConnected(false);
      setUsbDeviceName(null);
    }
  }, [usbSupported, baudRate, attachSerialPort]);

  // Auto-reconnect previously permitted ESP32/Arduino USB ports on mount & plug-in
  useEffect(() => {
    if (!usbSupported) return;
    const navSerial = (navigator as unknown as { serial: NavigatorSerialLike })
      .serial;
    let active = true;

    const tryAutoConnect = async () => {
      if (usbPortRef.current || !navSerial.getPorts) return;
      try {
        const ports = await navSerial.getPorts();
        if (active && ports.length > 0 && !usbPortRef.current) {
          await attachSerialPort(ports[0], baudRate);
        }
      } catch {
        // Ignore silent reconnect failure
      }
    };

    void tryAutoConnect();

    const onPortConnect = () => {
      if (!usbPortRef.current) {
        void tryAutoConnect();
      }
    };

    const onPortDisconnect = () => {
      if (usbPortRef.current) {
        void handleDisconnectUsb();
      }
    };

    navSerial.addEventListener?.('connect', onPortConnect);
    navSerial.addEventListener?.('disconnect', onPortDisconnect);

    return () => {
      active = false;
      navSerial.removeEventListener?.('connect', onPortConnect);
      navSerial.removeEventListener?.('disconnect', onPortDisconnect);
    };
  }, [usbSupported, baudRate, attachSerialPort, handleDisconnectUsb]);

  // Heartbeat keepalive while USB serial is connected
  useEffect(() => {
    if (!usbConnected) return;
    const timer = setInterval(() => {
      void fetch('/api/esp32/heartbeat', { method: 'POST' }).catch(() => {});
    }, 10_000);
    return () => clearInterval(timer);
  }, [usbConnected]);

  useEffect(() => {
    return () => {
      void handleDisconnectUsb();
    };
  }, [handleDisconnectUsb]);

  const handleKeypadPress = useCallback(
    async (key: KeypadKey) => {
      const now = Date.now();
      setState((prev) => applyKeypadPressLocal(prev, key, 'Keypad', now));
      setNowMs(now);
      if (usbConnected) {
        void writeUsbCommand(key);
      }

      setIsBusy(true);
      try {
        const res = await fetch('/api/lock/keypad', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key, source: 'Keypad' }),
        });
        if (res.ok) {
          const next = (await res.json()) as DoorLockState;
          mergeServerState(next);
          setNowMs(Date.now());
        }
      } finally {
        setIsBusy(false);
      }
    },
    [usbConnected, writeUsbCommand, mergeServerState]
  );

  const handleToggleLock = useCallback(async () => {
    const action = state.status === 'LOCKED' ? 'UNLOCK' : 'LOCK';
    if (usbConnected) {
      void writeUsbCommand(action);
    }
    setIsBusy(true);
    try {
      const res = await fetch('/api/lock/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, source: 'Web Console' }),
      });
      if (res.ok) {
        const next = (await res.json()) as DoorLockState;
        mergeServerState(next);
        setNowMs(Date.now());
      }
    } finally {
      setIsBusy(false);
    }
  }, [state.status, usbConnected, writeUsbCommand, mergeServerState]);

  const handleSaveSettings = useCallback(
    async (patch: Partial<DoorLockSettings>): Promise<{ error?: string }> => {
      setIsBusy(true);
      try {
        const res = await fetch('/api/lock/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        const contentType = res.headers.get('content-type') || '';
        const data = contentType.includes('application/json')
          ? await res.json()
          : null;
        if (!res.ok) {
          return { error: data?.error || 'Failed to update settings' };
        }
        if (data) {
          mergeServerState(data as DoorLockState);
        }
        setNowMs(Date.now());
        return {};
      } catch {
        return { error: 'Network error saving settings' };
      } finally {
        setIsBusy(false);
      }
    },
    [mergeServerState]
  );

  const handleSaveCustomSketch = useCallback(
    async (code: string): Promise<{ error?: string }> => {
      if (typeof code !== 'string' || code.trim().length === 0) {
        return { error: 'Please select a non-empty .ino file or paste your Arduino code first.' };
      }

      // Immediately parse & persist locally so .ino uploads never fail even offline/serverless
      const localParsed = parseArduinoSketch(code);
      saveSketchCodeLocally(code);
      setState((prev) => applySketchToState(prev, code));
      if (localParsed.baudRate) {
        setManualBaudOverride(false);
        setBaudRate(localParsed.baudRate);
      }
      setNowMs(Date.now());

      setIsBusy(true);
      try {
        const res = await fetch('/api/sketch/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        });
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          const saved = (await res.json()) as DoorLockState;
          mergeServerState(saved);
          if (saved.customSketch?.parsed.baudRate) {
            setManualBaudOverride(false);
            setBaudRate(saved.customSketch.parsed.baudRate);
          }
          setNowMs(Date.now());
        }
        return {};
      } catch {
        // Local sketch state is already applied and saved in localStorage
        return {};
      } finally {
        setIsBusy(false);
      }
    },
    [mergeServerState]
  );

  const handleClearCustomSketch = useCallback(async () => {
    saveSketchCodeLocally(null);
    setState((prev) => ({
      ...prev,
      customSketch: null,
      lastUpdatedAt: new Date().toISOString(),
    }));
    setIsBusy(true);
    try {
      const res = await fetch('/api/sketch/clear', { method: 'POST' });
      if (res.ok) {
        const next = (await res.json()) as DoorLockState;
        mergeServerState(next);
      }
    } finally {
      setIsBusy(false);
    }
  }, [mergeServerState]);

  const handleClearLog = useCallback(async () => {
    setIsBusy(true);
    try {
      const res = await fetch('/api/lock/reset-log', { method: 'POST' });
      if (res.ok) {
        const next = (await res.json()) as DoorLockState;
        mergeServerState(next);
      }
    } finally {
      setIsBusy(false);
    }
  }, [mergeServerState]);

  const handleSimulateEsp32Sync = useCallback(
    async (targetStatus: 'LOCKED' | 'UNLOCKED') => {
      setIsBusy(true);
      try {
        const res = await fetch('/api/esp32/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: targetStatus,
            detail: `ESP32 hardware synced ${targetStatus} state`,
          }),
        });
        if (res.ok) {
          const next = (await res.json()) as DoorLockState;
          mergeServerState(next);
          setNowMs(Date.now());
        }
      } finally {
        setIsBusy(false);
      }
    },
    [mergeServerState]
  );

  // Physical keyboard support for keypad on Live Monitor
  useEffect(() => {
    if (activeTab !== 'monitor') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      let mapped: KeypadKey | null = null;
      if (e.key === 'Enter') mapped = '#';
      else if (e.key === 'Backspace') mapped = '*';
      else if (e.key === 'Escape') mapped = 'C';
      else {
        const upper = e.key.toUpperCase();
        if (VALID_KEY_SET.has(upper)) {
          mapped = upper as KeypadKey;
        }
      }

      if (mapped) {
        e.preventDefault();
        void handleKeypadPress(mapped);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, handleKeypadPress]);

  const handleDownloadSketch = useCallback(() => {
    const serverUrl =
      typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
    const sketchCode =
      state.customSketch?.code ??
      generateEsp32ArduinoSketch({
        serverUrl,
        pinCode: state.settings.configuredPin,
        autoLockSeconds: state.settings.autoLockSeconds,
      });
    const blob = new Blob([sketchCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'esp32_door_lock.ino';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, [state.customSketch?.code, state.settings.configuredPin, state.settings.autoLockSeconds]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onDownloadSketch={handleDownloadSketch}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        {loadError && (
          <div
            role="alert"
            className="px-4 py-3 rounded-lg bg-amber-50 border border-amber-200 text-xs font-medium text-amber-800"
          >
            {loadError}
          </div>
        )}

        <LockStatusBanner
          state={state}
          nowMs={nowMs}
          usbConnected={usbConnected}
          usbDeviceName={usbDeviceName}
          onToggleLock={handleToggleLock}
          isBusy={isBusy}
        />

        {activeTab === 'monitor' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-8">
              <HardwareCircuitStage
                state={state}
                usbConnected={usbConnected}
                usbDeviceName={usbDeviceName}
                baudRate={baudRate}
                onKeypadPress={handleKeypadPress}
                isBusy={isBusy}
              />
            </div>
            <div className="lg:col-span-4">
              <LiveControlsSidebar
                state={state}
                usbConnected={usbConnected}
                usbDeviceName={usbDeviceName}
                usbSupported={usbSupported}
                usbError={usbError}
                baudRate={baudRate}
                onChangeBaudRate={handleSelectBaudRate}
                onConnectUsb={handleConnectUsb}
                onDisconnectUsb={handleDisconnectUsb}
                onViewAllLog={() => setActiveTab('log')}
                onOpenFirmware={() => setActiveTab('firmware')}
              />
            </div>
          </div>
        )}

        {activeTab === 'log' && (
          <AccessLogView
            events={state.events}
            onClearLog={handleClearLog}
            isBusy={isBusy}
          />
        )}

        {activeTab === 'firmware' && (
          <FirmwareView
            state={state}
            onSaveCustomSketch={handleSaveCustomSketch}
            onClearCustomSketch={handleClearCustomSketch}
            onSimulateEsp32Sync={handleSimulateEsp32Sync}
            onSendSerialLine={handleSendSerialLine}
            usbConnected={usbConnected}
            usbDeviceName={usbDeviceName}
            usbSupported={usbSupported}
            usbError={usbError}
            baudRate={baudRate}
            onChangeBaudRate={handleSelectBaudRate}
            onConnectUsb={handleConnectUsb}
            onDisconnectUsb={handleDisconnectUsb}
            isBusy={isBusy}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            settings={state.settings}
            onSaveSettings={handleSaveSettings}
            isBusy={isBusy}
          />
        )}
      </main>
    </div>
  );
}
