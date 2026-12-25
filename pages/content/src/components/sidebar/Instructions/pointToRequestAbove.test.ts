import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pointToRequestAbove } from './instructionGeneratorCompact';

test('notes below the message point up at it instead of ending on an empty request', () => {
  for (const end of ['User request starts here:\n', 'My actual request starts here:\n']) {
    for (const host of ['gemini.google.com', 'claude.ai']) {
      const out = pointToRequestAbove(`notes\n</system>\n\n${end}`, host);
      assert.doesNotMatch(out, /starts here/);
      assert.match(out, /at the top/);
    }
  }
});
