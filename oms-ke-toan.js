import { mountKeToanHang } from './oms-ke-toan-hang.js';
import { mountKeToanBaoCao } from './oms-ke-toan-bao-cao.js';
// =====================================================================
//  KẾ TOÁN OMS — oms-ke-toan.js, trang /oms-ke-toan.html (chỉ admin OMS)
//  Người dùng yêu cầu 11/12/2026: sổ kế toán RIÊNG của OMS (không đồng bộ MISA), giao diện + tính năng theo
//  AMIS Kế toán HKD vì kế toán đã quen. Đợt 1: Tiền mặt (Thu, chi tiền / Thu tiền / Chi tiền / Kiểm kê quỹ)
//  + Tiền gửi (Thu, chi tiền / Thu tiền / Chi tiền / Đối chiếu ngân hàng). Mua hàng, Bán hàng, Kho làm sau.
//  Loại chứng từ, số chứng từ (PT/PC/NTTK/UNC), các trường của form lấy theo MISA (xem 11/12/2026).
//  Dữ liệu ở MySQL OMS (oms_kt_*), theo chi nhánh (oms_branches). Mount từ mountOMS (oms.js).
// =====================================================================

// ---- Loại chứng từ (theo MISA HKD) ----
// so: 'tm' tiền mặt / 'nh' tiền gửi; chieu: thu / chi; tk: cần tài khoản ngân hàng; den: cần tài khoản nhận (nội bộ)
// nhTac: chứng từ tiền mặt có ảnh hưởng tới tài khoản ngân hàng (+1 tiền vào TK, -1 tiền ra khỏi TK)
const L = (ma, so, chieu, ten, lyDo, extra = {}) => ({ ma, so, chieu, ten, lyDo, ...extra });
export const LOAI_CT = [
  L('tm_thu_1', 'tm', 'thu', '1. Thu tiền khách hàng (không theo hóa đơn)', 'Thu tiền khách hàng'),
  L('tm_thu_2', 'tm', 'thu', '2. Thu tiền trả thừa từ nhà cung cấp', 'Thu tiền trả thừa từ nhà cung cấp'),
  L('tm_thu_3', 'tm', 'thu', '3. Thu hoàn ứng nhân viên', 'Thu hoàn ứng nhân viên'),
  L('tm_thu_4', 'tm', 'thu', '4. Rút tiền gửi về nhập quỹ', 'Rút tiền gửi về nhập quỹ', { tk: true, nhTac: -1 }),
  L('tm_thu_5', 'tm', 'thu', '5. Thu khác', 'Thu khác'),
  L('tm_chi_1', 'tm', 'chi', '1. Trả tiền nhà cung cấp (không theo hóa đơn)', 'Trả tiền nhà cung cấp'),
  L('tm_chi_2', 'tm', 'chi', '2. Trả lại tiền thừa cho khách hàng', 'Trả lại tiền thừa cho khách hàng'),
  L('tm_chi_3', 'tm', 'chi', '3. Tạm ứng cho nhân viên', 'Tạm ứng cho nhân viên'),
  L('tm_chi_4', 'tm', 'chi', '4. Chi mua ngoài có hóa đơn', 'Chi mua ngoài có hóa đơn', { thue: true }),
  L('tm_chi_5', 'tm', 'chi', '5. Gửi tiền vào ngân hàng', 'Gửi tiền vào ngân hàng', { tk: true, nhTac: 1 }),
  L('tm_chi_6', 'tm', 'chi', '6. Chi khác', 'Chi khác'),
  L('tm_chi_thue', 'tm', 'chi', 'Nộp thuế', 'Nộp thuế'),
  L('tm_chi_bh', 'tm', 'chi', 'Nộp bảo hiểm', 'Nộp bảo hiểm'),
  L('tm_chi_luong', 'tm', 'chi', 'Trả lương', 'Trả lương'),
  L('nh_thu_1', 'nh', 'thu', '1. Thu tiền khách hàng (không theo hóa đơn)', 'Thu tiền gửi từ khách hàng', { tk: true }),
  L('nh_thu_2', 'nh', 'thu', '2. Thu tiền trả thừa từ nhà cung cấp', 'Thu tiền trả thừa từ nhà cung cấp', { tk: true }),
  L('nh_thu_3', 'nh', 'thu', '3. Thu hoàn ứng nhân viên', 'Thu hoàn ứng nhân viên', { tk: true }),
  L('nh_thu_4', 'nh', 'thu', '4. Thu lãi đầu tư tài chính', 'Thu lãi đầu tư tài chính', { tk: true }),
  L('nh_thu_5', 'nh', 'thu', '5. Thu tiền vay qua ngân hàng', 'Thu tiền vay', { tk: true }),
  L('nh_thu_6', 'nh', 'thu', '6. Thu khác', 'Thu khác', { tk: true }),
  L('nh_chi_1', 'nh', 'chi', '1. Trả tiền nhà cung cấp (không theo hóa đơn)', 'Trả tiền nhà cung cấp', { tk: true }),
  L('nh_chi_2', 'nh', 'chi', '2. Trả lại tiền thừa cho khách hàng', 'Trả lại tiền thừa cho khách hàng', { tk: true }),
  L('nh_chi_3', 'nh', 'chi', '3. Trả các khoản vay', 'Trả các khoản vay', { tk: true }),
  L('nh_chi_4', 'nh', 'chi', '4. Tạm ứng cho nhân viên', 'Tạm ứng cho nhân viên', { tk: true }),
  L('nh_chi_5', 'nh', 'chi', '5. Chi mua ngoài có hóa đơn', 'Chi mua ngoài có hóa đơn', { tk: true, thue: true }),
  L('nh_chi_6', 'nh', 'chi', '6. Chi khác', 'Chi khác', { tk: true }),
  L('nh_chi_thue', 'nh', 'chi', 'Nộp thuế', 'Nộp thuế', { tk: true }),
  L('nh_chi_bh', 'nh', 'chi', 'Nộp bảo hiểm', 'Nộp bảo hiểm', { tk: true }),
  L('nh_chi_luong', 'nh', 'chi', 'Trả lương', 'Trả lương', { tk: true }),
  L('nh_cknb', 'nh', 'chi', 'Chuyển tiền nội bộ', 'Chuyển tiền nội bộ', { tk: true, den: true }),
  // Thu / trả tiền theo hoá đơn (đợt 2): mỗi dòng gắn 1 chứng từ bán / mua hàng (dong.hd_id) → công nợ
  L('tm_thu_hd', 'tm', 'thu', 'Thu tiền khách hàng theo hóa đơn', 'Thu tiền khách hàng', { hd: 'ban' }),
  L('nh_thu_hd', 'nh', 'thu', 'Thu tiền khách hàng theo hóa đơn', 'Thu tiền gửi từ khách hàng', { tk: true, hd: 'ban' }),
  L('tm_chi_hd', 'tm', 'chi', 'Trả tiền nhà cung cấp theo hóa đơn', 'Trả tiền nhà cung cấp', { hd: 'mua' }),
  L('nh_chi_hd', 'nh', 'chi', 'Trả tiền nhà cung cấp theo hóa đơn', 'Trả tiền nhà cung cấp', { tk: true, hd: 'mua' }),
];
export const LOAI_MAP = Object.fromEntries(LOAI_CT.map(l => [l.ma, l]));

// Tên loại chứng từ (cột "Loại chứng từ" của MISA) + tiền tố số chứng từ
export function kieuCt(loai) {
  const l = LOAI_MAP[loai];
  if (!l) return { ten: '', tienTo: 'CT' };
  if (loai === 'nh_cknb') return { ten: 'Chuyển tiền nội bộ', tienTo: 'CTNB' };
  if (l.so === 'tm') return l.chieu === 'thu' ? { ten: 'Phiếu thu', tienTo: 'PT' } : { ten: 'Phiếu chi', tienTo: 'PC' };
  return l.chieu === 'thu' ? { ten: 'Thu tiền gửi', tienTo: 'NTTK' } : { ten: 'Ủy nhiệm chi', tienTo: 'UNC' };
}

// Số chứng từ kế tiếp: lớn nhất trong các số cùng tiền tố + 1, giữ độ dài phần số (mặc định 5: PT00001)
export function soCtKe(dsSo, tienTo) {
  let max = 0, rong = 5;
  const re = new RegExp('^' + tienTo + '(\\d+)$', 'i');
  for (const s of dsSo) {
    const m = String(s || '').trim().match(re);
    if (m) { const n = Number(m[1]); if (n > max) max = n; if (m[1].length > rong) rong = m[1].length; }
  }
  return tienTo + String(max + 1).padStart(rong, '0');
}

// Ảnh hưởng của 1 chứng từ (hoặc 1 nhóm cộng dồn cùng loại / TK) tới tồn quỹ và số dư từng tài khoản
// → [{ quy: 'tm' } | { tk: id }, so: +/-]
export function anhHuong({ loai_ct, tong_tien, tk_id, tk_den_id }) {
  const l = LOAI_MAP[loai_ct];
  const t = Number(tong_tien) || 0;
  if (!l || !t) return [];
  const dau = l.chieu === 'thu' ? 1 : -1;
  if (l.so === 'tm') {
    const out = [{ quy: 'tm', so: dau * t }];
    if (l.nhTac && Number(tk_id)) out.push({ tk: Number(tk_id), so: l.nhTac * t });
    return out;
  }
  const out = [{ tk: Number(tk_id), so: dau * t }];
  if (l.den && Number(tk_den_id)) out.push({ tk: Number(tk_den_id), so: t });
  return out;
}
// Cộng dồn: nhóm = các dòng { loai_ct, tk_id, tk_den_id, tong_tien } (SUM theo nhóm từ SQL)
export function tinhSoDu(nhom, tonQuyDau = 0, tks = []) {
  const tk = Object.fromEntries(tks.map(t => [Number(t.id), Number(t.so_du_dau) || 0]));
  let quy = Number(tonQuyDau) || 0;
  for (const g of nhom) for (const a of anhHuong(g)) {
    if (a.quy) quy += a.so; else tk[a.tk] = (tk[a.tk] || 0) + a.so;
  }
  return { tonQuy: quy, tk };
}

// Chuẩn hoá + kiểm tra chứng từ gửi lên. Trả về object sạch hoặc ném lỗi (tiếng Việt, hiện thẳng cho kế toán).
export const ngayOk = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(Date.parse(v + 'T00:00:00Z'));
export const s = (v, n) => String(v ?? '').trim().slice(0, n);
// Số tiền đồng (số nguyên): nhận số hoặc chuỗi kiểu VN "1.250.000" (dấu chấm / phẩy / khoảng trắng = phân cách nghìn)
export const tienSo = v => typeof v === 'number' ? Math.round(v) : (parseInt(String(v ?? '').replace(/[^\d-]/g, ''), 10) || 0);
export function kiemTraCt(b) {
  const l = LOAI_MAP[b.loai_ct];
  if (!l) throw new Error('Loại chứng từ không hợp lệ');
  const ngay_ht = s(b.ngay_ht, 10), ngay_ct = s(b.ngay_ct || b.ngay_ht, 10);
  if (!ngayOk(ngay_ht)) throw new Error('Ngày hạch toán không hợp lệ');
  if (!ngayOk(ngay_ct)) throw new Error('Ngày chứng từ không hợp lệ');
  if (ngay_ct > ngay_ht) throw new Error('Ngày chứng từ không được sau ngày hạch toán');
  const gop_hd = l.thue && b.gop_hd ? 1 : 0, thueVao = Array.isArray(b.thue) ? b.thue : [];
  const dong = (Array.isArray(b.dong) ? b.dong : []).map((d, i) => ({
    dien_giai: s(d.dien_giai, 500), so_tien: tienSo(d.so_tien),
    cp_khl: d.cp_khl ? 1 : 0, khoan_muc: s(d.khoan_muc, 120), hd_id: l.hd ? Number(d.hd_id) || 0 : 0, _i: i,
  })).filter(d => d.so_tien || d.dien_giai);
  if (!dong.length) throw new Error(l.hd ? 'Chưa chọn chứng từ ' + (l.hd === 'ban' ? 'bán hàng' : 'mua hàng') + ' nào' : 'Chưa có dòng hạch toán');
  if (l.hd && dong.some(d => !d.hd_id)) throw new Error('Mỗi dòng phải gắn 1 chứng từ ' + (l.hd === 'ban' ? 'bán hàng' : 'mua hàng'));
  if (l.hd && new Set(dong.map(d => d.hd_id)).size !== dong.length) throw new Error('Một chứng từ bị chọn 2 lần');
  if (dong.some(d => d.so_tien <= 0)) throw new Error('Số tiền từng dòng phải lớn hơn 0');
  // Không gộp: dòng thuế thứ i đi theo dòng hạch toán thứ i (giá trị = số tiền dòng đó). Gộp: các dòng thuế tự nhập.
  const thue = !l.thue ? [] : gop_hd ? kiemTraThue(thueVao, ngay_ct)
    : dong.map(d => kiemTraThue([{ ...(thueVao[d._i] || { co_hd: 0 }), gia_tri: d.so_tien }], ngay_ct, true)[0]);
  dong.forEach(d => delete d._i);
  const tong_tien = dong.reduce((a, d) => a + d.so_tien, 0) + thue.reduce((a, x) => a + x.tien_thue, 0);
  if (tong_tien > 1e14) throw new Error('Số tiền quá lớn');
  const tk_id = Number(b.tk_id) || 0, tk_den_id = Number(b.tk_den_id) || 0;
  if (l.tk && !tk_id) throw new Error(l.so === 'nh' ? (l.chieu === 'thu' ? 'Chưa chọn Nộp vào tài khoản' : 'Chưa chọn Tài khoản chi') : 'Chưa chọn tài khoản ngân hàng');
  if (l.den && !tk_den_id) throw new Error('Chưa chọn tài khoản nhận');
  if (l.den && tk_den_id === tk_id) throw new Error('Tài khoản nhận phải khác tài khoản chi');
  return {
    loai_ct: l.ma, so: l.so, chieu: l.chieu, ngay_ht, ngay_ct, so_ct: s(b.so_ct, 20).toUpperCase(),
    dt_ma: s(b.dt_ma, 50), dt_ten: s(b.dt_ten, 255), dia_chi: s(b.dia_chi, 255), nguoi: s(b.nguoi, 120),
    ly_do: s(b.ly_do, 500) || l.lyDo, nv: s(b.nv, 120), kem_theo: Math.max(0, Math.min(999, parseInt(b.kem_theo) || 0)),
    tk_id: l.tk ? tk_id : 0, tk_den_id: l.den ? tk_den_id : 0, tk_nhan: l.so === 'nh' && l.chieu === 'chi' ? s(b.tk_nhan, 255) : '',
    tham_chieu: s(b.tham_chieu, 255), dong, tong_tien,
    thue, gop_hd,
  };
}

// Tab "Kê khai hóa đơn và hạch toán thuế" (như MISA, người dùng yêu cầu 16/12/2026) của loại "Chi mua ngoài có hóa đơn".
// Như MISA (đã xem UNC00301 trên AMIS HKD 16/12/2026: 810.000 thuế 8% → tiền thuế 64.800, Tổng tiền 874.800):
// Số tiền ở Hạch toán là tiền chưa thuế, tiền thuế = số tiền × %, Tổng tiền = Σ số tiền + Σ tiền thuế.
export const PT_THUE = ['0', '5', '8', '10', 'KCT', 'KKKNT'];
export const tienThueTu = (gt, pt) => { const p = Number(pt); return PT_THUE.includes(String(pt)) && p > 0 ? Math.round((Number(gt) || 0) * p / 100) : 0; };
export function kiemTraThue(ds, ngayMacDinh = '', giu = false) {
  return (Array.isArray(ds) ? ds : []).map(x => {
    const co = x.co_hd === undefined ? 1 : (x.co_hd ? 1 : 0);
    const pt = PT_THUE.includes(String(x.pt_thue ?? '')) ? String(x.pt_thue) : '';
    const ngay = s(x.ngay_hd, 10);
    return {
      dien_giai: s(x.dien_giai, 500), co_hd: co, pt_thue: co ? pt : '', tien_thue: co ? Math.max(0, tienSo(x.tien_thue)) : 0,
      gia_tri: Math.max(0, tienSo(x.gia_tri)), ngay_hd: co && ngayOk(ngay) ? ngay : (co ? ngayMacDinh : ''),
      so_hd: co ? s(x.so_hd, 30) : '', ma_ncc: co ? s(x.ma_ncc, 50) : '', ten_ncc: co ? s(x.ten_ncc, 255) : '', mst_ncc: co ? s(x.mst_ncc, 20) : '',
    };
  }).filter(x => giu || x.dien_giai || x.tien_thue || x.so_hd || x.gia_tri);
}

// ---- Đọc số tiền bằng chữ (phiếu thu / chi in ra) ----
const CS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
function doc3(n, du) {
  const h = Math.floor(n / 100), t = Math.floor(n % 100 / 10), u = n % 10, p = [];
  if (du || h) p.push(CS[h] + ' trăm');
  if (t === 0) { if (u) { if (du || h) p.push('linh'); p.push(CS[u]); } }
  else if (t === 1) p.push('mười' + (u === 5 ? ' lăm' : u ? ' ' + CS[u] : ''));
  else p.push(CS[t] + ' mươi' + (u === 1 ? ' mốt' : u === 5 ? ' lăm' : u ? ' ' + CS[u] : ''));
  return p.join(' ');
}
function docDuoiTy(n, du) {
  const p = [];
  for (const [gt, dv] of [[1e6, ' triệu'], [1e3, ' nghìn'], [1, '']]) {
    const v = Math.floor(n / gt) % 1000;
    if (v) { p.push(doc3(v, du) + dv); du = true; }
  }
  return p.join(' ');
}
function docSoNguyen(n, du = false) {
  if (n >= 1e9) {
    const ty = Math.floor(n / 1e9), r = n % 1e9;
    return [docSoNguyen(ty, du) + ' tỷ', r ? docDuoiTy(r, true) : ''].filter(Boolean).join(' ');
  }
  return docDuoiTy(n, du);
}
export function docSo(n) {
  n = Math.round(Math.abs(Number(n) || 0));
  const t = n ? docSoNguyen(n) : 'không';
  return t.charAt(0).toUpperCase() + t.slice(1) + ' đồng';
}

// Ngày hôm nay giờ VN (YYYY-MM-DD)
export const homNayVN = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);

// =====================================================================
export function mountKeToan(app, { db, getPool, requireRole, jsonParser, wrap, ensureBase = async () => {}, misa = null }) {
  const utcStr = (d = new Date()) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
  const nguoi = req => String(req.session.omsUser?.ho_ten || req.session.omsUser?.username || '').slice(0, 120)
    + (req.session.user?.user && req.session.omsUser?.ho_ten === 'Admin' ? ` (${req.session.user.user})` : '');
  const admin = requireRole('admin');

  let ready = null;
  const ensure = () => (ready ||= ensureNow().catch(e => { ready = null; throw e; }));
  async function ensureNow() {
    await ensureBase(); // oms_branches, oms_config, oms_users
    // Chứng từ thu / chi. del_key = 0 khi còn, = id khi đã xoá (để số chứng từ đã xoá dùng lại được, UNIQUE vẫn giữ).
    await db(`CREATE TABLE IF NOT EXISTS oms_kt_ct (
      id INT AUTO_INCREMENT PRIMARY KEY,
      chi_nhanh_id INT NOT NULL DEFAULT 1,
      so VARCHAR(4) NOT NULL, chieu VARCHAR(4) NOT NULL, loai_ct VARCHAR(20) NOT NULL,
      so_ct VARCHAR(20) NOT NULL, ngay_ht VARCHAR(10) NOT NULL, ngay_ct VARCHAR(10) NOT NULL,
      dt_ma VARCHAR(50) NOT NULL DEFAULT '', dt_ten VARCHAR(255) NOT NULL DEFAULT '', dia_chi VARCHAR(255) NOT NULL DEFAULT '',
      nguoi VARCHAR(120) NOT NULL DEFAULT '', ly_do VARCHAR(500) NOT NULL DEFAULT '', nv VARCHAR(120) NOT NULL DEFAULT '',
      kem_theo INT NOT NULL DEFAULT 0, tham_chieu VARCHAR(255) NOT NULL DEFAULT '',
      tk_id INT NOT NULL DEFAULT 0, tk_den_id INT NOT NULL DEFAULT 0, tk_nhan VARCHAR(255) NOT NULL DEFAULT '',
      tong_tien BIGINT NOT NULL DEFAULT 0,
      doi_chieu TINYINT NOT NULL DEFAULT 0, doi_chieu_at VARCHAR(19) NULL,
      nguoi_tao VARCHAR(160) NOT NULL DEFAULT '', tao_at VARCHAR(19) NOT NULL DEFAULT '',
      nguoi_sua VARCHAR(160) NOT NULL DEFAULT '', sua_at VARCHAR(19) NULL,
      del_key INT NOT NULL DEFAULT 0, xoa_at VARCHAR(19) NULL, nguoi_xoa VARCHAR(160) NOT NULL DEFAULT '',
      UNIQUE KEY uq_so (chi_nhanh_id, so_ct, del_key),
      INDEX idx_ngay (chi_nhanh_id, del_key, ngay_ht), INDEX idx_tk (tk_id), INDEX idx_tk_den (tk_den_id)
    ) CHARACTER SET utf8mb4`);
    await db(`CREATE TABLE IF NOT EXISTS oms_kt_ct_dong (
      id INT AUTO_INCREMENT PRIMARY KEY, ct_id INT NOT NULL, stt INT NOT NULL DEFAULT 0,
      dien_giai VARCHAR(500) NOT NULL DEFAULT '', so_tien BIGINT NOT NULL DEFAULT 0,
      cp_khl TINYINT NOT NULL DEFAULT 0, khoan_muc VARCHAR(120) NOT NULL DEFAULT '',
      INDEX idx_ct (ct_id)
    ) CHARACTER SET utf8mb4`);
    // Tài khoản ngân hàng của từng chi nhánh (số dư đầu = số dư lúc bắt đầu dùng sổ OMS)
    await db(`CREATE TABLE IF NOT EXISTS oms_kt_tk (
      id INT AUTO_INCREMENT PRIMARY KEY, chi_nhanh_id INT NOT NULL DEFAULT 1,
      so_tk VARCHAR(40) NOT NULL, ngan_hang VARCHAR(160) NOT NULL DEFAULT '', chi_nhanh_nh VARCHAR(160) NOT NULL DEFAULT '',
      chu_tk VARCHAR(160) NOT NULL DEFAULT '', so_du_dau BIGINT NOT NULL DEFAULT 0, active TINYINT NOT NULL DEFAULT 1,
      INDEX idx_cn (chi_nhanh_id)
    ) CHARACTER SET utf8mb4`);
    // Đối tượng (khách hàng / nhà cung cấp / nhân viên / khác), dùng chung mọi chi nhánh
    await db(`CREATE TABLE IF NOT EXISTS oms_kt_dt (
      id INT AUTO_INCREMENT PRIMARY KEY, ma VARCHAR(50) NOT NULL, ten VARCHAR(255) NOT NULL,
      loai VARCHAR(10) NOT NULL DEFAULT 'khac', dia_chi VARCHAR(255) NOT NULL DEFAULT '',
      mst VARCHAR(20) NOT NULL DEFAULT '', sdt VARCHAR(30) NOT NULL DEFAULT '', active TINYINT NOT NULL DEFAULT 1,
      UNIQUE KEY uq_ma (ma)
    ) CHARACTER SET utf8mb4`);
    // Kiểm kê quỹ tiền mặt
    await db(`CREATE TABLE IF NOT EXISTS oms_kt_kiem_ke (
      id INT AUTO_INCREMENT PRIMARY KEY, chi_nhanh_id INT NOT NULL DEFAULT 1,
      ngay VARCHAR(10) NOT NULL, menh_gia TEXT, tong_dem BIGINT NOT NULL DEFAULT 0, so_sach BIGINT NOT NULL DEFAULT 0,
      ket_luan VARCHAR(500) NOT NULL DEFAULT '', thanh_vien VARCHAR(500) NOT NULL DEFAULT '', ct_id INT NOT NULL DEFAULT 0,
      nguoi VARCHAR(160) NOT NULL DEFAULT '', at VARCHAR(19) NOT NULL DEFAULT '', del_key INT NOT NULL DEFAULT 0,
      INDEX idx_cn (chi_nhanh_id, ngay)
    ) CHARACTER SET utf8mb4`);
    for (const sql of ["ALTER TABLE oms_kt_ct_dong ADD COLUMN hd_id INT NOT NULL DEFAULT 0", "ALTER TABLE oms_kt_ct_dong ADD INDEX idx_hd (hd_id)",
      "ALTER TABLE oms_kt_ct ADD COLUMN hd_goc_id INT NOT NULL DEFAULT 0", "ALTER TABLE oms_kt_ct ADD COLUMN gop_hd TINYINT NOT NULL DEFAULT 0"]) { try { await db(sql); } catch (e) { /* đã có */ } }
    // Kê khai hoá đơn + thuế GTGT đầu vào của phiếu chi / UNC "Chi mua ngoài có hóa đơn"
    await db(`CREATE TABLE IF NOT EXISTS oms_kt_ct_thue (
      id INT AUTO_INCREMENT PRIMARY KEY, ct_id INT NOT NULL, stt INT NOT NULL DEFAULT 0,
      dien_giai VARCHAR(500) NOT NULL DEFAULT '', co_hd TINYINT NOT NULL DEFAULT 1, pt_thue VARCHAR(6) NOT NULL DEFAULT '',
      tien_thue BIGINT NOT NULL DEFAULT 0, gia_tri BIGINT NOT NULL DEFAULT 0, ngay_hd VARCHAR(10) NOT NULL DEFAULT '',
      so_hd VARCHAR(30) NOT NULL DEFAULT '', ma_ncc VARCHAR(50) NOT NULL DEFAULT '', ten_ncc VARCHAR(255) NOT NULL DEFAULT '',
      mst_ncc VARCHAR(20) NOT NULL DEFAULT '', INDEX idx_ct (ct_id)
    ) CHARACTER SET utf8mb4`);
    await db(`CREATE TABLE IF NOT EXISTS oms_kt_log (
      id INT AUTO_INCREMENT PRIMARY KEY, ct_id INT NOT NULL, at VARCHAR(19) NOT NULL,
      nguoi VARCHAR(160) NOT NULL DEFAULT '', hanh_dong VARCHAR(40) NOT NULL, chi_tiet TEXT,
      INDEX idx_ct (ct_id)
    ) CHARACTER SET utf8mb4`);
  }
  const log = (ctId, req, hd, ct = '') => db('INSERT INTO oms_kt_log (ct_id, at, nguoi, hanh_dong, chi_tiet) VALUES (?,?,?,?,?)',
    [ctId, utcStr(), nguoi(req), hd, String(ct).slice(0, 4000)]).catch(e => console.error('[OMS KT] ghi lịch sử:', e.message));

  const cnOf = req => Number(req.query.cn ?? req.body?.cn) || 1;
  async function tonQuyDau(cn) {
    const [r] = await db('SELECT config_value FROM oms_config WHERE config_key=?', ['kt_ton_quy_dau_' + cn]);
    return Number(r?.config_value) || 0;
  }
  async function soDu(cn, denNgay = '') {
    const tks = await db('SELECT * FROM oms_kt_tk WHERE chi_nhanh_id=? ORDER BY active DESC, id', [cn]);
    const nhom = await db(`SELECT loai_ct, tk_id, tk_den_id, SUM(tong_tien) AS tong_tien FROM oms_kt_ct
      WHERE chi_nhanh_id=? AND del_key=0${denNgay ? ' AND ngay_ht<=?' : ''} GROUP BY loai_ct, tk_id, tk_den_id`, denNgay ? [cn, denNgay] : [cn]);
    const r = tinhSoDu(nhom, await tonQuyDau(cn), tks);
    return { tonQuy: r.tonQuy, tk: tks.map(t => ({ ...t, so_du_dau: Number(t.so_du_dau), so_du: r.tk[t.id] || 0 })),
      tongTk: tks.reduce((a, t) => a + (r.tk[t.id] || 0), 0) };
  }

  // ---- Danh sách chứng từ ----
  // so=tm: chứng từ tiền mặt. so=nh: chứng từ tiền gửi + phiếu thu / chi tiền mặt có đụng tài khoản (rút / gửi tiền).
  // tab=thu/chi: theo chiều tiền của sổ đang xem (phiếu chi "Gửi tiền vào ngân hàng" là tiền VÀO tài khoản).
  function dieuKien(req) {
    const q = req.query, cn = cnOf(req), w = ['c.chi_nhanh_id=?', 'c.del_key=0'], p = [cn];
    const so = q.so === 'nh' ? 'nh' : 'tm';
    const nhChieu = `(CASE WHEN c.so='nh' THEN c.chieu WHEN c.loai_ct='tm_thu_4' THEN 'chi' ELSE 'thu' END)`;
    if (so === 'tm') w.push("c.so='tm'");
    else w.push("(c.so='nh' OR c.loai_ct IN ('tm_thu_4','tm_chi_5'))");
    if (q.tab === 'thu' || q.tab === 'chi') { w.push((so === 'tm' ? 'c.chieu' : nhChieu) + '=?'); p.push(q.tab); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(q.since || '')) { w.push('c.ngay_ht>=?'); p.push(q.since); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(q.until || '')) { w.push('c.ngay_ht<=?'); p.push(q.until); }
    if (so === 'nh' && Number(q.tk)) { w.push('(c.tk_id=? OR c.tk_den_id=?)'); p.push(Number(q.tk), Number(q.tk)); }
    if (q.loai && LOAI_MAP[q.loai]) { w.push('c.loai_ct=?'); p.push(q.loai); }
    const tim = String(q.q || '').trim();
    if (tim) {
      w.push('(c.so_ct LIKE ? OR c.ly_do LIKE ? OR c.dt_ten LIKE ? OR c.dt_ma LIKE ? OR c.nguoi LIKE ? OR CAST(c.tong_tien AS CHAR)=?)');
      const like = '%' + tim.replace(/[%_]/g, m => '\\' + m) + '%';
      p.push(like, like, like, like, like, tim.replace(/\D/g, '') || '-');
    }
    return { sql: w.join(' AND '), p, nhChieu, so };
  }
  app.get('/oms/api/kt/ct', admin, wrap(async (req, res) => {
    await ensure();
    const { sql, p, nhChieu, so } = dieuKien(req);
    const size = Math.min(5000, Math.max(1, Number(req.query.size) || 20));
    const page = Math.max(1, Number(req.query.page) || 1);
    const [t] = await db(`SELECT COUNT(*) AS n, COALESCE(SUM(c.tong_tien),0) AS tong FROM oms_kt_ct c WHERE ${sql}`, p);
    const rows = await db(`SELECT c.*, ${nhChieu} AS chieu_nh, tk.so_tk, tk.ngan_hang, tk2.so_tk AS so_tk_den, tk2.ngan_hang AS ngan_hang_den
      FROM oms_kt_ct c LEFT JOIN oms_kt_tk tk ON tk.id=c.tk_id LEFT JOIN oms_kt_tk tk2 ON tk2.id=c.tk_den_id
      WHERE ${sql} ORDER BY c.ngay_ht DESC, c.id DESC LIMIT ? OFFSET ?`, [...p, size, (page - 1) * size]);
    res.json({ rows: rows.map(r => ({ ...r, tong_tien: Number(r.tong_tien), kieu: kieuCt(r.loai_ct).ten, ly_do_loai: LOAI_MAP[r.loai_ct]?.lyDo || '' })),
      total: Number(t.n), tong: Number(t.tong), so });
  }));
  app.get('/oms/api/kt/ct/:id', admin, wrap(async (req, res) => {
    await ensure();
    const [ct] = await db('SELECT * FROM oms_kt_ct WHERE id=?', [Number(req.params.id)]);
    if (!ct) return res.status(404).json({ error: 'Không tìm thấy chứng từ' });
    const dong = await db(`SELECT d.*, h.so_ct AS hd_so_ct, h.ngay_ht AS hd_ngay, h.so_hd AS hd_so_hd, h.tong_tt AS hd_tong, h.dt_ten AS hd_dt_ten
      FROM oms_kt_ct_dong d LEFT JOIN oms_kt_hd h ON h.id=d.hd_id WHERE d.ct_id=? ORDER BY d.stt, d.id`, [ct.id]).catch(() => db('SELECT * FROM oms_kt_ct_dong WHERE ct_id=? ORDER BY stt, id', [ct.id]));
    const lichSu = await db('SELECT at, nguoi, hanh_dong, chi_tiet FROM oms_kt_log WHERE ct_id=? ORDER BY id DESC LIMIT 100', [ct.id]);
    const thue = await db('SELECT * FROM oms_kt_ct_thue WHERE ct_id=? ORDER BY stt, id', [ct.id]);
    res.json({ ct: { ...ct, tong_tien: Number(ct.tong_tien), kieu: kieuCt(ct.loai_ct).ten },
      dong: dong.map(d => ({ ...d, so_tien: Number(d.so_tien) })), lichSu,
      thue: thue.map(x => ({ ...x, tien_thue: Number(x.tien_thue), gia_tri: Number(x.gia_tri) })) });
  }));
  async function soCtMoi(cn, loai) {
    const { tienTo } = kieuCt(loai);
    const ds = await db('SELECT so_ct FROM oms_kt_ct WHERE chi_nhanh_id=? AND del_key=0 AND so_ct LIKE ?', [cn, tienTo + '%']);
    return soCtKe(ds.map(r => r.so_ct), tienTo);
  }
  app.get('/oms/api/kt/so-ct-moi', admin, wrap(async (req, res) => {
    await ensure();
    if (!LOAI_MAP[req.query.loai]) return res.status(400).json({ error: 'Loại chứng từ không hợp lệ' });
    res.json({ so_ct: await soCtMoi(cnOf(req), req.query.loai) });
  }));

  // Thêm / sửa chứng từ. Số chứng từ để trống → tự sinh; trùng số tự sinh (2 người cùng lưu) → lấy số kế tiếp.
  app.post('/oms/api/kt/ct', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    let c;
    try { c = kiemTraCt(req.body || {}); } catch (e) { return res.status(400).json({ error: e.message }); }
    const cn = cnOf(req), id = Number(req.body.id) || 0;
    const [br] = await db('SELECT id FROM oms_branches WHERE id=?', [cn]);
    if (!br) return res.status(400).json({ error: 'Chi nhánh không tồn tại' });
    const tkIds = [c.tk_id, c.tk_den_id].filter(Boolean);
    if (tkIds.length) {
      const ok = await db(`SELECT id FROM oms_kt_tk WHERE chi_nhanh_id=? AND id IN (${tkIds.map(() => '?').join(',')})`, [cn, ...tkIds]);
      if (ok.length !== new Set(tkIds).size) return res.status(400).json({ error: 'Tài khoản ngân hàng không thuộc chi nhánh này' });
    }
    let cu = null, dongCu = [], thueCu = [];
    if (id) {
      [cu] = await db('SELECT * FROM oms_kt_ct WHERE id=? AND del_key=0', [id]);
      if (!cu) return res.status(404).json({ error: 'Chứng từ không còn (đã bị xoá?)' });
      if (Number(cu.chi_nhanh_id) !== cn) return res.status(400).json({ error: 'Không đổi chi nhánh của chứng từ được' });
      if (cu.so !== c.so || cu.chieu !== c.chieu) return res.status(400).json({ error: 'Không đổi được phiếu thu ↔ phiếu chi / tiền mặt ↔ tiền gửi; xoá rồi lập phiếu mới' });
      dongCu = await db('SELECT dien_giai, so_tien FROM oms_kt_ct_dong WHERE ct_id=? ORDER BY stt, id', [id]);
      thueCu = await db('SELECT pt_thue, tien_thue, so_hd, ten_ncc FROM oms_kt_ct_thue WHERE ct_id=? ORDER BY stt, id', [id]);
    }
    if (cu && Number(cu.hd_goc_id)) return res.status(400).json({ error: 'Phiếu này lập tự động từ chứng từ mua / bán hàng "thanh toán ngay": sửa ở chứng từ gốc' });
    if (LOAI_MAP[c.loai_ct].hd) {
      const loi = await hang.kiemTraThanhToan(cn, LOAI_MAP[c.loai_ct].hd, c.dong, id);
      if (loi) return res.status(400).json({ error: loi });
    }
    const tuSinh = !c.so_ct;
    const conn = await getPool().getConnection();
    let ctId = id;
    try {
      for (let lan = 0; ; lan++) {
        if (tuSinh) c.so_ct = await soCtMoi(cn, c.loai_ct);
        try {
          await conn.beginTransaction();
          const cot = ['so', 'chieu', 'loai_ct', 'so_ct', 'ngay_ht', 'ngay_ct', 'dt_ma', 'dt_ten', 'dia_chi', 'nguoi', 'ly_do', 'nv',
            'kem_theo', 'tham_chieu', 'tk_id', 'tk_den_id', 'tk_nhan', 'tong_tien', 'gop_hd'];
          if (id) {
            await conn.query(`UPDATE oms_kt_ct SET ${cot.map(k => k + '=?').join(', ')}, nguoi_sua=?, sua_at=? WHERE id=?`,
              [...cot.map(k => c[k]), nguoi(req), utcStr(), id]);
            await conn.query('DELETE FROM oms_kt_ct_dong WHERE ct_id=?', [id]);
            await conn.query('DELETE FROM oms_kt_ct_thue WHERE ct_id=?', [id]);
          } else {
            const [r] = await conn.query(`INSERT INTO oms_kt_ct (chi_nhanh_id, ${cot.join(', ')}, nguoi_tao, tao_at) VALUES (?, ${cot.map(() => '?').join(', ')}, ?, ?)`,
              [cn, ...cot.map(k => c[k]), nguoi(req), utcStr()]);
            ctId = r.insertId;
          }
          await conn.query('INSERT INTO oms_kt_ct_dong (ct_id, stt, dien_giai, so_tien, cp_khl, khoan_muc, hd_id) VALUES ?',
            [c.dong.map((d, i) => [ctId, i + 1, d.dien_giai, d.so_tien, d.cp_khl, d.khoan_muc, d.hd_id])]);
          if (c.thue.length) await conn.query('INSERT INTO oms_kt_ct_thue (ct_id, stt, dien_giai, co_hd, pt_thue, tien_thue, gia_tri, ngay_hd, so_hd, ma_ncc, ten_ncc, mst_ncc) VALUES ?',
            [c.thue.map((x, i) => [ctId, i + 1, x.dien_giai, x.co_hd, x.pt_thue, x.tien_thue, x.gia_tri, x.ngay_hd, x.so_hd, x.ma_ncc, x.ten_ncc, x.mst_ncc])]);
          await conn.commit();
          break;
        } catch (e) {
          await conn.rollback().catch(() => {});
          if (e.code === 'ER_DUP_ENTRY') {
            if (tuSinh && lan < 5) continue;
            return res.status(409).json({ error: `Số chứng từ ${c.so_ct} đã có. Đổi số khác hoặc để trống để tự sinh.` });
          }
          throw e;
        }
      }
    } finally { conn.release(); }
    if (!id) await log(ctId, req, 'Thêm', `${kieuCt(c.loai_ct).ten} ${c.so_ct}, ${c.ngay_ht}, ${c.tong_tien.toLocaleString('vi-VN')}đ, ${c.ly_do}`);
    else {
      const doi = [];
      const so = (k, ten, f = v => v) => { if (String(cu[k] ?? '') !== String(c[k] ?? '')) doi.push(`${ten}: ${f(cu[k]) || '(trống)'} → ${f(c[k]) || '(trống)'}`); };
      so('loai_ct', 'Loại', v => LOAI_MAP[v]?.ten || v); so('so_ct', 'Số CT'); so('ngay_ht', 'Ngày HT'); so('ngay_ct', 'Ngày CT');
      so('tong_tien', 'Số tiền', v => Number(v).toLocaleString('vi-VN')); so('dt_ten', 'Đối tượng'); so('nguoi', 'Người nộp/nhận');
      so('ly_do', 'Lý do'); so('nv', 'Nhân viên'); so('tk_id', 'TK'); so('tk_den_id', 'TK nhận');
      const dg = a => a.map(d => `${d.dien_giai}: ${Number(d.so_tien).toLocaleString('vi-VN')}`).join('; ');
      if (dg(dongCu) !== dg(c.dong)) doi.push(`Hạch toán: ${dg(dongCu)} → ${dg(c.dong)}`);
      const tg = a => a.map(x => `HĐ ${x.so_hd || '?'} ${x.ten_ncc || ''} thuế ${x.pt_thue || '-'}%: ${Number(x.tien_thue).toLocaleString('vi-VN')}`).join('; ');
      if (tg(thueCu) !== tg(c.thue)) doi.push(`Thuế: ${tg(thueCu) || '(trống)'} → ${tg(c.thue) || '(trống)'}`);
      await log(ctId, req, 'Sửa', doi.join('\n') || 'Lưu (không đổi)');
    }
    res.json({ ok: true, id: ctId, so_ct: c.so_ct });
  }));
  app.post('/oms/api/kt/ct/:id/xoa', admin, wrap(async (req, res) => {
    await ensure();
    const id = Number(req.params.id);
    const [ct] = await db('SELECT so_ct, tong_tien FROM oms_kt_ct WHERE id=? AND del_key=0', [id]);
    if (!ct) return res.status(404).json({ error: 'Chứng từ không còn' });
    const [goc] = await db('SELECT hd_goc_id FROM oms_kt_ct WHERE id=?', [id]);
    if (Number(goc?.hd_goc_id)) return res.status(400).json({ error: 'Phiếu này lập tự động từ chứng từ mua / bán hàng "thanh toán ngay": xoá hoặc đổi sang "chưa thanh toán" ở chứng từ gốc' });
    await db('UPDATE oms_kt_ct SET del_key=id, xoa_at=?, nguoi_xoa=? WHERE id=? AND del_key=0', [utcStr(), nguoi(req), id]);
    await db('UPDATE oms_kt_kiem_ke SET ct_id=0 WHERE ct_id=?', [id]);
    await log(id, req, 'Xoá', `${ct.so_ct}, ${Number(ct.tong_tien).toLocaleString('vi-VN')}đ`);
    res.json({ ok: true });
  }));

  // ---- Số dư, danh mục ----
  app.get('/oms/api/kt/init', admin, wrap(async (req, res) => {
    await ensure();
    const cn = cnOf(req);
    const [branches, nv, sd] = await Promise.all([
      db('SELECT id, ten, ma_so_thue FROM oms_branches ORDER BY id'),
      db("SELECT DISTINCT ho_ten FROM oms_users WHERE active=1 AND ho_ten<>'' ORDER BY ho_ten"),
      soDu(cn),
    ]);
    res.json({ branches, loai: LOAI_CT, nv: nv.map(r => r.ho_ten), soDu: sd, tonQuyDau: await tonQuyDau(cn), homNay: homNayVN(), at: utcStr() });
  }));
  app.get('/oms/api/kt/so-du', admin, wrap(async (req, res) => {
    await ensure();
    const den = /^\d{4}-\d{2}-\d{2}$/.test(req.query.den || '') ? req.query.den : '';
    res.json({ ...(await soDu(cnOf(req), den)), at: utcStr() });
  }));
  app.post('/oms/api/kt/ton-quy-dau', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const cn = cnOf(req), v = tienSo(req.body?.so), cu = await tonQuyDau(cn);
    await db('INSERT INTO oms_config (config_key, config_value) VALUES (?,?) ON DUPLICATE KEY UPDATE config_value=VALUES(config_value)', ['kt_ton_quy_dau_' + cn, String(v)]);
    await log(0, req, 'Tồn quỹ đầu', `Chi nhánh ${cn}: ${cu.toLocaleString('vi-VN')} → ${v.toLocaleString('vi-VN')}`);
    res.json({ ok: true });
  }));
  app.post('/oms/api/kt/tk', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const b = req.body || {}, cn = cnOf(req), id = Number(b.id) || 0;
    const v = { so_tk: s(b.so_tk, 40), ngan_hang: s(b.ngan_hang, 160), chi_nhanh_nh: s(b.chi_nhanh_nh, 160), chu_tk: s(b.chu_tk, 160),
      so_du_dau: tienSo(b.so_du_dau), active: b.active === 0 || b.active === false ? 0 : 1 };
    if (!v.so_tk) return res.status(400).json({ error: 'Chưa nhập số tài khoản' });
    const [trung] = await db('SELECT id FROM oms_kt_tk WHERE chi_nhanh_id=? AND so_tk=? AND id<>?', [cn, v.so_tk, id]);
    if (trung) return res.status(409).json({ error: 'Số tài khoản đã có' });
    if (id) await db('UPDATE oms_kt_tk SET so_tk=?, ngan_hang=?, chi_nhanh_nh=?, chu_tk=?, so_du_dau=?, active=? WHERE id=? AND chi_nhanh_id=?',
      [v.so_tk, v.ngan_hang, v.chi_nhanh_nh, v.chu_tk, v.so_du_dau, v.active, id, cn]);
    else await db('INSERT INTO oms_kt_tk (chi_nhanh_id, so_tk, ngan_hang, chi_nhanh_nh, chu_tk, so_du_dau, active) VALUES (?,?,?,?,?,?,?)',
      [cn, v.so_tk, v.ngan_hang, v.chi_nhanh_nh, v.chu_tk, v.so_du_dau, v.active]);
    await log(0, req, id ? 'Sửa TK' : 'Thêm TK', `${v.so_tk} ${v.ngan_hang}, số dư đầu ${v.so_du_dau.toLocaleString('vi-VN')}${v.active ? '' : ', ngừng dùng'}`);
    res.json({ ok: true });
  }));
  app.get('/oms/api/kt/dt', admin, wrap(async (req, res) => {
    await ensure();
    const tim = String(req.query.q || '').trim(), loai = String(req.query.loai || '');
    const w = ['active=1'], p = [];
    if (tim) { w.push('(ma LIKE ? OR ten LIKE ? OR sdt LIKE ? OR mst LIKE ?)'); const l = '%' + tim + '%'; p.push(l, l, l, l); }
    if (['kh', 'ncc', 'nv', 'khac'].includes(loai)) { w.push('loai=?'); p.push(loai); }
    res.json({ rows: await db(`SELECT * FROM oms_kt_dt WHERE ${w.join(' AND ')} ORDER BY ma LIMIT ?`, [...p, Math.min(500, Number(req.query.limit) || 30)]) });
  }));
  app.post('/oms/api/kt/dt', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const b = req.body || {}, id = Number(b.id) || 0;
    const v = { ma: s(b.ma, 50).toUpperCase(), ten: s(b.ten, 255), loai: ['kh', 'ncc', 'nv', 'khac'].includes(b.loai) ? b.loai : 'khac',
      dia_chi: s(b.dia_chi, 255), mst: s(b.mst, 20), sdt: s(b.sdt, 30), active: b.active === 0 || b.active === false ? 0 : 1 };
    if (!v.ma || !v.ten) return res.status(400).json({ error: 'Cần nhập Mã và Tên đối tượng' });
    try {
      if (id) await db('UPDATE oms_kt_dt SET ma=?, ten=?, loai=?, dia_chi=?, mst=?, sdt=?, active=? WHERE id=?', [v.ma, v.ten, v.loai, v.dia_chi, v.mst, v.sdt, v.active, id]);
      else await db('INSERT INTO oms_kt_dt (ma, ten, loai, dia_chi, mst, sdt) VALUES (?,?,?,?,?,?)', [v.ma, v.ten, v.loai, v.dia_chi, v.mst, v.sdt]);
    } catch (e) { if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: `Mã ${v.ma} đã có` }); throw e; }
    const [row] = await db('SELECT * FROM oms_kt_dt WHERE ma=?', [v.ma]);
    res.json({ ok: true, row });
  }));

  // ---- Kiểm kê quỹ tiền mặt ----
  app.get('/oms/api/kt/kiem-ke', admin, wrap(async (req, res) => {
    await ensure();
    const rows = await db(`SELECT k.*, c.so_ct FROM oms_kt_kiem_ke k LEFT JOIN oms_kt_ct c ON c.id=k.ct_id AND c.del_key=0
      WHERE k.chi_nhanh_id=? AND k.del_key=0 ORDER BY k.ngay DESC, k.id DESC LIMIT 500`, [cnOf(req)]);
    res.json({ rows: rows.map(r => ({ ...r, tong_dem: Number(r.tong_dem), so_sach: Number(r.so_sach), menh_gia: JSON.parse(r.menh_gia || '{}') })) });
  }));
  app.post('/oms/api/kt/kiem-ke', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const b = req.body || {}, cn = cnOf(req), id = Number(b.id) || 0;
    if (!ngayOk(b.ngay)) return res.status(400).json({ error: 'Ngày kiểm kê không hợp lệ' });
    const mg = {};
    for (const [k, v] of Object.entries(b.menh_gia || {})) { const n = Math.max(0, parseInt(v) || 0); if (Number(k) > 0 && n) mg[Number(k)] = n; }
    const tong = Object.entries(mg).reduce((a, [k, v]) => a + Number(k) * v, 0);
    const soSach = (await soDu(cn, b.ngay)).tonQuy;
    const vals = [b.ngay, JSON.stringify(mg), tong, soSach, s(b.ket_luan, 500), s(b.thanh_vien, 500)];
    if (id) await db('UPDATE oms_kt_kiem_ke SET ngay=?, menh_gia=?, tong_dem=?, so_sach=?, ket_luan=?, thanh_vien=? WHERE id=? AND chi_nhanh_id=?', [...vals, id, cn]);
    else await db('INSERT INTO oms_kt_kiem_ke (chi_nhanh_id, ngay, menh_gia, tong_dem, so_sach, ket_luan, thanh_vien, nguoi, at) VALUES (?,?,?,?,?,?,?,?,?)',
      [cn, ...vals, nguoi(req), utcStr()]);
    res.json({ ok: true, tong_dem: tong, so_sach: soSach });
  }));
  app.post('/oms/api/kt/kiem-ke/:id/xoa', admin, wrap(async (req, res) => {
    await ensure();
    await db('UPDATE oms_kt_kiem_ke SET del_key=id WHERE id=?', [Number(req.params.id)]);
    res.json({ ok: true });
  }));
  // Gắn phiếu xử lý chênh lệch vào lần kiểm kê
  app.post('/oms/api/kt/kiem-ke/:id/ct', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    await db('UPDATE oms_kt_kiem_ke SET ct_id=? WHERE id=?', [Number(req.body?.ct_id) || 0, Number(req.params.id)]);
    res.json({ ok: true });
  }));

  // ---- Đối chiếu ngân hàng ----
  // Chứng từ của 1 tài khoản trong kỳ + số dư sổ đầu / cuối kỳ; kế toán tick từng dòng khớp sao kê.
  app.get('/oms/api/kt/doi-chieu', admin, wrap(async (req, res) => {
    await ensure();
    const cn = cnOf(req), tk = Number(req.query.tk) || 0;
    const tu = /^\d{4}-\d{2}-\d{2}$/.test(req.query.since || '') ? req.query.since : '0000-00-00';
    const den = /^\d{4}-\d{2}-\d{2}$/.test(req.query.until || '') ? req.query.until : '9999-12-31';
    if (!tk) return res.json({ rows: [] });
    const truoc = new Date(Date.parse(tu + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
    const dau = tu === '0000-00-00' ? null : (await soDu(cn, truoc)).tk.find(t => t.id === tk);
    const cuoi = (await soDu(cn, den)).tk.find(t => t.id === tk);
    const rows = await db(`SELECT id, so_ct, ngay_ht, loai_ct, ly_do, dt_ten, tong_tien, tk_id, tk_den_id, doi_chieu, doi_chieu_at FROM oms_kt_ct
      WHERE chi_nhanh_id=? AND del_key=0 AND (tk_id=? OR tk_den_id=?) AND ngay_ht BETWEEN ? AND ? ORDER BY ngay_ht, id`, [cn, tk, tk, tu, den]);
    res.json({
      dauKy: dau ? dau.so_du : (cuoi ? cuoi.so_du_dau : 0), cuoiKy: cuoi ? cuoi.so_du : 0,
      rows: rows.map(r => {
        const so = anhHuong(r).filter(a => a.tk === tk).reduce((a, x) => a + x.so, 0);
        return { ...r, tong_tien: Number(r.tong_tien), thu: so > 0 ? so : 0, chi: so < 0 ? -so : 0, kieu: kieuCt(r.loai_ct).ten };
      }),
    });
  }));
  app.post('/oms/api/kt/doi-chieu', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const ids = (req.body?.ids || []).map(Number).filter(Boolean).slice(0, 5000);
    if (!ids.length) return res.json({ ok: true });
    const v = req.body.val ? 1 : 0;
    await db(`UPDATE oms_kt_ct SET doi_chieu=?, doi_chieu_at=? WHERE chi_nhanh_id=? AND id IN (${ids.map(() => '?').join(',')})`,
      [v, v ? utcStr() : null, cnOf(req), ...ids]);
    res.json({ ok: true });
  }));

  // ---- Mua hàng, Bán hàng, Kho (đợt 2, oms-ke-toan-hang.js) ----
  const hang = mountKeToanHang(app, { db, getPool, admin, jsonParser, wrap, ensure, nguoi, utcStr, log, cnOf, soCtMoiCt: soCtMoi, misa });
  // ---- Báo cáo / sổ (oms-ke-toan-bao-cao.js) ----
  mountKeToanBaoCao(app, { db, admin, jsonParser, wrap, ensure: async () => { await ensure(); await hang.ensure(); }, cnOf });
}
