// Renders a playbook's markdown into one self-contained HTML page for an artifact.
// The markdown rides in a textarea (entity-escaped, so "</textarea>" inside the
// document can't close it early); marked renders it and mermaid upgrades the
// language-mermaid fences. Both libraries load from allowlisted CDNs, which the
// OpenRouter artifact store inlines at save time; opened offline the markdown text
// stays visible rather than a blank page, and a failed render leaves the fenced
// source, so a diagram can never silently vanish.

const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const HEAD = (title) => [
  '<!doctype html>',
  '<html lang="en">',
  '<head>',
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<title>' + esc(title) + '</title>',
  '<style>',
  '  body { margin: 0; color: #1f2328; background: #ffffff;',
  '    font: 16px/1.65 ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif; }',
  '  main { max-width: 46rem; margin: 0 auto; padding: 2.5rem 1.25rem 5rem; }',
  '  h1, h2, h3 { line-height: 1.25; margin: 2rem 0 .75rem; }',
  '  h1 { font-size: 1.7rem; margin-top: 0; }',
  '  h2 { font-size: 1.3rem; border-bottom: 1px solid #d1d9e0; padding-bottom: .3rem; }',
  '  a { color: #0969da; }',
  '  code { background: #f6f8fa; padding: .15em .35em; border-radius: 4px; font-size: .9em; }',
  '  pre > code { display: block; padding: 1rem; overflow-x: auto; }',
  '  table { border-collapse: collapse; display: block; overflow-x: auto; }',
  '  th, td { border: 1px solid #d1d9e0; padding: .35rem .6rem; }',
  '  blockquote { margin: 0; padding-left: 1rem; border-left: 3px solid #d1d9e0; color: #59636e; }',
  '  svg { max-width: 100%; height: auto; }',
  '  @media (prefers-color-scheme: dark) {',
  '    body { color: #f0f6fc; background: #0d1117; }',
  '    h2 { border-color: #3d444d; } a { color: #4493f8; }',
  '    code, pre > code { background: #151b23; }',
  '    th, td { border-color: #3d444d; } blockquote { border-color: #3d444d; color: #9198a1; }',
  '  }',
  '</style>',
  '<script src="https://cdnjs.cloudflare.com/ajax/libs/marked/12.0.2/marked.min.js" integrity="sha384-/TQbtLCAerC3jgaim+N78RZSDYV7ryeoBCVqTuzRrFec2akfBkHS7ACQ3PQhvMVi" crossorigin="anonymous"></script>',
  '<script src="https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.2.4/purify.min.js" integrity="sha384-eEu5CTj3qGvu9PdJuS+YlkNi7d2XxQROAFYOr59zgObtlcux1ae1Il3u7jvdCSWu" crossorigin="anonymous"></script>',
  // Same pin and hash as browse/mermaid-loader.mjs ("one pin, so every page moves
  // together"): preview and artifact must agree on how a diagram renders.
  '<script src="https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.min.js" integrity="sha384-EOXBFmc3gx5mb+vn0vPvvGqACToJD24hhacX5Yx+8NUUQrHIle/Qi5Bg9o3zKwW2" crossorigin="anonymous"></script>',
  '</head>',
].join('\n');

const SCRIPT = [
  '  const md = document.getElementById(\'source\').value;',
  '  const content = document.getElementById(\'content\');',
  '  if (typeof marked === \'undefined\' || typeof DOMPurify === \'undefined\') {',
  '    // Scripts blocked or untrusted: show the playbook as its markdown source.',
  '    const pre = document.createElement(\'pre\');',
  '    pre.textContent = md;',
  '    content.replaceChildren(pre);',
  '  } else {',
  '    // marked passes raw HTML and javascript: links through by default, and an',
  '    // artifact is a page that will be opened: sanitize the render, not just the',
  '    // textarea. With DOMPurify absent the source view above is the fallback.',
  '    content.innerHTML = DOMPurify.sanitize(marked.parse(md), { ADD_URI_SAFE: [], FORBID_TAGS: [\'style\'], FORBID_ATTR: [\'style\'] });',
  '    const blocks = [...document.querySelectorAll(\'pre > code.language-mermaid\')];',
  '    if (blocks.length && typeof mermaid !== \'undefined\') {',
  '      mermaid.initialize({ startOnLoad: false, theme: \'neutral\' });',
  '      let n = 0;',
  '      for (const code of blocks) {',
  '        const box = document.createElement(\'div\');',
  '        mermaid.render(\'diagram-\' + (++n), code.textContent)',
  '          .then((r) => { box.innerHTML = r.svg; code.closest(\'pre\').replaceWith(box); })',
  '          .catch(() => {});',
  '      }',
  '    }',
  '  }',
].join('\n');

export function renderArtifact({ title, body }) {
  return HEAD(title) + '\n<body>\n<main id="content"></main>\n' +
    '<textarea id="source" hidden>' + esc(body) + '</textarea>\n' +
    '<script>\n' + SCRIPT + '\n</script>\n</body>\n</html>\n';
}
