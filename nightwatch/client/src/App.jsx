import { useCallback, useEffect, useState } from 'react';
import { useApi } from './components.jsx';
import { getToken, setToken } from './api.js';
import Dashboard from './pages/Dashboard.jsx';
import SendEvent from './pages/SendEvent.jsx';
import Replay from './pages/Replay.jsx';
import History from './pages/History.jsx';

const PAGES = [
  { path: '/', label: 'Dashboard', Component: Dashboard },
  { path: '/send', label: 'Send event', Component: SendEvent },
  { path: '/replay', label: 'Replay', Component: Replay },
  { path: '/history', label: 'History', Component: History },
];

function usePath() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const go = useCallback((p) => { window.history.pushState({}, '', p); setPath(window.location.pathname); }, []);
  return [path, go];
}

export default function App() {
  const [path, go] = usePath();
  const [needToken, setNeedToken] = useState(false);
  const [tokenKey, setTokenKey] = useState(0); // bump to re-fetch after a token change
  const { data: status, error } = useApi('/api/status', { everyMs: 5000 });
  const page = PAGES.find((p) => p.path === path) || PAGES[0];
  const onUnauthorized = useCallback(() => setNeedToken(true), []);

  const db = status && status.db;
  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <h1>Night Watch</h1>
          <span className="sub">Real-time rule engine</span>
        </div>
        <nav>
          {PAGES.map((p) => (
            <a key={p.path} href={p.path} className={p === page ? 'active' : ''}
              onClick={(e) => { e.preventDefault(); go(p.path); }}>{p.label}</a>
          ))}
        </nav>
        <div className="pills">
          <span className="pill"><span className={`dot ${status ? 'ok' : error ? 'bad' : ''}`} />{status ? 'API up' : error ? 'API down' : '…'}</span>
          <span className="pill" title={db && db.error ? db.error : ''}>
            <span className={`dot ${db && db.storage === 'mongodb' ? 'ok' : 'warn'}`} />
            {db ? (db.storage === 'mongodb' ? `MongoDB: ${db.database}` : 'Memory only') : '…'}
          </span>
        </div>
      </header>

      {needToken && (
        <form className="card token" onSubmit={(e) => {
          e.preventDefault(); setToken(new FormData(e.currentTarget).get('token')); setNeedToken(false); setTokenKey((k) => k + 1);
        }}>
          <strong>This server needs a dashboard token.</strong>
          <input name="token" type="password" placeholder="NW_DASHBOARD_TOKEN" defaultValue={getToken()} autoFocus />
          <button className="primary">Save</button>
        </form>
      )}

      <main key={tokenKey}>
        <page.Component status={status} onUnauthorized={onUnauthorized} go={go} />
      </main>
    </div>
  );
}
