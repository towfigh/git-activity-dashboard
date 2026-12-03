const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const axisNumber = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

function gridStep(span) {
  const target = Math.max(1, span / 4);
  const scale = 10 ** Math.floor(Math.log10(target));
  const unit = [1, 2, 5, 10].find(value => value * scale >= target);
  return unit * scale;
}

export function renderChart(canvas, days, selected, kind) {
  const bounds = canvas.getBoundingClientRect();
  const width = bounds.width;
  const height = bounds.height;
  if (!width || !height) return;
  const density = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const context = canvas.getContext('2d');
  context.setTransform(density, 0, 0, density, 0, 0);
  context.font = '12px "Segoe UI", system-ui, sans-serif';

  const isLines = kind === 'lines';
  const top = 10;
  const bottom = height - 27;
  const left = width < 350 ? 43 : 49;
  const right = width - 10;
  const plotWidth = right - left;
  const colors = getComputedStyle(canvas);
  const color = name => colors.getPropertyValue(name).trim();
  if (!days.length) {
    context.textAlign = 'center';
    context.fillStyle = color('--muted');
    context.fillText('No activity to display', width / 2, height / 2);
    return { left, plotWidth };
  }

  let peak = 0;
  let trough = 0;
  for (const day of days) {
    peak = Math.max(peak, isLines ? day.added : day.files);
    if (isLines) trough = Math.max(trough, day.deleted);
  }
  const step = gridStep(peak + trough);
  const max = Math.ceil(peak / step) * step || (trough ? 0 : step * 3);
  const min = -Math.ceil(trough / step) * step;
  const positionY = value => top + (max - value) / (max - min) * (bottom - top);
  const baseline = positionY(0);
  const cell = plotWidth / days.length;
  const xFor = index => left + (index + .5) * cell;
  const barWidth = Math.max(.8, Math.min(35, cell * .65));

  context.textAlign = 'right';
  context.textBaseline = 'middle';
  for (let tick = min; tick <= max; tick += step) {
    const y = Math.round(positionY(tick)) + .5;
    context.strokeStyle = color(tick === 0 ? '--chart-axis' : '--chart-grid');
    context.beginPath();
    context.moveTo(left, y);
    context.lineTo(right, y);
    context.stroke();
    context.fillStyle = color('--muted');
    context.fillText(axisNumber.format(tick), left - 7, y);
  }

  if (selected >= 0) {
    const highlight = Math.max(4, cell);
    context.fillStyle = color('--chart-selection');
    context.fillRect(xFor(selected) - highlight / 2, top, highlight, bottom - top);
  }

  function drawBar(index, value, fill) {
    if (!value) return;
    const y = positionY(value);
    context.fillStyle = fill;
    context.fillRect(xFor(index) - barWidth / 2, Math.min(y, baseline), barWidth, Math.abs(y - baseline));
  }
  const primary = color(isLines ? '--added' : '--files');
  const deleted = color('--deleted');
  days.forEach((day, index) => {
    drawBar(index, isLines ? day.added : day.files, primary);
    if (isLines) drawBar(index, -day.deleted, deleted);
  });

  context.fillStyle = color('--muted');
  context.textBaseline = 'top';
  const ticks = Math.min(days.length, Math.max(2, Math.floor(plotWidth / 93)));
  for (let index = 0; index < ticks; index++) {
    const dayIndex = ticks === 1 ? 0 : Math.round(index * (days.length - 1) / (ticks - 1));
    const x = xFor(dayIndex);
    context.textAlign = 'center';
    const label = shortDate.format(new Date(days[dayIndex].date));
    const halfLabel = context.measureText(label).width / 2;
    context.fillText(label, Math.max(halfLabel, Math.min(x, width - halfLabel)), bottom + 9);
  }
  return { left, plotWidth };
}
