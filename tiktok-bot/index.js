
const { WebcastPushConnection: _BaseWebcastPushConnection } = require('tiktok-live-connector');

// Parche compatible con tiktok-live-connector v2.1.1-beta1:
// El convertidor legacy (_legacy/data-converter.js) lee badgeSceneType/privilegeLogExtra en vez de badgeScene/logExtra
// y borra data.user antes de emitir, perdiendo fansClub/subscribeInfo/memberLevel y omitiendo eventos de suscripción.
function parseBadgeNumericLevel(badge) {
    if (!badge || typeof badge !== 'object') return 0;
    const candidates = [
        badge.level,
        badge.logExtra && badge.logExtra.level,
        badge.privilegeLogExtra && badge.privilegeLogExtra.level,
        badge.combine && badge.combine.profileCardPanel && badge.combine.profileCardPanel.profileContent && badge.combine.profileCardPanel.profileContent.numberConfig && badge.combine.profileCardPanel.profileContent.numberConfig.number,
        badge.combine && badge.combine.str,
        badge.str && badge.str.str,
        badge.text && badge.text.defaultPattern
    ];
    if (badge.text && Array.isArray(badge.text.pieces)) {
        candidates.push(...badge.text.pieces);
    }
    let best = 0;
    for (const raw of candidates) {
        if (raw === undefined || raw === null || raw === '') continue;
        const direct = Number(raw);
        if (Number.isFinite(direct) && direct > 0 && direct <= 200) {
            if (direct > best) best = Math.floor(direct);
            continue;
        }
        const m = String(raw).match(/(?:^|\D)(\d{1,3})(?:\D|$)/);
        if (m) {
            const parsed = Number(m[1]);
            if (Number.isFinite(parsed) && parsed > 0 && parsed <= 200 && parsed > best) {
                best = Math.floor(parsed);
            }
        }
    }
    return best;
}

function extractRawV2UserMeta(rawUser) {
    let memberLevel = 0;
    let gifterLevel = 0;
    let isSubscriber = false;
    let isFansClub = false;
    if (!rawUser || typeof rawUser !== 'object') {
        return { memberLevel, gifterLevel, isSubscriber, isFansClub };
    }
    try {
        if (rawUser.fansClub && rawUser.fansClub.data) {
            const lvl = Number(rawUser.fansClub.data.level || 0);
            if (Number.isFinite(lvl) && lvl > memberLevel) memberLevel = Math.floor(lvl);
            if (Number(rawUser.fansClub.data.userFansClubStatus) === 1 || lvl > 0) isFansClub = true;
        }
        if (rawUser.fansClub && rawUser.fansClub.preferData && typeof rawUser.fansClub.preferData === 'object') {
            Object.values(rawUser.fansClub.preferData).forEach((entry) => {
                if (!entry) return;
                const lvl = Number(entry.level || 0);
                if (Number.isFinite(lvl) && lvl > memberLevel) memberLevel = Math.floor(lvl);
                if (Number(entry.userFansClubStatus) === 1 || lvl > 0) isFansClub = true;
            });
        }
        if (rawUser.fansClubInfo) {
            const fl = Number(rawUser.fansClubInfo.fansLevel || 0);
            if (Number.isFinite(fl) && fl > memberLevel) memberLevel = Math.floor(fl);
            if (fl > 0) isFansClub = true;
        }
    } catch (_) {}
    try {
        // Solo marcar suscriptor pagado real de ESTE canal (evita falsos positivos de suscripciones a otros streamers)
        if (rawUser.isSubscriberOfAnchor === true) isSubscriber = true;
        if (rawUser.subscribeInfo && rawUser.subscribeInfo.isSubscribedToAnchor === true) {
            isSubscriber = true;
        }
    } catch (_) {}
    try {
        const honorLvl = Number((rawUser.userHonor && rawUser.userHonor.level) || (rawUser.payGrade && rawUser.payGrade.level) || 0);
        if (Number.isFinite(honorLvl) && honorLvl > gifterLevel) gifterLevel = Math.floor(honorLvl);
    } catch (_) {}
    try {
        if (Array.isArray(rawUser.badges)) {
            for (const badge of rawUser.badges) {
                if (!badge || typeof badge !== 'object') continue;
                const scene = Number(badge.badgeScene !== undefined ? badge.badgeScene : badge.badgeSceneType);
                if (scene === 4 || scene === 7) {
                    isSubscriber = true;
                    const lvl = parseBadgeNumericLevel(badge);
                    if (lvl > memberLevel) memberLevel = lvl;
                } else if (scene === 10) {
                    isFansClub = true;
                    const lvl = parseBadgeNumericLevel(badge);
                    if (lvl > memberLevel) memberLevel = lvl;
                } else if (scene === 8) {
                    const lvl = parseBadgeNumericLevel(badge);
                    if (lvl > gifterLevel) gifterLevel = lvl;
                }
            }
        }
    } catch (_) {}
    if (memberLevel > 0) isFansClub = true;
    return { memberLevel, gifterLevel, isSubscriber, isFansClub };
}

class WebcastPushConnection extends _BaseWebcastPushConnection {
    async fetchRoomId(uniqueId) {
        const targetUid = String(uniqueId || this.uniqueId || '').replace(/^@+/, '').trim();
        // 0) Intentar primero api-live/user/room/ (evita disparar el WAF/captcha de HTML SIGI_STATE y conecta 2x más rápido)
        try {
            const roomData = await this.webClient.fetchRoomInfoFromApiLive({ uniqueId: targetUid });
            const apiRoomId = roomData && roomData.data && roomData.data.user && roomData.data.user.roomId;
            if (apiRoomId && /^\d{10,24}$/.test(String(apiRoomId))) {
                return String(apiRoomId);
            }
        } catch (_) {}

        let primaryErr = null;
        try {
            return await super.fetchRoomId(targetUid);
        } catch (err) {
            primaryErr = err;
        }

        // Fallback 1: si ya tenemos un roomId conocido (manual o del live activo en reconexión), validar que siga LIVE
        const candidateRoomId = String((this.options && this.options._fallbackRoomId) || '').trim();
        if (/^\d{10,24}$/.test(candidateRoomId)) {
            try {
                const prevRoomId = this.clientParams.room_id;
                this.clientParams.room_id = candidateRoomId;
                const info = await this.fetchRoomInfo();
                const status = Number(info && info.data && info.data.status);
                if (status && status !== 4) {
                    console.log(`♻️ [TikTok Fallback] Reutilizando Room ID activo (${candidateRoomId}) tras bloqueo temporal de SIGI_STATE.`);
                    return candidateRoomId;
                }
                this.clientParams.room_id = prevRoomId || '';
            } catch (_) {
                try { this.clientParams.room_id = ''; } catch (__) {}
            }
        }

        // Fallback 2: consulta alterna con UA rotado + cookie limpia + extracción flexible (SIGI_STATE / __UNIVERSAL_DATA_FOR_REHYDRATION__ / regex)
        const fallbackUAs = [
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0'
        ];
        const ua = fallbackUAs[Math.floor(Math.random() * fallbackUAs.length)];
        const freshDeviceId = String(Math.floor(7000000000000000000 + Math.random() * 900000000000000000));
        const cookieParts = ['tt-target-idc=useast1a'];
        if (this.options && this.options.sessionId && this.options.ttTargetIdc) {
            cookieParts.length = 0;
            cookieParts.push(`sessionid=${this.options.sessionId}`);
            cookieParts.push(`tt-target-idc=${this.options.ttTargetIdc}`);
        }
        const commonHeaders = {
            'User-Agent': ua,
            'Referer': 'https://www.tiktok.com/',
            'Origin': 'https://www.tiktok.com',
            'Accept-Language': 'es-MX,es;q=0.9,en-US;q=0.8,en;q=0.7',
            'Cookie': cookieParts.join('; ')
        };

        try {
            const apiRes = await axios.get('https://www.tiktok.com/api-live/user/room/', {
                timeout: 10000,
                params: {
                    aid: 1988,
                    app_language: 'es',
                    app_name: 'tiktok_web',
                    device_platform: 'web_pc',
                    device_id: freshDeviceId,
                    uniqueId: targetUid,
                    sourceType: '54'
                },
                headers: { ...commonHeaders, 'Accept': 'application/json, text/plain, */*' },
                validateStatus: () => true
            });
            const apiRoomId = apiRes && apiRes.data && apiRes.data.data && apiRes.data.data.user && apiRes.data.data.user.roomId;
            if (apiRoomId && /^\d{10,24}$/.test(String(apiRoomId))) {
                console.log(`✅ [TikTok Fallback] Room ID resuelto por API alterna (device_id fresco): ${apiRoomId}`);
                return String(apiRoomId);
            }
        } catch (_) {}

        try {
            const htmlRes = await axios.get(`https://www.tiktok.com/@${encodeURIComponent(targetUid)}/live`, {
                timeout: 10000,
                responseType: 'text',
                headers: { ...commonHeaders, 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
                validateStatus: () => true
            });
            const html = String((htmlRes && htmlRes.data) || '');
            if (html.length > 5000) {
                const sigiMatch = html.match(/<script[^>]+id=["']SIGI_STATE["'][^>]*>([\s\S]*?)<\/script>/i);
                if (sigiMatch && sigiMatch[1]) {
                    try {
                        const parsed = JSON.parse(sigiMatch[1]);
                        const rid = parsed?.LiveRoom?.liveRoomUserInfo?.user?.roomId || parsed?.LiveRoom?.liveRoomUserInfo?.liveRoom?.roomId;
                        if (rid && /^\d{10,24}$/.test(String(rid))) {
                            console.log(`✅ [TikTok Fallback] Room ID extraído de SIGI_STATE flexible: ${rid}`);
                            return String(rid);
                        }
                    } catch (_) {}
                }
                const uniMatch = html.match(/<script[^>]+id=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i);
                if (uniMatch && uniMatch[1]) {
                    try {
                        const parsed = JSON.parse(uniMatch[1]);
                        const scope = parsed && parsed.__DEFAULT_SCOPE__;
                        const rid = scope?.['webapp.live-detail']?.liveRoom?.roomId
                            || scope?.['webapp.user-detail']?.userInfo?.user?.roomId;
                        if (rid && /^\d{10,24}$/.test(String(rid))) {
                            console.log(`✅ [TikTok Fallback] Room ID extraído de __UNIVERSAL_DATA_FOR_REHYDRATION__: ${rid}`);
                            return String(rid);
                        }
                    } catch (_) {}
                }
                const looseRoomMatch = html.match(/"liveRoomUserInfo"[\s\S]{0,1500}?"roomId"\s*:\s*"(\d{10,24})"/);
                if (looseRoomMatch && looseRoomMatch[1]) {
                    console.log(`✅ [TikTok Fallback] Room ID extraído del HTML alterno: ${looseRoomMatch[1]}`);
                    return looseRoomMatch[1];
                }
            }
        } catch (_) {}

        throw primaryErr;
    }

    async processProtoMessageFetchResult(fetchResult) {
        const subMessages = [];
        try {
            if (fetchResult && Array.isArray(fetchResult.messages)) {
                for (const message of fetchResult.messages) {
                    const d = message && message.decodedData && message.decodedData.data;
                    if (!d || typeof d !== 'object') continue;
                    const rawUser = d.user || (d.fansLevelParam && d.fansLevelParam.user) || (d.userGradeParam && d.userGradeParam.user);
                    if (rawUser) {
                        const meta = extractRawV2UserMeta(rawUser);
                        if (meta.memberLevel > 0) d._v2MemberLevel = meta.memberLevel;
                        if (meta.gifterLevel > 0) d._v2GifterLevel = meta.gifterLevel;
                        if (meta.isSubscriber) d._v2IsSubscriber = true;
                        if (meta.isFansClub) d._v2IsFansClub = true;
                        if (!d.user) d.user = rawUser;
                    }
                    if (d.fansLevelParam && Number(d.fansLevelParam.currentFansLevel || d.fansLevelParam.fansLevel || 0) > 0) {
                        const fl = Math.floor(Number(d.fansLevelParam.currentFansLevel || d.fansLevelParam.fansLevel));
                        d._v2MemberLevel = Math.max(Number(d._v2MemberLevel || 0), fl);
                        d._v2IsFansClub = true;
                    }
                    const isBarrageSub = message.type === 'WebcastBarrageMessage' && (
                        Number(d.msgType) === 4 ||
                        Number(d.msgType) === 7 ||
                        Boolean(d.subscribeGiftParam) ||
                        String((d.content && d.content.displayType) || '').includes('ttlive_superFan')
                    );
                    if (message.type === 'WebcastSubNotifyMessage' || message.type === 'WebcastSuperFanMessage' || isBarrageSub) {
                        subMessages.push(d);
                    }
                }
            }
        } catch (_) {}

        const res = await super.processProtoMessageFetchResult(fetchResult);

        try {
            for (const subData of subMessages) {
                this.emit('subscribe', subData);
            }
        } catch (_) {}
        return res;
    }
}
const axios = require('axios');
const { io } = require('socket.io-client');
const express = require('express');
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const BOT_STARTED_AT = Date.now();

let SocketIOServer = null;
try {
    ({ Server: SocketIOServer } = require('socket.io'));
} catch (_) {
    SocketIOServer = null;
}

let initializeApp, getFirestore, collection, addDoc, serverTimestamp, doc, getDoc, getDocFromServer, getDocs, updateDoc, query, where, limit, writeBatch, runTransaction;
try {
    ({ initializeApp } = require('firebase/app'));
} catch (e) {
    console.error('Critical Error loading Firebase libraries:', e);
    console.error('Solución: ejecuta "npm install" dentro de la carpeta tiktok-bot y usa Node 18+.');
    process.exit(1);
}

// --- ACTUALIZADOR DE ESTADO LIVE ---
let dbStatus = null;
let liveHeartbeatInterval = null;
function stopLiveHeartbeat() {
    try {
        if (liveHeartbeatInterval) {
            clearInterval(liveHeartbeatInterval);
            liveHeartbeatInterval = null;
        }
    } catch (_) {}
}
let consecutiveReconnectFailures = 0;

function startLiveHeartbeat() {
    stopLiveHeartbeat();
    // 90s mantiene fresco system/status dentro del umbral de 2 min de lista.js, respalda Caja Negra local y corre Watchdog anti-freeze
    liveHeartbeatInterval = setInterval(async () => {
        try { updateLiveStatus(true); } catch (_) {}
        try { saveLocalLiveSessionState(true); } catch (_) {}
        try { await syncRoomLikesFromApi(); } catch (_) {}

        // 🩺 Watchdog Anti-Freeze de TikTok Live:
        // Si la conexión parece abierta pero pasan >4 min sin recibir NINGÚN evento (ni siquiera roomUser),
        // reconectamos en caliente sin perder likes/donaciones/metas.
        try {
            const isConn = Boolean(tiktokLiveConnection && tiktokLiveConnection.isConnected);
            const lastEv = botHealthTelemetry.lastTikTokEventAt || 0;
            const silenceMs = lastEv > 0 ? (Date.now() - lastEv) : 0;
            if (isConn && !manualDisconnect && !isConnecting && silenceMs > 4 * 60 * 1000) {
                botHealthTelemetry.watchdogReconnects++;
                console.warn(`🩺 [Watchdog] Silencio detectado (${Math.round(silenceMs / 1000)}s sin eventos TikTok). Reconectando en caliente sin borrar contadores...`);
                saveLocalLiveSessionState(true);
                botHealthTelemetry.lastTikTokEventAt = Date.now();
                try { tiktokLiveConnection.disconnect(); } catch (_) {}
                setTimeout(() => {
                    if (!manualDisconnect && !isConnecting) {
                        connectToLive();
                    }
                }, 3000);
            }
        } catch (_) {}
    }, 90 * 1000);
}
function initStatusUpdater(firebaseConfig) {
    if (!firebaseConfig) {
        console.error("❌ initStatusUpdater: No se recibió configuración de Firebase.");
        return;
    }
    try {
        const { initializeApp: initApp } = require('firebase/app');
        // Usar nombre único para no chocar con la app principal
        const app = initApp(firebaseConfig, 'statusUpdater');
        const { getFirestore: getFS } = require('firebase/firestore');
        dbStatus = getFS(app);
        console.log("✅ Sistema de actualización de estado LIVE inicializado correctamente.");
    } catch (e) { 
        console.error("❌ Error CRÍTICO inicializando actualizador de estado:", e); 
    }
}

function updateLiveStatus(isLive, roomId = null) {
    if (!dbStatus) {
        console.error("⚠️ updateLiveStatus invocado pero dbStatus es NULL. ¿Falló la inicialización?");
        return;
    }
    try {
        const { doc, setDoc, serverTimestamp } = require('firebase/firestore'); 
        const docRef = doc(dbStatus, 'system', 'status');
        const updateData = {
            isLive: isLive,
            lastUpdate: serverTimestamp()
        };
        if (isLive && roomId) {
            updateData.roomId = roomId;
        }
        setDoc(docRef, updateData, { merge: true })
        .then(() => console.log(`✅ Estado LIVE actualizado: ${isLive ? 'ONLINE' : 'OFFLINE'}${roomId ? ' (Room ID: ' + roomId + ')' : ''}`))
        .catch(err => console.error("Error updating live status:", err));
    } catch(e) { console.error("Update live status failed:", e); }
}

const { 
    getFirestore: getFirestoreFn, 
    doc: docFn, 
    getDoc: getDocFn, 
    getDocFromServer: getDocFromServerFn,
    setDoc: setDocFn, 
    updateDoc: updateDocFn, 
    arrayUnion, 
    collection: collectionFn, 
    addDoc: _rawAddDocFn, 
    onSnapshot, 
    serverTimestamp: serverTimestampFn,
    query: queryFn,
    where: whereFn,
    orderBy: orderByFn,
    getDocs: getDocsFn,
    deleteDoc,
    increment,
    writeBatch: writeBatchFn,
    runTransaction: runTransactionFn
} = require('firebase/firestore');

const { getDatabase, ref, get: rtdbGet, set: rtdbSet, update: rtdbUpdate, remove: rtdbRemove } = require('firebase/database');

let rtdb; // Instancia global de Realtime Database
let economyDb = null; // Instancia de cartera compartida (siempre zero-strom-web para que Música y Juegos compartan puntos)
let economyAuthPromise = Promise.resolve();
let economyAuthInstance = null;
let activeProfileProjectId = '';

const SHARED_ECONOMY_FB_CONFIG = {
    apiKey:            "AIzaSyA6c3EaIvuPEfM6sTV0YHqCBHuz35ZmNIU",
    authDomain:        "zero-strom-web.firebaseapp.com",
    projectId:         "zero-strom-web",
    storageBucket:     "zero-strom-web.firebasestorage.app",
    messagingSenderId: "758369466349",
    appId:             "1:758369466349:web:f2ced362a5a049c70b59e4",
    databaseURL:       "https://zero-strom-web-default-rtdb.firebaseio.com"
};

function getEconomyDb() {
    return economyDb || db;
}

async function ensureEconomyAuth(timeoutMs = 2500) {
    try {
        const econDb = getEconomyDb();
        if (!econDb) return;
        const waits = [];
        if (firebaseAuthPromise && typeof firebaseAuthPromise.then === 'function') {
            waits.push(firebaseAuthPromise);
        }
        if (econDb !== db && economyAuthPromise && typeof economyAuthPromise.then === 'function') {
            waits.push(economyAuthPromise);
        }
        if (waits.length > 0) {
            await Promise.race([Promise.all(waits), new Promise((r) => setTimeout(r, timeoutMs))]);
        }
        if (econDb !== db && economyAuthInstance && !economyAuthInstance.currentUser) {
            const { signInAnonymously } = require('firebase/auth');
            economyAuthPromise = signInAnonymously(economyAuthInstance).catch((e) => {
                console.warn('⚠️ [Cartera Compartida] Reintento auth anónima falló:', e && e.message ? e.message : String(e));
            });
            await Promise.race([economyAuthPromise, new Promise((r) => setTimeout(r, timeoutMs))]);
        }
    } catch (_) {}
}

function isGamingEconomyOrigin() {
    try {
        if (typeof activeProfile === 'string' && /(?:game|jueg|gaming)/i.test(activeProfile)) return true;
        if (activeProfileProjectId === 'zer0-gaming') return true;
    } catch (_) {}
    return false;
}

function initSharedEconomyDb(activeFbCfg) {
    try {
        activeProfileProjectId = String((activeFbCfg && activeFbCfg.projectId) || '').trim();
        if (!activeFbCfg || activeFbCfg.projectId === SHARED_ECONOMY_FB_CONFIG.projectId) {
            economyDb = db;
            economyAuthInstance = null;
            economyAuthPromise = firebaseAuthPromise || Promise.resolve();
            return economyDb;
        }
        const { getApps } = require('firebase/app');
        const { getAuth, signInAnonymously } = require('firebase/auth');
        let econApp = getApps().find((a) => a.name === 'zero-economy-wallet');
        if (!econApp) {
            econApp = initializeApp(SHARED_ECONOMY_FB_CONFIG, 'zero-economy-wallet');
        }
        economyDb = getFirestoreFn(econApp);
        try {
            const econAuth = getAuth(econApp);
            economyAuthInstance = econAuth;
            economyAuthPromise = signInAnonymously(econAuth).catch((e) => {
                console.warn('⚠️ [Cartera Compartida] Auth anónima falló:', e && e.message ? e.message : String(e));
            });
        } catch (_) {
            economyAuthInstance = null;
            economyAuthPromise = Promise.resolve();
        }
        console.log(`💳 [Cartera Compartida] Perfil [${activeProfile}] conectado a la cartera global Zero FM (${SHARED_ECONOMY_FB_CONFIG.projectId}) — overlays locales siguen en ${activeFbCfg.projectId}.`);
        return economyDb;
    } catch (e) {
        console.warn('⚠️ [Cartera Compartida] Error inicializando cartera compartida, usando DB del perfil:', e && e.message ? e.message : e);
        economyDb = db;
        economyAuthInstance = null;
        return economyDb;
    }
}

const pointsCmdCooldowns = new Map();
const pointsCmdRamCache = new Map(); // userKey -> { pts, ts }
const POINTS_CMD_COOLDOWN_MS = 20000;
const POINTS_CMD_CACHE_TTL_MS = 30000;

// --- ESPEJO EN TIEMPO REAL PARA OVERLAYS (0 CUOTA FIRESTORE EN TIKTOK LIVE STUDIO) ---
const RTDB_OVERLAY_DOC_MAP = {
    'globalStats/general': 'liveOverlays/general',
    'globalStats/topLikers': 'liveOverlays/topLikers',
    'globalStats/topGifters': 'liveOverlays/topGifters',
    'systemConfig/goalOverlayConfig': 'liveOverlays/goalConfig',
    'systemConfig/overlayAlertsConfig': 'liveOverlays/alertsConfig',
    'systemConfig/lastEventsConfig': 'liveOverlays/lastEventsConfig',
    'systemConfig/rewardsConfig': 'liveOverlays/rewardsConfig',
    'systemConfig/timerConfig': 'liveOverlays/timerConfig'
};
let _lastCiderRtdbPushMs = 0;
let _lastCiderRtdbSig = '';

function mirrorCiderNowPlayingToRtdb(force = false) {
    if (!rtdb || !liveCiderNowPlaying || !liveCiderNowPlaying.song) return;
    const nowMs = Date.now();
    const sig = `${liveCiderNowPlaying.song}|${liveCiderNowPlaying.artist}|${liveCiderNowPlaying.isPlaying}|${liveCiderNowPlaying.requester || ''}|${liveCiderNowPlaying.badge || ''}`;
    if (!force && sig === _lastCiderRtdbSig && (nowMs - _lastCiderRtdbPushMs) < 5000) return;
    _lastCiderRtdbSig = sig;
    _lastCiderRtdbPushMs = nowMs;
    try {
        const clean = sanitizeForRtdb({
            ...liveCiderNowPlaying,
            ciderUrl: getCiderUrl ? getCiderUrl() : '',
            _rtdbUpdatedAt: nowMs
        });
        if (clean && typeof clean === 'object') {
            rtdbSet(ref(rtdb, 'liveOverlays/ciderNowPlaying'), clean).catch(err => logRtdbOverlayErr('liveOverlays/ciderNowPlaying', err));
        }
    } catch (_) {}
}

const DEFAULT_ECONOMY_REWARDS = [
    { id: 'next', name: 'NEXT', description: 'Tu canción será la siguiente en reproducirse', cost: 690, icon: '⏭️' },
    { id: 'two_songs', name: '2 CANCIONES', description: 'Pide dos canciones que se reproducirán seguidas', cost: 3600, icon: '🎵' },
    { id: 'next_v2', name: 'NEXT V2', description: 'Interrumpe la canción actual y reproduce la tuya', cost: 1000, icon: '⚡' },
    { id: 'vip_day', name: 'VIP POR 1 DÍA', description: 'Obtén beneficios VIP por 24 horas', cost: 1500, icon: '👑' },
    { id: 'become_fan', name: 'CONVIÉRTETE EN VIP', description: 'Obtén el estado VIP permanente', cost: 21000, icon: '👑' },
    { id: 'weekly_priority', name: 'PRIORIDAD SEMANAL', description: 'Tus canciones tendrán prioridad por una semana (1 canción)', cost: 6000, icon: '🌟' },
    { id: 'custom_badge', name: 'INSIGNIA PERSONALIZADA', description: 'Crea una insignia personalizada para tu perfil', cost: 12000, icon: '🏆' },
    { id: 'points_shield_vault', name: 'BÓVEDA DE PROTECCIÓN (180 DÍAS)', description: 'Blinda tus puntos contra inactividad por 180 días y te permite conservar hasta el 65% (máx. 6,000 pts) al cerrar la temporada anual.', cost: 33000, icon: '🛡️', cooldownType: 'none', durationDays: 180 },
    { id: 'roulette_spin_1', name: 'ESPACIO EN RULETA', description: 'Compra 1 espacio extra en la ruleta actual. Válido solo para 1 ruleta (máx. 10 espacios por ruleta).', cost: 75, icon: '🎡', cooldownType: 'none' },
    { id: 'roulette_spin_3', name: '3 ESPACIOS EN RULETA', description: 'Compra 3 espacios extra en la ruleta actual. Válido solo para 1 ruleta (máx. 10 espacios por ruleta).', cost: 200, icon: '🎡', cooldownType: 'none' }
];

// --- MOTOR DE TEMPORADAS ANUALES, ESCUDO DE ACTIVIDAD Y BÓVEDA DE PROTECCIÓN ---
const DEFAULT_SEASON_ECONOMY_CONFIG = {
    enabled: true,
    dryRunOnly: true, // Modo Aviso por defecto hasta que el streamer lo active en Enero 2027
    currentSeasonId: '2027',
    seasonName: 'Temporada 2027',
    seasonStart: '2027-01-01',
    seasonEnd: '2027-12-31',
    shieldActivationDate: '2027-01-01',
    inactivityGraceDays: 45,
    vipInactivityGraceDays: 90,
    decayPercent: 15,
    decayIntervalDays: 15,
    protectedFloorPoints: 100,
    carryoverNormalPct: 20,
    carryoverNormalCap: 1500,
    carryoverVipPct: 35,
    carryoverVipCap: 3000,
    vaultCarryoverPct: 65,
    vaultCarryoverCap: 6000,
    vaultDurationDays: 180
};
let seasonEconomyConfig = { ...DEFAULT_SEASON_ECONOMY_CONFIG };

function normalizeSeasonEconomyConfig(raw = {}) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const clampNum = (v, def, min, max) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return def;
        return Math.max(min, Math.min(max, Math.round(n)));
    };
    const safeDateStr = (v, def) => {
        const s = String(v || '').trim();
        return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : def;
    };
    const seasonId = String(src.currentSeasonId || DEFAULT_SEASON_ECONOMY_CONFIG.currentSeasonId).trim() || '2027';
    return {
        enabled: src.enabled !== false,
        dryRunOnly: src.dryRunOnly !== undefined ? Boolean(src.dryRunOnly) : true,
        currentSeasonId: seasonId,
        seasonName: String(src.seasonName || `Temporada ${seasonId}`).trim(),
        seasonStart: safeDateStr(src.seasonStart, `${seasonId}-01-01`),
        seasonEnd: safeDateStr(src.seasonEnd, `${seasonId}-12-31`),
        shieldActivationDate: safeDateStr(src.shieldActivationDate, '2027-01-01'),
        inactivityGraceDays: clampNum(src.inactivityGraceDays, 45, 7, 365),
        vipInactivityGraceDays: clampNum(src.vipInactivityGraceDays, 90, 14, 365),
        decayPercent: clampNum(src.decayPercent, 15, 1, 90),
        decayIntervalDays: clampNum(src.decayIntervalDays, 15, 1, 90),
        protectedFloorPoints: clampNum(src.protectedFloorPoints, 100, 0, 5000),
        carryoverNormalPct: clampNum(src.carryoverNormalPct, 20, 0, 100),
        carryoverNormalCap: clampNum(src.carryoverNormalCap, 1500, 0, 50000),
        carryoverVipPct: clampNum(src.carryoverVipPct, 35, 0, 100),
        carryoverVipCap: clampNum(src.carryoverVipCap, 3000, 0, 100000),
        vaultCarryoverPct: clampNum(src.vaultCarryoverPct, 65, 0, 100),
        vaultCarryoverCap: clampNum(src.vaultCarryoverCap, 6000, 0, 200000),
        vaultDurationDays: clampNum(src.vaultDurationDays, 180, 15, 730)
    };
}

function parseAnyTimestampMs(val) {
    if (!val) return 0;
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (val instanceof Date) return val.getTime();
    if (typeof val.toMillis === 'function') {
        try { return val.toMillis(); } catch (_) { return 0; }
    }
    if (typeof val.seconds === 'number') return val.seconds * 1000;
    if (typeof val === 'string') {
        const ms = Date.parse(val);
        return Number.isFinite(ms) ? ms : 0;
    }
    return 0;
}

async function loadSeasonEconomyConfig() {
    const econDb = getEconomyDb();
    if (!econDb) return seasonEconomyConfig;
    try {
        const snap = await getDocFn(docFn(econDb, 'systemConfig', 'seasonEconomyConfig'));
        if (snap && snap.exists()) {
            seasonEconomyConfig = normalizeSeasonEconomyConfig(snap.data() || {});
        }
    } catch (e) {
        console.warn('⚠️ [SeasonEconomy] Error leyendo seasonEconomyConfig:', e && e.message ? e.message : e);
    }
    return seasonEconomyConfig;
}

async function saveSeasonEconomyConfig(patch = {}) {
    const econDb = getEconomyDb();
    const next = normalizeSeasonEconomyConfig({ ...seasonEconomyConfig, ...(patch || {}) });
    seasonEconomyConfig = next;
    if (econDb) {
        await setDocFn(docFn(econDb, 'systemConfig', 'seasonEconomyConfig'), {
            ...next,
            updatedAt: new Date().toISOString()
        }, { merge: true });
    }
    return next;
}

function isUserVipOrSuperFanDoc(userData) {
    if (!userData || typeof userData !== 'object') return false;
    return Boolean(
        userData.isVip === true ||
        userData.isPaidSubscriber === true ||
        userData.isSuperFan === true ||
        userData.isSubscriber === true ||
        userData.gamezIsPaidSubscriber === true ||
        userData.gamezIsSuperFan === true ||
        (userData.gamification && userData.gamification.stats && userData.gamification.stats.isVip === true)
    );
}

function computeUserDecayStatus(userData, cfg, nowMs = Date.now()) {
    const DAY_MS = 86400000;
    const totalPoints = Math.max(0, Math.floor(Number((userData && userData.totalPoints) || 0)));
    const isVip = isUserVipOrSuperFanDoc(userData);
    const graceDays = isVip ? cfg.vipInactivityGraceDays : cfg.inactivityGraceDays;
    const activationMs = Date.parse(`${cfg.shieldActivationDate}T00:00:00Z`) || Date.parse('2027-01-01T00:00:00Z');
    const vaultUntilMs = parseAnyTimestampMs(userData && userData.pointsProtectedUntil);
    const hasActiveVault = vaultUntilMs > nowMs;

    const latestActivityRaw = Math.max(
        parseAnyTimestampMs(userData && userData.lastEconomyActivityAt),
        parseAnyTimestampMs(userData && userData.lastLikeActivity),
        parseAnyTimestampMs(userData && userData.lastActiveAt),
        parseAnyTimestampMs(userData && userData.lastCheckIn),
        parseAnyTimestampMs(userData && userData.lastUpdated),
        parseAnyTimestampMs(userData && userData.updatedAt)
    );
    const effectiveBaseMs = Math.max(activationMs, latestActivityRaw || activationMs);

    if (hasActiveVault) {
        return {
            status: 'vault',
            isVip,
            hasActiveVault: true,
            totalPoints,
            inactiveDays: 0,
            daysRemaining: Math.ceil((vaultUntilMs - nowMs) / DAY_MS),
            protectedUntilIso: new Date(vaultUntilMs).toISOString(),
            pointsToDeduct: 0
        };
    }

    if (nowMs < activationMs) {
        return {
            status: 'preseason',
            isVip,
            hasActiveVault: false,
            totalPoints,
            inactiveDays: 0,
            daysRemaining: Math.ceil((activationMs + graceDays * DAY_MS - nowMs) / DAY_MS),
            protectedUntilIso: new Date(activationMs + graceDays * DAY_MS).toISOString(),
            pointsToDeduct: 0
        };
    }

    const inactiveDays = Math.max(0, Math.floor((nowMs - effectiveBaseMs) / DAY_MS));
    const protectedUntilMs = effectiveBaseMs + graceDays * DAY_MS;

    if (totalPoints <= cfg.protectedFloorPoints || inactiveDays <= graceDays) {
        return {
            status: totalPoints <= cfg.protectedFloorPoints ? 'floor_protected' : 'active',
            isVip,
            hasActiveVault: false,
            totalPoints,
            inactiveDays,
            daysRemaining: Math.max(0, Math.ceil((protectedUntilMs - nowMs) / DAY_MS)),
            protectedUntilIso: new Date(protectedUntilMs).toISOString(),
            pointsToDeduct: 0
        };
    }

    const lastDecayMs = parseAnyTimestampMs(userData && userData.lastDecayAppliedAt);
    const intervalMs = cfg.decayIntervalDays * DAY_MS;
    const eligibleSinceMs = Math.max(protectedUntilMs, lastDecayMs);
    if (lastDecayMs > effectiveBaseMs && (nowMs - lastDecayMs) < intervalMs) {
        return {
            status: 'decay_cooldown',
            isVip,
            hasActiveVault: false,
            totalPoints,
            inactiveDays,
            daysRemaining: 0,
            protectedUntilIso: new Date(protectedUntilMs).toISOString(),
            pointsToDeduct: 0
        };
    }

    const maxDeductible = Math.max(0, totalPoints - cfg.protectedFloorPoints);
    const rawDeduct = Math.max(1, Math.round(totalPoints * (cfg.decayPercent / 100)));
    const pointsToDeduct = Math.min(maxDeductible, rawDeduct);

    return {
        status: 'decay_due',
        isVip,
        hasActiveVault: false,
        totalPoints,
        inactiveDays,
        daysRemaining: 0,
        protectedUntilIso: new Date(protectedUntilMs).toISOString(),
        eligibleSinceIso: new Date(eligibleSinceMs).toISOString(),
        pointsToDeduct
    };
}

async function runInactivityDecaySweep({ apply = false } = {}) {
    const econDb = getEconomyDb();
    if (!econDb) throw new Error('Cartera compartida no inicializada.');
    const cfg = await loadSeasonEconomyConfig();
    const nowMs = Date.now();
    const snap = await getDocs(collection(econDb, 'userStats'));
    const affected = [];
    let totalPointsWouldDeduct = 0;
    let vaultProtectedCount = 0;
    let activeCount = 0;

    snap.forEach((docSnap) => {
        const d = docSnap.data() || {};
        const st = computeUserDecayStatus(d, cfg, nowMs);
        if (st.hasActiveVault) vaultProtectedCount++;
        else if (st.status === 'active' || st.status === 'preseason' || st.status === 'floor_protected') activeCount++;
        if (st.pointsToDeduct > 0) {
            totalPointsWouldDeduct += st.pointsToDeduct;
            affected.push({
                id: docSnap.id,
                displayName: String(d.displayName || docSnap.id),
                isVip: st.isVip,
                inactiveDays: st.inactiveDays,
                currentPoints: st.totalPoints,
                pointsToDeduct: st.pointsToDeduct,
                newPoints: Math.max(cfg.protectedFloorPoints, st.totalPoints - st.pointsToDeduct)
            });
        }
    });

    affected.sort((a, b) => b.pointsToDeduct - a.pointsToDeduct);

    const canActuallyApply = Boolean(apply && cfg.enabled && !cfg.dryRunOnly && nowMs >= (Date.parse(`${cfg.shieldActivationDate}T00:00:00Z`) || 0));
    let appliedCount = 0;
    if (canActuallyApply && affected.length > 0) {
        const CHUNK = 400;
        for (let i = 0; i < affected.length; i += CHUNK) {
            const slice = affected.slice(i, i + CHUNK);
            const batch = writeBatch(econDb);
            slice.forEach((item) => {
                batch.set(docFn(econDb, 'userStats', item.id), {
                    totalPoints: increment(-item.pointsToDeduct),
                    totalInactivityDecay: increment(item.pointsToDeduct),
                    lastDecayAppliedAt: serverTimestampFn()
                }, { merge: true });
            });
            await batch.commit();
            appliedCount += slice.length;
        }
        console.log(`⏳ [SeasonEconomy] Barrido de inactividad aplicado: ${appliedCount} usuarios (-${totalPointsWouldDeduct} pts totales).`);
    }

    return {
        ok: true,
        applied: canActuallyApply,
        dryRunOnly: cfg.dryRunOnly,
        config: cfg,
        totalUsersScanned: snap.size,
        activeCount,
        vaultProtectedCount,
        affectedCount: affected.length,
        appliedCount,
        totalPointsWouldDeduct,
        preview: affected.slice(0, 50)
    };
}

function computeSeasonTierBadge(seasonId, points, rank) {
    if (rank > 0 && rank <= 3) return { id: `season_${seasonId}_legend`, label: `🏆 Leyenda T${seasonId}`, tier: 'legend' };
    if (points >= 3000 || (rank > 0 && rank <= 10)) return { id: `season_${seasonId}_gold`, label: `🥇 Oro T${seasonId}`, tier: 'gold' };
    if (points >= 500) return { id: `season_${seasonId}_silver`, label: `🥈 Plata T${seasonId}`, tier: 'silver' };
    return { id: `season_${seasonId}_bronze`, label: `🥉 Bronce T${seasonId}`, tier: 'bronze' };
}

async function computeSeasonRolloverPlan(cfgOverride = null) {
    const econDb = getEconomyDb();
    if (!econDb) throw new Error('Cartera compartida no inicializada.');
    const cfg = cfgOverride ? normalizeSeasonEconomyConfig(cfgOverride) : await loadSeasonEconomyConfig();
    const nowMs = Date.now();
    const archiveRef = docFn(econDb, 'seasonArchives', cfg.currentSeasonId);
    const archiveSnap = await getDocFn(archiveRef);
    const alreadyClosed = Boolean(archiveSnap && archiveSnap.exists());

    const snap = await getDocs(collection(econDb, 'userStats'));
    const allUsers = [];
    snap.forEach((docSnap) => {
        const d = docSnap.data() || {};
        const pts = Math.max(0, Math.floor(Number(d.totalPoints || 0)));
        if (pts <= 0) return;
        const isVip = isUserVipOrSuperFanDoc(d);
        const vaultUntilMs = parseAnyTimestampMs(d.pointsProtectedUntil);
        const hasVault = vaultUntilMs > nowMs || String(d.seasonShieldId || '') === cfg.currentSeasonId;

        let carryover = pts;
        let rule = 'floor';
        if (pts > cfg.protectedFloorPoints) {
            if (hasVault) {
                carryover = Math.min(cfg.vaultCarryoverCap, Math.max(cfg.protectedFloorPoints, Math.round(pts * (cfg.vaultCarryoverPct / 100))));
                rule = 'vault';
            } else if (isVip) {
                carryover = Math.min(cfg.carryoverVipCap, Math.max(cfg.protectedFloorPoints, Math.round(pts * (cfg.carryoverVipPct / 100))));
                rule = 'vip';
            } else {
                carryover = Math.min(cfg.carryoverNormalCap, Math.max(cfg.protectedFloorPoints, Math.round(pts * (cfg.carryoverNormalPct / 100))));
                rule = 'normal';
            }
        }
        carryover = Math.min(pts, carryover);
        allUsers.push({
            id: docSnap.id,
            displayName: String(d.displayName || docSnap.id),
            isVip,
            hasVault,
            rule,
            currentPoints: pts,
            carryoverPoints: carryover,
            pointsBurned: Math.max(0, pts - carryover),
            existingBadges: Array.isArray(d.seasonBadges) ? d.seasonBadges : []
        });
    });

    allUsers.sort((a, b) => b.currentPoints - a.currentPoints);
    allUsers.forEach((u, idx) => {
        u.rank = idx + 1;
        u.badge = computeSeasonTierBadge(cfg.currentSeasonId, u.currentPoints, u.rank);
    });

    const totalCurrentPoints = allUsers.reduce((s, u) => s + u.currentPoints, 0);
    const totalCarryoverPoints = allUsers.reduce((s, u) => s + u.carryoverPoints, 0);
    const nextYearNum = (parseInt(cfg.currentSeasonId, 10) || 2027) + 1;

    return {
        ok: true,
        alreadyClosed,
        seasonId: cfg.currentSeasonId,
        seasonName: cfg.seasonName,
        nextSeasonId: String(nextYearNum),
        config: cfg,
        usersAffected: allUsers.length,
        vaultUsersCount: allUsers.filter(u => u.hasVault).length,
        vipUsersCount: allUsers.filter(u => u.isVip && !u.hasVault).length,
        totalCurrentPoints,
        totalCarryoverPoints,
        totalPointsCleared: Math.max(0, totalCurrentPoints - totalCarryoverPoints),
        hallOfFame: allUsers.slice(0, 10).map(u => ({
            rank: u.rank,
            id: u.id,
            displayName: u.displayName,
            finalPoints: u.currentPoints,
            carryoverPoints: u.carryoverPoints,
            rule: u.rule,
            badge: u.badge
        })),
        users: allUsers
    };
}

async function executeSeasonRollover() {
    const econDb = getEconomyDb();
    if (!econDb) throw new Error('Cartera compartida no inicializada.');
    const plan = await computeSeasonRolloverPlan();
    if (plan.alreadyClosed) {
        throw new Error(`La ${plan.seasonName} (${plan.seasonId}) ya fue cerrada anteriormente.`);
    }

    const closedAtIso = new Date().toISOString();
    const CHUNK = 400;
    for (let i = 0; i < plan.users.length; i += CHUNK) {
        const slice = plan.users.slice(i, i + CHUNK);
        const batch = writeBatch(econDb);
        slice.forEach((u) => {
            const nextBadges = Array.from(new Set([...(u.existingBadges || []), u.badge.id]));
            batch.set(docFn(econDb, 'userStats', u.id), {
                totalPoints: u.carryoverPoints,
                totalInactivityDecay: 0,
                seasonShieldId: '',
                seasonBadges: nextBadges,
                lastEconomyActivityAt: serverTimestampFn(),
                [`seasonHistory.${plan.seasonId}`]: {
                    seasonId: plan.seasonId,
                    seasonName: plan.seasonName,
                    finalPoints: u.currentPoints,
                    carryoverPoints: u.carryoverPoints,
                    rank: u.rank,
                    rule: u.rule,
                    badgeId: u.badge.id,
                    badgeLabel: u.badge.label,
                    closedAt: closedAtIso
                }
            }, { merge: true });
        });
        await batch.commit();
    }

    await setDocFn(docFn(econDb, 'seasonArchives', plan.seasonId), {
        seasonId: plan.seasonId,
        seasonName: plan.seasonName,
        closedAt: closedAtIso,
        usersAffected: plan.usersAffected,
        totalCurrentPoints: plan.totalCurrentPoints,
        totalCarryoverPoints: plan.totalCarryoverPoints,
        totalPointsCleared: plan.totalPointsCleared,
        hallOfFame: plan.hallOfFame
    }, { merge: true });

    const nextCfg = await saveSeasonEconomyConfig({
        currentSeasonId: plan.nextSeasonId,
        seasonName: `Temporada ${plan.nextSeasonId}`,
        seasonStart: `${plan.nextSeasonId}-01-01`,
        seasonEnd: `${plan.nextSeasonId}-12-31`,
        shieldActivationDate: `${plan.nextSeasonId}-01-01`
    });

    console.log(`🏆 [SeasonEconomy] ${plan.seasonName} cerrada con éxito (${plan.usersAffected} usuarios). Nueva temporada activa: ${nextCfg.seasonName}.`);
    return {
        ok: true,
        closedSeasonId: plan.seasonId,
        usersAffected: plan.usersAffected,
        hallOfFame: plan.hallOfFame,
        nextConfig: nextCfg
    };
}

let seasonDecayDailyTimer = null;
function startSeasonEconomyScheduler() {
    if (seasonDecayDailyTimer) clearInterval(seasonDecayDailyTimer);
    loadSeasonEconomyConfig().catch(() => {});
    // Revisión diaria segura (solo actúa si enabled=true, dryRunOnly=false y fecha >= shieldActivationDate)
    seasonDecayDailyTimer = setInterval(async () => {
        try {
            const cfg = await loadSeasonEconomyConfig();
            if (!cfg.enabled || cfg.dryRunOnly) return;
            const actMs = Date.parse(`${cfg.shieldActivationDate}T00:00:00Z`) || 0;
            if (Date.now() < actMs) return;
            await runInactivityDecaySweep({ apply: true });
        } catch (e) {
            console.warn('⚠️ [SeasonEconomy] Error en barrido diario:', e && e.message ? e.message : e);
        }
    }, 24 * 60 * 60 * 1000);
}

async function ensureProfileEconomyDocsOnBoot() {
    if (!db) return;
    try {
        // 1. Asegurar catálogo de recompensas/economía independiente para el perfil activo (ej. gamez / zer0-gaming)
        const rewardsRef = docFn(db, 'systemConfig', 'rewardsConfig');
        const rewardsSnap = await getDocFn(rewardsRef);
        if (!rewardsSnap || !rewardsSnap.exists()) {
            const payload = {
                cooldownType: '36_hours',
                list: DEFAULT_ECONOMY_REWARDS,
                initializedForProfile: activeProfile,
                updatedAt: new Date().toISOString()
            };
            await setDoc(rewardsRef, payload, { merge: true });
            console.log(`💰 [Economía][${activeProfile}] Catálogo inicial de recompensas creado en systemConfig/rewardsConfig.`);
        }

        // 2. Asegurar defaults de Ludo y Cápsula Split en systemConfig/overlayAlertsConfig
        const alertsRef = docFn(db, 'systemConfig', 'overlayAlertsConfig');
        const alertsSnap = await getDocFn(alertsRef);
        const existingAlerts = (alertsSnap && alertsSnap.exists()) ? (alertsSnap.data() || {}) : {};
        const missingLudoDefaults = {};
        if (existingAlerts.ludoOverlayEnabled === undefined) missingLudoDefaults.ludoOverlayEnabled = true;
        if (existingAlerts.ludoDefaultBet === undefined) missingLudoDefaults.ludoDefaultBet = 30;
        if (existingAlerts.ludoMinBet === undefined) missingLudoDefaults.ludoMinBet = 10;
        if (existingAlerts.ludoMaxBet === undefined) missingLudoDefaults.ludoMaxBet = 500;
        if (existingAlerts.ludoCooldownSeconds === undefined) missingLudoDefaults.ludoCooldownSeconds = 8;
        if (existingAlerts.adsWidgetLudoEnabled === undefined) missingLudoDefaults.adsWidgetLudoEnabled = true;
        if (existingAlerts.adsWidgetLudoMode === undefined) missingLudoDefaults.adsWidgetLudoMode = 'split-dynamic';
        if (existingAlerts.mysteryCardEnabled === undefined) missingLudoDefaults.mysteryCardEnabled = true;
        if (existingAlerts.mysteryCardAutoEnabled === undefined) missingLudoDefaults.mysteryCardAutoEnabled = true;
        if (existingAlerts.mysteryCardAutoIntervalMin === undefined) missingLudoDefaults.mysteryCardAutoIntervalMin = 15;
        if (existingAlerts.mysteryCardMin === undefined) missingLudoDefaults.mysteryCardMin = 1;
        if (existingAlerts.mysteryCardMax === undefined) missingLudoDefaults.mysteryCardMax = 30;
        if (existingAlerts.mysteryCardDurationSec === undefined) missingLudoDefaults.mysteryCardDurationSec = 75;
        if (existingAlerts.mysteryCardEntryCost === undefined) missingLudoDefaults.mysteryCardEntryCost = 20;
        if (existingAlerts.mysteryCardBasePrize === undefined) missingLudoDefaults.mysteryCardBasePrize = 200;
        if (existingAlerts.mysteryCardCarryoverEnabled === undefined) missingLudoDefaults.mysteryCardCarryoverEnabled = true;
        if (existingAlerts.topLikerShoutoutEnabled === undefined) missingLudoDefaults.topLikerShoutoutEnabled = true;
        if (existingAlerts.topLikerShoutoutIntervalSec === undefined) missingLudoDefaults.topLikerShoutoutIntervalSec = 240;
        if (existingAlerts.topLikerMinLikes === undefined) missingLudoDefaults.topLikerMinLikes = 50;
        if (existingAlerts.topLikerRewardChancePct === undefined) missingLudoDefaults.topLikerRewardChancePct = 45;
        if (Object.keys(missingLudoDefaults).length > 0) {
            await setDoc(alertsRef, missingLudoDefaults, { merge: true });
            console.log(`🎰 [Economía][${activeProfile}] Defaults de Ludo/Cápsula inicializados en overlayAlertsConfig.`);
        }

        // 3. Asegurar lastEventsConfig si falta
        const lastEvRef = docFn(db, 'systemConfig', 'lastEventsConfig');
        const lastEvSnap = await getDocFn(lastEvRef);
        if (!lastEvSnap || !lastEvSnap.exists()) {
            await setDoc(lastEvRef, {
                showFollow: true,
                showLike: true,
                showGift: true,
                showSubscribe: true,
                showShare: true,
                updatedAt: new Date().toISOString()
            }, { merge: true });
        }
    } catch (e) {
        console.warn(`⚠️ [Economía][${activeProfile}] No se pudieron verificar/inicializar docs de economía:`, e && e.message ? e.message : e);
    }
}
const _rtdbAlertKeys = [];
const _rtdbWelcomeKeys = [];
let _rtdbPermWarned = false;

function sanitizeForRtdb(val, depth = 0) {
    if (depth > 8 || val === undefined || typeof val === 'function') return undefined;
    if (val === null || typeof val === 'string' || typeof val === 'boolean') return val;
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (val instanceof Date) return val.toISOString();
    if (typeof val.toMillis === 'function') {
        try { return new Date(val.toMillis()).toISOString(); } catch (_) { return Date.now(); }
    }
    // Detectar FieldValue sentinels de Firestore (serverTimestamp, increment, deleteField, etc.)
    if (typeof val === 'object' && typeof val._methodName === 'string') {
        if (val._methodName === 'serverTimestamp') return new Date().toISOString();
        return undefined;
    }
    if (Array.isArray(val)) {
        const arr = [];
        for (let i = 0; i < val.length; i++) {
            const cleanItem = sanitizeForRtdb(val[i], depth + 1);
            if (cleanItem !== undefined) arr.push(cleanItem);
        }
        return arr;
    }
    if (typeof val === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(val)) {
            if (!k || /[.#$\[\]\/]/.test(k)) continue;
            const cleanV = sanitizeForRtdb(v, depth + 1);
            if (cleanV !== undefined) out[k] = cleanV;
        }
        return out;
    }
    return undefined;
}

function logRtdbOverlayErr(ctx, err) {
    const msg = String((err && err.message) || err || '');
    if (msg.toLowerCase().includes('permission_denied') || msg.toLowerCase().includes('permission denied')) {
        if (!_rtdbPermWarned) {
            _rtdbPermWarned = true;
            console.warn(`⚠️ [RTDB Overlays] Permiso denegado al escribir (${ctx}). Verifica las reglas de Realtime Database en Firebase Console.`);
        }
        return;
    }
    console.warn(`⚠️ [RTDB Overlays] Error en ${ctx}:`, msg);
}

function mirrorOverlayDocToRtdb(docPath, data, merge = false) {
    if (!rtdb || !docPath || !data) return;
    const rtdbPath = RTDB_OVERLAY_DOC_MAP[docPath];
    if (!rtdbPath) return;
    try {
        const clean = sanitizeForRtdb(data);
        if (!clean || typeof clean !== 'object' || Object.keys(clean).length === 0) return;
        clean._rtdbUpdatedAt = Date.now();
        const op = merge ? rtdbUpdate(ref(rtdb, rtdbPath), clean) : rtdbSet(ref(rtdb, rtdbPath), clean);
        op.catch(err => logRtdbOverlayErr(rtdbPath, err));
    } catch (_) {}
}

function mirrorNotificationToRtdb(docId, rawData) {
    if (!rtdb || !rawData || typeof rawData !== 'object') return;
    try {
        const clean = sanitizeForRtdb(rawData);
        if (!clean || typeof clean !== 'object') return;
        const safeId = String(docId || `n_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`).replace(/[.#$\[\]\/]/g, '_');
        clean.id = safeId;
        clean.ts = Date.now();
        if (!clean.timestamp) clean.timestamp = new Date().toISOString();

        const isJoin = clean.type === 'join';
        const bucket = isJoin ? 'liveOverlays/welcome' : 'liveOverlays/alerts';
        const keyList = isJoin ? _rtdbWelcomeKeys : _rtdbAlertKeys;

        rtdbSet(ref(rtdb, `${bucket}/${safeId}`), clean).catch(err => logRtdbOverlayErr(bucket, err));
        keyList.push(safeId);
        // Mantener solo los últimos 15 eventos en RTDB para que el JSON pese <2 KB siempre
        while (keyList.length > 15) {
            const oldKey = keyList.shift();
            if (oldKey) rtdbRemove(ref(rtdb, `${bucket}/${oldKey}`)).catch(() => {});
        }
    } catch (_) {}
}

async function seedOverlaysToRtdbOnBoot() {
    if (!db || !rtdb) return;
    try {
        const pairs = [
            ['globalStats', 'general', 'globalStats/general'],
            ['globalStats', 'topLikers', 'globalStats/topLikers'],
            ['globalStats', 'topGifters', 'globalStats/topGifters'],
            ['systemConfig', 'goalOverlayConfig', 'systemConfig/goalOverlayConfig'],
            ['systemConfig', 'overlayAlertsConfig', 'systemConfig/overlayAlertsConfig'],
            ['systemConfig', 'lastEventsConfig', 'systemConfig/lastEventsConfig'],
            ['systemConfig', 'timerConfig', 'systemConfig/timerConfig']
        ];
        await Promise.all(pairs.map(async ([col, id, pathKey]) => {
            try {
                const snap = await getDocFn(docFn(db, col, id));
                if (snap && snap.exists()) {
                    mirrorOverlayDocToRtdb(pathKey, snap.data() || {}, false);
                }
            } catch (_) {}
        }));
        publishMysteryCardToRtdb();
        // Podar alertas viejas acumuladas en liveOverlays/alerts para mantener JSON liviano (<5 KB) en TikTok Live Studio
        try {
            const alertsSnap = await rtdbGet(ref(rtdb, 'liveOverlays/alerts'));
            const alertsVal = alertsSnap && alertsSnap.exists() ? alertsSnap.val() : null;
            if (alertsVal && typeof alertsVal === 'object') {
                const entries = Object.entries(alertsVal)
                    .map(([k, v]) => ({ k, ts: Number(v && v.ts) || Date.parse((v && v.timestamp) || '') || 0 }))
                    .sort((a, b) => a.ts - b.ts);
                if (entries.length > 20) {
                    const toDelete = entries.slice(0, entries.length - 15);
                    await Promise.all(toDelete.map(item => rtdbRemove(ref(rtdb, `liveOverlays/alerts/${item.k}`)).catch(() => {})));
                    console.log(`🧹 [RTDB Overlays] Podadas ${toDelete.length} alertas antiguas de liveOverlays/alerts (conservadas 15 recientes).`);
                }
            }
        } catch (_) {}
        console.log('⚡ [RTDB Overlays] Estado inicial y diseños sincronizados a Realtime Database.');
    } catch (_) {}
}

async function syncUserStatsToRtdb(userKey) {
    const econDb = getEconomyDb();
    if (!econDb || !rtdb) return;
    try {
        const normFirestoreUser = userKey.trim();
        const normRtdbUser = normFirestoreUser.toLowerCase().replace(/[.#$\[\]]/g, '_');
        
        const snap = await getDocFn(docFn(econDb, 'userStats', normFirestoreUser));
        if (!snap || !snap.exists()) return;
        const data = snap.data() || {};
        
        const rtdbUserData = {
            points: Number(data.totalPoints || 0) || 0,
            level: Number((data.gamification && data.gamification.level) || data.level || 1) || 1,
            xp: Number(data.xp || 0) || 0,
            achievements: Array.isArray(data.gamification && data.gamification.achievements) ? data.gamification.achievements : [],
            streaks: data.gamification && data.gamification.streaks ? data.gamification.streaks : { current: 0, best: 0, lastActivity: null, calendar: {} },
            stats: data.gamification && data.gamification.stats ? data.gamification.stats : { totalSongs: 0, uniqueArtists: 0, activeDays: 0, isVip: !!data.isVip },
            displayName: String(data.displayName || userKey).trim(),
            tiktokId: String(data.tiktokId || '').trim(),
            profilePic: String(data.profilePic || data.profilePhoto || '').trim(),
            lastUpdated: new Date().toISOString()
        };
        
        await rtdbSet(ref(rtdb, `liveUsers/${normRtdbUser}`), rtdbUserData);
    } catch (e) {
        console.warn(`[RTDB Sync Error] No se pudo sincronizar ${userKey} a RTDB:`, e.message);
    }
}

const rtdbSyncTimers = new Map();
function scheduleSyncUserStatsToRtdb(userKey) {
    if (!db || !rtdb || !userKey) return;
    const key = String(userKey).trim();
    if (!key) return;
    const prev = rtdbSyncTimers.get(key);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
        rtdbSyncTimers.delete(key);
        syncUserStatsToRtdb(key).catch(() => {});
    }, 2500);
    rtdbSyncTimers.set(key, timer);
}

async function setDocInterceptor(documentReference, data, options) {
    try {
        if (documentReference && documentReference.path && RTDB_OVERLAY_DOC_MAP[documentReference.path]) {
            mirrorOverlayDocToRtdb(documentReference.path, data, Boolean(options && options.merge));
        }
    } catch (_) {}
    const result = await setDocFn(documentReference, data, options);
    try {
        if (documentReference && documentReference.path && documentReference.path.startsWith('userStats/')) {
            const userKey = documentReference.id;
            scheduleSyncUserStatsToRtdb(userKey);
        }
    } catch (_) {}
    return result;
}

async function addDocInterceptor(collectionReference, data) {
    const isNotif = Boolean(collectionReference && collectionReference.path === 'notifications');
    let result = null;
    try {
        result = await _rawAddDocFn(collectionReference, data);
        if (isNotif) {
            mirrorNotificationToRtdb(result && result.id, data);
        }
        return result;
    } catch (err) {
        // Incluso si Firestore falla (ej. 429 cuota agotada), seguir enviando la alerta por RTDB
        if (isNotif) {
            mirrorNotificationToRtdb(`rtdb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, data);
        }
        throw err;
    }
}
const addDocFn = addDocInterceptor;

async function updateDocInterceptor(documentReference, ...args) {
    const result = await updateDocFn(documentReference, ...args);
    try {
        if (documentReference && documentReference.path && documentReference.path.startsWith('userStats/')) {
            const userKey = documentReference.id;
            scheduleSyncUserStatsToRtdb(userKey);
        }
    } catch (_) {}
    return result;
}

// Para usar el setDoc local interceptado en todo el script
const setDoc = setDocInterceptor;

let db; // RESTORED
let firebaseAuthPromise = Promise.resolve();

let _liveCodeCache = '';
let _liveCodeCacheAt = 0;
async function getLiveCodeCached(opts = {}) {
    const force = !!(opts && opts.force === true);
    const now = Date.now();
    if (!force && _liveCodeCacheAt && (now - _liveCodeCacheAt) < 15000) return _liveCodeCache;
    _liveCodeCacheAt = now;
    try {
        if (!db) return _liveCodeCache;
        const snap = await getDocFn(docFn(db, 'system', 'status'));
        const data = snap && typeof snap.exists === 'function' && snap.exists() ? (snap.data() || {}) : {};
        const code = String(data.liveCode || '').trim();
        _liveCodeCache = code;
    } catch (_) {}
    return _liveCodeCache;
}

function maskLiveCode(code) {
    const s = String(code || '');
    if (!s) return '';
    if (s.length <= 2) return '*'.repeat(s.length);
    const first = s.slice(0, 1);
    const last = s.slice(-1);
    return `${first}${'*'.repeat(Math.max(0, s.length - 2))}${last}`;
}

// Asignar a variables globales
getFirestore = getFirestoreFn; // RESTORED
doc = docFn;
getDoc = getDocFn;
getDocFromServer = getDocFromServerFn;
updateDoc = updateDocInterceptor;
collection = collectionFn;
addDoc = addDocFn;
serverTimestamp = serverTimestampFn;
query = queryFn;
where = whereFn;
getDocs = getDocsFn;
limit = require('firebase/firestore').limit;
writeBatch = writeBatchFn;
runTransaction = runTransactionFn;

// Lectura autoritativa estricta desde servidor:
// NUNCA cae a caché local parcial (que devuelve totalPoints=undefined -> 0 cuando hay un setDoc(merge) en vuelo).
const knownUserPointsCache = new Map(); // userKey -> lastConfirmedPoints
const userLikeStatsCache = new Map(); // userKey -> { totalLikes, totalLikesPoints, likePointsRemainder, sessionId, fetchedAt }
const userGiftRemainderCache = new Map(); // userKey -> { remainder, fetchedAt }
const GIFT_REMAINDER_CACHE_TTL_MS = 15 * 60 * 1000;

// Telemetría de salud del bot (0 cuota Firebase; expuesta en /api/status para la Torre de Control del Dashboard)
const botHealthTelemetry = {
    startedAt: Date.now(),
    lastTikTokEventAt: 0,
    lastTikTokEventType: '',
    lastFirestoreOkAt: 0,
    lastFirestore429At: 0,
    lastFirestoreError: '',
    firestoreReadsEst: 0,
    firestoreWritesEst: 0,
    likeCacheHits: 0,
    joinBurstSkipped: 0,
    watchdogReconnects: 0,
    lastBlackBoxSaveAt: 0,
    blackBoxRecovered: false
};

function trackFirestoreRead(count = 1) {
    botHealthTelemetry.firestoreReadsEst += Math.max(1, Number(count) || 1);
    botHealthTelemetry.lastFirestoreOkAt = Date.now();
}

function trackFirestoreWrite(count = 1) {
    botHealthTelemetry.firestoreWritesEst += Math.max(1, Number(count) || 1);
    botHealthTelemetry.lastFirestoreOkAt = Date.now();
}

function trackFirestoreError(err) {
    const msg = String((err && (err.code || err.message)) || err || '');
    if (!msg) return;
    botHealthTelemetry.lastFirestoreError = msg.slice(0, 140);
    if (/resource[-_ ]?exhausted|quota|429/i.test(msg)) {
        botHealthTelemetry.lastFirestore429At = Date.now();
    }
}

function isFirestoreQuotaCooldown() {
    return botHealthTelemetry.lastFirestore429At > 0 && (Date.now() - botHealthTelemetry.lastFirestore429At) < 120000;
}

function markTikTokEvent(evType) {
    botHealthTelemetry.lastTikTokEventAt = Date.now();
    if (evType) botHealthTelemetry.lastTikTokEventType = String(evType);
}

async function purgeOldNotificationsOnce() {
    if (!db || isFirestoreQuotaCooldown()) return;
    try {
        const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const q = queryFn(
            collectionFn(db, 'notifications'),
            whereFn('timestamp', '<', cutoff),
            limit(40)
        );
        const snap = await getDocsFn(q);
        trackFirestoreRead(Math.max(1, snap.size || 1));
        if (snap.empty) return;
        const batch = writeBatchFn(db);
        snap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        trackFirestoreWrite(snap.size);
        console.log(`🧹 [Auto-Purge] Eliminadas ${snap.size} notificaciones antiguas (>24h) para mantener Firestore ligero.`);
    } catch (e) {
        trackFirestoreError(e);
    }
}

function rememberUserPoints(userKey, pts) {
    const k = String(userKey || '').trim().toLowerCase();
    const n = Number(pts);
    if (!k || !Number.isFinite(n) || n < 0) return;
    if (knownUserPointsCache.size > 4000 && !knownUserPointsCache.has(k)) {
        const first = knownUserPointsCache.keys().next().value;
        if (first !== undefined) knownUserPointsCache.delete(first);
    }
    knownUserPointsCache.set(k, Math.floor(n));
    if (pointsCmdRamCache.size > 4000 && !pointsCmdRamCache.has(k)) {
        const firstP = pointsCmdRamCache.keys().next().value;
        if (firstP !== undefined) pointsCmdRamCache.delete(firstP);
    }
    pointsCmdRamCache.set(k, { pts: Math.floor(n), ts: Date.now() });
}

async function getUserStatsFresh(userRef, opts = {}) {
    const strict = Boolean(opts && opts.strict);
    const docKey = String((userRef && userRef.id) || '').trim().toLowerCase();
    const delays = [0, 180, 420, 800];
    let lastErr = null;

    for (let attempt = 0; attempt < delays.length; attempt++) {
        if (delays[attempt] > 0) {
            await new Promise((r) => setTimeout(r, delays[attempt]));
        }
        try {
            const snap = (typeof getDocFromServer === 'function')
                ? await getDocFromServer(userRef)
                : await getDoc(userRef);

            const isFromCache = Boolean(snap && snap.metadata && snap.metadata.fromCache);
            if (isFromCache) {
                lastErr = new Error('Snapshot proveniente de caché local');
                continue;
            }

            if (snap && typeof snap.exists === 'function' && snap.exists()) {
                const d = snap.data() || {};
                const knownPrev = docKey ? knownUserPointsCache.get(docKey) : undefined;
                // Si el documento existía con saldo conocido pero llegó parcial sin totalPoints, reintentar
                if (d.totalPoints === undefined && knownPrev !== undefined && knownPrev > 0 && attempt < delays.length - 1) {
                    lastErr = new Error('Snapshot parcial sin totalPoints');
                    continue;
                }
                if (typeof d.totalPoints === 'number' && Number.isFinite(d.totalPoints)) {
                    rememberUserPoints(docKey, d.totalPoints);
                }
            }
            return snap;
        } catch (err) {
            lastErr = err;
        }
    }

    if (strict) {
        console.warn(`⚠️ [getUserStatsFresh] Falló lectura autoritativa de userStats/${docKey} tras ${delays.length} intentos:`, lastErr && lastErr.message ? lastErr.message : lastErr);
        return null;
    }
    return await getDoc(userRef);
}

// La inicialización de Firebase DB Principal se realiza tras cargar el perfil activo (ver más abajo)
// -----------------------------------

// --- CONFIGURACIÓN ESTATICA Y MULTIUSUARIO ---
const PROFILES_DIR = path.join(__dirname, 'profiles');
const ACTIVE_PROFILE_FILE = path.join(PROFILES_DIR, 'active_profile.json');

// Asegurar que exista la carpeta de perfiles y los 3 perfiles estándar
if (!fs.existsSync(PROFILES_DIR)) {
    fs.mkdirSync(PROFILES_DIR, { recursive: true });
}

function ensureDefaultProfiles() {
    try {
        const defaultMusicFb = `var firebaseConfig = (typeof window !== 'undefined' && (window.ZERO_FM_FIREBASE || window.firebaseConfig)) || {
    apiKey:            "AIzaSyA6c3EaIvuPEfM6sTV0YHqCBHuz35ZmNIU",
    authDomain:        "zero-strom-web.firebaseapp.com",
    projectId:         "zero-strom-web",
    storageBucket:     "zero-strom-web.firebasestorage.app",
    messagingSenderId: "758369466349",
    appId:             "1:758369466349:web:f2ced362a5a049c70b59e4",
    databaseURL:       "https://zero-strom-web-default-rtdb.firebaseio.com"
};

if (typeof window !== 'undefined') {
    window.ZERO_FM_FIREBASE = firebaseConfig;
    window.firebaseConfig = firebaseConfig;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = firebaseConfig;
}
`;

        const defaultGamingFb = `var firebaseConfig = (typeof window !== 'undefined' && (window.ZERO_FM_FIREBASE || window.firebaseConfig)) || {
  apiKey: "AIzaSyC9zlwtUUq7eNUoZ1QVcEOY4-NI_4fKU5Y",
  authDomain: "zer0-gaming.firebaseapp.com",
  projectId: "zer0-gaming",
  storageBucket: "zer0-gaming.firebasestorage.app",
  messagingSenderId: "512862504825",
  appId: "1:512862504825:web:a0cea40d1435e74d6851a8",
  databaseURL: "https://zer0-gaming-default-rtdb.firebaseio.com",
  measurementId: "G-LTZW7V5X7P"
};

if (typeof window !== 'undefined') {
    window.ZERO_FM_FIREBASE = firebaseConfig;
    window.firebaseConfig = firebaseConfig;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = firebaseConfig;
}
`;

        const baseMusicConfig = {
            allowSubscribers: true,
            allowModerators: true,
            allowSuperFans: true,
            minCoinsForVip: 30,
            vipDurationSession: true,
            sessionId: "",
            ttTargetIdc: "",
            dashboardPort: 3000,
            ciderUrl: "http://192.168.100.7:10767",
            mockCider: false,
            requireVipForSr: false,
            allowPointsCommand: true,
            likesPerPoint: 300,
            commandAliases: ["zr", "!zr", "!sr", "!pedir", "!cancion"],
            ignoreExampleQuery: "artista cancion",
            eulerApiKey: process.env.EULER_API_KEY || ""
        };

        const profilesToEnsure = [
            { name: 'zer0ferreira', username: 'zer0ferreira', fb: defaultMusicFb, isGaming: false, createIfMissing: true },
            { name: 'zeroferreira', username: 'zeroferreira', fb: defaultMusicFb, isGaming: false, createIfMissing: false },
            { name: 'gamez', username: 'game.zer0', fb: defaultGamingFb, isGaming: true, createIfMissing: true }
        ];

        for (const p of profilesToEnsure) {
            const pDir = path.join(PROFILES_DIR, p.name);
            if (!fs.existsSync(pDir)) {
                if (!p.createIfMissing) continue;
                fs.mkdirSync(pDir, { recursive: true });
            }
            const pCfg = path.join(pDir, 'config.json');
            if (!fs.existsSync(pCfg)) {
                const cfgData = {
                    ...baseMusicConfig,
                    tiktokUsername: p.username
                };
                fs.writeFileSync(pCfg, JSON.stringify(cfgData, null, 2));
            }
            const pFb = path.join(pDir, 'firebase-config.js');
            if (!fs.existsSync(pFb)) {
                fs.writeFileSync(pFb, p.fb);
            } else {
                try {
                    const existingFbText = fs.readFileSync(pFb, 'utf8');
                    const missingDbUrl = !/databaseURL\s*:/i.test(existingFbText);
                    const wrongGamingProject = p.isGaming && /zero-strom-web/i.test(existingFbText) && !/zer0-gaming/i.test(existingFbText);
                    const wrongMusicProject = !p.isGaming && /zer0-gaming/i.test(existingFbText) && !/zero-strom-web/i.test(existingFbText);
                    if (wrongGamingProject || wrongMusicProject || missingDbUrl) {
                        fs.writeFileSync(pFb, p.fb);
                        console.log(`🔧 [Perfiles] firebase-config.js de [${p.name}] auto-reparado (${p.isGaming ? 'zer0-gaming' : 'zero-strom-web'} + databaseURL).`);
                    }
                } catch (_) {}
            }
        }

        const legacyMuzic = path.join(PROFILES_DIR, 'muzic');
        if (fs.existsSync(legacyMuzic)) {
            try {
                fs.rmSync(legacyMuzic, { recursive: true, force: true });
            } catch (_) {}
        }
    } catch (e) {
        console.warn("⚠️ Advertencia al asegurar perfiles por defecto:", e.message);
    }
}
ensureDefaultProfiles();

// Cargar perfil activo
let activeProfile = 'zer0ferreira';
if (fs.existsSync(ACTIVE_PROFILE_FILE)) {
    try {
        const raw = fs.readFileSync(ACTIVE_PROFILE_FILE, 'utf8');
        const parsed = JSON.parse(raw).activeProfile;
        if (parsed && fs.existsSync(path.join(PROFILES_DIR, parsed))) {
            activeProfile = parsed;
        } else {
            activeProfile = 'zer0ferreira';
            fs.writeFileSync(ACTIVE_PROFILE_FILE, JSON.stringify({ activeProfile: 'zer0ferreira' }, null, 2));
        }
    } catch (_) {}
}

const activeProfileDir = path.join(PROFILES_DIR, activeProfile);
if (!fs.existsSync(activeProfileDir)) {
    fs.mkdirSync(activeProfileDir);
}

const PROFILE_CONFIG_FILE = path.join(activeProfileDir, 'config.json');
const PROFILE_FB_CONFIG_FILE = path.join(activeProfileDir, 'firebase-config.js');

let config = {
    allowSubscribers: true,
    allowModerators: true,
    allowSuperFans: true,
    minCoinsForVip: 30,
    vipDurationSession: true,
    tiktokUsername: activeProfile === 'zeroferreira' ? 'zeroferreira' : activeProfile,
    sessionId: "",
    ttTargetIdc: "",
    dashboardPort: 3000,
    ciderUrl: "http://localhost:10767",
    mockCider: false,
    requireVipForSr: false,
    allowPointsCommand: true,
    likesPerPoint: 300,
    commandAliases: ["zr", "!zr", "!sr", "!pedir", "!cancion"],
    ignoreExampleQuery: "artista cancion"
};

// Si el perfil no tiene sus archivos, copiarlos de la raíz o crearlos
if (!fs.existsSync(PROFILE_CONFIG_FILE)) {
    const rootConfig = path.join(__dirname, 'config.json');
    if (fs.existsSync(rootConfig)) {
        fs.copyFileSync(rootConfig, PROFILE_CONFIG_FILE);
    } else {
        fs.writeFileSync(PROFILE_CONFIG_FILE, JSON.stringify(config, null, 2));
    }
}
if (!fs.existsSync(PROFILE_FB_CONFIG_FILE)) {
    const rootFbConfig = path.join(__dirname, 'firebase-config.js');
    if (fs.existsSync(rootFbConfig)) {
        fs.copyFileSync(rootFbConfig, PROFILE_FB_CONFIG_FILE);
    }
}

const CONFIG_FILE = PROFILE_CONFIG_FILE;

let overlayAlertsConfig = {
    controlShowGoals: false,
    controlShowLikesLock: false,
    controlShowTimer: false,
    controlShowAlerts: false,
    minLikesAlert: 100,
    likesAlertMsg: "¡Envió {likes} likes! ❤️",
    likePointsAlertMode: 'integrated',
    likePointsPillPosition: 'inside',
    likePointsGoldRing: true,
    minCoinsAlert: 1,
    giftsAlertMsg: "¡Gracias por {repeatCount}x {giftName}! 🎁",
    enableFollowAlert: true,
    followsAlertMsg: "¡gracias por seguir el canal! 👤",
    enableSubscribeAlert: true,
    subsAlertMsg: "¡gracias por suscribirte al canal! ⭐",
    welcomeOverlayEnabled: true,
    welcomeOverlayGreetingTemplate: "¡Acaba de entrar al Live! 👋",
    welcomeOverlayAllowAll: true,
    welcomeOverlayAllowFollowers: false,
    welcomeOverlayAllowSubscribers: false,
    welcomeOverlayAllowModerators: false,
    welcomeOverlayUserSounds: {},
    chatTtsEnabled: true,
    chatTtsAllowAll: true,
    chatTtsLanguage: 'es-MX',
    chatTtsSpeed: 50,
    chatTtsPitch: 50,
    chatTtsVolume: 80,
    chatTtsType: 'any',
    chatTtsCommand: 'tts',
    chatTtsMessageTemplate: '{comment}',
    enableOverlayAudio: true,
    route_audio_to: 'obs',
    chatOverlayEnabled: true,
    chatOverlayTheme: 'cyber',
    chatOverlayFontSize: 14,
    chatOverlayOpacity: 0.85,
    chatOverlayRadius: 12,
    chatOverlayAutoHide: 0,
    chatOverlayShowBadges: true,
    chatOverlayShowAvatars: true,
    chatOverlayFilterCommands: false,
    chatOverlayHighlightVip: true,
    mysteryCardEnabled: true,
    mysteryCardAutoEnabled: true,
    mysteryCardAutoIntervalMin: 15,
    mysteryCardMin: 1,
    mysteryCardMax: 30,
    mysteryCardDurationSec: 75,
    mysteryCardEntryCost: 20,
    mysteryCardBasePrize: 200,
    mysteryCardCarryoverEnabled: true,
    mysteryCardCarryoverPot: 0,
    mysteryCardCooldownSec: 3
};

// --- HELPERS PARA !zr ticket (COMPRA DE ESPACIO EN RULETA DESDE CHAT) ---
const rouletteTicketLocks = new Set();
const rouletteTicketQueues = new Map(); // userKey -> Array<async () => void>
const MAX_QUEUED_TICKETS_PER_USER = 4;
const MAX_ROULETTE_TICKETS_PER_ROUND = 10;
const MAX_ROULETTE_TICKETS_PER_DAY = MAX_ROULETTE_TICKETS_PER_ROUND;
const ROULETTE_TICKET_STEP_PCT = 0.06;
const ROULETTE_DENIED_SPAM_MAP_MAX = 2000;
const GLOBAL_DENIED_ALERT_COOLDOWN_MS = 4000;
const ROULETTE_INSUFFICIENT_RECHECK_MS = 15000;
const ROULETTE_SPIN_LOCK_MAX_MS = 20000;
const rouletteDeniedSpamMap = new Map();
let lastGlobalDeniedAlertAt = 0;
let _rouletteActiveCache = { value: null, ts: 0 };
let _rouletteLiveRealtimeActive = null;
let _rouletteLiveRoundId = '';
let _rouletteLiveIsSpinning = false;
let _rouletteLiveSpinStartedAtMs = 0;
const ROULETTE_ACTIVE_CACHE_TTL_MS = 5000;

function enqueueRouletteTicketTask(userKey, taskFn) {
    if (!userKey || typeof taskFn !== 'function') return { accepted: false, queued: 0 };
    if (!rouletteTicketLocks.has(userKey)) {
        rouletteTicketLocks.add(userKey);
        (async () => {
            try {
                await taskFn();
                while (true) {
                    const q = rouletteTicketQueues.get(userKey);
                    if (!q || q.length === 0) {
                        rouletteTicketQueues.delete(userKey);
                        break;
                    }
                    const nextTask = q.shift();
                    if (q.length === 0) rouletteTicketQueues.delete(userKey);
                    try {
                        await nextTask();
                    } catch (err) {
                        console.error(`❌ [!zr ticket] Error en tarea encolada (${userKey}):`, err);
                    }
                }
            } finally {
                rouletteTicketLocks.delete(userKey);
            }
        })();
        return { accepted: true, queued: 0 };
    }
    const q = rouletteTicketQueues.get(userKey) || [];
    if (q.length >= MAX_QUEUED_TICKETS_PER_USER) {
        return { accepted: false, queued: q.length };
    }
    q.push(taskFn);
    rouletteTicketQueues.set(userKey, q);
    return { accepted: true, queued: q.length };
}

function isRouletteSpinInProgress(state) {
    if (!state || state.isSpinning !== true) return false;
    const startedAt = Number(state.spinStartedAtMs || 0);
    if (!startedAt) return true;
    return (Date.now() - startedAt) < ROULETTE_SPIN_LOCK_MAX_MS;
}
let _rouletteTicketConfigCache = {
    roulette_spin_1: { cost: 75, name: 'ESPACIO EN RULETA' },
    roulette_spin_3: { cost: 200, name: '3 ESPACIOS EN RULETA' },
    ts: 0
};
const ROULETTE_TICKET_CONFIG_TTL_MS = 2 * 60 * 1000;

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
        parts.forEach((p) => { map[p.type] = p.value; });
        if (map.year && map.month && map.day) {
            return `${map.year}-${map.month}-${map.day}`;
        }
    } catch (_) {}
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

async function getRouletteLiveStateForTicket(opts = {}) {
    const forceFresh = Boolean(opts && opts.fresh === true);
    const now = Date.now();
    if (!forceFresh && typeof _rouletteLiveRealtimeActive === 'boolean') {
        return {
            active: _rouletteLiveRealtimeActive,
            roundId: _rouletteLiveRoundId,
            isSpinning: _rouletteLiveIsSpinning,
            spinStartedAtMs: _rouletteLiveSpinStartedAtMs
        };
    }
    if (!forceFresh && _rouletteActiveCache.ts && (now - _rouletteActiveCache.ts) < ROULETTE_ACTIVE_CACHE_TTL_MS && typeof _rouletteActiveCache.value === 'boolean') {
        return {
            active: _rouletteActiveCache.value,
            roundId: _rouletteLiveRoundId,
            isSpinning: _rouletteLiveIsSpinning,
            spinStartedAtMs: _rouletteLiveSpinStartedAtMs
        };
    }

    let resolvedActive = Boolean(overlayAlertsConfig && overlayAlertsConfig.rouletteOverlayEnabled === true);
    let resolvedRoundId = _rouletteLiveRoundId;
    let resolvedIsSpinning = _rouletteLiveIsSpinning;
    let resolvedSpinStartedAtMs = _rouletteLiveSpinStartedAtMs;

    if (db && typeof getDocFn === 'function' && typeof docFn === 'function') {
        try {
            const liveSnap = await getDocFn(docFn(db, 'sessionData', 'rouletteLive'));
            if (liveSnap && typeof liveSnap.exists === 'function' && liveSnap.exists()) {
                const liveData = liveSnap.data() || {};
                if (typeof liveData.roundId === 'string') {
                    resolvedRoundId = liveData.roundId.trim();
                    _rouletteLiveRoundId = resolvedRoundId;
                }
                if (typeof liveData.isSpinning === 'boolean') {
                    resolvedIsSpinning = liveData.isSpinning;
                    _rouletteLiveIsSpinning = resolvedIsSpinning;
                }
                if (Number.isFinite(Number(liveData.spinStartedAtMs))) {
                    resolvedSpinStartedAtMs = Number(liveData.spinStartedAtMs);
                    _rouletteLiveSpinStartedAtMs = resolvedSpinStartedAtMs;
                }
                if (typeof liveData.overlayEnabled === 'boolean') {
                    resolvedActive = liveData.overlayEnabled === true;
                    _rouletteActiveCache = { value: resolvedActive, ts: Date.now() };
                    _rouletteLiveRealtimeActive = resolvedActive;
                    return {
                        active: resolvedActive,
                        roundId: resolvedRoundId,
                        isSpinning: resolvedIsSpinning,
                        spinStartedAtMs: resolvedSpinStartedAtMs
                    };
                }
            }
        } catch (e) {
            console.warn('⚠️ [!zr ticket] Error leyendo sessionData/rouletteLive:', e.message);
        }

        try {
            const statusSnap = await getDocFn(docFn(db, 'system', 'status'));
            if (statusSnap && typeof statusSnap.exists === 'function' && statusSnap.exists()) {
                const statusData = statusSnap.data() || {};
                if (typeof statusData.rouletteOverlayEnabled === 'boolean') {
                    resolvedActive = statusData.rouletteOverlayEnabled === true;
                    _rouletteActiveCache = { value: resolvedActive, ts: Date.now() };
                    return {
                        active: resolvedActive,
                        roundId: resolvedRoundId,
                        isSpinning: resolvedIsSpinning,
                        spinStartedAtMs: resolvedSpinStartedAtMs
                    };
                }
            }
        } catch (e) {
            console.warn('⚠️ [!zr ticket] Error leyendo system/status:', e.message);
        }
    }

    resolvedActive = Boolean(overlayAlertsConfig && overlayAlertsConfig.rouletteOverlayEnabled === true);
    _rouletteActiveCache = { value: resolvedActive, ts: Date.now() };
    return {
        active: resolvedActive,
        roundId: resolvedRoundId,
        isSpinning: resolvedIsSpinning,
        spinStartedAtMs: resolvedSpinStartedAtMs
    };
}

async function isRouletteActiveForTicket(opts = {}) {
    const state = await getRouletteLiveStateForTicket(opts);
    return state.active === true;
}

async function getRouletteTicketConfig(rewardId = 'roulette_spin_1') {
    const key = rewardId === 'roulette_spin_3' ? 'roulette_spin_3' : 'roulette_spin_1';
    const defaults = {
        roulette_spin_1: { cost: 75, name: 'ESPACIO EN RULETA' },
        roulette_spin_3: { cost: 200, name: '3 ESPACIOS EN RULETA' }
    };
    const now = Date.now();
    if (_rouletteTicketConfigCache.ts && (now - _rouletteTicketConfigCache.ts) < ROULETTE_TICKET_CONFIG_TTL_MS && _rouletteTicketConfigCache[key]) {
        return { cost: _rouletteTicketConfigCache[key].cost, name: _rouletteTicketConfigCache[key].name };
    }

    const nextCache = {
        roulette_spin_1: { ...defaults.roulette_spin_1 },
        roulette_spin_3: { ...defaults.roulette_spin_3 },
        ts: Date.now()
    };

    const econDb = getEconomyDb();
    if (econDb && typeof getDocFn === 'function' && typeof docFn === 'function') {
        try {
            const snap = await getDocFn(docFn(econDb, 'systemConfig', 'rewardsConfig'));
            if (snap && typeof snap.exists === 'function' && snap.exists()) {
                const data = snap.data() || {};
                if (Array.isArray(data.list)) {
                    ['roulette_spin_1', 'roulette_spin_3'].forEach((rid) => {
                        const item = data.list.find((r) => r && String(r.id || '') === rid);
                        if (!item) return;
                        const parsedCost = Number(item.cost);
                        if (Number.isFinite(parsedCost) && parsedCost > 0) {
                            nextCache[rid].cost = Math.max(1, Math.floor(parsedCost));
                        }
                        const parsedName = String(item.name || '').trim();
                        if (parsedName) {
                            nextCache[rid].name = parsedName;
                        }
                    });
                }
            }
            _rouletteTicketConfigCache = nextCache;
            return { cost: nextCache[key].cost, name: nextCache[key].name };
        } catch (e) {
            console.warn(`⚠️ [!zr ticket] Error leyendo systemConfig/rewardsConfig (usando caché/default para ${key}):`, e.message);
            const fallback = _rouletteTicketConfigCache[key] || defaults[key];
            return { cost: fallback.cost, name: fallback.name };
        }
    }

    return { cost: defaults[key].cost, name: defaults[key].name };
}

async function getRouletteTicketCost(rewardId = 'roulette_spin_1') {
    const cfg = await getRouletteTicketConfig(rewardId);
    return cfg.cost;
}

async function getUserRouletteTicketsInRound(userKey, tiktokHandle, localDayKey, activeRoundId = '') {
    if (!db || typeof queryFn !== 'function' || typeof collectionFn !== 'function' || typeof whereFn !== 'function' || typeof getDocsFn !== 'function') {
        return 0;
    }
    const dayKey = String(localDayKey || getLocalDayKey()).trim();
    const roundId = String(activeRoundId || '').trim();
    const normUserKey = String(userKey || '').trim().replace(/^@/, '').toLowerCase();
    const normHandle = String(tiktokHandle || '').trim().replace(/^@/, '').toLowerCase();
    const keysToQuery = [];
    if (normUserKey) keysToQuery.push(normUserKey);
    if (normHandle && normHandle !== normUserKey) keysToQuery.push(normHandle);
    if (keysToQuery.length === 0) return 0;

    const validStatuses = new Set(['approved', 'pending', 'completed', 'delivered']);
    const seenDocIds = new Set();
    let totalBought = 0;

    const snaps = await Promise.all(
        keysToQuery.map((k) => getDocsFn(queryFn(collectionFn(db, 'rewardRequests'), whereFn('userKey', '==', k))))
    );

    for (const snap of snaps) {
        if (!snap || typeof snap.forEach !== 'function') continue;
        snap.forEach((docSnap) => {
            if (!docSnap || seenDocIds.has(docSnap.id)) return;
            seenDocIds.add(docSnap.id);
            const d = (typeof docSnap.data === 'function' ? docSnap.data() : null) || {};
            const rewardId = String(d.rewardId || '');
            if (rewardId !== 'roulette_spin_1' && rewardId !== 'roulette_spin_3') return;
            if (!validStatuses.has(String(d.status || ''))) return;
            if (String(d.day || '') !== dayKey) return;

            const remainingRaw = d.rouletteSpinsRemaining !== undefined && d.rouletteSpinsRemaining !== null
                ? Number(d.rouletteSpinsRemaining)
                : Number(d.rouletteSpinsTotal || 0);
            const remaining = Number.isFinite(remainingRaw) ? Math.max(0, Math.floor(remainingRaw)) : 0;
            const docRoundId = String(d.rouletteRoundId || '').trim();

            if (roundId) {
                if (docRoundId) {
                    if (docRoundId !== roundId) return;
                } else {
                    // Compatibilidad con tickets legacy sin roundId: solo cuentan si siguen activos
                    if (remaining <= 0) return;
                }
            } else {
                if (remaining <= 0) return;
            }

            const rawSpins = Number(d.rouletteSpinsTotal || remaining || 1);
            const spins = Number.isFinite(rawSpins) ? Math.max(1, Math.floor(rawSpins)) : 1;
            totalBought += spins;
        });
    }

    return totalBought;
}

const getUserRouletteTicketsToday = getUserRouletteTicketsInRound;

function setRouletteDeniedSpamEntry(userKey, entry) {
    if (!userKey) return;
    if (rouletteDeniedSpamMap.has(userKey)) {
        rouletteDeniedSpamMap.delete(userKey);
    } else if (rouletteDeniedSpamMap.size >= ROULETTE_DENIED_SPAM_MAP_MAX) {
        const oldestKey = rouletteDeniedSpamMap.keys().next().value;
        if (oldestKey !== undefined) {
            rouletteDeniedSpamMap.delete(oldestKey);
        }
    }
    rouletteDeniedSpamMap.set(userKey, entry);
}

async function handleRouletteTicketDenied({
    userKey,
    displayNameBest,
    tiktokHandle,
    profilePic,
    reason,
    currentPoints,
    nextCost,
    alreadyBought,
    spinsRequested = 1,
    remainingSlots = 0,
    localDayKey,
    roundId = ''
}) {
    const now = Date.now();
    const entry = rouletteDeniedSpamMap.get(userKey);

    // Si cambió de ronda de ruleta, limpiar el estado anti-spam del usuario automáticamente
    const activeEntry = (entry && (!roundId || !entry.roundId || entry.roundId === roundId)) ? entry : null;

    // Si estaba silenciado por intentar pack x3 y ahora intenta x1 (o viceversa y ya pasó el cooldown global), permitir re-evaluar
    const isSameOrHigherTier = !activeEntry || !activeEntry.lastDeniedSpins || spinsRequested >= activeEntry.lastDeniedSpins;
    if ((activeEntry && now < activeEntry.mutedUntil && isSameOrHigherTier) || (now - lastGlobalDeniedAlertAt) < GLOBAL_DENIED_ALERT_COOLDOWN_MS) {
        if (activeEntry && now < activeEntry.mutedUntil) {
            activeEntry.lastCheckedAt = now;
            if (reason === 'limit_reached') {
                activeEntry.reason = 'limit_reached';
                activeEntry.day = localDayKey;
                activeEntry.roundId = roundId;
            }
        }
        console.log(`🔇 [!zr ticket] Anti-spam silencioso para @${displayNameBest}`);
        return;
    }

    const strikes = (activeEntry ? activeEntry.strikes : 0) + 1;
    const muteMs = reason === 'wheel_spinning'
        ? 5000
        : (strikes === 1 ? 60000 : (strikes === 2 ? 180000 : 600000));
    setRouletteDeniedSpamEntry(userKey, {
        strikes: reason === 'wheel_spinning' ? 0 : strikes,
        lastNotifiedAt: now,
        lastCheckedAt: now,
        mutedUntil: now + muteMs,
        reason,
        lastDeniedSpins: spinsRequested,
        day: localDayKey,
        roundId
    });
    lastGlobalDeniedAlertAt = now;

    let message = `✕ @${displayNameBest} · Puntos insuficientes (${currentPoints}/${nextCost} pts)`;
    if (reason === 'limit_reached') {
        message = `✕ @${displayNameBest} · Límite ${MAX_ROULETTE_TICKETS_PER_ROUND}/${MAX_ROULETTE_TICKETS_PER_ROUND} en esta ruleta`;
    } else if (reason === 'limit_exceeded_pack') {
        message = `✕ @${displayNameBest} · Solo quedan ${remainingSlots}/${MAX_ROULETTE_TICKETS_PER_ROUND} en esta ruleta (usa !zr ticket)`;
    } else if (reason === 'wheel_spinning') {
        message = `✕ @${displayNameBest} · Ruleta girando, espera al siguiente tiro`;
    }

    console.log(`🎟️ [!zr ticket] ✕ Denegado (${reason} | x${spinsRequested} | strike ${strikes} | mute ${Math.round(muteMs / 1000)}s): ${message}`);

    if (db && typeof addDocFn === 'function' && typeof collectionFn === 'function' && typeof serverTimestampFn === 'function') {
        await addDocFn(collectionFn(db, 'notifications'), {
            type: 'roulette_ticket_denied',
            reason: reason,
            user: displayNameBest,
            uniqueId: tiktokHandle,
            profilePic: profilePic || '',
            currentPoints: currentPoints,
            cost: nextCost,
            spinsRequested: spinsRequested,
            remainingSlots: remainingSlots,
            boughtCount: alreadyBought,
            maxTickets: MAX_ROULETTE_TICKETS_PER_ROUND,
            roundId: roundId,
            message: message,
            timestamp: serverTimestampFn()
        });
    }
}

// --- MOTOR DE TRAGAMONEDAS (!zr ludo / !zr ludo <apuesta>) ---
const LUDO_SYMBOLS = [
    { id: 'zerofm',  icon: '[ZERO FM]', name: 'ZERO FM',  weight: 6,  tripleMult: 25,  pairMult: 3.5 },
    { id: 'seven',   icon: '7️⃣',       name: 'TRIPLE 7', weight: 10, tripleMult: 15,  pairMult: 2.5 },
    { id: 'diamond', icon: '💎',        name: 'DIAMANTE', weight: 14, tripleMult: 10,  pairMult: 2.0 },
    { id: 'crown',   icon: '👑',        name: 'CORONA',   weight: 19, tripleMult: 6,   pairMult: 1.6 },
    { id: 'fire',    icon: '🔥',        name: 'FUEGO',    weight: 24, tripleMult: 4,   pairMult: 1.3 },
    { id: 'cherry',  icon: '🍒',        name: 'CEREZAS',  weight: 27, tripleMult: 3,   pairMult: 1.1 }
];
const LUDO_TOTAL_WEIGHT = LUDO_SYMBOLS.reduce((sum, s) => sum + s.weight, 0);
const ludoPlayLocks = new Set();
const ludoCooldownMap = new Map(); // userKey -> lastPlayMs
const ludoDeniedCooldownMap = new Map(); // userKey -> lastDeniedMs
const LUDO_GLOBAL_DENIED_COOLDOWN_MS = 4000;
let lastGlobalLudoDeniedAt = 0;

// Semáforo de concurrencia global para avalanchas de !zr ludo (máx. 3 transacciones Firestore simultáneas)
const LUDO_MAX_CONCURRENT_TX = 3;
const LUDO_MAX_PENDING_QUEUE = 80;
let ludoActiveTxCount = 0;
const ludoPendingTxQueue = [];

function enqueueLudoServerTask(taskFn) {
    if (typeof taskFn !== 'function') return false;
    if (ludoPendingTxQueue.length >= LUDO_MAX_PENDING_QUEUE) return false;
    const runNext = () => {
        if (ludoActiveTxCount >= LUDO_MAX_CONCURRENT_TX || ludoPendingTxQueue.length === 0) return;
        const fn = ludoPendingTxQueue.shift();
        ludoActiveTxCount++;
        Promise.resolve()
            .then(() => fn())
            .catch((err) => console.error('❌ [!zr ludo] Error en cola del servidor:', err))
            .finally(() => {
                ludoActiveTxCount = Math.max(0, ludoActiveTxCount - 1);
                runNext();
            });
    };
    ludoPendingTxQueue.push(taskFn);
    runNext();
    return true;
}

function pickLudoSymbol() {
    let r = Math.random() * LUDO_TOTAL_WEIGHT;
    for (const sym of LUDO_SYMBOLS) {
        r -= sym.weight;
        if (r < 0) return sym;
    }
    return LUDO_SYMBOLS[LUDO_SYMBOLS.length - 1];
}

function rollLudoSlots(bet) {
    const s0 = pickLudoSymbol();
    const s1 = pickLudoSymbol();
    const s2 = pickLudoSymbol();
    const reels = [s0.id, s1.id, s2.id];
    const icons = [s0.icon, s1.icon, s2.icon];

    let multiplier = 0;
    let tier = 'lose';
    let matchedName = '';

    if (s0.id === s1.id && s1.id === s2.id) {
        multiplier = s0.tripleMult;
        tier = multiplier >= 10 ? 'jackpot' : 'triple';
        matchedName = s0.name;
    } else if (s0.id === s1.id || s0.id === s2.id) {
        multiplier = s0.pairMult;
        tier = 'pair';
        matchedName = s0.name;
    } else if (s1.id === s2.id) {
        multiplier = s1.pairMult;
        tier = 'pair';
        matchedName = s1.name;
    }

    const payout = multiplier > 0 ? Math.round(bet * multiplier) : 0;
    const netDelta = payout - bet;

    return { reels, icons, multiplier, payout, netDelta, tier, matchedName };
}

async function emitLudoDenied({ userKey, displayNameBest, tiktokHandle, profilePic, bet, reason, message }) {
    const now = Date.now();
    // Enfriamiento silencioso para cooldown: no quemar cuota de Firestore ni estorbar la cola visual
    if (reason === 'cooldown') {
        console.log(`🔇 [!zr ludo] Cooldown silencioso @${displayNameBest}: ${message}`);
        return;
    }
    const lastAt = ludoDeniedCooldownMap.get(userKey) || 0;
    if ((now - lastAt) < 12000 || (now - lastGlobalLudoDeniedAt) < LUDO_GLOBAL_DENIED_COOLDOWN_MS) return;
    if (ludoDeniedCooldownMap.size > 2000) {
        const first = ludoDeniedCooldownMap.keys().next().value;
        if (first !== undefined) ludoDeniedCooldownMap.delete(first);
    }
    ludoDeniedCooldownMap.set(userKey, now);
    lastGlobalLudoDeniedAt = now;

    console.log(`🎰 [!zr ludo] ✕ Denegado (${reason}) @${displayNameBest}: ${message}`);
    if (db && typeof addDocFn === 'function' && typeof collectionFn === 'function' && typeof serverTimestampFn === 'function') {
        await addDocFn(collectionFn(db, 'notifications'), {
            type: 'ludo_denied',
            reason,
            user: displayNameBest,
            uniqueId: tiktokHandle,
            profilePic: profilePic || '',
            bet,
            message,
            timestamp: serverTimestampFn()
        });
    }
}

// --- MOTOR DE ADIVINA LA CARTA (!card <num> / !carta) ---
let lastLiveChatActivityMs = 0;
let lastMysteryCardEndedAt = 0;
let mysteryCardExpireTimer = null;
let mysteryCardCloseTimer = null;
let mysteryCardAutoInterval = null;
let mysteryCardLastDupNoticeMs = 0;
const mysteryCardUserCooldownMap = new Map();
const mysteryCardTaskQueue = [];
let mysteryCardTaskRunning = false;
const deferredLudoPayloads = []; // { id, payload } encolados mientras la Carta ocupa el espacio del Ludo

const mysteryCardState = {
    status: 'idle', // 'idle' | 'active' | 'won' | 'expired'
    roundId: '',
    secretNumber: null, // SOLO EN RAM (jamás se envía a RTDB mientras status === 'active')
    revealedNumber: null,
    minNumber: 1,
    maxNumber: 30,
    entryCost: 20,
    basePrize: 200,
    carryoverPot: 0,
    potAddedThisRound: 0,
    currentPot: 200,
    startedAt: 0,
    endsAt: 0,
    durationSeconds: 75,
    triedNumbers: [],
    triedSet: new Set(),
    attemptsCount: 0,
    lastEvent: null,
    winner: null
};

function getMysteryCardConfig() {
    const cfg = overlayAlertsConfig || {};
    const minNumber = Math.max(1, Math.min(99, Math.floor(Number(cfg.mysteryCardMin) || 1)));
    const maxNumber = Math.max(minNumber + 4, Math.min(200, Math.floor(Number(cfg.mysteryCardMax) || 30)));
    const durationSeconds = Math.max(20, Math.min(300, Math.floor(Number(cfg.mysteryCardDurationSec) || 75)));
    const entryCost = Math.max(1, Math.min(500, Math.floor(Number(cfg.mysteryCardEntryCost) || 20)));
    const basePrize = Math.max(10, Math.min(10000, Math.floor(Number(cfg.mysteryCardBasePrize) || 200)));
    const autoIntervalMin = Math.max(3, Math.min(180, Math.floor(Number(cfg.mysteryCardAutoIntervalMin) || 15)));
    const cooldownSec = Math.max(1, Math.min(30, Math.floor(Number(cfg.mysteryCardCooldownSec) || 3)));
    return {
        enabled: cfg.mysteryCardEnabled !== false,
        autoEnabled: cfg.mysteryCardAutoEnabled !== false,
        autoIntervalMin,
        minNumber,
        maxNumber,
        durationSeconds,
        entryCost,
        basePrize,
        carryoverEnabled: cfg.mysteryCardCarryoverEnabled !== false,
        cooldownSec
    };
}

function isMysteryCardBlockingLudo() {
    return mysteryCardState.status === 'active' || mysteryCardState.status === 'won' || mysteryCardState.status === 'expired';
}

function buildPublicMysteryCardPayload(includeSecretForAdmin = false) {
    const isRevealed = mysteryCardState.status === 'won' || mysteryCardState.status === 'expired';
    const totalRange = Math.max(1, (mysteryCardState.maxNumber - mysteryCardState.minNumber) + 1);
    const remainingCount = Math.max(0, totalRange - mysteryCardState.triedNumbers.length);
    const payload = {
        status: mysteryCardState.status,
        roundId: mysteryCardState.roundId,
        revealedNumber: isRevealed ? mysteryCardState.revealedNumber : null,
        minNumber: mysteryCardState.minNumber,
        maxNumber: mysteryCardState.maxNumber,
        entryCost: mysteryCardState.entryCost,
        basePrize: mysteryCardState.basePrize,
        carryoverPot: mysteryCardState.carryoverPot,
        potAddedThisRound: mysteryCardState.potAddedThisRound,
        currentPot: mysteryCardState.currentPot,
        startedAt: mysteryCardState.startedAt,
        endsAt: mysteryCardState.endsAt,
        remainingMs: mysteryCardState.status === 'active' ? Math.max(0, mysteryCardState.endsAt - Date.now()) : 0,
        durationSeconds: mysteryCardState.durationSeconds,
        triedNumbers: mysteryCardState.triedNumbers.slice(-60),
        attemptsCount: mysteryCardState.attemptsCount,
        remainingCount,
        totalNumbers: totalRange,
        lastEvent: mysteryCardState.lastEvent || null,
        winner: mysteryCardState.winner || null,
        updatedAt: Date.now()
    };
    if (includeSecretForAdmin) {
        payload.secretNumber = mysteryCardState.secretNumber;
    }
    return payload;
}

function publishMysteryCardToRtdb() {
    if (!rtdb) return;
    try {
        const clean = sanitizeForRtdb(buildPublicMysteryCardPayload(false));
        if (!clean) return;
        rtdbSet(ref(rtdb, 'liveOverlays/mysteryCard'), clean)
            .catch(err => logRtdbOverlayErr('liveOverlays/mysteryCard', err));
    } catch (_) {}
}

function persistMysteryCardCarryoverPot(nextPot) {
    const safePot = Math.max(0, Math.floor(Number(nextPot) || 0));
    mysteryCardState.carryoverPot = safePot;
    overlayAlertsConfig.mysteryCardCarryoverPot = safePot;
    if (db && typeof setDoc === 'function' && typeof docFn === 'function') {
        setDoc(docFn(db, 'systemConfig', 'overlayAlertsConfig'), {
            mysteryCardCarryoverPot: safePot
        }, { merge: true }).catch(() => {});
    }
}

function flushDeferredLudoPayloads() {
    if (isMysteryCardBlockingLudo() || deferredLudoPayloads.length === 0) return;
    const queued = deferredLudoPayloads.splice(0, deferredLudoPayloads.length);
    console.log(`🎰 [Carta -> Ludo] Liberando ${queued.length} tirada(s) de !zr ludo encoladas durante la Carta.`);
    queued.forEach((item, idx) => {
        setTimeout(() => {
            if (item && item.payload) {
                mirrorNotificationToRtdb(item.id, item.payload);
            }
        }, idx * 350);
    });
}

function clearMysteryCardTimers() {
    if (mysteryCardExpireTimer) { clearTimeout(mysteryCardExpireTimer); mysteryCardExpireTimer = null; }
    if (mysteryCardCloseTimer) { clearTimeout(mysteryCardCloseTimer); mysteryCardCloseTimer = null; }
}

function returnMysteryCardToIdle() {
    clearMysteryCardTimers();
    mysteryCardState.status = 'idle';
    mysteryCardState.secretNumber = null;
    mysteryCardState.revealedNumber = null;
    mysteryCardState.potAddedThisRound = 0;
    mysteryCardState.triedNumbers = [];
    mysteryCardState.triedSet.clear();
    mysteryCardState.attemptsCount = 0;
    mysteryCardState.winner = null;
    mysteryCardState.lastEvent = null;
    mysteryCardState.startedAt = 0;
    mysteryCardState.endsAt = 0;
    const cfg = getMysteryCardConfig();
    mysteryCardState.currentPot = cfg.basePrize + (cfg.carryoverEnabled ? mysteryCardState.carryoverPot : 0);
    lastMysteryCardEndedAt = Date.now();
    publishMysteryCardToRtdb();
    setTimeout(flushDeferredLudoPayloads, 400);
}

function startMysteryCardRound(opts = {}) {
    const cfg = getMysteryCardConfig();
    if (!cfg.enabled && !opts.force) {
        return { ok: false, reason: 'disabled', message: 'Adivina la Carta está desactivado.' };
    }
    if (mysteryCardState.status === 'active' && !opts.force) {
        return { ok: false, reason: 'already_active', message: 'Ya hay una Carta Misteriosa activa.' };
    }

    clearMysteryCardTimers();
    const minNumber = opts.minNumber !== undefined ? Math.max(1, Math.min(99, Math.floor(Number(opts.minNumber) || 1))) : cfg.minNumber;
    const maxNumber = opts.maxNumber !== undefined ? Math.max(minNumber + 4, Math.min(200, Math.floor(Number(opts.maxNumber) || 30))) : cfg.maxNumber;
    const durationSeconds = opts.durationSeconds !== undefined ? Math.max(20, Math.min(300, Math.floor(Number(opts.durationSeconds) || 75))) : cfg.durationSeconds;
    const entryCost = opts.entryCost !== undefined ? Math.max(1, Math.min(500, Math.floor(Number(opts.entryCost) || 20))) : cfg.entryCost;
    const basePrize = opts.basePrize !== undefined ? Math.max(10, Math.min(10000, Math.floor(Number(opts.basePrize) || 200))) : cfg.basePrize;

    const carryover = cfg.carryoverEnabled ? Math.max(0, Math.floor(Number(mysteryCardState.carryoverPot || overlayAlertsConfig.mysteryCardCarryoverPot || 0))) : 0;
    const secretNumber = Math.floor(Math.random() * ((maxNumber - minNumber) + 1)) + minNumber;
    const now = Date.now();
    const roundId = `card_${now}_${Math.random().toString(36).slice(2, 6)}`;

    mysteryCardState.status = 'active';
    mysteryCardState.roundId = roundId;
    mysteryCardState.secretNumber = secretNumber;
    mysteryCardState.revealedNumber = null;
    mysteryCardState.minNumber = minNumber;
    mysteryCardState.maxNumber = maxNumber;
    mysteryCardState.entryCost = entryCost;
    mysteryCardState.basePrize = basePrize;
    mysteryCardState.carryoverPot = carryover;
    mysteryCardState.potAddedThisRound = 0;
    mysteryCardState.currentPot = basePrize + carryover;
    mysteryCardState.startedAt = now;
    mysteryCardState.endsAt = now + (durationSeconds * 1000);
    mysteryCardState.durationSeconds = durationSeconds;
    mysteryCardState.triedNumbers = [];
    mysteryCardState.triedSet.clear();
    mysteryCardState.attemptsCount = 0;
    mysteryCardState.winner = null;
    mysteryCardState.lastEvent = {
        id: `spawn_${now}`,
        type: 'spawn',
        user: opts.launchedBy || 'Zero FM',
        message: `¡La carta misteriosa apareció! Adivina ${minNumber}–${maxNumber} con !card <num>`,
        ts: now
    };

    console.log(`🃏 [Carta Misteriosa] ¡INICIADA! (${opts.trigger || 'manual'}) Rango ${minNumber}-${maxNumber} | Secreto: #${secretNumber} | Entrada: ${entryCost} pts | Pozo: ${mysteryCardState.currentPot} pts (${durationSeconds}s)`);
    publishMysteryCardToRtdb();

    mysteryCardExpireTimer = setTimeout(() => {
        expireMysteryCardRound(roundId);
    }, durationSeconds * 1000 + 250);

    return { ok: true, state: buildPublicMysteryCardPayload(true) };
}

function expireMysteryCardRound(roundId) {
    if (mysteryCardState.status !== 'active' || mysteryCardState.roundId !== roundId) return;
    clearMysteryCardTimers();
    const cfg = getMysteryCardConfig();
    const revealed = mysteryCardState.secretNumber;
    const now = Date.now();

    // Si carryover está activo, acumular las entradas de esta ronda al pozo guardado (si hubo entradas)
    let nextCarry = mysteryCardState.carryoverPot;
    if (cfg.carryoverEnabled) {
        nextCarry = Math.min(25000, Math.max(0, mysteryCardState.carryoverPot + mysteryCardState.potAddedThisRound));
        persistMysteryCardCarryoverPot(nextCarry);
    }

    mysteryCardState.status = 'expired';
    mysteryCardState.revealedNumber = revealed;
    mysteryCardState.lastEvent = {
        id: `exp_${now}`,
        type: 'expired',
        user: '',
        guess: revealed,
        prize: cfg.basePrize + nextCarry,
        message: `⏳ ¡Tiempo agotado! La carta era #${revealed}${cfg.carryoverEnabled && nextCarry > 0 ? ` • Pozo acumulado: ${cfg.basePrize + nextCarry} pts` : ''}`,
        ts: now
    };
    console.log(`🃏 [Carta Misteriosa] ⏳ Tiempo agotado. Era #${revealed} | Intentos: ${mysteryCardState.attemptsCount} | Carryover guardado: ${nextCarry} pts`);
    publishMysteryCardToRtdb();

    mysteryCardCloseTimer = setTimeout(() => {
        if (mysteryCardState.roundId === roundId) {
            returnMysteryCardToIdle();
        }
    }, 8500);
}

function cancelMysteryCardRound(byUser = 'Admin') {
    if (mysteryCardState.status === 'idle') return { ok: false, message: 'No hay ninguna Carta activa.' };
    console.log(`🃏 [Carta Misteriosa] ⛔ Ronda ${mysteryCardState.roundId} cancelada por ${byUser}.`);
    returnMysteryCardToIdle();
    return { ok: true };
}

function resetMysteryCardCarryoverPot() {
    persistMysteryCardCarryoverPot(0);
    if (mysteryCardState.status === 'idle') {
        const cfg = getMysteryCardConfig();
        mysteryCardState.currentPot = cfg.basePrize;
        publishMysteryCardToRtdb();
    } else if (mysteryCardState.status === 'active') {
        mysteryCardState.currentPot = mysteryCardState.basePrize + mysteryCardState.potAddedThisRound;
        publishMysteryCardToRtdb();
    }
    return { ok: true, carryoverPot: 0 };
}

function enqueueMysteryCardTask(fn) {
    if (mysteryCardTaskQueue.length >= 120) return false;
    mysteryCardTaskQueue.push(fn);
    if (mysteryCardTaskRunning) return true;
    mysteryCardTaskRunning = true;
    (async () => {
        while (mysteryCardTaskQueue.length > 0) {
            const job = mysteryCardTaskQueue.shift();
            try {
                await job();
            } catch (err) {
                console.error('❌ [!card] Error en cola de Carta Misteriosa:', err);
            }
        }
        mysteryCardTaskRunning = false;
    })();
    return true;
}

async function handleMysteryCardGuess({ userId, displayName, profilePic, rawGuess }) {
    if (mysteryCardState.status !== 'active') return;
    const now = Date.now();
    if (mysteryCardState.endsAt && now >= mysteryCardState.endsAt) return;

    const guess = Math.floor(Number(rawGuess));
    if (!Number.isFinite(guess) || guess < mysteryCardState.minNumber || guess > mysteryCardState.maxNumber) {
        return;
    }

    const roundIdAtEntry = mysteryCardState.roundId;
    const resolvedUser = await getCanonicalUserKey(userId, displayName);
    const userKey = String((resolvedUser && resolvedUser.userKey) || userId || '').trim().replace(/^@/, '').toLowerCase();
    const displayNameBest = String((resolvedUser && resolvedUser.displayName) || displayName || userKey).trim();
    const tiktokHandle = String(userId || '').trim().replace(/^@/, '').toLowerCase();
    if (!userKey) return;

    const cfg = getMysteryCardConfig();
    const lastTryMs = mysteryCardUserCooldownMap.get(userKey) || 0;
    if ((Date.now() - lastTryMs) < (cfg.cooldownSec * 1000)) {
        return;
    }

    // Revisión rápida antes de entrar a cola: si ya se probó ese número, NO cobra ni toca Firestore
    if (mysteryCardState.triedSet.has(guess)) {
        const tNow = Date.now();
        if (tNow - mysteryCardLastDupNoticeMs >= 1100) {
            mysteryCardLastDupNoticeMs = tNow;
            mysteryCardState.lastEvent = {
                id: `dup_${tNow}`,
                type: 'duplicate',
                user: displayNameBest,
                guess,
                message: `🔁 @${displayNameBest}: #${guess} ya se probó (sin cobro)`,
                ts: tNow
            };
            publishMysteryCardToRtdb();
        }
        return;
    }

    enqueueMysteryCardTask(async () => {
        if (mysteryCardState.status !== 'active' || mysteryCardState.roundId !== roundIdAtEntry) return;
        if (mysteryCardState.endsAt && Date.now() >= mysteryCardState.endsAt) return;

        // Re-check duplicado dentro de la cola estricta (evita cobro doble si 2 personas envían el mismo número al mismo tiempo)
        if (mysteryCardState.triedSet.has(guess)) {
            const tNow = Date.now();
            if (tNow - mysteryCardLastDupNoticeMs >= 1100) {
                mysteryCardLastDupNoticeMs = tNow;
                mysteryCardState.lastEvent = {
                    id: `dup_${tNow}`,
                    type: 'duplicate',
                    user: displayNameBest,
                    guess,
                    message: `🔁 @${displayNameBest}: #${guess} ya se probó (sin cobro)`,
                    ts: tNow
                };
                publishMysteryCardToRtdb();
            }
            return;
        }

        const econDb = getEconomyDb();
        if (!econDb || typeof docFn !== 'function' || typeof writeBatch !== 'function') return;
        await ensureEconomyAuth();

        const entryCost = mysteryCardState.entryCost;
        const userRef = docFn(econDb, 'userStats', userKey);
        const tiktokUserRef = (tiktokHandle && tiktokHandle !== userKey) ? docFn(econDb, 'userStats', tiktokHandle) : null;

        const userSnap = await getUserStatsFresh(userRef, { strict: true });
        if (!userSnap) {
            console.warn(`⚠️ [!card] Lectura de saldo no disponible (429/red) para @${displayNameBest}`);
            return;
        }
        const userData = (typeof userSnap.exists === 'function' && userSnap.exists()) ? (userSnap.data() || {}) : {};
        const rawPoints = Number(userData.totalPoints || 0);
        const currentPoints = Number.isFinite(rawPoints) ? Math.max(0, Math.floor(rawPoints)) : 0;

        if (currentPoints < entryCost) {
            const tNow = Date.now();
            mysteryCardState.lastEvent = {
                id: `nop_${tNow}`,
                type: 'no_points',
                user: displayNameBest,
                guess,
                balance: currentPoints,
                message: `🚫 @${displayNameBest} necesita ${entryCost} pts (tiene ${currentPoints})`,
                ts: tNow
            };
            publishMysteryCardToRtdb();
            return;
        }

        // Re-confirmar que la ronda no cerró ni alguien adivinó mientras se leía el saldo
        if (mysteryCardState.status !== 'active' || mysteryCardState.roundId !== roundIdAtEntry) return;
        if (mysteryCardState.triedSet.has(guess)) return;

        mysteryCardUserCooldownMap.set(userKey, Date.now());
        if (mysteryCardUserCooldownMap.size > 3000) {
            const oldest = mysteryCardUserCooldownMap.keys().next().value;
            if (oldest !== undefined) mysteryCardUserCooldownMap.delete(oldest);
        }

        mysteryCardState.triedSet.add(guess);
        mysteryCardState.triedNumbers.push(guess);
        mysteryCardState.attemptsCount += 1;

        const isWin = guess === mysteryCardState.secretNumber;
        const prize = isWin ? mysteryCardState.currentPot : 0;
        const netDelta = isWin ? (prize - entryCost) : -entryCost;
        const newTotalPoints = Math.max(0, currentPoints + netDelta);
        const playTsMs = Date.now();
        const playRecord = {
            id: `${roundIdAtEntry}_${guess}_${playTsMs}`,
            roundId: roundIdAtEntry,
            guess,
            cost: entryCost,
            payout: prize,
            netDelta,
            won: isWin,
            range: `${mysteryCardState.minNumber}-${mysteryCardState.maxNumber}`,
            ts: playTsMs
        };
        const prevRecent = Array.isArray(userData.recentCardPlays) ? userData.recentCardPlays : [];
        const nextRecent = [playRecord, ...prevRecent.filter(x => x && x.id !== playRecord.id)].slice(0, 30);

        const batch = writeBatch(econDb);
        const updatePayload = {
            totalPoints: increment(netDelta),
            totalCardPlays: increment(1),
            totalCardSpent: increment(entryCost),
            totalCardWon: increment(prize),
            totalCardNet: increment(netDelta),
            recentCardPlays: nextRecent,
            lastEconomyActivityAt: serverTimestamp(),
            lastActiveAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        };
        if (isWin) {
            updatePayload.totalCardWins = increment(1);
        }
        if (isGamingEconomyOrigin()) {
            updatePayload.gamezCardPlays = increment(1);
            updatePayload.gamezCardNet = increment(netDelta);
            updatePayload.gamezPointsNet = increment(netDelta);
        }
        batch.set(userRef, updatePayload, { merge: true });

        let syncedTiktokHandle = false;
        if (tiktokUserRef) {
            try {
                const tiktokSnap = await getUserStatsFresh(tiktokUserRef);
                if (tiktokSnap && typeof tiktokSnap.exists === 'function' && tiktokSnap.exists()) {
                    batch.set(tiktokUserRef, {
                        totalPoints: newTotalPoints,
                        _pointsMirroredFrom: userKey,
                        lastActiveAt: serverTimestamp(),
                        updatedAt: serverTimestamp()
                    }, { merge: true });
                    syncedTiktokHandle = true;
                }
            } catch (_) {}
        }

        await batch.commit();
        rememberUserPoints(userKey, newTotalPoints);
        if (typeof scheduleSyncUserStatsToRtdb === 'function') {
            scheduleSyncUserStatsToRtdb(userKey);
            if (syncedTiktokHandle) scheduleSyncUserStatsToRtdb(tiktokHandle);
        }

        if (isWin) {
            clearMysteryCardTimers();
            mysteryCardState.status = 'won';
            mysteryCardState.revealedNumber = mysteryCardState.secretNumber;
            mysteryCardState.winner = {
                user: displayNameBest,
                uniqueId: tiktokHandle,
                avatar: profilePic || '',
                guess,
                prize,
                balance: newTotalPoints
            };
            mysteryCardState.lastEvent = {
                id: `win_${playTsMs}`,
                type: 'win',
                user: displayNameBest,
                guess,
                prize,
                balance: newTotalPoints,
                message: `🏆 ¡@${displayNameBest} ADIVINÓ LA CARTA #${guess} Y GANÓ +${prize} PTS!`,
                ts: playTsMs
            };
            persistMysteryCardCarryoverPot(0);
            console.log(`🃏 [Carta Misteriosa] 🏆 ¡GANADOR! @${displayNameBest} adivinó #${guess} -> +${prize} pts (saldo: ${currentPoints} -> ${newTotalPoints})`);
            publishMysteryCardToRtdb();

            mysteryCardCloseTimer = setTimeout(() => {
                if (mysteryCardState.roundId === roundIdAtEntry) {
                    returnMysteryCardToIdle();
                }
            }, 9500);
        } else {
            mysteryCardState.potAddedThisRound += entryCost;
            mysteryCardState.currentPot = mysteryCardState.basePrize + mysteryCardState.carryoverPot + mysteryCardState.potAddedThisRound;
            const totalNums = (mysteryCardState.maxNumber - mysteryCardState.minNumber) + 1;
            const left = Math.max(0, totalNums - mysteryCardState.triedNumbers.length);
            mysteryCardState.lastEvent = {
                id: `miss_${playTsMs}`,
                type: 'miss',
                user: displayNameBest,
                guess,
                cost: entryCost,
                prize: mysteryCardState.currentPot,
                remaining: left,
                balance: newTotalPoints,
                message: `🎯 @${displayNameBest} probó #${guess} ❌ • Quedan ${left}/${totalNums}`,
                ts: playTsMs
            };
            console.log(`🃏 [Carta Misteriosa] 🎯 @${displayNameBest} probó #${guess} ❌ (-${entryCost} pts) | Pozo: ${mysteryCardState.currentPot} pts | Quedan ${left}`);
            publishMysteryCardToRtdb();
        }
    });
}

function startMysteryCardAutoScheduler() {
    if (mysteryCardAutoInterval) return;
    if (!lastMysteryCardEndedAt) {
        lastMysteryCardEndedAt = Date.now();
    }
    mysteryCardAutoInterval = setInterval(() => {
        try {
            const cfg = getMysteryCardConfig();
            if (!cfg.enabled || !cfg.autoEnabled) return;
            if (mysteryCardState.status !== 'idle') return;
            const isConnected = Boolean(tiktokLiveConnection && tiktokLiveConnection.isConnected);
            if (!isConnected) return;
            const now = Date.now();
            // Requerir chat activo en los últimos 12 minutos para no gastar rondas con el live vacío
            if (!lastLiveChatActivityMs || (now - lastLiveChatActivityMs) > (12 * 60 * 1000)) return;
            const sinceLast = now - (lastMysteryCardEndedAt || 0);
            if (sinceLast < cfg.autoIntervalMin * 60 * 1000) return;
            startMysteryCardRound({ trigger: 'auto', launchedBy: 'Auto Zero FM' });
        } catch (err) {
            console.warn('⚠️ [Carta Misteriosa] Error en auto-scheduler:', err.message);
        }
    }, 60 * 1000);
}
startMysteryCardAutoScheduler();

/**
 * Ejecuta el comando 'say' de macOS de forma asíncrona (no bloqueante) con timeout.
 */
function runSayAsync(args, timeoutMs = 8000) {
    const { execFile } = require('child_process');
    return new Promise((resolve) => {
        execFile('say', args, { timeout: timeoutMs }, (error) => {
            resolve({ status: error ? (error.code || 1) : 0, error });
        });
    });
}

/**
 * Genera audio TTS nativo en macOS devolviendo una Data URI base64 (data:audio/mp4;base64,... o data:audio/wav;base64,...)
 * Utiliza execFile asíncrono sin shell para no bloquear el Event Loop y prevenir fallos con comillas, signos y emojis.
 * Especifica compresión estándar AAC en contenedor m4af (o fallback WAVE) para máxima compatibilidad
 * con Chromium y OBS Studio Browser Source sin depender de APIs externas ni SpeechSynthesis.
 */
async function generateTtsAudio(text, voiceName, speedVal, lang) {
    if (!text || !text.trim()) return null;
    
    if (process.platform === 'darwin') {
        try {
            const os = require('os');
            const tmpM4aFile = path.join(os.tmpdir(), `tts_${Date.now()}_${Math.random().toString(36).substring(7)}.m4a`);
            
            let selectedVoice = voiceName;
            const targetLang = String(lang || overlayAlertsConfig.chatTtsLanguage || 'es-MX').toLowerCase();
            
            // Si la voz es default, vacía o un código de TikTok, mapear a las mejores voces nativas de macOS
            if (!selectedVoice || selectedVoice === 'Default Voice' || selectedVoice === '' || selectedVoice.startsWith('tiktok:')) {
                if (selectedVoice === 'tiktok:es_mx_002' || selectedVoice === 'tiktok:es_002') {
                    selectedVoice = 'Reed';
                } else if (selectedVoice === 'tiktok:es_female_f6') {
                    selectedVoice = 'Paulina';
                } else if (selectedVoice === 'tiktok:en_us_ghostface' || selectedVoice === 'tiktok:en_us_stitch') {
                    selectedVoice = 'Zarvox';
                } else if (selectedVoice === 'tiktok:en_us_c3po' || selectedVoice === 'tiktok:en_us_stormtrooper') {
                    selectedVoice = 'Albert';
                } else if (selectedVoice === 'tiktok:en_us_006') {
                    selectedVoice = 'Ralph';
                } else if (selectedVoice === 'tiktok:en_us_001') {
                    selectedVoice = 'Samantha';
                } else if (targetLang.startsWith('es-es')) {
                    selectedVoice = 'Mónica';
                } else if (targetLang.startsWith('es')) {
                    selectedVoice = 'Paulina';
                } else if (targetLang.startsWith('en-gb')) {
                    selectedVoice = 'Daniel';
                } else if (targetLang.startsWith('en')) {
                    selectedVoice = 'Samantha';
                } else if (targetLang.startsWith('pt')) {
                    selectedVoice = 'Luciana';
                } else if (targetLang.startsWith('fr')) {
                    selectedVoice = 'Thomas';
                } else if (targetLang.startsWith('it')) {
                    selectedVoice = 'Alice';
                } else {
                    selectedVoice = 'Paulina';
                }
            }
            
            // Normalizar velocidad: 50% es normal (~175 wpm), rango seguro 90 - 350 wpm
            const speed = (speedVal !== null && speedVal !== undefined) ? Number(speedVal) : (Number(overlayAlertsConfig.chatTtsSpeed) || 50);
            const rate = Math.max(90, Math.min(350, Math.round(90 + (speed / 50) * 85)));
            
            const cleanText = text.replace(/\s+/g, ' ').trim().substring(0, 500);
            if (!cleanText) return null;
            
            // 1. Intentar compresión estándar AAC en m4a con la voz seleccionada
            let sayRes = await runSayAsync([
                '-v', selectedVoice,
                '-r', String(rate),
                '--file-format=m4af',
                '--data-format=aac',
                '-o', tmpM4aFile,
                cleanText
            ], 8000);

            // Si falló con la voz específica (no instalada en macOS), reintentar con Paulina o voz default
            if ((sayRes.status !== 0 || !fs.existsSync(tmpM4aFile) || fs.statSync(tmpM4aFile).size === 0) && selectedVoice !== 'Paulina') {
                sayRes = await runSayAsync([
                    '-v', 'Paulina',
                    '-r', String(rate),
                    '--file-format=m4af',
                    '--data-format=aac',
                    '-o', tmpM4aFile,
                    cleanText
                ], 8000);
            }

            // Si aún no existe o falló, reintentar sin flag de voz (voz default del sistema en AAC)
            if (sayRes.status !== 0 || !fs.existsSync(tmpM4aFile) || fs.statSync(tmpM4aFile).size === 0) {
                sayRes = await runSayAsync([
                    '-r', String(rate),
                    '--file-format=m4af',
                    '--data-format=aac',
                    '-o', tmpM4aFile,
                    cleanText
                ], 8000);
            }
            
            if (fs.existsSync(tmpM4aFile)) {
                const buf = await fs.promises.readFile(tmpM4aFile);
                try { await fs.promises.unlink(tmpM4aFile); } catch (_) {}
                if (buf.length > 0) {
                    return `data:audio/mp4;base64,${buf.toString('base64')}`;
                }
            }

            // Fallback secundario ultra-compatible: WAVE PCM
            const tmpWavFile = path.join(os.tmpdir(), `tts_${Date.now()}_${Math.random().toString(36).substring(7)}.wav`);
            await runSayAsync([
                '-r', String(rate),
                '--file-format=WAVE',
                '--data-format=LEI16',
                '-o', tmpWavFile,
                cleanText
            ], 8000);

            if (fs.existsSync(tmpWavFile)) {
                const wavBuf = await fs.promises.readFile(tmpWavFile);
                try { await fs.promises.unlink(tmpWavFile); } catch (_) {}
                if (wavBuf.length > 0) {
                    return `data:audio/wav;base64,${wavBuf.toString('base64')}`;
                }
            }
        } catch (err) {
            console.error('⚠️ [TTS] Error generando audio nativo macOS:', err.message);
        }
    }
    
    return null;
}

try {
    if (fs.existsSync(CONFIG_FILE)) {
        const raw = fs.readFileSync(CONFIG_FILE);
        config = { ...config, ...JSON.parse(raw) };
    }
    
    // Auto-corregir nombres de usuario por defecto
    if (activeProfile === 'zeroferreira' && (config.tiktokUsername === 'testuser2' || !config.tiktokUsername)) {
        config.tiktokUsername = 'zeroferreira';
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
    } else if (activeProfile === 'zer0ferreira' && (config.tiktokUsername === 'testuser2' || !config.tiktokUsername)) {
        config.tiktokUsername = 'zer0ferreira';
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
    } else if ((activeProfile === 'videojuegos' || activeProfile === 'gamez') && (config.tiktokUsername === 'videojuegos' || config.tiktokUsername === 'gamez' || config.tiktokUsername === 'testuser2' || !config.tiktokUsername)) {
        config.tiktokUsername = 'game.zer0';
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
    }
    
    const maskSecret = (val) => {
        const s = String(val || '').trim();
        if (!s) return '';
        return s.length <= 6 ? '******' : `${s.slice(0, 3)}***${s.slice(-4)}`;
    };
    const safeConfigForLog = {
        ...config,
        sessionId: maskSecret(config.sessionId),
        ttTargetIdc: maskSecret(config.ttTargetIdc),
        eulerApiKey: maskSecret(config.eulerApiKey)
    };
    console.log(`📂 Configuración cargada del perfil [${activeProfile}]:`, safeConfigForLog);
    
    // Cargar credenciales Firebase Web del perfil activo (para DB principal y estado LIVE)
    const fbConfigFile = PROFILE_FB_CONFIG_FILE;
    let activeFbConfig = {
        apiKey: "AIzaSyA6c3EaIvuPEfM6sTV0YHqCBHuz35ZmNIU",
        authDomain: "zero-strom-web.firebaseapp.com",
        projectId: "zero-strom-web",
        storageBucket: "zero-strom-web.firebasestorage.app",
        messagingSenderId: "758369466349",
        appId: "1:758369466349:web:f2ced362a5a049c70b59e4",
        databaseURL: "https://zero-strom-web-default-rtdb.firebaseio.com"
    };
    if (fs.existsSync(fbConfigFile)) {
        delete require.cache[require.resolve(fbConfigFile)];
        activeFbConfig = require(fbConfigFile);
    }

    initStatusUpdater(activeFbConfig);

    // Inicializar Firebase DB Principal con la configuración del perfil activo
    try {
        let app;
        const { getApps, getApp } = require('firebase/app');
        const existingDefault = getApps().find(a => a.name === '[DEFAULT]');
        if (!existingDefault) {
            app = initializeApp(activeFbConfig);
            console.log(`🔥 Firebase inicializado correctamente para el perfil [${activeProfile}] (${activeFbConfig.projectId}).`);
        } else {
            app = existingDefault;
            console.log("🔥 Reutilizando instancia de Firebase existente.");
        }
        db = getFirestoreFn(app);
        try {
            rtdb = activeFbConfig.databaseURL ? getDatabase(app) : null;
        } catch (rtdbErr) {
            rtdb = null;
        }
        try {
            const { getAuth, signInAnonymously } = require('firebase/auth');
            const auth = getAuth(app);
            firebaseAuthPromise = signInAnonymously(auth).catch((e) => {
                console.warn('⚠️ No se pudo autenticar Firebase (anon):', e && e.message ? e.message : String(e));
            });
        } catch (_) {
            firebaseAuthPromise = Promise.resolve();
        }
        initSharedEconomyDb(activeFbConfig);
    } catch (fbErr) {
        console.error("Error inicializando Firebase para perfil activo:", fbErr);
    }
} catch (e) {
    console.error("Error cargando config:", e);
}

// Variables Globales
let TIKTOK_USERNAME = config.tiktokUsername;
let tiktokLiveConnection;
let isConnecting = false;
let isRetrying = false;       // true durante el timeout de 10s antes del reintento
let retryTimeoutEnd = 0;      // timestamp cuando terminará el reintento
let lastConnectionError = ''; // último mensaje de error de conexión TikTok
let manualDisconnect = false;
let retryTimeoutId = null;
let ciderSocket;
let tiktokWebsocketUpgradeEnabled = true;
let tiktokConnectionOptions = null;
let bypassInvalidEulerKey = false;
let consecutiveTikTokBlockErrors = 0;
let consecutiveOfflineErrors = 0;
let badgeRefreshInterval = null;
let likeFlushInterval = null;
let unsubOverlayConfig = null;
let unsubRouletteLiveStatus = null;
let unsubNotifications = null;
let unsubSolicitudes = null;

// --- DEDUPLICACIÓN DE EVENTOS ---
// Previene que el mismo mensaje/regalo se procese múltiples veces
// cuando hay múltiples conexiones activas o reconexiones
const processedMsgIds = new Set();
const MAX_PROCESSED_IDS = 2000; // Límite para no crecer infinito en memoria
function isDuplicate(msgId) {
    if (!msgId) return false;
    const id = String(msgId);
    if (processedMsgIds.has(id)) return true;
    processedMsgIds.add(id);
    // Limpiar si crece demasiado (FIFO aproximado)
    if (processedMsgIds.size > MAX_PROCESSED_IDS) {
        const first = processedMsgIds.values().next().value;
        processedMsgIds.delete(first);
    }
    return false;
}

function cleanupTikTokConnection() {
    if (tiktokLiveConnection) {
        try {
            tiktokLiveConnection.removeAllListeners();
        } catch (_) {}
        try {
            tiktokLiveConnection.disconnect();
        } catch (_) {}
        tiktokLiveConnection = null;
    }
}

function buildTikTokConnectionOptions() {
    const sessionId = String(config.sessionId || '').trim();
    const ttTargetIdc = String(config.ttTargetIdc || '').trim();
    const rawEulerKey = String(config.eulerApiKey || '').trim();
    const hasValidEulerFormat = Boolean(rawEulerKey && !rawEulerKey.includes('***') && !/\s/.test(rawEulerKey));
    const usableEulerKey = (!bypassInvalidEulerKey && hasValidEulerFormat) ? rawEulerKey : '';

    try {
        const { SignConfig } = require('tiktok-live-connector');
        if (SignConfig) {
            // IMPORTANTE: @eulerstream/euler-api-sdk muta SignConfig.baseOptions.headers['X-Api-Key'] in-place
            // en una copia superficial. Si no clonamos y limpiamos el header aquí, una API Key inválida
            // queda pegada en memoria incluso al reintentar sin API Key o tras borrarla en Configuración.
            const cleanHeaders = (SignConfig.baseOptions && SignConfig.baseOptions.headers)
                ? { ...SignConfig.baseOptions.headers }
                : {};
            delete cleanHeaders['X-Api-Key'];
            delete cleanHeaders['x-api-key'];
            SignConfig.baseOptions = {
                ...(SignConfig.baseOptions || {}),
                headers: cleanHeaders
            };

            if (usableEulerKey) {
                SignConfig.apiKey = usableEulerKey;
                console.log(`🔑 Configurada API Key de Euler Stream para firma de conexión.`);
            } else {
                delete SignConfig.apiKey;
                if (bypassInvalidEulerKey && rawEulerKey) {
                    console.warn(`⚠️ Omitiendo Euler API Key inválida configurada; conectando sin API Key (firma gratuita estándar).`);
                } else if (rawEulerKey && !hasValidEulerFormat) {
                    console.warn(`⚠️ La Euler API Key configurada tiene formato inválido (espacios o enmascarada); conectando sin API Key.`);
                }
            }
        }
    } catch (e) {
        console.warn('⚠️ No se pudo configurar SignConfig:', e.message);
    }

    const rotatedUserAgents = [
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0'
    ];
    const pickedUA = rotatedUserAgents[Math.floor(Math.random() * rotatedUserAgents.length)];
    let fallbackRoomId = '';
    try {
        fallbackRoomId = String(config.manualRoomId || (typeof activeLiveRoomId !== 'undefined' && activeLiveRoomId) || '').trim();
    } catch (_) {}

    const opts = {
        processInitialData: false,
        enableExtendedGiftInfo: true,
        enableWebsocketUpgrade: true,
        disableEulerFallbacks: true,
        requestPollingIntervalMs: 5000,
        signApiKey: usableEulerKey || null,
        _fallbackRoomId: fallbackRoomId || null,
        webClientHeaders: {
            'User-Agent': pickedUA,
            'Accept-Language': 'es-MX,es;q=0.9,en-US;q=0.8,en;q=0.7'
        },
        webClientParams: {
            app_language: 'es-ES',
            browser_language: 'es-MX'
        }
    };

    // IMPORTANTE: la nueva versión de tiktok-live-connector requiere AMBOS
    // sessionId Y ttTargetIdc juntos. Si falta alguno, no se usa ninguno.
    if (sessionId && ttTargetIdc) {
        opts.sessionId = sessionId;
        opts.ttTargetIdc = ttTargetIdc;
        console.log(`🔑 Usando sesión autenticada (sessionId + tt-target-idc configurados).`);
    } else if (sessionId && !ttTargetIdc) {
        console.warn(`⚠️ sessionId configurado pero falta tt-target-idc. Conectando en modo anónimo.`);
        console.warn(`💡 Para usar sesión autenticada, ve a Configuración y agrega el valor de la cookie "tt-target-idc" de TikTok.`);
    } else {
        console.log(`🔓 Conectando en modo anónimo (sin sesión).`);
    }

    return opts;
}

function getSrAliases() {
    const rawList = Array.isArray(config.commandAliases) && config.commandAliases.length > 0
        ? config.commandAliases
        : ["zr", "!zr", "!sr", "!pedir", "!cancion"];
    const set = new Set();

    // Siempre garantizar variantes de zr y sr (los comandos principales del canal)
    const primaryShorts = ['zr', '!zr', '/zr', '.zr', 'sr', '!sr', '/sr', '.sr'];
    primaryShorts.forEach(s => set.add(s.toLowerCase()));

    rawList.forEach(a => {
        const v = String(a || '').trim().toLowerCase();
        if (!v) return;
        set.add(v);

        // Extraer raíz sin símbolos de prefijo (!, /, ., #)
        const clean = v.replace(/^[!/.,#]+/, '').trim();
        if (clean) {
            set.add(`!${clean}`);
            set.add(`/${clean}`);
            set.add(`.${clean}`);
            // Si es un acrónimo corto (<= 4 letras) o fue configurado explícitamente sin prefijo
            if (clean.length <= 4 || !/^[!/.,#]/.test(v)) {
                set.add(clean);
            }
        }
    });

    // Ordenar de mayor a menor longitud para que coincidencias más largas tengan prioridad
    return Array.from(set).sort((a, b) => b.length - a.length);
}

function isZrLinkCodeText(text) {
    const t = String(text || '').trim();
    if (!t) return false;
    return /^(?:[!/.]?(?:link|vincular)\s+)?[!/.]?zr[-\s]?\d{3,6}[!?.]*$/i.test(t);
}

function isReservedZrSubcommand(queryText) {
    const q = String(queryText || '').trim().replace(/^[:,.-]+\s*/, '').trim();
    if (!q) return false;
    // Códigos de vinculación numéricos o ZR-XXXX (ej. "ZR-4821", "4821", "link ZR-4821", "vincular ZR-4821")
    if (/^\d{3,6}[!?.]*$/.test(q) || isZrLinkCodeText(q)) {
        return true;
    }
    if (/^(?:link|vincular|puntos|points|ruleta|girar|spin|reset|comandos|help|ayuda)(?:\s|$)/i.test(q)) {
        return true;
    }
    // Variantes de ticket/ruleta: ticket, tickets, ticker, tickers, tiquet, tiket, ticketx3, ticket 2, ticket ruleta, etc.
    if (/^(?:ticke[tr]s?|tiquets?|tikets?)(?:\s*(?:x\s*\d+|\d+|ruleta|porfa|pls)?)?[!?.]*$/i.test(q)) {
        return true;
    }
    // Variantes de ludo/tragamonedas: ludo, ludo 50, ludo 50 pts, ludo todos, ludo max, ludo -10, tragamonedas, etc.
    if (/^(?:ludo|tragamonedas|slots?)(?:\s+(?:[-+]?\d+(?:\s*(?:pts|puntos))?|todos?|all|max|min|de\s+\d+)?)?[!?.]*$/i.test(q)) {
        return true;
    }
    // Variantes de consulta de puesto/ranking: top, puesto, mi puesto, rank, ranking
    if (/^(?:top|puesto|mipuesto|mi\s+puesto|rank|ranking)(?:\s+(?:likes?|regalos?|gifts?|monedas?|coins?))?[!?.]*$/i.test(q)) {
        return true;
    }
    // Variantes de Adivina la Carta: card, carta, card 24, carta 15
    if (/^(?:card|carta)(?:\s+\d{1,3})?[!?.]*$/i.test(q)) {
        return true;
    }
    // Cualquier intento de "ludo <algo corto>" o "ticket <algo corto>" (<= 2 palabras sin guion de artista-canción)
    const words = q.split(/\s+/).filter(Boolean);
    if (words.length <= 2 && !q.includes('-') && /^(?:ludo|tragamonedas|ticke[tr]s?|tiquets?|tikets?|card|carta|link|vincular|puntos|points)[!?.]*$/i.test(words[0])) {
        return true;
    }
    return false;
}

function parseSrCommand(message, aliases, options = {}) {
    const msg = String(message || '').trim();
    if (!msg) return null;
    // Nunca interpretar códigos de vinculación (ej. ZR-4821, !link ZR-4821) como pedido de canción
    if (!options.allowReserved && isZrLinkCodeText(msg)) {
        return null;
    }
    const lower = msg.toLowerCase();
    const aliasList = Array.isArray(aliases) && aliases.length > 0 ? aliases : getSrAliases();

    for (const alias of aliasList) {
        const a = String(alias || '').trim().toLowerCase();
        if (!a) continue;
        if (!lower.startsWith(a)) continue;

        const nextChar = msg.charAt(a.length);
        // Permitir espacios o separadores comunes (:, -, ,, .) o fin de cadena
        if (nextChar && !/[\s:,.-]/.test(nextChar)) continue;

        let query = msg.substring(a.length).trim();
        // Limpiar separadores iniciales que el usuario haya escrito (ej: "zr: cancion" -> "cancion")
        query = query.replace(/^[:,.-]+\s*/, '').trim();

        if (!options.allowReserved && isReservedZrSubcommand(query)) {
            return null;
        }

        return { alias: a, query };
    }
    return null;
}

function detectYoutubeUrl(text) {
    const match = String(text || '').match(/(https?:\/\/)?([a-z0-9-]+\.)?(youtube\.com|youtu\.be)\/[^\s]+/i);
    if (!match) return null;
    let url = match[0];
    if (!/^https?:\/\//i.test(url)) {
        url = 'https://' + url;
    }
    return url;
}

function detectAppleMusicUrl(text) {
    const match = String(text || '').match(/(https?:\/\/)?([a-z0-9-]+\.)?music\.apple\.com\/[^\s]+/i);
    if (!match) return null;
    let url = match[0];
    if (!/^https?:\/\//i.test(url)) {
        url = 'https://' + url;
    }
    return url;
}

function detectUnsupportedMusicUrl(text) {
    return /(https?:\/\/)?([a-z0-9-]+\.)?(spotify\.com|spotify\.link|spoti\.fi)\/[^\s]+/i.test(String(text || ''));
}

async function extractAppleMusicMetadata(url) {
    try {
        const parsed = new URL(url);
        let id = parsed.searchParams.get('i');
        let kind = 'track';
        if (!id || !/^\d+$/.test(id)) {
            const songMatch = parsed.pathname.match(/\/(?:song|music-video)\/(?:[^/]+\/)?(\d+)(?:\/|$)/i);
            if (songMatch) {
                id = songMatch[1];
                kind = 'track';
            } else {
                const albumMatch = parsed.pathname.match(/\/album\/(?:[^/]+\/)?(\d+)(?:\/|$)/i);
                if (albumMatch) {
                    id = albumMatch[1];
                    kind = 'album';
                }
            }
        }
        if (!id) return null;
        console.log(`🔍 Intentando extraer metadatos de Apple Music para bot (ID ${id}): ${url}`);
        const lookupUrl = `https://itunes.apple.com/lookup?id=${encodeURIComponent(id)}${kind === 'album' ? '&entity=song&limit=2' : ''}`;
        const resp = await axios.get(lookupUrl, { timeout: 4000 });
        const results = Array.isArray(resp.data?.results) ? resp.data.results : [];
        const track = results.find((r) => r && (r.wrapperType === 'track' || r.trackName)) || results[0];
        if (track && (track.trackName || track.collectionName)) {
            return {
                title: String(track.trackName || track.collectionName || '').trim(),
                artist: String(track.artistName || '').trim(),
                artworkUrl: track.artworkUrl100 ? String(track.artworkUrl100).replace('100x100', '1200x1200') : '',
                appleMusicId: track.trackId ? String(track.trackId) : String(id)
            };
        }
    } catch (e) {
        console.warn('⚠️ No se pudieron obtener metadatos del link de Apple Music:', e.message || String(e));
    }
    return null;
}

async function extractYoutubeMetadata(url) {
    try {
        console.log(`🔍 Intentando extraer metadatos de YouTube para bot: ${url}`);
        const resp = await axios.get(`https://noembed.com/embed?url=${encodeURIComponent(url)}`, { timeout: 4000 });
        const data = resp.data;
        if (data && data.title) {
            let title = data.title;
            let artist = data.author_name || '';
            let artworkUrl = data.thumbnail_url || '';
            
            // Replicar fielmente la lógica que tiene la web (index.js)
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
            return { title, artist, artworkUrl };
        }
    } catch (e) {
        console.warn('⚠️ No se pudieron obtener metadatos del link de YouTube:', e.message || String(e));
    }
    return null;
}
// let db; // REDUNDANT
const recentSrEvents = [];
const pendingCiderQueue = [];
let ciderFlushInProgress = false;
// Set compartido entre handleSongRequest y el listener de Firestore para evitar doble envío a Cider
const processedSolicitudIds = new Set();
function markSolicitudProcessed(id) {
    if (!id) return;
    const key = String(id);
    processedSolicitudIds.add(key);
    if (processedSolicitudIds.size > 1000) {
        const first = processedSolicitudIds.values().next().value;
        processedSolicitudIds.delete(first);
    }
}
// Protección contra eventos duplicados de Cider (V1 + V2 casi simultáneos)
const inFlightCiderMatches = new Set();
let lastProcessedCiderPlaybackKey = '';
let lastProcessedCiderPlaybackAt = 0;

// ── LIVE CHAT STREAM & BUFFER (PERSISTENT POR PERFIL) ──
const CHAT_HISTORY_FILE = path.join(activeProfileDir, 'chat_history.json');
const LEGACY_CHAT_HISTORY_FILE = path.join(__dirname, 'chat_history.json');
let recentChatMessages = [];
try {
    let chatSourceFile = CHAT_HISTORY_FILE;
    if (!fs.existsSync(CHAT_HISTORY_FILE) && activeProfile === 'zer0ferreira' && fs.existsSync(LEGACY_CHAT_HISTORY_FILE)) {
        chatSourceFile = LEGACY_CHAT_HISTORY_FILE;
    }
    if (fs.existsSync(chatSourceFile)) {
        const raw = fs.readFileSync(chatSourceFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            recentChatMessages = parsed.slice(-250);
            console.log(`💬 [Chat History][${activeProfile}] ${recentChatMessages.length} mensajes previos cargados desde disco.`);
        }
    }
} catch (e) {
    console.warn('[Chat History] Error cargando historial desde disco:', e.message);
    recentChatMessages = [];
}

let saveChatTimeout = null;
function saveChatHistoryToDisk() {
    if (saveChatTimeout) clearTimeout(saveChatTimeout);
    saveChatTimeout = setTimeout(() => {
        try {
            fs.writeFileSync(CHAT_HISTORY_FILE, JSON.stringify(recentChatMessages.slice(-250)), 'utf8');
        } catch (_) {}
    }, 300);
}

const chatSseClients = new Set();

function broadcastChatMessage(chatItem) {
    if (!chatItem) return;
    recentChatMessages.push(chatItem);
    while (recentChatMessages.length > 250) {
        recentChatMessages.shift();
    }
    saveChatHistoryToDisk();

    // Chat en vivo se transmite localmente por SSE (/api/chat/stream) e historial (/api/chat/history)
    // sin consumir cuota de escrituras en Firestore (systemConfig/chatLive eliminado).

    const dataStr = `data: ${JSON.stringify(chatItem)}\n\n`;
    for (const client of Array.from(chatSseClients)) {
        try {
            client.res.write(dataStr);
        } catch (_) {
            chatSseClients.delete(client);
        }
    }
}

// ── STREAM LOCAL DE NOMBRES PARA BARRA DE LIKES (0 cuota Firebase) ──
const goalLikeSseClients = new Set();
const goalLikeContributions = new Map(); // key(lowercase) -> { user, displayName, total, lastTs }
const GOAL_LIKE_MAX_TRACKED = 60;
let goalLikeSeq = 0;
let goalLikeResetSeq = 0;
let _goalLikesRtdbTimer = null;
let _pendingGoalLikeRtdbEvent = null;

function getGoalLikeContributorsSnapshot() {
    return Array.from(goalLikeContributions.values())
        .sort((a, b) => (b.total - a.total) || (b.lastTs - a.lastTs))
        .slice(0, 30);
}

function mirrorGoalLikesToRtdb(lastEvent = null, immediate = false) {
    if (!rtdb) return;
    if (lastEvent) {
        _pendingGoalLikeRtdbEvent = lastEvent;
    }
    const flush = () => {
        _goalLikesRtdbTimer = null;
        try {
            const payload = sanitizeForRtdb({
                seq: goalLikeSeq,
                resetSeq: goalLikeResetSeq,
                lastEvent: _pendingGoalLikeRtdbEvent || null,
                contributors: getGoalLikeContributorsSnapshot().slice(0, 20),
                updatedAt: Date.now()
            });
            if (payload) {
                rtdbSet(ref(rtdb, 'liveOverlays/goalLikes'), payload)
                    .catch(err => logRtdbOverlayErr('liveOverlays/goalLikes', err));
            }
        } catch (_) {}
    };
    if (immediate) {
        if (_goalLikesRtdbTimer) {
            clearTimeout(_goalLikesRtdbTimer);
            _goalLikesRtdbTimer = null;
        }
        flush();
    } else if (!_goalLikesRtdbTimer) {
        _goalLikesRtdbTimer = setTimeout(flush, 250);
    }
}

function broadcastGoalLikePayload(payload) {
    if (!payload) return;
    const dataStr = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of Array.from(goalLikeSseClients)) {
        try {
            client.res.write(dataStr);
        } catch (_) {
            goalLikeSseClients.delete(client);
        }
    }
}

function emitGoalLikeImpact(userId, displayName, count) {
    const safeCount = Math.max(1, Math.floor(Number(count) || 1));
    const cleanName = String(displayName || userId || 'Fan').trim() || 'Fan';
    const cleanUser = String(userId || cleanName).trim();
    const key = cleanUser.toLowerCase();
    const now = Date.now();
    const existing = goalLikeContributions.get(key) || {
        user: cleanUser,
        displayName: cleanName,
        total: 0,
        lastTs: now
    };
    existing.displayName = cleanName;
    existing.total += safeCount;
    existing.lastTs = now;
    goalLikeContributions.set(key, existing);

    if (goalLikeContributions.size > GOAL_LIKE_MAX_TRACKED) {
        let oldestKey = null;
        let oldestTs = Infinity;
        for (const [k, v] of goalLikeContributions.entries()) {
            if (v.lastTs < oldestTs) {
                oldestTs = v.lastTs;
                oldestKey = k;
            }
        }
        if (oldestKey) goalLikeContributions.delete(oldestKey);
    }

    goalLikeSeq++;
    const eventObj = {
        type: 'like',
        seq: goalLikeSeq,
        user: cleanUser,
        displayName: cleanName,
        count: safeCount,
        total: existing.total,
        ts: now
    };
    broadcastGoalLikePayload(eventObj);
    // Espejar en RTDB para enlaces de TikTok Live Studio (https://bot-overlays.vercel.app) con 0 cuota Firestore
    mirrorGoalLikesToRtdb(eventObj, false);
}

function resetGoalLikeContributions() {
    goalLikeContributions.clear();
    goalLikeResetSeq++;
    goalLikeSeq++;
    _pendingGoalLikeRtdbEvent = null;
    broadcastGoalLikePayload({
        type: 'reset',
        resetSeq: goalLikeResetSeq,
        ts: Date.now()
    });
    mirrorGoalLikesToRtdb(null, true);
}

let mockCiderHttpServer = null;
let mockCiderIo = null;
let mockCiderPort = 0;
let mockCiderQueue = [];
let mockCiderNowPlaying = null;
let liveCiderNowPlaying = {
    song: '',
    artist: '',
    album: '',
    artworkUrl: '',
    appleMusicId: '',
    requester: '',
    badge: '',
    durationMs: 0,
    positionMs: 0,
    updatedAt: 0,
    isPlaying: false
};
let lastSyncedCiderTrackKey = '';

function normalizeCiderMs(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return 0;
    if (n > 0 && n < 3600) return Math.round(n * 1000);
    return Math.round(n);
}

function normalizeCiderArtwork(u) {
    if (!u) return '';
    return String(u).trim()
        .replace(/\{w\}x\{h\}/gi, '1200x1200')
        .replace(/\{w\}/gi, '1200')
        .replace(/\{h\}/gi, '1200')
        .replace(/100x100bb/gi, '1200x1200bb')
        .replace(/100x100/gi, '1200x1200')
        .replace(/600x600bb/gi, '1200x1200bb')
        .replace(/600x600/gi, '1200x1200');
}

function updateLiveCiderStateFromEvent(raw, type = '') {
    if (!raw) return false;
    const info = raw.info || raw.attributes || raw;
    const name = String(info.name || info.title || info.songName || raw.name || raw.song || '').trim();
    const artist = String(info.artistName || info.artist || raw.artistName || raw.artist || '').trim();
    const album = String(info.albumName || info.album || raw.albumName || raw.album || '').trim();
    const rawArt = (info.artwork && info.artwork.url) || (raw.artwork && raw.artwork.url) || info.artworkUrl || raw.artworkUrl || '';
    const amId = String((info.playParams && info.playParams.id) || (raw.playParams && raw.playParams.id) || info.appleMusicId || raw.appleMusicId || info.id || '').trim();

    const durCand = info.durationInMillis ?? info.currentPlaybackDuration ?? info.playbackDuration ?? info.durationMs ?? info.duration ?? raw.durationInMillis ?? raw.currentPlaybackDuration ?? 0;
    const posCand = info.currentPlaybackTime ?? info.playbackTime ?? info.positionMs ?? info.position ?? raw.currentPlaybackTime ?? raw.playbackTime ?? undefined;
    const remCand = info.currentPlaybackTimeRemaining ?? info.remainingTime ?? info.timeRemaining ?? info.remainingMs ?? raw.currentPlaybackTimeRemaining ?? undefined;

    const durMs = normalizeCiderMs(durCand);
    let posMs = posCand !== undefined ? normalizeCiderMs(posCand) : undefined;
    const remMs = remCand !== undefined ? normalizeCiderMs(remCand) : undefined;
    if (posMs === undefined && durMs > 0 && remMs !== undefined) {
        posMs = Math.max(0, durMs - remMs);
    }

    let isPlaying = liveCiderNowPlaying.isPlaying;
    if (typeof raw.isPlaying === 'boolean') isPlaying = raw.isPlaying;
    else if (typeof info.isPlaying === 'boolean') isPlaying = info.isPlaying;
    else if (raw.state || info.state || raw.status) {
        const st = String(raw.state || info.state || raw.status).toLowerCase();
        if (st === 'playing') isPlaying = true;
        else if (st === 'paused' || st === 'stopped') isPlaying = false;
    } else if (type === 'playbackStatus.playbackTimeDidChange' || type === 'playbackStatus.nowPlayingItemDidChange' || type === 'playbackStatus.nowPlayingItemDidChangeV2') {
        isPlaying = true;
    }

    let changed = false;
    if (name && artist) {
        const key = `${name}|${artist}`.toLowerCase();
        changed = (key !== lastSyncedCiderTrackKey);
        if (changed) {
            lastSyncedCiderTrackKey = key;
            liveCiderNowPlaying.requester = String(raw.requester || '');
            liveCiderNowPlaying.badge = String(raw.badge || '');
        }
        liveCiderNowPlaying.song = name;
        liveCiderNowPlaying.artist = artist;
        if (album) liveCiderNowPlaying.album = album;
        else if (changed) liveCiderNowPlaying.album = '';
        if (rawArt) liveCiderNowPlaying.artworkUrl = normalizeCiderArtwork(rawArt);
        else if (changed) liveCiderNowPlaying.artworkUrl = '';
        if (amId) liveCiderNowPlaying.appleMusicId = amId;
    }
    if (durMs > 0) liveCiderNowPlaying.durationMs = durMs;
    if (posMs !== undefined && Number.isFinite(posMs)) {
        liveCiderNowPlaying.positionMs = posMs;
        liveCiderNowPlaying.updatedAt = Date.now();
    } else if (changed) {
        liveCiderNowPlaying.positionMs = 0;
        liveCiderNowPlaying.updatedAt = Date.now();
    }
    const prevPlaying = liveCiderNowPlaying.isPlaying;
    liveCiderNowPlaying.isPlaying = isPlaying;
    if (liveCiderNowPlaying.song) {
        mirrorCiderNowPlayingToRtdb(changed || prevPlaying !== isPlaying);
    }
    return changed;
}

function normalizeComparableText(v) {
    return String(v || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '')
        .trim();
}

const badgeSets = {
    vip: new Set(),
    z0Vip: new Set(),
    donador: new Set(),
    z0Fan: new Set(),
    z0Platinum: new Set(),
    superfan: new Set(),
    selected: new Map(),
    aliases: new Map()
};
let USER_ALIASES_MAP = {}; // Mapa de vinculación (TikTok Handle -> Web User)
const runtimeSuperfanUsers = new Set();
const tempDonadorUsers = new Set();
let badgeSetsUpdatedAt = 0;
let badgeSetsRefreshing = false;

function normalizeUserKeyForBadges(v) {
    try {
        return String(v || '').trim().replace(/^@/, '').toLowerCase();
    } catch (_) {
        return '';
    }
}

function getBadgeForUser(userKey, userId, displayName) {
    const candidates = [];
    const u = normalizeUserKeyForBadges(userKey);
    const uid = normalizeUserKeyForBadges(userId);
    const dn = normalizeUserKeyForBadges(displayName);
    if (u) candidates.push(u);
    if (uid && uid !== u) candidates.push(uid);
    if (dn && dn !== u && dn !== uid) candidates.push(dn);
    if (!candidates.length) return '';

    for (let i = 0; i < candidates.length; i++) {
        const k = candidates[i];
        const selected = badgeSets.selected.get(k);
        if (selected) return selected;
    }
    for (let i = 0; i < candidates.length; i++) {
        const k = candidates[i];
        if (runtimeSuperfanUsers.has(k)) return 'superfan';
    }
    for (let i = 0; i < candidates.length; i++) {
        const k = candidates[i];
        if (badgeSets.superfan.has(k)) return 'superfan';
        if (badgeSets.z0Platinum.has(k)) return 'z0-platino';
        if (badgeSets.z0Vip.has(k)) return 'z0-vip';
        if (badgeSets.vip.has(k)) return 'vip';
        if (badgeSets.donador.has(k)) return 'donador';
        if (badgeSets.z0Fan.has(k)) return 'z0-fan';
    }

    // Check Top Donors (Gold, Silver, Bronze)
    if (donorRanks.gold && donorRanks.gold.user === u) return 'donador-oro'; 
    if (donorRanks.silver && donorRanks.silver.user === u) return 'donador-plata';
    if (donorRanks.bronze && donorRanks.bronze.user === u) return 'donador-bronce';

    // Check tempVipUsers (Session VIPs/Donors)
    for (let i = 0; i < candidates.length; i++) {
        const k = candidates[i];
        if (tempVipUsers.has(k)) return 'donador'; // Default donador (after Top 3)
    }
    for (let i = 0; i < candidates.length; i++) {
        const k = candidates[i];
        if (tempDonadorUsers.has(k)) return 'donador';
    }

    return '';
}

async function grantZ0FanFromTikTok(userId, displayName) {
    if (!db) return false;
    const resolved = await getCanonicalUserKey(userId, displayName);
    const userKey = String(resolved.userKey || userId || '').trim();
    if (!userKey) return false;
    await setDoc(docFn(db, 'z0FanUsers', userKey), { name: userKey }, { merge: true });
    const norm = normalizeUserKeyForBadges(userKey);
    if (norm) badgeSets.z0Fan.add(norm);
    console.log(`⚡ z0-Fan otorgado: ${userKey}`);
    return true;
}

const grantedSuperFansSession = new Set();
async function grantSuperFanFromTikTok(userId, displayName) {
    if (!db) return false;
    const normIn = normalizeUserKeyForBadges(userId) || normalizeUserKeyForBadges(displayName);
    if (normIn && (grantedSuperFansSession.has(normIn) || badgeSets.superfan.has(normIn))) {
        runtimeSuperfanUsers.add(normIn);
        return false;
    }
    try {
        const resolved = await getCanonicalUserKey(userId, displayName);
        const userKey = String(resolved.userKey || userId || '').trim();
        if (!userKey) return false;
        const normKey = normalizeUserKeyForBadges(userKey);
        if (normKey && (grantedSuperFansSession.has(normKey) || badgeSets.superfan.has(normKey))) {
            if (normIn) grantedSuperFansSession.add(normIn);
            runtimeSuperfanUsers.add(normKey);
            return false;
        }
        await setDoc(docFn(db, 'superfanUsers', userKey), { name: userKey }, { merge: true });
        if (normKey) {
            badgeSets.superfan.add(normKey);
            runtimeSuperfanUsers.add(normKey);
            grantedSuperFansSession.add(normKey);
        }
        if (normIn) {
            runtimeSuperfanUsers.add(normIn);
            grantedSuperFansSession.add(normIn);
        }
        console.log(`👑 SuperFan pagado real registrado en superfanUsers: ${userKey}`);
        return true;
    } catch (e) {
        console.warn(`⚠️ No se pudo registrar SuperFan real (${userId}):`, e.message);
        return false;
    }
}

async function refreshBadgeSets(force = false) {
    try {
        const econDb = getEconomyDb();
        if (!econDb || typeof getDocs !== 'function' || typeof collection !== 'function') return;
        if (badgeSetsRefreshing) return;
        if (!force && badgeSetsUpdatedAt && (Date.now() - badgeSetsUpdatedAt) < 30000) return;
        if (isFirestoreQuotaCooldown()) return;
        badgeSetsRefreshing = true;
        const targets = [
            { col: 'vipUsers', set: badgeSets.vip, field: 'name' },
            { col: 'z0VipUsers', set: badgeSets.z0Vip, field: 'name' },
            { col: 'donadorUsers', set: badgeSets.donador, field: 'name' },
            { col: 'z0FanUsers', set: badgeSets.z0Fan, field: 'name' },
            { col: 'z0PlatinumUsers', set: badgeSets.z0Platinum, field: 'name' },
            { col: 'superfanUsers', set: badgeSets.superfan, field: 'name' }
        ];
        for (let i = 0; i < targets.length; i++) {
            const t = targets[i];
            const snap = await getDocs(collection(econDb, t.col));
            const next = new Set();
            snap.forEach((docSnap) => {
                const d = docSnap.data ? (docSnap.data() || {}) : {};
                const raw = d[t.field] || docSnap.id || '';
                const name = normalizeUserKeyForBadges(raw);
                if (name) next.add(name);
            });
            t.set.clear();
            next.forEach((v) => t.set.add(v));
        }

        const selSnap = await getDocs(collection(econDb, 'selectedBadges'));
        const nextMap = new Map();
        selSnap.forEach((docSnap) => {
            const d = docSnap.data ? (docSnap.data() || {}) : {};
            const rawName = d.name || docSnap.id || '';
            const key = normalizeUserKeyForBadges(rawName);
            const badge = String(d.badge || '').trim();
            if (key && badge) nextMap.set(key, badge);
        });
        badgeSets.selected = nextMap;

        // Cargar colección userAliases una vez cada 15 min junto con las insignias para servirla localmente por /api/badges
        try {
            const aliasSnap = await getDocs(collection(econDb, 'userAliases'));
            const nextAliases = new Map();
            aliasSnap.forEach((docSnap) => {
                const d = docSnap.data ? (docSnap.data() || {}) : {};
                const fromKey = normalizeUserKeyForBadges(docSnap.id || '');
                const toVal = normalizeUserKeyForBadges(d.aliasedTo || '');
                if (fromKey && toVal) nextAliases.set(fromKey, toVal);
            });
            badgeSets.aliases = nextAliases;
        } catch (_) {}

        badgeSetsUpdatedAt = Date.now();
        trackFirestoreRead(
            badgeSets.superfan.size + badgeSets.vip.size + badgeSets.z0Vip.size +
            badgeSets.donador.size + badgeSets.z0Fan.size + badgeSets.z0Platinum.size +
            badgeSets.selected.size + badgeSets.aliases.size + 8
        );
        console.log(`🏷️ Insignias sincronizadas: superfan=${badgeSets.superfan.size} vip=${badgeSets.vip.size} z0Vip=${badgeSets.z0Vip.size} donador=${badgeSets.donador.size} z0Fan=${badgeSets.z0Fan.size} z0Platino=${badgeSets.z0Platinum.size} selected=${badgeSets.selected.size} aliases=${badgeSets.aliases.size}`);
        
        // Sincronizar también los alias de vinculación
        await refreshUserAliases();
    } catch (e) {
        trackFirestoreError(e);
        console.warn('⚠️ No se pudieron actualizar insignias (vip/z0/donador):', e && e.message ? e.message : String(e));
    } finally {
        badgeSetsRefreshing = false;
    }
}

function invalidateUserEconomyCaches(...rawKeys) {
    try {
        for (const raw of rawKeys) {
            const k = normalizeUserKeyText(raw).replace(/^@/, '');
            const kRaw = String(raw || '').trim().replace(/^@/, '').toLowerCase();
            const variants = new Set([k, kRaw].filter(Boolean));
            for (const v of variants) {
                userKeyCache.delete(v);
                userLikeStatsCache.delete(v);
                userGiftRemainderCache.delete(v);
                knownUserPointsCache.delete(v);
                pointsCmdRamCache.delete(v);
                if (global.giftCoinRemainder) global.giftCoinRemainder.delete(v);
            }
        }
    } catch (_) {}
}

async function refreshUserAliases() {
    const econDb = getEconomyDb();
    if (!econDb) return;
    try {
        const merged = {};
        const docSnap = await getDoc(doc(econDb, 'systemConfig', 'userAliases'));
        if (docSnap.exists()) {
            const legacyData = docSnap.data() || {};
            for (const [k, v] of Object.entries(legacyData)) {
                const nk = normalizeUserKeyText(k).replace(/^@/, '');
                const nv = normalizeUserKeyText(v).replace(/^@/, '');
                if (nk && nv && nk !== nv) merged[nk] = nv;
            }
        }
        // Fusionar también la colección userAliases (fuente real-time de la Web y !link)
        try {
            if (badgeSets && badgeSets.aliases && badgeSets.aliases.size > 0) {
                badgeSets.aliases.forEach((toVal, fromKey) => {
                    const nk = normalizeUserKeyText(fromKey).replace(/^@/, '');
                    const nv = normalizeUserKeyText(toVal).replace(/^@/, '');
                    if (nk && nv && nk !== nv) merged[nk] = nv;
                });
            } else {
                const aliasSnap = await getDocs(collection(econDb, 'userAliases'));
                aliasSnap.forEach((dSnap) => {
                    const d = dSnap.data ? (dSnap.data() || {}) : {};
                    const nk = normalizeUserKeyText(dSnap.id || '').replace(/^@/, '');
                    const nv = normalizeUserKeyText(d.aliasedTo || '').replace(/^@/, '');
                    if (nk && nv && nk !== nv) merged[nk] = nv;
                });
            }
        } catch (_) {}

        // Si cambió algún alias respecto al mapa previo, invalidar userKeyCache para esos handles
        const prevMap = USER_ALIASES_MAP || {};
        const changedKeys = new Set();
        for (const [k, v] of Object.entries(merged)) {
            if (prevMap[k] !== v) {
                changedKeys.add(k);
                changedKeys.add(v);
                if (prevMap[k]) changedKeys.add(prevMap[k]);
            }
        }
        for (const [k, v] of Object.entries(prevMap)) {
            if (!(k in merged)) {
                changedKeys.add(k);
                if (v) changedKeys.add(v);
            }
        }

        USER_ALIASES_MAP = merged;
        if (changedKeys.size > 0) {
            invalidateUserEconomyCaches(...Array.from(changedKeys));
        }
        console.log(`🔗 Alias de vinculación cargados (unificados): ${Object.keys(USER_ALIASES_MAP).length}`);
    } catch (e) {
        console.warn('⚠️ Error cargando userAliases:', e.message);
    }
}

async function ensureBadgeSetsFresh() {
    try {
        if (!db) return;
        const now = Date.now();
        const age = badgeSetsUpdatedAt ? (now - badgeSetsUpdatedAt) : Infinity;
        if (age > 30 * 60 * 1000) {
            await refreshBadgeSets();
        } else if (!badgeSetsUpdatedAt) {
            await refreshBadgeSets();
        }
    } catch (_) {}
}

function normalizeUserKeyText(v) {
    try {
        const raw = String(v || '').trim();
        if (!raw) return '';
        return raw
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, ' ')
            .toLowerCase();
    } catch (_) {
        return String(v || '').trim().toLowerCase();
    }
}

const userKeyCache = new Map();
async function getCanonicalUserKey(userId, displayName) {
    const uid = normalizeUserKeyText(userId);
    const name = normalizeUserKeyText(displayName);
    const now = Date.now();
    const cached = uid ? userKeyCache.get(uid) : null;
    if (cached && (now - cached.ts) < (6 * 60 * 60 * 1000)) return cached;

    let userKey = uid || name || 'anon';
    let bestDisplay = String(displayName || '').trim() || String(userId || '').trim() || userKey;

    // 0. Resolver Alias (Vinculación) - Recursivo hasta 5 niveles
    const resolveAlias = (key, depth = 0) => {
        if (!key || depth > 5) return key;
        const normKey = key.replace(/^@/, '').toLowerCase();
        if (USER_ALIASES_MAP && USER_ALIASES_MAP[normKey]) {
            const target = USER_ALIASES_MAP[normKey];
            // Si el alias apunta a sí mismo (ignorando @ y case), romper ciclo
            if (target.replace(/^@/, '').toLowerCase() === normKey) return normKey;
            return resolveAlias(target, depth + 1);
        }
        return normKey;
    };

    const aliasedKey = resolveAlias(uid || name);
    if (aliasedKey && aliasedKey !== (uid || name)) {
        userKey = aliasedKey;
        // console.log(`🔗 Usando alias para ${uid || name} -> ${userKey}`);
    }

    // FUSIÓN AUTOMÁTICA AL VUELO: Solo si el documento de nickname ya tenía registrado este mismo tiktokId.
    // Evita fusiones accidentales cuando dos usuarios distintos tienen el mismo nombre visible (nickname) en TikTok.
    const econDb = getEconomyDb();
    if (uid && name && uid !== name && aliasedKey === uid && econDb) {
        try {
            const nameDocRef = doc(econDb, 'userStats', name);
            const nameSnap = await getDoc(nameDocRef);
            if (nameSnap && typeof nameSnap.exists === 'function' && nameSnap.exists()) {
                const nameData = nameSnap.data() || {};
                const registeredTiktokId = String(nameData.tiktokId || '').trim().toLowerCase();
                if (registeredTiktokId && registeredTiktokId === uid) {
                    console.log(`[AUTO-LINK] Vinculando automáticamente TikTok ID @${uid} con cuenta previamente verificada @${name}`);
                    
                    // 1. Crear el vínculo en systemConfig/userAliases
                    await setDoc(doc(econDb, 'systemConfig', 'userAliases'), {
                        [uid]: name
                    }, { merge: true });

                    // 2. Crear el vínculo en la colección userAliases
                    await setDoc(doc(econDb, 'userAliases', uid), {
                        aliasedTo: name,
                        updatedAt: serverTimestamp()
                    });

                    // Actualizar mapa en memoria
                    if (USER_ALIASES_MAP) USER_ALIASES_MAP[uid] = name;
                    
                    // 3. Fusionar datos
                    await mergeTwoUsers(uid, name);
                    
                    userKey = name;
                }
            }
        } catch (e) {
            console.error(`[AUTO-LINK] Error en vinculación automática:`, e);
        }
    }

    try {
        if (econDb && typeof getDoc === 'function' && typeof doc === 'function') {
            let found = false;

            // 1. Intentar buscar por ID directo (aliasedKey o uid o name)
            const candidates = [];
            if (userKey) candidates.push(userKey);
            if (uid && uid !== userKey) candidates.push(uid);
            if (name && name !== uid && name !== userKey) candidates.push(name);
            
            // FALLBACK: Probar versión limpia de emojis si no se encuentra
            // Esto ayuda si la BD tiene "Juan" pero TikTok manda "Juan ⚡️"
            const cleanName = name.replace(/[^a-z0-9áéíóúñü ]/g, '').trim().replace(/\s+/g, ' ');
            if (cleanName && cleanName !== name && cleanName !== uid) {
                candidates.push(cleanName);
            }

            for (let i = 0; i < candidates.length; i++) {
                const id = candidates[i];
                try {
                    const snap = await getDoc(doc(econDb, 'userStats', id));
                    if (snap && typeof snap.exists === 'function' && snap.exists()) {
                        const data = snap.data ? (snap.data() || {}) : {};
                        const existingTiktokId = String(data.tiktokId || '').trim().toLowerCase();
                        // Si buscamos por nickname (id !== uid) y el documento ya pertenece a OTRO tiktokId, no mezclarlos
                        if (uid && id !== uid && id !== aliasedKey && existingTiktokId && existingTiktokId !== uid) {
                            continue;
                        }
                        userKey = id;
                        const dn = String(data.displayName || '').trim();
                        if (dn) bestDisplay = dn;
                        
                        // AUTO-LINK: Si encontramos por nombre pero no tiene tiktokId, lo guardamos
                        if (uid && id !== uid && !data.tiktokId) {
                            try {
                                await updateDoc(doc(econDb, 'userStats', id), { tiktokId: uid });
                                console.log(`🔗 Usuario vinculado: ${id} <-> TikTok: ${uid}`);
                            } catch (_) {}
                        }
                        found = true;
                        break;
                    }
                } catch (_) {}
            }

            // 2. Si no encontramos por ID, buscar por campo 'tiktokId' (fusión previa)
            if (!found && uid && typeof query === 'function' && typeof where === 'function' && typeof limit === 'function') {
                try {
                    const q = query(collection(econDb, 'userStats'), where('tiktokId', '==', uid), limit(1));
                    const querySnapshot = await getDocs(q);
                    if (!querySnapshot.empty) {
                        const snap = querySnapshot.docs[0];
                        userKey = snap.id;
                        const data = snap.data();
                        const dn = String(data.displayName || '').trim();
                        if (dn) bestDisplay = dn;
                        found = true;
                    }
                } catch (_) {}
            }
            
            // 3. Si sigue sin encontrar, buscar por 'aliases' (array) si existiera
             if (!found && uid && typeof query === 'function' && typeof where === 'function' && typeof limit === 'function') {
                try {
                    const q = query(collection(econDb, 'userStats'), where('aliases', 'array-contains', uid), limit(1));
                    const querySnapshot = await getDocs(q);
                    if (!querySnapshot.empty) {
                        const snap = querySnapshot.docs[0];
                        userKey = snap.id;
                        const data = snap.data();
                        const dn = String(data.displayName || '').trim();
                        if (dn) bestDisplay = dn;
                        found = true;
                    }
                } catch (_) {}
            }
        }
    } catch (_) {}

    const out = { userKey, displayName: bestDisplay, ts: now };
    if (uid) {
        if (userKeyCache.size >= 5000) {
            const firstKey = userKeyCache.keys().next().value;
            userKeyCache.delete(firstKey);
        }
        userKeyCache.set(uid, out);
    }
    return out;
}

function getCiderUrl() {
    try {
        const u = String(config.ciderUrl || '').trim();
        return u || 'http://localhost:10767';
    } catch (_) {
        return 'http://localhost:10767';
    }
}

function getPortFromUrl(urlStr, fallback) {
    try {
        const u = new URL(String(urlStr || ''));
        const p = Number(u.port || '') || fallback;
        return Number.isFinite(p) ? p : fallback;
    } catch (_) {
        return fallback;
    }
}

function startMockCiderServer(port) {
    const p = Number(port) || 10767;
    if (mockCiderHttpServer || mockCiderIo) return { ok: true, port: mockCiderPort || p };
    if (!SocketIOServer) return { ok: false, error: 'Falta dependencia socket.io (ejecuta npm install).' };

    const server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('Zero FM Mock Cider');
    });

    const ioSrv = new SocketIOServer(server, { cors: { origin: '*' } });
    ioSrv.on('connection', (socket) => {
        try {
            socket.emit('mock:status', {
                ok: true,
                queueLength: mockCiderQueue.length,
                nowPlaying: mockCiderNowPlaying
            });
        } catch (_) {}

        socket.on('safe_pre_add_queue', (payload) => {
            try {
                const name = String(payload?.name || '').trim();
                const artistName = String(payload?.artistName || '').trim();
                const appleMusicId = payload?.playParams?.id ? String(payload.playParams.id).trim() : '';
                const artworkUrl = payload?.artwork?.url ? String(payload.artwork.url).trim() : '';
                const requester = String(payload?.requester || '').trim();
                if (!name && !artistName && !appleMusicId) return;
                mockCiderQueue.push({ name, artistName, appleMusicId, artworkUrl, requester, enqueuedAt: Date.now() });
                while (mockCiderQueue.length > 100) mockCiderQueue.shift();
                ioSrv.emit('mock:queue', { queue: mockCiderQueue.slice(-50) });
            } catch (_) {}
        });

        socket.on('playback:queue:add-next', (payload) => {
            try {
                ioSrv.emit('mock:queue:add-next', payload || {});
            } catch (_) {}
        });
    });

    server.on('error', (err) => {
        console.error(`❌ Mock Cider no pudo iniciar en puerto ${p}:`, err && err.message ? err.message : String(err));
    });

    server.listen(p, () => {
        mockCiderHttpServer = server;
        mockCiderIo = ioSrv;
        mockCiderPort = p;
        console.log(`🧪 Mock Cider activo: http://localhost:${p}`);
    });

    return { ok: true, port: p };
}

function stopMockCiderServer() {
    try { if (mockCiderIo) { mockCiderIo.removeAllListeners(); mockCiderIo.close(); } } catch (_) {}
    try { if (mockCiderHttpServer) mockCiderHttpServer.close(); } catch (_) {}
    mockCiderIo = null;
    mockCiderHttpServer = null;
    mockCiderPort = 0;
    mockCiderQueue = [];
    mockCiderNowPlaying = null;
    return { ok: true };
}

function emitMockPlayback(evt = {}) {
    if (!mockCiderIo) return { ok: false, error: 'Mock Cider no está activo.' };
    const songName = String(evt.songName || evt.name || '').trim();
    const artistName = String(evt.artistName || evt.artist || '').trim();
    const requester = String(evt.requester || evt.user || '').trim();
    const appleMusicId = evt.appleMusicId ? String(evt.appleMusicId).trim() : '';
    const remainingMs = Number(evt.remainingMs || 0) || 0;
    const data = {
        name: songName,
        artistName,
        requester,
        timeRemaining: remainingMs > 0 ? Math.round(remainingMs / 1000) : undefined,
        remainingMs: remainingMs > 0 ? remainingMs : undefined
    };
    if (appleMusicId) data.playParams = { id: appleMusicId };
    mockCiderNowPlaying = { ...data, updatedAt: Date.now() };
    mockCiderIo.emit('API:Playback', { type: 'playbackStatus.nowPlayingItemDidChange', data });
    return { ok: true };
}

function pushSrEvent(evt) {
    try {
        recentSrEvents.push({ ...(evt || {}), ts: Date.now() });
        while (recentSrEvents.length > 100) recentSrEvents.shift();
    } catch (_) {}
}

function enqueueCider(item) {
    try {
        if (item && item.docId) {
            const exists = pendingCiderQueue.some(x => x.docId === item.docId);
            if (exists) return;
        }
        if (item && item.id) {
            const exists = pendingCiderQueue.some(x => x.id === item.id);
            if (exists) return;
        }
        pendingCiderQueue.push({ ...(item || {}), enqueuedAt: Date.now(), tries: (item && item.tries) ? item.tries : 0 });
        while (pendingCiderQueue.length > 50) pendingCiderQueue.shift();
    } catch (_) {}
}

async function flushCiderQueue() {
    if (ciderFlushInProgress) return;
    if (!ciderSocket || !ciderSocket.connected) return;
    ciderFlushInProgress = true;
    try {
        for (let i = 0; i < pendingCiderQueue.length; ) {
            const it = pendingCiderQueue[i];
            const tries = Number(it.tries || 0);
            if (tries >= 3) { pendingCiderQueue.splice(i, 1); continue; }

            let appleMusicId = it.appleMusicId ? String(it.appleMusicId).trim() : '';
            let songName = it.songName ? String(it.songName).trim() : '';
            let artistName = it.artistName ? String(it.artistName).trim() : '';
            let artworkUrl = it.artworkUrl ? String(it.artworkUrl).trim() : '';
            let trackViewUrl = it.trackViewUrl ? String(it.trackViewUrl).trim() : '';

            if (!appleMusicId && (songName || artistName)) {
                try {
                    const idLookup = await resolveTrackFromQuery(`${songName} ${artistName}`.trim());
                    if (idLookup && idLookup.appleMusicId) {
                        appleMusicId = idLookup.appleMusicId;
                        trackViewUrl = idLookup.trackViewUrl || '';
                        if (!artworkUrl) artworkUrl = idLookup.artworkUrl || '';
                        if (!songName) songName = idLookup.songName || songName;
                        if (!artistName) artistName = idLookup.artistName || artistName;
                    }
                } catch (_) {}
            }

            if (!appleMusicId) {
                it.tries = tries + 1;
                i += 1;
                continue;
            }

            try {
                ciderSocket.emit('safe_pre_add_queue', {
                    artwork: { url: artworkUrl },
                    name: songName,
                    artistName: artistName,
                    requester: it.user ? String(it.user) : '',
                    requesterId: it.userId ? String(it.userId) : '',
                    playParams: { id: String(appleMusicId) },
                    url: trackViewUrl,
                    next: true
                });
                ciderSocket.emit('playback:queue:add-next', { id: String(appleMusicId) });
                pushSrEvent({ source: it.source || 'ciderFlush', user: it.user, userId: it.userId, query: it.query, accepted: true, queueSaved: !!it.queueSaved, ciderSent: true, ciderQueued: false });
                
                // Actualizar Firestore con ciderSent = true si tenemos docId
                if (it.docId) {
                    updateDocFn(docFn(db, 'solicitudes', it.docId), { ciderSent: true }).catch(() => {});
                }
                
                pendingCiderQueue.splice(i, 1);
            } catch (e) {
                it.tries = tries + 1;
                pushSrEvent({ source: it.source || 'ciderFlush', user: it.user, userId: it.userId, query: it.query, accepted: true, queueSaved: !!it.queueSaved, ciderSent: false, ciderQueued: true, error: e && e.message ? e.message : String(e) });
                i += 1;
            }
        }
    } finally {
        ciderFlushInProgress = false;
    }
}

// --- FUNCION PRINCIPAL ---
function startBot() {
    // Cargar configuración de Firebase
    let firebaseConfig;
    try {
        if (fs.existsSync(PROFILE_FB_CONFIG_FILE)) {
            delete require.cache[require.resolve(PROFILE_FB_CONFIG_FILE)];
            firebaseConfig = require(PROFILE_FB_CONFIG_FILE);
        } else {
            // Fallback si no existe el archivo (usar credenciales por defecto)
            firebaseConfig = {
              apiKey: "AIzaSyA6c3EaIvuPEfM6sTV0YHqCBHuz35ZmNIU",
              authDomain: "zero-strom-web.firebaseapp.com",
              projectId: "zero-strom-web",
              storageBucket: "zero-strom-web.firebasestorage.app",
              messagingSenderId: "758369466349",
              appId: "1:758369466349:web:f2ced362a5a049c70b59e4",
              databaseURL: "https://zero-strom-web-default-rtdb.firebaseio.com"
            };
        }
    } catch (e) {
        console.error("Error cargando configuración de Firebase:", e);
    }

    // Inicializar Firebase
    let firebaseApp;
    try {
        const { getApps, getApp } = require('firebase/app');
        if (getApps().length === 0) {
            // Si no hay ninguna app, inicializarla
            firebaseApp = initializeApp(firebaseConfig);
        } else {
            // Si hay alguna, buscar si existe la default '[DEFAULT]'
            const existingDefault = getApps().find(app => app.name === '[DEFAULT]');
            if (existingDefault) {
                firebaseApp = existingDefault;
            } else {
                // Si hay apps pero no la default, inicializarla
                firebaseApp = initializeApp(firebaseConfig);
            }
        }
        // Usar la función importada al principio, no la global
        db = getFirestore(firebaseApp);
        try {
            rtdb = (firebaseConfig && firebaseConfig.databaseURL) ? getDatabase(firebaseApp) : null;
        } catch (_) {
            rtdb = null;
        }
        try {
            const { getAuth, signInAnonymously } = require('firebase/auth');
            const auth = getAuth(firebaseApp);
            firebaseAuthPromise = signInAnonymously(auth).catch((e) => {
                console.warn('⚠️ No se pudo autenticar Firebase (anon):', e && e.message ? e.message : String(e));
            });
        } catch (_) {
            firebaseAuthPromise = Promise.resolve();
        }
        initSharedEconomyDb(firebaseConfig);
    } catch (e) {
        // Fallback final: si todo falla, intentar recuperar la app existente por nombre
        if (e.code === 'app/duplicate-app') {
             console.log("⚠️ Detectada app duplicada en startBot, recuperando instancia existente...");
             try {
                 const { getApp } = require('firebase/app');
                 firebaseApp = getApp();
                 db = getFirestore(firebaseApp);
                 try {
                     rtdb = (firebaseConfig && firebaseConfig.databaseURL) ? getDatabase(firebaseApp) : null;
                 } catch (_) {
                     rtdb = null;
                 }
                 try {
                     const { getAuth, signInAnonymously } = require('firebase/auth');
                     const auth = getAuth(firebaseApp);
                     firebaseAuthPromise = signInAnonymously(auth).catch(() => {});
                 } catch (_) { firebaseAuthPromise = Promise.resolve(); }
                 initSharedEconomyDb(firebaseConfig);
             } catch (err2) {
                 console.error("Error FATAL recuperando Firebase:", err2);
             }
        } else {
             console.error("Error inicializando Firebase en startBot:", e);
        }
    }
    
    // Mantener señal de botActive fresca sin sobreescribir los contadores de sesión (sessionLikes/sessionCoins) al iniciar
    const updateBotActiveHeartbeat = async () => {
        if (!db) return;
        try {
            await setDoc(doc(db, 'globalStats', 'general'), {
                botActive: true,
                lastUpdate: serverTimestamp()
            }, { merge: true });
        } catch (_) {}
    };

    // Cargar estado inicial del temporizador desde Firestore después de autenticarse
    if (firebaseAuthPromise) {
        firebaseAuthPromise.then(async () => {
            console.log("⏰ Firebase autenticado. Cargando temporizador de Firestore...");
            await loadTimerFromFirestore();
            await ensureProfileEconomyDocsOnBoot();
            startSeasonEconomyScheduler();
            await updateBotActiveHeartbeat();
            await seedOverlaysToRtdbOnBoot();
        }).catch((err) => {
            console.warn("⚠️ Error en auth al cargar temporizador:", err);
        });
    } else {
        setTimeout(loadTimerFromFirestore, 1500);
    }

    // Mantener señal de botActive fresca cada 5 min (sincronizado con margen de 6 min + check local en queue.js; ahorra ~80% de cuota)
    setInterval(() => {
        updateBotActiveHeartbeat();
    }, 5 * 60 * 1000);
    
    // --- FUSIÓN AUTOMÁTICA DE ALIASES EN EL INICIO ---
    setTimeout(async () => {
        try {
            console.log("🧹 Iniciando fusión automática de usuarios vinculados (aliases)...");
            const docSnap = await getDoc(doc(db, 'systemConfig', 'userAliases'));
            if (docSnap.exists()) {
                const aliases = docSnap.data() || {};
                const aliasPairs = Object.entries(aliases);
                console.log(`🔍 Procesando ${aliasPairs.length} vinculaciones para buscar duplicados...`);
                for (const [sourceKeyRaw, targetKeyRaw] of aliasPairs) {
                    const sourceKey = String(sourceKeyRaw).trim().toLowerCase();
                    const targetKey = String(targetKeyRaw).trim().toLowerCase();
                    if (sourceKey && targetKey && sourceKey !== targetKey) {
                        await mergeTwoUsers(sourceKey, targetKey);
                    }
                }
                console.log("✅ Fusión automática de vinculaciones completada.");
            }
        } catch (err) {
            console.error("❌ Error en autofusión de vinculaciones:", err);
        }
    }, 5000); // Esperar 5s a que la conexión se estabilice

    try { refreshBadgeSets(); } catch (_) {}
    try {
        if (badgeRefreshInterval) clearInterval(badgeRefreshInterval);
        // Cada 30 min (en vez de 5 min): ahorra ~83% de lecturas de colecciones completas
        badgeRefreshInterval = setInterval(() => { refreshBadgeSets().catch(() => {}); }, 30 * 60 * 1000);
    } catch (_) {}
    setTimeout(() => { purgeOldNotificationsOnce().catch(() => {}); }, 25000);

    // --- SERVIDOR WEB (DASHBOARD) ---
    const app = express();
    const PORT = Number(process.env.PORT || config.dashboardPort || 3000) || 3000;

    // CORS & No-Cache Middleware - Restringe acceso cross-origin a orígenes locales/extensión/ZeroFM
    const isTrustedLocalOrExtOrigin = (origin) => {
        if (!origin || origin === 'null') return true;
        try {
            if (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://')) return true;
            const u = new URL(origin);
            const h = u.hostname.toLowerCase();
            if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return true;
            if (h === 'localtest.me' || h.endsWith('.localtest.me') || h.endsWith('.nip.io')) return true;
            if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
            if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
            if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
        } catch (_) {}
        return false;
    };
    const isAllowedProjectWebOrigin = (origin) => {
        if (!origin) return false;
        try {
            const u = new URL(origin);
            const h = u.hostname.toLowerCase();
            if (h === 'zeroferreira.github.io') return true;
            if (h === 'zero-strom-web.web.app' || h === 'zero-strom-web.firebaseapp.com') return true;
            if (h === 'zer0-gaming.web.app' || h === 'zer0-gaming.firebaseapp.com') return true;
            if (h === 'zero-fm-canciones.vercel.app' || /^zero-fm-canciones-[a-z0-9-]+\.vercel\.app$/.test(h)) return true;
            if (h === 'lista-zero.vercel.app' || /^lista-zero-[a-z0-9-]+\.vercel\.app$/.test(h)) return true;
            if (h === 'bot-overlays.vercel.app' || /^bot-overlays-[a-z0-9-]+\.vercel\.app$/.test(h)) return true;
            if (h === 'zer0-bot.vercel.app' || /^zer0-bot-[a-z0-9-]+\.vercel\.app$/.test(h)) return true;
            if (h === 'zero-bot.vercel.app' || /^zero-bot-[a-z0-9-]+\.vercel\.app$/.test(h)) return true;
        } catch (_) {}
        return false;
    };
    const resolveAllowedCorsOrigin = (req) => {
        const origin = req.headers.origin;
        if (!origin) return null;
        if (isTrustedLocalOrExtOrigin(origin)) return origin;
        const p = req.path || '';
        const isSensitiveRoute = p.startsWith('/api/config') || p.startsWith('/api/tiktok/') || p.startsWith('/api/server/') || p.includes('-profile') || p.startsWith('/api/profile/');
        if (!isSensitiveRoute && isAllowedProjectWebOrigin(origin)) return origin;
        return null;
    };

    app.use((req, res, next) => {
        const allowedOrigin = resolveAllowedCorsOrigin(req);
        if (allowedOrigin) {
            res.header('Access-Control-Allow-Origin', allowedOrigin);
            res.header('Vary', 'Origin');
        }
        res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
        res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
        
        // Evitar caché de archivos estáticos y APIs en el panel
        res.header('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.header('Pragma', 'no-cache');
        res.header('Expires', '0');

        if (req.method === 'OPTIONS') {
            return res.sendStatus(allowedOrigin || !req.headers.origin ? 200 : 403);
        }
        next();
    });

    // Guard para acciones administrativas sensibles (solo localhost / loopback del equipo anfitrión)
    const isLoopbackRequest = (req) => {
        const ip = String(req.ip || (req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '').trim();
        return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
    };
    const requireLoopbackAdmin = (req, res, next) => {
        if (isLoopbackRequest(req)) return next();
        return res.status(403).json({ error: 'Acción administrativa restringida al equipo local (localhost).' });
    };
    const getMaskedPublicConfig = () => ({
        ...config,
        sessionId: config.sessionId ? maskSecret(config.sessionId) : '',
        ttTargetIdc: config.ttTargetIdc ? maskSecret(config.ttTargetIdc) : '',
        eulerApiKey: config.eulerApiKey ? maskSecret(config.eulerApiKey) : ''
    });

    app.use(express.json({ limit: '2mb' }));

    const DEFAULT_FALLBACK_FB_CONFIG = {
        apiKey: "AIzaSyA6c3EaIvuPEfM6sTV0YHqCBHuz35ZmNIU",
        authDomain: "zero-strom-web.firebaseapp.com",
        projectId: "zero-strom-web",
        storageBucket: "zero-strom-web.firebasestorage.app",
        messagingSenderId: "758369466349",
        appId: "1:758369466349:web:f2ced362a5a049c70b59e4",
        databaseURL: "https://zero-strom-web-default-rtdb.firebaseio.com"
    };

    function readProfileFirebaseConfig(profileName) {
        const fbConfigFile = path.join(PROFILES_DIR, profileName, 'firebase-config.js');
        if (fs.existsSync(fbConfigFile)) {
            try {
                delete require.cache[require.resolve(fbConfigFile)];
                const loaded = require(fbConfigFile);
                if (loaded && typeof loaded === 'object' && loaded.projectId) {
                    return loaded;
                }
            } catch (e) {
                console.warn(`⚠️ Error leyendo firebase-config.js de [${profileName}]:`, e.message);
            }
        }
        return { ...DEFAULT_FALLBACK_FB_CONFIG };
    }

    function computeProfileConfigHash(profileName, fbConfig) {
        const payload = JSON.stringify({
            profile: profileName,
            projectId: fbConfig && fbConfig.projectId || '',
            apiKey: fbConfig && fbConfig.apiKey || '',
            appId: fbConfig && fbConfig.appId || '',
            databaseURL: fbConfig && fbConfig.databaseURL || ''
        });
        return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
    }

    function serializeProfileFirebaseFile(profileName, fbConfig) {
        return `/**\n * firebase-config.js — Zero FM (Perfil ${profileName})\n */\nvar firebaseConfig = (typeof window !== 'undefined' && (window.ZERO_FM_FIREBASE || window.firebaseConfig)) || ${JSON.stringify(fbConfig, null, 2)};\n\nif (typeof window !== 'undefined') {\n    window.ZERO_FM_FIREBASE = firebaseConfig;\n    window.firebaseConfig = firebaseConfig;\n}\nif (typeof module !== 'undefined' && module.exports) {\n    module.exports = firebaseConfig;\n}\n`;
    }

    function parseFirebaseConfigInput(rawInput) {
        let obj = null;
        if (rawInput && typeof rawInput === 'object') {
            obj = rawInput;
        } else if (typeof rawInput === 'string') {
            const trimmed = rawInput.trim();
            if (!trimmed) throw new Error('Configuración de Firebase vacía.');
            // Intentar JSON directo primero
            try {
                obj = JSON.parse(trimmed);
            } catch (_) {
                // Extraer objeto { ... } de un snippet JS pegado desde Firebase Console
                const firstBrace = trimmed.indexOf('{');
                const lastBrace = trimmed.lastIndexOf('}');
                if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
                    throw new Error('No se encontró un bloque { ... } válido en la configuración de Firebase.');
                }
                const block = trimmed.slice(firstBrace, lastBrace + 1);
                const extracted = {};
                const allowedKeys = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId', 'databaseURL', 'measurementId'];
                for (const key of allowedKeys) {
                    const rx = new RegExp(`(?:["']?${key}["']?)\\s*:\\s*["']([^"']+)["']`);
                    const m = block.match(rx);
                    if (m && m[1]) extracted[key] = m[1].trim();
                }
                obj = extracted;
            }
        }
        if (!obj || typeof obj !== 'object') {
            throw new Error('Formato de configuración de Firebase inválido.');
        }
        const clean = {};
        const allowedKeys = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId', 'databaseURL', 'measurementId'];
        for (const key of allowedKeys) {
            if (typeof obj[key] === 'string' && obj[key].trim()) {
                clean[key] = obj[key].trim();
            }
        }
        if (!clean.apiKey || !clean.projectId || !clean.appId) {
            throw new Error('Faltan campos obligatorios de Firebase (apiKey, projectId y appId).');
        }
        if (!clean.authDomain) clean.authDomain = `${clean.projectId}.firebaseapp.com`;
        if (!clean.storageBucket) clean.storageBucket = `${clean.projectId}.firebasestorage.app`;
        return clean;
    }

    // Endpoint ligero para que overlays y Dashboard detecten cambios de perfil/Firebase en tiempo real
    app.get('/api/profile-watch', (req, res) => {
        const fbConfig = readProfileFirebaseConfig(activeProfile);
        const configHash = computeProfileConfigHash(activeProfile, fbConfig);
        res.json({
            activeProfile: activeProfile,
            tiktokUsername: TIKTOK_USERNAME || config.tiktokUsername || activeProfile,
            projectId: fbConfig.projectId || '',
            configHash: configHash,
            startedAt: BOT_STARTED_AT
        });
    });

    // Endpoint dinámico para servir configuración de Firebase del perfil activo a todos los overlays (ANTES de express.static)
    app.get('/firebase-config.js', (req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        try {
            const fbConfig = readProfileFirebaseConfig(activeProfile);
            const configHash = computeProfileConfigHash(activeProfile, fbConfig);
            const profileMeta = {
                name: activeProfile,
                tiktokUsername: TIKTOK_USERNAME || config.tiktokUsername || activeProfile,
                projectId: fbConfig.projectId || '',
                configHash: configHash
            };
            const isGamingProf = Boolean(
                (fbConfig && fbConfig.projectId === 'zer0-gaming') ||
                /(?:game|jueg|gaming)/i.test(String(activeProfile || ''))
            );
            const script = [
                `window.ZERO_FM_FIREBASE = ${JSON.stringify(fbConfig)};`,
                `window.firebaseConfig = window.ZERO_FM_FIREBASE;`,
                `var firebaseConfig = window.ZERO_FM_FIREBASE;`,
                `window.ZERO_FM_PROFILE = ${JSON.stringify(profileMeta)};`,
                `window.ZERO_FM_IS_GAMING = ${JSON.stringify(isGamingProf)};`,
                `window.ZERO_FM_STORAGE_PREFIX = ${JSON.stringify(isGamingProf ? 'gamez_' : '')};`,
                `(function(){`,
                `  var PROFILE_NAME = ${JSON.stringify(activeProfile)};`,
                `  var CONFIG_HASH = ${JSON.stringify(configHash)};`,
                `  var SCOPED_KEYS = [`,
                `    'zerofm_chat_cache',`,
                `    'offline_overlays_config',`,
                `    'offline_goals_config',`,
                `    'zero_announcements_widget_config',`,
                `    'zero_artists_widget_config',`,
                `    'zero_cider_widget_config',`,
                `    'stats_ticker_settings',`,
                `    'rouletteTheme',`,
                `    'rouletteOverlayEnabled'`,
                `  ];`,
                `  try {`,
                `    var ls = window.localStorage;`,
                `    if (ls) {`,
                `      var prevProfile = ls.getItem('__zero_fm_active_profile');`,
                `      if (prevProfile && prevProfile !== PROFILE_NAME) {`,
                `        var savedPrev = {};`,
                `        for (var i = 0; i < SCOPED_KEYS.length; i++) {`,
                `          var k = SCOPED_KEYS[i];`,
                `          var val = ls.getItem(k);`,
                `          if (val !== null) savedPrev[k] = val;`,
                `          ls.removeItem(k);`,
                `        }`,
                `        ls.setItem('__zero_fm_profile_store__' + prevProfile, JSON.stringify(savedPrev));`,
                `        var rawNext = ls.getItem('__zero_fm_profile_store__' + PROFILE_NAME);`,
                `        if (rawNext) {`,
                `          try {`,
                `            var parsedNext = JSON.parse(rawNext);`,
                `            if (parsedNext && typeof parsedNext === 'object') {`,
                `              for (var j = 0; j < SCOPED_KEYS.length; j++) {`,
                `                var nk = SCOPED_KEYS[j];`,
                `                if (typeof parsedNext[nk] === 'string') ls.setItem(nk, parsedNext[nk]);`,
                `              }`,
                `            }`,
                `          } catch (_) {}`,
                `        }`,
                `      }`,
                `      ls.setItem('__zero_fm_active_profile', PROFILE_NAME);`,
                `    }`,
                `  } catch (_) {}`,
                `  if (typeof window !== 'undefined' && !window.__ZERO_FM_PROFILE_WATCHER_STARTED && (window.location.protocol === 'http:' || window.location.protocol === 'https:')) {`,
                `    window.__ZERO_FM_PROFILE_WATCHER_STARTED = true;`,
                `    var reloading = false;`,
                `    function triggerProfileReload(nextName) {`,
                `      if (reloading) return;`,
                `      reloading = true;`,
                `      try { console.log('[ZeroFM] Cambio de perfil detectado (' + PROFILE_NAME + ' -> ' + nextName + '). Recargando overlay...'); } catch (_) {}`,
                `      window.location.reload();`,
                `    }`,
                `    if (typeof BroadcastChannel !== 'undefined') {`,
                `      try {`,
                `        var ch = new BroadcastChannel('zero_fm_profile_switch');`,
                `        ch.onmessage = function(ev) {`,
                `          var d = ev && ev.data;`,
                `          if (!d || d.type !== 'profile_switched') return;`,
                `          if ((d.activeProfile && d.activeProfile !== PROFILE_NAME) || (d.configHash && d.configHash !== CONFIG_HASH)) {`,
                `            triggerProfileReload(d.activeProfile || PROFILE_NAME);`,
                `          }`,
                `        };`,
                `      } catch (_) {}`,
                `    }`,
                `    if (typeof fetch === 'function') {`,
                `      var watchTimer = setInterval(function() {`,
                `        if (reloading) return;`,
                `        fetch('/api/profile-watch', { cache: 'no-store' })`,
                `          .then(function(r) { return r && r.ok ? r.json() : null; })`,
                `          .then(function(data) {`,
                `            if (!data || !data.activeProfile) return;`,
                `            if (data.tiktokUsername && window.ZERO_FM_PROFILE) {`,
                `              window.ZERO_FM_PROFILE.tiktokUsername = data.tiktokUsername;`,
                `            }`,
                `            if (data.activeProfile !== PROFILE_NAME || (data.configHash && data.configHash !== CONFIG_HASH)) {`,
                `              clearInterval(watchTimer);`,
                `              triggerProfileReload(data.activeProfile);`,
                `            }`,
                `          })`,
                `          .catch(function() {});`,
                `      }, 3500);`,
                `    }`,
                `  }`,
                `})();`
            ].join('\n');
            res.send(script);
        } catch (e) {
            res.status(500).send(`console.error("Error reading firebase-config.js:", ${JSON.stringify(e.message)});`);
        }
    });

    app.use(express.static(path.join(__dirname, 'public')));
    app.use('/gifts', express.static(path.join(__dirname, '..', 'REGALOS DE TIK TOK PNG By Adbra')));

    // Subida de video Quiéreme sin dependencias externas (solo módulos nativos de Node.js)
    app.post('/api/upload/quiereme', (req, res) => {
        const contentType = req.headers['content-type'] || '';
        if (!contentType.includes('multipart/form-data')) {
            return res.status(400).json({ error: 'Se requiere multipart/form-data' });
        }

        // Extraer el boundary del header
        const boundaryMatch = contentType.match(/boundary=(.+)$/);
        if (!boundaryMatch) {
            return res.status(400).json({ error: 'No se encontró el boundary del formulario.' });
        }
        const boundary = '--' + boundaryMatch[1];

        const chunks = [];
        let totalBytes = 0;
        const MAX_UPLOAD_BYTES = 250 * 1024 * 1024; // 250 MB máximo
        let aborted = false;
        req.on('data', chunk => {
            if (aborted) return;
            totalBytes += chunk.length;
            if (totalBytes > MAX_UPLOAD_BYTES) {
                aborted = true;
                res.status(413).json({ error: 'El archivo de video supera el límite de 250 MB.' });
                try { req.destroy(); } catch (_) {}
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (aborted) return;
            try {
                const body = Buffer.concat(chunks);
                const boundaryBuf = Buffer.from(boundary);

                // Encontrar el bloque del archivo en los datos multipart
                const headerEnd = Buffer.from('\r\n\r\n');
                let start = body.indexOf(boundaryBuf);
                let savedFile = null;
                let savedExt = '.mp4';

                while (start !== -1) {
                    const headerStart = start + boundaryBuf.length + 2; // skip \r\n
                    const headerFinish = body.indexOf(headerEnd, headerStart);
                    if (headerFinish === -1) break;

                    const headerStr = body.slice(headerStart, headerFinish).toString();
                    const dataStart = headerFinish + headerEnd.length;

                    const nextBoundary = body.indexOf(boundaryBuf, dataStart);
                    const dataEnd = nextBoundary === -1 ? body.length : nextBoundary - 2; // -2 para \r\n

                    // Solo procesar partes que sean archivos de video (.mp4 o .mov)
                    if (headerStr.includes('filename=') && (headerStr.includes('video') || headerStr.includes('.mp4') || headerStr.includes('.mov'))) {
                        const filenameMatch = headerStr.match(/filename="([^"]+)"/);
                        if (filenameMatch) {
                            const originalName = filenameMatch[1];
                            const rawExt = path.extname(originalName).toLowerCase();
                            savedExt = (rawExt === '.mov' || rawExt === '.mp4') ? rawExt : '.mp4';
                            const destPath = path.join(__dirname, '..', 'QUIEREME' + savedExt);
                            const fileData = body.slice(dataStart, dataEnd);
                            fs.writeFileSync(destPath, fileData);
                            savedFile = 'QUIEREME' + savedExt;
                            console.log(`📤 Video Quiéreme subido con éxito: ${savedFile} (${fileData.length} bytes)`);
                        }
                    }

                    start = nextBoundary;
                }

                if (savedFile) {
                    res.json({ success: true, url: `/QUIEREME${savedExt}` });
                } else {
                    res.status(400).json({ error: 'No se encontró el archivo de video en la solicitud.' });
                }
            } catch (e) {
                console.error('Error procesando subida de video:', e);
                res.status(500).json({ error: 'Error interno al guardar el video.' });
            }
        });
        req.on('error', err => {
            console.error('Error en stream de subida:', err);
            res.status(500).json({ error: 'Error en la transferencia del archivo.' });
        });
    });


    const findQuieremeFile = () => {
        const parentDir = path.join(__dirname, '..');
        if (!fs.existsSync(parentDir)) return null;
        try {
            const files = fs.readdirSync(parentDir);
            const normalize = (str) => str.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, "");
            
            // 1. Buscar coincidencia en archivos .mp4 (máxima compatibilidad universal)
            const mp4Match = files.find(f => normalize(f).includes("quiereme") && f.endsWith(".mp4"));
            if (mp4Match) return path.join(parentDir, mp4Match);
            
            // 2. Buscar coincidencia en archivos .mov (segunda opción)
            const movMatch = files.find(f => normalize(f).includes("quiereme") && f.endsWith(".mov"));
            if (movMatch) return path.join(parentDir, movMatch);
        } catch (e) {
            console.error("Error buscando archivo de Quiéreme:", e);
        }
        return null;
    };

    // Ruta universal para video Quiéreme (sin importar extensión)
    app.get('/quiereme-video', (req, res) => {
        const filePath = findQuieremeFile();
        console.log('[Quiéreme] Solicitud /quiereme-video, archivo encontrado:', filePath);
        if (filePath && fs.existsSync(filePath)) {
            const ext = path.extname(filePath).toLowerCase();
            const mimeType = ext === '.mov' ? 'video/quicktime' : 'video/mp4';
            res.setHeader('Content-Type', mimeType);
            res.sendFile(filePath);
        } else {
            console.warn('[Quiéreme] Archivo no encontrado para /quiereme-video');
            res.sendStatus(404);
        }
    });

    app.get('/:filename', (req, res, next) => {
        const filename = req.params.filename;
        const ext = path.extname(filename).toLowerCase();
        if (ext === '.mov' || ext === '.mp4') {
            const parentDir = path.resolve(path.join(__dirname, '..'));
            const filePath = path.resolve(path.join(__dirname, '..', filename));
            // Seguridad: solo servir archivos que estén dentro del directorio padre
            if (!filePath.startsWith(parentDir + path.sep) && filePath !== parentDir) {
                return next();
            }
            if (fs.existsSync(filePath)) {
                const mimeType = ext === '.mov' ? 'video/quicktime' : 'video/mp4';
                res.setHeader('Content-Type', mimeType);
                return res.sendFile(filePath);
            }
            
            // Fallback: si el archivo exacto no existe, buscar el archivo quiereme por defecto
            const normalizedName = filename.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9.]+/g, '');
            if (normalizedName.replace(/\..+$/, '') === 'quiereme') {
                const fallbackPath = findQuieremeFile();
                if (fallbackPath && fs.existsSync(fallbackPath)) {
                    const fallbackExt = path.extname(fallbackPath).toLowerCase();
                    const mimeType = fallbackExt === '.mov' ? 'video/quicktime' : 'video/mp4';
                    res.setHeader('Content-Type', mimeType);
                    return res.sendFile(fallbackPath);
                }
            }
        }
        next();
    });

    app.get('/api/status', (req, res) => {
        const nets = os.networkInterfaces();
        const localIps = [];
        for (const iface of Object.values(nets)) {
            for (const net of iface) {
                if (net.family === 'IPv4' && !net.internal) {
                    localIps.push(net.address);
                }
            }
        }
        const nowMs = Date.now();
        const quota429Active = isFirestoreQuotaCooldown();
        const lastEvAgeSec = botHealthTelemetry.lastTikTokEventAt > 0
            ? Math.max(0, Math.round((nowMs - botHealthTelemetry.lastTikTokEventAt) / 1000))
            : null;
        const blackBoxAgeSec = botHealthTelemetry.lastBlackBoxSaveAt > 0
            ? Math.max(0, Math.round((nowMs - botHealthTelemetry.lastBlackBoxSaveAt) / 1000))
            : null;
        res.json({
            activeProfile: activeProfile,
            tiktokUsername: TIKTOK_USERNAME,
            tiktokState: (tiktokLiveConnection && tiktokLiveConnection.isConnected) ? 'connected' : 'disconnected',
            isConnecting: !!isConnecting,
            isRetrying: !!isRetrying,
            retrySecondsRemaining: isRetrying ? Math.max(0, Math.ceil((retryTimeoutEnd - Date.now()) / 1000)) : 0,
            lastConnectionError: lastConnectionError || '',
            ciderConnected: !!(ciderSocket && ciderSocket.connected),
            pendingCider: pendingCiderQueue.length,
            mockCiderActive: !!mockCiderIo,
            mockCiderPort: mockCiderPort || null,
            localIps: localIps,
            dashboardPort: PORT,
            health: {
                uptimeSec: Math.max(0, Math.round((nowMs - botHealthTelemetry.startedAt) / 1000)),
                lastTikTokEventAgeSec: lastEvAgeSec,
                lastTikTokEventType: botHealthTelemetry.lastTikTokEventType || '',
                firebaseQuota429: quota429Active,
                lastFirestoreError: botHealthTelemetry.lastFirestoreError || '',
                firestoreReadsEst: botHealthTelemetry.firestoreReadsEst,
                firestoreWritesEst: botHealthTelemetry.firestoreWritesEst,
                likeCacheHits: botHealthTelemetry.likeCacheHits,
                joinBurstSkipped: botHealthTelemetry.joinBurstSkipped,
                watchdogReconnects: botHealthTelemetry.watchdogReconnects,
                blackBoxAgeSec: blackBoxAgeSec,
                blackBoxRecovered: botHealthTelemetry.blackBoxRecovered,
                ludoEnabled: Boolean(overlayAlertsConfig && overlayAlertsConfig.ludoOverlayEnabled !== false),
                rouletteEnabled: Boolean(overlayAlertsConfig && overlayAlertsConfig.rouletteOverlayEnabled !== false),
                sessionLikersCount: sessionLikes.size,
                sessionGiftersCount: sessionDonations.size
            }
        });
    });

    app.get('/api/debug-status', (req, res) => {
        res.json({
            dbStatusInitialized: !!dbStatus,
            activeProfile: activeProfile,
            configTiktokUsername: config.tiktokUsername,
            TIKTOK_USERNAME: TIKTOK_USERNAME,
            tiktokIsConnected: !!(tiktokLiveConnection && tiktokLiveConnection.isConnected),
            fbConfigLoaded: !!PROFILE_FB_CONFIG_FILE,
            fbConfigFileExists: require('fs').existsSync(PROFILE_FB_CONFIG_FILE)
        });
    });

    app.get('/api/myinstants/search', (req, res) => {
        const query = req.query.q || '';
        if (!query.trim()) {
            return res.json({ success: true, results: [] });
        }
        
        const https = require('https');
        const searchUrl = `https://www.myinstants.com/en/search/?name=${encodeURIComponent(query)}`;
        let responded = false;
        const finishError = (msg) => {
            if (responded || res.headersSent) return;
            responded = true;
            res.status(500).json({ success: false, error: msg });
        };

        const upReq = https.get(searchUrl, {
            timeout: 10000,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
            }
        }, (clientRes) => {
            let body = '';
            const MAX_BYTES = 2 * 1024 * 1024;
            clientRes.on('data', (chunk) => {
                if (body.length < MAX_BYTES) body += chunk;
            });
            clientRes.on('end', () => {
                if (responded || res.headersSent) return;
                responded = true;
                const regex = /class="instant">[\s\S]*?onclick="play\('([^']*)'[\s\S]*?class="instant-link[^"]*">([^<]*)/g;
                let match;
                const results = [];
                while ((match = regex.exec(body)) !== null) {
                    results.push({
                        name: match[2].trim(),
                        audio: 'https://www.myinstants.com' + match[1]
                    });
                }
                res.json({ success: true, results });
            });
        });
        upReq.on('timeout', () => {
            upReq.destroy();
            finishError('Timeout consultando MyInstants');
        });
        upReq.on('error', (e) => {
            finishError(e.message);
        });
    });

    app.get('/api/tts/logs', (req, res) => {
        res.json({ logs: ttsLogs });
    });

    app.post('/api/tiktok/session', requireLoopbackAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            if (!body.sessionId) {
                return res.status(400).json({ ok: false, error: 'Falta sessionId' });
            }
            
            config.sessionId = body.sessionId;
            if (body.ttTargetIdc !== undefined) {
                config.ttTargetIdc = String(body.ttTargetIdc || '').trim();
            }
            fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
            console.log(`🔑 Session ID sincronizado automáticamente desde la extensión.`);
            
            // Si estaba conectado o reintentando, reconectar para aplicar la nueva sesión
            if (retryTimeoutId) {
                clearTimeout(retryTimeoutId);
                retryTimeoutId = null;
            }
            isRetrying = false;
            consecutiveTikTokBlockErrors = 0;
            consecutiveOfflineErrors = 0;

            if (tiktokLiveConnection) {
                console.log("🔄 Reiniciando conexión para usar la nueva sesión...");
                cleanupTikTokConnection();
                isConnecting = false;
                tiktokConnectionOptions = buildTikTokConnectionOptions();
                tiktokLiveConnection = new WebcastPushConnection(TIKTOK_USERNAME, tiktokConnectionOptions);
                setupListeners();
                if (!manualDisconnect) {
                    connectToLive();
                }
            }
            
            res.json({ ok: true, message: 'Session ID guardado con éxito' });
        } catch (err) {
            console.error('Error al sincronizar session ID:', err);
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    app.post('/api/tiktok/connect', async (req, res) => {
        try {
            manualDisconnect = false;
            
            const body = req.body || {};
            let configChanged = false;
            if (body.tiktokUsername && body.tiktokUsername !== config.tiktokUsername) {
                config.tiktokUsername = body.tiktokUsername;
                TIKTOK_USERNAME = body.tiktokUsername;
                configChanged = true;
            }
            if (body.sessionId !== undefined && body.sessionId !== config.sessionId) {
                config.sessionId = body.sessionId;
                configChanged = true;
            }
            if (body.ttTargetIdc !== undefined && body.ttTargetIdc !== config.ttTargetIdc) {
                config.ttTargetIdc = String(body.ttTargetIdc || '').trim();
                configChanged = true;
            }
            if (body.eulerApiKey !== undefined && String(body.eulerApiKey || '').trim() !== String(config.eulerApiKey || '').trim()) {
                config.eulerApiKey = String(body.eulerApiKey || '').trim();
                bypassInvalidEulerKey = false;
                configChanged = true;
            }
            if (configChanged) {
                fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
                console.log(`💾 Configuración de TikTok actualizada manualmente: Username = ${config.tiktokUsername}`);
            }
            
            if (retryTimeoutId) {
                clearTimeout(retryTimeoutId);
                retryTimeoutId = null;
            }
            isRetrying = false;
            consecutiveTikTokBlockErrors = 0;
            consecutiveOfflineErrors = 0;

            cleanupTikTokConnection();
            
            isConnecting = false;
            tiktokConnectionOptions = buildTikTokConnectionOptions();
            tiktokLiveConnection = new WebcastPushConnection(TIKTOK_USERNAME, tiktokConnectionOptions);
            setupListeners();
            
            connectToLive();
            
            res.json({ ok: true, message: 'Conectando...' });
        } catch (err) {
            console.error('Error al conectar manualmente:', err);
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    app.post('/api/tiktok/disconnect', (req, res) => {
        try {
            manualDisconnect = true;
            isConnecting = false;
            if (retryTimeoutId) {
                clearTimeout(retryTimeoutId);
                retryTimeoutId = null;
            }
            isRetrying = false;
            consecutiveTikTokBlockErrors = 0;
            consecutiveOfflineErrors = 0;
            cleanupTikTokConnection();
            stopLiveHeartbeat();
            updateLiveStatus(false);
            res.json({ ok: true, message: 'Desconectado manualmente.' });
        } catch (err) {
            console.error('Error al desconectar manualmente:', err);
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    app.post('/api/server/shutdown', requireLoopbackAdmin, (req, res) => {
        try {
            res.json({ ok: true, message: 'Servidor apagándose...' });
            console.log('🔌 Apagando el servidor por solicitud del usuario...');
            cleanupTikTokConnection();
            stopLiveHeartbeat();
            updateLiveStatus(false);
            setTimeout(() => {
                process.exit(42);
            }, 1000);
        } catch (err) {
            console.error('Error al apagar el servidor:', err);
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    app.post('/api/server/restart', requireLoopbackAdmin, (req, res) => {
        try {
            res.json({ ok: true, message: 'Servidor reiniciándose...' });
            console.log('🔄 Reiniciando el bot por solicitud del usuario...');
            cleanupTikTokConnection();
            stopLiveHeartbeat();
            setTimeout(() => {
                process.exit(0);
            }, 1000);
        } catch (err) {
            console.error('Error al reiniciar el servidor:', err);
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Endpoint para ejecutar ACTUALIZAR (actualización desde GitHub en Windows y macOS)
    app.post('/api/server/update', requireLoopbackAdmin, (req, res) => {
        try {
            const { spawn } = require('child_process');
            const fs = require('fs');

            if (process.platform === 'win32') {
                const batPath = path.join(__dirname, 'ACTUALIZAR.bat');
                if (!fs.existsSync(batPath)) {
                    return res.status(404).json({ ok: false, error: 'ACTUALIZAR.bat no encontrado en la carpeta del bot.' });
                }

                // Lanzar ACTUALIZAR.bat en modo silencioso para que no abra ventana
                const child = spawn('cmd.exe', ['/c', `"${batPath}" /silent`], {
                    detached: true,
                    stdio: 'ignore',
                    windowsHide: true,
                    shell: false
                });
                child.unref();

                console.log('📦 Ejecutando ACTUALIZAR.bat /silent — el bot se reiniciará cuando termine...');
                return res.json({ ok: true, message: 'Actualización iniciada. El bot descargará la última versión y se reiniciará automáticamente.' });
            } else {
                const cmdPath = path.join(__dirname, '..', 'ACTUALIZAR.command');
                if (!fs.existsSync(cmdPath)) {
                    return res.status(404).json({ ok: false, error: 'ACTUALIZAR.command no encontrado en la carpeta principal.' });
                }

                const child = spawn('/bin/bash', [cmdPath, '--silent'], {
                    cwd: path.join(__dirname, '..'),
                    detached: true,
                    stdio: 'ignore'
                });
                child.unref();

                console.log('📦 Ejecutando ACTUALIZAR.command --silent — el bot se reiniciará cuando termine...');
                return res.json({ ok: true, message: 'Actualización iniciada en macOS. El bot descargará la última versión y se reiniciará automáticamente.' });
            }
        } catch (err) {
            console.error('Error al ejecutar actualización:', err);
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    app.get('/api/events', (req, res) => {
        const limit = Math.max(1, Math.min(100, Number(req.query.limit || 30) || 30));
        const out = recentSrEvents.slice(-limit).reverse();
        res.json({ ok: true, events: out });
    });

    // ── SESIÓN ACTIVA DEL DASHBOARD EN MEMORIA LOCAL (0 cuota Firebase) ──
    let activeDashboardSessionState = null;

    app.get('/api/dashboard/session', (req, res) => {
        if (!activeDashboardSessionState) {
            return res.json({ ok: true, session: null });
        }
        // Expirar automáticamente tras 65s sin latido
        if (Date.now() - (activeDashboardSessionState.timestamp || 0) > 65000) {
            activeDashboardSessionState = null;
            return res.json({ ok: true, session: null });
        }
        res.json({ ok: true, session: activeDashboardSessionState });
    });

    app.post('/api/dashboard/session', (req, res) => {
        const b = req.body || {};
        if (!b.clientId) {
            return res.status(400).json({ ok: false, error: 'clientId requerido' });
        }
        activeDashboardSessionState = {
            clientId: String(b.clientId),
            hostname: String(b.hostname || ''),
            isIP: Boolean(b.isIP),
            timestamp: Date.now(),
            isTabVisible: Boolean(b.isTabVisible)
        };
        res.json({ ok: true, session: activeDashboardSessionState });
    });

    app.delete('/api/dashboard/session', (req, res) => {
        const clientId = (req.body && req.body.clientId) || req.query.clientId || '';
        if (!clientId || (activeDashboardSessionState && activeDashboardSessionState.clientId === String(clientId))) {
            activeDashboardSessionState = null;
        }
        res.json({ ok: true });
    });

    // ── BADGES API ENDPOINT ──
    app.get('/api/badges', async (req, res) => {
        try {
            await ensureBadgeSetsFresh();
            res.json({
                ok: true,
                badges: {
                    vip: Array.from(badgeSets.vip),
                    z0Vip: Array.from(badgeSets.z0Vip),
                    donador: Array.from(badgeSets.donador),
                    z0Fan: Array.from(badgeSets.z0Fan),
                    z0Platinum: Array.from(badgeSets.z0Platinum),
                    superfan: Array.from(badgeSets.superfan),
                    selected: Object.fromEntries(badgeSets.selected),
                    aliases: Object.fromEntries(badgeSets.aliases)
                }
            });
        } catch (e) {
            res.status(500).json({ ok: false, error: e.message });
        }
    });

    // ── LIVE CHAT ENDPOINTS ──
    app.get('/api/chat/history', (req, res) => {
        const limit = Math.max(1, Math.min(250, Number(req.query.limit || 100) || 100));
        const out = recentChatMessages.slice(-limit);
        res.json({ ok: true, messages: out });
    });

    app.get('/api/chat/stream', (req, res) => {
        const sseHeaders = {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive'
        };
        const allowedOrigin = resolveAllowedCorsOrigin(req);
        if (allowedOrigin) {
            sseHeaders['Access-Control-Allow-Origin'] = allowedOrigin;
            sseHeaders['Vary'] = 'Origin';
        }
        res.writeHead(200, sseHeaders);

        // Handshake inicial
        res.write(`data: ${JSON.stringify({ type: 'connected', timestamp: Date.now(), totalHistory: recentChatMessages.length })}\n\n`);

        const client = { id: Date.now() + Math.random(), res };
        chatSseClients.add(client);

        // Keep-alive heartbeat cada 15 segundos
        const keepAlive = setInterval(() => {
            try {
                res.write(': keep-alive\n\n');
            } catch (_) {}
        }, 15000);

        req.on('close', () => {
            clearInterval(keepAlive);
            chatSseClients.delete(client);
        });
    });

    app.post('/api/chat/test', (req, res) => {
        const body = req.body || {};
        const testUser = body.uniqueId || 'tester_' + Math.floor(Math.random() * 900 + 100);
        const testNick = body.nickname || (body.uniqueId ? body.uniqueId : 'Zero Fan ' + Math.floor(Math.random() * 100));
        const testMsg = body.comment || body.message || '¡Hola! Probando el chat en vivo 🎵✨';
        const role = body.role || 'user'; // 'streamer', 'vip', 'mod', 'sub', 'superfan', 'donador', 'user'

        const resolvedTestBadge = body.badge || body.badgeType || (['vip', 'superfan', 'donador', 'z0-vip', 'z0-platino', 'z0-fan'].includes(role) ? role : getBadgeForUser(testUser, testUser, testNick));
        const chatItem = {
            id: `test_${Date.now()}_${Math.random().toString(36).substring(7)}`,
            uniqueId: testUser,
            nickname: testNick,
            comment: testMsg,
            profilePictureUrl: body.profilePictureUrl || `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(testUser)}`,
            timestamp: Date.now(),
            badge: resolvedTestBadge || '',
            badgeType: resolvedTestBadge || '',
            isSubscriber: role === 'sub' || body.isSubscriber === true,
            isModerator: role === 'mod' || body.isModerator === true,
            isSuperFan: role === 'superfan' || body.isSuperFan === true || resolvedTestBadge === 'superfan',
            isStreamer: role === 'streamer' || body.isStreamer === true,
            isVip: role === 'vip' || body.isVip === true || ['vip', 'z0-vip', 'z0-platino', 'superfan'].includes(resolvedTestBadge),
            isDonador: role === 'donador' || body.isDonador === true || (resolvedTestBadge && resolvedTestBadge.startsWith('donador')),
            isFollower: true,
            memberLevel: Number(body.memberLevel) || (role === 'sub' ? 5 : 0),
            gifterLevel: Number(body.gifterLevel) || (role === 'donador' ? 15 : 0)
        };

        broadcastChatMessage(chatItem);
        res.json({ ok: true, message: chatItem });
    });

    app.post('/api/chat/clear', (req, res) => {
        recentChatMessages.length = 0;
        saveChatHistoryToDisk();
        const dataStr = `data: ${JSON.stringify({ type: 'clear', timestamp: Date.now() })}\n\n`;
        for (const client of Array.from(chatSseClients)) {
            try { client.res.write(dataStr); } catch (_) {}
        }
        res.json({ ok: true, message: 'Chat limpiado correctamente.' });
    });

    app.get('/api/mockcider/status', (req, res) => {
        res.json({
            ok: true,
            active: !!mockCiderIo,
            port: mockCiderPort || null,
            queueLength: mockCiderQueue.length,
            nowPlaying: mockCiderNowPlaying
        });
    });

    app.post('/api/mockcider/start', (req, res) => {
        const body = req.body || {};
        const port = Number(body.port || 0) || getPortFromUrl(getCiderUrl(), 10767);
        const r = startMockCiderServer(port);
        if (!r.ok) { res.status(400).json(r); return; }
        res.json(r);
    });

    app.post('/api/mockcider/stop', (req, res) => {
        res.json(stopMockCiderServer());
    });

    app.post('/api/mockcider/emit', (req, res) => {
        const body = req.body || {};
        const r = emitMockPlayback(body);
        if (!r.ok) { res.status(400).json(r); return; }
        res.json(r);
    });

    app.post('/api/mockcider/play-next', (req, res) => {
        if (!mockCiderIo) { res.status(400).json({ ok: false, error: 'Mock Cider no está activo.' }); return; }
        const next = mockCiderQueue.shift();
        if (!next) { res.json({ ok: false, error: 'Cola vacía.' }); return; }
        const r = emitMockPlayback({
            songName: next.name,
            artistName: next.artistName,
            requester: next.requester,
            appleMusicId: next.appleMusicId
        });
        res.json({ ok: true, played: next, emit: r });
    });

    app.post('/api/mockcider/clear', (req, res) => {
        mockCiderQueue = [];
        mockCiderNowPlaying = null;
        try { if (mockCiderIo) mockCiderIo.emit('mock:queue', { queue: [] }); } catch (_) {}
        res.json({ ok: true });
    });

    app.get('/api/cider/now-playing', (req, res) => {
        const dur = Number(liveCiderNowPlaying.durationMs) || 0;
        let pos = Number(liveCiderNowPlaying.positionMs) || 0;
        if (liveCiderNowPlaying.isPlaying && liveCiderNowPlaying.updatedAt > 0 && dur > 0) {
            pos = Math.min(dur, pos + Math.max(0, Date.now() - liveCiderNowPlaying.updatedAt));
        }
        res.json({
            ok: true,
            ciderConnected: !!(ciderSocket && ciderSocket.connected),
            ciderUrl: getCiderUrl(),
            nowPlaying: {
                ...liveCiderNowPlaying,
                positionMs: pos
            }
        });
    });

    app.post('/api/cider/test', async (req, res) => {
        const body = req.body || {};
        const sample = {
            name: body.name || body.song || 'DtMF',
            artistName: body.artistName || body.artist || 'Bad Bunny',
            albumName: body.albumName || body.album || 'DeBÍ TiRAR MáS FOToS',
            artworkUrl: body.artworkUrl || '',
            requester: body.requester || 'zer0ferreira',
            badge: body.badge || 'superfan',
            durationMs: Number(body.durationMs) || 237000,
            positionMs: Number(body.positionMs) || 52000,
            isPlaying: true
        };
        updateLiveCiderStateFromEvent(sample, 'playbackStatus.nowPlayingItemDidChange');
        // El estado en vivo de Cider se sirve localmente en /api/cider/now-playing (0 cuota Firebase)
        res.json({ ok: true, nowPlaying: liveCiderNowPlaying });
    });

    // API para obtener configuración (credenciales sensibles siempre enmascaradas)
    app.get('/api/config', (req, res) => {
        res.json(getMaskedPublicConfig());
    });

    // API para guardar configuración
    app.post('/api/config', (req, res) => {
        try {
            const newConfig = req.body || {};
            const oldUser = config.tiktokUsername;
            const oldSession = config.sessionId;
            const oldIdc = config.ttTargetIdc;
            const oldEuler = config.eulerApiKey;
            const next = { ...config, ...newConfig };
            if (!next.tiktokUsername) next.tiktokUsername = oldUser;
            if (next.sessionId !== undefined) {
                const cleanedSess = String(next.sessionId || '').trim();
                next.sessionId = cleanedSess.includes('*') ? (oldSession || '') : cleanedSess;
            }
            if (next.ttTargetIdc !== undefined) {
                const cleanedIdc = String(next.ttTargetIdc || '').trim();
                next.ttTargetIdc = cleanedIdc.includes('*') ? (oldIdc || '') : cleanedIdc;
            }
            if (next.eulerApiKey !== undefined) {
                const cleanedEuler = String(next.eulerApiKey || '').trim();
                next.eulerApiKey = cleanedEuler.includes('*') ? (oldEuler || '') : cleanedEuler;
            }
            config = next;

            fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
            console.log(`💾 Configuración actualizada: Modo Estricto (VIP) = ${config.requireVipForSr ? 'ACTIVADO 🔒' : 'DESACTIVADO 🔓'}`);

            if (oldUser !== config.tiktokUsername || oldSession !== config.sessionId || oldIdc !== config.ttTargetIdc || oldEuler !== config.eulerApiKey) {
                if (oldEuler !== config.eulerApiKey) bypassInvalidEulerKey = false;
                console.log("🔄 Cambio de credenciales detectado. Reiniciando conexión...");
                TIKTOK_USERNAME = config.tiktokUsername;
                if (retryTimeoutId) {
                    clearTimeout(retryTimeoutId);
                    retryTimeoutId = null;
                }
                isRetrying = false;
                isConnecting = false;
                cleanupTikTokConnection();
                tiktokConnectionOptions = buildTikTokConnectionOptions();
                tiktokLiveConnection = new WebcastPushConnection(TIKTOK_USERNAME, tiktokConnectionOptions);
                setupListeners();
                if (!manualDisconnect) {
                    setTimeout(connectToLive, 1000);
                }
            }
            res.json({ success: true, config: getMaskedPublicConfig() });
        } catch (e) {
            console.error("Error guardando config:", e);
            res.status(500).json({ error: e.message });
        }
    });

    // --- API TEMPORADAS ANUALES Y ESCUDO DE ACTIVIDAD ---
    app.get('/api/economy/season-config', async (req, res) => {
        try {
            const cfg = await loadSeasonEconomyConfig();
            res.json({ ok: true, config: cfg });
        } catch (e) {
            res.status(500).json({ ok: false, error: e.message });
        }
    });

    app.post('/api/economy/season-config', async (req, res) => {
        try {
            const saved = await saveSeasonEconomyConfig(req.body || {});
            res.json({ ok: true, config: saved });
        } catch (e) {
            res.status(500).json({ ok: false, error: e.message });
        }
    });

    app.post('/api/economy/decay-preview', async (req, res) => {
        try {
            const shouldApply = Boolean(req.body && req.body.apply === true);
            const result = await runInactivityDecaySweep({ apply: shouldApply });
            res.json(result);
        } catch (e) {
            res.status(500).json({ ok: false, error: e.message });
        }
    });

    app.post('/api/economy/season-close-preview', async (req, res) => {
        try {
            const plan = await computeSeasonRolloverPlan(req.body && req.body.config ? req.body.config : null);
            res.json({
                ...plan,
                users: plan.users.slice(0, 50)
            });
        } catch (e) {
            res.status(500).json({ ok: false, error: e.message });
        }
    });

    app.post('/api/economy/season-close', async (req, res) => {
        try {
            if (!req.body || req.body.confirmSeasonId !== seasonEconomyConfig.currentSeasonId) {
                return res.status(400).json({ ok: false, error: `Confirmación inválida. Envía confirmSeasonId="${seasonEconomyConfig.currentSeasonId}".` });
            }
            const result = await executeSeasonRollover();
            res.json(result);
        } catch (e) {
            res.status(500).json({ ok: false, error: e.message });
        }
    });

    const PROFILE_META_FILENAME = 'profile_meta.json';
    const PROFILE_GRADIENT_PRESETS = [
        { id: 'tiktok-pink', gradient: 'linear-gradient(135deg, #ff0050 0%, #7c3aed 100%)', accent: '#ff0050' },
        { id: 'gaming-neon', gradient: 'linear-gradient(135deg, #8b5cf6 0%, #ec4899 55%, #f97316 100%)', accent: '#a855f7' },
        { id: 'ocean-cyan', gradient: 'linear-gradient(135deg, #06b6d4 0%, #3b82f6 100%)', accent: '#06b6d4' },
        { id: 'emerald-pulse', gradient: 'linear-gradient(135deg, #10b981 0%, #06b6d4 100%)', accent: '#10b981' },
        { id: 'sunset-gold', gradient: 'linear-gradient(135deg, #f59e0b 0%, #ef4444 100%)', accent: '#f59e0b' },
        { id: 'royal-indigo', gradient: 'linear-gradient(135deg, #6366f1 0%, #a855f7 100%)', accent: '#6366f1' },
        { id: 'crimson-rose', gradient: 'linear-gradient(135deg, #f43f5e 0%, #be123c 100%)', accent: '#f43f5e' },
        { id: 'aurora-mint', gradient: 'linear-gradient(135deg, #22d3ee 0%, #a855f7 100%)', accent: '#22d3ee' }
    ];

    const getDefaultProfileVisuals = (name, projectId = '') => {
        const lower = String(name || '').toLowerCase();
        const isGaming = projectId === 'zer0-gaming' || /(?:game|jueg|gaming)/i.test(lower);
        if (isGaming) {
            return {
                displayName: lower === 'gamez' ? 'Game Z' : (name || 'Gaming'),
                avatarEmoji: '🎮',
                avatarImage: '',
                themeId: 'gaming-neon',
                gradient: PROFILE_GRADIENT_PRESETS[1].gradient,
                accentColor: PROFILE_GRADIENT_PRESETS[1].accent,
                subtitle: 'Gaming'
            };
        }
        if (lower === 'zeroferreira') {
            return {
                displayName: 'Zero FM',
                avatarEmoji: '🎧',
                avatarImage: '',
                themeId: 'tiktok-pink',
                gradient: PROFILE_GRADIENT_PRESETS[0].gradient,
                accentColor: PROFILE_GRADIENT_PRESETS[0].accent,
                subtitle: 'Música'
            };
        }
        if (lower === 'zer0ferreira') {
            return {
                displayName: 'zer0ferreira',
                avatarEmoji: '🎵',
                avatarImage: '',
                themeId: 'ocean-cyan',
                gradient: PROFILE_GRADIENT_PRESETS[2].gradient,
                accentColor: PROFILE_GRADIENT_PRESETS[2].accent,
                subtitle: 'Música'
            };
        }
        let hash = 0;
        for (let i = 0; i < lower.length; i++) hash = ((hash << 5) - hash) + lower.charCodeAt(i);
        const preset = PROFILE_GRADIENT_PRESETS[Math.abs(hash) % PROFILE_GRADIENT_PRESETS.length];
        return {
            displayName: name || 'Perfil',
            avatarEmoji: '🎙️',
            avatarImage: '',
            themeId: preset.id,
            gradient: preset.gradient,
            accentColor: preset.accent,
            subtitle: 'Live'
        };
    };

    const sanitizeProfileAvatarImage = (raw) => {
        const val = String(raw || '').trim();
        if (!val) return '';
        if (val.length > 350000) {
            throw new Error('La imagen del avatar es demasiado grande (máx. ~250KB).');
        }
        if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(val)) {
            return val;
        }
        if (/^https?:\/\/\S+$/i.test(val)) {
            return val;
        }
        throw new Error('Imagen de avatar inválida (usa una foto PNG/JPG/WebP o enlace https://).');
    };

    const readProfileMeta = (name, projectId = '') => {
        const defaults = getDefaultProfileVisuals(name, projectId);
        try {
            const metaPath = path.join(PROFILES_DIR, name, PROFILE_META_FILENAME);
            if (fs.existsSync(metaPath)) {
                const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
                if (parsed && typeof parsed === 'object') {
                    const preset = PROFILE_GRADIENT_PRESETS.find(p => p.id === parsed.themeId);
                    return {
                        displayName: String(parsed.displayName || '').trim() || defaults.displayName,
                        avatarEmoji: String(parsed.avatarEmoji || '').trim() || defaults.avatarEmoji,
                        avatarImage: String(parsed.avatarImage || '').trim(),
                        themeId: (preset && preset.id) || defaults.themeId,
                        gradient: (preset && preset.gradient) || String(parsed.gradient || '').trim() || defaults.gradient,
                        accentColor: (preset && preset.accent) || String(parsed.accentColor || '').trim() || defaults.accentColor,
                        subtitle: String(parsed.subtitle !== undefined ? parsed.subtitle : defaults.subtitle).trim()
                    };
                }
            }
        } catch (_) {}
        return defaults;
    };

    const writeProfileMeta = (name, patch = {}, projectId = '') => {
        const current = readProfileMeta(name, projectId);
        const next = { ...current };
        if (patch.displayName !== undefined) {
            next.displayName = String(patch.displayName || '').trim().slice(0, 32) || name;
        }
        if (patch.avatarEmoji !== undefined) {
            next.avatarEmoji = String(patch.avatarEmoji || '').trim().slice(0, 12) || current.avatarEmoji;
        }
        if (patch.avatarImage !== undefined) {
            next.avatarImage = sanitizeProfileAvatarImage(patch.avatarImage);
        }
        if (patch.themeId !== undefined) {
            const preset = PROFILE_GRADIENT_PRESETS.find(p => p.id === String(patch.themeId));
            if (preset) {
                next.themeId = preset.id;
                next.gradient = preset.gradient;
                next.accentColor = preset.accent;
            }
        }
        if (patch.subtitle !== undefined) {
            next.subtitle = String(patch.subtitle || '').trim().slice(0, 24);
        }
        const metaPath = path.join(PROFILES_DIR, name, PROFILE_META_FILENAME);
        fs.writeFileSync(metaPath, JSON.stringify(next, null, 2), 'utf8');
        return next;
    };

    // API para obtener lista de perfiles y perfil activo (con detalles de TikTok, proyecto Firebase y estética visual)
    app.get('/api/profiles', (req, res) => {
        try {
            const files = fs.readdirSync(PROFILES_DIR, { withFileTypes: true });
            const profileNames = files
                .filter(dirent => dirent.isDirectory())
                .map(dirent => dirent.name);
            const names = profileNames.length > 0 ? profileNames : ['zer0ferreira'];
            const profileDetails = names.map((name) => {
                let tiktokUser = name;
                try {
                    const cfgPath = path.join(PROFILES_DIR, name, 'config.json');
                    if (fs.existsSync(cfgPath)) {
                        const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
                        if (parsed && parsed.tiktokUsername) tiktokUser = parsed.tiktokUsername;
                    }
                } catch (_) {}
                const fb = readProfileFirebaseConfig(name);
                const meta = readProfileMeta(name, fb.projectId || '');
                return {
                    name,
                    tiktokUsername: tiktokUser,
                    projectId: fb.projectId || '',
                    hasDatabaseURL: Boolean(fb.databaseURL),
                    ...meta
                };
            });
            const activeFb = readProfileFirebaseConfig(activeProfile);
            res.json({
                profiles: names,
                activeProfile: activeProfile,
                activeProjectId: activeFb.projectId || '',
                configHash: computeProfileConfigHash(activeProfile, activeFb),
                profileDetails
            });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // API para personalizar apariencia visual (nombre visible, avatar, color, etiqueta) y @usuario de un perfil sin reiniciar
    app.post('/api/profile/meta', requireLoopbackAdmin, (req, res) => {
        try {
            const body = req.body || {};
            const cleanName = String(body.profile || activeProfile || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').trim();
            if (!cleanName) return res.status(400).json({ error: 'Perfil inválido.' });
            const targetDir = path.join(PROFILES_DIR, cleanName);
            if (!fs.existsSync(targetDir)) {
                return res.status(404).json({ error: `El perfil ${cleanName} no existe.` });
            }
            const fb = readProfileFirebaseConfig(cleanName);
            const savedMeta = writeProfileMeta(cleanName, {
                displayName: body.displayName,
                avatarEmoji: body.avatarEmoji,
                avatarImage: body.avatarImage,
                themeId: body.themeId,
                subtitle: body.subtitle
            }, fb.projectId || '');

            let updatedTiktokUser = '';
            if (body.tiktokUsername !== undefined) {
                const cleanTk = String(body.tiktokUsername || '').trim().replace(/^@/, '');
                if (cleanTk) {
                    const cfgPath = path.join(targetDir, 'config.json');
                    if (fs.existsSync(cfgPath)) {
                        const parsedCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
                        parsedCfg.tiktokUsername = cleanTk;
                        fs.writeFileSync(cfgPath, JSON.stringify(parsedCfg, null, 2), 'utf8');
                        updatedTiktokUser = cleanTk;
                        if (cleanName === activeProfile && config.tiktokUsername !== cleanTk) {
                            config.tiktokUsername = cleanTk;
                            TIKTOK_USERNAME = cleanTk;
                        }
                    }
                }
            }

            console.log(`🎨 Perfil [${cleanName}] actualizado visualmente (${savedMeta.displayName})`);
            res.json({
                success: true,
                profile: cleanName,
                meta: savedMeta,
                tiktokUsername: updatedTiktokUser || undefined
            });
        } catch (e) {
            res.status(400).json({ error: e.message });
        }
    });

    // API para consultar la configuración Firebase del perfil activo
    app.get('/api/profile/firebase-config', (req, res) => {
        try {
            const fb = readProfileFirebaseConfig(activeProfile);
            res.json({
                activeProfile,
                firebaseConfig: fb,
                configHash: computeProfileConfigHash(activeProfile, fb)
            });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // API para actualizar la configuración Firebase del perfil activo y reiniciar el bot limpiamente
    app.post('/api/profile/firebase-config', requireLoopbackAdmin, (req, res) => {
        try {
            const rawInput = (req.body && (req.body.firebaseConfig !== undefined ? req.body.firebaseConfig : req.body.rawConfig));
            const cleanFb = parseFirebaseConfigInput(rawInput);
            const targetFbFile = path.join(PROFILES_DIR, activeProfile, 'firebase-config.js');
            fs.writeFileSync(targetFbFile, serializeProfileFirebaseFile(activeProfile, cleanFb), 'utf8');
            const newHash = computeProfileConfigHash(activeProfile, cleanFb);
            console.log(`🔥 Firebase actualizado para el perfil [${activeProfile}] -> proyecto [${cleanFb.projectId}]. Reiniciando...`);
            res.json({
                success: true,
                activeProfile,
                projectId: cleanFb.projectId,
                configHash: newHash
            });
            setTimeout(() => {
                console.log("👋 Reiniciando proceso para aplicar nueva configuración de Firebase...");
                process.exit(0);
            }, 800);
        } catch (e) {
            res.status(400).json({ error: e.message });
        }
    });

    // API para cambiar de perfil
    app.post('/api/switch-profile', (req, res) => {
        try {
            const { profile } = req.body;
            if (!profile) return res.status(400).json({ error: "Debe especificar un perfil." });
            const cleanProfileName = profile.toLowerCase().replace(/[^a-z0-9_-]/g, '').trim();
            const targetDir = path.join(PROFILES_DIR, cleanProfileName);
            if (!fs.existsSync(targetDir)) {
                return res.status(404).json({ error: `El perfil ${cleanProfileName} no existe.` });
            }

            // Guardar perfil activo
            fs.writeFileSync(ACTIVE_PROFILE_FILE, JSON.stringify({ activeProfile: cleanProfileName }, null, 2));
            console.log(`🔄 Cambiando perfil activo a: ${cleanProfileName}...`);

            // Responder éxito y reiniciar bot en 1 segundo para aplicar cambios limpios
            res.json({ success: true, activeProfile: cleanProfileName });
            setTimeout(() => {
                console.log("👋 Apagando proceso para reinicio limpio con el nuevo perfil...");
                process.exit(0);
            }, 1000);
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // API para crear un perfil nuevo
    app.post('/api/create-profile', (req, res) => {
        try {
            const {
                profile,
                tiktokUsername,
                firebaseConfig: customFbInput,
                displayName,
                avatarEmoji,
                avatarImage,
                themeId,
                subtitle
            } = req.body || {};
            if (!profile) return res.status(400).json({ error: "Debe especificar un perfil nuevo." });
            const cleanProfileName = profile.toLowerCase().replace(/[^a-z0-9_-]/g, '').trim();
            if (!cleanProfileName) return res.status(400).json({ error: "Nombre de perfil inválido." });

            const targetDir = path.join(PROFILES_DIR, cleanProfileName);
            if (fs.existsSync(targetDir)) {
                return res.status(400).json({ error: "El perfil ya existe." });
            }

            const cleanTiktokUser = String(tiktokUsername || cleanProfileName).trim().replace(/^@/, '') || cleanProfileName;
            let fbToSave = { ...DEFAULT_FALLBACK_FB_CONFIG };
            if (customFbInput) {
                fbToSave = parseFirebaseConfigInput(customFbInput);
            }

            // Crear directorio del perfil
            fs.mkdirSync(targetDir, { recursive: true });

            // Copiar configuración por defecto
            const default_config = {
                allowSubscribers: true,
                allowModerators: true,
                allowSuperFans: true,
                minCoinsForVip: 30,
                vipDurationSession: true,
                tiktokUsername: cleanTiktokUser,
                sessionId: "",
                ttTargetIdc: "",
                dashboardPort: 3000,
                ciderUrl: "http://localhost:10767",
                mockCider: false,
                requireVipForSr: false,
                allowPointsCommand: true,
                likesPerPoint: 300,
                commandAliases: ["zr", "!zr", "!sr", "!pedir", "!cancion"],
                ignoreExampleQuery: "artista cancion",
                eulerApiKey: config.eulerApiKey || ""
            };

            fs.writeFileSync(path.join(targetDir, 'config.json'), JSON.stringify(default_config, null, 2));
            fs.writeFileSync(
                path.join(targetDir, 'firebase-config.js'),
                serializeProfileFirebaseFile(cleanProfileName, fbToSave)
            );
            const savedMeta = writeProfileMeta(cleanProfileName, {
                displayName: displayName || cleanProfileName,
                avatarEmoji,
                avatarImage,
                themeId,
                subtitle
            }, fbToSave.projectId || '');

            res.json({ success: true, profile: cleanProfileName, projectId: fbToSave.projectId, meta: savedMeta });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // API para renombrar un perfil
    app.post('/api/rename-profile', (req, res) => {
        try {
            const { oldName, newName } = req.body;
            if (!oldName || !newName) {
                return res.status(400).json({ error: "Faltan parámetros oldName o newName." });
            }
            const cleanOld = oldName.toLowerCase().replace(/[^a-z0-9_-]/g, '').trim();
            const cleanNew = newName.toLowerCase().replace(/[^a-z0-9_-]/g, '').trim();
            if (!cleanOld || !cleanNew) {
                return res.status(400).json({ error: "Nombres de perfil inválidos." });
            }

            const oldDir = path.join(PROFILES_DIR, cleanOld);
            const newDir = path.join(PROFILES_DIR, cleanNew);

            if (!fs.existsSync(oldDir)) {
                return res.status(404).json({ error: `El perfil ${cleanOld} no existe.` });
            }
            if (fs.existsSync(newDir)) {
                return res.status(400).json({ error: `El perfil destino ${cleanNew} ya existe.` });
            }

            // Renombrar carpeta
            fs.renameSync(oldDir, newDir);

            // Si el perfil renombrado era el activo, actualizar active_profile.json
            if (activeProfile === cleanOld) {
                fs.writeFileSync(ACTIVE_PROFILE_FILE, JSON.stringify({ activeProfile: cleanNew }, null, 2));
            }

            res.json({ success: true, activeProfile: cleanNew });
            // Reiniciar bot en 1 segundo
            setTimeout(() => {
                console.log("👋 Reiniciando tras renombrar perfil...");
                process.exit(0);
            }, 1000);
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // API para eliminar un perfil inactivo (ej. duplicados antiguos)
    app.post('/api/delete-profile', requireLoopbackAdmin, (req, res) => {
        try {
            const rawName = (req.body && req.body.profile) ? String(req.body.profile) : '';
            const cleanName = rawName.toLowerCase().replace(/[^a-z0-9_-]/g, '').trim();
            if (!cleanName) {
                return res.status(400).json({ error: "Debe especificar un perfil válido." });
            }
            if (cleanName === activeProfile) {
                return res.status(400).json({ error: "No puedes eliminar el perfil que está activo en este momento. Cambia primero a otro perfil." });
            }
            const dirs = fs.readdirSync(PROFILES_DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
            if (dirs.length <= 1) {
                return res.status(400).json({ error: "No puedes eliminar el único perfil existente." });
            }
            const targetDir = path.join(PROFILES_DIR, cleanName);
            if (!fs.existsSync(targetDir)) {
                return res.status(404).json({ error: `El perfil ${cleanName} no existe.` });
            }
            fs.rmSync(targetDir, { recursive: true, force: true });
            console.log(`🗑️ Perfil eliminado: ${cleanName}`);
            res.json({ success: true, deletedProfile: cleanName });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    app.post('/api/test/sr', async (req, res) => {
        try {
            const body = req.body || {};
            const user = String(body.user || '').trim() || 'Prueba';
            const sendToCider = body.sendToCider !== false;
            const sendToQueue = body.sendToQueue === true;
            const appleMusicId = body.appleMusicId ? String(body.appleMusicId).trim() : '';
            const songName = body.songName ? String(body.songName).trim() : '';
            const artistName = body.artistName ? String(body.artistName).trim() : '';
            const artworkUrl = body.artworkUrl ? String(body.artworkUrl).trim() : '';
            const link = body.link ? String(body.link).trim() : '';

            const rawMessage = body.message ? String(body.message).trim() : '';
            let query = body.query ? String(body.query).trim() : '';
            if (rawMessage) {
                const aliases = getSrAliases();
                
                const parsed = parseSrCommand(rawMessage, aliases);
                query = parsed ? parsed.query : rawMessage;
            }
            // Si no hay query de texto pero hay un link, usar el link como query
            if (!query && link) {
                query = link;
            }
            query = query.replace(/\s+-\s+/g, ' ').trim();
            if (!query && !appleMusicId && !(songName && artistName)) {
                res.status(400).json({ ok: false, error: 'Falta query (búsqueda), link o artista+canción' });
                return;
            }

            const result = await handleSongRequest(user, query, {
                sendToCider,
                sendToQueue,
                isTest: true,
                source: 'offlineTest',
                appleMusicId,
                songName,
                artistName,
                artworkUrl,
                link
            });

            res.json({ ok: true, result });
        } catch (e) {
            console.error('Error en /api/test/sr:', e);
            res.status(500).json({ ok: false, error: e.message || String(e) });
        }
    });

    app.post('/api/test/clear', async (req, res) => {
        try {
            const today = getLocalDateKey();
            const snap = await getDocsFn(query(
                collection(db, 'solicitudes'),
                where('day', '==', today)
            ));
            
            let deletedCount = 0;
            for (const doc of snap.docs) {
                const data = doc.data();
                const user = String(data.usuario || '').toLowerCase();
                if (data.isSimulation || data.isTest || data.isSimulation === true || user.includes('prueba')) {
                    await deleteDoc(docFn(db, 'solicitudes', doc.id));
                    deletedCount++;
                }
            }
            console.log(`🧹 Eliminadas ${deletedCount} solicitudes de prueba de la base de datos.`);
            res.json({ ok: true, deletedCount });
        } catch (e) {
            console.error('Error en /api/test/clear:', e);
            res.status(500).json({ ok: false, error: e.message || String(e) });
        }
    });

    // Endpoint para obtener configuración de overlays desde Firestore (con fallback automático a RAM/RTDB si Firestore está en 429)
    app.get('/api/overlays/config', async (req, res) => {
        try {
            const docSnap = await getDocFn(docFn(db, 'systemConfig', 'overlayAlertsConfig'));
            if (docSnap.exists()) {
                res.json({ ...overlayAlertsConfig, ...(docSnap.data() || {}) });
            } else {
                res.json({ ...overlayAlertsConfig });
            }
        } catch (e) {
            console.warn("⚠️ Error obteniendo overlay config desde Firestore (usando caché en RAM):", e.message);
            res.json({ ...overlayAlertsConfig });
        }
    });

    // Endpoint para guardar configuración de overlays (siempre espeja a RTDB al instante para TikTok Studio, aunque Firestore esté en 429)
    app.post('/api/overlays/config', async (req, res) => {
        try {
            const newConfig = req.body || {};
            overlayAlertsConfig = { ...overlayAlertsConfig, ...newConfig };
            // Espejar de inmediato el snapshot completo a RTDB para que TikTok Live Studio actualice en <100ms
            mirrorOverlayDocToRtdb('systemConfig/overlayAlertsConfig', overlayAlertsConfig, false);

            let firestoreSaved = true;
            try {
                await setDoc(docFn(db, 'systemConfig', 'overlayAlertsConfig'), newConfig, { merge: true });
            } catch (fsErr) {
                firestoreSaved = false;
                console.warn("⚠️ [Overlays] Firestore rechazó escritura (429/red), guardado aplicado en RAM + RTDB:", fsErr.message);
            }

            // Si el toggle de la ruleta cambió, sincronizar también en system/status
            // para que el overlay de la ruleta lo detecte en tiempo real.
            if (typeof newConfig.rouletteOverlayEnabled === 'boolean') {
                _rouletteActiveCache = { value: newConfig.rouletteOverlayEnabled === true, ts: Date.now() };
                _rouletteLiveRealtimeActive = newConfig.rouletteOverlayEnabled === true;
                try {
                    await setDoc(docFn(db, 'system', 'status'), {
                        rouletteOverlayEnabled: newConfig.rouletteOverlayEnabled,
                        lastUpdate: serverTimestamp()
                    }, { merge: true });

                    const overlayToggleToken = `overlay_${newConfig.rouletteOverlayEnabled ? 'on' : 'off'}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
                    await setDoc(docFn(db, 'sessionData', 'rouletteLive'), {
                        type: 'overlay_toggle',
                        overlayEnabled: newConfig.rouletteOverlayEnabled,
                        overlayToggleToken,
                        updatedBy: 'dashboard-server',
                        updatedAt: serverTimestamp()
                    }, { merge: true });
                } catch (_) {}
            }

            res.json({ success: true, firestoreSaved, rtdbSynced: Boolean(rtdb) });
        } catch (e) {
            console.error("Error guardando overlay config:", e);
            res.status(500).json({ error: e.message });
        }
    });

    // --- ENDPOINTS ADIVINA LA CARTA (!card / !carta) ---
    app.get('/api/mystery-card/state', (req, res) => {
        res.json({
            ok: true,
            state: buildPublicMysteryCardPayload(true),
            config: getMysteryCardConfig(),
            deferredLudoCount: deferredLudoPayloads.length
        });
    });

    app.post('/api/mystery-card/launch', (req, res) => {
        try {
            const body = req.body || {};
            const result = startMysteryCardRound({
                trigger: 'dashboard',
                launchedBy: 'Dashboard',
                force: body.force === true,
                minNumber: body.minNumber,
                maxNumber: body.maxNumber,
                durationSeconds: body.durationSeconds,
                entryCost: body.entryCost,
                basePrize: body.basePrize
            });
            res.json(result);
        } catch (e) {
            res.status(500).json({ ok: false, error: e.message });
        }
    });

    app.post('/api/mystery-card/cancel', (req, res) => {
        res.json(cancelMysteryCardRound('Dashboard'));
    });

    app.post('/api/mystery-card/reset-pot', (req, res) => {
        res.json(resetMysteryCardCarryoverPot());
    });

    app.post('/api/client-log', (req, res) => {
        const { level, message, source } = req.body || {};
        console.log(`\x1b[33m[CLIENT-LOG][${source || 'unknown'}][${level || 'log'}]\x1b[0m`, message);
        try {
            const logFile = path.join(__dirname, 'client_logs.txt');
            const logLine = `[${new Date().toISOString()}][${source || 'unknown'}][${level || 'log'}] ${message}\n`;
            
            // Rotación automática si supera 5 MB para proteger disco y rendimiento
            fs.stat(logFile, (err, stats) => {
                if (!err && stats && stats.size > 5 * 1024 * 1024) {
                    const oldLog = path.join(__dirname, 'client_logs.old.txt');
                    try { fs.renameSync(logFile, oldLog); } catch (_) {}
                }
                fs.appendFile(logFile, logLine, 'utf8', () => {});
            });
        } catch (e) {
            console.error("Error writing client log to file:", e);
        }
        res.json({ success: true });
    });

    // ═══════════════════════════════════════════════════════════════════════════
    //  GOAL OVERLAYS API
    // ═══════════════════════════════════════════════════════════════════════════

    // Obtener configuración de metas
    app.get('/api/goals/config', async (req, res) => {
        try {
            const snap = await getDocFn(docFn(db, 'systemConfig', 'goalOverlayConfig'));
            res.json(snap.exists() ? snap.data() : {});
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // Guardar configuración de metas
    app.post('/api/goals/config', async (req, res) => {
        try {
            const cfg = req.body || {};
            mirrorOverlayDocToRtdb('systemConfig/goalOverlayConfig', cfg, true);
            await setDoc(docFn(db, 'systemConfig', 'goalOverlayConfig'), cfg, { merge: true });
            console.log(`🎯 [Goals][${activeProfile}] Configuración de metas guardada y espejada a RTDB.`);
            res.json({ success: true });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // Estado actual de metas (contadores de sesión)
    app.get('/api/goals/state', (req, res) => {
        const totalFollows = Array.from(sessionFollows.values()).reduce((a, b) => a + b, 0);
        const totalShares  = Array.from(sessionShares.values()).reduce((a, b) => a + b, 0);
        const safeOffset   = Math.max(0, Number(likesGoalStartOffset) || 0);
        const totalLikes   = streamTotalLikesCounter > 0
            ? Math.max(0, streamTotalLikesCounter - safeOffset)
            : Array.from(sessionLikes.values()).reduce((a, b) => a + b, 0);
        res.json({
            sessionFollows:   totalFollows,
            sessionShares:    totalShares,
            sessionLikes:     totalLikes,
            streamTotalLikes: streamTotalLikesCounter,
            sessionCoins:     sessionTotalCoins
        });
    });

    // Stream SSE en tiempo real de usuarios que dan likes (para temas de nombres en goal_overlay.html)
    app.get('/api/goals/likes-stream', (req, res) => {
        const sseHeaders = {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive'
        };
        const allowedOrigin = resolveAllowedCorsOrigin(req);
        if (allowedOrigin) {
            sseHeaders['Access-Control-Allow-Origin'] = allowedOrigin;
            sseHeaders['Vary'] = 'Origin';
        }
        res.writeHead(200, sseHeaders);

        // Enviar estado inicial de contribuyentes del ciclo actual
        try {
            res.write(`data: ${JSON.stringify({
                type: 'init',
                contributors: getGoalLikeContributorsSnapshot(),
                ts: Date.now()
            })}\n\n`);
        } catch (_) {}

        const client = { id: Date.now() + Math.random(), res };
        goalLikeSseClients.add(client);

        const keepAlive = setInterval(() => {
            try {
                res.write(': keep-alive\n\n');
            } catch (_) {}
        }, 15000);

        req.on('close', () => {
            clearInterval(keepAlive);
            goalLikeSseClients.delete(client);
        });
    });

    // Simular meta para test
    app.post('/api/goals/test', async (req, res) => {
        const { type, user, count } = req.body || {};
        const validTypes = ['follow', 'share', 'like', 'coin'];
        if (!validTypes.includes(type)) {
            return res.status(400).json({ error: 'Tipo inválido. Usa: follow, share, like, coin' });
        }
        if (type === 'follow') sessionFollows.set('test_follow_' + Date.now(), 1);
        if (type === 'share')  sessionShares.set('test_share_' + Date.now(), 1);
        if (type === 'like') {
            const sampleNames = ['Shen', 'Luna', 'Kira', 'ZeroFan', 'Mika', 'Neo', 'Sora', 'Vex'];
            const testName = String(user || sampleNames[Math.floor(Math.random() * sampleNames.length)]).trim();
            const testAmt = Math.max(1, Math.min(500, Number(count) || 100));
            sessionLikes.set('test_like_' + testName.toLowerCase(), (sessionLikes.get('test_like_' + testName.toLowerCase()) || 0) + testAmt);
            if (likesGoalStartOffset !== null) {
                streamTotalLikesCounter += testAmt;
            }
            emitGoalLikeImpact(testName, testName, testAmt);
        }
        if (type === 'coin') sessionTotalCoins += 100;
        syncSessionCountersToFirestore();
        res.json({ success: true, type });
    });

    // Resetear contadores de metas
    app.post('/api/goals/reset', async (req, res) => {
        const type = (req.body && req.body.type) || (req.query && req.query.type) || 'all';

        if (type === 'likes' || type === 'all') {
            sessionLikes.clear();
            resetTopLikerAppreciationState();
            resetGoalLikeContributions();
            likesGoalStartOffset = streamTotalLikesCounter;
            saveLocalLiveSessionState(true);
        }
        if (type === 'follows' || type === 'all') {
            sessionFollows.clear();
        }
        if (type === 'shares' || type === 'all') {
            sessionShares.clear();
        }
        if (type === 'coins' || type === 'all') {
            sessionTotalCoins = 0;
        }

        syncSessionCountersToFirestore();
        res.json({ success: true, type });
    });

    // Resetear ranking de likes
    app.post('/api/likes/reset', async (req, res) => {
        resetLikeTracking({ resetSession: true, resetTopLiker: true });
        likesGoalStartOffset = streamTotalLikesCounter;
        await recalculateLikerRanks();
        syncSessionCountersToFirestore(true);
        saveLocalLiveSessionState(true);
        res.json({ success: true });
    });

    // ═══════════════════════════════════════════════════════════════════════════
    //  TIMER API
    // ═══════════════════════════════════════════════════════════════════════════

    // Obtener estado del timer
    app.get('/api/timer/state', (req, res) => {
        const remainingMs = timerState.state === 'running' && timerState.endsAt
            ? Math.max(0, timerState.endsAt - Date.now())
            : timerState.state === 'paused'
                ? timerState.remainingOnPause
                : 0;
        res.json({ ...timerState, remainingMs });
    });

    // Configurar timer (label, color, secondsPerGift, opacity, radius, fontSize, etc.)
    app.post('/api/timer/config', async (req, res) => {
        try {
            const { label, primaryColor, secondsPerGift, timerOpacity, timerRadius, timerFontSize, secondsPerCoin, secondsPerFollow, secondsPerLike, secondsPerSubscribe, secondsPerShare, secondsPerChatMessage, multiplierEnabled, multiplierValue, actionOnExpiry, timerTheme, timerWidth, timerHeight, progressHeight, showProgressBar, showMeta, showLabel } = req.body || {};
            if (label)          timerState.label          = String(label).trim();
            if (primaryColor)   timerState.primaryColor   = String(primaryColor).trim();
            if (secondsPerGift !== undefined) timerState.secondsPerGift = Number(secondsPerGift) || 0;
            if (secondsPerCoin !== undefined) timerState.secondsPerCoin = Number(secondsPerCoin) || 0;
            if (secondsPerFollow !== undefined) timerState.secondsPerFollow = Number(secondsPerFollow) || 0;
            if (secondsPerLike !== undefined) timerState.secondsPerLike = Number(secondsPerLike) || 0;
            if (secondsPerSubscribe !== undefined) timerState.secondsPerSubscribe = Number(secondsPerSubscribe) || 0;
            if (secondsPerShare !== undefined) timerState.secondsPerShare = Number(secondsPerShare) || 0;
            if (secondsPerChatMessage !== undefined) timerState.secondsPerChatMessage = Number(secondsPerChatMessage) || 0;
            if (multiplierEnabled !== undefined) timerState.multiplierEnabled = Boolean(multiplierEnabled);
            if (multiplierValue !== undefined) timerState.multiplierValue = Number(multiplierValue) || 1.0;
            if (actionOnExpiry !== undefined) timerState.actionOnExpiry = String(actionOnExpiry).trim();
            if (timerOpacity !== undefined) {
                const v = parseFloat(timerOpacity);
                if (Number.isFinite(v)) timerState.timerOpacity = v;
            }
            if (timerRadius !== undefined) {
                const v = parseInt(timerRadius, 10);
                if (Number.isFinite(v)) timerState.timerRadius = v;
            }
            if (timerFontSize !== undefined) {
                const v = parseInt(timerFontSize, 10);
                if (Number.isFinite(v)) timerState.timerFontSize = v;
            }
            if (timerTheme !== undefined)    timerState.timerTheme    = String(timerTheme).trim();
            if (timerWidth !== undefined)    timerState.timerWidth    = parseInt(timerWidth) || 300;
            if (timerHeight !== undefined)   timerState.timerHeight   = parseInt(timerHeight) || 135;
            if (progressHeight !== undefined) timerState.progressHeight = parseInt(progressHeight) || 3;
            if (showProgressBar !== undefined) timerState.showProgressBar = Boolean(showProgressBar);
            if (showMeta !== undefined)      timerState.showMeta       = Boolean(showMeta);
            if (showLabel !== undefined)     timerState.showLabel      = Boolean(showLabel);
            await saveTimerToFirestore(true);
            res.json({ success: true, timerState });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // Iniciar / reiniciar timer con duración en segundos
    app.post('/api/timer/start', async (req, res) => {
        try {
            const { durationSeconds } = req.body || {};
            const dur = Number(durationSeconds) || 1800; // Default: 30 minutos
            timerState.state   = 'running';
            timerState.endsAt  = Date.now() + dur * 1000;
            timerState.pausedAt         = null;
            timerState.remainingOnPause = 0;
            await saveTimerToFirestore(true);
            res.json({ success: true, timerState, endsAt: timerState.endsAt });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // Pausar timer
    app.post('/api/timer/pause', async (req, res) => {
        try {
            if (timerState.state !== 'running') {
                return res.status(400).json({ error: 'El timer no está corriendo' });
            }
            timerState.remainingOnPause = Math.max(0, timerState.endsAt - Date.now());
            timerState.state   = 'paused';
            timerState.pausedAt = Date.now();
            timerState.endsAt  = null;
            await saveTimerToFirestore(true);
            res.json({ success: true, timerState });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // Reanudar timer pausado
    app.post('/api/timer/resume', async (req, res) => {
        try {
            if (timerState.state !== 'paused') {
                return res.status(400).json({ error: 'El timer no está pausado' });
            }
            timerState.state  = 'running';
            timerState.endsAt = Date.now() + (timerState.remainingOnPause || 0);
            timerState.pausedAt         = null;
            timerState.remainingOnPause = 0;
            await saveTimerToFirestore(true);
            res.json({ success: true, timerState });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // Detener timer
    app.post('/api/timer/stop', async (req, res) => {
        try {
            timerState.state            = 'stopped';
            timerState.endsAt           = null;
            timerState.pausedAt         = null;
            timerState.remainingOnPause = 0;
            await saveTimerToFirestore(true);
            res.json({ success: true });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // Extender timer manualmente (segundos adicionales)
    app.post('/api/timer/extend', async (req, res) => {
        try {
            const { seconds } = req.body || {};
            const secs = Number(seconds) || 60;
            if (timerState.state === 'running' && timerState.endsAt) {
                timerState.endsAt += secs * 1000;
            } else if (timerState.state === 'paused') {
                timerState.remainingOnPause += secs * 1000;
            } else {
                return res.status(400).json({ error: 'El timer no está activo' });
            }
            await saveTimerToFirestore(true);
            res.json({ success: true, timerState });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // Endpoint para simular regalos de prueba que SÍ extienden el timer
    app.post('/api/timer/test/gift', async (req, res) => {
        try {
            const { user = 'SimuladorGifter', giftName = 'TikTok Rose', coins = 1, seconds } = req.body || {};
            const randomId = Math.floor(Math.random() * 70) + 1;
            const avatarUrl = `https://i.pravatar.cc/100?img=${randomId}`;
            const finalCoins = Number(coins) || 1;

            // 1. Alert message template replacement
            const docSnap = await getDocFn(docFn(db, 'systemConfig', 'overlayAlertsConfig'));
            const overlayConfig = docSnap.exists() ? docSnap.data() : {};
            const giftsMsg = overlayConfig.giftsAlertMsg || "¡Gracias por {repeatCount}x {giftName}! 🎁";
            const customMsg = giftsMsg
                .replace(/{user}/g, user)
                .replace(/{giftname}/g, giftName)
                .replace(/{giftName}/g, giftName)
                .replace(/{repeatCount}/g, '1')
                .replace(/{repeatcount}/g, '1')
                .replace(/{coins}/g, finalCoins);

            // 2. Add gift notification to firestore (Alert overlay triggers)
            if (db) {
                await addDoc(collectionFn(db, 'notifications'), {
                    type: 'gift',
                    user: user,
                    uniqueId: user.toLowerCase(),
                    profilePic: avatarUrl,
                    giftName: giftName,
                    coins: finalCoins,
                    repeatCount: 1,
                    message: customMsg,
                    isTest: true,
                    timestamp: serverTimestampFn()
                });

                // Simular puntos por donación (1 punto por cada 10 monedas)
                const pointsFromGift = Math.floor(finalCoins / 10);
                if (pointsFromGift > 0) {
                    await addDoc(collectionFn(db, 'notifications'), {
                        type: 'points_gift',
                        user: user,
                        points: pointsFromGift,
                        message: `+${pointsFromGift} puntos por regalo`,
                        timestamp: serverTimestampFn()
                    });
                }
            }

            // 3. Extend countdown timer
            let extendedSec = 0;
            if (timerState.state === 'running' && timerState.endsAt) {
                extendedSec = Number(seconds) || Number(timerState.secondsPerGift) || 30;
                timerState.endsAt += extendedSec * 1000;
                await saveTimerToFirestore();
                console.log(`⏱️ [SIMULACIÓN] Timer extendido +${extendedSec}s por regalo de ${user}`);
            }

            res.json({ 
                success: true, 
                extended: extendedSec > 0, 
                extendedSeconds: extendedSec, 
                endsAt: timerState.endsAt 
            });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // Endpoint para simular likes de prueba que SÍ extienden el timer
    app.post('/api/timer/test/like', async (req, res) => {
        try {
            const { user = 'SimuladorLiker', likes = 100, seconds } = req.body || {};
            const randomId = Math.floor(Math.random() * 70) + 1;
            const avatarUrl = `https://i.pravatar.cc/100?img=${randomId}`;
            const finalLikes = Number(likes) || 100;

            // 1. Alert message template replacement
            const docSnap = await getDocFn(docFn(db, 'systemConfig', 'overlayAlertsConfig'));
            const overlayConfig = docSnap.exists() ? docSnap.data() : {};
            const likesMsg = overlayConfig.likesAlertMsg || "¡Envió {likes} likes! ❤️";
            const customMsg = likesMsg
                .replace(/{user}/g, user)
                .replace(/{likes}/g, finalLikes.toLocaleString());

            // 2. Add like notification to firestore (Alert overlay triggers)
            if (db) {
                await addDoc(collectionFn(db, 'notifications'), {
                    type: 'like',
                    user: user,
                    uniqueId: user.toLowerCase(),
                    profilePic: avatarUrl,
                    likes: finalLikes,
                    message: customMsg,
                    isTest: true,
                    timestamp: serverTimestampFn()
                });
            }

            // 3. Extend countdown timer
            let extendedSec = 0;
            if (timerState.state === 'running' && timerState.endsAt) {
                // Si seconds se provee explícito, usarlo. Si no, usar la fórmula (likes * secondsPerLike)
                const secPerLike = Number(timerState.secondsPerLike) > 0 ? Number(timerState.secondsPerLike) : 0.05; // default fallback para prueba
                extendedSec = Number(seconds) || (finalLikes * secPerLike);

                if (extendedSec > 0) {
                    if (timerState.multiplierEnabled && Number(timerState.multiplierValue) > 0) {
                        extendedSec *= Number(timerState.multiplierValue);
                    }
                    timerState.endsAt += Math.round(extendedSec * 1000);
                    await saveTimerToFirestore();
                    console.log(`⏱️ [SIMULACIÓN] Timer extendido +${extendedSec.toFixed(2)}s por ${finalLikes} likes de ${user}`);
                }
            }

            res.json({ 
                success: true, 
                extended: extendedSec > 0, 
                extendedSeconds: extendedSec, 
                endsAt: timerState.endsAt 
            });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // Obtener configuración de estilos del feed de últimos eventos
    app.get('/api/lastevents/config', async (req, res) => {
        try {
            const snap = await getDocFn(docFn(db, 'systemConfig', 'lastEventsConfig'));
            res.json(snap.exists() ? snap.data() : {
                cardOpacity: 0.55,
                borderRadius: 14,
                fontSize: 13,
                showFollows: true,
                showLikes: true,
                showGifts: true,
                showShares: true,
                showSubscribes: true
            });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // Guardar configuración de estilos del feed de últimos eventos
    app.post('/api/lastevents/config', async (req, res) => {
        try {
            const cfg = req.body || {};
            await setDoc(docFn(db, 'systemConfig', 'lastEventsConfig'), cfg, { merge: true });
            res.json({ success: true });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // ═══════════════════════════════════════════════════════════════════════════
    //  LAST EVENTS API (feed de últimos N eventos del stream)
    // ═══════════════════════════════════════════════════════════════════════════
    // Los últimos eventos se almacenan como Firestore notifications, así que el
    // widget los lee directo desde ahí. Esta API devuelve el estado en memoria
    // del bot para el panel.
    app.get('/api/lastevents', (req, res) => {
        const n = Math.max(1, Math.min(50, Number(req.query.limit || 20) || 20));
        // Combinar eventos SR + cualquier evento reciente del buffer
        const out = recentSrEvents.slice(-n).reverse();
        res.json({ ok: true, events: out, count: out.length });
    });

    // Simular evento de share/follow/gift para tests
    app.post('/api/overlays/test/share', async (req, res) => {
        const sharePayload = {
            type: 'share',
            user: 'TestUser_Share',
            uniqueId: 'testuser_share',
            profilePic: `https://i.pravatar.cc/100?img=${Math.floor(Math.random() * 70) + 1}`,
            message: '¡TestUser_Share compartió el live! 📤',
            isTest: true,
            timestamp: serverTimestampFn()
        };
        try {
            await addDocFn(collectionFn(db, 'notifications'), sharePayload);
            res.json({ success: true });
        } catch (e) {
            if (rtdb) {
                mirrorNotificationToRtdb(`share_test_${Date.now()}`, sharePayload);
                res.json({ success: true, rtdbOnly: true });
            } else {
                res.status(500).json({ error: e.message });
            }
        }
    });

    // Endpoint para simular alertas de prueba
    app.post('/api/overlays/test', async (req, res) => {
        try {
            const { type } = req.body || {};
            const randomId = Math.floor(Math.random() * 70) + 1;
            const avatarUrl = `https://i.pravatar.cc/100?img=${randomId}`;

            // Obtener configuración actual de overlays (con fallback en memoria si Firestore está en 429)
            let overlayConfig = (typeof overlayAlertsConfig === 'object' && overlayAlertsConfig) ? overlayAlertsConfig : {};
            try {
                const docSnap = await getDocFn(docFn(db, 'systemConfig', 'overlayAlertsConfig'));
                if (docSnap && docSnap.exists()) overlayConfig = docSnap.data() || overlayConfig;
            } catch (_) {}

            const likesMsg = overlayConfig.likesAlertMsg || "¡Envió {likes} likes! ❤️";
            const giftsMsg = overlayConfig.giftsAlertMsg || "¡Gracias por {repeatCount}x {giftName}! 🎁";
            const followsMsg = overlayConfig.followsAlertMsg || "¡gracias por seguir el canal! 👤";
            const subsMsg = overlayConfig.subsAlertMsg || "¡gracias por suscribirte al canal! ⭐";

            if (type === 'topgifters') {
                const firstNames = ["Zero", "Donador", "Música", "TikTok", "Gifter", "Super", "Night", "Fan", "Sponsor", "VIP"];
                const lastNames = ["FM", "Lover", "Pro", "Star", "King", "Owl", "Vida", "Activo", "Zero", "Collector"];
                
                const count = Math.floor(Math.random() * 4) + 5; // 5 a 8 usuarios aleatorios
                const mockList = [];
                for (let i = 0; i < count; i++) {
                    const fn = firstNames[Math.floor(Math.random() * firstNames.length)];
                    const ln = lastNames[Math.floor(Math.random() * lastNames.length)];
                    const username = (fn + "_" + ln + Math.floor(Math.random() * 90 + 10)).toLowerCase();
                    const nickname = fn + " " + ln + (Math.random() > 0.7 ? " 👑" : "");
                    const randomPicId = Math.floor(Math.random() * 70) + 1;
                    
                    mockList.push({
                        username: username,
                        nickname: nickname,
                        profilePictureUrl: `https://i.pravatar.cc/100?img=${randomPicId}`,
                        totalAmount: Math.floor(Math.random() * 18000) + 100
                    });
                }
                // Ordenar por monto descendente
                mockList.sort((a, b) => b.totalAmount - a.totalAmount);

                const topGiftersTestPayload = {
                    list: mockList,
                    testAudit: false,
                    lastUpdate: serverTimestampFn()
                };
                mirrorOverlayDocToRtdb('globalStats/topGifters', topGiftersTestPayload, false);
                try {
                    await setDoc(docFn(db, 'globalStats', 'topGifters'), topGiftersTestPayload, { merge: true });
                } catch (_) {}
                // Si hay donadores reales en la sesión en vivo, restaurar automáticamente en 12s para nunca dejar datos falsos en TikTok
                if (sessionDonations.size > 0) {
                    if (global._topGiftersTestRestoreTimer) clearTimeout(global._topGiftersTestRestoreTimer);
                    global._topGiftersTestRestoreTimer = setTimeout(() => {
                        recalculateDonorRanks().catch(() => {});
                    }, 12000);
                }
                res.json({ success: true, message: 'Top Gifters simulated with random data!' });
                return;
            }

            if (type === 'toplikers') {
                const firstNames = ["Zero", "Lover", "Música", "TikTok", "Heart", "Super", "Pink", "Fan", "Lovely", "VIP"];
                const lastNames = ["FM", "Liker", "Pro", "Star", "Heart", "Cupid", "Vida", "Activo", "Zero", "Supporter"];
                
                const count = Math.floor(Math.random() * 4) + 6; // 6 a 9 usuarios aleatorios
                const mockList = [];
                for (let i = 0; i < count; i++) {
                    const fn = firstNames[Math.floor(Math.random() * firstNames.length)];
                    const ln = lastNames[Math.floor(Math.random() * lastNames.length)];
                    const username = (fn + "_" + ln + Math.floor(Math.random() * 90 + 10)).toLowerCase();
                    const nickname = fn + " " + ln + (Math.random() > 0.7 ? " ❤️" : "");
                    const randomPicId = Math.floor(Math.random() * 70) + 1;
                    
                    mockList.push({
                        username: username,
                        nickname: nickname,
                        profilePictureUrl: `https://i.pravatar.cc/100?img=${randomPicId}`,
                        totalAmount: Math.floor(Math.random() * 8500) + 150
                    });
                }
                // Ordenar por monto descendente
                mockList.sort((a, b) => b.totalAmount - a.totalAmount);

                const topLikersTestPayload = {
                    list: mockList,
                    testAudit: false,
                    lastUpdate: serverTimestampFn()
                };
                mirrorOverlayDocToRtdb('globalStats/topLikers', topLikersTestPayload, false);
                try {
                    await setDoc(docFn(db, 'globalStats', 'topLikers'), topLikersTestPayload, { merge: true });
                } catch (_) {}
                // Si hay likers reales en la sesión en vivo, restaurar automáticamente en 12s para nunca dejar datos falsos en TikTok
                if (sessionLikes.size > 0) {
                    if (global._topLikersTestRestoreTimer) clearTimeout(global._topLikersTestRestoreTimer);
                    global._topLikersTestRestoreTimer = setTimeout(() => {
                        recalculateLikerRanks().catch(() => {});
                    }, 12000);
                }
                res.json({ success: true, message: 'Top Likers simulated with random data!' });
                return;
            }

            let mockData = {};
            if (type === 'follow') {
                mockData = {
                    type: 'follow',
                    user: 'ZeroFM_Lover',
                    uniqueId: 'zerofm_lover',
                    profilePic: avatarUrl,
                    message: followsMsg.replace(/{user}/g, 'ZeroFM_Lover'),
                    isTest: true,
                    timestamp: serverTimestampFn()
                };
            } else if (type === 'like') {
                const likesCount = Math.floor(Math.random() * 1200) + 150;
                mockData = {
                    type: 'like',
                    user: 'SuperLiker',
                    uniqueId: 'superliker',
                    profilePic: avatarUrl,
                    likes: likesCount,
                    message: likesMsg.replace(/{user}/g, 'SuperLiker').replace(/{likes}/g, likesCount.toLocaleString()).replace(/{total}/g, (likesCount + 1250).toLocaleString()),
                    isTest: true,
                    timestamp: serverTimestampFn()
                };
            } else if (type === 'like_points') {
                const likePointsMode = String((overlayConfig && overlayConfig.likePointsAlertMode) || 'integrated').trim().toLowerCase();
                if (likePointsMode === 'classic') {
                    mockData = {
                        type: 'points_like',
                        user: 'SuperLiker',
                        uniqueId: 'superliker',
                        profilePic: avatarUrl,
                        points: 1,
                        message: '+1 pts por likes ❤️',
                        isTest: true,
                        forceClassicPoints: true,
                        timestamp: serverTimestampFn()
                    };
                } else {
                    const likesCount = Math.floor(Math.random() * 900) + 300;
                    mockData = {
                        type: 'like',
                        user: 'SuperLiker',
                        uniqueId: 'superliker',
                        profilePic: avatarUrl,
                        likes: likesCount,
                        likePointsEarned: 1,
                        message: likesMsg.replace(/{user}/g, 'SuperLiker').replace(/{likes}/g, likesCount.toLocaleString()).replace(/{total}/g, (likesCount + 1250).toLocaleString()),
                        isTest: true,
                        timestamp: serverTimestampFn()
                    };
                }
            } else if (type === 'gift' || type === 'gift_rose') {
                mockData = {
                    type: 'gift',
                    user: 'GifterRookie',
                    uniqueId: 'gifterrookie',
                    profilePic: avatarUrl,
                    giftName: 'TikTok Rose',
                    coins: 1,
                    repeatCount: 1,
                    message: giftsMsg.replace(/{user}/g, 'GifterRookie').replace(/{giftName}/g, 'TikTok Rose').replace(/{repeatCount}/g, '1').replace(/{coins}/g, '1').replace(/{total}/g, '10').replace(/{totalCoins}/g, '10'),
                    isTest: true,
                    timestamp: serverTimestampFn()
                };
            } else if (type === 'share') {
                mockData = {
                    type: 'share',
                    user: 'TestUser_Share',
                    uniqueId: 'testuser_share',
                    profilePic: avatarUrl,
                    message: '¡TestUser_Share compartió el live! 📤',
                    isTest: true,
                    timestamp: serverTimestampFn()
                };
            } else if (type === 'gift_quiereme') {
                mockData = {
                    type: 'gift',
                    user: 'GifterQuiere',
                    uniqueId: 'gifterquiere',
                    profilePic: avatarUrl,
                    giftName: 'Quiéreme',
                    coins: 1,
                    repeatCount: 1,
                    message: giftsMsg.replace(/{user}/g, 'GifterQuiere').replace(/{giftName}/g, 'Quiéreme').replace(/{repeatCount}/g, '1').replace(/{coins}/g, '1').replace(/{total}/g, '10').replace(/{totalCoins}/g, '10'),
                    isTest: true,
                    timestamp: serverTimestampFn()
                };
            } else if (type === 'gift_lion') {
                mockData = {
                    type: 'gift',
                    user: 'VIP_Sponsor',
                    uniqueId: 'vip_sponsor',
                    profilePic: avatarUrl,
                    giftName: 'TikTok León',
                    coins: 2999,
                    repeatCount: 1,
                    message: giftsMsg.replace(/{user}/g, 'VIP_Sponsor').replace(/{giftName}/g, 'TikTok León').replace(/{repeatCount}/g, '1').replace(/{coins}/g, '2999').replace(/{total}/g, '5000').replace(/{totalCoins}/g, '5000'),
                    isTest: true,
                    timestamp: serverTimestampFn()
                };
            } else if (type === 'gift_ticket') {
                mockData = {
                    type: 'gift',
                    user: 'TicketMaster_FM',
                    uniqueId: 'ticketmaster_fm',
                    profilePic: avatarUrl,
                    giftName: 'Ticket',
                    coins: 1,
                    repeatCount: 1,
                    message: giftsMsg.replace(/{user}/g, 'TicketMaster_FM').replace(/{giftName}/g, 'Ticket').replace(/{repeatCount}/g, '1').replace(/{coins}/g, '1').replace(/{total}/g, '50').replace(/{totalCoins}/g, '50'),
                    isTest: true,
                    timestamp: serverTimestampFn()
                };
            } else if (type === 'reward') {
                const rewardsMsg = overlayConfig.rewardsAlertMsg || "¡Ha canjeado {reward} por {cost} pts!";
                mockData = {
                    type: 'reward',
                    user: 'TesterCanje',
                    uniqueId: 'testercanje',
                    profilePic: avatarUrl,
                    rewardName: 'Destacar Canción VIP',
                    cost: 500,
                    message: rewardsMsg.replace(/{user}/g, 'TesterCanje').replace(/{reward}/g, 'Destacar Canción VIP').replace(/{cost}/g, '500'),
                    isTest: true,
                    timestamp: serverTimestampFn()
                };
            } else if (type === 'subscribe') {
                mockData = {
                    type: 'subscribe',
                    user: 'MusicCollector',
                    uniqueId: 'musiccollector',
                    profilePic: avatarUrl,
                    message: subsMsg.replace(/{user}/g, 'MusicCollector'),
                    isTest: true,
                    timestamp: serverTimestampFn()
                };
            } else if (type === 'like_lock_blocked') {
                const targetLikes = Number(overlayConfig.likesTargetForYoutubeLink) || 999;
                const totalSessionLikes = Math.floor(Math.random() * (targetLikes - 50)) + 10;
                const missingLikes = targetLikes - totalSessionLikes;
                const rawMsg = overlayConfig.likesLockAlertMsg || "🔒 Enlaces bloqueados: Faltan {faltan} likes en el Live (llevamos {llevamos}/{meta}) ❤️";
                const formattedMsg = rawMsg
                    .replace(/{faltan}/g, missingLikes)
                    .replace(/{llevamos}/g, totalSessionLikes)
                    .replace(/{meta}/g, targetLikes);

                mockData = {
                    type: 'like',
                    user: 'Zero FM Bot',
                    uniqueId: 'zerofm_bot',
                    profilePic: '',
                    message: formattedMsg,
                    isTest: true,
                    timestamp: serverTimestampFn()
                };
            } else if (type === 'chat') {
                const customMsg = req.body.customText || "¡Hola! Este es un mensaje de prueba leído por el lector de chat.";
                const activeVoice = overlayConfig.chatTtsVoice;
                const audioData = await generateTtsAudio(customMsg, activeVoice, overlayConfig.chatTtsSpeed, overlayConfig.chatTtsLanguage);

                mockData = {
                    type: 'chat',
                    user: 'TesterChat',
                    uniqueId: 'testerchat',
                    message: customMsg,
                    voiceOverride: null,
                    audioData: audioData,
                    speedOverride: null,
                    pitchOverride: null,
                    isTest: true,
                    timestamp: serverTimestampFn()
                };
            } else if (type === 'join' || type.startsWith('join_')) {
                const role = type.startsWith('join_') ? type.split('_')[1] : 'default';
                const roles = role !== 'default' ? [role] : [];
                const customUser = (req.body && req.body.userData && typeof req.body.userData === 'object') ? req.body.userData : null;
                
                const roleNames = {
                    streamer: 'Creador (Tú)',
                    moderator: 'Moderador Pro 🛡️',
                    subscriber: 'Suscriptor VIP ⚡',
                    vip: 'Usuario Estrella ⭐',
                    donador: 'Súper Donador 💎',
                    follower: 'Seguidor Leal ✨',
                    default: 'Seguidor Pro 🔥'
                };
                
                mockData = {
                    type: 'join',
                    user: (customUser && (customUser.user || customUser.nickname)) || roleNames[role] || 'Seguidor Pro 🔥',
                    uniqueId: (customUser && customUser.uniqueId) || (role === 'default' ? 'seguidorpro' : `test_${role}`),
                    profilePic: (customUser && customUser.profilePic) || `https://i.pravatar.cc/100?img=${Math.floor(Math.random() * 70) + 1}`,
                    message: '¡Acaba de entrar al Live! 👋',
                    roles: (customUser && Array.isArray(customUser.roles)) ? customUser.roles : roles,
                    isTest: true,
                    timestamp: serverTimestampFn()
                };
            } else if (type === 'ludo_spin') {
                const body = req.body || {};
                const bet = Math.max(10, Math.floor(Number(body.bet) || 60));
                const mult = Number(body.multiplier !== undefined ? body.multiplier : 25);
                const payout = body.payout !== undefined ? Math.max(0, Math.floor(Number(body.payout))) : Math.round(bet * mult);
                const reels = Array.isArray(body.reels) && body.reels.length === 3 ? body.reels : ['zerofm', 'zerofm', 'zerofm'];
                const tier = String(body.tier || (payout >= bet * 10 ? 'jackpot' : (payout > 0 ? 'pair' : 'lose')));
                mockData = {
                    type: 'ludo_spin',
                    isTest: true,
                    user: String(body.user || 'Prueba Zero FM'),
                    uniqueId: 'zerofm_test',
                    bet,
                    payout,
                    netDelta: payout - bet,
                    multiplier: mult,
                    tier,
                    reels,
                    remainingPoints: Number(body.remainingPoints || 6440),
                    timestamp: serverTimestampFn()
                };
            } else {
                res.status(400).json({ error: 'Tipo de alerta desconocido' });
                return;
            }

            try {
                const docRef = await addDocFn(collectionFn(db, 'notifications'), mockData);
                if (type === 'ludo_spin') {
                    mirrorNotificationToRtdb(docRef && docRef.id, mockData);
                }
                res.json({ success: true, message: `Alerta ${type} enviada!` });
            } catch (fsErr) {
                if (rtdb) {
                    mirrorNotificationToRtdb(`test_${type}_${Date.now()}`, mockData);
                    console.warn(`⚠️ Firestore falló en alerta de prueba (${fsErr.message}), enviada por RTDB.`);
                    res.json({ success: true, rtdbOnly: true, message: `Alerta ${type} enviada por RTDB!` });
                } else {
                    throw fsErr;
                }
            }
        } catch (e) {
            console.error("Error enviando alerta de prueba:", e);
            res.status(500).json({ error: e.message });
        }
    });

    function persistConfigSafe(next = {}) {
        try {
            config = { ...config, ...(next || {}) };
            fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
        } catch (_) {}
    }

    function startDashboard(preferredPort) {
        const port = Number(preferredPort || 3000) || 3000;
        const server = app.listen(port, () => {
            if (config.dashboardPort !== port) persistConfigSafe({ dashboardPort: port });

            // Obtener IPs locales de red (para acceder desde la Mac u otros dispositivos)
            const nets = os.networkInterfaces();
            const localIPs = [];
            for (const iface of Object.values(nets)) {
                for (const net of iface) {
                    // Solo IPv4, no loopback
                    if (net.family === 'IPv4' && !net.internal) {
                        localIPs.push(net.address);
                    }
                }
            }

            console.log(`\n${'═'.repeat(54)}`);
            console.log(`🎛️  DASHBOARD LISTO`);
            console.log(`${'─'.repeat(54)}`);
            console.log(`📍 En esta PC:     http://localhost:${port}`);
            if (localIPs.length > 0) {
                localIPs.forEach(ip => {
                    console.log(`🌐 Desde tu Mac:   http://${ip}:${port}`);
                });
            }
            console.log(`${'═'.repeat(54)}\n`);
        });
        server.on('error', (err) => {
            if (err && err.code === 'EADDRINUSE') {
                console.error(`❌ No se pudo iniciar el dashboard: el puerto ${port} ya está en uso.`);
                console.error(`   Cierra el proceso que usa el puerto ${port} o cambia dashboardPort en config.json (ej: 3001).`);
                process.exit(1);
                return;
            }
            console.error('❌ Error iniciando dashboard:', err && err.message ? err.message : String(err));
            process.exit(1);
        });
    }

    startDashboard(PORT);

    if (config.mockCider === true) {
        const mockPort = getPortFromUrl(getCiderUrl(), 10767);
        const r = startMockCiderServer(mockPort);
        if (!r.ok) {
            console.warn('⚠️ No se pudo iniciar Mock Cider:', r.error || 'desconocido');
        }
    }

    // Conexión a Cider (Reproductor)
    ciderSocket = io(getCiderUrl(), {
      transports: ['websocket', 'polling'],
      reconnectionDelay: 2000,
      reconnectionDelayMax: 5000,
      randomizationFactor: 0
    });

    ciderSocket.on("connect", () => {
      console.log(`✅ Conectado a Cider (Reproductor en ${getCiderUrl()})`);
      try { ciderSocket.emit("get-playback"); } catch (_) {}
      try { flushCiderQueue(); } catch (_) {}
    });

    ciderSocket.on("connect_error", (err) => {
      if (!ciderSocket._lastErrTime || Date.now() - ciderSocket._lastErrTime > 30000) {
        console.warn(`⚠️ Aviso Cider (${getCiderUrl()}): ${err && err.message ? err.message : err}. Los pedidos se guardarán en lista visual y cola.`);
        ciderSocket._lastErrTime = Date.now();
      }
    });

    ciderSocket.on("disconnect", (reason) => {
      console.log(`❌ Desconectado de Cider (${reason || 'desconocido'})`);
    });

    ciderSocket.on("API:Playback", async (event) => {
      try {
        const { data, type } = event || {};
        const trackChangedInLiveState = updateLiveCiderStateFromEvent(data, type || '');

        const changeEvents = [
          "playbackStatus.nowPlayingItemDidChange",
          "playbackStatus.nowPlayingItemDidChangeV2",
          "get-playback"
        ];
        if (!changeEvents.includes(type) && !trackChangedInLiveState) return;

        const info = data?.info || data?.attributes || data || {};
        const name = info?.name || info?.title || data?.name || data?.title || '';
        const artist = info?.artistName || info?.artist || data?.artistName || data?.artist || '';
        const playingAmId = String((info?.playParams?.id) || (data?.playParams?.id) || info?.appleMusicId || data?.appleMusicId || info?.id || data?.id || '').trim();

        if (!name || !artist) return;
        const playbackSig = (playingAmId || `${name}|${artist}`).toLowerCase();
        const nowPlaybackMs = Date.now();
        if (playbackSig === lastProcessedCiderPlaybackKey && (nowPlaybackMs - lastProcessedCiderPlaybackAt) < 4000) {
          return;
        }
        lastProcessedCiderPlaybackKey = playbackSig;
        lastProcessedCiderPlaybackAt = nowPlaybackMs;

        console.log(`🎵 [Cider Backend] Reproduciendo: "${name}" - "${artist}" [AM ID: ${playingAmId}]`);

        if (!db) return;

        // El widget de Cider lee el estado en tiempo real desde Cider local y /api/cider/now-playing (0 cuota Firebase)

        // ── Funciones de matching robustas (sin conectores, sin paréntesis) ──
        const _cleanText = (str) => {
          if (!str) return "";
          return String(str)
            .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
            .replace(/\b(feat|ft|featuring|with|con|y|and|x|vs|vol|volume|pt|parte)\b\.?/gi, " ")
            .replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
        };
        const _tokens = (str) => _cleanText(str).split(" ").filter(t => t.length > 0);
        const _pure = (str) => _cleanText(String(str).replace(/\([\s\S]*?\)/g, " ").replace(/\[[\s\S]*?\]/g, " "));

        const _artistMatch = (a, b) => {
          const ca = _cleanText(a).replace(/\s+/g, "");
          const cb = _cleanText(b).replace(/\s+/g, "");
          if (!ca || !cb) return false;
          if (ca === cb || ca.includes(cb) || cb.includes(ca)) return true;
          const ta = _tokens(a), tb = _tokens(b);
          if (!ta.length || !tb.length) return false;
          const [sh, lo] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
          if (sh.every(t => lo.includes(t))) return true;
          if (sh.filter(t => t.length >= 4 && lo.includes(t)).length >= 1) return true;
          return false;
        };
        const _songMatch = (a, b) => {
          const ca = _cleanText(a).replace(/\s+/g, "");
          const cb = _cleanText(b).replace(/\s+/g, "");
          if (!ca || !cb) return false;
          if (ca === cb || ca.includes(cb) || cb.includes(ca)) return true;
          const pa = _pure(a).replace(/\s+/g, ""), pb = _pure(b).replace(/\s+/g, "");
          if (pa && pb && (pa === pb || pa.includes(pb) || pb.includes(pa))) return true;
          const ta = _tokens(a), tb = _tokens(b);
          if (!ta.length || !tb.length) return false;
          const [sh, lo] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
          const sig = sh.filter(t => t.length >= 2 || !isNaN(t));
          if (!sig.length) return false;
          const hits = sig.filter(t => lo.includes(t));
          if (hits.length === sig.length) return true;
          if (sig.length >= 3 && (hits.length / sig.length) >= 0.7) return true;
          return false;
        };
        const _isMatch = (cider, req) => {
          if (playingAmId && String(req.appleMusicId || '').trim() === playingAmId) return true;
          if (_artistMatch(cider.artist, req.artista) && _songMatch(cider.song, req.cancion)) return true;
          if (_artistMatch(cider.artist, req.cancion) && _songMatch(cider.song, req.artista)) return true;
          const combined = `${cider.artist} ${cider.song}`;
          if (_songMatch(combined, req.cancion) && _artistMatch(combined, req.artista)) return true;
          return false;
        };

        // ── Obtener fecha actual y ayer en zona horaria de la transmisión (soporte cruce de medianoche) ──
        const formatMxDay = (dateObj) => {
          try {
            const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' });
            const parts = {};
            fmt.formatToParts(dateObj).forEach(p => { parts[p.type] = p.value; });
            return `${parts.year}-${parts.month}-${parts.day}`;
          } catch (_) {
            return `${dateObj.getFullYear()}-${String(dateObj.getMonth()+1).padStart(2,'0')}-${String(dateObj.getDate()).padStart(2,'0')}`;
          }
        };
        const nowDate = new Date();
        const todayKey = formatMxDay(nowDate);
        const yesterdayKey = formatMxDay(new Date(nowDate.getTime() - 24 * 60 * 60 * 1000));

        // ── Obtener solicitudes recientes (ventana de 18h para no perder pedidos al cruzar medianoche) ──
        const lookupSince = new Date(Date.now() - 18 * 60 * 60 * 1000);
        const solicSnap = await getDocsFn(queryFn(collectionFn(db, 'solicitudes'), whereFn('ts', '>=', lookupSince)));

        // ── Obtener IDs ya reproducidos hoy y ayer ──
        const [playedDocSnap, playedYestSnap] = await Promise.all([
          getDocFn(docFn(db, 'playedSongs', todayKey)),
          getDocFn(docFn(db, 'playedSongs', yesterdayKey)).catch(() => null)
        ]);
        const alreadyPlayedIds = new Set([
          ...(playedDocSnap.exists() ? (playedDocSnap.data()?.songs || []) : []),
          ...(playedYestSnap && playedYestSnap.exists() ? (playedYestSnap.data()?.songs || []) : [])
        ]);

        // ── Buscar coincidencia ──
        let matchedDoc = null;
        let matchedData = null;
        for (const docSnap of solicSnap.docs) {
          const reqData = docSnap.data();
          const docId = docSnap.id;
          if (alreadyPlayedIds.has(docId) || inFlightCiderMatches.has(docId)) continue; // ya fue marcado o en proceso
          if (_isMatch({ artist, song: name }, reqData)) {
            matchedDoc = docId;
            matchedData = reqData;
            break;
          }
        }

        if (!matchedDoc || !matchedData) {
          console.log(`🔍 [Cider Backend] Sin coincidencia para: "${name}" - "${artist}"`);
          return;
        }

        inFlightCiderMatches.add(matchedDoc);
        try {
        console.log(`✅ [Cider Backend] Coincidencia: "${matchedData.cancion}" - "${matchedData.artista}" (doc: ${matchedDoc})`);

        // Actualizar solicitante e insignia en el estado en vivo del widget de Cider
        liveCiderNowPlaying.requester = String(matchedData.displayName || matchedData.usuario || '').trim();
        liveCiderNowPlaying.badge = String(matchedData.badge || getBadgeForUser(matchedData.usuario, matchedData.userId, matchedData.displayName) || '').trim();
        if (!liveCiderNowPlaying.artworkUrl && (matchedData.artworkUrl || matchedData.cover)) {
          liveCiderNowPlaying.artworkUrl = normalizeCiderArtwork(matchedData.artworkUrl || matchedData.cover);
        }
        mirrorCiderNowPlayingToRtdb(true);
        liveCiderNowPlaying.updatedAt = Date.now();

        // ── Construir todos los IDs a registrar ──
        const idsToMark = new Set([matchedDoc]);
        if (matchedData.id) idsToMark.add(String(matchedData.id));
        // Legacy sanitizado: usuario-cancion-artista-hora
        const u = String(matchedData.usuario || '').trim();
        const c = String(matchedData.cancion || '').trim();
        const a = String(matchedData.artista || '').trim();
        const h = String(matchedData.hora || '').trim();
        if (u && c && a) {
          const legacyId = `${u}-${c}-${a}-${h}`.replace(/[^a-zA-Z0-9-]/g, '');
          if (legacyId) idsToMark.add(legacyId);
        }

        const idsArr = Array.from(idsToMark);

        // ── Marcar en playedSongs (y en el día original si la solicitud fue antes de medianoche) ──
        await setDocFn(docFn(db, 'playedSongs', todayKey), {
          songs: arrayUnion(...idsArr),
          lastUpdated: serverTimestampFn()
        }, { merge: true });
        const origDay = String(matchedData.day || '').trim();
        if (origDay && origDay !== todayKey && /^\d{4}-\d{2}-\d{2}$/.test(origDay)) {
          await setDocFn(docFn(db, 'playedSongs', origDay), {
            songs: arrayUnion(...idsArr),
            lastUpdated: serverTimestampFn()
          }, { merge: true }).catch(() => {});
        }

        // ── Otorgar puntos al solicitante (+25 base, +40 extra si es VIP / Z0-VIP / Z0-Platino) ──
        if (u) {
          try { await ensureBadgeSetsFresh(); } catch (_) {}
          await ensureEconomyAuth();
          const resolvedPlay = await getCanonicalUserKey(u, u);
          const uKey = normalizeUserKeyText(resolvedPlay.userKey || u).replace(/^@/, '');
          const totalsRef = docFn(db, 'playedSongs', 'userTotals');
          await setDocFn(totalsRef, {
            lastUpdated: serverTimestampFn(),
            totals: { [uKey]: increment(1) },
            counts: { [todayKey]: { [uKey]: increment(1) } }
          }, { merge: true });

          const vipCandidates = [
            uKey,
            u,
            matchedData.userId,
            matchedData.displayName,
            resolvedPlay.displayName
          ].map((x) => normalizeUserKeyForBadges(x)).filter(Boolean);
          const badgeVal = String(matchedData.badge || '').trim().toLowerCase();
          const isVipSong =
            badgeVal === 'vip' ||
            badgeVal === 'z0-vip' ||
            badgeVal === 'z0-platino' ||
            vipCandidates.some((k) =>
              (badgeSets.vip && badgeSets.vip.has(k)) ||
              (badgeSets.z0Vip && badgeSets.z0Vip.has(k)) ||
              (badgeSets.z0Platinum && badgeSets.z0Platinum.has(k))
            );
          const songBasePts = 25;
          const songVipPts = isVipSong ? 40 : 0;
          const totalSongAward = songBasePts + songVipPts;

          const econDb = getEconomyDb();
          const statsRef = docFn(econDb, 'userStats', uKey);
          const songStatsPayload = {
            totalPoints: increment(totalSongAward),
            totalSongPoints: increment(songBasePts),
            lastEconomyActivityAt: serverTimestampFn(),
            lastUpdated: serverTimestampFn()
          };
          if (songVipPts > 0) {
            songStatsPayload.totalVipSongPoints = increment(songVipPts);
          }
          await setDoc(statsRef, songStatsPayload, { merge: true });
          pointsCmdRamCache.delete(uKey);
          knownUserPointsCache.delete(uKey);

          console.log(`💰 [Cider Backend] +${totalSongAward} pts${isVipSong ? ' (25 base + 40 VIP)' : ''} para @${uKey} por "${matchedData.cancion}"`);
        }
        } finally {
          inFlightCiderMatches.delete(matchedDoc);
        }

      } catch (err) {
        console.error("❌ [Cider Backend] Error procesando API:Playback:", err.message || err);
      }
    });

    // Inicializar conexión TikTok
    console.log(`🔌 Configurando conexión para @${TIKTOK_USERNAME}...`);
    
    if (config.sessionId) {
        console.log("🔑 Usando Session ID configurado.");
    } else {
        console.log("⚠️ No se ha configurado Session ID. Si falla la conexión (error 521), agrégalo en config.json");
    }

    tiktokConnectionOptions = buildTikTokConnectionOptions();
    tiktokLiveConnection = new WebcastPushConnection(TIKTOK_USERNAME, tiktokConnectionOptions);

    setupListeners();
    
    // Iniciar búsqueda
    connectToLive();
    
    // --- LISTENER DE NOTIFICACIONES PARA LA RULETA Y OTROS ---
    setupNotificationListener();

    // Sincronizar datos iniciales (Insignias y Alias)
    try {
        refreshBadgeSets().catch(e => console.warn('⚠️ Error en sincronización inicial:', e.message));
    } catch (_) {}
}

function setupNotificationListener() {
    if (!db) return;

    if (unsubOverlayConfig) { try { unsubOverlayConfig(); } catch (_) {} unsubOverlayConfig = null; }
    if (unsubRouletteLiveStatus) { try { unsubRouletteLiveStatus(); } catch (_) {} unsubRouletteLiveStatus = null; }
    if (unsubNotifications) { try { unsubNotifications(); } catch (_) {} unsubNotifications = null; }
    if (unsubSolicitudes) { try { unsubSolicitudes(); } catch (_) {} unsubSolicitudes = null; }
    
    console.log("👂 Iniciando listener de notificaciones de Firebase...");

    // Escuchar estado en vivo de visibilidad de la ruleta (sessionData/rouletteLive)
    // para que !zr ticket reaccione al instante (<100ms) si el streamer la activa u oculta desde cualquier panel.
    try {
        unsubRouletteLiveStatus = onSnapshot(docFn(db, 'sessionData', 'rouletteLive'), (docSnap) => {
            if (docSnap && typeof docSnap.exists === 'function' && docSnap.exists()) {
                const liveData = docSnap.data() || {};
                if (typeof liveData.overlayEnabled === 'boolean') {
                    _rouletteLiveRealtimeActive = liveData.overlayEnabled === true;
                    _rouletteActiveCache = { value: _rouletteLiveRealtimeActive, ts: Date.now() };
                }
                if (typeof liveData.roundId === 'string') {
                    const nextRoundId = liveData.roundId.trim();
                    if (nextRoundId && nextRoundId !== _rouletteLiveRoundId) {
                        _rouletteLiveRoundId = nextRoundId;
                        rouletteDeniedSpamMap.clear();
                        console.log(`🎡 Nueva ronda de ruleta detectada (${nextRoundId}) · límite de tickets reiniciado a 0/${MAX_ROULETTE_TICKETS_PER_ROUND}`);
                    }
                }
                if (typeof liveData.isSpinning === 'boolean') {
                    _rouletteLiveIsSpinning = liveData.isSpinning;
                }
                if (Number.isFinite(Number(liveData.spinStartedAtMs))) {
                    _rouletteLiveSpinStartedAtMs = Number(liveData.spinStartedAtMs);
                }
            } else {
                _rouletteLiveRealtimeActive = null;
                _rouletteLiveIsSpinning = false;
                _rouletteLiveSpinStartedAtMs = 0;
            }
        }, (err) => {
            console.warn("⚠️ No se pudo escuchar sessionData/rouletteLive:", err.message);
        });
    } catch (e) {
        console.warn("⚠️ Error configurando listener de sessionData/rouletteLive:", e.message);
    }

    // Escuchar la configuración dinámica de los overlays
    try {
        const { doc } = require('firebase/firestore');
        unsubOverlayConfig = onSnapshot(doc(db, 'systemConfig', 'overlayAlertsConfig'), (docSnap) => {
            if (docSnap.exists()) {
                console.log("📺 Configuración dinámica de overlays actualizada desde Firebase.");
                const prevRouletteEnabled = overlayAlertsConfig.rouletteOverlayEnabled;
                const nextOverlayData = docSnap.data() || {};
                overlayAlertsConfig = { ...overlayAlertsConfig, ...nextOverlayData };
                if (typeof nextOverlayData.rouletteOverlayEnabled === 'boolean' && nextOverlayData.rouletteOverlayEnabled !== prevRouletteEnabled) {
                    _rouletteActiveCache = { value: null, ts: 0 };
                }
                if (typeof nextOverlayData.mysteryCardCarryoverPot === 'number' && mysteryCardState.status === 'idle') {
                    mysteryCardState.carryoverPot = Math.max(0, Math.floor(nextOverlayData.mysteryCardCarryoverPot));
                    const mcCfg = getMysteryCardConfig();
                    mysteryCardState.currentPot = mcCfg.basePrize + (mcCfg.carryoverEnabled ? mysteryCardState.carryoverPot : 0);
                }
            }
        }, (err) => {
            console.warn("⚠️ No se pudo cargar la configuración de overlays desde Firebase:", err.message);
        });
    } catch(e) {
        console.warn("⚠️ Error configurando listener de overlays:", e.message);
    }

    const recentThreshold = new Date(Date.now() - 5 * 60 * 1000);
    const recentNotificationsQuery = query(
        collection(db, 'notifications'),
        where('timestamp', '>', recentThreshold),
        orderByFn('timestamp', 'desc'),
        limit(100)
    );
    const processedNotifIds = new Set();

    unsubNotifications = onSnapshot(recentNotificationsQuery, (snapshot) => {
        snapshot.docChanges().forEach((change) => {
            if (change.type === "added") {
                const notifId = change.doc.id;
                if (processedNotifIds.has(notifId)) return;
                processedNotifIds.add(notifId);
                if (processedNotifIds.size > 500) {
                    const first = processedNotifIds.values().next().value;
                    processedNotifIds.delete(first);
                }

                const data = change.doc.data();
                
                // Ignorar si es muy antigua (más de 30 segundos)
                const ts = data.timestamp ? data.timestamp.toDate() : new Date();
                const ageMs = Date.now() - ts.getTime();
                if (ageMs > 30000) return;

                console.log(`🔔 Notificación recibida: [${data.type}] ${data.message || ''}`);
                
                if (data.type === 'roulette_winner') {
                    console.log(`🏆 ¡Ganador de la ruleta detectado!: ${data.user}`);
                    // Aquí el bot podría enviar un mensaje al chat si tuviera esa capacidad.
                    // Por ahora, lo registramos y podríamos emitirlo por socket.io si hay un dashboard.
                    if (mockCiderIo) {
                        mockCiderIo.emit('roulette_winner', data);
                    }
                }
            }
        });
    }, (error) => {
        console.error("❌ Error en listener de notificaciones:", error);
    });

    // --- LISTENER DE SOLICITUDES EN FIRESTORE ---
    // Escucha nuevas peticiones para resolver metadatos y enviarlas a la cola de Cider
    try {
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);

        const solicitudesQuery = query(
            collection(db, 'solicitudes'),
            where('ts', '>=', startOfToday)
        );

        unsubSolicitudes = onSnapshot(solicitudesQuery, (snapshot) => {
            snapshot.docChanges().forEach(async (change) => {
                if (change.type === "added") {
                    const docId = change.doc.id;
                    const data = change.doc.data();
                    
                    const isPending = data.status === 'pending';
                    const alreadySent = data.ciderSent === true;

                    // Si ya procesamos un pedido con este mismo id en esta sesión, ignorar
                    const solicitudId = data.id || docId;
                    if (processedSolicitudIds.has(solicitudId) || processedSolicitudIds.has(docId)) {
                        console.log(`🔁 [Firestore Listener] Pedido duplicado ignorado (id="${solicitudId}", docId="${docId}")`);
                        return;
                    }

                    if (isPending && !alreadySent) {
                        markSolicitudProcessed(solicitudId);
                        if (docId !== solicitudId) markSolicitudProcessed(docId);
                        let appleMusicId = data.appleMusicId ? String(data.appleMusicId).trim() : '';
                        let songName = data.cancion ? String(data.cancion).trim() : '';
                        let artistName = data.artista ? String(data.artista).trim() : '';
                        let artworkUrl = data.cover ? String(data.cover).trim() : '';
                        let trackViewUrl = data.link ? String(data.link).trim() : '';

                        console.log(`📥 [Firestore Link] Nueva solicitud detectada: "${songName}" - "${artistName}" (ID Doc: ${docId})`);

                        // 1. Si no tiene ID de Apple Music, lo buscamos en iTunes
                        if (!appleMusicId) {
                            try {
                                const resolved = await resolveTrackFromQuery(`${songName} ${artistName}`.trim());
                                if (resolved && resolved.appleMusicId) {
                                    appleMusicId = resolved.appleMusicId;
                                    songName = resolved.songName || songName;
                                    artistName = resolved.artistName || artistName;
                                    artworkUrl = resolved.artworkUrl || artworkUrl;
                                    trackViewUrl = resolved.trackViewUrl || trackViewUrl;

                                    // Actualizar el documento en Firestore
                                    await updateDocFn(docFn(db, 'solicitudes', docId), {
                                        appleMusicId: appleMusicId,
                                        cover: artworkUrl,
                                        cancion: songName,
                                        artista: artistName
                                    });
                                    console.log(`✅ Metadatos e ID de Apple Music resueltos para "${songName}"`);
                                }
                            } catch (err) {
                                console.error(`❌ Error buscando en iTunes para "${songName}":`, err.message);
                            }
                        }

                        // 2. Si tenemos ID y Cider está conectado, enviar a la cola
                        if (appleMusicId) {
                            if (ciderSocket && ciderSocket.connected) {
                                try {
                                    ciderSocket.emit('safe_pre_add_queue', {
                                        artwork: { url: artworkUrl },
                                        name: songName,
                                        artistName: artistName,
                                        requester: data.displayName || data.usuario || 'Web Request',
                                        requesterId: data.userId || '',
                                        playParams: { id: String(appleMusicId) },
                                        url: trackViewUrl,
                                        next: true
                                    });
                                    ciderSocket.emit('playback:queue:add-next', { id: String(appleMusicId) });
                                    
                                    // Marcar como enviado en Firestore
                                    await updateDocFn(docFn(db, 'solicitudes', docId), {
                                        ciderSent: true
                                    });
                                    console.log(`🎧 Canción "${songName}" agregada exitosamente a la cola de Cider.`);
                                } catch (err) {
                                    console.error("❌ Error enviando canción a Cider:", err.message);
                                }
                            } else {
                                // Si Cider no está conectado, encolar localmente para reintento
                                enqueueCider({
                                    source: data.source || 'firestoreListener',
                                    user: data.usuario,
                                    userId: data.userId,
                                    query: `${songName} ${artistName}`,
                                    songName,
                                    artistName,
                                    artworkUrl,
                                    appleMusicId,
                                    trackViewUrl,
                                    queueSaved: true,
                                    docId: docId
                                });
                                console.warn(`⚠️ Cider desconectado. Encolando "${songName}" localmente.`);
                            }
                        }
                    }
                }
            });
        }, (err) => {
            console.warn("⚠️ Error en listener de solicitudes en tiempo real:", err.message);
        });
    } catch(e) {
        console.warn("⚠️ Error configurando listener de solicitudes:", e.message);
    }
}

startBot();

// Cache para evitar escrituras redundantes de foto de perfil en la misma sesión
const profilePicCache = new Set();
const userMetadataCache = new Map(); // userId -> { memberLevel, gifterLevel, isSubscriber, displayName, profilePic }

function extractUserLevels(data) {
    if (!data || typeof data !== 'object') {
        return { memberLevel: 0, gifterLevel: 0, isSubscriber: false, isFansClub: false };
    }
    let memberLevel = Math.max(
        Number(data._v2MemberLevel || 0) || 0,
        Number(data.teamMemberLevel || 0) || 0,
        Number(data.memberLevel || 0) || 0,
        Number((data.user && (data.user.teamMemberLevel || data.user.memberLevel)) || 0) || 0
    );
    let gifterLevel = Math.max(
        Number(data._v2GifterLevel || 0) || 0,
        Number(data.gifterLevel || 0) || 0,
        Number((data.user && data.user.payGrade) || 0) || 0
    );
    let isSubscriber = Boolean(data._v2IsSubscriber === true || data.isSubscriber === true || data.isSubscriberOfAnchor === true);
    let isFansClub = Boolean(data._v2IsFansClub === true || memberLevel > 0);

    if (data.user) {
        const rawMeta = extractRawV2UserMeta(data.user);
        if (rawMeta.memberLevel > memberLevel) memberLevel = rawMeta.memberLevel;
        if (rawMeta.gifterLevel > gifterLevel) gifterLevel = rawMeta.gifterLevel;
        if (rawMeta.isSubscriber) isSubscriber = true;
        if (rawMeta.isFansClub) isFansClub = true;
    }

    const badgeSources = [];
    if (Array.isArray(data.badges)) badgeSources.push(...data.badges);
    if (Array.isArray(data.userBadges)) badgeSources.push(...data.userBadges);
    if (data.user && Array.isArray(data.user.badges)) badgeSources.push(...data.user.badges);

    for (const badge of badgeSources) {
        if (!badge || typeof badge !== 'object') continue;
        const scene = Number(badge.badgeScene !== undefined ? badge.badgeScene : badge.badgeSceneType);
        const badgeNameStr = (badge.name || badge.label || badge.title || badge.badgeName || '').toLowerCase();
        const badgeLvl = parseBadgeNumericLevel(badge);

        if (scene === 4 || scene === 7 || badge.type === 'subscriber' || badgeNameStr.includes('subscriber') || badgeNameStr.includes('suscriptor')) {
            isSubscriber = true;
            if (badgeLvl > memberLevel) memberLevel = badgeLvl;
        }

        // 1. Club de Fans o Miembro (scene 10, type 'member', o nombre con 'fans'/'team'/'member')
        if (scene === 10 ||
            badge.type === 'member' ||
            badgeNameStr.includes('team') ||
            badgeNameStr.includes('fan') ||
            badgeNameStr.includes('member') ||
            (badge.displayType && badge.displayType === 10)
        ) {
            isFansClub = true;
            if (badgeLvl > memberLevel) memberLevel = badgeLvl;
        }

        // 2. Gifter Level (scene 8 o nombre con 'gifter')
        if (scene === 8 ||
            badge.type === 'gifter' ||
            badgeNameStr.includes('gift') ||
            badgeNameStr.includes('gifter')
        ) {
            if (badgeLvl > gifterLevel) gifterLevel = badgeLvl;
        }
    }

    if (memberLevel > 0) isFansClub = true;
    return { memberLevel, gifterLevel, isSubscriber, isFansClub };
}

function extractUserInfo(data) {
    if (!data) return { uniqueId: '', nickname: 'Usuario', profilePictureUrl: '' };
    const userObj = data.user || data.userDetails || data.sender || data.fromUser || {};
    
    const uniqueId = String(
        data.uniqueId || 
        userObj.uniqueId || 
        data.userId || 
        userObj.id || 
        userObj.userId || 
        data.secUid || 
        ''
    ).trim();
    
    const nickname = String(
        data.nickname || 
        userObj.nickname || 
        data.displayName || 
        userObj.displayName || 
        uniqueId || 
        'Usuario'
    ).trim();
    
    let profilePictureUrl = String(
        data.profilePictureUrl || 
        userObj.profilePictureUrl || 
        (data.userDetails && (data.userDetails.profilePictureUrl || (Array.isArray(data.userDetails.profilePictureUrls) && data.userDetails.profilePictureUrls[0]))) ||
        (userObj.avatarThumb && Array.isArray(userObj.avatarThumb.urlList) && userObj.avatarThumb.urlList[0]) ||
        (userObj.avatarMedium && Array.isArray(userObj.avatarMedium.urlList) && userObj.avatarMedium.urlList[0]) ||
        (userObj.avatarLarge && Array.isArray(userObj.avatarLarge.urlList) && userObj.avatarLarge.urlList[0]) ||
        (Array.isArray(data.profilePictureUrls) && data.profilePictureUrls[0]) ||
        ''
    ).trim();
    
    return { uniqueId, nickname, profilePictureUrl };
}

async function updateUserProfilePic(userId, displayName, url, extraFields = {}) {
    if (!db) return;
    
    const fields = { ...extraFields };
    // Si es suscriptor, asegurar que su memberLevel sea al menos 1, pero sin sobreescribir con 1 si no viene en extraFields
    if (fields.isSubscriber === true) {
        if (fields.memberLevel !== undefined) {
            fields.memberLevel = Math.max(fields.memberLevel, 1);
        }
    }
    
    const cached = userMetadataCache.get(userId);
    // Nunca degradar en memoria un memberLevel o gifterLevel ya conocido
    if (fields.memberLevel !== undefined && cached && Number(cached.memberLevel || 0) > fields.memberLevel) {
        fields.memberLevel = Number(cached.memberLevel || 0);
    }
    if (fields.gifterLevel !== undefined && cached && Number(cached.gifterLevel || 0) > fields.gifterLevel) {
        fields.gifterLevel = Number(cached.gifterLevel || 0);
    }

    const hasMlChanged = fields.memberLevel !== undefined && (!cached || cached.memberLevel !== fields.memberLevel);
    const hasGlChanged = fields.gifterLevel !== undefined && (!cached || cached.gifterLevel !== fields.gifterLevel);
    const hasSubChanged = fields.isSubscriber !== undefined && (!cached || cached.isSubscriber !== fields.isSubscriber);
    const hasPaidSubChanged = fields.isPaidSubscriber === true && (!cached || cached.isPaidSubscriber !== true);
    const hasFansChanged = fields.isFansClub === true && (!cached || cached.isFansClub !== true);
    const hasNameChanged = !cached || cached.displayName !== displayName;
    const hasPicChanged = url && (!cached || cached.profilePic !== url);
    
    // Si nada relevante ha cambiado y el usuario ya está cacheado, evitar escritura
    if (cached && !hasMlChanged && !hasGlChanged && !hasSubChanged && !hasPaidSubChanged && !hasFansChanged && !hasNameChanged && !hasPicChanged) {
        return;
    }
    
    try {
        const { doc, setDoc, serverTimestamp } = require('firebase/firestore');
        await ensureEconomyAuth();
        const resolved = await getCanonicalUserKey(userId, displayName);
        const key = resolved.userKey || userId;
        
        const econDb = getEconomyDb();
        const userRef = doc(econDb, 'userStats', key);
        const isGamingOrigin = isGamingEconomyOrigin();

        // Si vamos a escribir memberLevel o gifterLevel y aún no tenemos caché de este usuario,
        // consultar Firestore una sola vez para JAMÁS degradar un nivel más alto guardado previamente.
        if (!cached && (fields.memberLevel !== undefined || fields.gifterLevel !== undefined)) {
            try {
                const existingSnap = await getDocFn(userRef);
                if (existingSnap && typeof existingSnap.exists === 'function' && existingSnap.exists()) {
                    const existingData = existingSnap.data() || {};
                    const dbMl = Number(isGamingOrigin ? (existingData.gamezMemberLevel || 0) : (existingData.memberLevel || 0));
                    const dbGl = Number(existingData.gifterLevel || 0);
                    if (fields.memberLevel !== undefined && dbMl > fields.memberLevel) {
                        fields.memberLevel = dbMl;
                    }
                    if (fields.gifterLevel !== undefined && dbGl > fields.gifterLevel) {
                        fields.gifterLevel = dbGl;
                    }
                    if (isGamingOrigin ? existingData.gamezIsSubscriber === true : existingData.isSubscriber === true) {
                        fields.isSubscriber = true;
                    }
                }
            } catch (_) {}
        }

        // En Game Z, aislar campos de membresía bajo prefijo gamez* para NO mezclarlos con el Hall of Fame de Música
        const dbFields = { ...fields };
        if (isGamingOrigin) {
            if (dbFields.memberLevel !== undefined) { dbFields.gamezMemberLevel = dbFields.memberLevel; delete dbFields.memberLevel; }
            if (dbFields.isSubscriber !== undefined) { dbFields.gamezIsSubscriber = dbFields.isSubscriber; delete dbFields.isSubscriber; }
            if (dbFields.isPaidSubscriber !== undefined) { dbFields.gamezIsPaidSubscriber = dbFields.isPaidSubscriber; delete dbFields.isPaidSubscriber; }
            if (dbFields.isSuperFan !== undefined) { dbFields.gamezIsSuperFan = dbFields.isSuperFan; delete dbFields.isSuperFan; }
            if (dbFields.isFansClub !== undefined) { dbFields.gamezIsFansClub = dbFields.isFansClub; delete dbFields.isFansClub; }
        }

        const updateData = {
            lastSeen: serverTimestamp(),
            displayName: displayName,
            ...dbFields
        };
        
        if (url) {
            updateData.profilePic = url;
            if (profilePicCache.size >= 5000) {
                const firstKey = profilePicCache.values().next().value;
                profilePicCache.delete(firstKey);
            }
            profilePicCache.add(userId);
        }
        
        await setDoc(userRef, updateData, { merge: true });
        
        // Actualizar cache local (con límite FIFO de 5000 usuarios)
        const nextCacheEntry = {
            memberLevel: Math.max(Number(fields.memberLevel || 0), Number(cached?.memberLevel || 0)),
            gifterLevel: Math.max(Number(fields.gifterLevel || 0), Number(cached?.gifterLevel || 0)),
            isSubscriber: Boolean(fields.isSubscriber || cached?.isSubscriber),
            isPaidSubscriber: Boolean(fields.isPaidSubscriber || cached?.isPaidSubscriber),
            isSuperFan: Boolean(fields.isSuperFan || cached?.isSuperFan),
            isFansClub: Boolean(fields.isFansClub || cached?.isFansClub),
            displayName: displayName,
            profilePic: url || cached?.profilePic || ''
        };
        if (userMetadataCache.size >= 5000 && !userMetadataCache.has(userId)) {
            const firstKey = userMetadataCache.keys().next().value;
            userMetadataCache.delete(firstKey);
        }
        userMetadataCache.set(userId, nextCacheEntry);
        if (key !== userId) {
            userMetadataCache.set(key, nextCacheEntry);
        }
        
        console.log(`👤 Metadatos y nivel de miembro actualizados en DB para @${userId} (memberLevel: ${nextCacheEntry.memberLevel || 0})`);
    } catch (e) {
        console.error(`Error actualizando metadatos de ${displayName}:`, e);
    }
}

async function mergeTwoUsers(sourceKey, targetKey) {
    const econDb = getEconomyDb();
    if (!econDb) return;
    await ensureEconomyAuth();
    const cleanSource = normalizeUserKeyText(sourceKey).replace(/^@/, '');
    const cleanTarget = normalizeUserKeyText(targetKey).replace(/^@/, '');
    // SEGURIDAD CRÍTICA: nunca fusionar ni borrar un documento consigo mismo
    if (!cleanSource || !cleanTarget || cleanSource === cleanTarget) return;
    try {
        const srcRef = doc(econDb, 'userStats', cleanSource);
        const tgtRef = doc(econDb, 'userStats', cleanTarget);
        
        const srcSnap = await getDoc(srcRef);
        if (!srcSnap.exists()) {
            invalidateUserEconomyCaches(cleanSource, cleanTarget);
            return;
        }
        
        const srcData = srcSnap.data() || {};
        const tgtSnap = await getDoc(tgtRef);
        
        const srcLikes = Number(srcData.totalLikes || 0);
        const srcLikesPts = Number(srcData.totalLikesPoints || 0);
        const srcCoins = Number(srcData.totalCoinsDonated || 0);
        const srcGiftPts = Number(srcData.totalGiftPoints || 0);
        const srcPoints = Number(srcData.totalPoints || 0);
        const srcCheckInPts = Number(srcData.totalCheckInPoints || 0);
        const srcManualAdj = Number(srcData.totalManualAdjustment || 0);
        const srcTtsSpent = Number(srcData.totalTtsSpent || 0);
        const srcQuiereCount = Number(srcData.quiereCount || 0);
        const srcQuiereCoins = Number(srcData.totalQuiereCoins || 0);
        const srcGamezLikes = Number(srcData.gamezLikes || 0);
        const srcGamezCoins = Number(srcData.gamezCoinsDonated || 0);
        const srcGamezQuiereCount = Number(srcData.gamezQuiereCount || 0);
        const srcGamezQuiereCoins = Number(srcData.gamezQuiereCoins || 0);
        const srcGamezLikesPts = Number(srcData.gamezLikesPoints || 0);
        const srcGamezGiftPts = Number(srcData.gamezGiftPoints || 0);
        const srcGamezPtsNet = Number(srcData.gamezPointsNet || 0);
        const srcSessionLikes = Number(srcData.sessionLikes || 0);
        const srcLudoSpins = Number(srcData.totalLudoSpins || 0);
        const srcLudoBet = Number(srcData.totalLudoBet || 0);
        const srcLudoPayout = Number(srcData.totalLudoPayout || 0);
        const srcLudoNet = Number(srcData.totalLudoNet || 0);
        const srcRecentLudo = Array.isArray(srcData.recentLudoSpins) ? srcData.recentLudoSpins : [];
        const srcCardPlays = Number(srcData.totalCardPlays || 0);
        const srcCardSpent = Number(srcData.totalCardSpent || 0);
        const srcCardWon = Number(srcData.totalCardWon || 0);
        const srcCardNet = Number(srcData.totalCardNet || 0);
        const srcCardWins = Number(srcData.totalCardWins || 0);
        const srcRecentCard = Array.isArray(srcData.recentCardPlays) ? srcData.recentCardPlays : [];
        
        if (tgtSnap.exists()) {
            const tgtData = tgtSnap.data() || {};
            
            // Combinar todos los campos del destino con el origen
            const updateData = {
                ...tgtData,
                tiktokId: srcData.tiktokId || tgtData.tiktokId || cleanSource,
                displayName: tgtData.displayName || srcData.displayName || cleanTarget,
                lastSeen: serverTimestamp()
            };
            
            if (srcData.profilePic && (!tgtData.profilePic || tgtData.profilePic.includes('broken') || tgtData.profilePic.includes('avatar'))) {
                updateData.profilePic = srcData.profilePic;
            }
            
            if (srcData.isSubscriber === true || tgtData.isSubscriber === true) {
                updateData.isSubscriber = true;
            }
            if (srcData.isPaidSubscriber === true || tgtData.isPaidSubscriber === true) {
                updateData.isPaidSubscriber = true;
                updateData.isSuperFan = true;
            }
            if (srcData.isSuperFan === true || tgtData.isSuperFan === true) {
                updateData.isSuperFan = true;
            }
            if (srcData.isFansClub === true || tgtData.isFansClub === true) {
                updateData.isFansClub = true;
            }
            if (srcData.gamezIsSubscriber === true || tgtData.gamezIsSubscriber === true) {
                updateData.gamezIsSubscriber = true;
            }
            if (srcData.gamezIsPaidSubscriber === true || tgtData.gamezIsPaidSubscriber === true) {
                updateData.gamezIsPaidSubscriber = true;
                updateData.gamezIsSuperFan = true;
            }
            if (srcData.gamezIsSuperFan === true || tgtData.gamezIsSuperFan === true) {
                updateData.gamezIsSuperFan = true;
            }
            if (srcData.gamezIsFansClub === true || tgtData.gamezIsFansClub === true) {
                updateData.gamezIsFansClub = true;
            }
            
            updateData.memberLevel = Math.max(Number(srcData.memberLevel || 0), Number(tgtData.memberLevel || 0));
            const mergedGamezMl = Math.max(Number(srcData.gamezMemberLevel || 0), Number(tgtData.gamezMemberLevel || 0));
            if (mergedGamezMl > 0) updateData.gamezMemberLevel = mergedGamezMl;
            updateData.gifterLevel = Math.max(Number(srcData.gifterLevel || 0), Number(tgtData.gifterLevel || 0));
            updateData.bestStreak = Math.max(Number(srcData.bestStreak || 0), Number(tgtData.bestStreak || 0));
            
            // Conservar lista de aliases conocidos en el documento principal
            const mergedAliases = new Set([
                ...(Array.isArray(tgtData.aliases) ? tgtData.aliases : []),
                ...(Array.isArray(srcData.aliases) ? srcData.aliases : []),
                cleanSource
            ].map(a => normalizeUserKeyText(a).replace(/^@/, '')).filter(a => a && a !== cleanTarget));
            if (mergedAliases.size > 0) {
                updateData.aliases = Array.from(mergedAliases);
            }

            // Fusionar cooldowns de recompensas (conservar fecha más reciente por recompensa)
            const mergedRedeemedAt = { ...(tgtData.lastRedeemedAt || {}) };
            if (srcData.lastRedeemedAt && typeof srcData.lastRedeemedAt === 'object') {
                for (const [rid, tsStr] of Object.entries(srcData.lastRedeemedAt)) {
                    if (!tsStr) continue;
                    const prevMs = mergedRedeemedAt[rid] ? new Date(mergedRedeemedAt[rid]).getTime() : 0;
                    const nextMs = new Date(tsStr).getTime();
                    if (!prevMs || (Number.isFinite(nextMs) && nextMs > prevMs)) {
                        mergedRedeemedAt[rid] = tsStr;
                    }
                }
            }
            if (Object.keys(mergedRedeemedAt).length > 0) updateData.lastRedeemedAt = mergedRedeemedAt;
            const mergedRedeemedSess = { ...(srcData.lastRedeemedSessionId || {}), ...(tgtData.lastRedeemedSessionId || {}) };
            if (Object.keys(mergedRedeemedSess).length > 0) updateData.lastRedeemedSessionId = mergedRedeemedSess;
            
            // Fusión aditiva: Sumar los valores acumulados en lugar de tomar el máximo,
            // respetando los valores manuales en la cuenta destino y agregando los nuevos automáticos.
            updateData.quiereCount = Number(tgtData.quiereCount || 0) + srcQuiereCount;
            updateData.totalQuiereCoins = Number(tgtData.totalQuiereCoins || 0) + srcQuiereCoins;
            if (srcGamezLikes > 0 || Number(tgtData.gamezLikes || 0) > 0) updateData.gamezLikes = Number(tgtData.gamezLikes || 0) + srcGamezLikes;
            if (srcGamezCoins > 0 || Number(tgtData.gamezCoinsDonated || 0) > 0) updateData.gamezCoinsDonated = Number(tgtData.gamezCoinsDonated || 0) + srcGamezCoins;
            if (srcGamezQuiereCount > 0 || Number(tgtData.gamezQuiereCount || 0) > 0) updateData.gamezQuiereCount = Number(tgtData.gamezQuiereCount || 0) + srcGamezQuiereCount;
            if (srcGamezQuiereCoins > 0 || Number(tgtData.gamezQuiereCoins || 0) > 0) updateData.gamezQuiereCoins = Number(tgtData.gamezQuiereCoins || 0) + srcGamezQuiereCoins;
            if (srcGamezLikesPts > 0 || Number(tgtData.gamezLikesPoints || 0) > 0) updateData.gamezLikesPoints = Number(tgtData.gamezLikesPoints || 0) + srcGamezLikesPts;
            if (srcGamezGiftPts > 0 || Number(tgtData.gamezGiftPoints || 0) > 0) updateData.gamezGiftPoints = Number(tgtData.gamezGiftPoints || 0) + srcGamezGiftPts;
            if (srcGamezPtsNet !== 0 || Number(tgtData.gamezPointsNet || 0) !== 0) updateData.gamezPointsNet = Number(tgtData.gamezPointsNet || 0) + srcGamezPtsNet;
            updateData.totalCoinsDonated = Number(tgtData.totalCoinsDonated || 0) + srcCoins;
            updateData.totalGiftPoints = Number(tgtData.totalGiftPoints || 0) + srcGiftPts;
            updateData.totalLikes = Number(tgtData.totalLikes || 0) + srcLikes;
            updateData.totalLikesPoints = Number(tgtData.totalLikesPoints || 0) + srcLikesPts;
            updateData.totalCheckInPoints = Number(tgtData.totalCheckInPoints || 0) + srcCheckInPts;
            updateData.totalManualAdjustment = Number(tgtData.totalManualAdjustment || 0) + srcManualAdj;
            updateData.totalTtsSpent = Number(tgtData.totalTtsSpent || 0) + srcTtsSpent;
            // Si el documento origen era un espejo de totalPoints del destino (creado por !ludo/!card/!ticket o canje), NO sumar doble
            const isMirroredFromTarget = String(srcData._pointsMirroredFrom || '').trim().replace(/^@/, '').toLowerCase() === cleanTarget;
            updateData.totalPoints = isMirroredFromTarget
                ? Math.max(0, Number(tgtData.totalPoints || 0))
                : Math.max(0, Number(tgtData.totalPoints || 0) + srcPoints);
            if (Number(srcData.giftCoinRemainder || 0) > 0 || Number(tgtData.giftCoinRemainder || 0) > 0) {
                updateData.giftCoinRemainder = Math.max(0, Math.floor(Number(tgtData.giftCoinRemainder || 0)) + Math.floor(Number(srcData.giftCoinRemainder || 0)));
            }
            if (Number(srcData.likePointsRemainder || 0) > 0 || Number(tgtData.likePointsRemainder || 0) > 0) {
                updateData.likePointsRemainder = Math.max(0, Math.floor(Number(tgtData.likePointsRemainder || 0)) + Math.floor(Number(srcData.likePointsRemainder || 0)));
            }
            if (srcData.creditedBonuses || tgtData.creditedBonuses) {
                const sc = srcData.creditedBonuses || {};
                const tc = tgtData.creditedBonuses || {};
                updateData.creditedBonuses = {
                    achievements: Math.max(Number(tc.achievements || 0), Number(sc.achievements || 0)),
                    dailyBonus: Math.max(Number(tc.dailyBonus || 0), Number(sc.dailyBonus || 0)),
                    streakBonus: Math.max(Number(tc.streakBonus || 0), Number(sc.streakBonus || 0)),
                    top1Bonus: Math.max(Number(tc.top1Bonus || 0), Number(sc.top1Bonus || 0)),
                    vipBonusBaseline: Math.max(Number(tc.vipBonusBaseline || 0), Number(sc.vipBonusBaseline || 0)),
                    updatedAt: serverTimestamp()
                };
            }
            updateData.sessionLikes = Number(tgtData.sessionLikes || 0) + srcSessionLikes;
            updateData.totalLudoSpins = Number(tgtData.totalLudoSpins || 0) + srcLudoSpins;
            updateData.totalLudoBet = Number(tgtData.totalLudoBet || 0) + srcLudoBet;
            updateData.totalLudoPayout = Number(tgtData.totalLudoPayout || 0) + srcLudoPayout;
            updateData.totalLudoNet = Number(tgtData.totalLudoNet || 0) + srcLudoNet;
            const tgtRecentLudo = Array.isArray(tgtData.recentLudoSpins) ? tgtData.recentLudoSpins : [];
            if (srcRecentLudo.length > 0 || tgtRecentLudo.length > 0) {
                const seenSpinIds = new Set();
                updateData.recentLudoSpins = [...tgtRecentLudo, ...srcRecentLudo]
                    .filter(item => {
                        if (!item || typeof item !== 'object') return false;
                        const k = item.id || `${item.ts || 0}_${item.bet || 0}_${item.payout || 0}`;
                        if (seenSpinIds.has(k)) return false;
                        seenSpinIds.add(k);
                        return true;
                    })
                    .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))
                    .slice(0, 30);
            }
            updateData.totalCardPlays = Number(tgtData.totalCardPlays || 0) + srcCardPlays;
            updateData.totalCardSpent = Number(tgtData.totalCardSpent || 0) + srcCardSpent;
            updateData.totalCardWon = Number(tgtData.totalCardWon || 0) + srcCardWon;
            updateData.totalCardNet = Number(tgtData.totalCardNet || 0) + srcCardNet;
            updateData.totalCardWins = Number(tgtData.totalCardWins || 0) + srcCardWins;
            const tgtRecentCard = Array.isArray(tgtData.recentCardPlays) ? tgtData.recentCardPlays : [];
            if (srcRecentCard.length > 0 || tgtRecentCard.length > 0) {
                const seenCardIds = new Set();
                updateData.recentCardPlays = [...tgtRecentCard, ...srcRecentCard]
                    .filter(item => {
                        if (!item || typeof item !== 'object') return false;
                        const k = item.id || `${item.ts || 0}_${item.guess || 0}_${item.cost || 0}`;
                        if (seenCardIds.has(k)) return false;
                        seenCardIds.add(k);
                        return true;
                    })
                    .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))
                    .slice(0, 30);
            }
            
            // Fusionar objeto gamification
            if (srcData.gamification || tgtData.gamification) {
                const srcG = srcData.gamification || {};
                const tgtG = tgtData.gamification || {};
                const srcGStats = srcG.stats || {};
                const tgtGStats = tgtG.stats || {};
                
                updateData.gamification = {
                    ...tgtG,
                    points: Number(tgtG.points || 0) + Number(srcG.points || 0),
                    xp: Number(tgtG.xp || 0) + Number(srcG.xp || 0),
                    level: Math.max(Number(tgtG.level || 1), Number(srcG.level || 1)),
                    stats: {
                        ...tgtGStats,
                        totalSongs: Number(tgtGStats.totalSongs || 0) + Number(srcGStats.totalSongs || 0),
                        totalPlayedSongs: Number(tgtGStats.totalPlayedSongs || 0) + Number(srcGStats.totalPlayedSongs || 0),
                        uniqueArtists: Math.max(Number(tgtGStats.uniqueArtists || 0), Number(srcGStats.uniqueArtists || 0)),
                        activeDays: Math.max(Number(tgtGStats.activeDays || 0), Number(srcGStats.activeDays || 0))
                    }
                };
            }
            
            console.log(`[AUTO-MERGE] Fusionando estadísticas: @${cleanSource} -> @${cleanTarget} (Puntos: +${srcPoints}, CardNet: +${srcCardNet}, LudoNet: +${srcLudoNet}, Quiéreme: +${srcQuiereCount})`);
            await setDoc(tgtRef, updateData, { merge: true });
        } else {
            // Si el destino no existe, renombramos/movemos
            const updateData = {
                ...srcData,
                tiktokId: srcData.tiktokId || cleanSource,
                displayName: srcData.displayName || cleanTarget,
                aliases: Array.from(new Set([...(Array.isArray(srcData.aliases) ? srcData.aliases : []), cleanSource].filter(a => a && a !== cleanTarget))),
                lastSeen: serverTimestamp()
            };
            console.log(`[AUTO-MERGE] Creando y migrando a destino: @${cleanSource} -> @${cleanTarget}`);
            await setDoc(tgtRef, updateData);
        }
        
        await deleteDoc(srcRef);
        invalidateUserEconomyCaches(cleanSource, cleanTarget);
        console.log(`[AUTO-MERGE] Documento temporal @${cleanSource} eliminado y cachés refrescadas.`);
    } catch (e) {
        console.error(`[AUTO-MERGE] Error fusionando @${cleanSource} -> @${cleanTarget}:`, e);
    }
}

// Configurar Listeners
function setupListeners() {
    tiktokLiveConnection.removeAllListeners();

    async function handleSubscription(data) {
        const { uniqueId: uid, nickname: displayName, profilePictureUrl: profilePic } = extractUserInfo(data);
        if (!uid) return;
        
        // Marcar presencia activa en el live
        markUserPresent(uid);
        
        const { memberLevel: parsedMemberLevel, gifterLevel: parsedGifterLevel } = extractUserLevels(data);
        const subLevel = parsedMemberLevel || Number(data.subMonth || 0);
        console.log(`⭐ @${uid} se suscribió! (nivel: ${subLevel || '—'})`);

        // ── Guardar membresía en userStats (siempre, aunque la alerta visual esté desactivada) ──
        if (db) {
            try {
                const { doc, setDoc, serverTimestamp: sts } = require('firebase/firestore');
                const resolved = await getCanonicalUserKey(uid, displayName);
                const key = resolved.userKey || uid;
                const econDb = getEconomyDb();
                const userRef = doc(econDb, 'userStats', key);
                const isGamingOrigin = isGamingEconomyOrigin();
                const cached = userMetadataCache.get(key) || userMetadataCache.get(uid);
                let existingLvl = Number(cached?.memberLevel || 0);
                if (existingLvl === 0) {
                    try {
                        const existingSnap = await getDocFn(userRef);
                        if (existingSnap && typeof existingSnap.exists === 'function' && existingSnap.exists()) {
                            const exData = existingSnap.data() || {};
                            existingLvl = Number(isGamingOrigin ? (exData.gamezMemberLevel || 0) : (exData.memberLevel || 0));
                        }
                    } catch (_) {}
                }
                const nextMemberLevel = Math.max(subLevel || 0, existingLvl, 1);
                const memberData = isGamingOrigin
                    ? {
                        gamezIsSubscriber: true,
                        gamezIsPaidSubscriber: true,
                        gamezIsSuperFan: true,
                        lastSeen: sts(),
                        displayName,
                        gamezMemberLevel: nextMemberLevel
                    }
                    : {
                        isSubscriber: true,
                        isPaidSubscriber: true,
                        isSuperFan: true,
                        lastSeen: sts(),
                        displayName,
                        memberLevel: nextMemberLevel
                    };
                if (parsedGifterLevel > 0) memberData.gifterLevel = parsedGifterLevel;
                if (profilePic) memberData.profilePic = profilePic;
                await setDoc(userRef, memberData, { merge: true });
                await grantSuperFanFromTikTok(uid, displayName);

                userMetadataCache.set(key, {
                    memberLevel: nextMemberLevel,
                    gifterLevel: Math.max(parsedGifterLevel || 0, Number(cached?.gifterLevel || 0)),
                    isSubscriber: true,
                    isPaidSubscriber: true,
                    isSuperFan: true,
                    displayName,
                    profilePic: profilePic || cached?.profilePic || ''
                });

                console.log(`💾 Suscripción SuperFan real guardada para @${uid} (${isGamingOrigin ? 'Game Z' : 'Música'} | memberLevel: ${nextMemberLevel})`);
            } catch (e) {
                console.error('Error guardando membresía en userStats:', e);
            }
        }

        if (overlayAlertsConfig.enableSubscribeAlert === false) return;

        // ─── TIMER EXTENSION: suscripción ───
        if (timerState.state === 'running' && timerState.endsAt && Number(timerState.secondsPerSubscribe) > 0) {
            let secondsToAdd = Number(timerState.secondsPerSubscribe);
            if (timerState.multiplierEnabled && Number(timerState.multiplierValue) > 0) {
                secondsToAdd *= Number(timerState.multiplierValue);
            }
            const msToAdd = Math.round(secondsToAdd * 1000);
            timerState.endsAt += msToAdd;
            console.log(`⏱️ Timer extendido +${secondsToAdd.toFixed(2)}s por suscripción de @${uid}`);
            saveTimerToFirestore().catch(() => {});
        }

        if (db) {
            try {
                let msgTemplate = String(overlayAlertsConfig.subsAlertMsg || "¡gracias por suscribirte al canal! ⭐");
                let customMsg = msgTemplate.replace(/{user}/g, displayName);

                await addDoc(collection(db, 'notifications'), {
                    type: 'subscribe',
                    user: displayName,
                    uniqueId: uid,
                    profilePic: profilePic || '',
                    message: customMsg,
                    memberLevel: subLevel || null,
                    timestamp: serverTimestamp()
                });
            } catch (e) {
                console.error('Error guardando notificación de sub en Firestore:', e);
            }
        }
    }
    
    // Debug: Log de conexión exitosa
    tiktokLiveConnection.on('connected', async (state) => {
        consecutiveReconnectFailures = 0;
        markTikTokEvent('connected');
        const incomingRoomId = state && state.roomId ? String(state.roomId).trim() : '';
        console.log(`🟢 Conectado exitosamente (Room ID: ${incomingRoomId || 'desconocido'})`);

        // Bloquear flushes/escrituras mientras restauramos el estado para evitar sobrescribir Firestore con 0
        isRecoveringSession = true;
        if (incomingRoomId) {
            activeLiveRoomId = incomingRoomId;
        }

        // Capturar deltas que pudieran haber llegado en los milisegundos previos a terminar la recuperación
        const earlyLikes = new Map(sessionLikes);
        const earlyLikerDetails = new Map(sessionLikerDetails);
        const earlyDonations = new Map(sessionDonations);
        const earlyGifterDetails = new Map(sessionGifterDetails);

        try {
            const localState = loadLocalLiveSessionState();
            const localRoomId = localState && localState.roomId ? String(localState.roomId).trim() : '';

            let statusRoomId = '';
            let generalSnapData = null;
            let likersSnapData = null;
            let giftersSnapData = null;
            let firestoreReadFailed = false;

            try {
                const [statusSnap, generalSnap, likersSnap, giftersSnap] = await Promise.all([
                    getDocFn(docFn(db, 'system', 'status')),
                    getDocFn(docFn(db, 'globalStats', 'general')),
                    getDocFn(docFn(db, 'globalStats', 'topLikers')),
                    getDocFn(docFn(db, 'globalStats', 'topGifters'))
                ]);
                if (statusSnap.exists()) statusRoomId = String(statusSnap.data().roomId || '').trim();
                if (generalSnap.exists()) generalSnapData = generalSnap.data() || {};
                if (likersSnap.exists()) likersSnapData = likersSnap.data() || {};
                if (giftersSnap.exists()) giftersSnapData = giftersSnap.data() || {};
            } catch (e) {
                firestoreReadFailed = true;
                trackFirestoreError(e);
                console.error('⚠️ Error al leer estado previo de Firestore al reconectar:', e);
            }

            const generalRoomId = generalSnapData && generalSnapData.roomId ? String(generalSnapData.roomId).trim() : '';
            const likersRoomId = likersSnapData && likersSnapData.roomId ? String(likersSnapData.roomId).trim() : '';
            const knownPrevRooms = [localRoomId, statusRoomId, likersRoomId, generalRoomId].filter(Boolean);
            const previousRoomId = knownPrevRooms[0] || '';

            const isSameRoom = Boolean(
                incomingRoomId && (
                    knownPrevRooms.includes(incomingRoomId) ||
                    (firestoreReadFailed && !localRoomId)
                )
            );

            if (isSameRoom) {
                console.log(`🟢 Reconexión en el mismo live (${incomingRoomId}). Recuperando likes y rankings de la sesión sin reiniciar...`);

                // 0. Restaurar primero desde caché local de sesión (conserva TODOS los usuarios, no solo el Top 20)
                if (localState && localRoomId === incomingRoomId) {
                    botHealthTelemetry.blackBoxRecovered = true;
                    if (Number.isFinite(Number(localState.likesGoalStartOffset))) {
                        likesGoalStartOffset = Math.max(0, Number(localState.likesGoalStartOffset));
                    }
                    if (Number.isFinite(Number(localState.streamTotalLikesCounter))) {
                        streamTotalLikesCounter = Math.max(streamTotalLikesCounter, Number(localState.streamTotalLikesCounter));
                        lastKnownTotalLikeCount = Math.max(lastKnownTotalLikeCount, streamTotalLikesCounter);
                    }
                    if (Number.isFinite(Number(localState.sessionTotalCoins))) {
                        sessionTotalCoins = Math.max(sessionTotalCoins, Number(localState.sessionTotalCoins));
                    }
                    if (Array.isArray(localState.sessionLikes)) {
                        for (const [uid, amt] of localState.sessionLikes) {
                            const n = Number(amt);
                            if (uid && Number.isFinite(n) && n > 0) {
                                sessionLikes.set(uid, Math.max(sessionLikes.get(uid) || 0, n));
                                lastLikeCountMap.set(uid, Math.max(lastLikeCountMap.get(uid) || 0, n));
                                markUserPresent(uid);
                            }
                        }
                    }
                    if (Array.isArray(localState.sessionLikerDetails)) {
                        for (const [uid, det] of localState.sessionLikerDetails) {
                            if (uid && det) sessionLikerDetails.set(uid, det);
                        }
                    }
                    if (Array.isArray(localState.sessionDonations)) {
                        for (const [uid, amt] of localState.sessionDonations) {
                            const n = Number(amt);
                            if (uid && Number.isFinite(n) && n > 0) {
                                sessionDonations.set(uid, Math.max(sessionDonations.get(uid) || 0, n));
                                markUserPresent(uid);
                            }
                        }
                    }
                    if (Array.isArray(localState.sessionGifterDetails)) {
                        for (const [uid, det] of localState.sessionGifterDetails) {
                            if (uid && det) sessionGifterDetails.set(uid, det);
                        }
                    }
                    if (Array.isArray(localState.sessionFollows)) {
                        for (const [uid, cnt] of localState.sessionFollows) {
                            if (uid) sessionFollows.set(uid, Number(cnt) || 1);
                        }
                    }
                    if (Array.isArray(localState.sessionShares)) {
                        for (const [uid, cnt] of localState.sessionShares) {
                            if (uid) sessionShares.set(uid, Number(cnt) || 1);
                        }
                    }
                    console.log(`💾 Estado local recuperado para live ${incomingRoomId}: ${sessionLikes.size} likers, ${streamTotalLikesCounter} likes totales, offset=${likesGoalStartOffset}.`);
                }

                // 1. Mezclar con globalStats/general de Firestore
                if (generalSnapData) {
                    if (generalSnapData.likesGoalStartOffset !== undefined && generalSnapData.likesGoalStartOffset !== null) {
                        const val = Number(generalSnapData.likesGoalStartOffset);
                        if (Number.isFinite(val) && val >= 0) {
                            likesGoalStartOffset = val;
                        }
                    } else if (likesGoalStartOffset === null || likesGoalStartOffset === undefined) {
                        likesGoalStartOffset = 0;
                    }
                    const genStreamLikes = Number(generalSnapData.streamTotalLikes || 0);
                    if (Number.isFinite(genStreamLikes) && genStreamLikes > streamTotalLikesCounter) {
                        streamTotalLikesCounter = genStreamLikes;
                        lastKnownTotalLikeCount = Math.max(lastKnownTotalLikeCount, genStreamLikes);
                    }
                    if (generalSnapData.sessionCoins !== undefined && generalSnapData.sessionCoins !== null) {
                        const cVal = Number(generalSnapData.sessionCoins);
                        if (Number.isFinite(cVal) && cVal > sessionTotalCoins) {
                            sessionTotalCoins = cVal;
                        }
                    }
                }

                // 2. Mezclar Top Likers de Firestore (preservando el máximo por usuario)
                if (likersSnapData) {
                    const list = (!likersSnapData.testAudit && Array.isArray(likersSnapData.list)) ? likersSnapData.list : [];
                    const fsStreamLikes = Number(likersSnapData.streamTotalLikes || 0);
                    if (Number.isFinite(fsStreamLikes) && fsStreamLikes > streamTotalLikesCounter) {
                        streamTotalLikesCounter = fsStreamLikes;
                        lastKnownTotalLikeCount = Math.max(lastKnownTotalLikeCount, fsStreamLikes);
                    }
                    for (const user of list) {
                        if (!user || !user.username) continue;
                        const amt = Number(user.totalAmount !== undefined ? user.totalAmount : user.likes);
                        if (!Number.isFinite(amt) || amt <= 0) continue;
                        const merged = Math.max(sessionLikes.get(user.username) || 0, amt);
                        sessionLikes.set(user.username, merged);
                        lastLikeCountMap.set(user.username, Math.max(lastLikeCountMap.get(user.username) || 0, merged));
                        if (!sessionLikerDetails.has(user.username)) {
                            sessionLikerDetails.set(user.username, {
                                username: user.username,
                                nickname: user.nickname || user.username,
                                profilePictureUrl: user.profilePictureUrl || '',
                                lastActive: user.lastActive || Date.now()
                            });
                        }
                        markUserPresent(user.username);
                    }
                }

                // 3. Mezclar Top Gifters de Firestore
                if (giftersSnapData) {
                    const list = (!giftersSnapData.testAudit && Array.isArray(giftersSnapData.list)) ? giftersSnapData.list : [];
                    for (const user of list) {
                        if (!user || !user.username) continue;
                        const amt = Number(user.totalAmount !== undefined ? user.totalAmount : user.coins);
                        if (!Number.isFinite(amt) || amt <= 0) continue;
                        sessionDonations.set(user.username, Math.max(sessionDonations.get(user.username) || 0, amt));
                        if (!sessionGifterDetails.has(user.username)) {
                            sessionGifterDetails.set(user.username, {
                                username: user.username,
                                nickname: user.nickname || user.username,
                                profilePictureUrl: user.profilePictureUrl || ''
                            });
                        }
                        markUserPresent(user.username);
                    }
                }

                // Re-sumar deltas tempranos que hayan llegado antes de terminar la carga (sin duplicar)
                for (const [uid, earlyAmt] of earlyLikes.entries()) {
                    if (earlyAmt > 0 && !localState) {
                        sessionLikes.set(uid, (sessionLikes.get(uid) || 0) + earlyAmt);
                    }
                    if (earlyLikerDetails.has(uid) && !sessionLikerDetails.has(uid)) {
                        sessionLikerDetails.set(uid, earlyLikerDetails.get(uid));
                    }
                }
                for (const [uid, earlyAmt] of earlyDonations.entries()) {
                    if (earlyAmt > 0 && !localState) {
                        sessionDonations.set(uid, (sessionDonations.get(uid) || 0) + earlyAmt);
                    }
                    if (earlyGifterDetails.has(uid) && !sessionGifterDetails.has(uid)) {
                        sessionGifterDetails.set(uid, earlyGifterDetails.get(uid));
                    }
                }

                // Restaurar currentTopLiker para no sobrescribir el #1 con alguien con menos likes
                let bestUid = null;
                let bestAmt = 0;
                for (const [uid, amt] of sessionLikes.entries()) {
                    if (amt > bestAmt) {
                        bestAmt = amt;
                        bestUid = uid;
                    }
                }
                if (bestUid && bestAmt > 0) {
                    const det = sessionLikerDetails.get(bestUid);
                    currentTopLiker = { name: (det && det.nickname) || bestUid, count: bestAmt };
                }

                // Asegurar que likesGoalStartOffset sea numérico válido (0 por defecto)
                if (!Number.isFinite(Number(likesGoalStartOffset)) || likesGoalStartOffset === null) {
                    likesGoalStartOffset = 0;
                }

                console.log(`✅ Sesión recuperada (${incomingRoomId}): ${sessionLikes.size} likers, Top Liker=${currentTopLiker.name} (${currentTopLiker.count}), streamTotalLikes=${streamTotalLikesCounter}, offset=${likesGoalStartOffset}.`);
            } else {
                console.log(`🟢 Nuevo stream detectado (${previousRoomId || 'ninguno'} -> ${incomingRoomId || 'desconocido'}). Reiniciando conteo para nueva sesión de stream.`);
                resetLikeTracking({ resetSession: true, resetTopLiker: true, isNewRoom: true });
                resetDonationTracking();
                isRecoveringSession = false;
                await recalculateLikerRanks();
                syncSessionCountersToFirestore(true);
            }
        } finally {
            isRecoveringSession = false;
        }

        // Sembrar total real de likes de la sala desde state.roomInfo al conectar (si TikTok ya lo entrega)
        try {
            const initialRoomLikes = extractRoomLikeCount(state && state.roomInfo);
            if (initialRoomLikes > streamTotalLikesCounter) {
                if (likesGoalStartOffset === null || likesGoalStartOffset === undefined || !Number.isFinite(Number(likesGoalStartOffset))) {
                    likesGoalStartOffset = 0;
                }
                streamTotalLikesCounter = initialRoomLikes;
                lastKnownTotalLikeCount = Math.max(lastKnownTotalLikeCount, initialRoomLikes);
                console.log(`📊 [Connect Sync] Likes iniciales de la sala: ${initialRoomLikes}`);
                syncSessionCountersToFirestore(true);
            }
        } catch (_) {}

        saveLocalLiveSessionState(true);
        if (incomingRoomId) {
            updateLiveStatus(true, incomingRoomId);
        }
        startLiveHeartbeat();
    });
    
    // Latido de audiencia (roomUser) para Watchdog anti-freeze y telemetría de último evento
    tiktokLiveConnection.on('roomUser', () => {
        markTikTokEvent('roomUser');
    });

    // Solo un listener de 'disconnected' principal que maneja ambas cosas
    tiktokLiveConnection.on('disconnected', () => {
        console.log('🔴 Desconectado del live.');
        isConnecting = false;
        saveLocalLiveSessionState(true);
        resetLikeTracking({ resetSession: false, resetTopLiker: false });
        stopLiveHeartbeat();
        updateLiveStatus(false); // Actualizar estado a OFFLINE
        if (!manualDisconnect) {
            consecutiveReconnectFailures = Math.min(6, consecutiveReconnectFailures + 1);
            const backoffSec = Math.min(45, 5 * Math.pow(2, consecutiveReconnectFailures - 1));
            const backoffMs = backoffSec * 1000;
            console.log(`🔄 Volviendo a buscar Live en ${backoffSec}s (intento #${consecutiveReconnectFailures})...`);
            isRetrying = true;
            retryTimeoutEnd = Date.now() + backoffMs;
            if (retryTimeoutId) clearTimeout(retryTimeoutId);
            retryTimeoutId = setTimeout(connectToLive, backoffMs);
        } else {
            consecutiveReconnectFailures = 0;
            isRetrying = false;
            console.log('⏹️ Desconexión manual activa. No se reintentará conexión.');
        }
    });
    
    // Capturar errores del emitter para evitar que Node.js termine el proceso por 'error' sin listener
    tiktokLiveConnection.on('error', (err) => {
        const msg = err && err.message ? err.message : String(err || '');
        if (msg) {
            console.warn('⚠️ [TikTok Live Warn]:', msg);
        }
    });
 
    tiktokLiveConnection.on('streamEnd', async () => {
        console.log('🏁 El stream ha terminado.');
        activeLiveRoomId = null;
        
        // Limpiar en memoria pero NO vaciar la base de datos, para que la web siga mostrando los tops del último stream.
        try {
            sessionDonations.clear();
            sessionGifterDetails.clear();
            sessionLikes.clear();
            resetTopLikerAppreciationState();
            sessionLikerDetails.clear();
            sessionFollows.clear();
            sessionShares.clear();
            sessionTotalCoins = 0;
            tempVipUsers.clear();
            tempDonadorUsers.clear();
            runtimeSuperfanUsers.clear();
            donorRanks = { gold: null, silver: null, bronze: null };
            if (global.activeGiftStreaks) {
                for (const s of global.activeGiftStreaks.values()) {
                    if (s && s.timer) clearTimeout(s.timer);
                }
                global.activeGiftStreaks.clear();
            }
            if (global.giftCoinRemainder) global.giftCoinRemainder.clear();
            userGiftRemainderCache.clear();
            livePresenceMap.clear();
            likeBuffer.clear();
            userLikeStatsCache.clear();
            lastLikeAlertMilestone.clear();
            pendingLikePointsForAlert.clear();
            lastLikeCountMap.clear();
            lastLikeTimeMap.clear();
            lastKnownTotalLikeCount = 0;
            streamTotalLikesCounter = 0;
            likesGoalStartOffset = null;
            currentTopLiker = { name: 'N/D', count: 0 };
        } catch (e) {
            console.error('Error limpiando variables en memoria al terminar stream:', e);
        }
        
        stopLiveHeartbeat();
        updateLiveStatus(false); // Asegurar OFFLINE al terminar stream
    });

    // CHAT
    // Cache de usuarios saludados recientemente (para evitar spam por reconexiones rápidas de TikTok)
    const recentWelcomedUsers = new Map(); // uid -> timestamp
    const recentJoinWaveTimestamps = []; // ventana móvil de 10s anti-avalancha de joins
    const MAX_JOIN_NOTIFS_PER_10S = 6;

    // ─── PRESENCIA: registrar entrada de usuarios al live (evento 'member') ────
    tiktokLiveConnection.on('member', async (data) => {
        markTikTokEvent('member');
        if (data && data.action === 3) {
            // Es una suscripción. Redirigir al manejador de suscripciones.
            handleSubscription(data);
            return;
        }
        const { uniqueId: uid, nickname, profilePictureUrl: avatarUrlRaw } = extractUserInfo(data);
        if (uid) {
            markUserPresent(uid);

            if (db && typeof addDoc === 'function' && typeof collection === 'function' && overlayAlertsConfig && overlayAlertsConfig.welcomeOverlayEnabled !== false) {
                const welcomeLevels = extractUserLevels(data);
                const lowerUidCheck = uid.replace(/^@/, '').toLowerCase();
                const normNickCheck = String(nickname || '').trim().toLowerCase();
                const isInBadgeSet = (setObj) => Boolean(setObj && (setObj.has(uid) || setObj.has(lowerUidCheck) || (normNickCheck && setObj.has(normNickCheck))));
                const isSuperFanBadge = isInBadgeSet(badgeSets && badgeSets.superfan);
                const isSubscriber = Boolean(welcomeLevels.isSubscriber || isSuperFanBadge);
                const isModerator = Boolean(data.isModerator);
                const isFollower = Boolean(data.isFollower || (data.followInfo && (data.followInfo.followStatus === 1 || data.followInfo.followStatus === 2)));
                const isStreamer = lowerUidCheck === String(TIKTOK_USERNAME || '').replace(/^@/, '').toLowerCase();
                const hasVipBadge = isInBadgeSet(badgeSets && badgeSets.vip) || isInBadgeSet(badgeSets && badgeSets.z0Vip);
                const hasTempVip = typeof tempVipUsers !== 'undefined' && (tempVipUsers.has(uid) || tempVipUsers.has(lowerUidCheck));
                const isVipJoin = Boolean(hasVipBadge || hasTempVip);
                const isPriorityJoin = Boolean(isStreamer || isModerator || isSubscriber || isSuperFanBadge || isVipJoin);

                // Permitir para todos por defecto, salvo que el usuario active filtros específicos (VIPs y SuperFans siempre pasan si la Isla o Subs están activos)
                let allowed = false;
                if (overlayAlertsConfig.welcomeOverlayAllowAll !== false) {
                    allowed = true; // Por defecto TODOS los usuarios son bienvenidos
                } else {
                    if (overlayAlertsConfig.welcomeOverlayAllowFollowers === true && isFollower) {
                        allowed = true;
                    }
                    if (overlayAlertsConfig.welcomeOverlayAllowSubscribers === true && (isSubscriber || isSuperFanBadge || isVipJoin)) {
                        allowed = true;
                    }
                    if (overlayAlertsConfig.welcomeOverlayAllowModerators === true && isModerator) {
                        allowed = true;
                    }
                    if (isStreamer || (overlayAlertsConfig.adsWidgetBannerStyle === 'dynamic-island' && isPriorityJoin)) {
                        allowed = true;
                    }
                }

                if (allowed) {
                    try {
                        const lowerUid = uid.toLowerCase();
                        const nowMs = Date.now();

                        // Cooldown inteligente por usuario:
                        // Si está activado (default true), usa los minutos configurados (default 9 min)
                        // Si está desactivado, aplica un margen anti-rebote de 20s para ignorar paquetes de red repetidos
                        const cooldownMin = overlayAlertsConfig.welcomeOverlayCooldownEnabled !== false
                            ? (Number(overlayAlertsConfig.welcomeOverlayCooldownMinutes) || 9)
                            : 0.33; // 20 segundos
                        const cooldownMs = cooldownMin * 60 * 1000;

                        const lastWelcome = recentWelcomedUsers.get(lowerUid);
                        if (lastWelcome && (nowMs - lastWelcome) < cooldownMs) {
                            // Usuario ya saludado recientemente en este rango de tiempo
                            return;
                        }
                        recentWelcomedUsers.set(lowerUid, nowMs);

                        // Protección anti-avalancha: máximo 6 notificaciones de bienvenida en 10 segundos
                        // (VIPs, SuperFans y Moderadores nunca se descartan por avalancha de viewers comunes)
                        while (recentJoinWaveTimestamps.length > 0 && (nowMs - recentJoinWaveTimestamps[0]) > 10000) {
                            recentJoinWaveTimestamps.shift();
                        }
                        if (!isPriorityJoin && recentJoinWaveTimestamps.length >= MAX_JOIN_NOTIFS_PER_10S) {
                            botHealthTelemetry.joinBurstSkipped++;
                            return;
                        }
                        recentJoinWaveTimestamps.push(nowMs);

                        // Limpieza periódica del mapa en memoria si crece demasiado
                        if (recentWelcomedUsers.size > 2000) {
                            const cutoff = nowMs - cooldownMs;
                            for (const [userKey, time] of recentWelcomedUsers.entries()) {
                                if (time < cutoff) recentWelcomedUsers.delete(userKey);
                            }
                        }

                        const avatarUrl = avatarUrlRaw 
                            || `https://i.pravatar.cc/100?img=${Math.floor(Math.random() * 70) + 1}`;
                        
                        // Determinar los roles del usuario para bienvenidas personalizadas
                        const roles = [];
                        if (isStreamer) roles.push('streamer');
                        if (isModerator) roles.push('moderator');
                        if (isSuperFanBadge || welcomeLevels.isSubscriber) roles.push('superfan');
                        if (isSubscriber) roles.push('subscriber');
                        if (isVipJoin) roles.push('vip');
                        if (isInBadgeSet(badgeSets && badgeSets.donador)) {
                            roles.push('donador');
                        }
                        if (isFollower) roles.push('follower');

                        console.log(`👋 [Bienvenida] @${uid} (${nickname}) entró al Live. Rol: ${roles.join(', ') || 'común'}`);

                        // Enviar notificación en tiempo real para el overlay de bienvenida (¡A TODOS!)
                        await addDoc(collection(db, 'notifications'), {
                            type: 'join',
                            user: nickname,
                            uniqueId: uid,
                            profilePic: avatarUrl,
                            message: '¡Entró al Live!',
                            roles: roles,
                            memberLevel: Number(welcomeLevels.memberLevel || 0),
                            timestamp: serverTimestamp()
                        });
                        trackFirestoreWrite(1);

                        // Guardar/Actualizar el registro en liveUsers para el registro histórico del mes (asíncrono seguro)
                        if (!isFirestoreQuotaCooldown()) {
                            try {
                                const now = new Date();
                                const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
                                const { doc: docInst, setDoc: setDocInst, increment: incInst } = require('firebase/firestore');
                                await setDocInst(docInst(db, 'liveUsers', uid), {
                                    uniqueId: uid,
                                    nickname: nickname,
                                    profilePic: avatarUrl,
                                    roles: roles,
                                    joinCount: incInst(1),
                                    lastJoined: serverTimestamp(),
                                    monthJoined: currentMonth
                                }, { merge: true });
                                trackFirestoreWrite(1);
                            } catch (errLive) {
                                trackFirestoreError(errLive);
                            }
                        }
                    } catch (e) {
                        trackFirestoreError(e);
                        console.error('⚠️ Error enviando notificación de bienvenida a Firestore:', e);
                    }
                }
            }
        }
    });

    // --- Rate limit cache para SR: usuario -> timestamp del último pedido ---
    const srRateLimit = new Map(); // userId -> lastRequestTimestamp
    const SR_COOLDOWN_MS = 15000; // 15 segundos entre pedidos del mismo usuario

    tiktokLiveConnection.on('chat', async (data) => {
        markTikTokEvent('chat');
        // ── DEDUPLICACIÓN: descartar si este msgId ya fue procesado ──
        if (isDuplicate(data.msgId)) {
            // console.log(`[DEDUP] Mensaje duplicado ignorado: ${data.msgId}`);
            return;
        }

        const msg = data.comment;
        const lowerMsg = (msg || '').toLowerCase();
        const { uniqueId: userId, nickname: displayName, profilePictureUrl: profilePic } = extractUserInfo(data);
        if (!userId) return;

        // Marcar presencia activa en el live
        markUserPresent(userId);
        lastLiveChatActivityMs = Date.now();

        // ─── TIMER EXTENSION: mensaje de chat ───
        if (timerState.state === 'running' && timerState.endsAt && Number(timerState.secondsPerChatMessage) > 0) {
            let secondsToAdd = Number(timerState.secondsPerChatMessage);
            if (timerState.multiplierEnabled && Number(timerState.multiplierValue) > 0) {
                secondsToAdd *= Number(timerState.multiplierValue);
            }
            const msToAdd = Math.round(secondsToAdd * 1000);
            timerState.endsAt += msToAdd;
            console.log(`⏱️ Timer extendido +${secondsToAdd.toFixed(2)}s por mensaje de chat de @${userId}`);
            saveTimerToFirestore().catch(() => {});
        }
        // Actualizar foto de perfil y metadatos de membresía en segundo plano (separando SuperFan/Suscriptor pagado vs Club de Fans)
        const { memberLevel: parsedMemberLevel, gifterLevel: parsedGifterLevel, isSubscriber: parsedIsPaidSub, isFansClub: parsedIsFansClub } = extractUserLevels(data);
        const parsedIsTeamMember = Boolean(parsedIsFansClub || parsedMemberLevel > 0);
        const memberFields = {};
        if (parsedIsPaidSub) {
            memberFields.isPaidSubscriber = true;
            memberFields.isSuperFan = true;
            memberFields.isSubscriber = true;
            grantSuperFanFromTikTok(userId, displayName).catch(() => {});
        }
        if (parsedIsTeamMember) memberFields.isFansClub = true;
        if (parsedMemberLevel > 0) memberFields.memberLevel = parsedMemberLevel;
        if (parsedGifterLevel > 0) memberFields.gifterLevel = parsedGifterLevel;
        const isPointsOrGameChatCmd = /^[!/.]?(?:zr\s+(?:ludo|tragamonedas|ticke[tr]s?|tiquets?|tikets?)|puntos|points)\b/i.test(String(msg || '').trim());
        if (isPointsOrGameChatCmd) {
            setTimeout(() => updateUserProfilePic(userId, displayName, profilePic || null, memberFields), 4500);
        } else {
            updateUserProfilePic(userId, displayName, profilePic || null, memberFields);
        }

        
        // DEBUG: Ver todos los mensajes para confirmar que llegan
        // console.log(`[CHAT] ${user}: ${msg}`); 

        // --- USAR CONFIGURACIÓN DINÁMICA ---
        const isSubscriber = parsedIsPaidSub && config.allowSubscribers;
        const isModerator = data.isModerator && config.allowModerators;
        // Permiso de pedir canciones: mantener acceso para Club de Fans si allowSuperFans ("Nivel > 0") está activado
        const isTeamOrSubRaw = parsedIsPaidSub || parsedIsTeamMember;
        const isSuperFan = isTeamOrSubRaw && config.allowSuperFans;
        const isFollower = data.isFollower || (data.followInfo && (data.followInfo.followStatus === 1 || data.followInfo.followStatus === 2));
        
        // FIX: Comparación de usuario insensible a mayúsculas para el streamer
        const isStreamer = userId.replace(/^@/, '').toLowerCase() === String(TIKTOK_USERNAME || '').replace(/^@/, '').toLowerCase();
        
        const isVip = isSubscriber || isModerator || isSuperFan || isStreamer || tempVipUsers.has(userId);
        const requireVip = config.requireVipForSr === true; // Strict check

        const isDonador = tempDonadorUsers.has(userId.toLowerCase()) || badgeSets.donador.has(normalizeUserKeyForBadges(userId));

        // Resolver insignia registrada de la página para este usuario
        // La insignia "superfan" ahora es EXCLUSIVA de SuperFans/Suscriptores pagados reales (no de Club de Fans/Quiéreme)
        const userBadge = getBadgeForUser(userId, userId, displayName);
        const isVipFinal = isVip || (badgeSets.vip && badgeSets.vip.has(normalizeUserKeyForBadges(userId))) || userBadge === 'vip' || userBadge === 'z0-vip' || userBadge === 'z0-platino' || userBadge === 'superfan';
        const isDonadorFinal = isDonador || (badgeSets.donador && badgeSets.donador.has(normalizeUserKeyForBadges(userId))) || (userBadge && userBadge.startsWith('donador'));
        const isSuperFanFinal = parsedIsPaidSub || (badgeSets.superfan && badgeSets.superfan.has(normalizeUserKeyForBadges(userId))) || userBadge === 'superfan';

        // ── TRANSMISIÓN EN VIVO A CONTROL DE STREAM, OVERLAY Y VENTANA POPUP ──
        broadcastChatMessage({
            id: data.msgId || `msg_${Date.now()}_${Math.random().toString(36).substring(7)}`,
            uniqueId: userId,
            nickname: displayName || userId,
            comment: msg,
            profilePictureUrl: profilePic || '',
            timestamp: Date.now(),
            badge: userBadge || '',
            badgeType: userBadge || '',
            isSubscriber: parsedIsPaidSub,
            isModerator: !!data.isModerator,
            isSuperFan: isSuperFanFinal,
            isStreamer: isStreamer || false,
            isVip: isVipFinal,
            isDonador: isDonadorFinal,
            isFollower: !!isFollower,
            memberLevel: parsedMemberLevel || 0,
            gifterLevel: parsedGifterLevel || 0
        });

        // ── TEXT TO SPEECH (TTS) PARA COMENTARIOS DE CHAT ──
        if (overlayAlertsConfig.chatTtsEnabled !== false) {
            // 1. Verificar Special Users (coincidencia por uniqueId o por nickname/displayName)
            const specialUsers = overlayAlertsConfig.chatTtsSpecialUsers || [];
            const specialUser = specialUsers.find(u => {
                const cleanUser = String(u.username || '').toLowerCase().replace(/^@/, '').trim();
                return cleanUser === userId.toLowerCase() || (displayName && cleanUser === displayName.toLowerCase());
            });

            let userAllowed = false;
            let voiceOverride = null;
            let speedOverride = null;
            let pitchOverride = null;

            if (specialUser) {
                if (specialUser.allowed === false) {
                    console.log(`🗣️ [TTS] @${displayName} está bloqueado en la lista de Special Users`);
                    userAllowed = false; // Blocked entirely!
                } else {
                    userAllowed = true; // Bypassed range checks!
                    voiceOverride = specialUser.voice;
                    speedOverride = specialUser.speed;
                    pitchOverride = specialUser.pitch;
                }
            } else {
                // General allowed checks
                if (overlayAlertsConfig.chatTtsAllowAll === true || overlayAlertsConfig.chatTtsAllowAll === undefined) {
                    userAllowed = true;
                } else {
                    if (overlayAlertsConfig.chatTtsAllowFollowers === true && isFollower) {
                        userAllowed = true;
                    }
                    if (overlayAlertsConfig.chatTtsAllowSubscribers === true && parsedIsPaidSub) {
                        userAllowed = true;
                    }
                    if (overlayAlertsConfig.chatTtsAllowModerators === true && data.isModerator === true) {
                        userAllowed = true;
                    }
                    if (overlayAlertsConfig.chatTtsAllowTeam === true && isTeamOrSubRaw) {
                        userAllowed = true;
                    }
                    if (overlayAlertsConfig.chatTtsAllowTopGifters === true && tempVipUsers.has(userId)) {
                        userAllowed = true;
                    }
                    if (isStreamer) {
                        userAllowed = true;
                    }
                }
            }

            // Si es un special user bloqueado, salimos. Si no está permitido, salimos.
            if (specialUser && specialUser.allowed === false) {
                // Ya logueado y controlado
            } else if (userAllowed) {
                // ── VERIFICAR MÍNIMO DE LIKES REQUERIDOS ──
                // Solo aplica si chatTtsMinLikes > 0 y el usuario no es streamer ni special user bypasseado
                const minLikesRequired = Number(overlayAlertsConfig.chatTtsMinLikes) || 0;
                if (minLikesRequired > 0 && !isStreamer && !specialUser) {
                    const userSessionLikes = sessionLikes.get(userId) || 0;
                    if (userSessionLikes < minLikesRequired) {
                        console.log(`🗣️ [TTS] @${displayName} bloqueado: tiene ${userSessionLikes} likes en sesión, mínimo requerido: ${minLikesRequired}`);
                        userAllowed = false;
                    }
                }
            }

            if (specialUser && specialUser.allowed === false) {
                // Ya manejado arriba
            } else if (userAllowed) {
                let commentQualifies = false;
                let cleanedMsg = msg;
                const filterType = overlayAlertsConfig.chatTtsType || 'any'; // 'any', 'dot', 'slash', 'command'
                const ttsCommand = String(overlayAlertsConfig.chatTtsCommand || 'tts').trim().toLowerCase();
                const ttsCmdClean = ttsCommand.replace(/^[!/.]/, '');

                // 1. Si el mensaje empieza con el comando explícito de TTS (ej: tts hola, !tts hola, .tts hola, /tts hola)
                const commandPrefixes = [
                    `!${ttsCmdClean}`,
                    `/${ttsCmdClean}`,
                    `.${ttsCmdClean}`,
                    ttsCmdClean
                ];

                let matchedCmd = null;
                for (const prefix of commandPrefixes) {
                    if (lowerMsg === prefix) {
                        matchedCmd = prefix;
                        break;
                    }
                    if (lowerMsg.startsWith(prefix + ' ')) {
                        matchedCmd = prefix;
                        break;
                    }
                }

                if (matchedCmd) {
                    commentQualifies = true;
                    cleanedMsg = msg.substring(matchedCmd.length).trim();
                } else if (filterType === 'any') {
                    // Modo "Cualquier mensaje": califica siempre que no sea otro comando de bot (ej: !sr, !puntos, zr, zr ludo, zr ticket, etc.)
                    const isSrCandidate = !!parseSrCommand(msg, getSrAliases(), { allowReserved: true });
                    if (!msg.startsWith('!') && !msg.startsWith('/') && !isSrCandidate) {
                        commentQualifies = true;
                        cleanedMsg = msg.trim();
                    }
                } else if (filterType === 'dot' && msg.startsWith('.')) {
                    commentQualifies = true;
                    cleanedMsg = msg.substring(1).trim();
                } else if (filterType === 'slash' && msg.startsWith('/')) {
                    commentQualifies = true;
                    cleanedMsg = msg.substring(1).trim();
                } else if (filterType === 'command') {
                    commentQualifies = false;
                }

                if (commentQualifies && db) {
                    // SPAM PROTECTION: Filter letter spam (exclude digits and whitespace)
                    if (overlayAlertsConfig.chatTtsFilterLetterSpam !== false) {
                        cleanedMsg = cleanedMsg.replace(/([^\d\s])\1{2,}/gi, '$1$1');
                    }

                    // SPAM PROTECTION: Filter @mentions
                    if (overlayAlertsConfig.chatTtsFilterMentions === true) {
                        cleanedMsg = cleanedMsg.replace(/@\w+/g, '').trim();
                    }

                    // SPAM PROTECTION: Filter !commands
                    if (overlayAlertsConfig.chatTtsFilterCommands === true) {
                        cleanedMsg = cleanedMsg.replace(/!\w+/g, '').trim();
                    }

                    // SPAM PROTECTION: Max comment length
                    const maxCommentLength = Number(overlayAlertsConfig.chatTtsMaxCommentLength) || 300;
                    if (cleanedMsg.length > maxCommentLength) {
                        cleanedMsg = cleanedMsg.substring(0, maxCommentLength).trim();
                    }

                    if (cleanedMsg.length > 0) {
                        let canRead = true;

                        // SPAM PROTECTION: User cooldown
                        const now = Date.now();
                        const lastTime = ttsCooldowns.get(userId) || 0;
                        const cooldownSec = Number(overlayAlertsConfig.chatTtsUserCooldown) || 0;
                        if (cooldownSec > 0 && (now - lastTime < cooldownSec * 1000) && !isStreamer) {
                            console.log(`🗣️ [TTS] @${displayName} en cooldown (${Math.ceil((cooldownSec * 1000 - (now - lastTime)) / 1000)}s restantes)`);
                            canRead = false;
                        }

                        // SPAM PROTECTION: Max queue length (using in-memory sliding queue check)
                        if (canRead && !isStreamer) {
                            activeTtsQueue = activeTtsQueue.filter(item => now - item.timestamp < 15000);
                            const maxQueueLength = Number(overlayAlertsConfig.chatTtsMaxQueueLength) || 5;
                            if (activeTtsQueue.length >= maxQueueLength) {
                                console.log(`🗣️ [TTS] Cola llena (${activeTtsQueue.length} >= ${maxQueueLength})`);
                                canRead = false;
                            }
                        }

                        // Validar cobro de puntos (los special users y el streamer no pagan!)
                        if (canRead && overlayAlertsConfig.chatTtsChargePoints === true && !specialUser && !isStreamer) {
                            const cost = Number(overlayAlertsConfig.chatTtsCost) || 5;
                            try {
                                const resolved = await getCanonicalUserKey(userId, displayName);
                                const userKey = resolved.userKey || userId;
                                await ensureEconomyAuth();
                                const econDb = getEconomyDb();
                                const userRef = doc(econDb, 'userStats', userKey);
                                const userSnap = await getUserStatsFresh(userRef);
                                let points = 0;
                                if (userSnap.exists()) {
                                    points = Number(userSnap.data().totalPoints) || 0;
                                }
                                if (points < cost) {
                                    console.log(`🗣️ [TTS] @${displayName} no tiene suficientes puntos (${points} < ${cost})`);
                                    canRead = false;
                                } else {
                                    // Descontar puntos y registrar gasto acumulado en TTS (para mantener coherencia con lista.js)
                                    const ttsPayload = {
                                        totalPoints: increment(-cost),
                                        totalTtsSpent: increment(cost),
                                        lastEconomyActivityAt: serverTimestamp(),
                                        lastActiveAt: serverTimestamp()
                                    };
                                    if (isGamingEconomyOrigin()) {
                                        ttsPayload.gamezTtsSpent = increment(cost);
                                        ttsPayload.gamezPointsNet = increment(-cost);
                                    }
                                    await setDoc(userRef, ttsPayload, { merge: true });
                                    rememberUserPoints(userKey, Math.max(0, points - cost));
                                    console.log(`🗣️ [TTS] Descontados ${cost} puntos a @${displayName}`);
                                    
                                    await addDoc(collection(db, 'notifications'), {
                                        type: 'points_tts',
                                        user: displayName,
                                        points: -cost,
                                        message: `-${cost} puntos por usar TTS 🗣️`,
                                        timestamp: serverTimestamp()
                                    });
                                }
                            } catch (e) {
                                console.error('Error descontando puntos para TTS:', e);
                                canRead = false;
                            }
                        }

                        if (canRead) {
                            // Resolve message template
                            let speechText = String(overlayAlertsConfig.chatTtsMessageTemplate || "{comment}");
                            speechText = speechText
                                .replace(/{nickname}/g, displayName)
                                .replace(/{username}/g, userId)
                                .replace(/{comment}/g, cleanedMsg);

                            const activeVoice = voiceOverride || overlayAlertsConfig.chatTtsVoice;
                            const audioData = await generateTtsAudio(speechText, activeVoice, speedOverride, overlayAlertsConfig.chatTtsLanguage);

                            try {
                                await addDoc(collection(db, 'notifications'), {
                                    type: 'chat',
                                    user: displayName,
                                    uniqueId: userId,
                                    message: speechText,
                                    voiceOverride: voiceOverride,
                                    audioData: audioData,
                                    speedOverride: speedOverride !== null && speedOverride !== undefined ? Number(speedOverride) : null,
                                    pitchOverride: pitchOverride !== null && pitchOverride !== undefined ? Number(pitchOverride) : null,
                                    timestamp: serverTimestamp()
                                });

                                // Registrar en la cola en memoria
                                if (!isStreamer) {
                                    activeTtsQueue.push({ userId, timestamp: now });
                                }
                                if (ttsCooldowns.size >= 2000 && !ttsCooldowns.has(userId)) {
                                    const firstKey = ttsCooldowns.keys().next().value;
                                    ttsCooldowns.delete(firstKey);
                                }
                                ttsCooldowns.set(userId, now);

                                // Guardar en el log global para el dashboard
                                const logTime = new Date().toLocaleTimeString('en-US', { hour12: true });
                                ttsLogs.push({
                                    timestamp: logTime,
                                    user: displayName,
                                    message: speechText
                                });
                                if (ttsLogs.length > 50) ttsLogs.shift();

                                console.log(`🗣️ TTS Chat generado y enviado para @${displayName}: "${speechText}" (audio: ${audioData ? 'MP4/Base64' : 'Browser fallback'})`);
                            } catch (err) {
                                console.error('Error guardando TTS de chat en Firestore:', err);
                            }
                        }
                    }
                }
            }
        }

        if (parsedIsPaidSub) {
            try {
                const k = normalizeUserKeyForBadges(userId) || normalizeUserKeyForBadges(displayName);
                if (k) runtimeSuperfanUsers.add(k);
            } catch (_) {}
        }

        // Debug Permissions (Solo si falla)
        // console.log(`[AUTH] User: ${displayName} | VIP: ${isVip} | ConfigReq: ${requireVip} | AllowSubs: ${config.allowSubscribers}`);

        // --- COMANDO DE PUNTOS (!puntos / !zr puntos / !saldo / !pts) ---
        const normalizedPointsMsg = lowerMsg.replace(/\s+/g, ' ').trim();
        const isPointsCmd = /^(?:[!/.](?:zr\s+)?(?:puntos|points|pts|saldo|mispuntos|mis puntos)|zr\s+(?:puntos|points|pts|saldo))(?:\s+.*)?$/i.test(normalizedPointsMsg);
        
        if (isPointsCmd && config.allowPointsCommand !== false) {
            const ptsCooldownKey = String(userId || displayName || '').toLowerCase();
            const nowPtsMs = Date.now();
            const lastPtsCmdAt = pointsCmdCooldowns.get(ptsCooldownKey) || 0;
            if (!isStreamer && (nowPtsMs - lastPtsCmdAt) < POINTS_CMD_COOLDOWN_MS) {
                return;
            }
            if (pointsCmdCooldowns.size > 1000) {
                for (const [k, ts] of pointsCmdCooldowns.entries()) {
                    if (nowPtsMs - ts > 60000) pointsCmdCooldowns.delete(k);
                }
            }
            pointsCmdCooldowns.set(ptsCooldownKey, nowPtsMs);

            const resolved = await getCanonicalUserKey(userId, displayName);
            const key = String((resolved && resolved.userKey) || userId || '').trim().replace(/^@/, '').toLowerCase();
            const dn = String((resolved && resolved.displayName) || displayName || key).trim();
            await ensureEconomyAuth();
            const econDb = getEconomyDb();
            
            try {
                let pts = 0;
                let hasValidBalance = false;
                const cachedEntry = pointsCmdRamCache.get(key);
                if (cachedEntry && (nowPtsMs - cachedEntry.ts) < POINTS_CMD_CACHE_TTL_MS) {
                    pts = Number(cachedEntry.pts) || 0;
                    hasValidBalance = true;
                } else if (econDb && typeof getDoc === 'function' && typeof doc === 'function') {
                    const snap = await getUserStatsFresh(doc(econDb, 'userStats', key), { strict: false });
                    if (snap) {
                        if (snap.exists()) {
                            const d = snap.data() || {};
                            pts = Math.max(0, Math.floor(Number(d.totalPoints) || 0));
                        } else {
                            // Si el doc canónico no existe pero el handle de TikTok sí, leerlo como respaldo
                            const handleKey = String(userId || '').trim().replace(/^@/, '').toLowerCase();
                            if (handleKey && handleKey !== key) {
                                const handleSnap = await getUserStatsFresh(doc(econDb, 'userStats', handleKey), { strict: false });
                                if (handleSnap && handleSnap.exists()) {
                                    pts = Math.max(0, Math.floor(Number((handleSnap.data() || {}).totalPoints) || 0));
                                }
                            }
                        }
                        rememberUserPoints(key, pts);
                        hasValidBalance = true;
                    } else if (cachedEntry) {
                        // Error temporal leyendo Firestore: usar último saldo conocido en vez de mostrar falso 0
                        pts = Number(cachedEntry.pts) || 0;
                        hasValidBalance = true;
                    }
                }
                if (!hasValidBalance) {
                    console.warn(`⚠️ [!puntos] Lectura temporalmente no disponible para @${dn} (${key}); omitido para no mostrar falso 0.`);
                    return;
                }
                console.log(`💰 [!puntos] @${dn} tiene ${pts} puntos.`);

                const pointsNotifPayload = {
                    type: 'points',
                    userKey: key,
                    uniqueId: String(userId || '').trim().replace(/^@/, '').toLowerCase(),
                    user: dn,
                    points: pts,
                    message: `@${dn} tiene ${pts} puntos`,
                    ts: Date.now()
                };
                // Enviar por RTDB (0 escrituras Firestore, recibido al instante por la cápsula y alertas); fallback a Firestore si no hay RTDB
                if (rtdb) {
                    mirrorNotificationToRtdb(`pts_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, pointsNotifPayload);
                } else if (db && typeof addDoc === 'function' && typeof collection === 'function') {
                    await addDoc(collection(db, 'notifications'), {
                        ...pointsNotifPayload,
                        timestamp: serverTimestamp()
                    });
                    trackFirestoreWrite(1);
                }
            } catch (e) {
                console.error(`Error consultando puntos de ${dn}:`, e);
            }
            return; 
        }

        // --- COMANDO DE POSICIÓN EN EL TOP (!top / !puesto / !mi puesto) — 0 lecturas Firestore ---
        const normalizedRankMsg = lowerMsg.replace(/\s+/g, ' ').trim();
        const isRankCmd = /^(?:!|\/|\.)?(?:zr\s+)?(?:top|puesto|mipuesto|mi puesto|rank|ranking)(?:\s+(?:likes?|regalos?|gifts?|monedas?|coins?))?[!?.]*$/i.test(normalizedRankMsg)
            && (normalizedRankMsg.startsWith('!') || normalizedRankMsg.startsWith('/') || normalizedRankMsg.startsWith('.') || /^zr\s+/i.test(normalizedRankMsg));

        if (isRankCmd) {
            const rankCooldownKey = String(userId || displayName || '').toLowerCase();
            const nowRankMs = Date.now();
            const lastRankAt = rankCmdCooldowns.get(rankCooldownKey) || 0;
            if (!isStreamer && (nowRankMs - lastRankAt) < 15000) {
                return;
            }
            if (rankCmdCooldowns.size > 500) {
                for (const [k, ts] of rankCmdCooldowns.entries()) {
                    if (nowRankMs - ts > 60000) rankCmdCooldowns.delete(k);
                }
            }
            rankCmdCooldowns.set(rankCooldownKey, nowRankMs);

            const wantsGifts = /\b(?:regalos?|gifts?|monedas?|coins?)\b/i.test(normalizedRankMsg);
            const wantsLikes = /\blikes?\b/i.test(normalizedRankMsg);
            const targetUidLower = String(userId || '').toLowerCase();

            const likesBoard = Array.from(sessionLikes.entries())
                .filter(([, amt]) => Number(amt) > 0)
                .map(([uid, amt]) => ({
                    uid,
                    uidLower: String(uid).toLowerCase(),
                    name: (sessionLikerDetails.get(uid) && sessionLikerDetails.get(uid).nickname) || uid,
                    amount: Math.floor(Number(amt) || 0)
                }))
                .sort((a, b) => b.amount - a.amount);

            const giftsBoard = Array.from(sessionDonations.entries())
                .filter(([, amt]) => Number(amt) > 0)
                .map(([uid, amt]) => ({
                    uid,
                    uidLower: String(uid).toLowerCase(),
                    name: (sessionGifterDetails.get(uid) && sessionGifterDetails.get(uid).nickname) || uid,
                    amount: Math.floor(Number(amt) || 0)
                }))
                .sort((a, b) => b.amount - a.amount);

            const likesIdx = likesBoard.findIndex(u => u.uidLower === targetUidLower);
            const giftsIdx = giftsBoard.findIndex(u => u.uidLower === targetUidLower);
            const rankLikes = likesIdx >= 0 ? likesIdx + 1 : 0;
            const rankGifts = giftsIdx >= 0 ? giftsIdx + 1 : 0;

            let useGifts = false;
            if (wantsGifts) useGifts = true;
            else if (wantsLikes) useGifts = false;
            else if (rankGifts > 0 && (rankLikes === 0 || rankGifts < rankLikes || rankGifts <= 3)) useGifts = true;

            const board = useGifts ? giftsBoard : likesBoard;
            const myIdx = useGifts ? giftsIdx : likesIdx;
            const myRank = myIdx >= 0 ? myIdx + 1 : 0;
            const myAmt = myIdx >= 0 ? board[myIdx].amount : 0;
            const unitLabel = useGifts ? ' MONEDAS' : ' LIKES';
            const unitShort = useGifts ? ' 🪙' : ' ❤️';
            const catLabel = useGifts ? 'DONADORES' : 'LIKES';

            let battleIcon = useGifts ? '💎' : '🔥';
            let battlePill = '';
            let battleSub = '';
            let gapToNext = 0;
            let rivalName = '';

            if (myRank === 1) {
                battleIcon = '👑';
                battlePill = `#1 · ${myAmt.toLocaleString('es-MX')}${unitShort}`;
                if (board.length >= 2) {
                    const second = board[1];
                    const lead = Math.max(0, myAmt - second.amount);
                    rivalName = second.name;
                    battleSub = `¡LÍDER #1 EN ${catLabel}! +${lead.toLocaleString('es-MX')} SOBRE ${second.name}`;
                } else {
                    battleSub = `¡ERES EL #1 INDISCUTIBLE EN ${catLabel}!`;
                }
            } else if (myRank > 1) {
                const rival = board[myIdx - 1];
                gapToNext = Math.max(1, (rival.amount - myAmt) + 1);
                rivalName = rival.name;
                battleIcon = myRank <= 3 ? '🏆' : (useGifts ? '💎' : '🔥');
                battlePill = `#${myRank} · ${myAmt.toLocaleString('es-MX')}${unitShort}`;
                battleSub = `¡TE FALTAN ${gapToNext.toLocaleString('es-MX')}${unitLabel} PARA PASAR A ${rival.name} (#${myRank - 1})!`;
            } else {
                battleIcon = '⚡';
                battlePill = `SIN TOP AÚN`;
                if (board.length > 0) {
                    const entryIdx = Math.min(board.length - 1, 9);
                    const entryTarget = board[entryIdx];
                    gapToNext = Math.max(1, entryTarget.amount + 1);
                    battleSub = useGifts
                        ? `¡ENVÍA ${gapToNext.toLocaleString('es-MX')} MONEDAS PARA ENTRAR AL TOP ${entryIdx + 1}!`
                        : `¡MANDA ${gapToNext.toLocaleString('es-MX')} LIKES PARA ENTRAR AL TOP ${entryIdx + 1}!`;
                } else {
                    battleSub = useGifts
                        ? `¡ENVÍA UN REGALO Y TOMA EL #1 DEL LIVE!`
                        : `¡MANDA LIKES Y TOMA EL #1 DEL LIVE!`;
                }
            }

            console.log(`🏆 [!top] @${displayName} -> ${battlePill} | ${battleSub}`);

            if (db && !isFirestoreQuotaCooldown() && typeof addDoc === 'function' && typeof collection === 'function') {
                try {
                    await addDoc(collection(db, 'notifications'), {
                        type: 'rank_status',
                        user: displayName,
                        uniqueId: userId,
                        category: useGifts ? 'gifts' : 'likes',
                        rank: myRank,
                        amount: myAmt,
                        gap: gapToNext,
                        rivalName,
                        icon: battleIcon,
                        pill: battlePill,
                        sub: battleSub,
                        message: `${displayName} (${battlePill}): ${battleSub}`,
                        timestamp: serverTimestamp()
                    });
                    trackFirestoreWrite(1);
                } catch (e) {
                    trackFirestoreError(e);
                    console.error(`Error enviando notificación !top de ${displayName}:`, e.message || e);
                }
            }
            return;
        }

        // --- COMANDO DE VINCULACIÓN (!link, !vincular o código directo ZR-XXXX) ---
        const isLinkCmd = lowerMsg.startsWith('!link') || lowerMsg.startsWith('!vincular') || isZrLinkCodeText(msg);
        if (isLinkCmd) {
            const codeMatch = msg.toUpperCase().match(/ZR[-\s]?(\d{4})/);
            const code = codeMatch ? `ZR-${codeMatch[1]}` : null;
            if (!code) {
                console.log(`❌ Código de vinculación inválido o ausente recibido de ${displayName}: ${msg}`);
                return;
            }

            const cleanCode = code.trim().toUpperCase();
            console.log(`🔗 Intento de vinculación de @${displayName} con código: ${cleanCode}`);

            try {
                const econDb = getEconomyDb();
                if (econDb && typeof getDoc === 'function' && typeof doc === 'function' && typeof setDoc === 'function') {
                    const linkDocRef = doc(econDb, 'pendingLinks', cleanCode);
                    const linkSnap = await getDoc(linkDocRef);

                    if (!linkSnap.exists()) {
                        console.log(`⚠️ Código ${cleanCode} no existe o ya fue usado.`);
                        // Opcional: Feedback visual al overlay
                        return;
                    }

                    const linkData = linkSnap.data();
                    const now = new Date();
                    const expiresAt = linkData.expiresAt ? linkData.expiresAt.toDate() : null;

                    if (expiresAt && now > expiresAt) {
                        console.log(`⏳ Código ${cleanCode} expirado.`);
                        return;
                    }

                    const rawWebUser = linkData.webUser;
                    // Normalización canónica (sin @, minúsculas, sin acentos) alineada con lista.js y getCanonicalUserKey
                    const webUser = normalizeUserKeyText(String(rawWebUser || '').replace(/^@/, ''));

                    if (!webUser || webUser === 'usuario') {
                        console.log(`❌ Intento de vincular con cuenta inválida ("${webUser}"). Abortando.`);
                        return;
                    }
                    
                    // Usar userId (uniqueId/handle) normalizado en lugar de nickname
                    const tiktokHandle = normalizeUserKeyText(String(userId || '').replace(/^@/, ''));
                    if (!tiktokHandle) {
                        console.log(`❌ Handle de TikTok vacío al vincular con "${webUser}". Abortando.`);
                        return;
                    }

                    // Si el handle de TikTok y el usuario web son distintos, registrar alias y fusionar documentos.
                    // Si son idénticos (ej. @pepe <-> pepe), NO crear auto-alias ni fusionar/borrar su propio doc.
                    if (tiktokHandle !== webUser) {
                        // 1. Crear el vínculo en systemConfig/userAliases (Compatibilidad Legacy)
                        await setDoc(doc(econDb, 'systemConfig', 'userAliases'), {
                            [tiktokHandle]: webUser
                        }, { merge: true });

                        // 1.1 Crear el vínculo en la colección userAliases (Real-time para la Web)
                        await setDoc(doc(econDb, 'userAliases', tiktokHandle), {
                            aliasedTo: webUser,
                            updatedAt: serverTimestamp()
                        });
                        
                        // Actualizar mapas en memoria inmediatamente
                        USER_ALIASES_MAP[tiktokHandle] = webUser;
                        if (badgeSets && badgeSets.aliases) {
                            badgeSets.aliases.set(tiktokHandle, webUser);
                        }

                        // Invalidar cachés antes y después de la fusión para evitar escrituras a la cuenta vieja
                        invalidateUserEconomyCaches(tiktokHandle, webUser, userId, rawWebUser);

                        // 1.2 MIGRACIÓN AUTOMÁTICA DE DATOS
                        await mergeTwoUsers(tiktokHandle, webUser);
                    } else {
                        // Asegurar que la colección userAliases dispare confirmación si la web escucha vínculos
                        await setDoc(doc(econDb, 'userAliases', tiktokHandle), {
                            aliasedTo: webUser,
                            updatedAt: serverTimestamp()
                        });
                        invalidateUserEconomyCaches(tiktokHandle, webUser, userId, rawWebUser);
                    }

                    // 2. Marcar en userStats del usuario web para búsqueda reversa rápida
                    try {
                        await setDoc(doc(econDb, 'userStats', webUser), {
                            tiktokId: tiktokHandle,
                            tiktokDisplayName: displayName,
                            lastLinkedAt: serverTimestamp()
                        }, { merge: true });
                    } catch (e) {
                        console.warn(`Error actualizando tiktokId en userStats/${webUser}:`, e.message);
                    }

                    // 3. Eliminar el código usado para que no se pueda reutilizar (seguridad)
                    if (typeof deleteDoc === 'function') {
                        await deleteDoc(linkDocRef);
                    }

                    // 4. Notificar éxito
                    console.log(`✅ ¡VINCULACIÓN EXITOSA! @${tiktokHandle} -> ${webUser}`);
                    
                    const linkNotif = {
                        type: 'success',
                        user: displayName,
                        message: `✅ Cuenta vinculada con ${webUser}`,
                        timestamp: serverTimestamp()
                    };
                    if (db && typeof addDoc === 'function' && typeof collection === 'function') {
                        await addDoc(collection(db, 'notifications'), linkNotif);
                    } else if (rtdb) {
                        mirrorNotificationToRtdb(`link_${Date.now()}`, { type: 'success', user: displayName, message: linkNotif.message });
                    }
                }
            } catch (e) {
                console.error(`Error procesando vinculación de ${displayName}:`, e);
            }
            return;
        }

        // --- COMANDOS DE RULETA (NUEVO) ---
        const isRouletteSpinCmd = lowerMsg === '!girar' || lowerMsg === '!spin';
        const isRouletteResetCmd = lowerMsg === '!ruleta_reset' || lowerMsg === '!reset_ruleta';

        if ((isRouletteSpinCmd || isRouletteResetCmd) && (isModerator || isStreamer)) {
            try {
                if (db && typeof addDoc === 'function' && typeof collection === 'function') {
                    await addDoc(collection(db, 'notifications'), {
                        type: isRouletteSpinCmd ? 'roulette_spin' : 'roulette_reset',
                        user: displayName,
                        message: isRouletteSpinCmd ? `🎲 @${displayName} inició el giro` : `🔄 @${displayName} reinició la ruleta`,
                        timestamp: serverTimestamp()
                    });
                    console.log(`🎰 Comando de ruleta procesado: ${lowerMsg} por ${displayName}`);
                }
            } catch (e) {
                console.error(`Error enviando comando de ruleta:`, e);
            }
            return;
        }

        // --- COMANDO DE RESETEAR LIKES (!reset_likes o !reiniciar_likes) ---
        const isResetLikesCmd = lowerMsg === '!reset_likes' || lowerMsg === '!reiniciar_likes';
        if (isResetLikesCmd && (isModerator || isStreamer)) {
            try {
                console.log(`🔄 Comando de reinicio de likes recibido de @${displayName}`);
                resetLikeTracking({ resetSession: true, resetTopLiker: true });
                await recalculateLikerRanks();
                syncSessionCountersToFirestore(true);
                await updateGlobalTopLiker('N/D', 0);

                if (db && typeof addDoc === 'function' && typeof collection === 'function') {
                    await addDoc(collection(db, 'notifications'), {
                        type: 'success',
                        user: displayName,
                        message: `🔄 @${displayName} reinició la sesión de likes`,
                        timestamp: serverTimestamp()
                    });
                }
            } catch (e) {
                console.error('Error al procesar comando de reset_likes:', e);
            }
            return;
        }

        // --- COMANDOS DE ADIVINA LA CARTA (!carta para host/mod, !card <num> para jugadores) ---
        const trimmedChatMsg = String(msg || '').trim();
        const cardAdminMatch = trimmedChatMsg.match(/^[!/.]carta(?:\s+(cancelar|stop|off|\d{1,3}))?[!?.]*$/i);
        if (cardAdminMatch && (isModerator || isStreamer)) {
            const arg = String(cardAdminMatch[1] || '').toLowerCase();
            if (arg === 'cancelar' || arg === 'stop' || arg === 'off') {
                cancelMysteryCardRound(displayName || userId);
                return;
            }
            // Si ya hay carta activa y el host escribió un número (ej. !carta 14), dejarlo jugar abajo
            if (!(mysteryCardState.status === 'active' && /^\d{1,3}$/.test(arg))) {
                const customMax = /^\d{1,3}$/.test(arg) ? Math.max(5, Math.min(200, Number(arg))) : undefined;
                startMysteryCardRound({
                    trigger: 'chat_admin',
                    launchedBy: displayName || userId,
                    force: true,
                    maxNumber: customMax
                });
                return;
            }
        }

        const cardGuessMatch = trimmedChatMsg.match(/^(?:[!/.]?(?:zr\s+)?card|[!/.]carta)\s+#?(\d{1,3})[!?.]*$/i);
        if (cardGuessMatch) {
            if (mysteryCardState.status === 'active') {
                handleMysteryCardGuess({
                    userId,
                    displayName,
                    profilePic,
                    rawGuess: cardGuessMatch[1]
                }).catch((err) => console.error('❌ [!card] Error procesando intento:', err));
            }
            return;
        }

        // --- COMANDOS DE TICKET DE RULETA (!zr ticket / zr ticket / !zr ticker / !zr tiquet / !zr ticketx3) ---
        const isSingleTicketCmd = /^[!/.]?zr\s+(?:ticke[tr]s?|tiquets?|tikets?)[!?.]*$/i.test(trimmedChatMsg);
        const isTripleTicketCmd = /^[!/.]?zr\s+(?:ticke[tr]s?|tiquets?|tikets?)\s*x\s*3[!?.]*$/i.test(trimmedChatMsg);
        if (isSingleTicketCmd || isTripleTicketCmd) {
            const rewardId = isTripleTicketCmd ? 'roulette_spin_3' : 'roulette_spin_1';
            const spinsToAdd = isTripleTicketCmd ? 3 : 1;
            const cmdLabel = isTripleTicketCmd ? '!zr ticketx3' : '!zr ticket';
            try {
                const initialLiveState = await getRouletteLiveStateForTicket();
                if (!initialLiveState.active) {
                    console.log(`🎟️ [${cmdLabel}] Ignorado: la ruleta no está activa (@${displayName || userId})`);
                    return;
                }

                if (!db || typeof getDoc !== 'function' || typeof doc !== 'function' || typeof collection !== 'function' || typeof writeBatch !== 'function') {
                    console.warn(`⚠️ [${cmdLabel}] Firestore no disponible para procesar ticket de @${displayName || userId}`);
                    return;
                }

                const resolvedUser = await getCanonicalUserKey(userId, displayName);
                const userKey = String((resolvedUser && resolvedUser.userKey) || userId || '').trim().replace(/^@/, '').toLowerCase();
                const displayNameBest = String((resolvedUser && resolvedUser.displayName) || displayName || userKey).trim();
                const tiktokHandle = String(userId || '').trim().replace(/^@/, '').toLowerCase();

                if (!userKey) return;

                const enqueueRes = enqueueRouletteTicketTask(userKey, async () => {
                    const liveState = await getRouletteLiveStateForTicket();
                    if (!liveState.active) {
                        console.log(`🎟️ [${cmdLabel}] Ignorado en cola: la ruleta se desactivó (@${displayNameBest})`);
                        return;
                    }

                    const now = Date.now();
                    const localDayKey = getLocalDayKey();
                    const activeRoundId = String(liveState.roundId || '').trim();

                    if (isRouletteSpinInProgress(liveState)) {
                        await handleRouletteTicketDenied({
                            userKey,
                            displayNameBest,
                            tiktokHandle,
                            profilePic,
                            reason: 'wheel_spinning',
                            currentPoints: 0,
                            nextCost: 0,
                            alreadyBought: 0,
                            spinsRequested: spinsToAdd,
                            remainingSlots: MAX_ROULETTE_TICKETS_PER_ROUND,
                            localDayKey,
                            roundId: activeRoundId
                        });
                        return;
                    }

                    const existingSpamEntry = rouletteDeniedSpamMap.get(userKey);
                    const sameRoundSpam = existingSpamEntry && (!activeRoundId || !existingSpamEntry.roundId || existingSpamEntry.roundId === activeRoundId);
                    if (sameRoundSpam && now < existingSpamEntry.mutedUntil) {
                        if (existingSpamEntry.reason === 'limit_reached' && existingSpamEntry.day === localDayKey) {
                            console.log(`🔇 [${cmdLabel}] Anti-spam silencioso para @${displayNameBest}`);
                            return;
                        }
                        const lastGateAt = Math.max(existingSpamEntry.lastNotifiedAt || 0, existingSpamEntry.lastCheckedAt || 0);
                        const sameOrHigherTier = !existingSpamEntry.lastDeniedSpins || spinsToAdd >= existingSpamEntry.lastDeniedSpins;
                        if (
                            sameOrHigherTier &&
                            (existingSpamEntry.reason === 'insufficient_points' || existingSpamEntry.reason === 'limit_exceeded_pack') &&
                            (now - lastGateAt) < ROULETTE_INSUFFICIENT_RECHECK_MS
                        ) {
                            console.log(`🔇 [${cmdLabel}] Anti-spam silencioso para @${displayNameBest}`);
                            return;
                        }
                    }

                    const ticketCfg = await getRouletteTicketConfig(rewardId);
                    const fallbackBaseCost = isTripleTicketCmd ? 200 : 75;
                    const fallbackRewardName = isTripleTicketCmd ? '3 ESPACIOS EN RULETA' : 'ESPACIO EN RULETA';
                    const baseCost = Math.max(1, Math.floor(Number(ticketCfg && ticketCfg.cost) || fallbackBaseCost));
                    const ticketRewardName = String((ticketCfg && ticketCfg.name) || fallbackRewardName).trim() || fallbackRewardName;

                    const alreadyBought = await getUserRouletteTicketsInRound(userKey, tiktokHandle, localDayKey, activeRoundId);
                    const remainingSlots = Math.max(0, MAX_ROULETTE_TICKETS_PER_ROUND - alreadyBought);
                    if (alreadyBought + spinsToAdd > MAX_ROULETTE_TICKETS_PER_ROUND) {
                        const limitNextCost = Math.round(baseCost * (1 + ROULETTE_TICKET_STEP_PCT * alreadyBought));
                        const limitReason = remainingSlots === 0 ? 'limit_reached' : 'limit_exceeded_pack';
                        await handleRouletteTicketDenied({
                            userKey,
                            displayNameBest,
                            tiktokHandle,
                            profilePic,
                            reason: limitReason,
                            currentPoints: 0,
                            nextCost: limitNextCost,
                            alreadyBought,
                            spinsRequested: spinsToAdd,
                            remainingSlots,
                            localDayKey,
                            roundId: activeRoundId
                        });
                        return;
                    }

                    const nextCost = Math.round(baseCost * (1 + ROULETTE_TICKET_STEP_PCT * alreadyBought));

                    // Re-verificar en fresco que la ruleta siga activa, no esté girando y siga en la misma ronda justo antes de cobrar
                    const freshLiveState = await getRouletteLiveStateForTicket({ fresh: true });
                    if (!freshLiveState.active) {
                        console.log(`🎟️ [${cmdLabel}] Cancelado antes de cobrar: la ruleta se desactivó (@${displayNameBest})`);
                        return;
                    }
                    if (isRouletteSpinInProgress(freshLiveState)) {
                        await handleRouletteTicketDenied({
                            userKey,
                            displayNameBest,
                            tiktokHandle,
                            profilePic,
                            reason: 'wheel_spinning',
                            currentPoints: 0,
                            nextCost,
                            alreadyBought,
                            spinsRequested: spinsToAdd,
                            remainingSlots,
                            localDayKey,
                            roundId: freshLiveState.roundId || activeRoundId
                        });
                        return;
                    }
                    const finalRoundId = String(freshLiveState.roundId || activeRoundId || '').trim();
                    if (activeRoundId && finalRoundId && finalRoundId !== activeRoundId) {
                        console.log(`🎟️ [${cmdLabel}] Cancelado sin cobro: la ronda cambió justo antes de confirmar (@${displayNameBest})`);
                        return;
                    }

                    const ticketNumber = alreadyBought + spinsToAdd;
                    const priceStepPct = Math.round(ROULETTE_TICKET_STEP_PCT * alreadyBought * 100);
                    const nowIso = new Date().toISOString();

                    await ensureEconomyAuth();
                    const econDb = getEconomyDb();
                    const userRef = doc(econDb, 'userStats', userKey);
                    const tiktokUserRef = (tiktokHandle && tiktokHandle !== userKey) ? doc(econDb, 'userStats', tiktokHandle) : null;
                    const reqRef = doc(collection(econDb, 'rewardRequests'));
                    const notifRef = doc(collection(db, 'notifications'));

                    // Lectura fresca estricta desde servidor (jamás devuelve falso "0 pts" de caché local) + writeBatch con increment atómico
                    const userSnap = await getUserStatsFresh(userRef, { strict: true });
                    if (!userSnap) {
                        console.warn(`⚠️ [${cmdLabel}] Omitido sin cobro ni aviso falso: lectura de saldo temporalmente no disponible para @${displayNameBest} (${userKey})`);
                        return;
                    }
                    const userData = (typeof userSnap.exists === 'function' && userSnap.exists()) ? (userSnap.data() || {}) : {};
                    const rawPoints = Number(userData.totalPoints || 0);
                    const currentPoints = Number.isFinite(rawPoints) ? Math.max(0, Math.floor(rawPoints)) : 0;

                    if (currentPoints < nextCost) {
                        await handleRouletteTicketDenied({
                            userKey,
                            displayNameBest,
                            tiktokHandle,
                            profilePic,
                            reason: 'insufficient_points',
                            currentPoints,
                            nextCost,
                            alreadyBought,
                            spinsRequested: spinsToAdd,
                            remainingSlots,
                            localDayKey,
                            roundId: finalRoundId
                        });
                        return;
                    }

                    const newTotalPoints = Math.max(0, currentPoints - nextCost);
                    const batch = writeBatch(econDb);
                    const reqPayload = {
                        id: reqRef.id,
                        userId: displayNameBest,
                        displayName: displayNameBest,
                        userKey: userKey,
                        tiktokId: tiktokHandle,
                        profilePic: profilePic || '',
                        rewardId: rewardId,
                        rewardName: ticketRewardName,
                        cost: nextCost,
                        ticketNumber: ticketNumber,
                        maxTickets: MAX_ROULETTE_TICKETS_PER_ROUND,
                        priceStepPct: priceStepPct,
                        status: 'approved',
                        autoApproved: true,
                        processedAt: nowIso,
                        timestamp: nowIso,
                        description: `Compra de ${spinsToAdd === 1 ? '1 espacio' : `${spinsToAdd} espacios`} para esta ruleta mediante ${cmdLabel} (${ticketNumber}/${MAX_ROULETTE_TICKETS_PER_ROUND}, ${nextCost} pts · válido 1 ruleta).`,
                        day: localDayKey,
                        rouletteRoundId: finalRoundId,
                        rouletteTicketScope: 'single_round',
                        rouletteSpinsTotal: spinsToAdd,
                        rouletteSpinsRemaining: spinsToAdd,
                        source: 'tiktok_chat',
                        profileOrigin: activeProfile
                    };

                    // a) Documento en rewardRequests en cartera compartida (compatible con lista.js y roulette.js)
                    batch.set(reqRef, reqPayload);

                    // b) Descuento atómico con increment() en userStats/<userKey> (no pisa likes/regalos concurrentes)
                    const ticketUserPayload = {
                        totalPoints: increment(-nextCost),
                        lastEconomyActivityAt: serverTimestamp(),
                        lastActiveAt: serverTimestamp(),
                        updatedAt: serverTimestamp()
                    };
                    if (isGamingEconomyOrigin()) {
                        ticketUserPayload.gamezRouletteSpent = increment(nextCost);
                        ticketUserPayload.gamezPointsNet = increment(-nextCost);
                    }
                    batch.set(userRef, ticketUserPayload, { merge: true });

                    let syncedTiktokHandle = false;
                    if (tiktokUserRef) {
                        try {
                            const tiktokUserSnap = await getUserStatsFresh(tiktokUserRef);
                            if (tiktokUserSnap && typeof tiktokUserSnap.exists === 'function' && tiktokUserSnap.exists()) {
                                batch.set(tiktokUserRef, {
                                    totalPoints: newTotalPoints,
                                    _pointsMirroredFrom: userKey,
                                    lastActiveAt: serverTimestamp(),
                                    updatedAt: serverTimestamp()
                                }, { merge: true });
                                syncedTiktokHandle = true;
                            }
                        } catch (syncHandleErr) {
                            console.warn(`⚠️ [${cmdLabel}] No se pudo verificar userStats/${tiktokHandle}:`, syncHandleErr.message);
                        }
                    }

                    const ticketNotifPayload = {
                        type: 'reward',
                        subtype: 'roulette_ticket',
                        rewardId: rewardId,
                        spinsAdded: spinsToAdd,
                        user: displayNameBest,
                        uniqueId: tiktokHandle,
                        profilePic: profilePic || '',
                        points: -nextCost,
                        cost: nextCost,
                        remainingPoints: newTotalPoints,
                        ticketNumber: ticketNumber,
                        maxTickets: MAX_ROULETTE_TICKETS_PER_ROUND,
                        roundId: finalRoundId,
                        message: `✓ @${displayNameBest} +${spinsToAdd} ${spinsToAdd === 1 ? 'espacio' : 'espacios'} (${ticketNumber}/${MAX_ROULETTE_TICKETS_PER_ROUND} · esta ruleta) · -${nextCost} pts`,
                        timestamp: serverTimestamp()
                    };

                    // c) Notificación visual en notifications (si econDb === db va en el mismo batch; si es cartera compartida, se escribe al overlay del perfil activo)
                    if (econDb === db) {
                        batch.set(notifRef, ticketNotifPayload);
                    }

                    await batch.commit();
                    rememberUserPoints(userKey, newTotalPoints);
                    mirrorNotificationToRtdb(notifRef.id, ticketNotifPayload);

                    if (econDb !== db && db) {
                        setDoc(doc(db, 'rewardRequests', reqRef.id), reqPayload, { merge: true }).catch(() => {});
                        setDoc(notifRef, ticketNotifPayload).catch(() => {});
                    }

                    // Limpiar estado anti-spam al concretar una compra exitosa
                    rouletteDeniedSpamMap.delete(userKey);
                    if (tiktokHandle && tiktokHandle !== userKey) {
                        rouletteDeniedSpamMap.delete(tiktokHandle);
                    }

                    if (typeof scheduleSyncUserStatsToRtdb === 'function') {
                        scheduleSyncUserStatsToRtdb(userKey);
                        if (syncedTiktokHandle) {
                            scheduleSyncUserStatsToRtdb(tiktokHandle);
                        }
                    }

                    console.log(`🎟️ [${cmdLabel}] ✅ @${displayNameBest} agregó +${spinsToAdd} ${spinsToAdd === 1 ? 'espacio' : 'espacios'} (${ticketNumber}/${MAX_ROULETTE_TICKETS_PER_ROUND} en ronda ${finalRoundId || 'actual'}, +${priceStepPct}%) · -${nextCost} pts | saldo: ${currentPoints} -> ${newTotalPoints}`);
                });

                if (!enqueueRes.accepted) {
                    console.log(`⏳ [${cmdLabel}] Cola llena (${enqueueRes.queued}) para @${displayNameBest} (${userKey})`);
                }
            } catch (e) {
                console.error(`❌ [${cmdLabel}] Error procesando compra de espacio para @${displayName || userId}:`, e);
            }
            return;
        }

        // --- MINIJUEGO TRAGAMONEDAS (!zr ludo / zr ludo / !zr ludo <apuesta>) ---
        const ludoMatch = trimmedChatMsg.match(/^[!/.]?zr\s+ludo(?:\s+(\d+)(?:\s*(?:pts|puntos))?)?[!?.]*$/i);
        if (ludoMatch) {
            try {
                if (overlayAlertsConfig && overlayAlertsConfig.ludoOverlayEnabled === false) {
                    console.log(`🎰 [!zr ludo] Ignorado: minijuego desactivado (@${displayName || userId})`);
                    return;
                }

                if (!db || typeof getDoc !== 'function' || typeof doc !== 'function' || typeof collection !== 'function' || typeof writeBatch !== 'function') {
                    console.warn(`⚠️ [!zr ludo] Firestore no disponible para @${displayName || userId}`);
                    return;
                }

                const defaultBet = Math.max(1, Math.floor(Number(overlayAlertsConfig && overlayAlertsConfig.ludoDefaultBet) || 30));
                const minBet = Math.max(1, Math.floor(Number(overlayAlertsConfig && overlayAlertsConfig.ludoMinBet) || 10));
                const maxBet = Math.max(minBet, Math.floor(Number(overlayAlertsConfig && overlayAlertsConfig.ludoMaxBet) || 500));
                const cooldownSec = Math.max(2, Math.floor(Number(overlayAlertsConfig && overlayAlertsConfig.ludoCooldownSeconds) || 8));
                const requestedBet = ludoMatch[1] ? Math.floor(Number(ludoMatch[1])) : defaultBet;

                const resolvedUser = await getCanonicalUserKey(userId, displayName);
                const userKey = String((resolvedUser && resolvedUser.userKey) || userId || '').trim().replace(/^@/, '').toLowerCase();
                const displayNameBest = String((resolvedUser && resolvedUser.displayName) || displayName || userKey).trim();
                const tiktokHandle = String(userId || '').trim().replace(/^@/, '').toLowerCase();
                if (!userKey) return;

                if (ludoPlayLocks.has(userKey)) {
                    console.log(`⏳ [!zr ludo] Jugada concurrente ignorada para @${displayNameBest}`);
                    return;
                }

                const nowMs = Date.now();
                const lastPlay = ludoCooldownMap.get(userKey) || 0;
                const elapsedMs = nowMs - lastPlay;
                if (elapsedMs < cooldownSec * 1000) {
                    const waitSec = Math.ceil((cooldownSec * 1000 - elapsedMs) / 1000);
                    await emitLudoDenied({
                        userKey,
                        displayNameBest,
                        tiktokHandle,
                        profilePic,
                        bet: requestedBet,
                        reason: 'cooldown',
                        message: `✕ Espera ${waitSec}s para volver a tirar`
                    });
                    return;
                }

                if (!Number.isFinite(requestedBet) || requestedBet < minBet || requestedBet > maxBet) {
                    await emitLudoDenied({
                        userKey,
                        displayNameBest,
                        tiktokHandle,
                        profilePic,
                        bet: Number.isFinite(requestedBet) ? requestedBet : defaultBet,
                        reason: 'bet_out_of_range',
                        message: `✕ Apuesta permitida: ${minBet} a ${maxBet} pts`
                    });
                    return;
                }

                ludoPlayLocks.add(userKey);
                const accepted = enqueueLudoServerTask(async () => {
                    try {
                        // Re-verificar cooldown y estado activo al tomar turno en la cola
                        if (overlayAlertsConfig && overlayAlertsConfig.ludoOverlayEnabled === false) return;
                        const nowInQueue = Date.now();
                        const prevPlay = ludoCooldownMap.get(userKey) || 0;
                        if ((nowInQueue - prevPlay) < cooldownSec * 1000) return;

                        await ensureEconomyAuth();
                        const econDb = getEconomyDb();
                        const userRef = doc(econDb, 'userStats', userKey);
                        const tiktokUserRef = (tiktokHandle && tiktokHandle !== userKey) ? doc(econDb, 'userStats', tiktokHandle) : null;
                        const notifRef = doc(collection(db, 'notifications'));

                        // Lectura autoritativa estricta desde servidor (jamás devuelve falso "0 pts" de caché local) + writeBatch con increment() atómico
                        const userSnap = await getUserStatsFresh(userRef, { strict: true });
                        if (!userSnap) {
                            console.warn(`⚠️ [!zr ludo] Omitido sin cobro ni aviso falso: lectura de saldo temporalmente no disponible para @${displayNameBest} (${userKey})`);
                            // Avisar discretamente por RTDB (máx 1 vez cada 30s) si Firestore está en 429 para que no parezca que el bot se trabó
                            const nowQuotaNotice = Date.now();
                            if (rtdb && (!global._lastLudoQuotaNoticeMs || (nowQuotaNotice - global._lastLudoQuotaNoticeMs) >= 30000)) {
                                global._lastLudoQuotaNoticeMs = nowQuotaNotice;
                                mirrorNotificationToRtdb(`ludo_busy_${nowQuotaNotice}`, {
                                    type: 'ludo_denied',
                                    userKey: userKey,
                                    user: displayNameBest,
                                    uniqueId: tiktokHandle,
                                    profilePic: profilePic || '',
                                    bet: requestedBet,
                                    reason: 'quota_429',
                                    message: `⏳ Banco de puntos ocupado (cuota Firebase), reintenta en unos segundos`
                                });
                            }
                            return;
                        }
                        const userData = (typeof userSnap.exists === 'function' && userSnap.exists()) ? (userSnap.data() || {}) : {};
                        const rawPoints = Number(userData.totalPoints || 0);
                        const currentPoints = Number.isFinite(rawPoints) ? Math.max(0, Math.floor(rawPoints)) : 0;

                        if (currentPoints < requestedBet) {
                            console.log(`🔍 [!zr ludo] Saldo insuficiente verificado en servidor: key="${userKey}" exists=${userSnap.exists()} totalPoints=${userData.totalPoints} pedido=${requestedBet}`);
                            await emitLudoDenied({
                                userKey,
                                displayNameBest,
                                tiktokHandle,
                                profilePic,
                                bet: requestedBet,
                                reason: 'insufficient_points',
                                message: `✕ Puntos insuficientes (${currentPoints}/${requestedBet} pts)`
                            });
                            return;
                        }

                        const result = rollLudoSlots(requestedBet);
                        const newTotalPoints = Math.max(0, currentPoints - requestedBet + result.payout);
                        const spinTsMs = Date.now();
                        const spinRecord = {
                            id: notifRef.id,
                            bet: requestedBet,
                            payout: result.payout,
                            netDelta: result.netDelta,
                            multiplier: result.multiplier,
                            tier: result.tier,
                            reels: result.reels,
                            ts: spinTsMs
                        };
                        const prevRecentSpins = Array.isArray(userData.recentLudoSpins) ? userData.recentLudoSpins : [];
                        const nextRecentSpins = [spinRecord, ...prevRecentSpins.filter(x => x && x.id !== spinRecord.id)].slice(0, 30);

                        const resultSummary = result.payout > 0
                            ? `🎰 @${displayNameBest} ${result.icons.join('')} ganó +${result.payout} pts (apuesta ${requestedBet}, x${result.multiplier})`
                            : `🎰 @${displayNameBest} ${result.icons.join('')} sin premio (-${requestedBet} pts)`;

                        const batch = writeBatch(econDb);
                        const ludoUpdatePayload = {
                            totalPoints: increment(result.netDelta),
                            totalLudoSpins: increment(1),
                            totalLudoBet: increment(requestedBet),
                            totalLudoPayout: increment(result.payout),
                            totalLudoNet: increment(result.netDelta),
                            recentLudoSpins: nextRecentSpins,
                            lastEconomyActivityAt: serverTimestamp(),
                            lastActiveAt: serverTimestamp(),
                            updatedAt: serverTimestamp()
                        };
                        if (isGamingEconomyOrigin()) {
                            ludoUpdatePayload.gamezLudoSpins = increment(1);
                            ludoUpdatePayload.gamezLudoNet = increment(result.netDelta);
                            ludoUpdatePayload.gamezPointsNet = increment(result.netDelta);
                        }
                        batch.set(userRef, ludoUpdatePayload, { merge: true });

                        let syncedTiktokHandle = false;
                        if (tiktokUserRef) {
                            try {
                                const tiktokUserSnap = await getUserStatsFresh(tiktokUserRef);
                                if (tiktokUserSnap && typeof tiktokUserSnap.exists === 'function' && tiktokUserSnap.exists()) {
                                    batch.set(tiktokUserRef, {
                                        totalPoints: newTotalPoints,
                                        _pointsMirroredFrom: userKey,
                                        lastActiveAt: serverTimestamp(),
                                        updatedAt: serverTimestamp()
                                    }, { merge: true });
                                    syncedTiktokHandle = true;
                                }
                            } catch (syncErr) {
                                console.warn(`⚠️ [!zr ludo] Error verificando userStats/${tiktokHandle}:`, syncErr.message);
                            }
                        }

                        const ludoSpinPayload = {
                            type: 'ludo_spin',
                            userKey: userKey,
                            user: displayNameBest,
                            uniqueId: tiktokHandle,
                            profilePic: profilePic || '',
                            bet: requestedBet,
                            payout: result.payout,
                            netDelta: result.netDelta,
                            multiplier: result.multiplier,
                            tier: result.tier,
                            reels: result.reels,
                            remainingPoints: newTotalPoints,
                            message: resultSummary,
                            timestamp: serverTimestamp()
                        };

                        if (econDb === db) {
                            batch.set(notifRef, ludoSpinPayload);
                        }

                        await batch.commit();
                        rememberUserPoints(userKey, newTotalPoints);
                        // Si la Carta Misteriosa está ocupando el hueco de Ludo, encolar esta tirada para liberarla apenas termine la Carta
                        if (isMysteryCardBlockingLudo()) {
                            if (deferredLudoPayloads.length < 30) {
                                deferredLudoPayloads.push({ id: notifRef.id, payload: ludoSpinPayload });
                            }
                            console.log(`🃏 [Carta activa] Tirada de !zr ludo de @${displayNameBest} encolada (${deferredLudoPayloads.length} en espera)`);
                        } else {
                            // Espejar siempre la tirada por RTDB (0 cuota Firestore) para que gire al instante en TikTok Live Studio
                            mirrorNotificationToRtdb(notifRef.id, ludoSpinPayload);
                        }
                        if (econDb !== db && db) {
                            setDoc(notifRef, ludoSpinPayload).catch(() => {});
                        }

                        if (ludoCooldownMap.size > 3000) {
                            const oldest = ludoCooldownMap.keys().next().value;
                            if (oldest !== undefined) ludoCooldownMap.delete(oldest);
                        }
                        ludoCooldownMap.set(userKey, Date.now());
                        ludoDeniedCooldownMap.delete(userKey);

                        if (typeof scheduleSyncUserStatsToRtdb === 'function') {
                            scheduleSyncUserStatsToRtdb(userKey);
                            if (syncedTiktokHandle) {
                                scheduleSyncUserStatsToRtdb(tiktokHandle);
                            }
                        }

                        console.log(`🎰 [!zr ludo] ${resultSummary} | saldo: ${currentPoints} -> ${newTotalPoints} | cola srv: ${ludoPendingTxQueue.length}`);
                    } finally {
                        ludoPlayLocks.delete(userKey);
                    }
                });
                if (!accepted) {
                    ludoPlayLocks.delete(userKey);
                    console.log(`⏳ [!zr ludo] Cola global saturada (${LUDO_MAX_PENDING_QUEUE}), jugada ignorada sin cobro para @${displayNameBest}`);
                }
            } catch (e) {
                console.error(`❌ [!zr ludo] Error procesando jugada de @${displayName || userId}:`, e);
            }
            return;
        }

        const aliases = getSrAliases();
        const parsed = parseSrCommand(msg, aliases);
        if (parsed) {
            if (isReservedZrSubcommand(parsed.query)) {
                console.log(`🛡️ [ZR] Comando reservado de juego/ticket ignorado como canción (@${displayName}): "${parsed.query}"`);
                return;
            }
            
            console.log(`📝 Comando detectado de ${displayName} (${userId}): ${msg}`);
            
            // --- Rate-limit de SR por usuario (máximo 1 pedido cada 15 segundos) ---
            if (!isStreamer && !isModerator) {
                const now = Date.now();
                const lastRequest = srRateLimit.get(userId) || 0;
                if (now - lastRequest < SR_COOLDOWN_MS) {
                    const remaining = Math.ceil((SR_COOLDOWN_MS - (now - lastRequest)) / 1000);
                    console.log(`⏳ @${displayName} está en cooldown para pedir canciones. Espera ${remaining}s.`);
                    return;
                }
                if (srRateLimit.size >= 2000 && !srRateLimit.has(userId)) {
                    const firstKey = srRateLimit.keys().next().value;
                    srRateLimit.delete(firstKey);
                }
                srRateLimit.set(userId, now);
            }
            
            // Log de depuración para permisos
            if (requireVip && !isVipFinal) {
                console.log(`🔍 DEBUG PERMISOS: ReqVIP=${requireVip}, UserVIP=${isVipFinal} (Sub=${isSubscriber}, Mod=${isModerator}, Fan=${isSuperFan})`);
                console.log(`🚫 ${displayName} intentó pedir, pero no tiene permiso.`);
                pushSrEvent({ source: 'chat', user: userId, displayName, userId, query: msg, isVip: isVipFinal, accepted: false, denied: 'notVip' });
                return;
            }

            const rawQuery = parsed.query;
            if (rawQuery.length > 0) {
                const cleanQuery = rawQuery.trim();
                
                // --- IGNORAR EJEMPLOS ---
                const exampleToIgnore = String(config.ignoreExampleQuery || "artista cancion").trim().toLowerCase();
                if (cleanQuery.toLowerCase() === exampleToIgnore) {
                    console.log(`💡 Ejemplo detectado ("${cleanQuery}"), ignorando pedido.`);
                    return;
                }

                console.log(`📩 Pedido de ${displayName}: ${rawQuery}`);
                const resolvedUser = await getCanonicalUserKey(userId, displayName);
                const userKey = String(resolvedUser.userKey || userId || '').trim();
                const displayNameBest = String(resolvedUser.displayName || displayName || '').trim();
                const result = await handleSongRequest(userKey, cleanQuery, { 
                    userId, 
                    displayName: displayNameBest, 
                    rawQuery, 
                    source: 'tiktokChat',
                    profilePhoto: profilePic // Pasar la foto de perfil al procesador
                });
                pushSrEvent({ source: 'chat', user: userKey, displayName: displayNameBest, userId, query: rawQuery, isVip: isVipFinal, accepted: !!result?.ok, queueSaved: !!result?.queueSaved, ciderSent: !!result?.ciderSent, ciderQueued: !!result?.ciderQueued, error: result?.ok ? '' : (result?.error || '') });
            }
        }
    });

    // REGALOS
    tiktokLiveConnection.on('gift', async (data) => {
        markTikTokEvent('gift');
        const { uniqueId: uid, nickname: displayName, profilePictureUrl: profilePic } = extractUserInfo(data);
        if (!uid) return;

        // Deduplicación a nivel de paquete Webcast (descarta paquetes idénticos por retransmisión)
        const pktId = String(data.msgId || data.id || (data.gift && data.gift.msg_id) || '');
        if (pktId && isDuplicate('gift_pkt_' + pktId)) {
            return;
        }

        // DIAGNOSTIC LOG FOR GIFTS (asíncrono con rotación automática a los 5 MB)
        try {
            const logEntry = {
                timestamp: new Date().toISOString(),
                giftName: data.giftName || '',
                giftId: data.giftId || data.gift?.id || '',
                diamondCount: data.diamondCount || '',
                giftDetails: data.gift || null,
                nickname: displayName,
                uniqueId: uid
            };
            const logPath = path.join(activeProfileDir, 'gift_logs.json');
            fs.stat(logPath, (statErr, stats) => {
                if (!statErr && stats && stats.size > 5 * 1024 * 1024) {
                    fs.rename(logPath, path.join(activeProfileDir, 'gift_logs.old.json'), () => {
                        fs.appendFile(logPath, JSON.stringify(logEntry) + '\n', () => {});
                    });
                } else {
                    fs.appendFile(logPath, JSON.stringify(logEntry) + '\n', () => {});
                }
            });
        } catch (e) {
            console.error('Error writing diagnostic gift log:', e);
        }

        const giftId = String(data.giftId || data.gift?.id || data.gift?.giftId || data.gift?.gift_id || 'gift');
        const groupId = String(data.groupId || data.gift?.groupId || data.giftDetails?.groupId || '');
        const giftName = data.giftName || data.giftDetails?.giftName || data.extendedGiftInfo?.name || data.gift?.name || data.gift?.giftName || '';
        const giftKey = normalizeComparableText(giftName);
        const coins = Number(
            data.diamondCount ||
            data.giftDetails?.diamondCount ||
            data.extendedGiftInfo?.diamond_count ||
            data.gift?.diamondCount ||
            0
        ) || 0;
        const newCount = Math.max(1, Number(data.repeatCount || data.repeatcount || (data.gift && data.gift.repeat_count) || 1) || 1);

        const rawGiftType = data.giftType !== undefined
            ? data.giftType
            : (data.gift && data.gift.gift_type !== undefined
                ? data.gift.gift_type
                : (data.giftDetails && data.giftDetails.giftType !== undefined
                    ? data.giftDetails.giftType
                    : (data.giftDetails && data.giftDetails.gift_type !== undefined
                        ? data.giftDetails.gift_type
                        : (data.extendedGiftInfo && data.extendedGiftInfo.type !== undefined
                            ? data.extendedGiftInfo.type
                            : 1))));
        const isGiftType1 = Number(rawGiftType) === 1;
        const isRepeatEnd = Boolean(
            data.repeatEnd === true || 
            data.repeatEnd === 1 || 
            data.repeat_end === 1 || 
            (data.giftDetails && data.giftDetails.repeat_end === 1) ||
            (data.gift && data.gift.repeat_end === 1)
        );
        const isGiftFinal = !isGiftType1 || isRepeatEnd;
        const isQuiereme = (
            giftKey === 'heartme' ||
            giftKey === 'quiereme' ||
            giftKey.includes('heartme') ||
            giftKey.includes('quiereme') ||
            Number(giftId) === 7934
        );

        // ── SEGUIMIENTO PRECISO DE RACHAS (STREAKS) ──
        if (!global.activeGiftStreaks) {
            global.activeGiftStreaks = new Map();
        }
        if (!global.giftCoinRemainder) {
            global.giftCoinRemainder = new Map();
        }

        let lastCount = 0;
        let delta = newCount;
        let streakObj = null;
        const nowMs = Date.now();

        if (isGiftType1) {
            const streakKey = groupId ? `${uid}_${giftId}_${groupId}` : `${uid}_${giftId}`;
            let existing = global.activeGiftStreaks.get(streakKey);

            // Si llega un paquete repeatEnd duplicado de una racha que acaba de terminar hace <5s, ignorar
            if (existing && existing.ended && isRepeatEnd && newCount === existing.lastCount && (nowMs - existing.updatedAt < 5000)) {
                return;
            }

            // Determinar si es una nueva racha
            const isNewStreak = !existing || existing.ended || (nowMs - existing.updatedAt > 15000) || (newCount < existing.lastCount && !isRepeatEnd);
            if (isNewStreak) {
                if (existing && existing.timer) {
                    clearTimeout(existing.timer);
                    existing.timer = null;
                    if (typeof existing.flushAlert === 'function' && !existing.alerted) {
                        existing.flushAlert();
                    }
                }
                existing = {
                    id: `${streakKey}_${nowMs}`,
                    lastCount: 0,
                    updatedAt: nowMs,
                    ended: false,
                    alerted: false,
                    timer: null,
                    flushAlert: null
                };
                global.activeGiftStreaks.set(streakKey, existing);

                if (global.activeGiftStreaks.size > 2000) {
                    const firstKey = global.activeGiftStreaks.keys().next().value;
                    const oldS = global.activeGiftStreaks.get(firstKey);
                    if (oldS && oldS.timer) clearTimeout(oldS.timer);
                    global.activeGiftStreaks.delete(firstKey);
                }
            }

            streakObj = existing;
            lastCount = streakObj.lastCount;

            if (newCount === lastCount && !isRepeatEnd) {
                // Paquete intermedio repetido con el mismo conteo
                return;
            }

            delta = Math.max(0, newCount - lastCount);
            streakObj.lastCount = Math.max(lastCount, newCount);
            streakObj.updatedAt = nowMs;

            if (isRepeatEnd) {
                streakObj.ended = true;
                if (streakObj.timer) {
                    clearTimeout(streakObj.timer);
                    streakObj.timer = null;
                }
            }
        }
        
        // Actualizar foto de perfil y niveles reales (separando SuperFan/Suscriptor pagado vs Club de Fans)
        const giftLevels = extractUserLevels(data);
        if (profilePic || giftLevels.memberLevel > 0 || giftLevels.gifterLevel > 0 || giftLevels.isSubscriber || giftLevels.isFansClub) {
            const extra = {};
            if (giftLevels.isSubscriber) {
                extra.isPaidSubscriber = true;
                extra.isSuperFan = true;
                extra.isSubscriber = true;
                grantSuperFanFromTikTok(uid, displayName).catch(() => {});
            }
            if (giftLevels.isFansClub || giftLevels.memberLevel > 0) extra.isFansClub = true;
            if (giftLevels.memberLevel > 0) extra.memberLevel = giftLevels.memberLevel;
            if (giftLevels.gifterLevel > 0) extra.gifterLevel = giftLevels.gifterLevel;
            updateUserProfilePic(uid, displayName, profilePic || null, extra);
        }

        // Marcar presencia activa en el live
        markUserPresent(uid);

        const effectiveCoins = isQuiereme ? Math.max(1, coins) : coins;
        const totalCoinsFromDelta = effectiveCoins * delta;
        if (totalCoinsFromDelta > 0) {
            const currentAmount = sessionDonations.get(uid) || 0;
            sessionDonations.set(uid, currentAmount + totalCoinsFromDelta);
        }
        sessionGifterDetails.set(uid, {
            username: uid,
            nickname: displayName,
            profilePictureUrl: profilePic || ''
        });
        
        if (delta > 0 || isGiftFinal) {
            console.log(`🎁 REGALO: "${giftName}" (ID: ${giftId}, x${streakObj ? streakObj.lastCount : newCount}, +${delta}) de ${displayName} — ${coins} diamantes c/u`);
        }

        try {
            const totalCoins = Number(sessionDonations.get(uid) || 0);
            const minVip = Number(config.minCoinsForVip) || 0;
            if (minVip > 0 && totalCoins >= minVip) tempVipUsers.add(uid);
            if (totalCoins >= 10) {
                const k = normalizeUserKeyForBadges(uid) || normalizeUserKeyForBadges(displayName);
                if (k) tempDonadorUsers.add(k);
            }
        } catch (_) {}
        
        // ── Otorgar insignia z0-Fan (se hace en el primer envío o en el evento final) ──
        if (isQuiereme && (lastCount === 0 || (isGiftFinal && delta > 0))) {
            try {
                await grantZ0FanFromTikTok(uid, displayName);
            } catch (e) {
                console.error('Error otorgando z0-Fan por regalo:', e);
            }
        }

        // ── Acumular en Top Quiéreme (usando delta en tiempo real para no perder nada) ──
        if (isQuiereme && delta > 0 && db) {
            try {
                const resolved = await getCanonicalUserKey(uid, displayName);
                const userKey = resolved.userKey || uid;
                const quiereUnitCoins = Math.max(1, Number(coins) || 1);
                const quiereCoins = quiereUnitCoins * delta;
                const econDb = getEconomyDb();
                const quiereRef = doc(econDb, 'userStats', userKey);
                const isGamingOrigin = isGamingEconomyOrigin();
                const quiereData = isGamingOrigin
                    ? {
                        gamezQuiereCount: increment(delta),
                        gamezQuiereCoins: increment(quiereCoins),
                        displayName: displayName,
                        lastActiveAt: serverTimestamp()
                    }
                    : {
                        quiereCount: increment(delta),
                        totalQuiereCoins: increment(quiereCoins),
                        displayName: displayName,
                        lastActiveAt: serverTimestamp()
                    };
                if (profilePic) quiereData.profilePic = profilePic;
                
                // Marcar membresía de Club de Fans al mandar Quiéreme (Heart Me) SIN mezclarlo con Suscriptor/SuperFan pagado
                // y SIN mezclar Game Z con el Hall of Fame de Música
                if (isGamingOrigin) {
                    quiereData.gamezIsFansClub = true;
                } else {
                    quiereData.isFansClub = true;
                }
                
                const { memberLevel: parsedMemberLevel, gifterLevel: parsedGifterLevel, isSubscriber: parsedIsPaidSub } = extractUserLevels(data);
                if (parsedIsPaidSub) {
                    if (isGamingOrigin) {
                        quiereData.gamezIsPaidSubscriber = true;
                        quiereData.gamezIsSuperFan = true;
                        quiereData.gamezIsSubscriber = true;
                    } else {
                        quiereData.isPaidSubscriber = true;
                        quiereData.isSuperFan = true;
                        quiereData.isSubscriber = true;
                    }
                    grantSuperFanFromTikTok(uid, displayName).catch(() => {});
                }
                const cached = userMetadataCache.get(userKey) || userMetadataCache.get(uid);
                let existingMemberLvl = Number(cached?.memberLevel || 0);
                if (existingMemberLvl === 0) {
                    try {
                        const existingSnap = await getDocFn(quiereRef);
                        if (existingSnap && typeof existingSnap.exists === 'function' && existingSnap.exists()) {
                            const exData = existingSnap.data() || {};
                            existingMemberLvl = Number(isGamingOrigin ? (exData.gamezMemberLevel || 0) : (exData.memberLevel || 0));
                        }
                    } catch (_) {}
                }

                const safeMemberLvl = Math.max(parsedMemberLevel || 0, existingMemberLvl || 0, 1);
                if (isGamingOrigin) {
                    quiereData.gamezMemberLevel = safeMemberLvl;
                } else {
                    quiereData.memberLevel = safeMemberLvl;
                }
                if (parsedGifterLevel > 0) quiereData.gifterLevel = parsedGifterLevel;
                
                await setDoc(quiereRef, quiereData, { merge: true });
                userMetadataCache.set(userKey, {
                    memberLevel: safeMemberLvl,
                    gifterLevel: Math.max(parsedGifterLevel || 0, Number(cached?.gifterLevel || 0)),
                    isSubscriber: Boolean(parsedIsPaidSub || cached?.isSubscriber),
                    isPaidSubscriber: Boolean(parsedIsPaidSub || cached?.isPaidSubscriber),
                    isSuperFan: Boolean(parsedIsPaidSub || cached?.isSuperFan),
                    isFansClub: true,
                    displayName: displayName,
                    profilePic: profilePic || cached?.profilePic || ''
                });
                console.log(`💜 Top Quiéreme: @${displayName} +${delta} (${quiereCoins} coins | Nv.${safeMemberLvl})`);
            } catch (e) {
                console.error('Error acumulando Top Quiéreme:', e);
            }
        }

        // Helper para enviar la notificación visual de regalo una única vez por regalo o racha
        const sendGiftAlertNotification = async (finalRepeatCount) => {
            if (!db) return;
            const actualCount = Math.max(1, Number(finalRepeatCount) || 1);
            const totalCoins = coins * actualCount;
            const minCoins = Number(overlayAlertsConfig.minCoinsAlert) || 1;
            
            if (totalCoins >= minCoins || isQuiereme) {
                try {
                    let msgTemplate = String(overlayAlertsConfig.giftsAlertMsg || "¡Gracias por {repeatCount}x {giftName}! 🎁");
                    let customMsg = msgTemplate
                        .replace(/{user}/g, displayName)
                        .replace(/{giftname}/g, giftName)
                        .replace(/{giftName}/g, giftName)
                        .replace(/{repeatCount}/g, actualCount)
                        .replace(/{repeatcount}/g, actualCount)
                        .replace(/{coins}/g, totalCoins)
                        .replace(/{total}/g, (sessionDonations.get(uid) || totalCoins).toLocaleString())
                        .replace(/{totalCoins}/g, (sessionDonations.get(uid) || totalCoins).toLocaleString());

                    let giftLocalIcon = '';
                    if (data.giftPictureUrl) {
                        try {
                            const urlParts = data.giftPictureUrl.split('/');
                            let lastPart = urlParts[urlParts.length - 1];
                            lastPart = lastPart.split('?')[0];
                            if (lastPart.endsWith('.image')) {
                                lastPart = lastPart.replace(/\.image$/, '.png');
                            } else if (!lastPart.endsWith('.png')) {
                                lastPart = lastPart + '.png';
                            }
                            giftLocalIcon = lastPart;
                        } catch (e) {
                            console.error('Error parsing giftPictureUrl:', e);
                        }
                    }

                    const resolvedGiftName = giftName || (isQuiereme ? 'Heart Me' : 'Regalo');
                    await addDoc(collection(db, 'notifications'), {
                        type: 'gift',
                        user: displayName,
                        uniqueId: uid,
                        profilePic: profilePic || '',
                        giftId: Number(giftId) || giftId,
                        giftName: resolvedGiftName,
                        isQuiereme: isQuiereme,
                        giftIcon: data.giftPictureUrl || '',
                        giftLocalIcon: giftLocalIcon || '',
                        coins: isQuiereme ? Math.max(actualCount, totalCoins) : totalCoins,
                        repeatCount: actualCount,
                        message: customMsg,
                        timestamp: serverTimestamp()
                    });
                } catch (e) {
                    console.error('Error guardando notificación de regalo en Firestore:', e);
                }
            }
        };

        if (streakObj) {
            const shouldAlertNow = !streakObj.alerted && (isGiftFinal || (isQuiereme && lastCount === 0));
            if (shouldAlertNow) {
                streakObj.alerted = true;
                if (streakObj.timer) {
                    clearTimeout(streakObj.timer);
                    streakObj.timer = null;
                }
                await sendGiftAlertNotification(streakObj.lastCount);
            } else if (!streakObj.alerted && !isGiftFinal) {
                // Fallback de 5s por si TikTok omite el paquete repeat_end: 1 al finalizar la racha
                if (streakObj.timer) clearTimeout(streakObj.timer);
                streakObj.flushAlert = () => {
                    if (!streakObj.alerted) {
                        streakObj.alerted = true;
                        streakObj.ended = true;
                        sendGiftAlertNotification(streakObj.lastCount).catch(() => {});
                    }
                };
                streakObj.timer = setTimeout(() => {
                    streakObj.timer = null;
                    if (streakObj.flushAlert) streakObj.flushAlert();
                }, 5000);
            }
        } else {
            // Regalo sin racha (gift_type !== 1): se alerta inmediatamente una sola vez
            await sendGiftAlertNotification(newCount);
        }

        // --- SISTEMA DE PUNTOS Y MONEDAS POR DONACIÓN ---
        // 1 punto por cada 10 monedas (residuo persistido en Firestore userStats.giftCoinRemainder + caché RAM)
        if (totalCoinsFromDelta > 0 && db) {
            try {
                await ensureEconomyAuth();
                const resolved = await getCanonicalUserKey(uid, displayName);
                const userKey = resolved.userKey || uid;
                const econDb = getEconomyDb();
                const userRef = doc(econDb, 'userStats', userKey);

                const nowGiftMs = Date.now();
                const cachedGiftRem = userGiftRemainderCache.get(userKey);
                let prevRem = 0;
                if (cachedGiftRem && (nowGiftMs - cachedGiftRem.fetchedAt) < GIFT_REMAINDER_CACHE_TTL_MS) {
                    prevRem = cachedGiftRem.remainder;
                } else if (global.giftCoinRemainder && global.giftCoinRemainder.has(userKey)) {
                    prevRem = Number(global.giftCoinRemainder.get(userKey) || 0);
                } else {
                    try {
                        const uSnap = await getDoc(userRef);
                        trackFirestoreRead(1);
                        if (uSnap && uSnap.exists()) {
                            const ud = uSnap.data() || {};
                            const rawGiftRem = Number(ud.giftCoinRemainder);
                            if (Number.isFinite(rawGiftRem) && rawGiftRem >= 0) {
                                prevRem = Math.floor(rawGiftRem);
                            }
                        }
                    } catch (_) {}
                }

                const accumulatedCoins = prevRem + totalCoinsFromDelta;
                const pointsFromGift = Math.floor(accumulatedCoins / 10);
                const nextGiftRemainder = accumulatedCoins % 10;
                if (global.giftCoinRemainder.size >= 5000 && !global.giftCoinRemainder.has(userKey)) {
                    const firstKey = global.giftCoinRemainder.keys().next().value;
                    global.giftCoinRemainder.delete(firstKey);
                }
                global.giftCoinRemainder.set(userKey, nextGiftRemainder);
                if (userGiftRemainderCache.size >= 5000 && !userGiftRemainderCache.has(userKey)) {
                    const firstCachedKey = userGiftRemainderCache.keys().next().value;
                    userGiftRemainderCache.delete(firstCachedKey);
                }
                userGiftRemainderCache.set(userKey, { remainder: nextGiftRemainder, fetchedAt: nowGiftMs });
                
                const giftUpdateData = {
                    totalCoinsDonated: increment(totalCoinsFromDelta),
                    giftCoinRemainder: nextGiftRemainder,
                    lastEconomyActivityAt: serverTimestamp(),
                    lastActiveAt: serverTimestamp(),
                    displayName: displayName
                };
                if (pointsFromGift > 0) {
                    giftUpdateData.totalPoints = increment(pointsFromGift);
                    giftUpdateData.totalGiftPoints = increment(pointsFromGift);
                }
                const isGamingOrigin = isGamingEconomyOrigin();
                if (isGamingOrigin) {
                    giftUpdateData.gamezCoinsDonated = increment(totalCoinsFromDelta);
                    if (pointsFromGift > 0) {
                        giftUpdateData.gamezGiftPoints = increment(pointsFromGift);
                        giftUpdateData.gamezPointsNet = increment(pointsFromGift);
                    }
                }
                // Persistir membresía si viene en el evento de regalo (separando Suscriptor/SuperFan pagado vs Club de Fans y Música vs Game Z)
                const { memberLevel: parsedMemberLevel, gifterLevel: parsedGifterLevel, isSubscriber: parsedIsSub, isFansClub: parsedIsFan } = extractUserLevels(data);
                if (parsedIsSub) {
                    if (isGamingOrigin) {
                        giftUpdateData.gamezIsPaidSubscriber = true;
                        giftUpdateData.gamezIsSuperFan = true;
                        giftUpdateData.gamezIsSubscriber = true;
                    } else {
                        giftUpdateData.isPaidSubscriber = true;
                        giftUpdateData.isSuperFan = true;
                        giftUpdateData.isSubscriber = true;
                    }
                }
                if (parsedIsFan || parsedMemberLevel > 0) {
                    if (isGamingOrigin) giftUpdateData.gamezIsFansClub = true;
                    else giftUpdateData.isFansClub = true;
                }
                const cachedGiftMeta = userMetadataCache.get(userKey) || userMetadataCache.get(uid);
                const cachedMl = Number(cachedGiftMeta?.memberLevel || 0);
                const cachedGl = Number(cachedGiftMeta?.gifterLevel || 0);
                if (parsedMemberLevel > 0 && parsedMemberLevel >= cachedMl) {
                    if (isGamingOrigin) giftUpdateData.gamezMemberLevel = parsedMemberLevel;
                    else giftUpdateData.memberLevel = parsedMemberLevel;
                }
                if (parsedGifterLevel > 0 && parsedGifterLevel >= cachedGl) giftUpdateData.gifterLevel = parsedGifterLevel;
                
                await setDoc(userRef, giftUpdateData, { merge: true });

                if (pointsFromGift > 0) {
                    pointsCmdRamCache.delete(userKey);
                    knownUserPointsCache.delete(userKey);
                    console.log(`💎 Puntos otorgados a ${displayName}: +${pointsFromGift} (por ${totalCoinsFromDelta} monedas · residuo: ${nextGiftRemainder}/10)`);
                    
                    // Notificar visualmente
                    await addDoc(collection(db, 'notifications'), {
                        type: 'points_gift',
                        user: displayName,
                        points: pointsFromGift,
                        message: `+${pointsFromGift} puntos por regalo`,
                        timestamp: serverTimestamp()
                    });
                }
            } catch (e) {
                console.error(`Error otorgando puntos por regalo a ${displayName}:`, e);
            }
        }

        // Recalcular rangos (VIP, etc.) con debounce
        scheduleRecalculateDonorRanks();

        // ─── GOAL OVERLAYS Y TIMER EXTENSION (en tiempo real con delta) ─────────
        if (delta > 0) {
            sessionTotalCoins += totalCoinsFromDelta;
            syncSessionCountersToFirestore();

            // ─── TIMER EXTENSION: extender el countdown por regalos ──────────────
            if (timerState.state === 'running' && timerState.endsAt) {
                let secondsToAdd = 0;
                
                if (Number(timerState.secondsPerCoin) > 0) {
                    // Modo Tikfinity: sumar proporcional a las monedas (monedas_delta * segundos_por_moneda)
                    secondsToAdd = totalCoinsFromDelta * Number(timerState.secondsPerCoin);
                    console.log(`⏱️ [Tikfinity Mode] Regalo de ${displayName} (+${totalCoinsFromDelta} monedas) → +${secondsToAdd}s al timer.`);
                } else if (Number(timerState.secondsPerGift || 0) > 0) {
                    // Modo Clásico: sumar tiempo fijo por cada unidad de regalo recibido
                    secondsToAdd = delta * Number(timerState.secondsPerGift || 0);
                    console.log(`⏱️ [Classic Mode] Regalo de ${displayName} (x${delta}) → +${secondsToAdd}s al timer.`);
                }
                
                if (secondsToAdd > 0) {
                    if (timerState.multiplierEnabled && Number(timerState.multiplierValue) > 0) {
                        secondsToAdd *= Number(timerState.multiplierValue);
                        console.log(`⏱️ Multiplicador de timer activo (x${timerState.multiplierValue}) → Sumando +${secondsToAdd.toFixed(2)}s.`);
                    }
                    const msToAdd = Math.round(secondsToAdd * 1000);
                    timerState.endsAt += msToAdd;
                    console.log(`⏱️ Timer extendido +${secondsToAdd.toFixed(2)}s (termina en: ${Math.round((timerState.endsAt - Date.now()) / 1000)}s)`);
                    saveTimerToFirestore().catch(() => {});
                }
            }
        }
    });


    // ─── MANEJO DE LIKES ───────────────────────────────────────────────────────
    // PROTO CONFIRMADO: likeCount = tamaño del batch (delta ya listo para sumar)
    //                   totalLikeCount = acumulativo global del stream
    // TikFinity suma likeCount directamente por usuario, igual que hacemos aquí.
    tiktokLiveConnection.on('like', (data) => {
        markTikTokEvent('like');
        // Extracción robusta de usuario (soporta objetos planos o anidados en data.user)
        const { uniqueId, nickname, profilePictureUrl: profilePic } = extractUserInfo(data);
        
        const hasExplicitLikeCount = data && (data.likeCount !== undefined || data.count !== undefined);
        const rawLikeCount = Number(hasExplicitLikeCount ? (data.likeCount !== undefined ? data.likeCount : data.count) : 1);
        const safeLikeCount = Number.isFinite(rawLikeCount) && rawLikeCount >= 0 ? Math.floor(rawLikeCount) : 0;

        // ⚡ TOTAL LIKE COUNT GLOBAL: contador más confiable del stream
        // Nunca restar los likes ya acumulados del stream al reconectar o reiniciar el bot;
        // likesGoalStartOffset solo se mueve > 0 si el streamer pulsa manualmente Resetear Meta.
        const rawTotal = Number(data && (data.totalLikeCount !== undefined ? data.totalLikeCount : data.total));
        let totalLikesUpdated = false;
        if (Number.isFinite(rawTotal) && rawTotal > lastKnownTotalLikeCount) {
            if (likesGoalStartOffset === null || likesGoalStartOffset === undefined || !Number.isFinite(Number(likesGoalStartOffset))) {
                likesGoalStartOffset = 0;
            }
            lastKnownTotalLikeCount = rawTotal;
            streamTotalLikesCounter = rawTotal; // totalLikeCount ya ES el acumulado real del stream
            totalLikesUpdated = true;
        }

        // Si TikTok no manda usuario o el batch es 0, registrar el total global y omitir atribución individual
        if (!uniqueId || safeLikeCount <= 0) {
            if (totalLikesUpdated && likeBuffer.size === 0) {
                syncSessionCountersToFirestore();
            }
            return;
        }

        // likeCount = likes en este batch específico → sumar directo
        const delta = safeLikeCount;

        // Marcar presencia activa en el live
        markUserPresent(uniqueId);

        // Capturar nivel real de miembro/donador y SuperFan pagado también al dar likes (updateUserProfilePic usa caché, 0 escrituras redundantes)
        const likeLevels = extractUserLevels(data);
        if (likeLevels.memberLevel > 0 || likeLevels.gifterLevel > 0 || likeLevels.isSubscriber || likeLevels.isFansClub) {
            const likeExtra = {};
            if (likeLevels.isSubscriber) {
                likeExtra.isPaidSubscriber = true;
                likeExtra.isSuperFan = true;
                likeExtra.isSubscriber = true;
                grantSuperFanFromTikTok(uniqueId, nickname || uniqueId).catch(() => {});
            }
            if (likeLevels.isFansClub || likeLevels.memberLevel > 0) likeExtra.isFansClub = true;
            if (likeLevels.memberLevel > 0) likeExtra.memberLevel = likeLevels.memberLevel;
            if (likeLevels.gifterLevel > 0) likeExtra.gifterLevel = likeLevels.gifterLevel;
            updateUserProfilePic(uniqueId, nickname || uniqueId, profilePic || null, likeExtra);
        }

        // Acumular likes en buffer para Firestore (se guarda cada 5 segundos)
        const current = likeBuffer.get(uniqueId) || {
            userId: uniqueId,
            displayName: nickname,
            profilePic: profilePic,
            likes: 0
        };
        current.displayName = nickname || current.displayName || uniqueId;
        if (profilePic) {
            current.profilePic = profilePic;
        }
        current.likes += delta;
        likeBuffer.set(uniqueId, current);

        // Actualizar total de sesión en memoria
        const sessionTotal = (sessionLikes.get(uniqueId) || 0) + delta;
        sessionLikes.set(uniqueId, sessionTotal);

        sessionLikerDetails.set(uniqueId, {
            username: uniqueId,
            nickname: nickname || uniqueId,
            profilePictureUrl: profilePic || (current && current.profilePic) || '',
            lastActive: Date.now()
        });

        console.log(`❤️ @${nickname} (${uniqueId}) +${delta} likes → sesión: ${sessionTotal} | stream total: ${streamTotalLikesCounter}`);

        // Emitir impacto en vivo para los temas de nombres en la barra de likes (SSE local, 0 cuota Firestore)
        emitGoalLikeImpact(uniqueId, nickname || uniqueId, delta);

        // Actualizar top liker si corresponde (con debounce)
        if (sessionTotal > currentTopLiker.count) {
            currentTopLiker = { name: nickname, count: sessionTotal };
            scheduleUpdateGlobalTopLiker(nickname, sessionTotal);
        }

        // ─── TIMER EXTENSION: extender el countdown por likes (Tikfinity Mode) ───
        if (timerState.state === 'running' && timerState.endsAt && Number(timerState.secondsPerLike) > 0) {
            let secondsToAdd = delta * Number(timerState.secondsPerLike);
            if (timerState.multiplierEnabled && Number(timerState.multiplierValue) > 0) {
                secondsToAdd *= Number(timerState.multiplierValue);
            }
            const msToAdd = Math.round(secondsToAdd * 1000);
            if (msToAdd > 0) {
                timerState.endsAt += msToAdd;
                console.log(`⏱️ Timer extendido +${secondsToAdd.toFixed(2)}s por ${delta} likes de @${nickname}`);
                saveTimerToFirestore().catch(() => {});
            }
        }
    });

    // SEGUIDORES (FOLLOW)
    tiktokLiveConnection.on('follow', async (data) => {
        markTikTokEvent('follow');
        const { uniqueId: uid, nickname: displayName, profilePictureUrl: profilePic } = extractUserInfo(data);
        if (!uid) return;

        // Debounce: evitar procesar o alertar múltiples follows del mismo usuario en <15s
        const now = Date.now();
        const lastFollowTime = recentFollowsMap.get(uid) || 0;
        if (now - lastFollowTime < 15000) {
            console.log(`⏱️ Follow ignorado por debounce (<15s) para @${uid}`);
            return;
        }
        recentFollowsMap.set(uid, now);
        if (recentFollowsMap.size > 2000) {
            for (const [k, time] of recentFollowsMap.entries()) {
                if (now - time > 60000) recentFollowsMap.delete(k);
            }
        }

        // Actualizar foto de perfil y niveles
        if (profilePic) {
            const extra = {};
            const { memberLevel: parsedMemberLevel, gifterLevel: parsedGifterLevel } = extractUserLevels(data);
            if (parsedMemberLevel > 0) extra.memberLevel = parsedMemberLevel;
            if (parsedGifterLevel > 0) extra.gifterLevel = parsedGifterLevel;
            updateUserProfilePic(uid, displayName, profilePic, extra);
        }

        // Marcar presencia activa en el live
        markUserPresent(uid);

        // Acumular en contador de sesión para metas
        sessionFollows.set(uid, (sessionFollows.get(uid) || 0) + 1);
        syncSessionCountersToFirestore();

        // ─── TIMER EXTENSION: extender el countdown por seguir (Tikfinity Mode) ───
        if (timerState.state === 'running' && timerState.endsAt && Number(timerState.secondsPerFollow) > 0) {
            let secondsToAdd = Number(timerState.secondsPerFollow);
            if (timerState.multiplierEnabled && Number(timerState.multiplierValue) > 0) {
                secondsToAdd *= Number(timerState.multiplierValue);
            }
            const msToAdd = Math.round(secondsToAdd * 1000);
            timerState.endsAt += msToAdd;
            console.log(`⏱️ Timer extendido +${secondsToAdd.toFixed(2)}s por nuevo seguidor @${uid}`);
            saveTimerToFirestore().catch(() => {});
        }
        
        console.log(`👤 @${uid} (${displayName}) comenzó a seguirte! — enableFollowAlert: ${overlayAlertsConfig.enableFollowAlert}`);

        // Siempre escribir en Firestore — el overlay decide si mostrar según su propia config
        if (db) {
            try {
                let msgTemplate = String(overlayAlertsConfig.followsAlertMsg || "¡gracias por seguir el canal! 👤");
                let customMsg = msgTemplate.replace(/{user}/g, displayName);

                await addDoc(collection(db, 'notifications'), {
                    type: 'follow',
                    user: displayName,
                    uniqueId: uid,
                    profilePic: profilePic || '',
                    message: customMsg,
                    timestamp: serverTimestamp()
                });
                console.log(`✅ Notificación de follow guardada para @${uid}`);
            } catch (e) {
                console.error('Error guardando notificación de follow en Firestore:', e);
            }
        }
    });


    // SUSCRIPTORES (SUBSCRIBE)
    tiktokLiveConnection.on('subscribe', async (data) => {
        markTikTokEvent('subscribe');
        handleSubscription(data);
    });

    // ─── COMPARTIDOS (SHARE) ───────────────────────────────────────────────────
    tiktokLiveConnection.on('share', async (data) => {
        markTikTokEvent('share');
        const { uniqueId: uid, nickname: displayName, profilePictureUrl: profilePic } = extractUserInfo(data);
        if (!uid) return;

        // Marcar presencia activa en el live
        markUserPresent(uid);

        // ─── TIMER EXTENSION: compartir live ───
        if (timerState.state === 'running' && timerState.endsAt && Number(timerState.secondsPerShare) > 0) {
            let secondsToAdd = Number(timerState.secondsPerShare);
            if (timerState.multiplierEnabled && Number(timerState.multiplierValue) > 0) {
                secondsToAdd *= Number(timerState.multiplierValue);
            }
            const msToAdd = Math.round(secondsToAdd * 1000);
            timerState.endsAt += msToAdd;
            console.log(`⏱️ Timer extendido +${secondsToAdd.toFixed(2)}s por compartir live @${uid}`);
            saveTimerToFirestore().catch(() => {});
        }

        // Acumular en contador de sesión para metas
        sessionShares.set(uid, (sessionShares.get(uid) || 0) + 1);
        const totalShares = Array.from(sessionShares.values()).reduce((a, b) => a + b, 0);

        console.log(`📤 @${uid} compartió el live! (Total sesión: ${totalShares})`);

        // Guardar notificación
        if (db) {
            try {
                await addDoc(collection(db, 'notifications'), {
                    type: 'share',
                    user: displayName,
                    uniqueId: uid,
                    profilePic,
                    message: `¡${displayName} compartió el live! 📤`,
                    timestamp: serverTimestamp()
                });
            } catch (e) {
                console.error('Error guardando notificación de share:', e);
            }
        }

        // Actualizar contadores en Firestore para goals
        syncSessionCountersToFirestore();
    });
}

// --- BUFFER DE LIKES ---
const likeBuffer = new Map();
const rankCmdCooldowns = new Map();
// Tracking de sesión para Top Liker
const sessionLikes = new Map();
const sessionLikerDetails = new Map();
// ⚡ CLAVE: likeCount en WebcastLikeMessage es ACUMULATIVO por usuario en la sesión.
// Hay que guardar el último valor visto por usuario para calcular el delta real.
// Así es exactamente como lo hace TikFinity.
const lastLikeCountMap = new Map(); // uid -> último likeCount acumulado reportado por TikTok
const lastLikeTimeMap = new Map();
// Tracking de hitos de alerta ya disparados (uid -> último hito alertado)
const lastLikeAlertMilestone = new Map();
// Puntos de likes ganados en espera del próximo hito de alerta de likes (modo integrado/discreto)
const pendingLikePointsForAlert = new Map();
let currentTopLiker = { name: 'N/D', count: 0 };
let activeLiveRoomId = null;
let isRecoveringSession = false;
// ⚡ TOTAL LIKE COUNT GLOBAL: contador real del stream (vía totalLikeCount)
let lastKnownTotalLikeCount = 0;
let streamTotalLikesCounter = 0;
let likesGoalStartOffset = 0; // 0 por defecto (cuenta toda la sesión del stream); solo > 0 tras reset manual de meta

// Persistencia local por perfil para conservar likes/donaciones de la sesión del stream ante reinicios del bot
const LIVE_SESSION_STATE_FILE = path.join(activeProfileDir, 'live_session_state.json');
let _saveSessionStateTimeout = null;

function loadLocalLiveSessionState() {
    try {
        if (!fs.existsSync(LIVE_SESSION_STATE_FILE)) return null;
        const raw = fs.readFileSync(LIVE_SESSION_STATE_FILE, 'utf8');
        if (!raw || !raw.trim()) return null;
        const parsed = JSON.parse(raw);
        return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch (e) {
        console.warn('⚠️ No se pudo leer live_session_state.json:', e.message);
        return null;
    }
}

function saveLocalLiveSessionState(immediate = false) {
    if (isRecoveringSession || !activeLiveRoomId) return;
    const writeNow = () => {
        try {
            const payload = {
                roomId: String(activeLiveRoomId),
                updatedAt: Date.now(),
                likesGoalStartOffset: Math.max(0, Number(likesGoalStartOffset) || 0),
                streamTotalLikesCounter: Math.max(0, Number(streamTotalLikesCounter) || 0),
                lastKnownTotalLikeCount: Math.max(0, Number(lastKnownTotalLikeCount) || 0),
                sessionTotalCoins: Math.max(0, Number(sessionTotalCoins) || 0),
                currentTopLiker,
                sessionLikes: Array.from(sessionLikes.entries()),
                sessionLikerDetails: Array.from(sessionLikerDetails.entries()),
                sessionDonations: Array.from(sessionDonations.entries()),
                sessionGifterDetails: Array.from(sessionGifterDetails.entries()),
                sessionFollows: Array.from(sessionFollows.entries()),
                sessionShares: Array.from(sessionShares.entries())
            };
            const tmpPath = `${LIVE_SESSION_STATE_FILE}.tmp`;
            fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
            fs.renameSync(tmpPath, LIVE_SESSION_STATE_FILE);
            botHealthTelemetry.lastBlackBoxSaveAt = Date.now();
        } catch (e) {
            console.warn('⚠️ No se pudo guardar live_session_state.json:', e.message);
        }
    };
    if (_saveSessionStateTimeout) {
        clearTimeout(_saveSessionStateTimeout);
        _saveSessionStateTimeout = null;
    }
    if (immediate) {
        writeNow();
    } else {
        _saveSessionStateTimeout = setTimeout(writeNow, 2000);
    }
}

process.once('SIGINT', () => {
    saveLocalLiveSessionState(true);
    process.exit(0);
});
process.once('SIGTERM', () => {
    saveLocalLiveSessionState(true);
    process.exit(0);
});

// ─── PRESENCIA EN EL LIVE ─────────────────────────────────────────────────────
// Mapa de uid -> timestamp de la última vez que TikTok envió actividad del usuario
// (join, like, gift, chat, follow, share). Si supera LIVE_PRESENCE_TTL_MS
// el usuario se considera fuera del live y se excluye del ranking.
const livePresenceMap = new Map(); // uid -> lastSeenTimestamp (ms)
const LIVE_PRESENCE_TTL_MS = 5 * 60 * 1000; // 5 minutos por defecto

function markUserPresent(uid) {
    if (!uid) return;
    if (livePresenceMap.size >= 5000 && !livePresenceMap.has(uid)) {
        const firstKey = livePresenceMap.keys().next().value;
        livePresenceMap.delete(firstKey);
    }
    livePresenceMap.set(uid, Date.now());
}

function isUserInLive(uid) {
    if (!uid) return false;
    const last = livePresenceMap.get(uid);
    if (!last) return false; // Nunca visto -> no está (o entró antes del bot)
    const thresholdSec = Number(overlayAlertsConfig && overlayAlertsConfig.topliker_inactivity_threshold) || 90;
    const ttlMs = thresholdSec * 1000;
    return (Date.now() - last) < ttlMs;
}

// ─── CONTADORES DE SESIÓN (para Goal Overlays) ────────────────────────────────
const sessionFollows = new Map(); // uid -> count
const sessionShares  = new Map(); // uid -> count
let sessionTotalCoins = 0;       // coins acumuladas
const recentFollowsMap = new Map(); // uid -> timestamp ms (debounce de eventos de follow duplicados)

// Sincronizar contadores de sesión a Firestore (globalStats/general) para que los overlays los lean
let _syncCountersTimeout = null;
function syncSessionCountersToFirestore(immediate = false) {
    if (_syncCountersTimeout) clearTimeout(_syncCountersTimeout);
    
    const runSync = async () => {
        if (!db || isRecoveringSession) return;
        try {
            const totalFollows = Array.from(sessionFollows.values()).reduce((a, b) => a + b, 0);
            const totalShares  = Array.from(sessionShares.values()).reduce((a, b) => a + b, 0);
            const safeOffset = Math.max(0, Number(likesGoalStartOffset) || 0);
            // Usar total likes del stream con offset (0 por defecto = conteo completo de la sesión del stream)
            const totalLikes = streamTotalLikesCounter > 0
                ? Math.max(0, streamTotalLikesCounter - safeOffset)
                : Array.from(sessionLikes.values()).reduce((a, b) => a + b, 0);
            const payload = {
                sessionFollows: totalFollows,
                sessionShares:  totalShares,
                sessionLikes:   totalLikes,
                streamTotalLikes: streamTotalLikesCounter,
                likesGoalStartOffset: safeOffset,
                sessionCoins:   sessionTotalCoins,
                goalLikers:     getGoalLikeContributorsSnapshot().slice(0, 15).map(c => ({
                    user: c.user,
                    displayName: c.displayName,
                    total: c.total,
                    lastTs: c.lastTs
                })),
                goalLikesResetSeq: goalLikeResetSeq,
                botActive:      true, // ← Flag para que queue.js sepa que el bot está corriendo (evita doble puntos)
                testAudit:      false,
                lastUpdate:     serverTimestamp()
            };
            if (activeLiveRoomId) {
                payload.roomId = String(activeLiveRoomId);
            }
            await setDoc(doc(db, 'globalStats', 'general'), payload, { merge: true });
            saveLocalLiveSessionState();
        } catch (e) {
            console.error('Error sincronizando contadores de sesión:', e);
        }
    };

    if (immediate) {
        runSync();
    } else {
        _syncCountersTimeout = setTimeout(runSync, 2000);
    }
}

function extractRoomLikeCount(roomInfo) {
    if (!roomInfo || typeof roomInfo !== 'object') return 0;
    const d = (roomInfo.data && typeof roomInfo.data === 'object') ? roomInfo.data : roomInfo;
    const candidates = [
        d.like_count,
        d.likeCount,
        d.stats && d.stats.like_count,
        d.stats && d.stats.likeCount,
        roomInfo.stats && roomInfo.stats.like_count,
        roomInfo.stats && roomInfo.stats.likeCount,
        roomInfo.like_count,
        roomInfo.likeCount
    ];
    let best = 0;
    for (const c of candidates) {
        const n = Number(c);
        if (Number.isFinite(n) && n > best) best = Math.floor(n);
    }
    return best;
}

// Sincronizar total de likes desde la API de TikTok para corregir lags del websocket
async function syncRoomLikesFromApi() {
    try {
        if (!tiktokLiveConnection || !tiktokLiveConnection.isConnected) return;
        const roomInfo = await tiktokLiveConnection.fetchRoomInfo();
        const realTotalLikes = extractRoomLikeCount(roomInfo);
        if (realTotalLikes > streamTotalLikesCounter) {
            console.log(`📊 [Room Stats Sync] Sincronizando likes de sala desde API: ${streamTotalLikesCounter} → ${realTotalLikes}`);
            if (likesGoalStartOffset === null || likesGoalStartOffset === undefined || !Number.isFinite(Number(likesGoalStartOffset))) {
                likesGoalStartOffset = 0;
            }
            streamTotalLikesCounter = realTotalLikes;
            lastKnownTotalLikeCount = realTotalLikes;
            syncSessionCountersToFirestore(true);
        }
    } catch (e) {
        console.warn('⚠️ Error sincronizando estadísticas de sala desde API:', e.message || e);
    }
}

// ─── TIMER EN MEMORIA ─────────────────────────────────────────────────────────
let timerState = {
    state: 'stopped', // 'running' | 'paused' | 'stopped'
    endsAt: null,     // timestamp (ms) cuando termina el timer
    pausedAt: null,   // timestamp (ms) de cuándo se pausó
    remainingOnPause: 0, // ms restantes al momento de pausar
    label: '⏳ Tiempo de stream',
    primaryColor: '#7c3aed',
    secondsPerGift: 30,
    secondsPerCoin: 0,
    secondsPerFollow: 0,
    secondsPerLike: 0,
    secondsPerSubscribe: 300,
    secondsPerShare: 0,
    secondsPerChatMessage: 0,
    multiplierEnabled: false,
    multiplierValue: 1.5,
    actionOnExpiry: '-',
    timerOpacity: 0.85,
    timerRadius: 22,
    timerFontSize: 14,
    timerTheme: 'neon',
    timerWidth: 300,
    timerHeight: 135,
    progressHeight: 3,
    showProgressBar: true,
    showMeta: true,
    showLabel: true
};

async function loadTimerFromFirestore() {
    if (!db) return;
    try {
        const docRef = doc(db, 'systemConfig', 'timerConfig');
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
            const data = docSnap.data();
            
            // Re-mapear campos a timerState
            if (data.state !== undefined) {
                if (data.state === 'running' && data.endsAt) {
                    const ms = data.endsAt.toMillis ? data.endsAt.toMillis()
                             : data.endsAt.seconds  ? data.endsAt.seconds * 1000
                             : Number(data.endsAt);
                    const remaining = ms - Date.now();
                    if (remaining > 0) {
                        timerState.state = 'running';
                        timerState.endsAt = Date.now() + remaining;
                        timerState.remainingOnPause = 0;
                    } else {
                        timerState.state = 'stopped';
                        timerState.endsAt = null;
                        timerState.remainingOnPause = 0;
                    }
                } else if (data.state === 'paused') {
                    timerState.state = 'paused';
                    timerState.remainingOnPause = Number(data.remainingOnPause) || 0;
                    timerState.pausedAt = data.pausedAt ? (data.pausedAt.seconds ? data.pausedAt.seconds * 1000 : Number(data.pausedAt)) : Date.now();
                    timerState.endsAt = null;
                } else {
                    timerState.state = 'stopped';
                    timerState.endsAt = null;
                    timerState.remainingOnPause = 0;
                }
            }
            
            if (data.label !== undefined) timerState.label = data.label;
            if (data.primaryColor !== undefined) timerState.primaryColor = data.primaryColor;
            if (data.secondsPerGift !== undefined) timerState.secondsPerGift = data.secondsPerGift;
            if (data.secondsPerCoin !== undefined) timerState.secondsPerCoin = data.secondsPerCoin;
            if (data.secondsPerFollow !== undefined) timerState.secondsPerFollow = data.secondsPerFollow;
            if (data.secondsPerLike !== undefined) timerState.secondsPerLike = data.secondsPerLike;
            if (data.secondsPerSubscribe !== undefined) timerState.secondsPerSubscribe = data.secondsPerSubscribe;
            if (data.secondsPerShare !== undefined) timerState.secondsPerShare = data.secondsPerShare;
            if (data.secondsPerChatMessage !== undefined) timerState.secondsPerChatMessage = data.secondsPerChatMessage;
            if (data.multiplierEnabled !== undefined) timerState.multiplierEnabled = data.multiplierEnabled;
            if (data.multiplierValue !== undefined) timerState.multiplierValue = data.multiplierValue;
            if (data.actionOnExpiry !== undefined) timerState.actionOnExpiry = data.actionOnExpiry;
            if (data.timerOpacity !== undefined) timerState.timerOpacity = data.timerOpacity;
            if (data.timerRadius !== undefined) timerState.timerRadius = data.timerRadius;
            if (data.timerFontSize !== undefined) timerState.timerFontSize = data.timerFontSize;
            if (data.timerTheme !== undefined) timerState.timerTheme = data.timerTheme;
            if (data.timerWidth !== undefined) timerState.timerWidth = data.timerWidth;
            if (data.timerHeight !== undefined) timerState.timerHeight = data.timerHeight;
            if (data.progressHeight !== undefined) timerState.progressHeight = data.progressHeight;
            if (data.showProgressBar !== undefined) timerState.showProgressBar = data.showProgressBar;
            if (data.showMeta !== undefined) timerState.showMeta = data.showMeta;
            if (data.showLabel !== undefined) timerState.showLabel = data.showLabel;
            
            console.log(`⏰ Timer cargado de Firestore con éxito. Estado: ${timerState.state}, Restante en pausa: ${Math.round(timerState.remainingOnPause / 1000)}s`);
        }
    } catch (e) {
        console.error('Error cargando timer de Firestore en el bot:', e);
    }
}

let _saveTimerTimeout = null;
async function saveTimerToFirestore(immediate = false) {
    if (!db) return;
    if (_saveTimerTimeout) {
        clearTimeout(_saveTimerTimeout);
        _saveTimerTimeout = null;
    }

    const runSave = async () => {
        try {
            await setDoc(doc(db, 'systemConfig', 'timerConfig'), {
                state:            timerState.state,
                endsAt:           timerState.endsAt,
                pausedAt:         timerState.pausedAt || null,
                remainingOnPause: Number(timerState.remainingOnPause) || 0,
                label:            timerState.label,
                primaryColor:     timerState.primaryColor,
                secondsPerGift:   timerState.secondsPerGift,
                secondsPerCoin:   timerState.secondsPerCoin !== undefined ? timerState.secondsPerCoin : 0,
                secondsPerFollow: timerState.secondsPerFollow !== undefined ? timerState.secondsPerFollow : 0,
                secondsPerLike:   timerState.secondsPerLike !== undefined ? timerState.secondsPerLike : 0,
                secondsPerSubscribe: timerState.secondsPerSubscribe !== undefined ? timerState.secondsPerSubscribe : 300,
                secondsPerShare:  timerState.secondsPerShare !== undefined ? timerState.secondsPerShare : 0,
                secondsPerChatMessage: timerState.secondsPerChatMessage !== undefined ? timerState.secondsPerChatMessage : 0,
                multiplierEnabled: timerState.multiplierEnabled !== undefined ? timerState.multiplierEnabled : false,
                multiplierValue:  timerState.multiplierValue !== undefined ? timerState.multiplierValue : 1.5,
                actionOnExpiry:   timerState.actionOnExpiry || '-',
                timerOpacity:     timerState.timerOpacity !== undefined ? timerState.timerOpacity : 0.85,
                timerRadius:      timerState.timerRadius !== undefined ? timerState.timerRadius : 22,
                timerFontSize:    timerState.timerFontSize !== undefined ? timerState.timerFontSize : 14,
                timerTheme:       timerState.timerTheme || timerState.theme || 'neon',
                timerWidth:       timerState.timerWidth !== undefined ? timerState.timerWidth : 300,
                timerHeight:      timerState.timerHeight !== undefined ? timerState.timerHeight : 135,
                progressHeight:   timerState.progressHeight !== undefined ? timerState.progressHeight : 3,
                showProgressBar:  timerState.showProgressBar !== undefined ? timerState.showProgressBar : true,
                showMeta:         timerState.showMeta !== undefined ? timerState.showMeta : true,
                showLabel:        timerState.showLabel !== undefined ? timerState.showLabel : true,
                updatedAt:        serverTimestamp()
            }, { merge: true });
        } catch (e) {
            console.error('Error guardando timer en Firestore:', e);
        }
    };

    if (immediate) {
        return runSave();
    } else {
        _saveTimerTimeout = setTimeout(runSave, 1500);
    }
}

function resetLikeTracking(options = {}) {
    const resetSession = options.resetSession === true;
    const resetTopLiker = options.resetTopLiker === true;
    const isNewRoom = options.isNewRoom === true;
    try { likeBuffer.clear(); } catch (_) {}
    if (resetSession) {
        try { sessionLikes.clear(); } catch (_) {}
        try { resetTopLikerAppreciationState(); } catch (_) {}
        try { lastLikeAlertMilestone.clear(); } catch (_) {}
        try { pendingLikePointsForAlert.clear(); } catch (_) {}
        if (isNewRoom) {
            try { lastLikeCountMap.clear(); } catch (_) {}
            try { lastLikeTimeMap.clear(); } catch (_) {}
            // ⚡ Resetear contadores de totalLikeCount al iniciar nuevo live
            lastKnownTotalLikeCount = 0;
            streamTotalLikesCounter = 0;
            likesGoalStartOffset = 0;
            console.log('🔄 Contadores de likes globales reseteados para nuevo live.');
        }
    }
    if (resetTopLiker) {
        currentTopLiker = { name: 'N/D', count: 0 };
    }
}

async function updateGlobalTopLiker(name, count) {
    try {
        if (!db) return;
        // FIX: Asegurar que count sea número
        const safeCount = Number(count) || 0;
        await setDoc(doc(db, 'globalStats', 'general'), {
            sessionTopLiker: name,
            sessionTopLikerCount: safeCount,
            lastUpdate: serverTimestamp()
        }, { merge: true });
    } catch (e) {
        console.error('Error actualizando Top Liker:', e);
    }
}

let _topLikerDebounceTimeout = null;
function scheduleUpdateGlobalTopLiker(name, count) {
    if (_topLikerDebounceTimeout) clearTimeout(_topLikerDebounceTimeout);
    _topLikerDebounceTimeout = setTimeout(() => {
        updateGlobalTopLiker(name, count).catch(() => {});
    }, 2000);
}

// Flush periódico de likes (cada 11 segundos, con caché RAM de userStats + writeBatch → -90% lecturas)
let isFlushingLikes = false;
const LIKE_STATS_CACHE_TTL_MS = 15 * 60 * 1000;
if (likeFlushInterval) clearInterval(likeFlushInterval);
likeFlushInterval = setInterval(async () => {
    if (isFlushingLikes || isRecoveringSession || !db) return;
    isFlushingLikes = true;
    try {
    // Asegurar que insignias y alias estén frescos
    try { await ensureBadgeSetsFresh(); } catch (_) {}
    
    if (likeBuffer.size === 0) return;

    console.log(`❤️ Procesando buffer de likes (${likeBuffer.size} usuarios)...`);
    
    // Copiar y limpiar buffer
    const entries = Array.from(likeBuffer.entries());
    likeBuffer.clear(); 

    const econDb = getEconomyDb();
    await ensureEconomyAuth();
    const useBatch = typeof writeBatch === 'function';
    let likesBatch = useBatch ? writeBatch(econDb) : null;
    let likesNotifBatch = (useBatch && econDb !== db && db) ? writeBatch(db) : likesBatch;
    let batchAppliedMeta = []; // para actualizar userLikeStatsCache y RTDB solo tras commit exitoso
    let pendingRtdbNotifs = []; // para enviar notificaciones por RTDB solo tras commit exitoso (evita duplicados si reintenta)
    let batchOpCount = 0;
    let notifBatchOpCount = 0;

    const commitLikeBatches = async () => {
        if (likesNotifBatch && likesNotifBatch !== likesBatch && notifBatchOpCount > 0) {
            likesNotifBatch.commit().catch((notifErr) => {
                trackFirestoreError(notifErr);
                console.warn('⚠️ [Likes][Notifs] Error al guardar alertas de likes en Firestore del perfil (RTDB ya enviado):', notifErr && notifErr.message ? notifErr.message : notifErr);
            });
            likesNotifBatch = writeBatch(db);
            notifBatchOpCount = 0;
        }
        if (likesBatch && batchOpCount > 0) {
            const currentMeta = batchAppliedMeta;
            const currentNotifs = pendingRtdbNotifs;
            const currentOps = batchOpCount;
            const currentBatch = likesBatch;
            likesBatch = writeBatch(econDb);
            if (econDb === db) likesNotifBatch = likesBatch;
            batchAppliedMeta = [];
            pendingRtdbNotifs = [];
            batchOpCount = 0;
            try {
                await currentBatch.commit();
                trackFirestoreWrite(currentOps);
                currentNotifs.forEach(({ id, payload }) => {
                    mirrorNotificationToRtdb(id, payload);
                });
                currentMeta.forEach(({ userKey, nextCacheEntry, pointsAdded }) => {
                    if (userLikeStatsCache.size > 1500 && !userLikeStatsCache.has(userKey)) {
                        const oldest = userLikeStatsCache.keys().next().value;
                        if (oldest !== undefined) userLikeStatsCache.delete(oldest);
                    }
                    userLikeStatsCache.set(userKey, nextCacheEntry);
                    if (pointsAdded > 0) {
                        pointsCmdRamCache.delete(userKey);
                        knownUserPointsCache.delete(userKey);
                    }
                    scheduleSyncUserStatsToRtdb(userKey);
                });
            } catch (batchErr) {
                trackFirestoreError(batchErr);
                console.error('⚠️ Error al hacer commit batch de likes, reencolando usuarios:', batchErr && batchErr.message ? batchErr.message : batchErr);
                currentMeta.forEach(({ uid, data }) => {
                    const retries = Number(data.retries || 0);
                    if (retries < 3 && data.likes > 0) {
                        const existing = likeBuffer.get(uid) || {
                            userId: data.userId,
                            displayName: data.displayName,
                            profilePic: data.profilePic,
                            likes: 0,
                            retries: 0
                        };
                        existing.likes += data.likes;
                        existing.retries = Math.max(Number(existing.retries || 0), retries + 1);
                        likeBuffer.set(uid, existing);
                    }
                });
            }
        }
    };

    // Pre-agrupar entradas por userKey canónico para que 2 cuentas vinculadas del mismo usuario
    // en el mismo lote de 11s no sobrescriban el residuo ni pierdan likes.
    const groupedByCanonical = new Map();
    for (const [uid, data] of entries) {
        const likesVal = Math.max(0, Math.floor(Number(data.likes || 0)));
        if (likesVal <= 0) continue;
        let userKey = uid;
        let finalName = data.displayName || uid;
        try {
            const resolved = await getCanonicalUserKey(data.userId, data.displayName);
            userKey = resolved.userKey || uid;
            finalName = resolved.displayName || data.displayName || uid;
        } catch (_) {}
        const prevGroup = groupedByCanonical.get(userKey);
        if (prevGroup) {
            prevGroup.data.likes += likesVal;
            prevGroup.data.retries = Math.max(Number(prevGroup.data.retries || 0), Number(data.retries || 0));
            if (data.profilePic && !prevGroup.data.profilePic) prevGroup.data.profilePic = data.profilePic;
        } else {
            groupedByCanonical.set(userKey, {
                uid,
                userKey,
                finalName,
                data: { ...data, likes: likesVal }
            });
        }
    }

    for (const { uid, userKey, finalName, data } of groupedByCanonical.values()) {
        let userSaved = false;
        try {
            // Calcular puntos usando la configuración real del bot.
            // Esto evita inconsistencias entre la UI, el bot y los documentos en Firestore.
            const configuredLikesPerPoint = Number(config && config.likesPerPoint);
            const LIKES_PER_POINT = Number.isFinite(configuredLikesPerPoint) && configuredLikesPerPoint > 0
                ? Math.floor(configuredLikesPerPoint)
                : 300;
            const totalLikesInBatch = Math.max(0, Math.floor(Number(data.likes || 0)));
            if (totalLikesInBatch <= 0) continue;
            
            // --- Cálculo de puntos JUSTO por residuo incremental (likePointsRemainder) ---
            // Nunca recalcula likes históricos al cambiar likesPerPoint (evita regalar miles de puntos
            // retroactivos si baja la tasa, o dejar al usuario en deuda si sube la tasa).
            const userRef = doc(econDb, 'userStats', userKey);
            const nowCacheMs = Date.now();
            const cachedStats = userLikeStatsCache.get(userKey);
            let currentTotalLikes = 0;
            let currentTotalLikesPoints = 0;
            let currentLikeRemainder = null;
            let userSessionId = '';
            let fetchedAt = nowCacheMs;

            if (cachedStats && (nowCacheMs - cachedStats.fetchedAt) < LIKE_STATS_CACHE_TTL_MS) {
                currentTotalLikes = cachedStats.totalLikes;
                currentTotalLikesPoints = cachedStats.totalLikesPoints;
                currentLikeRemainder = Number.isFinite(cachedStats.likePointsRemainder) ? cachedStats.likePointsRemainder : null;
                userSessionId = cachedStats.sessionId;
                fetchedAt = cachedStats.fetchedAt;
                botHealthTelemetry.likeCacheHits++;
            } else {
                const userSnap = await getDoc(userRef);
                trackFirestoreRead(1);
                if (userSnap.exists()) {
                    const userData = userSnap.data() || {};
                    currentTotalLikes = Number(userData.totalLikes || 0);
                    currentTotalLikesPoints = Number(userData.totalLikesPoints || 0);
                    const rawRem = userData.likePointsRemainder;
                    currentLikeRemainder = (rawRem !== undefined && rawRem !== null && Number.isFinite(Number(rawRem)) && Number(rawRem) >= 0)
                        ? Math.floor(Number(rawRem))
                        : null;
                    userSessionId = String(userData.sessionId || '');
                }
            }

            const newTotalLikes = currentTotalLikes + totalLikesInBatch;
            const prevRemainder = (currentLikeRemainder !== null)
                ? (currentLikeRemainder % LIKES_PER_POINT)
                : (currentTotalLikes % LIKES_PER_POINT);
            const accumulatedForPoints = prevRemainder + totalLikesInBatch;
            const pointsToAdd = Math.floor(accumulatedForPoints / LIKES_PER_POINT);
            const nextLikeRemainder = accumulatedForPoints % LIKES_PER_POINT;
            
            // Datos a actualizar
            const updateData = {
                totalLikes: increment(totalLikesInBatch),
                likePointsRemainder: nextLikeRemainder,
                lastEconomyActivityAt: serverTimestamp(),
                lastLikeActivity: serverTimestamp(),
                displayName: finalName,
                likesPerPoint: LIKES_PER_POINT 
            };

            // Guardar likes específicos de la sesión actual
            const currentRoomId = activeLiveRoomId || 'no_active_room';
            if (userSessionId !== currentRoomId) {
                updateData.sessionLikes = totalLikesInBatch;
                updateData.sessionId = currentRoomId;
            } else {
                updateData.sessionLikes = increment(totalLikesInBatch);
            }

            // Solo sumar puntos y registrar puntos de likes si ganó nuevos puntos
            if (isGamingEconomyOrigin()) {
                updateData.gamezLikes = increment(totalLikesInBatch);
                if (pointsToAdd > 0) {
                    updateData.gamezLikesPoints = increment(pointsToAdd);
                    updateData.gamezPointsNet = increment(pointsToAdd);
                }
            }
            if (pointsToAdd > 0) {
                updateData.totalPoints = increment(pointsToAdd);
                updateData.totalLikesPoints = increment(pointsToAdd); 
                
                console.log(`✨ @${finalName} ganó ${pointsToAdd} puntos! (+${totalLikesInBatch} likes · residuo: ${nextLikeRemainder}/${LIKES_PER_POINT} · total: ${newTotalLikes})`);
                
                // Según el tema elegido en el Dashboard:
                // - 'classic': emite alerta separada (tarjeta aparte)
                // - 'integrated' (default): acumula hasta el próximo hito de likes para mostrar la píldora discreta
                const likePointsMode = String((overlayAlertsConfig && overlayAlertsConfig.likePointsAlertMode) || 'integrated').trim().toLowerCase();
                if (likePointsMode === 'classic') {
                    const notifPayload = {
                        type: 'points_like',
                        user: finalName,
                        points: pointsToAdd,
                        message: `+${pointsToAdd} pts por likes ❤️`,
                        timestamp: serverTimestamp()
                    };
                    if (likesNotifBatch) {
                        const ptsNotifRef = doc(collection(db, 'notifications'));
                        likesNotifBatch.set(ptsNotifRef, notifPayload);
                        if (likesNotifBatch === likesBatch) {
                            batchOpCount++;
                        } else {
                            notifBatchOpCount++;
                        }
                        pendingRtdbNotifs.push({ id: ptsNotifRef.id, payload: notifPayload });
                    } else {
                        await addDoc(collection(db, 'notifications'), notifPayload);
                        trackFirestoreWrite(1);
                    }
                } else {
                    const prevPendingPts = Number(pendingLikePointsForAlert.get(uid) || 0);
                    pendingLikePointsForAlert.set(uid, prevPendingPts + pointsToAdd);
                }
            } else {
                if (totalLikesInBatch > 50) {
                   console.log(`❤️ @${finalName} envió ${totalLikesInBatch} likes (Acumulados: ${newTotalLikes}, Faltan ${LIKES_PER_POINT - nextLikeRemainder} para el siguiente punto)`);
                }
            }

            const nextCacheEntry = {
                totalLikes: newTotalLikes,
                totalLikesPoints: currentTotalLikesPoints + pointsToAdd,
                likePointsRemainder: nextLikeRemainder,
                sessionId: currentRoomId,
                fetchedAt
            };

            if (likesBatch) {
                likesBatch.set(userRef, updateData, { merge: true });
                batchOpCount++;
                batchAppliedMeta.push({ uid, data, userKey, nextCacheEntry, pointsAdded: pointsToAdd });
                userSaved = true;
                if (batchOpCount >= 400 || notifBatchOpCount >= 400) {
                    await commitLikeBatches();
                }
            } else {
                await setDoc(userRef, updateData, { merge: true });
                trackFirestoreWrite(1);
                if (userLikeStatsCache.size > 1500 && !userLikeStatsCache.has(userKey)) {
                    const oldest = userLikeStatsCache.keys().next().value;
                    if (oldest !== undefined) userLikeStatsCache.delete(oldest);
                }
                userLikeStatsCache.set(userKey, nextCacheEntry);
                if (pointsToAdd > 0) {
                    pointsCmdRamCache.delete(userKey);
                    knownUserPointsCache.delete(userKey);
                }
                userSaved = true;
            }

            // ─── ALERTA DE HITOS ACUMULADOS ───────────────────────────────────────
            // (Ejecutada aquí en modo normal; y si Firestore falla arriba con 429, también se dispara en el catch vía RTDB)
            const milestoneStep = Number(overlayAlertsConfig.minLikesAlert) || 100;
            const sessionTotal = sessionLikes.get(uid) || totalLikesInBatch;
            const currentMilestone = Math.floor(sessionTotal / milestoneStep) * milestoneStep;
            const lastMilestone = lastLikeAlertMilestone.get(uid) || 0;

            if (currentMilestone > lastMilestone && currentMilestone > 0 && db) {
                lastLikeAlertMilestone.set(uid, currentMilestone);
                try {
                    const earnedLikePoints = Number(pendingLikePointsForAlert.get(uid) || 0);
                    if (earnedLikePoints > 0) pendingLikePointsForAlert.delete(uid);

                    let msgTemplate = String(overlayAlertsConfig.likesAlertMsg || "¡{user} ya lleva {total} likes esta noche! ❤️");
                    let customMsg = msgTemplate
                        .replace(/{user}/g, finalName)
                        .replace(/{likes}/g, totalLikesInBatch.toLocaleString())
                        .replace(/{total}/g, sessionTotal.toLocaleString())
                        .replace(/{milestone}/g, currentMilestone.toLocaleString());

                    const milestoneNotif = {
                        type: 'like',
                        user: finalName,
                        uniqueId: uid,
                        likes: totalLikesInBatch,
                        sessionTotal: sessionTotal,
                        milestone: currentMilestone,
                        message: customMsg,
                        profilePic: data.profilePic || '',
                        timestamp: serverTimestamp()
                    };
                    if (earnedLikePoints > 0) {
                        milestoneNotif.likePointsEarned = earnedLikePoints;
                    }
                    if (likesNotifBatch) {
                        const likeNotifRef = doc(collection(db, 'notifications'));
                        likesNotifBatch.set(likeNotifRef, milestoneNotif);
                        if (likesNotifBatch === likesBatch) batchOpCount++;
                        else notifBatchOpCount++;
                        mirrorNotificationToRtdb(likeNotifRef.id, milestoneNotif);
                    } else {
                        await addDoc(collection(db, 'notifications'), milestoneNotif);
                        trackFirestoreWrite(1);
                    }
                    console.log(`📣 Alerta de hito: @${finalName} alcanzó ${currentMilestone} likes (total sesión: ${sessionTotal})`);
                } catch (e) {
                    trackFirestoreError(e);
                    console.error('Error guardando notificación de likes en Firestore:', e);
                }
            }

        } catch (e) {
            trackFirestoreError(e);
            console.error(`Error procesando likes para ${data.displayName}:`, e);
            // Incluso si Firestore falla (ej. 429 cuota agotada), disparar la alerta visual de likes vía RTDB
            try {
                const milestoneStep = Number(overlayAlertsConfig.minLikesAlert) || 100;
                const sessionTotal = sessionLikes.get(uid) || Number(data.likes || 0);
                const currentMilestone = Math.floor(sessionTotal / milestoneStep) * milestoneStep;
                const lastMilestone = lastLikeAlertMilestone.get(uid) || 0;
                if (currentMilestone > lastMilestone && currentMilestone > 0 && rtdb) {
                    lastLikeAlertMilestone.set(uid, currentMilestone);
                    const earnedLikePointsFallback = Number(pendingLikePointsForAlert.get(uid) || 0);
                    if (earnedLikePointsFallback > 0) pendingLikePointsForAlert.delete(uid);
                    const fallbackName = String(data.displayName || uid || 'Usuario');
                    const msgTemplate = String(overlayAlertsConfig.likesAlertMsg || "¡{user} ya lleva {total} likes esta noche! ❤️");
                    const customMsg = msgTemplate
                        .replace(/{user}/g, fallbackName)
                        .replace(/{likes}/g, Number(data.likes || 0).toLocaleString())
                        .replace(/{total}/g, sessionTotal.toLocaleString())
                        .replace(/{milestone}/g, currentMilestone.toLocaleString());
                    const rtdbLikePayload = {
                        type: 'like',
                        user: fallbackName,
                        uniqueId: uid,
                        likes: Number(data.likes || 0),
                        sessionTotal: sessionTotal,
                        milestone: currentMilestone,
                        message: customMsg,
                        profilePic: data.profilePic || ''
                    };
                    if (earnedLikePointsFallback > 0) {
                        rtdbLikePayload.likePointsEarned = earnedLikePointsFallback;
                    }
                    mirrorNotificationToRtdb(`like_rtdb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, rtdbLikePayload);
                    console.log(`📣 [RTDB Fallback] Alerta de hito: @${fallbackName} alcanzó ${currentMilestone} likes`);
                }
            } catch (_) {}
            const retries = Number(data.retries || 0);
            if (!userSaved && retries < 3 && data.likes > 0) {
                const existing = likeBuffer.get(uid) || {
                    userId: data.userId,
                    displayName: data.displayName,
                    profilePic: data.profilePic,
                    likes: 0,
                    retries: 0
                };
                existing.likes += data.likes;
                existing.retries = Math.max(Number(existing.retries || 0), retries + 1);
                likeBuffer.set(uid, existing);
            }
        }
    }

    await commitLikeBatches();
    
    try {
        await recalculateLikerRanks();
    } catch (err) {
        trackFirestoreError(err);
        console.error('Error recalculando ranking de likes en buffer:', err);
    }

    // Sincronizar contadores de sesión a Firestore (actualiza sessionLikes en globalStats/general)
    try {
        syncSessionCountersToFirestore(true);
    } catch (err) {
        trackFirestoreError(err);
        console.error('Error sincronizando contadores de likes al final del buffer:', err);
    }
    } finally {
        isFlushingLikes = false;
    }
}, 11000); // 11 segundos + caché RAM + writeBatch (ahorro ~90% lecturas Firestore)

async function recalculateLikerRanks() {
    if (!db && !rtdb) return;
    try {
        // Mantener el ranking completo de la sesión sin excluir por inactividad
        const sorted = Array.from(sessionLikes.entries())
            .sort((a, b) => b[1] - a[1]);

        const list = sorted.slice(0, 20).map(([uid, amount]) => {
            const details = sessionLikerDetails.get(uid) || { username: uid, nickname: uid, profilePictureUrl: '', lastActive: Date.now() };
            return {
                username: uid,
                nickname: details.nickname || uid,
                profilePictureUrl: details.profilePictureUrl || '',
                totalAmount: amount,
                lastActive: details.lastActive || Date.now()
            };
        });

        const likersPayload = {
            list: list,
            streamTotalLikes: streamTotalLikesCounter, // ⚡ total real del stream (incluyendo likes sin uniqueId)
            testAudit: false,
            lastUpdate: new Date().toISOString()
        };
        if (activeLiveRoomId) {
            likersPayload.roomId = String(activeLiveRoomId);
        }
        // Espejar siempre primero a RTDB (0 cuota Firestore; funciona incluso con Firestore en 429)
        mirrorOverlayDocToRtdb('globalStats/topLikers', likersPayload, false);
        saveLocalLiveSessionState();

        // Evaluar agradecimiento + recompensa sorpresa en la cápsula para el #1 en Likes
        maybeTriggerTopLikerAppreciation(list).catch((err) => {
            console.warn('⚠️ [TopLikerThanks] Error evaluando recompensa:', err && err.message ? err.message : err);
        });

        if (db) {
            await setDoc(docFn(db, 'globalStats', 'topLikers'), {
                ...likersPayload,
                lastUpdate: serverTimestamp()
            }, { merge: true });
        }
        console.log(`💾 Top Likers actualizados (${list.length} en live). Total stream: ${streamTotalLikesCounter} likes.`);
    } catch (e) {
        console.error('❌ Error al guardar Top Likers en Firestore (RTDB ya sincronizado):', e);
    }
}

// --- AGRADECIMIENTO Y RECOMPENSA SORPRESA EN CÁPSULA PARA EL #1 EN LIKES ---
const topLikerAppreciationState = {
    inFlight: false,
    lastShoutoutAt: 0,
    lastUid: '',
    lastLikes: 0,
    lastRewardAt: 0
};

function resetTopLikerAppreciationState() {
    topLikerAppreciationState.lastShoutoutAt = 0;
    topLikerAppreciationState.lastUid = '';
    topLikerAppreciationState.lastLikes = 0;
    topLikerAppreciationState.lastRewardAt = 0;
}

async function emitTopLikerCapsuleNotification(payload, options = {}) {
    const deferRtdb = Boolean(options && options.deferRtdb);
    const notifId = (db && typeof docFn === 'function' && typeof collectionFn === 'function')
        ? docFn(collectionFn(db, 'notifications')).id
        : `top_liker_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    if (deferRtdb) {
        if (deferredLudoPayloads.length < 30) {
            deferredLudoPayloads.push({ id: notifId, payload });
        }
    } else {
        mirrorNotificationToRtdb(notifId, payload);
    }

    if (db && !isFirestoreQuotaCooldown() && typeof setDoc === 'function' && typeof docFn === 'function' && typeof collectionFn === 'function') {
        try {
            await setDoc(docFn(collectionFn(db, 'notifications'), notifId), {
                ...payload,
                timestamp: serverTimestamp()
            });
            trackFirestoreWrite(1);
        } catch (err) {
            trackFirestoreError(err);
            console.warn('⚠️ [TopLikerThanks] Firestore notifications omitido (RTDB enviado):', err && err.message ? err.message : err);
        }
    }
    return notifId;
}

async function maybeTriggerTopLikerAppreciation(list) {
    if (topLikerAppreciationState.inFlight) return;
    if (!Array.isArray(list) || list.length === 0) return;
    if (overlayAlertsConfig && overlayAlertsConfig.topLikerShoutoutEnabled === false) return;

    const top = list[0];
    const topUid = String((top && top.username) || '').trim().replace(/^@/, '').toLowerCase();
    const topNickname = String((top && (top.nickname || top.username)) || topUid).trim();
    const topPic = String((top && top.profilePictureUrl) || '').trim();
    const topLikes = Math.max(0, Math.floor(Number((top && top.totalAmount) || 0)));
    if (!topUid) return;

    const minLikes = Math.max(10, Math.floor(Number((overlayAlertsConfig && overlayAlertsConfig.topLikerMinLikes) || 50)));
    const intervalSec = Math.max(60, Math.floor(Number((overlayAlertsConfig && overlayAlertsConfig.topLikerShoutoutIntervalSec) || 240)));
    const intervalMs = intervalSec * 1000;
    const rewardChancePct = Math.max(0, Math.min(100, Number(
        overlayAlertsConfig && overlayAlertsConfig.topLikerRewardChancePct !== undefined
            ? overlayAlertsConfig.topLikerRewardChancePct
            : 45
    )));

    const now = Date.now();
    if (topLikes < minLikes) return;

    const isOvertake = Boolean(topLikerAppreciationState.lastUid && topUid !== topLikerAppreciationState.lastUid);
    const isSameTop = topUid === topLikerAppreciationState.lastUid;
    const elapsedSinceLast = now - topLikerAppreciationState.lastShoutoutAt;

    if (isOvertake) {
        // Si alguien nuevo rebasa al #1, agradecerle pronto (solo anti-ping-pong de 25s si van empatados)
        if (elapsedSinceLast < 25000) return;
    } else {
        // Si sigue siendo el mismo #1, esperar el intervalo completo (4 min) y al menos +25 likes nuevos
        if (elapsedSinceLast < intervalMs) return;
        if (isSameTop && (topLikes - topLikerAppreciationState.lastLikes) < 25) return;
    }

    topLikerAppreciationState.inFlight = true;
    try {
        const resolved = await getCanonicalUserKey(topUid, topNickname);
        const userKey = String((resolved && resolved.userKey) || topUid).trim().replace(/^@/, '').toLowerCase();
        const displayNameBest = String((resolved && resolved.displayName) || topNickname || userKey).trim();
        if (!userKey) return;

        // Actualizar estado de cooldown antes de otorgar para evitar duplicados
        topLikerAppreciationState.lastShoutoutAt = now;
        topLikerAppreciationState.lastUid = topUid;
        topLikerAppreciationState.lastLikes = topLikes;

        const shouldReward = Math.random() * 100 < rewardChancePct;
        let grantedReward = 'thanks';

        if (shouldReward) {
            const ludoEnabled = !(overlayAlertsConfig && overlayAlertsConfig.ludoOverlayEnabled === false);
            let rouletteAvailable = false;
            let rouletteLiveState = null;

            try {
                rouletteLiveState = await getRouletteLiveStateForTicket({ fresh: false });
                if (rouletteLiveState && rouletteLiveState.active && !isRouletteSpinInProgress(rouletteLiveState) && db) {
                    const localDayKey = getLocalDayKey();
                    const roundId = String(rouletteLiveState.roundId || '').trim();
                    const alreadyBought = await getUserRouletteTicketsInRound(userKey, topUid, localDayKey, roundId);
                    if (alreadyBought < MAX_ROULETTE_TICKETS_PER_ROUND) {
                        rouletteAvailable = true;
                    }
                }
            } catch (_) {
                rouletteAvailable = false;
            }

            const candidates = [];
            if (rouletteAvailable) candidates.push('roulette');
            if (ludoEnabled) candidates.push('ludo');

            if (candidates.length > 0) {
                const chosen = candidates[Math.floor(Math.random() * candidates.length)];

                if (chosen === 'roulette' && rouletteLiveState) {
                    await ensureEconomyAuth();
                    const econDb = getEconomyDb();
                    if (econDb && !isFirestoreQuotaCooldown() && typeof docFn === 'function' && typeof collectionFn === 'function' && typeof setDoc === 'function') {
                        try {
                            const reqRef = docFn(collectionFn(econDb, 'rewardRequests'));
                            const nowIso = new Date().toISOString();
                            const localDayKey = getLocalDayKey();
                            const roundId = String(rouletteLiveState.roundId || '').trim();
                            await setDoc(reqRef, {
                                id: reqRef.id,
                                userId: displayNameBest,
                                displayName: displayNameBest,
                                userKey: userKey,
                                tiktokId: topUid,
                                profilePic: topPic,
                                rewardId: 'roulette_spin_1',
                                rewardName: 'ESPACIO GRATIS (TOP LIKES)',
                                cost: 0,
                                ticketNumber: 0,
                                maxTickets: MAX_ROULETTE_TICKETS_PER_ROUND,
                                priceStepPct: 0,
                                status: 'approved',
                                autoApproved: true,
                                processedAt: nowIso,
                                timestamp: nowIso,
                                description: `Regalo automático por ser #1 en Likes (${topLikes.toLocaleString('es-MX')} ❤️): 1 espacio gratis en la ruleta.`,
                                day: localDayKey,
                                rouletteRoundId: roundId,
                                rouletteTicketScope: 'single_round',
                                rouletteSpinsTotal: 1,
                                rouletteSpinsRemaining: 1,
                                source: 'top_liker_reward',
                                profileOrigin: activeProfile
                            });
                            trackFirestoreWrite(1);
                            grantedReward = 'roulette';
                            topLikerAppreciationState.lastRewardAt = now;
                            console.log(`💖🎡 [TopLikerThanks] @${displayNameBest} (${topLikes} likes) recibió 1 espacio GRATIS en la ruleta.`);
                        } catch (rouletteErr) {
                            trackFirestoreError(rouletteErr);
                            console.warn('⚠️ [TopLikerThanks] No se pudo otorgar espacio gratis en ruleta:', rouletteErr && rouletteErr.message ? rouletteErr.message : rouletteErr);
                        }
                    }
                } else if (chosen === 'ludo') {
                    await ensureEconomyAuth();
                    const econDb = getEconomyDb();
                    const defaultBet = Math.max(10, Math.floor(Number((overlayAlertsConfig && overlayAlertsConfig.ludoDefaultBet) || 30)));
                    const result = rollLudoSlots(defaultBet);
                    const spinTsMs = Date.now();
                    let newTotalPoints = null;

                    if (econDb && typeof docFn === 'function' && typeof setDoc === 'function') {
                        try {
                            const userRef = docFn(econDb, 'userStats', userKey);
                            const userSnap = await getUserStatsFresh(userRef, { strict: false });
                            const userData = (userSnap && typeof userSnap.exists === 'function' && userSnap.exists()) ? (userSnap.data() || {}) : {};
                            const currentPoints = Math.max(0, Math.floor(Number(userData.totalPoints || 0)));
                            newTotalPoints = currentPoints + result.payout;

                            const prevRecentSpins = Array.isArray(userData.recentLudoSpins) ? userData.recentLudoSpins : [];
                            const freeSpinRecord = {
                                id: `free_${spinTsMs}_${Math.random().toString(36).slice(2, 6)}`,
                                isFree: true,
                                bet: defaultBet,
                                payout: result.payout,
                                netDelta: result.payout,
                                multiplier: result.multiplier,
                                tier: result.tier,
                                reels: result.reels,
                                ts: spinTsMs
                            };
                            const nextRecentSpins = [freeSpinRecord, ...prevRecentSpins].slice(0, 30);

                            const updateFields = {
                                totalLudoSpins: increment(1),
                                recentLudoSpins: nextRecentSpins,
                                lastActiveAt: serverTimestamp(),
                                updatedAt: serverTimestamp()
                            };
                            if (result.payout > 0) {
                                updateFields.totalPoints = increment(result.payout);
                                updateFields.totalLudoPayout = increment(result.payout);
                                updateFields.totalLudoNet = increment(result.payout);
                            }
                            if (isGamingEconomyOrigin()) {
                                updateFields.gamezLudoSpins = increment(1);
                                if (result.payout > 0) {
                                    updateFields.gamezLudoNet = increment(result.payout);
                                    updateFields.gamezPointsNet = increment(result.payout);
                                }
                            }
                            await setDoc(userRef, updateFields, { merge: true });
                            trackFirestoreWrite(1);
                            rememberUserPoints(userKey, newTotalPoints);

                            if (topUid && topUid !== userKey && result.payout > 0) {
                                const tiktokUserRef = docFn(econDb, 'userStats', topUid);
                                const tiktokSnap = await getUserStatsFresh(tiktokUserRef, { strict: false });
                                if (tiktokSnap && typeof tiktokSnap.exists === 'function' && tiktokSnap.exists()) {
                                    await setDoc(tiktokUserRef, {
                                        totalPoints: newTotalPoints,
                                        _pointsMirroredFrom: userKey,
                                        lastActiveAt: serverTimestamp(),
                                        updatedAt: serverTimestamp()
                                    }, { merge: true });
                                    trackFirestoreWrite(1);
                                }
                            }
                        } catch (ludoErr) {
                            trackFirestoreError(ludoErr);
                            console.warn('⚠️ [TopLikerThanks] Error acreditando ludo gratis:', ludoErr && ludoErr.message ? ludoErr.message : ludoErr);
                        }
                    }

                    grantedReward = 'ludo';
                    topLikerAppreciationState.lastRewardAt = now;

                    const thanksTs = Date.now();
                    await emitTopLikerCapsuleNotification({
                        type: 'top_liker_thanks',
                        userKey,
                        user: displayNameBest,
                        uniqueId: topUid,
                        profilePic: topPic,
                        likes: topLikes,
                        rewardType: 'ludo',
                        icon: '🎰',
                        pill: '🎁 LUDO GRATIS',
                        sub: `Hey @${displayNameBest}, muchas gracias, hasta ahora eres el usuario con más likes con ${topLikes.toLocaleString('es-MX')} ❤️ · ¡Aquí tienes un pase al tragamonedas!`,
                        message: `Hey @${displayNameBest}, muchas gracias, hasta ahora eres el usuario con más likes con ${topLikes.toLocaleString('es-MX')} ❤️ · ¡Aquí tienes un pase al tragamonedas! 🎰`,
                        ts: thanksTs
                    });

                    // Breve pausa para asegurar que el timestamp de servidor de ludo_spin quede estrictamente después del mensaje
                    await new Promise((r) => setTimeout(r, 250));

                    const ludoSpinPayload = {
                        type: 'ludo_spin',
                        isFree: true,
                        source: 'top_liker_reward',
                        userKey,
                        user: displayNameBest,
                        uniqueId: topUid,
                        profilePic: topPic,
                        bet: defaultBet,
                        payout: result.payout,
                        netDelta: result.payout,
                        multiplier: result.multiplier,
                        tier: result.tier,
                        reels: result.reels,
                        remainingPoints: newTotalPoints,
                        message: result.payout > 0
                            ? `🎁 Ludo gratis para @${displayNameBest} ${result.icons.join('')} ganó +${result.payout} pts`
                            : `🎁 Ludo gratis para @${displayNameBest} ${result.icons.join('')}`,
                        ts: Math.max(Date.now(), thanksTs + 250)
                    };

                    await emitTopLikerCapsuleNotification(ludoSpinPayload, {
                        deferRtdb: isMysteryCardBlockingLudo()
                    });
                    console.log(`💖🎰 [TopLikerThanks] @${displayNameBest} (${topLikes} likes) recibió 1 Ludo GRATIS (${result.icons.join('')} -> +${result.payout} pts).`);
                    return;
                }
            }
        }

        if (grantedReward === 'roulette') {
            await emitTopLikerCapsuleNotification({
                type: 'top_liker_thanks',
                userKey,
                user: displayNameBest,
                uniqueId: topUid,
                profilePic: topPic,
                likes: topLikes,
                rewardType: 'roulette',
                icon: '🎡',
                pill: '🎟️ RULETA GRATIS',
                sub: `Hey @${displayNameBest}, muchas gracias, hasta ahora eres el usuario con más likes con ${topLikes.toLocaleString('es-MX')} ❤️ · ¡Aquí tienes un pase a la ruleta!`,
                message: `Hey @${displayNameBest}, muchas gracias, hasta ahora eres el usuario con más likes con ${topLikes.toLocaleString('es-MX')} ❤️ · ¡Aquí tienes un pase a la ruleta! 🎡`,
                ts: Date.now()
            });
            return;
        }

        // Saludo puro de agradecimiento (sin premio esta vez)
        await emitTopLikerCapsuleNotification({
            type: 'top_liker_thanks',
            userKey,
            user: displayNameBest,
            uniqueId: topUid,
            profilePic: topPic,
            likes: topLikes,
            rewardType: 'thanks',
            icon: '💖',
            pill: `#1 · ${topLikes.toLocaleString('es-MX')} ❤️`,
            sub: `Hey @${displayNameBest}, muchas gracias, hasta ahora eres el usuario con más likes con ${topLikes.toLocaleString('es-MX')} ❤️`,
            message: `Hey @${displayNameBest}, muchas gracias, hasta ahora eres el usuario con más likes con ${topLikes.toLocaleString('es-MX')} ❤️`,
            ts: Date.now()
        });
        console.log(`💖 [TopLikerThanks] Saludo de agradecimiento en cápsula para @${displayNameBest} (${topLikes} likes).`);
    } finally {
        topLikerAppreciationState.inFlight = false;
    }
}

// Mapa de donaciones de la sesión
const sessionDonations = new Map();
const sessionGifterDetails = new Map();

// Rangos de donadores (Top 3)
let donorRanks = {
    gold: null,   // { user, amount }
    silver: null,
    bronze: null
};

function resetDonationTracking() {
    try {
        sessionDonations.clear();
        sessionGifterDetails.clear();
        sessionLikes.clear();
        resetTopLikerAppreciationState();
        sessionLikerDetails.clear();
        sessionFollows.clear();
        sessionShares.clear();
        sessionTotalCoins = 0;
        tempVipUsers.clear();
        tempDonadorUsers.clear();
        runtimeSuperfanUsers.clear();
        donorRanks = { gold: null, silver: null, bronze: null };
        if (global.activeGiftStreaks) {
            for (const s of global.activeGiftStreaks.values()) {
                if (s && s.timer) clearTimeout(s.timer);
            }
            global.activeGiftStreaks.clear();
        }
        if (global.giftCoinRemainder) global.giftCoinRemainder.clear();
        userGiftRemainderCache.clear();
        livePresenceMap.clear();
        const resetPayload = {
            list: [],
            testAudit: false,
            lastUpdate: new Date().toISOString()
        };
        mirrorOverlayDocToRtdb('globalStats/topGifters', resetPayload, false);
        mirrorOverlayDocToRtdb('globalStats/topLikers', { ...resetPayload, streamTotalLikes: 0 }, false);
        if (db) {
            setDoc(docFn(db, 'globalStats', 'topGifters'), {
                list: [],
                testAudit: false,
                lastUpdate: new Date()
            }, { merge: true }).catch(() => {});

            setDoc(docFn(db, 'globalStats', 'topLikers'), {
                list: [],
                streamTotalLikes: 0,
                testAudit: false,
                lastUpdate: new Date()
            }, { merge: true }).catch(() => {});
        }
        console.log('🔄 Tracking de donadores, likes y presencia reiniciado.');
    } catch (_) {}
}

async function recalculateDonorRanks() {
    // Mantener el ranking completo de la sesión sin excluir por inactividad
    const sorted = Array.from(sessionDonations.entries())
        .sort((a, b) => b[1] - a[1]);

    donorRanks = {
        gold: sorted[0] ? { user: sorted[0][0], amount: sorted[0][1] } : null,
        silver: sorted[1] ? { user: sorted[1][0], amount: sorted[1][1] } : null,
        bronze: sorted[2] ? { user: sorted[2][0], amount: sorted[2][1] } : null
    };

    console.log(`🏆 Ranking Donadores (${sorted.length} en live):`, donorRanks);

    // Guardar ranking completo de la sesión en RTDB y Firestore
    if (db || rtdb) {
        try {
            const list = sorted.slice(0, 20).map(([uid, amount]) => {
                const details = sessionGifterDetails.get(uid) || { username: uid, nickname: uid, profilePictureUrl: '' };
                return {
                    username: uid,
                    nickname: details.nickname || uid,
                    profilePictureUrl: details.profilePictureUrl || '',
                    totalAmount: amount
                };
            });

            const giftersPayload = {
                list: list,
                roomId: activeLiveRoomId ? String(activeLiveRoomId) : null,
                testAudit: false,
                lastUpdate: new Date().toISOString()
            };
            // Espejar siempre primero a RTDB (funciona incluso con Firestore en 429)
            mirrorOverlayDocToRtdb('globalStats/topGifters', giftersPayload, false);
            saveLocalLiveSessionState();

            if (db) {
                await setDoc(docFn(db, 'globalStats', 'topGifters'), {
                    ...giftersPayload,
                    lastUpdate: serverTimestamp()
                }, { merge: true });
            }
            console.log(`💾 Top Gifters actualizados (${list.length} en live).`);
        } catch (e) {
            console.error('❌ Error al guardar Top Gifters en Firestore (RTDB ya sincronizado):', e);
        }
    }
}

let _donorRanksDebounceTimeout = null;
function scheduleRecalculateDonorRanks() {
    if (_donorRanksDebounceTimeout) clearTimeout(_donorRanksDebounceTimeout);
    _donorRanksDebounceTimeout = setTimeout(() => {
        recalculateDonorRanks().catch(() => {});
    }, 2000);
}

// Conectar al Live
async function connectToLive() {
    if (manualDisconnect) {
        console.log('⏹️ Conexión abortada: Desconexión manual activa.');
        isRetrying = false;
        return;
    }
    if (isConnecting) return;
    isConnecting = true;
    isRetrying = false;

    if (tiktokLiveConnection && tiktokLiveConnection.isConnected) {
         isConnecting = false;
         lastConnectionError = '';
         return;
    }

    console.log(`🔎 Buscando Live de @${TIKTOK_USERNAME}...`);

    tiktokLiveConnection.connect()
        .then(state => {
            console.log(`✅ Conectado al Live de ${state.roomId}!`);
            isConnecting = false;
            isRetrying = false;
            consecutiveTikTokBlockErrors = 0;
            consecutiveOfflineErrors = 0;
            lastConnectionError = '';
        })
        .catch(err => {
            let msg = String(err && err.message ? err.message : (typeof err === 'string' ? err : ''));
            if ((!msg || msg === 'Error') && err && Array.isArray(err.errors) && err.errors.length > 0) {
                msg = err.errors.map(e => String((e && e.message) || e || '')).filter(Boolean).join(' | ');
            }
            if (!msg && err && err.exception) {
                msg = String(err.exception.message || err.exception);
            }
            if (!msg) msg = String(err || 'Error desconocido');
            const msgLower = msg.toLowerCase();
            isConnecting = false;

            const isInvalidApiKey = (
                msgLower.includes('invalid api') ||
                msgLower.includes('api invalid') ||
                msgLower.includes('api key is invalid') ||
                msgLower.includes('api key') ||
                msgLower.includes('apikey') ||
                msgLower.includes('401') ||
                msgLower.includes('unauthorized')
            );

            const hasConfiguredEulerKey = Boolean(String(config.eulerApiKey || '').trim() || String(process.env.SIGN_API_KEY || '').trim());
            if (isInvalidApiKey && hasConfiguredEulerKey && !bypassInvalidEulerKey) {
                bypassInvalidEulerKey = true;
                const errMsg = '⚠️ Euler Stream rechazó la API Key configurada en este perfil ("API Key inválida"). Reintentando automáticamente sin API Key...';
                lastConnectionError = errMsg;
                console.warn(errMsg, 'Detalle:', msg);
                if (!manualDisconnect) {
                    setTimeout(() => {
                        if (manualDisconnect) return;
                        tiktokConnectionOptions = buildTikTokConnectionOptions();
                        cleanupTikTokConnection();
                        tiktokLiveConnection = new WebcastPushConnection(TIKTOK_USERNAME, tiktokConnectionOptions);
                        setupListeners();
                        connectToLive();
                    }, 1500);
                }
                return;
            }

            const isTikTokBlockError = (
                msgLower.includes('sigi_state') ||
                msgLower.includes('blocked by tiktok') ||
                msgLower.includes('captcha') ||
                msgLower.includes('invalid response from api: ""') ||
                msgLower.includes('failed to retrieve room id from all sources')
            );
            const isOfflineError = (
                !isTikTokBlockError && (
                    msgLower.includes("isn't online") ||
                    msgLower.includes('offline') ||
                    msgLower.includes('not found') ||
                    msgLower.includes('no live')
                )
            );

            let retryDelayMs = 15000;

            if (isTikTokBlockError) {
                consecutiveTikTokBlockErrors++;
                consecutiveOfflineErrors = 0;
                const blockBackoffs = [25000, 45000, 90000, 150000, 180000];
                retryDelayMs = blockBackoffs[Math.min(consecutiveTikTokBlockErrors - 1, blockBackoffs.length - 1)];
                const waitSec = Math.round(retryDelayMs / 1000);
                const errMsg = `🛡️ TikTok bloqueó temporalmente la lectura de sala (SIGI_STATE / anti-bot). Pausando ${waitSec}s para desbloquear tu IP y reintentar automáticamente. Tip: si persiste, agrega las cookies "sessionId" + "tt-target-idc" en Configuración o reinicia tu router/Wi-Fi.`;
                lastConnectionError = errMsg;
                console.warn(errMsg, 'Detalle:', msg);
            } else if (msgLower.includes('too many connections') || msgLower.includes('rate limit') || msgLower.includes('429')) {
                consecutiveTikTokBlockErrors++;
                retryDelayMs = Math.min(120000, 30000 * consecutiveTikTokBlockErrors);
                const errMsg = `⏳ Límite temporal de conexiones en Euler Stream (429). Reintentando en ${Math.round(retryDelayMs / 1000)}s...`;
                lastConnectionError = errMsg;
                console.warn(errMsg, 'Detalle:', msg);
            } else if (msg.includes('Unexpected server response: 200') || msg.includes('400')) {
                consecutiveTikTokBlockErrors = 0;
                retryDelayMs = 20000;
                const errMsg = '❌ Error 400/200: TikTok rechazó la conexión. Puede que no estés en LIVE o que TikTok detecte actividad inusual. Verifica que tu sesión esté activa.';
                lastConnectionError = errMsg;
                console.error(errMsg);
            } else if (isOfflineError) {
                consecutiveTikTokBlockErrors = 0;
                consecutiveOfflineErrors++;
                retryDelayMs = consecutiveOfflineErrors > 5 ? 30000 : 20000;
                const errMsg = `❌ No se encontró live activo para @${TIKTOK_USERNAME}. Asegúrate de estar en live antes de conectar.`;
                lastConnectionError = errMsg;
                console.warn(errMsg);
            } else {
                consecutiveTikTokBlockErrors = 0;
                retryDelayMs = 15000;
                lastConnectionError = `❌ Error al conectar: ${msg}`;
                console.error('❌ Error al conectar:', msg);
            }

            if (!manualDisconnect) {
                const retrySec = Math.round(retryDelayMs / 1000);
                console.log(`🔄 Reintentando en ${retrySec} segundos...`);
                isRetrying = true;
                retryTimeoutEnd = Date.now() + retryDelayMs;
                if (retryTimeoutId) clearTimeout(retryTimeoutId);
                retryTimeoutId = setTimeout(() => {
                    if (manualDisconnect) {
                        isRetrying = false;
                        return;
                    }
                    isRetrying = false;
                    tiktokConnectionOptions = buildTikTokConnectionOptions();
                    cleanupTikTokConnection();
                    tiktokLiveConnection = new WebcastPushConnection(TIKTOK_USERNAME, tiktokConnectionOptions);
                    setupListeners();
                    connectToLive();
                }, retryDelayMs);
            } else {
                isRetrying = false;
                console.log('⏹️ Desconexión manual activa. No se reintentará conexión.');
            }
        });
}

// Lista de usuarios temporales
const tempVipUsers = new Set();

// Variables globales para Lector Chat (TTS)
const ttsLogs = [];
const ttsCooldowns = new Map();
let activeTtsQueue = [];

// Manejar pedido de canción
async function resolveTrackFromQuery(query) {
    try {
        // 1. Buscar en iTunes
        const searchUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&limit=15`;
        const response = await axios.get(searchUrl, { timeout: 5000 });
        if (!response.data || response.data.resultCount === 0) {
            return null;
        }

    const results = response.data.results;
    const avoidKeywords = ['karaoke', 'tribute', 'cover', 'instrumental', 'remix', 'lullaby', 'rendition', 'slowed', 'reverb'];
    
    // 2. Filtrar resultados "malos" (covers, karaoke, etc.)
    const validResults = results.filter(t => {
        const lowerName = (t.trackName || '').toLowerCase();
        const lowerArtist = (t.artistName || '').toLowerCase();
        const lowerCollection = (t.collectionName || '').toLowerCase();
        const hasBadWord = avoidKeywords.some(kw =>
            lowerName.includes(kw) ||
            lowerArtist.includes(kw) ||
            lowerCollection.includes(kw)
        );
        return !hasBadWord;
    });

    // Si no hay resultados válidos, usamos los originales (mejor algo que nada)
    const candidates = validResults.length > 0 ? validResults : results;

    // 3. Sistema de Puntuación (Scoring) para encontrar el mejor match
    // Dividimos el query en palabras clave
    const normalizedQuery = query.toLowerCase().replace(/[^a-z0-9áéíóúñü ]/g, '');
    const queryWords = normalizedQuery.split(/\s+/).filter(w => w.length > 1);
    
    let bestTrack = null;
    let maxScore = -1;

    for (const t of candidates) {
        const tName = (t.trackName || '').toLowerCase();
        const tArtist = (t.artistName || '').toLowerCase();
        // Normalizamos el texto del track para buscar coincidencias
        const fullText = `${tName} ${tArtist}`.replace(/[^a-z0-9áéíóúñü ]/g, '');
        
        let score = 0;
        
        // Puntos por cada palabra del query encontrada en el resultado
        for (const w of queryWords) {
            if (fullText.includes(w)) score += 1;
        }

        // Puntos extra si el Artista coincide exactamente con una parte del query
        if (normalizedQuery.includes(tArtist)) score += 3;
        
        // Puntos extra si el Track coincide exactamente
        if (normalizedQuery.includes(tName)) score += 3;

        // Puntos extra por coincidencia EXACTA de Artista - Cancion (o viceversa)
        const combinedA = `${tArtist} ${tName}`.replace(/[^a-z0-9áéíóúñü ]/g, '');
        const combinedB = `${tName} ${tArtist}`.replace(/[^a-z0-9áéíóúñü ]/g, '');
        if (normalizedQuery.includes(combinedA) || normalizedQuery.includes(combinedB)) score += 5;

        if (score > maxScore) {
            maxScore = score;
            bestTrack = t;
        }
    }

    // UMBRAL DE CALIDAD: Si el score es muy bajo, asumimos que no es lo que el usuario pidió
    // (Ej: Usuario pide "Bad Bunny Monaco" y iTunes devuelve "Monaco" de otro artista random con score 1)
    if (maxScore < 2 && queryWords.length > 1) {
        console.log(`⚠️ Low match score (${maxScore}) for "${query}". Falling back to raw input.`);
        return null; // Esto activará el fallback a parseRawQueryToTrack
    }

    const track = bestTrack || candidates[0];

    const songName = track.trackName;
    const artistName = track.artistName;
    const artworkUrl = String(track.artworkUrl100 || '').replace('100x100', '1200x1200');
    const appleMusicId = track.trackId;
    const trackViewUrl = track.trackViewUrl || '';
    const genre = track.primaryGenreName || ''; // Extract Genre

    if (!songName || !artistName || !appleMusicId) {
        return null;
    }
    return { songName, artistName, artworkUrl, appleMusicId: String(appleMusicId), trackViewUrl, genre };
    } catch (e) {
        console.warn('⚠️ No se pudo consultar la API de iTunes:', e && e.message ? e.message : String(e));
        return null;
    }
}

function parseRawQueryToTrack(rawQuery) {
    const raw = String(rawQuery || '').trim();
    if (!raw) return null;
    const candidates = [
        ' - ',
        ' — ',
        ' – ',
        ' —',
        '–',
        '—'
    ];
    let parts = null;
    for (let i = 0; i < candidates.length; i++) {
        const sep = candidates[i];
        if (raw.includes(sep)) {
            const p = raw.split(sep).map(s => String(s || '').trim()).filter(Boolean);
            if (p.length >= 2) { parts = p; break; }
        }
    }
    if (!parts) return { songName: raw, artistName: '', artworkUrl: '', appleMusicId: '', trackViewUrl: '', genre: '' };
    const artistName = parts[0] || '';
    const songName = parts.slice(1).join(' - ').trim();
    return { songName: songName || raw, artistName, artworkUrl: '', appleMusicId: '', trackViewUrl: '', genre: '' };
}

async function resolveTrackFromSeparatedRaw(rawQuery) {
    const raw = String(rawQuery || '').trim();
    if (!raw) return null;
    const seps = [' - ', ' — ', ' – ', '—', '–', '-'];
    let parts = null;
    for (let i = 0; i < seps.length; i++) {
        const sep = seps[i];
        if (raw.includes(sep)) {
            const p = raw.split(sep).map(s => String(s || '').trim()).filter(Boolean);
            if (p.length >= 2) { parts = p; break; }
        }
    }
    if (!parts) return null;
    const a = parts[0];
    const b = parts.slice(1).join(' ').trim();
    if (!a || !b) return null;
    try {
        const r1 = await resolveTrackFromQuery(`${a} ${b}`);
        if (r1) return r1;
    } catch (_) {}
    try {
        const r2 = await resolveTrackFromQuery(`${b} ${a}`);
        if (r2) return r2;
    } catch (_) {}
    return null;
}

async function handleSongRequest(user, query, options = {}) {
    try {
        const sendToQueue = options.sendToQueue !== false;
        const sendToCider = options.sendToCider !== false;
        const isTest = !!options.isTest;
        const source = options.source ? String(options.source) : '';
        const userId = options.userId ? String(options.userId).trim() : '';
        const displayName = options.displayName ? String(options.displayName).trim() : '';
        const rawQuery = options.rawQuery ? String(options.rawQuery).trim() : '';
        // Guard final: jamás guardar códigos de vinculación (ZR-XXXX) ni subcomandos ZR como solicitud de canción
        if (!isTest && (isZrLinkCodeText(query) || isZrLinkCodeText(rawQuery) || isReservedZrSubcommand(query) || isReservedZrSubcommand(rawQuery))) {
            console.log(`🛡️ Pedido ignorado por ser código/comando ZR y no canción: "${rawQuery || query}"`);
            return { ok: false, error: 'Código o comando ZR ignorado (no es una canción)' };
        }
        try { await ensureBadgeSetsFresh(); } catch (_) {}
        try { await firebaseAuthPromise; } catch (_) {}

        // --- BLOQUEAR ENLACES DE SPOTIFY (Solo se aceptan YouTube o Apple Music) ---
        if (detectUnsupportedMusicUrl(query || rawQuery)) {
            console.log(`🚫 Petición con enlace de Spotify ignorada: "${rawQuery || query}"`);
            return { ok: false, error: 'Solo se aceptan enlaces de YouTube o Apple Music (no Spotify).' };
        }

        // --- DETECTAR Y PROCESAR ENLACE DE YOUTUBE O APPLE MUSIC ---
        const ytUrl = detectYoutubeUrl(query || rawQuery);
        const amUrl = !ytUrl ? detectAppleMusicUrl(query || rawQuery) : null;
        if (ytUrl) {
            // Verificar si el candado de YouTube por likes está habilitado (desactivado por defecto)
            const isLockEnabled = overlayAlertsConfig.enableLikesYoutubeLock === true;
            if (isLockEnabled) {
                const targetLikes = Number(overlayAlertsConfig.likesTargetForYoutubeLink) || 999;
                
                // Calcular total likes de sesión de forma unificada y precisa (evita el desfase por throttling de usuarios)
                const safeOffset = Math.max(0, Number(likesGoalStartOffset) || 0);
                const totalSessionLikes = streamTotalLikesCounter > 0
                    ? Math.max(0, streamTotalLikesCounter - safeOffset)
                    : Array.from(sessionLikes.values()).reduce((a, b) => a + b, 0);

                if (totalSessionLikes < targetLikes) {
                    const missingLikes = targetLikes - totalSessionLikes;
                    console.log(`🔒 Petición con enlace de YouTube bloqueada: Faltan ${missingLikes} likes (llevamos ${totalSessionLikes}/${targetLikes})`);
                    
                    if (db && typeof addDoc === 'function' && typeof collection === 'function') {
                        try {
                            const rawMsg = overlayAlertsConfig.likesLockAlertMsg || "🔒 Enlaces bloqueados: Faltan {faltan} likes en el Live (llevamos {llevamos}/{meta}) ❤️";
                            const formattedMsg = rawMsg
                                .replace(/{faltan}/g, missingLikes)
                                .replace(/{llevamos}/g, totalSessionLikes)
                                .replace(/{meta}/g, targetLikes);

                            await addDoc(collection(db, 'notifications'), {
                                type: 'like',
                                user: displayName || user || 'Zero FM',
                                message: formattedMsg,
                                timestamp: serverTimestamp()
                            });
                        } catch (e) {
                            console.error('Error guardando notificación de likes bloqueados:', e);
                        }
                    }
                    
                    return { ok: false, error: `Meta de enlaces bloqueada: faltan ${missingLikes} likes` };
                }
            }

            options.link = ytUrl;
            const ytMetadata = await extractYoutubeMetadata(ytUrl);
            if (ytMetadata) {
                options.songName = ytMetadata.title;
                options.artistName = ytMetadata.artist;
                options.artworkUrl = ytMetadata.artworkUrl;
                console.log(`✅ Metadatos extraídos de YouTube para bot: "${ytMetadata.title}" por "${ytMetadata.artist}", portada: "${ytMetadata.artworkUrl}"`);
            } else {
                const cleanTextQuery = String(query || '').replace(ytUrl, '').trim().replace(/\s+-\s+/g, ' ').trim();
                if (cleanTextQuery.length > 0) {
                    const parsedFallback = parseRawQueryToTrack(cleanTextQuery);
                    if (parsedFallback && parsedFallback.songName) {
                        options.songName = parsedFallback.songName;
                        options.artistName = parsedFallback.artistName || "Desconocido";
                    } else {
                        options.songName = cleanTextQuery;
                        options.artistName = "Desconocido";
                    }
                } else {
                    options.songName = "Video de YouTube";
                    options.artistName = "Ver Enlace";
                }
                console.warn(`⚠️ No se pudieron extraer metadatos de YouTube. Usando fallback: "${options.songName}" - "${options.artistName}"`);
            }
        } else if (amUrl) {
            options.link = amUrl;
            const amMetadata = await extractAppleMusicMetadata(amUrl);
            if (amMetadata) {
                options.songName = amMetadata.title;
                options.artistName = amMetadata.artist;
                options.artworkUrl = amMetadata.artworkUrl;
                options.appleMusicId = amMetadata.appleMusicId;
                console.log(`✅ Metadatos extraídos de Apple Music para bot: "${amMetadata.title}" por "${amMetadata.artist}" (ID: ${amMetadata.appleMusicId})`);
            } else {
                const cleanTextQuery = String(query || '').replace(amUrl, '').trim().replace(/\s+-\s+/g, ' ').trim();
                if (cleanTextQuery.length > 0) {
                    const parsedFallback = parseRawQueryToTrack(cleanTextQuery);
                    if (parsedFallback && parsedFallback.songName) {
                        options.songName = parsedFallback.songName;
                        options.artistName = parsedFallback.artistName || "Desconocido";
                    } else {
                        options.songName = cleanTextQuery;
                        options.artistName = "Desconocido";
                    }
                } else {
                    options.songName = "Canción de Apple Music";
                    options.artistName = "Ver Enlace";
                }
                console.warn(`⚠️ No se pudieron extraer metadatos de Apple Music. Usando fallback: "${options.songName}" - "${options.artistName}"`);
            }
        }

        let resolved = null;
        const overrideSong = String(options.songName || '').trim();
        const overrideArtist = String(options.artistName || '').trim();
        const overrideArtwork = String(options.artworkUrl || '').trim();
        const overrideId = options.appleMusicId ? String(options.appleMusicId).trim() : '';
        const hasManualTrack = !!(overrideSong && overrideArtist);
        if (hasManualTrack) {
            resolved = {
                songName: overrideSong,
                artistName: overrideArtist,
                artworkUrl: overrideArtwork,
                appleMusicId: overrideId,
                trackViewUrl: ''
            };
            if (sendToCider && !resolved.appleMusicId) {
                try {
                    const idLookup = await resolveTrackFromQuery(`${overrideSong} ${overrideArtist}`);
                    if (idLookup && idLookup.appleMusicId) {
                        resolved.appleMusicId = idLookup.appleMusicId;
                        resolved.trackViewUrl = idLookup.trackViewUrl || '';
                        if (!resolved.artworkUrl) resolved.artworkUrl = idLookup.artworkUrl || '';
                    }
                } catch (_) {}
            }
        } else if (overrideId) {
            resolved = {
                songName: String(query || '').trim() || 'Sin título',
                artistName: overrideArtist,
                artworkUrl: overrideArtwork,
                appleMusicId: overrideId,
                trackViewUrl: ''
            };
        } else {
            try {
                resolved = await resolveTrackFromQuery(query);
            } catch (_) {
                resolved = null;
            }
        }

        let usedFallback = false;
        if (!resolved) {
            if (rawQuery && rawQuery !== query) {
                try {
                    const sepResolved = await resolveTrackFromSeparatedRaw(rawQuery);
                    if (sepResolved) resolved = sepResolved;
                } catch (_) {}
            }
        }
        if (!resolved) {
            const fallback = parseRawQueryToTrack(rawQuery || query);
            if (fallback) {
                resolved = fallback;
                usedFallback = true;
                console.log(`⚠️ Track no encontrado por búsqueda. Guardando pedido raw: ${rawQuery || query}`);
            } else {
                console.log(`⚠️ No se encontró la canción: ${query}`);
                return { ok: false, error: 'No se encontró track' };
            }
        }

        let songName = String(resolved.songName || '').trim();
        let artistName = String(resolved.artistName || '').trim();

        if (!songName) songName = 'Sin título';
        if (!artistName) artistName = 'Desconocido';

        if (songName.length > 140) {
            songName = songName.substring(0, 137) + '...';
        }
        if (artistName.length > 140) {
            artistName = artistName.substring(0, 137) + '...';
        }

        const artworkUrl = resolved.artworkUrl;
        const appleMusicId = resolved.appleMusicId;
        const trackViewUrl = resolved.trackViewUrl;
        const genre = resolved.genre || '';

        console.log(`🎵 Canción encontrada: ${songName} - ${artistName} (${genre || 'Sin género'})`);

        const now = new Date();
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        const hora = `${hh}:${mm}`;
        const songId = `${user}-${songName}-${artistName}-${hora}`.replace(/[^\p{L}\p{N}-]/gu, '');
        const currentDay = getLocalDateKey();
        const liveCodeEnv = String(process.env.ZEROFM_LIVE_CODE || '').trim();
        const liveCodeStatus = String(await getLiveCodeCached() || '').trim();
        const liveCode = (liveCodeStatus || liveCodeEnv || '').trim();

        const requestData = {
            id: songId,
            usuario: user,
            displayName: displayName || '',
            cancion: songName,
            artista: artistName,
            cover: artworkUrl,
            appleMusicId: appleMusicId || '',
            ts: serverTimestamp(),
            status: 'pending',
            day: currentDay,
            genre: genre,
            liveCode: liveCode || '',
            profilePhoto: options.profilePhoto || options.profilePic || '',
            profilePic: options.profilePhoto || options.profilePic || '',
            link: options.link || ''
        };
        requestData.source = 'tiktok';
        if (source && String(source).trim() && String(source).trim().toLowerCase() !== 'tiktok') {
            requestData.subsource = String(source).trim();
        }
        if (userId) requestData.userId = userId;
        const badge = getBadgeForUser(user, userId, displayName);
        if (badge) requestData.badge = badge;
        console.log(`🏷️ Badge para ${displayName || user} -> ${badge || 'ninguna'}`);
        if (isTest) {
            requestData.isSimulation = true;
            requestData.isTest = true;
            requestData.source = 'test';
        }
        if (usedFallback) requestData.unresolved = true;

        let queueSaved = false;
        let queueDocId = '';
        if (sendToQueue) {
            try {
                // Verificar si ya existe un documento con el mismo id (evita duplicados entre instancias)
                let alreadyExists = false;
                try {
                    const existingQ = queryFn(
                        collectionFn(db, 'solicitudes'),
                        whereFn('id', '==', songId)
                    );
                    const existingSnap = await getDocsFn(existingQ);
                    if (!existingSnap.empty) {
                        alreadyExists = true;
                        queueDocId = existingSnap.docs[0].id;
                        queueSaved = true;
                        console.log(`⚠️ Solicitud duplicada detectada (ya existe id="${songId}"). Ignorando escritura.`);
                    }
                } catch (_) {}

                if (!alreadyExists) {
                    // Marcar como procesada antes de escribir en Firestore para evitar que el listener onSnapshot la envíe por duplicado a Cider
                    markSolicitudProcessed(songId);
                    await setDoc(docFn(db, 'solicitudes', songId), requestData);
                    queueSaved = true;
                    queueDocId = songId;
                    console.log(`✅ Agregada a la lista visual`);
                }
            } catch (e) {
                const code = String(e && (e.code || e.status) ? (e.code || e.status) : '').toLowerCase();
                const msg = String(e && e.message ? e.message : e);
                const isPerm = code.includes('permission') || msg.includes('PERMISSION_DENIED');
                const isQuota = code.includes('resource-exhausted') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('Quota exceeded') || msg.includes('429');
                if (isPerm) {
                    try {
                        const freshStatus = String(await getLiveCodeCached({ force: true }) || '').trim();
                        const fresh = (freshStatus || liveCodeEnv || '').trim();
                        if (fresh && fresh !== String(requestData.liveCode || '')) {
                            requestData.liveCode = fresh;
                            markSolicitudProcessed(songId);
                            await setDoc(docFn(db, 'solicitudes', songId), requestData);
                            queueSaved = true;
                            queueDocId = songId;
                            console.log(`✅ Agregada a la lista visual`);
                        } else {
                            console.warn(`🚫 Firestore rechazó escritura (permiso). liveCode usado=${maskLiveCode(requestData.liveCode)} liveCode status=${maskLiveCode(freshStatus)}`);
                        }
                    } catch (_) {}
                }
                if (!queueSaved) processedSolicitudIds.delete(songId);
                if (isQuota) {
                    console.warn(`⚠️ [Cuota Firebase] Firestore agotó su cuota diaria (429 RESOURCE_EXHAUSTED). Continuando envío directo a Cider...`);
                } else if (!sendToCider) {
                    throw e;
                } else {
                    console.warn(`⚠️ No se pudo guardar en lista Firestore (${msg}). Intentando enviar a Cider de todos modos...`);
                }
            }
        }

        let ciderSent = false;
        let ciderQueued = false;
        if (sendToCider) {
            if (ciderSocket && ciderSocket.connected) {
                if (!appleMusicId) {
                    console.warn('⚠️ No se pudo enviar a Cider: falta AppleMusicId (activa búsqueda o provee el ID).');
                } else {
                    try {
                        ciderSocket.emit('safe_pre_add_queue', {
                            artwork: { url: artworkUrl },
                            name: songName,
                            artistName: artistName,
                            requester: displayName || user,
                            requesterId: userId || '',
                            playParams: { id: String(appleMusicId) },
                            url: trackViewUrl,
                            next: true
                        });
                        ciderSocket.emit('playback:queue:add-next', { id: String(appleMusicId) });
                        ciderSent = true;
                        console.log(`🎧 Enviada orden a Cider (ID: ${appleMusicId})`);
                        
                        // Actualizar Firestore con ciderSent = true
                        if (queueDocId) {
                            updateDocFn(docFn(db, 'solicitudes', queueDocId), { ciderSent: true }).catch(() => {});
                        }
                    } catch (e) {
                        console.warn(`⚠️ Error enviando a Cider. Pedido se mantiene en lista.`, e && e.message ? e.message : String(e));
                    }
                }
            } else {
                ciderQueued = true;
                enqueueCider({ source: source || 'request', user, userId, query, songName, artistName, artworkUrl, appleMusicId, trackViewUrl, queueSaved, docId: queueDocId, id: songId });
                console.warn(`⚠️ Cider no conectado. Pedido en cola para reintento.`);
            }
        }

        return {
            ok: true,
            user,
            query,
            track: { songName, artistName, artworkUrl, appleMusicId, trackViewUrl },
            sendToQueue,
            queueSaved,
            queueDocId,
            sendToCider,
            ciderConnected: !!(ciderSocket && ciderSocket.connected),
            ciderSent,
            ciderQueued
        };
    } catch (error) {
        console.error("❌ Error procesando pedido:", error.message);
        return { ok: false, error: error.message || String(error) };
    }
}

function getLocalDateKey() {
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
        const dd = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${dd}`;
    }
}

// Mantener el proceso vivo ante excepciones y promesas no manejadas
process.on('uncaughtException', (err) => {
    console.error('⚠️ [FATAL] Excepción no capturada (uncaughtException):', err);
});

process.on('unhandledRejection', (reason, promise) => {
    console.warn('⚠️ [WARN] Promesa no manejada capturada (unhandledRejection):', reason);
});
