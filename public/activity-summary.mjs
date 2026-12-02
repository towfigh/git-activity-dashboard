const millisecondsPerDay = 86400000;

function parseDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error('Use dates in YYYY-MM-DD format.');
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    throw new Error('Choose valid calendar dates.');
  }
  return time;
}

function periodBounds(fromISO, throughISO) {
  const start = parseDay(fromISO);
  const end = parseDay(throughISO);
  if (start > end) throw new Error('The start date must be on or before the end date.');
  return { start, end, days: (end - start) / millisecondsPerDay + 1 };
}

const isoDay = time => new Date(time).toISOString().slice(0, 10);

export function datePresetStart(today, preset) {
  const end = parseDay(today);
  if (preset === 'today') return today;
  if (preset === 'week') return isoDay(end - 6 * millisecondsPerDay);
  const months = { month: 1, halfYear: 6, year: 12 }[preset];
  if (!months) throw new Error('Choose a valid date preset.');
  const date = new Date(end);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() - months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return isoDay(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay) + 1));
}

export function summarizePeriod(repositories, fromISO, throughISO) {
  const { start, end } = periodBounds(fromISO, throughISO);
  const byDate = new Map();
  const totals = {
    added: 0, deleted: 0, files: 0, commits: 0,
    fileChanges: { added: 0, deleted: 0, updated: 0 },
  };
  let hasFileCounts = true;
  for (const repository of repositories) {
    for (const day of repository.days) {
      if (day.date < fromISO || day.date > throughISO) continue;
      const aggregate = byDate.get(day.date) || {
        date: day.date, added: 0, deleted: 0, files: 0, commits: 0,
      };
      for (const metric of ['added', 'deleted', 'files', 'commits']) {
        aggregate[metric] += day[metric];
        totals[metric] += day[metric];
      }
      if (day.fileChanges) {
        for (const change of ['added', 'deleted', 'updated']) {
          totals.fileChanges[change] += day.fileChanges[change];
        }
      } else if (day.files > 0) {
        hasFileCounts = false;
      }
      byDate.set(day.date, aggregate);
    }
  }
  const days = [];
  for (let time = start; time <= end; time += millisecondsPerDay) {
    const date = isoDay(time);
    days.push(byDate.get(date) || { date, added: 0, deleted: 0, files: 0, commits: 0 });
  }
  const hasActivity = ['added', 'deleted', 'files', 'commits'].some(metric => totals[metric] > 0);
  return { days, totals, hasFileCounts, hasActivity };
}

export function summarizeProjects(repositories, fromISO, throughISO, scope = 'committed') {
  if (!['committed', 'uncommitted', 'all'].includes(scope)) throw new Error('Choose a valid change scope.');
  const includeHistory = scope !== 'uncommitted';
  const includeWorkingTree = scope !== 'committed';
  if (includeHistory) periodBounds(fromISO, throughISO);
  const countChanges = changes => {
    const counts = ['added', 'deleted', 'updated'].map(key => changes?.[key]);
    return counts.every(Number.isFinite) ? counts.reduce((total, count) => total + count, 0) : null;
  };
  return repositories.map(repository => {
    const historyAvailable = !repository.historyError && Array.isArray(repository.days);
    const history = includeHistory && historyAvailable ? summarizePeriod([repository], fromISO, throughISO) : null;
    const tree = includeWorkingTree ? repository.workingTree : null;
    const available = (!includeHistory || historyAvailable) && (!includeWorkingTree || Boolean(tree));
    const historyFiles = includeHistory ? (history?.hasFileCounts ? countChanges(history.totals.fileChanges) : null) : 0;
    const workingFiles = includeWorkingTree ? countChanges(tree?.fileChanges) : 0;
    return {
      root: repository.root,
      name: repository.name,
      branch: repository.branch,
      added: available ? (history?.totals.added || 0) + (tree?.added || 0) : null,
      deleted: available ? (history?.totals.deleted || 0) + (tree?.deleted || 0) : null,
      commits: includeHistory ? (history?.totals.commits ?? null) : (available ? 0 : null),
      fileChanges: available && historyFiles !== null && workingFiles !== null ? historyFiles + workingFiles : null,
      available,
      partialLines: Boolean(tree && tree.unavailableFiles > 0),
    };
  });
}

export function previousPeriod(fromISO, throughISO) {
  const { start, days } = periodBounds(fromISO, throughISO);
  return {
    from: isoDay(start - days * millisecondsPerDay),
    through: isoDay(start - millisecondsPerDay),
    days,
  };
}

export function compareValue(current, previous) {
  const delta = current - previous;
  const percent = previous === 0 ? (current === 0 ? 0 : null) : delta / previous * 100;
  return { delta, percent };
}
