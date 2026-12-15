import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { adRefFromUtm, hasUtm, findFbclid, adIdFromFbclid, utmFromUrl, AD_REF_FROM } from './oms-ad-ref.js';
// =====================================================================
//  MODULE QUẢN LÝ ĐƠN HÀNG THÁI LAN  —  thailand.js
//  Thiết kế AN TOÀN TUYỆT ĐỐI: nếu phần này lỗi, KHÔNG làm sập app chính.
//  - Kết nối MySQL kiểu LAZY (chỉ kết nối khi có request, không chặn khởi động)
//  - Mọi thứ bọc try/catch, lỗi DB chỉ trả JSON lỗi cho route /thailand
//  - Export 1 hàm mountThailand(app, deps) để server.js gọi trong try/catch
// =====================================================================

// Trạng thái đơn hợp lệ
const TRANG_THAI = [
  'Mới về', 'Chưa xử lý', 'Đã xác nhận', 'Sale xác nhận', 'Chờ hàng', 'Đang xử lý',
  'Đã đóng gói', 'Có vấn đề', 'Từ chối', 'Đang giao', 'Đã giao', 'Giao thành công',
  'Giao thất bại', 'Đang hoàn', 'Hoàn hàng', 'Đã hoàn', 'Hoàn tất', 'Thành công', 'Huỷ',
];

// Đơn đã chốt thành công = Sale xác nhận trở đi (người dùng 15/12/2026), gồm cả 'Đã xác nhận' (nhập tay);
// không tính Mới về / Chưa xử lý / Từ chối (kho từ chối) / Huỷ. Hoàn / giao thất bại vẫn tính (đã chốt, như Sandbox).
export const THAI_CHOT = ['Đã xác nhận', 'Sale xác nhận', 'Chờ hàng', 'Đang xử lý', 'Đã đóng gói', 'Có vấn đề', 'Đang giao', 'Đã giao',
  'Giao thành công', 'Giao thất bại', 'Đang hoàn', 'Hoàn hàng', 'Đã hoàn', 'Hoàn tất', 'Thành công'];

// ---- Tách Số lượng + Giá từ combo (chuỗi tiếng Thái) ----
// Quy tắc theo bảng người dùng cung cấp. Nếu không khớp mẫu nào → trả 0.
function parseCombo(message) {
  const s = String(message == null ? '' : message);
  // Tìm "X กล่อง" để biết số hộp mua (combo)
  const mBox = s.match(/(\d+)\s*กล่อง/);
  const boxes = mBox ? parseInt(mBox[1], 10) : 0;
  // Sản phẩm tính theo chiếc/cái (VD balo "1 ชิ้น: 759 THB ...") — không có quà tặng
  const mPcs = boxes ? null : s.match(/(\d+)\s*(?:ชิ้น|ใบ|ตัว|ชุด)/);
  const pcs = mPcs ? parseInt(mPcs[1], 10) : 0;
  // Tìm TẤT CẢ số đứng trước "THB" / "บาท" / "฿" rồi CỘNG lại (tiền hàng + phí ship)
  // VD "549 THB + ค่าส่ง 49 THB" → 598; "759 THB + ค่าจัดส่ง 40 บาท" → 799
  let gia = 0;
  const all = s.match(/([\d,]+)\s*(?:THB|บาท|฿)/gi);
  if (all) {
    for (const m of all) {
      const n = parseInt(m.replace(/[^\d]/g, ''), 10);
      if (!isNaN(n)) gia += n;
    }
  }

  // Số lượng gel thực nhận theo bảng (mua 3 tặng 1 = 4, mua 4 tặng 1 = 5, mua 5 tặng 1 = 6)
  let soLuong = boxes;
  if (boxes >= 3) soLuong = boxes + 1; // combo 3/4/5 đều tặng thêm 1
  if (!boxes) soLuong = pcs;
  return { soLuong: soLuong || 0, gia: gia || 0, boxes: boxes || 0 };
}

// ---- Tạo bảng nếu chưa có (chạy lazy, an toàn) ----
async function ensureTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS th_orders (
      id INT AUTO_INCREMENT PRIMARY KEY,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      ngay_ve DATE,
      ho_ten VARCHAR(255),
      sdt VARCHAR(50),
      dia_chi TEXT,
      combo TEXT,
      so_luong INT DEFAULT 0,
      gia_thb INT DEFAULT 0,
      nhan_vien VARCHAR(120) DEFAULT '',
      trang_thai VARCHAR(40) DEFAULT 'Mới về',
      ghi_chu TEXT,
      ma_kh VARCHAR(60) DEFAULT '',
      ma_mau VARCHAR(80) DEFAULT '',
      da_day TINYINT DEFAULT 0,
      ngay_day DATETIME NULL,
      INDEX idx_ngay (ngay_ve),
      INDEX idx_nv (nhan_vien),
      INDEX idx_tt (trang_thai)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
  // Tự thêm cột nếu bảng cũ chưa có (bỏ qua lỗi nếu cột đã tồn tại)
  for (const col of [
    "ma_kh VARCHAR(60) DEFAULT ''",
    "ma_mau VARCHAR(80) DEFAULT ''",
    "da_day TINYINT DEFAULT 0",
    "ngay_day DATETIME NULL",
    "tdffm_uid VARCHAR(120) DEFAULT ''",
    "tdffm_sync_at DATETIME NULL",
    "ma_sp VARCHAR(100) DEFAULT ''",
    "nguon_url TEXT",
    "quoc_gia VARCHAR(10) DEFAULT 'thai'",
    // Đơn → chiến dịch / nhóm quảng cáo Meta (như oms_orders, xem oms-ad-ref.js): UTM + fbclid của link đặt
    // hàng, adid giải từ fbclid ('-' = có fbclid không có adid), kết quả tra
    "utm_campaign VARCHAR(255) DEFAULT ''",
    "utm_medium VARCHAR(255) DEFAULT ''",
    "utm_term VARCHAR(255) DEFAULT ''",
    "utm_content VARCHAR(255) DEFAULT ''",
    "fbclid VARCHAR(512) DEFAULT ''",
    "fb_adid VARCHAR(32) DEFAULT ''",
    "fb_campaign_id VARCHAR(32) DEFAULT ''",
    "fb_campaign_name VARCHAR(255) DEFAULT ''",
    "fb_adset_id VARCHAR(32) DEFAULT ''",
    "fb_adset_name VARCHAR(255) DEFAULT ''",
    "fb_ad_id VARCHAR(32) DEFAULT ''",
    "fb_ref_at DATETIME NULL",
    // 'trang' = ghép dự phòng theo trang đích + NV (global.__omsLandingGuess, oms.js)
    "fb_ref_src VARCHAR(8) DEFAULT ''",
  ]) {
    try { await pool.query(`ALTER TABLE th_orders ADD COLUMN ${col}`); } catch (e) {}
  }
  try { await pool.query('ALTER TABLE th_orders ADD INDEX idx_fb_adid (fb_adid)'); } catch (e) {}
  // Đơn cũ (trống quốc gia) → mặc định Thái
  try { await pool.query(`UPDATE th_orders SET quoc_gia = 'thai' WHERE quoc_gia IS NULL OR quoc_gia = ''`); } catch {}

  // ===== Bảng mã mẫu mã (sản phẩm) =====
  await pool.query(`
    CREATE TABLE IF NOT EXISTS th_products (
      id INT AUTO_INCREMENT PRIMARY KEY,
      ma_mau VARCHAR(80) NOT NULL UNIQUE,
      ten_sp VARCHAR(255) DEFAULT '',
      quoc_gia VARCHAR(10) DEFAULT 'thai',
      active TINYINT DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
  // Sản phẩm cũ (trống quốc gia) → mặc định Thái
  try { await pool.query(`ALTER TABLE th_products ADD COLUMN quoc_gia VARCHAR(10) DEFAULT 'thai'`); } catch {}
  try { await pool.query(`UPDATE th_products SET quoc_gia = 'thai' WHERE quoc_gia IS NULL OR quoc_gia = ''`); } catch {}

  // ===== Bảng đăng ký link LP → sản phẩm + nhân viên + quốc gia =====
  await pool.query(`
    CREATE TABLE IF NOT EXISTS th_link_registry (
      id INT AUTO_INCREMENT PRIMARY KEY,
      url_pattern TEXT NOT NULL,
      ma_mau VARCHAR(80) DEFAULT '',
      nhan_vien VARCHAR(120) DEFAULT '',
      ghi_chu VARCHAR(255) DEFAULT '',
      quoc_gia VARCHAR(10) DEFAULT 'thai',
      active TINYINT DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_active (active)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
  try { await pool.query(`ALTER TABLE th_link_registry ADD COLUMN quoc_gia VARCHAR(10) DEFAULT 'thai'`); } catch {}
  try { await pool.query(`UPDATE th_link_registry SET quoc_gia = 'thai' WHERE quoc_gia IS NULL OR quoc_gia = ''`); } catch {}

  // ===== Bảng combo sản phẩm (SL + giá theo từng combo) =====
  await pool.query(`
    CREATE TABLE IF NOT EXISTS th_combos (
      id INT AUTO_INCREMENT PRIMARY KEY,
      ma_mau VARCHAR(80) NOT NULL DEFAULT '',
      ten_combo VARCHAR(255) DEFAULT '',
      so_luong INT DEFAULT 1,
      gia_thb INT DEFAULT 0,
      active TINYINT DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_mau (ma_mau),
      INDEX idx_active (active)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
}

// =====================================================================
//  mountThailand(app, { mysql, requireLogin })
//   - app: express app
//   - mysql: module 'mysql2/promise' (truyền từ server.js sau khi import động)
//   - requireLogin: middleware đăng nhập của dashboard (tái dùng phiên admin)
// =====================================================================
// Chiến dịch QC Thái: tên có mã "TL" (vd "TD0-Trường-TL-HUD Hiển Thị Tốc Độ")
// hoặc kiểu cũ "thailan" / "thái lan".
function isThaiCampaign(name) {
  const s = String(name == null ? '' : name).toLowerCase();
  if (s.includes('thailan') || s.includes('thái lan')) return true;
  return s.split(/[^\p{L}\p{N}]+/u).includes('tl');
}

export function mountThailand(app, { mysql, requireLogin, express, getCampaigns, QC_TAX, loadOwners, normProd, detectEmployee, exposeCounter }) {
  let pool = null;
  let tableReady = false;

  // ===== Cấu hình ĐẨY ĐƠN SANG HẬU CẦN (tdffm.com) — qua biến môi trường =====
  //   TDFFM_URL    = https://tdffm.com/api/v1/webhook/landingpage
  //   TDFFM_KEY    = x-public-key bên hậu cần cấp
  //   TDFFM_MA_KH  = mã khách hàng cố định (THA284)
  //   TDFFM_MA_MAU = mã mẫu mã mặc định (THA284-GEL)
  //   TDFFM_DS_MAU = danh sách mã mẫu cho dropdown, phân cách dấu phẩy (vd THA284-GEL,THA284-CREAM)
  const TDFFM_URL = process.env.TDFFM_URL || 'https://tdffm.com/api/v1/webhook/landingpage';
  const TDFFM_KEY = process.env.TDFFM_KEY || '';
  const TDFFM_PRIVATE_KEY = process.env.TDFFM_PRIVATE_KEY || TDFFM_KEY; // dùng cùng key nếu không cấu hình riêng
  const TDFFM_BASE_URL = 'https://tdffm.com/api/v1/public';
  const TDFFM_MA_KH = process.env.TDFFM_MA_KH || 'THA284';
  // ===== Đăng nhập nội bộ TDFFM (để đồng bộ trạng thái đơn qua API web) =====
  //   TDFFM_USER     = tên đăng nhập tdffm.com (vd THA284) — cũng chấp nhận TDFFM_EMAIL
  //   TDFFM_PASSWORD = mật khẩu đăng nhập tdffm.com
  const TDFFM_USER = process.env.TDFFM_USER || process.env.TDFFM_EMAIL || '';
  const TDFFM_PASSWORD = process.env.TDFFM_PASSWORD || '';
  const TDFFM_INTERNAL_BASE = 'https://tdffm.com/api/v1';
  // Chỉ đồng bộ đơn tạo từ ngày này trở đi (YYYY-MM-DD). Mặc định 01/06/2026.
  const TDFFM_SYNC_FROM = process.env.TDFFM_SYNC_FROM || '2026-06-01';
  const TDFFM_MA_MAU = process.env.TDFFM_MA_MAU || 'THA284-GEL';
  const TDFFM_DS_MAU = (process.env.TDFFM_DS_MAU || TDFFM_MA_MAU).split(',').map(s => s.trim()).filter(Boolean);

  // ===== CẤU HÌNH QUỐC GIA =====
  // Mỗi nước có: mã khách hàng TDFFM + prefix mã mẫu mã + TÀI KHOẢN ĐĂNG NHẬP tdffm.com RIÊNG.
  // Khai trong env trên server. Ví dụ cho Lào:
  //   TDFFM_MA_KH_LAO=LAO190           (mã khách hàng, cũng là tên đăng nhập)
  //   TDFFM_USER_LAO=LAO190            (tên đăng nhập tdffm.com — mặc định = mã KH)
  //   TDFFM_PASSWORD_LAO=...           (mật khẩu tdffm.com của Lào)
  //   TDFFM_KEY_LAO=...                (x-public-key để ĐẨY đơn Lào)
  //   TDFFM_COUNTRY_LAO=LAOS           (tên country TDFFM dùng lọc đơn, sửa nếu khác)
  const COUNTRIES = {
    thai: {
      ten: 'Thái Lan', flag: '🇹🇭', prefix: 'THA284',
      maKH: process.env.TDFFM_MA_KH || 'THA284',
      tdffmCountry: process.env.TDFFM_COUNTRY || 'THAILAND',
      user: process.env.TDFFM_USER || process.env.TDFFM_EMAIL || process.env.TDFFM_MA_KH || 'THA284',
      password: process.env.TDFFM_PASSWORD || '',
      pushKey: process.env.TDFFM_KEY || '',
    },
    lao: {
      ten: 'Lào', flag: '🇱🇦', prefix: 'LAO190',
      maKH: process.env.TDFFM_MA_KH_LAO || 'LAO190',
      tdffmCountry: process.env.TDFFM_COUNTRY_LAO || 'LAOS',
      user: process.env.TDFFM_USER_LAO || process.env.TDFFM_MA_KH_LAO || 'LAO190',
      password: process.env.TDFFM_PASSWORD_LAO || '',
      pushKey: process.env.TDFFM_KEY_LAO || '',
    },
    // cam: { ten: 'Campuchia', flag: '🇰🇭', prefix: '', maKH: process.env.TDFFM_MA_KH_CAM || '', tdffmCountry: process.env.TDFFM_COUNTRY_CAM || 'CAMBODIA', user: process.env.TDFFM_USER_CAM || '', password: process.env.TDFFM_PASSWORD_CAM || '', pushKey: process.env.TDFFM_KEY_CAM || '' },
  };
  const DEFAULT_COUNTRY = 'thai';
  // Lấy cấu hình nước (fallback về Thái nếu mã nước không hợp lệ)
  const getCountry = c => COUNTRIES[c] || COUNTRIES[DEFAULT_COUNTRY];

  // Lazy: chỉ tạo pool khi cần, KHÔNG chạy lúc khởi động
  function getPool() {
    if (pool) return pool;
    const host = process.env.TH_DB_HOST || 'localhost';
    const user = process.env.TH_DB_USER || '';
    const password = process.env.TH_DB_PASS || '';
    const database = process.env.TH_DB_NAME || '';
    if (!user || !database) throw new Error('Chưa cấu hình biến môi trường TH_DB_* cho Thailand');
    pool = mysql.createPool({
      host, user, password, database,
      waitForConnections: true, connectionLimit: 5, queueLimit: 0,
      charset: 'utf8mb4',
    });
    return pool;
  }

  // Đảm bảo có pool + bảng, gọi đầu mỗi request DB
  async function db() {
    const p = getPool();
    if (!tableReady) {
      await ensureTable(p);
      // Điền ma_mau mặc định cho đơn cũ chưa có
      try { await p.query(`UPDATE th_orders SET ma_mau = ? WHERE ma_mau = '' OR ma_mau IS NULL`, [TDFFM_MA_MAU]); } catch {}
      tableReady = true;
    }
    return p;
  }

  // Middleware bắt lỗi async gọn gàng
  const wrap = fn => (req, res) => fn(req, res).catch(err => {
    console.error('[thailand] lỗi:', err.message);
    res.status(500).json({ ok: false, message: 'Lỗi máy chủ Thailand: ' + err.message });
  });

  // ---- Auth riêng cho Thailand (đơn giản, dùng session admin của dashboard) ----
  // Nếu đã đăng nhập dashboard với role admin → cho vào luôn.
  function thaiAuth(req, res, next) {
    const u = req.session && req.session.user;
    if (u && u.role === 'admin') return next();
    // Nhân viên đã đăng nhập dashboard chính cũng được vào (sẽ bị lọc theo tên)
    if (u && u.user) return next();
    // Cho phép đăng nhập riêng bằng TH_ADMIN_USER/PASS qua session.thAuth
    if (req.session && req.session.thAuth) return next();
    // Chưa đăng nhập
    if (req.path.startsWith('/api/')) return res.status(401).json({ ok: false, message: 'Cần đăng nhập' });
    return res.redirect('/thailand/login');
  }
  // Xác định quyền: admin (xem tất cả + đẩy đơn) hay nhân viên (chỉ xem đơn của mình)
  function thaiWho(req) {
    const u = (req.session && req.session.user) || {};
    // Admin: role admin HOẶC đăng nhập riêng bằng TH_ADMIN (thAuth)
    const isAdmin = u.role === 'admin' || (req.session && req.session.thAuth) || false;
    // Tên nhân viên để lọc đơn (ưu tiên salaryName, rồi manager, rồi tên đầu trong employees)
    const myName = u.salaryName || u.manager || (u.employees && u.employees[0]) || '';
    return { isAdmin, myName };
  }

  // ---- Chuẩn hoá URL để so khớp link registry ----
  function normUrl(u) {
    let s = String(u || '').trim().toLowerCase();
    s = s.replace(/^https?:\/\//, '').replace(/^www\./, '');
    s = s.replace(/[?#].*$/, '').replace(/\/+$/, '');
    return s;
  }
  // Match URL webhook với link đã đăng ký (trả { ma_mau, nhan_vien } hoặc null)
  async function matchLink(rawUrl) {
    if (!rawUrl) return null;
    const p = await db();
    // Chỉ ghép khi ĐÚNG trang (người dùng 6/12/2026, như OMS `linkOfPage`): trước đây ghép cả "url chứa link" lẫn
    // "link chứa url", lấy dòng đầu bảng → link ngắn của NV này nằm trong link dài của NV khác là đơn sang nhầm người.
    // Nhiều dòng cùng trang → dòng mới nhất.
    const [links] = await p.query('SELECT url_pattern, ma_mau, nhan_vien, quoc_gia FROM th_link_registry WHERE active = 1 ORDER BY id DESC');
    const incoming = normUrl(rawUrl);
    if (!incoming) return null;
    for (const lk of links) {
      if (normUrl(lk.url_pattern) === incoming) {
        return { ma_mau: lk.ma_mau || '', nhan_vien: lk.nhan_vien || '', quoc_gia: lk.quoc_gia || 'thai' };
      }
    }
    return null;
  }

  // ====================== WEBHOOK NHẬN ĐƠN TỪ LADIPAGE ======================
  // POST /thailand/webhook  — KHÔNG cần đăng nhập (Ladipage gọi tự động)
  // Nhận CẢ JSON lẫn form-urlencoded. Ghi log mọi request để chẩn đoán.
  // Hai middleware parse riêng biệt, gắn tuần tự (an toàn hơn spread mảng)
  const jsonParser = express.json({ limit: '1mb' });
  const formParser = express.urlencoded({ extended: true, limit: '1mb' });
  // Lấy giá trị từ nhiều khả năng key
  function pick(obj, keys) {
    for (const k of keys) {
      if (obj && obj[k] != null && String(obj[k]).trim() !== '') return String(obj[k]).trim();
    }
    return '';
  }
  app.post('/thailand/webhook', jsonParser, formParser, wrap(async (req, res) => {
    // Ghi log raw để xem Ladipage gửi gì (xem qua /thailand/api/webhook-log)
    try {
      const logLine = JSON.stringify({ at: new Date().toISOString(), body: req.body, query: req.query }) + '\n';
      const logFile = (process.env.DATA_DIR || '.') + '/thailand-webhook.log';
      fs.appendFileSync(logFile, logLine);
    } catch (e) {}

    const row = await webhookRow(req.body, todayVN());
    if (!row) return res.json({ ok: false, message: 'Thiếu tên và SĐT', received: req.body });
    await insertWebhookRow(row);
    res.json({ ok: true, message: 'Đã nhận đơn', parsed: { soLuong: row.soLuong, gia: row.gia, ma_mau: row.maMau,
      nhan_vien: row.nhanVien, quoc_gia: row.quocGia, matched: row.matched } });
  }));

  // Dựng đơn từ dữ liệu Ladipage gửi (dùng chung cho webhook và khôi phục từ log). null = thiếu tên và SĐT.
  async function webhookRow(body, ngayVe) {
    // Bóc dữ liệu — thử cả cấp ngoài và cấp lồng (.data, .form, .fields)
    let b = body || {};
    if (b.data && typeof b.data === 'object') b = { ...b, ...b.data };
    if (b.form && typeof b.form === 'object') b = { ...b, ...b.form };
    if (b.fields && typeof b.fields === 'object') b = { ...b, ...b.fields };

    const name = pick(b, ['name', 'ho_ten', 'fullname', 'full_name', 'ten', 'Name']);
    const phone = pick(b, ['phone', 'sdt', 'tel', 'mobile', 'Phone', 'phone_number']);
    const address = pick(b, ['address', 'dia_chi', 'diachi', 'Address', 'add']);
    const message = pick(b, ['combo', 'message', 'form_item11', 'note', 'content', 'Message', 'product']);
    const nhanVienRaw = pick(b, ['user', 'nhan_vien', 'marketing', 'form_item12', 'ref', 'staff', 'sale', 'utm_source']);
    // Link landing page nguồn (để biết đơn từ trang nào)
    const nguonUrl = pick(b, ['url_page', 'link', 'page_url']);

    if (!name && !phone) return null;

    // ---- MATCH LINK REGISTRY: URL → sản phẩm + nhân viên + quốc gia ----
    const matched = await matchLink(nguonUrl);
    const quocGia = (matched && matched.quoc_gia) || DEFAULT_COUNTRY;
    const maMau = (matched && matched.ma_mau) || TDFFM_MA_MAU;
    const nhanVien = (matched && matched.nhan_vien) || nhanVienRaw;

    // ---- MATCH COMBO: tìm SL + giá từ bảng combo theo sản phẩm ----
    const p = await db();
    let soLuong = 0, gia = 0, comboMatched = false;
    // Trích tổng tiền THB từ tin nhắn (cộng tất cả số đứng trước "THB")
    const parsedFallback = parseCombo(message);
    const parsedGia = parsedFallback.gia;
    if (maMau && parsedGia > 0) {
      const [combos] = await p.query('SELECT so_luong, gia_thb, ten_combo FROM th_combos WHERE ma_mau = ? AND active = 1', [maMau]);
      // Tìm combo có giá khớp chính xác
      const hit = combos.find(c => c.gia_thb === parsedGia);
      if (hit) {
        soLuong = hit.so_luong;
        gia = hit.gia_thb;
        comboMatched = true;
      }
    }
    // Fallback: parseCombo cũ nếu không match combo nào
    if (!comboMatched) {
      soLuong = parsedFallback.soLuong;
      gia = parsedFallback.gia;
    }
    return { ngayVe, name, phone, address, message, soLuong, gia, nhanVien, maMau, nguonUrl, quocGia,
      matched: !!matched, ad: adFieldsOf(b, nguonUrl) };
  }
  // createdAt: giờ MySQL (khôi phục từ log giữ giờ đơn về gốc); bỏ trống = giờ hiện tại
  async function insertWebhookRow(row, { ghiChu = '', createdAt = null } = {}) {
    const p = await db();
    const ad = row.ad;
    const [ins] = await p.query(
      `INSERT INTO th_orders (ngay_ve, ho_ten, sdt, dia_chi, combo, so_luong, gia_thb, nhan_vien, trang_thai, ghi_chu, ma_mau, nguon_url, quoc_gia,
         utm_campaign, utm_medium, utm_term, utm_content, fbclid, fb_adid, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Mới về', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
      [row.ngayVe, row.name, row.phone, row.address, row.message, row.soLuong, row.gia, row.nhanVien, ghiChu, row.maMau,
       row.nguonUrl, row.quocGia, ad.utm_campaign, ad.utm_medium, ad.utm_term, ad.utm_content, ad.fbclid, ad.fb_adid, createdAt]
    );
    // Tra chiến dịch / nhóm ngay (không chặn Ladipage); lỗi thì fixThaiAdRefs tra lại
    thaiAdRefOne(ins.insertId, ad).catch(e => console.error('[thailand] tra quảng cáo:', e.message));
    return ins.insertId;
  }

  // ====================== ĐƠN THÁI → CHIẾN DỊCH / NHÓM QUẢNG CÁO (trang Ads) ======================
  // Như đơn OMS (oms-ad-ref.js, oms.js fixAdRefs): ID số trong UTM tra qua Graph API, đơn từ link trong bài /
  // bình luận (chỉ có fbclid) tra qua thư viện adid của OMS (global.__omsLookupAdRef; OMS chưa bật thì chỉ
  // tra UTM). Chỉ đơn từ AD_REF_FROM. Trang Ads cộng đơn Thái với đơn OMS (adOrderStats trong server.js).
  const UTM_ID_KEYS = ['utm_campaign', 'utm_medium', 'utm_term', 'utm_content'];
  const HAS_AD_SQL = "(utm_campaign!='' OR utm_medium!='' OR utm_term!='' OR utm_content!='' OR fbclid!='')";
  // UTM / fbclid từ dữ liệu Ladipage gửi, thiếu thì lấy trong URL trang (url_page)
  function adFieldsOf(b, url) {
    const fromUrl = utmFromUrl(url) || {};
    const out = {};
    for (const k of UTM_ID_KEYS) out[k] = String(b[k] || fromUrl[k] || '').trim().slice(0, 255);
    out.fbclid = String(findFbclid(b) || fromUrl.fbclid || '').slice(0, 512);
    out.fb_adid = adIdFromFbclid(out.fbclid) || (out.fbclid ? '-' : '');
    return out;
  }
  function thaiLookup(u) {
    if (typeof global.__omsLookupAdRef === 'function') return global.__omsLookupAdRef(u);
    if (typeof global.__fbAdRef !== 'function') throw new Error('Chưa nạp hàm tra ID Meta');
    return adRefFromUtm(u, { byId: global.__fbAdRef });
  }
  // Ghi kết quả tra cho các đơn khớp where; tra không ra vẫn ghi fb_ref_at để không tra lại mãi
  async function saveThaiAdRef(where, params, ref) {
    const p = await db();
    const [r] = await p.query(`UPDATE th_orders SET fb_campaign_id=?, fb_campaign_name=?, fb_adset_id=?, fb_adset_name=?,
      fb_ad_id=?, fb_ref_src='', fb_ref_at=UTC_TIMESTAMP() WHERE ${where}`,
      [ref.campaign_id || '', (ref.campaign_name || '').slice(0, 255), ref.adset_id || '',
       (ref.adset_name || '').slice(0, 255), ref.ad_id || '', ...params]);
    return r.affectedRows || 0;
  }
  async function thaiAdRefOne(id, u) {
    if (!id || todayVN() < AD_REF_FROM) return;
    if (!hasUtm(u)) return saveThaiAdRef('id=?', [id], {});
    await saveThaiAdRef('id=?', [id], await thaiLookup(u));
  }
  // OMS vừa học / thêm tay cặp adid → quảng cáo: ghép ngay đơn Thái mang adid đó (gọi từ regroupAdid ở oms.js)
  global.__thaiRegroupAdid = (adid, ref, oldAd) => {
    if (!ref?.campaign_id) return null;
    const noUtmId = UTM_ID_KEYS.map(k => `${k} NOT REGEXP '^[0-9]{10,}$'`).join(' AND ');
    return saveThaiAdRef(`ngay_ve >= ? AND fb_adid=? AND (fb_campaign_id='' OR fb_ref_src='trang'${oldAd ? ` OR (fb_ad_id=? AND ${noUtmId})` : ''})`,
      [AD_REF_FROM, adid, ...(oldAd ? [oldAd] : [])], ref);
  };
  // Đơn về trước khi có cột: lấy UTM / fbclid từ nguon_url; không có gì để tra thì đánh dấu đã tra
  async function fillThaiAdFields() {
    const p = await db();
    const [rows] = await p.query(`SELECT id, nguon_url FROM th_orders WHERE ngay_ve >= ? AND fb_ref_at IS NULL
      AND NOT ${HAS_AD_SQL} LIMIT 5000`, [AD_REF_FROM]);
    for (const r of rows) {
      const ad = adFieldsOf({}, r.nguon_url);
      if (hasUtm(ad)) {
        await p.query('UPDATE th_orders SET utm_campaign=?, utm_medium=?, utm_term=?, utm_content=?, fbclid=?, fb_adid=? WHERE id=?',
          [ad.utm_campaign, ad.utm_medium, ad.utm_term, ad.utm_content, ad.fbclid, ad.fb_adid, r.id]);
      } else await p.query('UPDATE th_orders SET fb_ref_at=UTC_TIMESTAMP() WHERE id=?', [r.id]);
    }
    return rows.length;
  }
  // Tra cho đơn chưa tra (lúc về tra lỗi) + đơn 14 ngày gần đây chưa ra chiến dịch (tra lại mỗi 6 giờ).
  // Gom theo bộ UTM → mỗi bộ tra 1 lần. all: tra lại mọi đơn từ AD_REF_FROM.
  let fixingThai = false;
  async function fixThaiAdRefs(all = false) {
    if (fixingThai) return { busy: true };
    fixingThai = true;
    try {
      const dien = await fillThaiAdFields();
      const p = await db();
      const cond = all ? '1=1' : `(fb_ref_at IS NULL OR (fb_campaign_id='' AND fb_ref_at < UTC_TIMESTAMP() - INTERVAL 6 HOUR
        AND ngay_ve > CURDATE() - INTERVAL 14 DAY))`;
      const [rows] = await p.query(`SELECT utm_campaign, utm_medium, utm_term, utm_content, fbclid, COUNT(*) AS don
        FROM th_orders WHERE ngay_ve >= ? AND ${HAS_AD_SQL} AND ${cond}
        GROUP BY utm_campaign, utm_medium, utm_term, utm_content, fbclid ORDER BY MAX(ngay_ve) DESC LIMIT 300`, [AD_REF_FROM]);
      const out = { dien, bo: rows.length, ra: 0, khongRa: 0, don: 0 };
      for (const r of rows) {
        let ref;
        try { ref = await thaiLookup(r); }
        catch (e) { out.dung = e.message; break; } // rate limit / mạng: dừng, lần chạy sau tra tiếp
        await saveThaiAdRef('ngay_ve >= ? AND utm_campaign<=>? AND utm_medium<=>? AND utm_term<=>? AND utm_content<=>? AND fbclid<=>?',
          [AD_REF_FROM, r.utm_campaign, r.utm_medium, r.utm_term, r.utm_content, r.fbclid], ref);
        if (ref.campaign_id) out.ra++; else out.khongRa++;
        out.don += Number(r.don) || 0;
      }
      out.theoTrang = await guessThaiLanding().catch(e => { out.loiTheoTrang = e.message; return 0; });
      return out;
    } finally { fixingThai = false; }
  }
  // Đơn Thái ghép chắc chắn → lịch sử trang đích của dự phòng ghép theo trang (oms.js landingHist)
  global.__thaiLandingRows = async () => {
    const p = await db();
    const [rows] = await p.query(`SELECT nguon_url AS url, fb_campaign_id, fb_adset_id FROM th_orders WHERE ngay_ve >= ?
      AND fb_campaign_id!='' AND fb_ref_src='' AND nguon_url!=''`, [AD_REF_FROM]);
    return rows;
  };
  // Dự phòng ghép theo trang đích + NV cho đơn Thái có fbclid mà tra không ra (xem guessLandingRefs ở oms.js)
  async function guessThaiLanding() {
    if (typeof global.__omsLandingGuess !== 'function') return 0;
    const p = await db();
    const [rows] = await p.query(`SELECT id, nguon_url, nhan_vien, DATE_FORMAT(ngay_ve, '%Y-%m-%d') AS d FROM th_orders
      WHERE ngay_ve >= ? AND ngay_ve > CURDATE() - INTERVAL 14 DAY AND fb_campaign_id='' AND fb_ref_at IS NOT NULL
      AND fbclid!='' AND nguon_url!='' AND nhan_vien!='' ORDER BY id DESC LIMIT 500`, [AD_REF_FROM]);
    let n = 0;
    for (const r of rows) {
      const ref = await global.__omsLandingGuess({ url: r.nguon_url, nv: r.nhan_vien, day: r.d });
      if (!ref) continue;
      await p.query(`UPDATE th_orders SET fb_campaign_id=?, fb_campaign_name=?, fb_adset_id=?, fb_adset_name=?, fb_ad_id='',
        fb_ref_src='trang', fb_ref_at=UTC_TIMESTAMP() WHERE id=? AND fb_campaign_id=''`,
        [ref.campaign_id, ref.campaign_name.slice(0, 255), ref.adset_id || '', (ref.adset_name || '').slice(0, 255), r.id]);
      n++;
    }
    return n;
  }
  setTimeout(function loop() {
    fixThaiAdRefs().catch(e => console.error('[thailand] fixThaiAdRefs:', e.message));
    setTimeout(loop, 30 * 60 * 1000);
  }, 90 * 1000);

  // Thống kê như global.__omsAdStats (cùng dạng dòng). Đơn Huỷ không tính (như báo cáo MKT Thái). Không có
  // chốt / doanh thu (tiền THB, trang Ads không hiện). nv_marketing = nhân viên của đơn Thái.
  global.__thaiAdStats = async (since, until) => {
    const tu = since < AD_REF_FROM ? AD_REF_FROM : since;
    if (tu > until) return { tu, rows: [] };
    const p = await db();
    const [rows] = await p.query(`SELECT fb_campaign_id, MAX(fb_campaign_name) AS campaign_name,
      fb_adset_id, MAX(fb_adset_name) AS adset_name, nhan_vien AS nv_marketing, COUNT(*) AS don,
      SUM(CASE WHEN fb_ref_at IS NULL AND ${HAS_AD_SQL} THEN 1 ELSE 0 END) AS dangTra
      FROM th_orders WHERE ngay_ve >= ? AND ngay_ve <= ? AND trang_thai NOT IN ('Huỷ','CANCEL')
      GROUP BY fb_campaign_id, fb_adset_id, nhan_vien`, [tu, until]);
    return { tu, rows: rows.map(r => ({ ...r, don: +r.don || 0, chot: 0, khongMua: 0, doanhThu: 0, dangTra: +r.dangTra || 0 })) };
  };
  // adid của đơn Thái chưa ra chiến dịch → danh sách "chưa ghép" ở /oms-adid.html
  global.__thaiAdidPending = async () => {
    const p = await db();
    const [rows] = await p.query(`SELECT fb_adid AS adid, COUNT(*) AS don,
      CONCAT(DATE_FORMAT(MIN(ngay_ve), '%Y-%m-%d'), 'T00:00:00+07:00') AS tu,
      CONCAT(DATE_FORMAT(MAX(ngay_ve), '%Y-%m-%d'), 'T00:00:00+07:00') AS den,
      MAX(nguon_url) AS url_page, GROUP_CONCAT(DISTINCT nhan_vien SEPARATOR ', ') AS nv
      FROM th_orders WHERE ngay_ve >= ? AND fb_adid NOT IN ('', '-') AND fb_campaign_id=''
      GROUP BY fb_adid ORDER BY den DESC LIMIT 300`, [AD_REF_FROM]);
    return rows.map(r => ({ ...r, don: +r.don || 0 }));
  };
  // Admin: chẩn đoán đơn Thái theo SĐT / chạy tra tay (?all=1 tra lại hết từ AD_REF_FROM)
  app.get('/thailand/api/ad-ref-debug', thaiAuth, wrap(async (req, res) => {
    if (!thaiWho(req).isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const p = await db();
    const [rows] = await p.query(`SELECT id, ngay_ve, nhan_vien, nguon_url, utm_campaign, utm_medium, utm_term, utm_content, fbclid,
      fb_adid, fb_campaign_id, fb_campaign_name, fb_adset_id, fb_adset_name, fb_ad_id, fb_ref_src, fb_ref_at
      FROM th_orders WHERE sdt=? ORDER BY id DESC LIMIT 3`, [String(req.query.sdt || '').trim()]);
    const out = [];
    for (const r of rows) out.push({ ...r, adidTuFbclid: adIdFromFbclid(r.fbclid) || null,
      traLai: await thaiLookup(r).catch(e => ({ loi: e.message })) });
    res.json(out);
  }));
  app.get('/thailand/api/fix-ad-refs', thaiAuth, wrap(async (req, res) => {
    if (!thaiWho(req).isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    res.json({ ok: true, ketqua: await fixThaiAdRefs(req.query.all === '1') });
  }));

  // Xem log webhook (admin) — để chẩn đoán Ladipage gửi gì
  app.get('/thailand/api/webhook-log', thaiAuth, (req, res) => {
    try {
      const logFile = (process.env.DATA_DIR || '.') + '/thailand-webhook.log';
      const data = fs.readFileSync(logFile, 'utf8');
      const lines = data.trim().split('\n').slice(-20).map(l => { try { return JSON.parse(l); } catch { return l; } });
      res.json({ ok: true, count: lines.length, logs: lines });
    } catch (e) {
      res.json({ ok: true, count: 0, logs: [], message: 'Chưa có log nào (Ladipage chưa gọi webhook lần nào)' });
    }
  });

  // ====================== KHÔI PHỤC ĐƠN ĐÃ XOÁ TỪ LOG WEBHOOK (admin) ======================
  // Xoá đơn là DELETE thật. thailand-webhook.log giữ mọi lần Ladipage gửi đơn → dựng lại đơn như webhook
  // (webhookRow). Đơn "mất" = theo từng SĐT (9 số cuối) + ngày về: số lần trong log nhiều hơn số đơn trong DB.
  // Không lấy lại được trạng thái / ghi chú / sửa đổi sau đó, không có đơn nhập tay. Trang: /thailand/khoi-phuc.
  const phoneKey = s => String(s || '').replace(/\D/g, '').slice(-9);
  const vnDateOf = iso => new Date(new Date(iso).getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
  async function missingFromLog(since, until) {
    const logFile = (process.env.DATA_DIR || '.') + '/thailand-webhook.log';
    let text = '';
    try { text = fs.readFileSync(logFile, 'utf8'); } catch { return { ok: false, message: 'Không đọc được thailand-webhook.log' }; }
    const entries = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (!e || !e.at || !e.body) continue;
      const day = vnDateOf(e.at);
      if (day < since || day > until) continue;
      const row = await webhookRow(e.body, day);
      if (!row) continue;
      entries.push({ id: e.at + '|' + phoneKey(row.phone), at: e.at, key: phoneKey(row.phone) + '|' + day, row });
    }
    const p = await db();
    const [dbRows] = await p.query(`SELECT id, sdt, DATE_FORMAT(ngay_ve, '%Y-%m-%d') AS d FROM th_orders WHERE ngay_ve BETWEEN ? AND ?`, [since, until]);
    const dbCount = {};
    for (const r of dbRows) { const k = phoneKey(r.sdt) + '|' + r.d; dbCount[k] = (dbCount[k] || 0) + 1; }
    // Mỗi khoá: các lần đầu trong log coi như đơn còn trong DB, phần dư là đơn mất
    const seen = {};
    const missing = [];
    for (const e of entries) {
      seen[e.key] = (seen[e.key] || 0) + 1;
      if (seen[e.key] > (dbCount[e.key] || 0)) missing.push(e);
    }
    // SĐT còn đơn khác (ngày khác) trong DB → cảnh báo có thể đơn bị sửa ngày / SĐT chứ không bị xoá
    const phones = [...new Set(missing.map(e => e.row.phone).filter(Boolean))];
    const other = {};
    if (phones.length) {
      const [o] = await p.query(`SELECT id, sdt, DATE_FORMAT(ngay_ve, '%Y-%m-%d') AS d FROM th_orders WHERE sdt IN (?) ORDER BY id DESC`, [phones]);
      for (const r of o) (other[phoneKey(r.sdt)] = other[phoneKey(r.sdt)] || []).push('#' + r.id + ' ' + r.d);
    }
    return { ok: true, tongLog: entries.length, missing: missing.map(e => ({ ...e, donKhac: other[phoneKey(e.row.phone)] || [] })) };
  }
  function restoreRange(q) {
    const re = /^\d{4}-\d{2}-\d{2}$/;
    const until = re.test(q.until || '') ? q.until : todayVN();
    const since = re.test(q.since || '') ? q.since : new Date(Date.now() + 7 * 3600e3 - 30 * 86400e3).toISOString().slice(0, 10);
    return { since, until };
  }
  app.get('/thailand/api/khoi-phuc', thaiAuth, wrap(async (req, res) => {
    if (!thaiWho(req).isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const { since, until } = restoreRange(req.query);
    const r = await missingFromLog(since, until);
    if (!r.ok) return res.json(r);
    res.json({ ok: true, since, until, tongLog: r.tongLog, don: r.missing.map(e => ({
      id: e.id, at: e.at, ngay_ve: e.row.ngayVe, ho_ten: e.row.name, sdt: e.row.phone, dia_chi: e.row.address,
      combo: e.row.message, so_luong: e.row.soLuong, gia_thb: e.row.gia, nhan_vien: e.row.nhanVien,
      ma_mau: e.row.maMau, quoc_gia: e.row.quocGia, nguon_url: e.row.nguonUrl, don_khac: e.donKhac })) });
  }));
  let restoring = false;
  app.post('/thailand/api/khoi-phuc', thaiAuth, express.json(), wrap(async (req, res) => {
    if (!thaiWho(req).isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const ids = new Set(Array.isArray(req.body && req.body.ids) ? req.body.ids.map(String) : []);
    if (!ids.size) return res.json({ ok: false, message: 'Chưa chọn đơn' });
    if (restoring) return res.json({ ok: false, message: 'Đang khôi phục, thử lại sau ít giây' });
    restoring = true;
    try {
      const { since, until } = restoreRange(req.body || {});
      // Tính lại ngay trước khi ghi: đơn đã khôi phục (hoặc đã có lại) thì không còn trong danh sách → không ghi trùng
      const r = await missingFromLog(since, until);
      if (!r.ok) return res.json(r);
      const p = await db();
      const [[tz]] = await p.query('SELECT TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS off');
      const off = Number(tz && tz.off) || 0;
      const done = [];
      for (const e of r.missing) {
        if (!ids.has(e.id)) continue;
        const createdAt = new Date(new Date(e.at).getTime() + off * 1000).toISOString().slice(0, 19).replace('T', ' ');
        const vn = new Date(new Date(e.at).getTime() + 7 * 3600e3).toISOString();
        const ghiChu = 'Khôi phục từ log webhook (đơn về ' + vn.slice(11, 16) + ' ' + vn.slice(8, 10) + '/' + vn.slice(5, 7) + ')';
        done.push(await insertWebhookRow(e.row, { ghiChu, createdAt }));
      }
      console.log('[thailand] khôi phục từ log:', done.length, 'đơn, id mới', done.join(','));
      res.json({ ok: true, soDon: done.length, idMoi: done });
    } finally { restoring = false; }
  }));
  app.get('/thailand/khoi-phuc', thaiAuth, (req, res) => {
    if (!thaiWho(req).isAdmin) return res.status(403).send('Chỉ admin');
    res.type('html').send(restoreHtml());
  });

  // ====================== ĐĂNG NHẬP RIÊNG CHO THAILAND ======================
  app.get('/thailand/login', (req, res) => {
    res.type('html').send(loginHtml());
  });
  app.post('/thailand/login', express.urlencoded({ extended: true }), (req, res) => {
    const { user, pass } = req.body || {};
    const okUser = process.env.TH_ADMIN_USER || 'admin';
    const okPass = process.env.TH_ADMIN_PASS || '';
    if (user === okUser && pass === okPass && okPass) {
      req.session.thAuth = true;
      // Lưu session XONG rồi mới chuyển trang (tránh mất phiên do redirect quá sớm)
      return req.session.save(() => res.redirect('/thailand'));
    }
    res.type('html').send(loginHtml('Sai tài khoản hoặc mật khẩu'));
  });
  app.get('/thailand/logout', (req, res) => {
    if (req.session) req.session.thAuth = false;
    res.redirect('/thailand/login');
  });

  // ====================== API DỮ LIỆU (cần đăng nhập) ======================
  // Danh sách đơn + lọc + tìm kiếm
  app.get('/thailand/api/orders', thaiAuth, wrap(async (req, res) => {
    const p = await db();
    const { isAdmin, myName } = thaiWho(req);
    const { tu, den, nv, tt, q, day, sp, qg } = req.query;
    const where = [], args = [];
    if (tu) { where.push('ngay_ve >= ?'); args.push(tu); }
    if (den) { where.push('ngay_ve <= ?'); args.push(den); }
    // Lọc theo quốc gia
    if (qg) { where.push('quoc_gia = ?'); args.push(qg); }
    // Nhân viên: CHỈ xem đơn của chính mình (theo tên). Admin: xem tất cả + lọc tuỳ chọn.
    if (!isAdmin) {
      where.push('nhan_vien = ?'); args.push(myName || '\u0000'); // nếu không có tên → không thấy đơn nào
    } else if (nv) {
      where.push('nhan_vien = ?'); args.push(nv);
    }
    if (tt) { where.push('trang_thai = ?'); args.push(tt); }
    if (day === 'done') { where.push('da_day = 1'); }
    else if (day === 'pending') { where.push('(da_day = 0 OR da_day IS NULL)'); }
    // Lọc theo sản phẩm (mã mẫu mã)
    if (sp) { where.push('ma_mau = ?'); args.push(sp); }
    if (q) { where.push('(ho_ten LIKE ? OR sdt LIKE ? OR dia_chi LIKE ?)'); const like = '%' + q + '%'; args.push(like, like, like); }
    const wsql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const [rows] = await p.query(`SELECT *, DATE_FORMAT(ngay_ve, '%Y-%m-%d') AS ngay_ve_str FROM th_orders ${wsql} ORDER BY id DESC LIMIT 2000`, args);
    // Danh sách nhân viên (chỉ admin cần, để lọc)
    let nhanViens = [];
    if (isAdmin) {
      const [nvRows] = await p.query(`SELECT DISTINCT nhan_vien FROM th_orders WHERE nhan_vien <> '' ORDER BY nhan_vien`);
      nhanViens = nvRows.map(r => r.nhan_vien);
    }
    // Danh sách sản phẩm từ DB (kèm quốc gia để lọc theo nước ở client)
    const [prodRows] = await p.query('SELECT ma_mau, ten_sp, quoc_gia FROM th_products WHERE active = 1 ORDER BY ma_mau');
    const dsMau = prodRows.map(r => r.ma_mau);
    const dsProducts = prodRows;
    // Danh sách combo cho modal thêm đơn
    const [comboRows] = await p.query('SELECT id, ma_mau, ten_combo, so_luong, gia_thb FROM th_combos WHERE active = 1 ORDER BY ma_mau, gia_thb');
    // Danh sách quốc gia (để dựng dropdown lọc + tab)
    const dsCountries = Object.entries(COUNTRIES).map(([code, c]) => ({ code, ten: c.ten, flag: c.flag, prefix: c.prefix }));
    res.json({ ok: true, orders: rows, nhanViens, trangThais: TRANG_THAI, dsMau, dsProducts, dsCombos: comboRows, dsCountries, defaultCountry: DEFAULT_COUNTRY, maMauDefault: TDFFM_MA_MAU, isAdmin, myName });
  }));

  // Cập nhật 1 đơn (trạng thái, nhân viên, hoặc sửa thông tin)
  app.post('/thailand/api/order/update', thaiAuth, express.json(), wrap(async (req, res) => {
    const { id, field, value } = req.body || {};
    if (!id || !field) return res.json({ ok: false, message: 'Thiếu id hoặc field' });
    const allowed = ['trang_thai', 'nhan_vien', 'ho_ten', 'sdt', 'dia_chi', 'so_luong', 'gia_thb', 'ghi_chu', 'ngay_ve', 'ma_mau', 'ma_kh'];
    if (!allowed.includes(field)) return res.json({ ok: false, message: 'Field không hợp lệ' });
    if (field === 'trang_thai' && !TRANG_THAI.includes(value)) return res.json({ ok: false, message: 'Trạng thái không hợp lệ' });
    const p = await db();
    await p.query(`UPDATE th_orders SET ${field} = ? WHERE id = ?`, [value, id]);
    res.json({ ok: true });
  }));

  // Thêm đơn thủ công
  app.post('/thailand/api/order/add', thaiAuth, express.json(), wrap(async (req, res) => {
    const b = req.body || {};
    const { soLuong, gia } = parseCombo(b.combo || '');
    const maMau = b.ma_mau || TDFFM_MA_MAU;
    const qg = COUNTRIES[b.quoc_gia] ? b.quoc_gia : DEFAULT_COUNTRY;
    const p = await db();
    await p.query(
      `INSERT INTO th_orders (ngay_ve, ho_ten, sdt, dia_chi, combo, so_luong, gia_thb, nhan_vien, trang_thai, ma_mau, quoc_gia)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [b.ngay_ve || todayVN(), b.ho_ten || '', b.sdt || '', b.dia_chi || '',
       b.combo || '', b.so_luong || soLuong, b.gia_thb || gia, b.nhan_vien || '', b.trang_thai || 'Mới về', maMau, qg]
    );
    res.json({ ok: true });
  }));

  // Xoá đơn
  app.post('/thailand/api/order/delete', thaiAuth, express.json(), wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    if (!isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ quản trị viên mới được xoá đơn' });
    // Nhận 1 đơn ({id}) hoặc nhiều đơn ({ids: [...]}, nút "Xoá đã chọn")
    const b = req.body || {};
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : [b.id]).map(Number).filter(n => Number.isInteger(n) && n > 0))];
    if (!ids.length) return res.json({ ok: false, message: 'Thiếu id' });
    if (ids.length > 1000) return res.json({ ok: false, message: 'Mỗi lần xoá tối đa 1000 đơn' });
    const p = await db();
    const [r] = await p.query(`DELETE FROM th_orders WHERE id IN (?)`, [ids]);
    res.json({ ok: true, deleted: r && r.affectedRows != null ? r.affectedRows : ids.length });
  }));

  // Ngày hôm nay theo giờ Việt Nam (UTC+7), dạng YYYY-MM-DD
  function todayVN() {
    return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
  }

  // ====================== ĐẨY ĐƠN SANG HẬU CẦN (tdffm.com) ======================
  function yyyymmdd(d) {
    const x = d || new Date();
    const vn = new Date(x.getTime() + 7 * 3600 * 1000);
    return vn.toISOString().slice(0, 10).replace(/-/g, '');
  }

  // Đẩy 1 hoặc nhiều đơn (theo danh sách id) sang hậu cần
  app.post('/thailand/api/push', thaiAuth, express.json(), wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    if (!isAdmin) return res.json({ ok: false, message: 'Chỉ quản trị viên mới được đẩy đơn sang hậu cần' });
    const { ids } = req.body || {};
    if (!Array.isArray(ids) || !ids.length) return res.json({ ok: false, message: 'Chưa chọn đơn nào' });

    const p = await db();
    const placeholders = ids.map(() => '?').join(',');
    const [rows] = await p.query(`SELECT * FROM th_orders WHERE id IN (${placeholders})`, ids);
    if (!rows.length) return res.json({ ok: false, message: 'Không tìm thấy đơn' });

    // Nhóm đơn theo QUỐC GIA — mỗi nước đẩy riêng bằng x-public-key của nước đó
    const byCountry = {};
    for (const o of rows) {
      const cc = COUNTRIES[o.quoc_gia] ? o.quoc_gia : DEFAULT_COUNTRY;
      (byCountry[cc] = byCountry[cc] || []).push(o);
    }

    const pushedIds = [];
    const errors = [];
    for (const [cc, list] of Object.entries(byCountry)) {
      const cinfo = getCountry(cc);
      const pushKey = cinfo.pushKey;
      if (!pushKey) { errors.push('Nước ' + cinfo.ten + ': chưa cấu hình khoá đẩy (TDFFM_KEY' + (cc === 'thai' ? '' : '_' + cc.toUpperCase()) + ')'); continue; }

      const exportData = list.map(o => {
        const sl = Number(o.so_luong) || 0;
        return {
          '*Mã khách hàng': cinfo.maKH,
          '*Tên khách hàng ': o.ho_ten || '',
          '*SĐT khách hàng ': o.sdt || '',
          '*Địa chỉ giao hàng ': o.dia_chi || '',
          'Ghi chú': '',
          '*Tiền COD': Number(o.gia_thb) || 0,
          'Hình thức thanh toán': 'COD',
          '*Tiền cọc từ khách ': 0,
          '*Mã mẫu mã': o.ma_mau || TDFFM_MA_MAU,
          'Loại hình sản phẩm': '',
          '*Số lượng ': sl,
          '*Mua bảo hiểm': 'Không',
          '*Cần sale bán hàng': 'NEED_SALE',
          'Tỉnh thành': '',
          'Quận huyện': '',
          'Phường xã': '',
          'Mã bưu chính': '',
          'Sale khách hàng': '',
          'Nguồn data': '',
          // KHÔNG đẩy tên marketing sang hậu cần: hậu cần không cần field này và sẽ báo lỗi
          // "Customer marketing ... is not valid." nếu tên không khớp danh sách của họ.
          // Tên marketing chỉ dùng để theo dõi nội bộ trên ads.tdmjsc.com.
          'Marketing': '',
          'Sale chốt đơn': '',
          'Mã vận đơn khách hàng': '',
          'Link nhãn vận đơn': '',
        };
      });
      const payloadObj = { createDate: yyyymmdd(), exportData };
      try {
        const logFile = (process.env.DATA_DIR || '.') + '/thailand-push.log';
        fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), country: cc, sent: payloadObj }) + '\n');
      } catch (e) {}

      let result, rawResp = '';
      try {
        const resp = await fetch(TDFFM_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-public-key': pushKey },
          body: JSON.stringify(payloadObj),
        });
        rawResp = await resp.text();
        try { result = JSON.parse(rawResp); } catch { result = {}; }
        try {
          const logFile = (process.env.DATA_DIR || '.') + '/thailand-push.log';
          fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), country: cc, response: rawResp }) + '\n');
        } catch (e) {}
      } catch (e) {
        errors.push('Nước ' + cinfo.ten + ': lỗi gọi API — ' + e.message);
        continue;
      }
      if (result && result.errors) {
        errors.push('Nước ' + cinfo.ten + ': hậu cần báo lỗi — ' + JSON.stringify(result.errors));
        continue;
      }
      // Đẩy nhóm này thành công → đánh dấu
      const okIds = list.map(o => o.id);
      const ph = okIds.map(() => '?').join(',');
      await p.query(`UPDATE th_orders SET da_day = 1, ngay_day = NOW() WHERE id IN (${ph})`, okIds);
      pushedIds.push(...okIds);
    }

    if (!pushedIds.length) {
      return res.json({ ok: false, message: errors.join(' · ') || 'Không đẩy được đơn nào' });
    }
    const msg = 'Đã đẩy ' + pushedIds.length + ' đơn' + (errors.length ? ' (một số lỗi: ' + errors.join(' · ') + ')' : '');
    res.json({ ok: true, count: pushedIds.length, message: msg });
  }));

  // Xem log đẩy đơn (admin) — chẩn đoán payload gửi đi + phản hồi
  app.get('/thailand/api/push-log', thaiAuth, (req, res) => {
    try {
      const logFile = (process.env.DATA_DIR || '.') + '/thailand-push.log';
      const data = fs.readFileSync(logFile, 'utf8');
      const lines = data.trim().split('\n').slice(-6).map(l => { try { return JSON.parse(l); } catch { return l; } });
      res.json({ ok: true, logs: lines });
    } catch (e) {
      res.json({ ok: true, logs: [], message: 'Chưa có log' });
    }
  });

  // CHẨN ĐOÁN đơn trùng — xem hệ thống "nhìn" thấy gì để so trùng
  // Mở: /thailand/api/dup-debug?sdt=0862669202  (hoặc để trống xem 30 đơn mới nhất chưa đẩy)
  app.get('/thailand/api/dup-debug', thaiAuth, wrap(async (req, res) => {
    const p = await db();
    const { sdt } = req.query;
    let sql = `SELECT id, ho_ten, sdt, nhan_vien, da_day,
      DATE_FORMAT(ngay_ve, '%Y-%m-%d') AS ngay_ve,
      DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS created_at,
      trang_thai
      FROM th_orders`;
    const args = [];
    if (sdt) { sql += ` WHERE REPLACE(REPLACE(sdt,' ',''),'-','') LIKE ?`; args.push('%' + String(sdt).replace(/\D/g, '') + '%'); }
    sql += ` ORDER BY id DESC LIMIT 30`;
    const [rows] = await p.query(sql, args);
    // Chuẩn hoá + đánh dấu trùng (chỉ trong đơn chưa đẩy) để bạn thấy rõ
    const normP = s => String(s == null ? '' : s).replace(/\D/g, '');
    const dstr = v => String(v || '').slice(0, 10);
    const dd = (a, b) => (!a || !b) ? 999 : Math.abs((new Date(a + 'T00:00:00') - new Date(b + 'T00:00:00')) / 86400000);
    const pending = rows.filter(o => Number(o.da_day) !== 1);
    const dupPairs = [];
    for (let i = 0; i < pending.length; i++)
      for (let j = i + 1; j < pending.length; j++) {
        const a = pending[i], b = pending[j];
        const samePhone = normP(a.sdt) && normP(a.sdt) === normP(b.sdt);
        const sameNv = (a.nhan_vien || '').trim() === (b.nhan_vien || '').trim();
        const diff = dd(dstr(a.ngay_ve), dstr(b.ngay_ve));
        if (samePhone) dupPairs.push({ id_a: a.id, id_b: b.id, samePhone, sameNv, nv_a: a.nhan_vien, nv_b: b.nhan_vien, ngay_a: a.ngay_ve, ngay_b: b.ngay_ve, cachNgay: diff, LA_TRUNG: samePhone && sameNv && diff <= 1 });
      }
    res.json({ ok: true, tongDon: rows.length, donChuaDay: pending.length, orders: rows, capTrungSDT: dupPairs });
  }));

  // Thống kê doanh thu theo nhân viên
  app.get('/thailand/api/stats', thaiAuth, wrap(async (req, res) => {
    const p = await db();
    const { isAdmin, myName } = thaiWho(req);
    const { tu, den } = req.query;
    const where = [], args = [];
    if (tu) { where.push('ngay_ve >= ?'); args.push(tu); }
    if (den) { where.push('ngay_ve <= ?'); args.push(den); }
    // Nhân viên: chỉ thống kê đơn của mình
    if (!isAdmin) { where.push('nhan_vien = ?'); args.push(myName || '\u0000'); }
    const wsql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const [rows] = await p.query(`
      SELECT nhan_vien,
        COUNT(*) AS so_don,
        SUM(CASE WHEN trang_thai='Thành công' THEN 1 ELSE 0 END) AS don_thanh_cong,
        SUM(CASE WHEN trang_thai='Thành công' THEN gia_thb ELSE 0 END) AS doanh_thu_thb,
        SUM(so_luong) AS tong_sl
      FROM th_orders ${wsql}
      GROUP BY nhan_vien ORDER BY doanh_thu_thb DESC`, args);
    res.json({ ok: true, stats: rows });
  }));

  // ====== Đếm số đơn Thái Lan theo nhân viên (cho trang Marketing chính server.js gọi) ======
  // Đếm tất cả đơn phát sinh trong kỳ, chỉ trừ đơn Huỷ.
  // Trả về theo nhân viên: { soDon, doanhThuThb } — số đơn Thái (không tính huỷ)
  // và doanh thu THB (cùng tập đơn) để trang Marketing quy đổi sang VND.
  async function countThaiOrdersByEmployee(since, until) {
    const p = await db();
    const [rows] = await p.query(
      `SELECT nhan_vien, COUNT(*) AS so_don, COALESCE(SUM(gia_thb),0) AS doanh_thu_thb
       FROM th_orders
       WHERE ngay_ve >= ? AND ngay_ve <= ?
         AND trang_thai NOT IN ('Huỷ','CANCEL')
       GROUP BY nhan_vien`,
      [since, until]
    );
    const norm = s => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');
    const out = {};
    for (const r of rows) {
      const key = norm(r.nhan_vien || '');
      if (!key) continue;
      if (!out[key]) out[key] = { soDon: 0, doanhThuThb: 0 };
      out[key].soDon += Number(r.so_don) || 0;
      out[key].doanhThuThb += Number(r.doanh_thu_thb) || 0;
    }
    return out;
  }
  if (typeof exposeCounter === 'function') {
    exposeCounter(countThaiOrdersByEmployee);
  }
  // Đơn Thái ĐÃ CHỐT theo ngày về × NV (Thưởng MKT, mốc đơn chốt / ngày; người dùng 15/12/2026: "sale đã xác nhận trở đi").
  // → { 'YYYY-MM-DD': { 'tên NV': số đơn } }
  global.__thaiChotTheoNgay = async (since, until) => {
    const p = await db();
    const [rows] = await p.query(
      `SELECT DATE_FORMAT(ngay_ve, '%Y-%m-%d') AS d, nhan_vien, COUNT(*) AS n FROM th_orders
       WHERE ngay_ve >= ? AND ngay_ve <= ? AND trang_thai IN (${THAI_CHOT.map(() => '?').join(',')})
       GROUP BY d, nhan_vien`, [since, until, ...THAI_CHOT]);
    const out = {};
    for (const r of rows) { const nv = String(r.nhan_vien || '').trim(); if (r.d && nv) (out[r.d] ||= {})[nv] = ((out[r.d] || {})[nv] || 0) + (Number(r.n) || 0); }
    return out;
  };

  // Đơn Thái theo ngày về × mã SP Thái (mã đầu tiên của ma_mau, trống = TDFFM_MA_MAU) — Thưởng SP PTSP (người dùng 16/12/2026).
  // contact = đơn phát sinh (mọi trạng thái trừ Huỷ, như số đơn Thái ở trang Marketing), chot = THAI_CHOT.
  // → { 'YYYY-MM-DD': { MÃ: { contact, chot } } }
  global.__thaiDonTheoMaSp = async (since, until) => {
    const p = await db();
    const [rows] = await p.query(
      `SELECT DATE_FORMAT(ngay_ve, '%Y-%m-%d') AS d, ma_mau, trang_thai, COUNT(*) AS n FROM th_orders
       WHERE ngay_ve >= ? AND ngay_ve <= ? AND trang_thai NOT IN ('Huỷ','CANCEL')
       GROUP BY d, ma_mau, trang_thai`, [since, until]);
    const out = {};
    for (const r of rows) {
      if (!r.d) continue;
      const ma = (String(r.ma_mau || '').trim() || TDFFM_MA_MAU).split(',').map(s => s.trim().toUpperCase()).filter(Boolean)[0];
      if (!ma) continue;
      const x = ((out[r.d] ||= {})[ma] ||= { contact: 0, chot: 0 });
      const n = Number(r.n) || 0;
      x.contact += n;
      if (THAI_CHOT.includes(r.trang_thai)) x.chot += n;
    }
    return out;
  };

  // ====== MARKETING THÁI LAN: chi tiêu QC (chiến dịch có "Thái Lan") + số đơn/doanh thu từ th_orders ======
  app.get('/thailand/api/mkt-report', thaiAuth, wrap(async (req, res) => {
    const { isAdmin, myName } = thaiWho(req);
    const today = todayVN();
    const since = req.query.since || today;
    const until = req.query.until || since;
    const norm = s => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');

    // (A) Chi tiêu QC Meta — lọc chiến dịch Thái (mã "TL" hoặc "thailan" trong tên)
    const spend = {}; // { tênNV: tổng chi tiêu }
    try {
      if (typeof getCampaigns === 'function') {
        const campaigns = await getCampaigns(since, until);
        for (const c of campaigns) {
          if (!isThaiCampaign(c.name)) continue;
          const emp = c.employee || '';
          if (!emp || norm(emp) === 'chưa xác định') continue;
          const s = (c.daily || []).reduce((t, d) => t + (Number(d.spent) || 0), 0);
          spend[emp] = (spend[emp] || 0) + s;
        }
      }
    } catch (e) {}
    const TAX = 1 + (typeof QC_TAX === 'number' ? QC_TAX : 0.11);

    // (B) Số đơn + doanh thu từ th_orders, gom theo nhân viên (trong khoảng ngày)
    // Lấy TỪNG đơn (không GROUP BY) để loại đơn trùng SĐT trong 2 ngày trước khi cộng
    const p = await db();
    const [rawOrders] = await p.query(`
      SELECT id, nhan_vien, sdt, DATE_FORMAT(ngay_ve, '%Y-%m-%d') AS ngay_ve, so_luong, gia_thb, created_at, da_day
      FROM th_orders
      WHERE ngay_ve >= ? AND ngay_ve <= ?
        AND trang_thai NOT IN ('Huỷ','CANCEL')
      ORDER BY ngay_ve ASC, id ASC`, [since, until]);

    // ---- Loại đơn trùng: cùng SĐT + cùng nhân viên + ngày về cùng ngày hoặc liền kề (≤1 ngày) ----
    // Giữ đơn PHÁT SINH TRƯỚC. Đơn ĐÃ ĐẨY hậu cần (da_day=1) LUÔN được tính, không loại trùng.
    const normPhoneS = s => String(s == null ? '' : s).replace(/\D/g, '');
    const dateStr = v => { const s = String(v || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ''; };
    const dDiff = (d1, d2) => (!d1 || !d2) ? 999 : Math.abs((new Date(d1 + 'T00:00:00') - new Date(d2 + 'T00:00:00')) / 86400000);
    const kept = []; // đơn được giữ
    const keptPending = []; // chỉ các đơn CHƯA đẩy đã giữ (dùng để so trùng)
    for (const o of rawOrders) {
      // Đơn đã đẩy → luôn giữ, không xét trùng
      if (Number(o.da_day) === 1) { kept.push(o); continue; }
      const ph = normPhoneS(o.sdt);
      const nv = (o.nhan_vien || '').trim();
      const dt = dateStr(o.ngay_ve);
      // So trùng chỉ với các đơn CHƯA đẩy đã giữ trước đó
      const isDup = ph && keptPending.some(k => normPhoneS(k.sdt) === ph && (k.nhan_vien || '').trim() === nv && dDiff(dateStr(k.ngay_ve), dt) <= 1);
      if (!isDup) { kept.push(o); keptPending.push(o); }
    }

    // Gom theo nhân viên từ danh sách đơn đã loại trùng
    const orderAgg = {}; // tênNV -> { so_don, tong_sl, doanh_thu }
    for (const o of kept) {
      const nv = o.nhan_vien || '';
      if (!orderAgg[nv]) orderAgg[nv] = { so_don: 0, tong_sl: 0, doanh_thu: 0 };
      orderAgg[nv].so_don += 1;
      orderAgg[nv].tong_sl += Number(o.so_luong) || 0;
      orderAgg[nv].doanh_thu += Number(o.gia_thb) || 0;
    }
    const orderRows = Object.entries(orderAgg).map(([nhan_vien, v]) => ({ nhan_vien, ...v }));

    // Gộp 2 nguồn theo tên nhân viên
    const map = {}; // tênNV -> dòng
    function ensure(name) {
      const key = norm(name);
      if (!map[key]) map[key] = { name: name || '(không tên)', chiTieu: 0, soDon: 0, doanhThu: 0, tongSL: 0 };
      return map[key];
    }
    for (const [emp, sp] of Object.entries(spend)) {
      ensure(emp).chiTieu += Math.round(sp * TAX);
    }
    for (const r of orderRows) {
      const row = ensure(r.nhan_vien || '');
      row.soDon += Number(r.so_don) || 0;
      row.doanhThu += Number(r.doanh_thu) || 0;
      row.tongSL += Number(r.tong_sl) || 0;
    }

    let rows = Object.values(map);
    // Lọc theo quyền: nhân viên chỉ thấy mình
    if (!isAdmin) rows = rows.filter(r => norm(r.name) === norm(myName));

    // Trừ 15% phí hậu cần khỏi doanh thu (bên hậu cần thu 15% doanh thu Thái)
    const LOGISTICS_FEE = 0.15;
    rows.forEach(r => { r.doanhThu = Math.round((r.doanhThu || 0) * (1 - LOGISTICS_FEE)); });

    // Tính giá đơn (chi tiêu / số đơn) cho mỗi người
    rows.forEach(r => { r.giaDon = r.soDon > 0 ? Math.round(r.chiTieu / r.soDon) : 0; });
    rows.sort((a, b) => (b.doanhThu || 0) - (a.doanhThu || 0));

    // Tổng
    const total = rows.reduce((a, r) => ({
      chiTieu: a.chiTieu + r.chiTieu, soDon: a.soDon + r.soDon,
      doanhThu: a.doanhThu + r.doanhThu, tongSL: a.tongSL + r.tongSL,
    }), { chiTieu: 0, soDon: 0, doanhThu: 0, tongSL: 0 });
    total.giaDon = total.soDon > 0 ? Math.round(total.chiTieu / total.soDon) : 0;

    res.json({ ok: true, since, until, rows, total, isAdmin, lastUpdated: new Date().toISOString() });
  }));

  // Xuất CSV
  app.get('/thailand/api/export', thaiAuth, wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    // Chỉ admin được xuất CSV
    if (!isAdmin) return res.status(403).send('Chỉ quản trị viên mới được xuất CSV');
    const p = await db();
    const [rows] = await p.query(`SELECT * FROM th_orders ORDER BY id DESC LIMIT 10000`);
    const head = ['ID', 'Quốc gia', 'Ngày về', 'Họ tên', 'SĐT', 'Địa chỉ', 'Combo', 'Số lượng', 'Giá THB', 'Mã sản phẩm', 'Nhân viên', 'Trạng thái', 'Ghi chú'];
    // Dùng dấu chấm phẩy (;) — Excel tiếng Việt tự tách thành từng cột
    const SEP = ';';
    const esc = v => {
      let s = String(v == null ? '' : v);
      // SĐT giữ nguyên dạng text (tránh Excel cắt số 0 đầu) bằng cách bọc nháy
      s = s.replace(/"/g, '""');
      return '"' + s + '"';
    };
    const cName = c => (getCountry(c).ten) || c || '';
    let csv = '\uFEFF' + head.map(esc).join(SEP) + '\n';
    for (const r of rows) {
      csv += [r.id, cName(r.quoc_gia||'thai'), (r.ngay_ve||'').toString().slice(0,10), r.ho_ten, r.sdt, r.dia_chi, r.combo, r.so_luong, r.gia_thb, r.ma_mau||'', r.nhan_vien, r.trang_thai, r.ghi_chu].map(esc).join(SEP) + '\n';
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="don-thailand.csv"');
    res.send(csv);
  }));

  // ====================== QUẢN LÝ MÃ MẪU MÃ (SẢN PHẨM) ======================
  // Danh sách sản phẩm
  app.get('/thailand/api/products', thaiAuth, wrap(async (req, res) => {
    const p = await db();
    const [rows] = await p.query('SELECT * FROM th_products WHERE active = 1 ORDER BY ma_mau');
    const dsCountries = Object.entries(COUNTRIES).map(([code, c]) => ({ code, ten: c.ten, flag: c.flag, prefix: c.prefix }));
    res.json({ ok: true, products: rows, dsCountries, defaultCountry: DEFAULT_COUNTRY });
  }));
  // Thêm sản phẩm (chỉ admin) — nhập ĐUÔI mã + chọn nước → tự ghép prefix nước
  app.post('/thailand/api/product/add', thaiAuth, express.json(), wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    if (!isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin mới được thêm sản phẩm' });
    const { ma_mau, ten_sp, quoc_gia } = req.body || {};
    const qg = COUNTRIES[quoc_gia] ? quoc_gia : DEFAULT_COUNTRY;
    const prefix = getCountry(qg).prefix;
    let duoi = (ma_mau || '').trim().toUpperCase();
    if (!duoi) return res.json({ ok: false, message: 'Thiếu mã mẫu mã' });
    // Nếu admin đã gõ sẵn prefix (VD LAO190-GEL) thì giữ nguyên; nếu chỉ gõ đuôi (GEL) thì ghép
    let code;
    if (duoi.includes('-') && /^[A-Z]+\d+-/.test(duoi)) {
      code = duoi; // đã có prefix đầy đủ
    } else {
      code = prefix + '-' + duoi.replace(/^-+/, '');
    }
    const name = (ten_sp || '').trim();
    const p = await db();
    // Nếu mã đã tồn tại (kể cả đã xoá mềm) → kích hoạt lại + cập nhật tên
    const [existing] = await p.query('SELECT id, active FROM th_products WHERE ma_mau = ?', [code]);
    if (existing.length) {
      await p.query('UPDATE th_products SET ten_sp = ?, quoc_gia = ?, active = 1 WHERE ma_mau = ?', [name, qg, code]);
      res.json({ ok: true, ma_mau: code, reactivated: existing[0].active === 0 });
    } else {
      await p.query('INSERT INTO th_products (ma_mau, ten_sp, quoc_gia) VALUES (?, ?, ?)', [code, name, qg]);
      res.json({ ok: true, ma_mau: code });
    }
  }));
  // Sửa tên sản phẩm (chỉ admin)
  app.post('/thailand/api/product/update', thaiAuth, express.json(), wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    if (!isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const { id, ten_sp } = req.body || {};
    if (!id) return res.json({ ok: false, message: 'Thiếu id' });
    const p = await db();
    await p.query('UPDATE th_products SET ten_sp = ? WHERE id = ?', [(ten_sp || '').trim(), id]);
    res.json({ ok: true });
  }));
  // Xoá sản phẩm (soft delete, chỉ admin)
  app.post('/thailand/api/product/delete', thaiAuth, express.json(), wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    if (!isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const { id } = req.body || {};
    if (!id) return res.json({ ok: false, message: 'Thiếu id' });
    const p = await db();
    await p.query('UPDATE th_products SET active = 0 WHERE id = ?', [id]);
    res.json({ ok: true });
  }));

  // ====================== QUẢN LÝ LINK REGISTRY ======================
  // Danh sách link đã đăng ký
  app.get('/thailand/api/links', thaiAuth, wrap(async (req, res) => {
    const p = await db();
    const { isAdmin, myName } = thaiWho(req);
    let rows;
    if (isAdmin) {
      [rows] = await p.query('SELECT * FROM th_link_registry WHERE active = 1 ORDER BY id DESC');
    } else {
      [rows] = await p.query('SELECT * FROM th_link_registry WHERE active = 1 AND nhan_vien = ? ORDER BY id DESC', [myName]);
    }
    // Kèm danh sách sản phẩm (có quốc gia) + danh sách nước để fill dropdown
    const [prods] = await p.query('SELECT ma_mau, ten_sp, quoc_gia FROM th_products WHERE active = 1 ORDER BY ma_mau');
    const dsCountries = Object.entries(COUNTRIES).map(([code, c]) => ({ code, ten: c.ten, flag: c.flag, prefix: c.prefix }));
    res.json({ ok: true, links: rows, products: prods, dsCountries, defaultCountry: DEFAULT_COUNTRY, isAdmin });
  }));
  // Đăng ký link mới (NV tự đăng ký, tên tự gán từ phiên đăng nhập)
  app.post('/thailand/api/link/add', thaiAuth, express.json(), wrap(async (req, res) => {
    const { isAdmin, myName } = thaiWho(req);
    const { url_pattern, ma_mau, ghi_chu, nhan_vien, quoc_gia } = req.body || {};
    if (!url_pattern || !url_pattern.trim()) return res.json({ ok: false, message: 'Thiếu URL link' });
    if (!ma_mau || !ma_mau.trim()) return res.json({ ok: false, message: 'Chưa chọn sản phẩm' });
    const qg = COUNTRIES[quoc_gia] ? quoc_gia : DEFAULT_COUNTRY;
    // Admin có thể chỉ định tên NV, NV thường tự gán tên mình
    const nv = isAdmin ? (nhan_vien || myName || '') : (myName || '');
    const p = await db();
    await p.query(
      'INSERT INTO th_link_registry (url_pattern, ma_mau, nhan_vien, ghi_chu, quoc_gia) VALUES (?, ?, ?, ?, ?)',
      [url_pattern.trim(), ma_mau.trim(), nv, (ghi_chu || '').trim(), qg]
    );
    res.json({ ok: true });
  }));
  // Xoá link (admin xoá bất kỳ, NV chỉ xoá link của mình)
  app.post('/thailand/api/link/delete', thaiAuth, express.json(), wrap(async (req, res) => {
    const { isAdmin, myName } = thaiWho(req);
    const { id } = req.body || {};
    if (!id) return res.json({ ok: false, message: 'Thiếu id' });
    const p = await db();
    if (isAdmin) {
      await p.query('UPDATE th_link_registry SET active = 0 WHERE id = ?', [id]);
    } else {
      await p.query('UPDATE th_link_registry SET active = 0 WHERE id = ? AND nhan_vien = ?', [id, myName]);
    }
    res.json({ ok: true });
  }));

  // ====================== QUẢN LÝ COMBO SẢN PHẨM ======================
  // Danh sách combo (tất cả hoặc lọc theo sản phẩm)
  app.get('/thailand/api/combos', thaiAuth, wrap(async (req, res) => {
    const p = await db();
    const { ma_mau } = req.query;
    let rows;
    if (ma_mau) {
      [rows] = await p.query('SELECT * FROM th_combos WHERE active = 1 AND ma_mau = ? ORDER BY gia_thb', [ma_mau]);
    } else {
      [rows] = await p.query('SELECT * FROM th_combos WHERE active = 1 ORDER BY ma_mau, gia_thb');
    }
    res.json({ ok: true, combos: rows });
  }));
  // Thêm combo (chỉ admin)
  app.post('/thailand/api/combo/add', thaiAuth, express.json(), wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    if (!isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const { ma_mau, ten_combo, so_luong, gia_thb } = req.body || {};
    if (!ma_mau) return res.json({ ok: false, message: 'Chưa chọn sản phẩm' });
    if (!gia_thb && gia_thb !== 0) return res.json({ ok: false, message: 'Thiếu giá THB' });
    const p = await db();
    await p.query(
      'INSERT INTO th_combos (ma_mau, ten_combo, so_luong, gia_thb) VALUES (?, ?, ?, ?)',
      [ma_mau.trim(), (ten_combo || '').trim(), parseInt(so_luong) || 1, parseInt(gia_thb) || 0]
    );
    res.json({ ok: true });
  }));
  // Sửa combo (chỉ admin)
  app.post('/thailand/api/combo/update', thaiAuth, express.json(), wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    if (!isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const { id, ten_combo, so_luong, gia_thb } = req.body || {};
    if (!id) return res.json({ ok: false, message: 'Thiếu id' });
    const p = await db();
    await p.query('UPDATE th_combos SET ten_combo = ?, so_luong = ?, gia_thb = ? WHERE id = ?',
      [(ten_combo || '').trim(), parseInt(so_luong) || 1, parseInt(gia_thb) || 0, id]);
    res.json({ ok: true });
  }));
  // Xoá combo (chỉ admin)
  app.post('/thailand/api/combo/delete', thaiAuth, express.json(), wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    if (!isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const { id } = req.body || {};
    if (!id) return res.json({ ok: false, message: 'Thiếu id' });
    const p = await db();
    await p.query('UPDATE th_combos SET active = 0 WHERE id = ?', [id]);
    res.json({ ok: true });
  }));

  // ====================== THỐNG KÊ LƯƠNG THÁI LAN ======================
  // GET /thailand/api/salary-report?month=2026-06
  // Trả: danh sách NV với đơn giao thành công, doanh thu THB, số đơn, số SP, giá vốn, ngân sách QC
  app.get('/thailand/api/salary-report', thaiAuth, wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    if (!isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const month = req.query.month || todayVN().slice(0, 7);
    const since = month + '-01';
    const [y, m] = month.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    const until = month + '-' + String(lastDay).padStart(2, '0');

    const p = await db();

    // Song song: lấy đơn + giá vốn Sheet + ngân sách Meta
    const [ordersResult, owners, campaigns] = await Promise.all([
      p.query(
        `SELECT id, nhan_vien, gia_thb, so_luong, combo, trang_thai, ma_mau
         FROM th_orders
         WHERE ngay_ve >= ? AND ngay_ve <= ?
           AND trang_thai IN ('Giao thành công', 'Thành công', 'Hoàn tất')
         ORDER BY nhan_vien`, [since, until]),
      (async () => { try { return typeof loadOwners === 'function' ? await loadOwners(true) : {}; } catch { return {}; } })(),
      (async () => { try { return typeof getCampaigns === 'function' ? await getCampaigns(since, until) : []; } catch { return []; } })(),
    ]);
    const orders = ordersResult[0];

    // ── Ngân sách Meta: lọc campaign Thái (mã "TL" hoặc "thailan"), gom theo NV ──
    const norm = s => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');
    const TAX = 1 + (QC_TAX || 0.11);
    const adSpend = {};
    for (const c of campaigns) {
      if (!isThaiCampaign(c.name)) continue;
      const emp = norm(typeof detectEmployee === 'function' ? detectEmployee(c.name) : (c.employee || ''));
      if (!emp || emp === 'chưa xác định') continue;
      const s = (c.daily || []).reduce((t, d) => t + (Number(d.spent) || 0), 0);
      adSpend[emp] = (adSpend[emp] || 0) + s;
    }

    // ── Build bảng tra mã SP → product từ Sheet (maSPThai → owner entry) ──
    const codeToOwner = {};
    for (const [ownerKey, own] of Object.entries(owners)) {
      if (own.maSPThai) codeToOwner[own.maSPThai] = { ...own, normKey: ownerKey };
    }

    // ── Gom theo nhân viên ──
    const map = {};
    for (const o of orders) {
      const key = norm(o.nhan_vien || '(không tên)');
      if (!map[key]) map[key] = { name: o.nhan_vien || '(không tên)', doanhThuThb: 0, soDon: 0, soSP: 0, products: {} };
      map[key].doanhThuThb += Number(o.gia_thb) || 0;
      map[key].soDon += 1;
      const qty = Number(o.so_luong) || 0;
      map[key].soSP += qty;

      // Tên SP: dùng ma_mau (mã mẫu, VD THA284-GEL) → tra sản phẩm trong Sheet
      // Nếu ma_mau trống → dùng mã mặc định TDFFM_MA_MAU
      const rawMau = String(o.ma_mau || '').trim() || TDFFM_MA_MAU;
      const codes = rawMau.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
      let spName = '';
      let spOwner = null;
      if (codes.length) {
        const code = codes[0];
        spOwner = codeToOwner[code] || null;
        spName = spOwner ? spOwner.productRaw : code;
      }
      if (spName) {
        const spKey = norm(spName);
        if (!map[key].products[spKey]) map[key].products[spKey] = { name: spName, soLuong: 0, giaThai: spOwner ? (spOwner.giaThai || 0) : 0 };
        map[key].products[spKey].soLuong += qty;
      }
    }

    // ── Tính giá vốn từ Sheet (Giá Thái × số lượng) ──
    const rows = Object.values(map).sort((a, b) => b.doanhThuThb - a.doanhThuThb);
    for (const r of rows) {
      let giaVonThb = 0;
      const prodList = [];
      for (const [spKey, prod] of Object.entries(r.products)) {
        const gia = prod.giaThai || 0;
        prod.giaVon = gia * prod.soLuong;
        giaVonThb += prod.giaVon;
        prodList.push({ name: prod.name, soLuong: prod.soLuong, giaThai: gia, giaVon: prod.giaVon });
      }
      r.giaVonThb = giaVonThb;
      r.productDetails = prodList;
      delete r.products;

      // Gắn ngân sách QC
      // adSpend key = tên đầy đủ từ detectEmployee (VD "tạ quang trường")
      // empNorm = tên từ đơn hàng, có thể ngắn (VD "trường") hoặc đầy đủ
      const empNorm = norm(r.name);
      let spend = adSpend[empNorm] || 0;
      if (!spend) {
        for (const [adKey, val] of Object.entries(adSpend)) {
          if (adKey && (adKey.includes(empNorm) || empNorm.includes(adKey))) { spend = val; break; }
        }
      }
      r.nganSach = Math.round(spend * TAX);
    }

    const total = rows.reduce((a, r) => ({
      doanhThuThb: a.doanhThuThb + r.doanhThuThb,
      soDon: a.soDon + r.soDon,
      soSP: a.soSP + r.soSP,
      giaVonThb: a.giaVonThb + r.giaVonThb,
      nganSach: a.nganSach + r.nganSach,
    }), { doanhThuThb: 0, soDon: 0, soSP: 0, giaVonThb: 0, nganSach: 0 });

    res.json({ ok: true, month, since, until, rows, total, lastUpdated: new Date().toISOString() });
  }));

  // GET /thailand/api/salary-report?month=... — force reload Sheet
  // (đã có ở trên, sửa loadOwners(true) để lấy data mới nhất từ Sheet)

  // POST /thailand/api/salary-sync — đồng bộ DT + GV Thái vào bảng lương Marketing
  app.post('/thailand/api/salary-sync', thaiAuth, express.json(), wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    if (!isAdmin) return res.status(403).json({ ok: false });
    const { month, rows, rate } = req.body || {};
    if (!month || !Array.isArray(rows)) return res.json({ ok: false, message: 'Thiếu dữ liệu' });

    // Ghi vào SALARY_MANUAL[month][employee].channels.thailan
    const SALARY_MANUAL = global.__SALARY_MANUAL;
    if (!SALARY_MANUAL) return res.json({ ok: false, message: 'Chưa khởi tạo SALARY_MANUAL' });
    if (!SALARY_MANUAL[month]) SALARY_MANUAL[month] = {};
    const norm = s => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');
    let count = 0;
    for (const r of rows) {
      const key = norm(r.name);
      if (!key) continue;
      if (!SALARY_MANUAL[month][key]) SALARY_MANUAL[month][key] = { name: r.name, channels: {}, luongCung: 0, thuong: 0, phat: 0, bhxh: 0 };
      if (!SALARY_MANUAL[month][key].channels) SALARY_MANUAL[month][key].channels = {};
      SALARY_MANUAL[month][key].channels.thailan = {
        dt: Math.round(r.dtVnd || 0),
        qc: 0,
        gv: Math.round(r.gvVnd || 0),
        ship: 0,
      };
      count++;
    }
    // Lưu file
    if (typeof global.__saveManual === 'function') global.__saveManual();
    res.json({ ok: true, month, count, message: `Đã đồng bộ ${count} nhân viên vào lương Marketing` });
  }));

  // POST /thailand/api/salary-publish — công khai để nhân viên xem
  app.post('/thailand/api/salary-publish', thaiAuth, express.json(), wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    if (!isAdmin) return res.status(403).json({ ok: false });
    const { month, rows } = req.body || {};
    if (!month || !Array.isArray(rows)) return res.json({ ok: false, message: 'Thiếu dữ liệu' });
    // Lưu vào file published-thai-salary.json trong DATA_DIR
    const DATA_DIR = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data');
    const filePath = path.join(DATA_DIR, 'published-thai-salary.json');
    let published = {};
    try { published = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch {}
    published[month] = { rows, publishedAt: new Date().toISOString() };
    try { fs.writeFileSync(filePath, JSON.stringify(published)); } catch {}
    res.json({ ok: true, month, count: rows.length, message: `Đã công khai lương Thái tháng ${month}` });
  }));

  // GET /thailand/api/my-thai-salary?month=... — nhân viên xem lương Thái của mình
  app.get('/thailand/api/my-thai-salary', thaiAuth, wrap(async (req, res) => {
    const month = req.query.month;
    if (!month) return res.json({ ok: false, message: 'Thiếu tháng' });
    const DATA_DIR = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data');
    const filePath = path.join(DATA_DIR, 'published-thai-salary.json');
    let published = {};
    try { published = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch {}
    const data = published[month];
    if (!data) return res.json({ ok: false, message: 'Chưa công khai tháng này' });
    // Lọc: nhân viên chỉ thấy dòng của mình
    const { isAdmin } = thaiWho(req);
    const me = req.session.user || {};
    const myName = (me.salaryName || me.manager || (me.employees && me.employees[0]) || '').trim().toLowerCase();
    const rows = isAdmin ? data.rows : data.rows.filter(r => (r.name || '').trim().toLowerCase() === myName);
    res.json({ ok: true, month, rows, publishedAt: data.publishedAt });
  }));

  // GET /thailand/api/published-months — danh sách tháng đã công khai
  app.get('/thailand/api/published-months', thaiAuth, wrap(async (req, res) => {
    const DATA_DIR = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data');
    const filePath = path.join(DATA_DIR, 'published-thai-salary.json');
    let published = {};
    try { published = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch {}
    res.json({ ok: true, months: Object.keys(published).sort().reverse() });
  }));

  // Trang lương Thái Lan (HTML) — admin xem đầy đủ, nhân viên xem hạn chế
  app.get('/thailand/salary', thaiAuth, (req, res) => {
    const { isAdmin } = thaiWho(req);
    res.type('html').send(salaryThailandHtml(isAdmin));
  });

  // ====================== TRANG QUẢN LÝ (HTML) ======================
  app.get('/thailand', thaiAuth, (req, res) => {
    res.type('html').send(pageHtml());
  });

  // ====================== ĐỒNG BỘ TRẠNG THÁI TỪ HẬU CẦN (TDFFM) ======================
  // Import crypto để tạo HMAC signature
  let cryptoMod = null;
  async function getCrypto() {
    if (!cryptoMod) cryptoMod = await import('node:crypto');
    return cryptoMod;
  }

  // ===== ĐĂNG NHẬP NỘI BỘ TDFFM (lấy cookie/token để gọi API web) =====
  // Mỗi NƯỚC có phiên đăng nhập RIÊNG (2 tài khoản tdffm.com khác nhau)
  const tdffmSessions = {}; // { thai: {cookie,token,at}, lao: {...} }

  async function tdffmLogin(ccode) {
    const c = getCountry(ccode);
    const resp = await fetch(`${TDFFM_INTERNAL_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept': 'application/json' },
      body: JSON.stringify({ email: c.user, password: c.password }),
    });
    // Đọc Set-Cookie (Node 18+ fetch: getSetCookie)
    let cookie = '';
    try {
      const sc = typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
      cookie = sc.map(x => x.split(';')[0]).join('; ');
    } catch (e) {}
    let body = {};
    try { body = await resp.json(); } catch (e) {}
    const token = (body && (body.accessToken || (body.data && (body.data.accessToken || body.data.token)) || body.token)) || '';
    tdffmSessions[ccode] = { cookie, token, at: Date.now() };
    const ok = resp.status >= 200 && resp.status < 400 && (!!cookie || !!token);
    if (!ok) console.log('[thailand-sync] Login TDFFM (' + ccode + ') thất bại:', resp.status, JSON.stringify(body).slice(0, 200));
    return { ok, status: resp.status };
  }

  // Đảm bảo có phiên đăng nhập hợp lệ cho nước (đăng nhập lại nếu quá 30 phút)
  async function tdffmEnsureAuth(ccode) {
    const s = tdffmSessions[ccode];
    const expired = !s || Date.now() - s.at > 30 * 60 * 1000;
    if (!s || (!s.cookie && !s.token) || expired) {
      await tdffmLogin(ccode);
    }
  }

  // Gọi POST orders/list cho 1 nước cụ thể (xác thực bằng session của nước đó)
  async function tdffmListOrders(ccode, page, limit, extraFilters) {
    await tdffmEnsureAuth(ccode);
    const c = getCountry(ccode);
    let s = tdffmSessions[ccode] || {};
    const headers = { 'content-type': 'application/json', 'accept': 'application/json' };
    if (s.cookie) headers['Cookie'] = s.cookie;
    if (s.token) headers['Authorization'] = 'Bearer ' + s.token;
    const filters = { customerCode: c.maKH, country: c.tdffmCountry, ...(extraFilters || {}) };
    const doFetch = () => fetch(`${TDFFM_INTERNAL_BASE}/orders/list`, {
      method: 'POST', headers,
      body: JSON.stringify({ page, limit, filters }),
    });
    let resp = await doFetch();
    // Nếu 401/403 (phiên hết hạn) → đăng nhập lại 1 lần rồi thử lại
    if (resp.status === 401 || resp.status === 403) {
      await tdffmLogin(ccode);
      s = tdffmSessions[ccode] || {};
      if (s.cookie) headers['Cookie'] = s.cookie;
      if (s.token) headers['Authorization'] = 'Bearer ' + s.token;
      resp = await doFetch();
    }
    return resp.json();
  }

  // Map trạng thái TDFFM (tiếng Anh) → nhãn tiếng Việt
  // orderStatus = trạng thái kho; shippingOrderStatus = trạng thái giao hàng
  const TDFFM_STATUS_MAP = {
    DRAFT: 'Chưa xử lý',
    SALE_CONFIRM: 'Sale xác nhận',
    WAITING_GOODS: 'Chờ hàng',
    IS_BEING_PROCESSED: 'Đang xử lý',
    PACKAGED: 'Đã đóng gói',
    HAVE_ISSUE: 'Có vấn đề',
    REJECT: 'Từ chối',
    CANCEL: 'Huỷ',
    SHIPPING: 'Đang giao',
    DELIVERED: 'Đã giao',
    DELIVERED_SUCCESS: 'Giao thành công',
    RETURNING: 'Đang hoàn',
    RETURNED: 'Hoàn hàng',
    COMPLETED: 'Hoàn tất',
  };
  const SHIPPING_STATUS_MAP = {
    SUCCESS: 'Giao thành công',
    RETURNED: 'Đã hoàn',
    RETURNING: 'Đang hoàn',
    SHIPPING: 'Đang giao',
    DELIVERED: 'Đã giao',
    FAILED: 'Giao thất bại',
  };
  function mapTdffmStatus(orderStatus, shippingOrderStatus) {
    // Ưu tiên shippingOrderStatus nếu có (trạng thái giao hàng chính xác hơn)
    if (shippingOrderStatus && SHIPPING_STATUS_MAP[shippingOrderStatus]) {
      return SHIPPING_STATUS_MAP[shippingOrderStatus];
    }
    return TDFFM_STATUS_MAP[orderStatus] || orderStatus || '';
  }

  // Log sync (lưu file để xem sau)
  const SYNC_LOG_FILE = (process.env.DATA_DIR || '.') + '/thailand-sync.log';
  let lastSyncResult = null;

  function writeSyncLog(entry) {
    try { fs.appendFileSync(SYNC_LOG_FILE, JSON.stringify(entry) + '\n'); } catch (e) {}
  }

  // Chuẩn hoá SĐT: bỏ prefix +66 (Thái) hoặc +84 (VN), chỉ giữ số
  function normPhone(s) {
    let p = String(s || '').replace(/\D/g, '');
    if (p.startsWith('66') && p.length >= 10) p = p.slice(2);
    if (p.startsWith('84') && p.length >= 11) p = p.slice(2);
    if (p.startsWith('0')) p = p.slice(1);
    return p;
  }

  // Hàm đồng bộ chính: lấy đơn từ TDFFM, match SĐT, cập nhật trang_thai
  async function syncFromTdffm() {
    // Cần ít nhất 1 nước có đủ thông tin đăng nhập
    const readyCountries = Object.entries(COUNTRIES).filter(([, c]) => c.user && c.password);
    if (!readyCountries.length) {
      const msg = 'Bỏ qua sync: chưa cấu hình tài khoản đăng nhập TDFFM cho nước nào (TDFFM_USER/PASSWORD, TDFFM_USER_LAO/PASSWORD_LAO...)';
      console.log('[thailand-sync]', msg);
      lastSyncResult = { ok: false, message: msg, at: new Date().toISOString() };
      return;
    }
    const startAt = new Date().toISOString();
    console.log('[thailand-sync] Bắt đầu đồng bộ trạng thái từ TDFFM cho:', readyCountries.map(([k]) => k).join(', '));

    try {
      const p = await db();

      // Lấy đơn từ TDFFM qua API nội bộ orders/list (phân trang)
      // Đơn sắp xếp mới nhất trước → lọc giữ đơn tạo >= TDFFM_SYNC_FROM, dừng sớm khi gặp đơn cũ hơn
      // Chỉ đồng bộ đơn 2 tháng gần nhất (tránh đọc lại toàn bộ khi data lớn)
      const syncFrom = new Date();
      syncFrom.setMonth(syncFrom.getMonth() - 2);
      syncFrom.setDate(1);
      const fromTime = syncFrom.getTime();
      const fromStr = syncFrom.toISOString().slice(0, 10);
      const allTdffmOrders = [];
      // Đồng bộ CHO TỪNG NƯỚC có đủ thông tin đăng nhập (mỗi nước tài khoản riêng)
      for (const [ccode, cinfo] of readyCountries) {
        let page = 1;
        const LIMIT = 100;
        let stop = false;
        while (page <= 50 && !stop) {
          const data = await tdffmListOrders(ccode, page, LIMIT);
          const inner = data && data.data ? data.data : null;
          const orders = inner && Array.isArray(inner.data) ? inner.data : [];
          if (page === 1) {
            console.log('[thailand-sync] TDFFM', ccode, '(' + cinfo.maKH + '): total =', inner ? inner.total : '?', ', lọc từ', fromStr);
          }
          for (const o of orders) {
            const t = new Date(o.createdAt).getTime();
            if (isNaN(t) || t >= fromTime) {
              o._quocGia = ccode; // gắn nước để cập nhật đúng nếu cần
              allTdffmOrders.push(o);
            } else {
              stop = true;
            }
          }
          if (!inner || !inner.hasNextPage || orders.length === 0) break;
          page++;
        }
      }

      if (!allTdffmOrders.length) {
        const msg = 'TDFFM trả về 0 đơn (kiểm tra email/mật khẩu đăng nhập)';
        console.log('[thailand-sync]', msg);
        lastSyncResult = { ok: false, message: msg, at: startAt, finishedAt: new Date().toISOString() };
        writeSyncLog(lastSyncResult);
        return;
      }

      // Build map: normPhone → mảng tất cả đơn (để match chính xác theo uid hoặc ngày)
      const tdffmByUid = new Map();   // uid → { status, rawStatus, phone, createdAt }
      const tdffmByPhone = new Map(); // phone → [{ uid, status, rawStatus, createdAt }]
      for (const o of allTdffmOrders) {
        const phone = normPhone(o.buyerPhone || '');
        // Lấy mã SP từ TDFFM products array (ví dụ: "THA284-GEL")
        let maSP = '';
        if (Array.isArray(o.products) && o.products.length) {
          maSP = o.products.map(p => p.code || p.productCode || p.sku || '').filter(Boolean).join(',');
        }
        const entry = {
          uid: o.orderUID || '', status: mapTdffmStatus(o.orderStatus, o.shippingOrderStatus),
          rawStatus: o.orderStatus, rawShippingStatus: o.shippingOrderStatus || '',
          createdAt: o.createdAt || '', phone, maSP,
        };
        if (entry.uid) tdffmByUid.set(entry.uid, entry);
        if (phone) {
          if (!tdffmByPhone.has(phone)) tdffmByPhone.set(phone, []);
          tdffmByPhone.get(phone).push(entry);
        }
      }

      // Chỉ lấy đơn CHƯA hoàn tất — đơn đã "Giao thành công" / "Đã hoàn" không cần sync lại
      const FINAL_STATUSES = ['Giao thành công', 'Đã hoàn', 'Hoàn tất', 'Thành công'];
      const placeholders = FINAL_STATUSES.map(() => '?').join(',');
      const [dbOrders] = await p.query(
        `SELECT id, sdt, trang_thai, tdffm_uid, ngay_ve, ma_sp FROM th_orders
         WHERE sdt IS NOT NULL AND sdt <> ''
         AND trang_thai NOT IN (${placeholders})`,
        FINAL_STATUSES
      );

      let updated = 0, notFound = 0;
      const now = new Date();

      for (const row of dbOrders) {
        let match = null;

        // Ưu tiên 1: match bằng tdffm_uid (chính xác nhất)
        if (row.tdffm_uid && tdffmByUid.has(row.tdffm_uid)) {
          match = tdffmByUid.get(row.tdffm_uid);
        } else {
          // Ưu tiên 2: match bằng SĐT + ngày gần nhất
          const phone = normPhone(row.sdt || '');
          if (!phone) { notFound++; continue; }
          const candidates = tdffmByPhone.get(phone);
          if (!candidates || !candidates.length) { notFound++; continue; }

          if (candidates.length === 1) {
            // Chỉ có 1 đơn cho SĐT này → dùng luôn
            match = candidates[0];
          } else {
            // Nhiều đơn cùng SĐT → chọn đơn có ngày tạo gần nhất với ngay_ve
            const dbDate = new Date(row.ngay_ve).getTime();
            let bestDist = Infinity;
            for (const c of candidates) {
              const cDate = new Date(c.createdAt).getTime();
              const dist = Math.abs(cDate - dbDate);
              if (dist < bestDist) { bestDist = dist; match = c; }
            }
          }
        }

        if (!match || !match.status) { notFound++; continue; }

        if (match.status !== row.trang_thai) {
          await p.query(
            `UPDATE th_orders SET trang_thai = ?, tdffm_uid = ?, tdffm_sync_at = ?, ma_sp = COALESCE(NULLIF(?, ''), ma_sp) WHERE id = ?`,
            [match.status, match.uid || '', now, match.maSP || '', row.id]
          );
          updated++;
        } else if (!row.tdffm_uid && match.uid) {
          // Lưu uid + mã SP nếu chưa có
          await p.query(
            `UPDATE th_orders SET tdffm_uid = ?, tdffm_sync_at = ?, ma_sp = COALESCE(NULLIF(?, ''), ma_sp) WHERE id = ?`,
            [match.uid, now, match.maSP || '', row.id]
          );
        } else if (match.maSP && !row.ma_sp) {
          // Chỉ cập nhật mã SP nếu chưa có
          await p.query(`UPDATE th_orders SET ma_sp = ? WHERE id = ? AND (ma_sp = '' OR ma_sp IS NULL)`, [match.maSP, row.id]);
        }
      }

      // (Các nhãn trạng thái đã được khai báo cố định trong TRANG_THAI nên không cần thêm động)

      // Debug: thống kê trạng thái TDFFM thực tế + trạng thái DB hiện tại
      const tdffmStatusCount = {};
      const tdffmShippingCount = {};
      for (const o of allTdffmOrders) {
        const s = o.orderStatus || '(trống)';
        tdffmStatusCount[s] = (tdffmStatusCount[s] || 0) + 1;
        const ss = o.shippingOrderStatus || '(trống)';
        tdffmShippingCount[ss] = (tdffmShippingCount[ss] || 0) + 1;
      }
      const dbStatusCount = {};
      for (const row of dbOrders) {
        const s = row.trang_thai || '(trống)';
        dbStatusCount[s] = (dbStatusCount[s] || 0) + 1;
      }
      // Lấy 1 đơn PACKAGED mẫu: liệt kê TẤT CẢ field để xem có field giao hàng khác không
      const sampleOrder = allTdffmOrders.find(o => o.orderStatus === 'PACKAGED');
      const sampleFields = sampleOrder ? Object.keys(sampleOrder) : [];
      // Lấy mẫu products array để biết field name
      const sampleProducts = sampleOrder && Array.isArray(sampleOrder.products) && sampleOrder.products.length
        ? sampleOrder.products.slice(0, 2).map(p => {
            const out = {}; for (const [k,v] of Object.entries(p)) { if (typeof v !== 'object' || v === null) out[k] = v; } return out;
          })
        : [];
      // Lấy các giá trị có chứa từ "deliver/ship/status/complete/success" trong tên field
      const sampleDeliveryHints = {};
      if (sampleOrder) {
        for (const [k, v] of Object.entries(sampleOrder)) {
          if (/deliv|ship|status|complet|success|track|giao|hoan/i.test(k) || /deliv|ship|complet|success/i.test(String(v))) {
            sampleDeliveryHints[k] = v;
          }
        }
      }

      const result = {
        ok: true, at: startAt, finishedAt: new Date().toISOString(),
        tdffmOrders: allTdffmOrders.length, dbOrders: dbOrders.length,
        updated, notFound,
        tdffmStatusCount, tdffmShippingCount, dbStatusCount,
        sampleFields, sampleDeliveryHints, sampleProducts,
        message: `Đồng bộ thành công: ${updated} đơn cập nhật trạng thái`,
      };
      lastSyncResult = result;
      writeSyncLog(result);
      console.log('[thailand-sync]', result.message,
        `(${allTdffmOrders.length} đơn từ TDFFM, ${dbOrders.length} đơn DB cần check)`);
    } catch (e) {
      const result = { ok: false, at: startAt, finishedAt: new Date().toISOString(), message: 'Lỗi: ' + e.message };
      lastSyncResult = result;
      writeSyncLog(result);
      console.error('[thailand-sync] Lỗi đồng bộ:', e.message);
    }
  }

  // ---- CRON: chạy mỗi ngày lúc 6:00 sáng giờ VN (UTC+7 = 23:00 UTC) ----
  function scheduleDailySync() {
    function msToNext6amVN() {
      const now = new Date();
      // Tính thời điểm 23:00 UTC hôm nay (= 06:00 VN)
      const next = new Date(now);
      next.setUTCHours(23, 0, 0, 0);
      if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
      return next.getTime() - now.getTime();
    }
    function loop() {
      const ms = msToNext6amVN();
      console.log(`[thailand-sync] Sync tiếp theo sau ${(ms/3600000).toFixed(1)} giờ (6:00 VN)`);
      setTimeout(() => { syncFromTdffm().finally(() => loop()); }, ms);
    }
    loop();
  }
  scheduleDailySync();

  // ---- Route xem trạng thái sync (admin) ----
  app.get('/thailand/api/sync-status', thaiAuth, wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    if (!isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    let logs = [];
    try {
      const raw = fs.readFileSync(SYNC_LOG_FILE, 'utf8');
      logs = raw.trim().split('\n').slice(-5).map(l => { try { return JSON.parse(l); } catch { return l; } });
    } catch (e) {}
    res.json({ ok: true, last: lastSyncResult, logs });
  }));

  // ---- Route trigger sync thủ công ngay lập tức (admin) ----
  app.post('/thailand/api/sync-now', thaiAuth, express.json(), wrap(async (req, res) => {
    const { isAdmin } = thaiWho(req);
    if (!isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    syncFromTdffm().catch(e => console.error('[thailand-sync] lỗi manual:', e.message));
    res.json({ ok: true, message: 'Đang đồng bộ, kiểm tra /thailand/api/sync-status sau vài giây' });
  }));

  console.log('[thailand] Đã gắn module quản lý đơn Thái Lan tại /thailand');
}

// ---- HTML trang lương Thái Lan ----
function salaryThailandHtml(isAdmin) {
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Doanh thu Thái Lan — TDMJSC</title>
<style>
*{box-sizing:border-box;}
body{margin:0;font-family:'Inter',system-ui,sans-serif;background:#1A2332;color:#F1FAEE;}
header{background:#141C28;border-bottom:1px solid rgba(255,255,255,.07);padding:14px 18px;}
.top{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}
h1{font-size:17px;margin:0;white-space:nowrap;}
.sub{color:#A3BFC0;font-size:12px;margin:2px 0 0;font-weight:400;}
select.pick,input.pick{font-family:inherit;font-size:13px;color:#fff;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.10);padding:8px 10px;border-radius:9px;outline:none;color-scheme:dark;}
input.pick{width:110px;text-align:right;}
.link{color:#D0E3E1;font-size:13px;text-decoration:none;border:1px solid rgba(255,255,255,.14);padding:7px 12px;border-radius:9px;white-space:nowrap;}
.link:hover{background:rgba(255,255,255,.08);color:#fff;}
.btn{font-family:inherit;font-size:13px;font-weight:600;color:#fff;border:none;padding:8px 14px;border-radius:9px;cursor:pointer;white-space:nowrap;}
.btn:disabled{opacity:.5;cursor:not-allowed;}
.btn-sync{background:#0E8C76;} .btn-sync:hover{background:#0a7363;}
.btn-pub{background:#2D8B8B;} .btn-pub:hover{background:#247474;}
label.cfg{font-size:12px;color:#A3BFC0;display:flex;align-items:center;gap:5px;white-space:nowrap;}
main{padding:18px;max-width:1400px;margin:0 auto;}
.status{font-size:13px;color:#A3BFC0;margin:4px 0 12px;min-height:18px;}
.status .err{color:#ff9b8a;} .status .ok{color:#7BE3B5;}
.wrap{overflow-x:auto;border-radius:12px;}
table{width:100%;border-collapse:collapse;background:#212E3F;border-radius:12px;overflow:hidden;min-width:800px;}
th,td{padding:10px 12px;text-align:left;font-size:13px;border-bottom:1px solid rgba(255,255,255,.05);white-space:nowrap;}
th{background:#2A3A4E;color:#A3BFC0;font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:.03em;}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;}
.l2{color:#7BE3B5;font-weight:700;}
.thuc{color:#ffc56b;font-weight:800;}
.neg{color:#ff9b8a;}
.qc{color:#A8DADC;}
.muted{color:#6F8B8D;}
.empty{padding:40px;text-align:center;color:#6F8B8D;}
.total-row td{background:#2A3A4E;font-weight:700;border-top:2px solid rgba(255,255,255,.12);}
.cards{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:14px;}
.card{background:#212E3F;border:1px solid rgba(255,255,255,.08);border-radius:12px;padding:14px 18px;flex:1;min-width:140px;}
.card .lbl{font-size:11px;color:#A3BFC0;text-transform:uppercase;letter-spacing:.03em;}
.card .val{font-size:22px;font-weight:700;margin-top:4px;font-variant-numeric:tabular-nums;}
.exp{cursor:pointer;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#A3BFC0;width:22px;height:22px;border-radius:5px;font-size:13px;margin-right:6px;vertical-align:middle;}
.exp:hover{background:rgba(45,139,139,.2);color:#fff;}
.detail td{background:#1D2838;font-size:12px;}
.detail table{min-width:0;background:transparent;} .detail table td{border:none;padding:3px 8px;}
</style></head><body>
<header>
  <div class="top">
    <div style="flex:1;min-width:140px;">
      <h1>🇹🇭 ${isAdmin ? 'Doanh thu Thái Lan' : 'Doanh thu Thái Lan'}</h1>
      <p class="sub">Doanh thu đơn giao thành công</p>
    </div>
    <select class="pick" id="month"></select>
    <label class="cfg">Tỷ giá: <input class="pick" id="rate" type="text" value="780"></label>
    ${isAdmin ? '<label class="cfg">Phí HC %: <input class="pick" id="fee" type="text" value="15" style="width:60px;"></label>' : ''}
    ${isAdmin ? '<button class="btn btn-sync" id="syncBtn" onclick="doSync()">🔄 Đồng bộ lương MKT</button>' : ''}
    ${isAdmin ? '<button class="btn btn-pub" id="pubBtn" onclick="doPublish()">📤 Công khai</button>' : ''}
    <a href="/thailand" class="link">← Đơn hàng</a>
    <a href="/" class="link">Dashboard</a>
  </div>
</header>
<main>
  <div class="status" id="status">Đang tải…</div>
  <div class="cards" id="cards"></div>
  <div class="wrap"><div id="content"><div class="empty">Đang tải…</div></div></div>
</main>
<script>
var IS_ADMIN=${isAdmin ? 'true' : 'false'};
var $=function(id){return document.getElementById(id);};
var vnd=function(n){return Math.round(Number(n)||0).toLocaleString('vi-VN');};
var thb=function(n){return(Number(n)||0).toLocaleString('th-TH');};
var DATA=null, expanded={};

(function initMonths(){
  var sel=$('month'), now=new Date();
  for(var i=0;i<12;i++){
    var d=new Date(now.getFullYear(),now.getMonth()-i,1);
    var ym=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');
    sel.innerHTML+='<option value="'+ym+'">Tháng '+(d.getMonth()+1)+'/'+d.getFullYear()+'</option>';
  }
})();

function getRate(){return parseFloat($('rate').value)||0;}
function getFee(){var el=$('fee');return el?parseFloat(el.value)||0:15;}

function load(){
  expanded={};
  var month=$('month').value;
  $('status').innerHTML='Đang tải…';
  $('content').innerHTML='<div class="empty">Đang tải…</div>';
  if(IS_ADMIN){
    fetch('/thailand/api/salary-report?month='+month).then(function(r){return r.json();}).then(function(d){
      if(!d.ok){$('status').innerHTML='<span class="err">'+(d.message||'Lỗi')+'</span>';return;}
      DATA=d; render();
    }).catch(function(e){$('status').innerHTML='<span class="err">Lỗi: '+e.message+'</span>';});
  } else {
    fetch('/thailand/api/my-thai-salary?month='+month).then(function(r){return r.json();}).then(function(d){
      if(!d.ok){$('status').innerHTML='<span class="err">'+(d.message||'Chưa công khai')+'</span>';return;}
      DATA={rows:d.rows,total:null,month:d.month||month,lastUpdated:d.publishedAt};
      render();
    }).catch(function(e){$('status').innerHTML='<span class="err">Lỗi: '+e.message+'</span>';});
  }
}

function render(){
  if(!DATA||!DATA.rows||!DATA.rows.length){$('content').innerHTML='<div class="empty">Không có dữ liệu</div>';$('cards').innerHTML='';return;}
  var rate=getRate(), feePct=getFee()/100, rows=DATA.rows;

  // Cards
  if(IS_ADMIN&&DATA.total){
    var t=DATA.total;
    var dtThbNet=Math.round(t.doanhThuThb*(1-feePct));
    var dtVnd=Math.round(dtThbNet*rate);
    var gvVnd=t.giaVonThb||0;
    $('cards').innerHTML=
      '<div class="card"><div class="lbl">Thực thu THB (-'+getFee()+'%)</div><div class="val l2">'+thb(dtThbNet)+' ฿</div></div>'+
      '<div class="card"><div class="lbl">Doanh thu</div><div class="val thuc">'+vnd(dtVnd)+' ₫</div></div>'+
      '<div class="card"><div class="lbl">Giá vốn</div><div class="val neg">'+vnd(gvVnd)+' ₫</div></div>'+
      '<div class="card"><div class="lbl">Ngân sách QC</div><div class="val qc">'+vnd(t.nganSach||0)+' ₫</div></div>'+
      '<div class="card"><div class="lbl">Đơn / SP</div><div class="val">'+t.soDon+' · '+t.soSP+'</div></div>';
  } else { $('cards').innerHTML=''; }

  // Table
  var h='<table><thead><tr><th>Nhân viên</th>';
  if(IS_ADMIN) h+='<th class="num">DT gốc THB</th>';
  h+='<th class="num">Thực thu THB</th><th class="num">Doanh thu</th>';
  if(IS_ADMIN) h+='<th class="num">Giá vốn</th>';
  h+='<th class="num">Ngân sách QC</th><th class="num">Số đơn</th><th class="num">Số SP</th></tr></thead><tbody>';
  var totDtGoc=0,totNet=0,totVnd=0,totGvVnd=0,totQC=0,totDon=0,totSP=0;
  for(var i=0;i<rows.length;i++){
    var r=rows[i];
    var dtGoc=r.doanhThuThb||0;
    var net=Math.round(dtGoc*(1-feePct));
    var vndd=Math.round(net*rate);
    var gvV=r.giaVonThb||0;
    var qc=r.nganSach||0;
    var hasProd=IS_ADMIN&&r.productDetails&&r.productDetails.length>0;
    var isOpen=expanded[i];
    totNet+=net; totVnd+=vndd; totGvVnd+=gvV; totQC+=qc; totDon+=(r.soDon||0); totSP+=(r.soSP||0); totDtGoc+=dtGoc;
    h+='<tr><td>'+(hasProd?'<button class="exp" onclick="tg('+i+')">'+(isOpen?'\\u2212':'+')+' </button>':'')+
      '<b>'+esc(r.name)+'</b></td>';
    if(IS_ADMIN) h+='<td class="num">'+thb(dtGoc)+' ฿</td>';
    h+='<td class="num l2">'+thb(net)+' ฿</td>'+
      '<td class="num thuc">'+vnd(vndd)+' ₫</td>';
    if(IS_ADMIN) h+='<td class="num">'+(gvV?vnd(gvV)+' ₫':'–')+'</td>';
    h+='<td class="num qc">'+(qc?vnd(qc)+' ₫':'–')+'</td>'+
      '<td class="num">'+(r.soDon||0)+'</td><td class="num">'+(r.soSP||0)+'</td></tr>';
    if(isOpen&&hasProd){
      h+='<tr class="detail"><td colspan="'+(IS_ADMIN?8:6)+'"><div class="muted" style="font-size:11px;margin-bottom:4px;">Chi tiết sản phẩm:</div><table><tbody>';
      for(var j=0;j<r.productDetails.length;j++){
        var p=r.productDetails[j];
        var pGvV=p.giaVon||0;
        h+='<tr><td>'+esc(p.name)+'</td><td class="num muted">SL '+p.soLuong+'</td>'+
          '<td class="num muted">Giá Thái '+(p.giaThai?thb(p.giaThai)+' ฿':'chưa có')+'</td>'+
          '<td class="num">'+(pGvV?vnd(pGvV)+' ₫':'–')+'</td></tr>';
      }
      h+='</tbody></table></td></tr>';
    }
  }
  h+='<tr class="total-row"><td>Tổng ('+rows.length+')</td>';
  if(IS_ADMIN) h+='<td class="num">'+thb(totDtGoc)+' ฿</td>';
  h+='<td class="num l2">'+thb(totNet)+' ฿</td><td class="num thuc">'+vnd(totVnd)+' ₫</td>';
  if(IS_ADMIN) h+='<td class="num">'+vnd(totGvVnd)+' ₫</td>';
  h+='<td class="num qc">'+vnd(totQC)+' ₫</td><td class="num">'+totDon+'</td><td class="num">'+totSP+'</td></tr>';
  h+='</tbody></table>';
  $('content').innerHTML=h;
  $('status').innerHTML='<span class="ok">✓ Tháng '+(DATA.month||'')+' · '+(DATA.lastUpdated||'').replace('T',' ').slice(0,19)+'</span>';
}

function tg(i){expanded[i]=!expanded[i];render();}
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c];});}

function doSync(){
  if(!DATA||!DATA.rows)return alert('Chưa có dữ liệu');
  if(!confirm('Đồng bộ doanh thu + giá vốn Thái vào bảng lương Marketing tháng '+$('month').value+'?'))return;
  var rate=getRate(),feePct=getFee()/100;
  var rows=DATA.rows.map(function(r){
    var net=Math.round((r.doanhThuThb||0)*(1-feePct));
    return{name:r.name,dtVnd:Math.round(net*rate),gvVnd:r.giaVonThb||0};
  });
  $('syncBtn').disabled=true;$('syncBtn').textContent='Đang đồng bộ…';
  fetch('/thailand/api/salary-sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({month:$('month').value,rows:rows,rate:rate})})
    .then(function(r){return r.json();}).then(function(d){
      alert(d.ok?'✅ '+d.message:'❌ '+(d.message||'Lỗi'));
    }).catch(function(e){alert('❌ '+e.message);})
    .finally(function(){$('syncBtn').disabled=false;$('syncBtn').textContent='🔄 Đồng bộ lương MKT';});
}

function doPublish(){
  if(!DATA||!DATA.rows)return alert('Chưa có dữ liệu');
  if(!confirm('Công khai kết quả Thái Lan tháng '+$('month').value+' cho nhân viên xem?'))return;
  var feePct=getFee()/100;
  var rows=DATA.rows.map(function(r){
    var net=Math.round((r.doanhThuThb||0)*(1-feePct));
    return{name:r.name,doanhThuThb:r.doanhThuThb,thucThuThb:net,nganSach:r.nganSach||0,soDon:r.soDon||0,soSP:r.soSP||0};
  });
  $('pubBtn').disabled=true;$('pubBtn').textContent='Đang gửi…';
  fetch('/thailand/api/salary-publish',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({month:$('month').value,rows:rows})})
    .then(function(r){return r.json();}).then(function(d){
      alert(d.ok?'✅ '+d.message:'❌ '+(d.message||'Lỗi'));
    }).catch(function(e){alert('❌ '+e.message);})
    .finally(function(){$('pubBtn').disabled=false;$('pubBtn').textContent='📤 Công khai';});
}

$('month').addEventListener('change',load);
$('rate').addEventListener('input',render);
var feeEl=$('fee');if(feeEl)feeEl.addEventListener('input',render);
load();
</script></body></html>`;
}

// ---- HTML trang đăng nhập ----
function restoreHtml() {
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Khôi phục đơn Thái đã xoá</title>
<style>
body{margin:0;font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0B1322;color:#E6EDF7;font-size:14px;}
header{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:14px 18px;background:#162033;border-bottom:1px solid #2A3A52;}
h1{font-size:18px;margin:0;flex:1;min-width:220px;}
a{color:#5BC0FF;}
.ctl{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:12px 18px;}
input,select{background:#212E3F;color:#E6EDF7;border:1px solid #2A3A52;border-radius:6px;padding:6px 8px;font-size:14px;}
button{background:#2ECC71;color:#0B1322;border:0;border-radius:6px;padding:7px 14px;font-weight:600;cursor:pointer;font-size:14px;}
button.ghost{background:#2A3A52;color:#E6EDF7;}
button:disabled{opacity:.5;cursor:default;}
.note{padding:0 18px 8px;color:#9FB0C8;line-height:1.5;}
.wrap{overflow-x:auto;padding:0 18px 30px;}
table{width:100%;border-collapse:collapse;background:#212E3F;min-width:900px;}
th,td{padding:7px 8px;border-bottom:1px solid #2A3A52;text-align:left;vertical-align:top;}
th{background:#1A2638;position:sticky;top:0;}
.warn{color:#FFB347;font-size:12px;}
.muted{color:#9FB0C8;font-size:12px;}
#msg{padding:0 18px 10px;font-weight:600;}
</style></head><body>
<header><h1>♻️ Khôi phục đơn Thái đã xoá (từ log webhook)</h1><a href="/thailand">← Đơn hàng</a></header>
<div class="note">Danh sách đơn Ladipage đã gửi về nhưng không còn trong bảng đơn (so theo SĐT + ngày về). Đơn khôi phục có trạng thái <b>Mới về</b>,
ghi chú "Khôi phục từ log webhook". Trạng thái / ghi chú / sửa đổi cũ và đơn nhập tay không lấy lại được. Đơn có dòng <span class="warn">⚠️</span> = SĐT
vẫn còn đơn khác trong bảng: kiểm tra trước, có thể đơn chỉ bị sửa ngày / SĐT chứ không bị xoá.</div>
<div class="ctl">
  Từ <input type="date" id="since"> đến <input type="date" id="until">
  <select id="nv"><option value="">Tất cả nhân viên</option></select>
  <button class="ghost" onclick="load()">Tải</button>
  <label><input type="checkbox" id="all" onchange="toggleAll()"> Chọn tất cả</label>
  <button id="go" onclick="restore()">Khôi phục đơn đã chọn</button>
</div>
<div id="msg"></div>
<div class="wrap"><table><thead><tr><th></th><th>Đơn về (giờ VN)</th><th>Nhân viên</th><th>Khách</th><th>SĐT</th><th>Địa chỉ</th><th>Combo</th><th>SL</th><th>THB</th></tr></thead><tbody id="tb"></tbody></table></div>
<script>
const $=id=>document.getElementById(id);
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]);
let DON=[];
function vn(iso){const d=new Date(new Date(iso).getTime()+7*3600e3).toISOString();return d.slice(11,16)+' '+d.slice(8,10)+'/'+d.slice(5,7)+'/'+d.slice(0,4);}
async function load(){
  $('msg').textContent='Đang đọc log…';$('tb').innerHTML='';
  const q=new URLSearchParams({since:$('since').value,until:$('until').value});
  const d=await fetch('/thailand/api/khoi-phuc?'+q).then(r=>r.json()).catch(e=>({ok:false,message:e.message}));
  if(!d.ok){$('msg').textContent='❌ '+(d.message||'Lỗi');return;}
  $('since').value=d.since;$('until').value=d.until;DON=d.don;
  const cur=$('nv').value, nvs=[...new Set(DON.map(x=>x.nhan_vien||''))].sort();
  $('nv').innerHTML='<option value="">Tất cả nhân viên</option>'+nvs.map(n=>'<option'+(n===cur?' selected':'')+' value="'+esc(n)+'">'+esc(n||'(trống)')+' ('+DON.filter(x=>(x.nhan_vien||'')===n).length+')</option>').join('');
  render();
  $('msg').textContent='Log có '+d.tongLog+' đơn trong khoảng ngày, '+DON.length+' đơn không còn trong bảng.';
}
function rows(){const n=$('nv').value;return DON.filter(x=>!n||(x.nhan_vien||'')===n);}
function render(){
  $('all').checked=false;
  $('tb').innerHTML=rows().map(x=>'<tr><td><input type="checkbox" class="ck" value="'+esc(x.id)+'"></td><td>'+vn(x.at)+'<div class="muted">ngày về '+esc(x.ngay_ve)+'</div></td><td>'+esc(x.nhan_vien)+'</td><td>'+esc(x.ho_ten)+'</td><td>'+esc(x.sdt)+(x.don_khac.length?'<div class="warn">⚠️ còn đơn '+esc(x.don_khac.slice(0,3).join(', '))+'</div>':'')+'</td><td>'+esc(x.dia_chi)+'</td><td>'+esc(x.combo)+'</td><td>'+esc(x.so_luong)+'</td><td>'+esc(x.gia_thb)+'</td></tr>').join('')||'<tr><td colspan="9" class="muted">Không có đơn nào</td></tr>';
}
$('nv').onchange=render;
function toggleAll(){document.querySelectorAll('.ck').forEach(c=>c.checked=$('all').checked);}
async function restore(){
  const ids=[...document.querySelectorAll('.ck:checked')].map(c=>c.value);
  if(!ids.length){alert('Chưa chọn đơn');return;}
  if(!confirm('Khôi phục '+ids.length+' đơn?'))return;
  $('go').disabled=true;$('msg').textContent='Đang khôi phục…';
  const d=await fetch('/thailand/api/khoi-phuc',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids,since:$('since').value,until:$('until').value})}).then(r=>r.json()).catch(e=>({ok:false,message:e.message}));
  $('go').disabled=false;
  if(!d.ok){$('msg').textContent='❌ '+(d.message||'Lỗi');return;}
  alert('✅ Đã khôi phục '+d.soDon+' đơn');
  load();
}
load();
</script></body></html>`;
}

function loginHtml(err) {
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Đăng nhập — Đơn Thái Lan</title>
<style>body{margin:0;font-family:system-ui,sans-serif;background:#1A2332;color:#F1FAEE;display:grid;place-items:center;height:100vh;}
.box{background:#212E3F;padding:32px;border-radius:16px;width:320px;border:1px solid rgba(255,255,255,.08);}
h1{font-size:18px;margin:0 0 18px;}input{width:100%;padding:11px;margin-bottom:12px;border-radius:9px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;font-size:14px;box-sizing:border-box;}
button{width:100%;padding:12px;border:none;border-radius:9px;background:#2D8B8B;color:#fff;font-size:14px;font-weight:600;cursor:pointer;}
.err{color:#ff9b8a;font-size:13px;margin-bottom:12px;}</style></head>
<body><form class="box" method="POST" action="/thailand/login">
<h1>🇹🇭 Đơn hàng Thái Lan</h1>
${err ? `<div class="err">${err}</div>` : ''}
<input name="user" placeholder="Tài khoản" autofocus>
<input name="pass" type="password" placeholder="Mật khẩu">
<button type="submit">Đăng nhập</button>
</form></body></html>`;
}

// ---- HTML trang quản lý chính ----
function pageHtml() {
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Quản lý đơn Thái Lan</title>
<style>
*{box-sizing:border-box;}body{margin:0;font-family:system-ui,sans-serif;background:#1A2332;color:#F1FAEE;}
header{background:#141C28;border-bottom:1px solid rgba(255,255,255,.07);padding:14px 18px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;}
h1{font-size:17px;margin:0;flex:1;}
.btn{font-size:13px;font-weight:600;color:#fff;background:#2D8B8B;border:none;padding:8px 14px;border-radius:9px;cursor:pointer;}
.btn.g{background:#7BE3B5;color:#1A2332;}.btn.ghost{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.14);}
.link{color:#D0E3E1;font-size:13px;text-decoration:none;border:1px solid rgba(255,255,255,.14);padding:7px 12px;border-radius:9px;}
main{padding:16px;max-width:1400px;margin:0 auto;}
.filters{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;align-items:center;}
.filters input,.filters select{font-size:13px;color:#fff;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);padding:8px 10px;border-radius:8px;color-scheme:dark;}
.tabs{display:flex;gap:8px;margin-bottom:14px;}
.tab{padding:8px 14px;border-radius:9px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.1);cursor:pointer;font-size:13px;}
.tab.on{background:#2D8B8B;border-color:#2D8B8B;}
.wrap{overflow-x:auto;border-radius:12px;}
table{width:100%;border-collapse:collapse;background:#212E3F;min-width:1100px;}
th,td{padding:10px 12px;text-align:left;font-size:13px;border-bottom:1px solid rgba(255,255,255,.05);white-space:nowrap;}
th{background:#2A3A4E;color:#A3BFC0;font-size:11.5px;text-transform:uppercase;}
td.num{text-align:right;font-variant-numeric:tabular-nums;}
select.st,input.ed{font-size:12.5px;color:#fff;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:6px;padding:4px 6px;color-scheme:dark;}
input.ed{width:100px;}.st-moi{color:#A8DADC;}.st-tc{color:#7BE3B5;}.st-huy{color:#ff9b8a;}
.muted{color:#6F8B8D;}.empty{padding:36px;text-align:center;color:#6F8B8D;}
.stat-card{display:inline-block;background:#212E3F;border:1px solid rgba(255,255,255,.07);border-radius:12px;padding:14px 18px;margin:0 10px 10px 0;}
.stat-card .nv{font-size:13px;color:#A8DADC;font-weight:600;}.stat-card .big{font-size:20px;font-weight:700;color:#7BE3B5;margin-top:4px;}
.stat-card .sub{font-size:11px;color:#A3BFC0;margin-top:2px;}
.del{color:#ff9b8a;cursor:pointer;font-size:16px;}
.modal-bg{position:fixed;inset:0;background:rgba(0,0,0,.6);display:none;align-items:flex-start;justify-content:center;z-index:100;overflow-y:auto;padding:40px 16px;}
.modal-bg.show{display:flex;}
.modal{background:#212E3F;border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:24px;width:480px;max-width:100%;}
.modal h2{margin:0 0 18px;font-size:18px;}
.modal label{display:block;font-size:12px;color:#A3BFC0;margin:12px 0 5px;font-weight:600;}
.modal input,.modal select,.modal textarea{width:100%;font-family:inherit;font-size:14px;color:#fff;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:9px;padding:10px 12px;box-sizing:border-box;color-scheme:dark;}
.modal textarea{min-height:70px;resize:vertical;}
.modal .row{display:flex;gap:10px;}
.modal .row>div{flex:1;}
.modal-actions{display:flex;gap:10px;margin-top:20px;}
.modal-actions button{flex:1;padding:12px;border:none;border-radius:9px;font-size:14px;font-weight:600;cursor:pointer;}
.modal-actions .save{background:#7BE3B5;color:#1A2332;}
.modal-actions .cancel{background:rgba(255,255,255,.08);color:#F1FAEE;border:1px solid rgba(255,255,255,.14);}
.hint{font-size:11px;color:#6F8B8D;margin-top:4px;}
.sync-badge{font-size:12px;padding:5px 10px;border-radius:7px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#A3BFC0;display:inline-flex;align-items:center;gap:6px;}
.sync-badge.ok{border-color:#7BE3B5;color:#7BE3B5;}.sync-badge.err{border-color:#ff9b8a;color:#ff9b8a;}
.sync-badge.loading{opacity:.7;}
#syncModal .row{display:flex;gap:10px;margin-bottom:10px;}
#syncLog{font-size:12px;color:#A3BFC0;margin-top:12px;max-height:200px;overflow-y:auto;}
#syncLog .log-row{padding:6px 8px;border-radius:6px;background:rgba(255,255,255,.04);margin-bottom:4px;}
#syncLog .log-row.ok{border-left:3px solid #7BE3B5;}.log-row.err{border-left:3px solid #ff9b8a;}


/* Scroll ngang kép */
.wrap-outer{overflow-x:auto;-webkit-overflow-scrolling:touch;touch-action:pan-x pan-y;overscroll-behavior-x:contain;border-radius:12px;}
.wrap-top-scroll{overflow-x:auto;overflow-y:hidden;height:16px;margin-bottom:3px;-webkit-overflow-scrolling:touch;}
.wrap-top-scroll>div{height:1px;background:transparent;}
.wrap{overflow-x:visible;overflow-y:visible;border-radius:0;}
table{width:100%;border-collapse:collapse;background:#212E3F;min-width:900px;}
</style></head>
<body>
<header>
  <h1>🇹🇭 Quản lý đơn Thái Lan</h1>
  <button class="btn g" id="addBtn">+ Thêm đơn</button>
  <button class="btn" id="pushBtn" style="background:#FF9F45;color:#0B1322;">🚚 Đẩy sang hậu cần</button>
  <button class="btn" id="delSelBtn" style="background:#ff5a4d;color:#fff;display:none;">🗑 Xoá đã chọn</button>
  <a class="link" href="/thailand/api/export" id="csvBtn">⬇ Xuất CSV</a>
  <a class="link" href="/marketing-thailand.html">📊 MKT Thái Lan</a>
  <a class="link" href="/thailand/salary" id="salaryLink" style="display:none;">📊 Doanh thu Thái</a>
  <a class="link" href="/thailand/khoi-phuc" id="restoreLink" style="display:none;">♻️ Khôi phục đơn đã xoá</a>
  <a class="link" href="/pricing.html">💰 Tính giá bán</a>
  <a class="link" href="/">← Dashboard</a>
  <button class="btn ghost" id="syncBtn" style="display:none;">🔄 Đồng bộ HC</button>
  <span class="sync-badge" id="syncBadge" style="display:none;"></span>
  <a class="link" href="/thailand/logout">Đăng xuất</a>
</header>
<!-- Modal đồng bộ -->
<div class="modal-bg" id="syncModal">
  <div class="modal" style="width:520px;">
    <h2>🔄 Đồng bộ trạng thái từ hậu cần</h2>
    <p style="font-size:13px;color:#9FB0C8;margin:0 0 14px;">Kéo trạng thái đơn từ TDFFM về hệ thống, khớp theo số điện thoại.</p>
    <div style="display:flex;gap:10px;margin-bottom:14px;">
      <button class="btn g" id="syncNowBtn" style="flex:1;">▶ Bắt đầu đồng bộ ngay</button>
      <button class="btn ghost" id="syncRefreshBtn">↻ Refresh</button>
    </div>
    <div id="syncStatus" style="font-size:13px;padding:10px;background:rgba(255,255,255,.04);border-radius:8px;min-height:40px;"></div>
    <div id="syncLog"></div>
    <div class="modal-actions" style="margin-top:14px;">
      <button class="cancel modal-actions" style="flex:1;padding:10px;border:none;border-radius:9px;background:rgba(255,255,255,.08);color:#E7EEF8;font-size:14px;cursor:pointer;" id="syncClose">Đóng</button>
    </div>
  </div>
</div>
<main>
  <div class="tabs">
    <div class="tab on" data-tab="orders" id="tabOrders">📋 Danh sách đơn</div>
    <div class="tab" data-tab="stats" id="tabStats">📊 Thống kê doanh thu</div>
    <div class="tab" data-tab="registry" id="tabRegistry">📦 Sản phẩm & Link</div>
  </div>

  <div id="ordersView">
    <div class="filters">
      <input type="date" id="fTu"><span class="muted">→</span><input type="date" id="fDen">
      <select id="fQg"><option value="">Mọi quốc gia</option></select>
      <select id="fNv"><option value="">Mọi nhân viên</option></select>
      <select id="fTt"><option value="">Mọi trạng thái</option></select>
      <select id="fSp"><option value="">Mọi sản phẩm</option></select>
      <select id="fDay"><option value="">Đẩy/Chưa đẩy</option><option value="done">Đã đẩy</option><option value="pending">Chưa đẩy</option></select>
      <input id="fQ" placeholder="Tìm tên/SĐT/địa chỉ…">
      <button class="btn" id="fBtn">Lọc</button>
      <button class="btn ghost" id="fReset">Xoá lọc</button>
    </div>
    <div class="wrap-top-scroll" id="wrapTopScroll"><div id="wrapTopInner"></div></div>
<div class="wrap-outer" id="wrapOuter"><div class="wrap"><div id="tbl"></div></div></div>
  </div>

  <div id="statsView" style="display:none;">
    <div class="filters">
      <input type="date" id="sTu"><span class="muted">→</span><input type="date" id="sDen">
      <button class="btn" id="sBtn">Xem</button>
    </div>
    <div id="statsBox"></div>
  </div>

  <div class="modal-bg" id="addModal">
    <div class="modal">
      <h2>+ Thêm đơn mới</h2>
      <label>Họ tên khách</label>
      <input id="m_ten" placeholder="Tên khách hàng">
      <label>Số điện thoại</label>
      <input id="m_sdt" placeholder="SĐT">
      <label>Địa chỉ</label>
      <textarea id="m_diachi" placeholder="Địa chỉ giao hàng"></textarea>
      <label>Quốc gia</label>
      <select id="m_qg"></select>
      <label>Sản phẩm</label>
      <select id="m_mau"></select>
      <label>Combo</label>
      <select id="m_combo_sel"><option value="">— Chọn combo (hoặc nhập tay) —</option></select>
      <div class="hint">Chọn combo sẽ tự điền SL + giá. Hoặc nhập tay bên dưới.</div>
      <div class="row">
        <div><label>Số lượng</label><input id="m_sl" inputmode="numeric" placeholder="tự điền"></div>
        <div><label>Giá THB</label><input id="m_gia" inputmode="numeric" placeholder="tự điền"></div>
      </div>
      <label>Tin nhắn gốc (tuỳ chọn)</label>
      <textarea id="m_combo" placeholder="VD: คอมโบ 2 กล่อง: 549 THB..." style="min-height:50px;"></textarea>
      <label>Nhân viên marketing</label>
      <input id="m_nv" placeholder="Tên nhân viên">
      <div class="modal-actions">
        <button class="cancel" id="m_cancel">Huỷ</button>
        <button class="save" id="m_save">Lưu đơn</button>
      </div>
    </div>
  </div>

  <!-- ===== Tab Sản phẩm & Link ===== -->
  <div id="registryView" style="display:none;">
    <div style="display:flex;gap:24px;flex-wrap:wrap;">
      <!-- Cột trái: Mã mẫu mã -->
      <div style="flex:1;min-width:320px;">
        <h3 style="margin:0 0 12px;font-size:15px;">📦 Mã mẫu mã (Sản phẩm)</h3>
        <div id="prodAdminForm" style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;">
          <select id="pQg" style="width:120px;font-size:13px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;color-scheme:dark;"></select>
          <input id="pMa" placeholder="Đuôi mã (VD: GEL)" style="flex:1;min-width:120px;font-size:13px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;">
          <input id="pTen" placeholder="Tên sản phẩm (tuỳ chọn)" style="flex:1;min-width:130px;font-size:13px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;">
          <button class="btn g" id="pAdd">+ Thêm</button>
          <div style="flex:1 1 100%;font-size:11px;color:#6B7C97;" id="pHint">Chọn nước + gõ đuôi mã → tự thành mã đầy đủ</div>
        </div>
        <div id="prodList"><div class="empty">Đang tải…</div></div>
      </div>
      <!-- Cột phải: Đăng ký link -->
      <div style="flex:2;min-width:400px;">
        <h3 style="margin:0 0 12px;font-size:15px;">🔗 Đăng ký link Landing Page</h3>
        <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;">
          <select id="lQg" style="width:120px;font-size:13px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;color-scheme:dark;"></select>
          <input id="lUrl" placeholder="Dán URL landing page…" style="flex:2;min-width:180px;font-size:13px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;">
          <select id="lMau" style="flex:1;min-width:130px;font-size:13px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;color-scheme:dark;"><option value="">Chọn sản phẩm…</option></select>
          <input id="lNv" placeholder="Nhân viên (tự điền)" style="flex:1;min-width:120px;font-size:13px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;" class="lnv-input">
          <input id="lNote" placeholder="Ghi chú" style="width:110px;font-size:13px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;">
          <button class="btn" id="lAdd">+ Đăng ký</button>
        </div>
        <div id="linkList"><div class="empty">Đang tải…</div></div>
      </div>
    </div>
    <!-- Hàng dưới: Quản lý Combo -->
    <div style="margin-top:24px;">
      <h3 style="margin:0 0 12px;font-size:15px;">🎁 Combo sản phẩm (SL + giá theo combo)</h3>
      <div id="comboAdminForm" style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;align-items:flex-end;">
        <div><label style="font-size:11px;color:#9FB0C8;">Sản phẩm</label><select id="cMau" style="width:150px;font-size:13px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;color-scheme:dark;display:block;margin-top:4px;"></select></div>
        <div><label style="font-size:11px;color:#9FB0C8;">Tên combo</label><input id="cTen" placeholder="VD: 3 hộp tặng 1" style="width:160px;font-size:13px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;display:block;margin-top:4px;"></div>
        <div><label style="font-size:11px;color:#9FB0C8;">SL thực nhận</label><input id="cSl" inputmode="numeric" placeholder="4" style="width:80px;font-size:13px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;display:block;margin-top:4px;"></div>
        <div><label style="font-size:11px;color:#9FB0C8;">Giá THB</label><input id="cGia" inputmode="numeric" placeholder="849" style="width:80px;font-size:13px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;display:block;margin-top:4px;"></div>
        <button class="btn g" id="cAdd" style="margin-bottom:0;">+ Thêm</button>
      </div>
      <div id="comboList"><div class="empty">Đang tải…</div></div>
    </div>
  </div>
</main>

<script>
const $=id=>document.getElementById(id);
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const thb=n=>(Number(n)||0).toLocaleString('en-US');
let TT=[], NV=[], DSMAU=[], PRODUCTS=[], COMBOS=[], COUNTRIES=[], QG_DEFAULT='thai', MAU_DEFAULT='', IS_ADMIN=true;

function tabSwitch(t){
  $('tabOrders').classList.toggle('on',t==='orders');
  $('tabStats').classList.toggle('on',t==='stats');
  $('tabRegistry').classList.toggle('on',t==='registry');
  $('ordersView').style.display=t==='orders'?'':'none';
  $('statsView').style.display=t==='stats'?'':'none';
  $('registryView').style.display=t==='registry'?'':'none';
  if(t==='stats') loadStats();
  if(t==='registry') loadRegistry();
}
$('tabOrders').onclick=()=>tabSwitch('orders');
$('tabStats').onclick=()=>tabSwitch('stats');
$('tabRegistry').onclick=()=>tabSwitch('registry');

async function loadOrders(){
  const qs=new URLSearchParams();
  if($('fTu').value)qs.set('tu',$('fTu').value);
  if($('fDen').value)qs.set('den',$('fDen').value);
  if($('fQg').value)qs.set('qg',$('fQg').value);
  if($('fNv').value)qs.set('nv',$('fNv').value);
  if($('fTt').value)qs.set('tt',$('fTt').value);
  if($('fSp').value)qs.set('sp',$('fSp').value);
  if($('fDay').value)qs.set('day',$('fDay').value);
  if($('fQ').value)qs.set('q',$('fQ').value);
  $('tbl').innerHTML='<div class="empty">Đang tải…</div>';
  try{
    const r=await fetch('/thailand/api/orders?'+qs.toString());
    if(r.status===401){location.href='/thailand/login';return;}
    const d=await r.json();
    if(!d.ok){$('tbl').innerHTML='<div class="empty">'+esc(d.message)+'</div>';return;}
    TT=d.trangThais; NV=d.nhanViens; DSMAU=d.dsMau||[]; PRODUCTS=d.dsProducts||[]; COMBOS=d.dsCombos||[]; COUNTRIES=d.dsCountries||[]; QG_DEFAULT=d.defaultCountry||'thai'; MAU_DEFAULT=d.maMauDefault||''; IS_ADMIN=d.isAdmin!==false;
    // Ẩn nút đẩy + bộ lọc nhân viên với nhân viên thường
    if($('pushBtn')) $('pushBtn').style.display = IS_ADMIN ? '' : 'none';
    if($('delSelBtn')) $('delSelBtn').style.display = IS_ADMIN ? '' : 'none';
    if($('csvBtn')) $('csvBtn').style.display = IS_ADMIN ? '' : 'none';
    if($('syncBtn')) $('syncBtn').style.display = IS_ADMIN ? '' : 'none';
    // Ẩn form thêm sản phẩm với NV (chỉ admin thấy)
    if($('prodAdminForm')) $('prodAdminForm').style.display = IS_ADMIN ? 'flex' : 'none';
    // Link doanh thu Thái hiện cho tất cả (admin + nhân viên)
    if($('salaryLink')) $('salaryLink').style.display = '';
    if($('restoreLink')) $('restoreLink').style.display = IS_ADMIN ? '' : 'none';
    if($('fNv')) $('fNv').style.display = IS_ADMIN ? '' : 'none';
    if($('fDay')) $('fDay').style.display = IS_ADMIN ? '' : 'none';
    // fill selects
    if(IS_ADMIN && $('fNv').options.length<=1) NV.forEach(n=>$('fNv').insertAdjacentHTML('beforeend','<option>'+esc(n)+'</option>'));
    if($('fTt').options.length<=1) TT.forEach(t=>$('fTt').insertAdjacentHTML('beforeend','<option>'+esc(t)+'</option>'));
    // Fill dropdown sản phẩm (chỉ 1 lần)
    if($('fSp').options.length<=1 && PRODUCTS.length) PRODUCTS.forEach(p=>$('fSp').insertAdjacentHTML('beforeend','<option value="'+esc(p.ma_mau)+'">'+esc(p.ma_mau+(p.ten_sp?' — '+p.ten_sp:''))+'</option>'));
    // Fill dropdown quốc gia (chỉ 1 lần)
    if($('fQg').options.length<=1 && COUNTRIES.length) COUNTRIES.forEach(c=>$('fQg').insertAdjacentHTML('beforeend','<option value="'+esc(c.code)+'">'+esc(c.flag+' '+c.ten)+'</option>'));
    render(d.orders);
  }catch(e){$('tbl').innerHTML='<div class="empty">Lỗi tải dữ liệu</div>';}
}
// Tên nước từ code
function countryName(code){const c=COUNTRIES.find(x=>x.code===code);return c?c.flag+' '+c.ten:(code||'');}


  function fmtNgayVe(o) {
    var dt = o.created_at || o.ngay_ve || '';
    if (!dt) return '';
    var d = new Date(dt);
    if (isNaN(d.getTime())) return dt.toString().slice(0, 16);
    // Chuyển sang giờ VN (UTC+7)
    var vn = new Date(d.getTime() + 7 * 3600 * 1000);
    var pad = n => String(n).padStart(2,'0');
    return vn.getUTCFullYear()+'-'+pad(vn.getUTCMonth()+1)+'-'+pad(vn.getUTCDate())
      +' '+pad(vn.getUTCHours())+':'+pad(vn.getUTCMinutes());
  }

  function stCls(t){
  if(['Thành công','Hoàn tất','Giao thành công','Đã giao'].includes(t))return 'st-tc';
  if(['Huỷ','Hoàn hàng','Từ chối','Có vấn đề','Đang hoàn'].includes(t))return 'st-huy';
  if(['Mới về','Chưa xử lý'].includes(t))return 'st-moi';
  return '';
}

function prodLabel(code){
  const p=PRODUCTS.find(x=>x.ma_mau===code);
  return p&&p.ten_sp?code+' — '+p.ten_sp:code;
}
function mauSelect(o){
  const cur=o.ma_mau||MAU_DEFAULT;
  const qg=o.quoc_gia||'thai';
  // Chỉ hiện sản phẩm cùng quốc gia với đơn (fallback: tất cả nếu chưa gắn quốc gia)
  const prodCodes=PRODUCTS.filter(p=>!p.quoc_gia||p.quoc_gia===qg).map(p=>p.ma_mau);
  const list=[...new Set([cur, ...prodCodes].filter(Boolean))];
  const opts=list.map(m=>'<option value="'+esc(m)+'"'+(m===cur?' selected':'')+'>'+esc(prodLabel(m))+'</option>').join('');
  return '<select class="st mausel" style="min-width:120px" data-id="'+o.id+'">'+opts+'</select>';
}
// Chuẩn hoá SĐT (bỏ ký tự không phải số) để so khớp
function normPhone(s){return String(s==null?'':s).replace(/[^0-9]/g,'');}
// Lấy ngày (yyyy-mm-dd) từ đơn để so sánh khoảng cách ngày
function orderDateStr(o){
  // Ưu tiên ngay_ve_str (đã format chuẩn từ DB, không lệch múi giờ)
  if(o.ngay_ve_str && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(o.ngay_ve_str)) return o.ngay_ve_str;
  const raw=o.ngay_ve||o.created_at||'';
  const s=String(raw).slice(0,10);
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s)?s:'';
}
function dayDiff(d1,d2){
  if(!d1||!d2)return 999;
  return Math.abs((new Date(d1+'T00:00:00')-new Date(d2+'T00:00:00'))/86400000);
}
// Đánh dấu các đơn trùng: cùng SĐT + cùng nhân viên + ngày về cùng ngày hoặc liền kề (chênh ≤ 1 ngày)
// Bỏ qua đơn ĐÃ ĐẨY sang hậu cần (da_day=1) — không tô đỏ, không dùng để so trùng
function markDuplicates(orders){
  const dup=new Set();
  const pending=orders.filter(o=>o.da_day!=1); // chỉ xét đơn chưa đẩy
  for(let i=0;i<pending.length;i++){
    for(let j=i+1;j<pending.length;j++){
      const a=pending[i], b=pending[j];
      const pa=normPhone(a.sdt), pb=normPhone(b.sdt);
      if(!pa||pa!==pb)continue;
      const na=(a.nhan_vien||'').trim(), nb=(b.nhan_vien||'').trim();
      if(na!==nb)continue;
      if(dayDiff(orderDateStr(a),orderDateStr(b))<=1){
        dup.add(a.id); dup.add(b.id);
      }
    }
  }
  return dup;
}

function render(orders){
  if(!orders.length){$('tbl').innerHTML='<div class="empty">Chưa có đơn nào.</div>';return;}
  const dupIds=markDuplicates(orders);
  const dupCount=dupIds.size;
  let h='<div style="margin:0 0 10px;color:#9FB0C8;font-size:13px;">Tổng: <b style="color:#7BE3B5">'+orders.length+'</b> đơn'
    +(dupCount?' · <b style="color:#ff6b5a">'+dupCount+'</b> đơn nghi trùng SĐT (tô đỏ)':'')+'</div>';
  h+='<table><thead><tr>'
    +(IS_ADMIN?'<th><input type="checkbox" id="chkAll"></th>':'')
    +'<th class="num">STT</th>'
    +'<th>Quốc gia</th>'
    +'<th>Ngày về</th><th>Họ tên</th><th>SĐT</th><th>Địa chỉ</th><th>Combo</th>'
    +'<th class="num">SL</th><th class="num">Giá THB</th><th>Mã mẫu mã</th>'
    +'<th>Nhân viên</th><th>Trạng thái</th>'
    +(IS_ADMIN?'<th>Đẩy</th>':'')+(IS_ADMIN?'<th></th>':'')+'</tr></thead><tbody>';
  orders.forEach((o,idx)=>{
    const ttList = (o.trang_thai && !TT.includes(o.trang_thai)) ? [o.trang_thai, ...TT] : TT;
    const ttOpts=ttList.map(t=>'<option'+(t===o.trang_thai?' selected':'')+'>'+esc(t)+'</option>').join('');
    const dayBadge = o.da_day==1
      ? '<span style="color:#7BE3B5;font-size:12px;">✓ Đã đẩy</span>'
      : '<span style="color:#6B7C97;font-size:12px;">—</span>';
    const isDup=dupIds.has(o.id);
    const dupStyle=isDup?'color:#ff5a4d;font-weight:600;':'';         // tô đỏ tên
    const dupStyleAddr=isDup?'color:#ff5a4d;font-weight:600;':'';     // địa chỉ (ghi đè màu muted)
    h+='<tr'+(isDup?' title="Nghi trùng SĐT trong 2 ngày (cùng nhân viên)"':'')+'>'
      +(IS_ADMIN?'<td><input type="checkbox" class="chk" data-id="'+o.id+'"'+(o.da_day==1?' data-day="1" title="Đã đẩy — chỉ dùng để xoá"':'')+'></td>':'')
      +'<td class="num" style="color:#6B7C97">'+(idx+1)+'</td>'
      +'<td style="white-space:nowrap;font-size:12px;">'+esc(countryName(o.quoc_gia||'thai'))+'</td>'
      +'<td>'+esc(fmtNgayVe(o))+'</td>'
      +'<td style="'+dupStyle+'">'+esc(o.ho_ten)+'</td>'
      +'<td style="'+dupStyle+'">'+esc(o.sdt)+'</td>'
      +'<td class="muted" style="'+dupStyleAddr+'">'+esc(o.dia_chi)+'</td>'
      +'<td class="muted" style="max-width:180px;white-space:normal;font-size:11px;">'+esc(o.combo)+'</td>'
      +'<td class="num"><input class="ed ednum edsl" data-id="'+o.id+'" value="'+esc(o.so_luong||0)+'" style="width:55px;text-align:right"></td>'
      +'<td class="num"><input class="ed ednum edgia" data-id="'+o.id+'" value="'+esc(o.gia_thb||0)+'" style="width:75px;text-align:right"></td>'
      +'<td>'+mauSelect(o)+'</td>'
      +'<td><input class="ed ednv" data-id="'+o.id+'" value="'+esc(o.nhan_vien||'')+'"></td>'
      +'<td><select class="st sttt" data-id="'+o.id+'" data-cls="'+stCls(o.trang_thai)+'">'+ttOpts+'</select></td>'
      +(IS_ADMIN?'<td>'+dayBadge+'</td>':'')
      +(IS_ADMIN?'<td><span class="del delbtn" data-id="'+o.id+'">✕</span></td>':'')
      +'</tr>';
  });
  h+='</tbody></table>';
  $('tbl').innerHTML=h;
  document.dispatchEvent(new Event('thaiTableRendered'));
  // Gắn sự kiện (tránh onchange inline để không lỗi escape)
  document.querySelectorAll('.mausel').forEach(el=>el.onchange=()=>upd(+el.dataset.id,'ma_mau',el.value));
  document.querySelectorAll('.ednv').forEach(el=>el.onchange=()=>upd(+el.dataset.id,'nhan_vien',el.value));
  document.querySelectorAll('.sttt').forEach(el=>{ if(el.dataset.cls) el.classList.add(el.dataset.cls); el.onchange=()=>upd(+el.dataset.id,'trang_thai',el.value); });
  document.querySelectorAll('.edsl').forEach(el=>el.onchange=()=>upd(+el.dataset.id,'so_luong',parseInt(el.value.replace(/[^0-9]/g,''),10)||0));
  document.querySelectorAll('.edgia').forEach(el=>el.onchange=()=>upd(+el.dataset.id,'gia_thb',parseInt(el.value.replace(/[^0-9]/g,''),10)||0));
  document.querySelectorAll('.delbtn').forEach(el=>el.onclick=()=>del(+el.dataset.id));
  if($('chkAll')) $('chkAll').onchange=function(){ toggleAll(this); };
}
function toggleAll(box){
  document.querySelectorAll('.chk').forEach(c=>c.checked=box.checked);
}
async function pushSelected(){
  const ids=[...document.querySelectorAll('.chk:checked:not([data-day])')].map(c=>+c.dataset.id);
  if(!ids.length){ alert('Chưa chọn đơn nào chưa đẩy để đẩy'); return; }
  if(!confirm('Đẩy '+ids.length+' đơn sang hệ thống hậu cần?')) return;
  try{
    const r=await fetch('/thailand/api/push',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids})});
    const d=await r.json();
    if(d.ok){ alert('✅ '+d.message); loadOrders(); }
    else alert('❌ '+(d.message||'Lỗi đẩy đơn'));
  }catch(e){ alert('Lỗi kết nối khi đẩy đơn'); }
}

async function upd(id,field,value){
  try{await fetch('/thailand/api/order/update',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,field,value})});}catch(e){}
}
async function delSelected(){
  const ids=[...document.querySelectorAll('.chk:checked')].map(c=>+c.dataset.id);
  if(!ids.length){ alert('Chưa chọn đơn nào để xoá'); return; }
  const daDay=document.querySelectorAll('.chk:checked[data-day]').length;
  if(!confirm('Xoá '+ids.length+' đơn đã chọn?'+(daDay?'\\n⚠️ Trong đó '+daDay+' đơn đã đẩy sang hậu cần.':'')+'\\nĐơn bị xoá hẳn (chỉ khôi phục được từ log webhook ở trang "Khôi phục đơn đã xoá").')) return;
  try{
    const r=await fetch('/thailand/api/order/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids})});
    const d=await r.json();
    if(d.ok){ alert('✅ Đã xoá '+d.deleted+' đơn'); loadOrders(); }
    else alert('❌ '+(d.message||'Lỗi xoá đơn'));
  }catch(e){ alert('Lỗi kết nối khi xoá đơn'); }
}
async function del(id){
  if(!confirm('Xoá đơn này?'))return;
  try{await fetch('/thailand/api/order/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id})});loadOrders();}catch(e){}
}

function fillModalCombos(){
  const mau=$('m_mau').value;
  const sel=$('m_combo_sel');
  sel.innerHTML='<option value="">— Chọn combo (hoặc nhập tay) —</option>';
  COMBOS.filter(c=>c.ma_mau===mau).forEach(c=>{
    sel.insertAdjacentHTML('beforeend','<option value="'+c.id+'" data-sl="'+c.so_luong+'" data-gia="'+c.gia_thb+'">'+esc(c.ten_combo||c.gia_thb+' THB')+' → SL: '+c.so_luong+' · '+c.gia_thb+' THB</option>');
  });
  $('m_sl').value='';$('m_gia').value='';
}
function fillModalProducts(){
  const qg=$('m_qg').value;
  const sel=$('m_mau');
  sel.innerHTML='';
  // Chỉ hiện sản phẩm cùng nước đang chọn
  const list=PRODUCTS.filter(p=>!p.quoc_gia||p.quoc_gia===qg);
  if(!list.length){ sel.innerHTML='<option value="">(chưa có SP nước này)</option>'; }
  list.forEach(p=>sel.insertAdjacentHTML('beforeend','<option value="'+esc(p.ma_mau)+'">'+esc(p.ma_mau+(p.ten_sp?' — '+p.ten_sp:''))+'</option>'));
  fillModalCombos();
}
function openAddModal(){
  ['m_ten','m_sdt','m_diachi','m_combo','m_sl','m_gia','m_nv'].forEach(id=>$(id).value='');
  // Fill dropdown quốc gia
  const qsel=$('m_qg');
  qsel.innerHTML='';
  (COUNTRIES.length?COUNTRIES:[{code:'thai',flag:'🇹🇭',ten:'Thái Lan'}]).forEach(c=>qsel.insertAdjacentHTML('beforeend','<option value="'+esc(c.code)+'"'+(c.code===QG_DEFAULT?' selected':'')+'>'+esc(c.flag+' '+c.ten)+'</option>'));
  qsel.onchange=fillModalProducts;
  // Fill sản phẩm theo nước đang chọn
  fillModalProducts();
  // Chọn SP → fill combo
  $('m_mau').onchange=fillModalCombos;
  // Chọn combo → tự điền SL + giá
  $('m_combo_sel').onchange=function(){
    const opt=this.options[this.selectedIndex];
    if(opt&&opt.dataset.sl){$('m_sl').value=opt.dataset.sl;$('m_gia').value=opt.dataset.gia;}
  };
  $('addModal').classList.add('show');
  $('m_ten').focus();
}
function closeAddModal(){ $('addModal').classList.remove('show'); }
$('addBtn').onclick=openAddModal;
$('pushBtn').onclick=pushSelected;
$('delSelBtn').onclick=delSelected;
$('m_cancel').onclick=closeAddModal;
// Bấm ra ngoài modal KHÔNG đóng (tránh mất dữ liệu khi lỡ tay) — chỉ đóng bằng nút
$('m_save').onclick=async()=>{
  const ho_ten=$('m_ten').value.trim();
  if(!ho_ten && !$('m_sdt').value.trim()){ alert('Cần ít nhất Tên hoặc SĐT'); return; }
  const body={
    ho_ten, sdt:$('m_sdt').value.trim(), dia_chi:$('m_diachi').value.trim(),
    combo:$('m_combo').value.trim(), nhan_vien:$('m_nv').value.trim(),
    ma_mau:$('m_mau').value||MAU_DEFAULT, quoc_gia:$('m_qg').value||QG_DEFAULT
  };
  const sl=parseInt(($('m_sl').value||'').replace(/[^\d]/g,''),10);
  const gia=parseInt(($('m_gia').value||'').replace(/[^\d]/g,''),10);
  if(sl>0) body.so_luong=sl;
  if(gia>0) body.gia_thb=gia;
  try{
    await fetch('/thailand/api/order/add',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    closeAddModal(); loadOrders();
  }catch(e){ alert('Lỗi thêm đơn'); }
};

// ===== SYNC =====
async function fetchSyncStatus(){
  try{
    const r=await fetch('/thailand/api/sync-status');
    if(r.status===401||r.status===403)return null;
    return await r.json();
  }catch(e){return null;}
}

function fmtTime(iso){
  if(!iso)return '—';
  const d=new Date(iso);
  return d.toLocaleDateString('vi-VN')+' '+d.toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit'});
}

function renderSyncStatus(data){
  if(!data){$('syncStatus').innerHTML='<span style="color:#6B7C97">Không lấy được trạng thái</span>';return;}
  const last=data.last;
  if(!last){$('syncStatus').innerHTML='<span style="color:#6B7C97">Chưa đồng bộ lần nào</span>';return;}
  const ok=last.ok;
  const color=ok?'#7BE3B5':'#ff9b8a';
  $('syncStatus').innerHTML='<span style="color:'+color+';font-weight:600;">'+(ok?'✅':'❌')+' '+esc(last.message||'')+'</span>'
    +'<div style="margin-top:6px;font-size:11px;color:#6B7C97;">'
    +(last.tdffmOrders!=null?'TDFFM: <b style="color:#E7EEF8">'+last.tdffmOrders+'</b> đơn · ':'')
    +(last.dbOrders!=null?'DB: <b style="color:#E7EEF8">'+last.dbOrders+'</b> đơn · ':'')
    +(last.updated!=null?'Cập nhật: <b style="color:#7BE3B5">'+last.updated+'</b> · ':'')
    +'Lúc: '+fmtTime(last.finishedAt||last.at)+'</div>';

  // Cập nhật badge trên header
  const badge=$('syncBadge');
  badge.style.display='inline-flex';
  if(ok){badge.className='sync-badge ok';badge.textContent='✓ Sync '+fmtTime(last.finishedAt||last.at);}
  else{badge.className='sync-badge err';badge.textContent='⚠ Sync lỗi';}

  // Log lịch sử
  if(data.logs&&data.logs.length){
    let h='<div style="font-size:11px;color:#6B7C97;margin:10px 0 5px;">Lịch sử 5 lần gần nhất:</div>';
    [...data.logs].reverse().forEach(l=>{
      if(typeof l!=='object')return;
      const c=l.ok?'ok':'err';
      h+='<div class="log-row '+c+'">'+(l.ok?'✅':'❌')+' '+esc(l.message||'')+' <span style="float:right;color:#6B7C97">'+fmtTime(l.finishedAt||l.at)+'</span></div>';
    });
    $('syncLog').innerHTML=h;
  }
}

async function openSyncModal(){
  $('syncModal').classList.add('show');
  $('syncStatus').innerHTML='<span style="color:#6B7C97">Đang tải...</span>';
  $('syncLog').innerHTML='';
  const data=await fetchSyncStatus();
  renderSyncStatus(data);
}

$('syncClose').onclick=()=>$('syncModal').classList.remove('show');
$('syncBtn').onclick=openSyncModal;

$('syncRefreshBtn').onclick=async()=>{
  $('syncStatus').innerHTML='<span style="color:#6B7C97">Đang tải...</span>';
  const data=await fetchSyncStatus();
  renderSyncStatus(data);
};

$('syncNowBtn').onclick=async()=>{
  $('syncNowBtn').disabled=true;
  $('syncNowBtn').textContent='⏳ Đang đồng bộ...';
  $('syncStatus').innerHTML='<span style="color:#9FB0C8">Đang gọi API TDFFM, vui lòng chờ...</span>';
  try{
    await fetch('/thailand/api/sync-now',{method:'POST',headers:{'Content-Type':'application/json'}});
    // Poll mỗi 2s trong tối đa 30s để chờ kết quả
    let tries=0;
    const poll=setInterval(async()=>{
      tries++;
      const data=await fetchSyncStatus();
      if(data&&data.last&&data.last.finishedAt){
        clearInterval(poll);
        renderSyncStatus(data);
        $('syncNowBtn').disabled=false;
        $('syncNowBtn').textContent='▶ Bắt đầu đồng bộ ngay';
        loadOrders(); // refresh bảng đơn
      }
      if(tries>=15){
        clearInterval(poll);
        $('syncStatus').innerHTML='<span style="color:#ff9b8a">Quá thời gian chờ, thử refresh lại</span>';
        $('syncNowBtn').disabled=false;
        $('syncNowBtn').textContent='▶ Bắt đầu đồng bộ ngay';
      }
    },2000);
  }catch(e){
    $('syncStatus').innerHTML='<span style="color:#ff9b8a">Lỗi kết nối: '+esc(e.message)+'</span>';
    $('syncNowBtn').disabled=false;
    $('syncNowBtn').textContent='▶ Bắt đầu đồng bộ ngay';
  }
};

$('fBtn').onclick=loadOrders;
$('fReset').onclick=()=>{['fTu','fDen','fQg','fNv','fTt','fSp','fDay','fQ'].forEach(id=>$(id).value='');loadOrders();};

async function loadStats(){
  const qs=new URLSearchParams();
  if($('sTu').value)qs.set('tu',$('sTu').value);
  if($('sDen').value)qs.set('den',$('sDen').value);
  $('statsBox').innerHTML='<div class="empty">Đang tải…</div>';
  try{
    const r=await fetch('/thailand/api/stats?'+qs.toString());
    const d=await r.json();
    if(!d.ok){$('statsBox').innerHTML='<div class="empty">'+esc(d.message)+'</div>';return;}
    if(!d.stats.length){$('statsBox').innerHTML='<div class="empty">Chưa có dữ liệu.</div>';return;}
    let h='';
    d.stats.forEach(s=>{
      h+='<div class="stat-card"><div class="nv">'+esc(s.nhan_vien||'(chưa gán)')+'</div>'
        +'<div class="big">'+thb(s.doanh_thu_thb)+' THB</div>'
        +'<div class="sub">'+s.so_don+' đơn · '+s.don_thanh_cong+' thành công · '+(s.tong_sl||0)+' sp</div></div>';
    });
    $('statsBox').innerHTML=h;
  }catch(e){$('statsBox').innerHTML='<div class="empty">Lỗi tải dữ liệu</div>';}
}
$('sBtn').onclick=loadStats;


// Scroll kép: đồng bộ thanh trên ↔ bảng
function initDualScroll() {
  var top = document.getElementById('wrapTopScroll');
  var outer = document.getElementById('wrapOuter');
  var inner = document.getElementById('wrapTopInner');
  if (!top || !outer || !inner) return;
  function updateWidth() {
    var tbl = outer.querySelector('table');
    if (tbl) inner.style.width = tbl.offsetWidth + 'px';
  }
  updateWidth();
  var lock = false;
  top.addEventListener('scroll', function() {
    if (lock) return; lock = true; outer.scrollLeft = top.scrollLeft; lock = false;
  }, {passive: true});
  outer.addEventListener('scroll', function() {
    if (lock) return; lock = true; top.scrollLeft = outer.scrollLeft; lock = false;
  }, {passive: true});
  document.addEventListener('thaiTableRendered', function() {
    setTimeout(updateWidth, 50);
    top.scrollLeft = 0; outer.scrollLeft = 0;
  });
  if (window.ResizeObserver) {
    new ResizeObserver(updateWidth).observe(outer);
  }
}
setTimeout(initDualScroll, 300);

// ===== REGISTRY TAB: Sản phẩm + Link =====
let REG_PRODUCTS=[], REG_LINKS=[], REG_COMBOS=[], REG_COUNTRIES=[], REG_QG_DEFAULT='thai', REG_IS_ADMIN=true, REG_MY_NAME='';

async function loadRegistry(){
  try{
    const [pRes, lRes, cRes]=await Promise.all([
      fetch('/thailand/api/products').then(r=>r.json()),
      fetch('/thailand/api/links').then(r=>r.json()),
      fetch('/thailand/api/combos').then(r=>r.json())
    ]);
    REG_PRODUCTS=pRes.ok?pRes.products:[];
    REG_LINKS=lRes.ok?lRes.links:[];
    REG_COMBOS=cRes.ok?cRes.combos:[];
    REG_COUNTRIES=pRes.dsCountries||lRes.dsCountries||[];
    REG_QG_DEFAULT=pRes.defaultCountry||'thai';
    REG_IS_ADMIN=lRes.isAdmin!==false;
    // Fill dropdown quốc gia ở form thêm sản phẩm + form đăng ký link (chỉ 1 lần)
    if($('pQg') && $('pQg').options.length===0){
      REG_COUNTRIES.forEach(c=>$('pQg').insertAdjacentHTML('beforeend','<option value="'+esc(c.code)+'"'+(c.code===REG_QG_DEFAULT?' selected':'')+'>'+esc(c.flag+' '+c.ten)+'</option>'));
      $('pQg').onchange=updateProdHint; updateProdHint();
    }
    if($('lQg') && $('lQg').options.length===0){
      REG_COUNTRIES.forEach(c=>$('lQg').insertAdjacentHTML('beforeend','<option value="'+esc(c.code)+'"'+(c.code===REG_QG_DEFAULT?' selected':'')+'>'+esc(c.flag+' '+c.ten)+'</option>'));
      $('lQg').onchange=fillLinkProducts;
    }
    fillLinkProducts();
    // Fill dropdown sản phẩm ở form thêm combo
    const csel=$('cMau');
    csel.innerHTML='<option value="">Chọn SP…</option>';
    REG_PRODUCTS.forEach(p=>csel.insertAdjacentHTML('beforeend','<option value="'+esc(p.ma_mau)+'">'+esc(p.ma_mau+(p.ten_sp?' — '+p.ten_sp:''))+'</option>'));
    // Ẩn form thêm SP + combo nếu không phải admin
    if($('prodAdminForm'))$('prodAdminForm').style.display=REG_IS_ADMIN?'flex':'none';
    if($('comboAdminForm'))$('comboAdminForm').style.display=REG_IS_ADMIN?'flex':'none';
    // NV: ẩn field tên (tự gán)
    const lnvEl=$('lNv');
    if(!REG_IS_ADMIN && lnvEl){lnvEl.style.display='none';lnvEl.value='';}
    else if(lnvEl) lnvEl.style.display='';
    renderProducts();
    renderLinks();
    renderCombos();
  }catch(e){
    $('prodList').innerHTML='<div class="empty">Lỗi tải dữ liệu</div>';
    $('linkList').innerHTML='<div class="empty">Lỗi tải dữ liệu</div>';
  }
}

// Cập nhật gợi ý prefix khi chọn nước ở form thêm sản phẩm
function updateProdHint(){
  const qg=$('pQg').value;
  const c=REG_COUNTRIES.find(x=>x.code===qg);
  const duoi=($('pMa').value.trim().toUpperCase())||'GEL';
  if(c && $('pHint')) $('pHint').textContent='Mã đầy đủ sẽ là: '+c.prefix+'-'+duoi;
}
// Fill dropdown sản phẩm trong form link — chỉ hiện SP cùng nước đang chọn
function fillLinkProducts(){
  const sel=$('lMau'); if(!sel) return;
  const qg=$('lQg')?$('lQg').value:'';
  sel.innerHTML='<option value="">Chọn sản phẩm…</option>';
  REG_PRODUCTS.filter(p=>!qg||!p.quoc_gia||p.quoc_gia===qg).forEach(p=>
    sel.insertAdjacentHTML('beforeend','<option value="'+esc(p.ma_mau)+'">'+esc(p.ma_mau+(p.ten_sp?' — '+p.ten_sp:''))+'</option>'));
}

function cName(code){const c=REG_COUNTRIES.find(x=>x.code===code);return c?c.flag+' '+c.ten:(code||'');}

function renderProducts(){
  if(!REG_PRODUCTS.length){$('prodList').innerHTML='<div class="empty">Chưa có sản phẩm nào. Admin thêm mã mẫu mã ở trên.</div>';return;}
  let h='<table style="min-width:auto;"><thead><tr><th>Quốc gia</th><th>Mã mẫu mã</th><th>Tên sản phẩm</th>'+(REG_IS_ADMIN?'<th></th>':'')+'</tr></thead><tbody>';
  REG_PRODUCTS.forEach(p=>{
    h+='<tr><td style="font-size:12px;white-space:nowrap;">'+esc(cName(p.quoc_gia||'thai'))+'</td>'
      +'<td><b>'+esc(p.ma_mau)+'</b></td>'
      +'<td>'+(REG_IS_ADMIN
        ?'<input class="ed edprod" data-id="'+p.id+'" value="'+esc(p.ten_sp||'')+'" placeholder="Nhập tên sản phẩm…" style="min-width:160px;">'
        :'<span class="muted">'+esc(p.ten_sp||'—')+'</span>')+'</td>';
    if(REG_IS_ADMIN) h+='<td><span class="del" style="cursor:pointer" onclick="delProd('+p.id+')">✕</span></td>';
    h+='</tr>';
  });
  h+='</tbody></table>';
  $('prodList').innerHTML=h;
  // Gắn sự kiện sửa tên sản phẩm
  document.querySelectorAll('.edprod').forEach(el=>el.onchange=()=>updProd(+el.dataset.id,el.value));
}

function renderLinks(){
  if(!REG_LINKS.length){$('linkList').innerHTML='<div class="empty">Chưa có link nào. Chọn nước, dán URL và chọn sản phẩm để đăng ký.</div>';return;}
  let h='<table style="min-width:auto;"><thead><tr><th>Quốc gia</th><th>URL Landing Page</th><th>Sản phẩm</th><th>Nhân viên</th><th>Ghi chú</th><th></th></tr></thead><tbody>';
  REG_LINKS.forEach(lk=>{
    const pName=REG_PRODUCTS.find(p=>p.ma_mau===lk.ma_mau);
    h+='<tr><td style="font-size:12px;white-space:nowrap;">'+esc(cName(lk.quoc_gia||'thai'))+'</td>'
      +'<td style="max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="'+esc(lk.url_pattern)+'"><a href="'+esc(lk.url_pattern)+'" target="_blank" style="color:#9DB2FF;">'+esc(lk.url_pattern)+'</a></td>'
      +'<td><b>'+esc(lk.ma_mau||'—')+'</b>'+(pName&&pName.ten_sp?' <span class="muted">'+esc(pName.ten_sp)+'</span>':'')+'</td>'
      +'<td>'+esc(lk.nhan_vien||'—')+'</td>'
      +'<td class="muted">'+esc(lk.ghi_chu||'')+'</td>'
      +'<td><span class="del" style="cursor:pointer" onclick="delLink('+lk.id+')">✕</span></td></tr>';
  });
  h+='</tbody></table>';
  $('linkList').innerHTML=h;
}

// Thêm sản phẩm
$('pAdd').onclick=async()=>{
  const ma=$('pMa').value.trim();
  if(!ma){alert('Nhập đuôi mã (VD: GEL)');return;}
  try{
    const r=await fetch('/thailand/api/product/add',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ma_mau:ma,ten_sp:$('pTen').value.trim(),quoc_gia:$('pQg').value})});
    const d=await r.json();
    if(!d.ok){alert(d.message||'Lỗi');return;}
    $('pMa').value='';$('pTen').value='';updateProdHint();
    loadRegistry();
    // Reset filter SP ở tab đơn để load lại danh sách mới
    $('fSp').innerHTML='<option value="">Mọi sản phẩm</option>';
  }catch(e){alert('Lỗi kết nối');}
};

// Sửa tên sản phẩm (inline)
async function updProd(id,ten_sp){
  try{await fetch('/thailand/api/product/update',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,ten_sp})});}catch(e){}
}

// Xoá sản phẩm
async function delProd(id){
  if(!confirm('Xoá sản phẩm này?'))return;
  try{
    await fetch('/thailand/api/product/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id})});
    loadRegistry();
    $('fSp').innerHTML='<option value="">Mọi sản phẩm</option>';
  }catch(e){}
}

// Đăng ký link
$('lAdd').onclick=async()=>{
  const url=$('lUrl').value.trim();
  const mau=$('lMau').value;
  if(!url){alert('Dán URL landing page');return;}
  if(!mau){alert('Chọn sản phẩm');return;}
  try{
    const body={url_pattern:url,ma_mau:mau,ghi_chu:$('lNote').value.trim(),quoc_gia:$('lQg')?$('lQg').value:''};
    // Admin có thể chỉ định NV
    const nvVal=$('lNv').value.trim();
    if(nvVal) body.nhan_vien=nvVal;
    const r=await fetch('/thailand/api/link/add',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const d=await r.json();
    if(!d.ok){alert(d.message||'Lỗi');return;}
    $('lUrl').value='';$('lNote').value='';
    loadRegistry();
  }catch(e){alert('Lỗi kết nối');}
};

// Xoá link
async function delLink(id){
  if(!confirm('Xoá link này?'))return;
  try{
    await fetch('/thailand/api/link/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id})});
    loadRegistry();
  }catch(e){}
}

// ===== COMBO MANAGEMENT =====
function renderCombos(){
  if(!REG_COMBOS.length){$('comboList').innerHTML='<div class="empty">Chưa có combo nào. Admin thêm combo cho từng sản phẩm ở trên.</div>';return;}
  // Gom theo sản phẩm
  const grouped={};
  REG_COMBOS.forEach(c=>{
    if(!grouped[c.ma_mau]) grouped[c.ma_mau]=[];
    grouped[c.ma_mau].push(c);
  });
  let h='';
  for(const [mau,combos] of Object.entries(grouped)){
    const pName=REG_PRODUCTS.find(p=>p.ma_mau===mau);
    h+='<div style="margin-bottom:16px;"><div style="font-size:13px;font-weight:600;color:#9DB2FF;margin-bottom:6px;">'+esc(mau)+(pName&&pName.ten_sp?' — '+esc(pName.ten_sp):'')+'</div>';
    h+='<table style="min-width:auto;"><thead><tr><th>Tên combo</th><th class="num">SL thực nhận</th><th class="num">Giá THB</th>'+(REG_IS_ADMIN?'<th></th>':'')+'</tr></thead><tbody>';
    combos.forEach(c=>{
      h+='<tr><td>'+(REG_IS_ADMIN?'<input class="ed edcten" data-id="'+c.id+'" value="'+esc(c.ten_combo||'')+'" placeholder="Tên combo" style="min-width:140px;">':esc(c.ten_combo||'—'))+'</td>'
        +'<td class="num">'+(REG_IS_ADMIN?'<input class="ed edcsl" data-id="'+c.id+'" value="'+c.so_luong+'" style="width:60px;text-align:right;">':c.so_luong)+'</td>'
        +'<td class="num">'+(REG_IS_ADMIN?'<input class="ed edcgia" data-id="'+c.id+'" value="'+c.gia_thb+'" style="width:70px;text-align:right;">':c.gia_thb+' ฿')+'</td>';
      if(REG_IS_ADMIN) h+='<td><span class="del" style="cursor:pointer" onclick="delCombo('+c.id+')">✕</span></td>';
      h+='</tr>';
    });
    h+='</tbody></table></div>';
  }
  $('comboList').innerHTML=h;
  // Inline edit events
  document.querySelectorAll('.edcten').forEach(el=>el.onchange=()=>updCombo(+el.dataset.id,{ten_combo:el.value}));
  document.querySelectorAll('.edcsl').forEach(el=>el.onchange=()=>updCombo(+el.dataset.id,{so_luong:parseInt(el.value)||1}));
  document.querySelectorAll('.edcgia').forEach(el=>el.onchange=()=>updCombo(+el.dataset.id,{gia_thb:parseInt(el.value)||0}));
}

// Thêm combo
$('cAdd').onclick=async()=>{
  const mau=$('cMau').value;
  const gia=parseInt(($('cGia').value||'').replace(/\D/g,''),10);
  const sl=parseInt(($('cSl').value||'').replace(/\D/g,''),10);
  if(!mau){alert('Chọn sản phẩm');return;}
  if(!gia){alert('Nhập giá THB');return;}
  if(!sl){alert('Nhập số lượng thực nhận');return;}
  try{
    const r=await fetch('/thailand/api/combo/add',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ma_mau:mau,ten_combo:$('cTen').value.trim(),so_luong:sl,gia_thb:gia})});
    const d=await r.json();
    if(!d.ok){alert(d.message||'Lỗi');return;}
    $('cTen').value='';$('cSl').value='';$('cGia').value='';
    loadRegistry();
  }catch(e){alert('Lỗi kết nối');}
};

// Sửa combo inline
async function updCombo(id,fields){
  // Lấy giá trị hiện tại của combo rồi merge
  const c=REG_COMBOS.find(x=>x.id===id);
  if(!c) return;
  const body={id, ten_combo:fields.ten_combo!==undefined?fields.ten_combo:c.ten_combo, so_luong:fields.so_luong!==undefined?fields.so_luong:c.so_luong, gia_thb:fields.gia_thb!==undefined?fields.gia_thb:c.gia_thb};
  try{await fetch('/thailand/api/combo/update',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});}catch(e){}
}

// Xoá combo
async function delCombo(id){
  if(!confirm('Xoá combo này?'))return;
  try{
    await fetch('/thailand/api/combo/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id})});
    loadRegistry();
  }catch(e){}
}

(function(){
  var fmt=function(d){return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);};
  var t=new Date(),y=new Date(t); y.setDate(t.getDate()-1);
  if(!$('fTu').value)$('fTu').value=fmt(y);
  if(!$('fDen').value)$('fDen').value=fmt(t);
})();
loadOrders();
</script>
</body></html>`;
}
