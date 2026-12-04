import assert from 'node:assert/strict';
import test from 'node:test';
import { openDashboard } from './helpers/dashboard.mjs';

test('uncommitted file filters combine change and staging states without changing totals', async t => {
  const entries = [
    { path: 'new.txt', status: 'added', untracked: true, added: 5, deleted: 0 },
    { path: 'new-staged.txt', status: 'added', staged: true, added: 2, deleted: 0 },
    { path: 'both.txt', status: 'updated', staged: true, unstaged: true, added: 1, deleted: 1 },
    { path: 'removed.txt', status: 'deleted', staged: true, added: 0, deleted: 2 },
  ];
  const repo = {
    root: '/sample', name: 'sample', branch: 'main', days: [],
    workingTree: { entries, files: 4, added: 8, deleted: 3, staged: 3, unstaged: 1, untracked: 1,
      fileChanges: { added: 2, updated: 1, deleted: 1 } },
  };
  const { el } = await openDashboard(t, [repo], { scope: 'uncommitted' });
  function choose(id, value) {
    el(id).value = value;
    el(id).dispatchEvent(new Event('change'));
  }
  const paths = () => el('working-tree-files').children.map(row => row.children[1].textContent);
  const original = paths();
  assert.equal(original.length, 4);
  assert.equal(el('working-tree-table-wrap').hidden, false);
  assert.equal(el('working-filter-count').textContent, '');

  choose('working-change-filter', 'added');
  assert.deepEqual(paths(), ['new-staged.txt', 'new.txt']);
  choose('working-stage-filter', 'unstaged');
  assert.deepEqual(paths(), ['new.txt']);
  assert.equal(el('working-filter-count').textContent, 'Showing 1 of 4 files');
  choose('working-stage-filter', 'staged');
  assert.deepEqual(paths(), ['new-staged.txt']);
  choose('working-change-filter', 'updated');
  assert.deepEqual(paths(), ['both.txt']);
  choose('working-stage-filter', 'unstaged');
  assert.deepEqual(paths(), ['both.txt']);
  choose('working-change-filter', 'deleted');
  assert.deepEqual(paths(), []);
  assert.equal(el('working-filter-count').textContent, 'Showing 0 of 4 files');
  assert.equal(el('working-tree-table-wrap').hidden, true);
  assert.equal(el('working-tree-empty').hidden, false);
  assert.equal(el('working-tree-empty').textContent, 'No files match these filters.');
  assert.equal(el('staged-total').textContent, '3');
  assert.equal(el('added-total').textContent, '8');

  choose('change-scope', 'all');
  choose('working-stage-filter', 'staged');
  assert.deepEqual(paths(), ['removed.txt']);
  assert.equal(el('working-tree-table-wrap').hidden, false);
  assert.equal(el('working-tree').hidden, false);
  assert.equal(el('working-tree-empty').hidden, true);
  choose('working-change-filter', '');
  choose('working-stage-filter', 'untracked');
  assert.deepEqual(paths(), ['new.txt']);
  choose('working-stage-filter', '');
  assert.deepEqual(paths(), original);
  choose('change-scope', 'committed');
  assert.equal(el('working-tree').hidden, true);
});

test('a clean working tree shows its empty message and restores the table when a refresh finds files', async t => {
  const tree = { entries: [], files: 0, fileChanges: { added: 0, updated: 0, deleted: 0 } };
  const repo = { root: '/sample', name: 'sample', branch: 'main', days: [], workingTree: tree };
  const { el } = await openDashboard(t, [repo], { scope: 'uncommitted' });
  assert.equal(el('working-tree-table-wrap').hidden, true);
  assert.equal(el('working-tree-empty').hidden, false);
  assert.equal(el('working-tree-empty').textContent, 'Working tree is clean. No uncommitted changes.');

  repo.workingTree = {
    entries: [{ path: 'updated.txt', status: 'updated', unstaged: true, added: 1, deleted: 0 }],
    files: 1, unstaged: 1, added: 1, fileChanges: { added: 0, updated: 1, deleted: 0 },
  };
  el('load-activity').dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(el('working-tree-table-wrap').hidden, false);
  assert.equal(el('working-tree-empty').hidden, true);
  assert.equal(el('working-tree-files').children[0].children[1].textContent, 'updated.txt');
});
