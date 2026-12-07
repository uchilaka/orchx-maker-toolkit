// The pinned mermaid and the runtime that drives it (mermaid-runtime.js), for any page
// builder that draws diagrams: serve-md.mjs here, and /explain-diff's share.mjs, which
// inlines both into the pages it writes. One pin, so every page moves together.
import { readFileSync } from "node:fs";

// Pinned like the Tailwind CDN.
// TODO(LAR-531): 11.4.1 is affected by 9 advisories (2 XSS); bump to >= 11.16.1 and
// pin it with an integrity check.
export const MERMAID_URL = "https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.esm.min.mjs";

// The source of window.mermaidRuntime, to inline in a classic <script>.
export const MERMAID_RUNTIME = readFileSync(new URL("./mermaid-runtime.js", import.meta.url), "utf8");

// The <script> that fetches the pinned mermaid and hands it to `start`, the name of a
// global function taking mermaid. `attrs` goes on the tag (a marker, say).
export function mermaidLoader(start, attrs = "") {
  return `<script type="module"${attrs ? " " + attrs : ""}>
import mermaid from "${MERMAID_URL}";
${start}(mermaid);
</script>`;
}
