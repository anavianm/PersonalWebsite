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
  // every data.json field is untrusted (tomotravel serves friends' data): objects keyed by data values have no
  // prototype (dict), and data values are looked up in static tables only as own properties (own)
  var dict = function () { return Object.create(null); };
  var own = function (o, k) { return o != null && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined; };
  // a calendar date "YYYY-MM-DD"; start() drops legs and rides whose date is anything else
  var DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
  var isDate = function (d) { return typeof d === 'string' && DATE_RE.test(d); };
  // fdate / monthOf / spanOf return HTML-safe text ("1 Mar 2025" / "Mar 2025"); anything not a date comes back escaped
  var fdate = function (d) { if (!isDate(d)) return esc(d); var p = d.split('-'); return +p[2] + ' ' + MONTHS[+p[1] - 1] + ' ' + p[0]; };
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

  var D, legs, airlines, colorOf = dict(), slotOf = dict();
  var F = { status: 'all', year: 'all', airline: 'all' };
  var hl = { hover: null, pinned: null };
  var view = 'globe', selArc = null, selLeg = null, selRide = null, selMetro = null, flat = false;
  window.__metroLinesDrawn = 0; // test hook: metro lines on the map (globe, or the flat map when it is shown)
  // globe mode: which kinds of travel the globe, flat map and HUD show (Trips and Stats always show both)
  var mode = localStorage.getItem('flights-mode');
  if (['flights', 'trains', 'both'].indexOf(mode) < 0) mode = 'both';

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
  // what a leg's plane is painted in: its special livery (l.livery, e.g. a promotional jet) when liveries.json has it,
  // else the airline. Only paint uses this; stats, legend and filters stay on l.airline
  // A leg that names no livery flies the paint of its date: a liveries.json record with "of" (the airline) and
  // "from" / "until" (ISO dates, either may be left open) stands in for the airline's current livery on legs in that range.
  function paintKey(l) {
    if (l.livery && window.Plane && Plane.livery && Plane.livery(l.livery)) return l.livery;
    return eraLivery(l) || l.airline;
  }
  function eraLivery(l) {
    var L = window.LIVERIES, P = window.Plane, a = L && P && P.livery && P.livery(l.airline);
    if (!a || !l.date) return null;
    for (var k in L) {
      var r = own(L, k);
      if (r && r.of && P.livery(r.of) === a && (!r.from || l.date >= r.from) && (!r.until || l.date <= r.until)) return k;
    }
    return null;
  }
  // photo credit of a special livery whose texture comes from photos (liveries record "credit")
  function liveryCredit(name) {
    var n = window.Plane && Plane.livery && Plane.livery(name), r = n && own(window.LIVERIES, n);
    return r && r.credit ? '<small class="credit">' + esc(r.credit) + '</small>' : '';
  }
  // the main colour of the airline's livery (liveries.json "brand"), if it has one
  function brandOf(airline) {
    var n = window.Plane && Plane.livery && Plane.livery(airline), r = n && own(window.LIVERIES, n);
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
  // rides (trains and buses): year and status filters apply ("Flown" = taken); the airline filter does not
  function ridesFiltered() {
    return (D.rides || []).filter(function (r) {
      return (F.status === 'all' || (F.status === 'upcoming') === (r.status === 'upcoming')) && (F.year === 'all' || r.date.slice(0, 4) === F.year);
    });
  }
  function globeLegs() { return mode === 'trains' ? [] : filtered(); }
  function globeRides() { return mode === 'flights' ? [] : ridesFiltered(); }
  // D.airports / D.stations are dicts (start()), and start() keeps only legs / rides whose codes are in them
  function ap(c) { return D.airports[c]; }
  function st(c) { return D.stations[c]; }
  function stVec(c, r) { var s = st(c); return vec(s.lat, s.lon, r || 1); }
  var SERVICE = { high_speed: 'High-speed rail', intercity: 'Intercity rail', commuter: 'Commuter rail', airport_express: 'Airport express', bus: 'Coach bus' };
  function svcName(s) { return own(SERVICE, s) || s; }
  function isBus(x) { return x.service === 'bus' || (window.TrainSprite && TrainSprite.kind && TrainSprite.kind(x.vehicle) === 'bus'); }
  // operator colours: the sprite's livery colours (TrainSprite.colors) of the operator's most-ridden vehicle, else a rail palette
  var RAIL_PAL = [['#c8102e', '#f2f2f2'], ['#1d4f91', '#e8c547'], ['#00843d', '#f4f4f0'], ['#ef7d00', '#2b2b2b'], ['#6c3d91', '#f2f2f2'],
    ['#0093d0', '#1b1b1b'], ['#b5121b', '#2b2b2b'], ['#4a7729', '#f2e6b8'], ['#d4a017', '#1b1b1b'], ['#5a6670', '#f2f2f2']];
  var opCol = dict();
  function opColors(op) {
    if (opCol[op]) return opCol[op];
    var vs = dict(); (D.rides || []).forEach(function (r) { if (r.operator === op) vs[r.vehicle] = (vs[r.vehicle] || 0) + 1; });
    var v = Object.keys(vs).sort(function (a, b) { return vs[b] - vs[a]; })[0], c = null;
    try { c = v && window.TrainSprite && TrainSprite.colors ? TrainSprite.colors(v) : null; } catch (e) { c = null; }
    var h = 0; for (var i = 0; i < op.length; i++) h = (h * 31 + op.charCodeAt(i)) >>> 0;
    var f = RAIL_PAL[h % RAIL_PAL.length];
    return (opCol[op] = { primary: (c && c.primary) || f[0], secondary: (c && c.secondary) || f[1] });
  }
  // ride routes: one per (unordered station pair, operator, bus or rail)
  function rideRoutes(rs) {
    var m = dict(), out = [];
    rs.forEach(function (x) {
      var pair = [x.from, x.to].sort(), bus = isBus(x), k = 'R:' + pair.join('-') + '|' + x.operator + (bus ? '|bus' : '');
      if (!m[k]) { m[k] = { key: k, ground: true, a: pair[0], b: pair[1], operator: x.operator, bus: bus, rides: [], legs: [] }; out.push(m[k]); }
      m[k].rides.push(x);
    });
    out.forEach(function (r) {
      r.legs = r.rides; // shared shape with flight routes (r.legs) where only counts or dates are needed
      r.upcoming = r.rides.every(function (x) { return x.status === 'upcoming'; });
      r.miles = r.rides[0].miles;
    });
    return out;
  }
  // ---------- metros (D.metros: city systems -> lines -> trains; no dates, no distances, never in any total) ----------
  // map routes: one per line whose whole-line path exists, shown in Trains and Both modes (filters do not apply)
  function metroRoutes() {
    var out = [];
    (D.metros || []).forEach(function (s) {
      s.lines.forEach(function (l) {
        var p = l.path && own(D.paths, l.path);
        p = (Array.isArray(p) ? p : []).filter(function (q) { return Array.isArray(q) && typeof q[0] === 'number' && typeof q[1] === 'number' && isFinite(q[0]) && isFinite(q[1]); });
        if (p.length < 2 || !p.some(function (q) { return q[0] !== p[0][0] || q[1] !== p[0][1]; })) return;
        out.push({ key: l.path, metro: true, sys: s, line: l, pts: p });
      });
    });
    return out;
  }
  function globeMetros() { return mode === 'flights' ? [] : metroRoutes(); }
  // distinct trains across systems, in data order: [{key: vehicle, lines: [line, ...]}]
  function metroVehicles(systems) {
    var m = dict(), out = [];
    (systems || []).forEach(function (s) {
      s.lines.forEach(function (l) {
        l.vehicles.forEach(function (v) {
          if (!m[v]) { m[v] = { key: v, lines: [] }; out.push(m[v]); }
          if (m[v].lines.indexOf(l) < 0) m[v].lines.push(l);
        });
      });
    });
    return out;
  }
  function lineChips(ls) {
    return ls.map(function (l) { return '<span class="ch mline"><i style="background:' + l.color + '"></i>' + esc(l.name) + '</span>'; }).join('');
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function vec(lat, lon, r) {
    var phi = (lon + 180) * DEG, la = lat * DEG;
    return new THREE.Vector3(-Math.cos(phi) * Math.cos(la) * r, Math.sin(la) * r, Math.sin(phi) * Math.cos(la) * r);
  }
  function apVec(c, r) { var a = ap(c); return vec(a.lat, a.lon, r || 1); }

  // routes: one per (unordered airport pair, airline)
  function routes(ls) {
    var m = dict(), out = [];
    ls.forEach(function (l) {
      var pair = [l.from, l.to].sort(), k = pair.join('-') + '|' + l.airline;
      if (!m[k]) { m[k] = { key: k, a: pair[0], b: pair[1], airline: l.airline, legs: [] }; out.push(m[k]); }
      m[k].legs.push(l);
    });
    var perPair = dict();
    out.forEach(function (r) {
      var p = r.a + '-' + r.b; r.lane = perPair[p] = (perPair[p] == null ? 0 : perPair[p] + 1);
      r.upcoming = r.legs.every(function (l) { return l.status === 'upcoming'; });
      r.est = r.legs.every(function (l) { return l.est; }); // only estimated (reconstructed) legs: drawn fainter and thinner
      r.miles = r.legs[0].miles;
    });
    return out;
  }

  // ---------- land texture (equirectangular canvas) ----------
  var land = topojson.feature(WORLD, WORLD.objects.countries);
  var borders = topojson.mesh(WORLD, WORLD.objects.countries, function (a, b) { return a !== b; });
  // each polygon's rings unwrapped across the antimeridian once, with its lon/lat box (for culling close-up views)
  var landPolys = [];
  land.features.forEach(function (f) {
    var g = f.geometry; if (!g) return;
    (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).forEach(function (poly) {
      var bx = [90, 1e9, -90, -1e9];
      var rings = poly.map(function (ring) {
        var prev = null, off = 0;
        return ring.map(function (p) {
          var lon = p[0];
          if (prev != null) { if (lon + off - prev > 180) off -= 360; else if (lon + off - prev < -180) off += 360; }
          prev = lon + off;
          bx[0] = Math.min(bx[0], p[1]); bx[2] = Math.max(bx[2], p[1]); bx[1] = Math.min(bx[1], prev); bx[3] = Math.max(bx[3], prev);
          return [prev, p[1]];
        });
      });
      landPolys.push({ rings: rings, box: bx });
    });
  });
  // the world (ocean, graticule, land, borders) into an equirectangular canvas W x H covering opt.box
  // {s, w, n, e} (default: the whole world). Close-up boxes also get the finer coast and state lines from
  // D.detail (tools/fetch_detail.py) where they have them. Pixel mode snaps the result to the map palette
  function drawWorld(ctx, W, H, opt) {
    opt = opt || {};
    var b = opt.box || { s: -90, w: -180, n: 90, e: 180 }, kx = W / (b.e - b.w), ky = H / (b.n - b.s);
    var X = function (lon) { return (lon - b.w) * kx; }, Y = function (lat) { return (b.n - lat) * ky; };
    var lw = opt.box ? 1 : W / 4096, whole = !opt.box;
    ctx.fillStyle = css('--ocean'); ctx.fillRect(0, 0, W, H);
    var grat = function () {
      ctx.strokeStyle = css('--grat'); ctx.lineWidth = Math.max(1, lw);
      ctx.beginPath();
      for (var lo = Math.ceil((b.w - 1) / 15) * 15; lo <= b.e + 1; lo += 15) { ctx.moveTo(X(lo), 0); ctx.lineTo(X(lo), H); }
      for (var la = -75; la <= 75; la += 15) { ctx.moveTo(0, Y(la)); ctx.lineTo(W, Y(la)); }
      ctx.stroke();
    };
    grat();
    // each polygon drawn at -360, 0 and +360 degrees, skipping copies outside the box
    ctx.fillStyle = css('--land');
    landPolys.forEach(function (P) {
      if (P.box[2] < b.s || P.box[0] > b.n) return;
      [-360, 0, 360].forEach(function (d) {
        if (P.box[3] + d < b.w || P.box[1] + d > b.e) return;
        ctx.beginPath();
        P.rings.forEach(function (r) { r.forEach(function (p, i) { var x = X(p[0] + d), y = Y(p[1]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); ctx.closePath(); });
        ctx.fill('evenodd');
      });
    });
    ctx.strokeStyle = css('--border'); ctx.lineWidth = Math.max(0.6, lw * 1.2); ctx.lineJoin = 'round';
    ctx.beginPath();
    [-360, 0, 360].forEach(function (d) {
      if (whole && d) return;
      if (b.w > 180 + d || b.e < -180 + d) return;
      borders.coordinates.forEach(function (line) {
        line.forEach(function (p, i) {
          var x = X(p[0] + d), y = Y(p[1]);
          if (i === 0 || Math.abs(p[0] - line[i - 1][0]) > 180) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
      });
    });
    ctx.stroke();
    if (opt.box && D && D.detail) D.detail.forEach(function (R) {
      var r = { s: R.box[0], w: R.box[1], n: R.box[2], e: R.box[3] };
      [-360, 0, 360].forEach(function (d) {
        if (r.n < b.s || r.s > b.n || r.e + d < b.w || r.w + d > b.e) return;
        var x0 = X(r.w + d), y0 = Y(r.n), x1 = X(r.e + d), y1 = Y(r.s);
        ctx.save(); ctx.beginPath(); ctx.rect(x0, y0, x1 - x0, y1 - y0); ctx.clip();
        ctx.fillStyle = css('--ocean'); ctx.fillRect(x0, y0, x1 - x0, y1 - y0); grat();
        var path = function (a, close) { for (var i = 0; i < a.length; i += 2) { var x = X(a[i] + d), y = Y(a[i + 1]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); } if (close) ctx.closePath(); };
        ctx.fillStyle = css('--land'); ctx.beginPath(); R.land.forEach(function (a) { path(a, true); }); ctx.fill('evenodd');
        ctx.strokeStyle = css('--border'); ctx.lineWidth = 1.2; ctx.beginPath(); R.b0.forEach(function (a) { path(a); }); ctx.stroke();
        ctx.globalAlpha = 0.55; ctx.lineWidth = 0.8; ctx.setLineDash([4, 3]); ctx.beginPath(); R.b1.forEach(function (a) { path(a); }); ctx.stroke();
        ctx.restore();
      });
    });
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

  var scene, camera, globe, globeTex, texCanvas, arcGroup, hitGroup, rideGroup, metroGroup, flyer = null;
  // pixel-art mode: WebGL renders at 1/PX resolution and the browser scales it up with hard pixel edges;
  // the globe texture is small, snapped to the map palette and sampled without smoothing
  var PX = 2, pixel = /[?&]pixel=1\b/.test(location.search) || localStorage.getItem('flights-pixel') === '1';
  var cam = { lat: 30, lon: -150, dist: 3.4 }, vel = { lat: 0, lon: 0 }, dirty = true, anim = null;
  var arcR = 0, arcObjs = [], rideObjs = [], metroObjs = [], builtDist = 3.4;

  function initGlobe() {
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.01, 100);
    globe = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), new THREE.MeshBasicMaterial());
    makeGlobeTex();
    scene.add(globe);
    arcGroup = new THREE.Group(); hitGroup = new THREE.Group(); rideGroup = new THREE.Group(); metroGroup = new THREE.Group();
    scene.add(arcGroup); scene.add(metroGroup); scene.add(rideGroup); scene.add(hitGroup);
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
    if (detail) updateDetail(true);
  }
  // ---------- close-up detail: a sharp patch of map over the part of the globe in view ----------
  // The globe texture is ~10 km a texel; closer in, a patch of sphere just over the view gets its own texture,
  // drawn from the same vectors (plus D.detail) at about one texel per screen pixel, redrawn when the view leaves
  // it or the zoom changes a lot. MIN_DIST lets a 14-mile ride fill much of the screen
  var MIN_DIST = 1.003, detail = null, detailT = 0;
  function detailWant() {
    if (cam.dist > 2.2) return null;
    var h = cam.dist - 1, a = innerWidth / innerHeight;
    // half-size in radians: what the camera sees, with margin for the panel's view offset and panning
    return { lat: cam.lat, lon: cam.lon, rad: Math.min(0.95, 0.32 * h * Math.max(1, a) * 1.7 + 0.0003) };
  }
  function detailSoon() { clearTimeout(detailT); detailT = setTimeout(function () { updateDetail(false); }, 140); }
  function updateDetail(force) {
    if (!renderer || !globe) return;
    var w = detailWant();
    if (!w) { if (detail && detail.mesh.visible) { detail.mesh.visible = false; dirty = true; } return; }
    if (detail && !force) {
      var q = w.rad / detail.rad, off = vec(w.lat, w.lon, 1).angleTo(vec(detail.lat, detail.lon, 1));
      if (q > 0.62 && q < 1.6 && off < detail.rad * 0.35) { if (!detail.mesh.visible) { detail.mesh.visible = true; dirty = true; } return; }
    }
    var R = w.rad / DEG, s = Math.max(-89.5, w.lat - R), n = Math.min(89.5, w.lat + R);
    var hl = Math.min(180, R / Math.max(0.02, Math.cos(Math.max(Math.abs(s), Math.abs(n)) * DEG)));
    var box = { s: s, n: n, w: w.lon - hl, e: w.lon + hl }, T = pixel ? 1024 : 2048;
    var c = document.createElement('canvas'); c.width = c.height = T;
    drawWorld(c.getContext('2d'), T, T, { box: box });
    var tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    if (pixel) { tex.magFilter = tex.minFilter = THREE.NearestFilter; tex.generateMipmaps = false; }
    else tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    var geo = new THREE.SphereGeometry(1, 96, 96, (box.w + 180) * DEG, (box.e - box.w) * DEG, (90 - n) * DEG, (n - s) * DEG);
    if (!detail) {
      detail = { mesh: new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex })) };
      scene.add(detail.mesh);
    } else {
      detail.mesh.geometry.dispose(); detail.mesh.material.map.dispose();
      detail.mesh.geometry = geo; detail.mesh.material.map = tex; detail.mesh.material.needsUpdate = true;
    }
    detail.lat = w.lat; detail.lon = w.lon; detail.rad = w.rad; detail.box = box; detail.T = T;
    detail.mesh.visible = true; dirty = true;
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
      else if (!panel.hidden && selRide) renderRidePanel();
      else if (!panel.hidden && selMetro) renderMetroPanel();
      renderPage();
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
  function tube(pts, r) { return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), Math.min(3000, pts.length * 2), r, 6, false); }

  function wantArcR() { return Math.max(0.0000015, 0.0011 * (cam.dist - 1)) * (isPhone() ? 1.25 : 1) * (pixel ? PX * 0.9 : 1); }

  // a ride route's real path (D.paths, from tools/fetch_routes.py) as [[lat, lon], ...] from station a to b, or null.
  // Paths are stored once per "A-B|operator" key with A < B, the same order as a ride route's a/b
  function routePath(r) {
    var x = r.rides ? r.rides[0] : r, p = x.path && D.paths && D.paths[x.path]; // D.paths: dict of arrays (start())
    if (!p || p.length < 2) return null;
    return r.rides ? p : (x.from < x.to ? p : p.slice().reverse());
  }
  function rideMi(x) { return x.track_miles || x.miles; }
  // ground line hugging the sphere (no arc): along the real path when there is one (long straight runs are
  // subdivided so they follow the curve), else the great circle between the two stations
  function groundPts(a, b, r, path) {
    if (path) {
      var out = [], prev = null;
      path.forEach(function (q) {
        var v = vec(q[0], q[1], 1);
        if (prev) {
          var ang2 = prev.angleTo(v), k = Math.ceil(ang2 / 0.004), s2 = Math.sin(ang2);
          for (var j = 1; j < k; j++) {
            var t2 = j / k;
            out.push(prev.clone().multiplyScalar(Math.sin((1 - t2) * ang2) / s2).add(v.clone().multiplyScalar(Math.sin(t2 * ang2) / s2)).normalize().multiplyScalar(r));
          }
          if (ang2 < 1e-7) return; // duplicate point
        }
        out.push(v.clone().multiplyScalar(r)); prev = v;
      });
      if (out.length >= 2) return out;
    }
    var va = stVec(a), vb = stVec(b), ang = va.angleTo(vb), s = Math.sin(ang), pts = [];
    var n = Math.max(8, Math.ceil(ang * 300));
    for (var i = 0; i <= n; i++) {
      var t = i / n;
      var p = s < 1e-6 ? va.clone() : va.clone().multiplyScalar(Math.sin((1 - t) * ang) / s).add(vb.clone().multiplyScalar(Math.sin(t * ang) / s));
      pts.push(p.normalize().multiplyScalar(r));
    }
    if (ang < 1e-5) pts[pts.length - 1] = pts[0].clone().add(new THREE.Vector3(1e-5, 0, 0)); // same-station ride: keep the tube valid
    return pts;
  }
  // 2-texel dash textures (rail: primary/secondary sleepers; bus and upcoming: colour/gap), sampled without smoothing
  var dashTex = {};
  function dashTexture(c1, c2) {
    var k = c1 + '/' + c2;
    if (dashTex[k]) return dashTex[k];
    var px = new Uint8Array(8); // texel 2 stays transparent when there is no second colour
    [c1, c2].forEach(function (c, i) {
      if (!c) return;
      var h = new THREE.Color().setStyle(c, THREE.SRGBColorSpace).getHex(THREE.SRGBColorSpace);
      px[i * 4] = h >> 16 & 255; px[i * 4 + 1] = h >> 8 & 255; px[i * 4 + 2] = h & 255; px[i * 4 + 3] = 255;
    });
    var t = new THREE.DataTexture(px, 2, 1, THREE.RGBAFormat);
    t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true;
    return (dashTex[k] = t);
  }
  function buildRides(hitMat) {
    rideObjs.forEach(function (o) { o.mesh.geometry.dispose(); o.mat.dispose(); o.hit.geometry.dispose(); });
    rideGroup.clear(); rideObjs = [];
    builtDist = cam.dist;
    var dash = 0.006 * (cam.dist - 1) + 0.000003; // world length of one dash: about the same on screen at every zoom
    rideRoutes(globeRides()).forEach(function (r) {
      var c = opColors(r.operator), rr = r.bus ? arcR * 0.7 : arcR * 1.25, pts = groundPts(r.a, r.b, 1 + rr * 1.3 + 0.000002, routePath(r)); // just above the ground at every zoom
      var curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal'), len = curve.getLength(); // centripetal: no overshoot at sharp bends
      var tex = r.bus ? dashTexture(c.primary, null) : dashTexture(c.primary, r.upcoming ? null : c.secondary);
      // segments every ~300 m at most (up to 4000), so a close-up follows the track's bends
      var geo = new THREE.TubeGeometry(curve, Math.min(4000, Math.max(16, pts.length * 2, Math.ceil(len / 0.00005))), rr, 6, false);
      var period = (r.bus ? dash * 0.9 : dash * 2) * (r.upcoming ? 1.6 : 1), uv = geo.attributes.uv;
      for (var i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * Math.max(1, len / period));
      var mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 1, alphaTest: 0.01 });
      var mesh = new THREE.Mesh(geo, mat);
      mesh.userData.upcoming = r.upcoming;
      var hit = new THREE.Mesh(tube(pts, arcR * 5 + 0.002 * Math.min(1, cam.dist - 1)), hitMat);
      hit.userData.route = r;
      rideGroup.add(mesh); hitGroup.add(hit);
      rideObjs.push({ route: r, mesh: mesh, mat: mat, hit: hit, pts: pts });
    });
    buildMetros(hitMat);
  }
  // metro lines: solid, in the line colour, thinner than a rail line and just under it where they meet
  function buildMetros(hitMat) {
    metroObjs.forEach(function (o) { o.mesh.geometry.dispose(); o.mat.dispose(); o.hit.geometry.dispose(); });
    metroGroup.clear(); metroObjs = [];
    globeMetros().forEach(function (r) {
      var rr = arcR * 0.8, pts = groundPts(null, null, 1 + rr * 1.3 + 0.0000015, r.pts);
      var curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal'), len = curve.getLength();
      var geo = new THREE.TubeGeometry(curve, Math.min(4000, Math.max(16, pts.length * 2, Math.ceil(len / 0.00005))), rr, 6, false);
      var mat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setStyle(r.line.color, THREE.SRGBColorSpace), transparent: true, opacity: 1 });
      var mesh = new THREE.Mesh(geo, mat), hit = new THREE.Mesh(tube(pts, arcR * 5 + 0.002 * Math.min(1, cam.dist - 1)), hitMat);
      hit.userData.route = r;
      metroGroup.add(mesh); hitGroup.add(hit);
      metroObjs.push({ route: r, mesh: mesh, mat: mat, hit: hit, pts: pts });
    });
    window.__metroLinesDrawn = metroObjs.length;
  }

  function buildArcs() {
    if (!renderer) return;
    arcObjs.forEach(function (o) { o.mesh.traverse(function (m) { if (m.geometry) m.geometry.dispose(); }); o.mat.dispose(); o.hit.geometry.dispose(); });
    arcGroup.clear(); hitGroup.clear(); arcObjs = [];
    arcR = wantArcR();
    var hitMat = new THREE.MeshBasicMaterial({ visible: false });
    buildRides(hitMat);
    routes(globeLegs()).forEach(function (r) {
      var pts = arcPoints(r.a, r.b, r.lane);
      var mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(colorOf[r.airline]), transparent: true, opacity: 1 });
      var mesh;
      var ar = r.est ? arcR * 0.7 : arcR;
      if (r.upcoming) {
        mesh = new THREE.Group();
        var seg = 4;
        for (var i = 0; i + seg < pts.length; i += seg * 2) mesh.add(new THREE.Mesh(tube(pts.slice(i, i + seg + 1), ar), mat));
      } else mesh = new THREE.Mesh(tube(pts, ar), mat);
      mesh.userData.est = r.est;
      var hit = new THREE.Mesh(tube(pts, arcR * 5 + 0.002 * Math.min(1, cam.dist - 1)), hitMat);
      hit.userData.route = r;
      arcGroup.add(mesh); hitGroup.add(hit);
      arcObjs.push({ route: r, mesh: mesh, mat: mat, hit: hit, pts: pts });
    });
    document.body.setAttribute('data-mode', mode);
    styleArcs();
  }
  function styleArcs() {
    var focus = hl.hover || hl.pinned;
    arcObjs.forEach(function (o) {
      var on = selArc ? o.route.key === selArc.key : (!focus || o.route.airline === focus);
      o.mat.opacity = (on ? 1 : 0.16) * (o.route.est ? 0.5 : 1);
      o.mat.color.set(colorOf[o.route.airline]);
      o.mesh.renderOrder = on ? 2 : 1;
    });
    // ride lines: dimmed while an airline is highlighted or another route is selected
    rideObjs.forEach(function (o) {
      var on = selArc ? o.route.key === selArc.key : !focus;
      o.mat.opacity = (on ? 1 : 0.16) * (o.route.upcoming ? 0.85 : 1);
      o.mesh.renderOrder = on ? 2 : 1;
    });
    // metro lines: a selected system keeps all its lines lit
    metroObjs.forEach(function (o) {
      var on = selArc ? !!selArc.metro && selArc.sys === o.route.sys : !focus;
      o.mat.opacity = on ? 1 : 0.16;
      o.mesh.renderOrder = on ? 2 : 1;
    });
    dirty = true;
  }

  // ---------- labels ----------
  var labelsEl = $('#labels'), labels = [];
  // when airport codes overlap, the one with the most departures (then most flights) keeps its code
  function apRank(ls) {
    var r = dict();
    ls.forEach(function (l) { r[l.from] = (r[l.from] || 0) + 1001; r[l.to] = (r[l.to] || 0) + 1; });
    return r;
  }
  function boxHit(b, list) {
    return list.some(function (q) { return b[0] < q[2] && q[0] < b[2] && b[1] < q[3] && q[1] < b[3]; });
  }
  function buildLabels() {
    labelsEl.innerHTML = ''; labels = [];
    var rank = apRank(globeLegs());
    Object.keys(D.airports).sort(function (a, b) { return (rank[b] || 0) - (rank[a] || 0); }).forEach(function (c) {
      var e = el('div', 'lbl ap', '<span>' + esc(c) + '</span>'); e.title = D.airports[c].city;
      e.style.zIndex = 1000 - labels.length; // busier airports on top, so a quieter one's dot never covers their code
      labelsEl.appendChild(e);
      labels.push({ e: e, t: e.firstChild, v: apVec(c, 1.00001), ap: true, show: !!rank[c] });
    });
    // stations: same placement rules as airports (busiest keeps its code), square markers
    var srank = apRank(globeRides());
    Object.keys(D.stations || {}).sort(function (a, b) { return (srank[b] || 0) - (srank[a] || 0); }).forEach(function (c) {
      var e = el('div', 'lbl ap st', '<span>' + esc(c) + '</span>'); e.title = D.stations[c].name;
      e.style.zIndex = 1000 - labels.length;
      labelsEl.appendChild(e);
      labels.push({ e: e, t: e.firstChild, v: stVec(c, 1.00001), ap: true, show: !!srank[c] });
    });
    CITIES.forEach(function (c) {
      var e = el('div', 'lbl city', '<span>' + esc(c[0]) + '</span>');
      labelsEl.appendChild(e);
      labels.push({ e: e, v: vec(c[1], c[2], 1.00001), tier: c[3] });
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
      if (vis) vis = L.v.dot(cp) > 1 + Math.min(0.02, (cam.dist - 1) * 0.2); // in front of the horizon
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
    if (!selLeg && !selRide && !selMetro) { camera.clearViewOffset(); return; }
    if (isPhone()) camera.setViewOffset(W, H, 0, H * 0.34, W, H);
    else camera.setViewOffset(W, H, 195, 0, W, H);
  }
  function updateCamera() {
    cam.lat = Math.max(-80, Math.min(80, cam.lat));
    cam.dist = Math.max(MIN_DIST, Math.min(7, cam.dist));
    camera.position.copy(vec(cam.lat, cam.lon, cam.dist));
    camera.lookAt(0, 0, 0);
    camera.aspect = innerWidth / innerHeight;
    // near plane follows the altitude, so a close-up never clips the ground
    camera.near = Math.max(0.0002, (cam.dist - 1) * 0.3); camera.far = cam.dist + 1.5;
    viewOffset();
    camera.updateProjectionMatrix();
    dirty = true;
    detailSoon();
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
    var cs = dict(), ss = dict();
    globeLegs().forEach(function (l) { cs[l.from] = cs[l.to] = 1; });
    globeRides().forEach(function (r) { ss[r.from] = ss[r.to] = 1; });
    var vs = Object.keys(cs).map(function (c) { return apVec(c); }).concat(Object.keys(ss).map(function (c) { return stVec(c); }));
    globeMetros().forEach(function (r) { var a = r.pts[0], b = r.pts[r.pts.length - 1]; vs.push(vec(a[0], a[1], 1), vec(b[0], b[1], 1)); });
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
  // every route under the pointer (flight arcs and ride lines), nearest first: each drawn line projected to the
  // screen, kept if it passes within the pick tolerance of the point on a stretch the globe does not hide
  function hiddenByGlobe(p, C) {
    var d = p.clone().sub(C), L = d.length(); d.divideScalar(L);
    var t = -C.dot(d), m2 = C.lengthSq() - t * t;
    if (m2 >= 1 || t < 0) return false;
    return t - Math.sqrt(1 - m2) < L - 1e-6; // enters the sphere before reaching p
  }
  function pickAll(x, y) {
    if (!renderer || flat) return [];
    var tol = isPhone() ? 14 : 9, C = camera.position, W = innerWidth, H = innerHeight, found = [];
    rideObjs.concat(metroObjs, arcObjs).forEach(function (o) {
      var bd = 1e9, prev = null, step = Math.max(1, Math.floor(o.pts.length / 600));
      for (var i = 0; i < o.pts.length; i += step) {
        var p = o.pts[i], v = p.clone().project(camera), q = hiddenByGlobe(p, C) || v.z > 1 ? null : [(v.x + 1) / 2 * W, (1 - v.y) / 2 * H];
        if (q && prev) {
          var dx = q[0] - prev[0], dy = q[1] - prev[1], L = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((x - prev[0]) * dx + (y - prev[1]) * dy) / L));
          bd = Math.min(bd, Math.hypot(x - prev[0] - t * dx, y - prev[1] - t * dy));
        } else if (q) bd = Math.min(bd, Math.hypot(x - q[0], y - q[1]));
        prev = q;
      }
      if (bd < tol) found.push({ r: o.route, d: bd });
    });
    return found.sort(function (p, q) { return p.d - q.d; }).map(function (f) { return f.r; });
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
      if (drag && moved < 6) mapClick(e.clientX, e.clientY, pickAll(e.clientX, e.clientY));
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
    rescaleT = setTimeout(function () { rescaleCheck(1.3); }, 120);
  }
  // rebuild the tubes when the zoom has moved their on-screen width (or the ride dash length) by more than f
  function rescaleCheck(f) {
    var w = wantArcR(), d = (cam.dist - 1) / Math.max(1e-6, builtDist - 1); // ride dashes scale with altitude too
    if (w / arcR > f || arcR / w > f || (rideObjs.length && (d > f || d < 1 / f))) { buildArcs(); if (selLeg) startFlyer(); }
  }
  function zoomBy(f) { var d = 1 + (cam.dist - 1) * f; if (reduceMotion) { cam.dist = d; updateCamera(); } else flyTo(cam.lat, cam.lon, d); setTimeout(rescaleArcsSoon, reduceMotion ? 0 : 1150); }

  // ---------- overlap chooser: several routes under one click ----------
  // one route opens directly; more get a small menu at the pointer, one row per route and carrier (mode icon,
  // carrier swatch, codes, trips, mini sprite). Arrow keys move, Enter picks, Escape closes
  var chooser = $('#chooser'), chooserFrom = null;
  var MODE_ICON = {
    plane: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M15 8.6V7.4L9 5V2a1 1 0 0 0-2 0v3L1 7.4v1.2l6-1.3V11l-1.6 1.2V13L8 12.3l2.6.7v-.8L9 11V7.3z"/></svg>',
    train: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 1h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2l1.5 2.5h-1.6L10.5 12h-5l-1.4 2.5H2.5L4 12a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2zm0 2v3h8V3zm1 5.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm6 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2z"/></svg>',
    bus: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1h10a2 2 0 0 1 2 2v9h-1v1.5a1 1 0 0 1-2 0V12H4v1.5a1 1 0 0 1-2 0V12H1V3a2 2 0 0 1 2-2zm0 2v4h10V3zm1 5.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm8 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2z"/></svg>'
  };
  function routeMode(r) { return r.ground ? (r.bus ? 'bus' : 'train') : r.metro ? 'train' : 'plane'; }
  function mapClick(x, y, list) {
    closeChooser();
    if (!list.length) return;
    if (list.length === 1) { selectRoute(list[0]); return; }
    openChooser(x, y, list);
  }
  function openChooser(x, y, list) {
    hideTip();
    chooserFrom = document.activeElement;
    chooser.innerHTML = '<p class="ch-h" id="ch-h">' + list.length + ' routes here</p>';
    var ul = el('ul'); ul.setAttribute('role', 'listbox'); ul.setAttribute('aria-labelledby', 'ch-h');
    list.forEach(function (r, i) {
      if (r.metro) return ul.appendChild(chooserMetro(r));
      var m = routeMode(r), n = r.legs.length, col = r.ground ? opColors(r.operator).primary : colorOf[r.airline];
      var li = el('li'), b = el('button', 'ch-row');
      b.type = 'button'; b.setAttribute('role', 'option'); b.dataset.key = r.key; b.dataset.mode = m;
      var who = r.ground ? r.operator : r.airline, what = n + (r.ground ? (n === 1 ? ' ride' : ' rides') : (n === 1 ? ' flight' : ' flights'));
      b.setAttribute('aria-label', (m === 'plane' ? 'Flight' : m === 'bus' ? 'Bus' : 'Train') + ' ' + r.a + ' to ' + r.b + ', ' + who + ', ' + what);
      b.innerHTML = '<span class="ch-ic">' + MODE_ICON[m] + '</span><span class="sw" style="background:' + col + '"></span>' +
        '<span class="ch-t"><b>' + esc(r.a) + '–' + esc(r.b) + '</b><small>' + esc(who) + ' · ' + what + '</small></span><span class="ch-pic"></span>';
      // mini sprite: the route's most-used aircraft (in its paint) or vehicle
      var top = groupLegs(r.legs, function (l) { return r.ground ? l.vehicle : l.aircraft + '\u0001' + paintKey(l); })[0];
      var pic = r.ground ? trainImg(top.key, 'ch-sp', 84, 18) : (top.key.split('\u0001')[0] !== 'Unknown' ? spriteImg(top.key.split('\u0001')[0], top.key.split('\u0001')[1], 'sprite ch-sp') : null);
      if (pic) b.querySelector('.ch-pic').appendChild(pic);
      b.onclick = function () { closeChooser(true); selectRoute(r); };
      b.onkeydown = function (e) {
        var bs = chooser.querySelectorAll('.ch-row'), j = [].indexOf.call(bs, b);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); bs[(j + (e.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length].focus(); }
        else if (e.key === 'Home') { e.preventDefault(); bs[0].focus(); } else if (e.key === 'End') { e.preventDefault(); bs[bs.length - 1].focus(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeChooser(); }
        else if (e.key === 'Tab') { e.preventDefault(); bs[(j + (e.shiftKey ? bs.length - 1 : 1)) % bs.length].focus(); }
      };
      li.appendChild(b); ul.appendChild(li);
    });
    chooser.appendChild(ul);
    chooser.hidden = false;
    // at the pointer, kept on screen (phone: a sheet along the bottom, see CSS)
    var w = chooser.offsetWidth, h = chooser.offsetHeight;
    chooser.style.left = Math.max(8, Math.min(innerWidth - w - 8, x + 10)) + 'px';
    chooser.style.top = Math.max(60, Math.min(innerHeight - h - 8, y + 10)) + 'px';
    chooser.querySelector('.ch-row').focus({ preventScroll: true });
  }
  function chooserKeys(e) {
    var b = e.currentTarget, bs = chooser.querySelectorAll('.ch-row'), j = [].indexOf.call(bs, b);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); bs[(j + (e.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length].focus(); }
    else if (e.key === 'Home') { e.preventDefault(); bs[0].focus(); } else if (e.key === 'End') { e.preventDefault(); bs[bs.length - 1].focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeChooser(); }
    else if (e.key === 'Tab') { e.preventDefault(); bs[(j + (e.shiftKey ? bs.length - 1 : 1)) % bs.length].focus(); }
  }
  function chooserMetro(r) {
    var l = r.line, li = el('li'), b = el('button', 'ch-row');
    b.type = 'button'; b.setAttribute('role', 'option'); b.dataset.key = r.key; b.dataset.mode = 'train'; b.dataset.metro = '';
    b.setAttribute('aria-label', 'Metro line ' + l.name + ', ' + l.operator + ', ' + r.sys.city);
    b.innerHTML = '<span class="ch-ic">' + MODE_ICON.train + '</span><span class="sw" style="background:' + l.color + '"></span>' +
      '<span class="ch-t"><b>' + esc(l.name) + '</b><small>' + esc(r.sys.city) + ' · ' + esc(l.operator) + '</small></span><span class="ch-pic"></span>';
    var pic = l.vehicles.length ? trainImg(l.vehicles[0], 'ch-sp', 84, 18) : null;
    if (pic) b.querySelector('.ch-pic').appendChild(pic);
    b.onclick = function () { closeChooser(true); selectRoute(r); };
    b.onkeydown = chooserKeys;
    li.appendChild(b);
    return li;
  }
  function closeChooser(keepFocus) {
    if (chooser.hidden) return;
    chooser.hidden = true; chooser.innerHTML = '';
    if (!keepFocus && chooserFrom && chooserFrom.focus) chooserFrom.focus({ preventScroll: true });
  }
  document.addEventListener('pointerdown', function (e) { if (!chooser.hidden && !chooser.contains(e.target)) closeChooser(true); }, true);
  addEventListener('resize', function () { closeChooser(true); });

  // ---------- tooltip ----------
  var tip = $('#tip');
  function showTip(x, y, html) {
    tip.innerHTML = html; tip.classList.add('on');
    var w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.min(innerWidth - w - 8, x + 14) + 'px';
    tip.style.top = (y + h + 20 > innerHeight ? y - h - 12 : y + 14) + 'px';
  }
  function hideTip() { tip.classList.remove('on'); }
  function rideTip(r) {
    var tr = r.rides.map(function (x) { return x.train; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
    return '<b>' + esc(st(r.a).name) + ' ↔ ' + esc(st(r.b).name) + '</b><span class="mut">' + esc(svcName(r.rides[0].service)) + '</span><br>' +
      '<span class="sw" style="background:' + opColors(r.operator).primary + '"></span> ' + esc(r.operator) + ': ' + esc(tr.slice(0, 4).join(', ') + (tr.length > 4 ? ' …' : '')) +
      '<br>' + fmt(rideMi(r.rides[0])) + ' mi' + (r.rides[0].track_miles ? (r.bus ? ' by road' : ' by rail') : '') + ' · ' + r.rides.length + (r.rides.length > 1 ? ' rides' : ' ride') + (r.upcoming ? ' · upcoming' : '');
  }
  function metroTip(r) {
    var l = r.line, vs = l.vehicles;
    return '<b>' + esc(l.name) + '</b><span class="mut">' + esc(r.sys.city) + ' metro</span><br>' +
      '<span class="sw" style="background:' + l.color + '"></span> ' + esc(l.operator) +
      (vs.length ? '<br>' + esc(vs.slice(0, 6).join(', ') + (vs.length > 6 ? ' …' : '')) : '');
  }
  function routeTip(r) {
    if (r.metro) return metroTip(r);
    if (r.ground) return rideTip(r);
    var fl = r.legs.map(function (l) { return l.flight; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
    return '<b>' + esc(r.a) + ' ↔ ' + esc(r.b) + '</b><span class="mut">' + esc(ap(r.a).city) + ' · ' + esc(ap(r.b).city) + '</span><br>' +
      '<span class="sw" style="background:' + colorOf[r.airline] + '"></span> ' + esc(r.airline) + ': ' + esc(fl.join(', ')) +
      '<br>' + fmt(r.miles) + ' mi · ' + r.legs.length + (r.legs.length > 1 ? ' flights' : ' flight') + (r.upcoming ? ' · upcoming' : '') + (r.est ? ' · estimated' : '');
  }
  function setHover(r) {
    if (r === hoverRoute) return;
    hoverRoute = r; gl.classList.toggle('pointer', !!r);
  }

  // ---------- pixel sprites (aircraft/sprite.js) ----------
  var spriteURL = dict();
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
    if (r.metro) return selectMetro(r);
    if (r.ground) return selectRide(r, leg);
    selRide = null; selMetro = null;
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
  function selectRide(r, ride) {
    selArc = r; selLeg = null; selMetro = null;
    var rs = r.rides.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    selRide = ride || rs.filter(function (x) { return x.status !== 'upcoming'; }).pop() || rs[0];
    stopFlyer();
    openPanel(rs, true);
    if (renderer) {
      styleArcs();
      var va = stVec(r.a), vb = stVec(r.b), mid = va.clone().add(vb);
      if (mid.length() < 1e-3) mid = va.clone();
      mid.normalize();
      // frame the whole line (a real path can bow well away from the straight one); a short ride comes in close
      var ang = 0, path = routePath(r);
      (path ? path.map(function (q) { return vec(q[0], q[1], 1); }) : [va, vb]).forEach(function (v) { ang = Math.max(ang, 2 * v.angleTo(mid)); });
      var c = latLonOf(mid), a = innerWidth / innerHeight, h = Math.max(0.006, Math.min(2.2, ang * 3.2));
      flyTo(c.lat, c.lon, 1 + h * (a < 1 ? Math.pow(1 / a, 0.75) : 1) * (isPhone() ? 1.05 : 1));
      setTimeout(rescaleArcsSoon, reduceMotion ? 0 : 1150);
    }
    if (flat) { flatFocus(routePath(r) || [[st(r.a).lat, st(r.a).lon], [st(r.b).lat, st(r.b).lon]]); drawFlat(); }
  }
  // a metro system (r: a map route, or {metro, sys, line} from Trips / Stats): panel with all its lines and trains,
  // the camera framing every mapped line of the system
  function selectMetro(r) {
    selArc = r; selLeg = null; selRide = null; selMetro = r;
    stopFlyer();
    openPanel(null, 'metro');
    var ll = [];
    metroRoutes().forEach(function (q) { if (q.sys === r.sys) ll = ll.concat(q.pts); });
    if (renderer) {
      styleArcs();
      if (ll.length) {
        var vs = ll.map(function (q) { return vec(q[0], q[1], 1); }), mid = new THREE.Vector3();
        vs.forEach(function (v) { mid.add(v); }); mid.normalize();
        var ang = 0; vs.forEach(function (v) { ang = Math.max(ang, 2 * v.angleTo(mid)); });
        var c = latLonOf(mid), a = innerWidth / innerHeight, h = Math.max(0.006, Math.min(2.2, ang * 3.2));
        flyTo(c.lat, c.lon, 1 + h * (a < 1 ? Math.pow(1 / a, 0.75) : 1) * (isPhone() ? 1.05 : 1));
        setTimeout(rescaleArcsSoon, reduceMotion ? 0 : 1150);
      }
    }
    if (flat) { if (ll.length) flatFocus(ll); drawFlat(); }
  }
  function openPanel(ls, ground) {
    if (panel.hidden) lastFocus = document.activeElement;
    panel.hidden = false; document.body.classList.add('panel-open');
    panel.classList.toggle('ground', !!ground);
    if (ground === 'metro') renderMetroPanel();
    else if (ground) { rideList = ls; renderRidePanel(); } else renderPanel(ls);
    $('#p-close').focus({ preventScroll: true });
    updateCamera();
  }
  function closePanel() {
    if (panel.hidden) return;
    panel.hidden = true; document.body.classList.remove('panel-open');
    selArc = null; selLeg = null; selRide = null; selMetro = null; stopFlyer(); disposeModel();
    if (renderer) { styleArcs(); updateCamera(); }
    if (flat) drawFlat();
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }
  function kv(rows) { return '<dl class="kv">' + rows.filter(function (r) { return r[1] != null && r[1] !== ''; }).map(function (r) { return '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>'; }).join('') + '</dl>'; }
  // several legs/rides on one route: buttons for up to 4, else one dropdown (a button per leg grew too tall and pushed the details out of view)
  function legPicker(list, cur, label, pick, noun, aria) { // noun: what the list holds ('trip' by default); aria: the dropdown's label
    noun = noun || 'trip';
    var pl = $('#p-legs'); pl.innerHTML = '';
    if (list.length < 2) return;
    if (list.length <= 4) {  // a few: one button each
      list.forEach(function (x) {
        var b = el('button'); b.textContent = label(x);
        b.setAttribute('aria-current', x === cur ? 'true' : 'false');
        b.onclick = function () { pick(x); };
        pl.appendChild(b);
      });
      return;
    }
    var sel = el('select');
    sel.setAttribute('aria-label', (aria || 'Choose a trip on this route') + ' (' + list.length + ')');
    list.forEach(function (x, i) {
      var o = document.createElement('option');
      o.value = String(i); o.textContent = label(x); o.selected = x === cur;
      sel.appendChild(o);
    });
    sel.onchange = function () { pick(list[+sel.value]); };
    var n = el('span', 'p-legs-n', String(list.length) + ' ' + noun + 's');
    pl.appendChild(sel); pl.appendChild(n);
  }
  function renderPanel(ls) {
    var l = selLeg, A = ap(l.from), B = ap(l.to), col = colorOf[l.airline];
    $('#p-title').textContent = l.flight + ' · ' + l.from + ' → ' + l.to;
    $('#p-sub').innerHTML = '<span class="sw" style="background:' + col + '"></span>' + esc(l.airline) + ' · ' + fdate(l.date) +
      ' <span class="badge' + (l.status === 'upcoming' ? ' up' : '') + '">' + esc(l.status) + '</span>' + (l.est ? ' <span class="badge est" title="Estimated">Estimated</span>' : '');
    legPicker(ls, l, function (x) { return x.flight + ' · ' + fdate(x.date) + (x.est ? ' (est.)' : ''); },
      function (x) { selLeg = x; renderPanel(ls); startFlyer(); });
    var s = window.Plane ? Plane.spec(l.aircraft) : null;
    var mins = Math.round(l.miles / 500 * 60 + 30);
    var html = '<div class="route">' + esc(A.city) + ' → ' + esc(B.city) + '<small>' + esc(l.from) + ' → ' + esc(l.to) + '</small></div>' +
      (l.est ? '<p class="note est-note">Reconstructed from memory and schedules; date and aircraft approximate</p>' : '') +
      '<h3>Leg</h3>' + kv([['Distance', fmt(l.miles) + ' mi · ' + fmt(l.miles * 1.609) + ' km'], ['Block time', 'est. ' + Math.floor(mins / 60) + 'h ' + String(mins % 60).padStart(2, '0') + 'm'],
        ['Date', fdate(l.date)], ['Status', esc(l.status)]]) +
      '<h3>Aircraft</h3><div class="route">' + esc(l.aircraft) + (paintKey(l) !== l.airline ? '<small>' + esc(paintKey(l)) + ' livery</small>' + liveryCredit(paintKey(l)) : '') + '</div>';
    if (s && s.name !== (window.Plane && Plane.GENERIC_NAME)) {
      html += kv([['Manufacturer', s.manufacturer && esc(s.manufacturer)], ['Model', s.model && esc(s.model)], ['First flight', s.first_flight],
        ['Length', s.length_m && s.length_m.toFixed(1) + ' m'], ['Wingspan', s.wingspan_m && s.wingspan_m.toFixed(1) + ' m'],
        ['Typical seats', s.typical_seats], ['Range', s.range_km && fmt(s.range_km) + ' km · ' + fmt(s.range_km / 1.609) + ' mi'],
        ['Engines', s.engines && esc(s.engines)], ['Cruise', s.cruise_mach && 'Mach ' + s.cruise_mach]]);
      if (s.note) html += '<p class="note">' + esc(s.note) + '</p>';
    } else html += '<p class="note">Aircraft type not known; a generic narrow-body is shown.</p>';
    var cfg = seatCfg(l);
    if (l.seat || cfg) {
      html += '<h3>Seat</h3>' + kv([['Seat', l.seat ? '<b>' + esc(l.seat) + '</b>' + (l.cabin ? ' · ' + CABIN[l.cabin] : '') : 'not known'],
        ['Source', l.seat_conf && SEAT_CONF[l.seat_conf]], ['Cabin layout', cfg && esc(cfg.name || '')]]);
      if (cfg) html += '<div class="p-seatmap" id="p-seatmap"></div><p class="note"><button class="linkish" id="p-seat-link">All my seats on this ' + esc(shortType(l.aircraft)) + ' →</button></p>';
    }
    $('#p-body').innerHTML = html;
    var rq = requestBox(l.aircraft, l.airline);
    if (rq) { var sh = $('#p-body').querySelector('h3:nth-of-type(3)'); if (sh) sh.before(rq); else $('#p-body').appendChild(rq); }
    panelStamp(l, placeOf(l.to), D.trips.filter(function (t) { return t.legs.some(function (i) { return legs[i] === l; }); })[0]);
    if (cfg) mountPanelSeat(cfg, l);
    buildModel(l);
  }

  // under the first facts: the stamp of the city this went to, which opens its passport page, and the trip's stamp book
  function panelStamp(x, p, trip) {
    var at = null, i = 0, box = el('div', 'p-stamps');
    if (x.status !== 'upcoming') ppGroups(passportCities()).forEach(function (g) {
      g.cities.forEach(function (c, k) { if (cityKey(c) === cityKey(p)) { at = c; i = k; } });
    });
    if (at) {
      var b = stampEl(at, i), r = el('button', 'p-stamp', '<span class="pp-stamp" aria-hidden="true">' + b.innerHTML + '</span><span><b>' + esc(at.name) + '</b><small>See it in the passport →</small></span>');
      r.type = 'button'; r.setAttribute('aria-label', 'The stamp of ' + at.name + '. See it in the passport');
      r.onclick = function () { ppOpen(cityKey(at)); };
      box.appendChild(r);
    }
    var bl = trip && bookLink(trip.name); if (bl) box.appendChild(bl);
    if (!box.firstChild) return;
    var h = $('#p-body').querySelectorAll('h3')[1]; if (h) h.before(box); else $('#p-body').appendChild(box);
  }

  // ---------- ride panel: train or bus sprite on a platform instead of the 3D model ----------
  var rideList = [];
  // <img class="sprite tsprite"> for a vehicle, scaled to fit maxW x maxH (whole factors when enlarging); null without trainsprite.js
  function trainImg(vehicle, cls, maxW, maxH) {
    if (!window.TrainSprite || !TrainSprite.url) return null;
    var url; try { url = TrainSprite.url(vehicle); } catch (e) { url = null; }
    if (!url) return null;
    var im = el('img', 'sprite tsprite' + (cls ? ' ' + cls : '')); im.alt = ''; im.decoding = 'async';
    im.dataset.vehicle = vehicle;
    im.onload = function () {
      var w = im.naturalWidth || 1, h = im.naturalHeight || 1, k = Math.min(maxW / w, maxH / h);
      if (k >= 1) k = Math.floor(k); else im.classList.add('shrunk');
      im.style.setProperty('--sprite-scale', k);
      placeWires(im);
    };
    im.src = url;
    return im;
  }
  // overhead line over a train that runs under wires (TrainSprite.overhead): contact wire at the sprite's wireY row
  // (where the pantograph head touches it) times the sprite scale, a messenger wire above with droppers, and masts.
  // Drawn in the sprite's nearest [data-wires] container, behind the train. No TrainSprite.overhead: no wires
  function placeWires(im, tries) {
    var box = im.closest && im.closest('[data-wires]');
    if (!box) return;
    if (!im.isConnected || !im.getBoundingClientRect().height) { if ((tries || 0) < 30) requestAnimationFrame(function () { placeWires(im, (tries || 0) + 1); }); return; }
    var old = box.querySelector(':scope > .cat'); if (old) old.remove();
    var v = im.dataset.vehicle, on = false, wy = null;
    try { on = !!(window.TrainSprite && TrainSprite.overhead && TrainSprite.overhead(v)); wy = on && TrainSprite.wireY ? TrainSprite.wireY(v) : null; } catch (e) { on = false; }
    box.classList.toggle('wired', on && wy != null);
    if (!on || wy == null) return;
    var k = parseFloat(im.style.getPropertyValue('--sprite-scale')) || 1, u = Math.max(1, Math.round(k));
    var top = Math.round(im.getBoundingClientRect().top - box.getBoundingClientRect().top + box.clientTop + wy * k);
    var cat = el('div', 'cat'); cat.setAttribute('aria-hidden', 'true');
    cat.style.setProperty('--u', u + 'px');
    if (box.style.getPropertyValue('--wire-room') !== 5 * u + 8 + 'px') { // headroom above the train for the messenger wire
      box.style.setProperty('--wire-room', 5 * u + 8 + 'px');
      top = Math.round(im.getBoundingClientRect().top - box.getBoundingClientRect().top + box.clientTop + wy * k);
    }
    cat.style.top = (top - 7 * u) + 'px'; // messenger 7 art pixels above the contact wire
    cat.dataset.contact = top;
    box.insertBefore(cat, box.firstChild);
  }
  function rideKind(x) { return isBus(x) ? 'Bus' : 'Train'; }
  // estimated time on board: average speeds by service, plus 10 minutes
  function rideMins(x) { return Math.round(rideMi(x) / (x.service === 'high_speed' ? 140 : isBus(x) ? 40 : 55) * 60 + 10); }
  // public specs for a vehicle (trains/vehicles.json), null for generic or unknown vehicles
  function vehSpec(v) { var s = String(v).charAt(0) === '_' ? null : own(window.VEHICLES, v); return s && typeof s === 'object' && !s.generic ? s : null; }
  function srcLinks(s) {
    return (s.sources || []).map(function (u) { var h = u.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]; return '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(h) + '</a>'; }).join(', ');
  }
  function specRows(s) {
    if (s.kind === 'bus') return [['Model', s.model && esc(s.model)], ['Maker', s.maker && esc(s.maker)], ['In service', s.in_service && 'since ' + esc(s.in_service)],
      ['Length', s.length && esc(s.length)], ['Seats', s.seats != null ? esc(String(s.seats)) : null], ['Axles', s.axles]];
    return [['Model', s.model && esc(s.model)], ['Builder', s.builder && esc(s.builder)], ['In service', s.in_service && 'since ' + esc(s.in_service)],
      ['Max speed', s.max_kmh && fmt(s.max_kmh) + ' km/h · ' + fmt(s.max_mph) + ' mph'], ['Formation', s.formation != null ? esc(String(s.formation)) + (typeof s.formation === 'number' ? ' cars' : '') : null],
      ['Car length', s.car_length && esc(s.car_length)], ['Seats', s.seats != null ? esc(typeof s.seats === 'number' ? fmt(s.seats) + ' per train' : s.seats) : null],
      ['Power', s.power && esc(s.power)], ['Gauge', s.gauge && esc(s.gauge)]];
  }
  function renderRidePanel() {
    var x = selRide, A = st(x.from), B = st(x.to), col = opColors(x.operator).primary, rs = rideList;
    $('#p-title').textContent = x.train;
    $('#p-sub').innerHTML = '<span class="sw sq" style="background:' + col + '"></span>' + esc(x.operator) + ' · ' + fdate(x.date) +
      ' <span class="badge' + (x.status === 'upcoming' ? ' up' : '') + '">' + esc(x.status) + '</span>';
    legPicker(rs, x, function (y) { return y.train + ' · ' + fdate(y.date); }, function (y) { selRide = y; renderRidePanel(); });
    var mins = rideMins(x), spec = vehSpec(x.vehicle);
    $('#p-body').innerHTML = '<div class="route">' + esc(A.name) + ' → ' + esc(B.name) + '<small>' + esc(x.from) + ' → ' + esc(x.to) + '</small></div>' +
      '<h3>Ride</h3>' + kv([['Distance', x.track_miles ? fmt(x.track_miles) + ' mi by ' + (isBus(x) ? 'road' : 'rail') + ' · ' + fmt(x.track_miles * 1.609) + ' km' : fmt(x.miles) + ' mi · ' + fmt(x.miles * 1.609) + ' km'],
        ['Straight line', x.track_miles ? fmt(x.miles) + ' mi' : null], ['Time', 'est. ' + Math.floor(mins / 60) + 'h ' + String(mins % 60).padStart(2, '0') + 'm'],
        ['Service', esc(svcName(x.service))], ['Operator', esc(x.operator)], ['Date', fdate(x.date)], ['Status', esc(x.status)]]) +
      '<h3>' + rideKind(x) + '</h3><div class="route">' + esc(x.vehicle) + '</div>' +
      (spec ? '<div class="vspec">' + kv(specRows(spec)) + (spec.speed_note ? '<p class="note">' + esc(spec.speed_note) + '</p>' : '') +
        '<p class="note src">Specs: ' + srcLinks(spec) + '</p></div>' : '');
    panelStamp(x, placeOf(x.to, true));
    slotPlatform(x.vehicle, A.name, isBus(x));
  }
  // platform (or bus bay) in the panel slot with the vehicle's sprite and a station sign; no 3D model and no flyer
  function slotPlatform(vehicle, sign, bus) {
    disposeModel();
    slot.classList.remove('nogl');
    slot.setAttribute('aria-label', (bus ? 'Bus' : 'Train') + ' sprite: ' + vehicle);
    slot.innerHTML = '';
    var box = el('div', 'p-sprite p-train' + (bus ? ' bus' : ''), '<div class="sky"></div><div class="stn-sign">' + esc(sign) + '</div>');
    var im = trainImg(vehicle, null, 320, 120);
    if (im) {
      // fill the panel width (12 px margin each side), short of crowding the station sign
      var fit = function () {
        var w = im.naturalWidth || 1, h = im.naturalHeight || 1;
        var k = Math.min((box.clientWidth - 24) / w, Math.max(40, box.clientHeight - 96) / h);
        im.classList.toggle('shrunk', k < 1);
        im.style.setProperty('--sprite-scale', k);
        placeWires(im);
      };
      im.onload = function () { fit(); refits.push({ imgs: [im], fit: fit }); };
      box.appendChild(im);
    } else box.insertAdjacentHTML('beforeend', '<span class="nosprite">' + esc(vehicle) + '</span>');
    box.insertAdjacentHTML('beforeend', '<div class="plat" aria-hidden="true"></div>');
    box.setAttribute('data-wires', '');
    slot.appendChild(box);
  }
  // metro panel: the system's lines, each with its trains; the line picked on the map (or in Trips) is on the platform
  function renderMetroPanel() {
    var r = selMetro, sy = r.sys, l = r.line;
    $('#p-title').textContent = sy.city;
    $('#p-sub').innerHTML = '<span class="sw sq" style="background:' + l.color + '"></span>Metro · ' + plural(sy.lines.length, 'line', 'lines') +
      ' · ' + plural(metroVehicles([sy]).length, 'train type', 'train types') + (sy.country ? ' · ' + esc(sy.country) : '');
    legPicker(sy.lines, l, function (y) { return y.name; }, function (y) { selMetro = { metro: true, key: y.path || 'metro:' + y.id, sys: sy, line: y }; selArc = selMetro; renderMetroPanel(); },
      'line', 'Choose a line of this system');
    var body = $('#p-body');
    body.innerHTML = '<p class="note">Lines and trains ridden over the years; no dates or distances.</p>';
    sy.lines.forEach(function (y) {
      var sec = el('div', 'm-line' + (y === l ? ' cur' : ''),
        '<h3><span class="sw sq" style="background:' + y.color + '"></span>' + esc(y.name) + '</h3>' +
        '<div class="meta">' + esc(y.operator) + (y.path && own(D.paths, y.path) ? '' : ' · not on the map') + '</div>');
      var fl = el('div', 'fleet m-fleet');
      y.vehicles.forEach(function (v) {
        var it = el('span'), im = trainImg(v, null, 120, 24); it.title = v;
        if (im) it.appendChild(im);
        it.insertAdjacentHTML('beforeend', '<small>' + esc(v) + '</small>');
        fl.appendChild(it);
      });
      sec.appendChild(fl); body.appendChild(sec);
    });
    if (l.vehicles.length) slotPlatform(l.vehicles[0], l.name, false);
    else { disposeModel(); slot.innerHTML = ''; }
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
      var im = spriteImg(l.aircraft, paintKey(l), 'sprite', true);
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
    model = Plane.build(l.aircraft, paintFor(paintKey(l)));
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
      PlaneSprite.get(lg.aircraft, paintKey(lg), true).then(function (c) {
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
    var g = Plane.build(selLeg.aircraft, paintFor(paintKey(selLeg)));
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
  var lastLabels = 0, lastRescale = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    if (view !== 'globe' && panel.hidden) return;
    if (anim) {
      var t = Math.min(1, (now - anim.t0) / anim.dur), k = ease(t);
      ['lat', 'lon', 'dist'].forEach(function (p) { cam[p] = anim.from[p] + (anim.to[p] - anim.from[p]) * k; });
      updateCamera(); if (t >= 1) anim = null;
      // a long fly-in changes the altitude a hundredfold: keep the tubes from ballooning round the camera on the way
      if (anim && now - lastRescale > 250) { lastRescale = now; rescaleCheck(2.5); }
    } else if (!drag && (Math.abs(vel.lat) > 1e-3 || Math.abs(vel.lon) > 1e-3)) {
      cam.lat += vel.lat; cam.lon += vel.lon; vel.lat *= 0.92; vel.lon *= 0.92; updateCamera();
    }
    moveFlyer(now);
    if (mouse && !drag && renderer && !flat && chooser.hidden) {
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
  var flatC = $('#flat'), flatRoutes = [], flatMetroN = 0;
  function flatProj() {
    var W = innerWidth, top = isPhone() ? 60 : 56, bottom = isPhone() ? 60 : 0, H = innerHeight - top - bottom;
    // crop latitudes to 75N..55S and center on the Pacific (lon 180) since the routes span it
    var w = Math.min(W, H / 130 * 360 * 1.0), h = w / 360 * 130;
    var x0 = (W - w) / 2, y0 = top + (H - h) / 2, c0 = -30; // map left edge = lon -30 shifted (Pacific centered)
    var s = flatV.s, ox = flatV.ox, oy = flatV.oy;
    // P: lat/lon to screen through the zoom (flatV: screen = unzoomed * s + offset); Q: screen back to lat/lon
    return { W: W, Hs: innerHeight, x0: x0, y0: y0, w: w, h: h, c0: c0, s: s, ox: ox, oy: oy, top: top, bottom: bottom,
      P: function (lat, lon) { var L = ((lon - c0) % 360 + 360) % 360; return [(x0 + L / 360 * w) * s + ox, (y0 + (75 - lat) / 130 * h) * s + oy]; },
      Q: function (x, y) { return [75 - ((y - oy) / s - y0) / h * 130, c0 + ((x - ox) / s - x0) / w * 360]; } };
  }
  // flat map zoom and pan: scale s about a screen point, offset kept so the map never leaves a gap it could fill
  var flatV = { s: 1, ox: 0, oy: 0 }, FLAT_MAX = 4000, flatRAF = 0;
  function flatClamp() {
    flatV.s = Math.max(1, Math.min(FLAT_MAX, flatV.s));
    var pr = flatProj(), W = innerWidth, s = flatV.s, top = pr.top, bot = innerHeight - pr.bottom;
    var l = pr.x0 * s, r = (pr.x0 + pr.w) * s, t = pr.y0 * s, b = (pr.y0 + pr.h) * s;
    flatV.ox = r - l <= W ? (W - l - r) / 2 : Math.min(-l, Math.max(W - r, flatV.ox));
    flatV.oy = b - t <= bot - top ? (top + bot - t - b) / 2 : Math.min(top - t, Math.max(bot - b, flatV.oy));
  }
  function flatZoom(f, x, y) {
    var s0 = flatV.s; flatV.s = Math.max(1, Math.min(FLAT_MAX, s0 * f)); f = flatV.s / s0;
    flatV.ox = x - (x - flatV.ox) * f; flatV.oy = y - (y - flatV.oy) * f;
    flatClamp(); flatSoon();
  }
  function flatSoon() { if (!flatRAF) flatRAF = requestAnimationFrame(function () { flatRAF = 0; drawFlat(); }); }
  // frame a set of [lat, lon] points in the flat map (a selected ride), leaving room for the panel
  function flatFocus(ll) {
    flatV = { s: 1, ox: 0, oy: 0 };
    var pr = flatProj(), ps = ll.map(function (q) { return pr.P(q[0], q[1]); });
    var xs = ps.map(function (p) { return p[0]; }), ys = ps.map(function (p) { return p[1]; });
    var bw = Math.max(1, Math.max.apply(null, xs) - Math.min.apply(null, xs)), bh = Math.max(1, Math.max.apply(null, ys) - Math.min.apply(null, ys));
    var vw = innerWidth - (isPhone() ? 0 : 400), vh = innerHeight * (isPhone() ? 0.4 : 1) - 70;
    var sc = Math.max(1, Math.min(FLAT_MAX, 0.6 * Math.min(vw / bw, vh / bh)));
    var cx = (Math.max.apply(null, xs) + Math.min.apply(null, xs)) / 2, cy = (Math.max.apply(null, ys) + Math.min.apply(null, ys)) / 2;
    flatV = { s: sc, ox: vw / 2 - cx * sc, oy: 56 + (vh - 56 + 70) / 2 - cy * sc };
    flatClamp();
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
    // the world drawn straight from the vectors for just the part in view, at screen resolution (sharp at any zoom)
    var mx0 = Math.max(0, pr.x0 * pr.s + pr.ox), mx1 = Math.min(innerWidth, (pr.x0 + pr.w) * pr.s + pr.ox);
    var my0 = Math.max(0, pr.y0 * pr.s + pr.oy), my1 = Math.min(innerHeight, (pr.y0 + pr.h) * pr.s + pr.oy);
    if (mx1 - mx0 >= 1 && my1 - my0 >= 1) {
      var src = document.createElement('canvas'), nw = src.width = Math.ceil((mx1 - mx0) * k), nh = src.height = Math.ceil((my1 - my0) * k);
      var tl = pr.Q(mx0, my0), br = pr.Q(mx0 + nw / k, my0 + nh / k);
      drawWorld(src.getContext('2d'), nw, nh, { box: { n: tl[0], w: tl[1], s: br[0], e: br[1] } });
      ctx.imageSmoothingEnabled = false; ctx.drawImage(src, mx0, my0, nw / k, nh / k); ctx.imageSmoothingEnabled = true;
    }
    flatRoutes = [];
    var focus = hl.hover || hl.pinned;
    // trains: two-tone sleeper dashes (secondary underneath, primary dashes on top); buses: thin dots; upcoming: gaps
    rideRoutes(globeRides()).forEach(function (r) {
      var pts = (routePath(r) || pathLL(st(r.a), st(r.b))).map(function (q) { return pr.P(q[0], q[1]); }), c = opColors(r.operator);
      var on = selArc ? selArc.key === r.key : !focus, u = pixel ? PX : 1;
      var line = function () { ctx.beginPath(); pts.forEach(function (p, i) { if (i === 0 || Math.abs(p[0] - pts[i - 1][0]) > pr.w / 2) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); }); ctx.stroke(); };
      ctx.globalAlpha = on ? 1 : 0.18; ctx.lineCap = 'butt';
      if (r.bus) {
        ctx.strokeStyle = c.primary; ctx.lineWidth = pixel ? PX : 1.6; ctx.setLineDash(r.upcoming ? [u * 2, u * 5] : [u * 2, u * 3]); line();
      } else {
        ctx.lineWidth = pixel ? PX : 3;
        if (!r.upcoming) { ctx.strokeStyle = c.secondary; ctx.setLineDash([]); line(); }
        ctx.strokeStyle = c.primary; ctx.setLineDash(r.upcoming ? [u * 5, u * 5] : [u * 5, u * 4]); line();
      }
      ctx.globalAlpha = 1; ctx.setLineDash([]);
      flatRoutes.push({ r: r, pts: pts });
    });
    // metro lines: solid, in the line colour, thinner than rail
    flatMetroN = 0;
    globeMetros().forEach(function (r) {
      var pts = r.pts.map(function (q) { return pr.P(q[0], q[1]); });
      var on = selArc ? !!selArc.metro && selArc.sys === r.sys : !focus;
      ctx.globalAlpha = on ? 1 : 0.18; ctx.strokeStyle = r.line.color; ctx.lineWidth = pixel ? PX : 2; ctx.setLineDash([]);
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.beginPath(); pts.forEach(function (p, i) { if (i === 0 || Math.abs(p[0] - pts[i - 1][0]) > pr.w / 2) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); }); ctx.stroke();
      ctx.globalAlpha = 1; ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
      flatRoutes.push({ r: r, pts: pts }); flatMetroN++;
    });
    if (flat) window.__metroLinesDrawn = flatMetroN;
    routes(globeLegs()).forEach(function (r) {
      var pts = arcPathLL(r.a, r.b).map(function (q) { return pr.P(q[0], q[1]); });
      var on = selArc ? selArc.key === r.key : (!focus || r.airline === focus);
      ctx.strokeStyle = colorOf[r.airline]; ctx.globalAlpha = (on ? 1 : 0.18) * (r.est ? 0.5 : 1); ctx.lineWidth = pixel ? PX : r.est ? 1.4 : 2;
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
    var rank = apRank(globeLegs()), srank = apRank(globeRides()), texts = [];
    ctx.font = '700 11px ' + css('--font'); ctx.textBaseline = 'middle';
    // airports and stations ranked together (busiest keeps its code); stations get square markers
    var codes = Object.keys(rank).map(function (c) { return { c: c, n: rank[c], p: ap(c) }; })
      .concat(Object.keys(srank).map(function (c) { return { c: c, n: srank[c], p: st(c), st: true }; }))
      .sort(function (a, b) { return b.n - a.n; });
    // all dots first, then codes, so no dot covers a code
    codes.forEach(function (q) {
      var p = pr.P(q.p.lat, q.p.lon);
      ctx.fillStyle = css('--text'); ctx.beginPath();
      if (pixel) ctx.rect(Math.round(p[0] / PX - 1) * PX, Math.round(p[1] / PX - 1) * PX, 2 * PX, 2 * PX);
      else if (q.st) ctx.rect(p[0] - 2.5, p[1] - 2.5, 5, 5); else ctx.arc(p[0], p[1], 2.5, 0, 7);
      ctx.fill();
    });
    codes.forEach(function (q) {
      var c = q.c, p = pr.P(q.p.lat, q.p.lon);
      var b = [p[0] + 4, p[1] - 11, p[0] + 6 + ctx.measureText(c).width, p[1] - 3];
      if (boxHit(b, texts)) return;
      texts.push(b);
      ctx.lineWidth = 3; ctx.strokeStyle = css('--bg'); ctx.strokeText(c, p[0] + 5, p[1] - 7); ctx.fillText(c, p[0] + 5, p[1] - 7);
    });
  }
  function arcPathLL(a, b) { return pathLL(ap(a), ap(b)); }
  function pathLL(A, B) {
    var out = [], n = 48;
    var p1 = A.lat * DEG, l1 = A.lon * DEG, p2 = B.lat * DEG, l2 = B.lon * DEG;
    var d = 2 * Math.asin(Math.sqrt(Math.pow(Math.sin((p2 - p1) / 2), 2) + Math.cos(p1) * Math.cos(p2) * Math.pow(Math.sin((l2 - l1) / 2), 2)));
    for (var i = 0; i <= n; i++) {
      var f = i / n, s = Math.sin(d) || 1, a1 = Math.sin((1 - f) * d) / s, b1 = Math.sin(f * d) / s;
      var x = a1 * Math.cos(p1) * Math.cos(l1) + b1 * Math.cos(p2) * Math.cos(l2), y = a1 * Math.cos(p1) * Math.sin(l1) + b1 * Math.cos(p2) * Math.sin(l2), z = a1 * Math.sin(p1) + b1 * Math.sin(p2);
      out.push([Math.atan2(z, Math.hypot(x, y)) / DEG, Math.atan2(y, x) / DEG]);
    }
    return out;
  }
  // every route within the pick tolerance of a flat-map point, nearest first
  function flatPickAll(x, y) {
    var tol = isPhone() ? 14 : 9, found = [];
    flatRoutes.forEach(function (fr) {
      var bd = 1e9;
      for (var i = 1; i < fr.pts.length; i++) {
        var a = fr.pts[i - 1], b = fr.pts[i], dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy || 1;
        if (Math.abs(dx) > innerWidth * flatV.s / 2) continue; // the wrap seam
        var t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L));
        bd = Math.min(bd, Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy));
      }
      if (bd < tol) found.push({ r: fr.r, d: bd });
    });
    return found.sort(function (p, q) { return p.d - q.d; }).map(function (f) { return f.r; });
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
    flatV = { s: 1, ox: 0, oy: 0 };
    if (!renderer) $('#z-flat').hidden = true;
    if (on) drawFlat(); else window.__metroLinesDrawn = metroObjs.length;
    dirty = true;
  }
  // flat map: drag to pan, wheel / pinch / the +- buttons to zoom; a click that did not drag picks a route
  var fPtr = {}, fDrag = null, fPinch = null, fMoved = 0;
  flatC.addEventListener('pointerdown', function (e) {
    flatC.setPointerCapture(e.pointerId); fPtr[e.pointerId] = { x: e.clientX, y: e.clientY };
    var ids = Object.keys(fPtr);
    if (ids.length === 1) { fDrag = { x: e.clientX, y: e.clientY }; fMoved = 0; }
    if (ids.length === 2) { var a = fPtr[ids[0]], b = fPtr[ids[1]]; fPinch = { d: Math.hypot(a.x - b.x, a.y - b.y) }; fDrag = null; fMoved = 99; }
  });
  flatC.addEventListener('pointermove', function (e) {
    if (!fPtr[e.pointerId]) return;
    fPtr[e.pointerId] = { x: e.clientX, y: e.clientY };
    var ids = Object.keys(fPtr);
    if (fPinch && ids.length === 2) {
      var a = fPtr[ids[0]], b = fPtr[ids[1]], d = Math.hypot(a.x - b.x, a.y - b.y);
      flatZoom(d / Math.max(1, fPinch.d), (a.x + b.x) / 2, (a.y + b.y) / 2); fPinch.d = d; return;
    }
    if (fDrag) {
      var dx = e.clientX - fDrag.x, dy = e.clientY - fDrag.y; fMoved += Math.abs(dx) + Math.abs(dy);
      fDrag = { x: e.clientX, y: e.clientY };
      if (fMoved > 4 && flatV.s > 1) { flatV.ox += dx; flatV.oy += dy; flatClamp(); flatSoon(); hideTip(); }
    }
  });
  var fUp = function (e) { delete fPtr[e.pointerId]; if (Object.keys(fPtr).length < 2) fPinch = null; if (!Object.keys(fPtr).length) fDrag = null; };
  flatC.addEventListener('pointerup', fUp); flatC.addEventListener('pointercancel', fUp);
  flatC.addEventListener('wheel', function (e) { e.preventDefault(); flatZoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)), e.clientX, e.clientY); }, { passive: false });
  flatC.addEventListener('click', function (e) { if (fMoved > 6) return; mapClick(e.clientX, e.clientY, flatPickAll(e.clientX, e.clientY)); });
  flatC.addEventListener('mousemove', function (e) {
    var r = fDrag && fMoved > 4 || !chooser.hidden ? null : flatPick(e.clientX, e.clientY); flatC.style.cursor = r ? 'pointer' : flatV.s > 1 ? 'grab' : '';
    if (r) showTip(e.clientX, e.clientY, routeTip(r)); else hideTip();
  });
  flatC.addEventListener('mouseleave', hideTip);

  // ---------- HUD, legend, filters ----------
  function totals() {
    var ls = globeLegs(), rs = globeRides(), mi = 0, aps = dict(), sts = dict(), parts = [];
    ls.forEach(function (l) { mi += l.miles; aps[l.from] = aps[l.to] = 1; });
    rs.forEach(function (r) { mi += rideMi(r); sts[r.from] = sts[r.to] = 1; });
    // OpenStreetMap credit (ODbL) while ride paths are on the map
    $('#osm-credit').hidden = !rs.some(function (r) { return r.path; }) && !globeMetros().length;
    if (mode !== 'trains') parts.push(ls.length + ' flights', Object.keys(aps).length + ' airports');
    if (mode !== 'flights' && (D.rides || []).length) parts.push(rs.length + (rs.length === 1 ? ' ride' : ' rides'), Object.keys(sts).length + ' stations');
    $('#totals').innerHTML = '<b>' + fmt(mi) + ' mi</b><small>' + parts.join(' · ') + '</small>';
  }
  function legendItems() {
    var shown = dict(); globeLegs().forEach(function (l) { shown[l.airline] = 1; });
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
      // operators of the rides on the globe: a two-tone rail swatch (dotted for buses)
      // capped so the HUD stays small; the rest are summed up in one chip
      var ops = rideOps(), cap = mode === 'trains' ? 8 : 4;
      ops.slice(0, ops.length > cap + 1 ? cap : cap + 1).forEach(function (o) {
        var c = opColors(o.op);
        box.appendChild(el('span', 'chip op', '<i class="' + (o.bus ? 'bus' : 'rail') + '" style="--c1:' + c.primary + ';--c2:' + c.secondary + '"></i>' + esc(o.op)));
      });
      if (ops.length > cap + 1) {
        var more = el('span', 'chip op more', '+' + (ops.length - cap) + ' operators');
        more.title = ops.slice(cap).map(function (o) { return o.op; }).join(', ');
        box.appendChild(more);
      }
    });
  }
  function rideOps() {
    var m = dict(), out = [];
    globeRides().forEach(function (r) { if (!m[r.operator]) { m[r.operator] = { op: r.operator, n: 0, bus: true }; out.push(m[r.operator]); } m[r.operator].n++; if (!isBus(r)) m[r.operator].bus = false; });
    return out.sort(function (a, b) { return b.n - a.n; });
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
    var years = dict(); legs.concat(D.rides || []).forEach(function (l) { years[l.date.slice(0, 4)] = 1; });
    Object.keys(years).sort().reverse().forEach(function (y) { $('#f-year').appendChild(new Option(y, y)); });
    var byCount = dict(); legs.forEach(function (l) { byCount[l.airline] = (byCount[l.airline] || 0) + 1; });
    airlines.slice().sort().forEach(function (a) { $('#f-airline').appendChild(new Option(a, a)); });
    // no upcoming travel in the data (the public page never has any): nothing to choose
    $('#f-status').hidden = !legs.concat(D.rides || []).some(function (l) { return l.status === 'upcoming'; });
    document.querySelectorAll('#f-status button').forEach(function (b) {
      b.onclick = function () {
        F.status = b.dataset.v;
        document.querySelectorAll('#f-status button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
        refresh();
      };
    });
    $('#f-year').onchange = function () { F.year = this.value; refresh(); };
    $('#f-airline').onchange = function () { F.airline = this.value; refresh(); };
    // Flights / Trains / Both (only when there are rides)
    $('#f-mode').hidden = !(D.rides || []).length && !D.metros.length;
    document.querySelectorAll('#f-mode button').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.v === mode));
      b.onclick = function () { setMode(b.dataset.v); };
    });
    $('#filter-btn').onclick = function () {
      var o = $('#filters').classList.toggle('open'); this.setAttribute('aria-expanded', String(o));
    };
  }
  function setMode(m) {
    if (m === mode) return;
    mode = m; localStorage.setItem('flights-mode', m);
    document.querySelectorAll('#f-mode button').forEach(function (x) { x.setAttribute('aria-pressed', String(x.dataset.v === m)); });
    refresh();
  }
  function refresh() {
    closePanel();
    totals(); buildLegend();
    if (renderer) { buildArcs(); buildLabels(); dirty = true; }
    if (flat) drawFlat();
    renderPage();
  }

  // ---------- views ----------
  var PAGES = ['trips', 'stats', 'passport', 'stampbook', 'hangar', 'railyard', 'busdepot'], DEPOTS = { hangar: 'Hangar', railyard: 'Rail yard', busdepot: 'Bus depot' };
  function renderPage() {
    if (view === 'trips') renderTrips();
    if (view === 'stats') renderStats();
    if (view === 'passport') renderPassport();
    if (view === 'stampbook') renderStampBook();
    if (view === 'hangar') renderHangar();
    if (view === 'railyard') renderYard();
    if (view === 'busdepot') renderDepot();
  }
  // the stamp book is a page of its own (/stampbook/), loaded the first time its tab opens and then kept as it is.
  // Somebody looking at a shared link has no book there, so no tab either.
  var SHARED = /^\/s\//.test(location.pathname);
  // On Max's own page the stamp book asks for a login: its tab is only there in a browser that has been in it (it leaves its trips in localStorage)
  var NOBOOK = SHARED || !document.getElementById('tt-header') && !stored('stampbook-trips');
  function stored(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  if (NOBOOK) $('#tab-stampbook').hidden = true;
  function renderStampBook(at) { // at: '#trip=name' opens that trip's book
    var box = $('#view-stampbook'), f = box.firstChild;
    if (f) { if (at) f.contentWindow.location.replace('/stampbook/' + at); return; }
    f = document.createElement('iframe');
    f.src = '/stampbook/' + (at || ''); f.title = 'Stamp book';
    box.appendChild(f);
  }
  // a button to the stamp book of a trip, or null when it has none. The stamp book leaves the names of its trip books in localStorage
  function bookLink(name) {
    var L = null;
    try { L = SHARED ? null : JSON.parse(localStorage.getItem('stampbook-trips')); } catch (e) { /* no storage: no links */ }
    if (!Array.isArray(L) || L.indexOf(name) < 0) return null;
    var b = el('button', 'linkish book-link', 'Open its stamp book →');
    b.type = 'button'; b.setAttribute('aria-label', 'Open the stamp book of ' + name);
    b.onclick = function () { renderStampBook('#trip=' + encodeURIComponent(name)); location.hash = 'stampbook'; setView('stampbook'); };
    return b;
  }
  function setView(v) {
    view = v;
    document.body.classList.toggle('view-stamps', v === 'stampbook');
    if (v !== 'stampbook') document.body.classList.remove('book-full'); // set by the stamp book itself (setFull)
    document.querySelectorAll('.tabs a').forEach(function (a) { if (a.dataset.view === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    PAGES.forEach(function (p) { $('#view-' + p).hidden = v !== p; });
    // the Hangar / Rail yard / Bus depot dropdown: its button shows the current one of the three
    var dd = DEPOTS[v];
    $('#dd-label').textContent = dd || 'Hangar';
    $('#dd-btn').classList.toggle('cur', !!dd);
    if (dd) $('#dd-btn').setAttribute('aria-current', 'page'); else $('#dd-btn').removeAttribute('aria-current');
    ddOpen(false);
    document.body.classList.toggle('view-page', v !== 'globe');
    if (v !== 'globe') closePanel();
    renderPage();
    hideTip(); dirty = true;
  }
  function route() {
    var h = location.hash.replace('#', '');
    if (h === 'seats') h = 'hangar'; // the old Seat maps page: seat maps now live in the hangar's plane cards
    if ((h === 'railyard' || h === 'busdepot') && !rideKinds()[h === 'railyard' ? 'train' : 'bus']) h = 'hangar';
    if (h === 'stampbook' && NOBOOK) h = 'globe';
    setView(PAGES.indexOf(h) >= 0 ? h : 'globe');
  }

  // dropdown (disclosure pattern): button toggles a list of links; arrows move between them, Escape closes
  var ddBtn = $('#dd-btn'), ddMenu = $('#dd-menu');
  function ddItems() { return [].slice.call(ddMenu.querySelectorAll('a')).filter(function (a) { return !a.hidden; }); }
  function ddOpen(on, focusFirst) {
    ddMenu.hidden = !on; ddBtn.setAttribute('aria-expanded', String(on));
    if (on && focusFirst) { var it = ddItems(), cur = it.filter(function (a) { return a.dataset.view === view; })[0] || it[0]; if (cur) cur.focus(); }
  }
  ddBtn.addEventListener('click', function (e) { ddOpen(ddMenu.hidden, e.detail === 0); });
  ddBtn.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); ddOpen(true, true); }
  });
  ddMenu.addEventListener('keydown', function (e) {
    var it = ddItems(), i = it.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); it[(i + (e.key === 'ArrowDown' ? 1 : it.length - 1)) % it.length].focus(); }
    else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); it[e.key === 'Home' ? 0 : it.length - 1].focus(); }
    else if (e.key === 'Escape') { e.stopPropagation(); ddOpen(false); ddBtn.focus(); }
    else if (e.key === 'Tab') ddOpen(false);
  });
  ddMenu.addEventListener('click', function () { ddOpen(false); });
  document.addEventListener('pointerdown', function (e) { if (!ddMenu.hidden && !e.target.closest('#dd')) ddOpen(false); });
  // which ride kinds exist at all (Rail yard / Bus depot entries are hidden without them)
  function vehKind(r) {
    var k = null;
    try { k = window.TrainSprite && TrainSprite.kind ? TrainSprite.kind(r.vehicle) : null; } catch (e) { k = null; }
    return k === 'bus' || k === 'train' ? k : (r.service === 'bus' ? 'bus' : 'train');
  }
  function rideKinds() { var k = dict(); (D && D.rides || []).forEach(function (r) { k[vehKind(r)] = 1; }); if (D && D.metros && D.metros.length) k.train = 1; return k; }

  function renderTrips() {
    var box = $('#view-trips'), ls = filtered(), inF = new Set(ls), wrap = el('div', 'wrap');
    var trips = D.trips.map(function (t) { return { name: t.name, legs: t.legs.map(function (i) { return legs[i]; }).filter(function (l) { return inF.has(l); }) }; })
      .filter(function (t) { return t.legs.length; });
    var inTrip = new Set(); trips.forEach(function (t) { t.legs.forEach(function (l) { inTrip.add(l); }); });
    var loose = ls.filter(function (l) { return !inTrip.has(l); });
    if (loose.length) trips.push({ name: 'Other flights', legs: loose });
    trips.forEach(function (t) { t.legs.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; }); });
    trips.sort(function (a, b) { return a.legs[0].date < b.legs[0].date ? 1 : -1; });
    var rides = ridesFiltered();
    if (!trips.length && !rides.length && !D.metros.length) wrap.appendChild(el('p', 'empty', 'No flights match the filters.'));
    trips.forEach(function (t) {
      var mi = t.legs.reduce(function (s, l) { return s + l.miles; }, 0), a = t.legs[0].date, b = t.legs[t.legs.length - 1].date;
      var c = el('section', 'trip');
      c.appendChild(el('h3', null, esc(t.name)));
      c.appendChild(el('div', 'meta', fdate(a) + (a !== b ? ' – ' + fdate(b) : '') + ' · ' + t.legs.length + (t.legs.length > 1 ? ' legs' : ' leg') + ' · ' + fmt(mi) + ' mi'));
      var bl = bookLink(t.name); if (bl) c.appendChild(bl);
      t.legs.forEach(function (l) {
        var row = el('button', 'leg' + (l.status === 'upcoming' ? ' up' : ''),
          '<span class="sw" style="background:' + colorOf[l.airline] + '" title="' + esc(l.airline) + '"></span>' +
          '<span class="mut">' + fdate(l.date) + '</span><b>' + esc(l.flight) + (l.est ? '<small class="est" title="Estimated: reconstructed from memory and schedules">est.</small>' : '') + '</b>' +
          '<span>' + esc(l.from) + ' → ' + esc(l.to) + ' <span class="mut">' + esc(ap(l.from).city) + ' → ' + esc(ap(l.to).city) + '</span></span>' +
          '<span class="r ac mut">' + esc(l.aircraft) + '</span>');
        if (pixel) row.insertBefore(spriteImg(l.aircraft, paintKey(l), 'sprite sprite-sm'), row.children[3]);
        row.setAttribute('aria-label', l.flight + ' ' + l.airline + ', ' + l.from + ' to ' + l.to + ', ' + fdate(l.date) + ', ' + l.aircraft + ', ' + l.status + (l.est ? ', estimated' : ''));
        row.onclick = function () { openLeg(l); };
        c.appendChild(row);
      });
      wrap.appendChild(c);
    });
    if (rides.length) wrap.appendChild(ridesSection(rides));
    if (D.metros.length) wrap.appendChild(metrosSection());
    box.innerHTML = ''; box.appendChild(wrap);
  }
  // Trips: "Trains & buses", one card per year, newest first
  function ridesSection(rides) {
    var sec = el('section', 'rides-sec'), years = dict();
    sec.appendChild(el('h2', 'sec-h', 'Trains &amp; buses'));
    rides.forEach(function (x) { (years[x.date.slice(0, 4)] = years[x.date.slice(0, 4)] || []).push(x); });
    Object.keys(years).sort().reverse().forEach(function (y) {
      var rs = years[y].slice().sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });
      var mi = rs.reduce(function (s, x) { return s + rideMi(x); }, 0), c = el('section', 'trip rides');
      c.appendChild(el('h3', null, esc(y)));
      c.appendChild(el('div', 'meta', rs.length + (rs.length > 1 ? ' rides' : ' ride') + ' · ' + fmt(mi) + ' mi'));
      rs.forEach(function (x) {
        var row = el('button', 'ride' + (x.status === 'upcoming' ? ' up' : ''),
          '<span class="sw sq" style="background:' + opColors(x.operator).primary + '" title="' + esc(x.operator) + '"></span>' +
          '<span class="mut">' + fdate(x.date) + '</span><b>' + esc(x.train) + '</b>' +
          '<span class="tp"></span>' +
          '<span class="rt">' + esc(st(x.from).name) + ' → ' + esc(st(x.to).name) + '</span>' +
          '<span class="r mi mut">' + fmt(rideMi(x)) + ' mi</span>');
        var im = trainImg(x.vehicle, 'sprite-xs', isPhone() ? 60 : 72, 18);
        if (im) row.querySelector('.tp').appendChild(im);
        row.setAttribute('aria-label', x.train + ' ' + x.operator + ', ' + st(x.from).name + ' to ' + st(x.to).name + ', ' + fdate(x.date) + ', ' + fmt(rideMi(x)) + ' miles, ' + x.status);
        row.onclick = function () { openRide(x); };
        c.appendChild(row);
      });
      sec.appendChild(c);
    });
    return sec;
  }
  // Trips: "Metros", one card per city: a row per line (colour, name, operator, its trains); a row opens the system
  function metrosSection() {
    var sec = el('section', 'metros-sec');
    sec.appendChild(el('h2', 'sec-h', 'Metros'));
    D.metros.forEach(function (sy) {
      var c = el('section', 'trip metro-city');
      c.appendChild(el('h3', null, esc(sy.city)));
      c.appendChild(el('div', 'meta', plural(sy.lines.length, 'line', 'lines') + ' · ' + plural(metroVehicles([sy]).length, 'train type', 'train types') + (sy.country ? ' · ' + esc(sy.country) : '')));
      sy.lines.forEach(function (l) {
        var row = el('button', 'metro-line',
          '<span class="sw sq" style="background:' + l.color + '"></span><b>' + esc(l.name) + '</b><span class="mut op">' + esc(l.operator) + '</span>' +
          '<span class="tps"></span><span class="vs mut">' + esc(l.vehicles.join(' · ')) + '</span>');
        l.vehicles.forEach(function (v) { var im = trainImg(v, 'sprite-xs', isPhone() ? 60 : 72, 18); if (im) { im.title = v; row.querySelector('.tps').appendChild(im); } });
        row.setAttribute('aria-label', l.name + ', ' + l.operator + ', ' + sy.city + (l.vehicles.length ? ': ' + l.vehicles.join(', ') : ''));
        row.onclick = function () { openMetro(sy, l); };
        c.appendChild(row);
      });
      sec.appendChild(c);
    });
    return sec;
  }
  function openMetro(sy, l) {
    location.hash = 'globe';
    setView('globe');
    if (mode === 'flights') setMode('both');
    var r = metroRoutes().filter(function (q) { return q.line === l; })[0] || { metro: true, key: 'metro:' + l.id, sys: sy, line: l };
    selectMetro(r);
  }
  function openRide(x) {
    location.hash = 'globe';
    setView('globe');
    if (mode === 'flights') setMode('both');
    var r = rideRoutes(globeRides()).filter(function (q) { return q.rides.indexOf(x) >= 0; })[0];
    if (r) selectRoute(r, x);
  }
  function openLeg(l) {
    location.hash = 'globe';
    setView('globe');
    if (mode === 'trains') setMode('both');
    var r = routes(filtered()).filter(function (x) { return x.legs.indexOf(l) >= 0; })[0];
    if (r) selectRoute(r, l);
  }

  // ---------- stats ----------
  function niceMax(v) { if (v <= 0) return 1; var p = Math.pow(10, Math.floor(Math.log10(v))), m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p; }
  function svg(w, h, body) { return '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img">' + body + '</svg>'; }
  function barPath(x, y, w, h, r) { r = Math.min(r, w / 2, h); return 'M' + x + ',' + (y + h) + 'V' + (y + r) + 'Q' + x + ',' + y + ' ' + (x + r) + ',' + y + 'H' + (x + w - r) + 'Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) + 'V' + (y + h) + 'Z'; }
  function stackedYears(ls, val, unit) {
    var yrs = dict(), order = airlines.slice(), none = dict();
    ls.forEach(function (l) { var y = l.date.slice(0, 4); yrs[y] = yrs[y] || dict(); var k = slotOf[l.airline] ? l.airline : 'Other'; yrs[y][k] = (yrs[y][k] || 0) + val(l); });
    var ys = Object.keys(yrs).sort();
    if (!ys.length) return '<p class="empty">No data</p>';
    var all = []; for (var y = +ys[0]; y <= +ys[ys.length - 1]; y++) all.push(String(y));
    var keys = order.filter(function (a) { return slotOf[a]; }).concat(['Other']);
    var tot = all.map(function (y) { return keys.reduce(function (s, k) { return s + ((yrs[y] || none)[k] || 0); }, 0); });
    var W = 460, H = 220, L = 40, B = 22, T = 8, max = niceMax(Math.max.apply(null, tot)), bw = Math.min(34, (W - L) / all.length * 0.62);
    var out = '';
    for (var g = 0; g <= 4; g++) { var gy = T + (H - T - B) * (1 - g / 4); out += '<line class="grid" x1="' + L + '" x2="' + W + '" y1="' + gy + '" y2="' + gy + '"/><text x="' + (L - 6) + '" y="' + (gy + 4) + '" text-anchor="end">' + fmt(max * g / 4 / (max >= 10000 ? 1000 : 1)) + (max >= 10000 ? 'k' : '') + '</text>'; }
    all.forEach(function (y, i) {
      var cx = L + (W - L) * (i + 0.5) / all.length, x = cx - bw / 2, base = H - B, segs = keys.filter(function (k) { return (yrs[y] || none)[k]; });
      segs.forEach(function (k, j) {
        var v = yrs[y][k], h = v / max * (H - T - B), top = base - h, col = k === 'Other' ? css('--other') : colorOf[k];
        var d = j === segs.length - 1 ? barPath(x, top, bw, h, 4) : 'M' + x + ',' + top + 'h' + bw + 'v' + h + 'h' + (-bw) + 'Z';
        out += '<path class="mk" d="' + d + '" fill="' + col + '" data-tip="' + esc('<b>' + esc(y) + ' · ' + esc(k) + '</b>' + fmt(v) + ' ' + unit + ' of ' + fmt(tot[i])) + '"/>';
        base = top;
      });
      out += '<text x="' + cx + '" y="' + (H - 6) + '" text-anchor="middle">' + (all.length > 8 ? "'" + esc(y.slice(2)) : esc(y)) + '</text>';
    });
    return svg(W, H, out);
  }

  var statSort = 'flights';
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function monthOf(d) { return isDate(d) ? MON[+d.slice(5, 7) - 1] + ' ' + d.slice(0, 4) : esc(d); } // HTML-safe, like fdate
  function shortType(t) { return t.replace(/^(Airbus|Boeing|Embraer|Bombardier) /, ''); }
  function lengthOf(t) { var r = window.Plane ? Plane.spec(t) : null; return (r && (r.length_m || r.params && r.params.fuselage_length)) || 30; }
  // legs grouped by key: [{key, legs, n, mi}], sorted by the Stats sort (flights or miles)
  function groupLegs(ls, key) {
    var m = dict();
    ls.forEach(function (l) { var k = key(l), g = m[k] || (m[k] = { key: k, legs: [], n: 0, mi: 0 }); g.legs.push(l); g.n++; g.mi += l.track_miles || l.miles; });
    return Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) {
      return statSort === 'miles' ? b.mi - a.mi || b.n - a.n : b.n - a.n || b.mi - a.mi;
    });
  }
  function topKey(ls, key) { return groupLegs(ls, key)[0].key; }
  // HTML-safe (monthOf)
  function spanOf(ls) {
    var ds = ls.map(function (l) { return l.date; }).sort(), a = monthOf(ds[0]), b = monthOf(ds[ds.length - 1]);
    return a === b ? a : a + ' – ' + b;
  }
  function shareBar(g, tot, color, unit) {
    var f = statSort === 'miles' ? g.mi / tot.mi : g.n / tot.n;
    return '<div class="share" title="' + Math.round(f * 100) + '% of ' + (statSort === 'miles' ? 'miles' : unit || 'flights') + '"><i style="width:' +
      Math.max(1, f * 100).toFixed(1) + '%' + (color ? ';background:' + color : '') + '"></i></div>';
  }
  function totalsText(g, unit) { return '<b>' + g.n + '</b> ' + (unit || 'flight') + (g.n === 1 ? '' : 's') + ' · <b>' + fmt(g.mi) + '</b> mi'; }

  // ---------- tomotravel: ask for a missing 3D model / livery ----------
  // only on a friend's own page there (its header bar is #tt-header; share links and Max's page have none).
  // POST /requests stores it; Max gets a daily email of new ones.
  function requestBox(type, airline) {
    if (!document.getElementById('tt-header') || !window.Plane) return null;
    var s = type && type !== 'Unknown' ? Plane.spec(type) : null;
    var noModel = !!type && type !== 'Unknown' && (!s || s.name === Plane.GENERIC_NAME);
    var noLivery = !!airline && !(Plane.livery && Plane.livery(airline));
    if (!noModel && !noLivery) return null;
    var wants = noModel && noLivery ? 'both' : noModel ? 'model' : 'livery';
    var what = { model: 'a 3D model of the ' + type, livery: 'the ' + airline + ' livery', both: 'a 3D model of the ' + type + ' in ' + airline + ' colours' }[wants];
    var box = el('div', 'req-box');
    box.innerHTML = '<p class="note">' + (noModel ? 'No 3D model of this type yet' : 'No ' + esc(airline) + ' livery yet') + (noModel && noLivery ? ', and no ' + esc(airline) + ' livery' : '') +
      '. </p><button type="button" class="linkish req-open">Request ' + esc(what) + ' →</button>' +
      '<form class="req-form" hidden><label>Note (optional) <input name="note" maxlength="300" placeholder="e.g. a link to a photo"></label>' +
      '<button type="submit">Send request</button></form><p class="note req-msg" role="status"></p>';
    var f = box.querySelector('form'), msg = box.querySelector('.req-msg'), open = box.querySelector('.req-open');
    open.onclick = function () { open.hidden = true; f.hidden = false; f.note.focus(); };
    f.onsubmit = function (e) {
      e.preventDefault();
      var btn = f.querySelector('button'); btn.disabled = true;
      var body = new URLSearchParams({ wants: wants, aircraft: noModel || type !== 'Unknown' ? type : '', airline: airline || '', note: f.note.value });
      fetch('/requests', { method: 'POST', body: body, credentials: 'same-origin' }).then(function (r) {
        return r.ok ? r.json() : r.text().then(function (t) { throw new Error(t || r.status); });
      }).then(function (j) {
        f.hidden = true; msg.textContent = j.stored ? 'Requested. Thanks!' : 'Already requested.';
      }).catch(function (err) { btn.disabled = false; msg.textContent = 'Could not send: ' + err.message; });
    };
    return box;
  }

  // ---------- seat maps: pixel cabin plans at true scale (seats/seatmap.js, layouts in seats/seatmaps.json) ----------
  var SM = window.SEATMAPS || { configs: {}, use: {} }, CABIN = { F: 'First', J: 'Business', W: 'Premium economy', Y: 'Economy' };
  var SEAT_CONF = { confirmed: 'Boarding pass or check-in', assigned: 'Picked at booking', estimated: 'Estimated (from memory)' };
  if (window.SeatMap && window.AIRCRAFT) SeatMap.aircraft = window.AIRCRAFT;
  if (window.SeatMap && SM.cabins) SeatMap.cabins = SM.cabins;
  function seatCfg(l) { return window.SeatMap && l.aircraft !== 'Unknown' ? SeatMap.pick(SM, l.airline, l.aircraft, l.date, l.seat) : null; }
  function cfgId(cfg) { for (var k in SM.configs) if (SM.configs[k] === cfg) return k; return ''; }
  // the map as a canvas; rot: nose right (turned 90° clockwise) instead of nose up. Returns {canvas, map, toMap(x, y)}
  function seatCanvas(cfg, mine, rot) {
    var m = SeatMap.draw(cfg, { mine: mine, dark: isDark() }), c = m.canvas;
    if (!rot) return { canvas: c, map: m, toMap: function (x, y) { return [x, y]; } };
    var r = document.createElement('canvas'); r.width = c.height; r.height = c.width;
    var g = r.getContext('2d'); g.imageSmoothingEnabled = false; g.translate(c.height, 0); g.rotate(Math.PI / 2); g.drawImage(c, 0, 0);
    return { canvas: r, map: m, toMap: function (x, y) { return [y, c.height - x]; } };
  }
  function seatTip(cv, sc, k, info) {
    cv.addEventListener('mousemove', function (e) {
      var b = cv.getBoundingClientRect(), p = sc.toMap((e.clientX - b.left) / k, (e.clientY - b.top) / k), s = sc.map.hit(p[0], p[1]);
      if (!s) { hideTip(); return; }
      showTip(e.clientX, e.clientY, '<b>' + esc(s.id) + '</b> · ' + CABIN[s.cabin] + (s.deck && sc.map.fit.length > 1 ? ' · ' + esc(s.deck) : '') + info(s));
    });
    cv.addEventListener('mouseleave', hideTip);
  }
  // panel: a nose-right strip of the cabin at 2x, scrolled so my seat is in view
  function mountPanelSeat(cfg, l) {
    var box = $('#p-seatmap'), k = 2, sc = seatCanvas(cfg, l.seat ? [l.seat] : [], true), cv = sc.canvas;
    cv.className = 'seatmap'; cv.style.width = cv.width * k + 'px';
    cv.setAttribute('role', 'img');
    cv.setAttribute('aria-label', 'Seat map of ' + (cfg.name || l.aircraft) + (l.seat ? ', seat ' + l.seat + ' highlighted' : ''));
    box.appendChild(cv);
    seatTip(cv, sc, k, function () { return ''; });
    var s = l.seat && sc.map.find(l.seat);
    if (s) requestAnimationFrame(function () { box.scrollLeft = (sc.canvas.width - s.y - s.h / 2) * k - box.clientWidth / 2; });
    else if (l.seat) box.insertAdjacentHTML('afterend', '<p class="note">Seat ' + esc(l.seat) + ' is not on this layout (the aircraft may have had another cabin)</p>');
    $('#p-seat-link').addEventListener('click', function () { cardFrom = this; var p = paintKey(l); planeCard(l.aircraft, p, filtered().filter(function (x) { return x.aircraft === l.aircraft && paintKey(x) === p; })); });
  }
  // seat maps in the plane card: one nose-right cabin strip per layout these legs flew (1 px = 3 in, at 2x), my seats lit,
  // scrolled to the first of them, with the legs and seats under it
  function seatSection(ls) {
    var by = dict(), order = [], k = 2;
    ls.forEach(function (l) {
      var cfg = seatCfg(l);
      if (!cfg) return;
      var id = cfgId(cfg);
      if (!by[id]) { by[id] = { cfg: cfg, legs: [] }; order.push(id); }
      by[id].legs.push(l);
    });
    if (!order.length) return null;
    var sec = el('section', 'card-seats', '<h3>Seat map' + (order.length > 1 ? 's' : '') + '</h3>');
    order.forEach(function (id) {
      var g = by[id], cfg = g.cfg, mine = [];
      g.legs.forEach(function (l) { if (l.seat) mine.push({ seat: l.seat, leg: l }); });
      var sc = seatCanvas(cfg, mine, true), cv = sc.canvas, fig = el('figure', 'seat-strip');
      var cabs = [];
      cfg.decks.forEach(function (d) { d.sections.forEach(function (x) { if (x.cabin && CABIN[x.cabin] && cabs.indexOf(x.cabin) < 0) cabs.push(x.cabin); }); });
      fig.innerHTML = '<figcaption><b>' + esc(cfg.name || cfg.type) + '</b><span class="seat-cabs">' + 'FJWY'.split('').filter(function (c) { return cabs.indexOf(c) >= 0; }).map(function (c) {
        return '<span><i style="background:' + sc.map.colors[c][0] + '"></i>' + CABIN[c] + '</span>'; }).join('') + '<span><i class="k-mine"></i>my seat</span></span></figcaption>';
      cv.className = 'seatmap'; cv.style.width = cv.width * k + 'px';
      cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', 'Seat map: ' + (cfg.name || cfg.type) + (mine.length ? '; my seats ' + mine.map(function (m) { return m.seat; }).join(', ') : ''));
      var pic = el('div', 'p-seatmap'); pic.appendChild(cv); fig.appendChild(pic);
      seatTip(cv, sc, k, function (s) {
        return s.mine.length ? '<br>' + s.mine.map(function (m) { return esc(m.leg.flight) + ' · ' + fdate(m.leg.date) + (m.leg.seat_conf === 'estimated' ? ' (est.)' : ''); }).join('<br>') : '';
      });
      var first = mine.length && sc.map.find(mine[0].seat);
      if (first) requestAnimationFrame(function () { pic.scrollLeft = (sc.canvas.width - first.y - first.h / 2) * k - pic.clientWidth / 2; });
      var list = g.legs.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).map(function (l) {
        return '<li><span class="st' + (l.seat ? '' : ' none') + '">' + (l.seat ? esc(l.seat) : '–') + '</span>' + esc(l.flight) + ' ' + esc(l.from) + '→' + esc(l.to) +
          '<small>' + fdate(l.date) + (l.seat_conf === 'estimated' ? ' · est.' : l.seat_conf === 'assigned' ? ' · booked' : '') + '</small></li>';
      }).join('');
      fig.insertAdjacentHTML('beforeend', '<ul class="seat-legs">' + list + '</ul>');
      sec.appendChild(fig);
    });
    return sec;
  }

  // the hangar page: one parking stand per airline x type flown, all at the same scale
  // ---------- passport: one ink stamp per city, in a booklet that turns its pages ----------
  // airports whose own "city" is a suburb or an airport name -> the city they serve (public facts, any airport)
  var AP_CITY = dict();
  ('New York:JFK LGA EWR|Tokyo:HND NRT|Osaka:KIX ITM|Sapporo:CTS OKD|Nagoya:NGO NKM|Seoul:ICN GMP|Taipei:TPE TSA|Chicago:ORD MDW|Washington:DCA IAD|' +
    'London:LHR LGW STN LTN LCY SEN|Paris:CDG ORY BVA|Milan:MXP LIN BGY|Rome:FCO CIA|Moscow:SVO DME VKO ZIA|Istanbul:IST SAW|Dubai:DXB DWC|' +
    'Shanghai:PVG SHA|Beijing:PEK PKX|Bangkok:BKK DMK|Jakarta:CGK HLP|Kuala Lumpur:KUL SZB|Dallas:DFW DAL|Houston:IAH HOU|Seattle:SEA PAE|' +
    'Toronto:YYZ YTZ|Montreal:YUL|São Paulo:GRU CGH VCP|Rio de Janeiro:GIG SDU|Buenos Aires:EZE AEP|Mexico City:MEX NLU|Honolulu:HNL|Kona:KOA|' +
    'Stockholm:ARN BMA|Oslo:OSL|Cincinnati:CVG|Manila:MNL|Tel Aviv:TLV|Zurich:ZRH').split('|').forEach(function (x) {
    var q = x.split(':'); q[1].split(' ').forEach(function (c) { AP_CITY[c] = q[0]; });
  });
  function placeOf(code, ground) {
    var s = ground ? st(code) : ap(code);
    var name = ground ? s.city || s.name : AP_CITY[code] || String(s.city || code).replace(/\s*\(.*$/, '').replace(/,.*$/, '');
    return { name: String(name), country: String(s.country || ''), lat: +s.lat, lon: +s.lon };
  }
  var regionNames = null;
  try { regionNames = new Intl.DisplayNames(['en'], { type: 'region' }); } catch (e) { /* old browser: show the code */ }
  function countryName(c) {
    if (c === 'HK') return 'Hong Kong';
    if (c === 'MO') return 'Macau';
    try { return regionNames && /^[A-Z]{2}$/.test(c) ? regionNames.of(c) : c; } catch (e) { return c; }
  }
  function nextDay(d) { return new Date(Date.parse(d + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10); }
  // the cities the current filters leave: {name, country, n arrivals, first, last, est, by: {plane, train, bus, metro}, transit}.
  // A stop between two flights is a connection, not a visit: the next flight leaves on the same day (or the day after a
  // long flight, which can land a day later) and does not go back where the first one came from.
  // Data has departure dates only, so stamps show months.
  function passportCities() {
    var m = dict(), past = function (x) { return x.status !== 'upcoming'; };
    var at = function (p) {
      var k = p.name.toLowerCase() + '|' + p.country;
      return m[k] || (m[k] = { name: p.name, country: p.country, lat: p.lat, lon: p.lon, n: 0, first: null, last: null, est: false, by: dict(), ap: dict(), stay: false, conn: 0 });
    };
    var seen = function (c, x, kind) {
      c.stay = true; c.by[kind] = 1;
      if (!c.first || x.date < c.first) { c.first = x.date; c.est = !!x.est; }
      if (!c.last || x.date > c.last) c.last = x.date;
    };
    var all = legs.filter(past), from = dict(), through = new Set(), onward = new Set();
    all.forEach(function (l) { var k = at0(l.from) + '|' + l.date; (from[k] = from[k] || []).push(l); });
    function at0(code) { var p = placeOf(code); return p.name.toLowerCase() + '|' + p.country; }
    all.forEach(function (l) {
      var here = at0(l.to), back = at0(l.from), next = from[here + '|' + l.date] || [];
      if (l.miles >= 2500) next = next.concat(from[here + '|' + nextDay(l.date)] || []);
      next.forEach(function (b) { if (b !== l && at0(b.to) !== back) { through.add(l); onward.add(b); } });
    });
    filtered().filter(past).forEach(function (l) {
      var a = at(placeOf(l.from)), b = at(placeOf(l.to));
      a.ap[l.from] = (a.ap[l.from] || 0) + 1; b.ap[l.to] = (b.ap[l.to] || 0) + 1;
      if (!onward.has(l)) seen(a, l, 'plane');
      if (through.has(l)) { b.conn++; if (!b.connDate || l.date < b.connDate) { b.connDate = l.date; b.connEst = !!l.est; } }
      else { seen(b, l, 'plane'); if (a !== b) b.n++; }
    });
    ridesFiltered().filter(past).forEach(function (r) {
      var a = at(placeOf(r.from, true)), b = at(placeOf(r.to, true)), kind = isBus(r) ? 'bus' : 'train';
      seen(a, r, kind); seen(b, r, kind); if (a !== b) b.n++;
    });
    // metros have no dates, so they only count when nothing is filtered
    if (F.status !== 'upcoming' && F.year === 'all' && F.airline === 'all') D.metros.forEach(function (sy) {
      var c = at({ name: sy.city, country: sy.country, lat: NaN, lon: NaN }); c.stay = true; c.by.metro = 1;
    });
    return Object.keys(m).map(function (k) {
      var c = m[k];
      c.transit = !c.stay;
      c.codes = Object.keys(c.ap).sort(function (a, b) { return c.ap[b] - c.ap[a]; }); // airports used there, most used first
      if (c.transit) { c.first = c.connDate; c.est = c.connEst; c.by.plane = 1; }
      return c;
    });
  }

  var INKS = ['#1f3f8f', '#a3262e', '#1d6b47', '#5b2f83', '#0f6674', '#8a4a12'];
  var STAMP_SHAPES = [ // outline at scale s, and the text width it leaves
    { w: 102, d: function (s) { return '<circle r="' + 66 * s + '"/>'; } },
    { w: 156, d: function (s) { var w = 88 * s, h = 58 * s; return '<rect x="' + -w + '" y="' + -h + '" width="' + 2 * w + '" height="' + 2 * h + '" rx="6"/>'; } },
    { w: 146, d: function (s) { return '<ellipse rx="' + 94 * s + '" ry="' + 64 * s + '"/>'; } },
    { w: 146, d: function (s) { return poly([[-94, 0], [-62, -60], [62, -60], [94, 0], [62, 60], [-62, 60]], s); } },
    { w: 154, d: function (s) { return poly([[-90, -38], [-70, -58], [70, -58], [90, -38], [90, 38], [70, 58], [-70, 58], [-90, 38]], s); } }
  ];
  function poly(ps, s) { return '<polygon points="' + ps.map(function (p) { return p[0] * s + ',' + p[1] * s; }).join(' ') + '"/>'; }
  var STAMP_ICONS = {
    plane: '<path d="M0-8 1.5-2.5 8 1.5v2L1.5 1.8 1 5.5l2 1.6V8.5L0 7.6-3 8.5V7.1l2-1.6-.5-3.7L-8 3.5v-2l6.5-4z"/>',
    train: '<path fill-rule="evenodd" d="M-5-7h10v11l2 4H5L4 6h-8l-1 2h-2l2-4zM-3-5v4h6v-4zM-3 1v2h2V1zM1 1v2h2V1z"/>',
    bus: '<path fill-rule="evenodd" d="M-7-6H7V5H5v3H2V5h-4v3h-3V5h-2zM-5-4v4h4v-4zM1-4v4h4v-4z"/>',
    metro: '<path fill-rule="evenodd" d="M0-8a8 8 0 1 1 0 16A8 8 0 1 1 0-8zM-4.5 4.5h2v-5L0 3l2.500-3.500v5h2v-9h-2L0-.8-2.500-4.500h-2z"/>'
  };
  function strHash(s) { var h = 7; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
  function stampSvg(c, i) {
    var hc = strHash(c.country), h = strHash(c.name + c.country), S = STAMP_SHAPES[(hc + i) % STAMP_SHAPES.length];
    var ink = c.transit ? '#5d6066' : INKS[(hc + i) % INKS.length], rot = h % 15 - 7;
    var fit = function (t, max, w) { return Math.min(max, w / (Math.max(1, t.length) * 0.66)); };
    var lines = [c.name], size = fit(c.name, 25, S.w);
    if (size < 17 && /[ -]/.test(c.name)) { // a long name takes two lines, split near the middle
      var mid = c.name.length / 2, cut = -1;
      for (var j = 1; j < c.name.length - 1; j++) if (/[ -]/.test(c.name[j]) && (cut < 0 || Math.abs(j - mid) < Math.abs(cut - mid))) cut = j;
      if (cut > 0) { lines = [c.name.slice(0, cut + 1).trim(), c.name.slice(cut + 1)]; size = Math.min(19, fit(lines[0], 19, S.w), fit(lines[1], 19, S.w)); }
    }
    var codes = c.codes.slice(0, 4).join(' ');
    var cn = c.transit ? 'Transit · ' + c.country : countryName(c.country), date = c.first ? (c.est ? 'c. ' : '') + monthOf(c.first) : 'Metro';
    var kinds = ['plane', 'train', 'bus', 'metro'].filter(function (k) { return c.by[k]; }), cnt = c.n > 1 ? '×' + c.n : '';
    var span = kinds.length * 19 + (cnt ? cnt.length * 7 + 2 : 0), x = -span / 2 + 9, sq = Math.min(1, S.w * 0.72 / span);
    var out = '<g fill="none" stroke="currentColor"><g stroke-width="3"' + (c.transit ? ' stroke-dasharray="8 5"' : '') + '>' + S.d(1) + '</g>' + (c.transit ? '' : '<g stroke-width="1">' + S.d(0.925) + '</g>') + '</g><g fill="currentColor" text-anchor="middle">';
    out += '<text class="s-cn" y="' + (codes ? -37 : -31) + '" font-size="' + fit(cn, 10.5, S.w * (codes ? 0.76 : 0.82)).toFixed(1) + '">' + esc(cn.toUpperCase()) + '</text>';
    if (codes) out += '<text class="s-date s-ap" y="-22" font-size="' + fit(codes, 12.5, S.w * 0.9).toFixed(1) + '">' + esc(codes) + '</text>';
    lines.forEach(function (t, k) { out += '<text class="s-city" y="' + (lines.length > 1 ? (codes ? -4 : -9) + k * size * 1.02 : size * 0.3 - (codes ? 1 : 3)).toFixed(1) + '" font-size="' + size.toFixed(1) + '">' + esc(t.toUpperCase()) + '</text>'; });
    out += '<text class="s-date" y="28" font-size="12.5">' + date.toUpperCase() + '</text>';
    out += '<g transform="translate(0 42) scale(' + sq.toFixed(2) + ')">';
    kinds.forEach(function (k) { out += '<g transform="translate(' + x + ' 0) scale(.8)">' + STAMP_ICONS[k] + '</g>'; x += 19; });
    if (cnt) out += '<text class="s-date" x="' + (x - 7) + '" y="4" font-size="11.5" text-anchor="start">' + cnt + '</text>';
    out += '</g>';
    return '<svg viewBox="-102 -72 204 144" aria-hidden="true" style="color:' + ink + ';transform:rotate(' + rot + 'deg)"><g class="ink">' + out + '</g></g></svg>';
  }
  function stampEl(c, i) {
    var how = { plane: 'plane', train: 'train', bus: 'bus', metro: 'metro' }, b = el('button', 'pp-stamp' + (c.transit ? ' transit' : '') + (pp.mark && pp.mark === cityKey(c) ? ' mark' : ''), stampSvg(c, i));
    var by = Object.keys(how).filter(function (k) { return c.by[k]; }).join(', ');
    var facts = c.transit ? [plural(c.conn, 'connection', 'connections') + ' only'] : [c.n ? plural(c.n, 'arrival', 'arrivals') : '', 'by ' + by];
    if (c.codes.length) facts.push(c.codes.join(', '));
    if (c.first) facts.push((c.last && monthOf(c.last) !== monthOf(c.first) ? 'first ' : '') + (c.est ? 'c. ' : '') + monthOf(c.first));
    if (c.last && monthOf(c.last) !== monthOf(c.first)) facts.push('last ' + monthOf(c.last));
    facts = facts.filter(Boolean);
    b.type = 'button'; b.dataset.city = c.name;
    b.setAttribute('data-tip', '<b>' + esc(c.name) + '</b><span class="mut">' + esc(countryName(c.country)) + '</span><br>' + facts.join('<br>'));
    b.setAttribute('aria-label', c.name + ', ' + countryName(c.country) + ': ' + facts.join(', ') + '. Show on the globe');
    b.onclick = function () {
      location.hash = 'globe'; setView('globe');
      if (renderer && !flat && isFinite(c.lat) && isFinite(c.lon)) { flyTo(c.lat, c.lon, 1.6); setTimeout(rescaleArcsSoon, reduceMotion ? 0 : 1150); }
    };
    return b;
  }

  var pp = { i: 0, pages: [], per: 2, turn: null, key: '', mark: '' };
  function ppByDate(a, b) { return (a.first || '9999') < (b.first || '9999') ? -1 : (a.first || '9999') > (b.first || '9999') ? 1 : 0; }
  // the cities by country in the order of the pages; the place in its country decides a stamp's shape and ink
  function ppGroups(cs) {
    var m = dict(), groups = [];
    cs.forEach(function (c) { if (!m[c.country]) { m[c.country] = { country: c.country, cities: [] }; groups.push(m[c.country]); } m[c.country].cities.push(c); });
    groups.forEach(function (g) {
      g.cities.sort(function (a, b) { return a.transit - b.transit || ppByDate(a, b); });
      g.transit = g.cities[0].transit;
    });
    groups.sort(function (a, b) { return a.transit - b.transit || ppByDate(a.cities[0], b.cities[0]); });
    return groups;
  }
  function cityKey(c) { return c.name.toLowerCase() + '|' + c.country; }
  // the passport, open at the page of one city, whose stamp lights up for a moment
  function ppOpen(key) {
    pp.mark = key; location.hash = 'passport'; setView('passport');
    pp.pages.forEach(function (p, i) { if (p.querySelector('.pp-stamp.mark')) pp.i = i - i % pp.per; });
    ppShow();
    setTimeout(function () { var b = document.querySelector('.pp-stamp.mark'); if (b) b.focus({ preventScroll: true }); }, 60); // the hash change draws it once more
    setTimeout(function () { pp.mark = ''; }, 1000);
  }
  function ppPer() { return innerWidth < 760 ? 1 : 2; }
  function renderPassport() {
    var box = $('#view-passport'), cs = passportCities(), stay = cs.filter(function (c) { return !c.transit; });
    if (pp.turn) { pp.turn.onfinish = null; pp.turn.cancel(); pp.turn = null; }
    if (!cs.length) { box.innerHTML = '<div class="wrap"><p class="empty">' + (F.status === 'upcoming' ? 'No stamps yet: upcoming trips are stamped once taken.' : 'No stamps match the filters.') + '</p></div>'; return; }
    var groups = ppGroups(cs), byDate = ppByDate;

    // stamp pages: 3 rows of 2 to a page; short country groups share one (a heading takes 0.3 of a row)
    var pages = [ppDataPage(stay, cs, groups, byDate)], cur = null, room = 0;
    groups.forEach(function (g) {
      for (var i = 0; i < g.cities.length; i += 6) {
        var part = g.cities.slice(i, i + 6), need = Math.ceil(part.length / 2) + 0.3;
        if (!cur || need > room + 1e-6) { cur = el('section', 'pp-page'); pages.push(cur); room = 3.7; }
        if (!i) g.page = pages.length - 1;
        room -= need;
        cur.appendChild(el('h3', null, '<span>' + esc(countryName(g.country)) + '</span>' + (i ? '<small>continued</small>' : '')));
        var grid = el('div', 'pp-grid' + (part.length === 1 ? ' one' : ''));
        part.forEach(function (c, k) { grid.appendChild(stampEl(c, i + k)); });
        cur.appendChild(grid);
      }
    });
    pp.per = ppPer();
    if (pp.per === 2 && pages.length % 2) pages.push(el('section', 'pp-page blank', '<p>Room for more stamps</p>'));
    pages.forEach(function (p, i) { p.appendChild(el('span', 'pp-no', String(i + 1))); });
    pp.pages = pages;
    var key = F.status + '|' + F.year + '|' + F.airline; // other filters: back to the first page
    if (key !== pp.key) { pp.i = 0; pp.key = key; }
    pp.i = Math.min(pp.i, pages.length - 1); pp.i -= pp.i % pp.per;

    var wrap = el('div', 'wrap pp-wrap');
    // rough, unevenly inked edges for the stamps
    wrap.innerHTML = '<svg class="pp-defs" aria-hidden="true"><filter id="pp-ink" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency=".09" numOctaves="2" seed="4" result="n"/>' +
      '<feDisplacementMap in="SourceGraphic" in2="n" scale="2.2" result="d"/><feColorMatrix in="n" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 -1.7 0 0 1.75" result="m"/><feComposite in="d" in2="m" operator="in"/></filter></svg>' +
      '<div class="pp-jump" role="group" aria-label="Go to a country"></div><div class="pp-book" role="group" aria-label="Passport"></div>' +
      '<div class="pp-nav"><button class="icon-btn" id="pp-prev" type="button">‹ Back</button><span id="pp-at" aria-live="polite"></span><button class="icon-btn" id="pp-next" type="button">Next ›</button></div>';
    groups.forEach(function (g) {
      var b = el('button', 'chip', esc(countryName(g.country)) + ' <span class="mut">' + g.cities.length + '</span>');
      b.type = 'button'; b.onclick = function () { ppGo(g.page); };
      wrap.querySelector('.pp-jump').appendChild(b);
    });
    box.innerHTML = ''; box.appendChild(wrap);
    $('#pp-prev').onclick = function () { ppGo(pp.i - pp.per); };
    $('#pp-next').onclick = function () { ppGo(pp.i + pp.per); };
    var x0 = null, y0 = 0, bk = wrap.querySelector('.pp-book');
    bk.addEventListener('touchstart', function (e) { x0 = e.touches.length === 1 ? e.touches[0].clientX : null; y0 = e.touches[0].clientY; }, { passive: true });
    bk.addEventListener('touchend', function (e) {
      if (x0 == null) return;
      var dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
      if (Math.abs(dx) > 45 && Math.abs(dx) > 1.5 * Math.abs(dy)) ppGo(pp.i + (dx < 0 ? pp.per : -pp.per));
    });
    ppShow();
  }
  // the first page: the recap
  function ppDataPage(stay, cs, groups, byDate) {
    var dated = stay.filter(function (c) { return c.first; }).sort(byDate), top = stay.slice().sort(function (a, b) { return b.n - a.n; })[0];
    var nC = groups.filter(function (g) { return !g.transit; }).length, lay = cs.length - stay.length;
    var rows = [['Cities', stay.length], ['Countries', nC], ['Arrivals', fmt(stay.reduce(function (s, c) { return s + c.n; }, 0))]];
    if (dated.length) {
      var a = dated[0], z = dated[dated.length - 1];
      rows.push(['First stamp', esc(a.name) + '<small>' + (a.est ? 'c. ' : '') + monthOf(a.first) + '</small>']);
      if (z !== a) rows.push(['Newest city', esc(z.name) + '<small>' + (z.est ? 'c. ' : '') + monthOf(z.first) + '</small>']);
    }
    if (top && top.n > 1) rows.push(['Most visited', esc(top.name) + '<small>' + top.n + ' arrivals</small>']);
    if (lay) rows.push(['Transit only', plural(lay, 'city', 'cities')]);
    var mrz = function (s) { return esc((s.toUpperCase().replace(/[^A-Z0-9<]/g, '<') + new Array(37).join('<')).slice(0, 36)); };
    var codes = groups.filter(function (g) { return !g.transit; }).map(function (g) { return g.country; }).join('<');
    return el('section', 'pp-page pp-data',
      '<header><svg viewBox="-20 -20 40 40" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.4"><circle r="17"/><ellipse rx="7.500" ry="17"/><path d="M-17 0H17M-14.500-9h29M-14.500 9h29M0-17V17"/></g></svg>' +
      '<div><h2>Passport</h2><p>' + (F.year === 'all' ? 'Every city so far' : 'The cities of ' + esc(F.year)) + (F.airline === 'all' ? '' : ', flying ' + esc(F.airline)) + '</p></div></header>' +
      '<dl>' + rows.map(function (r) { return '<div><dt>' + r[0] + '</dt><dd>' + r[1] + '</dd></div>'; }).join('') + '</dl>' +
      '<p class="pp-mrz" aria-hidden="true">' + mrz('P<TRAVEL<<' + codes) + '<br>' + mrz(stay.length + 'CITIES<' + nC + 'COUNTRIES') + '</p>');
  }
  function ppSide(p, side) { p.classList.remove('l', 'r'); p.classList.add(side); return p; }
  function ppAt() { // buttons and page numbers
    var n = pp.pages.length, last = Math.min(pp.i + pp.per, n);
    $('#pp-prev').disabled = pp.i <= 0; $('#pp-next').disabled = last >= n;
    $('#pp-at').textContent = (last - pp.i > 1 ? 'Pages ' + (pp.i + 1) + '–' + last : 'Page ' + last) + ' of ' + n;
  }
  function ppShow() {
    var bk = document.querySelector('.pp-book'); if (!bk) return;
    bk.innerHTML = ''; bk.classList.toggle('single', pp.per === 1);
    for (var k = 0; k < pp.per; k++) bk.appendChild(ppSide(pp.pages[pp.i + k], k ? 'r' : pp.per === 1 ? 'r' : 'l'));
    ppAt();
  }
  // turn to the spread that holds page i: one leaf swings over, its back showing the page it reveals
  function ppGo(i) {
    if (pp.turn) pp.turn.finish();
    i = Math.max(0, Math.min(pp.pages.length - 1, i)); i -= i % pp.per;
    if (i === pp.i) return;
    var fwd = i > pp.i, old = pp.i, bk = document.querySelector('.pp-book');
    hideTip();
    pp.i = i;
    if (reduceMotion || !bk.animate) { ppShow(); return; }
    var P = pp.pages, leaf = el('div', 'pp-leaf ' + (pp.per === 1 ? 'full' : fwd ? 'r' : 'l')), face = function (p, side, cls) { var f = el('div', 'pp-face ' + cls); f.appendChild(ppSide(p, side)); leaf.appendChild(f); };
    bk.innerHTML = ''; leaf.inert = true;
    if (pp.per === 1) {
      bk.appendChild(ppSide(P[fwd ? i : old], 'r')); face(P[fwd ? old : i], 'r', 'front');
    } else {
      bk.appendChild(ppSide(P[fwd ? old : i], 'l')); bk.appendChild(ppSide(P[(fwd ? i : old) + 1], 'r'));
      face(P[fwd ? old + 1 : old], fwd ? 'r' : 'l', 'front'); face(P[fwd ? i : i + 1], fwd ? 'l' : 'r', 'back');
    }
    bk.appendChild(leaf); ppAt();
    var rot = function (d) { return { transform: 'rotateY(' + d + 'deg)' }; };
    var t = leaf.animate(pp.per === 1 ? (fwd ? [rot(0), rot(-120)] : [rot(-120), rot(0)]) : [rot(0), rot(fwd ? -180 : 180)], { duration: pp.per === 1 ? 420 : 650, easing: 'cubic-bezier(.45,.05,.35,1)' });
    pp.turn = t;
    t.onfinish = function () { if (pp.turn === t) { pp.turn = null; ppShow(); } };
  }
  addEventListener('keydown', function (e) {
    if (view !== 'passport' || !pp.pages.length || !document.querySelector('.pp-book') || e.altKey || e.ctrlKey || e.metaKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.target.closest('#dd')) return;
    if (e.key === 'ArrowRight') ppGo(pp.i + pp.per); else if (e.key === 'ArrowLeft') ppGo(pp.i - pp.per); else return;
    e.preventDefault();
  });
  addEventListener('resize', function () { if (view === 'passport' && ppPer() !== pp.per) renderPassport(); });

  function renderHangar() {
    var box = $('#view-hangar'), ls = filtered().filter(function (l) { return l.aircraft !== 'Unknown'; }), wrap = el('div', 'wrap');
    if (!ls.length) { box.innerHTML = '<div class="wrap"><p class="empty">No flights match the filters.</p></div>'; return; }
    var air = groupLegs(ls, function (l) { return l.airline; }), nPairs = 0, nTypes = groupLegs(ls, function (l) { return l.aircraft; }).length;
    var bldg = el('div', 'hgr'), floor = el('div', 'hgr-floor'), himgs = [];
    air.forEach(function (ga, ai) {
      var letter = String.fromCharCode(65 + ai % 26) + (ai >= 26 ? Math.floor(ai / 26) : '');
      // one stand per type and paint: a special livery (l.livery) gets its own stand next to the airline's standard one
      groupLegs(ga.legs, function (l) { return l.aircraft + '\u0001' + paintKey(l); }).forEach(function (g, ti) {
        nPairs++;
        var type = g.legs[0].aircraft, paint = paintKey(g.legs[0]), special = paint !== ga.key;
        var bay = el('figure', 'bay' + (special ? ' special' : '')), last = g.legs.map(function (l) { return l.date; }).sort().pop();
        bay.style.setProperty('--al', colorOf[ga.key]);
        bay.dataset.type = type; bay.dataset.paint = paint;
        bay.title = (special ? paint : ga.key) + ' · ' + type + '\n' + g.n + ' flight' + (g.n === 1 ? '' : 's') + ' · ' + fmt(g.mi) + ' mi · last ' + monthOf(last);
        bay.innerHTML = '<div class="plaque"><b>' + esc(special ? paint : ga.key) + '</b><span>' + esc(shortType(type)) + (special ? ' · ' + esc(ga.key) : '') + '</span></div>';
        var spot = el('div', 'spot'), im = spriteImg(type, paint, 'sprite'); himgs.push(im); spot.appendChild(im); bay.appendChild(spot);
        clicky(bay, (special ? paint : ga.key) + ' ' + type, (function (t, p, legs) { return function () { planeCard(t, p, legs); }; })(type, paint, g.legs));
        bay.insertAdjacentHTML('beforeend', '<figcaption><span class="stand">' + letter + (ti + 1) + '</span><span class="cnt">×' + g.n + '</span></figcaption>');
        floor.appendChild(bay);
      });
    });
    bldg.innerHTML = '<div class="hgr-roof" aria-hidden="true"><span class="hgr-sign">Hangar 1</span></div>';
    bldg.appendChild(floor);
    // sprites are drawn at 0.25 m a pixel (aircraft/sprite.js), so the longest type sets the widest one
    var estW = Math.max.apply(null, ls.map(function (l) { var s = window.Plane && Plane.spec(l.aircraft); return s && s.length_m ? s.length_m * 4 + 6 : 0; }).concat([0]));
    gridFit(floor, himgs, 34, true, estW);
    wrap.innerHTML = '<div class="hgr-head"><h2>The hangar</h2><p>' + nPairs + ' liveries · ' + nTypes + ' types · ' + air.length + ' airlines · all at the same scale</p></div>';
    wrap.appendChild(bldg);
    box.innerHTML = ''; box.appendChild(wrap);
  }

  // ---------- Rail yard and Bus depot: one stabling road / bay per vehicle, sprites at whole-number scale ----------
  // every sprite on the page at the same whole-number scale (true relative size): the largest at which the widest one
  // still fits its container. room(img) gives the width available to an image (measured when they have all loaded);
  // fallbackW is used while the page is hidden and has no width yet
  function contentW(e) {
    if (!e || !e.clientWidth) return 0;
    var cs = getComputedStyle(e);
    return e.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  }
  // fitted sprites re-fit after a resize (debounced); entries whose images left the page are dropped
  var refits = [], refitT = 0;
  addEventListener('resize', function () {
    clearTimeout(refitT);
    refitT = setTimeout(function () {
      refits = refits.filter(function (f) { return f.imgs.some(function (i) { return i.isConnected; }); });
      refits.forEach(function (f) { f.fit(); });
    }, 150);
  });
  // less: whole steps below the largest fit (the rail yard sits one step smaller so more roads fit on screen)
  function scaleTogether(imgs, room, fallbackW, maxH, less) {
    var left = imgs.length;
    var fit = function () {
      var k = imgs.reduce(function (k, i) {
        if (!i.naturalWidth) return k;
        var w = room(i) || fallbackW;
        return Math.min(k, Math.floor(w / i.naturalWidth), maxH ? Math.floor(maxH / i.naturalHeight) : 99);
      }, 8);
      k = Math.max(1, k - (less || 0));
      imgs.forEach(function (i) { i.style.setProperty('--sprite-scale', k); placeWires(i); });
    };
    var done = function () { if (!--left) { fit(); refits.push({ imgs: imgs, fit: fit }); } };
    imgs.forEach(function (im) { im.onload = null; if (im.complete && im.naturalWidth) done(); else { im.onload = done; im.onerror = done; } });
  }
  // a grid of bays (the hangar) whose sprites share one whole-number scale: at least 3 bays a row on a wide
  // screen, 2 on a tablet, 1 on a phone, at the largest scale where the widest sprite still fits its bay; the grid
  // re-flows to bays that wide. halfOnPhone: below 600 px keep 2 bays a row at a shared fractional scale rather than 1
  function whenLoaded(imgs, cb) {
    var left = imgs.length, fired = false, go = function () { if (!fired) { fired = true; cb(); } };
    if (!left) return go();
    var one = function () { if (!--left) go(); };
    imgs.forEach(function (im) { if (im.complete && im.naturalWidth) one(); else { im.addEventListener('load', one, { once: true }); im.addEventListener('error', one, { once: true }); } });
    setTimeout(go, 6000); // a sprite that never arrives must not hold the others back
  }
  // estW: the widest sprite's width before the sprites arrive (planes: from the type's real length), so the bays are
  // laid out at once; the fit is redone with the real widths when all have loaded
  function gridFit(grid, imgs, pad, halfOnPhone, estW) {
    var fit = function () {
      var W = contentW(grid) || innerWidth - 40, nat = Math.max.apply(null, imgs.map(function (i) { return i.naturalWidth || 0; }).concat([1, estW || 1]));
      var cols = W >= 1100 ? 3 : W >= 700 ? 2 : 1, k = Math.min(8, Math.floor((W / cols - pad) / nat));
      if (W < 600 && halfOnPhone) k = Math.min(1, (W / 2 - pad) / nat); // phone: two bays a row, planes shrunk (smoothed), still to scale
      else if (k < 1) k = Math.max(0.25, (W - pad) / nat); // narrower than the widest sprite: shrink (smoothed)
      grid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(' + Math.min(W, Math.ceil(nat * k + pad)) + 'px, 1fr))';
      grid.dataset.scale = k;
      imgs.forEach(function (i) { i.style.setProperty('--sprite-scale', k); i.classList.toggle('whole', k >= 1); i.classList.toggle('shrunk', k < 1); });
    };
    if (estW) requestAnimationFrame(fit);
    whenLoaded(imgs, function () { estW = 0; fit(); refits.push({ imgs: imgs, fit: fit }); });
  }
  function opChips(g) {
    return groupLegs(g.legs, function (x) { return x.operator; }).map(function (q) {
      return '<span class="ch"><i style="background:' + opColors(q.key).primary + '"></i>' + esc(q.key) + ' ×' + q.n + '</span>'; }).join('');
  }
  function depotRides(kind) { return ridesFiltered().filter(function (r) { return vehKind(r) === kind; }); }
  function renderYard() {
    var box = $('#view-railyard'), rs = depotRides('train'), wrap = el('div', 'wrap');
    // metro trains (no filters, no counts): stabled after the ride trains; one ridden on a ride too keeps its ride road
    var mv = metroVehicles(D.metros), mlines = dict(); mv.forEach(function (q) { mlines[q.key] = q.lines; });
    if (!rs.length && !mv.length) { box.innerHTML = '<div class="wrap"><p class="empty">No train rides match the filters.</p></div>'; return; }
    var byV = groupLegs(rs, function (x) { return x.vehicle; }), ops = groupLegs(rs, function (x) { return x.operator; }).length, inRides = dict();
    byV.forEach(function (g) { inRides[g.key] = 1; });
    mv = mv.filter(function (q) { return !inRides[q.key]; });
    var head = rs.length ? [byV.length + (byV.length === 1 ? ' train' : ' trains') + ' · ' + ops + (ops === 1 ? ' operator' : ' operators') + ' · ' + rs.length + (rs.length === 1 ? ' ride' : ' rides')] : [];
    if (mv.length) head.push(plural(mv.length, 'metro train', 'metro trains'));
    wrap.innerHTML = '<div class="hgr-head"><h2>The rail yard</h2><p>' + head.join(' · ') + ' · every train ridden, stabled one per road</p></div>';
    var yard = el('div', 'yard');
    yard.innerHTML = '<div class="yard-back" aria-hidden="true"><div class="shed"><span class="shed-sign">Depot</span><i></i><i></i><i></i><i></i></div></div>';
    var imgs = [], roads = el('div', 'roads'), maxW = Math.max(120, Math.min(innerWidth - (isPhone() ? 24 : 40), 1000) - 84); // fallback only: the fit measures the road
    byV.forEach(function (g, i) {
      var fig = el('figure', 'road'), last = g.legs.map(function (x) { return x.date; }).sort().pop();
      fig.setAttribute('data-vehicle', g.key); fig.setAttribute('data-n', g.n);
      fig.title = g.key + '\n' + g.n + (g.n === 1 ? ' ride' : ' rides') + ' · ' + fmt(g.mi) + ' mi · last ' + monthOf(last);
      fig.innerHTML = '<div class="board" aria-hidden="true"><span>' + (i + 1) + '</span></div>';
      var ln = el('div', 'line'), im = trainImg(g.key, 'whole', maxW, 200);
      ln.setAttribute('data-wires', '');
      if (im) imgs.push(im);
      ln.appendChild(im || el('span', 'nosprite', esc(g.key)));
      fig.appendChild(ln);
      clicky(fig, g.key, function () { vehCard(g.key, g.legs, own(mlines, g.key)); });
      fig.insertAdjacentHTML('beforeend', '<figcaption><b class="vn">' + esc(g.key) + ' <span class="cnt">×' + g.n + '</span></b><span class="meta">' + opChips(g) + (own(mlines, g.key) ? lineChips(mlines[g.key]) : '') + '</span></figcaption>');
      roads.appendChild(fig);
    });
    mv.forEach(function (q, i) {
      var fig = el('figure', 'road metro');
      fig.setAttribute('data-vehicle', q.key); fig.setAttribute('data-metro', '');
      fig.title = q.key + '\n' + q.lines.map(function (l) { return l.name; }).join(', ');
      fig.innerHTML = '<div class="board" aria-hidden="true"><span>' + (byV.length + i + 1) + '</span></div>';
      var ln = el('div', 'line'), im = trainImg(q.key, 'whole', maxW, 200);
      ln.setAttribute('data-wires', '');
      if (im) imgs.push(im);
      ln.appendChild(im || el('span', 'nosprite', esc(q.key)));
      fig.appendChild(ln);
      clicky(fig, q.key, function () { vehCard(q.key, [], q.lines); });
      fig.insertAdjacentHTML('beforeend', '<figcaption><b class="vn">' + esc(q.key) + '</b><span class="meta">' + lineChips(q.lines) + '</span></figcaption>');
      roads.appendChild(fig);
    });
    yard.appendChild(roads);
    scaleTogether(imgs, function (i) { return contentW(i.parentNode); }, maxW, 0, 1);
    wrap.appendChild(yard);
    box.innerHTML = ''; box.appendChild(wrap);
  }
  function renderDepot() {
    var box = $('#view-busdepot'), rs = depotRides('bus'), wrap = el('div', 'wrap');
    if (!rs.length) { box.innerHTML = '<div class="wrap"><p class="empty">No bus rides match the filters.</p></div>'; return; }
    var byV = groupLegs(rs, function (x) { return x.vehicle; }), ops = groupLegs(rs, function (x) { return x.operator; }).length;
    wrap.innerHTML = '<div class="hgr-head"><h2>The bus depot</h2><p>' + byV.length + (byV.length === 1 ? ' bus' : ' buses') + ' · ' + ops + (ops === 1 ? ' operator' : ' operators') +
      ' · ' + rs.length + (rs.length === 1 ? ' ride' : ' rides') + ' · every bus ridden, one per bay</p></div>';
    var dep = el('div', 'depot');
    dep.innerHTML = '<div class="canopy" aria-hidden="true"><span class="dep-sign">Bus depot</span><div class="fuel"><b>Diesel</b><i></i><i></i></div></div>';
    var imgs = [], apron = el('div', 'apron'), maxW = isPhone() ? Math.max(100, (innerWidth - 24) / 2 - 30) : 200;
    byV.forEach(function (g, i) {
      var fig = el('figure', 'bay2');
      fig.setAttribute('data-vehicle', g.key); fig.setAttribute('data-n', g.n);
      fig.title = g.key + '\n' + g.n + (g.n === 1 ? ' ride' : ' rides') + ' · ' + fmt(g.mi) + ' mi';
      fig.innerHTML = '<div class="bay-sign"><span>Bay</span><b>' + (i + 1) + '</b></div>';
      var spot = el('div', 'spot'), im = trainImg(g.key, 'whole', maxW, 60);
      if (im) imgs.push(im);
      spot.appendChild(im || el('span', 'nosprite', esc(g.key)));
      fig.appendChild(spot);
      clicky(fig, g.key, function () { vehCard(g.key, g.legs, null); });
      fig.insertAdjacentHTML('beforeend', '<div class="paint" aria-hidden="true">' + (i + 1) + '</div><figcaption><b class="vn">' + esc(g.key) + ' <span class="cnt">×' + g.n + '</span></b><span class="meta">' + opChips(g) + '</span></figcaption>');
      apron.appendChild(fig);
    });
    dep.appendChild(apron);
    scaleTogether(imgs, function () { return maxW; }, maxW, 60); // the depot keeps its normal-width bays
    wrap.appendChild(dep);
    box.innerHTML = ''; box.appendChild(wrap);
  }

  // ---------- spec card: click any sprite in the hangar, rail yard, bus depot or lineup for the machine's stats ----------
  var card = null, cardFrom = null;
  function cardEl() {
    if (card) return card;
    card = el('dialog', 'card');
    card.setAttribute('aria-labelledby', 'card-title');
    document.body.appendChild(card);
    card.addEventListener('click', function (e) { if (e.target === card || e.target.closest('.card-x')) card.close(); }); // backdrop or ✕
    card.addEventListener('close', function () { if (cardFrom && cardFrom.isConnected) cardFrom.focus(); });
    return card;
  }
  // make a sprite tile open a card: click, Enter or Space
  function clicky(fig, label, open) {
    fig.classList.add('clicky'); fig.tabIndex = 0; fig.setAttribute('role', 'button');
    fig.setAttribute('aria-label', label + ': show its stats');
    fig.onclick = function () { cardFrom = fig; open(); };
    fig.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fig.onclick(); } };
  }
  // where v ranks among vals, e.g. "longest of your 14 types" / "#3 shortest of your 14 types"; null with under 3 to compare
  function rankText(v, vals, most, least, what) {
    vals = vals.filter(function (x) { return typeof x === 'number' && isFinite(x); });
    if (v == null || vals.length < 3) return null;
    var r = 1 + vals.filter(function (x) { return x > v; }).length, n = vals.length;
    return (r <= n / 2 ? (r > 1 ? '#' + r + ' ' : '') + most : (r < n ? '#' + (n - r + 1) + ' ' : '') + least) + ' of your ' + n + ' ' + what;
  }
  function yearsSince(y) { var n = new Date().getFullYear() - parseInt(y, 10); return isFinite(n) ? n : null; }
  function firstNum(s) { var m = String(s == null ? '' : s).match(/[\d.]+/); return m ? parseFloat(m[0]) : null; }
  function dur(min) { return min < 90 ? Math.round(min) + ' min' : (min / 60).toFixed(1) + ' h'; }
  function m2ft(m) { return fmt(m * 3.281); }
  // kv rows with notes (HTML) folded in under the row they are about: notes = {label: [text, ...]}
  function kvNotes(rows, notes) {
    return kv(rows.map(function (r) {
      var ns = (notes[r[0]] || []).filter(Boolean);
      return r[1] == null || r[1] === '' || !ns.length ? r : [r[0], r[1] + ns.map(function (n) { return '<small class="fact">' + n + '</small>'; }).join('')];
    }));
  }
  function showCard(o) {
    var c = cardEl();
    c.innerHTML = '<header><div><h2 id="card-title">' + esc(o.title) + '</h2><p class="mut">' + o.sub + '</p></div>' +
      '<button class="icon-btn card-x" aria-label="Close">✕</button></header>';
    var stage = el('div', 'card-stage' + (o.bus ? ' bus' : o.plane ? ' apron' : ''));
    if (o.img) {
      stage.appendChild(o.img);
      var fit = function () {
        var im = o.img, w = im.naturalWidth || 1, h = im.naturalHeight || 1, k = Math.min((stage.clientWidth - 32) / w, 150 / h);
        k = k >= 1 ? Math.floor(k) : k;
        im.classList.toggle('shrunk', k < 1); im.classList.toggle('whole', k >= 1);
        im.style.setProperty('--sprite-scale', k); placeWires(im);
      };
      o.img.onload = null; // trainImg's own fit would size it for another box
      if (o.img.complete && o.img.naturalWidth) requestAnimationFrame(fit); else o.img.addEventListener('load', fit);
    }
    c.appendChild(stage);
    var body = el('div', 'card-body'), notes = o.notes || {};
    if (o.spec) body.insertAdjacentHTML('beforeend', '<h3>The machine</h3>' + kvNotes(o.spec, notes) + (o.note ? '<p class="note">' + esc(o.note) + '</p>' : ''));
    else body.insertAdjacentHTML('beforeend', '<p class="note">No published specs for this one.</p>');
    if (o.you) body.insertAdjacentHTML('beforeend', '<h3>You and it</h3>' + kvNotes(o.you, notes));
    if (o.src) body.insertAdjacentHTML('beforeend', '<p class="note src">Specs: ' + o.src + '</p>');
    c.appendChild(body);
    if (!c.open) c.showModal();
    c.scrollTop = 0;
    return body;
  }

  // an aircraft type (in one paint): aircraft.json specs, how it ranks among the types flown, your flights on it, and
  // the seat map of every cabin layout those flights had
  function planeCard(type, paint, ls) {
    var s = window.Plane ? Plane.spec(type) : null, all = filtered().filter(function (l) { return l.aircraft !== 'Unknown'; });
    if (s && !s.length_m) s = null;
    var types = groupLegs(all, function (l) { return l.aircraft; }).map(function (g) { return Plane.spec(g.key); }).filter(function (x) { return x && x.length_m; });
    var mi = ls.reduce(function (t, l) { return t + l.miles; }, 0), ds = ls.map(function (l) { return l.date; }).sort();
    var far = ls.reduce(function (a, b) { return b.miles > a.miles ? b : a; });
    var rts = groupLegs(ls, function (l) { return [l.from, l.to].sort().join('–'); });
    var kmh = s && s.cruise_mach ? s.cruise_mach * 1062 : null; // speed of sound at cruise altitude ≈ 1,062 km/h
    var notes = s ? {
      'First flight': [s.first_flight && yearsSince(s.first_flight) + ' years ago'],
      'Length': [rankText(s.length_m, types.map(function (x) { return x.length_m; }), 'longest', 'shortest', 'types')],
      'Wingspan': [rankText(s.wingspan_m, types.map(function (x) { return x.wingspan_m; }), 'widest', 'narrowest', 'wingspans'),
        s.length_m && (s.wingspan_m >= s.length_m ? Math.round((s.wingspan_m / s.length_m - 1) * 100) + '% wider than it is long' : Math.round((1 - s.wingspan_m / s.length_m) * 100) + '% narrower than it is long')],
      'Range': [s.range_km && 'your longest flight on it (' + esc(far.from) + '–' + esc(far.to) + ', ' + fmt(far.miles) + ' mi) used ' + Math.round(far.miles * 1.609 / s.range_km * 100) + '% of it'],
      'Miles': [kmh && 'non-stop at cruise: ' + dur(mi * 1.609 / kmh * 60)]
    } : {};
    var body = showCard({
      plane: true, title: type, sub: '<span class="sw sq" style="background:' + (colorOf[ls[0].airline] || 'var(--other)') + '"></span>' + esc(paint) + (paint !== ls[0].airline ? ' · ' + esc(ls[0].airline) : ''),
      img: spriteImg(type, paint, 'sprite'), notes: notes,
      spec: s && [['Maker', s.manufacturer && esc(s.manufacturer)], ['Model', s.model && esc(s.model)], ['First flight', s.first_flight && esc(String(s.first_flight))],
        ['Length', s.length_m && s.length_m + ' m · ' + m2ft(s.length_m) + ' ft'], ['Wingspan', s.wingspan_m && s.wingspan_m + ' m · ' + m2ft(s.wingspan_m) + ' ft'],
        ['Height', s.height_m && s.height_m + ' m · ' + m2ft(s.height_m) + ' ft'], ['Seats', s.typical_seats && esc(String(s.typical_seats)) + ' typical'],
        ['Range', s.range_km && fmt(s.range_km) + ' km · ' + fmt(s.range_km / 1.609) + ' mi'], ['Engines', s.engines && esc(s.engines)],
        ['Cruise', s.cruise_mach && 'Mach ' + s.cruise_mach + ' · ≈' + fmt(kmh) + ' km/h · ' + fmt(kmh / 1.609) + ' mph']],
      you: [['Flights', String(ls.length)], ['Miles', fmt(mi) + ' mi · ' + fmt(mi * 1.609) + ' km'],
        ['Top route', esc(rts[0].key) + (rts[0].n > 1 ? ' ×' + rts[0].n : '')], ['First', fdate(ds[0])], ['Last', ds.length > 1 ? fdate(ds[ds.length - 1]) : null]]
    });
    var rq = requestBox(type, ls[0].airline);
    if (rq) body.appendChild(rq);
    var seats = seatSection(ls);
    if (seats) body.appendChild(seats);
  }

  // a train or bus: vehicles.json specs, its rank in your yard, and your rides on it (metro trains: lines only, no dates)
  function vehCard(vehicle, rides, lines) {
    var s = vehSpec(vehicle), bus = s ? s.kind === 'bus' : rides.length && isBus(rides[0]), yard = [];
    if (!bus) {
      var seen = dict();
      depotRides('train').forEach(function (x) { seen[x.vehicle] = 1; });
      metroVehicles(D.metros).forEach(function (q) { seen[q.key] = 1; });
      yard = Object.keys(seen).map(vehSpec).filter(Boolean);
    }
    var trainLen = function (x) { var m = firstNum(x.car_length); return typeof x.formation === 'number' && m ? x.formation * m : null; };
    var len = s && !bus ? trainLen(s) : null, age = s && s.in_service ? yearsSince(s.in_service) : null, notes = {};
    if (s && !bus) notes = {
      'Max speed': [rankText(s.max_kmh, yard.map(function (x) { return x.max_kmh; }), 'fastest', 'slowest', 'trains'), s.max_kmh && 'a kilometre every ' + (3600 / s.max_kmh).toFixed(1) + ' s flat out'],
      'Formation': [len && 'a full train is about ' + fmt(len) + ' m (' + m2ft(len) + ' ft) long', rankText(len, yard.map(trainLen), 'longest', 'shortest', 'trains')],
      'Seats': [typeof s.seats === 'number' && typeof s.formation === 'number' && 'about ' + Math.round(s.seats / s.formation) + ' a car']
    };
    if (age != null) notes['In service'] = [age ? plural(age, 'year', 'years') + ' in service' : 'brand new'];
    var you = null;
    if (rides.length) {
      var mi = rides.reduce(function (t, x) { return t + rideMi(x); }, 0), mins = rides.reduce(function (t, x) { return t + rideMins(x); }, 0), ds = rides.map(function (x) { return x.date; }).sort();
      var far = rides.reduce(function (a, b) { return rideMi(b) > rideMi(a) ? b : a; });
      if (s && s.max_kmh && !bus) notes['On board'] = ['flat out it would have taken ' + dur(mi * 1.609 / s.max_kmh * 60)];
      you = [['Rides', String(rides.length)], ['Miles', fmt(mi) + ' mi · ' + fmt(mi * 1.609) + ' km'], ['On board', '~' + dur(mins) + ' (est.)'],
        ['Longest', esc(st(far.from).name) + ' → ' + esc(st(far.to).name)], ['Operators', groupLegs(rides, function (x) { return x.operator; }).map(function (q) { return esc(q.key); }).join(', ')],
        ['First', fdate(ds[0])], ['Last', ds.length > 1 ? fdate(ds[ds.length - 1]) : null]];
    }
    if (lines && lines.length) (you = you || []).push(['Lines', '<span class="meta">' + lineChips(lines) + '</span>']);
    showCard({
      bus: bus, title: vehicle, sub: esc(s && s.model && s.model !== vehicle ? s.model : lines && lines.length ? lines[0].operator || 'Metro train' : bus ? 'Bus' : 'Train'),
      img: trainImg(vehicle, 'whole', 600, 150), notes: notes, spec: s && specRows(s), note: s && s.speed_note, src: s && srcLinks(s), you: you
    });
  }

  function renderStats() {
    var box = $('#view-stats'), ls = filtered(), wrap = el('div', 'wrap'), rides = ridesFiltered();
    if (!ls.length) {
      box.innerHTML = '<div class="wrap"><p class="empty">No flights match the filters.</p></div>';
      if (rides.length) box.firstChild.appendChild(rideStats(rides));
      if (D.metros.length) box.firstChild.appendChild(metroStats());
      return;
    }
    var tot = { n: ls.length, mi: ls.reduce(function (s, l) { return s + l.miles; }, 0) }, aps = dict();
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
      '<div class="tile"><b>' + fmt(longest.miles) + ' mi</b><span>longest: ' + esc(longest.from) + '–' + esc(longest.to) + '</span></div></div>';
    wrap.querySelectorAll('.stat-sort button').forEach(function (b) { b.onclick = function () { statSort = b.dataset.v; renderStats(); }; });

    // the lineup: one plane per type in its most-flown livery, biggest first, all at the same scale
    var lu = el('section', 'sec lineup-sec', '<h3>The lineup</h3><p class="sub">Every type flown, nose right, at true relative size · <a href="#hangar">every livery is in the hangar →</a></p>'), strip = el('div', 'lineup');
    types.slice().sort(function (a, b) { return lengthOf(b.key) - lengthOf(a.key) || b.n - a.n; }).forEach(function (g) {
      var al = topKey(g.legs, paintKey), fig = el('figure');
      fig.title = g.key + ' · ' + g.n + ' flight' + (g.n === 1 ? '' : 's') + ' · ' + fmt(g.mi) + ' mi\n' +
        groupLegs(g.legs, function (l) { return l.airline; }).map(function (q) { return q.key + ' ×' + q.n; }).join(', ');
      var pl = el('div', 'pl'); pl.appendChild(spriteImg(g.key, al, 'sprite')); fig.appendChild(pl); fig.appendChild(el('div', 'rw'));
      clicky(fig, g.key, function () { planeCard(g.key, al, g.legs.filter(function (l) { return paintKey(l) === al; })); });
      fig.appendChild(el('figcaption', null, '<span class="sg loc">' + esc(shortType(g.key)) + '</span><span class="sg dir">×' + g.n + '</span>'));
      strip.appendChild(fig);
    });
    lu.appendChild(strip); wrap.appendChild(lu);


    // by aircraft type
    var st = el('section', 'sec', '<h3>By aircraft type</h3>'), list = el('div', 'slist');
    byType.forEach(function (g) {
      var unk = g.key === 'Unknown', row = el('div', 'srow' + (unk ? ' unk' : '')), pic = el('div', 'pic');
      if (!unk) pic.appendChild(spriteImg(g.key, topKey(g.legs, paintKey), 'sprite'));
      var lg = g.legs.reduce(function (a, b) { return b.miles > a.miles ? b : a; });
      row.appendChild(pic);
      row.insertAdjacentHTML('beforeend', '<div class="nm">' + esc(unk ? 'Unknown type' : g.key) + '</div><div class="tot">' + totalsText(g) + '</div>' +
        shareBar(g, tot) + '<div class="meta">' + groupLegs(g.legs, function (l) { return l.airline; }).map(function (q) {
          return '<span class="ch"><i style="background:' + colorOf[q.key] + '"></i>' + esc(q.key) + ' ×' + q.n + '</span>'; }).join('') + '</div>' +
        '<div class="meta">' + spanOf(g.legs) + ' · longest ' + esc(lg.from) + '–' + esc(lg.to) + ' ' + fmt(lg.miles) + ' mi</div>');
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
        if (q.key !== 'Unknown') it.appendChild(spriteImg(q.key, topKey(q.legs, paintKey), 'sprite'));
        it.insertAdjacentHTML('beforeend', '<small>' + esc(q.key === 'Unknown' ? 'Unknown' : shortType(q.key)) + ' ×' + q.n + '</small>');
        fl.appendChild(it);
      });
      row.appendChild(fl);
      row.insertAdjacentHTML('beforeend', '<div class="meta">Top route ' + esc(rt.key) + ' ×' + rt.n + ' · ' + spanOf(g.legs) + '</div>');
      alist.appendChild(row);
    });
    sa.appendChild(alist); wrap.appendChild(sa);

    var ch = el('div', 'charts sec');
    ch.innerHTML = '<div class="card"><h3>Miles by year</h3>' + leg + stackedYears(ls, function (l) { return l.miles; }, 'mi') + '</div>' +
      '<div class="card"><h3>Flights by year</h3>' + leg + stackedYears(ls, function () { return 1; }, 'flights') + '</div>';
    wrap.appendChild(ch);
    if (rides.length) wrap.appendChild(rideStats(rides));
    if (D.metros.length) wrap.appendChild(metroStats());
    box.innerHTML = ''; box.appendChild(wrap);
  }

  // Stats "By train type": key specs, then your totals with that vehicle (hours on board, first and last ride)
  function vehLine(g) {
    var s = vehSpec(g.key), ds = g.legs.map(function (x) { return x.date; }).sort(), mins = g.legs.reduce(function (m, x) { return m + rideMins(x); }, 0), bits = [];
    if (s && s.kind === 'bus') bits = [s.model, s.length, s.seats != null && s.seats + ' seats'];
    else if (s) bits = [s.max_kmh && fmt(s.max_kmh) + ' km/h (' + fmt(s.max_mph) + ' mph)', s.formation != null && (typeof s.formation === 'number' ? s.formation + ' cars' : s.formation),
      typeof s.seats === 'number' && fmt(s.seats) + ' seats', s.power && s.power.split(';')[0].replace(/ \(.*\)$/, '')];
    return (bits.filter(Boolean).length ? '<div class="meta vspec-k">' + bits.filter(Boolean).map(esc).join(' · ') + '</div>' : '') +
      '<div class="meta vtot">' + fmt(g.mi) + ' mi' + (g.legs.some(function (x) { return x.track_miles; }) ? (s && s.kind === 'bus' ? ' by road' : ' of track') : '') +
      ' · ~' + (mins / 60).toFixed(1) + ' h on board · first ' + fdate(ds[0]) + (ds.length > 1 ? ' · last ' + fdate(ds[ds.length - 1]) : '') + '</div>'; // fdate: HTML-safe
  }
  // Stats: "Trains & buses", separate from the flight stats
  function rideStats(rides) {
    var out = el('section', 'ground-stats'), tot = { n: rides.length, mi: 0 }, rail = 0, bus = 0, sts = dict();
    var tracked = rides.some(function (x) { return x.track_miles; });
    rides.forEach(function (x) { var m = rideMi(x); tot.mi += m; if (isBus(x)) bus += m; else rail += m; sts[x.from] = sts[x.to] = 1; });
    var byVeh = groupLegs(rides, function (x) { return x.vehicle; }), byOp = groupLegs(rides, function (x) { return x.operator; });
    var longest = rides.reduce(function (a, b) { return rideMi(b) > rideMi(a) ? b : a; });
    // fun totals: estimated hours on trains (not buses) and the fastest train ridden (its max service speed)
    var ltrain = rides.filter(function (x) { return !isBus(x); }).reduce(function (a, b) { return !a || rideMi(b) > rideMi(a) ? b : a; }, null);
    var trainMins = rides.reduce(function (m, x) { return m + (isBus(x) ? 0 : rideMins(x)); }, 0);
    var fast = rides.filter(function (x) { return !isBus(x) && vehSpec(x.vehicle) && vehSpec(x.vehicle).max_kmh; })
      .reduce(function (a, b) { return !a || vehSpec(b.vehicle).max_kmh > vehSpec(a.vehicle).max_kmh ? b : a; }, null);
    var tile = function (v, k, cls) { return '<div class="tile' + (cls ? ' ' + cls : '') + '"><b>' + v + '</b><span>' + k + '</span></div>'; };
    out.innerHTML = '<div class="stat-head"><h2 class="sec-h">Trains &amp; buses</h2></div>' +
      '<div class="tiles tiles6">' + tile(rides.length, rides.length === 1 ? 'ride' : 'rides', 't-rides') + tile(fmt(rail) + ' mi', tracked ? 'rail miles, along the track' : 'rail miles', 't-rail') +
      tile(fmt(bus) + ' mi', tracked ? 'bus miles, by road' : 'bus miles', 't-bus') + tile(Object.keys(sts).length, 'stations', 't-stations') + tile(byOp.length, 'operators', 't-ops') +
      tile(fmt(rideMi(longest)) + ' mi', 'longest single ride: ' + esc(longest.from) + '–' + esc(longest.to), 't-long') + '</div>' +
      '<div class="tiles tiles3">' + tile(fmt(Math.round(trainMins / 60)) + ' h', 'on trains (est.)', 't-hours') +
      (fast ? tile(fmt(vehSpec(fast.vehicle).max_kmh) + ' km/h', 'fastest train: ' + esc(fast.vehicle) + ' · ' + fmt(vehSpec(fast.vehicle).max_mph) + ' mph', 't-fast') : '') +
      (ltrain ? tile(fmt(rideMi(ltrain)) + ' mi', 'longest train ride: ' + esc(ltrain.train) + ' · ' + esc(ltrain.from) + '–' + esc(ltrain.to) + ' · ' + fdate(ltrain.date), 't-longride') : '') + '</div>';

    // the platform: one sprite per vehicle, most ridden first, on a station platform with a name-sign label
    var pf = el('section', 'sec', '<h3>The platform</h3><p class="sub">Every train and bus ridden, at true relative size</p>'), strip = el('div', 'platform'), pimgs = [];
    byVeh.forEach(function (g) {
      var fig = el('figure', isBus(g.legs[0]) ? 'bus' : null);
      fig.title = g.key + ' · ' + g.n + (g.n === 1 ? ' ride' : ' rides') + ' · ' + fmt(g.mi) + ' mi\n' +
        groupLegs(g.legs, function (x) { return x.operator; }).map(function (q) { return q.key + ' ×' + q.n; }).join(', ');
      var pl = el('div', 'pl'), im = trainImg(g.key, 'whole', 9999, 9999);
      pl.setAttribute('data-wires', '');
      if (im) { pl.appendChild(im); pimgs.push(im); } else pl.appendChild(el('span', 'nosprite', esc(g.key)));
      fig.appendChild(pl); fig.appendChild(el('div', 'edge'));
      fig.appendChild(el('figcaption', null, '<span class="stn">' + esc(g.key) + ' ×' + g.n + '</span>'));
      strip.appendChild(fig);
    });
    pf.appendChild(strip); out.appendChild(pf);
    // one shared whole-number scale: the widest vehicle fills the platform (less the .pl side padding)
    scaleTogether(pimgs, function () { return contentW(strip) - 20; }, Math.min(innerWidth, 1000) - 80);

    // by train type (vehicle)
    var sv = el('section', 'sec', '<h3>By train type</h3>'), list = el('div', 'slist');
    byVeh.forEach(function (g) {
      var row = el('div', 'srow tr'), pic = el('div', 'pic'), im = trainImg(g.key, null, 140, 30);
      if (im) pic.appendChild(im);
      var lg = g.legs.reduce(function (a, b) { return rideMi(b) > rideMi(a) ? b : a; });
      row.appendChild(pic);
      row.insertAdjacentHTML('beforeend', '<div class="nm">' + esc(g.key) + '</div><div class="tot">' + totalsText(g, 'ride') + '</div>' +
        shareBar(g, tot, null, 'rides') + '<div class="meta">' + groupLegs(g.legs, function (x) { return x.operator; }).map(function (q) {
          return '<span class="ch"><i style="background:' + opColors(q.key).primary + '"></i>' + esc(q.key) + ' ×' + q.n + '</span>'; }).join('') + '</div>' +
        '<div class="meta">' + esc(svcName(g.legs[0].service)) + ' · ' + spanOf(g.legs) + ' · longest ' + esc(lg.from) + '–' + esc(lg.to) + ' ' + fmt(rideMi(lg)) + ' mi</div>' +
        vehLine(g));
      list.appendChild(row);
    });
    sv.appendChild(list); out.appendChild(sv);

    // by operator
    var so = el('section', 'sec', '<h3>By operator</h3>'), olist = el('div', 'slist');
    byOp.forEach(function (g) {
      var c = opColors(g.key), row = el('div', 'srow opr'), rt = groupLegs(g.legs, function (x) { return [x.from, x.to].sort().join('–'); })[0];
      row.innerHTML = '<div class="sw" style="background:' + c.primary + '"></div><div class="nm">' + esc(g.key) + '</div><div class="tot">' + totalsText(g, 'ride') + '</div>' +
        shareBar(g, tot, c.primary, 'rides');
      var fl = el('div', 'fleet');
      groupLegs(g.legs, function (x) { return x.vehicle; }).forEach(function (q) {
        var it = el('span'), im = trainImg(q.key, null, 90, 20); it.title = q.key + ' ×' + q.n;
        if (im) it.appendChild(im);
        it.insertAdjacentHTML('beforeend', '<small>' + esc(q.key) + ' ×' + q.n + '</small>');
        fl.appendChild(it);
      });
      row.appendChild(fl);
      row.insertAdjacentHTML('beforeend', '<div class="meta">Top route ' + esc(rt.key) + ' ×' + rt.n + ' · ' + spanOf(g.legs) + '</div>');
      olist.appendChild(row);
    });
    so.appendChild(olist); out.appendChild(so);
    return out;
  }

  // Stats: "Metros": counts (no distances) and a card per city with its lines and their trains
  function metroStats() {
    var out = el('section', 'metro-stats'), sys = D.metros, nl = sys.reduce(function (n, sy) { return n + sy.lines.length; }, 0), nv = metroVehicles(sys).length;
    var tile = function (v, k, cls) { return '<div class="tile ' + cls + '"><b>' + v + '</b><span>' + k + '</span></div>'; };
    out.innerHTML = '<div class="stat-head"><h2 class="sec-h">Metros</h2></div>' +
      '<div class="tiles tiles3">' + tile(sys.length, sys.length === 1 ? 'city system' : 'city systems', 't-msys') + tile(nl, nl === 1 ? 'line' : 'lines', 't-mlines') +
      tile(nv, nv === 1 ? 'train type' : 'train types', 't-mtypes') + '</div>';
    var sec = el('section', 'sec', '<h3>By city</h3><p class="sub">Lines ridden and the trains on them; not counted in any distance</p>'), list = el('div', 'slist');
    sys.forEach(function (sy) {
      var row = el('div', 'srow mcity');
      row.innerHTML = '<div class="nm">' + esc(sy.city) + (sy.country ? ' <small class="mut">' + esc(sy.country) + '</small>' : '') + '</div>' +
        '<div class="tot">' + plural(sy.lines.length, 'line', 'lines') + ' · ' + plural(metroVehicles([sy]).length, 'train type', 'train types') + '</div>';
      sy.lines.forEach(function (l) {
        var ml = el('div', 'mrow', '<div class="meta"><span class="ch"><i style="background:' + l.color + '"></i><b>' + esc(l.name) + '</b></span><span>' + esc(l.operator) + '</span></div>');
        var fl = el('div', 'fleet');
        l.vehicles.forEach(function (v) {
          var it = el('span'), im = trainImg(v, null, 90, 20); it.title = v;
          if (im) it.appendChild(im);
          it.insertAdjacentHTML('beforeend', '<small>' + esc(v) + '</small>');
          fl.appendChild(it);
        });
        ml.appendChild(fl); row.appendChild(ml);
      });
      list.appendChild(row);
    });
    sec.appendChild(list); out.appendChild(sec);
    return out;
  }

  document.addEventListener('mousemove', function (e) {
    var t = e.target.closest && e.target.closest('[data-tip]');
    if (t) showTip(e.clientX, e.clientY, t.getAttribute('data-tip')); else if (view !== 'globe') hideTip();
  });

  // ---------- init ----------
  // data.json is untrusted: copy airports / stations / paths into dicts, keep only legs and rides with a real date and
  // known codes (text fields as strings, miles as numbers) and remap the trips' leg indexes to the kept legs
  function clean(data) {
    if (data == null || typeof data !== 'object') data = {};
    var asDict = function (o, ok) {
      var d = dict();
      if (o && typeof o === 'object') Object.keys(o).forEach(function (k) { if (ok(o[k])) d[k] = o[k]; });
      return d;
    };
    var isObj = function (v) { return v != null && typeof v === 'object' && !Array.isArray(v); };
    var strs = function (x, keys) {
      var y = {}; Object.keys(x).forEach(function (k) { if (k !== '__proto__') y[k] = x[k]; });
      keys.forEach(function (k) { if (y[k] != null) y[k] = String(y[k]); else if (k !== 'livery' && k !== 'path') y[k] = ''; });
      y.miles = +y.miles || 0;
      if (y.track_miles != null) y.track_miles = +y.track_miles || 0;
      return y;
    };
    var out = { airports: asDict(data.airports, isObj), stations: asDict(data.stations, isObj), paths: asDict(data.paths, Array.isArray) };
    if (Array.isArray(data.detail)) out.detail = data.detail;
    var src = Array.isArray(data.legs) ? data.legs : [], idx = [];
    out.legs = [];
    src.forEach(function (l, i) {
      if (!isObj(l) || !isDate(l.date) || !own(out.airports, l.from) || !own(out.airports, l.to)) return;
      idx[i] = out.legs.length;
      var cl = strs(l, ['flight', 'airline', 'from', 'to', 'aircraft', 'status', 'livery']);
      // seat: row number + letter only (it is placed on a map by both); confidence from a fixed list
      if (typeof cl.seat === 'string' && /^\d{1,3}[A-Z]$/.test(cl.seat)) cl.seat = cl.seat.replace(/^0+/, ''); else delete cl.seat;
      if (!cl.seat || ['confirmed', 'assigned', 'estimated'].indexOf(cl.seat_conf) < 0) delete cl.seat_conf;
      if (!cl.seat || !/^[FJWY]$/.test(cl.cabin)) delete cl.cabin;
      out.legs.push(cl);
    });
    out.rides = (Array.isArray(data.rides) ? data.rides : []).filter(function (r) {
      return isObj(r) && isDate(r.date) && own(out.stations, r.from) && own(out.stations, r.to);
    }).map(function (r) { return strs(r, ['train', 'operator', 'service', 'vehicle', 'from', 'to', 'status', 'path']); });
    // metros: systems -> lines (text as strings, colour a #hex or grey, path only when it is in paths) -> train names
    var str = function (v) { return v == null ? '' : String(v); };
    out.metros = (Array.isArray(data.metros) ? data.metros : []).filter(isObj).map(function (sy) {
      var lines = (Array.isArray(sy.lines) ? sy.lines : []).filter(isObj).map(function (l) {
        return { id: str(l.id), name: str(l.name), operator: str(l.operator),
          color: typeof l.color === 'string' && /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(l.color) ? l.color : '#8a919c',
          path: typeof l.path === 'string' && own(out.paths, l.path) ? l.path : null,
          vehicles: (Array.isArray(l.vehicles) ? l.vehicles : []).filter(function (v) { return typeof v === 'string' && v; })
            .filter(function (v, i, a) { return a.indexOf(v) === i; }) };
      }).filter(function (l) { return l.name; });
      return { id: str(sy.id), city: str(sy.city), country: str(sy.country), lines: lines };
    }).filter(function (sy) { return sy.city && sy.lines.length; });
    out.trips = (Array.isArray(data.trips) ? data.trips : []).filter(isObj).map(function (t) {
      var ls = (Array.isArray(t.legs) ? t.legs : []).filter(function (i) { return Number.isInteger(i) && i >= 0 && idx[i] != null; });
      return { name: String(t.name == null ? '' : t.name), legs: ls.map(function (i) { return idx[i]; }) };
    });
    return out;
  }
  function start(data) {
    D = clean(data); legs = D.legs;
    var miles = dict(); legs.forEach(function (l) { miles[l.airline] = (miles[l.airline] || 0) + l.miles; });
    airlines = Object.keys(miles).sort(function (a, b) { return miles[b] - miles[a]; });
    airlines.slice(0, 7).forEach(function (a, i) { slotOf[a] = i + 1; });
    applyTheme(); recolor();
    bindFilters();
    var kinds = rideKinds();
    ddMenu.querySelector('[data-view=railyard]').hidden = !kinds.train;
    ddMenu.querySelector('[data-view=busdepot]').hidden = !kinds.bus;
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
    if (renderer && texCanvas) { drawWorld(texCanvas.getContext('2d'), texCanvas.width, texCanvas.height); globeTex.needsUpdate = true; styleArcs(); if (detail) updateDetail(true); }
    if (flyer) startFlyer();
    if (model && selLeg) buildModel(selLeg);
    if (selLeg && !panel.hidden && $('#p-seatmap')) { $('#p-seatmap').innerHTML = ''; mountPanelSeat(seatCfg(selLeg), selLeg); }
    buildLegend();
    if (flat) drawFlat();
    renderPage();
  }
  darkMQ.addEventListener('change', function () { if (themeMode === 'auto') themeChanged(); });
  $('#p-close').onclick = closePanel;
  $('#z-in').onclick = function () { if (flat) flatZoom(1.6, innerWidth / 2, innerHeight / 2); else zoomBy(0.6); };
  $('#z-out').onclick = function () { if (flat) flatZoom(1 / 1.6, innerWidth / 2, innerHeight / 2); else zoomBy(1.6); };
  $('#z-fit').onclick = function () { closePanel(); if (flat) { flatV = { s: 1, ox: 0, oy: 0 }; drawFlat(); return; } fit(); setTimeout(rescaleArcsSoon, reduceMotion ? 0 : 1150); };
  $('#z-flat').onclick = function () { setFlat(!flat); };
  // the title goes home: globe view, panel closed, globe fitted to everything (as the fit button)
  $('#home').onclick = function (e) {
    e.preventDefault();
    if (location.hash !== '#globe') location.hash = 'globe';
    setView('globe');
    $('#z-fit').click();
  };
  $('#z-pixel').onclick = function () { setPixel(!pixel); };
  addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !chooser.hidden) { closeChooser(); return; }
    if (e.key === 'Escape') { if (!ddMenu.hidden) { ddOpen(false); ddBtn.focus(); } else if (!panel.hidden) closePanel(); else if ($('#filters').classList.contains('open')) $('#filter-btn').click(); }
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
    get model() { return !!model; }, get flyer() { return !!flyer; },
    get rides() { return rideGroup ? rideGroup.children.length : 0; }, get arcs() { return arcGroup ? arcGroup.children.length : 0; },
    get metros() { return metroObjs.length; }, get flatMetros() { return flatMetroN; },
    get mode() { return mode; },
    get cam() { return { lat: cam.lat, lon: cam.lon, dist: cam.dist, near: camera ? camera.near : null, arcR: arcR, built: builtDist, anim: !!anim } },
    get detail() { return detail ? { on: detail.mesh.visible, T: detail.T, rad: detail.rad, box: detail.box } : null; },
    get flatView() { return { s: flatV.s, ox: flatV.ox, oy: flatV.oy }; },
    // routes under a screen point, as the click would collect them (globe or flat map)
    pickAll: function (x, y) { return (flat ? flatPickAll(x, y) : pickAll(x, y)).map(function (r) { return r.key; }); },
    get selKey() { return selArc ? selArc.key : null; },
    fly: function (lat, lon, dist) { flyTo(lat, lon, dist); setTimeout(rescaleArcsSoon, reduceMotion ? 0 : 1150); },
    flatScreen: function (key) { var f = flatRoutes.filter(function (q) { return q.r.key === key; })[0]; return f ? f.pts : []; },
    // screen points along a route (by key) on the globe, for tests to click on
    routeScreen: function (key) {
      var o = rideObjs.concat(metroObjs, arcObjs).filter(function (q) { return q.route.key === key; })[0];
      if (!o) return [];
      return o.pts.map(function (p) { var v = p.clone().project(camera); return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight, p.clone().normalize().dot(camera.position) > 1 ? 1 : 0]; });
    },
    // [vehicle, contact wire y, pantograph-head y] for every drawn overhead line in sel (both relative to its container)
    wires: function (sel) {
      return [].slice.call(document.querySelectorAll(sel + ' [data-wires]')).map(function (b) {
        var im = b.querySelector('img.tsprite'), c = b.querySelector(':scope > .cat');
        if (!im) return null;
        var k = parseFloat(im.style.getPropertyValue('--sprite-scale')) || 1, wy = window.TrainSprite && TrainSprite.wireY ? TrainSprite.wireY(im.dataset.vehicle) : null;
        return [im.dataset.vehicle, c ? +c.dataset.contact : null, wy == null ? null : Math.round(im.getBoundingClientRect().top - b.getBoundingClientRect().top + b.clientTop + wy * k)];
      }).filter(Boolean);
    },
    // km from (lat, lon) to the nearest point of any ride line on the globe
    rideNear: function (lat, lon) {
      var v = vec(lat, lon, 1), best = 1e9;
      rideObjs.forEach(function (o) { o.pts.forEach(function (p) { best = Math.min(best, p.clone().normalize().angleTo(v) * 6371); }); });
      return best;
    },
    arcStyle: function () { return arcObjs.map(function (o) { return [!!o.route.est, +o.mat.opacity.toFixed(3)]; }); }, get flatRoutes() { return flatRoutes.length; },
    // screen position of the middle of ride line i (globe), or null when it is behind the globe
    rideAt: function (i) {
      var o = rideObjs[i]; if (!o) return null;
      var p = o.pts[Math.floor(o.pts.length / 2)];
      if (p.dot(camera.position) < 1.02) return null;
      var q = p.clone().project(camera);
      return [(q.x + 1) / 2 * innerWidth, (1 - q.y) / 2 * innerHeight];
    }
  };

  fetch('data.json', { cache: 'no-store', credentials: 'same-origin' })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(start)
    .catch(function (e) { var f = $('#fatal'); f.hidden = false; f.textContent = 'Could not load flight data (' + e.message + ').'; console.error(e); });
})();
