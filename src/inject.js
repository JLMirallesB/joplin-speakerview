import fs from 'node:fs/promises';

/** Percent-encode por segmentos: las rutas de Joplin traen espacios y emoji. */
export function encodePath(relDir) {
	if (!relDir) return '';
	return relDir.split('/').map(encodeURIComponent).join('/') + '/';
}

/**
 * Inyecta en el HTML exportado, en memoria y sin tocar el fichero de disco:
 *
 *  1. <base> justo tras <head>, para que las rutas relativas del export
 *     (pluginAssets/…, ../../../_resources/…) resuelvan contra /lib/ y no
 *     contra /present/<id>.
 *  2. Las variables --joplin-* que el exportador se deja, y sin las cuales
 *     el tema match-joplin cae al fallback blanco.
 *  3. El puente de sincronía.
 *
 * El <base> tiene que ir antes que cualquier elemento con URL relativa, y en
 * este export el primero es el <link> de highlight.js, que va pegado al <head>.
 */
/*
 * El plugin lee las opciones de reveal de un <rjs-config> que viva en la nota, y
 * lo aplica por encima de todo lo demás. Inyectarlo aquí permite cambiar el
 * lienzo sin tocar la nota; para que Joplin lo vea igual, hay que ponerlo en la
 * nota. Los hijos los borra el plugin al leerlos.
 */
function configBlock(size) {
	if (!size) return '';
	const parts = [];
	if (size.width) parts.push(`<rjs-width>${size.width}</rjs-width>`);
	if (size.height) parts.push(`<rjs-height>${size.height}</rjs-height>`);
	if (size.margin !== undefined) parts.push(`<rjs-margin>${size.margin}</rjs-margin>`);
	return parts.length ? `<rjs-config style="display:none">${parts.join('')}</rjs-config>\n` : '';
}

/*
 * En la nota, un audio o un vídeo es un enlace a un recurso de Joplin, y el visor
 * de Joplin le añade él mismo un reproductor debajo. El exportador deja sólo el
 * <a>, y el plugin le quita el href y le pone un onclick que abre el fichero en
 * otra pestaña: en la diapositiva no se ve ni suena nada.
 *
 * Lo cambiamos por un <audio> o un <video> antes de que el plugin lea el cuerpo. El
 * fragmento #t=A,B de Joplin se pasa a data-ini/data-fin y lo aplica client.js,
 * para que cada vez que se pulse play empiece en A y pare en B. En los vídeos,
 * además, el inicio se deja en la URL: así el fotograma que se ve antes de darle
 * al play es el del tramo y no el primero del fichero.
 */
const AUDIO_EXT = 'mp3|m4a|wav|ogg|oga|opus|aac|flac';
const VIDEO_EXT = 'mp4|webm|mov|m4v|ogv';
const IS_VIDEO = new RegExp(`\\.(?:${VIDEO_EXT})$`, 'i');
const MEDIA_LINK = new RegExp(
	`<a\\s[^>]*?href=(['"])([^'"]+?\\.(?:${AUDIO_EXT}|${VIDEO_EXT}))(#[^'"]*)?\\1[^>]*>([\\s\\S]*?)</a>`, 'gi');

const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export function mediaPlayers(html) {
	return html.replace(MEDIA_LINK, (_, _q, src, hash, label) => {
		const t = /(?:^#|&)t=(?:npt:)?([\d.]*)(?:,([\d.]+))?/.exec(hash || '');
		const ini = t && t[1] ? t[1] : '';
		const fin = t && t[2] ? t[2] : '';
		const text = label.replace(/<span class="resource-icon[^"]*"><\/span>/g, '').trim();
		const tag = IS_VIDEO.test(src) ? 'video' : 'audio';
		const url = escAttr(src) + (tag === 'video' && ini ? `#t=${ini}` : '');
		return `<span class="sv-clip">` +
			(text ? `<span class="sv-clip-label">${text}</span>` : '') +
			`<${tag} controls preload="metadata" src="${url}" data-sv-ini="${ini}" data-sv-fin="${fin}"></${tag}>` +
			`</span>`;
	});
}

// El clip va en línea y el <audio> en bloque, para que su ancho se mida contra
// el párrafo y no contra el rótulo: la nota puede traer su propio CSS con
// anchos en porcentaje (width: 62%), y dentro de una caja que se ajusta al
// rótulo se encogería. Por debajo de unos 300 px, además, Chrome esconde la
// barra de progreso y el minutaje. Los 340 px son sólo el valor por defecto:
// cualquier regla de la nota tiene más especificidad y manda.
//
// El vídeo va a su tamaño, centrado, sin pasarse del ancho ni comerse el alto de
// la diapositiva (700 px si la nota no dice otra cosa), que aún lleva su título.
// En píxeles y no en vh: reveal escala el lienzo entero, y vh mide la ventana.
// El :where() baja la especificidad a lo justo para ganar al max-height:95% que
// reveal pone a todo vídeo: un simple «.reveal section video» de la nota ya manda.
const CLIP_CSS =
	`<style>.reveal .sv-clip{display:inline}` +
	`.reveal .sv-clip audio{display:block;width:340px;max-width:100%;height:40px;margin:.15em 0}` +
	`.reveal span:where(.sv-clip) video{display:block;max-width:100%;max-height:480px;margin:.15em auto}</style>\n`;

/*
 * Con la opción «Show speaker notes» del plugin marcada al exportar, o con un
 * <rjs-show-notes> en la nota, reveal pinta las notas al lado de la diapositiva, y las vería el público. Aquí tienen su
 * propia ventana, así que se apaga siempre, también en las miniaturas: reveal
 * encoge la diapositiva para hacerles sitio. El <aside> sigue en la página, que
 * es de donde las lee client.js.
 */
export function hideSpeakerNotes(html) {
	return html
		.replace(/(window\.presentationSettings\s*=\s*\{[^}]*"showSpeakerNotes"\s*:\s*)true/, '$1false')
		.replace(/(<rjs-show-notes[^>]*>\s*)true/gi, '$1false');
}

export async function renderDeck(deck, { role = 'deck', fit = true, size = null, token = '' } = {}) {
	const html = await fs.readFile(deck.absPath, 'utf8');

	const base = `<base href="/lib/${encodePath(deck.relDir)}">`;
	const bootstrap =
		`<link rel="stylesheet" href="/_sv/joplin-vars.css">\n` + CLIP_CSS +
		`<script>window.__SV__=${JSON.stringify({ deckId: deck.id, role, fit, token })};</script>\n` +
		`<script src="/_sv/client.js" defer></script>\n`;

	let out = hideSpeakerNotes(mediaPlayers(html));

	const headOpen = out.match(/<head[^>]*>/i);
	if (headOpen) {
		const at = headOpen.index + headOpen[0].length;
		out = out.slice(0, at) + '\n' + base + out.slice(at);
	} else {
		out = base + out;
	}

	// Tiene que ir dentro de #rendered-md: es lo único que el plugin lee como
	// contenido de la presentación.
	//
	// Si la nota ya trae su propio <rjs-config>, manda ella y no inyectamos
	// nada: el plugin resuelve cada opción con querySelector, o sea el primero
	// del documento, y como inyectamos al principio le ganaríamos siempre.
	const cfg = out.search(/<rjs-config[\s>]/i) === -1 ? configBlock(size) : '';
	if (cfg) {
		const anchor = out.search(/<div id="rendered-md">/i);
		if (anchor !== -1) {
			const at = out.indexOf('>', anchor) + 1;
			out = out.slice(0, at) + cfg + out.slice(at);
		}
	}

	const headClose = out.search(/<\/head>/i);
	if (headClose !== -1) {
		out = out.slice(0, headClose) + bootstrap + out.slice(headClose);
	} else {
		out += bootstrap;
	}

	return out;
}
