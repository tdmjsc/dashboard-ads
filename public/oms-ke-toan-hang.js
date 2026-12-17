// Kế toán OMS — đợt 2: Mua hàng, Bán hàng, Kho (giao diện theo AMIS Kế toán HKD). API: oms-ke-toan-hang.js.
// Dùng chung biến / hàm của trang oms-ke-toan.html ($, esc, fmt, api, INIT, CN, kyRange, popMenu, openModal, openCt…).
/* global $, esc, fmt, parseTien, dmy, vnTime, toast, api, INIT, CN, MOD, kyRange, kyTen, kyMenu, popMenu, openModal, closeModal, xacNhan, TKS, TKA, tkTen, nvList, formDoiTuong, openCt, MENU, docSo, menuTienIch, TI_BTN */

let HDM = null;                       // danh mục: sp, kho, loai, banTu, dongBo
let HMOD = 'bh', HTAB = 'ban';
let HPER = JSON.parse(localStorage.omsKtHPer || 'null') || { k: 'thangnay' };
let HPAGE = 1, HSIZE = Number(localStorage.omsKtSize) || 20, HTOTAL = 0, HROWS = [], HSEL = 0, HLOAI = '', HOMS = '';
let HF = null;                        // form đang mở: { hd, dong, view, dirty }
const fmtSl = n => Number(n || 0).toLocaleString('vi-VN', { maximumFractionDigits: 3 });
const parseSl = v => { const t = String(v ?? '').trim().replace(/\s/g, ''); const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : /^-?\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t); return isFinite(n) ? n : 0; };
const HL = () => Object.fromEntries((HDM?.loai || []).map(l => [l.ma, l]));
const khoTen = id => HDM?.kho.find(k => k.id === Number(id))?.ten_kho || '';
const spOf = id => HDM?.sp.find(p => p.id === Number(id));
const spMa = p => p ? (p.ma_sp || 'SP' + p.id) : '';

const HTABS = {
  mh: [['mua', 'Mua hàng hóa, dịch vụ'], ['mua_nhan', 'Nhận hóa đơn'], ['tra_mua', 'Trả lại hàng mua'], ['hddv', 'Xử lý hóa đơn đầu vào']],
  bh: [['ban', 'Bán hàng hóa dịch vụ'], ['ban_hd', 'Hóa đơn'], ['tra_ban', 'Trả lại hàng bán']],
  kho: [['nk', 'Nhập kho'], ['xk', 'Xuất kho'], ['ck', 'Chuyển kho'], ['kk', 'Kiểm kê'], ['ton', 'Tồn kho']],
};
const HTEN = { mh: 'Mua hàng', bh: 'Bán hàng', kho: 'Kho' };
const TIEUDE = { mua: 'Chứng từ mua hàng', tra_mua: 'Trả lại hàng mua', ban: 'Chứng từ bán hàng', tra_ban: 'Trả lại hàng bán', nk: 'Phiếu nhập kho', xk: 'Phiếu xuất kho', ck: 'Chuyển kho' };
const DT_LBL = { mua: 'nhà cung cấp', tra_mua: 'nhà cung cấp', ban: 'khách hàng', tra_ban: 'khách hàng', nk: 'đối tượng', xk: 'đối tượng', ck: 'đối tượng' };

document.querySelectorAll('#side [data-hmod]').forEach(el => el.onclick = () => setHang(el.dataset.hmod, ''));

async function hangDm(force) {
  if (HDM && !force && HDM.cn === CN) return HDM;
  HDM = { ...(await api('/oms/api/kt/hang/dm?cn=' + CN)), cn: CN };
  return HDM;
}

async function setHang(mod, tab) {
  try { await hangDm(); } catch (e) { return toast(e.message, 1); }
  HMOD = mod; HTAB = tab || (HTABS[mod].some(t => t[0] === localStorage['omsKtHTab_' + mod]) ? localStorage['omsKtHTab_' + mod] : HTABS[mod][0][0]);
  localStorage['omsKtHTab_' + mod] = HTAB;
  MOD = mod; localStorage.omsKtMod = mod; HPAGE = 1; HSEL = 0; HLOAI = ''; HOMS = '';
  document.querySelectorAll('#side [data-mod], #side [data-hmod], #side [data-bc]').forEach(el => el.classList.toggle('on', el.dataset.hmod === mod));
  $('subbar').innerHTML = HTABS[mod].map(([k, t]) => `<span class="st ${k === HTAB ? 'on' : ''}" data-t="${k}">${t}</span>`).join('') + '<div id="balBox"></div>';
  $('subbar').querySelectorAll('.st').forEach(el => el.onclick = () => setHang(HMOD, el.dataset.t));
  document.title = 'OMS — Kế toán — ' + HTEN[mod];
  ['vList', 'vKiemKe', 'vDoiChieu'].forEach(id => $(id).classList.add('hidden'));
  $('vHang').classList.remove('hidden');
  if (HTAB === 'kk') return hKiemKe();
  if (HTAB === 'ton') return hTon();
  if (HTAB === 'hddv') return typeof hddvView === 'function' ? hddvView() : toast('Chưa tải được phần Xử lý hóa đơn đầu vào, tải lại trang', 1);
  hListView();
}

// ====================== DANH SÁCH ======================
function hCols() {
  const v = HTAB;
  const so = r => `<a class="so" href="#" data-open="${r.id}">${esc((v === 'nk' || v === 'xk') && r.so_kho ? r.so_kho : r.so_ct)}</a>`;
  const ttTag = r => `<span class="tag ${r.con_no > 0 ? 'gr' : ''}">${esc(r.tt_thanh_toan)}</span>`;
  const omsTag = r => r.order_id ? ` <span class="tag" title="Lập tự động từ đơn OMS${r.don_tt && r.don_tt !== 'Ship thành công' ? ' — đơn hiện là ' + esc(r.don_tt) : ''}" style="${r.don_tt && r.don_tt !== 'Ship thành công' ? 'border-color:#fca5a5;color:#b91c1c;background:#fef2f2' : ''}">OMS #${r.order_id}</span>` : '';
  if (v === 'mua' || v === 'mua_nhan') return [
    ['Ngày hạch toán', r => dmy(r.ngay_ht)], ['Số chứng từ', so], ['Số hóa đơn', r => esc(r.so_hd)], ['Nhà cung cấp', r => esc(r.dt_ten)],
    ['Tổng tiền thanh toán', r => fmt(r.tong_tt), 'num', 'tong'], ['Giá trị nhập kho', r => r.loai_ct === 'mua_kho' ? fmt(r.tong_hang - r.tong_ck) : '', 'num', 'tongHang'],
    ['TT nhận hóa đơn', r => `<span class="tag ${r.nhan_hd ? '' : 'gr'}">${r.nhan_hd ? 'Đã nhận HĐ' : 'Chưa nhận HĐ'}</span>`], ['TT thanh toán', ttTag], ['Loại chứng từ', r => esc(r.kieu)]];
  if (v === 'ban' || v === 'ban_hd') return [
    ['Ngày hạch toán', r => dmy(r.ngay_ht)], ['Số chứng từ', r => so(r) + omsTag(r)], ['Số hóa đơn', r => esc(r.so_hd)], ['Khách hàng', r => esc(r.dt_ten)],
    ['Tổng tiền thanh toán', r => fmt(r.tong_tt), 'num', 'tong'], ['TT lập hóa đơn', r => `<span class="tag ${r.lap_hd ? '' : 'gr'}">${r.lap_hd ? 'Đã lập' : 'Chưa lập'}</span>`],
    ['TT thanh toán', ttTag], ['TT xuất hàng', r => r.so_kho ? `<span class="tag">Đã xuất · ${esc(r.so_kho)}</span>` : '']];
  if (v === 'tra_mua' || v === 'tra_ban') return [
    ['Ngày hạch toán', r => dmy(r.ngay_ht)], ['Số chứng từ', so], ['Số hóa đơn', r => esc(r.so_hd)], [v === 'tra_ban' ? 'Khách hàng' : 'Nhà cung cấp', r => esc(r.dt_ten)],
    ['Tổng tiền', r => fmt(r.tong_tt), 'num', 'tong'], ['Diễn giải', r => esc(r.dien_giai)]];
  if (v === 'ck') return [['Ngày hạch toán', r => dmy(r.ngay_ht)], ['Số chứng từ', so], ['Diễn giải', r => esc(r.dien_giai)], ['Tổng tiền', r => fmt(r.gia_von), 'num', 'tongGv'],
    ['Kho xuất → Kho nhập', r => `${esc(r.ten_kho || '')} → ${esc(r.ten_kho_den || '')}`], ['Người vận chuyển', r => esc(r.nguoi)]];
  // nk / xk
  const gt = r => r.nhom === 'mua' || r.nhom === 'nk' ? r.tong_hang - r.tong_ck : r.gia_von;
  return [['Ngày hạch toán', r => dmy(r.ngay_ht)], ['Số chứng từ', r => so(r) + omsTag(r)], ['Diễn giải', r => esc(r.dien_giai)], ['Tổng tiền', r => fmt(gt(r)), 'num'],
    [v === 'nk' ? 'Người giao' : 'Người nhận', r => esc(r.nguoi || r.dt_ten)], ['Loại chứng từ', r => esc(r.nhom === 'ban' ? 'Xuất kho bán hàng' : r.nhom === 'tra_ban' ? 'Nhập kho hàng bán trả lại' : r.nhom === 'tra_mua' ? 'Xuất kho trả lại hàng mua' : r.kieu)]];
}
function hListView() {
  const addTxt = { mua: 'Thêm chứng từ mua hàng', mua_nhan: 'Thêm chứng từ mua hàng', tra_mua: 'Thêm trả lại hàng mua', ban: 'Thêm chứng từ bán hàng', ban_hd: 'Thêm chứng từ bán hàng',
    tra_ban: 'Thêm trả lại hàng bán', nk: 'Thêm nhập kho', xk: 'Thêm xuất kho', ck: 'Thêm chuyển kho' }[HTAB];
  const extra = HMOD === 'bh' ? `<button class="wbtn" id="hMeInv" title="Lấy hóa đơn đã phát hành trên meInvoice để lập chứng từ bán hàng">Lấy hóa đơn từ meInvoice</button>`
    : HMOD === 'kho' ? `<button class="wbtn" id="hTinhGia" title="Tính lại giá xuất kho theo bình quân tức thời">Tính giá xuất kho</button>` : '';
  $('vHang').innerHTML = `<div class="card" style="flex:1 1 60%;min-height:160px;display:flex;flex-direction:column">
      <div class="tb"><div class="search"><input id="hQ" placeholder="Nhập từ khóa tìm kiếm"></div><span class="per" id="hPer"></span>
        ${HMOD === 'bh' ? `<select id="hOmsLoc" style="width:150px"><option value="">Mọi chứng từ</option><option value="1">Lập từ đơn OMS</option><option value="0">Lập tay</option><option value="sp">Chưa ghép mã hàng</option></select>` : ''}
        <span class="sp"></span><button class="ib" id="hReload" title="Lấy lại dữ liệu">⟳</button><button class="ib" id="hXuat" title="Xuất khẩu Excel (CSV)">⇩</button>
        <button class="ib" id="hLoc" title="Lọc theo loại chứng từ">⏷</button>${extra}
        <span class="split"><button class="gbtn" id="hAdd">${addTxt}</button><button class="gbtn dd" id="hAddDd">▾</button></span></div>
      <div class="tblWrap"><table class="g" id="hTbl"><thead></thead><tbody></tbody><tfoot></tfoot></table></div>
      <div class="pager"><span>Tổng số: <b id="hPgTong">0</b></span><span class="sp"></span>Số dòng/trang
        <select id="hPgSize"><option>20</option><option>50</option><option>100</option><option>200</option></select><span id="hPgInfo"></span>
        <button id="hPgFirst">«</button><button id="hPgPrev">‹</button><button id="hPgNext">›</button><button id="hPgLast">»</button></div>
    </div>
    <div class="card" style="flex:0 0 ${Number(localStorage.omsKtDetH) || 210}px;display:flex;flex-direction:column;min-height:80px">
      <div class="dtabs" id="hDetTabs"></div>
      <div class="tblWrap"><table class="g" id="hDet"><thead></thead><tbody></tbody><tfoot></tfoot></table></div></div>`;
  const cols = hCols();
  $('hTbl').tHead.innerHTML = `<tr>${cols.map(c => `<th class="${c[2] || ''}">${c[0]}</th>`).join('')}<th class="act">Chức năng</th></tr>`;
  $('hPer').onclick = e => { e.stopPropagation(); kyMenu($('hPer'), HPER, p => { HPER = p; localStorage.omsKtHPer = JSON.stringify(p); HPAGE = 1; hLoad(); }); };
  let t = null; $('hQ').oninput = () => { clearTimeout(t); t = setTimeout(() => { HPAGE = 1; hLoad(); }, 350); };
  $('hReload').onclick = () => hLoad();
  if ($('hOmsLoc')) $('hOmsLoc').onchange = () => { HOMS = $('hOmsLoc').value; HPAGE = 1; hLoad(); };
  $('hLoc').onclick = e => { e.stopPropagation(); popMenu($('hLoc'), [{ t: (HLOAI ? '' : '✓ ') + 'Mọi loại chứng từ', f: () => { HLOAI = ''; hLoad(); } },
    ...HDM.loai.filter(l => hNhomCuaTab().includes(l.nhom)).map(l => ({ t: (HLOAI === l.ma ? '✓ ' : '') + l.ten, f: () => { HLOAI = l.ma; HPAGE = 1; hLoad(); } }))]); };
  $('hPgSize').value = HSIZE; $('hPgSize').onchange = () => { HSIZE = Number($('hPgSize').value); HPAGE = 1; hLoad(); };
  $('hPgFirst').onclick = () => { HPAGE = 1; hLoad(); }; $('hPgPrev').onclick = () => { HPAGE--; hLoad(); };
  $('hPgNext').onclick = () => { HPAGE++; hLoad(); }; $('hPgLast').onclick = () => { HPAGE = Math.max(1, Math.ceil(HTOTAL / HSIZE)); hLoad(); };
  const loaiMoi = { mua: 'mua_kho', mua_nhan: 'mua_kho', tra_mua: 'tra_mua', ban: 'ban_1', ban_hd: 'ban_1', tra_ban: 'tra_ban', nk: 'nk_3', xk: 'xk_3', ck: 'ck_1' }[HTAB];
  $('hAdd').onclick = () => hOpen({ loai_ct: loaiMoi });
  $('hAddDd').onclick = e => { e.stopPropagation(); popMenu($('hAddDd'), [
    ...HDM.loai.filter(l => hNhomCuaTab().includes(l.nhom) && !(HTAB === 'nk' && l.nhom !== 'nk') && !(HTAB === 'xk' && l.nhom !== 'xk')).map(l => ({ t: l.ten, f: () => hOpen({ loai_ct: l.ma }) })),
    ...(HMOD === 'mh' ? ['-', { t: 'Trả tiền nhà cung cấp theo hóa đơn', f: () => openCt({ loai_ct: 'tm_chi_hd' }) }] : []),
    ...(HMOD === 'bh' ? ['-', { t: 'Thu tiền khách hàng theo hóa đơn', f: () => openCt({ loai_ct: 'tm_thu_hd' }) }] : [])]); };
  if ($('hMeInv')) $('hMeInv').onclick = () => miMo();
  if ($('hTinhGia')) $('hTinhGia').onclick = async () => { try { const r = await api('/oms/api/kt/hang/tinh-gia', { cn: CN }); toast(`Đã tính giá xuất kho (${r.capNhat} dòng thay đổi)`); hLoad(); } catch (e) { toast(e.message, 1); } };
  $('hXuat').onclick = hXuatCsv;
  $('hTbl').tBodies[0].onclick = e => {
    const o = e.target.closest('[data-open]'); if (o) { e.preventDefault(); return hOpen({ id: Number(o.dataset.open) }, true); }
    const m = e.target.closest('[data-menu]'); if (m) { e.stopPropagation(); return hRowMenu(m, Number(m.dataset.menu)); }
    const a = e.target.closest('[data-tt]'); if (a) { e.preventDefault(); return hThuTra(HROWS.find(r => r.id === Number(a.dataset.tt))); }
    const n = e.target.closest('[data-nhan]'); if (n) { e.preventDefault(); return hNhanHd(HROWS.find(r => r.id === Number(n.dataset.nhan))); }
    const tr = e.target.closest('tr[data-id]'); if (tr) { HSEL = Number(tr.dataset.id); hMark(); hLoadDet(); }
  };
  $('hTbl').tBodies[0].ondblclick = e => { const tr = e.target.closest('tr[data-id]'); if (tr) hOpen({ id: Number(tr.dataset.id) }, true); };
  hLoad();
}
const hNhomCuaTab = () => ({ mua: ['mua'], mua_nhan: ['mua'], tra_mua: ['tra_mua'], ban: ['ban'], ban_hd: ['ban'], tra_ban: ['tra_ban'], nk: ['nk', 'mua', 'tra_ban'], xk: ['xk', 'ban', 'tra_mua'], ck: ['ck'] })[HTAB] || [];
function hQs(extra = {}) {
  const [since, until] = kyRange(HPER);
  return new URLSearchParams({ cn: CN, view: HTAB, since, until, q: $('hQ')?.value.trim() || '', loai: HLOAI, oms: HOMS === 'sp' ? '' : HOMS, chuaSp: HOMS === 'sp' ? '1' : '', page: HPAGE, size: HSIZE, ...extra }).toString();
}
let hSeq = 0;
async function hLoad() {
  $('hPer').textContent = kyTen(HPER) + (HLOAI ? ' · ' + (HL()[HLOAI]?.ten || '') : '');
  $('hLoc').style.color = HLOAI ? 'var(--g)' : '';
  const cols = hCols(), seq = ++hSeq, n = cols.length + 1;
  $('hTbl').tBodies[0].innerHTML = `<tr><td colspan="${n}" class="empty">Đang tải…</td></tr>`;
  try {
    const r = await api('/oms/api/kt/hang?' + hQs());
    if (seq !== hSeq) return;
    HROWS = r.rows; HTOTAL = r.total;
    const pages = Math.max(1, Math.ceil(HTOTAL / HSIZE));
    if (HPAGE > pages) { HPAGE = pages; return hLoad(); }
    $('hTbl').tBodies[0].innerHTML = HROWS.map(x => `<tr data-id="${x.id}">${cols.map(c => `<td class="${c[2] || ''}">${c[1](x)}</td>`).join('')}<td class="act">${hRowAct(x)}<button data-menu="${x.id}" title="Chức năng khác">▾</button></td></tr>`).join('')
      || `<tr><td colspan="${n}" class="empty">Không có dữ liệu</td></tr>`;
    $('hTbl').tFoot.innerHTML = `<tr>${cols.map((c, i) => `<td class="${c[2] || ''}">${i === 0 ? 'Tổng' : c[3] ? fmt(r[c[3]]) : ''}</td>`).join('')}<td></td></tr>`;
    $('hPgTong').textContent = fmt(HTOTAL);
    const a = HTOTAL ? (HPAGE - 1) * HSIZE + 1 : 0;
    $('hPgInfo').textContent = `${a} - ${Math.min(HTOTAL, HPAGE * HSIZE)}`;
    $('hPgFirst').disabled = $('hPgPrev').disabled = HPAGE <= 1; $('hPgNext').disabled = $('hPgLast').disabled = HPAGE >= pages;
    if (!HROWS.some(x => x.id === HSEL)) HSEL = HROWS[0]?.id || 0;
    hMark(); hLoadDet();
  } catch (e) { if (seq === hSeq) $('hTbl').tBodies[0].innerHTML = `<tr><td colspan="${n}" class="empty err">${esc(e.message)}</td></tr>`; }
}
function hRowAct(r) {
  if (r.nhom === 'mua' && HTAB === 'mua_nhan') return `<a href="#" data-nhan="${r.id}">Nhận HĐ</a>`;
  if ((r.nhom === 'ban' || r.nhom === 'mua') && r.con_no > 0 && HMOD !== 'kho') return `<a href="#" data-tt="${r.id}">${r.nhom === 'ban' ? 'Thu tiền' : 'Trả tiền'}</a>`;
  return `<a href="#" data-open="${r.id}">Xem</a>`;
}
const hMark = () => document.querySelectorAll('#hTbl tbody tr[data-id]').forEach(tr => tr.classList.toggle('sel', Number(tr.dataset.id) === HSEL));
function hRowMenu(anchor, id) {
  const r = HROWS.find(x => x.id === id) || {};
  popMenu(anchor, [{ t: 'Xem', f: () => hOpen({ id }, true) }, { t: 'Sửa', f: () => hOpen({ id }) }, { t: 'Nhân bản', f: () => hOpen({ id, nhanBan: true }) },
    ...((r.nhom === 'ban' || r.nhom === 'mua') && r.con_no > 0 ? [{ t: r.nhom === 'ban' ? 'Thu tiền' : 'Trả tiền', f: () => hThuTra(r) }] : []),
    ...(r.nhom === 'mua' && !r.nhan_hd ? [{ t: 'Nhận hóa đơn', f: () => hNhanHd(r) }] : []),
    ...(r.nhom === 'ban' ? [{ t: 'Lập trả lại hàng bán', f: () => hTraLai(r) }] : r.nhom === 'mua' ? [{ t: 'Lập trả lại hàng mua', f: () => hTraLai(r) }] : []),
    { t: 'In', f: () => hIn(id) }, { t: 'Lịch sử', f: () => hLichSu(id) }, '-', { t: 'Xóa', f: () => hXoa(id) }]);
}
let hDetTab = 'hang';
async function hLoadDet() {
  const nhoms = hNhomCuaTab();
  const tabs = [['hang', 'Hàng tiền'], ...(nhoms.some(n => ['ban', 'xk', 'ck', 'tra_ban'].includes(n)) ? [['gv', 'Giá vốn']] : []), ...(nhoms.some(n => n === 'ban' || n === 'mua') ? [['tt', 'Thanh toán']] : [])];
  if (!tabs.some(t => t[0] === hDetTab)) hDetTab = 'hang';
  $('hDetTabs').innerHTML = tabs.map(([k, t]) => `<span data-dt="${k}" style="cursor:pointer;${k === hDetTab ? '' : 'border-color:transparent;color:#374151;font-weight:400'}">${t}</span>`).join('');
  $('hDetTabs').onclick = e => { const s = e.target.closest('[data-dt]'); if (s) { hDetTab = s.dataset.dt; hLoadDet(); } };
  const T = $('hDet');
  if (!HSEL) { T.tHead.innerHTML = ''; T.tBodies[0].innerHTML = '<tr><td class="empty">Chọn 1 chứng từ để xem chi tiết</td></tr>'; T.tFoot.innerHTML = ''; return; }
  const id = HSEL;
  try {
    const r = await api('/oms/api/kt/hang/' + id);
    if (id !== HSEL) return;
    const h = r.hd;
    if (hDetTab === 'tt') {
      T.tHead.innerHTML = '<tr><th>Ngày</th><th>Số chứng từ</th><th>Loại</th><th class="num">Số tiền</th></tr>';
      const ds = [...r.thanhToan.map(x => [x.ngay_ht, x.so_ct, x.loai_ct.startsWith('tm') ? 'Tiền mặt' : 'Tiền gửi', x.so_tien]), ...r.traLai.map(x => [x.ngay_ht, x.so_ct, 'Trả lại hàng', x.tong_tt])];
      T.tBodies[0].innerHTML = ds.map(x => `<tr><td>${dmy(x[0])}</td><td class="so">${esc(x[1])}</td><td>${x[2]}</td><td class="num">${fmt(x[3])}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Chưa có thanh toán</td></tr>';
      T.tFoot.innerHTML = `<tr><td colspan="3">Tổng ${fmt(h.tong_tt)} · đã thanh toán / trả lại ${fmt(h.da_tt + h.tra)} · còn ${h.nhom === 'ban' ? 'phải thu' : 'phải trả'}</td><td class="num">${fmt(h.con_no)}</td></tr>`;
      return;
    }
    if (hDetTab === 'gv') {
      T.tHead.innerHTML = '<tr><th>#</th><th>Mã hàng</th><th>Tên hàng</th><th>Kho</th><th class="num">Số lượng</th><th class="num">Đơn giá vốn</th><th class="num">Tiền vốn</th></tr>';
      const ds = r.dong.filter(d => d.product_id);
      T.tBodies[0].innerHTML = ds.map((d, i) => `<tr><td>${i + 1}</td><td>${esc(d.ma_hang)}</td><td>${esc(d.ten_hang)}</td><td>${esc(d.ten_kho || '')}</td><td class="num">${fmtSl(d.so_luong)}</td><td class="num">${fmt(d.so_luong ? Math.round(d.gia_von / d.so_luong) : 0)}</td><td class="num">${fmt(d.gia_von)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Không có hàng qua kho</td></tr>';
      T.tFoot.innerHTML = `<tr><td colspan="4">Tổng</td><td class="num">${fmtSl(ds.reduce((a, d) => a + d.so_luong, 0))}</td><td></td><td class="num">${fmt(h.gia_von)}</td></tr>`;
      return;
    }
    const thue = ['mua', 'ban', 'tra_mua', 'tra_ban'].includes(h.nhom), kho = HL()[h.loai_ct]?.kho;
    T.tHead.innerHTML = `<tr><th>#</th><th>Mã hàng</th><th>Tên hàng</th>${kho && kho !== 'ck' ? '<th>Kho</th>' : ''}<th>ĐVT</th><th class="num">Số lượng</th><th class="num">Đơn giá</th><th class="num">Thành tiền</th>${thue ? '<th class="num">Tiền chiết khấu</th><th class="num">% Thuế</th><th class="num">Tiền thuế</th>' : ''}</tr>`;
    T.tBodies[0].innerHTML = r.dong.map((d, i) => `<tr><td>${i + 1}</td><td>${esc(d.ma_hang)}${d.product_id || !kho || d.ten_hang === 'Phí vận chuyển' ? '' : ' <span class="tag gr" title="Dòng chưa có mã hàng nên không nhập / xuất kho">chưa ghép mã</span>'}</td><td>${esc(d.ten_hang)}</td>${kho && kho !== 'ck' ? `<td>${esc(d.ten_kho || '')}</td>` : ''}<td>${esc(d.dvt)}</td>
      <td class="num">${fmtSl(d.so_luong)}</td><td class="num">${fmt(d.don_gia)}</td><td class="num">${fmt(d.thanh_tien)}</td>${thue ? `<td class="num">${fmt(d.ck_tien)}</td><td class="num">${d.thue === '' ? 'KCT' : d.thue + '%'}</td><td class="num">${fmt(d.tien_thue)}</td>` : ''}</tr>`).join('');
    T.tFoot.innerHTML = `<tr><td colspan="${kho && kho !== 'ck' ? 5 : 4}">Tổng</td><td class="num">${fmtSl(r.dong.reduce((a, d) => a + d.so_luong, 0))}</td><td></td><td class="num">${fmt(h.tong_hang)}</td>${thue ? `<td class="num">${fmt(h.tong_ck)}</td><td></td><td class="num">${fmt(h.tong_thue)}</td>` : ''}</tr>`;
  } catch (e) { T.tBodies[0].innerHTML = `<tr><td class="empty err">${esc(e.message)}</td></tr>`; }
}
function hangSauLuuCt() { if (HTAB === 'kk') hKiemKe(); else if (HTAB === 'ton') hTon(); else if (HTAB === 'hddv') { if (typeof hdTai === 'function') hdTai(); } else hLoad(); }
function hThuTra(r) {
  if (!r) return;
  openCt({ loai_ct: r.nhom === 'ban' ? 'tm_thu_hd' : 'tm_chi_hd', hd: r });
}
function hNhanHd(r) {
  if (!r) return;
  openModal(`Nhận hóa đơn — ${r.so_ct}`, `<div class="row2"><div><label>Số hóa đơn</label><input id="nhSo" value="${esc(r.so_hd || '')}"></div><div><label>Ký hiệu hóa đơn</label><input id="nhKh" value="${esc(r.ky_hieu_hd || '')}"></div></div>
    <div class="row2"><div><label>Ngày hóa đơn</label><input type="date" id="nhNg" value="${r.ngay_hd || r.ngay_ct || ''}"></div><div></div></div>`,
    [['Cất', async () => { try { await api(`/oms/api/kt/hang/${r.id}/nhan-hd`, { so_hd: $('nhSo').value, ky_hieu_hd: $('nhKh').value, ngay_hd: $('nhNg').value }); closeModal(); toast('Đã nhận hóa đơn'); hLoad(); } catch (e) { toast(e.message, 1); } }]], '520px');
}
async function hTraLai(r) {
  try {
    const g = await api('/oms/api/kt/hang/' + r.id);
    const tra = r.nhom === 'ban' ? 'tra_ban' : 'tra_mua';
    hOpen({ loai_ct: tra, from: { ...g.hd, id: 0, loai_ct: tra, nhom: tra, so_ct: '', so_kho: '', hd_lq_id: r.id, lq_so_ct: r.so_ct, tt_tt: 'chua', ngay_ht: INIT.homNay, ngay_ct: INIT.homNay,
      dien_giai: `Hàng ${r.nhom === 'ban' ? 'bán' : 'mua'} trả lại theo ${r.so_ct}`, order_id: null }, dong: g.dong.filter(d => d.product_id || r.nhom === 'mua') });
  } catch (e) { toast(e.message, 1); }
}
function hXoa(id, tuForm) {
  xacNhan('Bạn có chắc muốn xóa chứng từ này? Tồn kho, giá vốn và công nợ sẽ tính lại.', async () => {
    try { await api(`/oms/api/kt/hang/${id}/xoa`, {}); toast('Đã xóa'); if (tuForm) { HF.dirty = false; hDong(); } if (HSEL === id) HSEL = 0; hLoad(); }
    catch (e) { toast(e.message, 1); }
  }, 'Xóa');
}
async function hLichSu(id) {
  try {
    const r = await api('/oms/api/kt/hang/' + id);
    openModal(`Lịch sử ${r.hd.so_ct}`, r.lichSu.length ? `<table class="g"><thead><tr><th>Thời gian</th><th>Người</th><th>Thao tác</th><th>Chi tiết</th></tr></thead><tbody>${r.lichSu.map(x => `<tr><td style="white-space:nowrap">${vnTime(x.at)}</td><td>${esc(x.nguoi)}</td><td>${esc(x.hanh_dong)}</td><td style="white-space:pre-wrap">${esc(x.chi_tiet)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Chưa có lịch sử</div>', [], '760px');
  } catch (e) { toast(e.message, 1); }
}
async function hXuatCsv() {
  try {
    const r = await api('/oms/api/kt/hang?' + hQs({ page: 1, size: 5000 }));
    const cols = [['Ngày hạch toán', x => dmy(x.ngay_ht)], ['Số chứng từ', x => x.so_ct], ['Số phiếu kho', x => x.so_kho || ''], ['Số hóa đơn', x => x.so_hd], ['Đối tượng', x => x.dt_ten],
      ['Diễn giải', x => x.dien_giai], ['Tiền hàng', x => x.tong_hang], ['Chiết khấu', x => x.tong_ck], ['Thuế', x => x.tong_thue], ['Tổng tiền thanh toán', x => x.tong_tt], ['Giá vốn', x => x.gia_von],
      ['Đã thanh toán', x => x.da_tt], ['Trả lại', x => x.tra], ['Còn nợ', x => x.con_no], ['TT thanh toán', x => x.tt_thanh_toan], ['Loại chứng từ', x => x.kieu], ['Đơn OMS', x => x.order_id || '']];
    const q = v => { const s = String(v ?? ''); return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const csv = '﻿' + [cols.map(c => c[0]).join(','), ...r.rows.map(x => cols.map(c => q(c[1](x))).join(','))].join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const [tu, den] = kyRange(HPER); a.download = `${HTAB}_${tu || 'all'}_${den || ''}.csv`; a.click();
    if (r.total > r.rows.length) toast(`Chỉ xuất ${r.rows.length}/${r.total} dòng đầu — thu hẹp khoảng ngày để xuất hết`, 1);
  } catch (e) { toast(e.message, 1); }
}

// Chứng từ bán hàng tự lập từ đơn OMS
async function hOmsCauHinh() {
  await hangDm(true).catch(() => {});
  const b = HDM.dongBo, br = INIT.branches.find(x => x.id === CN);
  openModal(`Lấy đơn OMS — ${br?.ten || ''}`, `<div class="hint" style="margin-bottom:10px">Đơn OMS của chi nhánh này chuyển sang <b>Ship thành công</b> được tự lập chứng từ bán hàng (kiêm phiếu xuất kho) mỗi 10 phút:
      ngày hạch toán = ngày xuất HĐ MISA (không có thì ngày đăng vận chuyển / ngày đơn về), khách hàng, hàng (ghép mã hàng theo tên SP như tab Tự trừ tồn), giảm giá = chiết khấu, phí ship = dòng "Phí vận chuyển", số HĐ MISA nếu đã xuất. Tình trạng: chưa thanh toán (thu tiền khi đối soát COD bằng "Thu tiền theo hóa đơn").
      Đơn đã có chứng từ (kể cả đã xoá) không lập lại.</div>
    <div class="row2"><div><label>Lập chứng từ cho đơn từ ngày (để trống = tắt)</label><input type="date" id="omsTu" value="${esc(HDM.banTu || '')}"></div><div></div></div>
    ${b ? `<div class="hint">Lần chạy gần nhất ${vnTime(b.at)}: lập ${b.lap} chứng từ${b.chuaGhepSp ? `, ${b.chuaGhepSp} đơn chưa ghép được mã hàng (không trừ kho — sửa chứng từ để chọn mã hàng)` : ''}${b.capNhatHd ? `, điền số HĐ cho ${b.capNhatHd} chứng từ` : ''}${b.conLai ? ', còn đơn chưa lập (lần sau lập tiếp)' : ''}${b.loi?.length ? `<br><span class="err">Lỗi: ${b.loi.map(esc).join('; ')}</span>` : ''}</div>` : ''}`,
    [['Cất', async () => { try { await api('/oms/api/kt/hang/cau-hinh', { cn: CN, ban_tu: $('omsTu').value }); HDM.banTu = $('omsTu').value; toast('Đã cất'); closeModal(); } catch (e) { toast(e.message, 1); } }],
     ['Cất và chạy ngay', async () => {
       try {
         await api('/oms/api/kt/hang/cau-hinh', { cn: CN, ban_tu: $('omsTu').value });
         const r = await api('/oms/api/kt/hang/dong-bo', { cn: CN });
         closeModal();
         toast(r.tat ? 'Chưa bật (chưa chọn ngày)' : r.dangChay ? 'Đang có lượt khác chạy, thử lại sau ít phút' : `Đã lập ${r.lap} chứng từ${r.chuaGhepSp ? `, ${r.chuaGhepSp} đơn chưa ghép mã hàng` : ''}${r.loi?.length ? ` · ${r.loi.length} lỗi` : ''}`, !!r.loi?.length);
         await hangDm(true); hLoad();
       } catch (e) { toast(e.message, 1); }
     }]], '640px');
}

// ====================== FORM CHỨNG TỪ ======================
function hEnsureFrm() {
  if ($('hfrm')) return;
  const d = document.createElement('div'); d.id = 'hfrm'; d.className = 'hidden';
  d.style.cssText = 'position:fixed;inset:0;background:#eceef1;z-index:80;display:flex;flex-direction:column';
  d.innerHTML = `<div class="fh" style="background:#fff;height:50px;display:flex;align-items:center;gap:10px;padding:0 16px;border-bottom:1px solid var(--line)">
      <span title="Lịch sử" style="cursor:pointer;color:#6b7280" id="hfLs">🕘</span><h2 id="hfTitle" style="margin:0;font-size:20px"></h2><span id="hfTag"></span>
      <button id="hfClose" title="Đóng (Esc)" style="margin-left:auto;border:0;background:none;font-size:22px;color:#6b7280">✕</button></div>
    <div style="flex:1;overflow:auto;padding:12px 14px">
      <div id="hfTop" style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:10px"></div>
      <div class="fgrid"><div class="fl" id="hfFields"></div>
        <div><div class="tongTien"><div class="l">Tổng tiền thanh toán</div><div class="v" id="hfTong">0</div></div><div class="fr" id="hfRight" style="margin-top:14px"></div></div></div>
      <div class="ht"><div class="dtabs"><span>Hàng tiền</span></div>
        <div style="overflow:auto"><table class="g" id="hfLines" style="min-width:900px"><thead></thead><tbody></tbody><tfoot></tfoot></table></div>
        <div class="btns" id="hfLineBtns"><button class="wbtn" id="hfAdd">＋ Thêm dòng</button><button class="wbtn" id="hfClr" style="color:#dc2626">🗑 Xóa hết dòng</button><span class="sp"></span><span class="hint" id="hfSum"></span></div></div>
      <div class="hint" id="hfMeta" style="margin-top:10px"></div></div>
    <div id="hfFoot" style="background:#fff;height:50px;display:flex;align-items:center;gap:8px;padding:0 16px;border-top:1px solid var(--line);justify-content:flex-end"></div>
    <datalist id="hSpList"></datalist>`;
  document.body.appendChild(d);
  document.addEventListener('keydown', e => {
    if ($('hfrm').classList.contains('hidden')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (HF && !HF.view) hLuu(''); }
    if (e.key === 'Escape' && $('modal').classList.contains('hidden') && !MENU && !document.querySelector('#hfrm .ddl:not(.hidden)')) hDong();
  });
}
async function hOpen(opt, view = false) {
  hEnsureFrm();
  try { await hangDm(); } catch (e) { return toast(e.message, 1); }
  let hd, dong = [];
  try {
    if (opt.id) {
      const r = await api('/oms/api/kt/hang/' + opt.id); hd = r.hd; dong = r.dong;
      if (opt.nhanBan) { hd = { ...hd, id: 0, so_ct: '', so_kho: '', order_id: null, meinv_tid: null, ct_tt_id: 0, ngay_ht: INIT.homNay, ngay_ct: INIT.homNay }; view = false; }
    } else if (opt.from) { hd = opt.from; dong = opt.dong; }
    else {
      const l = HL()[opt.loai_ct];
      const khoMd = HDM.kho.filter(k => Number(k.active) !== 0);
      hd = { id: 0, loai_ct: l.ma, nhom: l.nhom, ngay_ht: INIT.homNay, ngay_ct: INIT.homNay, so_ct: '', so_kho: '', tt_tt: 'chua', pt_tt: 'tm', tk_id: 0,
        kho_id: khoMd.length === 1 ? khoMd[0].id : 0, kho_den_id: 0, dien_giai: hDgMacDinh(l), nhan_hd: l.nhom === 'mua' ? 1 : 0, lap_hd: 0, kem_theo: 0 };
      dong = [{}];
    }
  } catch (e) { return toast(e.message, 1); }
  HF = { hd, dong: dong.map(d => ({ ...d })), view, dirty: false };
  if (!hd.id) await hLaySo();
  hRender();
  $('hfrm').classList.remove('hidden');
}
const hDgMacDinh = l => ({ mua: 'Mua hàng', tra_mua: 'Trả lại hàng mua', ban: 'Bán hàng', tra_ban: 'Hàng bán bị trả lại', ck: 'Chuyển kho' })[l.nhom] || (l.nhom === 'nk' ? 'Nhập kho khác' : 'Xuất kho khác');
async function hLaySo() {
  try { const r = await api(`/oms/api/kt/hang/so-moi?cn=${CN}&loai=${HF.hd.loai_ct}`); HF.hd.so_ct = r.so_ct; HF.hd.so_kho = r.so_kho; } catch { HF.hd.so_ct = ''; }
}
function hRender() {
  const h = HF.hd, l = HL()[h.loai_ct], v = HF.view ? 'disabled' : '';
  const ip = (k, val, ex = '') => `<input id="hf_${k}" value="${esc(val ?? '')}" ${v} ${ex}>`;
  const fl = (cls, lb, html) => `<div class="${cls}"><label>${lb}</label>${html}</div>`;
  $('hfTitle').textContent = `${TIEUDE[l.nhom]} ${h.so_ct || ''}`;
  $('hfTag').innerHTML = h.order_id ? `<span class="tag">Lập tự động từ đơn OMS #${h.order_id}${h.don_tt ? ' · ' + esc(h.don_tt) : ''}</span>` : h.meinv_tid && !h.id ? `<span class="tag">Từ hóa đơn meInvoice ${esc(h.ky_hieu_hd)} số ${esc(h.so_hd)} — kiểm tra rồi bấm Cất</span>` : (h.id && l.nhom !== 'ck' && (l.nhom === 'ban' || l.nhom === 'mua') ? `<span class="tag ${h.con_no > 0 ? 'gr' : ''}">${esc(h.tt_thanh_toan || '')}</span>` : '');
  const nhom = HDM.loai.filter(x => x.nhom === l.nhom);
  const khoSel = (k, val) => `<select id="hf_${k}" ${v}><option value="0">— Chọn kho —</option>${HDM.kho.map(w => `<option value="${w.id}" ${w.id === Number(val) ? 'selected' : ''}>${esc(w.ten_kho)}${Number(w.active) === 0 ? ' (ngừng)' : ''}</option>`).join('')}</select>`;
  // Dòng trên cùng: loại chứng từ + thanh toán (như MISA)
  let top = `<select id="hf_loai" style="width:300px" ${v || h.id ? 'disabled' : ''}>${nhom.map(x => `<option value="${x.ma}" ${x.ma === l.ma ? 'selected' : ''}>${esc(x.ten)}</option>`).join('')}</select>`;
  if (l.nhom === 'mua' || l.nhom === 'ban') {
    const tt = l.nhom === 'ban' ? ['Chưa thu tiền', 'Thu tiền ngay'] : ['Chưa thanh toán', 'Thanh toán ngay'];
    top += `<label style="display:flex;gap:4px;align-items:center"><input type="radio" name="hfTt" value="chua" ${h.tt_tt !== 'ngay' ? 'checked' : ''} ${v} style="width:auto;height:auto">${tt[0]}</label>
      <label style="display:flex;gap:4px;align-items:center"><input type="radio" name="hfTt" value="ngay" ${h.tt_tt === 'ngay' ? 'checked' : ''} ${v} style="width:auto;height:auto">${tt[1]}</label>
      ${h.tt_tt === 'ngay' ? `<select id="hf_pt_tt" style="width:140px" ${v}><option value="tm" ${h.pt_tt !== 'nh' ? 'selected' : ''}>Tiền mặt</option><option value="nh" ${h.pt_tt === 'nh' ? 'selected' : ''}>Chuyển khoản</option></select>
        ${h.pt_tt === 'nh' ? `<select id="hf_tk_id" style="width:240px" ${v}><option value="0">— Tài khoản —</option>${TKS().filter(t => t.active || t.id === Number(h.tk_id)).map(t => `<option value="${t.id}" ${t.id === Number(h.tk_id) ? 'selected' : ''}>${esc(tkTen(t))}</option>`).join('')}</select>` : ''}` : ''}
      ${l.nhom === 'mua' ? `<label style="display:flex;gap:4px;align-items:center"><input type="checkbox" id="hf_nhan_hd" ${h.nhan_hd ? 'checked' : ''} ${v} style="width:auto;height:auto">Nhận kèm hóa đơn</label>`
        : `<label style="display:flex;gap:4px;align-items:center"><input type="checkbox" id="hf_lap_hd" ${h.lap_hd ? 'checked' : ''} ${v} style="width:auto;height:auto">Đã lập hóa đơn</label>`}`;
  }
  $('hfTop').innerHTML = top;
  // Các ô
  let f = '';
  const dtLbl = DT_LBL[l.nhom];
  f += fl('c1', 'Mã ' + dtLbl, `<div class="combo">${ip('dt_ma', h.dt_ma, 'autocomplete="off"')}<button type="button" id="hfDtAdd" ${v}>＋</button><button type="button" id="hfDtDd" ${v}>▼</button><div class="ddl hidden" id="hfDtList"></div></div>`)
    + fl(l.nhom === 'mua' || l.nhom === 'ban' ? 'c2' : 'c3', 'Tên ' + dtLbl, ip('dt_ten', h.dt_ten));
  if (l.nhom === 'mua' || l.nhom === 'ban') f += fl('c1', 'Mã số thuế', ip('mst', h.mst));
  f += fl('c1', { mua: 'Người giao hàng', tra_mua: 'Người nhận', ban: 'Người liên hệ', tra_ban: 'Người giao', nk: 'Người giao hàng', xk: 'Người nhận', ck: 'Người vận chuyển' }[l.nhom], ip('nguoi', h.nguoi))
    + fl('c3', 'Địa chỉ', ip('dia_chi', h.dia_chi));
  f += fl('c1', l.nhom === 'ban' ? 'Nhân viên bán hàng' : l.nhom === 'mua' ? 'Nhân viên mua hàng' : 'Nhân viên', `<input id="hf_nv" list="nvList2" value="${esc(h.nv || '')}" ${v}><datalist id="nvList2">${nvList().map(n => `<option value="${esc(n)}">`).join('')}</datalist>`)
    + fl('c3', l.nhom === 'xk' ? 'Lý do xuất' : 'Diễn giải', ip('dien_giai', h.dien_giai));
  if (l.kho === 'ck') f += fl('c2', 'Kho xuất', khoSel('kho_id', h.kho_id)) + fl('c2', 'Kho nhập', khoSel('kho_den_id', h.kho_den_id));
  else if (l.kho) f += fl('c1', 'Kho (mặc định cho dòng mới)', khoSel('kho_id', h.kho_id)) + '<div class="c3"></div>';
  if (['mua', 'ban', 'tra_mua', 'tra_ban'].includes(l.nhom)) f += fl('c1', 'Số hóa đơn', ip('so_hd', h.so_hd)) + fl('c1', 'Ký hiệu hóa đơn', ip('ky_hieu_hd', h.ky_hieu_hd)) + fl('c1', 'Ngày hóa đơn', `<input type="date" id="hf_ngay_hd" value="${h.ngay_hd || ''}" ${v}>`) + '<div class="c1"></div>';
  if ((l.nhom === 'mua' || l.nhom === 'ban') && h.tt_tt !== 'ngay') f += fl('c1', 'Số ngày được nợ', ip('so_ngay_no', h.so_ngay_no || '', 'type="number" min="0"')) + fl('c1', 'Hạn thanh toán', `<input type="date" id="hf_han_tt" value="${h.han_tt || ''}" ${v}>`) + '<div class="c2"></div>';
  if (l.nhom.startsWith('tra_')) f += fl('c2', `Chứng từ ${l.nhom === 'tra_ban' ? 'bán' : 'mua'} hàng gốc`, `<div class="combo"><input id="hf_lq" value="${esc(h.lq_so_ct || '')}" disabled><button type="button" id="hfLqChon" ${v} title="Chọn">▼</button></div>`) + '<div class="c2"></div>';
  f += fl('c1', 'Kèm theo (chứng từ gốc)', ip('kem_theo', h.kem_theo || '', 'type="number" min="0"')) + fl('c3', 'Tham chiếu', ip('tham_chieu', h.tham_chieu, 'placeholder="Mã đơn, số hợp đồng, ghi chú…"'));
  $('hfFields').innerHTML = f;
  $('hfRight').innerHTML = fl('', 'Ngày hạch toán', `<input type="date" id="hf_ngay_ht" value="${h.ngay_ht}" ${v}>`) + fl('', 'Ngày chứng từ', `<input type="date" id="hf_ngay_ct" value="${h.ngay_ct}" ${v}>`)
    + fl('', 'Số chứng từ', ip('so_ct', h.so_ct, 'title="Để trống thì tự sinh số kế tiếp khi Cất"'))
    + (l.khoTienTo ? fl('', l.khoTienTo === 'XK' ? 'Số phiếu xuất' : 'Số phiếu nhập', ip('so_kho', h.so_kho)) : '');
  $('hSpList').innerHTML = HDM.sp.filter(p => Number(p.active) !== 0).map(p => `<option value="${esc(spMa(p))}">${esc(p.ten_sp)}</option>`).join('');
  hRenderLines();
  $('hfLineBtns').classList.toggle('hidden', HF.view);
  $('hfMeta').innerHTML = h.id ? `Lập bởi ${esc(h.nguoi_tao)} lúc ${vnTime(h.tao_at)}${h.sua_at ? ` · Sửa lần cuối ${esc(h.nguoi_sua)} lúc ${vnTime(h.sua_at)}` : ''}${h.id && (l.nhom === 'mua' || l.nhom === 'ban') ? ` · Đã thanh toán / trả lại ${fmt((h.da_tt || 0) + (h.tra || 0))} · còn nợ <b>${fmt(h.con_no || 0)}</b>` : ''}` : '';
  $('hfLs').classList.toggle('hidden', !h.id);
  $('hfFoot').innerHTML = HF.view
    ? `<button class="wbtn" id="hfIn">In</button><button class="wbtn" id="hfXoa" style="color:#dc2626">Xóa</button>${(l.nhom === 'ban' || l.nhom === 'mua') && h.con_no > 0 ? `<button class="wbtn" id="hfTt">${l.nhom === 'ban' ? 'Thu tiền' : 'Trả tiền'}</button>` : ''}<span class="sp"></span>${TI_BTN('hfTi')}<button class="wbtn" id="hfHuy">Đóng</button><button class="gbtn" id="hfSua">Sửa</button>`
    : `<span class="hint" style="margin-right:auto">Ctrl+S = Cất · Esc = Đóng</span>${TI_BTN('hfTi')}<button class="wbtn" id="hfHuy">Hủy</button><button class="obtn" id="hfCat">Cất</button>
       <span class="split"><button class="gbtn" id="hfCat2">Cất và Thêm</button><button class="gbtn dd" id="hfCatDd">▾</button></span>`;
  hBind();
  hTinhTong();
}
function hLineCols() {
  const l = HL()[HF.hd.loai_ct];
  const thue = ['mua', 'ban', 'tra_mua', 'tra_ban'].includes(l.nhom);
  const giaBq = l.gia === 'bq' && !l.nhom.startsWith('tra_') && l.nhom !== 'ban';   // xk / ck: giá do Tính giá xuất kho
  return { l, thue, giaBq, kho: l.kho && l.kho !== 'ck' };
}
function hRenderLines() {
  const { l, thue, giaBq, kho } = hLineCols(), v = HF.view ? 'disabled' : '';
  $('hfLines').tHead.innerHTML = `<tr><th style="width:40px">#</th><th style="width:150px">Mã hàng</th><th>Tên hàng</th>${kho ? '<th style="width:150px">Kho</th>' : ''}<th style="width:70px">ĐVT</th>
    <th class="num" style="width:100px">Số lượng</th>${giaBq ? '<th class="num" style="width:130px">Đơn giá (giá vốn)</th><th class="num" style="width:140px">Thành tiền</th>' : '<th class="num" style="width:130px">Đơn giá</th><th class="num" style="width:140px">Thành tiền</th>'}
    ${thue ? '<th class="num" style="width:70px">% CK</th><th class="num" style="width:120px">Tiền chiết khấu</th><th style="width:80px">% Thuế</th><th class="num" style="width:110px">Tiền thuế</th>' : ''}
    ${l.nhom === 'mua' ? '<th style="width:70px;text-align:center" title="Chi phí không hợp lý">CP KHL</th>' : ''}${l.nhom === 'ban' ? '<th style="width:130px">Nhóm ngành nghề</th>' : ''}<th style="width:36px"></th></tr>`;
  const khoOpt = val => `<option value="0"></option>` + HDM.kho.map(w => `<option value="${w.id}" ${w.id === Number(val) ? 'selected' : ''}>${esc(w.ten_kho)}</option>`).join('');
  $('hfLines').tBodies[0].innerHTML = HF.dong.map((d, i) => `<tr data-i="${i}"><td class="idx">${i + 1}</td>
    <td><input data-k="ma" list="hSpList" value="${esc(d.ma_hang || '')}" ${v} title="Chọn mã hàng trong danh mục Sản phẩm OMS" style="${d.product_id || !d.ten_hang ? '' : 'color:#b45309'}"></td>
    <td><input data-k="ten_hang" value="${esc(d.ten_hang || '')}" ${v}></td>
    ${kho ? `<td><select data-k="kho_id" ${v} style="border:0;border-radius:0;height:32px">${khoOpt(d.kho_id)}</select></td>` : ''}
    <td><input data-k="dvt" value="${esc(d.dvt || '')}" ${v}></td>
    <td><input data-k="so_luong" class="num" value="${d.so_luong ? fmtSl(d.so_luong) : ''}" ${v} inputmode="decimal"></td>
    ${giaBq ? `<td class="num" style="padding:0 8px;color:#6b7280">${d.so_luong && d.gia_von ? fmt(Math.round(d.gia_von / d.so_luong)) : '—'}</td><td class="num" style="padding:0 8px;color:#6b7280">${d.gia_von ? fmt(d.gia_von) : '—'}</td>`
      : `<td><input data-k="don_gia" class="num" value="${d.don_gia ? fmt(d.don_gia) : ''}" ${v} inputmode="numeric"></td><td><input data-k="thanh_tien" class="num" value="${d.thanh_tien ? fmt(d.thanh_tien) : ''}" ${v} inputmode="numeric"></td>`}
    ${thue ? `<td><input data-k="ck_pct" class="num" value="${d.ck_pct || ''}" ${v}></td><td><input data-k="ck_tien" class="num" value="${d.ck_tien ? fmt(d.ck_tien) : ''}" ${v}></td>
      <td><select data-k="thue" ${v} style="border:0;border-radius:0;height:32px">${[['', 'KCT'], ['0', '0%'], ['5', '5%'], ['8', '8%'], ['10', '10%']].map(([k, t]) => `<option value="${k}" ${String(d.thue ?? '') === k ? 'selected' : ''}>${t}</option>`).join('')}</select></td>
      <td class="num" style="padding:0 8px" data-thue>${fmt(hThueDong(d))}</td>` : ''}
    ${l.nhom === 'mua' ? `<td class="cb" style="width:70px"><input type="checkbox" data-k="cp_khl" ${d.cp_khl ? 'checked' : ''} ${v} style="width:auto;height:auto"></td>` : ''}
    ${l.nhom === 'ban' ? `<td><input data-k="nhom_nn" value="${esc(d.nhom_nn || '')}" ${v} list="nnList"></td>` : ''}
    <td class="del">${HF.view ? '' : '<button title="Xóa dòng" data-del>🗑</button>'}</td></tr>`).join('')
    + `<datalist id="nnList"><option value="101 - Phân phối, cung cấp hàng hóa (1% GTGT, 0,5% TNCN)"><option value="102 - Dịch vụ, xây dựng không bao thầu NVL (5% GTGT, 2% TNCN)"><option value="103 - Sản xuất, vận tải, dịch vụ gắn với hàng hóa (3% GTGT, 1,5% TNCN)"><option value="104 - Hoạt động kinh doanh khác (2% GTGT, 1% TNCN)"></datalist>`;
}
const hThueDong = d => d.thue !== '' && d.thue !== undefined && d.thue !== null ? Math.round(((d.thanh_tien || 0) - (d.ck_tien || 0)) * Number(d.thue) / 100) : 0;
function hTinhTong() {
  const { l, thue, giaBq } = hLineCols();
  const hang = HF.dong.reduce((a, d) => a + (giaBq ? d.gia_von || 0 : d.thanh_tien || 0), 0);
  const ck = thue ? HF.dong.reduce((a, d) => a + (d.ck_tien || 0), 0) : 0, tx = thue ? HF.dong.reduce((a, d) => a + hThueDong(d), 0) : 0;
  $('hfTong').textContent = fmt(hang - ck + tx);
  $('hfSum').innerHTML = `Số lượng: <b>${fmtSl(HF.dong.reduce((a, d) => a + (d.so_luong || 0), 0))}</b> · Tiền hàng: <b>${fmt(hang)}</b>${thue ? ` · Chiết khấu: <b>${fmt(ck)}</b> · Thuế: <b>${fmt(tx)}</b>` : ''}${giaBq && !HF.hd.id ? ' · Giá vốn tính khi Cất (bình quân tức thời)' : ''}`;
  document.querySelectorAll('#hfLines [data-thue]').forEach(td => { const d = HF.dong[td.closest('tr').dataset.i]; td.textContent = fmt(hThueDong(d)); });
  return l;
}
function hRead() {
  const h = HF.hd, g = k => $('hf_' + k);
  for (const k of ['dt_ma', 'dt_ten', 'mst', 'nguoi', 'dia_chi', 'nv', 'dien_giai', 'so_hd', 'ky_hieu_hd', 'ngay_hd', 'han_tt', 'tham_chieu', 'ngay_ht', 'ngay_ct', 'so_ct', 'so_kho']) if (g(k)) h[k] = g(k).value.trim();
  for (const k of ['kho_id', 'kho_den_id', 'tk_id', 'so_ngay_no', 'kem_theo']) if (g(k)) h[k] = Number(g(k).value) || 0;
  if (g('pt_tt')) h.pt_tt = g('pt_tt').value;
  if (g('nhan_hd')) h.nhan_hd = g('nhan_hd').checked ? 1 : 0;
  if (g('lap_hd')) h.lap_hd = g('lap_hd').checked ? 1 : 0;
  const r = document.querySelector('[name=hfTt]:checked'); if (r) h.tt_tt = r.value;
}
function hBind() {
  const h = HF.hd;
  $('hfClose').onclick = hDong; $('hfHuy').onclick = hDong; $('hfLs').onclick = () => h.id && hLichSu(h.id);
  $('hfTi').onclick = e => { e.stopPropagation(); menuTienIch($('hfTi'), { id: h.id, dirty: !HF.view && HF.dirty,
    lichSu: () => hLichSu(h.id), nhanBan: () => hOpen({ id: h.id, nhanBan: true }), them: () => hOpen({ loai_ct: h.loai_ct }) }); };
  if (HF.view) {
    $('hfSua').onclick = () => { if (h.order_id && !confirm('Chứng từ lập tự động từ đơn OMS. Sửa ở đây không đổi đơn OMS. Tiếp tục?')) return; HF.view = false; hRender(); };
    $('hfIn').onclick = () => hIn(h.id); $('hfXoa').onclick = () => hXoa(h.id, true);
    if ($('hfTt')) $('hfTt').onclick = () => { hDong(); hThuTra(h); };
    return;
  }
  $('hfTop').onchange = e => {
    hRead(); HF.dirty = true;
    if (e.target.id === 'hf_loai') { const nl = HL()[e.target.value]; const cu = HL()[h.loai_ct]; h.loai_ct = nl.ma; if (!h.dien_giai || h.dien_giai === hDgMacDinh(cu)) h.dien_giai = hDgMacDinh(nl); hLaySo().then(hRender); return; }
    if (e.target.name === 'hfTt' && h.tt_tt === 'ngay' && h.pt_tt === 'nh' && !h.tk_id && TKA().length === 1) h.tk_id = TKA()[0].id;
    if (e.target.id === 'hf_pt_tt' && h.pt_tt === 'nh' && !h.tk_id && TKA().length === 1) h.tk_id = TKA()[0].id;
    hRender();
  };
  $('hfFields').oninput = $('hfRight').oninput = e => { HF.dirty = true; if (e.target.id === 'hf_ngay_ht' && $('hf_ngay_ct').value > e.target.value) $('hf_ngay_ct').value = e.target.value; };
  $('hfFields').onchange = e => {
    if (e.target.id === 'hf_so_ngay_no') { hRead(); const n = Number(e.target.value) || 0; if (n) { const d = new Date(h.ngay_ct + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); $('hf_han_tt').value = d.toISOString().slice(0, 10); } }
    if (e.target.id === 'hf_kho_id' && HL()[h.loai_ct].kho !== 'ck') { const k = Number(e.target.value); HF.dong.forEach(d => { if (!d.kho_id) d.kho_id = k; }); hRenderLines(); }
  };
  const L = $('hfLines');
  L.oninput = e => {
    const tr = e.target.closest('tr[data-i]'); if (!tr) return;
    const d = HF.dong[tr.dataset.i], k = e.target.dataset.k; HF.dirty = true;
    const money = (key) => { const n = parseTien(e.target.value); d[key] = n; const pos = e.target.value.length - e.target.selectionStart; e.target.value = n ? fmt(n) : ''; const p = Math.max(0, e.target.value.length - pos); try { e.target.setSelectionRange(p, p); } catch {} };
    const setTT = () => { d.thanh_tien = Math.round((d.so_luong || 0) * (d.don_gia || 0)); const x = tr.querySelector('[data-k=thanh_tien]'); if (x) x.value = d.thanh_tien ? fmt(d.thanh_tien) : ''; setCk(); };
    const setCk = () => { if (d.ck_pct) { d.ck_tien = Math.round((d.thanh_tien || 0) * d.ck_pct / 100); const x = tr.querySelector('[data-k=ck_tien]'); if (x) x.value = d.ck_tien ? fmt(d.ck_tien) : ''; } };
    if (k === 'so_luong') { d.so_luong = parseSl(e.target.value); setTT(); }
    else if (k === 'don_gia') { money('don_gia'); setTT(); }
    else if (k === 'thanh_tien') { money('thanh_tien'); setCk(); }
    else if (k === 'ck_pct') { d.ck_pct = Number(String(e.target.value).replace(',', '.')) || 0; setCk(); }
    else if (k === 'ck_tien') { money('ck_tien'); d.ck_pct = 0; const x = tr.querySelector('[data-k=ck_pct]'); if (x) x.value = ''; }
    else if (k === 'thue' || k === 'kho_id') d[k] = k === 'kho_id' ? Number(e.target.value) || 0 : e.target.value;
    else if (k === 'cp_khl') d.cp_khl = e.target.checked ? 1 : 0;
    else if (k === 'ma') return;
    else d[k] = e.target.value;
    hTinhTong();
  };
  L.onchange = e => {
    if (e.target.dataset.k !== 'ma') return L.oninput(e);
    const tr = e.target.closest('tr[data-i]'), d = HF.dong[tr.dataset.i], val = e.target.value.trim();
    const p = HDM.sp.find(x => spMa(x).toLowerCase() === val.toLowerCase()) || HDM.sp.find(x => x.ten_sp.toLowerCase() === val.toLowerCase());
    HF.dirty = true;
    if (p) {
      const l = HL()[HF.hd.loai_ct];
      d.product_id = p.id; d.ma_hang = spMa(p); d.ten_hang = p.ten_sp;
      if (!d.don_gia) d.don_gia = ['ban', 'tra_ban'].includes(l.nhom) ? p.gia_ban : p.gia_nhap;
      if (!d.so_luong) d.so_luong = 1;
      d.thanh_tien = Math.round(d.so_luong * (d.don_gia || 0));
      if (l.kho && l.kho !== 'ck' && !d.kho_id) d.kho_id = Number($('hf_kho_id')?.value) || 0;
    } else { d.product_id = 0; d.ma_hang = val; }
    hRenderLines(); hTinhTong();
    L.querySelector(`tr[data-i="${tr.dataset.i}"] [data-k=so_luong]`)?.focus();
  };
  L.onclick = e => { if (e.target.closest('[data-del]')) { HF.dong.splice(Number(e.target.closest('tr').dataset.i), 1); if (!HF.dong.length) HF.dong.push({}); HF.dirty = true; hRenderLines(); hTinhTong(); } };
  L.onkeydown = e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.dataset.k !== 'ma' && Number(e.target.closest('tr')?.dataset.i) === HF.dong.length - 1) { e.preventDefault(); $('hfAdd').click(); } };
  $('hfAdd').onclick = () => { hRead(); HF.dong.push({ kho_id: Number($('hf_kho_id')?.value) || 0 }); HF.dirty = true; hRenderLines(); hTinhTong(); L.querySelector(`tr[data-i="${HF.dong.length - 1}"] [data-k=ma]`)?.focus(); };
  $('hfClr').onclick = () => { HF.dong = [{}]; HF.dirty = true; hRenderLines(); hTinhTong(); };
  $('hfCat').onclick = () => hLuu('');
  $('hfCat2').onclick = () => hLuu('them');
  $('hfCatDd').onclick = e => { e.stopPropagation(); popMenu($('hfCatDd'), [{ t: 'Cất và Thêm', f: () => hLuu('them') }, { t: 'Cất và In', f: () => hLuu('in') }, { t: 'Cất và Đóng', f: () => hLuu('dong') }]); };
  if ($('hfLqChon')) $('hfLqChon').onclick = hChonGoc;
  hBindDt();
}
// Ô đối tượng (khách hàng / NCC): tìm trong danh mục Đối tượng
function hBindDt() {
  const ip = $('hf_dt_ma'), list = $('hfDtList'); if (!ip) return;
  let rows = [], on = 0, tm = null;
  const L = { kh: 'Khách hàng', ncc: 'Nhà cung cấp', nv: 'Nhân viên', khac: 'Khác' };
  const draw = () => {
    list.innerHTML = rows.length ? `<table><thead><tr><th>Mã</th><th>Tên</th><th>Loại</th><th>MST</th><th>Địa chỉ</th></tr></thead><tbody>${rows.map((r, i) => `<tr data-i="${i}" class="${i === on ? 'on' : ''}"><td>${esc(r.ma)}</td><td>${esc(r.ten)}</td><td>${L[r.loai] || ''}</td><td>${esc(r.mst)}</td><td>${esc(r.dia_chi)}</td></tr>`).join('')}</tbody></table>`
      : '<div style="padding:8px 10px" class="hint">Không có đối tượng phù hợp. Bấm ＋ để thêm.</div>';
    list.style.width = '700px'; list.classList.remove('hidden');
  };
  const tim = async (q, all) => { try { rows = (await api('/oms/api/kt/dt?q=' + encodeURIComponent(q) + (all ? '&limit=200' : ''))).rows; } catch { rows = []; } on = 0; draw(); };
  const chon = r => { hRead(); const h = HF.hd; h.dt_ma = r.ma; h.dt_ten = r.ten; h.dia_chi = r.dia_chi || h.dia_chi; h.mst = r.mst || h.mst; list.classList.add('hidden'); HF.dirty = true; hRender(); };
  ip.oninput = () => { clearTimeout(tm); tm = setTimeout(() => tim(ip.value.trim()), 200); };
  ip.onkeydown = e => {
    if (list.classList.contains('hidden')) return;
    if (e.key === 'ArrowDown') { on = Math.min(rows.length - 1, on + 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { on = Math.max(0, on - 1); draw(); e.preventDefault(); }
    else if (e.key === 'Enter' && rows[on]) { chon(rows[on]); e.preventDefault(); }
    else if (e.key === 'Escape') { list.classList.add('hidden'); e.stopPropagation(); }
  };
  ip.onblur = () => setTimeout(() => list.classList.add('hidden'), 180);
  list.onmousedown = e => { const tr = e.target.closest('tr[data-i]'); if (tr) chon(rows[tr.dataset.i]); };
  $('hfDtDd').onclick = () => { ip.focus(); tim('', true); };
  const nhom = HL()[HF.hd.loai_ct].nhom;
  $('hfDtAdd').onclick = () => formDoiTuong({ ma: ip.value.trim(), loai: ['ban', 'tra_ban'].includes(nhom) ? 'kh' : ['mua', 'tra_mua'].includes(nhom) ? 'ncc' : 'khac' }, r => chon(r));
}
async function hChonGoc() {
  const nhom = HL()[HF.hd.loai_ct].nhom, loai = nhom === 'tra_ban' ? 'ban' : 'mua';
  openModal(`Chọn chứng từ ${loai === 'ban' ? 'bán' : 'mua'} hàng gốc`, `<div class="search" style="width:320px;margin-bottom:8px"><input id="cgQ" placeholder="Số CT, đối tượng, số HĐ" value="${esc(HF.hd.dt_ten || '')}"></div>
    <div style="max-height:55vh;overflow:auto"><table class="g" id="cgTbl"><thead><tr><th>Ngày</th><th>Số CT</th><th>Số HĐ</th><th>Đối tượng</th><th class="num">Tổng tiền</th><th class="num">Còn nợ</th></tr></thead><tbody></tbody></table></div>`, [], '860px');
  let rows = [], tm = null;
  const ve = async () => { try { rows = (await api(`/oms/api/kt/hang/cong-no?cn=${CN}&loai=${loai}&tat_ca=1&q=${encodeURIComponent($('cgQ').value.trim())}`)).rows; } catch { rows = []; }
    $('cgTbl').tBodies[0].innerHTML = rows.slice(-300).reverse().map(r => `<tr data-id="${r.id}" style="cursor:pointer"><td>${dmy(r.ngay_ht)}</td><td class="so">${esc(r.so_ct)}</td><td>${esc(r.so_hd)}</td><td>${esc(r.dt_ten)}</td><td class="num">${fmt(r.tong_tt)}</td><td class="num">${fmt(r.con_no)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Không có</td></tr>'; };
  $('cgQ').oninput = () => { clearTimeout(tm); tm = setTimeout(ve, 300); };
  $('cgTbl').onclick = async e => {
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    const g = await api('/oms/api/kt/hang/' + tr.dataset.id).catch(err => { toast(err.message, 1); return null; }); if (!g) return;
    hRead(); closeModal();
    Object.assign(HF.hd, { hd_lq_id: g.hd.id, lq_so_ct: g.hd.so_ct, dt_ma: g.hd.dt_ma, dt_ten: g.hd.dt_ten, dia_chi: g.hd.dia_chi, mst: g.hd.mst });
    if (!HF.dong.some(d => d.product_id || d.ten_hang)) HF.dong = g.dong.filter(d => d.product_id || loai === 'mua').map(d => ({ ...d, id: undefined }));
    HF.dirty = true; hRender();
  };
  ve();
}
function hDong() {
  if (HF && !HF.view && HF.dirty) return xacNhan('Dữ liệu đã bị thay đổi. Bạn có muốn đóng mà không cất?', () => { HF.dirty = false; hDong(); }, 'Đóng, không cất');
  $('hfrm')?.classList.add('hidden'); HF = null;
}
async function hLuu(sau) {
  hRead();
  const h = HF.hd;
  const body = { ...h, cn: CN, dong: HF.dong.filter(d => d.product_id || d.ten_hang || d.so_luong || d.thanh_tien) };
  try {
    const r = await api('/oms/api/kt/hang', body);
    toast(`Đã cất ${TIEUDE[h.nhom || HL()[h.loai_ct].nhom].toLowerCase()} ${r.so_ct}`);
    HF.dirty = false; HSEL = r.id;
    if (h.meinv_tid && typeof miSauLuu === 'function') miSauLuu(h.meinv_tid, r);
    if (HTAB !== 'kk' && HTAB !== 'ton' && $('hTbl')) hLoad();
    if (HTAB === 'hddv' && typeof hdTai === 'function') hdTai();
    if (sau === 'them') return hOpen({ loai_ct: h.loai_ct });
    if (sau === 'in') hIn(r.id);
    if (sau === 'dong' || sau === 'in') return hDong();
    await hOpen({ id: r.id }, true);
  } catch (e) { toast(e.message, 1); }
}
async function hIn(id) {
  let r; try { r = await api('/oms/api/kt/hang/' + id); } catch (e) { return toast(e.message, 1); }
  const h = r.hd, l = HL()[h.loai_ct], br = INIT.branches.find(b => b.id === Number(h.chi_nhanh_id)) || {};
  const kho = l.kho === 1 || l.nhom === 'tra_ban' ? 'PHIẾU NHẬP KHO' : l.nhom === 'ck' ? 'PHIẾU XUẤT KHO KIÊM VẬN CHUYỂN NỘI BỘ' : l.kho === -1 ? 'PHIẾU XUẤT KHO' : '';
  const ten = l.nhom === 'ban' ? 'CHỨNG TỪ BÁN HÀNG' : l.nhom === 'mua' ? (l.kho ? 'PHIẾU NHẬP KHO' : 'CHỨNG TỪ MUA HÀNG') : kho;
  const mau = ten === 'PHIẾU NHẬP KHO' ? 'Mẫu số 01-VT' : ten === 'PHIẾU XUẤT KHO' ? 'Mẫu số 02-VT' : '';
  const giaVon = l.gia === 'bq' && ['xk', 'ck'].includes(l.nhom);
  const d = h.ngay_ct;
  const w = open('', '_blank'); if (!w) return toast('Trình duyệt chặn cửa sổ in — cho phép popup', 1);
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${ten} ${esc(h.so_ct)}</title><style>
    body{font:14px 'Times New Roman',serif;margin:24px 36px;color:#000} .hd{display:flex;justify-content:space-between} .c{text-align:center}
    h1{font-size:20px;margin:14px 0 2px} .ln{margin:5px 0} table{width:100%;border-collapse:collapse;margin:10px 0} td,th{border:1px solid #000;padding:4px 6px} .r{text-align:right}
    .ky{display:flex;justify-content:space-around;margin-top:24px;text-align:center} .ky div{flex:1} @page{size:A4;margin:12mm}</style></head><body>
    <div class="hd"><div><b>${esc(br.ten || '')}</b>${br.ma_so_thue ? '<br>MST: ' + esc(br.ma_so_thue) : ''}</div>${mau ? `<div class="c"><b>${mau}</b><br><i style="font-size:12px">(Ban hành kèm theo Thông tư số 88/2021/TT-BTC<br>ngày 11/10/2021 của Bộ trưởng Bộ Tài chính)</i></div>` : ''}</div>
    <div class="c"><h1>${ten}</h1><i>Ngày ${d.slice(8, 10)} tháng ${d.slice(5, 7)} năm ${d.slice(0, 4)}</i><br>Số: <b>${esc(h.so_kho && ten.startsWith('PHIẾU') ? h.so_kho : h.so_ct)}</b>${h.so_hd ? ` · Hóa đơn số ${esc(h.so_hd)}` : ''}</div>
    <div class="ln">${['ban', 'tra_ban'].includes(l.nhom) ? 'Khách hàng' : ['mua', 'tra_mua'].includes(l.nhom) ? 'Nhà cung cấp' : 'Đối tượng'}: <b>${esc(h.dt_ten)}</b>${h.mst ? ' · MST: ' + esc(h.mst) : ''}</div>
    ${h.nguoi ? `<div class="ln">Người giao / nhận: ${esc(h.nguoi)}</div>` : ''}${h.dia_chi ? `<div class="ln">Địa chỉ: ${esc(h.dia_chi)}</div>` : ''}
    <div class="ln">Diễn giải: ${esc(h.dien_giai)}</div>
    ${l.nhom === 'ck' ? `<div class="ln">Xuất tại kho: ${esc(h.ten_kho || '')} → Nhập tại kho: ${esc(h.ten_kho_den || '')}</div>` : ''}
    <table><tr><th>STT</th><th>Mã hàng</th><th>Tên hàng</th><th>Kho</th><th>ĐVT</th><th>Số lượng</th><th>Đơn giá</th><th>Thành tiền</th></tr>
    ${r.dong.map((x, i) => { const tt = giaVon ? x.gia_von : x.thanh_tien; return `<tr><td class="c">${i + 1}</td><td>${esc(x.ma_hang)}</td><td>${esc(x.ten_hang)}</td><td>${esc(x.ten_kho || '')}</td><td>${esc(x.dvt)}</td><td class="r">${fmtSl(x.so_luong)}</td><td class="r">${fmt(x.so_luong ? Math.round(tt / x.so_luong) : 0)}</td><td class="r">${fmt(tt)}</td></tr>`; }).join('')}
    ${h.tong_ck ? `<tr><td colspan="7" class="r">Chiết khấu</td><td class="r">${fmt(h.tong_ck)}</td></tr>` : ''}${h.tong_thue ? `<tr><td colspan="7" class="r">Tiền thuế</td><td class="r">${fmt(h.tong_thue)}</td></tr>` : ''}
    <tr><td colspan="7" class="r"><b>Cộng</b></td><td class="r"><b>${fmt(giaVon ? h.gia_von : h.tong_tt)}</b></td></tr></table>
    <div class="ln">Tổng số tiền (viết bằng chữ): <i>${docSo(giaVon ? h.gia_von : h.tong_tt)}.</i></div>
    ${h.kem_theo ? `<div class="ln">Số chứng từ gốc kèm theo: ${h.kem_theo}</div>` : ''}
    <div class="ky">${['Người lập phiếu', l.kho === 1 || l.nhom === 'tra_ban' ? 'Người giao hàng' : 'Người nhận hàng', 'Thủ kho', 'Đại diện hộ kinh doanh'].map(k => `<div><b>${k}</b><br><i style="font-size:12px">(Ký, họ tên)</i></div>`).join('')}</div>
    <script>onload=()=>{print()}<\/script></body></html>`);
  w.document.close();
}

// ====================== KIỂM KÊ KHO ======================
async function hKiemKe() {
  $('vHang').innerHTML = `<section class="card" style="flex:1;display:flex;flex-direction:column">
    <div class="tb"><b>Kiểm kê kho</b><span class="hint">Đếm hàng thực tế, so với sổ kế toán tại ngày kiểm kê; chênh lệch thì lập phiếu nhập (thừa) / xuất (thiếu).</span><span class="sp"></span><button class="gbtn" id="kkAdd">Thêm bảng kiểm kê</button></div>
    <div class="tblWrap"><table class="g" id="kkkTbl"><thead><tr><th>Ngày</th><th>Kho</th><th>Mục đích</th><th class="num">Số mặt hàng</th><th class="num">Lệch</th><th>Kết luận</th><th>Đã xử lý</th><th>Người lập</th><th class="act">Chức năng</th></tr></thead><tbody></tbody></table></div></section>`;
  $('kkAdd').onclick = () => hFormKk();
  let rows = [];
  try { rows = (await api('/oms/api/kt/hang/kiem-ke?cn=' + CN)).rows; } catch (e) { return toast(e.message, 1); }
  $('kkkTbl').tBodies[0].innerHTML = rows.map(k => { const lech = k.dong.filter(d => d.so_dem !== d.so_so).length; const xl = [k.nk_so, k.xk_so].filter(Boolean).join(', ');
    return `<tr><td>${dmy(k.ngay)}</td><td>${esc(k.ten_kho || '')}</td><td>${esc(k.muc_dich)}</td><td class="num">${k.dong.length}</td><td class="num">${lech}</td><td>${esc(k.ket_luan)}</td>
      <td>${xl ? `<span class="tag">${esc(xl)}</span>` : lech ? '<span class="tag gr">Chưa xử lý</span>' : ''}</td><td>${esc(k.nguoi)}</td>
      <td class="act"><a href="#" data-k="${k.id}">Xem</a>${!xl && lech ? `<a href="#" data-xl="${k.id}">Xử lý chênh lệch</a>` : ''}<button data-xoa="${k.id}" title="Xóa">🗑</button></td></tr>`; }).join('') || '<tr><td colspan="9" class="empty">Chưa có bảng kiểm kê</td></tr>';
  $('kkkTbl').onclick = async e => {
    const a = e.target.closest('[data-k]'); if (a) { e.preventDefault(); return hFormKk(rows.find(k => k.id === Number(a.dataset.k))); }
    const x = e.target.closest('[data-xl]'); if (x) { e.preventDefault(); return hXuLyKk(Number(x.dataset.xl)); }
    const d = e.target.closest('[data-xoa]'); if (d) xacNhan('Xóa bảng kiểm kê này? (Phiếu nhập / xuất đã lập vẫn giữ)', async () => { try { await api(`/oms/api/kt/hang/kiem-ke/${d.dataset.xoa}/xoa`, { cn: CN }); hKiemKe(); } catch (err) { toast(err.message, 1); } }, 'Xóa');
  };
}
function hXuLyKk(id) {
  xacNhan('Lập phiếu nhập kho cho hàng thừa và phiếu xuất kho cho hàng thiếu (giá theo bình quân trên sổ)?', async () => {
    try { const r = await api(`/oms/api/kt/hang/kiem-ke/${id}/xu-ly`, { cn: CN }); toast('Đã lập ' + [r.nk?.so_ct, r.xk?.so_ct].filter(Boolean).join(', ')); hKiemKe(); } catch (e) { toast(e.message, 1); }
  }, 'Lập phiếu');
}
function hFormKk(k = null) {
  const daXl = k && (k.nk_id || k.xk_id);
  let dong = k ? k.dong.map(d => ({ ...d })) : [];
  openModal(k ? `Bảng kiểm kê kho ${dmy(k.ngay)}` : 'Thêm bảng kiểm kê kho', `<div class="row2"><div><label>Kho</label><select id="kkKho" ${daXl ? 'disabled' : ''}>${HDM.kho.map(w => `<option value="${w.id}" ${w.id === Number(k?.kho_id) ? 'selected' : ''}>${esc(w.ten_kho)}</option>`).join('')}</select></div>
      <div><label>Kiểm kê đến ngày</label><input type="date" id="kkNg" value="${k?.ngay || INIT.homNay}" ${daXl ? 'disabled' : ''}></div></div>
    <div class="row2"><div><label>Mục đích</label><input id="kkMd" value="${esc(k?.muc_dich || '')}" ${daXl ? 'disabled' : ''}></div><div><label>Kết luận</label><input id="kkKl" value="${esc(k?.ket_luan || '')}" ${daXl ? 'disabled' : ''}></div></div>
    ${daXl ? '' : '<div style="margin-bottom:8px"><button class="wbtn" id="kkLay">Lấy số lượng trên sổ</button> <span class="hint">Lấy lại sẽ thay danh sách hàng bằng số trên sổ tại ngày đã chọn.</span></div>'}
    <div style="max-height:45vh;overflow:auto"><table class="g" id="kkL"><thead><tr><th>Mã hàng</th><th>Tên hàng</th><th class="num">Số trên sổ</th><th class="num">Giá trị sổ</th><th class="num" style="width:120px">Số kiểm kê</th><th class="num">Chênh lệch</th></tr></thead><tbody></tbody></table></div>`,
    daXl ? [] : [['Cất', async () => {
      try { await api('/oms/api/kt/hang/kiem-ke', { cn: CN, id: k?.id || 0, kho_id: $('kkKho').value, ngay: $('kkNg').value, muc_dich: $('kkMd').value, ket_luan: $('kkKl').value, dong }); closeModal(); toast('Đã cất bảng kiểm kê'); hKiemKe(); }
      catch (e) { toast(e.message, 1); }
    }]], '900px');
  const ve = () => { $('kkL').tBodies[0].innerHTML = dong.map((d, i) => `<tr><td>${esc(d.ma)}</td><td>${esc(d.ten)}</td><td class="num">${fmtSl(d.so_so)}</td><td class="num">${fmt(d.gt_so)}</td>
      <td style="padding:0"><input data-i="${i}" class="num" value="${fmtSl(d.so_dem)}" ${daXl ? 'disabled' : ''} style="border:0;border-radius:0"></td><td class="num ${d.so_dem - d.so_so > 0 ? 'pos' : d.so_dem - d.so_so < 0 ? 'neg' : ''}" data-cl="${i}">${fmtSl(d.so_dem - d.so_so)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Bấm "Lấy số lượng trên sổ"</td></tr>'; };
  ve();
  $('kkL').oninput = e => { const i = e.target.dataset.i; if (i === undefined) return; dong[i].so_dem = parseSl(e.target.value); const c = $('kkL').querySelector(`[data-cl="${i}"]`); const x = dong[i].so_dem - dong[i].so_so; c.textContent = fmtSl(x); c.className = 'num ' + (x > 0 ? 'pos' : x < 0 ? 'neg' : ''); };
  if ($('kkLay')) $('kkLay').onclick = async () => { try { dong = (await api(`/oms/api/kt/hang/kiem-ke/so-sach?cn=${CN}&kho=${$('kkKho').value}&ngay=${$('kkNg').value}`)).dong; ve(); } catch (e) { toast(e.message, 1); } };
}

// ====================== TỒN KHO ======================
let TPER = JSON.parse(localStorage.omsKtTPer || 'null') || { k: 'thangnay' }, TKHO = '';
async function hTon() {
  $('vHang').innerHTML = `<section class="card" style="flex:1;display:flex;flex-direction:column">
    <div class="tb"><b>Tổng hợp tồn kho</b><select id="tnKho" style="width:200px"><option value="">Tất cả kho</option>${HDM.kho.map(w => `<option value="${w.id}" ${String(w.id) === TKHO ? 'selected' : ''}>${esc(w.ten_kho)}</option>`).join('')}</select>
      <span class="per" id="tnPer"></span><div class="search"><input id="tnQ" placeholder="Tìm hàng"></div><span class="sp"></span>
      <span class="hint">Theo chứng từ kế toán (không phải tồn kho vận hành OMS) · giá xuất bình quân tức thời</span><button class="ib" id="tnXuat" title="Xuất CSV">⇩</button></div>
    <div class="tblWrap"><table class="g" id="tnTbl"><thead><tr><th>Kho</th><th>Mã hàng</th><th>Tên hàng</th><th class="num">SL đầu kỳ</th><th class="num">GT đầu kỳ</th><th class="num">SL nhập</th><th class="num">GT nhập</th><th class="num">SL xuất</th><th class="num">GT xuất</th><th class="num">SL cuối kỳ</th><th class="num">GT cuối kỳ</th></tr></thead><tbody></tbody><tfoot></tfoot></table></div></section>`;
  let rows = [];
  const ve = () => {
    const q = $('tnQ').value.trim().toLowerCase();
    const ds = rows.filter(r => !q || (r.ten_sp + ' ' + r.ma_sp).toLowerCase().includes(q));
    $('tnTbl').tBodies[0].innerHTML = ds.map(r => `<tr><td>${esc(r.ten_kho)}</td><td>${esc(r.ma_sp)}</td><td>${esc(r.ten_sp)}</td><td class="num">${fmtSl(r.dau_sl)}</td><td class="num">${fmt(r.dau_gt)}</td><td class="num">${fmtSl(r.nhap_sl)}</td><td class="num">${fmt(r.nhap_gt)}</td><td class="num">${fmtSl(r.xuat_sl)}</td><td class="num">${fmt(r.xuat_gt)}</td><td class="num ${r.cuoi_sl < 0 ? 'neg' : ''}"><b>${fmtSl(r.cuoi_sl)}</b></td><td class="num">${fmt(r.cuoi_gt)}</td></tr>`).join('') || '<tr><td colspan="11" class="empty">Chưa có hàng nhập / xuất</td></tr>';
    const s = k => ds.reduce((a, r) => a + r[k], 0);
    $('tnTbl').tFoot.innerHTML = `<tr><td colspan="3">Tổng</td><td class="num">${fmtSl(s('dau_sl'))}</td><td class="num">${fmt(s('dau_gt'))}</td><td class="num">${fmtSl(s('nhap_sl'))}</td><td class="num">${fmt(s('nhap_gt'))}</td><td class="num">${fmtSl(s('xuat_sl'))}</td><td class="num">${fmt(s('xuat_gt'))}</td><td class="num">${fmtSl(s('cuoi_sl'))}</td><td class="num">${fmt(s('cuoi_gt'))}</td></tr>`;
    return ds;
  };
  const tai = async () => {
    $('tnPer').textContent = kyTen(TPER);
    const [since, until] = kyRange(TPER);
    $('tnTbl').tBodies[0].innerHTML = '<tr><td colspan="11" class="empty">Đang tải…</td></tr>';
    try { rows = (await api(`/oms/api/kt/hang/ton?cn=${CN}&kho=${TKHO}&since=${since}&until=${until}`)).rows; ve(); } catch (e) { $('tnTbl').tBodies[0].innerHTML = `<tr><td colspan="11" class="empty err">${esc(e.message)}</td></tr>`; }
  };
  $('tnKho').onchange = () => { TKHO = $('tnKho').value; tai(); };
  $('tnPer').onclick = e => { e.stopPropagation(); kyMenu($('tnPer'), TPER, p => { TPER = p; localStorage.omsKtTPer = JSON.stringify(p); tai(); }); };
  $('tnQ').oninput = ve;
  $('tnXuat').onclick = () => {
    const ds = ve(), q = v => { const s = String(v ?? ''); return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const cols = ['ten_kho', 'ma_sp', 'ten_sp', 'dau_sl', 'dau_gt', 'nhap_sl', 'nhap_gt', 'xuat_sl', 'xuat_gt', 'cuoi_sl', 'cuoi_gt'];
    const csv = '﻿' + ['Kho,Mã hàng,Tên hàng,SL đầu kỳ,GT đầu kỳ,SL nhập,GT nhập,SL xuất,GT xuất,SL cuối kỳ,GT cuối kỳ', ...ds.map(r => cols.map(c => q(r[c])).join(','))].join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = 'ton-kho.csv'; a.click();
  };
  tai();
}

// ====================== LẤY HÓA ĐƠN TỪ MEINVOICE (như MISA Bán hàng → Lấy hóa đơn từ meInvoice) ======================
// Đọc hoá đơn đã phát hành của hộ trên meInvoice (/oms/api/kt/meinv), lập chứng từ bán hàng từng hoá đơn (mở form như MISA)
// hoặc nhiều hoá đơn đã tick cùng lúc.
let MI = null;
function miMo() {
  if (!$('miPg')) {
    const d = document.createElement('div'); d.id = 'miPg';
    d.style.cssText = 'position:fixed;inset:0;background:#eceef1;z-index:70;display:flex;flex-direction:column';
    document.body.appendChild(d);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && MI && !$('miPg').classList.contains('hidden') && $('hfrm')?.classList.contains('hidden') !== false && $('modal').classList.contains('hidden') && !MENU) miDong(); }, true); // capture: chạy trước Esc của form chứng từ
  }
  let p; try { p = JSON.parse(localStorage.omsKtMiP || 'null'); } catch { }
  MI = { p: p || { code: '1', ht: 'chua', k: 'thangnay', ky: [] }, items: null, sel: new Set(), page: 1, size: Number(localStorage.omsKtMiSize) || 20, q: '', kyDs: null };
  const [tu, den] = kyRange(MI.p.k === 'tuy' ? MI.p : { k: MI.p.k });
  const pg = $('miPg'); pg.classList.remove('hidden');
  pg.innerHTML = `<div style="background:#fff;height:56px;display:flex;align-items:center;gap:14px;padding:0 18px">
      <h2 style="margin:0;font-size:22px">Lấy hóa đơn từ meInvoice</h2><span class="hint" id="miCn"></span>
      <button id="miX" title="Đóng (Esc)" style="margin-left:auto;border:0;background:none;font-size:24px;color:#6b7280">✕</button></div>
    <div style="display:flex;gap:8px;align-items:center;padding:10px 14px;flex-wrap:wrap">
      <label class="mif">Loại hóa đơn: <select id="miCode"><option value="1">Hóa đơn NĐ 123 (Có mã CQT)</option><option value="0">Hóa đơn NĐ 123 (Không có mã CQT)</option></select></label>
      <label class="mif">TT hạch toán: <select id="miHt"><option value="chua">Chưa hạch toán</option><option value="da">Đã hạch toán</option><option value="">Tất cả</option></select></label>
      <label class="mif">Thời gian: <select id="miKy">${KY.map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></label>
      <input type="date" id="miTu" value="${MI.p.k === 'tuy' ? MI.p.tu : tu}" style="width:140px"><input type="date" id="miDen" value="${MI.p.k === 'tuy' ? MI.p.den : den}" style="width:140px">
      <span class="mif" id="miKyHd" style="min-width:260px;cursor:pointer">Ký hiệu HĐ: <b id="miKyTxt">Tất cả</b> ▾</span>
      <button class="wbtn" id="miLay">Lấy dữ liệu</button></div>
    <section class="card" style="flex:1;margin:0 14px 14px;display:flex;flex-direction:column;min-height:0">
      <div class="tb"><div class="search"><input id="miQ" placeholder="Nhập từ khóa tìm kiếm"></div><span id="miSelBar" class="hint"></span><span class="sp"></span>
        <button class="gbtn hidden" id="miLapNhieu">Lập chứng từ bán hàng</button><button class="ib" id="miRef" title="Lấy lại dữ liệu">⟳</button><button class="ib" id="miXuat" title="Xuất ra Excel (CSV)">⇩</button></div>
      <div class="tblWrap"><table class="g" id="miTbl"><thead><tr><th class="ck"><input type="checkbox" id="miAll"></th><th>Ngày hóa đơn</th><th>Số hóa đơn</th><th>Mẫu số</th><th>Ký hiệu</th><th>Khách hàng</th><th>Mã số thuế</th>
        <th class="num">Giá trị hóa đơn</th><th>TT hóa đơn</th><th>TT hạch toán</th><th>Loại</th><th class="act">Chức năng</th></tr></thead><tbody></tbody></table></div>
      <div class="pager"><span>Tổng số: <b id="miTong">0</b></span><span class="sp"></span>Số dòng/trang
        <select id="miSize">${[20, 50, 100, 200].map(n => `<option ${n === MI.size ? 'selected' : ''}>${n}</option>`).join('')}</select><span id="miPgInfo"></span>
        <button id="miFirst">«</button><button id="miPrev">‹</button><button id="miNext">›</button><button id="miLast">»</button></div></section>`;
  $('miCode').value = MI.p.code; $('miHt').value = MI.p.ht; $('miKy').value = MI.p.k;
  $('miCn').textContent = INIT.branches.find(b => b.id === CN)?.ten || '';
  $('miX').onclick = miDong;
  $('miKy').onchange = () => { if ($('miKy').value === 'tuy') return; const [a, b] = kyRange({ k: $('miKy').value }); $('miTu').value = a; $('miDen').value = b; };
  $('miTu').onchange = $('miDen').onchange = () => { $('miKy').value = 'tuy'; };
  $('miHt').onchange = () => { MI.p.ht = $('miHt').value; miLuuP(); MI.page = 1; miVe(); };
  $('miCode').onchange = () => { MI.p.code = $('miCode').value; MI.p.ky = []; miKyTxt(); };
  $('miKyHd').onclick = e => { e.stopPropagation(); miChonKy(); };
  $('miLay').onclick = $('miRef').onclick = miLay;
  let t = null; $('miQ').oninput = () => { clearTimeout(t); t = setTimeout(() => { MI.q = $('miQ').value; MI.page = 1; miVe(); }, 250); };
  $('miSize').onchange = () => { MI.size = Number($('miSize').value); localStorage.omsKtMiSize = MI.size; MI.page = 1; miVe(); };
  const trang = f => () => { const n = Math.max(1, Math.ceil(miLoc().length / MI.size)); MI.page = Math.min(n, Math.max(1, f(MI.page, n))); miVe(); };
  $('miFirst').onclick = trang(() => 1); $('miPrev').onclick = trang(p => p - 1); $('miNext').onclick = trang(p => p + 1); $('miLast').onclick = trang((p, n) => n);
  $('miAll').onchange = () => { const ds = miTrang(); ds.forEach(x => { if (x.ht) return; $('miAll').checked ? MI.sel.add(x.tid) : MI.sel.delete(x.tid); }); miVe(); };
  $('miLapNhieu').onclick = miLapNhieu;
  $('miXuat').onclick = miXuat;
  $('miTbl').onclick = miClick;
  miKyTxt();
  miLay();
}
function miDong() { $('miPg')?.classList.add('hidden'); MI = null; if ($('hTbl')) hLoad(); }
function miLuuP() { localStorage.omsKtMiP = JSON.stringify(MI.p); }
function miKyTxt() { $('miKyTxt').textContent = MI.p.ky?.length ? MI.p.ky.join(', ') : 'Tất cả'; }
async function miChonKy() {
  if (!MI.kyDs) {
    try { MI.kyDs = (await api(`/oms/api/kt/meinv/ky-hieu?cn=${CN}&nam=${($('miDen').value || INIT.homNay).slice(0, 4)}`)).ky; } catch (e) { return toast(e.message, 1); }
  }
  const ds = MI.kyDs.filter(k => k.co_ma === (MI.p.code === '1'));
  const chon = new Set(MI.p.ky || []);
  openModal('Ký hiệu hóa đơn', `<label style="display:flex;gap:6px;align-items:center;margin-bottom:8px"><input type="checkbox" id="miKyAll" ${chon.size ? '' : 'checked'} style="width:auto;height:auto"> Tất cả</label>
    <div style="max-height:320px;overflow:auto;border:1px solid var(--line)"><table class="g"><thead><tr><th class="ck"></th><th>Ký hiệu</th><th>Tên mẫu</th></tr></thead><tbody id="miKyB">
    ${ds.map(k => `<tr><td class="ck"><input type="checkbox" value="${esc(k.ky)}" ${chon.has(k.ky) ? 'checked' : ''}></td><td>${esc(k.ky)}${k.ngung ? ' <span class="hint">(ngừng)</span>' : ''}</td><td>${esc(k.ten)}</td></tr>`).join('') || `<tr><td colspan="3" class="empty">meInvoice không trả ký hiệu nào cho loại hóa đơn này</td></tr>`}</tbody></table></div>`,
  [['Đồng ý', () => { MI.p.ky = $('miKyAll').checked ? [] : [...document.querySelectorAll('#miKyB input:checked')].map(i => i.value); miLuuP(); miKyTxt(); closeModal(); }]], '560px');
  $('miKyAll').onchange = () => { if ($('miKyAll').checked) document.querySelectorAll('#miKyB input').forEach(i => (i.checked = false)); };
  $('miKyB').onchange = () => { $('miKyAll').checked = !document.querySelector('#miKyB input:checked'); };
}
async function miLay() {
  if (!MI) return;
  const k = $('miKy').value, tu = $('miTu').value, den = $('miDen').value;
  if (!tu || !den || tu > den) return toast('Chọn khoảng ngày hợp lệ', 1);
  Object.assign(MI.p, { code: $('miCode').value, ht: $('miHt').value, k, tu, den }); miLuuP();
  MI.sel.clear(); MI.page = 1;
  $('miTbl').tBodies[0].innerHTML = `<tr><td colspan="12" class="empty">Đang lấy hóa đơn từ meInvoice…</td></tr>`;
  $('miLay').disabled = true;
  try {
    const r = await api(`/oms/api/kt/meinv?cn=${CN}&since=${tu}&until=${den}&code=${MI.p.code}&ky=${encodeURIComponent((MI.p.ky || []).join(','))}`);
    MI.items = r.items;
    if (!r.du) toast(`meInvoice có ${r.total} hóa đơn, mới lấy ${r.items.length} — thu hẹp khoảng ngày để lấy hết`, 1);
    miVe();
  } catch (e) { MI.items = []; $('miTbl').tBodies[0].innerHTML = `<tr><td colspan="12" class="empty err">${esc(e.message)}</td></tr>`; miDem(); }
  finally { $('miLay').disabled = false; }
}
function miLoc() {
  if (!MI?.items) return [];
  const q = boDauMi(MI.q), ht = MI.p.ht;
  return MI.items.filter(x => (!ht || (ht === 'da') === !!x.ht) && (!q || boDauMi(`${x.so} ${x.ky} ${x.kh} ${x.mst} ${x.ten_loai} ${x.ht?.so_ct || ''}`).includes(q)));
}
const boDauMi = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim();
const miTrang = () => miLoc().slice((MI.page - 1) * MI.size, MI.page * MI.size);
function miDem() {
  const ds = miLoc(), n = Math.max(1, Math.ceil(ds.length / MI.size));
  $('miTong').textContent = ds.length;
  $('miPgInfo').textContent = ds.length ? `${(MI.page - 1) * MI.size + 1} - ${Math.min(ds.length, MI.page * MI.size)}` : '';
  [...MI.sel].forEach(t => { const x = MI.items?.find(i => i.tid === t); if (!x || x.ht) MI.sel.delete(t); });
  $('miSelBar').textContent = MI.sel.size ? `Đã chọn ${MI.sel.size} hóa đơn` : '';
  $('miLapNhieu').classList.toggle('hidden', !MI.sel.size);
  $('miLapNhieu').textContent = `Lập chứng từ bán hàng (${MI.sel.size})`;
  void n;
}
function miVe() {
  if (!MI || !MI.items) return;
  const ds = miTrang();
  $('miTbl').tBodies[0].innerHTML = ds.map(x => `<tr data-tid="${esc(x.tid)}" class="${MI.sel.has(x.tid) ? 'sel' : ''}">
      <td class="ck"><input type="checkbox" ${MI.sel.has(x.tid) ? 'checked' : ''} ${x.ht ? 'disabled title="Đã hạch toán"' : ''}></td>
      <td>${dmy(x.ngay)}</td><td><a href="#" data-xem="${esc(x.tid)}">${esc(x.so)}</a></td><td>${esc(x.mau)}</td><td>${esc(x.ky.slice(1) ? x.ky : x.ky)}</td>
      <td>${esc(x.kh)}</td><td>${esc(x.mst)}</td><td class="num">${fmt(Math.round(x.tong))}</td>
      <td><span class="tag">● ${esc(x.tt_hd)}</span></td><td>${x.ht ? `<span class="tag gr">● Đã hạch toán</span>` : `<span class="tag">● Chưa hạch toán</span>`}</td>
      <td>${x.may_tinh_tien ? 'Hóa đơn từ máy tính tiền' : 'Hóa đơn điện tử'}</td>
      <td class="act">${x.ht ? `<a href="#" data-ct="${x.ht.id}">Xem ${esc(x.ht.so_ct)}</a>` : `<a href="#" data-lap="${esc(x.tid)}">Lập Chứng từ bán hàng</a>`}</td></tr>`).join('')
    || `<tr><td colspan="12" class="empty">Không có hóa đơn</td></tr>`;
  $('miAll').checked = ds.length > 0 && ds.filter(x => !x.ht).every(x => MI.sel.has(x.tid)) && ds.some(x => !x.ht);
  miDem();
}
async function miClick(e) {
  const tr = e.target.closest('tr[data-tid]'); if (!tr) return;
  const x = MI.items.find(i => i.tid === tr.dataset.tid); if (!x) return;
  if (e.target.type === 'checkbox') { e.target.checked ? MI.sel.add(x.tid) : MI.sel.delete(x.tid); tr.classList.toggle('sel', e.target.checked); return miDem(); }
  const a = e.target.closest('a'); if (!a) return;
  e.preventDefault();
  if (a.dataset.ct) return hOpen({ id: Number(a.dataset.ct) }, true);
  if (a.dataset.xem) return miXem(x);
  if (a.dataset.lap) return miLap(x);
}
// Mở form chứng từ bán hàng điền sẵn từ hoá đơn (chưa lưu; kế toán kiểm tra rồi Cất)
async function miLap(x) {
  try {
    const r = await api('/oms/api/kt/meinv/body', { cn: CN, inv: x });
    if (r.da) { x.ht = r.da; miVe(); return toast(`Hóa đơn này đã có chứng từ ${r.da.so_ct}`, 1); }
    await hOpen({ from: r.hd, dong: r.dong });
    if (r.hd.chuaGhepSp) toast(`${r.hd.chuaGhepSp} dòng chưa ghép được mã hàng trong danh mục Sản phẩm — chọn mã hàng để xuất kho`, 1);
  } catch (e) { toast(e.message, 1); }
}
function miSauLuu(tid, r) { const x = MI?.items?.find(i => i.tid === tid); if (x) { x.ht = { id: r.id, so_ct: r.so_ct }; MI.sel.delete(tid); miVe(); } }
async function miLapNhieu() {
  const invs = MI.items.filter(x => MI.sel.has(x.tid) && !x.ht);
  if (!invs.length) return;
  xacNhan(`Lập ${invs.length} chứng từ bán hàng (kiêm phiếu xuất kho) từ các hóa đơn đã chọn? Mã hàng ghép theo mã / tên hàng trong danh mục Sản phẩm; dòng chưa ghép được thì không xuất kho.`, async () => {
    $('miLapNhieu').disabled = true;
    try {
      const out = { lap: 0, trung: 0, chuaGhepSp: 0, loi: [] };
      for (let i = 0; i < invs.length; i += 100) {
        const r = await api('/oms/api/kt/meinv/lap', { cn: CN, invs: invs.slice(i, i + 100) });
        out.lap += r.lap; out.trung += r.trung; out.chuaGhepSp += r.chuaGhepSp; out.loi.push(...r.loi);
        for (const [tid, h] of Object.entries(r.ht || {})) { const x = MI.items.find(z => z.tid === tid); if (x) x.ht = h; MI.sel.delete(tid); }
      }
      miVe();
      if (out.loi.length) openModal('Kết quả lập chứng từ', `<div>Đã lập <b>${out.lap}</b> chứng từ${out.trung ? `, ${out.trung} hóa đơn đã có chứng từ` : ''}${out.chuaGhepSp ? `, ${out.chuaGhepSp} chứng từ có dòng chưa ghép mã hàng` : ''}.</div>
        <div class="err" style="margin-top:8px;max-height:300px;overflow:auto">${out.loi.map(esc).join('<br>')}</div>`, [], '620px');
      else toast(`Đã lập ${out.lap} chứng từ bán hàng${out.trung ? `, ${out.trung} hóa đơn đã có chứng từ` : ''}${out.chuaGhepSp ? ` · ${out.chuaGhepSp} chứng từ có dòng chưa ghép mã hàng` : ''}`);
    } catch (e) { toast(e.message, 1); }
    finally { $('miLapNhieu').disabled = false; }
  }, 'Lập chứng từ');
}
// Xem hoá đơn (dòng hàng như trên meInvoice)
function miXem(x) {
  const thue = x.dong.some(d => d.tien_thue);
  openModal(`Hóa đơn ${x.ky} số ${x.so} — ${dmy(x.ngay)}`, `<div class="hint" style="margin-bottom:8px">${esc(x.ten_loai)} · ${esc(x.tt_hd)}${x.goc ? ' (HĐ gốc ' + esc(x.goc) + ')' : ''} · Mã tra cứu ${esc(x.tid)}</div>
    <div>Khách hàng: <b>${esc(x.kh || 'Người mua không lấy hóa đơn')}</b>${x.mst ? ' · MST ' + esc(x.mst) : ''}${x.sdt ? ' · ' + esc(x.sdt) : ''}</div>
    ${x.dia_chi ? `<div>Địa chỉ: ${esc(x.dia_chi)}</div>` : ''}${x.don ? `<div>Mã đơn hàng: ${esc(x.don)}</div>` : ''}<div>Hình thức thanh toán: ${esc(x.pttt)}</div>
    <div style="overflow:auto;margin-top:10px"><table class="g"><thead><tr><th>#</th><th>Mã hàng</th><th>Tên hàng</th><th>ĐVT</th><th class="num">Số lượng</th><th class="num">Đơn giá</th><th class="num">Thành tiền</th><th class="num">Chiết khấu</th>${thue ? '<th>Thuế suất</th><th class="num">Tiền thuế</th>' : ''}</tr></thead>
    <tbody>${x.dong.map((d, i) => `<tr><td>${i + 1}</td><td>${esc(d.ma)}</td><td>${esc(d.ten)}${d.loai === 2 ? ' <span class="hint">(khuyến mại)</span>' : d.loai === 3 ? ' <span class="hint">(chiết khấu)</span>' : d.loai === 4 ? ' <span class="hint">(ghi chú)</span>' : ''}</td><td>${esc(d.dvt)}</td>
      <td class="num">${d.loai >= 3 && d.loai <= 4 ? '' : fmtSl(d.sl)}</td><td class="num">${d.loai >= 3 && d.loai <= 4 ? '' : fmt(d.gia)}</td><td class="num">${d.loai === 4 ? '' : fmt(Math.round(d.tien))}</td><td class="num">${d.ck ? fmt(Math.round(d.ck)) : ''}</td>${thue ? `<td>${esc(d.thue)}</td><td class="num">${d.tien_thue ? fmt(Math.round(d.tien_thue)) : ''}</td>` : ''}</tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="${thue ? 9 : 7}" class="num"><b>Tổng tiền thanh toán</b></td><td class="num"><b>${fmt(Math.round(x.tong))}</b></td></tr></tfoot></table></div>`,
  x.ht ? [['Xem chứng từ ' + x.ht.so_ct, () => { closeModal(); hOpen({ id: x.ht.id }, true); }]] : [['Lập Chứng từ bán hàng', () => { closeModal(); miLap(x); }]], '900px');
}
function miXuat() {
  const ds = miLoc(); if (!ds.length) return toast('Không có hóa đơn', 1);
  const q = v => { const s = String(v ?? ''); return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const lines = [['Ngày hóa đơn', 'Số hóa đơn', 'Mẫu số', 'Ký hiệu', 'Khách hàng', 'Mã số thuế', 'Giá trị hóa đơn', 'TT hóa đơn', 'TT hạch toán', 'Loại', 'Chứng từ'].join(','),
    ...ds.map(x => [dmy(x.ngay), x.so, x.mau, x.ky, x.kh, x.mst, Math.round(x.tong), x.tt_hd, x.ht ? 'Đã hạch toán' : 'Chưa hạch toán', x.may_tinh_tien ? 'Hóa đơn từ máy tính tiền' : 'Hóa đơn điện tử', x.ht?.so_ct || ''].map(q).join(','))];
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = `hoa-don-meinvoice_${MI.p.tu}_${MI.p.den}.csv`; a.click();
}
