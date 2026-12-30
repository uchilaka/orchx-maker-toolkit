/* @ds-bundle: {"format":4,"namespace":"Maker","components":[{"name":"StatusLine"},{"name":"Meter"},{"name":"CommandSample"}]} */
(function () {
var React = window.React, h = React.createElement;
var TONE = { muted: 'mk-muted', good: 'mk-good', warn: 'mk-warn', bad: 'mk-bad', link: 'mk-link' };
var len = function (s) { return Array.from(s).length; };

// The same arithmetic as the toolkit's status line script, so a drawing can't disagree with it.
function meterSpans(m) {
  var cells = m.cells || 10, used = Math.min(Math.max(m.used || 0, 0), 100);
  var n = Math.min(Math.ceil(used / 100 * cells), used >= 100 ? cells : cells - 1);
  var heavy = function (a, b) { return Math.max(Math.min(n, b) - a, 0); };
  var part = function (a, b) {
    var k = heavy(a, b);
    return [{ text: '\u2501'.repeat(k), tone: m.tone }, { text: '\u2500'.repeat(b - a - k), tone: 'muted' }];
  };
  if (m.elapsed == null) return part(0, cells).filter(function (s) { return s.text; });
  var tick = Math.min(Math.max(Math.floor(m.elapsed / 100 * cells), 0), cells - 1);
  return part(0, tick).concat([{ text: n > tick ? '\u254b' : '\u2503' }], part(tick + 1, cells))
    .filter(function (s) { return s.text; });
}
// A span is a string, {text, tone}, {meter: {used, elapsed, tone}} or a list of those.
function flat(s) {
  if (typeof s === 'string') return [{ text: s }];
  if (Array.isArray(s)) return s.reduce(function (all, x) { return all.concat(flat(x)); }, []);
  if (s.meter) return meterSpans(s.meter);
  return [s];
}
function cut(spans, max) {
  var total = spans.reduce(function (n, s) { return n + len(s.text); }, 0);
  if (!max || total <= max) return spans;
  var out = [], left = max - 1;
  spans.forEach(function (s) {
    if (left <= 0) return;
    out.push({ text: Array.from(s.text).slice(0, left).join(''), tone: s.tone });
    left -= len(s.text);
  });
  return out.concat([{ text: '\u2026', tone: 'muted' }]);
}
function draw(spans) {
  return spans.map(function (s, i) { return h('span', { key: i, className: TONE[s.tone] }, s.text); });
}

function StatusLine(p) {
  var spans = [];
  (p.segments || []).forEach(function (s, i) {
    if (i) spans.push({ text: ' \u00b7 ', tone: 'muted' });
    spans = spans.concat(flat(s));
  });
  return h('div', { className: 'mk-term mk-line', style: p.style }, draw(cut(spans, p.columns ? p.columns - 4 : 0)));
}

function Meter(p) {
  var label = p.label || (p.used + '% used' + (p.elapsed == null ? '' : ', ' + p.elapsed + '% of the time gone'));
  return h('span', { className: 'mk-term', role: 'img', 'aria-label': label, style: p.style }, draw(meterSpans(p)));
}

function CommandSample(p) {
  var lines = p.lines || [], columns = p.columns || 80;
  return h('figure', { className: 'mk-sample', 'data-theme': p.theme, style: p.style },
    p.title && h('figcaption', null, p.title),
    h('div', { className: 'mk-scroll' },
      h('div', { className: 'mk-term', style: { minWidth: columns + 'ch', width: 'fit-content' } },
        lines.length > 0 && h('div', { className: 'mk-body' }, lines.map(function (line, i) {
          var l = typeof line === 'string' ? { text: line } : line;
          return h('div', { key: i, className: 'mk-line' },
            l.prompt && h('span', { className: 'mk-prompt', 'aria-hidden': 'true' }, (l.prompt === true ? '$' : l.prompt) + ' '),
            draw(l.spans ? flat(l.spans) : [{ text: l.text || '', tone: l.tone }]));
        })),
        p.status && h('div', { className: 'mk-status' }, h(StatusLine, { segments: p.status, columns: columns })))));
}

window.Maker = { StatusLine: StatusLine, Meter: Meter, CommandSample: CommandSample };
})();
