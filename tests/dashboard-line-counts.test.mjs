import assert from 'node:assert/strict';
import test from 'node:test';
import { openDashboard } from './helpers/dashboard.mjs';

test('partial line counts are marked everywhere and shares return when the selected scope has complete counts', async t => {
  const fileChanges = { added: 1, deleted: 0, updated: 0 };
  const today = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const repo = {
    root: '/work', name: 'work', branch: 'main',
    days: [{ date: today, added: 3, deleted: 1, commits: 1, files: 1, fileChanges }],
    workingTree: {
      added: 0, deleted: 0, files: 1, fileChanges, unavailableFiles: 1,
      entries: [{ path: 'large.txt', status: 'added', untracked: true, added: null, deleted: null }],
    },
  };
  const clean = {
    root: '/clean', name: 'clean', branch: 'main', days: [],
    workingTree: { added: 0, deleted: 0, files: 0, fileChanges: { added: 0, deleted: 0, updated: 0 }, entries: [], unavailableFiles: 0 },
  };
  const { el } = await openDashboard(t, [repo, clean], { scope: 'uncommitted' });
  const totals = () => ['added-total', 'deleted-total', 'growth-total'].map(id => el(id).textContent);
  const breakdown = kind => el(`${kind}-share-labels`).children.map(row => row.children[1].children.map(span => span.textContent));
  const projectShares = () => el('project-breakdown-rows').children.map(row => {
    const [label, bar] = row.children.at(-1).children;
    return [label.textContent, bar.hidden];
  });
  const changeScope = value => {
    el('change-scope').value = value;
    el('change-scope').dispatchEvent(new Event('change'));
  };

  assert.deepEqual(totals(), ['0*', '0*', '0*']);
  assert.deepEqual(breakdown('line'), [['0*', '—'], ['0*', '—']]);
  assert.deepEqual(breakdown('file')[0], ['1', '100%']);
  assert.equal(el('growth-note').hidden, false);
  assert.equal(el('line-share-note').hidden, false);
  assert.equal(el('line-share-bar').hidden, true);

  changeScope('all');
  assert.deepEqual(totals(), ['3*', '1*', '+2*']);
  assert.deepEqual(breakdown('line'), [['3*', '—'], ['1*', '—']]);
  assert.deepEqual(projectShares(), [['—', true], ['—', true]]);

  changeScope('committed');
  assert.deepEqual(totals(), ['3', '1', '+2']);
  assert.deepEqual(breakdown('line'), [['3', '75%'], ['1', '25%']]);
  assert.equal(el('line-share-bar').hidden, false);
  assert.equal(el('growth-note').hidden, true);
  assert.equal(el('line-share-note').hidden, true);
  assert.deepEqual(projectShares(), [['100%', false], ['0%', false]]);
});
