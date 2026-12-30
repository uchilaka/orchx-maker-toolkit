#!/usr/bin/env python3
"""Export mermaid diagrams to PNG (or SVG) for destinations that can't render mermaid.

Usage:
  mermaid-export.py <file.mmd | file.md> [--out DIR] [--format png|svg]

A .mmd file becomes <stem>.png. A markdown file gives one <stem>-diagram-N.png per
```mermaid fence, numbered in document order. Output goes beside the source unless
--out is given. Prints one output path per line.

All-or-nothing: every diagram renders into a temp dir first and only moves into place
once all of them succeed, so a syntax error never leaves a partial set behind.

Rendering uses mermaid-cli via npx (its own version is pinned; its dependencies are
not) driving a local Chrome, so puppeteer never downloads its own browser. The browser
is MERMAID_CHROME if set, else Google Chrome's macOS path, else the first of
google-chrome, google-chrome-stable, chromium or chromium-browser on PATH.

Exit 0 on success, 1 when a markdown file has no mermaid fences, 2 on an error.

PNG, not JPEG: every export target accepts PNG, mermaid-cli writes it directly, and it
keeps text and thin lines crisp where JPEG compression blurs them. JPEG would need a
platform-specific converter (macOS `sips`) for a worse image. The background is forced
white so dark text stays readable in a destination's dark mode.

--format svg is for inlining into an HTML page that can't load mermaid itself, such as a
GitHub pull request artifact. The background is transparent; the line and text colors are
fixed, for a light panel. Labels are SVG text, never HTML, so one can't carry a form or an
image into the page. Each SVG's id comes from its file name, so several can share a page.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from fences import mermaid_blocks  # noqa: E402  (shared with check-artifact.py)

# TODO(LAR-462): this pins mermaid-cli only. Its mermaid and puppeteer dependencies
# float within their semver ranges; a lockfile would pin the whole tree.
MMDC = "@mermaid-js/mermaid-cli@11.17.1"
CHROME_PATHS = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
CHROME_NAMES = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]
# Seconds per diagram. The first run downloads mermaid-cli, so this is generous.
TIMEOUT = 180
# Label boxes are sized with the font measured here, and an inlined SVG is drawn with
# whatever the reader has, so SVG uses one that's everywhere rather than mermaid's own.
# The neutral theme's grays suit a page whose own colors aren't known here.
# `secure` lists the settings a diagram's own %%{init}%% can't change: mermaid's defaults,
# plus the two that would turn HTML labels back on.
SVG_CONFIG = {
    "theme": "neutral",
    "fontFamily": "Arial, Helvetica, sans-serif",
    "htmlLabels": False,
    "flowchart": {"htmlLabels": False},
    "secure": ["secure", "securityLevel", "startOnLoad", "maxTextSize", "suppressErrorRendering",
               "maxEdges", "htmlLabels", "flowchart"],
}


class ExportError(Exception):
    pass


def extract_blocks(markdown):
    return mermaid_blocks(markdown)


def find_chrome():
    if os.environ.get("MERMAID_CHROME"):
        return os.environ["MERMAID_CHROME"]
    for path in CHROME_PATHS:
        if os.path.exists(path):
            return path
    for name in CHROME_NAMES:
        found = shutil.which(name)
        if found:
            return found
    raise ExportError("no Chrome or Chromium found; set MERMAID_CHROME to a browser binary")


def svg_id_for(name):
    """The SVG's id: mermaid scopes its styles with it, so it must be a valid CSS name.

    The prefix is needed too: mermaid's sanitizer drops an id such as "title" that names a
    document property, and every style with it.
    """
    return "mermaid-" + re.sub(r"[^A-Za-z0-9_-]+", "-", os.path.splitext(name)[0])


def render(source, dest, workdir, svg_id=None):
    """Draw `source` to `dest`: a PNG, or an SVG with that id when `svg_id` is given."""
    config = os.path.join(workdir, "puppeteer.json")
    with open(config, "w") as f:
        json.dump({"executablePath": find_chrome()}, f)
    mmd = os.path.splitext(dest)[0] + ".mmd"
    with open(mmd, "w") as f:
        f.write(source)
    if svg_id:
        mermaid_config = os.path.join(workdir, "mermaid.json")
        with open(mermaid_config, "w") as f:
            json.dump(SVG_CONFIG, f)
        look = ["-b", "transparent", "-c", mermaid_config, "--svgId", svg_id]
    else:
        look = ["-s", "2", "-b", "white"]
    # Install scripts are off: the browser is a local one, so nothing needs a
    # postinstall, and an unpinned transitive dependency can't run code at install.
    env = {**os.environ, "PUPPETEER_SKIP_DOWNLOAD": "1", "npm_config_ignore_scripts": "true"}
    try:
        # cwd is the private work dir, not the caller's. npm reads the current project's
        # .npmrc and prefers a matching package in its node_modules, so a checkout being
        # processed could otherwise pick the registry, or the mermaid-cli that runs.
        subprocess.run(
            ["npx", "-y", MMDC, "-i", mmd, "-o", dest, *look, "-p", config, "-q"],
            check=True, env=env, cwd=workdir, capture_output=True, text=True, timeout=TIMEOUT,
        )
    except FileNotFoundError:
        raise ExportError("npx not found; install Node.js") from None
    except subprocess.TimeoutExpired:
        raise ExportError(f"mermaid-cli timed out after {TIMEOUT}s") from None
    except subprocess.CalledProcessError as e:
        raise ExportError(e.stderr.strip() or f"mermaid-cli exited {e.returncode}") from None


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("source")
    p.add_argument("--out")
    p.add_argument("--format", choices=["png", "svg"], default="png")
    args = p.parse_args(argv)

    src = os.path.abspath(args.source)
    stem, ext = os.path.splitext(os.path.basename(src))
    outdir = os.path.abspath(args.out) if args.out else os.path.dirname(src)
    try:
        with open(src) as f:
            text = f.read()
    except OSError as e:
        print(f"mermaid-export: {e}", file=sys.stderr)
        return 2

    if ext == ".mmd":
        jobs = [(text, f"{stem}.{args.format}")]
    else:
        blocks = extract_blocks(text)
        if not blocks:
            print(f"mermaid-export: no mermaid fences in {src}", file=sys.stderr)
            return 1
        jobs = [(b, f"{stem}-diagram-{i}.{args.format}") for i, b in enumerate(blocks, 1)]

    with tempfile.TemporaryDirectory() as work:
        rendered = []
        for i, (source, name) in enumerate(jobs):
            drawn = os.path.join(work, f"d{i}.{args.format}")
            try:
                render(source, drawn, work, svg_id=svg_id_for(name) if args.format == "svg" else None)
            except ExportError as e:
                print(f"mermaid-export: {name} failed to render:\n{e}", file=sys.stderr)
                return 2
            rendered.append((drawn, name))
        os.makedirs(outdir, exist_ok=True)
        outputs = []
        for drawn, name in rendered:
            dest = os.path.join(outdir, name)
            shutil.move(drawn, dest)
            outputs.append(dest)

    print("\n".join(outputs))
    return 0


if __name__ == "__main__":
    sys.exit(main())
