// Service Worker cho TDMJSC Ads Dashboard PWA
// Chiến lược:
//   • network-first cho API, trang HTML, và MÃ NGUỒN JS/CSS
//     → luôn lấy bản mới nhất (công thức lương nằm trong salary-calc.js,
//       nên bắt buộc phải cập nhật ngay khi deploy, không được kẹt bản cũ).
//   • cache-first cho tài nguyên tĩnh thật sự (icon, ảnh, font, manifest)
//     → load nhanh + hỗ trợ offline nhẹ.

// ⚠ Mỗi lần đổi chiến lược cache, TĂNG số version để xoá sạch cache cũ.
const CACHE_NAME = 'tdmjsc-ads-v3';
const PRECACHE_URLS = [
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return; // không can thiệp POST/PUT (login, lưu dữ liệu...)

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const isCode = url.pathname.endsWith('.js') || url.pathname.endsWith('.css');
  // Chỉ tài nguyên tĩnh thật sự mới cache-first. Mọi thứ khác (API dashboard, /oms/api/…, /tg-ads/…) đi mạng.
  // 18/12/2026: trước đây chỉ '/api/' được lấy mới → /oms/api/cv/list (Công Việc) bị lưu đệm vĩnh viễn:
  // PTSP F5 vẫn chỉ thấy danh sách Đặt SP test của lần tải đầu.
  const isStatic = url.pathname.startsWith('/icons/') || url.pathname === '/manifest.json'
    || /\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf)$/i.test(url.pathname);
  const networkFirst = !isStatic;

  if (networkFirst) {
    event.respondWith(
      fetch(request)
        .then((resp) => {
          // Lưu lại bản JS/CSS mới để còn dùng khi offline
          if (resp.ok && isCode) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return resp;
        })
        .catch(() =>
          caches.match(request).then((cached) => cached || new Response('Mất kết nối mạng', { status: 503 }))
        )
    );
    return;
  }

  // Tài nguyên tĩnh khác (icon, ảnh, font, manifest): cache-first
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((resp) => {
        if (resp.ok) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return resp;
      });
    })
  );
});
