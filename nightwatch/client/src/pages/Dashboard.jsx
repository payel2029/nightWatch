import { useApi, Outcome, Stat, fmtTime, fmtNum } from '../components.jsx';

const ORDER = ['APPROVE', 'HOLD', 'DECLINE', 'ACK'];
const BAR_CLASS = { APPROVE: 'ok', HOLD: 'warn', DECLINE: 'bad', ACK: 'muted' };

export default function Dashboard({ status, onUnauthorized, go }) {
  const { data: stats, error } = useApi('/api/stats', { everyMs: 3000, onUnauthorized });
  const db = status && status.db;
  const outcomes = stats ? Object.entries(stats.byOutcome) : [];
  outcomes.sort(([a], [b]) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  const max = Math.max(1, ...outcomes.map(([, n]) => n));

  return (
    <>
      <div className="stats">
        <Stat label="Decisions logged" value={fmtNum(stats && stats.total)} sub={db ? (db.storage === 'mongodb' ? 'stored in MongoDB' : 'kept in memory') : ''} />
        <Stat label="Nights seen" value={fmtNum(stats && stats.nights)} sub={status ? `${status.liveNights} live in the engine` : ''} />
        <Stat label="Average answer time" value={stats ? `${stats.avgLatencyMs} ms` : '—'} sub="time inside the server" />
        <Stat label="Uptime" value={status ? `${Math.floor(status.uptimeSec / 60)} min` : '—'} sub={status ? `Node ${status.node}` : ''} />
      </div>
      {error && <div className="card bad-text">Could not load stats: {error}</div>}

      <div className="grid">
        <section className="card">
          <h2>Outcomes</h2>
          {outcomes.length === 0 && <p className="sub">No decisions yet. Send an event or run a replay.</p>}
          {outcomes.map(([k, n]) => (
            <div className="bar-row" key={k}>
              <span className="bar-label">{k}</span>
              <span className="bar"><span className={`bar-fill ${BAR_CLASS[k] || 'bad'}`} style={{ width: `${(n / max) * 100}%` }} /></span>
              <span className="bar-num">{n}</span>
            </div>
          ))}
        </section>
        <section className="card">
          <h2>Storage</h2>
          {db && (
            <dl className="kv">
              <dt>Decision log</dt><dd>{db.storage === 'mongodb' ? 'MongoDB' : 'In memory (lost on restart)'}</dd>
              <dt>Connection</dt><dd>{db.state}{db.mode !== 'off' ? ` (${db.mode === 'memory' ? 'dev in-memory server' : 'MONGODB_URI'})` : ' (MONGODB_URI not set)'}</dd>
              {db.database && <><dt>Database</dt><dd>{db.database}</dd></>}
              {db.error && <><dt>Last error</dt><dd className="bad-text">{db.error}</dd></>}
            </dl>
          )}
          <p className="sub">The rule engine itself never waits for the database: decisions are answered from memory and logged afterwards.</p>
        </section>
      </div>

      <section className="card">
        <h2>Latest decisions</h2>
        <table>
          <thead><tr><th>Time</th><th>Night</th><th>Seq</th><th>Type</th><th>Outcome</th><th>Reasons</th><th>Rules</th><th>ms</th></tr></thead>
          <tbody>
            {(stats ? stats.recent : []).map((d) => (
              <tr key={d.id} className="clickable" onClick={() => go(`/history?night=${encodeURIComponent(d.sessionId ?? '(none)')}`)}>
                <td>{fmtTime(d.createdAt)}</td><td><code>{d.sessionId ?? '—'}</code></td><td>{d.seq ?? '—'}</td><td>{d.type ?? '—'}</td>
                <td><Outcome value={d.outcome} status={d.httpStatus} /></td>
                <td>{d.reasonCodes.filter((r) => r !== 'NONE').join(', ')}</td><td>{d.matchedRules.join(', ')}</td><td>{d.latencyMs}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
