// Báo bản dashboard mới (giống OMS): so /api/version mỗi 3 phút và khi quay lại tab;
// khác lúc mở trang → hiện thanh "Đã có bản mới — Tải lại". Gắn vào mọi trang bằng <script src="/ver.js" defer>.
(() => {
  if (window.__verCheck) return;
  window.__verCheck = true;
  let first = null, shown = false;
  function show() {
    if (shown) return;
    shown = true;
    const bar = document.createElement('div');
    bar.id = 'dashNewVersionBar';
    bar.style.cssText = 'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:99999;' +
      'display:flex;align-items:center;gap:12px;background:#4f46e5;color:#fff;border-radius:999px;' +
      'padding:8px 10px 8px 16px;font:500 14px system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.35);';
    const txt = document.createElement('span');
    txt.textContent = '🔄 Đã có bản mới';
    const btn = document.createElement('button');
    btn.textContent = 'Tải lại';
    btn.style.cssText = 'background:#fff;color:#4338ca;border:0;border-radius:999px;padding:5px 12px;' +
      'font:600 13px system-ui,sans-serif;cursor:pointer;';
    btn.onclick = () => location.reload();
    const x = document.createElement('button');
    x.textContent = '×';
    x.title = 'Để sau';
    x.style.cssText = 'background:none;color:#fff;border:0;font-size:18px;line-height:1;cursor:pointer;padding:0 4px;';
    x.onclick = () => bar.remove();
    bar.append(txt, btn, x);
    document.body.appendChild(bar);
  }
  async function check() {
    try {
      const r = await fetch('/api/version', { cache: 'no-store' });
      if (!r.ok) return;
      const v = (await r.json()).v;
      if (!v) return;
      if (first === null) first = v;
      else if (v !== first) show();
    } catch (e) {}
  }
  check();
  setInterval(check, 3 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
})();
