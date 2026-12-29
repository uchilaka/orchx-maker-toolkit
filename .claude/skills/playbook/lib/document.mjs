// Reads a playbook's markdown: title, body and code blocks, and what stops it from being
// published.

// Fences follow check-mermaid-artifact's rules (backticks or tildes, any indent, closed by
// a bare fence at least as long), so both count the same diagrams.
export function parse(text) {
  const lines = text.split(/\r?\n/);
  const fences = [];
  let title;
  let titleLine = -1;
  let heading;
  let open = null;
  lines.forEach((line, i) => {
    if (open) {
      if (RegExp(`^ *${open.char}{${open.size},}[ \\t]*$`).test(line)) {
        open.fence.end = i;
        open = null;
      } else open.fence.body.push(line);
      return;
    }
    const m = line.match(/^( *)(`{3,}|~{3,})(.*)$/);
    if (m && !(m[2][0] === '`' && m[3].includes('`'))) {
      const fence = { lang: m[3].trim().split(/\s+/)[0].toLowerCase(), body: [], start: i, end: lines.length - 1, heading };
      fences.push(fence);
      open = { char: m[2][0], size: m[2].length, fence };
      return;
    }
    const h = line.match(/^(#{1,6}) +(.+?)\s*$/);
    if (h && h[1].length === 1 && title === undefined) [title, titleLine] = [h[2], i];
    else if (h) heading = h[2];
  });
  const body = lines.filter((_, i) => i !== titleLine).join('\n').replace(/^\n+/, '');
  return { title, body, lines, fences };
}

const OCTET = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)';
// TODO(LAR-850): SKILL.md says leave hostnames out, but nothing here catches them;
// needs patterns that don't false-positive on ordinary URLs (.local, .ts.net, os.hostname()).
const PRIVATE = {
  'email address': /[\w.+-]+@[\w-]+\.[\w.-]+/,
  'home folder': /(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/]\w+/,
  'IP address': RegExp(`(?<!\\d\\.?)${OCTET}(?:\\.${OCTET}){3}(?!\\.?\\d)`),
  // No \b before the prefixes: `_` is a word character, so TOKEN_ghp_… would slip past one.
  token: /(?<![0-9A-Za-z-])(?:ntn_|secret_|pst_|sk-|ghp_|gh[ous]_|github_pat_|xox[abp]-)[\w-]{8,}|AKIA[0-9A-Z]{16}/,
  'private key': /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
};
// The labels the gate ships with. config.mjs refuses config entries that reuse one,
// so a copied config line can never replace a built-in and fail the gate open.
export const BUILTIN_LABELS = Object.keys(PRIVATE);
// Disguises for the same private detail: an @ encoded as an HTML entity or %40, and markdown
// backslash escapes (alice\@example.com, example\.com). Scanned in addition to the raw line,
// never instead of it, so a pattern anchored on the original text still sees it.
const flat = (line) => line
  .replace(/&#x0*40;|&#0*64;|%40/gi, '@')
  .replace(/\\([^\w\\])/g, '$1');
const SHELL = ['bash', 'sh', 'zsh', 'shell', 'console'];
const LABEL = /^\s*# where: \S.* \| who: \S.* \| secrets: \S.* \| does: \S/;

// Every reason not to publish, each with its line number. The matched text is never
// repeated, since it may be the secret.
export function problems(text, config) {
  const doc = parse(text);
  const found = [];
  if (!doc.title) found.push('no title: the file needs a "# Title" line');
  const patterns = { ...PRIVATE };
  for (const [label, pattern] of Object.entries(config.private)) patterns[label] = RegExp(pattern);
  doc.lines.forEach((line, i) => {
    const hidden = flat(line);
    for (const [label, pattern] of Object.entries(patterns)) {
      if (pattern.test(line) || (hidden !== line && pattern.test(hidden))) found.push(`line ${i + 1}: ${label}`);
    }
    if (line.includes('[CONFIRM')) found.push(`line ${i + 1}: an open [CONFIRM: …] question`);
  });
  if (config.shell_sample_label) {
    for (const f of doc.fences) {
      if (SHELL.includes(f.lang) && !LABEL.test(f.body[0] ?? '')) {
        found.push(`line ${f.start + 1}: this shell sample doesn't open with "# where: … | who: … | secrets: … | does: …"`);
      }
    }
  }
  return found;
}
