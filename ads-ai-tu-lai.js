// ads-ai-tu-lai.js — "Nhân viên AI" TỰ LÁI (người dùng yêu cầu 18/12/2026: thử giao hết cho AI từ lên camp, chỉnh ngân
// sách tới viết content, so với người thật). Người dùng chọn: AI TỰ làm không cần duyệt nhưng có giới hạn cứng; trần tổng
// 1.000.000 đ/ngày; AI viết chữ quảng cáo, ảnh / video lấy từ quảng cáo mẫu; bộ não = Claude Opus 5.5 (ai-claude.js).
//
//  • Camp của AI = camp ở TK `cfg.acc` có token đầu tên = `cfg.ma` (mặc định "AI", vd "AI - Gel đuổi chuột - 18/12").
//    Thêm NV mã "AI" ở trang Nhân viên để trang Ads / Marketing nhận ra. Đơn OMS ghép theo UTM → chiến dịch (không theo NV).
//  • Lên camp (admin bấm): camp mẫu (mục tiêu, pixel, tối ưu, đối tượng, trang + ảnh / video của quảng cáo mẫu) + SP + link
//    trang đích → Claude lập nhóm (đối tượng) + viết 2 nội dung / nhóm → tạo camp ABO, mỗi nội dung = 1 quảng cáo (bài ẩn,
//    object_story_spec, UTM macro). Bật ngay nếu còn chỗ trong trần.
//  • Mỗi `nhipPhut` (mặc định 60): đọc thẳng Meta camp AI (kể cả nhóm tắt) + chi tiêu hôm nay / hôm qua + đơn OMS → Claude
//    trả việc: đổi ngân sách, tắt / bật nhóm, thêm quảng cáo nội dung mới, thêm nhóm mới. `kiemViec` (thuần, có test) chặn:
//    ±maxPct / lần, ≥ minNS, tổng ngân sách nhóm đang bật ≤ tranNgay, tối đa maxViec. Chi tiêu hôm nay > tranNgay × ngatHeSo
//    → tắt hết nhóm AI, không cho bật lại trong ngày (cầu dao). Mọi việc ghi nhật ký + báo Telegram (nút ⏸ Dừng AI).
//  • Nhiều tiến trình: lượt chạy giành qua `commit` (lastRun). Dữ liệu DATA_DIR/ads-ai-tu-lai.json.
//  CHƯA chạy với Meta / Claude thật.

import path from 'node:path';
import { jsonStore } from './json-store.js';
import { goiClaude, claudeInfo, claudeCoKey } from './ai-claude.js';

export const CFG_TL = {
  on: false,            // tự lái theo nhịp
  ma: 'AI',             // mã đầu tên camp của AI
  acc: '',              // TK quảng cáo AI chạy
  tranNgay: 1000000,    // tổng ngân sách ngày (Meta) các nhóm AI đang bật ≤ …
  ngatHeSo: 1.1,        // chi tiêu hôm nay > tranNgay × … → tắt hết (cầu dao)
  maxPct: 30,           // đổi ngân sách tối đa ±…% / lần
  minNS: 50000,         // ngân sách nhóm tối thiểu
  nhipPhut: 60,         // nhịp tự lái
  maxViec: 8,           // tối đa … việc / lượt
  gioTu: 6, gioDen: 23, // chỉ tự lái trong khung giờ VN (cầu dao vẫn chạy mọi giờ)
};
export const UTM = 'utm_source=facebook&utm_campaign={{campaign.id}}&utm_medium={{adset.id}}&utm_content={{ad.id}}';
const CTA = ['SHOP_NOW', 'ORDER_NOW', 'BUY_NOW', 'LEARN_MORE', 'GET_OFFER', 'SIGN_UP', 'CONTACT_US', 'MESSAGE_PAGE', 'SEND_MESSAGE'];

const fmt = n => Math.round(Number(n) || 0).toLocaleString('vi-VN');
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const vnDay = (off = 0) => new Date(Date.now() + 7 * 3600e3 + off * 86400e3).toISOString().slice(0, 10);
const vnHour = () => new Date(Date.now() + 7 * 3600e3).getUTCHours();
const hhmm = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(11, 16);
const round1k = v => Math.round(v / 1000) * 1000;
const cat = (s, n) => String(s == null ? '' : s).trim().slice(0, n);

/* ---------- Hàm thuần (có test) ---------- */

export const laCampAi = (name, ma) => {
  const t = String(name || '').split(/[^\p{L}\p{N}]+/u).filter(Boolean)[0] || '';
  return !!ma && t.toUpperCase() === String(ma).toUpperCase();
};

// Nội dung quảng cáo AI viết → chuẩn hoá. null nếu thiếu chữ.
export function chuanNoiDung(x) {
  if (!x || typeof x !== 'object') return null;
  const chu = cat(x.chu, 2000), tieuDe = cat(x.tieu_de, 80), moTa = cat(x.mo_ta, 120);
  if (chu.length < 20) return null;
  return { chu, tieuDe, moTa };
}

// object_story_spec cho quảng cáo mới: tài nguyên (trang, ảnh / video) của quảng cáo mẫu + chữ AI viết + link trang đích.
// tn = { pageId, igId?, video?: { id, imageUrl?, imageHash? }, imageHash?, picture?, cta? }
export function specQc(tn, nd, link) {
  if (!tn || !tn.pageId) throw new Error('Quảng cáo mẫu không có trang Facebook.');
  if (!/^https?:\/\/\S+$/i.test(String(link || ''))) throw new Error('Link trang đích không hợp lệ.');
  const cta = { type: CTA.includes(tn.cta) ? tn.cta : 'SHOP_NOW', value: { link } };
  const spec = { page_id: String(tn.pageId) };
  if (tn.igId) spec.instagram_user_id = String(tn.igId);
  if (tn.video && tn.video.id) {
    const vd = { video_id: String(tn.video.id), message: nd.chu, call_to_action: cta };
    if (nd.tieuDe) vd.title = nd.tieuDe;
    if (nd.moTa) vd.link_description = nd.moTa;
    if (tn.video.imageHash) vd.image_hash = tn.video.imageHash; else if (tn.video.imageUrl) vd.image_url = tn.video.imageUrl;
    else throw new Error('Video mẫu không có ảnh bìa.');
    spec.video_data = vd;
  } else {
    const ld = { link, message: nd.chu, call_to_action: cta };
    if (nd.tieuDe) ld.name = nd.tieuDe;
    if (nd.moTa) ld.description = nd.moTa;
    if (tn.imageHash) ld.image_hash = tn.imageHash; else if (tn.picture) ld.picture = tn.picture;
    else throw new Error('Quảng cáo mẫu không có ảnh / video dùng lại được.');
    spec.link_data = ld;
  }
  return spec;
}

// Tổng ngân sách các nhóm AI đang bật.
export const tongNsBat = units => units.reduce((t, u) => t + (u.on ? u.ns : 0), 0);

// Kiểm việc Claude trả. units = [{ ma, campMa, on, ns, k:'s' }], camps = [{ mc }], cfg = CFG_TL, ngat = cầu dao hôm nay.
// Trả { ok: [{...việc, u?, moi?}], bo: [{...việc, lyDoBo}] }. Thứ tự: tắt / giảm trước (nhả ngân sách), rồi tăng / bật / thêm.
export function kiemViec(viec, units, camps, cfg, { ngat = false } = {}) {
  const ok = [], bo = [];
  const byMa = new Map(units.map(u => [u.ma, u]));
  const campOk = new Set(camps.map(c => c.mc));
  const on = new Map(units.map(u => [u.ma, u.on]));
  const ns = new Map(units.map(u => [u.ma, u.ns]));
  const tong = () => units.reduce((t, u) => t + (on.get(u.ma) ? ns.get(u.ma) : 0), 0);
  let them = 0;
  const daCham = new Set(), qcNhom = new Set();
  const list = (Array.isArray(viec) ? viec : []).filter(v => v && typeof v === 'object');
  const hang = v => {
    if (v.loai === 'tat') return 0;
    if (v.loai === 'ngan_sach') { const u = byMa.get(v.ma); return u && Number(v.ngan_sach) < u.ns ? 0 : 1; }
    return 1;
  };
  const sorted = list.map((v, i) => ({ v, i })).sort((a, b) => hang(a.v) - hang(b.v) || a.i - b.i).map(x => x.v);
  for (const v of sorted) {
    const tu = lyDo => bo.push({ ...v, lyDoBo: lyDo });
    if (ok.length >= cfg.maxViec) { tu(`quá ${cfg.maxViec} việc / lượt`); continue; }
    if (v.loai === 'nhom_moi') {
      if (!campOk.has(v.ma)) { tu('không có camp này'); continue; }
      if (ngat) { tu('cầu dao đã ngắt hôm nay'); continue; }
      const n = round1k(Number(v.ngan_sach) || 0);
      if (n < cfg.minNS) { tu(`ngân sách < ${fmt(cfg.minNS)} đ`); continue; }
      if (tong() + them + n > cfg.tranNgay) { tu(`vượt trần ${fmt(cfg.tranNgay)} đ/ngày`); continue; }
      const nd = chuanNoiDung(v.noi_dung);
      if (!nd) { tu('thiếu nội dung quảng cáo'); continue; }
      them += n;
      ok.push({ ...v, moi: n, nd });
      continue;
    }
    const u = byMa.get(v.ma);
    if (!u) { tu('không có nhóm này'); continue; }
    if (v.loai !== 'them_qc' && daCham.has(u.ma)) { tu('đã có việc khác với nhóm này trong lượt'); continue; }
    if (v.loai === 'tat') {
      if (!on.get(u.ma)) { tu('nhóm đang tắt'); continue; }
      on.set(u.ma, false); daCham.add(u.ma); ok.push({ ...v, u }); continue;
    }
    if (v.loai === 'bat') {
      if (ngat) { tu('cầu dao đã ngắt hôm nay'); continue; }
      if (on.get(u.ma)) { tu('nhóm đang bật'); continue; }
      if (tong() + them + ns.get(u.ma) > cfg.tranNgay) { tu(`vượt trần ${fmt(cfg.tranNgay)} đ/ngày`); continue; }
      on.set(u.ma, true); daCham.add(u.ma); ok.push({ ...v, u }); continue;
    }
    if (v.loai === 'ngan_sach') {
      if (!u.ns) { tu('nhóm không có ngân sách ngày riêng'); continue; }
      let moi = round1k(Number(v.ngan_sach) || 0);
      const lo = round1k(u.ns * (1 - cfg.maxPct / 100)), hi = round1k(u.ns * (1 + cfg.maxPct / 100));
      moi = Math.max(cfg.minNS, Math.min(hi, Math.max(lo, moi)));
      if (on.get(u.ma) && moi > u.ns) {
        const cho = cfg.tranNgay - them - (tong() - u.ns);
        if (moi > cho) moi = round1k(Math.floor(cho / 1000) * 1000);
        if (moi <= u.ns) { tu(`vượt trần ${fmt(cfg.tranNgay)} đ/ngày`); continue; }
      }
      if (Math.abs(moi - u.ns) < 1000) { tu('không đổi'); continue; }
      ns.set(u.ma, moi); daCham.add(u.ma); ok.push({ ...v, u, moi }); continue;
    }
    if (v.loai === 'them_qc') {
      if (qcNhom.has(u.ma)) { tu('đã thêm 1 quảng cáo cho nhóm này trong lượt'); continue; }
      const nd = chuanNoiDung(v.noi_dung);
      if (!nd) { tu('thiếu nội dung quảng cáo'); continue; }
      qcNhom.add(u.ma); ok.push({ ...v, u, nd }); continue;
    }
    tu('loại việc không hỗ trợ');
  }
  return { ok, bo };
}

/* ---------- Schema kết quả Claude ---------- */
const S_ND = { type: 'object', additionalProperties: false, required: ['chu', 'tieu_de', 'mo_ta'],
  properties: { chu: { type: 'string' }, tieu_de: { type: 'string' }, mo_ta: { type: 'string' } } };
const S_DT = { type: 'object', additionalProperties: false, required: ['tuoi_min', 'tuoi_max', 'gioi_tinh', 'so_thich'],
  properties: { tuoi_min: { type: 'integer' }, tuoi_max: { type: 'integer' }, gioi_tinh: { type: 'string', enum: ['all', 'nam', 'nu'] },
    so_thich: { type: 'array', items: { type: 'string' } } } };
export const SCHEMA_LUOT = { type: 'object', additionalProperties: false, required: ['nhan_xet', 'viec'], properties: {
  nhan_xet: { type: 'string' },
  viec: { type: 'array', items: { type: 'object', additionalProperties: false,
    required: ['loai', 'ma', 'ngan_sach', 'ten', 'doi_tuong', 'noi_dung', 'ly_do'], properties: {
      loai: { type: 'string', enum: ['ngan_sach', 'tat', 'bat', 'them_qc', 'nhom_moi'] },
      ma: { type: 'integer' }, ngan_sach: { type: 'integer' }, ten: { type: 'string' },
      doi_tuong: S_DT, noi_dung: S_ND, ly_do: { type: 'string' } } } } } };
export const SCHEMA_CAMP = { type: 'object', additionalProperties: false, required: ['ten_camp', 'nhom', 'ghi_chu'], properties: {
  ten_camp: { type: 'string' }, ghi_chu: { type: 'string' },
  nhom: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ten', 'doi_tuong', 'qc'], properties: {
    ten: { type: 'string' }, doi_tuong: S_DT, qc: { type: 'array', items: S_ND } } } } } };

const HE_THONG = `Bạn là nhân viên chạy quảng cáo Facebook (Meta Ads) của một công ty bán hàng online COD ở Việt Nam, đang được thử nghiệm
tự quản lý camp để so hiệu quả với nhân viên thật. Mục tiêu: nhiều đơn với chi phí / đơn thấp, trong trần ngân sách công ty đặt.
Chỉ dựa trên số liệu được đưa, không bịa. Viết tiếng Việt.
Khi viết nội dung quảng cáo: tiếng Việt tự nhiên, hợp người mua COD; nêu lợi ích, giá / ưu đãi nếu có, kêu gọi đặt hàng.
TUÂN THỦ chính sách quảng cáo Meta: không khẳng định chữa bệnh / cam kết kết quả tuyệt đối ("100%", "khỏi hẳn"), không ảnh trước–sau,
không nói thẳng về đặc điểm cá nhân người xem ("Bạn bị đau lưng?", "Bạn béo?"), không giật tít sai sự thật, không dùng giá / ưu đãi
không có trong thông tin sản phẩm. Ưu tiên biến thể khác nhau rõ rệt (góc nhìn, nỗi đau, lợi ích, bằng chứng xã hội) để test.`;

/* ---------- Gắn vào ads-ai.js ---------- */
export function mountTuLai(app, {
  express, DATA_DIR, fbGet, fbPost, tokenForAcc, detectEmployee, omsToday, recipients, say, addLog, alertCfg, tax,
  whoOf, user, docMau, timSoThich, wrap, getCampaigns, goi = goiClaude, coKey = claudeCoKey, batHenGio = true,
}) {
  const db = jsonStore(path.join(DATA_DIR, 'ads-ai-tu-lai.json'), () => ({ cfg: { ...CFG_TL }, log: [], camps: [], sp: {}, ngat: {}, lastRun: null }), { tag: 'ADSAI-TL' });
  const norm = s => { s.cfg = { ...CFG_TL, ...(s.cfg || {}) }; s.log ||= []; s.camps ||= []; s.sp ||= {}; s.ngat ||= {}; return s; };
  const read = () => norm(db.read());
  const commit = fn => db.commit(s => fn(norm(s))).out;
  const ghiLog = e => commit(s => { s.log = [{ at: new Date().toISOString(), ...e }, ...s.log].slice(0, 300); });
  const laAdmin = login => whoOf(login).role === 'admin';
  const nvAi = () => detectEmployee(read().cfg.ma + ' - x');

  // Tài nguyên (trang, ảnh / video, nút) của 1 creative để viết quảng cáo mới cùng hình
  async function taiNguyen(creativeId, tk) {
    const cr = await fbGet(String(creativeId), { fields: 'id,object_story_spec,effective_object_story_id,call_to_action_type,image_hash,video_id,thumbnail_url,body,title,instagram_user_id' }, tk);
    const sp = cr.object_story_spec || {};
    const tn = { pageId: sp.page_id || '', igId: sp.instagram_user_id || cr.instagram_user_id || '', cta: cr.call_to_action_type || '', chuCu: cr.body || '' };
    const ld = sp.link_data, vd = sp.video_data;
    if (vd && vd.video_id) {
      tn.video = { id: vd.video_id, imageHash: vd.image_hash || '', imageUrl: vd.image_url || cr.thumbnail_url || '' };
      tn.cta = (vd.call_to_action || {}).type || tn.cta; tn.chuCu = vd.message || tn.chuCu;
    } else if (ld && (ld.image_hash || ld.picture)) {
      tn.imageHash = ld.image_hash || ''; tn.picture = ld.picture || '';
      tn.cta = (ld.call_to_action || {}).type || tn.cta; tn.chuCu = ld.message || tn.chuCu;
    } else if (cr.effective_object_story_id) {
      // Quảng cáo dùng bài có sẵn: đọc ảnh / video của bài (cần token có quyền đọc trang)
      const story = cr.effective_object_story_id;
      tn.pageId ||= story.split('_')[0];
      const p = await fbGet(story, { fields: 'message,attachments{media_type,media{image{src}},target{id},subattachments{media_type,media{image{src}},target{id}}}' }, tk)
        .catch(e => { throw new Error('Không đọc được bài viết của quảng cáo mẫu (' + String(e.message || '').slice(0, 120) + ').'); });
      const at0 = ((p.attachments || {}).data || [])[0] || {};
      const at = at0.media ? at0 : (((at0.subattachments || {}).data || [])[0] || {});
      const src = at.media && at.media.image && at.media.image.src;
      if (/video/i.test(at.media_type || '') && at.target && at.target.id) tn.video = { id: at.target.id, imageUrl: src || '' };
      else if (src) tn.picture = src;
      tn.chuCu = p.message || tn.chuCu;
    } else if (cr.video_id) tn.video = { id: cr.video_id, imageUrl: cr.thumbnail_url || '' };
    else if (cr.image_hash) tn.imageHash = cr.image_hash;
    if (!tn.video && !tn.imageHash && !tn.picture) throw new Error('Quảng cáo mẫu không có ảnh / video dùng lại được.');
    if (!tn.pageId) throw new Error('Quảng cáo mẫu không có trang Facebook.');
    return tn;
  }
  async function taoQc(acc, tk, adsetId, tn, nd, link, ten) {
    const cr = await fbPost(`act_${acc}/adcreatives`, { name: cat('AI ' + ten, 100), object_story_spec: specQc(tn, nd, link), url_tags: UTM }, tk);
    const ad = await fbPost(`act_${acc}/ads`, { name: cat(ten, 200), adset_id: adsetId, creative: { creative_id: cr.id }, status: 'ACTIVE' }, tk);
    return ad.id;
  }
  // Đối tượng mới trên nền targeting của nhóm mẫu (giữ vị trí, ngôn ngữ, vị trí hiển thị)
  async function doiTuong(base, dt, tk) {
    const t = JSON.parse(JSON.stringify(base || {}));
    let khong = [];
    if (dt) {
      t.age_min = Math.max(18, Math.min(65, Math.round(Number(dt.tuoi_min) || 18)));
      t.age_max = Math.max(t.age_min, Math.min(65, Math.round(Number(dt.tuoi_max) || 65)));
      if (dt.gioi_tinh === 'nam') t.genders = [1]; else if (dt.gioi_tinh === 'nu') t.genders = [2]; else delete t.genders;
      const st = (dt.so_thich || []).map(x => cat(x, 60)).filter(Boolean).slice(0, 10);
      if (st.length) { const r = await timSoThich(st, tk); khong = r.khong; if (r.ok.length) t.flexible_spec = [{ interests: r.ok }]; else delete t.flexible_spec; }
      else delete t.flexible_spec;
    }
    if (!t.geo_locations) t.geo_locations = { countries: ['VN'] };
    return { t, khong };
  }
  const caiNhom = a => {
    const sp = { billing_event: a.billing_event || 'IMPRESSIONS', optimization_goal: a.optimization_goal };
    if (a.bid_strategy) sp.bid_strategy = a.bid_strategy;
    if (a.bid_amount) sp.bid_amount = String(a.bid_amount);
    if (a.promoted_object) sp.promoted_object = a.promoted_object;
    if (a.destination_type) sp.destination_type = a.destination_type;
    if (a.attribution_spec) sp.attribution_spec = a.attribution_spec;
    return sp;
  };
  const NHOM_F = 'id,name,campaign_id,effective_status,daily_budget,optimization_goal,billing_event,bid_strategy,bid_amount,promoted_object,destination_type,targeting,attribution_spec,created_time';

  /* ===== Lên camp ===== */
  async function lenCamp(login, b) {
    if (!laAdmin(login)) throw new Error('Chỉ admin cho AI lên camp.');
    if (!coKey()) throw new Error('Chưa có ANTHROPIC_API_KEY trong .env máy chủ.');
    const cfg = read().cfg;
    const acc = String(b.acc || cfg.acc || '');
    const m = await docMau(login, acc, b.mau);
    const { tk, c, a, ad } = m;
    if (!ad || !ad.creative) throw new Error('Camp mẫu chưa có quảng cáo để lấy ảnh / video.');
    const sp = { ten: cat(b.sp && b.sp.ten, 120), link: cat(b.sp && b.sp.link, 500), thongTin: cat(b.sp && b.sp.thongTin, 4000) };
    if (!sp.ten) throw new Error('Nhập tên sản phẩm.');
    if (!/^https?:\/\/\S+$/i.test(sp.link)) throw new Error('Nhập link trang đích (https://…).');
    const soNhom = Math.max(1, Math.min(5, Math.round(Number(b.soNhom) || 2)));
    const nsNhom = Math.max(cfg.minNS, round1k(Number(b.nsNhom) || 150000));
    const bat = b.bat !== false;
    const units = bat ? (await docAi(cfg, tk, acc).catch(() => ({ units: [] }))).units : [];
    if (bat && tongNsBat(units) + soNhom * nsNhom > cfg.tranNgay)
      throw new Error(`Vượt trần: nhóm AI đang bật ${fmt(tongNsBat(units))} đ + camp mới ${fmt(soNhom * nsNhom)} đ > ${fmt(cfg.tranNgay)} đ/ngày. Giảm số nhóm / ngân sách hoặc tạo ở trạng thái TẮT.`);
    const tn = await taiNguyen(ad.creative.id, tk);
    const tg = a.targeting || {};
    const prompt = `Lên 1 chiến dịch TEST cho sản phẩm dưới đây, ${soNhom} nhóm quảng cáo, mỗi nhóm 1 đối tượng khác nhau để so sánh
(nhóm đầu nên là đối tượng rộng như mẫu), mỗi nhóm 2 nội dung quảng cáo khác nhau rõ rệt. Ảnh / video dùng lại của quảng cáo mẫu
(${tn.video ? 'video' : 'ảnh'}), bạn chỉ viết chữ: "chu" (nội dung chính, 300–900 ký tự, xuống dòng hợp lý, có thể dùng ít emoji),
"tieu_de" (≤ 40 ký tự), "mo_ta" (≤ 60 ký tự).
Sản phẩm: ${sp.ten}
Thông tin sản phẩm (chỉ dùng thông tin này, không bịa giá / ưu đãi): """${sp.thongTin || '(không có — viết chung, không nêu giá)'}"""
Nội dung quảng cáo mẫu đang chạy (để tham khảo giọng văn, không chép nguyên): """${cat(tn.chuCu, 1500)}"""
Đối tượng của nhóm mẫu: tuổi ${tg.age_min || 18}–${tg.age_max || 65}, giới tính ${(tg.genders || []).join(',') === '1' ? 'nam' : (tg.genders || []).join(',') === '2' ? 'nữ' : 'tất cả'},
sở thích ${JSON.stringify((((tg.flexible_spec || [])[0] || {}).interests || []).map(x => x.name).slice(0, 10))}.
Sở thích: từ khoá ngắn để tìm trên Meta (tiếng Việt hoặc Anh), để trống = đối tượng rộng.
ten_camp: ngắn, chỉ phần sản phẩm / góc test (máy chủ tự ghép "${cfg.ma} - " và ngày).`;
    const { data, usage } = await goi({ system: HE_THONG, prompt, schema: SCHEMA_CAMP, effort: 'high' });
    const nhom = (data.nhom || []).slice(0, soNhom).map((n, i) => ({ ten: cat(n.ten, 80) || `Nhóm ${i + 1}`, dt: n.doi_tuong,
      qc: (n.qc || []).map(chuanNoiDung).filter(Boolean).slice(0, 3) })).filter(n => n.qc.length);
    if (!nhom.length) throw new Error('Claude không trả về nội dung quảng cáo dùng được.');
    const ten = cat(`${cfg.ma} - ${cat(data.ten_camp, 80) || sp.ten} - ${vnDay().slice(8, 10)}/${vnDay().slice(5, 7)}`, 200);
    const st = bat ? 'ACTIVE' : 'PAUSED';
    const log = [];
    let campId = null;
    try {
      const cp = { name: ten, objective: c.objective, status: st, special_ad_categories: c.special_ad_categories || [] };
      if (c.special_ad_category_country) cp.special_ad_category_country = c.special_ad_category_country;
      let r;
      try { r = await fbPost(`act_${acc}/campaigns`, { ...cp, is_adset_budget_sharing_enabled: false }, tk); }
      catch (e) { if (!/is_adset_budget_sharing_enabled/i.test(e.message || '')) throw e; r = await fbPost(`act_${acc}/campaigns`, cp, tk); }
      campId = r.id; log.push('camp ' + campId);
      const out = [];
      for (const n of nhom) {
        const { t, khong } = await doiTuong(a.targeting, n.dt, tk);
        const s = await fbPost(`act_${acc}/adsets`, { name: n.ten, campaign_id: campId, daily_budget: String(nsNhom), status: st, targeting: t, ...caiNhom(a) }, tk);
        const ads = [];
        for (let i = 0; i < n.qc.length; i++) ads.push(await taoQc(acc, tk, s.id, tn, n.qc[i], sp.link, `${n.ten} - ND ${i + 1}`));
        log.push(`nhóm ${s.id} (${ads.length} QC)`);
        out.push({ ten: n.ten, id: s.id, ads, khongTimThay: khong, qc: n.qc });
      }
      const rec = { at: new Date().toISOString(), by: login, acc, campId, ten, sp, nsNhom, nhom: out.length, bat, ghiChu: cat(data.ghi_chu, 500), usage };
      commit(s => { s.camps = [rec, ...s.camps].slice(0, 100); s.sp[campId] = sp; if (!s.cfg.acc) s.cfg.acc = acc; });
      addLog({ who: `${login} (AI tự lái)`, camp: campId, ten, viec: `AI lên camp ${out.length} nhóm (${bat ? 'BẬT' : 'TẮT'})`, ok: true });
      ghiLog({ loai: 'len_camp', by: login, ten, campId, nhanXet: rec.ghiChu, viec: out.map(n => ({ loai: 'nhom_moi', ten: n.ten, moi: nsNhom, ok: true, nd: n.qc })) });
      return { ok: true, campId, ten, nhom: out, ghiChu: rec.ghiChu, link: `https://adsmanager.facebook.com/adsmanager/manage/adsets?act=${acc}&selected_campaign_ids=${campId}` };
    } catch (e) {
      let xoa = '';
      if (campId) { try { await fbPost(campId, { status: 'DELETED' }, tk); xoa = ' Đã xoá camp tạo dở.'; } catch { xoa = ` Chưa xoá được camp tạo dở ${campId}.`; } }
      throw new Error(`Meta từ chối (${log.length ? 'đã làm: ' + log.join(', ') : 'chưa tạo gì'}): ${String(e.message || '').replace(/^Meta API:\s*/, '')}.${xoa}`);
    }
  }

  /* ===== Đọc camp AI thẳng từ Meta (kể cả nhóm tắt, camp chưa chi) ===== */
  async function docAi(cfg, tk, acc) {
    const r = await fbGet(`act_${acc}/campaigns`, { fields: 'id,name,effective_status,daily_budget,objective', limit: 200,
      filtering: [{ field: 'effective_status', operator: 'IN', value: ['ACTIVE', 'PAUSED'] }] }, tk);
    const cs = (r.data || []).filter(c => laCampAi(c.name, cfg.ma));
    const camps = [], units = [];
    if (!cs.length) return { camps, units, ids: [] };
    const ids = cs.map(c => String(c.id));
    const sets = await fbGet(`act_${acc}/adsets`, { fields: 'id,name,campaign_id,effective_status,status,daily_budget,created_time', limit: 500,
      filtering: [{ field: 'campaign.id', operator: 'IN', value: ids }, { field: 'effective_status', operator: 'IN', value: ['ACTIVE', 'PAUSED', 'CAMPAIGN_PAUSED', 'IN_PROCESS', 'WITH_ISSUES', 'PENDING_REVIEW', 'DISAPPROVED'] }] }, tk);
    cs.forEach((c, i) => camps.push({ mc: i, id: String(c.id), ten: c.name, on: c.effective_status === 'ACTIVE', cbo: Number(c.daily_budget) > 0 }));
    const campOf = new Map(camps.map(c => [c.id, c]));
    for (const a of sets.data || []) {
      const c = campOf.get(String(a.campaign_id));
      if (!c) continue;
      units.push({ ma: units.length, k: 's', id: String(a.id), ten: a.name, campMa: c.mc, campId: c.id, camp: c.ten,
        on: a.status === 'ACTIVE' && c.on, trangThai: a.effective_status, ns: Number(a.daily_budget) || 0, tao: a.created_time });
    }
    return { camps, units, ids };
  }
  async function chiTheoNhom(acc, tk, ids, preset) {
    if (!ids.length) return {};
    const r = await fbGet(`act_${acc}/insights`, { level: 'adset', date_preset: preset, fields: 'adset_id,spend,impressions,clicks,ctr,cpm', limit: 500,
      filtering: [{ field: 'campaign.id', operator: 'IN', value: ids }] }, tk);
    const out = {};
    for (const x of r.data || []) out[x.adset_id] = { chi: Number(x.spend) || 0, hien: Number(x.impressions) || 0, click: Number(x.clicks) || 0, ctr: Number(x.ctr) || 0, cpm: Number(x.cpm) || 0 };
    return out;
  }

  /* ===== 1 lượt tự lái ===== */
  async function chay({ tay = false, login = null } = {}) {
    const s0 = read(), cfg = s0.cfg;
    if (!cfg.acc) return { ok: false, error: 'Chưa chọn tài khoản quảng cáo cho AI.' };
    // Tắt tự lái: vẫn kiểm cầu dao mỗi 30 phút (camp AI vẫn chạy, Meta có thể tiêu lố ngân sách ngày)
    const chiNgat = !tay && !cfg.on;
    const got = commit(s => {
      const last = s.lastRun ? Date.parse(s.lastRun.at) : 0;
      if (!tay && Date.now() - last < ((chiNgat ? 30 : s.cfg.nhipPhut) - 1) * 60e3) return false;
      if (s.lastRun && s.lastRun.dang && Date.now() - last < 15 * 60e3) return false;
      s.lastRun = { at: new Date().toISOString(), pid: process.pid, dang: true };
      return true;
    });
    if (!got) return { ok: false, error: 'Đang có lượt khác chạy hoặc chưa tới nhịp.' };
    try { return await chay1(cfg, tay, login, chiNgat); }
    catch (e) { ghiLog({ loai: 'loi', by: login || 'tự động', loi: e.message }); return { ok: false, error: e.message }; }
    finally { commit(s => { if (s.lastRun) s.lastRun.dang = false; }); }
  }
  async function chay1(cfg, tay, login, chiNgat = false) {
    const acc = cfg.acc, tk = tokenForAcc(acc);
    if (!tk) throw new Error('Không có token cho TK quảng cáo của AI.');
    const day = vnDay(), yd = vnDay(-1);
    const { camps, units, ids } = await docAi(cfg, tk, acc);
    if (!units.length) { if (chiNgat) return { ok: true, viec: [] }; ghiLog({ loai: 'luot', by: login || 'tự động', nhanXet: 'Chưa có camp AI nào (bấm "AI lên camp").', viec: [] }); return { ok: true, viec: [] }; }
    const [nay, qua, oms, omsY] = await Promise.all([chiTheoNhom(acc, tk, ids, 'today'), chiTheoNhom(acc, tk, ids, 'yesterday'), omsToday(day), omsToday(yd)]);
    const chiNay = units.reduce((t, u) => t + ((nay[u.id] || {}).chi || 0), 0);
    // Cầu dao: chi tiêu hôm nay vượt trần → tắt hết, không bật lại trong ngày
    if (chiNay > cfg.tranNgay * cfg.ngatHeSo || read().ngat[day]) {
      const dangBat = units.filter(u => u.on);
      const tat = [];
      for (const u of dangBat) {
        try { await fbPost(u.id, { status: 'PAUSED' }, tk); tat.push({ loai: 'tat', ten: `${u.camp} › ${u.ten}`, ok: true }); }
        catch (e) { tat.push({ loai: 'tat', ten: `${u.camp} › ${u.ten}`, ok: false, loi: e.message }); }
      }
      const moi = !read().ngat[day];
      commit(s => { s.ngat[day] = s.ngat[day] || { at: new Date().toISOString(), chi: chiNay }; for (const k of Object.keys(s.ngat)) if (k < vnDay(-7)) delete s.ngat[k]; });
      if (moi || tat.length) {
        const nx = `🛑 Cầu dao: chi hôm nay (chưa thuế) ${fmt(chiNay)} đ > ${fmt(cfg.tranNgay * cfg.ngatHeSo)} đ → tắt ${tat.length} nhóm AI, mai mới chạy lại.`;
        ghiLog({ loai: 'ngat', by: login || 'tự động', nhanXet: nx, viec: tat, chi: chiNay });
        await bao(nx, tat);
      }
      return { ok: true, ngat: true, viec: tat };
    }
    if (chiNgat) return { ok: true, bo: 'tắt tự lái' };
    if (!tay && (vnHour() < cfg.gioTu || vnHour() >= cfg.gioDen)) return { ok: true, bo: 'ngoài giờ' };
    if (!oms) throw new Error('Không đọc được đơn OMS — AI không quyết (số kết quả sẽ sai).');
    const ac = alertCfg();
    const st = read();
    const dop = (o, id, cid, mot) => (o ? Math.max((o.s || {})[id] || 0, mot ? (o.c || {})[cid] || 0 : 0) : 0);
    const motNhom = new Map(camps.map(c => [c.id, units.filter(u => u.campId === c.id).length === 1]));
    const lanDoi = {};
    for (const l of st.log.slice(0, 60)) for (const v of l.viec || []) if (v.ok && v.id && !lanDoi[v.id]) lanDoi[v.id] = { luc: l.at, viec: v.loai, moi: v.moi };
    const rows = units.map(u => {
      const n = nay[u.id] || {}, q = qua[u.id] || {};
      const dn = dop(oms, u.id, u.campId, motNhom.get(u.campId)), dq = dop(omsY, u.id, u.campId, motNhom.get(u.campId));
      return { ma: u.ma, camp_ma: u.campMa, camp: u.camp, nhom: u.ten, bat: u.on, trang_thai_meta: u.trangThai, ngan_sach_ngay: u.ns,
        tao_luc: u.tao, hom_nay: { chi_sau_thue: Math.round((n.chi || 0) * tax), don: dn, hien_thi: n.hien || 0, click: n.click || 0, ctr: n.ctr || 0, cpm: Math.round(n.cpm || 0) },
        hom_qua: { chi_sau_thue: Math.round((q.chi || 0) * tax), don: dq }, lan_doi_gan_nhat: lanDoi[u.id] || null };
    });
    const sps = camps.map(c => ({ camp_ma: c.mc, camp: c.ten, bat: c.on, san_pham: st.sp[c.id] || null }));
    const gan = st.log.filter(l => l.loai === 'luot').slice(0, 5).map(l => ({ luc: l.at, nhan_xet: cat(l.nhanXet, 300),
      viec: (l.viec || []).filter(v => v.ok).map(v => `${v.loai} ${v.ten || ''}${v.moi ? ' → ' + v.moi : ''}`) }));
    const prompt = `Bây giờ ${hhmm()} ngày ${day} (giờ VN, ngày chạy tính từ 0h). Chi tiêu đã gồm thuế ${Math.round((tax - 1) * 100)}%, "don" = đơn về hệ thống bán hàng (OMS).
Ngưỡng công ty: CPA (chi / đơn) > ${fmt(ac.cprMax)} đ là ĐẮT; ≤ ${fmt(ac.lowCpa)} đ là RẺ. Nhóm 0 đơn đã chi ≥ ${fmt(ac.autoOffAt)} đ sẽ bị bot công ty tự tắt.
Trần của bạn: tổng ngân sách ngày (Meta, chưa thuế) các nhóm đang bật ≤ ${fmt(cfg.tranNgay)} đ (đang dùng ${fmt(tongNsBat(units))} đ).
Mỗi lần đổi ngân sách tối đa ±${cfg.maxPct}%, tối thiểu ${fmt(cfg.minNS)} đ. Tối đa ${cfg.maxViec} việc / lượt. Lượt tiếp sau khoảng ${cfg.nhipPhut} phút.
Lưu ý Meta: nhóm mới / vừa đổi ngân sách cần thời gian học — đừng đổi cùng 1 nhóm liên tục (xem lan_doi_gan_nhat), đừng kết luận khi chi còn ít.
Việc được làm (mỗi phần tử "viec"; trường không dùng thì để 0 / "" / mảng rỗng):
- "ngan_sach": ma = mã nhóm, ngan_sach = số mới (đ/ngày).
- "tat" / "bat": ma = mã nhóm.
- "them_qc": ma = mã nhóm, noi_dung = nội dung quảng cáo mới (chu 300–900 ký tự, tieu_de ≤ 40, mo_ta ≤ 60), dùng lại ảnh / video sẵn có của nhóm.
- "nhom_moi": ma = camp_ma, ten, ngan_sach, doi_tuong (tuoi_min, tuoi_max, gioi_tinh all|nam|nu, so_thich), noi_dung — nhóm đối tượng mới để test.
Không có gì đáng làm thì trả viec rỗng. "nhan_xet": 2–4 câu tình hình + kế hoạch. "ly_do": 1 câu có số liệu.

Camp + sản phẩm: ${JSON.stringify(sps)}
Nhóm: ${JSON.stringify(rows)}
Các lượt trước: ${JSON.stringify(gan)}`;
    const { data, usage } = await goi({ system: HE_THONG, prompt, schema: SCHEMA_LUOT, effort: 'high' });
    const { ok, bo } = kiemViec(data.viec, units, camps, cfg, { ngat: !!read().ngat[day] });
    const kq = [];
    for (const v of ok) {
      const r = { loai: v.loai, lyDo: cat(v.ly_do, 300) };
      try {
        if (v.loai === 'nhom_moi') {
          const c = camps.find(x => x.mc === v.ma);
          r.ten = `${c.ten} › ${cat(v.ten, 80) || 'Nhóm AI'}`; r.moi = v.moi; r.nd = [v.nd];
          const mau = units.find(u => u.campId === c.id);
          if (!mau) throw new Error('Camp chưa có nhóm nào để lấy cài đặt.');
          const a = await fbGet(mau.id, { fields: NHOM_F }, tk);
          const tn = await tnCuaNhom(mau.id, tk);
          const link = (st.sp[c.id] || {}).link || tn.link;
          if (!link) throw new Error('Không biết link trang đích của camp.');
          const { t, khong } = await doiTuong(a.targeting, v.doi_tuong, tk);
          const s = await fbPost(`act_${acc}/adsets`, { name: cat(v.ten, 80) || 'Nhóm AI', campaign_id: c.id, daily_budget: String(v.moi), status: 'ACTIVE', targeting: t, ...caiNhom(a) }, tk);
          await taoQc(acc, tk, s.id, tn, v.nd, link, `${cat(v.ten, 80) || 'Nhóm AI'} - ND 1`);
          r.id = s.id; if (khong.length) r.ghiChu = 'không tìm thấy sở thích: ' + khong.join(', ');
        } else {
          const u = v.u;
          r.id = u.id; r.ten = `${u.camp} › ${u.ten}`;
          if (v.loai === 'tat' || v.loai === 'bat') await fbPost(u.id, { status: v.loai === 'tat' ? 'PAUSED' : 'ACTIVE' }, tk);
          else if (v.loai === 'ngan_sach') { r.cu = u.ns; r.moi = v.moi; await fbPost(u.id, { daily_budget: String(v.moi) }, tk); }
          else if (v.loai === 'them_qc') {
            const tn = await tnCuaNhom(u.id, tk);
            const link = (st.sp[u.campId] || {}).link || tn.link;
            if (!link) throw new Error('Không biết link trang đích của camp.');
            r.nd = [v.nd];
            r.ad = await taoQc(acc, tk, u.id, tn, v.nd, link, `${u.ten} - ND AI ${hhmm()}`);
          }
        }
        r.ok = true;
        addLog({ who: 'AI tự lái', camp: r.id || '', ten: r.ten || '', viec: tenViec(r), ok: true });
      } catch (e) { r.ok = false; r.loi = String(e.message || '').replace(/^Meta API:\s*/, '').slice(0, 300); }
      kq.push(r);
    }
    const boList = bo.map(v => ({ loai: v.loai, ma: v.ma, lyDo: cat(v.ly_do, 200), lyDoBo: v.lyDoBo }));
    const tongChi = Math.round(chiNay * tax), tongDon = rows.reduce((t, r) => t + r.hom_nay.don, 0);
    ghiLog({ loai: 'luot', by: login || 'tự động', nhanXet: cat(data.nhan_xet, 1500), viec: kq, bo: boList, chi: tongChi, don: tongDon, usage });
    if (kq.length) await bao(`🤖 <b>AI tự lái</b> ${hhmm()} · hôm nay chi ${fmt(tongChi)} đ · ${tongDon} đơn\n💬 ${esc(cat(data.nhan_xet, 600))}`, kq);
    return { ok: true, nhanXet: data.nhan_xet, viec: kq, bo: boList };
  }
  // Tài nguyên + link trang đích của quảng cáo đầu tiên trong nhóm
  async function tnCuaNhom(adsetId, tk) {
    const ads = await fbGet(`${adsetId}/ads`, { fields: 'id,effective_status,creative{id,object_story_spec{link_data{link},video_data{call_to_action}}}', limit: 20 }, tk);
    const ad = (ads.data || []).find(x => x.effective_status === 'ACTIVE') || (ads.data || [])[0];
    if (!ad || !ad.creative) throw new Error('Nhóm chưa có quảng cáo để lấy ảnh / video.');
    const tn = await taiNguyen(ad.creative.id, tk);
    const sp = ad.creative.object_story_spec || {};
    tn.link = (sp.link_data || {}).link || (((sp.video_data || {}).call_to_action || {}).value || {}).link || '';
    return tn;
  }
  const tenViec = r => ({ ngan_sach: `Ngân sách ${fmt(r.cu)} → ${fmt(r.moi)} đ`, tat: 'Tắt nhóm', bat: 'Bật nhóm', them_qc: 'Thêm quảng cáo nội dung mới',
    nhom_moi: `Nhóm mới ${fmt(r.moi)} đ/ngày`, len_camp: 'Lên camp' })[r.loai] || r.loai;
  async function bao(text, kq) {
    const dong = (kq || []).map(r => `${r.ok ? '✅' : '❌'} ${esc(tenViec(r))}: ${esc(r.ten || '')}${r.lyDo ? '\n   ↳ ' + esc(r.lyDo) : ''}${r.ok ? '' : '\n   ⚠️ ' + esc(r.loi)}`).join('\n');
    const kb = { inline_keyboard: [[{ text: '⏸ Dừng AI tự lái', callback_data: 'ai|dung|0' }]] };
    for (const chatId of recipients({ employee: '\u0000chỉ admin' }, { ...alertCfg(), adminAll: true })) /* đang thử nghiệm: chỉ admin nhận */ await say(chatId, `${text}${dong ? '\n\n' + dong : ''}`, { reply_markup: kb }).catch(() => {});
  }
  async function tatHet(login) {
    const cfg = read().cfg, tk = tokenForAcc(cfg.acc);
    if (!tk) throw new Error('Không có token cho TK quảng cáo của AI.');
    const { units } = await docAi(cfg, tk, cfg.acc);
    const kq = [];
    for (const u of units.filter(x => x.on)) {
      try { await fbPost(u.id, { status: 'PAUSED' }, tk); kq.push({ loai: 'tat', ten: `${u.camp} › ${u.ten}`, ok: true }); }
      catch (e) { kq.push({ loai: 'tat', ten: `${u.camp} › ${u.ten}`, ok: false, loi: e.message }); }
    }
    commit(s => { s.cfg.on = false; });
    ghiLog({ loai: 'tat_het', by: login, nhanXet: `Tắt tự lái + tắt ${kq.filter(x => x.ok).length} nhóm AI.`, viec: kq });
    addLog({ who: login, camp: '', ten: 'Camp AI', viec: 'Tắt hết camp AI + dừng tự lái', ok: true });
    return { ok: true, viec: kq };
  }

  // Nút Telegram ai|dung (chỉ admin)
  async function onDung(login) {
    if (!login) return 'Telegram này chưa kết nối tài khoản dashboard.';
    try { if (!laAdmin(login)) return 'Chỉ admin dừng được AI.'; } catch (e) { return e.message; }
    commit(s => { s.cfg.on = false; });
    ghiLog({ loai: 'dung', by: `${login} (Telegram)`, nhanXet: 'Dừng tự lái (camp AI vẫn chạy như hiện tại).', viec: [] });
    return '⏸ Đã dừng AI tự lái. Camp AI giữ nguyên trạng thái — muốn tắt hết thì vào trang AI Ads.';
  }

  /* ===== So sánh AI với người ===== */
  async function soSanh(since, until, sp) {
    const [camps, st, cp] = await Promise.all([getCampaigns(since, until), typeof global.__adOrderStats === 'function' ? global.__adOrderStats(since, until) : null,
      sp && typeof global.__campProducts === 'function' ? global.__campProducts(since, until) : null]);
    const by = {};
    for (const r of (st && st.rows) || []) {
      const x = by[r.fb_campaign_id] ||= { don: 0, chot: 0, dt: 0 };
      x.don += r.don || 0; x.chot += r.chot || 0; x.dt += r.doanhThu || 0;
    }
    const ma = read().cfg.ma;
    const nhom = {};
    for (const c of camps || []) {
      if (sp) { const l = (cp && cp.camps[String(c.id)]) || []; if (!l.includes(sp)) continue; }
      const chi = (c.daily || []).reduce((t, d) => t + (d.spent || 0), 0) * tax;
      if (!(chi > 0)) continue;
      const ai = laCampAi(c.name, ma);
      const k = ai ? '🤖 AI' : (c.employee || 'Chưa xác định');
      const o = by[String(c.id)] || { don: 0, chot: 0, dt: 0 };
      const g = nhom[k] ||= { ten: k, ai, camp: 0, chi: 0, don: 0, chot: 0, dt: 0 };
      g.camp++; g.chi += chi; g.don += o.don; g.chot += o.chot; g.dt += o.dt;
    }
    const rows = Object.values(nhom).map(g => ({ ...g, chi: Math.round(g.chi), cpa: g.don ? Math.round(g.chi / g.don) : null,
      cpChot: g.chot ? Math.round(g.chi / g.chot) : null, tyLeChot: g.don ? Math.round(g.chot / g.don * 1000) / 10 : null,
      roas: g.chi ? Math.round(g.dt / g.chi * 100) / 100 : null })).sort((a, b) => (b.ai - a.ai) || b.chi - a.chi);
    const nguoi = rows.filter(r => !r.ai);
    const tg = k => nguoi.reduce((t, r) => t + r[k], 0);
    const tongNguoi = nguoi.length ? { chi: tg('chi'), don: tg('don'), chot: tg('chot'), dt: tg('dt') } : null;
    if (tongNguoi) Object.assign(tongNguoi, { cpa: tongNguoi.don ? Math.round(tongNguoi.chi / tongNguoi.don) : null,
      cpChot: tongNguoi.chot ? Math.round(tongNguoi.chi / tongNguoi.chot) : null, roas: tongNguoi.chi ? Math.round(tongNguoi.dt / tongNguoi.chi * 100) / 100 : null });
    return { ok: true, since, until, sp: sp || '', rows, tongNguoi, docDuocOms: !!st, sanPham: cp ? cp.products : null };
  }

  /* ===== API (chỉ admin) ===== */
  const admin = req => { const u = user(req).user; if (!laAdmin(u)) throw new Error('Chỉ admin.'); return u; };
  app.get('/api/ads-alert/ai/tl', wrap(async req => {
    admin(req);
    const s = read();
    return { ok: true, cfg: s.cfg, claude: await claudeInfo(), log: s.log.slice(0, 80), camps: s.camps.slice(0, 30), lastRun: s.lastRun,
      ngatHomNay: s.ngat[vnDay()] || null, nvAi: nvAi() };
  }));
  app.post('/api/ads-alert/ai/tl/cfg', express.json(), wrap(async req => {
    admin(req);
    const b = req.body || {};
    const cfg = commit(s => {
      if (b.on !== undefined) s.cfg.on = !!b.on;
      if (b.acc !== undefined && /^\d*$/.test(String(b.acc))) s.cfg.acc = String(b.acc);
      if (b.ma !== undefined && /^[\p{L}\p{N}]{1,10}$/u.test(String(b.ma))) s.cfg.ma = String(b.ma).toUpperCase();
      for (const [k, lo, hi] of [['tranNgay', 100000, 1e8], ['maxPct', 5, 50], ['minNS', 20000, 5e6], ['nhipPhut', 20, 720], ['maxViec', 1, 20], ['gioTu', 0, 23], ['gioDen', 1, 24]])
        if (b[k] !== undefined && Number.isFinite(Number(b[k]))) s.cfg[k] = Math.min(hi, Math.max(lo, Math.round(Number(b[k]))));
      if (b.ngatHeSo !== undefined && Number(b.ngatHeSo) >= 1 && Number(b.ngatHeSo) <= 2) s.cfg.ngatHeSo = Number(b.ngatHeSo);
      return s.cfg;
    });
    return { ok: true, cfg };
  }));
  app.post('/api/ads-alert/ai/tl/len-camp', express.json(), wrap(req => lenCamp(admin(req), req.body || {})));
  app.post('/api/ads-alert/ai/tl/chay', express.json(), wrap(req => chay({ tay: true, login: admin(req) })));
  app.post('/api/ads-alert/ai/tl/tat-het', express.json(), wrap(req => tatHet(admin(req))));
  app.get('/api/ads-alert/ai/tl/so-sanh', wrap(async req => {
    admin(req);
    const ok = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    const since = ok(req.query.since) ? req.query.since : vnDay(-6), until = ok(req.query.until) ? req.query.until : vnDay();
    return soSanh(since, until, cat(req.query.sp, 200));
  }));

  if (batHenGio) setInterval(() => chay().catch(e => console.error('[ADSAI-TL]', e.message)), 5 * 60e3).unref?.();
  return { onDung, chay, lenCamp };
}
