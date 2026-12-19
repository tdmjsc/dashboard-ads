// Đối soát COD hàng loạt từ file bảng kê của hãng vận chuyển (người dùng yêu cầu 19/12/2026, file ViettelPost
// "Báo cáo chi tiết bảng kê": Mã vận đơn | Mã KH | Người nhận | SĐT | Địa chỉ | Ngày tạo bưu phẩm | Ngày phát thành công |
// Tiền thu hộ | Tiền cước | Tiền thu về). Trình duyệt đọc file (public/vendor/xlsx-mini.js) rồi gửi các dòng lên; máy chủ
// ghép theo mã vận đơn và tự phân loại. Hàm ở đây thuần (không DB) để test.

const boDau = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim();
export const soTien = v => {
  if (typeof v === 'number') return Math.round(v);
  const s = String(v ?? '').trim();
  if (!s) return 0;
  const neg = /^-|^\(.*\)$/.test(s);
  const n = Number(s.replace(/[^\d]/g, '')) || 0;
  return neg ? -n : n;
};

// Tìm dòng tiêu đề + cột. Trả null nếu không thấy cột mã vận đơn.
export function timCot(rows) {
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const h = (rows[i] || []).map(boDau);
    const f = (...res) => h.findIndex(x => res.some(re => re.test(x)));
    const ma = f(/^ma van don/, /^ma vd/, /van don/, /^ma don (hang|ghtk|vtp)/, /^ma don$/);
    if (ma < 0) continue;
    return {
      hang: i, ma,
      cod: f(/thu ho/, /\bcod\b/),
      cuoc: f(/tien cuoc/, /^cuoc/, /phi (van chuyen|giao hang|dich vu)/, /^phi$/),
      thuVe: f(/thu ve/, /thuc nhan/, /con lai/),
      ngayPhat: f(/phat thanh cong/, /ngay giao/, /giao thanh cong/),
      ten: f(/nguoi nhan/, /ten khach/, /^khach hang/),
      sdt: f(/so dien thoai/, /^sdt/, /dien thoai/),
    };
  }
  return null;
}

// Mảng dòng (mảng ô) → các dòng bảng kê { ma, cod, cuoc, thuVe, ngayPhat, ten, sdt }
export function docBangKe(rows) {
  const c = timCot(rows);
  if (!c) return { loi: 'Không thấy cột "Mã vận đơn" trong file' };
  const ds = [];
  for (const r of rows.slice(c.hang + 1)) {
    const ma = String(r?.[c.ma] ?? '').trim().replace(/\s+/g, '');
    if (!ma || /^(tong|total)/i.test(boDau(ma))) continue;
    const g = k => c[k] >= 0 ? r[c[k]] : '';
    ds.push({ ma, cod: soTien(g('cod')), cuoc: soTien(g('cuoc')), thuVe: c.thuVe >= 0 ? soTien(g('thuVe')) : null,
      ngayPhat: String(g('ngayPhat') ?? '').trim(), ten: String(g('ten') ?? '').trim(), sdt: String(g('sdt') ?? '').trim() });
  }
  return { ds, cot: c };
}

// Dòng mã "CH<mã>" = phí chuyển hoàn của vận đơn <mã> (VTP). Gộp theo mã gốc.
export function gopTheoMa(ds) {
  const m = new Map();
  for (const d of ds) {
    const hoan = /^CH\d/i.test(d.ma);
    const goc = hoan ? d.ma.slice(2) : d.ma;
    let g = m.get(goc);
    if (!g) m.set(goc, g = { ma: goc, cod: 0, cuoc: 0, phiHoan: 0, thuVe: 0, coDongChinh: false, coDongHoan: false, ngayPhat: '', ten: '', sdt: '', soDong: 0 });
    g.soDong++;
    g.thuVe += d.thuVe ?? (d.cod - d.cuoc);
    if (hoan) { g.coDongHoan = true; g.phiHoan += d.cuoc; g.cod += d.cod; }
    else { g.coDongChinh = true; g.cod += d.cod; g.cuoc += d.cuoc; if (d.ngayPhat) g.ngayPhat = d.ngayPhat; }
    if (!g.ten && d.ten) g.ten = d.ten;
    if (!g.sdt && d.sdt) g.sdt = d.sdt;
  }
  return [...m.values()];
}

export const codDon = o => Math.max(0, (Number(o.tong_tien) || 0) + (Number(o.phi_ship) || 0) - (Number(o.dat_coc) || 0));

// Phân loại 1 mã với đơn OMS (o = null: không có trên OMS / chi nhánh ngoài quyền).
// tt: khop | hoan | lech | dang_ship | da_ds | chua_xong | khong_co. tick = mặc định chọn; duoc = được phép chọn.
export function phanLoai(g, o) {
  if (!o) return { tt: 'khong_co', tick: false, duoc: false, ly_do: 'Không có đơn OMS mang mã vận đơn này (đơn Sandbox / chi nhánh khác)' };
  const cod = codDon(o);
  if (Number(o.da_doi_soat)) return { tt: 'da_ds', tick: false, duoc: false, ly_do: 'Đơn đã đối soát trước đó', codOms: cod };
  if (o.trang_thai === 'Hoàn thành công') {
    if (g.cod > 0) return { tt: 'lech', tick: false, duoc: true, ly_do: `Đơn hoàn nhưng bảng kê có thu hộ ${g.cod}`, codOms: cod };
    return { tt: 'hoan', tick: true, duoc: true, ly_do: 'Đơn hoàn: ghi phí VC + phí hoàn', codOms: cod };
  }
  if (o.trang_thai === 'Đang ship' && g.coDongHoan && g.cod === 0)
    return { tt: 'chua_xong', tick: false, duoc: false, ly_do: 'Bảng kê có phí chuyển hoàn nhưng OMS còn Đang ship: quét nhận hoàn trước rồi đối soát', codOms: cod };
  if (o.trang_thai === 'Ship thành công') {
    if (g.cod === cod) return { tt: 'khop', tick: true, duoc: true, ly_do: '', codOms: cod };
    return { tt: 'lech', tick: false, duoc: true, ly_do: `Thu hộ bảng kê ${g.cod} ≠ phải thu OMS ${cod}`, codOms: cod };
  }
  if (o.trang_thai === 'Đang ship') {
    if (g.ngayPhat && g.cod > 0) {
      const ok = g.cod === cod;
      return { tt: 'dang_ship', tick: false, duoc: true, ly_do: `OMS còn Đang ship, bảng kê đã phát thành công${ok ? '' : ` (thu hộ ${g.cod} ≠ ${cod})`}: chọn để chuyển Ship thành công + đối soát`, codOms: cod };
    }
    return { tt: 'chua_xong', tick: false, duoc: false, ly_do: 'OMS còn Đang ship, bảng kê chưa có ngày phát thành công / thu hộ', codOms: cod };
  }
  return { tt: 'chua_xong', tick: false, duoc: false, ly_do: `Đơn OMS đang "${o.trang_thai}"`, codOms: cod };
}
