// =====================================================================
//  TỰ TRỪ TỒN KHO OMS THEO ĐƠN GỬI ĐI — oms-ton-tu-dong.js
//  Người dùng yêu cầu 7/12/2026: kho dùng chung cho đơn gửi trên OMS lẫn trên Sandbox, kiểm kê xong thì đơn gửi đi
//  ở cả hai nơi đều phải trừ tồn OMS (oms_ton, oms-kho-hang.js).
//
//  Cách làm: ĐỐI CHIẾU THEO TRẠNG THÁI (không móc vào từng chỗ đăng / huỷ đăng): mỗi lượt tính "đơn này lẽ ra đang trừ
//  bao nhiêu" (mong muốn) rồi so với tổng đã ghi trong oms_ton_log của đơn đó (thực tế), lệch thì ghi phần chênh.
//  → đăng / huỷ đăng / đổi kho / sửa SP từ chỗ nào cũng tự khớp, chạy lại bao nhiêu lần cũng không trừ 2 lần.
//
//  • Đơn OMS: trừ khi trang_thai Đang ship / Ship thành công / Hoàn thành công và có dang_vc_at (đăng GHTK / VTP / giao
//    thủ công). Huỷ đăng (dang_vc_at = NULL, về Đã chốt) → cộng lại. Log loai 'xuat_don' (trừ) / 'huy_dang' (cộng), ref_id = id đơn.
//    Hàng hoàn vẫn cộng qua quét nhận hoàn (loai 'hoan', oms-kho-hang.js) như cũ.
//  • Đơn Sandbox: đọc trang Kho → Thủ kho tác nghiệp của Sandbox (phiên web máy chủ, global.__sandboxAuth):
//      orderlogistic/api/ThuKhoTacNghiep/TimTheoDieuKien { kieuNgay: 'NgayDangDon', tuNgay, denNgay, pageInfo, sorts }
//      → data.listThuKhoTacNghiep[] (maDon, ngayDangDon, khachHangSoDienThoai, khoTen, isDaNhanDonHoan…)
//    (lấy từ mã JS trang Sandbox 7/12/2026; 'NgayDangDon' là id "Ngày đăng đơn" trong danh sách kiểu ngày của Sandbox.)
//    Dòng hàng từng đơn: DonHangLogistic/GetChiTietDonByMa (linesOf, ten-hoa-don.js, đã đối chiếu với đơn thật, cả combo),
//    lưu ở oms_sb_don. Đơn đã đăng → trừ (loai 'xuat_sb'); không còn trong danh sách 2 lượt liền (huỷ đăng) → cộng lại
//    ('huy_sb'); Sandbox báo đã nhận hàng hoàn → cộng lại ('hoan_sb'). ref_ma = mã đơn Sandbox.
//    Đơn Sandbox có cùng SĐT với đơn OMS đã trừ (đăng cách nhau ≤ 3 ngày) → không trừ (đơn HKD TD về cả 2 nơi).
//  • Chỉ trừ đơn đăng SAU lần kiểm kê / nhập hàng đầu tiên của SP đó ở kho đó (đơn trước đó đã nằm trong số đếm).
//  • SP: đơn OMS theo tên SP (khopSp), đơn Sandbox theo mã SP rồi tên; không khớp thì admin ghép tay (oms_ton_sp_map,
//    có hệ số: "Combo 2 hộp" = 2 × SP). Kho: đơn OMS theo kho của đơn (không kho → kho duy nhất của chi nhánh);
//    đơn Sandbox theo bảng ghép tên kho Sandbox → kho OMS (oms_config.sb_kho_map).
//  Chưa kiểm chứng với Sandbox thật: tên trường dòng danh sách (maDon, ngayDangDon, khoTen, isDaNhanDonHoan…).
//  Xem / chạy ngay: trang /oms-kho-hang.html tab "Tự trừ tồn", API /oms/api/kho-hang/tu-dong*.
// =====================================================================
import { khopSp, spKey } from './oms-kho-hang.js';
import { linesOf } from './ten-hoa-don.js';

const SB = 'https://api.sandbox.com.vn/orderlogistic/api/';
export const TT_DA_GUI = ['Đang ship', 'Ship thành công', 'Hoàn thành công'];
const OMS_EVERY_MS = 2 * 60 * 1000;
const SB_EVERY_MS = 10 * 60 * 1000;
const SB_CUA_SO_NGAY = 3;        // mỗi lượt đọc đơn Sandbox đăng trong 3 ngày gần nhất (đơn mới + phát hiện huỷ đăng)
const SB_QUET_LUI_NGAY = 30;     // lần đầu: đọc lùi tối đa 30 ngày (tới lần kiểm kê đầu)
const SB_VANG_HUY = 2;           // vắng khỏi danh sách 2 lượt liền → coi là huỷ đăng
const TRUNG_OMS_NGAY = 3;

const utcStr = (d = new Date()) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
const msOf = s => { const t = Date.parse(String(s || '').replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(s)) ? '' : 'Z')); return Number.isFinite(t) ? t : NaN; };
// Giờ Sandbox: chuỗi "2026-12-07T09:30:00" (giờ VN, có thể kèm +07:00) → UTC "YYYY-MM-DD HH:mm:ss"
export function sbTimeToUtc(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + '+07:00');
  return Number.isFinite(t) ? utcStr(t) : '';
}
const vnDayIso = (ms, end) => {
  const d = new Date(ms + 7 * 3600e3).toISOString().slice(0, 10);
  return end ? `${d}T23:59:59+07:00` : `${d}T00:00:00+07:00`;
};

// Chênh lệch giữa mong muốn và đã ghi. muon / da: { 'kho:pid': số (âm = trừ) } → [{kho_id, product_id, them}]
export function chenhLech(muon, da) {
  const keys = new Set([...Object.keys(muon), ...Object.keys(da)]);
  const out = [];
  for (const k of keys) {
    const d = (Number(muon[k]) || 0) - (Number(da[k]) || 0);
    if (!d) continue;
    const [kho_id, product_id] = k.split(':').map(Number);
    out.push({ kho_id, product_id, them: d });
  }
  return out;
}

// Ghép 1 dòng hàng (đơn OMS: tên SP; đơn Sandbox: mã + tên) với SP OMS. map: { khoá: {product_id, he_so} }
// → { product_id, he_so } hoặc null
export function ghepSp({ ma = '', ten = '' }, sps, map) {
  if (ma) {
    const m = map['sb:' + spKey(ma)];
    if (m) return m;
    const hit = sps.filter(p => p.ma_sp && spKey(p.ma_sp) === spKey(ma));
    if (hit.length === 1) return { product_id: Number(hit[0].id), he_so: 1 };
  }
  if (ten) {
    const theoTen = t => {
      const m = map['ten:' + spKey(t)];
      if (m) return m;
      const id = khopSp(t, sps);
      if (id) return { product_id: id, he_so: 1 };
      // Bỏ khoảng trắng ("Ô tô" = "ÔTÔ"), chỉ khi ra đúng 1 SP
      const k = spKey(t).replace(/ /g, '');
      const hit = k ? sps.filter(p => spKey(p.ten_sp).replace(/ /g, '') === k) : [];
      return hit.length === 1 ? { product_id: Number(hit[0].id), he_so: 1 } : null;
    };
    const r = theoTen(ten);
    if (r) return r;
    // "<n> <tên SP>" = SP đó × n (người dùng 17/12/2026: "4 Gel Đuổi Chuột Ô tô" = Gel Đuổi Chuột Ô tô số lượng 4)
    const m = String(ten).trim().match(/^(\d{1,3})\s+(\S.*)$/);
    const n = m ? Number(m[1]) : 0;
    if (n >= 1 && n <= 1000) {
      const g = theoTen(m[2]);
      if (g) return { product_id: g.product_id, he_so: g.he_so * n };
    }
  }
  return null;
}

export function mountTonTuDong(app, { db, getPool, requireRole, jsonParser, wrap, khoHang, normPhone, fetchWithTimeout }) {
  // fetch có hẹn giờ (Sandbox chậm / treo không giữ lượt chạy mãi)
  fetchWithTimeout ||= (url, opt, ms) => fetch(url, { ...opt, signal: AbortSignal.timeout(ms) });
  const admin = requireRole('admin');
  const kho = requireRole('admin', 'warehouse');

  let ready = null;
  function ensure() {
    if (!ready) ready = ensureNow().catch(e => { ready = null; throw e; });
    return ready;
  }
  async function ensureNow() {
    await khoHang.ensure();
    try { await db('ALTER TABLE oms_ton_log ADD INDEX idx_ref (ref_id)'); } catch (e) {}
    try { await db('ALTER TABLE oms_ton_log ADD INDEX idx_ref_ma (ref_ma)'); } catch (e) {}
    // Ghép tay: khoa = 'ten:<tên không dấu>' (tên SP đơn OMS / dòng Sandbox) hoặc 'sb:<mã SP Sandbox>'
    await db(`CREATE TABLE IF NOT EXISTS oms_ton_sp_map (
      khoa VARCHAR(200) PRIMARY KEY, product_id INT NOT NULL, he_so INT NOT NULL DEFAULT 1,
      nguoi VARCHAR(120) NOT NULL DEFAULT '', at VARCHAR(19) NOT NULL DEFAULT ''
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Đơn Sandbox đã thấy trên trang Thủ kho (đăng đơn). dang = đang còn trong danh sách; vang = số lượt liền không thấy
    await db(`CREATE TABLE IF NOT EXISTS oms_sb_don (
      ma_don VARCHAR(40) PRIMARY KEY, ngay_dang VARCHAR(19) NOT NULL DEFAULT '', sdt VARCHAR(20) NOT NULL DEFAULT '',
      kho_ten VARCHAR(160) NOT NULL DEFAULT '', ma_van_don VARCHAR(60) NOT NULL DEFAULT '',
      dong MEDIUMTEXT NULL, dong_loi VARCHAR(255) NOT NULL DEFAULT '',
      dang TINYINT NOT NULL DEFAULT 1, vang INT NOT NULL DEFAULT 0, nhan_hoan TINYINT NOT NULL DEFAULT 0,
      thay_at VARCHAR(19) NOT NULL DEFAULT '', tao_at VARCHAR(19) NOT NULL DEFAULT '',
      INDEX idx_ngay (ngay_dang), INDEX idx_sdt (sdt)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  }

  async function cfg(key, def = '') {
    const [r] = await db('SELECT config_value FROM oms_config WHERE config_key=?', [key]);
    return r ? r.config_value : def;
  }
  async function setCfg(key, val) {
    await db('INSERT INTO oms_config (config_key, config_value) VALUES (?,?) ON DUPLICATE KEY UPDATE config_value=VALUES(config_value)', [key, String(val)]);
  }
  const jsonCfg = async (key, def) => { try { return JSON.parse(await cfg(key, '')) || def; } catch { return def; } };

  // Mốc bắt đầu trừ của từng SP × kho = lần kiểm kê / nhập hàng đầu tiên (đơn đăng trước đó đã nằm trong số đếm)
  async function mocBatDau() {
    const rows = await db(`SELECT kho_id, product_id, MIN(at) AS tu FROM oms_ton_log WHERE loai IN ('kiem_ke','nhap') GROUP BY kho_id, product_id`);
    return Object.fromEntries(rows.map(r => [`${r.kho_id}:${r.product_id}`, String(r.tu)]));
  }
  async function spMap() {
    const rows = await db('SELECT khoa, product_id, he_so FROM oms_ton_sp_map');
    return Object.fromEntries(rows.map(r => [r.khoa, { product_id: Number(r.product_id), he_so: Number(r.he_so) || 1 }]));
  }

  // Ghi phần chênh của 1 đơn trong 1 giao dịch. Mọi lượt chạy (tự động lẫn bấm "Chạy ngay") đi qua GET_LOCK (voiKhoa)
  // nên mỗi loại đơn chỉ 1 tiến trình đọc-tính-ghi tại một lúc → không ghi 2 lần.
  async function apDung({ refId = 0, refMa = '', loaiTru, loaiCong, muon, ghiChu, nguoi = 'Tự động' }) {
    return khoHang.giaoDich(async conn => {
      const where = refMa ? 'ref_ma=?' : 'ref_id=? AND ref_ma=\'\'';
      const [rows] = await conn.query(`SELECT kho_id, product_id, SUM(thay_doi) AS so FROM oms_ton_log
        WHERE ${where} AND loai IN (?) GROUP BY kho_id, product_id`, [refMa || refId, loaiCong.concat(loaiTru)]);
      const da = Object.fromEntries(rows.map(r => [`${r.kho_id}:${r.product_id}`, Number(r.so) || 0]));
      const doi = chenhLech(muon, da);
      for (const d of doi) {
        const t = await khoHang.doiTon(conn, { kho_id: d.kho_id, product_id: d.product_id, them: d.them,
          loai: d.them < 0 ? loaiTru[0] : loaiCong[0], ref_id: refId, ref_ma: refMa, nguoi, ghi_chu: ghiChu(d) });
        d.truoc = t.truoc; d.sau = t.sau;
      }
      return doi;
    });
  }

  // SP × kho có đơn gửi đi nhưng chưa từng kiểm kê / nhập ở kho đó → không trừ (báo để kiểm kê)
  const chuaKiemList = m => Object.entries(m || {}).map(([k, n]) => { const [kho_id, product_id] = k.split(':').map(Number); return { kho_id, product_id, n }; });

  // Tổng đã ghi của mọi đơn: { ref: { 'kho:pid': số } } (1 truy vấn; chỉ đơn lệch mới mở giao dịch apDung)
  async function daGhiTheoRef(loais, sandbox) {
    const rows = await db(`SELECT ${sandbox ? 'ref_ma' : 'ref_id'} AS ref, kho_id, product_id, SUM(thay_doi) AS so FROM oms_ton_log
      WHERE loai IN (?) AND ${sandbox ? "ref_ma<>''" : "ref_ma=''"} GROUP BY ref, kho_id, product_id`, [loais]);
    const out = {};
    for (const r of rows) { const so = Number(r.so) || 0; if (so) (out[String(r.ref)] ||= {})[`${r.kho_id}:${r.product_id}`] = so; }
    return out;
  }

  // ===================== ĐƠN OMS =====================
  async function chayOms() {
    const moc = await mocBatDau();
    const tuMin = Object.values(moc).sort()[0];
    const bao = { tru: 0, cong: 0, cho: [], at: utcStr() };
    if (!tuMin) return { ...bao, ghiChu: 'Chưa có kho nào kiểm kê / nhập hàng → chưa trừ đơn nào' };
    // Đơn đã gửi (đăng sau mốc sớm nhất) + đơn đã từng ghi trừ (để cộng lại khi huỷ đăng / đổi kho)
    const daGhi = await daGhiTheoRef(['xuat_don', 'huy_dang'], false);
    const ids = Object.keys(daGhi).map(Number);
    const orders = await db(`SELECT id, san_pham, so_luong, kho_id, chi_nhanh_id, trang_thai, ma_van_don,
        DATE_FORMAT(dang_vc_at, '%Y-%m-%d %H:%i:%s') AS dang_at FROM oms_orders
      WHERE (trang_thai IN (?) AND dang_vc_at IS NOT NULL AND dang_vc_at >= ?)${ids.length ? ' OR id IN (?)' : ''}`,
      ids.length ? [TT_DA_GUI, tuMin, ids] : [TT_DA_GUI, tuMin]);
    const sps = await db('SELECT id, ma_sp, ten_sp FROM oms_products');
    const map = await spMap();
    const khos = await db('SELECT id, chi_nhanh_id FROM oms_warehouses WHERE active=1');
    for (const o of orders) {
      const muon = {};
      const dangAt = o.dang_at || '';
      if (TT_DA_GUI.includes(o.trang_thai) && dangAt) {
        let khoId = Number(o.kho_id) || 0;
        if (!khoId) {
          const ks = khos.filter(k => [0, Number(o.chi_nhanh_id) || 1].includes(Number(k.chi_nhanh_id)));
          if (ks.length === 1) khoId = ks[0].id;
        }
        const sp = ghepSp({ ten: o.san_pham }, sps, map);
        const sl = Math.max(1, Math.round(Number(o.so_luong) || 1));
        if (!khoId) { if (bao.cho.length < 200) bao.cho.push({ id: o.id, ly_do: 'Đơn chưa có kho', san_pham: o.san_pham }); }
        else if (!sp) { if (bao.cho.length < 200) bao.cho.push({ id: o.id, ly_do: 'SP chưa ghép', san_pham: o.san_pham, khoa: 'ten:' + spKey(o.san_pham) }); }
        else {
          const k = `${khoId}:${sp.product_id}`;
          if (moc[k] && dangAt >= moc[k]) muon[k] = -sl * sp.he_so;
          else if (!moc[k]) (bao.chuaKiem ||= {})[k] = ((bao.chuaKiem[k] || 0) + 1);
        }
      }
      if (!chenhLech(muon, daGhi[String(o.id)] || {}).length) continue;
      const doi = await apDung({ refId: o.id, loaiTru: ['xuat_don'], loaiCong: ['huy_dang'], muon,
        ghiChu: d => d.them < 0 ? `Gửi đơn OMS #${o.id}${o.ma_van_don ? ' · ' + o.ma_van_don : ''}` : `Đơn OMS #${o.id} huỷ đăng / đổi kho / đổi SP → trả lại` });
      for (const d of doi) d.them < 0 ? bao.tru++ : bao.cong++;
    }
    bao.soDon = orders.length;
    bao.chuaKiem = chuaKiemList(bao.chuaKiem);
    return bao;
  }

  // ===================== ĐƠN SANDBOX =====================
  async function sb(url, body) {
    const auth = global.__sandboxAuth;
    if (!auth || !auth.hasLogin()) throw new Error('Máy chủ chưa có tài khoản Sandbox (SANDBOX_WEB_USER/PASS).');
    const send = async () => {
      if (!auth.cookie()) await auth.login();
      return fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*',
          'Origin': auth.origin, 'Referer': auth.origin + '/', 'Cookie': auth.cookie() },
        body: JSON.stringify(body),
      }, 45000);
    };
    let r = await send();
    if (r.status === 401 || r.status === 403) { await auth.login(); r = await send(); }
    const text = await r.text();
    let j = null; try { j = JSON.parse(text); } catch {}
    if (!r.ok) throw new Error(`Sandbox HTTP ${r.status}: ${text.slice(0, 200)}`);
    if (!j || j.success === false) throw new Error('Sandbox báo lỗi: ' + ((j && j.message) || text.slice(0, 200)));
    return j;
  }
  // Danh sách đơn theo kiểu ngày trong [tuMs, denMs], mọi trang
  async function sbDanhSach(kieuNgay, tuMs, denMs, maxTrang = 40) {
    const out = [];
    const tuNgay = vnDayIso(tuMs), denNgay = vnDayIso(denMs, true);
    for (let page = 1; page <= maxTrang; page++) {
      const j = await sb(SB + 'ThuKhoTacNghiep/TimTheoDieuKien', {
        keyWord: '', tuNgay, denNgay, date: [tuNgay, denNgay], kieuNgay, chkHideNoCount: '1', loaiTuKhoa: '1',
        listIdCombo: null, isGetIdOnly: 0, giaoHangTrangThaiMa: null, unitCode: null, boQuaNgayKhiTimKiem: true,
        listIdSanPham: null, listIdSanPhamCha: null, idSanPham: null, idSanPhamCha: null, listMaTinh: [],
        pageInfo: { page, pageSize: 200 }, sorts: [],
      });
      const list = j?.data?.listThuKhoTacNghiep || (Array.isArray(j?.data) ? j.data : []);
      out.push(...list);
      const tong = Number(j?.data?.thuKhoTacNghiepCount ?? j?.totalRecord) || 0;
      if (!list.length || list.length < 200 || (tong && out.length >= tong)) break;
    }
    return out;
  }
  const pick = (o, ks) => { for (const k of ks) { const v = k.split('.').reduce((a, x) => a?.[x], o); if (v !== undefined && v !== null && v !== '') return v; } return ''; };
  const maDonOf = r => String(pick(r, ['maDon', 'lgtMaDon', 'donHangLogisticInfo.maDon', 'ma']) || '').trim();
  const ngayDangOf = r => sbTimeToUtc(pick(r, ['ngayDangDon', 'lgtNgayDangDon', 'donHangLogisticInfo.ngayDangDon']));
  const khoTenOf = r => String(pick(r, ['khoTen', 'tenKho', 'kho.ten', 'kho', 'donHangLogisticInfo.tenKho']) || '').trim();
  const sdtOf = r => normPhone(pick(r, ['khachHangSoDienThoai', 'khachSoDienThoai', 'soDienThoai', 'donHangLogisticInfo.khachHangSoDienThoai']));
  const vdOf = r => String(pick(r, ['maDonGiaoVan', 'logisticsMaVanDon', 'maVanDon']) || '').trim();
  const hoanOf = r => [r.isDaNhanDonHoan, r.lgtIsDaNhanDonHoan, r.donHangLogisticInfo?.isDaNhanDonHoan].some(v => v === true || v === 1 || v === '1');

  async function docSandbox(bao) {
    const now = Date.now();
    const moc = await mocBatDau();
    const tuMin = Object.values(moc).sort()[0];
    if (!tuMin) { bao.ghiChu = 'Chưa có kho nào kiểm kê / nhập hàng'; return; }
    // Đọc lùi tới mốc kiểm kê đầu (tối đa 30 ngày) một lần, sau đó mỗi lượt chỉ 3 ngày gần nhất
    const daQuetTu = await cfg('sb_ton_quet_tu', '');
    const tuMocMs = Math.max(msOf(tuMin), now - SB_QUET_LUI_NGAY * 864e5);
    let tuMs = now - SB_CUA_SO_NGAY * 864e5;
    if (!daQuetTu || msOf(daQuetTu) > tuMocMs) tuMs = Math.min(tuMs, tuMocMs);
    const rows = await sbDanhSach('NgayDangDon', tuMs, now);
    bao.docDuoc = rows.length;
    if (rows.length && !maDonOf(rows[0])) throw new Error('Danh sách Sandbox không có trường mã đơn — các trường: ' + Object.keys(rows[0]).slice(0, 40).join(', '));
    const at = utcStr();
    const thay = new Set();
    let moi = 0;
    for (const r of rows) {
      const ma = maDonOf(r); if (!ma) continue;
      // Không có ngày đăng đơn → chưa đăng (phòng khi Sandbox bỏ qua bộ lọc kiểu ngày): không coi là đã gửi
      const ngay = ngayDangOf(r);
      if (!ngay) { bao.khongNgay = (bao.khongNgay || 0) + 1; continue; }
      thay.add(ma);
      await db(`INSERT INTO oms_sb_don (ma_don, ngay_dang, sdt, kho_ten, ma_van_don, dang, vang, nhan_hoan, thay_at, tao_at)
        VALUES (?,?,?,?,?,1,0,?,?,?) ON DUPLICATE KEY UPDATE ngay_dang=VALUES(ngay_dang), sdt=VALUES(sdt),
        kho_ten=IF(VALUES(kho_ten)<>'', VALUES(kho_ten), kho_ten), ma_van_don=VALUES(ma_van_don), dang=1, vang=0,
        nhan_hoan=GREATEST(nhan_hoan, VALUES(nhan_hoan)), thay_at=VALUES(thay_at)`,
        [ma.slice(0, 40), ngay, sdtOf(r), khoTenOf(r).slice(0, 160), vdOf(r).slice(0, 60), hoanOf(r) ? 1 : 0, at, at]);
    }
    if (!daQuetTu || msOf(daQuetTu) > tuMs) await setCfg('sb_ton_quet_tu', utcStr(tuMs));
    // Vắng khỏi danh sách: chỉ xét đơn có ngày đăng nằm hẳn trong cửa sổ vừa đọc (cách mép 1 ngày)
    const mep = utcStr(Math.max(tuMs, now - SB_CUA_SO_NGAY * 864e5) + 864e5);
    const cu = await db(`SELECT ma_don FROM oms_sb_don WHERE dang=1 AND ngay_dang >= ?`, [mep]);
    for (const c of cu) if (!thay.has(c.ma_don)) {
      await db(`UPDATE oms_sb_don SET vang=vang+1, dang=IF(vang+1 >= ?, 0, 1) WHERE ma_don=?`, [SB_VANG_HUY, c.ma_don]);
      bao.vang = (bao.vang || 0) + 1;
    }
    // Hàng hoàn Sandbox đã nhận: đơn cập nhật trạng thái giao hàng trong 2 ngày gần nhất
    try {
      const capNhat = await sbDanhSach('GiaoHangTrangThaiNgayCapNhat', now - 2 * 864e5, now, 10);
      const hoan = capNhat.filter(hoanOf).map(maDonOf).filter(Boolean);
      if (hoan.length) {
        const r = await db('UPDATE oms_sb_don SET nhan_hoan=1 WHERE nhan_hoan=0 AND ma_don IN (?)', [hoan]);
        bao.nhanHoan = r.affectedRows;
      }
    } catch (e) { bao.loiHoan = e.message; }
    // Dòng hàng đơn mới (GetChiTietDonByMa), tối đa 150 đơn / lượt
    const can = await db(`SELECT ma_don FROM oms_sb_don WHERE dong IS NULL AND dang=1 ORDER BY ngay_dang DESC LIMIT 150`);
    for (const c of can) {
      try {
        const j = await sb(SB + 'DonHangLogistic/GetChiTietDonByMa', { MaDon: c.ma_don });
        if (!j?.data) throw new Error('Không có dữ liệu đơn');
        const dong = linesOf(j.data).filter(l => Number(l[1]) > 0)
          .map(l => ({ ma: l[0] || '', sl: Number(l[1]) || 0, ten: l[2] || '', combo: l[4] || '' }));
        const kt = String(j.data.tenKho || j.data.khoTen || j.data.kho?.ten || '').trim();
        await db(`UPDATE oms_sb_don SET dong=?, dong_loi='', kho_ten=IF(kho_ten='', ?, kho_ten) WHERE ma_don=?`, [JSON.stringify(dong), kt.slice(0, 160), c.ma_don]);
        moi++;
      } catch (e) {
        await db('UPDATE oms_sb_don SET dong_loi=? WHERE ma_don=?', [String(e.message).slice(0, 255), c.ma_don]);
      }
      await new Promise(r => setTimeout(r, 300));
    }
    bao.docDong = moi;
  }

  async function truSandbox(bao) {
    const moc = await mocBatDau();
    const tuMin = Object.values(moc).sort()[0];
    if (!tuMin) return;
    const khoMap = await jsonCfg('sb_kho_map', {});
    const sps = await db('SELECT id, ma_sp, ten_sp FROM oms_products');
    const map = await spMap();
    const daGhiMap = await daGhiTheoRef(['xuat_sb', 'huy_sb', 'hoan_sb'], true);
    const daGhi = new Set(Object.keys(daGhiMap));
    const dons = await db(`SELECT * FROM oms_sb_don WHERE ngay_dang >= ? OR ma_don IN (?)`, [tuMin, [...daGhi, '']]);
    // Đơn OMS đã trừ theo SĐT → bỏ đơn Sandbox trùng (đơn HKD TD về cả OMS lẫn Sandbox)
    const omsDaTru = await db(`SELECT o.sdt_norm, DATE_FORMAT(o.dang_vc_at, '%Y-%m-%d %H:%i:%s') AS dang_at FROM oms_orders o WHERE o.id IN
      (SELECT ref_id FROM oms_ton_log WHERE loai='xuat_don' AND ref_ma='') AND o.dang_vc_at IS NOT NULL`);
    const omsTheoSdt = {};
    for (const r of omsDaTru) if (r.sdt_norm && r.sdt_norm !== '-') (omsTheoSdt[r.sdt_norm] ||= []).push(msOf(r.dang_at));
    const cho = [];
    for (const d of dons) {
      const muon = {};
      let lyDo = '';
      const khoId = Number(khoMap[spKey(d.kho_ten)] || khoMap['*'] || 0);
      const trungOms = d.sdt && (omsTheoSdt[d.sdt] || []).some(t => Math.abs(t - msOf(d.ngay_dang)) <= TRUNG_OMS_NGAY * 864e5);
      if (d.dang && !d.nhan_hoan && !trungOms) {
        if (d.dong === null) lyDo = d.dong_loi ? 'Lỗi đọc dòng hàng: ' + d.dong_loi : 'Chưa đọc dòng hàng';
        else if (!khoId) lyDo = `Kho Sandbox "${d.kho_ten || '(trống)'}" chưa ghép kho OMS`;
        else {
          let dong = []; try { dong = JSON.parse(d.dong) || []; } catch {}
          const thieu = [];
          for (const l of dong) {
            const sp = ghepSp({ ma: l.ma, ten: l.ten }, sps, map);
            if (!sp) { thieu.push(l); continue; }
            const k = `${khoId}:${sp.product_id}`;
            if (moc[k] && d.ngay_dang >= moc[k]) muon[k] = (muon[k] || 0) - l.sl * sp.he_so;
            else if (!moc[k]) (bao.chuaKiem ||= {})[k] = ((bao.chuaKiem[k] || 0) + 1);
          }
          if (thieu.length) lyDo = 'SP chưa ghép: ' + thieu.map(l => `${l.ma || ''} ${l.ten}`.trim()).join('; ');
          if (thieu.length && cho.length < 200) cho.push({ ma: d.ma_don, ly_do: lyDo, dong: thieu.map(l => ({ ma: l.ma, ten: l.ten, khoa: l.ma ? 'sb:' + spKey(l.ma) : 'ten:' + spKey(l.ten) })) });
        }
        if (lyDo && !lyDo.startsWith('SP chưa ghép') && cho.length < 200) cho.push({ ma: d.ma_don, ly_do: lyDo, kho_ten: d.kho_ten });
      }
      if (!chenhLech(muon, daGhiMap[d.ma_don] || {}).length) continue;
      const doi = await apDung({ refMa: d.ma_don, loaiTru: ['xuat_sb'], loaiCong: d.nhan_hoan ? ['hoan_sb', 'huy_sb'] : ['huy_sb', 'hoan_sb'], muon,
        ghiChu: x => x.them < 0 ? `Gửi đơn Sandbox ${d.ma_don}${d.ma_van_don ? ' · ' + d.ma_van_don : ''}`
          : d.nhan_hoan ? `Sandbox đã nhận hàng hoàn đơn ${d.ma_don}` : trungOms ? `Đơn Sandbox ${d.ma_don} trùng đơn OMS đã trừ → trả lại`
          : `Đơn Sandbox ${d.ma_don} huỷ đăng / đổi kho / đổi SP → trả lại` });
      for (const x of doi) x.them < 0 ? bao.tru = (bao.tru || 0) + 1 : bao.cong = (bao.cong || 0) + 1;
    }
    bao.cho = cho;
    bao.soDon = dons.length;
    bao.chuaKiem = chuaKiemList(bao.chuaKiem);
  }

  async function chaySandbox() {
    const bao = { at: utcStr(), tru: 0, cong: 0 };
    if ((await cfg('sb_ton_bat', '0')) !== '1') return { ...bao, tat: true };
    await docSandbox(bao);
    await truSandbox(bao);
    return bao;
  }

  // ===================== LƯỢT CHẠY (1 tiến trình / lúc nhờ GET_LOCK) =====================
  async function voiKhoa(ten, fn) {
    const pool = getPool(); if (!pool) return null;
    const conn = await pool.getConnection();
    try {
      const [[r]] = await conn.query('SELECT GET_LOCK(?, 0) AS ok', [ten]);
      if (!r?.ok) return { dangChay: true };
      try { return await fn(); } finally { await conn.query('SELECT RELEASE_LOCK(?)', [ten]).catch(() => {}); }
    } finally { conn.release(); }
  }
  async function luotOms() {
    await ensure();
    if ((await cfg('ton_oms_bat', '1')) !== '1') return { tat: true };
    return voiKhoa('oms_ton_tu_dong_oms', async () => {
      const bao = await chayOms();
      await setCfg('ton_oms_bao', JSON.stringify(bao));
      return bao;
    });
  }
  async function luotSb() {
    await ensure();
    return voiKhoa('oms_ton_tu_dong_sb', async () => {
      let bao;
      try { bao = await chaySandbox(); } catch (e) { bao = { at: utcStr(), loi: e.message }; }
      if (!bao.tat) await setCfg('sb_ton_bao', JSON.stringify(bao));
      return bao;
    });
  }
  if (getPool()) {
    setTimeout(() => luotOms().catch(() => {}), 40 * 1000);
    setInterval(() => luotOms().catch(e => console.error('[OMS] Tự trừ tồn (OMS) lỗi:', e.message)), OMS_EVERY_MS);
    setTimeout(() => luotSb().catch(() => {}), 90 * 1000);
    setInterval(() => luotSb().catch(e => console.error('[OMS] Tự trừ tồn (Sandbox) lỗi:', e.message)), SB_EVERY_MS);
  }

  // ===================== API (trang /oms-kho-hang.html, tab "Tự trừ tồn") =====================
  app.get('/oms/api/kho-hang/tu-dong', kho, wrap(async (req, res) => {
    await ensure();
    const khoTenSb = await db(`SELECT kho_ten, COUNT(*) AS n FROM oms_sb_don GROUP BY kho_ten ORDER BY n DESC LIMIT 50`);
    res.json({
      omsBat: (await cfg('ton_oms_bat', '1')) === '1',
      sbBat: (await cfg('sb_ton_bat', '0')) === '1',
      coTaiKhoanSb: !!global.__sandboxAuth?.hasLogin?.(),
      omsBao: await jsonCfg('ton_oms_bao', null),
      sbBao: await jsonCfg('sb_ton_bao', null),
      khoMap: await jsonCfg('sb_kho_map', {}),
      khoTenSb: khoTenSb.map(r => ({ ten: r.kho_ten, khoa: spKey(r.kho_ten), n: r.n })),
      spMap: await db(`SELECT m.khoa, m.product_id, m.he_so, m.nguoi, m.at, p.ten_sp FROM oms_ton_sp_map m
        LEFT JOIN oms_products p ON p.id=m.product_id ORDER BY m.at DESC`),
      moc: (await db(`SELECT l.kho_id, w.ten_kho, l.product_id, p.ten_sp, MIN(l.at) AS tu FROM oms_ton_log l
        LEFT JOIN oms_products p ON p.id=l.product_id LEFT JOIN oms_warehouses w ON w.id=l.kho_id
        WHERE l.loai IN ('kiem_ke','nhap') GROUP BY l.kho_id, w.ten_kho, l.product_id, p.ten_sp ORDER BY w.ten_kho, p.ten_sp`)),
    });
  }));

  app.post('/oms/api/kho-hang/tu-dong/cai-dat', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const b = req.body || {};
    if (b.omsBat !== undefined) await setCfg('ton_oms_bat', b.omsBat ? '1' : '0');
    if (b.sbBat !== undefined) await setCfg('sb_ton_bat', b.sbBat ? '1' : '0');
    if (b.khoMap && typeof b.khoMap === 'object') {
      const khos = new Set((await db('SELECT id FROM oms_warehouses')).map(k => k.id));
      const m = {};
      for (const [k, v] of Object.entries(b.khoMap)) if (khos.has(Number(v))) m[String(k).slice(0, 160)] = Number(v);
      await setCfg('sb_kho_map', JSON.stringify(m));
    }
    res.json({ ok: true });
  }));

  // Ghép tay SP: khoa từ danh sách "chờ" (ten:… / sb:…), product_id = 0 → xoá
  app.post('/oms/api/kho-hang/tu-dong/ghep-sp', kho, jsonParser, wrap(async (req, res) => {
    await ensure();
    const khoa = String(req.body?.khoa || '').trim().slice(0, 200);
    if (!/^(ten|sb):./.test(khoa)) return res.status(400).json({ error: 'Khoá ghép không hợp lệ' });
    const pid = Number(req.body?.product_id) || 0;
    if (!pid) { await db('DELETE FROM oms_ton_sp_map WHERE khoa=?', [khoa]); return res.json({ ok: true, xoa: true }); }
    const [p] = await db('SELECT id FROM oms_products WHERE id=?', [pid]);
    if (!p) return res.status(400).json({ error: 'Không thấy sản phẩm' });
    const heSo = Math.max(1, Math.min(1000, Math.round(Number(req.body?.he_so) || 1)));
    const ai = String(req.session.omsUser?.ho_ten || req.session.omsUser?.username || '').slice(0, 120);
    await db(`INSERT INTO oms_ton_sp_map (khoa, product_id, he_so, nguoi, at) VALUES (?,?,?,?,?)
      ON DUPLICATE KEY UPDATE product_id=VALUES(product_id), he_so=VALUES(he_so), nguoi=VALUES(nguoi), at=VALUES(at)`, [khoa, pid, heSo, ai, utcStr()]);
    res.json({ ok: true });
  }));

  // Chạy ngay (cả hai), trả báo cáo
  app.post('/oms/api/kho-hang/tu-dong/chay', kho, wrap(async (req, res) => {
    const oms = await luotOms();
    const sbr = await luotSb();
    res.json({ ok: true, oms, sb: sbr });
  }));

  // Chẩn đoán Sandbox (admin): 3 dòng đầu danh sách Thủ kho theo Ngày đăng đơn hôm nay + các trường, không ghi gì
  app.get('/oms/api/kho-hang/tu-dong/sb-thu', admin, wrap(async (req, res) => {
    try {
      const now = Date.now();
      const rows = await sbDanhSach('NgayDangDon', now - (Number(req.query.ngay) || 1) * 864e5, now, 1);
      res.json({ ok: true, soDong: rows.length, truong: rows[0] ? Object.keys(rows[0]) : [],
        mau: rows.slice(0, 3), docRa: rows.slice(0, 20).map(r => ({ ma: maDonOf(r), ngayDang: ngayDangOf(r), kho: khoTenOf(r), sdt: sdtOf(r), vd: vdOf(r), hoan: hoanOf(r) })) });
    } catch (e) { res.json({ ok: false, error: e.message }); }
  }));

  return { luotOms, luotSb };
}
