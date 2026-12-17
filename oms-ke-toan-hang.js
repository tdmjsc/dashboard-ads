// =====================================================================
//  KẾ TOÁN OMS — ĐỢT 2: Mua hàng, Bán hàng, Kho + công nợ theo chứng từ (oms-ke-toan-hang.js)
//  Người dùng yêu cầu 11/12/2026 ("làm tiếp các phần còn lại"), giao diện theo AMIS Kế toán HKD.
//  Người dùng chọn: chứng từ bán hàng TỰ SINH từ đơn OMS Ship thành công (kế toán vẫn lập tay được);
//  tồn kho kế toán TÍNH RIÊNG từ chứng từ kế toán (dùng chung danh mục oms_products / oms_warehouses,
//  không đụng oms_ton của kho vận hành).
//  Giá xuất kho: bình quân tức thời theo kho × hàng (tinhGiaXuat), lưu vào dòng (gia_von) mỗi lần tính lại.
//  Mount từ mountKeToan (oms-ke-toan.js). Chỉ admin OMS.
// =====================================================================
import { khopSp, spKey } from './oms-kho-hang.js';
import { mountKeToanHddv } from './oms-ke-toan-hddv.js';

const s = (v, n) => String(v ?? '').trim().slice(0, n);
const tienSo = v => typeof v === 'number' ? Math.round(v) : (parseInt(String(v ?? '').replace(/[^\d-]/g, ''), 10) || 0);
const ngayOk = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !isNaN(Date.parse(v + 'T00:00:00Z'));
// Số lượng: nhận "1,5" / "1.5" / số; tối đa 3 chữ số thập phân
export const slSo = v => {
  if (typeof v === 'number') return Math.round(v * 1000) / 1000;
  const t = String(v ?? '').trim().replace(/\s/g, '');
  // Có dấu phẩy → phẩy là thập phân (kiểu VN); chỉ có dấu chấm theo nhóm 3 số → chấm là phân cách nghìn
  const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : /^-?\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t);
  return isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
};
function soKe(dsSo, tienTo) {
  let max = 0, rong = 5;
  const re = new RegExp('^' + tienTo + '(\\d+)$', 'i');
  for (const x of dsSo) { const m = String(x || '').trim().match(re); if (m) { max = Math.max(max, Number(m[1])); rong = Math.max(rong, m[1].length); } }
  return tienTo + String(max + 1).padStart(rong, '0');
}

// ---- Loại chứng từ (danh sách trong các form MISA, đọc 11/12/2026) ----
// nhom: mua / tra_mua / ban / tra_ban / nk / xk / ck. kho: +1 nhập, -1 xuất, 'ck' chuyển kho, 0 không qua kho.
// gia: 'co' = giá trị theo dòng (thành tiền − CK), 'bq' = bình quân tức thời.
export const LOAI_HANG = [
  { ma: 'mua_kho', nhom: 'mua', ten: 'Mua hàng trong nước nhập kho', kho: 1, gia: 'co', tienTo: 'NK', dt: 'ncc' },
  { ma: 'mua_dv', nhom: 'mua', ten: 'Mua hàng trong nước không qua kho', kho: 0, tienTo: 'MH', dt: 'ncc' },
  { ma: 'tra_mua', nhom: 'tra_mua', ten: 'Trả lại hàng mua', kho: -1, gia: 'co', tienTo: 'TLM', dt: 'ncc' },
  // Giảm giá hàng mua (người bán xuất hoá đơn điều chỉnh giảm): giảm công nợ phải trả như trả lại hàng, không qua kho
  { ma: 'gg_mua', nhom: 'tra_mua', ten: 'Giảm giá hàng mua', kho: 0, tienTo: 'GGM', dt: 'ncc' },
  { ma: 'ban_1', nhom: 'ban', ten: 'Bán hàng hóa trong nước', kho: -1, gia: 'bq', tienTo: 'BH', khoTienTo: 'XK', dt: 'kh' },
  { ma: 'tra_ban', nhom: 'tra_ban', ten: 'Trả lại hàng bán', kho: 1, gia: 'bq', tienTo: 'TLB', khoTienTo: 'NK', dt: 'kh' },
  { ma: 'nk_1', nhom: 'nk', ten: 'Thành phẩm sản xuất', kho: 1, gia: 'co', tienTo: 'NK' },
  { ma: 'nk_2', nhom: 'nk', ten: 'Hàng bán bị trả lại', kho: 1, gia: 'co', tienTo: 'NK' },
  { ma: 'nk_3', nhom: 'nk', ten: 'Khác (NVL thừa, HH thuê gia công, tồn đầu...)', kho: 1, gia: 'co', tienTo: 'NK' },
  { ma: 'xk_1', nhom: 'xk', ten: 'Bán hàng', kho: -1, gia: 'bq', tienTo: 'XK' },
  { ma: 'xk_2', nhom: 'xk', ten: 'Sản xuất', kho: -1, gia: 'bq', tienTo: 'XK' },
  { ma: 'xk_3', nhom: 'xk', ten: 'Khác (Xuất sử dụng, góp vốn, ...)', kho: -1, gia: 'bq', tienTo: 'XK' },
  { ma: 'ck_1', nhom: 'ck', ten: 'Chuyển kho nội bộ', kho: 'ck', gia: 'bq', tienTo: 'CK' },
];
export const LOAI_HANG_MAP = Object.fromEntries(LOAI_HANG.map(l => [l.ma, l]));
export const THUE = ['', '0', '5', '8', '10']; // '' = không chịu thuế (KCT)

// Kiểm tra + chuẩn hoá body chứng từ hàng
export function kiemTraHd(b) {
  const l = LOAI_HANG_MAP[b.loai_ct];
  if (!l) throw new Error('Loại chứng từ không hợp lệ');
  const ngay_ht = s(b.ngay_ht, 10), ngay_ct = s(b.ngay_ct || b.ngay_ht, 10);
  if (!ngayOk(ngay_ht)) throw new Error('Ngày hạch toán không hợp lệ');
  if (!ngayOk(ngay_ct)) throw new Error('Ngày chứng từ không hợp lệ');
  if (ngay_ct > ngay_ht) throw new Error('Ngày chứng từ không được sau ngày hạch toán');
  const khoHd = Number(b.kho_id) || 0, khoDen = l.kho === 'ck' ? Number(b.kho_den_id) || 0 : 0;
  if (l.kho === 'ck') {
    if (!khoHd || !khoDen) throw new Error('Chưa chọn kho xuất / kho nhập');
    if (khoHd === khoDen) throw new Error('Kho nhập phải khác kho xuất');
  }
  const coThue = l.nhom === 'mua' || l.nhom === 'ban' || l.nhom === 'tra_mua' || l.nhom === 'tra_ban';
  const dong = (Array.isArray(b.dong) ? b.dong : []).map(d => {
    const so_luong = slSo(d.so_luong), don_gia = tienSo(d.don_gia);
    const thanh_tien = d.thanh_tien !== undefined && d.thanh_tien !== '' && d.thanh_tien !== null ? tienSo(d.thanh_tien) : Math.round(so_luong * don_gia);
    const ck_pct = Math.max(0, Math.min(100, Number(String(d.ck_pct ?? '').replace(',', '.')) || 0));
    const ck_tien = coThue ? (d.ck_tien !== undefined && d.ck_tien !== '' && d.ck_tien !== null ? tienSo(d.ck_tien) : Math.round(thanh_tien * ck_pct / 100)) : 0;
    const thue = coThue && THUE.includes(String(d.thue ?? '')) ? String(d.thue ?? '') : '';
    return {
      product_id: Number(d.product_id) || 0, ma_hang: s(d.ma_hang, 60), ten_hang: s(d.ten_hang, 255), dvt: s(d.dvt, 30),
      kho_id: l.kho === 'ck' ? khoHd : (l.kho ? Number(d.kho_id) || khoHd : 0),
      so_luong, don_gia, thanh_tien, ck_pct, ck_tien, thue,
      tien_thue: thue ? Math.round((thanh_tien - ck_tien) * Number(thue) / 100) : 0,
      cp_khl: d.cp_khl ? 1 : 0, nhom_nn: s(d.nhom_nn, 60),
    };
  }).filter(d => d.product_id || d.ten_hang || d.so_luong || d.thanh_tien);
  if (!dong.length) throw new Error('Chưa có dòng hàng nào');
  dong.forEach((d, i) => {
    const n = `Dòng ${i + 1}: `;
    if (!d.ten_hang) throw new Error(n + 'thiếu tên hàng');
    if (d.so_luong < 0 || d.don_gia < 0 || d.thanh_tien < 0) throw new Error(n + 'số lượng / đơn giá / thành tiền không được âm');
    if (d.ck_tien > d.thanh_tien) throw new Error(n + 'chiết khấu lớn hơn thành tiền');
    if (l.kho) {
      // Kho chỉ theo dõi hàng hoá có trong danh mục Sản phẩm OMS
      if (l.nhom !== 'ban' && l.nhom !== 'tra_ban' && !d.product_id) throw new Error(n + 'chọn mã hàng trong danh mục (chứng từ có nhập / xuất kho)');
      if (d.product_id && !d.kho_id) throw new Error(n + 'chưa chọn kho');
      if (d.product_id && !(d.so_luong > 0)) throw new Error(n + 'số lượng phải lớn hơn 0');
    }
  });
  const tong_hang = dong.reduce((a, d) => a + d.thanh_tien, 0), tong_ck = dong.reduce((a, d) => a + d.ck_tien, 0);
  const tong_thue = dong.reduce((a, d) => a + d.tien_thue, 0);
  const tien = l.nhom === 'mua' || l.nhom === 'ban';
  const tt_tt = tien && b.tt_tt === 'ngay' ? 'ngay' : 'chua';
  const pt_tt = b.pt_tt === 'nh' ? 'nh' : 'tm', tk_id = tt_tt === 'ngay' && pt_tt === 'nh' ? Number(b.tk_id) || 0 : 0;
  if (tt_tt === 'ngay' && pt_tt === 'nh' && !tk_id) throw new Error('Chưa chọn tài khoản ngân hàng thanh toán');
  const tong_tt = tong_hang - tong_ck + tong_thue;
  if (tong_tt > 1e14) throw new Error('Số tiền quá lớn');
  const so_ngay_no = Math.max(0, Math.min(3650, parseInt(b.so_ngay_no) || 0));
  return {
    loai_ct: l.ma, nhom: l.nhom, ngay_ht, ngay_ct, so_ct: s(b.so_ct, 20).toUpperCase(), so_kho: s(b.so_kho, 20).toUpperCase(),
    so_hd: s(b.so_hd, 30), ky_hieu_hd: s(b.ky_hieu_hd, 20), ngay_hd: ngayOk(b.ngay_hd) ? b.ngay_hd : null,
    nhan_hd: l.nhom === 'mua' ? (b.nhan_hd ? 1 : 0) : 0, lap_hd: l.nhom === 'ban' ? (b.lap_hd || s(b.so_hd, 30) ? 1 : 0) : 0,
    dt_ma: s(b.dt_ma, 50), dt_ten: s(b.dt_ten, 255), mst: s(b.mst, 20), dia_chi: s(b.dia_chi, 255), nguoi: s(b.nguoi, 120),
    nv: s(b.nv, 120), dien_giai: s(b.dien_giai, 500) || l.ten, tham_chieu: s(b.tham_chieu, 255),
    kem_theo: Math.max(0, Math.min(999, parseInt(b.kem_theo) || 0)),
    tt_tt, pt_tt, tk_id, so_ngay_no, han_tt: ngayOk(b.han_tt) ? b.han_tt : null,
    kho_id: l.kho ? khoHd : 0, kho_den_id: khoDen, hd_lq_id: l.nhom.startsWith('tra_') ? Number(b.hd_lq_id) || 0 : 0,
    dong, tong_hang, tong_ck, tong_thue, tong_tt,
    meinv_tid: l.nhom === 'ban' ? s(b.meinv_tid, 40) || null : null,
  };
}

// Tình trạng thanh toán (như cột "TT thanh toán" MISA): tổng − trả lại − đã thu/trả
export function congNo(tong_tt, tra = 0, da_tt = 0) {
  const con = Number(tong_tt) - Number(tra) - Number(da_tt);
  const tt = con <= 0 ? 'Đã thanh toán' : (Number(tra) + Number(da_tt) > 0 ? 'Thanh toán một phần' : 'Chưa thanh toán');
  return { con: Math.max(0, con), tt };
}

// ---- Giá xuất kho: bình quân tức thời theo kho × hàng ----
// rows: dòng chứng từ có hàng (product_id > 0) của các loại có kho, mỗi dòng
//   { id, product_id, kho_id, kho_den_id, so_luong, thanh_tien, ck_tien, loai_ct, ngay_ht, hd_id }
// Trả: moves = [{ id, key, ngay, sl (+/-), gt (+/-), hd_id }] theo thứ tự tính; gia = { lineId: giá vốn của dòng xuất / nhập theo BQ }
export function tinhGiaXuat(rows) {
  const mv = [];
  for (const r of rows) {
    const l = LOAI_HANG_MAP[r.loai_ct]; if (!l || !l.kho || !Number(r.product_id)) continue;
    const sl = Number(r.so_luong) || 0; if (!(sl > 0)) continue;
    const base = { id: Number(r.id), hd_id: Number(r.hd_id), pid: Number(r.product_id), ngay: r.ngay_ht };
    if (l.kho === 'ck') {
      mv.push({ ...base, key: `${r.kho_id}|${r.product_id}`, sl: -sl, cach: 'bq', thu: 1, phu: 0 });
      mv.push({ ...base, key: `${r.kho_den_id}|${r.product_id}`, sl, cach: 'theo', thu: 1, phu: 1 });
    } else if (l.gia === 'co') {
      const v = Number(r.thanh_tien) - Number(r.ck_tien || 0);
      mv.push({ ...base, key: `${r.kho_id}|${r.product_id}`, sl: l.kho * sl, cach: 'co', gtCo: l.kho * v, thu: l.kho > 0 ? 0 : 1, phu: 0 });
    } else {
      mv.push({ ...base, key: `${r.kho_id}|${r.product_id}`, sl: l.kho * sl, cach: 'bq', thu: 1, phu: 0 });
    }
  }
  // Cùng ngày: nhập có giá (mua, nhập kho) trước, rồi xuất / nhập theo bình quân; chuyển kho: xuất rồi mới nhập
  mv.sort((a, b) => a.ngay < b.ngay ? -1 : a.ngay > b.ngay ? 1 : a.thu - b.thu || a.hd_id - b.hd_id || a.id - b.id || a.phu - b.phu);
  const st = {}, gia = {};
  let ckGt = 0;
  for (const m of mv) {
    const t = st[m.key] ||= { sl: 0, gt: 0, avg: 0 };
    const avg = t.sl > 0 ? t.gt / t.sl : t.avg;
    let gt;
    if (m.cach === 'co') gt = m.gtCo;
    else if (m.cach === 'theo') gt = ckGt;
    else if (m.sl < 0) { const q = -m.sl; gt = -(t.sl > 0 && q >= t.sl ? t.gt + Math.round((q - t.sl) * avg) : Math.round(q * avg)); }
    else gt = Math.round(m.sl * avg);
    t.sl = Math.round((t.sl + m.sl) * 1000) / 1000; t.gt += gt;
    if (t.sl === 0) t.gt = 0;
    if (t.sl > 0) t.avg = t.gt / t.sl;
    m.gt = gt;
    if (m.cach === 'bq' && m.sl < 0 && !m.phu) { gia[m.id] = -gt; ckGt = -gt; }
    else if (m.cach === 'bq') gia[m.id] = gt;
  }
  return { moves: mv, gia, ton: st };
}

// Báo cáo tồn kho (đầu kỳ / nhập / xuất / cuối kỳ) từ moves
export function baoCaoTon(moves, since, until) {
  const out = {};
  for (const m of moves) {
    if (until && m.ngay > until) continue;
    const o = out[m.key] ||= { key: m.key, dau_sl: 0, dau_gt: 0, nhap_sl: 0, nhap_gt: 0, xuat_sl: 0, xuat_gt: 0 };
    if (since && m.ngay < since) { o.dau_sl += m.sl; o.dau_gt += m.gt; }
    else if (m.sl > 0) { o.nhap_sl += m.sl; o.nhap_gt += m.gt; }
    else { o.xuat_sl -= m.sl; o.xuat_gt -= m.gt; }
  }
  return Object.values(out).map(o => {
    const r = x => Math.round(x * 1000) / 1000;
    return { ...o, dau_sl: r(o.dau_sl), nhap_sl: r(o.nhap_sl), xuat_sl: r(o.xuat_sl),
      cuoi_sl: r(o.dau_sl + o.nhap_sl - o.xuat_sl), cuoi_gt: o.dau_gt + o.nhap_gt - o.xuat_gt };
  });
}

// Đơn OMS (Ship thành công) → body chứng từ bán hàng. sps = oms_products, map = oms_ton_sp_map, khoId = kho của đơn.
export function ctTuDon(o, sps, map, khoId, ngayHt) {
  const ten = String(o.san_pham || '').trim() || 'Hàng hoá';
  const m = map['ten:' + spKey(ten)];
  const pid = m?.product_id || khopSp(ten, sps);
  const he = m?.he_so || 1;
  const sp = sps.find(p => Number(p.id) === Number(pid));
  const slDon = Math.max(1, Number(o.so_luong) || 1);
  const giam = Math.max(0, Number(o.giam_gia) || 0);
  const tt = Math.max(0, Number(o.tong_tien) || 0) + giam;
  const sl = slDon * he;
  const dong = [{ product_id: pid || 0, ma_hang: sp?.ma_sp || '', ten_hang: ten.slice(0, 255), dvt: '', kho_id: pid ? khoId : 0,
    so_luong: sl, don_gia: Math.round(tt / sl), thanh_tien: tt, ck_tien: Math.min(giam, tt), thue: '' }];
  if (Number(o.phi_ship) > 0) dong.push({ product_id: 0, ma_hang: '', ten_hang: 'Phí vận chuyển', dvt: '', kho_id: 0, so_luong: 1, don_gia: Number(o.phi_ship), thanh_tien: Number(o.phi_ship), thue: '' });
  const dc = o.dia_chi_full || [o.dia_chi, o.phuong, o.quan, o.tinh].filter(Boolean).join(', ');
  return {
    loai_ct: 'ban_1', ngay_ht: ngayHt, ngay_ct: ngayHt, dt_ten: (o.ten_kh || 'Khách lẻ').slice(0, 255), nguoi: (o.ten_kh || '').slice(0, 120),
    dia_chi: String(dc || '').slice(0, 255), nv: String(o.sale_phu_trach || '').slice(0, 120),
    dien_giai: `Bán hàng đơn OMS #${o.id}${o.ma_van_don ? ' (VĐ ' + o.ma_van_don + ')' : ''}`.slice(0, 500),
    tham_chieu: `#${o.id}`, so_hd: Number(o.da_xuat_hd) === 1 ? String(o.so_hd || '') : '', ky_hieu_hd: Number(o.da_xuat_hd) === 1 ? String(o.hd_series || '') : '',
    lap_hd: Number(o.da_xuat_hd) === 1 ? 1 : 0, tt_tt: 'chua', kho_id: khoId, dong, chuaGhepSp: !pid,
  };
}

// ---- Hoá đơn meInvoice (POST /invoice/paging, đã kiểm chứng 11/12/2026 trên tài khoản kiểm thử MISA) ----
// Data là chuỗi JSON { PageData: chuỗi JSON mảng hoá đơn, TotalCount }. Mỗi hoá đơn có đủ dòng hàng (OriginalInvoiceDetail).
export function docTrangMeInv(d) {
  const p = v => { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return null; } };
  const D = p(d?.Data ?? d?.data) || {};
  const items = p(D.PageData ?? D.pageData) || [];
  return { items: Array.isArray(items) ? items : [], total: Number(D.TotalCount ?? D.totalCount) || 0 };
}
const thueMeInv = v => { const m = /^(\d+(?:[.,]\d+)?)\s*%$/.exec(String(v || '').trim()); return m && THUE.includes(String(Number(m[1].replace(',', '.')))) ? String(Number(m[1].replace(',', '.'))) : ''; };
// Hoá đơn meInvoice → bản gọn gửi trình duyệt (chỉ trường cần dùng)
export function gonMeInv(x) {
  const n = v => Number(v) || 0;
  const loai = x.ReferenceType === 1 ? 'Hóa đơn thay thế' : x.ReferenceType === 2 ? 'Hóa đơn điều chỉnh' : 'Hóa đơn mới';
  return {
    tid: String(x.TransactionID || ''), ref: String(x.RefID || ''), so: String(x.InvNo || ''), ky: String(x.InvSeries || ''), mau: String(x.InvTemplateNo || String(x.InvSeries || '').slice(0, 1)),
    ngay: String(x.InvDate || '').slice(0, 10), ten_loai: String(x.InvoiceName || ''), tt_hd: loai,
    may_tinh_tien: String(x.InvSeries || '')[4] === 'M',
    kh_ma: String(x.BuyerCode || '').trim(), kh: String(x.BuyerLegalName || x.BuyerFullName || '').trim(), nguoi: String(x.BuyerFullName || '').trim(),
    mst: String(x.BuyerTaxCode || '').trim(), dia_chi: String(x.BuyerAddress || '').trim(), sdt: String(x.BuyerPhoneNumber || '').trim(),
    don: String(x.BuyerOrderCode || '').trim(), pttt: String(x.PaymentMethodName || ''),
    tong_hang: n(x.TotalSaleAmountOC ?? x.TotalAmountWithoutVATOC), tong_ck: n(x.TotalDiscountAmountOC), tong_thue: n(x.TotalVATAmountOC), tong: n(x.TotalAmountOC ?? x.TotalAmount),
    goc: x.ReferenceType ? `${x.OrgInvTemplateNo || ''}${x.OrgInvSeries || ''} số ${x.OrgInvNo || ''}` : '',
    dong: (x.OriginalInvoiceDetail || []).map(d => ({ loai: n(d.ItemType) || 1, ma: String(d.ItemCode || '').trim(), ten: String(d.ItemName || '').trim(), dvt: String(d.UnitName || '').trim(),
      sl: n(d.Quantity), gia: n(d.UnitPrice), tien: n(d.AmountOC ?? d.Amount), ck: n(d.DiscountAmountOC ?? d.DiscountAmount), thue: String(d.VATRateName || ''), tien_thue: n(d.VATAmountOC ?? d.VATAmount) })),
  };
}
// Hoá đơn (bản gọn) → body chứng từ bán hàng (như "Lập Chứng từ bán hàng" của MISA).
// Dòng: 1 / 5 hàng hoá, 2 khuyến mại (giá 0), 3 chiết khấu thương mại → chia vào chiết khấu các dòng hàng, 4 ghi chú → bỏ.
// Mã hàng: ItemCode = mã SP OMS → ghép tay ở tab Tự trừ tồn (ten:) → tên gần đúng (khopSp). Không ghép được → dòng không mã hàng (không xuất kho).
export function ctTuMeInv(inv, sps, map, khoId) {
  const spMa = Object.fromEntries(sps.filter(p => p.ma_sp).map(p => [String(p.ma_sp).trim().toUpperCase(), p]));
  const dong = [];
  let ckTm = 0, chuaGhep = 0;
  for (const d of inv.dong || []) {
    if (d.loai === 4) continue;
    if (d.loai === 3) { ckTm += Math.abs(Math.round(d.tien)); continue; }
    const ten = d.ten || 'Hàng hoá';
    const m = map['ten:' + spKey(ten)];
    const sp = (d.ma && spMa[d.ma.toUpperCase()]) || sps.find(p => Number(p.id) === Number(m?.product_id || khopSp(ten, sps)));
    const he = sp && m && Number(m.product_id) === Number(sp.id) ? m.he_so || 1 : 1;
    const km = d.loai === 2;
    const tien = km ? 0 : Math.max(0, Math.round(d.tien || d.sl * d.gia));
    const sl = Math.max(0, Number(d.sl) || 0) * he;
    if (!sp) chuaGhep++;
    dong.push({ product_id: sp ? Number(sp.id) : 0, ma_hang: sp?.ma_sp || d.ma || '', ten_hang: (km ? ten + ' (khuyến mại)' : ten).slice(0, 255), dvt: d.dvt.slice(0, 30),
      kho_id: sp ? khoId : 0, so_luong: sl, don_gia: sl ? Math.round(tien / sl) : Math.round(d.gia), thanh_tien: tien, ck_tien: Math.min(tien, Math.max(0, Math.round(d.ck))), thue: thueMeInv(d.thue) });
  }
  // Chiết khấu thương mại chia theo tỷ lệ thành tiền còn lại
  if (ckTm) {
    const con = dong.map(d => d.thanh_tien - d.ck_tien), tong = con.reduce((a, b) => a + b, 0);
    let du = Math.min(ckTm, tong);
    dong.forEach((d, i) => { if (!tong) return; const v = i === dong.length - 1 ? du : Math.min(du, Math.round(ckTm * con[i] / tong)); d.ck_tien += Math.min(v, d.thanh_tien - d.ck_tien); du -= v; });
  }
  if (!dong.length) dong.push({ product_id: 0, ma_hang: '', ten_hang: inv.ten_loai || 'Hàng hoá', dvt: '', kho_id: 0, so_luong: 1, don_gia: Math.round(inv.tong), thanh_tien: Math.round(inv.tong), ck_tien: 0, thue: '' });
  const kh = inv.kh || 'Bán cho người tiêu dùng';
  return {
    loai_ct: 'ban_1', ngay_ht: inv.ngay, ngay_ct: inv.ngay, dt_ma: inv.kh_ma.slice(0, 50), dt_ten: kh.slice(0, 255), mst: inv.mst.slice(0, 20), dia_chi: inv.dia_chi.slice(0, 255),
    nguoi: (inv.nguoi || '').slice(0, 120), dien_giai: `Bán hàng ${kh} theo hóa đơn số ${inv.so}`.slice(0, 500),
    tham_chieu: (inv.don ? 'ĐH ' + inv.don : '').slice(0, 255), so_hd: inv.so, ky_hieu_hd: inv.ky, ngay_hd: inv.ngay, lap_hd: 1,
    tt_tt: 'chua', pt_tt: 'tm', kho_id: khoId, dong, meinv_tid: inv.tid, chuaGhepSp: chuaGhep,
  };
}

// Ngày (giờ VN) của 1 thời điểm UTC "YYYY-MM-DD HH:MM:SS" / Date
export const ngayVN = v => { if (!v) return ''; const d = v instanceof Date ? v : new Date(String(v).replace(' ', 'T') + 'Z'); return isNaN(d) ? '' : new Date(d.getTime() + 7 * 3600000).toISOString().slice(0, 10); };

// =====================================================================
export function mountKeToanHang(app, { db, getPool, admin, jsonParser, wrap, ensure: ensureCt, nguoi, utcStr, log: logCt, cnOf, soCtMoiCt, misa = null }) {
  let ready = null;
  const ensure = () => (ready ||= ensureNow().catch(e => { ready = null; throw e; }));
  async function ensureNow() {
    await ensureCt();
    // Chứng từ hàng: mua / bán / trả lại / nhập / xuất / chuyển kho. del_key như oms_kt_ct.
    // so_kho: số phiếu xuất (XK) của chứng từ bán / số phiếu nhập (NK) của trả lại hàng bán (NULL = không có).
    // order_id: đơn OMS sinh ra chứng từ bán (NULL = lập tay); UNIQUE để 2 tiến trình không lập trùng.
    await db(`CREATE TABLE IF NOT EXISTS oms_kt_hd (
      id INT AUTO_INCREMENT PRIMARY KEY, chi_nhanh_id INT NOT NULL DEFAULT 1,
      nhom VARCHAR(8) NOT NULL, loai_ct VARCHAR(12) NOT NULL, so_ct VARCHAR(20) NOT NULL, so_kho VARCHAR(20) NULL,
      ngay_ht VARCHAR(10) NOT NULL, ngay_ct VARCHAR(10) NOT NULL,
      so_hd VARCHAR(30) NOT NULL DEFAULT '', ky_hieu_hd VARCHAR(20) NOT NULL DEFAULT '', ngay_hd VARCHAR(10) NULL,
      nhan_hd TINYINT NOT NULL DEFAULT 0, lap_hd TINYINT NOT NULL DEFAULT 0,
      dt_ma VARCHAR(50) NOT NULL DEFAULT '', dt_ten VARCHAR(255) NOT NULL DEFAULT '', mst VARCHAR(20) NOT NULL DEFAULT '',
      dia_chi VARCHAR(255) NOT NULL DEFAULT '', nguoi VARCHAR(120) NOT NULL DEFAULT '', nv VARCHAR(120) NOT NULL DEFAULT '',
      dien_giai VARCHAR(500) NOT NULL DEFAULT '', tham_chieu VARCHAR(255) NOT NULL DEFAULT '', kem_theo INT NOT NULL DEFAULT 0,
      tt_tt VARCHAR(5) NOT NULL DEFAULT 'chua', pt_tt VARCHAR(3) NOT NULL DEFAULT 'tm', tk_id INT NOT NULL DEFAULT 0,
      so_ngay_no INT NOT NULL DEFAULT 0, han_tt VARCHAR(10) NULL,
      kho_id INT NOT NULL DEFAULT 0, kho_den_id INT NOT NULL DEFAULT 0, hd_lq_id INT NOT NULL DEFAULT 0,
      tong_hang BIGINT NOT NULL DEFAULT 0, tong_ck BIGINT NOT NULL DEFAULT 0, tong_thue BIGINT NOT NULL DEFAULT 0,
      tong_tt BIGINT NOT NULL DEFAULT 0, gia_von BIGINT NOT NULL DEFAULT 0,
      order_id INT NULL, ct_tt_id INT NOT NULL DEFAULT 0,
      nguoi_tao VARCHAR(160) NOT NULL DEFAULT '', tao_at VARCHAR(19) NOT NULL DEFAULT '',
      nguoi_sua VARCHAR(160) NOT NULL DEFAULT '', sua_at VARCHAR(19) NULL,
      del_key INT NOT NULL DEFAULT 0, xoa_at VARCHAR(19) NULL, nguoi_xoa VARCHAR(160) NOT NULL DEFAULT '',
      UNIQUE KEY uq_so (chi_nhanh_id, so_ct, del_key), UNIQUE KEY uq_so_kho (chi_nhanh_id, so_kho, del_key),
      UNIQUE KEY uq_don (order_id, nhom, del_key),
      INDEX idx_ngay (chi_nhanh_id, del_key, nhom, ngay_ht), INDEX idx_lq (hd_lq_id)
    ) CHARACTER SET utf8mb4`);
    await db(`CREATE TABLE IF NOT EXISTS oms_kt_hd_dong (
      id INT AUTO_INCREMENT PRIMARY KEY, hd_id INT NOT NULL DEFAULT 0, stt INT NOT NULL DEFAULT 0,
      product_id INT NOT NULL DEFAULT 0, ma_hang VARCHAR(60) NOT NULL DEFAULT '', ten_hang VARCHAR(255) NOT NULL DEFAULT '',
      dvt VARCHAR(30) NOT NULL DEFAULT '', kho_id INT NOT NULL DEFAULT 0,
      so_luong DECIMAL(18,3) NOT NULL DEFAULT 0, don_gia BIGINT NOT NULL DEFAULT 0, thanh_tien BIGINT NOT NULL DEFAULT 0,
      ck_pct DECIMAL(6,2) NOT NULL DEFAULT 0, ck_tien BIGINT NOT NULL DEFAULT 0, thue VARCHAR(3) NOT NULL DEFAULT '',
      tien_thue BIGINT NOT NULL DEFAULT 0, cp_khl TINYINT NOT NULL DEFAULT 0, nhom_nn VARCHAR(60) NOT NULL DEFAULT '',
      gia_von BIGINT NOT NULL DEFAULT 0,
      INDEX idx_hd (hd_id), INDEX idx_sp (product_id)
    ) CHARACTER SET utf8mb4`);
    await db(`CREATE TABLE IF NOT EXISTS oms_kt_hd_log (
      id INT AUTO_INCREMENT PRIMARY KEY, hd_id INT NOT NULL, at VARCHAR(19) NOT NULL,
      nguoi VARCHAR(160) NOT NULL DEFAULT '', hanh_dong VARCHAR(40) NOT NULL, chi_tiet TEXT, INDEX idx_hd (hd_id)
    ) CHARACTER SET utf8mb4`);
    // meinv_tid: TransactionID hoá đơn meInvoice đã lập chứng từ (Lấy hóa đơn từ meInvoice); xoá chứng từ thì lập lại được
    await db('ALTER TABLE oms_kt_hd ADD COLUMN meinv_tid VARCHAR(40) NULL').catch(e => { if (e.code !== 'ER_DUP_FIELDNAME') throw e; });
    await db('ALTER TABLE oms_kt_hd ADD UNIQUE KEY uq_meinv (chi_nhanh_id, meinv_tid, del_key)').catch(e => { if (e.code !== 'ER_DUP_KEYNAME') throw e; });
    // Kiểm kê kho (kế toán): dong = JSON [{product_id, ma, ten, so_so, gt_so, so_dem}]
    await db(`CREATE TABLE IF NOT EXISTS oms_kt_kk_kho (
      id INT AUTO_INCREMENT PRIMARY KEY, chi_nhanh_id INT NOT NULL DEFAULT 1, kho_id INT NOT NULL DEFAULT 0,
      ngay VARCHAR(10) NOT NULL, muc_dich VARCHAR(255) NOT NULL DEFAULT '', ket_luan VARCHAR(500) NOT NULL DEFAULT '',
      dong MEDIUMTEXT, nk_id INT NOT NULL DEFAULT 0, xk_id INT NOT NULL DEFAULT 0,
      nguoi VARCHAR(160) NOT NULL DEFAULT '', at VARCHAR(19) NOT NULL DEFAULT '', del_key INT NOT NULL DEFAULT 0,
      INDEX idx_cn (chi_nhanh_id, ngay)
    ) CHARACTER SET utf8mb4`);
  }
  const logHd = (hdId, who, hd, ct = '') => db('INSERT INTO oms_kt_hd_log (hd_id, at, nguoi, hanh_dong, chi_tiet) VALUES (?,?,?,?,?)',
    [hdId, utcStr(), typeof who === 'string' ? who : nguoi(who), hd, String(ct).slice(0, 4000)]).catch(e => console.error('[OMS KT] lịch sử hàng:', e.message));
  const fmt = n => Number(n || 0).toLocaleString('vi-VN');
  const cfg = async k => (await db('SELECT config_value FROM oms_config WHERE config_key=?', [k]))[0]?.config_value ?? '';
  const setCfg = (k, v) => db('INSERT INTO oms_config (config_key, config_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE config_value=VALUES(config_value)', [k, String(v)]);

  async function soMoi(cn, tienTo) {
    const ds = await db('SELECT so_ct AS s FROM oms_kt_hd WHERE chi_nhanh_id=? AND del_key=0 AND so_ct LIKE ? UNION ALL SELECT so_kho FROM oms_kt_hd WHERE chi_nhanh_id=? AND del_key=0 AND so_kho LIKE ?',
      [cn, tienTo + '%', cn, tienTo + '%']);
    return soKe(ds.map(r => r.s), tienTo);
  }
  const khoCuaCn = cn => db('SELECT id, ten_kho, chi_nhanh_id, active FROM oms_warehouses WHERE chi_nhanh_id IN (0, ?) ORDER BY active DESC, id', [cn]);

  // ---- Đã thanh toán / trả lại theo chứng từ ----
  async function daTtMap(ids, boCtId = 0) {
    if (!ids.length) return {};
    const rows = await db(`SELECT d.hd_id, SUM(d.so_tien) AS t FROM oms_kt_ct_dong d JOIN oms_kt_ct c ON c.id=d.ct_id AND c.del_key=0
      WHERE d.hd_id IN (${ids.map(() => '?').join(',')})${boCtId ? ' AND c.id<>?' : ''} GROUP BY d.hd_id`, boCtId ? [...ids, boCtId] : ids);
    return Object.fromEntries(rows.map(r => [r.hd_id, Number(r.t)]));
  }
  async function traMap(ids, boId = 0) {
    if (!ids.length) return {};
    const rows = await db(`SELECT hd_lq_id, SUM(tong_tt) AS t FROM oms_kt_hd WHERE del_key=0 AND nhom IN ('tra_ban','tra_mua')
      AND hd_lq_id IN (${ids.map(() => '?').join(',')})${boId ? ' AND id<>?' : ''} GROUP BY hd_lq_id`, boId ? [...ids, boId] : ids);
    return Object.fromEntries(rows.map(r => [r.hd_lq_id, Number(r.t)]));
  }

  // Gọi từ POST /oms/api/kt/ct (thu / trả tiền theo hoá đơn): '' = hợp lệ
  async function kiemTraThanhToan(cn, loai, dong, ctId = 0) {
    await ensure();
    const ids = dong.map(d => d.hd_id);
    const hds = await db(`SELECT id, so_ct, nhom, tong_tt, chi_nhanh_id FROM oms_kt_hd WHERE del_key=0 AND id IN (${ids.map(() => '?').join(',')})`, ids);
    const tt = await daTtMap(ids, ctId), tra = await traMap(ids);
    for (const d of dong) {
      const h = hds.find(x => x.id === d.hd_id);
      if (!h || Number(h.chi_nhanh_id) !== cn) return 'Chứng từ ' + (loai === 'ban' ? 'bán' : 'mua') + ' hàng không còn hoặc không thuộc chi nhánh này';
      if (h.nhom !== loai) return `${h.so_ct} không phải chứng từ ${loai === 'ban' ? 'bán hàng' : 'mua hàng'}`;
      const con = Number(h.tong_tt) - (tra[h.id] || 0) - (tt[h.id] || 0);
      if (d.so_tien > con) return `${h.so_ct}: số ${loai === 'ban' ? 'thu' : 'trả'} ${fmt(d.so_tien)} lớn hơn số còn phải ${loai === 'ban' ? 'thu' : 'trả'} ${fmt(con)}`;
    }
    return '';
  }

  // ---- Tính giá xuất kho (ghi gia_von vào dòng + tổng chứng từ xuất / chuyển kho) ----
  async function docMoves(cn) {
    return db(`SELECT d.id, d.hd_id, d.product_id, d.kho_id, d.so_luong, d.thanh_tien, d.ck_tien, d.gia_von, h.kho_den_id, h.loai_ct, h.ngay_ht
      FROM oms_kt_hd_dong d JOIN oms_kt_hd h ON h.id=d.hd_id
      WHERE h.chi_nhanh_id=? AND h.del_key=0 AND d.product_id>0 AND h.loai_ct<>'mua_dv'`, [cn]);
  }
  const dangTinh = {};
  async function tinhGia(cn) {
    if (dangTinh[cn]) { dangTinh[cn].lai = true; return dangTinh[cn].p; }
    const job = dangTinh[cn] = { lai: false };
    job.p = (async () => {
      let n = 0;
      do {
        job.lai = false;
        const rows = await docMoves(cn);
        const { gia } = tinhGiaXuat(rows);
        const doi = rows.filter(r => gia[r.id] !== undefined && Number(r.gia_von) !== gia[r.id]).map(r => [r.id, gia[r.id]]);
        for (let i = 0; i < doi.length; i += 500) {
          const part = doi.slice(i, i + 500);
          await db(`UPDATE oms_kt_hd_dong SET gia_von = CASE id ${part.map(() => 'WHEN ? THEN ?').join(' ')} END WHERE id IN (${part.map(() => '?').join(',')})`,
            [...part.flat(), ...part.map(p => p[0])]);
        }
        n += doi.length;
        // Tổng giá vốn của chứng từ; chứng từ xuất kho / chuyển kho: tổng tiền = giá vốn
        await db(`UPDATE oms_kt_hd h JOIN (SELECT hd_id, SUM(gia_von) AS g FROM oms_kt_hd_dong GROUP BY hd_id) x ON x.hd_id=h.id
          SET h.gia_von=x.g WHERE h.chi_nhanh_id=? AND h.del_key=0 AND h.gia_von<>x.g`, [cn]);
        await db(`UPDATE oms_kt_hd SET tong_hang=gia_von, tong_tt=gia_von WHERE chi_nhanh_id=? AND del_key=0 AND nhom IN ('xk','ck') AND tong_tt<>gia_von`, [cn]);
        await db(`UPDATE oms_kt_hd_dong d JOIN oms_kt_hd h ON h.id=d.hd_id SET d.thanh_tien=d.gia_von,
          d.don_gia=IF(d.so_luong>0, ROUND(d.gia_von/d.so_luong), 0) WHERE h.chi_nhanh_id=? AND h.del_key=0 AND h.nhom IN ('xk','ck') AND d.thanh_tien<>d.gia_von`, [cn]);
      } while (job.lai);
      return n;
    })().finally(() => { if (dangTinh[cn] === job) delete dangTinh[cn]; });
    return job.p;
  }
  const tinhGiaNen = cn => tinhGia(cn).catch(e => console.error('[OMS KT] tính giá xuất:', e.message));

  // ---- Danh sách ----
  const VIEW = {
    mua: "h.nhom='mua'", mua_nhan: "h.nhom='mua' AND h.nhan_hd=0", tra_mua: "h.nhom='tra_mua'",
    ban: "h.nhom='ban'", ban_hd: "h.nhom='ban' AND h.so_hd<>''", tra_ban: "h.nhom='tra_ban'",
    nk: "(h.nhom IN ('nk','tra_ban') OR h.loai_ct='mua_kho')", xk: "(h.nhom IN ('xk','ban') OR (h.nhom='tra_mua' AND h.loai_ct<>'gg_mua'))", ck: "h.nhom='ck'",
  };
  function dieuKien(req) {
    const q = req.query, w = ['h.chi_nhanh_id=?', 'h.del_key=0', VIEW[q.view] || VIEW.mua], p = [cnOf(req)];
    if (ngayOk(q.since)) { w.push('h.ngay_ht>=?'); p.push(q.since); }
    if (ngayOk(q.until)) { w.push('h.ngay_ht<=?'); p.push(q.until); }
    if (q.loai && LOAI_HANG_MAP[q.loai]) { w.push('h.loai_ct=?'); p.push(q.loai); }
    if (q.oms === '1') w.push('h.order_id IS NOT NULL'); else if (q.oms === '0') w.push('h.order_id IS NULL');
    if (q.chuaSp === '1') w.push("EXISTS (SELECT 1 FROM oms_kt_hd_dong d WHERE d.hd_id=h.id AND d.product_id=0 AND d.ten_hang<>'Phí vận chuyển')");
    const tim = String(q.q || '').trim();
    if (tim) {
      const like = '%' + tim.replace(/[%_]/g, m => '\\' + m) + '%';
      w.push(`(h.so_ct LIKE ? OR h.so_kho LIKE ? OR h.so_hd LIKE ? OR h.dt_ten LIKE ? OR h.dt_ma LIKE ? OR h.dien_giai LIKE ? OR h.tham_chieu LIKE ?
        OR EXISTS (SELECT 1 FROM oms_kt_hd_dong d WHERE d.hd_id=h.id AND (d.ten_hang LIKE ? OR d.ma_hang LIKE ?)))`);
      p.push(like, like, like, like, like, like, like, like, like);
    }
    return { sql: w.join(' AND '), p };
  }
  app.get('/oms/api/kt/hang', admin, wrap(async (req, res) => {
    await ensure();
    const { sql, p } = dieuKien(req);
    const size = Math.min(5000, Math.max(1, Number(req.query.size) || 20)), page = Math.max(1, Number(req.query.page) || 1);
    const [t] = await db(`SELECT COUNT(*) AS n, COALESCE(SUM(h.tong_tt),0) AS tong, COALESCE(SUM(h.tong_hang - h.tong_ck),0) AS hang, COALESCE(SUM(h.gia_von),0) AS gv FROM oms_kt_hd h WHERE ${sql}`, p);
    const rows = await db(`SELECT h.*, o.trang_thai AS don_tt, w.ten_kho, w2.ten_kho AS ten_kho_den FROM oms_kt_hd h
      LEFT JOIN oms_orders o ON o.id=h.order_id LEFT JOIN oms_warehouses w ON w.id=h.kho_id LEFT JOIN oms_warehouses w2 ON w2.id=h.kho_den_id
      WHERE ${sql} ORDER BY h.ngay_ht DESC, h.id DESC LIMIT ? OFFSET ?`, [...p, size, (page - 1) * size]);
    const ids = rows.map(r => r.id);
    const [tt, tra] = await Promise.all([daTtMap(ids), traMap(ids)]);
    res.json({ rows: rows.map(r => {
      const cn = congNo(r.tong_tt, tra[r.id] || 0, tt[r.id] || 0);
      return { ...r, tong_hang: Number(r.tong_hang), tong_ck: Number(r.tong_ck), tong_thue: Number(r.tong_thue), tong_tt: Number(r.tong_tt),
        gia_von: Number(r.gia_von), da_tt: tt[r.id] || 0, tra: tra[r.id] || 0, con_no: cn.con, tt_thanh_toan: cn.tt, kieu: LOAI_HANG_MAP[r.loai_ct]?.ten || r.loai_ct };
    }), total: Number(t.n), tong: Number(t.tong), tongHang: Number(t.hang), tongGv: Number(t.gv) });
  }));

  app.get('/oms/api/kt/hang/dm', admin, wrap(async (req, res) => {
    await ensure();
    const cn = cnOf(req);
    const [sp, kho] = await Promise.all([db('SELECT id, ma_sp, ten_sp, gia_ban, gia_nhap, active FROM oms_products ORDER BY active DESC, ten_sp'), khoCuaCn(cn)]);
    res.json({ sp: sp.map(x => ({ ...x, gia_ban: Number(x.gia_ban), gia_nhap: Number(x.gia_nhap) })), kho, loai: LOAI_HANG,
      banTu: await cfg('kt_ban_tu_' + cn), dongBo: JSON.parse((await cfg('kt_ban_bao_' + cn)) || 'null') });
  }));
  app.get('/oms/api/kt/hang/so-moi', admin, wrap(async (req, res) => {
    await ensure();
    const l = LOAI_HANG_MAP[req.query.loai];
    if (!l) return res.status(400).json({ error: 'Loại chứng từ không hợp lệ' });
    const cn = cnOf(req);
    res.json({ so_ct: await soMoi(cn, l.tienTo), so_kho: l.khoTienTo ? await soMoi(cn, l.khoTienTo) : '' });
  }));

  app.get('/oms/api/kt/hang/:id(\\d+)', admin, wrap(async (req, res) => {
    await ensure();
    const id = Number(req.params.id);
    const [h] = await db(`SELECT h.*, o.trang_thai AS don_tt, w.ten_kho, w2.ten_kho AS ten_kho_den, lq.so_ct AS lq_so_ct FROM oms_kt_hd h
      LEFT JOIN oms_orders o ON o.id=h.order_id LEFT JOIN oms_warehouses w ON w.id=h.kho_id LEFT JOIN oms_warehouses w2 ON w2.id=h.kho_den_id
      LEFT JOIN oms_kt_hd lq ON lq.id=h.hd_lq_id WHERE h.id=?`, [id]);
    if (!h) return res.status(404).json({ error: 'Không tìm thấy chứng từ' });
    const dong = await db(`SELECT d.*, w.ten_kho FROM oms_kt_hd_dong d LEFT JOIN oms_warehouses w ON w.id=d.kho_id WHERE d.hd_id=? ORDER BY d.stt, d.id`, [id]);
    const thanhToan = await db(`SELECT c.id, c.so_ct, c.ngay_ht, c.loai_ct, d.so_tien FROM oms_kt_ct_dong d JOIN oms_kt_ct c ON c.id=d.ct_id AND c.del_key=0
      WHERE d.hd_id=? ORDER BY c.ngay_ht, c.id`, [id]);
    const traLai = await db("SELECT id, so_ct, ngay_ht, tong_tt FROM oms_kt_hd WHERE del_key=0 AND hd_lq_id=? AND nhom IN ('tra_ban','tra_mua') ORDER BY ngay_ht, id", [id]);
    const lichSu = await db('SELECT at, nguoi, hanh_dong, chi_tiet FROM oms_kt_hd_log WHERE hd_id=? ORDER BY id DESC LIMIT 100', [id]);
    const da = thanhToan.reduce((a, x) => a + Number(x.so_tien), 0), tr = traLai.reduce((a, x) => a + Number(x.tong_tt), 0);
    const cn = congNo(h.tong_tt, tr, da);
    res.json({ hd: { ...h, tong_tt: Number(h.tong_tt), tong_hang: Number(h.tong_hang), tong_ck: Number(h.tong_ck), tong_thue: Number(h.tong_thue),
      gia_von: Number(h.gia_von), da_tt: da, tra: tr, con_no: cn.con, tt_thanh_toan: cn.tt, kieu: LOAI_HANG_MAP[h.loai_ct]?.ten || '' },
      dong: dong.map(d => ({ ...d, so_luong: Number(d.so_luong), don_gia: Number(d.don_gia), thanh_tien: Number(d.thanh_tien), ck_pct: Number(d.ck_pct),
        ck_tien: Number(d.ck_tien), tien_thue: Number(d.tien_thue), gia_von: Number(d.gia_von) })),
      thanhToan: thanhToan.map(x => ({ ...x, so_tien: Number(x.so_tien) })), traLai: traLai.map(x => ({ ...x, tong_tt: Number(x.tong_tt) })), lichSu });
  }));

  // ---- Phiếu thu / chi tự lập khi "Thanh toán ngay" (hd_goc_id = chứng từ hàng; chỉ sửa / xoá qua chứng từ gốc) ----
  async function ghiPhieuTt(conn, cn, hdId, c, req, cuCtId) {
    const ban = c.nhom === 'ban';
    if (c.tt_tt !== 'ngay') {
      if (cuCtId) { await conn.query('UPDATE oms_kt_ct SET del_key=id, xoa_at=?, nguoi_xoa=? WHERE id=? AND del_key=0', [utcStr(), nguoi(req), cuCtId]); }
      return 0;
    }
    const loai = `${c.pt_tt}_${ban ? 'thu' : 'chi'}_hd`;
    const so = c.pt_tt, chieu = ban ? 'thu' : 'chi';
    const lyDo = `${ban ? 'Thu tiền bán hàng' : 'Chi tiền mua hàng'} ${c.so_ct}${c.dt_ten ? ' - ' + c.dt_ten : ''}`.slice(0, 500);
    const [cu] = cuCtId ? (await conn.query('SELECT id, so, chieu FROM oms_kt_ct WHERE id=? AND del_key=0', [cuCtId]))[0] : [null];
    let ctId = cu && cu.so === so ? cu.id : 0;
    if (cu && !ctId) await conn.query('UPDATE oms_kt_ct SET del_key=id, xoa_at=?, nguoi_xoa=? WHERE id=?', [utcStr(), nguoi(req), cu.id]);
    const cot = { so, chieu, loai_ct: loai, ngay_ht: c.ngay_ht, ngay_ct: c.ngay_ct, dt_ma: c.dt_ma, dt_ten: c.dt_ten, dia_chi: c.dia_chi,
      nguoi: c.nguoi, ly_do: lyDo, nv: c.nv, tham_chieu: c.so_hd ? 'HĐ ' + c.so_hd : '', tk_id: c.tk_id, tong_tien: c.tong_tt, hd_goc_id: hdId };
    if (ctId) {
      await conn.query(`UPDATE oms_kt_ct SET ${Object.keys(cot).map(k => k + '=?').join(', ')}, nguoi_sua=?, sua_at=? WHERE id=?`, [...Object.values(cot), nguoi(req), utcStr(), ctId]);
      await conn.query('DELETE FROM oms_kt_ct_dong WHERE ct_id=?', [ctId]);
    } else {
      const soCt = await soCtMoiCt(cn, loai);
      const [r] = await conn.query(`INSERT INTO oms_kt_ct (chi_nhanh_id, so_ct, ${Object.keys(cot).join(', ')}, nguoi_tao, tao_at) VALUES (?, ?, ${Object.keys(cot).map(() => '?').join(', ')}, ?, ?)`,
        [cn, soCt, ...Object.values(cot), nguoi(req), utcStr()]);
      ctId = r.insertId;
    }
    if (c.tong_tt > 0) await conn.query('INSERT INTO oms_kt_ct_dong (ct_id, stt, dien_giai, so_tien, hd_id) VALUES (?,?,?,?,?)', [ctId, 1, lyDo, c.tong_tt, hdId]);
    return ctId;
  }

  // ---- Thêm / sửa ----
  async function luuHd({ cn, id, c, req, orderId = null, who }) {
    const l = LOAI_HANG_MAP[c.loai_ct];
    let cu = null, dongCu = [];
    if (id) {
      [cu] = await db('SELECT * FROM oms_kt_hd WHERE id=? AND del_key=0', [id]);
      if (!cu) throw Object.assign(new Error('Chứng từ không còn (đã bị xoá?)'), { status: 404 });
      if (Number(cu.chi_nhanh_id) !== cn) throw Object.assign(new Error('Không đổi chi nhánh của chứng từ được'), { status: 400 });
      if (cu.nhom !== c.nhom) throw Object.assign(new Error('Không đổi nhóm chứng từ được; xoá rồi lập mới'), { status: 400 });
      dongCu = await db('SELECT ten_hang, so_luong, thanh_tien FROM oms_kt_hd_dong WHERE hd_id=? ORDER BY stt, id', [id]);
    }
    // Kho / hàng / tài khoản thuộc chi nhánh
    const khoIds = [...new Set([c.kho_id, c.kho_den_id, ...c.dong.map(d => d.kho_id)].filter(Boolean))];
    if (khoIds.length) {
      const ok = await db(`SELECT id FROM oms_warehouses WHERE chi_nhanh_id IN (0, ?) AND id IN (${khoIds.map(() => '?').join(',')})`, [cn, ...khoIds]);
      if (ok.length !== khoIds.length) throw Object.assign(new Error('Kho không thuộc chi nhánh này'), { status: 400 });
    }
    const pids = [...new Set(c.dong.map(d => d.product_id).filter(Boolean))];
    if (pids.length) {
      const ok = await db(`SELECT id FROM oms_products WHERE id IN (${pids.map(() => '?').join(',')})`, pids);
      if (ok.length !== pids.length) throw Object.assign(new Error('Có mã hàng không còn trong danh mục Sản phẩm'), { status: 400 });
    }
    if (c.tk_id) {
      const [t] = await db('SELECT id FROM oms_kt_tk WHERE id=? AND chi_nhanh_id=?', [c.tk_id, cn]);
      if (!t) throw Object.assign(new Error('Tài khoản ngân hàng không thuộc chi nhánh này'), { status: 400 });
    }
    if (c.hd_lq_id) {
      const [g] = await db('SELECT id, nhom, chi_nhanh_id FROM oms_kt_hd WHERE id=? AND del_key=0', [c.hd_lq_id]);
      if (!g || Number(g.chi_nhanh_id) !== cn || g.nhom !== (c.nhom === 'tra_ban' ? 'ban' : 'mua')) throw Object.assign(new Error('Chứng từ gốc của hàng trả lại không hợp lệ'), { status: 400 });
    }
    if (id && (c.nhom === 'ban' || c.nhom === 'mua')) {
      // Đã có phiếu thu / chi (ngoài phiếu tự lập) thì tổng mới không được nhỏ hơn số đã thanh toán; "thanh toán ngay" thì không được có phiếu khác
      const khac = Number((await db(`SELECT COALESCE(SUM(d.so_tien),0) AS t FROM oms_kt_ct_dong d JOIN oms_kt_ct c ON c.id=d.ct_id AND c.del_key=0
        WHERE d.hd_id=? AND c.hd_goc_id<>?`, [id, id]))[0].t);
      if (c.tt_tt === 'ngay' && khac) throw Object.assign(new Error(`Chứng từ đã có phiếu thu / chi khác (${fmt(khac)}đ): chọn "Chưa thanh toán"`), { status: 400 });
      const tra = (await traMap([id]))[id] || 0;
      if (khac + tra > c.tong_tt) throw Object.assign(new Error(`Tổng tiền mới nhỏ hơn số đã thanh toán / trả lại (${fmt(khac + tra)}đ)`), { status: 400 });
    }
    // Số phiếu kho (XK / NK) chỉ khi có dòng hàng qua kho (đơn chưa ghép mã hàng → không xuất kho)
    const coKho = !!l.khoTienTo && c.dong.some(d => d.product_id);
    if (!coKho) c.so_kho = '';
    const tuSinh = !c.so_ct, tuSinhKho = coKho && !c.so_kho;
    const conn = await getPool().getConnection();
    let hdId = id;
    try {
      for (let lan = 0; ; lan++) {
        if (tuSinh) c.so_ct = await soMoi(cn, l.tienTo);
        if (tuSinhKho) c.so_kho = await soMoi(cn, l.khoTienTo);
        try {
          await conn.beginTransaction();
          const cot = ['nhom', 'loai_ct', 'so_ct', 'ngay_ht', 'ngay_ct', 'so_hd', 'ky_hieu_hd', 'ngay_hd', 'nhan_hd', 'lap_hd', 'dt_ma', 'dt_ten', 'mst',
            'dia_chi', 'nguoi', 'nv', 'dien_giai', 'tham_chieu', 'kem_theo', 'tt_tt', 'pt_tt', 'tk_id', 'so_ngay_no', 'han_tt', 'kho_id', 'kho_den_id',
            'hd_lq_id', 'tong_hang', 'tong_ck', 'tong_thue', 'tong_tt'];
          const vals = [...cot.map(k => c[k]), coKho ? c.so_kho || null : null];
          if (id) {
            await conn.query(`UPDATE oms_kt_hd SET ${cot.map(k => k + '=?').join(', ')}, so_kho=?, nguoi_sua=?, sua_at=? WHERE id=?`, [...vals, who, utcStr(), id]);
            await conn.query('DELETE FROM oms_kt_hd_dong WHERE hd_id=?', [id]);
          } else {
            const [r] = await conn.query(`INSERT INTO oms_kt_hd (chi_nhanh_id, ${cot.join(', ')}, so_kho, order_id, meinv_tid, nguoi_tao, tao_at) VALUES (?, ${cot.map(() => '?').join(', ')}, ?, ?, ?, ?, ?)`,
              [cn, ...vals, orderId, c.meinv_tid || null, who, utcStr()]);
            hdId = r.insertId;
          }
          await conn.query(`INSERT INTO oms_kt_hd_dong (hd_id, stt, product_id, ma_hang, ten_hang, dvt, kho_id, so_luong, don_gia, thanh_tien, ck_pct, ck_tien, thue, tien_thue, cp_khl, nhom_nn) VALUES ?`,
            [c.dong.map((d, i) => [hdId, i + 1, d.product_id, d.ma_hang, d.ten_hang, d.dvt, d.kho_id, d.so_luong, d.don_gia, d.thanh_tien, d.ck_pct, d.ck_tien, d.thue, d.tien_thue, d.cp_khl, d.nhom_nn])]);
          if (c.nhom === 'ban' || c.nhom === 'mua') {
            const ctId = await ghiPhieuTt(conn, cn, hdId, c, req || { session: {} }, cu ? Number(cu.ct_tt_id) : 0);
            await conn.query('UPDATE oms_kt_hd SET ct_tt_id=? WHERE id=?', [ctId, hdId]);
          }
          await conn.commit();
          break;
        } catch (e) {
          await conn.rollback().catch(() => {});
          if (e.code === 'ER_DUP_ENTRY') {
            if (/uq_don/.test(e.message)) throw Object.assign(new Error('Đơn OMS này đã có chứng từ'), { status: 409, trung: true });
            if (/uq_meinv/.test(e.message)) throw Object.assign(new Error('Hóa đơn meInvoice này đã có chứng từ bán hàng'), { status: 409, trung: true });
            if ((tuSinh || tuSinhKho) && lan < 5) continue;
            throw Object.assign(new Error(`Số chứng từ ${c.so_ct}${c.so_kho ? ' / ' + c.so_kho : ''} đã có. Đổi số khác hoặc để trống để tự sinh.`), { status: 409 });
          }
          throw e;
        }
      }
    } finally { conn.release(); }
    if (!id) await logHd(hdId, who, 'Thêm', `${l.ten} ${c.so_ct}${c.so_kho ? ' / ' + c.so_kho : ''}, ${c.ngay_ht}, ${fmt(c.tong_tt)}đ, ${c.dt_ten || c.dien_giai}`);
    else {
      const doi = [];
      const so = (k, ten, f = v => v) => { if (String(cu[k] ?? '') !== String(c[k] ?? '')) doi.push(`${ten}: ${f(cu[k]) || '(trống)'} → ${f(c[k]) || '(trống)'}`); };
      so('loai_ct', 'Loại', v => LOAI_HANG_MAP[v]?.ten || v); so('so_ct', 'Số CT'); so('ngay_ht', 'Ngày HT'); so('so_hd', 'Số HĐ');
      so('dt_ten', 'Đối tượng'); so('tong_tt', 'Tổng tiền', fmt); so('tt_tt', 'Thanh toán', v => v === 'ngay' ? 'Thanh toán ngay' : 'Chưa thanh toán');
      so('kho_id', 'Kho'); so('dien_giai', 'Diễn giải');
      const dg = a => a.map(d => `${d.ten_hang} × ${Number(d.so_luong)} = ${fmt(d.thanh_tien)}`).join('; ');
      if (dg(dongCu) !== dg(c.dong)) doi.push(`Hàng: ${dg(dongCu)} → ${dg(c.dong)}`);
      await logHd(hdId, who, 'Sửa', doi.join('\n') || 'Lưu (không đổi)');
    }
    if (l.kho) tinhGiaNen(cn);
    return { id: hdId, so_ct: c.so_ct, so_kho: c.so_kho };
  }
  app.post('/oms/api/kt/hang', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    let c;
    try { c = kiemTraHd(req.body || {}); } catch (e) { return res.status(400).json({ error: e.message }); }
    const cn = cnOf(req);
    const [br] = await db('SELECT id FROM oms_branches WHERE id=?', [cn]);
    if (!br) return res.status(400).json({ error: 'Chi nhánh không tồn tại' });
    try { res.json({ ok: true, ...(await luuHd({ cn, id: Number(req.body.id) || 0, c, req, who: nguoi(req) })) }); }
    catch (e) { if (e.status) return res.status(e.status).json({ error: e.message }); throw e; }
  }));
  app.post('/oms/api/kt/hang/:id(\\d+)/xoa', admin, wrap(async (req, res) => {
    await ensure();
    const id = Number(req.params.id);
    const [h] = await db('SELECT * FROM oms_kt_hd WHERE id=? AND del_key=0', [id]);
    if (!h) return res.status(404).json({ error: 'Chứng từ không còn' });
    const [tt] = await db(`SELECT COUNT(*) AS n FROM oms_kt_ct_dong d JOIN oms_kt_ct c ON c.id=d.ct_id AND c.del_key=0 WHERE d.hd_id=? AND c.hd_goc_id<>?`, [id, id]);
    if (Number(tt.n)) return res.status(400).json({ error: 'Chứng từ đã có phiếu thu / chi theo hoá đơn: xoá các phiếu đó trước' });
    const [tr] = await db("SELECT COUNT(*) AS n FROM oms_kt_hd WHERE del_key=0 AND hd_lq_id=? AND nhom IN ('tra_ban','tra_mua')", [id]);
    if (Number(tr.n)) return res.status(400).json({ error: 'Chứng từ đã có chứng từ trả lại hàng: xoá chứng từ trả lại trước' });
    const at = utcStr();
    await db('UPDATE oms_kt_hd SET del_key=id, xoa_at=?, nguoi_xoa=? WHERE id=? AND del_key=0', [at, nguoi(req), id]);
    if (Number(h.ct_tt_id)) await db('UPDATE oms_kt_ct SET del_key=id, xoa_at=?, nguoi_xoa=? WHERE id=? AND del_key=0', [at, nguoi(req), h.ct_tt_id]);
    await db('UPDATE oms_kt_kk_kho SET nk_id=IF(nk_id=?,0,nk_id), xk_id=IF(xk_id=?,0,xk_id) WHERE chi_nhanh_id=?', [id, id, h.chi_nhanh_id]);
    await logHd(id, req, 'Xoá', `${h.so_ct}, ${fmt(h.tong_tt)}đ${h.order_id ? ` (đơn OMS #${h.order_id}: lần đồng bộ sau không lập lại)` : ''}`);
    if (LOAI_HANG_MAP[h.loai_ct]?.kho) tinhGiaNen(Number(h.chi_nhanh_id));
    res.json({ ok: true });
  }));
  // Nhận hoá đơn mua hàng (hàng về trước, hoá đơn về sau — tab "Nhận hóa đơn" MISA)
  app.post('/oms/api/kt/hang/:id(\\d+)/nhan-hd', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const id = Number(req.params.id), b = req.body || {};
    const so_hd = s(b.so_hd, 30);
    if (!so_hd) return res.status(400).json({ error: 'Chưa nhập số hoá đơn' });
    const r = await db("UPDATE oms_kt_hd SET nhan_hd=1, so_hd=?, ky_hieu_hd=?, ngay_hd=?, mst=IF(mst='', ?, mst), nguoi_sua=?, sua_at=? WHERE id=? AND del_key=0 AND nhom='mua'",
      [so_hd, s(b.ky_hieu_hd, 20), ngayOk(b.ngay_hd) ? b.ngay_hd : null, s(b.mst, 20), nguoi(req), utcStr(), id]);
    if (!r.affectedRows) return res.status(404).json({ error: 'Không tìm thấy chứng từ mua hàng' });
    await logHd(id, req, 'Nhận hoá đơn', `Số HĐ ${so_hd}${b.ky_hieu_hd ? ', ký hiệu ' + b.ky_hieu_hd : ''}${b.ngay_hd ? ', ngày ' + b.ngay_hd : ''}`);
    res.json({ ok: true });
  }));

  // Chứng từ còn nợ (dùng cho Thu / Trả tiền theo hoá đơn và chọn chứng từ gốc của hàng trả lại)
  app.get('/oms/api/kt/hang/cong-no', admin, wrap(async (req, res) => {
    await ensure();
    const cn = cnOf(req), loai = req.query.loai === 'mua' ? 'mua' : 'ban', ctId = Number(req.query.ct_id) || 0;
    const w = ['h.chi_nhanh_id=?', 'h.del_key=0', 'h.nhom=?'], p = [cn, loai];
    const tim = String(req.query.q || '').trim();
    if (tim) { const like = '%' + tim.replace(/[%_]/g, m => '\\' + m) + '%'; w.push('(h.dt_ten LIKE ? OR h.dt_ma LIKE ? OR h.so_ct LIKE ? OR h.so_hd LIKE ? OR h.tham_chieu LIKE ?)'); p.push(like, like, like, like, like); }
    if (ngayOk(req.query.until)) { w.push('h.ngay_ht<=?'); p.push(req.query.until); }
    const rows = await db(`SELECT h.id, h.so_ct, h.ngay_ht, h.so_hd, h.dt_ma, h.dt_ten, h.dia_chi, h.tong_tt, h.han_tt, h.dien_giai, h.tham_chieu FROM oms_kt_hd h
      WHERE ${w.join(' AND ')} ORDER BY h.ngay_ht, h.id LIMIT 3000`, p);
    const ids = rows.map(r => r.id);
    const [tt, tra] = await Promise.all([daTtMap(ids, ctId), traMap(ids)]);
    const out = rows.map(r => { const c = congNo(r.tong_tt, tra[r.id] || 0, tt[r.id] || 0); return { ...r, tong_tt: Number(r.tong_tt), da_tt: tt[r.id] || 0, tra: tra[r.id] || 0, con_no: c.con }; })
      .filter(r => r.con_no > 0 || req.query.tat_ca === '1');
    res.json({ rows: out.slice(0, 1000), tong: out.reduce((a, r) => a + r.con_no, 0) });
  }));

  // ---- Tồn kho kế toán ----
  app.get('/oms/api/kt/hang/ton', admin, wrap(async (req, res) => {
    await ensure();
    const cn = cnOf(req), kho = Number(req.query.kho) || 0;
    const { moves } = tinhGiaXuat(await docMoves(cn));
    let rows = baoCaoTon(moves, ngayOk(req.query.since) ? req.query.since : '', ngayOk(req.query.until) ? req.query.until : '');
    if (kho) rows = rows.filter(r => r.key.startsWith(kho + '|'));
    const [sp, khos] = await Promise.all([db('SELECT id, ma_sp, ten_sp FROM oms_products'), khoCuaCn(cn)]);
    const spM = Object.fromEntries(sp.map(x => [x.id, x])), khoM = Object.fromEntries(khos.map(x => [x.id, x.ten_kho]));
    rows = rows.map(r => { const [k, pid] = r.key.split('|').map(Number); return { ...r, kho_id: k, ten_kho: khoM[k] || `Kho #${k}`, product_id: pid, ma_sp: spM[pid]?.ma_sp || '', ten_sp: spM[pid]?.ten_sp || `SP #${pid}` }; })
      .filter(r => r.dau_sl || r.nhap_sl || r.xuat_sl || r.cuoi_sl || r.cuoi_gt)
      .sort((a, b) => a.ten_kho.localeCompare(b.ten_kho) || a.ten_sp.localeCompare(b.ten_sp));
    res.json({ rows });
  }));
  app.post('/oms/api/kt/hang/tinh-gia', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const n = await tinhGia(cnOf(req));
    res.json({ ok: true, capNhat: n });
  }));

  // ---- Kiểm kê kho ----
  app.get('/oms/api/kt/hang/kiem-ke', admin, wrap(async (req, res) => {
    await ensure();
    const rows = await db(`SELECT k.*, w.ten_kho, nk.so_ct AS nk_so, xk.so_ct AS xk_so FROM oms_kt_kk_kho k LEFT JOIN oms_warehouses w ON w.id=k.kho_id
      LEFT JOIN oms_kt_hd nk ON nk.id=k.nk_id AND nk.del_key=0 LEFT JOIN oms_kt_hd xk ON xk.id=k.xk_id AND xk.del_key=0
      WHERE k.chi_nhanh_id=? AND k.del_key=0 ORDER BY k.ngay DESC, k.id DESC LIMIT 500`, [cnOf(req)]);
    res.json({ rows: rows.map(r => ({ ...r, dong: JSON.parse(r.dong || '[]') })) });
  }));
  // Số sổ sách của 1 kho tại ngày (để lập bảng kiểm kê)
  app.get('/oms/api/kt/hang/kiem-ke/so-sach', admin, wrap(async (req, res) => {
    await ensure();
    const cn = cnOf(req), kho = Number(req.query.kho) || 0, ngay = ngayOk(req.query.ngay) ? req.query.ngay : '';
    if (!kho || !ngay) return res.status(400).json({ error: 'Chọn kho và ngày kiểm kê' });
    const { moves } = tinhGiaXuat(await docMoves(cn));
    const rows = baoCaoTon(moves, '', ngay).filter(r => r.key.startsWith(kho + '|') && (r.cuoi_sl || r.cuoi_gt));
    const sp = await db('SELECT id, ma_sp, ten_sp FROM oms_products');
    const spM = Object.fromEntries(sp.map(x => [x.id, x]));
    res.json({ dong: rows.map(r => { const pid = Number(r.key.split('|')[1]); return { product_id: pid, ma: spM[pid]?.ma_sp || '', ten: spM[pid]?.ten_sp || `SP #${pid}`, so_so: r.cuoi_sl, gt_so: r.cuoi_gt, so_dem: r.cuoi_sl }; })
      .sort((a, b) => a.ten.localeCompare(b.ten)) });
  }));
  app.post('/oms/api/kt/hang/kiem-ke', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const b = req.body || {}, cn = cnOf(req), id = Number(b.id) || 0, kho = Number(b.kho_id) || 0;
    if (!kho || !ngayOk(b.ngay)) return res.status(400).json({ error: 'Chọn kho và ngày kiểm kê' });
    const dong = (Array.isArray(b.dong) ? b.dong : []).map(d => ({ product_id: Number(d.product_id) || 0, ma: s(d.ma, 60), ten: s(d.ten, 255),
      so_so: slSo(d.so_so), gt_so: tienSo(d.gt_so), so_dem: slSo(d.so_dem) })).filter(d => d.product_id);
    const vals = [kho, b.ngay, s(b.muc_dich, 255), s(b.ket_luan, 500), JSON.stringify(dong)];
    if (id) {
      const r = await db('UPDATE oms_kt_kk_kho SET kho_id=?, ngay=?, muc_dich=?, ket_luan=?, dong=? WHERE id=? AND chi_nhanh_id=? AND del_key=0 AND nk_id=0 AND xk_id=0', [...vals, id, cn]);
      if (!r.affectedRows) return res.status(400).json({ error: 'Bảng kiểm kê đã xử lý chênh lệch (đã lập phiếu) hoặc không còn' });
      return res.json({ ok: true, id });
    }
    const r = await db('INSERT INTO oms_kt_kk_kho (chi_nhanh_id, kho_id, ngay, muc_dich, ket_luan, dong, nguoi, at) VALUES (?,?,?,?,?,?,?,?)', [cn, ...vals, nguoi(req), utcStr()]);
    res.json({ ok: true, id: r.insertId });
  }));
  app.post('/oms/api/kt/hang/kiem-ke/:id(\\d+)/xoa', admin, wrap(async (req, res) => {
    await ensure();
    await db('UPDATE oms_kt_kk_kho SET del_key=id WHERE id=? AND chi_nhanh_id=?', [Number(req.params.id), cnOf(req)]);
    res.json({ ok: true });
  }));
  // Xử lý chênh lệch: thừa → phiếu nhập kho khác (giá bình quân sổ), thiếu → phiếu xuất kho khác
  app.post('/oms/api/kt/hang/kiem-ke/:id(\\d+)/xu-ly', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const cn = cnOf(req), id = Number(req.params.id);
    const [k] = await db('SELECT * FROM oms_kt_kk_kho WHERE id=? AND chi_nhanh_id=? AND del_key=0', [id, cn]);
    if (!k) return res.status(404).json({ error: 'Không tìm thấy bảng kiểm kê' });
    if (k.nk_id || k.xk_id) return res.status(400).json({ error: 'Đã xử lý chênh lệch' });
    const dong = JSON.parse(k.dong || '[]');
    const sp = await db('SELECT id, ma_sp, ten_sp FROM oms_products');
    const spM = Object.fromEntries(sp.map(x => [x.id, x]));
    const line = (d, sl) => ({ product_id: d.product_id, ma_hang: spM[d.product_id]?.ma_sp || d.ma, ten_hang: spM[d.product_id]?.ten_sp || d.ten, kho_id: k.kho_id,
      so_luong: sl, don_gia: d.so_so > 0 ? Math.round(d.gt_so / d.so_so) : 0 });
    const thua = dong.filter(d => d.so_dem > d.so_so).map(d => line(d, Math.round((d.so_dem - d.so_so) * 1000) / 1000));
    const thieu = dong.filter(d => d.so_dem < d.so_so).map(d => line(d, Math.round((d.so_so - d.so_dem) * 1000) / 1000));
    if (!thua.length && !thieu.length) return res.status(400).json({ error: 'Không có chênh lệch' });
    const out = {};
    try {
      if (thua.length) out.nk = await luuHd({ cn, id: 0, req, who: nguoi(req), c: kiemTraHd({ loai_ct: 'nk_3', ngay_ht: k.ngay, kho_id: k.kho_id, dien_giai: `Nhập kho hàng thừa khi kiểm kê ngày ${k.ngay}`, dong: thua }) });
      if (thieu.length) out.xk = await luuHd({ cn, id: 0, req, who: nguoi(req), c: kiemTraHd({ loai_ct: 'xk_3', ngay_ht: k.ngay, kho_id: k.kho_id, dien_giai: `Xuất kho hàng thiếu khi kiểm kê ngày ${k.ngay}`, dong: thieu }) });
    } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
    await db('UPDATE oms_kt_kk_kho SET nk_id=?, xk_id=? WHERE id=?', [out.nk?.id || 0, out.xk?.id || 0, id]);
    res.json({ ok: true, ...out });
  }));

  // ---- Chứng từ bán hàng tự sinh từ đơn OMS Ship thành công ----
  // Bật theo chi nhánh: oms_config kt_ban_tu_<cn> = ngày bắt đầu (trống = tắt). Ngày hạch toán = ngày (giờ VN) xuất HĐ MISA,
  // không có thì ngày đăng vận chuyển, không có nữa thì ngày đơn về. Đơn đã từng có chứng từ (kể cả đã xoá) không lập lại.
  app.post('/oms/api/kt/hang/cau-hinh', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const cn = cnOf(req), v = String(req.body?.ban_tu || '');
    if (v && !ngayOk(v)) return res.status(400).json({ error: 'Ngày không hợp lệ' });
    await setCfg('kt_ban_tu_' + cn, v);
    res.json({ ok: true });
  }));
  async function voiKhoa(ten, fn) {
    const conn = await getPool().getConnection();
    try {
      const [[r]] = await conn.query('SELECT GET_LOCK(?, 0) AS ok', [ten]);
      if (!r?.ok) return { dangChay: true };
      try { return await fn(); } finally { await conn.query('SELECT RELEASE_LOCK(?)', [ten]).catch(() => {}); }
    } finally { conn.release(); }
  }
  async function dongBoCn(cn) {
    const tu = await cfg('kt_ban_tu_' + cn);
    if (!ngayOk(tu)) return { tat: true };
    return voiKhoa('oms_kt_ban_' + cn, async () => {
      const bao = { at: utcStr(), lap: 0, chuaGhepSp: 0, loi: [], capNhatHd: 0 };
      const tuUtc = new Date(Date.parse(tu + 'T00:00:00Z') - 7 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
      const don = await db(`SELECT o.* FROM oms_orders o WHERE o.chi_nhanh_id=? AND o.trang_thai='Ship thành công'
        AND COALESCE(o.hd_at, o.dang_vc_at, o.ngay_ve) >= ?
        AND NOT EXISTS (SELECT 1 FROM oms_kt_hd h WHERE h.order_id=o.id AND h.nhom='ban')
        ORDER BY o.id LIMIT 300`, [cn, tuUtc]);
      if (don.length) {
        const [sps, mapRows, khos] = await Promise.all([db('SELECT id, ma_sp, ten_sp FROM oms_products'),
          db('SELECT khoa, product_id, he_so FROM oms_ton_sp_map').catch(() => []), khoCuaCn(cn)]);
        const map = Object.fromEntries(mapRows.map(r => [r.khoa, { product_id: Number(r.product_id), he_so: Number(r.he_so) || 1 }]));
        const khoActive = khos.filter(k => Number(k.active) !== 0);
        const khoMacDinh = khoActive.length === 1 ? khoActive[0].id : (khos.length === 1 ? khos[0].id : 0);
        for (const o of don) {
          const ngay = ngayVN(o.hd_at || o.dang_vc_at || o.ngay_ve) || ngayVN(new Date());
          const khoId = khos.some(k => k.id === Number(o.kho_id)) ? Number(o.kho_id) : khoMacDinh;
          const body = ctTuDon(o, sps, map, khoId, ngay);
          if (body.chuaGhepSp) bao.chuaGhepSp++;
          if (!khoId) body.dong.forEach(d => { d.product_id = 0; d.kho_id = 0; }); // không xác định được kho → chưa trừ kho
          try {
            await luuHd({ cn, id: 0, c: kiemTraHd(body), orderId: o.id, who: 'Tự động (đơn OMS)', req: null });
            bao.lap++;
          } catch (e) { if (!e.trung && bao.loi.length < 20) bao.loi.push(`#${o.id}: ${e.message}`); }
        }
      }
      // Đơn xuất HĐ MISA sau khi đã lập chứng từ → điền số hoá đơn
      const r = await db(`UPDATE oms_kt_hd h JOIN oms_orders o ON o.id=h.order_id SET h.so_hd=o.so_hd, h.ky_hieu_hd=o.hd_series, h.lap_hd=1
        WHERE h.chi_nhanh_id=? AND h.nhom='ban' AND h.del_key=0 AND h.so_hd='' AND o.da_xuat_hd=1 AND o.so_hd<>''`, [cn]);
      bao.capNhatHd = r.affectedRows || 0;
      bao.conLai = don.length === 300;
      await setCfg('kt_ban_bao_' + cn, JSON.stringify(bao));
      return bao;
    });
  }
  async function dongBoTatCa() {
    await ensure();
    const brs = await db('SELECT id FROM oms_branches');
    for (const b of brs) await dongBoCn(Number(b.id)).catch(e => console.error('[OMS KT] lập CT bán hàng:', e.message));
  }
  app.post('/oms/api/kt/hang/dong-bo', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    res.json(await dongBoCn(cnOf(req)));
  }));
  if (getPool()) {
    setTimeout(() => dongBoTatCa().catch(() => {}), 120 * 1000);
    setInterval(() => dongBoTatCa().catch(() => {}), 10 * 60 * 1000);
  }

  // ---- Lấy hóa đơn từ meInvoice (như MISA Bán hàng → Lấy hóa đơn từ meInvoice) ----
  // Đọc hoá đơn đã phát hành của hộ (tài khoản meInvoice ở Cấu hình OMS → chi nhánh) qua OpenAPI /invoice/paging (có dòng hàng),
  // đánh dấu đã hạch toán = có chứng từ bán chưa xoá cùng TransactionID hoặc cùng số + ký hiệu HĐ. Lập chứng từ: ctTuMeInv.
  async function meInvBranch(cn) {
    if (!misa) throw Object.assign(new Error('Máy chủ chưa nối meInvoice'), { status: 500 });
    const [br] = await db('SELECT * FROM oms_branches WHERE id=?', [cn]);
    if (!br) throw Object.assign(new Error('Chi nhánh không tồn tại'), { status: 400 });
    if (!br.ma_so_thue || !br.misa_username || !br.misa_password)
      throw Object.assign(new Error(`Chi nhánh ${br.ten} chưa nhập MST / tài khoản / mật khẩu meInvoice (OMS → Cấu hình → Chi nhánh → Hoá đơn điện tử MISA)`), { status: 400 });
    let client; try { client = await misa.app(); } catch (e) { throw Object.assign(new Error(e.message), { status: 400 }); }
    return { br, client };
  }
  const meInvLoi = e => Object.assign(new Error(`meInvoice: ${e.message}${e.code && !String(e.message).includes(e.code) ? ` (${e.code})` : ''}`), { status: 502 });
  app.get('/oms/api/kt/meinv/ky-hieu', admin, wrap(async (req, res) => {
    await ensure();
    const { br, client } = await meInvBranch(cnOf(req));
    const nam = Number(String(req.query.nam || '').slice(0, 4)) || new Date().getFullYear();
    const out = [];
    for (const withCode of [true, false]) {
      try {
        const ds = await misa.withToken(br, client, tok => client.templates(tok, { withCode, year: nam }));
        for (const t of ds) if (t.InvSeries && !out.some(x => x.ky === t.InvSeries)) out.push({ ky: t.InvSeries, ten: t.TemplateName || '', co_ma: withCode, ngung: !!t.Inactive });
      } catch (e) { if (!out.length && withCode === false) throw meInvLoi(e); }
    }
    res.json({ ky: out });
  }));
  app.get('/oms/api/kt/meinv', admin, wrap(async (req, res) => {
    await ensure();
    const cn = cnOf(req), q = req.query;
    const since = String(q.since || ''), until = String(q.until || '');
    if (!ngayOk(since) || !ngayOk(until) || since > until) return res.status(400).json({ error: 'Khoảng ngày không hợp lệ' });
    const withCode = q.code !== '0';
    const series = String(q.ky || '').split(',').map(x => x.trim()).filter(x => /^[0-9A-Z]{7}$/i.test(x));
    const { br, client } = await meInvBranch(cn);
    // Mỗi trang 100 hoá đơn, tối đa 40 trang (4.000 hoá đơn); MISA giới hạn 60 lần gọi / 60 giây
    const items = []; let total = 0;
    try {
      for (let p = 0; p < 40; p++) {
        const r = docTrangMeInv(await misa.withToken(br, client, tok => client.paging(tok, { withCode, from: since, to: until, skip: p * 100, take: 100, series })));
        total = r.total; items.push(...r.items.map(gonMeInv));
        if (r.items.length < 100 || items.length >= total) break;
      }
    } catch (e) { if (e.status) throw e; throw meInvLoi(e); }
    // Đã hạch toán: chứng từ bán chưa xoá cùng TransactionID, hoặc cùng số + ký hiệu hoá đơn
    const sos = [...new Set(items.map(x => x.so).filter(Boolean))];
    const ht = sos.length ? await db(`SELECT id, so_ct, so_hd, ky_hieu_hd, meinv_tid FROM oms_kt_hd WHERE chi_nhanh_id=? AND del_key=0 AND nhom='ban'
      AND (meinv_tid IN (?) OR so_hd IN (?))`, [cn, items.map(x => x.tid).filter(Boolean).concat(['-']), sos]) : [];
    const byTid = {}, bySo = {};
    for (const h of ht) { if (h.meinv_tid) byTid[h.meinv_tid] = h; bySo[`${h.ky_hieu_hd}|${h.so_hd}`] ||= h; }
    for (const x of items) {
      const h = byTid[x.tid] || bySo[`${x.ky}|${x.so}`] || bySo[`${x.ky.slice(1)}|${x.so}`];
      x.ht = h ? { id: Number(h.id), so_ct: h.so_ct } : null;
    }
    res.json({ items, total, du: items.length >= total, chi_nhanh: br.ten });
  }));
  // Hoá đơn (bản gọn từ /oms/api/kt/meinv) → body chứng từ để mở form, hoặc lập luôn nhiều chứng từ
  async function boGhepMeInv(cn) {
    const [sps, mapRows, khos] = await Promise.all([db('SELECT id, ma_sp, ten_sp FROM oms_products'),
      db('SELECT khoa, product_id, he_so FROM oms_ton_sp_map').catch(() => []), khoCuaCn(cn)]);
    const map = Object.fromEntries(mapRows.map(r => [r.khoa, { product_id: Number(r.product_id), he_so: Number(r.he_so) || 1 }]));
    const khoActive = khos.filter(k => Number(k.active) !== 0);
    const khoId = khoActive.length === 1 ? Number(khoActive[0].id) : (khos.length === 1 ? Number(khos[0].id) : 0);
    return inv => {
      const b = ctTuMeInv(inv, sps, map, khoId);
      if (!khoId) b.dong.forEach(d => { d.kho_id = 0; });
      return b;
    };
  }
  const invOk = inv => inv && typeof inv === 'object' && /^[\w-]{1,40}$/.test(String(inv.tid || '')) && ngayOk(String(inv.ngay || '')) && Array.isArray(inv.dong) && inv.dong.length <= 400;
  // Hoá đơn của RefID = misa_ref_id của đơn OMS (OMS tự xuất) → gắn order_id để "Lấy đơn OMS" không lập trùng
  async function donCuaRef(refs) {
    const ok = refs.filter(r => /^[0-9a-f-]{36}$/i.test(r));
    if (!ok.length) return {};
    const rows = await db('SELECT id, misa_ref_id FROM oms_orders WHERE misa_ref_id IN (?)', [ok]).catch(() => []);
    return Object.fromEntries(rows.map(r => [r.misa_ref_id, Number(r.id)]));
  }
  app.post('/oms/api/kt/meinv/body', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const inv = req.body?.inv;
    if (!invOk(inv)) return res.status(400).json({ error: 'Dữ liệu hoá đơn không hợp lệ' });
    const cn = cnOf(req);
    const b = (await boGhepMeInv(cn))(inv);
    const [h] = await db("SELECT id, so_ct FROM oms_kt_hd WHERE chi_nhanh_id=? AND del_key=0 AND nhom='ban' AND (meinv_tid=? OR (so_hd=? AND ky_hieu_hd=?)) LIMIT 1", [cn, inv.tid, inv.so, inv.ky]);
    res.json({ hd: { ...b, id: 0, nhom: 'ban', so_ct: '', so_kho: '' }, dong: b.dong, da: h ? { id: Number(h.id), so_ct: h.so_ct } : null });
  }));
  app.post('/oms/api/kt/meinv/lap', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const invs = Array.isArray(req.body?.invs) ? req.body.invs : [];
    if (!invs.length || invs.length > 300) return res.status(400).json({ error: 'Chọn từ 1 đến 300 hoá đơn' });
    const cn = cnOf(req);
    const ghep = await boGhepMeInv(cn), don = await donCuaRef(invs.map(x => String(x?.ref || '')));
    const out = { lap: 0, trung: 0, chuaGhepSp: 0, loi: [], ht: {} };
    for (const inv of invs) {
      if (!invOk(inv)) { out.loi.push(`HĐ ${inv?.so || '?'}: dữ liệu không hợp lệ`); continue; }
      const [h] = await db("SELECT id, so_ct FROM oms_kt_hd WHERE chi_nhanh_id=? AND del_key=0 AND nhom='ban' AND (meinv_tid=? OR (so_hd=? AND ky_hieu_hd=?)) LIMIT 1", [cn, inv.tid, inv.so, inv.ky]);
      if (h) { out.trung++; out.ht[inv.tid] = { id: Number(h.id), so_ct: h.so_ct }; continue; }
      const b = ghep(inv);
      try {
        const r = await luuHd({ cn, id: 0, c: kiemTraHd(b), orderId: don[inv.ref] || null, req, who: nguoi(req) });
        out.lap++; if (b.chuaGhepSp) out.chuaGhepSp++; out.ht[inv.tid] = { id: r.id, so_ct: r.so_ct };
      } catch (e) { if (e.trung) out.trung++; else out.loi.push(`HĐ ${inv.so}: ${e.message}`); }
    }
    res.json(out);
  }));

  // Xử lý hóa đơn đầu vào: kéo hoá đơn mua vào từ cổng hoadondientu.gdt.gov.vn (oms-ke-toan-hddv.js)
  mountKeToanHddv(app, { db, admin, jsonParser, ensure, nguoi, utcStr, cnOf, khoCuaCn, luuHd, kiemTraHd });

  return { kiemTraThanhToan, tinhGia, ensure };
}
