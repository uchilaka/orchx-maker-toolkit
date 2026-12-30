// The meter's arithmetic lives twice: in the status line script (jq) and in the design system's
// drawing component (JS). These run both and compare, so a design can't show what the tool won't print.
import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '../../../.claude/skills/cc-status-line/scripts/statusline.sh');
const NOW = 1_800_000_000;
const WINDOW = 5 * 3600;

// Just enough React to collect the text a component draws.
const createElement = (type, props, ...children) =>
  (typeof type === 'function' ? type({ ...props, children }) : { children });
const text = (n) => (Array.isArray(n) ? n.map(text).join('') : n && typeof n === 'object' ? text(n.children) : n || '');
const context = { window: { React: { createElement } } };
vm.runInNewContext(readFileSync(path.join(HERE, '../components/bundle.js'), 'utf8'), context);
const drawn = (used, elapsed) => text(context.window.Maker.Meter({ used, elapsed }));

// A fresh HOME each time: the script keeps the newest reading it has seen, and an empty one also
// proves that nothing on this machine changes the result.
function printed(used, elapsed) {
  const home = mkdtempSync(path.join(tmpdir(), 'terminal-meter-'));
  const r = spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    input: JSON.stringify({
      model: { display_name: 'O' },
      rate_limits: { five_hour: { used_percentage: used, resets_at: NOW + WINDOW * (1 - elapsed / 100) } },
    }),
    env: { PATH: process.env.PATH, HOME: home, TZ: 'UTC', COLUMNS: '200', ABW_NOW: String(NOW), ABW_STATUSLINE_FOREGROUND: '1' },
  });
  assert.strictEqual(r.status, 0, r.stderr);
  const row = r.stdout.replace(/\x1b\[\d+m/g, '');
  const m = row.match(/5h ([━─┃╋]+) /);
  assert.ok(m, `no meter in: ${row}`);
  return m[1];
}

test('meter: the drawing matches the script at every percentage used', () => {
  for (let used = 0; used <= 100; used++) assert.strictEqual(drawn(used, 63), printed(used, 63), `${used}% used`);
});

test('meter: the drawing matches the script as time passes', () => {
  for (const elapsed of [0, 5, 10, 19.9, 20, 30, 40, 50, 60, 70, 80, 90, 99.9]) {
    for (const used of [0, 7, 100]) assert.strictEqual(drawn(used, elapsed), printed(used, elapsed), `${used}% used, ${elapsed}% elapsed`);
  }
});
