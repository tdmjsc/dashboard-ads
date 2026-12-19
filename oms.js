// =====================================================================
//  MODULE QUẢN LÝ ĐƠN HÀNG (OMS) — oms.js
//  Pattern giống thailand.js: AN TOÀN, lazy DB, try/catch toàn bộ
//  Mount vào server.js: mountOMS(app, { mysql, express })
// =====================================================================
import { sendApns, apnsConfigured } from './apns.js';
import { sendFcm, fcmConfigured } from './fcm.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { misaClient, buildInvoice, seriesInfo, isTokenError, isRetryError, MisaError } from './misa-invoice.js';
import { omsDateBoundary } from './oms-date.js';
import { mountKhoHang, khopSp } from './oms-kho-hang.js';
import { docBangKe, gopTheoMa, phanLoai } from './oms-doi-soat.js';
import { mountTonTuDong } from './oms-ton-tu-dong.js';
import { mountKeToan } from './oms-ke-toan.js';
import { mountZalo } from './oms-zalo.js';
import { mountCongViec } from './oms-cong-viec.js';
import { adRefFromUtm, hasUtm, findFbclid, adIdFromFbclid, utmFromUrl, landingKey, guessByLanding, landingCands, campLandings, addLandingHist, AD_REF_FROM } from './oms-ad-ref.js';

// ---- Trạng thái đơn hàng hợp lệ ----
const TRANG_THAI = ['Đơn mới', 'Đã chốt', 'Đang ship', 'Ship thành công', 'Hoàn thành công', 'Không mua',
  'KNM lần 1', 'KNM lần 2', 'KNM lần 3', 'KNM lần 4', 'KNM lần 5', 'KNM lần 6'];

// Cùng nguồn cơ cấu team với trang nhân viên; luôn gồm đơn của chính mình.
export function getOmsMarketingTeam(user, getTeamLead) {
  if (user.role !== 'marketing') return null;
  const members = getTeamLead()[user.ho_ten] || [];
  return [...new Set([user.ho_ten, ...members])];
}

// ---- Danh sách Tỉnh/Thành phố Việt Nam (63 tỉnh) ----
const TINH_TP = [
  'Hà Nội','Hồ Chí Minh','Đà Nẵng','Hải Phòng','Cần Thơ',
  'An Giang','Bà Rịa - Vũng Tàu','Bắc Giang','Bắc Kạn','Bạc Liêu',
  'Bắc Ninh','Bến Tre','Bình Định','Bình Dương','Bình Phước',
  'Bình Thuận','Cà Mau','Cao Bằng','Đắk Lắk','Đắk Nông',
  'Điện Biên','Đồng Nai','Đồng Tháp','Gia Lai','Hà Giang',
  'Hà Nam','Hà Tĩnh','Hải Dương','Hậu Giang','Hòa Bình',
  'Hưng Yên','Khánh Hòa','Kiên Giang','Kon Tum','Lai Châu',
  'Lâm Đồng','Lạng Sơn','Lào Cai','Long An','Nam Định',
  'Nghệ An','Ninh Bình','Ninh Thuận','Phú Thọ','Phú Yên',
  'Quảng Bình','Quảng Nam','Quảng Ngãi','Quảng Ninh','Quảng Trị',
  'Sóc Trăng','Sơn La','Tây Ninh','Thái Bình','Thái Nguyên',
  'Thanh Hóa','Thừa Thiên Huế','Tiền Giang','Trà Vinh','Tuyên Quang',
  'Vĩnh Long','Vĩnh Phúc','Yên Bái'
];

// ---- Hàm tách địa chỉ Việt Nam ----
// Input: "123 Nguyễn Huệ, Phường Bến Nghé, Quận 1, TP Hồ Chí Minh"
// Output: { tinh, quan, phuong, diaChi }
// Ngày đăng SP: 'YYYY-MM-DD' hoặc 'DD/MM/YYYY' (như sheet) → 'YYYY-MM-DD'; trống / sai → null
export function spNgay(v) {
  const t = String(v == null ? '' : v).trim();
  let y, m, d, k;
  if ((k = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) [, y, m, d] = k;
  else if ((k = t.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/))) { [, d, m, y] = k; if (y.length === 2) y = '20' + y; }
  else return null;
  const dt = new Date(Date.UTC(+y, +m - 1, +d));
  if (isNaN(dt) || dt.getUTCDate() !== +d || dt.getUTCMonth() !== +m - 1) return null;
  return dt.toISOString().slice(0, 10);
}

function parseAddress(raw) {
  if (!raw) return { tinh: '', quan: '', phuong: '', diaChi: '' };
  const s = raw.trim();

  // Tách theo dấu phẩy hoặc dấu gạch ngang
  const parts = s.split(/[,\-]+/).map(p => p.trim()).filter(Boolean);

  let tinh = '', quan = '', phuong = '', diaChiParts = [];

  // Duyệt từ CUỐI lên (địa chỉ VN thường: chi tiết, phường, quận, tỉnh)
  const used = new Set();

  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    const low = p.toLowerCase().replace(/\s+/g, ' ');

    // Tìm Tỉnh/Thành phố
    if (!tinh) {
      if (/^(tp\.?|thành phố|t\.p\.?)\s*/i.test(p) ||
          /tỉnh\s*/i.test(p) ||
          TINH_TP.some(t => low.includes(t.toLowerCase()))) {
        tinh = p.replace(/^(tp\.?|thành phố|t\.p\.?|tỉnh)\s*/i, '').trim();
        // Tìm tên chuẩn
        const match = TINH_TP.find(t => low.includes(t.toLowerCase()));
        if (match) tinh = match;
        // Thêm prefix nếu là TP trực thuộc TW
        if (['Hà Nội','Hồ Chí Minh','Đà Nẵng','Hải Phòng','Cần Thơ'].includes(tinh)) {
          tinh = 'TP ' + tinh;
        } else if (tinh && !tinh.startsWith('Tỉnh')) {
          tinh = 'Tỉnh ' + tinh;
        }
        used.add(i);
        continue;
      }
    }

    // Tìm Quận/Huyện/Thị xã/Thành phố (cấp huyện)
    if (!quan) {
      if (/^(quận|huyện|thị xã|tx\.?|thành phố|tp\.?)\s/i.test(p) ||
          /^(q\.?\s*\d)/i.test(p)) {
        quan = p;
        used.add(i);
        continue;
      }
    }

    // Tìm Phường/Xã/Thị trấn
    if (!phuong) {
      if (/^(phường|xã|thị trấn|tt\.?|p\.?\s*\d)/i.test(p)) {
        phuong = p;
        used.add(i);
        continue;
      }
    }
  }

  // Phần còn lại = Địa chỉ chi tiết
  for (let i = 0; i < parts.length; i++) {
    if (!used.has(i)) diaChiParts.push(parts[i]);
  }

  return {
    tinh: tinh || '',
    quan: quan || '',
    phuong: phuong || '',
    diaChi: diaChiParts.join(', ') || s
  };
}

// ---- Quyền xem chi nhánh của sale / kho (oms_users.xem_chi_nhanh) ----
// '' = chỉ chi nhánh chính, '*' = mọi chi nhánh, '2,3' = chi nhánh chính + các chi nhánh này.
// Trả mảng id được xem (luôn có chi nhánh chính) hoặc null = mọi chi nhánh.
export function parseXemCn(chinh, xem) {
  const c = Number(chinh) || 1, v = String(xem || '').trim();
  if (v === '*') return null;
  return [...new Set([c, ...v.split(',').map(Number).filter(n => Number.isInteger(n) && n > 0)])];
}
// Chuẩn hoá giá trị gửi lên (mảng id, chuỗi '1,2' hoặc '*'); null = không hợp lệ
export function normXemCn(v) {
  if (v === undefined || v === null || v === '') return '';
  if (v === '*' || v === 'all') return '*';
  const ids = (Array.isArray(v) ? v : String(v).split(',')).map(x => Number(String(x).trim()));
  if (ids.some(n => !Number.isInteger(n) || n <= 0)) return null;
  return [...new Set(ids)].sort((a, b) => a - b).join(',');
}

// Phải thu COD = tổng tiền (đã trừ giảm giá) + phí vận chuyển − đặt cọc (như "Phải thu" ở hộp chốt đơn).
// Trước 27/11/2026 GHTK thu tong_tien − dat_coc (không cộng phí ship), VTP thu tong_tien.
// Ghi chú điền sẵn ở hộp chốt đơn khi chi nhánh chưa đặt câu riêng (oms_branches.ghi_chu_chot, tab Cấu hình)
export const GHI_CHU_CHOT_MAC_DINH = 'Cho xem hàng cho thử hàng, khách không nghe máy gọi điện cho shop không tự ý huỷ đơn';
export const codOf = o => Math.max(0, (Number(o.tong_tien) || 0) + (Number(o.phi_ship) || 0) - (Number(o.dat_coc) || 0));

// Số điện thoại chuẩn để so trùng: chỉ chữ số, 84xxxxxxxxx → 0xxxxxxxxx, 9 số thiếu 0 đầu → thêm 0
export function normPhone(v) {
  let s = String(v || '').replace(/\D/g, '');
  if (s.startsWith('84') && s.length >= 11) s = '0' + s.slice(2);
  else if (s.length === 9 && !s.startsWith('0')) s = '0' + s;
  return s.slice(0, 20);
}

// ---- Tạo bảng nếu chưa có ----
// Chạy 1 lần mỗi tiến trình (trước đây chạy lại ~60 câu CREATE/ALTER mỗi lần tải đơn); lỗi thì lần sau thử lại
let tablesReady = null;
function ensureTables(pool) {
  if (!tablesReady) tablesReady = ensureTablesNow(pool).catch(e => { tablesReady = null; throw e; });
  return tablesReady;
}
async function ensureTablesNow(pool) {
  // Bảng đơn hàng chính
  await pool.query(`
    CREATE TABLE IF NOT EXISTS oms_orders (
      id INT AUTO_INCREMENT PRIMARY KEY,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      ngay_ve DATETIME DEFAULT CURRENT_TIMESTAMP,
      nv_marketing VARCHAR(120) DEFAULT '' COMMENT 'Nhân viên marketing (từ UTM)',
      ten_kh VARCHAR(255) DEFAULT '' COMMENT 'Tên khách hàng',
      sdt VARCHAR(50) DEFAULT '',
      dia_chi_full TEXT COMMENT 'Địa chỉ gốc đầy đủ',
      tinh VARCHAR(120) DEFAULT '',
      quan VARCHAR(120) DEFAULT '',
      phuong VARCHAR(120) DEFAULT '',
      dia_chi VARCHAR(500) DEFAULT '' COMMENT 'Địa chỉ chi tiết',
      trang_thai VARCHAR(40) DEFAULT 'Đơn mới',
      ghi_chu TEXT,
      sale_phu_trach VARCHAR(120) DEFAULT '' COMMENT 'Sale được phân công',
      utm_source VARCHAR(255) DEFAULT '',
      utm_medium VARCHAR(255) DEFAULT '',
      utm_campaign VARCHAR(255) DEFAULT '',
      utm_content VARCHAR(255) DEFAULT '',
      don_vi_vc VARCHAR(40) DEFAULT '' COMMENT 'GHTK hoặc VTP',
      ma_van_don VARCHAR(100) DEFAULT '' COMMENT 'Tracking ID từ GHTK/VTP',
      ma_don_hang VARCHAR(50) DEFAULT '' COMMENT 'Mã đơn hàng gửi VC (unique, có thể đổi)',
      trang_thai_vc VARCHAR(100) DEFAULT '' COMMENT 'Trạng thái từ đơn vị vận chuyển',
      da_xuat_hd TINYINT DEFAULT 0 COMMENT 'Đã xuất hóa đơn Misa chưa',
      misa_invoice_id VARCHAR(100) DEFAULT '',
      san_pham TEXT COMMENT 'Tên/mô tả sản phẩm',
      so_luong INT DEFAULT 1,
      gia_ban BIGINT DEFAULT 0 COMMENT 'Giá bán (VND)',
      tong_tien BIGINT DEFAULT 0 COMMENT 'Tổng tiền (VND)',
      phi_ship BIGINT DEFAULT 0,
      dat_coc BIGINT DEFAULT 0 COMMENT 'Tiền khách đặt cọc',
      tin_nhan_goc TEXT COMMENT 'Tin nhắn gốc từ Ladipage (giữ nguyên toàn bộ)',
      nguon_du_lieu VARCHAR(120) DEFAULT '' COMMENT 'Nguồn dữ liệu (Facebook, Google...)',
      da_thanh_toan TINYINT DEFAULT 0,
      INDEX idx_ngay (ngay_ve),
      INDEX idx_tt (trang_thai),
      INDEX idx_nv (nv_marketing),
      INDEX idx_sale (sale_phu_trach),
      INDEX idx_mavandon (ma_van_don)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Bảng tài khoản OMS
  await pool.query(`
    CREATE TABLE IF NOT EXISTS oms_users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      username VARCHAR(60) UNIQUE NOT NULL,
      password VARCHAR(255) NOT NULL,
      ho_ten VARCHAR(120) DEFAULT '',
      role ENUM('admin','sale','marketing','warehouse') DEFAULT 'sale',
      active TINYINT DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Bảng cấu hình API
  await pool.query(`
    CREATE TABLE IF NOT EXISTS oms_config (
      config_key VARCHAR(100) PRIMARY KEY,
      config_value TEXT,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Tạo tài khoản admin mặc định nếu chưa có
  const [rows] = await pool.query(`SELECT id FROM oms_users WHERE username='admin'`);
  if (rows.length === 0) {
    await pool.query(`INSERT INTO oms_users (username, password, ho_ten, role)
      VALUES ('admin', 'admin123', 'Admin', 'admin')`);
  }

  // Thêm cột mới nếu bảng cũ chưa có (an toàn)
  const addCols = [
    "san_pham TEXT",
    "so_luong INT DEFAULT 1",
    "gia_ban BIGINT DEFAULT 0",
    "tong_tien BIGINT DEFAULT 0",
    "phi_ship BIGINT DEFAULT 0",
    "da_thanh_toan TINYINT DEFAULT 0",
    "ma_don_hang VARCHAR(50) DEFAULT ''",
    "dat_coc BIGINT DEFAULT 0",
    "tin_nhan_goc TEXT",
    "nguon_du_lieu VARCHAR(120) DEFAULT ''",
    "utm_term VARCHAR(255) DEFAULT ''",
    // Chiến dịch / nhóm / quảng cáo Meta của đơn (tra từ UTM, xem oms-ad-ref.js); fb_ref_at = lúc tra
    "fb_campaign_id VARCHAR(32) DEFAULT ''",
    "fb_campaign_name VARCHAR(255) DEFAULT ''",
    "fb_adset_id VARCHAR(32) DEFAULT ''",
    "fb_adset_name VARCHAR(255) DEFAULT ''",
    "fb_ad_id VARCHAR(32) DEFAULT ''",
    "fb_ref_at DATETIME NULL",
    // fbclid (có ID quảng cáo, kể cả khi khách bấm link trong bình luận) + URL trang Ladipage gửi về
    "fbclid VARCHAR(512) DEFAULT ''",
    "url_page VARCHAR(1000) DEFAULT ''",
    // adid (ID ad nội bộ Meta) giải từ fbclid, '-' = có fbclid mà không có adid (xem oms-ad-ref.js)
    "fb_adid VARCHAR(32) DEFAULT ''",
    // 'trang' = chiến dịch / nhóm ghép dự phòng theo trang đích + NV (guessByLanding), '' = ghép chắc chắn / chưa ra
    "fb_ref_src VARCHAR(8) DEFAULT ''",
    // ---- Tác nghiệp sale (giờ UTC như ngay_ve) ----
    "hen_goi_lai DATETIME NULL",            // hẹn gọi lại; tới giờ nhắc sale phụ trách (hen_goi_bao = đã nhắc)
    "hen_goi_bao TINYINT DEFAULT 0",
    "sale_nhan_at DATETIME NULL",           // lúc sale hiện tại nhận đơn (chia / chuyển)
    "sale_tac_nghiep_at DATETIME NULL",     // lần tác nghiệp đầu của sale hiện tại (NULL quá hạn → thu hồi)
    "tac_nghiep_dau_at DATETIME NULL",      // lần tác nghiệp đầu tiên của đơn (thời gian phản hồi = từ ngay_ve)
    "sdt_norm VARCHAR(20) DEFAULT ''",      // SĐT chuẩn để báo trùng số / khách cũ
    // ---- Kho ----
    "chot_at DATETIME NULL",                // lúc chốt → hạn gửi hàng
    "dang_vc_at DATETIME NULL",
    "da_dong_goi TINYINT DEFAULT 0",        // quét mã khi đóng gói
    "da_doi_soat TINYINT DEFAULT 0",
    "doi_soat_at DATETIME NULL",
    "phi_vc_dv BIGINT DEFAULT 0",           // phí vận chuyển dịch vụ (shop trả hãng VC)
    "phi_hoan BIGINT DEFAULT 0",
    "cod_doi_soat BIGINT NULL",             // tiền thu hộ theo bảng kê hãng VC lúc đối soát từ file (NULL = đối soát tay)
    "doi_soat_ref VARCHAR(160) DEFAULT ''", // tên file bảng kê đã dùng để đối soát
    "da_nhan_hoan TINYINT DEFAULT 0",
    "nhan_hoan_at DATETIME NULL",
    "hoan_tu_tt VARCHAR(30) NULL",          // trạng thái đơn trước khi quét nhận hoàn (Huỷ nhận hoàn trả về trạng thái này)
    "ly_do_hoan VARCHAR(255) DEFAULT ''",
    "nguoi_giao VARCHAR(120) DEFAULT ''",    // giao thủ công: shipper ngoài / người giao
    "dia_chi_cap TINYINT DEFAULT 3",
    "giam_gia BIGINT DEFAULT 0",
    // ---- Hoá đơn điện tử MISA (misa-invoice.js). da_xuat_hd: 0 chưa, 1 đã phát hành, 2 đang phát hành ----
    "misa_ref_id VARCHAR(64) DEFAULT ''",    // RefID gửi MISA (sinh 1 lần, gửi lại cùng RefID → MISA chặn trùng)
    "so_hd VARCHAR(30) DEFAULT ''",          // số hoá đơn
    "hd_series VARCHAR(20) DEFAULT ''",      // ký hiệu đã dùng
    "hd_at DATETIME NULL",                   // lúc phát hành / lúc bắt đầu phát hành (da_xuat_hd = 2)
    "misa_loi VARCHAR(500) DEFAULT ''",      // lỗi lần phát hành gần nhất
    "misa_cho_at DATETIME NULL",             // tự xuất HĐ hẹn lúc này (Ship thành công + misa_delay_phut của chi nhánh)             // giảm giá lúc chốt; tong_tien = gia_ban × so_luong − giam_gia
    // ---- Phương án vận chuyển chọn lúc chốt (mục "Vận chuyển" như Sandbox); kho bấm "Đăng đơn" là đẩy theo phương án này ----
    "dvvc_chon VARCHAR(20) DEFAULT ''",      // ghtk | vtp | ship_ngoai | khach_lay ('' = chưa chọn)
    "pt_giao VARCHAR(10) DEFAULT 'road'",    // GHTK transport: road = Giao thường (bộ), fly = Giao nhanh (bay)
    "bao_hiem TINYINT DEFAULT 1",            // 1 = gửi value = tổng tiền (khai giá như trước), 0 = value 0
    "ca_lay_hang TINYINT DEFAULT 0",         // GHTK pick_work_shift: 0 mặc định, 1 sáng, 2 chiều, 3 tối
    "nhan_dh VARCHAR(120) DEFAULT ''",
    "vtp_dich_vu VARCHAR(20) DEFAULT ''",    // ViettelPost ORDER_SERVICE của đơn ('' = theo mặc định của kho / cấu hình chung)
    // ---- Webhook ViettelPost (/oms/vtp/webhook): mã ORDER_STATUS + thời điểm của bản tin mới nhất đã áp dụng ----
    "vtp_status INT DEFAULT 0",
    "vtp_status_at DATETIME NULL",
    "vtp_duyet VARCHAR(20) DEFAULT ''",   // đơn 505 (yêu cầu chuyển hoàn) đã gửi lệnh: hoan | phat_tiep ('' = chờ duyệt); bản tin 505 mới → xoá
    "vtp_duyet_at DATETIME NULL",
    // Giao hàng 1 phần ViettelPost (người dùng yêu cầu 11/12/2026): '' = không có, cho = bưu tá báo yêu cầu (webhook), chưa xử lý,
    // tao = shop đã tạo / sửa yêu cầu, dong_y / tu_choi = shop đã trả lời yêu cầu của bưu tá. vtp_gmp_cod = tiền thu khách
    "vtp_gmp VARCHAR(12) DEFAULT ''",
    "vtp_gmp_cod INT DEFAULT 0",
    "vtp_gmp_at DATETIME NULL",
    // Hãng đã lấy hàng (người dùng yêu cầu 7/12/2026): Đang ship + 0 = đã đăng, hãng chưa lấy → trang hiện "Đã đăng".
    // GHTK theo status đồng bộ, VTP theo webhook (105 / ≥ 200), giao thủ công Ship ngoài = 1. NULL = đơn cũ chưa xác định (fillDaLayHang)
    "da_lay_hang TINYINT NULL",       // nhãn đơn hàng (nội bộ, hiện trên thẻ kho)         // 3 = Tỉnh/Quận/Phường (cũ), 2 = Tỉnh/Phường (sau sáp nhập 7/2025, quan trống)
  ];
  for (const col of addCols) {
    try { await pool.query(`ALTER TABLE oms_orders ADD COLUMN ${col}`); } catch(e) {}
  }
  try { await pool.query('ALTER TABLE oms_orders ADD INDEX idx_fb_camp (fb_campaign_id)'); } catch(e) {}
  try { await pool.query('ALTER TABLE oms_orders ADD INDEX idx_fb_adid (fb_adid)'); } catch(e) {}
  try { await pool.query('ALTER TABLE oms_orders ADD INDEX idx_hen (hen_goi_bao, hen_goi_lai)'); } catch(e) {}
  try { await pool.query('ALTER TABLE oms_orders ADD INDEX idx_sdtn (sdt_norm)'); } catch(e) {}

  // Lịch sử tác nghiệp từng đơn (ai làm gì, lúc nào) — không ghi đè như ô ghi chú
  await pool.query(`
    CREATE TABLE IF NOT EXISTS oms_order_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      order_id INT NOT NULL,
      at DATETIME NOT NULL,
      nguoi VARCHAR(120) DEFAULT '',
      hanh_dong VARCHAR(60) DEFAULT '',
      chi_tiet TEXT,
      INDEX idx_order (order_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Ghi chú nội bộ giữa các bộ phận (sale / marketing / kho / admin cùng xem, người dùng yêu cầu 7/12/2026).
  // Khác ô ghi_chu của đơn (ghi chú cuộc gọi, gửi sang GHTK / VTP): mỗi lần ghi là 1 dòng, không ghi đè.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS oms_order_notes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      order_id INT NOT NULL,
      at DATETIME NOT NULL,
      username VARCHAR(120) DEFAULT '',
      nguoi VARCHAR(120) DEFAULT '',
      vai_tro VARCHAR(20) DEFAULT '',
      noi_dung TEXT,
      INDEX idx_order (order_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Thư viện adid → quảng cáo (oms-ad-ref.js). nguon: utm (học từ lượt bấm nút có {{ad.id}}), admin
  // (thêm tay), seed (cặp đã đối chiếu 30/10/2026). xung_dot = ID quảng cáo khác mà UTM từng báo cho
  // cùng adid → không dùng cặp này nữa cho tới khi admin chọn lại.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS oms_adid_map (
      adid VARCHAR(32) PRIMARY KEY,
      ad_id VARCHAR(32) NOT NULL,
      adset_id VARCHAR(32) DEFAULT '',
      adset_name VARCHAR(255) DEFAULT '',
      campaign_id VARCHAR(32) DEFAULT '',
      campaign_name VARCHAR(255) DEFAULT '',
      nguon VARCHAR(16) DEFAULT 'utm',
      so_lan INT DEFAULT 1,
      xung_dot VARCHAR(32) DEFAULT '',
      nguoi_them VARCHAR(120) DEFAULT '',
      first_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_ad (ad_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
  await pool.query(`INSERT IGNORE INTO oms_adid_map (adid, ad_id, nguon, first_at, last_at)
    SELECT v.adid, v.ad_id, 'seed', UTC_TIMESTAMP(), UTC_TIMESTAMP() FROM (
      SELECT '52658161396313' AS adid, '52658160753113' AS ad_id UNION ALL SELECT '120251445125380239', '120251444343590239'
      UNION ALL SELECT '120250273826300239', '120250219632360239' UNION ALL SELECT '120250334187870239', '120250334107070239'
      UNION ALL SELECT '120251439971880239', '120251024356440239' UNION ALL SELECT '120251119076100239', '120249791491370239') v`);

  // Thêm cột mới cho link_registry (nếu chưa có)
  try { await pool.query(`ALTER TABLE oms_link_registry ADD COLUMN nguon_du_lieu VARCHAR(120) DEFAULT ''`); } catch(e) {}

  // Bảng kho hàng (mỗi kho có GHTK/VTP riêng)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS oms_warehouses (
      id INT AUTO_INCREMENT PRIMARY KEY,
      ten_kho VARCHAR(120) NOT NULL COMMENT 'Tên kho',
      dia_chi VARCHAR(500) DEFAULT '' COMMENT 'Địa chỉ kho',
      tinh VARCHAR(120) DEFAULT '',
      quan VARCHAR(120) DEFAULT '',
      sdt VARCHAR(50) DEFAULT '',
      ghtk_token VARCHAR(255) DEFAULT '',
      ghtk_pick_name VARCHAR(120) DEFAULT '',
      ghtk_pick_address VARCHAR(500) DEFAULT '',
      ghtk_pick_province VARCHAR(120) DEFAULT '',
      ghtk_pick_district VARCHAR(120) DEFAULT '',
      ghtk_pick_tel VARCHAR(50) DEFAULT '',
      vtp_username VARCHAR(120) DEFAULT '',
      vtp_password VARCHAR(255) DEFAULT '',
      vtp_token VARCHAR(500) DEFAULT '',
      vtp_sender_name VARCHAR(120) DEFAULT '',
      vtp_sender_address VARCHAR(500) DEFAULT '',
      vtp_sender_phone VARCHAR(50) DEFAULT '',
      active TINYINT DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Thêm cột kho_id vào orders nếu chưa có
  try { await pool.query("ALTER TABLE oms_orders ADD COLUMN kho_id INT DEFAULT 0 COMMENT 'FK → oms_warehouses.id'"); } catch(e) {}

  // Bảng sản phẩm
  await pool.query(`
    CREATE TABLE IF NOT EXISTS oms_products (
      id INT AUTO_INCREMENT PRIMARY KEY,
      ma_sp VARCHAR(60) DEFAULT '' COMMENT 'Mã sản phẩm',
      ten_sp VARCHAR(255) NOT NULL COMMENT 'Tên sản phẩm',
      gia_ban BIGINT DEFAULT 0 COMMENT 'Giá bán (VND)',
      gia_nhap BIGINT DEFAULT 0 COMMENT 'Giá nhập (VND)',
      mo_ta TEXT,
      hinh_anh VARCHAR(500) DEFAULT '',
      danh_muc VARCHAR(120) DEFAULT '' COMMENT 'Danh mục SP',
      active TINYINT DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_masp (ma_sp),
      INDEX idx_tensp (ten_sp)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Danh sách SP thay Google Sheet "Danh sách sản phẩm" (người dùng yêu cầu 14/12/2026): quản lý (PTSP), ngày đăng,
  // giá Thái, mã SP Thái. Lương PTSP / giá vốn / giá Thái đọc từ đây (global.__omsOwnerList) sau lần nhập sheet đầu tiên.
  for (const col of ["quan_ly VARCHAR(120) NOT NULL DEFAULT ''", 'ngay_dang DATE NULL', 'gia_thai BIGINT NOT NULL DEFAULT 0',
    "ma_sp_thai VARCHAR(60) NOT NULL DEFAULT ''"]) {
    try { await pool.query(`ALTER TABLE oms_products ADD COLUMN ${col}`); } catch(e) {}
  }
  // Đồng bộ sheet cũ ghi quản lý vào mô tả dạng "QL: <tên>"
  try { await pool.query("UPDATE oms_products SET quan_ly=TRIM(SUBSTRING(mo_ta,5)) WHERE quan_ly='' AND mo_ta LIKE 'QL: %'"); } catch(e) {}

  // Bảng đăng ký link: NV Marketing khai báo link → sản phẩm + NV
  await pool.query(`
    CREATE TABLE IF NOT EXISTS oms_link_registry (
      id INT AUTO_INCREMENT PRIMARY KEY,
      url_pattern VARCHAR(500) NOT NULL COMMENT 'URL hoặc phần URL landing page',
      product_id INT DEFAULT 0 COMMENT 'FK → oms_products.id',
      ten_sp VARCHAR(255) DEFAULT '' COMMENT 'Tên SP (cache)',
      nv_marketing VARCHAR(120) NOT NULL COMMENT 'Tên NV Marketing',
      nguon_du_lieu VARCHAR(120) DEFAULT '' COMMENT 'Nguồn dữ liệu (Facebook, Google, Tiktok...)',
      ghi_chu VARCHAR(255) DEFAULT '',
      active TINYINT DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_url (url_pattern),
      INDEX idx_nv (nv_marketing)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Nhật ký Đăng ký link (người dùng yêu cầu 6/12/2026): ai thêm / sửa / bật / tắt / xoá link, lúc nào, trước → sau.
  // Lưu kèm url_pattern để link đã xoá vẫn tìm được. Chỉ có từ lúc triển khai.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS oms_link_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      link_id INT NOT NULL,
      at DATETIME NOT NULL,
      nguoi VARCHAR(120) DEFAULT '',
      vai_tro VARCHAR(30) DEFAULT '',
      hanh_dong VARCHAR(30) DEFAULT '',
      url_pattern VARCHAR(500) DEFAULT '',
      chi_tiet TEXT,
      INDEX idx_link (link_id),
      INDEX idx_at (at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Chi nhánh (cơ sở): 1 = HKD TD (có sẵn), 2 = HKD Thắng. Mỗi chi nhánh xuất HĐ điện tử bằng MST + tài khoản
  // MISA riêng. Sale / kho thuộc 1 chi nhánh, chỉ thấy đơn chi nhánh đó; admin / marketing thấy cả hai.
  // Đơn, link, tài khoản cũ mặc định chi nhánh 1. Kho hàng chi_nhanh_id 0 = dùng chung.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS oms_branches (
      id INT AUTO_INCREMENT PRIMARY KEY,
      ten VARCHAR(120) NOT NULL,
      ma_so_thue VARCHAR(30) DEFAULT '',
      misa_app_id VARCHAR(255) DEFAULT '',
      misa_access_token TEXT,
      active TINYINT DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
  // HKD TD nhận cấu hình MISA chung đang có (oms_config) ở lần tạo đầu tiên
  await pool.query(`INSERT IGNORE INTO oms_branches (id, ten, ma_so_thue, misa_app_id, misa_access_token) VALUES (1, 'HKD TD',
    IFNULL((SELECT config_value FROM oms_config WHERE config_key='misa_tax_code'), ''),
    IFNULL((SELECT config_value FROM oms_config WHERE config_key='misa_app_id'), ''),
    IFNULL((SELECT config_value FROM oms_config WHERE config_key='misa_access_token'), ''))`);
  await pool.query(`INSERT IGNORE INTO oms_branches (id, ten, misa_access_token) VALUES (2, 'HKD Thắng', '')`);
  for (const t of ['oms_orders', 'oms_users', 'oms_link_registry']) {
    try { await pool.query(`ALTER TABLE ${t} ADD COLUMN chi_nhanh_id INT NOT NULL DEFAULT 1`); } catch(e) {}
  }
  try { await pool.query('ALTER TABLE oms_warehouses ADD COLUMN chi_nhanh_id INT NOT NULL DEFAULT 0'); } catch(e) {}
  // Phương thức giao hàng ViettelPost mặc định của kho (ORDER_SERVICE: VCN, VTBK, VSL7…), như "Cập nhật tài khoản" của Sandbox
  try { await pool.query("ALTER TABLE oms_warehouses ADD COLUMN vtp_service VARCHAR(20) NOT NULL DEFAULT ''"); } catch(e) {}
  // Quyền xem đơn của sale / kho: '' = chỉ chi nhánh chính (chi_nhanh_id), '*' = mọi chi nhánh, '2,3' = thêm các chi nhánh này
  try { await pool.query("ALTER TABLE oms_users ADD COLUMN xem_chi_nhanh VARCHAR(100) NOT NULL DEFAULT ''"); } catch(e) {}
  // Hoá đơn MISA theo chi nhánh: tài khoản meInvoice của hộ, ký hiệu, thuế suất, tự xuất khi giao thành công
  for (const col of ["misa_username VARCHAR(120) DEFAULT ''", "misa_password VARCHAR(255) DEFAULT ''",
    "misa_inv_series VARCHAR(20) DEFAULT ''", "misa_summary TINYINT DEFAULT 0", "misa_vat VARCHAR(20) DEFAULT 'KCT'",
    "misa_auto TINYINT DEFAULT 0", "misa_token TEXT", "misa_token_at DATETIME NULL",
    "misa_delay_phut INT NOT NULL DEFAULT 5", // tự xuất HĐ sau khi đơn Ship thành công N phút (0 = ngay)
    "misa_auto_tu DATETIME NULL", // lượt quét bù chỉ xuất đơn về từ lúc này (bật tự xuất); NULL = 30 ngày gần nhất
    "misa_ky_so VARCHAR(10) NOT NULL DEFAULT 'hsm'", // 'hsm' = ký chữ ký số HSM, 'khong' = không ký (chỉ HĐ máy tính tiền)
    // Ghi chú điền sẵn ở hộp chốt đơn (gửi sang GHTK / VTP làm ghi chú vận đơn). NULL = câu mặc định GHI_CHU_CHOT_MAC_DINH, '' = không điền
    "ghi_chu_chot VARCHAR(500) NULL"]) {
    try { await pool.query(`ALTER TABLE oms_branches ADD COLUMN ${col}`); } catch(e) {}
  }
  // Sale đang nhận đơn tự chia (0 = tạm ngừng: nghỉ, hết ca)
  try { await pool.query('ALTER TABLE oms_users ADD COLUMN nhan_don TINYINT NOT NULL DEFAULT 1'); } catch(e) {}
  try { await pool.query('ALTER TABLE oms_orders ADD INDEX idx_cn (chi_nhanh_id)'); } catch(e) {}
}

// =====================================================================
//  mountOMS(app, { mysql, express })
// =====================================================================
export function mountOMS(app, { mysql, express, getTeamLead = () => ({}) }) {
  let pool = null;

  // ---- Lazy DB connection ----
  // DATABASE RIÊNG cho OMS — bắt buộc đặt OMS_DB_*
  // Không dùng chung DB với Thailand để tránh ảnh hưởng lẫn nhau
  function getPool() {
    if (pool) return pool;
    const cfg = {
      host: process.env.OMS_DB_HOST || 'localhost',
      user: process.env.OMS_DB_USER || '',
      password: process.env.OMS_DB_PASS || '',
      database: process.env.OMS_DB_NAME || '',
      waitForConnections: true,
      connectionLimit: 5,
      charset: 'utf8mb4',
    };
    if (!cfg.user || !cfg.database) {
      console.warn('[OMS] Thiếu biến OMS_DB_USER / OMS_DB_NAME → module OMS tắt (app chính vẫn chạy)');
      return null;
    }
    pool = mysql.createPool(cfg);
    console.log('[OMS] MySQL pool riêng:', cfg.database);
    return pool;
  }

  async function db(sql, params) {
    const p = getPool();
    if (!p) throw new Error('OMS DB chưa cấu hình');
    const [rows] = await p.query(sql, params);
    return rows;
  }

  // ---- Cột NV marketing mang ID quảng cáo / tên chiến dịch → tên NV (hàm ở server.js) ----
  async function resolveMkt(v) {
    try {
      return typeof global.__mktToEmployee === 'function' ? await global.__mktToEmployee(v) : '';
    } catch (e) { console.error('[OMS] Đổi NV MKT lỗi:', e.message); return ''; }
  }
  // Tên đã là tài khoản OMS (vd NV chưa có trong menu Nhân viên) thì giữ nguyên, không nhận diện lại
  async function omsNames() {
    return new Set((await db('SELECT ho_ten FROM oms_users')).map(r => r.ho_ten));
  }
  // Sửa đơn cũ: chạy lúc khởi động và mỗi 30 phút, xem/chạy tay /oms/api/fix-mkt-ids
  async function fixMktIds() {
    const known = await omsNames();
    const rows = await db(`SELECT nv_marketing AS id, COUNT(*) AS don FROM oms_orders
      WHERE nv_marketing != '' GROUP BY nv_marketing`);
    const out = [];
    for (const r of rows) {
      if (known.has(r.id)) continue;
      const ten = await resolveMkt(r.id);
      if (ten === r.id) continue; // đã đúng tên
      if (ten) await db('UPDATE oms_orders SET nv_marketing=? WHERE nv_marketing=?', [ten, r.id]);
      out.push({ id: r.id, don: r.don, ten: ten || null });
    }
    return out;
  }
  setTimeout(function loop() {
    if (getPool()) fixMktIds().catch(e => console.error('[OMS] fixMktIds:', e.message))
      .then(() => fixAdRefs()).catch(e => console.error('[OMS] fixAdRefs:', e.message));
    setTimeout(loop, 30 * 60 * 1000);
  }, 60 * 1000);

  // ---- Đơn → chiến dịch / nhóm quảng cáo Meta (thống kê đơn theo chiến dịch ở trang Ads) ----
  // Hàm tra Graph API ở server.js (global.__fbAdRef). Chỉ đơn từ AD_REF_FROM.
  function lookupAdRef(u) {
    if (typeof global.__fbAdRef !== 'function') throw new Error('Chưa nạp hàm tra ID Meta');
    return adRefFromUtm(u, { byId: global.__fbAdRef, adidRef, learn: (adid, ref) => learnAdid(adid, ref, 'utm') });
  }
  // Đơn Thái (thailand.js) tra cùng cách, dùng chung thư viện adid
  global.__omsLookupAdRef = async u => {
    if (!getPool()) throw new Error('OMS DB chưa cấu hình');
    await ensureTables(getPool());
    return lookupAdRef(u);
  };
  const fbAdidOf = fbclid => adIdFromFbclid(fbclid) || (String(fbclid || '').trim() ? '-' : '');
  const NO_UTM_ID = ['utm_campaign', 'utm_medium', 'utm_term', 'utm_content'].map(k => `${k} NOT REGEXP '^[0-9]{10,}$'`).join(' AND ');

  // Thư viện adid: cặp chưa có tên nhóm / chiến dịch (seed, thêm tay) thì tra ID quảng cáo rồi ghi lại
  async function adidRef(adid) {
    const [row] = await db('SELECT * FROM oms_adid_map WHERE adid=?', [adid]);
    if (!row || row.xung_dot) return null;
    if (row.campaign_id) return row;
    const r = await global.__fbAdRef(row.ad_id);
    if (!r?.campaign_id) return null;
    await db('UPDATE oms_adid_map SET adset_id=?, adset_name=?, campaign_id=?, campaign_name=? WHERE adid=?',
      [r.adset_id || '', (r.adset_name || '').slice(0, 255), r.campaign_id, (r.campaign_name || '').slice(0, 255), adid]);
    return { ...r, ad_id: row.ad_id };
  }
  // Ghi cặp adid → quảng cáo. Cặp mới (hoặc admin chọn lại) → ghép ngay các đơn mang adid đó mà chưa ra
  // chiến dịch (đơn từ link trong bài / bình luận về trước khi học được). UTM báo quảng cáo khác cho adid đã
  // có → đánh dấu xung đột, không tự đổi.
  async function learnAdid(adid, ref, nguon, nguoi = '') {
    const vals = [ref.ad_id, ref.adset_id || '', (ref.adset_name || '').slice(0, 255), ref.campaign_id || '',
      (ref.campaign_name || '').slice(0, 255)];
    const [row] = await db('SELECT ad_id FROM oms_adid_map WHERE adid=?', [adid]);
    if (!row) {
      const r = await db(`INSERT IGNORE INTO oms_adid_map (adid, ad_id, adset_id, adset_name, campaign_id, campaign_name, nguon,
        nguoi_them, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())`, [adid, ...vals, nguon, nguoi]);
      if (r.affectedRows) await regroupAdid(adid, ref);
      return 'moi';
    }
    if (row.ad_id === ref.ad_id) {
      await db(`UPDATE oms_adid_map SET so_lan=so_lan+1, last_at=UTC_TIMESTAMP(), adset_id=?, adset_name=?, campaign_id=?,
        campaign_name=?${nguon === 'admin' ? ", xung_dot='', nguon='admin', nguoi_them=?" : ''} WHERE adid=?`,
        [...vals.slice(1), ...(nguon === 'admin' ? [nguoi] : []), adid]);
      if (nguon === 'admin') await regroupAdid(adid, ref);
      return 'cu';
    }
    if (nguon !== 'admin') {
      await db('UPDATE oms_adid_map SET xung_dot=?, last_at=UTC_TIMESTAMP() WHERE adid=?', [ref.ad_id, adid]);
      return 'xung_dot';
    }
    await db(`UPDATE oms_adid_map SET ad_id=?, adset_id=?, adset_name=?, campaign_id=?, campaign_name=?, nguon='admin',
      xung_dot='', nguoi_them=?, last_at=UTC_TIMESTAMP() WHERE adid=?`, [...vals, nguoi, adid]);
    await regroupAdid(adid, ref, row.ad_id);
    return 'doi';
  }
  // Đơn mang adid chưa ra chiến dịch; oldAd: đơn trước đó ghép theo cặp cũ (không có ID số trong UTM)
  async function regroupAdid(adid, ref, oldAd) {
    if (!ref.campaign_id) return null;
    if (typeof global.__thaiRegroupAdid === 'function') {
      await Promise.resolve(global.__thaiRegroupAdid(adid, ref, oldAd)).catch(e => console.error('[OMS] ghép adid đơn Thái:', e.message));
    }
    return saveAdRef(`ngay_ve >= ? AND fb_adid=? AND (fb_campaign_id='' OR fb_ref_src='trang'${oldAd ? ` OR (fb_ad_id=? AND ${NO_UTM_ID})` : ''})`,
      [omsDateBoundary(AD_REF_FROM), adid, ...(oldAd ? [oldAd] : [])], ref);
  }
  // Điền fb_adid cho đơn có fbclid về trước khi có cột (chạy trong fixAdRefs)
  async function fillFbAdid() {
    const rows = await db(`SELECT id, fbclid FROM oms_orders WHERE fbclid!='' AND fb_adid='' LIMIT 5000`);
    for (const r of rows) await db('UPDATE oms_orders SET fb_adid=? WHERE id=?', [fbAdidOf(r.fbclid), r.id]);
    return rows.length;
  }
  // Ghi kết quả tra cho các đơn khớp where; tra không ra vẫn ghi fb_ref_at để không tra lại mãi
  function saveAdRef(where, params, ref) {
    return db(`UPDATE oms_orders SET fb_campaign_id=?, fb_campaign_name=?, fb_adset_id=?, fb_adset_name=?,
      fb_ad_id=?, fb_ref_src='', fb_ref_at=UTC_TIMESTAMP() WHERE ${where}`,
      [ref.campaign_id || '', (ref.campaign_name || '').slice(0, 255), ref.adset_id || '',
       (ref.adset_name || '').slice(0, 255), ref.ad_id || '', ...params]);
  }
  // Tra cho đơn mà lúc về tra lỗi + đơn 14 ngày gần đây chưa ra chiến dịch (tra lại mỗi 6 giờ:
  // token có thể vừa được cấp quyền). Gom theo bộ UTM → mỗi bộ tra 1 lần. Đơn trước AD_REF_FROM bỏ qua.
  // all=1 (/oms/api/fix-ad-refs?all=1): tra lại mọi đơn từ AD_REF_FROM.
  let fixingAdRefs = false;
  async function fixAdRefs(all = false) {
    if (fixingAdRefs) return { busy: true };
    fixingAdRefs = true;
    try {
      await ensureTables(getPool()); // cột fb_* có thể chưa có khi máy chủ chưa nhận đơn nào
      const dienAdid = await fillFbAdid();
      // Đơn chưa ra chiến dịch mà adid đã có trong thư viện (cặp nhập sẵn / thêm tay / học sau) → ghép ngay
      const pend = await db(`SELECT DISTINCT o.fb_adid FROM oms_orders o JOIN oms_adid_map m ON m.adid=o.fb_adid AND m.xung_dot=''
        WHERE o.ngay_ve >= ? AND (o.fb_campaign_id='' OR o.fb_ref_src='trang')`, [omsDateBoundary(AD_REF_FROM)]);
      let ghepAdid = 0;
      for (const { fb_adid } of pend) {
        const ref = await adidRef(fb_adid).catch(() => null);
        if (ref) { await regroupAdid(fb_adid, ref); ghepAdid++; }
      }
      const cond = all ? '1=1' : `(fb_ref_at IS NULL OR (fb_campaign_id='' AND fb_ref_at < UTC_TIMESTAMP() - INTERVAL 6 HOUR
        AND ngay_ve > UTC_TIMESTAMP() - INTERVAL 14 DAY))`;
      const rows = await db(`SELECT utm_campaign, utm_medium, utm_term, utm_content, fbclid, COUNT(*) AS don
        FROM oms_orders WHERE ngay_ve >= ?
        AND (utm_campaign!='' OR utm_medium!='' OR utm_term!='' OR utm_content!='' OR fbclid!='')
        AND ${cond} GROUP BY utm_campaign, utm_medium, utm_term, utm_content, fbclid ORDER BY MAX(ngay_ve) DESC LIMIT 300`,
        [omsDateBoundary(AD_REF_FROM)]);
      const out = { bo: rows.length, ra: 0, khongRa: 0, don: 0, dienAdid, ghepAdid };
      for (const r of rows) {
        let ref;
        try { ref = await lookupAdRef(r); }
        catch (e) { out.dung = e.message; break; } // rate limit / mạng: dừng, lần chạy sau tra tiếp
        await saveAdRef('ngay_ve >= ? AND utm_campaign<=>? AND utm_medium<=>? AND utm_term<=>? AND utm_content<=>? AND fbclid<=>?',
          [omsDateBoundary(AD_REF_FROM), r.utm_campaign, r.utm_medium, r.utm_term, r.utm_content, r.fbclid], ref);
        if (ref.campaign_id) out.ra++; else out.khongRa++;
        out.don += Number(r.don) || 0;
      }
      out.theoTrang = await guessLandingRefs().catch(e => { out.loiTheoTrang = e.message; return 0; });
      return out;
    } finally { fixingAdRefs = false; }
  }

  // ---- Dự phòng ghép theo trang đích (guessByLanding trong oms-ad-ref.js): đơn có fbclid nhưng không có adid
  // (hoặc adid chưa có trong thư viện), tra thường không ra → chiến dịch duy nhất của NV đó có chi tiêu hôm đặt đơn
  // và từng ra đơn ghép chắc chắn từ trang đích này hoặc có quảng cáo trỏ tới trang này (link đọc từ Meta).
  // Ghi fb_ref_src='trang'; ghép chắc chắn sau này (học được
  // adid) ghi đè. Đơn không có fbclid (vào thẳng, Zalo…) không đoán. Dùng chung cho đơn Thái (thailand.js).
  let histCache = null;
  async function landingHist() {
    if (histCache && Date.now() - histCache.at < 10 * 60 * 1000) return histCache.hist;
    const hist = new Map();
    const rows = await db(`SELECT url_page, fb_campaign_id, fb_adset_id FROM oms_orders WHERE ngay_ve >= ?
      AND fb_campaign_id!='' AND fb_ref_src='' AND url_page!=''`, [omsDateBoundary(AD_REF_FROM)]);
    for (const r of rows) addLandingHist(hist, r.url_page, r.fb_campaign_id, r.fb_adset_id);
    if (typeof global.__thaiLandingRows === 'function') {
      for (const r of await global.__thaiLandingRows().catch(() => [])) addLandingHist(hist, r.url, r.fb_campaign_id, r.fb_adset_id);
    }
    histCache = { at: Date.now(), hist };
    return hist;
  }
  global.__omsLandingGuess = async ({ url, nv, day }) => {
    if (!getPool() || typeof global.__getCampaignsDay !== 'function') return null;
    const landing = landingKey(url);
    if (!landing || !nv || !day) return null;
    const hist = await landingHist();
    const camps = await global.__getCampaignsDay(day);
    return guessByLanding({ landing, nv, camps: Array.isArray(camps) ? camps : [], hist });
  };
  async function guessLandingRefs() {
    const rows = await db(`SELECT id, url_page, nv_marketing, DATE_FORMAT(ngay_ve + INTERVAL 7 HOUR, '%Y-%m-%d') AS d
      FROM oms_orders WHERE ngay_ve >= ? AND ngay_ve > UTC_TIMESTAMP() - INTERVAL 14 DAY AND fb_campaign_id=''
      AND fb_ref_at IS NOT NULL AND fbclid!='' AND url_page!='' AND nv_marketing!='' ORDER BY id DESC LIMIT 500`,
      [omsDateBoundary(AD_REF_FROM)]);
    let n = 0;
    for (const r of rows) {
      const ref = await global.__omsLandingGuess({ url: r.url_page, nv: r.nv_marketing, day: r.d });
      if (!ref) continue;
      await db(`UPDATE oms_orders SET fb_campaign_id=?, fb_campaign_name=?, fb_adset_id=?, fb_adset_name=?, fb_ad_id='',
        fb_ref_src='trang', fb_ref_at=UTC_TIMESTAMP() WHERE id=? AND fb_campaign_id=''`,
        [ref.campaign_id, ref.campaign_name.slice(0, 255), ref.adset_id || '', (ref.adset_name || '').slice(0, 255), r.id]);
      n++;
    }
    return n;
  }

  // Cho trang Ads (server.js /api/ads/adids, /api/ads/adid): adid đã có theo quảng cáo, và lưu adid từ link
  global.__omsAdidsForAds = async (ids) => {
    if (!getPool() || !ids.length) return {};
    await ensureTables(getPool());
    const rows = await db(`SELECT adid, ad_id, nguon, xung_dot, last_at FROM oms_adid_map WHERE ad_id IN (?)
      ORDER BY last_at DESC`, [ids]);
    const out = {};
    for (const r of rows) (out[r.ad_id] ||= []).push({ adid: r.adid, nguon: r.nguon, xung_dot: r.xung_dot, last_at: r.last_at });
    return out;
  };
  global.__omsAddAdid = async (link, ref, nguoi) => {
    if (!getPool()) return { error: 'OMS chưa cấu hình DB' };
    await ensureTables(getPool());
    const raw = String(link || '').trim();
    const adid = /^\d{10,}$/.test(raw) ? raw : adIdFromFbclid(utmFromUrl(raw)?.fbclid || '');
    if (!adid) return { error: 'Link không có adid. Phải là link bấm từ bài quảng cáo trên bảng tin Facebook (Mở xem trước → Hiển thị quảng cáo → vào bảng tin bấm nút / link đặt hàng). Link web gõ tay hoặc "bài viết có bình luận" không có adid.' };
    const ketqua = await learnAdid(adid, ref, 'admin', nguoi);
    return { ketqua, adid };
  };

  // Thống kê đơn theo chiến dịch + nhóm quảng cáo cho trang Ads (/api/ads/oms-orders ở server.js).
  // since/until = ngày VN (YYYY-MM-DD), since bị nâng lên AD_REF_FROM (tu). Đơn chưa tra ra chiến
  // dịch nằm ở dòng fb_campaign_id=''.
  global.__omsAdStats = async (since, until) => {
    if (!getPool()) return null;
    const tu = since < AD_REF_FROM ? AD_REF_FROM : since;
    if (tu > until) return { tu, rows: [] };
    await ensureTables(getPool());
    const rows = await db(`SELECT fb_campaign_id, MAX(fb_campaign_name) AS campaign_name,
      fb_adset_id, MAX(fb_adset_name) AS adset_name, nv_marketing,
      COUNT(*) AS don,
      SUM(CASE WHEN trang_thai IN ('Đã chốt','Đang ship','Ship thành công') THEN 1 ELSE 0 END) AS chot,
      SUM(CASE WHEN trang_thai='Không mua' THEN 1 ELSE 0 END) AS khongMua,
      SUM(CASE WHEN trang_thai IN ('Đã chốt','Đang ship','Ship thành công') THEN tong_tien ELSE 0 END) AS doanhThu,
      SUM(CASE WHEN fb_ref_at IS NULL AND (utm_campaign!='' OR utm_medium!='' OR utm_term!='' OR utm_content!='' OR fbclid!='')
        THEN 1 ELSE 0 END) AS dangTra
      FROM oms_orders WHERE ngay_ve >= ? AND ngay_ve < ?
      GROUP BY fb_campaign_id, fb_adset_id, nv_marketing`,
      [omsDateBoundary(tu), omsDateBoundary(until, true)]);
    return { tu, rows: rows.map(r => ({ ...r, don: +r.don || 0, chot: +r.chot || 0, khongMua: +r.khongMua || 0,
      doanhThu: +r.doanhThu || 0, dangTra: +r.dangTra || 0 })) };
  };

  // Cho bot cảnh báo (ads-alert.js): ngưỡng riêng theo sản phẩm. Danh sách SP, link đăng ký → SP,
  // và SP của đơn đã ra chiến dịch / nhóm trong 7 ngày tới `day` (nhận ra SP của nhóm khi trang đích chưa đăng ký link).
  // Danh sách SP cho lương PTSP / giá vốn / giá Thái (loadOwners trong server.js). null = chưa nhập sheet vào OMS
  // (chưa có oms_config.sp_nguon_oms) → server.js vẫn đọc Google Sheet.
  global.__omsOwnerList = async () => {
    if (!getPool()) return null;
    const on = await db("SELECT config_value FROM oms_config WHERE config_key='sp_nguon_oms'");
    if (!on.length || !on[0].config_value) return null;
    return db("SELECT ten_sp, quan_ly, gia_nhap, gia_thai, ma_sp_thai, DATE_FORMAT(ngay_dang,'%Y-%m-%d') AS ngay_dang FROM oms_products");
  };
  // Giao SP mới (giao-viec.js): SP chưa có thì thêm vào danh sách (quản lý = PTSP giao, ngày đăng = ngày giao).
  // Trả { id, moi } ; đã có SP cùng tên (không phân biệt hoa thường) thì trả SP đó.
  // giaNhap / giaBan > 0 điền vào SP khi ô đó còn 0 (không ghi đè giá admin đã sửa). themMoi=false (sửa việc): không thêm SP.
  global.__omsAddProduct = async ({ id, ten, quanLy, ngayDang, giaNhap = 0, giaBan = 0, themMoi = true }) => {
    if (!getPool()) return null;
    ten = String(ten || '').trim().slice(0, 255);
    let co = id ? await db('SELECT id FROM oms_products WHERE id=?', [id]) : [];
    if (!co.length && ten) co = await db('SELECT id FROM oms_products WHERE LOWER(TRIM(ten_sp))=LOWER(?) LIMIT 1', [ten]);
    if (co.length) {
      if (+giaNhap > 0) await db('UPDATE oms_products SET gia_nhap=? WHERE id=? AND gia_nhap=0', [+giaNhap, co[0].id]);
      if (+giaBan > 0) await db('UPDATE oms_products SET gia_ban=? WHERE id=? AND gia_ban=0', [+giaBan, co[0].id]);
      return { id: co[0].id, moi: false };
    }
    if (!ten || !themMoi) return null;
    const r = await db("INSERT INTO oms_products (ma_sp, ten_sp, quan_ly, ngay_dang, gia_nhap, gia_ban, mo_ta) VALUES ('',?,?,?,?,?,'')",
      [ten, String(quanLy || '').slice(0, 120), spNgay(ngayDang), +giaNhap || 0, +giaBan || 0]);
    return { id: r.insertId, moi: true };
  };
  global.__omsProductList = async () => {
    if (!getPool()) return [];
    return db('SELECT id, ma_sp, ten_sp FROM oms_products WHERE active=1 ORDER BY ten_sp');
  };
  global.__omsLinkProducts = async () => {
    if (!getPool()) return [];
    return db(`SELECT url_pattern, product_id, ten_sp FROM oms_link_registry WHERE active=1 AND url_pattern<>''
      ORDER BY CHAR_LENGTH(url_pattern) DESC, id DESC`);
  };
  global.__omsAdsetProducts = async (day) => {
    if (!getPool()) return [];
    const from = new Date(Date.parse(day + 'T00:00:00Z') - 6 * 86400e3).toISOString().slice(0, 10);
    return db(`SELECT fb_campaign_id, fb_adset_id, san_pham, COUNT(*) AS n FROM oms_orders
      WHERE ngay_ve >= ? AND ngay_ve < ? AND fb_campaign_id<>'' AND san_pham<>''
      GROUP BY fb_campaign_id, fb_adset_id, san_pham`, [omsDateBoundary(from), omsDateBoundary(day, true)]);
  };

  // Cho trang Sản phẩm (CPA theo SP, server.js productSpend): SP của đơn đã ra chiến dịch / nhóm trong khoảng ngày
  global.__omsAdsetProductsRange = async (since, until) => {
    if (!getPool()) return [];
    return db(`SELECT fb_campaign_id, fb_adset_id, san_pham, COUNT(*) AS n FROM oms_orders
      WHERE ngay_ve >= ? AND ngay_ve < ? AND fb_campaign_id<>'' AND san_pham<>''
      GROUP BY fb_campaign_id, fb_adset_id, san_pham`, [omsDateBoundary(since), omsDateBoundary(until, true)]);
  };

  // Cho trang Sản phẩm: đơn OMS theo SP của chi nhánh được tick (như trang Marketing; HKD TD không bao giờ,
  // đơn HKD TD đã về Sandbox). contact = mọi đơn, chốt / số SP = Đã chốt / Đang ship / Ship thành công.
  global.__omsContactsByProduct = async (since, until) => {
    const brs = await global.__omsMktBranches();
    if (!brs) return null;
    const cns = brs.filter(b => b.cong).map(b => b.id);
    if (!cns.length) return { branches: brs, rows: [] };
    const rows = await db(`SELECT san_pham, COUNT(*) AS n,
      SUM(CASE WHEN trang_thai IN ('Đã chốt','Đang ship','Ship thành công') THEN 1 ELSE 0 END) AS chot,
      SUM(CASE WHEN trang_thai IN ('Đã chốt','Đang ship','Ship thành công') THEN so_luong ELSE 0 END) AS soSP
      FROM oms_orders WHERE ngay_ve >= ? AND ngay_ve < ? AND chi_nhanh_id IN (${cns.map(() => '?').join(',')})
      GROUP BY san_pham`, [omsDateBoundary(since), omsDateBoundary(until, true), ...cns]);
    return { branches: brs, rows: rows.map(r => ({ san_pham: r.san_pham, n: +r.n || 0, chot: +r.chot || 0, soSP: +r.soSP || 0 })) };
  };

  // Cho trang Marketing (/api/marketing/report ở server.js): cộng đơn OMS của các chi nhánh KHÔNG đẩy về
  // Sandbox (vd HKD Thắng). Chi nhánh được cộng lưu ở oms_config.mkt_cong_cn ('2,3'; chưa cài = '2').
  // Đừng tick chi nhánh đã đẩy đơn về Sandbox (HKD TD) → đơn bị đếm 2 lần.
  const MKT_CN_KEY = 'mkt_cong_cn';
  // Chi nhánh đã đẩy đơn về Sandbox: không bao giờ cộng (người dùng 11/12/2026: đơn Sandbox cũng về OMS HKD TD)
  const CN_DA_VE_SANDBOX = [1];
  global.__omsMktBranches = async () => {
    if (!getPool()) return null;
    await ensureTables(getPool());
    const [cfg] = await db('SELECT config_value FROM oms_config WHERE config_key=?', [MKT_CN_KEY]);
    const chon = String(cfg ? cfg.config_value : '2').split(',').map(Number).filter(n => n > 0);
    const brs = await db('SELECT id, ten FROM oms_branches ORDER BY id');
    return brs.map(b => {
      const khoa = CN_DA_VE_SANDBOX.includes(+b.id);
      return { id: +b.id, ten: b.ten, cong: !khoa && chon.includes(+b.id), khoa };
    });
  };
  global.__omsSetMktBranches = async (ids) => {
    if (!getPool()) throw new Error('OMS DB chưa cấu hình');
    await ensureTables(getPool());
    const v = [...new Set((ids || []).map(Number).filter(n => Number.isInteger(n) && n > 0 && !CN_DA_VE_SANDBOX.includes(n)))].sort((a, b) => a - b).join(',');
    await db(`INSERT INTO oms_config (config_key, config_value) VALUES (?,?) ON DUPLICATE KEY UPDATE config_value=?`, [MKT_CN_KEY, v, v]);
    return global.__omsMktBranches();
  };
  // Theo NV marketing: contact = mọi đơn về (như Sandbox đếm contact), chốt = Đã chốt / Đang ship / Ship thành công
  // (như mkt-stats), doanh số = tong_tien đơn chốt, số SP = so_luong đơn chốt. nv_marketing '' → dòng Admin.
  global.__omsMktByNV = async (since, until) => {
    const brs = await global.__omsMktBranches();
    if (!brs) return null;
    const cns = brs.filter(b => b.cong).map(b => b.id);
    if (!cns.length) return { branches: brs, rows: [] };
    const rows = await db(`SELECT nv_marketing AS ten, chi_nhanh_id AS cn, COUNT(*) AS contact,
      SUM(CASE WHEN trang_thai IN ('Đã chốt','Đang ship','Ship thành công') THEN 1 ELSE 0 END) AS chot,
      SUM(CASE WHEN trang_thai IN ('Đã chốt','Đang ship','Ship thành công') THEN so_luong ELSE 0 END) AS soSP,
      SUM(CASE WHEN trang_thai IN ('Đã chốt','Đang ship','Ship thành công') THEN tong_tien ELSE 0 END) AS doanhThu
      FROM oms_orders WHERE ngay_ve >= ? AND ngay_ve < ? AND chi_nhanh_id IN (${cns.map(() => '?').join(',')})
      GROUP BY nv_marketing, chi_nhanh_id`, [omsDateBoundary(since), omsDateBoundary(until, true), ...cns]);
    return { branches: brs, rows: rows.map(r => ({ ten: r.ten || '', cn: +r.cn, contact: +r.contact || 0,
      chot: +r.chot || 0, soSP: +r.soSP || 0, doanhThu: +r.doanhThu || 0 })) };
  };

  // Cho trang Thưởng, Phạt (thuong-mkt.js): doanh số đơn chốt (như __omsMktByNV) theo NV + SP, chi nhánh được tick.
  global.__omsMktByNvSp = async (since, until) => {
    const brs = await global.__omsMktBranches();
    if (!brs) return null;
    const cns = brs.filter(b => b.cong).map(b => b.id);
    if (!cns.length) return { rows: [] };
    const rows = await db(`SELECT nv_marketing AS ten, san_pham AS sp, SUM(tong_tien) AS doanhThu, SUM(so_luong) AS soLuong
      FROM oms_orders WHERE ngay_ve >= ? AND ngay_ve < ? AND trang_thai IN ('Đã chốt','Đang ship','Ship thành công')
      AND chi_nhanh_id IN (${cns.map(() => '?').join(',')}) GROUP BY nv_marketing, san_pham`,
      [omsDateBoundary(since), omsDateBoundary(until, true), ...cns]);
    return { rows: rows.map(r => ({ ten: r.ten || '', sp: String(r.sp || '').trim(), doanhThu: +r.doanhThu || 0, soLuong: +r.soLuong || 0 })) };
  };
  // SP có ngày đăng (danh sách SP OMS) từ ngày `tu` — SP mới cho Thưởng nóng đẩy SP mới
  global.__omsSpTheoNgayDang = async (tu) => {
    if (!getPool()) return null;
    return db(`SELECT id, ten_sp, DATE_FORMAT(ngay_dang,'%Y-%m-%d') AS ngay_dang FROM oms_products
      WHERE ngay_dang IS NOT NULL AND ngay_dang >= ? ORDER BY ngay_dang`, [tu]);
  };

  // Cho trang Marketing (bấm tên NV): đơn OMS của chi nhánh được tick, gom theo NV + chi nhánh + nguồn dữ liệu.
  global.__omsMktNguon = async (since, until) => {
    const brs = await global.__omsMktBranches();
    if (!brs) return null;
    const cns = brs.filter(b => b.cong).map(b => b.id);
    if (!cns.length) return { branches: brs, rows: [] };
    const rows = await db(`SELECT nv_marketing AS ten, chi_nhanh_id AS cn, nguon_du_lieu AS nguon, COUNT(*) AS contact,
      SUM(CASE WHEN trang_thai IN ('Đã chốt','Đang ship','Ship thành công') THEN 1 ELSE 0 END) AS chot
      FROM oms_orders WHERE ngay_ve >= ? AND ngay_ve < ? AND chi_nhanh_id IN (${cns.map(() => '?').join(',')})
      GROUP BY nv_marketing, chi_nhanh_id, nguon_du_lieu`, [omsDateBoundary(since), omsDateBoundary(until, true), ...cns]);
    return { branches: brs, rows: rows.map(r => ({ ten: r.ten || '', cn: +r.cn, nguon: String(r.nguon || '').trim(),
      contact: +r.contact || 0, chot: +r.chot || 0 })) };
  };

  // Cho Lương MKT / Lương PTSP / Kết quả kinh doanh (server.js omsShipped): đơn Ship thành công của chi nhánh
  // được tick (như trạng thái Đã giao + Đã thanh toán Sandbox dùng cho lương), theo ngày đơn về, gom theo NV + SP.
  global.__omsShippedByNvSp = async (since, until) => {
    const brs = await global.__omsMktBranches();
    if (!brs) return null;
    const cns = brs.filter(b => b.cong).map(b => b.id);
    if (!cns.length) return { branches: brs, rows: [] };
    const rows = await db(`SELECT nv_marketing AS nv, san_pham AS sp, COUNT(*) AS soDon, SUM(so_luong) AS soSP,
      SUM(tong_tien) AS doanhThu FROM oms_orders
      WHERE ngay_ve >= ? AND ngay_ve < ? AND trang_thai='Ship thành công' AND chi_nhanh_id IN (${cns.map(() => '?').join(',')})
      GROUP BY nv_marketing, san_pham`, [omsDateBoundary(since), omsDateBoundary(until, true), ...cns]);
    return { branches: brs, rows: rows.map(r => ({ nv: r.nv || '', sp: String(r.sp || '').trim(), soDon: +r.soDon || 0,
      soSP: +r.soSP || 0, doanhThu: +r.doanhThu || 0 })) };
  };

  // Cho module Tồn kho đọc số lượng đã bán theo sản phẩm (tính số ngày đủ bán)
  global.__omsSalesByProduct = (days, trangThai) => db(
    `SELECT san_pham, SUM(so_luong) AS qty, COUNT(*) AS don FROM oms_orders
     WHERE ngay_ve >= DATE_SUB(NOW(), INTERVAL ? DAY) AND trang_thai IN (?)
     GROUP BY san_pham`, [days, trangThai]);

  // ---- Wrap route an toàn ----
  const wrap = fn => async (req, res) => {
    try { await fn(req, res); }
    catch (e) { console.error('[OMS]', e); res.status(500).json({ error: e.message }); }
  };

  // ---- Middleware xác thực OMS ----
  // Tự động đăng nhập OMS từ tài khoản dashboard chính
  // Admin → admin OMS, Marketing/Sale → tìm khớp trong oms_users
  async function autoSetOmsUser(req) {
    // omsUser tự suy từ tài khoản dashboard (có `tu`) mà phiên giờ là tài khoản dashboard khác → suy lại
    const tu = req.session?.omsUser?.tu;
    if (tu && req.session?.user && req.session.user.user !== tu) delete req.session.omsUser;
    if (req.session?.omsUser) return;
    if (!req.session?.user) return;
    if (getPool()) await syncAdsUsersOnce();

    const mainUser = req.session.user;
    const mainUsername = mainUser.user || '';

    // Admin dashboard chính → admin OMS
    if (mainUser.role === 'admin') {
      req.session.omsUser = { id: 0, username: mainUsername, ho_ten: 'Admin', role: 'admin', tu: mainUsername };
      return;
    }

    // Tìm user OMS khớp với tài khoản dashboard chính
    // Chỉ so theo username và salaryName của chính người đó.
    // KHÔNG dùng manager / employees: đó là tên người khác (trưởng nhóm / nhân viên dưới quyền),
    // ghép theo đó sẽ đăng nhập nhầm sang tài khoản OMS của họ.
    try {
      const searchNames = [mainUsername];
      if (mainUser.salaryName) searchNames.push(mainUser.salaryName);

      for (const name of searchNames) {
        if (!name) continue;
        const rows = await db('SELECT * FROM oms_users WHERE (username=? OR ho_ten=?) AND active=1 LIMIT 1', [name, name]);
        if (rows.length) {
          req.session.omsUser = { id: rows[0].id, username: rows[0].username, ho_ten: rows[0].ho_ten, role: rows[0].role, tu: mainUsername };
          return;
        }
      }
    } catch(e) { /* DB chưa sẵn sàng */ }
  }

  // ---- Chi nhánh ----
  // Sale / kho: chi nhánh chính (oms_users.chi_nhanh_id: đơn tự chia, đơn tạo tay) + quyền xem (xem_chi_nhanh: chỉ
  // chi nhánh chính / thêm chi nhánh khác / mọi chi nhánh). Đọc lại mỗi request nên admin đổi là có hiệu lực ngay.
  // Admin / marketing xem mọi chi nhánh. Ai xem được nhiều chi nhánh thì lọc bằng ?cn=<id>.
  const branchLocked = role => role === 'sale' || role === 'warehouse';
  async function loadBranch(req) {
    const u = req.session?.omsUser;
    if (!u || !(u.id > 0)) return;
    try {
      const [r] = await db('SELECT chi_nhanh_id, xem_chi_nhanh FROM oms_users WHERE id=?', [u.id]);
      u.chi_nhanh_id = Number(r?.chi_nhanh_id) || 1;
      u.cn_xem = parseXemCn(u.chi_nhanh_id, r?.xem_chi_nhanh);
    } catch(e) { u.chi_nhanh_id = u.chi_nhanh_id || 1; }
  }
  // Chi nhánh tài khoản được xem; null = mọi chi nhánh
  function viewCns(u) {
    if (!branchLocked(u.role)) return null;
    return u.cn_xem === undefined ? [Number(u.chi_nhanh_id) || 1] : u.cn_xem;
  }
  // Điều kiện lọc đơn của request: quyền xem + ô lọc ?cn (chi nhánh ngoài quyền → không ra đơn nào)
  function cnWhere(req, col = 'chi_nhanh_id') {
    const allow = viewCns(req.session.omsUser);
    const q = Number(req.query?.cn) || 0;
    const ids = q ? (!allow || allow.includes(q) ? [q] : []) : allow;
    if (!ids) return { sql: '', params: [] };
    if (!ids.length) return { sql: '0=1', params: [] };
    return { sql: `${col} IN (${ids.map(() => '?').join(',')})`, params: ids };
  }
  // Điều kiện SQL chặn sale / kho đụng đơn chi nhánh ngoài quyền (admin / marketing: không chặn)
  function lockSql(req, col = 'chi_nhanh_id') {
    const allow = viewCns(req.session.omsUser);
    return allow ? { sql: ` AND ${col} IN (${allow.map(() => '?').join(',')})`, params: allow } : { sql: '', params: [] };
  }

  // ---- Tác nghiệp ----
  // Giờ lưu DB = UTC dạng 'YYYY-MM-DD HH:MM:SS' như ngay_ve (đừng dùng NOW() của MySQL: múi giờ máy DB có thể khác)
  const utcStr = (d = new Date()) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
  const vnTime = v => new Date(String(v).replace(' ', 'T') + (String(v).includes('Z') ? '' : 'Z'))
    .toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
  const actorName = u => typeof u === 'string' ? u : (u?.ho_ten || u?.username || 'Hệ thống');
  async function logOrder(orderId, user, hanhDong, chiTiet = '') {
    try {
      await db('INSERT INTO oms_order_logs (order_id, at, nguoi, hanh_dong, chi_tiet) VALUES (?,?,?,?,?)',
        [orderId, utcStr(), actorName(user).slice(0, 120), hanhDong.slice(0, 60), String(chiTiet || '').slice(0, 2000)]);
    } catch (e) { console.error('[OMS] Ghi lịch sử đơn lỗi:', e.message); }
  }
  async function cfgNum(key, def) {
    try {
      const [r] = await db('SELECT config_value FROM oms_config WHERE config_key=?', [key]);
      const n = Number(r?.config_value);
      return r && r.config_value !== '' && Number.isFinite(n) ? n : def;
    } catch (e) { return def; }
  }
  // Sale nhận đơn tự chia: đang bật nhận đơn, chi nhánh chính = chi nhánh đơn, ít đơn nhận hôm nay (giờ VN) nhất
  async function pickSale(cn, exclude = '') {
    const sales = (await db("SELECT ho_ten FROM oms_users WHERE role='sale' AND active=1 AND nhan_don=1 AND chi_nhanh_id=? ORDER BY ho_ten", [cn]))
      .map(s => s.ho_ten).filter(n => n && n !== exclude);
    if (!sales.length) return '';
    const vnDay = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    const counts = await db(`SELECT sale_phu_trach, COUNT(*) AS cnt FROM oms_orders
      WHERE sale_phu_trach IN (${sales.map(() => '?').join(',')}) AND ngay_ve >= ? GROUP BY sale_phu_trach`, [...sales, omsDateBoundary(vnDay)]);
    const cnt = Object.fromEntries(counts.map(c => [c.sale_phu_trach, Number(c.cnt)]));
    return sales.reduce((best, n) => (cnt[n] || 0) < (cnt[best] || 0) ? n : best, sales[0]);
  }
  // Tài khoản đăng nhập của sale (để gửi thông báo riêng)
  async function usernamesOf(hoTen) {
    if (!hoTen) return new Set();
    return new Set((await db("SELECT username FROM oms_users WHERE ho_ten=? AND active=1", [hoTen])).map(r => r.username));
  }

  function omsAuth(req, res, next) {
    // Phải gọi async
    autoSetOmsUser(req).then(() => loadBranch(req)).then(() => {
      if (req.session?.omsUser) return next();
      res.status(401).json({ error: 'Chưa đăng nhập OMS' });
    }).catch(() => res.status(401).json({ error: 'Chưa đăng nhập OMS' }));
  }

  function requireRole(...roles) {
    return (req, res, next) => {
      autoSetOmsUser(req).then(() => loadBranch(req)).then(() => {
        if (!req.session?.omsUser) return res.status(401).json({ error: 'Chưa đăng nhập' });
        if (roles.includes(req.session.omsUser.role)) return next();
        res.status(403).json({ error: 'Không đủ quyền' });
      }).catch(() => res.status(401).json({ error: 'Lỗi xác thực' }));
    };
  }

  const jsonParser = express.json();
  const formParser = express.urlencoded({ extended: true });

  // Thư viện JS (QR / mã vạch) cho trang OMS: phục vụ thêm ở /oms/lib/ vì /vendor/ không tải được trên máy chủ thật
  // (7/12/2026 in tem trắng báo "qrcode is not defined"; hosting hay chặn đường dẫn /vendor/). Đặt trước middleware no-store.
  app.use('/oms/lib', express.static(decodeURIComponent(new URL('./public/vendor', import.meta.url).pathname), { maxAge: '7d', fallthrough: false }));

  // CHẶN CACHE cho tất cả API OMS — phải đặt TRƯỚC mọi route /oms (trước đây đặt cuối file nên ~70 API đầu,
  // gồm /oms/api/branches, không có header này: lưu ký hiệu MISA xong trang đọc lại bản cũ, 30/11/2026)
  app.use('/oms', (req, res, next) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
  });

  // CHẶN CACHE cho file HTML OMS — phải đặt TRƯỚC express.static
  app.get('/oms-admin.html', (req, res, next) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
  });

  // ===================== SMART REDIRECT → OMS =====================
  // Từ trang chủ bấm vào → tự redirect sang đúng trang OMS theo role
  app.get('/go-oms', async (req, res) => {
    try { await autoSetOmsUser(req); } catch(e) {}
    const role = req.session?.omsUser?.role;
    if (!role) return res.redirect('/oms-admin.html'); // chưa login → trang admin (có modal login)
    const pages = {
      admin: '/oms-admin.html',
      sale: '/oms-admin.html',      // Sale dùng chung trang admin (tab bị ẩn theo role)
      marketing: '/oms-admin.html',
      warehouse: '/oms-admin.html',
    };
    res.redirect(pages[role] || '/oms-admin.html');
  });

  // ===================== ĐĂNG NHẬP OMS =====================
  app.post('/oms/login', jsonParser, formParser, wrap(async (req, res) => {
    const username = String(req.body?.username || '').trim(), password = String(req.body?.password || '');
    if (!username || !password) return res.status(400).json({ error: 'Thiếu username/password' });

    const rows = await db('SELECT * FROM oms_users WHERE username=? AND password=? AND active=1', [username, password]);
    if (rows.length === 0) return res.status(401).json({ error: 'Sai tài khoản hoặc mật khẩu' });
    if (rows[0].role !== 'admin' && (TK_DA_XOA.includes(rows[0].username) || global.__nvDaNghi?.(rows[0].ho_ten))) return res.status(401).json({ error: 'Tài khoản đã ngừng hoạt động' });

    const u = rows[0];
    req.session.omsUser = { id: u.id, username: u.username, ho_ten: u.ho_ten, role: u.role, chi_nhanh_id: Number(u.chi_nhanh_id) || 1 };
    req.session.save(() => res.json({ ok: true, user: req.session.omsUser }));
  }));

  // Trang /login của dashboard: tài khoản không có trong users.js thì thử tài khoản OMS (sale / kho đăng nhập nhầm cửa)
  global.__omsCheckLogin = async (username, password) => {
    if (!username || !password || !getPool()) return null;
    const rows = await db('SELECT * FROM oms_users WHERE username=? AND password=? AND active=1', [username, password]);
    if (!rows.length) return null;
    const u = rows[0];
    if (u.role !== 'admin' && (TK_DA_XOA.includes(u.username) || global.__nvDaNghi?.(u.ho_ten))) return null; // NV đã nghỉ
    return { id: u.id, username: u.username, ho_ten: u.ho_ten, role: u.role, chi_nhanh_id: Number(u.chi_nhanh_id) || 1 };
  };

  app.post('/oms/logout', wrap(async (req, res) => {
    delete req.session.omsUser;
    req.session.save(() => res.json({ ok: true }));
  }));

  // Admin: đổi ngay các đơn đang mang ID quảng cáo sang tên NV; ten=null là chưa đổi được
  // (token Meta không thấy ID đó, hoặc tên chiến dịch không có mã/tên NV)
  app.get('/oms/api/fix-mkt-ids', requireRole('admin'), wrap(async (req, res) => {
    res.json({ ketqua: await fixMktIds() });
  }));

  // Admin: chẩn đoán vì sao đơn (theo SĐT) không ra chiến dịch — fbclid, adid, cặp trong thư viện adid
  app.get('/oms/api/ad-ref-debug', requireRole('admin'), wrap(async (req, res) => {
    const rows = await db(`SELECT id, ngay_ve, utm_source, utm_campaign, utm_medium, utm_term, utm_content, fbclid, url_page,
      fb_campaign_id, fb_campaign_name, fb_adset_id, fb_adset_name, fb_ad_id, fb_adid, fb_ref_src, fb_ref_at
      FROM oms_orders WHERE sdt=? ORDER BY id DESC LIMIT 3`, [String(req.query.sdt || '').trim()]);
    const out = [];
    for (const r of rows) {
      const adid = adIdFromFbclid(r.fbclid);
      out.push({ ...r, adidTuFbclid: adid || null,
        thuVienAdid: adid ? (await db('SELECT * FROM oms_adid_map WHERE adid=?', [adid]))[0] || null : null,
        traLai: await lookupAdRef(r).catch(e => ({ loi: e.message })) });
    }
    res.json(out);
  }));

  // Admin: vì sao chiến dịch không có đơn OMS (trang Ads, link "Vì sao?" khi 0 đơn OMS mà Meta có đơn).
  // ?id=<ID chiến dịch>&since&until (ngày VN, tối đa 14 ngày). Mỗi ngày: đơn của NV chiến dịch / đơn về trang đích
  // của chiến dịch / đơn đã ghép vào chiến dịch, kèm lý do ghép hoặc không ghép được.
  app.get('/oms/api/camp-debug', requireRole('admin'), wrap(async (req, res) => {
    if (typeof global.__getCampaignsDay !== 'function') return res.status(503).json({ error: 'Chưa nạp dữ liệu Ads' });
    await ensureTables(getPool());
    const id = String(req.query.id || '').trim();
    const isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
    const until = isDay(req.query.until) ? req.query.until : today;
    let since = isDay(req.query.since) ? req.query.since : until;
    if (since < AD_REF_FROM) since = AD_REF_FROM;
    const days = [];
    for (let t = Date.parse(since + 'T00:00:00Z'); days.length < 14; t += 86400e3) {
      const d = new Date(t).toISOString().slice(0, 10);
      if (d > until) break;
      days.push(d);
    }
    const hist = await landingHist();
    const isNum = v => /^\d{10,}$/.test(String(v || '').trim());
    const out = { chienDich: null, tomTat: {}, ngay: [] };
    for (const day of days) {
      const camps = await global.__getCampaignsDay(day).catch(() => null);
      const c = Array.isArray(camps) && camps.find(x => String(x.id) === id);
      if (!c) { out.ngay.push({ ngay: day, loi: 'Không thấy chiến dịch trong dữ liệu Ads ngày này' }); continue; }
      const lands = campLandings(c, hist);
      const ads = (c.adsets || []).flatMap(a => (a.ads || []).map(ad => ({ nhom: a.name, nhomTieu: a.spent || 0,
        id: String(ad.id), ten: ad.name, trangDich: (ad.land || []).map(landingKey).filter(Boolean) })));
      const adids = ads.length && typeof global.__omsAdidsForAds === 'function'
        ? await global.__omsAdidsForAds(ads.map(a => a.id)).catch(() => ({})) : {};
      for (const a of ads) a.adid = (adids[a.id] || []).map(x => x.adid + (x.xung_dot ? ' (xung đột)' : ''));
      if (!out.chienDich) out.chienDich = { id, ten: c.name, nv: c.employee || '' };
      const rows = await db(`SELECT id, ngay_ve, nv_marketing, san_pham, url_page, utm_campaign, utm_medium, utm_term, utm_content,
        fbclid, fb_adid, fb_campaign_id, fb_campaign_name, fb_ref_src, fb_ref_at FROM oms_orders
        WHERE ngay_ve >= ? AND ngay_ve < ? ORDER BY id`, [omsDateBoundary(day), omsDateBoundary(day, true)]);
      const mine = rows.filter(r => r.fb_campaign_id === id || (c.employee && r.nv_marketing === c.employee)
        || lands.includes(landingKey(r.url_page)));
      const don = [];
      for (const r of mine) {
        const landing = landingKey(r.url_page);
        const utmIds = ['utm_content', 'utm_medium', 'utm_term', 'utm_campaign'].filter(k => isNum(r[k])).map(k => `${k}=${r[k]}`);
        const utmText = ['utm_campaign', 'utm_medium', 'utm_content'].filter(k => r[k] && !isNum(r[k])).map(k => `${k}=${r[k]}`);
        let loai, lyDo;
        if (r.fb_campaign_id === id) { loai = 'da_ghep'; lyDo = r.fb_ref_src === 'trang' ? 'Đã ghép (theo trang đích)' : 'Đã ghép'; }
        else if (r.fb_campaign_id) { loai = 'chien_dich_khac'; lyDo = `Đã ghép vào chiến dịch khác: ${r.fb_campaign_name || r.fb_campaign_id}${r.fb_ref_src === 'trang' ? ' (theo trang đích)' : ''}`; }
        else if (!r.fbclid && !utmIds.length && !utmText.length) {
          loai = 'khong_tham_so';
          lyDo = 'Đơn không mang UTM lẫn fbclid (Ladipage không gửi tham số link, hoặc khách vào thẳng / qua Zalo, inbox) → không ghép được';
        } else if (!r.fb_ref_at) { loai = 'chua_tra'; lyDo = 'Chưa tra (chờ lượt tra 30 phút)'; }
        else if (utmIds.length) { loai = 'utm_khong_ra'; lyDo = `UTM có ID (${utmIds.join(', ')}) nhưng Graph API không ra chiến dịch: token không đọc được TK quảng cáo, hoặc ID sai`; }
        else {
          const parts = [];
          if (utmText.length) parts.push(`UTM không có ID số (${utmText.join(', ')}): thông số URL quảng cáo phải dùng macro {{ad.id}}…`);
          if (!r.fbclid) parts.push('không có fbclid');
          else if (r.fb_adid && r.fb_adid !== '-') {
            const [m] = await db('SELECT ad_id, xung_dot FROM oms_adid_map WHERE adid=?', [r.fb_adid]);
            parts.push(!m ? `adid ${r.fb_adid} chưa có trong thư viện adid (dán link quảng cáo ở trang Ads)`
              : m.xung_dot ? `adid ${r.fb_adid} bị xung đột trong thư viện` : `adid ${r.fb_adid} có trong thư viện (quảng cáo ${m.ad_id}) nhưng chưa ghép, chờ lượt tra`);
          } else parts.push('fbclid không có adid');
          if (r.fbclid) {
            if (!landing) parts.push('đơn không có trang đích (url_page) → không đoán theo trang');
            else if (!r.nv_marketing) parts.push(`đơn không có NV marketing → không đoán theo trang (${landing})`);
            else {
              const cands = landingCands({ landing, nv: r.nv_marketing, camps, hist });
              if (cands.length > 1) parts.push(`đoán theo trang ${landing}: ${cands.length} chiến dịch của ${r.nv_marketing} cùng chạy trang này (${cands.map(x => x.name).join(' | ')}) → không biết chọn cái nào`);
              else if (!cands.length) {
                const all = landingCands({ landing, nv: '', camps, hist });
                parts.push(`đoán theo trang ${landing}: không chiến dịch nào của "${r.nv_marketing}" có chi tiêu dùng trang này`
                  + (c.employee && r.nv_marketing !== c.employee ? ` (NV của đơn khác NV chiến dịch "${c.employee}")` : '')
                  + (!lands.includes(landing) ? ` (quảng cáo của chiến dịch trỏ tới: ${lands.join(', ') || 'chưa đọc được link'})` : '')
                  + (all.length ? `; chiến dịch NV khác dùng trang này: ${all.map(x => `${x.name} (${x.employee})`).join(' | ')}` : ''));
              } else if (Date.parse(r.ngay_ve) < Date.now() - 14 * 86400e3) parts.push('đơn quá 14 ngày, không đoán theo trang nữa');
              else parts.push(`đoán theo trang ${landing} ra ${cands[0].name}, chờ lượt tra 30 phút`);
            }
          }
          loai = !r.fbclid ? 'utm_khong_id' : r.fb_adid && r.fb_adid !== '-' ? 'adid_chua_ghep' : 'fbclid_khong_adid';
          lyDo = parts.join('; ');
        }
        out.tomTat[loai] = (out.tomTat[loai] || 0) + 1;
        don.push({ id: r.id, luc: r.ngay_ve, nv: r.nv_marketing, trangDich: landing || r.url_page,
          utm: [...utmIds, ...utmText].join(' ') || '', fbclid: !!r.fbclid, adid: r.fb_adid || '', loai, lyDo });
      }
      // Mọi đơn trong ngày chưa ra chiến dịch (mọi NV): đơn của chiến dịch này có thể mang NV khác / không có NV
      // hoặc về trang đích mà máy chủ chưa biết là của chiến dịch này
      const donChuaRo = rows.filter(r => !r.fb_campaign_id && !mine.includes(r)).map(r => ({ id: r.id, luc: r.ngay_ve,
        nv: r.nv_marketing, sanPham: r.san_pham, trangDich: landingKey(r.url_page) || r.url_page,
        utm: ['utm_campaign', 'utm_medium', 'utm_content'].filter(k => r[k]).map(k => `${k}=${r[k]}`).join(' '),
        fbclid: !!r.fbclid, adid: r.fb_adid || '' }));
      out.ngay.push({ ngay: day, trangDichChienDich: lands, quangCao: ads, donVeTrangHoacNv: don.length, don,
        donChuaRoCuaNgay: donChuaRo.length, donChuaRo: donChuaRo.slice(0, 150) });
    }
    out.giaiThichLoai = { da_ghep: 'đã ghép vào chiến dịch này', chien_dich_khac: 'ghép vào chiến dịch khác',
      khong_tham_so: 'đơn không mang UTM / fbclid', chua_tra: 'chưa tra', utm_khong_ra: 'UTM có ID nhưng tra không ra',
      utm_khong_id: 'UTM không có ID số, không fbclid', adid_chua_ghep: 'có adid nhưng chưa ghép', fbclid_khong_adid: 'fbclid không có adid' };
    res.type('application/json').send(JSON.stringify(out, null, 2));
  }));

  // ---- Thư viện adid (trang /oms-adid.html) ----
  // Danh sách cặp đã có + adid của đơn chưa ra chiến dịch (kèm số đơn, trang đích) để admin / NV thêm tay
  app.get('/oms/api/adid-map', requireRole('admin', 'marketing'), wrap(async (req, res) => {
    await ensureTables(getPool());
    await fillFbAdid();
    const map = await db('SELECT * FROM oms_adid_map ORDER BY last_at DESC LIMIT 500');
    const chuaGhep = await db(`SELECT o.fb_adid AS adid, COUNT(*) AS don, MIN(o.ngay_ve) AS tu, MAX(o.ngay_ve) AS den,
      MAX(o.url_page) AS url_page, GROUP_CONCAT(DISTINCT o.nv_marketing SEPARATOR ', ') AS nv,
      MAX(m.ad_id) AS ad_id, MAX(m.xung_dot) AS xung_dot
      FROM oms_orders o LEFT JOIN oms_adid_map m ON m.adid=o.fb_adid
      WHERE o.ngay_ve >= ? AND o.fb_adid NOT IN ('', '-') AND o.fb_campaign_id=''
      GROUP BY o.fb_adid ORDER BY den DESC LIMIT 300`, [omsDateBoundary(AD_REF_FROM)]);
    // Đơn Thái (thailand.js) mang adid chưa ghép: gộp vào cùng dòng adid
    const thai = typeof global.__thaiAdidPending === 'function'
      ? await global.__thaiAdidPending().catch(e => { console.error('[OMS] adid đơn Thái:', e.message); return []; }) : [];
    if (thai.length) {
      const byAdid = new Map(chuaGhep.map(c => [c.adid, c]));
      const map2 = await db('SELECT adid, ad_id, xung_dot FROM oms_adid_map WHERE adid IN (?)', [thai.map(t => t.adid)]);
      const m2 = new Map(map2.map(m => [m.adid, m]));
      for (const t of thai) {
        const nv = t.nv ? `${t.nv} (Thái)` : '(Thái)';
        const c = byAdid.get(t.adid);
        if (c) {
          c.don += t.don;
          c.nv = [c.nv, nv].filter(Boolean).join(', ');
          if (new Date(t.tu) < new Date(c.tu)) c.tu = t.tu;
          if (new Date(t.den) > new Date(c.den)) c.den = t.den;
        } else {
          const m = m2.get(t.adid);
          chuaGhep.push({ ...t, nv, ad_id: m?.ad_id || null, xung_dot: m?.xung_dot || '' });
        }
      }
      chuaGhep.sort((a, b) => new Date(b.den) - new Date(a.den));
    }
    res.json({ map, chuaGhep });
  }));
  // Thêm / sửa tay: { ad_id, adid } hoặc { ad_id, link } (link bấm từ quảng cáo, có ?fbclid=…). ad_id phải là
  // ID quảng cáo (không phải nhóm / chiến dịch) mà token Meta của máy chủ đọc được.
  app.post('/oms/api/adid-map', requireRole('admin', 'marketing'), jsonParser, wrap(async (req, res) => {
    await ensureTables(getPool());
    const b = req.body || {};
    const adId = String(b.ad_id || '').trim();
    let adid = String(b.adid || '').trim();
    if (!adid && b.link) adid = adIdFromFbclid(utmFromUrl(b.link)?.fbclid || '');
    if (!/^\d{10,}$/.test(adid)) return res.status(400).json({ error: 'Không đọc được adid: dán link bấm từ bài quảng cáo trên bảng tin Facebook' });
    if (!/^\d{10,}$/.test(adId)) return res.status(400).json({ error: 'Thiếu ID quảng cáo' });
    const ref = await global.__fbAdRef(adId);
    if (!ref?.ad_id) return res.status(400).json({ error: `ID ${adId} không phải quảng cáo, hoặc token Meta không đọc được` });
    const ketqua = await learnAdid(adid, { ...ref, ad_id: adId }, 'admin', req.session.omsUser?.ho_ten || '');
    const [row] = await db('SELECT * FROM oms_adid_map WHERE adid=?', [adid]);
    res.json({ ketqua, adid, row });
  }));
  app.post('/oms/api/adid-map/delete', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    await db('DELETE FROM oms_adid_map WHERE adid=?', [String(req.body?.adid || '').trim()]);
    res.json({ ok: true });
  }));

  // Học thư viện adid từ lượt mở trang (đoạn script dán vào Ladipage gửi location.href bằng sendBeacon):
  // chỉ link có cả fbclid lẫn UTM (bấm nút quảng cáo). Không cần đăng nhập → bỏ qua adid đã có, giới hạn
  // mỗi IP 30 lần / phút; cặp học được vẫn phải là quảng cáo thật mà token Meta đọc được.
  const trackSeen = new Set();
  const trackHits = new Map();
  app.post('/oms/track', express.text({ type: '*/*', limit: '8kb' }), (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.status(204).end();
    const ip = req.ip || '';
    const now = Date.now();
    const h = trackHits.get(ip);
    if (h && now - h.t < 60000) { if (++h.n > 30) return; } else trackHits.set(ip, { t: now, n: 1 });
    if (trackHits.size > 5000) trackHits.clear();
    const u = utmFromUrl(typeof req.body === 'string' ? req.body : '');
    if (!u?.fbclid || !['utm_campaign', 'utm_medium', 'utm_term', 'utm_content'].some(k => /^\d{10,}$/.test(u[k]))) return;
    const adid = adIdFromFbclid(u.fbclid);
    if (!adid || trackSeen.has(adid) || !getPool()) return;
    trackSeen.add(adid);
    if (trackSeen.size > 20000) trackSeen.clear();
    (async () => {
      await ensureTables(getPool());
      const [row] = await db('SELECT adid FROM oms_adid_map WHERE adid=?', [adid]);
      if (!row) await lookupAdRef(u);
    })().catch(e => { trackSeen.delete(adid); console.error('[OMS] track adid:', e.message); });
  });

  // Admin: tra ngay chiến dịch / nhóm quảng cáo cho đơn chưa tra (?all=1: tra lại mọi đơn)
  app.get('/oms/api/fix-ad-refs', requireRole('admin'), wrap(async (req, res) => {
    res.json({ ketqua: await fixAdRefs(req.query.all === '1') });
  }));

  // Phiên bản trang OMS = giờ sửa file oms-admin.html (giống nhau ở mọi tiến trình). Trang so định kỳ, khác thì
  // hiện thanh "Đã có bản mới — Tải lại" (người dùng để tab mở cả ngày nên không thấy bản vừa deploy).
  app.get('/oms/api/version', (req, res) => {
    let v = '';
    try { v = String(fs.statSync(new URL('./public/oms-admin.html', import.meta.url)).mtimeMs); } catch (e) {}
    res.set('Cache-Control', 'no-store').json({ v });
  });

  app.get('/oms/api/me', omsAuth, wrap(async (req, res) => {
    res.json(req.session.omsUser);
  }));

  // ===================== WEBHOOK LADIPAGE (KHÔNG CẦN LOGIN) =====================
  app.post('/oms/webhook', jsonParser, formParser, wrap(async (req, res) => {
    const d = req.body || {};

    // Map trường Ladipage → OMS
    const ten = d.name || d.ten || d.ho_ten || '';
    const sdt = d.phone || d.sdt || d.dien_thoai || '';
    const diaChiFull = d.address || d.dia_chi || '';
    let sanPham = d.product || d.san_pham || d.message || '';
    const soLuong = parseInt(d.quantity || d.so_luong || 1, 10) || 1;
    let gia = parseInt(d.price || d.gia || 0, 10) || 0;

    // UTM parameters → xác định nhân viên marketing
    const utmSource = d.utm_source || '';
    const utmMedium = d.utm_medium || '';
    const utmCampaign = d.utm_campaign || '';
    const utmContent = d.utm_content || '';
    const utmTerm = d.utm_term || '';
    const fbclid = findFbclid(d); // link bình luận không có UTM nhưng fbclid mang ID quảng cáo
    let nvMarketing = d.utm_content || d.nhan_vien || d.user || d.marketing || '';
    // utm_content hay là ID quảng cáo Meta ({{ad.id}}) hoặc tên chiến dịch chứ không phải
    // tên NV → đổi ra tên NV. Link Registry được ưu tiên khi có link khớp bên dưới.
    // Không đổi được thì để trống cho Link Registry điền;
    // vẫn không có thì giữ giá trị gốc (admin còn thấy được). Đơn không mang đúng tên thì
    // NV marketing không thấy trên OMS (lọc theo tên) → cùng link có đơn hiện có đơn không.
    let rawMktId = '';
    if (nvMarketing) {
      const ten = await resolveMkt(nvMarketing);
      if (ten) nvMarketing = ten;
      else if (!(await omsNames().catch(() => new Set())).has(nvMarketing)) {
        rawMktId = nvMarketing;
        nvMarketing = '';
      }
    }

    // ---- TỰ NHẬN DIỆN từ Link Registry ----
    // Ladipage gửi kèm url_page (URL trang gửi form)
    // Không có các trường quen thuộc → lấy chuỗi đầu tiên có dạng link trang (form Ladipage có thể đặt tên
    // trường khác; đơn #3525 6/12/2026 về chỉ có fbclid, url_page trống → không ghép được link đã đăng ký)
    const urlKhac = () => {
      for (const [k, v] of Object.entries(d)) {
        if (typeof v !== 'string' || /^utm_|^fbclid$/i.test(k)) continue;
        const s = v.trim();
        if (/^https?:\/\/[^\s]+$/i.test(s) && !/\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(s)) return s;
      }
      return '';
    };
    const urlPage = d.url_page || d.page_url || d.referer || d.referrer || urlKhac();
    let chiNhanh = 1; // link không khớp → HKD TD
    if (urlPage) {
      try {
        const links = await db('SELECT * FROM oms_link_registry WHERE active=1 ORDER BY id DESC');
        const link = linkOfPage(urlPage, links);
        if (link) {
            // Link đã đăng ký (đúng trang, linkOfPage) quyết định NV; UTM có thể còn ID quảng cáo của NV khác.
            if (link.nv_marketing?.trim()) nvMarketing = link.nv_marketing.trim();
            chiNhanh = Number(link.chi_nhanh_id) || 1; // link chọn chi nhánh nhận đơn
            // Auto-fill sản phẩm nếu chưa có
            if (!sanPham && link.ten_sp) sanPham = link.ten_sp;
            // Auto-fill nguồn dữ liệu
            var nguonDuLieu = link.nguon_du_lieu || '';
            // Auto-fill giá nếu chưa có
            if (!gia && link.product_id) {
              try {
                const [prod] = await db('SELECT gia_ban FROM oms_products WHERE id=?', [link.product_id]);
                if (prod?.gia_ban) gia = prod.gia_ban;
              } catch(e) {}
            }
        }
      } catch(e) { console.error('[OMS] Link registry lookup error:', e.message); }
    }

    if (!nvMarketing) nvMarketing = rawMktId;

    // Tách địa chỉ tự động
    const addr = parseAddress(diaChiFull);

    // Ghi vào DB
    const p = getPool();
    if (!p) return res.status(503).json({ error: 'DB chưa cấu hình' });
    await ensureTables(p);

    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

    // Ghi nhận nội dung gốc từ webhook (bỏ URL, UTM, tracking, field hệ thống)
    const skipKeys = new Set(['utm_source','utm_medium','utm_campaign','utm_content','utm_term','fbclid',
      'url_page','page_url','referer','referrer','ip','user_agent','_token','_method',
      'form_id','variant_id','form_type','page_id','landing_page']);
    const isJunk = (v) => {
      if (v.startsWith('http') || v.startsWith('fb.') || v.startsWith('ladi.')) return true;
      if (/^FORM\d/i.test(v)) return true;
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(v)) return true; // UUID
      if (v.length > 80) return true; // tracking strings
      return false;
    };
    const rawParts = [];
    for (const [key, val] of Object.entries(d)) {
      if (skipKeys.has(key)) continue;
      if (typeof val === 'string' && val.trim() && !isJunk(val.trim())) {
        rawParts.push(val.trim());
      }
    }
    const tinNhanGoc = [...new Set(rawParts)].join(' | ');

    // Default nguon_du_lieu from UTM or link match
    const orderNguon = typeof nguonDuLieu !== 'undefined' ? nguonDuLieu : (d.utm_source || '');

    const createdOrder = await db(`INSERT INTO oms_orders
      (ngay_ve, nv_marketing, ten_kh, sdt, dia_chi_full, tinh, quan, phuong, dia_chi,
       trang_thai, san_pham, so_luong, gia_ban, tong_tien,
       utm_source, utm_medium, utm_campaign, utm_content, utm_term, ghi_chu, tin_nhan_goc, nguon_du_lieu,
       fbclid, url_page, fb_adid, chi_nhanh_id, sdt_norm)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Đơn mới', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [now, nvMarketing, ten, sdt, diaChiFull, addr.tinh, addr.quan, addr.phuong, addr.diaChi,
       sanPham, soLuong, gia, gia * soLuong,
       utmSource, utmMedium, utmCampaign, utmContent, utmTerm,
       d.ghi_chu || '', tinNhanGoc, orderNguon,
       fbclid.slice(0, 512), String(urlPage).slice(0, 1000), fbAdidOf(fbclid), chiNhanh, normPhone(sdt)]);
    logOrder(createdOrder.insertId, 'Webhook', 'Đơn về', urlPage ? String(urlPage).slice(0, 300) : '');

    // Tra chiến dịch / nhóm quảng cáo (gọi Graph API) sau khi đã ghi đơn → Ladipage không phải chờ.
    // Lỗi thì fb_ref_at còn trống, fixAdRefs tra lại.
    const utm = { utm_campaign: utmCampaign, utm_medium: utmMedium, utm_term: utmTerm, utm_content: utmContent, fbclid };
    if (hasUtm(utm)) {
      lookupAdRef(utm).then(ref => saveAdRef('id=?', [createdOrder.insertId], ref))
        .catch(e => console.error('[OMS] Tra chiến dịch Meta của đơn lỗi:', e.message));
    }

    // Tự chia sale: chi nhánh nhận đơn, sale đang bật nhận đơn, ít đơn hôm nay nhất
    try {
      const minSale = await pickSale(chiNhanh);
      if (minSale) {
        await db('UPDATE oms_orders SET sale_phu_trach=?, sale_nhan_at=? WHERE id=?', [minSale, utcStr(), createdOrder.insertId]);
        logOrder(createdOrder.insertId, 'Hệ thống', 'Chia sale', minSale);
      }
    } catch(e) { console.error('[OMS] Auto-assign sale error:', e.message); }

    // Push notification
    try {
      if (app._omsPush) {
        app._omsPush(
          (sanPham || 'Sản phẩm') + ' — Có đơn mới!',
          `${ten} — ${sanPham || 'Sản phẩm'}`,
          createdOrder.insertId
        );
      }
    } catch(e) {}

    // Log webhook
    try {
      const DATA_DIR = process.env.DATA_DIR || '/home/u422036594/data';
      const logLine = `[${now}] ${ten} | ${sdt} | ${nvMarketing} | ${diaChiFull}${urlPage ? '' : ` | KHÔNG CÓ LINK TRANG, trường: ${Object.keys(d).join(',')}`}\n`;
      const fs = await import('node:fs');
      fs.default.appendFileSync(DATA_DIR + '/oms-webhook.log', logLine);
    } catch(e) {}

    res.status(201).json({ ok: true, message: 'Đã nhận đơn' });
  }));

  // ===================== API DANH SÁCH ĐƠN =====================
  app.get('/oms/api/orders', omsAuth, wrap(async (req, res) => {
    const p = getPool();
    if (!p) return res.json([]);
    await ensureTables(p);

    const user = req.session.omsUser;
    const { tu, den, trang_thai, nv, sale, q, page = 1, limit = 50 } = req.query;

    let where = ['1=1'];
    let params = [];

    // Chi nhánh: sale / kho trong quyền xem, lọc thêm theo ?cn
    const cw = cnWhere(req);
    if (cw.sql) { where.push(cw.sql); params.push(...cw.params); }

    // Phân quyền
    if (user.role === 'sale') {
      // Sale chỉ thấy đơn được phân công hoặc đơn mới
      where.push(`(sale_phu_trach = ? OR (sale_phu_trach = '' AND trang_thai = 'Đơn mới'))`);
      params.push(user.ho_ten);
    } else if (user.role === 'marketing') {
      // Marketing: team lead thấy đơn cả team, NV thường thấy đơn mình
      const team = getMktTeam(user);
      where.push(`nv_marketing IN (${team.map(()=>'?').join(',')})`);
      params.push(...team);
    } else if (user.role === 'warehouse') {
      // Kho: đơn đã chốt trở đi (gồm đã giao / hoàn để đối soát COD và nhận hàng hoàn)
      where.push(`trang_thai IN ('Đã chốt', 'Đang ship', 'Ship thành công', 'Hoàn thành công')`);
    }
    // Admin thấy tất cả

    if (tu) { where.push('ngay_ve >= ?'); params.push(omsDateBoundary(tu)); }
    if (den) { where.push('ngay_ve < ?'); params.push(omsDateBoundary(den, true)); }
    if (nv) { where.push('nv_marketing = ?'); params.push(nv); }
    if (sale) { where.push('sale_phu_trach = ?'); params.push(sale); }
    if (q) { where.push('(ten_kh LIKE ? OR sdt LIKE ? OR ma_van_don LIKE ? OR ma_don_hang LIKE ?)'); params.push(`%${q}%`,`%${q}%`,`%${q}%`,`%${q}%`); }
    // Trang Đơn hàng (gộp tab Sale 5/12/2026): lọc SP / nguồn (có chứa), đăng VC, chỉ đơn có hẹn gọi
    if (req.query.sp) { where.push('san_pham LIKE ?'); params.push(`%${req.query.sp}%`); }
    if (req.query.nguon) { where.push('nguon_du_lieu LIKE ?'); params.push(`%${req.query.nguon}%`); }
    if (req.query.dang_ky === 'chua_dang') where.push("(ma_van_don IS NULL OR ma_van_don = '')");
    else if (req.query.dang_ky === 'da_dang') where.push("ma_van_don IS NOT NULL AND ma_van_don <> ''");
    // Tìm theo SĐT (tab Marketing, như Sandbox: trang gửi kèm không lọc ngày → ra cả đơn cũ).
    // Đủ số (≥ 9) → so sdt_norm (+ 9 số cuối cho đơn chưa có sdt_norm). Một phần số chỉ cho người không bị che SĐT
    // (NV marketing thấy SĐT che giữa: tìm từng phần là dò ra số bị che).
    const sdtQ = String(req.query.sdt || '').replace(/\D/g, '');
    if (sdtQ) {
      if (sdtQ.length >= 9) { where.push('(sdt_norm = ? OR sdt LIKE ?)'); params.push(normPhone(sdtQ), `%${sdtQ.slice(-9)}`); }
      else if (user.role !== 'marketing') { where.push('sdt LIKE ?'); params.push(`%${sdtQ}%`); }
      else where.push('1=0');
    }
    // Số đơn theo trạng thái (ô đếm trên trang): cùng bộ lọc, trừ lọc trạng thái / hẹn gọi
    let counts = null;
    const now = utcStr();
    if (req.query.counts) {
      const cr = await db(`SELECT trang_thai, COUNT(*) AS n, SUM(hen_goi_lai IS NOT NULL) AS hen,
        SUM(hen_goi_lai IS NOT NULL AND hen_goi_lai <= ?) AS hen_toi, SUM(IFNULL(da_lay_hang, 1) = 0) AS chua_lay
        FROM oms_orders WHERE ${where.join(' AND ')} GROUP BY trang_thai`, [now, ...params]);
      counts = { byTT: {}, hen: 0, henToi: 0, tong: 0 };
      for (const c of cr) {
        counts.byTT[c.trang_thai] = Number(c.n); counts.tong += Number(c.n);
        counts.hen += Number(c.hen) || 0; counts.henToi += Number(c.hen_toi) || 0;
        // "Đã đăng" = Đang ship mà hãng chưa lấy hàng (tách khỏi Đang ship khi trang gửi tach_dang=1)
        if (c.trang_thai === 'Đang ship' && req.query.tach_dang) {
          const n = Number(c.chua_lay) || 0; counts.byTT['Đã đăng'] = n; counts.byTT['Đang ship'] -= n;
        }
      }
    }
    if (trang_thai === 'Đã đăng') where.push("trang_thai = 'Đang ship' AND IFNULL(da_lay_hang, 1) = 0");
    else if (trang_thai) {
      where.push('trang_thai = ?'); params.push(trang_thai);
      if (trang_thai === 'Đang ship' && req.query.tach_dang) where.push('IFNULL(da_lay_hang, 1) = 1');
    }
    if (req.query.hen === '1') where.push('hen_goi_lai IS NOT NULL');
    const offset = (parseInt(page) - 1) * parseInt(limit);

    const countRows = await db(`SELECT COUNT(*) as total FROM oms_orders WHERE ${where.join(' AND ')}`, params);
    const rows = await db(
      `SELECT * FROM oms_orders WHERE ${where.join(' AND ')} ORDER BY `
        // uu_tien_hen: đơn tới giờ hẹn gọi lên đầu (hẹn sớm trước), còn lại mới nhất trước
        + (req.query.uu_tien_hen ? '(hen_goi_lai IS NOT NULL AND hen_goi_lai <= ?) DESC, CASE WHEN hen_goi_lai <= ? THEN hen_goi_lai END ASC, ' : '')
        + 'ngay_ve DESC LIMIT ? OFFSET ?',
      [...params, ...(req.query.uu_tien_hen ? [now, now] : []), parseInt(limit), offset]
    );

    // Trùng số / khách cũ: đếm đơn khác cùng SĐT (mọi chi nhánh), khách cũ = có đơn khác đã chốt trở đi
    try {
      const keyOf = r => (r.sdt_norm && r.sdt_norm !== '-') ? r.sdt_norm : normPhone(r.sdt);
      const keys = [...new Set(rows.map(keyOf).filter(Boolean))];
      if (keys.length) {
        const agg = await db(`SELECT sdt_norm, COUNT(*) AS n,
          SUM(trang_thai IN ('Đã chốt','Đang ship','Ship thành công')) AS mua
          FROM oms_orders WHERE sdt_norm IN (${keys.map(() => '?').join(',')}) GROUP BY sdt_norm`, keys);
        const m = Object.fromEntries(agg.map(a => [a.sdt_norm, a]));
        const MUA = ['Đã chốt', 'Đang ship', 'Ship thành công'];
        for (const r of rows) {
          const a = m[keyOf(r)];
          if (!a) continue;
          const self = r.sdt_norm && r.sdt_norm !== '-' ? 1 : 0; // đơn chưa có sdt_norm không nằm trong số đếm
          r.trung_so = Math.max(0, Number(a.n) - self);
          r.khach_cu = Number(a.mua) - (self && MUA.includes(r.trang_thai) ? 1 : 0) > 0;
        }
      }
    } catch (e) { console.error('[OMS] Đếm trùng số lỗi:', e.message); }

    // Ghi chú nội bộ: 3 dòng mới nhất + tổng số dòng của mỗi đơn
    try {
      const ids = rows.map(r => r.id);
      if (ids.length) {
        const ns = await db(`SELECT id, order_id, at, nguoi, vai_tro, noi_dung FROM oms_order_notes
          WHERE order_id IN (${ids.map(() => '?').join(',')}) ORDER BY id DESC`, ids);
        const by = {};
        for (const n of ns) (by[n.order_id] = by[n.order_id] || []).push(n);
        for (const r of rows) { const l = by[r.id] || []; r.ghi_chu_bp = l.slice(0, 3); r.ghi_chu_bp_n = l.length; }
      }
    } catch (e) { console.error('[OMS] Đọc ghi chú nội bộ lỗi:', e.message); }

    res.json({ orders: rows, total: countRows[0].total, page: parseInt(page), limit: parseInt(limit), ...(counts ? { counts } : {}) });
  }));

  // ===================== THÊM ĐƠN THỦ CÔNG =====================
  app.post('/oms/api/orders', omsAuth, jsonParser, wrap(async (req, res) => {
    const d = req.body;
    const addr = parseAddress(d.dia_chi_full || '');
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

    await ensureTables(getPool());
    const u = req.session.omsUser;
    // Sale / kho: chi nhánh chọn trong quyền xem, không chọn thì chi nhánh chính
    const allow = viewCns(u), want = Number(d.chi_nhanh_id) || 0;
    const chiNhanh = allow ? (want && allow.includes(want) ? want : (Number(u.chi_nhanh_id) || 1)) : (want || 1);
    const result = await db(`INSERT INTO oms_orders
      (ngay_ve, nv_marketing, ten_kh, sdt, dia_chi_full, tinh, quan, phuong, dia_chi,
       trang_thai, san_pham, so_luong, gia_ban, tong_tien, ghi_chu, sale_phu_trach, chi_nhanh_id, sdt_norm, sale_nhan_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [d.ngay_ve || now, d.nv_marketing || '', d.ten_kh || '', d.sdt || '',
       d.dia_chi_full || '', addr.tinh, addr.quan, addr.phuong, addr.diaChi,
       d.trang_thai || 'Đơn mới', d.san_pham || '', d.so_luong || 1,
       d.gia_ban || 0, (d.gia_ban || 0) * (d.so_luong || 1),
       d.ghi_chu || '', d.sale_phu_trach || '', chiNhanh, normPhone(d.sdt), d.sale_phu_trach ? utcStr() : null]);
    logOrder(result.insertId, u, 'Tạo đơn tay', d.sale_phu_trach ? 'Sale: ' + d.sale_phu_trach : '');

    // Push notification (giống đơn về từ webhook)
    try {
      if (app._omsPush) {
        app._omsPush(
          (d.san_pham || 'Sản phẩm') + ' — Có đơn mới!',
          `${d.ten_kh || ''} — ${d.san_pham || 'Sản phẩm'} (tạo tay)`,
          result.insertId
        );
      }
    } catch(e) {}

    res.json({ ok: true, id: result.insertId });
  }));

  // ===================== CẬP NHẬT ĐƠN =====================
  const SHIP_PLAN = ['dvvc_chon', 'pt_giao', 'bao_hiem', 'ca_lay_hang', 'nhan_dh', 'nguoi_giao', 'vtp_dich_vu'];
  const DVVC_TEN = { ghtk: 'GHTK', vtp: 'ViettelPost', ship_ngoai: 'Ship ngoài', khach_lay: 'Khách đến lấy' };
  const INFO_FIELDS = { dvvc_chon: 'ĐVVC dự kiến', pt_giao: 'phương thức giao', vtp_dich_vu: 'dịch vụ VTP', bao_hiem: 'bảo hiểm', ca_lay_hang: 'ca lấy hàng', nhan_dh: 'nhãn đơn', nguoi_giao: 'người giao', ten_kh: 'tên KH', sdt: 'SĐT', dia_chi_full: 'địa chỉ', san_pham: 'SP', so_luong: 'SL', gia_ban: 'giá',
    nguon_du_lieu: 'nguồn dữ liệu', url_page: 'link trang',
    tong_tien: 'tổng tiền', giam_gia: 'giảm giá', phi_ship: 'phí ship', dat_coc: 'đặt cọc', kho_id: 'kho', nv_marketing: 'NV MKT',
    don_vi_vc: 'ĐVVC', ma_van_don: 'mã vận đơn', trang_thai_vc: 'TT vận chuyển', da_thanh_toan: 'đã thanh toán' };
  const same = (a, b) => String(a ?? '') === String(b ?? '');

  // Sửa 1 đơn (dùng chung cho PUT /orders/:id và sửa hàng loạt). Trả { ok } hoặc { code, error }.
  async function applyOrderUpdate(req, id, d) {
    const user = req.session.omsUser;

    // Sale / kho không sửa đơn của chi nhánh ngoài quyền
    const lk = lockSql(req);
    const [old] = await db(`SELECT * FROM oms_orders WHERE id=?${lk.sql}`, [id, ...lk.params]);
    if (!old) return { code: branchLocked(user.role) ? 403 : 404, error: branchLocked(user.role) ? 'Đơn thuộc chi nhánh khác' : 'Không có đơn' };

    let allowed;
    if (user.role === 'sale') {
      // Sale: sửa được thông tin đơn + chốt/huỷ chốt/không mua/quay lại đơn mới
      allowed = ['trang_thai','ghi_chu','sale_phu_trach','ten_kh','sdt',
        'dia_chi_full','san_pham','so_luong','gia_ban','tong_tien','giam_gia','phi_ship','dat_coc','kho_id', ...SHIP_PLAN];
      const saleStatuses = ['Đơn mới','Đã chốt','Không mua','KNM lần 1','KNM lần 2','KNM lần 3','KNM lần 4','KNM lần 5','KNM lần 6'];
      if (d.trang_thai && !saleStatuses.includes(d.trang_thai)) {
        return { code: 403, error: 'Sale không được đổi sang trạng thái này' };
      }
    } else {
      // Admin/Warehouse có thể cập nhật hầu hết trường
      allowed = ['trang_thai','ghi_chu','sale_phu_trach','don_vi_vc','ma_van_don',
        'trang_thai_vc','nv_marketing','ten_kh','sdt','dia_chi_full','san_pham',
        'so_luong','gia_ban','tong_tien','giam_gia','phi_ship','dat_coc','da_thanh_toan','kho_id', ...SHIP_PLAN];
      // Admin gắn link đăng ký cho đơn về thiếu link trang (vd #3525 6/12/2026): hộp Sửa đơn điền nguồn / NV / link trang
      if (user.role === 'admin') allowed.push('nguon_du_lieu', 'url_page');
    }
    if (d.nguon_du_lieu !== undefined) d.nguon_du_lieu = String(d.nguon_du_lieu || '').trim().slice(0, 120);
    if (d.url_page !== undefined) d.url_page = String(d.url_page || '').trim().slice(0, 1000);
    // Phương án vận chuyển: kiểm giá trị
    if (d.dvvc_chon !== undefined && !['', 'ghtk', 'vtp', 'ship_ngoai', 'khach_lay'].includes(d.dvvc_chon)) return { code: 400, error: 'Đơn vị giao hàng không hợp lệ' };
    if (d.pt_giao !== undefined && !['road', 'fly'].includes(d.pt_giao)) return { code: 400, error: 'Phương thức giao không hợp lệ' };
    if (d.bao_hiem !== undefined) d.bao_hiem = d.bao_hiem ? 1 : 0;
    if (d.giam_gia !== undefined) d.giam_gia = Math.max(0, Math.round(Number(d.giam_gia) || 0));
    if (d.ca_lay_hang !== undefined) d.ca_lay_hang = [0, 1, 2, 3].includes(Number(d.ca_lay_hang)) ? Number(d.ca_lay_hang) : 0;
    if (d.nhan_dh !== undefined) d.nhan_dh = String(d.nhan_dh || '').trim().slice(0, 120);
    if (d.nguoi_giao !== undefined) d.nguoi_giao = String(d.nguoi_giao || '').trim().slice(0, 120);
    if (d.vtp_dich_vu !== undefined) d.vtp_dich_vu = vtpCode(d.vtp_dich_vu);

    const sets = []; const vals = [];
    const set = (f, v) => { sets.push(`${f}=?`); vals.push(v); };
    for (const f of allowed) {
      if (d[f] === undefined) continue;
      set(f, d[f]);
      if (f === 'dia_chi_full') {
        if (d.tinh !== undefined) {
          // Hộp chốt đơn gửi kèm Tỉnh / Quận / Phường đã chọn → lưu thẳng (không tách lại từ chuỗi)
          const cap = Number(d.dia_chi_cap) === 2 ? 2 : 3;
          set('tinh', String(d.tinh || '')); set('quan', cap === 2 ? '' : String(d.quan || ''));
          set('phuong', String(d.phuong || '')); set('dia_chi', String(d.dia_chi || '')); set('dia_chi_cap', cap);
        } else {
          const addr = parseAddress(d[f]);
          sets.push('tinh=?', 'quan=?', 'phuong=?', 'dia_chi=?');
          vals.push(addr.tinh, addr.quan, addr.phuong, addr.diaChi);
        }
      }
      if (f === 'sdt') set('sdt_norm', normPhone(d[f]));
    }

    // Admin chuyển đơn sang chi nhánh khác: bỏ sale / kho không thuộc chi nhánh mới
    let cnMoi = null;
    if (user.role === 'admin' && d.chi_nhanh_id !== undefined && Number(d.chi_nhanh_id) !== (Number(old.chi_nhanh_id) || 1)) {
      const cn = Number(d.chi_nhanh_id) || 1;
      const [br] = await db('SELECT id, ten FROM oms_branches WHERE id=?', [cn]);
      if (!br) return { code: 400, error: 'Chi nhánh không tồn tại' };
      set('chi_nhanh_id', cn); cnMoi = br.ten;
      if (d.sale_phu_trach === undefined && old.sale_phu_trach) {
        const [s2] = await db("SELECT id FROM oms_users WHERE ho_ten=? AND role='sale' AND chi_nhanh_id=?", [old.sale_phu_trach, cn]);
        if (!s2) { set('sale_phu_trach', ''); d.sale_phu_trach = ''; }
      }
      if (d.kho_id === undefined && old.kho_id) {
        const [k] = await db('SELECT id FROM oms_warehouses WHERE id=? AND chi_nhanh_id IN (0, ?)', [old.kho_id, cn]);
        if (!k) set('kho_id', 0);
      }
    }

    // Hẹn gọi lại (sale / admin): giờ ISO từ trình duyệt → UTC; '' / null = bỏ hẹn
    let henMoi;
    if (d.hen_goi_lai !== undefined && ['sale', 'admin'].includes(user.role)) {
      if (d.hen_goi_lai) {
        const t = new Date(d.hen_goi_lai);
        if (isNaN(t)) return { code: 400, error: 'Giờ hẹn không hợp lệ' };
        henMoi = utcStr(t);
      } else henMoi = null;
      set('hen_goi_lai', henMoi); set('hen_goi_bao', 0);
    }

    if (!sets.length) return { code: 400, error: 'Không có gì để cập nhật' };

    // ---- Mốc thời gian + lịch sử ----
    const now = utcStr();
    const logs = [];
    const doiTT = d.trang_thai !== undefined && !same(d.trang_thai, old.trang_thai);
    const doiSale = d.sale_phu_trach !== undefined && !same(d.sale_phu_trach, old.sale_phu_trach);
    const doiNote = d.ghi_chu !== undefined && !same(d.ghi_chu, old.ghi_chu) && String(d.ghi_chu || '').trim();
    if (doiTT) {
      logs.push(['Đổi trạng thái', `${old.trang_thai} → ${d.trang_thai}`]);
      if (d.trang_thai === 'Đã chốt' && !old.chot_at) set('chot_at', now);
      // Chốt / không mua / giao vận → hết hẹn gọi lại
      if (henMoi === undefined && !(d.trang_thai === 'Đơn mới' || d.trang_thai.startsWith('KNM')) && old.hen_goi_lai) set('hen_goi_lai', null);
    }
    if (doiSale) {
      logs.push(['Chuyển sale', `${old.sale_phu_trach || '(trống)'} → ${d.sale_phu_trach || '(trống)'}`]);
      set('sale_nhan_at', d.sale_phu_trach ? now : null); set('sale_tac_nghiep_at', null);
    }
    if (doiNote) logs.push(['Ghi chú', String(d.ghi_chu).trim()]);
    if (henMoi !== undefined && !same(henMoi, old.hen_goi_lai && utcStr(old.hen_goi_lai))) {
      logs.push(['Hẹn gọi lại', henMoi ? vnTime(henMoi) : 'Bỏ hẹn']);
    }
    if (cnMoi) logs.push(['Chuyển chi nhánh', cnMoi]);
    const doiInfo = Object.keys(INFO_FIELDS).filter(f => allowed.includes(f) && d[f] !== undefined && !same(d[f], old[f]));
    if (doiInfo.length) logs.push(['Sửa thông tin', doiInfo.map(f => INFO_FIELDS[f]).join(', ')]);
    // Tác nghiệp = đổi trạng thái / ghi chú / hẹn gọi (thời gian phản hồi + chặn thu hồi đơn)
    if ((doiTT || doiNote || henMoi) && ['sale', 'admin'].includes(user.role)) {
      if (!old.tac_nghiep_dau_at) set('tac_nghiep_dau_at', now);
      if (!doiSale && !old.sale_tac_nghiep_at) set('sale_tac_nghiep_at', now);
    }

    vals.push(id);
    await db(`UPDATE oms_orders SET ${sets.join(', ')} WHERE id=?`, vals);
    for (const [h, c] of logs) await logOrder(id, user, h, c);

    // Auto-push Misa nếu trạng thái = Ship thành công (admin / kho)
    if (user.role !== 'sale' && d.trang_thai === 'Ship thành công') {
      try { await pushToMisa(id); } catch(e) { console.error('[OMS] Misa push error:', e.message); }
    }
    // Chuyển sale → báo riêng sale mới
    if (doiSale && d.sale_phu_trach && app._omsPush) {
      usernamesOf(d.sale_phu_trach).then(u => app._omsPush('Bạn được giao đơn #' + id, `${old.ten_kh || ''} — ${old.san_pham || ''}`, id, u)).catch(() => {});
    }

    return { ok: true };
  }

  app.put('/oms/api/orders/:id', omsAuth, jsonParser, wrap(async (req, res) => {
    const r = await applyOrderUpdate(req, req.params.id, req.body || {});
    if (!r.ok) return res.status(r.code || 400).json({ error: r.error });
    res.json({ ok: true });
  }));

  // ===================== SỬA HÀNG LOẠT (như Sandbox "Cập nhật nhiều đơn") =====================
  // Body: { ids, kho_id?, dvvc_chon?, pt_giao?, bao_hiem?, ca_lay_hang?, nguoi_giao?, trang_thai? }
  // Trường không gửi = giữ nguyên. Kho / vận chuyển: chỉ đơn chưa đăng vận đơn, chưa đối soát.
  // Trạng thái: không chuyển giữa trước đăng đơn ↔ sau đăng đơn (giống Sandbox), đơn đã đối soát không đổi.
  const TT_SAU_DANG = ['Đang ship', 'Ship thành công', 'Hoàn thành công'];
  const TT_ALL = ['Đơn mới', 'Đã chốt', 'Không mua', 'KNM lần 1', 'KNM lần 2', 'KNM lần 3', 'KNM lần 4', 'KNM lần 5', 'KNM lần 6', ...TT_SAU_DANG];
  app.post('/oms/api/orders/bulk-update', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const b = req.body || {};
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(n => n > 0))];
    if (!ids.length) return res.status(400).json({ error: 'Chưa chọn đơn' });
    if (ids.length > 500) return res.status(400).json({ error: 'Tối đa 500 đơn mỗi lần' });
    const ship = {};
    for (const f of ['kho_id', ...SHIP_PLAN]) if (b[f] !== undefined && b[f] !== null) ship[f] = b[f];
    if (ship.kho_id !== undefined) ship.kho_id = Number(ship.kho_id) || 0;
    const tt = b.trang_thai || '';
    if (tt && !TT_ALL.includes(tt)) return res.status(400).json({ error: 'Trạng thái không hợp lệ' });
    if (!tt && !Object.keys(ship).length) return res.status(400).json({ error: 'Chưa chọn thông tin cần đổi' });
    let kho = null;
    if (ship.kho_id) {
      [kho] = await db('SELECT id, ten_kho, chi_nhanh_id, active FROM oms_warehouses WHERE id=?', [ship.kho_id]);
      if (!kho) return res.status(400).json({ error: 'Kho không tồn tại' });
    }
    const lk = lockSql(req);
    const rows = await db(`SELECT id, trang_thai, ma_van_don, da_doi_soat, chi_nhanh_id, kho_id FROM oms_orders WHERE id IN (${ids.map(() => '?').join(',')})${lk.sql}`, [...ids, ...lk.params]);
    const byId = new Map(rows.map(o => [Number(o.id), o]));
    const results = [];
    for (const id of ids) {
      const o = byId.get(id);
      if (!o) { results.push({ id, ok: false, error: 'Không có đơn hoặc đơn thuộc chi nhánh khác' }); continue; }
      if (Number(o.da_doi_soat)) { results.push({ id, ok: false, error: 'Đơn đã đối soát' }); continue; }
      const daDang = !!o.ma_van_don;
      const d = {};
      if (Object.keys(ship).length) {
        if (daDang) { results.push({ id, ok: false, error: 'Đơn đã đăng vận đơn, không đổi kho / vận chuyển được (huỷ đăng trước)' }); continue; }
        if (kho && Number(kho.chi_nhanh_id) && Number(kho.chi_nhanh_id) !== (Number(o.chi_nhanh_id) || 1)) { results.push({ id, ok: false, error: `Kho ${kho.ten_kho} không thuộc chi nhánh của đơn` }); continue; }
        Object.assign(d, ship);
      }
      if (tt && tt !== o.trang_thai) {
        if (daDang && !TT_SAU_DANG.includes(tt)) { results.push({ id, ok: false, error: `Đơn đã đăng vận đơn, không chuyển về "${tt}" được (huỷ đăng trước)` }); continue; }
        if (!daDang && TT_SAU_DANG.includes(tt)) { results.push({ id, ok: false, error: `Đơn chưa đăng vận đơn, không chuyển sang "${tt}" được (đăng đơn trước)` }); continue; }
        d.trang_thai = tt;
      }
      if (!Object.keys(d).length) { results.push({ id, ok: true, note: 'Không có gì thay đổi' }); continue; }
      try {
        const r = await applyOrderUpdate(req, id, d);
        results.push(r.ok ? { id, ok: true } : { id, ok: false, error: r.error });
      } catch (e) { results.push({ id, ok: false, error: e.message }); }
    }
    res.json({ results, ok: results.filter(r => r.ok).length, loi: results.filter(r => !r.ok).length });
  }));

  // Lịch sử tác nghiệp + các đơn cùng SĐT (khách cũ / trùng số)
  app.get('/oms/api/orders/:id/history', omsAuth, wrap(async (req, res) => {
    const user = req.session.omsUser;
    const lk = lockSql(req);
    const [o] = await db(`SELECT id, sdt, sdt_norm, nv_marketing FROM oms_orders WHERE id=?${lk.sql}`, [req.params.id, ...lk.params]);
    if (!o) return res.status(404).json({ error: 'Không có đơn hoặc đơn thuộc chi nhánh khác' });
    if (user.role === 'marketing' && !getMktTeam(user).includes(o.nv_marketing)) return res.status(403).json({ error: 'Không phải đơn của bạn' });
    const logs = await db('SELECT at, nguoi, hanh_dong, chi_tiet FROM oms_order_logs WHERE order_id=? ORDER BY id DESC LIMIT 200', [o.id]);
    const key = (o.sdt_norm && o.sdt_norm !== '-') ? o.sdt_norm : normPhone(o.sdt);
    let cungSdt = [], tongCungSdt = 0;
    if (key) {
      const [c] = await db('SELECT COUNT(*) AS n FROM oms_orders WHERE sdt_norm=? AND id<>?', [key, o.id]);
      tongCungSdt = Number(c?.n) || 0;
      cungSdt = await db(`SELECT id, ngay_ve, trang_thai, san_pham, tong_tien, sale_phu_trach, chi_nhanh_id FROM oms_orders
        WHERE sdt_norm=? AND id<>?${lk.sql} ORDER BY id DESC LIMIT 30`, [key, o.id, ...lk.params]);
    }
    res.json({ logs, cungSdt, tongCungSdt });
  }));

  // ===================== GHI CHÚ NỘI BỘ GIỮA CÁC BỘ PHẬN =====================
  // Ai xem được đơn ở danh sách (/oms/api/orders) thì xem + ghi được ghi chú của đơn đó.
  const VAI_TRO = { admin: 'Admin', sale: 'Sale', marketing: 'Marketing', warehouse: 'Kho' };
  async function noteOrderOf(req, id) {
    const user = req.session.omsUser, lk = lockSql(req);
    const [o] = await db(`SELECT id, trang_thai, sale_phu_trach, nv_marketing FROM oms_orders WHERE id=?${lk.sql}`, [id, ...lk.params]);
    if (!o) return { err: [404, 'Không có đơn hoặc đơn thuộc chi nhánh khác'] };
    if (user.role === 'sale' && o.sale_phu_trach !== user.ho_ten && !(o.sale_phu_trach === '' && o.trang_thai === 'Đơn mới'))
      return { err: [403, 'Không phải đơn của bạn'] };
    if (user.role === 'marketing' && !getMktTeam(user).includes(o.nv_marketing)) return { err: [403, 'Không phải đơn của bạn'] };
    if (user.role === 'warehouse' && !['Đã chốt', 'Đang ship', 'Ship thành công', 'Hoàn thành công'].includes(o.trang_thai))
      return { err: [403, 'Kho chỉ xem đơn đã chốt trở đi'] };
    return { o };
  }
  app.get('/oms/api/orders/:id/notes', omsAuth, wrap(async (req, res) => {
    await ensureTables(getPool());
    const { o, err } = await noteOrderOf(req, req.params.id);
    if (err) return res.status(err[0]).json({ error: err[1] });
    const notes = await db('SELECT id, at, username, nguoi, vai_tro, noi_dung FROM oms_order_notes WHERE order_id=? ORDER BY id DESC LIMIT 200', [o.id]);
    const u = req.session.omsUser;
    res.json({ notes: notes.map(n => ({ ...n, cua_toi: n.username === u.username, username: undefined })) });
  }));
  app.post('/oms/api/orders/:id/notes', omsAuth, jsonParser, wrap(async (req, res) => {
    await ensureTables(getPool());
    const noiDung = String(req.body?.noi_dung || '').trim().slice(0, 1000);
    if (!noiDung) return res.status(400).json({ error: 'Chưa nhập nội dung' });
    const { o, err } = await noteOrderOf(req, req.params.id);
    if (err) return res.status(err[0]).json({ error: err[1] });
    const u = req.session.omsUser;
    await db('INSERT INTO oms_order_notes (order_id, at, username, nguoi, vai_tro, noi_dung) VALUES (?,?,?,?,?,?)',
      [o.id, utcStr(), String(u.username || '').slice(0, 120), actorName(u).slice(0, 120), VAI_TRO[u.role] || u.role || '', noiDung]);
    await logOrder(o.id, u, 'Ghi chú nội bộ', noiDung);
    res.json({ ok: true });
  }));
  // Xoá: người viết hoặc admin
  app.delete('/oms/api/orders/:id/notes/:noteId', omsAuth, wrap(async (req, res) => {
    const { o, err } = await noteOrderOf(req, req.params.id);
    if (err) return res.status(err[0]).json({ error: err[1] });
    const u = req.session.omsUser;
    const [n] = await db('SELECT id, username, noi_dung FROM oms_order_notes WHERE id=? AND order_id=?', [req.params.noteId, o.id]);
    if (!n) return res.status(404).json({ error: 'Không có ghi chú này' });
    if (u.role !== 'admin' && n.username !== u.username) return res.status(403).json({ error: 'Chỉ người viết hoặc admin được xoá' });
    await db('DELETE FROM oms_order_notes WHERE id=?', [n.id]);
    await logOrder(o.id, u, 'Xoá ghi chú nội bộ', n.noi_dung);
    res.json({ ok: true });
  }));

  // ===================== XÓA ĐƠN (chỉ admin) =====================
  app.delete('/oms/api/orders/:id', requireRole('admin'), wrap(async (req, res) => {
    await db('DELETE FROM oms_orders WHERE id=?', [req.params.id]);
    res.json({ ok: true });
  }));

  // ===================== THÔNG BÁO ĐƠN MỚI =====================
  app.get('/oms/api/new-orders', omsAuth, wrap(async (req, res) => {
    const { since_id } = req.query;
    const user = req.session.omsUser;
    let where = ['id > ?'];
    let params = [parseInt(since_id) || 0];

    if (user.role === 'sale') {
      where.push(`(sale_phu_trach = ? OR (sale_phu_trach = '' AND trang_thai = 'Đơn mới'))`);
      params.push(user.ho_ten);
    } else if (user.role === 'marketing') {
      const team = getMktTeam(user);
      where.push(`nv_marketing IN (${team.map(()=>'?').join(',')})`);
      params.push(...team);
    }
    // warehouse + admin: thấy tất cả (sale / kho: trong chi nhánh mình)
    const lk = lockSql(req);
    if (lk.sql) { where.push('chi_nhanh_id = ?'); params.push(...lk.params); }

    // max_id: id lớn nhất của mọi đơn (không lọc quyền) → trang dùng làm mốc lúc mở,
    // kể cả khi tài khoản chưa có đơn nào (trước đây mốc = 0 thì không bao giờ báo).
    // Lấy trước rồi chỉ trả đơn id <= max_id để đơn về giữa 2 câu truy vấn không bị bỏ qua.
    const [mx] = await db('SELECT MAX(id) as max_id FROM oms_orders');
    const maxId = mx?.max_id || 0;
    where.push('id <= ?'); params.push(maxId);
    const orders = await db(`SELECT id, ten_kh, sdt, san_pham, tong_tien, trang_thai, sale_phu_trach, nv_marketing
      FROM oms_orders WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 50`, params);
    res.json({ orders, count: orders.length, max_id: maxId });
  }));

  // Helper: lấy danh sách NV marketing mà user được xem (team lead → cả team)
  function getMktTeam(user) {
    return getOmsMarketingTeam(user, getTeamLead);
  }

  // ===================== THỐNG KÊ / BÁO CÁO =====================
  app.get('/oms/api/stats', omsAuth, wrap(async (req, res) => {
    const { tu, den } = req.query;
    const user = req.session.omsUser;
    let dateFilter = '';
    let params = [];
    let userFilter = '';
    if (user.role === 'marketing') {
      const team = getMktTeam(user);
      userFilter = ` AND nv_marketing IN (${team.map(()=>'?').join(',')})`;
      params.push(...team);
    } else if (user.role === 'sale') {
      userFilter = ' AND sale_phu_trach = ?'; params.push(user.ho_ten);
    }
    const cw = cnWhere(req);
    if (cw.sql) { userFilter += ' AND ' + cw.sql; params.push(...cw.params); }
    if (tu) { dateFilter += ' AND ngay_ve >= ?'; params.push(omsDateBoundary(tu)); }
    if (den) { dateFilter += ' AND ngay_ve < ?'; params.push(omsDateBoundary(den, true)); }

    // Tổng quan
    const [overview] = await db(`SELECT
      COUNT(*) as tongDon,
      SUM(CASE WHEN trang_thai='Ship thành công' THEN tong_tien ELSE 0 END) as doanhThu,
      SUM(CASE WHEN trang_thai='Đã chốt' THEN 1 ELSE 0 END) as daChot,
      SUM(CASE WHEN trang_thai='Đơn mới' THEN 1 ELSE 0 END) as donMoi,
      SUM(CASE WHEN trang_thai='Đang ship' THEN 1 ELSE 0 END) as dangShip,
      SUM(CASE WHEN trang_thai='Ship thành công' THEN 1 ELSE 0 END) as shipOK,
      SUM(CASE WHEN trang_thai='Hoàn thành công' THEN 1 ELSE 0 END) as hoanHang,
      SUM(CASE WHEN trang_thai='Không mua' THEN 1 ELSE 0 END) as khongMua
      FROM oms_orders WHERE 1=1 ${userFilter} ${dateFilter}`, params);

    // Theo Sale
    const bySale = await db(`SELECT sale_phu_trach as ten,
      COUNT(*) as tongDon,
      SUM(CASE WHEN trang_thai IN ('Đã chốt','Đang ship','Ship thành công') THEN 1 ELSE 0 END) as daChot,
      ROUND(SUM(CASE WHEN trang_thai IN ('Đã chốt','Đang ship','Ship thành công') THEN 1 ELSE 0 END)*100/COUNT(*),1) as tyLeChot,
      ROUND(AVG(CASE WHEN tac_nghiep_dau_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, ngay_ve, tac_nghiep_dau_at) END)) as phanHoiPhut,
      SUM(CASE WHEN tac_nghiep_dau_at IS NOT NULL THEN 1 ELSE 0 END) as soPhanHoi
      FROM oms_orders WHERE sale_phu_trach != '' ${userFilter} ${dateFilter}
      GROUP BY sale_phu_trach ORDER BY daChot DESC`, params);

    // Theo Marketing
    const byMkt = await db(`SELECT nv_marketing as ten,
      COUNT(*) as tongDon,
      SUM(CASE WHEN trang_thai IN ('Đã chốt','Đang ship','Ship thành công') THEN 1 ELSE 0 END) as daChot
      FROM oms_orders WHERE nv_marketing != '' ${userFilter} ${dateFilter}
      GROUP BY nv_marketing ORDER BY tongDon DESC`, params);

    // Theo ngày (7 ngày gần nhất)
    const byDay = await db(`SELECT DATE(ngay_ve) as ngay, COUNT(*) as soDon,
      SUM(CASE WHEN trang_thai='Ship thành công' THEN tong_tien ELSE 0 END) as doanhThu
      FROM oms_orders WHERE ngay_ve >= DATE_SUB(CURDATE(), INTERVAL 7 DAY) ${userFilter} ${dateFilter}
      GROUP BY DATE(ngay_ve) ORDER BY ngay DESC`, params);

    res.json({ overview: overview || {}, bySale, byMkt, byDay });
  }));

  // ===================== QUẢN LÝ TÀI KHOẢN (Admin) =====================
  app.get('/oms/api/users', requireRole('admin'), wrap(async (req, res) => {
    const rows = await db('SELECT id, username, ho_ten, role, active, chi_nhanh_id, xem_chi_nhanh, nhan_don FROM oms_users ORDER BY role, ho_ten');
    res.json(rows);
  }));

  app.post('/oms/api/users', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const { username, password, ho_ten, role, chi_nhanh_id } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'Thiếu username/password' });
    await ensureTables(getPool());
    const xem = normXemCn(req.body.xem_chi_nhanh);
    if (xem === null) return res.status(400).json({ error: 'Quyền xem chi nhánh không hợp lệ' });
    await db('INSERT INTO oms_users (username, password, ho_ten, role, chi_nhanh_id, xem_chi_nhanh) VALUES (?,?,?,?,?,?)',
      [username, password, ho_ten || username, role || 'sale', Number(chi_nhanh_id) || 1, xem]);
    res.json({ ok: true });
  }));

  app.put('/oms/api/users/:id', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const { ho_ten, role, active, password, chi_nhanh_id } = req.body;
    const sets = [];
    const vals = [];
    if (chi_nhanh_id !== undefined) { sets.push('chi_nhanh_id=?'); vals.push(Number(chi_nhanh_id) || 1); }
    if (req.body.nhan_don !== undefined) { sets.push('nhan_don=?'); vals.push(req.body.nhan_don ? 1 : 0); }
    if (req.body.xem_chi_nhanh !== undefined) {
      const xem = normXemCn(req.body.xem_chi_nhanh);
      if (xem === null) return res.status(400).json({ error: 'Quyền xem chi nhánh không hợp lệ' });
      sets.push('xem_chi_nhanh=?'); vals.push(xem);
    }
    if (ho_ten !== undefined) { sets.push('ho_ten=?'); vals.push(ho_ten); }
    if (role !== undefined) { sets.push('role=?'); vals.push(role); }
    if (active !== undefined) { sets.push('active=?'); vals.push(active); }
    if (password) { sets.push('password=?'); vals.push(password); }
    if (sets.length === 0) return res.status(400).json({ error: 'Không có gì' });
    vals.push(req.params.id);
    await db(`UPDATE oms_users SET ${sets.join(',')} WHERE id=?`, vals);
    res.json({ ok: true });
  }));

  // Xoá mọi tài khoản đang Vô hiệu + tài khoản marketing của NV đã nghỉ (nút trên tab Tài khoản)
  app.post('/oms/api/users/xoa-vo-hieu', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const rows = await db("SELECT id, username FROM oms_users WHERE active=0 AND username<>'admin'");
    if (!req.body?.xac_nhan) return res.json({ ok: true, se_xoa: rows.map(r => r.username) });
    for (const r of rows) await db('DELETE FROM oms_users WHERE id=? AND active=0', [r.id]);
    const nghi = await xoaTkNghi();
    res.json({ ok: true, da_xoa: [...rows.map(r => r.username), ...nghi] });
  }));

  // Xóa tài khoản (không cho xóa admin mặc định)
  app.delete('/oms/api/users/:id', requireRole('admin'), wrap(async (req, res) => {
    const [user] = await db('SELECT username FROM oms_users WHERE id=?', [req.params.id]);
    if (user?.username === 'admin') return res.status(400).json({ error: 'Không thể xóa tài khoản admin mặc định' });
    await db('DELETE FROM oms_users WHERE id=?', [req.params.id]);
    res.json({ ok: true });
  }));

  // ===================== CẤU HÌNH API (Admin) =====================
  app.get('/oms/api/config', requireRole('admin'), wrap(async (req, res) => {
    await ensureTables(getPool());
    const rows = await db('SELECT config_key, config_value FROM oms_config');
    const cfg = {};
    rows.forEach(r => cfg[r.config_key] = r.config_value);
    res.json(cfg);
  }));

  app.post('/oms/api/config', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const entries = req.body; // { key: value, ... }
    await ensureTables(getPool());
    for (const [k, v] of Object.entries(entries)) {
      await db(`INSERT INTO oms_config (config_key, config_value) VALUES (?,?)
        ON DUPLICATE KEY UPDATE config_value=?`, [k, v, v]);
    }
    res.json({ ok: true });
  }));

  // ===================== Helper: lấy config GHTK/VTP từ kho hoặc config chung =====================
  async function getWarehouseConfig(khoId) {
    // Ưu tiên lấy từ kho riêng
    if (khoId) {
      const [wh] = await db('SELECT * FROM oms_warehouses WHERE id=? AND active=1', [khoId]);
      if (wh) return {
        ghtk_token: wh.ghtk_token,
        pick_name: wh.ghtk_pick_name || wh.ten_kho,
        pick_address: wh.ghtk_pick_address || wh.dia_chi,
        pick_province: wh.ghtk_pick_province || wh.tinh,
        pick_district: wh.ghtk_pick_district || wh.quan,
        pick_tel: wh.ghtk_pick_tel || wh.sdt,
        vtp_username: wh.vtp_username,
        vtp_password: wh.vtp_password,
        vtp_token: wh.vtp_token,
        vtp_sender_name: wh.vtp_sender_name || wh.ten_kho,
        vtp_sender_address: wh.vtp_sender_address || wh.dia_chi,
        vtp_sender_phone: wh.vtp_sender_phone || wh.sdt,
        vtp_service: wh.vtp_service || '',
        ten_kho: wh.ten_kho,
      };
    }
    // Fallback: config chung
    const cfgRows = await db("SELECT config_key, config_value FROM oms_config");
    const cfg = {}; cfgRows.forEach(r => cfg[r.config_key] = r.config_value);
    return {
      ghtk_token: cfg.ghtk_token || process.env.GHTK_TOKEN || '',
      pick_name: cfg.ghtk_shop_name || process.env.GHTK_SHOP_NAME || 'Shop',
      pick_address: cfg.ghtk_pick_address || process.env.GHTK_PICK_ADDRESS || '',
      pick_province: cfg.ghtk_pick_province || process.env.GHTK_PICK_PROVINCE || '',
      pick_district: cfg.ghtk_pick_district || process.env.GHTK_PICK_DISTRICT || '',
      pick_tel: cfg.ghtk_pick_tel || process.env.GHTK_PICK_TEL || '',
      vtp_username: cfg.vtp_username || process.env.VTP_USERNAME || '',
      vtp_password: cfg.vtp_password || process.env.VTP_PASSWORD || '',
      vtp_token: cfg.vtp_token || process.env.VTP_TOKEN || '',
      vtp_sender_name: cfg.vtp_sender_name || process.env.VTP_SENDER_NAME || 'Shop',
      vtp_sender_address: cfg.vtp_sender_address || process.env.VTP_SENDER_ADDRESS || '',
      vtp_sender_phone: cfg.vtp_sender_phone || process.env.VTP_SENDER_PHONE || '',
      vtp_service: cfg.vtp_service || '',
      ten_kho: 'Kho mặc định',
    };
  }

  // ===================== ĐẨY ĐƠN GHTK =====================
  app.post('/oms/api/push-ghtk', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const { ids } = req.body;
    if (!ids?.length) return res.status(400).json({ error: 'Chưa chọn đơn' });

    const lk = lockSql(req);
    const orders = await db(`SELECT * FROM oms_orders WHERE id IN (${ids.map(()=>'?').join(',')})${lk.sql}`, [...ids, ...lk.params]);
    const results = [];
    const apiUrl = 'https://services.giaohangtietkiem.vn';

    for (const o of orders) {
      try {
        // Lấy config từ kho của đơn
        const wCfg = await getWarehouseConfig(o.kho_id);
        if (!wCfg.ghtk_token) { results.push({ id: o.id, ok: false, error: 'Chưa cấu hình GHTK Token cho kho "'+wCfg.ten_kho+'"' }); continue; }
        if (!wCfg.pick_address) { results.push({ id: o.id, ok: false, error: 'Chưa nhập địa chỉ lấy hàng cho kho "'+wCfg.ten_kho+'"' }); continue; }

        // Xử lý tỉnh/quận/phường người nhận — strip prefix
        let recvProvince = (o.tinh || '').replace(/^(TP |Tỉnh |T\.P\.?\s*)/i, '').trim();
        let recvDistrict = (o.quan || '').trim();
        let recvWard = (o.phuong || '').trim();

        // Nếu tỉnh trống → thử tách lại từ địa chỉ đầy đủ
        if (!recvProvince && o.dia_chi_full) {
          const addr = parseAddress(o.dia_chi_full);
          recvProvince = (addr.tinh || '').replace(/^(TP |Tỉnh |T\.P\.?\s*)/i, '').trim();
          recvDistrict = recvDistrict || addr.quan;
          recvWard = recvWard || addr.phuong;
          // Cập nhật lại DB để lần sau không lỗi
          if (recvProvince) {
            try { await db('UPDATE oms_orders SET tinh=?, quan=?, phuong=?, dia_chi=? WHERE id=?',
              [addr.tinh, addr.quan, addr.phuong, addr.diaChi, o.id]); } catch(e) {}
          }
        }

        if (!recvProvince) { results.push({ id: o.id, ok: false, error: `Đơn #${o.id}: Thiếu tỉnh/TP người nhận. Vui lòng sửa địa chỉ đơn hàng.` }); continue; }

        // Strip prefix quận/huyện/phường cho GHTK
        const cleanDistrict = recvDistrict.replace(/^(Quận|Huyện|Thị xã|TX\.?|Thành phố)\s*/i, '').trim();
        const cleanWard = recvWard.replace(/^(Phường|Xã|Thị trấn|TT\.?)\s*/i, '').trim();

        // Sinh/lấy mã đơn hàng unique
        let maDonHang = o.ma_don_hang;
        if (!maDonHang) {
          maDonHang = `OM${String(Math.floor(100000+Math.random()*900000))}`;
          await db('UPDATE oms_orders SET ma_don_hang=? WHERE id=?', [maDonHang, o.id]);
        }

        const codAmount = codOf(o);

        const body = {
          products: [{ name: o.san_pham || 'Sản phẩm', weight: 0.5, quantity: o.so_luong || 1, product_code: '' }],
          order: {
            id: maDonHang,
            pick_name: wCfg.pick_name,
            pick_money: codAmount,
            pick_address: wCfg.pick_address,
            pick_province: wCfg.pick_province,
            pick_district: wCfg.pick_district,
            pick_tel: wCfg.pick_tel,
            name: o.ten_kh,
            address: o.dia_chi || o.dia_chi_full,
            province: recvProvince,
            // Địa chỉ 2 cấp không có quận/huyện: gửi trống (chưa kiểm chứng GHTK nhận đơn không quận với đơn thật)
            district: Number(o.dia_chi_cap) === 2 ? '' : recvDistrict,
            ward: recvWard,
            tel: o.sdt,
            email: '',
            hamlet: 'Khác',
            is_freeship: 1,
            // Bảo hiểm (khai giá): tắt thì value 0 (chưa kiểm chứng GHTK nhận value 0 với đơn thật)
            value: Number(o.bao_hiem) === 0 ? 0 : (o.tong_tien || 0),
            transport: o.pt_giao === 'fly' ? 'fly' : 'road',
            ...(Number(o.ca_lay_hang) ? { pick_work_shift: Number(o.ca_lay_hang) } : {}),
            pick_option: 'cod',
            note: o.ghi_chu || '',
          }
        };

        const resp = await fetch(`${apiUrl}/services/shipment/order/?ver=1.5`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Token': wCfg.ghtk_token },
          body: JSON.stringify(body)
        });
        const data = await resp.json();

        if (data.success) {
          // Phí VC dịch vụ: trường fee của GHTK (chưa đối chiếu với đơn thật; không có thì để 0, kho sửa lúc đối soát)
          const fee = Math.round(Number(data.order?.fee) || 0);
          logOrder(o.id, req.session.omsUser, 'Đăng vận đơn', 'GHTK ' + (data.order?.label || '') + (fee ? ` · phí ${fee}` : ''));
          await db(`UPDATE oms_orders SET don_vi_vc='GHTK', ma_van_don=?, trang_thai='Đang ship', da_lay_hang=0, dang_vc_at=?, phi_vc_dv=IF(?>0, ?, phi_vc_dv) WHERE id=?`,
            [data.order?.label || '', utcStr(), fee, fee, o.id]);
          results.push({ id: o.id, ok: true, label: data.order?.label });
        } else {
          results.push({ id: o.id, ok: false, error: data.message });
        }
      } catch(e) {
        results.push({ id: o.id, ok: false, error: e.message });
      }
    }

    res.json({ results });
  }));

  // ===================== ĐẨY ĐƠN VIETTEL POST =====================
  // ===================== VIETTELPOST: tài khoản theo kho + phương thức giao hàng (ORDER_SERVICE) =====================
  // Như Sandbox "Cập nhật tài khoản": mỗi kho 1 tài khoản VTP + phương thức giao hàng mặc định; đơn chọn riêng được (vtp_dich_vu).
  // Kho không có tài khoản VTP → dùng tài khoản trong Cấu hình OMS (vtp_username / vtp_token / .env).
  const vtpCode = v => String(v || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 20);
  // Danh sách dự phòng khi không đọc được từ ViettelPost (lấy từ màn hình cấu hình VTP của Sandbox 4/12/2026)
  const VTP_SERVICES = [
    ['VCN', 'Chuyển phát nhanh'], ['VTBK', 'Chuyển phát tiết kiệm'], ['VCBO', 'Chuyển phát đường bộ'], ['VHT', 'Phát hoả tốc'],
    ['LCOD', 'TMĐT Bộ'], ['PHS', 'TMĐT Phát hôm sau'], ['COD', 'Liên tỉnh nhanh'], ['V25', 'Đồng giá 25k'],
    ['VSL7', 'Cam kết sản lượng 07'], ['VSL2', 'Flashsale Hàng Nặng'], ['BTK', 'Hàng nặng tiết kiệm'],
  ].map(([code, name]) => ({ code, name }));
  async function vtpLogin(user, pass) {
    if (!user) return '';
    try {
      const r = await fetch('https://partner.viettelpost.vn/v2/user/Login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ USERNAME: user, PASSWORD: pass || '' }) });
      return (await r.json()).data?.token || '';
    } catch (e) { return ''; }
  }
  // Token VTP cho kho: { token, src, ten, renew() } — renew() đăng nhập lại khi token cũ hết hạn
  async function vtpAccount(khoId) {
    const [wh] = khoId ? await db('SELECT id, ten_kho, vtp_username, vtp_password, vtp_token FROM oms_warehouses WHERE id=?', [khoId]) : [];
    if (wh && (wh.vtp_username || wh.vtp_token)) {
      const renew = async () => {
        const t = await vtpLogin(wh.vtp_username, wh.vtp_password);
        if (t) await db('UPDATE oms_warehouses SET vtp_token=? WHERE id=?', [t, wh.id]);
        return t;
      };
      return { token: wh.vtp_token || await renew(), src: 'kho', ten: `VTP ${wh.vtp_username || ''} (kho ${wh.ten_kho})`, renew: wh.vtp_username ? renew : null };
    }
    const rows = await db("SELECT config_key, config_value FROM oms_config WHERE config_key IN ('vtp_token','vtp_username','vtp_password')");
    const cfg = {}; rows.forEach(r => cfg[r.config_key] = r.config_value);
    const user = cfg.vtp_username || process.env.VTP_USERNAME, pass = cfg.vtp_password || process.env.VTP_PASSWORD;
    const renew = async () => {
      const t = await vtpLogin(user, pass);
      if (t) await db(`INSERT INTO oms_config (config_key, config_value) VALUES ('vtp_token',?) ON DUPLICATE KEY UPDATE config_value=?`, [t, t]);
      return t;
    };
    return { token: cfg.vtp_token || process.env.VTP_TOKEN || await renew(), src: 'chung', ten: `VTP ${user || ''} (cấu hình chung)`, renew: user ? renew : null };
  }
  async function vtpTokenGet() { return (await vtpAccount(0)).token; }
  // Gọi API VTP; token hết hạn (401 / lỗi token) → đăng nhập lại 1 lần
  async function vtpCall(acc, path, body) {
    const go = async () => {
      const r = await fetch('https://partner.viettelpost.vn' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Token': acc.token }, body: JSON.stringify(body) });
      const data = await r.json().catch(() => ({ status: r.status, error: true, message: 'HTTP ' + r.status }));
      return { http: r.status, data };
    };
    let x = await go();
    const het = x.http === 401 || Number(x.data?.status) === 401 || /token/i.test(String(x.data?.message || ''));
    if (het && acc.renew) { const t = await acc.renew(); if (t) { acc.token = t; x = await go(); } }
    return x.data;
  }

  // Danh sách phương thức giao hàng của tài khoản VTP (kho_id = 0 → cấu hình chung). Đọc lỗi → danh sách dự phòng.
  app.get('/oms/api/vtp/services', requireRole('admin', 'warehouse', 'sale'), wrap(async (req, res) => {
    const acc = await vtpAccount(Number(req.query.kho_id) || 0);
    let list = [], loi = '';
    if (!acc.token) loi = 'Chưa có tài khoản / token ViettelPost';
    else {
      for (const TYPE of [2, 1]) {
        try {
          const d = await vtpCall(acc, '/v2/categories/listService', { TYPE });
          const arr = Array.isArray(d?.data) ? d.data : [];
          list = arr.map(x => ({ code: vtpCode(x.SERVICE_CODE), name: String(x.SERVICE_NAME || '').trim() })).filter(x => x.code);
          if (list.length) break;
          loi = d?.message || 'ViettelPost không trả danh sách';
        } catch (e) { loi = e.message; }
      }
    }
    res.json({ tu_vtp: list.length > 0, services: list.length ? list : VTP_SERVICES, tai_khoan: acc.ten, loi: list.length ? '' : loi });
  }));

  app.post('/oms/api/push-vtp', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const { ids } = req.body;
    if (!ids?.length) return res.status(400).json({ error: 'Chưa chọn đơn' });
    const apiUrl = '/v2/order/createOrder';
    const lk = lockSql(req);
    const orders = await db(`SELECT * FROM oms_orders WHERE id IN (${ids.map(()=>'?').join(',')})${lk.sql}`, [...ids, ...lk.params]);
    const results = [];
    // Đơn không đọc được (không thuộc chi nhánh mình xem được / không tồn tại) → báo lỗi thay vì bỏ qua im lặng
    for (const id of ids) if (!orders.some(o => String(o.id) === String(id))) results.push({ id, ok: false, error: 'Không tìm thấy đơn hoặc không có quyền với chi nhánh của đơn' });
    const accs = new Map(); // kho_id → tài khoản VTP (đăng nhập 1 lần / lượt)

    for (const o of orders) {
      try {
        const khoId = Number(o.kho_id) || 0;
        if (!accs.has(khoId)) accs.set(khoId, await vtpAccount(khoId));
        const acc = accs.get(khoId);
        if (!acc.token) { results.push({ id: o.id, ok: false, error: 'Chưa cấu hình tài khoản Viettel Post (kho hoặc Cấu hình OMS)' }); continue; }
        const wCfg = await getWarehouseConfig(khoId);
        const dichVu = vtpCode(o.vtp_dich_vu) || vtpCode(wCfg.vtp_service);
        if (!dichVu) { results.push({ id: o.id, ok: false, error: `Chưa chọn phương thức giao hàng ViettelPost (cấu hình kho "${wCfg.ten_kho}" hoặc ✏️ Sửa đơn)` }); continue; }
        // Sinh mã đơn hàng nếu chưa có
        let maDonHang = o.ma_don_hang;
        if (!maDonHang) {
          maDonHang = `OM${String(Math.floor(100000+Math.random()*900000))}`;
          await db('UPDATE oms_orders SET ma_don_hang=? WHERE id=?', [maDonHang, o.id]);
        }
        const body = {
          ORDER_NUMBER: maDonHang,
          SENDER_FULLNAME: wCfg.vtp_sender_name || process.env.VTP_SENDER_NAME || 'Shop',
          SENDER_ADDRESS: wCfg.vtp_sender_address || process.env.VTP_SENDER_ADDRESS || '',
          SENDER_PHONE: wCfg.vtp_sender_phone || process.env.VTP_SENDER_PHONE || '',
          RECEIVER_FULLNAME: o.ten_kh,
          RECEIVER_ADDRESS: o.dia_chi_full || [o.dia_chi, o.phuong, o.quan, o.tinh].filter(Boolean).join(', '),
          RECEIVER_PHONE: o.sdt,
          PRODUCT_NAME: o.san_pham || 'Sản phẩm',
          PRODUCT_QUANTITY: o.so_luong || 1,
          PRODUCT_PRICE: Number(o.bao_hiem) === 0 ? 0 : (Number(o.tong_tien) || 0),
          PRODUCT_WEIGHT: 500,
          MONEY_COLLECTION: codOf(o),
          ORDER_PAYMENT: 3, // Người nhận trả phí
          ORDER_SERVICE: dichVu,
          ORDER_SERVICE_ADD: '',
          PRODUCT_TYPE: 'HH', // Hàng hóa
          ORDER_NOTE: o.nhan_dh || '',
          NOTE: o.ghi_chu || '',
        };

        const data = await vtpCall(acc, apiUrl, body);

        // Phản hồi gốc của VTP (rút gọn) để xem lại trong lịch sử đơn khi hãng không thấy đơn
        const goc = (() => { try { return JSON.stringify(data).slice(0, 1200); } catch { return String(data); } })();
        const maVd = String(data?.data?.ORDER_NUMBER || '').trim();
        // Chỉ coi là thành công khi VTP trả status 200, không báo error và có mã vận đơn
        // (trước đây status 200 + data là đủ → có thể ghi "Đang ship" khi VTP không tạo đơn)
        if (Number(data?.status) === 200 && data?.error !== true && maVd) {
          // Phí VC dịch vụ: MONEY_TOTAL của VTP (chưa đối chiếu với đơn thật)
          const fee = Math.round(Number(data.data.MONEY_TOTAL) || 0);
          logOrder(o.id, req.session.omsUser, 'Đăng vận đơn', `VTP ${maVd} · ${dichVu}` + (fee ? ` · phí ${fee}` : '') + ` · tài khoản ${acc.ten} · mã đơn gửi ${maDonHang}\nPhản hồi VTP: ${goc}`);
          await db(`UPDATE oms_orders SET don_vi_vc='VTP', ma_van_don=?, trang_thai='Đang ship', da_lay_hang=0, dang_vc_at=?, phi_vc_dv=IF(?>0, ?, phi_vc_dv) WHERE id=?`,
            [maVd, utcStr(), fee, fee, o.id]);
          results.push({ id: o.id, ok: true, label: maVd, tai_khoan: acc.ten });
        } else {
          const loi = (data?.message || 'ViettelPost không trả mã vận đơn') + ` (${acc.ten})`;
          logOrder(o.id, req.session.omsUser, 'Đăng vận đơn lỗi', `VTP ${dichVu} · ${loi}\nPhản hồi VTP: ${goc}`);
          results.push({ id: o.id, ok: false, error: loi });
        }
      } catch(e) {
        results.push({ id: o.id, ok: false, error: e.message });
      }
    }

    res.json({ results });
  }));

  // ===================== ĐỔI MÃ ĐƠN HÀNG =====================
  app.post('/oms/api/change-order-code', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const { id, ma_don_hang } = req.body;
    if (!id) return res.status(400).json({ error: 'Thiếu ID đơn' });
    const newCode = ma_don_hang || `OM${String(Math.floor(100000+Math.random()*900000))}`;
    const lk = lockSql(req);
    const r = await db(`UPDATE oms_orders SET ma_don_hang=? WHERE id=?${lk.sql}`, [newCode, id, ...lk.params]);
    if (!r.affectedRows) return res.status(403).json({ error: 'Đơn thuộc chi nhánh khác' });
    res.json({ ok: true, ma_don_hang: newCode });
  }));

  // ===================== HUỶ ĐƠN GHTK =====================
  app.post('/oms/api/cancel-ghtk', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const { ids } = req.body;
    if (!ids?.length) return res.status(400).json({ error: 'Chưa chọn đơn' });

    const lk = lockSql(req);
    const orders = await db(`SELECT * FROM oms_orders WHERE id IN (${ids.map(()=>'?').join(',')})${lk.sql}`, [...ids, ...lk.params]);
    const results = [];

    for (const o of orders) {
      if (o.don_vi_vc !== 'GHTK' || !o.ma_van_don) {
        results.push({ id: o.id, ok: false, error: 'Đơn chưa đăng GHTK hoặc thiếu mã vận đơn' });
        continue;
      }
      try {
        const wCfg = await getWarehouseConfig(o.kho_id);
        if (!wCfg.ghtk_token) { results.push({ id: o.id, ok: false, error: 'Thiếu GHTK Token' }); continue; }

        const resp = await fetch(`https://services.giaohangtietkiem.vn/services/shipment/cancel/${o.ma_van_don}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Token': wCfg.ghtk_token },
        });
        const data = await resp.json();

        if (data.success) {
          // Sinh mã đơn hàng mới để lần đăng lại không bị trùng
          const newMaDH = `OM${String(Math.floor(100000+Math.random()*900000))}`;
          await db(`UPDATE oms_orders SET don_vi_vc='', ma_van_don='', ma_don_hang=?, trang_thai='Đã chốt', trang_thai_vc='Đã huỷ GHTK', da_dong_goi=0 WHERE id=?`, [newMaDH, o.id]);
          logOrder(o.id, req.session.omsUser, 'Huỷ vận đơn', 'GHTK ' + o.ma_van_don);
          results.push({ id: o.id, ok: true, message: 'Đã huỷ trên GHTK' });
        } else {
          results.push({ id: o.id, ok: false, error: data.message || 'GHTK từ chối huỷ' });
        }
      } catch(e) {
        results.push({ id: o.id, ok: false, error: e.message });
      }
    }

    res.json({ results });
  }));

  // ===================== WEBHOOK VIETTELPOST =====================
  // ViettelPost không có API tra trạng thái (UpdateOrder chỉ duyệt / huỷ / xoá đơn) → hãng tự POST mỗi lần đơn đổi
  // trạng thái về địa chỉ cài ở partner2.viettelpost.vn → Bảng điều khiển → Cấu hình webhook (1 địa chỉ / tài khoản).
  // Bảng mã theo tài liệu webhook của ViettelPost (đọc 2/12/2026), chữ khớp dữ liệu thật trên Sandbox 8–11/2026.
  // Body: { DATA: { ORDER_NUMBER, ORDER_REFERENCE, ORDER_STATUSDATE "dd/MM/yyyy HH:mm:ss" (giờ VN), ORDER_STATUS,
  //   STATUS_NAME, NOTE, REASON_CODE, ... }, TOKEN: <mã bí mật mình đặt> }. Phải trả 200 trong < 1 giây, hãng thử lại tối đa
  //   5 lần; bản tin trùng / thừa / sau trạng thái cuối → ghi log, trả 200.
  const VTP_DA_GIAO = new Set([501]);
  const VTP_DA_HOAN = new Set([504]);
  const VTP_HUY_TRUOC_LAY = new Set([101, 107, 201]); // huỷ trước khi lấy hàng → đơn về Đã chốt để đăng lại
  const VTP_TIEU_HUY = 503;                            // "Tiêu hủy – Theo yêu cầu khách hàng": cuối, hàng không về
  const vtpDate = v => { // "10/11/2025 11:07:16" giờ VN → chuỗi UTC như các cột DATETIME khác
    const m = String(v || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return null;
    return utcStr(new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4] - 7, +m[5], +(m[6] || 0))));
  };
  let vtpSecretCache = '';
  async function vtpSecret() {
    if (vtpSecretCache) return vtpSecretCache; // mã không đổi → khỏi đọc DB mỗi bản tin (hãng yêu cầu trả lời < 1 giây)
    const [r] = await db("SELECT config_value FROM oms_config WHERE config_key='vtp_webhook_secret'");
    if (r?.config_value) return (vtpSecretCache = r.config_value);
    const v = crypto.randomBytes(18).toString('base64url');
    await db("INSERT IGNORE INTO oms_config (config_key, config_value) VALUES ('vtp_webhook_secret', ?)", [v]);
    const [r2] = await db("SELECT config_value FROM oms_config WHERE config_key='vtp_webhook_secret'");
    return r2?.config_value || v;
  }
  // Báo đơn cần duyệt hoàn / phát tiếp (thay cho bưu tá gọi điện): thông báo đẩy OMS (người xem được đơn), không nhắn Telegram
  const VTP_CHO_DUYET = 505;
  async function vtpBaoChoDuyet(id, ma, ten, ghiChu) {
    const [o] = await db('SELECT ten_kh, sdt, san_pham, so_luong FROM oms_orders WHERE id=?', [id]);
    const body = `Đơn #${id} ${o?.ten_kh || ''} · ${ma}: ${ghiChu || ten}. Vào OMS → Kho → "Chờ duyệt hoàn" để Duyệt hoàn / Phát tiếp.`;
    try { await sendPushToAll('↩ ViettelPost yêu cầu chuyển hoàn', body, id); } catch (e) {}
    // Không nhắn nhóm Telegram kho (người dùng không cài việc này cho bot, 9/12/2026): chỉ thông báo đẩy trong OMS
  }
  async function vtpBaoGmp(id, ma, noiDung) {
    const [o] = await db('SELECT ten_kh, sdt, san_pham, so_luong FROM oms_orders WHERE id=?', [id]);
    try { await sendPushToAll('📦 ViettelPost: yêu cầu giao 1 phần', `Đơn #${id} ${o?.ten_kh || ''} · ${ma}: ${noiDung}. Vào OMS → Kho → "VTP chờ duyệt" để Đồng ý / Từ chối.`, id); } catch (e) {}
    // Không nhắn nhóm Telegram kho (như vtpBaoChoDuyet, người dùng bỏ 9/12/2026)
  }
  async function vtpApply(d) {
    const ma = String(d.ORDER_NUMBER || '').trim();
    const st = parseInt(d.ORDER_STATUS, 10);
    if (!ma || !Number.isFinite(st)) return 'thiếu ORDER_NUMBER / ORDER_STATUS';
    const ten = String(d.STATUS_NAME || st).slice(0, 120);
    const at = vtpDate(d.ORDER_STATUSDATE) || utcStr();
    const [o] = await db("SELECT id, trang_thai, don_vi_vc, ma_van_don, vtp_status, DATE_FORMAT(vtp_status_at, '%Y-%m-%d %H:%i:%s') AS vtp_at_s FROM oms_orders WHERE ma_van_don=? AND don_vi_vc='VTP' ORDER BY id DESC LIMIT 1", [ma]);
    if (!o) return 'không có đơn VTP mang mã ' + ma;
    const truoc = o.vtp_at_s || '';
    if (truoc && at < truoc) return `bản tin cũ (${at} < ${truoc}), bỏ qua`;
    if (truoc && at === truoc && Number(o.vtp_status) === st) return `bản tin trùng (${st} lúc ${at}), bỏ qua`;
    if (['Ship thành công', 'Hoàn thành công'].includes(o.trang_thai)) return `đơn đã ${o.trang_thai}, bỏ qua ${st}`;
    if (o.trang_thai !== 'Đang ship') return `đơn đang ${o.trang_thai}, không phải Đang ship, bỏ qua ${st}`;
    const ghiChu = [d.NOTE, d.REASON_CODE ? 'mã lý do ' + d.REASON_CODE : ''].filter(Boolean).join(' — ');
    const vc = (`VTP ${st}: ${ten}` + (ghiChu && ![501, 504].includes(st) ? ` (${ghiChu})` : '')).slice(0, 250);
    const chiTiet = `${ma} ${st} ${ten}${ghiChu ? ' — ' + ghiChu : ''}`;
    if (VTP_HUY_TRUOC_LAY.has(st)) {
      const newMaDH = `OM${String(Math.floor(100000 + Math.random() * 900000))}`;
      // Chỉ đổi khi đơn vẫn mang đúng mã vận đơn này (kho có thể đã đăng lại mã khác)
      const r = await db(`UPDATE oms_orders SET don_vi_vc='', ma_van_don='', ma_don_hang=?, trang_thai='Đã chốt', trang_thai_vc=?,
        da_dong_goi=0, vtp_status=?, vtp_status_at=? WHERE id=? AND ma_van_don=? AND trang_thai='Đang ship'`, [newMaDH, vc, st, at, o.id, ma]);
      if (r.affectedRows) logOrder(o.id, 'ViettelPost', 'Huỷ vận đơn', chiTiet + ' → về Đã chốt để đăng lại');
      return 'huỷ → Đã chốt';
    }
    let tt = 'Đang ship';
    if (VTP_DA_GIAO.has(st)) tt = 'Ship thành công';
    else if (VTP_DA_HOAN.has(st)) tt = 'Hoàn thành công';
    // 505 = Yêu cầu chuyển hoàn (khách từ chối…): chờ shop Duyệt hoàn / Phát tiếp → xoá lệnh duyệt cũ (lần chuyển hoàn mới)
    const r = await db(`UPDATE oms_orders SET trang_thai=?, trang_thai_vc=?, vtp_status=?, vtp_status_at=?,
      vtp_duyet=IF(?=505, '', vtp_duyet), da_lay_hang=IF(?, 1, IFNULL(da_lay_hang, 0)) WHERE id=? AND trang_thai='Đang ship'`, [tt, vc, st, at, st, vtpDaLay(st) ? 1 : 0, o.id]);
    if (!r.affectedRows) return 'đơn vừa đổi trạng thái, bỏ qua';
    if (tt !== 'Đang ship') logOrder(o.id, 'ViettelPost', 'Đổi trạng thái', `Đang ship → ${tt} (${chiTiet})`);
    else if (st === VTP_TIEU_HUY || [505, 506, 507, 515].includes(st)) logOrder(o.id, 'ViettelPost', 'Cảnh báo vận chuyển', chiTiet);
    if (tt === 'Ship thành công') { try { await pushToMisa(o.id); } catch (e) {} }
    if (st === VTP_CHO_DUYET && Number(o.vtp_status) !== VTP_CHO_DUYET) vtpBaoChoDuyet(o.id, ma, ten, ghiChu).catch(() => {});
    // Bưu tá tạo "Yêu cầu giao 1 phần" (VD 3/12/2026: "Tồn - Giao không thành công: Yêu cầu giao 1 phần(Thu hộ: 30,000; …)")
    if (tt === 'Đang ship' && /giao\s*(1|một)\s*ph[aầ]n/i.test(`${ten} ${ghiChu}`)) {
      const g = await db("UPDATE oms_orders SET vtp_gmp='cho', vtp_gmp_at=? WHERE id=? AND IFNULL(vtp_gmp,'')=''", [utcStr(), o.id]);
      if (g.affectedRows) vtpBaoGmp(o.id, ma, ghiChu || ten).catch(() => {});
    }
    return tt === 'Đang ship' ? 'cập nhật chữ VC' : tt;
  }
  app.post('/oms/vtp/webhook', jsonParser, async (req, res) => {
    const b = req.body || {};
    const d = b.DATA || b.data || {};
    let kq = '';
    try {
      if (!getPool()) return res.status(503).json({ error: 'DB chưa cấu hình' });
      await ensureTables(getPool());
      const secret = await vtpSecret();
      const tok = String(b.TOKEN || b.token || req.query.key || '');
      if (!tok || tok.length !== secret.length || !crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(secret))) {
        kq = 'sai TOKEN';
        return res.status(401).json({ error: 'Sai token' });
      }
      res.json({ status: 200, error: false, message: 'OK' }); // trả ngay (< 1 giây), xử lý tiếp bên dưới
      kq = await vtpApply(d);
    } catch (e) {
      kq = 'lỗi: ' + e.message;
      console.error('[OMS] Webhook VTP lỗi:', e.message);
      if (!res.headersSent) res.status(500).json({ error: 'Lỗi' });
    } finally {
      // Ghi bản tin gần nhất (không ghi TOKEN) để admin xem ở tab Cấu hình
      try {
        const v = JSON.stringify({ at: utcStr(), kq, data: d }).slice(0, 4000);
        await db(`INSERT INTO oms_config (config_key, config_value) VALUES ('vtp_webhook_last', ?) ON DUPLICATE KEY UPDATE config_value=?`, [v, v]);
      } catch (e) {}
    }
  });
  // Admin: địa chỉ + mã bí mật để dán vào trang ViettelPost, kèm bản tin gần nhất
  app.get('/oms/api/vtp-webhook', requireRole('admin'), wrap(async (req, res) => {
    const host = req.get('x-forwarded-host') || req.get('host');
    const [last] = await db("SELECT config_value FROM oms_config WHERE config_key='vtp_webhook_last'");
    let lastV = null; try { lastV = JSON.parse(last?.config_value || 'null'); } catch (e) {}
    res.json({ url: `https://${host}/oms/vtp/webhook`, token: await vtpSecret(), last: lastV });
  }));

  // ===================== ĐỒNG BỘ TRẠNG THÁI VẬN CHUYỂN =====================
  // Hãng đã lấy hàng chưa. GHTK (status_id): -1 huỷ, 1 chưa tiếp nhận, 2 đã tiếp nhận, 7 không lấy được, 8 hoãn lấy,
  // 12 đang lấy hàng, 127 / 128 shipper báo không lấy được / delay lấy → chưa lấy; còn lại (3 đã lấy hàng, 4, 5, 123…) = đã lấy.
  // VTP: < 200 là trước khi nhập bưu cục gốc, trừ 105 "Bưu tá đã nhận hàng"; 201 = huỷ nhập phiếu gửi.
  // Bảng mã theo tài liệu GHTK / VTP, chưa đối chiếu hết với đơn thật (7/12/2026).
  const GHTK_CHUA_LAY = new Set([-1, 1, 2, 7, 8, 12, 127, 128]);
  const ghtkDaLay = st => Number.isFinite(Number(st)) && !GHTK_CHUA_LAY.has(Number(st));
  const vtpDaLay = st => st === 105 || (st >= 200 && st !== 201);
  async function syncShippingStatus() {
    console.log('[OMS] Bắt đầu đồng bộ trạng thái vận chuyển...');
    try {
      // Lấy đơn đang ship
      const orders = await db("SELECT id, don_vi_vc, ma_van_don FROM oms_orders WHERE trang_thai='Đang ship' AND ma_van_don != ''");

      // GHTK
      const cfgGhtk = await db("SELECT config_value FROM oms_config WHERE config_key='ghtk_token'");
      const ghtkToken = cfgGhtk[0]?.config_value || process.env.GHTK_TOKEN || '';

      for (const o of orders.filter(o => o.don_vi_vc === 'GHTK')) {
        try {
          const resp = await fetch(`https://services.giaohangtietkiem.vn/services/shipment/v2/${o.ma_van_don}`, {
            headers: { 'Token': ghtkToken }
          });
          const data = await resp.json();
          if (data.success && data.order) {
            const st = data.order.status;
            const statusText = data.order.status_text || String(st);
            let newTrangThai = 'Đang ship'; // giữ nguyên mặc định
            if (st === 5 || st === 6) newTrangThai = 'Ship thành công';
            else if (st === 13 || st === 21) newTrangThai = 'Hoàn thành công';
            // Luôn cập nhật trang_thai_vc cho mọi trạng thái
            await db('UPDATE oms_orders SET trang_thai=?, trang_thai_vc=?, da_lay_hang=? WHERE id=?',
              [newTrangThai, statusText, ghtkDaLay(st) ? 1 : 0, o.id]);
            if (newTrangThai !== 'Đang ship') logOrder(o.id, 'Đồng bộ VC', 'Đổi trạng thái', `Đang ship → ${newTrangThai} (${statusText})`);
            if (newTrangThai === 'Ship thành công') {
              try { await pushToMisa(o.id); } catch(e) {}
            }
          }
        } catch(e) { console.error('[OMS] GHTK sync error:', o.id, e.message); }
      }

      // Viettel Post
      const cfgVtp = await db("SELECT config_value FROM oms_config WHERE config_key='vtp_token'");
      const vtpToken = cfgVtp[0]?.config_value || process.env.VTP_TOKEN || '';

      // TẮT 2/12/2026: đoạn này gọi UpdateOrder TYPE 4 = lệnh HUỶ ĐƠN của ViettelPost (không phải tra trạng thái)
      // → mỗi 30 phút sẽ huỷ mọi đơn VTP đang ship chưa lấy hàng. Chưa có đơn VTP thật nào trên OMS nên chưa gây hại.
      // Trạng thái VTP cần lấy qua webhook ViettelPost đẩy về (chưa làm).
      for (const o of orders.filter(o => o.don_vi_vc === 'VTP' && false)) {
        try {
          const resp = await fetch(`https://partner.viettelpost.vn/v2/order/UpdateOrder`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Token': vtpToken },
            body: JSON.stringify({ ORDER_NUMBER: o.ma_van_don, TYPE: 4 })
          });
          const data = await resp.json();
          if (data.status === 200 && data.data) {
            const st = data.data.ORDER_STATUS;
            const statusText = data.data.ORDER_STATUSTEXT || String(st);
            let newTrangThai = 'Đang ship';
            if (st === 501 || st === 503) newTrangThai = 'Ship thành công';
            else if (st === 504 || st === 505) newTrangThai = 'Hoàn thành công';
            await db('UPDATE oms_orders SET trang_thai=?, trang_thai_vc=? WHERE id=?',
              [newTrangThai, statusText, o.id]);
            if (newTrangThai !== 'Đang ship') logOrder(o.id, 'Đồng bộ VC', 'Đổi trạng thái', `Đang ship → ${newTrangThai} (${statusText})`);
            if (newTrangThai === 'Ship thành công') {
              try { await pushToMisa(o.id); } catch(e) {}
            }
          }
        } catch(e) { console.error('[OMS] VTP sync error:', o.id, e.message); }
      }

      console.log('[OMS] Đồng bộ xong:', orders.length, 'đơn');
    } catch(e) { console.error('[OMS] Sync error:', e.message); }
  }

  // Cronjob mỗi 30 phút đồng bộ trạng thái vận chuyển
  function scheduleCronjob() {
    // Chạy lần đầu sau 2 phút khởi động
    setTimeout(() => syncShippingStatus(), 2 * 60 * 1000);
    // Sau đó mỗi 30 phút
    setInterval(() => syncShippingStatus(), 30 * 60 * 1000);
    console.log('[OMS] Cronjob đồng bộ vận chuyển: mỗi 30 phút');
  }

  // API thủ công đồng bộ (admin)
  app.post('/oms/api/sync-shipping', requireRole('admin'), wrap(async (req, res) => {
    await syncShippingStatus();
    res.json({ ok: true, message: 'Đã đồng bộ xong' });
  }));

  // ===================== TÍCH HỢP MISA =====================
  // Mỗi chi nhánh xuất bằng tài khoản MISA (MST) riêng ở oms_branches; chi nhánh chưa cài thì không xuất.
  // Biến môi trường MISA_* chỉ là dự phòng cho HKD TD (chi nhánh 1).
  // ===================== HOÁ ĐƠN ĐIỆN TỬ MISA (misa-invoice.js, docs/misa-meinvoice-api.md) =====================
  // ClientID / ClientSecret của ứng dụng: oms_config misa_client_id / misa_client_secret (hoặc .env MISA_CLIENT_ID / MISA_CLIENT_SECRET).
  // Mỗi chi nhánh = 1 hộ kinh doanh: MST + tài khoản meInvoice + ký hiệu. Phát hành LẦN LƯỢT (MISA yêu cầu tuần tự theo
  // ký hiệu, nghỉ ~3 giây), giành đơn bằng UPDATE da_xuat_hd 0 → 2 nên nhiều tiến trình không phát hành trùng; gửi lại
  // cùng RefID nên MISA chặn trùng (DuplicateInvoiceRefID → tra trạng thái theo RefID).
  async function misaApp() {
    const rows = await db("SELECT config_key, config_value FROM oms_config WHERE config_key IN ('misa_client_id','misa_client_secret')");
    const c = Object.fromEntries(rows.map(r => [r.config_key, r.config_value]));
    return misaClient({ clientId: c.misa_client_id || process.env.MISA_CLIENT_ID, clientSecret: c.misa_client_secret || process.env.MISA_CLIENT_SECRET });
  }
  const misaReady = br => !!(br && br.ma_so_thue && br.misa_username && br.misa_password && br.misa_inv_series);
  // Token lưu theo chi nhánh (hạn 14 ngày → dùng tối đa 13 ngày), lỗi token thì lấy mới 1 lần rồi gọi lại
  async function misaWithToken(br, client, fn) {
    const fresh = async () => {
      const tok = await client.token({ taxcode: br.ma_so_thue, username: br.misa_username, password: br.misa_password });
      await db('UPDATE oms_branches SET misa_token=?, misa_token_at=? WHERE id=?', [tok, utcStr(), br.id]);
      br.misa_token = tok; return tok;
    };
    const age = br.misa_token_at ? Date.now() - new Date(br.misa_token_at).getTime() : Infinity;
    let tok = br.misa_token && age < 13 * 86400000 ? br.misa_token : await fresh();
    try { return await fn(tok); }
    catch (e) { if (!isTokenError(e.code)) throw e; tok = await fresh(); return fn(tok); }
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  let misaChain = Promise.resolve();

  // Phát hành 1 đơn (đã giành da_xuat_hd = 2). Trả { ok, so_hd } hoặc { ok:false, error }
  async function misaPublishOne(id, user) {
    const [o] = await db('SELECT * FROM oms_orders WHERE id=?', [id]);
    const done = async (sets, vals) => db(`UPDATE oms_orders SET ${sets} WHERE id=?`, [...vals, id]);
    const fail = async msg => {
      await done('da_xuat_hd=0, misa_loi=?', [String(msg).slice(0, 500)]);
      await logOrder(id, user, 'Xuất HĐ lỗi', msg);
      return { id, ok: false, error: msg };
    };
    if (!o) return { id, ok: false, error: 'Không có đơn' };
    const [br] = await db('SELECT * FROM oms_branches WHERE id=?', [Number(o.chi_nhanh_id) || 1]);
    if (!misaReady(br)) return fail(`Chi nhánh ${br?.ten || ''} chưa cài đủ MISA (MST, tài khoản, mật khẩu, ký hiệu)`);
    let client;
    try { client = await misaApp(); } catch (e) { return fail(e.message); }
    // RefID sinh 1 lần cho đơn: gửi lại vẫn cùng RefID
    if (!o.misa_ref_id) {
      const ref = crypto.randomUUID();
      await db("UPDATE oms_orders SET misa_ref_id=? WHERE id=? AND misa_ref_id=''", [ref, id]);
      const [r] = await db('SELECT misa_ref_id FROM oms_orders WHERE id=?', [id]);
      o.misa_ref_id = r.misa_ref_id;
    }
    const info = seriesInfo(br.misa_inv_series, br.misa_ky_so);
    const inv = buildInvoice(o, { series: br.misa_inv_series, vat: br.misa_vat, summary: !!br.misa_summary });
    const saveOk = async (tran, soHd) => {
      await done('da_xuat_hd=1, misa_invoice_id=?, so_hd=?, hd_series=?, hd_at=?, misa_loi=?',
        [String(tran || '').slice(0, 100), String(soHd || '').slice(0, 30), br.misa_inv_series, utcStr(), '']);
      await logOrder(id, user, 'Xuất HĐ', `${br.misa_inv_series} số ${soHd || '?'} · mã tra cứu ${tran || '?'} · ${br.ten}`);
      return { id, ok: true, so_hd: soHd || '', tran };
    };
    // Tra trạng thái theo RefID (khi MISA báo trùng RefID / mất phản hồi)
    const byRef = async () => {
      const st = await misaWithToken(br, client, t => client.status(t, [o.misa_ref_id], { byRef: true, withCode: info.coMa, mayTinhTien: info.mayTinhTien }));
      const s0 = st.find(x => x?.TransactionID) || st[0];
      return s0 && s0.TransactionID ? s0 : null;
    };
    for (let lan = 1; lan <= 3; lan++) {
      try {
        const results = await misaWithToken(br, client, t => client.publish(t, info.signType, [inv]));
        const r0 = results.find(x => (x.RefID || x.refID) === o.misa_ref_id) || results[0] || {};
        const code = r0.ErrorCode || r0.errorCode;
        if (!code) return saveOk(r0.TransactionID || r0.transactionID, r0.InvNo || r0.invNo || r0.InvoiceNumber);
        if (code === 'DuplicateInvoiceRefID') {
          const s0 = await byRef();
          if (s0) return saveOk(s0.TransactionID, s0.InvNo || s0.InvoiceNumber || '');
          return fail('MISA báo trùng RefID nhưng không tra được hoá đơn — kiểm tra trên meInvoice');
        }
        if (isRetryError(code) && lan < 3) { await sleep(3000 * lan); continue; }
        const goiY = code === 'CallSignServiceFail' ? ' — MISA không ký được bằng chữ ký số HSM: kiểm tra chữ ký số HSM của hộ trên meInvoice (USB token không dùng được khi máy chủ tự xuất), hoặc chọn "Không ký số" ở Cấu hình chi nhánh nếu là HĐ máy tính tiền' : '';
        return fail(`${code}: ${r0.DescriptionErrorCode || r0.descriptionErrorCode || ''}${goiY}`);
      } catch (e) {
        if (isRetryError(e.code) && lan < 3) { await sleep(3000 * lan); continue; }
        return fail(e.message);
      }
    }
    return fail('Thử 3 lần không được');
  }
  // Xếp hàng phát hành (tuần tự trong tiến trình). manual = admin / kho bấm, bỏ qua cờ "tự xuất".
  function misaQueue(ids, { manual = false, user = 'Hệ thống' } = {}) {
    const job = misaChain.then(async () => {
      const out = [];
      for (const id of ids) {
        const [o] = await db('SELECT o.id, o.trang_thai, o.da_xuat_hd, b.misa_auto FROM oms_orders o LEFT JOIN oms_branches b ON b.id = o.chi_nhanh_id WHERE o.id=?', [id]);
        if (!o) { out.push({ id, ok: false, error: 'Không có đơn' }); continue; }
        if (Number(o.da_xuat_hd) === 1) { out.push({ id, ok: false, error: 'Đơn đã có hoá đơn' }); continue; }
        if (o.trang_thai !== 'Ship thành công') { out.push({ id, ok: false, error: 'Chỉ xuất HĐ cho đơn Ship thành công' }); continue; }
        if (!manual && !Number(o.misa_auto)) continue;
        // Giành đơn: 0 → 2 (tiến trình khác đang làm thì bỏ qua)
        const r = await db('UPDATE oms_orders SET da_xuat_hd=2, hd_at=? WHERE id=? AND da_xuat_hd=0', [utcStr(), id]);
        if (!r.affectedRows) { out.push({ id, ok: false, error: 'Đơn đang được phát hành' }); continue; }
        out.push(await misaPublishOne(id, user));
        await sleep(3000); // MISA: nghỉ giữa các lần phát hành cùng ký hiệu
      }
      return out;
    });
    misaChain = job.catch(() => {});
    return job;
  }
  // Gọi khi đơn chuyển Ship thành công: chỉ xuất nếu chi nhánh bật "tự xuất HĐ". Chi nhánh có misa_delay_phut > 0 thì
  // hẹn giờ (misa_cho_at, lưu DB nên tiến trình chết / deploy vẫn xuất), misaDueTick xuất khi tới giờ; 0 = xuất ngay.
  async function pushToMisa(orderId) {
    const id = Number(orderId);
    const [o] = await db(`SELECT o.da_xuat_hd, o.misa_cho_at, o.vtp_gmp, b.misa_auto, b.misa_delay_phut FROM oms_orders o
      LEFT JOIN oms_branches b ON b.id = o.chi_nhanh_id WHERE o.id=?`, [id]);
    if (!o || !Number(o.misa_auto) || Number(o.da_xuat_hd) !== 0) return;
    // Giao 1 phần: khách chỉ trả một phần, hàng hoàn về → không tự xuất HĐ đủ tiền (xuất tay nếu cần)
    if (['tao', 'dong_y'].includes(o.vtp_gmp)) { await logOrder(id, 'Hệ thống', 'Không tự xuất HĐ', 'Đơn giao 1 phần ViettelPost: xuất HĐ tay nếu cần'); return; }
    const phut = Math.max(0, Number(o.misa_delay_phut) || 0);
    if (!phut) { misaQueue([id]).catch(e => console.error('[OMS] Xuất HĐ MISA lỗi:', e.message)); return; }
    if (o.misa_cho_at) return; // đã hẹn
    const at = utcStr(Date.now() + phut * 60000);
    const r = await db('UPDATE oms_orders SET misa_cho_at=? WHERE id=? AND da_xuat_hd=0 AND misa_cho_at IS NULL', [at, id]);
    if (r.affectedRows) await logOrder(id, 'Hệ thống', 'Hẹn xuất HĐ', `Tự xuất HĐ sau ${phut} phút (Ship thành công)`);
  }
  // Tới giờ hẹn → giành đơn (xoá misa_cho_at có điều kiện, nhiều tiến trình không xuất trùng) rồi xếp hàng phát hành.
  // Đơn đã rời Ship thành công / đã có HĐ / chi nhánh tắt tự xuất thì misaQueue bỏ qua.
  async function misaDueTick() {
    if (!getPool()) return;
    await ensureTables(getPool());
    const now = utcStr();
    const due = await db('SELECT id FROM oms_orders WHERE misa_cho_at IS NOT NULL AND misa_cho_at <= ? LIMIT 100', [now]);
    const ids = [];
    for (const o of due) {
      const r = await db('UPDATE oms_orders SET misa_cho_at=NULL WHERE id=? AND misa_cho_at IS NOT NULL AND misa_cho_at <= ?', [o.id, now]);
      if (r.affectedRows) ids.push(o.id);
    }
    if (ids.length) misaQueue(ids).catch(e => console.error('[OMS] Xuất HĐ MISA lỗi:', e.message));
    // Quét bù (mỗi 5 phút): đơn Ship thành công chưa có HĐ, chưa hẹn, chưa lỗi của chi nhánh bật tự xuất. pushToMisa chỉ chạy
    // lúc đơn chuyển sang Ship thành công, nên đơn giao trước khi bật tự xuất (vd HKD Thắng 4–5/12/2026) không bao giờ được xuất.
    // Chỉ đơn về từ misa_auto_tu (NULL = 30 ngày gần nhất). Đơn lỗi (misa_loi) không tự thử lại: bấm "Xuất HĐ lại" ở tab Kho.
    if (Date.now() - misaSweepAt < 5 * 60000) return;
    misaSweepAt = Date.now();
    const tu30 = utcStr(Date.now() - 30 * 86400000);
    const bu = await db(`SELECT o.id FROM oms_orders o JOIN oms_branches b ON b.id = o.chi_nhanh_id
      WHERE b.misa_auto=1 AND o.trang_thai='Ship thành công' AND o.da_xuat_hd=0 AND o.misa_cho_at IS NULL
        AND (o.misa_loi IS NULL OR o.misa_loi='') AND o.ngay_ve >= COALESCE(b.misa_auto_tu, ?)
        AND IFNULL(o.vtp_gmp,'') NOT IN ('tao','dong_y')
      ORDER BY o.id LIMIT 50`, [tu30]);
    if (bu.length) {
      console.log('[OMS] Quét bù xuất HĐ:', bu.map(o => o.id).join(','));
      misaQueue(bu.map(o => o.id)).catch(e => console.error('[OMS] Xuất HĐ MISA lỗi:', e.message));
    }
  }
  let misaSweepAt = 0;
  setInterval(() => misaDueTick().catch(e => console.error('[OMS] Hẹn xuất HĐ lỗi:', e.message)), 30 * 1000);

  // ---- API ----
  app.get('/oms/api/misa/config', requireRole('admin'), wrap(async (req, res) => {
    const rows = await db("SELECT config_key, config_value FROM oms_config WHERE config_key IN ('misa_client_id','misa_client_secret')");
    const c = Object.fromEntries(rows.map(r => [r.config_key, r.config_value]));
    res.json({ client_id: c.misa_client_id || '', co_secret: !!(c.misa_client_secret || process.env.MISA_CLIENT_SECRET),
      env: !!process.env.MISA_CLIENT_ID });
  }));
  app.post('/oms/api/misa/config', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const set = async (k, v) => db('INSERT INTO oms_config (config_key, config_value) VALUES (?,?) ON DUPLICATE KEY UPDATE config_value=?', [k, v, v]);
    if (req.body?.client_id !== undefined) await set('misa_client_id', String(req.body.client_id).trim());
    if (req.body?.client_secret) await set('misa_client_secret', String(req.body.client_secret).trim()); // trống = giữ
    await db('UPDATE oms_branches SET misa_token=NULL, misa_token_at=NULL');
    res.json({ ok: true });
  }));
  // Kiểm tra kết nối 1 chi nhánh: lấy token + danh sách ký hiệu (có mã / không mã)
  app.post('/oms/api/misa/test', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const [br] = await db('SELECT * FROM oms_branches WHERE id=?', [Number(req.body?.cn) || 1]);
    if (!br) return res.status(404).json({ error: 'Không có chi nhánh' });
    if (!br.ma_so_thue || !br.misa_username || !br.misa_password) return res.status(400).json({ error: 'Nhập MST, tài khoản, mật khẩu meInvoice rồi bấm Lưu trước' });
    try {
      const client = await misaApp();
      br.misa_token = null; // kiểm tra = luôn lấy token mới
      const list = [];
      for (const withCode of [false, true]) {
        const t = await misaWithToken(br, client, tok => client.templates(tok, { withCode }));
        for (const x of t) if (!list.some(y => y.InvSeries === x.InvSeries)) list.push(x);
      }
      res.json({ ok: true, templates: list.map(x => ({ InvSeries: x.InvSeries, TemplateName: x.TemplateName, Inactive: !!x.Inactive,
        IsSendSummary: !!x.IsSendSummary, IsMoreVATRate: !!x.IsMoreVATRate })) });
    } catch (e) { res.status(400).json({ error: e.message, code: e.code }); }
  }));
  // Xuất HĐ bằng tay (admin / kho): đơn Ship thành công chưa có HĐ, trong quyền xem chi nhánh
  app.post('/oms/api/misa/publish', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const ids = (req.body?.ids || []).map(Number).filter(Boolean).slice(0, 30);
    if (!ids.length) return res.status(400).json({ error: 'Chưa chọn đơn' });
    const lk = lockSql(req);
    const rows = await db(`SELECT id FROM oms_orders WHERE id IN (${ids.map(() => '?').join(',')})${lk.sql}`, [...ids, ...lk.params]);
    const allowed = new Set(rows.map(r => r.id));
    const out = await misaQueue(ids.filter(i => allowed.has(i)), { manual: true, user: req.session.omsUser });
    for (const i of ids) if (!allowed.has(i)) out.push({ id: i, ok: false, error: 'Đơn thuộc chi nhánh khác' });
    res.json({ ok: true, results: out });
  }));

  // ===================== PHÂN CÔNG SALE (Admin) =====================
  // Phân đơn thủ công
  app.post('/oms/api/assign-sale', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const { ids, sale } = req.body;
    if (!ids?.length || !sale) return res.status(400).json({ error: 'Thiếu đơn hoặc tên sale' });
    await db(`UPDATE oms_orders SET sale_phu_trach=?, sale_nhan_at=?, sale_tac_nghiep_at=NULL WHERE id IN (${ids.map(()=>'?').join(',')})`, [sale, utcStr(), ...ids]);
    for (const i of ids) logOrder(i, req.session.omsUser, 'Chuyển sale', sale);
    res.json({ ok: true });
  }));

  // Phân đơn tự động chia đều cho tất cả Sale
  app.post('/oms/api/auto-assign', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const { ids } = req.body; // danh sách ID đơn cần phân
    // Mỗi chi nhánh chia cho sale của chi nhánh đó
    const sales = await db("SELECT ho_ten, chi_nhanh_id FROM oms_users WHERE role='sale' AND active=1 AND nhan_don=1 ORDER BY ho_ten");
    if (!sales.length) return res.status(400).json({ error: 'Chưa có Sale nào đang bật nhận đơn' });

    let orders;
    if (ids?.length) {
      orders = await db(`SELECT id, chi_nhanh_id FROM oms_orders WHERE id IN (${ids.map(()=>'?').join(',')}) ORDER BY id`, ids);
    } else {
      // Nếu không truyền IDs → phân tất cả đơn mới chưa phân
      orders = await db("SELECT id, chi_nhanh_id FROM oms_orders WHERE trang_thai='Đơn mới' AND (sale_phu_trach='' OR sale_phu_trach IS NULL) ORDER BY id");
    }
    if (!orders.length) return res.json({ ok: true, message: 'Không có đơn nào cần phân' });

    // Chia đều round-robin trong từng chi nhánh
    const byCn = {};
    for (const s of sales) (byCn[Number(s.chi_nhanh_id) || 1] ||= []).push(s.ho_ten);
    const turn = {};
    let assigned = 0, skipped = 0;
    const used = new Set();
    for (const o of orders) {
      const cn = Number(o.chi_nhanh_id) || 1;
      const names = byCn[cn];
      if (!names?.length) { skipped++; continue; }
      const saleName = names[(turn[cn] = (turn[cn] ?? -1) + 1) % names.length];
      await db('UPDATE oms_orders SET sale_phu_trach=?, sale_nhan_at=?, sale_tac_nghiep_at=NULL WHERE id=?', [saleName, utcStr(), o.id]);
      logOrder(o.id, req.session.omsUser, 'Chia sale', saleName);
      used.add(saleName);
      assigned++;
    }

    res.json({ ok: true, message: `Đã phân ${assigned} đơn cho ${used.size} Sale` + (skipped ? ` (${skipped} đơn chưa phân: chi nhánh chưa có Sale đang nhận đơn)` : ''), assigned, sales: [...used] });
  }));

  // ===================== QUẢN LÝ KHO (Admin) =====================
  app.get('/oms/api/warehouses', omsAuth, wrap(async (req, res) => {
    // Sale / kho: kho của các chi nhánh được xem + kho dùng chung (chi_nhanh_id 0)
    const allow = viewCns(req.session.omsUser);
    const rows = allow
      ? await db(`SELECT * FROM oms_warehouses WHERE active=1 AND chi_nhanh_id IN (0, ${allow.map(() => '?').join(',')}) ORDER BY ten_kho`, allow)
      : await db('SELECT * FROM oms_warehouses WHERE active=1 ORDER BY ten_kho');
    // Không trả mật khẩu / token cho người không phải admin (trang chỉ cần biết đã cấu hình hay chưa)
    if (req.session.omsUser?.role !== 'admin') rows.forEach(w => { w.ghtk_token = w.ghtk_token ? '***' : ''; w.vtp_password = ''; w.vtp_token = w.vtp_token ? '***' : ''; });
    res.json(rows);
  }));

  app.get('/oms/api/warehouses/all', requireRole('admin'), wrap(async (req, res) => {
    const rows = await db('SELECT * FROM oms_warehouses ORDER BY ten_kho');
    res.json(rows);
  }));

  app.post('/oms/api/warehouses', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const d = req.body;
    if (!d.ten_kho) return res.status(400).json({ error: 'Thiếu tên kho' });
    const result = await db(`INSERT INTO oms_warehouses
      (ten_kho, dia_chi, tinh, quan, sdt,
       ghtk_token, ghtk_pick_name, ghtk_pick_address, ghtk_pick_province, ghtk_pick_district, ghtk_pick_tel,
       vtp_username, vtp_password, vtp_sender_name, vtp_sender_address, vtp_sender_phone, chi_nhanh_id, vtp_service)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [d.ten_kho, d.dia_chi||'', d.tinh||'', d.quan||'', d.sdt||'',
       d.ghtk_token||'', d.ghtk_pick_name||'', d.ghtk_pick_address||'', d.ghtk_pick_province||'', d.ghtk_pick_district||'', d.ghtk_pick_tel||'',
       d.vtp_username||'', d.vtp_password||'', d.vtp_sender_name||'', d.vtp_sender_address||'', d.vtp_sender_phone||'',
       Number(d.chi_nhanh_id) || 0, vtpCode(d.vtp_service)]);
    res.json({ ok: true, id: result.insertId });
  }));

  app.put('/oms/api/warehouses/:id', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const d = req.body;
    const fields = ['ten_kho','dia_chi','tinh','quan','sdt','active',
      'ghtk_token','ghtk_pick_name','ghtk_pick_address','ghtk_pick_province','ghtk_pick_district','ghtk_pick_tel',
      'vtp_username','vtp_password','vtp_token','vtp_sender_name','vtp_sender_address','vtp_sender_phone','chi_nhanh_id','vtp_service'];
    if (d.vtp_service !== undefined) d.vtp_service = vtpCode(d.vtp_service);
    // Đổi tài khoản VTP của kho → bỏ token cũ để lần đăng sau đăng nhập lại
    if ((d.vtp_username !== undefined || d.vtp_password !== undefined) && d.vtp_token === undefined) {
      const [old] = await db('SELECT vtp_username, vtp_password FROM oms_warehouses WHERE id=?', [req.params.id]);
      if (old && ((d.vtp_username !== undefined && d.vtp_username !== old.vtp_username) || (d.vtp_password !== undefined && d.vtp_password !== old.vtp_password))) d.vtp_token = '';
    }
    const sets = []; const vals = [];
    for (const f of fields) { if (d[f] !== undefined) { sets.push(`${f}=?`); vals.push(d[f]); } }
    if (!sets.length) return res.status(400).json({ error: 'Không có gì' });
    vals.push(req.params.id);
    await db(`UPDATE oms_warehouses SET ${sets.join(',')} WHERE id=?`, vals);
    res.json({ ok: true });
  }));

  app.delete('/oms/api/warehouses/:id', requireRole('admin'), wrap(async (req, res) => {
    await db('DELETE FROM oms_warehouses WHERE id=?', [req.params.id]);
    res.json({ ok: true });
  }));

  // ===================== KHO: QUÉT MÃ / ĐỐI SOÁT / HÀNG HOÀN =====================
  // Cài đặt tác nghiệp (mọi tài khoản đọc; admin sửa qua /oms/api/config)
  app.get('/oms/api/ops-config', omsAuth, wrap(async (req, res) => {
    res.json({ han_gui_gio: await cfgNum('han_gui_gio', 24), thu_hoi_phut: await cfgNum('thu_hoi_phut', 0) });
  }));

  // Quét mã khi đóng gói: mã vận đơn / mã đơn hàng / #id → đánh dấu đã đóng gói
  // Tồn kho: tem thùng QR + kiểm kê bằng điện thoại (oms-kho-hang.js, trang /oms-kho-hang.html)
  const khoHang = mountKhoHang(app, { db, getPool, requireRole, jsonParser, wrap, viewCns, ensureBase: () => ensureTables(getPool()) });
  // Tự trừ tồn theo đơn gửi đi trên OMS + trên Sandbox (oms-ton-tu-dong.js, tab "Tự trừ tồn" trang /oms-kho-hang.html)
  mountTonTuDong(app, { db, getPool, requireRole, jsonParser, wrap, khoHang, normPhone });
  // Kế toán: sổ quỹ tiền mặt + tiền gửi theo giao diện MISA HKD (oms-ke-toan.js, trang /oms-ke-toan.html, chỉ admin)
  mountKeToan(app, { db, getPool, requireRole, jsonParser, wrap, ensureBase: () => ensureTables(getPool()), misa: { app: misaApp, withToken: misaWithToken } });
  // Zalo Mini App: khách xem SP + đặt hàng về OMS, gửi khuyến mại qua Zalo OA (oms-zalo.js, trang /oms-zalo.html)
  mountZalo(app, { db, getPool, requireRole, jsonParser, wrap, ensureBase: () => ensureTables(getPool()), pickSale, logOrder,
    normPhone, parseAddress, utcStr, push: (...a) => app._omsPush?.(...a) });

  // Công Việc: giao việc / gửi duyệt / nhắc hạn / báo cáo hằng ngày (oms-cong-viec.js, trang /cong-viec.html). Mọi tài khoản:
  // tài khoản OMS (sale, kho…) và dashboard (admin, marketing tự thành tài khoản OMS; PTSP không có ở OMS thì dùng tài khoản dashboard).
  mountCongViec(app, { db, getPool, jsonParser, jsonAnh: express.json({ limit: '5mb' }), wrap, ensureBase: () => ensureTables(getPool()), getTeamLead,
    push: (...a) => app._omsPush?.(...a),
    meOf: async req => {
      try { await autoSetOmsUser(req); } catch (e) {}
      const o = req.session?.omsUser;
      if (o) return { username: o.username, ho_ten: o.ho_ten || o.username, role: o.role };
      const d = req.session?.user;
      if (d && !d.chiXem) return { username: d.user, ho_ten: d.salaryName || d.manager || d.user, role: d.role === 'admin' ? 'admin' : d.role === 'viewer' ? 'marketing' : (d.role || 'nhan_vien') };
      return null;
    } });

  // Quét nhận hàng hoàn (người dùng yêu cầu 5/12/2026): mã vận đơn / mã đơn hàng / #id → đã nhận hoàn + cộng tồn kho.
  // Đơn phải Đang ship hoặc Hoàn thành công, chưa nhận hoàn. SP lấy theo tên SP của đơn khớp bảng Sản phẩm (khopSp);
  // không khớp → trả can_chon_sp để người quét chọn rồi gửi lại product_id. Kho = kho của đơn; đơn không có kho
  // thì lấy kho duy nhất của chi nhánh đơn, nhiều kho → gửi kho_id.
  app.post('/oms/api/kho/quet-hoan', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const ma = String(req.body?.ma || '').trim();
    if (!ma) return res.status(400).json({ error: 'Chưa có mã' });
    const lk = lockSql(req);
    const idNum = /^#?\d{1,9}$/.test(ma) ? Number(ma.replace('#', '')) : 0;
    const [o] = await db(`SELECT * FROM oms_orders WHERE (ma_van_don=? OR ma_don_hang=? OR id=?)${lk.sql}
      ORDER BY (trang_thai IN ('Đang ship','Hoàn thành công')) DESC, id DESC LIMIT 1`, [ma, ma, idNum, ...lk.params]);
    if (!o) return res.status(404).json({ error: `Không thấy đơn có mã "${ma}" (hoặc đơn thuộc chi nhánh khác)` });
    const info = { id: o.id, ten_kh: o.ten_kh, san_pham: o.san_pham, so_luong: Number(o.so_luong) || 1, ma_van_don: o.ma_van_don, trang_thai: o.trang_thai };
    if (Number(o.da_nhan_hoan) === 1) return res.json({ ok: true, daNhan: true, ...info });
    if (!['Đang ship', 'Hoàn thành công'].includes(o.trang_thai))
      return res.status(400).json({ error: `Đơn #${o.id} đang "${o.trang_thai}", không phải đơn hoàn`, ...info });
    // Đơn còn Đang ship mà hãng chưa báo hoàn → hỏi lại trước khi nhận (7/12/2026: quét thử đơn đang giao
    // làm đơn thành Hoàn thành công + cộng tồn, OMS thôi theo dõi vận đơn)
    const vc = String(o.trang_thai_vc || '');
    const hangBaoHoan = /hoàn|trả hàng/i.test(vc) || ['505', '515', '504'].includes(String(o.vtp_status || ''));
    if (o.trang_thai === 'Đang ship' && !hangBaoHoan && !req.body.xac_nhan) {
      const chuaLay = Number(o.da_lay_hang) === 0;
      return res.status(409).json({ can_xac_nhan: true, chua_lay: chuaLay, trang_thai_vc: vc, don_vi_vc: o.don_vi_vc || '',
        error: chuaLay ? `Đơn #${o.id} mới đăng (${o.don_vi_vc || 'VC'}), hãng CHƯA LẤY HÀNG — không phải hàng hoàn.`
          : `Đơn #${o.id} đang giao (${o.don_vi_vc || 'VC'}${vc ? ': ' + vc : ''}), hãng chưa báo hoàn.`, ...info });
    }
    // Kho nhận
    let khoId = Number(req.body.kho_id) || Number(o.kho_id) || 0;
    if (!khoId) {
      const khos = await db('SELECT id FROM oms_warehouses WHERE active=1 AND chi_nhanh_id IN (0, ?)', [Number(o.chi_nhanh_id) || 1]);
      if (khos.length === 1) khoId = khos[0].id;
      else return res.status(400).json({ error: `Đơn #${o.id} chưa có kho — bấm ✏️ Sửa đơn để chọn kho rồi quét lại`, ...info });
    }
    // Sản phẩm
    const sps = await db('SELECT id, ma_sp, ten_sp FROM oms_products WHERE active=1 ORDER BY ten_sp');
    const pid = Number(req.body.product_id) || khopSp(o.san_pham, sps);
    if (!pid || !sps.some(p => p.id === pid))
      return res.status(409).json({ can_chon_sp: true, error: `Tên SP của đơn "${o.san_pham || ''}" chưa khớp sản phẩm nào — chọn sản phẩm để cộng tồn`,
        sps: sps.map(p => ({ id: p.id, ten: p.ten_sp })), ...info });
    const soLuong = Math.max(1, Math.round(Number(req.body.so_luong) || info.so_luong));
    const nguoiQuet = actorName(req.session.omsUser);
    const kq = await khoHang.nhapHoan({ order: o, kho_id: khoId, product_id: pid, so_luong: soLuong, nguoi: nguoiQuet.slice(0, 120),
      ly_do: String(req.body.ly_do || '').trim().slice(0, 255) });
    if (kq.daNhan) return res.json({ ok: true, daNhan: true, ...info });
    const sp = sps.find(p => p.id === pid), [kh] = await db('SELECT ten_kho FROM oms_warehouses WHERE id=?', [khoId]);
    await logOrder(o.id, req.session.omsUser, 'Nhận hàng hoàn', `Quét mã ${ma}` + (o.trang_thai === 'Đang ship' ? ' · Đang ship → Hoàn thành công' : '')
      + ` · +${soLuong} ${sp?.ten_sp || ''} vào ${kh?.ten_kho || 'kho ' + khoId} (tồn ${kq.truoc} → ${kq.sau})`);
    res.json({ ok: true, moi: true, ...info, so_luong: soLuong, ten_sp: sp?.ten_sp, ten_kho: kh?.ten_kho, ton_truoc: kq.truoc, ton_sau: kq.sau });
  }));

  app.post('/oms/api/kho/quet', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const ma = String(req.body?.ma || '').trim();
    if (!ma) return res.status(400).json({ error: 'Chưa có mã' });
    const lk = lockSql(req);
    const idNum = /^#?\d{1,9}$/.test(ma) ? Number(ma.replace('#', '')) : 0;
    const [o] = await db(`SELECT * FROM oms_orders WHERE (ma_van_don=? OR ma_don_hang=? OR id=?)${lk.sql}
      AND trang_thai IN ('Đã chốt','Đang ship') ORDER BY id DESC LIMIT 1`, [ma, ma, idNum, ...lk.params]);
    if (!o) return res.status(404).json({ error: `Không thấy đơn chờ giao có mã "${ma}" (hoặc đơn thuộc chi nhánh khác)` });
    const moi = !o.da_dong_goi;
    if (moi) {
      await db('UPDATE oms_orders SET da_dong_goi=1 WHERE id=?', [o.id]);
      await logOrder(o.id, req.session.omsUser, 'Đóng gói', 'Quét mã ' + ma);
    }
    res.json({ ok: true, id: o.id, moi, ten_kh: o.ten_kh, san_pham: o.san_pham, so_luong: o.so_luong });
  }));

  // Đối soát COD: đơn đã giao / đã hoàn. bo=true = bỏ đối soát. phi_vc_dv / phi_hoan: sửa phí nếu gửi lên
  app.post('/oms/api/kho/doi-soat', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const ids = (req.body?.ids || []).map(Number).filter(Boolean);
    if (!ids.length) return res.status(400).json({ error: 'Chưa chọn đơn' });
    const bo = !!req.body.bo;
    const lk = lockSql(req);
    const rows = await db(`SELECT id, da_doi_soat FROM oms_orders WHERE id IN (${ids.map(() => '?').join(',')})${lk.sql}
      AND trang_thai IN ('Ship thành công','Hoàn thành công')`, [...ids, ...lk.params]);
    const phi = k => req.body[k] === undefined || req.body[k] === '' ? null : Math.max(0, Math.round(Number(req.body[k]) || 0));
    const phiVc = phi('phi_vc_dv'), phiHoan = phi('phi_hoan');
    let n = 0;
    for (const r of rows) {
      const sets = ['da_doi_soat=?', 'doi_soat_at=?']; const vals = [bo ? 0 : 1, bo ? null : utcStr()];
      if (bo) sets.push('cod_doi_soat=NULL', "doi_soat_ref=''");
      if (phiVc !== null) { sets.push('phi_vc_dv=?'); vals.push(phiVc); }
      if (phiHoan !== null) { sets.push('phi_hoan=?'); vals.push(phiHoan); }
      await db(`UPDATE oms_orders SET ${sets.join(',')} WHERE id=?`, [...vals, r.id]);
      await logOrder(r.id, req.session.omsUser, bo ? 'Bỏ đối soát' : 'Đối soát COD',
        [phiVc !== null && `phí VC ${phiVc}`, phiHoan !== null && `phí hoàn ${phiHoan}`].filter(Boolean).join(', '));
      n++;
    }
    res.json({ ok: true, n, boQua: ids.length - n });
  }));

  // Đối soát COD hàng loạt từ file bảng kê của hãng (oms-doi-soat.js; người dùng yêu cầu 19/12/2026, file VTP "Báo cáo chi tiết bảng kê").
  // Trình duyệt đọc xlsx / csv thành mảng dòng → gửi { rows, ten_file }. Không có ap_dung = xem trước (ghép theo mã vận đơn, phân loại).
  // ap_dung = [id đơn] → đối soát các đơn đó (máy chủ ghép + kiểm lại, chỉ đơn được phép): da_doi_soat, phí VC = tiền cước,
  // phí hoàn = cước dòng "CH<mã>", cod_doi_soat = thu hộ bảng kê; đơn còn Đang ship mà bảng kê đã phát thành công → Ship thành công trước.
  const jsonLon = express.json({ limit: '10mb' });
  app.post('/oms/api/kho/doi-soat-file', requireRole('admin', 'warehouse'), jsonLon, wrap(async (req, res) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 20000) : [];
    const tenFile = String(req.body?.ten_file || '').slice(0, 160);
    const bk = docBangKe(rows);
    if (bk.loi) return res.status(400).json({ error: bk.loi });
    const nhom = gopTheoMa(bk.ds);
    if (!nhom.length) return res.status(400).json({ error: 'File không có dòng vận đơn nào' });
    const lk = lockSql(req);
    const donTheoMa = new Map();
    const mas = nhom.map(g => g.ma);
    for (let i = 0; i < mas.length; i += 500) {
      const part = mas.slice(i, i + 500), q = part.map(() => '?').join(',');
      const ds = await db(`SELECT id, trang_thai, ma_van_don, ma_don_hang, don_vi_vc, ten_kh, sdt, san_pham, so_luong, tong_tien, phi_ship, dat_coc,
        da_doi_soat, phi_vc_dv, phi_hoan, chi_nhanh_id FROM oms_orders WHERE (ma_van_don IN (${q}) OR ma_don_hang IN (${q}))${lk.sql} ORDER BY id`,
        [...part, ...part, ...lk.params]);
      for (const o of ds) { for (const k of [o.ma_van_don, o.ma_don_hang]) if (k && part.includes(k)) donTheoMa.set(k, o); }
    }
    const kq = nhom.map(g => { const o = donTheoMa.get(g.ma) || null; return { g, o, p: phanLoai(g, o) }; });
    const apDung = Array.isArray(req.body?.ap_dung) ? new Set(req.body.ap_dung.map(Number).filter(Boolean)) : null;
    if (!apDung) {
      const tong = { dong: bk.ds.length, ma: nhom.length, cod: 0, cuoc: 0, thuVe: 0 };
      for (const { g } of kq) { tong.cod += g.cod; tong.cuoc += g.cuoc + g.phiHoan; tong.thuVe += g.thuVe; }
      return res.json({ ok: true, tong, cot: bk.cot, ds: kq.map(({ g, o, p }) => ({
        ma: g.ma, cod: g.cod, cuoc: g.cuoc, phi_hoan: g.phiHoan, thu_ve: g.thuVe, ngay_phat: g.ngayPhat, ten: g.ten, so_dong: g.soDong,
        id: o?.id || null, trang_thai: o?.trang_thai || '', ten_kh: o?.ten_kh || '', san_pham: o?.san_pham || '', so_luong: o?.so_luong || 0,
        ...p, cod_oms: p.codOms ?? null })) });
    }
    const results = [];
    for (const { g, o, p } of kq) {
      if (!o || !apDung.has(o.id)) continue;
      if (!p.duoc) { results.push({ id: o.id, ma: g.ma, ok: false, error: p.ly_do }); continue; }
      try {
        if (p.tt === 'dang_ship') {
          const r = await applyOrderUpdate(req, o.id, { trang_thai: 'Ship thành công' });
          if (!r.ok) { results.push({ id: o.id, ma: g.ma, ok: false, error: r.error }); continue; }
        }
        const sets = ['da_doi_soat=1', 'doi_soat_at=?', 'cod_doi_soat=?', 'doi_soat_ref=?'], vals = [utcStr(), g.cod, tenFile];
        if (g.coDongChinh) { sets.push('phi_vc_dv=?'); vals.push(Math.max(0, g.cuoc)); }
        if (g.coDongHoan) { sets.push('phi_hoan=?'); vals.push(Math.max(0, g.phiHoan)); }
        const r = await db(`UPDATE oms_orders SET ${sets.join(',')} WHERE id=? AND da_doi_soat=0`, [...vals, o.id]);
        if (!r.affectedRows) { results.push({ id: o.id, ma: g.ma, ok: false, error: 'Đơn đã đối soát' }); continue; }
        await logOrder(o.id, req.session.omsUser, 'Đối soát COD (file)', [tenFile && `file ${tenFile}`, `mã ${g.ma}`, `thu hộ ${g.cod}`,
          g.coDongChinh && `cước ${g.cuoc}`, g.coDongHoan && `phí hoàn ${g.phiHoan}`, p.tt === 'lech' && `LỆCH: ${p.ly_do}`].filter(Boolean).join(', '));
        results.push({ id: o.id, ma: g.ma, ok: true });
      } catch (e) { results.push({ id: o.id, ma: g.ma, ok: false, error: e.message }); }
    }
    res.json({ ok: true, n: results.filter(r => r.ok).length, loi: results.filter(r => !r.ok).length, results });
  }));

  // Đã nhận lại hàng hoàn (kiểm hàng) + lý do
  // Huỷ nhận hoàn (admin + kho — kho là người quét hoàn; người dùng yêu cầu 7/12/2026 sau khi quét thử đơn đang giao #3557): bỏ dấu đã nhận hoàn,
  // trả đơn về trạng thái trước khi quét (hoan_tu_tt; đơn quét trước khi có cột này thì đọc lịch sử "Đang ship → Hoàn thành công"),
  // trừ lại số đã cộng vào tồn (oms_ton_log loai 'hoan' − 'huy_hoan' của đơn). Không gọi hãng vận chuyển.
  app.post('/oms/api/kho/huy-nhan-hoan', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const id = Number(req.body?.id);
    const lk = lockSql(req);
    const [o] = await db(`SELECT id, trang_thai, da_nhan_hoan, da_doi_soat, hoan_tu_tt, don_vi_vc, vtp_status FROM oms_orders WHERE id=?${lk.sql}`, [id, ...lk.params]);
    if (!o) return res.status(404).json({ error: 'Không thấy đơn (hoặc đơn thuộc chi nhánh khác)' });
    if (Number(o.da_nhan_hoan) !== 1) return res.status(400).json({ error: `Đơn #${id} chưa nhận hoàn` });
    if (Number(o.da_doi_soat) === 1) return res.status(400).json({ error: `Đơn #${id} đã đối soát — bỏ đối soát trước` });
    let ve = o.hoan_tu_tt || '';
    if (!ve) {
      const [lg] = await db(`SELECT id FROM oms_order_logs WHERE order_id=? AND hanh_dong='Nhận hàng hoàn'
        AND chi_tiet LIKE '%Đang ship → Hoàn thành công%' ORDER BY id DESC LIMIT 1`, [id]);
      ve = lg ? 'Đang ship' : o.trang_thai;
    }
    // Về Đang ship: đã lấy hàng chưa — VTP theo mã webhook, giao thủ công = rồi, GHTK = chưa (đồng bộ 30 phút sửa lại)
    const lay = o.don_vi_vc === 'VTP' ? (vtpDaLay(Number(o.vtp_status)) ? 1 : 0) : ['Ship ngoài', 'Khách lấy'].includes(o.don_vi_vc) ? 1 : 0;
    const kq = await khoHang.huyNhapHoan({ order: o, ve_tt: ve, da_lay_hang: ve === 'Đang ship' ? lay : 1, nguoi: actorName(req.session.omsUser).slice(0, 120) });
    if (kq.khongDoi) return res.status(409).json({ error: 'Đơn vừa được thay đổi, tải lại rồi thử lại' });
    await logOrder(id, req.session.omsUser, 'Huỷ nhận hoàn',
      (ve !== o.trang_thai ? `${o.trang_thai} → ${ve}` : 'Giữ trạng thái ' + ve)
      + (kq.tru.length ? ' · trừ tồn ' + kq.tru.map(t => `−${t.so} ${t.ten_sp || 'SP ' + t.product_id} ở ${t.ten_kho || 'kho ' + t.kho_id} (${t.truoc} → ${t.sau})`).join(', ') : ' · không có số tồn cần trừ'));
    res.json({ ok: true, trang_thai: ve, tru: kq.tru });
  }));

  app.post('/oms/api/kho/nhan-hoan', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const id = Number(req.body?.id);
    const lk = lockSql(req);
    const [o] = await db(`SELECT id FROM oms_orders WHERE id=? AND trang_thai='Hoàn thành công'${lk.sql}`, [id, ...lk.params]);
    if (!o) return res.status(404).json({ error: 'Đơn không ở trạng thái Hoàn thành công (hoặc thuộc chi nhánh khác)' });
    const lyDo = String(req.body.ly_do || '').trim().slice(0, 255);
    const phiHoan = req.body.phi_hoan === undefined || req.body.phi_hoan === '' ? null : Math.max(0, Math.round(Number(req.body.phi_hoan) || 0));
    await db(`UPDATE oms_orders SET da_nhan_hoan=1, nhan_hoan_at=?, ly_do_hoan=?${phiHoan !== null ? ', phi_hoan=?' : ''} WHERE id=?`,
      phiHoan !== null ? [utcStr(), lyDo, phiHoan, id] : [utcStr(), lyDo, id]);
    await logOrder(id, req.session.omsUser, 'Nhận hàng hoàn', [lyDo, phiHoan !== null && `phí hoàn ${phiHoan}`].filter(Boolean).join(' · '));
    res.json({ ok: true });
  }));

  // ===================== GIAO HÀNG THỦ CÔNG (không qua GHTK / VTP) =====================
  // Như "Giao hàng thủ công" của Sandbox: don_vi_vc = 'Ship ngoài' (shipper riêng / xe nhà → Đang ship, kho tự báo
  // đã giao / hoàn) hoặc 'Khách lấy' (khách đến lấy → Ship thành công ngay). Không có mã vận đơn thì tự sinh TC<id>.
  // Đồng bộ VC (syncShippingStatus) chỉ hỏi GHTK / VTP nên không đụng các đơn này.
  const GIAO_TC = { ship_ngoai: 'Ship ngoài', khach_lay: 'Khách lấy' };
  const isThuCong = vc => Object.values(GIAO_TC).includes(vc);
  app.get('/oms/api/kho/nguoi-giao', requireRole('admin', 'warehouse', 'sale'), wrap(async (req, res) => {
    const rows = await db(`SELECT nguoi_giao, COUNT(*) AS n FROM oms_orders WHERE nguoi_giao<>''
      GROUP BY nguoi_giao ORDER BY n DESC LIMIT 30`);
    res.json(rows.map(r => r.nguoi_giao));
  }));
  app.post('/oms/api/kho/giao-thu-cong', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const d = req.body || {};
    const ids = (d.ids || []).map(Number).filter(Boolean);
    const vc = GIAO_TC[d.hinh_thuc];
    if (!ids.length) return res.status(400).json({ error: 'Chưa chọn đơn' });
    if (!vc) return res.status(400).json({ error: 'Chọn hình thức giao' });
    if (d.ma_van_don && ids.length > 1) return res.status(400).json({ error: 'Mã vận đơn tự nhập chỉ dùng khi giao 1 đơn' });
    const nguoiNhap = String(d.nguoi_giao || '').trim().slice(0, 120);
    const phi = Math.max(0, Math.round(Number(d.phi) || 0));
    const note = String(d.ghi_chu || '').trim().slice(0, 300);
    const lk = lockSql(req);
    const orders = await db(`SELECT id, ma_van_don, nguoi_giao FROM oms_orders WHERE id IN (${ids.map(() => '?').join(',')})${lk.sql}
      AND trang_thai='Đã chốt'`, [...ids, ...lk.params]);
    const results = [];
    for (const o of orders) {
      if (o.ma_van_don) { results.push({ id: o.id, ok: false, error: 'Đơn đã có mã vận đơn' }); continue; }
      const ma = String(d.ma_van_don || '').trim().slice(0, 100) || `TC${o.id}`;
      const nguoi = d.hinh_thuc === 'khach_lay' ? '' : (nguoiNhap || o.nguoi_giao || ''); // người giao chọn lúc chốt
      const xong = d.hinh_thuc === 'khach_lay';
      const now = utcStr();
      const r = await db(`UPDATE oms_orders SET don_vi_vc=?, ma_van_don=?, nguoi_giao=?, phi_vc_dv=?, dang_vc_at=?, da_lay_hang=1,
        trang_thai=?, trang_thai_vc=? WHERE id=? AND trang_thai='Đã chốt' AND ma_van_don=''`,
        [vc, ma, nguoi, phi, now, xong ? 'Ship thành công' : 'Đang ship', xong ? 'Khách đã nhận hàng' : 'Đang giao (thủ công)', o.id]);
      if (!r.affectedRows) { results.push({ id: o.id, ok: false, error: 'Đơn vừa được cập nhật ở nơi khác' }); continue; }
      await logOrder(o.id, req.session.omsUser, 'Giao thủ công', [vc, nguoi && `người giao: ${nguoi}`, phi && `phí ${phi}`, note].filter(Boolean).join(' · '));
      if (xong) { try { await pushToMisa(o.id); } catch (e) { console.error('[OMS] Misa push error:', e.message); } }
      results.push({ id: o.id, ok: true, label: ma });
    }
    for (const id of ids) if (!orders.some(o => o.id === id)) results.push({ id, ok: false, error: 'Đơn không ở trạng thái Đã chốt (hoặc thuộc chi nhánh khác)' });
    res.json({ ok: true, results });
  }));
  // Kết quả đơn giao thủ công: giao = Ship thành công, hoan = Hoàn thành công, huy = về Đã chốt (bỏ mã)
  app.post('/oms/api/kho/ket-qua-thu-cong', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const id = Number(req.body?.id), kq = req.body?.ket_qua;
    const lk = lockSql(req);
    const [o] = await db(`SELECT id, don_vi_vc, trang_thai FROM oms_orders WHERE id=?${lk.sql}`, [id, ...lk.params]);
    if (!o || !isThuCong(o.don_vi_vc)) return res.status(404).json({ error: 'Không phải đơn giao thủ công (hoặc thuộc chi nhánh khác)' });
    const MAP = {
      giao: ['Ship thành công', 'Đã giao (thủ công)', 'Đã giao'],
      hoan: ['Hoàn thành công', 'Hoàn (thủ công)', 'Hoàn hàng'],
    };
    if (kq === 'huy') {
      if (o.trang_thai !== 'Đang ship') return res.status(400).json({ error: 'Chỉ huỷ được đơn đang giao' });
      await db(`UPDATE oms_orders SET don_vi_vc='', ma_van_don='', nguoi_giao='', trang_thai='Đã chốt', trang_thai_vc='Huỷ giao thủ công',
        da_dong_goi=0, dang_vc_at=NULL WHERE id=?`, [id]);
      await logOrder(id, req.session.omsUser, 'Huỷ giao thủ công', o.don_vi_vc);
      return res.json({ ok: true });
    }
    const m = MAP[kq];
    if (!m) return res.status(400).json({ error: 'Kết quả không hợp lệ' });
    if (o.trang_thai !== 'Đang ship') return res.status(400).json({ error: 'Đơn không ở trạng thái Đang ship' });
    await db('UPDATE oms_orders SET trang_thai=?, trang_thai_vc=? WHERE id=?', [m[0], m[1], id]);
    await logOrder(id, req.session.omsUser, 'Đổi trạng thái', `Đang ship → ${m[0]} (${m[2]}, thủ công)`);
    if (kq === 'giao') { try { await pushToMisa(id); } catch (e) { console.error('[OMS] Misa push error:', e.message); } }
    res.json({ ok: true });
  }));

  // ===================== HUỶ ĐĂNG HÀNG LOẠT (như Sandbox "Hủy đăng đơn" / "Hủy đăng đơn (without API)") =====================
  // Body: { ids, bo_qua_api }. Chỉ đơn Đang ship có mã vận đơn, chưa đối soát.
  // Thường: GHTK gọi API huỷ GHTK, VTP gọi UpdateOrder TYPE 4 (= lệnh huỷ đơn của ViettelPost), giao thủ công thì huỷ giao.
  // bo_qua_api: không gọi hãng, chỉ đưa đơn về Đã chốt (đơn đã huỷ bên hãng rồi). Huỷ xong sinh mã đơn hàng mới để đăng lại không trùng.
  // ===== In nhãn chính thức của hãng (người dùng yêu cầu 16/12/2026) =====
  // GHTK: GET services/label/<mã VĐ>?original=portrait|landscape&page_size=A5|A6 (tài liệu api.ghtk.vn "API in nhãn đơn hàng",
  // đọc 16/12/2026) → PDF; lỗi → JSON {success:false, message}. Máy chủ chuyển tiếp PDF, trang gộp nhiều nhãn bằng pdf-lib.
  app.get('/oms/api/kho/nhan-ghtk/:id', requireRole('admin', 'warehouse'), wrap(async (req, res) => {
    const lk = lockSql(req);
    const [o] = await db(`SELECT id, kho_id, ma_van_don, don_vi_vc FROM oms_orders WHERE id=?${lk.sql}`, [Number(req.params.id), ...lk.params]);
    if (!o) return res.status(404).json({ error: 'Không có đơn hoặc đơn thuộc chi nhánh khác' });
    if (o.don_vi_vc !== 'GHTK' || !o.ma_van_don) return res.status(400).json({ error: `Đơn #${o.id} chưa đăng GHTK` });
    const wCfg = await getWarehouseConfig(o.kho_id);
    if (!wCfg.ghtk_token) return res.status(400).json({ error: `Đơn #${o.id}: thiếu GHTK Token của kho` });
    const size = req.query.size === 'A5' ? 'A5' : 'A6', huong = req.query.huong === 'landscape' ? 'landscape' : 'portrait';
    const r = await fetch(`https://services.giaohangtietkiem.vn/services/label/${encodeURIComponent(o.ma_van_don)}?original=${huong}&page_size=${size}`,
      { headers: { 'Token': wCfg.ghtk_token } });
    const buf = Buffer.from(await r.arrayBuffer());
    if (!r.ok || !/pdf/i.test(r.headers.get('content-type') || '') || buf.slice(0, 4).toString() !== '%PDF') {
      let msg = ''; try { msg = JSON.parse(buf.toString('utf8')).message || ''; } catch { msg = buf.toString('utf8').slice(0, 200); }
      return res.status(502).json({ error: `Đơn #${o.id} GHTK: ${msg || 'HTTP ' + r.status}` });
    }
    res.set('Content-Type', 'application/pdf').set('Cache-Control', 'no-store')
      .set('Content-Disposition', `inline; filename="GHTK-${o.ma_van_don}.pdf"`).send(buf);
  }));
  // ViettelPost: POST v2/order/printing-code {EXPIRY_TIME (ms), ORDER_ARRAY} → message = mã in, mở
  // digitalize.viettelpost.vn/DigitalizePrint/report.do?type=<khổ>&bill=<mã in>&showPostage=1.
  // CHƯA KIỂM CHỨNG: không tìm được tài liệu chính thức (16/12/2026), làm theo cách các tích hợp VTP thường dùng.
  // Lỗi → trả nguyên phản hồi VTP để xem. Gom theo tài khoản VTP của kho (mỗi kho 1 link).
  app.post('/oms/api/kho/nhan-vtp', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(n => n > 0))].slice(0, 200);
    if (!ids.length) return res.status(400).json({ error: 'Chưa chọn đơn' });
    const type = ['1', '2', '100'].includes(String(req.body?.type)) ? String(req.body.type) : '2';
    const lk = lockSql(req);
    const rows = await db(`SELECT id, kho_id, ma_van_don, don_vi_vc FROM oms_orders WHERE id IN (${ids.map(() => '?').join(',')})${lk.sql}`, [...ids, ...lk.params]);
    const errors = [], nhom = new Map();
    for (const id of ids) {
      const o = rows.find(x => Number(x.id) === id);
      if (!o) { errors.push({ id, error: 'Không có đơn hoặc đơn thuộc chi nhánh khác' }); continue; }
      if (o.don_vi_vc !== 'VTP' || !o.ma_van_don) { errors.push({ id, error: 'Chưa đăng ViettelPost' }); continue; }
      const k = Number(o.kho_id) || 0;
      if (!nhom.has(k)) nhom.set(k, []);
      nhom.get(k).push(o);
    }
    const links = [];
    for (const [khoId, ds] of nhom) {
      const acc = await vtpAccount(khoId);
      if (!acc.token) { ds.forEach(o => errors.push({ id: o.id, error: 'Chưa cấu hình tài khoản ViettelPost' })); continue; }
      const data = await vtpCall(acc, '/v2/order/printing-code', { EXPIRY_TIME: Date.now() + 3600e3, ORDER_ARRAY: ds.map(o => o.ma_van_don) });
      const ma = typeof data?.message === 'string' ? data.message : '';
      if (data?.error || Number(data?.status) !== 200 || !ma || /\s/.test(ma)) {
        ds.forEach(o => errors.push({ id: o.id, error: 'ViettelPost: ' + (data?.message || 'không lấy được mã in'), raw: data }));
        continue;
      }
      links.push({ ids: ds.map(o => o.id), tk: acc.ten,
        url: `https://digitalize.viettelpost.vn/DigitalizePrint/report.do?type=${type}&bill=${encodeURIComponent(ma)}&showPostage=1` });
    }
    res.json({ ok: links.length > 0, links, errors });
  }));
  app.post('/oms/api/kho/huy-dang', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(n => n > 0))];
    const boQua = !!req.body?.bo_qua_api;
    if (!ids.length) return res.status(400).json({ error: 'Chưa chọn đơn' });
    if (ids.length > 500) return res.status(400).json({ error: 'Tối đa 500 đơn mỗi lần' });
    const lk = lockSql(req);
    const rows = await db(`SELECT * FROM oms_orders WHERE id IN (${ids.map(() => '?').join(',')})${lk.sql}`, [...ids, ...lk.params]);
    const byId = new Map(rows.map(o => [Number(o.id), o]));
    const vtpAccs = new Map();
    const results = [];
    for (const id of ids) {
      const o = byId.get(id);
      if (!o) { results.push({ id, ok: false, error: 'Không có đơn hoặc đơn thuộc chi nhánh khác' }); continue; }
      if (!o.ma_van_don) { results.push({ id, ok: false, error: 'Đơn chưa đăng vận đơn' }); continue; }
      if (o.trang_thai !== 'Đang ship') { results.push({ id, ok: false, error: `Đơn đang "${o.trang_thai}", chỉ huỷ được đơn Đang ship` }); continue; }
      if (Number(o.da_doi_soat)) { results.push({ id, ok: false, error: 'Đơn đã đối soát' }); continue; }
      const vc = o.don_vi_vc || '';
      try {
        if (!boQua && vc === 'GHTK') {
          const wCfg = await getWarehouseConfig(o.kho_id);
          if (!wCfg.ghtk_token) { results.push({ id, ok: false, error: 'Thiếu GHTK Token của kho' }); continue; }
          const r = await fetch(`https://services.giaohangtietkiem.vn/services/shipment/cancel/${encodeURIComponent(o.ma_van_don)}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'Token': wCfg.ghtk_token } });
          const data = await r.json().catch(() => ({}));
          if (!data.success) { results.push({ id, ok: false, error: 'GHTK: ' + (data.message || 'từ chối huỷ') }); continue; }
        } else if (!boQua && vc === 'VTP') {
          const khoId = Number(o.kho_id) || 0;
          if (!vtpAccs.has(khoId)) vtpAccs.set(khoId, await vtpAccount(khoId));
          const acc = vtpAccs.get(khoId);
          if (!acc.token) { results.push({ id, ok: false, error: 'Chưa cấu hình Viettel Post' }); continue; }
          const data = await vtpCall(acc, '/v2/order/UpdateOrder', { TYPE: 4, ORDER_NUMBER: o.ma_van_don, NOTE: 'Huỷ đơn từ OMS' });
          if (data.error || Number(data.status) !== 200) { results.push({ id, ok: false, error: 'ViettelPost: ' + (data.message || 'từ chối huỷ') }); continue; }
        } else if (!boQua && !isThuCong(vc)) {
          results.push({ id, ok: false, error: `Không huỷ tự động được đơn vị "${vc}", dùng Huỷ đăng (bỏ qua API)` }); continue;
        }
        const tc = isThuCong(vc);
        const newMaDH = tc ? o.ma_don_hang : `OM${String(Math.floor(100000 + Math.random() * 900000))}`;
        const ttvc = boQua ? 'Huỷ đăng (bỏ qua API)' : tc ? 'Huỷ giao thủ công' : vc === 'GHTK' ? 'Đã huỷ GHTK' : 'Đã huỷ VTP';
        await db(`UPDATE oms_orders SET don_vi_vc='', ma_van_don='', ma_don_hang=?, nguoi_giao=IF(?, '', nguoi_giao), trang_thai='Đã chốt',
          trang_thai_vc=?, da_dong_goi=0, dang_vc_at=NULL WHERE id=? AND trang_thai='Đang ship'`, [newMaDH, tc ? 1 : 0, ttvc, id]);
        await logOrder(id, req.session.omsUser, 'Huỷ vận đơn', `${vc} ${o.ma_van_don}${boQua ? ' (bỏ qua API, không gọi hãng)' : ''}`);
        results.push({ id, ok: true });
      } catch (e) { results.push({ id, ok: false, error: e.message }); }
    }
    res.json({ results });
  }));

  // ===================== VIETTELPOST: DUYỆT HOÀN / PHÁT TIẾP (thay cho bưu tá gọi điện, app ViettelPost) =====================
  // UpdateOrder TYPE 2 = duyệt hoàn, TYPE 3 = phát tiếp; ViettelPost chỉ nhận khi đơn đang 505 "Yêu cầu chuyển hoàn"
  // (tài liệu partner2.viettelpost.vn, đọc 4/12/2026). NOTE ≤ 150 ký tự (ghi chú cho bưu tá khi phát tiếp).
  // Không đổi trạng thái OMS: chờ webhook (515 duyệt hoàn → 504 hoàn thành công; 508/550 phát tiếp → 501 đã giao).
  // Giao hàng 1 phần: xem /oms/api/kho/vtp-gmp bên dưới (web API của viettelpost.vn, không phải partner API).
  app.post('/oms/api/kho/vtp-duyet', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(n => n > 0))];
    const hd = req.body?.hanh_dong;
    if (!['hoan', 'phat_tiep'].includes(hd)) return res.status(400).json({ error: 'hanh_dong phải là hoan hoặc phat_tiep' });
    if (!ids.length) return res.status(400).json({ error: 'Chưa chọn đơn' });
    if (ids.length > 200) return res.status(400).json({ error: 'Tối đa 200 đơn mỗi lần' });
    const note = String(req.body?.note || '').trim().slice(0, 150);
    const lk = lockSql(req);
    const rows = await db(`SELECT * FROM oms_orders WHERE id IN (${ids.map(() => '?').join(',')})${lk.sql}`, [...ids, ...lk.params]);
    const byId = new Map(rows.map(o => [Number(o.id), o]));
    const accs = new Map();
    const results = [];
    const tenHd = hd === 'hoan' ? 'Duyệt hoàn' : 'Phát tiếp';
    for (const id of ids) {
      const o = byId.get(id);
      if (!o) { results.push({ id, ok: false, error: 'Không có đơn hoặc đơn thuộc chi nhánh khác' }); continue; }
      if (o.don_vi_vc !== 'VTP' || !o.ma_van_don) { results.push({ id, ok: false, error: 'Không phải đơn ViettelPost đã đăng' }); continue; }
      if (o.trang_thai !== 'Đang ship') { results.push({ id, ok: false, error: `Đơn đang "${o.trang_thai}"` }); continue; }
      if (Number(o.vtp_status) !== VTP_CHO_DUYET) { results.push({ id, ok: false, error: `ViettelPost chỉ cho ${tenHd.toLowerCase()} đơn đang 505 "Yêu cầu chuyển hoàn" (đơn đang ${o.vtp_status || 'chưa có trạng thái'})` }); continue; }
      try {
        const khoId = Number(o.kho_id) || 0;
        if (!accs.has(khoId)) accs.set(khoId, await vtpAccount(khoId));
        const acc = accs.get(khoId);
        if (!acc.token) { results.push({ id, ok: false, error: 'Chưa cấu hình Viettel Post' }); continue; }
        const data = await vtpCall(acc, '/v2/order/UpdateOrder', {
          TYPE: hd === 'hoan' ? 2 : 3, ORDER_NUMBER: o.ma_van_don, NOTE: note || (hd === 'hoan' ? 'Shop duyệt hoàn' : 'Shop yêu cầu phát tiếp') });
        if (data.error || Number(data.status) !== 200) { results.push({ id, ok: false, error: 'ViettelPost: ' + (data.message || 'từ chối') }); continue; }
        const vc = `${tenHd} (đã gửi ViettelPost, chờ cập nhật)${note ? ': ' + note : ''}`.slice(0, 250);
        await db(`UPDATE oms_orders SET vtp_duyet=?, vtp_duyet_at=?, trang_thai_vc=? WHERE id=? AND vtp_status=?`, [hd, utcStr(), vc, id, VTP_CHO_DUYET]);
        await logOrder(id, req.session.omsUser, tenHd + ' ViettelPost', `${o.ma_van_don}${note ? ' — ' + note : ''}`);
        results.push({ id, ok: true });
      } catch (e) { results.push({ id, ok: false, error: e.message }); }
    }
    res.json({ results });
  }));

  // ===================== VIETTELPOST: GIAO HÀNG 1 PHẦN (người dùng yêu cầu 11/12/2026) =====================
  // Partner API không có chức năng này; đây là web API mà trang viettelpost.vn dùng (đọc từ mã JS trang 11/12/2026):
  //   GET  api.viettelpost.vn/api/evtp/viewPartialDelivery/<mã VĐ>      → yêu cầu hiện có (cod, codMask, weight, content, detail, ảnh, status)
  //   POST api.viettelpost.vn/api/evtp/createEditPartialDeliveryFromCustomerV2 {orderNumber, type CREATE|EDIT, cod, freight 0,
  //        content = hàng giao cho khách, detail = hàng hoàn về, weight (CREATE: 50 như trang), otpToken, imageDelivery, imageReturn}
  //   POST api.viettelpost.vn/api/evtp/confirmPartialDelivery {orderNumber, status 1 = đồng ý | -1 = từ chối} (yêu cầu do bưu tá tạo)
  // Header `token` = token tài khoản VTP. CHƯA KIỂM CHỨNG: token partner (v2/user/Login) có được api.viettelpost.vn nhận không,
  // và tài khoản bật "xác thực OTP" (CHECK_OTP trong cài đặt đơn VTP) thì tạo yêu cầu cần otpToken → OMS chưa làm bước OTP.
  async function vtpWeb(acc, method, path, body) {
    const go = async () => {
      const r = await fetch('https://api.viettelpost.vn' + path, { method, headers: { 'Content-Type': 'application/json', token: acc.token },
        body: body ? JSON.stringify({ ...body, deviceId: '' }) : undefined });
      const txt = await r.text();
      let data; try { data = JSON.parse(txt); } catch (e) { data = { error: true, message: `HTTP ${r.status}: ${txt.slice(0, 200)}` }; }
      return { http: r.status, data: data || {} };
    };
    let x = await go();
    const het = x.http === 401 || Number(x.data?.status) === 401;
    if (het && acc.renew) { const t = await acc.renew(); if (t) { acc.token = t; x = await go(); } }
    return x.data;
  }
  async function gmpOrder(req, id) {
    const lk = lockSql(req);
    const [o] = await db(`SELECT * FROM oms_orders WHERE id=?${lk.sql}`, [id, ...lk.params]);
    if (!o) throw Object.assign(new Error('Không có đơn hoặc đơn thuộc chi nhánh khác'), { code: 404 });
    if (o.don_vi_vc !== 'VTP' || !o.ma_van_don) throw Object.assign(new Error('Không phải đơn ViettelPost đã đăng'), { code: 400 });
    const acc = await vtpAccount(Number(o.kho_id) || 0);
    if (!acc.token) throw Object.assign(new Error('Chưa cấu hình tài khoản ViettelPost'), { code: 400 });
    return { o, acc };
  }
  // Xem yêu cầu giao 1 phần hiện có của đơn (đọc mới từ ViettelPost)
  app.get('/oms/api/kho/vtp-gmp/:id', requireRole('admin', 'warehouse'), wrap(async (req, res) => {
    let x; try { x = await gmpOrder(req, Number(req.params.id)); } catch (e) { return res.status(e.code || 500).json({ error: e.message }); }
    const { o, acc } = x;
    const data = await vtpWeb(acc, 'GET', '/api/evtp/viewPartialDelivery/' + encodeURIComponent(o.ma_van_don));
    let g = data && !data.error && data.data ? data.data : null;
    if (g && Number(g.cod) === -1 && g.codMask != null) g = { ...g, cod: g.codMask };
    res.json({ id: o.id, ma_van_don: o.ma_van_don, trang_thai: o.trang_thai, trang_thai_vc: o.trang_thai_vc, vtp_status: o.vtp_status,
      vtp_gmp: o.vtp_gmp || '', cod_don: codOf(o), san_pham: o.san_pham, so_luong: o.so_luong, tai_khoan: acc.ten,
      gmp: g, loi: data?.error ? (data.message || 'ViettelPost báo lỗi') : '' });
  }));
  // hanh_dong: tao | sua (shop tạo / sửa yêu cầu), dong_y | tu_choi (trả lời yêu cầu bưu tá tạo)
  app.post('/oms/api/kho/vtp-gmp', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const id = Number(req.body?.id), hd = req.body?.hanh_dong;
    if (!['tao', 'sua', 'dong_y', 'tu_choi'].includes(hd)) return res.status(400).json({ error: 'hanh_dong phải là tao, sua, dong_y hoặc tu_choi' });
    let x; try { x = await gmpOrder(req, id); } catch (e) { return res.status(e.code || 500).json({ error: e.message }); }
    const { o, acc } = x;
    if (o.trang_thai !== 'Đang ship') return res.status(400).json({ error: `Đơn đang "${o.trang_thai}", chỉ giao 1 phần đơn Đang ship` });
    let data, chiTiet, cod = null;
    if (hd === 'tao' || hd === 'sua') {
      cod = Math.round(Number(String(req.body?.cod ?? '').replace(/[^\d]/g, '')) || 0);
      const giao = String(req.body?.hang_giao || '').trim().slice(0, 250), hoan = String(req.body?.hang_hoan || '').trim().slice(0, 250);
      if (!giao || !hoan) return res.status(400).json({ error: 'Nhập nội dung hàng giao cho khách và hàng hoàn về' });
      const max = codOf(o);
      if (cod > max) return res.status(400).json({ error: `Tiền thu ${cod.toLocaleString('vi-VN')}đ lớn hơn tiền thu hộ của đơn (${max.toLocaleString('vi-VN')}đ)` });
      const weight = hd === 'sua' ? Math.max(0, Math.round(Number(req.body?.trong_luong) || 0)) : 50;
      data = await vtpWeb(acc, 'POST', '/api/evtp/createEditPartialDeliveryFromCustomerV2', {
        detail: hoan, freight: 0, cod, content: giao, orderNumber: o.ma_van_don, type: hd === 'sua' ? 'EDIT' : 'CREATE',
        otpToken: undefined, imageDelivery: null, imageReturn: null, weight });
      chiTiet = `${o.ma_van_don} — thu khách ${cod.toLocaleString('vi-VN')}đ; giao: ${giao}; hoàn về: ${hoan}`;
    } else {
      data = await vtpWeb(acc, 'POST', '/api/evtp/confirmPartialDelivery', { orderNumber: o.ma_van_don, status: hd === 'dong_y' ? 1 : -1 });
      chiTiet = o.ma_van_don;
      const c = Number(req.body?.cod);
      if (hd === 'dong_y' && Number.isFinite(c) && c >= 0) cod = Math.round(c);
    }
    const ten = { tao: 'Tạo yêu cầu giao 1 phần', sua: 'Sửa yêu cầu giao 1 phần', dong_y: 'Đồng ý giao 1 phần', tu_choi: 'Từ chối giao 1 phần' }[hd];
    if (!data || data.error) {
      await logOrder(id, req.session.omsUser, ten + ' ViettelPost (lỗi)', `${chiTiet} — ${acc.ten}: ${JSON.stringify(data).slice(0, 400)}`);
      const msg = data?.message || 'ViettelPost từ chối';
      return res.status(502).json({ error: 'ViettelPost: ' + msg + (/otp/i.test(msg) ? ' (tài khoản VTP đang bật xác thực OTP: làm trên app / web ViettelPost)' : '') });
    }
    const gmp = hd === 'sua' ? 'tao' : hd;
    const vc = `${ten} (đã gửi ViettelPost${cod != null ? ', thu ' + cod.toLocaleString('vi-VN') + 'đ' : ''})`.slice(0, 250);
    await db(`UPDATE oms_orders SET vtp_gmp=?, vtp_gmp_cod=IF(? IS NULL, vtp_gmp_cod, ?), vtp_gmp_at=?, trang_thai_vc=? WHERE id=?`,
      [gmp, cod, cod, utcStr(), vc, id]);
    await logOrder(id, req.session.omsUser, ten + ' ViettelPost', `${chiTiet} — ${acc.ten}`);
    res.json({ ok: true, message: data.message || '' });
  }));

  // ===================== DANH SÁCH NV (cho dropdown) =====================
  app.get('/oms/api/employees', omsAuth, wrap(async (req, res) => {
    // Sale / kho chỉ thấy sale cùng chi nhánh; salesCN kèm chi nhánh để trang lọc khi chuyển sale
    const lk = lockSql(req);
    const sales = await db(`SELECT ho_ten, MIN(chi_nhanh_id) AS chi_nhanh_id FROM oms_users WHERE role='sale' AND active=1${lk.sql} GROUP BY ho_ten`, lk.params);
    const mkts = await db("SELECT DISTINCT ho_ten FROM oms_users WHERE role='marketing' AND active=1");
    res.json({ sales: sales.map(r => r.ho_ten), salesCN: sales.map(r => ({ ten: r.ho_ten, chi_nhanh_id: Number(r.chi_nhanh_id) || 1 })),
      marketings: mkts.map(r => r.ho_ten) });
  }));

  // ===================== CHI NHÁNH =====================
  // Mọi tài khoản: id + tên + MST (để lọc / hiện nhãn). Admin: thêm cấu hình MISA của từng chi nhánh.
  app.get('/oms/api/branches', omsAuth, wrap(async (req, res) => {
    await ensureTables(getPool());
    const rows = await db('SELECT * FROM oms_branches ORDER BY id');
    const isAdmin = req.session.omsUser.role === 'admin';
    res.json(rows.map(r => isAdmin
      ? { id: r.id, ten: r.ten, ma_so_thue: r.ma_so_thue, active: r.active, misa_username: r.misa_username,
          co_mat_khau: !!r.misa_password, misa_inv_series: r.misa_inv_series, misa_summary: r.misa_summary,
          misa_vat: r.misa_vat || 'KCT', misa_auto: r.misa_auto, misa_token_at: r.misa_token_at,
          misa_delay_phut: r.misa_delay_phut == null ? 5 : Number(r.misa_delay_phut), misa_ky_so: r.misa_ky_so || 'hsm' }
      : { id: r.id, ten: r.ten, ma_so_thue: r.ma_so_thue, active: r.active }).map((x, i) => ({ ...x,
        ghi_chu_chot: rows[i].ghi_chu_chot == null ? GHI_CHU_CHOT_MAC_DINH : rows[i].ghi_chu_chot })));
  }));
  app.post('/oms/api/branches', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const ten = String(req.body?.ten || '').trim();
    if (!ten) return res.status(400).json({ error: 'Thiếu tên chi nhánh' });
    const r = await db('INSERT INTO oms_branches (ten, ma_so_thue, misa_app_id, misa_access_token) VALUES (?,?,?,?)',
      [ten, req.body.ma_so_thue || '', req.body.misa_app_id || '', req.body.misa_access_token || '']);
    res.json({ ok: true, id: r.insertId });
  }));
  app.put('/oms/api/branches/:id', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const sets = []; const vals = [];
    for (const f of ['ten', 'ma_so_thue', 'active', 'misa_username', 'misa_inv_series', 'misa_vat', 'misa_summary', 'misa_auto']) {
      if (req.body?.[f] === undefined) continue;
      sets.push(`${f}=?`);
      vals.push(['active', 'misa_summary', 'misa_auto'].includes(f) ? (req.body[f] ? 1 : 0) : String(req.body[f]).trim());
    }
    if (req.body?.ghi_chu_chot !== undefined) { sets.push('ghi_chu_chot=?'); vals.push(String(req.body.ghi_chu_chot ?? '').trim().slice(0, 500)); }
    if (req.body?.misa_ky_so !== undefined) { sets.push('misa_ky_so=?'); vals.push(req.body.misa_ky_so === 'khong' ? 'khong' : 'hsm'); }
    if (req.body?.misa_delay_phut !== undefined) {
      const ph = Math.round(Number(req.body.misa_delay_phut));
      if (!Number.isFinite(ph) || ph < 0 || ph > 1440) return res.status(400).json({ error: 'Số phút chờ xuất HĐ phải từ 0 đến 1440' });
      sets.push('misa_delay_phut=?'); vals.push(ph);
    }
    // Mật khẩu meInvoice: để trống = giữ mật khẩu cũ
    if (req.body?.misa_password) { sets.push('misa_password=?'); vals.push(String(req.body.misa_password)); }
    // Đổi MST / tài khoản / mật khẩu → bỏ token cũ
    if (['ma_so_thue', 'misa_username', 'misa_password'].some(f => req.body?.[f] !== undefined && req.body[f] !== '')) {
      sets.push('misa_token=NULL', 'misa_token_at=NULL');
    }
    // Bật tự xuất (đang tắt → bật): lượt quét bù chỉ lấy đơn về từ lúc bật, không xuất đơn cũ (tránh trùng HĐ đã xuất qua Sandbox)
    if (req.body?.misa_auto) {
      const [cu] = await db('SELECT misa_auto FROM oms_branches WHERE id=?', [req.params.id]);
      if (cu && !Number(cu.misa_auto)) { sets.push('misa_auto_tu=?'); vals.push(utcStr()); }
    }
    if (!sets.length) return res.status(400).json({ error: 'Không có gì' });
    if (req.body.ten !== undefined && !String(req.body.ten).trim()) return res.status(400).json({ error: 'Tên chi nhánh trống' });
    vals.push(req.params.id);
    await db(`UPDATE oms_branches SET ${sets.join(',')} WHERE id=?`, vals);
    // Trả lại giá trị đã ghi để trang so (phát hiện lưu không vào DB)
    const [r] = await db('SELECT misa_inv_series, misa_username, misa_vat, misa_auto, misa_delay_phut, misa_ky_so FROM oms_branches WHERE id=?', [req.params.id]);
    res.json({ ok: true, saved: r || null });
  }));

  // ===================== API ĐỊA CHỈ VIỆT NAM (proxy từ API công khai) =====================
  // Frontend gọi endpoint này → server fetch từ provinces.open-api.vn
  // ---- Địa giới hành chính (Tỉnh / Quận / Phường) cho hộp chốt đơn ----
  // Đọc từ dia-gioi-vn.json đi kèm code (63 tỉnh, 696 quận/huyện, 10.051 phường/xã; cấu trúc trước sáp nhập 7/2025,
  // lấy từ provinces.open-api.vn/api/v1 ngày 27/11/2026, dạng [mã, tên, [con…]]). Trước đây gọi API đó mỗi lần mở hộp:
  // API đổi đường dẫn (/api/ → 302 /api/v1/) và gọi từ máy chủ lỗi → trả danh sách tỉnh dự phòng mã sai → không ra quận / phường.
  // Địa chỉ 2 cấp (34 tỉnh, 3.321 phường/xã sau sáp nhập): dia-gioi-vn-2cap.json, từ /api/v2 cùng ngày, dạng [mã, tên, [phường…]].
  let DIA_GIOI = null, DIA_GIOI_2 = null;
  const readDG = f => JSON.parse(fs.readFileSync(new URL(f, import.meta.url), 'utf8'));
  function diaGioi() { return DIA_GIOI || (DIA_GIOI = readDG('./dia-gioi-vn.json')); }
  function diaGioi2() { return DIA_GIOI_2 || (DIA_GIOI_2 = readDG('./dia-gioi-vn-2cap.json')); }
  app.get('/oms/api/address/v2/provinces', wrap(async (req, res) => {
    res.set('Cache-Control', 'public, max-age=86400');
    res.json(diaGioi2().map(([code, name]) => ({ code, name })));
  }));
  app.get('/oms/api/address/v2/wards/:provinceCode', wrap(async (req, res) => {
    const p = diaGioi2().find(x => x[0] === Number(req.params.provinceCode));
    res.json((p?.[2] || []).map(([code, name]) => ({ code, name })));
  }));
  const dgItems = arr => (arr || []).map(([code, name]) => ({ code, name }));
  app.get('/oms/api/address/provinces', wrap(async (req, res) => {
    res.set('Cache-Control', 'public, max-age=86400');
    res.json(dgItems(diaGioi()));
  }));
  app.get('/oms/api/address/districts/:provinceCode', wrap(async (req, res) => {
    const p = diaGioi().find(x => x[0] === Number(req.params.provinceCode));
    res.json(dgItems(p?.[2]));
  }));
  app.get('/oms/api/address/wards/:districtCode', wrap(async (req, res) => {
    const code = Number(req.params.districtCode);
    for (const p of diaGioi()) {
      const d = p[2].find(x => x[0] === code);
      if (d) return res.json(dgItems(d[2]));
    }
    res.json([]);
  }));

  // ===================== WEBHOOK LOG =====================
  app.get('/oms/api/webhook-log', requireRole('admin'), wrap(async (req, res) => {
    try {
      const DATA_DIR = process.env.DATA_DIR || '/home/u422036594/data';
      const fs = await import('node:fs');
      const log = fs.default.readFileSync(DATA_DIR + '/oms-webhook.log', 'utf8');
      const lines = log.trim().split('\n').slice(-100);
      res.type('text').send(lines.join('\n'));
    } catch(e) {
      res.type('text').send('(Chưa có log)');
    }
  }));

  // ===================== QUẢN LÝ SẢN PHẨM =====================
  app.get('/oms/api/products', omsAuth, wrap(async (req, res) => {
    const { q, danh_muc, active } = req.query;
    let where = ['1=1'];
    let params = [];
    if (q) { where.push('(ten_sp LIKE ? OR ma_sp LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
    if (danh_muc) { where.push('danh_muc = ?'); params.push(danh_muc); }
    if (active !== undefined) { where.push('active = ?'); params.push(active); }
    const rows = await db(`SELECT *, DATE_FORMAT(ngay_dang,'%Y-%m-%d') AS ngay_dang FROM oms_products WHERE ${where.join(' AND ')} ORDER BY ten_sp`, params);
    res.json(rows);
  }));

  // Thông tin SP (tab "Thông tin SP", người dùng yêu cầu 16/12/2026): mỗi SP mới PTSP gửi cho marketing (tab SP mới ở
  // Công Việc, giao-viec.js) được lưu lại để marketing / sale / kho đọc sau. Gộp các lần gửi theo SP OMS (productId,
  // không có thì tên không dấu). Giá nhập chỉ admin xem.
  app.get('/oms/api/sp-info', omsAuth, wrap(async (req, res) => {
    if (typeof global.__giaoViecSpInfo !== 'function') return res.json({ ok: false, error: 'Chưa có dữ liệu SP mới (module giao việc chưa chạy)' });
    let ds;
    try { ds = global.__giaoViecSpInfo(); } catch (e) { return res.json({ ok: false, error: e.message }); }
    const isAdmin = req.session.omsUser.role === 'admin';
    const k = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
    const prods = await db("SELECT id, ma_sp, ten_sp, gia_ban, hinh_anh, quan_ly, active, DATE_FORMAT(ngay_dang,'%Y-%m-%d') AS ngay_dang FROM oms_products");
    const byId = new Map(prods.map(p => [String(p.id), p])), byTen = new Map(prods.map(p => [k(p.ten_sp), p]));
    const nhom = new Map();
    for (const t of ds) {
      const p = byId.get(String(t.productId)) || byTen.get(k(t.tenSp));
      const key = p ? 'p' + p.id : 't' + k(t.tenSp);
      if (!nhom.has(key)) nhom.set(key, {
        key, productId: p ? p.id : null, ten: p ? p.ten_sp : t.tenSp, ma: p ? p.ma_sp || '' : '', giaBanOms: p ? +p.gia_ban || 0 : 0,
        anh: p ? p.hinh_anh || '' : '', quanLy: p ? p.quan_ly || '' : '', ngayDang: p ? p.ngay_dang || '' : '', an: p ? !p.active : false,
        lan: [],
      });
      nhom.get(key).lan.push({ ngayGiao: t.ngayGiao, byTen: t.byTen, linkWeb: t.linkWeb, linkDoc: t.linkDoc, ghiChu: t.ghiChu,
        giaBan: t.giaBan, ...(isAdmin ? { giaNhap: t.giaNhap } : {}), sua: t.sua });
    }
    const out = [...nhom.values()];
    for (const g of out) g.lan.sort((a, b) => String(b.ngayGiao).localeCompare(String(a.ngayGiao)));
    out.sort((a, b) => String(b.lan[0].ngayGiao).localeCompare(String(a.lan[0].ngayGiao)) || a.ten.localeCompare(b.ten, 'vi'));
    res.json({ ok: true, isAdmin, items: out });
  }));

  app.post('/oms/api/products', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const d = req.body;
    if (!d.ten_sp) return res.status(400).json({ error: 'Thiếu tên sản phẩm' });
    const ten = String(d.ten_sp).trim();
    const trung = await db('SELECT id FROM oms_products WHERE LOWER(TRIM(ten_sp))=LOWER(?) LIMIT 1', [ten]);
    if (trung.length) return res.status(400).json({ error: 'Đã có SP cùng tên (#' + trung[0].id + ')' });
    const result = await db(`INSERT INTO oms_products (ma_sp, ten_sp, gia_ban, gia_nhap, mo_ta, hinh_anh, danh_muc, quan_ly, ngay_dang, gia_thai, ma_sp_thai)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [d.ma_sp||'', ten, d.gia_ban||0, d.gia_nhap||0, d.mo_ta||'', d.hinh_anh||'', d.danh_muc||'',
        String(d.quan_ly||'').trim().slice(0, 120), spNgay(d.ngay_dang), d.gia_thai||0, String(d.ma_sp_thai||'').trim().toUpperCase().slice(0, 60)]);
    res.json({ ok: true, id: result.insertId });
  }));

  app.put('/oms/api/products/:id', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const d = req.body;
    const fields = ['ma_sp','ten_sp','gia_ban','gia_nhap','mo_ta','hinh_anh','danh_muc','active','quan_ly','ngay_dang','gia_thai','ma_sp_thai'];
    if (d.ngay_dang !== undefined) d.ngay_dang = spNgay(d.ngay_dang);
    if (d.ma_sp_thai !== undefined) d.ma_sp_thai = String(d.ma_sp_thai || '').trim().toUpperCase().slice(0, 60);
    if (d.ten_sp !== undefined) {
      d.ten_sp = String(d.ten_sp || '').trim();
      if (!d.ten_sp) return res.status(400).json({ error: 'Thiếu tên sản phẩm' });
      const trung = await db('SELECT id FROM oms_products WHERE LOWER(TRIM(ten_sp))=LOWER(?) AND id<>? LIMIT 1', [d.ten_sp, req.params.id]);
      if (trung.length) return res.status(400).json({ error: 'Đã có SP cùng tên (#' + trung[0].id + ')' });
    }
    const sets = []; const vals = [];
    for (const f of fields) { if (d[f] !== undefined) { sets.push(`${f}=?`); vals.push(d[f]); } }
    if (!sets.length) return res.status(400).json({ error: 'Không có gì' });
    vals.push(req.params.id);
    await db(`UPDATE oms_products SET ${sets.join(',')} WHERE id=?`, vals);
    res.json({ ok: true });
  }));

  app.delete('/oms/api/products/:id', requireRole('admin'), wrap(async (req, res) => {
    await db('DELETE FROM oms_products WHERE id=?', [req.params.id]);
    res.json({ ok: true });
  }));

  // Import sản phẩm hàng loạt (từ array JSON)
  app.post('/oms/api/products/import', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    const items = req.body.items || [];
    if (!items.length) return res.status(400).json({ error: 'Danh sách rỗng' });
    let inserted = 0;
    for (const d of items) {
      if (!d.ten_sp) continue;
      try {
        await db(`INSERT INTO oms_products (ma_sp, ten_sp, gia_ban, gia_nhap, mo_ta, danh_muc)
          VALUES (?,?,?,?,?,?)`,
          [d.ma_sp||'', d.ten_sp, d.gia_ban||0, d.gia_nhap||0, d.mo_ta||'', d.danh_muc||'']);
        inserted++;
      } catch(e) { /* bỏ qua duplicate */ }
    }
    res.json({ ok: true, inserted, total: items.length });
  }));

  // Lấy danh mục SP (cho dropdown)
  app.get('/oms/api/products/categories', omsAuth, wrap(async (req, res) => {
    const rows = await db("SELECT DISTINCT danh_muc FROM oms_products WHERE danh_muc != '' AND active=1 ORDER BY danh_muc");
    res.json(rows.map(r => r.danh_muc));
  }));

  // ===================== ĐỒNG BỘ SẢN PHẨM TỪ GOOGLE SHEET =====================
  // Đọc SHEET_CSV_URL (đã cấu hình sẵn trong .env), lấy cột Sản phẩm + Giá nhập
  // Upsert: nếu SP đã có (theo tên) → cập nhật giá, nếu chưa → thêm mới
  app.post('/oms/api/products/sync-sheet', requireRole('admin'), wrap(async (req, res) => {
    const csvUrl = process.env.SHEET_CSV_URL || '';
    if (!csvUrl) return res.status(400).json({ error: 'Chưa khai biến SHEET_CSV_URL trên server' });

    // Đọc CSV từ Google Sheet
    const resp = await fetch(csvUrl, { redirect: 'follow' });
    if (!resp.ok) return res.status(502).json({ error: 'Không đọc được Google Sheet: HTTP ' + resp.status });
    const text = await resp.text();

    // Parse CSV (tự nhận dấu phân tách)
    const firstLine = (text.split(/\r?\n/)[0] || '');
    const nch = ch => (firstLine.split(ch).length - 1);
    let delim = ',';
    if (nch('\t') > nch(delim)) delim = '\t';
    if (nch(';') > nch(delim)) delim = ';';

    const rows = [];
    let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i+1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"') q = true;
      else if (c === delim) { row.push(cur.trim()); cur = ''; }
      else if (c === '\n') { row.push(cur.trim()); if (row.some(c => c)) rows.push(row); row = []; cur = ''; }
      else if (c === '\r') {}
      else cur += c;
    }
    if (cur || row.length) { row.push(cur.trim()); if (row.some(c => c)) rows.push(row); }

    if (rows.length < 2) return res.status(400).json({ error: 'Sheet rỗng hoặc không đọc được dữ liệu' });

    // Tìm cột Sản phẩm + Giá nhập từ header
    const hdr = rows[0].map(h => h.toLowerCase().replace(/\s+/g, ' '));
    const find = (keys) => hdr.findIndex(h => keys.some(k => h.includes(k)));

    const colSP = find(['sản phẩm', 'san pham', 'sanpham', 'product', 'tên sp', 'ten sp']);
    const colGiaNhap = find(['giá nhập', 'gia nhap', 'gianhap', 'giá vốn', 'gia von', 'cost']);
    const colQuanLy = find(['quản lý', 'quan ly', 'phụ trách', 'phu trach', 'manager']);
    const colDanhMuc = find(['danh mục', 'danh muc', 'loại', 'loai', 'category']);
    const colMaSP = find(['mã sp', 'ma sp', 'masp', 'sku', 'code']);
    const colGiaBan = find(['giá bán', 'gia ban', 'giaban', 'price', 'selling']);
    const colNgay = find(['ngày đăng', 'ngay dang', 'ngaydang', 'ngày tạo', 'ngay tao', 'ngày lên', 'ngay len']);
    const colMaThai = find(['mã sp thái', 'ma sp thai', 'mã thái', 'ma thai', 'thai code']);
    const colGiaThai = find(['giá thái', 'gia thai', 'giathai', 'giá thb', 'gia thb']);

    if (colSP < 0) return res.status(400).json({
      error: 'Không tìm thấy cột "Sản phẩm" trong Sheet. Header: ' + rows[0].join(' | '),
      hint: 'Đổi tên cột chứa tên SP thành "Sản phẩm" hoặc "Tên SP"'
    });

    const toNum = v => {
      const n = parseInt(String(v == null ? '' : v).replace(/[^\d]/g, ''), 10);
      return isNaN(n) ? 0 : n;
    };

    // Đọc SP hiện có trong DB (để upsert theo tên)
    const existing = await db('SELECT id, ten_sp FROM oms_products');
    const existMap = {};
    existing.forEach(p => { existMap[p.ten_sp.trim().toLowerCase()] = p.id; });

    let added = 0, updated = 0, skipped = 0;
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const tenSP = (r[colSP] || '').trim();
      if (!tenSP) { skipped++; continue; }

      const giaNhap = colGiaNhap >= 0 ? toNum(r[colGiaNhap]) : 0;
      const giaBan = colGiaBan >= 0 ? toNum(r[colGiaBan]) : 0;
      const quanLy = colQuanLy >= 0 ? (r[colQuanLy] || '').trim() : '';
      const danhMuc = colDanhMuc >= 0 ? (r[colDanhMuc] || '').trim() : '';
      const maSP = colMaSP >= 0 && colMaSP !== colMaThai ? (r[colMaSP] || '').trim() : '';
      const ngayDang = colNgay >= 0 ? spNgay(r[colNgay]) : null;
      const giaThai = colGiaThai >= 0 ? toNum(r[colGiaThai]) : 0;
      const maThai = colMaThai >= 0 ? String(r[colMaThai] || '').trim().toUpperCase() : '';

      const key = tenSP.toLowerCase();

      if (existMap[key]) {
        // Cập nhật giá nhập + giá bán (nếu có)
        const sets = ['gia_nhap=?'];
        const vals = [giaNhap];
        if (giaBan) { sets.push('gia_ban=?'); vals.push(giaBan); }
        if (danhMuc) { sets.push('danh_muc=?'); vals.push(danhMuc); }
        if (maSP) { sets.push('ma_sp=?'); vals.push(maSP); }
        if (quanLy) { sets.push('quan_ly=?'); vals.push(quanLy); }
        if (ngayDang) { sets.push('ngay_dang=?'); vals.push(ngayDang); }
        sets.push('gia_thai=?', 'ma_sp_thai=?'); vals.push(giaThai, maThai);
        vals.push(existMap[key]);
        await db(`UPDATE oms_products SET ${sets.join(',')} WHERE id=?`, vals);
        updated++;
      } else {
        // Thêm mới
        try {
          await db(`INSERT INTO oms_products (ma_sp, ten_sp, gia_ban, gia_nhap, danh_muc, mo_ta, quan_ly, ngay_dang, gia_thai, ma_sp_thai)
            VALUES (?,?,?,?,?,?,?,?,?,?)`, [maSP, tenSP, giaBan, giaNhap, danhMuc, '', quanLy, ngayDang, giaThai, maThai]);
          existMap[key] = true; // tránh duplicate trong cùng lần sync
          added++;
        } catch(e) { skipped++; }
      }
    }

    // Từ giờ lương PTSP / giá vốn / giá Thái đọc danh sách SP OMS (global.__omsOwnerList), không đọc sheet nữa
    const at = utcStr();
    await db(`INSERT INTO oms_config (config_key, config_value) VALUES ('sp_nguon_oms',?) ON DUPLICATE KEY UPDATE config_value=?`, [at, at]);
    res.json({
      ok: true,
      message: `Nhập xong: ${added} SP mới, ${updated} cập nhật, ${skipped} bỏ qua. Từ giờ lương PTSP / giá vốn / giá Thái lấy từ danh sách SP OMS.`,
      added, updated, skipped,
      sheetRows: rows.length - 1,
      columns: { sp: colSP, giaNhap: colGiaNhap, giaBan: colGiaBan, danhMuc: colDanhMuc, quanLy: colQuanLy, maSP: colMaSP },
      header: rows[0]
    });
  }));

  // ===================== ĐĂNG KÝ LINK (NV Marketing khai báo) =====================
  // Cùng URL đã đăng ký → trả dòng đó. So sau khi bỏ khoảng trắng, hoa thường, http(s)://, www., ?query / #, / cuối
  // (đơn ghép link theo chuỗi con nên http/https, có/không www, thêm ?utm… vẫn là cùng 1 trang → coi là trùng)
  function linkKey(u) {
    return String(u || '').trim().toLowerCase()
      .replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  }
  // Link đăng ký của 1 đơn: chỉ khi ĐÚNG trang (cùng linkKey), không ghép kiểu "url chứa link" nữa —
  // người dùng 6/12/2026: link ngắn của người này nằm trong link dài của người khác (vd /vongtapluctay của Ánh
  // ⊂ /vongtapluctaythongminh của Trà My), link dài bị tắt là đơn lặng lẽ sang người kia. `links` xếp id giảm dần
  // → nhiều dòng cùng trang (đăng ký trước khi có chặn trùng) thì lấy dòng mới nhất.
  function linkOfPage(urlPage, links) {
    const k = linkKey(urlPage);
    if (!k) return null;
    return links.find(l => linkKey(l.url_pattern) === k) || null;
  }
  async function findDupLink(url, exceptId = 0) {
    const key = linkKey(url);
    if (!key) return null;
    const rows = await db('SELECT id, url_pattern, nv_marketing, ten_sp, active FROM oms_link_registry WHERE id<>?', [Number(exceptId) || 0]);
    return rows.find(r => linkKey(r.url_pattern) === key) || null;
  }
  // Lưu link (thêm / sửa / bật lại) → điền lại đơn về trong REFILL_DAYS ngày gần đây từ trang đó mà còn trống
  // SP / nguồn / NV / giá (người dùng chọn 2/12/2026: 5 ngày). Chỉ điền ô trống, không ghi đè đơn đã có / đã sửa tay.
  // Đơn đã tra ra chiến dịch Meta của NV khác → không điền NV (link có thể vừa chuyển từ người A sang B).
  // Ghép giống lúc đơn về: đúng trang (linkOfPage), nhiều dòng cùng trang → dòng mới nhất; chỉ điền khi
  // link thắng chính là link vừa lưu.
  const REFILL_DAYS = 5;
  async function refillOrdersForLink(linkId, user) {
    const [link] = await db('SELECT * FROM oms_link_registry WHERE id=? AND active=1', [linkId]);
    if (!link) return { n: 0 };
    const key = linkKey(link.url_pattern);
    if (!key.includes('/')) return { n: 0, boQua: 'Link không có đường dẫn sau tên miền → không tự điền đơn cũ' };
    const pat = key; // lọc thô theo trang (bỏ http/www), linkOfPage bên dưới mới quyết định đúng trang
    const since = new Date(Date.now() - REFILL_DAYS * 864e5).toISOString().slice(0, 19).replace('T', ' ');
    const orders = await db(`SELECT id, url_page, san_pham, nguon_du_lieu, nv_marketing, gia_ban, so_luong, giam_gia, tong_tien,
        trang_thai, sale_phu_trach, chi_nhanh_id, fb_campaign_name
      FROM oms_orders WHERE ngay_ve >= ? AND url_page LIKE ?`, [since, `%${pat.replace(/[\\%_]/g, '\\$&')}%`]);
    if (!orders.length) return { n: 0 };
    const links = await db('SELECT id, url_pattern FROM oms_link_registry WHERE active=1 ORDER BY id DESC');
    const known = await omsNames().catch(() => new Set());
    let gia = 0;
    if (link.product_id) { try { const [pr] = await db('SELECT gia_ban FROM oms_products WHERE id=?', [link.product_id]); gia = Number(pr?.gia_ban) || 0; } catch (e) {} }
    const nvLink = String(link.nv_marketing || '').trim();
    let n = 0;
    for (const o of orders) {
      const win = linkOfPage(o.url_page, links);
      if (!win || win.id !== link.id) continue;
      const sets = [], vals = [], doi = [];
      if (!String(o.san_pham || '').trim() && link.ten_sp) { sets.push('san_pham=?'); vals.push(link.ten_sp); doi.push('SP: ' + link.ten_sp); }
      if (!String(o.nguon_du_lieu || '').trim() && link.nguon_du_lieu) { sets.push('nguon_du_lieu=?'); vals.push(link.nguon_du_lieu); doi.push('Nguồn: ' + link.nguon_du_lieu); }
      const nvCu = String(o.nv_marketing || '').trim();
      const nvTrong = !nvCu || (!known.has(nvCu) && /^\d{6,}$/.test(nvCu)); // trống hoặc còn là ID quảng cáo chưa đổi ra tên
      if (nvTrong && nvLink) {
        const nvCamp = o.fb_campaign_name ? await resolveMkt(o.fb_campaign_name) : '';
        if (nvCamp && nvCamp !== nvLink) doi.push(`không điền NV: chiến dịch "${o.fb_campaign_name}" là của ${nvCamp}`);
        else { sets.push('nv_marketing=?'); vals.push(nvLink); doi.push('NV: ' + nvLink); }
      }
      if (!(Number(o.gia_ban) > 0) && !(Number(o.tong_tien) > 0) && gia > 0) {
        const sl = Number(o.so_luong) || 1;
        sets.push('gia_ban=?', 'tong_tien=?'); vals.push(gia, Math.max(0, gia * sl - (Number(o.giam_gia) || 0)));
        doi.push('Giá: ' + gia);
      }
      const cn = Number(link.chi_nhanh_id) || 1;
      if (o.trang_thai === 'Đơn mới' && !String(o.sale_phu_trach || '').trim() && (Number(o.chi_nhanh_id) || 1) !== cn) {
        sets.push('chi_nhanh_id=?'); vals.push(cn); doi.push('Chi nhánh: ' + cn);
      }
      if (!sets.length) continue;
      await db(`UPDATE oms_orders SET ${sets.join(',')} WHERE id=?`, [...vals, o.id]);
      logOrder(o.id, user, 'Tự điền theo link', `Link #${link.id} ${link.url_pattern} (${nvLink}) — ${doi.join('; ')}`);
      n++;
    }
    return { n };
  }

  // ---- Nhật ký Đăng ký link ----
  const LINK_FIELDS = [['url_pattern', 'Link'], ['ten_sp', 'SP'], ['nv_marketing', 'NV'], ['chi_nhanh_id', 'Chi nhánh'],
    ['nguon_du_lieu', 'Nguồn'], ['ghi_chu', 'Ghi chú'], ['active', 'Trạng thái']];
  async function linkFmt(f, v) {
    if (f === 'active') return Number(v) ? 'Bật' : 'Tắt';
    if (f === 'chi_nhanh_id') {
      try { const [b] = await db('SELECT ten FROM oms_branches WHERE id=?', [Number(v) || 1]); return b?.ten || ('#' + v); } catch (e) { return '#' + v; }
    }
    const t = String(v ?? '').trim();
    return t ? t : '(trống)';
  }
  async function linkSnapshot(l) {
    const out = [];
    for (const [f, nhan] of LINK_FIELDS) out.push(`${nhan}: ${await linkFmt(f, l[f])}`);
    return out.join('\n');
  }
  async function linkDiff(a, b) {
    const out = [];
    for (const [f, nhan] of LINK_FIELDS) {
      if (String(a[f] ?? '') === String(b[f] ?? '')) continue;
      out.push(`${nhan}: ${await linkFmt(f, a[f])} → ${await linkFmt(f, b[f])}`);
    }
    return out;
  }
  async function logLink(linkId, user, hanhDong, url, chiTiet = '') {
    try {
      await db('INSERT INTO oms_link_logs (link_id, at, nguoi, vai_tro, hanh_dong, url_pattern, chi_tiet) VALUES (?,?,?,?,?,?,?)',
        [Number(linkId) || 0, utcStr(), actorName(user).slice(0, 120), String(user?.role || '').slice(0, 30),
          hanhDong.slice(0, 30), String(url || '').slice(0, 500), String(chiTiet || '').slice(0, 4000)]);
    } catch (e) { console.error('[OMS] Ghi nhật ký link lỗi:', e.message); }
  }
  const dienLaiLog = d => d.n ? `\nTự điền lại ${d.n} đơn` : (d.boQua ? '\n' + d.boQua : '');

  const dupLinkMsg = r => `Link này đã đăng ký rồi (#${r.id}, NV ${r.nv_marketing}, SP ${r.ten_sp || '?'}${r.active ? '' : ', đang tắt'}). Sửa dòng đó thay vì đăng ký thêm.`;

  app.get('/oms/api/links', omsAuth, wrap(async (req, res) => {
    const user = req.session.omsUser;
    let where = ['1=1'];
    let params = [];
    // Marketing chỉ xem link của mình
    if (user.role === 'marketing') {
      where.push('nv_marketing = ?');
      params.push(user.ho_ten);
    }
    const rows = await db(`SELECT lr.*, p.ten_sp as product_name, p.gia_ban as product_price
      FROM oms_link_registry lr
      LEFT JOIN oms_products p ON lr.product_id = p.id
      WHERE ${where.join(' AND ')}
      ORDER BY lr.created_at DESC`, params);
    res.json(rows);
  }));

  app.post('/oms/api/links', omsAuth, jsonParser, wrap(async (req, res) => {
    const d = req.body;
    const user = req.session.omsUser;
    if (!d.url_pattern) return res.status(400).json({ error: 'Thiếu URL landing page' });
    if (!d.product_id) return res.status(400).json({ error: 'Chưa chọn sản phẩm' });

    // NV Marketing: tự ghi tên mình. Admin: chọn NV bất kỳ
    const nvName = user.role === 'admin' ? (d.nv_marketing || user.ho_ten) : user.ho_ten;

    // Lấy tên SP để cache vào link registry
    let tenSp = '';
    try {
      const [prod] = await db('SELECT ten_sp FROM oms_products WHERE id=?', [d.product_id]);
      tenSp = prod?.ten_sp || '';
    } catch(e) {}

    // Chặn đăng ký trùng: máy chủ chỉ dùng 1 dòng cho mỗi URL khi nhận đơn, các dòng trùng chỉ làm rối bảng
    const dup = await findDupLink(d.url_pattern);
    if (dup) return res.status(409).json({ error: dupLinkMsg(dup) });

    // Chi nhánh nhận đơn của link (mặc định HKD TD)
    const cn = Number(d.chi_nhanh_id) || 1;
    const [br] = await db('SELECT id FROM oms_branches WHERE id=?', [cn]);
    if (!br) return res.status(400).json({ error: 'Chi nhánh không tồn tại' });

    const result = await db(`INSERT INTO oms_link_registry (url_pattern, product_id, ten_sp, nv_marketing, nguon_du_lieu, ghi_chu, chi_nhanh_id)
      VALUES (?,?,?,?,?,?,?)`,
      [d.url_pattern, d.product_id, tenSp, nvName, d.nguon_du_lieu||'', d.ghi_chu||'', cn]);
    let dien = { n: 0 };
    try { dien = await refillOrdersForLink(result.insertId, user); } catch (e) { console.error('[OMS] Tự điền đơn theo link lỗi:', e.message); }
    try {
      const [moi] = await db('SELECT * FROM oms_link_registry WHERE id=?', [result.insertId]);
      if (moi) await logLink(moi.id, user, 'Thêm', moi.url_pattern, (await linkSnapshot(moi)) + dienLaiLog(dien));
    } catch (e) { console.error('[OMS] Ghi nhật ký link lỗi:', e.message); }
    res.json({ ok: true, id: result.insertId, dienLai: dien.n, dienLaiGhiChu: dien.boQua || '' });
  }));

  app.put('/oms/api/links/:id', omsAuth, jsonParser, wrap(async (req, res) => {
    const d = req.body;
    const user = req.session.omsUser;
    if (user.role === 'marketing') {
      const [existing] = await db('SELECT nv_marketing FROM oms_link_registry WHERE id=?', [req.params.id]);
      if (existing?.nv_marketing !== user.ho_ten) return res.status(403).json({ error: 'Không phải link của bạn' });
    }
    const sets = []; const vals = [];
    if (d.url_pattern) {
      const dup = await findDupLink(d.url_pattern, req.params.id);
      if (dup) return res.status(409).json({ error: dupLinkMsg(dup) });
      sets.push('url_pattern=?'); vals.push(d.url_pattern);
    }
    if (d.product_id) {
      sets.push('product_id=?'); vals.push(d.product_id);
      try { const [p] = await db('SELECT ten_sp FROM oms_products WHERE id=?', [d.product_id]); sets.push('ten_sp=?'); vals.push(p?.ten_sp||''); } catch(e) {}
    }
    if (d.nguon_du_lieu !== undefined) { sets.push('nguon_du_lieu=?'); vals.push(d.nguon_du_lieu); }
    if (d.ghi_chu !== undefined) { sets.push('ghi_chu=?'); vals.push(d.ghi_chu); }
    if (d.active !== undefined) { sets.push('active=?'); vals.push(d.active); }
    if (d.chi_nhanh_id !== undefined) {
      const cn = Number(d.chi_nhanh_id) || 1;
      const [br] = await db('SELECT id FROM oms_branches WHERE id=?', [cn]);
      if (!br) return res.status(400).json({ error: 'Chi nhánh không tồn tại' });
      sets.push('chi_nhanh_id=?'); vals.push(cn);
    }
    if (d.nv_marketing && user.role === 'admin') { sets.push('nv_marketing=?'); vals.push(d.nv_marketing); }
    if (!sets.length) return res.status(400).json({ error: 'Không có gì' });
    const [truoc] = await db('SELECT * FROM oms_link_registry WHERE id=?', [req.params.id]);
    if (!truoc) return res.status(404).json({ error: 'Link không tồn tại (có thể đã bị xoá)' });
    vals.push(req.params.id);
    await db(`UPDATE oms_link_registry SET ${sets.join(',')} WHERE id=?`, vals);
    let dien = { n: 0 };
    try { dien = await refillOrdersForLink(req.params.id, user); } catch (e) { console.error('[OMS] Tự điền đơn theo link lỗi:', e.message); }
    try {
      const [sau] = await db('SELECT * FROM oms_link_registry WHERE id=?', [req.params.id]);
      if (sau) {
        const doi = await linkDiff(truoc, sau);
        const chiActive = doi.length === 1 && String(truoc.active) !== String(sau.active);
        const hd = chiActive ? (Number(sau.active) ? 'Bật' : 'Tắt') : (doi.length ? 'Sửa' : 'Lưu (không đổi)');
        await logLink(sau.id, user, hd, sau.url_pattern, doi.join('\n') + dienLaiLog(dien));
      }
    } catch (e) { console.error('[OMS] Ghi nhật ký link lỗi:', e.message); }
    res.json({ ok: true, dienLai: dien.n, dienLaiGhiChu: dien.boQua || '' });
  }));

  app.delete('/oms/api/links/:id', requireRole('admin'), wrap(async (req, res) => {
    const [truoc] = await db('SELECT * FROM oms_link_registry WHERE id=?', [req.params.id]);
    await db('DELETE FROM oms_link_registry WHERE id=?', [req.params.id]);
    if (truoc) await logLink(truoc.id, req.session.omsUser, 'Xoá', truoc.url_pattern, await linkSnapshot(truoc));
    res.json({ ok: true });
  }));

  // Lịch sử 1 link. Marketing chỉ xem link đang thuộc mình (như danh sách link).
  app.get('/oms/api/links/:id/history', omsAuth, wrap(async (req, res) => {
    const user = req.session.omsUser;
    const id = Number(req.params.id) || 0;
    const [lk] = await db('SELECT id, url_pattern, nv_marketing, created_at FROM oms_link_registry WHERE id=?', [id]);
    if (user.role === 'marketing' && lk?.nv_marketing !== user.ho_ten) return res.status(403).json({ error: 'Không phải link của bạn' });
    const logs = await db('SELECT at, nguoi, vai_tro, hanh_dong, url_pattern, chi_tiet FROM oms_link_logs WHERE link_id=? ORDER BY id DESC LIMIT 300', [id]);
    res.json({ link: lk || null, logs });
  }));

  // Nhật ký mọi link (cả link đã xoá), admin. ?q= tìm theo link / người / nội dung.
  app.get('/oms/api/link-logs', requireRole('admin'), wrap(async (req, res) => {
    const q = String(req.query.q || '').trim();
    const where = [], params = [];
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      where.push('(url_pattern LIKE ? OR nguoi LIKE ? OR chi_tiet LIKE ?)'); params.push(like, like, like);
    }
    const logs = await db(`SELECT id, link_id, at, nguoi, vai_tro, hanh_dong, url_pattern, chi_tiet FROM oms_link_logs
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 500`, params);
    res.json({ logs });
  }));

  // ===================== THỐNG KÊ MARKETING (theo NV + nguồn dữ liệu) =====================
  app.get('/oms/api/mkt-stats', requireRole('admin', 'marketing'), wrap(async (req, res) => {
    const { tu, den } = req.query;
    const user = req.session.omsUser;
    let userFilter = ''; let params = [];
    if (user.role === 'marketing') {
      const team = getMktTeam(user);
      userFilter = ` AND nv_marketing IN (${team.map(()=>'?').join(',')})`;
      params.push(...team);
    }
    const cw = cnWhere(req);
    if (cw.sql) { userFilter += ' AND ' + cw.sql; params.push(...cw.params); }
    let dateFilter = '';
    if (tu) { dateFilter += ' AND ngay_ve >= ?'; params.push(omsDateBoundary(tu)); }
    if (den) { dateFilter += ' AND ngay_ve < ?'; params.push(omsDateBoundary(den, true)); }

    const byNV = await db(`SELECT nv_marketing as ten, COUNT(*) as tongDon,
      SUM(CASE WHEN trang_thai='Đơn mới' THEN 1 ELSE 0 END) as donMoi,
      SUM(CASE WHEN trang_thai='Đã chốt' OR trang_thai='Đang ship' OR trang_thai='Ship thành công' THEN 1 ELSE 0 END) as daChot,
      SUM(CASE WHEN trang_thai='Không mua' THEN 1 ELSE 0 END) as khongMua,
      SUM(CASE WHEN trang_thai LIKE 'KNM%' THEN 1 ELSE 0 END) as knm,
      SUM(tong_tien) as doanhThu
      FROM oms_orders WHERE nv_marketing != '' ${userFilter} ${dateFilter}
      GROUP BY nv_marketing`, params);

    const byNguon = await db(`SELECT IFNULL(NULLIF(nguon_du_lieu,''),'(Chưa có)') as nguon, COUNT(*) as tongDon,
      SUM(CASE WHEN trang_thai='Đã chốt' OR trang_thai='Đang ship' OR trang_thai='Ship thành công' THEN 1 ELSE 0 END) as daChot,
      SUM(tong_tien) as doanhThu
      FROM oms_orders WHERE 1=1 ${userFilter} ${dateFilter}
      GROUP BY nguon`, params);

    res.json({ byNV, byNguon });
  }));

  // ===================== KHỞI TẠO =====================

  // ---- Đồng bộ tài khoản ads (users.js) → oms_users ----
  // Chỉ TẠO tài khoản còn thiếu, không sửa/xoá tài khoản đã có (giữ chỉnh sửa, Vô hiệu của admin OMS).
  // Đã có = trùng username HOẶC trùng họ tên. Chỉ đồng bộ admin ads (gồm kế toán) → admin, viewer → marketing;
  // vai trò khác (product…) bỏ qua.
  // Xoá tài khoản bên OMS thì lần khởi động sau sẽ được tạo lại → muốn chặn thì bấm "Vô hiệu".
  // Chạy lúc khởi động và ở lần tự đăng nhập OMS đầu tiên (autoSetOmsUser); 1 lần mỗi tiến trình, lỗi thì lần sau thử lại.
  let adsUsersSynced = null;
  function syncAdsUsersOnce() {
    if (!adsUsersSynced) adsUsersSynced = (async () => {
      await ensureTables(getPool());
      await syncAdsUsers();
      await xoaTkNghi();
    })().catch(e => { adsUsersSynced = null; console.error('[OMS] Đồng bộ tài khoản ads lỗi:', e.message); });
    return adsUsersSynced;
  }
  async function syncAdsUsers() {
    let USERS = [];
    try { USERS = (await import('./users.js')).USERS || []; } catch(e) { return; }
    const existing = await db('SELECT username, ho_ten FROM oms_users');
    const names = new Set(existing.flatMap(r => [r.username, r.ho_ten]).filter(Boolean));
    const created = [];
    for (const u of USERS) {
      const role = { admin: 'admin', viewer: 'marketing' }[u?.role];
      if (!u?.user || !u.pass || !role) continue;
      const hoTen = u.salaryName || (u.employees?.length === 1 ? u.employees[0] : '') || u.user;
      if (names.has(u.user) || names.has(hoTen)) continue;
      // INSERT IGNORE: nhiều tiến trình cùng chạy thì username UNIQUE chặn trùng
      const r = await db('INSERT IGNORE INTO oms_users (username, password, ho_ten, role) VALUES (?,?,?,?)',
        [u.user, u.pass, hoTen, role]);
      if (r.affectedRows) created.push(u.user);
      names.add(u.user); names.add(hoTen);
    }
    if (created.length) console.log('[OMS] Đã tạo tài khoản từ ads:', created.join(', '));
  }
  // Tài khoản marketing của NV đã xoá (nghỉ việc) ở trang Nhân viên → xoá khỏi OMS (người dùng yêu cầu 14/12/2026).
  // Đơn cũ ghi tên NV dạng chữ (nv_marketing) nên không mất lịch sử.
  // Tài khoản đã gỡ khỏi users.js (NV nghỉ, người dùng yêu cầu xoá 14/12/2026): bản sao OMS tạo bởi syncAdsUsers cũng xoá
  const TK_DA_XOA = ['mkt.minh', 'mkt.thuyan'];
  async function xoaTkNghi() {
    const nghi = typeof global.__nvDaNghi === 'function' ? global.__nvDaNghi : () => false;
    const rows = await db("SELECT id, username, ho_ten FROM oms_users WHERE role='marketing' AND username<>'admin'");
    const xoa = rows.filter(r => TK_DA_XOA.includes(r.username) || nghi(r.ho_ten) || nghi(r.username));
    for (const r of xoa) await db('DELETE FROM oms_users WHERE id=?', [r.id]);
    if (xoa.length) console.log('[OMS] Đã xoá tài khoản NV đã nghỉ:', xoa.map(r => r.username).join(', '));
    return xoa.map(r => r.username);
  }

  // Ensure tables khi có request đầu tiên
  let tableReady = false;
  app.use('/oms', async (req, res, next) => {
    if (!tableReady && getPool()) {
      try { await ensureTables(getPool()); tableReady = true; } catch(e) {}
    }
    next();
  });

  // Bắt đầu cronjob
  try { scheduleCronjob(); } catch(e) {}

  // ---- Nhắc hẹn gọi lại + thu hồi đơn sale chưa tác nghiệp (mỗi 2 phút) ----
  // Nhiều tiến trình: mỗi đơn giành bằng UPDATE có điều kiện (affectedRows) nên không nhắc / thu hồi trùng.
  async function opsTick() {
    if (!getPool()) return;
    await ensureTables(getPool());
    const now = utcStr();
    // 1) Tới giờ hẹn gọi lại → báo riêng sale phụ trách
    const due = await db(`SELECT id, ten_kh, sdt, san_pham, sale_phu_trach FROM oms_orders
      WHERE hen_goi_bao=0 AND hen_goi_lai IS NOT NULL AND hen_goi_lai <= ? LIMIT 100`, [now]);
    for (const o of due) {
      const r = await db('UPDATE oms_orders SET hen_goi_bao=1 WHERE id=? AND hen_goi_bao=0', [o.id]);
      if (!r.affectedRows || !o.sale_phu_trach || !app._omsPush) continue;
      const users = await usernamesOf(o.sale_phu_trach);
      if (users.size) app._omsPush(`⏰ Tới giờ gọi lại đơn #${o.id}`, `${o.ten_kh || ''} ${o.sdt || ''} — ${o.san_pham || ''}`, o.id, users);
    }
    // 1b) Đơn kẹt "đang phát hành HĐ" > 15 phút (tiến trình chết giữa chừng) → trả về chưa xuất để bấm Xuất lại
    //     (gửi lại cùng RefID: nếu MISA đã phát hành thì báo trùng RefID → OMS tra trạng thái, không ra 2 hoá đơn)
    await db(`UPDATE oms_orders SET da_xuat_hd=0, misa_loi='Phát hành bị gián đoạn, bấm Xuất HĐ lại'
      WHERE da_xuat_hd=2 AND hd_at < ?`, [utcStr(Date.now() - 15 * 60000)]);
    // 2) Thu hồi: đơn mới, sale nhận quá N phút chưa tác nghiệp → chia sale khác cùng chi nhánh (7h–22h giờ VN)
    const phut = await cfgNum('thu_hoi_phut', 0);
    const gioVN = new Date(Date.now() + 7 * 3600000).getUTCHours();
    if (phut > 0 && gioVN >= 7 && gioVN < 22) {
      const han = utcStr(Date.now() - phut * 60000);
      const late = await db(`SELECT id, ten_kh, san_pham, sale_phu_trach, chi_nhanh_id FROM oms_orders
        WHERE trang_thai='Đơn mới' AND sale_phu_trach<>'' AND sale_tac_nghiep_at IS NULL
          AND sale_nhan_at IS NOT NULL AND sale_nhan_at <= ? AND hen_goi_lai IS NULL LIMIT 50`, [han]);
      for (const o of late) {
        const moi = await pickSale(Number(o.chi_nhanh_id) || 1, o.sale_phu_trach);
        if (!moi) continue;
        const r = await db(`UPDATE oms_orders SET sale_phu_trach=?, sale_nhan_at=? WHERE id=? AND sale_phu_trach=?
          AND sale_tac_nghiep_at IS NULL AND trang_thai='Đơn mới'`, [moi, utcStr(), o.id, o.sale_phu_trach]);
        if (!r.affectedRows) continue;
        await logOrder(o.id, 'Hệ thống', 'Thu hồi', `${o.sale_phu_trach} → ${moi} (quá ${phut} phút chưa tác nghiệp)`);
        const users = await usernamesOf(moi);
        if (users.size && app._omsPush) app._omsPush(`Bạn được giao đơn #${o.id} (thu hồi)`, `${o.ten_kh || ''} — ${o.san_pham || ''}`, o.id, users);
      }
    }
  }
  // Điền sdt_norm cho đơn cũ (báo trùng số / khách cũ), từng lô
  async function fillSdtNorm() {
    if (!getPool()) return;
    await ensureTables(getPool());
    for (let i = 0; i < 200; i++) {
      const rows = await db("SELECT id, sdt FROM oms_orders WHERE sdt_norm='' AND sdt<>'' LIMIT 500");
      const ok = rows.filter(r => normPhone(r.sdt));
      for (const r of ok) await db('UPDATE oms_orders SET sdt_norm=? WHERE id=?', [normPhone(r.sdt), r.id]);
      if (ok.length < rows.length) { // SĐT không có chữ số → đánh dấu để khỏi quét lại
        for (const r of rows.filter(r => !normPhone(r.sdt))) await db("UPDATE oms_orders SET sdt_norm='-' WHERE id=?", [r.id]);
      }
      if (rows.length < 500) break;
    }
  }
  setTimeout(() => fillSdtNorm().catch(e => console.error('[OMS] Điền sdt_norm lỗi:', e.message)), 20000);
  // Đơn có từ trước cột da_lay_hang (NULL): Ship ngoài / VTP đã quá bưu tá nhận / GHTK có chữ VC không phải "chưa lấy" = đã lấy;
  // Đang ship còn lại = 0 (đồng bộ GHTK 30 phút / webhook VTP sửa lại). Đơn đã xong (giao / hoàn) = 1.
  async function fillDaLayHang() {
    if (!getPool()) return;
    await ensureTables(getPool());
    await db(`UPDATE oms_orders SET da_lay_hang=1 WHERE da_lay_hang IS NULL AND (trang_thai<>'Đang ship' OR don_vi_vc IN ('Ship ngoài','Khách lấy')
      OR (don_vi_vc='VTP' AND (vtp_status=105 OR (vtp_status>=200 AND vtp_status<>201)))
      OR (don_vi_vc='GHTK' AND trang_thai_vc<>'' AND trang_thai_vc NOT REGEXP 'tiếp nhận|Đang lấy hàng|điều phối lấy|không lấy được|hoãn lấy|delay lấy|chờ lấy|^[0-9-]+$'))`);
    await db("UPDATE oms_orders SET da_lay_hang=0 WHERE da_lay_hang IS NULL AND trang_thai='Đang ship'");
  }
  setTimeout(() => fillDaLayHang().catch(e => console.error('[OMS] Điền da_lay_hang lỗi:', e.message)), 25000);
  setInterval(() => opsTick().catch(e => console.error('[OMS] Nhắc hẹn / thu hồi lỗi:', e.message)), 2 * 60 * 1000);
  if (getPool()) setTimeout(syncAdsUsersOnce, 5000);

  // ---- Inject nút "Lưu đơn VN" vào trang chủ dashboard ----
  app.get('/api/oms-button', (req, res) => {
    res.type('text/javascript').send(`
      (function(){
        if(document.getElementById('oms-float-btn')) return;
        var btn = document.createElement('a');
        btn.id = 'oms-float-btn';
        btn.href = '/go-oms';
        btn.innerHTML = '📋 Lưu đơn VN';
        btn.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:9999;background:#2563eb;color:#fff;padding:12px 20px;border-radius:12px;font-size:14px;font-weight:600;text-decoration:none;box-shadow:0 4px 12px rgba(37,99,235,.4);transition:transform .15s;font-family:sans-serif;';
        btn.onmouseenter = function(){ btn.style.transform='scale(1.05)'; };
        btn.onmouseleave = function(){ btn.style.transform='scale(1)'; };
        document.body.appendChild(btn);
      })();
    `);
  });

  // ===================== WEB PUSH NOTIFICATIONS (web-push) =====================
  let webpush = null;
  const webpushReady = import('web-push').then(m => {
    webpush = m.default || m;
    console.log('[OMS] web-push loaded OK');
    return true;
  }).catch(e => { console.warn('[OMS] web-push NOT installed:', e.message); return false; });

  // Tạo bảng lưu push subscriptions
  async function ensurePushTable() {
    try {
      await getPool().query(`CREATE TABLE IF NOT EXISTS oms_push_subs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT DEFAULT 0,
        username VARCHAR(120) DEFAULT '',
        endpoint TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_endpoint (endpoint(500))
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    } catch(e) {}
    // Device token của app iOS TDM Ads (app là WKWebView, không dùng được web push → gửi qua APNs, apns.js)
    try {
      await getPool().query(`CREATE TABLE IF NOT EXISTS oms_apns_tokens (
        token VARCHAR(200) PRIMARY KEY,
        user_id INT DEFAULT 0,
        username VARCHAR(120) DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    } catch(e) {}
    // FCM token của app Android TDM Ads (WebView Android không có web push → gửi qua FCM, fcm.js)
    try {
      await getPool().query(`CREATE TABLE IF NOT EXISTS oms_fcm_tokens (
        token VARCHAR(255) PRIMARY KEY,
        user_id INT DEFAULT 0,
        username VARCHAR(120) DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    } catch(e) {}
    // Đăng ký từ hồi endpoint chưa đòi đăng nhập (người lạ cũng nhận được thông báo đơn mới).
    // Giờ subscribe/apns-register bắt buộc omsAuth nên không phát sinh thêm.
    try {
      await getPool().query("DELETE FROM oms_push_subs WHERE username='anonymous' OR username=''");
      await getPool().query("DELETE FROM oms_apns_tokens WHERE username='anonymous' OR username=''");
    } catch(e) {}
  }

  // Gửi APNs tới mọi token, xoá token Apple báo đã chết (gỡ app...)
  async function sendApnsToAll(title, body, recipients = null) {
    await ensurePushTable();
    const rows = (await db('SELECT token, user_id, username FROM oms_apns_tokens'))
      .filter(row => recipients === null || recipients.has(row.username));
    if (!rows.length) return [];
    const results = await sendApns(rows.map(r => r.token), title, body);
    for (const r of results) {
      const u = rows.find(x => x.token === r.token)?.username || '';
      r.username = u;
      if (r.dead) await db('DELETE FROM oms_apns_tokens WHERE token=?', [r.token]);
      else if (!r.ok) console.error('[OMS] APNs send error:', u, r.status, r.reason);
    }
    return results;
  }

  // Gửi FCM tới mọi token app Android, xoá token Google báo đã chết
  async function sendFcmToAll(title, body, recipients = null) {
    await ensurePushTable();
    const rows = (await db('SELECT token, user_id, username FROM oms_fcm_tokens'))
      .filter(row => recipients === null || recipients.has(row.username));
    if (!rows.length) return [];
    const results = await sendFcm(rows.map(r => r.token), title, body);
    for (const r of results) {
      const u = rows.find(x => x.token === r.token)?.username || '';
      r.username = u;
      if (r.dead) await db('DELETE FROM oms_fcm_tokens WHERE token=?', [r.token]);
      else if (!r.ok) console.error('[OMS] FCM send error:', u, r.status, r.reason);
    }
    return results;
  }

  // VAPID keys: sinh 1 lần, lưu DB
  let vapidError = '';
  async function getVapidKeys() {
    vapidError = '';
    try {
      await webpushReady;

      const rows = await db("SELECT config_key, config_value FROM oms_config WHERE config_key IN ('vapid_public','vapid_private')");
      const pub = rows.find(r => r.config_key === 'vapid_public');
      const priv = rows.find(r => r.config_key === 'vapid_private');

      if (pub?.config_value?.length >= 80 && priv?.config_value?.length >= 40) {
        return { publicKey: pub.config_value, privateKey: priv.config_value };
      }

      // Xóa keys cũ
      await db("DELETE FROM oms_config WHERE config_key IN ('vapid_public','vapid_private')");
      await db("DELETE FROM oms_push_subs WHERE 1=1");

      if (!webpush) { vapidError = 'webpush is null'; return null; }

      const keys = webpush.generateVAPIDKeys();

      await db("INSERT INTO oms_config (config_key, config_value) VALUES ('vapid_public',?) ON DUPLICATE KEY UPDATE config_value=?", [keys.publicKey, keys.publicKey]);
      await db("INSERT INTO oms_config (config_key, config_value) VALUES ('vapid_private',?) ON DUPLICATE KEY UPDATE config_value=?", [keys.privateKey, keys.privateKey]);

      vapidError = '';
      console.log('[OMS] VAPID keys generated OK, pub length:', keys.publicKey.length);
      return keys;
    } catch(e) {
      vapidError = e.message;
      console.error('[OMS] VAPID error:', e.message);
      return null;
    }
  }

  // API: lấy VAPID public key
  app.get('/oms/api/push/vapid-key', wrap(async (req, res) => {
    await ensurePushTable();
    const keys = await getVapidKeys();
    if (!keys) return res.status(500).json({ error: 'VAPID lỗi: ' + (vapidError || 'unknown') });
    res.json({ publicKey: keys.publicKey });
  }));

  // API: đăng ký subscription
  app.post('/oms/api/push/subscribe', omsAuth, jsonParser, wrap(async (req, res) => {
    await ensurePushTable();
    const { endpoint, keys } = req.body;
    if (!endpoint || !keys?.p256dh || !keys?.auth) return res.status(400).json({ error: 'Thiếu subscription' });
    const omsUser = req.session?.omsUser;
    const mainUser = req.session?.user;
    const username = omsUser?.username || mainUser?.username || 'anonymous';
    await db(`INSERT INTO oms_push_subs (user_id, username, endpoint, p256dh, auth)
      VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE user_id=VALUES(user_id), p256dh=VALUES(p256dh), auth=VALUES(auth), username=VALUES(username)`,
      [omsUser?.id || 0, username, endpoint, keys.p256dh, keys.auth]);
    console.log('[OMS] Push subscription saved for:', username);
    res.json({ ok: true });
  }));

  // API: app iOS gửi device token (gọi từ trong WKWebView nên có cookie phiên → biết ai)
  app.post('/oms/api/push/apns-register', omsAuth, jsonParser, wrap(async (req, res) => {
    await ensurePushTable();
    const token = String(req.body?.token || '').toLowerCase();
    if (!/^[0-9a-f]{32,200}$/.test(token)) return res.status(400).json({ error: 'Token không hợp lệ' });
    const omsUser = req.session?.omsUser;
    const mainUser = req.session?.user;
    const username = omsUser?.username || mainUser?.username || 'anonymous';
    await db(`INSERT INTO oms_apns_tokens (token, user_id, username) VALUES (?,?,?)
      ON DUPLICATE KEY UPDATE user_id=VALUES(user_id), username=VALUES(username), updated_at=CURRENT_TIMESTAMP`,
      [token, omsUser?.id || 0, username]);
    const [{ n }] = await db('SELECT COUNT(*) AS n FROM oms_apns_tokens');
    res.json({ ok: true, apns_configured: apnsConfigured(), devices: n });
  }));

  // API: app Android gửi FCM token (gọi từ trong WebView nên có cookie phiên → biết ai)
  app.post('/oms/api/push/fcm-register', omsAuth, jsonParser, wrap(async (req, res) => {
    await ensurePushTable();
    const token = String(req.body?.token || '');
    if (!/^[A-Za-z0-9_:\-]{20,255}$/.test(token)) return res.status(400).json({ error: 'Token không hợp lệ' });
    const omsUser = req.session?.omsUser;
    const mainUser = req.session?.user;
    const username = omsUser?.username || mainUser?.username || 'anonymous';
    await db(`INSERT INTO oms_fcm_tokens (token, user_id, username) VALUES (?,?,?)
      ON DUPLICATE KEY UPDATE user_id=VALUES(user_id), username=VALUES(username), updated_at=CURRENT_TIMESTAMP`,
      [token, omsUser?.id || 0, username]);
    res.json({ ok: true, fcm_configured: fcmConfigured() });
  }));

  app.post('/oms/api/push/apns-unregister', omsAuth, jsonParser, wrap(async (req, res) => {
    const token = String(req.body?.token || '').toLowerCase();
    if (token) await db('DELETE FROM oms_apns_tokens WHERE token=?', [token]);
    res.json({ ok: true });
  }));

  // API: huỷ subscription
  app.post('/oms/api/push/unsubscribe', omsAuth, jsonParser, wrap(async (req, res) => {
    const { endpoint } = req.body;
    if (endpoint) await db('DELETE FROM oms_push_subs WHERE endpoint=?', [endpoint]);
    res.json({ ok: true });
  }));

  // API: DEBUG (lộ tên người đăng ký → chỉ admin)
  app.get('/oms/api/push/debug', requireRole('admin'), wrap(async (req, res) => {
    await ensurePushTable();
    const ready = await webpushReady;
    const keys = await getVapidKeys();
    const subs = await db('SELECT id, username, LEFT(endpoint,80) as ep, created_at FROM oms_push_subs');
    const apns = await db('SELECT username, LEFT(token,12) AS token, updated_at FROM oms_apns_tokens');
    const fcm = await db('SELECT username, LEFT(token,12) AS token, updated_at FROM oms_fcm_tokens');
    res.json({
      apns_configured: apnsConfigured(),
      apns_devices: apns,
      fcm_configured: fcmConfigured(),
      fcm_devices: fcm,
      webpush_installed: ready,
      webpush_loaded: !!webpush,
      vapid_ok: !!keys,
      vapid_public_length: keys?.publicKey?.length || 0,
      vapid_error: vapidError || null,
      subscriptions: subs,
      subscription_count: subs.length + apns.length + fcm.length,
    });
  }));

  // API: TEST — gửi push test ngay
  app.post('/oms/api/push/test', requireRole('admin'), jsonParser, wrap(async (req, res) => {
    await webpushReady;
    await ensurePushTable();
    const apnsResults = await sendApnsToAll('🧪 Test thông báo OMS', 'Push notification hoạt động!');
    const fcmResults = await sendFcmToAll('🧪 Test thông báo OMS', 'Push notification hoạt động!');
    if (!webpush) return res.json({ error: 'web-push chưa cài', apns: apnsResults });
    const keys = await getVapidKeys();
    if (!keys) return res.json({ error: 'VAPID keys chưa sẵn sàng', apns: apnsResults });
    const subs = await db('SELECT * FROM oms_push_subs');
    if (!subs.length && !apnsResults.length && !fcmResults.length) return res.json({ error: 'Chưa có ai subscribe. Bấm 🔔 trong app trước.' });

    webpush.setVapidDetails('mailto:admin@tdmjsc.com', keys.publicKey, keys.privateKey);
    const payload = JSON.stringify({ title: '🧪 Test thông báo OMS', body: 'Push notification hoạt động!' });
    const results = apnsResults.map(r => ({ username: r.username, ok: r.ok, app_ios: true, error: r.ok ? undefined : r.reason, statusCode: r.status }))
      .concat(fcmResults.map(r => ({ username: r.username, ok: r.ok, app_android: true, error: r.ok ? undefined : r.reason, statusCode: r.status })));
    for (const sub of subs) {
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, { TTL: 60 });
        results.push({ id: sub.id, username: sub.username, ok: true });
      } catch(e) {
        results.push({ id: sub.id, username: sub.username, ok: false, error: e.message, statusCode: e.statusCode });
        if (e.statusCode === 410 || e.statusCode === 404) await db('DELETE FROM oms_push_subs WHERE id=?', [sub.id]);
      }
    }
    res.json({ ok: true, results });
  }));

  // Xác định người nhận từ đơn đã lưu, không lấy quyền từ subscription cũ.
  async function orderPushRecipients(orderId) {
    const recipients = new Set();
    if (!orderId) return recipients;
    const [order] = await db('SELECT nv_marketing, sale_phu_trach, trang_thai, chi_nhanh_id FROM oms_orders WHERE id=?', [orderId]);
    if (!order) return recipients;
    const users = await db('SELECT username, ho_ten, role, chi_nhanh_id, xem_chi_nhanh FROM oms_users WHERE active=1');
    // Chi nhánh của đơn nằm trong quyền xem: chi nhánh chính, '*' = mọi chi nhánh, hoặc danh sách thêm
    const sameCn = user => {
      const ocn = Number(order.chi_nhanh_id) || 1, xem = String(user.xem_chi_nhanh || '').trim();
      return xem === '*' || (Number(user.chi_nhanh_id) || 1) === ocn || xem.split(',').map(Number).includes(ocn);
    };
    for (const user of users) {
      if (user.role === 'admin'
          || (user.role === 'marketing' && order.nv_marketing && getMktTeam(user).includes(order.nv_marketing))
          || (user.role === 'sale' && order.sale_phu_trach && user.ho_ten === order.sale_phu_trach && sameCn(user))
          || (user.role === 'warehouse' && ['Đã chốt', 'Đang ship'].includes(order.trang_thai) && sameCn(user))) {
        recipients.add(user.username);
      }
    }
    // Admin dashboard có thể đăng nhập OMS với id=0, không có dòng oms_users.
    const { USERS } = await import('./users.js');
    for (const user of USERS || []) if (user.role === 'admin') recipients.add(user.user);
    return recipients;
  }

  // onlyUsers (Set username) = chỉ gửi những người này (nhắc hẹn gọi, giao đơn); không có = theo quyền xem đơn
  async function sendPushToAll(title, body, orderId, onlyUsers = null) {
    let recipients;
    try { recipients = onlyUsers || await orderPushRecipients(orderId); }
    catch (e) { console.error('[OMS] Push recipients error:', e.message); return; }
    try { await sendApnsToAll(title, body, recipients); } catch(e) { console.error('[OMS] APNs error:', e.message); }
    try { await sendFcmToAll(title, body, recipients); } catch(e) { console.error('[OMS] FCM error:', e.message); }
    await webpushReady;
    if (!webpush) return;
    try {
      const keys = await getVapidKeys();
      if (!keys) return;
      webpush.setVapidDetails('mailto:admin@tdmjsc.com', keys.publicKey, keys.privateKey);
      const subs = (await db('SELECT * FROM oms_push_subs')).filter(sub => recipients.has(sub.username));
      if (!subs.length) return;
      const payload = JSON.stringify({ title, body });
      console.log('[OMS] Sending push to', subs.length, 'subscribers:', title);
      for (const sub of subs) {
        try {
          await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, { TTL: 86400 });
        } catch(e) {
          console.error('[OMS] Push send error:', sub.username, e.statusCode, e.message);
          if (e.statusCode === 410 || e.statusCode === 404) await db('DELETE FROM oms_push_subs WHERE id=?', [sub.id]);
        }
      }
    } catch(e) { console.error('[OMS] Push error:', e.message); }
  }

  app._omsPush = sendPushToAll;


  // ---- Serve manifest.json và sw-push.js ----
  app.get('/oms-manifest.json', (req, res) => {
    res.json({
      name: 'OMS - Quản lý đơn hàng',
      short_name: 'OMS',
      start_url: '/go-oms',
      display: 'standalone',
      background_color: '#f0f2f5',
      theme_color: '#2563eb',
      icons: [{ src: '/favicon.ico', sizes: '64x64', type: 'image/x-icon' }]
    });
  });

  app.get('/sw-push.js', (req, res) => {
    res.type('application/javascript')
      .set('Cache-Control','no-store')
      .set('Service-Worker-Allowed', '/')
      .send(`
// Service Worker — CHỈ xử lý Push, KHÔNG cache gì
self.addEventListener('push', function(event) {
  let data = { title: 'OMS', body: 'Có đơn mới' };
  try { data = event.data.json(); } catch(e) {}
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/favicon.ico',
      badge: '/favicon.ico',
      // Mỗi đơn một tag: tag chung làm đơn sau thay đơn trước, 2 đơn về gần nhau chỉ còn 1 thông báo
      tag: data.tag || ('oms-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6)),
      vibrate: [200, 100, 200]
    })
  );
});

self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(clientList) {
      for (var i = 0; i < clientList.length; i++) {
        return clientList[i].focus();
      }
      return clients.openWindow('/');
    })
  );
});

// KHÔNG cache gì cả
self.addEventListener('fetch', function(event) {});
    `);
  });

  console.log('[OMS] Module đã gắn thành công: /oms/*');
}
