// Huy hiệu menu Công Việc: số việc chờ mình duyệt + việc mình cần làm (/oms/api/cv/dem, oms-cong-viec.js).
// Trang có phần tử [data-cv-badge] (trong link menu) thì ghi số vào đó; không có thì hiện nút nổi góc dưới trái.
(function () {
  function nut() {
    if (document.querySelector('[data-cv-badge]')) return;
    var a = document.createElement('a');
    a.href = '/cong-viec.html';
    a.style.cssText = 'position:fixed;left:14px;bottom:14px;z-index:60;background:#2563eb;color:#fff;border-radius:999px;padding:8px 14px;font:600 14px system-ui,sans-serif;text-decoration:none;box-shadow:0 6px 18px #0003';
    a.innerHTML = '✅ Công Việc <span data-cv-badge style="display:none;background:#ef4444;border-radius:999px;padding:0 7px;margin-left:4px;font-size:12px"></span>';
    document.body.appendChild(a);
  }
  function f() {
    fetch('/oms/api/cv/dem', { cache: 'no-store', credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d) return;
      document.querySelectorAll('[data-cv-badge]').forEach(function (el) {
        el.textContent = d.tong || '';
        el.style.display = d.tong ? '' : 'none';
        el.title = 'Chờ bạn duyệt: ' + d.choToiDuyet + ' · Bạn cần làm: ' + d.canLam + (d.treHan ? ' · Trễ hạn: ' + d.treHan : '');
      });
    }).catch(function () {});
  }
  function start() { if (document.body.hasAttribute('data-cv-float')) nut(); f(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  setInterval(function () { if (!document.hidden) f(); }, 180000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) f(); });
})();
