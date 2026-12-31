
// Sincronización global de temas entre pestañas/ventanas
    window.addEventListener('focus', function() {
      // Cuando la ventana recibe foco, verificar si hay cambios de tema
      if (typeof window.applyTheme === 'function') {
        window.applyTheme();
      }
      if (typeof window.updateActiveStates === 'function') {
        window.updateActiveStates();
      }
    });

// Sistema de temas sincronizado
    (function() {
      // Función para aplicar tema
      function applyTheme() {
        const savedTheme = localStorage.getItem('selectedTheme') || 'light';
        const savedColor = localStorage.getItem('selectedColor') || 'default';
        const savedTransparency = parseInt(localStorage.getItem('themeTransparency') || '0');
        
        // Limpiar clases anteriores
        document.body.classList.remove('dark-theme');
        document.body.classList.remove('theme-blue', 'theme-green', 'theme-purple', 'theme-red', 'theme-pink', 'theme-magenta', 'theme-cyan', 'theme-orange');
        document.documentElement.removeAttribute('data-theme');
        
        // Aplicar tema
        if (savedTheme === 'dark') {
          document.body.classList.add('dark-theme');
          document.documentElement.setAttribute('data-theme', 'dark');
        }
        
        // Aplicar color de acento
        if (savedColor !== 'default') {
          document.body.classList.add(`theme-${savedColor}`);
        }

        // Aplicar transparencia
        const isDark = savedTheme === 'dark';
        const baseAlpha = isDark ? 0.88 : 0.96;
        const minAlpha = 0.2;
        const currentAlpha = baseAlpha - (savedTransparency / 100) * (baseAlpha - minAlpha);
        document.documentElement.style.setProperty('--card-bg-alpha', currentAlpha);
      }
      
      // Aplicar tema al cargar
      applyTheme();
      
      // Escuchar cambios en localStorage desde otras páginas
      window.addEventListener('storage', function(e) {
        if (e.key === 'selectedTheme' || e.key === 'selectedColor') {
          applyTheme();
          // Actualizar estados del modal si está abierto
          if (typeof updateActiveStates === 'function') {
            updateActiveStates();
          }
        }
      });
      
      // Hacer la función global para uso en el modal
      window.applyTheme = applyTheme;
    })();

    // Manejo del modal de tema
    document.addEventListener('DOMContentLoaded', function() {
      const themeBtn = document.getElementById('theme-btn');
      const themeModal = document.getElementById('theme-modal');
      const modalCloseBtn = themeModal.querySelector('.modal-close-btn');
      const themeCloseBtn = document.getElementById('theme-close');
      const themeResetBtn = document.getElementById('theme-reset');
      const themeOptions = document.querySelectorAll('.theme-option');
      const themeColors = document.querySelectorAll('.theme-color');
      const themeShapes = document.querySelectorAll('.theme-shape');
      const themeParticles = document.getElementById('theme-particles');
      const themeTransparency = document.getElementById('theme-transparency');

      // Abrir modal de temas (anclado de forma segura en la cabecera sin teletransportarse con backdrop-filter)
      (function setupThemeBtn() {
        if (!themeBtn) return;

        // Limpiar cualquier posición guardada corrupta de versiones anteriores
        try {
          localStorage.removeItem(`widget_btn_pos:${location.pathname}:theme-btn`);
        } catch (_) {}
        themeBtn.style.position = '';
        themeBtn.style.left = '';
        themeBtn.style.top = '';
        themeBtn.style.marginLeft = '';
        themeBtn.style.zIndex = '';
        themeBtn.style.cursor = 'pointer';

        themeBtn.addEventListener('click', function(e) {
          themeModal.hidden = false;
          updateActiveStates();
          e.stopPropagation();
        });
      })();

      // Lógica de Acordeón
      const accordionHeaders = themeModal.querySelectorAll('.accordion-header');
      accordionHeaders.forEach(header => {
        header.addEventListener('click', () => {
          const item = header.parentElement;
          const isActive = item.classList.contains('active');

          // Cerrar otros items
          themeModal.querySelectorAll('.accordion-item').forEach(otherItem => {
            if (otherItem !== item) {
              otherItem.classList.remove('active');
            }
          });

          // Alternar item actual
          if (!isActive) {
            item.classList.add('active');
          } else {
             item.classList.remove('active');
          }
        });
      });

      // Cerrar modal
      function closeModal() {
        themeModal.hidden = true;
      }

      modalCloseBtn.addEventListener('click', closeModal);
      themeCloseBtn?.addEventListener('click', closeModal);
      themeModal.addEventListener('click', function(e) {
        if (e.target === themeModal) closeModal();
      });

      // Actualizar estados activos
      function updateActiveStates() {
        const currentTheme = localStorage.getItem('selectedTheme') || 'light';
        const currentColor = localStorage.getItem('selectedColor') || 'default';
        const currentShape = localStorage.getItem('selectedShape') || 'orb';
        const currentParticles = localStorage.getItem('particleCount') || '800';
        const currentTransparency = localStorage.getItem('themeTransparency') || '0';

        themeOptions.forEach(option => {
          option.classList.toggle('active', option.dataset.theme === currentTheme);
        });

        themeColors.forEach(color => {
          color.classList.toggle('active', color.dataset.color === currentColor);
        });

        themeShapes.forEach(shape => {
          shape.classList.toggle('active', shape.dataset.shape === currentShape);
        });
        
        if (themeParticles) {
          themeParticles.value = currentParticles;
        }

        if (themeTransparency) {
          themeTransparency.value = currentTransparency;
        }
      }
      
      // Hacer la función global
      window.updateActiveStates = updateActiveStates;

      // Cambiar tema
      themeOptions.forEach(option => {
        option.addEventListener('click', function() {
          const theme = this.dataset.theme;
          
          // Guardar en localStorage
          localStorage.setItem('selectedTheme', theme);
          
          // Aplicar tema usando la función global
          window.applyTheme();
          
          // Actualizar estados
          updateActiveStates();
          
          // Disparar evento personalizado para sincronización
          window.dispatchEvent(new CustomEvent('themeChanged', { 
            detail: { theme, color: localStorage.getItem('selectedColor') || 'default' }
          }));
        });
      });

      // Cambiar color
      themeColors.forEach(color => {
        color.addEventListener('click', function() {
          const colorName = this.dataset.color;
          
          // Guardar en localStorage
          localStorage.setItem('selectedColor', colorName);
          
          // Aplicar tema usando la función global
          window.applyTheme();
          
          // Actualizar estados
          updateActiveStates();
          
          // Disparar evento personalizado para sincronización
          window.dispatchEvent(new CustomEvent('themeChanged', { 
            detail: { theme: localStorage.getItem('selectedTheme') || 'light', color: colorName }
          }));
        });
      });

      // Cambiar forma del fondo
      themeShapes.forEach(shape => {
        shape.addEventListener('click', () => {
          const shapeName = shape.dataset.shape;
          localStorage.setItem('selectedShape', shapeName);
          updateActiveStates();
          window.dispatchEvent(new CustomEvent('shapeChanged', { detail: { shape: shapeName } }));
        });
      });

      // Cambiar cantidad de partículas
      themeParticles?.addEventListener('input', function() {
        localStorage.setItem('particleCount', this.value);
        if (typeof window.updateParticleSystem === 'function') {
           window.updateParticleSystem();
        }
      });

      // Control de transparencia
      themeTransparency?.addEventListener('input', (e) => {
        const val = e.target.value;
        localStorage.setItem('themeTransparency', val);
        window.applyTheme();
        
        window.dispatchEvent(new CustomEvent('themeChanged', { 
          detail: { 
            theme: localStorage.getItem('selectedTheme') || 'light', 
            color: localStorage.getItem('selectedColor') || 'default',
            transparency: val
          }
        }));
      });

      // Interacción visual durante ajuste de transparencia
      const startTransparencyInteraction = () => {
        themeModal.classList.add('interacting-transparency');
      };
      
      const endTransparencyInteraction = () => {
        themeModal.classList.remove('interacting-transparency');
      };

      themeTransparency?.addEventListener('mousedown', startTransparencyInteraction);
      themeTransparency?.addEventListener('touchstart', startTransparencyInteraction);
      
      themeTransparency?.addEventListener('mouseup', endTransparencyInteraction);
      themeTransparency?.addEventListener('touchend', endTransparencyInteraction);
      themeTransparency?.addEventListener('mouseleave', endTransparencyInteraction);

      themeParticles?.addEventListener('mousedown', startTransparencyInteraction);
      themeParticles?.addEventListener('touchstart', startTransparencyInteraction);
      
      themeParticles?.addEventListener('mouseup', endTransparencyInteraction);
      themeParticles?.addEventListener('touchend', endTransparencyInteraction);
      themeParticles?.addEventListener('mouseleave', endTransparencyInteraction);

      // Restablecer tema
      themeResetBtn?.addEventListener('click', function() {
        localStorage.removeItem('selectedTheme');
        localStorage.removeItem('selectedColor');
        localStorage.removeItem('selectedShape');
        localStorage.removeItem('themeTransparency');
        
        // Aplicar tema usando la función global
        window.applyTheme();
        
        // Actualizar estados
        updateActiveStates();
        
        // Resetear forma
        window.dispatchEvent(new CustomEvent('shapeChanged', { 
          detail: { shape: 'orb' } 
        }));

        // Disparar evento personalizado para sincronización
        window.dispatchEvent(new CustomEvent('themeChanged', { 
          detail: { theme: 'light', color: 'default', transparency: '0' }
        }));
      });

      // Cerrar con Escape
      document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape' && !themeModal.hidden) {
          closeModal();
        }
      });
    });

    (function () {
      function getLocalDateKey(ts) {
        const d = ts ? new Date(ts) : new Date();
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
          const dd = String(d.getDate()).padStart(2, '0');
          return `${y}-${m}-${dd}`;
        }
      }

      // Inicializa Firebase si aún no está (prioriza configuración dinámica del perfil activo)
      const firebaseConfig = (typeof window !== 'undefined' && (window.ZERO_FM_FIREBASE || window.firebaseConfig)) || {
        apiKey: "AIzaSyA6c3EaIvuPEfM6sTV0YHqCBHuz35ZmNIU",
        authDomain: "zero-strom-web.firebaseapp.com",
        projectId: "zero-strom-web",
        storageBucket: "zero-strom-web.firebasestorage.app",
        messagingSenderId: "758369466349",
        appId: "1:758369466349:web:f2ced362a5a049c70b59e4"
      };

      let db = null;
      let liveCodeRequired = false;
      let authReadyPromise = Promise.resolve(true);
      try {
        if (typeof firebase !== 'undefined' && firebase.apps) {
          if (!firebase.apps.length) {
            firebase.initializeApp(firebaseConfig);
          }
          db = firebase.firestore();
          
          // Autenticación anónima para permitir reglas basadas en usuarios no registrados
          if (firebase.auth) {
            authReadyPromise = new Promise((resolve) => {
              firebase.auth().onAuthStateChanged((user) => {
                if (user) return resolve(true);
                firebase.auth().signInAnonymously().catch((err) => {
                  console.error('Error al autenticar anónimamente:', err);
                });
              });
            });
          }
        } else {
           console.warn('Firebase SDK not loaded - Offline mode');
        }
      } catch (e) {
        console.error('Error initializing Firebase:', e);
      }

      // Listener para el banner de mantenimiento (maintenanceMessage en system/status)
      if (db) {
        db.collection('system').doc('status').onSnapshot((doc) => {
          const data = doc.exists ? (doc.data() || {}) : {};
          const maintenanceMsg = String(data.maintenanceMessage || '').trim();
          const banner = document.getElementById('maintenance-banner');
          const bannerText = document.getElementById('maintenance-banner-text');
          if (banner) {
            if (maintenanceMsg) {
              if (bannerText) bannerText.textContent = maintenanceMsg;
              banner.hidden = false;
              banner.style.display = 'flex';
            } else {
              banner.hidden = true;
              banner.style.display = 'none';
            }
          }
        }, (err) => {
          console.warn('Error en listener de mantenimiento:', err);
        });
      }

      const form = document.getElementById('formulario');
      const usuarioInput = document.getElementById('usuario');
      const usuarioSelect = document.getElementById('usuario-registrado');

      // Cargar lista de usuarios registrados (con caché local de 30 min para no quemar cuota en recargas)
      function populateUserSelectOptions(sortedUsers) {
        if (!usuarioSelect) return;
        usuarioSelect.innerHTML = '<option value="">Selecciona un usuario</option>';
        sortedUsers.forEach(u => {
          const opt = document.createElement('option');
          opt.value = u;
          opt.textContent = u;
          usuarioSelect.appendChild(opt);
        });
      }

      async function loadUserList() {
        if (!usuarioSelect) return;
        const userMap = new Map();
        const addUserName = (raw) => {
          const clean = String(raw || '').trim().replace(/^@/, '');
          if (!clean || clean.length < 2) return;
          const low = clean.toLowerCase();
          if (low === 'usuario' || low === 'test' || low === 'prueba' || low === 'undefined' || low === 'null') return;
          if (!userMap.has(low)) userMap.set(low, clean);
        };

        // 1. Mostrar inmediatamente usuarios conocidos en localStorage (0 lecturas, sin race condition)
        try {
          const localUsers = await collectRegisteredUsers();
          localUsers.forEach(addUserName);
          if (userMap.size > 0) {
            const immediateSorted = Array.from(userMap.values()).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
            populateUserSelectOptions(immediateSorted);
          }
        } catch (_) {}

        if (!db) return;
        const cacheKey = `zerofm_userlist_cache_v2_${firebaseConfig.projectId || 'default'}`;
        const CACHE_TTL_MS = 30 * 60 * 1000;
        try {
          const rawCache = localStorage.getItem(cacheKey);
          if (rawCache) {
            const parsed = JSON.parse(rawCache);
            if (parsed && Array.isArray(parsed.users) && parsed.users.length > 0 && (Date.now() - Number(parsed.ts || 0)) < CACHE_TTL_MS) {
              parsed.users.forEach(addUserName);
              const cachedSorted = Array.from(userMap.values()).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
              populateUserSelectOptions(cachedSorted);
              return;
            }
          }
        } catch (_) {}

        try {
          // 2. Leer SOLO 1 documento (globalStats/userTotals) en lugar de escanear toda la colección userStats + users
          let loadedFromTotals = false;
          try {
            const totalsDoc = await db.collection('globalStats').doc('userTotals').get();
            if (totalsDoc.exists) {
              const totals = (totalsDoc.data() && totalsDoc.data().totals) || {};
              Object.keys(totals).forEach(addUserName);
              loadedFromTotals = Object.keys(totals).length > 0;
            }
          } catch (_) {}

          // Fallback acotado (máx 100 docs por puntos) solo si userTotals aún no existe
          if (!loadedFromTotals) {
            const topSnap = await db.collection('userStats').orderBy('totalPoints', 'desc').limit(100).get();
            topSnap.forEach(doc => {
              const d = doc.data() || {};
              addUserName(d.displayName || doc.id);
            });
          }

          const sortedUsers = Array.from(userMap.values()).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
          populateUserSelectOptions(sortedUsers);
          try {
            localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), users: sortedUsers.slice(0, 500) }));
          } catch (_) {}
        } catch (e) {
          console.error("Error al cargar lista de usuarios:", e);
        }
      }

      // Sincronizar dropdown con input
      if (usuarioSelect && usuarioInput) {
        usuarioSelect.addEventListener('change', () => {
          if (usuarioSelect.value) {
            usuarioInput.value = usuarioSelect.value;
          }
        });
      }

      loadUserList();

      async function fetchLiveCodeStatus() {
        try {
          if (!db) return { required: false, code: '' };
          const st = await db.collection('system').doc('status').get();
          const d = st && st.exists ? (st.data() || {}) : {};
          const code = String(d.liveCode || '').trim();
          liveCodeRequired = code.length >= 4;
          return { required: liveCodeRequired, code };
        } catch (_) {
          return { required: false, code: '' };
        }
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

      async function getAuthTokenForRest() {
        if (firebase?.auth) {
          if (!firebase.auth().currentUser) {
            const ok = await Promise.race([
              authReadyPromise,
              new Promise((resolve) => setTimeout(() => resolve(false), 6000))
            ]);
            if (!ok || !firebase.auth().currentUser) {
              throw new Error('AUTH_TOKEN_UNAVAILABLE');
            }
          }
          return firebase.auth().currentUser.getIdToken();
        }
        throw new Error('AUTH_NOT_AVAILABLE');
      }

      async function commitFirestoreWritesViaRest(writes) {
        const token = await getAuthTokenForRest();
        const url = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents:commit`;
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({ writes })
        });
        if (!res.ok) {
          const text = await res.text();
          throw new Error(`REST_COMMIT_FAILED:${res.status}:${text}`);
        }
        return res.json().catch(() => ({}));
      }

      async function addSolicitudViaRest(payload) {
        const docId = `web_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const name = `projects/${firebaseConfig.projectId}/databases/(default)/documents/solicitudes/${docId}`;
        const fields = { ...payload };
        delete fields.ts;
        await commitFirestoreWritesViaRest([
          {
            update: {
              name,
              fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, toFirestoreValue(v)]))
            },
            updateTransforms: [
              { fieldPath: 'ts', setToServerValue: 'REQUEST_TIME' }
            ]
          }
        ]);
        return docId;
      }

      async function upsertUserViaRest(usuario) {
        const name = `projects/${firebaseConfig.projectId}/databases/(default)/documents/users/${String(usuario || '').trim().toLowerCase()}`;
        await commitFirestoreWritesViaRest([
          {
            update: {
              name,
              fields: {
                name: { stringValue: usuario }
              }
            }
          }
        ]);
      }

      // Poblar lista de usuarios registrados desde localStorage y Firestore
      async function collectRegisteredUsers() {
        const set = new Set();
        
        // 1. Obtener desde localStorage (sincrono)
        try {
          const byDay = JSON.parse(localStorage.getItem('solicitudes_by_day') || '{}');
          Object.values(byDay).forEach(arr => (arr || []).forEach(it => {
            const original = String(it.usuario || '').trim().replace(/^@/, '');
            if (original) set.add(original);
          }));
          const legacy = JSON.parse(localStorage.getItem('solicitudes') || '[]');
          (legacy || []).forEach(it => {
            const original = String(it.usuario || '').trim().replace(/^@/, '');
            if (original) set.add(original);
          });
        } catch (e) {}
        
        const arr = Array.from(set);
        arr.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
        return arr;
      }

      async function populateRegisteredUsers() {
        if (!usuarioSelect) return;
        const users = await collectRegisteredUsers();
        usuarioSelect.innerHTML = '<option value="">Selecciona un usuario</option>' +
          users.map(u => `<option value="${escapeHTML(u)}">@${escapeHTML(u)}</option>`).join('');
      }

      // loadUserList() ya sincroniza localStorage + globalStats/userTotals en un solo flujo sin sobrescribir el dropdown.

      // Utility: Fetch with Timeout
      async function fetchWithTimeout(resource, options = {}) {
        const { timeout = 5000 } = options;
        const controller = new AbortController();
        const id = setTimeout(() => controller.abort(), timeout);
        const response = await fetch(resource, {
          ...options,
          signal: controller.signal
        });
        clearTimeout(id);
        return response;
      }

      // Cargar el último usuario utilizado
      const lastUser = localStorage.getItem('currentUser');
      if (lastUser) {
        const usuarioEl = document.getElementById('usuario');
        if (usuarioEl) {
          usuarioEl.value = lastUser;
          // Actualizar indicador de puntos para el usuario cargado
          // Se difiere la actualización para asegurar que las funciones de gamificación estén disponibles
          setTimeout(function() {
            if (typeof updatePointsIndicator === 'function') {
              try { updatePointsIndicator(); } catch (e) {}
            }
          }, 0);
        }
      }

      // Actualizar indicador de puntos en vivo (caché local inmediato + consulta fresca 1 doc en Firestore con debounce)
      let _ptsFetchTimer = null;
      const _cloudPtsCache = new Map();
      function updatePointsIndicator() {
        const usuarioEl = document.getElementById('usuario');
        const usuarioText = (usuarioEl && usuarioEl.value || '').trim().replace(/^@/, '');
        const usuarioSel = (usuarioSelect?.value || '').trim().replace(/^@/, '');
        const usuario = usuarioText || usuarioSel;

        const pointsIndicator = document.getElementById('user-points-indicator');
        const pointsValue = document.getElementById('header-points');
        if (!pointsIndicator || !pointsValue) return;

        if (!usuario) {
          pointsIndicator.style.display = 'none';
          return;
        }

        const normKey = usuario.toLowerCase();
        const cached = _cloudPtsCache.get(normKey);
        if (cached && (Date.now() - cached.ts) < 30000) {
          pointsValue.textContent = cached.points.toLocaleString('es-MX');
          pointsIndicator.style.display = 'flex';
          return;
        }

        // Mostrar valor local al instante mientras se consulta el saldo real en Firestore
        try {
          const localData = typeof getGamificationData === 'function' ? getGamificationData(usuario) : null;
          if (localData && typeof localData.points === 'number') {
            pointsValue.textContent = Math.max(0, Math.floor(localData.points)).toLocaleString('es-MX');
            pointsIndicator.style.display = 'flex';
          }
        } catch (_) {}

        if (!db) return;
        clearTimeout(_ptsFetchTimer);
        _ptsFetchTimer = setTimeout(async () => {
          try {
            const snap = await db.collection('userStats').doc(normKey).get();
            const pts = snap.exists ? Math.max(0, Math.floor(Number((snap.data() || {}).totalPoints || 0))) : 0;
            _cloudPtsCache.set(normKey, { ts: Date.now(), points: pts });
            const activeUserNow = ((usuarioEl && usuarioEl.value) || (usuarioSelect && usuarioSelect.value) || '').trim().replace(/^@/, '').toLowerCase();
            if (activeUserNow === normKey) {
              pointsValue.textContent = pts.toLocaleString('es-MX');
              pointsIndicator.style.display = 'flex';
            }
          } catch (_) {}
        }, 350);
      }

      // Función para limpiar el formulario y los metadatos de forma segura
      function resetFormAndMetadata() {
        if (form) form.reset();
        // Limpiar campos manualmente por si el reset no basta
        const cEl = document.getElementById('cancion');
        const aEl = document.getElementById('artista');
        const lEl = document.getElementById('link');
        if (cEl) cEl.value = '';
        if (aEl) aEl.value = '';
        if (lEl) {
          lEl.value = '';
          lEl.setCustomValidity('');
          lEl.removeAttribute('aria-invalid');
        }
        const errEl = document.getElementById('link-error');
        if (errEl) {
          errEl.textContent = '';
          errEl.style.display = 'none';
        }
        
        lastExtractedUrl = '';
        autoFilledData = { title: '', artist: '', appleMusicId: '', cover: '', genre: '' };
        console.log('🧹 Formulario y metadatos reseteados por completo');
      }

      // Asegurar que el formulario esté limpio al cargar (especialmente al volver con el botón atrás)
      window.addEventListener('pageshow', (event) => {
        // event.persisted es true si viene del BFCache
        resetFormAndMetadata();
      });

      // VALIDACIÓN DE ENLACES: Solo YouTube o Apple Music
      const INVALID_LINK_MSG = 'Solo se aceptan enlaces de YouTube o Apple Music.';

      function parseAllowedMusicLink(rawUrl) {
        const value = String(rawUrl || '').trim();
        if (!value) return null;
        try {
          const parsed = new URL(value);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
          const host = parsed.hostname.toLowerCase();
          if (
            host === 'youtube.com' ||
            host.endsWith('.youtube.com') ||
            host === 'youtu.be' ||
            host.endsWith('.youtu.be')
          ) {
            return { provider: 'youtube', url: parsed.href, parsed };
          }
          if (host === 'music.apple.com' || host.endsWith('.music.apple.com')) {
            return { provider: 'apple_music', url: parsed.href, parsed };
          }
        } catch (_) {
          return null;
        }
        return null;
      }

      function isAllowedMusicLink(rawUrl) {
        return Boolean(parseAllowedMusicLink(rawUrl));
      }

      function extractAppleMusicIdFromUrl(urlObj) {
        if (!urlObj) return null;
        const trackParam = urlObj.searchParams.get('i');
        if (trackParam && /^\d+$/.test(trackParam)) {
          return { id: trackParam, kind: 'track' };
        }
        const songMatch = urlObj.pathname.match(/\/(?:song|music-video)\/(?:[^/]+\/)?(\d+)(?:\/|$)/i);
        if (songMatch) {
          return { id: songMatch[1], kind: 'track' };
        }
        const albumMatch = urlObj.pathname.match(/\/album\/(?:[^/]+\/)?(\d+)(?:\/|$)/i);
        if (albumMatch) {
          return { id: albumMatch[1], kind: 'album' };
        }
        return null;
      }

      // INTELIGENCIA: Autocompletar desde Link (YouTube o Apple Music)
      async function extractMetadata(url) {
        const linkInfo = parseAllowedMusicLink(url);
        if (!linkInfo) return null;

        if (linkInfo.provider === 'apple_music') {
          try {
            const idInfo = extractAppleMusicIdFromUrl(linkInfo.parsed);
            if (!idInfo) return null;
            const lookupUrl = `https://itunes.apple.com/lookup?id=${encodeURIComponent(idInfo.id)}${idInfo.kind === 'album' ? '&entity=song&limit=2' : ''}`;
            const resp = await fetchWithTimeout(lookupUrl, { timeout: 4000 });
            const data = await resp.json();
            const results = Array.isArray(data?.results) ? data.results : [];
            const track = results.find((r) => r && (r.wrapperType === 'track' || r.trackName)) || results[0];
            if (track && (track.trackName || track.collectionName)) {
              return {
                title: (track.trackName || track.collectionName || '').trim(),
                artist: (track.artistName || '').trim(),
                appleMusicId: track.trackId ? String(track.trackId) : '',
                cover: track.artworkUrl100 ? String(track.artworkUrl100).replace('100x100', '1200x1200') : '',
                genre: track.primaryGenreName || ''
              };
            }
          } catch (e) {
            console.warn('No se pudieron obtener metadatos del link de Apple Music:', e);
          }
          return null;
        }

        try {
          console.log('🔍 Intentando extraer metadatos del link:', linkInfo.url);
          const resp = await fetchWithTimeout(`https://noembed.com/embed?url=${encodeURIComponent(linkInfo.url)}`, { timeout: 4000 });
          const data = await resp.json();
          if (data.title) {
            let title = data.title;
            let artist = data.author_name || '';
            if (title.includes(' - ')) {
              const parts = title.split(' - ');
              if (artist && parts[0].toLowerCase().includes(artist.toLowerCase().split(' ')[0])) {
                artist = parts[0].trim();
                title = parts[1].trim();
              } else {
                artist = parts[0].trim();
                title = parts[1].trim();
              }
            }
            title = title.replace(/\(Official Video\)/gi, '')
                         .replace(/\[Official Video\]/gi, '')
                         .replace(/\(Official Music Video\)/gi, '')
                         .replace(/\[Official Music Video\]/gi, '')
                         .replace(/\(Official Audio\)/gi, '')
                         .replace(/\[Official Audio\]/gi, '')
                         .replace(/\(Video Oficial\)/gi, '')
                         .replace(/\[Video Oficial\]/gi, '')
                         .replace(/\(Lyric Video\)/gi, '')
                         .replace(/\[Lyric Video\]/gi, '')
                         .replace(/\(Lyrics\)/gi, '')
                         .replace(/\[Lyrics\]/gi, '')
                         .replace(/\(Audio\)/gi, '')
                         .replace(/\[Audio\]/gi, '')
                         .replace(/\[HQ\]/gi, '')
                         .replace(/\(HQ\)/gi, '')
                         .replace(/\[4K\]/gi, '')
                         .replace(/\(4K\)/gi, '')
                         .replace(/\[HD\]/gi, '')
                         .replace(/\(HD\)/gi, '')
                         .replace(/\(Live\)/gi, '')
                         .replace(/\[Live\]/gi, '')
                         .trim();
            return { title, artist };
          }
        } catch (e) {
          console.warn('No se pudieron obtener metadatos del link:', e);
        }
        return null;
      }

      const linkInput = document.getElementById('link');
      const linkErrorEl = document.getElementById('link-error');
      let lastExtractedUrl = '';
      let autoFilledData = { title: '', artist: '', appleMusicId: '', cover: '', genre: '' };

      function setLinkValidationError(message) {
        if (linkInput) {
          linkInput.setCustomValidity(message || '');
          if (message) {
            linkInput.setAttribute('aria-invalid', 'true');
          } else {
            linkInput.removeAttribute('aria-invalid');
          }
        }
        if (linkErrorEl) {
          linkErrorEl.textContent = message || '';
          linkErrorEl.style.display = message ? 'block' : 'none';
        }
      }

      if (linkInput) {
        linkInput.addEventListener('input', () => {
          setLinkValidationError('');
        });

        linkInput.addEventListener('blur', async () => {
          const url = linkInput.value.trim();
          const cancionEl = document.getElementById('cancion');
          const artistaEl = document.getElementById('artista');
          if (!url) {
            lastExtractedUrl = '';
            autoFilledData = { title: '', artist: '', appleMusicId: '', cover: '', genre: '' };
            setLinkValidationError('');
            return;
          }
          if (!isAllowedMusicLink(url)) {
            lastExtractedUrl = '';
            autoFilledData = { title: '', artist: '', appleMusicId: '', cover: '', genre: '' };
            setLinkValidationError(INVALID_LINK_MSG);
            return;
          }
          setLinkValidationError('');
          if (url && url !== lastExtractedUrl) {
            // Limpiar campos mientras se extrae para evitar confusión con datos anteriores
            if (cancionEl && (!cancionEl.value || cancionEl.value === autoFilledData.title)) cancionEl.value = 'Cargando...';
            if (artistaEl && (!artistaEl.value || artistaEl.value === autoFilledData.artist)) artistaEl.value = 'Cargando...';
            
            const meta = await extractMetadata(url);
            if (meta) {
              lastExtractedUrl = url;
              autoFilledData = {
                title: meta.title || '',
                artist: meta.artist || '',
                appleMusicId: meta.appleMusicId || '',
                cover: meta.cover || '',
                genre: meta.genre || ''
              };
              
              // Si los campos están vacíos o tienen lo que autocompletamos antes (o el "Cargando..."), los actualizamos
              if (cancionEl && (cancionEl.value === 'Cargando...' || !cancionEl.value || cancionEl.value === autoFilledData.title)) {
                cancionEl.value = meta.title;
              }
              if (artistaEl && (artistaEl.value === 'Cargando...' || !artistaEl.value || artistaEl.value === autoFilledData.artist)) {
                artistaEl.value = meta.artist;
              }
            } else {
              // Si falla la extracción, limpiar el "Cargando..."
              if (cancionEl && cancionEl.value === 'Cargando...') cancionEl.value = '';
              if (artistaEl && artistaEl.value === 'Cargando...') artistaEl.value = '';
            }
          }
        });
      }

      // Event listeners para actualizar puntos
      document.getElementById('usuario')?.addEventListener('input', updatePointsIndicator);
      usuarioSelect?.addEventListener('change', updatePointsIndicator);

      // Flags globales para evitar doble registro y doble ejecución
      window.__FORM_SUBMIT_HANDLER_ADDED__ = window.__FORM_SUBMIT_HANDLER_ADDED__ || false;
      window.__FORM_SUBMITTED__ = window.__FORM_SUBMITTED__ || false;

      // Handler de envío (localStorage + Firestore)
      if (form && !window.__FORM_SUBMIT_HANDLER_ADDED__) {
        window.__FORM_SUBMIT_HANDLER_ADDED__ = true;

        form.addEventListener('submit', async function (e) {
          e.preventDefault();

          // Si ya se procesó una vez (por duplicidad), no volver a validar ni alertar
          if (window.__FORM_SUBMITTED__) return;
          window.__FORM_SUBMITTED__ = true;

          const btn = form.querySelector('button[type="submit"]');
          const originalBtnText = btn ? btn.textContent : 'Enviar solicitud';
          if (btn) {
            btn.disabled = true;
            btn.textContent = 'Enviando...';
          }

          const usuarioEl = document.getElementById('usuario');
          const cancionEl = document.getElementById('cancion');
          const artistaEl = document.getElementById('artista');
          const linkEl = document.getElementById('link');

          const usuarioText = (usuarioEl.value || '').trim().replace(/^@/, '');
          const usuarioSel = (usuarioSelect?.value || '').trim().replace(/^@/, '');
          const usuario = usuarioText || usuarioSel;

          const cancion = (cancionEl.value || '').trim();
          const artista = (artistaEl.value || '').trim();
          const link = (linkEl.value || '').trim();

          // Validar que el enlace (si se proporciona) sea únicamente de YouTube o Apple Music
          if (link && !isAllowedMusicLink(link)) {
            setLinkValidationError(INVALID_LINK_MSG);
            if (linkEl) linkEl.focus();
            alert(INVALID_LINK_MSG);
            window.__FORM_SUBMITTED__ = false;
            if (btn) {
              btn.disabled = false;
              btn.textContent = originalBtnText;
            }
            return;
          }
          setLinkValidationError('');

          // Si no hay cancion/artista pero hay link, intentar extraer antes de validar
          // Si hay link, intentar extraer metadatos para asegurar que finalCancion/finalArtista son correctos
          let finalCancion = cancion;
          let finalArtista = artista; 

          if (link) {
             // Si el link cambió respecto al último blur o si no tenemos datos, extraemos
             if (link !== lastExtractedUrl || !finalCancion || !finalArtista) {
               const meta = await extractMetadata(link);
               if (meta) {
                 // Si el título actual coincide con el "Cargando..." o el autoFilledData viejo, actualizar
                 if (!finalCancion || finalCancion === autoFilledData.title || finalCancion === 'Cargando...') finalCancion = meta.title;
                 if (!finalArtista || finalArtista === autoFilledData.artist || finalArtista === 'Cargando...') finalArtista = meta.artist;
                 
                 lastExtractedUrl = link;
                 autoFilledData = {
                   title: meta.title || '',
                   artist: meta.artist || '',
                   appleMusicId: meta.appleMusicId || '',
                   cover: meta.cover || '',
                   genre: meta.genre || ''
                 };
               }
             }
          }

          // Bloquear códigos de vinculación ZR-XXXX y comandos del bot en el formulario de canciones
          const zrCodeOrCmdRe = /^(?:[!/.]?(?:link|vincular)\s+)?[!/.]?zr[-\s]?\d{3,6}[!?.]*$|^[!/.]?(?:zr|sr)\s+(?:ludo|tragamonedas|slots?|ticke[tr]s?|tiquets?|tikets?|card|carta|top|puesto|mipuesto|mi\s+puesto|rank|ranking|puntos|points|link|vincular|ruleta|girar|spin|reset|comandos|help)\b|^[!/.]?(?:link|vincular)\b/i;
          if (zrCodeOrCmdRe.test(finalCancion) || zrCodeOrCmdRe.test(finalArtista)) {
            alert('Eso parece un código de vinculación (ZR-XXXX) o comando del chat, no una canción.\n\nPara vincular tu cuenta, escribe !link ZR-XXXX directamente en el chat del Live de TikTok.');
            window.__FORM_SUBMITTED__ = false;
            if (btn) {
              btn.disabled = false;
              btn.textContent = originalBtnText;
            }
            return;
          }

          // Nueva validación: Link puede sustituir cancion/artista si se provee
          if (!usuario || (!link && (!finalCancion || !finalArtista))) {
            alert('Por favor completa tu Usuario y al menos la Canción/Artista o un link de YouTube o Apple Music.');
            window.__FORM_SUBMITTED__ = false;
            if (btn) {
              btn.disabled = false;
              btn.textContent = originalBtnText;
            }
            return;
          }

          // Si aún no hay datos, poner valores temporales
          if (!finalCancion) finalCancion = (link ? "Enlace Externo" : "");
          if (!finalArtista) finalArtista = (link ? "Ver Link" : "");

          const ts = Date.now();
          const dayKey = getLocalDateKey(ts);

          let liveCode = '';
          const liveStatus = await fetchLiveCodeStatus();
          if (liveStatus.required) {
            liveCode = String(window.prompt('Ingresa el Código del Live para enviar tu solicitud:') || '').trim();
            if (!liveCode) {
              alert('Se requiere Código del Live para enviar la solicitud.');
              window.__FORM_SUBMITTED__ = false;
              if (btn) {
                btn.disabled = false;
                btn.textContent = originalBtnText;
              }
              return;
            }
          }

          const now = new Date(ts);
          const hh = String(now.getHours()).padStart(2, '0');
          const mm = String(now.getMinutes()).padStart(2, '0');
          const ss = String(now.getSeconds()).padStart(2, '0');
          const hora = `${hh}:${mm}:${ss}`;
          const songId = `${usuario}-${finalCancion}-${finalArtista}-${hora}`.replace(/[^\p{L}\p{N}-]/gu, '');

          // --- DETECCIÓN DE GÉNERO (NUEVO) ---
          let genre = (link && link === lastExtractedUrl && autoFilledData.genre) ? autoFilledData.genre : '';
          if (!genre) {
            try {
              const searchUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(finalCancion + ' ' + finalArtista)}&media=music&limit=1`;
              const resp = await fetchWithTimeout(searchUrl, { timeout: 2500 });
              const data = await resp.json();
              if (data.results && data.results.length > 0) {
                genre = data.results[0].primaryGenreName || '';
              }
            } catch (e) {
              console.warn('No se pudo autodetectar el género:', e);
            }
          }

          const matchedAppleMusicId = (link && link === lastExtractedUrl && autoFilledData.appleMusicId) ? autoFilledData.appleMusicId : '';
          const matchedCover = (link && link === lastExtractedUrl && autoFilledData.cover) ? autoFilledData.cover : '';

          // Guardar en Firestore (sincronización multi-dispositivo)
          const solicitudPayload = {
            id: songId,
            usuario,
            displayName: usuario,
            cancion: finalCancion,
            artista: finalArtista,
            link: link || '', // NUEVO: Guardar el enlace
            ...(matchedAppleMusicId ? { appleMusicId: matchedAppleMusicId } : {}),
            ...(matchedCover ? { cover: matchedCover } : {}),
            genre: genre, // Guardar el género detectado
            ts: firebase.firestore.FieldValue.serverTimestamp(),
            status: 'pending',
            day: dayKey,
            source: 'web',
            ...(liveCode ? { liveCode } : {})
          };
          let remotePersisted = false;

          try {
            if (db) {
              if (firebase?.auth) {
                const hasUser = !!firebase.auth().currentUser;
                if (!hasUser) {
                  const ok = await Promise.race([
                    authReadyPromise,
                    new Promise((resolve) => setTimeout(() => resolve(false), 6000))
                  ]);
                  if (!ok || !firebase.auth().currentUser) {
                    console.warn('No se pudo autenticar completamente, pero seguimos con localStorage');
                  }
                }
              }

            await Promise.race([
                db.collection('solicitudes').add(solicitudPayload),
                new Promise((_, reject) => setTimeout(() => reject(new Error('WRITE_TIMEOUT')), 8000))
              ]);
              remotePersisted = true;
            } else {
               throw new Error('DATABASE_NOT_AVAILABLE');
            }
          } catch (err) {
            console.error('Error procesando solicitud:', err);
            
            // GUARDAR LOCALMENTE SIEMPRE QUE FALLE FIRESTORE O NO ESTÉ DISPONIBLE
            try {
              const byDay = JSON.parse(localStorage.getItem('solicitudes_by_day') || '{}');
              (byDay[dayKey] ??= []).push({ usuario, cancion: finalCancion, artista: finalArtista, link: link || '', time: ts });
              localStorage.setItem('solicitudes_by_day', JSON.stringify(byDay));
              
              const arr = JSON.parse(localStorage.getItem('solicitudes') || '[]');
              arr.push({ usuario, cancion: finalCancion, artista: finalArtista, link: link || '', time: ts });
              localStorage.setItem('solicitudes', JSON.stringify(arr));
            } catch (e) {
              console.error('Error guardando en localStorage:', e);
            }
            
            localStorage.setItem('currentUser', usuario);
            window.__FORM_SUBMITTED__ = false;
            resetFormAndMetadata();
            window.location.href = 'lista.html';
            return;
          }
          // Guardar el último usuario utilizado para facilitar próximas solicitudes
          localStorage.setItem('currentUser', usuario);

          // Gamificación: puntos se otorgan solo al marcar reproducción

          // Limpiar flags y formulario tras éxito (ANTES de redirigir)
          window.__FORM_SUBMITTED__ = false;
          resetFormAndMetadata();

          // Mostrar Modal Glassmorphism de "Canción en cola"
          const glassOverlay = document.createElement('div');
          glassOverlay.style.cssText = `
            position: fixed;
            top: 0; left: 0; width: 100vw; height: 100vh;
            background: rgba(0, 0, 0, 0.6);
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            z-index: 999999;
            display: flex;
            justify-content: center;
            align-items: center;
            opacity: 0;
            transition: opacity 0.4s ease;
          `;
          const glassCard = document.createElement('div');
          glassCard.style.cssText = `
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(255, 255, 255, 0.1);
            border-top: 1px solid rgba(255, 255, 255, 0.2);
            border-left: 1px solid rgba(255, 255, 255, 0.2);
            border-radius: 24px;
            padding: 40px 30px;
            width: 90%;
            max-width: 380px;
            text-align: center;
            box-shadow: 0 30px 60px rgba(0,0,0,0.6);
            transform: translateY(40px) scale(0.9);
            transition: all 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275);
            color: #fff;
            font-family: 'Avenir', 'Inter', system-ui, sans-serif;
          `;
          glassCard.innerHTML = `
            <div style="font-size: 4rem; margin-bottom: 20px;">🎵</div>
            <h2 style="margin: 0 0 15px 0; font-weight: 800; font-size: 1.5rem; letter-spacing: 0.5px; background: linear-gradient(135deg, #00f2fe 0%, #4facfe 100%); -webkit-background-clip: text; -webkit-text-fill-color: transparent;">¡CANCIÓN EN LA COLA!</h2>
            <p style="color: rgba(255,255,255,0.85); line-height: 1.6; margin-bottom: 30px; font-size: 1.05rem;">
              Tu solicitud ha sido enviada con éxito. Ganarás <strong style="color: #00f2fe;">25 puntos</strong> en cuanto el DJ la reproduzca al aire. ¡Quédate escuchando!
            </p>
            <button id="glass-redirect-btn" style="
              background: linear-gradient(135deg, #4facfe 0%, #00f2fe 100%);
              border: none;
              padding: 14px 35px;
              border-radius: 30px;
              color: #000;
              font-weight: 800;
              font-size: 1.0rem;
              cursor: pointer;
              letter-spacing: 0.5px;
              box-shadow: 0 4px 15px rgba(0, 242, 254, 0.4);
              transition: all 0.2s ease;
              width: 100%;
              max-width: 280px;
            ">VER MI CANCIÓN EN COLA 📋</button>
          `;
          glassOverlay.appendChild(glassCard);
          document.body.appendChild(glassOverlay);

          requestAnimationFrame(() => {
            glassOverlay.style.opacity = '1';
            glassCard.style.transform = 'translateY(0) scale(1)';
          });

          document.getElementById('glass-redirect-btn').addEventListener('click', () => {
            window.location.href = 'lista.html';
          });
        });
      }

    })();

  let USER_ALIASES_MAP = {};
  let __userAliasesPromise = null;
  async function loadUserAliases() {
    if (__userAliasesPromise) return __userAliasesPromise;
    __userAliasesPromise = (async () => {
      try {
        if (typeof firebase !== 'undefined' && firebase.apps && firebase.apps.length) {
          const db = firebase.firestore();
          const doc = await db.collection('systemConfig').doc('userAliases').get();
          if (doc.exists) {
            USER_ALIASES_MAP = doc.data() || {};
            console.log('🔗 Alias de usuarios cargados en index.js:', Object.keys(USER_ALIASES_MAP).length);
          }
        }
      } catch (e) {
        console.error('Error cargando alias en index.js:', e);
        __userAliasesPromise = null;
      }
      return USER_ALIASES_MAP;
    })();
    return __userAliasesPromise;
  }
  setTimeout(loadUserAliases, 1000);

  function normalizeUserKey(username, depth = 0) {
    if (!username || depth > 5) return '';
    const raw = String(username).trim();
    const key = raw.replace(/^@/, '').toLowerCase();
    const map = USER_ALIASES_MAP || {};
    if (map[key]) {
      const aliasTarget = map[key];
      if (aliasTarget.replace(/^@/, '').toLowerCase() === key) {
        return key.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      }
      return normalizeUserKey(aliasTarget, depth + 1);
    }
    return raw.replace(/^@/, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }

// Autenticación: ya se gestiona arriba durante la inicialización principal.

  // ===== FUNCIONES DE GAMIFICACIÓN (solo lectura/hidratación para el indicador de puntos) =====
  function getGamificationData(usuario) {
    const allStr = localStorage.getItem('gamificationData') || '{}';
    const all = JSON.parse(allStr);
    const u = normalizeUserKey(usuario);
    const d = all[u];
    return d || {
      points: 0,
      level: 1,
      xp: 0,
      achievements: [],
      streaks: { current: 0, best: 0, lastActivity: null, calendar: {} },
      stats: { totalSongs: 0, uniqueArtists: 0, activeDays: 0, isVip: false }
    };
  }

  (function migrateLegacyGamification(){
    try {
      const keys = Object.keys(localStorage);
      const allStr = localStorage.getItem('gamificationData') || '{}';
      const all = JSON.parse(allStr);
      keys.forEach(k => {
        if (k.startsWith('gamificationData_')) {
          const user = k.replace('gamificationData_','').toLowerCase();
          const d = JSON.parse(localStorage.getItem(k) || '{}');
          if (d && Object.keys(d).length) {
            all[user] = d;
            localStorage.removeItem(k);
          }
        }
      });
      localStorage.setItem('gamificationData', JSON.stringify(all));
    } catch (_){}
  })();

  (async function hydrateCurrentUserPoints(){
    try {
      const currentRaw = String(localStorage.getItem('currentUser') || '').trim();
      if (!currentRaw) return;
      if (typeof firebase === 'undefined' || typeof firebase.database !== 'function') return;
      const activeCfg = window.ZERO_FM_FIREBASE || (firebase.apps && firebase.apps[0] && firebase.apps[0].options);
      if (!activeCfg || !activeCfg.databaseURL) return;
      await loadUserAliases();
      const current = normalizeUserKey(currentRaw);
      const rtdb = firebase.database();
      const normUserForRtdb = current.toLowerCase().trim().replace(/[.#$\[\]]/g, '_');
      rtdb.ref('liveUsers/' + normUserForRtdb).on('value', (snapshot) => {
        if (!snapshot || !snapshot.exists()) return;
        const allStr = localStorage.getItem('gamificationData') || '{}';
        const all = JSON.parse(allStr);
        const d = all[current] || {
          points: 0,
          level: 1,
          xp: 0,
          achievements: [],
          streaks: { current: 0, best: 0, lastActivity: null, calendar: {} },
          stats: { totalSongs: 0, uniqueArtists: 0, activeDays: 0, isVip: false }
        };
        const data = snapshot.val() || {};
        if (typeof data.points === 'number') d.points = data.points;
        if (data.streaks) {
          if (typeof data.streaks.current === 'number') d.streaks.current = data.streaks.current;
          if (typeof data.streaks.best === 'number') d.streaks.best = data.streaks.best;
          if (typeof data.streaks.lastActivity === 'string') d.streaks.lastActivity = data.streaks.lastActivity;
          if (data.streaks.calendar) d.streaks.calendar = data.streaks.calendar;
        }
        if (data.achievements) d.achievements = data.achievements;
        if (data.stats) d.stats = data.stats;
        if (typeof data.level === 'number') d.level = data.level;

        all[current] = d;
        localStorage.setItem('gamificationData', JSON.stringify(all));
        try { if (typeof updatePointsIndicator === 'function') updatePointsIndicator(); } catch (_){}
      }, (err) => {
        console.error("Error sincronizando gamificationData desde RTDB:", err);
      });
    } catch (_){}
  })();
  window.debugUserPoints = async function(usuario){
    try {
      const u = normalizeUserKey(usuario);
      const db = firebase.firestore();
      const doc = await db.collection('userStats').doc(u).get();
      const cloud = doc.exists ? doc.data() : null;
      const local = (JSON.parse(localStorage.getItem('gamificationData')||'{}')[u])||null;
      return { usuario: u, cloud, local };
    } catch (e) {
      return { error: String(e&&e.message||e) };
    }
  };

