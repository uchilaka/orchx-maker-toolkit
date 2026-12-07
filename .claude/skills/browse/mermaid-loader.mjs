// The pinned mermaid and the runtime that drives it (mermaid-runtime.js), for any page
// builder that draws diagrams: serve-md.mjs here, and /explain-diff's share.mjs, which
// inlines both into the pages it writes. One pin, so every page moves together.
import { readFileSync } from "node:fs";

// Pinned to an exact version and to that file's hash, so a page (a published
// /explain-diff page included) only ever runs the mermaid that was reviewed here. It is
// the single-file build, not the ESM one: the ESM entry imports dozens of chunks that
// an integrity attribute on the entry wouldn't cover.
// To bump: change the version, then set the hash from
//   curl -sL <MERMAID_URL> | openssl dgst -sha384 -binary | openssl base64 -A
// and run `mise run test:browse-e2e`, where a real browser enforces it.
export const MERMAID_URL = "https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.min.js";
export const MERMAID_INTEGRITY = "sha384-EOXBFmc3gx5mb+vn0vPvvGqACToJD24hhacX5Yx+8NUUQrHIle/Qi5Bg9o3zKwW2";

// The source of window.mermaidRuntime, to inline in a classic <script>.
export const MERMAID_RUNTIME = readFileSync(new URL("./mermaid-runtime.js", import.meta.url), "utf8");

// The <script> that fetches the pinned mermaid and hands it to `start`, the name of a
// global function taking mermaid. `attrs` goes on the tag (a marker, say). onload runs
// only when the file arrived and matched its hash, so a blocked or altered mermaid
// leaves the diagram source showing instead of running.
export function mermaidLoader(start, attrs = "") {
  return `<script async src="${MERMAID_URL}" integrity="${MERMAID_INTEGRITY}" crossorigin="anonymous"${attrs ? " " + attrs : ""} onload="${start}(window.mermaid)"></script>`;
}
