// Sends a playbook to a destination. Each one can say whether it's ready, read back what is
// published there now, and write a new version of it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { expand, PlaybookError } from './config.mjs';
import { parse } from './document.mjs';
import { fileName } from './library.mjs';
import { renderArtifact } from './html.mjs';
import * as notionPage from './notion.mjs';

const hash = (text) => createHash('sha256').update(text.trim()).digest('hex');
const withTemp = async (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playbook-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const KINDS = {
  gist: (d, { exec }) => {
    const gh = (...args) => {
      const r = exec('gh', args);
      if (!r.ok) throw new PlaybookError(`gh ${args[0]} ${args[1]} failed: ${r.err ?? ''}`.trim());
      return r.out;
    };
    const name = (doc) => fileName(doc.title);
    return {
      about: `${d.public ? 'public' : 'secret'} GitHub gist${d.public ? '' : ' (anyone with the link can read it)'}`,
      notReady: () => (exec('gh', ['auth', 'status']).ok ? null : 'gh is not signed in'),
      read: (last) => gh('gist', 'view', last.id, '--raw', '--filename', last.name),
      write: (doc, last) => withTemp((dir) => {
        const file = path.join(dir, last?.name ?? name(doc));
        fs.writeFileSync(file, doc.text);
        if (last) {
          gh('gist', 'edit', last.id, '--filename', last.name, file);
          return last;
        }
        const url = gh('gist', 'create', file, '--desc', doc.title, ...(d.public ? ['--public'] : [])).trim().split('\n').at(-1);
        return { id: url.split('/').at(-1), url, name: path.basename(file) };
      }),
    };
  },

  notion: (d, { env, notion, exportDiagrams }) => {
    // TODO(LAR-851): which token may be used is enforced by SKILL.md only; nothing stops a
    // caller from handing notion() a token no destination's token_env named.
    const api = () => notion(env[d.token_env]);
    return {
      about: 'Notion page, visible to whoever can see its parent page',
      notReady: () => (env[d.token_env] ? null : `${d.token_env} isn't set in this shell`),
      read: (last) => notionPage.read(api(), last.id),
      write: (doc, last) => withTemp(async (dir) => {
        const count = doc.fences.filter((f) => f.lang === 'mermaid').length;
        // Export from the exact bytes that were scanned, written out to the temp dir,
        // so nothing re-reads the source file and races a later edit of it.
        const copy = path.join(dir, path.basename(doc.file));
        fs.writeFileSync(copy, doc.text);
        const files = count ? exportDiagrams(copy, dir) : [];
        if (files.length !== count) throw new PlaybookError(`exported ${files.length} of ${count} diagrams`);
        const images = files.map((f) => ({ name: path.basename(f), bytes: fs.readFileSync(f) }));
        return notionPage.write(api(), { page: last, parent: d.parent, title: doc.title, text: doc.text, images });
      }),
    };
  },

  folder: (d, { env }) => {
    const target = (doc) => path.join(expand(d.path, env), fileName(doc.title));
    return {
      about: `file in ${d.path}; committing and deploying it stays with you`,
      notReady: () => null,
      // A file already there that this skill has no record of belongs to someone else.
      foreign: (doc) => fs.existsSync(target(doc)),
      read: (last) => fs.readFileSync(last.id, 'utf8'),
      write: (doc, last) => {
        // TODO(LAR-857): on update, last.id is trusted as-is — a hand-edited or synced
        // published.json sends writes anywhere the user can write. Re-check that it still
        // resolves under d.path before writing.
        const file = last?.id ?? target(doc);
        const matter = Object.entries({ title: doc.title, ...d.front_matter }).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const text = `---\n${matter.join('\n')}\n---\n\n${doc.body}`;
        // A first publish creates, never replaces: 'wx' opens with O_EXCL, so a symlink
        // (even a dangling one, which existsSync and the foreign check both miss) fails
        // instead of writing through it to wherever it points.
        if (!last) {
          try {
            fs.writeFileSync(file, text, { flag: 'wx' });
          } catch (e) {
            if (e.code !== 'EEXIST') throw e;
            throw new PlaybookError(`${file} is already there, perhaps as a link. Nothing published.`);
          }
        } else {
          // 'wx' only covers creation. An update must not write through a link planted
          // at the recorded path since — that's how "committing and deploying stays
          // with you" turns into overwriting whatever the link points at.
          if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
            throw new PlaybookError(`${file} is a link now. Nothing published through it.`);
          }
          fs.writeFileSync(file, text);
        }
        return { id: file, url: file };
      },
    };
  },

  manual: (d) => ({ about: `by hand at ${d.url}`, manual: true, notReady: () => null }),

  // The artifact store is reachable through the agent's artifact tool, not from this
  // CLI process. So the script prepares and the agent saves: prepare renders the
  // self-contained page and writes it under dir (default: beside the draft); the
  // printed call is pasteable (values arrive JSON-quoted), and `record` binds the id so
  // the next publish versions the same artifact instead of orphaning a second page.
  artifact: (d, { env }) => {
    const out = (doc) => path.join(expand(d.dir ?? path.dirname(doc.file), env), fileName(doc.title).replace(/\.md$/, '') + '.html');
    return {
      about: 'private OpenRouter artifact page (an agent with the artifact tool saves it)',
      recordable: true,
      kind: d.kind ?? 'doc',
      notReady: () => null,
      // The HTML beside the draft may be someone else's file, and dir may point
      // anywhere: the first publish creates with O_EXCL (a symlink, dangling
      // included, fails instead of writing through it); only a recorded page is
      // rewritten, and never through a link planted since — same guards folder uses.
      foreign: (doc) => fs.lstatSync(out(doc), { throwIfNoEntry: false }) !== undefined,
      prepare: (doc, last) => {
        const target = out(doc);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const html = renderArtifact(doc);
        if (last) {
          if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
            throw new PlaybookError(target + ' is a link now. Nothing prepared through it.');
          }
          fs.writeFileSync(target, html);
        } else {
          try {
            fs.writeFileSync(target, html, { flag: 'wx' });
          } catch (e) {
            if (e.code !== 'EEXIST') throw e;
            throw new PlaybookError(target + ' is already there, and this skill did not write it. Nothing prepared.');
          }
        }
        return target;
      },
    };
  },
};

// Binds an id the agent got back from the artifact tool to this draft + destination,
// so the next publish versions that page. Only recordable destinations take it;
// the record keeps the same shape as the others (id, url, at).
export function recordArtifact(file, dest, { id, url, env, print }) {
  if (!dest.recordable) throw new PlaybookError(`destination "${dest.name}" is written by this script itself; nothing to record`);
  if (!id || !url) throw new PlaybookError('record needs --id and --url, both from the artifact tool result');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !/^https:\/\/[^\s"'\\]+$/.test(url)) {
    throw new PlaybookError('--id is the single token and --url the https link exactly as the artifact tool returned them');
  }
  const key = `${dest.name}:${fs.realpathSync(file)}`;
  saveRecord(env, key, { id, url, at: new Date().toISOString() });
  print(`Recorded ${dest.name} page ${id}. A later publish to ${dest.name} versions it.`);
  return 0;
}

export function destinations(config, ctx) {
  const all = { ...config.destinations };
  // With nothing configured under that name, a signed-in gh is enough for a secret gist.
  if (!Object.values(all).some((d) => d.type === 'gist') && ctx.exec('gh', ['auth', 'status']).ok) all.gist ??= { type: 'gist' };
  return Object.entries(all).map(([name, d]) => ({ name, ...KINDS[d.type](d, ctx) }));
}

const recordFile = (env) => path.join(env.HOME, '.claude', 'state', 'playbook', 'published.json');
const loadRecords = (env) => {
  const file = recordFile(env);
  if (!fs.existsSync(file)) return {};
  let records;
  try {
    records = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new PlaybookError(`${file} isn't valid JSON. Without it, publishing could make a second copy, so fix or remove it first`);
  }
  // SKILL.md tells people to edit this file when a page is deleted, so a half-record
  // is a documented outcome: crash-proof it with a hint, don't wedge publish on a
  // misleading "was edited" or raw TypeError.
  for (const [key, r] of Object.entries(records)) {
    const missing = ['id', 'url', 'at'].filter((field) => !r?.[field]);
    if (missing.length) throw new PlaybookError(`${file}: the record "${key}" needs ${missing.join(', ')}; fix or remove it first`);
  }
  return records;
};
function saveRecord(env, key, record) {
  const file = recordFile(env);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // pid-unique: two publishes in flight must not clobber each other's tmp, and a
  // stale tmp left by a crash can't arrive with permissions writeFileSync would ignore.
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify({ ...loadRecords(env), [key]: record }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// Takes the already-read text: the scan and the publish must run on the same bytes, so
// this reads the file no further. Diagrams export from a copy of `text` (see KINDS.notion).
export async function publish(file, dest, { commit, overwrite, env, print, text }) {
  const doc = { ...parse(text), text, file };
  const key = `${dest.name}:${fs.realpathSync(file)}`;
  const last = loadRecords(env)[key];

  print(`"${doc.title}" → ${dest.name}: ${dest.about}`);
  if (dest.manual) {
    print('This destination has no API here. Open the rendered preview, copy the article, paste it into the editor above, then add each diagram as an image.');
    return 0;
  }
  print(last ? `Updates ${last.url}, last published ${last.at.slice(0, 10)}` : 'Creates a new one');
  const why = dest.notReady();
  if (why) throw new PlaybookError(why);
  if (!last && dest.foreign?.(doc)) {
    print('A file with that name is already there, and this skill did not write it. Nothing published.');
    return 3;
  }
  if (last && !overwrite && dest.read) {
    const now = hash(await dest.read(last));
    if (last.hash === undefined || now !== last.hash) {
      print(last.hash === undefined
        ? 'No hash was recorded for that copy, so it can\'t be proved unedited. Pass --overwrite to replace it, or remove the record to start fresh.'
        : 'The published copy was edited since then. Nothing published. Bring those edits into the draft, or pass --overwrite to replace them.');
      return 3;
    }
  }
  if (!commit) {
    print(dest.prepare ? 'Preview only. Pass --commit to prepare the page for saving.' : 'Preview only. Pass --commit to publish.');
    return 0;
  }
  if (dest.prepare) {
    const page = dest.prepare(doc, last);
    print('Prepared ' + page);
    // JSON.stringify keeps the printed call copy-pasteable whatever the title holds,
    // and a recorded id/url can't inject keys into the instruction the agent executes.
    const args = ['file: ' + JSON.stringify(page), 'name: ' + JSON.stringify(fileName(doc.title).replace(/\.md$/, '')), 'title: ' + JSON.stringify(doc.title), 'kind: ' + JSON.stringify(dest.kind)];
    if (last) args.push('artifact_id: ' + JSON.stringify(last.id) + '  (versions the recorded page)');
    print('Save it with the artifact tool: artifacts save { ' + args.join(', ') + ' }');
    print('Then record what comes back, so the next publish versions this page instead of orphaning it:');
    print('  playbook record "' + doc.file + '" --to ' + dest.name + ' --id <artifact-id> --url <returned-url>');
    if (last) print('Note: an artifact cannot be read back from here, so edits made outside this tool are not detected.');
    return 0;
  }
  const made = await dest.write(doc, last);
  // Record the live copy first: if the read-back or the state write then fails, the
  // next run updates this same copy instead of silently creating a second one. The
  // hash lands after; until it does, only --overwrite gets past the edited-since gate.
  const record = { id: made.id, url: made.url, name: made.name, at: new Date().toISOString() };
  saveRecord(env, key, record);
  saveRecord(env, key, { ...record, hash: hash(await dest.read(made)) });
  print(`Published: ${made.url}`);
  return 0;
}
