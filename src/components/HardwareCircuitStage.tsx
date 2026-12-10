import React from 'react';
import { DoorLockState, KEYPAD_LAYOUT, KeypadKey } from '../lib/doorLockEngine';

interface HardwareCircuitStageProps {
  state: DoorLockState;
  usbConnected?: boolean;
  usbDeviceName?: string | null;
  baudRate?: number;
  onKeypadPress: (key: KeypadKey) => void;
  isBusy: boolean;
}

const KEY_ACCESSIBLE_NAMES: Record<KeypadKey, string> = {
  '1': 'Keypad 1',
  '2': 'Keypad 2',
  '3': 'Keypad 3',
  A: 'Keypad A Quick Lock',
  '4': 'Keypad 4',
  '5': 'Keypad 5',
  '6': 'Keypad 6',
  B: 'Keypad B Toggle LCD Backlight',
  '7': 'Keypad 7',
  '8': 'Keypad 8',
  '9': 'Keypad 9',
  C: 'Keypad C Clear Entry',
  '*': 'Keypad Star Backspace',
  '0': 'Keypad 0',
  '#': 'Keypad Hash Submit PIN or Lock',
  D: 'Keypad D Toggle PIN Visibility',
};

export const HardwareCircuitStage: React.FC<HardwareCircuitStageProps> = ({
  state,
  usbConnected = false,
  usbDeviceName = null,
  baudRate = 115200,
  onKeypadPress,
  isBusy,
}) => {
  const isLocked = state.status === 'LOCKED';
  const backlightOn = state.settings.lcdBacklight;
  const parsed = state.customSketch?.parsed ?? null;
  const lcdAddr = parsed?.lcdAddress ?? '0x27';
  const servoPin = parsed?.servoPin ?? '16';
  const greenPin = parsed?.greenLedPin ?? '25';
  const redPin = parsed?.redLedPin ?? '26';
  const rowLabel = parsed?.rowPins.length ? parsed.rowPins.join(',') : '32,33,27,14';
  const colLabel = parsed?.colPins.length ? parsed.colPins.join(',') : '19,18,5,17';
  const boardTitle =
    parsed?.boardType === 'Arduino Uno'
      ? 'Arduino Uno'
      : usbDeviceName?.includes('Arduino')
        ? 'Arduino Uno'
        : 'ESP32';
  const boardSubtitle =
    boardTitle === 'Arduino Uno' ? 'ATmega328P' : 'WROOM-32';

  return (
    <section
      aria-label="Interactive ESP32 Door Lock Hardware Circuit"
      className="bg-[#23262D] border border-slate-800 rounded-xl p-4 sm:p-5 text-slate-100 relative overflow-hidden"
    >
      {/* Workbench header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 mb-4 border-b border-white/10">
        <div>
          <h2 className="text-base font-semibold text-white">
            Hardware Circuit Twin
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {usbConnected
              ? `Live USB mirror (${usbDeviceName ?? 'Serial'} · ${baudRate} baud) — physical actions reflect automatically`
              : `Click keys on the 4x4 keypad (PIN: ${state.settings.configuredPin}, press # to enter) or connect via USB`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums text-slate-300">
          {usbConnected && (
            <>
              <span className="text-emerald-400 font-semibold">USB {baudRate}</span>
              <span className="text-slate-600" aria-hidden="true">·</span>
            </>
          )}
          <span>I2C {lcdAddr}</span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span>Servo PWM GPIO {servoPin}: {state.servoAngle}°</span>
        </div>
      </div>

      {/* Circuit Schematic Grid matching user's diagram layout */}
      <div className="relative grid grid-cols-1 md:grid-cols-12 gap-4 sm:gap-5 items-center">
        {/* TOP-LEFT: Green & Red Status LEDs + Resistors */}
        <div className="md:col-span-4 flex flex-col items-center justify-center gap-5 bg-[#1B1E24] border border-white/10 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-400 self-start">
            Status LEDs (220Ω Series)
          </div>

          <div className="flex items-center justify-around w-full py-2">
            {/* Green LED (Unlocked) */}
            <div className="flex flex-col items-center gap-2" data-testid="green-led-indicator">
              <div className="relative flex items-center justify-center w-12 h-14">
                {state.greenLedOn && (
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 rounded-full bg-emerald-400/35 blur-md"
                  />
                )}
                <svg viewBox="0 0 40 52" className="w-10 h-12 relative z-10" aria-hidden="true">
                  {/* LED leads */}
                  <line x1="15" y1="32" x2="15" y2="50" stroke="#94A3B8" strokeWidth="2" />
                  <line x1="25" y1="32" x2="25" y2="50" stroke="#94A3B8" strokeWidth="2" />
                  {/* LED dome */}
                  <path
                    d="M11 30 L11 18 A9 9 0 0 1 29 18 L29 30 Z"
                    fill={state.greenLedOn ? '#22C55E' : '#14532D'}
                    stroke={state.greenLedOn ? '#86EFAC' : '#166534'}
                    strokeWidth="1.5"
                  />
                  {/* Rim */}
                  <rect
                    x="9"
                    y="29"
                    width="22"
                    height="4"
                    rx="1"
                    fill={state.greenLedOn ? '#4ADE80' : '#166534'}
                  />
                </svg>
              </div>
              {/* Resistor SVG */}
              <svg viewBox="0 0 64 14" className="w-14 h-3.5" aria-hidden="true">
                <line x1="0" y1="7" x2="14" y2="7" stroke="#64748B" strokeWidth="2" />
                <rect x="14" y="2" width="36" height="10" rx="3" fill="#D6B98C" />
                <rect x="20" y="2" width="4" height="10" fill="#DC2626" />
                <rect x="28" y="2" width="4" height="10" fill="#DC2626" />
                <rect x="36" y="2" width="4" height="10" fill="#78350F" />
                <rect x="43" y="2" width="3" height="10" fill="#D97706" />
                <line x1="50" y1="7" x2="64" y2="7" stroke="#64748B" strokeWidth="2" />
              </svg>
              <div className="text-center">
                <div
                  className={`text-xs font-mono font-semibold ${
                    state.greenLedOn ? 'text-emerald-400' : 'text-slate-500'
                  }`}
                >
                  Green: {state.greenLedOn ? 'ON' : 'OFF'}
                </div>
                <div className="text-[11px] font-mono text-slate-500">GPIO {greenPin}</div>
              </div>
            </div>

            {/* Red LED (Locked) */}
            <div className="flex flex-col items-center gap-2" data-testid="red-led-indicator">
              <div className="relative flex items-center justify-center w-12 h-14">
                {state.redLedOn && (
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 rounded-full bg-rose-500/40 blur-md"
                  />
                )}
                <svg viewBox="0 0 40 52" className="w-10 h-12 relative z-10" aria-hidden="true">
                  <line x1="15" y1="32" x2="15" y2="50" stroke="#94A3B8" strokeWidth="2" />
                  <line x1="25" y1="32" x2="25" y2="50" stroke="#94A3B8" strokeWidth="2" />
                  <path
                    d="M11 30 L11 18 A9 9 0 0 1 29 18 L29 30 Z"
                    fill={state.redLedOn ? '#EF4444' : '#450A0A'}
                    stroke={state.redLedOn ? '#FCA5A5' : '#7F1D1D'}
                    strokeWidth="1.5"
                  />
                  <rect
                    x="9"
                    y="29"
                    width="22"
                    height="4"
                    rx="1"
                    fill={state.redLedOn ? '#F87171' : '#7F1D1D'}
                  />
                </svg>
              </div>
              <svg viewBox="0 0 64 14" className="w-14 h-3.5" aria-hidden="true">
                <line x1="0" y1="7" x2="14" y2="7" stroke="#64748B" strokeWidth="2" />
                <rect x="14" y="2" width="36" height="10" rx="3" fill="#D6B98C" />
                <rect x="20" y="2" width="4" height="10" fill="#DC2626" />
                <rect x="28" y="2" width="4" height="10" fill="#DC2626" />
                <rect x="36" y="2" width="4" height="10" fill="#78350F" />
                <rect x="43" y="2" width="3" height="10" fill="#D97706" />
                <line x1="50" y1="7" x2="64" y2="7" stroke="#64748B" strokeWidth="2" />
              </svg>
              <div className="text-center">
                <div
                  className={`text-xs font-mono font-semibold ${
                    state.redLedOn ? 'text-rose-400' : 'text-slate-500'
                  }`}
                >
                  Red: {state.redLedOn ? 'ON' : 'OFF'}
                </div>
                <div className="text-[11px] font-mono text-slate-500">GPIO {redPin}</div>
              </div>
            </div>
          </div>
        </div>

        {/* TOP-CENTER: ESP32 DevKit V1 Microcontroller */}
        <div className="md:col-span-3 flex flex-col items-center justify-center">
          <div className="relative bg-[#14171D] border border-slate-700 rounded-lg px-4 py-3 w-40 shadow-inner flex flex-col items-center">
            {/* Wi-Fi Antenna Shield */}
            <div className="w-24 h-14 bg-gradient-to-b from-slate-600 to-slate-700 rounded-t-sm border border-slate-500 flex flex-col items-center justify-center">
              <span className="text-[11px] font-mono font-bold text-slate-200 tracking-wider">
                {boardTitle}
              </span>
              <span className="text-[9px] font-mono text-slate-300">
                {boardSubtitle}
              </span>
            </div>

            {/* Pin Header Rails */}
            <div className="w-full flex justify-between items-center my-3 px-0.5">
              <div className="flex flex-col gap-1">
                {Array.from({ length: 8 }).map((_, i) => (
                  <span key={`l-${i}`} className="w-1.5 h-1.5 rounded-full bg-amber-400/90" />
                ))}
              </div>
              <div className="text-center px-1">
                <div className="text-[10px] font-mono text-slate-400">
                  {parsed?.buzzerPin ? `Buzz ${parsed.buzzerPin}` : 'Arduino'}
                </div>
                <div
                  className={`mt-1 text-[10px] font-mono font-bold ${
                    isLocked ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {isLocked ? 'LOCKED' : 'OPEN'}
                </div>
              </div>
              <div className="flex flex-col gap-1">
                {Array.from({ length: 8 }).map((_, i) => (
                  <span key={`r-${i}`} className="w-1.5 h-1.5 rounded-full bg-amber-400/90" />
                ))}
              </div>
            </div>

            {/* Micro-USB Port */}
            <div className="w-10 h-3 bg-slate-400 rounded-b-sm border border-slate-300" />
          </div>
          <div className="mt-2 text-[11px] font-mono text-slate-400">
            {boardTitle === 'Arduino Uno' ? 'Arduino Uno R3' : 'ESP32 DevKit V1 (30-Pin)'}
          </div>
        </div>

        {/* TOP-RIGHT: 16x2 I2C LCD Module */}
        <div className="md:col-span-5 flex flex-col items-center justify-center">
          <div className="w-full max-w-sm bg-[#236B2A] border-2 border-[#1B5320] rounded-lg p-3 shadow-inner">
            <div className="flex items-center justify-between text-[10px] font-mono text-emerald-100/80 mb-1.5 px-1">
              <span>1602 I2C LCD (SDA 21 / SCL 22)</span>
              <span>Backlight: {backlightOn ? 'ON' : 'OFF'}</span>
            </div>

            {/* LCD Screen Glass */}
            <div
              data-testid="lcd-screen"
              className={`rounded border-4 border-[#131712] px-4 py-3.5 transition-colors duration-200 ${
                backlightOn ? 'bg-[#A6CE2A]' : 'bg-[#485719]'
              }`}
            >
              <div
                data-testid="lcd-line-1"
                className="font-mono text-lg sm:text-xl font-bold tracking-[0.12em] text-[#172806] h-7 leading-7 whitespace-pre overflow-hidden"
              >
                {state.lcdLine1 || ' '}
              </div>
              <div
                data-testid="lcd-line-2"
                className="font-mono text-lg sm:text-xl font-bold tracking-[0.12em] text-[#172806] h-7 leading-7 whitespace-pre overflow-hidden mt-1"
              >
                {state.lcdLine2 || ' '}
              </div>
            </div>
          </div>
        </div>

        {/* BOTTOM-LEFT & CENTER: 4x4 Membrane Keypad */}
        <div className="md:col-span-7 flex flex-col items-center">
          <div className="bg-[#343942] border-2 border-[#4B525E] rounded-xl p-3.5 shadow-inner">
            <div className="grid grid-cols-4 gap-2" role="group" aria-label="4x4 Matrix Keypad">
              {KEYPAD_LAYOUT.flat().map((key) => {
                const isDigit = /^[0-9]$/.test(key);
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={isBusy}
                    aria-label={KEY_ACCESSIBLE_NAMES[key]}
                    data-testid={`keypad-key-${key === '*' ? 'star' : key === '#' ? 'hash' : key}`}
                    onClick={() => onKeypadPress(key)}
                    className={`w-13 h-11 sm:w-15 sm:h-12 rounded-md font-mono text-base sm:text-lg font-bold text-white border transition-transform duration-100 active:translate-y-0.5 disabled:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                      isDigit
                        ? 'bg-[#3B82C4] hover:bg-[#4A91D4] border-[#7AB4EA]'
                        : 'bg-[#D94336] hover:bg-[#E55346] border-[#F08C84]'
                    }`}
                  >
                    {key}
                  </button>
                );
              })}
            </div>

            {/* 8-pin Ribbon Connector Visual matching schematic */}
            <div className="mt-2.5 flex flex-col items-center">
              <div className="w-24 h-2.5 bg-slate-200 rounded-sm border border-slate-400 flex items-center justify-around px-1">
                {Array.from({ length: 8 }).map((_, idx) => (
                  <span
                    key={idx}
                    className={`w-1.5 h-1.5 rounded-xs ${
                      idx < 4 ? 'bg-emerald-600' : 'bg-blue-600'
                    }`}
                  />
                ))}
              </div>
              <div className="mt-1 text-[11px] font-mono text-slate-400">
                Rows: GPIO {rowLabel} · Cols: GPIO {colLabel}
              </div>
            </div>
          </div>
        </div>

        {/* BOTTOM-RIGHT: SG90 Micro Servo Motor */}
        <div className="md:col-span-5 flex flex-col items-center justify-center bg-[#1B1E24] border border-white/10 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-400 self-start mb-1">
            SG90 Deadbolt Servo (GPIO {servoPin})
          </div>

          <div className="relative flex items-center justify-center py-2">
            <svg viewBox="0 0 180 120" className="w-48 h-32 overflow-visible" aria-hidden="true">
              {/* Orange Signal Wire */}
              <path
                d="M 10 85 L 32 85"
                stroke="#F59E0B"
                strokeWidth="3"
                fill="none"
              />
              {/* Red +5V Wire */}
              <path
                d="M 10 92 L 32 92"
                stroke="#EF4444"
                strokeWidth="3"
                fill="none"
              />
              {/* Black GND Wire */}
              <path
                d="M 10 99 L 32 99"
                stroke="#64748B"
                strokeWidth="3"
                fill="none"
              />

              {/* Mounting Ears */}
              <rect x="34" y="62" width="14" height="36" rx="2" fill="#4B5563" />
              <rect x="132" y="62" width="14" height="36" rx="2" fill="#4B5563" />

              {/* Servo Main Body */}
              <rect
                x="46"
                y="54"
                width="88"
                height="52"
                rx="4"
                fill="#6B7280"
                stroke="#9CA3AF"
                strokeWidth="1.5"
              />
              {/* Gear Housing Cylinder */}
              <circle
                cx="78"
                cy="80"
                r="22"
                fill="#9CA3AF"
                stroke="#D1D5DB"
                strokeWidth="1.5"
              />

              {/* Rotating White Servo Horn (0° = straight up, 90° = clockwise horizontal) */}
              <g
                style={{
                  transform: `rotate(${state.servoAngle}deg)`,
                  transformOrigin: '78px 80px',
                  transition: 'transform 320ms cubic-bezier(0.16, 1, 0.3, 1)',
                }}
              >
                <path
                  d="M71 80 L73 24 A5 5 0 0 1 83 24 L85 80 A7 7 0 0 1 71 80 Z"
                  fill="#F8FAFC"
                  stroke="#CBD5E1"
                  strokeWidth="1.5"
                />
                <circle cx="78" cy="30" r="1.8" fill="#64748B" />
                <circle cx="78" cy="40" r="1.8" fill="#64748B" />
                <circle cx="78" cy="50" r="1.8" fill="#64748B" />
                <circle cx="78" cy="80" r="5" fill="#E2E8F0" stroke="#475569" strokeWidth="1.5" />
              </g>
            </svg>
          </div>

          <div
            data-testid="servo-angle-readout"
            className="text-center font-mono tabular-nums"
          >
            <span
              className={`text-sm font-semibold ${
                isLocked ? 'text-rose-400' : 'text-emerald-400'
              }`}
            >
              {state.servoAngle}° — {isLocked ? 'Deadbolt Locked' : 'Deadbolt Unlocked'}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
};
