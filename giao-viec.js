// giao-viec.js — GIAO SẢN PHẨM MỚI TỪ PTSP SANG MARKETING (trang /giao-viec.html)
//
// Người dùng yêu cầu 14/12/2026: hằng tuần NV phát triển sản phẩm (role 'product') giao SP mới cho NV marketing:
// 1 link web của SP + 1 link Google Doc thông tin SP. NV marketing phải chạy quảng cáo SP đó trong `soNgay` (5) ngày;
// hết hạn mà chưa có quảng cáo nào của SP tiêu tiền → phạt `phatTien` (200k) / NV / SP.
//
// Dữ liệu: DATA_DIR/giao-viec.json
//   { cfg: {soNgay, phatTien}, lastRun, lastBao, tasks: [{ id, tenSp, productId (id SP OMS), linkWeb, linkDoc, ghiChu, giaNhap, giaBan (đ, 0 = chưa điền; giá nhập
//       không trả cho NV marketing),
//       ngayGiao 'YYYY-MM-DD' (giờ VN), han = ngayGiao + soNgay, by, byTen, at, sua?, huy?: {at, by},
//       nhan: [{ nv, tt: 'cho'|'da_chay'|'phat'|'mien', xemAt?, chay?: {ngay, camp, nhom, chiTieu, theo},
//                phat?: {tien, thang, at, daTinh?: {at, by}}, mien?: {at, by, lyDo}, tay?: {at, by} }] }] }
// Nhiều tiến trình (xem CLAUDE.md): mọi lần ghi qua commit(fn) (đọc file mới nhất → sửa theo id → ghi file tạm rồi
// đổi tên, bản trước sang .bak). File chính hỏng thì đọc .bak, cả hai hỏng thì từ chối ghi.
//
// Kiểm tra (`kiemTra`) 1 lần sau khi HẾT ngày hạn (người dùng chọn 14/12/2026, không theo dõi mỗi 30 phút): với mỗi
// NV còn 'cho' của SP đã hết hạn, xét từng ngày từ ngày giao tới hạn — dữ liệu Ads theo ngày (`getCampaignsDay`: ngày đã qua lấy cache file, hôm nay cache RAM).
// Mỗi việc gắn 1 SP OMS (`productId`; SP mới chưa có trên OMS thì productId trống, ghép theo tên lúc kiểm tra;
// vẫn chưa có trên OMS thì không phạt). Mọi link NV marketing chạy đều phải khai ở
// "Đăng ký link" OMS kèm SP (người dùng xác nhận 14/12/2026) → camp của NV (tên NV từ tên camp, như trang Ads), từng
// nhóm có chi tiêu > 0 (không có nhóm thì cả camp) được coi là chạy SP khi: trang đích quảng cáo = 1 link đã đăng ký
// cho SP đó (so như OMS: bỏ http/www/?query/`/` cuối, khác tên miền thì so đường dẫn; KHÔNG ghép chuỗi con), hoặc
// đơn OMS ngày đó của nhóm / camp mang tên SP đó. Hết hạn mà không thấy → 'phat', CHỈ khi mọi ngày trong hạn đọc
// đủ dữ liệu Meta (thiếu thì chờ lượt sau, không phạt oan).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const CFG_DEFAULT = { soNgay: 5, phatTien: 200000 };
// Số tiền nhập tay: bỏ ký tự không phải số ("215.000" → 215000); 0 = chưa điền
const tien = v => Math.min(1e10, parseInt(String(v == null ? '' : v).replace(/[^\d]/g, ''), 10) || 0);
const laNgay = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const ngayVN = (t = Date.now()) => new Date(t + 7 * 3600e3).toISOString().slice(0, 10);
const congNgay = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const laLink = s => /^https?:\/\/\S+\.\S+/i.test(String(s || ''));
const vnd = n => Math.round(+n || 0).toLocaleString('vi-VN');
const fmtNgay = d => d ? d.slice(8, 10) + '/' + d.slice(5, 7) : '';

// Ngày có quảng cáo cần xét của 1 NV: [ngày giao, min(hôm nay, hạn)]
export function cuaSo(t, today) {
  const out = [];
  const end = t.han < today ? t.han : today;
  for (let d = t.ngayGiao; d <= end && out.length < 60; d = congNgay(d, 1)) out.push(d);
  return out;
}

// Quyết định cho 1 NV còn chờ: thấy chạy → 'da_chay'; quá hạn + đủ dữ liệu → 'phat'; còn lại giữ 'cho'
export function quyetDinh(t, found, dayOk, today) {
  if (found) return 'da_chay';
  if (today <= t.han) return 'cho';
  return cuaSo(t, today).every(d => dayOk[d]) ? 'phat' : 'cho';
}

// Nhóm / camp (c, a) có phải quảng cáo SP t không → nguồn nhận ra ('' = không)
// pats = link Đăng ký link OMS của SP (đã linkNorm); orderSp = tên SP (nt) các đơn OMS của nhóm / camp trong ngày
export function khopSp(t, c, a, { pats = [], orderSp = [], nt, linkNorm, pathOf }) {
  const ads = a ? (a.ads || []) : (c.adsets || []).flatMap(x => x.ads || []);
  for (const ad of ads) for (const l of ad.land || []) {
    const L = linkNorm(l), P = pathOf(L);
    const m = pats.find(x => x === L) || (P && P.length > 1 && pats.find(x => pathOf(x) === P));
    if (m) return 'link đăng ký OMS: ' + m;
  }
  if (orderSp.includes(nt(t.tenSp))) return 'đơn OMS của nhóm';
  return '';
}

export function mountGiaoViec(app, { express, DATA_DIR, getCampaignsDay, nt, linkNorm, pathOf, listMkt, callG, loginsOfNV = () => [] }) {
  const FILE = path.join(DATA_DIR, 'giao-viec.json');
  const BAK = FILE + '.bak';
  const parse = f => {
    const s = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!s || !Array.isArray(s.tasks)) throw new Error('sai định dạng');
    s.cfg = { ...CFG_DEFAULT, ...(s.cfg || {}) };
    return s;
  };
  const empty = () => ({ cfg: { ...CFG_DEFAULT }, tasks: [], lastRun: null, lastBao: null });
  function read() {
    try { return parse(FILE); } catch (e) {
      if (!fs.existsSync(FILE) && !fs.existsSync(BAK)) return empty();
      try { return parse(BAK); } catch { throw new Error('File giao việc bị hỏng, không đọc được (' + e.message + ')'); }
    }
  }
  function commit(fn) {
    const s = read();
    const out = fn(s);
    if (out === false) return { s, out };
    try { parse(FILE); fs.copyFileSync(FILE, BAK); } catch {}
    const tmp = FILE + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
    return { s, out };
  }
  try { parse(FILE); } catch (e) {
    if (fs.existsSync(FILE)) {
      try { parse(BAK); fs.copyFileSync(BAK, FILE); console.error('[GIAOVIEC] giao-viec.json lỗi (' + e.message + ') → khôi phục từ .bak'); }
      catch { console.error('[GIAOVIEC] giao-viec.json lỗi và không có .bak đọc được'); }
    }
  }

  // Trang "Thông tin SP" của OMS (/oms/api/sp-info, người dùng yêu cầu 16/12/2026): thông tin PTSP đã gửi cho marketing
  // (SP mới chưa huỷ), không kèm NV nhận / trạng thái / phạt. Giá nhập: OMS chỉ trả cho admin.
  global.__giaoViecSpInfo = () => read().tasks.filter(t => !t.huy).map(t => ({
    id: t.id, tenSp: t.tenSp, productId: t.productId || '', linkWeb: t.linkWeb || '', linkDoc: t.linkDoc || '', ghiChu: t.ghiChu || '',
    giaNhap: t.giaNhap || 0, giaBan: t.giaBan || 0, ngayGiao: t.ngayGiao, byTen: t.byTen || t.by || '', sua: t.sua ? t.sua.at : '',
  }));

  const meOf = req => (req.session && req.session.user) || {};
  const laAdmin = me => me.role === 'admin';
  const laPtsp = me => me.role === 'product';
  const nvCuaToi = me => me.role === 'viewer' ? (me.employees || []) : [];
  const tenMe = me => me.salaryName || me.manager || me.user || '';
  // Ai xem được việc nào: admin tất cả; PTSP tất cả (để thấy SP đã giao / trạng thái); MKT chỉ việc có tên mình / team
  // PTSP chỉ thấy SP mình giao, KHÔNG thấy NV nhận / trạng thái / phạt (người dùng yêu cầu 14/12/2026)
  const xemDuoc = (me, t) => laAdmin(me) || (laPtsp(me) && t.by === me.user) || t.nhan.some(r => nvCuaToi(me).includes(r.nv));
  const suaDuoc = (me, t) => laAdmin(me) || (laPtsp(me) && t.by === me.user);

  // Báo NV marketing (+ lead của team; admin khi opts.admin) qua bot Công Việc (người dùng yêu cầu 14/12/2026: không dùng
  // bot cảnh báo Ads): global.__cvThongBao (oms-cong-viec.js) = thông báo đẩy OMS + Telegram bot Công Việc, tới tài khoản
  // Dashboard của NV (loginsOfNV, server.js). Không có Công Việc thì dùng bot cảnh báo Ads như cũ. Trả số người được báo.
  const LINK_SPM = (process.env.PUBLIC_URL || process.env.TG_ADS_PUBLIC_URL || 'https://ads.tdmjsc.com').replace(/\/+$/, '') + '/cong-viec.html?tab=spm';
  const notify = async (nvs, text, opts = {}) => {
    try {
      if (typeof global.__cvThongBao === 'function') {
        const ds = [...new Set(loginsOfNV(nvs))].concat(opts.admin ? ['@admin'] : []);
        if (!ds.length) return 0;
        const tron = text.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        const [title, ...rest] = tron.split('\n');
        await global.__cvThongBao(ds, { title, body: rest.join(' · ').slice(0, 300),
          tg: { text, buttons: [[{ text: '📦 Mở tab SP mới', url: LINK_SPM }]] } });
        return ds.filter(u => u !== '@admin').length;
      }
      if (typeof global.__adsAlertNotifyNV !== 'function') return 0;
      return await global.__adsAlertNotifyNV(nvs, text, opts);
    } catch (e) { console.error('[GIAOVIEC] báo NV:', e.message); return 0; }
  };
  // Giao SP mới → nhắc admin + phamdung tạo SP trên Sandbox + OMS (người dùng yêu cầu 14/12/2026). Gửi qua Công Việc
  // (thông báo đẩy OMS + Telegram bot Công Việc, global.__cvThongBao trong oms-cong-viec.js); không có thì bot cảnh báo Ads.
  const NHAC_TAO_SP = ['@admin', 'phamdung'];
  // tuDong = vừa tự thêm vào danh sách SP OMS (global.__omsAddProduct) → chỉ còn tạo trên Sandbox + điền giá nhập
  async function nhacTaoSp(t, prods, tuDong) {
    const coOms = !!t.productId || prods.some(p => nt(p.ten_sp) === nt(t.tenSp));
    const title = `🆕 SP mới: ${t.tenSp} — tạo trên Sandbox${coOms ? '' : ' + OMS'}`;
    const body = `${t.byTen || t.by} vừa giao SP mới "${t.tenSp}" cho marketing. `
      + (tuDong ? 'Đã tự thêm vào danh sách SP OMS; nhớ tạo tên SP trên Sandbox' + (t.giaNhap ? '.' : ' và điền giá nhập ở danh sách SP OMS.')
        : coOms ? 'OMS đã có SP này; kiểm tra / tạo tên SP trên Sandbox.' : 'Nhớ tạo tên SP này trên Sandbox và bảng Sản phẩm OMS (đúng tên) để marketing đăng ký link.');
    const text = `🆕 <b>Nhắc tạo sản phẩm mới</b>\n<b>${esc(t.tenSp)}</b>\nPTSP: ${esc(t.byTen || t.by)}\n`
      + `OMS: ${tuDong ? '✅ đã tự thêm vào danh sách SP' + (t.giaNhap ? '' : ' (chưa có giá nhập)') : coOms ? '✅ đã có' : '❌ <b>chưa có</b> — tạo ở bảng Sản phẩm OMS (đúng tên)'}\nSandbox: kiểm tra / tạo tên SP\n`
      + `Giá nhập: ${t.giaNhap ? vnd(t.giaNhap) + 'đ' : 'chưa điền'} · Giá bán: ${t.giaBan ? vnd(t.giaBan) + 'đ' : 'chưa điền'}\n`
      + `🌐 ${esc(t.linkWeb)}\n📄 ${esc(t.linkDoc)}`;
    if (typeof global.__cvThongBao === 'function') return global.__cvThongBao(NHAC_TAO_SP, { title, body, tg: { text } });
    return notify([], text, { admin: true });
  }
  const tinGiao = t => `🆕 <b>Sản phẩm mới cần chạy quảng cáo</b>\n<b>${esc(t.tenSp)}</b>\n`
    + `🌐 ${esc(t.linkWeb)}\n📄 ${esc(t.linkDoc)}\n`
    + (t.giaBan ? `💰 Giá bán: ${vnd(t.giaBan)}đ\n` : '')
    + `Người giao: ${esc(t.byTen || t.by)} · ngày ${fmtNgay(t.ngayGiao)}\n`
    + `⏰ Hạn có quảng cáo tiêu tiền: hết ngày <b>${fmtNgay(t.han)}</b> (quá hạn phạt ${vnd(read().cfg.phatTien)}đ)`
    + (t.ghiChu ? `\n📝 ${esc(t.ghiChu)}` : '');

  /* ---------- Kiểm tra ---------- */
  let dangChay = null;
  async function kiemTra({ force = false } = {}) {
    if (dangChay) return dangChay;
    dangChay = (async () => {
      const now = Date.now();
      const today = ngayVN();
      // Chỉ xét SP đã HẾT HẠN (hạn < hôm nay giờ VN): kiểm tra 1 lần sau khi hết ngày hạn, không theo dõi trong lúc chờ
      const denHan = s => s.tasks.some(t => !t.huy && t.han < today && t.nhan.some(r => r.tt === 'cho'));
      if (!denHan(read())) return { at: new Date(now).toISOString(), cho: 0, ngay: 0, loiNgay: [], daChay: 0, phat: 0 };
      const { out: claimed } = commit(s => {
        if (!force && s.lastRun && now - Date.parse(s.lastRun) < 20 * 60e3) return false;
        s.lastRun = new Date(now).toISOString();
      });
      if (claimed === false) return { skip: true };
      const S = read();
      const pend = [];
      for (const t of S.tasks) if (!t.huy && t.han < today) for (const r of t.nhan) if (r.tt === 'cho') pend.push({ t, r });
      const bao = { at: new Date().toISOString(), cho: pend.length, ngay: 0, loiNgay: [], daChay: 0, phat: 0 };
      if (!pend.length) { commit(s => { s.lastBao = bao; }); return bao; }

      const minDay = congNgay(today, -45);
      const days = [...new Set(pend.flatMap(({ t }) => cuaSo(t, today)))].filter(d => d >= minDay).sort();
      const dayOk = {}, found = {};
      const [links, omsProds] = await Promise.all([callG(global.__omsLinkProducts), callG(global.__omsProductList)]);
      // Link đã đăng ký của SP (theo id SP OMS; việc cũ chưa có id thì theo tên)
      const idOf = t => t.productId || (omsProds.find(p => nt(p.ten_sp) === nt(t.tenSp)) || {}).id;
      const patsOf = t => { const id = String(idOf(t) || ''); return id ? links.filter(l => String(l.product_id) === id).map(l => linkNorm(l.url_pattern)).filter(Boolean) : []; };
      if (!links.length) bao.loiNgay.push('Không đọc được Đăng ký link OMS');
      // SP chưa có trên OMS (chưa có link đăng ký của SP) → không phạt, chờ tạo SP trên OMS
      const chuaOms = [...new Set(pend.filter(({ t }) => !idOf(t)).map(({ t }) => t.tenSp))];
      if (chuaOms.length && omsProds.length) bao.loiNgay.push('SP chưa có trên OMS (chưa phạt): ' + chuaOms.join(', '));
      for (const d of days) {
        let camps = [], complete = false;
        try { ({ camps, complete } = await getCampaignsDay(d)); } catch (e) { bao.loiNgay.push(d + ': ' + e.message); }
        dayOk[d] = complete;
        if (!complete && !bao.loiNgay.some(x => x.startsWith(d))) bao.loiNgay.push(d + ': dữ liệu Meta chưa đủ');
        bao.ngay++;
        const pDay = pend.filter(({ t, r }) => t.ngayGiao <= d && d <= t.han && !found[t.id + '|' + r.nv]);
        if (!pDay.length || !camps.length) continue;
        const nvSet = new Set(pDay.map(x => x.r.nv));
        const orders = await callG(global.__omsAdsetProductsRange, d, d);
        const ordOf = (k, v) => orders.filter(o => String(o[k] || '') === String(v)).map(o => nt(o.san_pham));
        for (const c of camps) {
          if (!nvSet.has(c.employee)) continue;
          const sets = (c.adsets || []).filter(a => +a.spent > 0);
          const di = (c.daily || []).reduce((s, x) => s + (+x.spent || 0), 0);
          const units = sets.length ? sets.map(a => ({ a, spent: +a.spent })) : [{ a: null, spent: di }];
          for (const { a, spent } of units) {
            if (!(spent > 0)) continue;
            const orderSp = a ? [...ordOf('fb_adset_id', a.id), ...(sets.length <= 1 ? ordOf('fb_campaign_id', c.id) : [])] : ordOf('fb_campaign_id', c.id);
            for (const { t, r } of pDay) {
              if (r.nv !== c.employee) continue;
              const k = t.id + '|' + r.nv;
              if (found[k]) continue;
              const theo = khopSp(t, c, a, { pats: patsOf(t), orderSp, nt, linkNorm, pathOf });
              if (theo) found[k] = { ngay: d, camp: c.name || '', nhom: a ? a.name || '' : '', chiTieu: Math.round(spent), theo };
            }
          }
        }
      }
      // Ghi kết quả (chỉ NV vẫn còn 'cho' trong file mới nhất)
      const phatMoi = [];
      commit(s => {
        for (const t of s.tasks) {
          if (t.huy || !(t.han < today)) continue;
          for (const r of t.nhan) {
            if (r.tt !== 'cho') continue;
            const f = found[t.id + '|' + r.nv];
            const tt = (!links.length || !omsProds.length || !idOf(t)) && !f ? 'cho' : quyetDinh(t, f, dayOk, today);
            if (tt === 'da_chay') { r.tt = 'da_chay'; r.chay = f; bao.daChay++; }
            else if (tt === 'phat') {
              r.tt = 'phat'; r.phat = { tien: s.cfg.phatTien, thang: t.han.slice(0, 7), at: new Date().toISOString() };
              bao.phat++; phatMoi.push({ t, nv: r.nv, tien: s.cfg.phatTien });
            }
          }
        }
        s.lastBao = bao;
      });
      for (const { t, nv, tien } of phatMoi)
        await notify([nv], `❌ <b>Phạt ${vnd(tien)}đ</b>: ${esc(nv)} chưa chạy quảng cáo SP mới <b>${esc(t.tenSp)}</b> `
          + `(giao ${fmtNgay(t.ngayGiao)}, hạn ${fmtNgay(t.han)}).`, { admin: true });
      return bao;
    })().finally(() => { dangChay = null; });
    return dangChay;
  }
  // Mỗi 15 phút chỉ đọc file xem có SP vừa hết hạn chưa xét không (không gọi Meta); có thì xét. Thường chạy lúc ~0h15
  // ngày sau hạn. Thiếu dữ liệu Meta của ngày nào thì NV đó giữ 'cho', lượt sau (≥ 20 phút) thử lại.
  setTimeout(() => kiemTra().catch(e => console.error('[GIAOVIEC]', e.message)), 3 * 60e3).unref?.();
  setInterval(() => kiemTra().catch(e => console.error('[GIAOVIEC]', e.message)), 15 * 60e3).unref?.();

  /* ---------- API ---------- */
  // GET /api/giao-viec → việc người này xem được + danh sách NV MKT (để giao) + cấu hình
  app.get('/api/giao-viec', async (req, res) => {
    const me = meOf(req);
    if (!me.user) return res.status(401).json({ ok: false });
    let s;
    try { s = read(); } catch (e) { return res.json({ ok: false, message: e.message }); }
    const mine = nvCuaToi(me);
    const tasks = s.tasks.filter(t => xemDuoc(me, t)).map(t => ({
      ...t,
      // MKT chỉ thấy dòng của mình / team
      nhan: laAdmin(me) ? t.nhan : laPtsp(me) ? [] : t.nhan.filter(r => mine.includes(r.nv)),
      suaDuoc: suaDuoc(me, t),
      // Giá nhập chỉ admin / PTSP xem (người dùng yêu cầu 14/12/2026: marketing không xem được)
      giaNhap: laAdmin(me) || laPtsp(me) ? t.giaNhap || 0 : undefined,
    })).sort((a, b) => (b.ngayGiao + b.at).localeCompare(a.ngayGiao + a.at));
    let sp = [];
    if (laAdmin(me) || laPtsp(me)) sp = (await callG(global.__omsProductList)).filter(p => p.ten_sp).map(p => ({ id: String(p.id), ma: p.ma_sp || '', ten: p.ten_sp }));
    // SP chưa có trên OMS (chỉ biết khi đọc được bảng SP: admin / PTSP)
    if (sp.length) for (const t of tasks) {
      const p = sp.find(x => x.id === String(t.productId)) || sp.find(x => nt(x.ten) === nt(t.tenSp));
      if (p) t.productId = p.id; else t.chuaOms = true;
    }
    res.json({ ok: true, homNay: ngayVN(), cfg: s.cfg, lastRun: s.lastRun, lastBao: s.lastBao,
      me: { user: me.user, role: me.role, ten: tenMe(me), nv: mine },
      nvList: laAdmin(me) ? listMkt() : [], spList: sp, tasks });
  });

  const docTask = (b, cfg, me, cu, prods) => {
    const ten = str(b.tenSp, 200);
    if (!ten) return 'Nhập tên sản phẩm';
    // SP mới có thể chưa có trên OMS (người dùng yêu cầu 14/12/2026): lưu tên, productId trống; lúc kiểm tra ghép theo tên
    const sp = prods.find(p => String(p.id) === String(b.productId)) || prods.find(p => nt(p.ten_sp) === nt(ten));
    const t = {
      tenSp: sp ? sp.ten_sp : ten, productId: sp ? String(sp.id) : '', linkWeb: str(b.linkWeb, 600), linkDoc: str(b.linkDoc, 600), ghiChu: str(b.ghiChu, 1000),
      giaNhap: tien(b.giaNhap), giaBan: tien(b.giaBan),
    };
    if (!laLink(t.linkWeb)) return 'Link web sản phẩm phải bắt đầu bằng http:// hoặc https://';
    if (!laLink(t.linkDoc)) return 'Link Google Doc phải bắt đầu bằng http:// hoặc https://';
    // Ngày giao: PTSP = hôm nay (lúc tạo), không đổi được; admin chọn được
    t.ngayGiao = laAdmin(me) && laNgay(b.ngayGiao) ? b.ngayGiao : (cu ? cu.ngayGiao : ngayVN());
    t.han = congNgay(t.ngayGiao, cfg.soNgay);
    const all = listMkt();
    // Chỉ admin chọn NV nhận; PTSP giao = mọi NV marketing, sửa thì giữ nguyên NV đã nhận
    const nhan = laAdmin(me) ? (Array.isArray(b.nhan) ? b.nhan : []).filter(n => all.includes(n))
      : cu ? cu.nhan.map(r => r.nv) : all;
    if (!nhan.length) return 'Chọn ít nhất 1 nhân viên marketing';
    t.nhanTen = [...new Set(nhan)];
    return t;
  };

  /* POST /api/giao-viec/task {action:'add'|'update'|'huy'|'mo'|'xoa', id, tenSp, linkWeb, linkDoc, productId, ghiChu, ngayGiao, nhan:[tên NV]} */
  app.post('/api/giao-viec/task', express.json(), async (req, res) => {
    const me = meOf(req);
    if (!laAdmin(me) && !laPtsp(me)) return res.status(403).json({ ok: false, message: 'Chỉ NV phát triển sản phẩm / admin giao việc' });
    if (me.chiXem) return res.status(403).json({ ok: false, message: 'Tài khoản chỉ xem' });
    const b = req.body || {}, action = b.action, at = new Date().toISOString();
    try {
      let moi = null, them = [];
      const cfg = read().cfg;
      const prods = action === 'add' || action === 'update' ? await callG(global.__omsProductList) : [];
      const { out } = commit(s => {
        if (action === 'add') {
          const t = docTask(b, s.cfg, me, null, prods);
          if (typeof t === 'string') return t;
          const dup = s.tasks.find(x => !x.huy && (x.productId && t.productId ? x.productId === t.productId : nt(x.tenSp) === nt(t.tenSp)) && x.ngayGiao >= congNgay(t.ngayGiao, -7));
          if (dup && !b.boQuaTrung) return 'TRUNG:' + dup.ngayGiao;
          moi = { id: crypto.randomUUID(), tenSp: t.tenSp, productId: t.productId, linkWeb: t.linkWeb, linkDoc: t.linkDoc, ghiChu: t.ghiChu, giaNhap: t.giaNhap, giaBan: t.giaBan,
            ngayGiao: t.ngayGiao, han: t.han, by: me.user, byTen: tenMe(me), at, nhan: t.nhanTen.map(nv => ({ nv, tt: 'cho' })) };
          s.tasks.push(moi); them = t.nhanTen;
          return true;
        }
        const t = s.tasks.find(x => x.id === b.id);
        if (!t) return 'Không còn việc này (có thể vừa bị xoá). Tải lại trang.';
        if (!suaDuoc(me, t)) return 'Chỉ người giao hoặc admin sửa được';
        if (action === 'update') {
          const v = docTask(b, s.cfg, me, t, prods);
          if (typeof v === 'string') return v;
          const doiNgay = v.ngayGiao !== t.ngayGiao;
          Object.assign(t, { tenSp: v.tenSp, productId: v.productId, linkWeb: v.linkWeb, linkDoc: v.linkDoc, ghiChu: v.ghiChu, giaNhap: v.giaNhap, giaBan: v.giaBan, ngayGiao: v.ngayGiao,
            han: doiNgay ? v.han : t.han, sua: { at, by: me.user } });
          const cu = new Map(t.nhan.map(r => [r.nv, r]));
          // NV bỏ ra: giữ dòng đã bị phạt / miễn (còn số liệu lương), bỏ dòng khác
          t.nhan = [...v.nhanTen.map(nv => cu.get(nv) || { nv, tt: 'cho' }), ...t.nhan.filter(r => !v.nhanTen.includes(r.nv) && (r.tt === 'phat' || r.tt === 'mien'))];
          them = v.nhanTen.filter(nv => !cu.has(nv));
          moi = t;
          return true;
        }
        if (action === 'huy') { t.huy = { at, by: me.user }; return true; }
        if (action === 'mo') { delete t.huy; return true; }
        if (action === 'xoa') {
          if (!laAdmin(me)) return 'Chỉ admin xoá được';
          s.tasks.splice(s.tasks.indexOf(t), 1); return true;
        }
        return 'action không hợp lệ';
      });
      if (typeof out === 'string') {
        if (out.startsWith('TRUNG:')) return res.json({ ok: false, trung: true, message: `SP này đã được giao ngày ${fmtNgay(out.slice(6))}. Vẫn giao lại?` });
        return res.json({ ok: false, message: out });
      }
      let tg = 0;
      if (moi && them.length) tg = await notify(them, tinGiao(moi));   // không liệt kê NV nhận (người dùng 14/12/2026: tin quá dài)
      // SP chưa có trên OMS → tự thêm vào danh sách SP OMS (người dùng yêu cầu 14/12/2026), gắn id vào việc
      // Giá nhập / giá bán điền vào danh sách SP OMS khi ô đó trên OMS còn trống (0)
      let tuDong = false;
      if ((action === 'add' || action === 'update') && moi && (!moi.productId || moi.giaNhap || moi.giaBan) && typeof global.__omsAddProduct === 'function') {
        try {
          const sp = await global.__omsAddProduct({ id: moi.productId, ten: moi.tenSp, quanLy: laAdmin(me) ? 'Admin' : tenMe(me),
            ngayDang: moi.ngayGiao, giaNhap: moi.giaNhap || 0, giaBan: moi.giaBan || 0, themMoi: action === 'add' });
          if (sp && sp.id && !moi.productId) {
            tuDong = sp.moi;
            commit(s => { const x = s.tasks.find(y => y.id === moi.id); if (x && !x.productId) x.productId = String(sp.id); });
            moi.productId = String(sp.id);
          }
        } catch (e) { console.error('[GIAOVIEC] thêm SP vào OMS:', e.message); }
      }
      if (action === 'add' && moi) nhacTaoSp(moi, prods, tuDong).catch(e => console.error('[GIAOVIEC] nhắc tạo SP:', e.message));
      res.json({ ok: true, id: moi && moi.id, tg, phatTien: cfg.phatTien, themOms: tuDong });
    } catch (e) { res.json({ ok: false, message: e.message }); }
  });

  /* POST /api/giao-viec/nhan {id, nv, action, lyDo?}
     'xem'  — NV marketing (hoặc lead) bấm "Đã nhận"
     'da_chay' / 'cho' / 'mien' / 'bo_mien' — admin đánh dấu tay / miễn phạt / bỏ miễn */
  // Báo lại SP mới (qua bot Công Việc) cho NV chưa chạy ('cho'); admin hoặc PTSP đã giao (người dùng yêu cầu 14/12/2026)
  app.post('/api/giao-viec/bao-lai', express.json(), async (req, res) => {
    const me = meOf(req);
    if (me.chiXem) return res.status(403).json({ ok: false, message: 'Tài khoản chỉ xem' });
    const t = read().tasks.find(x => x.id === (req.body || {}).id);
    if (!t) return res.json({ ok: false, message: 'Không còn việc này' });
    if (!suaDuoc(me, t)) return res.status(403).json({ ok: false, message: 'Chỉ người giao hoặc admin' });
    if (t.huy) return res.json({ ok: false, message: 'Việc đã huỷ' });
    const nvs = t.nhan.filter(r => r.tt === 'cho').map(r => r.nv);
    if (!nvs.length) return res.json({ ok: false, message: 'Không còn NV nào chờ chạy SP này' });
    const n = await notify(nvs, '🔁 ' + tinGiao(t));
    res.json({ ok: true, tg: n, soNv: nvs.length });
  });

  app.post('/api/giao-viec/nhan', express.json(), (req, res) => {
    const me = meOf(req);
    const b = req.body || {}, at = new Date().toISOString();
    if (me.chiXem) return res.status(403).json({ ok: false, message: 'Tài khoản chỉ xem' });
    try {
      const { out } = commit(s => {
        const t = s.tasks.find(x => x.id === b.id);
        const r = t && t.nhan.find(x => x.nv === b.nv);
        if (!r) return 'Không tìm thấy';
        if (b.action === 'xem') {
          if (!laAdmin(me) && !nvCuaToi(me).includes(r.nv)) return 'Không có quyền';
          if (!r.xemAt) r.xemAt = at;
          return true;
        }
        if (!laAdmin(me)) return 'Chỉ admin';
        if (b.action === 'da_chay') { r.tt = 'da_chay'; r.tay = { at, by: me.user }; r.chay = { ngay: ngayVN(), theo: 'admin đánh dấu tay' + (b.lyDo ? ': ' + str(b.lyDo, 200) : '') }; delete r.phat; return true; }
        if (b.action === 'cho') { r.tt = 'cho'; delete r.chay; delete r.phat; delete r.mien; delete r.tay; delete r.nhacAt; return true; }
        if (b.action === 'mien') {
          if (r.phat && r.phat.daTinh) return 'Khoản phạt này đã cộng vào lương, sửa ô Phạt ở trang Lương MKT trước rồi bỏ đánh dấu';
          r.tt = 'mien'; r.mien = { at, by: me.user, lyDo: str(b.lyDo, 200) }; return true;
        }
        if (b.action === 'bo_mien') { if (r.tt !== 'mien') return 'Không phải dòng miễn phạt'; r.tt = r.phat ? 'phat' : 'cho'; delete r.mien; return true; }
        return 'action không hợp lệ';
      });
      if (typeof out === 'string') return res.json({ ok: false, message: out });
      res.json({ ok: true });
    } catch (e) { res.json({ ok: false, message: e.message }); }
  });

  // POST /api/giao-viec/kiem-tra (admin) — kiểm tra ngay
  app.post('/api/giao-viec/kiem-tra', async (req, res) => {
    if (!laAdmin(meOf(req))) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    try { res.json({ ok: true, bao: await kiemTra({ force: true }) }); }
    catch (e) { res.json({ ok: false, message: e.message }); }
  });

  // POST /api/giao-viec/cfg (admin) {soNgay, phatTien} — áp cho việc giao từ nay (hạn / tiền phạt đã có giữ nguyên)
  app.post('/api/giao-viec/cfg', express.json(), (req, res) => {
    const me = meOf(req);
    if (!laAdmin(me) || me.khongBoGhim) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const b = req.body || {};
    const soNgay = Math.min(30, Math.max(1, parseInt(b.soNgay, 10) || CFG_DEFAULT.soNgay));
    const phatTien = Math.max(0, parseInt(String(b.phatTien).replace(/\D/g, ''), 10) || 0);
    try { commit(s => { s.cfg = { soNgay, phatTien }; }); res.json({ ok: true }); }
    catch (e) { res.json({ ok: false, message: e.message }); }
  });

  /* GET /api/giao-viec/phat?thang=YYYY-MM (admin) — cho trang Lương MKT
     → { byNv: { [tên NV]: { tong, chuaTinh, items:[{id, tenSp, han, tien, daTinh}] } } } (tháng = tháng của hạn) */
  app.get('/api/giao-viec/phat', (req, res) => {
    if (!laAdmin(meOf(req))) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const thang = String(req.query.thang || '');
    if (!/^\d{4}-\d{2}$/.test(thang)) return res.json({ ok: false, message: 'Sai tháng' });
    let s;
    try { s = read(); } catch (e) { return res.json({ ok: false, message: e.message }); }
    const byNv = {};
    for (const t of s.tasks) for (const r of t.nhan) {
      if (r.tt !== 'phat' || !r.phat || r.phat.thang !== thang) continue;
      const o = byNv[r.nv] ||= { tong: 0, chuaTinh: 0, items: [] };
      o.tong += r.phat.tien; if (!r.phat.daTinh) o.chuaTinh += r.phat.tien;
      o.items.push({ id: t.id, tenSp: t.tenSp, ngayGiao: t.ngayGiao, han: t.han, tien: r.phat.tien, daTinh: !!r.phat.daTinh });
    }
    res.json({ ok: true, byNv });
  });

  // POST /api/giao-viec/phat/da-tinh {thang, nv, ids:[id việc], bo?: true} (admin) — đánh dấu đã cộng vào ô Phạt của Lương MKT
  app.post('/api/giao-viec/phat/da-tinh', express.json(), (req, res) => {
    const me = meOf(req);
    if (!laAdmin(me)) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
    const b = req.body || {}, ids = Array.isArray(b.ids) ? b.ids : [];
    try {
      const { out } = commit(s => {
        let n = 0;
        for (const t of s.tasks) {
          if (!ids.includes(t.id)) continue;
          const r = t.nhan.find(x => x.nv === b.nv);
          if (!r || r.tt !== 'phat' || !r.phat || r.phat.thang !== b.thang) continue;
          if (b.bo) delete r.phat.daTinh; else r.phat.daTinh = { at: new Date().toISOString(), by: me.user };
          n++;
        }
        return n;
      });
      res.json({ ok: true, n: out });
    } catch (e) { res.json({ ok: false, message: e.message }); }
  });

  return { kiemTra };
}
