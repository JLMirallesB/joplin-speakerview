/*
 * Puente inyectado en la presentación exportada.
 *
 * Para MANDAR sobre reveal usamos su API por postMessage, que el bundle del
 * plugin deja activada (postMessage:true) aunque no exponga window.Reveal.
 * Reveal exige que el mensaje sea una cadena JSON que empiece por { y acabe
 * en }, y ejecuta {method, args} contra su propia API.
 *
 * Para LEER el estado escuchamos sus eventos sobre el elemento .reveal. Ojo:
 * reveal 5 los construye con el initEvent legacy y cuelga los datos como
 * propiedades del evento (event.indexh), no en event.detail.
 */
(function () {
	'use strict';

	// Recogida de errores para las pruebas: sin esto no hay forma de saber si
	// el puente ha reventado dentro de un iframe.
	window.__svErrors = [];
	window.addEventListener('error', function (e) { window.__svErrors.push(String(e.message).slice(0, 200)); });
	window.addEventListener('unhandledrejection', function (e) { window.__svErrors.push('rej: ' + String(e.reason).slice(0, 200)); });

	var CFG = window.__SV__ || {};
	var ROLE = CFG.role || 'deck';
	var DECK = CFG.deckId;
	var isMirror = ROLE === 'mirror';

	// Los reproductores que pone inject.js. Un <video> que la nota traiga escrito
	// en HTML no lleva la marca, y se queda como está.
	var CLIP = 'audio[data-sv-ini],video[data-sv-ini]';

	function call(method, args) {
		window.postMessage(JSON.stringify({ method: method, args: args || [] }), '*');
	}

	/* ---------------------------------------------------------------- lectura */

	function currentSlide(wrapper) {
		var all = wrapper.querySelectorAll('.slides section.present');
		for (var i = 0; i < all.length; i++) {
			if (!all[i].classList.contains('stack')) return all[i];
		}
		return all[0] || null;
	}

	function indexOf(wrapper, slide) {
		if (!slide) return { h: 0, v: 0 };
		var tops = [].slice.call(wrapper.querySelectorAll('.slides > section'));
		var parent = slide.parentNode;
		if (parent && parent.tagName === 'SECTION') {
			var siblings = [].slice.call(parent.children).filter(function (n) { return n.tagName === 'SECTION'; });
			return { h: tops.indexOf(parent), v: siblings.indexOf(slide) };
		}
		return { h: tops.indexOf(slide), v: 0 };
	}

	function fragmentInfo(slide) {
		if (!slide) return { f: -1, fragCount: 0 };
		var frags = [].slice.call(slide.querySelectorAll('.fragment'));
		var count = 0;
		frags.forEach(function (el) {
			var i = parseInt(el.getAttribute('data-fragment-index') || '0', 10);
			if (!isNaN(i) && i + 1 > count) count = i + 1;
		});
		// reveal deja el índice actual en data-fragment del propio <section>.
		var attr = slide.getAttribute('data-fragment');
		var f = attr === null || attr === '' ? -1 : parseInt(attr, 10);
		if (isNaN(f)) f = -1;
		return { f: f, fragCount: count };
	}

	function readState(wrapper) {
		var slide = currentSlide(wrapper);
		var idx = indexOf(wrapper, slide);
		var fi = fragmentInfo(slide);
		return {
			h: idx.h < 0 ? 0 : idx.h,
			v: idx.v < 0 ? 0 : idx.v,
			f: fi.f,
			fragCount: fi.fragCount,
			paused: wrapper.classList.contains('paused'),
			overview: wrapper.classList.contains('overview'),
		};
	}

	function titleOf(slide) {
		var head = slide.querySelector('h1,h2,h3,h4,h5,h6');
		var text = head ? head.textContent : '';
		if (!text.trim()) {
			var body = slide.querySelector('code,p,li,figcaption');
			text = body ? body.textContent : '';
		}
		text = (text || '').replace(/\s+/g, ' ').trim();
		return text.length > 90 ? text.slice(0, 89) + '…' : text;
	}

	function notesOf(el) {
		var out = '';
		for (var i = 0; i < el.children.length; i++) {
			var n = el.children[i];
			if (n.tagName === 'ASIDE' && n.classList.contains('notes')) out += n.innerHTML;
		}
		return out;
	}

	function clipsOf(el) {
		var all = [].slice.call(allClips());
		return [].map.call(el.querySelectorAll(CLIP), function (a) {
			var lab = a.previousElementSibling;
			var text = lab && lab.classList.contains('sv-clip-label') ? lab.textContent : '';
			var i = all.indexOf(a);
			return {
				i: i,
				label: (text || '').replace(/\s+/g, ' ').trim() || (a.tagName === 'VIDEO' ? 'Vídeo ' : 'Audio ') + (i + 1),
				ini: parseFloat(a.getAttribute('data-sv-ini')) || 0,
				fin: parseFloat(a.getAttribute('data-sv-fin')) || 0,
			};
		});
	}

	function buildOutline(wrapper) {
		var out = [];
		var tops = [].slice.call(wrapper.querySelectorAll('.slides > section'));
		tops.forEach(function (top, h) {
			var inner = [].slice.call(top.children).filter(function (n) { return n.tagName === 'SECTION'; });
			var list = inner.length ? inner : [top];
			// Cuando el markdown trae un <section> explícito con la nota al lado,
			// reveal monta una pila y la nota queda colgando de ella, no de la
			// hoja. El propio reveal la perdería; aquí la hereda la hoja.
			var stackNotes = inner.length ? notesOf(top) : '';
			list.forEach(function (slide, v) {
				var fi = fragmentInfo(slide);
				out.push({
					h: h,
					v: inner.length ? v : 0,
					title: titleOf(slide),
					notes: notesOf(slide) || stackNotes,
					fragCount: fi.fragCount,
					clips: clipsOf(slide),
				});
			});
		});
		return out;
	}

	/* --------------------------------------------------------------- conexión */

	var ws = null;
	var queue = [];
	var lastSent = '';

	function send(msg) {
		msg.deckId = DECK;
		if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
		else queue.push(msg);
	}

	function connect() {
		var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
		var q = CFG.token ? '?t=' + encodeURIComponent(CFG.token) : '';
		ws = new WebSocket(proto + '//' + location.host + '/ws' + q);
		ws.onopen = function () {
			send({ t: 'hello', role: ROLE });
			var q = queue; queue = [];
			q.forEach(send);
			if (outlineSent) send({ t: 'outline', outline: outlineSent });
			if (!isMirror) report(true);
		};
		ws.onmessage = function (ev) {
			var msg;
			try { msg = JSON.parse(ev.data); } catch (e) { return; }
			// Las miniaturas las gobierna la speaker view por postMessage directo,
			// y la ventana de presentación ignora "state" a propósito: sólo así no
			// se realimenta su propio movimiento.
			if (msg.t === 'exec' && !isMirror) call(msg.method, msg.args);
			else if (msg.t === 'clip' && !isMirror) clipCommand(msg);
			else if (msg.t === 'reload') location.reload();
			else if (msg.t === 'restore' && !isMirror) {
				pendingRestore = msg;
				applyRestore();
			}
		};
		ws.onclose = function () { ws = null; setTimeout(connect, 1000); };
		ws.onerror = function () { try { ws.close(); } catch (e) {} };
	}

	var outlineSent = null;
	var pendingRestore = null;
	var restoreTimer = null;

	/*
	 * Volver a la diapositiva de antes de la recarga.
	 *
	 * No vale un retardo fijo: reveal registra su escucha de postMessage
	 * durante el arranque, y hasta entonces las órdenes se pierden sin avisar.
	 * Se insiste hasta que la posición coincide, o se abandona a los 3 s.
	 */
	function applyRestore() {
		if (!pendingRestore || restoreTimer) return;
		var r = pendingRestore, esperas = 0, intentos = 0;

		function parar() {
			clearInterval(restoreTimer);
			restoreTimer = null;
			pendingRestore = null;
		}

		restoreTimer = setInterval(function () {
			var wrapper = document.querySelector('.reveal');
			var listo = wrapper && wrapper.querySelector('.slides section.present');

			// Montar la presentación lleva varios segundos, y esa espera no
			// puede gastar intentos: era lo que hacía fracasar la restauración.
			if (!listo) {
				if (++esperas > 80) parar();
				return;
			}

			if (readState(wrapper).h === r.h && readState(wrapper).v === r.v) return parar();

			call('slide', [r.h, r.v, r.f]);
			if (++intentos > 12) parar();
		}, 150);
	}

	function report(force) {
		var wrapper = document.querySelector('.reveal');
		if (!wrapper) return;
		var st = readState(wrapper);
		var key = st.h + ':' + st.v + ':' + st.f + ':' + st.paused + ':' + st.overview;
		if (!force && key === lastSent) return;
		lastSent = key;
		st.t = 'report';
		send(st);
	}

	/* ------------------------------------------------------------ encaje de texto */

	/*
	 * Encoge un elemento SÓLO si alguna de sus palabras, entera, no cabe a lo
	 * ancho. Ése es el caso en el que reveal aplica su word-wrap:break-word y
	 * parte la palabra por la mitad, dejando letras sueltas en la línea
	 * siguiente.
	 *
	 * Deliberadamente no fuerza el texto a una sola línea: un título largo
	 * repartido en dos líneas se lee bien y encogerlo lo empeoraría. Si todas
	 * las palabras caben, esto no toca nada.
	 *
	 * Reveal no trae nada parecido: fitty sólo actúa sobre .r-fit-text y lo que
	 * hace es AGRANDAR hasta llenar, que es el problema contrario.
	 */
	var FIT_SELECTOR = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,code,figcaption';
	var MIN_FIT = 0.5;
	var measureCtx = null;

	function wordWidth(text, font) {
		if (!measureCtx) {
			var c = document.createElement('canvas');
			measureCtx = c.getContext('2d');
		}
		measureCtx.font = font;
		var words = text.split(/\s+/);
		var max = 0;
		for (var i = 0; i < words.length; i++) {
			var w = measureCtx.measureText(words[i]).width;
			if (w > max) max = w;
		}
		return max;
	}

	function fitElements(slide) {
		if (!slide || CFG.fit === false) return;
		var all = slide.querySelectorAll(FIT_SELECTOR);
		for (var i = 0; i < all.length; i++) {
			var el = all[i];
			// Sólo hojas: si contiene otro candidato, ya le tocará a ése, y así
			// no se encogen padre e hijo componiendo el factor.
			if (el.querySelector(FIT_SELECTOR)) continue;

			// innerText y no textContent: textContent pega las palabras que
			// separa un <br>, y "Rendimiento<br>académico" pasaría por una
			// palabra de 20 letras que no cabe en su tarjeta.
			var text = (el.innerText || el.textContent || '').trim();
			if (!text) continue;

			var base = el.getAttribute('data-sv-size');
			if (base === null) {
				base = parseFloat(getComputedStyle(el).fontSize);
				if (!(base > 0)) continue;
				el.setAttribute('data-sv-size', String(base));
			} else {
				base = parseFloat(base);
			}
			el.style.fontSize = base + 'px';

			var avail = el.clientWidth;
			if (!avail) continue;

			var cs = getComputedStyle(el);
			var longest = wordWidth(text, cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily);
			// Margen de un píxel: en una caja que se ajusta a su contenido, el
			// ancho disponible y el de la palabra coinciden por definición.
			if (longest > avail + 1) {
				var factor = Math.max(MIN_FIT, (avail / longest) * 0.97);
				el.style.fontSize = (base * factor).toFixed(2) + 'px';
			}
		}
	}

	function fitCurrent(wrapper) {
		var all = wrapper.querySelectorAll('.slides section.present');
		for (var i = 0; i < all.length; i++) fitElements(all[i]);
	}

	/* ----------------------------------------------------------------- espejo */

	function setupMirror() {
		var css = document.createElement('style');
		css.textContent =
			'.reveal .controls,.reveal .progress,.reveal .slide-number,.reveal .speaker-notes{display:none!important}' +
			'html,body{cursor:none!important;overflow:hidden!important}';
		document.head.appendChild(css);

		// Sin esto el .mp4 de la presentación sonaría tres veces a la vez.
		function mute() {
			var media = document.querySelectorAll('video,audio');
			for (var i = 0; i < media.length; i++) { media[i].muted = true; media[i].volume = 0; }
		}
		mute();
		setInterval(mute, 400);

		// La miniatura nunca debe robar la navegación si recibe el foco.
		window.addEventListener('keydown', function (e) { e.stopPropagation(); }, true);
		window.addEventListener('keypress', function (e) { e.stopPropagation(); }, true);

		// Avisar al padre en cuanto reveal esté montado: si la speaker view le
		// manda la posición antes de eso, el mensaje se pierde sin más. De paso
		// va el tamaño de diapositiva, para que el marco use su proporción y no
		// quede la miniatura con franjas negras arriba y abajo.
		// El tamaño hay que leerlo del estilo en línea que reveal escribe al
		// maquetar: es el tamaño CONFIGURADO de la diapositiva. offsetWidth, en
		// cambio, antes del layout devuelve el del propio iframe, y como el
		// padre dimensiona el marco con lo que le digamos, se realimenta.
		function slideSize() {
			var slides = document.querySelector('.reveal .slides');
			if (!slides) return null;
			var w = parseFloat(slides.style.width), h = parseFloat(slides.style.height);
			return w > 0 && h > 0 ? { w: w, h: h } : null;
		}

		function announce() {
			var size = slideSize();
			try { parent.postMessage({ sv: 'mirror-ready', w: size ? size.w : 0, h: size ? size.h : 0 }, '*'); } catch (e) {}
			return !!size;
		}

		whenReveal(function () {
			if (announce()) return;
			var tries = 0;
			var t = setInterval(function () {
				if (announce() || ++tries > 40) clearInterval(t);
			}, 150);
		});
	}

	/* ---------------------------------------------------------- audios y vídeos */

	/*
	 * Los <audio> y <video> que inject.js pone en lugar de los enlaces de Joplin. Cada
	 * play arranca en data-sv-ini si está fuera del tramo, y se para al llegar
	 * a data-sv-fin; sólo suena uno a la vez, y al cambiar de diapositiva se
	 * callan todos.
	 */
	function allClips() { return document.querySelectorAll('.reveal :is(' + CLIP + ')'); }
	function isClip(el) { return !!(el && el.matches && el.matches(CLIP)); }

	/*
	 * El plugin monta las diapositivas con una copia de la nota y deja el
	 * original escondido en la página: sin esto, cada audio y cada vídeo se
	 * cargaría dos veces por ventana.
	 */
	function unloadHiddenClips() {
		[].forEach.call(document.querySelectorAll(CLIP), function (a) {
			if (a.closest('.reveal')) return;
			a.removeAttribute('src');
			a.load();
		});
	}

	function stopClips(except) {
		var all = allClips();
		for (var i = 0; i < all.length; i++) if (all[i] !== except && !all[i].paused) all[i].pause();
	}

	function clipReport(a, extra) {
		var i = [].indexOf.call(allClips(), a);
		if (i < 0) return;
		var msg = { t: 'clipstate', i: i, playing: !a.paused, time: a.currentTime, dur: a.duration || 0 };
		if (extra) for (var k in extra) msg[k] = extra[k];
		send(msg);
	}

	/* Órdenes de la vista del ponente y del móvil: el clip suena aquí, no allí. */
	function clipCommand(msg) {
		var a = allClips()[msg.i];
		if (!a) return;
		if (msg.action === 'stop') return a.pause();
		if (msg.action === 'seek') {
			a.currentTime = msg.value;
			return clipReport(a);
		}
		if (!a.paused) return a.pause();
		var p = a.play();
		// Sin un clic previo en esta ventana, el navegador no deja sonar
		// nada que no haya pedido el usuario aquí mismo.
		if (p && p.catch) p.catch(function () { clipReport(a, { blocked: true }); });
	}

	function setupClips() {
		['play', 'pause', 'timeupdate', 'seeked', 'loadedmetadata'].forEach(function (t) {
			document.addEventListener(t, function (e) {
				var a = e.target;
				if (isClip(a)) clipReport(a);
			}, true);
		});

		document.addEventListener('play', function (e) {
			var a = e.target;
			if (!isClip(a)) return;
			stopClips(a);
			var ini = parseFloat(a.getAttribute('data-sv-ini')) || 0;
			var fin = parseFloat(a.getAttribute('data-sv-fin'));
			if (a.currentTime < ini || (fin > 0 && a.currentTime >= fin - 0.05)) a.currentTime = ini;
		}, true);

		document.addEventListener('timeupdate', function (e) {
			var a = e.target;
			if (!isClip(a)) return;
			var fin = parseFloat(a.getAttribute('data-sv-fin'));
			if (fin > 0 && a.currentTime >= fin) a.pause();
		}, true);
	}

	/* ------------------------------------------------------------------ arranque */

	function whenReveal(cb) {
		var el = document.querySelector('.reveal .slides section');
		if (el) return cb(document.querySelector('.reveal'));
		var mo = new MutationObserver(function () {
			if (document.querySelector('.reveal .slides section')) {
				mo.disconnect();
				cb(document.querySelector('.reveal'));
			}
		});
		mo.observe(document.documentElement, { childList: true, subtree: true });
	}

	var EVENTS = ['ready', 'slidechanged', 'fragmentshown', 'fragmenthidden',
		'paused', 'resumed', 'overviewshown', 'overviewhidden', 'slidetransitionend'];

	connect();
	if (isMirror) setupMirror();
	else setupClips();

	/*
	 * El plugin añade al final una diapositiva suelta que dice «End of deck». Se
	 * quita en cuanto aparece, antes de que reveal arranque, y en todas las
	 * ventanas, para que numeren igual. Se reconoce por ser la última y llevar
	 * sólo texto: el plugin traduce el rótulo. Al imprimir no la pone.
	 */
	function removeEndSlide(wrapper) {
		if (/\?print$/.test(location.href)) return;
		var tops = wrapper.querySelectorAll('.slides > section');
		var last = tops[tops.length - 1];
		if (tops.length > 1 && !last.children.length && last.textContent.trim()) last.remove();
	}

	whenReveal(function (wrapper) {
		removeEndSlide(wrapper);
		unloadHiddenClips();
		if (!isMirror) wrapper.addEventListener('slidechanged', function () { stopClips(null); }, false);

		EVENTS.forEach(function (t) {
			wrapper.addEventListener(t, function () {
				fitCurrent(wrapper);
				if (!isMirror) report(false);
			}, false);
		});

		fitCurrent(wrapper);
		setTimeout(function () { fitCurrent(wrapper); }, 600);
		// Reveal recalcula su escala al redimensionar; el hueco disponible
		// cambia con ella.
		window.addEventListener('resize', function () { fitCurrent(wrapper); });

		// El outline lo publica cualquier rol: se lee del DOM que reveal ya ha
		// montado, así que las notas siguen ahí aunque sólo esté abierta la
		// speaker view con sus miniaturas.
		function publishOutline() {
			var outline = buildOutline(wrapper);
			if (outline.length) { outlineSent = outline; send({ t: 'outline', outline: outline }); }
		}
		setTimeout(publishOutline, 150);
		setTimeout(publishOutline, 1200);

		if (!isMirror) {
			applyRestore();          // por si el "restore" llegó antes que reveal
			report(true);
			setTimeout(function () { report(true); }, 400);
			// Red de seguridad para transiciones que no emiten evento.
			setInterval(function () { report(false); }, 700);
		}
	});
})();
