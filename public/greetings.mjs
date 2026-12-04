const cleanName = value => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
  : '';

const dayPartEmoji = { morning: '🌅', afternoon: '☀️', evening: '🌙' };

export function greetingName(repositories, preferredName = '') {
  const preferred = cleanName(preferredName);
  if (preferred) return preferred;
  const names = new Map();
  for (const repository of repositories) {
    const name = cleanName(repository.userName);
    if (!name) continue;
    const key = name.toLocaleLowerCase();
    const entry = names.get(key) || { name, count: 0 };
    entry.count++;
    names.set(key, entry);
  }
  const best = [...names.values()].sort((left, right) => right.count - left.count)[0];
  return best?.name.split(' ')[0] || '';
}

export function buildGreeting({ repositories, today, hour, name = '', seed = Math.random() }) {
  const displayName = cleanName(name);
  const suffix = displayName ? `, ${displayName}` : '';
  const dayPart = hour < 5 ? 'evening' : hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
  const greetings = [
    { message: `Good ${dayPart}${suffix}!`, emoji: dayPartEmoji[dayPart] },
    { message: `Let’s get things done${suffix}!`, emoji: '🎯' },
    { message: `Let’s build something great${suffix}!`, emoji: '🛠️' },
  ];
  const historyAvailable = repositories.length > 0 && repositories.every(repo => !repo.historyError && Array.isArray(repo.days));
  const workingAvailable = repositories.length > 0 && repositories.every(repo => repo.workingTree);
  const commits = historyAvailable ? repositories.reduce((sum, repo) =>
    sum + repo.days.filter(day => day.date === today).reduce((count, day) => count + day.commits, 0), 0) : 0;
  const changedFiles = workingAvailable ? repositories.reduce((sum, repo) => sum + repo.workingTree.files, 0) : 0;
  if (commits >= 3) {
    greetings.push(
      { message: displayName ? `${displayName}! You’re on fire!` : 'You’re on fire!', emoji: '🔥' },
      { message: `Great momentum${suffix}!`, emoji: '🚀' },
    );
  } else if (commits > 0) {
    greetings.push(
      { message: `Nice progress${suffix}!`, emoji: '🎉' },
      { message: `Keep it going${suffix}!`, emoji: '💪' },
    );
  } else if (changedFiles > 0) {
    greetings.push(
      { message: `Ideas in progress${suffix}!`, emoji: '💡' },
      { message: `Let’s bring those changes together${suffix}!`, emoji: '🧩' },
    );
  }
  const facts = [];
  const number = new Intl.NumberFormat();
  if (historyAvailable && commits > 0) facts.push(`${number.format(commits)} ${commits === 1 ? 'commit' : 'commits'} today`);
  if (workingAvailable && changedFiles > 0) facts.push(`${number.format(changedFiles)} uncommitted ${changedFiles === 1 ? 'file' : 'files'}`);
  const context = !repositories.length ? 'Choose a project to see your activity.' : facts.length ?
    `${facts.join(' · ')} across ${number.format(repositories.length)} selected ${repositories.length === 1 ? 'project' : 'projects'}.` :
    'A fresh chance to build something good.';
  const index = Math.min(greetings.length - 1, Math.floor(Math.max(0, Number.isFinite(seed) ? seed : 0) * greetings.length));
  return { ...greetings[index], context };
}
