// thuong-sp.js — THƯỞNG SẢN PHẨM cho NV Phát triển sản phẩm (trang /thuong-sp.html, menu cạnh "Thưởng, Phạt")
//
// Người dùng yêu cầu 15/12/2026 (bảng "Chương Trình Thưởng PTSP"). Người nhận = Quản lý của SP ở danh sách SP
// (loadOwners: OMS / Google Sheet). Số đơn của SP trong ngày = số trang Sản phẩm (báo cáo SP Sandbox 1 ngày + đơn OMS
// chi nhánh được tick ở trang Marketing), mặc định ĐƠN CHỐT (`dem` = 'contact' thì đếm contact).
//  1. Thưởng theo sản phẩm (bảng `mocNgay`): số đơn / ngày của 1 SP đạt mốc → thưởng. Mỗi mốc / SP 1 lần duy nhất
//     (tính từ `batDau`; mốc đã thưởng trước đó nhập ở `mocDaNhan`), không cộng dồn, nhảy mốc chỉ tính mốc cao nhất.
//     Sau mốc cuối (400 đơn): mỗi lần tăng thêm `buocDon` (100) đơn là 1 mốc mới, tiền tăng `buocTien` (200k) / mốc
//     (500 đơn = 1,2tr, 600 = 1,4tr…).
//  2. Thưởng theo tháng (`mucTu` × `mocSp` → `tienThang`): đếm SP của PTSP có tổng đơn tháng ≥ ngưỡng từng mức
//     (mức 1: 600–999, mức 2: 1000–1799, mức 3: ≥ 1800). SP mức cao được tính cả ở mức thấp hơn (vd 6 SP mức 1 + 2 SP
//     mức 2 → 8 SP mức 1). Mỗi tháng chỉ 1 mốc + 1 mức: lấy khoản thưởng lớn nhất.
// Cache số từng ngày ở DATA_DIR/thuong-sp.json { cfg, ngay: { 'YYYY-MM-DD': { v, at, full, rows:[{sp, ql, contact, chot}] } } }.
// Nhiều tiến trình (CLAUDE.md): commit(fn) đọc file mới nhất → sửa → ghi file tạm rồi đổi tên, .bak; cả hai hỏng thì
// từ chối ghi. API dưới /api/salary… nên middleware chỉ-admin trong server.js chặn sẵn.
import fs from 'node:fs';
import path from 'node:path';

export const CFG_MAC_DINH = () => ({
  batDau: '2026-11-01',
  dem: 'chot',          // 'chot' = đơn chốt | 'contact'
  mocNgay: [[30, 100000], [50, 200000], [100, 400000], [200, 600000], [300, 800000], [400, 1000000]].map(([moc, tien]) => ({ moc, tien })),
  buocDon: 100, buocTien: 200000,
  mucTu: [600, 1000, 1800],
  mocSp: [2, 4, 6, 8, 10],
  tienThang: [
    [500000, 1000000, 1500000, 2000000, 2500000],
    [1000000, 2000000, 3000000, 4000000, 5000000],
    [2000000, 4000000, 6000000, 8000000, 10000000],
  ],
  // { 'Tên SP': mốc cao nhất (số đơn) đã thưởng trước khi có trang } — người dùng gửi 15/12/2026 (mốc 1 = 30 … mốc 6 = 400).
  // Tên ngắn khớp tên SP đầy đủ (`khopDaNhan`: chứa nhau nguyên từ, vd "hud" → "Hud hiển thị tốc độ ô tô").
  mocDaNhan: { ...MOC_DA_NHAN },
});
export const MOC_DA_NHAN = {
  'Balo Phao Bơi': 200, 'Carplay': 50, 'Thanh phản xạ': 30, 'Dây Kháng Lực T-FIT': 30, 'Đài chườm chân tay': 50,
  'Tai nghe TD - G1': 30, 'Bình ủ trà 2 lớp': 50, 'Đèn Sinh Tồn TD-3': 400, 'Đài sen phun nước': 100,
  'Máy vệ sinh hơi nước': 200, 'Đèn hoa hồng tú cầu': 30, 'Máy lọc không khí ô tô': 30, 'Bộ tập nhảy tăng chiều cao': 200,
  'Túi đựng đồ trong cốp TD Stuff': 30, 'Túi đeo hông kháng nước': 30, 'Túi giữ lạnh insulin': 50, 'Máy đo nồng độ cồn': 100,
  'X-Light': 100, 'Pickleball': 300, 'Thiết Bị Tập Luyện Hồi Phục Chức Năng Bàn Tay': 50, 'Hud': 100,
};

const CACHE_V = 1;
const laNgay = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const n0 = v => { const x = Math.round(Number(String(v == null ? '' : v).replace(/[^\d.-]/g, ''))); return Number.isFinite(x) && x > 0 ? x : 0; };
export const congNgay = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const cuoiThang = thang => { const [y, m] = thang.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const ntMacDinh = s => String(s == null ? '' : s).replace(/[đĐ]/g, 'd').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// SP không có PTSP nhận thưởng (Quản lý trống / Admin)
export const coPtsp = (ql, nt = ntMacDinh) => { const k = nt(ql); return !!k && k !== 'admin'; };

export function chuanCfg(b) {
  const md = CFG_MAC_DINH(), o = b && typeof b === 'object' ? b : {};
  let mocNgay = Array.isArray(o.mocNgay) ? o.mocNgay.map(x => ({ moc: n0(x && x.moc), tien: n0(x && x.tien) })).filter(x => x.moc && x.tien) : [];
  if (!mocNgay.length) mocNgay = md.mocNgay;
  mocNgay.sort((a, b) => a.moc - b.moc);
  const mucTu = Array.isArray(o.mucTu) && o.mucTu.length === 3 && o.mucTu.every(n0) ? o.mucTu.map(n0) : md.mucTu;
  const mocSp = Array.isArray(o.mocSp) && o.mocSp.length === 5 && o.mocSp.every(n0) ? o.mocSp.map(n0) : md.mocSp;
  const tienThang = Array.isArray(o.tienThang) && o.tienThang.length === 3 && o.tienThang.every(r => Array.isArray(r) && r.length === 5)
    ? o.tienThang.map(r => r.map(n0)) : md.tienThang;
  return {
    batDau: laNgay(o.batDau) ? o.batDau : md.batDau,
    dem: o.dem === 'contact' ? 'contact' : 'chot',
    mocNgay,
    buocDon: o.buocDon === undefined ? md.buocDon : n0(o.buocDon),   // 0 = không có mốc sau mốc cuối
    buocTien: o.buocTien === undefined ? md.buocTien : n0(o.buocTien),
    mucTu: [...mucTu].sort((a, b) => a - b), mocSp: [...mocSp].sort((a, b) => a - b), tienThang,
    mocDaNhan: o.mocDaNhan && typeof o.mocDaNhan === 'object'
      ? Object.fromEntries(Object.entries(o.mocDaNhan).map(([k, v]) => [String(k).trim().slice(0, 120), n0(v)]).filter(([k, v]) => k && v))
      : md.mocDaNhan,
  };
}

// Mốc cao nhất đạt được với `don` đơn / ngày → { moc, tien } | null (gồm các mốc nối dài sau mốc cuối)
export function mocNgayDat(don, cfg) {
  const ds = cfg.mocNgay;
  let m = null;
  for (const x of ds) if (don >= x.moc) m = x;
  if (!m) return null;
  const cuoi = ds[ds.length - 1];
  if (m === cuoi && cfg.buocDon > 0) {
    const k = Math.floor((don - cuoi.moc) / cfg.buocDon);
    if (k > 0) return { moc: cuoi.moc + k * cfg.buocDon, tien: cuoi.tien + k * cfg.buocTien };
  }
  return { moc: m.moc, tien: m.tien };
}

// Mốc đã nhận trước của SP có khoá (nt) k: tên trùng, hoặc tên này chứa tên kia nguyên từ (≥ 3 ký tự); nhiều tên khớp → tên dài nhất
export function khopDaNhan(k, mocDaNhan, nt = ntMacDinh) {
  let best = null, diem = 0;
  for (const [ten, moc] of Object.entries(mocDaNhan || {})) {
    const x = nt(ten);
    if (!x || !k) continue;
    const khop = x === k || (x.length >= 3 && (' ' + k + ' ').includes(' ' + x + ' ')) || (k.length >= 3 && (' ' + x + ' ').includes(' ' + k + ' '));
    const d = !khop ? 0 : x === k ? Infinity : x.length;
    if (d > diem) { best = { ten, moc }; diem = d; }
  }
  return best;
}

// Mức của 1 SP theo tổng đơn tháng: 0 = chưa đạt, 1..3
export const mucCua = (don, cfg) => cfg.mucTu.reduce((m, tu, i) => (don >= tu ? i + 1 : m), 0);

// Thưởng tháng của 1 PTSP. dsDon = tổng đơn tháng từng SP của PTSP → { dem:[SP đạt ≥ mức 1, ≥ mức 2, ≥ mức 3], muc, moc, soSp, tien }
export function thuongThang(dsDon, cfg) {
  const dem = cfg.mucTu.map(tu => dsDon.filter(d => d >= tu).length);
  let best = { muc: 0, moc: 0, soSp: 0, tien: 0 };
  dem.forEach((n, i) => cfg.mocSp.forEach((sp, j) => {
    const tien = (cfg.tienThang[i] || [])[j] || 0;
    if (n >= sp && tien > best.tien) best = { muc: i + 1, moc: j + 1, soSp: sp, tien };
  }));
  return { dem, ...best };
}

/* Tính thưởng 1 tháng. ngay = { d: { rows:[{sp, ql, contact, chot}] } } đủ từ batDau; qlOf(tenSP) → Quản lý hiện tại.
   → { ngay:[khoản thưởng SP], sp:[SP trong tháng], theoThang:[thưởng tháng từng PTSP], tong:{ql:{sp, thang, tong, tamTinh}} } */
export function tinhThuongSp({ thang, homNay, ngay, cfg, qlOf = null, nt = ntMacDinh }) {
  const dau = thang + '-01', cuoi = cuoiThang(thang);
  const het = cuoi < homNay ? cuoi : homNay;
  const donOf = r => (cfg.dem === 'contact' ? +r.contact : +r.chot) || 0;
  const qlCua = r => (qlOf && qlOf(r.sp)) || r.ql || '';
  // Mốc đã nhận trước (nhập ở Cài đặt), khớp tên lần đầu gặp SP
  const daNhan = {}, khopTruoc = {};
  const lay = k => {
    if (!(k in daNhan)) { const b = khopDaNhan(k, cfg.mocDaNhan, nt); daNhan[k] = b ? b.moc : 0; if (b) khopTruoc[k] = b.ten; }
    return daNhan[k];
  };
  const awards = [], spThang = {};
  for (let d = cfg.batDau; d <= het; d = congNgay(d, 1)) {
    const N = ngay[d];
    if (!N) continue;
    const gop = {};   // cùng SP 2 dòng (Sandbox + OMS riêng tên) → cộng
    for (const r of N.rows || []) {
      const k = nt(r.sp); if (!k) continue;
      const g = gop[k] ||= { sp: r.sp, ql: qlCua(r), don: 0 };
      g.don += donOf(r);
    }
    for (const [k, g] of Object.entries(gop)) {
      if (d >= dau) {
        const t = spThang[k] ||= { sp: g.sp, ql: g.ql, don: 0, maxNgay: 0, ngayMax: '' };
        t.don += g.don; t.ql = g.ql;
        if (g.don > t.maxNgay) { t.maxNgay = g.don; t.ngayMax = d; }
      }
      const truoc = lay(k);
      const m = mocNgayDat(g.don, cfg);
      if (!m || m.moc <= truoc) continue;
      daNhan[k] = m.moc;
      if (d >= dau) awards.push({ ngay: d, sp: g.sp, ql: g.ql, don: g.don, moc: m.moc, tien: m.tien, truoc, tamTinh: d >= homNay, coPtsp: coPtsp(g.ql, nt) });
    }
  }
  const sp = Object.entries(spThang).map(([k, t]) => ({ ...t, muc: mucCua(t.don, cfg), mocCao: daNhan[k] || 0, khopTruoc: khopTruoc[k] || '' }))
    .sort((a, b) => b.don - a.don);
  // Tên ở "Mốc đã thưởng trước" không khớp SP nào có số liệu từ batDau (gõ khác tên Sandbox?)
  const daDung = new Set(Object.values(khopTruoc));
  const daNhanChuaKhop = Object.keys(cfg.mocDaNhan || {}).filter(t => !daDung.has(t));
  const theoQl = {};
  for (const t of sp) if (coPtsp(t.ql, nt)) (theoQl[t.ql] ||= []).push(t.don);
  const tamTinhThang = cuoi >= homNay;
  const thangDs = Object.entries(theoQl).map(([ql, ds]) => ({ ql, ...thuongThang(ds, cfg), tamTinh: tamTinhThang }))
    .sort((a, b) => b.tien - a.tien);
  const tong = {};
  const T = ql => (tong[ql] ||= { sp: 0, thang: 0, tong: 0, tamTinh: 0 });
  for (const a of awards) if (a.coPtsp) { const x = T(a.ql); x.sp += a.tien; x.tong += a.tien; if (a.tamTinh) x.tamTinh += a.tien; }
  for (const t of thangDs) if (t.tien) { const x = T(t.ql); x.thang += t.tien; x.tong += t.tien; if (t.tamTinh) x.tamTinh += t.tien; }
  return { ngay: awards, sp, theoThang: thangDs, tong, daNhanChuaKhop };
}

export function mountThuongSp(app, { express, DATA_DIR, layNgay, layQl, nt = ntMacDinh }) {
  const FILE = path.join(DATA_DIR, 'thuong-sp.json');
  const BAK = FILE + '.bak';
  const parse = f => {
    const s = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!s || typeof s.ngay !== 'object' || !s.ngay) throw new Error('sai định dạng');
    return s;
  };
  function read() {
    try { return parse(FILE); } catch (e) {
      if (!fs.existsSync(FILE) && !fs.existsSync(BAK)) return { cfg: null, ngay: {} };
      try { return parse(BAK); } catch { throw new Error('File thưởng sản phẩm bị hỏng (' + e.message + ')'); }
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
      try { parse(BAK); fs.copyFileSync(BAK, FILE); console.error('[THUONG-SP] file lỗi → khôi phục từ .bak'); }
      catch { console.error('[THUONG-SP] file lỗi và không có .bak đọc được'); }
    }
  }
  const cfgOf = s => chuanCfg(s.cfg || {});
  // Cài đặt đã lưu trước khi có danh sách mốc đã thưởng (người dùng gửi 15/12/2026) → nạp danh sách đó
  try { commit(s => { if (!s.cfg || (s.cfg.mocDaNhan && Object.keys(s.cfg.mocDaNhan).length) || s.cfg.napDaNhan) return false;
    s.cfg.mocDaNhan = { ...MOC_DA_NHAN }; s.cfg.napDaNhan = 1; }); } catch (e) { console.error('[THUONG-SP]', e.message); }
  const homNayVN = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  // Hôm nay 10 phút, 3 ngày gần 1 giờ, 14 ngày gần 12 giờ, cũ hơn giữ luôn (thiếu OMS: 1 giờ)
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

  async function tinh(thang, lamMoi) {
    const homNay = homNayVN();
    const cfg = cfgOf(read());
    const dau = thang + '-01', cuoi = cuoiThang(thang);
    const het = cuoi < homNay ? cuoi : homNay;
    const s0 = read(), can = [], loi = [];
    for (let d = cfg.batDau; d <= het; d = congNgay(d, 1))
      if ((lamMoi && d >= dau) || !conHan(s0.ngay[d], d, homNay)) can.push(d);
    await chay(can, 3, async d => {
      try {
        const x = await layNgay(d);
        commit(st => { st.ngay[d] = { v: CACHE_V, at: new Date().toISOString(), full: !!x.full, rows: x.rows }; });
      } catch (e) { loi.push(d + ': ' + e.message); }
    });
    let qlOf = null, loiQl = '';
    try { qlOf = await layQl(); } catch (e) { loiQl = e.message; }
    const s = read();
    const kq = tinhThuongSp({ thang, homNay, ngay: s.ngay, cfg, qlOf, nt });
    const thieuOms = Object.keys(s.ngay).filter(d => d >= dau && d <= het && !s.ngay[d].full).sort();
    return { ok: true, thang, homNay, cfg, ...kq, loi, loiQl, thieuOms };
  }

  // GET /api/salary/thuong-sp?thang=YYYY-MM[&lamMoi=1]
  app.get('/api/salary/thuong-sp', async (req, res) => {
    const thang = String(req.query.thang || '');
    if (!/^\d{4}-\d{2}$/.test(thang)) return res.json({ ok: false, message: 'Sai tháng' });
    try { res.json(await tinh(thang, req.query.lamMoi === '1')); }
    catch (e) { res.json({ ok: false, message: e.message }); }
  });
  // POST /api/salary/thuong-sp/cfg {cfg} | {macDinh:true}
  app.post('/api/salary/thuong-sp/cfg', express.json(), (req, res) => {
    const me = (req.session && req.session.user) || {};
    if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const b = req.body || {};
    const cfg = b.macDinh ? CFG_MAC_DINH() : chuanCfg(b.cfg);
    try { commit(s => { s.cfg = { ...cfg, napDaNhan: 1, suaLuc: new Date().toISOString(), suaBoi: me.user || '' }; }); res.json({ ok: true, cfg }); }
    catch (e) { res.json({ ok: false, message: e.message }); }
  });
}
