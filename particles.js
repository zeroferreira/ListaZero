function initParticles() {
  console.log('✨ particles.js: Inicializando...');
  var canvas = document.getElementById('orb-background');
  if (!canvas) {
    console.warn('⚠️ particles.js: No se encontró el canvas #orb-background');
    return;
  }
  var ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return;

  var width = 0;
  var height = 0;
  var baseRadius = 180;
  var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  var particles = [];
  var particleCount = 600;
  var lastTime = 0;
  var rafId = null;
  var isPaused = false;
  var isMorphing = false;

  var rotationX = 0;
  var rotationY = 0;
  var velocityX = 0;
  var velocityY = 0;
  var targetVelocityX = 0.00012;
  var targetVelocityY = 0.0002;
  var MAX_VEL_Y = 0.0045;
  var MAX_VEL_X = 0.0025;

  var lastWindowScrollY = window.scrollY || window.pageYOffset || 0;
  var cachedListScroll = null;
  var lastListScrollTop = 0;
  var currentShape = localStorage.getItem('selectedShape') || 'orb';
  var lastThemeKey = '';
  var spritePalette = [];
  var accentSprite = null;

  var SPRITE_SIZE = 16;
  var SPRITE_HALF = SPRITE_SIZE / 2;
  var PALETTE_STEPS = 16;

  function hexToRgba(hex, alpha) {
    if (!hex) return hex;
    if (hex.startsWith('rgb')) {
      if (hex.startsWith('rgba')) {
        return hex.replace(/[\d.]+\)$/g, alpha + ')');
      }
      return hex.replace(')', ', ' + alpha + ')').replace('rgb', 'rgba');
    }
    if (hex[0] !== '#') return hex;
    if (hex.length === 4) {
      hex = '#' + hex[1] + hex[1] + hex[2] + hex[2] + hex[3] + hex[3];
    }
    var r = parseInt(hex.slice(1, 3), 16);
    var g = parseInt(hex.slice(3, 5), 16);
    var b = parseInt(hex.slice(5, 7), 16);
    return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
  }

  function makeCircleSprite(fillColor) {
    var off = document.createElement('canvas');
    off.width = SPRITE_SIZE;
    off.height = SPRITE_SIZE;
    var octx = off.getContext('2d');
    if (octx) {
      octx.fillStyle = fillColor;
      octx.beginPath();
      octx.arc(SPRITE_HALF, SPRITE_HALF, SPRITE_HALF - 1, 0, Math.PI * 2);
      octx.fill();
    }
    return off;
  }

  function getThemeInfo() {
    var style = getComputedStyle(document.body);
    var accentHex = style.getPropertyValue('--accent-color').trim();
    var isDark = document.body.classList.contains('dark-theme') ||
      document.documentElement.getAttribute('data-theme') === 'dark';
    if (!accentHex || accentHex === 'initial') {
      accentHex = '#007bff';
    }
    return {
      accentHex: accentHex,
      isDark: isDark,
      key: (isDark ? '1' : '0') + '|' + accentHex
    };
  }

  function rebuildSprites(themeInfo) {
    var accentRgba = hexToRgba(themeInfo.accentHex, 0.92);
    accentSprite = makeCircleSprite(accentRgba);
    spritePalette = new Array(PALETTE_STEPS);
    var lightness = themeInfo.isDark ? '85%' : '60%';
    var alpha = themeInfo.isDark ? 0.95 : 0.85;
    for (var s = 0; s < PALETTE_STEPS; s++) {
      var hue = 200 + (160 * s) / (PALETTE_STEPS - 1);
      spritePalette[s] = makeCircleSprite('hsla(' + hue.toFixed(1) + ', 90%, ' + lightness + ', ' + alpha + ')');
    }
    lastThemeKey = themeInfo.key;
  }

  function getSpherePoint(r) {
    var u = Math.random();
    var v = Math.random();
    var theta = 2 * Math.PI * u;
    var phi = Math.acos(2 * v - 1);
    var rr = r * 1.3 * (0.8 + 0.2 * Math.random());
    return {
      x: rr * Math.sin(phi) * Math.cos(theta),
      y: rr * Math.cos(phi),
      z: rr * Math.sin(phi) * Math.sin(theta)
    };
  }

  function getTrianglePoint(r) {
    var s = r * 0.9;
    var verts = [
      { x: s, y: s, z: s },
      { x: -s, y: -s, z: s },
      { x: -s, y: s, z: -s },
      { x: s, y: -s, z: -s }
    ];
    var f = Math.floor(Math.random() * 4);
    var p1 = verts[f];
    var p2 = verts[(f + 1) % 4];
    var p3 = verts[(f + 2) % 4];
    var a = Math.random();
    var b = Math.random();
    if (a + b > 1) { a = 1 - a; b = 1 - b; }
    var x = p1.x + a * (p2.x - p1.x) + b * (p3.x - p1.x);
    var y = p1.y + a * (p2.y - p1.y) + b * (p3.y - p1.y);
    var z = p1.z + a * (p2.z - p1.z) + b * (p3.z - p1.z);
    var noise = (Math.random() - 0.5) * r * 0.1;
    return { x: x + noise, y: y + noise, z: z + noise };
  }

  function getHexagonPoint(r) {
    var sizeOuter = r * 0.8;
    var sizeInner = r * 0.48;
    var useInner = Math.random() < 0.5;
    var s = useInner ? sizeInner : sizeOuter;
    var axis = Math.floor(Math.random() * 3);
    var sign1 = Math.random() < 0.5 ? -1 : 1;
    var sign2 = Math.random() < 0.5 ? -1 : 1;
    var t = Math.random() * 2 - 1;
    var x, y, z;
    if (axis === 0) {
      x = t * s;
      y = sign1 * s;
      z = sign2 * s;
    } else if (axis === 1) {
      y = t * s;
      x = sign1 * s;
      z = sign2 * s;
    } else {
      z = t * s;
      x = sign1 * s;
      y = sign2 * s;
    }
    var noise = (Math.random() - 0.5) * r * 0.1;
    return { x: x + noise, y: y + noise, z: z + noise };
  }

  function getTargetPoint(r) {
    if (currentShape === 'triangle') return getTrianglePoint(r);
    if (currentShape === 'hexagon') return getHexagonPoint(r);
    return getSpherePoint(r);
  }

  function createParticles(options) {
    var opts = options || {};
    var themeInfo = getThemeInfo();
    var themeChanged = themeInfo.key !== lastThemeKey || !accentSprite;
    if (themeChanged) {
      rebuildSprites(themeInfo);
    }

    var isMobile = window.innerWidth <= 600;
    var savedCount = localStorage.getItem('particleCount');
    var defaultCount = isMobile ? 250 : 600;
    var parsedSaved = savedCount ? parseInt(savedCount, 10) : defaultCount;
    var targetCount = (!isNaN(parsedSaved) && parsedSaved > 0) ? parsedSaved : defaultCount;

    var countChanged = particles.length !== targetCount;
    var shapeChanged = opts.retarget === true;

    // Si solo cambió el tema/color y no la cantidad ni la forma, actualizar sprites sin mover partículas
    if (!countChanged && !shapeChanged && particles.length > 0) {
      if (themeChanged) {
        for (var j = 0; j < particles.length; j++) {
          var pj = particles[j];
          pj.sprite = pj.useAccent ? accentSprite : spritePalette[pj.paletteIndex];
        }
      }
      return;
    }

    var exists = !countChanged && particles.length > 0;
    if (countChanged) {
      particles = [];
      particleCount = targetCount;
    }

    for (var i = 0; i < particleCount; i++) {
      var paletteIndex = Math.min(PALETTE_STEPS - 1, Math.floor((i / particleCount) * PALETTE_STEPS));
      var useAccent = exists ? particles[i].useAccent : (Math.random() < 0.6);
      var sprite = useAccent ? accentSprite : spritePalette[paletteIndex];
      var size = (isMobile ? 2.5 : 2) + Math.random();
      var target = getTargetPoint(baseRadius);

      if (!exists) {
        particles.push({
          x: target.x,
          y: target.y,
          z: target.z,
          tx: target.x,
          ty: target.y,
          tz: target.z,
          useAccent: useAccent,
          paletteIndex: paletteIndex,
          sprite: sprite,
          size: size
        });
      } else {
        particles[i].sprite = sprite;
        particles[i].tx = target.x;
        particles[i].ty = target.y;
        particles[i].tz = target.z;
        particles[i].size = size;
      }
    }

    isMorphing = exists && shapeChanged;
  }

  // Observar cambios de tema (solo regenerar sprites si realmente cambió tema o color de acento)
  var themeSyncTimer = null;
  function scheduleThemeRefresh() {
    if (themeSyncTimer) clearTimeout(themeSyncTimer);
    themeSyncTimer = setTimeout(function() {
      themeSyncTimer = null;
      createParticles({ retarget: false });
    }, 60);
  }

  var observer = new MutationObserver(function(mutations) {
    for (var m = 0; m < mutations.length; m++) {
      var attr = mutations[m].attributeName;
      if (attr === 'class' || attr === 'data-theme') {
        scheduleThemeRefresh();
        break;
      }
    }
  });
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  window.updateParticleSystem = function() {
    particles = [];
    createParticles({ retarget: true });
  };

  window.addEventListener('themeChanged', scheduleThemeRefresh);

  function applyCanvasSize(newWidth, newHeight, forceCreate) {
    var prevRadius = baseRadius;
    width = newWidth;
    height = newHeight;
    baseRadius = Math.min(width, height) * 0.35;
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (forceCreate || particles.length === 0) {
      createParticles({ retarget: false });
    } else if (prevRadius > 0 && Math.abs(baseRadius - prevRadius) > 1) {
      var ratio = baseRadius / prevRadius;
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        p.x *= ratio;
        p.y *= ratio;
        p.z *= ratio;
        p.tx *= ratio;
        p.ty *= ratio;
        p.tz *= ratio;
      }
    }
  }

  var resizeTimer = null;
  function handleResize() {
    var newW = window.innerWidth;
    var newH = window.innerHeight;
    // Ignorar cambios pequeños de altura por barra de direcciones móvil durante el scroll
    if (width > 0 && Math.abs(newW - width) < 2 && Math.abs(newH - height) < 140) {
      return;
    }
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function() {
      resizeTimer = null;
      applyCanvasSize(window.innerWidth, window.innerHeight, false);
    }, 150);
  }

  function renderFrame(time) {
    if (isPaused) {
      rafId = null;
      return;
    }

    if (!lastTime) lastTime = time;
    // Limitar delta para evitar saltos bruscos tras pausas de frame o cambio de pestaña
    var rawDelta = time - lastTime;
    lastTime = time;
    var delta = rawDelta > 34 ? 34 : (rawDelta < 0 ? 0 : rawDelta);
    var dtFactor = delta / 16.667;

    // Suavizado e inercia independiente de los Hz de pantalla (60Hz / 120Hz)
    var smooth = 1 - Math.pow(0.76, dtFactor);
    velocityX += (targetVelocityX - velocityX) * smooth;
    velocityY += (targetVelocityY - velocityY) * smooth;

    var decay = Math.pow(0.91, dtFactor);
    targetVelocityX *= decay;
    targetVelocityY *= decay;

    // Movimiento base continuo (idle) + velocidad dinámica de scroll
    rotationX += (velocityX + 0.00005) * delta;
    rotationY += (velocityY + 0.0001) * delta;

    ctx.clearRect(0, 0, width, height);

    var centerX = width * 0.5;
    var centerY = height * 0.5;
    var cosX = Math.cos(rotationX);
    var sinX = Math.sin(rotationX);
    var cosY = Math.cos(rotationY);
    var sinY = Math.sin(rotationY);
    var fov = baseRadius * 2;
    var invDepthRange = 1 / (baseRadius * 2);
    var morphLerp = isMorphing ? (1 - Math.pow(1 - 0.065, dtFactor)) : 0;
    var maxMorphDiff = 0;
    var prevAlpha = -1;

    for (var i = 0, len = particles.length; i < len; i++) {
      var p = particles[i];

      if (isMorphing) {
        var dx = p.tx - p.x;
        var dy = p.ty - p.y;
        var dz = p.tz - p.z;
        p.x += dx * morphLerp;
        p.y += dy * morphLerp;
        p.z += dz * morphLerp;
        var absSum = (dx < 0 ? -dx : dx) + (dy < 0 ? -dy : dy) + (dz < 0 ? -dz : dz);
        if (absSum > maxMorphDiff) maxMorphDiff = absSum;
      }

      var x = p.x;
      var y = p.y;
      var z = p.z;
      var x1 = x * cosY + z * sinY;
      var z1 = -x * sinY + z * cosY;
      var y1 = y * cosX - z1 * sinX;
      var z2 = y * sinX + z1 * cosX;
      var denom = fov + z2 + baseRadius;
      if (denom <= 1) continue;

      var scale = fov / denom;
      var px = centerX + x1 * scale;
      var py = centerY + y1 * scale;
      var sz = p.size * scale;

      if (px < -sz || px > width + sz || py < -sz || py > height + sz) continue;

      var rawAlpha = (z2 + baseRadius) * invDepthRange;
      var clampedAlpha = rawAlpha > 1 ? 1 : (rawAlpha < 0.15 ? 0.15 : rawAlpha);
      // Cuantizar ligeramente alpha para reducir cambios de estado en Canvas2D
      var qAlpha = ((clampedAlpha * 16 + 0.5) | 0) * 0.0625;
      if (qAlpha !== prevAlpha) {
        ctx.globalAlpha = qAlpha;
        prevAlpha = qAlpha;
      }

      var d = sz * 2;
      ctx.drawImage(p.sprite, px - sz, py - sz, d, d);
    }

    if (isMorphing && maxMorphDiff < 0.35) {
      for (var k = 0; k < particles.length; k++) {
        particles[k].x = particles[k].tx;
        particles[k].y = particles[k].ty;
        particles[k].z = particles[k].tz;
      }
      isMorphing = false;
    }

    if (prevAlpha !== 1) ctx.globalAlpha = 1;
    rafId = window.requestAnimationFrame(renderFrame);
  }

  function applyScrollImpulse(deltaY) {
    if (!deltaY) return;
    // Limitar saltos extremos de delta y respetar dirección (scroll up vs scroll down)
    var clamped = deltaY > 80 ? 80 : (deltaY < -80 ? -80 : deltaY);
    targetVelocityY += clamped * 0.000055;
    targetVelocityX += clamped * 0.000028;
    if (targetVelocityY > MAX_VEL_Y) targetVelocityY = MAX_VEL_Y;
    else if (targetVelocityY < -MAX_VEL_Y) targetVelocityY = -MAX_VEL_Y;
    if (targetVelocityX > MAX_VEL_X) targetVelocityX = MAX_VEL_X;
    else if (targetVelocityX < -MAX_VEL_X) targetVelocityX = -MAX_VEL_X;
  }

  function handleWindowScroll() {
    var currentY = window.scrollY || window.pageYOffset || 0;
    var dy = currentY - lastWindowScrollY;
    lastWindowScrollY = currentY;
    applyScrollImpulse(dy);
  }

  function handleListScroll() {
    if (!cachedListScroll) return;
    var currentTop = cachedListScroll.scrollTop || 0;
    var dy = currentTop - lastListScrollTop;
    lastListScrollTop = currentTop;
    applyScrollImpulse(dy);
  }

  // Impulso suave solo en taps/clics cortos (nunca al arrastrar para hacer scroll)
  var tapStartX = 0;
  var tapStartY = 0;
  var tapStartTime = 0;
  window.addEventListener('pointerdown', function(e) {
    tapStartX = e.clientX;
    tapStartY = e.clientY;
    tapStartTime = Date.now();
  }, { passive: true });

  window.addEventListener('pointerup', function(e) {
    var dt = Date.now() - tapStartTime;
    var dist = Math.abs(e.clientX - tapStartX) + Math.abs(e.clientY - tapStartY);
    if (dt < 260 && dist < 8) {
      targetVelocityY += (Math.random() > 0.5 ? 1 : -1) * 0.0012;
      targetVelocityX += (Math.random() > 0.5 ? 1 : -1) * 0.0008;
    }
  }, { passive: true });

  // Escuchar cambios de forma desde el modal de temas
  window.addEventListener('shapeChanged', function(e) {
    if (e.detail && e.detail.shape) {
      currentShape = e.detail.shape;
      createParticles({ retarget: true });
    }
  });

  // Pausar animación cuando la pestaña no está visible para evitar saltos al volver
  document.addEventListener('visibilitychange', function() {
    if (document.hidden) {
      isPaused = true;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    } else {
      isPaused = false;
      lastTime = 0;
      if (!rafId) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    }
  });

  applyCanvasSize(window.innerWidth, window.innerHeight, true);
  window.addEventListener('resize', handleResize, { passive: true });
  window.addEventListener('orientationchange', function() {
    setTimeout(function() {
      applyCanvasSize(window.innerWidth, window.innerHeight, false);
    }, 180);
  }, { passive: true });

  window.addEventListener('scroll', handleWindowScroll, { passive: true });
  cachedListScroll = document.querySelector('.list-scroll-container');
  if (cachedListScroll) {
    lastListScrollTop = cachedListScroll.scrollTop || 0;
    cachedListScroll.addEventListener('scroll', handleListScroll, { passive: true });
  }
  rafId = window.requestAnimationFrame(renderFrame);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initParticles);
} else {
  initParticles();
}
