export function setupFeatureSummary(openSettings) {
  const el = id => document.getElementById(id);
  const key = el('openai-key');
  const keyStatus = el('openai-key-status');
  const removeKey = el('remove-openai-key');
  const configure = el('configure-feature-summary');
  const generate = el('generate-feature-summary');
  const status = el('feature-summary-status');
  const result = el('feature-summary-result');
  let configured;
  let confirmedKeyMessage = '';
  let removeOnSave = false;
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
    removeKey.hidden = !configured && !removeOnSave;
    removeKey.disabled = savingKey;
    removeKey.textContent = removeOnSave ? 'Undo removal' : 'Remove key';
    key.disabled = savingKey;
    key.placeholder = removeOnSave ? 'Enter a replacement key' : configured ? 'Leave blank to keep the current key' : 'Enter an API key';
  }

  function renderKeyDraft() {
    let message = confirmedKeyMessage;
    if (removeOnSave) message = 'Save settings to remove the key.';
    else if (key.value.trim()) message = 'Save settings to use this key.';
    feedback(keyStatus, message);
    renderControls();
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
    if (savingKey) return false;
    const saving = apiKey !== undefined;
    const request = ++keyRequest;
    savingKey = saving;
    if (saving) {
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
      if (request !== keyRequest) return false;
      if (saving && response.status === 400) {
        feedback(keyStatus, 'Enter a valid OpenAI API key.', true);
        return false;
      }
      if (!response.ok || typeof data?.configured !== 'boolean' || (saving && data.configured !== Boolean(apiKey))) {
        throw new Error();
      }
      if (saving) {
        key.value = '';
        removeOnSave = false;
      }
      if (configured !== data.configured) resetSummary();
      configured = data.configured;
      const persistent = data.persistent === true;
      el('openai-key-storage').textContent = persistent
        ? 'Your key stays in your user account on this computer through dashboard updates and restarts.'
        : 'Restart the dashboard server, then save your key to keep it through updates.';
      const configuredMessage = persistent ? 'An API key is saved on this computer.' : 'An API key is active for this server session only.';
      confirmedKeyMessage = configured ? configuredMessage : 'No API key saved.';
      renderKeyDraft();
      return true;
    } catch {
      if (request !== keyRequest) return false;
      if (configured === undefined) configured = false;
      const message = saving ? 'Could not save the API key settings. Try again.' : 'Could not read the key settings. Check the local dashboard server and try again.';
      if (saving || (!removeOnSave && !key.value.trim())) feedback(keyStatus, message, true);
      return false;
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

  async function saveKeyDraft() {
    if (savingKey) return false;
    const draft = key.value.trim();
    if (!removeOnSave && !draft) return true;
    return syncKey(removeOnSave ? '' : draft);
  }

  key.addEventListener('input', () => {
    if (key.value.trim()) removeOnSave = false;
    renderKeyDraft();
  });
  removeKey.addEventListener('click', () => {
    key.value = '';
    removeOnSave = !removeOnSave;
    renderKeyDraft();
  });
  el('settings-dialog').addEventListener('close', () => {
    key.value = '';
    removeOnSave = false;
    renderKeyDraft();
  });
  configure.addEventListener('click', () => {
    openSettings(configure);
    key.focus();
  });
  generate.addEventListener('click', generateSummary);
  void syncKey();
  return { setSelection, refreshKeyStatus: () => syncKey(), saveKeyDraft };
}
