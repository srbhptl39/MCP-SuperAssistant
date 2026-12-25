// Run: pnpm dlx tsx --test pages/content/src/render_prescript/src/renderer/browserCard.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  browserFailed,
  describeBrowserCall,
  expectedLabels,
  forgetLabels,
  labelLookup,
  mayRun,
  plainError,
  rememberLabels,
  shouldAutoRun,
} from './browserCard';

const page = 'https://chatgpt.com/c/1';

test('plain header and lines', () => {
  assert.deepEqual(describeBrowserCall('browser_list_tabs', {}, page), {
    title: 'ChatGPT wants to: See your open tabs',
    lines: [],
  });
  assert.equal(describeBrowserCall('browser_list_tabs', {}, 'https://example.com').title.split(' wants')[0], 'Your AI');
  assert.deepEqual(describeBrowserCall('browser_open_tab', { url: 'https://google.com@evil.example/x' }, page).lines, [
    'Open: evil.example',
    'Address: https://google.com@evil.example/x',
  ]);
  // the background takes back/forward/reload over any url
  assert.deepEqual(
    describeBrowserCall('browser_navigate', { tabId: 3, action: 'back', url: 'https://a.b' }, page).lines,
    ['Tab number 3', 'Go back one page'],
  );
  assert.deepEqual(
    describeBrowserCall('browser_close_tab', { tabId: 3 }, page, { title: 'Inbox', url: 'https://mail.example/u' })
      .lines,
    ['Tab: Inbox (mail.example)'],
  );
});

test('interact steps, truncated and cleaned', () => {
  const { lines } = describeBrowserCall(
    'browser_interact_tab',
    { actions: [{ action: 'click', index: 4 }, { action: 'fill', value: 'hello' }, { action: 'press_enter' }] },
    page,
  );
  assert.deepEqual(lines, ['1. Click item 4 on the page', '2. Type "hello"', '3. Press Enter']);
  const long = describeBrowserCall(
    'browser_interact_tab',
    { action: 'fill', value: `a\n\u202e${'x'.repeat(500)}` },
    page,
  );
  assert.ok(long.lines[0].length < 100 && long.lines[0].startsWith('1. Type "a x'));
});

test('steps use the latest snapshot labels', () => {
  const snapshot = (rows: object[]) => ({
    content: [{ type: 'text', text: `Title: T\nURL: u\nInteractive elements: 2\n\n${JSON.stringify(rows)}` }],
  });
  const steps = () =>
    describeBrowserCall(
      'browser_interact_tab',
      {
        tabId: 7,
        actions: [
          { action: 'click', index: 0 },
          { action: 'fill', index: '1', value: 'hello' },
        ],
      },
      page,
      undefined,
      labelLookup(7),
    ).lines.slice(1);
  rememberLabels(
    'browser_snapshot_tab',
    { tabId: 7 },
    snapshot([
      { index: 0, type: 'button', label: 'Sign in' },
      { index: 1, type: 'textbox', label: 'Sea\u202erch" now' },
    ]),
  );
  assert.deepEqual(steps(), ['1. Click "Sign in" (button)', `2. Type "hello" into "Sea rch' now"`]);
  // raw label, "" included; no entry for steps without an index or whose label the card did not show
  rememberLabels(
    'browser_snapshot_tab',
    { tabId: 8 },
    snapshot([
      { index: 0, type: 'button', label: 'say "hi"' },
      { index: 2, type: 'button', label: '' },
    ]),
  );
  assert.deepEqual(
    expectedLabels(
      {
        actions: [
          { action: 'click', index: '0' },
          { action: 'press_enter' },
          { action: 'click', index: 2 },
          { action: 'scroll', index: 0 },
          { action: 'click', index: 9 },
        ],
      },
      labelLookup(8),
    ),
    { '0': 'say "hi"', '2': '' },
  );
  assert.deepEqual(expectedLabels({ action: 'click', index: 0 }, labelLookup(8)), { '0': 'say "hi"' });
  forgetLabels('browser_navigate', { tabId: 7 });
  assert.deepEqual(steps(), ['1. Click item 0 on the page', '2. Type "hello" into item 1 on the page']);
});

const base = {
  autoExecute: false,
  autoDiscovery: false,
  autoRunReads: false,
  askBeforeActing: true,
  inUserMessage: false,
};

test('auto-run rules', () => {
  const run = (name: string, o: Partial<typeof base> = {}) => shouldAutoRun({ name, ...base, ...o });
  assert.equal(run('browser_close_tab', { autoExecute: true, autoRunReads: true }), false);
  assert.equal(run('browser_close_tab', { autoExecute: true, askBeforeActing: false }), true);
  assert.equal(run('browser_close_tab', { askBeforeActing: false }), false);
  assert.equal(run('browser_new_thing', { autoExecute: true }), false); // unknown browser tools act
  assert.equal(run('browser_read_tab'), false);
  assert.equal(run('browser_read_tab', { autoRunReads: true }), true);
  assert.equal(run('browser_read_tab', { autoExecute: true }), true);
  assert.equal(run('browser_read_tab', { autoExecute: true, inUserMessage: true }), false);
  assert.equal(run('tool_lookup', { autoDiscovery: true }), true);
  assert.equal(run('fs.read', { autoRunReads: true }), false);
  assert.equal(run('fs.read', { autoExecute: true }), true);
});

test('only a real click approves acting', () => {
  assert.equal(mayRun('browser_close_tab', false, true), false);
  assert.equal(mayRun('browser_close_tab', true, true), true);
  assert.equal(mayRun('browser_close_tab', false, false), true);
  assert.equal(mayRun('browser_read_tab', false, true), true);
});

test('failures and error words', () => {
  const text = (t: string) => ({ content: [{ type: 'text', text: t }] });
  assert.equal(browserFailed('browser_read_tab', text('Title: Allow access\nURL: x')), false);
  assert.equal(browserFailed('browser_read_tab', text('Browser tools need browser access to read tabs.')), true);
  assert.equal(browserFailed('browser_read_tab', text('browser_read_tab requires a numeric tabId')), true);
  // wording from chrome-extension/src/background/browser-tools
  const help = 'under "Browser help" in the extension settings.';
  assert.equal(browserFailed('browser_click', text(`Browser tools are off. Ask the user to turn it on ${help}`)), true);
  assert.equal(
    browserFailed('browser_close_tab', text(`Tab control is off. Ask the user to turn it on ${help}`)),
    true,
  );
  const note = `\nYou cannot read or use this page yet. Ask them to click "Allow access" ${help}`;
  assert.equal(browserFailed('browser_navigate', text(`Navigated tab 3 to https://a.b.${note}`)), false);
  assert.equal(browserFailed('browser_open_tab', text(`{"tabId": 3}${note}`)), false);
  const changed = 'step 2 click: stopped. The page changed, take a new snapshot.';
  assert.equal(
    browserFailed('browser_interact_tab', text(`step 1 click: click on [0] Go\n${changed}\nFinal URL: https://a.b`)),
    true,
  );
  assert.equal(
    browserFailed('browser_interact_tab', text('step 1 get: get:text => The page changed\nFinal URL: https://a.b')),
    false,
  );
  assert.equal(
    browserFailed('browser_interact_tab', text('step 1 click: click on [0] Go\nFinal URL: https://a.b')),
    false,
  );
  assert.equal(
    plainError('fs.read', 'Not connected to MCP server'),
    'Connection lost. Please check your computer connection.',
  );
});
