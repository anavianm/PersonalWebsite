/* trainsprite.js: 8-bit side-view sprites of trains and buses, drawn procedurally (no images, no fonts).
 *   TrainSprite.url(vehicle)    -> PNG data URL, transparent background, cached per vehicle name
 *   TrainSprite.list()          -> supported vehicle names
 *   TrainSprite.kind(vehicle)   -> "train" | "bus"
 *   TrainSprite.colors(vehicle) -> {primary, secondary} hex strings
 *   TrainSprite.overhead(vehicle) -> true for trains fed from overhead wires (false for buses and third rail)
 *   TrainSprite.wireY(vehicle)  -> pixel row of the contact wire (where the raised pantograph heads touch it),
 *                                  the same for every overhead train; null when overhead() is false
 *   TrainSprite.url(vehicle, {wires: true}) -> variant with a 1 px contact wire across the full width at wireY
 * Unknown names fall back to a generic coach ("bus"/"coach" in the name) or a generic train.
 * Style matches aircraft/sprite.js: 0.25 m per pixel, flat colours, small palette, 1 px dark outline,
 * front of the vehicle at the right edge. Trains show the lead car plus the full second car,
 * buses the whole vehicle. Everything is integer pixel rects on a <canvas>.
 */
(function () {
  'use strict';
  var PX = 4;              // pixels per metre (0.25 m/px, same ground scale as the plane sprites)
  var OL = '#1c1e2c';      // outline, same as the planes
  var WIRE = '#3a3f4a';    // contact wire, same dark grey as the pantographs
  var cache = Object.create(null), pix = Object.create(null);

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
    toURL: function (wires) {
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
      if (wires && this.wire !== undefined) { ctx.fillStyle = WIRE; ctx.fillRect(0, this.wire + 1, this.w + 2, 1); }
      return cv.toDataURL('image/png');
    }
  };

  /* ---------- rail building blocks ---------- */

  // A car body from x0 (left) of length len px between rows top..bot. nose: {len px, top: [[d, row], ...],
  // bot: [[d, row], ...]} with d = px back from the tip; applied at the right end.
  function carBody(P, x0, len, top, bot, fill, nose) {
    for (var x = x0; x < x0 + len; x++) {
      var t = top, b = bot, dR = x0 + len - 1 - x;
      if (nose && dR < nose.len) { t = lerp(nose.top, dR); b = lerp(nose.bot, dR); }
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
  // single-arm pantograph standing on roof row y, raised so its head sits on the contact wire row (P.wire).
  // 1 px dark lines drawn after the outline so it stays thin.
  function panto(P, x, y, col) {
    (P.post = P.post || []).push(function () {
      var head = P.wire, n = y - 2 - head, a = Math.ceil(n / 2), i;  // n rows of arm between base and head
      P.rect(x - 2, y - 1, 5, 1, col);                                         // base frame
      for (i = 0; i < a; i++) P.set(x + 1 - i, y - 2 - i, col);                // lower arm, leaning back
      for (i = a; i < n; i++) P.set(x + 1 - a + (i - a + 1), y - 2 - i, col);  // upper arm, forward to the head
      P.rect(x - 2, head, 5, 1, col);                                          // collector head on the wire
    });
  }

  /* Two-car rail layout: the full second car on the left (its rear gangway stub at the left edge), gap, lead car
     with its cab/nose at the right. o.second / o.lead: car lengths in m. o.hc / o.lc: {h: body rows (roof to
     skirt), fill, nose (lead only)}. In the paint callback c.x1/c.hl are the second car's left edge and length.
     Wheels take 3 rows under each body. o.overhead: the contact wire runs WIRE_H px above the rail at row 1
     (P.wire), so every overhead train has the same wire row; otherwise 1 row is left above the roof. */
  var WIRE_H = 24;  // contact wire height above the rail head, px (6 m)
  function twoCar(o) {
    var hl = m(o.second), ll = m(o.lead), hmax = Math.max(o.hc.h, o.lc.h);
    var R = o.overhead ? 1 + WIRE_H + 1 : 1 + hmax + 3;                // R: outline row under the wheels
    var w = 2 + hl + 1 + ll + 1, P = new Pix(w, R + 1);
    if (o.overhead) P.wire = 1;
    var c = { P: P, R: R, x1: 2, hl: hl, x2: 3 + hl, ll: ll, xe: 3 + hl + ll };
    c.B1 = R - 4; c.T1 = c.B1 - o.hc.h + 1; c.B2 = R - 4; c.T2 = c.B2 - o.lc.h + 1;
    carBody(P, c.x1, hl, c.T1, c.B1, o.hc.fill);
    P.rect(1, c.T1 + 2, 1, o.hc.h - 4, o.gap);                         // rear gangway stub of the second car
    P.rect(1, c.B1 - 1, 1, 1, o.gap);                                   // and its coupler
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
  var V = Object.create(null); // looked up with vehicle names from data.json: no prototype ("constructor" is not a vehicle)

  /* Shinkansen: 27 m lead car with the long nose + a full 25 m intermediate car. The second car carries a
     pantograph so the sprite reads as electric (on the real sets the pantographs sit on cars further back). */
  function shinkansen(o) {
    return twoCar({
      second: 25, lead: o.lead, gap: '#5d6470', overhead: true,
      hc: { h: 12, fill: o.body }, lc: { h: 12, fill: o.body, nose: o.nose },
      paint: function (c) {
        var P = c.P;
        o.paint(c);
        bogie(P, c.xe - o.frontBogie, c.B2, o.wheel, o.under);
        bogie(P, c.x2 + 8, c.B2, o.wheel, o.under);
        bogie(P, c.x1 + 8, c.B1, o.wheel, o.under); bogie(P, c.x1 + c.hl - 8, c.B1, o.wheel, o.under);
        panto(P, c.x1 + 30, c.T1, o.panto);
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
          windows(P, c.x1 + 6, c.x1 + c.hl - 6, T + 3, 2, 2, 4, WIN);
          // doors: front door just behind the nose, rear door at the car end, second car doors at both ends
          [xe - 44, c.x2 + 1, c.x1 + c.hl - 5, c.x1 + 1].forEach(function (x) { P.paint(x, T + 2, 1, 9, DOOR); P.paint(x + 3, T + 2, 1, 9, DOOR); P.paint(x + 1, T + 3, 2, 2, WIN); });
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
          windows(P, c.x1 + 6, c.x1 + c.hl - 6, T + 4, 2, 2, 4, WIN);
          [xe - 42, c.x2 + 1, c.x1 + c.hl - 5, c.x1 + 1].forEach(function (x) { P.paint(x, T + 3, 1, 8, DOOR); P.paint(x + 3, T + 3, 1, 8, DOOR); P.paint(x + 1, T + 4, 2, 2, WIN); });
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
        second: 26, lead: 20.4, gap: GR, overhead: true,
        hc: { h: 13, fill: SIL }, lc: { h: 14, fill: SIL,
          nose: { len: 6, top: [[0, 6], [1, 5], [2, 3.6], [3, 2.4], [4, 1.2], [5, 0.4], [6, 0]], bot: [[0, 12], [1, 13]] } },
        paint: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe, x1 = c.x1, t = c.T1, b = c.B1, hx = x1 + c.hl;
          // Amfleet: rounded tube roof, fluting, blue window band with red over white pinstripes
          [x1, hx - 1].forEach(function (x) { P.set(x, t, null); P.k[t * P.w + x] = 0; });
          for (var y = t + 8; y < b; y += 2) P.paint(x1, y, c.hl, 1, FL);
          P.paint(x1, t + 3, c.hl, 1, RD); P.paint(x1, t + 4, c.hl, 1, WH);
          P.paint(x1, t + 5, c.hl, 3, BL);
          windows(P, x1 + 6, hx - 6, t + 5, 2, 3, 5, WIN);
          P.paint(x1, b - 1, c.hl, 1, RD);
          [x1 + 1, hx - 4].forEach(function (x) { P.paint(x, t + 2, 3, b - t - 2, FL); P.paint(x + 1, t + 3, 1, 3, WIN); }); // end doors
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
      function car(c, x0, len, T, B) {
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
        second: 25.9, lead: 25.9, gap: GR, overhead: true,       // NEC catenary; the coaches have no pantograph
        hc: { h: 18, fill: SIL }, lc: { h: 18, fill: SIL,
          nose: { len: 2, top: [[0, 1], [1, 0.4], [2, 0]], bot: [[0, 17], [1, 17]] } },
        paint: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl;
          var mm = car(c, c.x2, c.ll, T, B), m2 = car(c, c.x1, c.hl, T, B);   // lead cab car, full second car
          // doors + windows over the bogies (intermediate level) at both ends of each car
          [c.x2 + 3, mm[1] + 2, c.x1 + 3, m2[1] + 2].forEach(function (x) { P.paint(x, T + 4, 4, 13, '#aeb3ba'); P.paint(x + 1, T + 5, 2, 4, WIN); });
          [c.x2 + 10, mm[1] + 9, c.x1 + 10, m2[1] + 9].forEach(function (x) { P.paint(x, T + 6, 4, 3, WIN); });
          // cab end: dark windscreen, headlight, black gangway frame
          P.paint(xe - 2, T + 5, 2, 4, WIN); P.paint(xe - 2, T + 12, 2, 1, '#ffd98a');
          P.paint(xe - 1, T + 2, 1, 15, '#3a3f4a');
          [c.x2 + 9, xe - 10, c.x1 + 9, hx - 9].forEach(function (x) { bogie(P, x, B, WHL, GR); });
        }
      });
    }
  };

  // LIRR M7: plain stainless EMU (third rail, no pantograph), two pairs of doors with yellow edges, dark grey door
  // panels, flat cab with black window band over a yellow stripe, MTA blue logo.
  // Refs: https://commons.wikimedia.org/w/index.php?curid=175683344 (M7 at Jamaica)
  //       https://commons.wikimedia.org/w/index.php?curid=181320771 (M7 at Flushing)
  V['LIRR M7'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#0039a6', secondary: '#b9bec5' },
    draw: function () {
      var SIL = '#b9bec5', ROOF = '#8e949c', WIN = '#262c38', DR = '#7d838c', YL = '#f2c230', BLK = '#22252c', GR = '#5d6470', WHL = '#2a2d36', MTA = '#0039a6';
      return twoCar({
        second: 25.9, lead: 25.9, gap: GR, overhead: false,
        hc: { h: 14, fill: SIL }, lc: { h: 14, fill: SIL, nose: { len: 2, top: [[0, 1], [1, 0.4], [2, 0]], bot: [[0, 13], [1, 13]] } },
        paint: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl;
          P.paint(c.x1, T, xe - c.x1, 1, ROOF);
          P.paint(c.x1, B - 1, xe - c.x1, 2, '#9ba1a9');
          windows(P, c.x1 + 1, xe - 4, T + 3, 4, 3, 5, WIN);
          // doors at the quarter points of each car
          [c.x2 + 14, c.x2 + c.ll - 22, c.x1 + 14, hx - 22].forEach(function (x) {
            P.paint(x, T + 2, 6, 11, DR); P.paint(x, T + 2, 1, 11, YL); P.paint(x + 5, T + 2, 1, 11, YL);
            P.paint(x + 1, T + 3, 1, 4, WIN); P.paint(x + 4, T + 3, 1, 4, WIN);
          });
          P.paint(c.x2 + c.ll - 30, T + 7, 2, 2, MTA);         // MTA logo
          // cab front: black upper band, yellow stripe, silver below
          P.paint(xe - 2, T + 1, 2, 6, BLK); P.paint(xe - 2, T + 7, 2, 2, YL);
          P.paint(xe - 6, T + 3, 3, 4, WIN);                    // cab side window
          [c.x2 + 9, xe - 10, c.x1 + 9, hx - 9].forEach(function (x) { bogie(P, x, B, WHL, GR); });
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
        second: 20.4, lead: 20.3, gap: GR, overhead: true,
        hc: { h: 13, fill: SIL }, lc: { h: 13, fill: SIL,
          nose: { len: 4, top: [[0, 3], [1, 1.5], [2, 0.6], [3, 0.2], [4, 0]], bot: [[0, 11], [1, 12]] } },
        paint: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl;
          P.paint(c.x1, T, xe - c.x1, 1, ROOF);
          P.paint(c.x1, B - 1, xe - c.x1, 2, '#8e949c');
          windows(P, c.x1 + 1, xe - 5, T + 3, 4, 5, 6, WIN);
          // bi-parting doors at the thirds of each car, in aubergine
          [c.x2 + 22, c.x2 + 50, c.x1 + 22, c.x1 + 50].forEach(function (x) { P.paint(x, T + 2, 6, 10, AU); P.paint(x + 1, T + 3, 1, 4, WIN); P.paint(x + 4, T + 3, 1, 4, WIN); });
          // cab: windscreen, yellow front, black gangway door edge
          P.paint(xe - 4, T + 2, 4, 4, WIN);
          P.paint(xe - 2, T + 6, 2, 4, YL); P.paint(xe - 1, T + 3, 1, 8, BLK);
          [c.x2 + 8, xe - 10, c.x1 + 8, hx - 8].forEach(function (x) { bogie(P, x, B, WHL, GR); });
          panto(P, c.x1 + 14, c.T1, '#3a3f4a');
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

  // CoachRun: white tri-axle motorcoach (MCI J4500 / Van Hool class, 13.7 m, door at the front), dark tinted glass,
  // orange-over-yellow speed stripes on the lower rear side, blue "CoachRun" title shown as a wheel mark + blue bar.
  // Ref: CoachRun's own ad artwork (supplied by the user). No photos of CoachRun buses were found on Wikimedia
  // Commons; CoachRun books seats on partner operators' coaches, so this follows the brand art.
  V['CoachRun coach'] = {
    kind: 'bus', colors: { primary: '#2f80c8', secondary: '#f28c1e' },
    draw: function () {
      var WH = '#f2f3f4', GL = '#1f2633', PIL = '#3a4250', SK = '#c3c7cd', OR = '#f28c1e', YL = '#f6c63a', BL = '#2f80c8';
      return coach({
        len: 13.7, h: 13, fill: WH, tyre: '#22252c', hub: '#9aa1ab', front: COACH_FRONT, axles: [10, 39, 45],
        paint: function (c) {
          var P = c.P, T = c.T, B = c.B;
          P.paint(c.x0, T + 1, c.L, 6, GL);
          for (var x = c.x0 + 6; x < c.xe - 12; x += 6) P.paint(x, T + 1, 1, 6, PIL);
          P.paint(c.x0, B - 1, c.L, 2, SK);
          // speed stripes: orange over yellow, tapering forward from the rear
          P.paint(c.x0, T + 8, 18, 1, OR); P.paint(c.x0 + 18, T + 8, 3, 1, YL);
          P.paint(c.x0, T + 9, 13, 1, YL); P.paint(c.x0 + 13, T + 9, 2, 1, OR);
          // "CoachRun" title: small blue wheel mark + blue bar, mid-side
          P.paint(c.x0 + 24, T + 8, 2, 2, BL); P.paint(c.x0 + 27, T + 8, 10, 1, BL); P.paint(c.x0 + 27, T + 9, 7, 1, BL);
          P.paint(c.d(6), T + 2, 3, 9, SK); P.paint(c.d(5), T + 3, 1, 3, GL);          // door ahead of the front axle
          P.paint(c.xe - 2, T + 1, 2, 7, GL); P.paint(c.xe - 1, B - 3, 1, 1, '#ffd98a');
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
        second: 20, lead: 20, gap: GR, overhead: true,
        hc: { h: 13, fill: BD }, lc: { h: 13, fill: BD, nose: { len: 5, top: [[0, 4], [1, 2.4], [2, 1.2], [3, 0.5], [5, 0]], bot: [[0, 11], [1, 12]] } },
        paint: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl;
          P.paint(c.x1, T + 3, xe - c.x1, 4, BL);
          windows(P, c.x1 + 2, xe - 6, T + 3, 3, 4, 6, WIN);
          P.paint(c.x1, B - 1, xe - c.x1, 2, '#9ba1a9');
          [c.x2 + 20, c.x2 + 50, c.x1 + 20, c.x1 + 50].forEach(function (x) { P.paint(x, T + 2, 5, 10, '#b3b9c1'); P.paint(x + 1, T + 3, 3, 4, WIN); });
          P.paint(xe - 4, T + 2, 4, 4, WIN);
          P.paint(xe - 2, B - 3, 1, 1, '#ffd98a');
          [c.x2 + 8, xe - 10, c.x1 + 8, hx - 8].forEach(function (x) { bogie(P, x, B, WHL, GR); });
          panto(P, c.x1 + 30, c.T1, '#3a3f4a');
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

  // ---- metros ----
  // ---- Fukuoka Kuko line (1500 V DC overhead, 20 m cars, 4 door pairs per side) ----
  // Shared two-car layout: second car 20 m, lead car 20.x m with a cab nose. o: lead (m), nose, body, roof, skirt,
  // door (fill), bay (windows per door bay: 1 big or 2), glass, stripes(c) and cab(c) paint callbacks. Doors sit at
  // 6/25/44/63 px from each car's rear end; the lead car has a narrow cab door at xe-10.
  function kukoTrain(o) {
    var WIN = o.glass || '#262c38', GR = '#5d6470', WHL = '#2a2d36', DOOR_X = [6, 25, 44, 63];
    return twoCar({
      second: 20, lead: o.lead, gap: GR, overhead: true,
      hc: { h: 14, fill: o.body }, lc: { h: 14, fill: o.body, nose: o.nose },
      paint: function (c) {
        var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl;
        P.paint(c.x1, T, xe - c.x1, 1, o.roof);
        P.paint(c.x1, T + 1, xe - c.x1, 1, o.roof2 || o.roof);
        [c.x1, c.x2].forEach(function (x0) {
          P.paint(x0 + 1, T + 3, 4, 5, WIN);                                   // window before the first door
          DOOR_X.forEach(function (d, i) {
            var g = x0 + d + 7, e = i < 3 ? x0 + DOOR_X[i + 1] - 1 : (x0 === c.x2 ? xe - 12 : x0 + 80 - 1);
            if (o.bay === 2) { var h = ((e - g) >> 1); P.paint(g, T + 3, h - 1, 5, WIN); P.paint(g + h, T + 3, e - g - h, 5, WIN); }
            else P.paint(g + 1, T + 3, e - g - 2, 5, WIN);
          });
        });
        o.stripes(c);
        DOOR_X.forEach(function (d) {
          [c.x2, c.x1].forEach(function (x0) {
            var x = x0 + d;
            P.paint(x, T + 2, 6, 11, o.door); P.paint(x + 1, T + 3, 1, 5, WIN); P.paint(x + 4, T + 3, 1, 5, WIN);
            if (o.doorEdge) { P.paint(x, T + 2, 1, 11, o.doorEdge); P.paint(x + 5, T + 2, 1, 11, o.doorEdge); }
          });
        });
        P.paint(xe - 11, T + 2, 4, 11, o.door); P.paint(xe - 10, T + 3, 2, 5, WIN);   // narrow cab door
        if (o.doorEdge) { P.paint(xe - 11, T + 2, 1, 11, o.doorEdge); P.paint(xe - 8, T + 2, 1, 11, o.doorEdge); }
        P.paint(c.x1, B, xe - c.x1, 1, o.skirt);
        o.cab(c);
        [c.x2 + 12, xe - 12, c.x1 + 12, hx - 12].forEach(function (x) { bogie(P, x, B, WHL, GR); });
        panto(P, c.x1 + 40, c.T1, '#3a3f4a');
      }
    });
  }

  // Fukuoka Subway 1000N: warm unpainted stainless, white over blue stripes low on the sides that sweep up into a
  // blue patch on the flat cab end; refurbished cab glass.
  // Photos: https://commons.wikimedia.org/wiki/File:Fukuoka-Series1000_Side.jpg (side)
  //         https://commons.wikimedia.org/wiki/File:Fukuoka_City_Subway_Airport_Line_1000_Series_EMU.jpg (front)
  V['Fukuoka Subway 1000N series'] = {
    kind: 'train', colors: { primary: '#1d5fb4', secondary: '#b9b3a8' },
    draw: function () {
      var BL = '#1d5fb4', WH = '#f1f3f5';
      return kukoTrain({
        lead: 20.5, body: '#b9b3a8', roof: '#9a958b', skirt: '#6f6b64', door: '#aaa498', bay: 1,
        nose: { len: 2, top: [[0, 1.5], [1, 0.6], [2, 0]], bot: [[0, 13], [1, 13]] },
        stripes: function (c) {
          var P = c.P, T = c.T2, w = c.xe - c.x1;
          P.paint(c.x1, T + 9, w, 1, WH); P.paint(c.x1, T + 10, w, 2, BL);
          P.paint(c.xe - 14, T + 9, 14, 1, WH); P.paint(c.xe - 12, T + 10, 12, 3, BL);   // sweep up onto the cab end
        },
        cab: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
          P.paint(xe - 4, T + 2, 4, 6, '#1b2236');          // cab glass
          P.paint(xe - 2, B - 4, 2, 1, '#ffe9a8');          // headlight low on the end
        }
      });
    }
  };

  // Fukuoka Subway 2000N: cooler silver stainless, thin blue line at the roof edge, blue-white-blue stripes low down,
  // rounded front with big blue lower panel over a silver-white bumper, headlight pair in the blue.
  // Photos: https://commons.wikimedia.org/wiki/File:2000N%E7%B3%BB.jpg
  //         https://commons.wikimedia.org/wiki/File:Fukuoka-SeriesN2000_22.jpg
  V['Fukuoka Subway 2000N series'] = {
    kind: 'train', colors: { primary: '#1d5fb4', secondary: '#c2c6cb' },
    draw: function () {
      var BL = '#1d5fb4', WH = '#f1f3f5';
      return kukoTrain({
        lead: 20.5, body: '#c2c6cb', roof: '#a8adb5', skirt: '#7a808a', door: '#b4b9c1', bay: 2, doorEdge: '#9aa0a8',
        nose: { len: 6, top: [[0, 4], [1, 2.6], [2, 1.7], [4, 0.7], [6, 0]], bot: [[0, 12], [2, 13]] },
        stripes: function (c) {
          var P = c.P, T = c.T2, w = c.xe - c.x1;
          P.paint(c.x1, T + 1, w, 1, BL);                                               // roof-edge line
          P.paint(c.x1, T + 9, w, 1, BL); P.paint(c.x1, T + 10, w, 1, WH); P.paint(c.x1, T + 11, w, 2, BL);
          P.paint(c.xe - 14, T + 9, 14, 1, WH); P.paint(c.xe - 13, T + 10, 13, 3, BL);
        },
        cab: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
          P.paint(xe - 5, T + 2, 5, 6, '#1b2236');
          P.paint(xe - 4, T + 11, 2, 1, '#ffe9a8');          // headlights in the blue panel
          P.paint(xe - 6, B - 1, 6, 1, '#d8dce2');           // silver-white bumper
        }
      });
    }
  };

  // Fukuoka Subway 4000 (2024): not stainless-look but white-silver body with a wide light-blue band wrapping the
  // windows, deeper blue roof edge, and a blue cab front (blue top and lower panel round a big black glass front)
  // over a pale bumper.
  // Photos: https://commons.wikimedia.org/wiki/File:Fukuchika_4000kei_meinohama.jpg
  //         https://commons.wikimedia.org/wiki/File:Fukuoka_City_Subway_Series_4000_at_Meinohama_Station_(20241027_Opening_Day).jpg
  V['Fukuoka Subway 4000 series'] = {
    kind: 'train', colors: { primary: '#2a6fd6', secondary: '#7bb6ee' },
    draw: function () {
      var BL = '#2a6fd6', LB = '#7bb6ee';
      return kukoTrain({
        lead: 20.435, body: '#e6e8eb', roof: BL, roof2: BL, skirt: '#8e949c', door: '#d3d7dc', bay: 1, glass: '#2b3445',
        nose: { len: 5, top: [[0, 3], [1, 1.8], [3, 0.7], [5, 0]], bot: [[0, 12], [3, 13]] },
        stripes: function (c) {
          var P = c.P, T = c.T2, w = c.xe - c.x1;
          P.paint(c.x1, T + 2, w, 1, LB); P.paint(c.x1, T + 8, w, 4, LB);               // light-blue band round the windows
          P.paint(c.xe - 5, T, 5, 12, BL);                                              // blue cab front
        },
        cab: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
          P.paint(xe - 4, T + 2, 4, 6, '#10151f');            // big black glass
          P.paint(xe - 3, T + 9, 2, 1, '#ffffff');            // LED lamp
          P.paint(xe - 5, B - 1, 5, 1, '#c9ccd2');            // pale bumper
        }
      });
    }
  };

  // JR Kyushu 303: grey-green stainless body, red door panels and red cab end (red roof cap, red skirt/bumper)
  // wrapping a black glass front, two windows per door bay.
  // Photos: https://commons.wikimedia.org/wiki/File:Series303-Chikuhi-Line.jpg
  //         https://commons.wikimedia.org/wiki/File:JR_Kyushu_-_303%E7%B3%BB.jpg
  V['JR Kyushu 303 series'] = {
    kind: 'train', colors: { primary: '#d0202a', secondary: '#8f9c96' },
    draw: function () {
      var RD = '#d0202a';
      return kukoTrain({
        lead: 20.25, body: '#8f9c96', roof: '#7a8680', skirt: '#5d605d', door: RD, bay: 2, glass: '#1f2633',
        nose: { len: 4, top: [[0, 3], [1, 1.5], [2, 0.8], [4, 0]], bot: [[0, 12], [1, 13]] },
        stripes: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
          P.paint(xe - 6, T, 6, 14, RD);                    // red cab end
          P.paint(xe - 8, T, 8, 1, RD);                      // red roof cap
          P.paint(xe - 6, B - 1, 6, 2, '#a8161f');           // darker red bumper
        },
        cab: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
          P.paint(xe - 4, T + 2, 4, 7, '#10151f');          // black glass front
          P.paint(xe - 2, T + 10, 2, 1, '#fff2c0');          // headlight
        }
      });
    }
  };

  // JR Kyushu 305: white painted body, tall dark window pairs, no stripe; black front with a white rim, black
  // bumper. Black "CT" logo mid-car.
  // Photos: https://commons.wikimedia.org/wiki/File:Series305-Chikuhi-Line.jpg
  //         https://commons.wikimedia.org/wiki/File:JR_Kyushu_305_series_W1.jpg
  V['JR Kyushu 305 series'] = {
    kind: 'train', colors: { primary: '#22252c', secondary: '#f2f3f2' },
    draw: function () {
      var BK = '#1c1f27';
      return kukoTrain({
        lead: 20.25, body: '#f2f3f2', roof: '#c9ccd1', skirt: '#3a3d45', door: '#e6e8ea', bay: 2, glass: '#2b3140', doorEdge: '#cfd2d6',
        nose: { len: 5, top: [[0, 2.5], [1, 1.5], [2, 0.8], [5, 0]], bot: [[0, 12], [2, 13]] },
        stripes: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
          P.paint(c.x2 + 30, T + 9, 4, 2, BK); P.paint(c.x1 + 30, T + 9, 4, 2, BK);   // CT logo
          P.paint(xe - 4, T + 1, 4, 13, BK);                                          // black front
          P.paint(xe - 6, B - 1, 6, 2, BK);                                           // black bumper
        },
        cab: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
          P.paint(xe - 3, T + 2, 3, 6, '#0d0f14');
          P.paint(xe - 2, B - 4, 2, 1, '#fff2c0');          // headlight
        }
      });
    }
  };

  // JR Kyushu 103-1500 in Kuko through service (c. 2005, JR Kyushu grey-and-red scheme): silver-grey body with red
  // door panels, flat red cab end with two dark windows and a through door, red bumper. One wide window per bay.
  // Photos: https://commons.wikimedia.org/wiki/File:JRK_Series103-1500_E17.jpg
  //         https://commons.wikimedia.org/wiki/File:Chikuhiline-hakatabay-20051226.jpg (dated 2005)
  V['JR Kyushu 103-1500 series'] = {
    kind: 'train', colors: { primary: '#d0202a', secondary: '#aaa9a4' },
    draw: function () {
      var RD = '#d0202a';
      return kukoTrain({
        lead: 20, body: '#aaa9a4', roof: '#8a8984', skirt: '#4d4b47', door: RD, bay: 1, glass: '#3b3a34',
        nose: { len: 1, top: [[0, 1], [1, 0]], bot: [[0, 13]] },
        stripes: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
          P.paint(xe - 5, T, 5, 14, RD);                    // flat red cab end
          P.paint(xe - 6, B - 1, 6, 2, '#a8161f');
        },
        cab: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
          P.paint(xe - 4, T + 2, 4, 5, '#1b2236');
          P.paint(xe - 2, B - 4, 2, 1, '#ffe9a8');
        }
      });
    }
  };

  /* ---------- Nishitetsu EMUs (Kaizuka and Dazaifu lines), 1500 V DC overhead ---------- */
  // Shared builder: lead car + full second car, same-height cars, equally spaced double-leaf doors, window band,
  // livery supplied as callbacks. o.second / o.lead m; o.fill, o.roof, o.skirt, o.door colours; o.doors per car;
  // o.cab px reserved for the cab at the lead's front; o.bands(c) paints livery bands, o.front(c) the cab end,
  // o.pantos(c) lists pantograph x positions (roof of the second car, then lead car).
  var NW = '#262c38', NGR = '#5d6470', NWH = '#2a2d36', NPAN = '#3a3f4a', NLAMP = '#ffd98a';
  var NOSE_FLAT = { len: 2, top: [[0, 1], [1, 0.4], [2, 0]], bot: [[0, 13], [1, 13]] };
  function nishi(o) {
    return twoCar({
      second: o.second, lead: o.lead, gap: NGR, overhead: true,
      hc: { h: 14, fill: o.fill }, lc: { h: 14, fill: o.fill, nose: o.nose },
      paint: function (c) {
        var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl, cab = o.cab || 9;
        P.paint(c.x1, T, xe - c.x1, 1, o.roof || o.fill);
        P.paint(c.x1, B - 1, xe - c.x1, 2, o.skirt);
        windows(P, c.x1 + 1, hx - 1, T + 3, 4, 5, 6, NW);
        windows(P, c.x2 + 1, xe - cab, T + 3, 4, 5, 6, NW);
        [[c.x1, c.hl], [c.x2, c.ll - cab + 2]].forEach(function (cr) {   // doors at the centres of equal bays
          for (var i = 0; i < o.doors; i++) {
            var x = cr[0] + Math.round(cr[1] * (i + 0.5) / o.doors) - 3;
            P.paint(x, T + 2, 6, 10, o.door); P.paint(x + 1, T + 3, 1, 4, NW); P.paint(x + 4, T + 3, 1, 4, NW);
          }
        });
        if (o.bands) o.bands(c);
        P.paint(xe - cab + 1, T + 3, 4, 4, NW);                          // cab side window
        if (o.front) o.front(c);
        [c.x2 + 12, xe - 12, c.x1 + 12, hx - 12].forEach(function (x) { bogie(P, x, B, NWH, NGR); });
        o.pantos(c).forEach(function (x) { panto(P, x, c.T1, NPAN); });
      }
    });
  }

  // 600 series (2nd gen, 1962-72): the Kaizuka Line's old workhorse. Oxide-yellow body, bon-red band under the windows,
  // flat two-window non-through cab end, 3 doors per car, pantograph near the cab. (Special ice-green / maroon-beige
  // retro wraps exist; the line colour is drawn.)
  // Refs: https://commons.wikimedia.org/wiki/File:Train_of_Nishitetsu_Kaizuka_Line_near_Wajiro_Station.jpg
  //       https://ja.wikipedia.org/wiki/西鉄貝塚線
  V['Nishitetsu 600 series'] = {
    kind: 'train', colors: { primary: '#d8332f', secondary: '#e8c777' },
    draw: function () {
      var YL = '#e8c777', RD = '#d8332f';
      return nishi({
        second: 19, lead: 19, fill: YL, roof: '#c7a95f', skirt: '#8e949c', door: '#a98334', doors: 3, nose: NOSE_FLAT,
        bands: function (c) { c.P.paint(c.x1, c.T2 + 8, c.xe - c.x1, 2, RD); },
        front: function (c) {
          var P = c.P, T = c.T2, xe = c.xe;
          P.paint(xe - 2, T + 2, 2, 5, NW); P.paint(xe - 1, T + 9, 1, 1, NLAMP);
        },
        pantos: function (c) { return [c.x1 + 20, c.xe - 26]; }
      });
    }
  };

  // ======================================================================================================
  // Fukuoka round 2 (fk2): Fukuoka Subway 3000 / 3000A, Nishitetsu 7000, and the REPLACEMENT Nishitetsu 7050.
  // Paste this whole block where the old "7050 series" block was (delete that old block: its comment starting
  // "// 7050 series (a 2000 minor change ..." through the end of V['Nishitetsu 7050 series']). Everything here is
  // lazy (draw() runs on first use), so ordering against the other metros code does not matter.
  // Layouts (door/window/band columns) were measured on side panels rectified from the photos named in each
  // comment: the panel is cut at the car's two vertical joints/corners and straightened with s = A(1/h0 - 1/h(x)).
  // ======================================================================================================

  // Shared builder for the four sets. o.sm / o.lm: second/lead car metres, o.h body rows, o.body fill, o.nose,
  // o.lay: lead-car layout {win:[[x,w],..], door:[x,..], dw, cab:[x,w] (narrow cab-side door) or cabwin:[x,w]};
  // the second car uses the same layout mirrored about its own length (both cars are the same body, joint ends
  // face each other). o.paint(c, x0, len, T, B, mirrored) paints livery per car; o.front(c) the cab end.
  var fk2_WIN = '#46586d', fk2_GR = '#5d6470', fk2_WHL = '#2a2d36', fk2_PAN = '#3a3f4a';
  function fk2_mir(lay, len) {   // mirror a layout about a car of `len` px
    var r = { dw: lay.dw, door: [], win: [] };
    lay.door.forEach(function (x) { r.door.push(len - x - lay.dw); });
    lay.win.forEach(function (w) { r.win.push([len - w[0] - w[1], w[1]]); });
    if (lay.cab) r.cab = [len - lay.cab[0] - lay.cab[1], lay.cab[1]];
    if (lay.cabwin) r.cabwin = [len - lay.cabwin[0] - lay.cabwin[1], lay.cabwin[1]];
    return r;
  }
  function fk2_train(o) {
    var hl = Math.round(o.sm * 4), ll = Math.round(o.lm * 4);
    return twoCar({
      second: o.sm, lead: o.lm, gap: fk2_GR, overhead: true,
      hc: { h: o.h, fill: o.body }, lc: { h: o.h, fill: o.body, nose: o.nose },
      paint: function (c) {
        var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl;
        var cars = [[c.x1, hl, fk2_mir(o.lay, hl), true], [c.x2, ll, o.lay, false]];
        P.paint(c.x1, T, xe - c.x1, 1, o.roof);
        cars.forEach(function (k) {
          var x0 = k[0], lay = k[2];
          o.livery(c, x0, k[1], k[3]);                                  // body bands first; doors/windows over them
          lay.win.forEach(function (w) { P.paint(x0 + w[0], T + o.wy, w[1], o.wh, o.glass || fk2_WIN); });
          lay.door.forEach(function (x) {
            P.paint(x0 + x, T + 2 - (o.doorUp || 0), lay.dw, B - T - 2 + (o.doorUp || 0), o.door);
            P.paint(x0 + x + 1, T + o.wy, 1, o.wh, o.glass || fk2_WIN); P.paint(x0 + x + lay.dw - 2, T + o.wy, 1, o.wh, o.glass || fk2_WIN);
          });
          if (lay.cab) {   // narrow cab-side door with its own small window
            P.paint(x0 + lay.cab[0], T + 2, lay.cab[1], B - T - 2, o.door);
            P.paint(x0 + lay.cab[0] + 1, T + o.wy, lay.cab[1] - 2, o.wh, o.glass || fk2_WIN);
          }
          if (lay.cabwin) P.paint(x0 + lay.cabwin[0], T + o.wy, lay.cabwin[1], o.wh, o.glass || fk2_WIN);
        });
        P.paint(c.x1, B, xe - c.x1, 1, o.skirt);
        if (o.after) o.after(c, cars);
        o.front(c);
        [c.x2 + o.bg[0], xe - o.bg[1], c.x1 + o.bg[1], hx - o.bg[0]].forEach(function (x) { bogie(P, x, B, fk2_WHL, fk2_GR, o.bgw); });
        o.pantos(c).forEach(function (x) { panto(P, x, c.T1, fk2_PAN); });
      }
    });
  }

  // ---- Fukuoka Subway 3000 / 3000A (Nanakuma line, linear-motor, 4 cars, 3 door pairs per side, 16.5 m intermediate
  // / 16.75 m cab cars, 3.145 m tall). Same body for both; 3000 (2005) has the dark-green window band, 3000A (2021-22
  // batch) a sky-blue one. Both: silver-white lower body, lime roof-edge stripe that wraps round the cab front.
  // Door/window columns from the rectified lead car of the 3000A photo (cars are identical in the 3000 photo):
  // doors at 9/30/51 px (5.25 m pitch), windows 2-5, 17-25, 38-46, cab-side 60-61.
  var fk2_S_LAY = { dw: 5, door: [9, 30, 51], win: [[2, 4], [17, 9], [38, 9]], cabwin: [60, 2] };
  var fk2_S_NOSE = { len: 5, top: [[0, 3.2], [1, 2.2], [2, 1.5], [3, 0.9], [5, 0]], bot: [[0, 8], [3, 9]] };
  function fk2_subway(o) {
    return fk2_train({
      sm: 16.5, lm: 16.75, h: 10, body: o.low, roof: '#b9bec6', skirt: '#6a7282', door: o.low, glass: '#2b3a4a',
      wy: 2, wh: 4, bg: [11, 12], bgw: 8,
      nose: fk2_S_NOSE, lay: fk2_S_LAY,
      livery: function (c, x0, len) {
        var P = c.P, T = c.T2;
        P.paint(x0, T + 1, len, 1, o.lime);                          // lime roof-edge stripe
        P.paint(x0, T + 2, len, 4, o.up);                            // window band
        P.paint(x0, T + 8, len, 1, o.line);                          // light-blue line low on the body
      },
      after: function (c, cars) {   // sliding door edges in the band colour so the leaves read as pairs
        var P = c.P, T = c.T2;
        cars.forEach(function (k) { k[2].door.forEach(function (x) {
          P.paint(k[0] + x, T + 2, 1, 4, o.up); P.paint(k[0] + x + 4, T + 2, 1, 4, o.up);
          P.paint(k[0] + x + 2, T + 2, 1, 7, o.seam);
        }); });
      },
      front: function (c) {
        var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
        P.paint(xe - 4, T + 1, 2, 8, o.lime);                        // lime A-pillar wrap
        P.paint(xe - 2, T + 2, 2, 5, '#1b2434');                     // windscreen
        P.paint(xe - 2, T + 7, 2, 1, o.lime);
        P.paint(xe - 1, T + 5, 1, 1, '#ffe9a8');                     // headlight
        P.paint(xe - 3, T + 8, 3, 1, o.chin);                        // front lower band
      },
      pantos: function (c) { return [c.x2 + 54]; }
    });
  }
  // Photos (traced): https://commons.wikimedia.org/wiki/File:Fukuoka_City_Subway_3000A_Series_at_Hashimoto_Depot.jpg
  //   (SuFlyer, CC0, 4 Jan 2023: full train, lead car rectified; used for the layout and the 3000A livery) and
  //   https://commons.wikimedia.org/wiki/File:Fukuokasubway-3000.jpg (Rsa, CC BY-SA 3.0, 13 Aug 2009; 3000 livery).
  V['Fukuoka Subway 3000 series'] = {
    kind: 'train', colors: { primary: '#5a8570', secondary: '#dcdacb' },
    draw: function () {
      return fk2_subway({ low: '#dcdacb', up: '#5a8570', lime: '#a8cf2a', line: '#9cc3d9', seam: '#9a9a90', chin: '#dcdacb' });
    }
  };
  V['Fukuoka Subway 3000A series'] = {
    kind: 'train', colors: { primary: '#4aa3d8', secondary: '#c4cad3' },
    draw: function () {
      return fk2_subway({ low: '#c4cad3', up: '#4aa3d8', lime: '#a8cf2a', line: '#6fa8d0', seam: '#8a9096', chin: '#6fa8d0' });
    }
  };

  // ---- Nishitetsu 7000 series (2001, Kawasaki; 2-car 1M1T, 19.5 m cars, 4 door pairs per side). Ice-green body with a
  // bon-red band that is cut at every door, through-type cab with a narrow cab-side door, two crossed pantographs on
  // the motor car. Measured on the lead car of 7106F rectified from
  // https://commons.wikimedia.org/wiki/File:%E8%A5%BF%E6%97%A5%E6%9C%AC%E9%89%84%E9%81%937000%E5%BD%A27106F.jpg
  // (ぬさく, CC0, 25 Mar 2025). Doors at 10/28/46/64 (4.5 m pitch), one window per bay, cab door at 73.
  var fk2_7_LAY = { dw: 5, door: [10, 28, 46, 64], win: [[2, 5], [19, 6], [37, 6], [55, 6]], cab: [73, 3] };
  var fk2_NOSE = { len: 3, top: [[0, 2], [1, 1], [2, 0.4], [3, 0]], bot: [[0, 13], [1, 13]] };
  function fk2_nishi(o) {
    return fk2_train({
      sm: 19.5, lm: 19.5, h: 14, body: o.body, roof: o.roof, skirt: o.skirt, door: o.door, glass: fk2_WIN,
      wy: 3, wh: 6, bg: [12, 12], bgw: 10, nose: fk2_NOSE, lay: o.lay,
      livery: function (c, x0, len, mir) {
        var P = c.P, T = c.T2, segs = o.band(len), RD = o.red;
        (mir ? segs.map(function (s) { return [len - s[1], len - s[0]]; }) : segs).forEach(function (s) {
          P.paint(x0 + s[0], T + 9, s[1] - s[0], 2, RD);
        });
        P.paint(x0, T + 12, len, 1, o.skirt);
        if (o.logo) { var lx = mir ? len - o.logo - 2 : o.logo; P.paint(x0 + lx, T + 9, 2, 2, '#2a55a8'); }
      },
      after: function (c) { var P = c.P, T = c.T2; P.paint(c.x2 + 76, T + 9, 2, 2, o.red); },   // band runs on to the front
      front: function (c) {
        var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
        P.paint(xe - 2, T + 2, 2, 6, '#1d2430');                    // dark upper front panel / windscreen edge
        P.paint(xe - 1, T + 9, 1, 1, '#ffd98a');                    // headlight
        P.paint(xe - 5, B - 1, 5, 2, o.chin);                       // grey front skirt (scoop)
      },
      pantos: function (c) { return [c.x2 + 28, c.x2 + 66]; }
    });
  }
  V['Nishitetsu 7000 series'] = {
    kind: 'train', colors: { primary: '#d0202c', secondary: '#9fd4c4' },
    draw: function () {
      return fk2_nishi({
        body: '#9fd4c4', roof: '#a6a9ae', skirt: '#7b8189', door: '#8fc4b3', red: '#d0202c', chin: '#b2b6bc', logo: 39,
        lay: fk2_7_LAY,
        // red band segments from the left of each car; gaps at the doors (4 doors) and the Nishitetsu logo
        band: function (len) { return [[0, 10], [16, 28], [34, 38], [42, 46], [52, 64], [69, 76]]; }
      });
    }
  };

  // ---- Nishitetsu 7050 series (2003, Kawasaki; 7000 minor change: 3 door pairs per side, two windows per bay, 19.5 m cars,
  // 2 cars, one-man cab). Since 27 Feb 2026 (7151F first) on the Kaizuka Line in OXIDE YELLOW with the bon-red band (to match
  // the 600 series); drawn in that livery from 7152F, photographed 3 Oct 2026. Doors at 11/37/62 (6.4 m pitch), window pairs
  // 20-25/27-32 and 45-50/53-58, single window 2-7 by the joint, narrow cab door at 72. Band cut at each door and logo.
  // Photo (rectified lead car): https://commons.wikimedia.org/wiki/File:%E8%A5%BF%E9%89%847050%E5%BD%A27152F.jpg
  // (ぬさく, CC BY 4.0, 2026-10-03).
  V['Nishitetsu 7050 series'] = {
    kind: 'train', colors: { primary: '#c4122c', secondary: '#e2b96f' },
    draw: function () {
      return fk2_nishi({
        body: '#e2b96f', roof: '#b8bcc3', skirt: '#8e949c', door: '#d4a85e', red: '#c4122c', chin: '#9ea2a8', logo: 50,
        lay: { dw: 5, door: [11, 37, 62], win: [[2, 6], [20, 6], [27, 6], [45, 6], [53, 6]], cab: [72, 3] },
        band: function (len) { return [[0, 11], [16, 37], [42, 48], [54, 62], [67, 76]]; }
      });
    }
  };

  // 313 series (1952; to the Miyajidake/Kaizuka line 1977, last run 24 Jan 2015): 18 m, 3 doors after the 1984
  // rebuild, rounded two-window non-through cab, oxide yellow with a bon-red band; pantograph at the Fukuoka end.
  // Refs: https://ja.wikipedia.org/wiki/西鉄313形電車   https://ja.wikipedia.org/wiki/西鉄貝塚線
  V['Nishitetsu 313 series'] = {
    kind: 'train', colors: { primary: '#d8332f', secondary: '#e8c777' },
    draw: function () {
      var YL = '#e8c777', RD = '#d8332f';
      return nishi({
        second: 18, lead: 18, fill: YL, roof: '#a9a28c', skirt: '#6f7680', door: '#a98334', doors: 3,
        nose: { len: 3, top: [[0, 2], [1, 0.8], [2, 0.3], [3, 0]], bot: [[0, 12], [1, 13]] },
        bands: function (c) { c.P.paint(c.x1, c.T2 + 8, c.xe - c.x1, 2, RD); },
        front: function (c) {
          var P = c.P, T = c.T2, xe = c.xe;
          P.paint(xe - 3, T + 2, 3, 5, NW); P.paint(xe - 1, T + 9, 1, 1, NLAMP);
        },
        pantos: function (c) { return [c.x1 + 18, c.xe - 24]; }
      });
    }
  };

  // 5000 series (1975-91): ice-green steel body, red band at the sill, flat through-type cab with a big window on the
  // driver's side, 3 doors per car. Ref: https://commons.wikimedia.org/wiki/File:Express_train_for_Dazaifu_Station_at_Nishitetsu-Fukuoka_(Tenjin)_Station.jpg
  //      https://ja.wikipedia.org/wiki/西鉄5000形電車
  var ICE = '#98cdbd', ICED = '#80b8a8', NRD = '#d0202c';
  V['Nishitetsu 5000 series'] = {
    kind: 'train', colors: { primary: '#d0202c', secondary: '#98cdbd' },
    draw: function () {
      return nishi({
        second: 19.5, lead: 19.5, fill: ICE, roof: '#a6a9ae', skirt: '#7b8189', door: '#5f9c8b', doors: 3, nose: NOSE_FLAT,
        bands: function (c) { c.P.paint(c.x1, c.T2 + 8, c.xe - c.x1, 2, NRD); },
        front: function (c) {
          var P = c.P, T = c.T2, xe = c.xe;
          P.paint(xe - 2, T + 2, 2, 5, NW); P.paint(xe - 1, T + 9, 1, 1, NLAMP);
        },
        pantos: function (c) { return [c.x1 + 28, c.xe - 28]; }
      });
    }
  };

  // 6000 series (1993-95): 5000-series face and colours, but 4 doors per car, a thicker red band and a grey skirt.
  // Ref: https://commons.wikimedia.org/wiki/File:Nishitetsu_Series6000-6002.jpg   https://ja.wikipedia.org/wiki/西鉄6000形電車
  V['Nishitetsu 6000 series'] = {
    kind: 'train', colors: { primary: '#d0202c', secondary: '#98cdbd' },
    draw: function () {
      return nishi({
        second: 19.5, lead: 19.5, fill: ICE, roof: '#a6a9ae', skirt: '#7b8189', door: '#5f9c8b', doors: 4, nose: NOSE_FLAT,
        bands: function (c) { c.P.paint(c.x1, c.T2 + 8, c.xe - c.x1, 3, NRD); },
        front: function (c) {
          var P = c.P, T = c.T2, xe = c.xe;
          P.paint(xe - 2, T + 2, 2, 5, NW); P.paint(xe - 2, c.B2 - 2, 2, 2, '#9aa0a8'); P.paint(xe - 1, T + 9, 1, 1, NLAMP);
        },
        pantos: function (c) { return [c.x1 + 28, c.xe - 28]; }
      });
    }
  };

  // 3000 series (2006, first stainless Nishitetsu EMU): bare stainless, blue upper band, blue/yellow/red stripes under
  // the windows, rounded through-type face, 3 doors per car.
  // Ref: https://ja.wikipedia.org/wiki/西鉄3000形電車
  var SS = '#c8ccd2', SSD = '#aeb3ba', NBL = '#1f4ea0', NYL = '#f2c230';
  V['Nishitetsu 3000 series'] = {
    kind: 'train', colors: { primary: '#1f4ea0', secondary: '#c8ccd2' },
    draw: function () {
      return nishi({
        second: 19.5, lead: 19.5, fill: SS, roof: '#8e949c', skirt: '#7b8189', door: '#858c96', doors: 3,
        nose: { len: 4, top: [[0, 3], [1, 1.8], [2, 0.8], [3, 0.2], [4, 0]], bot: [[0, 12], [1, 13]] },
        bands: function (c) {
          var P = c.P, T = c.T2, w = c.xe - c.x1;
          P.paint(c.x1, T + 1, w, 1, NBL); P.paint(c.x1, T + 8, w, 1, NBL); P.paint(c.x1, T + 9, w, 1, NYL); P.paint(c.x1, T + 10, w, 1, NRD);
        },
        front: function (c) {
          var P = c.P, T = c.T2, xe = c.xe;
          P.paint(xe - 3, T + 2, 3, 5, NW); P.paint(xe - 3, T + 8, 3, 3, NBL); P.paint(xe - 1, T + 11, 1, 1, NLAMP);
        },
        pantos: function (c) { return [c.x1 + 28, c.xe - 28]; }
      });
    }
  };

  // 9000 series (2017): stainless body with a royal-red roof edge and a wide red band under the windows, wrap-round
  // panoramic through-type face, red lower front, 3 doors per car.
  // Ref: https://commons.wikimedia.org/wiki/File:Nishitetsu_Series9000-9007.jpg   https://ja.wikipedia.org/wiki/西鉄9000形電車
  V['Nishitetsu 9000 series'] = {
    kind: 'train', colors: { primary: '#b1122f', secondary: '#c8ccd2' },
    draw: function () {
      var RY = '#b1122f';
      return nishi({
        second: 19.5, lead: 19.5, fill: SS, roof: '#8e949c', skirt: '#7b8189', door: '#858c96', doors: 3,
        nose: { len: 4, top: [[0, 3], [1, 1.8], [2, 0.8], [3, 0.2], [4, 0]], bot: [[0, 12], [1, 13]] },
        bands: function (c) {
          var P = c.P, T = c.T2, w = c.xe - c.x1;
          P.paint(c.x1, T + 1, w, 1, RY); P.paint(c.x1, T + 8, w, 3, RY);
        },
        front: function (c) {
          var P = c.P, T = c.T2, xe = c.xe;
          P.paint(xe - 3, T + 2, 3, 5, NW); P.paint(xe - 4, T + 1, 4, 1, RY); P.paint(xe - 3, T + 7, 3, 4, RY); P.paint(xe - 1, T + 11, 1, 1, NLAMP);
        },
        pantos: function (c) { return [c.x1 + 28, c.xe - 28]; }
      });
    }
  };

  // 8000 series "Tabito" (set 8051, Mar 2014 - Sep 2017; 1989 Kawasaki limited-express set): sloped non-through face,
  // only 2 doors per car. The Tabito wrap was a pale-pink hemp-leaf pattern with Dazaifu scenes; drawn as flat pale pink
  // with cream hemp-leaf diamonds, a rose belt band and a cream scenery panel (no artwork).
  // Ref: https://ja.wikipedia.org/wiki/西鉄8000形電車   https://en.wikipedia.org/wiki/Nishitetsu_8000_series
  V['Nishitetsu 8000 series Tabito'] = {
    kind: 'train', colors: { primary: '#f0c4c2', secondary: '#e8938f' },
    draw: function () {
      var PK = '#f0c4c2', PKD = '#e8938f', CR = '#f6ebdc';
      return nishi({
        second: 19.5, lead: 19.7, fill: PK, roof: '#a6a9ae', skirt: '#7b8189', door: '#cf8782', doors: 2, cab: 10,
        nose: { len: 6, top: [[0, 4], [1, 2.6], [2, 1.4], [3, 0.7], [4, 0.3], [6, 0]], bot: [[0, 11], [1, 12], [3, 13]] },
        bands: function (c) {
          var P = c.P, T = c.T2, w = c.xe - c.x1;
          P.paint(c.x1, T + 8, w, 2, PKD);
          for (var x = c.x1 + 2; x < c.xe - 6; x += 8) { P.paint(x, T + 1, 3, 1, CR); P.paint(x + 1, T + 10, 3, 1, CR); P.paint(x + 4, T + 7, 2, 1, CR); }
        },
        front: function (c) {
          var P = c.P, T = c.T2, xe = c.xe;
          P.paint(xe - 4, T + 3, 4, 4, NW); P.paint(xe - 1, T + 9, 1, 1, NLAMP);
        },
        pantos: function (c) { return [c.x1 + 30]; }
      });
    }
  };

  // 3000 series "Tabito" (from Sep 2017, 5-car 3010F): the 3000 with a scroll-painting wrap of Dazaifu, drawn as a flat
  // apricot-peach body with cream hemp-leaf diamonds, a gold lower band and a vermilion-red cab door/front (no artwork).
  // Ref: https://commons.wikimedia.org/wiki/File:Nishitetsu_EMU_3010F_Tabito.jpg   https://ja.wikipedia.org/wiki/西鉄3000形電車
  V['Nishitetsu 3000 series Tabito'] = {
    kind: 'train', colors: { primary: '#f0b99a', secondary: '#d4a640' },
    draw: function () {
      var PE = '#f0b99a', CR = '#f4e8c6', GD = '#d4a640', VR = '#d8452c', NV = '#2b3350';
      return nishi({
        second: 19.5, lead: 19.5, fill: PE, roof: '#a6a9ae', skirt: '#7b8189', door: '#c07c58', doors: 3,
        nose: { len: 4, top: [[0, 3], [1, 1.8], [2, 0.8], [3, 0.2], [4, 0]], bot: [[0, 12], [1, 13]] },
        bands: function (c) {
          var P = c.P, T = c.T2, w = c.xe - c.x1;
          P.paint(c.x1, T + 8, w, 3, GD);
          for (var x = c.x1 + 3; x < c.xe - 8; x += 7) { P.paint(x, T + 1, 3, 1, CR); P.paint(x + 3, T + 7, 3, 1, CR); }
        },
        front: function (c) {
          var P = c.P, T = c.T2, xe = c.xe;
          P.paint(xe - 3, T + 2, 3, 5, NV); P.paint(xe - 3, T + 7, 3, 4, VR); P.paint(xe - 1, T + 11, 1, 1, NLAMP);
        },
        pantos: function (c) { return [c.x1 + 28, c.xe - 28]; }
      });
    }
  };

  // ---- NYC subway: adivnew ----
  // ---- NYC subway, A division (IRT): R62, R62A, R142, R142A, R188. 600 V DC third rail, no pantograph. ----
  // All five share the 51 ft 4 in (15.65 m = 63 px) car body of the IRT: three double-leaf door pairs per side
  // (left columns 4/25/47 px on both cars), a big rounded window between each pair,
  // a narrow end window, light-grey ribbed stainless, curved roof. Layout measured from rectified Commons photos
  // (see the proof sheets); per-type paint (stripes, tone, cab end) is passed in.
  function nyc_adivnew_train(o) {
    var WIN = '#262c38', GR = '#5d6470', WHL = '#2a2d36', SEAM = o.seam || '#6a7078', BLK = '#15171d';
    return twoCar({
      second: 15.65, lead: 15.65, gap: GR, overhead: false,
      hc: { h: 14, fill: o.body }, lc: { h: 14, fill: o.body, nose: o.nose },
      paint: function (c) {
        var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl;
        P.paint(c.x1, T, xe - c.x1, 1, o.roof);                                         // roof crown
        P.paint(c.x1, B - 1, xe - c.x1, 2, o.skirt);                                    // lower skirt
        function door(x) {                                                                 // x: left column of a 6 px pair
          P.paint(x, T + 2, 6, 11, o.door);
          P.paint(x + 2, T + 3, 1, 10, SEAM);                                             // centre meeting line
          P.paint(x + 1, T + 3, 1, 5, WIN); P.paint(x + 4, T + 3, 1, 5, WIN);             // tall door panes
          P.paint(x, T + 2, 1, 11, o.doorEdge); P.paint(x + 5, T + 2, 1, 11, o.doorEdge);
        }
        // both cars have the same side layout (measured from rectified side photos): door pairs at 4/25/47,
        // big rounded windows at 15/36, number plate + globe, narrow end window at 58
        [c.x1, c.x2].forEach(function (x0) {
          (o.lines || []).forEach(function (r) { P.paint(x0, T + r, 63, 1, o.lineCol); });   // pinstripes (doors paint over)
          [4, 25, 47].forEach(function (d) { door(x0 + d); });
          [15, 36].forEach(function (d) { P.paint(x0 + d, T + 3, 8, 5, WIN); });
          P.paint(x0 + 54, T + 3, 4, 1, BLK);                                              // car number plate
          if (o.plate) P.paint(x0 + 54, T + 4, 4, 1, o.plate);                             // coloured strip under it (R62 family)
          P.paint(x0 + 54, T + 6, 2, 2, o.globe || '#2f6fb7');                              // MTA globe
          P.paint(x0 + 58, T + 3, 3, 5, WIN);                                              // end / cab-side window
          if (o.bands) o.bands(P, x0, T);
        });
        P.paint(xe - 1, T + 2, 1, 7, WIN);                                                 // windscreen edge of the cab
        o.cab(c);
        [c.x2 + 9, xe - 10, c.x1 + 9, hx - 10].forEach(function (x) { bogie(P, x, B, WHL, GR); });
      }
    });
  }
  // R62 (Kawasaki, 1983-85; 1/3/4 lines in 2000-2026): dull, weathered stainless with two thin white pinstripes low on
  // the sides, black car-number plate over an orange strip, round-topped cab with a tall rounded roof corner.
  // Photo (traced): https://www.nycsubway.org/perl/show?140255 (car 1413, Brian Lee 2013; full side); also /perl/show?133140 (1303)
  V['NYC Subway R62'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#ee352e', secondary: '#a3a6ab' },
    draw: function () {
      return nyc_adivnew_train({
        body: '#8f9398', roof: '#767a81', skirt: '#646a72', door: '#858990', doorEdge: '#70757c',
        lines: [9, 11], lineCol: '#c9ccd0', plate: '#e8742a',
        nose: { len: 4, top: [[0, 5], [1, 2.8], [2, 1.4], [3, 0.5], [4, 0]], bot: [[0, 12], [1, 13]] },
        cab: function (c) { var P = c.P, B = c.B2, xe = c.xe; P.paint(xe - 1, B - 4, 1, 1, '#d2323a'); P.paint(xe - 1, B - 2, 1, 1, '#f4e6b0'); }
      });
    }
  };

  // R62A (Bombardier, 1984-87; 1/6/7/S): the same body in a slightly lighter stainless, same pinstripes; number plate
  // over a purple (7 line) strip and the purple route bullet at the cab-front edge. Rounded cab roof.
  // Photo (traced): https://www.nycsubway.org/perl/show?100093 (car 1983, Glenn L. Rowe 2009; cab car); also /perl/show?91071 (2082)
  V['NYC Subway R62A'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#b933ad', secondary: '#9a9da0' },
    draw: function () {
      return nyc_adivnew_train({
        body: '#9a9da0', roof: '#7e8289', skirt: '#646a72', door: '#8e9298', doorEdge: '#767b82',
        lines: [9, 11], lineCol: '#cdd0d3', plate: '#b933ad',
        nose: { len: 4, top: [[0, 5], [1, 2.8], [2, 1.4], [3, 0.5], [4, 0]], bot: [[0, 12], [1, 13]] },
        cab: function (c) { var P = c.P, T = c.T2, B = c.B2, xe = c.xe; P.paint(xe - 1, T + 4, 1, 3, '#b933ad'); P.paint(xe - 1, B - 4, 1, 1, '#d2323a'); P.paint(xe - 1, B - 2, 1, 1, '#f4e6b0'); }
      });
    }
  };

  // R142 (Bombardier, 2000-05; 2/5, a few on 4/6): bright smooth stainless, no pinstripes, two thin dark-maroon bars
  // low on the sides near the cab-end of each car, red lower cab corners, boxier cab roof corner.
  // Photo (traced): https://www.nycsubway.org/perl/show?131210 (car 6525, John Dooley 2011; full side); also /perl/show?83406-83408
  V['NYC Subway R142'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#00933c', secondary: '#b6bbc0' },
    draw: function () {
      return nyc_adivnew_train({
        body: '#b6bbc0', roof: '#9298a0', skirt: '#737981', door: '#a9aeb4', doorEdge: '#8b9097',
        bands: function (P, x0, T) { P.paint(x0 + 37, T + 9, 10, 1, '#7a2b32'); P.paint(x0 + 52, T + 9, 7, 1, '#7a2b32'); },
        nose: { len: 2, top: [[0, 2.5], [1, 1], [2, 0]], bot: [[0, 12], [1, 13]] },
        cab: function (c) { var P = c.P, B = c.B2, xe = c.xe; P.paint(xe - 2, B - 5, 2, 4, '#a3252f'); P.paint(xe - 1, B - 4, 1, 1, '#ffe9a8'); }
      });
    }
  };

  // R142A (Kawasaki, 2000-05; 4/6 and the 42nd St shuttle): the same shape, but the stripe is a grey-to-red gradient
  // piece (two per car side) instead of the plain maroon bar; slightly warmer stainless.
  // Photo (traced): https://www.nycsubway.org/perl/show?130875 (car 7507, John Dooley 2012); also /perl/show?128400 (7506/7507)
  V['NYC Subway R142A'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#00933c', secondary: '#b3b5b7' },
    draw: function () {
      return nyc_adivnew_train({
        body: '#b3b5b7', roof: '#8e9298', skirt: '#70757d', door: '#a5a8ab', doorEdge: '#898d92',
        bands: function (P, x0, T) {
          P.paint(x0 + 35, T + 9, 4, 2, '#d3c9c6'); P.paint(x0 + 39, T + 9, 5, 2, '#b5322f');
          P.paint(x0 + 50, T + 9, 4, 2, '#d3c9c6'); P.paint(x0 + 54, T + 9, 4, 2, '#b5322f');
        },
        nose: { len: 2, top: [[0, 2.5], [1, 1], [2, 0]], bot: [[0, 12], [1, 13]] },
        cab: function (c) { var P = c.P, B = c.B2, xe = c.xe; P.paint(xe - 2, B - 5, 2, 4, '#a3252f'); P.paint(xe - 1, B - 4, 1, 1, '#ffe9a8'); }
      });
    }
  };

  // R188 (Kawasaki, 7 line, 2013-; rebuilt R142A with CBTC): R142A body, but a single dark-red band near
  // the cab end of each car, warmer sand-coloured stainless, purple 7 bullet at the cab-front edge.
  // Photo (traced): https://www.nycsubway.org/perl/show?145636 (car 7812, J. Dooley 2015); also /perl/show?145630 (7819), 145638 (7815/7816)
  V['NYC Subway R188'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#b933ad', secondary: '#a9a7a3' },
    draw: function () {
      return nyc_adivnew_train({
        body: '#a9a7a3', roof: '#88868a', skirt: '#6c6e74', door: '#9d9b98', doorEdge: '#83827f',
        bands: function (P, x0, T) { P.paint(x0 + 47, T + 9, 11, 2, '#8a2a33'); },
        nose: { len: 2, top: [[0, 2.5], [1, 1], [2, 0]], bot: [[0, 12], [1, 13]] },
        cab: function (c) { var P = c.P, T = c.T2, B = c.B2, xe = c.xe; P.paint(xe - 2, B - 5, 2, 4, '#a3252f'); P.paint(xe - 1, B - 4, 1, 1, '#ffe9a8'); P.paint(xe - 1, T + 4, 1, 3, '#b933ad'); }
      });
    }
  };

  // ---- NYC subway: adivold ----
  // ---- NYC subway, A Division (IRT) cars retired 2001-2013: R26 R28 R29 R33 R33S R36 ----
  // 51 ft (15.54 m = 62 px) cars, third rail (600 V DC, no pantograph). Right-hand side view, cab at the right;
  // the second car is the married-pair partner turned the other way (cab at the far left). Feature columns are px
  // from a car's rear end, measured on the NYCT side-elevation datasheets (nycsubway.org) and checked against rectified
  // photos (see nyc-sprites-adivold-report.md).
  // o: body/door/seam/roof/roof2/skirt colours; doors [x0] (5 px wide: door, glass, seam, glass, door); wins [[x, w]]
  // windows from row o.wy (height o.wh); signs x (destination boards); cabwin x (two stacked panes at the cab end);
  // plate [x, row]; logo [x, size, row]; front(c) paints the cab end of the lead car.
  function nyc_adivold_train(o) {
    var GR = '#5d6470', WHL = '#2a2d36', WIN = '#262c38', BLK = '#22252c', WH = '#e8e6df';
    return twoCar({
      second: 15.54, lead: 15.54, gap: GR, overhead: false,
      hc: { h: 12, fill: o.body },
      lc: { h: 12, fill: o.body, nose: { len: 3, top: [[0, 1.5], [1, 0.8], [3, 0]], bot: [[0, 11], [1, 11]] } },
      paint: function (c) {
        var P = c.P, T = c.T2, B = c.B2, xe = c.xe, L = c.ll;
        [{ x0: c.x2, mir: false }, { x0: c.x1, mir: true }].forEach(function (car) {
          var X = function (a, w) { return car.mir ? car.x0 + L - a - w : car.x0 + a; };   // left column of a feature
          P.paint(car.x0, T, L, 1, o.roof2); P.paint(car.x0, T + 1, L, 1, o.roof);
          o.wins.forEach(function (w) { P.paint(X(w[0], w[1]), T + o.wy, w[1], o.wh, WIN); });
          if (o.signs !== undefined) { P.paint(X(o.signs, 2), T + 3, 2, 1, BLK); P.paint(X(o.signs, 2), T + 5, 2, 1, BLK); }
          o.doors.forEach(function (a) {
            P.paint(X(a, 5), T + 2, 5, 9, o.door);
            P.paint(X(a + 2, 1), T + 2, 1, 9, o.seam);
            P.paint(X(a + 1, 1), T + 3, 1, 3, WIN); P.paint(X(a + 3, 1), T + 3, 1, 3, WIN);
          });
          if (o.plate) { P.paint(X(o.plate[0], 3), T + o.plate[1], 3, 1, BLK); P.paint(X(o.plate[0] + 1, 1), T + o.plate[1], 1, 1, WH); }
          if (o.logo) {
            var g = o.logo, s = g[1];
            P.paint(X(g[0], s), T + g[2], s, s, WH);
            if (s > 2) { P.paint(X(g[0], 1), T + g[2], 1, 1, o.body); P.paint(X(g[0] + s - 1, 1), T + g[2], 1, 1, o.body);
                         P.paint(X(g[0], 1), T + g[2] + s - 1, 1, 1, o.body); P.paint(X(g[0] + s - 1, 1), T + g[2] + s - 1, 1, 1, o.body); }
            P.paint(X(g[0] + (s >> 1) - (s > 2 ? 0 : 0), s > 3 ? 2 : 1), T + g[2] + (s >> 1), s > 3 ? 2 : 1, 1, '#2a2d36');
          }
          P.paint(X(o.cabwin, 2), T + 3, 2, 2, WIN); P.paint(X(o.cabwin, 2), T + 6, 2, 2, WIN);
          P.paint(car.x0, B, L, 1, o.skirt);
          [car.x0 + 9, car.x0 + L - 10].forEach(function (x) { bogie(P, x, B, WHL, GR); });
        });
        // lead cab end: black destination band under the rounded roof end, headlight and marker light on the face
        P.paint(xe - 2, T + 1, 2, 2, BLK);
        P.paint(xe - 1, T + 3, 1, 4, WIN); P.paint(xe - 1, T + 7, 1, 1, '#f2e6b0'); P.paint(xe - 1, T + 9, 1, 1, '#d23b2e');
      }
    });
  }
  function nyc_adivold_redbird(o) {   // IRT "Redbird" (mineral red, silver roof, black skirt)
    o.roof = '#a9adb3'; o.roof2 = '#8e949c';
    o.seam = o.seam || '#561a12';
    return nyc_adivold_train(o);
  }

  // R26 (ACF 1959-60): NYCT datasheet R26 + https://commons.wikimedia.org/wiki/File:MTA_NYC_Subway_ACF_R26_cars_7774-7775.jpg
  // Three small windows, two windows + sign boards, round NYC Subway disc and number plate by the cab end (photo 7775, 2011).
  V['NYC Subway R26'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#a0382d', secondary: '#a9adb3' },
    draw: function () {
      return nyc_adivold_redbird({ body: '#a0382d', door: '#8a2f25', seam: '#5a1f19', skirt: '#2b2224',
        doors: [4, 26, 48], wins: [[14, 2], [17, 2], [20, 2], [36, 2], [39, 2]], wy: 3, wh: 4, signs: 42, logo: [57, 3, 4], plate: [56, 2], cabwin: 59 });
    }
  };
  // R28 (ACF 1960-61): same ACF body as the R26, drawing shows the doors and windows about 1 px further toward the cab.
  V['NYC Subway R28'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#a65448', secondary: '#a9adb3' },
    draw: function () {
      return nyc_adivold_redbird({ body: '#a65448', door: '#8e463c', seam: '#5e2a25', skirt: '#5a3b33',
        doors: [5, 27, 49], wins: [[14, 2], [17, 2], [20, 2], [36, 2], [39, 2]], wy: 4, wh: 3, signs: 42, logo: [54, 3, 3], plate: [56, 2], cabwin: 59 });
    }
  };
  // R29 (St. Louis 1962): small round logo between door and cab window (strip from the R29 primer-tan cars, Commons R29s_at_Concourse_Yard.jpg).
  V['NYC Subway R29'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#a7402f', secondary: '#a9adb3' },
    draw: function () {
      return nyc_adivold_redbird({ body: '#a7402f', door: '#8f3426', seam: '#5a1f19', skirt: '#2b2224',
        doors: [5, 27, 49], wins: [[14, 2], [17, 2], [20, 2], [36, 2], [39, 2]], wy: 3, wh: 4, signs: 42, logo: [56, 2, 5], plate: [56, 2], cabwin: 59 });
    }
  };
  // R33 Main Line (St. Louis 1962-63, Redbird 1986-2003): photo car 8913 (nycsubway.org image 37917, 2003).
  V['NYC Subway R33'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#a13422', secondary: '#a9adb3' },
    draw: function () {
      return nyc_adivold_redbird({ body: '#a13422', door: '#882a1b', seam: '#561a12', skirt: '#1f1f22',
        doors: [5, 27, 49], wins: [[14, 2], [17, 2], [20, 2], [36, 2], [39, 2]], wy: 4, wh: 3, signs: 42, logo: [56, 2, 5], plate: [55, 2], cabwin: 59 });
    }
  };
  // R33S "World's Fair" single-unit cars: picture windows (one wide window, one wide window + signs), 4 px TA disc.
  V['NYC Subway R33S'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#a53a2a', secondary: '#a9adb3' },
    draw: function () {
      return nyc_adivold_redbird({ body: '#a53a2a', door: '#8f2e22', seam: '#5a1f19', skirt: '#33393a',
        doors: [5, 26, 48], wins: [[13, 10], [35, 6]], wy: 3, wh: 3, signs: 42, logo: [54, 3, 5], plate: [56, 2], cabwin: 59 });
    }
  };
  // R36 (St. Louis 1963-64 World's Fair cars, Redbird until 2003): same picture-window layout, disc one px further forward.
  V['NYC Subway R36'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#9a3a2f', secondary: '#a9adb3' },
    draw: function () {
      return nyc_adivold_redbird({ body: '#9a3a2f', door: '#83302a', seam: '#521c17', skirt: '#1b1d22',
        doors: [5, 27, 49], wins: [[13, 10], [35, 6]], wy: 3, wh: 3, signs: 42, logo: [55, 2, 3], plate: [56, 2], cabwin: 59 });
    }
  };

  // ---- NYC subway: bdivold ----
  // ---- NYC Subway B Division / Staten Island Railway cars (retired 2000-2024), third rail 600 V DC, unpainted stainless ----
  // Shared two-car layout (second car full, lead car with the cab at the right). Positions are in metres from the car's left
  // end (0.25 m per px): doors (door-centre positions), wins ([[centre m, width px, top row, rows], ...]); door panel
  // = dark frame columns, centre seam and two door windows; flute = rows given alternating corrugation shades;
  // stripe = [[row, colour], ...] full-length bands (SIR blue stripe); logo = [[m, row, colour]]; bump = bumper plate colour;
  // nose and cab(c) = the cab end.
  function nyc_bdivold_train(o) {
    var WIN = o.glass || '#2c313b', GR = '#4b515a', WHL = '#262a32', DR = o.door || '#9096a0', FR = '#5d646d', SEAM = '#2f343d';
    return twoCar({
      second: o.len, lead: o.len, gap: GR, overhead: false,
      hc: { h: o.h, fill: o.fill }, lc: { h: o.h, fill: o.fill, nose: o.nose },
      paint: function (c) {
        var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl;
        P.paint(c.x1, T, xe - c.x1, 1, o.roof);
        P.paint(c.x1, T + 1, xe - c.x1, 1, o.hi);
        [[c.x1, c.hl], [c.x2, c.ll]].forEach(function (cr) {
          var x0 = cr[0], L = cr[1];
          (o.flute || []).forEach(function (r, i) { P.paint(x0, T + r, L, 1, i % 2 ? o.fl2 : o.fl); });
          (o.wins || []).forEach(function (w) {
            var wx = x0 + Math.round(w[0] * 4 - w[1] / 2), wy = T + (w[2] === undefined ? o.wy : w[2]), wh = w[3] || o.wh;
            P.paint(wx - 1, wy - 1, w[1] + 2, wh + 2, o.hi);                 // pale frame round the glass
            P.paint(wx, wy, w[1], wh, WIN);
            if (o.wmull && w[1] > 4) P.paint(wx, wy + o.wmull, w[1], 1, o.fill);   // sash between the two panes
          });
          (o.doors || []).forEach(function (m) {
            var dx = x0 + Math.round(m * 4 - o.dw / 2), dy = T + o.dy;
            P.paint(dx, dy, o.dw, o.dh, DR);
            P.paint(dx, dy, 1, o.dh, FR); P.paint(dx + o.dw - 1, dy, 1, o.dh, FR);   // door frame
            P.paint(dx + (o.dw >> 1), dy, 1, o.dh, SEAM);                            // seam between the two leaves
            P.paint(dx + 1, dy + 1, 1, o.dwh, WIN); P.paint(dx + o.dw - 2, dy + 1, 1, o.dwh, WIN);  // door windows
            P.paint(dx, dy + o.dh - 1, o.dw, 1, FR);                                 // sill
          });
          (o.stripe || []).forEach(function (s) { P.paint(x0, T + s[0], L, 1, s[1]); });
          (o.logo || []).forEach(function (g) { P.paint(x0 + Math.round(g[0] * 4) - 1, T + g[1], 2, 2, g[2]); });
        });
        o.cab(c);
        P.paint(c.x1, B, xe - c.x1, 1, o.skirt);
        if (o.bump) P.paint(xe - 7, B, 7, 1, o.bump);
        var bg = o.bogie || 11;
        [c.x2 + bg, xe - bg - 1, c.x1 + bg, hx - bg - 1].forEach(function (x) { bogie(P, x, B, WHL, GR); });
      }
    });
  }
  var nyc_bdivold_ST = { fill: '#b5b9be', hi: '#cdd1d5', roof: '#8c9299', skirt: '#6c727a', fl: '#9aa0a7', fl2: '#bcc0c5' };
  function nyc_bdivold_spec(extra) { var o = {}, k; for (k in nyc_bdivold_ST) o[k] = nyc_bdivold_ST[k]; for (k in extra) o[k] = extra[k]; return o; }
  // plain flat cab end: roof corner, cab side window, front edge, headlight
  function nyc_bdivold_cab(win, dark) {
    return function (c) {
      var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
      P.paint(xe - win, T + 3, 3, 3, '#2c313b');
      if (dark) P.paint(xe - 3, T + 2, 3, 8, dark);
      P.paint(xe - 1, T + 2, 1, 7, dark || '#8c9299');
      P.paint(xe - 2, B - 3, 2, 1, '#e8e4c8');
    };
  }

  // R32 (Budd, 1964): fully corrugated unpainted stainless sides (1 px stripe pattern), four door pairs with two small
  // windows each, wide two-pane windows, flat cab end. Traced from a square-on full side of a car body in the Coney Island Shop:
  // https://commons.wikimedia.org/wiki/File:NYCT_8234_(7952157202).jpg (MTA, CC BY 2.0); layout cross-checked with the NYCT drawing
  // https://www.nycsubway.org/wiki/R-32_(Budd,_1964)
  V['NYC Subway R32'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#b5b9be', secondary: '#6c727a' },
    draw: function () {
      return nyc_bdivold_train(nyc_bdivold_spec({
        len: 18.4, h: 11, doors: [1.64, 6.36, 11.1, 15.8], dw: 5, dy: 2, dh: 8, dwh: 3,
        wins: [[4.0, 6], [8.72, 6], [13.6, 3]], wy: 3, wh: 3, wmull: 1, flute: [2, 3, 4, 5, 6, 7, 8, 9],
        logo: [[17.0, 4, '#2f5fa8']],
        nose: { len: 3, top: [[0, 1.6], [1, 0.8], [3, 0]], bot: [[0, 10], [1, 10]] },
        cab: nyc_bdivold_cab(7)
      }));
    }
  };

  // R38 (St. Louis, 1966): flat upper sides, corrugated lower band, big door windows, windows 1.6 m wide with a three-line
  // destination sign panel, flat cab end. Traced from a full-length side photo of 4118 (rectified on its door pitch):
  // https://www.nycsubway.org/wiki/R-38_(St._Louis_Car) (r38side.jpg) and the NYCT drawing on that page.
  V['NYC Subway R38'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#b5b9be', secondary: '#6c727a' },
    draw: function () {
      return nyc_bdivold_train(nyc_bdivold_spec({
        len: 18.35, h: 11, doors: [1.85, 6.3, 10.75, 15.2], dw: 5, dy: 2, dh: 8, dwh: 4,
        wins: [[4.0, 6], [8.3, 4], [13.0, 6]], wy: 3, wh: 3, wmull: 1, flute: [6, 7, 8, 9],
        logo: [[16.6, 4, '#2f5fa8']],
        nose: { len: 3, top: [[0, 1.6], [1, 0.8], [3, 0]], bot: [[0, 10], [1, 10]] },
        cab: nyc_bdivold_cab(8)
      }));
    }
  };

  // R40 slant (St. Louis, 1968): four door pairs, 1.5 m windows (sign window in the middle bay), corrugated lower band,
  // slanted fibreglass cab end. Traced from a side view of a stripped R40 body (4427, rectified on its door pitch):
  // https://www.nycsubway.org/wiki/R-40_--_R-40M_(St._Louis_Car) (img 5254) and the NYCT drawing on that page.
  V['NYC Subway R40'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#b5b9be', secondary: '#6c727a' },
    draw: function () {
      return nyc_bdivold_train(nyc_bdivold_spec({
        len: 18.35, h: 11, doors: [1.9, 6.1, 10.3, 14.5], dw: 5, dy: 2, dh: 8, dwh: 3,
        wins: [[4.0, 6], [8.2, 6, 4, 2], [12.2, 6]], wy: 3, wh: 3, wmull: 1, flute: [7, 8, 9],
        logo: [[16.0, 4, '#2f5fa8']],
        nose: { len: 5, top: [[0, 6], [1, 4.5], [2, 3], [3, 1.8], [5, 0]], bot: [[0, 10], [1, 10]] },
        cab: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
          P.paint(xe - 8, T + 3, 3, 3, '#2c313b');
          P.paint(xe - 1, T + 6, 1, 4, '#8c9299');
          P.paint(xe - 2, B - 2, 2, 1, '#e8e4c8');
        }
      }));
    }
  };

  // R40M (St. Louis, 1969, straight-ended R40A, air conditioned): same body and door layout as the R42, dark fibreglass flat
  // cab end. Side: R40M 4511 (right half rectified) joined to the R40 body above; NYCT drawing "R-40M":
  // https://www.nycsubway.org/wiki/R-40_--_R-40M_(St._Louis_Car) ; front https://commons.wikimedia.org/wiki/File:NYC_Subway_R40M_4539.jpg
  V['NYC Subway R40M'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#b5b9be', secondary: '#6c727a' },
    draw: function () {
      return nyc_bdivold_train(nyc_bdivold_spec({
        len: 18.35, h: 11, doors: [2.4, 6.6, 10.8, 15.0], dw: 5, dy: 2, dh: 8, dwh: 3,
        wins: [[4.5, 6], [8.9, 6, 4, 2], [13.1, 6]], wy: 3, wh: 3, wmull: 1, flute: [7, 8, 9],
        logo: [[0.9, 4, '#2f5fa8']],
        nose: { len: 3, top: [[0, 1.8], [1, 0.9], [3, 0]], bot: [[0, 10], [1, 10]] },
        cab: nyc_bdivold_cab(9, '#4a5059')
      }));
    }
  };

  // R42 (St. Louis, 1969): same body as the R40M with a lighter, slightly domed fibreglass cab end (long flat bonnet roof).
  // Traced from a full-length side view of 4572 (rectified on its door pitch):
  // Photo: https://www.nycsubway.org/wiki/R-42_(St._Louis_Car) (img 144559, J. Dooley) and the NYCT drawing on that page.
  V['NYC Subway R42'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#b5b9be', secondary: '#6c727a' },
    draw: function () {
      return nyc_bdivold_train(nyc_bdivold_spec({
        len: 18.35, h: 11, doors: [2.5, 6.7, 10.9, 15.1], dw: 5, dy: 2, dh: 8, dwh: 4,
        wins: [[4.7, 6], [9.0, 6, 4, 2], [13.4, 6]], wy: 3, wh: 3, wmull: 1, flute: [7, 8, 9],
        logo: [[0.9, 4, '#2f5fa8']],
        nose: { len: 4, top: [[0, 2], [1, 1.2], [2, 0.6], [4, 0]], bot: [[0, 10], [1, 10]] },
        cab: nyc_bdivold_cab(8)
      }));
    }
  };

  // R44 (St. Louis, 1971; NYC Subway to 2010): 75 ft, four single wide doors, three 1.35 m windows between, smooth stainless
  // with two light ridges low on the side, rounded fibreglass bonnet. SIR R44: same car with the Staten Island Railway blue
  // stripe low on the side and a yellow bumper plate. Rectified from a side view of SIR 466:
  // https://commons.wikimedia.org/wiki/File:MTA_Staten_Island_Railway_R44_466.jpg (CC BY-SA 4.0); stripe from
  // https://www.nycsubway.org/wiki/R-44_(St._Louis,_1971-1973) (img 5705, SIR R44 385 side-on) and the NYCT drawing on that page.
  function nyc_bdivold_r44(sir) {
    return nyc_bdivold_train(nyc_bdivold_spec({
      len: 22.9, h: 12, doors: [1.63, 6.78, 11.95, 17.24], dw: 5, dy: 3, dh: 8, dwh: 3,
      wins: [[4.45, 5], [9.67, 5], [14.84, 5]], wy: 3, wh: 3, flute: sir ? [] : [8, 9], bogie: 13,
      stripe: sir ? [[7, '#3f6fb4'], [8, '#3f6fb4'], [9, '#3f6fb4']] : [],
      logo: [[18.3, 4, '#2f5fa8']], bump: sir ? '#e0b82c' : null,
      nose: { len: 8, top: [[0, 5], [1, 3.5], [2, 2.5], [4, 1.2], [6, 0.5], [8, 0]], bot: [[0, 11], [2, 11]] },
      cab: function (c) {
        var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
        P.paint(xe - 12, T + 3, 1, 4, '#2c313b');        // narrow cab-side window
        P.paint(xe - 8, T + 3, 6, 4, '#2c313b');         // big front glass seen at an angle
        P.paint(xe - 1, T + 4, 1, 5, '#8c9299');
        P.paint(xe - 3, B - 3, 2, 1, '#e8e4c8');
      }
    }));
  }
  V['NYC Subway R44'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#b5b9be', secondary: '#6c727a' },
    draw: function () { return nyc_bdivold_r44(false); }
  };
  V['Staten Island Railway R44'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#b5b9be', secondary: '#3f6fb4' },
    draw: function () { return nyc_bdivold_r44(true); }
  };

  // R110B (Bombardier, 1993 prototype, 67 ft cars, in service to 2002): smooth stainless, four door pairs, big rounded
  // windows, black-framed cab window and rounded black cab end. Traced from a side view of car 3005 (rectified on its door
  // pitch): https://www.nycsubway.org/wiki/R-110_New_Technology_Test_Program (img 41913) and the NYCT drawing sheet-r110b.
  // No exactly square-on full-length photo of an R110B exists in the archives/Commons that were checked.
  V['NYC Subway R110B'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#bcc0c5', secondary: '#4b515a' },
    draw: function () {
      return nyc_bdivold_train(nyc_bdivold_spec({
        fill: '#bcc0c5', hi: '#d2d6da', len: 20.4, h: 11, doors: [2.95, 7.9, 12.85, 17.8], dw: 5, dy: 2, dh: 8, dwh: 3,
        wins: [[5.4, 6], [10.35, 6], [15.3, 6]], wy: 3, wh: 3, flute: [],
        logo: [[0.8, 4, '#2f5fa8']],
        nose: { len: 4, top: [[0, 3], [1, 1.5], [2, 0.8], [4, 0]], bot: [[0, 10], [1, 10]] },
        cab: function (c) {
          var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
          P.paint(xe - 6, T + 2, 2, 5, '#1f2328');       // black-framed cab side window
          P.paint(xe - 3, T + 3, 2, 6, '#8e949b');       // cab door
          P.paint(xe - 1, T + 2, 1, 8, '#1f2328');       // black front
        }
      }));
    }
  };

  // ---- NYC subway: bdivnew ----
  // ---- NYC subway B Division, newer cars (600 V DC third rail: no pantograph, thirdRail true) ----
  // Traced from rectified side photos (nycsubway.org): the photo is straightened by roof/skirt lines, scaled to
  // 4 px/m, then door pairs, windows, cab-side window, flutes and livery are placed at the same columns.
  // Shared builder: second car (cab at the rear/left, mirrored) + lead car (cab at the right), 1 px gap between.
  // o.doors: left column of each door pair (lead orientation: 0 = blind end, len-1 = nose tip), o.dw door width,
  // o.wins: [first,last] window columns, o.cabwin: [first,last] cab-side window columns, o.nose: {len, top, bot}.
  function nyc_bdivnew_car(P, x0, len, T, B, o, flip) {
    var h = B - T + 1, nose = o.nose, wr = o.wr || 3, wh = o.wh || 5, GL = o.glass, i, d, t, b;
    var X = function (c) { return flip ? x0 + len - 1 - c : x0 + c; };
    var R = function (c0, r0, w, hh, col) { for (var k = 0; k < w; k++) P.paint(X(c0 + k), T + r0, 1, hh, col); };
    for (i = 0; i < len; i++) {
      d = len - 1 - i; t = T; b = B;
      if (d < nose.len) { t = T + lerp(nose.top, d); b = T + lerp(nose.bot, d); }
      P.col(X(i), t, b, o.fill);
    }
    R(0, 0, len, 1, o.roof);                                              // roof edge
    (o.flutes || []).forEach(function (r) { R(0, r, len, 1, o.flute); }); // stainless corrugation lines
    R(0, h - 1, len, 1, o.skirt);
    (o.wins || []).forEach(function (w) { R(w[0], wr, w[1] - w[0] + 1, wh, GL); });
    if (o.band) o.band(R, h, len);                                        // livery wedges behind the doors
    (o.doors || []).forEach(function (d0, di) {
      var dw = o.dw;
      R(d0, 2, dw, h - 3, (o.doorCol && o.doorCol[di]) || o.door); R(d0, 2, 1, h - 3, o.dedge); R(d0 + dw - 1, 2, 1, h - 3, o.dedge);
      R(d0 + (dw >> 1), 2, 1, h - 3, o.seam);
      R(d0 + 1, wr, 2, wh, GL); R(d0 + dw - 3, wr, 2, wh, GL);
    });
    if (o.cabwin) R(o.cabwin[0], wr, o.cabwin[1] - o.cabwin[0] + 1, wh, GL);
    if (o.blind) R(0, 2, o.blind, h - 3, o.blindCol);                     // end-of-car gangway frame
    R(len - nose.len, 2, nose.len, h - 3, o.front);                       // cab front seen edge-on
    R(len - nose.len, 2, nose.len, wh, o.cabglass);
    R(len - 1, h - 4, 1, 1, o.lamp);
    if (o.tip) R(len - 1, 2, 1, wh + 2, o.tip);
    [14, len - 15].forEach(function (c) { bogie(P, X(c), B, o.whl, o.gr); });
  }
  function nyc_bdivnew_train(o) {
    var hl = m(o.L), ll = hl, h = o.h || 14, Rw = 1 + h + 3, w = 2 + hl + 1 + ll + 1, P = new Pix(w, Rw + 1);
    var B = Rw - 4, T = B - h + 1, x2 = 3 + hl;
    nyc_bdivnew_car(P, 2, hl, T, B, o, true);
    nyc_bdivnew_car(P, x2, ll, T, B, o, false);
    P.rect(x2 - 1, T + 2, 1, h - 4, o.gap);
    P.outline();
    return P;
  }
  var nyc_bdivnew_n3 = { len: 3, top: [[0, 2.5], [1, 1], [2, 0.3], [3, 0]], bot: [[0, 13], [1, 13]] };
  var nyc_bdivnew_n5 = { len: 5, top: [[0, 3], [1, 1.8], [2, 1], [3, 0.4], [5, 0]], bot: [[0, 12], [2, 13]] };
  var nyc_bdivnew_75 = { L: 22.86, doors: [4, 26, 48, 70], dw: 9, wins: [[15, 21], [37, 43], [59, 65]], cabwin: [81, 85] };   // 75 ft cars
  var nyc_bdivnew_60 = { L: 18.44, doors: [3, 20, 37, 54], dw: 9, wins: [[13, 18], [30, 35], [47, 52]], cabwin: [65, 67] };   // 60 ft cars
  function nyc_bdivnew_def(base, o) { var r = {}, k; for (k in base) r[k] = base[k]; for (k in o) r[k] = o[k]; return r; }

  // R46 (Pullman-Standard 1975-77): plain stainless with flutes, dark window frames, brown-red door edges.
  // Photo: nycsubway.org image 133034 (John Dooley, car 5524) https://www.nycsubway.org/perl/show?133034
  V['NYC Subway R46'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#0039a6', secondary: '#a9a9a8' },
    draw: function () {
      return nyc_bdivnew_train(nyc_bdivnew_def(nyc_bdivnew_75, {
        fill: '#a9a9a8', roof: '#8c9199', flute: '#979a9b', flutes: [9, 11], skirt: '#5d6166', glass: '#2a3342', door: '#9a9c9d', dedge: '#7a4a38', seam: '#4b5058',
        front: '#9a9b9c', cabglass: '#2a3342', lamp: '#f3e6a6', gap: '#5d6470', whl: '#2a2d36', gr: '#5d6470', nose: nyc_bdivnew_n3
      }));
    }
  };
  // R68 (Westinghouse-Amrail 1986-88): stainless, a little darker and weathered, flutes, flat cab with side window.
  // Photo: nycsubway.org image 130359 (John Dooley, car 2722) https://www.nycsubway.org/perl/show?130359
  V['NYC Subway R68'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#0039a6', secondary: '#8f8b86' },
    draw: function () {
      return nyc_bdivnew_train(nyc_bdivnew_def(nyc_bdivnew_75, {
        fill: '#8f8b86', roof: '#767a80', flute: '#7e7b77', flutes: [10, 12], skirt: '#4c4f55', glass: '#262c38', door: '#85817c', dedge: '#6a655f', seam: '#3d4047',
        front: '#85827e', cabglass: '#262c38', lamp: '#f3e6a6', gap: '#4f5460', whl: '#2a2d36', gr: '#5d6470', nose: nyc_bdivnew_n3
      }));
    }
  };
  // R68A (Kawasaki 1988-89): lighter stainless, rounder cab end, one big window per bay.
  // Photo: nycsubway.org image 158955 (Matthew Tanglao, car 5182, mirrored) https://www.nycsubway.org/perl/show?158955
  V['NYC Subway R68A'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#0039a6', secondary: '#b5b2b4' },
    draw: function () {
      return nyc_bdivnew_train(nyc_bdivnew_def(nyc_bdivnew_75, {
        fill: '#b5b2b4', roof: '#9a98a0', flute: '#a29fa3', flutes: [9, 10, 12], skirt: '#5f6268', glass: '#2a3040', door: '#a6a4a7', dedge: '#85838a', seam: '#4b4e56',
        front: '#a6a3a7', cabglass: '#2a3040', lamp: '#f3e6a6', gap: '#5d6470', whl: '#2a2d36', gr: '#5d6470', nose: nyc_bdivnew_n3
      }));
    }
  };
  // R143 (Kawasaki 2001-02, L line): stainless, narrow cab-side window, black cab front mask.
  // Photo: nycsubway.org image 80780 (Glenn L. Rowe, car 8280) https://www.nycsubway.org/perl/show?80780
  V['NYC Subway R143'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#a7a9ac', secondary: '#a7aaae' },
    draw: function () {
      return nyc_bdivnew_train(nyc_bdivnew_def(nyc_bdivnew_60, {
        fill: '#a7aaae', roof: '#8d9298', flute: '#9a9da1', flutes: [10], skirt: '#5a5e65', glass: '#2b3240', door: '#9ea1a5', dedge: '#7f838a', seam: '#474b53',
        front: '#2b2e36', cabglass: '#1b1e26', lamp: '#f3e6a6', gap: '#5d6470', whl: '#2a2d36', gr: '#5d6470', nose: nyc_bdivnew_n5
      }));
    }
  };
  // R160 (Alstom/Kawasaki 2006-10): stainless, flush windows, black cab mask with side window.
  // Photo: nycsubway.org image 142465 (Robert Mencher, car 9302, mirrored) https://www.nycsubway.org/perl/show?142465
  V['NYC Subway R160'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#0039a6', secondary: '#a9a7a7' },
    draw: function () {
      return nyc_bdivnew_train(nyc_bdivnew_def(nyc_bdivnew_60, {
        fill: '#a9a7a7', roof: '#8f9298', flute: '#9b9a9a', flutes: [10], skirt: '#5c6066', glass: '#2c3342', door: '#a0a0a2', dedge: '#838389', seam: '#474b53',
        front: '#2c2f37', cabglass: '#1b1e26', lamp: '#f3e6a6', gap: '#5d6470', whl: '#2a2d36', gr: '#5d6470', nose: nyc_bdivnew_n5
      }));
    }
  };
  // R179 (Bombardier 2016-19): stainless, dark skirt, black cab mask with silver surround.
  // Photo: nycsubway.org image 146837 (Jose Garrido, car 3013) https://www.nycsubway.org/perl/show?146837
  V['NYC Subway R179'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#0039a6', secondary: '#b1b4b8' },
    draw: function () {
      return nyc_bdivnew_train(nyc_bdivnew_def(nyc_bdivnew_60, {
        fill: '#b1b4b8', roof: '#969ba2', flute: '#a3a6aa', flutes: [10], skirt: '#555960', glass: '#2a3140', door: '#a7aaae', dedge: '#868b92', seam: '#454952',
        front: '#2a2d35', cabglass: '#1b1e26', lamp: '#f3e6a6', gap: '#5d6470', whl: '#2a2d36', gr: '#5d6470', nose: nyc_bdivnew_n5, tip: '#b1b4b8'
      }));
    }
  };
  // R211 / R211T / R211S (Kawasaki 2021-): stainless, 4 doors/side (58 in), blue-black cab end and a blue panel around the
  // cab-end door edged by a yellow diagonal. Door/window columns measured on rectified side photos of each type.
  function nyc_bdivnew_r211(o) {
    var BL = '#20407e', YL = '#f2b705', d3 = o.doors[3];
    return nyc_bdivnew_train(nyc_bdivnew_def({
      L: 18.44, dw: 8, fill: '#adb1b4', roof: '#91969c', flute: '#9fa3a7', flutes: [], skirt: '#4f5359', glass: '#262d3c', door: '#8f959c', dedge: '#6e747b', seam: '#3a4660',
      front: BL, cabglass: '#1b2236', lamp: '#f3e6a6', gap: '#5d6470', whl: '#2a2d36', gr: '#5d6470', nose: nyc_bdivnew_n5, tip: YL, yellow: true,
      doorCol: [0, 0, 0, '#2a4a8a'],
      band: function (R, h) {   // blue panel around the cab-end door, right edge a yellow diagonal leaning toward the cab
        for (var r = 1; r < h - 2; r++) {
          var a = d3 - 5 + (r >> 1), b = d3 + 7 + (r >> 1);
          R(a, r, b - a, 1, BL); if (o.yellow !== false) R(b, r, 1, 1, YL);
        }
      }
    }, o));
  }
  // R211A. Photo: nycsubway.org image 159166 (Marc A. Hermann / MTA, car 4060, side-on) https://www.nycsubway.org/perl/show?159166
  // Door pairs and windows measured on the rectified strip (doors at 3/19/34/53, windows between, cab window at 66-68).
  V['NYC Subway R211'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#20407e', secondary: '#adb1b4' },
    draw: function () { return nyc_bdivnew_r211({ doors: [3, 19, 34, 53], wins: [[12, 16], [27, 31], [44, 48]], cabwin: [66, 68] }); }
  };
  // R211T: open-gangway 5-car sets (no end walls: the gap is bridged by a bellows, yellow-framed car ends).
  // Photo: nycsubway.org image 160309 (John Dooley, 5-car set, lead car 4049, Nov 2022) https://www.nycsubway.org/perl/show?160309
  V['NYC Subway R211T'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#20407e', secondary: '#adb1b4' },
    draw: function () {
      return nyc_bdivnew_r211({ doors: [3, 19, 35, 53], wins: [[12, 16], [28, 32], [44, 48]], cabwin: [66, 68], blind: 1, blindCol: '#f2b705', gap: '#8a8f96' });
    }
  };
  // Staten Island Railway R211S: same car with the SIR blue front. Door/window columns from the R211S side-on car 101 (David-Paul
  // Gerber, SBK yard), livery from John Dooley's R211S test run photo.
  // Photos: https://www.nycsubway.org/perl/show?161266 (side) and https://www.nycsubway.org/perl/show?160770 (livery)
  V['Staten Island Railway R211S'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#1e3f9a', secondary: '#adb1b4' },
    draw: function () {
      return nyc_bdivnew_r211({ doors: [5, 23, 40, 57], wins: [[16, 19], [33, 36], [50, 53]], cabwin: [65, 67], front: '#1e3f9a', doorCol: [0, 0, 0, '#2d4f9a'] });
    }
  };

  // ---- Boston MBTA Red Line (group red) ----
  // 600 V DC third rail, no pantograph. Cars are ~21.2 m (53 px); married pairs, one cab per car. Lead car: cab at the
  // right; the second car is its married-pair partner turned the other way (cab at the far left, non-cab ends meet).
  // Feature lists give metres measured from the cab end of a car (rectified Commons photos; see the report).
  function bos_red_train(o) {
    var WIN = '#262c38', GR = '#5d6470', WHL = '#2a2d36', SEAM = '#4a4f58', RED = o.red, L = o.len;
    var tr = o.nose;
    return twoCar({
      second: L, lead: L, gap: GR, overhead: false,
      hc: { h: 14, fill: o.body }, lc: { h: 14, fill: o.body, nose: tr },
      paint: function (c) {
        var P = c.P, T = c.T2, B = c.B2, xe = c.xe, hx = c.x1 + c.hl;
        // trim the second car's cab corner (left end) to the same profile as the lead nose
        for (var d = 0; d < tr.len; d++) {
          var top = Math.round(T + lerp(tr.top.map(function (p) { return [p[0], p[1]]; }), d)), x = c.x1 + d;
          for (var y = T; y < top; y++) { P.c[y * P.w + x] = null; P.k[y * P.w + x] = 0; }
        }
        function span(carLeft, mirror, a, b) {   // metres from the cab end -> pixel x0, width
          var w = Math.max(1, Math.round((b - a) * 4));
          return mirror ? [carLeft + Math.round(a * 4), w] : [carLeft + c.hl - Math.round(b * 4), w];
        }
        [[c.x1, true], [c.x2, false]].forEach(function (cc) {
          var x0 = cc[0], mir = cc[1], cl = mir ? x0 : x0;
          if (!mir) cl = x0;
          function S(a, b) { var s = mir ? [x0 + Math.round(a * 4), Math.max(1, Math.round((b - a) * 4))] : [x0 + c.ll - Math.round(b * 4), Math.max(1, Math.round((b - a) * 4))]; return s; }
          P.paint(x0, T, c.ll, 1, o.roof);
          P.paint(x0, T + 1, c.ll, 1, o.roof2 || o.roof);
          o.bands(P, x0, c.ll, T, B, RED);
          o.wins.forEach(function (w) { var s = S(w[0], w[1]); P.paint(s[0], T + o.wy, s[1], o.wh, WIN); });
          o.doors.forEach(function (dc) {
            var s = S(dc - o.dw / 2, dc + o.dw / 2), n = s[1];
            P.paint(s[0], T + 2, n, B - T - 2, o.door);
            P.paint(s[0] + (n >> 1), T + 2, 1, B - T - 2, SEAM);
            P.paint(s[0], T + 2, 1, B - T - 2, o.doorEdge); P.paint(s[0] + n - 1, T + 2, 1, B - T - 2, o.doorEdge);
            if (n >= 5) { P.paint(s[0] + 1, T + o.wy, 1, o.wh, WIN); P.paint(s[0] + n - 2, T + o.wy, 1, o.wh, WIN); }
          });
          if (o.logo) { var q = S(o.logo, o.logo + 0.7); P.paint(q[0], B - 5, 2, 2, '#f2f2ee'); P.paint(q[0], B - 5, 2, 1, '#22252c'); }
        });
        o.cab(c);
        [c.x2 + 9, xe - 10, c.x1 + 9, hx - 10].forEach(function (x) { bogie(P, x, B, WHL, GR); });
      }
    });
  }
  var bos_red_nose = { len: 4, top: [[0, 3], [1, 1.6], [2, 0.7], [3, 0.2], [4, 0]], bot: [[0, 12], [1, 13]] };
  function bos_red_cab(red, face) {
    return function (c) {
      var P = c.P, T = c.T2, B = c.B2, xe = c.xe;
      P.paint(xe - 1, T + 3, 1, 6, '#262c38');                 // windscreen edge
      P.paint(xe - 1, B - 3, 1, 1, '#ffe9a8');                 // headlight
      if (face) face(c);
      P.paint(c.x1, T + 3, 1, 6, '#262c38'); P.paint(c.x1, B - 3, 1, 1, '#ffe9a8'); // partner's cab at the far left
    };
  }
  function bos_red_pull(P, x0, len, T, B, RED) { P.paint(x0, T + 9, len, B - T - 8, RED); P.paint(x0, B, len, 1, '#8f1a22'); }
  function bos_red_steel(P, x0, len, T, B, RED) { P.paint(x0, T + 10, len, 3, RED); P.paint(x0, B, len, 1, '#6c7078'); }
  function bos_red_crrc(P, x0, len, T, B, RED) { P.paint(x0, T + 11, len, 2, RED); P.paint(x0, B, len, 1, '#6c7078'); }

  // 01500/01600: Pullman-Standard "No. 1", 1969-70; cream/white upper body, red lower band, grey roof; three door pairs.
  // Photo (traced): https://commons.wikimedia.org/wiki/File:MBTA_1634_on_Longfellow_Bridge,_September_2011.jpg (car 01634, Tony Hisgett 2011, CC BY 2.0)
  V['MBTA Red Line 01500/01600'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#da291c', secondary: '#ece6dc' },
    draw: function () {
      return bos_red_train({
        len: 21.18, body: '#ece6dc', roof: '#a9a9a4', roof2: '#d6d1c6', red: '#c8202a', nose: bos_red_nose,
        wy: 3, wh: 6, dw: 1.5, door: '#e4ded2', doorEdge: '#8c8a84', logo: 2.4,
        wins: [[0.1, 1.3], [1.7, 3.2], [6.65, 8.0], [8.3, 9.65], [12.7, 14.05], [14.35, 15.7], [18.2, 19.5], [19.8, 20.8]],
        doors: [5.0, 11.05, 17.05], bands: bos_red_pull, cab: bos_red_cab()
      });
    }
  };

  // 01700: UTDC "No. 2", 1987-89; same cream/red scheme, boxier windows, one cab per car.
  // Photo (traced): https://commons.wikimedia.org/wiki/File:Red_Line_Car_-01713_outbound_over_Longfellow_Bridge_(53829556915).jpg (car 01713, Ethan Long 2024, CC BY-SA 2.0)
  V['MBTA Red Line 01700'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#da291c', secondary: '#eee9de' },
    draw: function () {
      return bos_red_train({
        len: 21.18, body: '#eee9de', roof: '#b0aea6', roof2: '#d8d4c9', red: '#c9252d', nose: bos_red_nose,
        wy: 3, wh: 6, dw: 1.3, door: '#e6e1d6', doorEdge: '#8c8a84', logo: 2.0,
        wins: [[0.0, 1.0], [1.45, 2.85], [5.9, 7.2], [7.5, 8.9], [11.9, 13.3], [13.45, 14.9], [18.0, 19.3], [19.8, 20.8]],
        doors: [4.3, 10.5, 16.4], bands: bos_red_pull, cab: bos_red_cab()
      });
    }
  };

  // 01800: Bombardier "No. 3", 1993-94; stainless steel with a red band, three door pairs, one cab per car.
  // Photo (traced): https://commons.wikimedia.org/wiki/File:Red_Line_on_Longfellow_Bridge_side_view.jpg (car 01876, Andrew Choy, CC BY 2.0); also File:Naked_Red_Line_train_at_Fields_Corner.JPG (01857)
  V['MBTA Red Line 01800'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#da291c', secondary: '#a8a9a8' },
    draw: function () {
      return bos_red_train({
        len: 21.18, body: '#a8a9a8', roof: '#8a8b8a', roof2: '#969796', red: '#b8242b',
        nose: { len: 3, top: [[0, 2.5], [1, 1], [2, 0.3], [3, 0]], bot: [[0, 12], [1, 13]] },
        wy: 3, wh: 6, dw: 1.6, door: '#9a9b9b', doorEdge: '#6c6e70', logo: 3.5,
        wins: [[0.45, 1.8], [2.2, 3.35], [7.4, 8.5], [8.7, 9.9], [14.1, 15.3], [15.5, 16.7], [20.2, 21.0]],
        doors: [5.45, 12.05, 18.65], bands: bos_red_steel, cab: bos_red_cab()
      });
    }
  };

  // 01900: CRRC "No. 4", 2019-; stainless steel, red cab ends and red lower band, wide door pairs, single big windows.
  // Four door pairs per side (pitch ~4.9 m) with one window between doors. Photo (traced, rectified): https://commons.wikimedia.org/wiki/File:MBTA_Red_Line_train_in_Braintree_near_Green_Interlocking_April_2025_2.jpg (second car of a 1900 train, red end caps both visible, 4300streetcar, CC BY 4.0); cab end checked on File:MBTA_1902_in_Cabot_Yard,_September_2022.JPG
  V['MBTA Red Line 01900'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#da291c', secondary: '#a9abad' },
    draw: function () {
      return bos_red_train({
        len: 21.28, body: '#a9abad', roof: '#8d8f92', roof2: '#999b9e', red: '#c7202e',
        nose: { len: 5, top: [[0, 3.5], [1, 2], [2, 1], [3, 0.4], [5, 0]], bot: [[0, 12], [2, 13]] },
        wy: 3, wh: 6, dw: 1.8, door: '#9ea0a3', doorEdge: '#6f7174', logo: 3.2,
        wins: [[0.35, 1.45], [4.95, 6.55], [9.85, 11.55], [14.95, 16.55]],
        doors: [3.15, 8.1, 13.0, 17.9], bands: bos_red_crrc,
        cab: bos_red_cab(0, function (c) { var P = c.P, T = c.T2, B = c.B2, xe = c.xe; P.paint(xe - 2, T + 2, 2, B - T - 3, '#c7202e'); P.paint(xe - 1, T + 4, 1, 5, '#15171d'); P.paint(c.x1, T + 2, 2, B - T - 3, '#c7202e'); })
      });
    }
  };

  // ---- Boston MBTA: Orange Line (01200, 01400) and Blue Line (0600, 0700) ----
  // Orange Line: 600 V DC third rail, no pantograph. Blue Line: third rail in the East Boston tunnel but overhead
  // wire + pantograph north of Airport, so the two Blue Line types are overhead trains with a raised pantograph.
  // Layouts are given per car in px (4 px/m) from the car's rear end; the second car repeats the lead car's layout.
  var BOS_WIN = '#2b2f38', BOS_GR = '#5d6470', BOS_WHL = '#2a2d36', BOS_SEAM = '#1c1e2c';

  // paint list of windows [x, w] and doors [x, w] on car x0 (rows relative to the roof row T)
  function bos_orbl_win(P, x0, T, list, r0, h, col) { list.forEach(function (a) { P.paint(x0 + a[0], T + r0, a[1], h, col); }); }

  // Orange Line 01200 (Hawker Siddeley, 19.81 m): drawn from the Commons side-elevation drawing (100 px/m rectified
  // to 4 px/m): grey roof band, white upper body, orange lower body with grey skirt, three black-seamed door pairs.
  V['MBTA Orange Line 01200'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#e79427', secondary: '#f1f1ee' },
    draw: function () {
      var OR = '#e79427', WH = '#f1f1ee', RF = '#cfd5db', SK = '#c3c9d0';
      return twoCar({
        second: 19.81, lead: 19.81, gap: BOS_GR, overhead: false,
        hc: { h: 12, fill: WH }, lc: { h: 12, fill: WH, nose: { len: 2, top: [[0, 1.6], [1, 0.6], [2, 0]], bot: [[0, 10], [1, 11]] } },
        paint: function (c) {
          var P = c.P, B = c.B2, T = c.T2, xe = c.xe;
          P.paint(c.x1, T, xe - c.x1, 2, RF);                       // roof band
          P.paint(c.x1, T + 6, xe - c.x1, 4, OR);                    // orange lower body
          P.paint(c.x1, T + 10, xe - c.x1, 2, SK);                   // grey skirt
          [c.x1, c.x2].forEach(function (x0) {
            bos_orbl_win(P, x0, T, [[2, 4], [8, 4], [24, 4], [29, 4], [46, 4], [51, 4], [67, 4]], 2, 4, '#4a4a4d');
            P.paint(x0 + 29, T + 2, 4, 1, '#2f3238');                  // destination-sign window
            [16, 38, 58].forEach(function (d) {                        // door pairs: two panes round a black seam, orange below
              P.paint(x0 + d, T + 2, 5, 8, WH); P.paint(x0 + d, T + 6, 5, 4, OR);
              P.paint(x0 + d, T + 2, 2, 4, '#4a4a4d'); P.paint(x0 + d + 3, T + 2, 2, 4, '#4a4a4d');
              P.paint(x0 + d + 2, T + 2, 1, 8, BOS_SEAM);
            });
            P.paint(x0 + 64, T + 3, 3, 3, '#202020'); P.paint(x0 + 65, T + 4, 1, 1, '#f4f4f4');   // T roundel
            P.paint(x0 + 73, T + 2, 5, 4, '#6a6d72'); P.paint(x0 + 74, T + 2, 3, 4, '#4a4a4d');   // end / cab door window
            P.paint(x0 + 20, B, 40, 1, '#3a3f4a');                      // under-floor equipment
          });
          P.paint(xe - 3, T + 2, 3, 4, '#1f2630');                       // cab windscreen
          P.paint(xe - 2, T + 8, 2, 1, '#ffe9a8');                       // headlight low on the orange
          [c.x1 + 8, c.x1 + 64, c.x2 + 8, c.x2 + 64].forEach(function (x) { bogie(P, x, B, BOS_WHL, BOS_GR); });
        }
      });
    }
  };

  // Orange Line 01400 (CRRC MA, 19.81 m): silver stainless, orange lower body wrapping round orange car ends and
  // roof corners; three double-leaf doors per side with a small T roundel by the first window.
  // Photo (traced): https://commons.wikimedia.org/wiki/File:New_Orange_Line_cars_at_Wellington_Yard_(1),_August_2018.JPG and (2)
  V['MBTA Orange Line 01400'] = {
    kind: 'train', thirdRail: true, colors: { primary: '#ee6a1f', secondary: '#c8ccd0' },
    draw: function () {
      var OR = '#ee6a1f', SV = '#c8ccd0', RF = '#d9dcdf', DR = '#a9adb1', WIN = '#333335';
      return twoCar({
        second: 19.81, lead: 19.81, gap: BOS_GR, overhead: false,
        hc: { h: 13, fill: SV }, lc: { h: 13, fill: SV, nose: { len: 5, top: [[0, 3.5], [1, 2.2], [2, 1.2], [3, 0.6], [5, 0]], bot: [[0, 11], [2, 12]] } },
        paint: function (c) {
          var P = c.P, B = c.B2, T = c.T2, xe = c.xe;
          P.paint(c.x1, T, xe - c.x1, 2, RF);
          P.paint(c.x1, T + 9, xe - c.x1, 4, OR);
          [c.x1, c.x2].forEach(function (x0) {
            P.paint(x0, T + 2, 2, 11, OR);                             // orange rear end
            bos_orbl_win(P, x0, T, [[3, 5], [21, 6], [41, 7], [63, 3], [68, 4]], 3, 4, WIN);
            [12, 31, 52].forEach(function (d) {                         // door pairs reach down over the orange band
              P.paint(x0 + d, T + 3, 6, 9, DR);
              P.paint(x0 + d + 1, T + 3, 1, 4, WIN); P.paint(x0 + d + 4, T + 3, 1, 4, WIN);
              P.paint(x0 + d + 2, T + 3, 2, 9, '#8d9196');
            });
            P.paint(x0 + 9, T + 5, 2, 2, OR);                            // T roundel
            P.paint(x0 + 74, T + 2, 6, 11, OR);                          // orange car end
            P.paint(x0 + 20, B, 40, 1, '#3a3f4a');
          });
          P.paint(xe - 5, T + 3, 3, 5, '#1b1d22');                       // black cab glass in the orange front
          P.paint(xe - 2, T + 10, 2, 1, '#fff2c0');                      // headlight
          [c.x1 + 9, c.x1 + 63, c.x2 + 9, c.x2 + 63].forEach(function (x) { bogie(P, x, B, BOS_WHL, BOS_GR); });
        }
      });
    }
  };

  // Blue Line cars share a structure; o.lay holds the measured px columns (from the car's rear end, 4 px/m):
  // win [[x, w]...] side windows (incl. the cab-side one), door [x...] 5 px door pairs, t = T roundel column.
  // o.wr/o.wh: first window row and height, o.pan: pantograph column on the lead car.
  function bos_orbl_blue(o) {
    return twoCar({
      second: o.len, lead: o.len, gap: BOS_GR, overhead: true,
      hc: { h: 12, fill: o.body }, lc: { h: 12, fill: o.body, nose: o.nose },
      paint: function (c) {
        var P = c.P, B = c.B2, T = c.T2, xe = c.xe, L = o.lay;
        P.paint(c.x1, T, xe - c.x1, 1, o.roof);
        P.paint(c.x1, T + 6, xe - c.x1, 1, o.stripe);
        P.paint(c.x1, T + 7, xe - c.x1, 4, o.band);
        P.paint(c.x1, T + 11, xe - c.x1, 1, o.skirt);
        [c.x1, c.x2].forEach(function (x0) {
          bos_orbl_win(P, x0, T, L.win, o.wr, o.wh, o.glass);
          L.door.forEach(function (d) {
            P.paint(x0 + d, T + 1, 5, 10, o.door);
            P.paint(x0 + d, T + o.wr, 2, o.wh, o.glass); P.paint(x0 + d + 3, T + o.wr, 2, o.wh, o.glass);
            P.paint(x0 + d + 2, T + 1, 1, 10, BOS_SEAM);
          });
          P.paint(x0 + L.t, T + 3, 3, 3, BOS_SEAM); P.paint(x0 + L.t + 1, T + 4, 1, 1, '#f4f4f4');   // T roundel
          P.paint(x0 + 20, B, 24, 1, '#3a3f4a');
        });
        P.paint(xe - 3, T + o.wr, 3, o.wh, o.glass);                     // windscreen
        P.paint(xe - 2, T + 9, 2, 1, '#ffe9a8');                          // headlight
        [c.x1 + 9, c.x1 + o.len * 4 - 9, c.x2 + 9, c.x2 + o.len * 4 - 9].forEach(function (x) { bogie(P, Math.round(x), B, BOS_WHL, BOS_GR); });
        panto(P, c.x2 + o.pan, c.T2, '#3a3f4a');
      }
    });
  }

  // Blue Line 0600 (Hawker Siddeley, 14.88 m): white upper body, bright blue lower body over a pale skirt, flat cab front
  // with two big windscreens. Columns rectified (perspective-corrected from door/window pitch) from the side-on
  // photo of cars 0623/0622: window pair, T roundel, door, window pair, door, two windows, cab-side window.
  // Photo (traced): https://commons.wikimedia.org/wiki/File:MBTA_0623_at_Seashore_Trolley_Museum,_October_2017.jpg
  //   (Beantowndude316, CC BY 2.0); also File:MBTA_Blue_Line_0622_and_0623_at_Seashore_Trolley_Museum_August_2019_1.jpg
  V['MBTA Blue Line 0600'] = {
    kind: 'train', colors: { primary: '#3796dc', secondary: '#eef0ef' },
    draw: function () {
      return bos_orbl_blue({
        len: 14.88, body: '#eef0ef', roof: '#b9bdbf', stripe: '#cfd2d4', band: '#3796dc', skirt: '#cfd2d4', door: '#dfe3e4', glass: '#2b2f38',
        wr: 1, wh: 5, pan: 18,
        lay: { win: [[1, 3], [5, 4], [20, 4], [24, 4], [40, 4], [46, 4], [52, 4]], door: [13, 31], t: 10 },
        nose: { len: 4, top: [[0, 2.4], [1, 1.2], [4, 0]], bot: [[0, 10], [1, 11]] }
      });
    }
  };

  // Blue Line 0700 (Siemens, 14.63 m): brushed stainless, thin dark stripe over a bright blue band, rounded cab front
  // with a big cab-side window behind the T roundel; two door pairs per side (confirmed on the photo, 0703 and 0704).
  // Columns from the near-side-on photo of 0703, perspective-corrected from the door widths.
  // Photo (traced): https://commons.wikimedia.org/wiki/File:Outbound_train_at_Aquarium_station,_October_2010.jpg
  //   (ericodeg, CC BY-SA 2.0)
  V['MBTA Blue Line 0700'] = {
    kind: 'train', colors: { primary: '#0a9bd0', secondary: '#b9bcc0' },
    draw: function () {
      return bos_orbl_blue({
        len: 14.63, body: '#b9bcc0', roof: '#9aa0a6', stripe: '#7d8590', band: '#0a9bd0', skirt: '#8e949a', door: '#a9adb1', glass: '#1b2230',
        wr: 2, wh: 5, pan: 40,
        lay: { win: [[1, 3], [5, 3], [21, 4], [25, 3], [43, 4], [49, 5]], door: [12, 32], t: 39 },
        nose: { len: 4, top: [[0, 4], [1, 2.6], [2, 1.5], [4, 0]], bot: [[0, 10], [2, 11]] }
      });
    }
  };

  // ---- Boston MBTA Green Line light rail (600 V DC overhead, pantograph): 3 types, group "green" ----
  // Articulated LRVs run coupled in 2-car sets; the sprite shows the lead LRV plus a full second LRV (same direction),
  // each drawn as its articulated bodies + bellows. Right-hand side view, cab at the right. Feature columns are px (0.25 m)
  // from an LRV's rear end, measured on rectified side photos (see boston-green-report.md); door counts per side are
  // exact (3 double-leaf doors per LRV side: Type 7 = 1 + 1 + front door, Type 8/9 = 2 in the cab body + 1 in the rear body).
  function bos_green_bell(P, x, w, T, h, a, b) { for (var i = 0; i < w; i++) P.paint(x + i, T, 1, h, i % 2 ? b : a); }
  function bos_green_win(P, x, T, r0, rows, w, glass) { P.paint(x, T + r0, w, rows, glass); }
  // door: w px wide (5-7), rows r0..r1, leaf colours above/below row split, glass slits in the row ranges sl
  function bos_green_door(P, x, T, w, r0, r1, d) {
    for (var r = r0; r <= r1; r++) P.paint(x, T + r, w, 1, r < d.split ? d.top : d.bot);
    P.paint(x, T + r0, w, 1, d.frame); P.paint(x, T + r0, 1, r1 - r0 + 1, d.frame); P.paint(x + w - 1, T + r0, 1, r1 - r0 + 1, d.frame);
    if (w === 7) P.paint(x + 3, T + r0 + 1, 1, r1 - r0, d.mid);
    if (w === 5) P.paint(x + 2, T + r0 + 1, 1, r1 - r0, d.mid);
    d.sl.forEach(function (s) {
      P.paint(x + 1, T + s[0], 1, s[1] - s[0] + 1, d.glass);
      if (w >= 6) P.paint(x + w - 2, T + s[0], 1, s[1] - s[0] + 1, d.glass);
      if (w === 7) { P.paint(x + 2, T + s[0], 1, s[1] - s[0] + 1, d.glass); P.paint(x + 4, T + s[0], 1, s[1] - s[0] + 1, d.glass); }
      if (w === 5) P.paint(x + 3, T + s[0], 1, s[1] - s[0] + 1, d.glass);
    });
  }
  // Double-ended LRVs: the lead vehicle has its cab at the right; the second vehicle has its own cab at the LEFT outer end
  // (mirrored nose profile, glass, red tail lamp, rear gangway stub removed); the coupled inner ends stay flat.
  function bos_green_cab(P, o, x0, T, lead, GLASS) {
    var n = o.nose, d, y, x, top, cb = o.cabs;
    if (lead) { x = x0 + m(o.len) - 1; P.paint(x, T + cb[0], 1, cb[1], GLASS); P.paint(x, T + cb[2], 1, 1, '#ffe9a8'); return; }
    for (d = 0; d < n.len; d++) {
      top = T + Math.round(lerp(n.top, d));
      for (y = T - 3; y < top; y++) if (P.ok(x0 + d, y)) { P.c[y * P.w + x0 + d] = null; P.k[y * P.w + x0 + d] = 0; }
    }
    for (y = 0; y < P.h; y++) P.set(x0 - 1, y, null);
    P.paint(x0, T + cb[0], 1, cb[1], GLASS); P.paint(x0, T + cb[2], 1, 1, '#c4262d');
  }
  function bos_green_lrv(o) {
    var GR = '#5d6470', WHL = '#2a2d36', GLASS = '#262c38';
    return twoCar({
      second: o.len, lead: o.len, gap: GR, overhead: true,
      hc: { h: o.h, fill: o.fill }, lc: { h: o.h, fill: o.fill, nose: o.nose },
      paint: function (c) {
        var P = c.P;
        [c.x1, c.x2].forEach(function (x0) {
          o.car(P, x0, c.T2, x0 === c.x2, GLASS);
          bos_green_cab(P, o, x0, c.T2, x0 === c.x2, GLASS);
          o.bog.forEach(function (b) { bogie(P, x0 + b, c.B2, WHL, GR); });
        });
        panto(P, c.x1 + o.panto, c.T1, '#3a3f4a');
      }
    });
  }

  // Type 7 (Kinki Sharyo 1986-88/1997; 74 ft = 22.555 m, 2 bodies + bellows, 3 trucks): refurbished green livery, white upper
  // band round the windows, silver roof, green lower sides with grey-framed panels, red "STOP" strip on the front door.
  // Photo (traced): https://commons.wikimedia.org/wiki/File:MBTA_3656_in_Riverside_Yard,_December_2018.JPG (Pi.1415926535, CC BY-SA 3.0)
  V['MBTA Green Line Type 7'] = {
    kind: 'train', colors: { primary: '#2a7a3c', secondary: '#eceee6' },
    draw: function () {
      var W = '#eceee6', G = '#2a7a3c', GD = '#1d5a2d', R1 = '#b7bfc8', R2 = '#98a2ad', RED = '#c4262d', FR = '#8a929c';
      var door = { frame: FR, top: W, bot: G, mid: '#3a3f4a', glass: '#262c38', split: 7, sl: [[4, 6], [8, 9]] };
      return bos_green_lrv({
        len: 22.555, h: 11, fill: W, panto: 21, cabs: [3, 3, 8], bog: [12, 42, 77],
        nose: { len: 3, top: [[0, 3], [1, 1.6], [2, 0.6], [3, 0]], bot: [[0, 10], [1, 10]] },
        car: function (P, x0, T, lead, GL) {
          var i;
          P.paint(x0, T, 90, 1, R1); P.paint(x0, T + 1, 90, 1, R2);
          P.paint(x0, T + 6, 90, 4, G); P.paint(x0, T + 10, 90, 1, GD);
          for (i = 0; i < 90; i += 1) { if (i < 38 || (i > 45 && i < 81)) P.set(x0 + i, T - 1, FR); }
          for (i = 14; i < 27; i++) P.set(x0 + i, T - 2, R1);
          for (i = 58; i < 79; i++) P.set(x0 + i, T - 2, R1);
          [[0, 7], [8, 2], [12, 5], [18, 4], [23, 4], [34, 4], [48, 7], [64, 5], [70, 5], [76, 5]].forEach(function (w) { bos_green_win(P, x0 + w[0], T, 2, 3, w[1], GL); });
          bos_green_door(P, x0 + 27, T, 7, 3, 10, door);
          bos_green_door(P, x0 + 55, T, 7, 3, 10, door);
          P.paint(x0 + 81, T + 3, 2, 8, RED);
          bos_green_door(P, x0 + 83, T, 5, 3, 10, door);
          bos_green_bell(P, x0 + 39, 6, T, 11, FR, R1);
          [12, 74].forEach(function (x) { P.paint(x0 + x, T + 7, 2, 2, W); });
        }
      });
    }
  };

  // Type 8 (AnsaldoBreda 1999-2007; 74 ft = 22.555 m, 3 bodies + 2 bellows, 3 trucks): silver-grey sides, lighter grey panel with the
  // T roundel under the windows, teal skirt band (checked: teal, not MBTA green, in daylight photos), red "STOP" strip on the front
  // door, dark cab face with teal lower panel. Bodies (px): rear 31 | bellows 4 | centre 6 | bellows 4 | cab body 45.
  // Photo (traced, whole vehicle): https://commons.wikimedia.org/wiki/File:MBTA_Breda_3818.JPG (3818B, GK tramrunner229, CC BY-SA 3.0);
  // cab-body detail: .../File:Southbound_MBTA_Green_Line_Type_8_entering_Heath_Street_March_2025_2.jpg (4300streetcar, CC BY 4.0)
  V['MBTA Green Line Type 8'] = {
    kind: 'train', colors: { primary: '#10a191', secondary: '#8d9096' },
    draw: function () {
      var S = '#8d9096', LP = '#b3b7ba', TEAL = '#10a191', RED = '#c4262d', R2 = '#9fa3a8';
      var door = { frame: S, top: LP, bot: LP, mid: '#3a3f4a', glass: '#262c38', split: 8, sl: [[4, 6], [8, 9]] };
      return bos_green_lrv({
        len: 22.555, h: 11, fill: S, panto: 38, bog: [10, 38, 68], cabs: [3, 4, 8],
        nose: { len: 3, top: [[0, 2.5], [1, 1.2], [3, 0]], bot: [[0, 10], [1, 10]] },
        car: function (P, x0, T, lead, GL) {
          var i;
          P.paint(x0, T, 90, 1, LP); P.paint(x0, T + 1, 90, 1, R2);
          P.paint(x0, T + 7, 90, 2, LP); P.paint(x0, T + 9, 90, 2, TEAL);
          for (i = 4; i < 31; i++) P.set(x0 + i, T - 1, R2);
          for (i = 45; i < 87; i++) P.set(x0 + i, T - 1, R2);
          for (i = 48; i < 70; i++) P.set(x0 + i, T - 2, LP);
          // rear body (31 px): wide window (2 panes), door, window
          bos_green_win(P, x0 + 4, T, 3, 4, 6, GL); bos_green_win(P, x0 + 11, T, 3, 4, 6, GL);
          bos_green_door(P, x0 + 18, T, 6, 3, 10, door);
          bos_green_win(P, x0 + 25, T, 3, 4, 5, GL);
          bos_green_win(P, x0 + 36, T, 3, 4, 4, GL);   // centre body
          // cab body (x0 + 45): window, door, 2 windows, front door + red strip, narrow cab window
          bos_green_win(P, x0 + 46, T, 3, 4, 5, GL);
          bos_green_door(P, x0 + 52, T, 6, 3, 10, door);
          bos_green_win(P, x0 + 60, T, 3, 4, 8, GL); bos_green_win(P, x0 + 69, T, 3, 4, 8, GL);
          P.paint(x0 + 77, T + 3, 2, 8, RED);
          bos_green_door(P, x0 + 79, T, 5, 3, 10, door);
          bos_green_win(P, x0 + 85, T, 3, 4, 1, GL);
          bos_green_bell(P, x0 + 31, 4, T, 11, '#3a3f4a', S); bos_green_bell(P, x0 + 41, 4, T, 11, '#3a3f4a', S);
          [x0 + 15, x0 + 64].forEach(function (x) { P.paint(x, T + 7, 2, 2, '#e9ebe9'); });
        }
      });
    }
  };

  // Type 9 (CAF USA 2018-19; 72 ft = 21.946 m, 3 bodies Mc-T-Mc, low-floor centre): bright green upper sides over a grey lower band,
  // white pin stripe, silver roof, black cab face with a green lower panel, front door right behind the cab.
  // Photo (traced): https://commons.wikimedia.org/wiki/File:MBTA_Green_Line_Type_9_train_at_Packards_Corner_June_2025.jpg (4300streetcar, CC BY 4.0)
  V['MBTA Green Line Type 9'] = {
    kind: 'train', colors: { primary: '#2f8f43', secondary: '#9a9da1' },
    draw: function () {
      var G = '#2f8f43', GR = '#9a9da1', LG = LG, DG = DG;
      var door = { frame: DG, top: G, bot: GR, mid: '#3a3f4a', glass: '#262c38', split: 9, sl: [[6, 8], [10, 10]] };
      var fdoor = { frame: DG, top: G, bot: GR, mid: '#3a3f4a', glass: '#262c38', split: 9, sl: [[5, 8], [10, 10]] };
      return bos_green_lrv({
        len: 21.946, h: 12, fill: G, panto: 36, cabs: [4, 4, 9], bog: [14, 36, 68],
        nose: { len: 3, top: [[0, 3.5], [1, 2], [2, 1], [3, 0]], bot: [[0, 11], [1, 11]] },
        car: function (P, x0, T, lead, GL) {
          var i;
          P.paint(x0, T, 88, 1, LG); P.paint(x0, T + 1, 88, 1, GR); P.paint(x0, T + 2, 88, 1, DG);
          P.paint(x0, T + 8, 88, 2, GR); P.paint(x0, T + 10, 88, 1, '#e9ece6'); P.paint(x0, T + 11, 88, 1, DG);
          for (i = 4; i < 28; i++) P.set(x0 + i, T - 1, GR);
          for (i = 30; i < 82; i++) P.set(x0 + i, T - 1, GR);
          for (i = 10; i < 26; i++) P.set(x0 + i, T - 2, LG);
          for (i = 50; i < 72; i++) P.set(x0 + i, T - 2, LG);
          // rear body C (28 px): 2 windows, door, window | bellows | centre T (10 px) | bellows | cab body A (43 px)
          [[3, 5], [9, 5], [24, 4]].forEach(function (w) { bos_green_win(P, x0 + w[0], T, 4, 3, w[1], GL); });
          bos_green_door(P, x0 + 16, T, 6, 5, 11, door);
          bos_green_win(P, x0 + 35, T, 4, 5, 4, GL);
          [[1, 4, 4, 5], [14, 6, 4, 3], [21, 8, 4, 3]].forEach(function (w) { bos_green_win(P, x0 + 45 + w[0], T, w[2], w[3], w[1], GL); });
          bos_green_door(P, x0 + 45 + 6, T, 6, 5, 11, door);
          bos_green_door(P, x0 + 45 + 31, T, 6, 3, 11, fdoor);
          bos_green_win(P, x0 + 45 + 38, T, 4, 3, 1, GL);
          bos_green_bell(P, x0 + 29, 3, T, 12, DG, LG); bos_green_bell(P, x0 + 42, 3, T, 12, DG, LG);
        }
      });
    }
  };

  function drawn(key) { return pix[key] || (pix[key] = V[key].draw()); }
  function overhead(key) { return V[key].kind === 'train' && !V[key].thirdRail; }

  var TS = {
    // url(vehicle) -> plain sprite; url(vehicle, {wires: true}) -> same sprite with the contact wire drawn
    // across the full width at wireY (identical to the plain sprite when overhead() is false)
    url: function (vehicle, opts) {
      var key = lookup(vehicle), wires = !!(opts && opts.wires) && overhead(key), ck = key + (wires ? '|wires' : '');
      if (!cache[ck]) cache[ck] = drawn(key).toURL(wires);
      return cache[ck];
    },
    list: function () { return Object.keys(V); },
    kind: function (vehicle) { return V[lookup(vehicle)].kind; },
    colors: function (vehicle) { var c = V[lookup(vehicle)].colors; return { primary: c.primary, secondary: c.secondary }; },
    overhead: function (vehicle) { return overhead(lookup(vehicle)); },
    // row in the PNG (including its 1 px margin) where the raised pantograph heads meet the contact wire
    wireY: function (vehicle) { var key = lookup(vehicle); return overhead(key) ? drawn(key).wire + 1 : null; }
  };
  window.TrainSprite = TS;
})();
