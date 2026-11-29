import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGreeting, greetingName } from '../public/greetings.mjs';

const today = '2026-11-24';
const repo = (commits = 0, files = 0) => ({
  days: [{ date: today, commits }, { date: '2026-01-01', commits: 100 }],
  workingTree: { files },
});

test('greeting names use a preferred name or the most common configured Git first name', () => {
  const repositories = [{ userName: 'Other User' }, { userName: '  Tofigh Example ' }, { userName: 'Tofigh Example' }];
  assert.equal(greetingName(repositories), 'Tofigh');
  assert.equal(greetingName(repositories, '  Tofigh\nAli  '), 'Tofigh Ali');
  assert.equal(greetingName([{ userName: '' }, {}]), '');
  assert.equal(greetingName([{ userName: 'علی رضایی' }]), 'علی');
});

test('greetings follow local time and remain natural without a configured name', () => {
  for (const [hour, part] of [[8, 'morning'], [14, 'afternoon'], [20, 'evening'], [2, 'evening']]) {
    assert.equal(buildGreeting({ repositories: [], today, hour, name: 'Tofigh', seed: 0 }).message, `Good ${part}, Tofigh!`);
  }
  assert.equal(buildGreeting({ repositories: [], today, hour: 8, seed: 0 }).message, 'Good morning!');
});

test('activity greetings use today and selected repositories, not old commits', () => {
  const active = buildGreeting({ repositories: [repo(3, 2)], today, hour: 8, name: 'Tofigh', seed: .6 });
  assert.equal(active.message, 'Tofigh! You’re on fire!');
  assert.equal(active.context, '3 commits today · 2 uncommitted files across 1 selected project.');
  const quiet = buildGreeting({ repositories: [repo()], today, hour: 8, name: 'Tofigh', seed: .6 });
  assert.doesNotMatch(quiet.message, /fire|progress|momentum/);
  assert.doesNotMatch(quiet.context, /100/);
});

test('missing history does not create activity claims and uncommitted changes get gentle encouragement', () => {
  const result = buildGreeting({ repositories: [{ ...repo(5, 1), historyError: 'Unavailable' }], today, hour: 8, seed: .6 });
  assert.equal(result.message, 'Ideas in progress!');
  assert.equal(result.context, '1 uncommitted file across 1 selected project.');
  assert.equal(buildGreeting({ repositories: [], today, hour: 8, seed: 1 }).context, 'Choose a project to see your activity.');
});
