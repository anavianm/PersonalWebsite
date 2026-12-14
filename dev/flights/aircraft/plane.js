/* plane.js: procedural, stylized airliner models for the flights page.
 *
 * Classic script (no modules). Needs THREE (r159 classic build) loaded first.
 *
 *   Data: aircraft.json, an object keyed by display name. It is read from window.AIRCRAFT
 *   (the page build inlines it as `window.AIRCRAFT = {...}`), or passed in with Plane.load(data).
 *   No fetch happens here.
 *
 *   Plane.load(data)                 optional; data = parsed aircraft.json (also accepts an array of
 *                                    records with a `name`).
 *   Plane.spec(typeName)  -> record  never null; unknown names give the "Generic narrow-body" record.
 *   Plane.build(typeName, airlineColorHex[, {livery}]) -> THREE.Group   airlineColorHex may be a livery name ('boeing')
 *                                    Never throws on an unknown name.
 *   Plane.dispose(group)             frees the group's geometries and its airline-colour material.
 *   Plane.types()         -> [display names in aircraft.json order]  (Plane.names is the same)
 *
 * Model frame: metres, nose toward +X, up +Y, wings along Z, fuselage axis on Y=0,
 * fuselage centred on X=0. (Internally built nose +Z, then rotated.)
 * Only geometry and materials are made here: no renderer, no scene, no loop.
 * The neutral materials are shared between all built planes (do not dispose them).
 */
(function () {
  'use strict';

  var GENERIC_NAME = 'Generic narrow-body';
  var GENERIC = {
    name: GENERIC_NAME, aliases: ['Unknown'], manufacturer: null, model: 'Unknown type',
    first_flight: null, length_m: null, wingspan_m: null, height_m: null, typical_seats: null,
    range_km: null, engines: null, cruise_mach: null,
    note: 'Aircraft type not known; a generic narrow-body is shown.',
    params: {
      fuselage_length: 38.5, fuselage_diameter: 3.9, wingspan: 35, wing_sweep_deg: 25,
      wing_root_chord: 7.2, wing_position: 'low', engine_count: 2, engine_mount: 'wing',
      engine_diameter: 2.1, engine_span: [0.31], tail: 'conventional', winglet: 'none',
      double_deck: false, hump: false, height_m: 12
    }
  };

  var LIST = [], INDEX = null;

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); }

  function load(data) {
    var list;
    if (Array.isArray(data)) list = data;
    else if (data && Array.isArray(data.types)) list = data.types;
    else {
      list = [];
      Object.keys(data || {}).forEach(function (k) {
        var r = data[k];
        if (k.charAt(0) === '_' || !r || typeof r !== 'object') return;
        if (!r.name) r.name = k;
        list.push(r);
      });
    }
    list = list.filter(function (r) { return r && r.name; });
    LIST = list.slice();
    INDEX = Object.create(null); // keyed by names from data.json too: no prototype ("constructor" is not a type)
    list.forEach(function (r) { if (r && r.name) INDEX[norm(r.name)] = r; });
    list.forEach(function (r) {
      (r && r.aliases || []).forEach(function (a) { var k = norm(a); if (!(k in INDEX)) INDEX[k] = r; });
    });
  }

  function ensure() {
    if (!INDEX || !LIST.length) {
      var src = typeof window !== 'undefined' && (window.AIRCRAFT || window.AIRCRAFT_DATA);
      if (src) { try { load(src); } catch (e) { INDEX = null; LIST = []; } }
    }
    if (!INDEX) INDEX = Object.create(null);
  }

  function spec(name) {
    ensure();
    var k = norm(name);
    var r = INDEX[k];
    if (!r) r = INDEX[k.replace(/^(the)?(boeing|airbus|embraer|bombardier|mcdonnelldouglas)/, '')];
    return r || INDEX[norm(GENERIC_NAME)] || GENERIC;
  }

  function names() {
    ensure();
    var n = LIST.map(function (r) { return r.name; });
    if (n.indexOf(GENERIC_NAME) < 0) n.push(GENERIC_NAME);
    return n;
  }

  /* ---------- tiny mesh builder ---------- */
  function Geo() { this.p = []; this.i = []; }
  Geo.prototype.v = function (x, y, z) { this.p.push(x, y, z); return this.p.length / 3 - 1; };
  Geo.prototype.t = function (a, b, c) { this.i.push(a, b, c); };
  Geo.prototype.q = function (a, b, c, d) { this.i.push(a, b, c, a, c, d); };
  // append a copy mirrored across X=0 (winding reversed)
  Geo.prototype.mirror = function () {
    var n = this.p.length / 3, k, ni = this.i.length;
    for (k = 0; k < n; k++) this.p.push(-this.p[3 * k], this.p[3 * k + 1], this.p[3 * k + 2]);
    for (k = 0; k < ni; k += 3) this.i.push(this.i[k] + n, this.i[k + 2] + n, this.i[k + 1] + n);
  };
  Geo.prototype.add = function (o) {
    var n = this.p.length / 3;
    Array.prototype.push.apply(this.p, o.p);
    for (var k = 0; k < o.i.length; k++) this.i.push(o.i[k] + n);
  };
  Geo.prototype.build = function () {
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setIndex(this.i);
    g.computeVertexNormals();
    return g;
  };

  // closed polygon fan cap from centroid
  function cap(geo, ids) {
    var cx = 0, cy = 0, cz = 0, n = ids.length;
    ids.forEach(function (id) { cx += geo.p[3 * id]; cy += geo.p[3 * id + 1]; cz += geo.p[3 * id + 2]; });
    var c = geo.v(cx / n, cy / n, cz / n);
    for (var k = 0; k < n; k++) geo.t(c, ids[k], ids[(k + 1) % n]);
  }

  /* ---------- airfoil loft ---------- */
  var AF_U = [1, 0.8, 0.6, 0.42, 0.27, 0.15, 0.07, 0.025, 0, 0.025, 0.07, 0.15, 0.27, 0.42, 0.6, 0.8, 1];
  function naca(u) { // half-thickness for t/c = 1
    return 5 * (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u * u * u - 0.1036 * u * u * u * u);
  }
  // sections: [{x,y,z (leading edge), c (chord), t (t/c)}]; chord runs toward -Z.
  // thickness direction is the span direction rotated 90 deg in the X-Y plane.
  function loft(geo, secs, opts) {
    opts = opts || {};
    var rings = [], n = secs.length;
    for (var s = 0; s < n; s++) {
      var a = secs[Math.max(0, s - 1)], b = secs[Math.min(n - 1, s + 1)];
      var dx = b.x - a.x, dy = b.y - a.y, dl = Math.hypot(dx, dy) || 1;
      var nx = -dy / dl, ny = dx / dl;
      if (opts.flipNormal) { nx = -nx; ny = -ny; }
      var S = secs[s], ring = [];
      for (var k = 0; k < AF_U.length; k++) {
        var u = AF_U[k], upper = k < 8 || (k === 8);
        var h = naca(u) * S.t * S.c * (upper ? 1 : -(opts.symmetric ? 1 : 0.9));
        if (k === 8) h = 0;
        ring.push(geo.v(S.x + nx * h, S.y + ny * h, S.z - u * S.c));
      }
      rings.push(ring);
    }
    var P = AF_U.length;
    for (s = 0; s < n - 1; s++) {
      for (k = 0; k < P; k++) {
        var k2 = (k + 1) % P;
        geo.q(rings[s][k], rings[s][k2], rings[s + 1][k2], rings[s + 1][k]);
      }
    }
    if (opts.capEnd !== false) cap(geo, rings[n - 1]);
    if (opts.capStart) cap(geo, rings[0]);
    return rings;
  }

  /* ---------- surface of revolution (axis along -Z from a front point) ---------- */
  // profile: [[r, a], ...] with a measured backwards along the axis
  function revolve(geo, prof, cx, cy, cz, segs) {
    var rows = [];
    prof.forEach(function (pr) {
      var row = [];
      for (var j = 0; j < segs; j++) {
        var th = j / segs * Math.PI * 2;
        row.push(geo.v(cx + pr[0] * Math.cos(th), cy + pr[0] * Math.sin(th), cz - pr[1]));
      }
      rows.push(row);
    });
    for (var r = 0; r < rows.length - 1; r++)
      for (var j = 0; j < segs; j++) {
        var j2 = (j + 1) % segs;
        geo.q(rows[r][j], rows[r][j2], rows[r + 1][j2], rows[r + 1][j]);
      }
    return rows;
  }

  function ellipsoid(geo, cx, cy, cz, rx, ry, rz, nu, nv) {
    var rows = [];
    for (var i = 0; i <= nv; i++) {
      var ph = -Math.PI / 2 + Math.PI * i / nv, row = [];
      for (var j = 0; j < nu; j++) {
        var th = j / nu * Math.PI * 2;
        row.push(geo.v(cx + rx * Math.cos(ph) * Math.cos(th), cy + ry * Math.cos(ph) * Math.sin(th), cz + rz * Math.sin(ph)));
      }
      rows.push(row);
    }
    for (i = 0; i < nv; i++)
      for (j = 0; j < nu; j++) {
        var j2 = (j + 1) % nu;
        geo.q(rows[i][j], rows[i][j2], rows[i + 1][j2], rows[i + 1][j]);
      }
  }

  function box(geo, x0, x1, y0, y1, z0, z1) {
    var v = [];
    for (var k = 0; k < 8; k++) v.push(geo.v(k & 1 ? x1 : x0, k & 2 ? y1 : y0, k & 4 ? z1 : z0));
    geo.q(v[0], v[1], v[3], v[2]); geo.q(v[4], v[6], v[7], v[5]);
    geo.q(v[0], v[4], v[5], v[1]); geo.q(v[2], v[3], v[7], v[6]);
    geo.q(v[0], v[2], v[6], v[4]); geo.q(v[1], v[5], v[7], v[3]);
  }

  /* ---------- materials ---------- */
  var MAT = null;
  function mats() {
    if (MAT) return MAT;
    var o = { side: THREE.DoubleSide };
    MAT = {
      body: new THREE.MeshStandardMaterial(Object.assign({ color: 0xf4f6f9, roughness: 0.34, metalness: 0.0 }, o)),
      wing: new THREE.MeshStandardMaterial(Object.assign({ color: 0xc3cad3, roughness: 0.42, metalness: 0.12 }, o)),
      dark: new THREE.MeshStandardMaterial(Object.assign({ color: 0x1a2129, roughness: 0.3, metalness: 0.1 }, o)),
      trim: new THREE.MeshStandardMaterial(Object.assign({ color: 0x7d8894, roughness: 0.5, metalness: 0.2 }, o)),
      mask: new THREE.MeshStandardMaterial(Object.assign({ color: 0x07090c, roughness: 0.9, metalness: 0 }, o)) // matte windscreen surround
    };
    return MAT;
  }

  function num(v, d) { return typeof v === 'number' && isFinite(v) && v > 0 ? v : d; }

  /* ---------- the model ---------- */
  function buildGeos(rec) {
    var P = Object.assign({}, GENERIC.params, rec.params || {});
    var L = num(P.fuselage_length, 38.5);
    var D = num(P.fuselage_diameter, 3.9), Dh = num(P.fuselage_height, D);
    var Rx = D / 2, Ry = Dh / 2;
    var b = num(P.wingspan, 35), semi = b / 2;
    var H = num(rec.height_m, num(P.height_m, 12));
    var ln = num(P.nose_len, 1.6) * D;
    var lt = Math.min(num(P.tail_len, 2.7) * D, 0.36 * L);
    var tTail = P.tail === 't-tail';
    // nose_crown: the crown slopes down over nose_crown x the nose length (A380: a long forehead over a short chin)
    var nCs = Math.max(0, Math.min(1, typeof P.nose_crown_shape === 'number' && isFinite(P.nose_crown_shape) ? P.nose_crown_shape : 0));
    var lnC = ln * Math.max(1, Math.min(2, num(P.nose_crown, 1)));
    var nFull = typeof P.nose_fullness === 'number' && isFinite(P.nose_fullness) ? Math.max(-0.5, Math.min(P.nose_fullness, 3)) : 0; // negative: a pointier nose
    var G = { body: new Geo(), wing: new Geo(), color: new Geo(), dark: new Geo(), trim: new Geo(), hinge: new Geo(), mask: new Geo() };
    var S = { wing: new Geo(), color: new Geo(), dark: new Geo(), trim: new Geo() }; // mirrored later

    // hump: a measured crown line (747 upper deck), [[s, y], ...] = metres from the nose, crown height above the axis.
    // Between its first and last points it replaces the crown; only the upper part of each section (above sin 0.35) stretches,
    // so the main-deck window line stays straight. Monotone cubic through the points (no overshoot). Absent = no change.
    var HUMP = (Array.isArray(P.hump) ? P.hump : []).filter(function (q) { return Array.isArray(q) && isFinite(q[0]) && isFinite(q[1]); })
      .sort(function (p, q) { return p[0] - q[0]; });
    var hmT = [];
    if (HUMP.length < 2) HUMP = null;
    else {
      var hd = [];
      for (var hk = 0; hk < HUMP.length - 1; hk++) hd.push((HUMP[hk + 1][1] - HUMP[hk][1]) / Math.max(HUMP[hk + 1][0] - HUMP[hk][0], 1e-6));
      for (hk = 0; hk < HUMP.length; hk++) {
        var da = hk ? hd[hk - 1] : hd[0], db = hk < hd.length ? hd[hk] : hd[hd.length - 1];
        hmT.push(hk && hk < hd.length ? (da * db <= 0 ? 0 : 2 / (1 / da + 1 / db)) : (hk ? da : db));
      }
    }
    function humpY(s) {
      var n = HUMP.length, k = 0;
      while (k < n - 2 && s > HUMP[k + 1][0]) k++;
      var h = HUMP[k + 1][0] - HUMP[k][0], t = Math.max(0, Math.min(1, (s - HUMP[k][0]) / h)), t2 = t * t, t3 = t2 * t;
      return (2 * t3 - 3 * t2 + 1) * HUMP[k][1] + (t3 - 2 * t2 + t) * h * hmT[k] + (-2 * t3 + 3 * t2) * HUMP[k + 1][1] + (t3 - t2) * h * hmT[k + 1];
    }
    function humpW(v) { return v <= 0.35 ? 0 : Math.pow((v - 0.35) / 0.65, 2); }
    // height of the section c at angle th (k = 1 + offset off the skin)
    function secY(c, th, k) { var sn = Math.sin(th), y = c.cy + c.ry * k * sn; return c.hu ? y + c.hu * k * humpW(sn) : y; }

    // fuselage cross-section at distance s from the nose
    function at(s) {
      var z = L / 2 - s, cy = 0, rx = Rx, ry = Ry, u;
      if (s < lnC) {
        // nose: the tip sits low; the crown curves down to it, the chin stays fuller
        u = Math.min(Math.max(s / ln, 0), 1);
        var uT = Math.max(s / lnC, 0);
        if (nFull) { u = 1 - Math.pow(1 - u, 1 + nFull); uT = 1 - Math.pow(1 - uT, 1 + nFull); } // nose_fullness: a blunter nose
        var tipY = -num(P.nose_droop, 0.32) * Ry;
        var ftop = Math.pow(1 - Math.pow(1 - uT, 2.2), 0.7), fbot = Math.pow(1 - Math.pow(1 - u, 3.2), Math.max(0.2, Math.min(1.5, num(P.nose_chin, 0.38)))); // nose_chin: higher = the chin rises more gently from the tip (767)
        // nose_crown_shape 0..1: blends the crown toward a gentler sine rise from the tip (ERJ-145: a long, near-straight forehead), still meeting the body smoothly
        if (nCs > 0) ftop = ftop + (Math.sin(Math.min(uT, 1) * Math.PI / 2) - ftop) * nCs;
        var nTop = tipY + (Ry - tipY) * ftop, nBot = tipY - (Ry + tipY) * fbot;
        ry = (nTop - nBot) / 2; cy = (nTop + nBot) / 2;
        rx = Rx * Math.pow(1 - Math.pow(1 - u, 2.4), 0.52);
      } else if (s > L - lt) {
        // tail cone: the belly sweeps up with no kink (zero slope at the start), the crown drops late
        u = Math.min((s - (L - lt)) / lt, 1);
        // tail_top_drop: how far the crown falls by the end (Ry); tail_up: how far the belly rises (Ry);
        // tail_linear 0..1 blends the belly from a kink-free cosine sweep toward a straight ramp (A330/A350 bellies rise near-linearly)
        var tKl = Math.min(1, Math.max(0, num(P.tail_linear, 0)));
        var top = Ry - num(P.tail_top_drop, 0.6) * Ry * Math.pow(u, 2.1);
        var bot = -Ry + num(P.tail_up, 1.3) * Ry * ((1 - tKl) * (1 - Math.cos(u * Math.PI / 2)) + tKl * u);
        ry = Math.max((top - bot) / 2, 0.04 * Ry); cy = (top + bot) / 2;
        rx = Rx * (1 - 0.86 * Math.pow(u, 1.5));
      }
      var c = { z: z, cy: cy, rx: rx, ry: ry };
      if (HUMP && s >= HUMP[0][0] && s <= HUMP[HUMP.length - 1][0]) c.hu = humpY(s) - (cy + ry);
      return c;
    }
    function surf(s, th, off) {
      var c = at(s), k = 1 + (off || 0);
      return [c.rx * k * Math.cos(th), secY(c, th, k), c.z];
    }
    // hump types: the angle at which the side of the section at s reaches height y (so windows and doors keep true heights)
    function thAt(s, y) {
      var c = at(s), lo = -Math.asin(0.95), hi = Math.asin(0.95), k;
      for (k = 0; k < 30; k++) { var m = (lo + hi) / 2; if (secY(c, m, 1) < y) lo = m; else hi = m; }
      return (lo + hi) / 2;
    }
    // hump types: angle per metre of height at (s, th), relative to the plain section's 1 / (Ry cos th)
    function humpK(s, th) {
      var c = at(s), e = 0.01, dy = (secY(c, th + e, 1) - secY(c, th - e, 1)) / (2 * e);
      return dy > 1e-3 ? Ry * Math.cos(th) / dy : 1;
    }

    // fuselage tube
    // ring angles: 32 around, warped so steps are ~0.65x average on the crown and ~1.35x at the belly (seen least);
    // the parallel mid-section has a constant cross-section, so a few stations there are exact
    var M = 32, ss = [], i, j, ringTh = [];
    for (j = 0; j < M; j++) { var tq = j / M; ringTh.push(1.5 * Math.PI + 2 * Math.PI * tq + 0.35 * Math.sin(2 * Math.PI * tq)); }
    ss.push(lnC * 0.0008); // extra ring right at the tip: no flat facet on round noses
    for (i = 0; i <= 16; i++) ss.push(lnC * Math.max(0.003, Math.pow(i / 16, 1.6)));
    for (i = 1; i < 4; i++) ss.push(lnC + (L - lt - lnC) * i / 4);
    for (i = 0; i <= 12; i++) ss.push(L - lt + lt * (i / 12) * 0.999);
    if (HUMP) { // extra rings at the hump points wherever the existing rings are sparse
      HUMP.forEach(function (q) { if (q[0] > 0.1 && q[0] < L - lt && ss.every(function (s) { return Math.abs(s - q[0]) > 0.3; })) ss.push(q[0]); });
      ss.sort(function (a, b) { return a - b; });
    }
    var fb = G.body, rows = [];
    ss.forEach(function (s) {
      var row = [];
      for (j = 0; j < M; j++) { var p = surf(s, ringTh[j]); row.push(fb.v(p[0], p[1], p[2])); }
      rows.push(row);
    });
    for (i = 0; i < rows.length - 1; i++)
      for (j = 0; j < M; j++) fb.q(rows[i][j], rows[i][(j + 1) % M], rows[i + 1][(j + 1) % M], rows[i + 1][j]);
    var tip = at(0);
    var tipV = fb.v(0, tip.cy, L / 2);
    for (j = 0; j < M; j++) fb.t(tipV, rows[0][(j + 1) % M], rows[0][j]);
    cap(fb, rows[rows.length - 1]);

    // surface patch: fn(a,b) -> [s, theta]
    function patch(geo, fn, na, nb, off) {
      var grid = [];
      for (var a = 0; a <= na; a++) {
        var row = [];
        for (var c = 0; c <= nb; c++) {
          var st = fn(a / na, c / nb), p = surf(st[0], st[1], off || 0.012);
          row.push(geo.v(p[0], p[1], p[2]));
        }
        grid.push(row);
      }
      for (a = 0; a < na; a++) for (c = 0; c < nb; c++) geo.q(grid[a][c], grid[a + 1][c], grid[a + 1][c + 1], grid[a][c + 1]);
    }
    // cockpit windscreen: the strip of nose surface between a lower and an upper height (relative to the radius),
    // so the band wraps around the nose (a V seen head-on, level from the side). Posts split it into panes:
    // a centre post, then per side a large front pane and a side pane whose rear edge is cut at cockpit_back.
    var dd = !!P.double_deck;
    var wyl = num(P.cockpit_low, dd ? 0.42 : 0.3) * Ry, wyu = num(P.cockpit_high, dd ? 0.66 : 0.57) * Ry;
    var sBack = num(P.cockpit_back, 0.62) * ln;
    function yOn(s, th) { return secY(at(s), th, 1); }
    function sWhere(th, y, sMax) { // first distance from the nose at which the surface at angle th reaches height y
      var lo = 0, hi = sMax, k;
      if (yOn(hi, th) < y) return sMax;
      for (k = 0; k < 30; k++) { var m = (lo + hi) / 2; if (yOn(m, th) < y) lo = m; else hi = m; }
      return hi;
    }
    // optional per-type overrides (all absent = the original layout): cockpit_panes, cockpit_post, cockpit_slope,
    // cockpit_round, window_w/h/y/round, door_round, door_y, exits, exit_w/h, doors_upper
    function fnum(v, d) { return typeof v === 'number' && isFinite(v) ? v : d; }
    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
    // cockpit_post: one width (rad) for every post, or a list with one width per inner boundary (from the side)
    var cpl = Array.isArray(P.cockpit_post) ? P.cockpit_post.filter(function (v) { return typeof v === 'number' && isFinite(v) && v >= 0; }) : [];
    var spost = num(P.cockpit_post, cpl.length ? cpl[0] || 0.05 : 0.05), cpost = typeof P.cockpit_post === 'number' && P.cockpit_post > 0 || cpl.length ? 0.7 * spost : 0.035;
    function postW(k) { return cpl.length ? cpl[Math.min(k, cpl.length - 1)] : spost; }
    var thSplit = num(P.cockpit_split, 1.0), panes;
    var cbs = (Array.isArray(P.cockpit_panes) ? P.cockpit_panes : []).filter(function (v) {
      return typeof v === 'number' && isFinite(v) && v >= 0 && v < Math.PI / 2 - cpost;
    }).sort(function (x, y) { return x - y; });
    if (cbs.length) // boundaries from the side toward the centre; the first pane is the side pane cut at cockpit_back
      panes = cbs.map(function (b0, k) {
        return [k ? b0 + postW(k - 1) / 2 : b0, k < cbs.length - 1 ? cbs[k + 1] - postW(k) / 2 : Math.PI / 2 - cpost / 2, k === 0];
      }).reverse();
    else panes = [[thSplit + spost / 2, Math.PI / 2 - cpost / 2, false], [0.28, thSplit - spost / 2, true]];
    // cockpit_slope: the lower (and upper) edge rises by slope x Ry per nose length behind the front of the band
    var csl = P.cockpit_slope, slLo = 0, slUp = 0;
    if (Array.isArray(csl)) { slLo = fnum(csl[0], 0); slUp = fnum(csl[1], slLo); }
    else if (typeof csl === 'number' && isFinite(csl)) { slLo = csl; slUp = csl / 2; }
    var refLo = slLo ? sWhere(Math.PI / 2, wyl, 1.6 * ln) : 0, refUp = slUp ? sWhere(Math.PI / 2, wyu, 1.6 * ln) : 0;
    // one fixed-target pass (no feedback), and an edge only moves where the surface reaches the new height
    // cockpit_front: metres from the nose tip; no pane edge starts ahead of it, so on a pointed nose the true band
    // heights keep the windscreen at its real station (the front panes' lower edge then follows that station)
    var cFront = Math.max(0, num(P.cockpit_front, 0));
    function sEdge(th, y, sl, ref, cap) {
      var sE = Math.min(sWhere(th, y, 1.6 * ln), cap);
      if (sl) { var t = sWhere(th, y + sl * Ry * Math.max(0, sE - ref) / ln, 1.6 * ln); if (t < 1.6 * ln) sE = Math.min(t, cap); }
      return cFront > 0 ? Math.min(Math.max(sE, cFront), Math.max(cap, cFront)) : sE;
    }
    var cRnd = clamp(fnum(P.cockpit_round, 0), 0, 1);
    // cockpit_frame: a dark surround (margin in metres) behind all the panes, like the black windscreen mask of the A350/787
    var cFr = num(P.cockpit_frame, 0);
    // cockpit_polys: explicit panes, each a list of [s, th] corners (s = metres from the nose tip, th = angle around the
    // body: 0 = side at the section centre, PI/2 = top centre; head-on th = acos(x / half-width)). One side, mirrored.
    // When given, they replace the band panes above; cockpit_mask_poly (same form) is the dark surround (787/A350 mask).
    function polyOk(pl) { return Array.isArray(pl) && pl.length >= 3 && pl.every(function (q) { return Array.isArray(q) && isFinite(q[0]) && isFinite(q[1]); }); }
    var cPolys = Array.isArray(P.cockpit_polys) ? P.cockpit_polys.filter(polyOk) : [];
    function drawPoly(geo, pl, off) {
      var n = pl.length, c = [0, 0];
      pl.forEach(function (q) { c[0] += q[0] / n; c[1] += q[1] / n; });
      [1, -1].forEach(function (side) {
        patch(geo, function (a, w) {
          var e = a * n, k = Math.min(Math.floor(e), n - 1), f = e - k, p0 = pl[k], p1 = pl[(k + 1) % n];
          var ss = p0[0] + (p1[0] - p0[0]) * f, th = p0[1] + (p1[1] - p0[1]) * f;
          ss = c[0] + (ss - c[0]) * w; th = c[1] + (th - c[1]) * w;
          return [ss, side > 0 ? th : Math.PI - th];
        }, 4 * n, 3, off);
      });
    }
    if (cPolys.length) {
      if (polyOk(P.cockpit_mask_poly)) drawPoly(G.mask, P.cockpit_mask_poly, 0.008);
      cPolys.forEach(function (pl) { drawPoly(G.dark, pl, 0.01); });
      panes = [];
    }
    if (cFr > 0 && panes.length) {
      var thF = Math.max(0.05, Math.min.apply(null, panes.map(function (pn) { return pn[0]; })) - cFr / Rx);
      [1, -1].forEach(function (side) {
        patch(G.mask, function (a, w) {
          var th = thF + (Math.PI / 2 - thF) * a, cap = sBack + cFr - 0.12 * ln * a;
          var s0w = sEdge(th, wyl - cFr, slLo, refLo, cap), s1w = sEdge(th, wyu + cFr, slUp, refUp, cap);
          if (s0w > s1w) s0w = s1w;
          return [s0w + (s1w - s0w) * w, side > 0 ? th : Math.PI - th];
        }, 14, 4, 0.008);
      });
    }
    panes.forEach(function (pn) {
      if (!(pn[1] > pn[0])) return;
      var ra = 0, rh = 0, na = 10;
      if (cRnd > 0) { // rounded corners: inset the height range near both ends; more columns in the corners
        rh = 0.5 * cRnd; na = 16;
        ra = Math.min(0.45, rh * (wyu - wyl) / Math.max((pn[1] - pn[0]) * 0.8 * Rx, 1e-3));
      }
      [1, -1].forEach(function (side) {
        patch(G.dark, function (a, w) {
          if (ra > 0) {
            var ix = a * na;
            a = ix <= 4 ? ra * ix / 4 : ix >= na - 4 ? 1 - ra * (na - ix) / 4 : ra + (1 - 2 * ra) * (ix - 4) / (na - 8);
            var t = a < ra ? (ra - a) / ra : a > 1 - ra ? (a - 1 + ra) / ra : 0, ins = rh * (1 - Math.sqrt(Math.max(0, 1 - t * t)));
            w = ins + (1 - 2 * ins) * w;
          }
          var th = pn[0] + (pn[1] - pn[0]) * a, cap = pn[2] ? sBack - 0.12 * ln * (th - pn[0]) / (pn[1] - pn[0]) : sBack; // every pane ends by cockpit_back (no slivers running aft)
          var s0w = sEdge(th, wyl, slLo, refLo, cap), s1w = sEdge(th, wyu, slUp, refUp, cap);
          if ((slLo || slUp) && s0w > s1w) s0w = s1w;
          return [s0w + (s1w - s0w) * w, side > 0 ? th : Math.PI - th];
        }, na, 4, 0.01);
      });
    });
    // cabin windows: individual windows (one side, mirrored), gaps at the doors and exits
    var s0 = ln * 1.08, s1 = L - lt * 0.82, pitch = num(P.window_pitch, 0.97);
    // a very long nose (A380) must not push the cabin windows behind door 1: start just ahead of it instead
    var d1 = Array.isArray(P.doors) && P.doors.length ? Math.min.apply(null, P.doors) * L : 0;
    if (d1 > 0 && s0 > d1 + 1.05) s0 = d1 - 0.6;
    // window_start: metres from the nose where the main (and, as [main, upper], the upper-deck) window rows begin (747 nose)
    var wSt = Array.isArray(P.window_start) ? P.window_start : [P.window_start];
    if (num(wSt[0], 0) > 0) s0 = wSt[0];
    // window_end: fraction of the length where the cabin window row stops (CRJ: ahead of the rear engines)
    if (num(P.window_end, 0) > 0) s1 = Math.min(s1, P.window_end * L);
    var winW = num(P.window_w, 0.3 * num(P.window_scale, 1)), winH = num(P.window_h, 0.42 * num(P.window_scale, 1));
    var winR = clamp(fnum(P.window_round, 0), 0, 1);
    // one window centred at (sc, thc); w along the body, h in metres mapped to angle; rounded = a fan of triangles
    function win(geo, sc, thc, w, h) {
      var hk = 1; // hump types: thc is read as the height sin(thc) x Ry, kept true on the stretched section
      if (HUMP) { thc = thAt(sc, Math.sin(thc) * Ry); hk = humpK(sc, thc); }
      if (!(winR > 0)) { patch(geo, function (a, v) { return [sc + (a - 0.5) * w, thc + (v - 0.5) * h * hk / Ry]; }, 1, 1, 0.009); return; }
      var r = winR * Math.min(w, h) / 2, n = 2, ids = [], k, p = surf(sc, thc, 0.009), c = geo.v(p[0], p[1], p[2]);
      [[w / 2 - r, h / 2 - r, 0], [r - w / 2, h / 2 - r, 1], [r - w / 2, r - h / 2, 2], [w / 2 - r, r - h / 2, 3]].forEach(function (q) {
        for (var m = 0; m <= n; m++) {
          var an = (q[2] + m / n) * Math.PI / 2, pp = surf(sc + q[0] + r * Math.cos(an), thc + (q[1] + r * Math.sin(an)) * hk / Ry, 0.009);
          ids.push(geo.v(pp[0], pp[1], pp[2]));
        }
      });
      for (k = 0; k < ids.length; k++) geo.t(c, ids[k], ids[(k + 1) % ids.length]);
    }
    function fracs(v) { return (Array.isArray(v) ? v : []).filter(function (f) { return typeof f === 'number' && isFinite(f) && f > 0 && f < 1; }); }
    // door centres as fractions of overall length from the nose
    var doors = (Array.isArray(P.doors) ? P.doors : [0.12, 0.32, 0.6, 0.86]).map(function (f) { return (f * L - s0) / (s1 - s0); });
    var doorW = num(P.door_width, 1.07), doorH = Math.min(num(P.door_height, 1.95), 0.62 * Dh), lw = 0.045, rc = 0.3 * doorW;
    if (typeof P.door_round === 'number') rc = Math.min(clamp(fnum(P.door_round, 0.3), 0, 0.5) * doorW, doorH / 2);
    var doorDy = fnum(P.door_y, 0);
    var winTh = 0.22;
    var thOf = function (y) { return Math.asin(Math.max(-0.95, Math.min(0.95, y / Ry))); };
    // rounded rectangle in (s, height) traced as a thin band; height maps to angle on the side of the body
    function outline(sc, yTop, ow, oh, orc) {
      var yBot = yTop - oh, pts = [], n = 3, k;
      [[sc + ow / 2 - orc, yTop - orc, 0], [sc - ow / 2 + orc, yTop - orc, 1], [sc - ow / 2 + orc, yBot + orc, 2], [sc + ow / 2 - orc, yBot + orc, 3]]
        .forEach(function (c) { for (k = 0; k <= n; k++) { var an = (c[2] + k / n) * Math.PI / 2; pts.push([c[0] + orc * Math.cos(an), c[1] + orc * Math.sin(an)]); } });
      pts.push(pts[0]);
      for (k = 0; k < pts.length - 1; k++) (function (A, B) {
        var dx = B[0] - A[0], dy = B[1] - A[1], dl = Math.hypot(dx, dy) || 1, nx = -dy / dl * lw / 2, ny = dx / dl * lw / 2;
        patch(S.trim, function (a, w) {
          var x = A[0] + dx * a + nx * (2 * w - 1), y = A[1] + dy * a + ny * (2 * w - 1);
          return [x, HUMP ? thAt(x, y) : thOf(y)];
        }, Math.max(1, Math.ceil(Math.hypot(dx, dy) / Math.min(0.3, 0.12 * Ry))), 1, 0.01);
      })(pts[k], pts[k + 1]);
    }
    function door(sc, th) { // door with its window in the upper part, in line with the window row at angle th
      outline(sc, Math.sin(th) * Ry + 0.5 + doorDy, doorW, doorH, rc);
      var wTh = doorDy && !dd ? thOf(Math.sin(th) * Ry + doorDy) : th; // double-deck door windows stay on the row
      // with window_y set, the door window lines up with the cabin windows, kept inside the door
      if (!dd && typeof P.window_y === 'number' && isFinite(P.window_y)) {
        var yT = Math.sin(th) * Ry + 0.5 + doorDy;
        wTh = thOf(clamp(clamp(P.window_y, -0.95, 0.95) * Ry, yT - doorH + 0.55, yT - 0.3));
      }
      win(S.dark, sc, wTh, 0.26, 0.4);
    }
    // double-deck: main-deck doors follow the main window row (window_y) rather than the single-deck default
    var mainTh = dd && typeof P.window_y === 'number' && isFinite(P.window_y) ? Math.asin(clamp(P.window_y, -0.95, 0.95)) : winTh;
    doors.forEach(function (dp) { door(s0 + dp * (s1 - s0), mainTh); });
    var rowTh = dd ? [-0.22, 0.62] : [0.22];
    if (dd && typeof P.window_y_upper === 'number' && isFinite(P.window_y_upper)) rowTh[1] = Math.asin(clamp(P.window_y_upper, -0.95, 0.95));
    if (typeof P.window_y === 'number' && isFinite(P.window_y)) rowTh[0] = Math.asin(clamp(P.window_y, -0.95, 0.95));
    // upper-deck doors (double-deck types) on the upper window row
    var upDoors = dd ? fracs(P.doors_upper).map(function (f) { return f * L; }) : [];
    // their top sits above the upper window row like the main-deck doors (kept below the crown); the window keeps to the row
    var dUpH = Math.min(num(P.door_upper_height, doorH), 0.45 * Dh), yUpTop = Math.min(Math.sin(rowTh[1]) * Ry + 0.5 + doorDy, Ry - 0.1 * Dh);
    upDoors.forEach(function (sc) {
      var yT = HUMP ? Math.min(Math.sin(rowTh[1]) * Ry + 0.5 + doorDy, humpY(sc) - 0.1 * Dh) : yUpTop; // hump: below the local crown
      outline(sc, yT, doorW, dUpH, Math.min(rc, dUpH / 2));
      win(S.dark, sc, thOf(Math.min(Math.sin(rowTh[1]) * Ry, yT - 0.35)), 0.26, 0.4);
    });
    // over-wing exits: small rounded hatches with a window on the main window row
    var exitW = num(P.exit_w, 0.5), exitH = num(P.exit_h, 0.95), exits = fracs(P.exits).map(function (f) { return f * L; });
    exits.forEach(function (sc) {
      outline(sc, Math.sin(rowTh[0]) * Ry + Math.max(0.3, winH / 2 + 0.12), exitW, exitH,
        Math.min(clamp(fnum(P.door_round, 0.3), 0, 0.5) * exitW, exitH / 2));
      win(S.dark, sc, rowTh[0], Math.min(winW, exitW - 0.12), winH);
    });
    rowTh.forEach(function (thc, ri) {
      var gaps = ri ? upDoors : exits, gapR = ri ? 1.05 : exitW / 2 + winW / 2 + 0.05;
      // upper deck: its windows begin where the crown is nearly full
      for (var sw0 = ri ? (num(wSt[1], 0) > 0 ? wSt[1] : Math.max(s0, 0.9 * lnC)) : s0; sw0 < s1; sw0 += pitch) {
        var f = (sw0 - s0) / (s1 - s0);
        // hump types: upper-deck windows only where the hump stands well above the row
        if (ri && HUMP && (sw0 > HUMP[HUMP.length - 1][0] || humpY(sw0) < Math.sin(thc) * Ry + 0.6)) continue;
        if (doors.some(function (dp) { return Math.abs(dp - f) * (s1 - s0) < 1.05; })) continue;
        if (gaps.some(function (sc) { return Math.abs(sc - sw0) < gapR; })) continue;
        win(S.dark, sw0, thc, winW, winH);
      }
    });

    // wing planform
    var sweepLE = (num(P.wing_sweep_deg, 25) + 4) * Math.PI / 180, tanLE = Math.tan(sweepLE);
    var tanDih = Math.tan(num(P.dihedral_deg, 5.5) * Math.PI / 180);
    var cr = num(P.wing_root_chord, 7), taper = num(P.wing_taper, 0.2), ct = cr * taper;
    var station = num(P.wing_station, 0.46);
    var zLE0 = L / 2 - station * L + 0.25 * cr;
    var y0 = typeof P.wing_height === 'number' && isFinite(P.wing_height) ? P.wing_height * Ry : -0.52 * Ry; // wing root height, fraction of Ry
    var wl = P.winglet || 'none';
    // winglet shapes: [height / semi-span, bend radius / height, cant from vertical]
    var WL = { blended: [0.11, 0.35, 0.25], sharklet: [0.13, 0.2, 0.12], curved: [0.11, 0.9, 0.35], 'split-scimitar': [0.14, 0.25, 0.15] };
    function wlReach(h, rb, cant) { // spanwise reach of an upturned winglet
      var ang = Math.PI / 2 - cant, straight = Math.max(h - rb * (1 - Math.cos(ang)), 0) / Math.cos(cant);
      return rb * Math.sin(ang) + straight * Math.sin(cant);
    }
    var xt = wl === 'raked' ? semi * 0.88 : WL[wl] ? semi - wlReach(WL[wl][0] * semi, WL[wl][1] * WL[wl][0] * semi, WL[wl][2]) : semi;
    var flex = typeof P.wing_flex === 'number' ? P.wing_flex : 0;
    var kink = P.wing_kink !== false;
    var xk = kink ? Math.max(0.33 * semi, Rx * 1.2) : 0;
    var ck = kink ? Math.max(cr - xk * tanLE, ct * 1.4) : cr;
    function wingAt(x) {
      var c;
      if (kink && x <= xk) c = cr + (ck - cr) * (x / xk);
      else c = ck + (ct - ck) * Math.min(1, (x - xk) / (xt - xk));
      return { x: x, y: y0 + x * tanDih + flex * semi * Math.pow(x / semi, 2), z: zLE0 - x * tanLE, c: c };
    }
    function yAt(x) { return y0 + x * tanDih + flex * semi * Math.pow(x / semi, 2); }
    function sec(x, t) { var w = wingAt(x); w.t = t; return w; }
    var secs = [sec(0, 0.17)];
    if (kink) secs.push(sec(xk, 0.14));
    secs.push(sec((xk + xt) / 2, 0.12));
    secs.push(sec(xt, 0.105));
    var T = secs[secs.length - 1];

    function wingletSecs(h, rb, cant, k, teS, nArc) {
      var out = [], ang = Math.PI / 2 - cant, arcLen = rb * ang, straight = Math.max(h - rb * (1 - Math.cos(ang)), 0) / Math.cos(cant);
      var total = arcLen + straight;
      function push(dx, dy, len) {
        var f = len / total, c = T.c * (1 - (1 - k) * f);
        out.push({ x: T.x + dx, y: T.y + dy, z: T.z - f * T.c * (1 - k) - len * teS, c: c, t: 0.09 });
      }
      for (var a = 1; a <= nArc; a++) {
        var al = ang * a / nArc;
        push(rb * Math.sin(al), rb * (1 - Math.cos(al)), rb * al);
      }
      var ex = rb * Math.sin(ang), ey = rb * (1 - Math.cos(ang));
      push(ex + straight * Math.sin(cant), ey + straight * Math.cos(cant), total);
      return out;
    }
    var hW;
    if (wl === 'blended') { hW = 0.11 * semi; secs = secs.concat(wingletSecs(hW, 0.35 * hW, 0.25, 0.38, 0.25, 4)); }
    else if (wl === 'sharklet') { hW = 0.13 * semi; secs = secs.concat(wingletSecs(hW, 0.2 * hW, 0.12, 0.3, 0.45, 4)); }
    else if (wl === 'curved') { hW = 0.11 * semi; secs = secs.concat(wingletSecs(hW, 0.9 * hW, 0.35, 0.25, 0.55, 6)); }
    else if (wl === 'split-scimitar') {
      hW = 0.14 * semi; secs = secs.concat(wingletSecs(hW, 0.25 * hW, 0.15, 0.28, 0.4, 4));
      var l2 = 0.42 * hW, ca = 0.75;
      loft(S.wing, [
        { x: T.x - 0.02, y: T.y, z: T.z - 0.05 * T.c, c: 0.6 * T.c, t: 0.09 },
        { x: T.x + l2 * 0.5 * Math.sin(ca), y: T.y - l2 * 0.5 * Math.cos(ca), z: T.z - 0.3 * T.c, c: 0.42 * T.c, t: 0.09 },
        { x: T.x + l2 * Math.sin(ca), y: T.y - l2 * Math.cos(ca), z: T.z - 0.62 * T.c, c: 0.22 * T.c, t: 0.09 }
      ], { flipNormal: true });
    } else if (wl === 'raked') {
      // raked tip: the leading edge sweeps back harder while the trailing edge stays nearly straight
      var rl = semi - xt, teT = T.z - T.c;
      [0.25, 0.5, 0.75, 0.92, 1].forEach(function (f) {
        var x = xt + rl * f, zl = T.z - rl * f * Math.tan(sweepLE + 0.24 * f);
        var zt = teT - rl * f * Math.tan(sweepLE * 0.85);
        var c = Math.max(zl - zt, 0.12 * T.c) * (f === 1 ? 0.55 : 1);
        secs.push({ x: x, y: yAt(x), z: f === 1 ? zl - 0.2 * c : zl, c: c, t: 0.1 });
      });
    }
    if (wl === 'fence' || P.wingtip_fence) {
      var hf = 0.055 * semi;
      // a thin swept plate (A380 style): pointed above and below, the leading edge swept back from the wing
      loft(S.wing, [
        { x: T.x + 0.05, y: T.y - 0.45 * hf, z: T.z - 0.55 * T.c, c: 0.25 * T.c, t: 0.04 },
        { x: T.x + 0.05, y: T.y, z: T.z + 0.18 * T.c, c: 1.15 * T.c, t: 0.05 },
        { x: T.x + 0.05, y: T.y + 0.6 * hf, z: T.z - 0.3 * T.c, c: 0.6 * T.c, t: 0.04 },
        { x: T.x + 0.05, y: T.y + hf, z: T.z - 0.75 * T.c, c: 0.22 * T.c, t: 0.035 }
      ], { capStart: true });
    }
    if (wl === 'none') secs.push({ x: T.x + 0.04 * T.c, y: T.y, z: T.z - 0.25 * T.c, c: 0.6 * T.c, t: 0.07 });
    loft(S.wing, secs);
    // winglet span start and the mid-chord points at its root and tip, for liveries that paint the winglets
    var WT = secs[secs.length - 1], wlet = WL[wl] ? { x0: T.x, a: [T.z - 0.5 * T.c, T.y], b: [WT.z - 0.5 * WT.c, WT.y], c: T.c } : null;

    // wing-body fairing
    ellipsoid(G.body, 0, -0.5 * Ry, zLE0 - 0.42 * cr, 0.97 * Rx, 0.62 * Ry, 0.74 * cr, 20, 8);

    // engines
    var De = num(P.engine_diameter, 2), nEng = Math.max(0, Math.round(num(P.engine_count, 2)));
    var chev = P.chevrons ? Math.round(num(P.chevrons, 12)) : 0;
    // le = fan-cowl length; the core cowl, core nozzle and plug extend behind it (to about 1.45 le)
    function nacelle(cx, cy, zf, le, D) {
      var N = chev ? chev * 5 : 28, j, th;
      // fan cowl: rounded lip, widest at ~25%, long taper to the fan nozzle
      var cowl = [[0.405, 0.04], [0.425, 0.01], [0.452, 0.0], [0.48, 0.012], [0.497, 0.045], [0.505, 0.11], [0.503, 0.22],
        [0.492, 0.38], [0.47, 0.55], [0.44, 0.71], [0.408, 0.86], [0.38, 1.0]];
      var rows = revolve(S.color, cowl.map(function (p) { return [p[0] * D, p[1] * le]; }), cx, cy, zf, N);
      // inner lip so the intake has depth
      revolve(S.color, [[0.405, 0.035], [0.39, 0.1]].map(function (p) { return [p[0] * D, p[1] * le]; }), cx, cy, zf, Math.min(N, 28));
      // chevrons: the fan-cowl trailing edge is a smooth wave (rounded tips and valleys), tips tucked slightly in
      var last = rows[rows.length - 1];
      if (chev) {
        var tl = 0.13 * le, R0 = 0.38 * D, band = [last], nr = 5;
        for (var q = 1; q <= nr; q++) {
          var ring = [];
          for (j = 0; j < N; j++) {
            th = j / N * Math.PI * 2;
            var wv = Math.pow(0.5 - 0.5 * Math.cos(th * chev), 1.15), e = q / nr;
            var r = R0 - 0.035 * D * e * wv, z = zf - le - tl * wv * e;
            ring.push(S.color.v(cx + r * Math.cos(th), cy + r * Math.sin(th), z));
          }
          band.push(ring);
        }
        for (q = 0; q < nr; q++) for (j = 0; j < N; j++) {
          var j2 = (j + 1) % N; S.color.q(band[q][j], band[q][j2], band[q + 1][j2], band[q + 1][j]);
        }
      }
      // dark fan face + spinner
      var fz = zf - 0.1 * le, c0 = S.dark.v(cx, cy, fz), r0 = [];
      for (j = 0; j < N; j++) { th = j / N * Math.PI * 2; r0.push(S.dark.v(cx + 0.39 * D * Math.cos(th), cy + 0.39 * D * Math.sin(th), fz)); }
      for (j = 0; j < N; j++) S.dark.t(c0, r0[j], r0[(j + 1) % N]);
      revolve(S.trim, [[0.001, 0.02], [0.07, 0.05], [0.13, 0.1]].map(function (p) { return [p[0] * D, p[1] * le]; }), cx, cy, zf, 16);
      // dark annulus inside the fan nozzle, then the core cowl, core nozzle and plug
      revolve(S.dark, [[0.38, 0.99], [0.3, 0.99]].map(function (p) { return [p[0] * D, p[1] * le]; }), cx, cy, zf, 20);
      revolve(S.trim, [[0.3, 0.95], [0.3, 1.08], [0.27, 1.22], [0.23, 1.3]].map(function (p) { return [p[0] * D, p[1] * le]; }), cx, cy, zf, 20);
      revolve(S.dark, [[0.23, 1.3], [0.16, 1.3]].map(function (p) { return [p[0] * D, p[1] * le]; }), cx, cy, zf, 20);
      revolve(S.trim, [[0.16, 1.28], [0.13, 1.36], [0.07, 1.42], [0.005, 1.46]].map(function (p) { return [p[0] * D, p[1] * le]; }), cx, cy, zf, 16);
    }
    if (P.engine_mount === 'tail') {
      var le = num(P.nacelle_length, 2.3 * De), se = num(P.engine_station, 0.7) * L, cs = at(se);
      var ex2 = cs.rx + 0.5 * De + 0.28 * De, ey = cs.cy + num(P.engine_height, 0.3) * Ry, zf = cs.z + 0.5 * le;
      nacelle(ex2, ey, zf, le, De);
      box(S.wing, cs.rx * 0.5, ex2 - 0.3 * De, ey - 0.08 * De, ey + 0.08 * De, cs.z - 0.3 * le, cs.z + 0.2 * le);
    } else if (nEng > 0) {
      var span = Array.isArray(P.engine_span) && P.engine_span.length ? P.engine_span : [0.31];
      var NAC = []; // wing nacelles (one side) for nacelle decals
      var perSide = Math.max(1, Math.round(nEng / 2)), nSq = Math.min(1.5, num(P.nacelle_squash, 1));
      for (i = 0; i < perSide; i++) {
        var fx = span[Math.min(i, span.length - 1)] + (i >= span.length ? 0.25 * (i - span.length + 1) : 0);
        var w = wingAt(fx * semi);
        var leW = num(P.nacelle_length, 1.6 * De);
        var cyE = w.y - 0.5 * De - (typeof P.nacelle_gap === 'number' && isFinite(P.nacelle_gap) ? P.nacelle_gap : 0.06) * De - 0.02 * w.c;
        var zfE = w.z + num(P.nacelle_forward, 0.78) * leW;
        var mk = [S.color.p.length, S.dark.p.length, S.trim.p.length];
        nacelle(w.x, cyE, zfE, leW, De);
        NAC.push({ x: w.x, y: cyE, z: zfE, le: leW, D: De });
        if (nSq !== 1) [S.color, S.dark, S.trim].forEach(function (g, gi) { // nacelle_squash: flatten the lower half of the cowl
          for (var q = mk[gi] + 1; q < g.p.length; q += 3) if (g.p[q] < cyE) g.p[q] = cyE + (g.p[q] - cyE) * nSq;
        });
        // pylon: a thin blade from the top of the cowl up into the wing, swept like the wing box
        loft(S.wing, [
          { x: w.x, y: cyE + 0.42 * De, z: zfE - 0.22 * leW, c: Math.max(0.6 * leW, zfE - 0.22 * leW - (w.z - 0.55 * w.c)), t: 0.1 },
          { x: w.x, y: w.y + 0.01 * w.c, z: w.z + 0.02 * w.c, c: 0.55 * w.c, t: 0.1 }
        ], { symmetric: true, capStart: true });
      }
    }

    // vertical fin
    var hF = num(P.fin_height, 0.98 * (H - 1.35 * Dh));
    hF = Math.max(hF, 0.9 * Dh);
    var cFr = num(P.fin_chord, (tTail ? 1.75 : 1.8) * D);
    var finSwP = typeof P.fin_sweep_deg === 'number' && isFinite(P.fin_sweep_deg) ? P.fin_sweep_deg : null;
    var sTE = L * Math.min(1, Math.max(0.8, num(P.fin_station, 0.975))), finSweep = (finSwP !== null ? finSwP : tTail ? 46 : 40) * Math.PI / 180;
    if (tTail) { // keep the swept T-tail (fin tip + stabiliser tips) inside the overall length
      var cFt0 = 0.72 * cFr, tipLE = sTE - cFr + hF * Math.tan(finSweep);
      var stHalf = num(P.stab_span, 0.42 * b) / 2;
      var aft = Math.max(tipLE + cFt0, tipLE + stHalf * Math.tan(32 * Math.PI / 180) + 0.45 * 1.05 * cFt0);
      var ovh = Math.max(0, fnum(P.tail_overhang, 0)); // metres the fin/stabiliser may reach past the fuselage end
      if (aft > L + ovh) sTE -= aft - L - ovh;
    }
    var finT = at(sTE - 0.15 * cFr);
    var yF = finT.cy + finT.ry - 0.05 * Ry;
    var zFle = (L / 2 - sTE) + cFr;
    var cFt = cFr * num(P.fin_taper, tTail ? 0.72 : 0.3);
    var finSecs, fLE, fC;
    if (tTail || finSwP !== null) { // fin_sweep_deg sets the leading-edge sweep on a conventional fin too
      fLE = function (f) { return zFle - f * hF * Math.tan(finSweep); };
    } else {
      // conventional fin: trailing edge (rudder hinge side) leans slightly aft, leading edge follows from the tip chord
      var teS = Math.tan(num(P.fin_te_sweep_deg, 7) * Math.PI / 180), teRoot = zFle - cFr;
      var leTip = teRoot - hF * teS + cFt;
      fLE = function (f) { return zFle + (leTip - zFle) * f; };
    }
    fC = function (f) { return cFr + (cFt - cFr) * f; };
    // dorsal fillet: the leading edge curves forward into the top of the fuselage near the root
    var fil = num(P.fin_fillet, tTail ? 0.12 : 0.32) * cFr;
    // fin_dorsal: a long, low dorsal strake (metres ahead of the root leading edge) over the lowest 12% of the fin
    var dors = num(P.fin_dorsal, 0);
    finSecs = [-0.03, 0.02, 0.06, 0.11, 0.18, 0.45, 0.75, 1].map(function (f) {
      var ff = Math.max(f, 0), k = Math.pow(Math.max(0, 1 - ff / 0.2), 2), le = fLE(ff) + fil * k;
      if (dors) le += dors * Math.pow(Math.max(0, 1 - ff / 0.12), 3);
      return { x: 0, y: yF + f * hF, z: le, c: le - (fLE(ff) - fC(ff)), t: (tTail ? 0.12 : 0.1) * (1 - 0.2 * ff) };
    });
    finSecs[0].y -= 0.25 * Ry;
    loft(G.color, finSecs, { symmetric: true });
    // rudder hinge line, both sides. Its own mesh: a livery paints the line in the fin shader instead (under its decals)
    if (!tTail) {
      [1, -1].forEach(function (sd) {
        var q = [], n = 10;
        for (var i = 0; i <= n; i++) {
          var f = 0.06 + 0.91 * i / n, le = fLE(f), c = fC(f), z = le - 0.68 * c;
          var half = naca(0.68) * 0.1 * (1 - 0.2 * f) * c + 0.006;
          q.push([G.hinge.v(sd * half, yF + f * hF, z + 0.015), G.hinge.v(sd * half, yF + f * hF, z - 0.015)]);
          if (i) G.hinge.q(q[i - 1][0], q[i - 1][1], q[i][1], q[i][0]);
        }
      });
    }
    // horizontal stabiliser (one side, mirrored)
    var stSpan = num(P.stab_span, (tTail ? 0.42 : 0.37) * b) / 2;
    var stSecs;
    if (tTail) {
      var fT = finSecs[finSecs.length - 1];
      var cH = fT.c * 1.05, sw = 32 * Math.PI / 180, td = Math.tan(-2 * Math.PI / 180);
      stSecs = [0, 1].map(function (f) {
        return { x: f * stSpan, y: fT.y - 0.04 * cH + f * stSpan * td, z: fT.z + 0.04 * cH - f * stSpan * Math.tan(sw), c: cH * (1 - 0.55 * f), t: 0.1 };
      });
      // bullet fairing at the T junction
      ellipsoid(G.color, 0, fT.y - 0.02 * cH, fT.z - 0.45 * cH, 0.09 * cH, 0.09 * cH, 0.62 * cH, 12, 6);
    } else {
      // stab_station: root trailing edge (fraction of length); stab_chord: root chord (m); stab_dihedral_deg
      var sH = L * Math.min(1, Math.max(0.75, num(P.stab_station, 0.93))), ch = num(P.stab_chord, 0.65 * cFr), swH = 36 * Math.PI / 180;
      var dh = Math.tan(fnum(P.stab_dihedral_deg, 7) * Math.PI / 180);
      var cHs = at(sH - 0.5 * ch);
      stSecs = [0, 0.5, 0.94, 1].map(function (f) {
        var c = ch * (1 - 0.68 * f), z = (L / 2 - sH) + ch - f * stSpan * Math.tan(swH);
        return f === 1 ? { x: stSpan, y: cHs.cy + stSpan * dh, z: z - 0.2 * c, c: 0.65 * c, t: 0.08 }
          : { x: f * stSpan, y: cHs.cy + f * stSpan * dh, z: z, c: c, t: 0.1 };
      });
    }
    loft(S.wing, stSecs);

    // assemble: mirror one-side parts and merge
    ['wing', 'color', 'dark', 'trim'].forEach(function (k) { S[k].mirror(); G[k].add(S[k]); });
    // door and exit openings along the body (metres from the nose), so body titles can keep clear of them
    var openings = doors.map(function (dp) { var c = s0 + dp * (s1 - s0); return [c - doorW / 2, c + doorW / 2]; })
      .concat(exits.map(function (c) { return [c - exitW / 2, c + exitW / 2]; }));
    G.meta = { L: L, Ry: Ry, Dh: Dh, ln: ln, lnC: lnC, lt: lt, s0: s0, s1: s1, doors: doors, openings: openings, finY0: yF, finY1: yF + hF, hinge: tTail ? null : [fLE(0) - 0.68 * fC(0), fLE(1) - 0.68 * fC(1)], finLE: [fLE(0), fLE(1)], finC: [fC(0), fC(1)],
      fin: { y: yF, h: hF, le: fLE, c: fC }, surf: surf, nacelles: typeof NAC !== 'undefined' ? NAC : [], winglet: wlet };
    return G;
  }

  /* ---------- liveries ----------
   * Every livery is a record in liveries.json (window.LIVERIES), keyed by airline name, all with the same fields
   * (see RECIPE.md, "Liveries"). Colours are painted in the fragment shader from the model-space position, so lines
   * stay sharp; logos and titles are canvas textures (SVG or text) on thin patches that follow the surface. */
  var LIVERIES = null, LIV_ALIAS = Object.create(null); // looked up with airline / livery names from data.json
  function liveries() {
    if (LIVERIES) return LIVERIES;
    LIVERIES = Object.create(null);
    var src = window.LIVERIES || {};
    Object.keys(src).forEach(function (k) {
      if (k.charAt(0) === '_') return;
      LIVERIES[k] = src[k];
      LIV_ALIAS[k.toLowerCase()] = k;
      (src[k].aliases || []).forEach(function (a) { LIV_ALIAS[String(a).toLowerCase()] = k; });
    });
    return LIVERIES;
  }
  function livery(name) {
    if (name == null) return null;
    var L = liveries(), k = LIV_ALIAS[String(name).trim().toLowerCase()];
    return k ? { name: k, rec: L[k] } : null;
  }

  // canvas textures (cached by key)
  var TEX = Object.create(null);
  function canvasTex(key, w, h, draw) {
    if (TEX[key]) return TEX[key];
    var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    draw(cv.getContext('2d'), w, h);
    var t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    return (TEX[key] = t);
  }
  // a decal's artwork: {svg} (drawn when the image loads) or {text, font, color, spacing}. Returns {tex, aspect}.
  // logo images still loading; ready() resolves once every one started so far has drawn into its texture
  var PENDING = [];
  function ready() { var p = PENDING; PENDING = []; return Promise.all(p); }
  function artTex(key, d) {
    if (d.img) { // a raster image (data URL or path), e.g. a rectified photo; drawn when it loads
      var pt = TEX[key];
      if (!pt) {
        pt = TEX[key] = new THREE.Texture(); pt.colorSpace = THREE.SRGBColorSpace; pt.anisotropy = 4;
        var pim = new Image();
        PENDING.push(new Promise(function (done) {
          pim.onload = function () { pt.image = pim; pt.needsUpdate = true; done(); };
          pim.onerror = function () { done(); };
        }));
        pim.src = d.img;
      }
      return { tex: pt, aspect: 1 };
    }
    if (d.svg) {
      var vb = /viewBox="\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(d.svg), aspect = vb ? +vb[3] / +vb[4] : 1;
      var H = 512, W = Math.min(4096, Math.round(H * aspect));
      if (W === 4096) H = Math.round(W / aspect);
      var tex = canvasTex(key, W, H, function () {});
      if (!tex.userData.loading) {
        tex.userData.loading = true;
        var img = new Image();
        PENDING.push(new Promise(function (done) {
          img.onload = function () { var g = tex.image.getContext('2d'); g.clearRect(0, 0, W, H); g.drawImage(img, 0, 0, W, H); tex.needsUpdate = true; done(); };
          img.onerror = function () { done(); };
        }));
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(d.svg);
      }
      return { tex: tex, aspect: aspect };
    }
    var font = (d.font || '700') + ' 200px ' + (d.family || 'Helvetica, Arial, sans-serif');
    var m = document.createElement('canvas').getContext('2d'); m.font = font;
    if (d.spacing && m.letterSpacing !== undefined) m.letterSpacing = d.spacing * 200 + 'px';
    var w = Math.ceil(m.measureText(d.text).width + 40), h = 256;
    var t = canvasTex(key, w, h, function (g) {
      g.font = font; g.fillStyle = d.color || '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
      if (d.spacing && g.letterSpacing !== undefined) g.letterSpacing = d.spacing * 200 + 'px';
      g.fillText(d.text, w / 2, h / 2 + 14);
    });
    return { tex: t, aspect: w / h };
  }
  // a patch on the fuselage with UVs; the art reads correctly from outside on either side
  function surfDecal(meta, sA, sB, tA, tB, side) {
    // along the parallel mid-section the skin is straight lengthwise: 2 columns are exact there
    var na = sA > meta.lnC * 1.02 && sB < meta.L - meta.lt ? 2 : 16, nb = 4, pos = [], uv = [], idx = [], a, b;
    function P(a, b) { var t = tA + (tB - tA) * b; return meta.surf(sA + (sB - sA) * a, side > 0 ? t : Math.PI - t, 0.008); }
    // decide the u direction: (dU x dV) must point outward
    var p0 = P(0.5, 0.5), pu = P(0.6, 0.5), pv = P(0.5, 0.6);
    var U = [pu[0] - p0[0], pu[1] - p0[1], pu[2] - p0[2]], V = [pv[0] - p0[0], pv[1] - p0[1], pv[2] - p0[2]];
    var flip = (U[1] * V[2] - U[2] * V[1]) * p0[0] < 0;
    for (a = 0; a <= na; a++) for (b = 0; b <= nb; b++) {
      var p = P(a / na, b / nb); pos.push(p[0], p[1], p[2]); uv.push(flip ? 1 - a / na : a / na, b / nb);
    }
    for (a = 0; a < na; a++) for (b = 0; b < nb; b++) {
      var i0 = a * (nb + 1) + b, i1 = i0 + nb + 1;
      idx.push(i0, i1, i1 + 1, i0, i1 + 1, i0 + 1);
    }
    return geom(pos, uv, idx);
  }
  function geom(pos, uv, idx) {
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  }
  // body decal: x = centre as a fraction of the length from the nose, len = width as a fraction of the length,
  // y = centre height as a fraction of the fuselage half-height (0 = mid, + up)
  function bodyDecal(meta, d, art, side) {
    var len = num(d.len, 0.2) * meta.L, sC = num(d.x, 0.2) * meta.L, h;
    // a title that would run over a door or exit moves into the nearest clear gap, shrinking to fit if needed
    var pad = 0.35, ops = (meta.openings || []).slice().sort(function (p, q) { return p[0] - q[0]; });
    if (d.avoid_doors !== false && ops.some(function (o) { return sC - len / 2 < o[1] + pad && sC + len / 2 > o[0] - pad; })) {
      var gaps = [], prev = meta.ln * 1.05, best = null;
      ops.forEach(function (o) { gaps.push([prev, o[0] - pad]); prev = o[1] + pad; });
      gaps.push([prev, meta.L * 0.8]);
      gaps.forEach(function (g) {
        var fit = Math.min(len, g[1] - g[0]); if (fit < 0.35 * len) return;
        var c = Math.max(g[0] + fit / 2, Math.min(g[1] - fit / 2, sC)), score = fit - 0.6 * Math.abs(c - sC);
        if (!best || score > best.score) best = { score: score, c: c, len: fit };
      });
      if (best) { sC = best.c; len = best.len; }
    }
    h = len / art.aspect;
    var tC = Math.asin(Math.max(-0.95, Math.min(0.95, d.y == null ? 0.42 : d.y))), dt = h / meta.Ry / 2;
    return surfDecal(meta, sC - len / 2, sC + len / 2, tC - dt, tC + dt, side);
  }
  // fin decal, wrapped onto the fin surface. mode 'along' runs the art up the leading edge; 'upright' keeps it level.
  // size = largest height as a fraction of the fin height; it shrinks until it fits inside the fin with a margin.
  function finDecal(meta, d, art, side) {
    var F = meta.fin, along = d.mode === 'along';
    var ang = along ? Math.atan2(0.6 * F.h, F.le(0.2) - F.le(0.8)) : 0, ca = Math.cos(ang), sa = Math.sin(ang);
    // tilt -1: the text runs down toward the leading-edge root as seen from this side (e.g. old ANA fin, right side)
    var down = along && d.tilt === -1; if (down) sa = -sa;
    var fy = num(d.y, 0.48), c0 = F.c(fy), cz = F.le(fy) - num(d.x, 0.5) * c0, cyF = F.y + fy * F.h, asp = art.aspect;
    // text that reads toward the leading edge on the mirrored side sits further aft to keep its size
    // flip: the art turned 180 degrees on the same line (along mode: reads down the leading edge on the left side, Spirit)
    var turn = d.flip === true ? -1 : 1;
    function at(p, q, sd) {
      p *= turn; q *= turn;
      var shift = along && sd < 0 && !down ? 0.14 * c0 : 0;
      return along ? [cyF + p * sa + q * ca, cz - shift + sd * (-p * ca + q * sa)] : [cyF + q, cz - sd * p];
    }
    var wd = (along ? 0.64 / Math.abs(sa) : num(d.size, 0.6) * asp) * F.h, k;
    if (along && d.size) wd = d.size * F.h / Math.abs(sa);
    for (k = 0; k < 40; k++) {
      var ok = [[0.5, 0.5], [0.5, -0.5], [-0.5, 0.5], [-0.5, -0.5], [0, 0.5], [0, -0.5]].every(function (pq) {
        var yz = at(pq[0] * wd, pq[1] * wd / asp, side), f = (yz[0] - F.y) / F.h;
        return f > 0.04 && f < 0.95 && yz[1] <= F.le(f) - 0.05 * F.c(f) && yz[1] >= F.le(f) - 0.93 * F.c(f);
      });
      if (ok) break;
      wd *= 0.95;
    }
    var hd = wd / asp, pos = [], uv = [], idx = [], na = along ? 12 : 10, nb = along ? 8 : 3, a, b;
    for (a = 0; a <= na; a++) for (b = 0; b <= nb; b++) {
      var p = (a / na - 0.5) * wd, q = (b / nb - 0.5) * hd;
      var yz = at(p, q, side), y = yz[0], z = yz[1], f = Math.max(0, Math.min(1, (y - F.y) / F.h)), c = F.c(f);
      var uc = Math.max(0, Math.min(1, (F.le(f) - z) / c));
      pos.push(side * (naca(uc) * 0.1 * (1 - 0.2 * f) * c + 0.06), y, z); uv.push(a / na, b / nb);
    }
    for (a = 0; a < na; a++) for (b = 0; b < nb; b++) { var i0 = a * (nb + 1) + b, i1 = i0 + nb + 1; idx.push(i0, i1, i1 + 1, i0, i1 + 1, i0 + 1); }
    return geom(pos, uv, idx);
  }
  // nacelle decal (on: 'nacelle'): x = centre along the fan cowl (0 = lip, 1 = fan nozzle), size = art height as a
  // fraction of the engine diameter, y = angle up from the outboard side (radians). Follows the cowl profile in nacelle().
  var COWL = [[0, 0.452], [0.045, 0.497], [0.11, 0.505], [0.22, 0.503], [0.38, 0.492], [0.55, 0.47], [0.71, 0.44], [0.86, 0.408], [1, 0.38]];
  function cowlR(t) {
    for (var k = 1; k < COWL.length; k++) if (t <= COWL[k][0] || k === COWL.length - 1) {
      var f = Math.max(0, Math.min(1, (t - COWL[k - 1][0]) / (COWL[k][0] - COWL[k - 1][0]))); return COWL[k - 1][1] + (COWL[k][1] - COWL[k - 1][1]) * f;
    }
    return 0.4;
  }
  function nacelleDecal(n, d, art, side) {
    var h = num(d.size, 0.5) * n.D, w = h * art.aspect, tc = typeof d.x === 'number' ? d.x : 0.35, ph0 = typeof d.y === 'number' ? d.y : 0;
    var na = 8, nb = 8, pos = [], uv = [], idx = [], a, b;
    function P(a, b) {
      var t = tc + (a - 0.5) * w / n.le, r = cowlR(Math.max(0, Math.min(1, t))) * n.D * 1.015, ph = ph0 + (b - 0.5) * h / r;
      return [side * (n.x + r * Math.cos(ph)), n.y + r * Math.sin(ph), n.z - t * n.le];
    }
    var p0 = P(0.5, 0.5), pu = P(0.6, 0.5), pv = P(0.5, 0.6);
    var U = [pu[0] - p0[0], pu[1] - p0[1], pu[2] - p0[2]], V = [pv[0] - p0[0], pv[1] - p0[1], pv[2] - p0[2]];
    var Nx = U[1] * V[2] - U[2] * V[1], Ny = U[2] * V[0] - U[0] * V[2]; // (U x V) must point away from the nacelle axis
    var flip = Nx * (p0[0] - side * n.x) + Ny * (p0[1] - n.y) < 0;
    for (a = 0; a <= na; a++) for (b = 0; b <= nb; b++) { var p = P(a / na, b / nb); pos.push(p[0], p[1], p[2]); uv.push(flip ? 1 - a / na : a / na, b / nb); }
    for (a = 0; a < na; a++) for (b = 0; b < nb; b++) { var i0 = a * (nb + 1) + b, i1 = i0 + nb + 1; idx.push(i0, i1, i1 + 1, i0, i1 + 1, i0 + 1); }
    return geom(pos, uv, idx);
  }
  // side-projected photo (on: 'fuselage_photo'): the image is projected straight across onto one side of the body skin.
  // box = [x0, x1, y0, y1] in metres in the model frame (x toward the nose, y up) that the image's left, right, bottom
  // and top edges map to, as seen from that side (on the right side the nose is at the right edge of the image).
  function photoDecal(meta, d, side) {
    var B = d.box || [-meta.L / 2, meta.L / 2, -meta.Ry, meta.Ry], na = 80, nb = 16, pos = [], uv = [], idx = [], a, b;
    for (a = 0; a <= na; a++) for (b = 0; b <= nb; b++) {
      var t = -Math.PI / 2 + Math.PI * b / nb, p = meta.surf(meta.L * a / na, side > 0 ? t : Math.PI - t, 0.014); // above windows (0.009) and door outlines (0.012): the photo has its own
      pos.push(p[0], p[1], p[2]);
      var u = (p[2] - B[0]) / (B[1] - B[0]); // final x (after the turn to +X) is the build-frame z
      // a one-sided image (side set) is drawn as seen from that side; a shared image keeps its nose edge at the nose on both sides
      uv.push(side > 0 || !d.side ? 1 - u : u, (p[1] - B[2]) / (B[3] - B[2]));
    }
    for (a = 0; a < na; a++) for (b = 0; b < nb; b++) { var i0 = a * (nb + 1) + b, i1 = i0 + nb + 1; idx.push(i0, i1, i1 + 1, i0, i1 + 1, i0 + 1); }
    return geom(pos, uv, idx);
  }
  // full-fin photo (on: 'fin_photo'): the image is the fin planform straightened out (left edge = leading edge, right edge =
  // trailing edge, bottom = root, top = tip) and is stretched over the whole fin on both sides.
  function finPhoto(meta, d, side) {
    var F = meta.fin, na = 10, nb = 14, pos = [], uv = [], idx = [], a, b;
    for (a = 0; a <= na; a++) for (b = 0; b <= nb; b++) {
      var f = b / nb, c = F.c(f), uc = a / na;
      pos.push(side * (naca(uc) * 0.1 * (1 - 0.2 * f) * c + 0.06), F.y + f * F.h, F.le(f) - uc * c); uv.push(uc, f); // leading edge = image left on both sides, so the art faces forward on each side (mirrored)
    }
    for (a = 0; a < na; a++) for (b = 0; b < nb; b++) { var i0 = a * (nb + 1) + b, i1 = i0 + nb + 1; idx.push(i0, i1, i1 + 1, i0, i1 + 1, i0 + 1); }
    return geom(pos, uv, idx);
  }
  // short model code for decal text: "Boeing 777-300ER" -> "777", "Airbus A350-900" -> "A350"
  function modelCode(type) { var m = /\b(7[0-9]7|A3[0-9]0|A220|E1[0-9]5|E1[0-9]0)/.exec(type || ''); return m ? m[1] : ''; }
  function decalMeshes(meta, name, rec, type) {
    var out = [], mats = [], code = modelCode(type);
    (rec.decals || []).forEach(function (d, i) {
      // `types` (a pattern) limits a decal to matching aircraft; "{model}" in text becomes the model code
      if (d.types && !new RegExp(d.types).test(type || '')) return;
      if (d.text && d.text.indexOf('{model}') >= 0) {
        if (!code) return;
        d = Object.assign({}, d, { text: d.text.replace('{model}', code) });
      }
      var art = artTex(name + ':' + i + ':' + (d.text || ''), d);
      var mat = new THREE.MeshStandardMaterial({ map: art.tex, transparent: true, alphaTest: 0.02, depthWrite: false, roughness: 0.4,
        side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 });
      // a little self-light so pale art stays pale on shaded surfaces, as in photos
      if (d.glow) { mat.emissive = new THREE.Color(0xffffff); mat.emissiveMap = art.tex; mat.emissiveIntensity = d.glow; }
      mat.userData.shared = false; mats.push(mat);
      var dside = d.side === 'right' ? -1 : d.side === 'left' ? 1 : d.side;
      [1, -1].forEach(function (side) {
        if (dside && dside !== side) return;
        if (d.on === 'fuselage_photo') { var mp = new THREE.Mesh(photoDecal(meta, d, side), mat); mp.renderOrder = 3; out.push(mp); return; }
        if (d.on === 'fin_photo') { var mf = new THREE.Mesh(finPhoto(meta, d, side), mat); mf.renderOrder = 3; out.push(mf); return; }
        if (d.on === 'nacelle') { // one patch on the outboard face of every wing nacelle on this side
          (meta.nacelles || []).forEach(function (n) { var mn = new THREE.Mesh(nacelleDecal(n, d, art, side), mat); mn.renderOrder = 3; out.push(mn); });
          return;
        }
        var g = d.on === 'fin' ? finDecal(meta, d, art, side) : bodyDecal(meta, d, art, side);
        var mesh = new THREE.Mesh(g, mat); mesh.renderOrder = 3; out.push(mesh);
      });
    });
    return { meshes: out, mats: mats };
  }

  // shader uniforms from a livery record. Heights are fractions of the fuselage half-height (0 = mid, 1 = crown);
  // u runs 0 at the nose to 1 at the tail.
  function livUniforms(rec, meta) {
    var C = function (h, d) { return new THREE.Color(h || d); }, b = rec.body || {}, belly = b.belly || {}, sw = b.sweep || {};
    var base = C(b.base, '#f4f6f9');
    var E = (belly.edge || [[0, -2], [1, -2]]).slice(0, 6), e = [];
    for (var i = 0; i < 6; i++) { var pt = E[Math.min(i, E.length - 1)]; e.push(new THREE.Vector2(pt[0], pt[1])); }
    var st = (b.stripes || []).slice(0, 4), sc = [], so = [], sr = [], sk = [];
    for (i = 0; i < 4; i++) {
      var S = st[i] || { color: '#000', offset: 0, width: 0 };
      sc.push(C(S.color)); so.push(new THREE.Vector2(+S.offset || 0, (+S.width || 0) / 2));
      sr.push(new THREE.Vector2(S.from == null ? -1 : S.from, S.to == null ? 2 : S.to));
      // rise (optional): the stripe eases up by `by` (and widens by `widen`) between u = from and to, as ANA's bands swoop into the fin
      var Rs = S.rise || {}; sk.push(new THREE.Vector4(Rs.from == null ? 2 : +Rs.from, Rs.to == null ? 3 : +Rs.to, +Rs.by || 0, +Rs.widen || 0));
    }
    var hg = meta.hinge || [1e4, 1e4], fin = rec.fin || {};
    // fin bands: colours across the fin, measured as a fraction of the chord from the leading edge
    // (0 = leading edge, 1 = trailing edge); slant tilts them (added per unit of fin height), bend curves them
    // (added times (height - 0.5) squared), as JAL's arc of the sun
    var fb = (fin.bands || []).slice(0, 8), fbc = [], fbr = [];
    for (i = 0; i < 8; i++) { var B = fb[i] || { color: '#000', from: 9, to: 9 }; fbc.push(C(B.color)); fbr.push(new THREE.Vector2(+B.from || 0, B.to == null ? 1 : +B.to)); }
    // fin dot pattern (JetBlue-style): spacing and dot size in metres, up to 4 colours picked per cell
    var dt = fin.dots || {}, dcol = (dt.colors || []).slice(0, 4), dc = [];
    for (i = 0; i < 4; i++) dc.push(C(dcol[i] || dcol[0], '#ffffff'));
    return {
      uDc: { value: dc }, uDp: { value: new THREE.Vector3(dcol.length ? num(dt.spacing, 0.5) : 0, num(dt.size, 0.4), dcol.length) },
      uL: { value: meta.L }, uRy: { value: meta.Ry }, uF0: { value: meta.finY0 }, uF1: { value: meta.finY1 },
      uBase: { value: base }, uBelly: { value: C(belly.color, b.base) }, uBelly2: { value: C(belly.keel || belly.color, b.base) },
      uE: { value: e }, uEn: { value: E.length },
      uSc: { value: sc }, uSo: { value: so }, uSr: { value: sr }, uSk: { value: sk }, uSn: { value: st.length },
      uSw1: { value: C(sw.color, b.base) }, uSw2: { value: C(sw.color2 || sw.color, b.base) },
      uSwP: { value: sw.color ? new THREE.Vector3(num(sw.start, 0.2), num(sw.end, 0.74), num(sw.fade, 0.5)) : new THREE.Vector3(2, 3, 0.5) },
      uPin: { value: b.pinstripe ? 0.07 : 0 },
      uFin: { value: C(fin.color, '#3a6ea5') }, uFin2: { value: C(fin.color2 || fin.color, '#3a6ea5') }, uFinBand: { value: num(fin.band, 0) },
      uFinBandC: { value: C(fin.band_color, '#ffffff') },
      uNac: { value: C(rec.nacelle, '#eef1f4') }, uH0: { value: hg[0] }, uH1: { value: hg[1] },
      uFb: { value: fbc }, uFr: { value: fbr }, uFn: { value: fb.length }, uFs: { value: +fin.slant || 0 }, uFq: { value: +fin.bend || 0 },
      uFL: { value: new THREE.Vector4((meta.finLE || [0, 0])[0], (meta.finLE || [0, 0])[1], (meta.finC || [1, 1])[0], (meta.finC || [1, 1])[1]) }
    };
  }
  function paint(mat, kind, meta, rec, key) {
    var U = livUniforms(rec, meta);
    mat.onBeforeCompile = function (sh) {
      Object.keys(U).forEach(function (k) { sh.uniforms[k] = U[k]; });
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLp;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLp = position;');
      var body = [
        'float u = clamp((uL * 0.5 - vLp.x) / uL, 0.0, 1.0), y = vLp.y / uRy;',
        // belly edge: a smooth curve through up to six (u, height) points
        'float sw = uE[0].y;',
        'for (int i = 1; i < 6; i++) { if (i < uEn) sw = mix(sw, uE[i].y, smoothstep(uE[i - 1].x, uE[i].x, u)); }',
        'float pin = step(0.62, fract(vLp.y / 0.13)) * uPin;',
        'vec3 col = uBase;',
        // sweep: a field above the belly edge that rises to the crown toward the tail and fades into the base colour
        'float at = mix(sw, 1.15, smoothstep(uSwP.x, uSwP.y, u));',
        'if (y >= sw && y < at) col = mix(mix(uSw1, uSw2, smoothstep(sw, at, y) * 0.55) * (1.0 - pin), uBase, smoothstep(at - uSwP.z, at, y));',
        'if (y < sw) col = mix(uBelly2, uBelly, clamp((y + 1.0) / max(sw + 1.0, 1e-3), 0.0, 1.0)) * (1.0 - pin);',
        // stripes: offset from the belly edge, half-width, between u = from and to
        'for (int i = 0; i < 4; i++) { float k = smoothstep(uSk[i].x, uSk[i].y, u); if (i < uSn && u > uSr[i].x && u < uSr[i].y && abs(y - (sw + uSo[i].x + uSk[i].z * k)) < uSo[i].y + 0.5 * uSk[i].w * k) col = uSc[i]; }',
        'diffuseColor.rgb = col;'
      ].join('\n');
      var color = [
        'if (vLp.y > uF0 - 0.5 * uRy) {',
        '  float ff = (vLp.y - uF0) / (uF1 - uF0);',
        '  diffuseColor.rgb = mix(uFin, uFin2, smoothstep(0.0, 1.0, ff));',
        '  if (uFinBand > 0.0 && ff > 1.0 - uFinBand) diffuseColor.rgb = uFinBandC;',
        '  float fc = (mix(uFL.x, uFL.y, ff) - vLp.x) / mix(uFL.z, uFL.w, ff) + uFs * (ff - 0.5) + uFq * (ff - 0.5) * (ff - 0.5);',
        '  for (int i = 0; i < 8; i++) { if (i < uFn && fc >= uFr[i].x && fc < uFr[i].y) diffuseColor.rgb = uFb[i]; }',
        // dot field on a staggered grid; size and colour vary per cell from a hash, kept inside the fin outline
        '  if (uDp.x > 0.0 && ff > 0.03 && fc > 0.02 && fc < 0.98) {',
        '    vec2 g = vLp.xy / uDp.x; g.x += 0.5 * mod(floor(g.y), 2.0);',
        '    vec2 cl = floor(g); float h = fract(sin(dot(cl, vec2(12.9898, 78.233))) * 43758.5453);',
        '    if (fract(h * 3.0) > 0.3 && length(fract(g) - 0.5) < min(0.47, uDp.y * (0.25 + 0.5 * fract(h * 7.0)))) {',
        '      int ci = int(floor(fract(h * 13.0) * uDp.z));',
        '      for (int i = 0; i < 4; i++) { if (i == ci) diffuseColor.rgb = uDc[i]; }',
        '    }',
        '  }',
        // rudder hinge line (x is the length axis after the model is turned nose to +X)
        '  if (ff > 0.06 && ff < 0.97 && abs(vLp.x - mix(uH0, uH1, ff)) < 0.03) diffuseColor.rgb *= 0.35;',
        '} else diffuseColor.rgb = uNac;'
      ].join('\n');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vLp;\n' +
        'uniform float uL, uRy, uF0, uF1, uH0, uH1, uPin, uFinBand;\nuniform int uEn, uSn;\nuniform vec2 uE[6];\n' +
        'uniform vec3 uSc[4], uFb[8], uDc[4], uDp;\nuniform vec2 uSo[4], uSr[4], uFr[8];\nuniform int uFn;\nuniform float uFs, uFq;\nuniform vec4 uFL, uSk[4];\n\nuniform vec3 uBase, uBelly, uBelly2, uSw1, uSw2, uSwP, uFin, uFin2, uFinBandC, uNac;')
        .replace('#include <color_fragment>', '#include <color_fragment>\n' + (kind === 'body' ? body : color));
    };
    mat.customProgramCacheKey = function () { return 'livery-' + kind; };
    return mat;
  }

  // winglet paint (optional livery field): {color, disc, r} colours the winglets past the wingtip and puts a disc
  // (radius r as a fraction of the winglet root chord) halfway up them. Only for winglet types listed in WL.
  function paintWinglet(mat, W, wv) {
    var C = function (h, d) { return new THREE.Color(h || d); };
    if (typeof wv === 'string') wv = { color: wv };
    var U = {
      uWc: { value: C(wv.color, '#c3cad3') }, uWd: { value: C(wv.disc, wv.color || '#c3cad3') },
      uWp: { value: new THREE.Vector4(W.x0, 0.5 * (W.a[0] + W.b[0]), 0.5 * (W.a[1] + W.b[1]), wv.disc ? num(wv.r, 0.3) * W.c : 0) }
    };
    mat.onBeforeCompile = function (sh) {
      Object.keys(U).forEach(function (k) { sh.uniforms[k] = U[k]; });
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLp;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLp = position;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vLp;\nuniform vec3 uWc, uWd;\nuniform vec4 uWp;')
        .replace('#include <color_fragment>', '#include <color_fragment>\n' +
          'if (abs(vLp.z) > uWp.x + 0.02) { diffuseColor.rgb = uWc; if (length(vLp.xy - uWp.yz) < uWp.w) diffuseColor.rgb = uWd; }');
    };
    mat.customProgramCacheKey = function () { return 'livery-winglet'; };
    return mat;
  }

  // airlineColorHex may also be a livery or airline name from liveries.json; opts.livery does the same.
  function build(typeName, airlineColorHex, opts) {
    try { return buildOrThrow(typeName, airlineColorHex, opts); }
    catch (e) {
      try { return buildOrThrow(GENERIC_NAME, airlineColorHex, opts); }
      catch (e2) { var g = new THREE.Group(); g.userData = { type: GENERIC_NAME, record: GENERIC, triangles: 0 }; return g; }
    }
  }

  function buildOrThrow(typeName, airlineColorHex, opts) {
    var rec = spec(typeName), G;
    try { G = buildGeos(rec); }
    catch (e) { rec = GENERIC; G = buildGeos(GENERIC); }
    var m = mats();
    var lv = livery((opts && opts.livery) || airlineColorHex), liv = lv && lv.rec, livName = lv && lv.name;
    var col = new THREE.Color(0x3a6ea5);
    try { if (!liv && airlineColorHex != null && airlineColorHex !== '') col.set(airlineColorHex); } catch (e) { /* keep default */ }
    var colorMat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.42, metalness: 0.08, side: THREE.DoubleSide });
    var bodyMat = m.body, wingMat = m.wing, own = [colorMat];
    if (liv && liv.winglet && G.meta.winglet) { wingMat = paintWinglet(m.wing.clone(), G.meta.winglet, liv.winglet); own.push(wingMat); }
    if (liv) {
      paint(colorMat, 'color', G.meta, liv);
      bodyMat = paint(m.body.clone(), 'body', G.meta, liv); own.push(bodyMat);
    }
    var group = new THREE.Group();
    var tris = 0;
    [['body', bodyMat], ['wing', wingMat], ['color', colorMat], ['dark', m.dark], ['trim', m.trim], ['hinge', liv ? null : m.dark], ['mask', m.mask]].forEach(function (pair) {
      var geo = G[pair[0]];
      if (!pair[1] || !geo.i.length) return;
      var g = geo.build();
      g.rotateY(Math.PI / 2); // nose +Z -> +X
      var mesh = new THREE.Mesh(g, pair[1]);
      mesh.name = pair[0];
      tris += geo.i.length / 3;
      group.add(mesh);
    });
    if (liv && liv.decals) {
      var dm = decalMeshes(G.meta, livName, liv, rec.name);
      dm.meshes.forEach(function (mesh) { mesh.geometry.rotateY(Math.PI / 2); mesh.name = 'decal'; group.add(mesh); tris += mesh.geometry.index.count / 3; });
      own.push.apply(own, dm.mats);
    }
    group.name = 'plane:' + rec.name;
    var bb = new THREE.Box3().setFromObject(group);
    group.userData = {
      type: rec.name, record: rec, triangles: tris, colorMaterial: colorMat, ownMaterials: own, livery: livName,
      box: bb, radius: bb.getBoundingSphere(new THREE.Sphere()).radius
    };
    return group;
  }

  function dispose(group) {
    if (!group) return;
    group.traverse(function (o) { if (o.geometry) o.geometry.dispose(); });
    var u = group.userData || {};
    (u.ownMaterials || (u.colorMaterial ? [u.colorMaterial] : [])).forEach(function (m) { m.dispose(); });
  }

  window.Plane = { load: load, spec: spec, build: build, dispose: dispose, ready: ready, types: names, names: names, GENERIC_NAME: GENERIC_NAME,
    liveries: function () { return Object.keys(liveries()); }, livery: function (n) { var l = livery(n); return l && l.name; } };
})();
