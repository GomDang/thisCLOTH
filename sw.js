/* 이옷누구꺼야 service worker: keeps the app and models on the phone so it works offline. It never sends photos anywhere. */
const CACHE = "ot-nugu-V0.1.0";
const CORE = ["./", "./index.html", "./app.js", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png",
  "./models/ssd_mobilenetv1_model-weights_manifest.json", "./models/ssd_mobilenetv1_model.bin",
  "./models/tiny_face_detector_model-weights_manifest.json", "./models/tiny_face_detector_model.bin",
  "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.13/dist/face-api.js",
  "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => Promise.allSettled(CORE.map(u => c.add(u)))).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(res => {
    if (res.ok && (e.request.url.startsWith(self.location.origin) || /jsdelivr|cdnjs|fonts\.(googleapis|gstatic)/.test(e.request.url))) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  }).catch(() => hit)));
});
