// Small fetch helpers. The dashboard token (only needed when the server sets NW_DASHBOARD_TOKEN) is kept in localStorage.
const TOKEN_KEY = 'nw-dashboard-token';
export const getToken = () => localStorage.getItem(TOKEN_KEY) || '';
export const setToken = (t) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export class UnauthorizedError extends Error {}

export async function getJSON(path) {
  const r = await fetch(path, { headers: { 'x-dashboard-token': getToken() } });
  if (r.status === 401) throw new UnauthorizedError('Dashboard token required');
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

/** POST an event (object or raw string) to /decide; returns {status, body, ms}. */
export async function postDecide(ev) {
  const t0 = performance.now();
  const r = await fetch('/decide', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof ev === 'string' ? ev : JSON.stringify(ev),
  });
  const text = await r.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body, ms: Math.round(performance.now() - t0) };
}
