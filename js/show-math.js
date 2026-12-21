/*
 * show-math.js — the "Show the math" switch shared by the simulator pages.
 *
 * Load it right after <body>. While the math is hidden, <body> has the class
 * "math-hidden" and the CSS hides formulas, symbols and HCM-only numbers
 * (anything with class "math", "math-only", "sym", "vars" ...). The choice is
 * remembered (localStorage), so it carries over to the other pages.
 */
(function () {
  const KEY = 'showMath';
  let on = false;
  try { on = localStorage.getItem(KEY) === '1'; } catch (e) { /* private mode: just don't remember */ }

  function apply() {
    document.body.classList.toggle('math-hidden', !on);
    for (const btn of document.querySelectorAll('[data-math-toggle]')) {
      btn.setAttribute('aria-pressed', String(on));
      btn.textContent = on ? 'Hide the math' : 'Show the math';
    }
    // Pages listen for this to redraw anything whose size depends on what is visible
    window.dispatchEvent(new Event('mathtoggle'));
  }

  document.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-math-toggle]');
    if (!btn) return;
    on = !on;
    try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) { /* ignore */ }
    apply();
    if (on && btn.dataset.mathToggle === 'scroll') {
      const first = document.querySelector('.math');
      if (first) first.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  document.body.classList.toggle('math-hidden', !on);   // before the page paints
  document.addEventListener('DOMContentLoaded', apply);
})();
