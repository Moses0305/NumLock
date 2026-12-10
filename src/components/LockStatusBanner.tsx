import React from 'react';
import { Lock, ShieldAlert, Unlock } from 'lucide-react';
import {
  DoorLockState,
  getRemainingAutoLockSeconds,
  getRemainingLockoutSeconds,
} from '../lib/doorLockEngine';

interface LockStatusBannerProps {
  state: DoorLockState;
  nowMs: number;
  usbConnected: boolean;
  usbDeviceName?: string | null;
  onToggleLock: () => void;
  isBusy: boolean;
}

export const LockStatusBanner: React.FC<LockStatusBannerProps> = ({
  state,
  nowMs,
  usbConnected,
  usbDeviceName = null,
  onToggleLock,
  isBusy,
}) => {
  const isLocked = state.status === 'LOCKED';
  const lockoutSec = getRemainingLockoutSeconds(state, nowMs);
  const autoLockSec = getRemainingAutoLockSeconds(state, nowMs);
  const hardwareOnline = state.esp32Connected || usbConnected;

  const formattedLastUpdate = new Date(state.lastUpdatedAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  return (
    <section
      aria-label="Door lock status overview"
      data-testid="lock-status-banner"
      data-lock-status={state.status}
      className="bg-white border border-slate-200 rounded-xl overflow-hidden"
    >
      <div className="p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
        <div className="flex items-start sm:items-center gap-4">
          <div
            className={`w-14 h-14 rounded-xl flex items-center justify-center shrink-0 border ${
              isLocked
                ? 'bg-rose-50 border-rose-200 text-rose-600'
                : 'bg-emerald-50 border-emerald-200 text-emerald-600'
            }`}
          >
            {lockoutSec > 0 ? (
              <ShieldAlert className="w-7 h-7" aria-hidden="true" />
            ) : isLocked ? (
              <Lock className="w-7 h-7" aria-hidden="true" />
            ) : (
              <Unlock className="w-7 h-7" aria-hidden="true" />
            )}
          </div>

          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>ESP32 Web Monitor</span>
              <span aria-hidden="true">·</span>
              <span>Last source: {state.lastSource}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{formattedLastUpdate}</span>
            </div>

            <div className="mt-1 flex flex-wrap items-baseline gap-3">
              <h1
                data-testid="door-status-heading"
                className={`text-2xl sm:text-3xl font-bold tracking-tight ${
                  isLocked ? 'text-rose-700' : 'text-emerald-700'
                }`}
              >
                {isLocked ? 'DOOR LOCKED' : 'DOOR UNLOCKED'}
              </h1>
              {lockoutSec > 0 && (
                <span className="text-sm font-semibold text-amber-700 font-mono tabular-nums">
                  Keypad cooldown: {lockoutSec}s
                </span>
              )}
              {!isLocked && autoLockSec !== null && (
                <span className="text-sm font-semibold text-emerald-700 font-mono tabular-nums">
                  Auto-locks in {autoLockSec}s
                </span>
              )}
              {!isLocked && autoLockSec === null && (
                <span className="text-sm font-medium text-slate-600">
                  {state.lastSource === 'ESP32 Hardware'
                    ? 'Hardware synced'
                    : 'Manual hold active'}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            disabled={isBusy}
            onClick={onToggleLock}
            className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 ${
              isLocked
                ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                : 'bg-rose-600 text-white hover:bg-rose-700'
            }`}
          >
            {isLocked ? (
              <>
                <Unlock className="w-4 h-4" aria-hidden="true" />
                <span>Unlock Door</span>
              </>
            ) : (
              <>
                <Lock className="w-4 h-4" aria-hidden="true" />
                <span>Lock Door</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Hardware Telemetry Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 border-t border-slate-200 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 bg-slate-50/60">
        <div className="px-4 sm:px-5 py-3">
          <div className="text-[11px] sm:text-xs font-medium text-slate-500">
            Deadbolt Servo (GPIO {state.customSketch?.parsed.servoPin ?? '16'})
          </div>
          <div className="mt-1 text-sm sm:text-base font-semibold font-mono tabular-nums text-slate-900 whitespace-nowrap">
            {state.servoAngle}°{' '}
            <span className="text-xs font-sans font-normal text-slate-500">
              {isLocked ? 'Engaged' : 'Retracted'}
            </span>
          </div>
        </div>

        <div className="px-4 sm:px-5 py-3 border-l border-slate-200 lg:border-l-0">
          <div className="text-[11px] sm:text-xs font-medium text-slate-500">Status LEDs</div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs sm:text-sm font-mono tabular-nums">
            <span className={`whitespace-nowrap ${state.redLedOn ? 'font-semibold text-rose-700' : 'text-slate-400'}`}>
              Red: {state.redLedOn ? 'ON' : 'OFF'}
            </span>
            <span className="text-slate-300 hidden sm:inline" aria-hidden="true">/</span>
            <span className={`whitespace-nowrap ${state.greenLedOn ? 'font-semibold text-emerald-700' : 'text-slate-400'}`}>
              Green: {state.greenLedOn ? 'ON' : 'OFF'}
            </span>
          </div>
        </div>

        <div className="px-4 sm:px-5 py-3">
          <div className="text-[11px] sm:text-xs font-medium text-slate-500">16x2 I2C LCD</div>
          <div className="mt-1 text-xs sm:text-sm font-mono text-slate-900 truncate">
            {state.lcdLine1}
            {state.lcdLine2 ? ` ${state.lcdLine2}` : ''}
          </div>
        </div>

        <div className="px-4 sm:px-5 py-3 border-l border-slate-200 lg:border-l-0">
          <div className="text-[11px] sm:text-xs font-medium text-slate-500">Monitor Link</div>
          <div className="mt-1 text-xs sm:text-sm font-mono tabular-nums text-slate-900 truncate">
            {hardwareOnline ? (
              <span className="font-semibold text-emerald-700">
                {usbConnected ? (usbDeviceName ?? 'USB Serial Live') : 'ESP32 Linked'}
              </span>
            ) : (
              <span className="text-slate-600">
                {state.customSketch ? 'Custom Sketch Ready' : 'Web Monitor'}
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
