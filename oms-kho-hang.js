// =====================================================================
//  TỒN KHO OMS: tem thùng (QR) + kiểm kê bằng điện thoại — oms-kho-hang.js
//  Người dùng yêu cầu 4/12/2026 (cách A): OMS giữ tồn chuẩn theo sản phẩm × kho.
//  Mỗi thùng 1 sản phẩm, 1 mã riêng T000123 (in tem A6, QR = link /oms-kho-hang.html?thung=T000123).
//  Cách chính (người dùng đề xuất 4/12/2026): in sẵn 1 xấp TEM TRẮNG (chưa gắn SP, trang_thai 'trong'), dán hết lên thùng,
//  đếm từng thùng rồi quét → chọn SP + số lượng → lưu = gán thùng + ghi dòng kiểm kê (gan_phien = phiên đã gán).
//  Tem kèm SP (in lúc nhập hàng mới, cộng tồn ngay) vẫn còn.
//  Đợt 1: in tem, quét kiểm kê, chốt phiên → đặt tồn = số đếm (ghi chênh lệch vào oms_ton_log).
//  Đợt 2 (7/12/2026): tự trừ / cộng tồn theo đơn OMS + đơn Sandbox gửi đi — oms-ton-tu-dong.js.
//  Mount từ mountOMS (oms.js), dùng chung db / quyền / chi nhánh của OMS. Dữ liệu ở MySQL OMS, không ở DATA_DIR.
// =====================================================================

export const TT_THUNG = { trong: 'Tem trắng (chưa gán)', nguyen: 'Nguyên thùng', mo: 'Đã mở', het: 'Hết', khong_thay: 'Không thấy khi kiểm kê', huy: 'Huỷ tem' };

// Mã thùng ↔ id. Nhận cả link trong QR (…?thung=T000123), chữ thường, có / không số 0 đầu
export const maThung = id => 'T' + String(id).padStart(6, '0');
export function idTuMa(v) {
  const s = String(v || '').trim();
  const m = s.match(/[?&#]thung=T?0*(\d{1,9})\b/i) || s.match(/\/oms\/T\/0*(\d{1,9})\/?$/i) || s.match(/^T0*(\d{1,9})$/i);
  return m ? Number(m[1]) : 0;
}
// Trạng thái thùng theo số còn lại
export const ttTheoSo = (conLai, soLuong) => conLai <= 0 ? 'het' : conLai >= soLuong ? 'nguyen' : 'mo';
// Số mặc định khi quét thùng lúc kiểm kê: còn lại trên sổ; thùng sổ ghi hết / không thấy mà vẫn quét được → số trên tem
export const soMacDinh = t => (t.trang_thai === 'nguyen' || t.trang_thai === 'mo') && t.con_lai > 0 ? t.con_lai : t.so_luong;

// So tên SP của đơn (oms_orders.san_pham, chữ) với oms_products: không dấu, không phân biệt hoa thường, bỏ khoảng trắng thừa.
// Trùng tên hoặc trùng mã SP → id; không có / nhiều SP trùng → 0 (người quét chọn tay).
export const spKey = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd')
  .toLowerCase().replace(/\s+/g, ' ').trim();
export function khopSp(tenDon, sps) {
  const k = spKey(tenDon);
  if (!k) return 0;
  const hit = sps.filter(p => spKey(p.ten_sp) === k || (p.ma_sp && spKey(p.ma_sp) === k));
  return hit.length === 1 ? Number(hit[0].id) : 0;
}

// Tổng hợp phiên kiểm kê: mỗi SP số sổ sách / số đếm / chênh lệch; thùng còn trên sổ mà chưa quét.
// tonMap: {product_id: số tồn}, dong: các dòng quét, thungSo: thùng kho này đang nguyên / mở trên sổ
export function tongHopPhien(tonMap, dong, thungSo, phamVi = 'da_dem') {
  const dem = {}, soThung = {}, daQuet = new Set();
  for (const d of dong) {
    dem[d.product_id] = (dem[d.product_id] || 0) + Number(d.so_luong);
    if (d.thung_id) { soThung[d.product_id] = (soThung[d.product_id] || 0) + 1; daQuet.add(Number(d.thung_id)); }
  }
  const ids = new Set(Object.keys(dem).map(Number));
  if (phamVi === 'toan_kho') for (const [k, v] of Object.entries(tonMap)) if (Number(v)) ids.add(Number(k));
  const sp = [...ids].map(id => {
    const soSach = Number(tonMap[id]) || 0, d = dem[id] || 0;
    return { product_id: id, so_sach: soSach, dem: d, chenh: d - soSach, so_thung: soThung[id] || 0 };
  });
  const thungThieu = thungSo.filter(t => ids.has(Number(t.product_id)) && !daQuet.has(Number(t.id)));
  return { sp, thungThieu };
}

export function mountKhoHang(app, { db, getPool, requireRole, jsonParser, wrap, viewCns, ensureBase = async () => {} }) {
  const utcStr = (d = new Date()) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
  const nguoi = req => String(req.session.omsUser?.ho_ten || req.session.omsUser?.username || '').slice(0, 120);
  const kho = requireRole('admin', 'warehouse');
  // Giá trị hàng tồn (giá nhập) chỉ admin xem; kho không bao giờ nhận giá
  const laAdmin = req => req.session.omsUser?.role === 'admin';
  const giaNhapMap = async () => Object.fromEntries((await db('SELECT id, gia_nhap FROM oms_products')).map(p => [p.id, Number(p.gia_nhap) || 0]));

  let ready = null;
  function ensure() {
    if (!ready) ready = ensureNow().catch(e => { ready = null; throw e; });
    return ready;
  }
  async function ensureNow() {
    await ensureBase(); // oms_products / oms_warehouses
    // Mỗi thùng 1 SP. so_luong = số trên tem, con_lai = số còn theo sổ (cập nhật khi chốt kiểm kê).
    // nhap_ton = 1: lúc tạo tem đã cộng vào tồn (hàng mới nhập); 0: tem cho hàng đang có (kiểm kê lần đầu).
    await db(`CREATE TABLE IF NOT EXISTS oms_thung (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL DEFAULT 0, kho_id INT NOT NULL DEFAULT 0,
      gan_phien INT NOT NULL DEFAULT 0,
      so_luong INT NOT NULL, con_lai INT NOT NULL,
      trang_thai VARCHAR(20) NOT NULL DEFAULT 'nguyen',
      lo VARCHAR(60) NOT NULL DEFAULT '', ghi_chu VARCHAR(255) NOT NULL DEFAULT '',
      nhap_ton TINYINT NOT NULL DEFAULT 0,
      nguoi_tao VARCHAR(120) NOT NULL DEFAULT '', tao_at VARCHAR(19) NOT NULL DEFAULT '',
      kiem_at VARCHAR(19) NULL, in_lan INT NOT NULL DEFAULT 0,
      INDEX idx_kho_sp (kho_id, product_id), INDEX idx_tt (trang_thai)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await db(`CREATE TABLE IF NOT EXISTS oms_ton (
      kho_id INT NOT NULL, product_id INT NOT NULL, so_luong INT NOT NULL DEFAULT 0,
      cap_nhat_at VARCHAR(19) NOT NULL DEFAULT '',
      PRIMARY KEY (kho_id, product_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Mọi thay đổi tồn: loai = kiem_ke / nhap / huy_tem / hoan (quét nhận hoàn) / huy_hoan; tự trừ theo đơn (oms-ton-tu-dong.js):
    // xuat_don / huy_dang (đơn OMS, ref_id), xuat_sb / huy_sb / hoan_sb (đơn Sandbox, ref_ma)
    await db(`CREATE TABLE IF NOT EXISTS oms_ton_log (
      id INT AUTO_INCREMENT PRIMARY KEY,
      kho_id INT NOT NULL, product_id INT NOT NULL,
      thay_doi INT NOT NULL, ton_sau INT NOT NULL,
      loai VARCHAR(30) NOT NULL, ref_id INT NOT NULL DEFAULT 0,
      nguoi VARCHAR(120) NOT NULL DEFAULT '', at VARCHAR(19) NOT NULL, ghi_chu VARCHAR(500) NOT NULL DEFAULT '',
      INDEX idx_kho_sp (kho_id, product_id), INDEX idx_at (at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await db(`CREATE TABLE IF NOT EXISTS oms_kiem_ke (
      id INT AUTO_INCREMENT PRIMARY KEY,
      kho_id INT NOT NULL, trang_thai VARCHAR(10) NOT NULL DEFAULT 'dang',
      ghi_chu VARCHAR(255) NOT NULL DEFAULT '',
      nguoi_tao VARCHAR(120) NOT NULL DEFAULT '', tao_at VARCHAR(19) NOT NULL,
      nguoi_chot VARCHAR(120) NOT NULL DEFAULT '', chot_at VARCHAR(19) NULL,
      pham_vi VARCHAR(10) NOT NULL DEFAULT '', ket_qua MEDIUMTEXT NULL,
      INDEX idx_kho (kho_id, trang_thai)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // thung_id NULL = hàng lẻ (nhiều dòng được); 1 thùng chỉ 1 dòng / phiên (UNIQUE) → 2 điện thoại quét trùng không đếm 2 lần
    await db(`CREATE TABLE IF NOT EXISTS oms_kiem_ke_dong (
      id INT AUTO_INCREMENT PRIMARY KEY,
      phien_id INT NOT NULL, thung_id INT NULL, product_id INT NOT NULL, so_luong INT NOT NULL,
      nguoi VARCHAR(120) NOT NULL DEFAULT '', at VARCHAR(19) NOT NULL,
      UNIQUE KEY uq_thung (phien_id, thung_id), INDEX idx_phien (phien_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // SP chọn sẵn lúc in tem trắng (người dùng yêu cầu 4/12/2026): quét chỉ cần nhập số; xoá dòng / huỷ phiên thì trả về SP này
    try { await db('ALTER TABLE oms_thung ADD COLUMN sp_tem INT NOT NULL DEFAULT 0'); } catch (e) {}
    // Mã đơn Sandbox của dòng trừ / cộng tồn theo đơn Sandbox (oms-ton-tu-dong.js), ref_id = 0
    try { await db("ALTER TABLE oms_ton_log ADD COLUMN ref_ma VARCHAR(40) NOT NULL DEFAULT ''"); } catch (e) {}
  }

  // Kho tài khoản được dùng: sale / kho theo chi nhánh được xem (+ kho dùng chung 0), admin mọi kho
  async function khoCuaToi(req) {
    const allow = viewCns(req.session.omsUser);
    return allow
      ? db(`SELECT id, ten_kho, chi_nhanh_id FROM oms_warehouses WHERE active=1 AND chi_nhanh_id IN (0, ${allow.map(() => '?').join(',')}) ORDER BY ten_kho`, allow)
      : db('SELECT id, ten_kho, chi_nhanh_id FROM oms_warehouses WHERE active=1 ORDER BY ten_kho');
  }
  async function khoOk(req, khoId) {
    return (await khoCuaToi(req)).find(k => k.id === Number(khoId)) || null;
  }
  const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
  const intOf = v => { const n = Math.round(Number(v)); return Number.isFinite(n) ? n : NaN; };

  // Cộng / đặt tồn trong 1 kết nối (giao dịch) + ghi log. dat = số mới (kiểm kê) hoặc them = số cộng thêm
  async function doiTon(conn, { kho_id, product_id, them, dat, loai, ref_id = 0, ref_ma = '', nguoi = '', ghi_chu = '' }) {
    const [[cur]] = await conn.query('SELECT so_luong FROM oms_ton WHERE kho_id=? AND product_id=? FOR UPDATE', [kho_id, product_id]);
    const truoc = Number(cur?.so_luong) || 0;
    const sau = dat !== undefined ? dat : truoc + them;
    const at = utcStr();
    await conn.query(`INSERT INTO oms_ton (kho_id, product_id, so_luong, cap_nhat_at) VALUES (?,?,?,?)
      ON DUPLICATE KEY UPDATE so_luong=VALUES(so_luong), cap_nhat_at=VALUES(cap_nhat_at)`, [kho_id, product_id, sau, at]);
    if (sau !== truoc || loai === 'kiem_ke') {
      await conn.query(`INSERT INTO oms_ton_log (kho_id, product_id, thay_doi, ton_sau, loai, ref_id, ref_ma, nguoi, at, ghi_chu)
        VALUES (?,?,?,?,?,?,?,?,?,?)`, [kho_id, product_id, sau - truoc, sau, loai, ref_id, String(ref_ma).slice(0, 40), nguoi, at, String(ghi_chu).slice(0, 500)]);
    }
    return { truoc, sau };
  }
  async function giaoDich(fn) {
    const conn = await getPool().getConnection();
    try {
      await conn.beginTransaction();
      const r = await fn(conn);
      await conn.commit();
      return r;
    } catch (e) { try { await conn.rollback(); } catch {} throw e; }
    finally { conn.release(); }
  }

  const thungSql = `SELECT t.*, p.ten_sp, p.ma_sp, w.ten_kho FROM oms_thung t
    LEFT JOIN oms_products p ON p.id=t.product_id LEFT JOIN oms_warehouses w ON w.id=t.kho_id`;
  const thungOut = t => ({ ...t, ma: maThung(t.id), tt_ten: TT_THUNG[t.trang_thai] || t.trang_thai });

  app.use('/oms/api/kho-hang', (req, res, next) => {
    if (!getPool()) return bad(res, 'OMS DB chưa cấu hình', 503);
    ensure().then(() => next(), e => bad(res, 'Lỗi tạo bảng tồn kho: ' + e.message, 500));
  });

  // Nhận hàng hoàn (quét ở tab Kho, người dùng yêu cầu 5/12/2026): trong 1 giao dịch
  // đánh dấu đơn đã nhận hoàn (chỉ khi chưa nhận → quét 2 lần không cộng 2 lần) + cộng tồn kho, ghi oms_ton_log loai 'hoan'.
  // Đơn Đang ship (hàng về trước khi hãng báo hoàn) → chuyển luôn Hoàn thành công.
  async function nhapHoan({ order, kho_id, product_id, so_luong, nguoi: ng, ly_do = '' }) {
    await ensure();
    return giaoDich(async conn => {
      const at = utcStr();
      const [r] = await conn.query(`UPDATE oms_orders SET da_nhan_hoan=1, nhan_hoan_at=?, hoan_tu_tt=trang_thai, trang_thai='Hoàn thành công'
          ${ly_do ? ', ly_do_hoan=?' : ''} WHERE id=? AND (da_nhan_hoan IS NULL OR da_nhan_hoan=0) AND trang_thai IN ('Đang ship','Hoàn thành công')`,
        ly_do ? [at, ly_do, order.id] : [at, order.id]);
      if (!r.affectedRows) return { daNhan: true };
      const t = await doiTon(conn, { kho_id, product_id, them: so_luong, loai: 'hoan', ref_id: order.id, nguoi: ng,
        ghi_chu: `Nhận hoàn đơn #${order.id}${order.ma_van_don ? ' · ' + order.ma_van_don : ''}` });
      return { ...t };
    });
  }

  // Huỷ nhận hoàn: trong 1 giao dịch bỏ dấu đã nhận hoàn, trả trạng thái, trừ lại tồn đã cộng (log 'hoan' − 'huy_hoan')
  async function huyNhapHoan({ order, ve_tt, da_lay_hang = 1, nguoi: ng }) {
    await ensure();
    return giaoDich(async conn => {
      const [r] = await conn.query(`UPDATE oms_orders SET da_nhan_hoan=0, nhan_hoan_at=NULL, hoan_tu_tt=NULL, trang_thai=?, da_lay_hang=?
        WHERE id=? AND da_nhan_hoan=1 AND trang_thai=?`, [ve_tt, da_lay_hang, order.id, order.trang_thai]);
      if (!r.affectedRows) return { khongDoi: true };
      const [rows] = await conn.query(`SELECT l.kho_id, l.product_id, SUM(l.thay_doi) AS so, p.ten_sp, w.ten_kho FROM oms_ton_log l
          LEFT JOIN oms_products p ON p.id=l.product_id LEFT JOIN oms_warehouses w ON w.id=l.kho_id
        WHERE l.ref_id=? AND l.loai IN ('hoan','huy_hoan') GROUP BY l.kho_id, l.product_id, p.ten_sp, w.ten_kho`, [order.id]);
      const tru = [];
      for (const x of rows) {
        const so = Number(x.so) || 0; if (so <= 0) continue;
        const t = await doiTon(conn, { kho_id: x.kho_id, product_id: x.product_id, them: -so, loai: 'huy_hoan', ref_id: order.id, nguoi: ng,
          ghi_chu: `Huỷ nhận hoàn đơn #${order.id}` });
        tru.push({ kho_id: x.kho_id, product_id: x.product_id, ten_sp: x.ten_sp, ten_kho: x.ten_kho, so, ...t });
      }
      return { tru };
    });
  }

  // Kho + sản phẩm cho các ô chọn
  app.get('/oms/api/kho-hang/init', kho, wrap(async (req, res) => {
    res.json({
      user: req.session.omsUser,
      kho: await khoCuaToi(req),
      sp: await db('SELECT id, ma_sp, ten_sp FROM oms_products WHERE active=1 ORDER BY ten_sp'),
    });
  }));

  // ---- Tem thùng ----
  // Tạo n thùng giống nhau. nhap_ton = hàng mới nhập (cộng vào tồn); không tick = tem cho hàng đang có trong kho
  // QR tem mới (ngắn, chữ hoa cho QR thưa hơn): /OMS/T/144 → trang thùng. Không cần đăng nhập (trang tự hỏi).
  app.get(/^\/oms\/t\/(\d{1,9})\/?$/i, (req, res) => res.redirect(302, '/oms-kho-hang.html?thung=' + maThung(Number(req.params[0]))));
  app.post('/oms/api/kho-hang/thung', kho, jsonParser, wrap(async (req, res) => {
    const b = req.body || {};
    const productId = intOf(b.product_id), soLuong = intOf(b.so_luong), soThung = intOf(b.so_thung || 1);
    const k = await khoOk(req, b.kho_id);
    if (!k) return bad(res, 'Chưa chọn kho (hoặc kho thuộc chi nhánh khác)');
    const [sp] = await db('SELECT id, ten_sp FROM oms_products WHERE id=?', [productId]);
    if (!sp) return bad(res, 'Chưa chọn sản phẩm');
    if (!(soLuong > 0 && soLuong <= 100000)) return bad(res, 'Số lượng mỗi thùng phải từ 1 đến 100.000');
    if (!(soThung > 0 && soThung <= 500)) return bad(res, 'Số thùng phải từ 1 đến 500');
    const nhap = b.nhap_ton ? 1 : 0, lo = String(b.lo || '').trim().slice(0, 60), ghiChu = String(b.ghi_chu || '').trim().slice(0, 255);
    const at = utcStr(), ai = nguoi(req);
    const ids = await giaoDich(async conn => {
      const out = [];
      for (let i = 0; i < soThung; i++) {
        const [r] = await conn.query(`INSERT INTO oms_thung (product_id, kho_id, so_luong, con_lai, trang_thai, lo, ghi_chu, nhap_ton, nguoi_tao, tao_at)
          VALUES (?,?,?,?, 'nguyen', ?,?,?,?,?)`, [productId, k.id, soLuong, soLuong, lo, ghiChu, nhap, ai, at]);
        out.push(r.insertId);
      }
      if (nhap) await doiTon(conn, { kho_id: k.id, product_id: productId, them: soLuong * soThung, loai: 'nhap', ref_id: out[0], nguoi: ai,
        ghi_chu: `Nhập ${soThung} thùng × ${soLuong} (${maThung(out[0])}${soThung > 1 ? '–' + maThung(out[out.length - 1]) : ''})${lo ? ' lô ' + lo : ''}` });
      return out;
    });
    const rows = await db(`${thungSql} WHERE t.id IN (?) ORDER BY t.id`, [ids]);
    res.json({ ok: true, thung: rows.map(thungOut) });
  }));

  // Tem trắng: n mã chưa có số lượng (SP chọn sẵn hoặc không), dán trước rồi gán khi quét kiểm kê. kho_id = kho sẽ dán (gán sẽ đặt lại theo kho của phiên)
  app.post('/oms/api/kho-hang/thung/trang', kho, jsonParser, wrap(async (req, res) => {
    const k = await khoOk(req, req.body?.kho_id);
    if (!k) return bad(res, 'Chưa chọn kho (hoặc kho thuộc chi nhánh khác)');
    const n = intOf(req.body?.so_tem);
    if (!(n > 0 && n <= 1000)) return bad(res, 'Số tem phải từ 1 đến 1.000');
    let sp = 0;
    if (req.body?.product_id) {
      const [r] = await db('SELECT id FROM oms_products WHERE id=?', [intOf(req.body.product_id)]);
      if (!r) return bad(res, 'Không thấy sản phẩm');
      sp = r.id;
    }
    const at = utcStr(), ai = nguoi(req);
    const ids = await giaoDich(async conn => {
      const out = [];
      for (let i = 0; i < n; i++) {
        const [r] = await conn.query(`INSERT INTO oms_thung (product_id, sp_tem, kho_id, so_luong, con_lai, trang_thai, nguoi_tao, tao_at)
          VALUES (?, ?, ?, 0, 0, 'trong', ?, ?)`, [sp, sp, k.id, ai, at]);
        out.push(r.insertId);
      }
      return out;
    });
    const rows = await db(`${thungSql} WHERE t.id IN (?) ORDER BY t.id`, [ids]);
    res.json({ ok: true, thung: rows.map(thungOut) });
  }));

  // Danh sách thùng (lọc kho / SP / trạng thái / mã)
  app.get('/oms/api/kho-hang/thung', kho, wrap(async (req, res) => {
    const khos = (await khoCuaToi(req)).map(k => k.id);
    if (!khos.length) return res.json([]);
    const w = ['t.kho_id IN (?)'], p = [khos];
    if (req.query.kho_id) { w.push('t.kho_id=?'); p.push(Number(req.query.kho_id)); }
    if (req.query.product_id) { w.push('t.product_id=?'); p.push(Number(req.query.product_id)); }
    if (req.query.trang_thai) { w.push('t.trang_thai IN (?)'); p.push(String(req.query.trang_thai).split(',')); }
    else w.push("t.trang_thai<>'huy'");
    const q = String(req.query.q || '').trim();
    if (q) {
      const id = idTuMa(q);
      if (id) { w.push('t.id=?'); p.push(id); }
      else { w.push('(p.ten_sp LIKE ? OR p.ma_sp LIKE ? OR t.lo LIKE ?)'); p.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    }
    const lim = Math.min(2000, Number(req.query.limit) || 500);
    res.json((await db(`${thungSql} WHERE ${w.join(' AND ')} ORDER BY t.id DESC LIMIT ${lim}`, p)).map(thungOut));
  }));

  // Xem 1 thùng theo mã / link QR (mở bằng camera thường của điện thoại cũng ra trang này)
  app.get('/oms/api/kho-hang/thung/tra', kho, wrap(async (req, res) => {
    const id = idTuMa(req.query.ma);
    if (!id) return bad(res, 'Mã thùng không hợp lệ');
    const [t] = await db(`${thungSql} WHERE t.id=?`, [id]);
    if (!t || !(await khoOk(req, t.kho_id))) return bad(res, `Không thấy thùng ${maThung(id)}`, 404);
    res.json(thungOut(t));
  }));

  // Đánh dấu đã in (đếm số lần in, để biết tem in lại)
  app.post('/oms/api/kho-hang/thung/da-in', kho, jsonParser, wrap(async (req, res) => {
    const ids = (req.body?.ids || []).map(Number).filter(Boolean).slice(0, 2000);
    if (ids.length) await db('UPDATE oms_thung SET in_lan=in_lan+1 WHERE id IN (?)', [ids]);
    res.json({ ok: true });
  }));

  // Huỷ tem in nhầm. Thùng đã qua kiểm kê thì không huỷ (số đã nằm trong tồn — điều chỉnh bằng kiểm kê).
  // Tem tạo kèm "hàng mới nhập" mà chưa kiểm kê → trừ lại phần đã cộng vào tồn.
  app.post('/oms/api/kho-hang/thung/huy', kho, jsonParser, wrap(async (req, res) => {
    const ids = (req.body?.ids || []).map(Number).filter(Boolean).slice(0, 500);
    if (!ids.length) return bad(res, 'Chưa chọn thùng');
    const khos = (await khoCuaToi(req)).map(k => k.id);
    const ai = nguoi(req);
    const kq = await giaoDich(async conn => {
      const [rows] = await conn.query('SELECT * FROM oms_thung WHERE id IN (?) FOR UPDATE', [ids]);
      const loi = [], ok = [];
      for (const t of rows) {
        if (!khos.includes(t.kho_id)) { loi.push(`${maThung(t.id)}: kho thuộc chi nhánh khác`); continue; }
        if (t.trang_thai === 'huy') continue;
        if (t.kiem_at) { loi.push(`${maThung(t.id)}: đã kiểm kê, không huỷ được (điều chỉnh bằng phiên kiểm kê)`); continue; }
        const [[dang]] = await conn.query(`SELECT COUNT(*) AS n FROM oms_kiem_ke_dong d JOIN oms_kiem_ke k ON k.id=d.phien_id
          WHERE d.thung_id=? AND k.trang_thai='dang'`, [t.id]);
        if (dang.n) { loi.push(`${maThung(t.id)}: đang nằm trong phiên kiểm kê chưa chốt`); continue; }
        await conn.query("UPDATE oms_thung SET trang_thai='huy', con_lai=0 WHERE id=?", [t.id]);
        if (t.nhap_ton && t.con_lai > 0) await doiTon(conn, { kho_id: t.kho_id, product_id: t.product_id, them: -t.con_lai,
          loai: 'huy_tem', ref_id: t.id, nguoi: ai, ghi_chu: `Huỷ tem ${maThung(t.id)}` });
        ok.push(t.id);
      }
      return { ok, loi };
    });
    res.json({ ok: true, huy: kq.ok.length, loi: kq.loi });
  }));

  // ---- Kiểm kê ----
  async function phienOk(req, id) {
    const [ph] = await db(`SELECT k.*, w.ten_kho FROM oms_kiem_ke k LEFT JOIN oms_warehouses w ON w.id=k.kho_id WHERE k.id=?`, [Number(id)]);
    if (!ph || !(await khoOk(req, ph.kho_id))) return null;
    return ph;
  }

  app.get('/oms/api/kho-hang/kiem-ke', kho, wrap(async (req, res) => {
    const khos = (await khoCuaToi(req)).map(k => k.id);
    if (!khos.length) return res.json([]);
    const admin = laAdmin(req);
    const rows = await db(`SELECT k.id, k.kho_id, w.ten_kho, k.trang_thai, k.ghi_chu, k.nguoi_tao, k.tao_at, k.nguoi_chot, k.chot_at, k.pham_vi,
      (SELECT COUNT(*) FROM oms_kiem_ke_dong d WHERE d.phien_id=k.id) AS so_dong,
      (SELECT COALESCE(SUM(so_luong),0) FROM oms_kiem_ke_dong d WHERE d.phien_id=k.id) AS tong_dem
      ${admin ? `, (SELECT COALESCE(SUM(d.so_luong * COALESCE(p.gia_nhap,0)),0) FROM oms_kiem_ke_dong d LEFT JOIN oms_products p ON p.id=d.product_id
        WHERE d.phien_id=k.id) AS gia_tri, IF(k.trang_thai='chot', k.ket_qua, NULL) AS ket_qua` : ''}
      FROM oms_kiem_ke k LEFT JOIN oms_warehouses w ON w.id=k.kho_id
      WHERE k.kho_id IN (?) ORDER BY k.id DESC LIMIT 100`, [khos]);
    if (admin) for (const r of rows) {
      r.gia_tri = Number(r.gia_tri) || 0;
      // Phiên đã chốt: dùng giá nhập lưu lúc chốt (nếu có)
      try { const kq = r.ket_qua && JSON.parse(r.ket_qua); if (kq?.giaLuc) r.gia_tri = kq.sp.reduce((a, x) => a + x.dem * (Number(x.gia) || 0), 0); } catch {}
      delete r.ket_qua;
    }
    res.json(rows);
  }));

  // Mở phiên mới (mỗi kho chỉ 1 phiên đang đếm; mở lại thì trả phiên đang có)
  app.post('/oms/api/kho-hang/kiem-ke', kho, jsonParser, wrap(async (req, res) => {
    const k = await khoOk(req, req.body?.kho_id);
    if (!k) return bad(res, 'Chưa chọn kho (hoặc kho thuộc chi nhánh khác)');
    const [dang] = await db("SELECT id FROM oms_kiem_ke WHERE kho_id=? AND trang_thai='dang' ORDER BY id LIMIT 1", [k.id]);
    if (dang) return res.json({ ok: true, id: dang.id, daCo: true });
    const r = await db('INSERT INTO oms_kiem_ke (kho_id, ghi_chu, nguoi_tao, tao_at) VALUES (?,?,?,?)',
      [k.id, String(req.body?.ghi_chu || '').trim().slice(0, 255), nguoi(req), utcStr()]);
    res.json({ ok: true, id: r.insertId });
  }));

  // Chi tiết phiên: các dòng đã quét + bảng so với sổ sách (phiên đã chốt: kết quả lưu lúc chốt)
  app.get('/oms/api/kho-hang/kiem-ke/:id', kho, wrap(async (req, res) => {
    const ph = await phienOk(req, req.params.id);
    if (!ph) return bad(res, 'Không thấy phiên kiểm kê', 404);
    const dong = await db(`SELECT d.*, p.ten_sp, p.ma_sp, t.so_luong AS tem_so, t.kho_id AS thung_kho, t.trang_thai AS thung_tt
      FROM oms_kiem_ke_dong d LEFT JOIN oms_products p ON p.id=d.product_id LEFT JOIN oms_thung t ON t.id=d.thung_id
      WHERE d.phien_id=? ORDER BY d.id DESC`, [ph.id]);
    dong.forEach(d => { if (d.thung_id) d.ma = maThung(d.thung_id); });
    let tongHop;
    if (ph.trang_thai === 'chot' && ph.ket_qua) tongHop = JSON.parse(ph.ket_qua);
    else {
      const ton = await db('SELECT product_id, so_luong FROM oms_ton WHERE kho_id=?', [ph.kho_id]);
      const thungSo = await db("SELECT id, product_id, con_lai, trang_thai FROM oms_thung WHERE kho_id=? AND trang_thai IN ('nguyen','mo')", [ph.kho_id]);
      tongHop = tongHopPhien(Object.fromEntries(ton.map(r => [r.product_id, r.so_luong])), dong, thungSo, req.query.pham_vi === 'toan_kho' ? 'toan_kho' : 'da_dem');
      tongHop.thungThieu = tongHop.thungThieu.map(t => ({ ...t, ma: maThung(t.id) }));
    }
    const ten = Object.fromEntries((await db('SELECT id, ten_sp, ma_sp FROM oms_products')).map(p => [p.id, p]));
    tongHop.sp.forEach(s => { s.ten_sp = ten[s.product_id]?.ten_sp || `SP #${s.product_id}`; s.ma_sp = ten[s.product_id]?.ma_sp || ''; });
    tongHop.sp.sort((a, b) => a.ten_sp.localeCompare(b.ten_sp, 'vi'));
    tongHop.thungThieu.forEach(t => { t.ten_sp = ten[t.product_id]?.ten_sp || ''; });
    if (laAdmin(req)) {
      // Phiên đã chốt có giá lưu lúc chốt → giữ; còn lại theo giá nhập hiện tại ở danh sách SP
      const gn = tongHop.giaLuc ? null : await giaNhapMap();
      let tong = 0, thieuGia = 0;
      for (const s of tongHop.sp) {
        if (gn) s.gia = gn[s.product_id] || 0;
        s.gia_tri = s.dem * (Number(s.gia) || 0); tong += s.gia_tri;
        if (s.dem > 0 && !(Number(s.gia) > 0)) thieuGia++;
      }
      tongHop.tongGiaTri = tong; tongHop.thieuGia = thieuGia;
    } else {
      tongHop.sp.forEach(s => { delete s.gia; delete s.gia_tri; });
      delete tongHop.giaLuc;
    }
    delete ph.ket_qua;
    res.json({ phien: ph, dong, tongHop });
  }));

  // Quét 1 thùng vào phiên. so_luong bỏ trống = số mặc định (còn lại trên sổ). Quét lại thùng đã có → trả dòng cũ (trung: true)
  app.post('/oms/api/kho-hang/kiem-ke/:id/quet', kho, jsonParser, wrap(async (req, res) => {
    const ph = await phienOk(req, req.params.id);
    if (!ph) return bad(res, 'Không thấy phiên kiểm kê', 404);
    if (ph.trang_thai !== 'dang') return bad(res, 'Phiên đã chốt / huỷ');
    const id = idTuMa(req.body?.ma);
    if (!id) return bad(res, `"${String(req.body?.ma || '').slice(0, 60)}" không phải mã thùng`);
    const [t] = await db(`${thungSql} WHERE t.id=?`, [id]);
    if (!t) return bad(res, `Không thấy thùng ${maThung(id)}`, 404);
    if (t.trang_thai === 'huy') return bad(res, `Thùng ${maThung(id)} đã huỷ tem — bóc tem, in tem mới`);
    const [cu] = await db('SELECT * FROM oms_kiem_ke_dong WHERE phien_id=? AND thung_id=?', [ph.id, id]);
    const thung = thungOut(t), khacKho = t.kho_id !== ph.kho_id && t.trang_thai !== 'trong' ? t.ten_kho || `kho #${t.kho_id}` : '';
    // Tem trắng: chưa ghi gì, trang hiện bảng chọn SP + số lượng rồi gọi /gan
    if (t.trang_thai === 'trong') return res.json({ ok: true, canGan: true, thung });
    if (cu) return res.json({ ok: true, trung: true, dong: cu, thung, khacKho, ganPhienNay: t.gan_phien === ph.id && !t.kiem_at });
    let so = req.body?.so_luong === undefined || req.body.so_luong === '' ? soMacDinh(t) : intOf(req.body.so_luong);
    if (!(so >= 0 && so <= 1000000)) return bad(res, 'Số lượng không hợp lệ');
    const at = utcStr();
    try {
      const r = await db('INSERT INTO oms_kiem_ke_dong (phien_id, thung_id, product_id, so_luong, nguoi, at) VALUES (?,?,?,?,?,?)',
        [ph.id, id, t.product_id, so, nguoi(req), at]);
      res.json({ ok: true, dong: { id: r.insertId, phien_id: ph.id, thung_id: id, product_id: t.product_id, so_luong: so, at }, thung, khacKho });
    } catch (e) {
      if (e.code !== 'ER_DUP_ENTRY') throw e;
      const [d] = await db('SELECT * FROM oms_kiem_ke_dong WHERE phien_id=? AND thung_id=?', [ph.id, id]);
      res.json({ ok: true, trung: true, dong: d, thung, khacKho });
    }
  }));

  // Gán tem trắng = SP + số lượng đếm được, ghi luôn dòng kiểm kê. Thùng vừa gán trong chính phiên này (chưa chốt) thì gán lại được
  // (chọn nhầm SP). Thùng đã có SP từ trước → chỉ sửa số qua dòng kiểm kê.
  app.post('/oms/api/kho-hang/kiem-ke/:id/gan', kho, jsonParser, wrap(async (req, res) => {
    const ph = await phienOk(req, req.params.id);
    if (!ph) return bad(res, 'Không thấy phiên kiểm kê', 404);
    if (ph.trang_thai !== 'dang') return bad(res, 'Phiên đã chốt / huỷ');
    const id = idTuMa(req.body?.ma);
    if (!id) return bad(res, 'Mã thùng không hợp lệ');
    const [sp] = await db('SELECT id FROM oms_products WHERE id=?', [intOf(req.body?.product_id)]);
    if (!sp) return bad(res, 'Chưa chọn sản phẩm');
    const so = intOf(req.body?.so_luong);
    if (!(so > 0 && so <= 1000000)) return bad(res, 'Số lượng phải > 0');
    const ai = nguoi(req), at = utcStr();
    const kq = await giaoDich(async conn => {
      const [[t]] = await conn.query('SELECT * FROM oms_thung WHERE id=? FOR UPDATE', [id]);
      if (!t) return { loi: `Không thấy thùng ${maThung(id)}` };
      const lai = t.gan_phien === ph.id && !t.kiem_at && t.trang_thai !== 'huy';
      if (t.trang_thai !== 'trong' && !lai) return { loi: `Thùng ${maThung(id)} đã có sản phẩm — sửa số ở danh sách đã quét` };
      await conn.query("UPDATE oms_thung SET product_id=?, so_luong=?, con_lai=?, trang_thai='nguyen', kho_id=?, gan_phien=? WHERE id=?",
        [sp.id, so, so, ph.kho_id, ph.id, id]);
      await conn.query(`INSERT INTO oms_kiem_ke_dong (phien_id, thung_id, product_id, so_luong, nguoi, at) VALUES (?,?,?,?,?,?)
        ON DUPLICATE KEY UPDATE product_id=VALUES(product_id), so_luong=VALUES(so_luong), nguoi=VALUES(nguoi), at=VALUES(at)`,
        [ph.id, id, sp.id, so, ai, at]);
      return { ok: true };
    });
    if (kq.loi) return bad(res, kq.loi);
    const [t] = await db(`${thungSql} WHERE t.id=?`, [id]);
    res.json({ ok: true, thung: thungOut(t) });
  }));

  // Hàng lẻ (không có thùng / chưa dán tem)
  app.post('/oms/api/kho-hang/kiem-ke/:id/le', kho, jsonParser, wrap(async (req, res) => {
    const ph = await phienOk(req, req.params.id);
    if (!ph) return bad(res, 'Không thấy phiên kiểm kê', 404);
    if (ph.trang_thai !== 'dang') return bad(res, 'Phiên đã chốt / huỷ');
    const [sp] = await db('SELECT id FROM oms_products WHERE id=?', [intOf(req.body?.product_id)]);
    if (!sp) return bad(res, 'Chưa chọn sản phẩm');
    const so = intOf(req.body?.so_luong);
    if (!(so > 0 && so <= 1000000)) return bad(res, 'Số lượng phải > 0');
    const r = await db('INSERT INTO oms_kiem_ke_dong (phien_id, thung_id, product_id, so_luong, nguoi, at) VALUES (?,NULL,?,?,?,?)',
      [ph.id, sp.id, so, nguoi(req), utcStr()]);
    res.json({ ok: true, id: r.insertId });
  }));

  // Sửa số / xoá 1 dòng
  app.put('/oms/api/kho-hang/kiem-ke/:id/dong/:dong', kho, jsonParser, wrap(async (req, res) => {
    const ph = await phienOk(req, req.params.id);
    if (!ph || ph.trang_thai !== 'dang') return bad(res, 'Phiên không còn mở');
    const so = intOf(req.body?.so_luong);
    if (!(so >= 0 && so <= 1000000)) return bad(res, 'Số lượng không hợp lệ');
    await db('UPDATE oms_kiem_ke_dong SET so_luong=?, nguoi=?, at=? WHERE id=? AND phien_id=?', [so, nguoi(req), utcStr(), Number(req.params.dong), ph.id]);
    res.json({ ok: true });
  }));
  app.delete('/oms/api/kho-hang/kiem-ke/:id/dong/:dong', kho, wrap(async (req, res) => {
    const ph = await phienOk(req, req.params.id);
    if (!ph || ph.trang_thai !== 'dang') return bad(res, 'Phiên không còn mở');
    const [d] = await db('SELECT thung_id FROM oms_kiem_ke_dong WHERE id=? AND phien_id=?', [Number(req.params.dong), ph.id]);
    await db('DELETE FROM oms_kiem_ke_dong WHERE id=? AND phien_id=?', [Number(req.params.dong), ph.id]);
    // Thùng vừa gán trong phiên này → về tem trắng (quét lại để gán đúng)
    if (d?.thung_id) await db(`UPDATE oms_thung SET product_id=sp_tem, so_luong=0, con_lai=0, trang_thai='trong', gan_phien=0
      WHERE id=? AND gan_phien=? AND kiem_at IS NULL`, [d.thung_id, ph.id]);
    res.json({ ok: true });
  }));

  app.post('/oms/api/kho-hang/kiem-ke/:id/huy', kho, wrap(async (req, res) => {
    const ph = await phienOk(req, req.params.id);
    if (!ph) return bad(res, 'Không thấy phiên kiểm kê', 404);
    const r = await db("UPDATE oms_kiem_ke SET trang_thai='huy', nguoi_chot=?, chot_at=? WHERE id=? AND trang_thai='dang'", [nguoi(req), utcStr(), ph.id]);
    if (r.affectedRows) await db(`UPDATE oms_thung SET product_id=sp_tem, so_luong=0, con_lai=0, trang_thai='trong', gan_phien=0
      WHERE gan_phien=? AND kiem_at IS NULL`, [ph.id]);
    res.json({ ok: true });
  }));

  // Chốt: tồn của các SP trong phạm vi = số đếm; thùng đã quét cập nhật số còn lại / trạng thái (thùng kho khác chuyển về kho này);
  // thùng còn trên sổ mà không quét thấy → "không thấy", còn lại 0. pham_vi: da_dem (chỉ SP có quét) | toan_kho (SP không đếm → 0)
  app.post('/oms/api/kho-hang/kiem-ke/:id/chot', requireRole('admin', 'warehouse'), jsonParser, wrap(async (req, res) => {
    const ph = await phienOk(req, req.params.id);
    if (!ph) return bad(res, 'Không thấy phiên kiểm kê', 404);
    const phamVi = req.body?.pham_vi === 'toan_kho' ? 'toan_kho' : 'da_dem';
    const ai = nguoi(req);
    const kq = await giaoDich(async conn => {
      const [u] = await conn.query("UPDATE oms_kiem_ke SET trang_thai='chot', nguoi_chot=?, chot_at=?, pham_vi=? WHERE id=? AND trang_thai='dang'",
        [ai, utcStr(), phamVi, ph.id]);
      if (!u.affectedRows) throw Object.assign(new Error('Phiên đã chốt / huỷ'), { status: 400 });
      const [dong] = await conn.query('SELECT * FROM oms_kiem_ke_dong WHERE phien_id=?', [ph.id]);
      const [ton] = await conn.query('SELECT product_id, so_luong FROM oms_ton WHERE kho_id=? FOR UPDATE', [ph.kho_id]);
      const [thungSo] = await conn.query("SELECT id, product_id, con_lai, trang_thai FROM oms_thung WHERE kho_id=? AND trang_thai IN ('nguyen','mo') FOR UPDATE", [ph.kho_id]);
      const th = tongHopPhien(Object.fromEntries(ton.map(r => [r.product_id, r.so_luong])), dong, thungSo, phamVi);
      const at = utcStr();
      for (const s of th.sp) {
        await doiTon(conn, { kho_id: ph.kho_id, product_id: s.product_id, dat: s.dem, loai: 'kiem_ke', ref_id: ph.id, nguoi: ai,
          ghi_chu: `Kiểm kê #${ph.id}: sổ ${s.so_sach}, đếm ${s.dem}` });
      }
      for (const d of dong) {
        if (!d.thung_id) continue;
        const [[t]] = await conn.query('SELECT so_luong FROM oms_thung WHERE id=? FOR UPDATE', [d.thung_id]);
        if (!t) continue;
        await conn.query('UPDATE oms_thung SET con_lai=?, trang_thai=?, kho_id=?, kiem_at=? WHERE id=?',
          [d.so_luong, ttTheoSo(d.so_luong, t.so_luong), ph.kho_id, at, d.thung_id]);
      }
      for (const t of th.thungThieu) {
        await conn.query("UPDATE oms_thung SET con_lai=0, trang_thai='khong_thay', kiem_at=? WHERE id=?", [at, t.id]);
      }
      th.thungThieu = th.thungThieu.map(t => ({ ...t, ma: maThung(t.id) }));
      // Ghi giá nhập lúc chốt → giá trị hàng tồn của phiên không đổi khi sau này sửa giá
      const [gia] = await conn.query('SELECT id, gia_nhap FROM oms_products');
      const gm = Object.fromEntries(gia.map(p => [p.id, Number(p.gia_nhap) || 0]));
      th.sp.forEach(s => { s.gia = gm[s.product_id] || 0; });
      th.giaLuc = at;
      await conn.query('UPDATE oms_kiem_ke SET ket_qua=? WHERE id=?', [JSON.stringify(th), ph.id]);
      return th;
    }).catch(e => { if (e.status) return { loi: e.message }; throw e; });
    if (kq.loi) return bad(res, kq.loi);
    res.json({ ok: true, sp: kq.sp.length, thungThieu: kq.thungThieu.length });
  }));

  // ---- Tồn kho ----
  app.get('/oms/api/kho-hang/ton', kho, wrap(async (req, res) => {
    const khos = (await khoCuaToi(req)).map(k => k.id);
    if (!khos.length) return res.json([]);
    const kId = Number(req.query.kho_id) || 0;
    const ids = kId ? khos.filter(k => k === kId) : khos;
    if (!ids.length) return res.json([]);
    // Giá nhập / giá trị tồn chỉ trả cho admin (kho không xem được)
    res.json(await db(`SELECT x.kho_id, w.ten_kho, x.product_id, p.ten_sp, p.ma_sp, x.so_luong, x.cap_nhat_at,
        ${laAdmin(req) ? 'COALESCE(p.gia_nhap,0) AS gia_nhap, x.so_luong * COALESCE(p.gia_nhap,0) AS gia_tri,' : ''}
        (SELECT COUNT(*) FROM oms_thung t WHERE t.kho_id=x.kho_id AND t.product_id=x.product_id AND t.trang_thai='nguyen') AS thung_nguyen,
        (SELECT COUNT(*) FROM oms_thung t WHERE t.kho_id=x.kho_id AND t.product_id=x.product_id AND t.trang_thai='mo') AS thung_mo
      FROM oms_ton x LEFT JOIN oms_products p ON p.id=x.product_id LEFT JOIN oms_warehouses w ON w.id=x.kho_id
      WHERE x.kho_id IN (?) ORDER BY w.ten_kho, p.ten_sp`, [ids]));
  }));

  app.get('/oms/api/kho-hang/ton/log', kho, wrap(async (req, res) => {
    const khos = (await khoCuaToi(req)).map(k => k.id);
    if (!khos.length) return res.json([]);
    const w = ['l.kho_id IN (?)'], p = [khos];
    if (req.query.kho_id) { w.push('l.kho_id=?'); p.push(Number(req.query.kho_id)); }
    if (req.query.product_id) { w.push('l.product_id=?'); p.push(Number(req.query.product_id)); }
    res.json(await db(`SELECT l.*, p.ten_sp, w.ten_kho FROM oms_ton_log l
      LEFT JOIN oms_products p ON p.id=l.product_id LEFT JOIN oms_warehouses w ON w.id=l.kho_id
      WHERE ${w.join(' AND ')} ORDER BY l.id DESC LIMIT 300`, p));
  }));

  return { nhapHoan, huyNhapHoan, ensure, doiTon, giaoDich };
}
