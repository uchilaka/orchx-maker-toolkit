// The registry of running /browse servers: one JSON file per server, named by
// its port, in ~/.claude/state/browse (BROWSE_STATE_DIR overrides it; the tests
// use that). Like a pidfile, an entry can outlive its server after a SIGKILL,
// so readers must check it's still live before trusting it.
import { mkdirSync, writeFileSync, renameSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

export function stateDir() {
  return process.env.BROWSE_STATE_DIR || join(homedir(), ".claude", "state", "browse");
}

export const entryFile = (port) => join(stateDir(), `${port}.json`);

// Who started the server. "shared" (the session-start autostart, or anything run
// outside Claude Code) is never stopped by a session's "done".
export function ownerFromEnv(env = process.env) {
  return env.BROWSE_OWNER || env.CLAUDE_CODE_SESSION_ID || "shared";
}

// Write to a temp file and rename, so a reader never sees half an entry.
// TODO(LAR-398): open the temp file with "wx" so a planted symlink isn't followed.
export function writeEntry(entry) {
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  const file = entryFile(entry.port);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(entry, null, 2) + "\n");
  renameSync(tmp, file);
}

export function readEntry(port) {
  try {
    return JSON.parse(readFileSync(entryFile(port), "utf8"));
  } catch {
    return null;
  }
}

// Remove the entry for <port> only if it still names <pid>: a server that
// exits late must not delete the entry of a newer server on the same port.
// An unreadable entry names no pid, so pid undefined removes one of those.
export function removeEntry(port, pid) {
  if (readEntry(port)?.pid !== pid) return;
  try {
    unlinkSync(entryFile(port));
  } catch {
    // already gone
  }
}

// A fingerprint of the server's code: the files serve-md.mjs loads, read from
// this folder. A running server reports the one it started with in /__health,
// and browse-ctl.mjs restarts a server whose fingerprint no longer matches the
// files on disk, since node never reloads a module it has already loaded.
// SERVER_FILES must name every local file serve-md.mjs imports or reads: one left
// out can change without the server ever being restarted.
// TODO(LAR-726): test that codeVersion() changes when each listed file does.
export const SERVER_FILES = ["serve-md.mjs", "registry.mjs", "mermaid-loader.mjs", "mermaid-runtime.js"];

export function codeVersion() {
  const dir = dirname(fileURLToPath(import.meta.url));
  const hash = createHash("sha256");
  for (const f of SERVER_FILES) hash.update(f + "\0").update(readFileSync(join(dir, f)));
  return hash.digest("hex").slice(0, 16);
}
