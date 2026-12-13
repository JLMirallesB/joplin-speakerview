/*
 * Audios y vídeos: los reproductores que sustituyen a los enlaces de Joplin, y
 * su mando desde la vista del ponente y desde el móvil. Y lo que el plugin añade
 * y el público no debe ver: las notas y la diapositiva «End of deck».
 *
 * Monta su propia presentación en una carpeta temporal, con los medios de
 * test/medios, y levanta su propio servidor. De SV_FIXTURE sólo toma el motor
 * del plugin (pluginAssets), que este repositorio no incluye.
 *
 *   SV_FIXTURE=/ruta/a/una/exportación node test/media.js
 */
import { spawn, execFileSync } from 'node:child_process';
import { WebSocket } from 'ws';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mediaPlayers, hideSpeakerNotes } from '../src/inject.js';
import { openLibrary } from '../src/library.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9347;
const SRV = 7791;
const BASE = `http://localhost:${SRV}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name, ok, detail) {
	console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? `  ${detail}` : ''}`);
	if (!ok) failures++;
}

/* ------------------------------------------------------- el HTML, sin navegador */

const link = (href, label = 'Rótulo') => `<a data-from-md title='${href.split('#')[0]}' href='${href}'>${label}</a>`;

check('el audio sale exactamente como antes',
	mediaPlayers(link('../_resources/a.mp3#t=33,40')) ===
	'<span class="sv-clip"><span class="sv-clip-label">Rótulo</span>' +
	'<audio controls preload="metadata" src="../_resources/a.mp3" data-sv-ini="33" data-sv-fin="40"></audio></span>');
for (const ext of ['mp4', 'webm', 'mov', 'm4v', 'ogv', 'MP4']) {
	check(`.${ext} se convierte en <video>`, /<video controls preload="metadata" src="r\/v\.\w+" data-sv-ini="" data-sv-fin=""><\/video>/
		.test(mediaPlayers(link(`r/v.${ext}`))));
}
check('el vídeo con tramo lo lleva en los datos y arranca en su fotograma',
	mediaPlayers(link('v.mp4#t=3,5')).includes('src="v.mp4#t=3" data-sv-ini="3" data-sv-fin="5"'));
check('otros enlaces no se tocan', mediaPlayers(link('r/doc.pdf')) === link('r/doc.pdf'));

const ajustes = (v) => `window.presentationSettings = {"scrollsOverflow":true,"showSpeakerNotes":${v},"theme":"dark"}`;
check('las notas se apagan aunque se exporten encendidas', hideSpeakerNotes(ajustes(true)) === ajustes(false));
check('también si las enciende la nota',
	hideSpeakerNotes('<rjs-show-notes class="x">true</rjs-show-notes>') === '<rjs-show-notes class="x">false</rjs-show-notes>');

/* ------------------------------------------------------------- la presentación */

async function buildDeck(dir) {
	const target = process.env.SV_FIXTURE || path.join(os.homedir(), 'Desktop', 'presentation');
	const { decks } = await openLibrary(target);
	const src = decks[0].absPath;
	await fs.mkdir(path.join(dir, 'nota'));
	await fs.cp(path.join(path.dirname(src), 'pluginAssets'), path.join(dir, 'nota', 'pluginAssets'), { recursive: true });
	await fs.cp(path.join(HERE, 'medios'), path.join(dir, '_resources'), { recursive: true });

	const R = '../_resources/';
	const body =
		`<style>.reveal .so a{display:none !important} .reveal section video.x{height:9px} .reveal section .alto video{height:120px}</style>` +
		`<h2>Portada</h2><hr>` +
		`<h2>Los dos</h2><p>${link(R + 'tono.mp3', 'Àudio')}</p><div class="so alto"><p>${link(R + 'tramo.mp4', 'Vídeo')}</p></div><hr>` +
		`<h2>Tramo</h2><p>${link(R + 'tramo.mp4#t=3,5', 'Tramo')}</p><hr>` +
		`<h2>Sin rótulo</h2><p>${link(R + 'clip.webm', '')}</p><hr>` +
		`<h2>A mano</h2><video id="mano" controls src="${R}tramo.mp4"></video>` +
		`<aside class="notes"><p>Sólo para el ponente</p></aside>`;

	// Como si se hubiera exportado con «Show speaker notes» marcado.
	const html = (await fs.readFile(src, 'utf8')).replace(/("showSpeakerNotes":)false/, '$1true');
	if (!html.includes('"showSpeakerNotes":true')) throw new Error('la exportación no trae la opción de las notas');
	const at = html.indexOf('<div id="rendered-md">') + '<div id="rendered-md">'.length;
	await fs.writeFile(path.join(dir, 'nota', 'Medios.presentation.html'),
		html.slice(0, at) + body + html.slice(html.lastIndexOf('</div></div>')));
}

async function attach(url) {
	const ws = new WebSocket(url, { maxPayload: 512 * 1024 * 1024 });
	await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
	let id = 0; const pend = new Map();
	ws.on('message', (m) => { const o = JSON.parse(m); const p = pend.get(o.id); if (p) { pend.delete(o.id); p(o); } });
	const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
	return { ws, send, eval: async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value };
}
const targets = async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json());
const openTab = async (u) => { await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(u)}`, { method: 'PUT' }); };
async function until(fn, ms = 15000) {
	for (const end = Date.now() + ms; Date.now() < end;) {
		const v = await Promise.resolve().then(fn).catch(() => null);
		if (v) return v;
		await sleep(150);
	}
	return null;
}
const tab = async (part) => {
	const t = await until(async () => (await targets()).find((x) => x.type === 'page' && x.url.includes(part)), 20000);
	if (!t) throw new Error(`Chrome no abrió ${part}`);
	const page = await attach(t.webSocketDebuggerUrl);
	// Las tres se dan por visibles: Chrome no carga medios en una pestaña de
	// fondo que nadie ha mirado todavía.
	await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
	return page;
};

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sv-media-'));
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'sv-media-chrome-'));
let server, chrome, deck, speaker, remote, spy;
try {
	await buildDeck(dir);
	server = spawn('node', [path.join(HERE, '..', 'bin', 'cli.js'), dir, '--no-open', '--no-watch', '--port', String(SRV)], { stdio: 'ignore' });
	if (!await until(() => fetch(`${BASE}/api/library`).then((r) => r.ok))) throw new Error('el servidor no arrancó');

	chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
		'--no-first-run', '--disable-gpu', '--mute-audio', '--window-size=1400,900',
		'--autoplay-policy=no-user-gesture-required', `${BASE}/present/d0`], { stdio: 'ignore' });
	deck = await tab('/present/');
	await openTab(`${BASE}/speaker/d0`); speaker = await tab('/speaker/');
	await openTab(`${BASE}/remote/d0`); remote = await tab('/remote/');

	spy = new WebSocket(`ws://localhost:${SRV}/ws`);
	await new Promise((r) => spy.once('open', r));
	spy.send(JSON.stringify({ t: 'hello', deckId: 'd0', role: 'remote' }));
	const goto = async (h) => {
		spy.send(JSON.stringify({ t: 'cmd', cmd: 'goto', deckId: 'd0', args: [h, 0] }));
		return until(() => deck.eval(`[].indexOf.call(document.querySelectorAll('.reveal .slides > section'),
			document.querySelector('.reveal .slides > section.present')) === ${h}`));
	};
	const clip = (i, expr) => deck.eval(`(function(m){ return ${expr}; })(document.querySelectorAll('.reveal .sv-clip audio,.reveal .sv-clip video')[${i}])`);
	const rows = (page) => page.eval(`[].map.call(document.querySelectorAll('#clips .clip-row'), function(r){
		return r.querySelector('.clip-label').textContent; }).join('|')`);
	const press = (page, n) => page.eval(`document.querySelectorAll('#clips .clip-row button')[${n}].click()`);

	/* --------------------------------------------------------- en la diapositiva */

	await until(() => deck.eval(`document.querySelectorAll('.reveal .sv-clip').length === 4`));
	const tags = await deck.eval(`[].map.call(document.querySelectorAll('.reveal .sv-clip audio,.reveal .sv-clip video'), function(m){ return m.tagName; }).join()`);
	check('un reproductor por enlace', tags === 'AUDIO,VIDEO,VIDEO,VIDEO', tags);
	check('todos cargan su duración', !!await until(() => deck.eval(
		`[].every.call(document.querySelectorAll('.reveal .sv-clip audio,.reveal .sv-clip video'), function(m){ return m.duration > 7; })`)));
	check('la copia oculta que deja el plugin no se carga', await deck.eval(
		`[].every.call(document.querySelectorAll('#rendered-md .sv-clip video,#rendered-md .sv-clip audio'), function(m){ return !m.hasAttribute('src'); })`));
	check('el CSS de la nota manda sobre el tamaño', await clip(1, `getComputedStyle(m).height`) === '120px');
	check('sin CSS de la nota, el vídeo cabe en la diapositiva', await clip(2, `getComputedStyle(m).maxHeight`) === '480px');

	/* --------------------------------------------- vista del ponente y el móvil */

	await goto(1);
	check('la vista del ponente lista el audio y el vídeo', !!await until(async () => await rows(speaker) === 'Àudio|Vídeo'), await rows(speaker));
	check('y el móvil también', !!await until(async () => await rows(remote) === 'Àudio|Vídeo'), await rows(remote));

	await press(speaker, 1);
	check('play del vídeo desde la vista del ponente', !!await until(() => clip(1, `!m.paused && m.currentTime > 0.3`)));
	check('el ponente ve que está en marcha', !!await until(() => speaker.eval(
		`document.querySelectorAll('#clips .clip-row')[1].classList.contains('playing')`)));
	const mirrors = JSON.parse(await speaker.eval(`JSON.stringify([].map.call(document.querySelectorAll('iframe'), function(f){
		return [].map.call(f.contentDocument.querySelectorAll('.reveal video,.reveal audio'), function(m){ return m.paused && m.muted; }); }))`));
	check('las miniaturas siguen paradas y mudas', mirrors.length === 2 && mirrors.every((m) => m.length === 5 && m.every(Boolean)));

	await press(remote, 0);
	check('al sonar el audio se calla el vídeo (desde el móvil)', !!await until(() => clip(0, `!m.paused`)) && await clip(1, `m.paused`));
	await press(remote, 1);
	check('y al revés', !!await until(() => clip(1, `!m.paused`)) && await clip(0, `m.paused`));
	await press(remote, 1);
	check('pausa del vídeo desde el móvil', !!await until(() => clip(1, `m.paused`)));

	await speaker.eval(`(function(){ var b = document.querySelectorAll('#clips .clip-bar')[1], r = b.getBoundingClientRect();
		b.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + 2 })); })()`);
	check('la barra salta a la mitad', !!await until(() => clip(1, `Math.abs(m.currentTime - 4) < 0.3`)), `${await clip(1, 'm.currentTime')}`);

	await press(speaker, 1);
	await until(() => clip(1, `!m.paused`));
	await goto(2);
	check('al cambiar de diapositiva se calla', !!await until(() => clip(1, `m.paused`), 2000));

	/* ------------------------------------------------------------------- tramos */

	check('antes del play se ve el inicio del tramo', Math.abs(await clip(2, `m.currentTime`) - 3) < 0.2, `${await clip(2, 'm.currentTime')}`);
	check('el minutaje cuenta desde el tramo', !!await until(() => speaker.eval(
		`document.querySelector('#clips .clip-time').textContent === '0:00 / 0:02'`)));
	await press(speaker, 0);
	await until(() => clip(2, `!m.paused`));
	await until(() => clip(2, `m.paused`), 6000);
	const fin = await clip(2, `m.currentTime`);
	check('el tramo se para en su final', fin >= 5 && fin < 5.5, `${fin}`);
	await press(speaker, 0);
	const again = await until(() => clip(2, `!m.paused && m.currentTime < 4.5 && m.currentTime`));
	check('y otro play vuelve al inicio del tramo', again >= 3, `${again}`);

	/* --------------------------------------------------------------------- resto */

	await goto(3);
	check('un vídeo sin rótulo se numera', !!await until(async () => await rows(speaker) === 'Vídeo 4'), await rows(speaker));
	await goto(4);
	check('un <video> escrito en la nota se deja como está',
		await deck.eval(`(function(v){ return !v.hasAttribute('data-sv-ini') && !v.closest('.sv-clip'); })(document.querySelector('.reveal #mano'))`));

	/* -------------------------------------------- lo que el público no debe ver */

	const fin2 = JSON.parse(await deck.eval(`JSON.stringify({
		notas: [].some.call(document.querySelectorAll('.reveal .speaker-notes'), function(n){ return n.offsetWidth > 0; }),
		ancho: document.querySelector('.reveal').offsetWidth === innerWidth,
		total: document.querySelectorAll('.reveal .slides > section').length })`));
	check('el público no ve las notas, y la diapositiva no se encoge', !fin2.notas && fin2.ancho);
	check('el ponente sí las ve', !!await until(() => speaker.eval(`document.getElementById('notes').textContent.includes('Sólo para el ponente')`)));
	check('no hay «End of deck»', fin2.total === 5, `${fin2.total} diapositivas`);
	check('la vista del ponente cuenta las de verdad', await speaker.eval(`document.getElementById('pos').textContent`) === '5 / 5');
	check('y anuncia el final', await speaker.eval(`document.getElementById('thumb-next').classList.contains('at-end')`));
	for (const cmd of ['next', 'next', 'nextSlide']) { spy.send(JSON.stringify({ t: 'cmd', cmd, deckId: 'd0' })); await sleep(400); }
	check('avanzar en la última no lleva a ningún sitio',
		await deck.eval(`document.querySelector('.reveal .slides > section.present h2').textContent`) === 'A mano');

	const errs = await deck.eval(`window.__svErrors.join(' / ')`);
	check('sin errores en la presentación', errs === '', errs || undefined);

	/* ---------------------------------------------------------------- servidor */

	// Un fichero que no quepa en los búferes, para que el corte llegue a medias.
	await fs.writeFile(path.join(dir, '_resources', 'grande.mp4'), Buffer.alloc(40 * 1024 * 1024));
	for (let i = 0; i < 10; i++) {
		await new Promise((r) => {
			const q = http.get(`${BASE}/lib/_resources/grande.mp4`, { agent: false, headers: { Range: 'bytes=0-' } },
				(res) => res.once('data', () => { q.destroy(); r(); }));
			q.on('error', () => {});
		});
	}
	await sleep(800);
	const open = execFileSync('lsof', ['-p', String(server.pid)]).toString().split('\n').filter((l) => l.includes('grande.mp4')).length;
	check('los vídeos cortados a medias no se quedan abiertos', open === 0, `${open}`);

	// Y cortes antes de que el servidor llegue a contestar, en varios momentos.
	for (let i = 0; i < 300; i++) {
		const s = net.connect(SRV, 'localhost', () => {
			s.write('GET /lib/_resources/grande.mp4 HTTP/1.1\r\nHost: localhost\r\nRange: bytes=0-\r\n\r\n',
				() => setTimeout(() => s.destroy(), i % 4));
		});
		s.on('error', () => {});
		if (i % 20 === 0) await sleep(10);
	}
	await sleep(500);
	check('ni un corte antes de empezar tumba el servidor',
		await fetch(`${BASE}/api/library`).then((r) => r.ok).catch(() => false));
} catch (err) {
	console.error(`\n  ERROR: ${err.message}\n`);
	failures++;
} finally {
	spy?.close(); deck?.ws.close(); speaker?.ws.close(); remote?.ws.close();
	chrome?.kill(); server?.kill();
	await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
	await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

console.log(failures ? `\n  ${failures} comprobación(es) fallida(s)\n` : `\n  todo correcto\n`);
process.exit(failures ? 1 : 0);
