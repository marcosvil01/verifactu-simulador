// docs page: copy buttons on code blocks, the contents list open on a desktop and closed on a phone,
// and scroll-spy that marks the section being read
const live = document.querySelector('.dx-live');

document.querySelectorAll('.dx-code').forEach(block => {
  const btn = block.querySelector('.dx-copy');
  const code = block.querySelector('code');
  if (!btn || !code || !navigator.clipboard) return;
  btn.hidden = false;
  let timer;
  btn.addEventListener('click', async () => {
    let msg;
    try { await navigator.clipboard.writeText(code.textContent); msg = 'Copiado'; } catch { msg = 'No se pudo copiar'; }
    btn.textContent = msg;
    live.textContent = msg;
    clearTimeout(timer);
    timer = setTimeout(() => { btn.textContent = 'Copiar'; live.textContent = ''; }, 1600);
  });
});

const details = document.querySelector('.dx-toc details');
const desk = window.matchMedia('(min-width: 1024px)');
const fit = () => { details.open = desk.matches; };
fit();
desk.addEventListener('change', fit);
// on a desktop the list is always open; on a phone a pick closes it
details.querySelector('summary').addEventListener('click', e => { if (desk.matches) e.preventDefault(); });
details.addEventListener('click', e => { if (!desk.matches && e.target.closest('a')) details.open = false; });

const links = new Map([...details.querySelectorAll('a')].map(a => [decodeURIComponent(a.hash.slice(1)), a]));
const heads = [...document.querySelectorAll('.dx-prose :is(h2, h3)')].filter(h => links.has(h.id));
let current, queued = false;
const spy = () => {
  queued = false;
  const line = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav')) + 96;
  let on = null;
  for (const h of heads) { if (h.getBoundingClientRect().top <= line) on = h; else break; }
  // at the foot of the page the last section counts as read even when its heading cannot reach the line
  if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) on = heads[heads.length - 1];
  const a = on && links.get(on.id);
  if (a === current) return;
  current?.removeAttribute('aria-current');
  a?.setAttribute('aria-current', 'true');
  current = a;
};
window.addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(spy); } }, { passive: true });
window.addEventListener('resize', spy);
spy();
