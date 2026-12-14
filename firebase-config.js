/**
 * firebase-config.js — Zero FM
 * ─────────────────────────────────────────────────────────────────────────
 * Configuración compartida de Firebase para todos los overlays.
 * Carga este archivo ANTES de cualquier script que use Firebase.
 *
 * Uso en cada overlay:
 *   <script src="firebase-config.js"></script>
 *   ...y luego en el JS del overlay:
 *   firebase.initializeApp(window.ZERO_FM_FIREBASE);
 * ─────────────────────────────────────────────────────────────────────────
 */
var __ZERO_FM_PROFILES = {
    music: {
        apiKey:            "AIzaSyA6c3EaIvuPEfM6sTV0YHqCBHuz35ZmNIU",
        authDomain:        "zero-strom-web.firebaseapp.com",
        projectId:         "zero-strom-web",
        storageBucket:     "zero-strom-web.firebasestorage.app",
        messagingSenderId: "758369466349",
        appId:             "1:758369466349:web:f2ced362a5a049c70b59e4",
        databaseURL:       "https://zero-strom-web-default-rtdb.firebaseio.com"
    },
    gamez: {
        apiKey:            "AIzaSyC9zlwtUUq7eNUoZ1QVcEOY4-NI_4fKU5Y",
        authDomain:        "zer0-gaming.firebaseapp.com",
        projectId:         "zer0-gaming",
        storageBucket:     "zer0-gaming.firebasestorage.app",
        messagingSenderId: "512862504825",
        appId:             "1:512862504825:web:a0cea40d1435e74d6851a8",
        databaseURL:       "https://zer0-gaming-default-rtdb.firebaseio.com",
        measurementId:     "G-LTZW7V5X7P"
    }
};

var __requestedProfile = '';
if (typeof window !== 'undefined' && window.location && window.location.search) {
    try {
        __requestedProfile = String(new URLSearchParams(window.location.search).get('profile') || '').trim().toLowerCase();
    } catch (_) {}
}
var __selectedProfileConfig = (__requestedProfile === 'gamez' || __requestedProfile === 'videojuegos' || __requestedProfile === 'gaming' || __requestedProfile === 'game.zer0')
    ? __ZERO_FM_PROFILES.gamez
    : __ZERO_FM_PROFILES.music;

var firebaseConfig = (typeof window !== 'undefined' && (window.ZERO_FM_FIREBASE || window.firebaseConfig)) || __selectedProfileConfig;

if (typeof window !== 'undefined') {
    window.ZERO_FM_FIREBASE = firebaseConfig;
    window.firebaseConfig = firebaseConfig;
    if (!window.ZERO_FM_PROFILE && __selectedProfileConfig === __ZERO_FM_PROFILES.gamez) {
        window.ZERO_FM_PROFILE = { name: 'gamez', tiktokUsername: 'game.zer0', projectId: 'zer0-gaming' };
    }
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = firebaseConfig;
}
