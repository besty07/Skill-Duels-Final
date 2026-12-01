// Apply the saved/system theme before first paint to avoid a flash.
// A separate file (not inline) so the production content security policy allows it.
(function () {
  try {
    const saved = window.localStorage.getItem('skillduels.theme');
    const theme = saved === 'light' || saved === 'dark' ? saved : window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', theme);
  } catch {
    /* storage unavailable */
  }
})();
