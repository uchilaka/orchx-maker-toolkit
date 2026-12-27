// The diagram runtime, shared by every page that draws mermaid: /browse inlines it
// into its page shell, and /explain-diff inlines it into each page it writes so a
// published page renders on its own. It is a plain script, not a module, so the tests
// can run it in a stub DOM; mermaid-loader.mjs holds the pinned mermaid it's handed.
// Keep it free of the closing script tag and of HTML comment marks, since it is always
// inlined inside a script (render.test.mjs checks).
//
// mermaidRuntime(mermaid, options) renders every <pre class="mermaid">, then redraws
// them whenever the page theme flips. Options, all set by the page:
//   isDark()   whether the page is dark right now
//   attribute  the <html> attribute the page's theme switch changes
//   media      optional MediaQueryList whose change also flips the theme (the OS
//              setting, for a page whose System choice leaves <html> untouched)
//   event      fired on window after every render, for anything that shows its own
//              copy of a diagram
//   label      names the page in the console when a diagram fails
//
// Mermaid overwrites each <pre> with its SVG, so the fence source is stashed first and
// restored before a redraw. Redraws run one at a time: mermaid.run is async, and two at
// once on the same nodes would race.
//
// mermaid.run renders every node, then rejects with the first node's error, so one bad
// fence fails the whole call while the good diagrams have still redrawn. draw logs that
// and announces the render anyway; it never rejects, so the queue never jams.
window.mermaidRuntime = function (mermaid, options) {
  var nodes = [].slice.call(document.querySelectorAll("pre.mermaid"));
  nodes.forEach(function (n) { n.dataset.mermaidSource = n.textContent; });
  var drawn = null;
  var queue = Promise.resolve();
  function announce() { window.dispatchEvent(new CustomEvent(options.event)); }
  function failed(err) { console.error(options.label + ": a mermaid diagram failed to render", err); announce(); }
  function draw() {
    var theme = options.isDark() ? "dark" : "default";
    if (theme === drawn) return;
    drawn = theme;
    try {
      mermaid.initialize({ startOnLoad: false, theme: theme });
      nodes.forEach(function (n) {
        n.removeAttribute("data-processed");
        n.textContent = n.dataset.mermaidSource;
      });
      return mermaid.run({ nodes: nodes }).then(announce, failed);
    } catch (err) {
      failed(err);
    }
  }
  function schedule() { queue = queue.then(draw); return queue; }
  new MutationObserver(schedule).observe(document.documentElement, { attributes: true, attributeFilter: [options.attribute] });
  if (options.media) options.media.addEventListener("change", schedule);
  return schedule();
};
