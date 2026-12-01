/* ==========================================================================
   ZERO FM — Controlador Opcional de Motion Graphics (motion.js)
   --------------------------------------------------------------------------
   - Clave localStorage: "zerofm_motion_style" ("classic" | "glass" | "broadcast" | "holo")
   - Por defecto: "classic" (0 cambios respecto a la web actual).
   - 0 lecturas/escrituras de Firebase; 100% cliente GPU.
   ========================================================================== */
(function () {
  'use strict';

  const STORAGE_KEY = 'zerofm_motion_style';
  const NAV_FLAG = 'zerofm_motion_nav_transition';
  const VALID_MODES = ['classic', 'glass', 'broadcast', 'holo'];
  const MODE_LABELS = {
    classic: 'Clásico',
    glass: 'Glass Pro',
    broadcast: 'Broadcast',
    holo: 'Neo-Holo'
  };

  function getStoredMode() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return VALID_MODES.includes(saved) ? saved : 'classic';
    } catch (_) {
      return 'classic';
    }
  }

  function saveMode(mode) {
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch (_) {}
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function getCurtainGradient(mode) {
    if (mode === 'broadcast') return 'linear-gradient(120deg, #facc15, #f43f5e)';
    if (mode === 'holo') return 'linear-gradient(120deg, #06b6d4, #a855f7, #ec4899)';
    return 'linear-gradient(120deg, #ec4899, #6366f1)';
  }

  let curtainEl = null;
  let canvasEl = null;
  let canvasCtx = null;
  let sparks = [];
  let sparkRaf = null;

  function ensureMotionDOM() {
    if (!document.body) return;

    if (!document.getElementById('zfm-motion-bg')) {
      const bg = document.createElement('div');
      bg.id = 'zfm-motion-bg';
      bg.setAttribute('aria-hidden', 'true');
      bg.innerHTML = `
        <div class="zfm-aurora"></div>
        <div class="zfm-pattern-layer"></div>
        <svg class="zfm-wave-svg" viewBox="0 0 1200 600" preserveAspectRatio="none">
          <defs>
            <linearGradient id="zfmWaveGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stop-color="#ec4899" stop-opacity="0.1" />
              <stop offset="50%" stop-color="#38bdf8" stop-opacity="0.8" />
              <stop offset="100%" stop-color="#a855f7" stop-opacity="0.1" />
            </linearGradient>
          </defs>
          <path fill="none" stroke="url(#zfmWaveGrad)" stroke-width="2.2" stroke-dasharray="180 960">
            <animate attributeName="d" dur="10s" repeatCount="indefinite"
              values="M-50 300 Q 300 150 600 300 T 1250 300; M-50 300 Q 300 440 600 280 T 1250 300; M-50 300 Q 300 150 600 300 T 1250 300" />
            <animate attributeName="stroke-dashoffset" from="1140" to="-180" dur="4s" repeatCount="indefinite" />
          </path>
          <path fill="none" stroke="url(#zfmWaveGrad)" stroke-width="1.2" opacity="0.4">
            <animate attributeName="d" dur="13s" repeatCount="indefinite"
              values="M-50 350 Q 320 460 640 320 T 1250 350; M-50 350 Q 320 220 640 380 T 1250 350; M-50 350 Q 320 460 640 320 T 1250 350" />
          </path>
        </svg>
      `;
      document.body.prepend(bg);
    }

    if (!document.getElementById('zfm-motion-ticker')) {
      const ticker = document.createElement('div');
      ticker.id = 'zfm-motion-ticker';
      ticker.setAttribute('aria-hidden', 'true');
      ticker.innerHTML = `
        <div class="zfm-ticker-track">
          <span>● ZERO FM RADIO</span>
          <span>✦ PIDE TU CANCIÓN CON !ZR</span>
          <span>✦ HALL OF FAME EN VIVO</span>
          <span>✦ EXPERIENCIA MOTION GRAPHICS</span>
          <span>● ZERO FM RADIO</span>
          <span>✦ PIDE TU CANCIÓN CON !ZR</span>
          <span>✦ HALL OF FAME EN VIVO</span>
          <span>✦ EXPERIENCIA MOTION GRAPHICS</span>
        </div>
      `;
      document.body.prepend(ticker);
    }

    if (!document.getElementById('zfm-motion-curtain')) {
      curtainEl = document.createElement('div');
      curtainEl.id = 'zfm-motion-curtain';
      curtainEl.setAttribute('aria-hidden', 'true');
      curtainEl.innerHTML = '<span class="zfm-curtain-text">ZERO FM ✦</span>';
      document.body.appendChild(curtainEl);
    } else {
      curtainEl = document.getElementById('zfm-motion-curtain');
    }

    if (!document.getElementById('zfm-motion-canvas')) {
      canvasEl = document.createElement('canvas');
      canvasEl.id = 'zfm-motion-canvas';
      canvasEl.setAttribute('aria-hidden', 'true');
      document.body.appendChild(canvasEl);
      canvasCtx = canvasEl.getContext('2d');
    } else {
      canvasEl = document.getElementById('zfm-motion-canvas');
      canvasCtx = canvasEl.getContext('2d');
    }
  }

  function triggerCurtain(type, mode) {
    if (!curtainEl || mode === 'classic' || prefersReducedMotion()) return;
    curtainEl.style.background = getCurtainGradient(mode);
    curtainEl.classList.remove('zfm-curtain-active', 'zfm-curtain-exit', 'zfm-curtain-reveal');
    void curtainEl.offsetWidth;
    if (type === 'sweep') {
      curtainEl.classList.add('zfm-curtain-active');
      setTimeout(() => curtainEl.classList.remove('zfm-curtain-active'), 720);
    } else if (type === 'exit') {
      curtainEl.classList.add('zfm-curtain-exit');
    } else if (type === 'reveal') {
      curtainEl.classList.add('zfm-curtain-reveal');
      setTimeout(() => curtainEl.classList.remove('zfm-curtain-reveal'), 460);
    }
  }

  function playEntranceCascade(mode) {
    if (mode === 'classic' || prefersReducedMotion()) return;
    const hasOpenModal = !!document.querySelector('.modal-overlay:not([hidden])');
    const selector = hasOpenModal
      ? '#formulario .field, #formulario .actions, .table-container'
      : '.card, #formulario .field, #formulario .actions, .table-container';
    const targets = document.querySelectorAll(selector);
    targets.forEach((el, idx) => {
      if (idx > 8) return;
      el.classList.remove('zfm-motion-enter');
      void el.offsetWidth;
      el.style.animationDelay = (idx * 0.045) + 's';
      el.classList.add('zfm-motion-enter');
      setTimeout(() => {
        el.classList.remove('zfm-motion-enter');
        el.style.animationDelay = '';
      }, 900);
    });
  }

  function updateUIButtons(mode) {
    document.querySelectorAll('.motion-option[data-motion]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.motion === mode);
      btn.setAttribute('aria-pressed', btn.dataset.motion === mode ? 'true' : 'false');
    });
    document.querySelectorAll('.zfm-motion-picker-label').forEach((lbl) => {
      lbl.textContent = mode === 'classic' ? 'Estilo' : MODE_LABELS[mode];
    });
  }

  function applyMotionMode(mode, options) {
    const opts = options || {};
    const safeMode = VALID_MODES.includes(mode) ? mode : 'classic';
    if (!document.body) return;

    ensureMotionDOM();

    if (safeMode === 'classic') {
      document.body.removeAttribute('data-motion');
      document.querySelectorAll('.pitem').forEach((c) => { c.style.transform = ''; });
      const submitBtn = document.querySelector('#formulario button[type="submit"]');
      if (submitBtn) submitBtn.style.transform = '';
    } else {
      document.body.setAttribute('data-motion', safeMode);
    }

    if (opts.persist !== false) {
      saveMode(safeMode);
    }

    updateUIButtons(safeMode);

    if (opts.animate && safeMode !== 'classic') {
      triggerCurtain('sweep', safeMode);
      setTimeout(() => playEntranceCascade(safeMode), 210);
    }
  }

  /* ---------- Partículas ligeras al enviar solicitud ---------- */
  function burstParticles(x, y, count) {
    const mode = document.body ? document.body.getAttribute('data-motion') : null;
    if (!mode || mode === 'classic' || !canvasEl || !canvasCtx || prefersReducedMotion()) return;

    canvasEl.width = window.innerWidth;
    canvasEl.height = window.innerHeight;
    const palette =
      mode === 'broadcast' ? ['#facc15', '#f43f5e', '#ffffff'] :
      mode === 'holo' ? ['#22d3ee', '#a855f7', '#f472b6', '#ffffff'] :
      ['#ec4899', '#8b5cf6', '#38bdf8', '#ffffff'];

    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const speed = 2.6 + Math.random() * 5.2;
      sparks.push({
        x, y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 2,
        r: 2.5 + Math.random() * 3.5,
        c: palette[i % palette.length],
        life: 1
      });
    }
    if (!sparkRaf) tickSparks();
  }

  function tickSparks() {
    if (!canvasCtx || !canvasEl) return;
    canvasCtx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    sparks = sparks.filter((s) => s.life > 0.02);
    for (const s of sparks) {
      s.x += s.vx;
      s.y += s.vy;
      s.vy += 0.14;
      s.life -= 0.025;
      canvasCtx.globalAlpha = Math.max(0, s.life);
      canvasCtx.fillStyle = s.c;
      canvasCtx.beginPath();
      canvasCtx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      canvasCtx.fill();
    }
    canvasCtx.globalAlpha = 1;
    if (sparks.length > 0) {
      sparkRaf = requestAnimationFrame(tickSparks);
    } else {
      sparkRaf = null;
    }
  }

  /* ---------- Interacciones delegadas (funcionan con listas dinámicas) ---------- */
  function bindInteractions() {
    // 1. Selector de Motion dentro de #theme-modal o popovers
    document.addEventListener('click', (e) => {
      const opt = e.target.closest('.motion-option[data-motion]');
      if (opt) {
        const chosen = opt.dataset.motion;
        applyMotionMode(chosen, { persist: true, animate: true });
        const pop = opt.closest('.zfm-motion-popover');
        if (pop) pop.hidden = true;
        return;
      }

      // Reset de tema -> volver también a Clásico
      if (e.target.closest('#theme-reset')) {
        applyMotionMode('classic', { persist: true, animate: false });
        return;
      }

      // Cerrar popovers abiertos si hacen clic afuera
      const openPopovers = document.querySelectorAll('.zfm-motion-popover:not([hidden])');
      if (openPopovers.length && !e.target.closest('.zfm-motion-picker-wrap')) {
        openPopovers.forEach((p) => { p.hidden = true; });
      }
    });

    // 2. Spotlight en filas de lista (.items .item) y 3D Tilt en podio (.pitem)
    document.addEventListener('mousemove', (e) => {
      const mode = document.body ? document.body.getAttribute('data-motion') : null;
      if (!mode || mode === 'classic' || prefersReducedMotion()) return;

      const row = e.target.closest('.items .item');
      if (row) {
        const r = row.getBoundingClientRect();
        row.style.setProperty('--zfm-sx', (e.clientX - r.left) + 'px');
        row.style.setProperty('--zfm-sy', (e.clientY - r.top) + 'px');
      }

      const podiumCard = e.target.closest('.pitem');
      if (podiumCard) {
        const r = podiumCard.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width;
        const y = (e.clientY - r.top) / r.height;
        const rotY = (x - 0.5) * 20;
        const rotX = (0.5 - y) * 20;
        podiumCard.style.transform = `rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg) scale(1.03)`;
        podiumCard.style.setProperty('--zfm-mx', (x * 100).toFixed(1) + '%');
        podiumCard.style.setProperty('--zfm-my', (y * 100).toFixed(1) + '%');
      }

      const submitBtn = e.target.closest('#formulario button[type="submit"]');
      if (submitBtn) {
        const r = submitBtn.getBoundingClientRect();
        const dx = (e.clientX - (r.left + r.width / 2)) * 0.22;
        const dy = (e.clientY - (r.top + r.height / 2)) * 0.28;
        submitBtn.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(1.03)`;
      }
    }, { passive: true });

    // Restablecer transform al salir de .pitem o botón enviar
    document.addEventListener('mouseout', (e) => {
      const podiumCard = e.target.closest('.pitem');
      if (podiumCard && !podiumCard.contains(e.relatedTarget)) {
        podiumCard.style.transform = '';
      }
      const submitBtn = e.target.closest('#formulario button[type="submit"]');
      if (submitBtn && !submitBtn.contains(e.relatedTarget)) {
        submitBtn.style.transform = '';
      }
    }, { passive: true });

    // Chispas al enviar formulario en index.html
    const form = document.getElementById('formulario');
    if (form) {
      form.addEventListener('submit', () => {
        const btn = form.querySelector('button[type="submit"]');
        if (btn) {
          const r = btn.getBoundingClientRect();
          burstParticles(r.left + r.width / 2, r.top + r.height / 2, 28);
        }
      });
    }

    // 3. Cortinilla cinematográfica al navegar entre páginas internas (index / lista / tops / regalos)
    document.addEventListener('click', (e) => {
      const mode = document.body ? document.body.getAttribute('data-motion') : null;
      if (!mode || mode === 'classic' || prefersReducedMotion()) return;
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

      const link = e.target.closest('a[href]');
      if (!link) return;
      if (link.target && link.target !== '_self') return;
      if (link.hasAttribute('download')) return;

      const rawHref = link.getAttribute('href') || '';
      if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:') || rawHref.startsWith('mailto:')) return;

      let dest;
      try {
        dest = new URL(link.href, window.location.href);
      } catch (_) {
        return;
      }
      if (dest.origin !== window.location.origin) return;
      if (dest.pathname === window.location.pathname && dest.search === window.location.search) return;
      if (!/\.(html?)$/i.test(dest.pathname) && dest.pathname !== '/') return;

      e.preventDefault();
      try { sessionStorage.setItem(NAV_FLAG, '1'); } catch (_) {}
      triggerCurtain('exit', mode);
      setTimeout(() => {
        window.location.href = dest.href;
      }, 310);
    });

    // 4. Sincronización entre pestañas abiertas
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY) {
        applyMotionMode(e.newValue || 'classic', { persist: false, animate: false });
      }
    });

    // 5. Protección BFCache: al volver con botón "Atrás", limpiar cualquier cortinilla pendiente
    window.addEventListener('pageshow', (e) => {
      if (curtainEl) {
        curtainEl.classList.remove('zfm-curtain-exit', 'zfm-curtain-active', 'zfm-curtain-reveal');
      }
      const currentMode = getStoredMode();
      applyMotionMode(currentMode, { persist: false, animate: false });
      if (e.persisted && currentMode !== 'classic') {
        triggerCurtain('reveal', currentMode);
      }
    });
  }

  /* ---------- Botón compacto "✨ Estilo" en tops.html / regalos.html ---------- */
  function mountStandalonePickerIfNeeded() {
    const slot = document.getElementById('zfm-motion-picker-slot');
    if (!slot || slot.dataset.mounted === '1') return;
    slot.dataset.mounted = '1';

    slot.innerHTML = `
      <div class="zfm-motion-picker-wrap">
        <button type="button" class="zfm-motion-picker-btn" aria-haspopup="true" aria-expanded="false" title="Elegir tema Motion Graphics">
          <span>✨</span>
          <span class="zfm-motion-picker-label">Estilo</span>
        </button>
        <div class="zfm-motion-popover" hidden>
          <div class="zfm-motion-popover-title">✨ Tema Motion Graphics</div>
          <div class="motion-theme-grid">
            <button type="button" class="motion-option" data-motion="classic">
              <div class="motion-preview classic"></div>
              <span>Clásico</span>
              <small>Diseño original</small>
            </button>
            <button type="button" class="motion-option" data-motion="glass">
              <div class="motion-preview glass"></div>
              <span>Glass Pro</span>
              <small>Auroras y brillo</small>
            </button>
            <button type="button" class="motion-option" data-motion="broadcast">
              <div class="motion-preview broadcast"></div>
              <span>Broadcast</span>
              <small>Estilo Radio/TV</small>
            </button>
            <button type="button" class="motion-option" data-motion="holo">
              <div class="motion-preview holo"></div>
              <span>Neo-Holo</span>
              <small>Neón 3D Holo</small>
            </button>
          </div>
        </div>
      </div>
    `;

    const trigger = slot.querySelector('.zfm-motion-picker-btn');
    const pop = slot.querySelector('.zfm-motion-popover');
    if (trigger && pop) {
      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        pop.hidden = !pop.hidden;
        trigger.setAttribute('aria-expanded', pop.hidden ? 'false' : 'true');
      });
    }
  }

  function init() {
    const initialMode = getStoredMode();
    mountStandalonePickerIfNeeded();
    applyMotionMode(initialMode, { persist: false, animate: false });
    bindInteractions();

    // Si venimos de otra página con Motion activo, hacer salida suave de la cortinilla + cascada
    let cameFromNav = false;
    try {
      cameFromNav = sessionStorage.getItem(NAV_FLAG) === '1';
      sessionStorage.removeItem(NAV_FLAG);
    } catch (_) {}

    if (initialMode !== 'classic') {
      if (cameFromNav) {
        triggerCurtain('reveal', initialMode);
      }
      playEntranceCascade(initialMode);
    }
  }

  window.ZeroFMMotion = {
    getMode: getStoredMode,
    setMode: (m) => applyMotionMode(m, { persist: true, animate: true })
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
