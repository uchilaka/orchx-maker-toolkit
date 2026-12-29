// Where playbooks live: which file a new one goes in, and which existing ones match.
import fs from 'node:fs';
import path from 'node:path';
import { expand, PlaybookError } from './config.mjs';
import { parse } from './document.mjs';

export const slug = (title) =>
  title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s-]/g, '').trim().replace(/[\s-]+/g, '-').slice(0, 80);

// Every generated file name goes through here: a title nothing would name a file with
// (no letters or digits after the slug strips the rest, as for non-Latin titles) fails
// loudly instead of quietly writing a hidden ".md" that later titles collide with.
export const fileName = (title) => {
  const s = slug(title);
  if (!s) throw new PlaybookError(`"${title}" has no letters or digits to name a file with`);
  return `${s}.md`;
};

// The checkout holding `cwd`, and the name of its main repo. A worktree's .git is a file
// pointing into the main repo, so its drafts are filed under that repo's name.
export function project(cwd) {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const git = path.join(dir, '.git');
    if (fs.existsSync(git)) {
      const link = fs.statSync(git).isFile()
        && fs.readFileSync(git, 'utf8').match(/^gitdir: (.+)\/\.git\/worktrees\/[^/]+\s*$/);
      return { repo: dir, name: path.basename(link ? link[1] : dir) };
    }
    if (dir === path.dirname(dir)) return null;
  }
}

export function draftPath(title, { scope, cwd, env, config }) {
  const p = scope === 'user' ? null : project(cwd);
  const folder = p
    ? config.project_drafts.replaceAll('{repo}', p.repo).replaceAll('{project}', p.name)
    : config.user_drafts;
  return path.join(expand(folder, env), fileName(title));
}

const list = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};
const isDir = (dir, entry) =>
  entry.isDirectory() || (entry.isSymbolicLink() && fs.statSync(path.join(dir, entry.name), { throwIfNoEntry: false })?.isDirectory());
const markdownIn = (dir) => list(dir).filter((e) => /\.md$/i.test(e.name) && !isDir(dir, e)).map((e) => path.join(dir, e.name));

function candidates({ cwd, env, config }) {
  const here = project(cwd);
  const files = [expand(config.user_drafts, env), ...config.search.map((d) => expand(d, env))].flatMap(markdownIn);
  const template = expand(config.project_drafts, env);
  if (!template.includes('{repo}') && template.includes('{project}')) {
    // TODO(LAR-858): split destructures two parts, so a second {project} is dropped from the
    // scan while draftPath's replaceAll files elsewhere — refuse multi-{project} templates.
    const [before, after] = template.split('{project}');
    for (const e of list(before)) if (isDir(before, e)) files.push(...markdownIn(path.join(before, e.name + after)));
  }
  const skills = [path.join(env.HOME, '.claude', 'skills')];
  if (here) {
    // TODO(LAR-855): deriving the drafts folder by faking a title; extract draftFolder().
    files.push(...markdownIn(draftPath('x', { cwd, env, config }).replace(/\/[^/]*$/, '')));
    files.push(...markdownIn(path.join(here.repo, 'docs', 'playbooks')));
    files.push(...markdownIn(path.join(here.repo, 'docs')).filter((f) => /playbook|runbook/i.test(path.basename(f))));
    skills.push(path.join(here.repo, '.claude', 'skills'));
  }
  for (const dir of skills) for (const e of list(dir)) if (isDir(dir, e)) files.push(path.join(dir, e.name, 'PLAYBOOK.md'));
  return [...new Set(files.filter((f) => fs.existsSync(f)).map((f) => fs.realpathSync(f)))];
}

// Playbooks holding at least half the words, best first. Words in the title count most.
export function find(words, context) {
  const terms = [...new Set(words.join(' ').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1))];
  return candidates(context).map((file) => {
    const text = fs.readFileSync(file, 'utf8');
    const title = parse(text).title ?? path.basename(file, '.md');
    const head = `${title} ${path.basename(file)}`.toLowerCase();
    const sections = (text.match(/^##+ .*$/gm) ?? []).join(' ').toLowerCase();
    const body = text.toLowerCase();
    const hits = terms.filter((t) => body.includes(t) || head.includes(t));
    const score = hits.reduce((n, t) => n + (head.includes(t) ? 5 : sections.includes(t) ? 2 : 1), 0);
    return { file, title, score, enough: hits.length > 0 && hits.length * 2 >= terms.length };
  }).filter((m) => m.enough).sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
}
