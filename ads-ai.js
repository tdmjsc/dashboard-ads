// ads-ai.js — AI ADS (người dùng yêu cầu 18/12/2026, đang ở giai đoạn TEST)
//
//  1. AI đề xuất tăng / giảm ngân sách, NGƯỜI DUYỆT mới đổi (người dùng chọn): AI đọc chi tiêu (sau thuế) + đơn OMS hôm nay
//     và hôm qua của từng "ngân sách" (nhóm có ngân sách riêng; camp CBO tính cả camp) → đề xuất ±% kèm lý do. Đề xuất lưu
//     ở DATA_DIR/ads-ai.json, duyệt ở trang /ads-ai.html hoặc nút trên Telegram (bot cảnh báo Ads, `ai|ok|<id>` / `ai|bo|<id>`).
//     Duyệt = `ctlDo` của ads-alert.js (đọc lại Meta, kiểm tra quyền theo tên NV trong tên camp, chặn > maxBudget). Ngân sách
//     trên Meta đã đổi > 5% so với lúc AI đề xuất → từ chối (chạy AI lại). Đề xuất hết hạn sau HAN_PHUT.
//     Tự chạy theo giờ trong cài đặt (mặc định TẮT) → gửi Telegram cho NV + lead (+ admin khi adminAll).
//  2. AI dựng camp từ mô tả, để TẮT (người dùng chọn): người dùng chọn TK quảng cáo + CAMP MẪU (lấy mục tiêu, pixel,
//     tối ưu, đối tượng, bài viết) + gõ mô tả → AI lập kế hoạch (tên camp, các nhóm: ngân sách, tuổi, giới tính, sở thích)
//     → người dùng sửa / xem → tạo trên Meta: chiến dịch + nhóm + quảng cáo đều PAUSED. Lỗi giữa chừng → xoá camp vừa tạo.
//  AI = Claude (ai-claude.js) khi máy chủ có ANTHROPIC_API_KEY; không thì hàm dùng chung `global.__aiGoi` (Công Việc → Cài đặt → AI).
//  3. Nhân viên AI tự lái (ads-ai-tu-lai.js, chỉ admin): xem file đó.
//  CHƯA chạy với Meta / AI thật.

import path from 'node:path';
import crypto from 'node:crypto';
import { jsonStore } from './json-store.js';
import { goiClaude, claudeCoKey, claudeInfo } from './ai-claude.js';
import { mountTuLai } from './ads-ai-tu-lai.js';

export const HAN_PHUT = 180;              // đề xuất ngân sách hết hạn sau … phút
export const CFG_AI = {
  on: false,                              // tự chạy theo giờ
  gio: ['10:00', '14:00', '18:00'],       // giờ VN tự chạy
  maxPct: 30,                             // AI đề xuất tối đa ±…% mỗi lần
  minSpend: 50000,                        // chỉ xét ngân sách đã chi hôm nay ≥ … đ (sau thuế) hoặc hôm qua có chi
  maxUnits: 40,                           // tối đa … ngân sách / lần gọi AI (chi nhiều nhất trước)
};

const fmt = n => Math.round(Number(n) || 0).toLocaleString('vi-VN');
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const vnNow = () => new Date(Date.now() + 7 * 3600e3);
const vnDay = (off = 0) => new Date(Date.now() + 7 * 3600e3 + off * 86400e3).toISOString().slice(0, 10);
const hhmm = () => vnNow().toISOString().slice(11, 16);
const round1k = v => Math.round(v / 1000) * 1000;

/* ---------- Hàm thuần (có test) ---------- */

// "Ngân sách" được AI xét: nhóm có ngân sách ngày riêng (k='s'); camp không có nhóm nào có ngân sách riêng (CBO) → cả camp (k='c').
// camps: dữ liệu trang Ads (getCampaigns), oms: { c: {campId: đơn}, s: {adsetId: đơn} } | null, tax: 1 + QC_TAX.
export function unitsNganSach(camps, oms, tax) {
  const out = [];
  const don = (k, id) => (oms ? ((k === 's' ? oms.s : oms.c)[String(id)] || 0) : 0);
  for (const c of camps || []) {
    if (!c.on) continue;
    const sets = c.adsets || [];
    const own = sets.filter(a => a.on && a.budget > 0);
    const base = { acc: String(c.acc), accName: c.accName || '', employee: c.employee, camp: c.name, campId: String(c.id), obj: c.obj };
    if (own.length) {
      for (const a of own) {
        const d = sets.length === 1 ? Math.max(don('c', c.id), don('s', a.id)) : don('s', a.id);
        out.push({ ...base, k: 's', id: String(a.id), ten: a.name, budget: a.budget, spend: Math.round((a.spent || 0) * tax), don: d, meta: a.results || 0 });
      }
    } else if (c.budget > 0) {
      const spent = (c.daily || []).reduce((t, x) => t + (x.spent || 0), 0);
      const meta = (c.daily || []).reduce((t, x) => t + (x.results || 0), 0);
      out.push({ ...base, k: 'c', id: String(c.id), ten: c.name, budget: c.budget, spend: Math.round(spent * tax), don: don('c', c.id), meta });
    }
  }
  return out;
}

// Chuẩn hoá trả lời của AI cho đề xuất ngân sách: chỉ giữ mã có trong danh sách, hành động tăng / giảm, kẹp ±maxPct,
// ngân sách mới làm tròn nghìn, không vượt maxBudget, tối thiểu 50k. Trả [{ u, pct, moi, lyDo }].
export function chuanHoaDeXuat(ai, units, { maxPct = 30, maxBudget = 20000000 } = {}) {
  const arr = Array.isArray(ai) ? ai : Array.isArray(ai && ai.de_xuat) ? ai.de_xuat : [];
  const out = [], seen = new Set();
  for (const x of arr) {
    const i = Number(x && x.ma);
    const u = Number.isInteger(i) ? units[i] : null;
    if (!u || seen.has(i)) continue;
    const hd = String(x.hanh_dong || '').toLowerCase();
    let pct = Math.abs(Number(x.pct) || 0);
    if (!/^(tang|giam|tăng|giảm)$/.test(hd) || !pct) continue;
    pct = Math.min(pct, maxPct);
    if (/^gi/.test(hd)) pct = -pct;
    let moi = round1k(u.budget * (1 + pct / 100));
    moi = Math.max(50000, Math.min(moi, maxBudget));
    if (moi === u.budget) continue;
    seen.add(i);
    out.push({ u, pct: Math.round((moi / u.budget - 1) * 100), moi, lyDo: String(x.ly_do || x.lyDo || '').slice(0, 400) });
  }
  return out;
}

// Ô "Bài viết": id bài dạng <trang>_<bài>, link permalink.php?story_fbid=&id=, link /<trang>/posts/<bài> (số),
// hoặc id quảng cáo (chỉ số) → lấy creative của quảng cáo đó. Trả { story } | { adId } | { loi } | null (để trống).
export function parseBai(s) {
  const t = String(s || '').trim();
  if (!t) return null;
  let m = t.match(/^(\d{5,})_(\d{5,})$/);
  if (m) return { story: `${m[1]}_${m[2]}` };
  m = t.match(/story_fbid=(\d+)/); const m2 = t.match(/[?&]id=(\d+)/);
  if (m && m2) return { story: `${m2[1]}_${m[1]}` };
  m = t.match(/facebook\.com\/(\d{5,})\/(?:posts|videos)\/(\d{5,})/);
  if (m) return { story: `${m[1]}_${m[2]}` };
  if (/^\d{6,}$/.test(t)) return { adId: t };
  if (/pfbid/i.test(t)) return { loi: 'Link dạng pfbid… không đọc được id bài. Dán link permalink có số (story_fbid=…&id=…), id <trang>_<bài> hoặc ID quảng cáo đang dùng bài đó.' };
  return { loi: 'Không đọc được bài viết. Dán id <trang>_<bài>, link permalink.php?story_fbid=…&id=…, hoặc ID quảng cáo.' };
}

// Chuẩn hoá kế hoạch camp AI trả: tên camp, 1–5 nhóm (ngân sách 50k – maxBudget, tuổi 18–65, giới tính, sở thích ≤ 10).
export function chuanHoaKeHoach(p, { maxBudget = 20000000, nganSachMacDinh = 200000 } = {}) {
  const o = p && typeof p === 'object' ? p : {};
  const nhom = (Array.isArray(o.nhom) ? o.nhom : []).slice(0, 5).map((n, i) => {
    let a = Math.round(Number(n.tuoi_min) || 18), b = Math.round(Number(n.tuoi_max) || 65);
    a = Math.min(65, Math.max(18, a)); b = Math.min(65, Math.max(18, b)); if (a > b) [a, b] = [b, a];
    const g = String(n.gioi_tinh || '').toLowerCase();
    const gioi = /^(nam|male|1)$/.test(g) ? 'nam' : /^(nu|nữ|female|2)$/.test(g) ? 'nu' : 'all';
    let ns = round1k(Number(n.ngan_sach) || nganSachMacDinh);
    ns = Math.max(50000, Math.min(ns, maxBudget));
    const st = (Array.isArray(n.so_thich) ? n.so_thich : String(n.so_thich || '').split(/[,;\n]/))
      .map(x => String(x).trim()).filter(Boolean).slice(0, 10);
    // giu: giữ nguyên đối tượng của nhóm mẫu (tuổi / giới tính / sở thích bỏ qua) — mặc định khi lên camp không qua AI
    return { ten: String(n.ten || `Nhóm ${i + 1}`).trim().slice(0, 200), ngan_sach: ns, tuoi_min: a, tuoi_max: b, gioi_tinh: gioi, so_thich: st, giu: !!n.giu };
  });
  if (!nhom.length) nhom.push({ ten: 'Nhóm 1', ngan_sach: round1k(nganSachMacDinh), tuoi_min: 18, tuoi_max: 65, gioi_tinh: 'all', so_thich: [], giu: false });
  return { ten_camp: String(o.ten_camp || '').trim().slice(0, 250), nhom, ghi_chu: String(o.ghi_chu || '').slice(0, 600) };
}

// Ghép tiền tố tên camp mẫu (mã NV / tên NV, vd "TD5 - Ánh - ") khi tên AI đặt không nhận ra NV
export function tienToMau(tenMau) {
  const parts = String(tenMau || '').split(/\s+-\s+/);
  return parts.length >= 3 ? parts.slice(0, 2).join(' - ') + ' - ' : '';
}

/* ---------- Gắn vào ads-alert.js ---------- */
export function mountAdsAi(app, {
  express, DATA_DIR, getCampaigns, fbGet, fbPost, tokenForAcc, employeesOfLogin, detectEmployee, accountName,
  ctlInfo, ctlDo, omsToday, recipients, say, tg, addLog, alertCfg, tax, publicUrl, token,
}) {
  const db = jsonStore(path.join(DATA_DIR, 'ads-ai.json'), () => ({ cfg: { ...CFG_AI }, de: {}, moc: {}, camps: [] }), { tag: 'ADSAI' });
  const read = () => { const s = db.read(); s.cfg = { ...CFG_AI, ...(s.cfg || {}) }; s.de ||= {}; s.moc ||= {}; s.camps ||= []; return s; };
  const commit = fn => db.commit(s => { s.cfg = { ...CFG_AI, ...(s.cfg || {}) }; s.de ||= {}; s.moc ||= {}; s.camps ||= []; return fn(s); }).out;

  const user = req => (req.session && req.session.user) || {};
  const whoOf = login => {
    const w = employeesOfLogin(login);
    if (!w) throw new Error('Tài khoản dashboard không còn tồn tại.');
    if (w.khongBoGhim) throw new Error('Kế toán không dùng mục này.');
    if (!['admin', 'viewer'].includes(w.role)) throw new Error('Tài khoản này không được sửa quảng cáo.');
    return w;
  };
  const thay = (w, nv) => w.role === 'admin' || (w.employees || []).includes(nv);
  // Claude khi có ANTHROPIC_API_KEY (kết quả theo schema), không thì AI ở Cài đặt Công Việc (JSON tự do)
  const aiJson = async (system, prompt, schema, maxTokens) => {
    if (claudeCoKey()) return (await goiClaude({ system, prompt, schema, effort: 'high' })).data;
    if (typeof global.__aiGoi !== 'function') throw new Error('Chưa có ANTHROPIC_API_KEY và module AI (Công Việc) chưa nạp.');
    return global.__aiGoi([{ role: 'system', content: system }, { role: 'user', content: prompt }], { json: true, maxTokens });
  };
  const S_DE_XUAT = { type: 'object', additionalProperties: false, required: ['de_xuat'], properties: { de_xuat: { type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['ma', 'hanh_dong', 'pct', 'ly_do'], properties: {
      ma: { type: 'integer' }, hanh_dong: { type: 'string', enum: ['tang', 'giam'] }, pct: { type: 'number' }, ly_do: { type: 'string' } } } } } };
  const S_KE_HOACH = { type: 'object', additionalProperties: false, required: ['ten_camp', 'nhom', 'ghi_chu'], properties: {
    ten_camp: { type: 'string' }, ghi_chu: { type: 'string' }, nhom: { type: 'array', items: { type: 'object', additionalProperties: false,
      required: ['ten', 'ngan_sach', 'tuoi_min', 'tuoi_max', 'gioi_tinh', 'so_thich'], properties: {
        ten: { type: 'string' }, ngan_sach: { type: 'integer' }, tuoi_min: { type: 'integer' }, tuoi_max: { type: 'integer' },
        gioi_tinh: { type: 'string', enum: ['all', 'nam', 'nu'] }, so_thich: { type: 'array', items: { type: 'string' } } } } } } };
  const HE_THONG = 'Bạn là chuyên gia chạy quảng cáo Facebook (Meta Ads) cho một công ty bán hàng online COD ở Việt Nam. '
    + 'Trả lời bằng tiếng Việt, chỉ dựa trên số liệu được cung cấp, không bịa. Chỉ trả về JSON đúng dạng được yêu cầu.';

  /* ===== 1. Đề xuất ngân sách ===== */
  const unitLabel = u => (u.k === 's' ? `<b>${esc(u.camp)}</b>\n↳ Nhóm: <i>${esc(u.ten)}</i>` : `<b>${esc(u.camp)}</b> (CBO, ngân sách cả camp)`);
  const cpa = (s, d) => (d ? fmt(s / d) + ' đ' : '—');

  async function deXuat({ login = null, auto = false } = {}) {
    const s0 = read(), cfg = s0.cfg, ac = alertCfg();
    const w = login ? whoOf(login) : null;
    const day = vnDay(), yd = vnDay(-1);
    const [camps, oms, campsY, omsY] = await Promise.all([getCampaigns(day, day), omsToday(day),
      getCampaigns(yd, yd).catch(() => []), omsToday(yd)]);
    if (!oms) throw new Error('Không đọc được đơn OMS hôm nay — AI không đề xuất (số kết quả sẽ sai).');
    const yIdx = {};
    for (const u of unitsNganSach(campsY, omsY, tax)) yIdx[u.k + u.id] = u;
    let units = unitsNganSach(camps, oms, tax).filter(u => !w || thay(w, u.employee));
    units = units.filter(u => u.spend >= cfg.minSpend || (yIdx[u.k + u.id] && yIdx[u.k + u.id].spend > 0));
    units.sort((a, b) => b.spend - a.spend);
    units = units.slice(0, cfg.maxUnits);
    if (!units.length) return { ok: true, list: [], note: 'Không có ngân sách nào đang chạy đủ chi tiêu để AI xét.' };
    const rows = units.map((u, i) => {
      const y = yIdx[u.k + u.id];
      const tinNhan = u.obj === 'tin nhắn' && !u.don;
      return { ma: i, loai: u.k === 's' ? 'nhóm' : 'camp CBO', ten: u.k === 's' ? `${u.camp} › ${u.ten}` : u.camp, ngan_sach_ngay: u.budget,
        hom_nay: { chi: u.spend, ket_qua: tinNhan ? u.meta : u.don, loai_ket_qua: tinNhan ? 'tin nhắn (Meta)' : 'đơn OMS' },
        hom_qua: y ? { chi: y.spend, ket_qua: y.don || (y.obj === 'tin nhắn' ? y.meta : 0) } : null };
    });
    const prompt = `Bây giờ là ${hhmm()} giờ Việt Nam (ngày chạy tính từ 0h). Chi tiêu đã gồm thuế, kết quả = số đơn về hệ thống bán hàng.
Ngưỡng của công ty: CPA (chi / đơn) > ${fmt(ac.cprMax)} đ là ĐẮT; CPA ≤ ${fmt(ac.lowCpa)} đ là RẺ, nên tăng ngân sách. Ngân sách tối đa ${fmt(ac.maxBudget)} đ/ngày.
Nhiệm vụ: với từng dòng, quyết định có nên TĂNG hay GIẢM ngân sách ngày không. Chỉ đề xuất khi số liệu đủ rõ (đã chi đáng kể, có xu hướng hôm qua + hôm nay);
không chắc thì bỏ qua dòng đó. Mức thay đổi 10–${cfg.maxPct}%. Đừng giảm nhóm mới chi ít đầu ngày. Không đề xuất tắt.
Trả về JSON: {"de_xuat":[{"ma":<số>,"hanh_dong":"tang"|"giam","pct":<số %>,"ly_do":"1–2 câu, nêu số liệu"}]}.

Dữ liệu:
${JSON.stringify(rows)}`;
    const ai = await aiJson(HE_THONG, prompt, S_DE_XUAT, 2500);
    const ds = chuanHoaDeXuat(ai, units, { maxPct: cfg.maxPct, maxBudget: ac.maxBudget });
    const now = Date.now();
    const list = commit(s => {
      for (const [id, d] of Object.entries(s.de)) if (now - Date.parse(d.at) > 7 * 86400e3) delete s.de[id];
      const out = [];
      for (const x of ds) {
        const key = x.u.k + x.u.id;
        for (const d of Object.values(s.de)) if (d.key === key && d.st === 'cho') { d.st = 'thay'; d.xong = new Date(now).toISOString(); }
        const y = yIdx[key];
        const d = { pid: crypto.randomBytes(6).toString('hex'), key, k: x.u.k, acc: x.u.acc, accName: x.u.accName, id: x.u.id, ten: x.u.ten,
          camp: x.u.camp, nv: x.u.employee, cu: x.u.budget, moi: x.moi, pct: x.pct, lyDo: x.lyDo,
          so: { chi: x.u.spend, don: x.u.don, chiQua: y ? y.spend : null, donQua: y ? y.don : null },
          at: new Date(now).toISOString(), het: new Date(now + HAN_PHUT * 60e3).toISOString(), st: 'cho', nguon: auto ? 'tự động' : login };
        s.de[d.pid] = d; out.push(d);
      }
      return out;
    });
    let gui = 0;
    if (auto && token) for (const d of list) gui += await guiTg(d);
    return { ok: true, xet: units.length, list, gui };
  }

  const tgText = d => `🤖 <b>AI đề xuất ${d.pct > 0 ? 'TĂNG' : 'GIẢM'} ngân sách ${d.pct > 0 ? '+' : ''}${d.pct}%</b>\n`
    + `${d.k === 's' ? `<b>${esc(d.camp)}</b>\n↳ Nhóm: <i>${esc(d.ten)}</i>` : `<b>${esc(d.camp)}</b> (CBO)`}\nNV: ${esc(d.nv)} · ${esc(d.accName || d.acc)}\n`
    + `Hôm nay: chi ${fmt(d.so.chi)} đ · ${d.so.don} đơn · CPA ${cpa(d.so.chi, d.so.don)}\n`
    + (d.so.chiQua != null ? `Hôm qua: chi ${fmt(d.so.chiQua)} đ · ${d.so.donQua} đơn · CPA ${cpa(d.so.chiQua, d.so.donQua)}\n` : '')
    + `Ngân sách: ${fmt(d.cu)} → <b>${fmt(d.moi)} đ</b>/ngày\n💬 ${esc(d.lyDo)}\n<i>Đề xuất hết hạn lúc ${new Date(Date.parse(d.het) + 7 * 3600e3).toISOString().slice(11, 16)}. Bấm Đồng ý mới đổi trên Meta.</i>`;
  async function guiTg(d) {
    const kb = { inline_keyboard: [[{ text: `✅ Đồng ý ${fmt(d.moi)} đ`, callback_data: `ai|ok|${d.pid}` }, { text: '✖ Bỏ qua', callback_data: `ai|bo|${d.pid}` }]] };
    let n = 0;
    for (const chatId of recipients({ employee: '\u0000chỉ admin' }, { ...alertCfg(), adminAll: true })) /* đang thử nghiệm: chỉ admin nhận */ if ((await say(chatId, tgText(d), { reply_markup: kb })).ok) n++;
    return n;
  }

  // Duyệt / bỏ 1 đề xuất. Trả { ok, text|error }.
  async function xuLy(login, pid, hanhDong, src) {
    let w;
    try { w = whoOf(login); } catch (e) { return { ok: false, error: e.message }; }
    const d0 = read().de[pid];
    if (!d0) return { ok: false, error: 'Không tìm thấy đề xuất.' };
    if (!thay(w, d0.nv)) return { ok: false, error: 'Bạn không có quyền với camp này.' };
    // Giành đề xuất (nhiều người / nhiều tiến trình bấm cùng lúc chỉ 1 lần ghi Meta)
    const d = commit(s => {
      const x = s.de[pid];
      if (!x || x.st !== 'cho') return { loi: x ? `Đề xuất đã ${({ ok: 'được duyệt', bo: 'bị bỏ qua', loi: 'lỗi', thay: 'được thay bằng đề xuất mới', het: 'hết hạn', dang: 'đang xử lý' })[x.st] || x.st}${x.by ? ' (' + x.by + ')' : ''}.` : 'Không tìm thấy đề xuất.' };
      if (Date.parse(x.het) < Date.now()) { x.st = 'het'; return { loi: 'Đề xuất đã hết hạn — chạy AI lại.' }; }
      x.st = hanhDong === 'ok' ? 'dang' : 'bo'; x.by = `${login} (${src})`; x.xong = new Date().toISOString();
      return { ...x };
    });
    if (d.loi) return { ok: false, error: d.loi };
    if (hanhDong !== 'ok') { addLog({ who: `${login} (${src})`, camp: d.id, ten: d.ten, viec: 'Bỏ qua đề xuất AI', ok: true }); return { ok: true, text: '✖ Đã bỏ qua đề xuất.' }; }
    const fin = (st, ketQua) => commit(s => { const x = s.de[pid]; if (x) { x.st = st; x.ketQua = ketQua; } });
    const info = await ctlInfo(login, { k: d.k, acc: d.acc, id: d.id });
    if (!info.ok) { fin('loi', info.error); return { ok: false, error: info.error }; }
    if (info.loiNS) { fin('loi', info.loiNS); return { ok: false, error: info.loiNS }; }
    let body;
    if (info.targets.length === 1) {
      const cur = info.targets[0].budget;
      if (Math.abs(cur - d.cu) > d.cu * 0.05) {
        const e = `Ngân sách trên Meta đã đổi (${fmt(d.cu)} → ${fmt(cur)} đ) sau khi AI đề xuất — chạy AI lại.`;
        fin('loi', e); return { ok: false, error: e };
      }
      body = { k: d.k, acc: d.acc, id: d.id, act: 'budget', value: d.moi };
    } else body = { k: d.k, acc: d.acc, id: d.id, act: 'budget', pct: d.pct };
    const r = await ctlDo(login, body, `AI · ${src}`);
    if (!r.ok) { fin('loi', r.error); return { ok: false, error: r.error }; }
    const txt = (r.budgets || []).map(b => `${b.ten}: ${fmt(b.cu)} → ${fmt(b.moi)} đ`).join('; ');
    fin('ok', txt);
    return { ok: true, text: `✅ Đã đổi ngân sách: ${txt}` };
  }

  // Nút Telegram ai|ok|pid, ai|bo|pid (ads-alert.js chuyển sang đây)
  async function onCallback(cq, loginOfTg) {
    const [, act, pid] = String(cq.data || '').split('|');
    const answer = text => tg('answerCallbackQuery', { callback_query_id: cq.id, text: String(text).slice(0, 190), show_alert: String(text).length > 60 });
    const login = loginOfTg(cq.from.id);
    if (act === 'dung') return answer(await tuLai.onDung(login));
    if (!login) return answer('Telegram này chưa kết nối tài khoản dashboard.');
    let laAd = false; try { laAd = (whoOf(login) || {}).role === 'admin'; } catch {}
    if (!laAd) return answer('AI Ads đang thử nghiệm: chỉ admin dùng được.');
    if (!['ok', 'bo'].includes(act) || !/^[0-9a-f]{12}$/.test(pid || '')) return answer('Nút không hợp lệ.');
    const r = await xuLy(login, pid, act, 'Telegram');
    const chatId = cq.message && cq.message.chat.id;
    if (chatId) {
      await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
      await say(chatId, (r.ok ? r.text : '❌ ' + esc(r.error)) + `\n(${esc(login)} lúc ${hhmm()})`, { reply_to_message_id: cq.message.message_id, allow_sending_without_reply: true });
    }
    return answer(r.ok ? 'Xong' : r.error);
  }

  // Tự chạy theo giờ (mặc định tắt). Mỗi mốc giờ / ngày chỉ 1 tiến trình chạy (giành moc trong commit); trễ > 60 phút thì bỏ.
  async function tick() {
    const s = read();
    if (!s.cfg.on || !token) return;
    const day = vnDay(), now = hhmm();
    const toMin = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
    const slot = (s.cfg.gio || []).filter(g => /^\d{1,2}:\d{2}$/.test(g)).find(g => toMin(now) >= toMin(g) && toMin(now) - toMin(g) < 60 && !s.moc[day + '|' + g]);
    if (!slot) return;
    const got = commit(x => {
      for (const k of Object.keys(x.moc)) if (k.slice(0, 10) < vnDay(-3)) delete x.moc[k];
      if (x.moc[day + '|' + slot]) return false;
      x.moc[day + '|' + slot] = { at: new Date().toISOString(), pid: process.pid };
      return true;
    });
    if (!got) return;
    let r;
    try { r = await deXuat({ auto: true }); r = { xet: r.xet, deXuat: r.list.length, gui: r.gui }; } catch (e) { r = { loi: e.message }; }
    commit(x => { x.moc[day + '|' + slot] = { ...x.moc[day + '|' + slot], xong: new Date().toISOString(), ...r }; });
  }
  setInterval(() => tick().catch(e => console.error('[ADSAI] lỗi:', e.message)), 60e3).unref?.();

  /* ===== 2. AI dựng camp từ mô tả (để TẮT) ===== */
  // Đọc camp mẫu: chiến dịch + nhóm (ưu tiên đang chạy) + quảng cáo (creative) — để lấy cài đặt kỹ thuật
  async function docMau(login, acc, mauId) {
    const w = whoOf(login);
    if (!/^\d+$/.test(String(acc)) || !/^\d+$/.test(String(mauId))) throw new Error('Chọn tài khoản quảng cáo và camp mẫu.');
    const tk = tokenForAcc(acc);
    if (!tk) throw new Error('Không có token cho tài khoản quảng cáo này.');
    const c = await fbGet(String(mauId), { fields: 'id,name,account_id,objective,special_ad_categories,special_ad_category_country,buying_type,bid_strategy,daily_budget,lifetime_budget' }, tk);
    if (String(c.account_id) !== String(acc)) throw new Error('Camp mẫu không thuộc tài khoản quảng cáo này.');
    const nv = detectEmployee(c.name || '');
    if (!thay(w, nv)) throw new Error('Bạn chỉ dùng được camp mẫu của mình / team.');
    const sets = await fbGet(`${mauId}/adsets`, { fields: 'id,name,effective_status,optimization_goal,billing_event,bid_strategy,bid_amount,promoted_object,destination_type,targeting,attribution_spec,daily_budget', limit: 50 }, tk);
    const ds = sets.data || [];
    const a = ds.find(x => x.effective_status === 'ACTIVE') || ds[0];
    if (!a) throw new Error('Camp mẫu chưa có nhóm quảng cáo.');
    const ads = await fbGet(`${a.id}/ads`, { fields: 'id,name,effective_status,creative{id,effective_object_story_id,url_tags}', limit: 50 }, tk);
    const ad = (ads.data || []).find(x => x.effective_status === 'ACTIVE') || (ads.data || [])[0];
    return { w, tk, c, a, ad, nv };
  }
  const tomTatMau = ({ c, a, ad, nv }) => ({
    camp: c.name, nv, muc_tieu: c.objective, cbo: Number(c.daily_budget || c.lifetime_budget) > 0,
    nhom_mau: a.name, toi_uu: a.optimization_goal, pixel: a.promoted_object ? (a.promoted_object.pixel_id || '') + (a.promoted_object.custom_event_type ? ' · ' + a.promoted_object.custom_event_type : '') : '',
    doi_tuong: {
      tuoi: `${(a.targeting || {}).age_min || 18}–${(a.targeting || {}).age_max || 65}`,
      gioi_tinh: ((a.targeting || {}).genders || []).join(',') === '1' ? 'nam' : ((a.targeting || {}).genders || []).join(',') === '2' ? 'nữ' : 'tất cả',
      vi_tri: JSON.stringify((a.targeting || {}).geo_locations || {}).slice(0, 200),
      so_thich: ((((a.targeting || {}).flexible_spec || [])[0] || {}).interests || []).map(x => x.name).slice(0, 10),
    },
    bai_viet: ad && ad.creative ? (ad.creative.effective_object_story_id || '(creative ' + ad.creative.id + ')') : '',
  });

  async function keHoach(login, b) {
    const m = await docMau(login, b.acc, b.mau);
    const ac = alertCfg();
    const moTa = String(b.mo_ta || '').trim().slice(0, 2000);
    if (!moTa) throw new Error('Gõ mô tả camp muốn lên.');
    const tt = tomTatMau(m);
    const prompt = `Người dùng muốn lên 1 chiến dịch TEST mới, dựa trên cài đặt kỹ thuật của camp mẫu (mục tiêu, pixel, tối ưu giữ nguyên).
Camp mẫu: ${JSON.stringify(tt)}
Mô tả của người dùng: """${moTa}"""
Lập kế hoạch: tên camp mới (GIỮ phần đầu tên camp mẫu gồm mã + tên nhân viên, vd "${tienToMau(m.c.name) || 'TD5 - Ánh - '}…", sau đó là sản phẩm / nội dung test + ngày ${vnDay().slice(8, 10)}/${vnDay().slice(5, 7)}),
1–5 nhóm quảng cáo (mỗi nhóm 1 đối tượng để so sánh; ngân sách ngày đ, mặc định 200000 nếu người dùng không nói; tối đa ${fmt(ac.maxBudget)}),
tuổi 18–65, giới tính "all" | "nam" | "nu", sở thích (từ khoá tiếng Việt hoặc tiếng Anh để tìm trên Meta; để trống = đối tượng rộng).
Trả về JSON: {"ten_camp":"…","nhom":[{"ten":"…","ngan_sach":200000,"tuoi_min":25,"tuoi_max":45,"gioi_tinh":"nu","so_thich":["…"]}],"ghi_chu":"lưu ý ngắn nếu có"}`;
    const ai = await aiJson(HE_THONG, prompt, S_KE_HOACH, 1500);
    const plan = chuanHoaKeHoach(ai, { maxBudget: ac.maxBudget });
    if (!plan.ten_camp || detectEmployee(plan.ten_camp) !== m.nv) plan.ten_camp = tienToMau(m.c.name) + (plan.ten_camp || 'Test AI ' + vnDay());
    return { ok: true, plan, mau: tt };
  }

  // Tìm id sở thích trên Meta (search?type=adinterest). Không ra → bỏ, báo lại.
  async function timSoThich(list, tk) {
    const ok = [], khong = [];
    for (const q of list) {
      try {
        const r = await fbGet('search', { type: 'adinterest', q, limit: 1, locale: 'vi_VN' }, tk);
        const x = (r.data || [])[0];
        if (x) ok.push({ id: String(x.id), name: x.name }); else khong.push(q);
      } catch { khong.push(q); }
    }
    return { ok: [...new Map(ok.map(x => [x.id, x])).values()], khong };
  }

  async function taoCamp(login, b) {
    const m = await docMau(login, b.acc, b.mau);
    const { w, tk, c, a, ad, nv } = m;
    const ac = alertCfg();
    const plan = chuanHoaKeHoach(b.plan, { maxBudget: ac.maxBudget });
    if (!plan.ten_camp) throw new Error('Thiếu tên camp.');
    const nvMoi = detectEmployee(plan.ten_camp);
    if (nvMoi !== nv && !(w.role === 'admin' && nvMoi !== 'Chưa xác định')) throw new Error(`Tên camp phải có mã / tên NV như camp mẫu (${nv}) để dashboard nhận ra.`);
    if (!thay(w, nvMoi)) throw new Error('Tên camp mang tên NV ngoài team của bạn.');
    // Bài viết
    let creativeId = null, story = null;
    const bai = parseBai(b.bai);
    if (bai && bai.loi) throw new Error(bai.loi);
    if (bai && bai.story) story = bai.story;
    else if (bai && bai.adId) {
      const x = await fbGet(bai.adId, { fields: 'id,account_id,creative{id,effective_object_story_id}' }, tk);
      if (!x.creative) throw new Error('Quảng cáo đó không có creative.');
      if (String(x.account_id) === String(b.acc)) creativeId = x.creative.id; else story = x.creative.effective_object_story_id;
    } else if (ad && ad.creative) creativeId = ad.creative.id;
    if (!creativeId && !story) throw new Error('Camp mẫu không có quảng cáo — nhập bài viết.');
    const acc = String(b.acc), log = [];
    const ghi = (ep, params) => fbPost(ep, params, tk);
    let campId = null;
    try {
      if (story) {
        const cr = await ghi(`act_${acc}/adcreatives`, { name: `AI ${plan.ten_camp}`.slice(0, 100), object_story_id: story,
          url_tags: 'utm_source=facebook&utm_campaign={{campaign.id}}&utm_medium={{adset.id}}&utm_content={{ad.id}}' });
        creativeId = cr.id; log.push('Creative ' + cr.id);
      }
      const cp = { name: plan.ten_camp, objective: c.objective, status: 'PAUSED', special_ad_categories: c.special_ad_categories || [] };
      if (c.special_ad_category_country) cp.special_ad_category_country = c.special_ad_category_country;
      let r;
      try { r = await ghi(`act_${acc}/campaigns`, { ...cp, is_adset_budget_sharing_enabled: false }); }
      catch (e) { if (!/is_adset_budget_sharing_enabled/i.test(e.message || '')) throw e; r = await ghi(`act_${acc}/campaigns`, cp); }
      campId = r.id; log.push('Camp ' + campId);
      const out = [];
      for (const n of plan.nhom) {
        const tg0 = JSON.parse(JSON.stringify(a.targeting || {}));
        let khong = [];
        if (!n.giu) {
          tg0.age_min = n.tuoi_min; tg0.age_max = n.tuoi_max;
          if (n.gioi_tinh === 'nam') tg0.genders = [1]; else if (n.gioi_tinh === 'nu') tg0.genders = [2]; else delete tg0.genders;
          if (n.so_thich.length) {
            const st = await timSoThich(n.so_thich, tk);
            khong = st.khong;
            if (st.ok.length) tg0.flexible_spec = [{ interests: st.ok }];
          } else delete tg0.flexible_spec;
        }
        if (!tg0.geo_locations) tg0.geo_locations = { countries: ['VN'] };
        const sp = { name: n.ten, campaign_id: campId, daily_budget: String(n.ngan_sach), status: 'PAUSED', targeting: tg0,
          billing_event: a.billing_event || 'IMPRESSIONS', optimization_goal: a.optimization_goal };
        const bid = a.bid_strategy || c.bid_strategy;
        if (bid) sp.bid_strategy = bid;
        if (a.bid_amount) sp.bid_amount = String(a.bid_amount);
        if (a.promoted_object) sp.promoted_object = a.promoted_object;
        if (a.destination_type) sp.destination_type = a.destination_type;
        if (a.attribution_spec) sp.attribution_spec = a.attribution_spec;
        const s = await ghi(`act_${acc}/adsets`, sp);
        const adr = await ghi(`act_${acc}/ads`, { name: `${n.ten} - QC 1`.slice(0, 200), adset_id: s.id, creative: { creative_id: creativeId }, status: 'PAUSED' });
        log.push(`Nhóm ${s.id} / QC ${adr.id}`);
        out.push({ ten: n.ten, id: s.id, ad: adr.id, ngan_sach: n.ngan_sach, khongTimThay: khong });
      }
      const rec = { at: new Date().toISOString(), by: login, acc, campId, ten: plan.ten_camp, nv: nvMoi, mau: c.name, nhom: out.length };
      commit(s => { s.camps = [rec, ...s.camps].slice(0, 200); });
      addLog({ who: `${login} (AI)`, camp: campId, ten: plan.ten_camp, viec: `AI tạo camp ${out.length} nhóm (TẮT)`, ok: true });
      return { ok: true, campId, ten: plan.ten_camp, nhom: out,
        link: `https://adsmanager.facebook.com/adsmanager/manage/adsets?act=${acc}&selected_campaign_ids=${campId}` };
    } catch (e) {
      let xoa = '';
      if (campId) { try { await fbPost(campId, { status: 'DELETED' }, tk); xoa = ' Đã xoá camp vừa tạo dở.'; } catch { xoa = ` Chưa xoá được camp tạo dở ${campId} — xoá tay trên Ads Manager.`; } }
      addLog({ who: `${login} (AI)`, camp: campId || '', ten: plan.ten_camp, viec: 'AI tạo camp', ok: false, loi: e.message });
      throw new Error(`Meta từ chối (${log.length ? 'đã làm: ' + log.join(', ') : 'chưa tạo gì'}): ${String(e.message || '').replace(/^Meta API:\s*/, '')}.${xoa}`);
    }
  }

  /* ===== API trang /ads-ai.html (kế toán bị chặn ở middleware /api/ads-alert*) ===== */
  const wrap = fn => async (req, res) => {
    try { res.json(await fn(req)); } catch (e) { res.json({ ok: false, error: e.message || String(e) }); }
  };
  app.get('/api/ads-alert/ai/me', wrap(async req => {
    const w = whoOf(user(req).user);
    const claude = await claudeInfo();
    const info = claude.coKey ? { bat: claude.thuVien, model: claude.model, base: 'Claude (Anthropic)', loi: claude.thuVien ? '' : 'Máy chủ chưa cài thư viện @anthropic-ai/sdk' }
      : typeof global.__aiInfo === 'function' ? await global.__aiInfo().catch(() => null) : null;
    const s = read();
    return { ok: true, admin: w.role === 'admin', ai: info, cfg: w.role === 'admin' ? s.cfg : undefined, bot: !!token,
      moc: w.role === 'admin' ? Object.entries(s.moc).sort().slice(-6).map(([k, v]) => ({ k, ...v })) : undefined };
  }));
  app.get('/api/ads-alert/ai/de-xuat', wrap(async req => {
    const w = whoOf(user(req).user);
    const now = Date.now();
    const list = Object.values(read().de).filter(d => thay(w, d.nv)).map(d => (d.st === 'cho' && Date.parse(d.het) < now ? { ...d, st: 'het' } : d))
      .sort((a, b) => b.at.localeCompare(a.at)).slice(0, 200);
    return { ok: true, list };
  }));
  app.post('/api/ads-alert/ai/de-xuat/chay', express.json(), wrap(req => deXuat({ login: user(req).user })));
  app.post('/api/ads-alert/ai/de-xuat/xu-ly', express.json(), wrap(req => {
    const b = req.body || {};
    return xuLy(user(req).user, String(b.pid || ''), b.act === 'ok' ? 'ok' : 'bo', 'web');
  }));
  app.post('/api/ads-alert/ai/cfg', express.json(), wrap(async req => {
    if (whoOf(user(req).user).role !== 'admin') throw new Error('Chỉ admin.');
    const b = req.body || {};
    const cfg = commit(s => {
      if (b.on !== undefined) s.cfg.on = !!b.on;
      if (Array.isArray(b.gio)) s.cfg.gio = b.gio.map(String).filter(g => /^\d{1,2}:\d{2}$/.test(g)).slice(0, 12);
      for (const [k, lo, hi] of [['maxPct', 5, 100], ['minSpend', 0, 1e8], ['maxUnits', 1, 100]])
        if (b[k] !== undefined && Number.isFinite(Number(b[k]))) s.cfg[k] = Math.min(hi, Math.max(lo, Math.round(Number(b[k]))));
      return s.cfg;
    });
    return { ok: true, cfg };
  }));
  // TK quảng cáo + camp (làm mẫu) của người đăng nhập
  app.get('/api/ads-alert/ai/tk', wrap(async req => {
    whoOf(user(req).user);
    const accs = [...new Set((tokenForAcc.sources ? tokenForAcc.sources() : []).flatMap(s => s.accounts || []).map(String))];
    return { ok: true, list: accs.map(acc => ({ acc, ten: accountName(acc) })) };
  }));
  app.get('/api/ads-alert/ai/mau', wrap(async req => {
    const w = whoOf(user(req).user);
    const acc = String(req.query.acc || '');
    if (!/^\d+$/.test(acc)) throw new Error('Chọn tài khoản quảng cáo.');
    const tk = tokenForAcc(acc);
    if (!tk) throw new Error('Không có token cho tài khoản này.');
    const r = await fbGet(`act_${acc}/campaigns`, { fields: 'id,name,objective,effective_status,created_time', limit: 100,
      filtering: [{ field: 'effective_status', operator: 'IN', value: ['ACTIVE', 'PAUSED'] }] }, tk);
    const list = (r.data || []).map(c => ({ id: String(c.id), ten: c.name, on: c.effective_status === 'ACTIVE', muc_tieu: c.objective, nv: detectEmployee(c.name || '') }))
      .filter(c => thay(w, c.nv));
    return { ok: true, list };
  }));
  // Kế hoạch mặc định từ camp mẫu (không cần AI): 1 nhóm giữ nguyên đối tượng mẫu, ngân sách = ngân sách nhóm mẫu
  app.get('/api/ads-alert/ai/camp/mau-chi-tiet', wrap(async req => {
    const m = await docMau(user(req).user, req.query.acc, req.query.mau);
    const ns = Number(m.a.daily_budget) || 200000;
    const ac = alertCfg();
    return { ok: true, mau: tomTatMau(m), tienTo: tienToMau(m.c.name), plan: chuanHoaKeHoach({ ten_camp: tienToMau(m.c.name),
      nhom: [{ ten: 'Nhóm 1', ngan_sach: ns, giu: true, tuoi_min: (m.a.targeting || {}).age_min, tuoi_max: (m.a.targeting || {}).age_max }] }, { maxBudget: ac.maxBudget }) };
  }));
  app.post('/api/ads-alert/ai/camp/ke-hoach', express.json(), wrap(req => keHoach(user(req).user, req.body || {})));
  app.post('/api/ads-alert/ai/camp/tao', express.json(), wrap(req => taoCamp(user(req).user, req.body || {})));
  app.get('/api/ads-alert/ai/camp/lich-su', wrap(async req => {
    const w = whoOf(user(req).user);
    return { ok: true, list: read().camps.filter(c => thay(w, c.nv)).slice(0, 50) };
  }));

  const tuLai = mountTuLai(app, { express, DATA_DIR, fbGet, fbPost, tokenForAcc, detectEmployee, omsToday, recipients, say, addLog, alertCfg, tax,
    whoOf, user, docMau, timSoThich, wrap, getCampaigns });

  return { onCallback };
}
