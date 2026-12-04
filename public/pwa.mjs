// Apply the saved theme in the head, before the dashboard or offline page is painted.
(() => {
  const storageKey = 'git-activity-dashboard-theme';
  const system = window.matchMedia?.('(prefers-color-scheme: dark)');
  const preference = value => value === 'light' || value === 'dark' ? value : 'system';
  let choice = 'system';
  let toggle;
  try { choice = preference(localStorage.getItem(storageKey)); } catch { /* Storage is optional. */ }

  function applyTheme() {
    const theme = choice === 'system' ? (system?.matches ? 'dark' : 'light') : choice;
    if (document.documentElement.dataset.theme !== theme) {
      document.documentElement.dataset.theme = theme;
      window.dispatchEvent(new Event('dashboard-theme-change'));
    }
    if (toggle) {
      const action = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
      toggle.setAttribute('aria-label', action);
      toggle.title = action;
    }
  }

  applyTheme();
  if (system?.addEventListener) system.addEventListener('change', applyTheme);
  else system?.addListener?.(applyTheme);
  window.addEventListener('storage', event => {
    if (event.key !== storageKey && event.key !== null) return;
    choice = preference(event.newValue);
    applyTheme();
  });

  function bindPageControls() {
    toggle = document.getElementById('theme-toggle');
    if (toggle) {
      applyTheme();
      toggle.addEventListener('click', () => {
        choice = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        applyTheme();
        try { localStorage.setItem(storageKey, choice); } catch { /* Keep this tab's choice. */ }
      });
      toggle.disabled = false;
    }

    const installButton = document.getElementById('install-app');
    if (installButton) setupInstall(installButton);
  }

  function setupInstall(installButton) {
    const installStatus = document.getElementById('install-status');
    const standalone = window.matchMedia?.('(display-mode: standalone)');
    let installPrompt;

    function hideInstall() {
      installPrompt = undefined;
      installButton.hidden = true;
    }

    window.addEventListener('beforeinstallprompt', event => {
      event.preventDefault();
      if (standalone?.matches || navigator.standalone) return;
      installPrompt = event;
      installButton.hidden = false;
    });

    installButton.addEventListener('click', async () => {
      if (!installPrompt) return;
      const prompt = installPrompt;
      installPrompt = undefined;
      installButton.disabled = true;
      try {
        await prompt.prompt();
        const { outcome } = await prompt.userChoice;
        installStatus.textContent = outcome === 'accepted' ? 'Installing Git Activity Dashboard.' : 'Installation canceled.';
      } catch {
        installStatus.textContent = 'Use your browser’s install option to install Git Activity Dashboard.';
      } finally {
        installButton.disabled = false;
        installButton.hidden = !installPrompt;
      }
    });

    window.addEventListener('appinstalled', () => {
      hideInstall();
      installStatus.textContent = 'Git Activity Dashboard is installed.';
    });
    function displayModeChanged() {
      if (standalone?.matches) hideInstall();
    }
    if (standalone?.addEventListener) standalone.addEventListener('change', displayModeChanged);
    else standalone?.addListener?.(displayModeChanged);

    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {
        console.warn('Offline support could not start. Restart the dashboard server after upgrading, then reload.');
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindPageControls, { once: true });
  } else {
    bindPageControls();
  }
})();
