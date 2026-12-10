import { Fragment, useState } from 'react';
import { useApi, Outcome, Json, fmtTime } from '../components.jsx';

export default function History({ onUnauthorized }) {
  const [night, setNight] = useState(() => new URLSearchParams(window.location.search).get('night'));
  const [open, setOpen] = useState(null);
  const { data: nights, error } = useApi('/api/nights', { everyMs: 5000, onUnauthorized });
  const { data: decisions } = useApi(night ? `/api/nights/${encodeURIComponent(night)}` : null, { everyMs: 5000, onUnauthorized });

  const pick = (id) => {
    const key = id ?? '(none)';
    setNight(key); setOpen(null);
    window.history.replaceState({}, '', `/history?night=${encodeURIComponent(key)}`);
  };

  return (
    <div className="history">
      <section className="card nights">
        <h2>Nights</h2>
        {error && <p className="bad-text">{error}</p>}
        {nights && nights.length === 0 && <p className="sub">Nothing logged yet.</p>}
        <ul>
          {(nights || []).map((n) => {
            const key = n.sessionId ?? '(none)';
            return (
              <li key={key} className={key === night ? 'active' : ''} onClick={() => pick(n.sessionId)}>
                <div><code>{n.sessionId ?? '(no session id)'}</code>{n.ended && <span className="tag muted">ended</span>}</div>
                <div className="sub">
                  {n.events} events · {fmtTime(n.last)}
                  {n.holds > 0 && <span className="warn-text"> · {n.holds} hold</span>}
                  {n.declines > 0 && <span className="bad-text"> · {n.declines} decline</span>}
                  {n.errors > 0 && <span className="bad-text"> · {n.errors} error</span>}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
      <section className="card">
        <h2>{night ? <>Night <code>{night}</code></> : 'Pick a night'}</h2>
        {decisions && (
          <table>
            <thead><tr><th>Time</th><th>Seq</th><th>Type</th><th>Outcome</th><th>Reasons</th><th>Rules</th><th>Actions</th><th>Balance</th></tr></thead>
            <tbody>
              {decisions.map((d) => (
                <Fragment key={d.id}>
                  <tr className="clickable" onClick={() => setOpen(open === d.id ? null : d.id)}>
                    <td>{fmtTime(d.createdAt)}</td><td>{d.seq ?? '—'}</td><td>{d.type ?? '—'}</td>
                    <td><Outcome value={d.outcome} status={d.httpStatus} /></td>
                    <td>{d.reasonCodes.filter((r) => r !== 'NONE').join(', ')}</td>
                    <td>{d.matchedRules.join(', ')}</td><td>{d.actions.join(', ')}</td>
                    <td>{d.balanceAfter != null ? d.balanceAfter.toLocaleString() : ''}</td>
                  </tr>
                  {open === d.id && (
                    <tr className="detail"><td colSpan={8}>
                      <div className="grid">
                        <div><h3>Event</h3><Json value={d.event} /></div>
                        <div><h3>Response · HTTP {d.httpStatus} · {d.latencyMs} ms</h3><Json value={d.response} /></div>
                      </div>
                    </td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
