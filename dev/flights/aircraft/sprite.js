/* sprite.js: pixel-art side-view sprites of each plane, made in the browser from plane.js.
 *   PlaneSprite.get(typeName, airline) -> Promise<HTMLCanvasElement>   1x sprite, cached, never rejects
 *   PlaneSprite.make(typeName, liveryOrColor, opts) -> Promise<{canvas, w, h}>
 *     opts = {mpp: 0.25, K: 6, ncol: 8, flat: 1}
 * Style: orthographic side view, nose right, flat lighting, k-means palette from the full-resolution render,
 * each pixel = dominant palette colour of its K x K block (dark colours win at 1/3 coverage), solid outline,
 * 1 px top highlight. One shared offscreen WebGL renderer; requests are queued so one renders at a time.
 */
(function () {
  'use strict';
  var renderer = null, jobs = [], busy = false, cache = {}, badPre = {};

  function getRenderer() {
    if (!renderer) {
      renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: false, alpha: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(1);
      renderer.setClearColor(0, 0);
    }
    return renderer;
  }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function d2(a, b) { return (a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]) + (a[2] - b[2]) * (a[2] - b[2]); }
  function lum(p) { return 0.3 * p[0] + 0.59 * p[1] + 0.11 * p[2]; }

  async function render(type, livery, o) {
    var mpp = o.mpp, K = o.K, ncol = o.ncol, flat = o.flat;
    var plane = Plane.build(type, livery);
    try {
      await (Plane.ready ? Plane.ready() : wait(1200)); // logo textures load asynchronously
      var bb = new THREE.Box3().setFromObject(plane), c = bb.getCenter(new THREE.Vector3());
      var w = Math.ceil((bb.max.x - bb.min.x) / mpp) + 4, h = Math.ceil((bb.max.y - bb.min.y) / mpp) + 4, W = w * K, H = h * K;
      var r = getRenderer();
      r.setSize(W, H, false);
      var scene = new THREE.Scene();
      if (flat) { // flat colours: mostly ambient, a little top light so the belly reads one shade darker
        scene.add(new THREE.AmbientLight(0xffffff, 2.6 * flat));
        var kf = new THREE.DirectionalLight(0xffffff, 0.5 * (2 - flat)); kf.position.set(0, 1, 0.3); scene.add(kf);
      } else {
        scene.add(new THREE.HemisphereLight(0xffffff, 0x8a92a0, 1.6));
        var key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(-0.2, 1, 0.7); scene.add(key);
      }
      scene.add(plane);
      var hw = w * mpp / 2, hh = h * mpp / 2, cam = new THREE.OrthographicCamera(-hw, hw, hh, -hh, 0.1, 500);
      cam.position.set(c.x, c.y, 200); cam.lookAt(c.x, c.y, 0);
      r.render(scene, cam); await wait(0); r.render(scene, cam); // the first render uploads the textures
      var gl = r.getContext(), px = new Uint8Array(W * H * 4);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    } finally { Plane.dispose(plane); }

    var samp = [], i, j, x, y, s;
    for (i = 0; i < W * H; i += 7) if (px[i * 4 + 3] > 200) samp.push([px[i * 4], px[i * 4 + 1], px[i * 4 + 2]]);
    if (!samp.length) throw new Error('empty render');
    var cen = [samp[0]];
    while (cen.length < ncol) {
      var best = null, bd = -1;
      for (s = 0; s < samp.length; s += 3) { var p = samp[s], m = 1e9; cen.forEach(function (q) { m = Math.min(m, d2(p, q)); }); if (m > bd) { bd = m; best = p; } }
      cen.push(best.slice());
    }
    for (var it = 0; it < 12; it++) {
      var acc = cen.map(function () { return [0, 0, 0, 0]; });
      samp.forEach(function (p) { var k = 0, m = 1e9; cen.forEach(function (q, n) { var dd = d2(p, q); if (dd < m) { m = dd; k = n; } }); acc[k][0] += p[0]; acc[k][1] += p[1]; acc[k][2] += p[2]; acc[k][3]++; });
      cen = cen.map(function (q, n) { return acc[n][3] ? [acc[n][0] / acc[n][3], acc[n][1] / acc[n][3], acc[n][2] / acc[n][3]] : q; });
    }
    var dark = cen.map(function (q) { return lum(q) < 90; });
    var out = new Array(w * h).fill(-1);
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      var cnt = new Array(ncol).fill(0), cov = 0;
      for (j = 0; j < K; j++) for (i = 0; i < K; i++) {
        var o2 = (((h - 1 - y) * K + j) * W + x * K + i) * 4; if (px[o2 + 3] < 128) continue; cov++;
        var p2 = [px[o2], px[o2 + 1], px[o2 + 2]], k = 0, m2 = 1e9;
        cen.forEach(function (q, n) { var dd = d2(p2, q); if (dd < m2) { m2 = dd; k = n; } }); cnt[k]++;
      }
      if (cov < K * K * 0.4) continue;
      var bk = 0; cnt.forEach(function (v, n) { if (v > cnt[bk]) bk = n; });
      var dk = -1; cnt.forEach(function (v, n) { if (dark[n] && v >= K * K / 3 && (dk < 0 || v > cnt[dk])) dk = n; });
      out[y * w + x] = dk >= 0 ? dk : bk;
    }
    var OL = [28, 30, 44], col = out.map(function (k) { return k < 0 ? null : cen[k].map(Math.round); });
    var fin = col.slice();
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      var n = y * w + x;
      if (!col[n]) { if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(function (d) { var xx = x + d[0], yy = y + d[1]; return xx >= 0 && yy >= 0 && xx < w && yy < h && col[yy * w + xx]; })) fin[n] = OL; }
      else if (y > 0 && !col[n - w] && lum(col[n]) > 120) fin[n] = col[n].map(function (v) { return Math.min(255, v + 28); }); // top highlight
    }
    var oc = document.createElement('canvas'); oc.width = w; oc.height = h;
    var ctx = oc.getContext('2d'), img = ctx.createImageData(w, h);
    fin.forEach(function (p, n) { if (p) { img.data[n * 4] = p[0]; img.data[n * 4 + 1] = p[1]; img.data[n * 4 + 2] = p[2]; img.data[n * 4 + 3] = 255; } });
    ctx.putImageData(img, 0, 0);
    return { canvas: oc, w: w, h: h };
  }

  // one render at a time; an urgent job (the open panel) goes to the front of the line
  function pump() {
    if (busy || !jobs.length) return;
    var j = jobs.shift(); busy = true;
    Promise.resolve().then(j.run).then(j.ok, j.fail).then(function () { busy = false; pump(); });
  }

  function make(type, livery, opts, urgent) {
    var o = { mpp: 0.25, K: 6, ncol: 8, flat: 1 };
    for (var k in (opts || {})) if (opts[k] !== undefined) o[k] = opts[k];
    var j = { run: function () { return render(type, livery, o); } };
    var pr = new Promise(function (ok, fail) { j.ok = ok; j.fail = fail; });
    pr.job = j;
    if (urgent) jobs.unshift(j); else jobs.push(j);
    pump();
    return pr;
  }

  function blank() { var c = document.createElement('canvas'); c.width = c.height = 1; return c; }

  // urgent: render ahead of queued jobs; a pair already queued is moved to the front
  // sprites pre-rendered at build time (tools/bake_sprites.py): {"type|airline": "data:image/png;base64,..."}
  function baked(url) {
    return new Promise(function (ok) {
      var im = new Image();
      im.onload = function () { var c = document.createElement('canvas'); c.width = im.width; c.height = im.height; c.getContext('2d').drawImage(im, 0, 0); ok(c); };
      im.onerror = function () { ok(null); };
      im.src = url;
    });
  }

  function get(type, airline, urgent) {
    var key = type + '|' + airline, pre = !badPre[key] && window.SPRITE_CACHE && window.SPRITE_CACHE[key];
    if (!cache[key] && pre) {
      cache[key] = baked(pre).then(function (c) {
        if (c) return c;
        badPre[key] = 1; delete cache[key]; return get(type, airline, urgent); // bad image: render it instead
      });
      return cache[key];
    }
    if (!cache[key]) {
      var m = make(type, airline, null, urgent);
      cache[key] = m.then(function (r) { return r.canvas; }, function () { return blank(); });
      cache[key].job = m.job;
    } else if (urgent) {
      var i = jobs.indexOf(cache[key].job);
      if (i > 0) jobs.unshift(jobs.splice(i, 1)[0]);
    }
    return cache[key];
  }

  window.PlaneSprite = { get: get, make: make };
})();
