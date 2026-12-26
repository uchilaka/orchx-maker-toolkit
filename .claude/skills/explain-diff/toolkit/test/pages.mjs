// Finished pages built from the template, shared by the checker and share.mjs
// tests: a page that passes check-page in each mode.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inlineMermaid } from '../scripts/share.mjs';
import * as MERMAID from '../../../browse/mermaid-loader.mjs';

const SKILL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TEMPLATE = readFileSync(path.join(SKILL, 'assets', 'template.html'), 'utf8');

// Remove every element whose data-mode-only list leaves out `mode`, the way
// the filler does by hand: count same-name tags to find the matching close.
function dropOtherModes(html, mode) {
  const open = /<(\w+)\b[^>]*\sdata-mode-only="([^"]*)"[^>]*>/g;
  let out = html;
  for (let m, from = 0; (m = (open.lastIndex = from, open.exec(out)));) {
    if (m[2].split(/\s+/).includes(mode)) { from = m.index + m[0].length; continue; }
    const tag = new RegExp(`<(/?)${m[1]}\\b`, 'g');
    tag.lastIndex = m.index + m[0].length;
    let depth = 1, t, end = out.length;
    while (depth && (t = tag.exec(out))) { depth += t[1] ? -1 : 1; end = out.indexOf('>', t.index) + 1; }
    out = out.slice(0, m.index) + out.slice(end);
    from = m.index;
  }
  return out;
}
export const MODES = ['summary', 'teach-me', 'expert'];
// The template for one mode. By default also with its example content
// accepted as real: a finished page. `placeholders` keeps the markers;
// `otherBlocks` keeps blocks that belong to other modes. The diagram runtime
// is inlined the way `share.mjs mermaid` does it before the check.
export const build = (mode, { placeholders = false, otherBlocks = false } = {}) => {
  let h = otherBlocks ? TEMPLATE : dropOtherModes(TEMPLATE, mode);
  if (!placeholders) h = h.replace(/ data-placeholder/g, '');
  h = inlineMermaid(h, MERMAID);
  return h.replace(/(<body\b[^>]*\bdata-mode=")[^"]*"/, `$1${mode}"`);
};
