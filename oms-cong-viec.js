// =====================================================================
//  CÔNG VIỆC — giao việc / gửi duyệt / nhắc hạn / báo cáo hằng ngày (oms-cong-viec.js, trang /cong-viec.html)
//  Người dùng yêu cầu 13/12/2026: chủ giao việc cho nhân viên, nhân viên gửi việc cần duyệt lên; hệ thống báo
//  chủ còn bao nhiêu việc cần duyệt, nhân viên còn bao nhiêu việc cần làm. Mọi tài khoản dùng được (dashboard +
//  OMS: sale, kho, marketing, PTSP), team lead giao việc được cho team, thông báo qua OMS (đẩy) + Telegram,
//  AI (Muse Spark của Meta, API kiểu OpenAI) điều phối + kiểm tra + báo cáo hằng ngày.
//  Dữ liệu ở MySQL OMS (oms_cv_*). Mount từ mountOMS (oms.js). Giờ lưu UTC 'YYYY-MM-DD HH:MM:SS' như utcStr.
// =====================================================================

import crypto from 'node:crypto';

// ---- Trạng thái ----
export const TT = {
  moi: 'Mới giao', dang_lam: 'Đang làm', cho_duyet: 'Chờ duyệt', tra_lai: 'Bị trả lại',
  tam_dung: 'Tạm dừng', xong: 'Xong', huy: 'Huỷ',
};
export const MO = ['moi', 'dang_lam', 'tra_lai', 'tam_dung', 'cho_duyet']; // chưa kết thúc
const CAN_LAM = ['moi', 'dang_lam', 'tra_lai'];
export const UU_TIEN = { 1: 'Thấp', 2: 'Thường', 3: 'Cao', 4: 'Gấp' };
export const ADMIN = '@admin'; // nguoi_duyet = bất kỳ admin nào
// Đề xuất gửi lên (người làm = người gửi, chờ người duyệt): 'de_xuat' (xin duyệt) và 'dat_hang' (PTSP đề xuất SP test
// cho admin đặt về; người dùng yêu cầu 14/12/2026: mỗi SP 1 việc, link 1688 + ghi chú + ảnh mẫu; admin bấm "Đã đặt" = duyệt
// → Xong, "Không đặt" = trả lại kèm lý do). Trên trang: Chờ duyệt = "Chờ đặt", Xong = "Đã đặt", Bị trả lại = "Không đặt".
export const laDx = loai => loai === 'de_xuat' || loai === 'dat_hang';
// 'thuong': khoản thưởng marketing chờ duyệt (thuong-mkt.js tạo, người dùng yêu cầu 14/12/2026). Người làm = THUONG (hệ thống),
// người duyệt = @admin (admin + kế toán duyệt được: role admin). Duyệt → Xong + bot Công Việc gửi tin chúc mừng vào nhóm
// Marketing (oms_config cv_nhom_mkt); Không duyệt (trả lại) → Huỷ. Thưởng PTSP (thuong-sp.js, người dùng 15/12/2026) đi cùng đường
// nhưng gửi vào nhóm PTSP riêng (cv_nhom_ptsp, gõ /nhomptsp) — du_lieu.nhomLoai = 'ptsp'.
export const NHOM_LOAI = { mkt: { ten: 'Marketing', lenh: '/nhommkt' }, ptsp: { ten: 'PTSP', lenh: '/nhomptsp' } };
export const loaiNhomTuLenh = text => { const m = String(text || '').trim().match(/^\/nhom(mkt|ptsp)(@\w+)?\s*$/i); return m ? m[1].toLowerCase() : null; };
export const THUONG = '@thuong';

// ---- Giờ ----
export const utcStr = (d = new Date()) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
const msOf = v => Date.parse(String(v).replace(' ', 'T') + 'Z');
export const vnDay = (d = new Date()) => new Date(new Date(d).getTime() + 7 * 3600e3).toISOString().slice(0, 10);
export const vnHm = (d = new Date()) => new Date(new Date(d).getTime() + 7 * 3600e3).toISOString().slice(11, 16);
// 'YYYY-MM-DD HH:MM' (hoặc có T) giờ VN → chuỗi UTC; '' nếu sai
export function vnToUtc(v) {
  const m = String(v || '').trim().match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!m) return '';
  const ms = Date.parse(`${m[1]}T${m[2] || '23'}:${m[3] || '59'}:00+07:00`);
  return Number.isFinite(ms) ? utcStr(ms) : '';
}
export const vnDayStartUtc = day => utcStr(Date.parse(day + 'T00:00:00+07:00'));
export function fmtVN(utc) {
  if (!utc) return '';
  const d = new Date(msOf(utc) + 7 * 3600e3).toISOString();
  return `${d.slice(11, 16)} ${d.slice(8, 10)}/${d.slice(5, 7)}`;
}
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);

// ---- Quyền trên 1 việc ----
// me = { username, role }, ctx.team = Set username thành viên team của me (lead)
// Việc tự giao cho chính mình (không phải đề xuất / đặt SP / thưởng): chỉ người đó thấy, kể cả admin / lead không thấy
// (người dùng yêu cầu 18/12/2026: admin thấy việc phamdung tự giao cho mình trên sơ đồ văn phòng)
export const laRieng = t => (t.loai || 'giao') === 'giao' && !!t.nguoi_lam && t.nguoi_giao === t.nguoi_lam;
const KHONG = { lam: false, duyet: false, quanLy: false, xem: false };
export function quyen(t, me, ctx = {}) {
  const u = me.username, admin = me.role === 'admin';
  if (laRieng(t) && t.nguoi_lam !== u) return KHONG;
  const lam = t.nguoi_lam === u;
  const duyet = admin || t.nguoi_duyet === u;
  const quanLy = admin || t.nguoi_giao === u || !!(ctx.team && ctx.team.has(t.nguoi_lam) && t.nguoi_lam !== u);
  return { lam, duyet, quanLy, xem: lam || duyet || quanLy };
}

// Hành động → trạng thái mới, hoặc lỗi. Dùng chung cho trang + nút Telegram.
export function chuyen(t, act, q, body = {}) {
  const tt = t.trang_thai;
  const no = msg => ({ err: msg || 'Không thực hiện được ở trạng thái này' });
  switch (act) {
    case 'nhan': return q.lam && tt === 'moi' ? { tt: 'dang_lam' } : no();
    case 'gui_duyet':
      if (!q.lam) return no('Chỉ người làm gửi duyệt');
      if (!t.can_duyet) return no('Việc này không cần duyệt — bấm Xong');
      return CAN_LAM.includes(tt) ? { tt: 'cho_duyet' } : no();
    case 'xong':
      if (t.loai === 'thuong') return no('Bấm Duyệt');
      if (laDx(t.loai)) return no(t.loai === 'dat_hang' ? 'Admin bấm Đã đặt' : 'Đề xuất phải được người duyệt duyệt');
      if (q.lam && !t.can_duyet && CAN_LAM.includes(tt)) return { tt: 'xong' };
      if ((q.duyet || q.quanLy) && MO.includes(tt)) return { tt: 'xong' };
      return no(q.lam && t.can_duyet ? 'Việc cần duyệt — bấm Gửi duyệt' : '');
    case 'duyet': {
      if (!q.duyet) return no('Bạn không phải người duyệt việc này');
      if (tt !== 'cho_duyet') return no('Việc không ở trạng thái Chờ duyệt');
      const pa = parseJson(t.phuong_an, []);
      if (pa.length > 1 && !(Number.isInteger(body.pa_chon) && body.pa_chon >= 0 && body.pa_chon < pa.length)) return no('Chọn 1 phương án');
      return { tt: 'xong' };
    }
    case 'tra_lai':
      if (!q.duyet) return no('Bạn không phải người duyệt việc này');
      if (tt !== 'cho_duyet') return no('Việc không ở trạng thái Chờ duyệt');
      if (!String(body.ly_do || '').trim()) return no(t.loai === 'thuong' ? 'Nhập lý do không duyệt' : 'Nhập lý do trả lại');
      return { tt: t.loai === 'thuong' ? 'huy' : 'tra_lai' };
    case 'tam_dung': return q.quanLy && CAN_LAM.includes(tt) && t.loai !== 'thuong' ? { tt: 'tam_dung' } : no();
    case 'tiep_tuc': return q.quanLy && tt === 'tam_dung' ? { tt: 'dang_lam' } : no();
    case 'huy': return q.quanLy && !['xong', 'huy'].includes(tt) ? { tt: 'huy' } : no();
    case 'mo_lai':
      if (t.loai === 'thuong') return q.duyet && tt === 'huy' ? { tt: 'cho_duyet' } : no();   // đã duyệt (đã gửi nhóm) thì không mở lại
      return q.quanLy && ['xong', 'huy'].includes(tt) ? { tt: 'dang_lam' } : no();
    default: return no('Hành động không hợp lệ');
  }
}
// Danh sách nút hiện cho người xem
export function nutCho(t, q) {
  return ['nhan', 'gui_duyet', 'xong', 'duyet', 'tra_lai', 'tam_dung', 'tiep_tuc', 'huy', 'mo_lai']
    .filter(a => !chuyen(t, a, q, { ly_do: 'x', pa_chon: 0 }).err)
    // người duyệt thấy Duyệt thay cho Xong khi việc đang chờ duyệt
    .filter(a => !(a === 'xong' && t.trang_thai === 'cho_duyet'));
}

export function parseJson(v, def) {
  if (v == null || v === '') return def;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return def; }
}

// ---- Đếm (thanh trên cùng + huy hiệu menu) ----
// rows = các việc chưa kết thúc trong phạm vi xem của me
export function demViec(rows, me, ctx = {}, now = utcStr(), { treoGio = 48, sapGio = 24 } = {}) {
  const nowMs = msOf(now);
  const d = { choToiDuyet: 0, canLam: 0, sapHan: 0, treHan: 0, traLai: 0, choNguoiKhacDuyet: 0, dangLam: 0, treHanQl: 0, nghiTreo: 0, tong: 0 };
  for (const t of rows) {
    if (!MO.includes(t.trang_thai)) continue;
    const q = quyen(t, me, ctx);
    const hanMs = t.han ? msOf(t.han) : null;
    const tre = hanMs !== null && hanMs < nowMs && t.trang_thai !== 'cho_duyet' && t.trang_thai !== 'tam_dung';
    if (t.trang_thai === 'cho_duyet' && (t.nguoi_duyet === me.username || (t.nguoi_duyet === ADMIN && me.role === 'admin'))) d.choToiDuyet++;
    if (q.lam) {
      if (CAN_LAM.includes(t.trang_thai)) d.canLam++;
      if (t.trang_thai === 'tra_lai') d.traLai++;
      if (t.trang_thai === 'cho_duyet') d.choNguoiKhacDuyet++;
      if (tre) d.treHan++;
      else if (hanMs !== null && CAN_LAM.includes(t.trang_thai) && hanMs - nowMs <= sapGio * 3600e3) d.sapHan++;
    }
    if (q.quanLy && !q.lam) {
      if (['moi', 'dang_lam', 'tra_lai'].includes(t.trang_thai)) d.dangLam++;
      if (tre) d.treHanQl++;
      if (['moi', 'dang_lam'].includes(t.trang_thai) && msOf(t.cap_nhat_at || t.created_at) < nowMs - treoGio * 3600e3) d.nghiTreo++;
    }
  }
  d.tong = d.choToiDuyet + d.canLam; // số trên huy hiệu menu
  return d;
}

// ---- Việc lặp lại: hôm nay (giờ VN) có tạo không ----
// kieu 'ngay' (thu trống = mọi ngày, có thì chỉ các thứ đó), 'tuan' (thu = '1,3,5', 0 = CN), 'thang' (ngay_thang;
// tháng ít ngày hơn thì tạo vào ngày cuối tháng)
export function lapHomNay(lap, day) {
  const dt = new Date(day + 'T00:00:00Z'), dow = dt.getUTCDay();
  const thu = String(lap.thu || '').split(',').filter(x => x !== '').map(Number);
  if (lap.kieu === 'ngay') return !thu.length || thu.includes(dow);
  if (lap.kieu === 'tuan') return thu.includes(dow);
  if (lap.kieu === 'thang') {
    const n = Number(lap.ngay_thang) || 1, d = dt.getUTCDate();
    const cuoi = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
    return d === Math.min(n, cuoi);
  }
  return false;
}
export function hanCuaLap(lap, now = new Date()) {
  const h = Number(lap.han_gio) || 0;
  if (h > 0) return utcStr(new Date(now).getTime() + h * 3600e3);
  return vnToUtc(vnDay(now) + ' 23:59');
}

// ---- Thống kê theo người trong khoảng (Báo cáo tháng) ----
export function thongKe(rows, tuUtc, denUtc, now = utcStr()) {
  const by = {};
  const g = (u, ten) => (by[u] ||= { username: u, ten: ten || u, giao: 0, xong: 0, dungHan: 0, treHan: 0, dangMo: 0, quaHanMo: 0, traLai: 0 });
  for (const t of rows) {
    if (!t.nguoi_lam || t.trang_thai === 'huy') continue;
    const p = g(t.nguoi_lam, t.nguoi_lam_ten);
    if (t.created_at >= tuUtc && t.created_at < denUtc) p.giao++;
    if (t.trang_thai === 'xong' && t.xong_at && t.xong_at >= tuUtc && t.xong_at < denUtc) {
      p.xong++;
      const ht = t.gui_duyet_at || t.xong_at; // gửi duyệt đúng hạn thì tính đúng hạn
      if (!t.han || ht <= t.han) p.dungHan++; else p.treHan++;
      p.traLai += Number(t.so_tra_lai) || 0;
    }
    if (MO.includes(t.trang_thai) && t.created_at < denUtc) {
      p.dangMo++;
      if (t.han && t.han < now && t.trang_thai !== 'cho_duyet') p.quaHanMo++;
    }
  }
  return Object.values(by).map(p => ({ ...p, tyLeDungHan: p.xong ? Math.round(p.dungHan * 100 / p.xong) : null }))
    .sort((a, b) => b.xong - a.xong || b.dangMo - a.dangMo);
}

// ---- Dữ liệu cho báo cáo sáng ----
export function duLieuBaoCao(rows, day, now = utcStr(), { treoGio = 48 } = {}) {
  const homQua = addDays(day, -1);
  const tu = vnDayStartUtc(homQua), den = vnDayStartUtc(day), cuoiNay = vnDayStartUtc(addDays(day, 1));
  const nowMs = msOf(now);
  const r = { ngay: day, xongHomQua: [], choDuyet: [], treHan: [], nghiTreo: [], hanHomNay: [], traLai: [], theoNguoi: {} };
  const sl = t => ({ id: t.id, tieu_de: t.tieu_de, nguoi_lam: t.nguoi_lam_ten || t.nguoi_lam, nguoi_giao: t.nguoi_giao_ten || t.nguoi_giao,
    han: t.han ? fmtVN(t.han) : '', tien_do: Number(t.tien_do) || 0, uu_tien: UU_TIEN[t.uu_tien] || '' });
  for (const t of rows) {
    const ten = t.nguoi_lam_ten || t.nguoi_lam;
    const p = (r.theoNguoi[ten] ||= { mo: 0, xongHomQua: 0, tre: 0, choDuyet: 0 });
    if (t.trang_thai === 'xong' && t.xong_at >= tu && t.xong_at < den) { r.xongHomQua.push(sl(t)); p.xongHomQua++; }
    if (!MO.includes(t.trang_thai)) continue;
    p.mo++;
    if (t.trang_thai === 'cho_duyet') { r.choDuyet.push({ ...sl(t), choGio: Math.round((nowMs - msOf(t.gui_duyet_at || t.cap_nhat_at || t.created_at)) / 3600e3) }); p.choDuyet++; continue; }
    if (t.trang_thai === 'tam_dung') continue;
    if (t.trang_thai === 'tra_lai') r.traLai.push(sl(t));
    if (t.han && t.han < now) { r.treHan.push(sl(t)); p.tre++; }
    else if (t.han && t.han < cuoiNay) r.hanHomNay.push(sl(t));
    if (['moi', 'dang_lam'].includes(t.trang_thai) && msOf(t.cap_nhat_at || t.created_at) < nowMs - treoGio * 3600e3)
      r.nghiTreo.push({ ...sl(t), ngayKhongCapNhat: Math.floor((nowMs - msOf(t.cap_nhat_at || t.created_at)) / 86400e3) });
  }
  r.choDuyet.sort((a, b) => b.choGio - a.choGio);
  return r;
}
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Bản báo cáo không cần AI (Telegram HTML)
export function vanBanBaoCao(d, tieuDe = 'Báo cáo công việc') {
  const [y, m, dd] = d.ngay.split('-');
  const ds = (arr, f, max = 8) => arr.slice(0, max).map(f).join('\n') + (arr.length > max ? `\n… và ${arr.length - max} việc khác` : '');
  const out = [`📊 <b>${esc(tieuDe)} — ${dd}/${m}/${y}</b>`];
  out.push(`✅ Hôm qua xong: <b>${d.xongHomQua.length}</b> · 🟡 Chờ duyệt: <b>${d.choDuyet.length}</b> · ⏰ Trễ hạn: <b>${d.treHan.length}</b> · 💤 Nghỉ treo: <b>${d.nghiTreo.length}</b>`);
  if (d.choDuyet.length) out.push('\n🟡 <b>Đang chờ duyệt</b>\n' + ds(d.choDuyet, t => `• #${t.id} ${esc(t.tieu_de)} — ${esc(t.nguoi_lam)} (chờ ${t.choGio} giờ)`));
  if (d.treHan.length) out.push('\n⏰ <b>Trễ hạn</b>\n' + ds(d.treHan, t => `• #${t.id} ${esc(t.tieu_de)} — ${esc(t.nguoi_lam)}, hạn ${t.han}`));
  if (d.hanHomNay.length) out.push('\n📅 <b>Hạn hôm nay</b>\n' + ds(d.hanHomNay, t => `• #${t.id} ${esc(t.tieu_de)} — ${esc(t.nguoi_lam)} (${t.tien_do}%)`));
  if (d.nghiTreo.length) out.push('\n💤 <b>Không cập nhật</b>\n' + ds(d.nghiTreo, t => `• #${t.id} ${esc(t.tieu_de)} — ${esc(t.nguoi_lam)}, ${t.ngayKhongCapNhat} ngày`));
  if (d.xongHomQua.length) out.push('\n✅ <b>Hôm qua đã xong</b>\n' + ds(d.xongHomQua, t => `• ${esc(t.tieu_de)} — ${esc(t.nguoi_lam)}`));
  return out.join('\n');
}

// ---- AI (API kiểu OpenAI: Muse Spark của Meta mặc định) ----
export const AI_MAC_DINH = { base: 'https://api.meta.ai/v1', model: 'muse-spark-1.1' };
// Lấy JSON trong câu trả lời (AI hay bọc ```json … ```)
export function layJson(text) {
  const s = String(text || '').trim();
  const m = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = m ? m[1] : s;
  try { return JSON.parse(raw); } catch {}
  const a = raw.indexOf('{'), b = raw.lastIndexOf('}'), a2 = raw.indexOf('['), b2 = raw.lastIndexOf(']');
  const cands = [];
  if (a2 >= 0 && b2 > a2) cands.push([a2, raw.slice(a2, b2 + 1)]);
  if (a >= 0 && b > a) cands.push([a, raw.slice(a, b + 1)]);
  for (const [, c] of cands.sort((x, y) => x[0] - y[0])) { try { return JSON.parse(c); } catch {} }
  return null;
}
// Khớp tên người do AI trả về với danh sách người (không dấu, chứa nhau, chỉ khi ra đúng 1 người)
const boDau = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim();
export function khopNguoi(ten, nguoi) {
  const k = boDau(ten);
  if (!k) return null;
  const exact = nguoi.filter(p => boDau(p.ten) === k || boDau(p.username) === k);
  if (exact.length === 1) return exact[0];
  // Tên gọi (chữ cuối) trước, rồi mới tới chứa nhau
  const goi = nguoi.filter(p => boDau(p.ten).split(/\s+/).pop() === k);
  if (goi.length === 1) return goi[0];
  if (goi.length > 1) return null;
  const part = nguoi.filter(p => boDau(p.ten).includes(k) || k.includes(boDau(p.ten)));
  return part.length === 1 ? part[0] : null;
}

// =====================================================================
export function mountCongViec(app, { db, getPool, jsonParser, jsonAnh = jsonParser, wrap, ensureBase = async () => {}, meOf, getTeamLead = () => ({}), push = async () => {} }) {
  const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.TG_ADS_PUBLIC_URL || 'https://ads.tdmjsc.com').replace(/\/+$/, '');
  let ready = null;
  const ensure = () => (ready ||= ensureNow().catch(e => { ready = null; throw e; }));
  async function ensureNow() {
    await ensureBase();
    await db(`CREATE TABLE IF NOT EXISTS oms_cv (
      id INT AUTO_INCREMENT PRIMARY KEY,
      tieu_de VARCHAR(255) NOT NULL, mo_ta MEDIUMTEXT NULL, nhom VARCHAR(60) NOT NULL DEFAULT '',
      uu_tien TINYINT NOT NULL DEFAULT 2, loai VARCHAR(10) NOT NULL DEFAULT 'giao', trang_thai VARCHAR(12) NOT NULL DEFAULT 'moi',
      nguoi_giao VARCHAR(60) NOT NULL, nguoi_giao_ten VARCHAR(120) NOT NULL DEFAULT '',
      nguoi_lam VARCHAR(60) NOT NULL, nguoi_lam_ten VARCHAR(120) NOT NULL DEFAULT '',
      nguoi_duyet VARCHAR(60) NOT NULL DEFAULT '', can_duyet TINYINT NOT NULL DEFAULT 1,
      han VARCHAR(19) NOT NULL DEFAULT '', tien_do TINYINT NOT NULL DEFAULT 0,
      ket_qua MEDIUMTEXT NULL, lien_ket TEXT NULL, phuong_an TEXT NULL, pa_chon INT NULL,
      lap_id INT NULL, dot VARCHAR(24) NOT NULL DEFAULT '',
      created_at VARCHAR(19) NOT NULL, cap_nhat_at VARCHAR(19) NOT NULL, gui_duyet_at VARCHAR(19) NULL, xong_at VARCHAR(19) NULL,
      nhac_han TINYINT NOT NULL DEFAULT 0, tre_bao TINYINT NOT NULL DEFAULT 0, so_tra_lai INT NOT NULL DEFAULT 0,
      ai_danh_gia VARCHAR(12) NOT NULL DEFAULT '', ai_nhan_xet TEXT NULL,
      KEY k_lam (nguoi_lam, trang_thai), KEY k_giao (nguoi_giao, trang_thai), KEY k_tt (trang_thai), KEY k_duyet (nguoi_duyet, trang_thai)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await db(`CREATE TABLE IF NOT EXISTS oms_cv_check (
      id INT AUTO_INCREMENT PRIMARY KEY, cv_id INT NOT NULL, noi_dung VARCHAR(255) NOT NULL, xong TINYINT NOT NULL DEFAULT 0,
      thu_tu INT NOT NULL DEFAULT 0, KEY k_cv (cv_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Bình luận + lịch sử (loai 'bl' bình luận, 'ls' lịch sử, 'ai' nhận xét AI)
    await db(`CREATE TABLE IF NOT EXISTS oms_cv_bl (
      id INT AUTO_INCREMENT PRIMARY KEY, cv_id INT NOT NULL, at VARCHAR(19) NOT NULL, username VARCHAR(60) NOT NULL DEFAULT '',
      ten VARCHAR(120) NOT NULL DEFAULT '', loai VARCHAR(4) NOT NULL DEFAULT 'bl', noi_dung TEXT NOT NULL, KEY k_cv (cv_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await db(`CREATE TABLE IF NOT EXISTS oms_cv_lap (
      id INT AUTO_INCREMENT PRIMARY KEY, tieu_de VARCHAR(255) NOT NULL, mo_ta MEDIUMTEXT NULL, nhom VARCHAR(60) NOT NULL DEFAULT '',
      uu_tien TINYINT NOT NULL DEFAULT 2, can_duyet TINYINT NOT NULL DEFAULT 0,
      nguoi_giao VARCHAR(60) NOT NULL, nguoi_giao_ten VARCHAR(120) NOT NULL DEFAULT '', nguoi_lam TEXT NOT NULL,
      kieu VARCHAR(6) NOT NULL DEFAULT 'ngay', thu VARCHAR(20) NOT NULL DEFAULT '', ngay_thang INT NOT NULL DEFAULT 1,
      gio VARCHAR(5) NOT NULL DEFAULT '08:00', han_gio INT NOT NULL DEFAULT 0, checklist TEXT NULL,
      bat TINYINT NOT NULL DEFAULT 1, chay_ngay VARCHAR(10) NOT NULL DEFAULT '', created_at VARCHAR(19) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Team ngoài marketing (sale / kho / PTSP…): admin chỉ định lead → thành viên. Team marketing lấy ở trang Nhân viên.
    await db(`CREATE TABLE IF NOT EXISTS oms_cv_team (
      lead VARCHAR(60) NOT NULL, member VARCHAR(60) NOT NULL, PRIMARY KEY (lead, member)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await db(`CREATE TABLE IF NOT EXISTS oms_cv_tg (
      username VARCHAR(60) PRIMARY KEY, chat_id VARCHAR(30) NOT NULL, tg_id VARCHAR(30) NOT NULL, tg_ten VARCHAR(120) NOT NULL DEFAULT '',
      at VARCHAR(19) NOT NULL, KEY k_tg (tg_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // bot = 'cv' (bot Công Việc riêng, TELEGRAM_CV_BOT_TOKEN) | 'ads' (dùng chung bot cảnh báo Ads)
    // du_lieu: JSON riêng theo loại việc (thưởng: { nhom: tin gửi nhóm Marketing, key, gui_nhom })
    await db('ALTER TABLE oms_cv ADD COLUMN du_lieu TEXT NULL').catch(() => {});
    await db("ALTER TABLE oms_cv_tg ADD COLUMN bot VARCHAR(10) NOT NULL DEFAULT 'ads'").catch(() => {});
    await db(`CREATE TABLE IF NOT EXISTS oms_cv_tg_ma (
      ma VARCHAR(40) PRIMARY KEY, username VARCHAR(60) NOT NULL, het VARCHAR(19) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Mốc đã chạy (nhắc cuối ngày…): INSERT IGNORE → nhiều tiến trình chỉ 1 cái chạy
    await db(`CREATE TABLE IF NOT EXISTS oms_cv_moc (k VARCHAR(60) PRIMARY KEY, at VARCHAR(19) NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Việc của tôi: ghi nhớ riêng từng người (chỉ chủ thấy), không qua giao / duyệt
    await db(`CREATE TABLE IF NOT EXISTS oms_cv_todo (
      id INT AUTO_INCREMENT PRIMARY KEY, username VARCHAR(60) NOT NULL, noi_dung VARCHAR(500) NOT NULL, ghi_chu TEXT NULL,
      han VARCHAR(19) NOT NULL DEFAULT '', nhac TINYINT NOT NULL DEFAULT 0, sao TINYINT NOT NULL DEFAULT 0,
      xong_at VARCHAR(19) NOT NULL DEFAULT '', created_at VARCHAR(19) NOT NULL, KEY k_u (username, xong_at), KEY k_han (nhac, han)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Ảnh đính kèm (ảnh mẫu SP của việc Đặt SP test): lưu trong MySQL (có trong backup DB, không như DATA_DIR)
    await db(`CREATE TABLE IF NOT EXISTS oms_cv_anh (
      id INT AUTO_INCREMENT PRIMARY KEY, cv_id INT NOT NULL, mime VARCHAR(40) NOT NULL, du_lieu MEDIUMBLOB NOT NULL,
      username VARCHAR(60) NOT NULL DEFAULT '', at VARCHAR(19) NOT NULL, KEY k_cv (cv_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await db(`CREATE TABLE IF NOT EXISTS oms_cv_bao (
      ngay VARCHAR(10) PRIMARY KEY, at VARCHAR(19) NOT NULL, du_lieu MEDIUMTEXT NULL, van_ban MEDIUMTEXT NULL, ai MEDIUMTEXT NULL, loi TEXT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  }

  // ---- Cấu hình (oms_config cv_*) ----
  const CFG_MAC_DINH = { ai_bat: '0', ai_base: AI_MAC_DINH.base, ai_model: AI_MAC_DINH.model, ai_kiem: '1', bao_gio: '08:00', bao_bat: '1',
    nhac_gio: '17:30', nhac_bat: '1', treo_gio: '48', nhac_truoc_gio: '2' };
  async function cfg() {
    const rows = await db("SELECT config_key, config_value FROM oms_config WHERE config_key LIKE 'cv\\_%'");
    const c = { ...CFG_MAC_DINH };
    for (const r of rows) c[r.config_key.slice(3)] = r.config_value ?? '';
    c.ai_key = c.ai_key || process.env.MUSE_AI_KEY || process.env.CV_AI_KEY || '';
    if (process.env.MUSE_AI_BASE && c.ai_base === AI_MAC_DINH.base) c.ai_base = process.env.MUSE_AI_BASE;
    if (process.env.MUSE_AI_MODEL && c.ai_model === AI_MAC_DINH.model) c.ai_model = process.env.MUSE_AI_MODEL;
    return c;
  }
  const setCfg = (k, v) => db('INSERT INTO oms_config (config_key, config_value) VALUES (?,?) ON DUPLICATE KEY UPDATE config_value=VALUES(config_value)', ['cv_' + k, String(v)]);

  // ---- Người ----
  // Mọi tài khoản OMS đang dùng + tài khoản dashboard không có ở OMS (PTSP…)
  async function nguoiAll() {
    const rows = await db("SELECT username, ho_ten, role FROM oms_users WHERE active=1 ORDER BY ho_ten");
    const out = rows.map(r => ({ username: r.username, ten: r.ho_ten || r.username, role: r.role }));
    const have = new Set(out.map(p => p.username));
    try {
      const { USERS } = await import('./users.js');
      // Kế toán (admin khongBoGhim) không giao / duyệt việc → không hiện ở tầng Quản trị, không nhận đề xuất gửi @admin
      for (const u of USERS || []) {
        if (!u.khongBoGhim) continue;
        const ten = u.salaryName || u.manager || u.user;
        for (const p of out) if (p.username === u.user || p.ten === ten) p.keToan = true;
      }
      for (const u of USERS || []) {
        if (!u.user || have.has(u.user) || u.chiXem) continue;
        // admin / marketing dashboard đã đồng bộ sang oms_users (có thể khác username nếu trùng họ tên) → bỏ nếu trùng tên
        const ten = u.salaryName || u.manager || u.user;
        if (out.some(p => p.ten === ten)) continue;
        out.push({ username: u.user, ten, role: u.role === 'admin' ? 'admin' : u.role === 'viewer' ? 'marketing' : u.role || 'nhan_vien', ...(u.khongBoGhim ? { keToan: true } : {}) });
        have.add(u.user);
      }
    } catch (e) {}
    // NV đã xoá (nghỉ việc) ở trang Nhân viên → không hiện để giao việc / nhắc / báo cáo
    const nghi = global.__nvDaNghi;
    return typeof nghi === 'function' ? out.filter(p => p.role === 'admin' || !nghi(p.ten)) : out;
  }
  async function adminUsernames() {
    return (await nguoiAll()).filter(p => p.role === 'admin' && !p.keToan).map(p => p.username);
  }
  // Người duyệt thưởng: admin + kế toán
  async function duyetThuongUsernames() {
    return (await nguoiAll()).filter(p => p.role === 'admin').map(p => p.username);
  }
  // Team: { lead: Set(member) } — bảng oms_cv_team + team marketing ở trang Nhân viên (tên → username)
  async function teams(nguoi) {
    nguoi ||= await nguoiAll();
    const byTen = {};
    for (const p of nguoi) (byTen[p.ten] ||= []).push(p.username);
    const t = {};
    for (const r of await db('SELECT lead, member FROM oms_cv_team')) (t[r.lead] ||= new Set()).add(r.member);
    let tl = {};
    try { tl = getTeamLead() || {}; } catch (e) {}
    for (const [leadTen, members] of Object.entries(tl)) {
      for (const lu of byTen[leadTen] || []) {
        const s = (t[lu] ||= new Set());
        for (const m of members || []) for (const mu of byTen[m] || []) if (mu !== lu) s.add(mu);
      }
    }
    return t;
  }
  async function ctxOf(me) {
    const nguoi = await nguoiAll();
    const t = await teams(nguoi);
    const team = t[me.username] || new Set();
    const leads = Object.entries(t).filter(([, s]) => s.has(me.username)).map(([l]) => l);
    return { nguoi, team, leads, teams: t };
  }
  // Người me được giao việc: admin → mọi người; lead → team + mình; khác → mình
  const giaoDuocCho = (me, ctx) => me.role === 'admin' ? ctx.nguoi
    : ctx.nguoi.filter(p => p.username === me.username || ctx.team.has(p.username));

  // ---- Xác thực ----
  const auth = (req, res, next) => {
    Promise.resolve(meOf(req)).then(me => {
      if (!me) return res.status(401).json({ error: 'Chưa đăng nhập' });
      req.cvMe = me;
      return ensure().then(() => next());
    }).catch(e => res.status(500).json({ error: e.message }));
  };

  // ---- Lịch sử / bình luận ----
  const ghi = (cvId, me, loai, noiDung) => db('INSERT INTO oms_cv_bl (cv_id, at, username, ten, loai, noi_dung) VALUES (?,?,?,?,?,?)',
    [cvId, utcStr(), me?.username || '', String(me?.ho_ten || me?.username || 'Hệ thống').slice(0, 120), loai, String(noiDung || '').slice(0, 5000)])
    .catch(e => console.error('[CV] ghi lịch sử lỗi:', e.message));

  // ---- Thông báo: OMS (đẩy) + Telegram ----
  // Bot riêng cho Công Việc (người dùng yêu cầu 15/12/2026: tin công việc lẫn với cảnh báo Ads). Có TELEGRAM_CV_BOT_TOKEN
  // → mọi tin Công Việc đi qua bot này, tới chat riêng của từng người đã kết nối với nó; chưa có token → dùng chung bot cảnh báo Ads.
  const CV_TOKEN = String(process.env.TELEGRAM_CV_BOT_TOKEN || '').trim();
  const BOT = CV_TOKEN ? 'cv' : 'ads';
  const cvBot = (() => {
    if (!CV_TOKEN) return null;
    let ten = '';
    const tg = async (method, body) => {
      try {
        const r = await fetch(`https://api.telegram.org/bot${CV_TOKEN}/${method}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(15e3),
        });
        return await r.json().catch(() => ({ ok: false, description: 'Telegram trả về dữ liệu lạ (HTTP ' + r.status + ')' }));
      } catch (e) { return { ok: false, description: 'Không kết nối được tới Telegram.' }; }
    };
    const say = (chatId, text, extra = {}) => tg('sendMessage', {
      chat_id: chatId, text: text.length > 4000 ? text.slice(0, 3999) + '…' : text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra,
    });
    const secret = crypto.createHash('sha256').update('tg-cv:' + CV_TOKEN).digest('hex').slice(0, 48);
    return { tg, say, secret, botName: () => ten, setTen: v => { ten = v; } };
  })();
  const tgApi = () => cvBot || global.__tgAds || null;
  // Tên bot (@username). Bot riêng: đọc lúc khởi động (getMe, 5 giây sau); getMe lỗi / tiến trình vừa chạy thì tên trống →
  // trang báo "Bot Telegram chưa bật" dù đã kết nối (người dùng 16/12/2026) → đọc lại khi cần, tối đa 1 lần / 30 giây.
  let lanDocTen = 0;
  async function tenBot() {
    const t = tgApi();
    let n = t?.botName?.() || '';
    if (!n && cvBot && Date.now() - lanDocTen > 30e3) {
      lanDocTen = Date.now();
      const g = await cvBot.tg('getMe', {}).catch(() => null);
      if (g && g.ok) { cvBot.setTen(g.result.username); n = g.result.username; }
      else console.error('[CV] getMe lỗi:', g && g.description);
    }
    return n;
  }
  async function chatOf(username) {
    const [r] = await db('SELECT chat_id FROM oms_cv_tg WHERE username=? AND bot=?', [username, BOT]);
    if (r) return r.chat_id;
    if (BOT !== 'ads') return null; // bot riêng: người chưa bấm Start với bot này thì bot không nhắn được
    const t = global.__tgAds;
    return t && t.chatOfLogin ? t.chatOfLogin(username) : null;
  }
  // to: username hoặc '@admin'; tg: { text (HTML), buttons } ; bo = username không gửi (người vừa thao tác)
  // → { tg: [username đã nhắn Telegram], khong: [username chưa kết nối Telegram với bot đang gửi tin Công Việc] }
  async function thongBao(to, { title, body, tg, bo = '' }) {
    const kq = { tg: [], khong: [] };
    let ds = [];
    for (const x of [].concat(to)) ds.push(...(x === ADMIN ? await adminUsernames() : [x]));
    ds = [...new Set(ds.filter(u => u && u !== bo && !String(u).startsWith('@')))];
    if (!ds.length) return kq;
    try { await push(title, body, null, new Set(ds)); } catch (e) { console.error('[CV] đẩy OMS lỗi:', e.message); }
    const t = tgApi();
    if (!t || !t.say) { kq.khong.push(...ds); return kq; }
    for (const u of ds) {
      try {
        const chat = await chatOf(u);
        if (!chat) { kq.khong.push(u); continue; }
        // Dùng chung bot cảnh báo Ads thì ghi rõ đây là tin Công Việc
        const text = (BOT === 'ads' ? '📋 <b>CÔNG VIỆC</b>\n' : '') + (tg?.text || `<b>${esc(title)}</b>\n${esc(body)}`);
        const extra = tg?.buttons ? { reply_markup: { inline_keyboard: tg.buttons } } : {};
        const r = await t.say(chat, text, extra);
        if (r && r.ok === false) { kq.khong.push(u); console.error('[CV] Telegram lỗi:', u, r.description); } else kq.tg.push(u);
      } catch (e) { kq.khong.push(u); console.error('[CV] Telegram lỗi:', e.message); }
    }
    return kq;
  }
  // Người nhận chưa có Telegram → ghi lịch sử việc + trả câu cảnh báo cho người vừa bấm (người dùng 16/12/2026: admin bấm
  // "Đã đặt" mà PTSP không nhận được tin, không ai biết vì sao)
  async function ghiBao(id, kq) {
    if (!kq || !kq.khong.length) return '';
    const ten = [];
    for (const u of kq.khong) { const m = await meTuUsername(u).catch(() => null); ten.push((m && m.ho_ten) || u); }
    const ct = `⚠️ ${ten.join(', ')} chưa kết nối Telegram với bot Công Việc nên không nhận được tin này (chỉ thấy khi mở trang Công Việc). Nhờ người đó vào Công Việc → ⚙️ Cài đặt → Kết nối Telegram.`;
    await ghi(id, { username: '', ho_ten: 'Hệ thống' }, 'ls', ct).catch(() => {});
    return ct;
  }
  const link = id => `${PUBLIC_URL}/cong-viec.html?id=${id}`;
  const nutMo = id => [{ text: '🔗 Mở', url: link(id) }];
  function nutDuyet(t) {
    const pa = parseJson(t.phuong_an, []);
    const rows = [];
    if (pa.length > 1) rows.push(...pa.slice(0, 5).map((p, i) => [{ text: `✅ Chọn PA${i + 1}: ${String(p).slice(0, 40)}`, callback_data: `cv|pa|${t.id}|${i}` }]));
    else rows.push([{ text: t.loai === 'dat_hang' ? '✅ Đã đặt' : '✅ Duyệt', callback_data: `cv|ok|${t.id}` }]);
    rows.push([{ text: t.loai === 'dat_hang' ? '✖ Không đặt' : t.loai === 'thuong' ? '✖ Không duyệt' : '↩ Trả lại', callback_data: `cv|tl|${t.id}` }, ...nutMo(t.id)]);
    return rows;
  }
  const dongViec = t => `<b>#${t.id} ${esc(t.tieu_de)}</b>` + (t.han ? `\n⏰ Hạn: ${fmtVN(t.han)}` : '') + (t.uu_tien >= 3 ? ` · ${UU_TIEN[t.uu_tien]}` : '');

  // ---- Đọc việc ----
  async function layViec(id) {
    const [t] = await db('SELECT * FROM oms_cv WHERE id=?', [id]);
    return t || null;
  }
  // Điều kiện SQL các việc me xem được
  // Loại việc tự giao (laRieng) của người khác u
  const riengSql = u => ({ sql: "NOT (loai='giao' AND nguoi_giao=nguoi_lam AND nguoi_lam<>?)", params: [u] });
  function phamViSql(me, ctx) {
    const r = riengSql(me.username);
    if (me.role === 'admin') return r;
    const team = [...ctx.team];
    return {
      sql: `(nguoi_lam=? OR nguoi_giao=? OR nguoi_duyet=?${team.length ? ` OR nguoi_lam IN (${team.map(() => '?').join(',')})` : ''}) AND ${r.sql}`,
      params: [me.username, me.username, me.username, ...team, ...r.params],
    };
  }

  // ---- Tạo việc ----
  async function taoViec(me, ctx, b, { tuLap = null } = {}) {
    const tieuDe = String(b.tieu_de || '').trim().slice(0, 255);
    if (!tieuDe) return { err: 'Nhập tên việc' };
    const loai = ['giao', 'de_xuat', 'dat_hang'].includes(b.loai) ? b.loai : 'giao';
    const now = utcStr();
    const han = b.han ? (b.han.length === 19 && !b.han.includes('T') ? b.han : vnToUtc(b.han)) : '';
    if (b.han && !han) return { err: 'Hạn không hợp lệ' };
    const checklist = (Array.isArray(b.checklist) ? b.checklist : []).map(x => String(x || '').trim().slice(0, 255)).filter(Boolean).slice(0, 50);
    const lienKet = (Array.isArray(b.lien_ket) ? b.lien_ket : []).map(x => String(x || '').trim().slice(0, 500)).filter(Boolean).slice(0, 20);
    const pa = (Array.isArray(b.phuong_an) ? b.phuong_an : []).map(x => String(x || '').trim().slice(0, 500)).filter(Boolean).slice(0, 5);
    const uuTien = [1, 2, 3, 4].includes(Number(b.uu_tien)) ? Number(b.uu_tien) : 2;
    const ten = u => (ctx.nguoi.find(p => p.username === u) || {}).ten || u;
    let ds, duyet, canDuyet, tt;
    if (loai === 'dat_hang' && !String(b.ket_qua || '').trim() && !lienKet.length && !b.co_anh) return { err: 'Nhập link 1688, ghi chú hoặc ảnh mẫu' };
    if (loai === 'dat_hang') {
      // Chặn gửi trùng (người dùng báo 18/12/2026: Kiên gửi thảm sưởi 2 lần cách 1 phút, admin bấm Đã đặt 1 bản, bản kia vẫn Chờ đặt):
      // cùng người, còn Chờ đặt, gửi trong 30 phút, trùng tên (không phân biệt hoa thường / khoảng trắng) hoặc trùng link đầu
      const k = v => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const cu = await db(`SELECT id, tieu_de, lien_ket, created_at FROM oms_cv WHERE loai='dat_hang' AND nguoi_lam=? AND trang_thai='cho_duyet' AND created_at>=?`,
        [me.username, utcStr(Date.now() - 30 * 60e3)]);
      const trung = cu.find(t => k(t.tieu_de) === k(tieuDe) || (lienKet[0] && k(parseJson(t.lien_ket, [])[0]) === k(lienKet[0])));
      if (trung) return { err: `Bạn vừa gửi SP này lúc ${fmtVN(trung.created_at)} (#${trung.id}), đang chờ admin đặt — mở SP đó nếu cần thêm ảnh / ghi chú` };
    }
    if (laDx(loai)) {
      // Đề xuất / xin duyệt: người làm = mình, người duyệt = admin hoặc lead của mình (đặt SP test: luôn admin)
      duyet = loai === 'dat_hang' || b.nguoi_duyet === ADMIN || !b.nguoi_duyet ? ADMIN : String(b.nguoi_duyet);
      if (duyet !== ADMIN && !ctx.leads.includes(duyet)) return { err: 'Chỉ gửi đề xuất cho admin hoặc trưởng nhóm của bạn' };
      ds = [me.username]; canDuyet = 1; tt = 'cho_duyet';
    } else {
      const choPhep = new Set(giaoDuocCho(me, ctx).map(p => p.username));
      ds = [...new Set((Array.isArray(b.nguoi_lam) ? b.nguoi_lam : [b.nguoi_lam]).map(String).filter(Boolean))];
      if (!ds.length) return { err: 'Chọn người làm' };
      const sai = ds.filter(u => !choPhep.has(u));
      if (sai.length && !tuLap) return { err: 'Bạn không giao việc được cho: ' + sai.map(ten).join(', ') };
      canDuyet = b.can_duyet === undefined ? 1 : (b.can_duyet ? 1 : 0);
      duyet = me.username; tt = 'moi';
    }
    const dot = ds.length > 1 ? 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) : '';
    const ids = [];
    for (const u of ds) {
      const tu = u === me.username && loai === 'giao'; // tự giao cho mình → đang làm, không cần duyệt
      const r = await db(`INSERT INTO oms_cv (tieu_de, mo_ta, nhom, uu_tien, loai, trang_thai, nguoi_giao, nguoi_giao_ten, nguoi_lam, nguoi_lam_ten,
        nguoi_duyet, can_duyet, han, ket_qua, lien_ket, phuong_an, lap_id, dot, created_at, cap_nhat_at, gui_duyet_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [tieuDe, String(b.mo_ta || '').slice(0, 20000), String(b.nhom || '').trim().slice(0, 60), uuTien, loai, tu ? 'dang_lam' : tt,
          me.username, String(me.ho_ten || ten(me.username)).slice(0, 120), u, ten(u).slice(0, 120),
          duyet, tu ? 0 : canDuyet, han, laDx(loai) ? String(b.ket_qua || '').slice(0, 20000) : null,
          JSON.stringify(lienKet), JSON.stringify(pa), tuLap, dot, now, now, laDx(loai) ? now : null]);
      const id = r.insertId;
      ids.push(id);
      for (const [i, c] of checklist.entries()) await db('INSERT INTO oms_cv_check (cv_id, noi_dung, thu_tu) VALUES (?,?,?)', [id, c, i]);
      await ghi(id, me, 'ls', loai === 'dat_hang' ? 'Đề xuất đặt SP test cho Admin' : loai === 'de_xuat' ? `Gửi đề xuất cho ${duyet === ADMIN ? 'Admin' : ten(duyet)}` : tuLap ? 'Tạo tự động (việc lặp lại)' : `Giao cho ${ten(u)}`);
      const t = await layViec(id);
      if (loai === 'dat_hang') {
        thongBao(duyet, { title: `🛒 Đề xuất đặt SP test: ${tieuDe}`, body: `${ten(me.username)} gửi`, bo: me.username,
          tg: { text: `🛒 <b>Đề xuất đặt SP test</b> từ ${esc(ten(me.username))}\n${dongViec(t)}` + (lienKet.length ? '\n' + lienKet.slice(0, 3).map(esc).join('\n') : '')
            + (t.ket_qua ? `\n\n${esc(String(t.ket_qua).slice(0, 600))}` : ''), buttons: nutDuyet(t) } }).catch(() => {});
      } else if (loai === 'de_xuat') {
        thongBao(duyet, { title: `🟡 Đề xuất chờ duyệt: ${tieuDe}`, body: `${ten(me.username)} gửi đề xuất`, bo: me.username,
          tg: { text: `🟡 <b>Đề xuất chờ duyệt</b> từ ${esc(ten(me.username))}\n${dongViec(t)}` + (pa.length ? '\n' + pa.map((p, i) => `PA${i + 1}: ${esc(p)}`).join('\n') : '') + (t.ket_qua ? `\n\n${esc(String(t.ket_qua).slice(0, 600))}` : ''), buttons: nutDuyet(t) } }).catch(() => {});
      } else if (!tu) {
        thongBao(u, { title: `📋 Việc mới: ${tieuDe}`, body: `${ten(me.username)} giao` + (han ? ` · hạn ${fmtVN(han)}` : ''), bo: me.username,
          tg: { text: `📋 <b>Việc mới</b> từ ${esc(ten(me.username))}\n${dongViec(t)}` + (t.mo_ta ? `\n\n${esc(String(t.mo_ta).slice(0, 600))}` : ''),
            buttons: [[{ text: '👍 Nhận việc', callback_data: `cv|nh|${id}` }, ...nutMo(id)]] } }).catch(() => {});
      }
    }
    return { ids };
  }

  // ---- Thực hiện hành động (trang + Telegram) ----
  async function thucHien(me, id, act, body = {}) {
    const ctx = await ctxOf(me);
    const t = await layViec(id);
    if (!t) return { err: 'Không có việc này', code: 404 };
    const q = quyen(t, me, ctx);
    if (!q.xem) return { err: 'Bạn không xem được việc này', code: 403 };
    const r = chuyen(t, act, q, body);
    if (r.err) return { err: r.err, code: 400 };
    const now = utcStr();
    const set = ['trang_thai=?', 'cap_nhat_at=?'], p = [r.tt, now];
    let ghiChu = '';
    if (act === 'gui_duyet') {
      set.push('gui_duyet_at=?', "ai_danh_gia=''", 'ai_nhan_xet=NULL');
      p.push(now);
      if (body.ket_qua !== undefined) { set.push('ket_qua=?'); p.push(String(body.ket_qua || '').slice(0, 20000)); }
      if (Array.isArray(body.lien_ket)) { set.push('lien_ket=?'); p.push(JSON.stringify(body.lien_ket.map(x => String(x).trim().slice(0, 500)).filter(Boolean).slice(0, 20))); }
      set.push('tien_do=GREATEST(tien_do, 90)');
    }
    if (r.tt === 'xong') { set.push('xong_at=?', 'tien_do=100'); p.push(now); }
    if (act === 'duyet' && Number.isInteger(body.pa_chon)) { set.push('pa_chon=?'); p.push(body.pa_chon); ghiChu = ` · chọn PA${body.pa_chon + 1}: ${parseJson(t.phuong_an, [])[body.pa_chon] || ''}`; }
    if (act === 'tra_lai') { set.push('so_tra_lai=so_tra_lai+1'); ghiChu = ` · lý do: ${String(body.ly_do).trim()}`; }
    if (act === 'mo_lai') set.push('xong_at=NULL');
    if (act === 'tiep_tuc' || act === 'mo_lai') set.push('tre_bao=0');
    // Đổi trạng thái có điều kiện (2 người bấm cùng lúc → 1 người được)
    const u = await db(`UPDATE oms_cv SET ${set.join(', ')} WHERE id=? AND trang_thai=?`, [...p, id, t.trang_thai]);
    if (!u.affectedRows) return { err: 'Việc vừa được người khác cập nhật — tải lại', code: 409 };
    const TEN_HD = t.loai === 'thuong' ? { duyet: 'Duyệt thưởng', tra_lai: 'Không duyệt', mo_lai: 'Mở lại', huy: 'Huỷ' } : t.loai === 'dat_hang' ? { gui_duyet: 'Gửi lại đề xuất', duyet: 'Đã đặt', tra_lai: 'Không đặt', huy: 'Huỷ', mo_lai: 'Mở lại', xong: 'Xong' } : { nhan: 'Nhận việc', gui_duyet: 'Gửi duyệt', xong: 'Đánh dấu xong', duyet: 'Duyệt', tra_lai: 'Trả lại', tam_dung: 'Tạm dừng', tiep_tuc: 'Tiếp tục', huy: 'Huỷ', mo_lai: 'Mở lại' };
    await ghi(id, me, 'ls', `${TEN_HD[act]}: ${TT[t.trang_thai]} → ${TT[r.tt]}${ghiChu}`);
    if (act === 'tra_lai') await ghi(id, me, 'bl', '↩ Trả lại: ' + String(body.ly_do).trim());
    const t2 = await layViec(id);
    const ai = me.ho_ten || me.username;
    // Thông báo
    if (t.loai === 'thuong') {
      if (act === 'duyet') {
        const g = await guiNhomThuong(t2);
        const tenNhom = NHOM_LOAI[parseJson(t2.du_lieu, {}).nhomLoai === 'ptsp' ? 'ptsp' : 'mkt'].ten;
        await ghi(id, me, 'ls', g.ok ? `📣 Đã gửi tin chúc mừng vào nhóm ${tenNhom}` : `⚠️ Chưa gửi nhóm ${tenNhom}: ` + g.error);
      }
      if (['duyet', 'tra_lai'].includes(act)) {
        const to = (await duyetThuongUsernames()).filter(u => u !== me.username);
        thongBao(to, { title: `${act === 'duyet' ? '✅ Đã duyệt' : '✖ Không duyệt'}: ${t.tieu_de}`, body: `${ai}${ghiChu}`, bo: me.username }).catch(() => {});
      }
      return { ok: true, t: await layViec(id) };
    }
    if (act === 'gui_duyet') {
      sauGuiDuyet(t2, me).catch(e => console.error('[CV] gửi duyệt:', e.message));
    } else {
      // Báo người liên quan; đợi kết quả để biết ai chưa kết nối Telegram
      let to = null, tb = null;
      if (t.loai === 'dat_hang' && act === 'duyet') {
        to = t.nguoi_lam; tb = { title: `🛒 Đã đặt: ${t.tieu_de}`, body: `${ai} đã đặt SP bạn đề xuất`,
          tg: { text: `🛒 <b>Đã đặt SP test bạn đề xuất</b> — ${esc(ai)}\n${dongViec(t2)}`, buttons: [nutMo(id)] } };
      } else if (t.loai === 'dat_hang' && act === 'tra_lai') {
        to = t.nguoi_lam; tb = { title: `✖ Không đặt: ${t.tieu_de}`, body: String(body.ly_do).trim(),
          tg: { text: `✖ <b>Không đặt SP này</b> — ${esc(ai)}\n${dongViec(t2)}\n\nLý do: ${esc(String(body.ly_do).trim())}`, buttons: [nutMo(id)] } };
      } else if (act === 'duyet' || (act === 'xong' && !q.lam)) {
        to = t.nguoi_lam; tb = { title: `✅ ${laDx(t.loai) ? 'Đề xuất đã được duyệt' : 'Đã duyệt'}: ${t.tieu_de}`, body: `${ai} đã duyệt${ghiChu}`,
          tg: { text: `✅ <b>${laDx(t.loai) ? 'Đề xuất của bạn đã được duyệt' : 'Đã duyệt'}</b> bởi ${esc(ai)}\n${dongViec(t2)}${esc(ghiChu)}`, buttons: [nutMo(id)] } };
      } else if (act === 'tra_lai') {
        to = t.nguoi_lam; tb = { title: `↩ Bị trả lại: ${t.tieu_de}`, body: String(body.ly_do).trim(),
          tg: { text: `↩ <b>Bị trả lại</b> bởi ${esc(ai)}\n${dongViec(t2)}\n\nLý do: ${esc(String(body.ly_do).trim())}`, buttons: [nutMo(id)] } };
      } else if (act === 'xong' && q.lam && t.nguoi_giao !== me.username) {
        to = t.nguoi_giao; tb = { title: `✅ Xong: ${t.tieu_de}`, body: `${ai} đã làm xong việc bạn giao`,
          tg: { text: `✅ <b>${esc(ai)} đã làm xong việc bạn giao</b>\n${dongViec(t2)}` + (t2.ket_qua ? `\n\n${esc(String(t2.ket_qua).slice(0, 800))}` : ''), buttons: [nutMo(id)] } };
      } else if (['huy', 'tam_dung', 'tiep_tuc', 'mo_lai'].includes(act)) {
        thongBao(t.nguoi_lam, { title: `${TEN_HD[act]}: ${t.tieu_de}`, body: `${ai} — ${TT[r.tt]}`, bo: me.username }).catch(() => {});
      }
      if (to && tb) {
        const kq = await thongBao(to, { ...tb, bo: me.username }).catch(e => { console.error('[CV] báo lỗi:', e.message); return null; });
        const canhBao = await ghiBao(id, kq);
        return { ok: true, t: t2, canhBao };
      }
    }
    return { ok: true, t: t2 };
  }

  // Gửi duyệt: AI kiểm tra (nếu bật) rồi báo người duyệt kèm nhận xét
  async function sauGuiDuyet(t, me) {
    const c = await cfg();
    let aiLine = '';
    if (c.ai_bat === '1' && c.ai_kiem === '1' && c.ai_key) {
      try {
        const kq = await aiKiemTra(t, c);
        if (kq) {
          await db("UPDATE oms_cv SET ai_danh_gia=?, ai_nhan_xet=? WHERE id=?", [kq.danh_gia, kq.nhan_xet, t.id]);
          await ghi(t.id, { username: '', ho_ten: '🤖 AI' }, 'ai', kq.nhan_xet);
          aiLine = `\n\n🤖 <b>AI:</b> ${{ dat: '✅ Đạt yêu cầu', thieu: '⚠️ Có thể còn thiếu', khong_ro: '❔ Chưa đủ thông tin' }[kq.danh_gia] || ''}\n${esc(kq.nhan_xet)}`;
        }
      } catch (e) { await ghi(t.id, { username: '', ho_ten: '🤖 AI' }, 'ls', 'AI không kiểm tra được: ' + e.message); }
    }
    const lk = parseJson(t.lien_ket, []);
    await thongBao(t.nguoi_duyet, { title: `🟡 Chờ duyệt: ${t.tieu_de}`, body: `${me.ho_ten || me.username} gửi kết quả`, bo: me.username,
      tg: { text: `🟡 <b>Chờ duyệt</b> — ${esc(me.ho_ten || me.username)} gửi kết quả\n${dongViec(t)}`
        + (t.ket_qua ? `\n\n${esc(String(t.ket_qua).slice(0, 800))}` : '') + (lk.length ? '\n' + lk.slice(0, 5).map(esc).join('\n') : '') + aiLine,
        buttons: nutDuyet(t) } });
  }

  // ---- AI ----
  async function goiAI(c, messages, { json = false, maxTokens = 1200 } = {}) {
    if (!c.ai_key) throw new Error('Chưa nhập API key AI (Cài đặt → AI)');
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 60e3);
    try {
      const r = await fetch(String(c.ai_base || AI_MAC_DINH.base).replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.ai_key },
        body: JSON.stringify({ model: c.ai_model || AI_MAC_DINH.model, messages, temperature: 0.3, max_tokens: maxTokens }),
      });
      const txt = await r.text();
      let d = null; try { d = JSON.parse(txt); } catch {}
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${(d?.error?.message || txt).slice(0, 300)}`);
      const out = d?.choices?.[0]?.message?.content;
      if (typeof out !== 'string') throw new Error('AI trả về dữ liệu lạ: ' + txt.slice(0, 200));
      return json ? layJson(out) : out.trim();
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('AI quá 60 giây không trả lời');
      throw e;
    } finally { clearTimeout(to); }
  }
  const HE_THONG = 'Bạn là trợ lý điều phối công việc của một công ty kinh doanh online ở Việt Nam (marketing Facebook, bán hàng, kho, kế toán). Trả lời bằng tiếng Việt, ngắn gọn, thực tế, không bịa thông tin không có trong dữ liệu.';
  async function aiKiemTra(t, c) {
    const ck = await db('SELECT noi_dung, xong FROM oms_cv_check WHERE cv_id=? ORDER BY thu_tu, id', [t.id]);
    const bl = await db("SELECT ten, noi_dung FROM oms_cv_bl WHERE cv_id=? AND loai='bl' ORDER BY id DESC LIMIT 10", [t.id]);
    const data = { viec: t.tieu_de, yeu_cau: t.mo_ta || '', han: t.han ? fmtVN(t.han) : '', checklist: ck.map(x => (x.xong ? '[x] ' : '[ ] ') + x.noi_dung),
      ket_qua_nhan_vien_gui: t.ket_qua || '', lien_ket: parseJson(t.lien_ket, []), trao_doi_gan_day: bl.reverse().map(b => `${b.ten}: ${b.noi_dung}`) };
    const kq = await goiAI(c, [
      { role: 'system', content: HE_THONG },
      { role: 'user', content: 'Nhân viên vừa gửi kết quả công việc để quản lý duyệt. So kết quả với yêu cầu và checklist. Bạn không mở được link, chỉ xét nội dung có ở đây. '
        + 'Trả về JSON duy nhất dạng {"danh_gia":"dat|thieu|khong_ro","nhan_xet":"tối đa 3 câu: đạt gì, thiếu gì, cần hỏi lại gì"}.\n\n' + JSON.stringify(data) },
    ], { json: true, maxTokens: 400 });
    if (!kq || typeof kq !== 'object') return null;
    const dg = ['dat', 'thieu', 'khong_ro'].includes(kq.danh_gia) ? kq.danh_gia : 'khong_ro';
    return { danh_gia: dg, nhan_xet: String(kq.nhan_xet || '').slice(0, 1500) };
  }

  // ---- Báo cáo sáng ----
  async function baoCaoSang(day, { gui = true, ai = true } = {}) {
    const c = await cfg();
    const treoGio = Number(c.treo_gio) || 48;
    const tu = vnDayStartUtc(addDays(day, -1));
    const rows = (await db(`SELECT * FROM oms_cv WHERE trang_thai IN (${MO.map(() => '?').join(',')}) OR (trang_thai='xong' AND xong_at >= ?)`, [...MO, tu]))
      .filter(t => !laRieng(t));
    const d = duLieuBaoCao(rows, day, utcStr(), { treoGio });
    let vb = vanBanBaoCao(d), aiTxt = '', loi = '';
    if (ai && c.ai_bat === '1' && c.ai_key) {
      try {
        aiTxt = await goiAI(c, [{ role: 'system', content: HE_THONG }, { role: 'user', content:
          'Đây là số liệu công việc của công ty (JSON). Viết báo cáo buổi sáng cho giám đốc, tối đa 200 chữ, văn bản thường (không markdown, không bảng): '
          + '1) tình hình chung, 2) điểm cần chú ý (việc chờ duyệt lâu, trễ hạn, ai không cập nhật, ai đang quá tải), 3) 3 việc nên ưu tiên hôm nay và giao/nhắc ai. '
          + 'Nhắc việc bằng mã #id.\n\n' + JSON.stringify(d) }], { maxTokens: 900 });
      } catch (e) { loi = e.message; }
    }
    const full = vb + (aiTxt ? `\n\n🤖 <b>AI nhận định</b>\n${esc(aiTxt)}` : loi ? `\n\n🤖 AI lỗi: ${esc(loi)}` : '');
    await db(`INSERT INTO oms_cv_bao (ngay, at, du_lieu, van_ban, ai, loi) VALUES (?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE at=VALUES(at), du_lieu=VALUES(du_lieu), van_ban=VALUES(van_ban), ai=VALUES(ai), loi=VALUES(loi)`,
      [day, utcStr(), JSON.stringify(d), vb, aiTxt, loi]);
    if (gui) {
      await thongBao(ADMIN, { title: '📊 Báo cáo công việc hôm nay', body: `Chờ duyệt ${d.choDuyet.length} · Trễ hạn ${d.treHan.length} · Hôm qua xong ${d.xongHomQua.length}`,
        tg: { text: full, buttons: [[{ text: '🔗 Mở Công Việc', url: `${PUBLIC_URL}/cong-viec.html` }]] } });
      // Lead (không phải admin): bản của team mình, không AI
      const nguoi = await nguoiAll(), tm = await teams(nguoi);
      const admins = new Set(nguoi.filter(p => p.role === 'admin').map(p => p.username));
      for (const [lead, mem] of Object.entries(tm)) {
        if (admins.has(lead) || !mem.size) continue;
        const ds = new Set([...mem, lead]);
        const dl = duLieuBaoCao(rows.filter(t => ds.has(t.nguoi_lam)), day, utcStr(), { treoGio });
        await thongBao(lead, { title: '📊 Báo cáo công việc team', body: `Chờ duyệt ${dl.choDuyet.length} · Trễ hạn ${dl.treHan.length}`,
          tg: { text: vanBanBaoCao(dl, 'Báo cáo công việc team'), buttons: [[{ text: '🔗 Mở Công Việc', url: `${PUBLIC_URL}/cong-viec.html` }]] } });
      }
    }
    return { du_lieu: d, van_ban: vb, ai: aiTxt, loi };
  }

  // ---- Lịch: việc lặp lại, nhắc hạn, trễ hạn, nhắc cuối ngày, báo cáo sáng (mỗi phút) ----
  const gianh = async k => (await db('INSERT IGNORE INTO oms_cv_moc (k, at) VALUES (?,?)', [k, utcStr()])).affectedRows > 0;
  async function tick() {
    if (!getPool()) return;
    await ensure();
    const c = await cfg();
    const now = new Date(), nowS = utcStr(now), day = vnDay(now), hm = vnHm(now);
    // Việc lặp lại
    for (const lap of await db('SELECT * FROM oms_cv_lap WHERE bat=1 AND chay_ngay<>?', [day])) {
      if (!lapHomNay(lap, day) || hm < (lap.gio || '00:00')) continue;
      const g = await db('UPDATE oms_cv_lap SET chay_ngay=? WHERE id=? AND chay_ngay<>?', [day, lap.id, day]);
      if (!g.affectedRows) continue;
      try {
        const me = { username: lap.nguoi_giao, ho_ten: lap.nguoi_giao_ten, role: 'admin' };
        const ctx = await ctxOf(me);
        await taoViec(me, ctx, { tieu_de: lap.tieu_de, mo_ta: lap.mo_ta, nhom: lap.nhom, uu_tien: lap.uu_tien, can_duyet: !!lap.can_duyet,
          nguoi_lam: parseJson(lap.nguoi_lam, []), han: hanCuaLap(lap, now), checklist: parseJson(lap.checklist, []) }, { tuLap: lap.id });
      } catch (e) { console.error('[CV] tạo việc lặp lại lỗi:', e.message); }
    }
    // Sắp hạn
    const truoc = utcStr(now.getTime() + (Number(c.nhac_truoc_gio) || 2) * 3600e3);
    for (const t of await db(`SELECT * FROM oms_cv WHERE nhac_han=0 AND han<>'' AND han>? AND han<=? AND trang_thai IN ('moi','dang_lam','tra_lai')`, [nowS, truoc])) {
      if (!(await db('UPDATE oms_cv SET nhac_han=1 WHERE id=? AND nhac_han=0', [t.id])).affectedRows) continue;
      thongBao(t.nguoi_lam, { title: `⏳ Sắp tới hạn: ${t.tieu_de}`, body: `Hạn ${fmtVN(t.han)} · tiến độ ${t.tien_do}%`,
        tg: { text: `⏳ <b>Sắp tới hạn</b>\n${dongViec(t)}\nTiến độ: ${t.tien_do}%`, buttons: [nutMo(t.id)] } }).catch(() => {});
    }
    // Trễ hạn
    for (const t of await db(`SELECT * FROM oms_cv WHERE tre_bao=0 AND han<>'' AND han<=? AND trang_thai IN ('moi','dang_lam','tra_lai')`, [nowS])) {
      if (!(await db('UPDATE oms_cv SET tre_bao=1 WHERE id=? AND tre_bao=0', [t.id])).affectedRows) continue;
      thongBao([t.nguoi_lam, t.nguoi_giao], { title: `⏰ Trễ hạn: ${t.tieu_de}`, body: `${t.nguoi_lam_ten} · hạn ${fmtVN(t.han)} · ${t.tien_do}%`,
        tg: { text: `⏰ <b>Trễ hạn</b> — ${esc(t.nguoi_lam_ten)}\n${dongViec(t)}\nTiến độ: ${t.tien_do}%`, buttons: [nutMo(t.id)] } }).catch(() => {});
    }
    // Việc của tôi: tới giờ hẹn → nhắc chủ
    for (const t of await db(`SELECT * FROM oms_cv_todo WHERE nhac=0 AND xong_at='' AND han<>'' AND han<=?`, [nowS])) {
      if (!(await db('UPDATE oms_cv_todo SET nhac=1 WHERE id=? AND nhac=0', [t.id])).affectedRows) continue;
      thongBao(t.username, { title: `🔔 Nhắc việc: ${t.noi_dung}`, body: `Hẹn ${fmtVN(t.han)}` + (t.ghi_chu ? ' · ' + t.ghi_chu.slice(0, 80) : ''),
        tg: { text: `🔔 <b>Nhắc việc của bạn</b>\n${esc(t.noi_dung)}\n⏰ ${fmtVN(t.han)}` + (t.ghi_chu ? `\n<i>${esc(t.ghi_chu.slice(0, 300))}</i>` : ''),
          buttons: [[{ text: '✅ Đã làm', callback_data: `cv|td|${t.id}` }, { text: '🔗 Mở', url: `${PUBLIC_URL}/cong-viec.html?tab=toi` }]] } }).catch(() => {});
    }
    // Nhắc cuối ngày: người còn việc chưa cập nhật hôm nay
    if (c.nhac_bat === '1' && hm >= (c.nhac_gio || '17:30') && await gianh('nhac:' + day)) {
      const tuHomNay = vnDayStartUtc(day);
      const rows = await db(`SELECT nguoi_lam, COUNT(*) AS n, SUM(cap_nhat_at < ?) AS cu FROM oms_cv WHERE trang_thai IN ('moi','dang_lam','tra_lai') GROUP BY nguoi_lam`, [tuHomNay]);
      for (const r of rows) {
        if (!Number(r.cu)) continue;
        thongBao(r.nguoi_lam, { title: '📝 Cập nhật công việc cuối ngày', body: `Bạn còn ${r.n} việc, ${r.cu} việc chưa cập nhật hôm nay`,
          tg: { text: `📝 Cuối ngày rồi — bạn còn <b>${r.n}</b> việc, <b>${r.cu}</b> việc chưa cập nhật tiến độ hôm nay.`, buttons: [[{ text: '🔗 Mở Công Việc', url: `${PUBLIC_URL}/cong-viec.html` }]] } }).catch(() => {});
      }
    }
    // Báo cáo sáng
    if (c.bao_bat === '1' && hm >= (c.bao_gio || '08:00') && hm < '23:00' && await gianh('bao:' + day)) {
      await baoCaoSang(day).catch(e => console.error('[CV] báo cáo sáng lỗi:', e.message));
    }
    // Dọn mốc / mã cũ
    if (hm === '03:00') {
      db('DELETE FROM oms_cv_moc WHERE at < ?', [utcStr(now.getTime() - 30 * 86400e3)]).catch(() => {});
      db('DELETE FROM oms_cv_tg_ma WHERE het < ?', [nowS]).catch(() => {});
    }
  }
  setTimeout(() => { tick().catch(() => {}); setInterval(() => tick().catch(e => console.error('[CV] tick lỗi:', e.message)), 60e3); }, 20e3);

  // ===================== API =====================
  app.get('/oms/api/cv/me', auth, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me), c = await cfg();
    const [tgr] = await db('SELECT tg_ten FROM oms_cv_tg WHERE username=? AND bot=?', [me.username, BOT]);
    const t = tgApi();
    const tgAds = !tgr && BOT === 'ads' && t?.chatOfLogin ? !!(await t.chatOfLogin(me.username)) : false;
    const nguoiDuyet = [{ username: ADMIN, ten: 'Admin (giám đốc)' }, ...ctx.leads.map(l => ({ username: l, ten: (ctx.nguoi.find(p => p.username === l) || {}).ten || l }))];
    res.json({
      me: { username: me.username, ten: me.ho_ten || me.username, role: me.role },
      admin: me.role === 'admin', lead: ctx.team.size > 0,
      giaoDuoc: giaoDuocCho(me, ctx).map(p => ({ username: p.username, ten: p.ten, role: p.role })),
      team: [...ctx.team], nguoiDuyet,
      // Cây quản lý cho tab Điều hành: { lead: [thành viên] } — admin thấy mọi team, lead thấy team mình
      cay: Object.fromEntries(Object.entries(ctx.teams).filter(([l, m]) => m.size && (me.role === 'admin' || l === me.username)).map(([l, m]) => [l, [...m]])),
      nguoi: ctx.nguoi.map(p => ({ username: p.username, ten: p.ten, role: p.role, ...(p.keToan ? { keToan: true } : {}) })),
      ai: c.ai_bat === '1' && !!c.ai_key,
      tg: { bat: !!t, rieng: BOT === 'cv', bot: await tenBot(), daKetNoi: !!tgr || tgAds, ten: tgr?.tg_ten || (tgAds ? '(qua bot cảnh báo Ads)' : '') },
    });
  }));

  // ---- Việc của tôi (ghi nhớ riêng) ----
  const hanTodo = v => { v = String(v || '').trim(); return v ? vnToUtc(v) : ''; };
  app.get('/oms/api/cv/todo', auth, wrap(async (req, res) => {
    const u = req.cvMe.username;
    const mo = await db(`SELECT * FROM oms_cv_todo WHERE username=? AND xong_at='' ORDER BY sao DESC, (han='') , han, id DESC`, [u]);
    const xong = await db(`SELECT * FROM oms_cv_todo WHERE username=? AND xong_at<>'' AND xong_at>=? ORDER BY xong_at DESC LIMIT 200`,
      [u, utcStr(Date.now() - (Number(req.query.ngay) || 30) * 86400e3)]);
    res.set('Cache-Control', 'no-store').json({ ok: true, now: utcStr(), mo, xong });
  }));
  app.post('/oms/api/cv/todo', auth, jsonParser, wrap(async (req, res) => {
    const b = req.body || {}, nd = String(b.noi_dung || '').trim().slice(0, 500);
    if (!nd) return res.status(400).json({ error: 'Nhập nội dung việc' });
    const r = await db('INSERT INTO oms_cv_todo (username, noi_dung, ghi_chu, han, sao, created_at) VALUES (?,?,?,?,?,?)',
      [req.cvMe.username, nd, String(b.ghi_chu || '').slice(0, 5000), hanTodo(b.han), b.sao ? 1 : 0, utcStr()]);
    res.json({ ok: true, id: r.insertId });
  }));
  app.post('/oms/api/cv/todo/:id', auth, jsonParser, wrap(async (req, res) => {
    const b = req.body || {}, sets = [], vals = [];
    if (b.noi_dung !== undefined) { const nd = String(b.noi_dung).trim().slice(0, 500); if (!nd) return res.status(400).json({ error: 'Nhập nội dung việc' }); sets.push('noi_dung=?'); vals.push(nd); }
    if (b.ghi_chu !== undefined) { sets.push('ghi_chu=?'); vals.push(String(b.ghi_chu).slice(0, 5000)); }
    if (b.han !== undefined) { sets.push('han=?', 'nhac=0'); vals.push(hanTodo(b.han)); }
    if (b.sao !== undefined) { sets.push('sao=?'); vals.push(b.sao ? 1 : 0); }
    if (b.xong !== undefined) { sets.push('xong_at=?'); vals.push(b.xong ? utcStr() : ''); }
    if (!sets.length) return res.status(400).json({ error: 'Không có gì để sửa' });
    const r = await db(`UPDATE oms_cv_todo SET ${sets.join(',')} WHERE id=? AND username=?`, [...vals, Number(req.params.id), req.cvMe.username]);
    if (!r.affectedRows) return res.status(404).json({ error: 'Không thấy việc' });
    res.json({ ok: true });
  }));
  app.post('/oms/api/cv/todo/:id/xoa', auth, wrap(async (req, res) => {
    const id = req.params.id;
    const r = id === 'xong'
      ? await db("DELETE FROM oms_cv_todo WHERE username=? AND xong_at<>''", [req.cvMe.username])
      : await db('DELETE FROM oms_cv_todo WHERE id=? AND username=?', [Number(id), req.cvMe.username]);
    res.json({ ok: true, n: r.affectedRows });
  }));

  app.get('/oms/api/cv/dem', auth, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me), c = await cfg();
    const pv = phamViSql(me, ctx);
    const rows = await db(`SELECT id, trang_thai, nguoi_lam, nguoi_giao, nguoi_duyet, han, cap_nhat_at, created_at FROM oms_cv
      WHERE trang_thai IN (${MO.map(() => '?').join(',')}) AND ${pv.sql}`, [...MO, ...pv.params]);
    const d = demViec(rows, me, ctx, utcStr(), { treoGio: Number(c.treo_gio) || 48 });
    const [td] = await db(`SELECT COUNT(*) AS n, SUM(han<>'' AND han<=?) AS den FROM oms_cv_todo WHERE username=? AND xong_at=''`, [utcStr(), me.username]);
    d.todo = Number(td?.n) || 0; d.todoDenHan = Number(td?.den) || 0;
    res.set('Cache-Control', 'no-store').json(d);
  }));

  // Danh sách: pv = toi (mình làm) | giao (mình giao) | duyet (chờ mình duyệt) | team | tat_ca ; loc = can_lam|sap_han|tre_han|tra_lai|nghi_treo|mo
  app.get('/oms/api/cv/list', auth, wrap(async (req, res) => {
    // ?xem_nhu=<username> (chỉ admin): xem danh sách đúng như người đó thấy, để chẩn đoán (chỉ đọc)
    let me = req.cvMe;
    if (req.query.xem_nhu && me.role === 'admin') {
      me = await meTuUsername(String(req.query.xem_nhu));
      if (!me) return res.status(404).json({ error: 'Không có người này' });
    }
    const ctx = await ctxOf(me), c = await cfg();
    const pv = phamViSql(me, ctx), rr = riengSql(req.cvMe.username); // xem_nhu: vẫn không lộ việc riêng của người kia
    const w = [pv.sql, rr.sql], p = [...pv.params, ...rr.params];
    const q = req.query;
    const nowS = utcStr();
    if (q.pv === 'toi') { w.push('nguoi_lam=?'); p.push(me.username); }
    else if (q.pv === 'giao') { w.push('nguoi_giao=? AND nguoi_lam<>?'); p.push(me.username, me.username); }
    else if (q.pv === 'duyet') { w.push("trang_thai='cho_duyet' AND (nguoi_duyet=?" + (me.role === 'admin' ? ` OR nguoi_duyet='${ADMIN}'` : '') + ')'); p.push(me.username); }
    else if (q.pv === 'team') { const tm = [...ctx.team]; if (!tm.length) return res.json({ rows: [] }); w.push(`nguoi_lam IN (${tm.map(() => '?').join(',')})`); p.push(...tm); }
    if (q.tt && TT[q.tt]) { w.push('trang_thai=?'); p.push(q.tt); }
    if (q.loc === 'mo' || (!q.tt && !q.loc && q.xong !== '1')) { w.push(`trang_thai IN (${MO.map(() => '?').join(',')})`); p.push(...MO); }
    if (q.loc === 'can_lam') { w.push("trang_thai IN ('moi','dang_lam','tra_lai')"); }
    if (q.loc === 'tra_lai') w.push("trang_thai='tra_lai'");
    if (q.loc === 'tre_han') { w.push("han<>'' AND han<? AND trang_thai IN ('moi','dang_lam','tra_lai')"); p.push(nowS); }
    if (q.loc === 'sap_han') { w.push("han<>'' AND han>=? AND han<=? AND trang_thai IN ('moi','dang_lam','tra_lai')"); p.push(nowS, utcStr(Date.now() + 24 * 3600e3)); }
    if (q.loc === 'nghi_treo') { w.push("trang_thai IN ('moi','dang_lam') AND cap_nhat_at<?"); p.push(utcStr(Date.now() - (Number(c.treo_gio) || 48) * 3600e3)); }
    if (q.nguoi) { w.push('nguoi_lam=?'); p.push(String(q.nguoi)); }
    if (q.nhom) { w.push('nhom=?'); p.push(String(q.nhom)); }
    if (q.loai) { w.push('loai=?'); p.push(String(q.loai)); }
    if (q.q) { w.push('(tieu_de LIKE ? OR mo_ta LIKE ? OR id=?)'); const s = '%' + String(q.q).trim() + '%'; p.push(s, s, Number(String(q.q).replace(/\D/g, '')) || 0); }
    if (q.tu) { w.push('created_at>=?'); p.push(vnDayStartUtc(String(q.tu).slice(0, 10))); }
    if (q.den) { w.push('created_at<?'); p.push(vnDayStartUtc(addDays(String(q.den).slice(0, 10), 1))); }
    const rows = await db(`SELECT id, tieu_de, nhom, uu_tien, loai, trang_thai, nguoi_giao, nguoi_giao_ten, nguoi_lam, nguoi_lam_ten, nguoi_duyet,
      can_duyet, han, tien_do, created_at, cap_nhat_at, gui_duyet_at, xong_at, so_tra_lai, ai_danh_gia, phuong_an, dot, lap_id,
      IF(loai='dat_hang', LEFT(ket_qua, 500), NULL) AS ket_qua, IF(loai='dat_hang', lien_ket, NULL) AS lien_ket
      FROM oms_cv WHERE ${w.join(' AND ')}
      ORDER BY FIELD(trang_thai,'cho_duyet','tra_lai','dang_lam','moi','tam_dung','xong','huy'), (han='') , han, id DESC LIMIT 1000`, p);
    const ids = rows.map(r => r.id);
    const ck = ids.length ? await db(`SELECT cv_id, COUNT(*) AS n, SUM(xong) AS x FROM oms_cv_check WHERE cv_id IN (${ids.map(() => '?').join(',')}) GROUP BY cv_id`, ids) : [];
    const bl = ids.length ? await db(`SELECT cv_id, COUNT(*) AS n FROM oms_cv_bl WHERE loai='bl' AND cv_id IN (${ids.map(() => '?').join(',')}) GROUP BY cv_id`, ids) : [];
    const ckm = Object.fromEntries(ck.map(r => [r.cv_id, r])), blm = Object.fromEntries(bl.map(r => [r.cv_id, Number(r.n)]));
    const dh = rows.filter(r => r.loai === 'dat_hang').map(r => r.id);
    const an = dh.length ? await db(`SELECT cv_id, MIN(id) AS a1, COUNT(*) AS n FROM oms_cv_anh WHERE cv_id IN (${dh.map(() => '?').join(',')}) GROUP BY cv_id`, dh) : [];
    const anm = Object.fromEntries(an.map(r => [r.cv_id, r]));
    res.set('Cache-Control', 'no-store').json({ now: nowS, rows: rows.map(r => {
      const qq = quyen(r, me, ctx);
      return { ...r, phuong_an: parseJson(r.phuong_an, []), lien_ket: parseJson(r.lien_ket, []), anh1: anm[r.id]?.a1 || null, anh_n: Number(anm[r.id]?.n || 0), ck_n: Number(ckm[r.id]?.n || 0), ck_x: Number(ckm[r.id]?.x || 0), bl_n: blm[r.id] || 0, nut: nutCho(r, qq) };
    }) });
  }));

  app.get('/oms/api/cv/viec/:id', auth, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me);
    const t = await layViec(Number(req.params.id));
    if (!t) return res.status(404).json({ error: 'Không có việc này' });
    const q = quyen(t, me, ctx);
    if (!q.xem) return res.status(403).json({ error: 'Bạn không xem được việc này' });
    const checklist = await db('SELECT id, noi_dung, xong FROM oms_cv_check WHERE cv_id=? ORDER BY thu_tu, id', [t.id]);
    const bl = await db('SELECT id, at, username, ten, loai, noi_dung FROM oms_cv_bl WHERE cv_id=? ORDER BY id', [t.id]);
    res.set('Cache-Control', 'no-store').json({ t: { ...t, lien_ket: parseJson(t.lien_ket, []), phuong_an: parseJson(t.phuong_an, []) },
      checklist, bl, quyen: q, nut: nutCho(t, q), sua: q.quanLy || (q.lam && laDx(t.loai) && t.trang_thai === 'tra_lai'),
      anh: (await db('SELECT id FROM oms_cv_anh WHERE cv_id=? ORDER BY id', [t.id])).map(r => r.id),
      // Đặt SP test: người gửi thêm / xoá ảnh khi còn chờ đặt hoặc bị trả lại
      suaAnh: t.loai === 'dat_hang' && (q.lam || me.role === 'admin') && ['cho_duyet', 'tra_lai'].includes(t.trang_thai) });
  }));

  app.post('/oms/api/cv/tao', auth, jsonParser, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me);
    const r = await taoViec(me, ctx, req.body || {});
    if (r.err) return res.status(400).json({ error: r.err });
    res.json({ ok: true, ids: r.ids });
  }));

  // Sửa việc: người quản lý (giao / admin / lead) hoặc người đề xuất khi bị trả lại
  app.post('/oms/api/cv/viec/:id/sua', auth, jsonParser, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me), b = req.body || {};
    const t = await layViec(Number(req.params.id));
    if (!t) return res.status(404).json({ error: 'Không có việc này' });
    const q = quyen(t, me, ctx);
    const deXuatLai = q.lam && laDx(t.loai) && t.trang_thai === 'tra_lai';
    if (!q.quanLy && !deXuatLai) return res.status(403).json({ error: 'Bạn không sửa được việc này' });
    const set = [], p = [], doi = [];
    const sua = (col, v, ten) => { if (v !== undefined && String(v) !== String(t[col] ?? '')) { set.push(col + '=?'); p.push(v); doi.push(ten); } };
    if (b.tieu_de !== undefined) { const v = String(b.tieu_de).trim().slice(0, 255); if (!v) return res.status(400).json({ error: 'Nhập tên việc' }); sua('tieu_de', v, 'tên'); }
    if (b.mo_ta !== undefined) sua('mo_ta', String(b.mo_ta).slice(0, 20000), 'mô tả');
    if (b.nhom !== undefined) sua('nhom', String(b.nhom).trim().slice(0, 60), 'nhóm');
    if (b.uu_tien !== undefined && [1, 2, 3, 4].includes(Number(b.uu_tien))) sua('uu_tien', Number(b.uu_tien), 'ưu tiên');
    if (b.han !== undefined) {
      const h = b.han ? vnToUtc(b.han) : '';
      if (b.han && !h) return res.status(400).json({ error: 'Hạn không hợp lệ' });
      if (h !== t.han) { set.push('han=?', 'nhac_han=0', 'tre_bao=0'); p.push(h); doi.push('hạn → ' + (h ? fmtVN(h) : 'không hạn')); }
    }
    if (b.lien_ket !== undefined && Array.isArray(b.lien_ket)) sua('lien_ket', JSON.stringify(b.lien_ket.map(x => String(x).trim().slice(0, 500)).filter(Boolean).slice(0, 20)), 'liên kết');
    if (b.phuong_an !== undefined && Array.isArray(b.phuong_an)) sua('phuong_an', JSON.stringify(b.phuong_an.map(x => String(x).trim().slice(0, 500)).filter(Boolean).slice(0, 5)), 'phương án');
    if (b.ket_qua !== undefined && (deXuatLai || (t.loai === 'dat_hang' && q.lam && t.trang_thai === 'cho_duyet'))) sua('ket_qua', String(b.ket_qua).slice(0, 20000), t.loai === 'dat_hang' ? 'ghi chú' : 'nội dung đề xuất');
    if (q.quanLy && !laDx(t.loai)) {
      if (b.can_duyet !== undefined) sua('can_duyet', b.can_duyet ? 1 : 0, 'cần duyệt');
      if (b.nguoi_lam && b.nguoi_lam !== t.nguoi_lam) {
        const ok = giaoDuocCho(me, ctx).find(x => x.username === b.nguoi_lam);
        if (!ok) return res.status(400).json({ error: 'Bạn không giao việc được cho người này' });
        set.push('nguoi_lam=?', 'nguoi_lam_ten=?'); p.push(ok.username, ok.ten); doi.push(`chuyển ${t.nguoi_lam_ten} → ${ok.ten}`);
      }
    }
    if (Array.isArray(b.checklist_moi)) for (const x of b.checklist_moi.map(s => String(s || '').trim().slice(0, 255)).filter(Boolean).slice(0, 30)) {
      await db('INSERT INTO oms_cv_check (cv_id, noi_dung, thu_tu) VALUES (?,?,999)', [t.id, x]); doi.push('thêm mục: ' + x);
    }
    if (Array.isArray(b.checklist_xoa) && b.checklist_xoa.length) {
      const ids = b.checklist_xoa.map(Number).filter(Boolean);
      if (ids.length) { await db(`DELETE FROM oms_cv_check WHERE cv_id=? AND id IN (${ids.map(() => '?').join(',')})`, [t.id, ...ids]); doi.push(`xoá ${ids.length} mục checklist`); }
    }
    if (set.length) { set.push('cap_nhat_at=?'); p.push(utcStr()); await db(`UPDATE oms_cv SET ${set.join(', ')} WHERE id=?`, [...p, t.id]); }
    if (doi.length) {
      await ghi(t.id, me, 'ls', 'Sửa: ' + doi.join(', '));
      const nguoiMoi = b.nguoi_lam && b.nguoi_lam !== t.nguoi_lam ? b.nguoi_lam : null;
      if (nguoiMoi) thongBao(nguoiMoi, { title: `📋 Việc mới: ${t.tieu_de}`, body: `${me.ho_ten || me.username} chuyển cho bạn`, bo: me.username,
        tg: { text: `📋 <b>Việc được chuyển cho bạn</b>\n${dongViec(await layViec(t.id))}`, buttons: [[{ text: '👍 Nhận việc', callback_data: `cv|nh|${t.id}` }, ...nutMo(t.id)]] } }).catch(() => {});
      else if (deXuatLai) {
        // Sửa đề xuất bị trả lại → tự gửi lại
        await thucHien(me, t.id, 'gui_duyet', {});
      } else if (me.username !== t.nguoi_lam) thongBao(t.nguoi_lam, { title: `✏️ Việc được sửa: ${t.tieu_de}`, body: doi.join(', '), bo: me.username }).catch(() => {});
    }
    res.json({ ok: true, doi });
  }));

  // ---- Ảnh đính kèm (Đặt SP test) ----
  // POST {anh: dataURL jpeg/png/webp ≤ 3 MB} — server.js bỏ qua express.json() chung cho đường này (giới hạn 100 KB)
  const ANH_MAX = 8;
  app.post('/oms/api/cv/viec/:id/anh', auth, jsonAnh, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me);
    const t = await layViec(Number(req.params.id));
    if (!t) return res.status(404).json({ error: 'Không có việc này' });
    const q = quyen(t, me, ctx);
    if (!(q.lam || q.duyet || q.quanLy)) return res.status(403).json({ error: 'Bạn không thêm ảnh được cho việc này' });
    const m = String((req.body || {}).anh || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return res.status(400).json({ error: 'Ảnh không hợp lệ (JPG / PNG / WEBP)' });
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 3 * 1024 * 1024) return res.status(400).json({ error: 'Ảnh quá 3 MB' });
    const [{ n }] = await db('SELECT COUNT(*) AS n FROM oms_cv_anh WHERE cv_id=?', [t.id]);
    if (Number(n) >= ANH_MAX) return res.status(400).json({ error: `Tối đa ${ANH_MAX} ảnh / việc` });
    const r = await db('INSERT INTO oms_cv_anh (cv_id, mime, du_lieu, username, at) VALUES (?,?,?,?,?)', [t.id, m[1], buf, me.username, utcStr()]);
    res.json({ ok: true, id: r.insertId });
  }));
  app.get('/oms/api/cv/anh/:id', auth, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me);
    const [a] = await db('SELECT a.id, a.cv_id, a.mime, a.du_lieu FROM oms_cv_anh a WHERE a.id=?', [Number(req.params.id)]);
    const t = a && await layViec(a.cv_id);
    if (!t || !quyen(t, me, ctx).xem) return res.status(404).json({ error: 'Không có ảnh' });
    res.set('Cache-Control', 'private, max-age=86400').type(a.mime).send(a.du_lieu);
  }));
  app.post('/oms/api/cv/anh/:id/xoa', auth, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me);
    const [a] = await db('SELECT id, cv_id FROM oms_cv_anh WHERE id=?', [Number(req.params.id)]);
    const t = a && await layViec(a.cv_id);
    if (!t) return res.status(404).json({ error: 'Không có ảnh' });
    const q = quyen(t, me, ctx);
    if (!(me.role === 'admin' || (q.lam && ['cho_duyet', 'tra_lai'].includes(t.trang_thai)))) return res.status(403).json({ error: 'Không xoá được ảnh này' });
    await db('DELETE FROM oms_cv_anh WHERE id=?', [a.id]);
    res.json({ ok: true });
  }));

  app.post('/oms/api/cv/viec/:id/act', auth, jsonParser, wrap(async (req, res) => {
    const b = req.body || {};
    const r = await thucHien(req.cvMe, Number(req.params.id), String(b.act || ''), {
      ly_do: b.ly_do, ket_qua: b.ket_qua, lien_ket: b.lien_ket, pa_chon: b.pa_chon === undefined || b.pa_chon === null ? undefined : Number(b.pa_chon) });
    if (r.err) return res.status(r.code || 400).json({ error: r.err });
    res.json({ ok: true, canh_bao: r.canhBao || '' });
  }));

  // Tiến độ + checklist (người làm hoặc người quản lý)
  app.post('/oms/api/cv/viec/:id/tien-do', auth, jsonParser, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me), b = req.body || {};
    const t = await layViec(Number(req.params.id));
    if (!t) return res.status(404).json({ error: 'Không có việc này' });
    const q = quyen(t, me, ctx);
    if (!q.lam && !q.quanLy) return res.status(403).json({ error: 'Bạn không cập nhật được việc này' });
    if (['xong', 'huy'].includes(t.trang_thai)) return res.status(400).json({ error: 'Việc đã kết thúc' });
    const doi = [];
    for (const x of Array.isArray(b.checklist) ? b.checklist : []) {
      const r = await db('UPDATE oms_cv_check SET xong=? WHERE id=? AND cv_id=? AND xong<>?', [x.xong ? 1 : 0, Number(x.id), t.id, x.xong ? 1 : 0]);
      if (r.affectedRows) { const [c] = await db('SELECT noi_dung FROM oms_cv_check WHERE id=?', [Number(x.id)]); doi.push((x.xong ? '☑ ' : '☐ ') + (c?.noi_dung || '')); }
    }
    let tienDo = b.tien_do === undefined ? null : Math.max(0, Math.min(100, Math.round(Number(b.tien_do) || 0)));
    if (tienDo === null && doi.length) {
      const [c] = await db('SELECT COUNT(*) AS n, SUM(xong) AS x FROM oms_cv_check WHERE cv_id=?', [t.id]);
      if (Number(c.n)) tienDo = Math.round(Number(c.x) * 100 / Number(c.n));
    }
    const set = ['cap_nhat_at=?'], p = [utcStr()];
    if (tienDo !== null && tienDo !== Number(t.tien_do)) { set.push('tien_do=?'); p.push(tienDo); doi.push(`tiến độ ${t.tien_do}% → ${tienDo}%`); }
    // Người làm cập nhật việc "Mới giao" → tự chuyển Đang làm
    if (q.lam && t.trang_thai === 'moi') { set.push("trang_thai='dang_lam'"); doi.push('Mới giao → Đang làm'); }
    await db(`UPDATE oms_cv SET ${set.join(', ')} WHERE id=?`, [...p, t.id]);
    const ghiChu = String(b.ghi_chu || '').trim();
    if (doi.length) await ghi(t.id, me, 'ls', 'Cập nhật: ' + doi.join(', '));
    if (ghiChu) await ghi(t.id, me, 'bl', ghiChu.slice(0, 5000));
    res.json({ ok: true });
  }));

  app.post('/oms/api/cv/viec/:id/bl', auth, jsonParser, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me);
    const t = await layViec(Number(req.params.id));
    if (!t) return res.status(404).json({ error: 'Không có việc này' });
    if (!quyen(t, me, ctx).xem) return res.status(403).json({ error: 'Bạn không xem được việc này' });
    const nd = String(req.body?.noi_dung || '').trim();
    if (!nd) return res.status(400).json({ error: 'Nhập nội dung' });
    await ghi(t.id, me, 'bl', nd);
    if (t.nguoi_lam === me.username) await db('UPDATE oms_cv SET cap_nhat_at=? WHERE id=?', [utcStr(), t.id]);
    const to = [t.nguoi_lam, t.nguoi_giao, t.trang_thai === 'cho_duyet' ? t.nguoi_duyet : ''].filter(Boolean);
    thongBao(to, { title: `💬 ${me.ho_ten || me.username}: ${t.tieu_de}`, body: nd.slice(0, 200), bo: me.username,
      tg: { text: `💬 <b>${esc(me.ho_ten || me.username)}</b> — #${t.id} ${esc(t.tieu_de)}\n${esc(nd.slice(0, 1000))}\n\n<i>Trả lời tin này để bình luận #CV${t.id}</i>`, buttons: [nutMo(t.id)] } }).catch(() => {});
    res.json({ ok: true });
  }));

  app.post('/oms/api/cv/viec/:id/xoa', auth, wrap(async (req, res) => {
    if (req.cvMe.role !== 'admin') return res.status(403).json({ error: 'Chỉ admin xoá việc' });
    const id = Number(req.params.id);
    await db('DELETE FROM oms_cv_check WHERE cv_id=?', [id]);
    await db('DELETE FROM oms_cv_bl WHERE cv_id=?', [id]);
    await db('DELETE FROM oms_cv_anh WHERE cv_id=?', [id]);
    await db('DELETE FROM oms_cv WHERE id=?', [id]);
    res.json({ ok: true });
  }));

  // ---- Việc lặp lại (admin + lead) ----
  app.get('/oms/api/cv/lap', auth, wrap(async (req, res) => {
    const me = req.cvMe;
    const rows = me.role === 'admin' ? await db('SELECT * FROM oms_cv_lap ORDER BY id DESC') : await db('SELECT * FROM oms_cv_lap WHERE nguoi_giao=? ORDER BY id DESC', [me.username]);
    res.json({ rows: rows.map(r => ({ ...r, nguoi_lam: parseJson(r.nguoi_lam, []), checklist: parseJson(r.checklist, []) })) });
  }));
  app.post('/oms/api/cv/lap', auth, jsonParser, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me), b = req.body || {};
    if (me.role !== 'admin' && !ctx.team.size) return res.status(403).json({ error: 'Chỉ admin / trưởng nhóm' });
    const tieuDe = String(b.tieu_de || '').trim().slice(0, 255);
    if (!tieuDe) return res.status(400).json({ error: 'Nhập tên việc' });
    const choPhep = new Set(giaoDuocCho(me, ctx).map(p => p.username));
    const ds = [...new Set((b.nguoi_lam || []).map(String))].filter(u => choPhep.has(u));
    if (!ds.length) return res.status(400).json({ error: 'Chọn người làm' });
    const kieu = ['ngay', 'tuan', 'thang'].includes(b.kieu) ? b.kieu : 'ngay';
    const thu = (Array.isArray(b.thu) ? b.thu : String(b.thu ?? '').split(',')).filter(x => x !== '' && x !== null).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6);
    if (kieu === 'tuan' && !thu.length) return res.status(400).json({ error: 'Chọn thứ trong tuần' });
    const gio = /^\d{2}:\d{2}$/.test(b.gio) ? b.gio : '08:00';
    const v = [tieuDe, String(b.mo_ta || '').slice(0, 20000), String(b.nhom || '').slice(0, 60), [1, 2, 3, 4].includes(Number(b.uu_tien)) ? Number(b.uu_tien) : 2,
      b.can_duyet ? 1 : 0, JSON.stringify(ds), kieu, [...new Set(thu)].join(','), Math.min(31, Math.max(1, Number(b.ngay_thang) || 1)), gio,
      Math.max(0, Math.min(24 * 30, Number(b.han_gio) || 0)),
      JSON.stringify((b.checklist || []).map(x => String(x).trim().slice(0, 255)).filter(Boolean).slice(0, 50)), b.bat === false ? 0 : 1];
    if (b.id) {
      const [l] = await db('SELECT nguoi_giao FROM oms_cv_lap WHERE id=?', [Number(b.id)]);
      if (!l || (me.role !== 'admin' && l.nguoi_giao !== me.username)) return res.status(403).json({ error: 'Không sửa được' });
      await db(`UPDATE oms_cv_lap SET tieu_de=?, mo_ta=?, nhom=?, uu_tien=?, can_duyet=?, nguoi_lam=?, kieu=?, thu=?, ngay_thang=?, gio=?, han_gio=?, checklist=?, bat=? WHERE id=?`, [...v, Number(b.id)]);
      return res.json({ ok: true, id: Number(b.id) });
    }
    // Tạo sau giờ chạy hôm nay thì bắt đầu từ mai (không tạo ngay khi vừa lưu)
    const chay = vnHm() >= gio ? vnDay() : '';
    const r = await db(`INSERT INTO oms_cv_lap (tieu_de, mo_ta, nhom, uu_tien, can_duyet, nguoi_lam, kieu, thu, ngay_thang, gio, han_gio, checklist, bat, nguoi_giao, nguoi_giao_ten, chay_ngay, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [...v, me.username, String(me.ho_ten || me.username).slice(0, 120), chay, utcStr()]);
    res.json({ ok: true, id: r.insertId });
  }));
  app.post('/oms/api/cv/lap/:id/xoa', auth, wrap(async (req, res) => {
    const me = req.cvMe;
    const r = me.role === 'admin' ? await db('DELETE FROM oms_cv_lap WHERE id=?', [Number(req.params.id)])
      : await db('DELETE FROM oms_cv_lap WHERE id=? AND nguoi_giao=?', [Number(req.params.id), me.username]);
    res.json({ ok: !!r.affectedRows });
  }));

  // ---- Báo cáo ----
  // Thống kê theo người trong tháng (admin: mọi người; lead: team + mình; khác: mình)
  app.get('/oms/api/cv/thong-ke', auth, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me);
    const thang = /^\d{4}-\d{2}$/.test(req.query.thang) ? req.query.thang : vnDay().slice(0, 7);
    const tu = vnDayStartUtc(thang + '-01');
    const [y, m] = thang.split('-').map(Number);
    const den = vnDayStartUtc(new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10));
    const pv = phamViSql(me, ctx);
    const rows = await db(`SELECT nguoi_lam, nguoi_lam_ten, trang_thai, han, created_at, gui_duyet_at, xong_at, so_tra_lai FROM oms_cv
      WHERE ${pv.sql} AND (created_at < ?) AND (trang_thai IN (${MO.map(() => '?').join(',')}) OR xong_at >= ? OR created_at >= ?)`, [...pv.params, den, ...MO, tu, tu]);
    let kq = thongKe(rows, tu, den);
    if (me.role !== 'admin') kq = kq.filter(p => p.username === me.username || ctx.team.has(p.username));
    res.json({ thang, rows: kq });
  }));
  app.get('/oms/api/cv/bao-ngay', auth, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me);
    if (me.role !== 'admin' && !ctx.team.size) return res.status(403).json({ error: 'Chỉ admin / trưởng nhóm' });
    const ngay = /^\d{4}-\d{2}-\d{2}$/.test(req.query.ngay) ? req.query.ngay : vnDay();
    if (me.role !== 'admin') {
      // Lead: tính tại chỗ cho team
      const ds = new Set([...ctx.team, me.username]);
      const rows = (await db(`SELECT * FROM oms_cv WHERE trang_thai IN (${MO.map(() => '?').join(',')}) OR (trang_thai='xong' AND xong_at >= ?)`, [...MO, vnDayStartUtc(addDays(ngay, -1))]))
        .filter(t => ds.has(t.nguoi_lam) && !laRieng(t));
      const d = duLieuBaoCao(rows, ngay);
      return res.json({ ngay, van_ban: vanBanBaoCao(d, 'Báo cáo công việc team'), ai: '', du_lieu: d });
    }
    const [r] = await db('SELECT * FROM oms_cv_bao WHERE ngay=?', [ngay]);
    const ds = await db('SELECT ngay FROM oms_cv_bao ORDER BY ngay DESC LIMIT 30');
    res.json({ ngay, ...(r ? { at: r.at, van_ban: r.van_ban, ai: r.ai, loi: r.loi, du_lieu: parseJson(r.du_lieu, null) } : {}), cac_ngay: ds.map(x => x.ngay) });
  }));
  app.post('/oms/api/cv/bao-ngay/chay', auth, jsonParser, wrap(async (req, res) => {
    if (req.cvMe.role !== 'admin') return res.status(403).json({ error: 'Chỉ admin' });
    const r = await baoCaoSang(vnDay(), { gui: !!req.body?.gui });
    res.json({ ok: true, ...r });
  }));

  // ---- AI: tách câu giao việc thành việc ----
  app.post('/oms/api/cv/ai/tach', auth, jsonParser, wrap(async (req, res) => {
    const me = req.cvMe, ctx = await ctxOf(me), c = await cfg();
    if (c.ai_bat !== '1' || !c.ai_key) return res.status(400).json({ error: 'Chưa bật AI (Cài đặt → AI)' });
    const text = String(req.body?.text || '').trim().slice(0, 3000);
    if (!text) return res.status(400).json({ error: 'Nhập nội dung' });
    const nguoi = giaoDuocCho(me, ctx);
    const now = new Date();
    const out = await goiAI(c, [{ role: 'system', content: HE_THONG }, { role: 'user', content:
      `Hôm nay là ${vnDay(now)} (${['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'][new Date(vnDay(now) + 'T00:00:00Z').getUTCDay()]}), bây giờ ${vnHm(now)} giờ Việt Nam. `
      + `Danh sách người có thể giao: ${nguoi.map(p => p.ten).join(', ')}.\n`
      + 'Tách câu giao việc sau thành danh sách việc. Trả về JSON duy nhất: {"viec":[{"tieu_de":"ngắn gọn","mo_ta":"chi tiết nếu có","nguoi_lam":["tên đúng như danh sách"],'
      + '"han":"YYYY-MM-DD HH:MM hoặc rỗng","uu_tien":1-4 (4 gấp),"checklist":["các bước nếu câu có nêu"],"can_duyet":true}]}. Không có người phù hợp thì để mảng rỗng.\n\nCâu giao việc: ' + text }],
    { json: true, maxTokens: 1500 });
    const ds = Array.isArray(out?.viec) ? out.viec : Array.isArray(out) ? out : [];
    if (!ds.length) return res.status(502).json({ error: 'AI không tách được việc nào — viết rõ hơn hoặc tạo tay' });
    res.json({ viec: ds.slice(0, 20).map(v => {
      const khop = (Array.isArray(v.nguoi_lam) ? v.nguoi_lam : [v.nguoi_lam]).map(n => ({ n, p: khopNguoi(n, nguoi) }));
      return { tieu_de: String(v.tieu_de || '').slice(0, 255), mo_ta: String(v.mo_ta || ''), han: /^\d{4}-\d{2}-\d{2}/.test(v.han || '') ? String(v.han).slice(0, 16) : '',
        uu_tien: [1, 2, 3, 4].includes(Number(v.uu_tien)) ? Number(v.uu_tien) : 2, checklist: Array.isArray(v.checklist) ? v.checklist.map(String) : [],
        can_duyet: v.can_duyet !== false, nguoi_lam: khop.filter(x => x.p).map(x => x.p.username), khong_khop: khop.filter(x => !x.p && x.n).map(x => String(x.n)) };
    }) });
  }));

  // ---- Cài đặt (admin) ----
  app.get('/oms/api/cv/cau-hinh', auth, wrap(async (req, res) => {
    if (req.cvMe.role !== 'admin') return res.status(403).json({ error: 'Chỉ admin' });
    const c = await cfg(), nguoi = await nguoiAll(), tm = await teams(nguoi);
    const tay = await db('SELECT lead, member FROM oms_cv_team');
    const { ai_key, ...rest } = c;
    const nm = await nhomMkt('mkt'), np = await nhomMkt('ptsp');
    const nOut = n => n.id ? { ten: n.ten, id: n.id, lech: !!(n.bot && n.bot !== BOT) } : null;
    res.json({ ...rest, nhom_mkt: nOut(nm), nhom_ptsp: nOut(np), co_key: !!ai_key, key_env: !!(process.env.MUSE_AI_KEY || process.env.CV_AI_KEY),
      teams: Object.entries(tm).map(([lead, s]) => ({ lead, members: [...s], tay: tay.filter(r => r.lead === lead).map(r => r.member) })) });
  }));
  app.post('/oms/api/cv/cau-hinh', auth, jsonParser, wrap(async (req, res) => {
    if (req.cvMe.role !== 'admin') return res.status(403).json({ error: 'Chỉ admin' });
    const b = req.body || {};
    for (const k of ['ai_bat', 'ai_kiem', 'bao_bat', 'nhac_bat']) if (b[k] !== undefined) await setCfg(k, b[k] ? '1' : '0');
    for (const k of ['bao_gio', 'nhac_gio']) if (/^\d{2}:\d{2}$/.test(b[k] || '')) await setCfg(k, b[k]);
    for (const k of ['treo_gio', 'nhac_truoc_gio']) if (b[k] !== undefined && Number(b[k]) > 0) await setCfg(k, Math.round(Number(b[k])));
    if (b.ai_base !== undefined) await setCfg('ai_base', String(b.ai_base).trim() || AI_MAC_DINH.base);
    if (b.ai_model !== undefined) await setCfg('ai_model', String(b.ai_model).trim() || AI_MAC_DINH.model);
    if (b.ai_key !== undefined && b.ai_key !== '') await setCfg('ai_key', String(b.ai_key).trim());
    if (b.xoa_key) await setCfg('ai_key', '');
    res.json({ ok: true });
  }));
  app.post('/oms/api/cv/ai/thu', auth, wrap(async (req, res) => {
    if (req.cvMe.role !== 'admin') return res.status(403).json({ error: 'Chỉ admin' });
    const c = await cfg();
    try { res.json({ ok: true, tra_loi: await goiAI(c, [{ role: 'user', content: 'Trả lời đúng một câu: "Kết nối AI thành công".' }], { maxTokens: 50 }) }); }
    catch (e) { res.json({ ok: false, error: e.message }); }
  }));
  // Team thủ công: { lead, members[] } (members rỗng = xoá team)
  app.post('/oms/api/cv/team', auth, jsonParser, wrap(async (req, res) => {
    if (req.cvMe.role !== 'admin') return res.status(403).json({ error: 'Chỉ admin' });
    const lead = String(req.body?.lead || '');
    if (!lead) return res.status(400).json({ error: 'Chọn trưởng nhóm' });
    await db('DELETE FROM oms_cv_team WHERE lead=?', [lead]);
    for (const m of [...new Set((req.body?.members || []).map(String))].filter(m => m && m !== lead)) await db('INSERT IGNORE INTO oms_cv_team (lead, member) VALUES (?,?)', [lead, m]);
    res.json({ ok: true });
  }));

  // ---- Telegram ----
  app.post('/oms/api/cv/tg/link', auth, wrap(async (req, res) => {
    const t = tgApi(), bot = await tenBot();
    if (!t) return res.json({ ok: false, error: 'Bot Telegram chưa bật trên máy chủ (TELEGRAM_CV_BOT_TOKEN hoặc TELEGRAM_ADS_ALERT_BOT_TOKEN).' });
    if (!bot) return res.json({ ok: false, error: 'Chưa đọc được tên bot từ Telegram — thử lại sau ít phút.' });
    const ma = 'cv' + crypto.randomBytes(12).toString('hex');
    await db('INSERT INTO oms_cv_tg_ma (ma, username, het) VALUES (?,?,?)', [ma, req.cvMe.username, utcStr(Date.now() + 15 * 60e3)]);
    res.json({ ok: true, url: `https://t.me/${bot}?start=${ma}` });
  }));
  app.post('/oms/api/cv/tg/huy', auth, wrap(async (req, res) => {
    await db('DELETE FROM oms_cv_tg WHERE username=?', [req.cvMe.username]);
    res.json({ ok: true });
  }));
  app.post('/oms/api/cv/tg/thu', auth, wrap(async (req, res) => {
    const chat = await chatOf(req.cvMe.username);
    if (!chat) return res.json({ ok: false, error: 'Chưa kết nối Telegram' });
    const r = await tgApi().say(chat, '🔔 Thử thông báo Công Việc: Telegram đã nhận được.');
    res.json({ ok: !!r?.ok, error: r?.ok ? '' : r?.description });
  }));

  // Tài khoản từ username (cho nút Telegram, không có phiên)
  async function meTuUsername(username) {
    const p = (await nguoiAll()).find(x => x.username === username);
    return p ? { username: p.username, ho_ten: p.ten, role: p.role } : null;
  }
  async function usernameTuTg(tgId) {
    await ensure();
    const [r] = await db('SELECT username FROM oms_cv_tg WHERE tg_id=?', [String(tgId)]);
    if (r) return r.username;
    const t = tgApi();
    return t?.loginOfTg ? t.loginOfTg(tgId) : null;
  }
  // /start cv… (ads-alert.js chuyển sang). Trả câu trả lời.
  // Cho module khác (giao-viec.js) gửi thông báo tới username / '@admin' (đẩy OMS + Telegram)
  global.__cvThongBao = (to, msg) => thongBao(to, msg);
  // Dùng chung AI (cài ở Công Việc → Cài đặt → AI) cho trang AI Ads (ads-ai.js). Cần bật AI + có key.
  global.__aiGoi = async (messages, opts) => {
    const c = await cfg();
    if (c.ai_bat !== '1' || !c.ai_key) throw new Error('Chưa bật AI: Công Việc → Cài đặt → AI (bật + nhập API key)');
    return goiAI(c, messages, opts);
  };
  global.__aiInfo = async () => { const c = await cfg(); return { bat: c.ai_bat === '1' && !!c.ai_key, model: c.ai_model, base: c.ai_base }; };
  global.__cvTgStart = async (ma, msg, bot = 'ads') => {
    await ensure();
    const [r] = await db('SELECT username, het FROM oms_cv_tg_ma WHERE ma=?', [ma]);
    if (!r || r.het < utcStr()) return 'Mã kết nối sai hoặc đã hết hạn. Mở trang Công Việc → Cài đặt → Kết nối Telegram lần nữa.';
    await db('DELETE FROM oms_cv_tg_ma WHERE ma=?', [ma]);
    const tgTen = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') || msg.from.username || '';
    await db('DELETE FROM oms_cv_tg WHERE tg_id=?', [String(msg.from.id)]);
    await db(`INSERT INTO oms_cv_tg (username, chat_id, tg_id, tg_ten, at, bot) VALUES (?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE chat_id=VALUES(chat_id), tg_id=VALUES(tg_id), tg_ten=VALUES(tg_ten), at=VALUES(at), bot=VALUES(bot)`,
      [r.username, String(msg.chat.id), String(msg.from.id), tgTen.slice(0, 120), utcStr(), bot]);
    return `✅ Đã kết nối Công Việc với tài khoản <b>${esc(r.username)}</b>. Bot sẽ báo việc mới, việc chờ duyệt, nhắc hạn ở đây.`;
  };
  // Nút cv|… (ads-alert.js chuyển sang)
  global.__cvTgCallback = async (cq, t) => {
    const [, act, idS, val] = String(cq.data).split('|');
    const id = Number(idS);
    const answer = text => t.tg('answerCallbackQuery', { callback_query_id: cq.id, text: String(text).slice(0, 190), show_alert: String(text).length > 60 });
    const username = await usernameTuTg(cq.from.id);
    const me = username && await meTuUsername(username);
    if (!me) return answer('Telegram này chưa kết nối tài khoản. Vào Công Việc → Cài đặt → Kết nối Telegram.');
    const chatId = cq.message?.chat?.id, msgId = cq.message?.message_id;
    if (act === 'tl') {
      // Hỏi lý do: trả lời (reply) tin này → __cvTgMessage
      await t.say(chatId, `↩ Gõ lý do trả lại việc <b>#CV${id}</b> (trả lời tin này):`, { reply_markup: { force_reply: true, selective: true } });
      return answer('Gõ lý do trả lại');
    }
    if (act === 'td') {
      const r = await db("UPDATE oms_cv_todo SET xong_at=? WHERE id=? AND username=? AND xong_at=''", [utcStr(), id, me.username]);
      if (chatId && msgId) await t.tg('editMessageReplyMarkup', { chat_id: chatId, message_id: msgId, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      return answer(r.affectedRows ? '✅ Đã đánh dấu đã làm' : 'Việc này đã xong hoặc đã xoá');
    }
    const map = { ok: 'duyet', pa: 'duyet', nh: 'nhan' };
    if (!map[act]) return answer('Nút không hợp lệ');
    const r = await thucHien(me, id, map[act], act === 'pa' ? { pa_chon: Number(val) } : {});
    if (r.err) return answer('❌ ' + r.err);
    if (chatId && msgId) await t.tg('editMessageReplyMarkup', { chat_id: chatId, message_id: msgId, reply_markup: { inline_keyboard: [nutMo(id)] } });
    await t.say(chatId, `${act === 'nh' ? '👍 Đã nhận việc' : r.t.loai === 'dat_hang' ? '✅ Đã đánh dấu đã đặt' : '✅ Đã duyệt'} #${id} ${esc(r.t.tieu_de)}` + (act === 'pa' ? ` (PA${Number(val) + 1})` : '')
      + (r.canhBao ? '\n\n' + esc(r.canhBao) : ''));
    return answer('Xong');
  };
  // Trả lời tin của bot: lý do trả lại / bình luận. Trả true nếu đã xử lý.
  global.__cvTgMessage = async (msg, t) => {
    const goc = String(msg.reply_to_message?.text || '');
    const m = goc.match(/#CV(\d+)/);
    if (!m) return false;
    const text = String(msg.text || '').trim();
    if (!text) return true;
    const username = await usernameTuTg(msg.from.id);
    const me = username && await meTuUsername(username);
    if (!me) { await t.say(msg.chat.id, 'Telegram này chưa kết nối tài khoản Công Việc.'); return true; }
    const id = Number(m[1]);
    if (/Gõ lý do trả lại/.test(goc)) {
      const r = await thucHien(me, id, 'tra_lai', { ly_do: text });
      await t.say(msg.chat.id, r.err ? '❌ ' + esc(r.err) : `↩ Đã trả lại #${id} ${esc(r.t.tieu_de)}` + (r.canhBao ? '\n\n' + esc(r.canhBao) : ''));
      return true;
    }
    const ctx = await ctxOf(me), v = await layViec(id);
    if (!v || !quyen(v, me, ctx).xem) { await t.say(msg.chat.id, '❌ Không xem được việc này'); return true; }
    await ghi(id, me, 'bl', text.slice(0, 5000));
    const to = [v.nguoi_lam, v.nguoi_giao, v.trang_thai === 'cho_duyet' ? v.nguoi_duyet : ''].filter(Boolean);
    thongBao(to, { title: `💬 ${me.ho_ten}: ${v.tieu_de}`, body: text.slice(0, 200), bo: me.username,
      tg: { text: `💬 <b>${esc(me.ho_ten)}</b> — #${v.id} ${esc(v.tieu_de)}\n${esc(text.slice(0, 1000))}\n\n<i>Trả lời tin này để bình luận #CV${v.id}</i>`, buttons: [nutMo(id)] } }).catch(() => {});
    await t.say(msg.chat.id, `💬 Đã ghi bình luận vào #${id}`);
    return true;
  };

  // ---- Thưởng marketing: tạo việc chờ duyệt (thuong-mkt.js gọi) + gửi nhóm Marketing khi duyệt ----
  // Nhóm: admin thêm bot Công Việc vào nhóm Marketing rồi gõ /nhommkt trong nhóm (cv_nhom_mkt = chat id)
  // nhomLoai: 'mkt' (mặc định) | 'ptsp' (thưởng PTSP → nhóm PTSP)
  // motLan: đã có việc thưởng cùng key chưa huỷ thì không tạo thêm (chúc mừng Top 1: công khai lương nhiều lần chỉ 1 việc)
  global.__cvThuongTao = async ({ tieu_de, ket_qua, nhom, key, lien_ket = [], nhomLoai = 'mkt', motLan = false }) => {
    const nl = nhomLoai === 'ptsp' ? 'ptsp' : 'mkt';
    await ensure();
    if (motLan && key) {
      const ex = await db(`SELECT id, trang_thai FROM oms_cv WHERE loai='thuong' AND trang_thai<>'huy' AND du_lieu LIKE ? ORDER BY id DESC LIMIT 1`,
        ['%"key":' + JSON.stringify(String(key)) + '%']);
      if (ex.length) return { id: ex[0].id, daCo: true, trang_thai: ex[0].trang_thai };
    }
    const now = utcStr();
    const r = await db(`INSERT INTO oms_cv (tieu_de, mo_ta, nhom, uu_tien, loai, trang_thai, nguoi_giao, nguoi_giao_ten, nguoi_lam, nguoi_lam_ten,
      nguoi_duyet, can_duyet, han, ket_qua, lien_ket, phuong_an, dot, created_at, cap_nhat_at, gui_duyet_at, du_lieu)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [String(tieu_de).slice(0, 255), '', nl === 'ptsp' ? 'Thưởng PTSP' : 'Thưởng Marketing', 3, 'thuong', 'cho_duyet', THUONG, 'Hệ thống thưởng', THUONG, 'Hệ thống thưởng',
        ADMIN, 1, '', String(ket_qua || '').slice(0, 20000), JSON.stringify(lien_ket.slice(0, 5)), '[]', '', now, now, now,
        JSON.stringify({ nhom: String(nhom || '').slice(0, 3000), key: String(key || ''), nhomLoai: nl })]);
    const id = r.insertId;
    await ghi(id, { username: '', ho_ten: 'Hệ thống thưởng' }, 'ls', 'Nhân viên đạt thưởng — chờ admin / kế toán duyệt');
    const t = await layViec(id);
    thongBao(await duyetThuongUsernames(), { title: t.tieu_de, body: 'Chờ duyệt thưởng',
      tg: { text: `💰 <b>Thưởng chờ duyệt</b>\n${dongViec(t)}\n\n${esc(String(ket_qua || '').slice(0, 1500))}`, buttons: nutDuyet(t) } })
      .catch(e => console.error('[CV] báo thưởng lỗi:', e.message));
    return { id };
  };
  // loai: 'mkt' (cv_nhom_mkt…) | 'ptsp' (cv_nhom_ptsp…)
  async function nhomMkt(loai = 'mkt') {
    const k = 'cv_nhom_' + (loai === 'ptsp' ? 'ptsp' : 'mkt');
    const rows = await db('SELECT config_key, config_value FROM oms_config WHERE config_key IN (?,?,?)', [k, k + '_ten', k + '_bot']);
    const m = Object.fromEntries(rows.map(r => [r.config_key, r.config_value || '']));
    return { id: m[k] || '', ten: m[k + '_ten'] || '', bot: m[k + '_bot'] || '' };
  }
  async function guiNhom(text, loai = 'mkt') {
    const L = NHOM_LOAI[loai === 'ptsp' ? 'ptsp' : 'mkt'];
    const n = await nhomMkt(loai), t = tgApi();
    if (!n.id) return { ok: false, error: `chưa cài nhóm ${L.ten} (thêm bot Công Việc vào nhóm, gõ ${L.lenh})` };
    if (n.bot && n.bot !== BOT) return { ok: false, error: `nhóm được cài bằng bot khác — gõ lại ${L.lenh} trong nhóm` };
    if (!t || !t.say) return { ok: false, error: 'bot Telegram chưa bật' };
    const r = await t.say(n.id, text);
    return r && r.ok ? { ok: true } : { ok: false, error: (r && r.description) || 'Telegram lỗi' };
  }
  async function guiNhomThuong(t) {
    const d = parseJson(t.du_lieu, {});
    if (!d.nhom) return { ok: false, error: 'việc không có nội dung gửi nhóm' };
    const g = await guiNhom(d.nhom, d.nhomLoai);
    await db('UPDATE oms_cv SET du_lieu=? WHERE id=?', [JSON.stringify({ ...d, gui_nhom: g.ok ? utcStr() : '', loi_nhom: g.ok ? '' : g.error }), t.id]);
    return g;
  }
  // /nhommkt trong nhóm Telegram (bot = 'cv' | 'ads'): người gõ phải là admin đã kết nối Công Việc
  global.__cvTgNhom = async (msg, t, bot = 'ads') => {
    await ensure();
    // Nhóm chỉ cài bằng bot đang gửi tin Công Việc. Lệnh tới nhầm bot (vd bot cảnh báo Ads khi Công Việc có bot riêng)
    // → nói rõ cần bot nào (trước đây im lặng, người dùng 15/12/2026 gõ /nhomptsp không thấy phản hồi)
    if (bot !== BOT) {
      const ten = await tenBot();
      const lenh = (String(msg.text || '').trim().split('@')[0] || '/nhommkt');
      return t.say(msg.chat.id, `⚠️ Bot này không gửi tin Công Việc. Thêm bot Công Việc${ten ? ' <b>@' + esc(ten) + '</b>' : ''} vào nhóm rồi gõ <code>${esc(lenh)}${ten ? '@' + esc(ten) : ''}</code>.`);
    }
    const username = await usernameTuTg(msg.from.id);
    const me = username && await meTuUsername(username);
    if (!me || me.role !== 'admin') return t.say(msg.chat.id, '❌ Chỉ admin đã kết nối Telegram ở trang Công Việc mới cài được nhóm này.');
    const ten = String(msg.chat.title || '').slice(0, 120);
    const loai = loaiNhomTuLenh(msg.text) || 'mkt', k = 'nhom_' + loai;
    await setCfg(k, String(msg.chat.id)); await setCfg(k + '_ten', ten); await setCfg(k + '_bot', BOT);
    return t.say(msg.chat.id, `✅ Đã cài nhóm <b>${esc(ten)}</b> làm nhóm ${NHOM_LOAI[loai].ten}: khi admin / kế toán duyệt thưởng ${loai === 'ptsp' ? 'Phát triển sản phẩm' : 'Marketing'}, bot Công Việc sẽ gửi tin chúc mừng vào đây.`);
  };
  app.post('/oms/api/cv/nhom-mkt', auth, jsonParser, wrap(async (req, res) => {
    if (req.cvMe.role !== 'admin') return res.status(403).json({ error: 'Chỉ admin' });
    const loai = req.body?.loai === 'ptsp' ? 'ptsp' : 'mkt';
    if (req.body?.xoa) { await setCfg('nhom_' + loai, ''); await setCfg('nhom_' + loai + '_ten', ''); return res.json({ ok: true }); }
    if (req.body?.thu) {
      const g = await guiNhom('🔔 Thử tin Công Việc: bot sẽ gửi tin chúc mừng thưởng vào nhóm này khi admin / kế toán duyệt.', loai);
      return res.json({ ok: g.ok, error: g.error || '' });
    }
    res.status(400).json({ error: 'Thiếu hành động' });
  }));

  console.log('[CV] Module Công Việc đã gắn: /oms/api/cv/*');
  // ---- Bot Telegram riêng của Công Việc (TELEGRAM_CV_BOT_TOKEN): webhook /oms/cv/tg/webhook (dưới /oms nên không qua
  // middleware đăng nhập dashboard; tự kiểm tra secret_token). Chỉ nhận chat riêng với bot, không nhận tin trong nhóm.
  if (cvBot) {
    app.post('/oms/cv/tg/webhook', jsonParser, (req, res) => {
      if (req.get('x-telegram-bot-api-secret-token') !== cvBot.secret) return res.sendStatus(403);
      res.sendStatus(200);
      const u = req.body || {};
      (async () => {
        const cq = u.callback_query;
        if (cq) {
          if (String(cq.data || '').startsWith('cv|')) return global.__cvTgCallback(cq, cvBot);
          return cvBot.tg('answerCallbackQuery', { callback_query_id: cq.id });
        }
        const msg = u.message;
        if (!msg || !msg.chat) return;
        if (msg.chat.type !== 'private') {
          if (loaiNhomTuLenh(msg.text)) return global.__cvTgNhom(msg, cvBot, 'cv');
          return;
        }
        const text = String(msg.text || '').trim();
        const st = text.match(/^\/start(?:\s+([A-Za-z0-9_-]{8,64}))?$/);
        if (st && st[1] && st[1].startsWith('cv')) return cvBot.say(msg.chat.id, await global.__cvTgStart(st[1], msg, 'cv'));
        if (msg.reply_to_message && await global.__cvTgMessage(msg, cvBot)) return;
        return cvBot.say(msg.chat.id, '📋 Đây là bot <b>Công Việc</b> (giao việc, duyệt, nhắc hạn). Để nhận thông báo: mở trang Công Việc → ⚙️ Cài đặt → <b>Kết nối Telegram</b>.\nMuốn bình luận vào một việc: trả lời (reply) tin báo của việc đó.');
      })().catch(e => console.error('[CV] bot Telegram lỗi:', e.message));
    });
    setTimeout(async () => {
      try {
        const g = await cvBot.tg('getMe', {});
        if (g.ok) cvBot.setTen(g.result.username);
        const w = await cvBot.tg('setWebhook', { url: PUBLIC_URL + '/oms/cv/tg/webhook', secret_token: cvBot.secret, allowed_updates: ['message', 'callback_query'] });
        console.log('[CV] bot Công Việc', g.ok ? '@' + g.result.username : '?', '— webhook', w.ok ? 'OK' : 'lỗi: ' + w.description);
      } catch (e) { console.error('[CV] bot Công Việc khởi động lỗi:', e.message); }
    }, 5e3);
  }

  return { tick, baoCaoSang };
}
