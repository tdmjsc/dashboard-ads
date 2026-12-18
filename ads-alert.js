// ads-alert.js — BOT TELEGRAM CẢNH BÁO CHIẾN DỊCH ĐẮT + TẮT/BẬT/ĐỔI NGÂN SÁCH NGAY TRÊN TELEGRAM
//
//  • Token bot riêng trong .env:  TELEGRAM_ADS_ALERT_BOT_TOKEN=<token BotFather cấp>. Không có token thì tắt.
//  • Mỗi tài khoản đăng nhập tự kết nối Telegram ở trang /ads-alert.html (nút mở bot với mã 1 lần
//    → bot nhận /start <mã> → ghi chat của người đó). NV nhận camp của mình (gồm team nếu là lead),
//    admin nhận mọi camp (tắt được trong cài đặt).
//  • Kết quả = đơn về OMS (như cột Kết quả trang Ads); camp tin nhắn chưa có đơn OMS thì dùng kết quả Meta.
//    Luôn xét và báo theo từng nhóm quảng cáo, kể cả camp 1 nhóm (người dùng chọn 5/11/2026); camp / nhóm đã tắt
//    thì không báo. Luật báo (người dùng đặt 3/11/2026, số liệu hôm nay, `decide`):
//      - 0–1 đơn: tiêu ≥ cprMax (150k) → "có dấu hiệu bị đắt"; tiêu ≥ offAt (200k) → "đề nghị tắt". Mỗi mức 1 lần/ngày.
//      - ≥ 2 đơn: CPA trung bình > cprMax → báo, tin có nút chọn mức báo lại (cpaNext); chưa chọn thì mức kế tiếp.
//      - > 2 đơn: so với lần kiểm tra trước (mốc `base`, chỉ dời khi có đơn mới / đã báo), CPA của đơn mới phát sinh
//        > cprMax → báo.
//      - Nhắc tăng ngân sách: so với mốc gần nhất (mốc ghi mỗi lần số đơn đổi) mà từ đó đã ra thêm ≥ 2 đơn, CPA các
//        đơn mới ≤ lowCpa (80k) → nhắc (người dùng chốt 5/11/2026; tối đa 1 lần / lowEveryMin phút, nhắc xong đếm lại). Tiêu thêm > cprMax
//        mà chưa ra đơn mới cũng báo.
//      - Nhóm quảng cáo đang chạy tiêu ≥ autoOffAt (180k) mà 0 đơn → bot TỰ TẮT nhóm (không tắt camp) và báo (người dùng chọn 4/11/2026;
//        1 lần/ngày/nhóm: NV bật lại thì hôm đó không tự tắt nữa; không đọc được OMS thì không tự tắt).
//      - Nhóm tiêu > noAdidAt (50k) mà có quảng cáo đang chạy chưa có adid trong thư viện adid OMS → nhắc NV (+ lead)
//        vào trang Ads thêm adid (mỗi quảng cáo 1 lần/ngày; camp tin nhắn bỏ qua).
//  • Nút trên tin: Tắt / Bật camp (hoặc nhóm), −/+ x% ngân sách (nhóm dùng ngân sách chiến dịch CBO thì đổi
//    ngân sách chiến dịch), nhập ngân sách mới, xem số mới nhất. Trước mỗi thao tác máy chủ đọc lại từ Meta và kiểm tra người bấm có quyền với camp đó (theo tên NV trong tên camp).
//    Ghi lên Meta cần token có quyền ads_management (xem /api/ads-alert?perm=1).
//  • Hẹn giờ thay đổi ngân sách (ngân sách mới + thời điểm, giờ VN): nút ⏰ trên tin "đang rẻ" (Mini App mode=hen),
//    tab ⏰ trong Mini App ✏️ và hộp ✏️ trang Ads. Xem `schedAdd` / `schedRun`.
//  • Nhận tin qua webhook /tg-ads/webhook (loại trừ khỏi middleware đăng nhập, kiểm tra secret_token).
//  • Dữ liệu ở DATA_DIR/ads-alert.json theo cách nhiều tiến trình (json-store.js). Lượt kiểm tra được "giành"
//    qua commit (lastRun) nên nhiều tiến trình không cùng gọi Meta / không báo trùng.

import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { jsonStore } from './json-store.js';
import { mountAdsAi } from './ads-ai.js';

const TG_MAX = 4000;
const LOG_MAX = 200;
const CFG_DEFAULT = {
  on: false,          // bật kiểm tra tự động
  cprMax: 150000,     // ngưỡng đắt: CP / đơn (đ)
  offAt: 200000,      // 0–1 đơn mà tiêu tới mức này → đề nghị tắt
  autoOffAt: 180000,  // nhóm 0 đơn tiêu tới mức này → bot tự tắt nhóm (0 = không tự tắt)
  noAdidAt: 50000,    // nhóm tiêu trên mức này mà quảng cáo đang chạy chưa có adid → nhắc NV thêm adid (0 = tắt)
  lowCpa: 80000,      // ra thêm ≥ 2 đơn từ mốc và CPA các đơn mới ≤ mức này → nhắc tăng ngân sách (0 = tắt)
  lowEveryMin: 120,   // nhắc tăng ngân sách tối đa 1 lần / … phút / nhóm
  reAlert: [180000, 200000, 250000, 300000], // nút "báo lại khi CPA vượt …"
  // Nhịp kiểm tra từng camp / nhóm theo ngân sách/ngày (nhóm CBO lấy ngân sách chiến dịch), người dùng đặt 3/11/2026:
  // dưới 2tr mỗi 60 phút, từ 2tr mỗi 40 phút, từ 5tr mỗi 20 phút. Lượt chạy chung cách nhau ƯCLN các mức (≥ 10 phút).
  tiers: [{ from: 0, every: 60 }, { from: 2000000, every: 40 }, { from: 5000000, every: 20 }],
  fromHour: 8,        // chỉ kiểm tra trong khung giờ VN [fromHour, toHour)
  toHour: 23,
  step: 20,           // nút −/+ đổi ngân sách …%
  maxBudget: 20000000, // chặn nhập nhầm (thừa số 0): ngân sách/ngày tối đa đặt qua bot
  adminAll: true,     // admin nhận cảnh báo mọi camp
  // Ngưỡng riêng theo sản phẩm (người dùng yêu cầu 12/11/2026): { [id SP OMS]: { ten, kw, cprMax, offAt, autoOffAt,
  // noAdidAt, lowCpa } }; trường để trống (null) = theo cài đặt chung. Nhận SP của camp / nhóm: `productOf`.
  byProduct: {},
};
const SP_KEYS = ['cprMax', 'offAt', 'autoOffAt', 'noAdidAt', 'lowCpa'];
// So khớp tên không dấu (từ khoá "vong tay" khớp camp "Vòng tay")
const normTxt = s => String(s == null ? '' : s).replace(/[đĐ]/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

const fmt = n => Math.round(Number(n) || 0).toLocaleString('vi-VN');
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const vnNow = () => new Date(Date.now() + 7 * 3600e3);
const vnDay = () => vnNow().toISOString().slice(0, 10);
const hhmm = () => vnNow().toISOString().slice(11, 16);
const PUBLIC_URL = (process.env.TG_ADS_PUBLIC_URL || 'https://ads.tdmjsc.com').replace(/\/+$/, '');

export function mountAdsAlert(app, {
  express, DATA_DIR, fetchWithTimeout,
  getCampaigns,        // (since, until) → campaigns của trang Ads (cache RAM 3 phút)
  fbGet, fbPost: fbPostRaw, // Graph API: đọc / ghi
  tokenForAcc,         // acc → token Meta quản lý tài khoản đó
  employeesOfLogin,    // tên đăng nhập → { role, employees } (gồm team của lead)
  detectEmployee,      // tên camp → tên NV
  adCreativeHist = () => ({}), // id quảng cáo[] → { id: [{ c: creative id, s: story id, at }] } (server.js, ghi khi đọc trang Ads)
  accountName = acc => acc, // id TK quảng cáo → tên BM
  token = process.env.TELEGRAM_ADS_ALERT_BOT_TOKEN || '',
}) {
  // Ghi Meta: token của TK báo không đủ quyền (#200 / #10 / permission) thì thử lần lượt token khác (TK có thể được
  // chia sẻ sang BM khác, token đó có quyền sửa). Mọi token đều lỗi → ném lỗi của token chính, kèm tên token.
  const isPermErr = e => /\(#(200|10|3|294)\)|permission|ads_management|not authorized/i.test(e.message || '');
  const tokenLabel = tk => {
    const s = (tokenForAcc.sources ? tokenForAcc.sources() : []).find(x => x.token === tk);
    return s ? (s.label ? `${s.label} (${s.key})` : s.key) : 'token';
  };
  async function fbPost(id, params, tk) {
    try { return await fbPostRaw(id, params, tk); }
    catch (e) {
      if (!isPermErr(e)) throw e;
      e.tokenLabel = tokenLabel(tk);
      const others = [...new Set((tokenForAcc.sources ? tokenForAcc.sources() : []).map(x => x.token))].filter(t => t && t !== tk);
      for (const t of others) {
        try {
          const r = await fbPostRaw(id, params, t);
          console.log(`[ADSALERT] ${id}: ${e.tokenLabel} không có quyền, đã ghi bằng ${tokenLabel(t)}`);
          return r;
        } catch {}
      }
      throw e;
    }
  }
  const FILE = path.join(DATA_DIR, 'ads-alert.json');
  const db = jsonStore(FILE, () => ({ cfg: { ...CFG_DEFAULT }, links: {}, codes: {}, sent: {}, pending: {}, lastRun: null, log: [] }), { tag: 'ADSALERT' });
  let STORE = db.read();
  const reload = () => { STORE = db.read(); STORE.cfg = { ...CFG_DEFAULT, ...STORE.cfg }; };
  const commit = fn => { const r = db.commit(fn); STORE = r.s; STORE.cfg = { ...CFG_DEFAULT, ...STORE.cfg }; return r.out; };
  reload();
  const SECRET = token ? crypto.createHash('sha256').update('tg-ads:' + token).digest('hex').slice(0, 48) : '';
  let me = null;

  async function tg(method, body) {
    if (!token) return { ok: false, description: 'Chưa khai TELEGRAM_ADS_ALERT_BOT_TOKEN trên máy chủ.' };
    try {
      const r = await fetchWithTimeout(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
      });
      return await r.json().catch(() => ({ ok: false, description: 'Telegram trả về dữ liệu lạ (HTTP ' + r.status + ')' }));
    } catch (e) {
      return { ok: false, description: 'Không kết nối được tới Telegram.' }; // không để lộ token trong URL
    }
  }
  const say = (chatId, text, extra = {}) => tg('sendMessage', {
    chat_id: chatId, text: text.length > TG_MAX ? text.slice(0, TG_MAX - 1) + '…' : text,
    parse_mode: 'HTML', disable_web_page_preview: true, ...extra,
  });
  const addLog = e => commit(s => { s.log = [{ at: new Date().toISOString(), ...e }, ...(s.log || [])].slice(0, LOG_MAX); });
  // Dùng chung bot cho menu Công Việc (oms-cong-viec.js): gửi tin, tra chat của tài khoản đã kết nối bot cảnh báo
  global.__tgAds = {
    tg, say, botName: () => (me && me.username) || '',
    chatOfLogin: login => { reload(); const l = (STORE.links || {})[login]; return l ? l.chatId : null; },
    loginOfTg: tgId => { reload(); const e = Object.entries(STORE.links || {}).find(([, l]) => String(l.tgId) === String(tgId)); return e ? e[0] : null; },
  };

  /* ---------- Số liệu hôm nay ---------- */
  // Kết quả = đơn OMS (như cột Kết quả trang Ads); camp tin nhắn chưa có đơn OMS → kết quả Meta.
  // Trả { c: {campaign_id: đơn}, s: {adset_id: đơn} } hoặc null khi không đọc được OMS.
  async function omsToday(day) {
    if (typeof global.__adOrderStats !== 'function') return null;
    try {
      const st = await global.__adOrderStats(day, day); // đơn OMS + đơn Thái
      if (!st) return null;
      const by = { c: {}, s: {} };
      for (const r of st.rows) {
        if (r.fb_campaign_id) by.c[r.fb_campaign_id] = (by.c[r.fb_campaign_id] || 0) + r.don;
        if (r.fb_adset_id) by.s[r.fb_adset_id] = (by.s[r.fb_adset_id] || 0) + r.don;
      }
      return by;
    } catch (e) { console.error('[ADSALERT] đọc OMS lỗi:', e.message); return null; }
  }
  // Chi tiêu tính sau thuế (+QC_TAX, mặc định 11%) như cột "CP/kết quả sau thuế" trang Ads — mọi ngưỡng so với số này
  const TAX = 1 + Number(process.env.QC_TAX || 0.11);
  function statOf(spendRaw, meta, don, obj, hasOms) {
    const spend = Math.round(spendRaw * TAX);
    const useOms = hasOms && (don > 0 || obj !== 'tin nhắn');
    const res = useOms ? don : meta;
    const label = useOms ? 'đơn OMS' : (obj || 'kết quả') + ' (Meta)';
    return { spend, res, label, cpr: res ? spend / res : null };
  }
  // "Đơn vị" được xét + báo: cả camp (k='c') hoặc 1 nhóm quảng cáo (k='s')
  const baseOf = c => ({ acc: String(c.acc), accName: c.accName, employee: c.employee, campName: c.name });
  function campUnit(c, oms) {
    const spend = (c.daily || []).reduce((t, d) => t + (d.spent || 0), 0);
    const meta = (c.daily || []).reduce((t, d) => t + (d.results || 0), 0);
    return { ...baseOf(c), k: 'c', id: String(c.id), name: c.name, on: !!c.on, budget: c.budget || 0,
      st: statOf(spend, meta, oms ? (oms.c[String(c.id)] || 0) : 0, c.obj, !!oms) };
  }
  // Nhóm không có ngân sách riêng = ngân sách ở chiến dịch (CBO). Camp chỉ 1 nhóm: đơn OMS tính theo camp (đơn chỉ
  // tra ra chiến dịch, chưa ra nhóm — vd ghép theo trang đích — vẫn là của nhóm đó, kẻo bị coi là 0 đơn rồi tự tắt).
  function setUnit(c, a, oms) {
    const don = !oms ? 0 : (c.adsets || []).length === 1 ? Math.max(oms.c[String(c.id)] || 0, oms.s[String(a.id)] || 0) : (oms.s[String(a.id)] || 0);
    return { ...baseOf(c), k: 's', id: String(a.id), name: a.name, on: !!(c.on && a.on), budget: a.budget || 0, cbo: a.budget ? 0 : (c.budget || 0),
      st: statOf(a.spent || 0, a.results || 0, don, c.obj, !!oms) };
  }
  // Luôn xét + báo theo từng nhóm, kể cả camp 1 nhóm (người dùng chọn 5/11/2026). Chỉ khi không đọc được nhóm nào của
  // camp (lỗi Meta) mới xét cả camp để vẫn có cảnh báo — trường hợp này không tự tắt.
  const unitsOf = (c, oms) => (c.adsets || []).length ? c.adsets.map(a => setUnit(c, a, oms)) : [campUnit(c, oms)];
  const kindName = k => k === 's' ? 'nhóm' : 'camp';

  /* ---------- Ngưỡng riêng theo sản phẩm ----------
     SP của camp / nhóm, lần lượt (nguồn đầu tiên ra SP có ngưỡng riêng thì dùng; không ra thì thử nguồn sau):
       1. trang đích các quảng cáo (adsets[].ads[].land) khớp bảng "Đăng ký link" OMS (link chứa url_pattern, pattern dài trước);
       2. SP nhiều đơn nhất của nhóm (camp) trong 7 ngày (đơn OMS đã ra nhóm / chiến dịch);
       3. từ khoá đặt cho SP (để trống = tên SP) xuất hiện trong tên camp / nhóm (không dấu).
     Ra nhiều SP thì chỉ dùng khi đúng 1 SP trong đó có ngưỡng riêng. Không nguồn nào ra → cài đặt chung.
     u.spTim (xem trước /api/ads-alert/check): SP từng nguồn tìm được, để biết vì sao không nhận ra. */
  // So link không phân biệt http/https, www., chuỗi ?query / #, / cuối (link quảng cáo đọc từ Meta luôn có
  // https://, link đăng ký OMS có thể ghi http:// / www. / thiếu tiền tố → trước đây không khớp)
  const linkNorm = u => String(u || '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '')
    .replace(/[?#].*$/, '').replace(/\/+$/, '');
  // Đường dẫn của link đã linkNorm (bỏ tên miền), '' nếu là trang chủ / không có đường dẫn
  const pathOf = L => { const i = L.indexOf('/'); return i > 0 && /\./.test(L.slice(0, i)) ? L.slice(i) : (L.startsWith('/') ? L : ''); };
  const callG = async (fn, ...a) => {
    if (typeof fn !== 'function') return [];
    try { return (await fn(...a)) || []; } catch (e) { console.error('[ADSALERT] đọc SP OMS lỗi:', e.message); return []; }
  };
  async function spContext(cfg, day) {
    const ov = cfg.byProduct || {};
    if (!Object.keys(ov).length) return null;
    const [links, prods, orders] = await Promise.all([callG(global.__omsLinkProducts), callG(global.__omsProductList), callG(global.__omsAdsetProducts, day)]);
    const idByName = new Map(prods.map(p => [normTxt(p.ten_sp), String(p.id)]));
    for (const [id, o] of Object.entries(ov)) if (o.ten && !idByName.has(normTxt(o.ten))) idByName.set(normTxt(o.ten), id);
    const ordS = {}, ordC = {};
    const add = (m, k, id, n) => { if (k) ((m[k] ||= {})[id] = (m[k][id] || 0) + n); };
    for (const r of orders) {
      const id = idByName.get(normTxt(r.san_pham));
      if (!id) continue;
      add(ordS, String(r.fb_adset_id || ''), id, +r.n || 0);
      add(ordC, String(r.fb_campaign_id || ''), id, +r.n || 0);
    }
    const lk = links.map(l => ({ pat: linkNorm(l.url_pattern), path: pathOf(linkNorm(l.url_pattern)),
      id: l.product_id ? String(l.product_id) : idByName.get(normTxt(l.ten_sp)) })).filter(l => l.pat && l.id)
      .sort((a, b) => b.pat.length - a.pat.length);
    // Từ khoá: ô "từ khoá" của SP; để trống thì dùng chính tên SP (camp thường đặt tên theo SP)
    const kws = Object.entries(ov).map(([id, o]) => [id, String(o.kw || '').split(/[,;]/).map(normTxt).filter(Boolean)])
      .map(([id, ks]) => [id, ks.length ? ks : [normTxt(ov[id].ten)].filter(k => k.length >= 4)]).filter(x => x[1].length);
    return { ov, lk, ordS, ordC, kws };
  }
  function productOf(ctx, c, u) {
    if (!ctx) return null;
    const pick = (ids, src) => {
      const has = [...new Set(ids)].filter(id => ctx.ov[id]);
      return has.length === 1 ? { id: has[0], ten: ctx.ov[has[0]].ten || '', src } : null;
    };
    const adsets = u.k === 's' ? (c.adsets || []).filter(a => String(a.id) === u.id) : (c.adsets || []);
    const fromLand = [];
    for (const a of adsets) for (const ad of a.ads || []) for (const l of ad.land || []) {
      const L = linkNorm(l), P = pathOf(L);
      // Khớp đủ tên miền + đường dẫn; không được thì chỉ so đường dẫn (link quảng cáo và link đăng ký có thể
      // khác tên miền: tên miền riêng / tên miền Ladipage / www.)
      const m = ctx.lk.find(x => L === x.pat) || ctx.lk.find(x => L.includes(x.pat))
        || (P && ctx.lk.find(x => x.path && (P === x.path || P.startsWith(x.path + '/'))));
      if (m) fromLand.push(m.id);
    }
    // Nguồn nào không ra SP có ngưỡng riêng thì thử nguồn sau (vd link đăng ký gắn nhầm SP / SP trùng tên khác id)
    u.spTim = { trangDich: [...new Set(fromLand)], link: [...new Set(adsets.flatMap(a => (a.ads || []).flatMap(ad => ad.land || [])))].slice(0, 5) };
    const r1 = fromLand.length ? pick(fromLand, 'trang đích') : null;
    if (r1) return r1;
    const o = (u.k === 's' && (c.adsets || []).length > 1) ? ctx.ordS[u.id] : (ctx.ordC[String(c.id)] || (u.k === 's' ? ctx.ordS[u.id] : null));
    if (o) {
      const top = Object.entries(o).sort((x, y) => y[1] - x[1])[0][0];
      u.spTim.donOms = top;
      const r2 = pick([top], 'đơn OMS');
      if (r2) return r2;
    }
    const name = normTxt(c.name + ' ' + (u.k === 's' ? u.name : ''));
    const hit = ctx.kws.filter(([, ks]) => ks.some(k => name.includes(k))).map(x => x[0]);
    return hit.length ? pick(hit, 'tên camp') : null;
  }
  // Cài đặt áp cho 1 camp / nhóm: chung + ngưỡng riêng của SP (trường để trống = theo chung)
  function cfgOf(cfg, sp) {
    const o = sp && (cfg.byProduct || {})[sp.id];
    if (!o) return cfg;
    const r = { ...cfg };
    for (const k of SP_KEYS) if (o[k] != null) r[k] = o[k];
    return r;
  }

  /* ---------- Luật báo ----------
     e = trạng thái hôm nay của 1 camp / nhóm (s.sent[day][id]), sửa trực tiếp:
       lv1/lv2: đã báo mức "dấu hiệu đắt" / "đề nghị tắt" (0–1 đơn); cpaNext: mức CPA trung bình sẽ báo
       (chưa có = cprMax, 0 = không báo lại hôm nay); base: mốc { spend, res, at } để tính CPA đơn mới;
       lowAt: lần nhắc tăng ngân sách gần nhất; pts: mốc mỗi lần số đơn đổi (cho nhắc tăng ngân sách).
     Trả các lý do cần báo: { lv: 3 đề nghị tắt | 2 đắt | 1 rẻ, kind, text }. */
  // Mức báo lại kế tiếp: mức đầu tiên trong cfg.reAlert lớn hơn CPA hiện tại; không có thì CPA × 1,2
  const nextLevels = (cpa, cfg) => {
    const opts = (cfg.reAlert || []).map(Number).filter(v => v > cpa).sort((a, b) => a - b);
    return opts.length ? opts : [Math.ceil(cpa * 1.2 / 10000) * 10000];
  };
  function decide(e, u, cfg, now) {
    const { spend, res } = u.st;
    const T = Number(cfg.cprMax) || 0, nm = kindName(u.k), R = [];
    const per = (s, r) => `${fmt(s / r)} đ/đơn`;
    if (res <= 1) {
      const noi = res ? 'mới ra 1 đơn' : 'chưa ra đơn';
      if (cfg.offAt > 0 && spend >= cfg.offAt && !e.lv2) {
        e.lv2 = e.lv1 = true;
        R.push({ lv: 3, kind: 'off', text: `Đã tiêu ${fmt(spend)} đ mà ${noi} → <b>đề nghị tắt ${nm}</b>` });
      } else if (T > 0 && spend >= T && !e.lv1) {
        e.lv1 = true;
        R.push({ lv: 2, kind: 'warn', text: `Đã tiêu ${fmt(spend)} đ mà ${noi} → ${nm} có dấu hiệu bị đắt` });
      }
    } else {
      // Mức báo lại (cpaNext) đặt từ lần báo trước trong ngày; không cho thấp hơn ngưỡng hiện tại (admin vừa
      // nâng / bỏ ngưỡng riêng của SP thì mức cũ thấp hơn không còn tác dụng). 0 = hôm nay không báo lại.
      const cpa = spend / res, thr = e.cpaNext == null ? T : e.cpaNext === 0 ? 0 : Math.max(e.cpaNext, T);
      if (thr > 0 && cpa > thr) {
        e.cpaNext = nextLevels(cpa, cfg)[0];
        R.push({ lv: 2, kind: 'cpa', cpa, text: `CPA trung bình ${per(spend, res)} vượt ${fmt(thr)} đ` + (thr > T ? ' (mức báo lại)' : '') });
      }
    }
    // CPA của đơn mới phát sinh so với mốc lần kiểm tra trước (nhóm đã có trên 2 đơn)
    const b = e.base;
    const since = b && `từ ${b.at}`;
    if (!b || !b.vat || res < b.res || spend < b.spend) e.base = { spend, res, at: hhmm(), vat: 1 };   // mốc cũ chưa thuế → đặt lại
    else {
      const dS = spend - b.spend, dR = res - b.res;
      if (dR > 0) {
        if (b.res > 2 && T > 0 && dS / dR > T)
          R.push({ lv: 2, kind: 'new', text: `Đơn mới ${since}: tiêu thêm ${fmt(dS)} đ ra ${dR} đơn → <b>${per(dS, dR)}</b> (vượt ${fmt(T)} đ)` });
        e.base = { spend, res, at: hhmm(), vat: 1 };
      } else if (T > 0 && dS > T) {
        if (b.res > 2) R.push({ lv: 2, kind: 'new', text: `${since[0].toUpperCase() + since.slice(1)}: tiêu thêm ${fmt(dS)} đ chưa ra đơn mới` });
        e.base = { spend, res, at: hhmm(), vat: 1 };
      }
    }
    // Nhắc tăng ngân sách (người dùng chốt 5/11/2026): pts = mốc { spend, res, at } mỗi lần kiểm tra thấy số đơn đổi.
    // Lấy mốc gần nhất mà từ đó đã ra thêm ≥ 2 đơn (vd 11h 100k/1 đơn, 12h 200k/2, 13h 250k/3 → so với 11h:
    // 150k / 2 đơn = 75k) → CPA các đơn mới ≤ lowCpa thì nhắc, rồi bắt đầu đếm lại từ lúc nhắc.
    let P = e.pts || [];
    if (P.some(p => p.res > res || p.spend > spend)) P = [];   // số liệu lùi (đơn huỷ…) → bắt đầu lại
    if (!P.length || P[P.length - 1].res !== res) P = [...P, { spend, res, at: hhmm() }];
    const p = P.slice().reverse().find(p => res - p.res >= 2);
    if (p && cfg.lowCpa > 0 && (spend - p.spend) / (res - p.res) <= cfg.lowCpa && (!e.lowAt || now - e.lowAt >= cfg.lowEveryMin * 60e3)) {
      const dS = spend - p.spend, dR = res - p.res;
      e.lowAt = now;
      R.push({ lv: 1, kind: 'low', text: `Đơn mới từ ${p.at}: tiêu thêm ${fmt(dS)} đ ra ${dR} đơn → <b>${per(dS, dR)}</b> (≤ ${fmt(cfg.lowCpa)} đ) → nên tăng ngân sách` });
      P = [P[P.length - 1]];
    }
    e.pts = P.slice(-12);
    return R;
  }
  function headOf(R, k) {
    const nm = kindName(k), Nm = nm[0].toUpperCase() + nm.slice(1);
    const lv = Math.max(...R.map(r => r.lv));
    if (lv >= 3) return `🛑 <b>Đề nghị TẮT ${nm}</b>`;
    if (lv === 2) return R.every(r => r.kind === 'warn') ? `⚠️ <b>${Nm} có dấu hiệu bị đắt</b>` : `⚠️ <b>${Nm} đang đắt</b>`;
    return `💡 <b>${Nm} đang rẻ — nên tăng ngân sách</b>`;
  }

  // Tên camp đậm, dòng dưới tên nhóm chữ nghiêng (Telegram không cho chỉnh cỡ chữ)
  const unitTitle = u => `<b>${esc(u.campName)}</b>` + (u.k === 's' ? `\n<i>↳ Nhóm: ${esc(u.name)}</i>` : '');
  function alertText(u, cfg, head, R = []) {
    const st = u.st;
    // Ghi rõ ngưỡng đang áp và lấy từ đâu (chung / riêng của SP nào, nhận SP theo nguồn nào) để admin biết vì sao báo
    const own = u.sp && ((cfg.byProduct || {})[u.sp.id] || {}).cprMax != null;
    const sp = (u.sp ? `SP: ${esc(u.sp.ten)} (nhận theo ${esc(u.sp.src)})\n` : '')
      + `Ngưỡng đắt: ${fmt(u.cfg.cprMax)} đ/đơn (${own ? 'ngưỡng riêng của SP' : 'ngưỡng chung'})\n`;
    const budget = u.budget ? `${fmt(u.budget)} đ/ngày` : u.cbo ? `theo chiến dịch (CBO) ${fmt(u.cbo)} đ/ngày` : 'chưa rõ';
    return `${head}\n${unitTitle(u)}\n`
      + `NV: ${esc(u.employee)} · ${esc(u.accName || u.acc)}\n` + sp
      + R.map(r => '• ' + r.text + '\n').join('')
      + `Hôm nay (đến ${hhmm()}): chi <b>${fmt(st.spend)} đ</b> (sau thuế) · <b>${st.res}</b> ${esc(st.label)}`
      + ` · CPA <b>${st.cpr == null ? '—' : fmt(st.cpr) + ' đ'}</b>\n`
      + `Ngân sách: ${budget} · ${u.on ? '🟢 đang chạy' : '⚪️ đang tắt'}`;
  }
  // callback_data: a|<việc>|<c|s>|<acc>|<id>[|<giá trị>]. levels: các mức cho nút "báo lại khi CPA vượt …"
  // hen: thêm nút ⏰ hẹn giờ thay đổi ngân sách (tin "đang rẻ — nên tăng ngân sách")
  function keyboard(k, acc, id, on, step, levels, hen) {
    const d = (a, v) => `a|${a}|${k}|${acc}|${id}` + (v == null ? '' : '|' + v);
    const nm = kindName(k);
    const rows = [
      [on ? { text: `⏸ Tắt ${nm}`, callback_data: d('off') } : { text: `▶️ Bật ${nm}`, callback_data: d('on') },
        { text: '🔄 Số mới nhất', callback_data: d('ref') }],
      [{ text: `➖ ${step}% NS`, callback_data: d('dn') }, { text: `➕ ${step}% NS`, callback_data: d('up') },
        // Mở Mini App sửa ngân sách (ô điền sẵn ngân sách hiện tại). Tin cũ có nút d('set') vẫn mở bàn phím số.
        { text: '✏️ Nhập', web_app: { url: `${PUBLIC_URL}/tg-ads/app?k=${k}&acc=${acc}&id=${id}` } }],
    ];
    if (hen) rows.push([{ text: '⏰ Hẹn giờ thay đổi ngân sách', web_app: { url: `${PUBLIC_URL}/tg-ads/app?k=${k}&acc=${acc}&id=${id}&mode=hen` } }]);
    // Telegram không cho chỉnh cỡ chữ nút; 4 nút / hàng thì điện thoại chỉ hiện "🔔 CPA…" → 2 nút / hàng
    if (levels && levels.length) {
      const bs = levels.slice(0, 3).map(v => ({ text: `🔔 CPA > ${Math.round(v / 1000)}k`, callback_data: d('rn', v) }))
        .concat({ text: '🔕 Không báo lại', callback_data: d('rn', 0) });
      for (let i = 0; i < bs.length; i += 2) rows.push(bs.slice(i, i + 2));
    }
    return { inline_keyboard: rows };
  }

  // Ai nhận cảnh báo: NV có camp (gồm lead của team), admin nếu adminAll
  // admin=false: chỉ NV + lead (nhắc thêm adid)
  function recipients(u, cfg, { admin = true } = {}) {
    const out = [];
    for (const [login, l] of Object.entries(STORE.links || {})) {
      const who = employeesOfLogin(login);
      if (!who || !l.chatId || who.khongBoGhim) continue;   // kế toán không nhận
      if (who.role === 'admin' ? admin && cfg.adminAll : (who.employees || []).includes(u.employee)) out.push(l.chatId);
    }
    return out;
  }

  // Cho giao-viec.js (giao SP mới PTSP → marketing): nhắn NV (+ lead của team) đã kết nối Telegram; admin khi opts.admin.
  // Mỗi chat 1 tin. Trả số tin đã gửi.
  global.__adsAlertNotifyNV = async (nvs, text, opts = {}) => {
    if (!token) return 0;
    reload();   // kết nối Telegram mới nhất (tiến trình khác có thể vừa ghi)
    const chats = new Set();
    for (const [login, l] of Object.entries(STORE.links || {})) {
      const who = employeesOfLogin(login);
      if (!who || !l.chatId || who.khongBoGhim) continue;
      if (who.role === 'admin' ? opts.admin : (who.employees || []).some(n => nvs.includes(n))) chats.add(l.chatId);
    }
    let n = 0;
    for (const c of chats) { const r = await say(c, text); if (r && r.ok) n++; }
    return n;
  };

  /* ---------- Kiểm tra ---------- */
  const tiersOf = cfg => (Array.isArray(cfg.tiers) && cfg.tiers.length ? cfg.tiers : CFG_DEFAULT.tiers).slice().sort((a, b) => a.from - b.from);
  // Số phút giữa 2 lần kiểm tra 1 camp / nhóm theo ngân sách/ngày của nó
  const everyOf = (u, cfg) => { const b = u.budget || u.cbo || 0; let m = 60; for (const t of tiersOf(cfg)) if (b >= t.from) m = t.every; return m; };
  const gcd = (a, b) => b ? gcd(b, a % b) : a;
  const runEveryMin = cfg => Math.max(10, tiersOf(cfg).map(t => Math.round(t.every)).reduce(gcd));

  // send=false: chỉ tính trên bản sao trạng thái (xem trước), không gửi, không lưu. Camp / nhóm đã tắt thì bỏ qua.
  // auto=true (lượt tự động): chỉ xét camp / nhóm đã tới nhịp kiểm tra của nó (checkedAt); bấm tay thì xét hết.
  async function check({ send = true, auto = false } = {}) {
    reload();
    const cfg = STORE.cfg;
    const day = vnDay(), now = Date.now();
    const [camps, oms, spc] = await Promise.all([getCampaigns(day, day), omsToday(day), spContext(cfg, day)]);
    const units = [], offs = [], noAdid = [];
    const offIf = o => oms && o.u.cfg.autoOffAt > 0 && o.u.st.res === 0 && o.u.st.spend >= o.u.cfg.autoOffAt && offs.push(o);
    // Gắn SP + cài đặt áp dụng (ngưỡng riêng của SP nếu có)
    const withSp = (c, u) => { u.sp = productOf(spc, c, u); u.cfg = cfgOf(cfg, u.sp); return u; };
    for (const c of camps || []) if (c.on) {
      for (const u of unitsOf(c, oms)) if (u.on) units.push(withSp(c, u));
      for (const a of c.adsets || []) if (a.on) {
        const u = withSp(c, setUnit(c, a, oms));
        offIf({ u });
        const ads = (a.ads || []).filter(x => x.on);
        if (u.cfg.noAdidAt > 0 && c.obj !== 'tin nhắn' && u.st.spend > u.cfg.noAdidAt && ads.length) noAdid.push({ u, ads });
      }
    }
    // Quảng cáo đang chạy chưa có adid (cặp xung đột không tính) trong thư viện adid OMS
    if (noAdid.length && typeof global.__omsAdidsForAds === 'function') {
      try {
        const map = await global.__omsAdidsForAds(noAdid.flatMap(x => x.ads.map(a => a.id)));
        for (const x of noAdid) x.ads = x.ads.filter(a => !(map[a.id] || []).some(r => !r.xung_dot));
      } catch (e) { console.error('[ADSALERT] đọc thư viện adid lỗi:', e.message); noAdid.length = 0; }
    } else noAdid.length = 0;
    // Quyết định cho mọi camp / nhóm trong 1 lần commit (đọc trạng thái mới nhất → đánh dấu → ghi) để nhiều
    // tiến trình không báo trùng; gửi Telegram sau.
    const run = s => {
      const today = (s.sent[day] ||= {});
      for (const d of Object.keys(s.sent)) if (d < day) delete s.sent[d];
      const out = [], offed = [], adid = [];
      // Tự tắt nhóm 0 đơn: 1 lần/ngày/nhóm (đánh dấu trước khi gọi Meta → nhiều tiến trình không tắt trùng)
      const offIds = new Set();
      for (const o of offs) {
        const e = (today[o.u.id] ||= {});
        if (e.autoOff) continue;
        e.autoOff = now;
        offed.push(o.u); offIds.add(o.u.id);
      }
      for (const x of noAdid) {
        if (offIds.has(x.u.id)) continue;   // nhóm vừa tự tắt thì thôi nhắc adid
        const e = (today[x.u.id] ||= {});
        const moi = x.ads.filter(a => !(e.noAdid || []).includes(a.id));
        if (!moi.length) continue;
        e.noAdid = [...(e.noAdid || []), ...moi.map(a => a.id)];
        adid.push({ u: x.u, ads: x.ads });
      }
      for (const u of units) {
        if (offIds.has(u.id)) continue;
        const e = (today[u.id] ||= {});
        if (auto && e.checkedAt && now - e.checkedAt < everyOf(u, cfg) * 60e3 - 2 * 60e3) continue; // chưa tới nhịp (chừa 2 phút lệch)
        if (auto) e.checkedAt = now;
        const R = decide(e, u, u.cfg, now);
        if (R.length) out.push({ u, R });
      }
      return { list: out, offed, adid };
    };
    const offReason = u => ({ lv: 3, kind: 'auto', text: `Đã tiêu ${fmt(u.st.spend)} đ mà chưa ra đơn (ngưỡng tự tắt ${fmt(u.cfg.autoOffAt)} đ)` });
    if (!send) {
      const r = run(JSON.parse(JSON.stringify({ sent: STORE.sent || {} })));
      const row = (u, lyDo, nguoiNhan) => ({ id: u.id, loai: kindName(u.k), ten: u.name, camp: u.campName, nv: u.employee,
        sp: u.sp ? `${u.sp.ten} (theo ${u.sp.src})` : '', spTim: u.sp ? undefined : u.spTim,
        ...u.st, nhip: everyOf(u, cfg), lyDo, nguoiNhan });
      // Link đăng ký OMS của các SP có ngưỡng riêng (so với spTim.link của camp không nhận ra SP)
      const linkNguongRieng = spc ? spc.lk.filter(x => spc.ov[x.id]).map(x => ({ sp: spc.ov[x.id].ten, link: x.pat })) : [];
      return { day, oms: !!oms, linkNguongRieng, list: [
        ...r.offed.map(u => row(u, ['SẼ TỰ TẮT: ' + offReason(u).text], recipients(u, cfg).length)),
        ...r.list.map(({ u, R }) => row(u, R.map(r => r.text.replace(/<[^>]+>/g, '')), recipients(u, cfg).length)),
        ...r.adid.map(({ u, ads }) => row(u, ['Chưa có adid: ' + ads.map(a => a.name).join(', ')], recipients(u, cfg, { admin: false }).length)),
      ] };
    }
    const { list, offed, adid } = commit(run);
    let n = 0;
    for (const u of offed) {
      let head, loi = '';
      try {
        await fbPost(u.id, { status: 'PAUSED' }, tokenForAcc(u.acc));
        u.on = false; head = `🛑 <b>Bot đã TỰ TẮT ${kindName(u.k)}</b>`;
        addLog({ who: 'bot (tự tắt)', camp: u.id, ten: (u.k === 's' ? 'Nhóm ' : '') + u.name, viec: 'Đã TẮT ' + kindName(u.k), ok: true });
      } catch (e) {
        loi = metaMsg(e); head = `⚠️ <b>Không tự tắt được ${kindName(u.k)}</b> — tắt tay giúp`;
        addLog({ who: 'bot (tự tắt)', camp: u.id, ten: (u.k === 's' ? 'Nhóm ' : '') + u.name, viec: 'Tắt ' + kindName(u.k), ok: false, loi });
      }
      const R = [offReason(u)];
      if (loi) R.push({ lv: 3, kind: 'auto', text: 'Lỗi Meta: ' + esc(loi) });
      const kb = keyboard(u.k, u.acc, u.id, u.on, cfg.step);
      for (const chatId of recipients(u, cfg)) if ((await say(chatId, alertText(u, cfg, head, R), { reply_markup: kb })).ok) n++;
    }
    for (const { u, ads } of adid) {
      const text = `🏷 <b>Nhóm chưa có adid</b>\n${unitTitle(u)}\nNV: ${esc(u.employee)} · ${esc(u.accName || u.acc)}\n`
        + `Hôm nay đã tiêu <b>${fmt(u.st.spend)} đ</b>. Quảng cáo đang chạy chưa có adid (đơn từ link trong bài / bình luận sẽ không ghép được vào nhóm):\n`
        + ads.slice(0, 15).map(a => `• ${esc(a.name || a.id)}` + (a.preview ? ` — <a href="${esc(a.preview)}">bản xem trước</a>` : '')).join('\n')
        + `\n\nThêm adid: mở bản xem trước → bấm nút / link đặt hàng → copy link trang bán hàng (có ?fbclid=) → dán vào ô dưới quảng cáo ở <a href="${PUBLIC_URL}/">trang Ads</a>.`;
      for (const chatId of recipients(u, cfg, { admin: false })) {
        const j = await say(chatId, text);
        if (!j.ok) addLog({ who: 'bot', camp: u.id, ten: 'Nhóm ' + u.name, viec: 'nhắc thêm adid', ok: false, loi: j.description || 'Telegram từ chối' });
        else n++;
      }
    }
    for (const { u, R } of list) {
      const cpaR = R.find(r => r.kind === 'cpa');
      const kb = keyboard(u.k, u.acc, u.id, u.on, cfg.step, cpaR && nextLevels(cpaR.cpa, cfg), R.some(r => r.kind === 'low'));
      for (const chatId of recipients(u, cfg)) {
        const j = await say(chatId, alertText(u, cfg, headOf(R, u.k), R), { reply_markup: kb });
        if (!j.ok) addLog({ who: 'bot', camp: u.id, ten: u.name, viec: 'gửi cảnh báo', ok: false, loi: j.description || 'Telegram từ chối' });
        else n++;
      }
    }
    return { day, oms: !!oms, dat: list.length, tuTat: offed.length, thieuAdid: adid.length, daGui: n };
  }

  async function tick() {
    reload();
    const cfg = STORE.cfg;
    if (!token || !cfg.on) return;
    const h = vnNow().getUTCHours();
    if (h < cfg.fromHour || h >= cfg.toHour) return;
    const every = runEveryMin(cfg) * 60e3;
    // Giành lượt: chỉ 1 tiến trình chạy mỗi lượt
    const claimed = commit(s => {
      if (s.lastRun && Date.now() - Date.parse(s.lastRun.at) < every - 30e3) return false;
      s.lastRun = { at: new Date().toISOString(), pid: process.pid };
    });
    if (claimed === false) return;
    let r;
    try { r = await check({ auto: true }); } catch (e) { r = { loi: e.message }; }
    commit(s => { s.lastRun = { ...(s.lastRun || {}), xong: new Date().toISOString(), ...r }; });
  }
  setInterval(() => tick().catch(e => console.error('[ADSALERT] lỗi:', e.message)), 60e3).unref?.();

  /* ---------- Thao tác trên Meta từ nút bấm ---------- */
  const userOfTg = tgId => Object.entries(STORE.links || {}).find(([, l]) => String(l.tgId) === String(tgId));
  // Lỗi quyền: hiện cả lỗi gốc của Meta + token đã dùng (token có ads_management vẫn có thể bị chặn nếu người/
  // system user của token chỉ có quyền xem TK quảng cáo đó trong BM).
  const metaMsg = e => isPermErr(e)
    ? `Meta không cho sửa (${e.tokenLabel || 'token'}): ${String(e.message || '').replace(/^Meta API:\s*/, '')}\n`
      + 'Token cần quyền ads_management và người/system user của token phải được giao quyền "Quản lý chiến dịch" trên TK quảng cáo này trong BM. Báo admin.'
    : (e.message || 'Lỗi Meta');

  // Đọc camp / nhóm từ Meta + kiểm tra quyền người bấm (theo tên NV trong tên camp).
  // Trả { obj, k, campName, tk, who } hoặc ném lỗi dễ hiểu.
  async function loadObj(tgId, k, acc, id) {
    reload();
    const link = userOfTg(tgId);
    if (!link) throw new Error('Telegram này chưa kết nối tài khoản dashboard (trang Cảnh báo Telegram).');
    return loadObjAs(link[0], k, acc, id);
  }
  // Như trên, theo tên đăng nhập dashboard (nút trên Telegram và trang Ads dùng chung)
  async function loadObjAs(login, k, acc, id) {
    const who = employeesOfLogin(login);
    if (!who) throw new Error('Tài khoản dashboard không còn tồn tại.');
    if (who.khongBoGhim) throw new Error('Kế toán không được tắt/bật hay đổi ngân sách quảng cáo.');
    if (!['admin', 'viewer'].includes(who.role)) throw new Error('Tài khoản này không được sửa quảng cáo.');
    const tk = tokenForAcc(acc);
    if (!tk) throw new Error('Không có token cho tài khoản quảng cáo này.');
    const fields = 'id,name,account_id,effective_status,daily_budget,lifetime_budget'
      + (k === 's' ? ',campaign{id,name,daily_budget,lifetime_budget}' : '');
    const obj = await fbGet(id, { fields }, tk);
    if (String(obj.account_id) !== String(acc)) throw new Error('Không thuộc tài khoản quảng cáo này.');
    const campName = k === 's' ? ((obj.campaign || {}).name || '') : obj.name;
    const nv = detectEmployee(campName || '');
    if (who.role !== 'admin' && !(who.employees || []).includes(nv)) throw new Error(`Bạn không có quyền với ${kindName(k)} này.`);
    return { obj, k, campName, tk, who: login };
  }

  // Ngân sách cần sửa:
  //  • nhóm: ngân sách ngày của nhóm; nhóm không có ngân sách riêng (CBO) → ngân sách chiến dịch
  //  • camp: ngân sách chiến dịch (CBO); không có thì các nhóm đang chạy có ngân sách ngày
  async function budgetTargets({ obj, k, tk }) {
    const lifetime = o => o && Number(o.lifetime_budget) > 0;
    const daily = o => o && Number(o.daily_budget) > 0;
    if (k === 's') {
      if (lifetime(obj)) throw new Error('Nhóm dùng ngân sách trọn đời — đổi trên Ads Manager.');
      if (daily(obj)) return [{ id: obj.id, ten: 'Nhóm ' + obj.name, label: 'Nhóm ' + esc(obj.name), budget: Number(obj.daily_budget) }];
      const c = obj.campaign;
      if (lifetime(c)) throw new Error('Chiến dịch dùng ngân sách trọn đời — đổi trên Ads Manager.');
      if (daily(c)) return [{ id: c.id, ten: 'Chiến dịch (CBO, chung mọi nhóm)', label: 'Chiến dịch (CBO, chung mọi nhóm)', budget: Number(c.daily_budget), cbo: true }];
      throw new Error('Không tìm thấy ngân sách ngày của nhóm / chiến dịch.');
    }
    if (lifetime(obj)) throw new Error('Camp dùng ngân sách trọn đời — đổi trên Ads Manager.');
    if (daily(obj)) return [{ id: obj.id, ten: 'Camp', label: 'Camp', budget: Number(obj.daily_budget) }];
    const r = await fbGet(`${obj.id}/adsets`, { fields: 'id,name,daily_budget,lifetime_budget,effective_status', limit: 200 }, tk);
    const sets = (r.data || []).filter(a => a.effective_status === 'ACTIVE' && daily(a));
    if (!sets.length) throw new Error('Không tìm thấy nhóm đang chạy có ngân sách ngày.');
    return sets.map(a => ({ id: a.id, ten: 'Nhóm ' + a.name, label: 'Nhóm ' + esc(a.name), budget: Number(a.daily_budget) }));
  }
  async function setBudgets(targets, newOf, tk, maxBudget, out = []) {
    const plan = targets.map(t => ({ ...t, moi: Math.max(1000, Math.round(newOf(t.budget))) }));
    const over = plan.find(p => p.moi > maxBudget);
    if (over) throw new Error(`Ngân sách mới ${fmt(over.moi)} đ vượt mức tối đa ${fmt(maxBudget)} đ/ngày (admin chỉnh ở trang Cảnh báo Telegram).`);
    const done = [];
    for (const p of plan) {
      await fbPost(p.id, { daily_budget: String(p.moi) }, tk);
      done.push(`${p.label}: ${fmt(p.budget)} → <b>${fmt(p.moi)} đ</b>`);
      out.push({ id: String(p.id), ten: p.ten, cu: p.budget, moi: p.moi });
    }
    return done.join('\n');
  }

  // Số hôm nay của 1 camp / nhóm (cho nút 🔄)
  async function unitStatus(k, acc, id) {
    const day = vnDay();
    const [camps, oms] = await Promise.all([getCampaigns(day, day), omsToday(day)]);
    for (const c of camps || []) {
      if (String(c.acc) !== String(acc)) continue;
      if (k === 'c' && String(c.id) === String(id)) return campUnit(c, oms);
      const a = k === 's' && (c.adsets || []).find(x => String(x.id) === String(id));
      if (a) return setUnit(c, a, oms);
    }
    return null;
  }

  /* ---------- Bàn phím số nhập ngân sách ngay trên tin ----------
     pending[chatId] = { k, acc, id, cur, v, label, title, msgId, exp }: v bắt đầu = ngân sách hiện tại, bấm số / ⌫ / C để
     sửa, ✅ Lưu ghi lên Meta. Vẫn gõ tin được (vd 500k). Nhập lỗi (vượt mức tối đa…) thì giữ bàn phím để sửa tiếp. */
  const padText = p => `✏️ Ngân sách/ngày mới cho ${p.title}\n${p.label}, hiện ${fmt(p.cur)} đ\n\n`
    + `Mới: <b>${p.v ? fmt(p.v) + ' đ' : '…'}</b>`
    + (p.v && p.cur && p.v !== p.cur ? ` (${p.v > p.cur ? '+' : '−'}${Math.round(Math.abs(p.v / p.cur - 1) * 100)}%)` : '')
    + '\n\nBấm số bên dưới (⌫ xoá 1 số, C xoá hết) hoặc gõ tin, vd <code>500k</code>. Hết hạn sau 10 phút.';
  const padKb = p => ({ inline_keyboard: [
    ...[['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['C', '0', '000', 'bs']]
      .map(r => r.map(x => ({ text: x === 'bs' ? '⌫' : x === 'C' ? 'C' : x, callback_data: 'n|' + x }))),
    [{ text: '✖ Huỷ', callback_data: 'n|x' }, { text: p.v ? `✅ Lưu ${fmt(p.v)} đ` : '✅ Lưu', callback_data: 'n|ok' }],
  ] });

  // Đặt ngân sách v cho camp / nhóm đang nhập (p). Trả { ok, text }.
  async function applyBudget(tgId, p, v) {
    const k = p.k || 'c', id = p.id || p.camp;
    let ctx;
    try {
      ctx = await loadObj(tgId, k, p.acc, id);
      const targets = await budgetTargets(ctx);
      if (targets.length > 1) throw new Error('Camp có nhiều nhóm với ngân sách riêng — dùng nút −/+ %.');
      const done = await setBudgets(targets, () => v, ctx.tk, STORE.cfg.maxBudget);
      addLog({ who: ctx.who, camp: id, ten: (k === 's' ? 'Nhóm ' : '') + ctx.obj.name, viec: `Đặt ngân sách ${fmt(v)} đ`, ok: true });
      return { ok: true, text: `💰 <b>${esc(ctx.obj.name)}</b>\n${done}\n(${esc(ctx.who)} lúc ${hhmm()})` };
    } catch (e) {
      addLog({ who: ctx ? ctx.who : String(tgId), camp: id, ten: ctx ? ctx.obj.name : '', viec: 'Đặt ngân sách', ok: false, loi: metaMsg(e) });
      return { ok: false, text: metaMsg(e) };
    }
  }
  const closePad = (chatId, msgId, text) => msgId && tg('editMessageText', { chat_id: chatId, message_id: msgId, text, parse_mode: 'HTML', disable_web_page_preview: true });

  async function onPad(cq) {
    const key = String(cq.data).slice(2);
    const chatId = String(cq.message.chat.id), msgId = cq.message.message_id;
    const answer = (text = '') => tg('answerCallbackQuery', { callback_query_id: cq.id, text: text.slice(0, 190), show_alert: text.length > 60 });
    reload();
    const p0 = STORE.pending[chatId];
    if (!p0 || p0.msgId !== msgId || p0.exp < Date.now()) {
      await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: msgId, reply_markup: { inline_keyboard: [] } });
      return answer('Bàn phím này đã hết hạn — bấm ✏️ Nhập NS lại.');
    }
    const drop = () => commit(s => { const q = s.pending[chatId]; if (!q || q.msgId !== msgId) return false; delete s.pending[chatId]; });
    if (key === 'x') { drop(); await closePad(chatId, msgId, '✖ Đã huỷ nhập ngân sách.'); return answer(); }
    if (key === 'ok') {
      if (!p0.v) return answer('Chưa nhập số.');
      const r = await applyBudget(cq.from.id, p0, p0.v);
      if (!r.ok) return answer('❌ ' + r.text);   // giữ bàn phím để sửa số
      drop();
      await closePad(chatId, msgId, r.text);
      return answer('Đã lưu ngân sách');
    }
    const p = commit(s => {
      const q = s.pending[chatId];
      if (!q || q.msgId !== msgId) return false;
      let d = q.v ? String(q.v) : '';
      if (key === 'C') d = '';
      else if (key === 'bs') d = d.slice(0, -1);
      else if (/^\d{1,3}$/.test(key)) d = (d + key).replace(/^0+/, '');
      else return false;
      if (d.length > 11) return false;
      q.v = Number(d) || 0; q.exp = Date.now() + 10 * 60e3;
      return { ...q };
    });
    if (p !== false) await tg('editMessageText', { chat_id: chatId, message_id: msgId, text: padText(p), parse_mode: 'HTML', reply_markup: padKb(p) });
    return answer();
  }

  async function onCallback(cq) {
    if (String(cq.data || '').startsWith('cv|')) return global.__cvTgCallback ? global.__cvTgCallback(cq, global.__tgAds)
      : tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'Công Việc chưa sẵn sàng, thử lại sau.' });
    if (String(cq.data || '').startsWith('n|')) return onPad(cq);
    if (String(cq.data || '').startsWith('ai|')) return adsAi.onCallback(cq, global.__tgAds.loginOfTg);
    const parts = String(cq.data || '').split('|');
    if (parts.length === 4) parts.splice(2, 0, 'c');   // nút của tin cũ (trước khi báo theo nhóm): a|việc|acc|camp
    const [, act, k, acc, id, val] = parts;
    const chatId = cq.message && cq.message.chat.id;
    const answer = text => tg('answerCallbackQuery', { callback_query_id: cq.id, text: String(text).slice(0, 190), show_alert: text.length > 60 });
    if (!['c', 's'].includes(k) || !/^\d+$/.test(acc || '') || !/^\d+$/.test(id || '')) return answer('Nút không hợp lệ.');
    let ctx;
    try { ctx = await loadObj(cq.from.id, k, acc, id); }
    catch (e) { return answer(metaMsg(e)); }
    const { obj, tk, who, campName } = ctx;
    const nm = kindName(k);
    const title = `<b>${esc(obj.name)}</b>` + (k === 's' ? ` (chiến dịch ${esc(campName)})` : '');
    const cfg = STORE.cfg;
    const hen = JSON.stringify((cq.message && cq.message.reply_markup) || {}).includes('mode=hen');   // tin có nút ⏰ thì giữ
    const reply = (text, extra) => say(chatId, text, { reply_to_message_id: cq.message.message_id, allow_sending_without_reply: true, ...extra });
    const log = (viec, ok, loi) => addLog({ who, camp: id, ten: (k === 's' ? 'Nhóm ' : '') + obj.name, viec, ok, loi });
    try {
      if (act === 'rn') {
        // Chọn mức CPA trung bình để báo lại (áp cho mọi người nhận camp / nhóm này, hôm nay)
        const v = Number(val);
        if (!Number.isFinite(v) || v < 0) return answer('Nút không hợp lệ.');
        commit(s => { ((s.sent[vnDay()] ||= {})[id] ||= {}).cpaNext = v; });
        const txt = v ? `🔔 Sẽ báo lại khi CPA trung bình vượt ${fmt(v)} đ` : '🔕 Hôm nay không báo lại CPA trung bình';
        log(txt.slice(2), true);
        await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: cq.message.message_id, reply_markup: keyboard(k, acc, id, obj.effective_status === 'ACTIVE', cfg.step, null, hen) });
        await answer(txt);
        await reply(`${txt} — ${title}\n(${esc(who)} lúc ${hhmm()})`);
      } else if (act === 'off' || act === 'on') {
        await fbPost(id, { status: act === 'off' ? 'PAUSED' : 'ACTIVE' }, tk);
        const txt = act === 'off' ? `⏸ Đã TẮT ${nm}` : `▶️ Đã BẬT ${nm}`;
        log(txt.slice(2), true);
        await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: cq.message.message_id, reply_markup: keyboard(k, acc, id, act === 'on', cfg.step, null, hen) });
        await answer(txt);
        await reply(`${txt} ${title}\n(${esc(who)} lúc ${hhmm()})`);
      } else if (act === 'dn' || act === 'up') {
        const f = 1 + (act === 'up' ? 1 : -1) * cfg.step / 100;
        const done = await setBudgets(await budgetTargets(ctx), b => b * f, tk, cfg.maxBudget);
        log(`Ngân sách ${act === 'up' ? '+' : '−'}${cfg.step}%`, true);
        await answer('Đã đổi ngân sách');
        await reply(`💰 Đổi ngân sách ${title} (${act === 'up' ? '+' : '−'}${cfg.step}%):\n${done}\n(${esc(who)} lúc ${hhmm()})`);
      } else if (act === 'set') {
        const targets = await budgetTargets(ctx);
        if (targets.length > 1) return answer(`Camp có ${targets.length} nhóm đang chạy với ngân sách riêng — dùng nút −/+ % hoặc đổi trên Ads Manager.`);
        const p = { k, acc, id, cur: targets[0].budget, v: targets[0].budget, label: targets[0].label, title, exp: Date.now() + 10 * 60e3 };
        const j = await reply(padText(p), { reply_markup: padKb(p) });
        if (j.ok) commit(s => { s.pending[String(chatId)] = { ...p, msgId: j.result.message_id }; });
        await answer(j.ok ? 'Nhập ngân sách mới' : 'Không gửi được bàn phím');
      } else if (act === 'ref') {
        await answer('Đang lấy số mới…');
        const u = await unitStatus(k, acc, id);
        if (!u) return reply(`Hôm nay chưa có số liệu chi tiêu cho ${title}.`);
        u.on = obj.effective_status === 'ACTIVE';
        await reply(alertText(u, cfg, '🔄 <b>Số mới nhất</b>'), { reply_markup: keyboard(k, acc, id, u.on, cfg.step, null, hen) });
      } else return answer('Nút không hợp lệ.');
    } catch (e) {
      log(act, false, metaMsg(e));
      await answer(metaMsg(e));
    }
  }

  // "500000", "500.000", "500k", "1,2tr" → số đồng
  function parseMoney(t) {
    const m = String(t || '').trim().toLowerCase().replace(/\s+/g, '').match(/^(\d+(?:[.,]\d+)*)(k|tr|triệu|m)?đ?$/);
    if (!m) return null;
    let s = m[1];
    if (m[2]) s = s.replace(',', '.');                 // 1,5tr = 1.5 triệu
    else s = s.replace(/[.,]/g, '');                   // 500.000 = 500000
    const v = Number(s) * (m[2] === 'k' ? 1e3 : m[2] ? 1e6 : 1);
    return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
  }

  async function onMessage(msg) {
    // Cài nhóm Marketing (/nhommkt) / PTSP (/nhomptsp) cho tin thưởng Công Việc (khi Công Việc dùng chung bot này)
    if (msg.chat && msg.chat.type !== 'private' && /^\/nhom(mkt|ptsp)(@\w+)?\s*$/i.test(String(msg.text || '').trim()) && global.__cvTgNhom) return global.__cvTgNhom(msg, global.__tgAds, 'ads');
    if (!msg.chat || msg.chat.type !== 'private') return;
    const chatId = String(msg.chat.id);
    const text = String(msg.text || '').trim();
    const start = text.match(/^\/start(?:\s+([A-Za-z0-9_-]{8,64}))?$/);
    if (start && start[1] && start[1].startsWith('cv') && global.__cvTgStart) return say(chatId, await global.__cvTgStart(start[1], msg));
    if (start) {
      if (!start[1]) return say(chatId, 'Chào bạn! Để nhận cảnh báo camp đắt, mở dashboard → <b>🔔 Cảnh báo Telegram</b> → bấm <b>Kết nối Telegram</b>.');
      const code = start[1], now = Date.now();
      const tgName = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') || msg.from.username || '';
      const login = commit(s => {
        const c = s.codes[code];
        for (const [k, v] of Object.entries(s.codes)) if (v.exp < now) delete s.codes[k];
        if (!c || c.exp < now) return false;
        delete s.codes[code];
        for (const [k, l] of Object.entries(s.links)) if (String(l.tgId) === String(msg.from.id)) delete s.links[k]; // 1 Telegram ↔ 1 tài khoản
        s.links[c.user] = { chatId, tgId: String(msg.from.id), tgName, username: msg.from.username || '', at: new Date().toISOString() };
        return c.user;
      });
      if (login === false) return say(chatId, 'Mã kết nối sai hoặc đã hết hạn. Mở lại trang Cảnh báo Telegram và bấm Kết nối lần nữa.');
      return say(chatId, `✅ Đã kết nối với tài khoản dashboard <b>${esc(login)}</b>. Bot sẽ báo khi camp của bạn đắt hơn ngưỡng ${fmt(STORE.cfg.cprMax)} đ/kết quả.`);
    }
    if (text === '/huy') {
      const had = commit(s => { const k = Object.keys(s.links).find(k => String(s.links[k].tgId) === String(msg.from.id)); if (!k) return false; delete s.links[k]; return k; });
      return say(chatId, had === false ? 'Telegram này chưa kết nối tài khoản nào.' : 'Đã huỷ kết nối. Bot sẽ không báo nữa.');
    }
    // Trả lời tin của Công Việc (lý do trả lại / bình luận #CV…)
    if (msg.reply_to_message && global.__cvTgMessage && await global.__cvTgMessage(msg, global.__tgAds)) return;
    // Trả lời ngân sách mới sau khi bấm ✏️
    reload();
    const p = STORE.pending[chatId];
    if (!p) return;
    if (p.exp < Date.now()) { commit(s => { delete s.pending[chatId]; }); return say(chatId, 'Đã quá 10 phút — bấm ✏️ Nhập NS lại nhé.'); }
    const v = parseMoney(text);
    if (!v) return say(chatId, 'Không đọc được số tiền. Gõ vd <code>500000</code> hoặc <code>500k</code>.');
    const r = await applyBudget(msg.from.id, p, v);
    if (!r.ok) return say(chatId, '❌ ' + esc(r.text) + '\nGõ lại số khác hoặc dùng bàn phím.');   // giữ trạng thái để nhập lại
    commit(s => { const q = s.pending[chatId]; if (q && q.msgId === p.msgId) delete s.pending[chatId]; });
    if (p.msgId) await closePad(chatId, p.msgId, '✏️ Đã nhập bằng tin nhắn bên dưới.');
    return say(chatId, r.text);
  }

  // Webhook Telegram (đã loại trừ khỏi middleware đăng nhập trong server.js)
  app.post('/tg-ads/webhook', express.json({ limit: '1mb' }), (req, res) => {
    if (!SECRET || req.get('x-telegram-bot-api-secret-token') !== SECRET) return res.sendStatus(403);
    res.sendStatus(200);
    const u = req.body || {};
    const job = u.callback_query ? onCallback(u.callback_query) : u.message ? onMessage(u.message) : null;
    if (job) job.catch(e => console.error('[ADSALERT] xử lý tin lỗi:', e.message));
  });

  /* ---------- API cho trang /ads-alert.html ---------- */
  const user = req => (req.session && req.session.user) || {};
  const isAdmin = req => user(req).role === 'admin';

  app.get('/api/ads-alert/me', (req, res) => {
    reload();
    const l = STORE.links[user(req).user];
    res.json({ ok: true, bat: !!token, bot: me && me.username, admin: isAdmin(req), daKetNoi: !!l, tgName: l ? (l.tgName || l.username) : '', cprMax: STORE.cfg.cprMax, tuDong: STORE.cfg.on });
  });
  app.post('/api/ads-alert/link', (req, res) => {
    if (!token || !me) return res.json({ ok: false, error: 'Bot cảnh báo chưa bật trên máy chủ.' });
    const code = crypto.randomBytes(12).toString('hex');
    const login = user(req).user;
    commit(s => { s.codes[code] = { user: login, exp: Date.now() + 15 * 60e3 }; });
    res.json({ ok: true, url: `https://t.me/${me.username}?start=${code}` });
  });
  /* ---------- Tắt/bật + đổi ngân sách từ trang Ads (người đăng nhập; cùng kiểm tra quyền với nút Telegram) ----------
     Kế toán bị chặn ở middleware server.js (/api/ads-alert*) và trong loadObjAs. */
  const ctlArgs = b => {
    const k = String(b.k || ''), acc = String(b.acc || ''), id = String(b.id || '');
    return ['c', 's'].includes(k) && /^\d+$/.test(acc) && /^\d+$/.test(id) ? { k, acc, id } : null;
  };
  // Ngân sách hiện tại đọc mới từ Meta → điền sẵn vào ô sửa
  async function ctlInfo(login, q) {
    const a = ctlArgs(q);
    if (!a) return { ok: false, error: 'Sai tham số' };
    try {
      const ctx = await loadObjAs(login, a.k, a.acc, a.id);
      let targets = [], loiNS = '';
      try { targets = await budgetTargets(ctx); } catch (e) { loiNS = metaMsg(e); }
      return { ok: true, ten: ctx.obj.name, camp: ctx.campName, k: a.k, on: ctx.obj.effective_status === 'ACTIVE', step: STORE.cfg.step, maxBudget: STORE.cfg.maxBudget,
        targets: targets.map(t => ({ id: String(t.id), ten: t.ten, budget: t.budget, cbo: !!t.cbo })), loiNS };
    } catch (e) { return { ok: false, error: metaMsg(e) }; }
  }
  // b = { k, acc, id, act: 'off' | 'on' | 'budget', value?: đ/ngày, pct?: ±% }; src: nơi bấm, ghi vào nhật ký
  async function ctlDo(login, b, src) {
    const a = ctlArgs(b);
    if (!a) return { ok: false, error: 'Sai tham số' };
    let ctx, viec = b.act;
    const ten = () => (a.k === 's' ? 'Nhóm ' : '') + ctx.obj.name;
    try {
      reload();
      ctx = await loadObjAs(login, a.k, a.acc, a.id);
      if (b.act === 'off' || b.act === 'on') {
        await fbPost(a.id, { status: b.act === 'off' ? 'PAUSED' : 'ACTIVE' }, ctx.tk);
        viec = (b.act === 'off' ? 'Đã TẮT ' : 'Đã BẬT ') + kindName(a.k);
        addLog({ who: `${ctx.who} (${src})`, camp: a.id, ten: ten(), viec, ok: true });
        return { ok: true, on: b.act === 'on', ten: ctx.obj.name, who: ctx.who };
      }
      if (b.act !== 'budget') return { ok: false, error: 'Sai thao tác' };
      const targets = await budgetTargets(ctx);
      const pct = Number(b.pct), value = Math.round(Number(b.value));
      let newOf;
      if (pct) {
        if (!(pct >= -90 && pct <= 300)) throw new Error('Mức % không hợp lệ.');
        newOf = x => x * (1 + pct / 100); viec = `Ngân sách ${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`;
      } else if (value > 0) {
        if (targets.length > 1) throw new Error(`Camp có ${targets.length} nhóm với ngân sách riêng — đổi theo % hoặc sửa từng nhóm.`);
        newOf = () => value; viec = `Đặt ngân sách ${fmt(value)} đ`;
      } else throw new Error('Nhập số ngân sách.');
      const out = [];
      const html = await setBudgets(targets, newOf, ctx.tk, STORE.cfg.maxBudget, out);
      addLog({ who: `${ctx.who} (${src})`, camp: a.id, ten: ten(), viec, ok: true });
      return { ok: true, budgets: out, html, ten: ctx.obj.name, who: ctx.who };
    } catch (e) {
      if (ctx) addLog({ who: `${ctx.who} (${src})`, camp: a.id, ten: ten(), viec, ok: false, loi: metaMsg(e) });
      return { ok: false, error: metaMsg(e) };
    }
  }
  // AI Ads (ads-ai.js): AI đề xuất ngân sách (người duyệt) + AI dựng camp để TẮT — dùng chung ctlInfo / ctlDo / quyền
  const adsAi = mountAdsAi(app, { express, DATA_DIR, getCampaigns, fbGet, fbPost, tokenForAcc, employeesOfLogin, detectEmployee, accountName,
    ctlInfo, ctlDo, omsToday, recipients: (u, cfg) => { reload(); return recipients(u, cfg); }, say, tg, addLog,
    alertCfg: () => { reload(); return STORE.cfg; }, tax: TAX, publicUrl: PUBLIC_URL, token });
  app.get('/api/ads-alert/ctl', async (req, res) => res.json(await ctlInfo(user(req).user, req.query)));
  app.post('/api/ads-alert/ctl', express.json(), async (req, res) => res.json(await ctlDo(user(req).user, req.body || {}, 'web')));

  /* ---------- Lịch sử thay đổi của 1 chiến dịch (người dùng yêu cầu 30/11/2026, nút 🕘 trang Ads) ----------
     Nguồn: Meta "Lịch sử hoạt động" của TK quảng cáo (act_<acc>/activities, chỉ đọc, ads_read) → mọi thay đổi kể cả làm
     trên Ads Manager: ngân sách, tắt/bật, sửa / tạo quảng cáo, đối tượng… Lọc theo id camp + nhóm + quảng cáo của camp
     (API không lọc được theo camp). Ghép với nhật ký nội bộ STORE.log (thao tác từ trang Ads / Telegram) để biết tài khoản
     dashboard nào bấm. Quyền xem: admin mọi camp, NV camp của mình / team; kế toán bị chặn ở middleware /api/ads-alert*.
     Tên trường extra_data chưa đối chiếu với dữ liệu thật → trả kèm bản gốc (raw). */
  const HIST_ALL_ST = ['ACTIVE', 'PAUSED', 'DELETED', 'ARCHIVED', 'PENDING_REVIEW', 'DISAPPROVED', 'PREAPPROVED',
    'PENDING_BILLING_INFO', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED', 'IN_PROCESS', 'WITH_ISSUES'];
  const histCache = new Map();   // `${acc}|${days}` → { at, list }  (60 giây, đỡ tốn lượt gọi Meta khi mở nhiều camp)
  async function fbPages(ep, params, tk, maxPages = 20) {
    let out = [], after = '';
    for (let i = 0; i < maxPages; i++) {
      const r = await fbGet(ep, after ? { ...params, after } : params, tk);
      out = out.concat(r.data || []);
      after = r.paging && r.paging.next && r.paging.cursors && r.paging.cursors.after;
      if (!after) return { list: out, du: true };
    }
    return { list: out, du: false };
  }
  const histCat = t => /budget|spend_cap/.test(t) ? 'ns'
    : /run_status/.test(t) ? 'tt'
    : /creative|create_ad\b|^create_ad$|ad_review|update_ad_name|update_ad_(link|url)/.test(t) ? 'nd' : 'khac';
  const histVal = x => {
    if (x == null || x === '') return null;
    if (typeof x !== 'object') return String(x);
    for (const k of ['new_value', 'value', 'daily_budget', 'lifetime_budget', 'budget', 'status', 'name'])
      if (x[k] != null && typeof x[k] !== 'object') return String(x[k]);
    return JSON.stringify(x).slice(0, 300);
  };
  // extra_data là chuỗi JSON. Số ID Meta (> 2^53) mất chữ số nếu JSON.parse thẳng → đổi số ≥ 16 chữ số thành chuỗi trước.
  // Hai dạng đã gặp: { old_value, new_value } và { <trường>: { old?, new?, mutation_input? } } (vd campaign_id, 30/11/2026).
  // ten: id → tên camp / nhóm / quảng cáo để hiện tên thay cho số ID.
  function histExtra(s, ten) {
    let ex; try { ex = typeof s === 'string' ? JSON.parse(s.replace(/([:\[,]\s*)(-?\d{16,})(?=\s*[,\]}])/g, '$1"$2"')) : s; } catch { return {}; }
    if (!ex || typeof ex !== 'object' || Array.isArray(ex)) return {};
    const show = v => { const x = histVal(v); return x != null && ten.has(x) ? `${ten.get(x)} (${x})` : x; };
    let ov = ex.old_value, nv = ex.new_value;
    if (ov !== undefined || nv !== undefined) {
      if (ov && typeof ov === 'object' && 'old_value' in ov && nv === undefined) { nv = ov.new_value; ov = ov.old_value; }
      return { cu: show(ov), moi: show(nv) };
    }
    const doi = [];
    for (const [f, v] of Object.entries(ex)) {
      if (!v || typeof v !== 'object' || Array.isArray(v) || !('old' in v || 'new' in v || 'mutation_input' in v)) continue;
      doi.push({ f, cu: show(v.old), moi: show(v.new !== undefined ? v.new : v.mutation_input) });
    }
    return doi.length ? { doi: doi.slice(0, 20) } : {};
  }
  // Link bài: permalink.php (dạng trang_bài ghép thẳng app Facebook hay không mở được — như link "Xem bài" trang Ads)
  const postUrl = st => {
    st = String(st || ''); if (!st) return '';
    const us = st.indexOf('_');
    return us > 0 ? `https://www.facebook.com/permalink.php?story_fbid=${st.slice(us + 1)}&id=${st.slice(0, us)}` : `https://www.facebook.com/${st}`;
  };
  async function histOf(login, q) {
    const acc = String(q.acc || ''), id = String(q.id || '');
    if (!/^\d+$/.test(acc) || !/^\d+$/.test(id)) return { ok: false, error: 'Sai tham số' };
    const days = Math.min(90, Math.max(1, Math.round(Number(q.days)) || 14));
    try {
      const who = employeesOfLogin(login);
      if (!who) throw new Error('Tài khoản dashboard không còn tồn tại.');
      if (who.khongBoGhim) throw new Error('Tài khoản này không xem được lịch sử quảng cáo.');
      const tk = tokenForAcc(acc);
      if (!tk) throw new Error('Không có token cho tài khoản quảng cáo này.');
      const camp = await fbGet(id, { fields: 'id,name,account_id' }, tk);
      if (String(camp.account_id) !== acc) throw new Error('Không thuộc tài khoản quảng cáo này.');
      const nv = detectEmployee(camp.name || '');
      if (who.role !== 'admin' && !(who.employees || []).includes(nv)) throw new Error('Bạn không có quyền xem chiến dịch này.');
      // Nhóm + quảng cáo của camp (cả đã xoá / lưu trữ để còn thấy lịch sử của chúng)
      const kids = async ep => {
        // quảng cáo: kèm link bài viết (creative → story id) + link xem trước để mở được nội dung
        const fields = ep === 'ads' ? 'id,name,preview_shareable_link,creative{effective_object_story_id,object_story_id}' : 'id,name';
        try { return (await fbPages(`${id}/${ep}`, { fields, limit: 500, effective_status: HIST_ALL_ST }, tk, 5)).list; }
        catch { return (await fbPages(`${id}/${ep}`, { fields, limit: 500 }, tk, 5).catch(() => ({ list: [] }))).list; }
      };
      const [sets, ads] = await Promise.all([kids('adsets'), kids('ads')]);
      const kind = new Map([[id, 'camp'], ...sets.map(s => [String(s.id), 'nhom']), ...ads.map(a => [String(a.id), 'qc'])]);
      const ten = new Map([[id, camp.name], ...sets.map(s => [String(s.id), s.name]), ...ads.map(a => [String(a.id), a.name])]);
      const adLink = new Map(ads.map(a => {
        const st = a.creative && (a.creative.effective_object_story_id || a.creative.object_story_id);
        return [String(a.id), { bai: postUrl(st), xem: a.preview_shareable_link || '' }];
      }));
      const key = `${acc}|${days}`;
      let hit = histCache.get(key);
      if (!hit || Date.now() - hit.at > 60e3) {
        const now = Math.floor(Date.now() / 1000);
        const r = await fbPages(`act_${acc}/activities`, {
          fields: 'event_time,event_type,translated_event_type,actor_name,application_name,object_id,object_name,object_type,extra_data',
          since: String(now - days * 86400), until: String(now), limit: 500,
        }, tk);
        hit = { at: Date.now(), list: r.list, du: r.du };
        histCache.set(key, hit);
        if (histCache.size > 50) histCache.delete(histCache.keys().next().value);
      }
      reload();
      const dash = (STORE.log || []).filter(l => kind.has(String(l.camp)) && l.ok);
      const items = hit.list.filter(e => kind.has(String(e.object_id))).map(e => {
        const t = Date.parse(e.event_time);
        const d = dash.find(l => String(l.camp) === String(e.object_id) && Math.abs(Date.parse(l.at) - t) < 5 * 60e3);
        return {
          at: t, loai: histCat(String(e.event_type || '')), su_kien: e.translated_event_type || e.event_type, ma: e.event_type,
          cap: kind.get(String(e.object_id)), ten: e.object_name || '', ai: e.actor_name || '', app: e.application_name || '',
          qua: d ? `${d.who}: ${d.viec}` : '', ...histExtra(e.extra_data, ten), ...(adLink.get(String(e.object_id)) || {}),
          raw: typeof e.extra_data === 'string' ? e.extra_data.slice(0, 1500) : '',
        };
      });
      // Thao tác từ dashboard mà Meta chưa trả về (Meta ghi lịch sử có thể trễ) → vẫn hiện
      const since = Date.now() - days * 864e5;
      for (const l of dash) {
        const t = Date.parse(l.at);
        if (t < since || items.some(i => i.qua && i.qua.startsWith(l.who) && Math.abs(i.at - t) < 5 * 60e3)) continue;
        items.push({ at: t, loai: /ngân sách/i.test(l.viec) ? 'ns' : /TẮT|BẬT/.test(l.viec) ? 'tt' : 'khac', su_kien: l.viec,
          cap: kind.get(String(l.camp)), ten: l.ten, ai: '', app: '', qua: l.who, chiDash: true });
      }
      // Đổi creative / bài viết của quảng cáo: (1) dashboard tự ghi mỗi lần đọc trang Ads (có từ 30/11/2026),
      // (2) sự kiện Meta có trường creative (id cũ → mới) → tra creative ra bài viết. Kèm tên trang của bài để thấy
      // bài nằm ở trang khác (bài ngoài). Bài cũ đọc thử nội dung; không đọc được thì có thể đã bị xoá / không có quyền.
      const crHist = adCreativeHist(ads.map(a => String(a.id)));
      for (const [adId, h] of Object.entries(crHist)) {
        for (let i = 1; i < h.length; i++) {
          if (h[i].at < since) continue;
          items.push({ at: h[i].at, loai: 'nd', su_kien: 'Đổi nội dung quảng cáo (dashboard phát hiện)', cap: 'qc', ten: ten.get(adId) || adId,
            ai: '', app: '', qua: '', chiDash: true, phatHien: true,
            bc: { cu: { cr: h[i - 1].c, s: h[i - 1].s }, moi: { cr: h[i].c, s: h[i].s } }, ...(adLink.get(adId) || {}) });
        }
      }
      for (const it of items) {
        const cr = (it.doi || []).find(x => /creative/i.test(x.f) && /^\d+/.test(String(x.cu || x.moi || '')));
        if (cr) it.bc = { cu: { cr: String(cr.cu || '').match(/^\d+/)?.[0] || '' }, moi: { cr: String(cr.moi || '').match(/^\d+/)?.[0] || '' } };
      }
      const bcs = items.filter(i => i.bc).slice(0, 30);
      const crIds = [...new Set(bcs.flatMap(i => [i.bc.cu, i.bc.moi]).filter(x => x.cr && !x.s).map(x => x.cr))].slice(0, 30);
      const crSt = {};
      await Promise.all(crIds.map(c => fbGet(c, { fields: 'effective_object_story_id,object_story_id' }, tk)
        .then(r => { crSt[c] = r.effective_object_story_id || r.object_story_id || ''; }).catch(() => {})));
      for (const i of bcs) for (const x of [i.bc.cu, i.bc.moi]) if (!x.s && crSt[x.cr]) x.s = crSt[x.cr];
      const pages = [...new Set(bcs.flatMap(i => [i.bc.cu.s, i.bc.moi.s]).filter(Boolean).map(st => String(st).split('_')[0]))].slice(0, 20);
      const pageName = {};
      await Promise.all(pages.map(pg => fbGet(pg, { fields: 'name' }, tk).then(r => { pageName[pg] = r.name || ''; }).catch(() => {})));
      const posts = [...new Set(bcs.map(i => i.bc.cu.s).filter(Boolean))].slice(0, 15);
      const postInfo = {};
      await Promise.all(posts.map(st => fbGet(st, { fields: 'message,created_time' }, tk)
        .then(r => { postInfo[st] = { msg: String(r.message || '').slice(0, 200), tao: r.created_time || '' }; })
        .catch(e => { postInfo[st] = { loi: metaMsg(e).slice(0, 160) }; })));
      for (const i of bcs) for (const x of [i.bc.cu, i.bc.moi]) {
        if (!x.s) continue;
        const pg = String(x.s).split('_')[0];
        x.link = postUrl(x.s); x.trang = pageName[pg] || pg;
        if (postInfo[x.s]) Object.assign(x, postInfo[x.s]);
      }
      for (const i of bcs) {
        const a = String(i.bc.cu.s || '').split('_')[0], b = String(i.bc.moi.s || '').split('_')[0];
        if (a && b && a !== b) i.bc.khacTrang = true;
      }
      items.sort((a, b) => b.at - a.at);
      return { ok: true, ten: camp.name, days, du: hit.du, items };
    } catch (e) { return { ok: false, error: metaMsg(e) }; }
  }
  app.get('/api/ads-alert/history', async (req, res) => res.json(await histOf(user(req).user, req.query)));

  /* ---------- Hẹn giờ thay đổi ngân sách (người dùng yêu cầu 13/11/2026) ----------
     Người dùng chọn ngân sách/ngày mới + thời điểm (giờ VN) → tới giờ máy chủ đặt ngân sách đó qua ctlDo (đọc lại Meta,
     kiểm tra quyền của người hẹn như lúc bấm tay) rồi nhắn kết quả vào Telegram của người hẹn (nếu đã kết nối).
     Đặt từ trang Ads (hộp ✏️) hoặc Mini App Telegram (nút ⏰ trên tin "đang rẻ", hoặc ✏️ → Hẹn giờ).
     Lưu STORE.sched[sid] = { sid, k, acc, id, ten, camp, nv, value, at (ms), login, src, status: cho | dang | xong | loi | huy, … }.
     Chạy: mỗi phút, mục tới giờ được "giành" trong commit (cho → dang) nên nhiều tiến trình không chạy trùng.
     Chỉ 1 ngân sách (camp CBO / nhóm có NS riêng / nhóm CBO → NS chiến dịch); camp ABO nhiều nhóm thì hẹn từng nhóm. */
  const SCHED_MAX_DAYS = 7, SCHED_LATE_MIN = 60;
  const parseVnTime = s => {
    const m = String(s || '').match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/);
    const t = m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:00+07:00`) : NaN;
    return Number.isFinite(t) ? t : null;
  };
  const vnTime = ms => { const d = new Date(ms + 7 * 3600e3).toISOString(); return `${d.slice(11, 16)} ${d.slice(8, 10)}/${d.slice(5, 7)}`; };
  function schedVisible(login, x) {
    const who = employeesOfLogin(login);
    if (!who || who.khongBoGhim) return false;
    return who.role === 'admin' || x.login === login || (who.employees || []).includes(x.nv);
  }
  const schedOut = x => ({ sid: x.sid, k: x.k, acc: x.acc, id: x.id, ten: x.ten, camp: x.camp, nv: x.nv, value: x.value, at: x.at, gio: vnTime(x.at),
    login: x.login, status: x.status, cu: x.cu, moi: x.moi, loi: x.loi, doneAt: x.doneAt, huyBy: x.huyBy });
  async function schedAdd(login, b, src) {
    const a = ctlArgs(b);
    if (!a) return { ok: false, error: 'Sai tham số' };
    const value = Math.round(Number(b.value)), at = parseVnTime(b.at), now = Date.now();
    if (!(value > 0)) return { ok: false, error: 'Nhập ngân sách mới.' };
    if (!at) return { ok: false, error: 'Chọn thời gian thay đổi.' };
    if (at < now + 60e3) return { ok: false, error: 'Thời gian phải sau hiện tại ít nhất 1 phút.' };
    if (at > now + SCHED_MAX_DAYS * 864e5) return { ok: false, error: `Chỉ hẹn trong vòng ${SCHED_MAX_DAYS} ngày.` };
    try {
      reload();
      const ctx = await loadObjAs(login, a.k, a.acc, a.id);
      const targets = await budgetTargets(ctx);
      if (targets.length > 1) throw new Error(`Camp có ${targets.length} nhóm với ngân sách riêng — hẹn giờ cho từng nhóm.`);
      if (value > STORE.cfg.maxBudget) throw new Error(`Ngân sách ${fmt(value)} đ vượt mức tối đa ${fmt(STORE.cfg.maxBudget)} đ/ngày.`);
      const x = { sid: crypto.randomBytes(6).toString('hex'), ...a, ten: (a.k === 's' ? 'Nhóm ' : '') + ctx.obj.name, camp: ctx.campName,
        nv: detectEmployee(ctx.campName || ''), muc: targets[0].ten, cuLucHen: targets[0].budget, value, at, login, src, status: 'cho', createdAt: now };
      const r = commit(s => {
        s.sched ||= {};
        if (Object.values(s.sched).filter(y => y.status === 'cho' && y.id === a.id).length >= 10) return false;
        s.sched[x.sid] = x;
      });
      if (r === false) throw new Error('Camp / nhóm này đã có 10 lịch đang chờ — huỷ bớt trước.');
      addLog({ who: `${login} (${src})`, camp: a.id, ten: x.ten, viec: `Hẹn ${vnTime(at)} đổi NS → ${fmt(value)} đ`, ok: true });
      return { ok: true, item: schedOut(x) };
    } catch (e) { return { ok: false, error: metaMsg(e) }; }
  }
  // Lịch đang chờ + lịch đã chạy / huỷ trong 24 giờ qua mà người này được xem; q.id: chỉ của camp / nhóm đó
  function schedList(login, q = {}) {
    reload();
    const now = Date.now();
    const list = Object.values(STORE.sched || {})
      .filter(x => (x.status === 'cho' || x.status === 'dang' || (x.doneAt || x.at) > now - 864e5) && (!q.id || x.id === String(q.id)) && schedVisible(login, x))
      .sort((a, b) => a.at - b.at).map(schedOut);
    return { ok: true, list };
  }
  function schedCancel(login, sid) {
    const r = commit(s => {
      const x = (s.sched || {})[String(sid || '')];
      if (!x) return 'Không tìm thấy lịch.';
      if (!schedVisible(login, x)) return 'Bạn không có quyền với lịch này.';
      if (x.status !== 'cho') return 'Lịch đã chạy hoặc đã huỷ.';
      x.status = 'huy'; x.huyBy = login; x.doneAt = Date.now();
      return { ten: x.ten, at: x.at, value: x.value };
    });
    if (typeof r === 'string') return { ok: false, error: r };
    addLog({ who: login, camp: '', ten: r.ten, viec: `Huỷ hẹn ${vnTime(r.at)} đổi NS → ${fmt(r.value)} đ`, ok: true });
    return { ok: true };
  }
  async function schedRun() {
    const now = Date.now();
    const due = commit(s => {
      const out = [];
      let changed = false;
      for (const [sid, x] of Object.entries(s.sched || {})) {
        if (x.status === 'cho' && x.at <= now) {
          if (now - x.at > SCHED_LATE_MIN * 60e3) { x.status = 'loi'; x.loi = `Máy chủ không chạy được đúng giờ (trễ quá ${SCHED_LATE_MIN} phút) — chưa đổi ngân sách.`; x.doneAt = now; out.push({ ...x, late: true }); }
          else { x.status = 'dang'; x.pid = process.pid; x.claimAt = now; out.push({ ...x }); }
          changed = true;
        } else if (x.status === 'dang' && now - (x.claimAt || 0) > 10 * 60e3) { x.status = 'loi'; x.loi = 'Không rõ kết quả (tiến trình bị dừng giữa chừng) — kiểm tra lại trên Meta.'; x.doneAt = now; changed = true; }
        else if (x.status !== 'cho' && x.status !== 'dang' && (x.doneAt || x.at) < now - 3 * 864e5) { delete s.sched[sid]; changed = true; }
      }
      return changed ? out : false;
    }) || [];
    for (const x of due) {
      const r = x.late ? { ok: false, error: x.loi } : await ctlDo(x.login, { k: x.k, acc: x.acc, id: x.id, act: 'budget', value: x.value }, 'hẹn giờ');
      const b = r.ok && r.budgets && r.budgets[0];
      if (!x.late) commit(s => {
        const y = (s.sched || {})[x.sid];
        if (!y) return false;
        Object.assign(y, r.ok ? { status: 'xong', cu: b ? b.cu : null, moi: b ? b.moi : x.value } : { status: 'loi', loi: r.error }, { doneAt: Date.now() });
      });
      const l = (STORE.links || {})[x.login];
      if (!l || !l.chatId || !token) continue;
      const head = `<b>${esc(x.ten)}</b>` + (x.k === 's' ? `\n<i>Chiến dịch ${esc(x.camp)}</i>` : '');
      const text = r.ok
        ? `⏰ <b>Đã đổi ngân sách theo hẹn giờ</b> (${vnTime(x.at)})\n${head}\n${r.html}`
        : `⚠️ <b>Không đổi được ngân sách theo hẹn giờ</b> (${vnTime(x.at)} → ${fmt(x.value)} đ)\n${head}\n${esc(r.error)}`;
      say(l.chatId, text).catch(() => {});
    }
  }
  setInterval(() => schedRun().catch(e => console.error('[ADSALERT] hẹn giờ lỗi:', e.message)), 60e3).unref?.();

  app.get('/api/ads-alert/sched', (req, res) => res.json(schedList(user(req).user, req.query)));
  app.post('/api/ads-alert/sched', express.json(), async (req, res) => res.json(await schedAdd(user(req).user, req.body || {}, 'web')));
  app.post('/api/ads-alert/sched/cancel', express.json(), (req, res) => res.json(schedCancel(user(req).user, (req.body || {}).sid)));

  /* ---------- Mini App Telegram: sửa ngân sách trong khung mở từ nút ✏️ (không cần đăng nhập dashboard) ----------
     Trang /tg-ads/app (tg-ads-app.html) gửi initData Telegram ở header X-Tg-Init; máy chủ kiểm chữ ký bằng token bot
     (HMAC "WebAppData") → user.id → tài khoản đã kết nối → cùng quyền như nút trên tin. /tg-ads/* loại trừ khỏi đăng nhập. */
  function tgUserFromInit(initData) {
    if (!token || !initData) return null;
    const q = new URLSearchParams(initData);
    const hash = q.get('hash');
    if (!hash) return null;
    q.delete('hash');
    const dcs = [...q.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
    const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
    const calc = crypto.createHmac('sha256', secret).update(dcs).digest('hex');
    if (calc.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(calc), Buffer.from(hash))) return null;
    if (Date.now() / 1000 - Number(q.get('auth_date') || 0) > 24 * 3600) return null;   // initData quá 24 giờ
    try { return JSON.parse(q.get('user') || 'null'); } catch { return null; }
  }
  function tgLogin(req) {
    const u = tgUserFromInit(req.get('x-tg-init'));
    if (!u) return { error: 'Không xác thực được Telegram — mở lại từ nút ✏️ trên tin của bot.' };
    reload();
    const link = userOfTg(u.id);
    if (!link) return { error: 'Telegram này chưa kết nối tài khoản dashboard (trang Cảnh báo Telegram).' };
    return { login: link[0], chatId: link[1].chatId };
  }
  const APP_FILE = fileURLToPath(new URL('./tg-ads-app.html', import.meta.url));
  app.get('/tg-ads/app', (req, res) => { res.set('Cache-Control', 'no-store'); res.sendFile(APP_FILE); });
  app.get('/tg-ads/api/ctl', async (req, res) => {
    const t = tgLogin(req);
    res.json(t.error ? { ok: false, error: t.error } : await ctlInfo(t.login, req.query));
  });
  app.post('/tg-ads/api/ctl', express.json(), async (req, res) => {
    const t = tgLogin(req);
    if (t.error) return res.json({ ok: false, error: t.error });
    const r = await ctlDo(t.login, req.body || {}, 'tele');
    // Ghi lại trong khung chat để còn dấu vết (khung Mini App đóng là mất)
    if (r.ok && r.html) say(t.chatId, `💰 <b>${esc(r.ten)}</b>\n${r.html}\n(${esc(r.who)} lúc ${hhmm()})`).catch(() => {});
    res.json(r);
  });

  // Hẹn giờ thay đổi ngân sách từ Mini App (nút ⏰ trên tin "đang rẻ" / ✏️ → Hẹn giờ)
  app.get('/tg-ads/api/sched', (req, res) => {
    const t = tgLogin(req);
    res.json(t.error ? { ok: false, error: t.error } : schedList(t.login, req.query));
  });
  app.post('/tg-ads/api/sched', express.json(), async (req, res) => {
    const t = tgLogin(req);
    if (t.error) return res.json({ ok: false, error: t.error });
    const r = await schedAdd(t.login, req.body || {}, 'tele');
    if (r.ok) say(t.chatId, `⏰ <b>Đã hẹn giờ thay đổi ngân sách</b>\n<b>${esc(r.item.ten)}</b>\nLúc <b>${r.item.gio}</b> → <b>${fmt(r.item.value)} đ</b>/ngày\n(${esc(t.login)} đặt lúc ${hhmm()}; huỷ ở nút ⏰ hoặc trang Ads)`).catch(() => {});
    res.json(r);
  });
  app.post('/tg-ads/api/sched/cancel', express.json(), (req, res) => {
    const t = tgLogin(req);
    res.json(t.error ? { ok: false, error: t.error } : schedCancel(t.login, (req.body || {}).sid));
  });

  app.post('/api/ads-alert/unlink', (req, res) => {
    const login = user(req).user;
    commit(s => { if (!s.links[login]) return false; delete s.links[login]; });
    res.json({ ok: true });
  });

  // Admin: cài đặt, người đã kết nối, lượt chạy gần nhất, nhật ký; ?perm=1 kiểm tra quyền token Meta
  app.get('/api/ads-alert', async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ ok: false });
    reload();
    const out = {
      ok: true, bat: !!token, bot: me && me.username, cfg: STORE.cfg, lastRun: STORE.lastRun, log: STORE.log,
      links: Object.entries(STORE.links).map(([login, l]) => {
        const w = employeesOfLogin(login);
        return { login, tgName: l.tgName || l.username, at: l.at, role: w && w.role, nv: w ? w.employees : [] };
      }),
    };
    if (req.query.perm === '1') out.perm = await tokenPerms();
    res.json(out);
  });
  app.post('/api/ads-alert/cfg', express.json(), (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ ok: false });
    const b = req.body || {};
    const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : undefined; };
    const patch = {
      on: typeof b.on === 'boolean' ? b.on : undefined,
      adminAll: typeof b.adminAll === 'boolean' ? b.adminAll : undefined,
      cprMax: num(b.cprMax, 0, 1e9),
      tiers: Array.isArray(b.tiers) ? (() => {
        const t = b.tiers.map(x => ({ from: num(x && x.from, 0, 1e10), every: num(x && x.every, 10, 720) })).filter(x => x.from !== undefined && x.every !== undefined);
        if (!t.some(x => x.from === 0)) t.push({ from: 0, every: 60 });
        return [...new Map(t.map(x => [x.from, x])).values()].sort((a, b) => a.from - b.from).slice(0, 6);
      })() : undefined,
      fromHour: num(b.fromHour, 0, 23), toHour: num(b.toHour, 1, 24),
      step: num(b.step, 5, 100), maxBudget: num(b.maxBudget, 10000, 1e10),
      offAt: num(b.offAt, 0, 1e9), autoOffAt: num(b.autoOffAt, 0, 1e9), noAdidAt: num(b.noAdidAt, 0, 1e9), lowCpa: num(b.lowCpa, 0, 1e9), lowEveryMin: num(b.lowEveryMin, 10, 1440),
      byProduct: b.byProduct && typeof b.byProduct === 'object' ? (() => {
        const out = {};
        for (const [id, o] of Object.entries(b.byProduct).slice(0, 300)) {
          if (!/^\d+$/.test(id) || !o || typeof o !== 'object') continue;
          const r = { ten: String(o.ten || '').slice(0, 200), kw: String(o.kw || '').slice(0, 300) };
          for (const k of SP_KEYS) r[k] = o[k] === '' || o[k] == null ? null : (num(o[k], 0, 1e9) ?? null);
          out[id] = r;
        }
        return out;
      })() : undefined,
      reAlert: Array.isArray(b.reAlert) ? [...new Set(b.reAlert.map(Number).filter(v => Number.isFinite(v) && v > 0).map(Math.round))].sort((x, y) => x - y).slice(0, 6) : undefined,
    };
    commit(s => { s.cfg = { ...CFG_DEFAULT, ...s.cfg }; for (const [k, v] of Object.entries(patch)) if (v !== undefined) s.cfg[k] = v; });
    res.json({ ok: true, cfg: STORE.cfg });
  });
  // Danh sách SP OMS cho ô tìm sản phẩm (ngưỡng riêng)
  app.get('/api/ads-alert/products', async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ ok: false });
    if (typeof global.__omsProductList !== 'function') return res.json({ ok: false, error: 'OMS chưa nạp' });
    try { res.json({ ok: true, list: (await global.__omsProductList()).map(p => ({ id: String(p.id), ma: p.ma_sp || '', ten: p.ten_sp })) }); }
    catch (e) { res.json({ ok: false, error: e.message }); }
  });
  // Xem trước camp đang đắt (không gửi). ?send=1: kiểm tra + gửi ngay (bỏ qua giờ / lượt).
  app.get('/api/ads-alert/check', async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ ok: false });
    try { res.json({ ok: true, ...(await check({ send: req.query.send === '1' })) }); }
    catch (e) { res.json({ ok: false, error: e.message }); }
  });

  // Quyền của từng token Meta: cần ads_management để tắt/bật/đổi ngân sách. Kèm tên biến .env, tên tự đặt
  // (TOKEN_n_NAME), chủ token trên Facebook và tên BM của các TK quảng cáo để biết token nào là của BM nào.
  async function tokenPerms() {
    const out = [];
    for (const { token: tk, accounts, key, label } of tokenForAcc.sources()) {
      const row = { bien: key, ten: label, taiKhoan: accounts.map(a => `${accountName(a)} (${a})`) };
      try {
        const [owner, r] = await Promise.all([
          fbGet('me', { fields: 'id,name' }, tk).catch(() => ({})),
          fbGet('me/permissions', {}, tk),
        ]);
        const granted = (r.data || []).filter(p => p.status === 'granted').map(p => p.permission);
        out.push({ ...row, chu: owner.name || '', adsManagement: granted.includes('ads_management'), quyen: granted });
      } catch (e) { out.push({ ...row, loi: e.message }); }
    }
    return out;
  }

  if (!token) { console.log('[ADSALERT] chưa khai TELEGRAM_ADS_ALERT_BOT_TOKEN → tắt bot cảnh báo camp'); return; }
  (async () => {
    const g = await tg('getMe');
    if (g.ok) me = g.result;
    const url = PUBLIC_URL + '/tg-ads/webhook';
    const w = await tg('setWebhook', { url, secret_token: SECRET, allowed_updates: ['message', 'callback_query'] });
    console.log('[ADSALERT] bot', me ? '@' + me.username : '?', '— webhook', w.ok ? 'OK' : 'lỗi: ' + w.description);
  })().catch(e => console.error('[ADSALERT] khởi động lỗi:', e.message));
}
