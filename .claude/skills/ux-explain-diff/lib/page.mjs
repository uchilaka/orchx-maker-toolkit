// Builds the comparison page: one HTML file with its images, styles and script inside, because
// a pull request's HTML artifact can't carry attachments.
import { readFileSync } from 'node:fs';

const asset = (name) => readFileSync(new URL(`../assets/${name}`, import.meta.url), 'utf8');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const figure = (cls, img, label, alt) => `<figure class="${cls}"><img src="${img.src}" width="${img.width}" height="${img.height}" alt="${esc(label)}: ${esc(alt)}"><figcaption>${esc(label)}</figcaption></figure>`;

function compare(c, i) {
  const [a, z] = c.labels.map(esc);
  if (!c.beforeImage || !c.afterImage) {
    const img = c.beforeImage ?? c.afterImage;
    return `<div class="one" style="max-width:${img.width}px">${figure('only', img, c.labels[c.beforeImage ? 0 : 1], c.alt)}</div>`;
  }
  const views = [['slider', 'Slider'], ['overlay', 'Overlay'], ['both', 'Both']]
    .map(([v, name]) => `<label><input type="radio" name="view-${i}" value="${v}"${v === 'slider' ? ' checked' : ''}><span>${name}</span></label>`).join('');
  return `<div class="cmp" data-a="${a}" data-z="${z}" style="--w:${c.beforeImage.width}px">
<div class="hint" aria-hidden="true" hidden><b>${a}</b><span>‹ Drag to compare ›</span><b>${z}</b></div>
<div class="stage">${figure('a', c.beforeImage, c.labels[0], c.alt)}${figure('z', c.afterImage, c.labels[1], c.alt)}<div class="grip" aria-hidden="true" hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path class="l" d="M8.5 7l-5 5 5 5"/><path class="r" d="M15.5 7l5 5-5 5"/></svg></div></div>
<div class="ctl" hidden><fieldset><legend>View</legend>${views}</fieldset>
<label class="rng"><span>${a}</span><input type="range" min="0" max="100" value="50"><span>${z}</span></label></div></div>`;
}

export function renderPage({ title, intro, source, comparisons }) {
  let section;
  const body = comparisons.map((c, i) => {
    const heading = c.section && c.section !== section ? `<h2>${esc(c.section)}</h2>\n` : '';
    section = c.section;
    const level = c.section ? 'h3' : 'h2';
    return `${heading}<${level}>${esc(c.title)}</${level}>\n${c.note ? `<p>${esc(c.note)}</p>\n` : ''}${compare(c, i)}`;
  }).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>
${asset('page.css')}</style></head><body><main>
<h1>${esc(title)}</h1>
${intro ? `<p>${esc(intro)}</p>\n` : ''}${source ? `<p class="sub">${esc(source)}</p>\n` : ''}${body}
</main><script>
${asset('page.js')}</script></body></html>
`;
}
