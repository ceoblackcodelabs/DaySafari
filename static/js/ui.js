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

/* ---- cookie choice + Google Translate (language picker, automatic language by device/location) ------------------- */
(function () {
  'use strict';
  var LANGS = [['en', 'English'], ['sw', 'Kiswahili'], ['fr', 'Fran\u00e7ais'], ['de', 'Deutsch'], ['es', 'Espa\u00f1ol'], ['it', 'Italiano'], ['pt', 'Portugu\u00eas'],
    ['nl', 'Nederlands'], ['ar', '\u0627\u0644\u0639\u0631\u0628\u064a\u0629'], ['zh-CN', '\u4e2d\u6587 (\u7b80\u4f53)'], ['hi', '\u0939\u093f\u0928\u094d\u0926\u0940'], ['ja', '\u65e5\u672c\u8a9e'], ['ko', '\ud55c\uad6d\uc5b4'],
    ['ru', '\u0420\u0443\u0441\u0441\u043a\u0438\u0439'], ['tr', 'T\u00fcrk\u00e7e'], ['pl', 'Polski'], ['sv', 'Svenska'], ['da', 'Dansk'], ['no', 'Norsk'], ['fi', 'Suomi'], ['cs', '\u010ce\u0161tina'],
    ['el', '\u0395\u03bb\u03bb\u03b7\u03bd\u03b9\u03ba\u03ac'], ['iw', '\u05e2\u05d1\u05e8\u05d9\u05ea'], ['th', '\u0e44\u0e17\u0e22'], ['id', 'Bahasa Indonesia'], ['vi', 'Ti\u1ebfng Vi\u1ec7t'], ['am', '\u12a0\u121b\u122d\u129b'],
    ['so', 'Soomaali'], ['rw', 'Kinyarwanda'], ['lg', 'Luganda'], ['zu', 'isiZulu'], ['af', 'Afrikaans'], ['uk', '\u0423\u043a\u0440\u0430\u0457\u043d\u0441\u044c\u043a\u0430'], ['ro', 'Rom\u00e2n\u0103'], ['hu', 'Magyar'],
    ['bn', '\u09ac\u09be\u0982\u09b2\u09be'], ['ur', '\u0627\u0631\u062f\u0648'], ['tl', 'Filipino'], ['ms', 'Bahasa Melayu'], ['ha', 'Hausa'], ['yo', 'Yor\u00f9b\u00e1'], ['ig', 'Igbo']];
  var CODES = LANGS.map(function (l) { return l[0]; });
  var ALIAS = { zh: 'zh-CN', he: 'iw', fil: 'tl', nb: 'no', nn: 'no' };
  var ZONES = { 'Europe/Paris': 'fr', 'Europe/Brussels': 'fr', 'Europe/Berlin': 'de', 'Europe/Vienna': 'de', 'Europe/Zurich': 'de', 'Europe/Madrid': 'es', 'America/Mexico_City': 'es',
    'America/Bogota': 'es', 'America/Argentina/Buenos_Aires': 'es', 'America/Lima': 'es', 'America/Santiago': 'es', 'Europe/Rome': 'it', 'Europe/Lisbon': 'pt', 'America/Sao_Paulo': 'pt',
    'Europe/Amsterdam': 'nl', 'Asia/Dubai': 'ar', 'Asia/Riyadh': 'ar', 'Asia/Qatar': 'ar', 'Africa/Cairo': 'ar', 'Asia/Tokyo': 'ja', 'Asia/Seoul': 'ko', 'Asia/Shanghai': 'zh-CN',
    'Asia/Hong_Kong': 'zh-CN', 'Asia/Kolkata': 'hi', 'Asia/Calcutta': 'hi', 'Europe/Moscow': 'ru', 'Europe/Istanbul': 'tr', 'Europe/Warsaw': 'pl', 'Europe/Stockholm': 'sv',
    'Europe/Copenhagen': 'da', 'Europe/Oslo': 'no', 'Europe/Helsinki': 'fi', 'Europe/Prague': 'cs', 'Europe/Athens': 'el', 'Asia/Bangkok': 'th', 'Asia/Jakarta': 'id',
    'Asia/Ho_Chi_Minh': 'vi', 'Africa/Addis_Ababa': 'am', 'Africa/Mogadishu': 'so', 'Africa/Kigali': 'rw', 'Africa/Johannesburg': 'af', 'Europe/Kiev': 'uk', 'Europe/Kyiv': 'uk',
    'Europe/Bucharest': 'ro', 'Europe/Budapest': 'hu', 'Asia/Dhaka': 'bn', 'Asia/Karachi': 'ur', 'Asia/Manila': 'tl', 'Asia/Kuala_Lumpur': 'ms', 'Africa/Lagos': 'en' };

  var store = function (k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} return null; };
  var setCookie = function (name, value, days) {
    var exp = days ? '; max-age=' + days * 86400 : '; max-age=0';
    document.cookie = name + '=' + value + exp + '; path=/; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
  };

  // ---- cookie choice ---------------------------------------------------------------------------------------------
  var consent = store('dsaConsent');
  var bar = document.getElementById('cookieBar');
  var decide = function (v) { consent = v; store('dsaConsent', v); setCookie('dsa_consent', v, 365); if (bar) bar.hidden = true; if (v === 'all') autoLanguage(); };
  if (bar) {
    if (!consent) setTimeout(function () { bar.hidden = false; }, 1200);
    Array.prototype.forEach.call(bar.querySelectorAll('[data-cookie]'), function (b) { b.addEventListener('click', function () { decide(b.getAttribute('data-cookie')); }); });
  }

  // ---- language picker ---------------------------------------------------------------------------------------------
  var current = function () { var m = /(?:^|; )googtrans=\/en\/([^;]+)/.exec(document.cookie); return m ? decodeURIComponent(m[1]) : 'en'; };
  var applyCookie = function (code) {
    var host = location.hostname, parts = host.split('.');
    var domains = ['', host, '.' + host, parts.length > 2 ? '.' + parts.slice(-2).join('.') : ''];
    domains.forEach(function (d) {
      var v = code === 'en' ? '; max-age=0' : '; max-age=31536000';
      document.cookie = 'googtrans=' + (code === 'en' ? '' : '/en/' + code) + v + '; path=/' + (d ? '; domain=' + d : '');
    });
  };
  var loaded = false;
  var loadTranslate = function () {
    if (loaded) return; loaded = true;
    window.googleTranslateElementInit = function () {
      try { new google.translate.TranslateElement({ pageLanguage: 'en', autoDisplay: false, includedLanguages: CODES.join(',') }, 'google_translate_element'); } catch (e) {}
    };
    var s = document.createElement('script'); s.async = true; s.src = 'https://translate.google.com/translate_a/element.js?cb=googleTranslateElementInit';
    document.head.appendChild(s);
  };
  var guess = function () {
    var nav = (navigator.languages && navigator.languages[0]) || navigator.language || 'en';
    var base = nav.toLowerCase().split('-')[0];
    var code = ALIAS[base] || (nav.toLowerCase() === 'zh-tw' ? 'zh-CN' : base);
    if (code !== 'en' && CODES.indexOf(code) > -1) return code;
    try { var z = ZONES[Intl.DateTimeFormat().resolvedOptions().timeZone]; if (z && CODES.indexOf(z) > -1) return z; } catch (e) {}
    return 'en';
  };
  function autoLanguage() {
    if (store('dsaLang') || consent !== 'all') return;                    // the visitor already chose, or has not agreed to Google Translate
    var code = guess();
    store('dsaLang', code + ':auto');
    if (code !== 'en') { applyCookie(code); location.reload(); }
  }

  var chosen = (store('dsaLang') || '').split(':')[0];
  var active = chosen && chosen !== 'en' ? chosen : (current() !== 'en' ? current() : 'en');
  if (active !== 'en' && (consent === 'all' || (store('dsaLang') || '').indexOf(':auto') < 0)) { applyCookie(active); loadTranslate(); }
  // A custom list instead of a native <select>: it scrolls with the wheel, touch and keys, but shows no scroll bar.
  var pick = function (code) { store('dsaLang', code); applyCookie(code); location.reload(); };   // an explicit choice, no cookie banner needed
  var labelOf = function (code) { for (var i = 0; i < LANGS.length; i++) if (LANGS[i][0] === code) return LANGS[i][1]; return 'English'; };
  var openMenus = [];
  var closeAll = function () { openMenus.forEach(function (c) { c(); }); };
  document.addEventListener('click', function (e) { if (!e.target.closest || !e.target.closest('.gt-dd')) closeAll(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeAll(); });
  Array.prototype.forEach.call(document.querySelectorAll('select[data-gt-lang]'), function (sel) {
    var wrap = document.createElement('div');
    wrap.className = 'gt-dd' + (sel.classList.contains('mobile-lang') ? ' gt-dd-wide' : '');
    var btn = document.createElement('button'); btn.type = 'button'; btn.className = 'gt-dd-btn';
    btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-label', sel.getAttribute('aria-label') || 'Language');
    btn.textContent = labelOf(active);
    var list = document.createElement('ul'); list.className = 'gt-dd-list'; list.setAttribute('role', 'listbox'); list.hidden = true;
    LANGS.forEach(function (l) {
      var li = document.createElement('li'); li.setAttribute('role', 'option'); li.tabIndex = -1; li.textContent = l[1]; li.setAttribute('data-code', l[0]);
      if (l[0] === active) li.setAttribute('aria-selected', 'true');
      li.addEventListener('click', function () { if (l[0] === active) { closeMenu(); return; } pick(l[0]); });
      li.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); li.click(); }
        else if (e.key === 'ArrowDown' && li.nextSibling) { e.preventDefault(); li.nextSibling.focus(); }
        else if (e.key === 'ArrowUp' && li.previousSibling) { e.preventDefault(); li.previousSibling.focus(); }
      });
      list.appendChild(li);
    });
    var closeMenu = function () { list.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    openMenus.push(closeMenu);
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var wasHidden = list.hidden; closeAll();
      if (wasHidden) {
        list.hidden = false; btn.setAttribute('aria-expanded', 'true');
        var cur = list.querySelector('[aria-selected="true"]'); if (cur) list.scrollTop = Math.max(0, cur.offsetTop - 60);
      }
    });
    btn.addEventListener('keydown', function (e) { if (e.key === 'ArrowDown') { e.preventDefault(); if (list.hidden) btn.click(); var f = list.querySelector('[aria-selected="true"]') || list.firstChild; if (f) f.focus(); } });
    wrap.appendChild(btn); wrap.appendChild(list);
    sel.parentNode.replaceChild(wrap, sel);
  });
  if (consent === 'all' && !store('dsaLang')) autoLanguage();
})();
