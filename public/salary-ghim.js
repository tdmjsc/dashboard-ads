// Nút "📌 Ghim bảng lương" dùng chung cho salary.html (type 'mkt') và salary-product.html (type 'ptsp').
// Ghim = lưu nguyên báo cáo tự động của tháng ở máy chủ (/api/salary/ghim); lần sau mở tháng đó
// máy chủ trả luôn bản ghim (không gọi Sandbox / Meta). Số nhập tay vẫn đọc mới.
// Dùng: const SG = SalaryGhim('mkt', load);  sau khi tải xong: SG.set(d, month);  dòng trạng thái: SG.info()
window.SalaryGhim = function (type, reload) {
  const btn = document.getElementById('ghimBtn');
  let ME = null, REP = null, MONTH = '';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  fetch('/api/me').then(r => r.ok ? r.json() : null).then(me => { ME = me; render(); }).catch(() => {});
  function render() {
    if (!btn) return;
    const g = REP && REP.ghim;
    if (!ME || ME.role !== 'admin' || !REP || (g && ME.khongBoGhim)) { btn.style.display = 'none'; return; }
    btn.style.display = '';
    btn.textContent = g ? '📌 Bỏ ghim' : '📌 Ghim bảng lương';
    btn.title = g ? 'Bỏ ghim để tính lại số tự động từ Sandbox / Meta' : 'Lưu bảng lương tháng này: lần sau mở lại hiện ngay, không phải đợi tải';
  }
  if (btn) btn.addEventListener('click', async () => {
    if (!REP || !MONTH) return;
    const bo = !!REP.ghim;
    if (bo && !confirm('Bỏ ghim bảng lương tháng ' + MONTH + '? Trang sẽ tính lại số tự động từ Sandbox / Meta (~15–25 giây).')) return;
    btn.disabled = true;
    try {
      const r = await fetch('/api/salary/ghim', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bo ? { type, month: MONTH, action: 'bo' } : { type, month: MONTH, action: 'ghim', rep: REP }),
      });
      const d = await r.json().catch(() => ({ ok: false, message: 'Máy chủ trả lỗi ' + r.status }));
      if (!d.ok) { alert(d.message || 'Lỗi'); return; }
      reload();
    } catch (e) { alert('Không kết nối được máy chủ: ' + e.message); }
    finally { btn.disabled = false; }
  });
  return {
    set(rep, month) { REP = rep ? JSON.parse(JSON.stringify(rep)) : null;   // bản sao: trang sau đó sửa đối tượng báo cáo
      MONTH = month || ''; render(); },
    info() {
      const g = REP && REP.ghim;
      return g ? ' · <b>📌 Đã ghim</b> ' + esc(new Date(g.at).toLocaleString('vi-VN')) + (g.by ? ' (' + esc(g.by) + ')' : '') + ' — số tự động không tính lại' : '';
    },
  };
};
