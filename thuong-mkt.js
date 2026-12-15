// thuong-mkt.js — THƯỞNG MARKETING tự động (trang /thuong-phat.html, menu "Thưởng, Phạt" của Lương MKT / PTSP)
//
// Người dùng yêu cầu 14/12/2026. Số liệu = số trang Marketing theo TỪNG NGÀY (marketingRowsRaw trong server.js:
// contact về trong ngày, đơn chốt + doanh số của các contact đó, chi tiêu Meta sau thuế, đơn Thái, đơn OMS chi
// nhánh được tick). Thuật ngữ (người dùng quy định 14/12/2026): DT = tiền bán hàng (doanh số trang Marketing),
// DTT = DT − tiền nhập hàng (số lượng SP × giá nhập danh sách SP), CPQC = chi tiêu quảng cáo Meta, mặc định TRƯỚC thuế
// (`chiTieuGoc`); `cpqcThue` = 'sau' thì dùng số sau thuế (`chiTieu`, như trang Marketing) — người dùng yêu cầu
// 14/12/2026, áp cho cả CPA tuần lẫn điều kiện CPQC < % DTT. "Đơn chốt thành công" = số chốt trang Marketing.
//  1. Thưởng tuần (Thứ 2 → CN; người dùng 14/12/2026: CHỐT vào Thứ 5 tuần sau — `ngayChotTuan` — để chờ đơn cuối tuần được
//     chốt; trước đó là tạm tính. Lúc chốt việc nền đọc lại 7 ngày rồi ghim kết quả ở `tuanChot`): CPA cả tuần = CPQC trước thuế / đơn phát sinh (tổng đơn) → điểm theo bảng `cpa`;
//     điểm tổng = điểm × ĐƠN CHỐT trong tuần. Người cao nhất được thưởng theo số đơn chốt của chính họ (bảng `tuan`,
//     vd 150 < đơn ≤ 200 → 200k). Bằng điểm → CPA thấp hơn thắng; vẫn bằng → không ai.
//  2. Thưởng nóng đẩy SP mới (bảng `nong`): SP có Ngày đăng ở danh sách SP OMS, trong `spMoiThang` tháng kể từ ngày
//     đăng; DTT của SP đó của NV trong ngày (Sandbox báo cáo SP theo NV + OMS). Mỗi mốc / NV / SP 1 lần.
//  3. Daily Deals (bảng `deal`): theo DTT cả ngày của NV, mỗi ngày.
//     (2) và (3) cần CPQC < `tyLeQc`% DTT của ngày (tắt được: `dk40`). DTT cần dòng SP của NV trong ngày (`sp`);
//     chỉ đọc cho NV-ngày có DT ≥ mốc nhỏ nhất (`canSp`). Đơn Thái có trong DT nhưng không trừ tiền nhập.
//  4. Thưởng mốc đơn chốt / ngày (bảng `mocDon`): mỗi mốc / NV 1 lần duy nhất (tính từ `batDau`), không cộng dồn,
//     nhảy mốc thì chỉ tính mốc cao nhất. Số đơn = đơn chốt trang Marketing + đơn Thái đã chốt (Sale xác nhận trở đi,
//     `THAI_CHOT` trong thailand.js, theo ngày về; người dùng 15/12/2026 — thưởng nóng SP mới không tính Thái vì Thái chỉ chạy SP cũ). Mốc đã thưởng trước khi có trang: `mocDonDaNhan` {tên NV: mốc cao nhất}
//     (người dùng gửi 14/12/2026; tên ngắn khớp tên NV kết thúc bằng tên đó).
//  "Không áp dụng với chương trình khác cùng ngày": mỗi NV mỗi ngày chỉ nhận 1 khoản cao nhất trong (2), (3), (4)
//  (`mocDonCongRieng` = true thì (4) cộng riêng). Khoản không được chọn thì mốc chưa bị dùng.
//
// Báo duyệt (người dùng 14/12/2026, `baoThuong`): từ BAO_TU, mỗi khoản thưởng đã chốt (ngày đã qua; tuần từ Thứ 5) →
// tạo việc "💰 Thưởng" chờ duyệt trong Công Việc (`global.__cvThuongTao`, báo admin + kế toán); admin / kế toán bấm Duyệt
// → bot Công Việc gửi tin chúc mừng vào nhóm Marketing (oms-cong-viec.js). Khoá đã báo ở `daBao` (đánh dấu trong commit
// trước khi tạo việc → nhiều tiến trình không báo trùng; tạo lỗi thì bỏ đánh dấu).
// Cache số liệu từng ngày ở DATA_DIR/thuong-mkt.json { cfg, ngay: { 'YYYY-MM-DD': { at, full, rows, sp } } }.
// Nhiều tiến trình (CLAUDE.md): commit(fn) đọc file mới nhất → sửa theo ngày → ghi file tạm rồi đổi tên, .bak;
// cả hai hỏng thì từ chối ghi. API nằm dưới /api/salary… nên middleware chỉ-admin trong server.js chặn sẵn.
import fs from 'node:fs';
import path from 'node:path';

export const CFG_MAC_DINH = () => ({
  batDau: '2026-11-01',   // người dùng 14/12/2026: chỉ tính thưởng từ tháng 11/2026
  // Mốc đơn chốt đã thưởng trước 14/12/2026 (người dùng gửi): mốc cao nhất mỗi người đã nhận
  mocDonDaNhan: { 'Đức Phương': 300, 'Trường': 200, 'My': 100, 'Ánh': 100, 'Giang': 50, 'Hiếu': 50, 'Tùng': 20, 'Phong': 20 },
  dk40: true, tyLeQc: 40,
  cpqcThue: 'truoc',   // 'truoc' | 'sau' thuế
  mocDonCongRieng: false,
  baoDuyet: true,      // báo admin + kế toán duyệt khi NV đạt thưởng (Công Việc) → duyệt thì gửi nhóm Marketing
  spMoiThang: 1,
  cpa: [{ max: 60000, diem: 5 }, { max: 90000, diem: 4 }, { max: 120000, diem: 3 }, { max: 150000, diem: 2 }, { max: 0, diem: 1 }],
  tuan: [{ tren: 800, tien: 1000000 }, { tren: 600, tien: 800000 }, { tren: 400, tien: 600000 }, { tren: 200, tien: 400000 }, { tren: 150, tien: 200000 }],
  nong: [[1e9, 12e6], [5e8, 6e6], [2.5e8, 3e6], [1.5e8, 2e6], [1e8, 1.5e6], [5e7, 8e5], [3e7, 4e5], [1.5e7, 2e5]].map(([moc, tien]) => ({ moc, tien })),
  deal: [[1e9, 10e6], [5e8, 5e6], [2.5e8, 2.5e6], [1.5e8, 1.5e6], [1e8, 1e6], [5e7, 5e5], [3e7, 2e5], [1.5e7, 1e5]].map(([moc, tien]) => ({ moc, tien })),
  mocDon: [[1000, 15e6], [800, 10e6], [600, 8e6], [400, 5e6], [300, 3e6], [200, 2e6], [100, 1e6], [50, 5e5], [20, 2e5], [15, 1e5]].map(([moc, tien]) => ({ moc, tien })),
});

export const BAO_TU = '2026-12-14';   // người dùng 14/12/2026: "từ hôm nay" báo mốc thưởng để duyệt
// Thưởng tuần (CN = cn) chốt vào Thứ 5 tuần sau
export const ngayChotTuan = cn => congNgay(cn, 4);
const CACHE_V = 2;   // 2: có chiTieuGoc (trước thuế), dòng SP có giaVon
const laNgay = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const n0 = v => { const x = Math.round(Number(String(v == null ? '' : v).replace(/[^\d.-]/g, ''))); return Number.isFinite(x) && x > 0 ? x : 0; };
export const congNgay = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
export function congThang(d, n) {
  const [y, m, dd] = d.split('-').map(Number);
  const cuoi = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(dd, cuoi))).toISOString().slice(0, 10);
}
const thu = d => new Date(d + 'T00:00:00Z').getUTCDay();   // 0 = CN
export const thuHai = d => congNgay(d, -((thu(d) + 6) % 7));
const ntMacDinh = s => String(s == null ? '' : s).replace(/[đĐ]/g, 'd').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Chuẩn hoá cấu hình admin gửi lên (bảng thiếu / sai → bảng mặc định)
export function chuanCfg(b) {
  const md = CFG_MAC_DINH(), o = b && typeof b === 'object' ? b : {};
  const bang = (arr, khoa, def) => {
    if (!Array.isArray(arr)) return def;
    const r = arr.map(x => ({ [khoa]: n0(x && x[khoa]), [khoa === 'max' ? 'diem' : 'tien']: n0(x && (khoa === 'max' ? x.diem : x.tien)) }))
      .filter(x => khoa === 'max' ? x.diem > 0 : (x[khoa] > 0 && x.tien > 0));
    return r.length ? r : def;
  };
  const cpa = bang(o.cpa, 'max', md.cpa).sort((a, b) => (a.max || Infinity) - (b.max || Infinity));
  return {
    batDau: laNgay(o.batDau) ? o.batDau : md.batDau,
    dk40: o.dk40 === undefined ? md.dk40 : !!o.dk40,
    tyLeQc: Math.min(100, Math.max(1, Number(o.tyLeQc) || md.tyLeQc)),
    cpqcThue: o.cpqcThue === 'sau' ? 'sau' : 'truoc',
    mocDonCongRieng: !!o.mocDonCongRieng,
    baoDuyet: o.baoDuyet === undefined ? md.baoDuyet : !!o.baoDuyet,
    mocDonDaNhan: o.mocDonDaNhan && typeof o.mocDonDaNhan === 'object'
      ? Object.fromEntries(Object.entries(o.mocDonDaNhan).map(([k, v]) => [String(k).trim().slice(0, 80), n0(v)]).filter(([k, v]) => k && v))
      : md.mocDonDaNhan,
    spMoiThang: Math.min(12, Math.max(1, parseInt(o.spMoiThang, 10) || md.spMoiThang)),
    cpa,
    tuan: bang(o.tuan, 'tren', md.tuan).sort((a, b) => b.tren - a.tren),
    nong: bang(o.nong, 'moc', md.nong).sort((a, b) => b.moc - a.moc),
    deal: bang(o.deal, 'moc', md.deal).sort((a, b) => b.moc - a.moc),
    mocDon: bang(o.mocDon, 'moc', md.mocDon).sort((a, b) => b.moc - a.moc),
  };
}

// Điểm CPA (bảng tăng dần theo max; max 0 = "trên mức cuối")
export function diemCPA(cpa, bang) {
  for (const x of bang) if (!x.max || cpa <= x.max) return x.diem;
  return 0;
}
// Tiền thưởng tuần theo số đơn chốt (bảng giảm dần theo `tren`, số đơn phải > tren)
export function tienTuan(chot, bang) {
  for (const x of bang) if (chot > x.tren) return x.tien;
  return 0;
}
// Mốc cao nhất đạt được (bảng giảm dần theo moc, giá trị ≥ moc)
export const mocDat = (v, bang) => bang.find(x => v >= x.moc) || null;

const laAdminNv = (nv, nt) => nt(nv) === 'admin';
// CPQC trước / sau thuế theo cfg.cpqcThue (dữ liệu không có chiTieuGoc thì dùng chiTieu)
export const cpqc = (r, cfg) => ((cfg && cfg.cpqcThue === 'sau') || r.chiTieuGoc == null ? +r.chiTieu : +r.chiTieuGoc) || 0;
export const dkQc = (r, dtt, cfg) => !cfg.dk40 || (dtt > 0 && cpqc(r, cfg) < dtt * cfg.tyLeQc / 100);
// Tên ngắn trong mocDonDaNhan ('Đức Phương') khớp tên NV ('Trịnh Đức Phương')
export const khopTen = (nv, k, nt = ntMacDinh) => { const a = nt(nv), b = nt(k); return !!b && (a === b || a.endsWith(' ' + b)); };
// SP mới còn áp dụng ngày d
export const spMoiNgay = (spMoi, d, cfg) => (spMoi || []).filter(p => laNgay(p.ngay_dang) && d >= p.ngay_dang && d < congThang(p.ngay_dang, cfg.spMoiThang));
// DTT 1 SP trong dòng SP của NV (doanh số − tiền nhập): trùng tên không dấu, hoặc tên này chứa tên kia (≥ 4 ký tự, nguyên từ)
export function dtSp(items, ten, nt = ntMacDinh) {
  const k = nt(ten);
  if (!k) return 0;
  return (items || []).reduce((s, it) => {
    const x = nt(it.ten);
    const khop = x === k || (k.length >= 4 && (' ' + x + ' ').includes(' ' + k + ' ')) || (x.length >= 4 && (' ' + k + ' ').includes(' ' + x + ' '));
    return s + (khop ? (+it.doanhSo || 0) - (+it.giaVon || 0) : 0);
  }, 0);
}
// Tiền nhập hàng của NV trong ngày (null = chưa đọc dòng SP)
export const giaVonNgay = (N, nv) => { const x = N && N.sp && N.sp[nv]; return x ? (x.items || []).reduce((s, it) => s + (+it.giaVon || 0), 0) : null; };
// NV nào trong ngày cần đọc dòng SP để tính DTT: DT ≥ mốc nhỏ nhất của Daily Deals / Thưởng nóng, CPQC < tỷ lệ × DT
export function canSp(ngay, d, spMoi, cfg, nt = ntMacDinh) {
  if (!ngay) return [];
  const min = Math.min(...cfg.deal.map(x => x.moc), ...(spMoiNgay(spMoi, d, cfg).length ? cfg.nong.map(x => x.moc) : []));
  return (ngay.rows || []).filter(r => !laAdminNv(r.nv, nt) && r.doanhThu >= min && dkQc(r, r.doanhThu, cfg)).map(r => r.nv);
}

/* Tính thưởng 1 tháng. ngay = { d: { rows:[{nv, tongDon, chot, doanhThu, chiTieu}], sp:{nv:{items}} } } đủ từ batDau.
   → { tuan:[...], ngay:[...], tong:{nv:{tuan, ngay, tong, tamTinh}} } */
// Đơn Thái đã chốt của NV trong ngày d (thaiChot = { d: { tên NV: số } }; tên khớp không dấu, hoặc tên ngắn ở cuối)
export function chotThaiNgay(thaiChot, d, nv, nt = ntMacDinh) {
  const x = thaiChot && thaiChot[d];
  if (!x) return 0;
  return Object.entries(x).reduce((s, [k, n]) => s + (khopTen(nv, k, nt) ? (+n || 0) : 0), 0);
}
export function tinhThuong({ thang, homNay, ngay, spMoi, cfg, nt = ntMacDinh, tuanChot = {}, thaiChot = null }) {
  const dau = thang + '-01', cuoi = congNgay(congThang(dau, 1), -1);
  const het = cuoi < homNay ? cuoi : homNay;
  const tong = {};
  const cong = (nv, loai, tien, tamTinh) => {
    const o = tong[nv] ||= { tuan: 0, ngay: 0, tong: 0, tamTinh: 0 };
    o[loai] += tien; o.tong += tien; if (tamTinh) o.tamTinh += tien;
  };

  // ── Thưởng ngày: chạy từ batDau để biết mốc đã nhận ──
  const daMocDon = {}, daNong = {}, dsNgay = [];
  const daTruoc = nv => Math.max(0, ...Object.entries(cfg.mocDonDaNhan || {}).filter(([k]) => khopTen(nv, k, nt)).map(([, v]) => v));
  for (let d = cfg.batDau; d <= het; d = congNgay(d, 1)) {
    const N = ngay[d];
    if (!N) continue;
    const spHan = spMoiNgay(spMoi, d, cfg);
    for (const r of N.rows || []) {
      if (laAdminNv(r.nv, nt)) continue;
      const gv = giaVonNgay(N, r.nv), dtt = gv == null ? null : r.doanhThu - gv;
      const okQc = dtt != null && dkQc(r, dtt, cfg), cands = [];
      if (okQc) {
        const t = mocDat(dtt, cfg.deal);
        if (t) cands.push({ loai: 'deal', moc: t.moc, tien: t.tien, gt: dtt });
        const items = (N.sp && N.sp[r.nv] && N.sp[r.nv].items) || [];
        for (const p of spHan) {
          const dt = dtSp(items, p.ten_sp, nt), m = mocDat(dt, cfg.nong), key = r.nv + '|' + nt(p.ten_sp);
          if (m && m.moc > (daNong[key] || 0)) cands.push({ loai: 'nong', moc: m.moc, tien: m.tien, gt: dt, sp: p.ten_sp, key });
        }
      }
      const chotThai = chotThaiNgay(thaiChot, d, r.nv, nt), chotMoc = r.chot + chotThai;
      const md = mocDat(chotMoc, cfg.mocDon);
      if (daMocDon[r.nv] == null) daMocDon[r.nv] = daTruoc(r.nv);
      const cMoc = md && md.moc > daMocDon[r.nv] ? { loai: 'mocDon', moc: md.moc, tien: md.tien, gt: chotMoc } : null;
      let chon = [];
      const max = arr => arr.reduce((a, b) => (!a || b.tien > a.tien ? b : a), null);
      if (cfg.mocDonCongRieng) chon = [max(cands), cMoc].filter(Boolean);
      else { const b = max(cMoc ? [...cands, cMoc] : cands); if (b) chon = [b]; }
      for (const c of chon) {
        if (c.loai === 'mocDon') daMocDon[r.nv] = c.moc;
        if (c.loai === 'nong') daNong[c.key] = c.moc;
      }
      if (d < dau) continue;
      const boQua = (cMoc ? [...cands, cMoc] : cands).filter(c => !chon.includes(c));
      if (!chon.length && !boQua.length) continue;
      const tamTinh = d >= homNay;
      for (const c of chon) cong(r.nv, 'ngay', c.tien, tamTinh);
      const bo = ({ key, ...c }) => c;
      dsNgay.push({ ngay: d, nv: r.nv, tamTinh, cpqc: cpqc(r, cfg), doanhThu: r.doanhThu, dtt, chot: r.chot, chotThai, okQc,
        chon: chon.map(bo), boQua: boQua.map(bo) });
    }
  }

  // ── Thưởng tuần: tuần có Chủ nhật trong tháng, Thứ 2 ≥ batDau ──
  const dsTuan = [];
  for (let cn = congNgay(thuHai(dau), 6); cn <= cuoi; cn = congNgay(cn, 7)) {
    if (cn < dau) continue;
    const t2 = congNgay(cn, -6);
    if (t2 < cfg.batDau || t2 > homNay) continue;
    const chotNgay = ngayChotTuan(cn);
    const ghim = tuanChot[cn];
    if (ghim && ghim.tu === t2) {
      if (ghim.nguoiThang && ghim.tien) cong(ghim.nguoiThang, 'tuan', ghim.tien, false);
      dsTuan.push({ ...ghim, tamTinh: false, chotNgay, ghim: true });
      continue;
    }
    const by = {}, thieu = [];
    for (let d = t2; d <= cn && d <= homNay; d = congNgay(d, 1)) {
      const N = ngay[d];
      if (!N) { thieu.push(d); continue; }
      for (const r of N.rows || []) {
        if (laAdminNv(r.nv, nt)) continue;
        const o = by[r.nv] ||= { nv: r.nv, chiTieu: 0, tongDon: 0, chot: 0 };
        o.chiTieu += cpqc(r, cfg); o.tongDon += r.tongDon; o.chot += r.chot;
      }
    }
    const nvs = Object.values(by).map(o => {
      const cpa = o.tongDon > 0 ? Math.round(o.chiTieu / o.tongDon) : 0;
      const diem = o.chiTieu > 0 && o.tongDon > 0 ? diemCPA(cpa, cfg.cpa) : 0;
      return { ...o, cpa, diem, diemTong: diem * o.chot };
    }).sort((a, b) => b.diemTong - a.diemTong || (a.cpa || Infinity) - (b.cpa || Infinity));
    let thang1 = null, hoa = false;
    if (nvs.length && nvs[0].diemTong > 0) {
      hoa = nvs.length > 1 && nvs[1].diemTong === nvs[0].diemTong && nvs[1].cpa === nvs[0].cpa;
      if (!hoa) thang1 = nvs[0];
    }
    const tien = thang1 ? tienTuan(thang1.chot, cfg.tuan) : 0;
    const tamTinh = homNay < chotNgay;
    if (thang1 && tien) cong(thang1.nv, 'tuan', tien, tamTinh);
    dsTuan.push({ tu: t2, den: cn, tamTinh, chotNgay, thieu, nvs, nguoiThang: thang1 ? thang1.nv : '', hoa, tien });
  }
  return { tuan: dsTuan, ngay: dsNgay, tong };
}

// ── Báo duyệt ──
const tienVN = n => String(Math.round(+n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const ddmm = d => d.slice(8, 10) + '/' + d.slice(5, 7);
// Các khoản đã chốt cần báo (kq = tinhThuong): ngày đã qua (không tạm tính) ≥ baoTu; tuần đã chốt (Thứ 5) có Thứ 5 ≥ baoTu
export function thuongCanBao(kq, baoTu = BAO_TU) {
  const out = [];
  for (const r of kq.ngay || []) {
    if (r.tamTinh || r.ngay < baoTu) continue;
    for (const c of r.chon || []) {
      out.push({ key: ['n', r.ngay, r.nv, c.loai, c.moc, c.sp || ''].join('|'), nhomKey: 'n|' + r.ngay + '|' + r.nv,
        loai: c.loai, nv: r.nv, ngay: r.ngay, moc: c.moc, tien: c.tien, gt: c.gt, sp: c.sp || '',
        dtt: r.dtt, doanhThu: r.doanhThu, cpqc: r.cpqc, chot: r.chot, chotThai: r.chotThai || 0 });
    }
  }
  for (const w of kq.tuan || []) {
    if (w.tamTinh || !w.nguoiThang || !w.tien || (w.chotNgay || ngayChotTuan(w.den)) < baoTu) continue;
    const x = (w.nvs || []).find(o => o.nv === w.nguoiThang) || {};
    out.push({ key: 't|' + w.den, loai: 'tuan', nv: w.nguoiThang, tu: w.tu, den: w.den, tien: w.tien,
      diem: x.diem, diemTong: x.diemTong, cpa: x.cpa, chot: x.chot, tongDon: x.tongDon });
  }
  return out;
}
// Tiêu đề việc duyệt, chi tiết cho người duyệt, tin chúc mừng gửi nhóm Marketing (HTML Telegram)
export function noiDungThuong(a, { truoc = null, cpqcThue = 'truoc' } = {}) {
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const ten = { mocDon: `mốc ${tienVN(a.moc)} đơn chốt`, deal: `Daily Deals mốc DTT ${tienVN(a.moc)}đ`,
    nong: `Thưởng nóng SP mới ${a.sp} — mốc DTT ${tienVN(a.moc)}đ`, tuan: 'Quán quân thi đua' }[a.loai] || a.loai;
  const khi = a.loai === 'tuan' ? `tuần ${ddmm(a.tu)}–${ddmm(a.den)}` : `ngày ${ddmm(a.ngay)}`;
  const tieuDe = `💰 Thưởng: ${a.nv} — ${ten} ${khi} — ${tienVN(a.tien)}đ`.slice(0, 250);
  const dong = [`Nhân viên: ${a.nv}`, `Khoản thưởng: ${ten} (${khi})`, `Số tiền: ${tienVN(a.tien)}đ`];
  if (a.loai === 'tuan') {
    dong.push(`CPA cả tuần (CPQC ${cpqcThue === 'sau' ? 'sau' : 'trước'} thuế / đơn phát sinh): ${tienVN(a.cpa)}đ → ${a.diem} điểm`,
      `Đơn phát sinh: ${tienVN(a.tongDon)} · Đơn chốt: ${tienVN(a.chot)} · Điểm tổng: ${tienVN(a.diemTong)}`,
      `Chốt vào Thứ 5 ${ddmm(ngayChotTuan(a.den))} (đã chờ đơn cuối tuần được chốt).`);
  } else {
    dong.push(`Đơn chốt trong ngày: ${tienVN(a.chot)}` + (a.chotThai ? ` + ${tienVN(a.chotThai)} đơn Thái` : '') + ` · DT: ${tienVN(a.doanhThu)}đ` + (a.dtt != null ? ` · DTT: ${tienVN(a.dtt)}đ` : '')
      + ` · CPQC (${cpqcThue === 'sau' ? 'sau' : 'trước'} thuế): ${tienVN(a.cpqc)}đ`);
    if (a.loai === 'nong') dong.push(`DTT SP ${a.sp}: ${tienVN(a.gt)}đ`);
  }
  if (truoc) dong.push('', `⚠️ Ngày này đã báo trước đó: ${truoc.tieuDe || ''} — số đơn / DTT của ngày tăng thêm (đơn chốt muộn) nên khoản thưởng đổi. Chỉ trả phần chênh nếu khoản trước đã trả.`);
  dong.push('', 'Duyệt → bot Công Việc gửi tin chúc mừng vào nhóm Marketing. Không duyệt → không gửi.');
  const nhom = a.loai === 'tuan'
    ? `🏆 <b>Chúc mừng ${esc(a.nv)}</b> — quán quân thi đua tuần ${ddmm(a.tu)}–${ddmm(a.den)}!\n${tienVN(a.chot)} đơn chốt · CPA ${tienVN(a.cpa)}đ (${a.diem} điểm)\n💰 Thưởng <b>${tienVN(a.tien)}đ</b>`
    : `🎉 <b>Chúc mừng ${esc(a.nv)}</b> đạt ${esc(ten)} ngày ${ddmm(a.ngay)}!\n💰 Thưởng <b>${tienVN(a.tien)}đ</b>`;
  return { tieuDe, chiTiet: dong.join('\n'), nhom };
}

export function mountThuongMkt(app, { express, DATA_DIR, layNgay, laySpNgay, laySpMoi, layThaiChot = null, nt = ntMacDinh }) {
  const FILE = path.join(DATA_DIR, 'thuong-mkt.json');
  const BAK = FILE + '.bak';
  const parse = f => {
    const s = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!s || typeof s.ngay !== 'object' || !s.ngay) throw new Error('sai định dạng');
    return s;
  };
  function read() {
    try { return parse(FILE); } catch (e) {
      if (!fs.existsSync(FILE) && !fs.existsSync(BAK)) return { cfg: null, ngay: {} };
      try { return parse(BAK); } catch { throw new Error('File thưởng marketing bị hỏng (' + e.message + ')'); }
    }
  }
  function commit(fn) {
    const s = read();
    if (fn(s) === false) return s;
    try { parse(FILE); fs.copyFileSync(FILE, BAK); } catch {}
    const tmp = FILE + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
    return s;
  }
  try { parse(FILE); } catch (e) {
    if (fs.existsSync(FILE)) {
      try { parse(BAK); fs.copyFileSync(BAK, FILE); console.error('[THUONG-MKT] file lỗi → khôi phục từ .bak'); }
      catch { console.error('[THUONG-MKT] file lỗi và không có .bak đọc được'); }
    }
  }
  const cfgOf = s => chuanCfg(s.cfg || {});
  // Cài đặt đã lưu với ngày áp dụng mặc định cũ (14/12/2026) → 1/11/2026 (người dùng 14/12/2026)
  try { commit(s => { if (!s.cfg || s.cfg.batDau !== '2026-12-14') return false; s.cfg.batDau = '2026-11-01'; }); } catch (e) { console.error('[THUONG-MKT]', e.message); }
  const homNayVN = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

  // Số ngày còn dùng được: hôm nay 10 phút, 3 ngày gần 1 giờ, 14 ngày gần 12 giờ, cũ hơn giữ luôn (thiếu Meta: 1 giờ)
  function conHan(N, d, homNay) {
    if (!N || !N.at || N.v !== CACHE_V) return false;
    const tuoi = Date.now() - Date.parse(N.at), cach = (Date.parse(homNay) - Date.parse(d)) / 86400e3;
    if (cach <= 0) return tuoi < 10 * 60e3;
    if (!N.full || cach <= 3) return tuoi < 3600e3;
    if (cach <= 14) return tuoi < 12 * 3600e3;
    return true;
  }
  async function chay(list, k, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(k, list.length) }, async () => { while (i < list.length) await fn(list[i++]); }));
  }

  // o.bg: việc nền (Meta dùng cache, xem CLAUDE.md); o.chiQua: chỉ đọc ngày đã qua; o.lamMoiNgay: Set ngày đọc lại
  async function tinh(thang, lamMoi, o = {}) {
    const homNay = homNayVN();
    let s = read();
    const cfg = cfgOf(s);
    const dau = thang + '-01', cuoi = congNgay(congThang(dau, 1), -1);
    const toiDa = o.chiQua ? congNgay(homNay, -1) : homNay;
    const het = cuoi < toiDa ? cuoi : toiDa;
    const loi = [];
    const can = [];
    // Thưởng ngày cần lịch sử từ batDau (mốc đã nhận); tuần có Thứ 2 trước batDau không xét
    for (let d = cfg.batDau; d <= het; d = congNgay(d, 1)) {
      const moiThang = (lamMoi && d >= dau) || (o.lamMoiNgay && o.lamMoiNgay.has(d));
      if (moiThang || !conHan(s.ngay[d], d, homNay)) can.push(d);
    }
    await chay(can, 3, async d => {
      try {
        const x = await layNgay(d, { bg: !!o.bg });
        commit(st => { st.ngay[d] = { v: CACHE_V, at: new Date().toISOString(), full: !!x.full, rows: x.rows, sp: {} }; });
      } catch (e) { loi.push(d + ': ' + e.message); }
    });
    // SP mới (ngày đăng từ batDau − spMoiThang tháng)
    let spMoi = [], loiSp = '';
    try { spMoi = (await laySpMoi(congThang(cfg.batDau, -cfg.spMoiThang))) || []; } catch (e) { loiSp = e.message; }
    s = read();
    const canSpDs = [];
    for (let d = cfg.batDau; d <= het; d = congNgay(d, 1)) {
      const N = s.ngay[d];
      if (!N) continue;
      const nvs = canSp(N, d, spMoi, cfg, nt).filter(nv => !(N.sp && N.sp[nv]));
      if (nvs.length) canSpDs.push({ d, nvs: nvs.map(nv => ({ nv, id: (N.rows.find(r => r.nv === nv) || {}).id || null })) });
    }
    await chay(canSpDs, 2, async ({ d, nvs }) => {
      try {
        const x = await laySpNgay(d, nvs);
        commit(st => {
          const N = st.ngay[d]; if (!N) return false;
          N.sp ||= {};
          for (const { nv } of nvs) N.sp[nv] = { items: x[nv] || [] };
        });
      } catch (e) { loi.push(d + ' (doanh số theo SP): ' + e.message); }
    });
    // Đơn Thái đã chốt (đọc mới mỗi lần: trạng thái đổi dần sau ngày về; 1 truy vấn MySQL cho cả khoảng)
    let thaiChot = null, loiThai = '';
    if (layThaiChot) { try { thaiChot = await layThaiChot(cfg.batDau, het); } catch (e) { loiThai = e.message; } }
    s = read();
    const kq = tinhThuong({ thang, homNay, ngay: s.ngay, spMoi, cfg, nt, tuanChot: s.tuanChot || {}, thaiChot });
    // SP chưa có giá nhập (DTT bị cao hơn thật)
    const thieuGia = [...new Set(Object.keys(s.ngay).filter(d => d >= dau && d <= het)
      .flatMap(d => Object.values(s.ngay[d].sp || {}).flatMap(x => (x.items || []).filter(it => it.thieuGia && it.doanhSo > 0).map(it => it.ten))))].sort();
    const thieuMeta = Object.keys(s.ngay).filter(d => d >= dau && d <= het && !s.ngay[d].full).sort();
    return { ok: true, thang, homNay, cfg, baoTu: BAO_TU, ...kq, spMoi: spMoi.map(p => ({ ten: p.ten_sp, ngayDang: p.ngay_dang, het: congThang(p.ngay_dang, cfg.spMoiThang) })),
      loi, loiSp, loiThai, thieuMeta, thieuGia };
  }

  // GET /api/salary/thuong-mkt?thang=YYYY-MM[&lamMoi=1]
  app.get('/api/salary/thuong-mkt', async (req, res) => {
    const thang = String(req.query.thang || '');
    if (!/^\d{4}-\d{2}$/.test(thang)) return res.json({ ok: false, message: 'Sai tháng' });
    try { res.json(await tinh(thang, req.query.lamMoi === '1')); }
    catch (e) { res.json({ ok: false, message: e.message }); }
  });
  // ── Việc nền: báo duyệt thưởng (mỗi 30 phút, 1 tiến trình giành lượt qua bao.lastRun) ──
  const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://ads.tdmjsc.com').replace(/\/+$/, '');
  let dangBao = false;
  async function baoThuong({ ep = false } = {}) {
    if (dangBao) return { ok: false, message: 'Đang chạy' };
    if (typeof global.__cvThuongTao !== 'function') return { ok: false, message: 'Chưa có module Công Việc (OMS)' };
    const homNay = homNayVN();
    if (!cfgOf(read()).baoDuyet) return { ok: false, message: 'Đang tắt báo duyệt (Cài đặt)' };
    let gianh = false;
    commit(st => {
      const b = st.bao ||= {};
      if (!ep && b.lastRun && Date.now() - Date.parse(b.lastRun) < 25 * 60e3) return false;
      b.lastRun = new Date().toISOString(); gianh = true;
    });
    if (!gianh) return { ok: false, message: 'Lượt khác vừa chạy' };
    dangBao = true;
    const kqBao = { ok: true, moi: [], loi: [], ghimTuan: [] };
    try {
      const s0 = read(), cfg = cfgOf(s0), tc0 = s0.tuanChot || {};
      // Tuần tới Thứ 5 chốt mà chưa ghim → đọc lại 7 ngày (đơn cuối tuần đã chốt thêm)
      const lamMoiNgay = new Set();
      for (let i = 0, cn = congNgay(thuHai(homNay), -1); i < 3; i++, cn = congNgay(cn, -7)) {
        if (ngayChotTuan(cn) > homNay || ngayChotTuan(cn) < BAO_TU || tc0[cn]) continue;
        for (let k = 0; k < 7; k++) lamMoiNgay.add(congNgay(cn, -k));
      }
      const thangs = [...new Set([congNgay(homNay, -12).slice(0, 7), congNgay(homNay, -1).slice(0, 7)])];
      const awards = [], ghim = {};
      for (const th of thangs) {
        let kq;
        try { kq = await tinh(th, false, { bg: true, chiQua: true, lamMoiNgay }); } catch (e) { kqBao.loi.push(th + ': ' + e.message); continue; }
        const st = read();
        const du = d => !!(st.ngay[d] && st.ngay[d].full);   // ngày đọc đủ Meta + Sandbox "không giới hạn ngày chốt"
        for (const w of kq.tuan) {
          if (w.tamTinh || w.ghim || ngayChotTuan(w.den) < BAO_TU) continue;
          const days = Array.from({ length: 7 }, (_, k) => congNgay(w.tu, k));
          if (!days.every(du) || (w.thieu || []).length) continue;   // thiếu số → chờ lượt sau
          ghim[w.den] = { tu: w.tu, den: w.den, nvs: w.nvs, nguoiThang: w.nguoiThang, hoa: w.hoa, tien: w.tien, thieu: [], at: new Date().toISOString() };
        }
        for (const a of thuongCanBao(kq)) {
          if (a.loai === 'tuan' ? !(ghim[a.den] || (st.tuanChot || {})[a.den]) : !du(a.ngay)) continue;
          if (!awards.some(x => x.key === a.key)) awards.push(a);
        }
      }
      if (Object.keys(ghim).length) {
        commit(st => { st.tuanChot ||= {}; for (const [cn, w] of Object.entries(ghim)) if (!st.tuanChot[cn]) st.tuanChot[cn] = w; });
        kqBao.ghimTuan = Object.keys(ghim);
      }
      for (const a of awards) {
        let claimed = false, truoc = null;
        const at = new Date().toISOString();
        commit(st => {
          const db = st.daBao ||= {};
          if (db[a.key]) return false;
          if (a.nhomKey && !cfg.mocDonCongRieng) truoc = Object.values(db).find(x => x.nhomKey === a.nhomKey) || null;
          for (const [k, v] of Object.entries(db)) if (Date.parse(v.at) < Date.now() - 150 * 86400e3) delete db[k];
          db[a.key] = { at, nhomKey: a.nhomKey || '', nv: a.nv, tien: a.tien, tieuDe: '' };
          claimed = true;
        });
        if (!claimed) continue;
        const nd = noiDungThuong(a, { truoc, cpqcThue: cfg.cpqcThue });
        const thang = (a.loai === 'tuan' ? a.den : a.ngay).slice(0, 7);
        try {
          const r = await global.__cvThuongTao({ tieu_de: nd.tieuDe, ket_qua: nd.chiTiet, nhom: nd.nhom, key: a.key,
            lien_ket: [`${PUBLIC_URL}/thuong-phat.html?month=${thang}`] });
          commit(st => { const x = st.daBao && st.daBao[a.key]; if (!x) return false; x.cv = r && r.id; x.tieuDe = nd.tieuDe; });
          kqBao.moi.push(nd.tieuDe);
        } catch (e) {
          commit(st => { if (st.daBao) delete st.daBao[a.key]; });
          kqBao.loi.push(nd.tieuDe + ': ' + e.message);
        }
      }
    } finally { dangBao = false; }
    commit(st => { (st.bao ||= {}).ketQua = { at: new Date().toISOString(), moi: kqBao.moi.length, loi: kqBao.loi.slice(0, 10), ghimTuan: kqBao.ghimTuan }; });
    if (kqBao.moi.length || kqBao.loi.length) console.log('[THUONG-MKT] báo duyệt:', kqBao.moi.length, 'khoản mới', kqBao.loi.length ? '· lỗi: ' + kqBao.loi.join('; ') : '');
    return kqBao;
  }
  setTimeout(() => {
    const chay = () => baoThuong().catch(e => console.error('[THUONG-MKT] báo duyệt lỗi:', e.message));
    chay();
    setInterval(chay, 30 * 60e3);
  }, 3 * 60e3);
  // Admin xem / chạy ngay: GET …/bao (lượt gần nhất + khoản đã báo 30 ngày), POST …/bao chạy ngay
  app.get('/api/salary/thuong-mkt/bao', (req, res) => {
    const s = read();
    const ds = Object.entries(s.daBao || {}).filter(([, v]) => Date.parse(v.at) > Date.now() - 30 * 86400e3)
      .map(([key, v]) => ({ key, ...v })).sort((a, b) => b.at.localeCompare(a.at));
    res.json({ ok: true, baoTu: BAO_TU, lanCuoi: (s.bao || {}).ketQua || null, daBao: ds, tuanChot: Object.keys(s.tuanChot || {}).sort() });
  });
  app.post('/api/salary/thuong-mkt/bao', async (req, res) => {
    const me = (req.session && req.session.user) || {};
    if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    try { res.json(await baoThuong({ ep: true })); } catch (e) { res.json({ ok: false, message: e.message }); }
  });
  // POST /api/salary/thuong-mkt/cfg {cfg} — đổi batDau / bảng thì mốc đã nhận được tính lại từ đầu
  app.post('/api/salary/thuong-mkt/cfg', express.json(), (req, res) => {
    const me = (req.session && req.session.user) || {};
    if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const b = req.body || {};
    const cfg = b.macDinh ? CFG_MAC_DINH() : chuanCfg(b.cfg);
    try { commit(s => { s.cfg = { ...cfg, suaLuc: new Date().toISOString(), suaBoi: me.user || '' }; }); res.json({ ok: true, cfg }); }
    catch (e) { res.json({ ok: false, message: e.message }); }
  });
}
