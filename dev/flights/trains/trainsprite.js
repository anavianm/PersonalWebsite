/* trainsprite.js: 8-bit side-view sprites of trains and buses, drawn procedurally (no images, no fonts).
 *   TrainSprite.url(vehicle)    -> PNG data URL, transparent background, cached per vehicle name
 *   TrainSprite.list()          -> supported vehicle names
 *   TrainSprite.kind(vehicle)   -> "train" | "bus"
 *   TrainSprite.colors(vehicle) -> {primary, secondary} hex strings
 * Unknown names fall back to a generic coach ("bus"/"coach" in the name) or a generic train.
 * Style matches aircraft/sprite.js: 0.25 m per pixel, flat colours, small palette, 1 px dark outline,
 * front of the vehicle at the right edge. Trains show the lead car plus about half of the next car,
 * buses the whole vehicle. Everything is integer pixel rects on a <canvas>.
 */
(function () {
  'use strict';
  var PX = 4;              // pixels per metre (0.25 m/px, same ground scale as the plane sprites)
  var OL = '#1c1e2c';      // outline, same as the planes
  var cache = {};

  function m(v) { return Math.round(v * PX); }
  function lerp(pts, d) { // pts [[d, v], ...] sorted by d; piecewise linear
    if (d <= pts[0][0]) return pts[0][1];
    for (var i = 1; i < pts.length; i++) if (d <= pts[i][0]) {
      var a = pts[i - 1], b = pts[i];
      return a[1] + (b[1] - a[1]) * (d - a[0]) / (b[0] - a[0]);
    }
    return pts[pts.length - 1][1];
  }

  /* Pixel canvas: palette-indexed buffer plus a "body" mask that clipped paints respect. */
  function Pix(w, h) {
    this.w = w; this.h = h;
    this.c = new Array(w * h).fill(null);   // colour per pixel (hex) or null
    this.k = new Uint8Array(w * h);         // body mask
  }
  Pix.prototype = {
    ok: function (x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h; },
    set: function (x, y, col) { if (this.ok(x, y)) this.c[y * this.w + x] = col; },
    get: function (x, y) { return this.ok(x, y) ? this.c[y * this.w + x] : null; },
    rect: function (x, y, w, h, col) { for (var j = y; j < y + h; j++) for (var i = x; i < x + w; i++) this.set(i, j, col); },
    // body column x spans rows top..bot (inclusive): fills colour and marks the mask
    col: function (x, top, bot, col) { for (var y = Math.round(top); y <= Math.round(bot); y++) if (this.ok(x, y)) { this.c[y * this.w + x] = col; this.k[y * this.w + x] = 1; } },
    // clipped paint: only where the body mask is set
    paint: function (x, y, w, h, col) {
      for (var j = y; j < y + h; j++) for (var i = x; i < x + w; i++) if (this.ok(i, j) && this.k[j * this.w + i]) this.c[j * this.w + i] = col;
    },
    // paint the top d body pixels of each column in [x0, x1)
    topEdge: function (x0, x1, d, col, skip) {
      skip = skip || 0;
      for (var x = x0; x < x1; x++) {
        var y = 0; while (y < this.h && !this.k[y * this.w + x]) y++;
        for (var j = y + skip; j < y + skip + d && j < this.h; j++) if (this.k[j * this.w + x]) this.c[j * this.w + x] = col;
      }
    },
    topOf: function (x) { var y = 0; while (y < this.h && !this.k[y * this.w + x]) y++; return y; },
    botOf: function (x) { var y = this.h - 1; while (y >= 0 && !this.k[y * this.w + x]) y--; return y; },
    disc: function (cx, cy, r, col) { // small filled circle centred on pixel (cx, cy)
      for (var j = -r; j <= r; j++) for (var i = -r; i <= r; i++) if (i * i + j * j <= r * r + r * 0.8) this.set(cx + i, cy + j, col);
    },
    outline: function () { // 1 px dark outline around everything opaque
      var w = this.w, h = this.h, src = this.c.slice();
      for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
        if (src[y * w + x]) continue;
        if ((x > 0 && src[y * w + x - 1]) || (x < w - 1 && src[y * w + x + 1]) || (y > 0 && src[(y - 1) * w + x]) || (y < h - 1 && src[(y + 1) * w + x])) this.c[y * w + x] = OL;
      }
      (this.post || []).forEach(function (f) { f(); }); // thin details drawn over the outline (pantographs)
    },
    toURL: function () {
      // 1 px transparent margin all round (the plane sprites keep a 2 px one)
      var cv = document.createElement('canvas'); cv.width = this.w + 2; cv.height = this.h + 2;
      var ctx = cv.getContext('2d', { willReadFrequently: true }); // software canvas: no GPU readback
      for (var y = 0; y < this.h; y++) {
        var x = 0;
        while (x < this.w) { // one fillRect per horizontal run of equal colour
          var col = this.c[y * this.w + x], e = x + 1;
          while (e < this.w && this.c[y * this.w + e] === col) e++;
          if (col) { ctx.fillStyle = col; ctx.fillRect(x + 1, y + 1, e - x, 1); }
          x = e;
        }
      }
      return cv.toDataURL('image/png');
    }
  };

  /* ---------- rail building blocks ---------- */

  // A car body from x0 (left) of length len px between rows top..bot. nose: {len px, top: [[d, row], ...],
  // bot: [[d, row], ...]} with d = px back from the tip; applied at the right end (and mirrored at the left if noseL).
  function carBody(P, x0, len, top, bot, fill, nose, noseL) {
    for (var x = x0; x < x0 + len; x++) {
      var t = top, b = bot, dR = x0 + len - 1 - x, dL = x - x0;
      if (nose && dR < nose.len) { t = lerp(nose.top, dR); b = lerp(nose.bot, dR); }
      if (noseL && dL < noseL.len) { t = lerp(noseL.top, dL); b = lerp(noseL.bot, dL); }
      P.col(x, t, b, fill);
    }
  }
  function windows(P, x0, x1, y, h, w, pitch, col) { for (var x = x0; x + w <= x1; x += pitch) P.paint(x, y, w, h, col); }
  // bogie centred on column cx below body bottom row B: frame row B+1, two wheels (3 wide, rows B+2..B+3)
  function bogie(P, cx, B, wheelCol, frameCol, base) {
    base = base || 10; // wheelbase incl. wheels, px (about 2.5 m)
    var a = cx - (base >> 1);
    P.rect(a, B + 1, base, 1, frameCol);
    P.rect(a, B + 2, 3, 2, wheelCol); P.rect(a + base - 3, B + 2, 3, 2, wheelCol);
  }
  // single-arm pantograph on roof row y: 1 px dark lines drawn after the outline so it stays thin
  function panto(P, x, y, col) {
    (P.post = P.post || []).push(function () {
      P.rect(x - 2, y - 1, 5, 1, col);                                         // base frame
      P.set(x + 1, y - 2, col); P.set(x, y - 3, col); P.set(x - 1, y - 4, col); // lower arm, leaning back
      P.set(x, y - 5, col);                                                      // upper arm to the head
      P.rect(x - 2, y - 6, 5, 1, col);                                          // collector head
    });
  }

  /* Two-car rail layout: half of the second car on the left, gap, lead car with its cab/nose at the right.
     o.half / o.lead: lengths in m. o.hc / o.lc: {h: body rows (roof to skirt), fill, nose (lead only), noseL}.
     Wheels take 3 rows under each body; rows above the tallest roof are left for pantographs (o.pantoRoom). */
  function twoCar(o) {
    var hl = m(o.half), ll = m(o.lead), room = o.pantoRoom === undefined ? 7 : o.pantoRoom;
    var hmax = Math.max(o.hc.h, o.lc.h), R = room + hmax + 3;          // R: outline row under the wheels
    var w = 1 + hl + 1 + ll + 1, P = new Pix(w, R + 1);
    var c = { P: P, R: R, x1: 1, hl: hl, x2: 2 + hl, ll: ll, xe: 2 + hl + ll };
    c.B1 = R - 4; c.T1 = c.B1 - o.hc.h + 1; c.B2 = R - 4; c.T2 = c.B2 - o.lc.h + 1;
    carBody(P, c.x1, hl, c.T1, c.B1, o.hc.fill, null, o.hc.noseL);
    carBody(P, c.x2, ll, c.T2, c.B2, o.lc.fill, o.lc.nose && shift(o.lc.nose, c.T2));
    P.rect(c.x2 - 1, Math.max(c.T1, c.T2) + 2, 1, Math.min(o.hc.h, o.lc.h) - 4, o.gap);  // gangway bellows
    o.paint(c);
    P.outline();
    return P;
  }
  function shift(nose, T) { // nose rows are given relative to the car roof row
    var f = function (p) { return [p[0], p[1] + T]; };
    return { len: nose.len, top: nose.top.map(f), bot: nose.bot.map(f) };
  }

  /* Coach bus: whole vehicle, front at the right. o.len m, o.h body rows. Wheels are 4x4 px with a hub. */
  function coach(o) {
    var L = m(o.len), H = o.h, w = L + 2, P = new Pix(w, H + 4), T = 1, Bb = H, x0 = 1, xe = 1 + L;
    var c = { P: P, T: T, B: Bb, x0: x0, xe: xe, L: L, d: function (dm) { return xe - 1 - Math.round(dm); } };
    for (var x = x0; x < xe; x++) {
      var dF = xe - 1 - x, dR = x - x0, t = T, b = Bb;
      if (dR === 0) { t = T + 2; b = Bb - 1; } else if (dR === 1) t = T + 1;   // rounded rear corners
      if (o.front) { var f = o.front[dF]; if (f) { t = T + f[0]; b = Bb - f[1]; } }
      P.col(x, t, b, o.fill);
    }
    o.paint(c);
    // wheel arches + wheels (d: px back from the front)
    o.axles.forEach(function (d) {
      var cx = c.d(d);
      for (var j = Bb - 2; j <= Bb + 2; j++) for (var i = cx - 3; i <= cx + 2; i++) if (P.ok(i, j)) { P.c[j * P.w + i] = null; P.k[j * P.w + i] = 0; }
      P.rect(cx - 1, Bb - 1, 2, 4, o.tyre); P.rect(cx - 2, Bb, 4, 2, o.tyre);
      P.rect(cx - 1, Bb, 2, 2, o.hub);
    });
    P.outline();
    return P;
  }

  /* ---------- vehicles ---------- */
  var V = {};

  /* Shinkansen: 27 m lead car with the long nose + half of car 2. The half car carries a pantograph so the
     sprite reads as electric (on the real sets the pantographs sit on cars further back). */
  function shinkansen(o) {
    return twoCar({
      half: 12.5, lead: o.lead, gap: '#5d6470',
      hc: { h: 12, fill: o.body }, lc: { h: 12, fill: o.body, nose: o.nose },
      paint: function (c) {
        var P = c.P;
        o.paint(c);
        bogie(P, c.xe - o.frontBogie, c.B2, o.wheel, o.under);
        bogie(P, c.x2 + 8, c.B2, o.wheel, o.under);
        bogie(P, c.x1 + c.hl - 8, c.B1, o.wheel, o.under);
        panto(P, c.x1 + 22, c.T1, o.panto);
      }
    });
  }

  // N700A/N700S: white, thick blue line under the windows plus a thin one below, long "aero double-wing" nose.
  // Ref: https://commons.wikimedia.org/w/index.php?curid=62705636 (line-scan side photo of an N700A end car)
  V['Shinkansen N700'] = {
    kind: 'train', colors: { primary: '#1546a0', secondary: '#f4f5f2' },
    draw: function () {
      var BL = '#1546a0', SKIRT = '#c4c8cf', WIN = '#3a4250', DOOR = '#b4bac3', GLASS = '#22304a';
      return shinkansen({
        lead: 27.35, body: '#f4f5f2', wheel: '#2a2d36', under: '#5d6470', panto: '#4a4f5a', frontBogie: 30,
        nose: { len: 37, top: [[0, 7.4], [2, 6.6], [10, 5.6], [16, 4.6], [20, 3.3], [24, 2], [28, 1], [32, 0.4], [36, 0]],
                bot: [[0, 9.6], [2, 10.4], [5, 11]] },
        paint: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
          P.paint(c.x1, B, xe - c.x1, 1, SKIRT);           // grey lower skirt
          P.paint(c.x1, T + 6, xe - 40 - c.x1, 2, BL);     // thick stripe
          P.paint(c.x1, T + 9, xe - 38 - c.x1, 1, BL);     // thin stripe
          P.paint(xe - 40, T + 7, 3, 1, BL);               // thick stripe tapers onto the nose
          windows(P, c.x2 + 4, xe - 44, T + 3, 2, 2, 4, WIN);
          windows(P, c.x1 + 1, c.x1 + c.hl - 6, T + 3, 2, 2, 4, WIN);
          // doors: front door just behind the nose, rear door at the car end, half car door at its front end
          [xe - 44, c.x2 + 1, c.x1 + c.hl - 5].forEach(function (x) { P.paint(x, T + 2, 1, 9, DOOR); P.paint(x + 3, T + 2, 1, 9, DOOR); P.paint(x + 1, T + 3, 2, 2, WIN); });
          P.topEdge(xe - 24, xe - 15, 2, GLASS);           // cockpit windscreen
          P.paint(xe - 5, T + 9, 3, 1, '#8d96a3');          // headlight
        }
      });
    }
  };

  // E7 (Hokuriku/Joetsu): ivory white, sky-blue roof band over a copper line, blue + copper line under the windows,
  // blue nose cap edged in copper on a long pointed nose.
  // Refs: https://commons.wikimedia.org/wiki/File:E7_Series_Shinkansen_EMU.jpg
  //       https://commons.wikimedia.org/wiki/File:Series-E7-F19.jpg
  V['Shinkansen E7'] = {
    kind: 'train', colors: { primary: '#2b62c6', secondary: '#b5774a' },
    draw: function () {
      var SKY = '#2b62c6', CU = '#b5774a', WIN = '#3a4250', GLASS = '#16244a', DOOR = '#c9c6b8', SKIRT = '#bcbcb6';
      return shinkansen({
        lead: 26.25, body: '#f2efe3', wheel: '#2a2d36', under: '#5d6470', panto: '#4a4f5a', frontBogie: 30,
        nose: { len: 37, top: [[0, 7.6], [3, 6.8], [12, 5.2], [18, 3.9], [24, 2.4], [30, 1], [34, 0.3], [37, 0]],
                bot: [[0, 9.8], [3, 10.6], [6, 11]] },
        paint: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
          P.paint(c.x1, B, xe - c.x1, 1, SKIRT);
          P.paint(c.x1, T, xe - c.x1, 2, SKY);             // sky-blue roof band
          P.paint(c.x1, T + 2, xe - c.x1, 1, CU);           // copper line
          P.paint(c.x1, T + 7, xe - 38 - c.x1, 1, CU);      // copper + blue line under the windows
          P.paint(c.x1, T + 8, xe - 38 - c.x1, 1, SKY);
          windows(P, c.x2 + 4, xe - 42, T + 4, 2, 2, 4, WIN);
          windows(P, c.x1 + 1, c.x1 + c.hl - 6, T + 4, 2, 2, 4, WIN);
          [xe - 42, c.x2 + 1, c.x1 + c.hl - 5].forEach(function (x) { P.paint(x, T + 3, 1, 8, DOOR); P.paint(x + 3, T + 3, 1, 8, DOOR); P.paint(x + 1, T + 4, 2, 2, WIN); });
          P.topEdge(xe - 38, xe, 3, SKY);                   // blue nose cap ...
          P.topEdge(xe - 38, xe - 2, 1, CU, 3);             // ... edged in copper
          P.topEdge(xe - 24, xe - 14, 2, GLASS, 1);         // cockpit windscreen inside the cap
          P.paint(xe - 6, T + 9, 3, 1, '#8d96a3');           // headlight
        }
      });
    }
  };

  // Amtrak Northeast Regional: ACS-64 "Sprinter" (silver, blue roofline band and cab, red line along the bottom)
  // hauling Amfleet I coaches (fluted stainless, Phase VI blue window band with red/white pinstripes).
  // Refs: https://commons.wikimedia.org/w/index.php?curid=150316892 (ACS-64 612)
  //       https://commons.wikimedia.org/w/index.php?curid=194600323 (ACS-64 603)
  //       https://commons.wikimedia.org/wiki/File:AMTK_25067.jpg
  V['Amtrak Northeast Regional'] = {
    kind: 'train', colors: { primary: '#1f4e8c', secondary: '#c8202f' },
    draw: function () {
      var SIL = '#c6cad0', FL = '#9da3ab', BL = '#1f4e8c', RD = '#c8202f', WH = '#f2f3f4', WIN = '#262c38', GR = '#5d6470', WHL = '#2a2d36';
      return twoCar({
        half: 13, lead: 20.4, gap: GR, pantoRoom: 7,
        hc: { h: 13, fill: SIL, noseL: null }, lc: { h: 14, fill: SIL,
          nose: { len: 6, top: [[0, 6], [1, 5], [2, 3.6], [3, 2.4], [4, 1.2], [5, 0.4], [6, 0]], bot: [[0, 12], [1, 13]] } },
        paint: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe, x1 = c.x1, t = c.T1, b = c.B1, hx = x1 + c.hl;
          // Amfleet: rounded tube roof, fluting, blue window band with red over white pinstripes
          P.set(hx - 1, t, null); P.k[t * P.w + hx - 1] = 0;
          for (var y = t + 8; y < b; y += 2) P.paint(x1, y, c.hl, 1, FL);
          P.paint(x1, t + 3, c.hl, 1, RD); P.paint(x1, t + 4, c.hl, 1, WH);
          P.paint(x1, t + 5, c.hl, 3, BL);
          windows(P, x1 + 2, hx - 6, t + 5, 2, 3, 5, WIN);
          P.paint(x1, b - 1, c.hl, 1, RD);
          P.paint(hx - 4, t + 2, 3, b - t - 2, FL); P.paint(hx - 3, t + 3, 1, 3, WIN);  // end door
          bogie(P, x1 + 9, b, WHL, GR); bogie(P, hx - 8, b, WHL, GR);
          // ACS-64: blue roofline band, red line low down, door + small windows, cab with sloped windscreen
          P.paint(c.x2, T, c.ll, 2, BL);
          P.paint(c.x2, B - 2, c.ll, 1, RD);
          P.paint(c.x2, B - 1, c.ll, 2, '#8f959e');
          P.paint(xe - 8, T, 8, 7, BL);                        // blue cab front ...
          P.topEdge(xe - 6, xe, 2, WIN, 1);                    // ... with the sloped windscreen
          P.paint(xe - 9, T + 7, 9, 1, RD);                    // red line under it
          [c.x2 + 2, xe - 10].forEach(function (x) { P.paint(x, T + 3, 3, 8, '#b3b8bf'); P.paint(x + 1, T + 4, 1, 3, WIN); }); // cab doors
          windows(P, c.x2 + 22, c.x2 + 60, T + 4, 2, 2, 8, '#7b828c');                  // small side windows / grilles
          P.paint(xe - 3, B - 4, 2, 1, '#ffd98a');             // headlight
          bogie(P, c.x2 + 16, B, WHL, GR, 12); bogie(P, xe - 16, B, WHL, GR, 12);
          panto(P, c.x2 + 12, T, '#3a3f4a'); panto(P, xe - 14, T, '#3a3f4a');
        }
      });
    }
  };

  // NJ Transit Bombardier MultiLevel cab car: tall fluted stainless double-decker, two window rows in the low-floor
  // middle, single windows over the bogies, blue-magenta-orange NJT stripe between the decks, flat cab end.
  // Refs: https://commons.wikimedia.org/wiki/File:NJ_Transit_Multilevel_7014_on_Train_6651.jpg
  //       https://commons.wikimedia.org/wiki/File:NJ_Transit_MultiLevel_Coach_7051_SB_at_Secaucus_Junction.jpeg
  V['NJ Transit Multilevel'] = {
    kind: 'train', colors: { primary: '#e2007a', secondary: '#f47a20' },
    draw: function () {
      var SIL = '#c3c7cd', FL = '#a2a8b0', WIN = '#262c38', BL = '#1b4f9c', MG = '#d6247a', OR = '#f47a20', GR = '#5d6470', WHL = '#2a2d36';
      function car(c, x0, len, T, B) {                        // the lead cab car
        var P = c.P, ex = 18;                                 // ends over the bogies (~4.5 m) are single level
        for (var y = T + 3; y < B; y += 3) P.paint(x0, y, len, 1, FL);
        var mid0 = x0 + ex, mid1 = x0 + len - ex;
        // lower body between the bogies drops down closer to the rail
        for (var x = mid0 + 1; x < mid1 - 1; x++) P.col(x, B, B + 1, SIL);
        windows(P, mid0 + 2, mid1 - 1, T + 3, 3, 3, 5, WIN);   // upper deck
        windows(P, mid0 + 2, mid1 - 1, T + 11, 3, 3, 5, WIN);  // lower deck
        var s0 = mid0, s1 = mid1, k = (s1 - s0) / 3;           // stripe: blue -> magenta -> orange towards the front
        P.paint(s0, T + 8, Math.round(k), 2, BL); P.paint(Math.round(s0 + k), T + 8, Math.round(k), 2, MG); P.paint(Math.round(s0 + 2 * k), T + 8, s1 - Math.round(s0 + 2 * k), 2, OR);
        return [mid0, mid1];
      }
      return twoCar({
        half: 13, lead: 25.9, gap: GR, pantoRoom: 1,
        hc: { h: 18, fill: SIL }, lc: { h: 18, fill: SIL,
          nose: { len: 2, top: [[0, 1], [1, 0.4], [2, 0]], bot: [[0, 17], [1, 17]] } },
        paint: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl;
          // lead cab car
          var mm = car(c, c.x2, c.ll, T, B);
          // half car: only its front end (left part cut) shows, so draw the middle section up to its end
          var x0 = c.x1, len = c.hl, ex = 18;
          for (var y = T + 3; y < B; y += 3) P.paint(x0, y, len, 1, FL);
          for (var x = x0; x < hx - ex - 1; x++) P.col(x, B, B + 1, SIL);
          windows(P, x0 + 1, hx - ex - 1, T + 3, 3, 3, 5, WIN); windows(P, x0 + 1, hx - ex - 1, T + 11, 3, 3, 5, WIN);
          var k = Math.round((hx - ex - x0) / 2);
          P.paint(x0, T + 8, k, 2, MG); P.paint(x0 + k, T + 8, hx - ex - x0 - k, 2, OR);
          // doors + windows over the bogies (intermediate level)
          [c.x2 + 3, mm[1] + 2, hx - ex + 3].forEach(function (x) { P.paint(x, T + 4, 4, 13, '#aeb3ba'); P.paint(x + 1, T + 5, 2, 4, WIN); });
          [c.x2 + 10, mm[1] + 9, hx - ex + 10].forEach(function (x) { P.paint(x, T + 6, 4, 3, WIN); });
          // cab end: dark windscreen, headlight, black gangway frame
          P.paint(xe - 2, T + 5, 2, 4, WIN); P.paint(xe - 2, T + 12, 2, 1, '#ffd98a');
          P.paint(xe - 1, T + 2, 1, 15, '#3a3f4a');
          [c.x2 + 9, xe - 10, hx - 9].forEach(function (x) { bogie(P, x, B, WHL, GR); });
        }
      });
    }
  };

  // LIRR M7: plain stainless EMU (third rail, no pantograph), two pairs of doors with yellow edges, dark grey door
  // panels, flat cab with black window band over a yellow stripe, MTA blue logo.
  // Refs: https://commons.wikimedia.org/w/index.php?curid=175683344 (M7 at Jamaica)
  //       https://commons.wikimedia.org/w/index.php?curid=181320771 (M7 at Flushing)
  V['LIRR M7'] = {
    kind: 'train', colors: { primary: '#0039a6', secondary: '#b9bec5' },
    draw: function () {
      var SIL = '#b9bec5', ROOF = '#8e949c', WIN = '#262c38', DR = '#7d838c', YL = '#f2c230', BLK = '#22252c', GR = '#5d6470', WHL = '#2a2d36', MTA = '#0039a6';
      return twoCar({
        half: 13, lead: 25.9, gap: GR, pantoRoom: 1,
        hc: { h: 14, fill: SIL }, lc: { h: 14, fill: SIL, nose: { len: 2, top: [[0, 1], [1, 0.4], [2, 0]], bot: [[0, 13], [1, 13]] } },
        paint: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl;
          P.paint(c.x1, T, xe - c.x1, 1, ROOF);
          P.paint(c.x1, B - 1, xe - c.x1, 2, '#9ba1a9');
          windows(P, c.x1 + 1, xe - 4, T + 3, 4, 3, 5, WIN);
          // doors at the quarter points of each car
          [c.x2 + 14, c.x2 + c.ll - 22, hx - 22].forEach(function (x) {
            P.paint(x, T + 2, 6, 11, DR); P.paint(x, T + 2, 1, 11, YL); P.paint(x + 5, T + 2, 1, 11, YL);
            P.paint(x + 1, T + 3, 1, 4, WIN); P.paint(x + 4, T + 3, 1, 4, WIN);
          });
          P.paint(c.x2 + c.ll - 30, T + 7, 2, 2, MTA);         // MTA logo
          // cab front: black upper band, yellow stripe, silver below
          P.paint(xe - 2, T + 1, 2, 6, BLK); P.paint(xe - 2, T + 7, 2, 2, YL);
          P.paint(xe - 6, T + 3, 3, 4, WIN);                    // cab side window
          [c.x2 + 9, xe - 10, hx - 9].forEach(function (x) { bogie(P, x, B, WHL, GR); });
        }
      });
    }
  };

  // Heathrow Express Class 387/1 (Bombardier Electrostar): silver-grey body, aubergine doors, dark window band,
  // rounded Electrostar cab with yellow front and black gangway door. Pantograph on the second car.
  // Refs: https://commons.wikimedia.org/wiki/File:Class_387_Electrostar_EMU_-_Heathrow_Express_387134.jpg
  //       https://commons.wikimedia.org/wiki/File:Wharncliffe_Viaduct_-_Heathrow_Express_387.JPG
  V['Heathrow Express Class 387'] = {
    kind: 'train', colors: { primary: '#5a2a5e', secondary: '#b8bcc3' },
    draw: function () {
      var SIL = '#b8bcc3', ROOF = '#8e949c', WIN = '#262c38', AU = '#5a2a5e', YL = '#f2c230', BLK = '#22252c', GR = '#5d6470', WHL = '#2a2d36';
      return twoCar({
        half: 10.15, lead: 20.3, gap: GR, pantoRoom: 7,
        hc: { h: 13, fill: SIL }, lc: { h: 13, fill: SIL,
          nose: { len: 4, top: [[0, 3], [1, 1.5], [2, 0.6], [3, 0.2], [4, 0]], bot: [[0, 11], [1, 12]] } },
        paint: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl;
          P.paint(c.x1, T, xe - c.x1, 1, ROOF);
          P.paint(c.x1, B - 1, xe - c.x1, 2, '#8e949c');
          windows(P, c.x1 + 1, xe - 5, T + 3, 4, 5, 6, WIN);
          // bi-parting doors at the thirds of each car, in aubergine
          [c.x2 + 22, c.x2 + 50, c.x1 + 8].forEach(function (x) { P.paint(x, T + 2, 6, 10, AU); P.paint(x + 1, T + 3, 1, 4, WIN); P.paint(x + 4, T + 3, 1, 4, WIN); });
          // cab: windscreen, yellow front, black gangway door edge
          P.paint(xe - 4, T + 2, 4, 4, WIN);
          P.paint(xe - 2, T + 6, 2, 4, YL); P.paint(xe - 1, T + 3, 1, 8, BLK);
          [c.x2 + 8, xe - 10, hx - 8].forEach(function (x) { bogie(P, x, B, WHL, GR); });
          panto(P, c.x1 + 20, c.T1, '#3a3f4a');
        }
      });
    }
  };

  /* ---------- buses ---------- */
  // front profile shared by the coaches: [rows cut from the top, rows cut from the bottom] for each column from the front
  var COACH_FRONT = [[2, 1], [1, 0], [0, 0]];

  // Greyhound (current blue livery) on an MCI D4505 (45 ft, tag axle): slate blue body, dark glass band,
  // white speed swoosh with the running dog towards the rear.
  // Refs: https://commons.wikimedia.org/wiki/File:Greyhound_86361_-_Flickr_-_njt4148.jpg
  //       https://commons.wikimedia.org/wiki/File:Greyhound_Canada_MCI_D4505_1330.jpg
  V['Greyhound coach'] = {
    kind: 'bus', colors: { primary: '#3d5a86', secondary: '#f2f3f4' },
    draw: function () {
      var BL = '#3d5a86', DK = '#2a3f60', GL = '#1f2633', WH = '#f2f3f4', DOG = '#6f7f96';
      return coach({
        len: 13.7, h: 13, fill: BL, tyre: '#22252c', hub: '#9aa1ab', front: COACH_FRONT, axles: [10, 39, 45],
        paint: function (c) {
          var P = c.P, T = c.T, B = c.B;
          P.paint(c.x0, T, c.L, 1, DK);
          P.paint(c.x0, T + 1, c.L, 6, GL);                         // glass band, windscreen at the front
          for (var x = c.x0 + 6; x < c.xe - 12; x += 6) P.paint(x, T + 1, 1, 6, DK);   // window pillars
          // white swoosh: full height at the rear, tapering forward
          for (var i = 0; i < 26; i++) { var hh = Math.max(1, 3 - Math.floor(i / 9)); P.paint(c.x0 + 1 + i, T + 7, 1, hh, WH); }
          P.paint(c.x0 + 9, T + 7, 5, 1, DOG); P.paint(c.x0 + 8, T + 8, 2, 1, DOG); P.paint(c.x0 + 13, T + 8, 2, 1, DOG); // dog
          P.paint(c.d(6), T + 2, 3, 9, DK); P.paint(c.d(5), T + 3, 1, 3, GL);             // door ahead of front axle
          P.paint(c.x0 + 16, B - 2, 18, 1, DK);                                           // baggage bay doors
          P.paint(c.xe - 2, T + 1, 2, 7, GL); P.paint(c.xe - 1, B - 3, 1, 1, '#ffd98a');                                      // headlight
        }
      });
    }
  };

  // FlixBus: Flix green standard single-deck coach, black glass band, orange accent stripe at the rear.
  // Refs: https://commons.wikimedia.org/wiki/File:FlixBus_Setra_S_431_DT_-_Berlin_ZOB.jpg (livery; drawn as a single-decker)
  V['FlixBus coach'] = {
    kind: 'bus', colors: { primary: '#73d700', secondary: '#ffad00' },
    draw: function () {
      var GN = '#73d700', DG = '#4c9a00', GL = '#1f2633', OR = '#ffad00';
      return coach({
        len: 13, h: 13, fill: GN, tyre: '#22252c', hub: '#c9ced4', front: COACH_FRONT, axles: [10, 37, 43],
        paint: function (c) {
          var P = c.P, T = c.T, B = c.B;
          P.paint(c.x0, T + 1, c.L, 6, GL);
          for (var x = c.x0 + 6; x < c.xe - 12; x += 6) P.paint(x, T + 1, 1, 6, '#2c3442');
          P.paint(c.x0, B - 1, c.L, 2, DG);                                     // darker green skirt
          P.paint(c.x0, T + 8, 5, 3, OR); P.paint(c.x0 + 5, T + 9, 3, 2, OR); P.paint(c.x0 + 8, T + 10, 2, 1, OR); // orange swoosh
          P.paint(c.d(6), T + 2, 3, 9, DG); P.paint(c.d(5), T + 3, 1, 3, GL);
          P.paint(c.x0 + 16, B - 3, 16, 1, DG);
          P.paint(c.xe - 2, T + 1, 2, 7, GL); P.paint(c.xe - 1, B - 3, 1, 1, '#fff2c0');
        }
      });
    }
  };

  // Generic motorcoach: white body, grey skirt, dark glass.
  V['Coach bus'] = {
    kind: 'bus', colors: { primary: '#6f7985', secondary: '#f2f3f4' },
    draw: function () { return plainCoach('#f2f3f4', '#6f7985', '#b9bec5'); }
  };
  function plainCoach(body, accent, skirt) {
    return coach({
      len: 12.2, h: 13, fill: body, tyre: '#22252c', hub: '#9aa1ab', front: COACH_FRONT, axles: [10, 38],
      paint: function (c) {
        var P = c.P, T = c.T, B = c.B, GL = '#1f2633';
        P.paint(c.x0, T + 1, c.L, 6, GL);
        for (var x = c.x0 + 6; x < c.xe - 12; x += 6) P.paint(x, T + 1, 1, 6, '#3a4250');
        P.paint(c.x0, T + 7, c.L, 1, accent);
        P.paint(c.x0, B - 1, c.L, 2, skirt);
        P.paint(c.d(6), T + 2, 3, 9, skirt); P.paint(c.d(5), T + 3, 1, 3, '#1f2633');
        P.paint(c.x0 + 14, B - 3, 16, 1, skirt);
        P.paint(c.xe - 2, T + 1, 2, 7, GL); P.paint(c.xe - 1, B - 3, 1, 1, '#ffd98a');
      }
    });
  }

  // Nishitetsu highway (night) bus, high-decker (Hino S'elega class): white, dark glass band set high,
  // crimson + pink sweeping stripes along the lower rear side; the door is on the far (left) side in Japan.
  // Refs: https://commons.wikimedia.org/wiki/File:Nishitetsu_Highway_Bus_-_3183.JPG
  //       https://commons.wikimedia.org/wiki/File:Nishitetsu_Bus_4301_Moon_Light_For_Kitakyusyu_Fukuoka.jpg
  V['Highway bus (Nishitetsu)'] = {
    kind: 'bus', colors: { primary: '#b0124a', secondary: '#f4f4f2' },
    draw: function () {
      var WH = '#f4f4f2', CR = '#b0124a', PK = '#e57aa0', GL = '#1f2633', SK = '#c3c6cc';
      return coach({
        len: 12, h: 14, fill: WH, tyre: '#22252c', hub: '#9aa1ab', front: COACH_FRONT, axles: [10, 37],
        paint: function (c) {
          var P = c.P, T = c.T, B = c.B;
          P.paint(c.x0, T + 1, c.L, 6, GL);
          for (var x = c.x0 + 6; x < c.xe - 10; x += 6) P.paint(x, T + 1, 1, 6, '#3a4250');
          // crimson sweep rising toward the rear, pink strokes behind it
          for (var i = 0; i < 28; i++) { var yy = T + 8 + Math.floor(i / 9); P.paint(c.x0 + 8 + i, yy, 1, i < 18 ? 2 : 1, CR); }
          P.paint(c.x0 + 2, T + 8, 2, 1, PK); P.paint(c.x0 + 5, T + 8, 2, 1, PK); P.paint(c.x0 + 1, T + 9, 2, 1, PK); P.paint(c.x0 + 4, T + 9, 2, 1, PK);
          P.paint(c.x0, B - 1, c.L, 2, SK);
          P.paint(c.xe - 2, T + 1, 2, 7, GL); P.paint(c.xe - 1, B - 3, 1, 1, '#ffd98a');
        }
      });
    }
  };

  /* ---------- generic fallbacks ---------- */
  // Generic EMU: light grey, blue window band, rounded cab, pantograph.
  V['Train'] = {
    kind: 'train', colors: { primary: '#2f6db5', secondary: '#e3e6ea' },
    draw: function () {
      var BD = '#e3e6ea', BL = '#2f6db5', WIN = '#262c38', GR = '#5d6470', WHL = '#2a2d36';
      return twoCar({
        half: 10, lead: 20, gap: GR, pantoRoom: 7,
        hc: { h: 13, fill: BD }, lc: { h: 13, fill: BD, nose: { len: 5, top: [[0, 4], [1, 2.4], [2, 1.2], [3, 0.5], [5, 0]], bot: [[0, 11], [1, 12]] } },
        paint: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl;
          P.paint(c.x1, T + 3, xe - c.x1, 4, BL);
          windows(P, c.x1 + 2, xe - 6, T + 3, 3, 4, 6, WIN);
          P.paint(c.x1, B - 1, xe - c.x1, 2, '#9ba1a9');
          [c.x2 + 20, c.x2 + 50, c.x1 + 10].forEach(function (x) { P.paint(x, T + 2, 5, 10, '#b3b9c1'); P.paint(x + 1, T + 3, 3, 4, WIN); });
          P.paint(xe - 4, T + 2, 4, 4, WIN);
          P.paint(xe - 2, B - 3, 1, 1, '#ffd98a');
          [c.x2 + 8, xe - 10, hx - 8].forEach(function (x) { bogie(P, x, B, WHL, GR); });
          panto(P, c.x1 + 20, c.T1, '#3a3f4a');
        }
      });
    }
  };
  V['Bus'] = {
    kind: 'bus', colors: { primary: '#6f7985', secondary: '#f2f3f4' },
    draw: function () { return plainCoach('#f2f3f4', '#6f7985', '#b9bec5'); }
  };

  function lookup(name) {
    if (V[name]) return name;
    var s = String(name || '').toLowerCase();
    return /bus|coach/.test(s) ? 'Bus' : 'Train';
  }

  var TS = {
    url: function (vehicle) {
      var key = lookup(vehicle);
      if (!cache[key]) cache[key] = V[key].draw().toURL();
      return cache[key];
    },
    list: function () { return Object.keys(V); },
    kind: function (vehicle) { return V[lookup(vehicle)].kind; },
    colors: function (vehicle) { var c = V[lookup(vehicle)].colors; return { primary: c.primary, secondary: c.secondary }; }
  };
  window.TrainSprite = TS;
})();
