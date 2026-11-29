import assert from 'node:assert/strict';
import test from 'node:test';
import { compareValue, previousPeriod, summarizePeriod, summarizeProjects } from '../public/activity-summary.mjs';

const emptyDay = date => ({ date, added: 0, deleted: 0, files: 0, commits: 0 });

test('summarizePeriod combines repositories and fills every inclusive calendar day', () => {
  const repositories = [
    { days: [
      {
        date: '2026-11-21', added: 99, deleted: 99, files: 99, commits: 99,
        fileChanges: { added: 99, deleted: 99, updated: 99 },
      },
      {
        date: '2026-11-23', added: 4, deleted: 1, files: 2, commits: 2,
        fileChanges: { added: 1, deleted: 0, updated: 2 },
      },
      {
        date: '2026-11-25', added: 2, deleted: 0, files: 1, commits: 1,
        fileChanges: { added: 0, deleted: 0, updated: 1 },
      },
    ] },
    { days: [
      {
        date: '2026-11-23', added: 7, deleted: 4, files: 3, commits: 1,
        fileChanges: { added: 1, deleted: 1, updated: 1 },
      },
      {
        date: '2026-11-26', added: 99, deleted: 99, files: 99, commits: 99,
        fileChanges: { added: 99, deleted: 99, updated: 99 },
      },
    ] },
  ];
  const before = JSON.stringify(repositories);
  assert.deepEqual(summarizePeriod(repositories, '2026-11-22', '2026-11-25'), {
    days: [
      emptyDay('2026-11-22'),
      { date: '2026-11-23', added: 11, deleted: 5, files: 5, commits: 3 },
      emptyDay('2026-11-24'),
      { date: '2026-11-25', added: 2, deleted: 0, files: 1, commits: 1 },
    ],
    totals: {
      added: 13, deleted: 5, files: 6, commits: 4,
      fileChanges: { added: 2, deleted: 1, updated: 4 },
    },
    hasFileCounts: true,
    hasActivity: true,
  });
  assert.equal(JSON.stringify(repositories), before);
});

test('summarizePeriod returns zero-filled days for empty repositories and includes leap day', () => {
  assert.deepEqual(summarizePeriod([], '2024-02-28', '2024-03-01'), {
    days: [emptyDay('2024-02-28'), emptyDay('2024-02-29'), emptyDay('2024-03-01')],
    totals: {
      added: 0, deleted: 0, files: 0, commits: 0,
      fileChanges: { added: 0, deleted: 0, updated: 0 },
    },
    hasFileCounts: true,
    hasActivity: false,
  });
});

test('empty commits count as activity without making file breakdown unavailable', () => {
  const result = summarizePeriod([{ days: [{ ...emptyDay('2026-11-24'), commits: 1 }] }],
    '2026-11-24', '2026-11-24');
  assert.equal(result.days.length, 1);
  assert.equal(result.hasActivity, true);
  assert.equal(result.hasFileCounts, true);
  assert.equal(result.totals.commits, 1);
});

test('missing file breakdown is flagged only for changed files within the period', () => {
  const repositories = [{ days: [
    { ...emptyDay('2026-11-23'), files: 3, commits: 1 },
    { ...emptyDay('2026-11-24'), files: 2, commits: 1 },
  ] }];
  const result = summarizePeriod(repositories, '2026-11-24', '2026-11-24');
  assert.equal(result.hasFileCounts, false);
  assert.equal(result.totals.files, 2);
  assert.equal(summarizePeriod(repositories, '2026-11-25', '2026-11-25').hasFileCounts, true);
});

for (const [from, through, expected] of [
  ['2026-11-24', '2026-11-24', { from: '2026-11-23', through: '2026-11-23', days: 1 }],
  ['2026-03-01', '2026-03-31', { from: '2026-01-29', through: '2026-02-28', days: 31 }],
  ['2026-01-01', '2026-01-03', { from: '2025-12-29', through: '2025-12-31', days: 3 }],
  ['2024-03-01', '2024-03-03', { from: '2024-02-27', through: '2024-02-29', days: 3 }],
  ['2026-03-07', '2026-03-09', { from: '2026-03-04', through: '2026-03-06', days: 3 }],
  ['2026-10-31', '2026-11-02', { from: '2026-10-28', through: '2026-10-30', days: 3 }],
]) {
  test(`previousPeriod immediately precedes ${from} through ${through} with equal length`, () => {
    const result = previousPeriod(from, through);
    assert.deepEqual(result, expected);
    assert.equal(Date.parse(from) - Date.parse(result.through), 86400000);
    assert.equal(Date.parse(through) - Date.parse(from), Date.parse(result.through) - Date.parse(result.from));
    assert.equal(summarizePeriod([], from, through).days.length, result.days);
  });
}

test('period helpers reject malformed, impossible, and inverted dates', () => {
  for (const [from, through] of [
    ['2026-2-01', '2026-02-02'],
    ['2026-02-29', '2026-03-01'],
    ['2024-02-30', '2024-03-01'],
    ['2026-13-01', '2026-12-31'],
    ['2026-11-24T00:00:00Z', '2026-11-25'],
    ['2026-11-25', '2026-11-24'],
    ['', '2026-11-24'],
    [undefined, '2026-11-24'],
  ]) {
    assert.throws(() => previousPeriod(from, through));
    assert.throws(() => summarizePeriod([], from, through));
  }
});

test('compareValue reports signed deltas and conventional percentage changes', () => {
  assert.deepEqual(compareValue(20, 10), { delta: 10, percent: 100 });
  assert.deepEqual(compareValue(5, 10), { delta: -5, percent: -50 });
  assert.deepEqual(compareValue(10, 10), { delta: 0, percent: 0 });
  assert.deepEqual(compareValue(0, 10), { delta: -10, percent: -100 });
  assert.deepEqual(compareValue(5, 0), { delta: 5, percent: null });
  assert.deepEqual(compareValue(0, 0), { delta: 0, percent: 0 });
});

const project = (root, added = 4) => ({
  root, name: root.split('/').at(-1), branch: 'main',
  days: [
    {
      date: '2026-11-23', added: 99, deleted: 99, files: 1, commits: 1,
      fileChanges: { added: 1, deleted: 0, updated: 0 },
    },
    {
      date: '2026-11-24', added, deleted: 2, files: 2, commits: 3,
      fileChanges: { added: 1, deleted: 1, updated: 3 },
    },
  ],
  workingTree: {
    added: 7, deleted: 3, files: 3,
    fileChanges: { added: 1, deleted: 0, updated: 2 },
    unavailableFiles: 0,
  },
});

test('project totals preserve selection and order and match committed aggregate metrics', () => {
  const repositories = [project('/repos/b', 8), project('/repos/a')];
  const before = JSON.stringify(repositories);
  const rows = summarizeProjects(repositories, '2026-11-24', '2026-11-24');
  assert.deepEqual(rows, [
    {
      root: '/repos/b', name: 'b', branch: 'main', added: 8, deleted: 2, commits: 3,
      fileChanges: 5, available: true, partialLines: false,
    },
    {
      root: '/repos/a', name: 'a', branch: 'main', added: 4, deleted: 2, commits: 3,
      fileChanges: 5, available: true, partialLines: false,
    },
  ]);
  const { totals } = summarizePeriod(repositories, '2026-11-24', '2026-11-24');
  for (const key of ['added', 'deleted', 'commits']) {
    assert.equal(rows.reduce((total, row) => total + row[key], 0), totals[key]);
  }
  assert.equal(rows.reduce((total, row) => total + row.fileChanges, 0),
    totals.fileChanges.added + totals.fileChanges.deleted + totals.fileChanges.updated);
  assert.deepEqual(summarizeProjects([repositories[1]], '2026-11-24', '2026-11-24'), [rows[1]]);
  assert.deepEqual(summarizeProjects([], '2026-11-24', '2026-11-24'), []);
  assert.equal(JSON.stringify(repositories), before);
});

test('project uncommitted totals ignore history and dates and mark incomplete line counts', () => {
  const repository = project('/repos/a');
  repository.historyError = 'Author email unavailable';
  repository.workingTree.unavailableFiles = 2;
  delete repository.days;
  assert.deepEqual(summarizeProjects([repository], 'not a date', undefined, 'uncommitted'), [{
    root: '/repos/a', name: 'a', branch: 'main', added: 7, deleted: 3, commits: 0,
    fileChanges: 3, available: true, partialLines: true,
  }]);
});

test('project all scope adds live changes once to date-filtered committed changes', () => {
  const repository = project('/repos/a');
  repository.workingTree.unavailableFiles = 1;
  assert.deepEqual(summarizeProjects([repository], '2026-11-24', '2026-11-24', 'all'), [{
    root: '/repos/a', name: 'a', branch: 'main', added: 11, deleted: 5, commits: 3,
    fileChanges: 8, available: true, partialLines: true,
  }]);
  assert.equal(summarizeProjects([repository], '2026-11-24', '2026-11-24')[0].partialLines, false);
});

test('project totals do not turn missing source data into zero counts', () => {
  const noHistory = { ...project('/repos/a'), historyError: 'Author email unavailable' };
  const noTree = project('/repos/b');
  delete noTree.workingTree;
  const unavailable = { added: null, deleted: null, commits: null, fileChanges: null, available: false, partialLines: false };
  const identity = repository => ({ root: repository.root, name: repository.name, branch: repository.branch });
  assert.deepEqual(summarizeProjects([noHistory], '2026-11-24', '2026-11-24'), [
    { ...identity(noHistory), ...unavailable },
  ]);
  assert.deepEqual(summarizeProjects([noHistory], '2026-11-24', '2026-11-24', 'all'), [
    { ...identity(noHistory), ...unavailable },
  ]);
  assert.deepEqual(summarizeProjects([noTree], null, null, 'uncommitted'), [
    { ...identity(noTree), ...unavailable },
  ]);
  assert.deepEqual(summarizeProjects([noTree], '2026-11-24', '2026-11-24', 'all'), [
    { ...identity(noTree), ...unavailable, commits: 3 },
  ]);
  assert.equal(summarizeProjects([noTree], '2026-11-24', '2026-11-24')[0].available, true);
  const missingDays = { ...noHistory };
  delete missingDays.historyError;
  delete missingDays.days;
  assert.equal(summarizeProjects([missingDays], '2026-11-24', '2026-11-24')[0].available, false);
});

test('legacy project history retains known totals but does not substitute daily unique files for changes', () => {
  const repository = project('/repos/a');
  delete repository.days[1].fileChanges;
  const row = summarizeProjects([repository], '2026-11-24', '2026-11-24')[0];
  assert.equal(row.available, true);
  assert.equal(row.added, 4);
  assert.equal(row.commits, 3);
  assert.equal(row.fileChanges, null);
  assert.equal(summarizeProjects([repository], '2026-11-24', '2026-11-24', 'all')[0].fileChanges, null);
  assert.equal(summarizeProjects([repository], '2026-11-23', '2026-11-23')[0].fileChanges, 1);
});

test('project totals distinguish valid empty periods from missing data and validate history ranges', () => {
  const repository = project('/repos/a');
  assert.deepEqual(summarizeProjects([repository], '2026-11-25', '2026-11-25'), [{
    root: '/repos/a', name: 'a', branch: 'main', added: 0, deleted: 0, commits: 0,
    fileChanges: 0, available: true, partialLines: false,
  }]);
  for (const scope of ['committed', 'all']) {
    assert.throws(() => summarizeProjects([], '2026-11-25', '2026-11-24', scope));
    assert.throws(() => summarizeProjects([repository], 'invalid', '2026-11-24', scope));
  }
  assert.throws(() => summarizeProjects([repository], '2026-11-24', '2026-11-24', 'unknown'));
});
