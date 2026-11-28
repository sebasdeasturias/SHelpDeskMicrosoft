// Sonidos de pulsación para los botones (Web Audio nativo, sin dependencias).
// Cada MP3 es un "sprite" del paquete button-sounds (MIT): contiene varios pares
// pulsar/soltar en posiciones fijas. Formato: 1000 ms de silencio inicial, el
// sonido de pulsar empieza en 1000/2000/3000... (190 ms) y el de soltar en
// 1200/2200/3200... (790 ms). Procedencia y licencia: assets/audio/LICENCIAS.md.
(function () {
    'use strict';

    // Carpeta de audio deducida del propio <script>, para que funcione igual en
    // la raíz del sitio que servido bajo un subdirectorio.
    var RUTA = (function () {
        var sc = document.currentScript || document.querySelector('script[src$="sonidos.js"]');
        var src = (sc && sc.src) ? sc.src : '';
        return src.replace(/js\/sonidos\.js(?:[?#].*)?$/, '') + 'assets/audio/';
    })();

    var SPRITE = {
        'asus-kbd-hard': { archivo: 'asus-kbd-hard.mp3', pares: 5 },
        'guitar-toggle-on': { archivo: 'guitar-toggle-on.mp3', pares: 6 },
        'hi75-knob': { archivo: 'hi75-knob.mp3', pares: 8 }
    };
    var POR_DEFECTO = 'asus-kbd-hard';
    var VOLUMEN = 0.35;
    var CLAVE_SILENCIO = 'sonidos-silenciado';
    var SELECTOR = 'button, [role="button"], input[type="button"], input[type="submit"], ' +
        'input[type="checkbox"], input[type="radio"], [data-sonido], ' +
        '.theme-switch-wrapper label, .theme-switch label';

    var ctx = null;
    var buffers = {};    // nombre -> AudioBuffer ya decodificado
    var cargando = {};   // nombre -> Promise en curso
    var calentado = false;

    function silenciado() {
        try { return localStorage.getItem(CLAVE_SILENCIO) === '1'; } catch (e) { return false; }
    }

    function contexto() {
        if (ctx) return ctx;
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        try { ctx = new AC(); } catch (e) { ctx = null; }
        return ctx;
    }

    // El navegador exige un gesto del usuario para arrancar el audio.
    function desbloquear() {
        var c = contexto();
        if (c && c.state === 'suspended' && c.resume) {
            c.resume().catch(function () {});
        }
    }

    function cargar(nombre) {
        var def = SPRITE[nombre];
        if (!def) return Promise.reject(new Error('sonido desconocido: ' + nombre));
        if (buffers[nombre]) return Promise.resolve(buffers[nombre]);
        if (cargando[nombre]) return cargando[nombre];
        var c = contexto();
        if (!c) return Promise.reject(new Error('sin AudioContext'));
        cargando[nombre] = fetch(RUTA + def.archivo)
            .then(function (r) {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return r.arrayBuffer();
            })
            .then(function (datos) { return c.decodeAudioData(datos); })
            .then(function (buf) {
                buffers[nombre] = buf;
                return buf;
            })
            .catch(function (e) {
                delete cargando[nombre];
                throw e;
            });
        return cargando[nombre];
    }

    function calentar() {
        if (calentado) return;
        calentado = true;
        Object.keys(SPRITE).forEach(function (n) {
            cargar(n).catch(function () {});
        });
    }

    function trozo(buf, inicioMs, duracionMs) {
        var c = contexto();
        if (!c || !buf) return;
        var src = c.createBufferSource();
        var g = c.createGain();
        src.buffer = buf;
        // Variación mínima de tono para que no suene idéntico cada vez.
        src.playbackRate.value = 1 + (Math.random() - 0.5) * 0.08;
        g.gain.value = VOLUMEN;
        src.connect(g);
        g.connect(c.destination);
        try {
            src.start(0, inicioMs / 1000, duracionMs / 1000);
        } catch (e) { /* nada: nunca romper la UI por un sonido */ }
    }

    function posicion(nombre, tipo) {
        var def = SPRITE[nombre];
        var i = 1 + Math.floor(Math.random() * def.pares);
        return (tipo === 'up')
            ? { inicio: 1200 + (i - 1) * 1000, dur: 790 }
            : { inicio: 1000 + (i - 1) * 1000, dur: 190 };
    }

    function sonar(nombre, tipo) {
        if (silenciado()) return;
        if (!SPRITE[nombre]) nombre = POR_DEFECTO;
        if (!contexto()) return;
        desbloquear();
        var m = posicion(nombre, tipo);
        if (buffers[nombre]) {
            trozo(buffers[nombre], m.inicio, m.dur);
            return;
        }
        // En el primer gesto aún se está descargando: suena al terminar.
        cargar(nombre).then(function (buf) {
            if (silenciado()) return;
            trozo(buf, m.inicio, m.dur);
        }).catch(function () {});
    }

    function nombreDe(el) {
        var attr = el.getAttribute ? el.getAttribute('data-sonido') : null;
        if (attr && SPRITE[attr]) return attr;
        if (attr !== null) return POR_DEFECTO;
        if (el.matches && el.matches('input[type="checkbox"], input[type="radio"], [role="switch"],' +
                ' .theme-switch-wrapper label, .theme-switch label')) {
            return 'guitar-toggle-on';
        }
        return POR_DEFECTO;
    }

    function objetivo(ev) {
        var el = ev.target;
        if (!el || !el.closest) return null;
        var hit = el.closest(SELECTOR);
        if (!hit) return null;
        if (hit.disabled || hit.getAttribute('aria-disabled') === 'true') return null;
        return hit;
    }

    document.addEventListener('pointerdown', function (ev) {
        if (typeof ev.button === 'number' && ev.button !== 0) return;
        calentar();
        var el = objetivo(ev);
        if (!el) return;
        var nombre = nombreDe(el);
        sonar(nombre, 'down');

        var soltado = false;
        function soltar() {
            if (soltado) return;
            soltado = true;
            sonar(nombre, 'up');
        }
        document.addEventListener('pointerup', soltar, { once: true, passive: true });
        document.addEventListener('pointercancel', soltar, { once: true, passive: true });
    }, { capture: true, passive: true });

    // Enter/Espacio no generan pointerdown: un click con detail 0 es teclado.
    document.addEventListener('click', function (ev) {
        if (ev.detail !== 0) return;
        calentar();
        var el = objetivo(ev);
        if (!el) return;
        sonar(nombreDe(el), 'down');
    }, true);

    window.Sonidos = {
        reproducir: function (nombre) { sonar(nombre, 'down'); },
        estaSilenciado: silenciado,
        silenciar: function (valor) {
            try {
                localStorage.setItem(CLAVE_SILENCIO, valor ? '1' : '0');
            } catch (e) { /* modo privado: solo dura la sesión */ }
        },
        alternar: function () {
            var nuevo = !silenciado();
            window.Sonidos.silenciar(nuevo);
            return nuevo;
        }
    };
})();
