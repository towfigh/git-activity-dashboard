import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeCommits } from '../openai-summary.mjs';

test('the Responses request sends only the commit titles as input and extracts output text', async () => {
  const commits = ['Group events by day', 'Fix filter rollover'];
  const signal = new AbortController().signal;
  const summary = await summarizeCommits('example', commits, signal, async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer example');
    assert.equal(options.signal, signal);
    const body = JSON.parse(options.body);
    assert.equal(body.store, false);
    assert.deepEqual(JSON.parse(body.input), commits);
    assert.equal(body.model, 'gpt-6.1-terra');
    assert.ok(body.max_output_tokens > 0);
    return new Response(JSON.stringify({
      status: 'completed',
      output: [
        { type: 'reasoning', content: [{ type: 'output_text', text: 'Internal' }] },
        { type: 'message', content: [
          { type: 'output_text', text: 'Grouped activity by day.' },
          { type: 'output_text', text: 'Fixed date rollover.' },
        ] },
      ],
    }));
  });
  assert.equal(summary, 'Grouped activity by day.\nFixed date rollover.');
});

test('OpenAI failures give actionable messages without echoing private upstream details', async () => {
  const signal = new AbortController().signal;
  for (const [status, expected] of [[401, /API key/], [403, /permissions/], [429, /usage limit/], [503, /later/]]) {
    await assert.rejects(summarizeCommits('example', ['data'], signal, async () =>
      new Response('private upstream detail', { status })), error =>
      expected.test(error.message) && !error.message.includes('private'));
  }
  for (const body of [{ status: 'incomplete', output: [] }, { status: 'completed', output: [] }]) {
    await assert.rejects(summarizeCommits('example', ['data'], signal, async () => new Response(JSON.stringify(body))), /summary/);
  }
});
