// Run: npx tsx --test pages/content/src/core/status.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserSubtitle, canReadUrl, fitsBeside, overallStatus, runnableTools } from './status';

const none = { browserUsable: false, computerConnected: false, computerEverConnected: false, reconnecting: false };

test('a new user is never red', () => {
  assert.equal(overallStatus(none).tone, 'neutral');
  assert.equal(overallStatus({ ...none, reconnecting: true }).tone, 'neutral');
});

test('either side working means Ready', () => {
  assert.equal(overallStatus({ ...none, browserUsable: true }).label, 'Ready');
  assert.equal(overallStatus({ ...none, computerConnected: true }).label, 'Ready');
  assert.equal(overallStatus({ ...none, browserUsable: true, computerEverConnected: true }).tone, 'green');
});

test('red only for a computer connection that used to work', () => {
  assert.equal(overallStatus({ ...none, computerEverConnected: true }).tone, 'red');
  assert.equal(overallStatus({ ...none, computerEverConnected: true, reconnecting: true }).tone, 'amber');
});

test('browser subtitle follows the settings; a missing askBeforeActing means ask', () => {
  const s = { browserToolsEnabled: true, browserControlEnabled: true };
  assert.equal(browserSubtitle(s), 'Reads tabs, asks to act');
  assert.equal(browserSubtitle({ ...s, askBeforeActing: false }), 'Reads tabs, acts without asking');
  assert.equal(browserSubtitle({ ...s, browserControlEnabled: false }), 'Reads tabs only');
  assert.equal(browserSubtitle({ ...s, browserToolsEnabled: false }), 'Off');
});

test('only tools that can run now', () => {
  const tools = [{ name: 'browser_read_tab' }, { name: 'fs.read' }];
  assert.deepEqual(runnableTools(tools, { browserAccess: true, connected: false }), [tools[0]]);
  assert.deepEqual(runnableTools(tools, { browserAccess: false, connected: true }), [tools[1]]);
  assert.deepEqual(runnableTools(tools, { browserAccess: false, connected: false }), []);
});

test('tab access by match pattern', () => {
  assert.equal(canReadUrl('https://a.com/x', true, []), true);
  assert.equal(canReadUrl('chrome://settings', true, []), false);
  assert.equal(canReadUrl('https://a.com/x', false, ['https://a.com/*']), true);
  assert.equal(canReadUrl('http://a.com/x', false, ['https://a.com/*']), false);
  assert.equal(canReadUrl('https://sub.a.com/', false, ['*://*.a.com/*']), true);
  assert.equal(canReadUrl('https://nota.com/', false, ['*://*.a.com/*']), false);
});

test('no verdict while access is unknown, unless something already works', () => {
  assert.equal(overallStatus({ ...none, checking: true }).label, 'Checking…');
  assert.equal(overallStatus({ ...none, checking: true, computerEverConnected: true }).tone, 'neutral');
  assert.equal(overallStatus({ ...none, checking: true, computerConnected: true }).label, 'Ready');
});

test('push only when the chat keeps a usable width', () => {
  assert.equal(fitsBeside(1352, 320), true);
  assert.equal(fitsBeside(899, 320), false);
  assert.equal(fitsBeside(500, 56), true);
});
