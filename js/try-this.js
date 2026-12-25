/*
 * try-this.js — the "Try this" buttons at the top of a page.
 *
 * A demo sets the page up to show one idea, then says what you're looking at.
 * Each page hands TryThis.setup its own demos: { name: function }. A demo
 * function changes the settings and returns what to say:
 *   { text: 'what is happening', next: { label: 'Fix it', run: function } }
 * `next` is optional and works the same way, so demos can go step by step.
 *
 * A link can open a demo too: index.html?try=rush
 */
const TryThis = (function () {
  function setup(demos) {
    const card = document.getElementById('tryThis');
    const note = document.getElementById('tryNote');
    const nextBtn = document.getElementById('tryNext');
    const buttons = [...card.querySelectorAll('[data-try]')];
    let next = null;

    function show(step) {
      document.getElementById('tryText').innerHTML = step.text;
      next = step.next || null;
      nextBtn.hidden = !next;
      if (next) nextBtn.textContent = next.label;
      note.hidden = false;
    }
    // On a phone the page is one column: bring the note to the top of the
    // screen so the picture right below it is in view too.
    function reveal() {
      if (matchMedia('(max-width: 960px)').matches) note.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
    function start(name) {
      for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.try === name));
      show(demos[name]());
    }
    // Once you change a setting yourself, the note no longer describes the page.
    function clear() {
      if (note.hidden) return;
      note.hidden = true;
      next = null;
      for (const b of buttons) b.setAttribute('aria-pressed', 'false');
    }

    for (const b of buttons) b.addEventListener('click', () => { start(b.dataset.try); reveal(); });
    nextBtn.addEventListener('click', () => { if (next) { show(next.run()); reveal(); } });
    // isTrusted: only real clicks and typing count, not the changes a demo makes
    for (const type of ['input', 'change']) {
      document.querySelector('main').addEventListener(type, (event) => {
        if (event.isTrusted && event.target.closest('.controls-card, .day-card')) clear();
      });
    }
    document.querySelector('main').addEventListener('click', (event) => {
      if (event.target.closest('[data-hour], #dayChart, #applyBtn, #restoreBtn, #dcBtn')) clear();
    });

    const asked = new URLSearchParams(location.search).get('try');
    if (asked && Object.prototype.hasOwnProperty.call(demos, asked)) start(asked);
  }
  return { setup };
})();
