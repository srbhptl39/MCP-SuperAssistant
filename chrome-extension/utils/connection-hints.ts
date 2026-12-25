// User-facing hints for connection problems. Pure functions, so they are easy to test.
import { connectFail } from './telemetry-core';

/** One line telling the user what to fix when a connect attempt failed. */
export function connectHint(message: string | undefined, type: string, url: string): string {
  const reason = connectFail(message);
  const isWsUrl = /^wss?:/i.test(url);
  if (type === 'websocket' && !isWsUrl)
    return 'The WebSocket connection type needs an address starting with ws://, for example ws://localhost:3006/message.';
  if (type !== 'websocket' && isWsUrl)
    return 'For an address starting with ws://, set the connection type to WebSocket, or use http://localhost:3006/sse.';
  if (reason === 'session' || reason === 'bad_config') {
    if (type === 'sse' && !/\/sse\/?$/.test(url))
      return 'With this connection type the address ends in /sse, for example http://localhost:3006/sse.';
    if (type === 'streamable-http' && /\/sse\/?$/.test(url))
      return 'Streamable HTTP uses /mcp, for example http://localhost:3006/mcp. Or change the connection type to SSE.';
    return 'Your computer did not accept this address. Check the address and connection type under Advanced.';
  }
  if (reason === 'timeout') return `Your computer did not answer at ${url} in time. Check that the helper is still running.`;
  return `The computer connection is not running at ${url}. Start it again, then click Reconnect. Steps are under Advanced, Connection.`;
}

/** A notice when the connected proxy is ours and older than 0.1.9 (0.1.8 crashes on a second connection). */
export function proxyNotice(name?: string, version?: string): string | undefined {
  if (!name || !/superassistant/i.test(name) || !version) return undefined;
  const [maj, min, pat] = version.split('.').map(n => parseInt(n, 10) || 0);
  if (maj > 0 || min > 1 || pat >= 9) return undefined;
  return `The helper on your computer (${version}) is out of date and drops the connection. Restart it with @srbhptl39/mcp-superassistant-proxy@latest.`;
}

/** A notice when the proxy is connected but lists no tools: its config has no working server. */
export function zeroToolsNotice(tools: number): string | undefined {
  if (tools !== 0) return undefined;
  return 'Connected, but there are no tools yet. Check that config.json lists at least one entry under "mcpServers"; the helper window shows why one failed to start.';
}

/** Error text for a call to a tool that does not exist: the AI reads it and can retry with a real name. */
export function toolNotFoundHint(toolName: string, available: string[]): string {
  const short = (n: string) => n.slice(n.lastIndexOf('.') + 1).toLowerCase();
  const match = available.find(n => short(n) === short(toolName));
  const list = available.slice(0, 60).join(', ');
  return (
    `Tool "${toolName}" does not exist.` +
    (match ? ` Did you mean "${match}"?` : '') +
    (list ? ` Available tools: ${list}${available.length > 60 ? ', ...' : ''}.` : '')
  );
}
