// The toolkit's tools print to terminals we don't control. iTerm2 draws the shade blocks as a solid
// band, so an empty meter looked full: no shipped script may contain one outside a comment.
import { test } from 'node:test';
import assert from 'node:assert';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..');
// The characters, and the escapes a script could spell them with.
const SHADE = /[\u2591-\u2593]|\\u\{?259[123]\}?|\\xe2\\x96\\x9[123]/i;
const SHIPPED = /\/(scripts|bin|lib|hooks)\/[^/]+$/;
const CODE = /(\.(sh|bash|mjs|cjs|js|py|jq)|\/bin\/[^/.]+)$/;

function offenders(root) {
  const out = [];
  let seen = 0;
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!/^(node_modules|test|evals|__pycache__)$/.test(e.name)) walk(p); continue; }
      if (!e.isFile() || !SHIPPED.test(p) || !CODE.test(p)) continue;
      seen += 1;
      readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
        if (!/^\s*(#|\/\/|\*)/.test(line) && SHADE.test(line)) out.push(`${path.relative(root, p)}:${i + 1}`);
      });
    }
  };
  walk(root);
  return { out, seen };
}

test('glyphs: no shipped script prints a shade block', () => {
  const { out, seen } = offenders(path.join(REPO, '.claude/skills'));
  assert.ok(seen > 20, `only ${seen} scripts scanned: has the layout changed?`);
  assert.deepStrictEqual(out, []);
});

test('glyphs: the check sees a character and an escape, and skips a comment', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'terminal-glyphs-'));
  mkdirSync(path.join(root, 'x/scripts'), { recursive: true });
  writeFileSync(path.join(root, 'x/scripts/a.sh'), '# \u2591 is banned\necho "\u2591"\nprintf "\\u2592"\necho "\u2501\u2500"\n');
  assert.deepStrictEqual(offenders(root).out, ['x/scripts/a.sh:2', 'x/scripts/a.sh:3']);
});
