var firebaseConfig = (typeof window !== 'undefined' && (window.ZERO_FM_FIREBASE || window.firebaseConfig)) || {
      apiKey: "AIzaSyA6c3EaIvuPEfM6sTV0YHqCBHuz35ZmNIU",
      authDomain: "zero-strom-web.firebaseapp.com",
      projectId: "zero-strom-web",
      storageBucket: "zero-strom-web.firebasestorage.app",
      messagingSenderId: "758369466349",
      appId: "1:758369466349:web:f2ced362a5a049c70b59e4"
    };

    var localConfig = (typeof window !== 'undefined' && (window.ZERO_FM_FIREBASE || window.firebaseConfig)) || firebaseConfig;
    if (typeof firebase !== 'undefined' && firebase.apps && firebase.apps.length > 0) {
        // Already initialized
    } else if (typeof firebase !== 'undefined') {
        firebase.initializeApp(localConfig);
    }
    const db = firebase.firestore();
    try { db.settings({ experimentalAutoDetectLongPolling: true, merge: true }); } catch (_) {}

    // Firestore Unsubscribe references
    let unsubSolicitudes = null;
    let unsubPlayedSongs = null;
    let unsubRewardRequests = null;
    let unsubNotifications = null;
    let unsubAlertsConfig = null;
    let unsubSystemStatus = null;
    let unsubRouletteLive = null;

    // Timeout references
    let bounceTimeout1 = null;
    let bounceTimeout2 = null;
    let autoFollowTimeout = null;
    let spinAgainRestoreTimerNested = null;
    let shakeTimeout = null;

    const searchStr = String((window.location && window.location.search) || '');
    const hashStr = String((window.location && window.location.hash) || '');
    const isOverlayMode = !!(
      window.obsstudio ||
      searchStr.includes('mode=overlay') ||
      searchStr.includes('obs=true') ||
      searchStr.includes('overlay=true') ||
      hashStr.includes('overlay')
    );
    if (isOverlayMode && typeof document !== 'undefined' && document.body) {
      document.body.classList.add('is-overlay', 'is-vertical-obs');
    }

    const safeStorage = {
      getItem: (key) => {
        try { return window.localStorage.getItem(key); } catch(e) { return null; }
      },
      setItem: (key, val) => {
        try { window.localStorage.setItem(key, val); } catch(e) {}
      }
    };


    const ROULETTE_SPIN_AGAIN_LABEL = '🎡 Vuelve a tirar';
    let allRequests = [];
    let playedSongIds = new Set();
    let manualParticipants = [];
    let firebaseParticipants = [];
    let rouletteRewardRequests = [];
    let rawApprovedRewardDocs = [];
    let currentRouletteRoundId = '';
    let rouletteRoundInitialized = false;
    let rouletteParticipants = [];
    let excludedParticipants = new Set(); // Nombres normalizados para excluir temporalmente
    let extraDuplicateCounts = new Map();
    let currentRotation = 0;
    let isSpinning = false;
    function getLocalDayKey() {
      const d = new Date();
      try {
        const formatter = new Intl.DateTimeFormat('en-US', {
          timeZone: 'America/Mexico_City',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit'
        });
        const parts = formatter.formatToParts(d);
        const map = {};
        parts.forEach(p => map[p.type] = p.value);
        return `${map.year}-${map.month}-${map.day}`;
      } catch (e) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
      }
    }
    let currentDay = getLocalDayKey();
    let activeSourceTab = 'list';
    const wheelState = { x: 0, y: 0, size: 560, yPercent: 0, xPercent: 0 };
    let dragData = null;
    let resizeData = null;
    let liveSpinEntriesOverride = null;
    let lastHandledLiveSpinId = '';
    let lastHandledLiveWinnerToken = '';
    let lastHandledLiveCloseToken = '';
    let lastHandledOverlayToggleToken = '';
    let lastHandledSystemOverlayEnabled = null;
    const rouletteLiveClientId = (() => {
      const key = 'rouletteLiveClientId:v1';
      try {
        const existing = safeStorage.getItem(key);
        if (existing) return existing;
        const created = `roulette_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
        safeStorage.setItem(key, created);
        return created;
      } catch (_) {
        return `roulette_${Math.random().toString(36).slice(2, 10)}`;
      }
    })();

    const canvas = document.getElementById('roulette-canvas');
    const ctx = canvas.getContext('2d');
    const rouletteContainer = document.getElementById('roulette-container');
    const stage = document.getElementById('roulette-stage');
    const wrapper = document.getElementById('roulette-wrapper');
    const arrow = document.getElementById('roulette-arrow');
    const winnerOverlay = document.getElementById('winner-overlay');
    const winnerPhoto = document.getElementById('winner-photo');
    const winnerName = document.getElementById('winner-name');
    const participantsList = document.getElementById('participants-list');
    const participantsCount = document.getElementById('participants-count');
    const settingsPanel = document.getElementById('settings-panel');
    const advancedSettingsAnchor = document.getElementById('advanced-settings-anchor');
    const advancedSettingsTrigger = document.getElementById('advanced-settings-trigger');
    const advancedSettingsPopup = document.getElementById('advanced-settings-popup');
    const inpAddName = document.getElementById('inp-add-name');
    const btnAddName = document.getElementById('btn-add-name');
    const inpDuration = document.getElementById('inp-duration');
    const inpIntensity = document.getElementById('inp-intensity');
    const valDuration = document.getElementById('val-duration');
    const valIntensity = document.getElementById('val-intensity');
    const inpSpinAgain = document.getElementById('inp-spinAgain');
    const inpAllowDuplicates = document.getElementById('inp-allowDuplicates');
    const inpRemoveWinner = document.getElementById('inp-removeWinner');
    const overlayStatus = document.getElementById('overlay-status');
    const obsLinkInput = document.getElementById('obs-link-input');
    let overlayEnabled = true;

    // Sonidos opcionales.
    // Se cargan bajo demanda para no romper ni ensuciar la consola si aún no existen.
    const soundSources = {
      spin: 'assets/sounds/spin.mp3',
      win: 'assets/sounds/win.mp3',
      tick: 'assets/sounds/tick.mp3'
    };
    const soundCache = new Map();

    // Configuration
    const config = {
      colors: ['#00e5ff', '#00b0ff', '#0091ea', '#00b8d4', '#0097a7'],
      textColor: '#ffffff',
      fontSize: 20,
      spinDurationMs: 5000,
      spinIntensity: 6,
      spinAgainEnabled: true,
      allowDuplicates: false,
      removeWinnerEnabled: true
    };

    const THEMES = {
      minimal: {
        accentColor: '#e0e0e0',
        accentRgb: '224, 224, 224',
        arrowColor: '#ffffff',
        rimGradient: 'linear-gradient(145deg, #666, #222, #666)',
        textColor: '#ffffff',
        colors: ['#2c2c2c', '#3a3a3a', '#1a1a1a', '#4a4a4a', '#222', '#5a5a5a', '#303030', '#404040', '#282828', '#3c3c3c']
      },
      dark: {
        accentColor: '#6c63ff',
        accentRgb: '108, 99, 255',
        arrowColor: '#ffffff',
        rimGradient: 'linear-gradient(145deg, #2a2a38, #0d0d11, #2a2a38)',
        textColor: 'rgba(255,255,255,0.9)',
        colors: ['#3b30aa', '#2060c0', '#5020a0', '#007070', '#804000', '#600090', '#005080', '#800060', '#004070', '#4a0080']
      },
      neon: {
        accentColor: '#00ffc8',
        accentRgb: '0, 255, 200',
        arrowColor: '#ffffff',
        rimGradient: 'conic-gradient(from 0deg, #ff00ff, #00ffff, #ff00ff, #00ff88, #ff00ff)',
        textColor: '#ffffff',
        colors: ['#2200ff', '#00ff88', '#ff00ff', '#00ccff', '#ff0055', '#00ffee', '#aa00ff', '#00ff44', '#0066ff', '#ff0088']
      },
      candy: {
        accentColor: '#ff55bb',
        accentRgb: '255, 85, 187',
        arrowColor: '#ffffff',
        rimGradient: 'conic-gradient(from 0deg, #ff88cc, #ffcc44, #ff88cc, #44ccff, #ff88cc, #88ff88, #ff88cc)',
        textColor: '#ffffff',
        colors: ['#ff5599', '#ffaa33', '#44aaff', '#dd55ff', '#44dd88', '#ff7744', '#33aaee', '#ee3388', '#99dd22', '#6644ff']
      },
      retro: {
        accentColor: '#f5d06e',
        accentRgb: '245, 208, 110',
        arrowColor: '#ffffff',
        rimGradient: 'conic-gradient(from 0deg, #c8a84b, #f5d77a, #a87d2e, #f5d77a, #c8a84b, #7a5000, #c8a84b)',
        textColor: '#f5d06e',
        colors: ['#7a5500', '#9a4400', '#4a3a00', '#7a2030', '#005540', '#6a4200', '#004478', '#700060', '#3a4800', '#600050']
      },
      gold: {
        accentColor: '#f0d060',
        accentRgb: '240, 208, 96',
        arrowColor: '#ffffff',
        rimGradient: 'conic-gradient(from 0deg, #d4a820, #f5e070, #a07818, #f0d060, #d4a820, #7a5800, #d4a820, #f5e070, #a07818)',
        textColor: '#f0d060',
        colors: ['#7a5200', '#4a2800', '#9a6400', '#6a3200', '#8a5000', '#402000', '#a07000', '#704000', '#8a6200', '#5a3400']
      },
      'motion-glass': {
        motionMode: 'glass',
        fontFamily: '"Space Grotesk", "Montserrat", sans-serif',
        fontWeight: '700',
        uppercaseText: false,
        accentColor: '#ec4899',
        accentRgb: '236, 72, 153',
        secondaryColor: '#38bdf8',
        arrowColor: '#ffffff',
        rimGradient: 'conic-gradient(from 0deg, #ec4899, #6366f1, #38bdf8, #a855f7, #ec4899)',
        textColor: '#ffffff',
        colors: ['#1e1538', '#30164e', '#142648', '#421647', '#1c204a', '#2c1854', '#12314f', '#461844']
      },
      'motion-broadcast': {
        motionMode: 'broadcast',
        fontFamily: '"Barlow Condensed", "Montserrat", sans-serif',
        fontWeight: '800',
        uppercaseText: true,
        accentColor: '#facc15',
        accentRgb: '250, 204, 21',
        secondaryColor: '#f43f5e',
        arrowColor: '#facc15',
        rimGradient: 'conic-gradient(from 0deg, #facc15, #f43f5e, #18181b, #facc15, #f43f5e, #18181b)',
        textColor: '#ffffff',
        colors: ['#13131c', '#e11d48', '#1e1e2c', '#facc15', '#6d28d9', '#111827', '#f43f5e', '#27272a']
      },
      'motion-holo': {
        motionMode: 'holo',
        fontFamily: '"Chakra Petch", "Montserrat", sans-serif',
        fontWeight: '700',
        uppercaseText: false,
        accentColor: '#22d3ee',
        accentRgb: '34, 211, 238',
        secondaryColor: '#a855f7',
        arrowColor: '#22d3ee',
        rimGradient: 'conic-gradient(from 0deg, #06b6d4, #a855f7, #ec4899, #22d3ee, #06b6d4)',
        textColor: '#ffffff',
        colors: ['#0a253b', '#27124a', '#07364a', '#3d1056', '#0e244d', '#311346', '#073d45', '#251559']
      }
    };

    let currentThemeKey = 'minimal';
    let lastLiveTickerName = '';
    let lastMotionTickPulse = 0;
    let ticketFeedbackTimer = null;
    let ticketFeedbackHideTimer = null;
    let lastTicketFeedbackKey = '';
    let lastTicketFeedbackAt = 0;

    function showRouletteTicketFeedback(status, text) {
      const box = document.getElementById('roulette-ticket-feedback');
      const iconEl = document.getElementById('roulette-ticket-feedback-icon');
      const textEl = document.getElementById('roulette-ticket-feedback-text');
      if (!box || !textEl) return;

      const cleanText = String(text || '').trim();
      if (!cleanText) return;
      const dedupeKey = `${status}:${cleanText.toLowerCase()}`;
      const now = Date.now();
      if (dedupeKey === lastTicketFeedbackKey && (now - lastTicketFeedbackAt) < 2500) return;
      lastTicketFeedbackKey = dedupeKey;
      lastTicketFeedbackAt = now;

      if (ticketFeedbackTimer) clearTimeout(ticketFeedbackTimer);
      if (ticketFeedbackHideTimer) clearTimeout(ticketFeedbackHideTimer);

      box.hidden = false;
      box.classList.remove('ok', 'denied', 'show');
      if (iconEl) iconEl.textContent = status === 'ok' ? '✓' : '✕';
      textEl.textContent = cleanText;
      box.classList.add(status === 'ok' ? 'ok' : 'denied');
      void box.offsetWidth;
      box.classList.add('show');

      const durationMs = status === 'ok' ? 3800 : 3000;
      ticketFeedbackTimer = setTimeout(() => {
        box.classList.remove('show');
        ticketFeedbackHideTimer = setTimeout(() => {
          box.hidden = true;
        }, 280);
      }, durationMs);
    }

    function isMotionRouletteTheme(key = currentThemeKey) {
      return !!(THEMES[key] && THEMES[key].motionMode);
    }

    function segmentGraphemesSafe(str) {
      const s = String(str == null ? '' : str);
      if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
        return Array.from(new Intl.Segmenter('es', { granularity: 'grapheme' }).segment(s), (seg) => seg.segment);
      }
      return Array.from(s);
    }

    function isLightHexColor(hex) {
      const clean = String(hex || '').replace('#', '');
      if (clean.length !== 6) return false;
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      return (0.299 * r + 0.587 * g + 0.114 * b) > 165;
    }

    // Ajuste inteligente por ancho real en píxeles para que se vea casi todo el nombre sin recortar en 12 letras
    function fitSliceLabel(ctxRef, rawText, maxWidth, baseSize, minSize, weight, family) {
      let size = baseSize;
      ctxRef.font = `${weight} ${size}px ${family}`;
      while (size > minSize && ctxRef.measureText(rawText).width > maxWidth) {
        size -= 1;
        ctxRef.font = `${weight} ${size}px ${family}`;
      }
      if (ctxRef.measureText(rawText).width <= maxWidth) return rawText;
      const graphemes = segmentGraphemesSafe(rawText);
      while (graphemes.length > 4 && ctxRef.measureText(graphemes.join('') + '…').width > maxWidth) {
        graphemes.pop();
      }
      return graphemes.join('') + '…';
    }

    // Redibujar la ruleta en cuanto terminen de cargar las Google Fonts minimalistas
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        if (typeof drawWheel === 'function') drawWheel();
      }).catch(() => {});
    }

    function applyTheme(themeKey, options = {}) {
      const t = THEMES[themeKey] ? themeKey : 'minimal';
      const T = THEMES[t];
      currentThemeKey = t;
      document.documentElement.style.setProperty('--roulette-accent-color', T.accentColor);
      document.documentElement.style.setProperty('--roulette-accent-rgb', T.accentRgb);
      document.documentElement.style.setProperty('--roulette-secondary-color', T.secondaryColor || T.accentColor);
      document.documentElement.style.setProperty('--roulette-arrow-color', T.arrowColor);
      document.documentElement.style.setProperty('--roulette-rim-gradient', T.rimGradient);

      if (T.motionMode) {
        document.body.setAttribute('data-roulette-motion', T.motionMode);
      } else {
        document.body.removeAttribute('data-roulette-motion');
      }

      config.colors = [...T.colors];
      config.textColor = T.textColor;
      safeStorage.setItem('rouletteTheme', t);
      
      // Actualizar select de tema
      const sel = document.getElementById('inp-theme');
      if (sel) sel.value = t;

      if (options.broadcast !== false) {
        publishRouletteLiveState({
          themeKey: t
        });
      }
      
      drawWheel();
    }

    function applyThemeFromUI() {
      const sel = document.getElementById('inp-theme');
      applyTheme(sel ? sel.value : 'neon');
    }

    function normalizeParticipantName(name) {
      let n = String(name || '').trim().replace(/^@/, '').toLowerCase();
      n = n.replace(/\s*\(\d+g\)$/, '');
      return n;
    }

    function toHour(ts) {
      if (!ts) return '';
      if (typeof ts === 'string' && /^\d{2}:\d{2}$/.test(ts)) return ts;
      try {
        const d = (ts && typeof ts.toDate === 'function') ? ts.toDate() : new Date(ts);
        if (isNaN(d.getTime())) return '';
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        return `${hh}:${mm}`;
      } catch (e) {
        return '';
      }
    }

    function buildRouletteSongId(req) {
      const explicit = String(req && (req.id || req.songId || req.requestId) || '').trim();
      if (explicit) return explicit.replace(/[^a-zA-Z0-9-]/g, '');

      const usuario = String(req && (req.usuario || req.displayName || req.user) || '').trim();
      const cancion = String(req && req.cancion || '').trim();
      const artista = String(req && req.artista || '').trim();
      
      const ts = req && (req.ts || req.timestamp || req.time || req.createdAt || '');
      const hora = String(req && req.hora || toHour(ts) || '').trim();

      return `${usuario}-${cancion}-${artista}-${hora}`.replace(/[^a-zA-Z0-9-]/g, '');
    }

    function generateRouletteRoundId() {
      return `round_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    }

    function isRewardDocInActiveRound(data) {
      if (!data) return false;
      if (!isRouletteSpinReward(data)) return false;
      const day = String(data.day || '').trim();
      if (day && day !== currentDay) return false;
      if (getRewardRequestRemainingSpins(data) <= 0) return false;
      const docRoundId = String(data.rouletteRoundId || '').trim();
      if (currentRouletteRoundId && docRoundId && docRoundId !== currentRouletteRoundId) {
        return false;
      }
      return true;
    }

    function syncActiveRoundRewardRequests() {
      rouletteRewardRequests = rawApprovedRewardDocs.filter(isRewardDocInActiveRound);
      recomputeParticipants();
    }

    function isRouletteSpinReward(request) {
      const rewardId = String(request && request.rewardId || '').trim();
      return rewardId === 'roulette_spin_1' || rewardId === 'roulette_spin_3';
    }

    function getRewardRequestRemainingSpins(request) {
      if (!request) return 0;
      if (request.rouletteSpinsRemaining !== undefined && request.rouletteSpinsRemaining !== null && request.rouletteSpinsRemaining !== '') {
        const rawRemaining = Number(request.rouletteSpinsRemaining);
        return Number.isFinite(rawRemaining) ? Math.max(0, Math.floor(rawRemaining)) : 0;
      }
      const rawTotal = Number(request.rouletteSpinsTotal);
      return Number.isFinite(rawTotal) && rawTotal > 0 ? Math.floor(rawTotal) : 0;
    }

    function getExtraDuplicateCount(name) {
      return Number(extraDuplicateCounts.get(normalizeParticipantName(name)) || 0);
    }

    function setExtraDuplicateCount(name, count) {
      const normalized = normalizeParticipantName(name);
      if (!normalized) return;
      if (count > 0) extraDuplicateCounts.set(normalized, count);
      else extraDuplicateCounts.delete(normalized);
    }

    function addDuplicateForName(name, extra = 1) {
      const normalized = normalizeParticipantName(name);
      if (!normalized) return;
      const current = getExtraDuplicateCount(name);
      setExtraDuplicateCount(name, current + Math.max(1, extra));
      recomputeParticipants();
      saveWheelState();
    }

    function reduceDuplicateForName(name) {
      const normalized = normalizeParticipantName(name);
      if (!normalized) return;
      const current = getExtraDuplicateCount(name);
      if (current > 0) {
        setExtraDuplicateCount(name, current - 1);
        recomputeParticipants();
        saveWheelState();
      }
    }

    function getObsOverlayUrl() {
      const u = new URL('roulette_overlay.html', window.location.href);
      u.searchParams.set('mode', 'overlay');
      return u.toString().split('#')[0];
    }

    function getRouletteLiveRef() {
      return db.collection('sessionData').doc('rouletteLive');
    }

    function toFirestoreValue(value) {
      if (value === null || typeof value === 'undefined') return { nullValue: null };
      if (typeof value === 'string') return { stringValue: value };
      if (typeof value === 'boolean') return { booleanValue: value };
      if (typeof value === 'number') {
        return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
      }
      if (Array.isArray(value)) {
        return { arrayValue: { values: value.map(toFirestoreValue) } };
      }
      if (typeof value === 'object') {
        const fields = {};
        Object.entries(value).forEach(([k, v]) => {
          fields[k] = toFirestoreValue(v);
        });
        return { mapValue: { fields } };
      }
      return { stringValue: String(value) };
    }

    async function commitFirestoreWritesViaRest(writes) {
      const url = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents:commit`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ writes })
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`REST_COMMIT_FAILED:${res.status}:${text}`);
      }
      return res.json().catch(() => ({}));
    }

    async function setDocumentViaRest(collectionName, docId, data, serverTimestampFields = []) {
      const name = `projects/${firebaseConfig.projectId}/databases/(default)/documents/${collectionName}/${docId}`;
      const fields = { ...data };
      serverTimestampFields.forEach((field) => delete fields[field]);
      await commitFirestoreWritesViaRest([
        {
          update: {
            name,
            fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, toFirestoreValue(v)]))
          },
          updateTransforms: serverTimestampFields.map((field) => ({
            fieldPath: field,
            setToServerValue: 'REQUEST_TIME'
          }))
        }
      ]);
    }

    // Removido: pollRouletteLiveOnce y pollSystemStatusOnce (ahora usan onSnapshot)

    function getReqTimeMs(it) {
      try {
        if (!it) return 0;
        if (it.ts && typeof it.ts.toMillis === 'function') return it.ts.toMillis();
        if (it.ts && typeof it.ts.toDate === 'function') return it.ts.toDate().getTime();
        if (it.ts instanceof Date) return it.ts.getTime();
        if (it.ts) {
          const t = new Date(it.ts).getTime();
          if (!Number.isNaN(t)) return t;
        }
        if (it.time) {
          if (typeof it.time === 'number') return it.time;
          const t = new Date(it.time).getTime();
          if (!Number.isNaN(t)) return t;
        }
      } catch (_) {}
      return 0;
    }

    const userPhotoCache = new Map(); // cleanName -> photoUrl

    function getWinnerPhotoUrl(name) {
      const accentHex = getComputedStyle(document.documentElement).getPropertyValue('--roulette-accent-color').trim().replace('#', '') || '00e5ff';
      const cleanName = normalizeParticipantName(name);
      if (!cleanName) return 'https://ui-avatars.com/api/?name=W&background=' + accentHex + '&color=000&size=150&bold=true';

      // 1. Revisar caché en memoria
      if (userPhotoCache.has(cleanName)) {
        return userPhotoCache.get(cleanName);
      }

      // 2. Buscar en solicitudes de canjes (rouletteRewardRequests)
      if (Array.isArray(rouletteRewardRequests)) {
        const rewMatch = rouletteRewardRequests.find(req => {
          const n = normalizeParticipantName(req.userId || req.displayName || req.user || '');
          return n === cleanName;
        });
        if (rewMatch) {
          const p = String(rewMatch.profilePhoto || rewMatch.profilePic || rewMatch.photoUrl || rewMatch.avatar || rewMatch.userPhoto || rewMatch.profilePictureUrl || rewMatch.avatarUrl || '').trim();
          if (p) {
            userPhotoCache.set(cleanName, p);
            return p;
          }
        }
      }

      // 3. Buscar en solicitudes de canciones (allRequests)
      if (Array.isArray(allRequests)) {
        const matching = allRequests
          .filter(req => {
            const reqName = normalizeParticipantName(req.displayName || req.usuario || req.user || '');
            return reqName === cleanName;
          })
          .sort((a, b) => getReqTimeMs(b) - getReqTimeMs(a));

        const winnerReq = matching.find(req => String(req.profilePhoto || req.profilePic || req.photoUrl || req.avatar || req.userPhoto || req.profilePictureUrl || req.avatarUrl || req.foto || '').trim());
        const photo = winnerReq ? String(winnerReq.profilePhoto || winnerReq.profilePic || winnerReq.photoUrl || winnerReq.avatar || winnerReq.userPhoto || winnerReq.profilePictureUrl || winnerReq.avatarUrl || winnerReq.foto || '').trim() : '';
        if (photo) {
          userPhotoCache.set(cleanName, photo);
          return photo;
        }
      }

      // Fallback temporal si aún no se resuelve de la base de datos
      return 'https://ui-avatars.com/api/?name=' + encodeURIComponent(cleanName) + '&background=' + accentHex + '&color=000&size=150&bold=true';
    }

    async function fetchWinnerPhotoFromFirestore(cleanName) {
      if (!db || !cleanName) return null;
      if (userPhotoCache.has(cleanName)) return userPhotoCache.get(cleanName);

      try {
        // 1. Intentar en userStats (documento directo con nombre normalizado)
        const uDoc = await db.collection('userStats').doc(cleanName).get();
        if (uDoc.exists) {
          const d = uDoc.data() || {};
          const p = d.profilePic || d.profilePictureUrl || d.avatar || (d.gamification && d.gamification.profilePic);
          if (p) {
            userPhotoCache.set(cleanName, p);
            return p;
          }
        }

        // 2. Intentar en liveUsers (usuarios detectados en el live de TikTok)
        const liveDoc = await db.collection('liveUsers').doc(cleanName).get();
        if (liveDoc.exists) {
          const d = liveDoc.data() || {};
          const p = d.profilePic || d.profilePictureUrl || d.avatar;
          if (p) {
            userPhotoCache.set(cleanName, p);
            return p;
          }
        }

        // 3. Búsqueda por aliases en userStats
        const qAlias = await db.collection('userStats').where('aliases', 'array-contains', cleanName).limit(1).get();
        if (!qAlias.empty) {
          const d = qAlias.docs[0].data() || {};
          const p = d.profilePic || d.profilePictureUrl || (d.gamification && d.gamification.profilePic);
          if (p) {
            userPhotoCache.set(cleanName, p);
            return p;
          }
        }

        // 4. Búsqueda por tiktokId en userStats
        const qTiktok = await db.collection('userStats').where('tiktokId', '==', cleanName).limit(1).get();
        if (!qTiktok.empty) {
          const d = qTiktok.docs[0].data() || {};
          const p = d.profilePic || d.profilePictureUrl || (d.gamification && d.gamification.profilePic);
          if (p) {
            userPhotoCache.set(cleanName, p);
            return p;
          }
        }
      } catch (err) {
        console.warn('Error consultando foto de Firestore para ruleta:', err);
      }
      return null;
    }

    function preloadParticipantPhotos() {
      if (!db || !Array.isArray(rouletteParticipants) || rouletteParticipants.length === 0) return;
      const uniqueNames = Array.from(new Set(rouletteParticipants.map(normalizeParticipantName).filter(Boolean)));

      uniqueNames.forEach(cleanName => {
        if (userPhotoCache.has(cleanName)) return;

        // Comprobar si ya existe en solicitudes locales
        const fromLocal = getWinnerPhotoUrl(cleanName);
        if (fromLocal && !fromLocal.includes('ui-avatars.com')) {
          userPhotoCache.set(cleanName, fromLocal);
          return;
        }

        // Pre-cargar de Firestore en segundo plano para que esté lista antes del tiro
        fetchWinnerPhotoFromFirestore(cleanName).catch(() => {});
      });
    }

    async function publishRouletteLiveState(payload) {
      if (!db || isOverlayMode) return;
      try {
        await getRouletteLiveRef().set({
          ...payload,
          overlayEnabled,
          updatedBy: rouletteLiveClientId,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      } catch (err) {
        console.error('Error publicando estado live de ruleta:', err);
        try {
          await setDocumentViaRest('sessionData', 'rouletteLive', {
            ...payload,
            overlayEnabled,
            updatedBy: rouletteLiveClientId,
            updatedAt: true
          }, ['updatedAt']);
        } catch (restErr) {
          console.error('Error publicando estado live de ruleta por REST:', restErr);
        }
      }
    }

    function buildSpinPayload() {
      const entries = getWheelEntries();
      if (!entries.length) return null;
      const intensity = config.spinIntensity;
      const minSpins = 2 + intensity;
      const maxSpins = minSpins + 5;
      const durationMs = config.spinDurationMs;
      const spinAngle = (minSpins + Math.random() * (maxSpins - minSpins)) * 2 * Math.PI;
      const startRotation = currentRotation;
      const targetRotation = startRotation + spinAngle;
      return {
        spinId: `spin_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        entries,
        startRotation,
        targetRotation,
        durationMs
      };
    }

    async function copyObsLink() {
      const value = getObsOverlayUrl();
      try {
        await navigator.clipboard.writeText(value);
      } catch (_) {
        if (obsLinkInput) {
          obsLinkInput.focus();
          obsLinkInput.select();
          document.execCommand('copy');
        }
      }
    }

    let audioCtx = null;
    function getAudioContext() {
      try {
        if (!audioCtx) {
          const AudioContext = window.AudioContext || window.webkitAudioContext;
          if (AudioContext) audioCtx = new AudioContext();
        }
        if (audioCtx && audioCtx.state === 'suspended') {
          audioCtx.resume().catch(() => {});
        }
      } catch (e) {}
      return audioCtx;
    }

    function playSyntheticSound(name) {
      try {
        const ctx = getAudioContext();
        if (!ctx) return;
        const now = ctx.currentTime;

        if (name === 'tick') {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(800, now);
          osc.frequency.exponentialRampToValueAtTime(120, now + 0.02);
          gain.gain.setValueAtTime(0.25, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.02);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now);
          osc.stop(now + 0.02);
        } else if (name === 'win') {
          const notes = [523.25, 659.25, 783.99, 1046.50];
          notes.forEach((freq, idx) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'triangle';
            const noteStart = now + idx * 0.09;
            osc.frequency.setValueAtTime(freq, noteStart);
            gain.gain.setValueAtTime(0, noteStart);
            gain.gain.linearRampToValueAtTime(0.2, noteStart + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, noteStart + 0.5);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(noteStart);
            osc.stop(noteStart + 0.55);
          });
        } else if (name === 'spin') {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(180, now);
          osc.frequency.exponentialRampToValueAtTime(360, now + 0.25);
          gain.gain.setValueAtTime(0.12, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now);
          osc.stop(now + 0.3);
        }
      } catch (e) {}
    }

    function playSound(name) {
      playSyntheticSound(name);

      const src = soundSources[name];
      if (!src) return;

      let sound = soundCache.get(name);
      if (!sound) {
        sound = new Audio();
        sound.preload = 'none';
        sound.volume = 0.5;
        sound.src = src;
        sound.addEventListener('error', () => {
          sound.dataset.missing = '1';
        }, { once: true });
        soundCache.set(name, sound);
      }

      if (sound.dataset.missing === '1') return;

      try {
        sound.currentTime = 0;
        const p = sound.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (e) {}
    }

    function togglePanel() {
      settingsPanel.classList.toggle('open');
      document.body.classList.toggle('panel-open');
      if (!settingsPanel.classList.contains('open')) {
        closeAdvancedSettings();
      }
      setTimeout(() => {
        applyWheelState();
        saveWheelState();
      }, 20);
    }

    function isAdvancedSettingsOpen() {
      return !!advancedSettingsAnchor?.classList.contains('open');
    }

    function openAdvancedSettings() {
      if (!advancedSettingsAnchor || !advancedSettingsTrigger) return;
      advancedSettingsAnchor.classList.add('open');
      advancedSettingsTrigger.setAttribute('aria-expanded', 'true');
    }

    function closeAdvancedSettings() {
      if (!advancedSettingsAnchor || !advancedSettingsTrigger) return;
      advancedSettingsAnchor.classList.remove('open');
      advancedSettingsTrigger.setAttribute('aria-expanded', 'false');
    }

    function toggleAdvancedSettings(event) {
      if (event) event.stopPropagation();
      if (isAdvancedSettingsOpen()) {
        closeAdvancedSettings();
      } else {
        openAdvancedSettings();
      }
    }
    window.toggleAdvancedSettings = toggleAdvancedSettings;

    function openConfigModal() {
      document.getElementById('config-modal').classList.add('open');
    }

    function closeConfigModal() {
      document.getElementById('config-modal').classList.remove('open');
    }

    function applyThemeFromUI() {
      const sel = document.getElementById('inp-theme');
      applyTheme(sel ? sel.value : 'minimal');
    }

    function getWheelStateStorageKey() {
      return 'rouletteWheelState:v2';
    }

    function getMaxWheelSize() {
      if (isOverlayMode || window.innerWidth >= 900) {
        return 850;
      }
      const panelSpace = (document.body.classList.contains('panel-open') && window.innerWidth > 980) ? 360 : 0;
      const maxByWidth = Math.max(300, Math.min(850, window.innerWidth - panelSpace - 30));
      const maxByHeight = Math.max(300, Math.min(850, window.innerHeight - 60));
      return Math.max(300, Math.min(maxByWidth, maxByHeight));
    }

    function getMinWheelSize() {
      return 300;
    }

    function getStageDimensions() {
      const gap = 18;
      const isSpinBtnVisible = !isOverlayMode && !document.body.classList.contains('overlay-disabled');
      const spinHeight = isSpinBtnVisible ? 58 : 0;
      const stageWidth = wheelState.size || 560;
      const stageHeight = (wheelState.size || 560) + (isSpinBtnVisible ? (gap + spinHeight) : 0);
      return { stageWidth, stageHeight };
    }

    function getMaxTravel() {
      const { stageWidth, stageHeight } = getStageDimensions();
      const containerW = (isOverlayMode ? window.innerWidth : (rouletteContainer && rouletteContainer.clientWidth)) || window.innerWidth;
      const containerH = (isOverlayMode ? window.innerHeight : (rouletteContainer && rouletteContainer.clientHeight)) || window.innerHeight;
      
      const padX = isOverlayMode ? 20 : 12;
      const padY = isOverlayMode ? 32 : 12;
      
      const maxTravelX = Math.max(0, (containerW - stageWidth) / 2 - padX);
      const maxTravelY = Math.max(0, (containerH - stageHeight) / 2 - padY);
      
      return { maxTravelX, maxTravelY, containerW, containerH };
    }

    function updateWheelPixelsFromPercent() {
      const { maxTravelX, maxTravelY } = getMaxTravel();
      const yp = Number.isFinite(wheelState.yPercent) ? wheelState.yPercent : 0;
      const xp = Number.isFinite(wheelState.xPercent) ? wheelState.xPercent : 0;
      
      wheelState.y = Math.round((yp / 100) * maxTravelY);
      wheelState.x = Math.round((xp / 100) * maxTravelX);
    }

    function updateWheelPercentFromPixels() {
      const { maxTravelX, maxTravelY } = getMaxTravel();
      if (maxTravelY > 0) {
        wheelState.yPercent = Math.max(-100, Math.min(100, Math.round((wheelState.y / maxTravelY) * 100)));
      } else {
        wheelState.yPercent = 0;
      }
      if (maxTravelX > 0) {
        wheelState.xPercent = Math.max(-100, Math.min(100, Math.round((wheelState.x / maxTravelX) * 100)));
      } else {
        wheelState.xPercent = 0;
      }
    }

    function clampWheelState() {
      const { maxTravelX, maxTravelY } = getMaxTravel();
      wheelState.size = Math.max(getMinWheelSize(), Math.min(850, wheelState.size || 560));
      wheelState.x = Math.max(-maxTravelX, Math.min(maxTravelX, wheelState.x || 0));
      wheelState.y = Math.max(-maxTravelY, Math.min(maxTravelY, wheelState.y || 0));
    }

    function applyWheelState(options = {}) {
      wheelState.size = Math.max(getMinWheelSize(), Math.min(850, wheelState.size || 560));
      if (options.usePercent !== false) {
        updateWheelPixelsFromPercent();
      }
      clampWheelState();
      wrapper.style.width = `${wheelState.size}px`;
      wrapper.style.height = `${wheelState.size}px`;
      stage.style.transform = `translate(${wheelState.x}px, ${wheelState.y}px)`;
    }

    function applyWheelStateFromData(incoming) {
      if (!incoming || typeof incoming !== 'object') return;
      if (Number.isFinite(incoming.size)) wheelState.size = incoming.size;
      if (Number.isFinite(incoming.yPercent)) {
        wheelState.yPercent = incoming.yPercent;
      } else if (Number.isFinite(incoming.y)) {
        wheelState.y = incoming.y;
        updateWheelPercentFromPixels();
      }
      if (Number.isFinite(incoming.xPercent)) {
        wheelState.xPercent = incoming.xPercent;
      } else if (Number.isFinite(incoming.x)) {
        wheelState.x = incoming.x;
        updateWheelPercentFromPixels();
      }
      applyWheelState();
    }

    function notifyWheelStateToDashboard() {
      if (window.parent && window.parent !== window) {
        try {
          window.parent.postMessage({
            action: 'wheelPositionChanged',
            yPercent: wheelState.yPercent,
            xPercent: wheelState.xPercent,
            size: wheelState.size
          }, '*');
        } catch (_) {}
      }
    }

    function saveWheelState() {
      try {
        safeStorage.setItem(getWheelStateStorageKey(), JSON.stringify(wheelState));
        publishRouletteLiveState({
          type: 'layout',
          wheelState,
          manualParticipants,
          excludedParticipants: Array.from(excludedParticipants),
          extraDuplicateCounts: Array.from(extraDuplicateCounts.entries()),
          activeSourceTab
        });
      } catch (_) {}
    }

    function loadWheelState() {
      wheelState.size = Math.min(560, getMaxWheelSize());
      try {
        const raw = safeStorage.getItem(getWheelStateStorageKey());
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            if (Number.isFinite(parsed.x)) wheelState.x = parsed.x;
            if (Number.isFinite(parsed.y)) wheelState.y = parsed.y;
            if (Number.isFinite(parsed.yPercent)) wheelState.yPercent = parsed.yPercent;
            if (Number.isFinite(parsed.xPercent)) wheelState.xPercent = parsed.xPercent;
            if (Number.isFinite(parsed.size)) wheelState.size = parsed.size;
          }
        }
      } catch (_) {}
      applyWheelState();
      notifyWheelStateToDashboard();
    }

    let lastThrottledLayoutBroadcast = 0;

    function startDrag(evt) {
      if (isOverlayMode || evt.target.closest('.resize-handle') || isSpinning) return;
      dragData = {
        startX: evt.clientX,
        startY: evt.clientY,
        baseX: wheelState.x,
        baseY: wheelState.y
      };
      wrapper.classList.add('dragging');
      stage.classList.add('dragging');
    }

    function startResize(evt, corner) {
      if (isOverlayMode || isSpinning) return;
      evt.stopPropagation();
      resizeData = {
        corner: corner || '',
        startX: evt.clientX,
        startY: evt.clientY,
        startSize: wheelState.size
      };
    }

    function onPointerMove(evt) {
      if (dragData) {
        wheelState.x = dragData.baseX + (evt.clientX - dragData.startX);
        wheelState.y = dragData.baseY + (evt.clientY - dragData.startY);
        updateWheelPercentFromPixels();
        applyWheelState({ usePercent: false });
        notifyWheelStateToDashboard();

        const now = Date.now();
        if (now - lastThrottledLayoutBroadcast > 150) {
          lastThrottledLayoutBroadcast = now;
          publishRouletteLiveState({
            type: 'layout',
            wheelState
          });
        }
        return;
      }
      if (resizeData) {
        const dx = evt.clientX - resizeData.startX;
        const dy = evt.clientY - resizeData.startY;
        const sx = (resizeData.corner || '').includes('e') ? 1 : -1;
        const sy = (resizeData.corner || '').includes('s') ? 1 : -1;
        const delta = Math.max(dx * sx, dy * sy);
        wheelState.size = resizeData.startSize + delta;
        applyWheelState();
        notifyWheelStateToDashboard();
      }
    }

    function stopPointerInteraction() {
      if (dragData || resizeData) {
        dragData = null;
        resizeData = null;
        wrapper.classList.remove('dragging');
        stage.classList.remove('dragging');
        applyWheelState();
        saveWheelState();
        notifyWheelStateToDashboard();
      }
    }

    function updateConfig() {
      config.spinDurationMs = parseInt(inpDuration.value, 10) || 5000;
      config.spinIntensity = parseInt(inpIntensity.value, 10) || 6;
      config.spinAgainEnabled = inpSpinAgain.checked;
      config.allowDuplicates = inpAllowDuplicates.checked;
      config.removeWinnerEnabled = inpRemoveWinner.checked;
      valDuration.textContent = String(config.spinDurationMs);
      valIntensity.textContent = String(config.spinIntensity);
      recomputeParticipants();
      drawWheel();
    }

    function setSourceTab(tab, options = {}) {
      activeSourceTab = ['list', 'rewards', 'manual'].includes(tab) ? tab : 'list';
      ['list', 'rewards', 'manual'].forEach(key => {
        const btn = document.getElementById(`source-tab-${key}`);
        if (!btn) return;
        const active = key === activeSourceTab;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      renderParticipantsList();
      if (options.broadcast !== false) saveWheelState();
    }

    function loadNewRoulette() {
      // Al presionar "Ruleta nueva", cargamos los que tienen canciones pendientes actualmente.
      // Hallazgo 4: También limpiamos duplicados extra y excluidos para arrancar limpio.
      manualParticipants = [...firebaseParticipants];
      excludedParticipants.clear();
      extraDuplicateCounts.clear();
      setSourceTab('manual');
      recomputeParticipants();
      saveWheelState(); // Sincronizar estado al reiniciar
      console.log('🎰 Ruleta nueva cargada con participantes pendientes:', manualParticipants);
    }


    function applyOverlayEnabled(enabled, options = {}) {
      overlayEnabled = enabled;
      if (isOverlayMode) {
        document.body.classList.toggle('overlay-disabled', !enabled);
        if (rouletteContainer) {
          rouletteContainer.style.display = enabled ? 'flex' : 'none';
        }
      } else {
        // En el panel de control o vista previa, mantener visible el contenedor para configurar y girar
        if (rouletteContainer) {
          rouletteContainer.style.display = 'flex';
        }
      }
      if (overlayStatus) {
        overlayStatus.textContent = enabled ? 'Estado: ACTIVO' : 'Estado: DESACTIVADO';
      }
      safeStorage.setItem('rouletteOverlayEnabled', enabled ? '1' : '0');
      if (!enabled && isOverlayMode) resetWinner({ broadcast: false });
    }

    function setOverlayEnabledRemote(enabled) {
      applyOverlayEnabled(enabled, { broadcast: false });
      const overlayToggleToken = `overlay_${enabled ? 'on' : 'off'}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      lastHandledOverlayToggleToken = overlayToggleToken;
      lastHandledSystemOverlayEnabled = enabled;
      publishRouletteLiveState({
        type: 'overlay_toggle',
        overlayEnabled: enabled,
        overlayToggleToken
      });
      db.collection('system').doc('status').set({
        rouletteOverlayEnabled: enabled,
        lastUpdate: firebase.firestore.FieldValue.serverTimestamp(),
        updatedBy: 'roulette-overlay'
      }, { merge: true }).catch(async err => {
        console.warn('No se pudo sincronizar rouletteOverlayEnabled en system/status:', err);
        try {
          await setDocumentViaRest('system', 'status', {
            rouletteOverlayEnabled: enabled,
            updatedBy: 'roulette-overlay',
            lastUpdate: true
          }, ['lastUpdate']);
        } catch (restErr) {
          console.warn('Tampoco se pudo sincronizar rouletteOverlayEnabled por REST:', restErr);
        }
      });
      db.collection('systemConfig').doc('overlayAlertsConfig').set({
        rouletteOverlayEnabled: enabled
      }, { merge: true }).catch(err => {
        console.warn('No se pudo sincronizar rouletteOverlayEnabled en overlayAlertsConfig:', err);
      });
      db.collection('notifications').add({
        type: 'roulette_overlay_toggle',
        enabled,
        timestamp: firebase.firestore.FieldValue.serverTimestamp()
      }).catch(err => {
        console.error('No se pudo enviar comando remoto de overlay:', err);
        overlayStatus.textContent = 'Estado: ERROR REMOTO';
      });
    }

    // Load participants from Firebase
    function subscribeToRequests() {
      if (unsubSolicitudes) unsubSolicitudes();
      unsubSolicitudes = db.collection('solicitudes').where('day', '==', currentDay)
        .onSnapshot(snap => {
          allRequests = [];
          snap.forEach(doc => allRequests.push({ ...doc.data(), id: doc.id, __rouletteSongId: buildRouletteSongId({ ...doc.data(), id: doc.id }) }));
          updateParticipants();
        });

      if (unsubPlayedSongs) unsubPlayedSongs();
      unsubPlayedSongs = db.collection('playedSongs').doc(currentDay)
        .onSnapshot(doc => {
          if (doc.exists) {
            const d = doc.data() || {};
            // Hallazgo 2: También excluir canciones skipped de la ruleta
            const allDone = new Set([
              ...(d.songs || []),
              ...(d.skipped || [])
            ]);
            playedSongIds = allDone;
            updateParticipants();
          }
        });


      if (unsubRewardRequests) unsubRewardRequests();
      let initialRewardsLoaded = false;
      const knownRewardDocIds = new Set();
      unsubRewardRequests = db.collection('rewardRequests')
        .where('status', '==', 'approved')
        .onSnapshot(snap => {
          rawApprovedRewardDocs = [];
          snap.forEach(doc => {
            const data = { ...doc.data(), id: doc.id };
            if (!isRouletteSpinReward(data)) return;
            const day = String(data.day || '').trim();
            if (day && day !== currentDay) return;
            if (getRewardRequestRemainingSpins(data) <= 0) return;

            // Si llega un ticket NUEVO en vivo después de la carga inicial, reactivar al usuario
            // aunque hubiera ganado antes en esta sesión para que su espacio comprado entre de inmediato.
            if (initialRewardsLoaded && !knownRewardDocIds.has(doc.id)) {
              const docRoundId = String(data.rouletteRoundId || '').trim();
              if (!currentRouletteRoundId || !docRoundId || docRoundId === currentRouletteRoundId) {
                const normKey = normalizeParticipantName(data.displayName || data.userId || data.userKey || '');
                if (normKey) excludedParticipants.delete(normKey);
              }
            }
            knownRewardDocIds.add(doc.id);
            rawApprovedRewardDocs.push(data);
          });
          initialRewardsLoaded = true;
          syncActiveRoundRewardRequests();
        });

      // Listener para comandos remotos (bot)
      if (unsubNotifications) unsubNotifications();
      const notificationToleranceStart = new Date(Date.now() - 2 * 60 * 1000);
      let initialNotificationsHandled = false;
      const handledNotificationIds = new Set();

      unsubNotifications = db.collection('notifications')
        .where('timestamp', '>', notificationToleranceStart)
        .onSnapshot(snap => {
          if (!initialNotificationsHandled) {
            initialNotificationsHandled = true;
            snap.docs.forEach(doc => handledNotificationIds.add(doc.id));
            return;
          }
          snap.docChanges().forEach(change => {
            if (change.type === 'added') {
              const docId = change.doc.id;
              if (handledNotificationIds.has(docId)) return;
              handledNotificationIds.add(docId);
              if (handledNotificationIds.size > 500) {
                const first = handledNotificationIds.values().next().value;
                handledNotificationIds.delete(first);
              }

              const data = change.doc.data() || {};
              if (data.type === 'roulette_spin') {
                console.log('🎲 Comando de giro recibido del bot');
                spinWheel();
              } else if (data.type === 'roulette_reset') {
                console.log('🔄 Comando de reset recibido del bot');
                excludedParticipants.clear();
                extraDuplicateCounts.clear();
                updateParticipants();
                resetWinner();
              } else if (data.type === 'roulette_overlay_toggle') {
                applyOverlayEnabled(data.enabled !== false, { broadcast: false });
              } else if (
                data.type === 'roulette_ticket' ||
                (data.type === 'reward' && (data.subtype === 'roulette_ticket' || data.rewardId === 'roulette_spin_1' || data.rewardId === 'roulette_spin_3'))
              ) {
                if (overlayEnabled !== false) {
                  const u = String(data.user || data.uniqueId || 'Usuario').trim();
                  const costTxt = Number(data.cost) > 0 ? ` · -${Math.floor(Number(data.cost))} pts` : '';
                  const countTxt = Number(data.ticketNumber) > 0 ? ` (${Math.floor(Number(data.ticketNumber))}/${Math.floor(Number(data.maxTickets || 10))} · 1 ruleta)` : '';
                  const spinsTxt = Number(data.spinsAdded) > 1 ? `+${Math.floor(Number(data.spinsAdded))} tickets` : '+1 ticket';
                  showRouletteTicketFeedback('ok', `${u} ${spinsTxt}${countTxt}${costTxt}`);
                }
              } else if (data.type === 'roulette_ticket_denied') {
                if (overlayEnabled !== false) {
                  const u = String(data.user || data.uniqueId || 'Usuario').trim();
                  const maxT = Number(data.maxTickets || 10);
                  let msgText = `${u} · Puntos insuficientes (${Number(data.currentPoints || 0)}/${Number(data.cost || 75)} pts)`;
                  if (data.reason === 'limit_reached') {
                    msgText = `${u} · Límite ${maxT}/${maxT} en esta ruleta`;
                  } else if (data.reason === 'limit_exceeded_pack') {
                    msgText = `${u} · Solo quedan ${Number(data.remainingSlots || 0)}/${maxT} en esta ruleta (usa !zr ticket)`;
                  } else if (data.reason === 'wheel_spinning') {
                    msgText = `${u} · Ruleta girando, espera al siguiente tiro`;
                  }
                  showRouletteTicketFeedback('denied', msgText);
                }
              }
            }
          });
        }, err => {
          console.warn("Error en listener de notificaciones de roulette:", err);
        });

      // Escuchar personalización visual de la ruleta desde el panel de control
      if (unsubAlertsConfig) unsubAlertsConfig();
      unsubAlertsConfig = db.collection('systemConfig').doc('overlayAlertsConfig')
        .onSnapshot((doc) => {
          if (doc.exists) {
            const data = doc.data();
            const root = document.documentElement;
            
            const showBg = data.rouletteShowCardBg !== undefined ? data.rouletteShowCardBg : true;
            const op = data.rouletteOpacity !== undefined ? data.rouletteOpacity : 0.2;
            const rad = data.rouletteRadius !== undefined ? data.rouletteRadius : 40;
            const bWidth = data.rouletteBorderWidth !== undefined ? data.rouletteBorderWidth : 1;
            const bColor = data.rouletteBorderColor || '#ffffff';
            const bOpacity = data.rouletteBorderOpacity !== undefined ? data.rouletteBorderOpacity : 20;
            const bStyle = data.rouletteBorderStyle || 'solid';
            const showShadow = data.rouletteShowShadow !== undefined ? data.rouletteShowShadow : true;
            
            // Convert border color hex to rgb
            const br = parseInt(bColor.substr(1,2), 16) || 255;
            const bgVal = parseInt(bColor.substr(3,2), 16) || 255;
            const bb = parseInt(bColor.substr(5,2), 16) || 255;
            const bOp = bOpacity / 100;
            
            root.style.setProperty('--roulette-bg-opacity', op);
            root.style.setProperty('--roulette-border-radius', rad + 'px');
            root.style.setProperty('--roulette-border-width', bWidth + 'px');
            root.style.setProperty('--roulette-border-style', bStyle);
            root.style.setProperty('--roulette-border-color', `rgba(${br},${bgVal},${bb},${bOp})`);
            
            if (!showShadow) {
              root.style.setProperty('--roulette-box-shadow', 'none');
            } else {
              root.style.setProperty('--roulette-box-shadow', '0 0 100px rgba(var(--roulette-accent-rgb, 0, 229, 255), 0.4), inset 0 0 40px rgba(255,255,255,0.05)');
            }
            
            const winnerOverlay = document.getElementById('winner-overlay');
            if (winnerOverlay) {
              if (!showBg) {
                winnerOverlay.classList.add('no-card-bg');
              } else {
                winnerOverlay.classList.remove('no-card-bg');
              }
            }

            if (data.rouletteOverlayEnabled !== undefined) {
              applyOverlayEnabled(data.rouletteOverlayEnabled !== false, { broadcast: false });
            }
          }
        }, (error) => {
           console.warn("No se pudo sincronizar overlayAlertsConfig para roulette:", error);
        });

      // Conexión Remota Realtime: Reemplazo de polling por onSnapshot (Hallazgo 1)
      if (unsubSystemStatus) unsubSystemStatus();
      unsubSystemStatus = db.collection('system').doc('status').onSnapshot(doc => {
        const data = doc && doc.exists ? (doc.data() || {}) : {};
        if (typeof data.rouletteOverlayEnabled === 'boolean') {
          if (lastHandledSystemOverlayEnabled !== data.rouletteOverlayEnabled) {
            lastHandledSystemOverlayEnabled = data.rouletteOverlayEnabled;
            applyOverlayEnabled(data.rouletteOverlayEnabled, { broadcast: false });
          }
        }
      });

      if (unsubRouletteLive) unsubRouletteLive();
      unsubRouletteLive = getRouletteLiveRef().onSnapshot(doc => {
        if (!doc.exists) {
          if (!isOverlayMode && !rouletteRoundInitialized) {
            rouletteRoundInitialized = true;
            currentRouletteRoundId = generateRouletteRoundId();
            publishRouletteLiveState({
              roundId: currentRouletteRoundId,
              isSpinning: false,
              spinStartedAtMs: 0
            });
          }
          return;
        }
        const data = doc.data() || {};
        const incomingRoundId = String(data.roundId || '').trim();
        if (incomingRoundId && incomingRoundId !== currentRouletteRoundId) {
          currentRouletteRoundId = incomingRoundId;
          rouletteRoundInitialized = true;
          syncActiveRoundRewardRequests();
        } else if (!incomingRoundId && !isOverlayMode && !rouletteRoundInitialized) {
          rouletteRoundInitialized = true;
          currentRouletteRoundId = generateRouletteRoundId();
          publishRouletteLiveState({
            roundId: currentRouletteRoundId,
            isSpinning: false,
            spinStartedAtMs: 0
          });
        }
        if (data.themeKey && THEMES[data.themeKey] && data.updatedBy !== rouletteLiveClientId) {
          applyTheme(data.themeKey, { broadcast: false });
        }
        if (data.wheelState && data.updatedBy !== rouletteLiveClientId) {
          applyWheelStateFromData(data.wheelState);
        }
        if (data.type === 'overlay_toggle' && data.overlayToggleToken && data.overlayToggleToken !== lastHandledOverlayToggleToken) {
          lastHandledOverlayToggleToken = data.overlayToggleToken;
          applyOverlayEnabled(data.overlayEnabled !== false, { broadcast: false });
          return;
        }
        if (typeof data.overlayEnabled === 'boolean' && data.updatedBy !== rouletteLiveClientId) {
          applyOverlayEnabled(data.overlayEnabled, { broadcast: false });
        }
        if (data.updatedBy === rouletteLiveClientId) return;
        if (data.type === 'spin' && data.spin && data.spin.spinId && data.spin.spinId !== lastHandledLiveSpinId) {
          lastHandledLiveSpinId = data.spin.spinId;
          spinWheel({
            payload: data.spin,
            broadcast: false,
            sideEffects: false,
            autoFollowSpinAgain: false,
            applyWinnerRemoval: false
          });
          return;
        }
        if (data.type === 'winner' && data.winner && data.winner.token && data.winner.token !== lastHandledLiveWinnerToken) {
          if (isSpinning && lastHandledLiveSpinId && data.winner.token === `winner_${lastHandledLiveSpinId}`) return;
          lastHandledLiveWinnerToken = data.winner.token;
          if (Array.isArray(data.winner.entries) && data.winner.entries.length) {
            liveSpinEntriesOverride = data.winner.entries.slice();
          }
          if (Number.isFinite(data.winner.finalRotation)) {
            currentRotation = data.winner.finalRotation;
            drawWheel(data.winner.entries || undefined);
          }
          showWinner(data.winner.name, {
            sideEffects: false,
            broadcast: false,
            photoUrl: data.winner.photoUrl || '',
            quietIfSame: true
          });
          return;
        }
        if (data.type === 'layout' && data.updatedBy !== rouletteLiveClientId) {
          if (data.wheelState) {
            applyWheelStateFromData(data.wheelState);
          }
          if (Array.isArray(data.manualParticipants)) {
            manualParticipants = [...data.manualParticipants];
          }
          if (Array.isArray(data.excludedParticipants)) {
            excludedParticipants = new Set(data.excludedParticipants);
          }
          if (Array.isArray(data.extraDuplicateCounts)) {
            extraDuplicateCounts = new Map(data.extraDuplicateCounts);
          }
          if (data.activeSourceTab && data.activeSourceTab !== activeSourceTab) {
            setSourceTab(data.activeSourceTab, { broadcast: false });
          }
          recomputeParticipants();
        }
        if (data.type === 'idle' && data.closeToken && data.closeToken !== lastHandledLiveCloseToken) {
          lastHandledLiveCloseToken = data.closeToken;
          resetWinner({ broadcast: false });
        }
      });
    }

    function updateParticipants() {
      const pending = allRequests.filter(req => {
        const sid = req.__rouletteSongId || buildRouletteSongId(req);
        return sid && !playedSongIds.has(sid);
      });
      
      const names = new Set();
      pending.forEach(req => {
        const u = (req.displayName || req.usuario || req.user || 'Anónimo').trim();
        names.add(u);
      });

      firebaseParticipants = Array.from(names);
      
      // Sincronizar participantes de canjes
      const activeRewards = rouletteRewardRequests.filter(req => {
         if (req.rouletteSongId && playedSongIds.has(req.rouletteSongId)) return false;
         return true;
      });
      
      recomputeParticipants();
    }

    function expandNameCopies(name, baseCopies) {
      const normalized = normalizeParticipantName(name);
      if (!normalized || excludedParticipants.has(normalized)) return [];
      const multiplier = config.allowDuplicates ? 2 : 1;
      const extras = getExtraDuplicateCount(name);
      const total = Math.max(0, (baseCopies * multiplier) + extras);
      return Array.from({ length: total }, () => name);
    }

    function getRewardParticipantNames(existingDisplayNameByNorm = null) {
      // Cada espacio comprado (rouletteSpinsRemaining) SIEMPRE agrega +1 espacio real en la ruleta,
      // aunque el usuario ya esté en "De la lista" o haya comprado varios tickets.
      const rewardEntries = [];
      rouletteRewardRequests.forEach(request => {
        const rawName = String(request.displayName || request.userId || '').trim();
        const spins = getRewardRequestRemainingSpins(request);
        if (!rawName || spins <= 0) return;
        const normalized = normalizeParticipantName(rawName);
        if (!normalized || excludedParticipants.has(normalized)) return;
        const displayName = (existingDisplayNameByNorm && existingDisplayNameByNorm.get(normalized)) || rawName;
        for (let i = 0; i < spins; i++) {
          rewardEntries.push(displayName);
        }
      });
      return rewardEntries;
    }

    function getParticipantsForActiveTab() {
      if (activeSourceTab === 'manual') {
        const seen = new Set();
        const displayNameByNorm = new Map();
        const baseManual = manualParticipants.flatMap(name => {
          const normalized = normalizeParticipantName(name);
          if (!normalized || excludedParticipants.has(normalized)) return [];
          if (!config.allowDuplicates && seen.has(normalized)) return [];
          seen.add(normalized);
          if (!displayNameByNorm.has(normalized)) displayNameByNorm.set(normalized, name);
          return expandNameCopies(name, 1);
        });
        // Los espacios comprados con puntos SIEMPRE entran a la ruleta activa aunque esté en "Ruleta nueva"
        const boughtSlots = getRewardParticipantNames(displayNameByNorm);
        return [...baseManual, ...boughtSlots];
      }
      if (activeSourceTab === 'rewards') {
        return getRewardParticipantNames();
      }
      
      // 'list' tab: 1 espacio base por usuario en lista de espera + 1 espacio extra por cada ticket comprado
      const seen = new Set();
      const displayNameByNorm = new Map();
      const listParticipants = firebaseParticipants.flatMap(name => {
        const normalized = normalizeParticipantName(name);
        if (!normalized || excludedParticipants.has(normalized)) return [];
        if (!config.allowDuplicates && seen.has(normalized)) return [];
        seen.add(normalized);
        if (!displayNameByNorm.has(normalized)) displayNameByNorm.set(normalized, name);
        return expandNameCopies(name, 1);
      });

      const boughtSlots = getRewardParticipantNames(displayNameByNorm);
      return [...listParticipants, ...boughtSlots];
    }

    function updateRouletteRoundIndicator() {
      const badge = document.getElementById('roulette-round-indicator');
      if (!badge) return;
      let totalActiveTickets = 0;
      rouletteRewardRequests.forEach(req => {
        const norm = normalizeParticipantName(req.displayName || req.userId || '');
        if (!norm || excludedParticipants.has(norm)) return;
        totalActiveTickets += getRewardRequestRemainingSpins(req);
      });
      if (totalActiveTickets > 0) {
        badge.textContent = `🎟️ ${totalActiveTickets} ${totalActiveTickets === 1 ? 'ticket' : 'tickets'} · Solo esta ruleta (máx. 10/u)`;
        badge.classList.add('has-tickets');
      } else {
        badge.textContent = '🎟️ !zr ticket · Válido 1 ruleta (máx. 10/u)';
        badge.classList.remove('has-tickets');
      }
    }

    function recomputeParticipants() {
      // Fuente única de verdad: rueda, lista lateral y contador usan exactamente la misma lista
      rouletteParticipants = getParticipantsForActiveTab();
      const winnerShown = !!(winnerOverlay && winnerOverlay.classList.contains('show'));
      if (!isSpinning && !winnerShown) {
        liveSpinEntriesOverride = null; // Important: Clear override when participants change
      }
      renderParticipantsList();
      updateRouletteRoundIndicator();
      if (!isSpinning && !winnerShown) {
        drawWheel();
      }
      preloadParticipantPhotos();
    }

    function renderParticipantsList() {
      participantsList.innerHTML = '';
      const visibleParticipants = getParticipantsForActiveTab();
      if (participantsCount) participantsCount.textContent = String(visibleParticipants.length);

      const counts = {};
      visibleParticipants.forEach(name => {
        counts[name] = (counts[name] || 0) + 1;
      });

      const boughtSpinsByNorm = new Map();
      rouletteRewardRequests.forEach(req => {
        const norm = normalizeParticipantName(req.displayName || req.userId || '');
        const spins = getRewardRequestRemainingSpins(req);
        if (!norm || spins <= 0 || excludedParticipants.has(norm)) return;
        boughtSpinsByNorm.set(norm, (boughtSpinsByNorm.get(norm) || 0) + spins);
      });

      const manualSet = new Set(manualParticipants.map(n => normalizeParticipantName(n)));
      
      Object.keys(counts).forEach(name => {
        const count = counts[name];
        const norm = normalizeParticipantName(name);
        const boughtCount = boughtSpinsByNorm.get(norm) || 0;
        const source = manualSet.has(norm) ? 'manual' : 'firebase';
        const row = document.createElement('div');
        row.className = 'participant-row';
        const label = document.createElement('span');
        label.className = 'participant-name';
        const countSuffix = count > 1 ? ` (x${count})` : '';
        const ticketBadge = boughtCount > 0 ? ` · 🎟️${boughtCount} (1 giro)` : '';
        label.textContent = `${name}${countSuffix}${ticketBadge}`;
        
        const actions = document.createElement('div');
        actions.className = 'participant-actions';
        const select = document.createElement('select');
        select.className = 'participant-action-select';
        select.innerHTML = `
          <option value="">Acción</option>
          <option value="duplicate">Duplicar (+1)</option>
          <option value="reduce">Quitar Duplicado (-1)</option>
          <option value="remove">Quitar Todo</option>
        `;
        select.addEventListener('change', () => {
          if (select.value === 'duplicate') addDuplicateForName(name, 1);
          if (select.value === 'reduce') reduceDuplicateForName(name);
          if (select.value === 'remove') excludeParticipant(name, source);
          select.value = '';
        });
        const remove = document.createElement('button');
        remove.className = 'participant-remove';
        remove.type = 'button';
        remove.textContent = '✕';
        remove.dataset.name = name;
        remove.dataset.source = source;
        remove.addEventListener('click', () => excludeParticipant(name, source));
        row.appendChild(label);
        actions.appendChild(select);
        actions.appendChild(remove);
        row.appendChild(actions);
        participantsList.appendChild(row);
      });

      if (visibleParticipants.length === 0) {
        const emptyByTab = {
          list: 'Sin participantes de la lista',
          rewards: 'Sin canjes aprobados pendientes',
          manual: 'Sin participantes manuales'
        };
        participantsList.innerHTML = `<div style="text-align:center; opacity:0.5; padding:20px; font-size:12px;">${emptyByTab[activeSourceTab] || 'Sin participantes pendientes'}</div>`;
      }
    }

    function excludeParticipant(name, source = 'firebase') {
      setExtraDuplicateCount(name, 0);
      if (source === 'manual') {
        manualParticipants = manualParticipants.filter(n => normalizeParticipantName(n) !== normalizeParticipantName(name));
      } else {
        excludedParticipants.add(normalizeParticipantName(name));
      }
      recomputeParticipants();
      saveWheelState();
    }

    function addManualParticipant() {
      const name = (inpAddName.value || '').trim();
      if (!name) return;
      const exists = rouletteParticipants.some(p => normalizeParticipantName(p) === normalizeParticipantName(name));
      if (exists && !config.allowDuplicates) {
        inpAddName.value = '';
        return;
      }
      manualParticipants.push(name);
      inpAddName.value = '';
      excludedParticipants.delete(normalizeParticipantName(name));
      setExtraDuplicateCount(name, 0);
      recomputeParticipants();
      setSourceTab('manual');
    }

    function resetRoulette() {
      if (confirm('¿Estás seguro de que quieres iniciar una nueva ruleta? Se restaurarán todos los participantes.')) {
        manualParticipants = [];
        excludedParticipants.clear();
        extraDuplicateCounts.clear();
        updateParticipants();
        liveSpinEntriesOverride = null;
        resetWinner();
      }
    }

    function getWheelEntries(sourceEntries = null) {
      if (Array.isArray(sourceEntries)) return sourceEntries.slice();
      if (Array.isArray(liveSpinEntriesOverride) && liveSpinEntriesOverride.length) return liveSpinEntriesOverride.slice();
      let entries = [...rouletteParticipants];
      if (config.spinAgainEnabled && entries.length > 0) {
        entries.push(ROULETTE_SPIN_AGAIN_LABEL);
      }
      return entries;
    }

    function drawWheel(sourceEntries = null) {
      const baseSize = 800;
      const targetResolution = 1600; // 2x Full HD supersampling buffer
      if (canvas.width !== targetResolution || canvas.height !== targetResolution) {
        canvas.width = targetResolution;
        canvas.height = targetResolution;
      }
      
      ctx.clearRect(0, 0, targetResolution, targetResolution);
      
      ctx.save();
      const scale = targetResolution / baseSize;
      ctx.scale(scale, scale);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      const width = baseSize;
      const height = baseSize;
      const cx = width / 2;
      const cy = height / 2;
      const radius = Math.min(width, height) / 2 - 40;
      
      const entries = getWheelEntries(sourceEntries);
      if (entries.length === 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.font = `900 26px Montserrat`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('SIN PARTICIPANTES', cx, cy);
        ctx.restore();
        return;
      }

      const arc = (2 * Math.PI) / entries.length;
      const motionTheme = THEMES[currentThemeKey] && THEMES[currentThemeKey].motionMode ? THEMES[currentThemeKey] : null;

      // Determinar el gajo actualmente bajo la flecha (ángulo 0 a la derecha)
      let activeIndex = -1;
      if (motionTheme && entries.length > 0) {
        const normRot = currentRotation % (2 * Math.PI);
        let ptrAngle = (0 - normRot) % (2 * Math.PI);
        if (ptrAngle < 0) ptrAngle += 2 * Math.PI;
        activeIndex = Math.floor(ptrAngle / arc) % entries.length;

        const activeName = entries[activeIndex] || 'ZERO FM';
        const winnerShown = winnerOverlay && winnerOverlay.classList.contains('show');
        if (!winnerShown && activeName !== lastLiveTickerName) {
          lastLiveTickerName = activeName;
          const tickerNameEl = document.getElementById('roulette-live-ticker-name');
          const tickerWrap = document.getElementById('roulette-live-ticker');
          if (tickerNameEl) tickerNameEl.textContent = activeName;
          if (tickerWrap && isSpinning) {
            tickerWrap.classList.remove('rm-bump');
            void tickerWrap.offsetWidth;
            tickerWrap.classList.add('rm-bump');
          }
        }
      }

      const count = entries.length;
      const isHighDensity = count > 28;
      const isUltraDense = count > 42;
      // Altura geométrica disponible del gajo a la altura del texto (~70% del radio)
      const sliceChordPx = (radius * 0.7) * arc;
      const shouldRenderSliceText = !isUltraDense && sliceChordPx >= 10.5;

      // Draw shadow for the whole wheel
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(currentRotation);

      entries.forEach((p, i) => {
        const angle = i * arc;
        const isActiveSlice = motionTheme && i === activeIndex;
        
        // Slice background (optimizado para 60 FPS cuando hay muchos participantes)
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, radius, angle, angle + arc);
        
        const color = config.colors[i % config.colors.length];
        if (isHighDensity && !isActiveSlice) {
          ctx.fillStyle = color;
        } else {
          const gradient = ctx.createRadialGradient(0, 0, radius * 0.18, 0, 0, radius);
          if (isActiveSlice) {
            gradient.addColorStop(0, adjustColor(color, 55));
            gradient.addColorStop(0.55, adjustColor(color, 25));
            gradient.addColorStop(1, motionTheme.accentColor);
          } else {
            gradient.addColorStop(0, adjustColor(color, 30));
            gradient.addColorStop(0.5, color);
            gradient.addColorStop(1, adjustColor(color, -60));
          }
          ctx.fillStyle = gradient;
        }
        ctx.fill();
        
        // Edge highlight & 3D beveled groove + physical metallic pin (simplificados si hay alta densidad)
        ctx.strokeStyle = isActiveSlice
          ? 'rgba(255,255,255,0.9)'
          : (isUltraDense ? 'rgba(255,255,255,0.12)' : (motionTheme ? 'rgba(0,0,0,0.45)' : 'rgba(255,255,255,0.1)'));
        ctx.lineWidth = isActiveSlice ? 3.2 : (isUltraDense ? 0.7 : (isHighDensity ? 1.1 : (motionTheme ? 3.2 : 1)));
        ctx.stroke();

        if (motionTheme && !isHighDensity) {
          // Bisel luminoso lateral 3D
          ctx.save();
          ctx.rotate(angle);
          ctx.beginPath();
          ctx.moveTo(54, 1.8);
          ctx.lineTo(radius, 1.8);
          ctx.strokeStyle = isActiveSlice ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.22)';
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.restore();

          // Pin metálico físico en la división del borde exterior
          const pinX = Math.cos(angle) * (radius - 9);
          const pinY = Math.sin(angle) * (radius - 9);
          ctx.beginPath();
          ctx.arc(pinX, pinY, 5.2, 0, Math.PI * 2);
          const pinBead = ctx.createRadialGradient(pinX - 1.5, pinY - 1.5, 0.8, pinX, pinY, 5.2);
          pinBead.addColorStop(0, '#ffffff');
          pinBead.addColorStop(0.55, motionTheme.accentColor);
          pinBead.addColorStop(1, '#101018');
          ctx.fillStyle = pinBead;
          ctx.fill();
        }

        // Slice Glossy Overlay (solo cuando no hay alta densidad para mantener 60 FPS)
        if (!isHighDensity || isActiveSlice) {
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, radius, angle, angle + arc / 2);
          const gloss = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
          gloss.addColorStop(0, isActiveSlice ? 'rgba(255,255,255,0.34)' : 'rgba(255,255,255,0.15)');
          gloss.addColorStop(1, 'transparent');
          ctx.fillStyle = gloss;
          ctx.fill();
        }

        // Text: auto-fit inteligente cuando caben legibles; con muchos nombres se oculta limpio
        // (el visor superior y el modal de ganador SIEMPRE muestran el nombre completo!)
        if (shouldRenderSliceText) {
          ctx.save();
          ctx.rotate(angle + arc / 2);
          const lightSlice = motionTheme && isLightHexColor(color) && !isActiveSlice;
          ctx.fillStyle = lightSlice ? '#09090b' : config.textColor;
          const maxByHeight = Math.max(9, Math.floor(sliceChordPx * 0.68));
          const baseFontSize = Math.min(
            maxByHeight,
            motionTheme
              ? (motionTheme.motionMode === 'broadcast'
                  ? (count <= 10 ? 25 : count <= 18 ? 21 : count <= 28 ? 16 : 12)
                  : (count <= 10 ? 22 : count <= 18 ? 18 : count <= 28 ? 14 : 11))
              : (count <= 10 ? config.fontSize : count <= 18 ? Math.max(14, config.fontSize - 3) : Math.max(10, config.fontSize - 7))
          );
          const minFontSize = count <= 14 ? 12 : count <= 28 ? 10 : 8;
          const fontFamily = motionTheme ? motionTheme.fontFamily : 'Montserrat, sans-serif';
          const fontWeight = motionTheme ? motionTheme.fontWeight : '900';

          const outerPad = isHighDensity ? 18 : (motionTheme ? 26 : 32);
          const innerPad = 66;
          const maxLabelWidth = Math.max(105, radius - outerPad - innerPad);
          const rawLabel = (motionTheme && !motionTheme.uppercaseText) ? String(p) : String(p).toUpperCase();
          const fittedText = fitSliceLabel(ctx, rawLabel, maxLabelWidth, isActiveSlice ? baseFontSize + 1 : baseFontSize, minFontSize, fontWeight, fontFamily);

          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          if (!isHighDensity || isActiveSlice) {
            ctx.shadowBlur = isActiveSlice ? 18 : 8;
            ctx.shadowColor = lightSlice ? 'rgba(255,255,255,0.35)' : (isActiveSlice ? motionTheme.accentColor : 'rgba(0,0,0,0.6)');
          }
          ctx.fillText(fittedText, radius - outerPad, 0);
          ctx.restore();
        }
      });

      ctx.restore();

      if (motionTheme) {
        // Aro exterior cinético con LEDs dinámicos sincronizados al giro
        const bezelGrad = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
        bezelGrad.addColorStop(0, motionTheme.accentColor);
        bezelGrad.addColorStop(0.5, motionTheme.secondaryColor || '#ffffff');
        bezelGrad.addColorStop(1, motionTheme.accentColor);

        ctx.beginPath();
        ctx.arc(cx, cy, radius + 11, 0, 2 * Math.PI);
        ctx.strokeStyle = '#090912';
        ctx.lineWidth = 24;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(cx, cy, radius + 11, 0, 2 * Math.PI);
        ctx.strokeStyle = bezelGrad;
        ctx.lineWidth = 5;
        ctx.shadowBlur = 18;
        ctx.shadowColor = motionTheme.accentColor;
        ctx.stroke();
        ctx.shadowBlur = 0;

        // 32 LEDs persiguiéndose según currentRotation
        const ledCount = 32;
        const chaseStep = Math.floor(Math.abs(currentRotation) * 8);
        for (let i = 0; i < ledCount; i++) {
          const angle = (i / ledCount) * 2 * Math.PI;
          const dx = cx + (radius + 11) * Math.cos(angle);
          const dy = cy + (radius + 11) * Math.sin(angle);
          const lit = ((i + chaseStep) % 2 === 0);
          ctx.beginPath();
          ctx.arc(dx, dy, lit ? 4.4 : 2.6, 0, 2 * Math.PI);
          ctx.fillStyle = lit ? '#ffffff' : motionTheme.accentColor;
          ctx.shadowBlur = lit ? 12 : 4;
          ctx.shadowColor = lit ? motionTheme.accentColor : (motionTheme.secondaryColor || motionTheme.accentColor);
          ctx.fill();
        }
        ctx.shadowBlur = 0;

        // Medallón central 3D ZERO FM con sombra proyectada sobre los gajos
        const pulseBonus = Math.max(0, 1 - (performance.now() - lastMotionTickPulse) / 140) * 4;
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx + 4, cy + 9, 58 + pulseBonus, 0, 2 * Math.PI);
        ctx.fillStyle = 'rgba(0,0,0,0.58)';
        ctx.filter = 'blur(6px)';
        ctx.fill();
        ctx.restore();

        const hubGrad = ctx.createRadialGradient(cx - 14, cy - 16, 6, cx, cy, 52);
        hubGrad.addColorStop(0, '#363654');
        hubGrad.addColorStop(0.6, '#121220');
        hubGrad.addColorStop(1, '#05050a');
        ctx.beginPath();
        ctx.arc(cx, cy, 52 + pulseBonus * 0.5, 0, 2 * Math.PI);
        ctx.fillStyle = hubGrad;
        ctx.fill();
        ctx.strokeStyle = motionTheme.accentColor;
        ctx.lineWidth = 4;
        ctx.shadowBlur = 18;
        ctx.shadowColor = motionTheme.accentColor;
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Arco giratorio luminoso en el medallón
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(-currentRotation * 1.4);
        ctx.beginPath();
        ctx.arc(0, 0, 42, 0, Math.PI * 0.85);
        ctx.strokeStyle = motionTheme.secondaryColor || '#ffffff';
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.restore();

        // Sello ZERO FM con la tipografía minimalista del tema
        ctx.fillStyle = '#ffffff';
        ctx.font = `${motionTheme.fontWeight || '800'} 13px ${motionTheme.fontFamily || 'Montserrat, sans-serif'}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('ZERO FM', cx, cy);
      } else {
        // Outer Metallic Ring (Clásico intacto)
        const outerRingGradient = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
        outerRingGradient.addColorStop(0, '#666');
        outerRingGradient.addColorStop(0.2, '#eee');
        outerRingGradient.addColorStop(0.4, '#333');
        outerRingGradient.addColorStop(0.6, '#fff');
        outerRingGradient.addColorStop(0.8, '#333');
        outerRingGradient.addColorStop(1, '#666');

        ctx.beginPath();
        ctx.arc(cx, cy, radius + 10, 0, 2 * Math.PI);
        ctx.strokeStyle = outerRingGradient;
        ctx.lineWidth = 20;
        ctx.stroke();

        // Inner shadow for the ring
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, 2 * Math.PI);
        ctx.strokeStyle = 'rgba(0,0,0,0.5)';
        ctx.lineWidth = 4;
        ctx.stroke();

        // Dots on the ring
        const dotCount = 24;
        for (let i = 0; i < dotCount; i++) {
          const angle = (i / dotCount) * 2 * Math.PI;
          const dx = cx + (radius + 10) * Math.cos(angle);
          const dy = cy + (radius + 10) * Math.sin(angle);
          
          ctx.beginPath();
          ctx.arc(dx, dy, 4, 0, 2 * Math.PI);
          ctx.fillStyle = 'rgba(255,255,255,0.8)';
          ctx.shadowBlur = 5;
          ctx.shadowColor = 'white';
          ctx.fill();
        }

        // 3D Center Pin
        ctx.beginPath();
        ctx.arc(cx, cy, 55, 0, 2 * Math.PI);
        ctx.fillStyle = 'rgba(0,0,0,0.4)';
        ctx.fill();

        const pinGradient = ctx.createLinearGradient(cx - 50, cy - 50, cx + 50, cy + 50);
        pinGradient.addColorStop(0, '#555');
        pinGradient.addColorStop(0.5, '#222');
        pinGradient.addColorStop(1, '#000');
        
        ctx.beginPath();
        ctx.arc(cx, cy, 50, 0, 2 * Math.PI);
        ctx.fillStyle = pinGradient;
        ctx.fill();
        
        const accentColor = getComputedStyle(document.documentElement).getPropertyValue('--roulette-accent-color').trim();
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 4;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(cx, cy, 40, 0, 2 * Math.PI);
        const innerGlow = ctx.createRadialGradient(cx, cy, 0, cx, cy, 40);
        innerGlow.addColorStop(0, accentColor);
        innerGlow.addColorStop(1, 'transparent');
        ctx.fillStyle = innerGlow;
        ctx.globalAlpha = 0.4;
        ctx.fill();
        ctx.globalAlpha = 1.0;

        ctx.beginPath();
        ctx.arc(cx - 15, cy - 15, 10, 0, 2 * Math.PI);
        ctx.fillStyle = 'rgba(255,255,255,0.2)';
        ctx.fill();
      }

      ctx.restore();
    }

    function adjustColor(hex, amt) {
      let usePound = false;
      if (hex[0] == "#") {
        hex = hex.slice(1);
        usePound = true;
      }
      let num = parseInt(hex, 16);
      let r = (num >> 16) + amt;
      if (r > 255) r = 255; else if (r < 0) r = 0;
      let b = ((num >> 8) & 0x00FF) + amt;
      if (b > 255) b = 255; else if (b < 0) b = 0;
      let g = (num & 0x0000FF) + amt;
      if (g > 255) g = 255; else if (g < 0) g = 0;
      const s = (g | (b << 8) | (r << 16)).toString(16).padStart(6, '0');
      return (usePound ? "#" : "") + s;
    }

    // Hallazgo 5: Token para cancelar el restore de showSpinAgainFeedback si llega un ganador
    let spinAgainRestoreTimer = null;

    function spinWheel(options = {}) {
      const remotePayload = options.payload || null;
      if (!overlayEnabled && isOverlayMode) return;

      // Hallazgo 5: Si viene un payload remoto y estamos girando, cancelamos forzosamente la
      // animación anterior para que el overlay de OBS se sincronice inmediatamente.
      if (isSpinning) {
        if (remotePayload) {
          isSpinning = false;
          wrapper.classList.remove('spinning');
          wrapper.style.transform = '';
          if (spinAgainRestoreTimer) { clearTimeout(spinAgainRestoreTimer); spinAgainRestoreTimer = null; }
        } else {
          return; // giro local: respetar el bloqueo
        }
      }

      const spinPayload = remotePayload || buildSpinPayload();
      if (!spinPayload || !Array.isArray(spinPayload.entries) || spinPayload.entries.length === 0) return;

      if (!remotePayload && !currentRouletteRoundId) {
        currentRouletteRoundId = generateRouletteRoundId();
        rouletteRoundInitialized = true;
      }
      const activeRoundIdAtSpin = currentRouletteRoundId;

      resetWinner({ broadcast: false });
      isSpinning = true;
      wrapper.classList.add('spinning');
      playSound('spin');

      const entries = getWheelEntries(spinPayload.entries);
      liveSpinEntriesOverride = entries.slice();
      const duration = Number(spinPayload.durationMs) || config.spinDurationMs;
      const startRotation = Number.isFinite(spinPayload.startRotation) ? spinPayload.startRotation : currentRotation;
      const targetRotation = Number.isFinite(spinPayload.targetRotation) ? spinPayload.targetRotation : startRotation;
      const startTime = performance.now();
      currentRotation = startRotation;
      drawWheel(entries);

      if (!remotePayload && options.broadcast !== false) {
        lastHandledLiveSpinId = spinPayload.spinId;
        publishRouletteLiveState({
          type: 'spin',
          spin: spinPayload,
          winner: null,
          roundId: activeRoundIdAtSpin,
          isSpinning: true,
          spinStartedAtMs: Date.now()
        });
      }

      let lastArrowAngle = 0;
      let lastTickSoundAt = 0;

      function animate(time) {
        if (!isSpinning) return; // Hallazgo 5: Si se canceló, detener la animación
        const elapsed = time - startTime;
        const progress = Math.min(elapsed / duration, 1);
        const ease = 1 - Math.pow(1 - progress, 4); // easeOutQuart for smoother stop
        
        currentRotation = startRotation + (targetRotation - startRotation) * ease;
        drawWheel(entries);

        // Arrow vibration based on slices
        const arc = (2 * Math.PI) / entries.length;
        const currentSliceAngle = (currentRotation % arc);
        if (currentSliceAngle < lastArrowAngle) {
          lastMotionTickPulse = performance.now();
          arrow.classList.remove('tick');
          void arrow.offsetWidth;
          arrow.classList.add('tick');
          if ((time - lastTickSoundAt) > 45) {
            playSound('tick');
            lastTickSoundAt = time;
          }
        }
        lastArrowAngle = currentSliceAngle;
        
        if (progress < 1) {
          requestAnimationFrame(animate);
        } else {
          // Final bounce animation for the wheel (preservando la inclinación 3D en temas Motion)
          const rest3d = isMotionRouletteTheme() ? 'rotateX(16deg) rotateY(-3deg)' : 'rotateX(0deg)';
          wrapper.style.transform = `scale(1) ${rest3d} rotate(5deg)`;
          if (bounceTimeout1) clearTimeout(bounceTimeout1);
          bounceTimeout1 = setTimeout(() => {
            wrapper.style.transform = `scale(1) ${rest3d} rotate(-3deg)`;
            if (bounceTimeout2) clearTimeout(bounceTimeout2);
            bounceTimeout2 = setTimeout(() => {
              wrapper.style.transform = '';
              wrapper.classList.remove('spinning');
              isSpinning = false;
              determineWinner({
                entries,
                spinId: spinPayload.spinId,
                roundId: activeRoundIdAtSpin,
                sideEffects: options.sideEffects !== false,
                broadcastWinner: !remotePayload && options.broadcast !== false,
                autoFollowSpinAgain: remotePayload ? false : options.autoFollowSpinAgain !== false,
                applyWinnerRemoval: remotePayload ? false : options.applyWinnerRemoval !== false
              });
            }, 150);
          }, 150);
        }
      }
      
      requestAnimationFrame(animate);
    }

    function determineWinner(options = {}) {
      const entries = getWheelEntries(options.entries);
      const count = entries.length;
      if (count === 0) return;
      
      const normalized = currentRotation % (2 * Math.PI);
      let angleOnWheel = (0 - normalized) % (2 * Math.PI);
      if (angleOnWheel < 0) angleOnWheel += 2 * Math.PI;
      
      const arc = (2 * Math.PI) / count;
      const index = Math.floor(angleOnWheel / arc) % count;
      const winner = entries[index];

      if (winner === ROULETTE_SPIN_AGAIN_LABEL) {
        showSpinAgainFeedback();
        if (options.autoFollowSpinAgain !== false) {
          if (autoFollowTimeout) clearTimeout(autoFollowTimeout);
          autoFollowTimeout = setTimeout(() => spinWheel(), 1200);
        }
        return;
      }

      if (config.removeWinnerEnabled && options.applyWinnerRemoval !== false) {
        removeWinnerFromFutureSpins(winner);
      }
      const completedRoundId = String(options.roundId || currentRouletteRoundId || '').trim();
      let nextRoundId = currentRouletteRoundId;
      if (options.sideEffects !== false) {
        nextRoundId = generateRouletteRoundId();
        currentRouletteRoundId = nextRoundId;
        rouletteRoundInitialized = true;
      }
      showWinner(winner, {
        sideEffects: options.sideEffects !== false,
        broadcast: options.broadcastWinner !== false,
        winnerToken: options.spinId ? `winner_${options.spinId}` : '',
        sourceEntries: entries,
        finalRotation: currentRotation,
        completedRoundId,
        nextRoundId
      });
    }

    function removeWinnerFromFutureSpins(name) {
      const normalized = normalizeParticipantName(name);
      if (!normalized) return;
      manualParticipants = manualParticipants.filter(n => normalizeParticipantName(n) !== normalized);
      excludedParticipants.add(normalized);
      recomputeParticipants();
    }

    function findApprovedRouletteRequestForWinner(name) {
      const normalized = normalizeParticipantName(name);
      return rouletteRewardRequests
        .filter(req => {
          const cands = [req.userKey, req.userId, req.displayName, req.tiktokId].map(normalizeParticipantName).filter(Boolean);
          return cands.includes(normalized) && getRewardRequestRemainingSpins(req) > 0;
        })
        .sort((a, b) => {
          const ta = new Date(a.timestamp || 0).getTime();
          const tb = new Date(b.timestamp || 0).getTime();
          return ta - tb;
        })[0] || null;
    }

    async function expireRouletteRoundTickets(completedRoundId, winnerName) {
      if (!db) return null;
      const normalizedWinner = normalizeParticipantName(winnerName);
      const roundKey = String(completedRoundId || '').trim();

      // Expirar TODOS los tickets comprados que participaron en esta ruleta (duración = 1 ruleta con ganador)
      const roundDocs = rawApprovedRewardDocs.filter(req => {
        if (!req || !req.id) return false;
        if (!isRouletteSpinReward(req)) return false;
        if (getRewardRequestRemainingSpins(req) <= 0) return false;
        const docRoundId = String(req.rouletteRoundId || '').trim();
        if (roundKey && docRoundId && docRoundId !== roundKey) return false;
        return true;
      });

      if (roundDocs.length === 0) return { expiredCount: 0, queuedSong: false };

      // Si el ganador tenía una canción adjunta en su ticket más viejo, mantener la cola automática
      const winnerDocWithSong = roundDocs
        .filter(req => {
          const cands = [req.userKey, req.userId, req.displayName, req.tiktokId].map(normalizeParticipantName).filter(Boolean);
          return cands.includes(normalizedWinner) && String(req.rouletteSong || '').trim();
        })
        .sort((a, b) => new Date(a.timestamp || 0).getTime() - new Date(b.timestamp || 0).getTime())[0] || null;

      let queuedSong = false;
      let song = '';
      let artist = '';

      // Procesar en lotes de hasta 400 escrituras (límite Firestore = 500)
      const CHUNK_SIZE = 400;
      for (let i = 0; i < roundDocs.length; i += CHUNK_SIZE) {
        const chunk = roundDocs.slice(i, i + CHUNK_SIZE);
        const batch = db.batch();

        chunk.forEach(req => {
          const cands = [req.userKey, req.userId, req.displayName, req.tiktokId].map(normalizeParticipantName).filter(Boolean);
          const isWinnerDoc = cands.includes(normalizedWinner);
          const requestRef = db.collection('rewardRequests').doc(req.id);
          batch.set(requestRef, {
            rouletteSpinsRemaining: 0,
            roundCompletedId: roundKey || 'legacy',
            roundWinner: winnerName,
            roundOutcome: isWinnerDoc ? 'won' : 'expired',
            lastSpinUsedAt: firebase.firestore.FieldValue.serverTimestamp(),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
          }, { merge: true });
        });

        if (i === 0 && winnerDocWithSong) {
          song = String(winnerDocWithSong.rouletteSong || '').trim();
          artist = String(winnerDocWithSong.rouletteArtist || '').trim();
          if (song) {
            const requestDoc = db.collection('solicitudes').doc();
            batch.set(requestDoc, {
              usuario: winnerName,
              displayName: winnerName,
              user: winnerName,
              cancion: song,
              artista: artist,
              day: String(winnerDocWithSong.day || currentDay || '').trim() || currentDay,
              ts: firebase.firestore.FieldValue.serverTimestamp(),
              rewardRequestId: winnerDocWithSong.id,
              source: 'web',
              subsource: 'roulette_reward',
              approvedByRoulette: true
            }, { merge: true });
            queuedSong = true;
          }
        }

        await batch.commit();
      }

      if (queuedSong && song) {
        await db.collection('notifications').add({
          type: 'roulette_song_queued',
          user: winnerName,
          song,
          artist,
          message: artist ? `🎶 ${winnerName} ganó con ${song} - ${artist}` : `🎶 ${winnerName} ganó con ${song}`,
          timestamp: firebase.firestore.FieldValue.serverTimestamp()
        });
      }

      return {
        expiredCount: roundDocs.length,
        queuedSong,
        song,
        artist
      };
    }

    function showWinner(name, options = {}) {
      // Hallazgo 5: Cancelar timers pendientes de "Vuelve a tirar" para no corromper el DOM
      if (spinAgainRestoreTimer) { clearTimeout(spinAgainRestoreTimer); spinAgainRestoreTimer = null; }
      const title = document.getElementById('winner-title');
      const photo = document.getElementById('winner-photo');
      if (title) { title.innerText = title.dataset.defaultTitle || '\uD83C\uDFC6 \u00A1GANADOR!'; title.style.color = ''; }
      if (photo) photo.style.display = '';

      const alreadySameWinner = winnerOverlay.classList.contains('show') && (winnerName.dataset.rawName || winnerName.innerText) === name;
      if (options.winnerToken) {
        lastHandledLiveWinnerToken = options.winnerToken;
      }
      const cleanName = normalizeParticipantName(name);
      winnerName.dataset.rawName = name;
      if (isMotionRouletteTheme()) {
        winnerName.innerHTML = '';
        segmentGraphemesSafe(name).forEach((ch, idx) => {
          const span = document.createElement('span');
          span.className = 'rm-char';
          span.textContent = ch === ' ' ? '\u00A0' : ch;
          span.style.animationDelay = (0.18 + idx * 0.032) + 's';
          winnerName.appendChild(span);
        });
        const tickerNameEl = document.getElementById('roulette-live-ticker-name');
        if (tickerNameEl) {
          lastLiveTickerName = `★ ${name}`;
          tickerNameEl.textContent = lastLiveTickerName;
        }
        const shock = document.getElementById('winner-shockwave');
        const sweep = document.getElementById('winner-sweep');
        if (shock) { shock.classList.remove('run'); void shock.offsetWidth; shock.classList.add('run'); }
        if (sweep) { sweep.classList.remove('run'); void sweep.offsetWidth; sweep.classList.add('run'); }
      } else {
        winnerName.innerText = name;
      }
      const accentHex = getComputedStyle(document.documentElement).getPropertyValue('--roulette-accent-color').trim().replace('#', '') || '00e5ff';
      const safeFallback = 'https://ui-avatars.com/api/?name=' + encodeURIComponent(cleanName || name) + '&background=' + accentHex + '&color=000&size=150&bold=true';

      const cachedOrFoundPhoto = getWinnerPhotoUrl(name);
      const initialPhoto = String(options.photoUrl || cachedOrFoundPhoto || '').trim() || safeFallback;

      winnerPhoto.onerror = function() {
        this.onerror = null; // Evitar loop infinito
        this.src = safeFallback;
      };
      winnerPhoto.src = initialPhoto;

      // Si la foto inicial fue el fallback genérico de iniciales, resolver de Firestore y actualizar en vivo
      if (!options.photoUrl && (!cachedOrFoundPhoto || cachedOrFoundPhoto.includes('ui-avatars.com'))) {
        fetchWinnerPhotoFromFirestore(cleanName).then(remotePhoto => {
          if (remotePhoto && winnerOverlay.classList.contains('show') && normalizeParticipantName(winnerName.innerText) === cleanName) {
            winnerPhoto.onerror = function() {
              this.onerror = null;
              this.src = safeFallback;
            };
            winnerPhoto.src = remotePhoto;
            userPhotoCache.set(cleanName, remotePhoto);

            if (options.broadcast !== false && options.winnerToken) {
              publishRouletteLiveState({
                type: 'winner',
                winner: {
                  token: options.winnerToken,
                  name,
                  photoUrl: remotePhoto,
                  entries: Array.isArray(options.sourceEntries) ? options.sourceEntries.slice() : getWheelEntries(),
                  finalRotation: Number.isFinite(options.finalRotation) ? options.finalRotation : currentRotation
                }
              });
            }
          }
        }).catch(() => {});
      }
      
      winnerOverlay.classList.add('show');
      if (!(alreadySameWinner && options.quietIfSame)) {
        playSound('win');
        createConfetti();
      }

      if (options.broadcast !== false && options.winnerToken) {
        lastHandledLiveWinnerToken = options.winnerToken;
        const winnerStatePayload = {
          type: 'winner',
          isSpinning: false,
          spinStartedAtMs: 0,
          winner: {
            token: options.winnerToken,
            name,
            photoUrl: winnerPhoto.src,
            entries: Array.isArray(options.sourceEntries) ? options.sourceEntries.slice() : getWheelEntries(),
            finalRotation: Number.isFinite(options.finalRotation) ? options.finalRotation : currentRotation
          }
        };
        if (options.nextRoundId) {
          winnerStatePayload.roundId = options.nextRoundId;
          winnerStatePayload.lastCompletedRoundId = options.completedRoundId || '';
        }
        publishRouletteLiveState(winnerStatePayload);
      }

      // Notify bot via Firebase y expirar todos los tickets de la ruleta recién terminada
      if (db && options.sideEffects !== false) {
        db.collection('notifications').add({
          type: 'roulette_winner',
          user: name,
          message: `¡${name} ha ganado la ruleta!`,
          timestamp: firebase.firestore.FieldValue.serverTimestamp()
        }).catch(err => {
          console.error('Error notifying bot of winner:', err);
        });

        expireRouletteRoundTickets(options.completedRoundId, name)
          .then(() => {
            // Re-sincronizar lista local para la siguiente ruleta (sin romper la rueda visible mientras el modal de ganador sigue abierto)
            rouletteRewardRequests = rawApprovedRewardDocs.filter(isRewardDocInActiveRound);
            rouletteParticipants = getParticipantsForActiveTab();
            renderParticipantsList();
          })
          .catch(err => {
            console.error('Error expirando tickets de la ruleta terminada:', err);
          });
      }
    }

    function createConfetti() {
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--roulette-accent-color').trim() || '#00e5ff';
      const colors = [accent, '#ffffff', '#00b0ff', '#ffeb3b', '#e91e63', '#76ff03', '#d500f9'];
      const shapes = ['circle', 'square', 'triangle'];
      
      for (let i = 0; i < 150; i++) {
        const p = document.createElement('div');
        p.className = 'particle';
        const size = Math.random() * 12 + 6;
        const shape = shapes[Math.floor(Math.random() * shapes.length)];
        
        p.style.width = size + 'px';
        p.style.height = size + 'px';
        p.style.backgroundColor = colors[Math.floor(Math.random() * colors.length)];
        p.style.left = '50%';
        p.style.top = '50%';
        
        if (shape === 'circle') p.style.borderRadius = '50%';
        else if (shape === 'triangle') {
          p.style.backgroundColor = 'transparent';
          p.style.width = '0';
          p.style.height = '0';
          p.style.borderLeft = (size/2) + 'px solid transparent';
          p.style.borderRight = (size/2) + 'px solid transparent';
          p.style.borderBottom = size + 'px solid ' + colors[Math.floor(Math.random() * colors.length)];
        }
        
        document.body.appendChild(p);
        
        const angle = Math.random() * Math.PI * 2;
        const velocity = Math.random() * 25 + 15;
        const vx = Math.cos(angle) * velocity;
        const vy = Math.sin(angle) * velocity;
        const gravity = 0.5;
        let x = 0;
        let y = 0;
        let curVy = vy;
        let opacity = 1;
        let rotation = Math.random() * 360;
        let rotationSpeed = (Math.random() - 0.5) * 20;
        
        function move() {
          x += vx;
          y += curVy;
          curVy += gravity;
          opacity -= 0.005;
          rotation += rotationSpeed;
          
          p.style.transform = `translate(calc(-50% + ${x}px), calc(-50% + ${y}px)) rotate(${rotation}deg)`;
          p.style.opacity = opacity;
          
          if (opacity > 0 && y < window.innerHeight) {
            requestAnimationFrame(move);
          } else {
            p.remove();
          }
        }
        requestAnimationFrame(move);
      }
      
      // Screen shake
      document.body.style.animation = 'none';
      if (shakeTimeout) clearTimeout(shakeTimeout);
      shakeTimeout = setTimeout(() => {
        document.body.style.animation = 'screen-shake 0.5s ease-out';
      }, 10);
    }

    // Add screen-shake keyframes to style
    const style = document.createElement('style');
    style.innerHTML = `
      @keyframes screen-shake {
        0% { transform: translate(0, 0); }
        10% { transform: translate(-10px, -10px); }
        20% { transform: translate(10px, 10px); }
        30% { transform: translate(-10px, 10px); }
        40% { transform: translate(10px, -10px); }
        50% { transform: translate(-10px, -10px); }
        60% { transform: translate(10px, 10px); }
        70% { transform: translate(-10px, 10px); }
        80% { transform: translate(10px, -10px); }
        90% { transform: translate(-5px, -5px); }
        100% { transform: translate(0, 0); }
      }
    `;
    document.head.appendChild(style);
    function showSpinAgainFeedback() {
      // Hallazgo 5: Cancelar cualquier restore pendiente del intento anterior
      if (spinAgainRestoreTimer) { clearTimeout(spinAgainRestoreTimer); spinAgainRestoreTimer = null; }

      playSound('tick');
      const title = document.getElementById('winner-title');
      const photo = document.getElementById('winner-photo');
      const nameEl = document.getElementById('winner-name');
      
      const oldTitle = title.dataset.defaultTitle || title.innerText;
      title.dataset.defaultTitle = oldTitle; // guardar el valor original una sola vez
      title.innerText = '\uD83C\uDFA1 \u00A1GIRA DE NUEVO!';
      title.style.color = 'var(--roulette-accent-color)';
      nameEl.innerText = 'Vuelve a tirar...';
      photo.style.display = 'none';
      
      winnerOverlay.classList.add('show');
      
      spinAgainRestoreTimer = setTimeout(() => {
        spinAgainRestoreTimer = null;
        winnerOverlay.classList.remove('show');
        if (spinAgainRestoreTimerNested) clearTimeout(spinAgainRestoreTimerNested);
        spinAgainRestoreTimerNested = setTimeout(() => {
          spinAgainRestoreTimerNested = null;
          // Solo restaurar si el ganador no sobrescribió el overlay
          if (!winnerOverlay.classList.contains('show')) {
            title.innerText = title.dataset.defaultTitle || oldTitle;
            title.style.color = '';
            photo.style.display = '';
          }
        }, 600);
      }, 1000);
    }

    function resetWinner(options = {}) {
      if (spinAgainRestoreTimer) { clearTimeout(spinAgainRestoreTimer); spinAgainRestoreTimer = null; }
      if (spinAgainRestoreTimerNested) { clearTimeout(spinAgainRestoreTimerNested); spinAgainRestoreTimerNested = null; }
      if (bounceTimeout1) { clearTimeout(bounceTimeout1); bounceTimeout1 = null; }
      if (bounceTimeout2) { clearTimeout(bounceTimeout2); bounceTimeout2 = null; }
      if (autoFollowTimeout) { clearTimeout(autoFollowTimeout); autoFollowTimeout = null; }
      winnerOverlay.classList.remove('show');
      liveSpinEntriesOverride = null;
      syncActiveRoundRewardRequests();
      if (options.broadcast !== false) {
        const closeToken = `close_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        lastHandledLiveCloseToken = closeToken;
        publishRouletteLiveState({
          type: 'idle',
          isSpinning: false,
          spinStartedAtMs: 0,
          closeToken,
          winner: null
        });
      }
    }

    (function initTheme() {
      const saved = safeStorage.getItem('rouletteTheme') || 'minimal';
      applyTheme(saved, { broadcast: false });
    })();
    if (obsLinkInput) obsLinkInput.value = getObsOverlayUrl();
    applyOverlayEnabled(safeStorage.getItem('rouletteOverlayEnabled') !== '0');
    updateConfig();

    btnAddName.addEventListener('click', addManualParticipant);
    inpAddName.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') addManualParticipant();
    });
    winnerOverlay.addEventListener('click', (e) => {
      if (e.target === winnerOverlay) resetWinner();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (winnerOverlay.classList.contains('show')) resetWinner();
        if (document.getElementById('config-modal').classList.contains('open')) closeConfigModal();
      }
    });
    wrapper.addEventListener('pointerdown', startDrag);
    wrapper.querySelectorAll('.resize-handle').forEach(handle => {
      handle.addEventListener('pointerdown', (evt) => startResize(evt, handle.dataset.resize));
    });
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', stopPointerInteraction);
    window.addEventListener('pointercancel', stopPointerInteraction);
    document.addEventListener('click', (event) => {
      if (!advancedSettingsAnchor) return;
      if (!advancedSettingsAnchor.contains(event.target)) {
        closeAdvancedSettings();
      }
    });

    window.addEventListener('resize', () => {
      applyWheelState();
      if (!isOverlayMode) {
        saveWheelState();
      }
    });

    subscribeToRequests();
    loadWheelState();
    setSourceTab('list');

    if (isOverlayMode) {
      const btn = document.getElementById('settings-btn');
      if (btn) btn.style.display = 'none';
      wrapper.querySelectorAll('.resize-handle').forEach(h => h.style.display = 'none');
    }

    // Receptor de eventos de mensajería (postMessage) para actualización en tiempo real desde el Dashboard
    window.addEventListener('message', function(event) {
        if (!event.data) return;
        if (event.data.action === 'triggerTestRoulette') {
            spinWheel();
        } else if (event.data.action === 'setRouletteTheme') {
            if (event.data.theme && THEMES[event.data.theme]) {
                applyTheme(event.data.theme, { broadcast: true });
            }
        } else if (event.data.action === 'resetRoulette') {
            excludedParticipants.clear();
            extraDuplicateCounts.clear();
            updateParticipants();
            resetWinner();
        } else if (event.data.action === 'updateConfig') {
            const data = event.data.payload || {};
            const root = document.documentElement;
            
            const showBg = data.rouletteShowCardBg !== undefined ? data.rouletteShowCardBg : true;
            const op = data.rouletteOpacity !== undefined ? data.rouletteOpacity : 0.2;
            const rad = data.rouletteRadius !== undefined ? data.rouletteRadius : 40;
            const bWidth = data.rouletteBorderWidth !== undefined ? data.rouletteBorderWidth : 1;
            const bColor = data.rouletteBorderColor || '#ffffff';
            const bOpacity = data.rouletteBorderOpacity !== undefined ? data.rouletteBorderOpacity : 20;
            const bStyle = data.rouletteBorderStyle || 'solid';
            const showShadow = data.rouletteShowShadow !== undefined ? data.rouletteShowShadow : true;
            
            const br = parseInt(bColor.substr(1,2), 16) || 255;
            const bgVal = parseInt(bColor.substr(3,2), 16) || 255;
            const bb = parseInt(bColor.substr(5,2), 16) || 255;
            const bOp = bOpacity / 100;
            
            root.style.setProperty('--roulette-bg-opacity', op);
            root.style.setProperty('--roulette-border-radius', rad + 'px');
            root.style.setProperty('--roulette-border-width', bWidth + 'px');
            root.style.setProperty('--roulette-border-style', bStyle);
            root.style.setProperty('--roulette-border-color', `rgba(${br},${bgVal},${bb},${bOp})`);
            
            if (!showShadow) {
              root.style.setProperty('--roulette-box-shadow', 'none');
            } else {
              root.style.setProperty('--roulette-box-shadow', '0 0 100px rgba(var(--roulette-accent-rgb, 0, 229, 255), 0.4), inset 0 0 40px rgba(255,255,255,0.05)');
            }
            
            const winnerOverlay = document.getElementById('winner-overlay');
            if (winnerOverlay) {
              if (!showBg) {
                winnerOverlay.classList.add('no-card-bg');
              } else {
                winnerOverlay.classList.remove('no-card-bg');
              }
            }
        } else if (event.data.action === 'roulette_overlay_toggle_remote') {
            if (typeof applyOverlayEnabled === 'function') {
                applyOverlayEnabled(event.data.enabled, { broadcast: false });
            }
        } else if (event.data.action === 'setWheelPosition') {
            const data = event.data || {};
            if (Number.isFinite(data.yPercent)) {
                wheelState.yPercent = Math.max(-100, Math.min(100, data.yPercent));
            }
            if (Number.isFinite(data.xPercent)) {
                wheelState.xPercent = Math.max(-100, Math.min(100, data.xPercent));
            }
            if (Number.isFinite(data.size)) {
                wheelState.size = Math.max(getMinWheelSize(), Math.min(getMaxWheelSize(), data.size));
            }
            applyWheelState();
            saveWheelState();
            notifyWheelStateToDashboard();
        } else if (event.data.action === 'getWheelState') {
            notifyWheelStateToDashboard();
        }
    });


