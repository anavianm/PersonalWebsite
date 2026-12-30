// The quick guide to the stamp book. The server adds this script to the page until the user has closed the guide once.
(function () {
  var STEPS = [
    ['shelf', 'New: your stamp book', 'Every country you have been to has its own passport, ready on your shelf. You find it under <b class="gd-wide">Stamp book</b><b class="gd-small">Stamps</b> in the menu.'],
    ['page', 'Fill the pages', 'Open a book, turn to a page and tap anything in the drawer: stamps, tickets, planes, tape, doodles. Drag it, or use the blue arrows, to move it. The red corner turns and resizes it.'],
    ['photo', 'Use your own photos', 'Add a page and choose a photo, and it is printed like a real passport page. Under My photos you can also make instant photos and stickers.'],
    ['trip', 'From trip to book', 'Every flight you took shows its passport stamp. Give a trip a book of its own with “Add a trip” on the shelf, and the trip links to it. Your books are saved in your account.']
  ];
  var d = document.createElement('dialog'), at = 0;
  d.id = 'guide'; d.setAttribute('aria-labelledby', 'gd-t');
  d.innerHTML = '<style>#guide{box-sizing:border-box;width:min(440px,calc(100vw - 24px));max-height:calc(100dvh - 24px);overflow:auto;padding:0;border:0;border-radius:16px;background:#fbfaf6;color:#22304a;box-shadow:0 20px 60px #0007;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
    '#guide::backdrop{background:#0b1a2299}#guide img{display:block;width:100%;aspect-ratio:8/5;object-fit:cover;background:#235e5b}#guide .gd-b{padding:16px 20px 18px}#guide h2{margin:0 0 6px;font-size:21px;font-weight:700;line-height:1.25;outline:0}#guide p{margin:0;min-height:7.5em}' +
    '#guide .gd-r{display:flex;align-items:center;gap:8px;margin-top:14px}#guide .gd-n{flex:1;font-size:14px;color:#5b6470}#guide button{min-height:44px;padding:0 16px;border-radius:10px;border:1px solid #b9bfd0;background:#fff;color:#22304a;font:inherit;font-weight:600;line-height:1;cursor:pointer}#guide .gd-go{background:#c62f36;border-color:#c62f36;color:#fff}' +
    '.gd-small{display:none}@media(max-width:899px){.gd-small{display:inline}.gd-wide{display:none}}</style>' +
    '<img alt=""><div class="gd-b"><h2 id="gd-t" tabindex="-1"></h2><p></p><div class="gd-r"><span class="gd-n" aria-live="polite"></span><button type="button" class="gd-x"></button><button type="button" class="gd-go"></button></div></div>';
  var $ = function (s) { return d.querySelector(s); };
  function show(n) {
    at = n; var s = STEPS[n], last = n === STEPS.length - 1;
    $('img').src = '/stampbook/guide/' + s[0] + '.webp';
    $('h2').textContent = s[1]; $('p').innerHTML = s[2];
    $('.gd-n').textContent = n + 1 + ' of ' + STEPS.length;
    $('.gd-x').textContent = n ? 'Back' : 'Skip'; $('.gd-go').textContent = last ? 'Open it' : 'Next';
    $('h2').focus();
  }
  $('.gd-x').onclick = function () { if (at) show(at - 1); else d.close(); };
  $('.gd-go').onclick = function () { if (at < STEPS.length - 1) { show(at + 1); return; } d.close(); location.hash = 'stampbook'; };
  d.addEventListener('close', function () { fetch('/guide', { method: 'POST', keepalive: true }).catch(function () {}); d.remove(); });
  STEPS.slice(1).forEach(function (s) { new Image().src = '/stampbook/guide/' + s[0] + '.webp'; });
  document.body.appendChild(d); d.showModal(); show(0);
})();
