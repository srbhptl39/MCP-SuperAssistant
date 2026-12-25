// Pure helpers (no chrome APIs), checked by lib.test.ts.
import type { ConnectionType } from './mcp';

const PACKAGE = 'npx -y @srbhptl39/mcp-superassistant-proxy@latest';
const FLAG: Record<ConnectionType, string> = { sse: 'sse', 'streamable-http': 'streamableHttp', websocket: 'ws' };

/** The command to run; flags appear only when the saved settings differ from the defaults. */
export const serverCommand = (type: ConnectionType, uri: string, config = false) => {
  let port = '';
  try {
    const p = new URL(uri).port;
    if (p && p !== '3006') port = ` --port ${p}`;
  } catch {
    /* default port */
  }
  const transport = config || type !== 'sse' ? ` --outputTransport ${FLAG[type] ?? 'sse'}` : '';
  return `${PACKAGE}${config ? ' --config ./config.json' : ''}${transport}${port}`;
};

/** Turns a value from the address bar into one site's permission pattern; null if it is not a plain web origin. */
export const parseSite = (value: string | null): { host: string; pattern: string } | null => {
  try {
    const u = new URL(value ?? '');
    // "*" is legal in a URL host but would widen the permission to many sites.
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.hostname.includes('*')) return null;
    return { host: u.hostname, pattern: `${u.protocol}//${u.hostname}/*` };
  } catch {
    return null;
  }
};

/** A granted origin in the form chrome.permissions expects. */
export const originPattern = (origin: string) => (origin.endsWith('/*') ? origin : `${origin.replace(/\/$/, '')}/*`);
