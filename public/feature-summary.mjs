export function setupFeatureSummary(openSettings) {
  const el = id => document.getElementById(id);
  const key = el('openai-key');
  const keyStatus = el('openai-key-status');
  const configure = el('configure-feature-summary');
  const generate = el('generate-feature-summary');
  const status = el('feature-summary-status');
  const result = el('feature-summary-result');
  let configured;
  let savingKey = false;
  let keyRequest = 0;
  let selection = '';
  let unavailable = '';
  let activeRequest;

  function feedback(element, message, error = false) {
    element.classList.toggle('error', error);
    element.textContent = message;
  }

  function renderControls() {
    configure.hidden = configured !== false;
    generate.hidden = configured === false;
    generate.disabled = !selection || configured !== true || savingKey || Boolean(activeRequest);
    generate.textContent = activeRequest ? 'Generating…' : 'Generate summary';
    generate.setAttribute('aria-busy', String(Boolean(activeRequest)));
    el('remove-openai-key').hidden = !configured;
    el('remove-openai-key').disabled = savingKey;
    el('save-openai-key').disabled = savingKey || !key.value.trim();
    key.disabled = savingKey;
  }

  function resetSummary() {
    activeRequest?.abort();
    activeRequest = undefined;
    result.textContent = '';
    result.hidden = true;
    feedback(status, unavailable);
  }

  function setSelection(filters, reason = '') {
    const next = filters ? JSON.stringify(filters) : '';
    if (next !== selection || unavailable !== reason) {
      selection = next;
      unavailable = reason;
      resetSummary();
    }
    renderControls();
  }

  async function syncKey(apiKey) {
    if (savingKey) return;
    const saving = apiKey !== undefined;
    const request = ++keyRequest;
    savingKey = saving;
    if (saving) {
      key.value = '';
      resetSummary();
      feedback(keyStatus, apiKey ? 'Saving key…' : 'Removing key…');
    }
    renderControls();
    try {
      const options = { cache: 'no-store', signal: AbortSignal.timeout(12000) };
      if (saving) {
        options.method = 'POST';
        options.headers = { 'Content-Type': 'application/json' };
        options.body = JSON.stringify({ apiKey });
      }
      const response = await fetch('/api/openai/settings', options);
      const data = await response.json();
      if (request !== keyRequest) return;
      if (!response.ok || typeof data.configured !== 'boolean') {
        throw new Error(data.error || 'Could not read API key settings.');
      }
      if (configured !== data.configured) resetSummary();
      configured = data.configured;
      feedback(keyStatus, configured ? 'A key is saved for this server session.' : 'No API key saved.');
    } catch (error) {
      if (request !== keyRequest) return;
      if (configured === undefined) configured = false;
      resetSummary();
      feedback(keyStatus, error instanceof TypeError || error instanceof SyntaxError ?
        'Could not confirm the key settings. Check the local dashboard server and try again.' : error.message, true);
    } finally {
      if (request === keyRequest) {
        savingKey = false;
        renderControls();
      }
    }
  }

  async function generateSummary() {
    if (generate.disabled || !selection) return;
    const request = new AbortController();
    activeRequest = request;
    result.textContent = '';
    result.hidden = true;
    feedback(status, 'Reading matching commits and preparing your summary…');
    renderControls();
    try {
      const response = await fetch('/api/feature-summary', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: selection, signal: request.signal,
      });
      const data = await response.json();
      if (request.signal.aborted) return;
      if (!response.ok) throw new Error(data.error || 'Could not generate the summary.');
      if (!Number.isInteger(data.commitCount) || data.commitCount < 0 || typeof data.summary !== 'string' ||
          (data.commitCount > 0 && !data.summary.trim())) throw new Error('The server returned an incomplete summary.');
      if (data.commitCount === 0) {
        feedback(status, 'No commits match these filters.');
        return;
      }
      result.textContent = data.summary;
      result.hidden = false;
      const count = data.commitCount + (data.commitCount === 1 ? ' commit' : ' commits');
      feedback(status, data.truncated ? 'Based on a sample of ' + count + '.' : 'Based on ' + count + '.');
    } catch (error) {
      if (!request.signal.aborted) {
        feedback(status, error instanceof TypeError || error instanceof SyntaxError ?
          'Could not reach the local dashboard server. Refresh and try again.' : error.message, true);
      }
    } finally {
      if (activeRequest === request) {
        activeRequest = undefined;
        renderControls();
      }
    }
  }

  el('openai-key-form').addEventListener('submit', event => {
    event.preventDefault();
    if (key.value.trim()) void syncKey(key.value.trim());
  });
  key.addEventListener('input', renderControls);
  el('remove-openai-key').addEventListener('click', () => void syncKey(''));
  el('settings-dialog').addEventListener('close', () => {
    key.value = '';
    renderControls();
  });
  configure.addEventListener('click', () => {
    openSettings(configure);
    key.focus();
  });
  generate.addEventListener('click', generateSummary);
  void syncKey();
  return { setSelection, refreshKeyStatus: () => syncKey() };
}
