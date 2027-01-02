/* Amrabad Tiger Reserve – Basecamp Monitoring Database
 * Static site: reads the Basecampdata Google Sheet live (basecamp master list +
 * daily picture reports), then filters, charts, maps on satellite imagery and
 * builds printable / exportable reports. */
(function () {
  "use strict";
  const CFG = window.BC_CONFIG;
  const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  const LOC = ["division", "range", "section", "beat", "camp"];
  const TIME = ["year", "month"];
  const ALERT_KM = CFG.distanceAlertKm ?? 0.5;
  const RADIUS_KM = CFG.selectRadiusKm ?? 10;

  const state = {
    camps: [], reports: [], rHeaders: [], col: {}, ccol: {},
    fReports: [], fCamps: [], stats: new Map(),
    filters: {}, pending: {}, photo: "", pPhoto: "", search: "", pSearch: "", from: "", to: "", pFrom: "", pTo: "",
    sortKey: null, sortDir: -1, showReports: true, period: null,
  };

  // ---------- helpers ----------
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const norm = (s) => String(s || "").toLowerCase().replace(/[\s._\-()/]+/g, "");
  const natural = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
  const uniq = (arr) => [...new Set(arr.filter((v) => v !== "" && v != null))];
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => `${d.y}-${pad(d.m)}-${pad(d.d)}`;
  const fmtDay = (k) => { if (!k) return ""; const [y, m, d] = k.split("-"); return `${d}/${m}/${y}`; };
  const group = (list, fn) => { const m = new Map(); list.forEach((x) => { const k = fn(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }); return m; };
  const daysIn = (list) => uniq(list.map((r) => r.day)).length;
  const campsIn = (list) => uniq(list.map((r) => r.campKey)).length;
  const staffIn = (list) => uniq(list.map((r) => norm(r.employee))).length;
  /* Posts in the office's cadre order, short or full names; any other post comes last. */
  const CADRE={fielddirector:0,deputydirector:1,dfo:2,districtforestofficer:2,forestdivisionalofficer:3,fdo:3,fro:4,forestrangeofficer:4,deputyrangeofficer:5,dyro:5,fso:6,forestsectionofficer:6,forestbeatofficer:7,fbo:7,abo:7,basecampwatcher:8,watcher:8,campwatcher:8,animaltracker:9,protectionwatcher:10,tigertracker:11,administrativeofficer:12,technicalofficer:13,gisanalysis:14,biologist:15,educationalofficer:16,fieldassistant:17,technicalassistant:18,seniorassistant:19,juniorassistant:20,officesubordinate:21,driver:22,sweeper:23,nightwatchmen:24},cadre=d=>CADRE[String(d||'').toLowerCase().replace(/[^a-z]/g,'')]??99;
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

  function findColumn(headers, aliases) {
    const map = new Map(headers.map((h) => [norm(h), h]));
    for (const a of aliases) if (map.has(norm(a))) return map.get(norm(a));
    for (const a of aliases) {
      const n = norm(a); if (n.length < 4) continue;
      const hit = headers.find((h) => norm(h).startsWith(n)); if (hit) return hit;
    }
    return null;
  }
  function parseCoord(v) {
    const s = String(v ?? "").trim(); if (!s) return NaN;
    const neg = /[SW]/i.test(s) || /^-/.test(s);
    const nums = s.match(/\d+(?:\.\d+)?/g); if (!nums) return NaN;
    let d = parseFloat(nums[0]);
    const isDecimal = /^\s*[NSEW]?\s*-?\d+(?:\.\d+)?\s*°?\s*[NSEW]?\s*$/i.test(s);
    if (!isDecimal && nums.length >= 2) { const m = +nums[1], sec = +(nums[2] || 0); if (m < 60 && sec < 60) d += m / 60 + sec / 3600; }
    return neg ? -d : d;
  }
  // dd/mm/yyyy (sheet format), yyyy-mm-dd, 21-Sep-2026, or anything Date.parse understands.
  function parseDate(v) {
    const s = String(v ?? "").trim(); if (!s) return null;
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return { y: +m[1], m: +m[2], d: +m[3] };
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
    if (m) { let a = +m[1], b = +m[2], y = +m[3]; if (y < 100) y += 2000; if (b > 12 && a <= 12) [a, b] = [b, a]; return { y, m: b, d: a }; }
    m = s.match(/^(\d{1,2})[\s-]([A-Za-z]{3,})[\s-,]*(\d{4})/);
    if (m) { const mi = MONTHS.findIndex((x) => x.toLowerCase().startsWith(m[2].toLowerCase().slice(0, 3))); if (mi >= 0) return { y: +m[3], m: mi + 1, d: +m[1] }; }
    m = s.match(/^Date\((\d+),(\d+),(\d+)/); // gviz raw value
    if (m) return { y: +m[1], m: +m[2] + 1, d: +m[3] };
    const t = Date.parse(s);
    if (!isNaN(t)) { const dt = new Date(t); return { y: dt.getFullYear(), m: dt.getMonth() + 1, d: dt.getDate() }; }
    return null;
  }
  function photoLinks(v) {
    return String(v ?? "").split(/[\s,;|]+/).filter((p) => /^https?:\/\//i.test(p)).map((url) => {
      const id = (url.match(/\/d\/([\w-]{20,})/) || url.match(/[?&]id=([\w-]{20,})/) || [])[1];
      if (id && /google\.com/.test(url)) return { url, thumb: `https://drive.google.com/thumbnail?id=${id}&sz=w800`, big: `https://drive.google.com/thumbnail?id=${id}&sz=w1600`, alt: `https://lh3.googleusercontent.com/d/${id}=w800` };
      return { url, thumb: url, big: url, alt: "" };
    });
  }
  const imgTag = (p, cls, alt = "") => `<img class="pthumb ${cls || ""}" loading="lazy" src="${esc(p.thumb)}" data-alt="${esc(p.alt || "")}" data-big="${esc(p.big)}" data-url="${esc(p.url)}" alt="${esc(alt)}">`;
  function km(aLat, aLon, bLat, bLon) {
    if (![aLat, aLon, bLat, bLon].every(isFinite)) return NaN;
    const R = 6371, t = Math.PI / 180, dLa = (bLat - aLat) * t, dLo = (bLon - aLon) * t;
    const h = Math.sin(dLa / 2) ** 2 + Math.cos(aLat * t) * Math.cos(bLat * t) * Math.sin(dLo / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const okCoord = (lat, lon) => isFinite(lat) && isFinite(lon) && lat !== 0 && lon !== 0;
  // KML text in the "kml" column → [[lat, lon], …] of its LineString(s)
  function parseTrack(kml) {
    const s = String(kml || ""); if (!/<coordinates/i.test(s)) return [];
    const ls = s.match(/<LineString[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/i) || s.match(/<coordinates>([\s\S]*?)<\/coordinates>/i);
    return ls ? ls[1].trim().split(/\s+/).map((t) => t.split(",").map(Number)).filter((a) => isFinite(a[0]) && isFinite(a[1])).map((a) => [a[1], a[0]]) : [];
  }
  const pathKm = (p) => p.reduce((s, q, i) => (i ? s + km(p[i - 1][0], p[i - 1][1], q[0], q[1]) : 0), 0);
  const trackTxt = (r) => (r.track.length > 1 ? `🧭 ${r.trackKm.toFixed(2)} km` : "");

  // ---------- load ----------
  const tabUrl = (tab) => `https://docs.google.com/spreadsheets/d/${CFG.sheetId}/gviz/tq?tqx=out:csv&headers=1&sheet=${encodeURIComponent(tab)}`;
  function loadCsv(url) {
    return new Promise((resolve, reject) => {
      Papa.parse(url + (url.includes("?") ? "&" : "?") + "_=" + Date.now(), {
        download: true, header: true, skipEmptyLines: "greedy", transformHeader: (h) => h.trim(),
        complete: (res) => resolve({ headers: (res.meta.fields || []).filter((f) => f !== ""), rows: res.data }),
        error: (e) => reject(e),
      });
    });
  }
  // Google Visualization JSONP (works without CORS). The header row and the data rows are
  // read as two separate ranges, so Google cannot mistake the first data row for a header
  // or blank out values while guessing column types.
  let jsonpN = 0;
  const gvizUrl = (tab, range, cb) => `https://docs.google.com/spreadsheets/d/${CFG.sheetId}/gviz/tq?tqx=out:json;responseHandler:${cb}&headers=0&sheet=${encodeURIComponent(tab)}&range=${range}&_=${Date.now()}`;
  function gviz(tab, range) {
    return new Promise((resolve, reject) => {
      const cb = "__bcLoad" + ++jsonpN, s = document.createElement("script");
      const timer = setTimeout(() => { cleanup(); reject("timeout"); }, 20000);
      const cleanup = () => { clearTimeout(timer); delete window[cb]; s.remove(); };
      window[cb] = (resp) => {
        cleanup();
        if (!resp || resp.status === "error") return reject((resp && resp.errors && resp.errors[0] && (resp.errors[0].detailed_message || resp.errors[0].message)) || "error");
        resolve(resp.table.rows.map((r) => (r.c || []).map((c) => {
          if (!c || c.v == null) return c && c.f != null ? String(c.f) : "";
          if (typeof c.v === "number") return String(c.v);            // full precision (lat/long)
          if (typeof c.v === "string" && /^Date\(/.test(c.v)) return c.f != null ? String(c.f) : c.v; // dates/times as shown in sheet
          return String(c.v);
        })));
      };
      s.onerror = () => { cleanup(); reject("network"); };
      s.src = gvizUrl(tab, range, cb);
      document.head.appendChild(s);
    });
  }
  async function loadGviz(tab) {
    const [head, body] = await Promise.all([gviz(tab, "A1:AZ1"), gviz(tab, "A2:AZ20000")]);
    const hdr = (head[0] || []).map((h) => String(h).trim());
    const keep = hdr.map((h, i) => [h, i]).filter(([h]) => h);
    const rows = body.filter((r) => r.some((v) => String(v).trim() !== "")).map((r) => Object.fromEntries(keep.map(([h, i]) => [h, r[i] ?? ""])));
    return { headers: keep.map(([h]) => h), rows };
  }
  const loadTab = (tab, override) => (override ? loadCsv(override) : loadGviz(tab).catch(() => loadCsv(tabUrl(tab)))).then(unmerge);

  // Google's sheet reader sometimes glues the first data row onto the header row
  // ("Basecamp_name Turkapally Base Camp", "Latitude 16.341422" …). Split it back into
  // a header and a first row so that row is not lost.
  function unmerge(t) {
    const aliases = Object.values(CFG.columns).flat().concat(["Compt_No", "Location", "Picture", "Picture_url", "Time"])
      .map((a) => a.trim()).sort((x, y) => y.length - x.length);
    let hits = 0;
    const split = t.headers.map((h) => {
      const a = aliases.find((x) => h.toLowerCase().startsWith(x.toLowerCase() + " "));
      if (a) { hits++; return [h.slice(0, a.length), h.slice(a.length + 1).trim()]; }
      return [h, ""];
    });
    if (hits < Math.max(2, t.headers.length / 2)) return t;
    const headers = split.map(([h]) => h), first = {};
    split.forEach(([h, v]) => (first[h] = v));
    const rows = t.rows.map((r) => Object.fromEntries(t.headers.map((old, i) => [headers[i], r[old]])));
    return { headers, rows: [first, ...rows] };
  }

  async function load() {
    setStatus("Loading data from Google Sheet…");
    try {
      const [rep, camps] = await Promise.all([
        loadTab(CFG.reportsTab, CFG.reportsCsvUrl),
        loadTab(CFG.campsTab, CFG.campsCsvUrl).catch(() => ({ headers: [], rows: [] })),
      ]);
      ingest(rep, camps);
    } catch (e) {
      setStatus("Could not load the sheet (" + e + "). Check that it is shared “Anyone with the link – Viewer”.", true);
    }
  }

  function ingest(rep, camps) {
    const col = {}, ccol = {};
    for (const [k, a] of Object.entries(CFG.columns)) { col[k] = findColumn(rep.headers, a); ccol[k] = findColumn(camps.headers, a); }
    state.col = col; state.ccol = ccol; state.rHeaders = rep.headers;

    // master list
    const byKey = new Map();
    camps.rows.forEach((r) => {
      const g = (k) => (ccol[k] ? String(r[ccol[k]] ?? "").trim() : "");
      const name = g("camp"); if (!name) return;
      const key = norm(name); if (byKey.has(key)) return;
      const lat = parseCoord(g("lat")), lon = parseCoord(g("lon"));
      byKey.set(key, { key, camp: name, division: g("division"), range: g("range"), section: g("section"), beat: g("beat"), compt: g("compt"), lat, lon, hasCoord: okCoord(lat, lon), inMaster: true, isCamp: true });
    });

    state.reports = rep.rows.map((r, i) => {
      const g = (k) => (col[k] ? String(r[col[k]] ?? "").trim() : "");
      const name = g("camp"), key = norm(name);
      let c = byKey.get(key);
      if (!c && name) { // basecamp missing from master list: add it from the report row
        c = { key, camp: name, division: g("division"), range: g("range"), section: g("section"), beat: g("beat"), compt: g("compt"), lat: NaN, lon: NaN, hasCoord: false, inMaster: false, isCamp: true };
        byKey.set(key, c);
      }
      const dt = parseDate(g("date"));
      let lat = parseCoord(g("lat")), lon = parseCoord(g("lon"));
      if (lat > 60 && lon < 40) [lat, lon] = [lon, lat];
      const photos = photoLinks(g("photo"));
      const track = parseTrack(g("kml"));
      const photoName = g("photoName");
      const dist = c ? km(lat, lon, c.lat, c.lon) : NaN;
      return {
        i, raw: r, campKey: key, camp: name || "(blank)",
        division: g("division") || (c ? c.division : ""), range: g("range") || (c ? c.range : ""),
        section: g("section") || (c ? c.section : ""), beat: g("beat") || (c ? c.beat : ""),
        year: dt ? String(dt.y) : "", month: dt ? MONTHS[dt.m - 1] : "", day: dt ? ymd(dt) : "",
        time: g("time"), employee: g("employee"), designation: g("designation"), id: g("id"),
        lat, lon, hasCoord: okCoord(lat, lon), dist, photos, photoName, hasPhoto: photos.length > 0 || !!photoName, track, trackKm: track.length > 1 ? pathKm(track) : 0,
        sortKey: (dt ? ymd(dt) : "0000") + " " + (g("time") || ""), search: Object.values(r).join(" ").toLowerCase(),
      };
    });
    if (!col.camp) state.reports = [];
    // Basecamp without coordinates in the master list: use its first report's location.
    byKey.forEach((c) => { if (!c.hasCoord) { const r = state.reports.find((x) => x.campKey === c.key && x.hasCoord); if (r) { c.lat = r.lat; c.lon = r.lon; c.hasCoord = true; c.approx = true; } } });
    state.camps = [...byKey.values()].sort((a, b) => natural(a.division, b.division) || natural(a.range, b.range) || natural(a.camp, b.camp));
    // Only the signed-in officer's own beat, section, range or division (atr-dbms/assets/atr-guard.js). A basecamp is
    // placed by its position on the map, else by its written beat; its reports go with it.
    if (window.ATRScope && !ATRScope.all) {
      const mine = new Set();
      state.camps = state.camps.filter((c) => ATRScope.covers(c.hasCoord ? { lat: c.lat, lon: c.lon } : c) && mine.add(c.key));
      state.reports = state.reports.filter((r) => mine.has(r.campKey));
      state.reports.forEach((r, i) => (r.i = i));
    }

    buildFilterFields(); buildPivotFields(); fillEntryCamps();
    applyFilters(true);
    const ts = new Date().toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
    // in the ATR-DBMS app: says so when the reports are the copy saved on the phone
    const saved = (window.ATR_SAVED && !CFG.reportsCsvUrl && ATR_SAVED(gvizUrl(CFG.reportsTab, "A2:AZ20000", "__cb"))) || "";
    setStatus(saved ? `${saved} · ${state.camps.length} basecamps · ${state.reports.length} reports` : `● Live · ${state.camps.length} basecamps · ${state.reports.length} reports · synced ${ts}`);
    const missing = ["camp", "date", "lat", "lon"].filter((k) => !col[k]).map((k) => k === "camp" ? "Basecamp name" : k === "date" ? "Picture date" : k);
    const notInMaster = state.camps.filter((c) => !c.inMaster).map((c) => c.camp);
    showBanner([
      missing.length ? `Columns not found in the <b>${esc(CFG.reportsTab)}</b> tab: <b>${esc(missing.join(", "))}</b>. Add the header names in config.js → columns.` : "",
      !camps.rows.length ? `The basecamp master tab <b>${esc(CFG.campsTab)}</b> could not be read; non-reporting basecamps cannot be shown.` : "",
      notInMaster.length ? `Reports name basecamps that are not in the <b>${esc(CFG.campsTab)}</b> tab: <b>${esc(notInMaster.join(", "))}</b>. Check the spelling or add them there.` : "",
    ].filter(Boolean).join("<br>"));
  }

  function setStatus(msg, warn) { const el = $("#status"); el.textContent = msg; el.classList.toggle("warn", !!warn); if (warn) showBanner(esc(msg)); }
  function showBanner(html) {
    let b = $("#banner");
    if (!b) { b = document.createElement("div"); b.id = "banner"; b.className = "banner no-print"; $(".content").prepend(b); }
    b.innerHTML = html; b.hidden = !html;
  }

  // ---------- filters ----------
  function buildFilterFields() {
    const host = $("#filterFields"); host.innerHTML = "";
    CFG.filterOrder.forEach((k) => host.insertAdjacentHTML("beforeend", `<div class="field"><label for="f_${k}">${esc(CFG.labels[k])}</label><select id="f_${k}" data-key="${k}"></select></div>`));
    host.querySelectorAll("select").forEach((sel) => sel.addEventListener("change", () => { state.pending[sel.dataset.key] = sel.value; refreshOptions(); markDirty(); }));
  }
  function locOk(x, f, skip) { for (const k of LOC) if (k !== skip && f[k] && x[k] !== f[k]) return false; return true; }
  function timeOk(r, f, skip, from, to) {
    for (const k of TIME) if (k !== skip && f[k] && r[k] !== f[k]) return false;
    if (from && (!r.day || r.day < from)) return false;
    if (to && (!r.day || r.day > to)) return false;
    return true;
  }
  function repOk(r, f, skip, P) {
    if (!locOk(r, f, skip) || !timeOk(r, f, skip, P.from, P.to)) return false;
    if (P.photo === "with" && !r.hasPhoto) return false;
    if (P.photo === "without" && r.hasPhoto) return false;
    if (P.search && !r.search.includes(P.search)) return false;
    return true;
  }
  const applied = () => ({ f: state.filters, from: state.from, to: state.to, photo: state.photo, search: state.search });
  const pendingP = () => ({ f: state.pending, from: state.pFrom, to: state.pTo, photo: state.pPhoto, search: state.pSearch });

  function refreshOptions() {
    const P = pendingP();
    for (const k of CFG.filterOrder) {
      const sel = $("#f_" + k); if (!sel) continue;
      const reps = state.reports.filter((r) => repOk(r, P.f, k, P));
      const counts = {}; reps.forEach((r) => { counts[r[k]] = (counts[r[k]] || 0) + 1; });
      let vals = uniq(reps.map((r) => r[k]));
      if (LOC.includes(k)) vals = uniq([...vals, ...state.camps.filter((c) => locOk(c, P.f, k)).map((c) => c[k])]);
      vals.sort(k === "month" ? (a, b) => MONTHS.indexOf(a) - MONTHS.indexOf(b) : k === "year" ? (a, b) => natural(b, a) : natural);
      const cur = P.f[k] || "";
      if (cur && !vals.includes(cur)) vals.unshift(cur);
      sel.innerHTML = `<option value="">All (${vals.length})</option>` + vals.map((v) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(v)} (${counts[v] || 0})</option>`).join("");
      sel.classList.toggle("set", !!cur);
    }
  }
  function markDirty() {
    const a = applied(), p = pendingP();
    $("#applyBtn").classList.toggle("pulse", JSON.stringify(a) !== JSON.stringify(p));
  }
  function commitFilters() {
    state.filters = { ...state.pending }; state.photo = state.pPhoto; state.search = state.pSearch; state.from = state.pFrom; state.to = state.pTo;
    applyFilters(true); markDirty();
  }

  // Reporting period (for compliance %): the date range, else the month/year chosen, else first → last report.
  function computePeriod(list) {
    const today = new Date(), tk = ymd({ y: today.getFullYear(), m: today.getMonth() + 1, d: today.getDate() });
    let a = state.from, b = state.to;
    const f = state.filters;
    if (!a && !b && f.year) {
      const mi = f.month ? MONTHS.indexOf(f.month) + 1 : 0;
      a = mi ? `${f.year}-${pad(mi)}-01` : `${f.year}-01-01`;
      b = mi ? `${f.year}-${pad(mi)}-${pad(new Date(+f.year, mi, 0).getDate())}` : `${f.year}-12-31`;
    }
    const allDays = list.map((r) => r.day).filter(Boolean).sort();
    if (!a) a = allDays[0] || tk;
    if (!b) b = allDays[allDays.length - 1] || tk;
    if (b > tk && a <= tk) b = tk;
    const days = [];
    const d = new Date(a + "T00:00:00"), end = new Date(b + "T00:00:00");
    for (let n = 0; d <= end && n < 3700; n++, d.setDate(d.getDate() + 1)) days.push(ymd({ y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }));
    return { from: a, to: b, days };
  }

  function applyFilters(fit) {
    const P = applied();
    state.fReports = state.reports.filter((r) => repOk(r, P.f, null, P)).sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.i - b.i));
    state.fCamps = state.camps.filter((c) => locOk(c, P.f, null));
    state.period = computePeriod(state.fReports);
    const g = group(state.fReports, (r) => r.campKey);
    state.stats = new Map(state.fCamps.map((c) => {
      const l = g.get(c.key) || [];
      const last = l[l.length - 1];
      const d = daysIn(l);
      return [c.key, { n: l.length, days: d, staff: staffIn(l), last, list: l, comp: pct(d, state.period.days.length), photos: l.filter((r) => r.photos.length) }];
    }));
    refreshOptions(); renderApplied(); renderKpis(); renderCharts(); renderLatest(); renderMaps(fit); renderCamps();
    renderReport(); renderRegister(); renderPivot(); renderRecords();
  }
  const st = (c) => state.stats.get(c.key) || { n: 0, days: 0, staff: 0, comp: 0, list: [], photos: [] };
  const reporting = () => state.fCamps.filter((c) => st(c).n > 0);

  function filterParts() {
    const p = CFG.filterOrder.filter((k) => state.filters[k]).map((k) => [CFG.labels[k], state.filters[k]]);
    if (state.from) p.push(["From", fmtDay(state.from)]);
    if (state.to) p.push(["To", fmtDay(state.to)]);
    if (state.photo) p.push(["Photo", state.photo === "with" ? "With photo" : "Without photo"]);
    if (state.search) p.push(["Search", state.search]);
    return p;
  }
  const filterSummary = () => { const p = filterParts(); return p.length ? p.map(([a, b]) => `${a}: ${b}`).join(" · ") : "All basecamps, all dates"; };
  const periodText = () => `${fmtDay(state.period.from)} to ${fmtDay(state.period.to)} (${state.period.days.length} days)`;
  function renderApplied() {
    const p = filterParts();
    $("#applied").innerHTML = `<b>Applied:</b> ` + (p.length ? p.map(([a, b]) => `<span class="chip"><small>${esc(a)}</small> ${esc(b)}</span>`).join("") : `<span class="muted">No filters – all basecamps, all dates.</span>`);
    const crumb = `<b>${state.fCamps.length}</b> basecamps · <b>${state.fReports.length}</b> reports · period ${esc(periodText())}`;
    document.querySelectorAll("[data-crumb]").forEach((el) => (el.innerHTML = crumb));
  }

  function kpiData() {
    const f = state.fReports, rc = reporting().length, tot = state.fCamps.length;
    const away = f.filter((r) => r.dist > ALERT_KM).length;
    const avgComp = tot ? Math.round(state.fCamps.reduce((s, c) => s + st(c).comp, 0) / tot) : 0;
    return [
      ["Basecamps", tot, "⛺", "c1"],
      ["Reporting", rc, "✔", "c2"],
      ["Not reporting", tot - rc, "⚠", "c4"],
      ["Reports received", f.length, "📷", "c3"],
      ["Staff reporting", staffIn(f), "👤", "c5"],
      ["Avg. compliance", avgComp + "%", "📈", "c8"],
      ["Days in period", state.period.days.length, "📅", "c6"],
      [`Taken > ${ALERT_KM} km from camp`, away, "📍", "c7"],
    ];
  }
  function renderKpis() {
    $("#kpis").innerHTML = kpiData().map(([l, v, ic, c]) => `<div class="kpi ${c}"><div class="kpi-ic">${ic}</div><div><b>${v}</b><span>${esc(l)}</span></div></div>`).join("");
  }

  // ---------- charts ----------
  const charts = {};
  const C = { green: "#2e7d32", orange: "#ef8a17", teal: "#00796b", red: "#c62828", grid: "#e6e9e1", ink: "#44503f", light: "#b9c4b2" };
  const legendTop = { display: true, position: "top", align: "end", labels: { color: C.ink, boxWidth: 12 } };
  function chart(id, cfg) { if (!window.Chart) return; if (charts[id]) charts[id].destroy(); charts[id] = new Chart(document.getElementById(id), cfg); }
  function baseOpts(extra = {}) {
    return Object.assign({ responsive: true, maintainAspectRatio: false, animation: { duration: 300 },
      plugins: { legend: { display: false }, tooltip: { backgroundColor: "#1b2f17" } },
      scales: { x: { grid: { display: false }, ticks: { color: C.ink } }, y: { beginAtZero: true, grid: { color: C.grid }, ticks: { color: C.ink, precision: 0 } } } }, extra);
  }
  const doughnut = (labels, data, colors) => ({ type: "doughnut", data: { labels, datasets: [{ data, backgroundColor: colors, borderColor: "#fff", borderWidth: 2 }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: "58%", plugins: { legend: { position: "right", labels: { color: C.ink, boxWidth: 12 } } } } });
  function renderCharts() {
    const f = state.fReports, days = state.period.days;
    // trend: day-wise (or month-wise for long periods)
    const monthly = days.length > 120;
    const key = (d) => (monthly ? d.slice(0, 7) : d);
    const keys = uniq(days.map(key));
    const g = group(f, (r) => key(r.day));
    const lab = (k) => monthly ? MONTHS[+k.slice(5, 7) - 1].slice(0, 3) + " " + k.slice(0, 4) : fmtDay(k).slice(0, 5);
    $("#trendNote").textContent = monthly ? "· grouped by month (long period)" : "· " + periodText();
    chart("chTrend", { type: "bar", data: { labels: keys.map(lab), datasets: [
      { type: "line", label: "Basecamps reporting", data: keys.map((k) => campsIn(g.get(k) || [])), borderColor: C.orange, backgroundColor: C.orange, pointRadius: 2, tension: 0.25 },
      { label: "Reports", data: keys.map((k) => (g.get(k) || []).length), backgroundColor: C.green, borderRadius: 3, maxBarThickness: 30 },
    ] }, options: baseOpts({ plugins: { legend: legendTop } }) });
    const rc = reporting().length;
    chart("chStatus", doughnut(["Reporting", "Not reporting"], [rc, state.fCamps.length - rc], [C.green, C.red]));
    const dg = group(f, (r) => r.designation || "Not recorded"); const dk = [...dg.keys()].sort((a, b) => cadre(a) - cadre(b) || dg.get(b).length - dg.get(a).length);
    chart("chDesig", doughnut(dk, dk.map((k) => dg.get(k).length), ["#2e7d32", "#ef8a17", "#00796b", "#8d6e63", "#3f51b5", "#c0ca33", "#ad1457", "#90a4ae"]));
    const mg = group(f, (r) => r.day.slice(0, 7)); const mk = [...mg.keys()].filter(Boolean).sort();
    chart("chMonth", { type: "bar", data: { labels: mk.map((k) => MONTHS[+k.slice(5, 7) - 1].slice(0, 3) + " " + k.slice(0, 4)), datasets: [{ label: "Reports", data: mk.map((k) => mg.get(k).length), backgroundColor: C.teal, borderRadius: 4, maxBarThickness: 40 }] }, options: baseOpts() });
    const rk = uniq(state.fCamps.map((c) => c.range)).sort(natural);
    chart("chRange", { type: "bar", data: { labels: rk, datasets: [
      { label: "Basecamps", data: rk.map((k) => state.fCamps.filter((c) => c.range === k).length), backgroundColor: C.light, borderRadius: 4, maxBarThickness: 30 },
      { label: "Reporting", data: rk.map((k) => state.fCamps.filter((c) => c.range === k && st(c).n).length), backgroundColor: C.green, borderRadius: 4, maxBarThickness: 30 },
      { label: "Reports (right axis)", data: rk.map((k) => f.filter((r) => r.range === k).length), backgroundColor: C.orange, borderRadius: 4, maxBarThickness: 30, yAxisID: "y2" },
    ] }, options: baseOpts({ plugins: { legend: legendTop }, scales: { x: { grid: { display: false }, ticks: { color: C.ink } }, y: { beginAtZero: true, grid: { color: C.grid }, ticks: { color: C.ink, precision: 0 }, title: { display: true, text: "Basecamps", color: C.ink } },
      y2: { position: "right", beginAtZero: true, grid: { display: false }, ticks: { color: C.orange, precision: 0 }, title: { display: true, text: "Reports", color: C.orange } } } }) });
    const ck = state.fCamps.slice().sort((a, b) => st(b).n - st(a).n || natural(a.camp, b.camp));
    const box = $("#chCamp").parentElement; box.style.height = Math.max(320, ck.length * 20 + 60) + "px";
    chart("chCamp", { type: "bar", data: { labels: ck.map((c) => c.camp), datasets: [
      { label: "Reports", data: ck.map((c) => st(c).n), backgroundColor: ck.map((c) => (st(c).n ? C.green : C.red)), maxBarThickness: 16 },
    ] }, options: baseOpts({ indexAxis: "y", scales: { x: { beginAtZero: true, grid: { color: C.grid }, ticks: { precision: 0, color: C.ink } }, y: { grid: { display: false }, ticks: { color: C.ink, autoSkip: false, font: { size: 11 } } } } }) });
  }

  const distTxt = (r) => (isFinite(r.dist) ? (r.dist > ALERT_KM ? `<span class="badge no">${r.dist.toFixed(2)} km</span>` : `${r.dist.toFixed(2)} km`) : "");
  function renderLatest() {
    const list = state.fReports.slice(-10).reverse();
    $("#latest").innerHTML = list.length ? `<table class="data"><thead><tr><th>Date</th><th>Time</th><th>Basecamp</th><th>Range</th><th>Beat</th><th>Employee</th><th>Designation</th><th>From camp</th><th>Photo</th><th>Edit / Delete</th></tr></thead><tbody>${
      list.map((r) => `<tr data-i="${r.i}" class="go"><td>${esc(fmtDay(r.day))}</td><td>${esc(r.time)}</td><td><b>${esc(r.camp)}</b></td><td>${esc(r.range)}</td><td>${esc(r.beat)}</td><td>${esc(r.employee)}</td><td>${esc(r.designation)}</td><td>${distTxt(r)}</td><td>${r.photos[0] ? imgTag(r.photos[0], "rthumb") : '<span class="badge no">No</span>'}</td><td class="row-act">${rowActs(r)}</td></tr>`).join("")}</tbody></table>`
      : `<p class="muted pad">No reports for this selection.</p>`;
  }

  // ---------- maps ----------
  // popups fit the phone screen
  const POP = () => { const w = Math.min(380, window.innerWidth - 60); return { maxWidth: w, minWidth: Math.min(300, w), autoPanPadding: [10, 10] }; };
  let map, campLayer, repLayer, selLayer, trackLayer;
  function baseLayers() {
    return {
      "Google Satellite (labels)": L.tileLayer("https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}", { subdomains: "0123", maxZoom: 21, attribution: "Imagery © Google" }),
      "Google Satellite": L.tileLayer("https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}", { subdomains: "0123", maxZoom: 21, attribution: "Imagery © Google" }),
      "Google Terrain": L.tileLayer("https://mt{s}.google.com/vt/lyrs=p&x={x}&y={y}&z={z}", { subdomains: "0123", maxZoom: 21, attribution: "Map © Google" }),
      "Esri World Imagery": L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, attribution: "Imagery © Esri" }),
      "OpenStreetMap": L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }),
    };
  }
  function initMaps() {
    if (!window.L) return;
    map = L.map("map").setView(CFG.mapCenter, CFG.mapZoom);
    const bl = baseLayers(); bl["Google Satellite (labels)"].addTo(map);
    const View = L.Control.extend({ onAdd() {
      const d = L.DomUtil.create("div", "leaflet-bar map-view");
      d.innerHTML = `<button type="button" id="fullBtn" aria-pressed="false">⛶ Full screen</button><button type="button" id="mapFilterBtn">⚲ Show filter</button>`;
      L.DomEvent.disableClickPropagation(d); return d;
    } });
    map.addControl(new View({ position: "topright" }));
    $("#fullBtn").addEventListener("click", () => setFull(!isFull()));
    $("#mapFilterBtn").addEventListener("click", () => setFilterHidden(!filterHidden()));
    // the map box changes size with full screen, the filter bar and phone rotation
    if (window.ResizeObserver) new ResizeObserver(() => map.invalidateSize()).observe($("#map"));
    L.control.layers(bl).addTo(map);
    L.control.scale({ imperial: false }).addTo(map);
    repLayer = L.markerClusterGroup ? L.markerClusterGroup({ maxClusterRadius: 30, disableClusteringAtZoom: 16 }) : L.layerGroup();
    map.addLayer(repLayer);
    trackLayer = L.layerGroup().addTo(map);
    campLayer = L.layerGroup().addTo(map);
    selLayer = L.layerGroup().addTo(map);
    const Ctl = L.Control.extend({ onAdd() {
      const d = L.DomUtil.create("div", "leaflet-bar map-toggle");
      d.innerHTML = `<b class="mt-h">Map options</b><div class="mt-body"><label><input type="checkbox" id="repToggle" checked> Report photo locations</label><label><input type="checkbox" id="lblToggle"> Basecamp names</label><b class="mt-sub">Boundaries</b><label><input type="checkbox" data-bnd="ranges"> Range boundaries</label><label><input type="checkbox" data-bnd="beats"> Beat boundaries</label><label><input type="checkbox" data-bnd="compartments"> Compartment boundaries</label><div class="small muted" id="bndMsg"></div><b class="mt-sub">Other</b><label><input type="checkbox" id="radToggle" checked> ${RADIUS_KM} km circle on selected basecamp</label><button class="btn sm" id="selClear" hidden>✖ Clear selection</button></div>`;
      L.DomEvent.disableClickPropagation(d); return d;
    } });
    map.addControl(new Ctl({ position: "topleft" }));
    $("#repToggle").addEventListener("change", (e) => { state.showReports = e.target.checked; renderMaps(false); });
    $("#lblToggle").addEventListener("change", (e) => { state.labels = e.target.checked; renderMaps(false); });
    initBoundaries();
    $("#radToggle").addEventListener("change", (e) => { state.noRadius = !e.target.checked; drawSelection(false); });
    $("#selClear").addEventListener("click", () => { state.selKey = null; renderMaps(false); });
    initKml();
    map.on("popupopen", (e) => e.popup.getElement().querySelectorAll("img.pthumb").forEach((im) => {
      im.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); openLightbox(im); });
    }));
    // phones: panels start closed (tap the heading to open) so they do not cover the map
    const small = window.matchMedia("(max-width: 760px)").matches;
    document.querySelectorAll("#map .map-toggle").forEach((c) => {
      c.classList.toggle("open", !small);
      c.querySelector(".mt-h").addEventListener("click", () => c.classList.toggle("open"));
    });
    $("#mapNote").classList.toggle("collapsed", small);
    $("#mapNote").addEventListener("click", (e) => { if (e.target.closest("[data-lgtoggle]")) $("#mapNote").classList.toggle("collapsed"); });
  }
  function campIcon(c) {
    const s = st(c), cls = s.n ? "ok" : "no";
    if (c.key === selectedKey()) return L.divIcon({ className: "camp-pin sel " + cls, html: `<b class="halo"></b><div><span>⛺</span></div><em>${esc(c.camp)}</em>`, iconSize: [40, 50], iconAnchor: [20, 48], popupAnchor: [0, -44] });
    return L.divIcon({ className: "camp-pin " + cls, html: `<div><span>⛺</span></div>${state.labels ? `<em>${esc(c.camp)}</em>` : ""}`, iconSize: [30, 38], iconAnchor: [15, 36], popupAnchor: [0, -32] });
  }
  function campPopup(c) {
    const s = st(c), last = s.last;
    const pics = s.photos.slice(-4).reverse().map((r) => imgTag(r.photos[0], "pop-img", c.camp + " " + fmtDay(r.day))).join("");
    return `<div class="popup">
      <div class="pop-h" style="--c:${s.n ? "#2e7d32" : "#c62828"}">${esc(c.camp)}<small>${s.n ? "Reporting" : "No report in period"}</small></div>
      <div class="coords">${c.hasCoord ? `${c.lat.toFixed(5)}° N, ${c.lon.toFixed(5)}° E${c.approx ? " (from report)" : ""} · <a target="_blank" rel="noopener" href="https://www.google.com/maps?q=${c.lat},${c.lon}&t=k">Google Maps ↗</a>` : "No coordinates"}</div>
      ${pics ? `<div class="pgal">${pics}</div><div class="pcap">Latest photos · click to enlarge</div>` : `<div class="nophoto">No photos in this period</div>`}
      <table>
        <tr><th>Division</th><td>${esc(c.division)}</td></tr><tr><th>Range</th><td>${esc(c.range)}</td></tr>
        <tr><th>Section</th><td>${esc(c.section)}</td></tr><tr><th>Beat</th><td>${esc(c.beat)}</td></tr>
        <tr><th>Reports</th><td>${s.n}</td></tr><tr><th>Days reported</th><td>${s.days} of ${state.period.days.length} (${s.comp}%)</td></tr>
        <tr><th>Last report</th><td>${last ? esc(fmtDay(last.day) + " " + last.time + " · " + last.employee) : "–"}</td></tr>
      </table>
      ${c.key === selectedKey() && state.nearList && !state.noRadius ? `<div class="pcap"><b>Basecamps within ${RADIUS_KM} km:</b> ${state.nearList.length ? state.nearList.map(([n, d]) => `${esc(n)} (${d.toFixed(1)} km)`).join(", ") : "none"}</div>` : ""}
      <div class="pop-act"><button class="btn sm" data-campf="${esc(c.camp)}">Show only this basecamp</button></div></div>`;
  }
  function repPopup(r) {
    const skip = new Set([state.col.photo, state.col.photoName, state.col.lat, state.col.lon, state.col.kml].filter(Boolean));
    const rows = state.rHeaders.filter((h) => !skip.has(h) && String(r.raw[h] ?? "").trim() !== "").map((h) => `<tr><th>${esc(h)}</th><td>${esc(r.raw[h])}</td></tr>`).join("");
    const pics = r.photos.map((p) => imgTag(p, "pop-img", r.camp)).join("");
    return `<div class="popup">
      <div class="pop-h" style="--c:#ef8a17">${esc(r.camp)}<small>${esc(fmtDay(r.day))} ${esc(r.time)}</small></div>
      <div class="coords">${r.lat.toFixed(5)}° N, ${r.lon.toFixed(5)}° E${isFinite(r.dist) ? ` · ${r.dist.toFixed(2)} km from basecamp` : ""} · <a target="_blank" rel="noopener" href="https://www.google.com/maps?q=${r.lat},${r.lon}&t=k">Google Maps ↗</a></div>
      ${pics ? `<div class="pgal">${pics}</div><div class="pcap">Tap photo to view full size</div>` : `<div class="nophoto">No photo link</div>`}
      ${r.track.length > 1 ? `<div class="pop-act"><span class="badge ok">🧭 Patrol track ${r.trackKm.toFixed(2)} km · ${r.track.length} points</span><button class="btn sm" data-kml="${r.i}">⬇ KML</button></div>` : ""}
      <table>${rows}</table></div>`;
  }
  function renderMaps(fit) {
    if (!map) return;
    campLayer.clearLayers(); repLayer.clearLayers(); trackLayer.clearLayers();
    const pts = [];
    state.fCamps.filter((c) => c.hasCoord).forEach((c) => {
      const m = L.marker([c.lat, c.lon], { icon: campIcon(c), zIndexOffset: c.key === selectedKey() ? 2000 : 500 }).bindPopup(() => campPopup(c), POP());
      m.on("click", () => { if (state.selKey !== c.key) { state.selKey = c.key; renderMaps(false); drawSelection(false); } });
      m.bindTooltip(esc(c.camp) + ` · ${st(c).n} reports`);
      campLayer.addLayer(m); pts.push([c.lat, c.lon]);
    });
    if (state.showTracks === true) state.fReports.filter((r) => r.track.length > 1).forEach((r) => {
      const pl = L.polyline(r.track, { color: "#e040fb", weight: 4, opacity: 0.9 });
      pl.bindPopup(() => repPopup(r), POP()).bindTooltip(`🧭 ${esc(r.camp)} · ${esc(fmtDay(r.day))} · ${esc(r.employee)} · ${r.trackKm.toFixed(2)} km`, { sticky: true });
      trackLayer.addLayer(pl); trackLayer.addLayer(L.circleMarker(r.track[0], { radius: 5, color: "#fff", weight: 2, fillColor: "#2e7d32", fillOpacity: 1, interactive: false }));
      r.track.forEach((p) => pts.push(p));
    });
    if (state.showReports) state.fReports.filter((r) => r.hasCoord).forEach((r) => {
      const m = L.circleMarker([r.lat, r.lon], { radius: 6, weight: 2, color: r.dist > ALERT_KM ? "#c62828" : "#fff", fillColor: "#ef8a17", fillOpacity: 0.95 });
      m.bindPopup(() => repPopup(r), POP()).bindTooltip(esc(r.camp) + " · " + esc(fmtDay(r.day)) + " · " + esc(r.employee));
      repLayer.addLayer(m); pts.push([r.lat, r.lon]);
    });
    const noCoord = state.fCamps.filter((c) => !c.hasCoord).length, rc = reporting().length;
    $("#mapNote").innerHTML = `<div class="lg-title" data-lgtoggle>Legend <span class="lg-car"></span></div><div class="lg-body">
      <div class="lgx"><span class="camp-dot ok">⛺</span> Basecamp reporting (${rc})</div>
      <div class="lgx"><span class="camp-dot no">⛺</span> Basecamp not reporting (${state.fCamps.length - rc})</div>
      <div class="lgx"><span class="rep-dot"></span> Report photo location (${state.fReports.filter((r) => r.hasCoord).length})</div>
      <div class="lgx"><span class="rep-dot far"></span> Photo taken &gt; ${ALERT_KM} km from basecamp</div>
      ${noCoord ? `<div class="warn">${noCoord} basecamp(s) without coordinates</div>` : ""}
      <div class="muted small">Period: ${esc(periodText())}</div></div>`;
    state.lastBounds = pts.length ? L.latLngBounds(pts) : null;
    const sel = selectedCamp();
    if (sel && fit) state.lastBounds = L.latLng(sel.lat, sel.lon).toBounds(RADIUS_KM * 2000 * 1.05);
    drawSelection(false);
    if (fit && state.lastBounds) { state.fitMain = true; fitVisible(); }
  }
  // Selected basecamp: chosen in the Basecamp name filter, or by clicking its pin / Map button.
  function selectedKey() {
    if (state.filters.camp) return norm(state.filters.camp);
    return state.fCamps.some((c) => c.key === state.selKey) ? state.selKey : null;
  }
  function selectedCamp() { const k = selectedKey(); const c = k && state.camps.find((x) => x.key === k); return c && c.hasCoord ? c : null; }
  function drawSelection(zoom) {
    if (!map) return;
    selLayer.clearLayers();
    const c = selectedCamp();
    $("#selClear").hidden = !(c && !state.filters.camp);
    if (!c) return;
    const r = RADIUS_KM * 1000;
    if (!state.noRadius) {
      const style = { radius: r, color: "#ffd400", weight: 3, dashArray: "8 6", fillColor: "#ffd400", fillOpacity: 0.08, interactive: false };
      selLayer.addLayer(L.circle([c.lat, c.lon], style));
      // neighbouring basecamps inside the circle (shown even when the filter hides them)
      const shown = new Set(state.fCamps.map((x) => x.key));
      const near = state.camps.filter((x) => x.key !== c.key && x.hasCoord && km(c.lat, c.lon, x.lat, x.lon) <= RADIUS_KM);
      const edge = L.latLng(c.lat + RADIUS_KM / 111.32, c.lon);
      selLayer.addLayer(L.marker(edge, { interactive: false, icon: L.divIcon({ className: "rad-lbl", html: `<span>${RADIUS_KM} km radius around ${esc(c.camp)} · ${near.length} other basecamp(s) inside</span>`, iconSize: [0, 0] }) }));
      near.forEach((x) => {
        const d = km(c.lat, c.lon, x.lat, x.lon).toFixed(1);
        selLayer.addLayer(shown.has(x.key)
          ? L.circleMarker([x.lat, x.lon], { radius: 18, color: "#ffd400", weight: 2, fill: false, interactive: false })
          : L.circleMarker([x.lat, x.lon], { radius: 7, color: "#ffd400", weight: 2, fillColor: "#fff", fillOpacity: 0.9 }).bindTooltip(`${esc(x.camp)} · ${d} km`));
      });
      state.nearList = near.map((x) => [x.camp, km(c.lat, c.lon, x.lat, x.lon)]).sort((p, q) => p[1] - q[1]);
    }
    if (zoom) map.fitBounds(L.latLng(c.lat, c.lon).toBounds(r * 2.1));
  }
  function fitVisible() {
    if (!state.lastBounds) return;
    if ($("#view-map").classList.contains("active") && state.fitMain) { state.fitMain = false; map.invalidateSize(); map.fitBounds(state.lastBounds, { maxZoom: 15, padding: [30, 30] }); }
  }

  // ---------- KML / KMZ overlays ----------
  const KML_COLORS = ["#ffeb3b", "#00e5ff", "#ff4081", "#76ff03", "#ff9100", "#e040fb", "#ffffff"];
  const kmlLayers = []; // {id, name, layer, color, on}
  function kmlColor(c) { // KML aabbggrr → #rrggbb
    const m = /^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec((c || "").trim());
    return m ? `#${m[4]}${m[3]}${m[2]}` : null;
  }
  function parseCoordsText(t) {
    return (t || "").trim().split(/\s+/).map((x) => x.split(",").map(Number)).filter((a) => a.length >= 2 && isFinite(a[0]) && isFinite(a[1])).map((a) => [a[1], a[0]]);
  }
  function kmlToLayer(text, color) {
    const doc = new DOMParser().parseFromString(text, "text/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error("This file is not valid KML.");
    const styles = {};
    [...doc.getElementsByTagName("Style")].forEach((st) => {
      const id = st.getAttribute("id"); if (!id) return;
      const lc = st.querySelector("LineStyle > color"), pc = st.querySelector("PolyStyle > color");
      styles["#" + id] = { line: lc && kmlColor(lc.textContent), poly: pc && kmlColor(pc.textContent) };
    });
    [...doc.getElementsByTagName("StyleMap")].forEach((sm) => {
      const id = sm.getAttribute("id"); const n = [...sm.getElementsByTagName("Pair")].find((p) => (p.querySelector("key") || {}).textContent === "normal");
      const u = n && n.querySelector("styleUrl"); if (id && u && styles[u.textContent.trim()]) styles["#" + id] = styles[u.textContent.trim()];
    });
    const fg = L.featureGroup(); let count = 0;
    [...doc.getElementsByTagName("Placemark")].forEach((pm) => {
      const name = (pm.querySelector("name") || {}).textContent || "";
      const descEl = pm.querySelector("description");
      const data = [...pm.querySelectorAll("ExtendedData Data, ExtendedData SimpleData")].map((d) => [d.getAttribute("name"), (d.querySelector("value") || d).textContent.trim()]).filter((x) => x[1]);
      const su = (pm.querySelector("styleUrl") || {}).textContent; const st = (su && styles[su.trim()]) || {};
      const lineCol = st.line || color, fillCol = st.poly || color;
      const popup = `<div class="popup"><div class="pop-h" style="--c:${lineCol}">${esc(name || "Feature")}</div>` +
        (data.length ? `<table>${data.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table>` : "") +
        (descEl && !data.length ? `<div class="kdesc">${esc(descEl.textContent.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).slice(0, 600)}</div>` : "") + `</div>`;
      const add = (ly) => { ly.bindPopup(popup, { maxWidth: 340 }); if (name) ly.bindTooltip(esc(name), { sticky: true }); fg.addLayer(ly); count++; };
      [...pm.getElementsByTagName("Polygon")].forEach((pg) => {
        const outer = parseCoordsText((pg.querySelector("outerBoundaryIs coordinates") || {}).textContent);
        const inner = [...pg.querySelectorAll("innerBoundaryIs coordinates")].map((c) => parseCoordsText(c.textContent));
        if (outer.length > 2) add(L.polygon([outer, ...inner], { color: lineCol, weight: 2.5, fillColor: fillCol, fillOpacity: 0.08 }));
      });
      [...pm.getElementsByTagName("LineString")].forEach((ls) => {
        const c = parseCoordsText((ls.querySelector("coordinates") || {}).textContent);
        if (c.length > 1) add(L.polyline(c, { color: lineCol, weight: 2.5 }));
      });
      [...pm.getElementsByTagName("Point")].forEach((pt) => {
        const c = parseCoordsText((pt.querySelector("coordinates") || {}).textContent)[0];
        if (c) add(L.circleMarker(c, { radius: 5, color: "#000", weight: 1, fillColor: lineCol, fillOpacity: 1 }));
      });
    });
    if (!count) throw new Error("No polygons, lines or points were found in this file.");
    return { layer: fg, count };
  }
  async function readKmlFile(file) {
    if (/\.kmz$/i.test(file.name)) {
      if (!window.JSZip) throw new Error("KMZ support could not load. Try a .kml file.");
      const zip = await JSZip.loadAsync(file);
      const kml = Object.values(zip.files).find((f) => /\.kml$/i.test(f.name));
      if (!kml) throw new Error("No .kml file inside this KMZ.");
      return kml.async("string");
    }
    return file.text();
  }
  function addKml(name, text, opts = {}) {
    const color = KML_COLORS[kmlLayers.length % KML_COLORS.length];
    const { layer, count } = kmlToLayer(text, color);
    const item = { id: "k" + Date.now() + Math.random().toString(36).slice(2, 6), name, layer, color, count, on: true, fixed: !!opts.fixed };
    layer.addTo(map); kmlLayers.push(item);
    if (!opts.noZoom) map.fitBounds(layer.getBounds(), { maxZoom: 15 });
    if (!opts.fixed && !opts.restored) { try { const saved = JSON.parse(localStorage.getItem("atr_bc_kml") || "[]"); saved.push({ name, text }); localStorage.setItem("atr_bc_kml", JSON.stringify(saved)); } catch (e) { /* too large to remember */ } }
    renderKmlList();
  }
  // ---------- built-in boundary layers (layers/*.geojson, simplified from the ATR KML files) ----------
  const BND = {
    ranges: { file: "layers/ranges.geojson", color: "#ffeb3b", weight: 3, label: (p) => `${p.RANGE} Range`, rows: ["DIVISION", "CIRCLE"] },
    beats: { file: "layers/beats.geojson", color: "#00e5ff", weight: 1.5, label: (p) => `${p.BEAT} Beat`, rows: ["SECTION", "AREA_HA_BE"] },
    compartments: { file: "layers/compartments.geojson", color: "#ff9800", weight: 1, label: (p) => `Compartment ${p.COMP_NEW}`, rows: ["BLOCK"] },
  };
  const BND_NAMES = { COMP_NEW: "Compartment", AREA_HA_BE: "Area (ha)" };
  let bndRenderer;
  function bndPopup(def, p) {
    return `<b>${esc(def.label(p))}</b><table class="bnd-tab">${def.rows.filter((k) => p[k] && p[k] !== "0").map((k) => `<tr><td>${esc(BND_NAMES[k] || k[0] + k.slice(1).toLowerCase())}</td><td>${esc(p[k])}</td></tr>`).join("")}</table>`;
  }
  async function showBoundary(key, on) {
    const def = BND[key];
    if (!on) { if (def.layer) map.removeLayer(def.layer); return; }
    if (!def.layer) {
      $("#bndMsg").textContent = "Loading…";
      try {
        const gj = await fetch(def.file + "?v=1").then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
        bndRenderer = bndRenderer || L.canvas({ padding: 0.3 });   // one canvas for all lines: fast on phones
        def.feats = gj.features.map((f) => ({ p: f.properties, polys: f.geometry.coordinates, bb: bbox(f.geometry.coordinates) }));
        def.layer = L.geoJSON(gj, { renderer: bndRenderer, interactive: false,
          style: { color: def.color, weight: def.weight, fill: false, opacity: 0.95 } });
        $("#bndMsg").textContent = "";
      } catch (e) { $("#bndMsg").textContent = "Could not load the boundary layer."; return; }
    }
    if ($(`[data-bnd="${key}"]`).checked) def.layer.addTo(map);
  }
  function bbox(polys) {
    let a = 180, b = 90, c = -180, d = -90;
    polys.forEach((pg) => pg[0].forEach(([x, y]) => { if (x < a) a = x; if (x > c) c = x; if (y < b) b = y; if (y > d) d = y; }));
    return [a, b, c, d];
  }
  function inRing(x, y, r) {
    let inside = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const inPolys = (x, y, polys) => polys.some((pg) => inRing(x, y, pg[0]) && !pg.slice(1).some((h) => inRing(x, y, h)));
  // tap on the map: one popup naming the range / beat / compartment under the finger (visible layers only)
  function boundaryClick(e) {
    const x = e.latlng.lng, y = e.latlng.lat, parts = [];
    ["ranges", "beats", "compartments"].forEach((k) => {
      const def = BND[k];
      if (!def.layer || !map.hasLayer(def.layer)) return;
      const f = def.feats.find((t) => x >= t.bb[0] && x <= t.bb[2] && y >= t.bb[1] && y <= t.bb[3] && inPolys(x, y, t.polys));
      if (f) parts.push(bndPopup(def, f.p));
    });
    if (parts.length) L.popup(POP()).setLatLng(e.latlng).setContent(parts.join("<hr class=\"bnd-hr\">")).openOn(map);
  }
  function initBoundaries() {
    map.on("click", boundaryClick);
    let saved = {}; try { saved = JSON.parse(localStorage.getItem("atr_bc_bnd") || '{"ranges":true}'); } catch (e) { /* ignore */ }
    document.querySelectorAll("[data-bnd]").forEach((cb) => {
      cb.checked = !!saved[cb.dataset.bnd];
      cb.addEventListener("change", () => {
        saved[cb.dataset.bnd] = cb.checked;
        try { localStorage.setItem("atr_bc_bnd", JSON.stringify(saved)); } catch (e) { /* ignore */ }
        showBoundary(cb.dataset.bnd, cb.checked);
      });
      if (cb.checked) showBoundary(cb.dataset.bnd, true);
    });
  }
  function renderKmlList() {
    $("#kmlList").innerHTML = kmlLayers.length ? kmlLayers.map((k) => `<div class="kml-item">
        <label><input type="checkbox" data-kon="${k.id}" ${k.on ? "checked" : ""}><i class="lg" style="background:${k.color}"></i><span title="${esc(k.name)}">${esc(k.name)}</span></label>
        <small>${k.count}</small><button data-kzoom="${k.id}" title="Zoom to layer">⌖</button>${k.fixed ? "" : `<button data-kdel="${k.id}" title="Remove layer">✕</button>`}</div>`).join("")
      : `<div class="muted small">No boundary layers yet.</div>`;
  }
  function initKml() {
    const Ctl = L.Control.extend({ onAdd() {
      const d = L.DomUtil.create("div", "leaflet-bar map-toggle kml-ctl");
      d.innerHTML = `<b class="mt-h">Boundary layers (KML)</b><div class="mt-body">
        <label class="btn sm kml-up">📂 Upload KML / KMZ<input type="file" id="kmlFile" accept=".kml,.kmz" multiple hidden></label>
        <div id="kmlList"></div><div id="kmlMsg" class="small"></div></div>`;
      L.DomEvent.disableClickPropagation(d); L.DomEvent.disableScrollPropagation(d); return d;
    } });
    map.addControl(new Ctl({ position: "topleft" }));
    renderKmlList();
    $("#kmlFile").addEventListener("change", async (e) => {
      for (const f of e.target.files) {
        try { addKml(f.name.replace(/\.(kml|kmz)$/i, ""), await readKmlFile(f)); $("#kmlMsg").textContent = ""; }
        catch (err) { $("#kmlMsg").textContent = `${f.name}: ${err.message}`; }
      }
      e.target.value = "";
    });
    $("#kmlList").addEventListener("change", (e) => {
      const k = kmlLayers.find((x) => x.id === e.target.dataset.kon); if (!k) return;
      k.on = e.target.checked; k.on ? k.layer.addTo(map) : map.removeLayer(k.layer);
    });
    $("#kmlList").addEventListener("click", (e) => {
      const z = kmlLayers.find((x) => x.id === e.target.dataset.kzoom);
      if (z) { if (!z.on) { z.on = true; z.layer.addTo(map); renderKmlList(); } map.fitBounds(z.layer.getBounds(), { maxZoom: 15 }); return; }
      const i = kmlLayers.findIndex((x) => x.id === e.target.dataset.kdel);
      if (i >= 0) {
        const [k] = kmlLayers.splice(i, 1); map.removeLayer(k.layer);
        try { const saved = JSON.parse(localStorage.getItem("atr_bc_kml") || "[]").filter((x) => x.name !== k.name); localStorage.setItem("atr_bc_kml", JSON.stringify(saved)); } catch (er) { /* ignore */ }
        renderKmlList();
      }
    });
    // layers shipped with the site (config.js → kmlLayers), then ones uploaded earlier in this browser
    (CFG.kmlLayers || []).forEach((k) => fetch(k.url).then((r) => (r.ok ? r.text() : Promise.reject(r.status)))
      .then((t) => addKml(k.name, t, { fixed: true, noZoom: true })).catch(() => { $("#kmlMsg").textContent = `Could not load ${k.url}`; }));
    try { JSON.parse(localStorage.getItem("atr_bc_kml") || "[]").forEach((k) => addKml(k.name, k.text, { restored: true, noZoom: true })); } catch (e) { /* ignore */ }
  }

  // ---------- basecamp cards ----------
  function renderCamps() {
    const list = state.fCamps;
    $("#camps").innerHTML = list.length ? list.map((c) => {
      const s = st(c), last = s.last, ph = s.photos[s.photos.length - 1];
      return `<div class="profile" style="--c:${s.n ? "#2e7d32" : "#c62828"}">
        <div class="ph">${ph ? imgTag(ph.photos[0], "", c.camp) : "<span>⛺</span>"}<span class="ph-tag ${s.n ? "ok" : "no"}">${s.n ? "Reporting" : "Not reporting"}</span></div>
        <div class="pb"><h3>${esc(c.camp)} <small>${esc(c.range)} Range</small></h3>
        <dl><dt>Division</dt><dd>${esc(c.division)}</dd><dt>Section</dt><dd>${esc(c.section)}</dd><dt>Beat</dt><dd>${esc(c.beat)}</dd>
        <dt>Reports</dt><dd><b>${s.n}</b> · ${s.days}/${state.period.days.length} days (${s.comp}%)</dd>
        <dt>Last</dt><dd>${last ? esc(fmtDay(last.day) + " · " + last.employee) : "–"}</dd></dl>
        <div class="meter"><i style="width:${Math.min(100, s.comp)}%"></i></div>
        <div class="pop-act"><button class="btn sm" data-locate="${esc(c.key)}" ${c.hasCoord ? "" : "disabled"}>🛰 Map</button><button class="btn sm" data-campf="${esc(c.camp)}">Reports</button></div></div></div>`;
    }).join("") : `<p class="muted">No basecamps for this selection.</p>`;
  }

  // ---------- reports ----------
  function locAbstract(levelKeys, title) {
    const g = group(state.fCamps, (c) => levelKeys.map((k) => c[k]).join("|"));
    const keys = [...g.keys()].sort(natural);
    const rows = keys.map((k) => {
      const cs = g.get(k), reps = state.fReports.filter((r) => levelKeys.map((x) => r[x]).join("|") === k && cs.some((c) => c.key === r.campKey));
      const rc = cs.filter((c) => st(c).n).length;
      return [...k.split("|"), cs.length, rc, cs.length - rc, reps.length, staffIn(reps), Math.round(cs.reduce((s, c) => s + st(c).comp, 0) / cs.length) + "%"];
    });
    const tot = state.fCamps.length, trc = reporting().length;
    rows.push(["Total", ...levelKeys.slice(1).map(() => ""), tot, trc, tot - trc, state.fReports.length, staffIn(state.fReports), (tot ? Math.round(state.fCamps.reduce((s, c) => s + st(c).comp, 0) / tot) : 0) + "%"]);
    return { title, headers: [...levelKeys.map((k) => CFG.labels[k]), "Basecamps", "Reporting", "Not reporting", "Reports", "Staff", "Avg. compliance"], rows, total: true };
  }
  function reportTables() {
    const f = state.fReports, T = [];
    T.push({ key: "camp", title: "Basecamp-wise reporting status", headers: ["Division", "Range", "Section", "Beat", "Basecamp", "Reports", "Days reported", "Compliance", "Staff", "Last report", "Last reported by", "Status"],
      rows: state.fCamps.map((c) => { const s = st(c); return [c.division, c.range, c.section, c.beat, c.camp, s.n, s.days, s.comp + "%", s.staff, s.last ? fmtDay(s.last.day) : "", s.last ? s.last.employee : "", s.n ? "Reporting" : "Not reporting"]; }) });
    T.push({ key: "division", ...locAbstract(["division"], "Division-wise abstract") });
    T.push({ key: "range", ...locAbstract(["division", "range"], "Range-wise abstract") });
    T.push({ key: "section", ...locAbstract(["range", "section"], "Section-wise abstract") });
    T.push({ key: "beat", ...locAbstract(["range", "section", "beat"], "Beat-wise abstract") });
    const mg = group(f, (r) => r.day.slice(0, 7)); const mk = [...mg.keys()].filter(Boolean).sort();
    T.push({ key: "month", title: "Month-wise abstract", headers: ["Year", "Month", "Reports", "Basecamps reporting", "Days with reports", "Staff"], total: true,
      rows: [...mk.map((k) => { const l = mg.get(k); return [k.slice(0, 4), MONTHS[+k.slice(5, 7) - 1], l.length, campsIn(l), daysIn(l), staffIn(l)]; }), ["Total", "", f.length, campsIn(f), daysIn(f), staffIn(f)]] });
    const eg = group(f, (r) => norm(r.employee) + "|" + r.designation); const ek = [...eg.keys()].sort((a, b) => cadre(eg.get(a)[0].designation) - cadre(eg.get(b)[0].designation) || eg.get(b).length - eg.get(a).length);
    T.push({ key: "staff", title: "Employee-wise reports", headers: ["Employee", "Designation", "Basecamp(s)", "Reports", "Days reported", "First report", "Last report"],
      rows: ek.map((k) => { const l = eg.get(k); return [l[0].employee || "(blank)", l[0].designation, uniq(l.map((r) => r.camp)).join(", "), l.length, daysIn(l), fmtDay(l[0].day), fmtDay(l[l.length - 1].day)]; }) });
    T.push({ key: "nonrep", title: "Basecamps not reporting in the period", headers: ["Division", "Range", "Section", "Beat", "Basecamp", "Last report ever"],
      rows: state.fCamps.filter((c) => !st(c).n).map((c) => { const all = state.reports.filter((r) => r.campKey === c.key && r.day).sort((a, b) => (a.day < b.day ? -1 : 1)); return [c.division, c.range, c.section, c.beat, c.camp, all.length ? fmtDay(all[all.length - 1].day) : "Never"]; }) });
    T.push({ key: "away", title: `Photos taken more than ${ALERT_KM} km from the basecamp`, headers: ["Date", "Time", "Basecamp", "Range", "Beat", "Employee", "Designation", "Distance (km)"],
      rows: f.filter((r) => r.dist > ALERT_KM).map((r) => [fmtDay(r.day), r.time, r.camp, r.range, r.beat, r.employee, r.designation, r.dist.toFixed(2)]) });
    T.push({ key: "list", title: "Report list", headers: ["#", "Date", "Time", "Basecamp", "Range", "Section", "Beat", "Employee", "Designation", "Latitude", "Longitude", "From camp (km)", "Photo"], photoCol: 12,
      rows: f.map((r, n) => [n + 1, fmtDay(r.day), r.time, r.camp, r.range, r.section, r.beat, r.employee, r.designation, isFinite(r.lat) ? r.lat : "", isFinite(r.lon) ? r.lon : "", isFinite(r.dist) ? r.dist.toFixed(2) : "", r.photos[0] ? r.photos[0].url : ""]), recs: f });
    return T;
  }
  function letterhead(title) {
    const B = CFG.branding, now = new Date().toLocaleString("en-IN", { dateStyle: "long", timeStyle: "short" });
    return `<div class="rep-head"><img src="${$("#logoLeft").src}" alt=""><div><div class="rh-s">${esc(B.govLine)}</div><h2>${esc(B.titleSmall)} – ${esc(B.titleMain)}</h2><h4>${esc(title)}</h4></div><img src="${$("#logoRight").src}" alt=""></div>
      <table class="rep-meta"><tr><th>Selection</th><td>${esc(filterSummary())}</td><th>Period</th><td>${esc(periodText())}</td><th>Generated</th><td>${esc(now)}</td></tr></table>`;
  }
  const signs = () => `<div class="signs">${(CFG.signs || []).map((s) => `<div>${s}</div>`).join("")}</div>`;
  function tableHtml(t) {
    const body = t.rows.map((r, i) => `<tr class="${t.total && i === t.rows.length - 1 ? "tot" : ""}">${r.map((c, j) => {
      if (t.photoCol === j) { const rec = t.recs[i]; return `<td>${rec.photos[0] ? imgTag(rec.photos[0], "rthumb") : ""}</td>`; }
      return `<td>${esc(c)}</td>`; }).join("")}</tr>`).join("");
    return `<div class="table-wrap"><table class="data ${t.total ? "pivot" : ""}"><thead><tr>${t.headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${body || `<tr><td colspan="${t.headers.length}" class="muted">Nothing for this selection.</td></tr>`}</tbody></table></div>`;
  }
  function currentTables() { const all = reportTables(), k = $("#rType").value; return k ? all.filter((t) => t.key === k) : all; }
  function renderReport() {
    const sel = $("#rType"), cur = sel.value, all = reportTables();
    sel.innerHTML = `<option value="">All summaries (full abstract report)</option>` + all.map((t) => `<option value="${t.key}" ${t.key === cur ? "selected" : ""}>${esc(t.title)}</option>`).join("");
    const ts = cur ? all.filter((t) => t.key === cur) : all;
    const tot = state.fCamps.length, rc = reporting().length;
    $("#report").innerHTML = `<div class="paper">${letterhead(cur ? ts[0].title : "Basecamp monitoring – abstract report")}
      <div class="rep-kpis">${kpiData().map(([l, v]) => `<div><b>${v}</b><span>${esc(l)}</span></div>`).join("")}</div>
      ${ts.map((t, n) => `<h3><span class="num">${n + 1}</span> ${esc(t.title)}</h3>${tableHtml(t)}`).join("")}
      <p class="muted small">Compliance = days with at least one report ÷ days in period. ${rc} of ${tot} basecamps reported.</p>${signs()}</div>`;
  }
  function registerData() {
    const sel = $("#regMonth"), months = uniq(state.period.days.map((d) => d.slice(0, 7))).sort().reverse();
    const cur = months.includes(sel.value) ? sel.value : months[0] || "";
    sel.innerHTML = months.map((m) => `<option value="${m}" ${m === cur ? "selected" : ""}>${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}</option>`).join("");
    const days = state.period.days.filter((d) => d.slice(0, 7) === cur);
    const rows = state.fCamps.map((c) => { const l = st(c).list.filter((r) => r.day.slice(0, 7) === cur); const g = group(l, (r) => r.day);
      const cells = days.map((d) => (g.get(d) || []).length || ""); return [c.camp, c.range, ...cells, cells.filter(Boolean).length, l.length]; });
    return { cur, days, title: `Daily attendance register – ${cur ? MONTHS[+cur.slice(5, 7) - 1] + " " + cur.slice(0, 4) : ""}`, headers: ["Basecamp", "Range", ...days.map((d) => d.slice(8)), "Days", "Reports"], rows };
  }
  function renderRegister() {
    const t = registerData();
    $("#registerOut").innerHTML = `<div class="paper">${letterhead(t.title)}<div class="table-wrap"><table class="data register"><thead><tr>${t.headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${
      t.rows.map((r) => `<tr>${r.map((c, j) => `<td class="${j >= 2 && j < r.length - 2 ? (c ? "y" : "n") : ""}">${j >= 2 && j < r.length - 2 ? (c ? "✔" + (c > 1 ? c : "") : "") : esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
      <p class="muted small">✔ = report received that day (number = several reports). Empty = no report.</p>${signs()}</div>`;
  }
  const PF = { division: "Division", range: "Range", section: "Section", beat: "Beat", camp: "Basecamp", year: "Year", month: "Month", designation: "Designation", employee: "Employee", day: "Date" };
  function buildPivotFields() {
    const opts = (sel) => Object.entries(PF).map(([k, l]) => `<option value="${k}" ${k === sel ? "selected" : ""}>${l}</option>`).join("");
    $("#pRows").innerHTML = opts("range"); $("#pCols").innerHTML = `<option value="">(none)</option>` + opts("month");
  }
  function pivotData() {
    const R = $("#pRows").value || "range", Cc = $("#pCols").value, V = $("#pVal").value, f = state.fReports;
    const val = (l) => (V === "camps" ? campsIn(l) : V === "days" ? daysIn(l) : V === "staff" ? staffIn(l) : l.length);
    const sorter = (k) => (k === "month" ? (a, b) => MONTHS.indexOf(a) - MONTHS.indexOf(b) : natural);
    const lab = (k, v) => (k === "day" ? fmtDay(v) : v || "(blank)");
    const rk = uniq(f.map((r) => r[R])).sort(sorter(R)), ck = Cc ? uniq(f.map((r) => r[Cc])).sort(sorter(Cc)) : [];
    const rows = rk.map((k) => { const l = f.filter((r) => r[R] === k); return [lab(R, k), ...ck.map((c) => val(l.filter((r) => r[Cc] === c)) || ""), val(l)]; });
    rows.push(["Total", ...ck.map((c) => val(f.filter((r) => r[Cc] === c)) || ""), val(f)]);
    const vl = $("#pVal").selectedOptions[0].textContent;
    return { title: `${vl} by ${PF[R]}${Cc ? " × " + PF[Cc] : ""}`, headers: [PF[R], ...ck.map((c) => lab(Cc, c)), "Total"], rows, total: true };
  }
  function renderPivot() { const t = pivotData(); $("#pivotOut").innerHTML = `<div class="paper">${letterhead("Abstract – " + t.title)}${tableHtml(t)}${signs()}</div>`; }

  // ---------- records ----------
  function renderRecords() {
    const H = state.rHeaders, pc = state.col.photo;
    let list = state.fReports.slice();
    if (state.sortKey) { const k = state.sortKey, d = state.sortDir; list.sort((a, b) => d * (k === "__dist" ? (a.dist || 0) - (b.dist || 0) : natural(a.raw[k] ?? "", b.raw[k] ?? ""))); }
    else list.reverse();
    $("#recCount").textContent = `${list.length} of ${state.reports.length} reports`;
    const th = (h, l) => `<th class="sortable" data-h="${esc(h)}">${esc(l || h)}${state.sortKey === h ? (state.sortDir > 0 ? " ▲" : " ▼") : ""}</th>`;
    $("#recordsTable").innerHTML = `<table class="data"><thead><tr>${H.map((h) => th(h)).join("")}${th("__dist", "From camp")}<th>Edit / Delete</th></tr></thead><tbody>${
      list.map((r) => `<tr class="go" data-i="${r.i}">${H.map((h) => `<td>${h === pc && r.photos[0] ? imgTag(r.photos[0], "rthumb") : h === state.col.kml ? trackTxt(r) : esc(r.raw[h])}</td>`).join("")}<td>${distTxt(r)}</td><td class="row-act">${rowActs(r)}</td></tr>`).join("")}</tbody></table>`;
  }

  // ---------- export ----------
  const stamp = () => new Date().toISOString().slice(0, 10);
  function recordsAoA() {
    const H = state.rHeaders;
    // the kml column holds whole KML files (too long for Excel cells): export the track length instead
    return [[...H.map((h) => (h === state.col.kml ? "Patrol track (km)" : h)), "Distance from basecamp (km)"],
      ...state.fReports.map((r) => [...H.map((h) => (h === state.col.kml ? (r.track.length > 1 ? +r.trackKm.toFixed(3) : "") : r.raw[h] ?? "")), isFinite(r.dist) ? +r.dist.toFixed(3) : ""])];
  }
  function download(blob, name) { const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name }); document.body.appendChild(a); a.click(); a.remove(); }
  const activePane = () => document.querySelector(".rtab.on").dataset.r;
  function downloadCsv(fromRecords) {
    let aoa, name;
    if (fromRecords === true) { aoa = recordsAoA(); name = "records"; }
    else if (activePane() === "register") { const t = registerData(); aoa = [t.headers, ...t.rows]; name = "attendance_register_" + t.cur; }
    else if (activePane() === "pivot") { const t = pivotData(); aoa = [t.headers, ...t.rows]; name = "pivot"; }
    else { const ts = currentTables(); aoa = ts.length === 1 ? [ts[0].headers, ...ts[0].rows] : recordsAoA(); name = ts.length === 1 ? ts[0].key : "records"; }
    download(new Blob(["﻿" + Papa.unparse(aoa)], { type: "text/csv;charset=utf-8" }), `ATR_basecamp_${name}_${stamp()}.csv`);
  }
  function downloadXlsx(onlyRecords) {
    if (!window.XLSX) return;
    const wb = XLSX.utils.book_new(), B = CFG.branding;
    const add = (aoa, name) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name.replace(/[\\/?*[\]:×]/g, "").slice(0, 31));
    add([[B.titleSmall + " – " + B.titleMain], ["Selection", filterSummary()], ["Period", periodText()], ["Generated", new Date().toLocaleString("en-IN")], [], ...kpiData().map(([l, v]) => [l, v])], "Summary");
    if (onlyRecords !== true) {
      currentTables().forEach((t) => add([t.headers, ...t.rows], t.title));
      const r = registerData(); add([r.headers, ...r.rows], "Register " + r.cur);
      const p = pivotData(); add([p.headers, ...p.rows], "Pivot");
    }
    add(recordsAoA(), "All report records");
    XLSX.writeFile(wb, `ATR_basecamp_report_${stamp()}.xlsx`);
  }
  function printPane() { switchView("report"); document.body.dataset.print = activePane(); setTimeout(() => window.print(), 250); }
  window.addEventListener("afterprint", () => { document.body.dataset.print = ""; });


  // ---------- Add Report form ----------
  // Mobile: picture must come from the camera. Desktop: camera is off, choose a picture file.
  // Phones/tablets, including Chrome's "Desktop site" mode (touch screen + coarse pointer).
  const IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 0 && window.matchMedia && matchMedia("(pointer: coarse)").matches);
  const en = { photo: null, lat: NaN, lon: NaN, acc: NaN, gpsAt: 0 };
  function fillEntryCamps() {
    const sel = $("#enCamp"); if (!sel) return;
    const cur = sel.value;
    const camps = state.camps.filter((c) => c.inMaster).sort((a, b) => natural(a.camp, b.camp));
    const byRange = group(camps, (c) => c.range || "Other");
    sel.innerHTML = `<option value="">Select basecamp…</option>` + [...byRange.keys()].sort(natural).map((r) =>
      `<optgroup label="${esc(r)} Range">${byRange.get(r).map((c) => `<option value="${esc(c.key)}" ${c.key === cur ? "selected" : ""}>${esc(c.camp)}</option>`).join("")}</optgroup>`).join("");
    const dsel = $("#enDesig"), dcur = dsel.value || dsel.dataset.saved || "";
    dsel.innerHTML = `<option value="">Select…</option>` + (CFG.designations || []).map((d) => `<option ${d === dcur ? "selected" : ""}>${esc(d)}</option>`).join("");
    entryCampChanged();
  }
  const entryCamp = () => state.camps.find((c) => c.key === $("#enCamp").value);

  // Staff names come from the Employee Database (its open list: name, designation and place only). The last list is
  // kept on the device, so the names are there at once and also without internet.
  const STAFF_KEY = "atr_bc_staff", OTHER = "other";
  const staff = { list: [], state: "loading", saved: {} };
  // "Banala Base Camp" here = "Banala" in the Employee Database
  const campName = (s) => norm(s).replace(/(base)?camp$/, "");
  function setStaff(list) {
    const posts = new Map((CFG.designations || []).map((d) => [norm(d), d]));
    staff.list = list.filter((e) => e && e.name && posts.has(norm(e.desig)))
      .map((e) => ({ id: String(e.id), name: String(e.name).trim(), desig: posts.get(norm(e.desig)), division: e.division || "", range: e.range || "", camp: e.basecamp || "" }));
  }
  async function loadStaff() {
    try { setStaff(JSON.parse(localStorage.getItem(STAFF_KEY) || "[]")); } catch (e) { /* ignore */ }
    if (staff.list.length) { staff.state = "ready"; fillStaff(); }
    try {
      const out = await (await fetch(CFG.employeeApiUrl + "?action=getDirectory")).json();
      const all = out && out.ok && out.data && out.data.employees;
      if (!Array.isArray(all)) throw new Error("no list");
      setStaff(all);
      try { localStorage.setItem(STAFF_KEY, JSON.stringify(staff.list.map((e) => ({ ...e, basecamp: e.camp })))); } catch (e) { /* ignore */ }
    } catch (e) { /* the saved list is used; without one the name is typed */ }
    staff.state = staff.list.length ? "ready" : "failed";
    fillStaff();
  }
  // Staff posted at this basecamp, and the other basecamp staff of its range (relief duty, or no basecamp entered yet).
  function staffOf(c) {
    const here = [], range = [];
    if (c) staff.list.forEach((e) => {
      if (norm(e.range) !== norm(c.range) || norm(e.division) !== norm(c.division)) return;
      (e.camp && campName(e.camp) === campName(c.camp) ? here : range).push(e);
    });
    const byName = (a, b) => natural(a.name, b.name);
    return { here: here.sort(byName), range: range.sort(byName) };
  }
  function fillStaff() {
    const sel = $("#enStaff"); if (!sel) return;
    const c = entryCamp(), { here, range } = staffOf(c), all = [...here, ...range], cur = sel.value;
    if (!c || staff.state === "loading") {
      sel.innerHTML = `<option value="">${c ? "Loading names…" : "Select the basecamp first…"}</option>`;
      return staffChanged();
    }
    const opt = (e, note) => `<option value="${esc(e.id)}">${esc(e.name)}${note ? ` (${esc(note)})` : ""}</option>`;
    sel.innerHTML = `<option value="">Select name…</option>`
      + (here.length ? `<optgroup label="${esc(c.camp)}">${here.map((e) => opt(e)).join("")}</optgroup>` : "")
      + (range.length ? `<optgroup label="Other staff, ${esc(c.range)} Range">${range.map((e) => opt(e, e.camp || (e.desig === "Basecamp watcher" ? "" : e.desig))).join("")}</optgroup>` : "")
      + `<option value="${OTHER}">Name not in the list…</option>`;
    // the name chosen now, else the one of the last report sent from this device for this basecamp
    const s = staff.saved, mine = s.emp && s.camp === c.key ? all.find((e) => norm(e.name) === norm(s.emp)) : null;
    if (cur === OTHER || all.some((e) => e.id === cur)) sel.value = cur;
    else if (mine) sel.value = mine.id;
    else if (!all.length || (s.typed && s.camp === c.key)) { sel.value = OTHER; if (s.typed && s.camp === c.key && !$("#enEmp").value) $("#enEmp").value = s.emp; }
    staffChanged();
  }
  function staffChanged() {
    const v = $("#enStaff").value, typed = v === OTHER, e = staff.list.find((x) => x.id === v), box = $("#enEmp"), des = $("#enDesig");
    $("#enEmpBox").hidden = !typed;
    if (!typed) box.value = e ? e.name : "";
    else if (box.dataset.from === "list") box.value = "";
    box.dataset.from = typed ? "" : "list";
    if (e) des.value = e.desig;
    des.disabled = !!e;
  }
  function entryCampChanged() {
    const c = entryCamp();
    ["division", "range", "section", "beat"].forEach((k) => ($("#en" + k[0].toUpperCase() + k.slice(1)).value = c ? c[k] : ""));
    fillStaff();
    showGps();
  }
  function tickEntryClock() {
    const d = new Date();
    $("#enDate").value = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
    $("#enTime").value = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  function getGps() {
    const info = $("#enGpsInfo");
    if (!navigator.geolocation) { $("#enLatLon").textContent = "Location not available on this device"; info.className = "small err"; return; }
    $("#enLatLon").textContent = "Getting location…"; info.textContent = IS_MOBILE ? "Allow location access if the phone asks. Turn on GPS for best accuracy." : ""; info.className = "small";
    navigator.geolocation.getCurrentPosition((p) => {
      en.lat = p.coords.latitude; en.lon = p.coords.longitude; en.acc = p.coords.accuracy; en.gpsAt = Date.now(); showGps();
    }, (err) => {
      en.lat = en.lon = NaN; $("#enLatLon").textContent = "Location not found";
      info.textContent = (err.code === 1 ? "Location permission was refused. Allow location for this site in the browser settings, then press ↻." : "Could not get a GPS fix. Move to open sky and press ↻.") + (IS_MOBILE ? "" : " On a computer you can still submit without location.");
      info.className = "small err";
    }, { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 });
  }
  function showGps() {
    if (!isFinite(en.lat)) return;
    $("#enLatLon").textContent = `${en.lat.toFixed(6)}° N, ${en.lon.toFixed(6)}° E`;
    const c = entryCamp(), d = c ? km(en.lat, en.lon, c.lat, c.lon) : NaN;
    const info = $("#enGpsInfo");
    info.className = "small" + (isFinite(d) && d > ALERT_KM ? " err" : "");
    info.textContent = `Accuracy ±${Math.round(en.acc)} m` + (isFinite(d) ? ` · ${d.toFixed(2)} km from ${c.camp}` + (d > ALERT_KM ? " (more than " + ALERT_KM + " km away)" : "") : "");
  }
  // Resize to max 1600 px and stamp basecamp, date/time and GPS on the picture.
  function stampPhoto(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const sc = Math.min(1, 1600 / Math.max(img.width, img.height)), w = Math.round(img.width * sc), h = Math.round(img.height * sc);
        const cv = Object.assign(document.createElement("canvas"), { width: w, height: h }), g = cv.getContext("2d");
        g.drawImage(img, 0, 0, w, h);
        const c = entryCamp(), fs = Math.max(14, Math.round(w / 45));
        const lines = [`${c ? c.camp : ""}${c ? " · " + c.range + " Range" : ""}`, `${$("#enDate").value} ${$("#enTime").value}` + (isFinite(en.lat) ? ` · ${en.lat.toFixed(6)}, ${en.lon.toFixed(6)}` : ""), "Amrabad Tiger Reserve · Basecamp DPR"];
        const bh = fs * 1.35 * lines.length + fs * 0.8;
        g.fillStyle = "rgba(0,0,0,.55)"; g.fillRect(0, h - bh, w, bh);
        g.fillStyle = "#fff"; g.font = `600 ${fs}px system-ui, sans-serif`; g.textBaseline = "top";
        lines.forEach((t, i) => g.fillText(t, fs * 0.6, h - bh + fs * 0.4 + i * fs * 1.35, w - fs * 1.2));
        URL.revokeObjectURL(url);
        resolve(cv.toDataURL("image/jpeg", 0.82));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("This file is not a picture.")); };
      img.src = url;
    });
  }
  // Live camera inside the page (opens the camera directly; no gallery option).
  const cam = { stream: null, facing: "environment" };
  // Message shown right under the picture buttons (where the person is looking).
  function photoMsg(t, err) { const m = $("#enPhotoInfo"); m.textContent = t; m.className = "small" + (err ? " err" : " muted"); }
  // If the live camera cannot start, offer the phone's own camera app instead.
  function cameraFallback(reason) {
    stopCamera();
    $("#enCamAlt").hidden = false;
    photoMsg(reason + " Press “Open phone camera” below.", true);
  }
  async function openCamera() {
    if (!entryCamp()) { photoMsg("Select the basecamp name at the top first, then take the picture.", true); $("#enCamp").focus(); return; }
    if (!window.isSecureContext) return cameraFallback("The live camera needs the https:// address of the site.");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return cameraFallback("This browser cannot show the live camera.");
    photoMsg("Opening camera…");
    $("#camModal").hidden = false; $("#camMsg").textContent = "Starting camera… allow camera access if the phone asks.";
    stopCamera(true);
    const timer = setTimeout(() => { if (!$("#camVideo").videoWidth) cameraFallback("The camera did not start."); }, 10000);
    try {
      try { cam.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: cam.facing }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false }); }
      catch (e1) { if (e1 && (e1.name === "NotAllowedError" || e1.name === "SecurityError")) throw e1; cam.stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false }); }
      const v = $("#camVideo"); v.srcObject = cam.stream; await v.play();
      $("#camMsg").textContent = ""; photoMsg("");
    } catch (err) {
      cameraFallback(err && (err.name === "NotAllowedError" || err.name === "SecurityError")
        ? "Camera permission is blocked for this site (tap the lock icon next to the address → Permissions → Camera → Allow)."
        : "The live camera could not open (" + ((err && (err.name || err.message)) || err) + ").");
    } finally { clearTimeout(timer); }
  }
  function stopCamera(keepOpen) {
    if (cam.stream) cam.stream.getTracks().forEach((t) => t.stop());
    cam.stream = null; if (!keepOpen) $("#camModal").hidden = true;
  }
  function shoot() {
    const v = $("#camVideo"); if (!v.videoWidth) return;
    const cv = Object.assign(document.createElement("canvas"), { width: v.videoWidth, height: v.videoHeight });
    cv.getContext("2d").drawImage(v, 0, 0);
    stopCamera();
    cv.toBlob((b) => entryPhoto({ target: { files: [b], value: "" } }), "image/jpeg", 0.92);
  }
  async function entryPhoto(e) {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    if (!entryCamp()) { photoMsg("Select the basecamp name at the top first, then take the picture.", true); return; }
    try {
      tickEntryClock();
      en.photo = await stampPhoto(f);
      $("#enPrev").innerHTML = `<img src="${en.photo}" alt="Picture to send">`;
      photoMsg(`Ready to send (${Math.round((en.photo.length * 0.75) / 1024)} KB).`);
      entryMsg("");
    } catch (err) { photoMsg(err.message, true); }
  }
  function entryMsg(t, err) { const m = $("#enMsg"); m.textContent = t; m.className = "small" + (err ? " err" : ""); }
  function toast(t) { const el = $("#toast"); el.textContent = "✔ " + t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 6000); }
  async function submitEntry(ev) {
    ev.preventDefault();
    const c = entryCamp(), emp = $("#enEmp").value.trim(), des = $("#enDesig").value.trim(), pin = $("#enPin").value.trim();
    if (!CFG.entryApiUrl) return entryMsg("The form is not connected to the sheet yet (see the note above).", true);
    if (!c) return entryMsg("Select the basecamp name.", true);
    if (!emp) return entryMsg($("#enStaff").value === OTHER ? "Enter the employee name." : "Select the employee name.", true);
    if (!des) return entryMsg("Enter the designation.", true);
    if (IS_MOBILE && !isFinite(en.lat)) return entryMsg("Location is needed. Turn on GPS and press ↻ Get location again.", true);
    if (!en.photo) return entryMsg(IS_MOBILE ? "Take the picture with the camera." : "Choose the picture file.", true);
    if (!pin) return entryMsg("Enter the entry PIN.", true);
    if (tr.on) stopTrack();
    const kml = tr.pts.length > 1 ? buildKml(c, emp, des) : "";
    const values = { Basecamp_Name: c.camp, Division: c.division, Range: c.range, Section: c.section, Beat: c.beat,
      Employee_name: emp, Designation: des, Location: $("#enLoc").value.trim(),
      Latitude: isFinite(en.lat) ? en.lat.toFixed(6) : "", Longitude: isFinite(en.lon) ? en.lon.toFixed(6) : "" };
    if (kml) values.kml = kml;
    $("#enSave").disabled = true; entryMsg("Sending picture and report…");
    try {
      const res = await fetch(CFG.entryApiUrl, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "add", pin, values, photo: { data: en.photo.split(",")[1] } }) });
      const out = await res.json();
      if (!out.ok) throw new Error(out.error || "Not saved");
      staff.saved = { emp, des, camp: c.key, pin, typed: $("#enStaff").value === OTHER };
      try { localStorage.setItem("atr_bc_entry", JSON.stringify(staff.saved)); } catch (e) { /* ignore */ }
      en.photo = null; $("#enPrev").innerHTML = "<span>📷</span>"; $("#enPhotoInfo").textContent = ""; $("#enLoc").value = "";
      entryMsg(""); toast(out.queued ? `No internet: the report for ${c.camp} is kept on this phone and will be sent when the internet is back.` : `Report #${out.id} saved for ${c.camp}${kml ? " with patrol track" : ""}.`);
      if (kml) clearTrack(true);
      setTimeout(load, 2500);
    } catch (err) {
      entryMsg("Not saved: " + err.message + ". Check the internet connection and try again.", true);
    } finally { $("#enSave").disabled = false; }
  }
  // ---------- edit / delete a saved report (office password) ----------
  // Delete asks twice: first check the report, then enter the office password.
  // Edit changes only the employee name and designation.
  const rowActs = (r) => (CFG.entryApiUrl && r.id ? `<button type="button" class="ed-btn" data-edit="${r.i}" title="Edit report #${esc(r.id)}">✏ Edit</button><button type="button" class="ed-btn del" data-del="${r.i}" title="Delete report #${esc(r.id)}">🗑 Delete</button>` : "");
  const ed = { r: null, mode: "", busy: false };
  const edMsg = (t, err) => { const m = $("#edMsg"); if (m) { m.textContent = t; m.className = "small" + (err ? " err" : ""); } };
  function closeEd() { if (ed.busy) return; ed.r = null; $("#edModal").hidden = true; $("#edBox").innerHTML = ""; }
  function openEd(title, body, foot) {
    $("#edBox").innerHTML = `<div class="modal-h"><span id="edTitle">${title}</span><button type="button" class="ed-btn" data-edclose aria-label="Close">✕</button></div>${body}<div id="edMsg" class="small" role="alert"></div><div class="ed-foot"><button type="button" class="btn" data-edclose>Cancel</button>${foot}</div>`;
    $("#edModal").hidden = false;
  }
  function edSummary(r, noStaff) {
    const row = (l, v) => (v ? `<tr><th>${l}</th><td>${esc(v)}</td></tr>` : "");
    return `<div class="ed-sum"><table>${row("Report no.", r.id)}${row("Basecamp", r.camp)}${row("Range / Beat", [r.range, r.beat].filter(Boolean).join(" / "))}${noStaff ? "" : row("Employee", r.employee) + row("Designation", r.designation)}${row("Date", fmtDay(r.day))}${row("Time", r.time)}</table>${r.photos[0] ? imgTag(r.photos[0], "ed-pic", r.camp) : ""}</div>`;
  }
  const edPass = `<label class="ed-pass">Office password *<input type="password" id="edPass" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></label>`;
  function askDelete(r, step) {
    ed.r = r; ed.mode = step === 2 ? "delete" : "check";
    if (step === 2) {
      openEd("Delete report – step 2 of 2", `<p>Enter the office password to delete report <b>#${esc(r.id)}</b> of <b>${esc(r.camp)}</b>, ${esc(fmtDay(r.day))} ${esc(r.time)}.</p>${edPass}`, `<button type="submit" class="btn danger" id="edGo">🗑 Delete report</button>`);
      $("#edPass").focus();
    } else {
      openEd("Delete report – step 1 of 2", `<p>Check that this is the report you want to delete.</p>${edSummary(r)}`, `<button type="submit" class="btn danger" id="edGo">Yes, this one →</button>`);
      $("#edBox .ed-foot [data-edclose]").focus();
    }
  }
  function askEdit(r) {
    ed.r = r; ed.mode = "edit";
    const des = uniq([r.designation, ...(CFG.designations || [])]);
    const of = staffOf(state.camps.find((c) => c.key === r.campKey)), names = [...of.here, ...of.range];
    openEd(`Edit report #${esc(r.id)}`, `${edSummary(r, true)}<p class="muted small ed-note">🔒 Only the employee name and designation can be changed.</p>
      <div class="en-grid ed-grid">
        <label class="en-f">Employee name *<input id="edEmp" maxlength="80" value="${esc(r.employee)}" list="edStaff" autocomplete="off"><datalist id="edStaff">${names.map((e) => `<option value="${esc(e.name)}">`).join("")}</datalist></label>
        <label class="en-f">Designation *<select id="edDesig">${des.map((d) => `<option ${d === r.designation ? "selected" : ""}>${esc(d)}</option>`).join("")}</select></label>
      </div>${edPass}`,
      `<button type="submit" class="btn primary" id="edGo">✔ Save changes</button>`);
    $("#edEmp").focus();
    // a name taken from the Employee Database brings its designation
    $("#edEmp").addEventListener("input", () => { const e = names.find((x) => x.name === $("#edEmp").value); if (e) $("#edDesig").value = e.desig; });
  }
  async function submitEd(ev) {
    ev.preventDefault();
    const r = ed.r; if (!r || ed.busy) return;
    if (ed.mode === "check") return askDelete(r, 2);
    const raw = (k) => (state.col[k] ? String(r.raw[state.col[k]] ?? "").trim() : "");
    const req = { action: ed.mode === "edit" ? "editReport" : "deleteReport", id: r.id,
      was: { Basecamp_Name: raw("camp"), Employee_name: raw("employee"), Picture_date: raw("date"), Time: raw("time") } };
    if (ed.mode === "edit") {
      const v = {}, emp = $("#edEmp").value.trim(), des = $("#edDesig").value;
      if (!emp) return edMsg("Enter the employee name.", true);
      if (emp !== r.employee) v.Employee_name = emp;
      if (des !== r.designation) v.Designation = des;
      if (!Object.keys(v).length) return edMsg("Nothing is changed yet.", true);
      req.values = v;
    }
    req.password = $("#edPass").value;
    if (!req.password) { $("#edPass").focus(); return edMsg("Enter the office password.", true); }
    // The ATR-DBMS app keeps an edit made without internet and sends it later. A delete waits for internet, so the office password is checked at once.
    if (!navigator.onLine && !(window.ATROffline && ed.mode === "edit")) return edMsg(ed.mode === "edit" ? "No internet. Connect and try again." : "No internet. A report can be deleted only with internet, because the office password is checked online.", true);
    ed.busy = true; $("#edGo").disabled = true; edMsg(ed.mode === "edit" ? "Saving…" : "Deleting…");
    let done = "", fail = "";
    try {
      const res = await fetch(CFG.entryApiUrl, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(req) });
      const out = await res.json();
      // the Android app keeps requests made without internet and sends them later
      if (out.queued) done = `No internet: the ${ed.mode === "edit" ? "change" : "deletion"} of report #${r.id} will be sent when the internet is back.`;
      else if (out.ok) done = ed.mode === "edit" ? `Report #${r.id} is updated.` : `Report #${r.id} is deleted.`;
      else if (out.error === "Wrong PIN." || out.error === "Unknown action.") fail = "Edit and delete are not switched on yet. The sheet owner must update the Apps Script (see README → Edit and delete).";
      else fail = out.error || "Not saved.";
    } catch (err) { fail = "No answer from the Google Sheet. Press ↻ Sync to see whether it was saved, then try again."; }
    ed.busy = false;
    if (done) { closeEd(); toast(done); setTimeout(load, 2500); return; }
    $("#edGo").disabled = false; edMsg(fail, true);
  }
  // ---------- patrol track (GPS path recorded in the Add Report form) ----------
  const tr = { on: false, pts: [], watch: null, wake: null, map: null, line: null, here: null };
  const TRACK_KEY = "atr_bc_track";
  function saveTrack() { try { localStorage.setItem(TRACK_KEY, JSON.stringify({ on: tr.on, pts: tr.pts })); } catch (e) { /* storage full */ } }
  function trackPos(p) {
    const { latitude: la, longitude: lo, accuracy: ac } = p.coords;
    en.lat = la; en.lon = lo; en.acc = ac; en.gpsAt = Date.now(); showGps();
    if (ac > 50) { drawTrack(); return; }                       // too inaccurate to keep
    const last = tr.pts[tr.pts.length - 1];
    if (last && km(last[0], last[1], la, lo) * 1000 < Math.max(5, ac / 2)) { drawTrack(); return; } // not moved
    tr.pts.push([+la.toFixed(6), +lo.toFixed(6), Date.now(), Math.round(ac)]);
    saveTrack(); drawTrack();
  }
  async function keepAwake() { try { if (tr.on && navigator.wakeLock && !tr.wake) { tr.wake = await navigator.wakeLock.request("screen"); tr.wake.addEventListener("release", () => (tr.wake = null)); } } catch (e) { /* not supported */ } }
  // Inside the ATR-DBMS Android app the track is recorded by the app itself, so it keeps
  // recording with the screen locked or another app open. In a browser the page records it.
  const NATIVE = window.ATRApp && typeof window.ATRApp.startTracking === "function" ? window.ATRApp : null;
  let nGen = -1;
  function syncNative(force) {
    if (!NATIVE) return;
    if (!force && !document.querySelector("#view-entry.active")) return;   // only while Add Report is open
    let s;
    try {
      // fetch only the new points (fast on long patrols); older app builds return the whole track
      s = JSON.parse(NATIVE.getTrackSince ? NATIVE.getTrackSince(nGen === -1 ? 0 : tr.pts.length, nGen) : NATIVE.getTrack());
    } catch (e) { return; }
    const add = Array.isArray(s.pts) ? s.pts : [];
    let pts = tr.pts;
    if (s.gen === undefined || s.gen !== nGen || s.from === 0) pts = add; else if (add.length) pts = pts.concat(add);
    nGen = s.gen === undefined ? -1 : s.gen;
    const changed = !!s.on !== tr.on || pts.length !== tr.pts.length;
    tr.on = !!s.on; tr.pts = pts;
    if (Array.isArray(s.last) && s.last[3] > (en.gpsAt || 0)) { en.lat = s.last[0]; en.lon = s.last[1]; en.acc = s.last[2]; en.gpsAt = s.last[3]; showGps(); }
    if (changed) drawTrack();
    if (s.status === "denied") $("#trStats").textContent = "Location permission is blocked – allow Location for the ATR-DBMS app.";
    else if (s.status === "nogps" && tr.on) $("#trStats").textContent = "GPS is off – turn on Location in the phone settings.";
  }
  function startTrack(resume) {
    if (NATIVE) { NATIVE.startTracking(!!resume); tr.on = true; if (!resume) tr.pts = []; drawTrack(); setTimeout(syncNative, 800); return; }
    if (!navigator.geolocation) { $("#trStats").textContent = "GPS is not available on this device."; return; }
    if (!resume) tr.pts = [];
    tr.on = true; saveTrack();
    tr.watch = navigator.geolocation.watchPosition(trackPos, (err) => {
      $("#trStats").textContent = err.code === 1 ? "Location permission is blocked – allow location for this site." : "Waiting for GPS signal…";
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 60000 });
    keepAwake(); drawTrack();
  }
  function stopTrack() {
    if (NATIVE) { NATIVE.stopTracking(); syncNative(true); tr.on = false; drawTrack(); return; }
    if (tr.watch != null) navigator.geolocation.clearWatch(tr.watch);
    tr.watch = null; tr.on = false; saveTrack();
    if (tr.wake) { tr.wake.release().catch(() => {}); tr.wake = null; }
    drawTrack();
  }
  function clearTrack(silent) {
    if (!silent && tr.pts.length > 1 && !window.confirm("Clear the recorded track?")) return;
    if (NATIVE) { NATIVE.clearTracking(); tr.on = false; tr.pts = []; nGen = -1; drawTrack(); return; }
    stopTrack(); tr.pts = []; saveTrack(); drawTrack();
  }
  function fmtDur(ms) { const m = Math.round(ms / 60000); return m < 60 ? m + " min" : Math.floor(m / 60) + " h " + (m % 60) + " min"; }
  function drawTrack() {
    if (!$("#trStart")) return;            // patrol track removed from the form (30 Nov 2026)
    const n = tr.pts.length, dist = n > 1 ? pathKm(tr.pts) : 0, dur = n > 1 ? tr.pts[n - 1][2] - tr.pts[0][2] : 0;
    $("#trStart").hidden = tr.on; $("#trStart").textContent = n > 1 ? "▶ Continue track" : "▶ Start track";
    $("#trStop").hidden = !tr.on; $("#trClear").hidden = tr.on || !n;
    const st = $("#trStats"); st.classList.toggle("rec", tr.on);
    st.textContent = !n ? (tr.on ? "Recording… waiting for GPS signal" : "Not started.")
      : `${tr.on ? "Recording · " : "Track ready · "}${dist.toFixed(2)} km · ${fmtDur(dur)} · ${n} points`;
    const box = $("#trMap"); box.hidden = !n || !window.L;
    if (box.hidden) return;
    if (!tr.map) {
      tr.map = L.map(box, { zoomControl: true, attributionControl: false });
      baseLayers()["Google Satellite (labels)"].addTo(tr.map);
      tr.line = L.polyline([], { color: "#e040fb", weight: 4 }).addTo(tr.map);
      tr.here = L.circleMarker([0, 0], { radius: 7, color: "#fff", weight: 2, fillColor: "#1e88e5", fillOpacity: 1 }).addTo(tr.map);
    }
    // add only new points to the line; refit the view only when the walker leaves it
    const drawn = tr.drawn || 0;
    if (n < drawn || !drawn) tr.line.setLatLngs(tr.pts.map((p) => [p[0], p[1]]));
    else for (let i = drawn; i < n; i++) tr.line.addLatLng([tr.pts[i][0], tr.pts[i][1]]);
    const here = [tr.pts[n - 1][0], tr.pts[n - 1][1]];
    tr.here.setLatLng(here);
    if (!drawn || n < drawn || box.offsetWidth !== tr.w) { tr.map.invalidateSize(); tr.w = box.offsetWidth; }
    if (n === 1) tr.map.setView(here, 16);
    else if (!drawn || n < drawn || !tr.map.getBounds().pad(-0.1).contains(here)) tr.map.fitBounds(tr.line.getBounds(), { padding: [20, 20], maxZoom: 17 });
    tr.drawn = n;
  }
  // Douglas–Peucker (in degrees) so a long track still fits in one sheet cell
  function simplify(pts, tol) {
    if (pts.length < 3) return pts;
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop(); let md = 0, mi = -1;
      const [ay, ax] = pts[a], [by, bx] = pts[b], dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      for (let i = a + 1; i < b; i++) {
        const [py, px] = pts[i]; let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0; t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy)); if (d > md) { md = d; mi = i; }
      }
      if (md > tol && mi > 0) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }
  function buildKml(c, emp, des) {
    let pts = tr.pts, tol = 0.000005;
    while (pts.length > 1500) { pts = simplify(tr.pts, tol); tol *= 2; }       // ≤ 1500 points ≈ 35 000 characters
    const t0 = new Date(tr.pts[0][2]), t1 = new Date(tr.pts[tr.pts.length - 1][2]);
    const x = (v) => esc(v), coord = (p) => `${p[1].toFixed(6)},${p[0].toFixed(6)},0`;
    const when = (d) => d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
    const desc = `${c.camp} · ${c.range} Range · ${emp} (${des}) · ${when(t0)} to ${when(t1)} · ${pathKm(tr.pts).toFixed(2)} km`;
    return `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${x(c.camp)} patrol ${x(t0.toLocaleDateString("en-GB"))}</name>` +
      `<Style id="trk"><LineStyle><color>fffb40e0</color><width>4</width></LineStyle></Style>` +
      `<Placemark><name>${x(c.camp)} patrol track</name><description>${x(desc)}</description><TimeSpan><begin>${t0.toISOString()}</begin><end>${t1.toISOString()}</end></TimeSpan><styleUrl>#trk</styleUrl>` +
      `<LineString><tessellate>1</tessellate><coordinates>${pts.map(coord).join(" ")}</coordinates></LineString></Placemark>` +
      `<Placemark><name>Start ${x(t0.toLocaleTimeString("en-GB"))}</name><Point><coordinates>${coord(pts[0])}</coordinates></Point></Placemark>` +
      `<Placemark><name>End ${x(t1.toLocaleTimeString("en-GB"))}</name><Point><coordinates>${coord(pts[pts.length - 1])}</coordinates></Point></Placemark></Document></kml>`;
  }
  function initTrack() {
    if (!$("#enTrack")) {                   // patrol track removed: stop a recording left running in the app
      tr.on = false; tr.pts = [];
      try { if (NATIVE) NATIVE.clearTracking(); localStorage.removeItem(TRACK_KEY); } catch (e) { /* ignore */ }
      return;
    }
    $("#trStart").addEventListener("click", () => startTrack(tr.pts.length > 0));
    $("#trStop").addEventListener("click", stopTrack);
    $("#trClear").addEventListener("click", () => clearTrack(false));
    if (NATIVE) {
      $("#trNote").innerHTML = "Recording continues in the background – you can lock the screen or use other apps. A <b>Patrol track</b> notification shows while it records. The track is saved as KML in the sheet's <b>kml</b> column when you submit.";
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncNative(); });
      setInterval(() => { if (document.visibilityState === "visible") syncNative(); }, 4000);
      syncNative(true); drawTrack();
      return;
    }
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") keepAwake(); });
    try { const s = JSON.parse(localStorage.getItem(TRACK_KEY) || "{}"); tr.pts = Array.isArray(s.pts) ? s.pts : []; if (s.on) startTrack(true); } catch (e) { /* ignore */ }
    drawTrack();
  }
  function initEntry() {
    $("#entryMode").textContent = IS_MOBILE ? "Mobile: picture from camera · location from GPS" : "Computer: camera is off – choose a picture file";
    $("#enCamBtn").classList.toggle("off", !IS_MOBILE); $("#enCam").disabled = !IS_MOBILE;
    $("#enCamBtn").title = IS_MOBILE ? "" : "Camera is available on the mobile version only";
    $("#enFileBtn").hidden = IS_MOBILE; $("#enFile").disabled = IS_MOBILE;
    $("#entrySetup").hidden = !!CFG.entryApiUrl;
    $("#entrySetup").innerHTML = "This form is not connected to the Google Sheet yet. The sheet owner needs to do the one-time setup in README → <b>Add Report form</b> and put the web-app link in <b>config.js → entryApiUrl</b>.";
    try { const s = JSON.parse(localStorage.getItem("atr_bc_entry") || "{}"); staff.saved = s; $("#enDesig").dataset.saved = s.des || ""; $("#enPin").value = s.pin || ""; if (s.camp) $("#enCamp").innerHTML = `<option value="${esc(s.camp)}" selected></option>`; } catch (e) { /* ignore */ }
    // another basecamp: its own list of names again, also after a typed name
    $("#enCamp").addEventListener("change", () => { if ($("#enStaff").value === OTHER) $("#enStaff").value = ""; entryCampChanged(); });
    $("#enStaff").addEventListener("change", () => { staffChanged(); if ($("#enStaff").value === OTHER) $("#enEmp").focus(); });
    loadStaff();
    $("#enCam").addEventListener("change", entryPhoto);
    $("#enCamBtn").addEventListener("click", () => { if (IS_MOBILE) openCamera(); else photoMsg("The camera works on the mobile version only. Use “Choose picture file”.", true); });
    $("#camShoot").addEventListener("click", shoot);
    $("#camCancel").addEventListener("click", () => stopCamera());
    $("#camFlip").addEventListener("click", () => { cam.facing = cam.facing === "environment" ? "user" : "environment"; openCamera(); });
    $("#enFile").addEventListener("change", entryPhoto);
    $("#enGpsBtn").addEventListener("click", getGps);
    $("#entryForm").addEventListener("submit", submitEntry);
    initTrack();
    tickEntryClock(); setInterval(tickEntryClock, 1000);
  }
  // ---------- hide filter / full screen map ----------
  const FILTER_KEY = "atr_bc_filter_hidden";
  const filterHidden = () => document.body.classList.contains("filter-off");
  const isFull = () => document.body.classList.contains("map-full");
  function setFilterHidden(off) {
    document.body.classList.toggle("filter-off", off);
    $("#fbToggle").textContent = off ? "▼ Show filter" : "▲ Hide filter";
    $("#fbToggle").setAttribute("aria-expanded", String(!off));
    if ($("#mapFilterBtn")) $("#mapFilterBtn").textContent = off ? "⚲ Show filter" : "⚲ Hide filter";
    // full screen always starts with the filter hidden, so only the normal page's choice is remembered
    if (!isFull()) try { localStorage.setItem(FILTER_KEY, off ? "1" : ""); } catch (e) { /* ignore */ }
  }
  function savedFilterHidden() { try { return localStorage.getItem(FILTER_KEY) === "1"; } catch (e) { return false; } }
  // The page itself is laid out as a full-window map, so this also works where the browser has no
  // full screen mode (iPhone, the ATR-DBMS app); where it has one, the browser's bars go away too.
  let pageY = 0; // where the page was scrolled to before full screen
  function setFull(on) {
    if (on === isFull()) return;
    const root = document.documentElement;
    if (on) {
      pageY = window.scrollY;
      document.body.classList.add("map-full"); setFilterHidden(true);
      if (document.fullscreenEnabled && !document.fullscreenElement) root.requestFullscreen().catch(() => { /* full-window map is enough */ });
    } else {
      document.body.classList.remove("map-full"); setFilterHidden(savedFilterHidden());
      window.scrollTo(0, pageY);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => { /* already closed */ });
    }
    $("#fullBtn").textContent = on ? "✕ Exit full screen" : "⛶ Full screen";
    $("#fullBtn").setAttribute("aria-pressed", String(on));
  }
  // ---------- navigation ----------
  function switchView(v) {
    if (v !== "map") setFull(false);
    document.querySelectorAll(".menu[data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === v));
    document.querySelectorAll(".view").forEach((s) => s.classList.toggle("active", s.id === "view-" + v));
    $("#filterBar").hidden = v === "entry";
    if (v === "entry" && (!isFinite(en.lat) || Date.now() - en.gpsAt > 120000)) getGps();
    try { history.replaceState(null, "", v === "dashboard" ? location.pathname : "#" + v); } catch (e) { /* ignore */ }
    setTimeout(() => { if (map) map.invalidateSize(); if (v === "entry") drawTrack(); fitVisible(); Object.values(charts).forEach((c) => c.resize()); }, 60);
  }
  function locateReport(r) {
    if (!r || !r.hasCoord || !map) return;
    switchView("map");
    setTimeout(() => { map.setView([r.lat, r.lon], 16); L.popup(POP()).setLatLng([r.lat, r.lon]).setContent(repPopup(r)).openOn(map); }, 120);
  }
  function locateCamp(c) {
    if (!c || !c.hasCoord || !map) return;
    switchView("map");
    state.selKey = c.key; renderMaps(false);
    setTimeout(() => { drawSelection(true); L.popup(Object.assign(POP(), { offset: [0, -40] })).setLatLng([c.lat, c.lon]).setContent(campPopup(c)).openOn(map); }, 150);
  }
  function openLightbox(img) {
    const lb = $("#lightbox"), li = lb.querySelector("img");
    li.dataset.alt = img.dataset.alt ? img.dataset.alt.replace(/=w\d+$/, "=w1600") : "";
    li.onerror = () => { if (li.dataset.alt) { li.src = li.dataset.alt; li.dataset.alt = ""; } };
    li.src = img.dataset.tried ? img.src : img.dataset.big || img.src;
    lb.querySelector(".lb-open").href = img.dataset.url || img.src;
    lb.hidden = false;
  }
  function applyBranding() {
    const B = CFG.branding;
    $("#govLine").textContent = B.govLine; $("#titleSmall").textContent = B.titleSmall; $("#titleMain").textContent = B.titleMain; $("#titleSub").textContent = B.titleSub;
    if (B.logoLeft) $("#logoLeft").src = B.logoLeft;
    if (B.logoRight) $("#logoRight").src = B.logoRight;
    document.title = B.titleMain + " – " + B.titleSmall;
    $("#yr").textContent = new Date().getFullYear();
    const tick = () => ($("#clock").textContent = new Date().toLocaleString("en-IN", { weekday: "short", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }));
    tick(); setInterval(tick, 30000);
  }
  function setSeg(v) { $("#f_photo").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.dataset.v === v)); }

  document.addEventListener("DOMContentLoaded", () => {
    applyBranding();
    initMaps(); initEntry();
    document.querySelectorAll(".menu[data-view]").forEach((t) => t.addEventListener("click", () => switchView(t.dataset.view)));
    document.querySelectorAll("[data-goto]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); switchView(a.dataset.goto); }));
    $("#f_photo").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; setSeg(b.dataset.v); state.pPhoto = b.dataset.v; refreshOptions(); markDirty(); });
    $("#f_search").addEventListener("input", (e) => { state.pSearch = e.target.value.trim().toLowerCase(); markDirty(); });
    $("#f_search").addEventListener("keydown", (e) => { if (e.key === "Enter") { refreshOptions(); commitFilters(); } });
    $("#f_from").addEventListener("change", (e) => { state.pFrom = e.target.value; refreshOptions(); markDirty(); });
    $("#f_to").addEventListener("change", (e) => { state.pTo = e.target.value; refreshOptions(); markDirty(); });
    $("#applyBtn").addEventListener("click", commitFilters);
    $("#resetBtn").addEventListener("click", () => {
      state.pending = {}; state.pPhoto = ""; state.pSearch = ""; state.pFrom = ""; state.pTo = "";
      $("#f_search").value = ""; $("#f_from").value = ""; $("#f_to").value = ""; setSeg(""); commitFilters();
    });
    $("#refreshBtn").addEventListener("click", load);
    $("#printBtn").addEventListener("click", printPane);
    $("#csvBtn").addEventListener("click", () => downloadCsv(false));
    $("#xlsxBtn").addEventListener("click", () => downloadXlsx(false));
    $("#csvBtn2").addEventListener("click", () => downloadCsv(true));
    $("#xlsxBtn2").addEventListener("click", () => downloadXlsx(true));
    $("#rType").addEventListener("change", renderReport);
    $("#regMonth").addEventListener("change", renderRegister);
    ["#pRows", "#pCols", "#pVal"].forEach((s) => $(s).addEventListener("change", renderPivot));
    document.querySelectorAll(".rtab").forEach((b) => b.addEventListener("click", () => {
      document.querySelectorAll(".rtab").forEach((x) => x.classList.toggle("on", x === b));
      document.querySelectorAll(".rpane").forEach((p) => (p.hidden = p.dataset.r !== b.dataset.r));
    }));
    $("#recordsTable").addEventListener("click", (e) => {
      const th = e.target.closest("th.sortable");
      if (th) { e.stopPropagation(); const h = th.dataset.h; state.sortDir = state.sortKey === h ? -state.sortDir : 1; state.sortKey = h; renderRecords(); }
    });
    document.addEventListener("click", (e) => {
      if (e.target.classList.contains("pthumb")) { e.preventDefault(); e.stopPropagation(); openLightbox(e.target); return; }
      if (e.target.matches(".lightbox, .lb-close")) { $("#lightbox").hidden = true; return; }
      if (e.target.closest("[data-edclose]") || e.target.id === "edModal") { closeEd(); return; }
      const eb = e.target.closest("[data-edit]"), db = e.target.closest("[data-del]");
      if (eb) { askEdit(state.reports[+eb.dataset.edit]); return; }
      if (db) { askDelete(state.reports[+db.dataset.del], 1); return; }
      const kb = e.target.closest("[data-kml]");
      if (kb) { const r = state.reports[+kb.dataset.kml]; download(new Blob([r.raw[state.col.kml]], { type: "application/vnd.google-earth.kml+xml" }), `ATR_track_${r.id || r.i}_${r.camp.replace(/\W+/g, "_")}_${r.day}.kml`); return; }
      const cf = e.target.closest("[data-campf]");
      if (cf) { state.pending = { ...state.filters, camp: cf.dataset.campf }; commitFilters(); switchView("records"); return; }
      const lc = e.target.closest("[data-locate]");
      if (lc) { locateCamp(state.camps.find((c) => c.key === lc.dataset.locate)); return; }
      const tr = e.target.closest("tr.go[data-i]");
      if (tr) locateReport(state.reports[+tr.dataset.i]);
    });
    document.addEventListener("keydown", (e) => { if (e.key !== "Escape") return; if (!$("#lightbox").hidden) $("#lightbox").hidden = true; else if (!$("#edModal").hidden) closeEd(); else setFull(false); });
    document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) setFull(false); });
    $("#fbToggle").addEventListener("click", () => setFilterHidden(!filterHidden()));
    setFilterHidden(savedFilterHidden());
    $("#edBox").addEventListener("submit", submitEd);
    document.addEventListener("error", (e) => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement) || !img.classList.contains("pthumb")) return;
      if (img.dataset.alt && !img.dataset.tried) { img.dataset.tried = "1"; img.src = img.dataset.alt; return; }
      const holder = img.closest(".ph");
      if (holder) { img.replaceWith(Object.assign(document.createElement("span"), { textContent: "⛺" })); return; }
      img.replaceWith(Object.assign(document.createElement("a"), { href: img.dataset.url, target: "_blank", rel: "noopener", textContent: "📷 Open photo", className: "photo-link" }));
    }, true);
    load();
    const start = location.hash.slice(1);
    if (document.getElementById("view-" + start)) switchView(start);
  });

  window.__BC = { state, parseDate, parseCoord, ingest };
})();
