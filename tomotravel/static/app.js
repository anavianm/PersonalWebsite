// "Get the app": shown where the site can be installed and is not already running as an app.
// Chrome and Edge hand over their own install window; iPhone and iPad have none, so there the button shows the steps.
(function () {
  var b = document.getElementById('tt-app'), ask = null;
  if (!b || navigator.standalone || matchMedia('(display-mode: standalone)').matches) return;
  var ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); ask = e; b.hidden = false; });
  addEventListener('appinstalled', function () { ask = null; b.hidden = true; });
  if (ios) b.hidden = false;
  b.onclick = function () {
    if (ask) { ask.prompt(); ask = null; b.hidden = true; return; } // the browser allows one use; it offers a new one on the next visit
    if (ios) steps();
  };
  function steps() {
    var d = document.createElement('dialog');
    d.id = 'getapp'; d.setAttribute('aria-labelledby', 'ga-t');
    d.innerHTML = '<style>#getapp{box-sizing:border-box;width:min(400px,calc(100vw - 24px));max-height:calc(100dvh - 24px);overflow:auto;padding:20px;border:0;border-radius:16px;background:#fbfaf6;color:#22304a;box-shadow:0 20px 60px #0007;font:16px/1.5 system-ui,-apple-system,sans-serif}' +
      '#getapp::backdrop{background:#0b1a2299}#getapp .ga-h{display:flex;align-items:center;gap:12px}#getapp img{width:52px;height:52px;border-radius:12px}#getapp h2{margin:0;font-size:20px;line-height:1.25;outline:0}' +
      '#getapp ol{margin:14px 0;padding-left:1.4em}#getapp li{margin:8px 0}#getapp svg{width:20px;height:20px;vertical-align:-4px}#getapp p{margin:0 0 14px;font-size:14px;color:#5b6470}' +
      '#getapp button{width:100%;min-height:46px;border:0;border-radius:10px;background:#c62f36;color:#fff;font:inherit;font-weight:600}</style>' +
      '<div class="ga-h"><img src="/static/icon-192.png" alt=""><h2 id="ga-t" tabindex="-1">Put tomotravel on your Home Screen</h2></div>' +
      '<ol><li>Tap the Share button <svg viewBox="0 0 20 20" fill="none" stroke="#257de0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 12.5V2M6.5 5 10 1.5 13.5 5M7 8H4v10h12V8h-3"/></svg> of your browser. It can be behind the ••• button.</li>' +
      '<li>Scroll down and choose <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>.</li></ol>' +
      '<p>Then open it from its new icon and log in there once. Your flights and stamp books are in your account, so everything is there. No “Add to Home Screen”? Open this page in Safari.</p><button type="button">OK</button>';
    d.querySelector('button').onclick = function () { d.close(); };
    d.addEventListener('close', function () { d.remove(); b.focus(); });
    document.body.appendChild(d); d.showModal(); d.querySelector('h2').focus();
  }
})();
