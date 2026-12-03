// Apply the saved theme before the dashboard or offline page is painted.
(() => {
  const storageKey = 'git-activity-dashboard-theme';
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  const preference = value => value === 'light' || value === 'dark' ? value : 'system';
  let choice = 'system';
  try { choice = preference(localStorage.getItem(storageKey)); } catch { /* Storage is optional. */ }

  function apply() {
    const theme = choice === 'system' ? (system.matches ? 'dark' : 'light') : choice;
    if (document.documentElement.dataset.theme !== theme) {
      document.documentElement.dataset.theme = theme;
      window.dispatchEvent(new Event('dashboard-theme-change'));
    }
    const select = document.getElementById('theme-preference');
    if (select) select.value = choice;
  }

  apply();
  system.addEventListener('change', apply);
  window.addEventListener('storage', event => {
    if (event.key !== storageKey && event.key !== null) return;
    choice = preference(event.newValue);
    apply();
  });
  document.addEventListener('DOMContentLoaded', () => {
    const select = document.getElementById('theme-preference');
    if (!select) return;
    select.value = choice;
    select.addEventListener('change', () => {
      choice = preference(select.value);
      apply();
      try { localStorage.setItem(storageKey, choice); } catch { /* Keep this tab's choice. */ }
    });
  });
})();
