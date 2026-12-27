#!/usr/bin/env node
// Entry point for /playbook's commands. See lib/cli.mjs for what each one does.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../lib/cli.mjs';
import { PlaybookError } from '../lib/config.mjs';
import { client } from '../lib/notion.mjs';

const exec = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout ?? '', err: r.stderr ?? r.error?.message ?? '' };
};

// /check-mermaid-artifact owns the diagram export. It sits beside this skill in a checkout,
// or in the user's catalog when it was installed on its own.
function exportDiagrams(file, dir) {
  const skills = [path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'), path.join(os.homedir(), '.claude', 'skills')];
  const script = skills.map((s) => path.join(s, 'check-mermaid-artifact', 'scripts', 'mermaid-export.py')).find((f) => fs.existsSync(f));
  if (!script) throw new PlaybookError('this playbook has diagrams, and exporting them needs the check-mermaid-artifact skill');
  const r = exec('python3', [script, file, '--out', dir]);
  if (!r.ok) throw new PlaybookError(`the diagram export failed: ${r.err.trim()}`);
  // Markers are numbered by fence order and uploads are matched by array order, so the
  // listing is sorted by its "-diagram-N" suffix rather than trusted to arrive in order.
  const order = (f) => Number(path.basename(f).match(/-diagram-(\d+)\./)?.[1] ?? 0);
  return r.out.trim().split('\n').filter(Boolean).sort((a, b) => order(a) - order(b));
}

process.exitCode = await run(process.argv.slice(2), {
  env: process.env, cwd: process.cwd(), print: (line) => console.log(line), exec, exportDiagrams, notion: (token) => client(token),
});
