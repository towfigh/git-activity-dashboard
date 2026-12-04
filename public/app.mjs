import { renderChart } from './charts.mjs';
import { summarizePeriod, summarizeProjects, previousPeriod, compareValue, datePresetStart } from './activity-summary.mjs';
import { buildGreeting, greetingName } from './greetings.mjs';
import { setupFeatureSummary } from './feature-summary.mjs';

const el = id => document.getElementById(id);
const settingsButton = el('open-settings');
const settingsTriggers = [settingsButton, el('edit-repositories')];
const settingsDialog = el('settings-dialog');
const settingsFields = el('settings-fields');
const settingsStatus = el('settings-status');
const saveButton = el('save-settings');
const cancelButton = el('cancel-settings');
const folderPath = el('repository-path');
const folderPathLabel = el('repository-path-label');
const folderItems = el('repository-items');
const draftItems = el('draft-repository-items');
const addFolderButton = el('add-folder');
const browseFolderButton = el('browse-folder');
const browseFolderLabel = el('browse-folder-label');
const cancelFolderEdit = el('cancel-folder-edit');
const email = el('author-email');
const displayName = el('display-name');
const defaultRange = el('default-range');
const from = el('from-date');
const through = el('through-date');
const changeScope = el('change-scope');
const workingChangeFilter = el('working-change-filter');
const workingStageFilter = el('working-stage-filter');
const repositorySelection = el('repository-selection');
const selectAllRepositories = el('repository-select-all');
const repositorySelectionStatus = el('repository-selection-status');
const refreshButton = el('load-activity');
const activityUpdated = el('activity-updated');
const dashboard = document.querySelector('.dashboard');
const report = document.querySelector('.report');
const status = el('load-status');
const dateError = el('date-error');
const detail = el('day-detail');
const chartTooltip = el('chart-tooltip');
const tooltipDate = el('chart-tooltip-date');
const tooltipFields = [
  ['added', el('chart-tooltip-added'), 'lines added'],
  ['deleted', el('chart-tooltip-deleted'), 'lines deleted'],
  ['files', el('chart-tooltip-files'), 'files changed'],
  ['commits', el('chart-tooltip-commits'), 'commits'],
];
const summaryPeriod = el('summary-period');
const summaryBadges = el('summary-badges');
const datePresets = document.querySelectorAll('[data-range]');
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const number = new Intl.NumberFormat();
const signedNumber = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero' });
const averageNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const shareNumber = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const readableDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const updateTimeFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
const fullUpdateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'long' });
const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
});
let today = dayFormat.format(new Date());
let selectedPreset;
let midnightTimer;
const summaryFormats = {
  day: { keyLength: 10, format: readableDate },
  month: { keyLength: 7, format: new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' }) },
  year: { keyLength: 4, format: new Intl.DateTimeFormat(undefined, { year: 'numeric', timeZone: 'UTC' }) },
};
const changeLabels = { added: 'Added', deleted: 'Removed', updated: 'Updated' };
const storageKey = 'git-activity-dashboard-settings';
const chartElements = [[el('lines-chart'), 'lines'], [el('files-chart'), 'files']];
const geometry = new Map();
let repositories = [];
let failedRepositoryPaths = [];
let selectedRepoRoots = null;
let settings = { folders: [], email: '', displayName: '', defaultRange: 'month', changeScope: 'committed' };
let settingsSaved = false;
let suggestedFolders = [];
let draftFolders = [];
let editingFolder = '';
let settingsTrigger = settingsButton;
let pendingFolderPick;
let savingSettings = false;
let activityLoading = false;
let shownDays = [];
let selectedDay = -1;
let tooltipCanvas;
let tooltipDay;
let greetingSeed = Math.random();
const featureSummary = setupFeatureSummary(openSettings);

function draw() {
  for (const [canvas, kind] of chartElements) {
    geometry.set(canvas, renderChart(canvas, shownDays, selectedDay, kind));
  }
}

function hideChartDetails() {
  chartTooltip.hidden = true;
  tooltipCanvas = undefined;
}

function showChartDetails(canvas, index, pointer) {
  if (activityLoading) return;
  const day = shownDays[index];
  const plot = geometry.get(canvas);
  if (!day || !plot) return;
  if (selectedDay !== index) {
    selectedDay = index;
    draw();
  }

  if (tooltipDay !== day) {
    tooltipDay = day;
    tooltipDate.textContent = readableDate.format(new Date(day.date));
    for (const [key, cell] of tooltipFields) cell.textContent = number.format(day[key]);
  }
  if (!pointer || pointer.pointerType === 'touch') {
    detail.textContent = [tooltipDate.textContent, ...tooltipFields.map(([, cell, label]) => `${cell.textContent} ${label}`)].join(', ');
  }
  tooltipCanvas = canvas;
  chartTooltip.hidden = false;

  const bounds = canvas.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  const anchorX = pointer?.clientX ?? bounds.left + plot.left + (index + .5) * plot.plotWidth / shownDays.length;
  const anchorY = pointer?.clientY ?? (Math.max(0, bounds.top) + Math.min(clientHeight, bounds.bottom)) / 2;
  const width = chartTooltip.offsetWidth;
  const height = chartTooltip.offsetHeight;
  const margin = 8;
  const gap = 12;
  const left = anchorX + width + gap <= clientWidth - margin ? anchorX + gap : anchorX - width - gap;
  const top = anchorY - height - gap >= margin ? anchorY - height - gap : anchorY + gap;
  chartTooltip.style.left = `${Math.max(margin, Math.min(left, clientWidth - width - margin))}px`;
  chartTooltip.style.top = `${Math.max(margin, Math.min(top, clientHeight - height - margin))}px`;
}

function findExtremes(periods, metric) {
  let most;
  let fewest;
  for (const period of periods) {
    if (!most || period[metric] >= most[metric]) most = period;
    if (!fewest || period[metric] <= fewest[metric]) fewest = period;
  }
  return [most, fewest];
}

function renderSummary(days) {
  const unit = summaryPeriod.value;
  const { keyLength, format } = summaryFormats[unit];
  const periods = new Map();
  let lines = 0;
  let files = 0;
  for (const day of days) {
    const key = day.date.slice(0, keyLength);
    const period = periods.get(key) || { lines: 0, files: 0, date: day.date };
    const changedLines = day.added + day.deleted;
    period.lines += changedLines;
    period.files += day.files;
    lines += changedLines;
    files += day.files;
    periods.set(key, period);
  }
  const active = [...periods.values()].filter(period => period.lines > 0 || period.files > 0);
  const [mostLines, fewestLines] = findExtremes(active, 'lines');
  const [mostFiles, fewestFiles] = findExtremes(active, 'files');
  const average = total => periods.size ? averageNumber.format(total / periods.size) : '—';
  const hours = days.length * 24;
  const hourlyAverage = total => hours ? averageNumber.format(total / hours) : '—';
  const badges = [
    [`Avg. lines / ${unit}`, average(lines), null, 'average'],
    ['Avg. lines / hour', hourlyAverage(lines), null, 'average'],
    ['Most lines changed', mostLines ? number.format(mostLines.lines) : '—', mostLines, 'most'],
    ['Fewest lines changed', fewestLines ? number.format(fewestLines.lines) : '—', fewestLines, 'fewest'],
    [`Avg. file changes / ${unit}`, average(files), null, 'average'],
    ['Avg. file changes / hour', hourlyAverage(files), null, 'average'],
    ['Most file changes', mostFiles ? number.format(mostFiles.files) : '—', mostFiles, 'most'],
    ['Fewest file changes', fewestFiles ? number.format(fewestFiles.files) : '—', fewestFiles, 'fewest'],
  ];
  summaryBadges.replaceChildren(...badges.map(([label, value, period, kind]) => {
    const badge = document.createElement('div');
    badge.className = `summary-badge ${kind}`;
    const term = document.createElement('dt');
    term.textContent = label;
    const description = document.createElement('dd');
    const count = document.createElement('strong');
    count.className = 'number';
    count.textContent = value;
    description.append(count);
    if (period) {
      const date = document.createElement('span');
      date.textContent = format.format(new Date(period.date));
      description.append(date);
    }
    badge.append(term, description);
    return badge;
  }));
}

function renderBreakdown(kind, counts, available, partial = false) {
  const bar = el(`${kind}-share-bar`);
  const labels = el(`${kind}-share-labels`);
  const changes = Object.entries(counts);
  const total = available && !partial ? changes.reduce((sum, [, count]) => sum + count, 0) : 0;
  bar.hidden = partial;
  bar.replaceChildren();
  labels.replaceChildren(...changes.map(([change, count]) => {
    const color = `share-${change}`;
    if (total && count) {
      const segment = document.createElement('span');
      segment.className = color;
      segment.style.flexGrow = String(count);
      bar.append(segment);
    }

    const row = document.createElement('div');
    const label = document.createElement('dt');
    const swatch = document.createElement('span');
    swatch.className = color;
    label.append(swatch, changeLabels[change]);
    const value = document.createElement('dd');
    value.className = 'number';
    const amount = document.createElement('span');
    amount.className = 'muted';
    amount.textContent = available ? `${number.format(count)}${partial ? '*' : ''}` : '—';
    const share = document.createElement('strong');
    share.textContent = total ? shareNumber.format(count / total) : '—';
    value.append(amount, share);
    row.append(label, value);
    return row;
  }));
}

function renderWorkingTree(selectedRepositories) {
  const totals = {
    added: 0, deleted: 0, files: 0, staged: 0, unstaged: 0, untracked: 0, conflicted: 0,
    unavailableFiles: 0, fileChanges: { added: 0, deleted: 0, updated: 0 },
  };
  const entries = [];
  const snapshots = selectedRepositories.filter(repository => repository.workingTree);
  for (const repository of snapshots) {
    const tree = repository.workingTree;
    for (const key of ['added', 'deleted', 'files', 'staged', 'unstaged', 'untracked', 'conflicted', 'unavailableFiles']) {
      totals[key] += tree[key] || 0;
    }
    for (const key of Object.keys(totals.fileChanges)) totals.fileChanges[key] += tree.fileChanges[key];
    for (const entry of tree.entries) entries.push({ ...entry, repository: repository.name, root: repository.root });
  }
  const available = snapshots.length === selectedRepositories.length && snapshots.length > 0;
  for (const key of ['staged', 'unstaged', 'untracked', 'conflicted']) {
    el(`${key}-total`).textContent = available ? number.format(totals[key]) : '—';
  }
  const notes = [
    `${available ? `${number.format(totals.files)} currently changed files.` : 'Working-tree totals are incomplete.'} Includes all authors; dates do not apply.`,
    'Staged and unstaged counts can overlap. Line totals count the net change from HEAD once.',
  ];
  if (!selectedRepositories.length) notes.splice(0, notes.length, 'Select a repository to see its uncommitted changes.');
  else if (!available) notes.push('Some working-tree data is unavailable. Refresh activity to load it.');
  if (totals.unavailableFiles) notes.push(`Line counts are unavailable for ${number.format(totals.unavailableFiles)} files; totals include known counts only.`);
  const captured = snapshots.map(repository => Date.parse(repository.workingTree.capturedAt)).filter(Number.isFinite);
  if (captured.length) {
    const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(Math.min(...captured));
    notes.push(`Snapshot: ${timestamp}. Refresh activity to update.`);
  }
  el('working-tree-note').textContent = notes.join(' ');
  const change = workingChangeFilter.value;
  const stage = workingStageFilter.value;
  const matching = entries.filter(entry => {
    const matchesChange = !change || entry.status === change;
    const matchesStage = !stage || entry[stage] || (stage === 'unstaged' && entry.untracked);
    return matchesChange && matchesStage;
  });
  el('working-filter-count').textContent = change || stage
    ? `Showing ${number.format(matching.length)} of ${number.format(entries.length)} ${entries.length === 1 ? 'file' : 'files'}` : '';
  matching.sort((left, right) => left.root.localeCompare(right.root) || left.path.localeCompare(right.path));
  el('working-tree-files').replaceChildren(...matching.map(entry => {
    const row = document.createElement('tr');
    const repositoryCell = document.createElement('td');
    repositoryCell.textContent = entry.repository;
    repositoryCell.title = entry.root;
    const pathCell = document.createElement('td');
    pathCell.className = 'working-tree-path';
    pathCell.textContent = entry.path;
    const stateCell = document.createElement('td');
    const state = document.createElement('span');
    state.className = 'working-tree-state';
    const labels = [changeLabels[entry.status] || 'Updated'];
    if (entry.staged) labels.push('Staged');
    if (entry.unstaged) labels.push('Unstaged');
    if (entry.untracked) labels.push('Untracked');
    if (entry.conflicted) labels.push('Conflict');
    if (entry.binary) labels.push('Binary');
    state.textContent = labels.join(' · ');
    stateCell.append(state);
    row.append(repositoryCell, pathCell, stateCell);
    for (const key of ['added', 'deleted']) {
      const cell = document.createElement('td');
      cell.className = 'number';
      cell.textContent = entry.binary || !Number.isFinite(entry[key]) ? '—' : number.format(entry[key]);
      if (entry.unavailableReason) cell.title = entry.unavailableReason;
      row.append(cell);
    }
    return row;
  }));
  el('working-tree-table-wrap').hidden = matching.length === 0;
  const empty = el('working-tree-empty');
  empty.hidden = matching.length > 0;
  empty.textContent = !selectedRepositories.length ? 'No repositories selected.' :
    entries.length ? 'No files match these filters.' :
    available ? 'Working tree is clean. No uncommitted changes.' : 'Working-tree data is unavailable.';
  return { ...totals, available };
}

function renderComparison(selectedRepositories, current) {
  const previousRange = previousPeriod(from.value, through.value);
  const previous = summarizePeriod(selectedRepositories, previousRange.from, previousRange.through);
  const formatRange = (start, end) => `${readableDate.format(Date.parse(start))} – ${readableDate.format(Date.parse(end))}`;
  el('comparison-period').textContent = `Selected: ${formatRange(from.value, through.value)} · Previous: ${formatRange(previousRange.from, previousRange.through)} · ${number.format(previousRange.days)} days each`;
  const metrics = [['added', 'Lines added'], ['deleted', 'Lines deleted'], ['files', 'Files changed (daily total)'], ['commits', 'Commits']];
  el('comparison-rows').replaceChildren(...metrics.map(([key, label]) => {
    const row = document.createElement('tr');
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.textContent = label;
    row.append(heading);
    for (const value of [current.totals[key], previous.totals[key]]) {
      const cell = document.createElement('td');
      cell.className = 'number';
      cell.textContent = selectedRepositories.length ? number.format(value) : '—';
      row.append(cell);
    }
    const cell = document.createElement('td');
    const change = document.createElement('span');
    change.className = 'comparison-delta';
    const { delta, percent } = compareValue(current.totals[key], previous.totals[key]);
    change.dataset.direction = delta > 0 ? 'increase' : delta < 0 ? 'decrease' : 'unchanged';
    change.textContent = !selectedRepositories.length ? '—' : !delta ? 'No change' :
      `${delta > 0 ? '+' : '−'}${number.format(Math.abs(delta))} (${percent === null ? 'from 0' : `${delta > 0 ? '+' : '−'}${shareNumber.format(Math.abs(percent) / 100)}`})`;
    cell.append(change);
    row.append(cell);
    return row;
  }));
}

function renderGreeting(selectedRepositories) {
  const now = new Date();
  const greeting = buildGreeting({
    repositories: selectedRepositories, today: dayFormat.format(now), hour: now.getHours(),
    name: greetingName(repositories, settings.displayName), seed: greetingSeed,
  });
  el('greeting-emoji').textContent = greeting.emoji;
  el('greeting-message').textContent = greeting.message;
  el('greeting-context').textContent = greeting.context;
}

function renderProjects(selectedRepositories, scope) {
  const projects = summarizeProjects(selectedRepositories, from.value, through.value, scope);
  const completeLines = projects.every(project => project.available && !project.partialLines);
  const totalLines = projects.reduce((sum, project) => sum + (project.added || 0) + (project.deleted || 0), 0);
  el('project-breakdown-rows').replaceChildren(...projects.map(project => {
    const row = document.createElement('tr');
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.title = project.root;
    const name = document.createElement('strong');
    name.className = 'project-name';
    name.textContent = project.name;
    const branch = document.createElement('span');
    branch.className = 'project-branch';
    branch.textContent = project.branch;
    heading.append(name, branch);
    row.append(heading);
    for (const key of ['added', 'deleted', 'fileChanges', 'commits']) {
      const cell = document.createElement('td');
      cell.className = 'number';
      const partial = project.partialLines && ['added', 'deleted'].includes(key);
      cell.textContent = Number.isFinite(project[key]) ? `${number.format(project[key])}${partial ? '*' : ''}` : '—';
      if (partial) cell.title = 'Known lines only. Line counts are unavailable for some files.';
      row.append(cell);
    }
    const cell = document.createElement('td');
    const share = completeLines && totalLines > 0 ? (project.added + project.deleted) / totalLines : null;
    const label = document.createElement('span');
    label.className = 'number';
    label.textContent = share === null ? '—' : shareNumber.format(share);
    const bar = document.createElement('span');
    bar.className = 'project-share';
    bar.hidden = share === null;
    bar.setAttribute('aria-hidden', 'true');
    const fill = document.createElement('span');
    fill.className = 'project-share-fill';
    fill.style.width = `${(share || 0) * 100}%`;
    bar.append(fill);
    cell.append(label, bar);
    row.append(cell);
    return row;
  }));
  const fileNote = scope === 'committed' ? 'File changes count each file once per commit.' :
    scope === 'all' ? 'File changes count each file per commit plus each currently changed file once.' :
      'File changes count each currently changed file once.';
  const notes = [fileNote, 'Share compares added and deleted lines across the selected projects.'];
  if (projects.some(project => project.partialLines)) notes.push('* Known lines only. Project shares require complete line counts for all selected projects.');
  if (projects.some(project => !project.available)) notes.push('Unavailable data is shown as —.');
  el('project-breakdown-note').textContent = notes.join(' ');
  el('project-breakdown-empty').hidden = projects.length > 0;
  document.querySelector('#project-breakdown .report-table-scroll').hidden = projects.length === 0;
}

function syncScopeControls() {
  const currentOnly = changeScope.value === 'uncommitted';
  changeScope.disabled = activityLoading;
  for (const control of [...datePresets, from, through, summaryPeriod]) control.disabled = activityLoading || currentOnly;
}

function getSelectedRepositories() {
  return repositories.filter(repository => !selectedRepoRoots || selectedRepoRoots.has(repository.root));
}

function refreshCharts() {
  const currentDay = dayFormat.format(new Date());
  const dayChanged = currentDay !== today;
  today = currentDay;
  if (selectedPreset) {
    from.value = datePresetStart(today, selectedPreset);
    through.value = today;
  }
  if (dayChanged) setDateLimits();
  hideChartDetails();
  syncScopeControls();
  const scope = changeScope.value;
  const includeHistory = scope !== 'uncommitted';
  const includeWorkingTree = scope !== 'committed';
  const start = Date.parse(from.value);
  const end = Date.parse(through.value);
  dateError.hidden = !includeHistory || (from.validity.valid && through.validity.valid &&
    Number.isFinite(start) && Number.isFinite(end) && start <= end);
  const validRange = dateError.hidden;
  document.querySelector('.metrics').hidden = !validRange;
  document.querySelector('.breakdown').hidden = !validRange;
  el('project-breakdown').hidden = !validRange;
  el('working-tree').hidden = !includeWorkingTree || !validRange;
  const selectedRepositories = getSelectedRepositories();
  renderGreeting(selectedRepositories);
  const historyAvailable = selectedRepositories.every(repo => !repo.historyError);
  const showFeatureSummary = includeHistory && validRange && historyAvailable;
  el('feature-summary').hidden = !showFeatureSummary;
  if (showFeatureSummary && selectedRepositories.length && !activityLoading) {
    featureSummary.setSelection({
      repositories: selectedRepositories.map(repo => repo.root),
      email: settings.email, timeZone, from: from.value, through: through.value,
    });
  } else {
    featureSummary.setSelection(null, selectedRepositories.length ? '' : 'Select a repository to summarize its commits.');
  }
  for (const id of ['activity-summary', 'period-comparison', 'lines-chart-panel', 'files-chart-panel']) el(id).hidden = !includeHistory || !validRange || !historyAvailable;
  el('summary-heading').textContent = 'Committed activity summary';
  el('lines-chart-heading').textContent = 'Committed lines changed';
  el('files-chart-heading').textContent = 'Committed files changed';
  el('change-scope-note').textContent = scope === 'committed' ? 'Author and date filters apply to committed history.' :
    scope === 'all' ? 'Totals include committed history in this range plus the current working tree. Timelines and comparison show committed changes.' :
      'Current working tree, including staged, unstaged, and untracked files. Date and author filters do not apply.';
  for (const preset of datePresets) {
    preset.setAttribute('aria-pressed', String(preset.dataset.range === selectedPreset));
  }
  if (!validRange) {
    el('methodology').textContent = '';
    detail.textContent = '';
    shownDays = [];
    return;
  }

  renderProjects(selectedRepositories, scope);
  const hasSelectedRepositories = selectedRepositories.length > 0;
  const committed = summarizePeriod(includeHistory ? selectedRepositories : [], includeHistory ? from.value : today, includeHistory ? through.value : today);
  const working = includeWorkingTree ? renderWorkingTree(selectedRepositories) : null;
  const available = hasSelectedRepositories && (!includeHistory || historyAvailable) && (!includeWorkingTree || working.available);
  const added = committed.totals.added + (includeWorkingTree ? working.added : 0);
  const deleted = committed.totals.deleted + (includeWorkingTree ? working.deleted : 0);
  const fileCounts = { ...committed.totals.fileChanges };
  if (includeWorkingTree) for (const key of Object.keys(fileCounts)) fileCounts[key] += working.fileChanges[key];
  const selectedDate = shownDays[selectedDay]?.date;
  shownDays = includeHistory && historyAvailable && committed.hasActivity ? committed.days : [];
  const currentIndex = shownDays.findIndex(day => day.date === selectedDate);
  const partialLines = available && includeWorkingTree && working.unavailableFiles > 0;
  const marker = partialLines ? '*' : '';
  el('added-total').textContent = available ? number.format(added) + marker : '—';
  el('deleted-total').textContent = available ? number.format(deleted) + marker : '—';
  el('commit-total').textContent = hasSelectedRepositories && (!includeHistory || historyAvailable) ? number.format(committed.totals.commits) : '—';
  el('growth-total').textContent = available ? signedNumber.format(added - deleted) + marker : '—';
  el('growth-note').textContent = partialLines ? '* Known lines only. Some files could not be counted.' : '';
  el('growth-note').hidden = !partialLines;
  el('line-share-note').hidden = !partialLines;
  renderBreakdown('line', { added, deleted }, available, partialLines);
  renderBreakdown('file', fileCounts, available && committed.hasFileCounts);
  el('file-share-note').textContent = !committed.hasFileCounts ? 'Refresh activity to load the file breakdown.' :
    scope === 'committed' ? 'Counts each file change per commit.' :
      scope === 'all' ? 'Counts committed changes per commit plus each currently changed file once.' : 'Counts each currently changed file once.';
  if (includeHistory) {
    renderSummary(hasSelectedRepositories ? committed.days : []);
    renderComparison(selectedRepositories, committed);
  }
  el('methodology').textContent = includeHistory ?
    `Committed history uses author dates in ${timeZone} and non-merge commits on the current branch. Timeline files count once per repository per day. Comparisons use committed history only.` :
    'Uncommitted lines are the net change from HEAD, including untracked files. Binary files count as files but have no line counts. Historical comparison is available for committed changes.';
  selectedDay = currentIndex >= 0 ? currentIndex : shownDays.findLastIndex(day => day.commits > 0);
  detail.textContent = '';
  draw();
}

function setDateLimits() {
  // A failed or partial refresh must not discard a valid custom date range.
  const chosenDates = [from, through].filter(field => field.value && field.validity.valid &&
    (!field.min || field.value >= field.min) && (!field.max || field.value <= field.max)).map(field => field.value);
  const first = [...chosenDates, ...repositories.flatMap(repo => repo.days[0]?.date || [])].sort()[0];
  const last = [...chosenDates, ...repositories.flatMap(repo => repo.days.at(-1)?.date || [])].sort().at(-1);
  const yearStart = datePresetStart(today, 'year');
  const earliest = first && first < yearStart ? first : yearStart;
  const latest = last && last > today ? last : today;
  for (const field of [from, through]) {
    field.min = earliest;
    field.max = latest;
    if (field.value && field.value < earliest) field.value = earliest;
    if (field.value > latest) field.value = latest;
  }
}

function syncRepositorySelection() {
  const loadedRoots = new Set(repositories.map(repository => repository.root));
  const selected = getSelectedRepositories().length;
  selectAllRepositories.checked = repositories.length > 0 && selected === repositories.length;
  selectAllRepositories.indeterminate = selected > 0 && selected < repositories.length;
  selectAllRepositories.disabled = activityLoading || !repositories.length;
  repositorySelection.setAttribute('aria-busy', String(activityLoading));
  for (const input of folderItems.querySelectorAll('input')) {
    const available = loadedRoots.has(input.value);
    input.checked = available && (!selectedRepoRoots || selectedRepoRoots.has(input.value));
    input.disabled = activityLoading || !available;
    input.closest('li').classList.toggle('is-selected', input.checked);
  }
  const messages = [];
  if (activityLoading) messages.push('Loading repositories…');
  else {
    if (repositories.length && !selected) messages.push('No repositories selected.');
    if (failedRepositoryPaths.length) messages.push('Some repositories could not be loaded.');
  }
  repositorySelectionStatus.textContent = messages.join(' ');
}

function updateRepositories() {
  renderSavedFolders();
  setDateLimits();
  refreshCharts();
}

function showStatus(element, message, isError = false) {
  element.classList.toggle('error', isError);
  element.textContent = message;
}

function renderFolderItems(list, paths, actions = []) {
  list.replaceChildren(...paths.map(path => {
    const item = document.createElement('li');
    const folder = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || path;
    const location = document.createElement('span');
    location.textContent = path;
    folder.title = path;
    folder.append(name, location);
    item.append(folder);
    if (actions.length) {
      const controls = document.createElement('div');
      controls.className = 'repository-item-actions';
      for (const [label, run] of actions) {
        const action = document.createElement('button');
        action.type = 'button';
        action.textContent = label;
        action.setAttribute('aria-label', `${label} ${path}`);
        action.addEventListener('click', () => run(path));
        controls.append(action);
      }
      item.append(controls);
    }
    return item;
  }));
}

function renderSavedFolders() {
  const choices = [
    ...repositories.map(repository => ({ ...repository, path: repository.root })),
    ...failedRepositoryPaths.map(path => ({ path, failed: true })),
  ];
  if (!choices.length) choices.push(...settings.folders.map(path => ({ path })));
  folderItems.replaceChildren(...choices.map(repository => {
    const item = document.createElement('li');
    item.className = `repository-choice${repository.failed ? ' is-unavailable' : ''}`;
    const label = document.createElement('label');
    label.className = 'repository-choice-label';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = repository.root || '';
    const details = document.createElement('div');
    details.className = 'repository-choice-details';
    details.title = repository.path;
    const name = document.createElement('strong');
    name.textContent = repository.name || repository.path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || repository.path;
    const path = document.createElement('span');
    path.textContent = repository.path;
    details.append(name, path);
    if (repository.branch || repository.failed) {
      const state = document.createElement('span');
      state.className = repository.failed ? 'repository-state' : 'repository-branch';
      state.textContent = repository.failed ? 'Unable to load' : repository.branch;
      details.append(state);
    }
    label.append(input, details);
    item.append(label);
    return item;
  }));
  repositorySelection.hidden = choices.length === 0;
  el('no-repositories').hidden = settings.folders.length > 0;
  refreshButton.hidden = settings.folders.length === 0;
  syncRepositorySelection();
}

function renderDraftFolders() {
  const edit = path => {
    setFolderEntry(path);
    showStatus(settingsStatus, '');
    folderPath.focus();
    folderPath.select();
  };
  const remove = path => {
    draftFolders = draftFolders.filter(folder => folder !== path);
    if (editingFolder === path) setFolderEntry();
    renderDraftFolders();
    showStatus(settingsStatus, '');
    folderPath.focus();
  };
  renderFolderItems(draftItems, draftFolders, [['Edit', edit], ['Remove', remove]]);
}

function setFolderEntry(path = '') {
  editingFolder = path;
  folderPath.value = path;
  folderPathLabel.textContent = path ? 'Edit Git folder path' : 'Git folder path';
  addFolderButton.textContent = path ? 'Update folder' : 'Add folder';
  cancelFolderEdit.hidden = !path;
}

function applyFolderEntry() {
  const path = folderPath.value.trim().replace(/^"(.*)"$/, '$1').trim();
  if (activityLoading || pendingFolderPick) return false;
  let error;
  if (!path) error = 'Enter a local Git folder path.';
  else if (path !== editingFolder && draftFolders.includes(path)) error = 'This folder is already on the list.';
  else if (!editingFolder && draftFolders.length >= 12) error = 'You can add up to 12 folders.';
  if (error) {
    showStatus(settingsStatus, error, true);
    return false;
  }
  if (editingFolder) draftFolders[draftFolders.indexOf(editingFolder)] = path;
  else draftFolders.push(path);
  setFolderEntry();
  renderDraftFolders();
  showStatus(settingsStatus, '');
  return true;
}

function openSettings(trigger = settingsButton) {
  settingsTrigger = trigger;
  draftFolders = [...(settingsSaved ? settings.folders : suggestedFolders)];
  setFolderEntry();
  email.value = settings.email;
  displayName.value = settings.displayName;
  defaultRange.value = settings.defaultRange;
  el('settings-heading').textContent = settingsSaved ? 'Dashboard settings' : 'Set up your dashboard';
  cancelButton.textContent = settingsSaved ? 'Cancel' : 'Set up later';
  saveButton.textContent = settingsSaved ? 'Save settings' : 'Save and load';
  renderDraftFolders();
  showStatus(settingsStatus, '');
  settingsDialog.showModal();
  void featureSummary.refreshKeyStatus();
}

function closeSettings() {
  settingsDialog.close();
  settingsTrigger.focus();
}

async function browseFolder() {
  if (activityLoading || pendingFolderPick) return;
  const request = new AbortController();
  pendingFolderPick = request;
  settingsFields.disabled = true;
  saveButton.disabled = true;
  browseFolderButton.setAttribute('aria-busy', 'true');
  browseFolderLabel.textContent = 'Choosing…';
  showStatus(settingsStatus, 'Choose a repository folder in the folder selection window.');
  try {
    const response = await fetch('/api/pick-folder', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initialPath: folderPath.value.trim().replace(/^"(.*)"$/, '$1') }),
      signal: request.signal,
    });
    if (response.status === 404) throw new Error('Restart the dashboard to enable folder browsing. You can also type or paste a path.');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Unable to open the folder picker. You can type or paste a path instead.');
    if (request.signal.aborted || !settingsDialog.open) return;
    if (!result.canceled) {
      if (typeof result.path !== 'string' || !result.path) throw new Error('No folder path was returned. You can type or paste a path instead.');
      folderPath.value = result.path;
    }
    showStatus(settingsStatus, '');
  } catch (error) {
    if (!request.signal.aborted && settingsDialog.open) showStatus(settingsStatus, error.message, true);
  } finally {
    pendingFolderPick = undefined;
    settingsFields.disabled = false;
    saveButton.disabled = false;
    browseFolderButton.setAttribute('aria-busy', 'false');
    browseFolderLabel.textContent = 'Browse…';
    if (!request.signal.aborted && settingsDialog.open) folderPath.focus();
  }
}

async function readActivity({ folders, email }) {
  setActivityLoading(true);
  try {
    const response = await fetch('/api/activity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repositories: folders, email, timeZone }),
    }).catch(() => {
      throw new Error('Cannot reach the local dashboard server. Open Start Dashboard.cmd on Windows, or run node server.mjs, then refresh activity.');
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Unable to read Git history.');
    return data;
  } finally {
    setActivityLoading(false);
  }
}

function setActivityLoading(loading) {
  activityLoading = loading;
  dashboard.classList.toggle('is-loading', loading);
  report.setAttribute('aria-busy', String(loading));
  el('activity-loading-status').textContent = loading ? 'Loading Git activity…' : '';
  refreshButton.disabled = loading;
  refreshButton.setAttribute('aria-busy', String(loading));
  for (const control of [...settingsTriggers, ...datePresets, from, through, summaryPeriod, workingChangeFilter, workingStageFilter]) {
    control.disabled = loading;
  }
  syncScopeControls();
  for (const [canvas] of chartElements) {
    canvas.tabIndex = loading ? -1 : 0;
    if (loading) {
      canvas.setAttribute('aria-hidden', 'true');
      if (document.activeElement === canvas) canvas.blur();
    } else {
      canvas.removeAttribute('aria-hidden');
    }
  }
  if (loading) {
    featureSummary.setSelection(null);
    hideChartDetails();
    detail.textContent = '';
  }
  syncRepositorySelection();
}

function repositoryErrors(errors) {
  return errors.map(({ path, message }) => `${path}\n${message}`).join('\n\n');
}

function activityErrors(data) {
  return [...data.errors, ...data.repositories.filter(repo => repo.historyError).map(repo => ({
    path: repo.root, message: repo.historyError,
  }))];
}

function setLastUpdated(updatedAt = null, partial = false) {
  if (!updatedAt) {
    activityUpdated.textContent = 'Not updated yet';
    return;
  }
  const time = document.createElement('time');
  time.dateTime = updatedAt.toISOString();
  time.textContent = updateTimeFormat.format(updatedAt);
  time.title = fullUpdateTimeFormat.format(updatedAt);
  activityUpdated.replaceChildren(partial ? 'Partially updated ' : 'Last updated ', time);
}

async function loadActivity() {
  if (activityLoading || pendingFolderPick) return;
  if (!settings.folders.length) {
    repositories = [];
    failedRepositoryPaths = [];
    setLastUpdated();
    showStatus(status, '');
    updateRepositories();
    return;
  }
  status.classList.add('visually-hidden');
  showStatus(status, 'Reading Git history…');
  try {
    const data = await readActivity(settings);
    repositories = data.repositories;
    greetingSeed = Math.random();
    failedRepositoryPaths = data.errors.map(error => error.path);
    const errors = activityErrors(data);
    if (repositories.length) setLastUpdated(new Date(), errors.length > 0);
    showStatus(status, repositoryErrors(errors), errors.length > 0);
  } catch (error) {
    repositories = [];
    failedRepositoryPaths = [...settings.folders];
    showStatus(status, error.message, true);
  } finally {
    status.classList.remove('visually-hidden');
    updateRepositories();
  }
}

el('settings-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (activityLoading || pendingFolderPick || savingSettings) return;
  if ((editingFolder || folderPath.value.trim()) && !applyFolderEntry()) {
    folderPath.focus();
    return;
  }
  if (!settingsSaved && !draftFolders.length) {
    showStatus(settingsStatus, 'Add at least one Git folder to get started.', true);
    folderPath.focus();
    return;
  }

  const next = {
    folders: [...draftFolders], email: email.value.trim(), displayName: displayName.value.trim(),
    defaultRange: defaultRange.value, changeScope: changeScope.value,
  };
  savingSettings = true;
  settingsFields.disabled = saveButton.disabled = cancelButton.disabled = true;
  saveButton.setAttribute('aria-busy', 'true');
  let keySaved;
  try {
    keySaved = await featureSummary.saveKeyDraft();
  } finally {
    savingSettings = false;
    settingsFields.disabled = saveButton.disabled = cancelButton.disabled = false;
    saveButton.removeAttribute('aria-busy');
  }
  if (!keySaved) {
    el('openai-key').focus();
    return;
  }
  const foldersChanged = settings.folders.length !== next.folders.length ||
    next.folders.some((path, index) => path !== settings.folders[index]);
  const sourceChanged = foldersChanged || settings.email !== next.email;
  const applyDefault = !settingsSaved || settings.defaultRange !== next.defaultRange;
  settings = next;
  settingsSaved = true;
  try {
    localStorage.setItem(storageKey, JSON.stringify(settings));
  } catch {
    // Settings still work for the current session if browser storage is unavailable.
  }
  if (sourceChanged) {
    repositories = [];
    failedRepositoryPaths = [];
    setLastUpdated();
  }
  if (foldersChanged) selectedRepoRoots = null;
  showStatus(status, '');
  closeSettings();
  void loadActivity();
  renderSavedFolders();
  if (applyDefault) selectDatePreset(settings.defaultRange);
  else refreshCharts();
});
for (const trigger of settingsTriggers) {
  trigger.addEventListener('click', () => openSettings(trigger));
}
refreshButton.addEventListener('click', loadActivity);
browseFolderButton.addEventListener('click', browseFolder);
function cancelSettings() {
  if (savingSettings) return;
  pendingFolderPick?.abort();
  closeSettings();
}
cancelButton.addEventListener('click', cancelSettings);
settingsDialog.addEventListener('cancel', event => {
  event.preventDefault();
  cancelSettings();
});
addFolderButton.addEventListener('click', () => {
  applyFolderEntry();
  folderPath.focus();
});
folderPath.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  applyFolderEntry();
});
cancelFolderEdit.addEventListener('click', () => {
  setFolderEntry();
  showStatus(settingsStatus, '');
  folderPath.focus();
});
for (const field of [from, through]) {
  field.addEventListener('input', () => { selectedPreset = null; });
  field.addEventListener('change', () => {
    selectedPreset = null;
    refreshCharts();
  });
}
summaryPeriod.addEventListener('change', refreshCharts);
for (const filter of [workingChangeFilter, workingStageFilter]) {
  filter.addEventListener('change', () => renderWorkingTree(getSelectedRepositories()));
}
changeScope.addEventListener('change', () => {
  settings.changeScope = changeScope.value;
  if (settingsSaved) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(settings));
    } catch {
      // Keep the current filter usable when browser storage is unavailable.
    }
  }
  refreshCharts();
});
selectAllRepositories.addEventListener('change', () => {
  selectedRepoRoots = selectAllRepositories.checked ? null : new Set();
  syncRepositorySelection();
  refreshCharts();
});
folderItems.addEventListener('change', event => {
  const choice = event.target;
  if (!(choice instanceof HTMLInputElement) || choice.disabled) return;
  const roots = new Set(selectedRepoRoots ?? repositories.map(repo => repo.root));
  if (choice.checked) roots.add(choice.value);
  else roots.delete(choice.value);
  selectedRepoRoots = roots;
  syncRepositorySelection();
  refreshCharts();
});
function selectDatePreset(range) {
  selectedPreset = range;
  refreshCharts();
}
for (const preset of datePresets) {
  preset.addEventListener('click', () => selectDatePreset(preset.dataset.range));
}
for (const [canvas] of chartElements) {
  function selectPointerDay(event) {
    const plot = geometry.get(canvas);
    if (!plot || !shownDays.length) return;
    const relativeX = event.clientX - canvas.getBoundingClientRect().left - plot.left;
    const index = Math.max(0, Math.min(shownDays.length - 1, Math.floor(relativeX / plot.plotWidth * shownDays.length)));
    showChartDetails(canvas, index, event);
  }
  canvas.addEventListener('pointermove', event => {
    if (event.pointerType !== 'touch') selectPointerDay(event);
  });
  canvas.addEventListener('pointerdown', selectPointerDay);
  canvas.addEventListener('pointerleave', event => {
    if (event.pointerType !== 'touch' && tooltipCanvas === canvas) hideChartDetails();
  });
  canvas.addEventListener('pointercancel', hideChartDetails);
  canvas.addEventListener('focus', () => {
    if (tooltipCanvas !== canvas) showChartDetails(canvas, selectedDay);
  });
  canvas.addEventListener('blur', () => {
    if (tooltipCanvas === canvas) hideChartDetails();
  });
  canvas.addEventListener('keydown', event => {
    if (event.key === 'Escape' && tooltipCanvas === canvas) {
      hideChartDetails();
      return;
    }
    if (!shownDays.length || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const index = selectedDay + (event.key === 'ArrowLeft' ? -1 : 1);
    showChartDetails(canvas, Math.max(0, Math.min(shownDays.length - 1, index)));
  });
}
document.addEventListener('pointerdown', event => {
  if (tooltipCanvas && event.target !== tooltipCanvas) hideChartDetails();
});
window.addEventListener('scroll', hideChartDetails, { passive: true });
window.addEventListener('resize', hideChartDetails);
window.addEventListener('dashboard-theme-change', draw);
function scheduleDateRollover() {
  const now = new Date();
  if (dayFormat.format(now) !== today) refreshCharts();
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  window.clearTimeout(midnightTimer);
  midnightTimer = window.setTimeout(scheduleDateRollover, midnight - now);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) scheduleDateRollover();
});
window.addEventListener('pageshow', scheduleDateRollover);
const resize = new ResizeObserver(draw);
chartElements.forEach(([canvas]) => resize.observe(canvas));
try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  if (Array.isArray(saved?.folders)) {
    settings.folders = saved.folders.filter(path => typeof path === 'string' && path.trim());
    settingsSaved = true;
  }
  if (typeof saved?.email === 'string') settings.email = saved.email;
  if (typeof saved?.displayName === 'string') settings.displayName = saved.displayName.slice(0, 80);
  if (Array.from(datePresets).some(preset => preset.dataset.range === saved?.defaultRange)) settings.defaultRange = saved.defaultRange;
  if (['committed', 'uncommitted', 'all'].includes(saved?.changeScope)) settings.changeScope = saved.changeScope;
} catch {
  // Fall back to the local setup for a new browser session.
}
changeScope.value = settings.changeScope;
selectDatePreset(settings.defaultRange);
updateRepositories();
scheduleDateRollover();
if (!settingsSaved) {
  try {
    const response = await fetch('/api/defaults');
    const defaults = await response.json();
    if (Array.isArray(defaults.repositories)) suggestedFolders = defaults.repositories;
  } catch {
    // First-time setup also works without suggested paths.
  }
}
renderSavedFolders();
for (const trigger of settingsTriggers) trigger.disabled = false;
if (settingsSaved) void loadActivity();
else openSettings();
