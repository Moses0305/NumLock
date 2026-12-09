import React, { useEffect, useState } from 'react';
import { DoorLockSettings } from '../lib/doorLockEngine';

interface SettingsViewProps {
  settings: DoorLockSettings;
  onSaveSettings: (patch: Partial<DoorLockSettings>) => Promise<{ error?: string }>;
  isBusy: boolean;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onSaveSettings,
  isBusy,
}) => {
  const [pin, setPin] = useState(settings.configuredPin);
  const [autoLockSeconds, setAutoLockSeconds] = useState(String(settings.autoLockSeconds));
  const [maxFailedAttempts, setMaxFailedAttempts] = useState(String(settings.maxFailedAttempts));
  const [lockoutDurationSeconds, setLockoutDurationSeconds] = useState(
    String(settings.lockoutDurationSeconds)
  );
  const [lcdBacklight, setLcdBacklight] = useState(settings.lcdBacklight);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    setPin(settings.configuredPin);
    setAutoLockSeconds(String(settings.autoLockSeconds));
    setMaxFailedAttempts(String(settings.maxFailedAttempts));
    setLockoutDurationSeconds(String(settings.lockoutDurationSeconds));
    setLcdBacklight(settings.lcdBacklight);
  }, [settings]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedNotice(null);

    const parsedAutoLock = Number(autoLockSeconds);
    const parsedMaxAttempts = Number(maxFailedAttempts);
    const parsedLockout = Number(lockoutDurationSeconds);

    if (!/^\d{4,8}$/.test(pin.trim())) {
      setError('Access PIN must be 4 to 8 numeric digits (0-9).');
      return;
    }

    if (!Number.isFinite(parsedAutoLock) || parsedAutoLock < 0 || parsedAutoLock > 300) {
      setError('Auto-lock timer must be between 0 and 300 seconds.');
      return;
    }

    const res = await onSaveSettings({
      configuredPin: pin.trim(),
      autoLockSeconds: Math.round(parsedAutoLock),
      maxFailedAttempts: Math.round(parsedMaxAttempts),
      lockoutDurationSeconds: Math.round(parsedLockout),
      lcdBacklight,
    });

    if (res.error) {
      setError(res.error);
    } else {
      setSavedNotice('Door lock settings saved.');
      setTimeout(() => setSavedNotice(null), 3000);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
        <h2 className="text-lg font-semibold text-slate-900">
          Lock Security & Timing Settings
        </h2>
        <p className="text-xs text-slate-500 mt-1">
          Configure the keypad PIN code, auto-relock delay, and brute-force lockout protection.
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-5">
          <div>
            <label
              htmlFor="pin-input"
              className="block text-sm font-medium text-slate-800"
            >
              Keypad Access PIN (4–8 digits)
            </label>
            <input
              id="pin-input"
              type="text"
              inputMode="numeric"
              maxLength={8}
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              className="mt-1.5 w-full max-w-xs px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label
                htmlFor="autolock-input"
                className="block text-sm font-medium text-slate-800"
              >
                Auto-Lock Delay (seconds)
              </label>
              <input
                id="autolock-input"
                type="number"
                min={0}
                max={300}
                value={autoLockSeconds}
                onChange={(e) => setAutoLockSeconds(e.target.value)}
                className="mt-1.5 w-full px-3.5 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
              <p className="mt-1 text-xs text-slate-500">
                Set to 0 to keep door unlocked until manually locked.
              </p>
            </div>

            <div>
              <label
                htmlFor="max-attempts-input"
                className="block text-sm font-medium text-slate-800"
              >
                Max Failed Attempts
              </label>
              <input
                id="max-attempts-input"
                type="number"
                min={1}
                max={10}
                value={maxFailedAttempts}
                onChange={(e) => setMaxFailedAttempts(e.target.value)}
                className="mt-1.5 w-full px-3.5 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="lockout-duration-input"
                className="block text-sm font-medium text-slate-800"
              >
                Lockout Cooldown (seconds)
              </label>
              <input
                id="lockout-duration-input"
                type="number"
                min={5}
                max={300}
                value={lockoutDurationSeconds}
                onChange={(e) => setLockoutDurationSeconds(e.target.value)}
                className="mt-1.5 w-full px-3.5 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div className="flex items-center gap-3 pt-6">
              <input
                id="backlight-checkbox"
                type="checkbox"
                checked={lcdBacklight}
                onChange={(e) => setLcdBacklight(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              <label
                htmlFor="backlight-checkbox"
                className="text-sm font-medium text-slate-800"
              >
                16x2 LCD Backlight Enabled
              </label>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="px-4 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs font-medium text-rose-700"
            >
              {error}
            </div>
          )}

          {savedNotice && (
            <div
              role="status"
              className="px-4 py-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-700"
            >
              {savedNotice}
            </div>
          )}

          <div className="pt-2">
            <button
              type="submit"
              disabled={isBusy}
              className="px-5 py-2.5 rounded-lg text-sm font-semibold bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 transition-colors"
            >
              Save Configuration
            </button>
          </div>
        </form>
      </section>

      <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <h3 className="text-sm font-semibold text-slate-900">
          ESP32 REST API Integration
        </h3>
        <p className="text-xs text-slate-600 leading-relaxed">
          Your physical ESP32 (or Wokwi Wi-Fi simulation) can stay synced with this web monitor using two HTTP endpoints:
        </p>
        <div className="space-y-3 text-xs">
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
            <div className="font-mono font-semibold text-slate-900">
              GET /api/lock/state
            </div>
            <p className="text-slate-600 mt-1">
              Returns current <span className="font-mono">LOCKED</span> or{' '}
              <span className="font-mono">UNLOCKED</span> status so remote web clicks actuate the physical servo.
            </p>
          </div>
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
            <div className="font-mono font-semibold text-slate-900">
              POST /api/esp32/sync
            </div>
            <p className="text-slate-600 mt-1">
              Pushes physical keypad unlocks, wrong PIN alerts, and servo/LED states directly to this dashboard.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
};
