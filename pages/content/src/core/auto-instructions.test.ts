// Run: npx tsx --test pages/content/src/core/auto-instructions.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isNewChatPath, shouldAutoInsert } from './auto-instructions';

test('new-chat pages vs open conversations', () => {
  for (const p of ['/', '/app', '/new', '/prompts/new_chat', '/chat', '/?model=gpt-5'.split('?')[0]])
    assert.equal(isNewChatPath(p), true, p);
  for (const p of [
    '/c/68a1f0e2-1234-4abc-9def-0123456789ab', // chatgpt
    '/app/1a2b3c4d5e6f7a8b', // gemini
    '/prompts/1AbCdEfGh2IjKlMnOp', // aistudio
    '/a/chat/s/0f7c2b9e-aaaa-bbbb-cccc-1234567890ab', // deepseek
    '/chat/2f3e4d5c-6b7a-4899-8a7b-6c5d4e3f2a1b', // claude, grok
  ])
    assert.equal(isNewChatPath(p), false, p);
});

const base = { enabled: true, ready: true, pathname: '/', inputEmpty: true, insertedThisVisit: false };

test('inserts once on an empty new chat', () => {
  assert.equal(shouldAutoInsert(base), true);
  assert.equal(shouldAutoInsert({ ...base, insertedThisVisit: true }), false);
});

test('skips when input not empty', () => assert.equal(shouldAutoInsert({ ...base, inputEmpty: false }), false));

test('skips when disabled, not ready, or in an open conversation', () => {
  assert.equal(shouldAutoInsert({ ...base, enabled: false }), false);
  assert.equal(shouldAutoInsert({ ...base, ready: false }), false);
  assert.equal(shouldAutoInsert({ ...base, pathname: '/c/68a1f0e2-1234-4abc-9def-0123456789ab' }), false);
});

test('visit state resets on a new path', async () => {
  const { insertedThisVisit, markInserted } = await import('./auto-instructions');
  assert.equal(insertedThisVisit('/'), false);
  markInserted('/');
  assert.equal(insertedThisVisit('/'), true);
  assert.equal(insertedThisVisit('/c/68a1f0e2-1234'), false);
  assert.equal(insertedThisVisit('/'), false); // came back to a new chat: a new visit
});

test('a starter holds auto-insert across a new-chat redirect, until a chat starts', async () => {
  const { holdAutoInsert, insertedThisVisit, insertedSinceLoad, markInserted } = await import('./auto-instructions');
  holdAutoInsert(60_000);
  assert.equal(insertedThisVisit('/app'), true);
  assert.equal(insertedThisVisit('/u/0/app'), true);
  assert.equal(insertedThisVisit('/app/1a2b3c4d5e6f7a8b'), false);
  assert.equal(insertedThisVisit('/app'), false);
  markInserted('/app');
  assert.equal(insertedSinceLoad(), true);
});

test('a wiped box is told apart from a send and from the user clearing it', async () => {
  const { starterState } = await import('./auto-instructions');
  const empty = { empty: true, hasPrompt: false, hasInstructions: false };
  const prompt = { empty: false, hasPrompt: true, hasInstructions: false };
  const s = { newChatPath: true, userActed: false, box: empty, instructionsChip: false, expectInstructions: true };
  assert.equal(starterState(s), 'wiped');
  assert.equal(starterState({ ...s, instructionsChip: true }), 'wiped'); // chip stayed, prompt gone
  assert.equal(starterState({ ...s, newChatPath: false }), 'sent');
  assert.equal(starterState({ ...s, userActed: true }), 'user');
  assert.equal(starterState({ ...s, box: null }), 'wait');
  assert.equal(starterState({ ...s, box: prompt }), 'wiped'); // chip lost
  assert.equal(starterState({ ...s, box: prompt, instructionsChip: true }), 'ok');
  assert.equal(starterState({ ...s, box: prompt, expectInstructions: false }), 'ok');
  assert.equal(starterState({ ...s, box: { ...prompt, hasInstructions: true } }), 'ok');
  assert.equal(starterState({ ...s, box: { empty: false, hasPrompt: false, hasInstructions: true } }), 'wiped');
  assert.equal(starterState({ ...s, box: { empty: false, hasPrompt: false, hasInstructions: false } }), 'ok');
});
