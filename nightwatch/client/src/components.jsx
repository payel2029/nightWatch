import { useCallback, useEffect, useRef, useState } from 'react';
import { getJSON, UnauthorizedError } from './api.js';

/** Load JSON from the dashboard API, optionally re-polling every `everyMs`. */
export function useApi(path, { everyMs = 0, onUnauthorized } = {}) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const unauth = useRef(onUnauthorized);
  unauth.current = onUnauthorized;

  const load = useCallback(async () => {
    if (!path) return;
    try { setData(await getJSON(path)); setError(null); } catch (e) {
      if (e instanceof UnauthorizedError && unauth.current) unauth.current();
      setError(e.message);
    }
  }, [path]);

  useEffect(() => {
    load();
    if (!everyMs) return undefined;
    const id = setInterval(load, everyMs);
    return () => clearInterval(id);
  }, [load, everyMs]);
  return { data, error, reload: load };
}

const OUTCOME_CLASS = { APPROVE: 'ok', ACK: 'muted', HOLD: 'warn', DECLINE: 'bad' };
export function Outcome({ value, status }) {
  const cls = status >= 400 ? 'bad' : OUTCOME_CLASS[value] || 'muted';
  return <span className={`tag ${cls}`}>{value}</span>;
}

export const Json = ({ value }) => (
  <pre className="json">{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>
);

export const fmtTime = (d) => (d ? new Date(d).toLocaleTimeString() : '');
export const fmtNum = (n) => (typeof n === 'number' ? n.toLocaleString() : '—');

export function Stat({ label, value, sub }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

/** Fixture picker shared by the Send and Replay pages. */
export function FixturePicker({ value, onChange, onUnauthorized }) {
  const { data } = useApi('/api/fixtures', { onUnauthorized });
  useEffect(() => {
    if (data && data.length && !value) onChange(data[0].name);
  }, [data, value, onChange]);
  return (
    <select value={value || ''} onChange={(e) => onChange(e.target.value)}>
      {(data || []).map((f) => (
        <option key={f.name} value={f.name}>{f.name} ({f.deliveries} deliveries)</option>
      ))}
    </select>
  );
}
