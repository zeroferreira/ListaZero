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
var __requestedFbProject = '';
if (typeof window !== 'undefined' && window.location && window.location.search) {
    try {
        var __sp = new URLSearchParams(window.location.search);
        __requestedProfile = String(__sp.get('profile') || '').trim().toLowerCase();
        __requestedFbProject = String(__sp.get('fb') || __sp.get('project') || '').trim().toLowerCase();
    } catch (_) {}
}
var __isGamezProfile = (
    __requestedFbProject !== 'zero-strom-web' && (
        __requestedFbProject === 'zer0-gaming' ||
        __requestedProfile === 'gamez' ||
        __requestedProfile === 'juegos' ||
        __requestedProfile === 'games' ||
        __requestedProfile === 'videojuegos' ||
        __requestedProfile === 'gaming' ||
        __requestedProfile === 'game.zer0' ||
        __requestedProfile === 'zer0-gaming' ||
        /(?:game|jueg|gaming)/i.test(__requestedProfile)
    )
);
var __selectedProfileConfig = __isGamezProfile
    ? __ZERO_FM_PROFILES.gamez
    : __ZERO_FM_PROFILES.music;

var firebaseConfig = (typeof window !== 'undefined' && (window.ZERO_FM_FIREBASE || window.firebaseConfig)) || __selectedProfileConfig;

if (typeof window !== 'undefined') {
    window.ZERO_FM_FIREBASE = firebaseConfig;
    window.firebaseConfig = firebaseConfig;
    window.ZERO_FM_IS_GAMING = Boolean(__isGamezProfile || (firebaseConfig && firebaseConfig.projectId === 'zer0-gaming'));
    window.ZERO_FM_STORAGE_PREFIX = window.ZERO_FM_IS_GAMING ? 'gamez_' : '';
    if (!window.ZERO_FM_PROFILE && window.ZERO_FM_IS_GAMING) {
        window.ZERO_FM_PROFILE = { name: 'gamez', tiktokUsername: 'game.zer0', projectId: 'zer0-gaming' };
    }
    // Conservar ?profile=gamez al navegar entre Lista, Pedir Canción, Tops, Comandos y Regalos
    if (window.ZERO_FM_IS_GAMING && typeof document !== 'undefined') {
        var __preserveGamezLinks = function () {
            try {
                var pages = /^(?:\.\/|\/)?(?:lista|index|pedir|tops|comandos|regalos)\.html(?:[?#]|$)/i;
                document.querySelectorAll('a[href]').forEach(function (a) {
                    var href = a.getAttribute('href') || '';
                    if (!pages.test(href) || /(?:\?|&)profile=/i.test(href)) return;
                    var hashIdx = href.indexOf('#');
                    var base = hashIdx >= 0 ? href.slice(0, hashIdx) : href;
                    var hash = hashIdx >= 0 ? href.slice(hashIdx) : '';
                    var sep = base.indexOf('?') >= 0 ? '&' : '?';
                    a.setAttribute('href', base + sep + 'profile=gamez' + hash);
                });
            } catch (_) {}
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', __preserveGamezLinks);
        } else {
            __preserveGamezLinks();
        }
    }
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = firebaseConfig;
}
