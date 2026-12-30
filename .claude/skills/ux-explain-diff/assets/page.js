// Inlined into every comparison page by lib/page.mjs. Without it (scripts blocked) the page
// shows both images, one above the other.
document.querySelectorAll('.cmp').forEach(function (c) {
  var stage = c.querySelector('.stage'), range = c.querySelector('[type=range]'), down = false;
  function set(v) { range.value = v; c.style.setProperty('--at', range.value + '%'); range.setAttribute('aria-valuetext', range.value + '%'); c.classList.toggle('at0', range.value === '0'); c.classList.toggle('at100', range.value === '100'); }
  function drag(e) { var r = stage.getBoundingClientRect(); set((e.clientX - r.left) / r.width * 100); }
  function view(v) { c.dataset.view = v; range.setAttribute('aria-label', v === 'overlay' ? 'Blend from ' + c.dataset.a + ' to ' + c.dataset.z : 'Divider: ' + c.dataset.a + ' on the left, ' + c.dataset.z + ' on the right'); }
  c.classList.add('on'); c.querySelectorAll('.ctl,.hint,.grip').forEach(function (e) { e.hidden = false; e.removeAttribute('hidden'); }); if (c.querySelector('img').getAttribute('height') < 120) c.classList.add('short'); view('slider'); set(50);
  range.addEventListener('input', function () { c.classList.add('used'); set(range.value); });
  c.querySelectorAll('[type=radio]').forEach(function (r) { r.checked = r.value === 'slider'; r.addEventListener('change', function () { view(r.value); }); });
  stage.addEventListener('pointerdown', function (e) { if (c.dataset.view !== 'slider') return; down = true; c.classList.add('used'); e.preventDefault(); range.focus({ preventScroll: true }); try { stage.setPointerCapture(e.pointerId); } catch (_) {} drag(e); });
  stage.addEventListener('pointermove', function (e) { if (down) drag(e); });
  ['pointerup', 'pointercancel'].forEach(function (n) { stage.addEventListener(n, function () { down = false; }); });
});
