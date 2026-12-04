import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGreeting, greetingName } from '../public/greetings.mjs';
import { openDashboard } from './helpers/dashboard.mjs';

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
  for (const [hour, part, emoji] of [[8, 'morning', '🌅'], [14, 'afternoon', '☀️'], [20, 'evening', '🌙'], [2, 'evening', '🌙']]) {
    const greeting = buildGreeting({ repositories: [], today, hour, name: 'Tofigh', seed: 0 });
    assert.equal(greeting.message, `Good ${part}, Tofigh!`);
    assert.equal(greeting.emoji, emoji);
  }
  assert.equal(buildGreeting({ repositories: [], today, hour: 8, seed: 0 }).message, 'Good morning!');
});

test('each motivational greeting carries an emoji for its message, at any hour', () => {
  const cases = [
    [repo(), .5, 'Let’s get things done!', '🎯'],
    [repo(), .9, 'Let’s build something great!', '🛠️'],
    [repo(3), .7, 'You’re on fire!', '🔥'],
    [repo(3), .9, 'Great momentum!', '🚀'],
    [repo(1), .7, 'Nice progress!', '🎉'],
    [repo(1), .9, 'Keep it going!', '💪'],
    [repo(0, 1), .7, 'Ideas in progress!', '💡'],
    [repo(0, 1), .9, 'Let’s bring those changes together!', '🧩'],
  ];
  for (const [repository, seed, message, emoji] of cases) {
    for (const hour of [8, 20]) {
      const greeting = buildGreeting({ repositories: [repository], today, hour, seed });
      assert.equal(greeting.message, message);
      assert.equal(greeting.emoji, emoji, message);
    }
  }
});

test('the welcome card renders the emoji alongside the selected greeting', async t => {
  t.mock.method(Math, 'random', () => .9);
  const { el } = await openDashboard(t, []);
  assert.equal(el('greeting-message').textContent, 'Let’s build something great!');
  assert.equal(el('greeting-emoji').textContent, '🛠️');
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
