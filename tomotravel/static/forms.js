// "My data" form: search lists for airports (code, city, airport name or metro area) and for airline / aircraft
// (the datalist's options, matched on any part). Without this script the plain inputs and datalists still work.
(function () {
  'use strict';
  // metro areas: a city name or metro code finds every airport of the area (only codes in the airport table show)
  var METROS = [
    ['New York', 'NYC', 'JFK LGA EWR'], ['Tokyo', 'TYO', 'HND NRT'], ['Osaka', 'OSA', 'KIX ITM UKB'],
    ['Nagoya', '', 'NGO NKM'], ['Sapporo', 'SPK', 'CTS OKD'], ['Seoul', 'SEL', 'ICN GMP'], ['Beijing', 'BJS', 'PEK PKX'],
    ['Shanghai', '', 'PVG SHA'], ['Taipei', '', 'TPE TSA'], ['Bangkok', '', 'BKK DMK'], ['Jakarta', 'JKT', 'CGK HLP'],
    ['Kuala Lumpur', '', 'KUL SZB'], ['London', 'LON', 'LHR LGW STN LTN LCY SEN'], ['Paris', 'PAR', 'CDG ORY BVA'],
    ['Milan', 'MIL', 'MXP LIN BGY'], ['Rome', 'ROM', 'FCO CIA'], ['Stockholm', 'STO', 'ARN BMA NYO'], ['Oslo', '', 'OSL TRF'],
    ['Brussels', '', 'BRU CRL'], ['Moscow', 'MOW', 'SVO DME VKO'], ['Istanbul', '', 'IST SAW'],
    ['Washington', 'WAS', 'IAD DCA BWI'], ['Chicago', 'CHI', 'ORD MDW'], ['San Francisco', '', 'SFO OAK SJC'],
    ['Bay Area', '', 'SFO OAK SJC'], ['Los Angeles', '', 'LAX BUR LGB SNA ONT'], ['Houston', '', 'IAH HOU'],
    ['Dallas', '', 'DFW DAL'], ['Miami', '', 'MIA FLL PBI'], ['South Florida', '', 'MIA FLL PBI'], ['Toronto', 'YTO', 'YYZ YTZ'],
    ['Montreal', 'YMQ', 'YUL'], ['São Paulo', 'SAO', 'GRU CGH VCP'], ['Buenos Aires', 'BUE', 'EZE AEZ'], ['Rio de Janeiro', 'RIO', 'GIG SDU']
  ];
  var MAX = 8, uid = 0, airports = null, loading = null;

  // lower case, accents off, letters and digits only ("São Paulo" -> "saopaulo", "777-300ER" -> "777300er")
  function norm(s) { return String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, ''); }
  function words(s) { return String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter(Boolean); }

  function loadAirports() {
    if (!loading) loading = fetch('/static/airports.json').then(function (r) { return r.json(); }).then(function (rows) {
      var by = {};
      airports = rows.map(function (r) {
        var a = { code: r[0], city: r[1], cc: r[2], name: r[3], size: r[4], metro: [] };
        a.key = norm(a.city + ' ' + a.name); a.w = words(a.city + ' ' + a.name); by[a.code] = a;
        return a;
      });
      METROS.forEach(function (m) {
        m[2].split(' ').forEach(function (c) { if (by[c]) by[c].metro.push(norm(m[0]), m[1].toLowerCase()); });
      });
    }).catch(function () { loading = null; });
    return loading;
  }

  // best first: the exact code, then a metro area, then a city / airport word that starts with what was typed,
  // then anywhere in it; bigger airports first within each
  function findAirports(q) {
    var n = norm(q), ws = words(q), out = [];
    if (!n || !airports) return out;
    airports.forEach(function (a) {
      var s = 0, code = a.code.toLowerCase();
      if (code === n) s = 1000;
      else if (a.metro.some(function (m) { return m && (m === n || (n.length >= 3 && m.indexOf(n) === 0)); })) s = 800;
      else if (norm(a.city).indexOf(n) === 0) s = 600;
      else if (ws.every(function (w) { return a.w.some(function (x) { return x.indexOf(w) === 0; }); })) s = 400;
      else if (n.length >= 3 && code.indexOf(n) === 0) s = 300;
      else if (n.length >= 3 && a.key.indexOf(n) >= 0) s = 200;
      if (s) out.push({ s: s + a.size * 10, a: a });
    });
    out.sort(function (x, y) { return y.s - x.s || (x.a.code < y.a.code ? -1 : 1); });
    return out.slice(0, MAX).map(function (o) {
      var a = o.a, place = a.city + (a.name && a.name !== a.city ? ' · ' + a.name : '') + ', ' + a.cc;
      return { value: a.code, label: a.code, sub: place };
    });
  }

  // every typed piece must appear somewhere in the option ("777 300" finds "Boeing 777-300ER"); starts-with first
  function findInList(opts, q) {
    var ws = String(q).split(/\s+/).map(norm).filter(Boolean);
    if (!ws.length) return opts.slice(0, 50).map(function (o) { return { value: o, label: o }; });
    return opts.map(function (o) {
      var k = norm(o);
      return ws.every(function (w) { return k.indexOf(w) >= 0; }) ? { o: o, s: words(o).some(function (x) { return x.indexOf(ws[0]) === 0; }) ? 1 : 0 } : null;
    }).filter(Boolean).sort(function (a, b) { return b.s - a.s; }).slice(0, 50).map(function (x) { return { value: x.o, label: x.o }; });
  }

  function attach(input, find) {
    var list = document.createElement('ul'), items = [], cur = -1, id = 'srch-' + (++uid);
    list.id = id; list.className = 'srch'; list.setAttribute('role', 'listbox'); list.hidden = true;
    input.parentNode.appendChild(list);
    input.parentNode.classList.add('srch-wrap');
    input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false'); input.setAttribute('aria-controls', id);

    function close() { list.hidden = true; cur = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
    function mark(i) {
      cur = i;
      [].forEach.call(list.children, function (li, j) { li.setAttribute('aria-selected', j === i ? 'true' : 'false'); });
      if (i >= 0) { input.setAttribute('aria-activedescendant', id + '-' + i); list.children[i].scrollIntoView({ block: 'nearest' }); }
      else input.removeAttribute('aria-activedescendant');
    }
    function pick(i) { input.value = items[i].value; close(); input.dispatchEvent(new Event('change', { bubbles: true })); }
    function show() {
      items = find(input.value);
      list.textContent = '';
      items.forEach(function (it, i) {
        var li = document.createElement('li');
        li.id = id + '-' + i; li.setAttribute('role', 'option');
        var b = document.createElement('b'); b.textContent = it.label; li.appendChild(b);
        if (it.sub) { var s = document.createElement('span'); s.textContent = it.sub; li.appendChild(s); }
        li.addEventListener('mousedown', function (e) { e.preventDefault(); pick(i); });
        list.appendChild(li);
      });
      list.hidden = !items.length;
      input.setAttribute('aria-expanded', items.length ? 'true' : 'false');
      mark(items.length && input.value.trim() ? 0 : -1);
    }
    input.addEventListener('input', show);
    input.addEventListener('focus', function () { if (input.value.trim() || input.dataset.search === 'list') show(); });
    input.addEventListener('blur', close);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (list.hidden) { show(); return e.preventDefault(); }
        var d = e.key === 'ArrowDown' ? 1 : -1;
        mark(Math.max(0, Math.min(items.length - 1, cur + d))); e.preventDefault();
      } else if (e.key === 'Enter' && !list.hidden && cur >= 0) { pick(cur); e.preventDefault(); }
      else if (e.key === 'Tab' && !list.hidden && cur >= 0 && input.value.trim()) pick(cur);
      else if (e.key === 'Escape' && !list.hidden) { close(); e.preventDefault(); }
    });
    return show;
  }

  document.querySelectorAll('input[data-search="airport"]').forEach(function (input) {
    var show = attach(input, findAirports);
    // the list loads on first use; a search typed before it arrived runs again once it is in
    input.addEventListener('focus', function () { loadAirports().then(function () { if (document.activeElement === input && input.value.trim()) show(); }); });
  });
  document.querySelectorAll('input[data-search="list"]').forEach(function (input) {
    var dl = document.getElementById(input.getAttribute('list'));
    if (!dl) return;
    var opts = [].map.call(dl.options, function (o) { return o.value; });
    input.removeAttribute('list'); // our list replaces the browser's
    attach(input, function (q) { return findInList(opts, q); });
  });
})();
