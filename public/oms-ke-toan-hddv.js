// Kế toán OMS — Mua hàng → "Xử lý hóa đơn đầu vào" (như MISA): hoá đơn mua vào kéo từ cổng hoadondientu.gdt.gov.vn.
// API: oms-ke-toan-hddv.js. Dùng chung biến / hàm của oms-ke-toan.html + oms-ke-toan-hang.js.
/* global $, esc, fmt, dmy, toast, api, INIT, CN, KY, kyRange, openModal, closeModal, xacNhan, hOpen, fmtSl, HTAB */

let HD = null; // { p: {k, tu, den, ht}, items, sel:Set, q, page, size, phien }
const HD_TT = { 1: 'Hóa đơn mới', 2: 'Hóa đơn thay thế', 3: 'Hóa đơn điều chỉnh', 4: 'Đã bị thay thế', 5: 'Đã bị điều chỉnh', 6: 'Đã bị hủy' };
const HD_LOAI = { 5: 'Có mã CQT', 6: 'Không có mã CQT', 8: 'Máy tính tiền' };
const boDauHd = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim();

// Giao diện điện thoại (người dùng báo 17/12/2026: ô ngày bị cắt chữ "ngày 1 thg 12, 2026", hộp đăng nhập tràn ngang)
(() => {
  const st = document.createElement('style');
  st.textContent = `.hdf { display:flex; gap:8px; align-items:center; padding:10px 12px; flex-wrap:wrap; border-bottom:1px solid var(--line); }
    .hdf input[type=date] { width:150px; }
    .hdCapRow { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
    .hdCapRow #hdCv { width:140px; } .hdCapRow #hdCap { min-width:200px; }
    @media (max-width: 820px) {
      .hdf { padding:8px; gap:6px; }
      .hdf .mif { flex:1 1 100%; } .hdf .mif select { flex:1; }
      .hdf input[type=date] { flex:1 1 calc(50% - 3px); width:auto; min-width:0; height:38px; padding:0 6px; -webkit-appearance:none; appearance:none; text-align:left; }
      .hdf #hdLay { flex:1 1 100%; height:38px; }
      .hdf .sp { display:none; }
      .hdf #hdPhien { flex:1 1 100%; text-align:left !important; }
      #hdTb .mif { flex:1 1 100%; } #hdTb .mif select { flex:1; }
      #hdTb #hdLapNhieu, #hdTb #hdDdNhieu { flex:1 1 100%; }
      .hdCapRow #hdCv { order:3; flex:1 1 100%; width:auto; min-width:0; }
      .hdCapRow #hdCap { min-width:200px; }
    }`;
  document.head.appendChild(st);
})();
function hddvView() {
  let p; try { p = JSON.parse(localStorage.omsKtHdP || 'null'); } catch { }
  HD = { p: p || { k: 'thangnay', ht: 'chua' }, items: null, sel: new Set(), q: '', page: 1, size: Number(localStorage.omsKtMiSize) || 20, phien: null };
  const [tu, den] = kyRange(HD.p.k === 'tuy' ? HD.p : { k: HD.p.k });
  $('vHang').innerHTML = `<div class="card" style="flex:1;display:flex;flex-direction:column;min-height:0">
      <div class="hdf">
        <label class="mif">Thời gian: <select id="hdKy">${KY.map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></label>
        <input type="date" id="hdTu" value="${HD.p.k === 'tuy' ? HD.p.tu : tu}"><input type="date" id="hdDen" value="${HD.p.k === 'tuy' ? HD.p.den : den}">
        <button class="wbtn" id="hdLay" title="Kéo hóa đơn mua vào trong khoảng ngày từ cổng hoadondientu.gdt.gov.vn">Lấy dữ liệu</button>
        <span class="sp"></span><span id="hdPhien" style="font-size:12px;text-align:right;line-height:1.35"></span></div>
      <div class="tb" id="hdTb"><div class="search"><input id="hdQ" placeholder="Nhập từ khóa tìm kiếm"></div>
        <label class="mif">TT hạch toán: <select id="hdHt"><option value="chua">Chưa hạch toán</option><option value="da">Đã hạch toán</option><option value="">Tất cả</option></select></label>
        <span id="hdSelBar" class="hint"></span><span class="sp"></span>
        <button class="gbtn hidden" id="hdLapNhieu">Lập chứng từ mua hàng</button><button class="wbtn hidden" id="hdDdNhieu">Đánh dấu đã hạch toán</button><button class="ib" id="hdRef" title="Tải lại danh sách đã lấy">⟳</button><button class="ib" id="hdXuat" title="Xuất khẩu Excel (CSV)">⇩</button></div>
      <div class="tblWrap"><table class="g" id="hdTbl"><thead><tr><th class="ck"><input type="checkbox" id="hdAll"></th><th>Ngày hóa đơn</th><th>Số hóa đơn</th><th>Ký hiệu</th><th>Người bán</th><th>MST người bán</th>
        <th class="num">Tiền chưa thuế</th><th class="num">Tiền thuế</th><th class="num">Tổng tiền</th><th>TT hóa đơn</th><th>Loại hóa đơn</th><th>TT hạch toán</th><th class="act">Chức năng</th></tr></thead><tbody></tbody><tfoot></tfoot></table></div>
      <div class="pager"><span>Tổng số: <b id="hdTong">0</b></span><span class="sp"></span>Số dòng/trang
        <select id="hdSize">${[20, 50, 100, 200].map(n => `<option ${n === HD.size ? 'selected' : ''}>${n}</option>`).join('')}</select><span id="hdPgInfo"></span>
        <button id="hdFirst">«</button><button id="hdPrev">‹</button><button id="hdNext">›</button><button id="hdLast">»</button></div></div>`;
  $('hdKy').value = HD.p.k; $('hdHt').value = HD.p.ht;
  $('hdKy').onchange = () => { if ($('hdKy').value !== 'tuy') { const [a, b] = kyRange({ k: $('hdKy').value }); $('hdTu').value = a; $('hdDen').value = b; } hdTai(); };
  $('hdTu').onchange = $('hdDen').onchange = () => { $('hdKy').value = 'tuy'; hdTai(); };
  $('hdHt').onchange = () => { HD.p.ht = $('hdHt').value; hdLuuP(); HD.page = 1; hdVe(); };
  $('hdLay').onclick = hdLay;
  $('hdRef').onclick = () => hdTai();
  let t = null; $('hdQ').oninput = () => { clearTimeout(t); t = setTimeout(() => { HD.q = $('hdQ').value; HD.page = 1; hdVe(); }, 250); };
  $('hdSize').onchange = () => { HD.size = Number($('hdSize').value); HD.page = 1; hdVe(); };
  const trang = f => () => { const n = Math.max(1, Math.ceil(hdLoc().length / HD.size)); HD.page = Math.min(n, Math.max(1, f(HD.page, n))); hdVe(); };
  $('hdFirst').onclick = trang(() => 1); $('hdPrev').onclick = trang(p => p - 1); $('hdNext').onclick = trang(p => p + 1); $('hdLast').onclick = trang((p, n) => n);
  $('hdAll').onchange = () => { hdTrang().forEach(x => { if (x.ht) return; $('hdAll').checked ? HD.sel.add(x.id) : HD.sel.delete(x.id); }); hdVe(); };
  $('hdLapNhieu').onclick = hdLapNhieu;
  $('hdDdNhieu').onclick = () => { const ds = HD.items.filter(x => HD.sel.has(x.id) && !x.ht); if (ds.length) xacNhan(`Đánh dấu ${ds.length} hóa đơn là đã hạch toán?`, () => hdDanhDau(ds), 'Đánh dấu'); };
  $('hdXuat').onclick = hdXuat;
  $('hdTbl').onclick = hdClick;
  hdPhien();
  hdTai();
}
function hdLuuP() { if (HD) localStorage.omsKtHdP = JSON.stringify(HD.p); }
function hdKhoang() {
  const tu = $('hdTu').value, den = $('hdDen').value;
  if (!tu || !den || tu > den) { toast('Chọn khoảng ngày hợp lệ', 1); return null; }
  Object.assign(HD.p, { k: $('hdKy').value, tu, den }); hdLuuP();
  return [tu, den];
}
async function hdPhien() {
  try { HD.phien = await api('/oms/api/kt/hddv/phien?cn=' + CN); } catch (e) { HD.phien = null; }
  const p = HD.phien, el = $('hdPhien'); if (!el) return;
  const bao = p?.bao ? `<div class="hint">Lấy lần cuối ${esc(dmy(p.bao.since))}–${esc(dmy(p.bao.until))}: ${p.bao.tong} HĐ (${p.bao.moi} mới)${p.bao.canhBao?.length ? ` · <span class="err">${p.bao.canhBao.length} lỗi</span>` : ''}</div>` : '';
  el.innerHTML = p?.dang_nhap
    ? `<div><b style="color:var(--g2)">● Đã kết nối cổng HĐĐT</b> · ${esc(p.user)}${p.exp ? ` · hết hạn ${new Date(p.exp).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}` : ''} · <a href="#" id="hdOut">Ngắt kết nối</a></div>${bao}`
    : `<div><span style="color:#dc2626">● Chưa kết nối cổng hóa đơn điện tử</span> · <a href="#" id="hdIn">Kết nối ngay</a></div>${bao}`;
  if ($('hdIn')) $('hdIn').onclick = e => { e.preventDefault(); hdDangNhap(); };
  if ($('hdOut')) $('hdOut').onclick = e => { e.preventDefault(); xacNhan('Ngắt kết nối cổng hóa đơn điện tử? Lần lấy dữ liệu sau phải đăng nhập lại.', async () => { await api('/oms/api/kt/hddv/dang-xuat', { cn: CN }).catch(() => {}); hdPhien(); }, 'Ngắt kết nối'); };
}
// Đăng nhập hoadondientu.gdt.gov.vn: người dùng tự gõ tài khoản, mật khẩu, mã captcha của cổng. OMS không lưu mật khẩu.
function hdDangNhap(sau) {
  let ckey = '';
  openModal('Kết nối cổng hóa đơn điện tử', `<div class="hint" style="margin-bottom:10px">Tài khoản đăng nhập <b>hoadondientu.gdt.gov.vn</b> của hộ kinh doanh (thường là MST). OMS chỉ giữ phiên đăng nhập tới khi hết hạn, <b>không lưu mật khẩu</b>.</div>
    <div style="display:grid;gap:4px"><label>Tên đăng nhập</label><input id="hdU" autocomplete="off" value="${esc(HD?.phien?.user || HD?.phien?.mst || '')}"></div>
    <div style="display:grid;gap:4px;margin-top:8px"><label>Mật khẩu</label><input id="hdPw" type="password" autocomplete="new-password"></div>
    <div style="display:grid;gap:4px;margin-top:8px"><label>Mã xác nhận</label><div class="hdCapRow">
      <input id="hdCv" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"><span id="hdCap" title="Bấm để đổi mã khác" style="display:inline-block;height:40px;overflow:hidden;cursor:pointer;background:#fff;border:1px solid var(--line);border-radius:4px"></span>
      <button class="ib" id="hdCapR" title="Đổi mã khác">⟳</button></div></div>
    <div id="hdLoi" class="err" style="margin-top:8px"></div>`,
  [['Đăng nhập', async () => {
    const body = { cn: CN, username: $('hdU').value.trim(), password: $('hdPw').value, ckey, cvalue: $('hdCv').value.trim() };
    if (!body.username || !body.password || !body.cvalue) return ($('hdLoi').textContent = 'Nhập đủ tên đăng nhập, mật khẩu và mã xác nhận');
    $('hdLoi').textContent = 'Đang đăng nhập…';
    try { await api('/oms/api/kt/hddv/dang-nhap', body); closeModal(); toast('Đã kết nối cổng hóa đơn điện tử'); await hdPhien(); if (sau) sau(); }
    catch (e) { $('hdLoi').textContent = e.message; $('hdCv').value = ''; layCap(); }
  }]], '520px');
  async function layCap() {
    $('hdCap').innerHTML = '<span class="hint" style="line-height:40px;padding:0 8px">Đang tải mã…</span>';
    try { const r = await api('/oms/api/kt/hddv/captcha?cn=' + CN); ckey = r.key; $('hdCap').innerHTML = `<img alt="Mã xác nhận" style="height:40px;display:block" src="data:image/svg+xml;base64,${r.svg}">`; }
    catch (e) { $('hdCap').innerHTML = ''; $('hdLoi').textContent = e.message; }
  }
  $('hdCapR').onclick = $('hdCap').onclick = layCap;
  $('hdCv').onkeydown = $('hdPw').onkeydown = e => { if (e.key === 'Enter') $('mFoot').lastElementChild.click(); };
  layCap();
  setTimeout(() => ($('hdU').value ? $('hdPw') : $('hdU')).focus(), 30);
}
// Lấy dữ liệu: kéo hoá đơn từ cổng về OMS rồi hiện danh sách
async function hdLay() {
  const k = hdKhoang(); if (!k) return;
  if (!HD.phien?.dang_nhap) return hdDangNhap(hdLay);
  // Gọi từng tháng một (gọi cả khoảng dài 1 lần thì quá lâu, điện thoại báo "Load failed" — gặp 17/12/2026)
  const thang = [];
  for (let d = k[0]; d <= k[1];) {
    const [y, m] = d.split('-').map(Number), cuoi = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    thang.push([d, cuoi < k[1] ? cuoi : k[1]]);
    d = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  }
  $('hdLay').disabled = true;
  let tong = 0, moi = 0; const loiDs = [];
  try {
    for (let i = 0; i < thang.length; i++) {
      $('hdLay').textContent = `Đang lấy tháng ${thang[i][0].slice(5, 7)}/${thang[i][0].slice(0, 4)} (${i + 1}/${thang.length})…`;
      try {
        const r = await api('/oms/api/kt/hddv/lay', { cn: CN, since: thang[i][0], until: thang[i][1] });
        tong += r.tong; moi += r.moi; loiDs.push(...(r.canhBao || []));
      } catch (e) {
        if (e.data?.canDangNhap) { HD.phien = { ...(HD.phien || {}), dang_nhap: false }; hdPhien(); return hdDangNhap(hdLay); }
        loiDs.push(`${thang[i][0].slice(0, 7)}: ${e.message}`);
      }
    }
    toast(`Đã lấy ${tong} hóa đơn mua vào (${moi} mới)${loiDs.length ? ` · ${loiDs.length} lỗi` : ''}`, loiDs.length && !tong ? 1 : 0);
    await hdTai(); await hdPhien();
    // Lỗi giữ lại trên trang (toast tự tắt, người dùng chụp màn hình điện thoại không kịp)
    if (loiDs.length) $('hdPhien')?.insertAdjacentHTML('beforeend', `<div class="err">${loiDs.map(esc).join('<br>')}</div>`);
  } finally { if ($('hdLay')) { $('hdLay').disabled = false; $('hdLay').textContent = 'Lấy dữ liệu'; } }
}
// Danh sách hoá đơn đã lấy về (trong OMS)
async function hdTai() {
  if (!HD || !$('hdTbl')) return;
  const k = hdKhoang(); if (!k) return;
  HD.sel.clear(); HD.page = 1;
  $('hdTbl').tBodies[0].innerHTML = '<tr><td colspan="13" class="empty">Đang tải…</td></tr>';
  try { HD.items = (await api(`/oms/api/kt/hddv?cn=${CN}&since=${k[0]}&until=${k[1]}`)).items; hdVe(); }
  catch (e) { HD.items = []; $('hdTbl').tBodies[0].innerHTML = `<tr><td colspan="13" class="empty err">${esc(e.message)}</td></tr>`; }
}
function hdLoc() {
  if (!HD?.items) return [];
  const q = boDauHd(HD.q), ht = HD.p.ht;
  return HD.items.filter(x => (!ht || (ht === 'da') === !!x.ht) && (!q || boDauHd(`${x.shdon} ${x.ky} ${x.nbten} ${x.nbmst} ${x.ht?.so_ct || ''}`).includes(q)));
}
const hdTrang = () => hdLoc().slice((HD.page - 1) * HD.size, HD.page * HD.size);
function hdVe() {
  if (!HD?.items || !$('hdTbl')) return;
  const all = hdLoc(), ds = hdTrang();
  [...HD.sel].forEach(id => { const x = HD.items.find(i => i.id === id); if (!x || x.ht) HD.sel.delete(id); });
  $('hdTbl').tBodies[0].innerHTML = ds.map(x => {
    const huy = x.tthai === 6 || x.tthai === 4;
    return `<tr data-id="${x.id}" class="${HD.sel.has(x.id) ? 'sel' : ''}">
      <td class="ck"><input type="checkbox" ${HD.sel.has(x.id) ? 'checked' : ''} ${x.ht ? 'disabled title="Đã hạch toán"' : ''}></td>
      <td>${dmy(x.ngay)}</td><td><a href="#" data-xem="1">${esc(x.shdon)}</a></td><td>${esc(x.ky)}</td><td>${esc(x.nbten)}</td><td>${esc(x.nbmst)}</td>
      <td class="num">${fmt(x.tgtcthue)}</td><td class="num">${fmt(x.tgtthue)}</td><td class="num">${fmt(x.tong)}</td>
      <td><span class="tag" style="${huy ? 'border-color:#fca5a5;color:#b91c1c;background:#fef2f2' : ''}">● ${esc(HD_TT[x.tthai] || '—')}</span></td>
      <td>${esc(HD_LOAI[x.ttxly] || '')}</td>
      <td>${x.ht ? '<span class="tag">● Đã hạch toán</span>' : '<span class="tag gr">● Chưa hạch toán</span>'}</td>
      <td class="act" style="white-space:nowrap">${x.ht?.tay ? `<span class="hint" title="${esc(x.ht.tay)}">Đánh dấu tay</span> · <a href="#" data-bodd="1">Bỏ đánh dấu</a>`
        : x.ht ? `<a href="#" data-ct="${x.ht.id}" data-tien="${x.ht.tien ? 1 : ''}">Xem ${esc(x.ht.so_ct)}</a>`
        : '<a href="#" data-lap="1">Lập chứng từ mua hàng</a> <a href="#" data-menu="1" title="Chức năng khác" style="padding:0 4px">▾</a>'}</td></tr>`;
  }).join('') || `<tr><td colspan="13" class="empty">Không có hóa đơn${HD.items.length ? '' : ' — bấm "Lấy dữ liệu" để kéo hóa đơn mua vào từ cổng thuế'}</td></tr>`;
  const sum = k => all.reduce((a, x) => a + (x[k] || 0), 0);
  $('hdTbl').tFoot.innerHTML = all.length ? `<tr><td></td><td>Tổng</td><td colspan="4"></td><td class="num">${fmt(sum('tgtcthue'))}</td><td class="num">${fmt(sum('tgtthue'))}</td><td class="num">${fmt(sum('tong'))}</td><td colspan="4"></td></tr>` : '';
  $('hdAll').checked = ds.some(x => !x.ht) && ds.filter(x => !x.ht).every(x => HD.sel.has(x.id));
  $('hdTong').textContent = all.length;
  $('hdPgInfo').textContent = all.length ? `${(HD.page - 1) * HD.size + 1} - ${Math.min(all.length, HD.page * HD.size)}` : '';
  $('hdSelBar').textContent = HD.sel.size ? `Đã chọn ${HD.sel.size} hóa đơn` : '';
  $('hdLapNhieu').classList.toggle('hidden', !HD.sel.size);
  $('hdDdNhieu').classList.toggle('hidden', !HD.sel.size);
  $('hdLapNhieu').textContent = `Lập chứng từ mua hàng (${HD.sel.size})`;
}
function hdClick(e) {
  const tr = e.target.closest('tr[data-id]'); if (!tr) return;
  const x = HD.items.find(i => i.id === Number(tr.dataset.id)); if (!x) return;
  if (e.target.type === 'checkbox') { e.target.checked ? HD.sel.add(x.id) : HD.sel.delete(x.id); return hdVe(); }
  const a = e.target.closest('a'); if (!a) return;
  e.preventDefault();
  if (a.dataset.ct) return a.dataset.tien ? openCt({ id: Number(a.dataset.ct) }, true) : hOpen({ id: Number(a.dataset.ct) }, true);
  if (a.dataset.xem) return hdXem(x);
  if (a.dataset.lap) return hdLap(x);
  if (a.dataset.bodd) return hdDanhDau([x], true);
  if (a.dataset.menu) {
    e.stopPropagation();
    // Như MISA (menu ▾ cạnh "Lập chứng từ mua hàng" ở Xử lý hóa đơn đầu vào)
    popMenu(a, [
      { t: 'Lập CT giảm giá hàng mua', tip: 'Hóa đơn điều chỉnh giảm của người bán: giảm công nợ phải trả, không qua kho', f: () => hdLap(x, 'gg') },
      { t: 'Lập phiếu chi tiền mặt', tip: 'Phiếu chi "Chi mua ngoài có hóa đơn", điền sẵn hóa đơn ở tab thuế', f: () => hdLapChi(x, 'tm') },
      { t: 'Lập ủy nhiệm chi', tip: 'Ủy nhiệm chi "Chi mua ngoài có hóa đơn", điền sẵn hóa đơn ở tab thuế', f: () => hdLapChi(x, 'nh') },
      { t: 'Nhận hóa đơn', tip: 'Gắn hóa đơn này vào chứng từ mua hàng đã lập mà chưa nhận hóa đơn', f: () => hdNhanHd(x) },
      { t: 'Đánh dấu đã hạch toán', tip: 'Hóa đơn đã hạch toán ở chỗ khác / không cần hạch toán', f: () => hdDanhDau([x]) },
      { t: 'Xem', f: () => hdXem(x) }]);
  }
}
async function hdLapChi(x, so) {
  try {
    const r = await api('/oms/api/kt/hddv/chi', { cn: CN, id: x.id });
    if (r.da) { x.ht = r.da; hdVe(); return toast(`Hóa đơn này đã có chứng từ ${r.da.so_ct}`, 1); }
    await openCt({ loai_ct: so === 'tm' ? 'tm_chi_4' : 'nh_chi_5', from: r });
  } catch (e) { if (!hdCanDn(e, () => hdLapChi(x, so))) toast(e.message, 1); }
}
async function hdDanhDau(ds, bo) {
  try {
    await api('/oms/api/kt/hddv/danh-dau', { cn: CN, ids: ds.map(x => x.id), bo: !!bo });
    toast(bo ? 'Đã bỏ đánh dấu' : `Đã đánh dấu ${ds.length} hóa đơn là đã hạch toán`);
    hdTai();
  } catch (e) { toast(e.message, 1); }
}
// Nhận hóa đơn: chọn chứng từ mua hàng chưa nhận HĐ (cùng nhà cung cấp lên đầu) rồi ghi số / ký hiệu / ngày HĐ vào đó
async function hdNhanHd(x) {
  let ds;
  try { ds = (await api(`/oms/api/kt/hang?cn=${CN}&view=mua_nhan&size=500&page=1`)).rows || []; } catch (e) { return toast(e.message, 1); }
  const cung = r => String(r.mst || '').trim() === String(x.nbmst).trim() || boDauHd(r.dt_ten) === boDauHd(x.nbten);
  ds.sort((a, b) => cung(b) - cung(a) || Math.abs(a.tong_tt - x.tong) - Math.abs(b.tong_tt - x.tong));
  if (!ds.length) return toast('Không có chứng từ mua hàng nào chưa nhận hóa đơn', 1);
  let chon = cung(ds[0]) ? ds[0].id : 0;
  openModal(`Nhận hóa đơn ${x.ky} số ${x.shdon}`, `<div class="hint" style="margin-bottom:8px">${esc(x.nbten)} · MST ${esc(x.nbmst)} · ${dmy(x.ngay)} · Tổng tiền <b>${fmt(x.tong)}</b>. Chọn chứng từ mua hàng (đã lập, chưa nhận hóa đơn) để gắn hóa đơn này.</div>
    <div style="max-height:50vh;overflow:auto"><table class="g" id="hdNhTbl"><thead><tr><th></th><th>Ngày</th><th>Số CT</th><th>Nhà cung cấp</th><th class="num">Tổng tiền</th></tr></thead><tbody>
    ${ds.map(r => `<tr data-id="${r.id}" style="cursor:pointer"><td><input type="radio" name="hdNh" value="${r.id}" ${r.id === chon ? 'checked' : ''}></td><td>${dmy(r.ngay_ht)}</td><td>${esc(r.so_ct)}</td>
      <td>${esc(r.dt_ten)}${cung(r) ? ' <span class="tag">cùng NCC</span>' : ''}</td><td class="num">${fmt(r.tong_tt)}${Math.abs(r.tong_tt - x.tong) > 1 ? ' <span class="hint">(lệch ' + fmt(r.tong_tt - x.tong) + ')</span>' : ''}</td></tr>`).join('')}</tbody></table></div>`,
  [['Nhận hóa đơn', async () => {
    const id = Number(document.querySelector('input[name=hdNh]:checked')?.value) || 0;
    if (!id) return toast('Chọn 1 chứng từ', 1);
    try {
      await api(`/oms/api/kt/hang/${id}/nhan-hd`, { so_hd: x.shdon, ky_hieu_hd: x.ky, ngay_hd: x.ngay, mst: x.nbmst });
      closeModal(); toast('Đã nhận hóa đơn'); hdTai();
    } catch (e) { toast(e.message, 1); }
  }]], '760px');
  $('hdNhTbl').onclick = e => { const tr = e.target.closest('tr[data-id]'); if (tr) tr.querySelector('input').checked = true; };
}
const hdCanDn = (e, lai) => { if (e.data?.canDangNhap) { hdDangNhap(lai); return true; } return false; };
// Mở form chứng từ mua hàng điền sẵn (chưa lưu; kế toán kiểm tra rồi Cất)
async function hdLap(x, kieu) {
  try {
    const r = await api('/oms/api/kt/hddv/body', { cn: CN, id: x.id, kieu });
    if (r.da) { x.ht = r.da; hdVe(); return toast(`Hóa đơn này đã có chứng từ ${r.da.so_ct}`, 1); }
    await hOpen({ from: r.hd, dong: r.dong });
    if (kieu === 'gg') return toast('Chọn ô "Chứng từ mua hàng gốc" (nếu có) rồi Cất', 0);
    if (r.hd.chuaGhepSp) toast(`${r.hd.chuaGhepSp} dòng chưa ghép được mã hàng — lập "Mua hàng không qua kho"; muốn nhập kho thì chọn mã hàng và đổi loại chứng từ`, 1);
  } catch (e) { if (!hdCanDn(e, () => hdLap(x))) toast(e.message, 1); }
}
function hdLapNhieu() {
  const ids = HD.items.filter(x => HD.sel.has(x.id) && !x.ht).map(x => x.id);
  if (!ids.length) return;
  xacNhan(`Lập ${ids.length} chứng từ mua hàng từ các hóa đơn đã chọn? Mã hàng ghép theo mã / tên hàng trong danh mục Sản phẩm: ghép được hết thì "Mua hàng nhập kho", còn lại "Mua hàng không qua kho". Chứng từ lập ở trạng thái chưa thanh toán.`, async () => {
    $('hdLapNhieu').disabled = true;
    try {
      const out = { lap: 0, trung: 0, chuaGhepSp: 0, loi: [] };
      for (let i = 0; i < ids.length; i += 50) {
        const r = await api('/oms/api/kt/hddv/lap', { cn: CN, ids: ids.slice(i, i + 50) });
        out.lap += r.lap; out.trung += r.trung; out.chuaGhepSp += r.chuaGhepSp; out.loi.push(...r.loi);
        for (const [id, h] of Object.entries(r.ht || {})) { const x = HD.items.find(z => z.id === Number(id)); if (x) x.ht = h; HD.sel.delete(Number(id)); }
        if (r.canDangNhap) { hdVe(); return hdDangNhap(hdLapNhieu); }
      }
      hdVe();
      const tom = `Đã lập <b>${out.lap}</b> chứng từ${out.trung ? `, ${out.trung} hóa đơn đã có chứng từ` : ''}${out.chuaGhepSp ? `, ${out.chuaGhepSp} chứng từ có dòng chưa ghép mã hàng (không qua kho)` : ''}.`;
      if (out.loi.length) openModal('Kết quả lập chứng từ', `<div>${tom}</div><div class="err" style="margin-top:8px;max-height:300px;overflow:auto">${out.loi.map(esc).join('<br>')}</div>`, [], '620px');
      else toast(tom.replace(/<\/?b>/g, ''));
    } catch (e) { toast(e.message, 1); }
    finally { $('hdLapNhieu').disabled = false; }
  }, 'Lập chứng từ');
}
async function hdXem(x) {
  let r;
  try { r = await api(`/oms/api/kt/hddv/${x.id}?cn=${CN}`); } catch (e) { if (!hdCanDn(e, () => hdXem(x))) toast(e.message, 1); return; }
  const i = r.inv; x.ht = i.ht; hdVe();
  const LD = { 2: ' (khuyến mại)', 3: ' (chiết khấu)', 4: ' (ghi chú)' };
  openModal(`Hóa đơn ${i.ky} số ${i.shdon} — ${dmy(i.ngay)}`, `<div class="hint" style="margin-bottom:8px">${esc(i.thdon || 'Hóa đơn')} · ${esc(HD_TT[i.tthai] || '')} · ${esc(HD_LOAI[i.ttxly] || '')}${i.mhdon ? ' · Mã CQT ' + esc(i.mhdon) : ''}</div>
    <div>Người bán: <b>${esc(i.nbten)}</b> · MST ${esc(i.nbmst)}</div>${i.nbdchi ? `<div>Địa chỉ: ${esc(i.nbdchi)}</div>` : ''}
    ${r.nmten ? `<div>Người mua: ${esc(r.nmten)}${r.nmmst ? ' · MST ' + esc(r.nmmst) : ''}</div>` : ''}${r.ttoan ? `<div>Hình thức thanh toán: ${esc(r.ttoan)}</div>` : ''}
    <div style="overflow:auto;margin-top:10px"><table class="g"><thead><tr><th>#</th><th>Tên hàng hóa, dịch vụ</th><th>ĐVT</th><th class="num">Số lượng</th><th class="num">Đơn giá</th><th class="num">Thành tiền</th><th class="num">Chiết khấu</th><th>Thuế suất</th></tr></thead>
    <tbody>${r.dong.map((d, n) => `<tr><td>${n + 1}</td><td>${esc(d.ten)}<span class="hint">${LD[d.loai] || ''}</span></td><td>${esc(d.dvt)}</td><td class="num">${d.loai >= 3 ? '' : fmtSl(d.sl)}</td>
      <td class="num">${d.loai >= 3 ? '' : fmt(d.gia)}</td><td class="num">${d.loai === 4 ? '' : fmt(Math.round(d.tien))}</td><td class="num">${d.ck ? fmt(Math.round(d.ck)) : ''}</td><td>${d.thue ? d.thue + '%' : 'KCT'}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">Cổng không trả dòng hàng</td></tr>'}</tbody>
    <tfoot><tr><td colspan="5"></td><td class="num">Tiền chưa thuế<br>Tiền thuế<br><b>Tổng thanh toán</b></td><td colspan="2" class="num">${fmt(i.tgtcthue)}<br>${fmt(i.tgtthue)}<br><b>${fmt(i.tong)}</b></td></tr></tfoot></table></div>`,
  i.ht ? [['Xem chứng từ ' + i.ht.so_ct, () => { closeModal(); hOpen({ id: i.ht.id }, true); }]] : [['Lập chứng từ mua hàng', () => { closeModal(); hdLap(x); }]], '900px');
}
function hdXuat() {
  const ds = hdLoc(); if (!ds.length) return toast('Không có hóa đơn', 1);
  const q = v => { const s = String(v ?? ''); return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const lines = [['Ngày hóa đơn', 'Số hóa đơn', 'Ký hiệu', 'Người bán', 'MST người bán', 'Tiền chưa thuế', 'Tiền thuế', 'Tổng tiền', 'TT hóa đơn', 'Loại hóa đơn', 'TT hạch toán', 'Chứng từ'].join(','),
    ...ds.map(x => [dmy(x.ngay), x.shdon, x.ky, x.nbten, x.nbmst, x.tgtcthue, x.tgtthue, x.tong, HD_TT[x.tthai] || '', HD_LOAI[x.ttxly] || '', x.ht ? 'Đã hạch toán' : 'Chưa hạch toán', x.ht?.so_ct || ''].map(q).join(','))];
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = `hoa-don-dau-vao_${HD.p.tu}_${HD.p.den}.csv`; a.click();
}
