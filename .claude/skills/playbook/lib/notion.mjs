// Publishes a playbook as a Notion page. Text goes up as markdown. Notion's markdown has no
// way to name an uploaded image, so each diagram's place is held by a marker paragraph that
// is swapped for the image once the text is in.
import { PlaybookError } from './config.mjs';
import { parse } from './document.mjs';

const VERSION = '2026-12-01';
const MARKER = 'PLAYBOOKIMAGE';
// File links are signed and expire, so they stay out of errors and comparisons.
const unsign = (text) => text.replace(/(https:\/\/[^\s")?]+)\?[^\s")]*/g, '$1');

export function client(token, { fetch = globalThis.fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  return {
    async request(verb, url, body, file) {
      const headers = { Authorization: `Bearer ${token}`, 'Notion-Version': VERSION };
      let payload;
      if (file) {
        payload = new FormData();
        payload.append('file', new Blob([file.bytes], { type: 'image/png' }), file.name);
      } else if (body) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      for (let attempt = 1; ; attempt += 1) {
        const res = await fetch(`https://api.notion.com/v1${url}`, { method: verb, headers, body: payload });
        if (res.ok) return res.json();
        if (res.status !== 429 || attempt === 4) {
          const { message = '' } = await res.json().catch(() => ({}));
          throw new PlaybookError(`Notion answered ${res.status}: ${unsign(message).replaceAll(token, '…')}`);
        }
        await wait((Number(res.headers.get('retry-after')) || 1) * 1000);
      }
    },
  };
}

// The body as Notion's markdown: diagrams become a marker plus their source in a toggle.
export function toNotion(text) {
  const { body } = parse(text);
  const { lines, fences } = parse(body);
  const diagrams = fences.filter((f) => f.lang === 'mermaid');
  // Reverse order on purpose: every splice shifts the line indices after it, so
  // handling the later fences first keeps each earlier fence's f.start valid.
  diagrams.map((f, n) => ({ f, n })).reverse().forEach(({ f, n }) => {
    const source = lines.slice(f.start, f.end + 1);
    lines.splice(f.start, source.length, `${MARKER}${n}`, '', '<toggle>', 'Diagram source', '', ...source, '</toggle>');
  });
  // TODO(LAR-852): this rewrite runs on the joined text, so a fenced sample quoting
  // <details> as literal text is rewritten in the Notion copy while the file keeps it.
  return lines.join('\n')
    .replace(/<details>\s*<summary>(.*?)<\/summary>/g, '<toggle>\n$1')
    .replaceAll('</details>', '</toggle>');
}

export async function read(notion, page) {
  const got = await notion.request('GET', `/pages/${page}/markdown`);
  if (got.truncated || got.unknown_block_ids?.length) {
    throw new PlaybookError("the Notion page holds content that can't be read back in full, so it can't be compared or replaced safely");
  }
  return unsign(got.markdown);
}

async function placeImages(notion, parent, uploads) {
  let placed = 0;
  let cursor = null;
  const blocks = [];
  do {
    const page = await notion.request('GET', `/blocks/${parent}/children?page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ''}`);
    blocks.push(...page.results);
    cursor = page.next_cursor;
  } while (cursor);
  for (const b of blocks) {
    const text = (b[b.type]?.rich_text ?? []).map((t) => t.plain_text).join('').trim();
    // TODO(LAR-856): any line that is exactly the marker matches, including one an existing
    // document already had, and an out-of-range N pairs uploads[n] undefined. Scope markers
    // to blocks this publish wrote and bound the index.
    const marker = text.match(RegExp(`^${MARKER}(\\d+)$`));
    if (marker) {
      await notion.request('PATCH', `/blocks/${parent}/children`, {
        children: [{ type: 'image', image: { type: 'file_upload', file_upload: { id: uploads[marker[1]] } } }],
        position: { type: 'after_block', after_block: { id: b.id } },
      });
      await notion.request('DELETE', `/blocks/${b.id}`);
      placed += 1;
    } else if (b.has_children) placed += await placeImages(notion, b.id, uploads);
  }
  return placed;
}

// Uploads come first, so a failed one leaves an existing page as it was.
export async function write(notion, { page, parent, title, text, images }) {
  const uploads = [];
  for (const image of images) {
    const { id } = await notion.request('POST', '/file_uploads', { filename: image.name, content_type: 'image/png' });
    await notion.request('POST', `/file_uploads/${id}/send`, null, image);
    uploads.push(id);
  }
  const properties = { title: { title: [{ text: { content: title } }] } };
  let target = page;
  // TODO(LAR-853): the title lands before the body is proved safe — a later failure leaves an
  // existing page title-PATCHed. Revisit once the pagination arms have real-API contact.
  if (target) await notion.request('PATCH', `/pages/${target.id}`, { properties });
  else target = await notion.request('POST', '/pages', { parent: { page_id: parent }, properties });
  const made = { id: target.id, url: target.url };
  try {
    await notion.request('PATCH', `/pages/${made.id}/markdown`, {
      type: 'replace_content', replace_content: { new_str: toNotion(text) },
    });
    const placed = await placeImages(notion, made.id, uploads);
    if (placed !== uploads.length) throw new PlaybookError(`${placed} of ${uploads.length} diagrams were placed`);
  } catch (e) {
    throw new PlaybookError(`the page is incomplete (${e.message}). Check ${made.url}; an earlier version is in its page history`);
  }
  return made;
}
