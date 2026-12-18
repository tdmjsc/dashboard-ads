// =====================================================================
//  ZALO MINI APP — oms-zalo.js (người dùng yêu cầu 6/12/2026)
//  Khách quét QR → mở Zalo Mini App của shop → xem sản phẩm (lấy từ bảng Sản phẩm OMS) → đặt hàng → đơn Mới về OMS
//  (nguồn "Zalo Mini App", chi nhánh theo từng SP, tự chia sale như đơn Ladipage). Mini app ghi nhận khách
//  (Zalo ID, idByOA, quan tâm OA, SĐT nếu khách đồng ý) để sau gửi khuyến mại qua Zalo OA (tin Truyền thông).
//  Mã nguồn mini app: thư mục zalo-mini-app/. Trang quản lý: /oms-zalo.html (admin OMS).
//
//  API công khai (mini app gọi, CORS *, không cookie): /oms/zalo/api/*
//  API quản lý (admin OMS):                           /oms/api/zalo/*
//  Mount từ mountOMS (oms.js), dữ liệu ở MySQL OMS.
// =====================================================================
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const NGUON_ZALO = 'Zalo Mini App';

// Giá bán trên mini app: giá KM (nếu > 0 và < giá gốc) ngược lại giá gốc
export function giaOf(p) {
  const g = Number(p.gia_ban) || 0, km = Number(p.gia_km) || 0;
  return km > 0 && (!g || km < g) ? km : g;
}

// Dữ liệu đặt hàng từ mini app: kiểm tra + chuẩn hoá. Trả { error } hoặc { ok, ten, sdt, dia_chi, so_luong, ghi_chu }
export function checkDatHang(b, normPhone) {
  const ten = String(b?.ten || '').trim().slice(0, 120);
  const sdt = normPhone(b?.sdt);
  const dia_chi = String(b?.dia_chi || '').trim().slice(0, 500);
  const so_luong = Math.floor(Number(b?.so_luong) || 1);
  const ghi_chu = String(b?.ghi_chu || '').trim().slice(0, 500);
  if (!ten) return { error: 'Vui lòng nhập họ tên' };
  if (!/^0\d{9}$/.test(sdt)) return { error: 'Số điện thoại không đúng (10 số)' };
  if (dia_chi.length < 5) return { error: 'Vui lòng nhập địa chỉ nhận hàng' };
  if (so_luong < 1 || so_luong > 99) return { error: 'Số lượng 1–99' };
  return { ok: true, ten, sdt, dia_chi, so_luong, ghi_chu };
}

// Nội dung tin Truyền thông (promotion) Zalo OA API v3 cho 1 khuyến mại.
// CHƯA KIỂM CHỨNG với Zalo thật (6/12/2026 không đọc được tài liệu developers.zalo.me từ máy dev): cấu trúc theo
// mẫu "template_type: promotion" (banner / header / text + nút mở link). Lỗi thì trang hiện nguyên phản hồi của Zalo.
export function promotionBody(km, userId, link) {
  const elements = [];
  if (km.anh) elements.push({ image_url: km.anh, type: 'banner' });
  elements.push({ type: 'header', content: String(km.tieu_de || '').slice(0, 100) });
  if (km.noi_dung) elements.push({ type: 'text', align: 'left', content: String(km.noi_dung).slice(0, 1000) });
  return {
    recipient: { user_id: String(userId) },
    message: {
      attachment: {
        type: 'template',
        payload: {
          template_type: 'promotion',
          language: 'VI',
          elements,
          buttons: link ? [{ title: (km.nut || 'Xem ngay').slice(0, 35), image_icon: '', type: 'oa.open.url', payload: { url: link } }] : [],
        },
      },
    },
  };
}

// Hạn bảo hành: ngày kích hoạt (YYYY-MM-DD, giờ VN) + số tháng, cùng ngày trong tháng (31/1 + 1 tháng → 28/2 hoặc 29/2).
// thang <= 0 → '' (không ghi hạn).
// Bảo hành tối đa 6 tháng (người dùng 12/12/2026): mọi số tháng lớn hơn đều bị hạ xuống 6.
export const BH_MAX = 6;

export function hetHanBh(ngay, thang) {
  thang = Math.round(Number(thang) || 0);
  const m = String(ngay || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m || thang <= 0) return '';
  const tong = Number(m[1]) * 12 + Number(m[2]) - 1 + thang, y = Math.floor(tong / 12), mo = tong % 12 + 1;
  const d = Math.min(Number(m[3]), new Date(Date.UTC(y, mo, 0)).getUTCDate());
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Tên SP trong đơn OMS (san_pham, chữ tự do) có phải SP này không: so không dấu, chuỗi này chứa chuỗi kia.
const khongDau = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
export function khopTenSp(tenDon, ...tenSp) {
  const a = khongDau(tenDon);
  return !!a && tenSp.some(t => { const b = khongDau(t); return b.length >= 3 && (a.includes(b) || b.includes(a)); });
}

// Link YouTube → id video (watch?v=, youtu.be/, shorts/, embed/, live/). Không phải YouTube → ''.
export function ytId(url) {
  const m = String(url || '').match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1] : '';
}
// Ô "Video hướng dẫn": mỗi dòng 1 link, có thể "Tiêu đề | link". Tối đa 10.
export function parseVideos(text) {
  return String(text || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const i = l.lastIndexOf('|');
    const url = (i >= 0 ? l.slice(i + 1) : l).trim(), tieu_de = i >= 0 ? l.slice(0, i).trim() : '';
    return /^https?:\/\//.test(url) ? { url, tieu_de, yt: ytId(url) } : null;
  }).filter(Boolean).slice(0, 10);
}

// Tin OA báo kích hoạt bảo hành. xacThuc = SĐT do Zalo cấp (chính chủ) → ghi chi tiết đơn; SĐT khách tự gõ (cách chính từ 12/12/2026)
// → tìm thấy đơn thì báo đã kích hoạt + SĐT che bớt, không ghi số đơn / ngày mua (gõ số người khác không xem được đơn của họ).
const ngayVN = d => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
const anSdt = s => (s && s.length >= 7 ? s.slice(0, 4) + '***' + s.slice(-3) : s || '');
export function tinBh({ tenSp, don, thang, hetHan, xacThuc, sdt }) {
  const han = thang > 0 ? `Thời hạn bảo hành: ${thang} tháng, đến ngày ${ngayVN(hetHan)}.` : '';
  if (don && xacThuc) return [
    '✅ Kích hoạt bảo hành thành công',
    `Đơn hàng #${don.id}: ${don.san_pham}${don.ngay ? ` (mua ngày ${ngayVN(don.ngay)})` : ''}`,
    han, 'Khi cần bảo hành, bạn chỉ cần nhắn tin cho shop tại đây.',
  ].filter(Boolean).join('\n');
  if (don) return [
    '✅ Kích hoạt bảo hành thành công',
    tenSp ? `Sản phẩm: ${tenSp}` : '', `Số điện thoại mua hàng: ${anSdt(sdt)}`,
    han, 'Khi cần bảo hành, bạn chỉ cần nhắn tin cho shop tại đây.',
  ].filter(Boolean).join('\n');
  return [
    `🛡️ Shop đã ghi nhận yêu cầu kích hoạt bảo hành${tenSp ? ' ' + tenSp : ''}.`,
    xacThuc ? `Shop chưa tìm thấy đơn hàng với số ${anSdt(sdt)}. Shop sẽ kiểm tra lại và phản hồi bạn sớm.`
      : `Shop sẽ đối chiếu đơn hàng với số ${anSdt(sdt)} và xác nhận với bạn.`,
    'Khi cần bảo hành, bạn chỉ cần nhắn tin cho shop tại đây.',
  ].filter(Boolean).join('\n');
}

// Mã giảm giá tặng khi kích hoạt bảo hành (người dùng yêu cầu 12/12/2026). loai 'pt' = % trên tiền hàng (tối đa 100),
// 'tien' = số tiền (không quá tiền hàng). toi_thieu = tiền hàng tối thiểu để dùng.
export function tinhGiam(ma, tong) {
  tong = Math.max(0, Math.round(Number(tong) || 0));
  const gt = Number(ma?.gia_tri) || 0, tt = Number(ma?.toi_thieu) || 0;
  if (gt <= 0) return { giam: 0, loi: 'Mã không hợp lệ' };
  if (tong < tt) return { giam: 0, loi: `Mã chỉ dùng cho đơn từ ${tt.toLocaleString('vi-VN')}đ` };
  const giam = ma.loai === 'pt' ? Math.round(tong * Math.min(100, gt) / 100) : Math.min(gt, tong);
  return { giam };
}
export const moTaGiam = m => (m.loai === 'pt' ? `giảm ${Number(m.gia_tri)}%` : `giảm ${Number(m.gia_tri).toLocaleString('vi-VN')}đ`)
  + (Number(m.toi_thieu) > 0 ? ` cho đơn từ ${Number(m.toi_thieu).toLocaleString('vi-VN')}đ` : '');
// Mã dễ đọc: bỏ 0/O/1/I/L
export function taoMa(rand = Math.random) {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let m = 'TD'; for (let i = 0; i < 6; i++) m += A[Math.floor(rand() * A.length)];
  return m;
}
// Chính sách hiện trong mini app (Zalo thường yêu cầu khi app thu thập SĐT). Ô trên trang quản lý để trống thì dùng bản mẫu này.
export const CS_MAU = {
  bao_hanh: `Thời hạn bảo hành
- Sản phẩm được bảo hành theo số tháng ghi ở trang sản phẩm (tối đa 6 tháng), tính từ ngày kích hoạt bảo hành trên mini app.
Điều kiện bảo hành
- Sản phẩm lỗi do nhà sản xuất, còn trong thời hạn bảo hành.
- Không bảo hành khi sản phẩm bị rơi vỡ, vào nước, tự ý sửa chữa hoặc dùng sai hướng dẫn.
Cách yêu cầu bảo hành
- Nhắn tin cho shop qua Zalo OA hoặc gọi hotline, gửi kèm ảnh / video lỗi của sản phẩm.`,
  doi_tra: `Đổi trả
- Đổi sản phẩm mới trong 7 ngày kể từ khi nhận hàng nếu sản phẩm lỗi do nhà sản xuất hoặc giao sai sản phẩm.
- Sản phẩm đổi trả cần còn đủ hộp, phụ kiện và quà tặng kèm (nếu có).
- Liên hệ shop qua Zalo OA hoặc hotline để được hướng dẫn đổi trả.`,
  bao_mat: `Thông tin chúng tôi thu thập
- ID Zalo của bạn (để ghi nhận bảo hành, đơn hàng và gửi tin nhắn qua Zalo OA).
- Họ tên, số điện thoại, địa chỉ bạn nhập khi đặt hàng hoặc kích hoạt bảo hành.
Mục đích sử dụng
- Xử lý đơn hàng, giao hàng, kích hoạt và hỗ trợ bảo hành.
- Gửi thông tin đơn hàng, bảo hành và ưu đãi qua Zalo OA (bạn có thể bỏ quan tâm OA bất cứ lúc nào).
Bảo mật
- Thông tin chỉ dùng nội bộ cửa hàng và đơn vị vận chuyển khi giao hàng, không bán hay chia sẻ cho bên khác.
- Muốn xem, sửa hoặc xoá thông tin của bạn, hãy nhắn tin cho shop qua Zalo OA hoặc gọi hotline.`,
};

// Link mở mini app (QR, nút trong tin OA): https://zalo.me/s/<mini app id>/?k=v
export function miniLink(appId, params = {}) {
  if (!appId) return '';
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '' && v !== null)).toString();
  return `https://zalo.me/s/${encodeURIComponent(appId)}/${q ? '?' + q : ''}`;
}

// Checkout SDK: chữ ký HmacSHA256 (hex) bằng Private key của mini app.
export const hmac = (key, data) => crypto.createHmac('sha256', String(key)).update(String(data)).digest('hex');
// Tham số createOrder (docs.zaloplatforms.com …/checkoutSdk/apis/createOrder, đọc 17/12/2026): extradata, method là chuỗi JSON;
// MAC = HmacSHA256(privateKey, các khoá xếp A–Z "k=v" nối "&", giá trị object (item) → JSON.stringify). ref = id đơn chờ.
export function checkoutParams({ ref, tong, ten, so_luong, product_id, method }, key) {
  const params = {
    amount: tong,
    desc: `Đơn hàng ${ten} x${so_luong}`.slice(0, 200),
    item: [{ id: String(product_id), amount: tong }],
    extradata: JSON.stringify({ ref }),
    method: JSON.stringify({ id: method || 'COD', isCustom: false }),
  };
  const dataMac = Object.keys(params).sort()
    .map(k => `${k}=${typeof params[k] === 'object' ? JSON.stringify(params[k]) : params[k]}`).join('&');
  return { ...params, mac: hmac(key, dataMac) };
}

export function mountZalo(app, { db, getPool, requireRole, jsonParser, wrap, ensureBase, pickSale, logOrder, normPhone, parseAddress, utcStr, push }) {
  const admin = requireRole('admin');
  const DATA_DIR = process.env.DATA_DIR || '/home/u422036594/data';
  const IMG_DIR = path.join(DATA_DIR, 'zalo-img');

  let ready = null;
  const ensure = () => (ready ||= ensureNow().catch(e => { ready = null; throw e; }));
  async function ensureNow() {
    await ensureBase();
    // Cài đặt SP trên mini app (SP gốc ở oms_products). hien = 1 mới hiện. chi_nhanh_id = chi nhánh nhận đơn.
    await db(`CREATE TABLE IF NOT EXISTS oms_zalo_sp (
      product_id INT PRIMARY KEY, hien TINYINT NOT NULL DEFAULT 0, chi_nhanh_id INT NOT NULL DEFAULT 1,
      thu_tu INT NOT NULL DEFAULT 0, gia_km BIGINT NOT NULL DEFAULT 0, nhan VARCHAR(40) NOT NULL DEFAULT '',
      ten_hien VARCHAR(255) NOT NULL DEFAULT '', mo_ta TEXT NULL, anh VARCHAR(500) NOT NULL DEFAULT '',
      cap_nhat_at VARCHAR(19) NOT NULL DEFAULT ''
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Ảnh thêm (ngoài ảnh đại diện `anh`): JSON mảng URL, tối đa ANH_MAX ảnh. Thêm 11/12/2026.
    try { await db("ALTER TABLE oms_zalo_sp ADD COLUMN anh_them TEXT NULL"); } catch (e) {}
    // Số tháng bảo hành của SP (0 = không bảo hành, không hiện trong danh sách chọn SP để kích hoạt). Thêm 12/12/2026.
    try { await db("ALTER TABLE oms_zalo_sp ADD COLUMN bh_thang INT NOT NULL DEFAULT 0"); } catch (e) {}
    // Hướng dẫn sử dụng (văn bản) + video (mỗi dòng 1 link YouTube, "Tiêu đề | link"), hiện khi quét QR của SP. Thêm 12/12/2026.
    try { await db("ALTER TABLE oms_zalo_sp ADD COLUMN hdsd MEDIUMTEXT NULL"); } catch (e) {}
    try { await db("ALTER TABLE oms_zalo_sp ADD COLUMN hdsd_video TEXT NULL"); } catch (e) {}
    // Chạy 1 lần (người dùng yêu cầu 12/12/2026): mọi SP đang bán (oms_products.active=1) bảo hành 6 tháng.
    // Thêm dòng oms_zalo_sp cho SP chưa có (hien mặc định 0 → không tự hiện ở cửa hàng). Cờ trong oms_config để
    // lần khởi động sau không ghi đè số tháng admin sửa lại; 2 tiến trình cùng chạy cũng chỉ ghi cùng một giá trị.
    try {
      const [co] = await db("SELECT config_value FROM oms_config WHERE config_key='zalo_bh6_20261212'");
      if (!co) {
        const r = await db(`INSERT INTO oms_zalo_sp (product_id, bh_thang, cap_nhat_at) SELECT id, ${BH_MAX}, ? FROM oms_products WHERE active=1
          ON DUPLICATE KEY UPDATE bh_thang=${BH_MAX}`, [utcStr()]);
        await db("INSERT IGNORE INTO oms_config (config_key, config_value) VALUES ('zalo_bh6_20261212', ?)", [utcStr()]);
        console.log('[zalo] đặt bảo hành 6 tháng cho SP đang bán:', r?.affectedRows ?? r);
      }
    } catch (e) { console.error('[zalo] đặt bảo hành 6 tháng lỗi:', e.message); }
    // Khách đã mở mini app. id_by_oa = ID theo OA (gửi tin OA), có khi mini app đã liên kết OA + khách quan tâm OA.
    await db(`CREATE TABLE IF NOT EXISTS oms_zalo_khach (
      zalo_id VARCHAR(64) PRIMARY KEY, id_by_oa VARCHAR(64) NOT NULL DEFAULT '',
      ten VARCHAR(120) NOT NULL DEFAULT '', avatar VARCHAR(500) NOT NULL DEFAULT '', sdt VARCHAR(20) NOT NULL DEFAULT '',
      quan_tam TINYINT NOT NULL DEFAULT 0, nguon VARCHAR(120) NOT NULL DEFAULT '',
      lan_dau_at VARCHAR(19) NOT NULL, lan_cuoi_at VARCHAR(19) NOT NULL, so_lan_mo INT NOT NULL DEFAULT 1,
      so_don INT NOT NULL DEFAULT 0, ngung_nhan TINYINT NOT NULL DEFAULT 0,
      INDEX idx_oa (id_by_oa), INDEX idx_sdt (sdt)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await db(`CREATE TABLE IF NOT EXISTS oms_zalo_don (
      order_id INT PRIMARY KEY, zalo_id VARCHAR(64) NOT NULL DEFAULT '', product_id INT NOT NULL DEFAULT 0,
      nguon VARCHAR(120) NOT NULL DEFAULT '', at VARCHAR(19) NOT NULL, INDEX idx_zalo (zalo_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Kích hoạt bảo hành (người dùng yêu cầu 12/12/2026): khách quan tâm OA trên trang chủ mini app → 1 dòng / khách / SP.
    // ngay = ngày kích hoạt giờ VN; het_han = ngay + bh_thang của SP lúc kích hoạt. order_id = đơn OMS ghép được (Zalo / SĐT).
    // UNIQUE theo ngày: bấm 2 lần / nhiều tiến trình cùng lúc không ra 2 dòng.
    await db(`CREATE TABLE IF NOT EXISTS oms_zalo_bh (
      id INT AUTO_INCREMENT PRIMARY KEY, zalo_id VARCHAR(64) NOT NULL, product_id INT NOT NULL DEFAULT 0,
      ten_sp VARCHAR(255) NOT NULL DEFAULT '', sdt VARCHAR(20) NOT NULL DEFAULT '', order_id INT NULL,
      nguon VARCHAR(120) NOT NULL DEFAULT '', bh_thang INT NOT NULL DEFAULT 0, ngay VARCHAR(10) NOT NULL,
      het_han VARCHAR(10) NOT NULL DEFAULT '', kich_hoat_at VARCHAR(19) NOT NULL, ghi_chu VARCHAR(500) NOT NULL DEFAULT '',
      UNIQUE KEY uq_ngay (zalo_id, product_id, ngay), INDEX idx_sdt (sdt), INDEX idx_sp (product_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Kết quả gửi tin OA báo kích hoạt ('ok' / lỗi Zalo / '' = chưa gửi)
    try { await db("ALTER TABLE oms_zalo_bh ADD COLUMN tin_oa VARCHAR(300) NOT NULL DEFAULT ''"); } catch (e) {}
    try { await db("ALTER TABLE oms_zalo_bh ADD COLUMN sdt_xac_thuc TINYINT NOT NULL DEFAULT 0"); } catch (e) {}
    // Mã máy (chuỗi ngẫu nhiên mini app tạo, lưu localStorage điện thoại khách): xem "Đơn của tôi" khi Zalo chặn /me
    // với IP ngoài VN (người dùng báo 18/12/2026: đặt đơn xong mở Đơn của tôi báo "Chưa xem được đơn").
    try { await db("ALTER TABLE oms_zalo_don ADD COLUMN may VARCHAR(64) NOT NULL DEFAULT '', ADD INDEX idx_may (may)"); } catch (e) {}
    // Mã giảm giá tặng khi kích hoạt bảo hành: 1 mã / lần kích hoạt mới, khách còn mã chưa dùng (theo Zalo ID hoặc SĐT) thì
    // trả lại mã đó. Dùng 1 lần (dung_at giành bằng UPDATE có điều kiện). het_han = ngày VN cuối cùng dùng được.
    await db(`CREATE TABLE IF NOT EXISTS oms_zalo_ma (
      id INT AUTO_INCREMENT PRIMARY KEY, ma VARCHAR(20) NOT NULL, zalo_id VARCHAR(64) NOT NULL DEFAULT '',
      sdt VARCHAR(20) NOT NULL DEFAULT '', loai VARCHAR(6) NOT NULL DEFAULT 'pt', gia_tri BIGINT NOT NULL DEFAULT 0,
      toi_thieu BIGINT NOT NULL DEFAULT 0, het_han VARCHAR(10) NOT NULL DEFAULT '', bh_id INT NULL,
      tao_at VARCHAR(19) NOT NULL, dung_at VARCHAR(19) NULL, order_id INT NULL,
      UNIQUE KEY uq_ma (ma), KEY k_zalo (zalo_id), KEY k_sdt (sdt)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Checkout SDK: đơn chờ khách xác nhận COD trên trang thanh toán Zalo (17/12/2026). zmp_order_id = orderId của
    // createOrder. trang_thai cho → dang → xong (order_id) / huy (quá 1 ngày). zalo_kq = đã báo Zalo kết quả COD (1 / -1).
    await db(`CREATE TABLE IF NOT EXISTS oms_zalo_tt (
      id INT AUTO_INCREMENT PRIMARY KEY, zmp_order_id VARCHAR(64) NULL, so_tien BIGINT NOT NULL DEFAULT 0, du_lieu TEXT NULL,
      tao_at VARCHAR(19) NOT NULL, trang_thai VARCHAR(6) NOT NULL DEFAULT 'cho', order_id INT NULL, xong_at VARCHAR(19) NULL,
      loi VARCHAR(300) NOT NULL DEFAULT '', zalo_kq VARCHAR(6) NOT NULL DEFAULT '', zalo_kq_at VARCHAR(19) NULL,
      zalo_kq_loi VARCHAR(300) NOT NULL DEFAULT '', UNIQUE KEY uq_zmp (zmp_order_id), KEY k_tt (trang_thai)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Notify của Zalo (khách đã chọn COD), có thể tới trước khi mini app báo mã đơn
    await db(`CREATE TABLE IF NOT EXISTS oms_zalo_tt_nt (
      zmp_order_id VARCHAR(64) PRIMARY KEY, method VARCHAR(30) NOT NULL DEFAULT '', at VARCHAR(19) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Khuyến mại: hiện banner trong mini app (hien, trong hạn) + gửi tin OA
    await db(`CREATE TABLE IF NOT EXISTS oms_zalo_km (
      id INT AUTO_INCREMENT PRIMARY KEY, tieu_de VARCHAR(200) NOT NULL, noi_dung TEXT NULL,
      anh VARCHAR(500) NOT NULL DEFAULT '', product_id INT NOT NULL DEFAULT 0, nut VARCHAR(40) NOT NULL DEFAULT '',
      tu_ngay VARCHAR(10) NOT NULL DEFAULT '', den_ngay VARCHAR(10) NOT NULL DEFAULT '', hien TINYINT NOT NULL DEFAULT 1,
      nguoi VARCHAR(120) NOT NULL DEFAULT '', tao_at VARCHAR(19) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Mỗi lượt gửi khuyến mại: tiến độ ghi dần (trang quản lý đọc lại)
    await db(`CREATE TABLE IF NOT EXISTS oms_zalo_gui (
      id INT AUTO_INCREMENT PRIMARY KEY, km_id INT NOT NULL, nguoi VARCHAR(120) NOT NULL DEFAULT '',
      at VARCHAR(19) NOT NULL, xong_at VARCHAR(19) NULL, trang_thai VARCHAR(10) NOT NULL DEFAULT 'dang',
      tong INT NOT NULL DEFAULT 0, ok INT NOT NULL DEFAULT 0, loi INT NOT NULL DEFAULT 0, chi_tiet MEDIUMTEXT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  }

  // ---------------- Cấu hình (oms_config) ----------------
  const CFG_KEYS = ['zalo_mini_app_id', 'zalo_app_id', 'zalo_app_secret', 'zalo_oa_id', 'zalo_oa_access_token',
    'zalo_oa_refresh_token', 'zalo_oa_token_at', 'zalo_ten_shop', 'zalo_hotline', 'zalo_gioi_thieu',
    'zalo_cs_bao_hanh', 'zalo_cs_doi_tra', 'zalo_cs_bao_mat', // chính sách (trống = CS_MAU)
    'zalo_ma_bh_loai', 'zalo_ma_bh_gia_tri', 'zalo_ma_bh_ngay', 'zalo_ma_bh_toi_thieu', 'zalo_mini_api_key',
    'zalo_checkout_key', 'zalo_checkout_method']; // Checkout SDK: Private key, phương thức (COD / COD_SANDBOX) // quà kích hoạt bảo hành (giá trị 0 = tắt)
  const SECRET = new Set(['zalo_app_secret', 'zalo_oa_access_token', 'zalo_oa_refresh_token', 'zalo_mini_api_key', 'zalo_checkout_key']);
  async function cfg() {
    const rows = await db(`SELECT config_key, config_value FROM oms_config WHERE config_key IN (${CFG_KEYS.map(() => '?').join(',')})`, CFG_KEYS);
    const o = Object.fromEntries(CFG_KEYS.map(k => [k, '']));
    for (const r of rows) o[r.config_key] = r.config_value || '';
    return o;
  }
  const setCfg = (k, v) => db('INSERT INTO oms_config (config_key, config_value) VALUES (?,?) ON DUPLICATE KEY UPDATE config_value=VALUES(config_value)', [k, String(v ?? '')]);

  // ---------------- Gọi Zalo ----------------
  async function zFetch(url, opt = {}) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(url, { ...opt, signal: ctl.signal });
      const txt = await r.text();
      let j; try { j = JSON.parse(txt); } catch { j = { raw: txt.slice(0, 500) }; }
      return { status: r.status, j };
    } finally { clearTimeout(t); }
  }

  // Xác thực khách: access token của khách (getAccessToken ở mini app) → Graph API /me → Zalo ID thật.
  // Không tin zalo_id do mini app tự gửi (ai cũng gửi được) — "Đơn của tôi" có địa chỉ / SĐT.
  // CHƯA KIỂM CHỨNG với Zalo thật: graph.zalo.me/v2.0/me, header access_token (+ appsecret_proof nếu có secret).
  const meCache = new Map();
  let meLoi = ''; // phản hồi lỗi gần nhất của /me (trả về cho mini app để chẩn đoán)
  async function zaloMe(token) {
    token = String(token || '').trim();
    if (!token || token.length > 2000) return null;
    const c = meCache.get(token);
    if (c && c.exp > Date.now()) return c.me;
    const { zalo_app_secret: sec } = await cfg();
    const headers = { access_token: token };
    if (sec) headers.appsecret_proof = crypto.createHmac('sha256', sec).update(token).digest('hex');
    const { j } = await zFetch('https://graph.zalo.me/v2.0/me?fields=id,name,picture', { headers });
    if (!j?.id) { console.warn('[Zalo] /me lỗi:', JSON.stringify(j).slice(0, 300)); meLoi = JSON.stringify(j).slice(0, 200); return null; }
    const me = { id: String(j.id), name: j.name || '', avatar: j.picture?.data?.url || '' };
    meCache.set(token, { me, exp: Date.now() + 10 * 60000 });
    if (meCache.size > 5000) meCache.delete(meCache.keys().next().value);
    return me;
  }

  // Token SĐT (getPhoneNumber) → số. Mỗi token dùng 1 lần, hạn 2 phút (theo zmp-sdk 2.54).
  // CHƯA KIỂM CHỨNG: GET graph.zalo.me/v2.0/me/info, header access_token (của khách) + code (token SĐT) + secret_key.
  async function zaloPhone(accessToken, code) {
    const { zalo_app_secret: sec } = await cfg();
    if (!sec) return { loi: 'chưa nhập Zalo App Secret Key ở Cấu hình' };
    if (!accessToken || !code) return { loi: 'thiếu access token / token SĐT' };
    const { j } = await zFetch('https://graph.zalo.me/v2.0/me/info', { headers: { access_token: accessToken, code, secret_key: sec } });
    const n = j?.data?.number;
    if (!n) console.warn('[Zalo] đổi token SĐT lỗi:', JSON.stringify(j).slice(0, 300));
    return n ? { sdt: normPhone(n) } : { loi: 'Zalo me/info: ' + JSON.stringify(j).slice(0, 200) };
  }

  // Zalo chặn graph.zalo.me/me + /me/info với IP ngoài Việt Nam (lỗi -501 "Personal information is limited due to IP
  // address not inside Vietnam", gặp thật 12/12/2026: máy chủ Hostinger 145.79.14.208). API OA (openapi.zalo.me) vẫn gọi được.
  // khachOf: /me được thì dùng; không thì tra ID theo OA (X-Zalo-Oa, có khi mini app liên kết OA) qua API OA
  // user/detail (CHƯA KIỂM CHỨNG với Zalo thật: v3.0/oa/user/detail?data={"user_id"}, trả user_id_by_app, display_name,
  // user_is_follower); vẫn không được và cho phép (chiXacThuc = false) thì tin ID mini app gửi (X-Zalo-Uid).
  // Chỉ "Đơn của tôi" (có địa chỉ) bắt buộc xác thực; bảo hành / ghi khách thì không (dữ liệu ít nhạy cảm, mục đích chính là quan tâm OA).
  const oaUserCache = new Map();
  async function oaUser(idByOA) {
    const c = oaUserCache.get(idByOA);
    if (c && c.exp > Date.now()) return c.u;
    let u = null;
    try {
      const url = 'https://openapi.zalo.me/v3.0/oa/user/detail?data=' + encodeURIComponent(JSON.stringify({ user_id: idByOA }));
      let r = await zFetch(url, { headers: { access_token: await oaToken() } });
      if (r.j?.error === -216 || r.j?.error === -124) r = await zFetch(url, { headers: { access_token: await oaToken(true) } });
      const d = r.j?.data;
      if (!r.j?.error && d && String(d.user_id || '') === idByOA) u = d;
      else console.warn('[Zalo] OA user/detail lỗi:', JSON.stringify(r.j).slice(0, 300));
    } catch (e) { console.warn('[Zalo] OA user/detail lỗi:', e.message); }
    oaUserCache.set(idByOA, { u, exp: Date.now() + (u ? 10 : 1) * 60000 });
    if (oaUserCache.size > 5000) oaUserCache.delete(oaUserCache.keys().next().value);
    return u;
  }
  // Mã máy hợp lệ: 24–64 ký tự ngẫu nhiên (không đoán được) → chỉ máy đã đặt đơn mới xem được đơn đó
  const mayOf = req => { const m = String(req.get('X-Zalo-May') || '').trim(); return /^[A-Za-z0-9_-]{24,64}$/.test(m) ? m : ''; };
  const hdr = (req, k) => String(req.get(k) || req.body?.[k.toLowerCase().replace('x-zalo-', 'zalo_')] || '').trim().slice(0, 64);
  async function khachOf(req, token, { chiXacThuc = false } = {}) {
    const me = token ? await zaloMe(token) : null;
    if (me) return { ...me, cach: 'graph' };
    const oa = hdr(req, 'X-Zalo-Oa') || String(req.body?.id_by_oa || '').trim().slice(0, 64);
    const uid = hdr(req, 'X-Zalo-Uid');
    if (oa) {
      const u = await oaUser(oa);
      if (u) {
        const byApp = String(u.user_id_by_app || '');
        if (!chiXacThuc || byApp) return { id: byApp || uid || 'oa:' + oa, name: u.display_name || '', avatar: u.avatar || '',
          id_by_oa: oa, quan_tam: u.user_is_follower === undefined ? null : !!u.user_is_follower, cach: 'oa' };
      }
    }
    if (chiXacThuc || !(uid || oa)) return null;
    return { id: uid || 'oa:' + oa, name: '', avatar: '', id_by_oa: oa, cach: 'tu_khai' };
  }

  // Access token OA (gửi tin). Hết hạn ~25 giờ; refresh token dùng 1 lần → nhiều tiến trình làm mới cùng lúc sẽ
  // làm hỏng nhau, nên giành khoá MySQL GET_LOCK. Làm mới khi token > 20 giờ hoặc Zalo báo token sai.
  // CHƯA KIỂM CHỨNG: POST oauth.zaloapp.com/v4/oa/access_token, header secret_key, form refresh_token/app_id/grant_type.
  async function oaToken(force = false) {
    let c = await cfg();
    const tuoi = Date.now() - (Number(c.zalo_oa_token_at) || 0);
    if (c.zalo_oa_access_token && !force && tuoi < 20 * 3600000) return c.zalo_oa_access_token;
    if (!c.zalo_oa_refresh_token || !c.zalo_app_id || !c.zalo_app_secret) {
      if (c.zalo_oa_access_token) return c.zalo_oa_access_token;
      throw new Error('Chưa có access token / refresh token OA (tab Cấu hình)');
    }
    const conn = await getPool().getConnection();
    try {
      const [[lk]] = await conn.query("SELECT GET_LOCK('oms_zalo_oa_refresh', 20) AS ok");
      if (!lk?.ok) throw new Error('Đang có tiến trình khác làm mới token OA, thử lại sau');
      c = await cfg(); // tiến trình khác có thể vừa làm mới xong
      if (c.zalo_oa_access_token && Date.now() - (Number(c.zalo_oa_token_at) || 0) < 60000) return c.zalo_oa_access_token;
      const body = new URLSearchParams({ refresh_token: c.zalo_oa_refresh_token, app_id: c.zalo_app_id, grant_type: 'refresh_token' });
      const { j } = await zFetch('https://oauth.zaloapp.com/v4/oa/access_token', {
        method: 'POST', headers: { secret_key: c.zalo_app_secret, 'Content-Type': 'application/x-www-form-urlencoded' }, body });
      if (!j?.access_token) throw new Error('Làm mới token OA lỗi: ' + JSON.stringify(j).slice(0, 300));
      await setCfg('zalo_oa_access_token', j.access_token);
      if (j.refresh_token) await setCfg('zalo_oa_refresh_token', j.refresh_token);
      await setCfg('zalo_oa_token_at', Date.now());
      return j.access_token;
    } finally {
      try { await conn.query("SELECT RELEASE_LOCK('oms_zalo_oa_refresh')"); } catch {}
      conn.release();
    }
  }
  // loai: 'promotion' (tin truyền thông) | 'cs' (tin tư vấn, gửi khách vừa tương tác với OA)
  async function oaSend(body, loai = 'promotion') {
    const url = `https://openapi.zalo.me/v3.0/oa/message/${loai}`;
    const call = async tk => zFetch(url, { method: 'POST', headers: { access_token: tk, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let r = await call(await oaToken());
    if (r.j?.error === -216 || r.j?.error === -124) r = await call(await oaToken(true)); // token sai / hết hạn → làm mới 1 lần
    return r.j;
  }

  // ---------------- Webhook Zalo Mini App (bắt buộc khi gửi duyệt, 12/12/2026) ----------------
  // Zalo POST {event, appId, userId, timestamp, …}, header X-ZEvent-Signature = sha256(giá trị các trường xếp theo tên A–Z
  // nối liền + API key của mini app) (docs.zaloplatforms.com …/webhook/verifysignature, đọc 12/12/2026). Có API key ở tab
  // Cấu hình thì sai chữ ký → 401; chưa có thì vẫn nhận (ghi log).
  // user.revoke.consent = khách rút lại sự đồng ý → xoá dữ liệu khách (oms_zalo_khach), bỏ liên kết Zalo ở đơn / bảo hành.
  // Đơn OMS + SĐT trong phiếu bảo hành giữ lại (chứng từ bán hàng, bảo hành) — ghi trong điều khoản sử dụng.
  // userId = ID người dùng theo mini app (như zalo_id lưu khi khách mở app). Chưa nhận bản tin thật.
  app.post('/oms/zalo/webhook', jsonParser, wrap(async (req, res) => {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const c = await cfg().catch(() => ({}));
    const key = c.zalo_mini_api_key || '';
    let ky = 'không kiểm tra (chưa có API key)';
    if (key) {
      const content = Object.keys(b).sort().map(k => (b[k] !== null && typeof b[k] === 'object' ? JSON.stringify(b[k]) : String(b[k]))).join('');
      const sig = crypto.createHash('sha256').update(content + key).digest('hex');
      const got = String(req.get('X-ZEvent-Signature') || '').toLowerCase();
      if (got !== sig) {
        await setCfg('zalo_webhook_last', JSON.stringify({ at: utcStr(), loi: 'sai chữ ký', body: b }).slice(0, 4000)).catch(() => {});
        return res.status(401).json({ error: 'invalid signature' });
      }
      ky = 'đúng';
    }
    let kq = '';
    if (b.event === 'user.revoke.consent' && b.userId) {
      await ensure();
      const uid = String(b.userId).slice(0, 64);
      const [k] = await db('SELECT id_by_oa FROM oms_zalo_khach WHERE zalo_id=?', [uid]);
      const a = await db('DELETE FROM oms_zalo_khach WHERE zalo_id=?', [uid]);
      const d = await db("UPDATE oms_zalo_don SET zalo_id='' WHERE zalo_id=?", [uid]);
      // zalo_id thuộc UNIQUE (zalo_id, product_id, ngay) → đổi sang mã không lần ngược được, không để trống
      const h = 'xoa:' + crypto.createHash('sha256').update(uid).digest('hex').slice(0, 20);
      const bh = await db('UPDATE oms_zalo_bh SET zalo_id=? WHERE zalo_id=?', [h, uid]);
      kq = `xoá khách ${a?.affectedRows ?? 0}, bỏ liên kết đơn ${d?.affectedRows ?? 0}, bảo hành ${bh?.affectedRows ?? 0}${k?.id_by_oa ? ' (có ID OA)' : ''}`;
      console.log('[zalo] webhook rút lại đồng ý:', kq);
    }
    await setCfg('zalo_webhook_last', JSON.stringify({ at: utcStr(), chu_ky: ky, body: b, kq }).slice(0, 4000)).catch(() => {});
    res.json({ ok: true });
  }));

  // ---------------- API công khai cho mini app ----------------
  app.use('/oms/zalo', (req, res, next) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Headers', 'Content-Type, X-Zalo-Token, X-Zalo-Uid, X-Zalo-Oa, X-Zalo-May');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  const ANH_MAX = 8;
  const anhThem = v => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a.map(String).filter(u => /^https?:\/\//.test(u)) : []; } catch { return []; } };
  const vnDay = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  async function spList(onlyId) {
    return db(`SELECT p.id, p.ten_sp, p.gia_ban, p.mo_ta, p.hinh_anh, p.danh_muc,
        z.ten_hien, z.mo_ta AS z_mo_ta, z.anh, z.anh_them, z.gia_km, z.nhan, z.thu_tu, z.chi_nhanh_id
      FROM oms_zalo_sp z JOIN oms_products p ON p.id=z.product_id
      WHERE z.hien=1 AND p.active=1${onlyId ? ' AND p.id=?' : ''} ORDER BY z.thu_tu, p.ten_sp`, onlyId ? [onlyId] : []);
  }
  // mo_ta chỉ lấy mô tả riêng của mini app: mo_ta ở bảng Sản phẩm OMS là ghi chú nội bộ (vd "QL: Admin").
  const spOut = p => {
    const anh = p.anh || p.hinh_anh || '';
    return {
      id: p.id, ten: p.ten_hien || p.ten_sp, gia_goc: Number(p.gia_ban) || 0, gia: giaOf(p),
      anh, anh_ds: [...new Set([anh, ...anhThem(p.anh_them)].filter(Boolean))].slice(0, ANH_MAX),
      mo_ta: p.z_mo_ta || '', danh_muc: p.danh_muc || '', nhan: p.nhan || '',
    };
  };

  app.get('/oms/zalo/api/shop', wrap(async (req, res) => {
    if (!getPool()) return res.status(503).json({ error: 'Chưa cấu hình' });
    await ensure();
    const c = await cfg(), d = vnDay();
    const km = await db(`SELECT id, tieu_de, noi_dung, anh, product_id FROM oms_zalo_km
      WHERE hien=1 AND (tu_ngay='' OR tu_ngay<=?) AND (den_ngay='' OR den_ngay>=?) ORDER BY id DESC LIMIT 10`, [d, d]);
    res.set('Cache-Control', 'no-store').json({
      ten_shop: c.zalo_ten_shop, hotline: c.zalo_hotline, gioi_thieu: c.zalo_gioi_thieu, oa_id: c.zalo_oa_id,
      khuyen_mai: km, san_pham: (await spList()).map(spOut), sp_qr: (await spQr()).map(spQrOut),
      chinh_sach: { bao_hanh: c.zalo_cs_bao_hanh || CS_MAU.bao_hanh, doi_tra: c.zalo_cs_doi_tra || CS_MAU.doi_tra, bao_mat: c.zalo_cs_bao_mat || CS_MAU.bao_mat },
      qua_bh: quaCfg(c),
    });
  }));

  // ---------------- Bảo hành + hướng dẫn sử dụng ----------------
  // QR in trên hộp mở ?bh=<id SP>: trang có nút Kích hoạt bảo hành + Hướng dẫn sử dụng của SP.
  // SP dùng được cho QR: có số tháng bảo hành hoặc có hướng dẫn sử dụng (kể cả SP không hiện ở cửa hàng).
  async function spQr(onlyId) {
    return db(`SELECT p.id, p.ten_sp, p.hinh_anh, z.ten_hien, z.anh, z.bh_thang, z.hdsd, z.hdsd_video
      FROM oms_products p JOIN oms_zalo_sp z ON z.product_id=p.id
      WHERE (z.bh_thang>0 OR IFNULL(z.hdsd,'')<>'' OR IFNULL(z.hdsd_video,'')<>'') AND p.active=1${onlyId ? ' AND p.id=?' : ''}
      ORDER BY z.thu_tu, p.ten_sp`, onlyId ? [onlyId] : []);
  }
  const spQrOut = p => ({ id: p.id, ten: p.ten_hien || p.ten_sp, anh: p.anh || p.hinh_anh || '', bh_thang: Math.min(BH_MAX, Number(p.bh_thang) || 0),
    hdsd: p.hdsd || '', video: parseVideos(p.hdsd_video) });

  // Cài đặt quà kích hoạt bảo hành (null = tắt)
  function quaCfg(c) {
    const gt = Math.round(Number(c.zalo_ma_bh_gia_tri) || 0);
    if (gt <= 0) return null;
    const loai = c.zalo_ma_bh_loai === 'tien' ? 'tien' : 'pt';
    return { loai, gia_tri: loai === 'pt' ? Math.min(100, gt) : gt, ngay: Math.max(1, Math.round(Number(c.zalo_ma_bh_ngay) || 30)),
      toi_thieu: Math.max(0, Math.round(Number(c.zalo_ma_bh_toi_thieu) || 0)) };
  }
  const ngayCong = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  const maOut = m => ({ ma: m.ma, loai: m.loai, gia_tri: Number(m.gia_tri), toi_thieu: Number(m.toi_thieu), het_han: m.het_han,
    da_dung: !!m.dung_at, mo_ta: moTaGiam(m) });
  // Tặng mã khi kích hoạt bảo hành mới. Còn mã chưa dùng, còn hạn (cùng Zalo ID hoặc SĐT) → trả mã đó, không tạo thêm.
  async function tangMa(zaloId, sdt, bhId) {
    const q = quaCfg(await cfg());
    if (!q) return null;
    const d = vnDay();
    const [cu] = await db(`SELECT * FROM oms_zalo_ma WHERE dung_at IS NULL AND het_han>=? AND (zalo_id=? OR (sdt<>'' AND sdt=?))
      ORDER BY id DESC LIMIT 1`, [d, zaloId, sdt || '']);
    if (cu) return { ...cu, cu: true };
    for (let i = 0; i < 5; i++) {
      const ma = taoMa();
      try {
        await db(`INSERT INTO oms_zalo_ma (ma, zalo_id, sdt, loai, gia_tri, toi_thieu, het_han, bh_id, tao_at) VALUES (?,?,?,?,?,?,?,?,?)`,
          [ma, zaloId, sdt || '', q.loai, q.gia_tri, q.toi_thieu, ngayCong(d, q.ngay - 1), bhId || null, utcStr()]);
        const [m] = await db('SELECT * FROM oms_zalo_ma WHERE ma=?', [ma]);
        return m || null;
      } catch (e) { if (!/Duplicate/i.test(e.message)) throw e; }
    }
    return null;
  }
  // Kiểm tra mã cho 1 đơn: chưa dùng, còn hạn, của khách này (Zalo ID hoặc SĐT đặt hàng), đủ tiền tối thiểu.
  async function kiemMa(maStr, { zaloId, sdt, tong }) {
    const ma = String(maStr || '').trim().toUpperCase().slice(0, 20);
    if (!ma) return { loi: 'Chưa nhập mã' };
    const [m] = await db('SELECT * FROM oms_zalo_ma WHERE ma=?', [ma]);
    if (!m) return { loi: 'Mã giảm giá không đúng' };
    if (m.dung_at) return { loi: 'Mã này đã được dùng' };
    if (m.het_han && m.het_han < vnDay()) return { loi: 'Mã đã hết hạn' };
    if (sdt !== undefined && !(zaloId && m.zalo_id === zaloId) && !(m.sdt && m.sdt === sdt)) return { loi: 'Mã này không thuộc tài khoản Zalo / số điện thoại đặt hàng' };
    const r = tinhGiam(m, tong);
    return r.loi ? { loi: r.loi } : { m, giam: r.giam };
  }

  // Đơn OMS của khách: đơn đặt qua mini app cùng SP, không có thì đơn cùng SĐT đã gửi đi (Đang ship / Ship thành công)
  // trong 1 năm có tên SP khớp. Không gắn SP (QR chung) → đơn mới nhất của SĐT.
  async function timDonBh(zaloId, sp, sdt) {
    const tu = utcStr(Date.now() - 365 * 86400000);
    const TT = "o.trang_thai IN ('Đang ship','Ship thành công')";
    if (sp) {
      const [z] = await db(`SELECT o.id, o.san_pham, o.ngay_ve FROM oms_zalo_don z JOIN oms_orders o ON o.id=z.order_id
        WHERE z.zalo_id=? AND z.product_id=? AND o.ngay_ve>=? AND ${TT} ORDER BY o.id DESC LIMIT 1`, [zaloId, sp.id, tu]);
      if (z) return z;
    }
    if (!sdt) return null;
    const ds = await db(`SELECT o.id, o.san_pham, o.ngay_ve FROM oms_orders o WHERE o.sdt_norm=? AND o.ngay_ve>=? AND ${TT}
      ORDER BY o.id DESC LIMIT 30`, [sdt, tu]);
    return (sp ? ds.find(d => khopTenSp(d.san_pham, sp.ten_sp, sp.ten_hien)) : ds[0]) || null;
  }
  const vnDate = utc => (utc ? new Date(new Date(String(utc).replace(' ', 'T') + 'Z').getTime() + 7 * 3600000).toISOString().slice(0, 10) : '');
  const bhOut = r => ({ id: r.id, product_id: r.product_id, ten_sp: r.ten_sp, ngay: r.ngay, het_han: r.het_han,
    bh_thang: r.bh_thang, order_id: r.sdt_xac_thuc ? (r.order_id || null) : null, anh: r.anh || '' });
  const bhCuaKhach = zaloId => db(`SELECT b.*, IFNULL(NULLIF(z.anh,''), p.hinh_anh) AS anh FROM oms_zalo_bh b
    LEFT JOIN oms_zalo_sp z ON z.product_id=b.product_id LEFT JOIN oms_products p ON p.id=b.product_id
    WHERE b.zalo_id=? ORDER BY b.id DESC LIMIT 50`, [zaloId]);

  // Kích hoạt: mini app gọi sau khi khách quan tâm OA + cho phép chia sẻ SĐT (phone_token, SĐT chính chủ do Zalo cấp).
  // Khách từ chối chia sẻ → tự gõ sdt (không xác thực: vẫn ghép đơn cho shop xem, nhưng không trả / nhắn chi tiết đơn).
  // Xong → tin tư vấn OA tới khách (id_by_oa) báo đơn đã được kích hoạt.
  app.post('/oms/zalo/api/bao-hanh', jsonParser, wrap(async (req, res) => {
    if (!getPool()) return res.status(503).json({ error: 'Chưa cấu hình' });
    await ensure();
    const b = req.body || {};
    const me = await khachOf(req, b.access_token);
    if (!me) return res.status(401).json({ error: 'Không lấy được tài khoản Zalo, vui lòng mở lại mini app trong Zalo' });
    const pid = Number(b.product_id) || 0;
    let sp = null;
    if (pid) { [sp] = await spQr(pid); if (!sp) return res.status(404).json({ error: 'Sản phẩm này chưa được cài bảo hành' }); }

    let sdt = '', xacThuc = false, loiSdt = '';
    if (b.phone_token) {
      const ph = await zaloPhone(b.access_token, String(b.phone_token));
      if (ph.sdt) { sdt = ph.sdt; xacThuc = true; } else loiSdt = ph.loi || '';
    }
    if (!sdt && String(b.sdt || '').trim()) {
      sdt = normPhone(b.sdt);
      if (!/^0\d{9}$/.test(sdt)) return res.status(400).json({ error: 'Số điện thoại không hợp lệ', can_sdt: true });
    }
    if (!sdt) return res.status(400).json({ error: 'Cần số điện thoại mua hàng để đối chiếu đơn', can_sdt: true, ...(loiSdt ? { loi_sdt: loiSdt } : {}) });

    const now = utcStr(), ngay = vnDay(), nguon = String(b.nguon || '').slice(0, 120), idByOA = me.id_by_oa || String(b.id_by_oa || '').slice(0, 64);
    // SĐT chính chủ ghi đè SĐT cũ của khách; SĐT tự gõ chỉ điền khi trống
    await db(`INSERT INTO oms_zalo_khach (zalo_id, id_by_oa, ten, avatar, sdt, quan_tam, nguon, lan_dau_at, lan_cuoi_at)
      VALUES (?,?,?,?,?,1,?,?,?) ON DUPLICATE KEY UPDATE id_by_oa=IF(VALUES(id_by_oa)<>'', VALUES(id_by_oa), id_by_oa),
        sdt=${xacThuc ? 'VALUES(sdt)' : "IF(sdt='', VALUES(sdt), sdt)"}, quan_tam=1, lan_cuoi_at=VALUES(lan_cuoi_at)`,
      [me.id, idByOA, me.name || '', me.avatar || '', sdt, nguon, now, now]);

    const don = await timDonBh(me.id, sp, sdt);
    // QR chung: lấy SP theo tên trong đơn (để có số tháng bảo hành)
    if (!sp && don) sp = (await spQr()).find(p => khopTenSp(don.san_pham, p.ten_sp, p.ten_hien)) || null;
    const spId = sp ? sp.id : 0, tenSp = sp ? (sp.ten_hien || sp.ten_sp) : (don?.san_pham || '');
    const thang = sp ? Math.min(BH_MAX, Number(sp.bh_thang) || 0) : 0;

    let [row] = await db(`SELECT * FROM oms_zalo_bh WHERE zalo_id=? AND product_id=? AND (het_han='' OR het_han>=?)
      ORDER BY id DESC LIMIT 1`, [me.id, spId, ngay]);
    let guiTin = false, moi = false;
    if (row) {
      // Đã kích hoạt trước đó: lần trước chưa ghép đơn mà nay ghép được → cập nhật + nhắn lại
      if (!row.order_id && don) {
        await db('UPDATE oms_zalo_bh SET order_id=?, sdt=?, sdt_xac_thuc=GREATEST(sdt_xac_thuc, ?) WHERE id=?', [don.id, sdt, xacThuc ? 1 : 0, row.id]);
        Object.assign(row, { order_id: don.id, sdt, sdt_xac_thuc: row.sdt_xac_thuc || (xacThuc ? 1 : 0) });
        guiTin = true;
      }
    } else {
      await db(`INSERT IGNORE INTO oms_zalo_bh (zalo_id, product_id, ten_sp, sdt, order_id, nguon, bh_thang, ngay, het_han, kich_hoat_at, sdt_xac_thuc)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [me.id, spId, tenSp.slice(0, 255), sdt, don?.id || null, nguon, thang, ngay, hetHanBh(ngay, thang), now, xacThuc ? 1 : 0]);
      [row] = await db('SELECT * FROM oms_zalo_bh WHERE zalo_id=? AND product_id=? AND ngay=?', [me.id, spId, ngay]);
      guiTin = true; moi = true;
      if (don) logOrder(don.id, 'Zalo Mini App', 'Kích hoạt bảo hành',
        `${tenSp}${thang ? ` · ${thang} tháng, hết hạn ${hetHanBh(ngay, thang)}` : ''} · SĐT ${xacThuc ? 'Zalo xác thực' : 'khách tự nhập'}`);
    }

    const donOut = don && xacThuc ? { id: don.id, san_pham: don.san_pham, ngay: vnDate(don.ngay_ve) } : null;
    let qua = null;
    if (moi && row) { try { qua = await tangMa(me.id, sdt, row.id); } catch (e) { console.error('[Zalo] tặng mã lỗi:', e.message); } }
    const noiDung = tinBh({ tenSp, don: donOut || (don ? { id: 0 } : null), thang, hetHan: row?.het_han, xacThuc, sdt })
      + (qua ? `\n🎁 Quà tặng: mã ${qua.ma} ${moTaGiam(qua)} khi mua hàng trên mini app, dùng đến ngày ${ngayVN(qua.het_han)}.` : '');
    let tinOa = '';
    if (guiTin && row) {
      if (!idByOA) tinOa = 'không có ID theo OA (mini app chưa liên kết OA?)';
      else {
        try {
          const j = await oaSend({ recipient: { user_id: idByOA }, message: { text: noiDung } }, 'cs');
          tinOa = j?.error ? `Zalo ${j.error}: ${j.message || ''}` : 'ok';
        } catch (e) { tinOa = e.message; }
      }
      await db('UPDATE oms_zalo_bh SET tin_oa=? WHERE id=?', [tinOa.slice(0, 300), row.id]);
    }
    res.json({
      ok: true, bao_hanh: row ? bhOut(row) : null, don: donOut, xac_thuc: xacThuc, tim_thay: xacThuc ? !!don : null,
      noi_dung: noiDung, tin_oa: tinOa, tim_thay_don: !!don, ma: qua ? maOut(qua) : null, ds: (await bhCuaKhach(me.id)).map(bhOut),
    });
  }));

  app.get('/oms/zalo/api/bao-hanh-cua-toi', wrap(async (req, res) => {
    await ensure();
    const me = await khachOf(req, req.get('X-Zalo-Token'));
    if (!me) return res.status(401).json({ error: 'Không lấy được tài khoản Zalo' });
    res.json((await bhCuaKhach(me.id)).map(bhOut));
  }));

  // Khách mở app: ghi nhận (Zalo ID lấy từ access token, không tin id mini app gửi). phone_token → SĐT.
  app.post('/oms/zalo/api/khach', jsonParser, wrap(async (req, res) => {
    await ensure();
    const b = req.body || {};
    const me = await khachOf(req, b.access_token);
    if (!me) return res.status(401).json({ error: 'Không lấy được tài khoản Zalo' });
    const now = utcStr();
    const ph = b.phone_token ? await zaloPhone(b.access_token, String(b.phone_token)) : {};
    const sdt = ph.sdt || '';
    const ten = String(b.ten || me.name || '').slice(0, 120), avatar = String(b.avatar || me.avatar || '').slice(0, 500);
    const idByOA = me.id_by_oa || String(b.id_by_oa || '').slice(0, 64), nguon = String(b.nguon || '').slice(0, 120);
    const quanTam = me.quan_tam != null ? (me.quan_tam ? 1 : 0) : b.quan_tam === undefined ? null : (b.quan_tam ? 1 : 0);
    await db(`INSERT INTO oms_zalo_khach (zalo_id, id_by_oa, ten, avatar, sdt, quan_tam, nguon, lan_dau_at, lan_cuoi_at)
      VALUES (?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE
        id_by_oa=IF(VALUES(id_by_oa)<>'', VALUES(id_by_oa), id_by_oa), ten=IF(VALUES(ten)<>'', VALUES(ten), ten),
        avatar=IF(VALUES(avatar)<>'', VALUES(avatar), avatar), sdt=IF(VALUES(sdt)<>'', VALUES(sdt), sdt),
        quan_tam=${quanTam === null ? 'quan_tam' : 'VALUES(quan_tam)'}, lan_cuoi_at=VALUES(lan_cuoi_at),
        so_lan_mo=so_lan_mo+${b.mo_app ? 1 : 0}`,
      [me.id, idByOA, ten, avatar, sdt, quanTam ?? 0, nguon, now, now]);
    const [k] = await db('SELECT sdt FROM oms_zalo_khach WHERE zalo_id=?', [me.id]);
    res.json({ ok: true, sdt: (b.phone_token ? sdt : k?.sdt) || '', ...(ph.loi ? { loi_sdt: ph.loi } : {}) });
  }));

  // Đặt hàng: 1 SP / đơn (như đơn Ladipage). Bấm 2 lần / gửi lại trong 10 phút cùng SĐT + SP → trả đơn cũ.
  // Đơn Zalo ghi NV marketing = Admin (người dùng chọn 11/12/2026); báo cáo coi 'Admin' và trống như nhau.
  const NV_ZALO = 'Admin';
  const rate = new Map(); // ip → [thời điểm]; giới hạn 10 đơn / giờ / IP (mỗi tiến trình)
  app.post('/oms/zalo/api/dat-hang', jsonParser, wrap(async (req, res) => {
    if (!getPool()) return res.status(503).json({ error: 'Chưa cấu hình' });
    await ensure();
    const b = req.body || {};
    const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
    const ts = (rate.get(ip) || []).filter(t => t > Date.now() - 3600000);
    if (ts.length >= 10) return res.status(429).json({ error: 'Bạn đặt quá nhiều đơn, vui lòng gọi hotline' });
    const v = checkDatHang(b, normPhone);
    if (v.error) return res.status(400).json({ error: v.error });
    const [p] = await spList(Number(b.product_id) || 0);
    if (!p) return res.status(404).json({ error: 'Sản phẩm không còn bán' });
    const me = await khachOf(req, b.access_token);
    const nguon = String(b.nguon || '').slice(0, 120);
    const ten = p.ten_hien || p.ten_sp, gia = giaOf(p), cn = Number(p.chi_nhanh_id) || 1;

    const [dup] = await db(`SELECT o.id FROM oms_orders o JOIN oms_zalo_don z ON z.order_id=o.id
      WHERE o.sdt_norm=? AND z.product_id=? AND o.ngay_ve>=? ORDER BY o.id DESC LIMIT 1`, [v.sdt, p.id, utcStr(Date.now() - 10 * 60000)]);
    if (dup) return res.json({ ok: true, id: dup.id, trung: true });

    // Mã giảm giá: kiểm tra rồi giành (UPDATE … dung_at IS NULL) trước khi tạo đơn; tạo đơn lỗi thì trả mã lại
    let maDung = null, giam = 0;
    if (String(b.ma_giam || '').trim()) {
      const k = await kiemMa(b.ma_giam, { zaloId: me?.id || '', sdt: v.sdt, tong: gia * v.so_luong });
      if (k.loi) return res.status(400).json({ error: k.loi, loi_ma: true });
      const u = await db('UPDATE oms_zalo_ma SET dung_at=? WHERE id=? AND dung_at IS NULL', [utcStr(), k.m.id]);
      if (!u?.affectedRows) return res.status(400).json({ error: 'Mã này đã được dùng', loi_ma: true });
      maDung = k.m; giam = k.giam;
    }
    ts.push(Date.now()); rate.set(ip, ts);

    // Checkout SDK (bắt buộc từ khi Zalo duyệt mini app có mua bán, 17/12/2026): có Private key thì KHÔNG tạo đơn ngay.
    // Lưu đơn chờ (oms_zalo_tt) + trả tham số createOrder đã ký MAC → mini app mở trang thanh toán Zalo (COD) →
    // Zalo gọi Notify URL khi khách chọn COD → tạo đơn OMS (hoanTatTt). Chưa có key thì tạo đơn ngay như trước.
    const ck = await ckCfg();
    const tong = gia * v.so_luong - giam;
    if (ck.key && tong > 0) {
      const du = { v, product_id: p.id, me_id: me?.id || '', me_ten: me?.name || '', nguon, ma_id: maDung?.id || null, giam, may: mayOf(req) };
      let t;
      try {
        t = await db('INSERT INTO oms_zalo_tt (so_tien, du_lieu, tao_at) VALUES (?,?,?)', [tong, JSON.stringify(du), utcStr()]);
      } catch (e) {
        if (maDung) await db('UPDATE oms_zalo_ma SET dung_at=NULL WHERE id=?', [maDung.id]).catch(() => {});
        throw e;
      }
      const params = checkoutParams({ ref: t.insertId, tong, ten, so_luong: v.so_luong, product_id: p.id, method: ck.method }, ck.key);
      return res.status(201).json({ ok: true, checkout: params, ref: t.insertId, giam, tong_tien: tong });
    }
    const id = await taoDonZalo({ v, p, me, nguon, maDung, giam, may: mayOf(req) });
    res.status(201).json({ ok: true, id, giam, tong_tien: tong });
  }));

  // Tạo đơn OMS từ dữ liệu đặt hàng (đặt thẳng, hoặc sau khi Checkout SDK báo khách chọn COD). maDung đã được giành.
  async function taoDonZalo({ v, p, me, nguon, maDung, giam, zmpOrderId, may = '' }) {
    const ten = p.ten_hien || p.ten_sp, gia = giaOf(p), cn = Number(p.chi_nhanh_id) || 1;
    const now = utcStr(), addr = parseAddress(v.dia_chi);
    const ghiChu = [v.ghi_chu, Number(p.gia_km) > 0 && gia < Number(p.gia_ban) ? `Giá KM Zalo ${gia.toLocaleString('vi-VN')}đ (gốc ${Number(p.gia_ban).toLocaleString('vi-VN')}đ)` : '',
      maDung ? `Mã giảm giá ${maDung.ma} (${moTaGiam(maDung)}): -${giam.toLocaleString('vi-VN')}đ` : '']
      .filter(Boolean).join(' · ');
    let r;
    try {
      r = await db(`INSERT INTO oms_orders
        (ngay_ve, nv_marketing, ten_kh, sdt, dia_chi_full, tinh, quan, phuong, dia_chi, trang_thai, san_pham, so_luong, gia_ban, giam_gia, tong_tien,
         utm_source, utm_campaign, ghi_chu, tin_nhan_goc, nguon_du_lieu, chi_nhanh_id, sdt_norm)
        VALUES (?,?,?,?,?,?,?,?,?,'Đơn mới',?,?,?,?,?,?,?,?,?,?,?,?)`,
        [now, NV_ZALO, v.ten, v.sdt, v.dia_chi, addr.tinh, addr.quan, addr.phuong, addr.diaChi, ten, v.so_luong, gia, giam, gia * v.so_luong - giam,
         'zalo_mini_app', nguon, ghiChu, `Zalo Mini App${me ? ' · Zalo: ' + (me.name || me.id) : ''}${nguon ? ' · QR: ' + nguon : ''}${zmpOrderId ? ' · Checkout Zalo #' + zmpOrderId : ''}`,
         NGUON_ZALO, cn, v.sdt]);
    } catch (e) {
      if (maDung) await db('UPDATE oms_zalo_ma SET dung_at=NULL WHERE id=?', [maDung.id]).catch(() => {});
      throw e;
    }
    const id = r.insertId;
    if (maDung) await db('UPDATE oms_zalo_ma SET order_id=? WHERE id=?', [id, maDung.id]);
    await db('INSERT INTO oms_zalo_don (order_id, zalo_id, product_id, nguon, at, may) VALUES (?,?,?,?,?,?)', [id, me?.id || '', p.id, nguon, now, may || '']);
    if (me?.id) await db('UPDATE oms_zalo_khach SET so_don=so_don+1, sdt=IF(sdt=\'\', ?, sdt) WHERE zalo_id=?', [v.sdt, me.id]);
    logOrder(id, 'Zalo Mini App', 'Đơn về', `Zalo Mini App${nguon ? ' (QR ' + nguon + ')' : ''}${zmpOrderId ? ' · Checkout Zalo COD #' + zmpOrderId : ''}`);
    try {
      const sale = await pickSale(cn);
      if (sale) {
        await db('UPDATE oms_orders SET sale_phu_trach=?, sale_nhan_at=? WHERE id=?', [sale, utcStr(), id]);
        logOrder(id, 'Hệ thống', 'Chia sale', sale);
      }
    } catch (e) { console.error('[Zalo] chia sale lỗi:', e.message); }
    try { push?.(`${ten} — Đơn Zalo Mini App!`, `${v.ten} — ${ten}`, id); } catch {}
    return id;
  }

  // ---------------- Checkout SDK (COD) ----------------
  // Tài liệu docs.zaloplatforms.com/docs/MA/checkoutSdk (đọc 17/12/2026): createOrder (MAC tạo ở máy chủ), webhook notify
  // (khách chọn COD / chuyển khoản → {data:{appId, orderId, method}, mac}, trả {returnCode:1}), callback (thanh toán online,
  // không dùng với COD), updateOrderStatus (báo Zalo kết quả đơn COD: payment-mini.zalo.me/api/transaction/<id>/cod-callback-payment).
  async function ckCfg() {
    const rows = await db("SELECT config_key, config_value FROM oms_config WHERE config_key IN ('zalo_checkout_key','zalo_checkout_method','zalo_mini_app_id')");
    const o = Object.fromEntries(rows.map(r => [r.config_key, r.config_value || '']));
    return { key: (o.zalo_checkout_key || '').trim(), method: (o.zalo_checkout_method || 'COD').trim() || 'COD', appId: (o.zalo_mini_app_id || '').trim() };
  }
  // Đơn chờ thanh toán → đơn OMS. Giành bằng trạng thái (nhiều tiến trình / notify + mini app cùng gọi chỉ tạo 1 đơn).
  async function hoanTatTt(ttId) {
    const [t] = await db('SELECT * FROM oms_zalo_tt WHERE id=?', [ttId]);
    if (!t || t.order_id || !t.zmp_order_id) return t?.order_id || null;
    const [nt] = await db('SELECT * FROM oms_zalo_tt_nt WHERE zmp_order_id=?', [t.zmp_order_id]);
    if (!nt) return null; // Zalo chưa báo khách chọn COD
    // 'huy' = khách bấm thoát / quá hạn nhưng Zalo vẫn báo đã chọn COD → vẫn tạo đơn (giành lại mã giảm giá nếu còn)
    const u = await db("UPDATE oms_zalo_tt SET trang_thai='dang' WHERE id=? AND trang_thai IN ('cho','huy')", [ttId]);
    if (!u?.affectedRows) return null;
    try {
      const du = JSON.parse(t.du_lieu || '{}');
      if (t.trang_thai === 'huy' && du.ma_id) await db('UPDATE oms_zalo_ma SET dung_at=? WHERE id=? AND dung_at IS NULL', [utcStr(), du.ma_id]);
      const [p] = await db(`SELECT p.*, z.ten_hien, z.gia_km, z.chi_nhanh_id FROM oms_products p LEFT JOIN oms_zalo_sp z ON z.product_id=p.id WHERE p.id=?`, [du.product_id]);
      if (!p) throw new Error('không còn sản phẩm #' + du.product_id);
      const [maDung] = du.ma_id ? await db('SELECT * FROM oms_zalo_ma WHERE id=?', [du.ma_id]) : [];
      const me = du.me_id ? { id: du.me_id, name: du.me_ten } : null;
      // Giá theo lúc đặt (so_tien đã ký với Zalo): gia_ban giữ theo dữ liệu đơn chờ
      const gia = Math.round((Number(t.so_tien) + (Number(du.giam) || 0)) / (Number(du.v?.so_luong) || 1));
      const pp = { ...p, gia_ban: gia, gia_km: 0 };
      const id = await taoDonZalo({ v: du.v, p: pp, me, nguon: du.nguon || '', maDung, giam: Number(du.giam) || 0, zmpOrderId: t.zmp_order_id, may: du.may || '' });
      await db("UPDATE oms_zalo_tt SET trang_thai='xong', order_id=?, xong_at=? WHERE id=?", [id, utcStr(), ttId]);
      return id;
    } catch (e) {
      console.error('[zalo] tạo đơn từ Checkout lỗi:', e.message);
      await db("UPDATE oms_zalo_tt SET trang_thai='cho', loi=? WHERE id=?", [String(e.message).slice(0, 300), ttId]).catch(() => {});
      return null;
    }
  }
  // Tra đơn trên Checkout SDK (máy chủ → Zalo). Dùng khi notify tới trước lúc mini app báo mã đơn: lấy ref trong extradata.
  async function zmpStatus(ck, orderId) {
    const mac = hmac(ck.key, `appId=${ck.appId}&orderId=${orderId}&privateKey=${ck.key}`);
    const q = new URLSearchParams({ appId: ck.appId, orderId, mac });
    return (await zFetch('https://payment-mini.zalo.me/api/transaction/get-status?' + q)).j;
  }
  const refTuExtra = ex => { try { return Number(JSON.parse(decodeURIComponent(ex || '')).ref) || 0; } catch { try { return Number(JSON.parse(ex).ref) || 0; } catch { return 0; } } };

  // Mini app báo mã đơn Checkout vừa tạo (createOrder trả orderId) + hỏi kết quả (sau PaymentDone). Không tin mini app:
  // đơn OMS chỉ được tạo khi Zalo đã gọi Notify (có MAC) cho đúng mã đơn đó.
  app.post('/oms/zalo/api/dat-hang/checkout', jsonParser, wrap(async (req, res) => {
    await ensure();
    const ref = Number(req.body?.ref) || 0, oid = String(req.body?.orderId || '').trim().slice(0, 64);
    const [t] = await db('SELECT * FROM oms_zalo_tt WHERE id=?', [ref]);
    if (!t) return res.status(404).json({ error: 'Không tìm thấy đơn' });
    if (oid && !t.zmp_order_id) {
      await db('UPDATE oms_zalo_tt SET zmp_order_id=? WHERE id=? AND zmp_order_id IS NULL', [oid, ref]).catch(() => {});
    }
    const [t2] = await db('SELECT zmp_order_id FROM oms_zalo_tt WHERE id=?', [ref]);
    if (oid && t2?.zmp_order_id && t2.zmp_order_id !== oid) return res.status(400).json({ error: 'Mã đơn không khớp' });
    const id = t.order_id || await hoanTatTt(ref);
    // Khách thoát trang thanh toán (-1 / -2): bỏ đơn chờ, trả mã giảm giá để đặt lại được. Zalo vẫn báo COD sau đó thì hoanTatTt vẫn tạo đơn.
    if (!id && req.body?.huy) {
      const u = await db("UPDATE oms_zalo_tt SET trang_thai='huy' WHERE id=? AND trang_thai='cho' AND order_id IS NULL", [ref]);
      let du = {}; try { du = JSON.parse(t.du_lieu || '{}'); } catch {}
      if (u?.affectedRows && du.ma_id) await db('UPDATE oms_zalo_ma SET dung_at=NULL WHERE id=? AND order_id IS NULL', [du.ma_id]);
      return res.json({ ok: true, id: null, huy: true });
    }
    res.json({ ok: true, id: id || null, cho: !id });
  }));

  // Notify URL (khai ở Checkout SDK → phương thức COD). Trả returnCode 1 thì Zalo mới cho khách hoàn tất.
  app.post('/oms/zalo/checkout/notify', jsonParser, wrap(async (req, res) => {
    const b = req.body || {}, d = b.data && typeof b.data === 'object' ? b.data : {};
    await ensure();
    const ck = await ckCfg();
    const ok = !!ck.key && hmac(ck.key, `appId=${d.appId}&orderId=${d.orderId}&method=${d.method}`) === String(b.mac || '');
    await setCfg('zalo_checkout_last', JSON.stringify({ at: utcStr(), loai: 'notify', mac: ok ? 'đúng' : 'SAI', body: b }).slice(0, 4000)).catch(() => {});
    if (!ok) return res.json({ returnCode: -1, returnMessage: 'invalid mac' });
    const oid = String(d.orderId).slice(0, 64);
    await db('INSERT IGNORE INTO oms_zalo_tt_nt (zmp_order_id, method, at) VALUES (?,?,?)', [oid, String(d.method || '').slice(0, 30), utcStr()]);
    res.json({ returnCode: 1, returnMessage: 'success' });
    // Sau khi trả lời: ghép đơn chờ (mini app đã báo mã đơn, hoặc tra extradata qua getOrderStatus)
    (async () => {
      let [t] = await db('SELECT id FROM oms_zalo_tt WHERE zmp_order_id=?', [oid]);
      if (!t) {
        const s = await zmpStatus(ck, oid).catch(e => ({ loi: e.message }));
        const ref = refTuExtra(s?.data?.extradata ?? s?.extradata);
        if (ref) {
          await db('UPDATE oms_zalo_tt SET zmp_order_id=? WHERE id=? AND zmp_order_id IS NULL', [oid, ref]).catch(() => {});
          [t] = await db('SELECT id FROM oms_zalo_tt WHERE zmp_order_id=?', [oid]);
        } else console.log('[zalo] notify chưa ghép được đơn chờ', oid, JSON.stringify(s).slice(0, 300));
      }
      if (t) await hoanTatTt(t.id);
    })().catch(e => console.error('[zalo] notify ghép đơn lỗi:', e.message));
  }));
  // Callback URL (cấu hình chung, cho thanh toán online). COD không dùng; nhận + ghi lại để chẩn đoán.
  app.post('/oms/zalo/checkout/callback', jsonParser, wrap(async (req, res) => {
    const b = req.body || {}, d = b.data && typeof b.data === 'object' ? b.data : {};
    const ck = await ckCfg().catch(() => ({}));
    const ok = !!ck.key && hmac(ck.key, `appId=${d.appId}&amount=${d.amount}&description=${d.description}&orderId=${d.orderId}&message=${d.message}&resultCode=${d.resultCode}&transId=${d.transId}`) === String(b.mac || '');
    await setCfg('zalo_checkout_last', JSON.stringify({ at: utcStr(), loai: 'callback', mac: ok ? 'đúng' : 'SAI', body: b }).slice(0, 4000)).catch(() => {});
    res.json(ok ? { returnCode: 1, returnMessage: 'success' } : { returnCode: -1, returnMessage: 'invalid mac' });
  }));

  // Báo Zalo kết quả đơn COD (updateOrderStatus): Ship thành công → 1, Hoàn / Không mua / huỷ → -1. Mỗi 10 phút, giành
  // từng đơn bằng UPDATE có điều kiện; lỗi thì thử lại sau 1 giờ. Đơn chờ quá 1 ngày chưa có notify → huỷ, trả mã giảm giá.
  async function baoZaloTick() {
    if (!getPool()) return;
    await ensure();
    const ck = await ckCfg();
    const cu = utcStr(Date.now() - 24 * 3600000);
    const het = await db("SELECT id, du_lieu FROM oms_zalo_tt WHERE trang_thai='cho' AND order_id IS NULL AND tao_at<? LIMIT 200", [cu]);
    for (const t of het) {
      const u = await db("UPDATE oms_zalo_tt SET trang_thai='huy' WHERE id=? AND trang_thai='cho'", [t.id]);
      let du = {}; try { du = JSON.parse(t.du_lieu || '{}'); } catch {}
      if (u?.affectedRows && du.ma_id) await db('UPDATE oms_zalo_ma SET dung_at=NULL WHERE id=? AND order_id IS NULL', [du.ma_id]);
    }
    if (!ck.key || !ck.appId) return;
    const rows = await db(`SELECT t.id, t.zmp_order_id, o.trang_thai FROM oms_zalo_tt t JOIN oms_orders o ON o.id=t.order_id
      WHERE t.trang_thai='xong' AND t.zalo_kq='' AND (t.zalo_kq_at IS NULL OR t.zalo_kq_at<?)
        AND o.trang_thai IN ('Ship thành công','Hoàn thành công','Không mua','Huỷ') LIMIT 50`, [utcStr(Date.now() - 3600000)]);
    for (const r of rows) {
      const kq = r.trang_thai === 'Ship thành công' ? 1 : -1;
      const u = await db("UPDATE oms_zalo_tt SET zalo_kq='dang', zalo_kq_at=? WHERE id=? AND zalo_kq=''", [utcStr(), r.id]);
      if (!u?.affectedRows) continue;
      try {
        const body = { appId: ck.appId, orderId: r.zmp_order_id, resultCode: kq,
          mac: hmac(ck.key, `appId=${ck.appId}&orderId=${r.zmp_order_id}&resultCode=${kq}&privateKey=${ck.key}`) };
        const z = (await zFetch(`https://payment-mini.zalo.me/api/transaction/${encodeURIComponent(ck.appId)}/cod-callback-payment`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).j;
        const ok = z && Number(z.err ?? z.error) === 0;
        await db('UPDATE oms_zalo_tt SET zalo_kq=?, zalo_kq_loi=? WHERE id=?', [ok ? String(kq) : '', ok ? '' : JSON.stringify(z).slice(0, 300), r.id]);
      } catch (e) {
        await db("UPDATE oms_zalo_tt SET zalo_kq='', zalo_kq_loi=? WHERE id=?", [String(e.message).slice(0, 300), r.id]).catch(() => {});
      }
    }
  }
  setInterval(() => baoZaloTick().catch(e => console.error('[zalo] báo Checkout lỗi:', e.message)), 10 * 60000).unref?.();

  // Xem trước mã giảm giá ở trang đặt hàng (chưa giành mã). Có sdt thì kiểm tra cả chủ mã.
  app.get('/oms/zalo/api/ma-giam', wrap(async (req, res) => {
    await ensure();
    const [p] = await spList(Number(req.query.product_id) || 0);
    if (!p) return res.status(404).json({ error: 'Sản phẩm không còn bán' });
    const sl = Math.min(99, Math.max(1, Math.floor(Number(req.query.so_luong) || 1)));
    const tong = giaOf(p) * sl;
    const me = await khachOf(req, req.get('X-Zalo-Token'));
    const sdt = req.query.sdt ? normPhone(req.query.sdt) : undefined;
    const k = await kiemMa(req.query.ma, { zaloId: me?.id || '', sdt: sdt && /^0\d{9}$/.test(sdt) ? sdt : undefined, tong });
    if (k.loi) return res.status(400).json({ error: k.loi });
    res.json({ ok: true, ma: maOut(k.m), giam: k.giam, tong, con_lai: tong - k.giam });
  }));
  app.get('/oms/zalo/api/ma-cua-toi', wrap(async (req, res) => {
    await ensure();
    const me = await khachOf(req, req.get('X-Zalo-Token'));
    if (!me) return res.json([]);
    res.json((await db('SELECT * FROM oms_zalo_ma WHERE zalo_id=? ORDER BY id DESC LIMIT 20', [me.id])).map(maOut));
  }));

  // Đơn của khách (đã xác thực bằng access token)
  app.get('/oms/zalo/api/don-cua-toi', wrap(async (req, res) => {
    await ensure();
    // Zalo ID đã xác thực (graph /me hoặc OA) và / hoặc mã máy đã đặt đơn (Zalo chặn /me với máy chủ ngoài VN)
    const me = await khachOf(req, req.get('X-Zalo-Token'), { chiXacThuc: true });
    const may = mayOf(req);
    if (!me && !may) return res.status(401).json({ error: 'Chưa xem được đơn trong mini app. Vui lòng gọi hotline hoặc nhắn tin Zalo OA để tra đơn.' });
    const dk = [], ts = [];
    if (me) { dk.push('z.zalo_id=?'); ts.push(me.id); }
    if (may) { dk.push('z.may=?'); ts.push(may); }
    const rows = await db(`SELECT o.id, o.ngay_ve, o.san_pham, o.so_luong, o.tong_tien, o.phi_ship, o.trang_thai, o.ma_van_don, o.don_vi_vc
      FROM oms_zalo_don z JOIN oms_orders o ON o.id=z.order_id WHERE ${dk.join(' OR ')} ORDER BY o.id DESC LIMIT 30`, ts);
    // Trạng thái nội bộ (KNM, Không mua…) → chữ cho khách
    const tt = s => ({ 'Đơn mới': 'Chờ xác nhận', 'Đã chốt': 'Đã xác nhận', 'Đang ship': 'Đang giao', 'Ship thành công': 'Đã giao',
      'Hoàn thành công': 'Đã huỷ', 'Không mua': 'Đã huỷ', 'Huỷ': 'Đã huỷ' }[s] || (String(s).startsWith('KNM') ? 'Chờ xác nhận' : s));
    res.json(rows.map(o => ({ id: o.id, ngay: o.ngay_ve, san_pham: o.san_pham, so_luong: o.so_luong,
      tong: (Number(o.tong_tien) || 0) + (Number(o.phi_ship) || 0), trang_thai: tt(o.trang_thai), ma_van_don: o.ma_van_don || '', dvvc: o.don_vi_vc || '' })));
  }));

  // Ảnh tải lên (DATA_DIR/zalo-img). Lưu ý: backupDataDir chỉ chép .json → ảnh không có trong backup.
  app.get('/oms/zalo/img/:f', (req, res) => {
    const f = path.basename(req.params.f);
    if (!/^[\w-]+\.(jpg|png|webp)$/.test(f)) return res.sendStatus(404);
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(path.join(IMG_DIR, f), e => e && !res.headersSent && res.sendStatus(404));
  });

  // ---------------- API quản lý (admin OMS) ----------------
  app.get('/oms/api/zalo/config', admin, wrap(async (req, res) => {
    await ensure();
    const c = await cfg();
    const out = {};
    for (const k of CFG_KEYS) out[k] = SECRET.has(k) ? (c[k] ? '••••' : '') : c[k];
    out.co_token_oa = !!c.zalo_oa_access_token;
    out.token_oa_at = Number(c.zalo_oa_token_at) || 0;
    out.api_base = `${req.protocol}://${req.get('host')}`;
    out.cs_mau = CS_MAU;
    const [w] = await db("SELECT config_value FROM oms_config WHERE config_key='zalo_webhook_last'");
    out.webhook_last = w?.config_value || '';
    const [ckl] = await db("SELECT config_value FROM oms_config WHERE config_key='zalo_checkout_last'");
    out.checkout_last = ckl?.config_value || '';
    const [cks] = await db("SELECT SUM(trang_thai='cho') cho, SUM(trang_thai='xong') xong, SUM(trang_thai='huy') huy, SUM(zalo_kq_loi<>'') loi FROM oms_zalo_tt");
    out.checkout_dem = cks || {};
    res.json(out);
  }));
  app.post('/oms/api/zalo/config', admin, jsonParser, wrap(async (req, res) => {
    const b = req.body || {};
    for (const k of CFG_KEYS) {
      if (b[k] === undefined || k === 'zalo_oa_token_at') continue;
      const v = String(b[k]).trim();
      if (SECRET.has(k) && (v === '••••' || !v)) continue; // ô mật để trống / chưa sửa = giữ nguyên
      await setCfg(k, v.slice(0, k.startsWith('zalo_cs_') ? 20000 : 2000));
      if (k === 'zalo_oa_access_token') await setCfg('zalo_oa_token_at', Date.now());
    }
    res.json({ ok: true });
  }));
  // Mã giảm giá đã tặng (quà kích hoạt bảo hành)
  app.get('/oms/api/zalo/ma', admin, wrap(async (req, res) => {
    await ensure();
    const q = String(req.query.q || '').trim();
    const w = q ? 'WHERE m.ma LIKE ? OR m.sdt LIKE ? OR k.ten LIKE ?' : '';
    const rows = await db(`SELECT m.*, IFNULL(o.san_pham, b.ten_sp) AS ten_sp, IFNULL(k.ten,'') AS ten_kh, o.trang_thai, o.tong_tien
      FROM oms_zalo_ma m LEFT JOIN oms_zalo_bh b ON b.id=m.bh_id LEFT JOIN oms_zalo_khach k ON k.zalo_id=m.zalo_id
      LEFT JOIN oms_orders o ON o.id=m.order_id ${w} ORDER BY m.id DESC LIMIT 500`, q ? [`%${q}%`, `%${q}%`, `%${q}%`] : []);
    const [t] = await db("SELECT COUNT(*) AS tong, SUM(dung_at IS NOT NULL) AS da_dung FROM oms_zalo_ma");
    res.json({ rows, tong: Number(t?.tong) || 0, da_dung: Number(t?.da_dung) || 0, today: vnDay() });
  }));
  app.post('/oms/api/zalo/ma/huy', admin, jsonParser, wrap(async (req, res) => {
    // Huỷ = cho hết hạn từ hôm qua (giữ lịch sử); mã đã dùng thì không đổi
    await db('UPDATE oms_zalo_ma SET het_han=? WHERE id=? AND dung_at IS NULL', [ngayCong(vnDay(), -1), Number(req.body?.id) || 0]);
    res.json({ ok: true });
  }));
  app.post('/oms/api/zalo/oa-test', admin, wrap(async (req, res) => {
    try {
      const tk = await oaToken();
      const { j } = await zFetch('https://openapi.zalo.me/v2.0/oa/getoa', { headers: { access_token: tk } });
      res.json({ ok: !j?.error, zalo: j });
    } catch (e) { res.json({ ok: false, error: e.message }); }
  }));

  app.get('/oms/api/zalo/sp', admin, wrap(async (req, res) => {
    await ensure();
    // no-store: trình duyệt từng trả bản cũ (chưa có ảnh) → lưu lại bản cũ, mất ảnh (11/12/2026)
    res.set('Cache-Control', 'no-store').json(await db(`SELECT p.id, p.ma_sp, p.ten_sp, p.gia_ban, p.hinh_anh, p.danh_muc, p.active, p.mo_ta,
        IFNULL(z.hien,0) AS hien, IFNULL(z.chi_nhanh_id,1) AS chi_nhanh_id, IFNULL(z.thu_tu,0) AS thu_tu,
        IFNULL(z.gia_km,0) AS gia_km, IFNULL(z.nhan,'') AS nhan, IFNULL(z.ten_hien,'') AS ten_hien,
        IFNULL(z.mo_ta,'') AS z_mo_ta, IFNULL(z.anh,'') AS anh, IFNULL(z.anh_them,'[]') AS anh_them, IFNULL(z.bh_thang,0) AS bh_thang, IFNULL(z.hdsd,'') AS hdsd, IFNULL(z.hdsd_video,'') AS hdsd_video
      FROM oms_products p LEFT JOIN oms_zalo_sp z ON z.product_id=p.id ORDER BY IFNULL(z.hien,0) DESC, IFNULL(z.thu_tu,0), p.ten_sp`));
  }));
  app.post('/oms/api/zalo/sp', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const b = req.body || {}, id = Number(b.product_id) || 0;
    const [p] = await db('SELECT id FROM oms_products WHERE id=?', [id]);
    if (!p) return res.status(404).json({ error: 'Không có sản phẩm' });
    const [br] = await db('SELECT id FROM oms_branches WHERE id=?', [Number(b.chi_nhanh_id) || 1]);
    if (!br) return res.status(400).json({ error: 'Chi nhánh không tồn tại' });
    // anh_them không gửi (trang / script cũ) → giữ nguyên ảnh thêm đang có.
    const them = Array.isArray(b.anh_them)
      ? JSON.stringify(b.anh_them.map(u => String(u || '').trim()).filter(u => /^https?:\/\//.test(u) && u.length <= 500).slice(0, ANH_MAX - 1))
      : null;
    // bh_thang không gửi → giữ nguyên
    const bh = b.bh_thang === undefined ? null : Math.max(0, Math.min(BH_MAX, Math.round(Number(b.bh_thang) || 0)));
    // hdsd / hdsd_video không gửi → giữ nguyên
    const hdsd = b.hdsd === undefined ? null : String(b.hdsd).slice(0, 50000);
    const vid = b.hdsd_video === undefined ? null : String(b.hdsd_video).slice(0, 3000);
    await db(`INSERT INTO oms_zalo_sp (product_id, hien, chi_nhanh_id, thu_tu, gia_km, nhan, ten_hien, mo_ta, anh, anh_them, cap_nhat_at, bh_thang, hdsd, hdsd_video)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE hien=VALUES(hien), chi_nhanh_id=VALUES(chi_nhanh_id),
        thu_tu=VALUES(thu_tu), gia_km=VALUES(gia_km), nhan=VALUES(nhan), ten_hien=VALUES(ten_hien), mo_ta=VALUES(mo_ta),
        anh=VALUES(anh), anh_them=${them === null ? 'anh_them' : 'VALUES(anh_them)'}, cap_nhat_at=VALUES(cap_nhat_at),
        bh_thang=${bh === null ? 'bh_thang' : 'VALUES(bh_thang)'},
        hdsd=${hdsd === null ? 'hdsd' : 'VALUES(hdsd)'}, hdsd_video=${vid === null ? 'hdsd_video' : 'VALUES(hdsd_video)'}`,
      [id, b.hien ? 1 : 0, br.id, Math.round(Number(b.thu_tu) || 0), Math.max(0, Math.round(Number(b.gia_km) || 0)),
       String(b.nhan || '').trim().slice(0, 40), String(b.ten_hien || '').trim().slice(0, 255), String(b.mo_ta || '').slice(0, 5000),
       String(b.anh || '').trim().slice(0, 500), them ?? '[]', utcStr(), bh ?? 0, hdsd ?? '', vid ?? '']);
    res.json({ ok: true });
  }));
  // Tải ảnh: trình duyệt thu nhỏ (≤ 1000px, JPEG) rồi gửi base64
  app.post('/oms/api/zalo/anh', admin, express_json_big(), wrap(async (req, res) => {
    const m = String(req.body?.data || '').match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return res.status(400).json({ error: 'Ảnh không hợp lệ' });
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 3 * 1024 * 1024) return res.status(400).json({ error: 'Ảnh > 3 MB' });
    fs.mkdirSync(IMG_DIR, { recursive: true });
    const f = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
    fs.writeFileSync(path.join(IMG_DIR, f), buf);
    res.json({ ok: true, url: `${req.protocol}://${req.get('host')}/oms/zalo/img/${f}` });
  }));

  app.get('/oms/api/zalo/khach', admin, wrap(async (req, res) => {
    await ensure();
    const q = String(req.query.q || '').trim();
    const where = q ? 'WHERE ten LIKE ? OR sdt LIKE ? OR nguon LIKE ?' : '';
    const ps = q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [];
    const rows = await db(`SELECT * FROM oms_zalo_khach ${where} ORDER BY lan_cuoi_at DESC LIMIT 500`, ps);
    const [t] = await db(`SELECT COUNT(*) AS tong, SUM(quan_tam=1) AS quan_tam, SUM(id_by_oa<>'' AND ngung_nhan=0) AS nhan_duoc,
      SUM(sdt<>'') AS co_sdt, SUM(so_don>0) AS co_don FROM oms_zalo_khach`);
    const nguon = await db(`SELECT nguon, COUNT(*) AS khach, SUM(so_don) AS don FROM oms_zalo_khach GROUP BY nguon ORDER BY khach DESC LIMIT 50`);
    res.json({ rows, tong: t, nguon });
  }));
  app.post('/oms/api/zalo/khach/ngung', admin, jsonParser, wrap(async (req, res) => {
    await db('UPDATE oms_zalo_khach SET ngung_nhan=? WHERE zalo_id=?', [req.body?.ngung ? 1 : 0, String(req.body?.zalo_id || '')]);
    res.json({ ok: true });
  }));

  app.get('/oms/api/zalo/km', admin, wrap(async (req, res) => {
    await ensure();
    res.json({
      km: await db('SELECT * FROM oms_zalo_km ORDER BY id DESC LIMIT 200'),
      gui: await db('SELECT id, km_id, nguoi, at, xong_at, trang_thai, tong, ok, loi FROM oms_zalo_gui ORDER BY id DESC LIMIT 100'),
    });
  }));
  app.post('/oms/api/zalo/km', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const b = req.body || {}, u = req.session.omsUser;
    const day = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '';
    const f = [String(b.tieu_de || '').trim().slice(0, 200), String(b.noi_dung || '').slice(0, 2000), String(b.anh || '').trim().slice(0, 500),
      Number(b.product_id) || 0, String(b.nut || '').trim().slice(0, 40), day(b.tu_ngay), day(b.den_ngay), b.hien ? 1 : 0];
    if (!f[0]) return res.status(400).json({ error: 'Thiếu tiêu đề' });
    if (b.id) await db('UPDATE oms_zalo_km SET tieu_de=?, noi_dung=?, anh=?, product_id=?, nut=?, tu_ngay=?, den_ngay=?, hien=? WHERE id=?', [...f, Number(b.id)]);
    else await db('INSERT INTO oms_zalo_km (tieu_de, noi_dung, anh, product_id, nut, tu_ngay, den_ngay, hien, nguoi, tao_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [...f, String(u?.ho_ten || u?.username || ''), utcStr()]);
    res.json({ ok: true });
  }));
  app.post('/oms/api/zalo/km/xoa', admin, jsonParser, wrap(async (req, res) => {
    await db('DELETE FROM oms_zalo_km WHERE id=?', [Number(req.body?.id) || 0]);
    res.json({ ok: true });
  }));

  // Gửi khuyến mại qua OA. thu = true: chỉ gửi cho 1 id_by_oa (thử). Còn lại: mọi khách có id_by_oa, chưa ngừng nhận.
  // Chạy nền trong tiến trình nhận request, ghi tiến độ vào oms_zalo_gui (trang đọc lại). 1 lượt / lúc.
  app.post('/oms/api/zalo/km/gui', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const b = req.body || {}, u = req.session.omsUser;
    const [km] = await db('SELECT * FROM oms_zalo_km WHERE id=?', [Number(b.id) || 0]);
    if (!km) return res.status(404).json({ error: 'Không có khuyến mại' });
    const c = await cfg();
    const link = miniLink(c.zalo_mini_app_id, { km: km.id, sp: km.product_id || undefined, nguon: 'oa-km-' + km.id });
    if (b.thu) {
      const uid = String(b.thu).trim();
      try { const j = await oaSend(promotionBody(km, uid, link)); return res.json({ ok: !j?.error, zalo: j }); }
      catch (e) { return res.json({ ok: false, error: e.message }); }
    }
    const [dang] = await db("SELECT id FROM oms_zalo_gui WHERE trang_thai='dang' AND at>?", [utcStr(Date.now() - 3 * 3600000)]);
    if (dang) return res.status(409).json({ error: `Lượt gửi #${dang.id} đang chạy` });
    const ds = await db("SELECT zalo_id, id_by_oa FROM oms_zalo_khach WHERE id_by_oa<>'' AND ngung_nhan=0");
    if (!ds.length) return res.status(400).json({ error: 'Chưa có khách nào nhận được tin OA (cần khách quan tâm OA)' });
    const r = await db('INSERT INTO oms_zalo_gui (km_id, nguoi, at, tong) VALUES (?,?,?,?)', [km.id, String(u?.ho_ten || u?.username || ''), utcStr(), ds.length]);
    const gid = r.insertId;
    res.json({ ok: true, id: gid, tong: ds.length });
    (async () => {
      let ok = 0, loi = 0; const loiMau = {};
      for (const k of ds) {
        try {
          const j = await oaSend(promotionBody(km, k.id_by_oa, link));
          if (j?.error) { loi++; const m = `${j.error}: ${j.message || ''}`; loiMau[m] = (loiMau[m] || 0) + 1; } else ok++;
        } catch (e) { loi++; loiMau[e.message] = (loiMau[e.message] || 0) + 1; }
        if ((ok + loi) % 20 === 0) await db('UPDATE oms_zalo_gui SET ok=?, loi=?, chi_tiet=? WHERE id=?', [ok, loi, JSON.stringify(loiMau), gid]);
        await new Promise(s => setTimeout(s, 300));
      }
      await db("UPDATE oms_zalo_gui SET ok=?, loi=?, chi_tiet=?, trang_thai='xong', xong_at=? WHERE id=?", [ok, loi, JSON.stringify(loiMau), utcStr(), gid]);
    })().catch(e => db("UPDATE oms_zalo_gui SET trang_thai='loi', chi_tiet=? WHERE id=?", [e.message, gid]).catch(() => {}));
  }));
  app.get('/oms/api/zalo/gui/:id', admin, wrap(async (req, res) => {
    const [g] = await db('SELECT * FROM oms_zalo_gui WHERE id=?', [Number(req.params.id) || 0]);
    res.json(g || null);
  }));

  // Danh sách kích hoạt bảo hành (lọc ngày kích hoạt giờ VN, tìm tên / SĐT / SP / số đơn)
  app.get('/oms/api/zalo/bh', admin, wrap(async (req, res) => {
    await ensure();
    const day = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '';
    const since = day(req.query.since), until = day(req.query.until), q = String(req.query.q || '').trim();
    const w = [], ps = [];
    if (since) { w.push('b.ngay>=?'); ps.push(since); }
    if (until) { w.push('b.ngay<=?'); ps.push(until); }
    if (q) { w.push('(b.ten_sp LIKE ? OR b.sdt LIKE ? OR k.ten LIKE ? OR b.order_id=? OR b.nguon LIKE ?)'); ps.push(`%${q}%`, `%${q}%`, `%${q}%`, Number(q.replace('#', '')) || -1, `%${q}%`); }
    const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
    const rows = await db(`SELECT b.*, k.ten, k.avatar, k.id_by_oa, o.ten_kh, o.trang_thai, o.ngay_ve AS don_ngay
      FROM oms_zalo_bh b LEFT JOIN oms_zalo_khach k ON k.zalo_id=b.zalo_id LEFT JOIN oms_orders o ON o.id=b.order_id
      ${where} ORDER BY b.id DESC LIMIT 1000`, ps);
    const today = vnDay();
    const theoSp = {};
    for (const r of rows) {
      const t = theoSp[r.product_id] ||= { product_id: r.product_id, ten_sp: r.ten_sp || '(không chọn SP)', so: 0, con_han: 0, co_don: 0 };
      t.so++; if (!r.het_han || r.het_han >= today) t.con_han++; if (r.order_id) t.co_don++;
    }
    res.json({ rows, theo_sp: Object.values(theoSp).sort((a, b) => b.so - a.so), today });
  }));
  // Gắn / bỏ đơn OMS (order_id 0 = bỏ), ghi chú
  app.post('/oms/api/zalo/bh/sua', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    const b = req.body || {}, id = Number(b.id) || 0;
    const [r] = await db('SELECT id FROM oms_zalo_bh WHERE id=?', [id]);
    if (!r) return res.status(404).json({ error: 'Không có dòng bảo hành' });
    if (b.order_id !== undefined) {
      const oid = Number(String(b.order_id).replace('#', '')) || 0;
      if (oid) { const [o] = await db('SELECT id FROM oms_orders WHERE id=?', [oid]); if (!o) return res.status(404).json({ error: `Không có đơn #${oid}` }); }
      await db('UPDATE oms_zalo_bh SET order_id=? WHERE id=?', [oid || null, id]);
    }
    if (b.ghi_chu !== undefined) await db('UPDATE oms_zalo_bh SET ghi_chu=? WHERE id=?', [String(b.ghi_chu).slice(0, 500), id]);
    res.json({ ok: true });
  }));
  app.post('/oms/api/zalo/bh/xoa', admin, jsonParser, wrap(async (req, res) => {
    await ensure();
    await db('DELETE FROM oms_zalo_bh WHERE id=?', [Number(req.body?.id) || 0]);
    res.json({ ok: true });
  }));

  // Thống kê đơn từ mini app theo nguồn QR
  app.get('/oms/api/zalo/don', admin, wrap(async (req, res) => {
    await ensure();
    const since = String(req.query.since || utcStr(Date.now() - 30 * 86400000)).slice(0, 10);
    res.json(await db(`SELECT z.nguon, COUNT(*) AS don, SUM(o.trang_thai IN ('Đã chốt','Đang ship','Ship thành công')) AS chot,
        SUM(IF(o.trang_thai IN ('Đã chốt','Đang ship','Ship thành công'), o.tong_tien, 0)) AS doanh_thu
      FROM oms_zalo_don z JOIN oms_orders o ON o.id=z.order_id WHERE z.at>=? GROUP BY z.nguon ORDER BY don DESC`, [since]));
  }));

  console.log('[OMS] Zalo Mini App: /oms/zalo/api/*, quản lý /oms-zalo.html');
}

// express.json giới hạn lớn cho ảnh base64 (import express ở đây gây vòng phụ thuộc → tự parse)
function express_json_big() {
  return (req, res, next) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 6 * 1024 * 1024) { res.status(413).end(); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { req.body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); next(); } catch { res.status(400).json({ error: 'JSON lỗi' }); } });
  };
}
