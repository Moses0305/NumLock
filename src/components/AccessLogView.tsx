import React, { useMemo, useState } from 'react';
import { AccessEvent } from '../lib/doorLockEngine';

interface AccessLogViewProps {
  events: AccessEvent[];
  onClearLog: () => void;
  isBusy: boolean;
}

type LogFilter = 'ALL' | 'UNLOCKED' | 'LOCKED' | 'ALERTS';

export const AccessLogView: React.FC<AccessLogViewProps> = ({
  events,
  onClearLog,
  isBusy,
}) => {
  const [filter, setFilter] = useState<LogFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((evt) => {
      if (filter === 'UNLOCKED' && evt.action !== 'UNLOCKED') return false;
      if (
        filter === 'LOCKED' &&
        evt.action !== 'LOCKED' &&
        evt.action !== 'AUTO_LOCKED'
      ) {
        return false;
      }
      if (
        filter === 'ALERTS' &&
        evt.action !== 'DENIED' &&
        evt.action !== 'LOCKOUT'
      ) {
        return false;
      }
      if (!q) return true;
      return (
        evt.detail.toLowerCase().includes(q) ||
        evt.source.toLowerCase().includes(q) ||
        evt.action.toLowerCase().includes(q)
      );
    });
  }, [events, filter, searchQuery]);

  return (
    <section
      aria-label="Door access event history"
      className="bg-white border border-slate-200 rounded-xl overflow-hidden"
    >
      <div className="p-5 sm:p-6 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Access & Lock Event Log
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            Showing {filteredEvents.length} of {events.length} recorded events
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Segmented filter tabs */}
          <div
            role="group"
            aria-label="Filter log events"
            className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
          >
            {(
              [
                { id: 'ALL', label: 'All' },
                { id: 'UNLOCKED', label: 'Unlocked' },
                { id: 'LOCKED', label: 'Locked' },
                { id: 'ALERTS', label: 'Denied' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  filter === tab.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="log-search-input" className="sr-only">
              Search access log
            </label>
            <input
              id="log-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search events or source..."
              className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 w-48"
            />
          </div>

          <button
            type="button"
            disabled={isBusy || events.length === 0}
            onClick={onClearLog}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            Clear Log
          </button>
        </div>
      </div>

      {filteredEvents.length === 0 ? (
        <div className="p-12 text-center">
          <p className="text-sm font-medium text-slate-700">
            No matching access events
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Try unlocking or locking the door from the Live Monitor, or clear your search filter.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="py-3 px-5">Timestamp</th>
                <th className="py-3 px-4">Action</th>
                <th className="py-3 px-4">Source</th>
                <th className="py-3 px-4">Door State</th>
                <th className="py-3 px-5">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredEvents.map((evt) => {
                const formattedTime = new Date(evt.timestamp).toLocaleString([], {
                  month: 'short',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                });
                const actionColor =
                  evt.action === 'UNLOCKED'
                    ? 'text-emerald-700'
                    : evt.action === 'DENIED' || evt.action === 'LOCKOUT'
                      ? 'text-amber-700'
                      : 'text-rose-700';

                return (
                  <tr key={evt.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-5 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {formattedTime}
                    </td>
                    <td className={`py-3 px-4 font-semibold whitespace-nowrap ${actionColor}`}>
                      {evt.action.replace('_', ' ')}
                    </td>
                    <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                      {evt.source}
                    </td>
                    <td className="py-3 px-4 font-mono font-semibold whitespace-nowrap text-slate-800">
                      {evt.statusAfter}
                    </td>
                    <td className="py-3 px-5 text-slate-600">
                      {evt.detail}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
