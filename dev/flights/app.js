/* Flights page: 3D globe, leg panel with procedural aircraft, Trips and Stats views.
 * Classic script. Needs THREE (r159), topojson, window.WORLD; window.Plane is optional.
 * Data is fetched at runtime from data.json (never inlined). */
(function () {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };
  var el = function (tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var fmt = function (n) { return Math.round(n).toLocaleString('en-US'); };
  var DEG = Math.PI / 180;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var fdate = function (d) { var p = d.split('-'); return +p[2] + ' ' + MONTHS[+p[1] - 1] + ' ' + p[0]; };
  var reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var isPhone = function () { return innerWidth < 900; };

  // Major cities: [name, lat, lon, tier]. Tier 1 shows from mid zoom, tier 2 close in.
  var CITIES = [
    ['London', 51.51, -0.13, 1], ['Paris', 48.86, 2.35, 1], ['Moscow', 55.76, 37.62, 1], ['Cairo', 30.04, 31.24, 1],
    ['Dubai', 25.2, 55.27, 1], ['Mumbai', 19.08, 72.88, 1], ['Delhi', 28.61, 77.21, 1], ['Beijing', 39.9, 116.4, 1],
    ['Shanghai', 31.23, 121.47, 1], ['Singapore', 1.35, 103.82, 1], ['Bangkok', 13.76, 100.5, 1], ['Sydney', -33.87, 151.21, 1],
    ['Los Angeles', 34.05, -118.24, 1], ['San Francisco', 37.77, -122.42, 1], ['Mexico City', 19.43, -99.13, 1],
    ['São Paulo', -23.55, -46.63, 1], ['Buenos Aires', -34.6, -58.38, 1], ['Lagos', 6.52, 3.38, 1], ['Johannesburg', -26.2, 28.05, 1],
    ['Istanbul', 41.01, 28.98, 1], ['Toronto', 43.65, -79.38, 1], ['Jakarta', -6.21, 106.85, 1], ['Manila', 14.6, 120.98, 1],
    ['Anchorage', 61.22, -149.9, 1], ['Lima', -12.05, -77.04, 1], ['Auckland', -36.85, 174.76, 1],
    ['Madrid', 40.42, -3.7, 2], ['Rome', 41.9, 12.5, 2], ['Berlin', 52.52, 13.4, 2], ['Vancouver', 49.28, -123.12, 2],
    ['Montreal', 45.5, -73.57, 2], ['Miami', 25.76, -80.19, 2], ['Houston', 29.76, -95.37, 2], ['Dallas', 32.78, -96.8, 2],
    ['Phoenix', 33.45, -112.07, 2], ['Portland', 45.52, -122.68, 2], ['Philadelphia', 39.95, -75.17, 2], ['Detroit', 42.33, -83.05, 2],
    ['Nagoya', 35.18, 136.91, 2], ['Busan', 35.18, 129.08, 2], ['Kyoto', 35.01, 135.77, 2], ['Hiroshima', 34.39, 132.46, 2],
    ['Sendai', 38.27, 140.87, 2], ['Okinawa', 26.21, 127.68, 2], ['Kaohsiung', 22.63, 120.3, 2], ['Guam', 13.44, 144.79, 2]
  ];

  var D, legs, airlines, colorOf = {}, slotOf = {};
  var F = { status: 'all', year: 'all', airline: 'all' };
  var hl = { hover: null, pinned: null };
  var view = 'globe', selArc = null, selLeg = null, flat = false;

  // ---------- theme ----------
  var themeMode = localStorage.getItem('flights-theme') || 'auto';
  var darkMQ = matchMedia('(prefers-color-scheme: dark)');
  function isDark() { return themeMode === 'dark' || (themeMode === 'auto' && darkMQ.matches); }
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', isDark() ? 'dark' : 'light');
    $('#theme-btn').setAttribute('aria-label', 'Theme: ' + themeMode);
    $('#theme-btn').textContent = themeMode === 'auto' ? '◐' : themeMode === 'dark' ? '☾' : '☀';
  }
  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  // the airline's livery from liveries.json when there is one, otherwise its chart colour
  function paintFor(airline) { return (Plane.livery && Plane.livery(airline)) || colorOf[airline]; }
  // the main colour of the airline's livery (liveries.json "brand"), if it has one
  function brandOf(airline) {
    var n = window.Plane && Plane.livery && Plane.livery(airline), r = n && window.LIVERIES && LIVERIES[n];
    return r && r.brand;
  }
  function recolor() {
    airlines.forEach(function (a) { colorOf[a] = slotOf[a] ? (brandOf(a) || css('--s' + slotOf[a])) : css('--other'); });
  }

  // ---------- data ----------
  function filtered() {
    return legs.filter(function (l) {
      return (F.status === 'all' || l.status === F.status) && (F.year === 'all' || l.date.slice(0, 4) === F.year) &&
        (F.airline === 'all' || l.airline === F.airline);
    });
  }
  function ap(c) { return D.airports[c]; }
  function vec(lat, lon, r) {
    var phi = (lon + 180) * DEG, la = lat * DEG;
    return new THREE.Vector3(-Math.cos(phi) * Math.cos(la) * r, Math.sin(la) * r, Math.sin(phi) * Math.cos(la) * r);
  }
  function apVec(c, r) { var a = ap(c); return vec(a.lat, a.lon, r || 1); }

  // routes: one per (unordered airport pair, airline)
  function routes(ls) {
    var m = {}, out = [];
    ls.forEach(function (l) {
      var pair = [l.from, l.to].sort(), k = pair.join('-') + '|' + l.airline;
      if (!m[k]) { m[k] = { key: k, a: pair[0], b: pair[1], airline: l.airline, legs: [] }; out.push(m[k]); }
      m[k].legs.push(l);
    });
    var perPair = {};
    out.forEach(function (r) {
      var p = r.a + '-' + r.b; r.lane = perPair[p] = (perPair[p] == null ? 0 : perPair[p] + 1);
      r.upcoming = r.legs.every(function (l) { return l.status === 'upcoming'; });
      r.miles = r.legs[0].miles;
    });
    return out;
  }

  // ---------- land texture (equirectangular canvas) ----------
  var land = topojson.feature(WORLD, WORLD.objects.countries);
  var borders = topojson.mesh(WORLD, WORLD.objects.countries, function (a, b) { return a !== b; });
  function drawWorld(ctx, W, H, opt) {
    opt = opt || {};
    var X = function (lon) { return (lon + 180) / 360 * W; }, Y = function (lat) { return (90 - lat) / 180 * H; };
    ctx.fillStyle = css('--ocean'); ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = css('--grat'); ctx.lineWidth = Math.max(1, W / 4096);
    ctx.beginPath();
    for (var lo = -180; lo <= 180; lo += 15) { ctx.moveTo(X(lo), 0); ctx.lineTo(X(lo), H); }
    for (var la = -75; la <= 75; la += 15) { ctx.moveTo(0, Y(la)); ctx.lineTo(W, Y(la)); }
    ctx.stroke();
    // unwrap each ring so antimeridian crossings stay continuous, then draw at -W, 0, +W
    function ringPath(ring, dx) {
      var prev = null, off = 0;
      ring.forEach(function (p, i) {
        var lon = p[0];
        if (prev != null) { if (lon + off - prev > 180) off -= 360; else if (lon + off - prev < -180) off += 360; }
        var x = X(lon + off) + dx, y = Y(p[1]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        prev = lon + off;
      });
      ctx.closePath();
    }
    ctx.fillStyle = css('--land');
    land.features.forEach(function (f) {
      var g = f.geometry; if (!g) return;
      var polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
      polys.forEach(function (poly) {
        [-W, 0, W].forEach(function (dx) {
          ctx.beginPath(); poly.forEach(function (r) { ringPath(r, dx); }); ctx.fill('evenodd');
        });
      });
    });
    ctx.strokeStyle = css('--border'); ctx.lineWidth = Math.max(0.6, W / 4096 * 1.2); ctx.lineJoin = 'round';
    ctx.beginPath();
    borders.coordinates.forEach(function (line) {
      line.forEach(function (p, i) {
        var x = X(p[0]), y = Y(p[1]);
        if (i === 0 || Math.abs(p[0] - line[i - 1][0]) > 180) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
    });
    ctx.stroke();
    if (pixel) posterize(ctx, W, H, ['--ocean', '--land', '--border', '--grat']);
  }
  // snap every texel to the nearest palette colour, so smoothed edges become hard pixel steps
  function posterize(ctx, W, H, vars) {
    var pal = vars.map(function (v) {
      // composite over the ocean, so translucent colours (graticule) match what was actually drawn
      var c = document.createElement('canvas').getContext('2d');
      c.fillStyle = css('--ocean'); c.fillRect(0, 0, 1, 1); c.fillStyle = css(v); c.fillRect(0, 0, 1, 1);
      return c.getImageData(0, 0, 1, 1).data;
    });
    var img = ctx.getImageData(0, 0, W, H), d = img.data;
    for (var i = 0; i < d.length; i += 4) {
      var best = 0, bd = 1e9;
      for (var k = 0; k < pal.length; k++) {
        var dr = d[i] - pal[k][0], dg = d[i + 1] - pal[k][1], db = d[i + 2] - pal[k][2], e = dr * dr + dg * dg + db * db;
        if (e < bd) { bd = e; best = k; }
      }
      d[i] = pal[best][0]; d[i + 1] = pal[best][1]; d[i + 2] = pal[best][2]; d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }

  // ---------- WebGL setup ----------
  var gl = $('#gl'), renderer = null;
  try {
    var probe = document.createElement('canvas');
    if (!(probe.getContext('webgl2') || probe.getContext('webgl'))) throw new Error('no webgl');
    if (/[?&]nogl\b/.test(location.search)) throw new Error('nogl');
    renderer = new THREE.WebGLRenderer({ canvas: gl, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    renderer.autoClear = false;
  } catch (e) { renderer = null; }

  var scene, camera, globe, globeTex, texCanvas, arcGroup, hitGroup, flyer = null;
  // pixel-art mode: WebGL renders at 1/PX resolution and the browser scales it up with hard pixel edges;
  // the globe texture is small, snapped to the map palette and sampled without smoothing
  var PX = 2, pixel = /[?&]pixel=1\b/.test(location.search) || localStorage.getItem('flights-pixel') === '1';
  var cam = { lat: 30, lon: -150, dist: 3.4 }, vel = { lat: 0, lon: 0 }, dirty = true, anim = null;
  var arcR = 0, arcObjs = [];

  function initGlobe() {
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.01, 100);
    globe = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), new THREE.MeshBasicMaterial());
    makeGlobeTex();
    scene.add(globe);
    arcGroup = new THREE.Group(); hitGroup = new THREE.Group(); scene.add(arcGroup); scene.add(hitGroup);
  }

  function makeGlobeTex() {
    var T = pixel ? 2048 : (isPhone() && renderer.capabilities.maxTextureSize < 8192) ? 2048 : 4096;
    if (globeTex) globeTex.dispose();
    texCanvas = document.createElement('canvas'); texCanvas.width = T; texCanvas.height = T / 2;
    drawWorld(texCanvas.getContext('2d'), T, T / 2);
    globeTex = new THREE.CanvasTexture(texCanvas);
    globeTex.colorSpace = THREE.SRGBColorSpace;
    if (pixel) { globeTex.magFilter = globeTex.minFilter = THREE.NearestFilter; globeTex.generateMipmaps = false; }
    else globeTex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    globe.material.map = globeTex; globe.material.needsUpdate = true;
  }
  function setPixel(on) {
    var changed = on !== pixel;
    pixel = on; localStorage.setItem('flights-pixel', on ? '1' : '0');
    document.body.classList.toggle('pixel', on);
    labels.forEach(function (L) { L.w = 0; }); // the pixel font changes label widths
    $('#z-pixel').setAttribute('aria-pressed', String(on));
    if (renderer) {
      renderer.setPixelRatio(on ? 1 / PX : Math.min(devicePixelRatio || 1, 2));
      renderer.setSize(innerWidth, innerHeight, false);
      if (globe && changed) { makeGlobeTex(); buildArcs(); }
    }
    if (flat) drawFlat();
    if (changed && D) {
      if (!panel.hidden && selLeg) { buildModel(selLeg); if (renderer) startFlyer(); }
      if (view === 'trips') renderTrips();
      if (view === 'stats') renderStats();
      if (view === 'hangar') renderHangar();
    if (view === 'hangar') renderHangar();
    }
    dirty = true;
  }
  function arcPoints(a, b, lane) {
    var va = apVec(a), vb = apVec(b), ang = va.angleTo(vb), h = (0.015 + 0.13 * ang) * (1 + 0.14 * lane), pts = [];
    var n = Math.max(16, Math.ceil(ang * 70));
    for (var i = 0; i <= n; i++) {
      var t = i / n, s = Math.sin(ang);
      var p = s < 1e-6 ? va.clone() : va.clone().multiplyScalar(Math.sin((1 - t) * ang) / s).add(vb.clone().multiplyScalar(Math.sin(t * ang) / s));
      pts.push(p.normalize().multiplyScalar(1 + h * Math.sin(Math.PI * t)));
    }
    return pts;
  }
  function tube(pts, r) { return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), pts.length * 2, r, 6, false); }

  function wantArcR() { return Math.max(0.00045, 0.0011 * (cam.dist - 1)) * (isPhone() ? 1.25 : 1) * (pixel ? PX * 0.9 : 1); }

  function buildArcs() {
    if (!renderer) return;
    arcObjs.forEach(function (o) { o.mesh.traverse(function (m) { if (m.geometry) m.geometry.dispose(); }); o.mat.dispose(); o.hit.geometry.dispose(); });
    arcGroup.clear(); hitGroup.clear(); arcObjs = [];
    arcR = wantArcR();
    var hitMat = new THREE.MeshBasicMaterial({ visible: false });
    routes(filtered()).forEach(function (r) {
      var pts = arcPoints(r.a, r.b, r.lane);
      var mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(colorOf[r.airline]), transparent: true, opacity: 1 });
      var mesh;
      if (r.upcoming) {
        mesh = new THREE.Group();
        var seg = 4;
        for (var i = 0; i + seg < pts.length; i += seg * 2) mesh.add(new THREE.Mesh(tube(pts.slice(i, i + seg + 1), arcR), mat));
      } else mesh = new THREE.Mesh(tube(pts, arcR), mat);
      var hit = new THREE.Mesh(tube(pts, arcR * 5 + 0.002), hitMat);
      hit.userData.route = r;
      arcGroup.add(mesh); hitGroup.add(hit);
      arcObjs.push({ route: r, mesh: mesh, mat: mat, hit: hit, pts: pts });
    });
    styleArcs();
  }
  function styleArcs() {
    var focus = hl.hover || hl.pinned;
    arcObjs.forEach(function (o) {
      var on = selArc ? o.route.key === selArc.key : (!focus || o.route.airline === focus);
      o.mat.opacity = on ? 1 : 0.16;
      o.mat.color.set(colorOf[o.route.airline]);
      o.mesh.renderOrder = on ? 2 : 1;
    });
    dirty = true;
  }

  // ---------- labels ----------
  var labelsEl = $('#labels'), labels = [];
  // when airport codes overlap, the one with the most departures (then most flights) keeps its code
  function apRank(ls) {
    var r = {};
    ls.forEach(function (l) { r[l.from] = (r[l.from] || 0) + 1001; r[l.to] = (r[l.to] || 0) + 1; });
    return r;
  }
  function boxHit(b, list) {
    return list.some(function (q) { return b[0] < q[2] && q[0] < b[2] && b[1] < q[3] && q[1] < b[3]; });
  }
  function buildLabels() {
    labelsEl.innerHTML = ''; labels = [];
    var rank = apRank(filtered());
    Object.keys(D.airports).sort(function (a, b) { return (rank[b] || 0) - (rank[a] || 0); }).forEach(function (c) {
      var e = el('div', 'lbl ap', '<span>' + c + '</span>'); e.title = D.airports[c].city;
      e.style.zIndex = 1000 - labels.length; // busier airports on top, so a quieter one's dot never covers their code
      labelsEl.appendChild(e);
      labels.push({ e: e, t: e.firstChild, v: apVec(c, 1.001), ap: true, show: !!rank[c] });
    });
    CITIES.forEach(function (c) {
      var e = el('div', 'lbl city', '<span>' + esc(c[0]) + '</span>');
      labelsEl.appendChild(e);
      labels.push({ e: e, v: vec(c[1], c[2], 1.001), tier: c[3] });
    });
  }
  function placeLabels() {
    var W = innerWidth, H = innerHeight, cp = camera.position, placed = [], texts = [];
    var tierMax = cam.dist < 1.9 ? 2 : cam.dist < 3.6 ? 1 : 0;
    // the panel's model slot is see-through (the plane renders on the globe canvas behind it), so the label
    // layer would show through: hide labels under the open panel (a label's text runs up to ~70px right of x)
    var pr = panel.hidden ? null : panel.getBoundingClientRect();
    labels.forEach(function (L) {
      var vis = L.ap ? L.show : L.tier <= tierMax;
      if (vis) vis = L.v.dot(cp) > 1.02;
      var x, y;
      if (vis) {
        var p = L.v.clone().project(camera);
        x = (p.x + 1) / 2 * W; y = (1 - p.y) / 2 * H;
        vis = x > -40 && x < W + 40 && y > -20 && y < H + 20;
        if (vis && pr) vis = !(x > pr.left - 70 && x < pr.right + 4 && y > pr.top - 10 && y < pr.bottom + 10);
      }
      if (vis && L.ap) {
        L.e.style.display = '';
        // box round the code's capital letters (the span sits 6px right, 8px up); hide the code, not the dot,
        // if a busier airport's code or dot is there
        var b = [x + 5, y - 6, x + 6 + (L.w || (L.w = L.t.offsetWidth)) + 1, y + 3], free = !boxHit(b, texts);
        if (free) texts.push(b);
        texts.push([x - 3, y - 3, x + 3, y + 3]);
        placed.push([x, y]);
        L.t.style.visibility = free ? '' : 'hidden';
      }
      if (vis && !L.ap) vis = !placed.some(function (q) { return Math.abs(q[0] - x) < 48 && Math.abs(q[1] - y) < 14; });
      L.e.style.display = vis ? '' : 'none';
      if (vis) L.e.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)';
    });
  }

  // ---------- camera ----------
  function viewOffset() {
    var W = innerWidth, H = innerHeight;
    if (!selLeg) { camera.clearViewOffset(); return; }
    if (isPhone()) camera.setViewOffset(W, H, 0, H * 0.34, W, H);
    else camera.setViewOffset(W, H, 195, 0, W, H);
  }
  function updateCamera() {
    cam.lat = Math.max(-80, Math.min(80, cam.lat));
    cam.dist = Math.max(1.12, Math.min(7, cam.dist));
    camera.position.copy(vec(cam.lat, cam.lon, cam.dist));
    camera.lookAt(0, 0, 0);
    camera.aspect = innerWidth / innerHeight;
    viewOffset();
    camera.updateProjectionMatrix();
    dirty = true;
  }
  function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function flyTo(lat, lon, dist) {
    var dl = ((lon - cam.lon + 540) % 360) - 180;
    if (reduceMotion) { cam.lat = lat; cam.lon = cam.lon + dl; cam.dist = dist; anim = null; updateCamera(); return; }
    anim = { t0: performance.now(), dur: 1100, from: { lat: cam.lat, lon: cam.lon, dist: cam.dist }, to: { lat: lat, lon: cam.lon + dl, dist: dist } };
    vel.lat = vel.lon = 0;
  }
  function latLonOf(v) { var n = v.clone().normalize(); return { lat: Math.asin(n.y) / DEG, lon: ((Math.atan2(n.z, -n.x) / DEG) - 180 + 540) % 360 - 180 }; }
  function aspectFix(d) { var a = innerWidth / innerHeight; return a < 1 ? d * Math.pow(1 / a, 0.75) : d; }
  function fit() {
    var cs = {}; filtered().forEach(function (l) { cs[l.from] = cs[l.to] = 1; });
    var vs = Object.keys(cs).map(function (c) { return apVec(c); });
    if (!vs.length) return;
    var m = new THREE.Vector3(); vs.forEach(function (v) { m.add(v); });
    if (m.length() < 1e-3) m.set(0, 1, 0);
    var maxA = 0; vs.forEach(function (v) { maxA = Math.max(maxA, v.angleTo(m)); });
    var c = latLonOf(m);
    flyTo(c.lat, c.lon, aspectFix(Math.min(4.6, 1.35 + maxA * 1.9)));
  }

  // ---------- pointer controls ----------
  var drag = null, pinch = null, pointers = {}, moved = 0, hoverRoute = null, mouse = null;
  var ray = new THREE.Raycaster();
  function pick(x, y) {
    if (!renderer || flat) return null;
    var nd = new THREE.Vector2(x / innerWidth * 2 - 1, -(y / innerHeight) * 2 + 1);
    ray.setFromCamera(nd, camera);
    var hits = ray.intersectObjects([globe].concat(hitGroup.children), false);
    // an arc hit counts if it is in front of the globe surface
    for (var i = 0; i < hits.length; i++) { if (hits[i].object === globe) break; return hits[i].object.userData.route; }
    // arcs above the far limb: also accept hits just past the globe hit for very low arcs
    return null;
  }
  function bindControls() {
    gl.addEventListener('pointerdown', function (e) {
      gl.setPointerCapture(e.pointerId);
      pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var ids = Object.keys(pointers);
      if (ids.length === 1) { drag = { x: e.clientX, y: e.clientY, t: performance.now() }; moved = 0; anim = null; vel.lat = vel.lon = 0; }
      if (ids.length === 2) { var a = pointers[ids[0]], b = pointers[ids[1]]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), dist: cam.dist }; drag = null; }
      gl.classList.add('dragging');
    });
    gl.addEventListener('pointermove', function (e) {
      if (pointers[e.pointerId]) pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var ids = Object.keys(pointers);
      if (pinch && ids.length === 2) {
        var a = pointers[ids[0]], b = pointers[ids[1]], d = Math.hypot(a.x - b.x, a.y - b.y);
        cam.dist = 1 + (pinch.dist - 1) * pinch.d / Math.max(d, 1); updateCamera(); moved += 10; return;
      }
      if (drag) {
        // degrees per pixel, scaled with altitude
        var dx = e.clientX - drag.x, dy = e.clientY - drag.y, k = (cam.dist - 1) * 0.1 * 900 / Math.max(innerHeight, 400);
        moved += Math.abs(dx) + Math.abs(dy);
        var dt = Math.max(1, performance.now() - drag.t);
        cam.lon -= dx * k; cam.lat += dy * k;
        vel.lon = -dx * k / dt * 16; vel.lat = dy * k / dt * 16;
        drag.x = e.clientX; drag.y = e.clientY; drag.t = performance.now();
        updateCamera(); hideTip(); return;
      }
      mouse = { x: e.clientX, y: e.clientY };
    });
    function up(e) {
      delete pointers[e.pointerId];
      if (Object.keys(pointers).length < 2) pinch = null;
      if (drag && moved < 6) { var r = pick(e.clientX, e.clientY); if (r) selectRoute(r); }
      if (performance.now() - (drag ? drag.t : 0) > 80) vel.lat = vel.lon = 0;
      drag = null; gl.classList.remove('dragging');
      if (Object.keys(pointers).length === 0) rescaleArcsSoon();
    }
    gl.addEventListener('pointerup', up);
    gl.addEventListener('pointercancel', up);
    gl.addEventListener('pointerleave', function () { mouse = null; hideTip(); setHover(null); });
    gl.addEventListener('wheel', function (e) {
      e.preventDefault(); anim = null;
      cam.dist = 1 + (cam.dist - 1) * Math.exp(e.deltaY * (e.deltaMode ? 0.05 : 0.0015));
      updateCamera(); rescaleArcsSoon();
    }, { passive: false });
  }
  var rescaleT = 0;
  function rescaleArcsSoon() {
    clearTimeout(rescaleT);
    rescaleT = setTimeout(function () { var w = wantArcR(); if (w / arcR > 1.3 || arcR / w > 1.3) { buildArcs(); if (selLeg) startFlyer(); } }, 120);
  }
  function zoomBy(f) { var d = 1 + (cam.dist - 1) * f; if (reduceMotion) { cam.dist = d; updateCamera(); } else flyTo(cam.lat, cam.lon, d); setTimeout(rescaleArcsSoon, reduceMotion ? 0 : 1150); }

  // ---------- tooltip ----------
  var tip = $('#tip');
  function showTip(x, y, html) {
    tip.innerHTML = html; tip.classList.add('on');
    var w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.min(innerWidth - w - 8, x + 14) + 'px';
    tip.style.top = (y + h + 20 > innerHeight ? y - h - 12 : y + 14) + 'px';
  }
  function hideTip() { tip.classList.remove('on'); }
  function routeTip(r) {
    var fl = r.legs.map(function (l) { return l.flight; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
    return '<b>' + r.a + ' ↔ ' + r.b + '</b><span class="mut">' + esc(ap(r.a).city) + ' · ' + esc(ap(r.b).city) + '</span><br>' +
      '<span class="sw" style="background:' + colorOf[r.airline] + '"></span> ' + esc(r.airline) + ': ' + esc(fl.join(', ')) +
      '<br>' + fmt(r.miles) + ' mi · ' + r.legs.length + (r.legs.length > 1 ? ' flights' : ' flight') + (r.upcoming ? ' · upcoming' : '');
  }
  function setHover(r) {
    if (r === hoverRoute) return;
    hoverRoute = r; gl.classList.toggle('pointer', !!r);
  }

  // ---------- pixel sprites (aircraft/sprite.js) ----------
  var spriteURL = {};
  // <img class="sprite"> for a leg's aircraft/airline; fills in (size and image) when the sprite resolves
  function spriteImg(type, airline, cls, urgent) {
    var im = el('img', cls || 'sprite'); im.alt = ''; im.decoding = 'async';
    if (!window.PlaneSprite) return im;
    PlaneSprite.get(type, airline, urgent).then(function (c) {
      var k = type + '|' + airline;
      im.width = c.width; im.height = c.height; im.style.setProperty('--w', c.width + 'px');
      im.src = spriteURL[k] || (spriteURL[k] = c.toDataURL());
    }).catch(function () {});
    return im;
  }

  // ---------- selection & panel ----------
  var panel = $('#panel'), lastFocus = null;
  function selectRoute(r, leg) {
    selArc = r;
    var ls = r.legs.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    selLeg = leg || ls.filter(function (l) { return l.status === 'flown'; }).pop() || ls[0];
    openPanel(ls);
    if (renderer) {
      styleArcs();
      var va = apVec(r.a), vb = apVec(r.b), mid = va.clone().add(vb), ang = va.angleTo(vb);
      if (mid.length() < 1e-3) mid = va.clone();
      var c = latLonOf(mid);
      flyTo(c.lat, c.lon, aspectFix(Math.max(1.45, Math.min(3.6, 1.3 + ang * 1.25))) * (isPhone() ? 1.05 : 1));
      setTimeout(rescaleArcsSoon, reduceMotion ? 0 : 1150);
      startFlyer();
    }
    if (flat) drawFlat();
  }
  function openPanel(ls) {
    if (panel.hidden) lastFocus = document.activeElement;
    panel.hidden = false; document.body.classList.add('panel-open');
    renderPanel(ls);
    $('#p-close').focus({ preventScroll: true });
    updateCamera();
  }
  function closePanel() {
    if (panel.hidden) return;
    panel.hidden = true; document.body.classList.remove('panel-open');
    selArc = null; selLeg = null; stopFlyer(); disposeModel();
    if (renderer) { styleArcs(); updateCamera(); }
    if (flat) drawFlat();
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }
  function kv(rows) { return '<dl class="kv">' + rows.filter(function (r) { return r[1] != null && r[1] !== ''; }).map(function (r) { return '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>'; }).join('') + '</dl>'; }
  function renderPanel(ls) {
    var l = selLeg, A = ap(l.from), B = ap(l.to), col = colorOf[l.airline];
    $('#p-title').textContent = l.flight + ' · ' + l.from + ' → ' + l.to;
    $('#p-sub').innerHTML = '<span class="sw" style="background:' + col + '"></span>' + esc(l.airline) + ' · ' + fdate(l.date) +
      ' <span class="badge' + (l.status === 'upcoming' ? ' up' : '') + '">' + l.status + '</span>';
    var pl = $('#p-legs'); pl.innerHTML = '';
    if (ls.length > 1) ls.forEach(function (x) {
      var b = el('button', null, esc(x.flight) + ' · ' + x.date.slice(0, 7));
      b.setAttribute('aria-current', x === l ? 'true' : 'false');
      b.onclick = function () { selLeg = x; renderPanel(ls); startFlyer(); };
      pl.appendChild(b);
    });
    var s = window.Plane ? Plane.spec(l.aircraft) : null;
    var mins = Math.round(l.miles / 500 * 60 + 30);
    var html = '<div class="route">' + esc(A.city) + ' → ' + esc(B.city) + '<small>' + l.from + ' → ' + l.to + '</small></div>' +
      '<h3>Leg</h3>' + kv([['Distance', fmt(l.miles) + ' mi · ' + fmt(l.miles * 1.609) + ' km'], ['Block time', 'est. ' + Math.floor(mins / 60) + 'h ' + String(mins % 60).padStart(2, '0') + 'm'],
        ['Date', fdate(l.date)], ['Status', l.status]]) +
      '<h3>Aircraft</h3><div class="route">' + esc(l.aircraft) + '</div>';
    if (s && s.name !== (window.Plane && Plane.GENERIC_NAME)) {
      html += kv([['Manufacturer', s.manufacturer && esc(s.manufacturer)], ['Model', s.model && esc(s.model)], ['First flight', s.first_flight],
        ['Length', s.length_m && s.length_m.toFixed(1) + ' m'], ['Wingspan', s.wingspan_m && s.wingspan_m.toFixed(1) + ' m'],
        ['Typical seats', s.typical_seats], ['Range', s.range_km && fmt(s.range_km) + ' km · ' + fmt(s.range_km / 1.609) + ' mi'],
        ['Engines', s.engines && esc(s.engines)], ['Cruise', s.cruise_mach && 'Mach ' + s.cruise_mach]]);
      if (s.note) html += '<p class="note">' + esc(s.note) + '</p>';
    } else html += '<p class="note">Aircraft type not known; a generic narrow-body is shown.</p>';
    $('#p-body').innerHTML = html;
    buildModel(l);
  }

  // ---------- aircraft model in the panel (same renderer, scissored) ----------
  var pScene = null, pCam = null, model = null, rot = { yaw: -0.6, pitch: 0.22, auto: true }, slot = $('#slot');
  function initPlaneScene() {
    pScene = new THREE.Scene();
    // same lighting as aircraft/preview.html
    pScene.add(new THREE.HemisphereLight(0xf4f7ff, 0x6a7280, 1.15));
    var d = new THREE.DirectionalLight(0xfff6ea, 2.6); d.position.set(-0.6, 1, 0.8); pScene.add(d);
    var d2 = new THREE.DirectionalLight(0xdfe8ff, 0.55); d2.position.set(0.8, -0.3, -0.6); pScene.add(d2);
    var d3 = new THREE.DirectionalLight(0xffffff, 1.1); d3.position.set(0.2, 0.5, -1); pScene.add(d3);
    pCam = new THREE.PerspectiveCamera(30, 1, 0.1, 1000);
    var sd = null;
    slot.addEventListener('pointerdown', function (e) { slot.setPointerCapture(e.pointerId); sd = { x: e.clientX, y: e.clientY }; rot.auto = false; });
    slot.addEventListener('pointermove', function (e) {
      if (!sd) return;
      rot.yaw += (e.clientX - sd.x) * 0.01; rot.pitch = Math.max(-1.2, Math.min(1.2, rot.pitch + (e.clientY - sd.y) * 0.01));
      sd = { x: e.clientX, y: e.clientY };
    });
    var end = function () { sd = null; setTimeout(function () { if (!sd) rot.auto = true; }, 2500); };
    slot.addEventListener('pointerup', end); slot.addEventListener('pointercancel', end);
  }
  function disposeModel() { if (model) { pScene.remove(model); Plane.dispose(model); model = null; } }
  function buildModel(l) {
    if (pixel) {
      // pixel mode: a sprite in a sky box instead of the 3D model
      disposeModel();
      slot.classList.remove('nogl');
      slot.setAttribute('aria-label', 'Pixel sprite: ' + l.aircraft);
      slot.innerHTML = '';
      var ps = el('div', 'p-sprite', '<div class="sky"></div>');
      var im = spriteImg(l.aircraft, l.airline, 'sprite', true);
      // biggest scale that fits ~88% of the panel, in steps of one device pixel so the art pixels stay even
      im.onload = function () {
        var dpr = Math.max(1, Math.round(window.devicePixelRatio || 1)), fit = ps.clientWidth * 0.88 / (im.width || 1);
        im.style.setProperty('--sprite-scale', Math.max(1, Math.min(4, Math.floor(fit * dpr) / dpr)));
      };
      ps.appendChild(im);
      slot.appendChild(ps);
      return;
    }
    slot.setAttribute('aria-label', '3D model: ' + l.aircraft + ', drag to rotate');
    if (!renderer || !window.Plane) { slot.classList.add('nogl'); slot.textContent = '3D model needs WebGL'; return; }
    slot.classList.remove('nogl'); slot.innerHTML = '<span class="hint">drag to rotate</span>';
    if (!pScene) initPlaneScene();
    disposeModel();
    model = Plane.build(l.aircraft, paintFor(l.airline));
    var r = model.userData.radius || 30;
    var c = model.userData.box ? model.userData.box.getCenter(new THREE.Vector3()) : new THREE.Vector3();
    model.children.forEach(function (m) { m.position.sub(c); });
    pScene.add(model);
    pCam.userData.r = r;
  }
  function renderPlane(now) {
    if (pixel || !model || panel.hidden) return;
    var sr = slot.getBoundingClientRect(), cr = $('#p-scroll').getBoundingClientRect();
    var top = Math.max(sr.top, cr.top), bot = Math.min(sr.bottom, cr.bottom);
    if (bot - top < 2 || sr.width < 2) return;
    if (rot.auto && !reduceMotion) rot.yaw += 0.0015;
    model.rotation.set(0, rot.yaw, 0);
    var r = pCam.userData.r, dist = r / Math.sin(15 * DEG) * 0.6;
    pCam.aspect = sr.width / sr.height;
    var dd = dist * Math.max(1, 1.35 / pCam.aspect);
    pCam.position.set(0, Math.sin(rot.pitch) * dd, Math.cos(rot.pitch) * dd);
    pCam.lookAt(0, 0, 0); pCam.updateProjectionMatrix();
    var H = innerHeight;
    // full slot viewport, scissored to the part inside the scroll area
    renderer.setViewport(sr.left, H - sr.bottom, sr.width, sr.height);
    renderer.setScissor(sr.left, H - bot, sr.width, bot - top);
    renderer.setScissorTest(true);
    renderer.setClearColor(new THREE.Color(css('--bg')), 1);
    renderer.clear();
    renderer.render(pScene, pCam);
    renderer.setScissorTest(false);
  }

  // ---------- small plane flying along the selected leg ----------
  var flyT0 = 0;
  var flyTok = 0;
  function stopFlyer() {
    flyTok++; // cancels a sprite flyer that is still loading
    if (!flyer) return;
    scene.remove(flyer.obj);
    if (flyer.sprite) { flyer.obj.material.map.dispose(); flyer.obj.material.dispose(); }
    else if (window.Plane) Plane.dispose(flyer.obj);
    flyer = null;
  }
  function startFlyer() {
    if (!renderer) return;
    stopFlyer();
    if (reduceMotion || !selLeg || (pixel ? !window.PlaneSprite : !window.Plane)) return;
    var o = arcObjs.filter(function (x) { return x.route === selArc || x.route.key === selArc.key; })[0];
    if (!o) return;
    var pts = o.pts.slice(); if (selLeg.from !== o.route.a) pts.reverse();
    if (pixel) {
      var tok = flyTok, lg = selLeg;
      PlaneSprite.get(lg.aircraft, lg.airline, true).then(function (c) {
        if (tok !== flyTok || !pixel) return;
        var tex = new THREE.CanvasTexture(c);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.magFilter = tex.minFilter = THREE.NearestFilter; tex.generateMipmaps = false;
        var sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, alphaTest: 0.5 }));
        scene.add(sp);
        flyer = { sprite: true, obj: sp, curve: new THREE.CatmullRomCurve3(pts), aspect: c.height / c.width, flipped: false };
        flyT0 = performance.now(); dirty = true;
      }).catch(function () {});
      return;
    }
    var g = Plane.build(selLeg.aircraft, paintFor(selLeg.airline));
    var holder = new THREE.Group(); holder.add(g);
    scene.add(holder);
    flyer = { obj: holder, inner: g, curve: new THREE.CatmullRomCurve3(pts), len: g.userData.box ? g.userData.box.getSize(new THREE.Vector3()).x : 40 };
    flyT0 = performance.now();
  }
  var sA = new THREE.Vector3(), sB = new THREE.Vector3();
  // the sprite flyer keeps its on-screen length equal to the 3D flyer's (0.022 * (dist - 1) world units), turns in screen
  // space to the route's heading and mirrors when heading left, so it is never upside down
  function moveSpriteFlyer(p, up) {
    var sp = flyer.obj, len = 0.022 * (cam.dist - 1), W = innerWidth, H = innerHeight;
    sp.position.copy(p).add(up.clone().multiplyScalar(arcR * 2));
    sp.scale.set(len, len * flyer.aspect, 1);
    camera.updateMatrixWorld();
    sA.copy(p).project(camera); sB.copy(p).add(xA.clone().multiplyScalar(0.01)).project(camera);
    var dx = (sB.x - sA.x) * W / 2, dy = (sB.y - sA.y) * H / 2, th = Math.atan2(dy, dx), left = Math.abs(th) > Math.PI / 2;
    sp.material.rotation = left ? th + (th > 0 ? -Math.PI : Math.PI) : th;
    if (left !== flyer.flipped) {
      var t = sp.material.map; t.repeat.x = left ? -1 : 1; t.offset.x = left ? 1 : 0; flyer.flipped = left;
    }
  }
  var xA = new THREE.Vector3(), yA = new THREE.Vector3(), zA = new THREE.Vector3(), mtx = new THREE.Matrix4();
  function moveFlyer(now) {
    if (!flyer) return;
    var period = 3200 + flyer.curve.getLength() * 1800, t = Math.max(0, now - flyT0) % (period + 900) / period; // rAF's timestamp can precede flyT0 by a frame
    if (t > 1) { flyer.obj.visible = false; return; }
    flyer.obj.visible = true;
    var p = flyer.curve.getPointAt(t);
    xA.copy(flyer.curve.getTangentAt(t)).normalize();
    yA.copy(p).normalize(); yA.sub(xA.clone().multiplyScalar(yA.dot(xA))).normalize();
    zA.crossVectors(xA, yA);
    mtx.makeBasis(xA, yA, zA);
    if (flyer.sprite) { moveSpriteFlyer(p, yA); return; }
    flyer.obj.position.copy(p).add(yA.clone().multiplyScalar(arcR * 2));
    flyer.obj.quaternion.setFromRotationMatrix(mtx);
    flyer.obj.scale.setScalar(0.022 * (cam.dist - 1) / flyer.len);
    dirty = true;
  }

  // ---------- render loop ----------
  var lastLabels = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    if (view !== 'globe' && panel.hidden) return;
    if (anim) {
      var t = Math.min(1, (now - anim.t0) / anim.dur), k = ease(t);
      ['lat', 'lon', 'dist'].forEach(function (p) { cam[p] = anim.from[p] + (anim.to[p] - anim.from[p]) * k; });
      updateCamera(); if (t >= 1) anim = null;
    } else if (!drag && (Math.abs(vel.lat) > 1e-3 || Math.abs(vel.lon) > 1e-3)) {
      cam.lat += vel.lat; cam.lon += vel.lon; vel.lat *= 0.92; vel.lon *= 0.92; updateCamera();
    }
    moveFlyer(now);
    if (mouse && !drag && renderer && !flat) {
      var r = pick(mouse.x, mouse.y); setHover(r);
      if (r) showTip(mouse.x, mouse.y, routeTip(r)); else hideTip();
      mouse = null;
    }
    var planeOn = model && !panel.hidden;
    if (!dirty && !planeOn) return;
    renderer.setViewport(0, 0, innerWidth, innerHeight);
    renderer.setClearColor(0x000000, 0); renderer.clear();
    if (!flat && view === 'globe') renderer.render(scene, camera);
    if (planeOn) renderPlane(now);
    if (dirty && !flat && view === 'globe') placeLabels();
    dirty = false;
  }

  // ---------- flat 2D map (fallback and Flat button) ----------
  var flatC = $('#flat'), flatRoutes = [];
  function flatProj() {
    var W = innerWidth, top = isPhone() ? 60 : 56, bottom = isPhone() ? 60 : 0, H = innerHeight - top - bottom;
    // crop latitudes to 75N..55S and center on the Pacific (lon 180) since the routes span it
    var w = Math.min(W, H / 130 * 360 * 1.0), h = w / 360 * 130;
    var x0 = (W - w) / 2, y0 = top + (H - h) / 2, c0 = -30; // map left edge = lon -30 shifted (Pacific centered)
    return { W: W, Hs: innerHeight, x0: x0, y0: y0, w: w, h: h,
      P: function (lat, lon) { var L = ((lon - c0) % 360 + 360) % 360; return [x0 + L / 360 * w, y0 + (75 - lat) / 130 * h]; }, c0: c0 };
  }
  function drawFlat() {
    var dpr = Math.min(devicePixelRatio || 1, 2), pr = flatProj();
    flatC.width = innerWidth * dpr; flatC.height = innerHeight * dpr;
    var out = flatC.getContext('2d'), ctx = out, low = null;
    // pixel mode: map and routes go to a 1/PX canvas that is scaled up without smoothing; labels stay sharp
    if (pixel) { low = document.createElement('canvas'); low.width = Math.ceil(innerWidth / PX); low.height = Math.ceil(innerHeight / PX); ctx = low.getContext('2d'); }
    var k = pixel ? 1 / PX : dpr;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.fillStyle = css('--bg'); ctx.fillRect(0, 0, innerWidth, innerHeight);
    // world texture: draw equirect then crop/shift (lon -180 at x=0 of the source)
    var T = 2048, src = document.createElement('canvas'); src.width = T; src.height = T / 2;
    drawWorld(src.getContext('2d'), T, T / 2);
    var sy = (90 - 75) / 180 * (T / 2), sh = 130 / 180 * (T / 2), sx = (pr.c0 + 180) / 360 * T;
    ctx.save(); ctx.beginPath(); ctx.rect(pr.x0, pr.y0, pr.w, pr.h); ctx.clip();
    ctx.drawImage(src, sx, sy, T - sx, sh, pr.x0, pr.y0, (T - sx) / T * pr.w, pr.h);
    ctx.drawImage(src, 0, sy, sx, sh, pr.x0 + (T - sx) / T * pr.w, pr.y0, sx / T * pr.w, pr.h);
    ctx.restore();
    flatRoutes = [];
    var focus = hl.hover || hl.pinned;
    routes(filtered()).forEach(function (r) {
      var pts = arcPathLL(r.a, r.b).map(function (q) { return pr.P(q[0], q[1]); });
      var on = selArc ? selArc.key === r.key : (!focus || r.airline === focus);
      ctx.strokeStyle = colorOf[r.airline]; ctx.globalAlpha = on ? 1 : 0.18; ctx.lineWidth = pixel ? PX : 2;
      ctx.setLineDash(r.upcoming ? (pixel ? [4 * PX, 3 * PX] : [6, 5]) : []);
      ctx.beginPath();
      pts.forEach(function (p, i) { if (i === 0 || Math.abs(p[0] - pts[i - 1][0]) > pr.w / 2) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
      ctx.stroke(); ctx.globalAlpha = 1; ctx.setLineDash([]);
      flatRoutes.push({ r: r, pts: pts });
    });
    if (pixel) {
      out.setTransform(1, 0, 0, 1, 0, 0); out.imageSmoothingEnabled = false;
      out.drawImage(low, 0, 0, low.width * PX * dpr, low.height * PX * dpr);
      ctx = out; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    var rank = apRank(filtered()), texts = [];
    ctx.font = '700 11px ' + css('--font'); ctx.textBaseline = 'middle';
    var codes = Object.keys(rank).sort(function (a, b) { return rank[b] - rank[a]; });
    // all dots first, then codes, so no dot covers a code
    codes.forEach(function (c) {
      var p = pr.P(ap(c).lat, ap(c).lon);
      ctx.fillStyle = css('--text'); ctx.beginPath();
      if (pixel) ctx.rect(Math.round(p[0] / PX - 1) * PX, Math.round(p[1] / PX - 1) * PX, 2 * PX, 2 * PX); else ctx.arc(p[0], p[1], 2.5, 0, 7);
      ctx.fill();
    });
    codes.forEach(function (c) {
      var p = pr.P(ap(c).lat, ap(c).lon);
      var b = [p[0] + 4, p[1] - 11, p[0] + 6 + ctx.measureText(c).width, p[1] - 3];
      if (boxHit(b, texts)) return;
      texts.push(b);
      ctx.lineWidth = 3; ctx.strokeStyle = css('--bg'); ctx.strokeText(c, p[0] + 5, p[1] - 7); ctx.fillText(c, p[0] + 5, p[1] - 7);
    });
  }
  function arcPathLL(a, b) {
    var A = ap(a), B = ap(b), out = [], n = 48;
    var p1 = A.lat * DEG, l1 = A.lon * DEG, p2 = B.lat * DEG, l2 = B.lon * DEG;
    var d = 2 * Math.asin(Math.sqrt(Math.pow(Math.sin((p2 - p1) / 2), 2) + Math.cos(p1) * Math.cos(p2) * Math.pow(Math.sin((l2 - l1) / 2), 2)));
    for (var i = 0; i <= n; i++) {
      var f = i / n, s = Math.sin(d) || 1, a1 = Math.sin((1 - f) * d) / s, b1 = Math.sin(f * d) / s;
      var x = a1 * Math.cos(p1) * Math.cos(l1) + b1 * Math.cos(p2) * Math.cos(l2), y = a1 * Math.cos(p1) * Math.sin(l1) + b1 * Math.cos(p2) * Math.sin(l2), z = a1 * Math.sin(p1) + b1 * Math.sin(p2);
      out.push([Math.atan2(z, Math.hypot(x, y)) / DEG, Math.atan2(y, x) / DEG]);
    }
    return out;
  }
  function flatPick(x, y) {
    var best = null, bd = 9;
    flatRoutes.forEach(function (fr) {
      for (var i = 1; i < fr.pts.length; i++) {
        var a = fr.pts[i - 1], b = fr.pts[i], dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy || 1;
        var t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L)), d = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
        if (d < bd) { bd = d; best = fr.r; }
      }
    });
    return best;
  }
  function setFlat(on) {
    flat = on; document.body.classList.toggle('flat', on); flatC.hidden = !on;
    $('#z-flat').setAttribute('aria-pressed', String(on)); $('#z-flat').textContent = on ? '3D' : 'Flat';
    ['#z-in', '#z-out', '#z-fit'].forEach(function (s) { $(s).hidden = on; });
    if (!renderer) $('#z-flat').hidden = true;
    if (on) drawFlat();
    dirty = true;
  }
  flatC.addEventListener('click', function (e) { var r = flatPick(e.clientX, e.clientY); if (r) selectRoute(r); });
  flatC.addEventListener('mousemove', function (e) {
    var r = flatPick(e.clientX, e.clientY); flatC.style.cursor = r ? 'pointer' : '';
    if (r) showTip(e.clientX, e.clientY, routeTip(r)); else hideTip();
  });
  flatC.addEventListener('mouseleave', hideTip);

  // ---------- HUD, legend, filters ----------
  function totals() {
    var ls = filtered(), mi = 0, aps = {};
    ls.forEach(function (l) { mi += l.miles; aps[l.from] = aps[l.to] = 1; });
    $('#totals').innerHTML = '<b>' + fmt(mi) + ' mi</b><small>' + ls.length + ' flights · ' + Object.keys(aps).length + ' airports</small>';
  }
  function legendItems() {
    var shown = {}; filtered().forEach(function (l) { shown[l.airline] = 1; });
    var items = [], other = false;
    airlines.forEach(function (a) { if (!shown[a]) return; if (slotOf[a]) items.push(a); else other = true; });
    return { items: items, other: other };
  }
  function buildLegend() {
    var li = legendItems();
    ['#legend', '#legend-phone'].forEach(function (s) {
      var box = $(s); box.innerHTML = '';
      li.items.forEach(function (a) {
        var c = el('button', 'chip', '<i style="background:' + colorOf[a] + '"></i>' + esc(a));
        c.setAttribute('aria-pressed', String(hl.pinned === a));
        if ((hl.hover || hl.pinned) && (hl.hover || hl.pinned) !== a) c.classList.add('dim');
        c.onmouseenter = function () { hl.hover = a; legendChanged(); };
        c.onmouseleave = function () { hl.hover = null; legendChanged(); };
        c.onclick = function () { hl.pinned = hl.pinned === a ? null : a; legendChanged(); };
        box.appendChild(c);
      });
      if (li.other) box.appendChild(el('span', 'chip', '<i style="background:' + css('--other') + '"></i>Other'));
    });
  }
  function legendChanged() {
    document.querySelectorAll('.legend .chip').forEach(function (c) {
      var a = c.textContent, f = hl.hover || hl.pinned;
      c.classList.toggle('dim', !!f && f !== a && c.tagName === 'BUTTON' || (!!f && c.tagName !== 'BUTTON'));
      if (c.tagName === 'BUTTON') c.setAttribute('aria-pressed', String(hl.pinned === a));
    });
    if (renderer) styleArcs();
    if (flat) drawFlat();
  }
  function bindFilters() {
    var years = {}; legs.forEach(function (l) { years[l.date.slice(0, 4)] = 1; });
    Object.keys(years).sort().reverse().forEach(function (y) { $('#f-year').appendChild(new Option(y, y)); });
    var byCount = {}; legs.forEach(function (l) { byCount[l.airline] = (byCount[l.airline] || 0) + 1; });
    airlines.slice().sort().forEach(function (a) { $('#f-airline').appendChild(new Option(a, a)); });
    document.querySelectorAll('#f-status button').forEach(function (b) {
      b.onclick = function () {
        F.status = b.dataset.v;
        document.querySelectorAll('#f-status button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
        refresh();
      };
    });
    $('#f-year').onchange = function () { F.year = this.value; refresh(); };
    $('#f-airline').onchange = function () { F.airline = this.value; refresh(); };
    $('#filter-btn').onclick = function () {
      var o = $('#filters').classList.toggle('open'); this.setAttribute('aria-expanded', String(o));
    };
  }
  function refresh() {
    closePanel();
    totals(); buildLegend();
    if (renderer) { buildArcs(); buildLabels(); dirty = true; }
    if (flat) drawFlat();
    if (view === 'trips') renderTrips();
    if (view === 'stats') renderStats();
    if (view === 'hangar') renderHangar();
  }

  // ---------- views ----------
  function setView(v) {
    view = v;
    document.querySelectorAll('.tabs a').forEach(function (a) { if (a.dataset.view === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    $('#view-trips').hidden = v !== 'trips'; $('#view-stats').hidden = v !== 'stats'; $('#view-hangar').hidden = v !== 'hangar';
    document.body.classList.toggle('view-page', v !== 'globe');
    if (v !== 'globe') closePanel();
    if (v === 'trips') renderTrips();
    if (v === 'stats') renderStats();
    if (v === 'hangar') renderHangar();
    hideTip(); dirty = true;
  }
  function route() { var h = location.hash.replace('#', ''); setView(['trips', 'stats', 'hangar'].indexOf(h) >= 0 ? h : 'globe'); }

  function renderTrips() {
    var box = $('#view-trips'), ls = filtered(), inF = new Set(ls), wrap = el('div', 'wrap');
    var trips = D.trips.map(function (t) { return { name: t.name, legs: t.legs.map(function (i) { return legs[i]; }).filter(function (l) { return inF.has(l); }) }; })
      .filter(function (t) { return t.legs.length; });
    var inTrip = new Set(); trips.forEach(function (t) { t.legs.forEach(function (l) { inTrip.add(l); }); });
    var loose = ls.filter(function (l) { return !inTrip.has(l); });
    if (loose.length) trips.push({ name: 'Other flights', legs: loose });
    trips.forEach(function (t) { t.legs.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; }); });
    trips.sort(function (a, b) { return a.legs[0].date < b.legs[0].date ? 1 : -1; });
    if (!trips.length) wrap.appendChild(el('p', 'empty', 'No flights match the filters.'));
    trips.forEach(function (t) {
      var mi = t.legs.reduce(function (s, l) { return s + l.miles; }, 0), a = t.legs[0].date, b = t.legs[t.legs.length - 1].date;
      var c = el('section', 'trip');
      c.appendChild(el('h3', null, esc(t.name)));
      c.appendChild(el('div', 'meta', fdate(a) + (a !== b ? ' – ' + fdate(b) : '') + ' · ' + t.legs.length + (t.legs.length > 1 ? ' legs' : ' leg') + ' · ' + fmt(mi) + ' mi'));
      t.legs.forEach(function (l) {
        var row = el('button', 'leg' + (l.status === 'upcoming' ? ' up' : ''),
          '<span class="sw" style="background:' + colorOf[l.airline] + '" title="' + esc(l.airline) + '"></span>' +
          '<span class="mut">' + fdate(l.date) + '</span><b>' + esc(l.flight) + '</b>' +
          '<span>' + l.from + ' → ' + l.to + ' <span class="mut">' + esc(ap(l.from).city) + ' → ' + esc(ap(l.to).city) + '</span></span>' +
          '<span class="r ac mut">' + esc(l.aircraft) + '</span>');
        if (pixel) row.insertBefore(spriteImg(l.aircraft, l.airline, 'sprite sprite-sm'), row.children[3]);
        row.setAttribute('aria-label', l.flight + ' ' + l.airline + ', ' + l.from + ' to ' + l.to + ', ' + fdate(l.date) + ', ' + l.aircraft + ', ' + l.status);
        row.onclick = function () { openLeg(l); };
        c.appendChild(row);
      });
      wrap.appendChild(c);
    });
    box.innerHTML = ''; box.appendChild(wrap);
  }
  function openLeg(l) {
    location.hash = 'globe';
    setView('globe');
    var r = routes(filtered()).filter(function (x) { return x.legs.indexOf(l) >= 0; })[0];
    if (r) selectRoute(r, l);
  }

  // ---------- stats ----------
  function niceMax(v) { if (v <= 0) return 1; var p = Math.pow(10, Math.floor(Math.log10(v))), m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p; }
  function svg(w, h, body) { return '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img">' + body + '</svg>'; }
  function barPath(x, y, w, h, r) { r = Math.min(r, w / 2, h); return 'M' + x + ',' + (y + h) + 'V' + (y + r) + 'Q' + x + ',' + y + ' ' + (x + r) + ',' + y + 'H' + (x + w - r) + 'Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) + 'V' + (y + h) + 'Z'; }
  function stackedYears(ls, val, unit) {
    var yrs = {}, order = airlines.slice();
    ls.forEach(function (l) { var y = l.date.slice(0, 4); yrs[y] = yrs[y] || {}; var k = slotOf[l.airline] ? l.airline : 'Other'; yrs[y][k] = (yrs[y][k] || 0) + val(l); });
    var ys = Object.keys(yrs).sort();
    if (!ys.length) return '<p class="empty">No data</p>';
    var all = []; for (var y = +ys[0]; y <= +ys[ys.length - 1]; y++) all.push(String(y));
    var keys = order.filter(function (a) { return slotOf[a]; }).concat(['Other']);
    var tot = all.map(function (y) { return keys.reduce(function (s, k) { return s + ((yrs[y] || {})[k] || 0); }, 0); });
    var W = 460, H = 220, L = 40, B = 22, T = 8, max = niceMax(Math.max.apply(null, tot)), bw = Math.min(34, (W - L) / all.length * 0.62);
    var out = '';
    for (var g = 0; g <= 4; g++) { var gy = T + (H - T - B) * (1 - g / 4); out += '<line class="grid" x1="' + L + '" x2="' + W + '" y1="' + gy + '" y2="' + gy + '"/><text x="' + (L - 6) + '" y="' + (gy + 4) + '" text-anchor="end">' + fmt(max * g / 4 / (max >= 10000 ? 1000 : 1)) + (max >= 10000 ? 'k' : '') + '</text>'; }
    all.forEach(function (y, i) {
      var cx = L + (W - L) * (i + 0.5) / all.length, x = cx - bw / 2, base = H - B, segs = keys.filter(function (k) { return (yrs[y] || {})[k]; });
      segs.forEach(function (k, j) {
        var v = yrs[y][k], h = v / max * (H - T - B), top = base - h, col = k === 'Other' ? css('--other') : colorOf[k];
        var d = j === segs.length - 1 ? barPath(x, top, bw, h, 4) : 'M' + x + ',' + top + 'h' + bw + 'v' + h + 'h' + (-bw) + 'Z';
        out += '<path class="mk" d="' + d + '" fill="' + col + '" data-tip="' + esc('<b>' + y + ' · ' + k + '</b>' + fmt(v) + ' ' + unit + ' of ' + fmt(tot[i])) + '"/>';
        base = top;
      });
      out += '<text x="' + cx + '" y="' + (H - 6) + '" text-anchor="middle">' + (all.length > 8 ? "'" + y.slice(2) : y) + '</text>';
    });
    return svg(W, H, out);
  }

  var statSort = 'flights';
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function monthOf(d) { return MON[+d.slice(5, 7) - 1] + ' ' + d.slice(0, 4); }
  function shortType(t) { return t.replace(/^(Airbus|Boeing|Embraer|Bombardier) /, ''); }
  function lengthOf(t) { var r = window.Plane ? Plane.spec(t) : null; return (r && (r.length_m || r.params && r.params.fuselage_length)) || 30; }
  // legs grouped by key: [{key, legs, n, mi}], sorted by the Stats sort (flights or miles)
  function groupLegs(ls, key) {
    var m = {};
    ls.forEach(function (l) { var k = key(l), g = m[k] || (m[k] = { key: k, legs: [], n: 0, mi: 0 }); g.legs.push(l); g.n++; g.mi += l.miles; });
    return Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) {
      return statSort === 'miles' ? b.mi - a.mi || b.n - a.n : b.n - a.n || b.mi - a.mi;
    });
  }
  function topKey(ls, key) { return groupLegs(ls, key)[0].key; }
  function spanOf(ls) {
    var ds = ls.map(function (l) { return l.date; }).sort(), a = monthOf(ds[0]), b = monthOf(ds[ds.length - 1]);
    return a === b ? a : a + ' – ' + b;
  }
  function shareBar(g, tot, color) {
    var f = statSort === 'miles' ? g.mi / tot.mi : g.n / tot.n;
    return '<div class="share" title="' + Math.round(f * 100) + '% of ' + (statSort === 'miles' ? 'miles' : 'flights') + '"><i style="width:' +
      Math.max(1, f * 100).toFixed(1) + '%' + (color ? ';background:' + color : '') + '"></i></div>';
  }
  function totalsText(g) { return '<b>' + g.n + '</b> flight' + (g.n === 1 ? '' : 's') + ' · <b>' + fmt(g.mi) + '</b> mi'; }

  // the hangar page: one parking stand per airline x type flown, all at the same scale
  function renderHangar() {
    var box = $('#view-hangar'), ls = filtered().filter(function (l) { return l.aircraft !== 'Unknown'; }), wrap = el('div', 'wrap');
    if (!ls.length) { box.innerHTML = '<div class="wrap"><p class="empty">No flights match the filters.</p></div>'; return; }
    var air = groupLegs(ls, function (l) { return l.airline; }), nPairs = 0, nTypes = groupLegs(ls, function (l) { return l.aircraft; }).length;
    var bldg = el('div', 'hgr'), floor = el('div', 'hgr-floor');
    air.forEach(function (ga, ai) {
      var letter = String.fromCharCode(65 + ai % 26) + (ai >= 26 ? Math.floor(ai / 26) : '');
      groupLegs(ga.legs, function (l) { return l.aircraft; }).forEach(function (g, ti) {
        nPairs++;
        var bay = el('figure', 'bay'), last = g.legs.map(function (l) { return l.date; }).sort().pop();
        bay.style.setProperty('--al', colorOf[ga.key]);
        bay.title = ga.key + ' · ' + g.key + '\n' + g.n + ' flight' + (g.n === 1 ? '' : 's') + ' · ' + fmt(g.mi) + ' mi · last ' + monthOf(last);
        bay.innerHTML = '<div class="plaque"><b>' + esc(ga.key) + '</b><span>' + esc(shortType(g.key)) + '</span></div>';
        var spot = el('div', 'spot'); spot.appendChild(spriteImg(g.key, ga.key, 'sprite')); bay.appendChild(spot);
        bay.insertAdjacentHTML('beforeend', '<figcaption><span class="stand">' + letter + (ti + 1) + '</span><span class="cnt">×' + g.n + '</span></figcaption>');
        floor.appendChild(bay);
      });
    });
    bldg.innerHTML = '<div class="hgr-roof" aria-hidden="true"><span class="hgr-sign">Hangar 1</span></div>';
    bldg.appendChild(floor);
    wrap.innerHTML = '<div class="hgr-head"><h2>The hangar</h2><p>' + nPairs + ' liveries · ' + nTypes + ' types · ' + air.length + ' airlines · all at the same scale</p></div>';
    wrap.appendChild(bldg);
    box.innerHTML = ''; box.appendChild(wrap);
  }

  function renderStats() {
    var box = $('#view-stats'), ls = filtered(), wrap = el('div', 'wrap');
    if (!ls.length) { box.innerHTML = '<div class="wrap"><p class="empty">No flights match the filters.</p></div>'; return; }
    var tot = { n: ls.length, mi: ls.reduce(function (s, l) { return s + l.miles; }, 0) }, aps = {};
    ls.forEach(function (l) { aps[l.from] = aps[l.to] = 1; });
    var known = ls.filter(function (l) { return l.aircraft !== 'Unknown'; });
    var byType = groupLegs(ls, function (l) { return l.aircraft; }), byAir = groupLegs(ls, function (l) { return l.airline; });
    var types = byType.filter(function (g) { return g.key !== 'Unknown'; });
    var longest = ls.reduce(function (a, b) { return b.miles > a.miles ? b : a; });
    var li = legendItems(), leg = '<div class="legend">' + li.items.map(function (a) { return '<span class="chip"><i style="background:' + colorOf[a] + '"></i>' + esc(a) + '</span>'; }).join('') +
      (li.other ? '<span class="chip"><i style="background:' + css('--other') + '"></i>Other</span>' : '') + '</div>';
    var srt = '<div class="seg stat-sort" role="group" aria-label="Sort by">' + ['flights', 'miles'].map(function (v) {
      return '<button data-v="' + v + '" aria-pressed="' + (statSort === v) + '">' + (v === 'flights' ? 'Flights' : 'Miles') + '</button>'; }).join('') + '</div>';
    wrap.innerHTML = '<div class="stat-head"><div class="hero">' + fmt(tot.mi) + ' mi<small>' + (tot.mi / 24901).toFixed(1) + '× around the Earth</small></div>' + srt + '</div>' +
      '<div class="tiles"><div class="tile"><b>' + ls.length + '</b><span>flights</span></div><div class="tile"><b>' + Object.keys(aps).length + '</b><span>airports</span></div>' +
      '<div class="tile"><b>' + byAir.length + '</b><span>airlines</span></div><div class="tile"><b>' + types.length + '</b><span>aircraft types</span></div>' +
      '<div class="tile"><b>' + fmt(longest.miles) + ' mi</b><span>longest: ' + longest.from + '–' + longest.to + '</span></div></div>';
    wrap.querySelectorAll('.stat-sort button').forEach(function (b) { b.onclick = function () { statSort = b.dataset.v; renderStats(); }; });

    // the lineup: one plane per type in its most-flown livery, biggest first, all at the same scale
    var lu = el('section', 'sec lineup-sec', '<h3>The lineup</h3><p class="sub">Every type flown, nose right, at true relative size · <a href="#hangar">every livery is in the hangar →</a></p>'), strip = el('div', 'lineup');
    types.slice().sort(function (a, b) { return lengthOf(b.key) - lengthOf(a.key) || b.n - a.n; }).forEach(function (g) {
      var al = topKey(g.legs, function (l) { return l.airline; }), fig = el('figure');
      fig.title = g.key + ' · ' + g.n + ' flight' + (g.n === 1 ? '' : 's') + ' · ' + fmt(g.mi) + ' mi\n' +
        groupLegs(g.legs, function (l) { return l.airline; }).map(function (q) { return q.key + ' ×' + q.n; }).join(', ');
      var pl = el('div', 'pl'); pl.appendChild(spriteImg(g.key, al, 'sprite')); fig.appendChild(pl); fig.appendChild(el('div', 'rw'));
      fig.appendChild(el('figcaption', null, '<span class="sg loc">' + esc(shortType(g.key)) + '</span><span class="sg dir">×' + g.n + '</span>'));
      strip.appendChild(fig);
    });
    lu.appendChild(strip); wrap.appendChild(lu);


    // by aircraft type
    var st = el('section', 'sec', '<h3>By aircraft type</h3>'), list = el('div', 'slist');
    byType.forEach(function (g) {
      var unk = g.key === 'Unknown', row = el('div', 'srow' + (unk ? ' unk' : '')), pic = el('div', 'pic');
      if (!unk) pic.appendChild(spriteImg(g.key, topKey(g.legs, function (l) { return l.airline; }), 'sprite'));
      var lg = g.legs.reduce(function (a, b) { return b.miles > a.miles ? b : a; });
      row.appendChild(pic);
      row.insertAdjacentHTML('beforeend', '<div class="nm">' + esc(unk ? 'Unknown type' : g.key) + '</div><div class="tot">' + totalsText(g) + '</div>' +
        shareBar(g, tot) + '<div class="meta">' + groupLegs(g.legs, function (l) { return l.airline; }).map(function (q) {
          return '<span class="ch"><i style="background:' + colorOf[q.key] + '"></i>' + esc(q.key) + ' ×' + q.n + '</span>'; }).join('') + '</div>' +
        '<div class="meta">' + spanOf(g.legs) + ' · longest ' + lg.from + '–' + lg.to + ' ' + fmt(lg.miles) + ' mi</div>');
      list.appendChild(row);
    });
    st.appendChild(list); wrap.appendChild(st);

    // by airline
    var sa = el('section', 'sec', '<h3>By airline</h3>'), alist = el('div', 'slist');
    byAir.forEach(function (g) {
      var row = el('div', 'srow al'), rt = groupLegs(g.legs, function (l) { return [l.from, l.to].sort().join('–'); })[0];
      row.innerHTML = '<div class="sw" style="background:' + colorOf[g.key] + '"></div><div class="nm">' + esc(g.key) + '</div><div class="tot">' + totalsText(g) + '</div>' +
        shareBar(g, tot, colorOf[g.key]);
      var fl = el('div', 'fleet');
      groupLegs(g.legs, function (l) { return l.aircraft; }).forEach(function (q) {
        var it = el('span'); it.title = q.key + ' ×' + q.n;
        if (q.key !== 'Unknown') it.appendChild(spriteImg(q.key, g.key, 'sprite'));
        it.insertAdjacentHTML('beforeend', '<small>' + esc(q.key === 'Unknown' ? 'Unknown' : shortType(q.key)) + ' ×' + q.n + '</small>');
        fl.appendChild(it);
      });
      row.appendChild(fl);
      row.insertAdjacentHTML('beforeend', '<div class="meta">Top route ' + rt.key + ' ×' + rt.n + ' · ' + spanOf(g.legs) + '</div>');
      alist.appendChild(row);
    });
    sa.appendChild(alist); wrap.appendChild(sa);

    var ch = el('div', 'charts sec');
    ch.innerHTML = '<div class="card"><h3>Miles by year</h3>' + leg + stackedYears(ls, function (l) { return l.miles; }, 'mi') + '</div>' +
      '<div class="card"><h3>Flights by year</h3>' + leg + stackedYears(ls, function () { return 1; }, 'flights') + '</div>';
    wrap.appendChild(ch);
    box.innerHTML = ''; box.appendChild(wrap);
  }

  document.addEventListener('mousemove', function (e) {
    var t = e.target.closest && e.target.closest('[data-tip]');
    if (t) showTip(e.clientX, e.clientY, t.getAttribute('data-tip')); else if (view !== 'globe') hideTip();
  });

  // ---------- init ----------
  function start(data) {
    D = data; legs = D.legs;
    var miles = {}; legs.forEach(function (l) { miles[l.airline] = (miles[l.airline] || 0) + l.miles; });
    airlines = Object.keys(miles).sort(function (a, b) { return miles[b] - miles[a]; });
    airlines.slice(0, 7).forEach(function (a, i) { slotOf[a] = i + 1; });
    applyTheme(); recolor();
    bindFilters();
    if (renderer) {
      initGlobe(); bindControls();
      updateCamera(); buildArcs(); buildLabels();
      fit(); if (anim) anim.dur = 1;
    }
    totals(); buildLegend();
    setFlat(!renderer);
    setPixel(pixel);
    route();
    requestAnimationFrame(frame);
  }
  $('#theme-btn').onclick = function () {
    themeMode = { auto: 'light', light: 'dark', dark: 'auto' }[themeMode];
    localStorage.setItem('flights-theme', themeMode); themeChanged();
  };
  function themeChanged() {
    applyTheme(); recolor();
    if (renderer && texCanvas) { drawWorld(texCanvas.getContext('2d'), texCanvas.width, texCanvas.height); globeTex.needsUpdate = true; styleArcs(); }
    if (flyer) startFlyer();
    if (model && selLeg) buildModel(selLeg);
    buildLegend();
    if (flat) drawFlat();
    if (view === 'trips') renderTrips();
    if (view === 'stats') renderStats();
    if (view === 'hangar') renderHangar();
  }
  darkMQ.addEventListener('change', function () { if (themeMode === 'auto') themeChanged(); });
  $('#p-close').onclick = closePanel;
  $('#z-in').onclick = function () { zoomBy(0.6); };
  $('#z-out').onclick = function () { zoomBy(1.6); };
  $('#z-fit').onclick = function () { closePanel(); fit(); setTimeout(rescaleArcsSoon, reduceMotion ? 0 : 1150); };
  $('#z-flat').onclick = function () { setFlat(!flat); };
  $('#z-pixel').onclick = function () { setPixel(!pixel); };
  addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { if (!panel.hidden) closePanel(); else if ($('#filters').classList.contains('open')) $('#filter-btn').click(); }
  });
  addEventListener('hashchange', route);
  addEventListener('resize', function () {
    if (renderer) { renderer.setSize(innerWidth, innerHeight, false); updateCamera(); }
    if (flat) drawFlat();
  });
  if (renderer) renderer.setSize(innerWidth, innerHeight, false);
  // swipe down on the sheet header closes it (phone)
  (function () {
    var y0 = null, head = document.querySelector('.p-head');
    head.addEventListener('touchstart', function (e) { y0 = e.touches[0].clientY; }, { passive: true });
    head.addEventListener('touchmove', function (e) { if (y0 != null && e.touches[0].clientY - y0 > 70) { y0 = null; closePanel(); } }, { passive: true });
  })();

  // test hook only: counters for leaked GL resources and duplicate flyers
  window.__flightsDebug = {
    get programs() { return renderer ? renderer.info.programs.length : 0; },
    get textures() { return renderer ? renderer.info.memory.textures : 0; },
    get sprites() { var n = 0; if (scene) scene.traverse(function (o) { if (o.isSprite) n++; }); return n; },
    get model() { return !!model; }, get flyer() { return !!flyer; }
  };

  fetch('data.json', { cache: 'no-store', credentials: 'same-origin' })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(start)
    .catch(function (e) { var f = $('#fatal'); f.hidden = false; f.textContent = 'Could not load flight data (' + e.message + ').'; console.error(e); });
})();
