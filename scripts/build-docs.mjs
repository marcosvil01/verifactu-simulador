// Builds site/docs/index.html from README.md and site/guia/index.html from docs/guia.md, with the
// landing's head styles, nav and footer. The Markdown is the only source: `node scripts/build-docs.mjs`
// writes the pages, `--check` exits 1 when a committed page is stale (test/docs.test.ts runs it in CI).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';

const root = fileURLToPath(new URL('..', import.meta.url));
const REPO = 'https://github.com/marcosvil01/verifactu-simulador';
const SITE = 'https://marcosvil01.github.io/verifactu-simulador/';
export const PAGES = [
  {
    src: 'README.md', dir: 'docs', label: 'Documentación', title: t => `Documentación de ${t}`,
    description: t => `Documentación completa de ${t}: ruta SOAP, endpoints /_sim/, Docker, informe de conformidad, límites y fuentes. No es oficial ni está avalado por la AEAT.`,
    notice: `<strong>No es oficial ni está avalado por la AEAT.</strong> Es una herramienta de pruebas de código abierto. Esta página es el <a href="${REPO}#readme">README del repositorio</a>, con el diseño de la web.`,
  },
  {
    src: 'docs/guia.md', dir: 'guia', label: 'Guía', title: t => `${t} · verifactu-simulador`,
    description: () => 'Qué es VERI*FACTU, para qué sirve, qué exige cada modalidad, cómo probarla con el simulador y en qué se diferencia de NO VERI*FACTU. No es oficial ni asesoramiento legal.',
    notice: `<strong>No es oficial ni asesoramiento legal.</strong> Resume el Real Decreto 1007/2023, la Orden HAC/1177/2024 y los documentos técnicos de la AEAT, enlazados al final. Ante la duda, manda la fuente. Se edita en <a href="${REPO}/blob/main/docs/guia.md">docs/guia.md</a>.`,
  },
];

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plain = html => html.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
// GitHub's heading slug, so README anchors (#fuentes) and links to github.com/...#x keep working here
const slug = text => text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
// a link relative to the repo (LICENSE, examples/...) points at the file on GitHub
const href = url => /^([a-z]+:|#|\/\/|\.\.\/)/i.test(url) ? url : `${REPO}/blob/main/${url.replace(/^\.?\//, '')}`;

export function build(page = PAGES[0]) {
  const readme = readFileSync(root + page.src, 'utf8').replace(/\r\n/g, '\n');
  const landing = readFileSync(root + 'site/index.html', 'utf8').replace(/\r\n/g, '\n');

  const toc = [];
  const seen = new Map();
  let title = '';
  const marked = new Marked({ gfm: true });
  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens);
        if (depth === 1) { title = plain(html); return ''; }
        let id = slug(plain(html));
        const n = seen.get(id) || 0;
        seen.set(id, n + 1);
        if (n) id += '-' + n;
        if (depth <= 3) toc.push({ id, depth, html });
        return `<h${depth} id="${id}">${html}<a class="dx-anchor" href="#${id}" aria-label="Enlace a esta sección">#</a></h${depth}>\n`;
      },
      code({ text, lang }) {
        const label = { sh: 'Terminal', bash: 'Terminal' }[lang] || (lang ? lang.toUpperCase() : 'Texto');
        return `<div class="ui ui-panel term dx-code"><div class="term__head"><span>${esc(label)}</span>` +
          `<button class="dx-copy" type="button" hidden>Copiar</button></div><pre tabindex="0"><code>${esc(text)}</code></pre></div>\n`;
      },
      table(token) {
        const cell = c => this.parser.parseInline(c.tokens);
        const head = token.header.map(c => `<th scope="col">${cell(c)}</th>`).join('');
        const rows = token.rows.map(r => `<tr>${r.map(c => `<td>${cell(c)}</td>`).join('')}</tr>`).join('\n');
        return `<div class="ui ui-panel dx-table" data-cols="${token.header.length}" tabindex="0"><table>\n<thead><tr>${head}</tr></thead>\n<tbody>\n${rows}\n</tbody></table></div>\n`;
      },
      link({ href: url, title: t, tokens }) {
        return `<a href="${esc(href(url))}"${t ? ` title="${esc(t)}"` : ''}>${this.parser.parseInline(tokens)}</a>`;
      },
      image({ href: url, text }) {
        const src = /^([a-z]+:|\/\/)/i.test(url) ? url : `${REPO}/raw/main/${url.replace(/^\.?\//, '')}`;
        return `<img src="${esc(src)}" alt="${esc(text)}" loading="lazy">`;
      },
    },
  });

  // the README's lines that point readers at this site are dropped here: the reader is already on it
  const tokens = marked.lexer(readme).filter(t => !(t.type === 'paragraph' && t.raw.includes(SITE)));
  const body = marked.parser(tokens);

  // head styles, nav and footer come from the landing, with their links made relative to docs/
  const rel = html => html
    .replace(/(href|src)="(?![a-z]+:|#|\/\/|\.\.\/)([^"]+)"/gi, '$1="../$2"')
    .replace(/href="#/g, 'href="../#')
    .replace(new RegExp(`href="\\.\\./${page.dir}/"`, 'g'), 'href="./"');
  const pick = re => { const m = landing.match(re); if (!m) throw new Error('site/index.html: missing ' + re); return m[0]; };
  const head = landing.slice(0, landing.indexOf('</head>'));
  const styles = [...head.matchAll(/<link [^>]*rel="stylesheet"[^>]*>|<style>[\s\S]*?<\/style>/g)].map(m => rel(m[0])).join('\n');
  const nav = rel(pick(/<header class="nav">[\s\S]*?<\/header>/))
    .replace('class="skip-link" href="../#top"', 'class="skip-link" href="#contenido"')
    .replace('class="nav__link" href="./"', 'class="nav__link" href="./" aria-current="page"');
  const footer = rel(pick(/<footer[\s\S]*?<\/footer>/));

  const tocHtml = toc.map(h => `<li class="dx-toc__d${h.depth}"><a href="#${h.id}">${h.html}</a></li>`).join('\n');

  return `<!doctype html>
<!-- Generated by scripts/build-docs.mjs from ${page.src}. Do not edit: change ${page.src} and run pnpm docs. -->
<html lang="es" data-type="software" data-radius="sharp" data-ground="sky" data-buttons="solid">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(page.title(title))}</title>
<meta name="description" content="${esc(page.description(title))}">
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(page.title(title))}">
<meta property="og:image" content="${SITE}share.jpg">
<link rel="icon" href="../favicon.svg" type="image/svg+xml">
<meta name="theme-color" content="#0f1f10">
<link rel="canonical" href="${SITE}${page.dir}/">
${styles}
<link rel="stylesheet" href="../docs/docs.css">
</head>
<body>
${nav}

<main id="contenido" class="dx">
  <div class="wrap">
    <header class="dx-head">
      <p class="t-label muted">${page.label}</p>
      <h1>${esc(title)}</h1>
      <p class="dx-notice">${page.notice}</p>
    </header>
    <div class="dx-body">
      <nav class="dx-toc" aria-label="En esta página">
        <details open>
          <summary class="t-label">En esta página</summary>
          <ol>
${tocHtml}
          </ol>
        </details>
      </nav>
      <article class="dx-prose">
${body}
      </article>
    </div>
  </div>
</main>

${footer}

<div class="dx-live" aria-live="polite"></div>
<script type="module" src="../assets/system.js"></script>
<script type="module" src="../docs/docs.js"></script>
</body>
</html>
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let stale = false;
  for (const page of PAGES) {
    const out = `site/${page.dir}/index.html`;
    const html = build(page);
    if (process.argv.includes('--check')) {
      let old = '';
      try { old = readFileSync(root + out, 'utf8').replace(/\r\n/g, '\n'); } catch {}
      if (old !== html) { console.error(`${out} is stale: run pnpm docs`); stale = true; }
    } else {
      mkdirSync(root + `site/${page.dir}`, { recursive: true });
      writeFileSync(root + out, html);
      console.log('wrote ' + out);
    }
  }
  if (stale) process.exit(1);
}
