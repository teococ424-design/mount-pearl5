/* =====================================================================
   Mountain Pearl — front-end behaviour
   Alpine components (page shell, quick bar, booking, gallery, contact)
   plus GSAP scroll animations and the canvas particle effects.
   window.MP is injected by the server: { lang, t, rooms, gallery, settings }
   ===================================================================== */
(function () {
  'use strict';
  const MP = window.MP;
  const T = MP.t;
  const isRo = MP.lang === 'ro';

  /* ---------------- helpers ---------------- */
  const pad = (n) => String(n).padStart(2, '0');
  const ymdUTC = (d) => d.toISOString().slice(0, 10);
  const ymd = (d) => d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : null;
  const fill = (s, n) => String(s).replace('{n}', n);

  function plural(n, word) {
    if (!isRo) return `${n} ${n === 1 ? T[word + '_1'] : T[word + '_few']}`;
    if (n === 1) return `1 ${T[word + '_1']}`;
    const r = n % 100;
    return (n === 0 || (r >= 1 && r <= 19)) ? `${n} ${T[word + '_few']}` : `${n} de ${T[word + '_few']}`;
  }
  function money(v) {
    if (v === null || v === undefined || v === '' || isNaN(v)) return '—';
    const n = Number(v);
    return MP.settings.currency_symbol + n.toLocaleString(isRo ? 'ro-RO' : 'en-GB', { maximumFractionDigits: n % 1 ? 2 : 0 });
  }
  function fmtDate(s) {
    if (!s) return '—';
    return new Date(s + 'T12:00:00Z').toLocaleDateString(isRo ? 'ro-RO' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }
  function pickerOptions(extra) {
    return Object.assign({
      mode: 'range', minDate: 'today', dateFormat: 'Y-m-d', altInput: true, altFormat: 'j M Y',
      locale: isRo && window.flatpickr.l10ns.ro ? window.flatpickr.l10ns.ro : 'default',
      showMonths: window.innerWidth >= 900 ? 2 : 1, disableMobile: true,
    }, extra);
  }
  async function api(url, opts = {}) {
    const res = await fetch(url, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts));
    let data = {};
    try { data = await res.json(); } catch (e) { /* empty */ }
    return { ok: res.ok, status: res.status, data };
  }
  const maxCapacity = Math.max(1, ...MP.rooms.map(r => r.capacity));

  /* Room "Book this room" links (server-rendered cards) */
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-book-room]');
    if (a) window.dispatchEvent(new CustomEvent('mp-room', { detail: a.dataset.bookRoom }));
  });

  document.addEventListener('alpine:init', () => {
    const Alpine = window.Alpine;

    /* ---------------- page shell (header, theme, mobile bar) ---------------- */
    Alpine.data('pageShell', () => ({
      darkMode: (() => { try { return localStorage.getItem('mp-dark-mode') === 'true'; } catch (e) { return false; } })(),
      scrolled: false, navHidden: false, lastScroll: 0, mobileMenuOpen: false, showMobileBar: false, bookingVisible: false,
      headerTop: 0,
      init() {
        this.$watch('darkMode', v => { try { localStorage.setItem('mp-dark-mode', v); } catch (e) {} });
        this.$watch('mobileMenuOpen', v => { if (v) this.$nextTick(() => this.$refs.mobileCloseBtn && this.$refs.mobileCloseBtn.focus()); });
        const bar = document.querySelector('.announcement');
        this.annH = bar ? bar.offsetHeight : 0;
        this.headerTop = this.annH;
        const booking = document.getElementById('booking');
        if (booking) new IntersectionObserver(([en]) => { this.bookingVisible = en.isIntersecting; this.onScroll(); }, { threshold: 0.05 }).observe(booking);
        this.onScroll();
      },
      onScroll() {
        const y = window.pageYOffset;
        this.scrolled = y > 50;
        this.navHidden = y > this.lastScroll && y > 200 && !this.mobileMenuOpen;
        this.lastScroll = y;
        this.headerTop = Math.max(0, this.annH - y);
        this.showMobileBar = y > window.innerHeight * 0.85 && !this.bookingVisible;
      },
    }));

    /* ---------------- hero quick-availability bar ---------------- */
    Alpine.data('quickBar', () => ({
      guests: 2, maxGuests: maxCapacity, checkIn: null, checkOut: null, fp: null,
      init() {
        this.fp = flatpickr(this.$refs.range, pickerOptions({
          onChange: (d) => { this.checkIn = ymd(d[0]); this.checkOut = d[1] ? ymd(d[1]) : null; },
        }));
      },
      go() {
        if (!this.checkOut) { this.fp.open(); return; }
        window.dispatchEvent(new CustomEvent('mp-stay', { detail: { checkIn: this.checkIn, checkOut: this.checkOut, guests: this.guests } }));
        document.getElementById('booking').scrollIntoView({ behavior: 'smooth' });
      },
    }));

    /* ---------------- booking engine ---------------- */
    Alpine.data('bookingForm', () => ({
      MP, room: null, guests: 2, maxGuests: maxCapacity, checkIn: null, checkOut: null,
      breakfast: false, spa: false, name: '', phone: '', email: '', message: '', website: '', consent: false,
      avail: {}, loading: false, submitting: false, result: null, serverError: '',
      errors: { room: false, dates: false, fields: false, consent: false },
      displayTotal: null, fp: null, _ctrl: null, _t: null,

      init() {
        this.fp = flatpickr(this.$refs.daterange, pickerOptions({
          onChange: (d) => {
            this.checkIn = ymd(d[0]); this.checkOut = d[1] ? ymd(d[1]) : null;
            if (this.checkOut) { this.errors.dates = false; this.fetchAvail(); } else this.avail = {};
          },
        }));
        this.$watch('guests', () => { if (this.room && !this.roomOk(this.byslug(this.room))) this.room = null; this.fetchAvail(); });
        this.$watch(() => this.total(), (val) => this.animateTotal(val));

        window.addEventListener('mp-stay', (e) => {
          const { checkIn, checkOut, guests } = e.detail;
          this.guests = Math.min(maxCapacity, guests);
          this.fp.setDate([checkIn, checkOut], true);
        });
        window.addEventListener('mp-room', (e) => {
          const r = this.byslug(e.detail);
          if (!r) return;
          if (r.capacity < this.guests) this.guests = r.capacity;
          this.room = r.slug; this.errors.room = false;
        });
      },

      byslug(s) { return MP.rooms.find(r => r.slug === s); },
      selectedRoom() { return this.room ? this.byslug(this.room) : null; },
      hasDates() { return !!(this.checkIn && this.checkOut); },
      nights() { return this.hasDates() ? Math.round((new Date(this.checkOut) - new Date(this.checkIn)) / 864e5) : 0; },
      roomOk(r) {
        if (!r || r.capacity < this.guests) return false;
        if (!this.hasDates()) return true;
        const a = this.avail[r.slug];
        return !a || a.available;
      },
      roomLine(r) {
        if (r.capacity < this.guests) return fill(T.too_many, r.capacity);
        const a = this.avail[r.slug];
        if (this.hasDates() && a) {
          if (!a.available) return a.reason === 'closed' ? T.closed : T.sold_out;
          return money(a.roomTotal) + ' · ' + fill(T.for_stay, plural(a.nights, 'night'));
        }
        return T.from + ' ' + money(r.price) + ' ' + T.per_night;
      },
      pick(r) { if (!this.roomOk(r)) return; this.room = r.slug; this.errors.room = false; this.serverError = ''; },
      quote() { return this.room && this.hasDates() && this.avail[this.room] ? this.avail[this.room] : null; },
      breakfastCost() { return Number(MP.settings.breakfast_price) * this.guests * Math.max(1, this.nights()); },
      total() {
        const q = this.quote();
        if (!q) return null;
        return q.roomTotal + (this.breakfast ? this.breakfastCost() : 0) + (this.spa ? Number(MP.settings.spa_price) : 0);
      },
      animateTotal(val) {
        if (val === null) { this.displayTotal = null; return; }
        const obj = { n: this.displayTotal || 0 };
        if (window.gsap) {
          gsap.to(obj, { n: val, duration: 0.6, ease: 'power2.out', onUpdate: () => { this.displayTotal = Math.round(obj.n); }, onComplete: () => { this.displayTotal = val; } });
          gsap.fromTo(this.$refs.totalEl, { scale: 1.12 }, { scale: 1, duration: 0.45, ease: 'power2.out' });
        } else this.displayTotal = val;
      },
      localQuote(r) {
        let total = 0;
        for (let d = new Date(this.checkIn + 'T12:00:00Z'); ymdUTC(d) < this.checkOut; d.setUTCDate(d.getUTCDate() + 1)) {
          const dow = d.getUTCDay();
          total += ((dow === 5 || dow === 6) && r.weekend_price) ? r.weekend_price : r.price;
        }
        return { slug: r.slug, available: true, nights: this.nights(), roomTotal: total };
      },
      fetchAvail() {
        if (!this.hasDates()) return;
        if (MP.static) { const m = {}; MP.rooms.forEach(r => { m[r.slug] = this.localQuote(r); }); this.avail = m; return; }
        clearTimeout(this._t);
        this._t = setTimeout(async () => {
          if (this._ctrl) this._ctrl.abort();
          this._ctrl = new AbortController();
          this.loading = true;
          try {
            const q = new URLSearchParams({ checkIn: this.checkIn, checkOut: this.checkOut, guests: this.guests, lang: MP.lang });
            const res = await fetch('/api/availability?' + q, { signal: this._ctrl.signal });
            const data = await res.json();
            if (!res.ok) { this.serverError = this.errorText(data.error); this.avail = {}; return; }
            this.serverError = '';
            const map = {};
            data.rooms.forEach(r => { map[r.slug] = r; });
            this.avail = map;
            if (this.room && !this.roomOk(this.byslug(this.room))) { this.room = null; this.errors.room = true; }
          } catch (e) { if (e.name !== 'AbortError') this.serverError = T.err_generic; }
          finally { this.loading = false; }
        }, 150);
      },
      emailValid() { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(this.email); },
      phoneValid() { return /^[+\d(][\d\s().\-/]{5,24}$/.test(this.phone); },
      validate() {
        this.errors.dates = !this.hasDates();
        this.errors.room = !this.room || !this.roomOk(this.selectedRoom());
        this.errors.fields = !this.name || !this.phoneValid() || !this.emailValid();
        this.errors.consent = !this.consent;
        return !Object.values(this.errors).some(Boolean);
      },
      errorText(code, extra) {
        const map = { unavailable: T.err_unavailable, past_dates: T.err_past, invalid_dates: T.err_dates,
          min_nights: fill(T.err_min_nights, (extra && extra.min) || MP.settings.min_nights), fields: T.err_fields, consent: T.err_consent };
        return map[code] || T.err_generic;
      },
      async submit() {
        this.serverError = '';
        if (!this.validate()) return;
        if (MP.static) { this.result = this.staticRequest(); this.$nextTick(() => document.getElementById('booking').scrollIntoView({ behavior: 'smooth' })); return; }
        this.submitting = true;
        try {
          const { ok, status, data } = await api('/api/bookings', { method: 'POST', body: JSON.stringify({
            room: this.room, checkIn: this.checkIn, checkOut: this.checkOut, guests: this.guests, breakfast: this.breakfast, spa: this.spa,
            name: this.name, phone: this.phone, email: this.email, message: this.message, consent: this.consent, website: this.website, lang: MP.lang,
          }) });
          if (ok) {
            this.result = data;
            this.$nextTick(() => document.getElementById('booking').scrollIntoView({ behavior: 'smooth' }));
          } else {
            this.serverError = status === 429 ? T.err_generic : this.errorText(data.error, data);
            if (status === 409) this.fetchAvail();
          }
        } catch (e) { this.serverError = T.err_generic; }
        finally { this.submitting = false; }
      },
      staticRequest() {
        const r = this.selectedRoom();
        const L = (k) => T[k];
        const lines = [
          (isRo ? 'Cerere de rezervare' : 'Booking request') + ' — Mountain Pearl', '',
          L('room') + ': ' + r.name,
          L('checkin') + ': ' + fmtDate(this.checkIn) + ' · ' + L('checkout') + ': ' + fmtDate(this.checkOut) + ' (' + plural(this.nights(), 'night') + ')',
          L('guests') + ': ' + this.guests,
          L('breakfast_line') + ': ' + (this.breakfast ? '✓' : '—') + ' · ' + L('spa_line') + ': ' + (this.spa ? '✓' : '—'),
          L('estimated_total') + ': ' + money(this.total()), '',
          L('full_name') + ': ' + this.name, L('phone') + ': ' + this.phone, L('email') + ': ' + this.email,
        ];
        if (this.message.trim()) lines.push('', this.message.trim());
        const body = lines.join('\n');
        const subject = (isRo ? 'Cerere rezervare ' : 'Booking request ') + fmtDate(this.checkIn) + ' — ' + this.name;
        return {
          static: true, ref: '',
          mailto: 'mailto:' + MP.contact.email + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body),
          wa: 'https://wa.me/' + MP.contact.phone.replace(/^\+/, '') + '?text=' + encodeURIComponent(body),
        };
      },
      reset() {
        this.result = null; this.room = null; this.breakfast = false; this.spa = false; this.message = ''; this.consent = false;
        this.fp.clear(); this.checkIn = this.checkOut = null; this.avail = {};
      },
      plural, money, fmtDate,
    }));

    /* ---------------- gallery ---------------- */
    Alpine.data('galleryApp', () => ({
      images: MP.gallery, index: 0, lightboxOpen: false, gridOpen: false, filter: 'all', _x: 0,
      get categories() { return ['all', ...new Set(this.images.map(i => i.category))]; },
      get filtered() { return this.filter === 'all' ? this.images : this.images.filter(i => i.category === this.filter); },
      catLabel(c) { return T['cat_' + c] || c || ''; },
      mosaicClass(i) {
        return ['col-span-12 lg:col-span-7 row-span-2', 'col-span-6 lg:col-span-5', 'col-span-6 lg:col-span-5',
                'col-span-6 lg:col-span-5', 'col-span-6 lg:col-span-7'][i] || 'col-span-6';
      },
      open(i) { this.index = Math.max(0, i); this.lightboxOpen = true; },
      openGrid() { this.filter = 'all'; this.gridOpen = true; },
      next() { this.index = (this.index + 1) % this.images.length; },
      prev() { this.index = (this.index - 1 + this.images.length) % this.images.length; },
      closeAll() { if (this.lightboxOpen) this.lightboxOpen = false; else this.gridOpen = false; },
      touchStart(e) { this._x = e.changedTouches[0].clientX; },
      touchEnd(e) { const dx = e.changedTouches[0].clientX - this._x; if (Math.abs(dx) > 50) (dx < 0 ? this.next() : this.prev()); },
    }));

    /* ---------------- contact form ---------------- */
    Alpine.data('contactForm', () => ({
      name: '', email: '', message: '', website: '', submitting: false, sent: false, error: '',
      async submit() {
        this.error = '';
        if (!this.name || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(this.email) || this.message.trim().length < 2) { this.error = T.err_fields; return; }
        if (MP.static) {
          location.href = 'mailto:' + MP.contact.email + '?subject=' + encodeURIComponent('Mountain Pearl — ' + this.name) + '&body=' + encodeURIComponent(this.message + '\n\n' + this.name + ' <' + this.email + '>');
          this.sent = true; return;
        }
        this.submitting = true;
        try {
          const { ok } = await api('/api/contact', { method: 'POST', body: JSON.stringify({ name: this.name, email: this.email, message: this.message, website: this.website }) });
          if (ok) this.sent = true; else this.error = T.err_generic;
        } catch (e) { this.error = T.err_generic; }
        finally { this.submitting = false; }
      },
    }));
  });

  /* =====================================================================
     Animations (GSAP) — gated behind prefers-reduced-motion
     ===================================================================== */
  if (window.lucide) lucide.createIcons();

  // Split headings into words → characters. Words never break mid-word,
  // so long Romanian titles wrap naturally on small screens.
  document.querySelectorAll('.split-text').forEach(el => {
    const words = el.textContent.trim().split(/\s+/);
    el.textContent = '';
    el.setAttribute('aria-label', words.join(' '));
    words.forEach((w, wi) => {
      const word = document.createElement('span');
      word.className = 'char-word'; word.setAttribute('aria-hidden', 'true');
      [...w].forEach(ch => { const s = document.createElement('span'); s.className = 'char-span'; s.textContent = ch; word.appendChild(s); });
      el.appendChild(word);
      if (wi < words.length - 1) el.appendChild(document.createTextNode(' '));
    });
  });

  const loader = document.getElementById('mp-loader');
  // Full opening on the first visit of a session; a short fade afterwards. Click/tap skips it.
  let firstVisit = true;
  try { firstVisit = !sessionStorage.getItem('mp-intro'); sessionStorage.setItem('mp-intro', '1'); } catch (e) {}
  if (loader && !firstVisit) loader.classList.add('is-quick');
  const started = performance.now();
  const minShow = firstVisit ? 2000 : 300;
  let opened = false, heroStarted = false;
  function openPage() {
    if (opened) return; opened = true;
    if (loader) { loader.classList.add('is-done'); setTimeout(() => loader.remove(), 1600); }
    setTimeout(() => runHero(), 250);
  }
  function runHero() { if (heroStarted) return; heroStarted = true; startHero(); }
  const whenReady = () => setTimeout(openPage, Math.max(0, minShow - (performance.now() - started)));
  if (document.readyState === 'complete') whenReady(); else window.addEventListener('load', whenReady);
  setTimeout(openPage, 3500); // never hold the page hostage to a slow connection
  if (loader) loader.addEventListener('click', openPage);

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let startHero = () => {};

  if (window.gsap) {
    gsap.registerPlugin(ScrollTrigger);
    ScrollTrigger.config({ ignoreMobileResize: true });
    const progress = document.getElementById('scroll-progress');
    if (progress) gsap.to(progress, { scaleX: 1, ease: 'none', scrollTrigger: { start: 0, end: 'max', scrub: 0.2 } });

    const mm = gsap.matchMedia();
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      gsap.set('.hero-reveal', { y: 26, opacity: 0 });
      startHero = () => {
        gsap.fromTo('#hero-bg', { scale: 1.24 }, { scale: 1.1, duration: 2.6, ease: 'power3.out' });
        gsap.to('.hero-reveal', { y: 0, opacity: 1, duration: 1, stagger: 0.12, ease: 'power3.out', delay: 0.35 });
      };

      document.querySelectorAll('.split-text').forEach(el => {
        ScrollTrigger.create({ trigger: el, start: 'top 90%', once: true, onEnter: () =>
          gsap.to(el.querySelectorAll('.char-span'), { y: 0, opacity: 1, stagger: 0.012, duration: 0.5, ease: 'power3.out' }) });
      });
      gsap.to('#hero-bg', { yPercent: 14, ease: 'none', scrollTrigger: { trigger: '#hero', start: 'top top', end: 'bottom top', scrub: true } });
      gsap.utils.toArray('.parallax-slow').forEach(el =>
        gsap.to(el, { yPercent: -12, ease: 'none', scrollTrigger: { trigger: el, start: 'top bottom', end: 'bottom top', scrub: true } }));
      gsap.utils.toArray('.scroll-reveal').forEach(el =>
        gsap.from(el, { y: 26, opacity: 0, duration: 0.7, ease: 'power3.out', scrollTrigger: { trigger: el, start: 'top 90%', once: true } }));
      gsap.utils.toArray('.room-card').forEach((el, i) =>
        gsap.from(el, { y: 40, opacity: 0, duration: 0.8, delay: (i % 3) * 0.08, ease: 'power3.out', scrollTrigger: { trigger: el, start: 'top 92%', once: true } }));
      gsap.utils.toArray('.scroll-zoom').forEach(img =>
        gsap.fromTo(img, { scale: 1.1 }, { scale: 1, duration: 1.2, ease: 'power2.out', scrollTrigger: { trigger: img, start: 'top 95%', once: true } }));
      initCursor();
    });
    mm.add('(prefers-reduced-motion: reduce)', () => {
      gsap.set('.char-span, .hero-reveal, .scroll-reveal', { opacity: 1, y: 0, scale: 1 });
    });
  }

  /* Lag cursor (desktop, fine pointers only) */
  function initCursor() {
    const cursor = document.getElementById('custom-cursor');
    if (!cursor || !window.matchMedia('(pointer: fine)').matches) { cursor && (cursor.style.display = 'none'); return; }
    let px = -100, py = -100, mx = -100, my = -100;
    gsap.ticker.add(() => { px += (mx - px) * 0.15; py += (my - py) * 0.15; gsap.set(cursor, { x: px, y: py, xPercent: -50, yPercent: -50 }); });
    window.addEventListener('mousemove', (e) => { mx = e.clientX; my = e.clientY; });
    document.addEventListener('mouseover', (e) => {
      const hit = e.target.closest('a, button, input, textarea, select, label');
      gsap.to(cursor, { scale: hit ? 1.6 : 1, duration: 0.3 });
    });
  }

  /* Active nav link */
  const navLinks = document.querySelectorAll('.nav-link[href^="#"]');
  const io = new IntersectionObserver((entries) => entries.forEach(en => {
    if (en.isIntersecting) navLinks.forEach(l => l.classList.toggle('active-link', l.getAttribute('href') === '#' + en.target.id));
  }), { rootMargin: '-45% 0px -50% 0px' });
  document.querySelectorAll('section[id]').forEach(s => io.observe(s));

  /* Canvas particles — only animate while visible */
  function particles(id, color, count) {
    const canvas = document.getElementById(id);
    if (!canvas || reduce) return;
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = 0, h = 0, raf = null;
    const resize = () => { w = canvas.parentElement.offsetWidth; h = canvas.parentElement.offsetHeight; canvas.width = w * dpr; canvas.height = h * dpr; canvas.style.width = w + 'px'; canvas.style.height = h + 'px'; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
    resize(); window.addEventListener('resize', resize);
    const ps = Array.from({ length: count }, () => ({ x: Math.random() * w, y: Math.random() * h, r: Math.random() * 2.2 + 0.4, vx: Math.random() * 0.4 - 0.2, vy: -(Math.random() * 0.4 + 0.1), a: Math.random() * 0.5 + 0.1 }));
    const loop = () => {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = color; ctx.shadowColor = color; ctx.shadowBlur = 8;
      for (const p of ps) {
        p.x += p.vx; p.y += p.vy;
        if (p.y < 0) { p.y = h; p.x = Math.random() * w; }
        ctx.globalAlpha = p.a; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
      }
      raf = requestAnimationFrame(loop);
    };
    new IntersectionObserver(([en]) => {
      if (en.isIntersecting) { if (!raf) loop(); } else { cancelAnimationFrame(raf); raf = null; }
    }).observe(canvas);
  }
  window.addEventListener('load', () => {
    particles('hero-canvas', '#C8A96A', 40);
    particles('spa-canvas', '#A5F3FC', 22);
    if (window.ScrollTrigger) ScrollTrigger.refresh();
  });
})();
