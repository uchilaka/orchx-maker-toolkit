// Run: node --test test/playbook.test.mjs
// Everything outside the temp folder is faked: no network, no gh, no Notion.
// TODO(LAR-859): consolidated coverage ticket — retry give-up at 4, gist --filename on edit,
// folder foreign exit-3, real exportDiagrams sort, export-count mismatch, CLI dead branches,
// fence-rule parity with check-mermaid-artifact, find's relevance threshold and dedupe,
// remaining loadConfig arms, the zsh-form negative assertion, and the small explicit gaps.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../lib/cli.mjs';
import { parseYaml, PlaybookError } from '../lib/config.mjs';
import { client } from '../lib/notion.mjs';

const LABEL = '# where: project root | who: operator | secrets: none | does: read-only';
const good = (title = 'Restart the shop', extra = '') =>
  `# ${title}\n\nUse this when the shop is down.\n\n\`\`\`bash\n${LABEL}\nbin/restart\n\`\`\`\n${extra}`;
const MAIL = 'you@example.com';
// Built from parts, so the repo's own scan for home folders doesn't stop on it.
const HOME_DIR = ['', 'Users', 'sam'].join('/');
const DIAGRAM = '\n```mermaid\nflowchart LR\n  a --> b\n```\n';
const NOTION = 'destinations:\n  lab:\n    type: notion\n    parent: abc\n    token_env: NOTION_TOKEN\n';

let root, home, repo, env, commands, notion, gist;

// Keeps pages and blocks in memory, and answers the calls the publisher makes.
// The `pages` map holds each page's block list; a block with `children` is a
// nested container, and `nest`/`pad`/`truncated` steer the shape the publisher
// must handle but the flat happy path never sees.
function fakeNotion() {
  let n = 0;
  const id = () => `id${++n}`;
  const pages = new Map();
  const listFor = (key) => {
    const page = pages.get(key);
    if (page) return page.blocks;
    const walk = (list) => {
      for (const b of list) {
        if (b.id === key) return b.children ?? null;
        if (b.children) { const hit = walk(b.children); if (hit) return hit; }
      }
      return null;
    };
    return walk([...pages.values()].flatMap((p) => p.blocks)) ?? [];
  };
  return {
    pages,
    failUploads: false,
    nest: false,
    pad: 0,
    truncated: false,
    async request(verb, url, body) {
      const [, kind, key, rest] = url.split('?')[0].split('/');
      if (verb === 'POST' && kind === 'pages') {
        const page = id();
        pages.set(page, { title: body.properties.title.title[0].text.content, parent: body.parent.page_id, blocks: [] });
        return { id: page, url: `https://notion.test/${page}` };
      }
      if (kind === 'file_uploads') {
        if (this.failUploads) throw new PlaybookError('Notion answered 500: upload failed');
        // An id that names its file, so a test can tell which upload landed where.
        return rest === 'send' ? {} : { id: `up-${body.filename.match(/-(\d+)\./)[1]}` };
      }
      if (rest === 'markdown' && verb === 'PATCH') {
        let blocks = body.replace_content.new_str.split('\n\n').map((text) => ({ id: id(), text }));
        // nest: each diagram marker sits inside a container block, so placement must
        // descend. pad: push it past the first page of children, so it must paginate.
        if (this.nest) blocks = blocks.map((b) => (/^PLAYBOOKIMAGE\d+$/.test(b.text ?? '') ? { id: id(), children: [b] } : b));
        if (this.pad) blocks.unshift(...Array.from({ length: this.pad }, () => ({ id: id(), text: 'pad' })));
        pages.get(key).blocks = blocks;
        return {};
      }
      if (rest === 'markdown') {
        if (this.truncated) return { markdown: '', truncated: true, unknown_block_ids: [] };
        const text = listFor(key).map((b) => b.text ?? `<image source="https://files.test/${b.upload}?sig=${++n}" />`);
        return { markdown: text.join('\n\n'), truncated: false, unknown_block_ids: [] };
      }
      if (rest === 'children' && verb === 'GET') {
        const list = listFor(key);
        const from = Number(new URLSearchParams(url.split('?')[1] ?? '').get('start_cursor') ?? '0');
        const size = 2; // smaller than the caller's page_size=100, on purpose
        return {
          results: list.slice(from, from + size).map((b) => (b.children
            ? { id: b.id, type: 'callout', has_children: true, callout: { rich_text: [] } }
            : { id: b.id, type: 'paragraph', has_children: false, paragraph: { rich_text: [{ plain_text: b.text ?? '' }] } })),
          next_cursor: list.length > from + size ? String(from + size) : null,
        };
      }
      if (rest === 'children') {
        const list = listFor(key);
        const at = list.findIndex((b) => b.id === body.position.after_block.id);
        list.splice(at + 1, 0, { id: id(), upload: body.children[0].image.file_upload.id });
        return {};
      }
      if (kind === 'pages') {
        pages.get(key).title = body.properties.title.title[0].text.content;
        return {};
      }
      if (verb === 'DELETE') {
        for (const p of pages.values()) {
          const drop = (list) => {
            const keep = list.filter((b) => b.id !== key);
            list.length = 0;
            list.push(...keep);
            for (const b of keep) if (b.children) drop(b.children);
          };
          drop(p.blocks);
        }
        return {};
      }
      throw new Error(`unexpected ${verb} ${url}`);
    },
  };
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'playbook-')));
  home = path.join(root, 'home');
  repo = path.join(root, 'work', 'shop');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(home);
  env = { HOME: home, NOTION_TOKEN: 'ntn_secret' };
  commands = [];
  gist = null;
  notion = fakeNotion();
});
afterEach(() => fs.rmSync(root, { recursive: true }));

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const configure = (yaml) => write(path.join(home, '.config/playbook/config.yml'), yaml);

function fakeGh(cmd, args) {
  commands.push([cmd, ...args]);
  if (args[0] === 'auth') return { ok: true, out: '' };
  if (args[1] === 'view') return { ok: gist !== null, out: gist ?? '' };
  gist = fs.readFileSync(args[1] === 'create' ? args[2] : args.at(-1), 'utf8');
  return { ok: true, out: 'https://gist.github.com/u/abc123\n' };
}
const gistVerbs = () => commands.map((c) => c[2]).filter((v) => v === 'create' || v === 'edit');

const oneDiagram = (file, dir) => [write(path.join(dir, 'd-1.png'), 'PNG')];

async function cli(args, { cwd = repo, exec = fakeGh, exportDiagrams = oneDiagram } = {}) {
  let out = '';
  const status = await run(args, {
    env, cwd, exec,
    print: (line) => { out += `${line}\n`; },
    notion: () => notion,
    exportDiagrams,
  });
  return { status, out };
}
const publish = (text, to, ...flags) =>
  cli(['publish', write(path.join(root, 'restart.md'), text), '--to', to, ...flags]);

// --- config

test('reads nested maps, scalars and lists, and drops comments', () => {
  assert.deepEqual(parseYaml('a: 1 # note\nb:\n  c: "x: y"\n  d: true\n  e: [p, \'q\']\nf: https://x.test/#top\n'), {
    a: 1, b: { c: 'x: y', d: true, e: ['p', 'q'] }, f: 'https://x.test/#top',
  });
});

test('refuses YAML it would misread', () => {
  for (const bad of ['a: "open', 'a: {b: 1}', 'a: |', 'a: 1\n  b: 2', 'a: 1\na: 2', '- a', "a: [x, 'b,c']"]) {
    assert.throws(() => parseYaml(bad), /line \d/, bad);
  }
});

test('a config it cannot read is an error, never a guess', async () => {
  configure('destinations: [\n');
  const { status, out } = await cli(['destinations']);
  assert.equal(status, 2);
  assert.match(out, /config\.yml.*line 1/);
});

test('a private label that names a built-in is refused, not merged over it', async () => {
  configure('private:\n  token: \'nomatch\'\n');
  const { status, out } = await cli(['destinations']);
  assert.equal(status, 2);
  assert.match(out, /names a built-in/);
});

test('a private pattern that is not a string is refused', async () => {
  configure('private:\n  typo:\n');
  const { status, out } = await cli(['destinations']);
  assert.equal(status, 2);
  assert.match(out, /must be a quoted regular expression/);
});

// --- where

test("a project's drafts go in its docs folder by default", async () => {
  assert.equal((await cli(['where', 'Restart the shop!'])).out, `${repo}/docs/playbooks/restart-the-shop.md\n`);
});

test('a worktree uses the name of its main repo', async () => {
  const tree = path.join(root, 'work', 'shop-worktrees', 'fix');
  write(path.join(tree, '.git'), `gitdir: ${repo}/.git/worktrees/fix\n`);
  configure('project_drafts: ~/plans/{project}/playbooks\n');
  assert.equal((await cli(['where', 'X'], { cwd: tree })).out, `${home}/plans/shop/playbooks/x.md\n`);
});

test('user scope, and folders outside a repo, use the user location', async () => {
  assert.equal((await cli(['where', 'X', '--scope', 'user'])).out, `${home}/playbooks/x.md\n`);
  assert.equal((await cli(['where', 'X'], { cwd: home })).out, `${home}/playbooks/x.md\n`);
});

test('a title with nothing to slug is refused, not turned into a hidden ".md"', async () => {
  assert.match((await cli(['where'])).out, /give the playbook a title/);
  const { status, out } = await cli(['where', '日本語の手順']);
  assert.equal(status, 2);
  assert.match(out, /name a file/);
});

test('publishing refuses a title with nothing to slug, and writes nothing', async () => {
  configure('destinations:\n  blog:\n    type: folder\n    path: ~/blog/posts\n');
  const { status, out } = await publish(good('日本語の手順'), 'blog', '--commit');
  assert.equal(status, 2);
  assert.match(out, /name a file/);
  assert.ok(!fs.existsSync(path.join(home, 'blog/.md')));
  assert.equal((await publish(good('🚀✨'), 'gist', '--commit')).status, 2);
  assert.deepEqual(gistVerbs(), []);
});

// --- find

test('ranks a title match above a passing mention', async () => {
  write(path.join(repo, 'docs/playbooks/other.md'), '# Deploy\n\nIf it fails, restart the shop.\n');
  const best = write(path.join(home, 'playbooks/restart.md'), good());
  const { status, out } = await cli(['find', 'restart', 'shop']);
  assert.equal(status, 0);
  const lines = out.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[0].includes(best));
});

test("searches every project's drafts, extra folders and installed skills", async () => {
  configure('project_drafts: ~/plans/{project}/playbooks\nsearch: [~/notes]\n');
  write(path.join(home, 'plans/bank/playbooks/a.md'), '# Rotate keys\n');
  write(path.join(home, 'notes/b.md'), '# Rotate keys again\n');
  write(path.join(home, '.claude/skills/vault/PLAYBOOK.md'), '# Rotate keys by hand\n');
  assert.equal((await cli(['find', 'rotate keys'])).out.trim().split('\n').length, 3);
});

test('exits 1 when nothing matches', async () => {
  write(path.join(home, 'playbooks/a.md'), good());
  assert.equal((await cli(['find', 'billing'])).status, 1);
});

// --- check

const check = (text) => cli(['check', write(path.join(root, 'p.md'), text)]);

test('a clean playbook passes', async () => assert.equal((await check(good())).status, 0));

test('reports every problem at once', async () => {
  const { status, out } = await check(
    `# T\n\nMail ${MAIL} from ${HOME_DIR} on 203.0.113.12.\n\n[CONFIRM: which port?]\n\n\`\`\`sh\nls\n\`\`\`\n`);
  assert.equal(status, 1);
  for (const word of ['email', 'home folder', 'IP address', 'CONFIRM', 'shell sample']) assert.ok(out.includes(word), word);
});

test('names a token without printing it', async () => {
  const { out } = await check(good('T', '\nUse ntn_abcdefgh12345678.\n'));
  assert.match(out, /token/);
  assert.ok(!out.includes('abcdefgh'));
});

test('catches evasions of the private scan', async () => {
  const cases = [
    ['Mail alice\\@example.com', 'email'], // markdown-escaped @
    ['Mail alice&#64;example.com', 'email'], // HTML entity @
    ['Mail alice%40example.com', 'email'], // percent-encoded @
    ['export TOKEN_ghp_abcdefgh12345678', 'token'], // no word boundary before the prefix
    ['ghs_abcdefgh12345678 works too', 'token'], // app/server/user GitHub tokens
    ['ghu_abcdefgh12345678 works too', 'token'],
    ['AKIAABCDEFGH1234567890', 'token'], // AWS access key id
    ['-----BEGIN OPENSSH PRIVATE KEY-----', 'private key'],
    ['Copy from C:\\Users\\bob\\secrets.txt', 'home folder'], // Windows home folder
    ['Copy from \\\\server\\home\\alice\\x', 'home folder'], // UNC path under a home share
  ];
  for (const [line, word] of cases) {
    const { out } = await check(good('T', `\n${line}\n`));
    assert.match(out, new RegExp(word), line);
  }
});

test('near misses survive the hardened scan', async () => {
  for (const line of [
    'Mitigate the risk-management task.', // 'sk-' inside a word is not a key
    'Set C:\\:\\ and run C:/tools/build.exe', // drive colons without a home folder
    'Docs at https://x.test/users and /etc/hosts', // a bare 'users', no home folder
  ]) assert.equal((await check(good('T', `\n${line}\n`))).status, 0, line);
});

test('allows near misses', async () => {
  assert.equal((await check(good('T', '\nRuby 3.4.7 lives in ~/.local, see step-12.\n'))).status, 0);
});

test("stops on the user's own private patterns", async () => {
  configure('private:\n  ticket ID: \'\\bSHOP-\\d+\'\n');
  assert.match((await check(good('T', '\nSee SHOP-12.\n'))).out, /ticket ID/);
});

test('wants a title', async () => assert.match((await check('No title\n')).out, /title/));

test('the shell sample rule can be turned off', async () => {
  configure('shell_sample_label: false\n');
  assert.equal((await check('# T\n\n```sh\nls\n```\n')).status, 0);
});

test('SKILL.md passes paths to zsh -lic as arguments, never inside its quoted script', () => {
  // A path containing a ' cannot be interpolated into '…' without breaking it open,
  // so the documented form must take the path as a positional argument instead.
  const md = fs.readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
  assert.match(md, /zsh -lic '[^']*"\$1"[^']*' _ "\$file"/);
});

// --- destinations

test('says what is ready without showing tokens', async () => {
  configure(`${NOTION}  prod:\n    type: notion\n    parent: abc\n    token_env: MISSING\n  letter:\n    type: manual\n    url: https://x.test\n`);
  const { out } = await cli(['destinations']);
  assert.match(out, /^lab .*ready/m);
  assert.match(out, /^prod .*MISSING isn't set/m);
  assert.match(out, /^letter .*by hand/m);
  assert.ok(!out.includes('ntn_secret'));
});

test('offers a gist without config only when gh is signed in', async () => {
  assert.match((await cli(['destinations'])).out, /^gist .*ready/m);
  assert.doesNotMatch((await cli(['destinations'], { exec: () => ({ ok: false, out: '' }) })).out, /gist/);
});

test('a destination type it does not know is an error', async () => {
  configure('destinations:\n  x:\n    type: carrier-pigeon\n');
  assert.equal((await cli(['destinations'])).status, 2);
});

test('a gist public flag that is not a real boolean is refused', async () => {
  for (const bad of ['no', '"false"', 0]) {
    configure(`destinations:\n  pub:\n    type: gist\n    public: ${bad}\n`);
    const { status, out } = await cli(['destinations']);
    assert.equal(status, 2, String(bad));
    assert.match(out, /public must be true or false/);
  }
  configure('destinations:\n  pub:\n    type: gist\n    public: true\n');
  assert.match((await cli(['destinations'])).out, /^pub .*public GitHub gist/m);
});

// --- publish

test('only previews until --commit', async () => {
  const { status, out } = await publish(good(), 'gist');
  assert.equal(status, 0);
  assert.match(out, /secret/);
  assert.deepEqual(gistVerbs(), []);
});

test('refuses a playbook with problems', async () => {
  assert.equal((await publish(good('T', `\n${MAIL}\n`), 'gist', '--commit')).status, 1);
  assert.deepEqual(gistVerbs(), []);
});

test('an unknown destination names the known ones', async () => {
  const { status, out } = await publish(good(), 'nope');
  assert.equal(status, 2);
  assert.match(out, /gist/);
});

test('creates a secret gist, then edits the same one', async () => {
  await publish(good(), 'gist', '--commit');
  await publish(good('Restart the shop', '\nMore.\n'), 'gist', '--commit');
  assert.deepEqual(gistVerbs(), ['create', 'edit']);
  assert.ok(!commands.flat().includes('--public'));
  assert.match(gist, /More\./);
});

const stateFile = () => path.join(home, '.claude/state/playbook/published.json');

test('a record missing a required field is refused with a repair hint', async () => {
  configure(NOTION);
  await publish(good(), 'lab', '--commit');
  const records = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  for (const r of Object.values(records)) delete r.at;
  fs.writeFileSync(stateFile(), JSON.stringify(records));
  const { status, out } = await publish(good(), 'lab', '--commit');
  assert.equal(status, 2);
  assert.match(out, /needs at; fix or remove it first/);
});

test('a record without a hash stops publish, and --overwrite gets past it', async () => {
  configure(NOTION);
  await publish(good(), 'lab', '--commit');
  const records = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  for (const r of Object.values(records)) delete r.hash;
  fs.writeFileSync(stateFile(), JSON.stringify(records));
  const { status, out } = await publish(good(), 'lab', '--commit');
  assert.equal(status, 3);
  assert.match(out, /can't be proved unedited/);
  assert.equal((await publish(good(), 'lab', '--commit', '--overwrite')).status, 0);
});

test('a published.json that is not JSON stops a publish with a repair hint', async () => {
  configure(NOTION);
  write(stateFile(), '{oops');
  const { status, out } = await publish(good(), 'lab', '--commit');
  assert.equal(status, 2);
  assert.match(out, /isn't valid JSON/);
});

test('saving one record keeps the other playbooks that were already recorded', async () => {
  configure('destinations:\n  blog:\n    type: folder\n    path: ~/blog/posts\n');
  write(stateFile(), JSON.stringify({ 'gist:/elsewhere/x.md': { id: 'g1', url: 'u', at: '2026-01-01T00:00:00.000Z', hash: 'h' } }));
  await publish(good(), 'blog', '--commit');
  assert.ok(fs.existsSync(stateFile()));
  assert.ok(Object.keys(JSON.parse(fs.readFileSync(stateFile(), 'utf8'))).includes('gist:/elsewhere/x.md'));
});

test('stops when someone edited the published copy', async () => {
  configure(NOTION);
  await publish(good(), 'lab', '--commit');
  const [page] = notion.pages.values();
  page.blocks.push({ id: 'x', text: 'Edited by a person' });
  const texts = () => page.blocks.map((b) => b.text);
  const { status, out } = await publish(good(), 'lab', '--commit');
  assert.equal(status, 3);
  assert.match(out, /--overwrite/);
  assert.ok(texts().includes('Edited by a person'));
  assert.equal((await publish(good(), 'lab', '--commit', '--overwrite')).status, 0);
  assert.ok(!texts().includes('Edited by a person'));
});

test('Notion gets one child page, with diagrams as images, updated in place', async () => {
  configure(NOTION);
  const text = good('Restart the shop',
    `${DIAGRAM}\n<details>\n<summary>First-time setup</summary>\n\nInstall it.\n\n</details>\n`);
  for (let i = 0; i < 2; i += 1) assert.equal((await publish(text, 'lab', '--commit')).status, 0);
  assert.equal(notion.pages.size, 1);
  const [page] = notion.pages.values();
  assert.deepEqual([page.title, page.parent], ['Restart the shop', 'abc']);
  const body = page.blocks.map((b) => b.text ?? 'IMAGE');
  assert.equal(body.filter((t) => t === 'IMAGE').length, 1);
  assert.ok(!body.some((t) => t.includes('PLAYBOOKIMAGE') || t.startsWith('# ')));
  assert.ok(body.some((t) => t.includes('<toggle>\nFirst-time setup')));
  assert.ok(body.some((t) => t.includes('flowchart LR')));
});

test('two diagrams land under their own markers, in order', async () => {
  configure(NOTION);
  const second = '\n```mermaid\nflowchart LR\n  c --> d\n```\n';
  const text = good('Two diagrams', `${DIAGRAM}\nBetween.\n${second}`);
  const two = (file, dir) => [1, 2].map((n) => write(path.join(dir, `p-diagram-${n}.png`), `PNG${n}`));
  const file = write(path.join(root, 'two.md'), text);
  assert.equal((await cli(['publish', file, '--to', 'lab', '--commit'], { exportDiagrams: two })).status, 0);
  const [page] = notion.pages.values();
  const body = page.blocks.map((b) => b.text ?? `IMAGE:${b.upload}`);
  assert.deepEqual(body.filter((t) => t.startsWith('IMAGE:')), ['IMAGE:up-1', 'IMAGE:up-2']);
  assert.ok(body.indexOf('IMAGE:up-1') < body.indexOf('Between.'), 'the first image sits with the first diagram');
  assert.ok(body.indexOf('IMAGE:up-2') > body.indexOf('Between.'), 'the second image sits with the second diagram');
});

test('placement follows pagination cursors and descends nested blocks', async () => {
  configure(NOTION);
  await publish(good('T', DIAGRAM), 'lab', '--commit');
  notion.nest = true;
  notion.pad = 4; // the container now sits on page 2 of the page's children
  assert.equal((await publish(good('T', DIAGRAM), 'lab', '--commit', '--overwrite')).status, 0);
  const [page] = notion.pages.values();
  const flat = [...page.blocks, ...page.blocks.flatMap((b) => b.children ?? [])];
  assert.equal(flat.filter((b) => b.upload === 'up-1').length, 1, 'the image was placed inside its container');
  assert.ok(!flat.some((b) => (b.text ?? '').includes('PLAYBOOKIMAGE')), 'and its marker was deleted');
});

test('a page Notion cannot hand back in full is never compared or replaced', async () => {
  configure(NOTION);
  await publish(good(), 'lab', '--commit');
  const [page] = notion.pages.values();
  const before = structuredClone(page.blocks);
  notion.truncated = true;
  const { status, out } = await publish(good(), 'lab', '--commit');
  assert.equal(status, 2);
  assert.match(out, /can't be read back in full/);
  assert.deepEqual(page.blocks, before, 'nothing was replaced');
});

test('a failed upload leaves the Notion page alone', async () => {
  configure(NOTION);
  await publish(good('T', DIAGRAM), 'lab', '--commit');
  const [page] = notion.pages.values();
  const before = structuredClone(page.blocks);
  notion.failUploads = true;
  assert.equal((await publish(good('T', DIAGRAM), 'lab', '--commit')).status, 2);
  assert.deepEqual(page.blocks, before);
});

test("a folder gets front matter, and never replaces a file it didn't write", async () => {
  configure('destinations:\n  blog:\n    type: folder\n    path: ~/blog/posts\n    front_matter:\n      draft: true\n');
  assert.equal((await publish(good(), 'blog', '--commit')).status, 0);
  const post = path.join(home, 'blog/posts/restart-the-shop.md');
  assert.match(fs.readFileSync(post, 'utf8'), /^---\ntitle: "Restart the shop"\ndraft: true\n---\n\nUse this/);
  fs.writeFileSync(post, 'mine');
  assert.equal((await publish(good(), 'blog', '--commit')).status, 3);
  assert.equal(fs.readFileSync(post, 'utf8'), 'mine');
});

test('a folder destination never writes through a symlink left at the target', async () => {
  configure('destinations:\n  blog:\n    type: folder\n    path: ~/blog/posts\n');
  const posts = path.join(home, 'blog/posts');
  fs.mkdirSync(posts, { recursive: true });
  // existsSync follows links, so a dangling one slips past the foreign-file check;
  // only opening with O_EXCL keeps the first publish from creating the link's target.
  const escape = path.join(root, 'escape.md');
  fs.symlinkSync(escape, path.join(posts, 'restart-the-shop.md'));
  const { status, out } = await publish(good(), 'blog', '--commit');
  assert.equal(status, 2);
  assert.match(out, /already there/);
  assert.ok(!fs.existsSync(escape));
});

test('an update never writes through a symlink planted after the first publish', async () => {
  configure('destinations:\n  blog:\n    type: folder\n    path: ~/blog/posts\n');
  assert.equal((await publish(good(), 'blog', '--commit')).status, 0);
  const post = path.join(home, 'blog/posts/restart-the-shop.md');
  const escape = path.join(root, 'escape.md');
  fs.rmSync(post);
  fs.symlinkSync(escape, post);
  const { status, out } = await publish(good(), 'blog', '--commit', '--overwrite');
  assert.equal(status, 2);
  assert.match(out, /is a link now/);
  assert.ok(!fs.existsSync(escape), 'the link target was never written');
});

test('diagrams export from the scanned text, not a re-read of the source file', async () => {
  configure(NOTION);
  const base = good('Race', DIAGRAM);
  const file = write(path.join(root, 'race.md'), base);
  let seen;
  const racing = (f, dir) => {
    // The source is edited mid-publish. The exporter must be handed a copy of the exact
    // bytes that were scanned, so a swap between check and write can't publish unchecked.
    fs.writeFileSync(file, `${base}\nMail ${MAIL} now.\n`);
    seen = fs.readFileSync(f, 'utf8');
    return [write(path.join(dir, 'd-1.png'), 'PNG')];
  };
  const { status } = await cli(['publish', file, '--to', 'lab', '--commit'], { exportDiagrams: racing });
  assert.equal(status, 0);
  assert.ok(!seen.includes(MAIL), 'the exporter read the scanned copy, not the edited file');
  const [page] = notion.pages.values();
  assert.ok(!page.blocks.some((b) => (b.text ?? '').includes(MAIL)), 'the edited-in email never reached Notion');
});

test('a manual destination explains the steps and sends nothing', async () => {
  configure('destinations:\n  letter:\n    type: manual\n    url: https://x.test/new\n');
  const { status, out } = await publish(good(), 'letter', '--commit');
  assert.equal(status, 0);
  assert.match(out, /https:\/\/x\.test\/new/);
});

test('the Notion client waits out a rate limit, and hides the token and signed links in errors', async () => {
  const answers = [
    new Response('{}', { status: 429, headers: { 'retry-after': '2' } }),
    new Response('{"id":"p"}', { status: 200 }),
    new Response(JSON.stringify({ message: 'bad ntn_secret at https://files.test/a.png?sig=abc' }), { status: 400 }),
  ];
  const waits = [];
  const api = client('ntn_secret', { fetch: async () => answers.shift(), wait: async (ms) => waits.push(ms) });
  assert.deepEqual(await api.request('GET', '/pages/p'), { id: 'p' });
  assert.deepEqual(waits, [2000]);
  await assert.rejects(api.request('GET', '/pages/p'), (e) =>
    /400/.test(e.message) && !e.message.includes('ntn_secret') && !e.message.includes('sig='));
});

test('a bug the skill did not foresee rethrows for the stack, not a usage line', async () => {
  await assert.rejects(
    cli(['destinations'], { exec: () => { throw new TypeError('boom'); } }),
    TypeError,
  );
});

// --- destinations: setup, and the artifact destination

const ART = 'destinations:\n  press:\n    type: artifact\n';

test("setup adds a destination and keeps every other line", async () => {
  configure("# my config\ndestinations:\n  lab:\n    type: folder\n    path: ~/posts\n");
  const { status, out } = await cli(["setup", "press", "--type", "artifact", "--kind", "doc", "--note", "the artifact home"]);
  assert.equal(status, 0);
  const text = fs.readFileSync(path.join(home, ".config/playbook/config.yml"), "utf8");
  assert.ok(text.startsWith("# my config\n"), "the leading comment survived");
  assert.ok(/lab:\n    type: folder/.test(text), "the old destination survived");
  assert.ok(text.includes("  press:\n    type: artifact\n    kind: \"doc\"\n    # the artifact home"), text);
  assert.ok(fs.existsSync(path.join(home, ".config/playbook/config.yml.bak")), "the previous file was backed up");
  assert.match(out, /not ready until/);
});

test("setup refuses the shapes that would publish somewhere unintended", async () => {
  configure(NOTION);
  assert.match((await cli(["setup", "lab", "--type", "artifact"])).out, /already has a destination/);
  assert.match((await cli(["setup", "x", "--type", "notion"])).out, /--parent and --token-env/);
  assert.match((await cli(["setup", "x", "--type", "notion", "--parent", "abc", "--token-env", "NOTION_TOKEN"])).out, /36 characters/);
  assert.match((await cli(["setup", "x", "--type", "notion", "--parent", "44031362-3069-80a8-ac4b-e68ebf446837", "--token-env", "ntn_live_secret"])).out, /never the token itself/);
  assert.match((await cli(["setup", "x", "--type", "jira"])).out, /--type is one of/);
  assert.match((await cli(["setup", "x", "--type", "artifact", "--kind", "poster"])).out, /--kind is one of/);
  assert.match((await cli(["setup", "Press Portal", "--type", "artifact"])).out, /lowercase letters/);
  assert.equal((await cli(["setup", "x", "--type", "artifact"])).status, 0);
});

test("setup writes nothing when the merged config would not parse", async () => {
  write(path.join(home, ".config/playbook/config.yml"), "destinations: [oops]\n");
  const before = fs.readFileSync(path.join(home, ".config/playbook/config.yml"), "utf8");
  const { status, out } = await cli(["setup", "press", "--type", "artifact"]);
  assert.equal(status, 2);
  assert.match(out, /config.yml/); // loadConfig refuses it before setup ever runs
  assert.equal(fs.readFileSync(path.join(home, ".config/playbook/config.yml"), "utf8"), before);
});

test("config validates an artifact destination", async () => {
  configure("destinations:\n  press:\n    type: artifact\n    kind: poster\n");
  assert.match((await cli(["destinations"])).out, /kind must be one of/);
  configure("destinations:\n  press:\n    type: artifact\n    dir: 2026\n");
  assert.match((await cli(["destinations"])).out, /dir must be a path/);
});

test("an artifact publish prepares the page and records nothing", async () => {
  configure(ART);
  const { status, out } = await publish(good("Restart the shop", DIAGRAM), "press", "--commit");
  assert.equal(status, 0);
  const page = path.join(root, "restart-the-shop.html");
  assert.ok(fs.existsSync(page), "the page was written beside the draft");
  const html = fs.readFileSync(page, "utf8");
  assert.ok(html.includes("cdnjs.cloudflare.com/ajax/libs/marked") && html.includes("mermaid"), "both renderers load from allowlisted CDNs");
  assert.ok(html.includes("flowchart LR"), "the diagram source rides along");
  assert.ok(html.includes("DOMPurify.sanitize"), "the render is sanitized, not raw marked output");
  assert.ok(html.includes('integrity="sha384-EOXBFmc3gx5mb'), "mermaid arrives at the single reviewed pin, integrity-checked");
  assert.equal((html.match(/<textarea/g) ?? []).length, 1, "exactly one textarea, so the source cannot break out");
  assert.match(out, /artifacts save \{[^}]*restart-the-shop/);
  assert.equal(fs.existsSync(path.join(home, ".claude/state/playbook/published.json")), false, "nothing recorded until the save is real");
});

test("the prepared page escapes markup that would end the textarea early", async () => {
  configure(ART);
  const bad = good("Escapes", "\n</textarea><img src=x onerror=alert(1)>\n");
  const { status } = await publish(bad, "press", "--commit");
  assert.equal(status, 0);
  const html = fs.readFileSync(path.join(root, "escapes.html"), "utf8");
  assert.ok(!html.includes("</textarea><img"), "the raw closing tag never appears");
  assert.ok(html.includes("&lt;/textarea&gt;"), "it arrives escaped inside the textarea");
  assert.equal((html.match(/<textarea/g) ?? []).length, 1);
});

test("record binds the saved page, and the next publish versions it", async () => {
  configure(ART);
  const f = write(path.join(root, "restart.md"), good());
  assert.equal((await cli(["publish", f, "--to", "press", "--commit"])).status, 0);
  const { status } = await cli(["record", f, "--to", "press", "--id", "art-9", "--url", "https://art.test/art-9"]);
  assert.equal(status, 0);
  const again = await cli(["publish", f, "--to", "press", "--commit"]);
  // Artifacts cannot be read back, so the edited-since gate cannot run: the output
  // has to say so, and point the save at the recorded id instead of a second page.
  assert.match(again.out, /artifact_id: "art-9"/);
  assert.match(again.out, /cannot be read back/);
});

test("record refuses a destination this script writes itself, and an incomplete pair", async () => {
  configure("destinations:\n  blog:\n    type: folder\n    path: ~/blog/posts\n");
  const f = write(path.join(root, "restart.md"), good());
  assert.equal((await cli(["publish", f, "--to", "blog", "--commit"])).status, 0);
  assert.match((await cli(["record", f, "--to", "blog", "--id", "x", "--url", "u"])).out, /written by this script itself/);
  configure(ART);
  assert.match((await cli(["record", f, "--to", "press", "--id", "x"])).out, /needs --id and --url/);
});

test("setup refuses a flag value holding a newline or a comment start", async () => {
  configure("destinations:\n  a:\n    type: gist\n");
  const sneaky = String.fromCharCode(10) + "  evil: 1";
  assert.match((await cli(["setup", "x", "--type", "manual", "--url", "https://a.test/" + sneaky])).out, /one line/);
  assert.match((await cli(["setup", "y", "--type", "folder", "--path", "~/p" + sneaky])).out, /one line/);
  assert.match((await cli(["setup", "z", "--type", "notion", "--parent", "44031362-3069-80a8-ac4b-e68ebf446837", "--token-env", "A" + sneaky + "B"])).out, /one line/);
  assert.match((await cli(["setup", "w", "--type", "folder", "--path", "~/a # tail"])).out, /one line/);
  const text = fs.readFileSync(path.join(home, ".config/playbook/config.yml"), "utf8");
  assert.ok(!text.includes("evil"), "the injected key never reached the file");
  assert.equal((await cli(["destinations"])).status, 0, "the config still loads");
});

test("the textarea holds literal entity text double-escaped, so it survives one decode", async () => {
  configure(ART);
  const { status } = await publish(good("Entities", "heart: &lt;3 code, literal " + String.fromCharCode(38) + "amp; stays"), "press", "--commit");
  assert.equal(status, 0);
  const html = fs.readFileSync(path.join(root, "entities.html"), "utf8");
  // The & replacement is what this asserts: without it the page holds "&lt;3" raw
  // and the browser decodes it to "<3" the moment it parses the textarea.
  assert.ok(html.includes("&amp;lt;3"), "an authored &lt; arrives as &amp;lt; in the page");
  assert.ok(html.includes("&amp;amp; stays"), "an authored &amp; arrives as &amp;amp;");
});

test("setup creates the config file when there is none", async () => {
  const { status } = await cli(["setup", "press", "--type", "artifact"]);
  assert.equal(status, 0);
  assert.ok(fs.existsSync(path.join(home, ".config/playbook/config.yml")));
  assert.equal(fs.existsSync(path.join(home, ".config/playbook/config.yml.bak")), false, "nothing to back up yet");
  assert.equal((await cli(["destinations"])).status, 0);
});

test("setup emits values quoted, so a year stays a path and never a key", async () => {
  configure("destinations:\n  a:\n    type: gist\n");
  assert.equal((await cli(["setup", "blog", "--type", "folder", "--path", "2026"])).status, 0);
  const { status, out } = await cli(["destinations"]);
  assert.equal(status, 0, out);
  assert.ok(out.includes("blog"), "the numeric-looking path loads as a string");
});

test("setup writes a secret gist and refuses a public one", async () => {
  assert.equal((await cli(["setup", "g", "--type", "gist"])).status, 0);
  assert.ok(fs.readFileSync(path.join(home, ".config/playbook/config.yml"), "utf8").includes("public: false"));
  assert.match((await cli(["setup", "h", "--type", "gist", "--public"])).out, /never creates a public gist/);
});

test("an artifact publish refuses to overwrite a page it did not write", async () => {
  configure(ART);
  write(path.join(root, "restart-the-shop.html"), "someone else\"s page");
  const { status, out } = await publish(good(), "press", "--commit");
  assert.equal(status, 3);
  assert.match(out, /already there/);
  assert.equal(fs.readFileSync(path.join(root, "restart-the-shop.html"), "utf8"), "someone else\"s page");
});

test("an artifact publish never writes through a symlink at the target", async () => {
  configure(ART);
  const escape = path.join(root, "escape.html");
  fs.symlinkSync(escape, path.join(root, "restart-the-shop.html"));
  const { status } = await publish(good(), "press", "--commit");
  assert.equal(status, 3);
  assert.ok(!fs.existsSync(escape), "the link target was never written");
});

test("the second publish rewrites the recorded page, not a stale one", async () => {
  configure(ART);
  const f = write(path.join(root, "restart.md"), good());
  assert.equal((await cli(["publish", f, "--to", "press", "--commit"])).status, 0);
  await cli(["record", f, "--to", "press", "--id", "art-9", "--url", "https://art.test/art-9"]);
  fs.writeFileSync(f, good("Restart the shop") + String.fromCharCode(10) + "A new step." + String.fromCharCode(10));
  // the draft changed but the record has no hash an artifact can compare: the prepared
  // file must hold the new bytes, so the agent never saves stale HTML over the id.
  const again = await cli(["publish", f, "--to", "press", "--commit"]);
  assert.equal(again.status, 0);
  assert.ok(fs.readFileSync(path.join(root, "restart-the-shop.html"), "utf8").includes("A new step"), "the page was re-rendered");
});

test("record names the unknown destination and refuses hostile id shapes", async () => {
  configure(ART);
  const f = write(path.join(root, "restart.md"), good());
  assert.match((await cli(["record", f, "--to", "nope", "--id", "x", "--url", "https://art.test/x"])).out, /no destination "nope"/);
  assert.equal((await cli(["record", f, "--to", "press", "--id", "a" + String.fromCharCode(34) + "b", "--url", "https://art.test/x"])).status, 2);
  assert.equal((await cli(["record", f, "--to", "press", "--id", "art-1", "--url", "http://insecure.test/x"])).status, 2);
});
