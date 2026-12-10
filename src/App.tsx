import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  createInitialDoorLockState,
  DoorLockSettings,
  DoorLockState,
  handleKeypadPress as applyKeypadPressLocal,
  KEYPAD_LAYOUT,
  KeypadKey,
} from './lib/doorLockEngine';
import { interpretEsp32SerialLine } from './lib/arduinoSketchParser';
import { generateEsp32ArduinoSketch } from './lib/esp32Firmware';
import { ActiveTab, TopBar } from './components/TopBar';
import { LockStatusBanner } from './components/LockStatusBanner';
import { HardwareCircuitStage } from './components/HardwareCircuitStage';
import { LiveControlsSidebar } from './components/LiveControlsSidebar';
import { AccessLogView } from './components/AccessLogView';
import { FirmwareView } from './components/FirmwareView';
import { SettingsView } from './components/SettingsView';

const VALID_KEY_SET = new Set<string>(KEYPAD_LAYOUT.flat());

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

export default function App() {
  const [state, setState] = useState<DoorLockState>(() =>
    createInitialDoorLockState()
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>('monitor');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [isBusy, setIsBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Web Serial state for reading/writing live ESP32/Arduino output over USB
  const [usbConnected, setUsbConnected] = useState(false);
  const [usbError, setUsbError] = useState<string | null>(null);
  const [baudRate, setBaudRate] = useState<number>(115200);
  const [manualBaudOverride, setManualBaudOverride] = useState(false);

  const usbPortRef = useRef<SerialPortLike | null>(null);
  const usbReaderCancelRef = useRef<(() => Promise<void>) | null>(null);
  const stateRef = useRef<DoorLockState>(state);
  stateRef.current = state;

  const usbSupported =
    typeof navigator !== 'undefined' && 'serial' in navigator;

  // Sync baud rate automatically from parsed sketch unless manually overridden
  useEffect(() => {
    const sketchBaud = state.customSketch?.parsed.baudRate;
    if (!manualBaudOverride && sketchBaud && sketchBaud > 0) {
      setBaudRate(sketchBaud);
    }
  }, [state.customSketch?.parsed.baudRate, manualBaudOverride]);

  const handleSelectBaudRate = useCallback((nextBaud: number) => {
    setManualBaudOverride(true);
    setBaudRate(nextBaud);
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
          setState(data);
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

    fetchInitial();

    if (typeof window !== 'undefined' && 'EventSource' in window) {
      eventSource = new EventSource('/api/lock/stream');
      eventSource.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data) as DoorLockState;
          if (active) {
            setState(parsed);
            setNowMs(Date.now());
            setLoadError(null);
          }
        } catch {
          // Ignore malformed keepalive frames
        }
      };
      eventSource.onerror = () => {
        // Fallback to light polling on serverless hosts where SSE is short-lived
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
  }, []);

  // Local clock tick for smooth countdown timers
  useEffect(() => {
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => clearInterval(interval);
  }, []);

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
      if (!interpreted.matched || !interpreted.status) {
        if (interpreted.keypadChar) {
          const afterKey = applyKeypadPressLocal(
            prev,
            interpreted.keypadChar,
            'ESP32 Hardware',
            now
          );
          return {
            ...afterKey,
            unlockExpiresAtMs:
              afterKey.status === 'UNLOCKED' ? null : afterKey.unlockExpiresAtMs,
            esp32Connected: true,
            lastHeartbeatAt: iso,
            serialLog: nextSerialLog,
          };
        }
        return {
          ...prev,
          esp32Connected: true,
          lastHeartbeatAt: iso,
          serialLog: nextSerialLog,
        };
      }

      const isUnlocked = interpreted.status === 'UNLOCKED';
      return {
        ...prev,
        status: interpreted.status,
        pinInput: '',
        redLedOn: !isUnlocked,
        greenLedOn: isUnlocked,
        servoAngle: isUnlocked ? 90 : 0,
        lcdLine1:
          interpreted.lcdLine1 ?? (isUnlocked ? 'Access Granted!' : 'Enter PIN:'),
        lcdLine2:
          interpreted.lcdLine2 ?? (isUnlocked ? 'Door Unlocked' : ''),
        unlockExpiresAtMs: null,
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
        const data = await res.json();
        if (!res.ok) {
          return { error: data?.error || 'Failed to process serial line' };
        }
        setState(data as DoorLockState);
        setNowMs(Date.now());
        return {};
      } catch {
        return { error: 'Network error sending serial line' };
      }
    },
    [applyOptimisticSerialLine]
  );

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
      void fetch('/api/esp32/disconnect', { method: 'POST' }).catch(() => {});
    }
  }, []);

  const attachSerialPort = useCallback(
    async (port: SerialPortLike, targetBaudRate: number) => {
      if (usbPortRef.current) {
        await handleDisconnectUsb();
      }

      try {
        await port.open({ baudRate: targetBaudRate });
      } catch (err) {
        // Ignore if port was already open in this tab
        if (!(err instanceof DOMException && err.name === 'InvalidStateError')) {
          throw err;
        }
      }

      usbPortRef.current = port;
      setUsbConnected(true);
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
                // Flush Serial.print(...) fragments without trailing newline after 180ms
                if (buffer.trim().length > 0) {
                  flushTimer = setTimeout(flushRemainingBuffer, 180);
                }
              }
            }
          } catch {
            // Stream closed or USB disconnected
          } finally {
            clearFlushTimer();
            usbReaderCancelRef.current = null;
            usbPortRef.current = null;
            setUsbConnected(false);
            void fetch('/api/esp32/disconnect', { method: 'POST' }).catch(() => {});
          }
        })();
      }
    },
    [handleDisconnectUsb, handleSendSerialLine]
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
        // User cancelled port picker cleanly
        return;
      }
      setUsbError(
        err instanceof Error ? err.message : 'Could not open ESP32 USB serial port'
      );
      setUsbConnected(false);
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
        // Ignore silent reconnect failure (e.g., port busy in Arduino IDE)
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

  const handleKeypadPress = useCallback(async (key: KeypadKey) => {
    setIsBusy(true);
    try {
      const res = await fetch('/api/lock/keypad', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, source: 'Keypad' }),
      });
      if (res.ok) {
        const next = (await res.json()) as DoorLockState;
        setState(next);
        setNowMs(Date.now());
      }
    } finally {
      setIsBusy(false);
    }
  }, []);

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
        setState(next);
        setNowMs(Date.now());
      }
    } finally {
      setIsBusy(false);
    }
  }, [state.status, usbConnected, writeUsbCommand]);

  const handleSaveSettings = useCallback(
    async (patch: Partial<DoorLockSettings>): Promise<{ error?: string }> => {
      setIsBusy(true);
      try {
        const res = await fetch('/api/lock/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        const data = await res.json();
        if (!res.ok) {
          return { error: data?.error || 'Failed to update settings' };
        }
        setState(data as DoorLockState);
        setNowMs(Date.now());
        return {};
      } catch {
        return { error: 'Network error saving settings' };
      } finally {
        setIsBusy(false);
      }
    },
    []
  );

  const handleSaveCustomSketch = useCallback(
    async (code: string): Promise<{ error?: string }> => {
      setIsBusy(true);
      try {
        const res = await fetch('/api/sketch/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        });
        const data = await res.json();
        if (!res.ok) {
          return { error: data?.error || 'Failed to save Arduino sketch' };
        }
        const saved = data as DoorLockState;
        setState(saved);
        if (saved.customSketch?.parsed.baudRate) {
          setManualBaudOverride(false);
          setBaudRate(saved.customSketch.parsed.baudRate);
        }
        setNowMs(Date.now());
        return {};
      } catch {
        return { error: 'Network error saving Arduino sketch' };
      } finally {
        setIsBusy(false);
      }
    },
    []
  );

  const handleClearCustomSketch = useCallback(async () => {
    setIsBusy(true);
    try {
      const res = await fetch('/api/sketch/clear', { method: 'POST' });
      if (res.ok) {
        const next = (await res.json()) as DoorLockState;
        setState(next);
      }
    } finally {
      setIsBusy(false);
    }
  }, []);

  const handleClearLog = useCallback(async () => {
    setIsBusy(true);
    try {
      const res = await fetch('/api/lock/reset-log', { method: 'POST' });
      if (res.ok) {
        const next = (await res.json()) as DoorLockState;
        setState(next);
      }
    } finally {
      setIsBusy(false);
    }
  }, []);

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
          setState(next);
          setNowMs(Date.now());
        }
      } finally {
        setIsBusy(false);
      }
    },
    []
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
          onToggleLock={handleToggleLock}
          isBusy={isBusy}
        />

        {activeTab === 'monitor' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-8">
              <HardwareCircuitStage
                state={state}
                usbConnected={usbConnected}
                baudRate={baudRate}
                onKeypadPress={handleKeypadPress}
                isBusy={isBusy}
              />
            </div>
            <div className="lg:col-span-4">
              <LiveControlsSidebar
                state={state}
                usbConnected={usbConnected}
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
