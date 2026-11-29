const installButton = document.getElementById('install-app');
const installStatus = document.getElementById('install-status');
const standalone = window.matchMedia('(display-mode: standalone)');
let installPrompt;

function hideInstall() {
  installPrompt = undefined;
  installButton.hidden = true;
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  if (standalone.matches || navigator.standalone) return;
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
standalone.addEventListener('change', () => {
  if (standalone.matches) hideInstall();
});

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {
    // Keep the live dashboard usable if offline support is unavailable.
    console.warn('Offline support could not start. Restart the dashboard server after upgrading, then reload.');
  });
}
