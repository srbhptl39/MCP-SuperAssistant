import assert from 'node:assert/strict';
import { test } from 'node:test';
import { originPattern, parseSite, serverCommand } from './lib';

const base = 'npx -y @srbhptl39/mcp-superassistant-proxy@latest';

test('default settings need no flags', () => {
  assert.equal(serverCommand('sse', 'http://localhost:3006/sse'), base);
  assert.equal(serverCommand('sse', 'not a url'), base);
});

test('changed settings and config files add flags', () => {
  assert.equal(serverCommand('websocket', 'ws://localhost:4000/message'), `${base} --outputTransport ws --port 4000`);
  assert.equal(
    serverCommand('sse', 'http://localhost:3006/sse', true),
    `${base} --config ./config.json --outputTransport sse`,
  );
});

test('only plain web origins become permissions', () => {
  assert.deepEqual(parseSite('https://example.com:8443/a?b'), {
    host: 'example.com',
    pattern: 'https://example.com/*',
  });
  for (const bad of [
    null,
    '',
    'example.com',
    'file:///etc',
    'chrome://settings',
    'https://*',
    'https://*.com',
    '<all_urls>',
  ])
    assert.equal(parseSite(bad), null, String(bad));
});

test('origin patterns', () => {
  assert.equal(originPattern('https://a.com'), 'https://a.com/*');
  assert.equal(originPattern('https://a.com/'), 'https://a.com/*');
  assert.equal(originPattern('*://*.a.com/*'), '*://*.a.com/*');
});
