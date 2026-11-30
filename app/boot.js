// Classic (render-blocking) script: apply reading prefs before first paint to avoid a flash.
// Inline scripts are blocked by CSP, hence a separate file.
(() => {
  let p = {};
  try { p = JSON.parse(localStorage.getItem('acv-prefs') || '{}'); } catch {}
  const r = document.documentElement;
  r.dataset.theme = p.theme || 'auto';
  if (p.font) r.style.setProperty('--font-size', p.font + 'px');
  if (p.leading) r.style.setProperty('--leading', p.leading);
  if (p.measure) r.style.setProperty('--measure', p.measure + 'ch');
  if (p.clamp) r.style.setProperty('--clamp', p.clamp);
})();
