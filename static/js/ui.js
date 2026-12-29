/* Small shared UI helpers: "type my own" option on choice lists, scroll reveal fallback. No libraries. */
(function () {
  'use strict';
  var OTHER = '__other__';
  var REVEAL = '.section-heading,.card-grid>*,.dest-mosaic>*,.quote,.stat-row>div,.split>div,.form-card,.forest-feature>div,.process-grid>div,.highlights-grid article,.faq-list details,.about-rot,.panel,.gallery-grid>*,.trip-grid>*';

  // ---- every list that asks "where / what" can also take a typed answer -----------------------------------------
  function enhance(sel) {
    if (sel.dataset.otherReady) return;
    sel.dataset.otherReady = '1';
    var form = sel.form, input = form && form.querySelector('[data-other-for="' + sel.name + '"]'), wrapper = null;
    if (input) {                                           // already rendered by the server (booking form): hide its row until needed
      wrapper = input.closest('.field') || input.parentNode;
    } else {
      input = document.createElement('input');
      input.type = 'text'; input.maxLength = 120; input.className = 'other-input'; input.hidden = true;
      input.placeholder = /destination|where|go/i.test(sel.name + ' ' + (sel.closest('label') || {}).textContent) ? 'Type where you would like to go' : 'Type your answer';
      input.setAttribute('aria-label', input.placeholder);
      sel.insertAdjacentElement('afterend', input);
    }
    var toggle = function () {
      var on = sel.value === OTHER;
      (wrapper || input).hidden = !on;
      if (!input.name || input.dataset.auto) { input.name = sel.name + '_other'; input.dataset.auto = '1'; }
      input.required = on;
      if (on) input.focus(); else input.value = '';
    };
    var addOption = function () {
      if (!sel.querySelector('option[value="' + OTHER + '"]') && sel.options.length) {
        var o = document.createElement('option'); o.value = OTHER; o.textContent = 'Other: type my own\u2026'; sel.appendChild(o);
      }
    };
    addOption(); toggle();
    sel.addEventListener('change', toggle);
    new MutationObserver(function () { addOption(); if (input.dataset.auto) input.name = sel.name + '_other'; }).observe(sel, { childList: true });
    if (wrapper) wrapper.hidden = sel.value !== OTHER;
  }
  Array.prototype.forEach.call(document.querySelectorAll('select[data-allow-other]'), enhance);
  // list the dialog builds later (popup questions share the same markup, so they are covered above)

  // ---- scroll reveal: only for browsers without CSS scroll-driven animations; content is never hidden without JS ----
  var supportsCss = window.CSS && CSS.supports && CSS.supports('animation-timeline: view()');
  var reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!supportsCss && !reduced && 'requestAnimationFrame' in window) {
    var els = Array.prototype.slice.call(document.querySelectorAll(REVEAL)).filter(function (e) { return e.getBoundingClientRect().top > innerHeight; });
    els.forEach(function (e) { e.classList.add('rv-pre'); });
    var pending = els, ticking = false;
    var check = function () {
      ticking = false;
      pending = pending.filter(function (e) {
        var r = e.getBoundingClientRect();
        if (r.top < innerHeight * 0.92) { e.classList.add('rv-on'); return false; }   // in view, or already scrolled past
        return true;
      });
      if (!pending.length) { removeEventListener('scroll', onScroll); removeEventListener('resize', onScroll); }
    };
    var onScroll = function () { if (!ticking) { ticking = true; requestAnimationFrame(check); } };
    addEventListener('scroll', onScroll, { passive: true }); addEventListener('resize', onScroll);
    setTimeout(function () { pending.forEach(function (e) { e.classList.add('rv-on'); }); pending = []; }, 6000);   // failsafe: nothing stays hidden
  }
})();
