/* seatmap.js: pixel-art top-down seat maps at TRUE SCALE (1 art px = 3 inches), from seatmaps.json layouts.
 *   SeatMap.draw(cfg, opts) -> {canvas, seats, unplaced, fit, hit(x, y), find(seatId)}
 *     cfg  = one record of seatmaps.json "configs" (see seats/FORMAT.md)
 *     opts = {mine: ['34K', ...] or [{seat, label}], dark: bool, dims: aircraft.json record (else SeatMap.aircraft[cfg.type])}
 *     fit  = per deck, metres of cabin the layout uses beyond (+) or short of (-) the real fuselage
 *   SeatMap.has(cfg, '34K') -> bool
 *   SeatMap.pick(D, airline, type, date, seat) -> cfg | null   layout in force on that date (prefers one holding the seat)
 *   SeatMap.aircraft = {}   set to aircraft.json so draw() finds fuselage sizes by cfg.type
 * Nose up. Fuselage length/width come from the aircraft data; seats, pitch and monuments from the layout, in inches.
 * Show the canvas scaled by a whole number with image-rendering: pixelated.
 */
(function () {
  'use strict';
  var IN = 3, M = 39.37 / IN;                          // inches per px; px per metre
  var SEAT_W = { F: 26, J: 22, W: 20, Y: 18 };         // seat + armrest share, inches
  var SEAT_D = { F: 0, J: 0, W: 30, Y: 27 };           // drawn seat depth, inches (0: fills the pitch, beds/suites)
  var AISLE_MIN = 15;
  var LIGHT = {
    bg: null, hull: '#f5f7f9', edge: '#8796a8', edge2: '#c3ccd6', floor: '#eef1f4', win: '#5b9be6', deck: '#d5dbe2',
    galley: '#c9ced5', lav: '#b4bac3', closet: '#d7dbe0', crew: '#bfc5cc', bar: '#c4b8a4', stairs: '#f2a65a', stairs2: '#d9823a',
    pilot: '#7d8794', panel: '#59616b', door: '#f5f7f9', exit: '#e0b400',
    F: ['#8a6fd6', '#5d45a8'], J: ['#3e7ed8', '#2558a3'], W: ['#52aed0', '#2f7f9e'], Y: ['#6aa8f0', '#3f78c2'],
    mine: ['#ff7a1a', '#c24d00'], ring: '#1b1f24'
  };
  var DARK = Object.assign({}, LIGHT, {
    hull: '#1f252e', edge: '#7d8b9c', edge2: '#3b4654', floor: '#1a1f27', deck: '#2a313b',
    galley: '#3a424d', lav: '#454e5a', closet: '#333a44', crew: '#3e4651', bar: '#4d4538', pilot: '#8a939e', panel: '#9aa3ad',
    door: '#1f252e', ring: '#ffffff'
  });

  // seat colours: cfg.colors = {Y: '#hex', J: ...} (the airline's upholstery); the back/armrest shade is derived
  function hex(c) { c = String(c).replace('#', ''); if (c.length === 3) c = c.replace(/./g, '$&$&'); var n = parseInt(c, 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
  function rgb(a) { return '#' + a.map(function (v) { return ('0' + Math.max(0, Math.min(255, Math.round(v))).toString(16)).slice(-2); }).join(''); }
  function shade(c, k) { return rgb(hex(c).map(function (v) { return v * k; })); }
  function lum(c) { var a = hex(c); return 0.3 * a[0] + 0.59 * a[1] + 0.11 * a[2]; }
  function hueOf(c) {
    var a = hex(c).map(function (v) { return v / 255; }), mx = Math.max.apply(0, a), mn = Math.min.apply(0, a), d = mx - mn;
    if (!d) return { h: 0, s: 0 };
    var h = mx === a[0] ? ((a[1] - a[2]) / d) % 6 : mx === a[1] ? (a[2] - a[0]) / d + 2 : (a[0] - a[1]) / d + 4;
    return { h: (h * 60 + 360) % 360, s: d / mx };
  }
  function seatColors(cfg, P) {
    var out = {}, warm = false;
    ['F', 'J', 'W', 'Y'].forEach(function (k) {
      var c = cfg.colors && cfg.colors[k];
      if (c && /^#?[0-9a-f]{3}([0-9a-f]{3})?$/i.test(c)) {
        // very dark upholstery would vanish on a dark hull (and light on light): keep the cushion readable
        var top = lum(c) < 60 ? shade(c, 60 / Math.max(8, lum(c))) : c;
        out[k] = [top, shade(top, lum(top) > 200 ? 0.72 : 0.68)];
        var hs = hueOf(c); if (hs.s > 0.45 && hs.h > 8 && hs.h < 48) warm = true;
      } else out[k] = P[k];
    });
    // my seat: orange, unless the airline's seats are orange themselves (then hot pink)
    out.mine = warm ? ['#ff2d95', '#b0005c'] : P.mine;
    return out;
  }

  function groups(layout) { return String(layout).split('-'); }
  function cab(sec) { return SEAT_W[sec.cabin] ? sec.cabin : 'Y'; }
  function rowsOf(sec) {
    var out = [], skip = sec.skip || [];
    for (var r = sec.rows[0]; r <= sec.rows[1]; r++) if (skip.indexOf(r) < 0) out.push(r);
    return out;
  }
  function layoutOf(sec, r) { return (sec.row_layout && sec.row_layout[r]) || sec.layout; }
  function nSeats(layout) { return groups(layout).reduce(function (n, g) { return n + g.length; }, 0); }

  // fuselage numbers (metres) for a type, from aircraft.json params
  function dimsOf(cfg, opts) {
    var a = (opts && opts.dims) || (SeatMap.aircraft && SeatMap.aircraft[cfg.type]) || {}, p = a.params || a;
    var dia = p.fuselage_diameter || 3.9, L = p.fuselage_length || a.length_m || 38;
    return {
      L: L, dia: dia,
      nose: (p.nose_len || 1.3) * dia, tail: (p.tail_len || 2.8) * dia,
      wingAt: p.wing_station || 0.4, chord: p.wing_root_chord || dia * 1.8
    };
  }

  // lay out one deck: px coordinates relative to the deck's own top-left (x: 0 = hull left edge, y: 0 = nose tip)
  function layoutDeck(deck, dm, isMain) {
    var W = Math.round((deck.width_m || dm.dia) * M), wall = Math.max(2, Math.round(W * 0.035)), inner = W - 2 * wall;
    var y0 = isMain ? (deck.cockpit_m || Math.max(3.4, Math.min(6.8, dm.nose * 0.72))) * M
      : Math.round(W * 0.55);                          // upper deck: just behind its rounded front
    var y = y0, seats = [], items = [], doors = [], exits = [], rowY = {}, squeezed = false;
    deck.sections.forEach(function (s) {
      if (s.cabin) {
        var c = cab(s), sw = Math.round((s.seat_width || SEAT_W[c]) / IN), ph = (s.pitch || (c === 'Y' ? 31 : c === 'W' ? 38 : 60)) / IN;
        var sd = SEAT_D[c] ? Math.min(ph - 1, SEAT_D[c] / IN) : ph - 1.5;
        rowsOf(s).forEach(function (r) {
          var g = groups(layoutOf(s, r)), n = g.length, w = sw;
          // shrink seats if the row would not fit with minimum aisles (flags a layout or width problem)
          while (w > 3 && nSeats(s.layout) * w + (n - 1) * (AISLE_MIN / IN) > inner) { w--; squeezed = true; }
          var widths = g.map(function (q) { return q.length * w; }), xs = [];
          if (n === 1) xs = [Math.round(wall + (inner - widths[0]) / 2)];
          else {
            xs[0] = wall; xs[n - 1] = wall + inner - widths[n - 1];
            var mid = 0, i;
            for (i = 1; i < n - 1; i++) mid += widths[i];
            var free = (xs[n - 1] - (xs[0] + widths[0]) - mid) / (n - 1), x = xs[0] + widths[0] + free;
            for (i = 1; i < n - 1; i++) { xs[i] = Math.round(x); x += widths[i] + free; }
          }
          var ry = Math.round(y);
          g.forEach(function (q, gi) {
            for (var k = 0; k < q.length; k++) {
              if (q[k] === '.') continue;
              seats.push({ id: r + q[k], row: r, letter: q[k], cabin: c, x: xs[gi] + k * w, y: ry, w: w, h: Math.max(4, Math.round(sd)), kind: s.seat || '' });
            }
          });
          rowY[r] = ry;
          y += ph;
        });
      } else if (s.block) {
        var d = (s.depth_in || (s.door ? 44 : 34)) / IN, third = inner / 3;
        s.block.forEach(function (it) {
          var x0, x1;
          if (it.from != null) { x0 = wall + it.from * inner; x1 = wall + it.to * inner; }
          else if (it.pos === 'L') { x0 = wall; x1 = wall + third - 1; }
          else if (it.pos === 'R') { x0 = wall + 2 * third + 1; x1 = wall + inner; }
          else if (it.pos === 'C') { x0 = wall + third + 2; x1 = wall + 2 * third - 2; }
          else { x0 = wall; x1 = wall + inner; }
          // with a door the monuments sit aft of the door cross-aisle; without one they fill the block
          var top = s.door ? y + Math.min(14, d * 0.45) : y + 1;
          items.push({ kind: it.kind || 'galley', x: Math.round(x0), y: Math.round(top), w: Math.max(2, Math.round(x1 - x0)), h: Math.max(2, Math.round(y + d - 1 - top)) });
        });
        if (s.door) doors.push([Math.round(y + 1), Math.round(Math.min(14, d * 0.45))]);
        y += d;
      } else if (s.door) { doors.push([Math.round(y), 12]); y += 14; }
      else if (s.exit) { exits.push([Math.round(y), 6]); }
      else if (s.space) y += s.space / IN;
    });
    return { W: W, wall: wall, inner: inner, y0: y0, end: Math.round(y), seats: seats, items: items, doors: doors, exits: exits, rowY: rowY, squeezed: squeezed };
  }

  function px(ctx, c, x, y, w, h) { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); }

  function drawSeat(ctx, s, col) {
    var x = s.x, y = s.y, w = s.w, h = s.h;
    px(ctx, col[0], x + 1, y + 1, w - 1, h - 1);              // cushion (1 px gap to the next seat across)
    px(ctx, col[1], x + 1, y + h - 2, w - 1, 2);              // seat back at the aft edge (seats face the nose)
    if (w >= 6) { px(ctx, col[1], x + 1, y + 1, 1, h - 2); px(ctx, col[1], x + w - 1, y + 1, 1, h - 2); } // armrests
    if (s.kind === 'flat' || s.kind === 'suite') px(ctx, col[1], x + 2, y + 1, w - 3, 1);               // footwell edge
  }

  function drawItem(ctx, it, P) {
    px(ctx, P[it.kind] || P.galley, it.x, it.y, it.w, it.h);
    if (it.kind === 'stairs') for (var yy = it.y + 1; yy < it.y + it.h; yy += 2) px(ctx, P.stairs2, it.x, yy, it.w, 1);
    else if (it.kind === 'lav') px(ctx, P.edge2, it.x + it.w / 2 - 1, it.y + it.h / 2 - 1, 2, 2);
    else if (it.kind === 'galley') px(ctx, P.edge2, it.x, it.y + it.h - 1, it.w, 1);
  }

  // half-width of the hull at y (px from the nose tip) for a deck; main deck has the wing-root bulge
  function halfW(y, H) {
    var hw = H.W / 2;
    if (y < H.nose) { var t = 1 - y / H.nose; hw *= Math.sqrt(Math.max(0, 1 - t * t * t)); }
    else if (y > H.len - H.tail) { var f = (y - (H.len - H.tail)) / H.tail; hw *= 1 - 0.8 * Math.pow(f, 1.6); }
    if (H.bulge && y > H.b0 && y < H.b1) hw += H.bulge * Math.sin(Math.PI * (y - H.b0) / (H.b1 - H.b0));
    return Math.max(1, hw);
  }

  function drawHull(ctx, H, ox, oy, P) {
    var cx = ox + H.W / 2 + H.pad;
    for (var y = 0; y <= H.len; y++) {
      var hw = Math.round(halfW(y, H));
      px(ctx, P.hull, cx - hw, oy + y, hw * 2, 1);
      px(ctx, P.edge, cx - hw, oy + y, 1, 1); px(ctx, P.edge, cx + hw - 1, oy + y, 1, 1);
      // keep the outline closed where the side steps by more than a pixel
      var hn = Math.round(halfW(y + 1, H));
      if (Math.abs(hn - hw) > 1 && y < H.len) {
        var a = Math.min(hn, hw), b = Math.max(hn, hw);
        px(ctx, P.edge, cx - b, oy + y + (hn > hw ? 1 : 0), b - a, 1); px(ctx, P.edge, cx + a, oy + y + (hn > hw ? 1 : 0), b - a, 1);
      }
    }
    px(ctx, P.edge, cx - Math.round(halfW(0, H)), oy, Math.round(halfW(0, H)) * 2, 1);
    px(ctx, P.edge, cx - Math.round(halfW(H.len, H)), oy + H.len, Math.round(halfW(H.len, H)) * 2, 1);
  }

  // flight deck: windscreen arc in the nose, two pilot seats with a pedestal, observer seat, rear bulkhead
  function drawCockpit(ctx, L, ox, oy, P) {
    var cx = ox + L.W / 2, yb = oy + Math.round(L.y0);
    var pw = Math.round(20 / IN), ph = Math.round(24 / IN), sep = Math.round(0.55 * M);
    var py = yb - Math.round(1.35 * M);
    px(ctx, P.pilot, cx - sep - pw / 2, py, pw, ph); px(ctx, P.pilot, cx + sep - pw / 2, py, pw, ph);
    px(ctx, P.panel, cx - 2, py - 2, 4, ph + 2);                                     // centre pedestal
    px(ctx, P.panel, cx - sep - pw, py - Math.round(0.55 * M), 2 * (sep + pw), 3);   // glareshield / instrument panel
    px(ctx, P.pilot, cx - sep - pw / 2, yb - ph - 2, pw - 1, ph - 2);                // observer seat
    var wy = py - Math.round(1.0 * M);
    for (var k = -2; k <= 1; k++) px(ctx, P.win, Math.round(cx + k * (pw + 1) + 0.5), wy + Math.round(Math.abs(k + 0.5) * 2), pw, 2);
    px(ctx, P.edge, ox + L.wall, yb - 1, L.inner, 1);                               // flight-deck bulkhead
    px(ctx, P.hull, cx - 3, yb - 1, 6, 1);                                           // its door
  }

  function norm(mine) {
    return (mine || []).map(function (m) { return typeof m === 'string' ? { seat: m } : m; })
      .map(function (m) { return Object.assign({}, m, { seat: String(m.seat).toUpperCase().replace(/^0+/, '') }); });
  }

  function draw(cfg, opts) {
    opts = opts || {};
    var P = opts.dark ? DARK : LIGHT, mine = norm(opts.mine), dm = dimsOf(cfg, opts), Lpx = Math.round(dm.L * M);
    var Ls = cfg.decks.map(function (d, i) { return layoutDeck(d, dm, i === 0); });
    var Hs = Ls.map(function (L, i) {
      var d = cfg.decks[i];
      if (i === 0) {
        var chord = dm.chord * M, b0 = dm.wingAt * Lpx - 0.3 * chord;
        return { W: L.W, len: Lpx, nose: dm.nose * M, tail: dm.tail * M, bulge: Math.max(2, Math.round(L.W * 0.05)), b0: b0, b1: b0 + chord * 1.15, top: 0 };
      }
      var len = Math.round((d.length_m || (L.end + L.W) / M) * M);
      return { W: L.W, len: len, nose: L.W * 0.6, tail: L.W * 0.9, bulge: 0, top: Math.round((d.offset_m || 0) * M) };
    });
    // the tail cone holds nothing: cut the hull a little behind the last row or monument (fit still uses the real length)
    Hs.forEach(function (H, i) { H.pad = H.bulge + 1; H.full = H.len; H.fullTail = H.tail;
      if (i === 0 || !cfg.decks[i].length_m) {
        // published cabin length (when known) sets where the cabin ends, so the plan keeps the real proportions
        var cb = SeatMap.cabins && SeatMap.cabins[cfg.type], cl = cb && (i === 0 ? cb.cabin_m : cb.upper_cabin_m);
        var end = Math.max(Ls[i].end, cl ? Math.round(Ls[i].y0 + cl * M) : 0);
        H.tail = Math.round(H.W * 0.35); H.len = Math.min(H.full, end + H.tail - 2);
      } });
    var margin = 4, xs = [], cw = margin, ch = 0;
    Hs.forEach(function (H, i) { xs[i] = cw; cw += H.W + 2 * H.pad + margin * 2; ch = Math.max(ch, H.top + H.len + 1); });
    var cv = document.createElement('canvas');
    cv.width = cw; cv.height = ch + margin * 2;
    var ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    var placed = [], fit = [], outside = [], SC = seatColors(cfg, P);
    Ls.forEach(function (L, i) {
      var H = Hs[i], ox = xs[i] + H.pad, oy = margin + H.top, d = cfg.decks[i];
      drawHull(ctx, H, xs[i], oy, P);
      if (i === 0 && !d.no_cockpit) drawCockpit(ctx, L, ox, oy, P);
      L.doors.forEach(function (q) { px(ctx, P.door, ox, oy + q[0], 1, q[1]); px(ctx, P.door, ox + L.W - 1, oy + q[0], 1, q[1]); });
      L.exits.forEach(function (q) { px(ctx, P.exit, ox, oy + q[0], 1, q[1]); px(ctx, P.exit, ox + L.W - 1, oy + q[0], 1, q[1]); });
      // monuments are clipped to the hull (they follow its curve in the nose and tail)
      L.items.forEach(function (it) {
        var hw = Math.min(halfW(it.y, H), halfW(it.y + it.h, H)) - 2, c0 = L.W / 2, x0 = Math.max(it.x, c0 - hw), x1 = Math.min(it.x + it.w, c0 + hw);
        if (x1 - x0 >= 2) drawItem(ctx, Object.assign({}, it, { x: x0 + ox, w: x1 - x0, y: it.y + oy }), P);
      });
      L.seats.forEach(function (s) {
        var g = Object.assign({}, s, { x: s.x + ox, y: s.y + oy, deck: d.name || '' });
        g.mine = mine.filter(function (q) { return q.seat === s.id; });
        drawSeat(ctx, g, g.mine.length ? SC.mine : SC[s.cabin]);
        // inside the hull? (the outline is at +-halfW from the centre line; leave the 1 px edge)
        var hw = Math.min(halfW(s.y, H), halfW(s.y + s.h, H)) - 1, c0 = L.W / 2;
        if (s.x < c0 - hw || s.x + s.w > c0 + hw) outside.push(s.id);
        placed.push(g);
      });
      // usable cabin: the published cabin length behind the flight deck (SeatMap.cabins, seats/cabins.json) when known,
      // else a rough guess from the tail cone
      var cb = SeatMap.cabins && SeatMap.cabins[cfg.type], clen = cb && (i === 0 ? cb.cabin_m : cb.upper_cabin_m);
      var avail = clen ? L.y0 + clen * M : H.full - H.fullTail * 0.45;
      fit.push({ deck: d.name || 'Main deck', fit_m: +((L.end - avail) / M).toFixed(1), squeezed: L.squeezed, sourced: !!clen });
    });
    placed.forEach(function (s) {
      if (!s.mine.length) return;
      ctx.strokeStyle = P.ring; ctx.lineWidth = 1;
      ctx.strokeRect(s.x + 0.5, s.y + 0.5, s.w, s.h);
    });
    var unplaced = mine.filter(function (m) { return !placed.some(function (s) { return s.id === m.seat; }); });
    return {
      canvas: cv, seats: placed, unplaced: unplaced, fit: fit, outside: outside, colors: SC,
      hit: function (x, y) { for (var i = 0; i < placed.length; i++) { var s = placed[i]; if (x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h) return s; } return null; },
      find: function (id) { id = String(id).toUpperCase(); for (var i = 0; i < placed.length; i++) if (placed[i].id === id) return placed[i]; return null; }
    };
  }

  function has(cfg, seat) {
    seat = String(seat).toUpperCase().replace(/^0+/, '');
    var m = seat.match(/^(\d+)([A-Z])$/);
    if (!m) return false;
    var r = +m[1];
    return cfg.decks.some(function (d) {
      return d.sections.some(function (s) { return s.cabin && r >= s.rows[0] && r <= s.rows[1] && (s.skip || []).indexOf(r) < 0 && layoutOf(s, r).replace(/[-.]/g, '').indexOf(m[2]) >= 0; });
    });
  }

  function pick(D, airline, type, date, seat) {
    var use = (D.use || {})[airline + '|' + type] || [];
    var dated = use.filter(function (u) { return (!u.from || date >= u.from) && (!u.to || date <= u.to); });
    var list = (dated.length ? dated : use).map(function (u) { return D.configs[u.config]; }).filter(Boolean);
    if (seat) { var w = list.filter(function (c) { return has(c, seat); }); if (w.length) return w[0]; }
    return list[0] || null;
  }

  var SeatMap = window.SeatMap = { draw: draw, has: has, pick: pick, aircraft: {}, cabins: {}, IN: IN };
})();
