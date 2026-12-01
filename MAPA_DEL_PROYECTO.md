# 🗺️ MAPA DEL PROYECTO — Zero FM (Web + Bot TikTok + Overlays)

> **Uso interno / Guía rápida para humanos e IAs.**  
> Este archivo está excluido de Vercel (`.vercelignore`), por lo que **no se publica en la web**. Léelo antes de hacer cambios para evitar romper sincronizaciones, perfiles o cuotas de Firebase.

---

## 1. Arquitectura General (Regla de Oro)

El repositorio contiene **tres piezas** que conviven juntas:

1. **Web Pública (Raíz `/` → desplegada en Vercel):** páginas que ven los espectadores (`index.html`, `lista.html`, `tops.html`, `regalos.html`, `arcade.html`).
2. **Overlays de OBS / TikTok Live Studio (Raíz `/` → sincronizados a `tiktok-bot/public/`):** widgets visuales que se cargan desde `http://localhost:3000/<overlay>.html`.
3. **Bot + Servidor Local + Dashboard (`tiktok-bot/`):** servidor Express (`tiktok-bot/index.js`, puerto `3000`) conectado a TikTok Live, Cider/Apple Music, TTS y Firebase.

### ⚠️ Reglas Críticas al Editar
- **Fuente de verdad:** Edita los archivos de overlays y páginas web **en la raíz (`/`)**, NO directamente en `tiktok-bot/public/` (excepto `tiktok-bot/public/index.src.html` y `tiktok-bot/public/timer_overlay.html`, que solo viven ahí).
- **Dashboard React:** El código fuente del Dashboard es `tiktok-bot/public/index.src.html`. Nunca edites `tiktok-bot/public/index.html` ni `tiktok-bot/public/dashboard.js` a mano; se generan automáticamente.
- **Compilar y sincronizar siempre después de editar:**
  ```bash
  cd tiktok-bot && node compile_dashboard.js
  ```
  Esto copia todos los overlays/páginas de la raíz a `tiktok-bot/public/`, mapea raíz `index.html` → `public/pedir.html` e `index.js` → `public/pedir.js`, y compila `index.src.html` → `public/index.html` + `public/dashboard.js`.
- **Archivos locales que NO se suben a Git (`.gitignore`):** `firebase-config.js`, `tiktok-bot/config.json`, `tiktok-bot/profiles/*/config.json`, `live_session_state.json`. Cada PC mantiene sus propias credenciales.
- **No romper emojis ni nicks Unicode:** Para animar texto letra por letra en overlays, usar siempre `Intl.Segmenter(..., { granularity: 'grapheme' })` (con fallback `Array.from`), **nunca** `.split("")`.

---

## 2. Páginas de la Web Pública (Vercel)

| Archivo raíz | En `localhost:3000` | Propósito | Archivos asociados | Datos que consume |
|---|---|---|---|---|
| `index.html` | `pedir.html` | Formulario público para pedir canciones (`!zr` web) | `index.js`, `styles.css`, `particles.js`, `firebase-config.js` | Firestore (`solicitudes`, `userStats`, `systemConfig/maintenance`). Lista de usuarios cacheada 30 min en `localStorage` (`zerofm_userlist_cache_v1_*`). |
| `lista.html` | `lista.html` | Cola de canciones del día, buscador, perfil/puntos, insignias, modo Admin | `lista.js`, `lista.css`, `styles.css`, `stats.js`, `particles.js`, `firebase-config.js` | Firestore (`solicitudes`, `playedSongs`, `manualOrders`, `userStats`, `system/status`, colecciones de insignias/alias, `rewardRequests`). RTDB opcional (protegido si falta `databaseURL`). |
| `tops.html` | `tops.html` | Hall of Fame (Top Likers, Donadores, Quiéreme, Miembros) + indicador En Vivo | `firebase-config.js` | Firestore: carga bajo demanda por pestaña (`userStats`, `.get().limit(50)`) + `onSnapshot` en `system/status` (vigencia 3 min). |
| `regalos.html` | `regalos.html` | Historial de regalos recibidos en tiempo real | `firebase-config.js` | Firestore (`notifications`, `type == 'gift'`, `limit(100)`). Escapado contra XSS (`escapeHtml` / `sanitizeImgUrl`). |
| `arcade.html` | *(raíz)* | Minijuegos / Arcade web | Autocontenido | Local / enlace de regreso a `lista.html`. |
| `chat.html` | `chat.html` | Redirige a `chat_overlay.html?mode=window` | `chat_overlay.html` | Solo útil en local con el bot corriendo (SSE). |
| `simulador.html` / `preview_mobile.html` | *(raíz)* | Utilidades de prueba y vista previa móvil | — | Pruebas. |

> **Nota sobre caché en Vercel:** `index.html` carga `index.js?v=2.0.9` y `lista.html` carga `lista.js?v=2.0.9`. Al hacer cambios importantes en esos JS, sube el `?v=` para forzar recarga en navegadores.

---

## 3. Overlays para OBS / TikTok Live Studio (`http://localhost:3000/...`)

| Archivo | Función visual | Fuente principal de datos |
|---|---|---|
| `alerts_overlay.html` | Alertas de regalos, seguidores, metas, TTS y video Quiéreme | SSE local (`/api/events`) + `/api/dashboard/session` + `BroadcastChannel` + Firestore (fallback/config) |
| `chat_overlay.html` | Chat en vivo de TikTok (soporta `?mode=window`) | **100% local**: SSE `/api/chat/stream` + `/api/chat/history` + `BroadcastChannel` (0 lecturas Firestore) |
| `cider_widget.html` | Canción actual sonando en Cider / Apple Music (8 estilos: Dynamic Island, Apple Glass Pro, Studio OLED, etc.) | **Local**: `/api/cider/now-playing` + `/api/badges` cada 2 min (0 lecturas Firestore en operación normal) |
| `overlay.html` (`overlay.js`, `overlay.css`) | Widget de canción actual / solicitudes | Firestore (`solicitudes`) + `/api/badges` cada 2 min (fallback Firestore 1 vez si no hay bot) |
| `queue_overlay.html` (`queue.js`, `queue.css`) | Cola de canciones en pantalla | Firestore (`solicitudes`, `playedSongs`, `manualOrders`) + `/api/badges` + `/api/status` (anti-doble-puntos) |
| `topgifter_overlay.html` | Podio Top Donadores de la sesión | Firestore (`liveSession/topGifters`) — en OBS sin datos muestra estado vacío (demo solo con `?preview=1` o iframe Dashboard) |
| `topliker_overlay.html` | Podio Top Likers de la sesión | Firestore (`liveSession/topLikers`) — misma regla anti-demo en OBS |
| `goal_overlay.html` | Barra de meta (likes / monedas / seguidores) | Local (`/api/goals/state`, `/api/goals/config`) + Firestore (`systemConfig/goalOverlayConfig`) |
| `last_events_widget.html` | Últimos eventos del directo (seguidores, regalos, shares) | Local (`/api/lastevents`, `/api/lastevents/config`) + SSE |
| `welcome_overlay.html` | Bienvenida animada a usuarios/VIP | Local SSE / Firestore |
| `artists_widget.html` | Top artistas pedidos en vivo | Firestore (`solicitudes`) |
| `announcements_widget.html` | Anuncios rotativos en pantalla | Firestore / config de overlays |
| `stats_ticker_widget.html` | Cinta (ticker) de estadísticas del canal | Firestore (`globalStats/general`, `system/status`) |
| `roulette_overlay.html` (`roulette.js`, `roulette.css`) | Ruleta interactiva | Local / Firestore |
| `youtube_player_overlay.html` | Reproductor YouTube integrado | Firestore / config local |
| `tiktok-bot/public/timer_overlay.html` | Temporizador / subatón (**solo existe en `tiktok-bot/public/`**) | Local (`/api/timer/*`) |

---

## 4. Bot Local, Dashboard y Perfiles (`tiktok-bot/`)

### Archivos clave
- `tiktok-bot/index.js`: Servidor Express (puerto `3000`), conexión a TikTok (`tiktok-live-connector`), comandos de chat (`!zr` / `zr`), integración con Cider, sistema de puntos/metas/timer, sincronización con Firebase Admin y endpoints REST/SSE.
- `tiktok-bot/public/index.src.html`: Código fuente React del Dashboard (compila a `public/index.html` + `public/dashboard.js`).
- `tiktok-bot/compile_dashboard.js`: Compila el Dashboard y sincroniza archivos desde la raíz hacia `tiktok-bot/public/`.
- `tiktok-bot/profiles/`: Carpeta de perfiles independientes (`active_profile.json` define el activo):
  - `zer0ferreira` → `@zer0ferreira` → Firebase `zero-strom-web` (con RTDB)
  - `zeroferreira` → `@zeroferreira` → Firebase `zero-strom-web` (comparte BD con `zer0ferreira`)
  - `gamez` → `@game.zer0` → Firebase `zer0-gaming` (sin RTDB; requiere Anonymous Auth)
  - Cada perfil guarda su propio `config.json`, `firebase-config.js`, `chat_history.json`, `gift_logs.json` y `live_session_state.json`.

### Aislamiento al cambiar de perfil
- El servidor sirve dinámicamente `GET /firebase-config.js` inyectando `window.ZERO_FM_FIREBASE`, `window.ZERO_FM_PROFILE`, un banco de `localStorage` por perfil y un watcher (`GET /api/profile-watch` cada 3.5s + `BroadcastChannel('zero_fm_profile_switch')`) que recarga los overlays automáticamente al cambiar de perfil.

### Endpoints locales más usados (`tiktok-bot/index.js`)
- **Estado y TikTok:** `GET /api/status`, `POST /api/tiktok/connect`, `POST /api/tiktok/disconnect`, `POST /api/tiktok/session`, `GET /api/events` (SSE)
- **Perfiles:** `GET /api/profiles`, `GET /api/profile-watch`, `POST /api/switch-profile`, `GET/POST /api/profile/firebase-config`
- **Caché local (ahorro de cuota Firestore):** `GET /api/badges` (insignias + alias cada 15 min), `GET/POST/DELETE /api/dashboard/session`, `GET /api/cider/now-playing`, `GET /api/chat/stream`, `GET /api/chat/history`
- **Metas / Timer / Overlays:** `GET/POST /api/overlays/config`, `GET/POST /api/goals/*`, `GET/POST /api/timer/*`, `GET/POST /api/lastevents/*`
- **Pruebas:** `POST /api/test/sr`, `POST /api/overlays/test`, `POST /api/chat/test`, `POST /api/cider/test`

---

## 5. Cuota de Firebase y Temporizadores Críticos (No desajustar)

Para mantener el consumo de Firestore dentro del plan gratuito (50k lecturas / 20k escrituras diarias):
- **Buffer de likes (`likeFlushInterval` en `tiktok-bot/index.js`):** `9000ms` (9 s).
- **Heartbeat en vivo (`startLiveHeartbeat` en `tiktok-bot/index.js`):** cada `90s` escribiendo `system/status`.  
  ⚠️ **Mantener alineado:** `lista.js` usa `LIVE_STALE_MS = 2 min` y `tops.html` usa `3 min`. Nunca subir el heartbeat por encima de `110s` sin subir `LIVE_STALE_MS` en `lista.js`.
- **Heartbeat bot activo (`updateBotActiveHeartbeat`):** cada `5 min` (y `queue.js` consulta `/api/status` local primero).
- **Resiliencia `429 RESOURCE_EXHAUSTED`:** `handleSongRequest()` en `tiktok-bot/index.js` continúa enviando la canción a Cider aunque Firestore falle por cuota agotada.
- **Lo que ya corre 100% local (NO volver a mover a Firestore):**
  - Chat en vivo (`systemConfig/chatLive` eliminado → usa `/api/chat/stream`).
  - Cider Now Playing (`systemConfig/ciderNowPlaying` eliminado → usa `/api/cider/now-playing`).
  - Sesión activa del Dashboard (`activeDashboardSession` → usa `/api/dashboard/session`).
  - Insignias y alias en overlays (`cider_widget.html`, `overlay.js`, `queue.js` → usan `/api/badges`).

---

## 6. Guía Rápida: "¿Dónde edito si quiero cambiar X?"

| Quiero cambiar... | Archivo(s) a editar | Paso posterior |
|---|---|---|
| Diseño o campos de pedir canción (`index.html`) | `index.html`, `index.js`, `styles.css` | `cd tiktok-bot && node compile_dashboard.js` (y subir `?v=` en `index.html` si cambió `index.js`) |
| Temas opcionales de Motion Graphics (Clásico / Glass Pro / Broadcast / Neo-Holo) | `motion.css`, `motion.js` | `cd tiktok-bot && node compile_dashboard.js` |
| Lista pública, puntos, perfiles de usuario, modo Admin | `lista.html`, `lista.js`, `lista.css` | `cd tiktok-bot && node compile_dashboard.js` |
| Hall of Fame / TOPs públicos | `tops.html` | `cd tiktok-bot && node compile_dashboard.js` |
| Historial público de regalos | `regalos.html` | `cd tiktok-bot && node compile_dashboard.js` |
| Un overlay de OBS (alertas, Cider, cola, podios, metas, chat) | `<nombre>_overlay.html` o `<nombre>_widget.html` en raíz | `cd tiktok-bot && node compile_dashboard.js` |
| Temporizador / Subatón | `tiktok-bot/public/timer_overlay.html` y lógica en `tiktok-bot/index.js` | Reiniciar bot |
| Interfaz del Dashboard de control | `tiktok-bot/public/index.src.html` | `cd tiktok-bot && node compile_dashboard.js` |
| Comandos (`!zr`), conexión TikTok, EulerStream, Cider, cuotas | `tiktok-bot/index.js` | Reiniciar bot |
| Exclusiones de Vercel (qué NO sube a la web) | `.vercelignore` | Commit + push |
