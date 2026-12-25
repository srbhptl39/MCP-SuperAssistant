// Run: npx tsx --test chrome-extension/utils/connection-hints.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectHint, proxyNotice, toolNotFoundHint } from './connection-hints';

test('connectHint', () => {
  assert.match(connectHint('fetch failed', 'sse', 'http://localhost:3006/sse'), /computer connection is not running/);
  assert.match(connectHint("The URL's scheme must be either 'ws' or 'wss'", 'websocket', 'http://localhost:3006'), /ws:\/\//);
  assert.match(connectHint('x', 'sse', 'ws://localhost:3006/message'), /connection type to WebSocket/);
  assert.match(connectHint('SSE error: Non-200 status code (404)', 'sse', 'http://localhost:3006/mcp'), /ends in \/sse/);
  assert.match(connectHint('Error POSTing to endpoint (HTTP 404)', 'streamable-http', 'http://localhost:3006/sse'), /uses \/mcp/);
  assert.match(connectHint('Request timed out', 'sse', 'http://localhost:3006/sse'), /did not answer/);
});

test('proxyNotice', () => {
  assert.match(proxyNotice('mcp-superassistant-proxy', '0.1.8')!, /out of date/);
  assert.equal(proxyNotice('mcp-superassistant-proxy', '0.1.9'), undefined);
  assert.equal(proxyNotice('mcp-superassistant-proxy', '0.2.0'), undefined);
  assert.equal(proxyNotice('mcp-superassistant-proxy', '1.0.0'), undefined);
  assert.equal(proxyNotice('some-other-server', '0.0.1'), undefined);
  assert.equal(proxyNotice(undefined, undefined), undefined);
});

test('toolNotFoundHint', () => {
  const h = toolNotFoundHint('read_file', ['fs.read_file', 'fs.write_file']);
  assert.match(h, /Did you mean "fs.read_file"/);
  assert.match(h, /Available tools: fs.read_file, fs.write_file/);
  assert.doesNotMatch(toolNotFoundHint('zzz', ['a.b']), /Did you mean/);
});

test('zeroToolsNotice only for an empty tool list; proxy notice wins', async () => {
  const { zeroToolsNotice, proxyNotice } = await import('./connection-hints');
  assert.match(zeroToolsNotice(0) ?? '', /no tools.*config\.json/s);
  assert.equal(zeroToolsNotice(3), undefined);
  assert.equal(zeroToolsNotice(-1), undefined); // not listed yet
  const old = proxyNotice('mcp-superassistant-proxy', '0.1.8');
  assert.equal(old ?? zeroToolsNotice(0), old);
});
