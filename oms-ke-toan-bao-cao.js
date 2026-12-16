// =====================================================================
//  KẾ TOÁN OMS — BÁO CÁO / SỔ (oms-ke-toan-bao-cao.js)
//  Người dùng yêu cầu 11/12/2026: trang báo cáo "đủ các loại sổ" như AMIS Kế toán HKD (RP/ReportList):
//  Báo cáo theo chế độ (Thông tư 152/2025: S2b, S2c, S2d, S2e, S3a; Thông tư 88/2021: S1–S7) + Báo cáo quản trị.
//  Mọi số tính từ sổ riêng của OMS (oms_kt_ct, oms_kt_hd), không đọc MISA. Chỉ admin OMS.
//  lapBaoCao() là hàm thuần (có test): nhận dữ liệu đã đọc + tham số → bảng (cột, dòng, nhóm, dòng cộng).
// =====================================================================
import { LOAI_MAP, anhHuong, kieuCt } from './oms-ke-toan.js';
import { LOAI_HANG_MAP, tinhGiaXuat } from './oms-ke-toan-hang.js';

const boDau = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
const ngayOk = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !isNaN(Date.parse(v + 'T00:00:00Z'));
const r3 = x => Math.round(x * 1000) / 1000;
const iso = (Y, M, D) => new Date(Date.UTC(Y, M - 1, D)).toISOString().slice(0, 10);
const themNgay = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const soNgay = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const dmy = d => d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '';

// ---- Danh mục báo cáo (tên + nhóm như MISA) ----
// nhom: tt152 / tt88 / qt (quản trị); muc: mục trong tab quản trị; tham: tham số trên hộp "Chọn tham số"
export const BAO_CAO = [
  { ma: 's2b', nhom: 'tt152', ten: 'S2b-HKD: Sổ doanh thu bán hàng hóa, dịch vụ', mau: 'S2b-HKD' },
  { ma: 's2c', nhom: 'tt152', ten: 'S2c-HKD: Sổ chi tiết doanh thu, chi phí', mau: 'S2c-HKD', tham: ['tncn'] },
  { ma: 's2d', nhom: 'tt152', ten: 'S2d-HKD: Sổ chi tiết vật liệu, dụng cụ, sản phẩm, hàng hóa', mau: 'S2d-HKD', tham: ['kho', 'sp', 'hien'] },
  { ma: 's2e', nhom: 'tt152', ten: 'S2e-HKD: Sổ chi tiết tiền', mau: 'S2e-HKD', tham: ['theoLap'] },
  { ma: 's3a', nhom: 'tt152', ten: 'S3a-HKD: Sổ theo dõi nghĩa vụ thuế khác', mau: 'S3a-HKD' },
  { ma: 's1', nhom: 'tt88', ten: 'S1-HKD: Sổ chi tiết doanh thu bán hàng hóa, dịch vụ', mau: 'S1-HKD' },
  { ma: 's2', nhom: 'tt88', ten: 'S2-HKD: Sổ chi tiết vật liệu, dụng cụ, sản phẩm, hàng hóa', mau: 'S2-HKD', tham: ['kho', 'sp', 'hien'] },
  { ma: 's3', nhom: 'tt88', ten: 'S3-HKD: Sổ chi phí sản xuất, kinh doanh', mau: 'S3-HKD' },
  { ma: 's4', nhom: 'tt88', ten: 'S4-HKD: Sổ theo dõi tình hình thực hiện nghĩa vụ thuế với NSNN', mau: 'S4-HKD' },
  { ma: 's5', nhom: 'tt88', ten: 'S5-HKD: Sổ theo dõi tình hình thanh toán tiền lương và các khoản nộp theo lương của người lao động', mau: 'S5-HKD' },
  { ma: 's6', nhom: 'tt88', ten: 'S6-HKD: Sổ quỹ tiền mặt', mau: 'S6-HKD' },
  { ma: 's7', nhom: 'tt88', ten: 'S7-HKD: Sổ tiền gửi ngân hàng', mau: 'S7-HKD', tham: ['tk'] },
  { ma: 'bk_nh', nhom: 'qt', muc: 'Tiền gửi', ten: 'Bảng kê số dư ngân hàng' },
  { ma: 'mua_ct', nhom: 'qt', muc: 'Mua hàng', ten: 'Sổ chi tiết mua hàng' },
  { ma: 'mua_mh', nhom: 'qt', muc: 'Mua hàng', ten: 'Tổng hợp mua hàng theo mặt hàng' },
  { ma: 'tra_th', nhom: 'qt', muc: 'Mua hàng', ten: 'Tổng hợp công nợ phải trả nhà cung cấp' },
  { ma: 'tra_hd', nhom: 'qt', muc: 'Mua hàng', ten: 'Chi tiết công nợ phải trả theo hóa đơn' },
  { ma: 'tra_tuoi', nhom: 'qt', muc: 'Mua hàng', ten: 'Phân tích công nợ phải trả theo tuổi nợ' },
  { ma: 'ban_ct', nhom: 'qt', muc: 'Bán hàng', ten: 'Sổ chi tiết bán hàng' },
  { ma: 'ban_kh', nhom: 'qt', muc: 'Bán hàng', ten: 'Tổng hợp bán hàng theo khách hàng' },
  { ma: 'ban_mh', nhom: 'qt', muc: 'Bán hàng', ten: 'Tổng hợp bán hàng theo mặt hàng' },
  { ma: 'ban_nv', nhom: 'qt', muc: 'Bán hàng', ten: 'Tổng hợp bán hàng theo nhân viên' },
  { ma: 'thu_th', nhom: 'qt', muc: 'Bán hàng', ten: 'Tổng hợp công nợ phải thu khách hàng' },
  { ma: 'thu_hd', nhom: 'qt', muc: 'Bán hàng', ten: 'Chi tiết công nợ phải thu theo hóa đơn' },
  { ma: 'thu_tuoi', nhom: 'qt', muc: 'Bán hàng', ten: 'Phân tích công nợ phải thu theo tuổi nợ' },
  { ma: 'xk_ban', nhom: 'qt', muc: 'Bán hàng', ten: 'Tổng hợp xuất kho bán hàng', tham: ['kho'] },
  { ma: 'ton_th', nhom: 'qt', muc: 'Kho', ten: 'Tổng hợp tồn kho', tham: ['kho'] },
  { ma: 'ton_cheo', nhom: 'qt', muc: 'Kho', ten: 'Tổng hợp tồn trên nhiều kho (Dạng bảng chéo)' },
  { ma: 'kho_s2d', alias: 's2d', nhom: 'qt', muc: 'Kho', ten: 'Sổ chi tiết vật liệu, dụng cụ, sản phẩm, hàng hóa', tham: ['kho', 'sp', 'hien'] },
  { ma: 'cp_qt', alias: 's3', nhom: 'qt', muc: 'Khác', ten: 'Sổ chi phí sản xuất, kinh doanh (Mẫu quản trị)' },
  { ma: 'kqkd', nhom: 'qt', muc: 'Khác', ten: 'Báo cáo kết quả hoạt động kinh doanh' },
  { ma: 'tk_cp', nhom: 'qt', muc: 'Khác', ten: 'Báo cáo thống kê chi phí' },
];
export const BAO_CAO_MAP = Object.fromEntries(BAO_CAO.map(b => [b.ma, b]));

// ---- Ngành nghề (thuế khoán HKD): mã 101–104 ở ô "Nhóm ngành nghề" dòng bán hàng; trống = 101 ----
export const NGANH = {
  101: { cha: 'Phân phối, cung cấp hàng hóa', con: 'Hoạt động bán buôn, bán lẻ các loại hàng hóa (trừ giá trị hàng hóa đại lý bán đúng giá hưởng hoa hồng)', gtgt: 1, tncn88: 0.5 },
  102: { cha: 'Dịch vụ, xây dựng không bao thầu nguyên vật liệu', con: 'Dịch vụ, xây dựng không bao thầu nguyên vật liệu', gtgt: 5, tncn88: 2 },
  103: { cha: 'Sản xuất, vận tải, dịch vụ có gắn với hàng hóa, xây dựng có bao thầu nguyên vật liệu', con: 'Sản xuất, vận tải, dịch vụ có gắn với hàng hóa, xây dựng có bao thầu nguyên vật liệu', gtgt: 3, tncn88: 1.5 },
  104: { cha: 'Hoạt động kinh doanh khác', con: 'Hoạt động kinh doanh khác', gtgt: 2, tncn88: 1 },
};
export const nganhOf = t => { const m = String(t || '').match(/\b(10[1-4])\b/); return m ? Number(m[1]) : 101; };

// ---- Khoản mục chi phí (S2c TT152 / Báo cáo KQHĐKD của MISA) ----
export const KHOAN_MUC = [
  ['nvl', 'Chi phí nguyên liệu, vật liệu, nhiên liệu, năng lượng, hàng hóa sử dụng vào sản xuất, kinh doanh'],
  ['luong', 'Chi phí tiền lương, tiền công, phụ cấp, bảo hiểm cho người lao động'],
  ['kh', 'Chi phí khấu hao tài sản cố định'],
  ['dv', 'Chi phí dịch vụ mua ngoài như điện, nước, điện thoại, internet, vận chuyển, thuê tài sản, sửa chữa, bảo dưỡng'],
  ['lv', 'Chi phí lãi vay'],
  ['khac', 'Các khoản chi khác phục vụ trực tiếp hoạt động sản xuất, kinh doanh'],
];
const KM_TEN = Object.fromEntries(KHOAN_MUC);
// Ô "Khoản mục" của phiếu chi là chữ tự nhập → đoán khoản mục theo từ khoá (khớp đúng tên thì dùng luôn)
export function kmOf(text, loai = '') {
  if (/_chi_(luong|bh)$/.test(loai)) return 'luong';
  const exact = KHOAN_MUC.find(k => k[1] === String(text || '').trim()); if (exact) return exact[0];
  const t = boDau(text);
  if (!t) return 'khac';
  if (/luong|tien cong|cong nhan|nhan cong|phu cap|bao hiem|bhxh|thuong nhan vien/.test(t)) return 'luong';
  if (/khau hao/.test(t)) return 'kh';
  if (/lai vay/.test(t)) return 'lv';
  if (/dien|nuoc|vien thong|internet|wifi|van chuyen|ship|giao hang|thue (mat bang|nha|kho|cua hang|xe)|mat bang|sua chua|bao duong|quang cao|dich vu|cuoc/.test(t)) return 'dv';
  if (/nguyen lieu|vat lieu|nhien lieu|xang|dau|hang hoa|bao bi/.test(t)) return 'nvl';
  return 'khac';
}
// Cột của S3-HKD (TT 88)
const S3_COT = [['nc', 'Chi phí nhân công'], ['dien', 'Chi phí điện'], ['nuoc', 'Chi phí nước'], ['vt', 'Chi phí viễn thông'],
  ['thue', 'Chi phí thuê kho bãi, mặt bằng kinh doanh'], ['ql', 'Chi phí quản lý (văn phòng phẩm, công cụ, dụng cụ...)'], ['khac', 'Chi phí khác']];
export function s3CotOf(text, loai = '') {
  if (/_chi_(luong|bh)$/.test(loai)) return 'nc';
  const t = boDau(text);
  if (/luong|tien cong|nhan cong|phu cap|bao hiem|bhxh/.test(t)) return 'nc';
  if (/dien thoai|vien thong|internet|wifi/.test(t)) return 'vt';
  if (/\bdien\b/.test(t)) return 'dien';
  if (/\bnuoc\b/.test(t)) return 'nuoc';
  if (/thue (kho|mat bang|nha|cua hang)|mat bang|kho bai/.test(t)) return 'thue';
  if (/van phong pham|cong cu|dung cu|quan ly/.test(t)) return 'ql';
  return 'khac';
}
// Phiếu chi / ủy nhiệm chi tính là chi phí (S2c, S3, KQHĐKD, thống kê chi phí)
export const CT_CHI_PHI = new Set(['tm_chi_4', 'tm_chi_6', 'nh_chi_5', 'nh_chi_6', 'tm_chi_luong', 'nh_chi_luong', 'tm_chi_bh', 'nh_chi_bh']);

// ---- Kỳ ----
export function kyTen(since, until) {
  if (!since || !until) return since ? `Từ ngày ${dmy(since)}` : until ? `Đến ngày ${dmy(until)}` : 'Tất cả';
  const [y1, m1, d1] = since.split('-').map(Number), [y2, m2] = until.split('-').map(Number);
  const cuoiThang = iso(y2, m2 + 1, 0) === until;
  if (d1 === 1 && cuoiThang && y1 === y2) {
    if (m1 === m2) return `Tháng ${m1} năm ${y1}`;
    if (m1 === 1 && m2 === 12) return `Năm ${y1}`;
    if ((m1 - 1) % 3 === 0 && m2 === m1 + 2) return `Quý ${(m1 + 2) / 3} năm ${y1}`;
  }
  return `Từ ngày ${dmy(since)} đến ngày ${dmy(until)}`;
}
// Kỳ trước (cùng độ dài; trọn tháng thì lùi đúng số tháng) và cùng kỳ năm trước
export function kyTruoc(since, until) {
  const [y1, m1, d1] = since.split('-').map(Number), [y2, m2] = until.split('-').map(Number);
  if (d1 === 1 && iso(y2, m2 + 1, 0) === until) {
    const n = (y2 - y1) * 12 + (m2 - m1) + 1;
    return [iso(y1, m1 - n, 1), iso(y1, m1, 0)];
  }
  const n = soNgay(since, until) + 1;
  return [themNgay(since, -n), themNgay(since, -1)];
}
export function cungKyNamTruoc(since, until) {
  const lui = d => { const [y, m, dd] = d.split('-').map(Number); const last = new Date(Date.UTC(y - 1, m, 0)).getUTCDate(); return iso(y - 1, m, Math.min(dd, last)); };
  return [lui(since), lui(until)];
}

// =====================================================================
//  Chuẩn bị dữ liệu dùng chung
//  D = { ct, ctDong, hd, hdDong, tks, tonQuyDau, sps, khos }
//  (ct / hd: chứng từ chưa xoá của chi nhánh, ngày hạch toán ≤ "đến ngày"; dòng của các chứng từ đó)
// =====================================================================
export function chuanBi(D) {
  if (D._x) return D._x;
  const hdBy = new Map(D.hd.map(h => [Number(h.id), h]));
  const ctBy = new Map(D.ct.map(c => [Number(c.id), c]));
  const hdLines = new Map(), ctLines = new Map(), ctThue = new Map();
  for (const x of D.ctThue || []) { const k = Number(x.ct_id); if (!ctThue.has(k)) ctThue.set(k, []); ctThue.get(k).push(x); }
  for (const v of ctThue.values()) v.sort((x, y) => (x.stt - y.stt) || (x.id - y.id));
  for (const d of D.hdDong) { const k = Number(d.hd_id); if (!hdLines.has(k)) hdLines.set(k, []); hdLines.get(k).push(d); }
  for (const d of D.ctDong) { const k = Number(d.ct_id); if (!ctLines.has(k)) ctLines.set(k, []); ctLines.get(k).push(d); }
  for (const a of [hdLines, ctLines]) for (const v of a.values()) v.sort((x, y) => (x.stt - y.stt) || (x.id - y.id));
  // Giá vốn tính mới (bình quân tức thời) theo dòng
  const mvRows = [];
  for (const d of D.hdDong) {
    const h = hdBy.get(Number(d.hd_id));
    if (!h || !Number(d.product_id) || h.loai_ct === 'mua_dv') continue;
    mvRows.push({ id: d.id, hd_id: d.hd_id, product_id: d.product_id, kho_id: d.kho_id, so_luong: Number(d.so_luong), thanh_tien: Number(d.thanh_tien), ck_tien: Number(d.ck_tien), kho_den_id: h.kho_den_id, loai_ct: h.loai_ct, ngay_ht: h.ngay_ht });
  }
  const { moves, gia } = tinhGiaXuat(mvRows);
  const giaVon = h => (hdLines.get(Number(h.id)) || []).reduce((a, d) => a + (gia[d.id] !== undefined ? gia[d.id] : 0), 0);
  // Thanh toán theo hoá đơn + trả lại hàng → công nợ
  const tt = new Map(); // hd_id → [{ngay, tien, ct}]
  for (const d of D.ctDong) {
    if (!Number(d.hd_id)) continue;
    const c = ctBy.get(Number(d.ct_id)); if (!c) continue;
    const k = Number(d.hd_id); if (!tt.has(k)) tt.set(k, []);
    tt.get(k).push({ ngay: c.ngay_ht, tien: Number(d.so_tien), ct: c, loai: 'tt' });
  }
  for (const h of D.hd) {
    if (!h.nhom.startsWith('tra_') || !Number(h.hd_lq_id)) continue;
    const k = Number(h.hd_lq_id); if (!tt.has(k)) tt.set(k, []);
    tt.get(k).push({ ngay: h.ngay_ht, tien: Number(h.tong_tt), hd: h, loai: 'tra' });
  }
  const sp = new Map((D.sps || []).map(p => [Number(p.id), p]));
  const kho = new Map((D.khos || []).map(k => [Number(k.id), k]));
  return (D._x = { hdBy, ctBy, hdLines, ctLines, ctThue, moves, gia, giaVon, tt, sp, kho });
}
const trong = (d, since, until) => (!since || d >= since) && (!until || d <= until);
const dtKey = o => String(o.dt_ma || '').trim() || String(o.dt_ten || '').trim() || '(Không có đối tượng)';

// Doanh thu: mỗi chứng từ bán / trả lại × ngành nghề
export function dongDoanhThu(D, since, until) {
  const X = chuanBi(D), out = [];
  for (const h of D.hd) {
    if ((h.nhom !== 'ban' && h.nhom !== 'tra_ban') || !trong(h.ngay_ht, since, until)) continue;
    const dau = h.nhom === 'ban' ? 1 : -1, theoNganh = {};
    for (const d of X.hdLines.get(Number(h.id)) || []) {
      const n = nganhOf(d.nhom_nn);
      theoNganh[n] = (theoNganh[n] || 0) + Number(d.thanh_tien) - Number(d.ck_tien);
    }
    for (const [n, v] of Object.entries(theoNganh)) {
      const so = h.so_hd || h.so_ct;
      out.push({ h, nganh: Number(n), tien: dau * v, so, ngay: h.ngay_ht,
        dien_giai: h.nhom === 'ban' ? `Bán hàng ${h.dt_ten || ''}${h.so_hd ? ' theo hóa đơn số ' + h.so_hd : ''}`.trim() : `Hàng bán bị trả lại ${h.dt_ten || ''}`.trim() });
    }
  }
  return out.sort((a, b) => a.ngay.localeCompare(b.ngay) || String(a.so).localeCompare(String(b.so)) || a.h.id - b.h.id);
}
// Chi phí: giá vốn hàng bán, mua dịch vụ không qua kho, phiếu chi chi phí. khl = chi phí không hợp lý
export function dongChiPhi(D, since, until) {
  const X = chuanBi(D), out = [];
  for (const h of D.hd) {
    if (!trong(h.ngay_ht, since, until)) continue;
    if (h.nhom === 'ban' || h.nhom === 'tra_ban' || h.loai_ct === 'xk_2') {
      const gv = X.giaVon(h); if (!gv) continue;
      const ban = h.nhom === 'ban';
      out.push({ ngay: h.ngay_ht, so: h.so_kho || h.so_ct, km: 'nvl', s3: null, khl: 0, tien: (h.nhom === 'tra_ban' ? -1 : 1) * gv, dt: h.dt_ten, ref: { hd: h.id },
        dien_giai: ban ? `Xuất kho bán hàng ${h.dt_ten || ''}${h.so_hd ? ' theo hóa đơn số ' + h.so_hd : ''}`.trim() : h.nhom === 'tra_ban' ? `Nhập kho hàng bán bị trả lại ${h.dt_ten || ''}`.trim() : h.dien_giai });
    } else if (h.loai_ct === 'mua_dv') {
      for (const d of X.hdLines.get(Number(h.id)) || []) {
        const v = Number(d.thanh_tien) - Number(d.ck_tien) + Number(d.tien_thue); if (!v) continue;
        out.push({ ngay: h.ngay_ht, so: h.so_ct, km: kmOf(d.ten_hang) === 'khac' ? 'dv' : kmOf(d.ten_hang), s3: s3CotOf(d.ten_hang), khl: Number(d.cp_khl) ? 1 : 0, tien: v, dt: h.dt_ten, ref: { hd: h.id },
          dien_giai: `${d.ten_hang}${h.dt_ten ? ' - ' + h.dt_ten : ''}` });
      }
    }
  }
  for (const c of D.ct) {
    if (!CT_CHI_PHI.has(c.loai_ct) || !trong(c.ngay_ht, since, until)) continue;
    const ls = X.ctLines.get(Number(c.id)) || [], thue = thueTheoDong(c, ls, X.ctThue.get(Number(c.id)) || []);
    for (const [i, d] of ls.entries()) {
      const v = Number(d.so_tien) + thue[i]; if (!v) continue;
      const txt = d.khoan_muc || d.dien_giai || c.ly_do;
      out.push({ ngay: c.ngay_ht, so: c.so_ct, km: kmOf(d.khoan_muc || d.dien_giai, c.loai_ct), s3: s3CotOf(txt, c.loai_ct), khl: Number(d.cp_khl) ? 1 : 0, tien: v, dt: c.dt_ten, ref: { ct: c.id },
        dien_giai: d.dien_giai || c.ly_do, khoan_muc: d.khoan_muc });
    }
  }
  return out.sort((a, b) => a.ngay.localeCompare(b.ngay) || String(a.so).localeCompare(String(b.so)));
}
// Thuế GTGT đầu vào (tab Kê khai hoá đơn của "Chi mua ngoài có hóa đơn") cộng vào chi phí từng dòng hạch toán:
// HKD không khấu trừ thuế đầu vào (như mua dịch vụ ở chứng từ mua hàng). Không gộp: dòng thuế thứ i ↔ dòng hạch toán thứ i;
// gộp nhiều hoá đơn: chia tổng thuế theo tỉ lệ số tiền các dòng.
export function thueTheoDong(c, ls, thue) {
  const out = ls.map(() => 0), tong = thue.reduce((a, x) => a + (Number(x.tien_thue) || 0), 0);
  if (!tong || !ls.length) return out;
  if (!Number(c.gop_hd)) { thue.forEach((x, i) => { if (i < out.length) out[i] += Number(x.tien_thue) || 0; }); return out; }
  const st = ls.reduce((a, d) => a + Number(d.so_tien), 0); let con = tong;
  ls.forEach((d, i) => { const v = i === ls.length - 1 ? con : st ? Math.round(tong * Number(d.so_tien) / st) : 0; out[i] = v; con -= v; });
  return out;
}
// Lợi nhuận 1 kỳ (KQHĐKD)
export function ketQua(D, since, until) {
  const dt = {}, cp = {};
  for (const r of dongDoanhThu(D, since, until)) dt[r.nganh] = (dt[r.nganh] || 0) + r.tien;
  for (const r of dongChiPhi(D, since, until)) if (!r.khl) cp[r.km] = (cp[r.km] || 0) + r.tien;
  const tDt = Object.values(dt).reduce((a, x) => a + x, 0), tCp = Object.values(cp).reduce((a, x) => a + x, 0);
  return { dt, cp, tDt, tCp, ln: tDt - tCp };
}

// Công nợ của 1 chứng từ tại ngày (tổng − đã thu/trả − trả lại, đến hết ngày đó)
function noTai(X, h, ngay) {
  if (h.ngay_ht > ngay) return 0;
  const da = (X.tt.get(Number(h.id)) || []).filter(p => p.ngay <= ngay).reduce((a, p) => a + p.tien, 0);
  return Number(h.tong_tt) - da;
}
function hanTt(h) { return h.han_tt || (Number(h.so_ngay_no) ? themNgay(h.ngay_ht, Number(h.so_ngay_no)) : h.ngay_ht); }

// =====================================================================
//  Lập báo cáo → { tieuDe, phuDe[], cols[], rows[], foot[], ghiChu }
//  cols: { k, t, f: 'tien'|'sl'|'gia'|'pct'|'ngay'|'', g: tiêu đề nhóm cột, w }
//  rows: { c: {k: v}, n: mức nhóm (1, 2) cho dòng tiêu đề nhóm, b: in đậm, ref: { hd | ct } }
// =====================================================================
export function lapBaoCao(ma, D, p = {}) {
  const def = BAO_CAO_MAP[ma]; if (!def) throw new Error('Báo cáo không có');
  const since = ngayOk(p.since) ? p.since : '', until = ngayOk(p.until) ? p.until : '';
  const X = chuanBi(D), ky = kyTen(since, until);
  const sum = (rows, k) => rows.reduce((a, r) => a + (Number(r.c?.[k]) || 0), 0);
  const CT_COLS = [{ k: 'so', t: 'Số hiệu', g: 'Chứng từ', w: 110 }, { k: 'ngay', t: 'Ngày, tháng', g: 'Chứng từ', f: 'ngay', w: 100 }, { k: 'dg', t: 'Diễn giải' }];
  const base = { ma, tieuDe: def.ten.replace(/^S\w+-HKD: /, '').toUpperCase(), mau: def.mau || '', phuDe: [`Kỳ kê khai: ${ky}`], ky, since, until };

  switch (def.alias || ma) {
    // ---------- S2b: Sổ doanh thu bán hàng hoá, dịch vụ ----------
    case 's2b': {
      const ds = dongDoanhThu(D, since, until), rows = [], foot = [];
      const nganhs = [...new Set(ds.map(r => r.nganh))].sort();
      let tT = 0, tG = 0;
      for (const n of nganhs) {
        const ng = NGANH[n], con = ds.filter(r => r.nganh === n);
        const ch = con.map(r => ({ c: { so: r.so, ngay: r.ngay, dg: r.dien_giai, tien: r.tien, gtgt: Math.round(r.tien * ng.gtgt / 100) }, ref: { hd: r.h.id } }));
        const t = sum(ch, 'tien'), g = sum(ch, 'gtgt'); tT += t; tG += g;
        rows.push({ n: 1, c: { so: `Nhóm ngành nghề cha: ${ng.cha} (1)`, tien: t, gtgt: g } });
        rows.push({ n: 2, c: { so: `Nhóm ngành nghề con: ${ng.con} (${ch.length})`, tien: t, gtgt: g } });
        rows.push(...ch);
      }
      foot.push({ c: { dg: 'Tổng cộng', tien: tT, gtgt: tG } });
      return { ...base, cols: [...CT_COLS, { k: 'tien', t: 'Số tiền', f: 'tien' }, { k: 'gtgt', t: 'Thuế GTGT', f: 'tien' }], rows, foot,
        ghiChu: 'Thuế GTGT = số tiền × tỷ lệ % của ngành nghề (101: 1%, 102: 5%, 103: 3%, 104: 2%). Ngành lấy ở cột "Nhóm ngành nghề" của dòng bán hàng (trống = 101).' };
    }
    // ---------- S2c: Sổ chi tiết doanh thu, chi phí ----------
    case 's2c': {
      const tncn = Number(p.tncn) > 0 ? Number(p.tncn) : 17;
      const dt = dongDoanhThu(D, since, until), cp = dongChiPhi(D, since, until).filter(r => !r.khl), rows = [];
      const dtRows = dt.map(r => ({ c: { so: r.so, ngay: r.ngay, dg: r.dien_giai, tien: r.tien }, ref: { hd: r.h.id } }));
      const tDt = sum(dtRows, 'tien');
      rows.push({ n: 1, c: { so: `Loại: 1. Doanh thu bán hàng hóa, dịch vụ (${dtRows.length})`, tien: tDt } }, ...dtRows);
      const tCp = cp.reduce((a, r) => a + r.tien, 0);
      rows.push({ n: 1, c: { so: `Loại: 2. Chi phí hợp lý (${cp.length})`, tien: tCp } });
      for (const [k, t] of KHOAN_MUC) {
        const x = cp.filter(r => r.km === k); if (!x.length) continue;
        rows.push({ n: 2, c: { so: `Khoản mục chi phí: ${t} (${x.length})`, tien: x.reduce((a, r) => a + r.tien, 0) } });
        rows.push(...x.map(r => ({ c: { so: r.so, ngay: r.ngay, dg: r.dien_giai, tien: r.tien }, ref: r.ref })));
      }
      const cl = tDt - tCp;
      return { ...base, cols: [...CT_COLS, { k: 'tien', t: 'Số tiền', f: 'tien' }], rows,
        foot: [{ c: { dg: 'Chênh lệch', tien: cl } }, { c: { dg: `Tổng số thuế TNCN phải nộp (${String(tncn).replace('.', ',')}% × chênh lệch)`, tien: Math.max(0, Math.round(cl * tncn / 100)) } }],
        ghiChu: 'Chi phí hợp lý: giá vốn hàng bán (bình quân tức thời), mua dịch vụ không qua kho, phiếu chi / ủy nhiệm chi loại "Chi mua ngoài có hóa đơn", "Chi khác", "Trả lương", "Nộp bảo hiểm" — trừ dòng tick "CP không hợp lý". Khoản mục đoán theo ô Khoản mục / diễn giải.' };
    }
    // ---------- S2d / S2: Sổ chi tiết vật liệu, dụng cụ, sản phẩm, hàng hoá ----------
    case 's2d': case 's2': {
      const kho = Number(p.kho) || 0, spSet = new Set(String(p.sp || '').split(',').map(Number).filter(Boolean));
      const hien = p.hien === 'ps' ? 'ps' : 'nxt';
      const theoSp = new Map();
      for (const m of X.moves) {
        const [k, pid] = m.key.split('|').map(Number);
        if (kho && k !== kho) continue; if (spSet.size && !spSet.has(pid)) continue;
        if (until && m.ngay > until) continue;
        if (!theoSp.has(pid)) theoSp.set(pid, []);
        theoSp.get(pid).push(m);
      }
      const rows = [], lineBy = new Map(D.hdDong.map(d => [Number(d.id), d]));
      const ids = [...theoSp.keys()].sort((a, b) => String(X.sp.get(a)?.ten_sp || a).localeCompare(String(X.sp.get(b)?.ten_sp || b)));
      for (const pid of ids) {
        const ms = theoSp.get(pid), sp = X.sp.get(pid) || {};
        let sl = 0, gt = 0; const ch = [];
        for (const m of ms) if (since && m.ngay < since) { sl = r3(sl + m.sl); gt += m.gt; }
        const dauSl = sl, dauGt = gt;
        for (const m of ms) {
          if (since && m.ngay < since) continue;
          const h = X.hdBy.get(Number(m.hd_id)) || {}, d = lineBy.get(Number(m.id)) || {};
          const nhap = m.sl > 0;
          sl = r3(sl + m.sl); gt += m.gt;
          const so = (h.nhom === 'ban' || h.nhom === 'tra_ban') ? (h.so_kho || h.so_ct) : h.so_ct;
          const dg = h.nhom === 'ban' ? `Xuất kho bán hàng ${h.dt_ten || ''}${h.so_hd ? ' theo hóa đơn số ' + h.so_hd : ''}` : h.nhom === 'tra_ban' ? `Nhập kho hàng bán bị trả lại ${h.dt_ten || ''}`
            : h.nhom === 'ck' ? `${h.dien_giai || 'Chuyển kho'} (${X.kho.get(Number(nhap ? h.kho_den_id : h.kho_id))?.ten_kho || ''} ${nhap ? 'nhập' : 'xuất'})` : (h.dien_giai || '');
          ch.push({ ref: { hd: h.id }, c: { so, ngay: m.ngay, dg: dg.trim(), dvt: d.dvt || '', gia: m.sl ? Math.abs(m.gt / m.sl) : 0,
            nsl: nhap ? m.sl : null, ntt: nhap ? m.gt : null, xsl: nhap ? null : -m.sl, xtt: nhap ? null : -m.gt, tsl: sl, ttt: gt } });
        }
        if (!ch.length && (hien === 'ps' || (!dauSl && !dauGt))) continue;
        const tenKho = kho ? ` — Kho: ${X.kho.get(kho)?.ten_kho || kho}` : '';
        rows.push({ n: 1, c: { so: `Tên vật liệu, dụng cụ, sản phẩm, hàng hóa: ${sp.ma_sp ? sp.ma_sp + ' - ' : ''}${sp.ten_sp || 'Mã #' + pid}${tenKho}` } });
        rows.push({ b: 1, c: { dg: 'Số dư đầu kỳ', gia: dauSl ? dauGt / dauSl : null, tsl: dauSl, ttt: dauGt } });
        rows.push(...ch);
        const nsl = ch.reduce((a, r) => a + (r.c.nsl || 0), 0), ntt = ch.reduce((a, r) => a + (r.c.ntt || 0), 0);
        const xsl = ch.reduce((a, r) => a + (r.c.xsl || 0), 0), xtt = ch.reduce((a, r) => a + (r.c.xtt || 0), 0);
        rows.push({ b: 1, c: { dg: 'Cộng phát sinh trong kỳ', nsl: r3(nsl), ntt, xsl: r3(xsl), xtt } });
        rows.push({ b: 1, c: { dg: 'Số dư cuối kỳ', tsl: r3(dauSl + nsl - xsl), ttt: dauGt + ntt - xtt } });
      }
      return { ...base, cols: [...CT_COLS, { k: 'dvt', t: 'Đơn vị tính', w: 70 }, { k: 'gia', t: 'Đơn giá', f: 'gia' },
        { k: 'nsl', t: 'Số lượng', g: 'Nhập', f: 'sl' }, { k: 'ntt', t: 'Thành tiền', g: 'Nhập', f: 'tien' },
        { k: 'xsl', t: 'Số lượng', g: 'Xuất', f: 'sl' }, { k: 'xtt', t: 'Thành tiền', g: 'Xuất', f: 'tien' },
        { k: 'tsl', t: 'Số lượng', g: 'Tồn', f: 'sl' }, { k: 'ttt', t: 'Thành tiền', g: 'Tồn', f: 'tien' }, { k: 'gc', t: 'Ghi chú', w: 80 }], rows, foot: [],
        ghiChu: 'Giá xuất kho: bình quân tức thời theo kho × hàng. Không chọn kho thì cộng mọi kho (chuyển kho hiện cả dòng xuất và nhập).' };
    }
    // ---------- S2e: Sổ chi tiết tiền ----------
    case 's2e': {
      const tks = D.tks || [], rows = [];
      const sorted = [...D.ct].sort((a, b) => p.theoLap ? a.id - b.id : a.ngay_ht.localeCompare(b.ngay_ht) || String(a.so_ct).localeCompare(String(b.so_ct)) || a.id - b.id);
      const nhom = (ten, dauTen, thuTen, chiTen, cuoiTen, dau0, loc) => {
        let dau = dau0; const ch = [];
        for (const c of sorted) {
          const so = anhHuong(c).filter(loc).reduce((a, x) => a + x.so, 0); if (!so) continue;
          if (since && c.ngay_ht < since) { dau += so; continue; }
          if (!trong(c.ngay_ht, since, until)) continue;
          ch.push({ ref: { ct: c.id }, c: { so: c.so_ct, ngay: c.ngay_ht, dg: c.ly_do || kieuCt(c.loai_ct).ten, thu: so > 0 ? so : null, chi: so < 0 ? -so : null } });
        }
        const thu = sum(ch, 'thu'), chi = sum(ch, 'chi');
        rows.push({ n: 1, c: { dg: ten } }, { b: 1, c: { dg: dauTen, thu: dau } }, ...ch, { b: 1, c: { dg: thuTen, thu } }, { b: 1, c: { dg: chiTen, chi } }, { b: 1, c: { dg: cuoiTen, thu: dau + thu - chi } });
      };
      nhom('TIỀN MẶT', 'Tiền mặt đầu kỳ', 'Tổng tiền thu vào trong kỳ', 'Tổng tiền chi ra trong kỳ', 'Tiền mặt tồn cuối kỳ', Number(D.tonQuyDau) || 0, a => a.quy);
      rows.push({ n: 1, c: { dg: 'TIỀN GỬI' } });
      for (const t of tks) {
        rows.push({ b: 1, c: { dg: `${t.so_tk}${t.ngan_hang ? ' - ' + t.ngan_hang : ''}` } });
        const before = rows.length;
        nhom('', 'Tiền gửi đầu kỳ', 'Tổng tiền gửi vào trong kỳ', 'Tổng tiền rút ra trong kỳ', 'Tiền gửi cuối kỳ', Number(t.so_du_dau) || 0, a => a.tk === Number(t.id));
        rows.splice(before, 1); // bỏ dòng tiêu đề trống
      }
      return { ...base, cols: [...CT_COLS, { k: 'thu', t: 'Thu/Gửi vào', g: 'Số tiền', f: 'tien' }, { k: 'chi', t: 'Chi/Rút ra', g: 'Số tiền', f: 'tien' }], rows, foot: [] };
    }
    // ---------- S3a / S4: thuế ----------
    case 's3a': case 's4': {
      const rows = [];
      if (ma === 's4') {
        const dt = dongDoanhThu(D, since, until), byN = {};
        for (const r of dt) byN[r.nganh] = (byN[r.nganh] || 0) + r.tien;
        for (const [n, v] of Object.entries(byN)) {
          const ng = NGANH[n];
          rows.push({ c: { ngay: until, dg: `Thuế GTGT phải nộp — ${ng.cha} (${ng.gtgt}% × ${v.toLocaleString('vi-VN')})`, pn: Math.round(v * ng.gtgt / 100) } });
          rows.push({ c: { ngay: until, dg: `Thuế TNCN phải nộp — ${ng.cha} (${String(ng.tncn88).replace('.', ',')}% × ${v.toLocaleString('vi-VN')})`, pn: Math.round(v * ng.tncn88 / 100) } });
        }
      }
      for (const c of D.ct) {
        if (!/_chi_thue$/.test(c.loai_ct) || !trong(c.ngay_ht, since, until)) continue;
        for (const d of X.ctLines.get(Number(c.id)) || []) rows.push({ ref: { ct: c.id }, c: { so: c.so_ct, ngay: c.ngay_ht, dg: [d.dien_giai || c.ly_do, d.khoan_muc].filter(Boolean).join(' — '), dn: Number(d.so_tien) } });
      }
      rows.sort((a, b) => String(a.c.ngay).localeCompare(String(b.c.ngay)));
      const cols = [...CT_COLS, ...(ma === 's4' ? [{ k: 'pn', t: 'Số thuế phải nộp', f: 'tien' }] : []), { k: 'dn', t: 'Số thuế đã nộp', f: 'tien' }];
      const foot = [{ c: { dg: 'Cộng', pn: ma === 's4' ? sum(rows, 'pn') : undefined, dn: sum(rows, 'dn') } }];
      if (ma === 's4') foot.push({ c: { dg: 'Số thuế còn phải nộp', pn: sum(rows, 'pn') - sum(rows, 'dn') } });
      return { ...base, cols, rows, foot,
        ghiChu: ma === 's3a' ? 'Số thuế đã nộp lấy từ phiếu chi / ủy nhiệm chi loại "Nộp thuế" (ghi loại thuế ở ô Khoản mục / diễn giải). MISA cũng chưa lấy số liệu chi tiết cho sổ này.'
          : 'Phải nộp theo tỷ lệ % trên doanh thu của Thông tư 88/2021 (GTGT 1/5/3/2%, TNCN 0,5/2/1,5/1% theo ngành). Đã nộp lấy từ phiếu chi / ủy nhiệm chi loại "Nộp thuế".' };
    }
    // ---------- S1 (TT88): doanh thu theo cột ngành nghề ----------
    case 's1': {
      const ds = dongDoanhThu(D, since, until), nganhs = [...new Set([101, ...ds.map(r => r.nganh)])].sort();
      const by = new Map();
      for (const r of ds) { const k = r.h.id; if (!by.has(k)) by.set(k, { ref: { hd: k }, c: { so: r.so, ngay: r.ngay, dg: r.dien_giai } }); by.get(k).c['n' + r.nganh] = (by.get(k).c['n' + r.nganh] || 0) + r.tien; }
      const rows = [...by.values()];
      const cols = [{ k: 'ngay_gs', t: 'Ngày, tháng ghi sổ', f: 'ngay', w: 100 }, ...CT_COLS, ...nganhs.map(n => ({ k: 'n' + n, t: NGANH[n].cha, g: 'Doanh thu bán hàng hóa, dịch vụ chia theo danh mục ngành, nghề', f: 'tien' })), { k: 'gc', t: 'Ghi chú', w: 80 }];
      rows.forEach(r => (r.c.ngay_gs = r.c.ngay));
      const tong = { dg: 'Tổng cộng' }; for (const n of nganhs) tong['n' + n] = sum(rows, 'n' + n);
      return { ...base, cols, rows, foot: [{ c: tong }] };
    }
    // ---------- S3 (TT88) / Sổ chi phí SXKD mẫu quản trị: cột theo loại chi phí (không gồm giá vốn hàng bán) ----------
    case 's3': {
      const cp = dongChiPhi(D, since, until).filter(r => r.s3 && !r.khl);
      const rows = cp.map(r => ({ ref: r.ref, c: { ngay_gs: r.ngay, so: r.so, ngay: r.ngay, dg: r.dien_giai, tong: r.tien, [r.s3]: r.tien } }));
      const tong = { dg: 'Tổng cộng', tong: sum(rows, 'tong') }; for (const [k] of S3_COT) tong[k] = sum(rows, k);
      return { ...base, cols: [{ k: 'ngay_gs', t: 'Ngày, tháng ghi sổ', f: 'ngay', w: 100 }, ...CT_COLS, { k: 'tong', t: 'Tổng số tiền', f: 'tien' },
        ...S3_COT.map(([k, t]) => ({ k, t, g: 'Chia ra', f: 'tien' }))], rows, foot: [{ c: tong }],
        ghiChu: 'Gồm phiếu chi chi phí và mua dịch vụ không qua kho; giá vốn hàng bán xem ở sổ S2. Cột chia ra đoán theo ô Khoản mục / diễn giải.' };
    }
    // ---------- S5: lương ----------
    case 's5': {
      const rows = [];
      for (const c of D.ct) {
        if (!/_chi_(luong|bh)$/.test(c.loai_ct) || !trong(c.ngay_ht, since, until)) continue;
        const bh = /_bh$/.test(c.loai_ct);
        for (const d of X.ctLines.get(Number(c.id)) || []) rows.push({ ref: { ct: c.id }, c: { so: c.so_ct, ngay: c.ngay_ht, nguoi: c.dt_ten || c.nguoi, dg: d.dien_giai || c.ly_do, luong: bh ? null : Number(d.so_tien), bh: bh ? Number(d.so_tien) : null } });
      }
      rows.sort((a, b) => a.c.ngay.localeCompare(b.c.ngay));
      return { ...base, cols: [...CT_COLS.slice(0, 2), { k: 'nguoi', t: 'Người lao động / đơn vị nhận' }, { k: 'dg', t: 'Diễn giải' }, { k: 'luong', t: 'Tiền lương, tiền công đã trả', f: 'tien' }, { k: 'bh', t: 'Bảo hiểm đã nộp', f: 'tien' }],
        rows, foot: [{ c: { dg: 'Cộng', luong: sum(rows, 'luong'), bh: sum(rows, 'bh') } }], ghiChu: 'Lấy từ phiếu chi / ủy nhiệm chi loại "Trả lương" và "Nộp bảo hiểm".' };
    }
    // ---------- S6: Sổ quỹ tiền mặt ----------
    case 's6': {
      let ton = Number(D.tonQuyDau) || 0; const rows = [];
      const ds = [...D.ct].sort((a, b) => a.ngay_ht.localeCompare(b.ngay_ht) || String(a.so_ct).localeCompare(String(b.so_ct)) || a.id - b.id);
      for (const c of ds) {
        const so = anhHuong(c).filter(a => a.quy).reduce((a, x) => a + x.so, 0); if (!so) continue;
        if (since && c.ngay_ht < since) { ton += so; continue; }
        if (!trong(c.ngay_ht, since, until)) continue;
        if (!rows.length) rows.push({ b: 1, c: { dg: 'Số tồn đầu kỳ', ton: ton } });
        ton += so;
        rows.push({ ref: { ct: c.id }, c: { ngay_gs: c.ngay_ht, ngay: c.ngay_ct, sthu: so > 0 ? c.so_ct : '', schi: so < 0 ? c.so_ct : '', dg: c.ly_do, thu: so > 0 ? so : null, chi: so < 0 ? -so : null, ton } });
      }
      if (!rows.length) rows.push({ b: 1, c: { dg: 'Số tồn đầu kỳ', ton } });
      const thu = sum(rows, 'thu'), chi = sum(rows, 'chi');
      return { ...base, cols: [{ k: 'ngay_gs', t: 'Ngày, tháng ghi sổ', f: 'ngay', w: 100 }, { k: 'ngay', t: 'Ngày, tháng chứng từ', f: 'ngay', w: 100 },
        { k: 'sthu', t: 'Thu', g: 'Số hiệu chứng từ', w: 90 }, { k: 'schi', t: 'Chi', g: 'Số hiệu chứng từ', w: 90 }, { k: 'dg', t: 'Diễn giải' },
        { k: 'thu', t: 'Thu', g: 'Số tiền', f: 'tien' }, { k: 'chi', t: 'Chi', g: 'Số tiền', f: 'tien' }, { k: 'ton', t: 'Tồn', g: 'Số tiền', f: 'tien' }, { k: 'gc', t: 'Ghi chú', w: 80 }],
        rows, foot: [{ c: { dg: 'Cộng số phát sinh trong kỳ', thu, chi } }, { c: { dg: 'Số tồn cuối kỳ', ton } }] };
    }
    // ---------- S7: Sổ tiền gửi ngân hàng ----------
    case 's7': {
      const tkSel = Number(p.tk) || 0, rows = [];
      const ds = [...D.ct].sort((a, b) => a.ngay_ht.localeCompare(b.ngay_ht) || String(a.so_ct).localeCompare(String(b.so_ct)) || a.id - b.id);
      for (const t of (D.tks || []).filter(t => !tkSel || Number(t.id) === tkSel)) {
        let con = Number(t.so_du_dau) || 0; const ch = [];
        for (const c of ds) {
          const so = anhHuong(c).filter(a => a.tk === Number(t.id)).reduce((a, x) => a + x.so, 0); if (!so) continue;
          if (since && c.ngay_ht < since) { con += so; continue; }
          if (!trong(c.ngay_ht, since, until)) continue;
          ch.push({ ref: { ct: c.id }, c: { ngay_gs: c.ngay_ht, so: c.so_ct, ngay: c.ngay_ct, dg: c.ly_do, gui: so > 0 ? so : null, rut: so < 0 ? -so : null } });
        }
        rows.push({ n: 1, c: { ngay_gs: `Nơi mở tài khoản giao dịch: ${t.ngan_hang || ''} — Số hiệu tài khoản: ${t.so_tk}` } });
        rows.push({ b: 1, c: { dg: 'Số dư đầu kỳ', con } });
        for (const r of ch) { con += (r.c.gui || 0) - (r.c.rut || 0); r.c.con = con; rows.push(r); }
        rows.push({ b: 1, c: { dg: 'Cộng số phát sinh trong kỳ', gui: ch.reduce((a, r) => a + (r.c.gui || 0), 0), rut: ch.reduce((a, r) => a + (r.c.rut || 0), 0) } });
        rows.push({ b: 1, c: { dg: 'Số dư cuối kỳ', con } });
      }
      return { ...base, cols: [{ k: 'ngay_gs', t: 'Ngày, tháng ghi sổ', f: 'ngay', w: 100 }, { k: 'so', t: 'Số hiệu', g: 'Chứng từ', w: 100 }, { k: 'ngay', t: 'Ngày, tháng', g: 'Chứng từ', f: 'ngay', w: 100 },
        { k: 'dg', t: 'Diễn giải' }, { k: 'gui', t: 'Gửi vào', g: 'Số tiền', f: 'tien' }, { k: 'rut', t: 'Rút ra', g: 'Số tiền', f: 'tien' }, { k: 'con', t: 'Còn lại', g: 'Số tiền', f: 'tien' }, { k: 'gc', t: 'Ghi chú', w: 80 }], rows, foot: [] };
    }
    // ---------- Bảng kê số dư ngân hàng ----------
    case 'bk_nh': {
      const rows = (D.tks || []).map(t => {
        let dau = Number(t.so_du_dau) || 0, thu = 0, chi = 0;
        for (const c of D.ct) {
          const so = anhHuong(c).filter(a => a.tk === Number(t.id)).reduce((a, x) => a + x.so, 0); if (!so) continue;
          if (since && c.ngay_ht < since) dau += so; else if (trong(c.ngay_ht, since, until)) { if (so > 0) thu += so; else chi -= so; }
        }
        return { c: { so_tk: t.so_tk, nh: t.ngan_hang, cn: t.chi_nhanh_nh || '', dau, thu, chi, cuoi: dau + thu - chi } };
      });
      return { ...base, phuDe: [ky], cols: [{ k: 'so_tk', t: 'Số tài khoản', w: 150 }, { k: 'nh', t: 'Tên ngân hàng' }, { k: 'cn', t: 'Chi nhánh' }, { k: 'dau', t: 'Số dư đầu kỳ', f: 'tien' },
        { k: 'thu', t: 'Thu trong kỳ', f: 'tien' }, { k: 'chi', t: 'Chi trong kỳ', f: 'tien' }, { k: 'cuoi', t: 'Số dư cuối kỳ', f: 'tien' }],
        rows, foot: [{ c: { so_tk: 'Tổng cộng', dau: sum(rows, 'dau'), thu: sum(rows, 'thu'), chi: sum(rows, 'chi'), cuoi: sum(rows, 'cuoi') } }] };
    }
    // ---------- Sổ chi tiết mua / bán hàng ----------
    case 'mua_ct': case 'ban_ct': {
      const ban = ma === 'ban_ct', rows = [];
      for (const h of D.hd) {
        if (!trong(h.ngay_ht, since, until)) continue;
        const tra = h.nhom === (ban ? 'tra_ban' : 'tra_mua'); if (h.nhom !== (ban ? 'ban' : 'mua') && !tra) continue;
        const dau = tra ? -1 : 1;
        for (const d of X.hdLines.get(Number(h.id)) || []) {
          const gt = Number(d.thanh_tien), ck = Number(d.ck_tien), gv = X.gia[d.id];
          const c = { ngay: h.ngay_ht, so: h.so_ct, so_hd: h.so_hd, dt: h.dt_ten, ma_hang: d.ma_hang, ten_hang: d.ten_hang, dvt: d.dvt,
            sl: tra ? null : Number(d.so_luong), gia: Number(d.don_gia), gt: tra ? null : gt, ck: tra ? null : ck, thue: dau * Number(d.tien_thue),
            tra_sl: tra ? Number(d.so_luong) : null, tra_gt: tra ? gt - ck : null, thuan: dau * (gt - ck) };
          if (ban) { c.gv = dau * (gv || 0); c.lai = c.thuan - c.gv; c.nv = h.nv; }
          rows.push({ ref: { hd: h.id }, c });
        }
      }
      rows.sort((a, b) => a.c.ngay.localeCompare(b.c.ngay) || String(a.c.so).localeCompare(String(b.c.so)));
      const cols = [{ k: 'ngay', t: 'Ngày hạch toán', f: 'ngay', w: 95 }, { k: 'so', t: 'Số chứng từ', w: 95 }, { k: 'so_hd', t: 'Số hóa đơn', w: 90 },
        { k: 'dt', t: ban ? 'Tên khách hàng' : 'Tên nhà cung cấp' }, { k: 'ma_hang', t: 'Mã hàng', w: 90 }, { k: 'ten_hang', t: 'Tên hàng' }, { k: 'dvt', t: 'ĐVT', w: 55 },
        { k: 'sl', t: ban ? 'Số lượng bán' : 'Số lượng mua', f: 'sl' }, { k: 'gia', t: 'Đơn giá', f: 'tien' }, { k: 'gt', t: ban ? 'Doanh số bán' : 'Giá trị mua', f: 'tien' },
        { k: 'ck', t: 'Chiết khấu', f: 'tien' }, { k: 'thue', t: 'Tiền thuế', f: 'tien' }, { k: 'tra_sl', t: 'Số lượng trả lại', f: 'sl' }, { k: 'tra_gt', t: 'Giá trị trả lại', f: 'tien' },
        { k: 'thuan', t: ban ? 'Doanh thu thuần' : 'Giá trị mua thuần', f: 'tien' }, ...(ban ? [{ k: 'gv', t: 'Giá vốn', f: 'tien' }, { k: 'lai', t: 'Lãi gộp', f: 'tien' }, { k: 'nv', t: 'Nhân viên bán hàng' }] : [])];
      const tong = { dt: 'Tổng cộng' }; for (const c of cols) if (c.f === 'tien' && c.k !== 'gia') tong[c.k] = sum(rows, c.k);
      for (const k of ['sl', 'tra_sl']) tong[k] = r3(sum(rows, k));
      return { ...base, phuDe: [ky], cols, rows, foot: [{ c: tong }] };
    }
    // ---------- Tổng hợp mua / bán theo mặt hàng, khách hàng, nhân viên ----------
    case 'mua_mh': case 'ban_mh': case 'ban_kh': case 'ban_nv': {
      const ban = ma !== 'mua_mh', g = new Map();
      for (const h of D.hd) {
        if (!trong(h.ngay_ht, since, until)) continue;
        const tra = h.nhom === (ban ? 'tra_ban' : 'tra_mua'); if (h.nhom !== (ban ? 'ban' : 'mua') && !tra) continue;
        for (const d of X.hdLines.get(Number(h.id)) || []) {
          const key = ma === 'ban_kh' ? dtKey(h) : ma === 'ban_nv' ? (h.nv || '(Không có nhân viên)') : (Number(d.product_id) ? 'p' + d.product_id : 't' + boDau(d.ten_hang));
          if (!g.has(key)) g.set(key, { c: ma === 'ban_kh' ? { ma: h.dt_ma, ten: h.dt_ten || '(Khách lẻ)' } : ma === 'ban_nv' ? { ten: h.nv || '(Không có nhân viên)' } : { ma: d.ma_hang, ten: d.ten_hang, dvt: d.dvt }, sl: 0, gt: 0, ck: 0, tra_sl: 0, tra_gt: 0, gv: 0, so: new Set() });
          const o = g.get(key), gt = Number(d.thanh_tien), ck = Number(d.ck_tien), gv = X.gia[d.id] || 0;
          o.so.add(h.id);
          if (tra) { o.tra_sl += Number(d.so_luong); o.tra_gt += gt - ck; o.gv -= gv; } else { o.sl += Number(d.so_luong); o.gt += gt; o.ck += ck; o.gv += gv; }
        }
      }
      const rows = [...g.values()].map(o => {
        const thuan = o.gt - o.ck - o.tra_gt;
        const c = { ...o.c, sl: r3(o.sl), gt: o.gt, ck: o.ck, tra_sl: r3(o.tra_sl), tra_gt: o.tra_gt, thuan, n: o.so.size };
        if (ban) { c.gv = o.gv; c.lai = thuan - o.gv; c.ts = thuan ? Math.round((thuan - o.gv) / thuan * 10000) / 100 : null; }
        return { c };
      }).sort((a, b) => b.c.thuan - a.c.thuan);
      const theoMh = ma === 'mua_mh' || ma === 'ban_mh';
      const cols = [...(ma === 'ban_nv' ? [] : [{ k: 'ma', t: theoMh ? 'Mã hàng' : 'Mã khách hàng', w: 100 }]), { k: 'ten', t: theoMh ? 'Tên hàng' : ma === 'ban_kh' ? 'Tên khách hàng' : 'Nhân viên' },
        ...(theoMh ? [{ k: 'dvt', t: 'ĐVT', w: 55 }, { k: 'sl', t: ban ? 'Số lượng bán' : 'Số lượng mua', f: 'sl' }] : [{ k: 'n', t: 'Số chứng từ', f: 'sl' }]),
        { k: 'gt', t: ban ? 'Doanh số bán' : 'Giá trị mua', f: 'tien' }, { k: 'ck', t: 'Chiết khấu', f: 'tien' },
        ...(theoMh ? [{ k: 'tra_sl', t: 'Số lượng trả lại', f: 'sl' }] : []), { k: 'tra_gt', t: 'Giá trị trả lại', f: 'tien' }, { k: 'thuan', t: ban ? 'Doanh thu thuần' : 'Giá trị mua thuần', f: 'tien' },
        ...(ban ? [{ k: 'gv', t: 'Giá vốn', f: 'tien' }, { k: 'lai', t: 'Lãi gộp', f: 'tien' }, { k: 'ts', t: 'Tỷ suất lãi gộp (%)', f: 'pct' }] : [])];
      const tong = { ten: 'Tổng cộng' }; for (const c of cols) if (c.f === 'tien' || (c.f === 'sl' && c.k !== 'n')) tong[c.k] = c.f === 'sl' ? r3(sum(rows, c.k)) : sum(rows, c.k);
      if (ban) tong.ts = tong.thuan ? Math.round(tong.lai / tong.thuan * 10000) / 100 : null;
      return { ...base, phuDe: [ky], cols, rows, foot: [{ c: tong }] };
    }
    // ---------- Công nợ phải thu / phải trả ----------
    case 'thu_th': case 'tra_th': {
      const ban = ma === 'thu_th', nhom = ban ? 'ban' : 'mua', g = new Map();
      const truoc = since ? themNgay(since, -1) : '';
      const get = o => { const k = dtKey(o); if (!g.has(k)) g.set(k, { ma: o.dt_ma || '', ten: o.dt_ten || '(Không tên)', dau: 0, no: 0, co: 0 }); return g.get(k); };
      for (const h of D.hd) {
        if (h.nhom !== nhom) continue;
        const o = get(h);
        if (truoc) o.dau += noTai(X, h, truoc);
        if (trong(h.ngay_ht, since, until)) o.no += Number(h.tong_tt);
        for (const p2 of X.tt.get(Number(h.id)) || []) if (trong(p2.ngay, since, until) && p2.ngay >= h.ngay_ht) o.co += p2.tien;
      }
      // Thu / trả tiền không theo hoá đơn (theo đối tượng)
      const loaiKhong = ban ? ['tm_thu_1', 'nh_thu_1'] : ['tm_chi_1', 'nh_chi_1'];
      for (const c of D.ct) {
        if (!loaiKhong.includes(c.loai_ct)) continue;
        const o = get(c);
        if (since && c.ngay_ht < since) o.dau -= Number(c.tong_tien); else if (trong(c.ngay_ht, since, until)) o.co += Number(c.tong_tien);
      }
      const rows = [...g.values()].map(o => ({ c: { ma: o.ma, ten: o.ten, dau: o.dau, no: o.no, co: o.co, cuoi: o.dau + o.no - o.co } }))
        .filter(r => r.c.dau || r.c.no || r.c.co).sort((a, b) => b.c.cuoi - a.c.cuoi);
      return { ...base, phuDe: [ky], cols: [{ k: 'ma', t: ban ? 'Mã khách hàng' : 'Mã nhà cung cấp', w: 110 }, { k: 'ten', t: ban ? 'Tên khách hàng' : 'Tên nhà cung cấp' },
        { k: 'dau', t: 'Số dư đầu kỳ', f: 'tien' }, { k: 'no', t: ban ? 'Phát sinh phải thu' : 'Phát sinh phải trả', f: 'tien' }, { k: 'co', t: ban ? 'Đã thu / trả lại' : 'Đã trả / trả lại', f: 'tien' }, { k: 'cuoi', t: 'Số dư cuối kỳ', f: 'tien' }],
        rows, foot: [{ c: { ten: 'Tổng cộng', dau: sum(rows, 'dau'), no: sum(rows, 'no'), co: sum(rows, 'co'), cuoi: sum(rows, 'cuoi') } }],
        ghiChu: 'Phát sinh = tổng tiền thanh toán của chứng từ ' + (ban ? 'bán hàng' : 'mua hàng') + ' trong kỳ. Đã ' + (ban ? 'thu' : 'trả') + ' = phiếu theo hóa đơn + phiếu không theo hóa đơn cùng đối tượng + hàng trả lại.' };
    }
    case 'thu_hd': case 'tra_hd': {
      const ban = ma === 'thu_hd', den = until || '9999-12-31', rows = [];
      for (const h of D.hd) {
        if (h.nhom !== (ban ? 'ban' : 'mua') || h.ngay_ht > den) continue;
        const ps = X.tt.get(Number(h.id)) || [];
        const daTruoc = ps.filter(x => since && x.ngay < since).reduce((a, x) => a + x.tien, 0);
        const daKy = ps.filter(x => trong(x.ngay, since, until)).reduce((a, x) => a + x.tien, 0);
        const con = Number(h.tong_tt) - daTruoc - daKy;
        if (!trong(h.ngay_ht, since, until) && con <= 0) continue;
        if (since && h.ngay_ht < since && Number(h.tong_tt) - daTruoc <= 0) continue;
        const han = hanTt(h), qua = con > 0 ? Math.max(0, soNgay(han, den)) : 0;
        rows.push({ ref: { hd: h.id }, c: { ngay: h.ngay_ht, so: h.so_ct, so_hd: h.so_hd, ma: h.dt_ma, ten: h.dt_ten, tong: Number(h.tong_tt), da: daTruoc + daKy, con, han, qua: qua || null } });
      }
      rows.sort((a, b) => a.c.ngay.localeCompare(b.c.ngay) || String(a.c.so).localeCompare(String(b.c.so)));
      return { ...base, phuDe: [ky], cols: [{ k: 'ngay', t: 'Ngày hạch toán', f: 'ngay', w: 95 }, { k: 'so', t: 'Số chứng từ', w: 95 }, { k: 'so_hd', t: 'Số hóa đơn', w: 90 },
        { k: 'ma', t: ban ? 'Mã khách hàng' : 'Mã nhà cung cấp', w: 100 }, { k: 'ten', t: ban ? 'Tên khách hàng' : 'Tên nhà cung cấp' }, { k: 'tong', t: 'Giá trị hóa đơn', f: 'tien' },
        { k: 'da', t: ban ? 'Số đã thu' : 'Số đã trả', f: 'tien' }, { k: 'con', t: ban ? 'Số còn phải thu' : 'Số còn phải trả', f: 'tien' }, { k: 'han', t: 'Hạn thanh toán', f: 'ngay', w: 95 }, { k: 'qua', t: 'Số ngày quá hạn', f: 'sl' }],
        rows, foot: [{ c: { ten: 'Tổng cộng', tong: sum(rows, 'tong'), da: sum(rows, 'da'), con: sum(rows, 'con') } }] };
    }
    case 'thu_tuoi': case 'tra_tuoi': {
      const ban = ma === 'thu_tuoi', den = until || '9999-12-31', g = new Map();
      const B = [['chua', 'Chưa đến hạn'], ['b1', '1 - 30 ngày'], ['b2', '31 - 60 ngày'], ['b3', '61 - 90 ngày'], ['b4', '91 - 120 ngày'], ['b5', 'Trên 120 ngày']];
      for (const h of D.hd) {
        if (h.nhom !== (ban ? 'ban' : 'mua')) continue;
        const con = noTai(X, h, den); if (con <= 0) continue;
        const q = soNgay(hanTt(h), den), k = q <= 0 ? 'chua' : q <= 30 ? 'b1' : q <= 60 ? 'b2' : q <= 90 ? 'b3' : q <= 120 ? 'b4' : 'b5';
        const key = dtKey(h); if (!g.has(key)) g.set(key, { ma: h.dt_ma, ten: h.dt_ten || '(Không tên)', tong: 0 });
        const o = g.get(key); o.tong += con; o[k] = (o[k] || 0) + con;
        o.qua = (o.qua || 0) + (k === 'chua' ? 0 : con);
      }
      const rows = [...g.values()].map(o => ({ c: o })).sort((a, b) => b.c.tong - a.c.tong);
      const tong = { ten: 'Tổng cộng', tong: sum(rows, 'tong'), qua: sum(rows, 'qua') }; for (const [k] of B) tong[k] = sum(rows, k);
      return { ...base, phuDe: [`Đến ngày ${dmy(den === '9999-12-31' ? '' : den)}`], cols: [{ k: 'ma', t: ban ? 'Mã khách hàng' : 'Mã nhà cung cấp', w: 110 }, { k: 'ten', t: ban ? 'Tên khách hàng' : 'Tên nhà cung cấp' },
        { k: 'tong', t: 'Tổng nợ', f: 'tien' }, ...B.map(([k, t], i) => ({ k, t, g: i ? 'Quá hạn' : '', f: 'tien' })), { k: 'qua', t: 'Tổng nợ quá hạn', f: 'tien' }],
        rows, foot: [{ c: tong }], ghiChu: 'Hạn thanh toán = ô Hạn thanh toán của chứng từ, không có thì ngày hạch toán + số ngày được nợ (không có = ngày hạch toán).' };
    }
    // ---------- Kho ----------
    case 'xk_ban': {
      const kho = Number(p.kho) || 0, g = new Map();
      for (const h of D.hd) {
        if (h.nhom !== 'ban' || !trong(h.ngay_ht, since, until)) continue;
        for (const d of X.hdLines.get(Number(h.id)) || []) {
          if (!Number(d.product_id) || (kho && Number(d.kho_id) !== kho)) continue;
          const key = d.kho_id + '|' + d.product_id;
          if (!g.has(key)) g.set(key, { kho: X.kho.get(Number(d.kho_id))?.ten_kho || '', ma: X.sp.get(Number(d.product_id))?.ma_sp || d.ma_hang, ten: X.sp.get(Number(d.product_id))?.ten_sp || d.ten_hang, sl: 0, gv: 0, dt: 0 });
          const o = g.get(key); o.sl += Number(d.so_luong); o.gv += X.gia[d.id] || 0; o.dt += Number(d.thanh_tien) - Number(d.ck_tien);
        }
      }
      const rows = [...g.values()].map(o => ({ c: { ...o, sl: r3(o.sl), gia: o.sl ? o.gv / o.sl : 0 } })).sort((a, b) => a.c.kho.localeCompare(b.c.kho) || a.c.ten.localeCompare(b.c.ten));
      return { ...base, phuDe: [ky], cols: [{ k: 'kho', t: 'Kho', w: 120 }, { k: 'ma', t: 'Mã hàng', w: 100 }, { k: 'ten', t: 'Tên hàng' }, { k: 'sl', t: 'Số lượng xuất bán', f: 'sl' },
        { k: 'gia', t: 'Đơn giá vốn', f: 'gia' }, { k: 'gv', t: 'Giá trị xuất (giá vốn)', f: 'tien' }, { k: 'dt', t: 'Doanh thu', f: 'tien' }],
        rows, foot: [{ c: { ten: 'Tổng cộng', sl: r3(sum(rows, 'sl')), gv: sum(rows, 'gv'), dt: sum(rows, 'dt') } }] };
    }
    case 'ton_th': case 'ton_cheo': {
      const kho = Number(p.kho) || 0, o = {};
      for (const m of X.moves) {
        if (until && m.ngay > until) continue;
        const [k, pid] = m.key.split('|').map(Number); if (ma === 'ton_th' && kho && k !== kho) continue;
        const r = o[m.key] ||= { k, pid, dau_sl: 0, dau_gt: 0, nhap_sl: 0, nhap_gt: 0, xuat_sl: 0, xuat_gt: 0 };
        if (since && m.ngay < since) { r.dau_sl += m.sl; r.dau_gt += m.gt; } else if (m.sl > 0) { r.nhap_sl += m.sl; r.nhap_gt += m.gt; } else { r.xuat_sl -= m.sl; r.xuat_gt -= m.gt; }
      }
      const ds = Object.values(o).map(r => ({ ...r, dau_sl: r3(r.dau_sl), nhap_sl: r3(r.nhap_sl), xuat_sl: r3(r.xuat_sl), cuoi_sl: r3(r.dau_sl + r.nhap_sl - r.xuat_sl), cuoi_gt: r.dau_gt + r.nhap_gt - r.xuat_gt }))
        .filter(r => r.dau_sl || r.nhap_sl || r.xuat_sl || r.cuoi_sl || r.cuoi_gt);
      const spTen = pid => X.sp.get(pid)?.ten_sp || 'Mã #' + pid, spMa = pid => X.sp.get(pid)?.ma_sp || '', khoTen = k => X.kho.get(k)?.ten_kho || 'Kho #' + k;
      if (ma === 'ton_th') {
        const rows = ds.map(r => ({ c: { kho: khoTen(r.k), ma: spMa(r.pid), ten: spTen(r.pid), dau_sl: r.dau_sl, dau_gt: r.dau_gt, nhap_sl: r.nhap_sl, nhap_gt: r.nhap_gt, xuat_sl: r.xuat_sl, xuat_gt: r.xuat_gt, cuoi_sl: r.cuoi_sl, cuoi_gt: r.cuoi_gt } }))
          .sort((a, b) => a.c.kho.localeCompare(b.c.kho) || a.c.ten.localeCompare(b.c.ten));
        const cols = [{ k: 'kho', t: 'Tên kho', w: 120 }, { k: 'ma', t: 'Mã hàng', w: 100 }, { k: 'ten', t: 'Tên hàng' }];
        for (const [k, t] of [['dau', 'Đầu kỳ'], ['nhap', 'Nhập kho'], ['xuat', 'Xuất kho'], ['cuoi', 'Cuối kỳ']]) cols.push({ k: k + '_sl', t: 'Số lượng', g: t, f: 'sl' }, { k: k + '_gt', t: 'Giá trị', g: t, f: 'tien' });
        const tong = { ten: 'Tổng cộng' }; for (const c of cols.slice(3)) tong[c.k] = c.f === 'sl' ? r3(sum(rows, c.k)) : sum(rows, c.k);
        return { ...base, phuDe: [ky + (kho ? ' — Kho: ' + khoTen(kho) : '')], cols, rows, foot: [{ c: tong }] };
      }
      const khos = [...new Set(ds.map(r => r.k))].sort((a, b) => khoTen(a).localeCompare(khoTen(b)));
      const by = new Map();
      for (const r of ds) { if (!by.has(r.pid)) by.set(r.pid, { ma: spMa(r.pid), ten: spTen(r.pid), tsl: 0, tgt: 0 }); const x = by.get(r.pid); x['k' + r.k] = r.cuoi_sl; x['g' + r.k] = r.cuoi_gt; x.tsl = r3(x.tsl + r.cuoi_sl); x.tgt += r.cuoi_gt; }
      const rows = [...by.values()].map(c => ({ c })).sort((a, b) => a.c.ten.localeCompare(b.c.ten));
      const cols = [{ k: 'ma', t: 'Mã hàng', w: 100 }, { k: 'ten', t: 'Tên hàng' }];
      for (const k of khos) cols.push({ k: 'k' + k, t: 'Số lượng', g: khoTen(k), f: 'sl' }, { k: 'g' + k, t: 'Giá trị', g: khoTen(k), f: 'tien' });
      cols.push({ k: 'tsl', t: 'Số lượng', g: 'Tổng', f: 'sl' }, { k: 'tgt', t: 'Giá trị', g: 'Tổng', f: 'tien' });
      const tong = { ten: 'Tổng cộng' }; for (const c of cols.slice(2)) tong[c.k] = c.f === 'sl' ? r3(sum(rows, c.k)) : sum(rows, c.k);
      return { ...base, phuDe: [`Tồn cuối ngày ${dmy(until) || 'hiện tại'}`], cols, rows, foot: [{ c: tong }] };
    }
    // ---------- Kết quả hoạt động kinh doanh ----------
    case 'kqkd': {
      if (!since || !until) throw new Error('Chọn kỳ có cả từ ngày và đến ngày');
      const [a1, a2] = kyTruoc(since, until), [b1, b2] = cungKyNamTruoc(since, until);
      const K = [ketQua(D, since, until), ketQua(D, a1, a2), ketQua(D, b1, b2)];
      const v = f => ({ ky: f(K[0]) || null, truoc: f(K[1]) || null, nam: f(K[2]) || null });
      const nganhs = [...new Set(K.flatMap(k => Object.keys(k.dt)))].sort();
      const rows = [{ b: 1, c: { ct: '1. Doanh thu thuần bán hàng hóa, dịch vụ', ...v(k => k.tDt) } }];
      for (const n of nganhs) rows.push({ c: { ct: '- ' + NGANH[n].cha, ...v(k => k.dt[n]) } });
      rows.push({ b: 1, c: { ct: '2. Chi phí sản xuất kinh doanh', ...v(k => k.tCp) } });
      for (const [km, t] of KHOAN_MUC) if (K.some(k => k.cp[km])) rows.push({ c: { ct: '- ' + t, ...v(k => k.cp[km]) } });
      rows.push({ b: 1, c: { ct: '3. Tổng lợi nhuận', ...v(k => k.ln) } });
      return { ...base, phuDe: [ky], cols: [{ k: 'ct', t: 'Chỉ tiêu' }, { k: 'ky', t: 'Kỳ này', f: 'tien', w: 150 }, { k: 'truoc', t: 'Kỳ trước', f: 'tien', w: 150 }, { k: 'nam', t: 'Cùng kỳ năm trước', f: 'tien', w: 150 }],
        rows, foot: [], ghiChu: `Kỳ trước: ${dmy(a1)} – ${dmy(a2)}. Cùng kỳ năm trước: ${dmy(b1)} – ${dmy(b2)}. Không gồm chi phí không hợp lý.` };
    }
    // ---------- Thống kê chi phí ----------
    case 'tk_cp': {
      const cp = dongChiPhi(D, since, until), rows = [];
      for (const [k, t] of KHOAN_MUC) {
        const x = cp.filter(r => r.km === k); if (!x.length) continue;
        rows.push({ n: 1, c: { ngay: `${t} (${x.length})`, tien: x.reduce((a, r) => a + r.tien, 0), khl: x.filter(r => r.khl).reduce((a, r) => a + r.tien, 0) || null } });
        rows.push(...x.map(r => ({ ref: r.ref, c: { ngay: r.ngay, so: r.so, dg: r.dien_giai, dt: r.dt, km: r.khoan_muc || '', tien: r.tien, khl: r.khl ? r.tien : null } })));
      }
      return { ...base, phuDe: [ky], cols: [{ k: 'ngay', t: 'Ngày hạch toán', f: 'ngay', w: 95 }, { k: 'so', t: 'Số chứng từ', w: 95 }, { k: 'dg', t: 'Diễn giải' }, { k: 'dt', t: 'Đối tượng' },
        { k: 'km', t: 'Khoản mục (ô nhập)' }, { k: 'tien', t: 'Số tiền', f: 'tien' }, { k: 'khl', t: 'Trong đó: CP không hợp lý', f: 'tien' }],
        rows, foot: [{ c: { dg: 'Tổng cộng', tien: cp.reduce((a, r) => a + r.tien, 0), khl: cp.filter(r => r.khl).reduce((a, r) => a + r.tien, 0) } }] };
    }
  }
  throw new Error('Báo cáo chưa làm');
}

// =====================================================================
export function mountKeToanBaoCao(app, { db, admin, jsonParser, wrap, ensure, cnOf }) {
  async function cfg(k) { const [r] = await db('SELECT config_value FROM oms_config WHERE config_key=?', [k]); return r?.config_value ?? null; }
  async function setCfg(k, v) { await db('INSERT INTO oms_config (config_key, config_value) VALUES (?,?) ON DUPLICATE KEY UPDATE config_value=VALUES(config_value)', [k, v]); }
  async function hkdOf(cn) {
    const [br] = await db('SELECT id, ten, ma_so_thue FROM oms_branches WHERE id=?', [cn]);
    let j = {}; try { j = JSON.parse(await cfg('kt_hkd_' + cn) || '{}'); } catch { }
    return { ten: j.ten || br?.ten || '', dia_chi: j.dia_chi || '', mst: j.mst || br?.ma_so_thue || '', nguoi_lap: j.nguoi_lap || '', dai_dien: j.dai_dien || '', dia_diem: j.dia_diem || '' };
  }
  app.get('/oms/api/kt/bao-cao/ds', admin, wrap(async (req, res) => {
    await ensure();
    const cn = cnOf(req);
    res.json({ ds: BAO_CAO, hkd: await hkdOf(cn), tncn: Number(await cfg('kt_tncn_' + cn)) || 17, khoanMuc: KHOAN_MUC.map(k => k[1]) });
  }));
  app.post('/oms/api/kt/bao-cao/hkd', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const b = req.body || {}, cn = cnOf(req), t = (v, n) => String(v ?? '').trim().slice(0, n);
    await setCfg('kt_hkd_' + cn, JSON.stringify({ ten: t(b.ten, 200), dia_chi: t(b.dia_chi, 300), mst: t(b.mst, 20), nguoi_lap: t(b.nguoi_lap, 120), dai_dien: t(b.dai_dien, 120), dia_diem: t(b.dia_diem, 200) }));
    if (b.tncn !== undefined && Number(b.tncn) > 0 && Number(b.tncn) <= 100) await setCfg('kt_tncn_' + cn, String(Number(b.tncn)));
    res.json({ ok: true, hkd: await hkdOf(cn) });
  }));
  app.get('/oms/api/kt/bao-cao', admin, wrap(async (req, res) => {
    await ensure();
    const cn = cnOf(req), q = req.query;
    if (!BAO_CAO_MAP[q.ma]) return res.status(400).json({ error: 'Báo cáo không có' });
    const until = ngayOk(q.until) ? q.until : '9999-12-31';
    const [ct, ctDong, hd, hdDong, tks, tq, sps, khos, ctThue] = await Promise.all([
      db('SELECT * FROM oms_kt_ct WHERE chi_nhanh_id=? AND del_key=0 AND ngay_ht<=?', [cn, until]),
      db(`SELECT d.* FROM oms_kt_ct_dong d JOIN oms_kt_ct c ON c.id=d.ct_id WHERE c.chi_nhanh_id=? AND c.del_key=0 AND c.ngay_ht<=?`, [cn, until]),
      db('SELECT * FROM oms_kt_hd WHERE chi_nhanh_id=? AND del_key=0 AND ngay_ht<=?', [cn, until]),
      db(`SELECT d.* FROM oms_kt_hd_dong d JOIN oms_kt_hd h ON h.id=d.hd_id WHERE h.chi_nhanh_id=? AND h.del_key=0 AND h.ngay_ht<=?`, [cn, until]),
      db('SELECT * FROM oms_kt_tk WHERE chi_nhanh_id=? ORDER BY active DESC, id', [cn]),
      cfg('kt_ton_quy_dau_' + cn),
      db('SELECT id, ma_sp, ten_sp FROM oms_products'),
      db('SELECT id, ten_kho, chi_nhanh_id FROM oms_warehouses'),
      db(`SELECT x.* FROM oms_kt_ct_thue x JOIN oms_kt_ct c ON c.id=x.ct_id WHERE c.chi_nhanh_id=? AND c.del_key=0 AND c.ngay_ht<=?`, [cn, until]).catch(() => []),
    ]);
    const n = r => ({ ...r, tong_tt: Number(r.tong_tt ?? 0), tong_tien: Number(r.tong_tien ?? 0) });
    const D = { ct: ct.map(n), ctDong, ctThue, hd: hd.map(n), hdDong, tks, tonQuyDau: Number(tq) || 0, sps, khos };
    let tncn = Number(q.tncn);
    if (!(tncn > 0)) tncn = Number(await cfg('kt_tncn_' + cn)) || 17;
    const out = lapBaoCao(q.ma, D, { since: q.since, until: q.until, kho: q.kho, sp: q.sp, tk: q.tk, hien: q.hien, theoLap: q.theoLap === '1', tncn });
    res.json({ ...out, hkd: await hkdOf(cn), tncn });
  }));
}
