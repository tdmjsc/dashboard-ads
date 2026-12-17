// =====================================================================
//  KẾ TOÁN OMS — Xử lý hóa đơn đầu vào: kéo hoá đơn MUA VÀO từ cổng hoadondientu.gdt.gov.vn (oms-ke-toan-hddv.js)
//  Người dùng yêu cầu 17/12/2026, theo MISA Mua hàng → "Xử lý hóa đơn đầu vào" (MISA lấy qua meInvoice;
//  OMS gọi thẳng cổng hoá đơn điện tử của Tổng cục Thuế).
//  API cổng (đọc từ mã JS trang hoadondientu.gdt.gov.vn 17/12/2026; trước đây ở cổng :30000, nay dưới /api):
//    GET  /api/captcha                              → { key, content: <svg> }
//    POST /api/security-taxpayer/authenticate        { username, password, cvalue, ckey } → { token }
//    GET  /api/query|sco-query/invoices/purchase?sort=tdlap:desc&size=50[&state=…]&search=tdlap=ge=dd/MM/yyyyT00:00:00;tdlap=le=…;ttxly==5
//         → { datas, total, state }   (query: HĐ có mã / không mã CQT; sco-query: HĐ máy tính tiền)
//    GET  /api/query|sco-query/invoices/detail?nbmst&khhdon&shdon&khmshdon → hoá đơn + hdhhdvu (dòng hàng)
//  Đăng nhập cần mã captcha: NGƯỜI DÙNG tự gõ (OMS chỉ hiện ảnh captcha của cổng). Mật khẩu KHÔNG lưu;
//  chỉ lưu token (oms_config kt_hddv_tok_<cn>) tới khi hết hạn.
//  Hoá đơn kéo về lưu bảng oms_kt_hddv; "đã hạch toán" = có chứng từ mua chưa xoá cùng MST + số + ký hiệu HĐ.
//  CHƯA KIỂM CHỨNG với tài khoản thuế thật (tên trường theo các công cụ tra cứu phổ biến).
// =====================================================================
import { randomUUID } from 'node:crypto';
import { khopSp, spKey } from './oms-kho-hang.js';

const GDT = 'https://hoadondientu.gdt.gov.vn/api';
const s = (v, n) => String(v ?? '').trim().slice(0, n);
const ngayOk = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !isNaN(Date.parse(v + 'T00:00:00Z'));
const so = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const dmyGdt = d => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

// Ngày lập (giờ VN) từ tdlap: "2026-12-05T17:00:00Z" (UTC) hoặc "2026-12-06"
export function ngayGdt(v) {
  const t = String(v || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const d = new Date(t);
  return isNaN(d) ? '' : new Date(d.getTime() + 7 * 3600000).toISOString().slice(0, 10);
}
// Chia khoảng ngày theo tháng (cổng chỉ cho tra trong 1 tháng)
export function chiaThang(since, until) {
  const out = []; let a = since;
  while (a <= until) {
    const [y, m] = a.split('-').map(Number);
    const cuoi = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const b = cuoi < until ? cuoi : until;
    out.push([a, b]);
    a = new Date(Date.parse(b + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  }
  return out;
}
export const TTHAI = { 1: 'Hóa đơn mới', 2: 'Hóa đơn thay thế', 3: 'Hóa đơn điều chỉnh', 4: 'Đã bị thay thế', 5: 'Đã bị điều chỉnh', 6: 'Đã bị hủy' };
export const TTXLY = { 5: 'Đã cấp mã hóa đơn', 6: 'Cục Thuế đã nhận không mã', 8: 'Máy tính tiền đã cấp mã' };
// Các lượt tra mỗi tháng: [nguồn, ttxly]
export const LUOT = [['query', 5], ['query', 6], ['sco', 8]];

// 1 hoá đơn trong danh sách cổng → dòng bảng oms_kt_hddv
export function gonGdt(x, nguon) {
  const mau = s(x.khmshdon, 2), kh = s(x.khhdon, 10);
  return {
    nguon, ttxly: Number(x.ttxly) || 0, nbmst: s(x.nbmst, 20), nbten: s(x.nbten, 255), nbdchi: s(x.nbdchi, 255),
    khmshdon: mau, khhdon: kh, ky: (mau + kh).slice(0, 12), shdon: s(x.shdon, 20), ngay: ngayGdt(x.tdlap || x.nky || x.ntao),
    tgtcthue: Math.round(so(x.tgtcthue)), tgtthue: Math.round(so(x.tgtthue)), tong: Math.round(so(x.tgtttbso ?? x.tgtttbchu ?? 0)),
    tthai: Number(x.tthai) || 0, mhdon: s(x.mhdon, 60), thdon: s(x.thdon, 120), gdt_id: s(x.id, 60),
  };
}
// Thuế suất cổng → thuế dòng OMS ('' = KCT / không chịu thuế)
export function thueGdt(d) {
  const t = String(d.ltsuat ?? '').replace(/\s/g, '').toUpperCase();
  const m = t.match(/^(\d+(?:[.,]\d+)?)%$/);
  if (m) { const n = String(Math.round(Number(m[1].replace(',', '.')))); return ['0', '5', '8', '10'].includes(n) ? n : ''; }
  if (/^(KCT|KKKNT|KHAC)/.test(t)) return '';
  const p = Number(d.tsuat);
  if (isFinite(p) && d.tsuat !== null && d.tsuat !== undefined && d.tsuat !== '') { const n = String(Math.round(p <= 1 ? p * 100 : p)); return ['0', '5', '8', '10'].includes(n) ? n : ''; }
  return '';
}
// Dòng hàng từ chi tiết hoá đơn (hdhhdvu): tchat 1 hàng hoá/dịch vụ, 2 khuyến mại, 3 chiết khấu thương mại, 4 ghi chú
export function dongGdt(ct) {
  return (Array.isArray(ct?.hdhhdvu) ? ct.hdhhdvu : []).map(d => ({
    loai: Number(d.tchat) || 1, ma: s(d.mhhdvu, 60), ten: s(d.ten, 255), dvt: s(d.dvtinh, 30),
    sl: so(d.sluong), gia: so(d.dgia), tien: so(d.thtien), ck: so(d.stckhau), thue: thueGdt(d),
  }));
}

// Hoá đơn mua vào (+ dòng hàng) → body chứng từ mua hàng. Mọi dòng ghép được mã hàng → "nhập kho"; còn lại "không qua kho".
export function ctTuHddv(inv, dong, sps, map, khoId, ncc) {
  const spMa = Object.fromEntries(sps.filter(p => p.ma_sp).map(p => [String(p.ma_sp).trim().toUpperCase(), p]));
  const out = []; let ckTm = 0, chuaGhep = 0;
  for (const d of dong) {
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
    out.push({ product_id: sp ? Number(sp.id) : 0, ma_hang: sp?.ma_sp || d.ma || '', ten_hang: (km ? ten + ' (khuyến mại)' : ten).slice(0, 255), dvt: d.dvt,
      kho_id: sp ? khoId : 0, so_luong: sl || (sp ? 0 : 1), don_gia: sl ? Math.round(tien / sl) : Math.round(d.gia || tien), thanh_tien: tien,
      ck_tien: Math.min(tien, Math.max(0, Math.round(d.ck))), thue: km ? '' : d.thue });
  }
  if (ckTm) {
    const con = out.map(d => d.thanh_tien - d.ck_tien), tong = con.reduce((a, b) => a + b, 0);
    let du = Math.min(ckTm, tong);
    out.forEach((d, i) => { if (!tong) return; const v = i === out.length - 1 ? du : Math.min(du, Math.round(ckTm * con[i] / tong)); d.ck_tien += Math.min(v, d.thanh_tien - d.ck_tien); du -= v; });
  }
  if (!out.length) {
    out.push({ product_id: 0, ma_hang: '', ten_hang: `Hàng hóa, dịch vụ theo hóa đơn ${inv.shdon}`, dvt: '', kho_id: 0, so_luong: 1,
      don_gia: inv.tgtcthue || inv.tong, thanh_tien: inv.tgtcthue || inv.tong, ck_tien: 0, thue: '' });
    chuaGhep++;
  }
  const quaKho = !!khoId && out.every(d => d.product_id);
  if (!quaKho) out.forEach(d => { d.kho_id = 0; });
  const ten = inv.nbten || ncc?.ten || '';
  return {
    loai_ct: quaKho ? 'mua_kho' : 'mua_dv', nhom: 'mua', ngay_ht: inv.ngay, ngay_ct: inv.ngay,
    dt_ma: s(ncc?.ma, 50), dt_ten: ten.slice(0, 255), mst: inv.nbmst, dia_chi: (inv.nbdchi || ncc?.dia_chi || '').slice(0, 255),
    dien_giai: `Mua hàng của ${ten} theo hóa đơn số ${inv.shdon}`.slice(0, 500), tham_chieu: inv.mhdon ? 'Mã CQT ' + inv.mhdon : '',
    so_hd: inv.shdon, ky_hieu_hd: inv.ky, ngay_hd: inv.ngay, nhan_hd: 1, tt_tt: 'chua', pt_tt: 'tm',
    kho_id: quaKho ? khoId : 0, dong: out, chuaGhepSp: chuaGhep,
  };
}

// Phiếu chi tiền mặt / Ủy nhiệm chi "Chi mua ngoài có hóa đơn" từ hoá đơn đầu vào (như MISA: menu ▾ cạnh "Lập chứng từ mua hàng").
// Mỗi thuế suất 1 dòng hạch toán (số tiền chưa thuế) + 1 dòng "Kê khai hóa đơn và hạch toán thuế" đi theo (không gộp).
// Số tiền ở Hạch toán = chưa thuế, tiền thuế = theo hoá đơn (lệch làm tròn dồn vào dòng cuối).
export function ctChiTuHddv(inv, dong, ncc) {
  const ten = inv.nbten || ncc?.ten || '';
  const nhom = new Map(); // thuế suất → tiền chưa thuế
  const cong = (k, v) => nhom.set(k, (nhom.get(k) || 0) + v);
  for (const d of dong || []) {
    if (d.loai === 4) continue;
    const k = d.thue === '' || d.thue === undefined || d.thue === null ? 'KCT' : String(d.thue);
    if (d.loai === 3) { cong(k, -Math.abs(Math.round(d.tien || 0))); continue; }
    if (d.loai === 2) continue;
    cong(k, Math.round(d.tien || 0) - Math.max(0, Math.round(d.ck || 0)));
  }
  let ds = [...nhom].filter(([, v]) => v > 0);
  if (!ds.length) {
    const gt = Number(inv.tgtcthue) || Number(inv.tong) || 0, t = Number(inv.tgtthue) || 0;
    const p = gt && t ? [10, 8, 5].find(x => Math.abs(gt * x / 100 - t) <= Math.max(2, gt * 0.002)) : 0;
    ds = [[p ? String(p) : (t ? '10' : 'KCT'), gt]];
  }
  const ly_do = `Chi mua hàng của ${ten} theo hóa đơn số ${inv.shdon}`.slice(0, 500);
  const thue = ds.map(([pt, gt]) => ({ dien_giai: ('Thuế GTGT - ' + ly_do).slice(0, 500), co_hd: 1, pt_thue: pt,
    tien_thue: Number(pt) > 0 ? Math.round(gt * Number(pt) / 100) : 0, gia_tri: gt, ngay_hd: inv.ngay, so_hd: String(inv.shdon),
    ma_ncc: ncc?.ma || '', ten_ncc: ten.slice(0, 255), mst_ncc: inv.nbmst || '', tay: false }));
  const tongT = thue.reduce((a, x) => a + x.tien_thue, 0), lech = (Number(inv.tgtthue) || 0) - tongT;
  const cuoi = [...thue].reverse().find(x => Number(x.pt_thue) > 0);
  if (lech && cuoi && Math.abs(lech) <= Math.max(1000, thue.length * 10)) { cuoi.tien_thue += lech; cuoi.tay = true; }
  return {
    ct: { dt_ma: ncc?.ma || '', dt_ten: ten.slice(0, 255), dia_chi: (inv.nbdchi || ncc?.dia_chi || '').slice(0, 255), nguoi: ten.slice(0, 120), ly_do },
    dong: ds.map(([pt, gt]) => ({ dien_giai: ly_do, so_tien: gt, cp_khl: 0, khoan_muc: '' })), thue,
  };
}

export function mountKeToanHddv(app, { db, admin, jsonParser, ensure: ensureHang, nguoi, utcStr, cnOf, khoCuaCn, luuHd, kiemTraHd }) {
  // Lỗi có status (400 / 409 / 502) trả đúng mã (không dùng 401: trang Kế toán coi 401 là hết phiên OMS); canDangNhap = trang mở hộp đăng nhập cổng thuế
  const w = fn => async (req, res) => {
    try { await fn(req, res); }
    catch (e) { if (!e.status) console.error('[OMS KT hddv]', e); res.status(e.status || 500).json({ error: e.message, ...(e.canDangNhap ? { canDangNhap: true } : {}) }); }
  };
  let ready = null;
  const ensure = () => (ready ||= ensureNow().catch(e => { ready = null; throw e; }));
  async function ensureNow() {
    await ensureHang();
    await db(`CREATE TABLE IF NOT EXISTS oms_kt_hddv (
      id INT AUTO_INCREMENT PRIMARY KEY, chi_nhanh_id INT NOT NULL DEFAULT 1, nguon VARCHAR(5) NOT NULL DEFAULT 'query', ttxly INT NOT NULL DEFAULT 0,
      nbmst VARCHAR(20) NOT NULL DEFAULT '', nbten VARCHAR(255) NOT NULL DEFAULT '', nbdchi VARCHAR(255) NOT NULL DEFAULT '',
      khmshdon VARCHAR(2) NOT NULL DEFAULT '', khhdon VARCHAR(10) NOT NULL DEFAULT '', ky VARCHAR(12) NOT NULL DEFAULT '', shdon VARCHAR(20) NOT NULL DEFAULT '',
      ngay VARCHAR(10) NOT NULL DEFAULT '', tgtcthue BIGINT NOT NULL DEFAULT 0, tgtthue BIGINT NOT NULL DEFAULT 0, tong BIGINT NOT NULL DEFAULT 0,
      tthai INT NOT NULL DEFAULT 0, mhdon VARCHAR(60) NOT NULL DEFAULT '', thdon VARCHAR(120) NOT NULL DEFAULT '', gdt_id VARCHAR(60) NOT NULL DEFAULT '',
      ct MEDIUMTEXT NULL, ct_at VARCHAR(19) NULL, lay_at VARCHAR(19) NOT NULL DEFAULT '',
      UNIQUE KEY uq_hd (chi_nhanh_id, nbmst, ky, shdon), INDEX idx_ngay (chi_nhanh_id, ngay)
    ) CHARACTER SET utf8mb4`);
    // "Đánh dấu đã hạch toán" bằng tay (như MISA): người + giờ đánh dấu
    await db('ALTER TABLE oms_kt_hddv ADD COLUMN danh_dau VARCHAR(200) NULL').catch(e => { if (e.code !== 'ER_DUP_FIELDNAME') throw e; });
  }
  const loi = (msg, status = 400, x = {}) => Object.assign(new Error(msg), { status, ...x });
  const cfg = async k => (await db('SELECT config_value FROM oms_config WHERE config_key=?', [k]))[0]?.config_value ?? '';
  const setCfg = (k, v) => db('INSERT INTO oms_config (config_key, config_value) VALUES (?,?) ON DUPLICATE KEY UPDATE config_value=VALUES(config_value)', [k, v]);
  const H = { Accept: 'application/json, text/plain, */*', Origin: 'https://hoadondientu.gdt.gov.vn', Referer: 'https://hoadondientu.gdt.gov.vn/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' };
  // Cổng nằm sau tường lửa F5: /captcha đặt cookie phiên (f5avr…_session_, TS…, cookie máy chủ). Đăng nhập + tra cứu
  // phải gửi lại đúng cookie đó, không thì bị chặn "Hệ thống phát hiện hành vi không hợp lệ" (gặp thật 17/12/2026).
  // Giữ cookie trong DB (nhiều tiến trình Node: lấy captcha và đăng nhập có thể ở 2 tiến trình khác nhau).
  // Header như trang cổng tự gắn (interceptor axios, đọc 17/12/2026): request-id (uuid), Action (tên thao tác, encodeURIComponent), End-Point (đường dẫn trang).
  const hdr = (action = '', endPoint = '/', jar = null) => ({ ...H, 'request-id': randomUUID(), Action: encodeURIComponent(action), 'End-Point': endPoint,
    ...(jar && Object.keys(jar).length ? { Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } : {}) });
  function nhanCookie(jar, r) {
    let doi = false;
    for (const c of (typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [])) {
      const m = String(c).split(';')[0].match(/^\s*([^=]+)=(.*)$/);
      if (m && jar[m[1].trim()] !== m[2]) { jar[m[1].trim()] = m[2]; doi = true; }
    }
    return doi;
  }
  const TRANG_TC = '/tra-cuu/tra-cuu-hoa-don';

  const nghi = ms => new Promise(r => setTimeout(r, ms));
  // Token theo chi nhánh: { token, user, at, exp (ms) }
  async function phien(cn) {
    let p = null; try { p = JSON.parse(await cfg('kt_hddv_tok_' + cn) || 'null'); } catch { }
    if (!p?.token) return null;
    if (p.exp && p.exp < Date.now() + 60000) return null;
    return p;
  }
  function hanToken(token) {
    try { const j = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString()); return j.exp ? j.exp * 1000 : 0; } catch { return 0; }
  }
  async function goi(cn, path, action = '') {
    const p = await phien(cn);
    if (!p) throw loi('Chưa đăng nhập cổng hóa đơn điện tử (hoặc phiên đã hết hạn)', 409, { canDangNhap: true });
    let r;
    const jar = p.jar || {};
    // Cổng giới hạn tần suất (HTTP 429, gặp thật 17/12/2026): chờ rồi thử lại tối đa 3 lần
    for (let lan = 0; ; lan++) {
      try { r = await fetch(GDT + path, { headers: { ...hdr(action, TRANG_TC, jar), Authorization: 'Bearer ' + p.token, 'Accept-Language': 'vi' }, signal: AbortSignal.timeout(30000) }); }
      catch (e) { throw loi(`Không kết nối được cổng hóa đơn điện tử: ${e.cause?.code || e.message}`, 502); }
      if (r.status !== 429 || lan >= 3) break;
      await r.arrayBuffer().catch(() => {});
      await nghi([3000, 6000, 12000][lan]);
    }
    if (r.status === 429) throw loi('Cổng hóa đơn điện tử báo gọi quá nhiều lần (HTTP 429), đợi 1–2 phút rồi lấy lại', 502);
    if (nhanCookie(jar, r)) await setCfg('kt_hddv_tok_' + cn, JSON.stringify({ ...p, jar })).catch(() => {});
    const text = await r.text();
    let j = null; try { j = JSON.parse(text); } catch { }
    if (r.status === 401) { await setCfg('kt_hddv_tok_' + cn, ''); throw loi('Phiên cổng hóa đơn điện tử đã hết hạn, đăng nhập lại', 409, { canDangNhap: true }); }
    if (!r.ok) throw loi(`Cổng hóa đơn điện tử: ${j?.message || text.slice(0, 300) || 'HTTP ' + r.status} (HTTP ${r.status})`, 502);
    return j;
  }

  app.get('/oms/api/kt/hddv/phien', admin, w(async (req, res) => {
    await ensure();
    const cn = cnOf(req), p = await phien(cn);
    const [br] = await db('SELECT ma_so_thue FROM oms_branches WHERE id=?', [cn]);
    let bao = null; try { bao = JSON.parse(await cfg('kt_hddv_bao_' + cn) || 'null'); } catch { }
    res.json({ dang_nhap: !!p, user: p?.user || '', exp: p?.exp || 0, mst: br?.ma_so_thue || '', bao });
  }));
  app.get('/oms/api/kt/hddv/captcha', admin, w(async (req, res) => {
    let r;
    await ensure();
    const jar = {};
    // ĐỪNG mở trang chủ (HTML) bằng máy chủ: hệ thống IPS của cổng coi là tấn công ("HTTP DoS Attack with Invalid HTML Page Access")
    // và cách ly IP (trang "Network Security Quarantine", gặp 17/12/2026 sau khi thêm bước này).
    try { r = await fetch(GDT + '/captcha', { headers: hdr('', '/', jar), signal: AbortSignal.timeout(20000) }); }
    catch (e) { throw loi(`Không kết nối được cổng hóa đơn điện tử: ${e.cause?.code || e.message}`, 502); }
    nhanCookie(jar, r);
    const txt = await r.text().catch(() => '');
    if (/Network Security Quarantine/i.test(txt)) throw loi('Cổng hóa đơn điện tử đang tạm chặn (cách ly) địa chỉ IP của máy chủ OMS. Đợi một lúc rồi thử lại.', 502);
    let j = null; try { j = JSON.parse(txt); } catch { }
    if (!r.ok || !j?.key || !String(j.content || '').startsWith('<svg')) throw loi(`Cổng hóa đơn điện tử không trả mã captcha (HTTP ${r.status})`, 502);
    await setCfg('kt_hddv_cap_' + cnOf(req), JSON.stringify({ key: j.key, jar, at: Date.now() }));
    res.json({ key: j.key, svg: Buffer.from(String(j.content)).toString('base64') });
  }));
  // Đăng nhập: người dùng tự nhập tài khoản + mật khẩu + captcha. Mật khẩu chỉ chuyển tiếp, không lưu / ghi log.
  app.post('/oms/api/kt/hddv/dang-nhap', admin, jsonParser, w(async (req, res) => {
    await ensure();
    const cn = cnOf(req), b = req.body || {};
    const username = s(b.username, 30), password = String(b.password ?? ''), ckey = s(b.ckey, 200), cvalue = s(b.cvalue, 20);
    if (!username || !password || !ckey || !cvalue) throw loi('Nhập tài khoản, mật khẩu và mã xác nhận');
    let cap = null; try { cap = JSON.parse(await cfg('kt_hddv_cap_' + cn) || 'null'); } catch { }
    if (!cap || cap.key !== ckey) throw loi('Mã xác nhận đã cũ (có người vừa lấy mã khác), bấm ⟳ lấy mã mới');
    const jar = cap.jar || {};
    let r;
    try {
      r = await fetch(GDT + '/security-taxpayer/authenticate', { method: 'POST', headers: { ...hdr('', '/', jar), 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, cvalue, ckey }), signal: AbortSignal.timeout(30000) });
    } catch (e) { throw loi(`Không kết nối được cổng hóa đơn điện tử: ${e.cause?.code || e.message}`, 502); }
    nhanCookie(jar, r);
    const j = await r.json().catch(() => null);
    if (!r.ok || !j?.token) throw loi(`Đăng nhập không được: ${j?.message || 'HTTP ' + r.status}`, 400);
    await setCfg('kt_hddv_cap_' + cn, '');
    const exp = hanToken(j.token) || Date.now() + 8 * 3600000;
    await setCfg('kt_hddv_tok_' + cn, JSON.stringify({ token: j.token, user: username, at: utcStr(), exp, by: nguoi(req), jar }));
    res.json({ ok: true, user: username, exp });
  }));
  app.post('/oms/api/kt/hddv/dang-xuat', admin, jsonParser, w(async (req, res) => {
    await ensure(); await setCfg('kt_hddv_tok_' + cnOf(req), ''); res.json({ ok: true });
  }));

  // Kéo danh sách hoá đơn mua vào trong khoảng ngày (mỗi tháng × 3 lượt, mỗi trang 50, tối đa 40 trang / lượt) → lưu bảng
  app.post('/oms/api/kt/hddv/lay', admin, jsonParser, w(async (req, res) => {
    await ensure();
    const cn = cnOf(req), since = String(req.body?.since || ''), until = String(req.body?.until || '');
    if (!ngayOk(since) || !ngayOk(until) || since > until) throw loi('Khoảng ngày không hợp lệ');
    if (Date.parse(until) - Date.parse(since) > 366 * 86400000) throw loi('Lấy tối đa 12 tháng mỗi lần');
    const items = [], canhBao = [];
    for (const [a, b] of chiaThang(since, until)) {
      for (const [nguon, ttxly] of LUOT) {
        let state = '';
        for (let trang = 0; trang < 40; trang++) {
          const search = `tdlap=ge=${dmyGdt(a)}T00:00:00;tdlap=le=${dmyGdt(b)}T23:59:59;ttxly==${ttxly}`;
          const path = `/${nguon === 'sco' ? 'sco-query' : 'query'}/invoices/purchase?sort=tdlap:desc&size=50${state ? '&state=' + encodeURIComponent(state) : ''}&search=${encodeURIComponent(search)}`;
          let j;
          try { j = await goi(cn, path, nguon === 'sco' ? 'Tìm kiếm (hóa đơn máy tính tiền mua vào)' : 'Tìm kiếm (hóa đơn mua vào)'); }
          catch (e) { if (e.canDangNhap) throw e; canhBao.push(`${a.slice(0, 7)} ${TTXLY[ttxly]}: ${e.message}`); await nghi(1500); break; }
          const ds = Array.isArray(j?.datas) ? j.datas : [];
          items.push(...ds.map(x => gonGdt(x, nguon)));
          state = j?.state || '';
          await nghi(1200);
          if (!state || ds.length < 50) break;
        }
      }
    }
    const now = utcStr();
    let moi = 0;
    for (const x of items.filter(x => x.nbmst && x.shdon && x.ngay)) {
      const r = await db(`INSERT INTO oms_kt_hddv (chi_nhanh_id, nguon, ttxly, nbmst, nbten, nbdchi, khmshdon, khhdon, ky, shdon, ngay, tgtcthue, tgtthue, tong, tthai, mhdon, thdon, gdt_id, lay_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE nguon=VALUES(nguon), ttxly=VALUES(ttxly), nbten=VALUES(nbten), nbdchi=VALUES(nbdchi), ngay=VALUES(ngay),
        tgtcthue=VALUES(tgtcthue), tgtthue=VALUES(tgtthue), tong=VALUES(tong), tthai=VALUES(tthai), mhdon=VALUES(mhdon), thdon=VALUES(thdon), gdt_id=VALUES(gdt_id), lay_at=VALUES(lay_at)`,
      [cn, x.nguon, x.ttxly, x.nbmst, x.nbten, x.nbdchi, x.khmshdon, x.khhdon, x.ky, x.shdon, x.ngay, x.tgtcthue, x.tgtthue, x.tong, x.tthai, x.mhdon, x.thdon, x.gdt_id, now]);
      if (r.affectedRows === 1) moi++;
    }
    const bao = { at: now, since, until, tong: items.length, moi, canhBao, by: nguoi(req) };
    await setCfg('kt_hddv_bao_' + cn, JSON.stringify(bao));
    res.json(bao);
  }));

  // Đã hạch toán: chứng từ mua chưa xoá cùng MST + số HĐ + ký hiệu (đủ 7 ký tự hoặc bỏ ký tự mẫu số)
  async function ganHt(cn, rows) {
    if (!rows.length) return rows;
    const sos = [...new Set(rows.map(x => x.shdon))];
    const ht = await db(`SELECT id, so_ct, so_hd, ky_hieu_hd, mst FROM oms_kt_hd WHERE chi_nhanh_id=? AND del_key=0 AND nhom='mua' AND so_hd IN (?)`, [cn, sos]);
    const k = (mst, ky, so) => `${String(mst).trim()}|${String(ky).trim().toUpperCase()}|${String(so).replace(/^0+/, '')}`;
    const m = {};
    for (const h of ht) { m[k(h.mst, h.ky_hieu_hd, h.so_hd)] ||= h; m[k(h.mst, '', h.so_hd)] ||= h; }
    // Phiếu chi / ủy nhiệm chi có dòng kê khai hoá đơn cùng số HĐ + MST người bán (lập từ "Lập phiếu chi" / "Lập ủy nhiệm chi")
    const chi = await db(`SELECT c.id, c.so_ct, t.so_hd, t.mst_ncc FROM oms_kt_ct_thue t JOIN oms_kt_ct c ON c.id=t.ct_id
      WHERE c.chi_nhanh_id=? AND c.del_key=0 AND t.co_hd=1 AND t.so_hd IN (?)`, [cn, sos.map(String)]).catch(() => []);
    const mc = {};
    for (const h of chi) mc[k(h.mst_ncc, '', h.so_hd)] ||= h;
    return rows.map(x => {
      const h = m[k(x.nbmst, x.ky, x.shdon)] || m[k(x.nbmst, x.khhdon, x.shdon)] || m[k(x.nbmst, '', x.shdon)];
      const c = !h && mc[k(x.nbmst, '', x.shdon)];
      return { ...x, ht: h ? { id: Number(h.id), so_ct: h.so_ct } : c ? { id: Number(c.id), so_ct: c.so_ct, tien: 1 } : x.danh_dau ? { id: 0, so_ct: '', tay: x.danh_dau } : null };
    });
  }
  const COT = 'id, nguon, ttxly, nbmst, nbten, nbdchi, khmshdon, khhdon, ky, shdon, ngay, tgtcthue, tgtthue, tong, tthai, mhdon, thdon, danh_dau, (ct IS NOT NULL) AS co_ct';
  const soHoa = x => ({ ...x, id: Number(x.id), tgtcthue: Number(x.tgtcthue), tgtthue: Number(x.tgtthue), tong: Number(x.tong), co_ct: !!Number(x.co_ct) });
  app.get('/oms/api/kt/hddv', admin, w(async (req, res) => {
    await ensure();
    const cn = cnOf(req), since = String(req.query.since || ''), until = String(req.query.until || '');
    if (!ngayOk(since) || !ngayOk(until)) throw loi('Khoảng ngày không hợp lệ');
    const rows = await ganHt(cn, (await db(`SELECT ${COT} FROM oms_kt_hddv WHERE chi_nhanh_id=? AND ngay BETWEEN ? AND ? ORDER BY ngay DESC, id DESC LIMIT 5000`, [cn, since, until])).map(soHoa));
    res.json({ items: rows });
  }));

  // Chi tiết (dòng hàng): đọc cổng 1 lần rồi lưu
  async function chiTiet(cn, id) {
    const [x] = await db(`SELECT ${COT}, ct FROM oms_kt_hddv WHERE id=? AND chi_nhanh_id=?`, [id, cn]);
    if (!x) throw loi('Không tìm thấy hóa đơn', 404);
    let ct = null; try { ct = x.ct ? JSON.parse(x.ct) : null; } catch { }
    if (!ct) {
      const q = `?nbmst=${encodeURIComponent(x.nbmst)}&khhdon=${encodeURIComponent(x.khhdon)}&shdon=${encodeURIComponent(x.shdon)}&khmshdon=${encodeURIComponent(x.khmshdon)}`;
      ct = await goi(cn, `/${x.nguon === 'sco' ? 'sco-query' : 'query'}/invoices/detail${q}`, x.nguon === 'sco' ? 'Xem hóa đơn (hóa đơn máy tính tiền mua vào)' : 'Xem hóa đơn (hóa đơn mua vào)');
      if (!ct || typeof ct !== 'object') throw loi('Cổng hóa đơn điện tử không trả chi tiết hóa đơn', 502);
      await db('UPDATE oms_kt_hddv SET ct=?, ct_at=? WHERE id=?', [JSON.stringify(ct).slice(0, 4e6), utcStr(), x.id]);
    }
    delete x.ct;
    const inv = soHoa(x);
    return { inv, dong: dongGdt(ct), ct };
  }
  app.get('/oms/api/kt/hddv/:id(\\d+)', admin, w(async (req, res) => {
    await ensure();
    const cn = cnOf(req), r = await chiTiet(cn, Number(req.params.id));
    const [inv] = await ganHt(cn, [r.inv]);
    res.json({ inv, dong: r.dong, ttoan: s(r.ct?.thtttoan, 60), nmten: s(r.ct?.nmten, 255), nmmst: s(r.ct?.nmmst, 20) });
  }));

  async function boGhep(cn) {
    const [sps, mapRows, khos] = await Promise.all([db('SELECT id, ma_sp, ten_sp FROM oms_products'),
      db('SELECT khoa, product_id, he_so FROM oms_ton_sp_map').catch(() => []), khoCuaCn(cn)]);
    const map = Object.fromEntries(mapRows.map(r => [r.khoa, { product_id: Number(r.product_id), he_so: Number(r.he_so) || 1 }]));
    const khoActive = khos.filter(k => Number(k.active) !== 0);
    const khoId = khoActive.length === 1 ? Number(khoActive[0].id) : (khos.length === 1 ? Number(khos[0].id) : 0);
    return async (inv, dong) => {
      const [ncc] = await db("SELECT ma, ten, dia_chi FROM oms_kt_dt WHERE mst=? AND mst<>'' AND active=1 ORDER BY loai='ncc' DESC, id LIMIT 1", [inv.nbmst]).catch(() => []);
      return ctTuHddv(inv, dong, sps, map, khoId, ncc);
    };
  }
  app.post('/oms/api/kt/hddv/body', admin, jsonParser, w(async (req, res) => {
    await ensure();
    const cn = cnOf(req), r = await chiTiet(cn, Number(req.body?.id) || 0);
    const [inv] = await ganHt(cn, [r.inv]);
    if (inv.ht) return res.json({ da: inv.ht });
    const b = await (await boGhep(cn))(r.inv, r.dong);
    if (req.body?.kieu === 'gg') {
      // Chứng từ giảm giá hàng mua (hoá đơn điều chỉnh giảm của người bán): không qua kho, kế toán chọn chứng từ mua gốc trong form
      const ten = b.dt_ten;
      return res.json({ hd: { ...b, id: 0, so_ct: '', so_kho: '', loai_ct: 'gg_mua', nhom: 'tra_mua', kho_id: 0, nhan_hd: 0, tt_tt: 'chua', hd_lq_id: 0,
        dien_giai: `Giảm giá hàng mua của ${ten} theo hóa đơn số ${r.inv.shdon}`.slice(0, 500) }, dong: b.dong.map(d => ({ ...d, kho_id: 0 })) });
    }
    res.json({ hd: { ...b, id: 0, so_ct: '', so_kho: '' }, dong: b.dong });
  }));
  app.post('/oms/api/kt/hddv/chi', admin, jsonParser, w(async (req, res) => {
    await ensure();
    const cn = cnOf(req), r = await chiTiet(cn, Number(req.body?.id) || 0);
    const [inv] = await ganHt(cn, [r.inv]);
    if (inv.ht && !inv.ht.tay) return res.json({ da: inv.ht });
    const [ncc] = await db("SELECT ma, ten, dia_chi FROM oms_kt_dt WHERE mst=? AND mst<>'' AND active=1 ORDER BY loai='ncc' DESC, id LIMIT 1", [r.inv.nbmst]).catch(() => []);
    res.json(ctChiTuHddv(r.inv, r.dong, ncc));
  }));
  app.post('/oms/api/kt/hddv/danh-dau', admin, jsonParser, w(async (req, res) => {
    await ensure();
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Boolean).slice(0, 500);
    if (!ids.length) throw loi('Chưa chọn hóa đơn');
    const bo = !!req.body?.bo;
    const r = await db('UPDATE oms_kt_hddv SET danh_dau=? WHERE chi_nhanh_id=? AND id IN (?)', [bo ? null : `${nguoi(req)} · ${utcStr()}`.slice(0, 200), cnOf(req), ids]);
    res.json({ ok: true, n: r.affectedRows });
  }));
  app.post('/oms/api/kt/hddv/lap', admin, jsonParser, w(async (req, res) => {
    await ensure();
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Boolean);
    if (!ids.length || ids.length > 100) throw loi('Chọn từ 1 đến 100 hóa đơn');
    const cn = cnOf(req), ghep = await boGhep(cn);
    const out = { lap: 0, trung: 0, chuaGhepSp: 0, loi: [], ht: {} };
    for (const id of ids) {
      let r;
      try { r = await chiTiet(cn, id); } catch (e) { if (e.canDangNhap) { out.loi.push(e.message); out.canDangNhap = true; break; } out.loi.push(`HĐ #${id}: ${e.message}`); continue; }
      const [inv] = await ganHt(cn, [r.inv]);
      if (inv.ht) { out.trung++; out.ht[id] = inv.ht; continue; }
      const b = await ghep(r.inv, r.dong);
      try {
        const x = await luuHd({ cn, id: 0, c: kiemTraHd(b), req, who: nguoi(req) });
        out.lap++; if (b.chuaGhepSp) out.chuaGhepSp++; out.ht[id] = { id: x.id, so_ct: x.so_ct };
      } catch (e) { out.loi.push(`HĐ ${inv.ky} số ${inv.shdon}: ${e.message}`); }
      await nghi(200);
    }
    res.json(out);
  }));
}
