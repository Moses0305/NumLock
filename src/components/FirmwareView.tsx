import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, Upload, Usb } from 'lucide-react';
import { DoorLockState } from '../lib/doorLockEngine';
import {
  generateEsp32ArduinoSketch,
  HARDWARE_PIN_MAP,
} from '../lib/esp32Firmware';

interface FirmwareViewProps {
  state: DoorLockState;
  onSaveCustomSketch: (code: string) => Promise<{ error?: string }>;
  onClearCustomSketch: () => Promise<void>;
  onSimulateEsp32Sync: (status: 'LOCKED' | 'UNLOCKED') => void;
  onSendSerialLine: (line: string) => Promise<{ error?: string }>;
  usbConnected: boolean;
  usbDeviceName: string | null;
  usbSupported: boolean;
  usbError: string | null;
  baudRate: number;
  onChangeBaudRate: (baud: number) => void;
  onConnectUsb: () => void;
  onDisconnectUsb: () => void;
  isBusy: boolean;
}

const BAUD_OPTIONS = [115200, 9600, 57600, 38400, 19200] as const;

export const FirmwareView: React.FC<FirmwareViewProps> = ({
  state,
  onSaveCustomSketch,
  onClearCustomSketch,
  onSimulateEsp32Sync,
  onSendSerialLine,
  usbConnected,
  usbDeviceName,
  usbSupported,
  usbError,
  baudRate,
  onChangeBaudRate,
  onConnectUsb,
  onDisconnectUsb,
  isBusy,
}) => {
  const serverUrl =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  const starterTemplate = useMemo(
    () =>
      generateEsp32ArduinoSketch({
        serverUrl,
        pinCode: state.settings.configuredPin,
        autoLockSeconds: state.settings.autoLockSeconds,
      }),
    [serverUrl, state.settings.configuredPin, state.settings.autoLockSeconds]
  );

  const [draftCode, setDraftCode] = useState<string>(
    state.customSketch?.code ?? ''
  );
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [testSerialInput, setTestSerialInput] = useState('');
  const [serialTestError, setSerialTestError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (state.customSketch?.code !== undefined) {
      setDraftCode(state.customSketch.code);
    }
  }, [state.customSketch?.code]);

  const parsed = state.customSketch?.parsed ?? null;

  const wifiSnippet = `// Add to your ESP32 sketch to push status over Wi-Fi:
#include <HTTPClient.h>
void reportLockStatus(bool unlocked) {
  HTTPClient http;
  http.begin("${serverUrl}/api/esp32/sync");
  http.addHeader("Content-Type", "application/json");
  http.POST(unlocked ? "{\\"status\\":\\"UNLOCKED\\"}" : "{\\"status\\":\\"LOCKED\\"}");
  http.end();
}`;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveError(null);
    setSaveMessage(null);
    const res = await onSaveCustomSketch(draftCode);
    if (res.error) {
      setSaveError(res.error);
    } else {
      setSaveMessage(
        'Arduino sketch saved and analyzed. The monitor now listens for your sketch configuration.'
      );
      setTimeout(() => setSaveMessage(null), 4000);
    }
  };

  const readAndApplySketchFile = async (file: File) => {
    setSaveError(null);
    setSaveMessage(null);
    try {
      const content = await file.text();
      if (!content || content.trim().length === 0) {
        setSaveError(`"${file.name}" is empty. Please choose a non-empty .ino sketch file.`);
        return;
      }
      setDraftCode(content);
      const res = await onSaveCustomSketch(content);
      if (res.error) {
        setSaveError(res.error);
      } else {
        setSaveMessage(
          `Uploaded "${file.name}" and adapted NumLock to your sketch configuration.`
        );
        setTimeout(() => setSaveMessage(null), 5000);
      }
    } catch {
      setSaveError(`Could not read "${file.name}". Please copy and paste the code below.`);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    void readAndApplySketchFile(file);
    e.target.value = '';
  };

  const handleDropFile = (e: React.DragEvent<HTMLTextAreaElement>) => {
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    e.preventDefault();
    void readAndApplySketchFile(file);
  };

  const handleCopySnippet = async () => {
    try {
      await navigator.clipboard.writeText(wifiSnippet);
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 2000);
    } catch {
      // Ignore if clipboard unavailable
    }
  };

  const handleDownloadCurrent = () => {
    const content = draftCode.trim().length > 0 ? draftCode : starterTemplate;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'esp32_door_lock.ino';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleSendTestSerial = async (e: React.FormEvent) => {
    e.preventDefault();
    setSerialTestError(null);
    if (!testSerialInput.trim()) {
      setSerialTestError('Enter a serial message such as "Door Unlocked" or "Door Locked".');
      return;
    }
    const res = await onSendSerialLine(testSerialInput.trim());
    if (res.error) {
      setSerialTestError(res.error);
    } else {
      setTestSerialInput('');
    }
  };

  return (
    <div className="space-y-6">
      {/* User's Existing Arduino Sketch Input */}
      <section
        aria-label="Your Arduino ESP32 Sketch"
        className="bg-white border border-slate-200 rounded-xl overflow-hidden"
      >
        <div className="p-5 sm:p-6 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Your Arduino / ESP32 Sketch
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Paste or upload your existing Arduino code here so the web monitor automatically detects your pins, PIN code, and Serial/Wi-Fi lock messages.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept=".ino,.cpp,.c,.h,.txt,text/plain"
              onChange={handleFileUpload}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Upload .ino</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setDraftCode(starterTemplate);
                setSaveError(null);
              }}
              className="px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Load Starter Template
            </button>
            <button
              type="button"
              onClick={handleDownloadCurrent}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Download .ino</span>
            </button>
          </div>
        </div>

        <form onSubmit={handleSave} className="p-5 sm:p-6 space-y-4">
          <div>
            <label
              htmlFor="arduino-sketch-input"
              className="block text-xs font-semibold text-slate-700 mb-2"
            >
              Arduino Sketch Source Code (.ino) — paste or drop a file here
            </label>
            <textarea
              id="arduino-sketch-input"
              rows={14}
              value={draftCode}
              onChange={(e) => setDraftCode(e.target.value)}
              onDrop={handleDropFile}
              onDragOver={(e) => e.preventDefault()}
              spellCheck={false}
              placeholder={`// Paste or drop your existing ESP32 / Arduino .ino file here...\nvoid setup() {\n  Serial.begin(115200);\n}\nvoid loop() {\n  // Serial.println("Door Unlocked");\n}`}
              className="w-full rounded-lg border border-slate-300 bg-[#11151C] text-slate-100 font-mono text-xs leading-relaxed p-4 focus:outline-none focus:ring-2 focus:ring-slate-900 placeholder:text-slate-500"
            />
          </div>

          {saveError && (
            <div
              role="alert"
              className="px-4 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs font-medium text-rose-700"
            >
              {saveError}
            </div>
          )}

          {saveMessage && (
            <div
              role="status"
              className="px-4 py-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-700"
            >
              {saveMessage}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-500 font-mono tabular-nums">
              {state.customSketch
                ? `Saved sketch active (${state.customSketch.parsed.lineCount} lines · updated ${new Date(state.customSketch.updatedAt).toLocaleTimeString()})`
                : 'No custom sketch saved yet'}
            </div>
            <div className="flex items-center gap-2">
              {state.customSketch && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={async () => {
                    await onClearCustomSketch();
                    setDraftCode('');
                    setSaveMessage(null);
                  }}
                  className="px-4 py-2 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Clear Saved Sketch
                </button>
              )}
              <button
                type="submit"
                disabled={isBusy}
                className="px-5 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-60"
              >
                Save & Analyze Sketch
              </button>
            </div>
          </div>
        </form>

        {/* Extracted Hardware Summary from Pasted Code */}
        {parsed && (
          <div
            data-testid="parsed-sketch-summary"
            className="border-t border-slate-200 bg-slate-50/70 p-5 sm:p-6"
          >
            <h3 className="text-sm font-semibold text-slate-900 mb-3">
              Detected Configuration from Your Sketch ({parsed.boardType})
            </h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
              <div className="bg-white border border-slate-200 rounded-lg p-3">
                <div className="text-slate-500">Detected PIN & Auto-Lock</div>
                <div className="mt-1 font-mono font-semibold text-slate-900">
                  {parsed.detectedPin ?? 'External'} ·{' '}
                  {parsed.detectedAutoLockSeconds
                    ? `${parsed.detectedAutoLockSeconds}s`
                    : `${state.settings.autoLockSeconds}s`}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-3">
                <div className="text-slate-500">Servo & LEDs</div>
                <div className="mt-1 font-mono font-semibold text-slate-900">
                  Servo: {parsed.servoPin ?? '—'} ({parsed.unlockedServoAngle}°) · R:{parsed.redLedPin ?? '—'} · G:{parsed.greenLedPin ?? '—'}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-3">
                <div className="text-slate-500">LCD & Serial Baud</div>
                <div className="mt-1 font-mono font-semibold text-slate-900">
                  I2C {parsed.lcdAddress ?? '—'} · {parsed.baudRate ? `${parsed.baudRate} baud` : 'No Serial.begin'}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-3">
                <div className="text-slate-500">Keypad / Aux Pins</div>
                <div className="mt-1 font-mono font-semibold text-slate-900 truncate">
                  {parsed.rowPins.length > 0
                    ? `R[${parsed.rowPins.join(',')}] C[${parsed.colPins.join(',')}]`
                    : parsed.buzzerPin
                      ? `Buzzer: ${parsed.buzzerPin}`
                      : 'Not detected'}
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Connect Physical ESP32 to Web Monitor */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Option 1: USB Serial Monitor Bridge */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                1. Monitor via USB Cable (Web Serial)
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                {usbConnected && usbDeviceName
                  ? `Connected to ${usbDeviceName} at ${baudRate} baud.`
                  : 'Connect directly over USB to mirror Serial status, PIN digits, and unlock events.'}
              </p>
            </div>
            {usbSupported && (
              <div className="flex items-center gap-2 shrink-0">
                <label htmlFor="firmware-usb-baud" className="sr-only">
                  USB Serial Baud Rate
                </label>
                <select
                  id="firmware-usb-baud"
                  data-testid="firmware-baud-select"
                  value={baudRate}
                  onChange={(e) => onChangeBaudRate(Number(e.target.value))}
                  className="px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-800"
                >
                  {BAUD_OPTIONS.map((rate) => (
                    <option key={rate} value={rate}>
                      {rate} baud
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={usbConnected ? onDisconnectUsb : onConnectUsb}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 ${
                    usbConnected
                      ? 'bg-rose-600 text-white hover:bg-rose-700'
                      : 'bg-slate-900 text-white hover:bg-slate-800'
                  }`}
                >
                  <Usb className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{usbConnected ? 'Disconnect USB' : 'Connect ESP32 USB'}</span>
                </button>
              </div>
            )}
          </div>

          {!usbSupported && (
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              USB Web Serial requires desktop Chrome or Edge. You can still use the Wi-Fi HTTP endpoint or test serial lines below.
            </p>
          )}

          {usbError && (
            <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
              {usbError}
            </p>
          )}

          <form onSubmit={handleSendTestSerial} className="space-y-2 pt-2 border-t border-slate-100">
            <label
              htmlFor="test-serial-line-input"
              className="block text-xs font-medium text-slate-700"
            >
              Simulate Incoming ESP32 Serial Output
            </label>
            <div className="flex items-center gap-2">
              <input
                id="test-serial-line-input"
                type="text"
                value={testSerialInput}
                onChange={(e) => setTestSerialInput(e.target.value)}
                placeholder='e.g. "Access Granted" or "Door Locked"'
                className="flex-1 px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
              <button
                type="submit"
                disabled={isBusy}
                className="px-3.5 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
              >
                Send Line
              </button>
            </div>
            {serialTestError && (
              <p className="text-xs text-rose-600">{serialTestError}</p>
            )}
          </form>
        </section>

        {/* Option 2: Wi-Fi HTTP Push */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                2. Monitor via Wi-Fi (HTTP POST)
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                Add this helper to your existing ESP32 sketch to push <span className="font-mono">LOCKED</span> / <span className="font-mono">UNLOCKED</span> updates over Wi-Fi.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopySnippet}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              {copiedSnippet ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copy Snippet</span>
                </>
              )}
            </button>
          </div>

          <pre className="p-3.5 rounded-lg bg-[#11151C] text-slate-200 font-mono text-[11px] leading-relaxed overflow-x-auto">
            <code>{wifiSnippet}</code>
          </pre>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onSimulateEsp32Sync('UNLOCKED')}
              className="px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Test ESP32 Unlock Sync
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onSimulateEsp32Sync('LOCKED')}
              className="px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Test ESP32 Lock Sync
            </button>
          </div>
        </section>
      </div>

      {/* Reference Pinout Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-slate-200">
          <h3 className="text-base font-semibold text-slate-900">
            Schematic Pinout Reference
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Standard pin mapping matching your ESP32 DevKit V1 circuit diagram
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600">
                <th className="py-3 px-5">Component</th>
                <th className="py-3 px-4">Component Pin</th>
                <th className="py-3 px-4">ESP32 GPIO</th>
                <th className="py-3 px-4">Wire Color</th>
                <th className="py-3 px-5">Function</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {HARDWARE_PIN_MAP.map((row, idx) => (
                <tr key={idx} className="hover:bg-slate-50/70">
                  <td className="py-3 px-5 font-medium text-slate-900 whitespace-nowrap">
                    {row.component}
                  </td>
                  <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">
                    {row.componentPin}
                  </td>
                  <td className="py-3 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                    {row.esp32Pin}
                  </td>
                  <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                    {row.wireColor}
                  </td>
                  <td className="py-3 px-5 text-slate-600">{row.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
