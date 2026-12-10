import React from 'react';
import { Usb } from 'lucide-react';
import { DoorLockState } from '../lib/doorLockEngine';

interface LiveControlsSidebarProps {
  state: DoorLockState;
  usbConnected: boolean;
  usbDeviceName: string | null;
  usbSupported: boolean;
  usbError: string | null;
  baudRate: number;
  onChangeBaudRate: (baud: number) => void;
  onConnectUsb: () => void;
  onDisconnectUsb: () => void;
  onViewAllLog: () => void;
  onOpenFirmware: () => void;
}

const BAUD_OPTIONS = [115200, 9600, 57600, 38400, 19200] as const;

const KEY_LEGEND: { keyLabel: string; action: string }[] = [
  { keyLabel: '0 – 9', action: 'Enter PIN digits' },
  { keyLabel: '#', action: 'Submit PIN / Lock if open' },
  { keyLabel: '*', action: 'Backspace last digit' },
  { keyLabel: 'A', action: 'Quick lock immediately' },
  { keyLabel: 'B', action: 'Toggle LCD backlight' },
  { keyLabel: 'C', action: 'Clear entered digits' },
  { keyLabel: 'D', action: 'Show / mask PIN on LCD' },
];

export const LiveControlsSidebar: React.FC<LiveControlsSidebarProps> = ({
  state,
  usbConnected,
  usbDeviceName,
  usbSupported,
  usbError,
  baudRate,
  onChangeBaudRate,
  onConnectUsb,
  onDisconnectUsb,
  onViewAllLog,
  onOpenFirmware,
}) => {
  const recentEvents = state.events.slice(0, 5);
  const recentSerial = state.serialLog.slice(0, 5);
  const customParsed = state.customSketch?.parsed ?? null;

  return (
    <aside className="flex flex-col gap-6">
      {/* Loaded Sketch & Hardware Link */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">
            ESP32 Sketch & Connection
          </h3>
          <button
            type="button"
            onClick={onOpenFirmware}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline whitespace-nowrap shrink-0"
          >
            {state.customSketch ? 'Edit Sketch' : 'Input Your Code'}
          </button>
        </div>

        <div className="text-xs text-slate-600 space-y-1">
          <div>
            Sketch:{' '}
            <span className="font-mono font-semibold text-slate-900">
              {state.customSketch
                ? `${customParsed?.boardType ?? 'Custom'} (${state.customSketch.parsed.lineCount} lines)`
                : 'Default Circuit Profile'}
            </span>
          </div>
          {customParsed && (
            <div className="font-mono text-[11px] text-slate-500">
              PIN: {customParsed.detectedPin ?? state.settings.configuredPin} · Servo:{' '}
              {customParsed.servoPin ?? '16'} · Auto-lock: {state.settings.autoLockSeconds}s
            </div>
          )}
          {usbConnected && usbDeviceName && (
            <div className="font-mono text-[11px] font-medium text-emerald-700">
              USB: {usbDeviceName} ({baudRate} baud)
            </div>
          )}
        </div>

        {usbSupported && (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <label htmlFor="sidebar-usb-baud" className="sr-only">
                USB Serial Baud Rate
              </label>
              <select
                id="sidebar-usb-baud"
                data-testid="sidebar-baud-select"
                value={baudRate}
                onChange={(e) => onChangeBaudRate(Number(e.target.value))}
                className="px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-800"
              >
                {BAUD_OPTIONS.map((rate) => (
                  <option key={rate} value={rate}>
                    {rate}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="sidebar-usb-button"
                onClick={usbConnected ? onDisconnectUsb : onConnectUsb}
                className={`flex-1 inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  usbConnected
                    ? 'bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100'
                    : 'bg-slate-900 text-white hover:bg-slate-800'
                }`}
              >
                <Usb className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {usbConnected ? 'Disconnect USB' : 'Connect ESP32 USB'}
                </span>
              </button>
            </div>
            {usbError && (
              <p className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                {usbError}
              </p>
            )}
          </div>
        )}

        {recentSerial.length > 0 && (
          <div className="pt-2 border-t border-slate-100">
            <div className="text-[11px] font-medium text-slate-500 mb-1.5">
              Latest ESP32 Feed
            </div>
            <div className="bg-[#11151C] rounded-lg p-2.5 font-mono text-[11px] text-slate-200 space-y-1 max-h-28 overflow-y-auto">
              {recentSerial.map((entry) => (
                <div key={entry.id} className="truncate">
                  <span className="text-slate-500 mr-1.5">
                    {new Date(entry.timestamp).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                  <span>{entry.line}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Recent Activity */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Recent Events
          </h3>
          <button
            type="button"
            onClick={onViewAllLog}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline whitespace-nowrap shrink-0"
          >
            View full log
          </button>
        </div>

        {recentEvents.length === 0 ? (
          <p className="mt-4 text-xs text-slate-500">
            No lock or keypad events recorded yet.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100 border-t border-slate-100">
            {recentEvents.map((evt) => {
              const time = new Date(evt.timestamp).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              });
              const tone =
                evt.action === 'UNLOCKED'
                  ? 'text-emerald-700'
                  : evt.action === 'DENIED' || evt.action === 'LOCKOUT'
                    ? 'text-amber-700'
                    : 'text-rose-700';
              return (
                <li key={evt.id} className="py-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className={`font-semibold ${tone}`}>
                      {evt.action.replace('_', ' ')}
                    </span>
                    <span className="font-mono tabular-nums text-slate-400">
                      {time}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5 line-clamp-2">
                    {evt.detail}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Keypad Function Guide */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <h3 className="text-sm font-semibold text-slate-900">
          Keypad Controls
        </h3>
        <p className="text-xs text-slate-500 mt-1">
          Active access PIN:{' '}
          <span className="font-mono font-semibold text-slate-800">
            {state.settings.configuredPin}
          </span>
        </p>

        <dl className="mt-4 divide-y divide-slate-100 border-t border-slate-100">
          {KEY_LEGEND.map((item) => (
            <div
              key={item.keyLabel}
              className="py-2 flex items-center justify-between gap-3 text-xs"
            >
              <dt className="font-mono font-semibold text-slate-800">
                [{item.keyLabel}]
              </dt>
              <dd className="text-slate-600 text-right">{item.action}</dd>
            </div>
          ))}
        </dl>
      </div>

      {/* Reference Circuit Image */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Reference Circuit Diagram
          </h3>
          <button
            type="button"
            onClick={onOpenFirmware}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline whitespace-nowrap shrink-0"
          >
            Pinout & Code
          </button>
        </div>
        <div className="rounded-lg overflow-hidden border border-slate-200 bg-[#2D2D2D]">
          <img
            src="/assets/aistudio/940858421_1161474679802444_5985187084501404490_n_46133400.png"
            alt="ESP32 door lock schematic with 16x2 I2C LCD, 4x4 keypad, SG90 servo motor, and red and green LEDs"
            referrerPolicy="no-referrer"
            className="w-full h-auto object-contain"
          />
        </div>
      </div>
    </aside>
  );
};
