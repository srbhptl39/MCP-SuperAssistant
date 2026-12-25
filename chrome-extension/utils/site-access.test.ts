// Run: npx tsx --test chrome-extension/utils/site-access.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OPTIONAL_CHAT_ORIGINS, canAccess, isSignInPath, originPattern, siteOrigin, userOrigins } from './site-access';

test('originPattern: own origin, no port, web pages only', () => {
  assert.equal(originPattern('https://a.example.com:8443/x?y=1'), 'https://a.example.com/*');
  assert.equal(originPattern('http://localhost:3000/'), 'http://localhost/*');
  assert.equal(originPattern('chrome://extensions'), null);
  assert.equal(originPattern(undefined), null);
});

test('userOrigins: only what the manifest does not already give', () => {
  const manifest = ['*://*.github.com/*', '*://*.x.com/i/grok*', 'http://*/*', '<all_urls>'];
  const own = ['*://*.github.com/*', 'https://gist.github.com/*', '*://*.x.com/*'];
  assert.deepEqual(userOrigins(own, manifest), []);
  const added = ['https://example.com/*', 'https://evilgithub.com/*', '<all_urls>', '*://*/*'];
  assert.deepEqual(userOrigins([...own, ...added], manifest), added);
});

test('isSignInPath', () => {
  for (const p of ['/login', '/sign_in', '/signin/x', '/auth/start', '/u/log-in', '/oauth2/authorize']) assert.ok(isSignInPath(p), p);
  for (const p of ['/', '/app', '/new', '/authors', '/chat/logins-explained']) assert.ok(!isSignInPath(p), p);
});

test('siteOrigin: bare web origins only', () => {
  assert.equal(siteOrigin('https://example.com'), 'https://example.com');
  assert.equal(siteOrigin('http://localhost:3000/'), 'http://localhost');
  for (const v of ['https://example.com/a', 'https://u@example.com', 'https://example.com?x=1', 'chrome://extensions', 'x', undefined])
    assert.equal(siteOrigin(v), null, String(v));
});

test('a GitHub-only grant (Copilot) is not browser access', () => {
  const granted = ['*://*.github.com/*', 'https://github.com/*'];
  assert.deepEqual(userOrigins(granted, OPTIONAL_CHAT_ORIGINS), []);
  assert.deepEqual(userOrigins([...granted, '<all_urls>'], OPTIONAL_CHAT_ORIGINS), ['<all_urls>']);
});

test('canAccess: one allowed site does not open the chat sites to browser help', async () => {
  const own = ['https://x.com/*', 'https://chatgpt.com/*'];
  let user = ['https://example.com/*'];
  (globalThis as any).chrome = {
    runtime: { getManifest: () => ({ content_scripts: [{ matches: ['*://*.x.com/*', '*://*.chatgpt.com/*'] }] }) },
    permissions: {
      contains: async ({ origins }: { origins: string[] }) =>
        user.includes('<all_urls>') || origins.every(o => [...own, ...user].includes(o)),
    },
  };
  assert.equal(await canAccess('https://example.com/a'), true);
  assert.equal(await canAccess('https://x.com/messages'), false);
  assert.equal(await canAccess('https://other.com/'), false);
  user = ['<all_urls>'];
  assert.equal(await canAccess('https://x.com/messages'), true);
});
