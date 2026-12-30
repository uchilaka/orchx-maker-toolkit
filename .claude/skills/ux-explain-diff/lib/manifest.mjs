// Reads and checks the list of comparisons. Anything unclear is an error that names the
// comparison, because a skipped or half-read entry would look like "nothing changed".
import path from 'node:path';

export class UxDiffError extends Error {}

const KEYS = ['title', 'section', 'note', 'alt', 'before', 'after', 'labels', 'width', 'height', 'theme', 'selector', 'waitFor'];
const TOP = ['title', 'intro', 'source', 'comparisons'];
const isText = (v) => typeof v === 'string' && v.trim() !== '';
const size = (v) => Number.isInteger(v) && v > 0 && v <= 8000;

function side(value, base, fail, name) {
  if (value === undefined) return undefined;
  const kinds = Object.keys(value ?? {}).filter((k) => k !== 'scale');
  if (kinds.length !== 1 || !['url', 'file', 'image'].includes(kinds[0]) || !isText(value[kinds[0]])) fail(`${name} needs exactly one of url, file or image`);
  const [kind] = kinds;
  if (value.scale !== undefined && (kind !== 'image' || !(value.scale > 0))) fail(`${name}: scale is a positive number, and only for an image`);
  if (kind === 'url') {
    if (!/^https?:\/\//i.test(value.url)) fail(`${name}: url must start with http:// or https://`);
    return { url: value.url };
  }
  return { ...value, [kind]: path.resolve(base, value[kind]) };
}

export function readManifest(raw, base) {
  if (!isText(raw?.title)) throw new UxDiffError('the manifest needs a title');
  const stray = Object.keys(raw).find((k) => !TOP.includes(k));
  if (stray) throw new UxDiffError(`unknown key: ${stray}`);
  if (!Array.isArray(raw.comparisons) || !raw.comparisons.length) throw new UxDiffError('the manifest has no comparisons');
  const comparisons = raw.comparisons.map((c, i) => {
    const fail = (why) => { throw new UxDiffError(`comparison ${i + 1} (${c?.title ?? 'untitled'}): ${why}`); };
    if (!isText(c?.title)) fail('needs a title');
    const unknown = Object.keys(c).find((k) => !KEYS.includes(k));
    if (unknown) fail(`unknown key: ${unknown}`);
    if (!isText(c.alt)) fail('needs alt text that says what the image shows');
    for (const k of ['section', 'note', 'selector', 'waitFor']) if (c[k] !== undefined && !isText(c[k])) fail(`${k} must be text`);
    if (c.theme !== undefined && !['light', 'dark'].includes(c.theme)) fail('theme must be light or dark');
    for (const k of ['width', 'height']) if (c[k] !== undefined && !size(c[k])) fail(`${k} must be a whole number of pixels, up to 8000`);
    if (c.labels !== undefined && !(Array.isArray(c.labels) && c.labels.length === 2 && c.labels.every(isText))) fail('needs two labels, or none');
    const before = side(c.before, base, fail, 'before');
    const after = side(c.after, base, fail, 'after');
    if (!before && !after) fail('needs a before, an after, or both');
    // One side alone is a screen this change adds or removes.
    const labels = c.labels ?? [after ? 'Before' : 'Removed', before ? 'After' : 'New'];
    return { ...c, before, after, labels, width: c.width ?? 1280, height: c.height ?? 800 };
  });
  return { ...raw, comparisons };
}
