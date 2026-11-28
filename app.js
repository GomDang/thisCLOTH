/* 이옷누구꺼야 V0.1.0 — runs entirely on the phone. No server. */
"use strict";
const APP_VERSION = "0.1.0";
const DAY = 86400000;
const MAX_KEEP_DAYS = 30;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const WD = ["일", "월", "화", "수", "목", "금", "토"];

/* ================= storage ================= */
const DB = (() => {
  const stores = ["classes", "sessions", "kids", "reports", "meta"];
  const mem = Object.fromEntries(stores.map(s => [s, new Map()]));
  let dbp = null;
  const rq = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const done = t => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  function open() {
    if (dbp) return dbp;
    dbp = new Promise(res => {
      try {
        const r = indexedDB.open("ot-nugu-app", 1);
        r.onupgradeneeded = () => { const d = r.result; stores.forEach(s => d.objectStoreNames.contains(s) || d.createObjectStore(s, { keyPath: s === "meta" ? "key" : "id" })); };
        r.onsuccess = () => res(r.result);
        r.onerror = () => res(null);
      } catch (e) { res(null); }
    });
    return dbp;
  }
  const key = (n, o) => n === "meta" ? o.key : o.id;
  return {
    async ok() { return !!(await open()); },
    async all(n) { const d = await open(); if (!d) return [...mem[n].values()]; try { return await rq(d.transaction(n).objectStore(n).getAll()); } catch (e) { return []; } },
    async get(n, k) { const d = await open(); if (!d) return mem[n].get(k); try { return await rq(d.transaction(n).objectStore(n).get(k)); } catch (e) { return undefined; } },
    async put(n, arr) { arr = [].concat(arr); const d = await open(); if (!d) { arr.forEach(o => mem[n].set(key(n, o), o)); return; } const t = d.transaction(n, "readwrite"); arr.forEach(o => t.objectStore(n).put(o)); return done(t); },
    async del(n, keys) { keys = [].concat(keys); const d = await open(); if (!d) { keys.forEach(k => mem[n].delete(k)); return; } const t = d.transaction(n, "readwrite"); keys.forEach(k => t.objectStore(n).delete(k)); return done(t); },
    async clear(n) { const d = await open(); if (!d) { mem[n].clear(); return; } const t = d.transaction(n, "readwrite"); t.objectStore(n).clear(); return done(t); }
  };
})();
async function meta(k, def) { const r = await DB.get("meta", k); return r ? r.value : def; }
async function setMeta(k, v) { await DB.put("meta", { key: k, value: v }); }

/* ================= dates & class days ================= */
const pad = n => String(n).padStart(2, "0");
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const toMin = t => { if (!t) return null; const m = /^(\d{1,2}):(\d{2})/.exec(String(t).trim()); return m ? +m[1] * 60 + +m[2] : null; };
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const fmtDate = s => { const d = parseYmd(s); return `${d.getMonth() + 1}/${d.getDate()} ${WD[d.getDay()]}`; };
const fmtDT = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const S = { classes: [], sessions: [], reports: [], retention: 5, holidays: [] };

function classWeekdays() {
  const set = new Set(); S.classes.forEach(c => (c.days || []).forEach(d => set.add(d)));
  return set.size ? set : new Set([1, 2, 3, 4, 5]);
}
function isClassDay(d) { return classWeekdays().has(d.getDay()) && !S.holidays.includes(ymd(d)); }
/* class days that have passed since the record's day (the record's own day is day 1) */
function classDaysSince(dayStr) {
  const start = parseYmd(dayStr), today = parseYmd(ymd(new Date()));
  let n = 0; for (let d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) if (isClassDay(d) || ymd(d) === dayStr) n++;
  return n;
}
function keepLimit(extra) { return S.retention + (extra || 0); }
function sessionExtra(s) {
  const checking = S.reports.some(r => r.status === "checking" && (r.sessionIds || []).includes(s.id));
  return (s.extra || 0) + (checking ? S.retention : 0);
}
function sessionLeft(s) { return keepLimit(sessionExtra(s)) - classDaysSince(s.date); }
function sessionExpired(s) {
  if (s.sample) return false;
  return sessionLeft(s) < 0 || Date.now() - s.takenAt > MAX_KEEP_DAYS * DAY;
}
function reportExpired(r) {
  const extra = r.status === "checking" ? S.retention : 0;
  return keepLimit(extra) - classDaysSince(ymd(new Date(r.createdAt))) < 0 || Date.now() - r.createdAt > MAX_KEEP_DAYS * DAY;
}
function leftText(s) {
  if (s.sample) return "예시 · 직접 지울 때까지";
  const n = sessionLeft(s);
  const ext = sessionExtra(s) ? "연장됨 · " : "";
  return n <= 0 ? `${ext}오늘까지 보관` : `${ext}${n}수업일 남음`;
}
async function purge() {
  const all = await DB.all("sessions");
  for (const s of all.filter(sessionExpired)) await deleteSession(s.id);
  const reps = await DB.all("reports");
  const old = reps.filter(reportExpired).map(r => r.id);
  if (old.length) await DB.del("reports", old);
}
async function deleteSession(id) {
  const kids = (await DB.all("kids")).filter(k => k.sessionId === id).map(k => k.id);
  if (kids.length) await DB.del("kids", kids);
  await DB.del("sessions", id);
}
async function reload() {
  S.classes = await DB.all("classes");
  S.sessions = await DB.all("sessions");
  S.reports = await DB.all("reports");
  S.retention = await meta("retention", 5);
  S.holidays = await meta("holidays", []);
}

/* ================= colour features ================= */
function rgb2hsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; let h = 0;
  if (d) { if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h *= 60; if (h < 0) h += 360; }
  return [h, mx ? d / mx : 0, mx];
}
function rgb2lab(r, g, b) {
  const f = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const R = f(r), G = f(g), B = f(b);
  let x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047, y = R * 0.2126 + G * 0.7152 + B * 0.0722, z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const t = v => v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116; x = t(x); y = t(y); z = t(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
function colorName([r, g, b]) {
  const [h, s, v] = rgb2hsv(r, g, b);
  if (v < 0.2) return "검정";
  if (s < 0.16) return v > 0.86 ? "흰색" : v > 0.58 ? "밝은 회색" : v > 0.32 ? "회색" : "진회색";
  if (s < 0.35 && v > 0.65 && h >= 20 && h < 60) return "베이지";
  if (h >= 15 && h < 45 && v < 0.6) return "갈색";
  if (h < 15 || h >= 340) return (s < 0.5 && v > 0.7) ? "분홍" : "빨강";
  if (h < 42) return "주황"; if (h < 68) return "노랑";
  if (h < 165) return v < 0.4 ? "진초록" : "초록";
  if (h < 200) return "하늘색"; if (h < 255) return v < 0.5 ? "남색" : "파랑";
  if (h < 295) return "보라"; return "분홍";
}
const N = 64;
const workC = document.createElement("canvas"); workC.width = N; workC.height = N;
const workX = workC.getContext("2d", { willReadFrequently: true });
function extract(src, rect) {
  workX.clearRect(0, 0, N, N);
  workX.drawImage(src, rect.x, rect.y, rect.w, rect.h, 0, 0, N, N);
  const px = workX.getImageData(0, 0, N, N).data;
  const hist = new Array(16).fill(0), gray = new Float32Array(N * N), wt = new Float32Array(N * N), pts = [];
  let wsum = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, o = i * 4, r = px[o], g = px[o + 1], b = px[o + 2];
    const dx = (x + 0.5) / N - 0.5, dy = (y + 0.5) / N - 0.5, w = Math.exp(-(dx * dx + dy * dy) / (2 * 0.3 * 0.3));
    wt[i] = w; wsum += w; gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    const [h, s, v] = rgb2hsv(r, g, b);
    if (s < 0.2 || v < 0.18) hist[12 + (v < 0.25 ? 0 : v < 0.5 ? 1 : v < 0.8 ? 2 : 3)] += w;
    else { const hf = (h - 15) / 30, b0 = Math.floor(hf), f = hf - b0; hist[(b0 + 12) % 12] += w * (1 - f); hist[(b0 + 13) % 12] += w * f; }
    if ((x + y) % 2 === 0) pts.push([...rgb2lab(r, g, b), w, r, g, b]);
  }
  for (let i = 0; i < 16; i++) hist[i] = +(hist[i] / wsum).toFixed(4);
  const ori = [0, 0, 0, 0]; let strong = 0, tw = 0;
  for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
    const i = y * N + x, gx = gray[i + 1] - gray[i - 1], gy = gray[i + N] - gray[i - N], m = Math.hypot(gx, gy), w = wt[i]; tw += w;
    if (m > 24) { strong += w; let a = Math.atan2(gy, gx); if (a < 0) a += Math.PI; const af = a / (Math.PI / 4), a0 = Math.floor(af) % 4, f = af - Math.floor(af); ori[a0] += w * (1 - f); ori[(a0 + 1) % 4] += w * f; }
  }
  const os = ori.reduce((a, b) => a + b, 0) || 1;
  return { hist, dom: kmeans(pts, 3), tex: { edge: +(strong / tw).toFixed(4), ori: ori.map(v => +(v / os).toFixed(3)) } };
}
function kmeans(pts, k) {
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const cents = [pts.reduce((m, p) => p[3] > m[3] ? p : m, pts[0]).slice(0, 3)];
  while (cents.length < k) { let far = pts[0], fd = -1; for (const p of pts) { const d = Math.min(...cents.map(c => d2(p, c))) * p[3]; if (d > fd) { fd = d; far = p; } } cents.push(far.slice(0, 3)); }
  let acc;
  for (let it = 0; it < 10; it++) {
    acc = cents.map(() => [0, 0, 0, 0, 0, 0, 0]);
    for (const p of pts) { let bi = 0, bd = Infinity; for (let c = 0; c < k; c++) { const d = d2(p, cents[c]); if (d < bd) { bd = d; bi = c; } } const a = acc[bi], w = p[3]; a[0] += p[0] * w; a[1] += p[1] * w; a[2] += p[2] * w; a[3] += w; a[4] += p[4] * w; a[5] += p[5] * w; a[6] += p[6] * w; }
    acc.forEach((a, c) => { if (a[3]) cents[c] = [a[0] / a[3], a[1] / a[3], a[2] / a[3]]; });
  }
  const tot = acc.reduce((s, a) => s + a[3], 0);
  return acc.filter(a => a[3] > 0).map(a => ({ lab: [a[0] / a[3], a[1] / a[3], a[2] / a[3]].map(v => +v.toFixed(1)), rgb: [a[4] / a[3], a[5] / a[3], a[6] / a[3]].map(Math.round), w: +(a[3] / tot).toFixed(3) })).sort((a, b) => b.w - a.w);
}
function smooth(h) { const o = h.slice(); for (let i = 0; i < 12; i++) o[i] = h[i] * 0.6 + h[(i + 11) % 12] * 0.2 + h[(i + 1) % 12] * 0.2; return o; }
/* mode "worn": colour 42 / main colours 40 / pattern 18. mode "outer": 50 / 40 / 10, no stripe direction, lightness counts half (folds darken). */
function similarity(A, B, mode = "worn") {
  const ha = smooth(A.hist), hb = smooth(B.hist); let hs = 0; for (let i = 0; i < 16; i++) hs += Math.min(ha[i], hb[i]);
  const lw = mode === "outer" ? 0.5 : 1;
  const dist = (p, q) => Math.hypot((p.lab[0] - q.lab[0]) * lw, p.lab[1] - q.lab[1], p.lab[2] - q.lab[2]);
  const dir = (P, Q) => P.reduce((s, p) => s + p.w * Math.min(...Q.map(q => dist(p, q))), 0);
  const ds = Math.exp(-((dir(A.dom, B.dom) + dir(B.dom, A.dom)) / 2) / 20);
  const ea = A.tex.edge, eb = B.tex.edge;
  let ts;
  if (mode === "outer") ts = Math.max(0, 1 - Math.abs(ea - eb) * 2.5);
  else { const oriD = A.tex.ori.reduce((s, v, i) => s + Math.abs(v - B.tex.ori[i]), 0) / 2; ts = Math.max(0, 1 - Math.abs(ea - eb) * 2.2 - oriD * Math.min(ea, eb) * 3); }
  const w = mode === "outer" ? [0.5, 0.4, 0.1] : [0.42, 0.4, 0.18];
  return { total: w[0] * hs + w[1] * ds + w[2] * ts, color: (hs + ds) / 2, pattern: ts };
}
function patternName(f, outer) { const e = f.tex.edge, mo = Math.max(...f.tex.ori); if (e < 0.06) return "민무늬"; if (!outer && mo > 0.5) return "줄무늬"; return "무늬 있음"; }
function describe(f, outer) {
  const seen = new Set(), colors = [];
  f.dom.filter(d => d.w >= 0.18).slice(0, 2).forEach(d => { const name = colorName(d.rgb); if (!seen.has(name)) { seen.add(name); colors.push({ name, rgb: d.rgb }); } });
  return { colors, pattern: patternName(f, outer), text: colors.map(c => c.name).join("·") + " " + patternName(f, outer) };
}
const chipsHTML = d => d.colors.map(c => `<span class="chip"><span class="sw" style="background:rgb(${c.rgb.join(",")})"></span>${esc(c.name)}</span>`).join("") + `<span class="chip">· ${esc(d.pattern)}</span>`;
const gradeOf = p => p >= 0.7 ? ["유력", "ok"] : p >= 0.5 ? ["가능", "warn"] : ["낮음", ""];

/* ================= face detection ================= */
let modelsP = null, modelState = "idle", faceReady = false;
function loadModels() {
  if (!modelsP) {
    modelState = "loading";
    modelsP = (async () => {
      if (!window.faceapi) throw new Error("lib");
      try { await faceapi.tf.setBackend("webgl"); } catch (e) { await faceapi.tf.setBackend("cpu"); }
      await faceapi.tf.ready();
      /* models ship with the app (./models); if missing, use the same files from the library's CDN */
      const MODEL_SRC = ["./models", "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.13/model"];
      for (const net of [faceapi.nets.tinyFaceDetector, faceapi.nets.ssdMobilenetv1]) {
        let ok = false;
        for (const u of MODEL_SRC) { try { await net.loadFromUri(u); ok = true; break; } catch (e) {} }
        if (!ok) throw new Error("model");
      }
      modelState = "ready";
    })();
    modelsP.catch(() => { modelsP = null; modelState = "failed"; });
  }
  return modelsP;
}
function iou(a, b) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y), x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1); return i / (a.w * a.h + b.w * b.h - i || 1);
}
/* fast pass = whole photo only (head count right after shooting).
   tile pass = overlapping tiles so small faces at the back of the room are found too. */
const SSD = () => new faceapi.SsdMobilenetv1Options({ minConfidence: 0.45, maxResults: 100 });
function mergeFaces(found) {
  found = found.slice().sort((a, b) => b.score - a.score);
  const keep = [];
  for (const f of found) if (!keep.some(k => iou(k, f) > 0.3 || (Math.abs(k.x + k.w / 2 - f.x - f.w / 2) < k.w * 0.5 && Math.abs(k.y + k.h / 2 - f.y - f.h / 2) < k.h * 0.5))) keep.push(f);
  return keep.sort((a, b) => (Math.round(a.y / (a.h * 2)) - Math.round(b.y / (b.h * 2))) || a.x - b.x);
}
async function detectFast(canvas) {
  await loadModels();
  return mergeFaces((await faceapi.detectAllFaces(canvas, SSD())).map(d => ({ x: d.box.x, y: d.box.y, w: d.box.width, h: d.box.height, score: d.score })));
}
async function detectTiles(canvas, base) {
  await loadModels();
  const found = base.slice(), W = canvas.width, H = canvas.height;
  if (Math.max(W, H) > 900) {
    const cols = W >= H ? 3 : 2, rows = W >= H ? 2 : 3, tw = W / cols * 1.3, th = H / rows * 1.3;
    const tile = document.createElement("canvas"), tx = tile.getContext("2d");
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const x = Math.max(0, Math.min(W - tw, c * W / cols - (tw - W / cols) / 2)), y = Math.max(0, Math.min(H - th, r * H / rows - (th - H / rows) / 2));
      tile.width = Math.round(tw); tile.height = Math.round(th); tx.drawImage(canvas, x, y, tw, th, 0, 0, tile.width, tile.height);
      (await faceapi.detectAllFaces(tile, SSD())).forEach(d => found.push({ x: x + d.box.x, y: y + d.box.y, w: d.box.width, h: d.box.height, score: d.score }));
    }
  }
  return mergeFaces(found);
}
async function detectFaces(canvas) { return detectTiles(canvas, await detectFast(canvas)); }
async function detectQuick(video) {
  const r = await faceapi.detectAllFaces(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.4 }));
  return r.map(d => ({ x: d.box.x, y: d.box.y, w: d.box.width, h: d.box.height }));
}

/* ================= regions from a face ================= */
function faceFromBox(b) { return { x: b.x + b.w * 0.32, y: b.y + b.h * 0.03, w: b.w * 0.36, h: b.w * 0.36, manual: true }; }
function regions(f) {
  const cx = f.x + f.w / 2;
  return {
    face: { x: cx - f.w * 0.85, y: f.y - f.h * 0.45, w: f.w * 1.7, h: f.h * 1.7 },
    person: { x: cx - f.w * 1.8, y: f.y - f.h * 0.4, w: f.w * 3.6, h: f.h * 5.6 },
    top: { x: cx - f.w * 1.05, y: f.y + f.h * 1.4, w: f.w * 2.1, h: f.h * 1.8 },
    bottom: { x: cx - f.w * 0.8, y: f.y + f.h * 3.6, w: f.w * 1.6, h: f.h * 1.8 },
    outer: { x: cx - f.w * 1.5, y: f.y + f.h * 1.3, w: f.w * 3.0, h: f.h * 3.2 }
  };
}
function clip(r, W, H) { const x = Math.max(0, r.x), y = Math.max(0, r.y), x2 = Math.min(W, r.x + r.w), y2 = Math.min(H, r.y + r.h); return x2 - x > 4 && y2 - y > 4 ? { x, y, w: x2 - x, h: y2 - y } : null; }
function inside(r, W, H) { const c = clip(r, W, H); return c ? (c.w * c.h) / (r.w * r.h) : 0; }
function cropURL(src, r, max) {
  const c0 = clip(r, src.width, src.height); if (!c0) return "";
  const s = Math.min(1, max / Math.max(c0.w, c0.h)), c = document.createElement("canvas"); c.width = Math.max(1, Math.round(c0.w * s)); c.height = Math.max(1, Math.round(c0.h * s));
  c.getContext("2d").drawImage(src, c0.x, c0.y, c0.w, c0.h, 0, 0, c.width, c.height); return c.toDataURL("image/jpeg", 0.8);
}

/* ================= photo quality ================= */
function photoQuality(canvas) {
  const M = 256, s = M / Math.max(canvas.width, canvas.height), w = Math.round(canvas.width * s), h = Math.round(canvas.height * s);
  const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(canvas, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, g = new Float32Array(w * h); let sum = 0, dark = 0, light = 0;
  for (let i = 0; i < w * h; i++) { const v = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; g[i] = v; sum += v; if (v < 30) dark++; if (v > 245) light++; }
  let lap = 0, lm = 0, n = 0; const L = [];
  for (let yy = 1; yy < h - 1; yy++) for (let xx = 1; xx < w - 1; xx++) { const i = yy * w + xx; const v = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]; L.push(v); lm += v; n++; }
  lm /= n; for (const v of L) lap += (v - lm) ** 2; lap /= n;
  const mean = sum / (w * h), issues = [];
  if (lap < 40) issues.push("사진이 흔들렸거나 초점이 안 맞았어요. 다시 찍어 주세요.");
  if (mean < 60 || dark / (w * h) > 0.35) issues.push("너무 어두워요. 불을 켜거나 창 쪽을 등지고 찍어 주세요.");
  if (mean > 205 || light / (w * h) > 0.3) issues.push("너무 밝아요. 창이나 조명을 정면으로 찍지 않게 해 주세요.");
  return { sharp: Math.round(lap), bright: Math.round(mean), issues };
}
function gradeKids(kids, W, H) {
  kids.forEach(k => {
    const r = regions(k.face), reasons = []; let level = 0;
    const topIn = inside(r.top, W, H);
    if (k.face.manual) { reasons.push("얼굴이 안 보여요 (직접 그린 칸)"); level = Math.max(level, 1); }
    else if (k.face.w < 28) { reasons.push("얼굴이 작게 찍혔어요"); level = Math.max(level, 1); }
    if (topIn < 0.6) { reasons.push("옷이 사진 밖으로 나갔어요"); level = 2; }
    else if (r.top.w * Math.min(1, topIn) < 50) { reasons.push("옷이 너무 작게 찍혔어요"); level = 2; }
    let cover = 0;
    kids.forEach(o => { if (o === k || o.face.w <= k.face.w * 0.9) return; const ro = regions(o.face); const a = { x: ro.face.x, y: ro.face.y, w: ro.face.w, h: ro.face.h + ro.top.h }; const x1 = Math.max(a.x, r.top.x), y1 = Math.max(a.y, r.top.y), x2 = Math.min(a.x + a.w, r.top.x + r.top.w), y2 = Math.min(a.y + a.h, r.top.y + r.top.h); cover += Math.max(0, x2 - x1) * Math.max(0, y2 - y1); });
    const cr = cover / (r.top.w * r.top.h);
    if (cr > 0.45) { reasons.push("앞 친구에게 옷이 가려졌어요"); level = 2; } else if (cr > 0.25) { reasons.push("옷이 조금 가려졌어요"); level = Math.max(level, 1); }
    if (!k.face.manual && k.face.score < 0.55) { reasons.push("인식이 약해요. 맞는지 확인해 주세요"); level = Math.max(level, 1); }
    k.grade = ["ok", "warn", "bad"][level]; k.reasons = reasons;
  });
}

/* ================= UI helpers ================= */
function toast(t) { const el = $("#toast"); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, 2800); }
const layer = $("#layer");
function openLayer(html, cls = "page") { const el = document.createElement("div"); el.className = cls; el.innerHTML = html; layer.appendChild(el); return el; }
function closeLayer(el) { el && el.remove(); }
function sheet(html) { const el = openLayer(`<div class="panel">${html}</div>`, "sheet"); el.addEventListener("click", e => { if (e.target === el) closeLayer(el); }); return el; }
function pageShell(title, right = "") {
  return `<header class="appbar"><div class="row"><button class="iconbtn" data-close type="button" aria-label="뒤로"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 5l-7 7 7 7"/></svg></button><h1>${title}</h1>${right}</div></header><main class="pmain" style="padding-bottom:40px"></main>`;
}
function openPage(title, right) { const el = openLayer(pageShell(title, right)); el.querySelector("[data-close]").addEventListener("click", () => closeLayer(el)); return { el, main: el.querySelector("main") }; }
function seg(id, opts, val) { return `<div class="seg" id="${id}" role="group">${opts.map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${v === val}">${l}</button>`).join("")}</div>`; }
function bindSeg(root, id, cb) { const el = root.querySelector("#" + id); el.querySelectorAll("button").forEach(b => b.addEventListener("click", () => { el.querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", String(x === b))); cb(b.dataset.v); })); }
function loadImageFile(file) { return new Promise((res, rej) => { const u = URL.createObjectURL(file); const i = new Image(); i.onload = () => { res(i); URL.revokeObjectURL(u); }; i.onerror = () => rej(new Error("img")); i.src = u; }); }
function toCanvas(img, max) { const w0 = img.naturalWidth || img.videoWidth || img.width, h0 = img.naturalHeight || img.videoHeight || img.height, s = Math.min(1, max / Math.max(w0, h0)); const c = document.createElement("canvas"); c.width = Math.round(w0 * s); c.height = Math.round(h0 * s); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); return c; }
function pickFile(capture) { return new Promise(res => { const i = document.createElement("input"); i.type = "file"; i.accept = "image/*"; if (capture) i.setAttribute("capture", "environment"); i.onchange = () => res(i.files[0] || null); i.click(); }); }
function canvasPoint(cv, e) { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * cv.width / r.width, y: (e.clientY - r.top) * cv.height / r.height }; }
function labelScale(cv) { const r = cv.getBoundingClientRect(); return r.width ? cv.width / r.width : 1; }
/* autocomplete for text fields: earlier values appear as buttons under the field (works the same on Android and iPhone) */
const uniq = a => [...new Set(a.map(v => String(v || "").trim()).filter(Boolean))];
function pastValues(key) {
  const fromCls = S.classes.map(c => c[key]), fromSes = key === "name" || key === "place" ? S.sessions.filter(x => !x.sample).sort((a, b) => b.takenAt - a.takenAt).map(x => x[key]) : [];
  return uniq([...fromSes, ...fromCls]);
}
function suggest(input, values, onPick) {
  if (!input || !values.length) return;
  input.setAttribute("autocomplete", "off");
  const box = document.createElement("div"); box.className = "suggest"; box.hidden = true; input.after(box);
  const show = () => {
    const q = input.value.trim().toLowerCase().replace(/\s+/g, "");
    const hit = values.filter(v => { const t = v.toLowerCase().replace(/\s+/g, ""); return !q || (t.includes(q) && t !== q); }).slice(0, 6);
    box.innerHTML = hit.map(v => `<button type="button" class="pill">${esc(v)}</button>`).join(""); box.hidden = !hit.length;
    box.querySelectorAll("button").forEach((b, i) => b.addEventListener("pointerdown", e => { e.preventDefault(); input.value = hit[i]; box.hidden = true; if (onPick) onPick(hit[i]); }));
  };
  input.addEventListener("focus", show); input.addEventListener("input", show);
  input.addEventListener("blur", () => setTimeout(() => { box.hidden = true; }, 150));
}
function armTwice(btn, label, armed, fn) { btn.addEventListener("click", () => { if (btn.dataset.armed) { fn(); return; } btn.dataset.armed = "1"; btn.textContent = armed; setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = label; } }, 3500); }); }
function todayClasses() { const d = new Date().getDay(); return S.classes.filter(c => (c.days || []).includes(d)).sort((a, b) => (toMin(a.start) ?? 0) - (toMin(b.start) ?? 0)); }
function sessionFor(cls, day = ymd(new Date())) { return S.sessions.filter(s => s.classId === cls.id && s.date === day).sort((a, b) => b.takenAt - a.takenAt)[0]; }
function nextMeeting(classId, after = new Date()) {
  const c = S.classes.find(x => x.id === classId); if (!c || !(c.days || []).length) return null;
  for (let i = 1; i <= 14; i++) { const d = new Date(after); d.setDate(d.getDate() + i); if ((c.days || []).includes(d.getDay()) && !S.holidays.includes(ymd(d))) return `${d.getMonth() + 1}월 ${d.getDate()}일(${WD[d.getDay()]}) ${c.start || ""} ${c.place || ""}`.trim(); }
  return null;
}

/* ================= tabs ================= */
let TAB = "today";
function showTab(t) {
  if (t === "camera") { startCapture(); return; }
  TAB = t;
  $$(".tabbar button").forEach(b => b.dataset.tab === t ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  ["today", "find", "reports", "classes", "settings"].forEach(v => $("#v-" + v).hidden = v !== t);
  render(); window.scrollTo(0, 0);
}
$$(".tabbar button").forEach(b => b.addEventListener("click", () => showTab(b.dataset.tab)));
$("#open-settings").addEventListener("click", () => showTab("settings"));
async function render() {
  await reload();
  ({ today: renderToday, find: renderFind, reports: renderReports, classes: renderClasses, settings: renderSettings })[TAB]();
}

/* ================= TODAY ================= */
function renderToday() {
  const v = $("#v-today"), d = new Date(), list = todayClasses(), nm = nowMin();
  const next = list.find(c => !sessionFor(c) && (toMin(c.end) ?? 1440) > nm - 10);
  const open = S.reports.filter(r => r.status === "checking").length;
  const sample = S.sessions.some(s => s.sample);
  let html = `<p class="lbl">${d.getMonth() + 1}월 ${d.getDate()}일 ${WD[d.getDay()]}요일</p>`;
  if (!S.classes.length) {
    html += `<div class="card hi"><h2>시간표를 먼저 올려 주세요</h2><p class="muted small">시간표가 있으면 지금 시간에 맞는 수업을 앱이 골라 줘요. 없어도 바로 찍을 수 있어요.</p>
      <div class="btns"><button class="btn tag" id="t-sched" type="button">시간표 올리기</button><button class="btn" id="t-quick" type="button">수업 정보 넣고 바로 찍기</button></div></div>`;
  } else if (next) {
    const st = toMin(next.start), soon = st != null ? st - nm : null;
    const when = soon == null ? "" : soon > 0 ? `${soon}분 뒤 시작` : (toMin(next.end) ?? 0) > nm ? "수업 중" : "";
    html += `<div class="card hi"><div class="row"><span class="pill ${when ? "ok" : ""}">${when || "다음 수업"}</span><span class="sp"></span><span class="lbl">다음 수업</span></div>
      <h2>${esc(next.start || "")} ${esc(next.name)}</h2><p class="muted small">${esc(next.place)} · 참가 ${next.size || "?"}명${next.teacher ? " · " + esc(next.teacher) : ""}</p>
      <button class="btn tag" id="t-shoot" type="button" data-cid="${next.id}">촬영 시작</button></div>`;
  } else {
    html += `<div class="card"><h3>오늘 남은 수업이 없어요</h3><button class="btn" id="t-quick" type="button">다른 수업 찍기</button></div>`;
  }
  if (list.length) {
    html += `<div class="card list">${list.map(c => { const s = sessionFor(c); const warn = s && (s.similarPairs || []).length && !s.ackLeave;
      const pill = s ? (s.mismatch ? `<span class="pill warn">${s.mismatch.found}/${s.mismatch.expected} 찍음</span>` : `<span class="pill ok">${s.kidCount}/${s.expected} 찍음</span>`) : `<span class="pill">아직</span>`;
      return `<div><span class="time">${esc(c.start || "")}</span><span class="sp"><b>${esc(c.name)}</b> <span class="muted small">${esc(c.place)}</span></span>${warn ? `<span class="pill warn">하교 전 확인</span>` : pill}</div>`; }).join("")}</div>`;
  }
  html += `<button class="card" id="t-reports" type="button" style="text-align:left;cursor:pointer;font:inherit;color:inherit"><div class="row"><b>안 돌려준 옷 ${open}벌</b><span class="sp"></span><span class="muted">리포트 ›</span></div></button>`;
  if (sample) html += `<p class="note">"예시" 수업은 그림으로 만든 연습용이에요. 옷 찾기 탭의 "예시 분실 옷으로 해보기"로 바로 써 볼 수 있어요. 설정에서 지울 수 있어요.</p>`;
  v.innerHTML = html;
  $("#t-sched")?.addEventListener("click", () => { showTab("classes"); });
  $("#t-quick")?.addEventListener("click", () => startCapture({ forcePick: true }));
  $("#t-shoot")?.addEventListener("click", e => startCapture({ classId: e.currentTarget.dataset.cid }));
  $("#t-reports").addEventListener("click", () => showTab("reports"));
}

/* ================= CAPTURE (W2) ================= */
function chooseClass() {
  return new Promise(res => {
    const list = todayClasses(), nm = nowMin();
    const sh = sheet(`<h2>어느 수업을 찍나요?</h2>
      ${list.length ? `<div class="list">${list.map(c => `<div><button class="rowbtn" data-cid="${c.id}" type="button"><span class="time">${esc(c.start || "")}</span><span class="sp"><b>${esc(c.name)}</b><br><span class="muted small">${esc(c.place)} · ${c.size || "?"}명</span></span>${Math.abs((toMin(c.start) ?? 9999) - nm) <= 30 ? '<span class="pill ok">지금</span>' : ""}</button></div>`).join("")}</div>` : ""}
      <div class="card" style="padding:12px"><h3>다른 수업 (바로 넣기)</h3>
        <div class="field"><label for="q-name">수업명</label><input id="q-name" type="text" placeholder="예: 로봇과학"></div>
        <div class="grid2"><div class="field"><label for="q-place">장소</label><input id="q-place" type="text" placeholder="과학실"></div><div class="field"><label for="q-size">참가 인원</label><input id="q-size" type="number" inputmode="numeric" min="1" placeholder="12"></div></div>
        <button class="btn primary" id="q-go" type="button">이 수업으로 찍기</button></div>
      <button class="btn ghost" id="q-cancel" type="button">취소</button>`);
    sh.querySelectorAll("[data-cid]").forEach(b => b.addEventListener("click", () => { closeLayer(sh); res({ cls: S.classes.find(c => c.id === b.dataset.cid) }); }));
    /* picking a known class name also fills its place and size when they are empty */
    suggest(sh.querySelector("#q-name"), pastValues("name"), v => {
      const c = S.classes.find(x => x.name === v) || S.sessions.find(x => x.name === v && !x.sample);
      if (!c) return; const pl = sh.querySelector("#q-place"), sz = sh.querySelector("#q-size");
      if (!pl.value && c.place) pl.value = c.place; if (!sz.value && (c.size || c.expected)) sz.value = c.size || c.expected;
    });
    suggest(sh.querySelector("#q-place"), pastValues("place"));
    sh.querySelector("#q-go").addEventListener("click", () => {
      const name = sh.querySelector("#q-name").value.trim(), place = sh.querySelector("#q-place").value.trim(), size = +sh.querySelector("#q-size").value;
      if (!name || !size) { toast("수업명과 참가 인원을 넣어 주세요."); return; }
      closeLayer(sh); res({ cls: { id: null, name, place, size, start: "", end: "" } });
    });
    sh.querySelector("#q-cancel").addEventListener("click", () => { closeLayer(sh); res(null); });
  });
}
/* step after the class: take a new photo or choose one already in the phone's gallery */
function chooseSource(cls) {
  return new Promise(res => {
    const sh = sheet(`<h2>${esc(cls.name)} · 사진</h2>
      <p class="muted">${esc(cls.place || "")}${cls.place ? " · " : ""}${cls.size || "?"}명</p>
      <button class="btn primary" id="src-cam" type="button">사진 촬영</button>
      <button class="btn" id="src-pick" type="button">사진 선택 (갤러리)</button>
      <button class="btn ghost" id="src-cancel" type="button">취소</button>`);
    setTimeout(() => loadModels().catch(() => {}), 300);
    sh.querySelector("#src-cam").addEventListener("click", () => { closeLayer(sh); res("camera"); });
    sh.querySelector("#src-pick").addEventListener("click", () => { closeLayer(sh); res("pick"); });
    sh.querySelector("#src-cancel").addEventListener("click", () => { closeLayer(sh); res(null); });
  });
}
async function startCapture(opt = {}) {
  await reload();
  let cls = opt.classId ? S.classes.find(c => c.id === opt.classId) : null;
  if (!cls && !opt.forcePick) { const nm = nowMin(); cls = todayClasses().find(c => !sessionFor(c) && Math.abs((toMin(c.start) ?? 9999) - nm) <= 30) || null; }
  if (!cls) { const r = await chooseClass(); if (!r) return; cls = r.cls; }
  const source = await chooseSource(cls); if (!source) return;
  const draft = { cls, expected: +cls.size || 0, photos: [], takenAt: Date.now(), source };
  shootLoop(draft, "main");
}
/* camera screen: live face count when the browser allows the camera, otherwise the phone camera app */
async function takePhoto(title, expectedRef, mode, source = "camera") {
  if (source === "pick") {
    const f = await pickFile(false); if (!f) return null;
    try { return toCanvas(await loadImageFile(f), 1600); } catch (e) { toast("사진을 열지 못했어요."); return null; }
  }
  let stream = null;
  try { if (navigator.mediaDevices?.getUserMedia) stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false }); } catch (e) { stream = null; }
  if (!stream) {
    const f = await pickFile(true); if (!f) return null;
    try { return toCanvas(await loadImageFile(f), 1600); } catch (e) { toast("사진을 열지 못했어요."); return null; }
  }
  return new Promise(res => {
    const el = openLayer(`<div class="bar"><b class="sp">${esc(title)}</b><button class="btn ghost sm" data-x type="button">닫기</button></div>
      <div class="stage"><video playsinline muted autoplay></video><canvas class="overlay"></canvas></div>
      <div class="foot">
        ${mode === "main" ? `<div class="row"><div class="counter" id="cnt"><span class="big">–</span><b>/ ${expectedRef.n}명</b></div><span class="sp"></span><span class="small">오늘 인원</span><span class="stepper"><button type="button" data-d="-1" aria-label="한 명 줄이기">−</button><b id="exp">${expectedRef.n}</b><button type="button" data-d="1" aria-label="한 명 늘리기">+</button></span></div>
        <p class="small" id="hint">구도를 잡아 주세요. 잠시 뒤에 얼굴 수를 세요.</p>` : `<p class="small">책상 위나 손에 든 옷이 보이게, 같은 자리에서 찍어 주세요.</p>`}
        <div class="row" style="justify-content:center;gap:24px"><button class="btn ghost sm" data-file type="button">사진 불러오기</button><button class="shutter" type="button" aria-label="찍기"></button><span style="width:96px"></span></div>
      </div>`, "camera");
    const video = el.querySelector("video"), ov = el.querySelector(".overlay"), ox = ov.getContext("2d");
    video.srcObject = stream; let live = true, busy = false;
    /* no counting for the first 2 seconds: the teacher is still framing the shot */
    const t0 = performance.now();
    const stop = () => { live = false; stream.getTracks().forEach(t => t.stop()); closeLayer(el); };
    el.querySelector("[data-x]").addEventListener("click", () => { stop(); res(null); });
    el.querySelector("[data-file]").addEventListener("click", async () => { const f = await pickFile(false); if (!f) return; stop(); try { res(toCanvas(await loadImageFile(f), 1600)); } catch (e) { res(null); } });
    el.querySelectorAll("[data-d]").forEach(b => b.addEventListener("click", () => { expectedRef.n = Math.max(1, expectedRef.n + +b.dataset.d); el.querySelector("#exp").textContent = expectedRef.n; el.querySelector("#cnt b").textContent = `/ ${expectedRef.n}명`; }));
    el.querySelector(".shutter").addEventListener("click", () => { const c = document.createElement("canvas"); const s = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight)); c.width = Math.round(video.videoWidth * s); c.height = Math.round(video.videoHeight * s); c.getContext("2d").drawImage(video, 0, 0, c.width, c.height); if (navigator.vibrate) navigator.vibrate(30); stop(); res(c); });
    const tick = async () => {
      if (!live) return;
      if (mode === "main" && performance.now() - t0 < 2000) el.querySelector("#hint").textContent = "구도를 잡아 주세요. 잠시 뒤에 얼굴 수를 세요.";
      else if (mode === "main" && modelState === "ready" && video.videoWidth && !busy) {
        busy = true;
        try {
          const faces = await detectQuick(video);
          const r = video.getBoundingClientRect(), sr = el.querySelector(".stage").getBoundingClientRect();
          ov.style.left = (r.left - sr.left) + "px"; ov.style.top = (r.top - sr.top) + "px"; ov.width = r.width; ov.height = r.height; ov.style.width = r.width + "px"; ov.style.height = r.height + "px";
          const sx = r.width / video.videoWidth, sy = r.height / video.videoHeight; ox.clearRect(0, 0, ov.width, ov.height); ox.strokeStyle = "#f4c542"; ox.lineWidth = 2;
          faces.forEach(f => ox.strokeRect(f.x * sx, f.y * sy, f.w * sx, f.h * sy));
          const n = faces.length, cnt = el.querySelector("#cnt"); cnt.querySelector(".big").textContent = n; cnt.classList.toggle("match", n === expectedRef.n);
          el.querySelector(".shutter").classList.toggle("go", n === expectedRef.n);
          el.querySelector("#hint").textContent = n === expectedRef.n ? "모두 보여요. 찍어 주세요." : n < expectedRef.n ? `얼굴이 ${expectedRef.n - n}명 덜 보여요. 모두 앞을 보게 해 주세요.` : `얼굴이 ${n - expectedRef.n}명 더 보여요. 선생님이나 다른 사람이 찍히나요?`;
        } catch (e) { /* keep camera usable */ }
        busy = false;
      } else if (mode === "main" && modelState !== "ready") el.querySelector("#hint").textContent = modelState === "failed" ? "얼굴 세기를 쓸 수 없어요. 찍은 뒤에 확인해요." : "얼굴 인식 준비 중이에요 (처음 한 번 약 6MB).";
      setTimeout(tick, 700);
    };
    tick();
  });
}
async function shootLoop(draft, mode) {
  const ref = { n: draft.expected };
  const canvas = await takePhoto(`${draft.cls.name} · ${draft.photos.length + 1}장째`, ref, "main", draft.source);
  draft.expected = ref.n;
  if (!canvas) { if (draft.photos.length) qualityScreen(draft); return; }
  const t0 = performance.now();
  const first = !faceReady;
  const wait = openLayer(`<div class="panel"><div class="status busy">얼굴을 세는 중이에요…</div>${first ? `<p class="small muted">처음 한 번은 얼굴 인식을 준비하느라 조금 더 걸려요.</p>` : ""}</div>`, "sheet");
  await new Promise(r => setTimeout(r, 50));
  let faces = [];
  try { faces = await detectFast(canvas); faceReady = true; } catch (e) { closeLayer(wait); toast("얼굴 인식을 불러오지 못했어요. 인터넷 연결을 확인해 주세요."); faces = null; }
  closeLayer(wait);
  const ms = Math.round(performance.now() - t0);
  const photo = { canvas, kids: (faces || []).map(f => ({ face: f })), quality: photoQuality(canvas) };
  draft.photos.push(photo);
  /* small faces: the tile pass runs after the first answer, then the count is updated */
  let tilesDone = !faces, closed = false;
  const tilesP = faces ? detectTiles(canvas, faces).then(all => { photo.kids = all.map(f => ({ face: f })); }).catch(() => {}).finally(() => { tilesDone = true; }) : Promise.resolve();
  photo.tilesP = tilesP;
  const total = () => draft.photos.reduce((s, p) => s + p.kids.length, 0), exp = draft.expected;
  if (faces && total() === exp) { if (navigator.vibrate) navigator.vibrate(40); await tilesP; qualityScreen(draft, `${total()} / ${exp}명 모두 보여요 · ${(ms / 1000).toFixed(1)}초`); return; }
  if (navigator.vibrate) navigator.vibrate([80, 60, 80]);
  const body = () => {
    const found = total(), less = found < exp;
    if (found === exp) return `<p class="big" style="color:var(--ok)">${found} / ${exp}명</p><h2>작은 얼굴까지 찾아서 모두 보여요</h2>
      <div class="btns"><button class="btn primary" id="r-go" type="button">품질 확인으로</button></div>`;
    return `<p class="big" style="color:var(--${less ? "bad" : "warn"})">${found} / ${exp}명</p>
    <h2>${less ? `${exp - found}명이 안 보여요` : `${found - exp}명이 더 보여요`}</h2>
    <p class="muted">${less ? "뒤를 돌았거나 가려진 아이가 있어요. 모두 앞을 보게 하고 다시 찍어 주세요." : "선생님이나 다른 사람이 찍혔을 수 있어요. 다음 화면에서 얼굴을 눌러 뺄 수 있어요."}${draft.photos.length > 1 ? ` (사진 ${draft.photos.length}장 합계)` : ""}</p>
    ${less ? `<button class="btn danger" id="r-retake" type="button">다시 찍기</button>` : ""}
    <div class="btns"><button class="btn" id="r-more" type="button">한 장 더 (나눠 찍기)</button><button class="btn ${less ? "" : "primary"}" id="r-go" type="button">이대로 진행</button></div>
    <p class="small muted">찍은 뒤 ${(ms / 1000).toFixed(1)}초에 확인했어요.${tilesDone ? "" : " 뒷줄의 작은 얼굴을 더 찾는 중이에요…"}</p>`;
  };
  const sh = sheet(body());
  const bind = () => {
    sh.querySelector("#r-retake")?.addEventListener("click", () => { closed = true; draft.photos.pop(); closeLayer(sh); shootLoop(draft); });
    sh.querySelector("#r-more")?.addEventListener("click", async () => { closed = true; closeLayer(sh); await tilesP; shootLoop(draft); });
    sh.querySelector("#r-go").addEventListener("click", async () => { closed = true; closeLayer(sh); await tilesP; qualityScreen(draft); });
  };
  bind();
  tilesP.then(() => { if (closed) return; const panel = sh.querySelector(".panel") || sh; panel.innerHTML = body(); bind(); if (total() === exp && navigator.vibrate) navigator.vibrate(40); });
}
function allKids(draft) { return draft.photos.flatMap((p, pi) => p.kids.map(k => Object.assign(k, { photo: pi }))); }
function qualityScreen(draft, headline) {
  const { el, main } = openPage(`${esc(draft.cls.name)} · 품질 확인`);
  let pi = 0, sel = -1, adding = false, drag = null, tap = null;
  /* removed faces can be brought back: shake the phone or press 되돌리기 */
  const undo = [];
  const off = () => draft.photos.slice(0, pi).reduce((s, q) => s + q.kids.length, 0);
  const removeSel = () => {
    if (sel < 0) return; const p = draft.photos[pi], no = off() + sel + 1;
    undo.push({ pi, idx: sel, kid: p.kids[sel], no }); p.kids.splice(sel, 1); sel = -1;
    if (navigator.vibrate) navigator.vibrate(30); paint(); toast(`${no}번을 뺐어요. 폰을 흔들면 되돌려요.`);
  };
  const restore = () => {
    const u = undo.pop(); if (!u) return;
    draft.photos[u.pi].kids.splice(u.idx, 0, u.kid); pi = u.pi; sel = u.idx;
    if (navigator.vibrate) navigator.vibrate([40, 40, 40]); paint(); toast(`${u.no}번을 되돌렸어요.`);
  };
  let lastShake = 0, peaks = [];
  const onMotion = e => {
    if (!el.isConnected) { removeEventListener("devicemotion", onMotion); return; }
    const a = e.accelerationIncludingGravity || e.acceleration; if (!a || a.x == null) return;
    const g = Math.hypot(a.x, a.y, a.z) - (e.accelerationIncludingGravity ? 9.8 : 0), now = Date.now();
    if (Math.abs(g) > 12) { peaks = peaks.filter(t => now - t < 700); peaks.push(now); }
    if (peaks.length >= 3 && now - lastShake > 1200 && undo.length) { lastShake = now; peaks = []; restore(); }
  };
  let motionAsked = false;
  const askMotion = () => {
    if (motionAsked) return; motionAsked = true;
    const D = window.DeviceMotionEvent;
    /* iPhone asks once; other phones just send motion events */
    addEventListener("devicemotion", onMotion);
    if (D && typeof D.requestPermission === "function") D.requestPermission().catch(() => {});
  };
  const recompute = () => {
    draft.photos.forEach(p => { gradeKids(p.kids, p.canvas.width, p.canvas.height); p.kids.forEach(k => { const r = regions(k.face); k.feat = { top: extract(p.canvas, clip(r.top, p.canvas.width, p.canvas.height) || r.top) }; }); });
    const kids = allKids(draft); draft.pairs = [];
    for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) { const s = similarity(kids[i].feat.top, kids[j].feat.top).total; if (s >= 0.8) draft.pairs.push([i, j, s]); }
  };
  const draw = () => {
    const p = draft.photos[pi], cv = main.querySelector("#q-cv"), x = cv.getContext("2d"); cv.width = p.canvas.width; cv.height = p.canvas.height; x.drawImage(p.canvas, 0, 0);
    const ls = labelScale(cv) || 1, offset = draft.photos.slice(0, pi).reduce((s, q) => s + q.kids.length, 0);
    p.kids.forEach((k, i) => {
      const r = regions(k.face), col = { ok: "#2f8a4e", warn: "#d39b12", bad: "#c43d33" }[k.grade], on = i === sel;
      x.lineWidth = (on ? 4 : 2.5) * ls; x.strokeStyle = on ? "#f4c542" : col; x.strokeRect(r.person.x, r.person.y, r.person.w, Math.min(r.person.h, p.canvas.height - r.person.y));
      x.fillStyle = "rgba(244,197,66,.22)"; x.fillRect(r.top.x, r.top.y, r.top.w, r.top.h);
      const lab = String(offset + i + 1), fs = 14 * ls; x.font = `700 ${fs}px sans-serif`; const tw = x.measureText(lab).width + fs * 0.6;
      x.fillStyle = on ? "#f4c542" : col; const ly = Math.max(fs * 1.3, r.person.y), lx = Math.max(0, r.person.x); x.fillRect(lx, ly - fs * 1.3, tw, fs * 1.3); x.fillStyle = on ? "#2b2206" : "#fff"; x.fillText(lab, lx + fs * 0.3, ly - fs * 0.3);
    });
    if (drag) { x.lineWidth = 3 * ls; x.strokeStyle = "#f4c542"; x.strokeRect(Math.min(drag.x0, drag.x1), Math.min(drag.y0, drag.y1), Math.abs(drag.x1 - drag.x0), Math.abs(drag.y1 - drag.y0)); }
  };
  const paint = () => {
    recompute();
    const kids = allKids(draft), exp = draft.expected, g = { ok: 0, warn: 0, bad: 0 }; kids.forEach(k => g[k.grade]++);
    const findable = g.ok + g.warn, q = draft.photos[pi].quality;
    main.innerHTML = `${headline ? `<p class="note"><b>${esc(headline)}</b></p>` : ""}
      <div class="card"><div class="row"><span class="big" style="color:var(--${findable >= exp ? "ok" : "bad"})">${findable}</span><b>/ ${exp}명 찾을 수 있어요</b></div>
        <div class="chips"><span class="pill ok">좋음 ${g.ok}</span><span class="pill warn">보통 ${g.warn}</span><span class="pill bad">다시 찍기 ${g.bad}</span>${kids.length !== exp ? `<span class="pill warn">얼굴 ${kids.length}명</span>` : ""}</div></div>
      ${draft.photos.length > 1 ? seg("q-ph", draft.photos.map((_, i) => [String(i), `${i + 1}장째`]), String(pi)) : ""}
      ${q.issues.map(t => `<p class="note"><b>${esc(t)}</b></p>`).join("")}
      <div class="canvas-wrap"><canvas id="q-cv" aria-label="찍은 사진과 아이 칸"></canvas></div>
      <p class="lbl">빼고 싶은 번호를 누른 뒤, 아래 카드를 옆으로 밀어 주세요</p>
      <div class="numstrip" id="q-nums">${draft.photos[pi].kids.map((k, i) => `<button type="button" class="num ${k.grade}" data-i="${i}" aria-pressed="${i === sel}">${off() + i + 1}</button>`).join("")}</div>
      ${undo.length ? `<div class="note row" id="q-undo"><span class="sp small">${undo[undo.length - 1].no}번을 뺐어요 · 폰을 흔들면 되돌려요</span><button class="btn sm" id="q-undo-btn" type="button">되돌리기</button></div>` : ""}
      <div id="q-detail">${sel >= 0 ? (() => { const p = draft.photos[pi], k = p.kids[sel], r = regions(k.face); return `<div class="swipe" id="q-swipe"><div class="swipe-bg"><span>빼기</span><span>빼기</span></div><div class="card swipe-card"><div class="row"><img class="thumb" src="${cropURL(p.canvas, clip(r.face, p.canvas.width, p.canvas.height) || r.face, 120)}" alt="${off() + sel + 1}번 얼굴"><div class="sp"><span class="pill ${k.grade}">${off() + sel + 1}번</span> <b>${k.grade === "ok" ? "좋아요" : esc(k.reasons.join(", "))}</b><div class="chips">${chipsHTML(describe(k.feat.top))}</div></div></div><p class="small muted">← 옆으로 밀면 빠져요 →</p></div></div>`; })() : ""}</div>
      <div class="btns"><button class="btn sm ${adding ? "tag" : ""}" id="q-add" type="button">${adding ? "사진에서 아이를 감싸 그려 주세요" : "빠진 아이 칸 그리기"}</button><button class="btn sm" id="q-del" type="button" ${sel < 0 ? "disabled" : ""}>고른 칸 빼기 (아이 아님)</button></div>
      ${kids.some(k => k.grade !== "ok") || draft.pairs.length ? `<div class="card list">${kids.map((k, i) => k.grade === "ok" ? "" : `<div><span class="pill ${k.grade}">${i + 1}번</span><span class="sp small">${esc(k.reasons.join(", "))}</span></div>`).join("")}
        ${draft.pairs.map(([a, b]) => `<div><span class="pill warn">${a + 1}번·${b + 1}번</span><span class="sp small">옷이 비슷해요 (${esc(describe(kids[a].feat.top).text)}). 하교 때 바뀌지 않게 알려 드릴게요.</span></div>`).join("")}</div>` : ""}
      <div class="btns"><button class="btn" id="q-more" type="button">한 장 더 찍기</button><button class="btn primary" id="q-next" type="button">다음: 외투 확인</button></div>`;
    draw();
    if (draft.photos.length > 1) bindSeg(main, "q-ph", v => { pi = +v; sel = -1; paint(); });
    const cv = main.querySelector("#q-cv");
    /* photo: tap a box to select it; swipe sideways on the selected box to remove it */
    cv.addEventListener("pointerdown", e => {
      askMotion();
      const pt = canvasPoint(cv, e);
      if (adding) { drag = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y }; cv.setPointerCapture(e.pointerId); return; }
      tap = { x: e.clientX, y: e.clientY, pt }; cv.setPointerCapture(e.pointerId);
    });
    cv.addEventListener("pointermove", e => { if (!drag) return; const pt = canvasPoint(cv, e); drag.x1 = pt.x; drag.y1 = pt.y; draw(); });
    cv.addEventListener("pointerup", e => {
      if (tap) {
        const dx = e.clientX - tap.x, dy = e.clientY - tap.y, pt = tap.pt, p = draft.photos[pi]; tap = null;
        let hit = -1; p.kids.forEach((k, i) => { const r = regions(k.face).person; if (pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h && (hit < 0 || k.face.w > p.kids[hit].face.w)) hit = i; });
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && hit >= 0 && hit === sel) { removeSel(); return; }
        if (Math.abs(dx) < 12 && Math.abs(dy) < 12) { sel = hit === sel ? -1 : hit; paint(); }
        return;
      }
      if (!drag) return; const b = { x: Math.min(drag.x0, drag.x1), y: Math.min(drag.y0, drag.y1), w: Math.abs(drag.x1 - drag.x0), h: Math.abs(drag.y1 - drag.y0) }; drag = null; if (b.w > 15 && b.h > 25) { draft.photos[pi].kids.push({ face: faceFromBox(b) }); adding = false; } paint(); });
    main.querySelector("#q-add").addEventListener("click", () => { adding = !adding; sel = -1; paint(); });
    main.querySelector("#q-del").addEventListener("click", () => { askMotion(); removeSel(); });
    main.querySelectorAll("#q-nums [data-i]").forEach(b => b.addEventListener("click", () => {
      askMotion(); const i = +b.dataset.i; sel = i === sel ? -1 : i; paint();
      if (sel >= 0) main.querySelector("#q-swipe")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }));
    main.querySelector("#q-undo-btn")?.addEventListener("click", restore);
    const sw = main.querySelector("#q-swipe");
    if (sw) {
      const card = sw.querySelector(".swipe-card"); let sx = null, dx = 0;
      card.addEventListener("pointerdown", e => { askMotion(); sx = e.clientX; dx = 0; card.setPointerCapture(e.pointerId); card.style.transition = "none"; });
      card.addEventListener("pointermove", e => { if (sx == null) return; dx = e.clientX - sx; card.style.transform = `translateX(${dx}px)`; sw.classList.toggle("armed", Math.abs(dx) > sw.clientWidth * 0.35); });
      const end = () => {
        if (sx == null) return; sx = null; card.style.transition = "transform .18s";
        if (Math.abs(dx) > sw.clientWidth * 0.35) { card.style.transform = `translateX(${dx > 0 ? "" : "-"}110%)`; setTimeout(removeSel, 160); }
        else { card.style.transform = ""; sw.classList.remove("armed"); }
      };
      card.addEventListener("pointerup", end); card.addEventListener("pointercancel", end);
    }
    main.querySelector("#q-more").addEventListener("click", () => { closeLayer(el); shootLoop(draft); });
    main.querySelector("#q-next").addEventListener("click", () => { if (!allKids(draft).length) { toast("아이가 한 명도 없어요. 칸을 그려 주세요."); return; } outerAsk(draft, el); });
  };
  paint();
  addEventListener("resize", () => el.isConnected && draw(), { passive: true });
}

/* outerwear: ask, shoot once more from the same spot, pair by seat position */
function outerAsk(draft, qEl) {
  const sh = sheet(`<h2>외투나 우의를 의자에 걸어 둔 아이가 있나요?</h2>
    <p class="muted">걸어 둔 옷은 수업 사진에 안 보여서 나중에 찾을 수 없어요.</p>
    <p class="lbl">아이들에게 이렇게 말해 주세요</p>
    <p class="note"><b>"의자에 걸어 둔 옷을 책상 위에 올려 주세요. 손에 들고 있어도 돼요."</b></p>
    <button class="btn tag" id="o-shoot" type="button">외투 사진 찍기</button><button class="btn" id="o-skip" type="button">걸어 둔 옷 없음 · 건너뛰기</button>`);
  sh.querySelector("#o-skip").addEventListener("click", () => { closeLayer(sh); saveDraft(draft, qEl); });
  sh.querySelector("#o-shoot").addEventListener("click", async () => {
    closeLayer(sh);
    const canvas = await takePhoto("외투 사진 · 같은 자리에서", { n: 0 }, "outer", draft.source); if (!canvas) return;
    const wait = openLayer(`<div class="panel"><div class="status busy">외투를 찾는 중이에요…</div></div>`, "sheet");
    let faces = []; try { faces = await detectFaces(canvas); } catch (e) { faces = []; }
    pairOuter(draft, canvas, faces); closeLayer(wait); outerScreen(draft, qEl);
  });
}
function pairOuter(draft, canvas, faces) {
  const base = draft.photos[0], kids = base.kids;
  const stats = arr => { const xs = arr.map(f => f.x + f.w / 2), ys = arr.map(f => f.y + f.h / 2), ws = arr.map(f => f.w).sort((a, b) => a - b); return { cx: xs.reduce((a, b) => a + b, 0) / arr.length, cy: ys.reduce((a, b) => a + b, 0) / arr.length, w: ws[Math.floor(ws.length / 2)] }; };
  draft.outer = { canvas };
  kids.forEach(k => { k.outer = null; });
  if (!faces.length || !kids.length) return;
  const A = stats(kids.map(k => k.face)), B = stats(faces), sc = A.w / B.w;
  const used = new Set();
  const pairs = [];
  faces.forEach((f, fi) => { const mx = A.cx + (f.x + f.w / 2 - B.cx) * sc, my = A.cy + (f.y + f.h / 2 - B.cy) * sc; kids.forEach((k, ki) => { const d = Math.hypot(k.face.x + k.face.w / 2 - mx, k.face.y + k.face.h / 2 - my); pairs.push([d, fi, ki]); }); });
  pairs.sort((a, b) => a[0] - b[0]);
  const usedF = new Set();
  for (const [d, fi, ki] of pairs) {
    if (usedF.has(fi) || used.has(ki) || d > A.w * 1.6) continue; usedF.add(fi); used.add(ki);
    const f = faces[fi], r = regions(f), rc = clip(r.outer, canvas.width, canvas.height); if (!rc) continue;
    const feat = extract(canvas, rc), rb = clip(regions(kids[ki].face).outer, base.canvas.width, base.canvas.height);
    const before = rb ? extract(base.canvas, rb) : null, same = before ? similarity(feat, before, "outer").color : 0;
    kids[ki].outer = { feat, crop: cropURL(canvas, rc, 240), has: same < 0.62, check: d > A.w * 0.8 || rc.w < 60 };
  }
}
function outerScreen(draft, qEl) {
  const { el, main } = openPage("외투 사진 · 짝 확인");
  const paint = () => {
    const kids = draft.photos[0].kids, withO = kids.map((k, i) => [k, i]).filter(([k]) => k.outer);
    const has = withO.filter(([k]) => k.outer.has).length;
    main.innerHTML = `<div class="card"><div class="row"><span class="big" style="color:var(--brand)">${has}</span><b>벌 찾았어요</b><span class="sp"></span>${withO.some(([k]) => k.outer.check) ? `<span class="pill warn">확인 필요</span>` : ""}</div>
      <p class="muted small">같은 자리에서 찍어서 앉은 자리로 아이와 짝지었어요. 뭉친 옷은 모양을 알 수 없어서 색과 무늬로만 비교해요.</p></div>
      ${draft.photos.length > 1 ? `<p class="note">외투는 1장째 사진의 아이들과 짝지어요.</p>` : ""}
      <div class="card list">${withO.length ? withO.map(([k, i]) => { const d = describe(k.outer.feat, true); return `<div><img class="thumb" src="${k.outer.crop}" alt="${i + 1}번 외투 후보"><span class="sp"><b>${i + 1}번</b> <span class="small">${chipsHTML(d)}</span>${k.outer.check ? `<br><span class="small" style="color:var(--warn-ink)">옷이 작거나 짝이 확실하지 않아요</span>` : ""}</span><button class="btn sm ${k.outer.has ? "primary" : ""}" data-i="${i}" type="button">${k.outer.has ? "외투 있음" : "없음"}</button></div>`; }).join("") : `<div class="empty">외투 사진에서 아이를 찾지 못했어요. 같은 자리에서 다시 찍거나 건너뛰어 주세요.</div>`}</div>
      <div class="btns"><button class="btn" id="o-again" type="button">다시 찍기</button><button class="btn primary" id="o-save" type="button">저장</button></div>`;
    main.querySelectorAll("[data-i]").forEach(b => b.addEventListener("click", () => { const k = kids[+b.dataset.i]; k.outer.has = !k.outer.has; paint(); }));
    main.querySelector("#o-again").addEventListener("click", () => { closeLayer(el); outerAsk(draft, qEl); });
    main.querySelector("#o-save").addEventListener("click", () => { closeLayer(el); saveDraft(draft, qEl); });
  };
  paint();
}
async function saveDraft(draft, qEl) {
  const sid = uid(), kids = allKids(draft), date = ymd(new Date(draft.takenAt));
  const recs = kids.map((k, i) => {
    const p = draft.photos[k.photo], r = regions(k.face), W = p.canvas.width, H = p.canvas.height;
    const bottomOk = inside(r.bottom, W, H) > 0.8;
    const rec = { id: sid + "-" + i, sessionId: sid, no: i + 1, photo: k.photo + 1, grade: k.grade, reasons: k.reasons,
      face: cropURL(p.canvas, r.face, 160), crops: { top: cropURL(p.canvas, r.top, 200) }, feats: { top: k.feat.top } };
    if (bottomOk) { rec.crops.bottom = cropURL(p.canvas, r.bottom, 200); rec.feats.bottom = extract(p.canvas, clip(r.bottom, W, H)); }
    if (k.outer && k.outer.has) { rec.crops.outer = k.outer.crop; rec.feats.outer = k.outer.feat; }
    return rec;
  });
  const pairs = (draft.pairs || []).map(([a, b, s]) => ({ a: a + 1, b: b + 1, kind: "top", text: describe(kids[a].feat.top).text, s: +s.toFixed(2) }));
  const outs = recs.filter(r => r.feats.outer);
  for (let i = 0; i < outs.length; i++) for (let j = i + 1; j < outs.length; j++) { const s = similarity(outs[i].feats.outer, outs[j].feats.outer, "outer").total; if (s >= 0.8) pairs.push({ a: outs[i].no, b: outs[j].no, kind: "outer", text: describe(outs[i].feats.outer, true).text, s: +s.toFixed(2) }); }
  const c = draft.cls, found = recs.length;
  const session = { id: sid, classId: c.id, name: c.name, place: c.place || "", teacher: c.teacher || "", start: c.start || "", end: c.end || "", date, takenAt: draft.takenAt,
    expected: draft.expected, kidCount: found, photoCount: draft.photos.length + (draft.outer ? 1 : 0), outerCount: outs.length,
    mismatch: found !== draft.expected ? { found, expected: draft.expected } : null, similarPairs: pairs, extra: 0, ackLeave: false };
  try { await DB.put("kids", recs); await DB.put("sessions", session); }
  catch (e) { toast("저장하지 못했어요. 폰 저장 공간을 확인해 주세요."); return; }
  draft.photos.forEach(p => { p.canvas.width = 0; }); if (draft.outer) draft.outer.canvas.width = 0;
  closeLayer(qEl);
  await reload();
  const sh = sheet(`<p class="big" style="color:var(--ok)">저장했어요</p><h2>${esc(c.name)} ${fmtDate(date)}</h2>
    <p class="muted">아이 ${found}명${outs.length ? ` · 외투 ${outs.length}벌` : ""} · 사진 ${session.photoCount}장 · ${S.retention}수업일 뒤 자동 삭제</p>
    <p class="note">단체 사진 전체는 지웠어요. 아이별 얼굴·옷 사진과 옷 특징만 이 폰에 남았어요.</p>
    ${pairs.length ? `<p class="note"><b>옷이 비슷한 짝 ${pairs.length}개</b>가 있어서, 수업이 끝나기 5분 전에 알려 드릴게요${c.end ? ` (${esc(c.end)} 전)` : ". 시간표에 끝나는 시간이 없어 오늘 탭에 표시만 해요"}.</p>` : ""}
    <button class="btn primary" id="s-ok" type="button">오늘로 돌아가기</button>`);
  sh.querySelector("#s-ok").addEventListener("click", () => { closeLayer(sh); showTab("today"); });
  if (TAB === "today") render();
}

/* ================= FIND (W3, W6) ================= */
let findMode = "lost";
function renderFind() {
  const v = $("#v-find");
  v.innerHTML = `${seg("f-mode", [["lost", "분실 옷"], ["swap", "바뀐 옷"]], findMode)}<div id="f-body" class="view"></div>`;
  bindSeg(v, "f-mode", m => { findMode = m; drawFindBody(); });
  drawFindBody();
}
function drawFindBody() {
  const b = $("#f-body");
  if (findMode === "lost") {
    b.innerHTML = `<div class="card" style="text-align:center"><h2>두고 간 옷을 펼쳐서 찍어 주세요</h2><p class="muted small">바닥이나 책상 위, 밝은 곳에서 옷 전체가 보이게</p>
      <button class="btn tag" id="f-cam" type="button">분실 옷 찍기</button><button class="btn" id="f-file" type="button">사진 불러오기</button>
      ${S.sessions.some(s => s.sample) ? `<button class="btn ghost" id="f-sample" type="button">예시 분실 옷으로 해보기</button>` : ""}</div>
      <p class="note">분실 옷 사진은 리포트에만 작게 남고 갤러리에는 저장되지 않아요.</p>`;
    const go = async cap => { const f = await pickFile(cap); if (!f) return; try { itemEditor(toCanvas(await loadImageFile(f), 1200), { kind: "lost" }); } catch (e) { toast("사진을 열지 못했어요."); } };
    $("#f-cam").addEventListener("click", () => go(true)); $("#f-file").addEventListener("click", () => go(false));
    $("#f-sample")?.addEventListener("click", () => itemEditor(drawSampleLostItem(), { kind: "lost" }));
  } else swapStart(b);
}
function itemEditor(src, ctx) {
  const { el, main } = openPage(ctx.kind === "lost" ? "옷 영역과 조건" : "들고 온 옷");
  const st = { box: { x: src.width * 0.18, y: src.height * 0.18, w: src.width * 0.64, h: src.height * 0.64 }, drag: null, type: ctx.type || "top", range: "5", cls: "" };
  const names = [...new Set(S.sessions.map(s => s.name))];
  main.innerHTML = `<div class="canvas-wrap"><canvas id="i-cv" aria-label="옷 사진"></canvas></div><p class="note">노란 칸이 옷만 감싸도록 사진 위에서 끌어서 다시 그려 주세요.</p>
    <div class="chips" id="i-desc"></div>
    ${ctx.kind === "lost" ? `<div class="field"><span class="lbl">옷 종류</span>${seg("i-type", [["top", "상의"], ["outer", "외투·우의"], ["bottom", "하의"]], st.type)}</div>
    <div class="field"><span class="lbl">찾을 범위</span>${seg("i-range", [["1", "오늘"], ["5", "최근 5수업일"], ["all", "전체"]], st.range)}</div>
    <div class="field"><label for="i-cls">수업 (어디서 발견했는지 알면)</label><select id="i-cls"><option value="">모든 수업</option>${names.map(n => `<option>${esc(n)}</option>`).join("")}</select></div>` : ""}
    <button class="btn primary" id="i-go" type="button">${ctx.kind === "lost" ? "주인 후보 찾기" : "이 옷으로 찾기"}</button>`;
  const cv = main.querySelector("#i-cv"), x = cv.getContext("2d");
  const draw = () => { cv.width = src.width; cv.height = src.height; x.drawImage(src, 0, 0); const d = st.drag, b = d ? { x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0) } : st.box;
    x.fillStyle = "rgba(10,20,18,.45)"; x.fillRect(0, 0, src.width, b.y); x.fillRect(0, b.y + b.h, src.width, src.height - b.y - b.h); x.fillRect(0, b.y, b.x, b.h); x.fillRect(b.x + b.w, b.y, src.width - b.x - b.w, b.h);
    x.lineWidth = Math.max(3, src.width / 200); x.strokeStyle = "#f4c542"; x.strokeRect(b.x, b.y, b.w, b.h); };
  const desc = () => { main.querySelector("#i-desc").innerHTML = `<span class="lbl">앱이 본 옷:</span>` + chipsHTML(describe(extract(src, st.box), st.type === "outer")); };
  draw(); desc();
  cv.addEventListener("pointerdown", e => { const p = canvasPoint(cv, e); st.drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y }; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener("pointermove", e => { if (!st.drag) return; const p = canvasPoint(cv, e); st.drag.x1 = p.x; st.drag.y1 = p.y; draw(); });
  cv.addEventListener("pointerup", () => { const d = st.drag; if (!d) return; st.drag = null; const b = { x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0) }; if (b.w > 20 && b.h > 20) st.box = b; draw(); desc(); });
  if (ctx.kind === "lost") { bindSeg(main, "i-type", v => { st.type = v; desc(); }); bindSeg(main, "i-range", v => st.range = v); main.querySelector("#i-cls").addEventListener("change", e => st.cls = e.target.value); }
  main.querySelector("#i-go").addEventListener("click", async () => {
    const q = extract(src, st.box), thumb = cropURL(src, st.box, 240);
    closeLayer(el);
    if (ctx.kind === "lost") await runLost(q, thumb, st);
    else await ctx.done(q, thumb);
  });
}
function sessionsInRange(range, cls) {
  const today = ymd(new Date());
  return S.sessions.filter(s => !sessionExpired(s) && (!cls || s.name === cls) && (s.sample || range === "all" || (range === "1" ? s.date === today : classDaysSince(s.date) <= 5)));
}
function compareTo(q, k, type) {
  /* outer search also compares with tops: some children wore their jacket in the class photo */
  if (type === "outer") {
    const a = k.feats.outer ? { ...similarity(q, k.feats.outer, "outer"), via: "외투 사진" } : null;
    const b = k.feats.top ? { ...similarity(q, k.feats.top, "outer"), via: "입고 있던 옷" } : null;
    return [a, b].filter(Boolean).sort((x, y) => y.total - x.total)[0] || null;
  }
  return k.feats[type] ? { ...similarity(q, k.feats[type]), via: type === "top" ? "상의" : "하의" } : null;
}
async function runLost(q, thumb, st) {
  const ss = sessionsInRange(st.range, st.cls), ids = new Set(ss.map(s => s.id)), byId = new Map(ss.map(s => [s.id, s]));
  const kids = (await DB.all("kids")).filter(k => ids.has(k.sessionId));
  const ranked = kids.map(k => ({ k, s: byId.get(k.sessionId), sim: compareTo(q, k, st.type) })).filter(r => r.sim).sort((a, b) => b.sim.total - a.sim.total).slice(0, 5);
  const report = { id: uid(), kind: "lost", createdAt: Date.now(), status: "checking", type: st.type, range: st.range, compared: kids.length,
    item: { thumb, desc: describe(q, st.type === "outer").text, chips: describe(q, st.type === "outer") },
    cands: ranked.map(r => candOf(r.k, r.s, r.sim, st.type)), sessionIds: [...new Set(ranked.map(r => r.s.id))] };
  await DB.put("reports", report); await reload();
  openReport(report.id);
}
function candOf(k, s, sim, type) {
  const crop = type === "outer" ? (sim.via === "외투 사진" ? k.crops.outer : k.crops.top) : k.crops[type];
  return { kidId: k.id, sessionId: s.id, face: k.face, crop, score: +sim.total.toFixed(3), color: +sim.color.toFixed(3), pattern: +sim.pattern.toFixed(3), via: sim.via,
    meta: `${s.name}${s.place ? " · " + s.place : ""} · ${fmtDate(s.date)} ${s.start || ""} · ${k.photo}장 ${k.no}번`, classId: s.classId, sample: !!s.sample, mismatch: !!s.mismatch, no: k.no, sName: s.name };
}

/* W6 swapped clothes */
function swapStart(b) {
  const dates = [...new Set(S.sessions.filter(s => !sessionExpired(s)).map(s => s.date))].sort().reverse().slice(0, 6);
  if (!dates.length) { b.innerHTML = `<div class="card empty"><b>저장된 수업이 없어요</b><span>수업 사진을 찍어 두어야 바뀐 옷을 찾을 수 있어요.</span></div>`; return; }
  let day = dates[0];
  const paint = () => {
    const ss = S.sessions.filter(s => s.date === day && !sessionExpired(s)).sort((a, b) => a.takenAt - b.takenAt);
    b.innerHTML = `<div class="card"><h2>옷이 바뀌었다는 연락이 왔나요?</h2><p class="muted small">연락 온 아이가 있던 날과 수업을 고르세요.</p>
      <div class="field"><span class="lbl">날짜</span>${seg("w-day", dates.slice(0, 3).map(d => [d, d === ymd(new Date()) ? "오늘" : fmtDate(d)]), day)}</div>
      ${dates.length > 3 ? `<select id="w-more" aria-label="다른 날짜"><option value="">다른 날짜</option>${dates.slice(3).map(d => `<option value="${d}">${fmtDate(d)}</option>`).join("")}</select>` : ""}</div>
      <div class="card list">${ss.map(s => `<div><button class="rowbtn" data-sid="${s.id}" type="button"><span class="time">${esc(s.start || fmtDT(s.takenAt).slice(-5))}</span><span class="sp"><b>${esc(s.name)}</b> <span class="muted small">${esc(s.place)}</span></span><span class="pill${s.sample ? " sample" : ""}">${s.sample ? "예시" : s.kidCount + "명"}</span></button></div>`).join("")}</div>
      <p class="note">찾기를 시작하면 그날 기록은 자동으로 보관 연장돼요.</p>`;
    bindSeg(b, "w-day", v => { day = v; paint(); });
    b.querySelector("#w-more")?.addEventListener("change", e => { if (e.target.value) { day = e.target.value; paint(); } });
    b.querySelectorAll("[data-sid]").forEach(x => x.addEventListener("click", () => swapPickKid(S.sessions.find(s => s.id === x.dataset.sid))));
  };
  paint();
}
async function swapPickKid(s) {
  const kids = (await DB.all("kids")).filter(k => k.sessionId === s.id).sort((a, b) => a.no - b.no);
  const { el, main } = openPage(`연락 온 아이 고르기`);
  let sel = null, type = "top";
  const paint = () => {
    const k = kids.find(x => x.id === sel);
    const has = t => k && k.crops[t];
    main.innerHTML = `<p class="muted">${esc(s.name)} · ${fmtDate(s.date)} · 얼굴을 보고 연락 온 아이를 골라 주세요.</p>
      <div class="facegrid">${kids.map(x => `<button class="pick" type="button" data-k="${x.id}" aria-pressed="${x.id === sel}"><img src="${x.face}" alt="${x.no}번 아이">${x.no}번</button>`).join("")}</div>
      ${k ? `<div class="field"><span class="lbl">바뀐 옷</span>${seg("w-type", [["top", "상의"], ["outer", "외투·우의"], ["bottom", "하의"]], type)}</div>
        ${has(type) ? `<div class="row"><img class="thumb lg" src="${k.crops[type]}" alt="${k.no}번 아이의 옷"><span class="sp">${k.no}번 아이의 ${fmtDate(s.date)} ${type === "top" ? "상의" : type === "outer" ? "외투" : "하의"}<br><span class="small">${chipsHTML(describe(k.feats[type], type === "outer"))}</span></span></div>
          <button class="btn tag" id="w-item" type="button">들고 온 남의 옷 찍기</button><button class="btn primary" id="w-go" type="button">옷 없음 · 비슷한 옷 입은 아이 찾기</button>`
        : `<p class="note">이 아이의 ${type === "outer" ? "외투는 외투 사진에 없었어요" : "하의는 사진에 안 보였어요"}. 들고 온 옷이 있으면 찍어서 찾을 수 있어요.</p><button class="btn tag" id="w-item" type="button">들고 온 남의 옷 찍기</button>`}` : ""}`;
    main.querySelectorAll("[data-k]").forEach(x => x.addEventListener("click", () => { sel = x.dataset.k; paint(); }));
    if (k) bindSeg(main, "w-type", v => { type = v; paint(); });
    main.querySelector("#w-go")?.addEventListener("click", () => { closeLayer(el); runSwap(s, k, type, null); });
    main.querySelector("#w-item")?.addEventListener("click", async () => {
      const f = await pickFile(true); if (!f) return; let c; try { c = toCanvas(await loadImageFile(f), 1200); } catch (e) { toast("사진을 열지 못했어요."); return; }
      closeLayer(el); itemEditor(c, { kind: "swap", type, done: (q, thumb) => runSwap(s, k, type, { q, thumb }) });
    });
  };
  paint();
}
async function runSwap(s, k, type, brought) {
  const day = s.date, ss = S.sessions.filter(x => x.date === day && !sessionExpired(x)), ids = new Set(ss.map(x => x.id)), byId = new Map(ss.map(x => [x.id, x]));
  for (const x of ss) { x.extra = Math.max(x.extra || 0, S.retention); } await DB.put("sessions", ss);
  const kids = (await DB.all("kids")).filter(x => ids.has(x.sessionId) && x.id !== k.id);
  const flagged = new Set(); ss.forEach(x => (x.similarPairs || []).forEach(p => { if (x.id === s.id && (p.a === k.no || p.b === k.no)) flagged.add(x.id + "-" + ((p.a === k.no ? p.b : p.a) - 1)); }));
  const mine = k.feats[type];
  const score = x => {
    const a = mine ? compareTo(mine, x, type) : null, b = brought ? compareTo(brought.q, x, type) : null;
    const best = [a, b].filter(Boolean).sort((p, q) => q.total - p.total)[0]; if (!best) return null;
    return { ...best, total: Math.min(1, best.total + (flagged.has(x.id) ? 0.05 : 0)) };
  };
  const ranked = kids.map(x => ({ k: x, s: byId.get(x.sessionId), sim: score(x) })).filter(r => r.sim).sort((a, b) => b.sim.total - a.sim.total).slice(0, 5);
  const report = { id: uid(), kind: "swap", createdAt: Date.now(), status: "checking", type, compared: kids.length,
    subject: { kidId: k.id, face: k.face, crop: k.crops[type] || "", label: `${s.name} ${k.no}번 · ${fmtDate(s.date)}`, classId: s.classId, sName: s.name, no: k.no },
    item: brought ? { thumb: brought.thumb, desc: describe(brought.q, type === "outer").text, chips: describe(brought.q, type === "outer") } : null,
    cands: ranked.map(r => Object.assign(candOf(r.k, r.s, r.sim, type), { flagged: flagged.has(r.k.id), same: r.s.id === s.id })),
    sessionIds: [...ids] };
  await DB.put("reports", report); await reload(); openReport(report.id);
}

/* ================= REPORT (W4) ================= */
async function openReport(id) {
  await reload();
  const r = S.reports.find(x => x.id === id); if (!r) return;
  const { el, main } = openPage(r.kind === "swap" ? "바뀐 옷 리포트" : "분실 옷 리포트");
  const typeName = { top: "상의", outer: "외투·우의", bottom: "하의" }[r.type];
  const paint = () => {
    const c = r.cands, close = c.length > 1 && c[0].score - c[1].score < 0.03;
    const head = r.kind === "lost"
      ? `<div class="card"><div class="row"><img class="thumb lg" src="${r.item.thumb}" alt="분실 옷"><div class="sp"><b>${esc(r.item.desc)} ${typeName}</b><br><span class="muted small">${fmtDT(r.createdAt)} · 아이 ${r.compared}명과 비교</span></div></div></div>`
      : `<div class="card"><div class="row"><img class="thumb" src="${r.subject.face}" alt="연락 온 아이 얼굴">${r.subject.crop ? `<img class="thumb" src="${r.subject.crop}" alt="연락 온 아이의 옷">` : ""}<div class="sp"><b>연락 온 아이</b><br><span class="muted small">${esc(r.subject.label)} · ${typeName}</span></div></div>
         ${r.item ? `<div class="row"><img class="thumb" src="${r.item.thumb}" alt="들고 온 옷"><span class="sp small">들고 온 옷: ${esc(r.item.desc)}</span></div>` : ""}</div>`;
    const status = { checking: ["확인 중", "warn"], returned: [r.kind === "swap" ? "맞바꿈 완료" : "돌려줌", "ok"], none: [r.kind === "swap" ? "찾지 못함" : "주인 없음", ""] }[r.status];
    main.innerHTML = `${head}<div class="row"><span class="pill ${status[1]}">${status[0]}</span>${r.method ? `<span class="pill">${esc(r.method)}</span>` : ""}<span class="sp"></span></div>
      ${close ? `<p class="note"><b>1위와 2위가 거의 비슷해요.</b> 두 아이를 모두 확인해 주세요.</p>` : ""}
      ${c.length ? `<div class="card">${c.map((x, i) => { const pct = Math.round(x.score * 100), [g, gc] = gradeOf(x.score); const ref = r.kind === "lost" ? r.item.thumb : (r.subject.crop || r.item?.thumb || "");
        return `<div class="cand"><div class="row wrap"><span class="rank">${i + 1}위</span><span class="pill ${gc}">${g}</span>${x.flagged ? `<span class="pill warn">촬영 때 비슷한 짝</span>` : ""}${x.sample ? `<span class="pill sample">예시</span>` : ""}${r.ownerKidId === x.kidId ? `<span class="pill ok">${r.kind === "swap" ? "바뀐 아이" : "주인"}</span>` : ""}<span class="sp"></span><b>${pct}%</b></div>
          <div class="row"><img class="thumb" src="${x.face}" alt="${i + 1}위 아이 얼굴"><img class="thumb" src="${x.crop || ""}" alt="${i + 1}위 아이의 옷"><span class="muted">↔</span><img class="thumb" src="${ref}" alt="비교한 옷"></div>
          <div class="meter"><i style="width:${pct}%"></i></div>
          <p class="small muted">${esc(x.meta)} · ${esc(x.via)} · 색 ${Math.round(x.color * 100)}% · 무늬 ${Math.round(x.pattern * 100)}%${x.mismatch ? " · 인원이 안 맞은 회차" : ""}</p>
          ${r.status === "checking" ? `<button class="btn sm" data-own="${i}" type="button">${r.kind === "swap" ? "이 아이와 바뀜" : "이 아이가 주인"}</button>` : ""}</div>`; }).join("")}</div>`
        : `<div class="card empty"><b>비교할 아이가 없어요</b><span>${r.type === "outer" ? "외투 사진이 있는 수업이 없거나, " : ""}찾을 범위에 저장된 수업이 없어요.</span></div>`}
      <div id="r-act"></div>
      ${r.status === "checking" ? `<button class="btn" id="r-none" type="button">${r.kind === "swap" ? "찾지 못함" : "주인 없음"}</button>` : `<button class="btn" id="r-reopen" type="button">다시 확인 중으로</button>`}
      <button class="btn ghost" id="r-del" type="button">리포트 지우기</button>`;
    main.querySelectorAll("[data-own]").forEach(b => b.addEventListener("click", () => chooseOwner(c[+b.dataset.own])));
    main.querySelector("#r-none")?.addEventListener("click", async () => { r.status = "none"; await DB.put("reports", r); paint(); });
    main.querySelector("#r-reopen")?.addEventListener("click", async () => { r.status = "checking"; r.ownerKidId = null; r.method = ""; await DB.put("reports", r); paint(); });
    armTwice(main.querySelector("#r-del"), "리포트 지우기", "한 번 더 누르면 지워요", async () => { await DB.del("reports", r.id); closeLayer(el); render(); });
    if (r.ownerKidId && r.status === "checking") chooseOwner(c.find(x => x.kidId === r.ownerKidId));
  };
  const chooseOwner = x => {
    if (!x) return;
    r.ownerKidId = x.kidId; const act = main.querySelector("#r-act");
    const nxt = x.classId ? nextMeeting(x.classId) : null, nxt2 = r.kind === "swap" && r.subject.classId ? nextMeeting(r.subject.classId) : null;
    act.innerHTML = `<div class="card hi"><div class="row"><img class="thumb lg" src="${x.face}" alt="고른 아이 얼굴"><img class="thumb lg" src="${x.crop || ""}" alt="고른 아이의 옷"></div>
      <h2>${esc(x.sName)} ${x.no}번 아이</h2>
      <p class="muted small">${nxt ? `다음 ${esc(x.sName)}: ${esc(nxt)}` : "시간표에 이 수업이 없어 다음 만날 날을 알 수 없어요."}</p>
      ${r.kind === "swap" ? `<p class="muted small">연락 온 아이: ${esc(r.subject.label)}${nxt2 ? ` · 다음 ${esc(r.subject.sName)}: ${esc(nxt2)}` : ""}</p>` : ""}
      <div class="field"><span class="lbl">${r.kind === "swap" ? "맞바꾸는 방법" : "돌려주는 방법"}</span>${seg("r-method", [["직접 전달", "직접 전달"], ["담임에게", "담임에게"], ["분실물함", "분실물함"]], r.method || "직접 전달")}</div>
      <button class="btn tag" id="r-done" type="button">${r.kind === "swap" ? "맞바꿈 완료로 표시" : "돌려줌으로 표시"}</button>
      <button class="btn" id="r-later" type="button">나중에 (확인 중으로 두기)</button></div>`;
    r.method = r.method || "직접 전달";
    bindSeg(act, "r-method", v => r.method = v);
    act.querySelector("#r-done").addEventListener("click", async () => { r.status = "returned"; await DB.put("reports", r); toast(r.kind === "swap" ? "맞바꿈 완료로 표시했어요." : "돌려줌으로 표시했어요."); paint(); });
    act.querySelector("#r-later").addEventListener("click", async () => { await DB.put("reports", r); toast("확인 중으로 두었어요. 보관 기간이 자동으로 연장돼요."); act.innerHTML = ""; });
    act.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  paint();
}
let repFilter = "checking";
function renderReports() {
  const v = $("#v-reports"), cnt = k => S.reports.filter(r => r.status === k).length;
  const list = S.reports.filter(r => r.status === repFilter).sort((a, b) => b.createdAt - a.createdAt);
  v.innerHTML = `<h2>리포트</h2>${seg("rp-f", [["checking", `확인 중 ${cnt("checking")}`], ["returned", `해결 ${cnt("returned")}`], ["none", `못 찾음 ${cnt("none")}`]], repFilter)}
    ${list.length ? `<div class="card list">${list.map(r => { const top = r.cands[0]; return `<div><button class="rowbtn" data-r="${r.id}" type="button"><img class="thumb" src="${r.kind === "lost" ? r.item.thumb : r.subject.face}" alt=""><span class="sp"><b>${r.kind === "lost" ? esc(r.item.desc) : "바뀐 옷 · " + esc(r.subject.label)}</b><br><span class="muted small">${fmtDT(r.createdAt)}${top ? ` · 1위 ${Math.round(top.score * 100)}% ${esc(top.sName)}` : ""}</span></span>${r.kind === "swap" ? `<span class="pill warn">바뀐 옷</span>` : ""}</button></div>`; }).join("")}</div>`
      : `<div class="card empty"><b>${{ checking: "확인 중인 옷이 없어요", returned: "아직 해결한 옷이 없어요", none: "못 찾은 옷이 없어요" }[repFilter]}</b><span>옷 찾기 탭에서 분실 옷이나 바뀐 옷을 찾으면 여기에 쌓여요.</span></div>`}
    <p class="note">리포트도 ${S.retention}수업일이 지나면 저절로 지워져요. 확인 중인 리포트는 자동으로 보관 연장돼요.</p>`;
  bindSeg(v, "rp-f", f => { repFilter = f; renderReports(); });
  v.querySelectorAll("[data-r]").forEach(b => b.addEventListener("click", () => openReport(b.dataset.r).then(() => {})));
}

/* ================= CLASSES (W1, W5) ================= */
let clsMode = "list";
function renderClasses() {
  const v = $("#v-classes");
  v.innerHTML = `${seg("c-mode", [["list", "수업 목록"], ["past", "지난 회차"]], clsMode)}<div id="c-body" class="view"></div>`;
  bindSeg(v, "c-mode", m => { clsMode = m; renderClasses(); });
  const b = $("#c-body");
  if (clsMode === "list") {
    const list = S.classes.slice().sort((a, b) => (Math.min(...(a.days?.length ? a.days : [9])) - Math.min(...(b.days?.length ? b.days : [9]))) || (toMin(a.start) ?? 0) - (toMin(b.start) ?? 0));
    b.innerHTML = `<div class="card"><div class="btns"><button class="btn tag" id="c-up" type="button">시간표 올리기</button><button class="btn" id="c-add" type="button">수업 하나 넣기</button></div>
      <button class="btn ghost sm" id="c-tpl" type="button">빈 양식 받기 (CSV)</button>
      <p class="small muted">양식 열: 수업명, 장소, 참가인원, 요일, 시작, 끝, 강사, 대상, 메모 · 요일은 "월,수"처럼 적어요.</p></div>
      ${list.length ? `<div class="card list">${list.map(c => `<div><button class="rowbtn" data-c="${c.id}" type="button"><span class="time" style="min-width:64px">${esc((c.days || []).map(d => WD[d]).join("·"))}<br>${esc(c.start || "")}</span><span class="sp"><b>${esc(c.name)}</b><br><span class="muted small">${esc(c.place)}${c.teacher ? " · " + esc(c.teacher) : ""}</span></span><span class="pill ${c.size ? "" : "bad"}">${c.size ? c.size + "명" : "인원 없음"}</span></button></div>`).join("")}</div>`
        : `<div class="card empty"><b>시간표가 아직 없어요</b><span>엑셀이나 CSV로 올리면 수업이 한 번에 만들어져요.</span></div>`}`;
    $("#c-up").addEventListener("click", importSchedule);
    $("#c-add").addEventListener("click", () => editClass(null));
    $("#c-tpl").addEventListener("click", downloadTemplate);
    b.querySelectorAll("[data-c]").forEach(x => x.addEventListener("click", () => editClass(S.classes.find(c => c.id === x.dataset.c))));
  } else {
    const ss = S.sessions.slice().sort((a, b) => b.takenAt - a.takenAt);
    b.innerHTML = ss.length ? ss.map(s => `<div class="card" data-s="${s.id}"><div class="row"><span class="time" style="min-width:64px">${fmtDate(s.date)}</span><span class="sp"><b>${esc(s.name)}</b> <span class="muted small">${esc(s.place)}</span><br><span class="muted small">${esc(leftText(s))}</span></span><span class="pill ${s.sample ? "sample" : s.mismatch ? "warn" : "ok"}">${s.sample ? "예시" : `${s.kidCount}/${s.expected}`}</span></div>
      <div class="btns"><button class="btn sm" data-a="open" type="button">아이들 보기</button>${s.sample ? "" : `<button class="btn sm" data-a="ext" type="button">보관 연장</button>`}<button class="btn sm" data-a="del" type="button">지우기</button></div><div class="facegrid" hidden></div></div>`).join("")
      + `<p class="note">남은 보관 기간은 수업일로 세요. 주말과 쉬는 날은 세지 않아요. 노란 숫자는 인원이 안 맞은 채 저장한 회차예요.</p>`
      : `<div class="card empty"><b>지난 회차가 없어요</b><span>수업 사진을 찍어 저장하면 여기에 쌓여요.</span></div>`;
    b.querySelectorAll("[data-s]").forEach(card => {
      const s = S.sessions.find(x => x.id === card.dataset.s);
      card.querySelector('[data-a="open"]').addEventListener("click", async e => {
        const g = card.querySelector(".facegrid"); if (!g.hidden) { g.hidden = true; e.target.textContent = "아이들 보기"; return; }
        const kids = (await DB.all("kids")).filter(k => k.sessionId === s.id).sort((a, b) => a.no - b.no);
        g.innerHTML = kids.map(k => `<div class="pick" style="cursor:default"><img src="${k.face}" alt="${k.no}번 아이"><img src="${k.crops.top}" alt="${k.no}번 아이의 상의" style="aspect-ratio:1">${k.no}번${k.crops.outer ? " · 외투" : ""}</div>`).join("");
        g.hidden = false; e.target.textContent = "접기";
      });
      card.querySelector('[data-a="ext"]')?.addEventListener("click", async () => { s.extra = (s.extra || 0) + S.retention; await DB.put("sessions", s); toast(`${S.retention}수업일 더 보관해요 (가장 오래 30일).`); renderClasses(); });
      armTwice(card.querySelector('[data-a="del"]'), "지우기", "한 번 더 누르면 지워요", async () => { await deleteSession(s.id); toast("회차를 지웠어요."); render(); });
    });
  }
}
function editClass(c) {
  const isNew = !c; c = c || { id: uid(), name: "", place: "", size: "", days: [], start: "", end: "", teacher: "", target: "", memo: "" };
  const sh = sheet(`<h2>${isNew ? "수업 넣기" : "수업 고치기"}</h2>
    <div class="field"><label for="e-name">수업명 *</label><input id="e-name" type="text" value="${esc(c.name)}"></div>
    <div class="grid2"><div class="field"><label for="e-place">장소 *</label><input id="e-place" type="text" value="${esc(c.place)}"></div><div class="field"><label for="e-size">참가 인원 *</label><input id="e-size" type="number" inputmode="numeric" min="1" value="${esc(c.size)}"></div></div>
    <div class="field"><span class="lbl">요일</span><div class="seg" id="e-days">${[1, 2, 3, 4, 5, 6].map(d => `<button type="button" data-d="${d}" aria-pressed="${(c.days || []).includes(d)}">${WD[d]}</button>`).join("")}</div></div>
    <div class="grid2"><div class="field"><label for="e-start">시작</label><input id="e-start" type="time" value="${esc(c.start)}"></div><div class="field"><label for="e-end">끝</label><input id="e-end" type="time" value="${esc(c.end)}"></div></div>
    <div class="grid2"><div class="field"><label for="e-teacher">강사</label><input id="e-teacher" type="text" value="${esc(c.teacher)}"></div><div class="field"><label for="e-target">대상</label><input id="e-target" type="text" value="${esc(c.target)}"></div></div>
    <div class="field"><label for="e-memo">메모</label><input id="e-memo" type="text" value="${esc(c.memo)}"></div>
    <button class="btn primary" id="e-save" type="button">저장</button>${isNew ? "" : `<button class="btn ghost" id="e-del" type="button">이 수업 지우기</button>`}`);
  [["#e-name", "name"], ["#e-place", "place"], ["#e-teacher", "teacher"], ["#e-target", "target"], ["#e-memo", "memo"]].forEach(([id, k]) => suggest(sh.querySelector(id), pastValues(k).filter(v => v !== c[k])));
  sh.querySelectorAll("#e-days button").forEach(b => b.addEventListener("click", () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"))));
  sh.querySelector("#e-save").addEventListener("click", async () => {
    const g = id => sh.querySelector(id).value.trim();
    const o = { ...c, name: g("#e-name"), place: g("#e-place"), size: +g("#e-size") || "", days: [...sh.querySelectorAll("#e-days button")].filter(b => b.getAttribute("aria-pressed") === "true").map(b => +b.dataset.d), start: g("#e-start"), end: g("#e-end"), teacher: g("#e-teacher"), target: g("#e-target"), memo: g("#e-memo") };
    if (!o.name || !o.place || !o.size) { toast("수업명, 장소, 참가 인원은 꼭 넣어 주세요."); return; }
    await DB.put("classes", o); closeLayer(sh); toast("수업을 저장했어요."); render();
  });
  if (!isNew) armTwice(sh.querySelector("#e-del"), "이 수업 지우기", "한 번 더 누르면 지워요", async () => { await DB.del("classes", c.id); closeLayer(sh); render(); });
}
const DAYMAP = { "일": 0, "월": 1, "화": 2, "수": 3, "목": 4, "금": 5, "토": 6 };
function normTime(v) {
  if (v == null || v === "") return "";
  if (typeof v === "number") { const m = Math.round(v * 1440); return `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`; }
  const s = String(v).trim(), m = /(\d{1,2})\s*[:시.]\s*(\d{1,2})?/.exec(s); if (!m) return "";
  let h = +m[1]; if (/오후|pm/i.test(s) && h < 12) h += 12; return `${pad(h)}:${pad(+(m[2] || 0))}`;
}
function rowsToClasses(rows) {
  const head = rows[0].map(h => String(h || "").replace(/\s/g, ""));
  const idx = names => head.findIndex(h => names.some(n => h.includes(n)));
  const col = { name: idx(["수업명", "프로그램", "강좌"]), place: idx(["장소", "교실"]), size: idx(["참가인원", "인원", "정원"]), days: idx(["요일"]), start: idx(["시작"]), end: idx(["끝", "종료"]), teacher: idx(["강사", "선생"]), target: idx(["대상", "학년"]), memo: idx(["메모", "비고"]) };
  if (col.name < 0) throw new Error("수업명 열을 찾지 못했어요. 첫 줄에 '수업명'이 있어야 해요.");
  const out = [];
  rows.slice(1).forEach(r => {
    const g = k => col[k] >= 0 ? r[col[k]] : "";
    const name = String(g("name") || "").trim(); if (!name) return;
    const days = [...String(g("days") || "")].map(ch => DAYMAP[ch]).filter(d => d != null);
    const c = { id: uid(), name, place: String(g("place") || "").trim(), size: parseInt(g("size"), 10) || "", days: [...new Set(days)], start: normTime(g("start")), end: normTime(g("end")), teacher: String(g("teacher") || "").trim(), target: String(g("target") || "").trim(), memo: String(g("memo") || "").trim() };
    c.issues = [!c.place && "장소", !c.size && "참가 인원", !c.days.length && "요일", !c.start && "시작 시간"].filter(Boolean);
    out.push(c);
  });
  return out;
}
function parseCSV(text) {
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) { const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ",") { row.push(cur); cur = ""; } else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; } else cur += ch; }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim()));
}
async function importSchedule() {
  const i = document.createElement("input"); i.type = "file"; i.accept = ".csv,.xlsx,.xls,text/csv";
  i.onchange = async () => {
    const f = i.files[0]; if (!f) return;
    let rows;
    try {
      if (/\.xlsx?$/i.test(f.name)) { if (!window.XLSX) throw new Error("엑셀을 읽는 기능을 불러오지 못했어요. CSV로 저장해서 올려 주세요."); const wb = XLSX.read(await f.arrayBuffer()); rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true }); }
      else { let t = await f.text(); if (t.includes("\uFFFD")) { t = new TextDecoder("euc-kr").decode(await f.arrayBuffer()); } rows = parseCSV(t.replace(/^\uFEFF/, "")); }
      const list = rowsToClasses(rows); if (!list.length) throw new Error("읽을 수업이 없어요.");
      reviewImport(f.name, list);
    } catch (e) { toast(e.message || "파일을 읽지 못했어요."); }
  };
  i.click();
}
function reviewImport(name, list) {
  const { el, main } = openPage("시간표 확인");
  const bad = list.filter(c => c.issues.length).length;
  main.innerHTML = `<div class="card"><b>${esc(name)}</b><div class="chips"><span class="pill ok">${list.length}개 읽음</span>${bad ? `<span class="pill warn">${bad}개 확인 필요</span>` : ""}</div></div>
    <div class="card tblwrap"><table class="t"><tr><th>요일</th><th>시간</th><th>수업명</th><th>장소</th><th>인원</th></tr>${list.map(c => `<tr><td${c.days.length ? "" : ' class="bad"'}>${c.days.map(d => WD[d]).join("·") || "없음"}</td><td${c.start ? "" : ' class="bad"'}>${esc(c.start || "없음")}${c.end ? "~" + esc(c.end) : ""}</td><td>${esc(c.name)}</td><td${c.place ? "" : ' class="bad"'}>${esc(c.place || "없음")}</td><td${c.size ? "" : ' class="bad"'}>${c.size || "없음"}</td></tr>`).join("")}</table></div>
    ${bad ? `<p class="note">빨간 칸이 빠졌어요. 저장한 뒤 수업 목록에서 눌러서 넣어 주세요. <b>참가 인원</b>이 없으면 촬영할 때 인원 확인을 할 수 없어요.</p>` : ""}
    <div class="field"><span class="lbl">이미 있는 수업</span>${seg("im-mode", [["replace", "모두 바꾸기"], ["add", "더하기"]], S.classes.length ? "replace" : "add")}</div>
    <button class="btn primary" id="im-save" type="button">${list.length}개 수업 저장</button>`;
  let mode = S.classes.length ? "replace" : "add"; bindSeg(main, "im-mode", v => mode = v);
  main.querySelector("#im-save").addEventListener("click", async () => { if (mode === "replace") await DB.clear("classes"); await DB.put("classes", list.map(({ issues, ...c }) => c)); closeLayer(el); toast(`${list.length}개 수업을 저장했어요.`); render(); });
}
function downloadTemplate() {
  const csv = "﻿수업명,장소,참가인원,요일,시작,끝,강사,대상,메모\n로봇과학,과학실,12,\"월,수\",14:30,15:50,김OO 강사,1~2학년,\n음악줄넘기,체육관,18,화,13:20,14:20,,3~6학년,\n";
  try { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "방과후시간표_양식.csv"; document.body.appendChild(a); a.click(); a.remove(); } catch (e) { /* ignore */ }
  const sh = sheet(`<h2>시간표 양식</h2><p class="muted small">파일이 내려받아지지 않으면 아래 내용을 복사해서 메모장에 붙이고 ".csv"로 저장해 주세요. 엑셀에서 같은 열로 만들어도 돼요.</p>
    <pre class="note" style="white-space:pre-wrap;user-select:all;margin:0" id="tpl">${esc(csv.replace("﻿", ""))}</pre><button class="btn" id="tpl-copy" type="button">복사</button><button class="btn ghost" id="tpl-x" type="button">닫기</button>`);
  sh.querySelector("#tpl-copy").addEventListener("click", async () => { try { await navigator.clipboard.writeText(csv.replace("﻿", "")); toast("복사했어요."); } catch (e) { const r = document.createRange(); r.selectNodeContents(sh.querySelector("#tpl")); getSelection().removeAllRanges(); getSelection().addRange(r); toast("글자를 길게 눌러 복사해 주세요."); } });
  sh.querySelector("#tpl-x").addEventListener("click", () => closeLayer(sh));
}

/* ================= SETTINGS ================= */
async function renderSettings() {
  const v = $("#v-settings"), kids = (await DB.all("kids")).length, persistent = await DB.ok();
  let usage = ""; try { const e = await navigator.storage?.estimate?.(); if (e) usage = (e.usage / 1048576).toFixed(1) + "MB"; } catch (e) { /* ignore */ }
  const hol = S.holidays.slice().sort();
  v.innerHTML = `<h2>설정과 개인정보</h2>
    <div class="card"><span class="lbl">자동 삭제 (수업일로 세기)</span>${seg("st-ret", [["3", "3수업일"], ["5", "5수업일"], ["10", "10수업일"]], String(S.retention))}
      <p class="small muted">시간표에 수업이 있는 요일만 세고, 주말과 쉬는 날은 세지 않아요. 가장 오래 30일까지 보관해요.</p></div>
    <div class="card"><h3>쉬는 날</h3><div class="row"><input id="st-day" type="date" aria-label="쉬는 날 날짜"><button class="btn sm" id="st-add" type="button">더하기</button></div>
      ${hol.length ? `<div class="chips">${hol.map(d => `<button class="btn sm" data-h="${d}" type="button">${fmtDate(d)} ✕</button>`).join("")}</div>` : `<p class="small muted">공휴일, 재량휴업일, 방학을 넣어 주세요.</p>`}</div>
    <div class="card list"><div><span class="sp">회차</span><b>${S.sessions.length}</b></div><div><span class="sp">아이별 사진</span><b>${kids}</b></div><div><span class="sp">리포트</span><b>${S.reports.length}</b></div><div><span class="sp">사용 공간</span><b>${usage || "-"}</b></div><div><span class="sp">저장 위치</span><b>${persistent ? "이 폰 (앱 안)" : "임시 (창을 닫으면 사라짐)"}</b></div></div>
    <div class="card"><h3>폰 밖으로 나가는 정보: 없음</h3><p class="small muted">사진, 얼굴, 옷 특징은 서버로 보내지 않아요. 인식은 폰 안에서 해요. 인터넷은 처음에 앱과 얼굴 인식 모델(약 6MB)을 받을 때만 써요. 찍은 사진은 갤러리에 저장되지 않아요. 브라우저의 사이트 데이터를 지우면 기록도 지워져요.</p></div>
    ${S.sessions.some(s => s.sample) ? `<button class="btn" id="st-sample" type="button">예시 수업 지우기</button>` : `<button class="btn ghost" id="st-sample-add" type="button">예시 수업 다시 넣기</button>`}
    <div class="card"><h3>모든 기록 지우기</h3><p class="small muted">수업 회차, 아이 사진, 리포트를 지금 모두 지워요. 시간표는 남아요. 되돌릴 수 없어요.</p><button class="btn danger" id="st-wipe" type="button">모든 기록 지우기</button></div>
    <p class="small muted" style="text-align:center">이옷누구꺼야 V${APP_VERSION}</p>`;
  bindSeg(v, "st-ret", async x => { await setMeta("retention", +x); await reload(); await purge(); toast(`이제 ${x}수업일이 지나면 지워져요.`); });
  $("#st-add").addEventListener("click", async () => { const d = $("#st-day").value; if (!d) return; await setMeta("holidays", [...new Set([...S.holidays, d])]); render(); });
  v.querySelectorAll("[data-h]").forEach(b => b.addEventListener("click", async () => { await setMeta("holidays", S.holidays.filter(x => x !== b.dataset.h)); render(); }));
  $("#st-sample")?.addEventListener("click", async () => { for (const s of S.sessions.filter(s => s.sample)) await deleteSession(s.id); await setMeta("sampleSeeded", true); toast("예시를 지웠어요."); render(); });
  $("#st-sample-add")?.addEventListener("click", async () => { await setMeta("sampleSeeded", false); await seedSample(); toast("예시 수업을 넣었어요."); render(); });
  armTwice($("#st-wipe"), "모든 기록 지우기", "정말 지울까요? 한 번 더 누르세요", async () => { await DB.clear("sessions"); await DB.clear("kids"); await DB.clear("reports"); await setMeta("sampleSeeded", true); toast("모든 기록을 지웠어요."); render(); });
}

/* ================= leave-time alert (6.5) ================= */
async function checkLeave() {
  const today = ymd(new Date()), nm = nowMin(), b = $("#banner");
  const s = S.sessions.find(x => x.date === today && (x.similarPairs || []).length && !x.ackLeave && toMin(x.end) != null && nm >= toMin(x.end) - 5 && nm <= toMin(x.end) + 15);
  if (!s) { b.hidden = true; return; }
  if (b.dataset.sid === s.id && !b.hidden) return;
  const kids = (await DB.all("kids")).filter(k => k.sessionId === s.id), by = n => kids.find(k => k.no === n);
  const p = s.similarPairs[0], A = by(p.a), B = by(p.b), key = p.kind === "outer" ? "outer" : "top";
  b.dataset.sid = s.id;
  b.innerHTML = `<div class="card alert"><div class="row"><span class="pill warn">하교 전 확인</span><span class="sp"></span><span class="muted small">${esc(s.end)} 끝</span></div>
    <b>${esc(s.name)} ${p.a}번과 ${p.b}번 아이 옷이 비슷해요${s.similarPairs.length > 1 ? ` (외 ${s.similarPairs.length - 1}짝)` : ""}</b>
    <div class="row">${A ? `<img class="thumb" src="${A.face}" alt="${p.a}번 얼굴"><img class="thumb" src="${A.crops[key] || A.crops.top}" alt="${p.a}번 옷">` : ""}<span class="sp"></span>${B ? `<img class="thumb" src="${B.crops[key] || B.crops.top}" alt="${p.b}번 옷"><img class="thumb" src="${B.face}" alt="${p.b}번 얼굴">` : ""}</div>
    <p class="small">${esc(p.text)} · 갈 때 자기 옷인지 확인해 주세요.</p>
    <div class="btns"><button class="btn sm" id="lv-later" type="button">나중에</button><button class="btn primary sm" id="lv-ok" type="button">확인했어요</button></div></div>`;
  b.hidden = false; if (navigator.vibrate) navigator.vibrate([60, 40, 60]);
  $("#lv-ok").addEventListener("click", async () => { s.ackLeave = true; await DB.put("sessions", s); b.hidden = true; if (TAB === "today") render(); });
  $("#lv-later").addEventListener("click", () => { b.hidden = true; setTimeout(() => { b.dataset.sid = ""; }, 120000); });
}

/* ================= sample data (drawn figures, not real children) ================= */
const SAMPLE = [
  { shirt: "#c8323c", pat: "solid" }, { shirt: "#1f2a5a", pat: "stripe", alt: "#f3f3f0" }, { shirt: "#f2c230", pat: "solid" },
  { shirt: "#2e7d4f", pat: "check", alt: "#16452a" }, { shirt: "#f39ab8", pat: "dots", alt: "#ffffff" }, { shirt: "#1d1d22", pat: "solid" },
  { shirt: "#9a9ca3", pat: "solid" }, { shirt: "#2f6fd6", pat: "band", alt: "#ffffff" }, { shirt: "#1f2a5a", pat: "solid" }
];
function paintPattern(x, k, X, Y, W, H, s) {
  x.fillStyle = k.shirt; x.fillRect(X, Y, W, H); x.fillStyle = k.alt;
  if (k.pat === "stripe") for (let yy = Y; yy < Y + H; yy += 14 * s) x.fillRect(X, yy, W, 6 * s);
  if (k.pat === "check") { x.globalAlpha = .7; for (let xx = X; xx < X + W; xx += 20 * s) x.fillRect(xx, Y, 6 * s, H); for (let yy = Y; yy < Y + H; yy += 20 * s) x.fillRect(X, yy, W, 6 * s); x.globalAlpha = 1; }
  if (k.pat === "dots") for (let yy = Y + 8 * s; yy < Y + H; yy += 18 * s) for (let xx = X + 8 * s; xx < X + W; xx += 18 * s) { x.beginPath(); x.arc(xx, yy, 4 * s, 0, 7); x.fill(); }
  if (k.pat === "band") x.fillRect(X, Y + H * 0.38, W, H * 0.18);
}
function noise(c, amt, seed) { const x = c.getContext("2d"), d = x.getImageData(0, 0, c.width, c.height); let s = seed; for (let i = 0; i < d.data.length; i += 4) { s = (s * 16807) % 2147483647; const n = (s / 2147483647 - .5) * amt; d.data[i] += n; d.data[i + 1] += n; d.data[i + 2] += n; } x.putImageData(d, 0, 0); }
function drawSampleScene() {
  const W = 1500, H = 640, c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d");
  const g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, "#dfe6e4"); g.addColorStop(.6, "#cfd8d6"); g.addColorStop(.61, "#c79f6a"); g.addColorStop(1, "#b38a57"); x.fillStyle = g; x.fillRect(0, 0, W, H);
  const faces = [], skins = ["#f1c9a5", "#e6b48c", "#f6d5b8", "#d9a477"];
  SAMPLE.forEach((k, i) => {
    const fw = 44, cx = 90 + i * 160, fy = 150 + (i % 2) * 12;
    paintPattern(x, k, cx - fw * 1.3, fy + fw * 1.2, fw * 2.6, fw * 2.4, 1);
    x.fillStyle = "#2c3e66"; x.fillRect(cx - fw * 0.9, fy + fw * 3.6, fw * 0.8, fw * 2.6); x.fillRect(cx + fw * 0.1, fy + fw * 3.6, fw * 0.8, fw * 2.6);
    x.fillStyle = skins[i % 4]; x.beginPath(); x.ellipse(cx, fy + fw / 2, fw / 2, fw * 0.58, 0, 0, 7); x.fill();
    x.fillStyle = "#2a1d15"; x.beginPath(); x.arc(cx, fy + fw * 0.35, fw * 0.52, Math.PI, 0); x.fill();
    faces.push({ x: cx - fw / 2, y: fy, w: fw, h: fw, score: 0.99 });
  });
  noise(c, 14, 7); return { c, faces };
}
function drawSampleLostItem() {
  const W = 900, H = 900, c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d");
  x.fillStyle = "#cdb08a"; x.fillRect(0, 0, W, H); x.save(); x.beginPath();
  x.moveTo(300, 170); x.lineTo(370, 150); x.quadraticCurveTo(450, 200, 530, 150); x.lineTo(600, 170); x.lineTo(760, 290); x.lineTo(690, 380); x.lineTo(630, 340); x.lineTo(630, 760); x.lineTo(270, 760); x.lineTo(270, 340); x.lineTo(210, 380); x.lineTo(140, 290); x.closePath(); x.clip();
  paintPattern(x, SAMPLE[1], 130, 140, 640, 640, 1.9); x.restore();
  x.fillStyle = "rgba(255,190,120,.10)"; x.fillRect(0, 0, W, H); noise(c, 12, 11); return c;
}
async function seedSample() {
  if (await meta("sampleSeeded", false)) return;
  const { c, faces } = drawSampleScene();
  const draft = { cls: { id: null, name: "예시 · 로봇과학 (그림)", place: "체육관", start: "", end: "" }, expected: faces.length, takenAt: Date.now() - 2 * 3600000,
    photos: [{ canvas: c, kids: faces.map(f => ({ face: f })), quality: { issues: [] } }] };
  const kids = allKids(draft); gradeKids(kids, c.width, c.height); kids.forEach(k => { k.feat = { top: extract(c, regions(k.face).top) }; });
  const sid = uid(), date = ymd(new Date(draft.takenAt));
  const recs = kids.map((k, i) => { const r = regions(k.face); return { id: sid + "-" + i, sessionId: sid, no: i + 1, photo: 1, grade: k.grade, reasons: k.reasons, face: cropURL(c, r.face, 160), crops: { top: cropURL(c, r.top, 200), bottom: cropURL(c, r.bottom, 200) }, feats: { top: k.feat.top, bottom: extract(c, clip(r.bottom, c.width, c.height)) } }; });
  await DB.put("kids", recs);
  await DB.put("sessions", { id: sid, classId: null, name: draft.cls.name, place: "체육관", teacher: "", start: "", end: "", date, takenAt: draft.takenAt, expected: recs.length, kidCount: recs.length, photoCount: 1, outerCount: 0, mismatch: null, similarPairs: [], extra: 0, ackLeave: true, sample: true });
  await setMeta("sampleSeeded", true);
}

/* ================= boot ================= */
(async function boot() {
  try { if (navigator.storage?.persist) navigator.storage.persist(); } catch (e) { /* ignore */ }
  await reload(); await purge(); await seedSample(); await render();
  setInterval(async () => { await reload(); await purge(); checkLeave(); }, 30000);
  setTimeout(checkLeave, 1500);
  /* models are NOT loaded at start: loading and first use block the phone for a few seconds,
     which froze typing on the first run (V0.1.0). They load at the "사진 촬영 / 사진 선택" step. */
  if ("serviceWorker" in navigator && location.protocol === "https:" && !location.hostname.endsWith("claude.ai") && !location.hostname.endsWith("claudeusercontent.com")) {
    try { navigator.serviceWorker.register("sw.js").catch(() => {}); } catch (e) { /* not available here */ }
  }
})();
