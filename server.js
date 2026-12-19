// server.js — Backend nối dashboard với Meta Marketing API
// HỖ TRỢ NHIỀU DOANH NGHIỆP (TOKEN_1, TOKEN_2, ...) + NHẬN DIỆN TÊN NHÂN VIÊN
// Yêu cầu Node.js 18 trở lên. Chạy: npm install → npm start → mở http://localhost:3000

import express from 'express';
import session from 'express-session';
import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { jsonStore } from './json-store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── fetchWithTimeout: tự huỷ request sau N giây để tránh treo vô hạn ──
const FETCH_TIMEOUT_MS = 30000; // 30 giây
function fetchWithTimeout(url, opts = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  return fetch(url, { ...opts, signal: ctrl.signal })
    .finally(() => clearTimeout(timer));
}
const app = express();

// Thư mục lưu dữ liệu NGOÀI project (không bị mất khi deploy). Khai báo SỚM
// vì nhiều phần bên dưới dùng tới. __dirname = .../ads.tdmjsc.com/nodejs
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', '..', 'data');
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) {}

const V = process.env.META_API_VERSION || 'v23.0';
const BASE = `https://graph.facebook.com/${V}`;

/* =========================================================================
   TÀI KHOẢN ĐĂNG NHẬP
   Danh sách tài khoản nằm ở FILE RIÊNG ./users.js do BẠN tự quản lý.
   → Cập nhật server.js sẽ KHÔNG ghi đè tài khoản của bạn nữa.
   → Bạn tự điền mật khẩu trong users.js (không cần gửi cho ai).
   Nếu chưa có file users.js, hệ thống dùng tạm 1 tài khoản admin mặc định.
   ========================================================================= */
let USERS = [{ user: 'admin', pass: 'DOI_MAT_KHAU_NAY', role: 'admin' }];
let TELEGRAM_CHAT_IDS = {};
import('./users.js')
  .then(mod => {
    if (Array.isArray(mod.USERS) && mod.USERS.length) USERS = mod.USERS;
    if (mod.TELEGRAM_CHAT_IDS) TELEGRAM_CHAT_IDS = mod.TELEGRAM_CHAT_IDS;
  })
  .catch(() => console.log('Chưa tìm thấy users.js — đang dùng tài khoản admin mặc định.'));

/* =========================================================================
   DANH SÁCH NHÂN VIÊN — Quản lý qua file employees.json (trang /employees.html)
   Hệ thống tự tìm tên trong tên chiến dịch Meta Ads để nhận diện nhân viên.
   ========================================================================= */
const EMP_FILE = path.join(DATA_DIR, 'employees.json');

// Dữ liệu mặc định (seed lần đầu nếu chưa có file)
const EMPLOYEES_DEFAULT = [
  { code: 'TD0',  short: 'Thắng',  full: 'Nguyễn Sỹ Thắng',   bhxh: 0, aliases: [], team: '', isLead: true, active: true },
  { code: 'TD1',  short: 'Trường',  full: 'Tạ Quang Trường',   bhxh: 598500, aliases: [], team: '', isLead: true, active: true },
  { code: 'TD2',  short: 'Phương',  full: 'Trịnh Đức Phương',  bhxh: 598500, aliases: [], team: '', isLead: true, active: true },
  { code: 'TD3',  short: 'Hiếu',    full: 'Nguyễn Trung Hiếu', bhxh: 577500, aliases: [], team: '', isLead: false, active: true },
  { code: 'TD4',  short: 'My',      full: 'Nguyễn Thị Trà My', bhxh: 577500, aliases: [], team: 'Tạ Quang Trường', isLead: false, active: true },
  { code: 'TD5',  short: 'Ánh',     full: 'Lê Thị Ánh',        bhxh: 577500, aliases: [], team: 'Tạ Quang Trường', isLead: false, active: true },
  { code: 'TD6',  short: 'Huân',    full: 'Nguyễn Duy Huân',   bhxh: 0,      aliases: [], team: 'Trịnh Đức Phương', isLead: false, active: true },
  { code: 'TD8',  short: 'Giang',   full: 'Vũ Hà Giang',       bhxh: 577500, aliases: [], team: '', isLead: false, active: true },
  { code: 'TD9',  short: 'Việt Hà', full: 'Đoàn Việt Hà',      bhxh: 577500, aliases: [], team: 'Trịnh Đức Phương', isLead: false, active: true },
  { code: 'TD10', short: 'Thuý An', full: 'Vũ Thuý An',         bhxh: 0,     aliases: ['Thúy An'], team: 'Trịnh Đức Phương', isLead: false, active: true },
  { code: 'TD11', short: 'Tuyết',   full: 'Lê Thị Ánh Tuyết',  bhxh: 0,      aliases: [], team: 'Trịnh Đức Phương', isLead: false, active: true },
  { code: 'TD12', short: 'Tùng',    full: 'Phạm Quang Tùng',   bhxh: 0,      aliases: [], team: 'Trịnh Đức Phương', isLead: false, active: true },
  { code: 'TD13', short: 'Phong',   full: 'Lưu Xuân Phong',    bhxh: 0,      aliases: [], team: 'Tạ Quang Trường', isLead: false, active: true },
  { code: 'TD14', short: 'Thu Phương', full: 'Nguyễn Thị Thu Phương', bhxh: 0, aliases: [], team: 'Tạ Quang Trường', isLead: false, active: true },
];

// Load/Save employees
// Máy chủ có thể chạy nhiều tiến trình, mỗi cái một EMPLOYEES trong bộ nhớ → KHÔNG ghi cả bộ nhớ ra file
// (tiến trình giữ bản cũ sẽ xoá thay đổi tiến trình khác vừa lưu, vd chia team ở trang Nhân viên).
//   • refreshEmployees()   đọc lại file khi file đổi (so mtime) — chạy đầu mỗi request + trong getTeamLead.
//   • commitEmployees(fn)  đọc file mới nhất → fn(list) sửa theo tên → ghi ngay (file tạm + đổi tên),
//                          bản trước đó chép sang employees.json.bak. fn trả về false thì không ghi.
// File chính hỏng/mất lúc khởi động → khôi phục từ .bak; chỉ khi cả hai đều không đọc được mới dùng DEFAULT.
const EMP_BAK = EMP_FILE + '.bak';
let EMPLOYEES = [];
let _empMtime = 0;
function parseEmpFile(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.employees;
  if (!Array.isArray(list)) throw new Error('sai định dạng');
  return list;
}
function refreshEmployees() {
  try {
    const mtime = fs.statSync(EMP_FILE).mtimeMs;
    if (mtime === _empMtime) return EMPLOYEES;
    EMPLOYEES = parseEmpFile(EMP_FILE);
    _empMtime = mtime;
  } catch {} // lỗi đọc → giữ bản trong bộ nhớ
  return EMPLOYEES;
}
function commitEmployees(fn) {
  let list;
  try { list = parseEmpFile(EMP_FILE); } catch { list = JSON.parse(JSON.stringify(EMPLOYEES)); }
  const out = fn(list);
  if (out === false) return out;
  try {
    try { parseEmpFile(EMP_FILE); fs.copyFileSync(EMP_FILE, EMP_BAK); } catch {} // chỉ sao lưu bản đọc được
    const tmp = EMP_FILE + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
    fs.renameSync(tmp, EMP_FILE);
    EMPLOYEES = list;
    _empMtime = fs.statSync(EMP_FILE).mtimeMs;
  } catch (e) { console.error('[employees] Lỗi ghi file:', e.message); }
  return out;
}
function loadEmployees() {
  let restored = null;
  try { parseEmpFile(EMP_FILE); } catch (e) {
    try { restored = parseEmpFile(EMP_BAK); console.error('[employees] employees.json lỗi (' + e.message + ') → khôi phục từ .bak'); }
    catch { if (fs.existsSync(EMP_FILE)) console.error('[employees] employees.json lỗi, không có .bak → dùng DEFAULT'); }
  }
  commitEmployees(list => {
    let migrated = false;
    if (restored) { list.splice(0, list.length, ...restored); migrated = true; }
    else if (!list.length && !fs.existsSync(EMP_FILE)) migrated = true;
    // Migration: nếu file cũ thiếu field team/isLead → bổ sung từ DEFAULT
    for (const emp of list) {
      if (emp.team === undefined || emp.isLead === undefined) {
        const def = EMPLOYEES_DEFAULT.find(d => d.full === emp.full);
        if (emp.team === undefined) { emp.team = def ? def.team : ''; migrated = true; }
        if (emp.isLead === undefined) { emp.isLead = def ? def.isLead : false; migrated = true; }
        if (emp.active === undefined) { emp.active = true; migrated = true; }
        if (emp.aliases === undefined) { emp.aliases = def ? def.aliases : []; migrated = true; }
      }
    }
    // Thêm NV mới từ DEFAULT mà file cũ chưa có
    for (const def of EMPLOYEES_DEFAULT) {
      if (!list.find(e => e.full === def.full)) {
        list.push(JSON.parse(JSON.stringify(def)));
        migrated = true;
      }
    }
    if (!migrated) { EMPLOYEES = list; return false; }
  });
  refreshEmployees();
}
loadEmployees();

// Tự sinh TEAM_LEAD từ danh sách nhân viên
function getTeamLead() {
  refreshEmployees();
  const map = {};
  const leads = EMPLOYEES.filter(e => e.isLead && e.active);
  for (const lead of leads) map[lead.full] = [];
  for (const e of EMPLOYEES) {
    if (!e.active || e.isLead || !e.team) continue;
    if (map[e.team]) map[e.team].push(e.full);
  }
  return map;
}

/* Nhận diện nhân viên: tách tên chiến dịch thành các "chữ" riêng, rồi tìm xem
   tên nhân viên có xuất hiện trọn vẹn như một (hoặc vài) chữ liền nhau không.
   - KHỚP CÓ DẤU: "Mỹ" sẽ KHÔNG bị tính thành "My"; "hiệu" không thành "Hiếu".
   - Tên 2 chữ như "Thúy An", "Việt Hà" được ưu tiên khớp trước.
   - Lưu ý: nhân viên phải viết đúng dấu tên mình trong tên chiến dịch.
     Nếu viết sai/thiếu dấu, chiến dịch đó sẽ rơi vào nhóm "Chưa xác định"
     để bạn nhìn thấy và sửa. */
function detectEmployee(name) {
  const raw = (name || '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

  // 1) Ưu tiên MÃ ở token ĐẦU TIÊN, vd "TD1-Trường-..." (chiến dịch từ T6 trở đi)
  if (raw.length) {
    const code = raw[0].toUpperCase();
    const byCode = EMPLOYEES.find(e => e.code && e.code.toUpperCase() === code);
    if (byCode) return byCode.full;
  }

  // 2) Không có mã -> nhận diện theo TÊN NGẮN như cũ (khớp CÓ DẤU, ưu tiên tên nhiều chữ)
  const tokens = raw.map(t => t.toLowerCase());
  const candidates = [];
  for (const e of EMPLOYEES) {
    for (const nm of [e.short, ...(e.aliases || [])]) {
      if (nm) candidates.push({ words: nm.toLowerCase().trim().split(/\s+/), full: e.full });
    }
  }
  candidates.sort((a, b) => b.words.length - a.words.length);
  for (const c of candidates) {
    const w = c.words;
    for (let i = 0; i + w.length <= tokens.length; i++) {
      let ok = true;
      for (let j = 0; j < w.length; j++) {
        if (tokens[i + j] !== w[j]) { ok = false; break; }
      }
      if (ok) return c.full;
    }
  }
  return 'Chưa xác định';
}

/* ---------- Đọc danh sách doanh nghiệp từ .env ---------- */
const SOURCES = [];
let n = 1;
while (process.env[`TOKEN_${n}`]) {
  SOURCES.push({
    token: process.env[`TOKEN_${n}`],
    accounts: (process.env[`ACCOUNTS_${n}`] || '').split(',').map(s => s.trim()).filter(Boolean),
    key: `TOKEN_${n}`,
    label: process.env[`TOKEN_${n}_NAME`] || '',   // tên tự đặt để dễ nhận (vd TOKEN_1_NAME=BM 1)
  });
  n++;
}
if (SOURCES.length === 0 && process.env.META_ACCESS_TOKEN) {
  SOURCES.push({
    token: process.env.META_ACCESS_TOKEN,
    accounts: (process.env.AD_ACCOUNT_IDS || '').split(',').map(s => s.trim()).filter(Boolean),
    key: 'META_ACCESS_TOKEN',
    label: process.env.META_ACCESS_TOKEN_NAME || '',
  });
}

const ACCOUNT_NAMES = {
  // Tên hiển thị cho từng tài khoản quảng cáo: 'ID': 'Tên'
  // (sửa tên bên phải dấu : nếu cần, GIỮ nguyên ID bên trái)
  '513728869887825': 'BM TD2.11',
  '635675708897994': 'BM TD2.22',
  '1297945788377836': 'BM 3.1',
  '3313861842124068': 'BM 3.2',
  '1343265570424604': 'BM 3.3',
  '1536801097926223': 'BM 3.4',
  '2746722209043513': 'BM 3.5',
  '932875756194538': 'BM 1.1',
  '1257974532611757': 'BM 1.2',
  '1460178049143518': 'BM 1.3',
  '927174399921442': 'BM 1.4',
  '4353143571590707': 'BM 1.5',
  '911948588381996': 'BM 5.1',
  '1050285000893195': 'BM 5.2',
  '2535220170264046': 'BM 5.3',
};

const RESULT_RULES = [
  { match: o => /MESSAGE|ENGAGEMENT/.test(o), label: 'tin nhắn',
    types: ['onsite_conversion.messaging_conversation_started_7d', 'onsite_conversion.total_messaging_connection'] },
  { match: o => /SALES|CONVERSION/.test(o),  label: 'đơn hàng',
    types: ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'] },
  { match: o => /LEAD/.test(o),              label: 'lead',
    types: ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead'] },
  { match: () => true,                        label: 'kết quả',
    types: ['link_click', 'landing_page_view'] },
];
function countResults(actions = [], objective = '') {
  const rule = RESULT_RULES.find(r => r.match(objective)) || RESULT_RULES[RESULT_RULES.length - 1];
  for (const t of rule.types) {
    const hit = actions.find(a => a.action_type === t);
    if (hit) return { value: Number(hit.value) || 0, label: rule.label };
  }
  return { value: 0, label: rule.label };
}

// Đơn Meta (Pixel) ghi nhận, để đối chiếu với đơn OMS trên trang Ads: sự kiện mua hàng
// (lấy loại đầu tiên có số, tránh cộng trùng omni_purchase với purchase); không có thì lấy lead
// (trang Ladipage có thể bắn Lead khi gửi form). dt = giá trị mua hàng (action_values).
const META_ORDER_TYPES = [RESULT_RULES[1].types, RESULT_RULES[2].types];
function metaOrders(actions = [], values = []) {
  for (const types of META_ORDER_TYPES) {
    for (const t of types) {
      const hit = actions.find(a => a.action_type === t);
      if (!hit) continue;
      const v = values.find(a => a.action_type === t);
      return { don: Number(hit.value) || 0, dt: Number(v && v.value) || 0 };
    }
  }
  return { don: 0, dt: 0 };
}

/* ─────────────────────────────────────────────────────────────────────────
   XỬ LÝ GIỚI HẠN TẦN SUẤT (RATE LIMIT) CỦA META  — mã 80004/subcode 2446079…
   Khi một tài khoản bị Meta chặn vì gọi quá nhiều, việc BẤM XEM LẠI LIÊN TỤC
   chỉ làm nó bị chặn lâu hơn. Nên ở đây ta:
     • nhận diện lỗi rate limit,
     • đặt "hạ nhiệt" (cooldown) theo TỪNG tài khoản → trong thời gian đó KHÔNG
       gọi Meta cho tài khoản ấy nữa, để hạn mức tự hồi,
     • đọc header usage của Meta để biết đã dùng bao nhiêu % hạn mức.
   ───────────────────────────────────────────────────────────────────────── */
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80000, 80003, 80004, 80005, 80006, 80014]);
function isRateLimitError(e) {
  return !!(e && (e.isRateLimit || RATE_LIMIT_CODES.has(Number(e.code)) || Number(e.subcode) === 2446079));
}
// Hạ nhiệt theo từng tài khoản quảng cáo: acc -> { until: timestamp, reason, at }
// Dùng chung giữa các tiến trình Node qua DATA_DIR/meta-cooldown.json (trước đây mỗi tiến trình một Map
// → tiến trình khác vẫn gọi tiếp TK đang bị Meta chặn, khiến bị chặn mãi; người dùng báo 14/12/2026).
const ACCT_COOLDOWN = new Map();
const COOLDOWN_STORE = jsonStore(path.join(DATA_DIR, 'meta-cooldown.json'), () => ({ c: {} }), { space: 0, tag: 'META-CD' });
let cdFileSeen = { mtime: -1 };
function syncCooldownFile() {
  let mtime = 0;
  try { mtime = fs.statSync(path.join(DATA_DIR, 'meta-cooldown.json')).mtimeMs; } catch { return; }
  if (mtime === cdFileSeen.mtime) return;
  cdFileSeen.mtime = mtime;
  const now = Date.now();
  for (const [acc, c] of Object.entries(COOLDOWN_STORE.read().c || {})) {
    if (!c || !(c.until > now)) continue;
    const cur = ACCT_COOLDOWN.get(acc);
    if (!cur || cur.until < c.until) ACCT_COOLDOWN.set(acc, c);
  }
}
const COOLDOWN_MS = Number(process.env.RL_COOLDOWN_MS || 15 * 60 * 1000); // mặc định 15 phút
function inCooldown(acc) {
  syncCooldownFile();
  const c = ACCT_COOLDOWN.get(acc);
  if (c && c.until > Date.now()) return c;
  if (c) ACCT_COOLDOWN.delete(acc);
  return null;
}
function setCooldown(acc, reason, ms = COOLDOWN_MS) {
  // Nếu đã có cooldown dài hơn thì giữ cái dài hơn
  const cur = ACCT_COOLDOWN.get(acc);
  const until = Date.now() + ms;
  if (cur && cur.until > until) return;
  const rec = { until, reason: reason || 'giới hạn tần suất API', at: Date.now() };
  ACCT_COOLDOWN.set(acc, rec);
  COOLDOWN_STORE.commit(s => {
    const now = Date.now();
    for (const k of Object.keys(s.c)) if (!(s.c[k] && s.c[k].until > now)) delete s.c[k];
    if (s.c[acc] && s.c[acc].until >= until) return false;
    s.c[acc] = rec;
  });
  console.warn(`[rate-limit] act_${acc} hạ nhiệt ~${Math.ceil(ms / 60000)} phút — ${reason || ''}`);
}
function clearCooldown(acc) {
  if (acc) ACCT_COOLDOWN.delete(acc); else ACCT_COOLDOWN.clear();
  COOLDOWN_STORE.commit(s => { if (acc) delete s.c[acc]; else s.c = {}; });
}
// Lỗi tạm thời phía Meta (code 1/2, "Service temporarily unavailable"): sau khi thử lại vẫn lỗi thì nghỉ ngắn TK đó
const isMetaTransient = e => !!e && ([1, 2].includes(Number(e.code)) || /temporarily unavailable|unknown error/i.test(e.message || ''));
// Đọc header usage của Meta (x-business-use-case-usage / x-ad-account-usage)
function readUsage(res, acc) {
  try {
    const raw = res.headers.get('x-business-use-case-usage') || res.headers.get('x-ad-account-usage');
    if (!raw) return;
    const obj = JSON.parse(raw);
    let arr = Array.isArray(obj) ? obj : (obj[acc] || obj[Object.keys(obj)[0]]);
    if (!Array.isArray(arr)) return;
    for (const u of arr) {
      const pct = Math.max(Number(u.call_count) || 0, Number(u.total_cputime) || 0, Number(u.total_time) || 0);
      const regain = Number(u.estimated_time_to_regain_access) || 0; // phút Meta ước tính
      if (regain > 0) setCooldown(acc, `Meta ước tính còn ~${regain} phút mới mở lại`, regain * 60 * 1000);
      else if (pct >= 95) setCooldown(acc, `đã dùng ${pct}% hạn mức API`, 5 * 60 * 1000);
    }
  } catch {}
}
// Tạo Error có gắn mã lỗi Meta để phía trên nhận diện được rate limit
function metaError(errObj, acc) {
  const err = new Error(`Meta API: ${errObj.message}`);
  err.code = errObj.code;
  err.subcode = errObj.error_subcode;
  err.isRateLimit = RATE_LIMIT_CODES.has(Number(errObj.code)) || Number(errObj.error_subcode) === 2446079;
  if (acc && err.isRateLimit) setCooldown(acc, errObj.message);
  return err;
}

async function fb(endpoint, params, token) {
  const url = new URL(`${BASE}/${endpoint}`);
  url.searchParams.set('access_token', token);
  for (const [k, v] of Object.entries(params || {}))
    url.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  const res = await fetchWithTimeout(url);
  const accMatch = /act_(\d+)/.exec(endpoint);
  const acc = accMatch ? accMatch[1] : null;
  if (acc) readUsage(res, acc);
  const json = await res.json();
  if (json.error) throw metaError(json.error, acc);
  return json;
}
// Ghi lên Meta (tắt/bật camp, đổi ngân sách — bot cảnh báo ads-alert.js). Token cần quyền ads_management.
async function fbPost(id, params, token) {
  const body = new URLSearchParams({ access_token: token });
  for (const [k, v] of Object.entries(params || {})) body.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  const res = await fetchWithTimeout(`${BASE}/${id}`, { method: 'POST', body });
  const json = await res.json();
  if (json.error) throw metaError(json.error, null);
  return json;
}
async function fbAll(endpoint, params, token) {
  const accMatch = /act_(\d+)/.exec(endpoint);
  const acc = accMatch ? accMatch[1] : null;
  let data = await fb(endpoint, params, token);
  let out = data.data || [];
  while (data.paging && data.paging.next) {
    const res = await fetchWithTimeout(data.paging.next);
    if (acc) readUsage(res, acc);
    data = await res.json();
    if (data.error) throw metaError(data.error, acc);
    out = out.concat(data.data || []);
  }
  return out;
}

function listDays(since, until) {
  const days = [];
  for (let d = new Date(since); d <= new Date(until); d.setDate(d.getDate() + 1))
    days.push(d.toISOString().slice(0, 10));
  return days;
}

// Lấy metadata NHIỀU object theo ID trong 1 lời gọi (?ids=a,b,c) — chia lô để URL không quá dài.
async function fbByIds(ids, fields, token, chunk = 50) {
  const out = {};
  for (let i = 0; i < ids.length; i += chunk) {
    const slice = ids.slice(i, i + chunk);
    if (!slice.length) continue;
    const data = await fb('', { ids: slice.join(','), fields }, token);
    Object.assign(out, data);
  }
  return out;
}
// Link trang đích của quảng cáo (ads[].land, cho dự phòng ghép đơn theo trang đích trong oms-ad-ref.js):
// chỉ giữ link web (bỏ link facebook / messenger / l.facebook.com chưa gỡ), tối đa 5.
function uniqLinks(arr) {
  const out = [];
  for (const u of arr) {
    const v = String(u || '').trim();
    if (!/^https?:\/\//i.test(v) || /(^|\.)(facebook|fb|messenger|instagram)\.(com|me)\//i.test(v.replace(/^https?:\/\//i, ''))) continue;
    if (!out.includes(v)) out.push(v);
  }
  return out.slice(0, 5);
}
// Link viết trong nội dung bài (quảng cáo không có nút / đính kèm, chỉ ghi link trong chữ, vd camp
// "Vòng tay định vị" 7/11/2026): link đầy đủ hoặc dạng "tdmjsc.com/trang" không có https://
function textLinks(...texts) {
  const out = [];
  for (const t of texts) {
    for (const m of String(t || '').matchAll(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s"'<>()]*/gi)) {
      const u = m[0].replace(/[.,;:!?…]+$/, '');
      out.push(/^https?:\/\//i.test(u) ? u : 'https://' + u);
    }
  }
  return uniqLinks(out);
}
function creativeLinks(cr) {
  if (!cr) return [];
  const sp = cr.object_story_spec || {};
  const cta = x => x?.call_to_action?.value?.link;
  const l = uniqLinks([cr.link_url, sp.link_data?.link, cta(sp.link_data), cta(sp.video_data), sp.template_data?.link,
    cta(sp.template_data), ...(sp.link_data?.child_attachments || []).map(c => c.link),
    ...(cr.asset_feed_spec?.link_urls || []).map(l => l.website_url)]);
  return l.length ? l : textLinks(cr.body, sp.link_data?.message, sp.video_data?.message, sp.photo_data?.caption,
    ...(cr.asset_feed_spec?.bodies || []).map(b => b.text));
}
// Cache link trang đích theo creative (DATA_DIR/ad-land.json): link quảng cáo gần như không đổi, sửa quảng
// cáo thì Meta tạo creative mới (id mới) → chỉ đọc từ Meta các creative chưa có trong cache. Creative không ra
// link thì thử lại sau 1 ngày; mục quá 90 ngày bỏ khỏi file. Mất file chỉ phải đọc lại, không mất dữ liệu.
const AD_LAND = jsonStore(path.join(DATA_DIR, 'ad-land.json'), () => ({ c: {} }), { space: 0, tag: 'AD-LAND' });
async function fillAdLandings(byCreative, token) {
  const now = Date.now();
  const cache = AD_LAND.read().c || {};
  const fresh = e => e && (e.l.length || now - e.at < 24 * 3600 * 1000);
  const todo = Object.keys(byCreative).filter(id => !fresh(cache[id]));
  const found = {};
  if (todo.length) {
    try {
      const crs = await fbByIds(todo, 'link_url,body,object_story_spec,asset_feed_spec{link_urls,bodies}', token);
      for (const id of todo) found[id] = creativeLinks(crs[id]);
      // Quảng cáo dùng bài có sẵn: creative không có link → đọc nút / đính kèm của bài
      const needPost = {};
      for (const id of todo) if (!found[id].length && byCreative[id].sid) (needPost[byCreative[id].sid] ||= []).push(id);
      const pids = Object.keys(needPost);
      if (pids.length) {
        const posts = await fbByIds(pids, 'call_to_action,attachments{unshimmed_url,url},message', token).catch(e => {
          if (isRateLimitError(e)) throw e; return {};
        });
        for (const pid in posts) {
          const p = posts[pid] || {};
          let urls = uniqLinks([p.call_to_action?.value?.link, ...(p.attachments?.data || []).map(a => a.unshimmed_url || a.url)]);
          if (!urls.length) urls = textLinks(p.message);
          for (const id of needPost[pid] || []) found[id] = urls;
        }
      }
    } catch (e) { if (isRateLimitError(e)) throw e; console.error('[AD-LAND]', e.message); }
    if (Object.keys(found).length) AD_LAND.commit(s => {
      s.c ||= {};
      for (const id in s.c) if (now - (s.c[id].at || 0) > 90 * 24 * 3600 * 1000) delete s.c[id];
      for (const id in found) s.c[id] = { l: found[id], at: now };
    });
  }
  for (const id in byCreative) {
    const l = found[id] || cache[id]?.l || [];
    for (const row of byCreative[id].rows) row.land = l;
  }
}
/* Lịch sử creative / bài viết của từng quảng cáo (người dùng yêu cầu 30/11/2026: xem link bài CŨ trước khi NV sửa
   quảng cáo sang bài mới — phòng chạy bài ngoài bằng tiền công ty rồi đổi lại bài công ty để che). Mỗi lần trang Ads
   đọc quảng cáo từ Meta, ghi creative id + story id (trang_bài) khi khác lần ghi trước. Meta không giữ creative cũ của
   quảng cáo nên chỉ có từ lúc bắt đầu ghi. File DATA_DIR/ad-creative-hist.json: a[adId] = { camp, seen, h: [{ c, s, at }] }
   (tối đa 20 mục / QC; QC không thấy quá 180 ngày bị bỏ). Chỉ commit khi có thay đổi hoặc `seen` cũ hơn 1 ngày. */
const AD_CR = jsonStore(path.join(DATA_DIR, 'ad-creative-hist.json'), () => ({ a: {} }), { space: 0, tag: 'AD-CR' });
function recordAdCreatives(rows) {
  const now = Date.now(), DAY = 864e5;
  const cur = AD_CR.read().a || {};
  const need = r => { const e = cur[r.id]; const last = e && e.h && e.h[e.h.length - 1];
    return !last || last.c !== r.c || (r.s && last.s !== r.s) || now - (e.seen || 0) > DAY; };
  if (!rows.some(need)) return;
  try {
    AD_CR.commit(s => {
      s.a ||= {};
      for (const id in s.a) if (now - (s.a[id].seen || 0) > 180 * DAY) delete s.a[id];
      for (const r of rows) {
        const e = (s.a[r.id] ||= { camp: r.camp, h: [] });
        e.camp = r.camp; e.seen = now;
        const last = e.h[e.h.length - 1];
        if (!last || last.c !== r.c) e.h.push({ c: r.c, s: r.s || '', at: now });
        else if (r.s && last.s !== r.s) { if (last.s) e.h.push({ c: r.c, s: r.s, at: now }); else last.s = r.s; }
        if (e.h.length > 20) e.h = e.h.slice(-20);
      }
    });
  } catch (e) { console.error('[AD-CR]', e.message); }
}
// id quảng cáo → lịch sử creative (cho hộp 🕘 lịch sử camp, ads-alert.js)
const adCreativeHist = ids => { const a = AD_CR.read().a || {}; const out = {}; for (const id of ids) if (a[id]) out[id] = a[id].h; return out; };

// Chia 1 mảng thành các lô nhỏ n phần tử.
function chunkArr(arr, n) { const r = []; for (let i = 0; i < arr.length; i += n) r.push(arr.slice(i, i + n)); return r; }

// Lấy insights theo TỪNG CỬA SỔ ngày nhỏ (mặc định 7 ngày) rồi gộp lại.
// Với tài khoản nhiều chiến dịch + khoảng ngày dài (vd cả tháng), gọi 1 lần cho
// toàn khoảng hay bị Meta trả lỗi "Please reduce the amount of data…" hoặc timeout
// → cả tài khoản bị rớt. Chia nhỏ theo tuần giúp mỗi lời gọi luôn trong giới hạn.
// Hạ META_INSIGHTS_WINDOW xuống 3 hoặc 1 nếu tài khoản quá nặng vẫn lỗi.
async function fbInsightsWindows(acc, baseParams, since, until, token, windowDays) {
  const W = Math.max(1, Number(windowDays || process.env.META_INSIGHTS_WINDOW || 7));
  const out = [];
  let s = new Date(since + 'T00:00:00Z');
  const end = new Date(until + 'T00:00:00Z');
  while (s <= end) {
    const wEnd = new Date(s);
    wEnd.setUTCDate(wEnd.getUTCDate() + W - 1);
    if (wEnd > end) wEnd.setTime(end.getTime());
    const ws = s.toISOString().slice(0, 10);
    const we = wEnd.toISOString().slice(0, 10);
    const rows = await fbAll(`act_${acc}/insights`, { ...baseParams, time_range: { since: ws, until: we } }, token);
    out.push(...rows);
    s = new Date(wEnd);
    s.setUTCDate(s.getUTCDate() + 1);
  }
  return out;
}

async function fetchAccount(acc, token, days, since, until) {
  const accName = ACCOUNT_NAMES[acc] || `TK ${acc}`;
  // Bỏ qua chiến dịch chi tiêu < ngưỡng (đ) trong khoảng ngày → khỏi kéo dữ liệu.
  // Chỉnh qua .env: MIN_CAMP_SPEND=0 nếu muốn lấy mọi chiến dịch CÓ phát sinh.
  const MIN_SPEND = Number(process.env.MIN_CAMP_SPEND ?? 100);

  // (A) LẤY INSIGHTS TRƯỚC. Facebook chỉ trả về chiến dịch CÓ chi tiêu/phân phối
  //     trong khoảng ngày → đây là cách rẻ nhất để biết chiến dịch nào đáng lấy,
  //     không phải kéo toàn bộ hàng trăm chiến dịch của tài khoản.
  //     Chia theo cửa sổ tuần để tài khoản nặng + cả tháng không bị Meta chặn/timeout.
  const insights = await fbInsightsWindows(acc, {
    level: 'campaign',
    fields: 'campaign_id,spend,actions,action_values,date_start',
    time_increment: 1,
    limit: 1000,
  }, since, until, token);

  // Tổng chi tiêu mỗi chiến dịch → chỉ giữ chiến dịch chi >= ngưỡng.
  const spendById = {};
  for (const row of insights)
    spendById[row.campaign_id] = (spendById[row.campaign_id] || 0) + Number(row.spend || 0);
  const keepIds = Object.keys(spendById).filter(id => spendById[id] >= MIN_SPEND);
  if (keepIds.length === 0) return []; // không có chiến dịch nào chi đáng kể → dừng, khỏi gọi thêm

  // (B) Metadata CHỈ cho các chiến dịch cần lấy (1 lời gọi / mỗi 50 chiến dịch).
  const meta = await fbByIds(keepIds, 'id,name,status,effective_status,daily_budget,lifetime_budget,objective', token);
  const byId = {};
  for (const id of keepIds) {
    const c = meta[id] || {};
    byId[id] = {
      acc, accName,
      id,
      name: c.name || `(camp ${id})`,
      employee: detectEmployee(c.name || ''),
      on: c.effective_status === 'ACTIVE',
      objective: c.objective || '',
      budget: Number(c.daily_budget || c.lifetime_budget || 0),
      daily: days.map(() => ({ spent: 0, results: 0 })),
      obj: 'kết quả',
      link: null,
      adsets: [],
    };
  }
  // Đổ chi tiêu + kết quả theo từng ngày (chỉ cho chiến dịch đã giữ).
  for (const row of insights) {
    const camp = byId[row.campaign_id];
    if (!camp) continue;
    const idx = days.indexOf(row.date_start);
    if (idx < 0) continue;
    const r = countResults(row.actions, camp.objective);
    const m = metaOrders(row.actions, row.action_values);
    camp.daily[idx] = { spent: Number(row.spend || 0), results: r.value, mDon: m.don, mDt: m.dt };
    camp.obj = r.label;
  }

  // Các lời gọi ad/adset dưới đây đều LỌC theo đúng chiến dịch đã giữ (campaign.id IN …)
  // nên chỉ kéo phần cần thiết, giảm mạnh số lời gọi so với kéo cả tài khoản.
  const idChunks = chunkArr(keepIds, 50);
  // Quảng cáo của từng nhóm (cho ô adid trên trang Ads, xem oms-ad-ref.js): id, tên, link chia sẻ bản xem trước
  const adsByAdset = {};
  const byCreative = {};

  await Promise.all([

    // (C) Link bài quảng cáo (cấp ad), ưu tiên ad đang chạy — chỉ cho chiến dịch đã giữ.
    (async () => {
      try {
        const chosen = {}, crRows = [];
        for (const ids of idChunks) {
          const ads = await fbAll(`act_${acc}/ads`, {
            fields: 'id,name,adset_id,campaign_id,effective_status,preview_shareable_link,creative{id,effective_object_story_id}',
            filtering: [{ field: 'campaign.id', operator: 'IN', value: ids }],
            limit: 500,
          }, token);
          for (const ad of ads) {
            const cid = ad.campaign_id;
            if (!cid || !byId[cid]) continue;
            if (ad.adset_id) {
              const row = { id: String(ad.id), name: ad.name || '', on: ad.effective_status === 'ACTIVE',
                preview: ad.preview_shareable_link || '', land: [] };
              (adsByAdset[ad.adset_id] ||= []).push(row);
              if (ad.creative?.id) (byCreative[ad.creative.id] ||= { sid: ad.creative.effective_object_story_id || '', rows: [] }).rows.push(row);
            }
            if (ad.creative?.id) crRows.push({ id: String(ad.id), camp: String(cid), c: String(ad.creative.id), s: String(ad.creative.effective_object_story_id || '') });
            // Bài đều ĐÃ ĐĂNG CÔNG KHAI lên page → trỏ thẳng vào BÀI GỐC: mở ra ngay
            // trên app điện thoại, có sẵn bình luận, KHÔNG có màn hình "chấp nhận" như
            // link xem trước. Phải dùng permalink.php?story_fbid=..&id=.. (dạng ghép
            // {page}_{post} app Facebook thường không mở được → báo "Nội dung không hiển thị").
            let link = null;
            if (ad.creative && ad.creative.effective_object_story_id) {
              const sid = String(ad.creative.effective_object_story_id);
              const us = sid.indexOf('_');
              link = us > 0
                ? `https://www.facebook.com/permalink.php?story_fbid=${sid.slice(us + 1)}&id=${sid.slice(0, us)}`
                : `https://www.facebook.com/${sid}`;
            }
            // Chỉ khi không lấy được bài gốc mới dùng link xem trước làm phương án dự phòng
            if (!link) link = ad.preview_shareable_link || null;
            if (!link) continue;
            const active = ad.effective_status === 'ACTIVE';
            if (!chosen[cid] || (active && !chosen[cid].active)) chosen[cid] = { link, active };
          }
        }
        for (const cid in chosen) byId[cid].link = chosen[cid].link;
        recordAdCreatives(crRows);
        await fillAdLandings(byCreative, token);
      } catch (e) { if (isRateLimitError(e)) throw e; /* lỗi khác: bỏ qua link */ }
    })(),

    // (D) Nhóm quảng cáo (ad set): ngân sách + chi tiêu — chỉ cho chiến dịch đã giữ.
    (async () => {
      try {
        const asById = {};
        for (const ids of idChunks) {
          const [adsets, asInsights] = await Promise.all([
            fbAll(`act_${acc}/adsets`, {
              fields: 'id,name,campaign_id,daily_budget,lifetime_budget,effective_status',
              filtering: [{ field: 'campaign.id', operator: 'IN', value: ids }],
              limit: 500,
            }, token),
            fbAll(`act_${acc}/insights`, {
              level: 'adset',
              fields: 'adset_id,spend,actions,action_values',
              time_range: { since, until },
              filtering: [{ field: 'campaign.id', operator: 'IN', value: ids }],
              limit: 1000,
            }, token),
          ]);
          for (const a of adsets) {
            if (!byId[a.campaign_id]) continue;
            asById[a.id] = {
              campaign_id: a.campaign_id,
              name: a.name,
              budget: Number(a.daily_budget || a.lifetime_budget || 0),
              on: a.effective_status === 'ACTIVE',
              spent: 0, results: 0,
            };
          }
          for (const row of asInsights) {
            const as = asById[row.adset_id];
            if (!as) continue;
            const objective = byId[as.campaign_id] ? byId[as.campaign_id].objective : '';
            as.spent = Number(row.spend || 0);
            as.results = countResults(row.actions, objective).value;
            const m = metaOrders(row.actions, row.action_values);
            as.mDon = m.don; as.mDt = m.dt;
          }
        }
        const budgetSum = {};
        for (const id in asById) {
          const as = asById[id];
          const camp = byId[as.campaign_id];
          if (!camp) continue;
          camp.adsets.push({ id, name: as.name, budget: as.budget, spent: as.spent, results: as.results, on: as.on,
            mDon: as.mDon || 0, mDt: as.mDt || 0 });
          if (as.on) budgetSum[as.campaign_id] = (budgetSum[as.campaign_id] || 0) + as.budget;
        }
        for (const cid in budgetSum) {
          if (byId[cid] && !byId[cid].budget) byId[cid].budget = budgetSum[cid];
        }
      } catch (e) { if (isRateLimitError(e)) throw e; /* lỗi khác: bỏ qua nhóm */ }
    })(),

  ]);
  for (const camp of Object.values(byId))
    for (const as of camp.adsets) as.ads = adsByAdset[as.id] || [];

  return Object.values(byId);
}

/* ---------- Đăng nhập ---------- */
app.set('trust proxy', 1);
// Lưu phiên đăng nhập ra FILE trong DATA_DIR để không bị đăng xuất khi deploy / khởi động lại.
// Trước đây: sessions.json trong thư mục project + mỗi tiến trình giữ cả bộ trong bộ nhớ rồi ghi đè
// cả file → tiến trình khác (Passenger chạy nhiều tiến trình) xoá phiên vừa đăng nhập, khởi động lại
// là mất. Giờ đọc file mới nhất mỗi lần get, ghi qua commit (sửa đúng 1 phiên, file tạm + đổi tên).
const SESS_FILE = path.join(DATA_DIR, 'sessions.json');
const SESS_OLD = path.join(__dirname, 'sessions.json');
try { if (!fs.existsSync(SESS_FILE) && fs.existsSync(SESS_OLD)) fs.copyFileSync(SESS_OLD, SESS_FILE); } catch {}
const SESS_STORE = jsonStore(SESS_FILE, () => ({}), { space: 0, tag: 'SESSION' });
const SESS_TOUCH_MS = 60 * 60 * 1000; // gia hạn ghi file tối đa 1 lần / giờ / phiên
const sessExp = (v) => { try { const e = JSON.parse(v)?.cookie?.expires; return e ? Date.parse(e) : 0; } catch { return 0; } };
class FileSessionStore extends session.Store {
  get(sid, cb) {
    try {
      const v = SESS_STORE.read()[sid];
      if (!v) return cb(null, null);
      const exp = sessExp(v);
      if (exp && exp < Date.now()) return cb(null, null);
      cb(null, JSON.parse(v));
    } catch (e) { cb(e); }
  }
  set(sid, sess, cb) {
    try {
      const now = Date.now();
      SESS_STORE.commit(s => {
        s[sid] = JSON.stringify(sess);
        for (const k of Object.keys(s)) { const e = sessExp(s[k]); if (e && e < now) delete s[k]; } // dọn phiên hết hạn
      });
      cb && cb(null);
    } catch (e) { cb && cb(e); }
  }
  destroy(sid, cb) {
    try { SESS_STORE.commit(s => { if (!(sid in s)) return false; delete s[sid]; }); cb && cb(null); }
    catch (e) { cb && cb(e); }
  }
  touch(sid, sess, cb) {
    try {
      // express-session gọi touch mỗi request → chỉ ghi khi hạn trong file cũ hơn 1 giờ
      SESS_STORE.commit(s => {
        if (!s[sid]) return false;
        const newExp = sess?.cookie?.expires ? Date.parse(sess.cookie.expires) : 0;
        if (!newExp || newExp - sessExp(s[sid]) < SESS_TOUCH_MS) return false;
        const cur = JSON.parse(s[sid]); cur.cookie = sess.cookie; s[sid] = JSON.stringify(cur);
      });
      cb && cb(null);
    } catch (e) { cb && cb(e); }
  }
}

app.use(session({
  store: new FileSessionStore(),
  secret: process.env.SESSION_SECRET || 'doi-thanh-mot-chuoi-bi-mat-ngau-nhien',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: 30 * 24 * 60 * 60 * 1000 }, // 30 ngày
}));
app.use(express.urlencoded({ extended: false }));
// /api/salary/ghim gửi cả bảng lương (có thể > 100 KB), /oms/api/zalo/anh gửi ảnh base64 → tự đọc body ở route
const jsonMacDinh = express.json();
// Đường nhận ảnh base64 tự dùng express.json() giới hạn lớn hơn: ghim lương, ảnh Zalo, ảnh việc Công Việc (Đặt SP test)
app.use((req, res, next) => req.path === '/api/salary/ghim' || req.path === '/oms/api/zalo/anh' || req.path === '/oms/api/kho/doi-soat-file' || /^\/oms\/api\/cv\/viec\/\d+\/anh$/.test(req.path) ? next() : jsonMacDinh(req, res, next));

function loginPage(error, next) {
  return `<!DOCTYPE html><html lang="vi" data-ui="dark"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Đăng nhập — Check ADS TDMJSC</title>
<style>
  body{margin:0;font-family:system-ui,sans-serif;background:#141C28;color:#fff;display:grid;place-items:center;min-height:100vh;}
  .box{background:#2A3A4E;border:1px solid rgba(255,255,255,.08);border-radius:16px;padding:30px 28px;width:320px;max-width:90vw;}
  h1{font-size:18px;margin:0 0 4px;} p{color:#A3BFC0;font-size:13px;margin:0 0 20px;}
  label{display:block;font-size:13px;color:#D0E3E1;margin:14px 0 6px;}
  input{width:100%;box-sizing:border-box;padding:11px 12px;border-radius:9px;border:1px solid rgba(255,255,255,.15);background:#141C28;color:#fff;font-size:14px;outline:none;}
  input:focus{border-color:#0E8C76;}
  button{width:100%;margin-top:20px;padding:12px;border:none;border-radius:9px;background:#0E8C76;color:#fff;font-size:15px;font-weight:600;cursor:pointer;}
  .err{background:#3a1d1d;color:#ffb4a8;font-size:13px;padding:9px 11px;border-radius:8px;margin-top:14px;}
</style><link rel="stylesheet" href="/ui.css"></head><body>
<form class="box" method="POST" action="/login">
  <h1>Check ADS TDMJSC</h1><p>Đăng nhập để xem báo cáo</p>
  <label>Tên đăng nhập</label><input id="fUser" name="user" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required>
  <label>Mật khẩu</label><input id="fPass" name="pass" type="password" autocomplete="current-password" required>
  <label style="display:flex;align-items:center;gap:8px;margin:14px 0 0;cursor:pointer"><input id="fRemember" type="checkbox" checked style="width:auto;margin:0"> Nhớ mật khẩu</label>
  ${error ? '<div class="err">Sai tên đăng nhập hoặc mật khẩu.</div>' : ''}
  ${SSO_NEXT.includes(next) ? `<input type="hidden" name="next" value="${next}">` : ''}
  <button type="submit">Đăng nhập</button>
</form>
<script>
// Điền sẵn tên + mật khẩu đã lưu trên máy này (app / WebView không có trình quản lý mật khẩu).
// Sai mật khẩu (?error) → xoá bản đã lưu để khỏi điền lại cái sai.
(function(){
  var K='tdmLogin', u=document.getElementById('fUser'), p=document.getElementById('fPass'), r=document.getElementById('fRemember');
  try {
    if (${error ? 'true' : 'false'}) localStorage.removeItem(K);
    var s = JSON.parse(localStorage.getItem(K) || 'null');
    if (s) { u.value = s.u || ''; p.value = s.p || ''; }
  } catch (e) {}
  u.form.addEventListener('submit', function(){
    try {
      if (r.checked) localStorage.setItem(K, JSON.stringify({u:u.value, p:p.value}));
      else localStorage.removeItem(K);
    } catch (e) {}
  });
})();
</script></body></html>`;
}

// Chính sách quyền riêng tư cho App Store (Privacy Policy URL + Support URL): công khai, không cần đăng nhập
app.get('/privacy', (req, res) => res.sendFile(path.join(__dirname, 'privacy.html')));
app.get('/login', (req, res) => res.send(loginPage(req.query.error, req.query.next)));
// Tài khoản users.js của NV đã xoá (nghỉ việc) ở trang Nhân viên (admin không bao giờ bị chặn)
const taiKhoanNghi = u => !!(u && u.role !== 'admin' && u.salaryName && typeof global.__nvDaNghi === 'function' && global.__nvDaNghi(u.salaryName));
global.__taiKhoanNghi = taiKhoanNghi;
app.post('/login', async (req, res) => {
  // Bỏ khoảng trắng thừa ở tên (bàn phím điện thoại / tự điền hay thêm dấu cách)
  const user = String(req.body.user || '').trim(), pass = String(req.body.pass || '');
  const u = USERS.find(x => x.user === user && x.pass === pass)
    || USERS.find(x => x.user.toLowerCase() === user.toLowerCase() && x.pass === pass);
  // NV đã xoá (nghỉ việc) ở trang Nhân viên → không đăng nhập được nữa (người dùng yêu cầu 14/12/2026)
  if (u && taiKhoanNghi(u)) return res.redirect('/login?error=1');
  if (!u) {
    // Tài khoản OMS (sale / kho…) không nằm trong users.js → đăng nhập OMS rồi chuyển sang trang OMS
    try {
      const om = global.__omsCheckLogin && await global.__omsCheckLogin(user, pass);
      if (om) { delete req.session.user; req.session.omsUser = om; return req.session.save(() => res.redirect(req.body.next === '/cong-viec.html' ? '/cong-viec.html' : '/oms-admin.html')); }
    } catch (e) { console.error('[login] kiểm tra tài khoản OMS lỗi:', e.message); }
    return res.redirect('/login?error=1');
  }
  // Bỏ tài khoản OMS của người đăng nhập trước trên cùng trình duyệt (phiên không bị huỷ khi đăng nhập lại tài khoản khác):
  // còn giữ thì Công Việc / OMS vẫn coi là người cũ (thấy "Việc của tôi" của người kia, gặp 18/12/2026)
  delete req.session.omsUser;
  req.session.user = { user: u.user, role: u.role, employees: u.employees || [], manager: u.manager || '', salaryName: u.salaryName || '', khongBoGhim: !!u.khongBoGhim, chiXem: !!u.chiXem };
  // Đăng nhập từ nút "Chat TMĐT" → quay lại đó (chỉ nhận đường dẫn trong danh sách cho phép)
  if (SSO_NEXT.includes(req.body.next)) return res.redirect(req.body.next);
  res.redirect(u.role === 'product' ? '/products.html' : (u.role === 'staff' ? '/my-salary.html' : '/'));
});
app.get('/logout', (req, res) => req.session.destroy(() => res.redirect('/login')));

// ===================================================================
//  SANG tmdt.tdmjsc.com (Chat TMĐT + Facebook) BẰNG TÀI KHOẢN ADS
//  Tạo "vé" ký HMAC bằng TMDT_SSO_SECRET (giống hệt ở .env của tmdt), hạn 60 giây,
//  tmdt chỉ nhận mỗi vé 1 lần. Chỉ admin và marketing (viewer) được sang.
//  Đặt TRƯỚC middleware đăng nhập để người chưa đăng nhập được đưa về /login?next=/go-tmdt.
// ===================================================================
const SSO_NEXT = ['/go-tmdt', '/cong-viec.html'];
const TMDT_URL = (process.env.TMDT_URL || 'https://tmdt.tdmjsc.com').replace(/\/$/, '');
app.get('/go-tmdt', (req, res) => {
  const me = req.session && req.session.user;
  if (!me) return res.redirect('/login?next=/go-tmdt');
  if (!['admin', 'viewer'].includes(me.role) || me.chiXem) return res.status(403).send('Tài khoản của bạn không được vào mục Chat TMĐT.');
  const secret = process.env.TMDT_SSO_SECRET;
  if (!secret) return res.status(500).send('Chưa cấu hình TMDT_SSO_SECRET trong .env.');
  const payload = Buffer.from(JSON.stringify({
    u: me.user,
    role: me.role,
    name: me.salaryName || me.user,
    exp: Date.now() + 60_000,
    n: crypto.randomBytes(12).toString('hex'),
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  res.redirect(`${TMDT_URL}/sso?t=${payload}.${sig}`);
});

// ===================================================================
//  GẮN MODULE THÁI LAN (an toàn — lỗi ở đây KHÔNG làm sập app chính)
//  Đặt TRƯỚC middleware bắt buộc đăng nhập để webhook Ladipage gọi được.
//  Import động mysql2 + module thailand, bọc try/catch toàn bộ.
// ===================================================================
(async () => {
  try {
    const [{ mountThailand }, mysqlMod] = await Promise.all([
      import('./thailand.js'),
      import('mysql2/promise'),
    ]);
    const mysql = mysqlMod.default || mysqlMod;
    mountThailand(app, { mysql, express, getCampaigns, QC_TAX: Number(process.env.QC_TAX || 0.11),
      loadOwners, normProd, detectEmployee,
      exposeCounter: (fn) => { global.__thaiOrderCounts = fn; } });
    // Expose cho Thailand salary sync
    // Getter: saveManual / khôi phục backup gán SALARY_MANUAL sang object mới, nên phải luôn
    // trả object hiện tại (giữ object lúc khởi động thì số đồng bộ Thái ghi vào bản cũ, không được lưu).
    Object.defineProperty(global, '__SALARY_MANUAL', { get: () => SALARY_MANUAL, configurable: true });
    global.__saveManual = saveManual;
  } catch (e) {
    console.error('[thailand] KHÔNG gắn được module (app chính vẫn chạy bình thường):', e.message);
  }
})();

// ===================================================================
//  OMS: đổi ID quảng cáo Meta (utm_content={{ad.id}}) → tên NV marketing
//  Ladipage gửi utm_content là ID ad/adset/chiến dịch thay cho tên NV → đọc tên
//  chiến dịch qua Graph API rồi nhận diện NV như trang Ads (detectEmployee).
//  Trả '' nếu không đọc được hoặc tên chiến dịch không ra NV.
// ===================================================================
const FB_ID_EMP_CACHE = new Map(); // id → { emp, at }
async function fbIdToEmployee(id) {
  id = String(id || '').trim();
  if (!/^\d{10,}$/.test(id)) return '';
  const hit = FB_ID_EMP_CACHE.get(id);
  // Có tên: nhớ mãi. Không ra tên: thử lại sau 30 phút (token có thể vừa được cấp quyền).
  if (hit && (hit.emp || Date.now() - hit.at < 30 * 60 * 1000)) return hit.emp;
  let emp = '';
  for (const src of SOURCES) {
    let name = '';
    try {
      // ad và adset có trường campaign; chiến dịch thì không → đọc name của chính nó
      const r = await fb(id, { fields: 'campaign{name}' }, src.token);
      name = r.campaign?.name || '';
    } catch {
      try { name = (await fb(id, { fields: 'name' }, src.token)).name || ''; } catch { /* token này không thấy ID */ }
    }
    if (!name) continue;
    const e = detectEmployee(name);
    if (e && e !== 'Chưa xác định') { emp = e; break; }
  }
  FB_ID_EMP_CACHE.set(id, { emp, at: Date.now() });
  return emp;
}
global.__fbIdToEmployee = fbIdToEmployee;

// ID Meta trong UTM của đơn OMS → { campaign_id, campaign_name, adset_id, adset_name, ad_id }
// (xem oms-ad-ref.js). Không biết trước là ad, nhóm hay chiến dịch → thử lần lượt: hỏi trường
// không có ở loại đó thì Meta báo lỗi. Quan hệ ad → nhóm → chiến dịch không đổi nên nhớ mãi;
// không token nào thấy ID thì trả null (thử lại sau 30 phút). Rate limit / lỗi mạng thì ném ra.
const FB_REF_CACHE = new Map(); // id → { ref, at }
async function fbAdRef(id) {
  id = String(id || '').trim();
  if (!/^\d{10,}$/.test(id)) return null;
  const hit = FB_REF_CACHE.get(id);
  if (hit && (hit.ref || Date.now() - hit.at < 30 * 60 * 1000)) return hit.ref;
  const kinds = [
    ['adset{id,name},campaign{id,name}', r => ({ ad_id: id, adset_id: r.adset?.id, adset_name: r.adset?.name,
      campaign_id: r.campaign?.id, campaign_name: r.campaign?.name })],
    ['name,campaign{id,name}', r => ({ adset_id: id, adset_name: r.name,
      campaign_id: r.campaign?.id, campaign_name: r.campaign?.name })],
    ['name,objective', r => ({ campaign_id: id, campaign_name: r.name })],
  ];
  let ref = null;
  outer: for (const src of SOURCES) {
    for (const [fields, map] of kinds) {
      try { ref = map(await fb(id, { fields }, src.token)); break outer; }
      catch (e) { if (isRateLimitError(e) || !('isRateLimit' in e)) throw e; /* lỗi Meta: sai loại / token không thấy */ }
    }
  }
  if (ref && !ref.campaign_id) ref = null;
  FB_REF_CACHE.set(id, { ref, at: Date.now() });
  return ref;
}
global.__fbAdRef = fbAdRef;
// Chiến dịch trang Ads của 1 ngày (dự phòng ghép đơn theo trang đích, oms.js __omsLandingGuess)
global.__getCampaignsDay = d => getCampaigns(d, d, { bg: true });
// Giá trị cột NV marketing của OMS → tên NV: ID Meta thì tra tên chiến dịch, chữ (vd tên
// chiến dịch "TD4 - My - Túi giữ lạnh…" do utm_content={{campaign.name}}) thì nhận diện trực tiếp.
// Đã đúng tên đầy đủ thì trả lại chính nó; không nhận ra được thì trả ''.
global.__mktToEmployee = async (v) => {
  v = String(v || '').trim();
  if (!v) return '';
  if (/^\d{10,}$/.test(v)) return fbIdToEmployee(v);
  if (EMPLOYEES.some(e => e.full === v)) return v;
  const e = detectEmployee(v);
  return e && e !== 'Chưa xác định' ? e : '';
};

// ===================================================================
//  Import động module OMS Việt Nam
// ===================================================================
(async () => {
  try {
    const [{ mountOMS }, mysqlMod] = await Promise.all([
      import('./oms.js'),
      import('mysql2/promise'),
    ]);
    const mysql = mysqlMod.default || mysqlMod;
    mountOMS(app, { mysql, express, getTeamLead });
  } catch (e) {
    console.error('[OMS] KHÔNG gắn được module (app chính vẫn chạy bình thường):', e.message);
  }
})();


// Phiên bản dashboard = commit git đang chạy (đọc 1 lần lúc tiến trình khởi động, nên chỉ đổi khi deploy xong
// và máy chủ đã khởi động lại). Mọi trang tải /ver.js: so định kỳ, khác → thanh "Đã có bản mới — Tải lại"
// (người dùng yêu cầu 3/12/2026, giống OMS). Không cần đăng nhập: chỉ là mã commit.
const APP_VERSION = (() => {
  try {
    const git = path.join(__dirname, '.git');
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return head;
    const ref = head.slice(4).trim();
    try { return fs.readFileSync(path.join(git, ref), 'utf8').trim(); } catch {}
    const line = fs.readFileSync(path.join(git, 'packed-refs'), 'utf8').split('\n').find(l => l.endsWith(' ' + ref));
    if (line) return line.split(' ')[0];
  } catch {}
  try { return String(Math.round(fs.statSync(path.join(__dirname, 'server.js')).mtimeMs)); } catch {}
  return String(Date.now());
})();
app.get('/api/version', (req, res) => res.set('Cache-Control', 'no-store').json({ v: APP_VERSION }));
app.get('/ver.js', (req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(__dirname, 'public', 'ver.js')));
// Từ đây trở xuống yêu cầu đăng nhập
app.use((req, res, next) => {
  // BỎ QUA mọi đường dẫn /thailand — module Thailand TỰ LO auth riêng (webhook + login riêng)
  // (mountThailand chạy async nên route /thailand đăng ký SAU middleware này → phải loại trừ ở đây)
  if (req.path === '/thailand' || req.path.startsWith('/thailand/')) return next();
  // Webhook bot "chat all" Telegram — tự kiểm tra secret_token (xem telegram-all.js)
  if (req.path === '/tg-all/webhook') return next();
  // Bot cảnh báo camp đắt (xem ads-alert.js): webhook tự kiểm tra secret_token, Mini App /tg-ads/app + /tg-ads/api/*
  // tự kiểm tra chữ ký initData của Telegram
  if (req.path.startsWith('/tg-ads/')) return next();
  // BỎ QUA mọi đường dẫn /oms — module OMS TỰ LO auth riêng
  if (req.path === '/oms' || req.path.startsWith('/oms/') || req.path === '/go-oms'
    || req.path === '/oms-admin.html' || req.path === '/oms-adid.html' || req.path === '/oms-kho-hang.html' || req.path === '/oms-ke-toan.html' || req.path === '/oms-ke-toan-hang.js' || req.path === '/oms-ke-toan-bao-cao.js' || req.path === '/oms-zalo.html' || req.path === '/sw-push.js'
    || req.path === '/cong-viec.html' || req.path === '/cv-badge.js'
    || req.path === '/oms-manifest.json' || req.path === '/api/oms-button'
    || req.path === '/ui.css' || req.path.startsWith('/vendor/')) return next(); // vendor: thư viện JS công khai (QR) cho trang OMS
  if (req.session && req.session.user) {
    // NV vừa bị xoá ở trang Nhân viên mà còn phiên cũ → đăng xuất
    if (taiKhoanNghi(req.session.user)) { req.session.user = null; delete req.session.omsUser; }
    else return next();
  }
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Chưa đăng nhập' });
  res.redirect('/login');
});

// Tài khoản chỉ xem (chiXem trong users.js, vd tài khoản demo Apple duyệt app): chặn mọi lệnh ghi
app.use((req, res, next) => {
  if (!(req.session && req.session.user && req.session.user.chiXem)) return next();
  if (req.method === 'GET' || req.method === 'HEAD' || req.path === '/login') return next();
  res.status(403).json({ ok: false, error: 'Tài khoản chỉ xem', message: 'Tài khoản demo chỉ xem, không thay đổi được dữ liệu.' });
});

// Leader xem được cả team: employees của phiên = danh sách trong users.js + NV đang làm có team = tên leader
// (menu Nhân viên). Tính lại mỗi request → thêm NV vào team là leader thấy ngay, không cần sửa users.js / đăng nhập lại.
function teamEmployees(base, salaryName) {
  const list = EMPLOYEES;
  const isLead = list.some(e => e.active !== false && e.isLead && e.full === salaryName);
  const merged = [...base];
  if (isLead) {
    if (!merged.includes(salaryName)) merged.push(salaryName);
    for (const e of list) if (e.active !== false && !e.isLead && e.team === salaryName && !merged.includes(e.full)) merged.push(e.full);
  }
  return merged;
}
// Quyền xem của 1 tài khoản đăng nhập khi không có phiên (bot cảnh báo ads-alert.js): { role, employees }
function employeesOfLogin(login) {
  refreshEmployees();
  const u = USERS.find(x => x.user === login);
  if (!u) return null;
  const base = u.employees || [];
  return { role: u.role, khongBoGhim: !!u.khongBoGhim,
    employees: u.role === 'viewer' && u.salaryName ? teamEmployees(base, u.salaryName) : base };
}
app.use((req, res, next) => {
  refreshEmployees();
  const u = req.session && req.session.user;
  if (!u || u.role !== 'viewer' || !u.salaryName) return next();
  const base = (USERS.find(x => x.user === u.user) || {}).employees || [];
  const merged = teamEmployees(base, u.salaryName);
  // Chỉ gán khi khác → phiên không bị ghi lại mỗi request
  if (JSON.stringify(merged) !== JSON.stringify(u.employees || [])) u.employees = merged;
  next();
});

// Cho trang biết người đang đăng nhập là ai (để ẩn/hiện menu, lọc theo người)
app.get('/api/me', (req, res) => {
  const u = req.session.user || {};
  const displayName = u.salaryName || u.manager || (u.employees && u.employees[0]) || u.user || '';
  res.json({ user: u.user, role: u.role, manager: u.manager || '', employees: u.employees || [], salaryName: u.salaryName || '', khongBoGhim: !!u.khongBoGhim, chiXem: !!u.chiXem, displayName });
});

// ====================== QUẢN LÝ NHÂN VIÊN (admin only) ======================
// Cơ cấu team (chỉ đọc) — cho MỌI user đã đăng nhập dùng để lọc theo team
app.get('/api/teams', (req, res) => {
  if (!req.session.user) return res.status(401).json({ ok: false });
  const teamLead = getTeamLead();
  // Đưa cả leader vào danh sách thành viên của chính team đó (để lọc bao gồm cả leader)
  const teams = {};
  for (const [lead, members] of Object.entries(teamLead)) {
    teams[lead] = [lead, ...members];
  }
  res.json({ ok: true, teams });
});
// Danh sách nhân viên
app.get('/api/employees', (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false });
  const leads = EMPLOYEES.filter(e => e.isLead && e.active).map(e => e.full);
  res.json({ ok: true, employees: EMPLOYEES.filter(e => e.active), leads, teamLead: getTeamLead() });
});
// Thêm nhân viên
app.post('/api/employees/add', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false });
  const { full, short: shortName, code, bhxh, aliases, team, isLead } = req.body || {};
  if (!full || !full.trim()) return res.json({ ok: false, message: 'Thiếu tên nhân viên' });
  const out = commitEmployees(list => {
    if (list.find(e => e.active && e.full === full.trim())) return false;
    // Tự tạo mã nếu không điền
    let empCode = (code || '').trim().toUpperCase();
    if (!empCode) {
      const maxNum = list.reduce((m, e) => { const n = parseInt((e.code || '').replace(/\D/g, ''), 10); return n > m ? n : m; }, 0);
      empCode = 'TD' + (maxNum + 1);
    }
    list.push({
      code: empCode, short: (shortName || '').trim() || full.trim().split(' ').pop(),
      full: full.trim(), bhxh: parseInt(bhxh) || 0, aliases: Array.isArray(aliases) ? aliases : [],
      team: (team || '').trim(), isLead: !!isLead, active: true,
    });
  });
  if (out === false) return res.json({ ok: false, message: 'Nhân viên đã tồn tại' });
  res.json({ ok: true });
});
// Sửa nhân viên
app.post('/api/employees/update', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false });
  const { full, ...fields } = req.body || {};
  if (!full) return res.json({ ok: false, message: 'Thiếu tên nhân viên' });
  const out = commitEmployees(list => {
    const emp = list.find(e => e.full === full);
    if (!emp) return false;
    // Cập nhật các field được gửi
    if (fields.short !== undefined) emp.short = fields.short;
    if (fields.code !== undefined) emp.code = fields.code;
    if (fields.bhxh !== undefined) emp.bhxh = parseInt(fields.bhxh) || 0;
    if (fields.team !== undefined) emp.team = fields.team;
    if (fields.isLead !== undefined) emp.isLead = !!fields.isLead;
    if (fields.aliases !== undefined) emp.aliases = Array.isArray(fields.aliases) ? fields.aliases : [];
  });
  if (out === false) return res.json({ ok: false, message: 'Không tìm thấy' });
  res.json({ ok: true });
});
// Xoá nhân viên (soft delete)
app.post('/api/employees/delete', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false });
  const { full } = req.body || {};
  const out = commitEmployees(list => {
    const emp = list.find(e => e.full === full);
    if (!emp) return false;
    emp.active = false;
  });
  if (out === false) return res.json({ ok: false, message: 'Không tìm thấy' });
  res.json({ ok: true });
});

// QUYỀN "product": chỉ được vào trang Sản phẩm + API sản phẩm của mình.
// Chặn Dashboard, Marketing và mọi API khác.
app.use((req, res, next) => {
  const me = req.session.user;
  // Dùng chung cho PTSP + staff: file giao diện chung (ui.css, báo bản mới) + menu Công Việc (oms-cong-viec.js).
  // Thiếu thì trang Công Việc gọi /oms/api/cv/me bị chuyển về trang khác → "Cannot read properties of undefined (reading 'ten')"
  // (người dùng báo 14/12/2026 với tài khoản PTSP).
  const chung = p => ['/ui.css', '/ver.js', '/api/version', '/cv-badge.js', '/cong-viec.html', '/manifest.json'].includes(p)
    || p.startsWith('/oms/api/cv/') || p.startsWith('/icons/');
  if (me && me.role === 'product') {
    const p = req.path;
    const allowed = chung(p) || p.startsWith('/vendor/') || p.startsWith('/oms/lib/') || ['/products.html', '/my-salary.html', '/giao-viec.html', '/logout', '/api/products/report', '/api/me', '/api/my-salary/months', '/api/my-salary/detail'].includes(p) || p === '/favicon.ico'
      || p === '/api/giao-viec' || p === '/api/giao-viec/task';   // Giao SP mới cho marketing (giao-viec.js)
    if (!allowed) {
      if (p.startsWith('/api/')) return res.status(403).json({ error: 'Không có quyền truy cập mục này.' });
      return res.redirect('/products.html');
    }
  }
  // QUYỀN "staff": chỉ xem lương của mình (my-salary.html)
  if (me && me.role === 'staff') {
    const p = req.path;
    const allowed = chung(p) || p.startsWith('/vendor/') || p.startsWith('/oms/lib/') || ['/my-salary.html', '/logout', '/api/me', '/api/my-salary/months', '/api/my-salary/detail'].includes(p) || p === '/favicon.ico';
    if (!allowed) {
      if (p.startsWith('/api/')) return res.status(403).json({ error: 'Không có quyền truy cập mục này.' });
      return res.redirect('/my-salary.html');
    }
  }
  // Marketing (viewer): chỉ Dashboard + Marketing, KHÔNG vào trang Sản phẩm
  if (me && me.role === 'viewer') {
    const p = req.path;
    if (p === '/products.html' || p.startsWith('/api/products')) {
      if (p.startsWith('/api/')) return res.status(403).json({ error: 'Không có quyền truy cập mục này.' });
      return res.redirect('/');
    }
  }
  // ── CHỈ ADMIN: trang Lương + Kết quả kinh doanh ──
  // Liệt kê tường minh để không sót khi thêm trang mới.
  if (me && me.role !== 'admin') {
    const p = req.path;
    const TRANG_CHI_ADMIN = [
      '/salary.html',              // Lương Marketing
      '/salary-product.html',      // Lương Phát triển sản phẩm
      '/salary-khac.html',         // Lương NV khác (sale, kho, kế toán) — API /api/salary-khac
      '/thuong-phat.html',         // Thưởng, Phạt Marketing — API /api/salary/thuong-mkt
      '/thuong-sp.html',           // Thưởng Sản phẩm (PTSP) — API /api/salary/thuong-sp
      '/ket-qua-kinh-doanh.html',  // Kết quả kinh doanh
      '/attribution.html',         // Đơn theo chiến dịch / nguồn
      '/ton-kho.html',             // Tồn kho (MISA AMIS)
      '/ten-hoa-don.html',         // Tên xuất hoá đơn theo lô
      '/thu-chi.html',             // Sổ quỹ tiền mặt (menu trong Kết quả kinh doanh)
      '/loi-nhuan-mkt.html',       // Lợi nhuận theo NV Marketing (menu trong KQKD) — API /api/business-result
    ];
    const API_CHI_ADMIN =
         p.startsWith('/api/attribution')       // Đơn theo chiến dịch / nguồn
      || p.startsWith('/api/salary')            // gồm cả /api/salary-product/*
      || p.startsWith('/api/business-result')   // Kết quả kinh doanh
      || p.startsWith('/api/thu-chi')           // Sổ quỹ tiền mặt
      || p.startsWith('/api/bank-accounts')     // STK nhân viên (chuyển lương)
      || p.startsWith('/api/ton-kho')           // Tồn kho (MISA AMIS)
      || p.startsWith('/api/meta-cache')        // ghim / xoá / nạp lại cache
      || p.startsWith('/api/admin/');
    if (TRANG_CHI_ADMIN.includes(p) || API_CHI_ADMIN) {
      if (p.startsWith('/api/')) return res.status(403).json({ error: 'Chỉ quản trị viên xem được mục này.' });
      return res.redirect('/');
    }
  }
  next();
});

// ── CHỈ ADMIN THẬT (KHÔNG gồm kế toán): trang "Dòng tiền / Tiền mặt" ──
//    Kế toán là tài khoản role='admin' nhưng khongBoGhim=true → BỊ CHẶN trang này.
//    Đặt sau block admin ở trên để người CHƯA đăng nhập đã được middleware phía
//    trước chuyển về /login, ở đây chắc chắn đã có req.session.user.
app.use((req, res, next) => {
  const me = req.session.user;
  if (!me) return next();
  const p = req.path;
  const laTrangDongTien = (p === '/dong-tien.html') || p.startsWith('/api/cash-flow');
  if (laTrangDongTien) {
    const adminThat = me.role === 'admin' && !me.khongBoGhim;
    if (!adminThat) {
      if (p.startsWith('/api/'))
        return res.status(403).json({ ok: false, message: 'Chỉ quản trị viên (không gồm kế toán) xem được mục này.' });
      return res.redirect('/');
    }
  }
  // AI Ads (ads-ai.js, ads-ai-tu-lai.js): đang thử nghiệm, chỉ admin (người dùng yêu cầu 18/12/2026)
  if ((p === '/ads-ai.html' || p.startsWith('/api/ads-alert/ai')) && me.role !== 'admin') {
    if (p.startsWith('/api/')) return res.status(403).json({ ok: false, error: 'AI Ads đang thử nghiệm: chỉ admin dùng được.' });
    return res.redirect('/');
  }
  // Cảnh báo camp qua Telegram (ads-alert.js): kế toán không dùng (người dùng chọn 3/11/2026)
  if ((p === '/ads-alert.html' || p === '/ads-ai.html' || p.startsWith('/api/ads-alert')) && me.role === 'admin' && me.khongBoGhim) {
    if (p.startsWith('/api/')) return res.status(403).json({ ok: false, error: 'Kế toán không dùng mục Cảnh báo Telegram.' });
    return res.redirect('/');
  }
  next();
});

// Bộ nhớ đệm tạm trong RAM: giữ kết quả theo từng khoảng ngày trong vài phút,
// để các lần mở/đăng nhập lại không phải gọi lại Meta -> nhanh hơn nhiều.
const DATA_CACHE = new Map();
const CACHE_MS = 3 * 60 * 1000; // 3 phút

// ===== CACHE VĨNH VIỄN cho các khoảng ngày ĐÃ QUA (chi tiêu Meta cố định) =====
// Lưu file trong DATA_DIR. Chỉ cache khi until < hôm nay (dữ liệu không còn đổi).
const META_CACHE_FILE = path.join(DATA_DIR, 'meta-cache.json');
let META_CACHE = {};
try { META_CACHE = JSON.parse(fs.readFileSync(META_CACHE_FILE, 'utf8')); } catch { META_CACHE = {}; }
let metaCacheSaveTimer = null;
function saveMetaCache() {
  // Gộp nhiều lần ghi trong 2 giây thành 1 lần để đỡ ghi đĩa liên tục
  clearTimeout(metaCacheSaveTimer);
  metaCacheSaveTimer = setTimeout(() => {
    try { fs.writeFileSync(META_CACHE_FILE, JSON.stringify(META_CACHE)); } catch (e) {}
  }, 2000);
}
// Khoảng [since, until] đã hoàn toàn nằm trong quá khứ chưa? (until < hôm nay theo giờ VN)
function isPastRange(until) {
  const today = new Date();
  // Giờ VN = UTC+7
  const vnNow = new Date(today.getTime() + 7 * 3600 * 1000);
  const todayStr = vnNow.toISOString().slice(0, 10);
  return until < todayStr; // until trước hôm nay → cố định
}

// Nạp 1 tài khoản, tự thử lại nếu lỗi (token nặng/timeout thỉnh thoảng rớt)
// QUAN TRỌNG: nếu dính RATE LIMIT thì KHÔNG thử lại dồn dập — đặt hạ nhiệt và
// thoát ngay, vì thử lại chỉ khiến Meta chặn lâu hơn.
async function fetchAccountRetry(acc, token, days, since, until, tries = 3) {
  // Đang trong thời gian hạ nhiệt → không gọi Meta, để hạn mức tự hồi.
  const cd = inCooldown(acc);
  if (cd) {
    const mins = Math.ceil((cd.until - Date.now()) / 60000);
    const e = new Error(`Đang tạm dừng vì giới hạn tần suất: ${cd.reason}. Thử lại sau ~${mins} phút.`);
    e.isRateLimit = true; e.cooldown = true;
    throw e;
  }
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try { return await fetchAccount(acc, token, days, since, until); }
    catch (e) {
      lastErr = e;
      // Rate limit: đặt hạ nhiệt rồi DỪNG hẳn — không thử lại.
      if (isRateLimitError(e)) { setCooldown(acc, e.message); throw e; }
      // Lỗi tạm thời khác (timeout/mạng): lùi theo cấp số nhân có nhiễu (2s → 4s → 8s).
      if (i < tries - 1) await sleep(Math.min(8000, 2000 * 2 ** i) + Math.floor(Math.random() * 500));
    }
  }
  if (isMetaTransient(lastErr)) setCooldown(acc, lastErr.message, 3 * 60 * 1000);
  throw lastErr;
}
// ── Chống gọi trùng: nếu 1 khoảng ĐANG được nạp, mọi yêu cầu khác dùng chung
//    cùng một promise thay vì gọi Facebook lần nữa (tránh "bão gọi" khi bấm lại
//    nhiều lần — chính là thứ dễ làm dính rate limit và nghẽn khi kéo cả tháng). ──
const INFLIGHT = new Map();
// Kết quả nạp THIẾU (có TK lỗi) gần nhất theo khoảng ngày — chỉ cho việc chạy nền dùng tạm (getCampaigns opts.bg)
const PARTIAL = new Map();
const BG_GAP_PAST = 60 * 60e3, BG_GAP_TODAY = 10 * 60e3;
const BG_TRY = jsonStore(path.join(DATA_DIR, 'meta-bg-try.json'), () => ({ t: {} }), { space: 0, tag: 'META-BG' });
const WARMING = Symbol('warming'); // tín hiệu "đang nạp ngầm" cho các endpoint

// Bot cảnh báo (ads-alert.js) vừa tắt/bật/đổi ngân sách trên Meta → bỏ cache RAM nạp trước lúc đó, ở MỌI tiến trình
// (mỗi tiến trình một DATA_CACHE riêng → đánh dấu bằng thời điểm sửa file mốc trong DATA_DIR).
const ADS_CHANGED_FILE = path.join(DATA_DIR, 'ads-meta-changed.stamp');
function adsChangedAt() { try { return fs.statSync(ADS_CHANGED_FILE).mtimeMs; } catch { return 0; } }
function markAdsChanged() { try { fs.writeFileSync(ADS_CHANGED_FILE, new Date().toISOString()); } catch (e) { console.error('[ADS] ghi mốc sửa Meta lỗi:', e.message); } }
const ramFresh = c => c && c.complete && Date.now() - c.at < CACHE_MS && c.at > adsChangedAt();

// Đọc NHANH cache có sẵn (đồng bộ), KHÔNG gọi Facebook — để endpoint quyết định
// phục vụ ngay hay nạp ngầm. Trả về mảng campaigns nếu có cache, ngược lại null.
function cachedCampaigns(since, until) {
  const key = since + '|' + until;
  const rec = META_CACHE[key];
  if (rec && rec.pinned && Array.isArray(rec.campaigns)) return rec.campaigns;         // đã ghim
  if (isPastRange(until) && rec && Array.isArray(rec.campaigns)) return rec.campaigns;  // khoảng đã qua
  const c = DATA_CACHE.get(key);
  if (ramFresh(c)) return c.campaigns;                                                  // RAM 3 phút
  return null;
}

// Nạp toàn bộ campaign (mọi tài khoản) từ Facebook + lưu cache. CHỈ lưu đệm khi
// nạp ĐỦ tất cả tài khoản, để tránh lưu nhầm dữ liệu thiếu (gây dashboard về 0).
async function fetchAllAccounts(since, until, days, key, past) {
  const startedAt = Date.now();   // mốc cache = lúc BẮT ĐẦU nạp (sửa Meta trong lúc nạp thì bản này coi như cũ)
  const accList = [];
  for (const src of SOURCES)
    for (const acc of src.accounts)
      accList.push({ acc, token: src.token });

  // Chạy theo LÔ, nghỉ giữa các lô để không dội quá nhiều lời gọi cùng lúc lên
  // Meta → giảm nguy cơ dính rate limit. NHƯNG khoảng ngày CÀNG NGẮN thì dữ liệu
  // càng nhẹ, rủi ro rate limit càng thấp → cho chạy SONG SONG nhiều tài khoản
  // hơn và (gần như) bỏ thời gian nghỉ để tải nhanh hơn hẳn.
  //   • ≤ 3 ngày  : lô lớn, gần như không nghỉ  (mặc định 6 TK/lô, nghỉ 200ms)
  //   • ≤ 10 ngày : lô vừa                        (mặc định 4 TK/lô, nghỉ 600ms)
  //   • dài hơn   : giữ nguyên như cũ (thận trọng) (mặc định 2 TK/lô, nghỉ 1200ms)
  // Có thể ép cứng qua .env META_BATCH / META_BATCH_GAP_MS (áp cho mọi khoảng).
  const nDays = Array.isArray(days) ? days.length : 1;
  let BATCH, BATCH_GAP_MS;
  if (process.env.META_BATCH || process.env.META_BATCH_GAP_MS) {
    BATCH = Math.max(1, Number(process.env.META_BATCH || 2));
    BATCH_GAP_MS = Number(process.env.META_BATCH_GAP_MS || 1200);
  } else if (nDays <= 3) {
    BATCH = Math.max(1, Number(process.env.META_BATCH_SMALL || 6));
    BATCH_GAP_MS = Number(process.env.META_BATCH_GAP_SMALL_MS || 200);
  } else if (nDays <= 10) {
    BATCH = Math.max(1, Number(process.env.META_BATCH_MED || 4));
    BATCH_GAP_MS = Number(process.env.META_BATCH_GAP_MED_MS || 600);
  } else {
    BATCH = Math.max(1, Number(process.env.META_BATCH_BIG || 2));
    BATCH_GAP_MS = Number(process.env.META_BATCH_GAP_BIG_MS || 1200);
  }
  const campaigns = [];
  let failed = 0;
  const emptyAccts = [];   // tài khoản trả về THÀNH CÔNG nhưng RỖNG
  const issues = [];       // tài khoản LỖI + lý do (để hiển thị & chẩn đoán)
  for (let b = 0; b < accList.length; b += BATCH) {
    const slice = accList.slice(b, b + BATCH);
    const results = await Promise.allSettled(
      slice.map(a => fetchAccountRetry(a.acc, a.token, days, since, until))
    );
    results.forEach((r, j) => {
      const acc = slice[j].acc;
      if (r.status === 'fulfilled') {
        const arr = r.value || [];
        campaigns.push(...arr);
        if (arr.length === 0) emptyAccts.push(acc);
      } else {
        failed++;
        const e = r.reason || {};
        issues.push({
          acc,
          accName: ACCOUNT_NAMES[acc] || `TK ${acc}`,
          rateLimit: isRateLimitError(e),
          message: (e && e.message) || 'lỗi không rõ',
        });
      }
    });
    if (b + BATCH < accList.length) await sleep(BATCH_GAP_MS);
  }
  // Lưu lại lần nạp gần nhất để endpoint chẩn đoán / báo cáo marketing đọc được
  global.__lastFetchIssues = { at: new Date().toISOString(), key, issues };

  // "Đủ dữ liệu" = không tài khoản nào LỖI và có ít nhất 1 campaign.
  const complete = (failed === 0);
  const fullData = (failed === 0 && campaigns.length > 0);

  if (complete) {
    DATA_CACHE.set(key, { at: startedAt, campaigns, complete: true });
    PARTIAL.delete(key);
  } else PARTIAL.set(key, { at: Date.now(), campaigns });
  // Khoảng đã qua + lấy đủ → LƯU VĨNH VIỄN (không đụng vào bản đã ghim)
  if (past && fullData && !(META_CACHE[key] && META_CACHE[key].pinned)) {
    META_CACHE[key] = { at: new Date().toISOString(), campaigns };
    saveMetaCache();
    console.log(`[getCampaigns] Đã lưu cache vĩnh viễn ${key}: ${campaigns.length} campaign, ${emptyAccts.length} TK rỗng`);
  }
  if (past && !fullData) {
    console.warn(`[getCampaigns] KHÔNG lưu cache vĩnh viễn cho ${key}: failed=${failed}, tổng campaign=${campaigns.length}`);
  }
  return campaigns;
}

async function getCampaigns(since, until, opts = {}) {
  const days = listDays(since, until);
  const key = since + '|' + until;
  const past = isPastRange(until);
  const force = !!opts.force;   // ép nạp lại từ Facebook, bỏ qua cache thường

  // (0) CACHE ĐÃ GHIM: số liệu đã xác nhận đúng → luôn dùng, kể cả khi force.
  const rec = META_CACHE[key];
  if (rec && rec.pinned && Array.isArray(rec.campaigns)) return rec.campaigns;
  // (1) Khoảng đã qua có cache file → trả luôn, không gọi Facebook.
  if (!force && past && rec && Array.isArray(rec.campaigns)) return rec.campaigns;
  // (2) Cache RAM ngắn hạn (3 phút) cho khoảng có hôm nay.
  if (!force) {
    const cached = DATA_CACHE.get(key);
    if (ramFresh(cached)) return cached.campaigns;
  }

  // (2b) Việc chạy nền (ghép đơn theo trang đích OMS / Thái, giao việc PTSP): KHÔNG nạp lại Meta liên tục.
  //      Trước đây mỗi đơn chưa ghép gọi getCampaigns(ngày) → ngày thiếu dữ liệu (1 TK lỗi) không có cache
  //      nên MỖI ĐƠN nạp lại mọi TK, mỗi 30 phút, ở mọi tiến trình → Meta chặn mãi (người dùng báo 14/12/2026).
  //      Nay: có kết quả thiếu gần đây thì dùng tạm; mỗi khoảng ngày chỉ 1 lần nạp nền / BG_GAP (mọi tiến trình).
  if (opts.bg && !force) {
    const ram = DATA_CACHE.get(key);
    const pt = [ram && ram.complete && ram.at > adsChangedAt() ? ram : null, PARTIAL.get(key)].filter(Boolean).sort((x, y) => y.at - x.at)[0];
    const gap = past ? BG_GAP_PAST : BG_GAP_TODAY;
    if (pt && Date.now() - pt.at < gap) return pt.campaigns;
    if (!INFLIGHT.has(key)) {
      const now = Date.now();
      const { out } = BG_TRY.commit(s => {
        for (const k of Object.keys(s.t)) if (now - s.t[k] > 6 * 3600e3) delete s.t[k];
        if (s.t[key] && now - s.t[key] < gap) return false;
        s.t[key] = now;
      });
      if (out === false) return pt ? pt.campaigns : [];
    }
  }

  // (3) Chống gọi trùng: nếu đang nạp key này thì dùng chung, không gọi Facebook lần nữa.
  //     Job vẫn chạy tới khi xong (kể cả client đã rời đi) nên cache vẫn được lưu.
  if (INFLIGHT.has(key)) return INFLIGHT.get(key);
  const job = fetchAllAccounts(since, until, days, key, past).finally(() => INFLIGHT.delete(key));
  INFLIGHT.set(key, job);
  return job;
}

// Xoá cache RAM (dùng chung cho các endpoint xoá cache)
function clearRamCache(keys) {
  if (!keys) { DATA_CACHE.clear(); return; }
  for (const k of keys) DATA_CACHE.delete(k);
}

/* CHẨN ĐOÁN SỨC KHOẺ TÀI KHOẢN QUẢNG CÁO (admin)
   GET /api/admin/account-health
   → Xem tài khoản nào đang bị hạ nhiệt vì rate limit + lỗi của lần nạp gần nhất.
     KHÔNG gọi lại Meta (tránh làm nặng thêm). */
app.get('/api/admin/account-health', (req, res) => {
  const me = req.session && req.session.user;
  if (!me || me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const now = Date.now();
  const cooldowns = [];
  syncCooldownFile();
  for (const [acc, c] of ACCT_COOLDOWN.entries()) {
    if (c.until <= now) continue;
    cooldowns.push({
      acc,
      accName: ACCOUNT_NAMES[acc] || `TK ${acc}`,
      conLaiPhut: Math.ceil((c.until - now) / 60000),
      lyDo: c.reason,
    });
  }
  res.json({ ok: true, now: new Date().toISOString(), cooldowns, lastFetch: global.__lastFetchIssues || null });
});

/* Xoá hạ nhiệt thủ công khi bạn chắc Meta đã hồi:
   GET /api/admin/reset-cooldown        → xoá tất cả
   GET /api/admin/reset-cooldown?acc=ID → xoá 1 tài khoản */
app.get('/api/admin/reset-cooldown', (req, res) => {
  const me = req.session && req.session.user;
  if (!me || me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  clearCooldown(req.query.acc ? String(req.query.acc) : null);
  res.json({ ok: true, cleared: req.query.acc || 'all' });
});

// XÓA CACHE ngân sách Meta đã lưu (dùng khi cache bị lưu nhầm dữ liệu thiếu)
//  - Xóa 1 khoảng:  /api/admin/clear-cache?since=2026-06-11&until=2026-06-24
//  - Xóa KHOẢNG GIAO nhau: /api/admin/clear-cache?overlaps=2026-06-11..2026-06-24  (xóa mọi key có ngày nằm trong vùng này)
//  - Xóa tất cả:    /api/admin/clear-cache?all=1
app.get('/api/admin/clear-cache', (req, res) => {
  const me = req.session && req.session.user;
  if (!me || me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });

  const before = Object.keys(META_CACHE).length;
  const removed = [];
  const kept = [];   // các khoảng ĐÃ GHIM → không xoá
  const isPinned = k => !!(META_CACHE[k] && META_CACHE[k].pinned);
  // ?includePinned=1 → xoá cả những khoảng đã ghim (dùng khi thật sự muốn làm lại từ đầu)
  //  Tài khoản bị chặn bỏ ghim (kế toán) KHÔNG được dùng cờ này → khoảng đã ghim luôn được giữ.
  const includePinned = req.query.includePinned === '1' && !me.khongBoGhim;

  if (req.query.all === '1') {
    for (const k of Object.keys(META_CACHE)) {
      if (isPinned(k) && !includePinned) { kept.push(k); continue; }
      removed.push(k); delete META_CACHE[k];
    }
    clearRamCache();   // xoá SẠCH cache RAM, nếu không sẽ vẫn trả số cũ trong 3 phút
  } else if (req.query.overlaps) {
    // overlaps=YYYY-MM-DD..YYYY-MM-DD : xóa mọi cache key mà khoảng của nó GIAO với vùng này
    const [a, b] = String(req.query.overlaps).split('..');
    if (a && b) {
      for (const k of Object.keys(META_CACHE)) {
        const [ks, ku] = k.split('|');
        // giao nhau nếu ks <= b && ku >= a
        if (ks && ku && ks <= b && ku >= a) {
          if (isPinned(k) && !includePinned) { kept.push(k); continue; }
          removed.push(k); delete META_CACHE[k];
        }
      }
      // Xoá cả cache RAM của những khoảng giao nhau (kể cả khoảng chưa có trong META_CACHE)
      for (const k of DATA_CACHE.keys()) {
        const [ks, ku] = k.split('|');
        if (ks && ku && ks <= b && ku >= a) DATA_CACHE.delete(k);
      }
    }
  } else if (req.query.since && req.query.until) {
    const key = req.query.since + '|' + req.query.until;
    if (isPinned(key) && !includePinned) {
      kept.push(key);
    } else if (META_CACHE[key]) {
      removed.push(key); delete META_CACHE[key];
    }
    DATA_CACHE.delete(key);   // xoá cả RAM cache của khoảng này
  } else {
    return res.json({ ok: false, message: 'Cần tham số: ?all=1 HOẶC ?since=..&until=.. HOẶC ?overlaps=A..B' });
  }

  // Lưu lại file cache sau khi xóa
  try { fs.writeFileSync(META_CACHE_FILE, JSON.stringify(META_CACHE)); } catch (e) {}
  res.json({
    ok: true,
    đã_xóa: removed.length,
    giữ_lại_vì_đã_ghim: kept.length,
    còn_lại: Object.keys(META_CACHE).length,
    cac_key_da_xoa: removed,
    cac_key_da_ghim: kept,
  });
});

/* ── GHIM CACHE: số liệu đã XÁC NHẬN ĐÚNG, khoá lại vĩnh viễn ──
   Khoảng đã ghim: không bị xoá bởi nút xoá cache, không bị nạp lại bởi nút tải lại.
   Muốn cập nhật thì phải BỎ GHIM trước.                                          */

// Ghim khoảng ngày hiện tại: POST /api/meta-cache/pin {since, until}
app.post('/api/meta-cache/pin', express.json(), async (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const { since, until } = req.body || {};
  if (!since || !until) return res.json({ ok: false, message: 'Cần since và until' });
  const key = since + '|' + until;
  try {
    // Ưu tiên dữ liệu đang có sẵn (chính là số bạn vừa nhìn thấy và xác nhận đúng)
    let campaigns = null;
    if (META_CACHE[key] && Array.isArray(META_CACHE[key].campaigns)) campaigns = META_CACHE[key].campaigns;
    else {
      const ram = DATA_CACHE.get(key);
      if (ram && Array.isArray(ram.campaigns)) campaigns = ram.campaigns;
    }
    // Chưa có gì trong cache → nạp từ Facebook rồi ghim
    if (!campaigns) campaigns = await getCampaigns(since, until);
    if (!campaigns.length)
      return res.json({ ok: false, message: 'Khoảng này không có chiến dịch nào — không nên ghim dữ liệu rỗng.' });

    const budget = campaigns.reduce((s, c) => s + (Number(c.budget) || 0), 0);
    META_CACHE[key] = {
      at: new Date().toISOString(),
      campaigns,
      pinned: true,
      pinnedAt: new Date().toISOString(),
      pinnedBy: me.user || '',
    };
    saveMetaCache();
    res.json({
      ok: true, since, until,
      soChienDich: campaigns.length,
      tongNganSach: budget,
      message: `Đã ghim ${campaigns.length} chiến dịch cho ${since} → ${until}. Số liệu này sẽ không bị nạp lại hay xoá.`,
    });
  } catch (e) {
    res.json({ ok: false, message: e.message });
  }
});

// Bỏ ghim: POST /api/meta-cache/unpin {since, until, xoaLuon}
app.post('/api/meta-cache/unpin', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  if (me.khongBoGhim) return res.status(403).json({ ok: false, message: 'Tài khoản của bạn không có quyền bỏ ghim các khoảng đã chốt số liệu. Liên hệ quản trị viên.' });
  const { since, until, xoaLuon } = req.body || {};
  if (!since || !until) return res.json({ ok: false, message: 'Cần since và until' });
  const key = since + '|' + until;
  if (!META_CACHE[key]) return res.json({ ok: false, message: 'Khoảng này chưa có cache' });
  if (!META_CACHE[key].pinned) return res.json({ ok: false, message: 'Khoảng này chưa được ghim' });

  if (xoaLuon) {
    delete META_CACHE[key];      // bỏ ghim + xoá luôn → lần sau nạp mới từ Facebook
    DATA_CACHE.delete(key);
  } else {
    delete META_CACHE[key].pinned;
    delete META_CACHE[key].pinnedAt;
    delete META_CACHE[key].pinnedBy;
  }
  saveMetaCache();
  res.json({ ok: true, message: xoaLuon ? 'Đã bỏ ghim và xoá cache — lần sau sẽ nạp mới' : 'Đã bỏ ghim' });
});

app.get('/api/data', async (req, res) => {
  try {
    const since = req.query.since || '2026-06-01';
    const until = req.query.until || '2026-06-09';
    const days = listDays(since, until);
    // ?refresh=1 → bỏ qua cache, nạp lại từ Facebook (nút "Tải lại" ở dashboard)
    const force = req.query.refresh === '1' || req.query.force === '1';
    const me = req.session.user;

    // Có cache sẵn → trả NGAY (nhanh). Nếu chưa có, nạp NGẦM và báo client thử lại,
    // để không bị nginx cắt (504) khi kéo cả tháng cho tài khoản nhiều chiến dịch.
    let campaigns = force ? null : cachedCampaigns(since, until);
    if (!campaigns) {
      const job = getCampaigns(since, until, { force });
      job.catch(() => {}); // job vẫn chạy nền dù client rời đi → kịp lưu cache cho lần sau
      const SOFT_MS = Number(process.env.RESP_SOFT_MS || 25000); // trả lời trước khi proxy timeout
      const winner = await Promise.race([job, sleep(SOFT_MS).then(() => WARMING)]);
      if (winner === WARMING) {
        return res.json({
          warming: true, since, until,
          message: 'Đang nạp dữ liệu từ Facebook (khoảng ngày lớn có thể mất ~1 phút). Sẽ tự thử lại…',
          me: { user: me.user, role: me.role, khongBoGhim: !!me.khongBoGhim, chiXem: !!me.chiXem, displayName: me.salaryName || me.manager || (me.employees && me.employees[0]) || me.user || '' },
        });
      }
      campaigns = winner;
    }

    // Lọc theo quyền: viewer chỉ thấy nhân viên được phép
    let visible = campaigns;
    if (me.role !== 'admin') {
      const allow = new Set(me.employees || []);
      visible = campaigns.filter(c => allow.has(c.employee));
    }
    // Cảnh báo tài khoản QC lấy KHÔNG được ở lần nạp gần nhất (chỉ admin cần thấy).
    let warnings = [];
    const lf = global.__lastFetchIssues;
    if (me.role === 'admin' && lf && lf.key === (since + '|' + until) && Array.isArray(lf.issues)) {
      warnings = lf.issues.map(it => ({ acc: it.acc, accName: it.accName, rateLimit: !!it.rateLimit, message: it.message }));
    }
    res.json({ days, campaigns: visible, warnings, me: { user: me.user, role: me.role, khongBoGhim: !!me.khongBoGhim, chiXem: !!me.chiXem, displayName: me.salaryName || me.manager || (me.employees && me.employees[0]) || me.user || '' } });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Đơn theo chiến dịch / nhóm: đơn OMS + đơn Thái (th_orders, thailand.js; Ladipage Thái không đẩy về OMS).
// Cùng dạng global.__omsAdStats; null khi không đọc được nguồn nào. Dùng ở trang Ads và bot cảnh báo.
async function adOrderStats(since, until) {
  const read = async (name, fn) => {
    if (typeof fn !== 'function') return null;
    try { return await fn(since, until); } catch (e) { console.error(`[ads] đơn ${name}:`, e.message); return null; }
  };
  const [oms, thai] = await Promise.all([read('OMS', global.__omsAdStats), read('Thái', global.__thaiAdStats)]);
  if (!oms && !thai) return null;
  return { tu: (oms || thai).tu, rows: [...(oms?.rows || []), ...(thai?.rows || [])] };
}
global.__adOrderStats = adOrderStats;

// Đơn OMS theo chiến dịch + nhóm quảng cáo cho trang Ads (đọc mới mỗi lần, không cache).
// Trả { camps: { [campaign_id]: { name, don, chot, khongMua, doanhThu, adsets: { [adset_id]: {...} } } },
//       none: đơn chưa ra chiến dịch, dangTra: đơn đang chờ tra ID, tu: ngày bắt đầu tính thật sự }.
// Không phải admin: chỉ đơn của chiến dịch thuộc NV được xem (theo dữ liệu Ads đã nạp) hoặc đơn mang tên NV đó.
app.get('/api/ads/oms-orders', async (req, res) => {
  try {
    const { since, until } = req.query;
    const isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    if (!isDay(since) || !isDay(until)) return res.status(400).json({ ok: false, error: 'Sai ngày' });
    const stats = await adOrderStats(since, until);
    if (!stats) return res.json({ ok: false, error: 'OMS chưa bật / chưa cấu hình DB' });
    let rows = stats.rows;
    const me = req.session.user;
    if (me.role !== 'admin') {
      const allowEmp = new Set(me.employees || []);
      const allowCamp = new Set((cachedCampaigns(since, until) || []).filter(c => allowEmp.has(c.employee)).map(c => String(c.id)));
      rows = rows.filter(r => allowEmp.has(r.nv_marketing) || (r.fb_campaign_id && allowCamp.has(r.fb_campaign_id)));
    }
    const blank = () => ({ don: 0, chot: 0, khongMua: 0, doanhThu: 0 });
    const addTo = (t, r) => { t.don += r.don; t.chot += r.chot; t.khongMua += r.khongMua; t.doanhThu += r.doanhThu; };
    const camps = {}, none = blank();
    let dangTra = 0;
    for (const r of rows) {
      dangTra += r.dangTra;
      if (!r.fb_campaign_id) { addTo(none, r); continue; }
      const c = camps[r.fb_campaign_id] || (camps[r.fb_campaign_id] = { name: r.campaign_name || '', ...blank(), adsets: {} });
      addTo(c, r);
      const aid = r.fb_adset_id || '';
      const a = c.adsets[aid] || (c.adsets[aid] = { name: r.adset_name || '', ...blank() });
      addTo(a, r);
    }
    res.json({ ok: true, since, until, tu: stats.tu, camps, none, dangTra });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// adid đã có của các quảng cáo (?ads=id,id…) → ô adid dưới mỗi nhóm trên trang Ads (thư viện adid ở OMS)
app.get('/api/ads/adids', async (req, res) => {
  try {
    if (typeof global.__omsAdidsForAds !== 'function') return res.json({ ok: false, error: 'OMS chưa bật' });
    const ids = String(req.query.ads || '').split(',').map(s => s.trim()).filter(v => /^\d{10,}$/.test(v)).slice(0, 1000);
    res.json({ ok: true, map: await global.__omsAdidsForAds(ids) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// Lưu adid cho 1 quảng cáo: { ad_id, link } — link trang bán hàng bấm từ quảng cáo (có ?fbclid=…, vd mở link
// chia sẻ bản xem trước rồi bấm nút / link đặt hàng). NV chỉ lưu được cho quảng cáo của chiến dịch mình được xem.
app.post('/api/ads/adid', async (req, res) => {
  try {
    if (typeof global.__omsAddAdid !== 'function') return res.status(503).json({ ok: false, error: 'OMS chưa bật' });
    const me = req.session.user;
    const adId = String(req.body?.ad_id || '').trim();
    if (!/^\d{10,}$/.test(adId)) return res.status(400).json({ ok: false, error: 'Thiếu ID quảng cáo' });
    const ref = await fbAdRef(adId);
    if (!ref?.ad_id) return res.status(400).json({ ok: false, error: `ID ${adId} không phải quảng cáo, hoặc token Meta không đọc được` });
    if (me.role !== 'admin' && !(me.employees || []).includes(detectEmployee(ref.campaign_name || '')))
      return res.status(403).json({ ok: false, error: 'Quảng cáo không thuộc chiến dịch của bạn' });
    const out = await global.__omsAddAdid(String(req.body?.link || ''), { ...ref, ad_id: adId },
      me.salaryName || (me.employees && me.employees[0]) || me.user || '');
    res.status(out.error ? 400 : 200).json({ ok: !out.error, ...out });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

/* =========================================================================
   MARKETING — lấy từ API Sandbox (trang quản lý đơn hàng)
   Xem ĐƠN / DOANH THU theo từng nhân viên marketing.
   - Cần biến môi trường SANDBOX_TOKEN (sinh trong trang quản trị Sandbox:
     {domain}/caidat/he-thong → tab "Cài đặt API truy vấn data").
   - API giới hạn 60 GIÂY/LẦN mỗi endpoint → phải tải NGẦM, có bộ nhớ đệm.
   - Mỗi request lọc tối đa 1 THÁNG, mỗi trang tối đa 100 bản ghi.
   ========================================================================= */
const SANDBOX_BASE = process.env.SANDBOX_BASE || 'https://api.sandbox.com.vn/partner/api';
const SANDBOX_TOKEN = process.env.SANDBOX_TOKEN || '';
// Chi nhánh: mặc định null = (chi nhánh duy nhất của bạn). Có thể khai
//  SANDBOX_BRANCH = '<mã chi nhánh>' nếu sau này cần lọc riêng.
const _branchEnv = process.env.SANDBOX_BRANCH;
const SANDBOX_BRANCH = (_branchEnv && _branchEnv !== 'null') ? _branchEnv : null;
const MKT_PAGE_DELAY_MS = 62 * 1000; // chờ 62s giữa các trang (API giới hạn ~60s/lần)
const MKT_MAX_PAGES = 40;            // tối đa 40 trang/lần (mỗi trang ~60s)

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Cộng 1 ngày (YYYY-MM-DD) -> dùng cho denNgay để lấy trọn ngày cuối
const addDay = s => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

// Trạng thái + kết quả marketing (giữ trong RAM, không chặn request)
const MKT = { fetching: false, lastUpdated: null, since: null, until: null,
              rows: [], totalRecord: 0, loaded: 0, error: null };

// Đơn "đã giao thành công" — dựa vào MÃ trạng thái giao vận (orderStatusId).
//  Theo dữ liệu thật: 31 = Đã giao hàng, 32 = Đã giao + đã đối soát.
//  Nếu muốn tính thêm/bớt trạng thái, sửa danh sách SHIP_OK_STATUS dưới đây.
const SHIP_OK_STATUS = ['31', '32'];
function isShippedOK(o) {
  return SHIP_OK_STATUS.includes(String(o.orderStatusId));
}

/* ============================ HƯỚNG A ============================
   Đăng nhập web Sandbox bằng tài khoản (lưu ở biến môi trường) để gọi
   API BÁO CÁO "lead theo nhân sự" — chính xác theo NGÀY TẠO, 1 lần gọi.
   Cần khai trên máy chủ:
     SANDBOX_WEB_USER = <tài khoản web>
     SANDBOX_WEB_PASS = <mật khẩu web>
   (Mã chi nhánh đã điền sẵn; đổi qua SANDBOX_CHINHANH nếu cần.)
   ================================================================= */
const SANDBOX_WEB_USER  = process.env.SANDBOX_WEB_USER || '';
const SANDBOX_WEB_PASS  = process.env.SANDBOX_WEB_PASS || '';
const SANDBOX_AUTH_BASE = process.env.SANDBOX_AUTH_BASE || 'https://api.sandbox.com.vn/auth/';
const SANDBOX_REPORT_URL = process.env.SANDBOX_REPORT_URL
  || 'https://api.sandbox.com.vn/report/api/report/ReportLeadByNhanSuMktSearch';
const SANDBOX_CHINHANH  = process.env.SANDBOX_CHINHANH || 'f13cc0dc-28f0-4d17-b7aa-4f190fe6c4ae';
// Mã thiết bị (lấy từ cookie prodevice_id của trình duyệt bạn) — để server "giống" thiết bị quen.
const SANDBOX_DEVICE_ID = process.env.SANDBOX_DEVICE_ID || '2bfd88c7-ea01-482e-8be8-4ad20373d911';
// Tên miền của bạn — server gửi kèm để Sandbox biết bạn thuộc tổ chức nào (như ô "tên miền" lúc đăng nhập).
const SANDBOX_ORIGIN = (process.env.SANDBOX_ORIGIN || 'https://tdmjsc.sandbox.com.vn').replace(/\/+$/, '');

let sandboxCookie = '';        // chuỗi Cookie sau khi đăng nhập web
let sandboxLoginAt = null;

// Mã hoá một chuỗi (userName hoặc password) y hệt web Sandbox:
//  1) sinh khoá 16 ký tự, 2) AES-128-ECB/Pkcs7 -> base64,
//  3) chèn khoá ngay sau CHỮ SỐ ĐẦU TIÊN trong chuỗi base64 (server tự tách ra).
function sandboxEncrypt(text) {
  const key = crypto.randomBytes(12).toString('base64').replace(/[+/=]/g, 'x').slice(0, 16).padEnd(16, 'x');
  const cipher = crypto.createCipheriv('aes-128-ecb', Buffer.from(key, 'utf8'), null); // Pkcs7 mặc định
  const b64 = cipher.update(text, 'utf8', 'base64') + cipher.final('base64');
  let f = -1;
  for (let i = 0; i < b64.length; i++) { const c = b64[i]; if (c >= '0' && c <= '9') { f = i + 1; break; } }
  if (f === -1) return key + b64; // không có chữ số -> theo đúng hành vi substring của web
  return b64.slice(0, f) + key + b64.slice(f);
}

// Đăng nhập web -> lấy cookie phiên. KHÔNG log mật khẩu.
async function sandboxLogin() {
  if (!SANDBOX_WEB_USER || !SANDBOX_WEB_PASS)
    throw new Error('Chưa khai SANDBOX_WEB_USER / SANDBOX_WEB_PASS trên máy chủ.');
  const r = await fetchWithTimeout(SANDBOX_AUTH_BASE + 'api/Authen/login-encrypt', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*',
      'Origin': SANDBOX_ORIGIN, 'Referer': SANDBOX_ORIGIN + '/',
      'Cookie': `prodevice_id=${SANDBOX_DEVICE_ID}`,
    },
    body: JSON.stringify({
      userName: sandboxEncrypt(SANDBOX_WEB_USER),
      password: sandboxEncrypt(SANDBOX_WEB_PASS),
      deviceId: SANDBOX_DEVICE_ID,
      captcha: '',
    }),
  });
  let setCookies = [];
  try { setCookies = r.headers.getSetCookie ? r.headers.getSetCookie() : []; } catch (e) {}
  if (!setCookies || !setCookies.length) { const sc = r.headers.get('set-cookie'); if (sc) setCookies = [sc]; }
  const jar = { prodevice_id: SANDBOX_DEVICE_ID };
  for (const c of setCookies) { const p = c.split(';')[0]; const i = p.indexOf('='); if (i > 0) jar[p.slice(0, i).trim()] = p.slice(i + 1).trim(); }
  sandboxCookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  let body = null; try { body = await r.json(); } catch (e) {}
  sandboxLoginAt = new Date().toISOString();
  return {
    httpStatus: r.status, coGanCookie: Object.keys(jar).length > 1, soCookie: Object.keys(jar).length - 1,
    success: body ? (body.success ?? body.Success) : undefined,
    message: body ? (body.message || body.Message) : undefined,
  };
}

// Cho module Tên xuất hoá đơn (ten-hoa-don.js) gọi API Sandbox bằng cùng phiên đăng nhập
global.__sandboxAuth = {
  hasLogin: () => !!(SANDBOX_WEB_USER && SANDBOX_WEB_PASS),
  cookie: () => sandboxCookie,
  login: sandboxLogin,
  origin: SANDBOX_ORIGIN,
};

// Gọi API báo cáo cho khoảng ngày [since, until] (YYYY-MM-DD). Tự đăng nhập lại nếu phiên hết hạn.
// ⚠ ĐỪNG ĐỔI (xem CLAUDE.md). Lọc "Ngày tạo contact" + "Không giới hạn ngày chốt" — Sandbox xác nhận, đã đối chiếu đúng:
// chỉ contact về trong khoảng ngày, nhưng tính MỌI đơn chốt của các contact đó, kể cả chốt
// những ngày sau (vd contact về 7/10, chốt 9/10 vẫn tính vào 7/10).
// Chưa rõ Sandbox nhận cờ ở dạng nào → thử lần lượt, nhớ dạng chạy được; nếu không dạng
// nào được thì gọi không có cờ (khongGioiHan=false) để trang vẫn có số, kèm cảnh báo.
const KHONG_GIOI_HAN_VALUES = [true, 1, 'true'];
let khongGioiHanOk = undefined; // dạng cờ Sandbox đã nhận ở lần gọi trước
async function sandboxReport(since, until) {
  const tuNgay = `${since}T00:00:00.000+07:00`;
  const denNgay = `${until}T23:59:59.998+07:00`;
  const base = {
    pageInfo: { page: 1, pageSize: 1000 }, sorts: [],
    kieuXem: 4, loaiNhanVien: 1, isChietKhau: true, isVat: true,
    date: [tuNgay, denNgay], tuNgay, denNgay,
    // 'NgayTaoContact': đơn chốt/doanh số CHỈ của contact về trong khoảng ngày.
    // ('NgayTao' tính cả đơn chốt trong ngày của contact về từ các ngày trước → tỷ lệ chốt > 100%.)
    idChiNhanh: SANDBOX_CHINHANH, kieuNgay: 'NgayTaoContact',
    typeViewDetail: null, idPhongBanSale: null, idNhomNhanVienSale: null, idUserSale: null,
    idPhongBanMkts: null, idNhomNhanVienMkts: null, idUserMkts: null,
  };
  const call = payload => fetch(SANDBOX_REPORT_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*',
      'Origin': SANDBOX_ORIGIN, 'Referer': SANDBOX_ORIGIN + '/',
      'Cookie': sandboxCookie,
    },
    body: JSON.stringify(payload),
  });
  const run = async payload => {
    let r = await call(payload);
    if (r.status === 401 || r.status === 403) { await sandboxLogin(); r = await call(payload); }
    const j = await r.json().catch(() => ({ success: false, message: 'Phản hồi không hợp lệ' }));
    return { httpStatus: r.status, json: j };
  };
  const ok = rp => !!(rp.json && (rp.json.success ?? rp.json.Success));
  if (!sandboxCookie) await sandboxLogin();
  const values = khongGioiHanOk !== undefined
    ? [khongGioiHanOk, ...KHONG_GIOI_HAN_VALUES.filter(v => v !== khongGioiHanOk)]
    : KHONG_GIOI_HAN_VALUES;
  const loi = [];
  for (const v of values) {
    const rp = await run({ ...base, khongGioiHanNgayChot: v });
    if (ok(rp)) { khongGioiHanOk = v; return { ...rp, khongGioiHan: true }; }
    loi.push(`${JSON.stringify(v)}: HTTP ${rp.httpStatus} ${JSON.stringify(rp.json).slice(0, 200)}`);
  }
  console.warn('[sandboxReport] Sandbox không nhận khongGioiHanNgayChot:', loi.join(' | '));
  const rp = await run(base);
  return { ...rp, khongGioiHan: false, khongGioiHanLoi: loi };
}

// Báo cáo "Leads theo nguồn" (MarketingDashboard/TimTheoDieuKien) — nhóm theo NGUỒN DỮ LIỆU.
// Dùng cookie như báo cáo khác (không bị giới hạn tần suất). Payload lấy đúng từ app Sandbox.
const SANDBOX_SOURCE_REPORT_URL = process.env.SANDBOX_SOURCE_REPORT_URL
  || 'https://api.sandbox.com.vn/report/api/MarketingDashboard/TimTheoDieuKien';
async function sandboxSourceReport(since, until, opts = {}) {
  const tuNgay = `${since}T00:00:00+07:00`, denNgay = `${until}T23:59:59+07:00`;
  const payload = {
    idSanPhamCha: null, idSanPham: null, idChiNhanh: SANDBOX_CHINHANH,
    textTime: '', idDate: null, keyWord: '', loaiNhanVien: 1, kieuXem: 4,
    idLandingSanPham: null, giaoHangDoiTacMa: null, giaoHangTrangThaiMa: null,
    idNhomNhanVienMkts: null, idPhongBanMkts: null, idUserMkts: opts.idUserMkts || null,
    isChietKhau: true, isKhachHangCu: null, isSoTrung: null, khoId: null,
    khongGioiHanNgayChot: null, loaiDoanhSo: null, trangThaiDoiSoat: null,
    idSanPhamNganhHang: null, idNhomSanPham: null, isChamSoc: null, unitCode: null,
    isVat: true, maQuocGia: null, kieuNgay: 'NgayTao',
    date: [`${since}T00:00:00.000+07:00`, `${until}T23:59:59.998+07:00`], tuNgay, denNgay,
    typeViewDetail: null, idPhongBanSale: null, idNhomNhanVienSale: null, idUserSale: null,
    lstIdPhongBan: null, lstIdNhom: null, lstIdMarketing: null,
    pageInfo: { page: 1, pageSize: 1000 }, sorts: [],
    strIdKenhQuangCao: null, strIdNhomNhanVien: null, strUserId: null,
    listIdSanPham: null, listIdSanPhamCha: null,
  };
  const call = () => fetch(SANDBOX_SOURCE_REPORT_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*',
      'Origin': SANDBOX_ORIGIN, 'Referer': SANDBOX_ORIGIN + '/', 'Cookie': sandboxCookie,
    },
    body: JSON.stringify(payload),
  });
  if (!sandboxCookie) await sandboxLogin();
  let r = await call();
  if (r.status === 401 || r.status === 403) { await sandboxLogin(); r = await call(); }
  const j = await r.json().catch(() => ({ success: false, message: 'Phản hồi không hợp lệ' }));
  return { httpStatus: r.status, json: j };
}

// Gom báo cáo "Leads theo nguồn" theo KÊNH (TikTok / Shopee / thường) — chỉ cộng phần tử
// cấp cao nhất của tableData (mỗi phần tử = 1 landing/nguồn; children là chi tiết utm nên
// KHÔNG cộng để tránh nhân đôi). Phân loại theo tên nguồn (landingTen/tenNguon).
// (Báo cáo này KHÔNG có doanh thu — chỉ có số contact/đơn theo kênh.)
function sourceChannelAgg(j) {
  const d = (j && j.json && j.json.data) || {};
  const rows = Array.isArray(d.tableData) ? d.tableData : [];
  const TIKTOK = /tik\s*tok|tiktok|tt\s*shop/i, SHOPEE = /shopee|shoppe/i;
  const mk = () => ({ soContact: 0, soChotDon: 0, soDonGiao: 0 });
  const agg = { tiktok: mk(), shopee: mk(), thuong: mk() };
  const list = { tiktok: [], shopee: [] };
  for (const r of rows) {
    const ten = String(r.landingTen || r.tenNguon || r.ten || '').trim();
    const ch = TIKTOK.test(ten) ? 'tiktok' : SHOPEE.test(ten) ? 'shopee' : 'thuong';
    const contact = Number(r.soContact) || 0;
    const chot = Number(r.tongSoChotDon || 0) || (Number(r.lgtSoChotDon || 0) + Number(r.offlineSoChotDon || 0));
    const giao = Number(r.lgtTongDonGiao) || 0;
    agg[ch].soContact += contact; agg[ch].soChotDon += chot; agg[ch].soDonGiao += giao;
    if (ch !== 'thuong') list[ch].push({ ten, soContact: contact, soChotDon: chot, soDonGiao: giao });
  }
  return { agg, list, tongNguon: rows.length };
}

// Gom báo cáo "Leads theo nguồn" theo TỪNG NHÂN VIÊN (dựa mã "TDx-" ở đầu tên nguồn,
// fallback theo tên ngắn qua detectEmployee). Chỉ giữ nguồn có đơn (soContact > 0).
// Nguồn không khớp ai (TikTok/Shopee/khách cũ...) → gom vào Admin.
function sourceByPersonAgg(j) {
  const d = (j && j.json && j.json.data) || {};
  const rows = Array.isArray(d.tableData) ? d.tableData : [];
  const byPerson = {}; // key normalized -> { name, nguon:[...], tongContact, tongGiao }
  for (const r of rows) {
    const ten = String(r.landingTen || r.tenNguon || r.ten || '').trim();
    const contact = Number(r.soContact) || 0;
    if (contact <= 0) continue;
    const giao = Number(r.lgtTongDonGiao) || 0;
    const full = detectEmployee(ten);
    const isAdmin = (full === 'Chưa xác định');
    const key = isAdmin ? 'admin' : _normNV(full);
    if (!byPerson[key]) byPerson[key] = { name: isAdmin ? 'Admin' : full, nguon: [], tongContact: 0, tongGiao: 0 };
    byPerson[key].nguon.push({ ten, soContact: contact, soDonGiao: giao });
    byPerson[key].tongContact += contact; byPerson[key].tongGiao += giao;
  }
  for (const k in byPerson) byPerson[k].nguon.sort((a, b) => b.soContact - a.soContact);
  return byPerson;
}

// Chuyển dữ liệu báo cáo -> dạng bảng cho dashboard
function mapReport(j) {
  const d = (j && j.data) || {};
  const rows = (d.reportLeadByNhanSuMktDtos || []).map(r => ({
    name: (r.ten || '').trim(), id: r.marketingUserId || null, contact: r.soContact, chot: r.soDonChot,
    tyLe: r.tyLeChotDon, soSP: r.soLuongSanPham, doanhthu: r.doanhSo,
    nganSach: r.nganSach, giaContact: r.giaContact,
  }));
  const t = d.reportLeadByNhanSuMktTotalDto || {};
  const total = {
    contact: t.tongSoContact, chot: t.tongSoDonHang, soSP: t.tongSanPham,
    tyLe: t.tongTyLeChot, doanhthu: t.tongDoanhSo,
    nganSach: t.tongNganSach, giaContact: t.giaContact,
  };
  return { rows, total };
}

function aggregateMarketing(orders, acc) {
  for (const o of orders) {
    const key = ((o.marketingDisplayName || o.marketingUserName || '').trim()) || '(không rõ)';
    if (!acc[key]) acc[key] = { name: key, data: 0, chot: 0, ship: 0, doanhthu: 0, products: {} };
    const a = acc[key];
    a.data += 1;                                    // số đơn
    if (String(o.orderConfirmId) === '1') {         // 1 = đã chốt đơn
      a.chot += 1;                                  // đơn chốt thành công
      a.doanhthu += Number(o.totalPrice || 0);      // tiền đơn cuối
    }
    if (isShippedOK(o)) a.ship += 1;                // đơn ship thành công
    // Gom sản phẩm của đơn (cần isIncludeDetail = true)
    const items = Array.isArray(o.details) ? o.details : [];
    const seen = new Set();
    for (const d of items) {
      const ten = ((d.itemName || d.tenSanPham || d.productName || d.name || '') + '').trim();
      if (!ten) continue;
      if (!a.products[ten]) a.products[ten] = { ten, soDon: 0, soLuong: 0 };
      a.products[ten].soLuong += Number(d.quantity || d.soLuong || 0);
      if (!seen.has(ten)) { a.products[ten].soDon += 1; seen.add(ten); } // số đơn chứa SP này
    }
  }
}

async function refreshMarketing(since, until) {
  if (MKT.fetching) return;
  if (!SANDBOX_TOKEN) { MKT.error = 'Chưa khai SANDBOX_TOKEN trên máy chủ.'; return; }
  MKT.fetching = true; MKT.error = null; MKT.since = since; MKT.until = until;
  MKT.rows = []; MKT.loaded = 0; MKT.totalRecord = 0;
  const acc = {};
  const seenOrders = new Set(); // mã đơn đã tính -> chống đếm trùng khi API trả lại trang cũ
  let rateRetries = 0;
  try {
    for (let page = 1; page <= MKT_MAX_PAGES; page++) {
      const res = await fetch(`${SANDBOX_BASE}/DonHangLogistic/GetOrderByConditions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SANDBOX_TOKEN}` },
        body: JSON.stringify({
          idChiNhanh: SANDBOX_BRANCH,
          kieuNgay: 'NgayTao',
          tuNgay: since,            // ngày-trơn YYYY-MM-DD (API chỉ lọc đúng với kiểu này)
          denNgay: addDay(until),   // +1 ngày để lấy trọn ngày cuối
          pageInfo: { page, pageSize: 100 },
          sorts: [],
          isIncludeDetail: true,  // lấy danh sách sản phẩm của đơn
          isHistories: false,
        }),
      });
      const json = await res.json().catch(() => ({ success: false, message: 'Phản hồi không hợp lệ từ Sandbox' }));
      if (!json.success) {
        const msg = String(json.message || json.Message || '');
        // Bị giới hạn tốc độ ("cần chờ Ns ...") -> đợi đúng số giây báo rồi thử lại trang này
        if (/chờ|cần chờ|call api|giây|rate|quá nhanh/i.test(msg) && rateRetries < 8) {
          const m = msg.match(/(\d+)\s*s/);
          const waitMs = (m ? Number(m[1]) + 3 : 62) * 1000;
          rateRetries++; await sleep(waitMs); page--; continue;
        }
        MKT.error = msg || 'API Sandbox báo lỗi (kiểm tra token).'; break;
      }
      rateRetries = 0;
      const orders = json.data || [];
      // Lọc: chỉ đơn MỚI (chống trùng) VÀ đúng khoảng ngày theo createTime (chốt chặn phía mình)
      let newSeen = 0;
      const fresh = [];
      for (const o of orders) {
        const id = String(o.orderId || o.orderNumber || o.orderCode || '');
        if (!id || seenOrders.has(id)) continue;
        seenOrders.add(id); newSeen++;
        const d = (o.createTime || '').slice(0, 10);
        if (d && (d < since || d > until)) continue; // ngoài khoảng ngày -> không tính
        fresh.push(o);
      }
      aggregateMarketing(fresh, acc);
      MKT.loaded = seenOrders.size;
      MKT.totalRecord = seenOrders.size;
      MKT.rows = Object.values(acc).map(r => {
        const prods = Object.values(r.products).sort((x, y) => y.soDon - x.soDon);
        return {
          name: r.name, soDon: r.data, chot: r.chot, ship: r.ship,
          soSP: prods.reduce((s, p) => s + p.soLuong, 0), // tổng số lượng sản phẩm
          doanhthu: r.doanhthu, products: prods,
        };
      }).sort((a, b) => (b.chot - a.chot) || (b.doanhthu - a.doanhthu)); // điền dần để xem tiến độ
      if (orders.length < 100) break;   // trang chưa đủ 100 -> server đã hết dữ liệu
      if (newSeen === 0) break;         // không còn đơn mới -> dừng (tránh lặp vô tận)
      await sleep(MKT_PAGE_DELAY_MS);    // tôn trọng giới hạn tốc độ API (~60s)
    }
    MKT.lastUpdated = new Date().toISOString();
  } catch (e) {
    MKT.error = e.message;
  } finally {
    MKT.fetching = false;
  }
}

app.get('/api/marketing', (req, res) => {
  res.json({
    ver: 'mkt-2026-06-15-v11', // hướng A: đăng nhập web + API báo cáo
    fetching: MKT.fetching, lastUpdated: MKT.lastUpdated,
    since: MKT.since, until: MKT.until,
    rows: MKT.rows, totalRecord: MKT.totalRecord, loaded: MKT.loaded,
    error: MKT.error, hasToken: !!SANDBOX_TOKEN,
  });
});

app.post('/api/marketing/refresh', (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const since = (req.body && req.body.since) || (today.slice(0, 8) + '01');
  const until = (req.body && req.body.until) || today;
  if (MKT.fetching) return res.json({ started: false, message: 'Đang cập nhật, vui lòng đợi.' });
  refreshMarketing(since, until); // chạy NGẦM, không await
  res.json({ started: true, since, until });
});

// (HƯỚNG A) Kiểm tra đăng nhập web + thử lấy báo cáo 1 ngày. KHÔNG lộ mật khẩu.
//  Mở: /api/marketing/login-test?day=2026-06-12
app.get('/api/marketing/login-test', async (req, res) => {
  const day = req.query.day || new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  if (!SANDBOX_WEB_USER || !SANDBOX_WEB_PASS)
    return res.json({ ok: false, buoc: 'cauHinh', message: 'Chưa khai SANDBOX_WEB_USER / SANDBOX_WEB_PASS trên máy chủ.' });
  try {
    const login = await sandboxLogin();
    let report = null, total = null;
    if (login.coGanCookie) {
      const rp = await sandboxReport(day, day);
      report = { httpStatus: rp.httpStatus, success: rp.json && (rp.json.success ?? rp.json.Success), message: rp.json && (rp.json.message || rp.json.Message) };
      const m = mapReport(rp.json); total = m.total; report.soNhanVien = m.rows.length;
    }
    res.json({ ok: !!(login.coGanCookie && total && total.contact != null), day, dangNhap: login, baoCao: report, tong: total });
  } catch (e) {
    res.json({ ok: false, message: e.message });
  }
});

// KIỂM TRA cách tính doanh số theo ngày contact về: so các cách gọi báo cáo lead cho 1 nhân viên.
//   /api/marketing/check-ngay-chot?since=2026-10-07&until=2026-10-07&name=Lưu Xuân Phong
app.get('/api/marketing/check-ngay-chot', async (req, res) => {
  if ((req.session.user || {}).role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const since = req.query.since, until = req.query.until || since;
  if (!since) return res.json({ ok: false, message: 'Thiếu since' });
  const name = _normNV(req.query.name || '');
  const tries = [
    { thu: 'NgayTaoContact (cũ)', extra: { kieuNgay: 'NgayTaoContact' } },
    { thu: 'NgayTaoContact + khongGioiHanNgayChot=true', extra: { kieuNgay: 'NgayTaoContact', khongGioiHanNgayChot: true } },
    { thu: 'NgayTao', extra: { kieuNgay: 'NgayTao' } },
    { thu: 'NgayTao + khongGioiHanNgayChot', extra: { kieuNgay: 'NgayTao', khongGioiHanNgayChot: true } },
    { thu: 'NgayTaoContact + khongGioiHanNgayChot=false', extra: { kieuNgay: 'NgayTaoContact', khongGioiHanNgayChot: false } },
    { thu: 'NgayTaoContact + khongGioiHanNgayChot=1', extra: { kieuNgay: 'NgayTaoContact', khongGioiHanNgayChot: 1 } },
  ];
  try {
    if (!sandboxCookie) await sandboxLogin();
    const ketqua = await Promise.all(tries.map(async t => {
      try {
        const j = await sandboxReportEx(since, until, t.extra);
        const d = (j && j.data) || {};
        const rows = d.reportLeadByNhanSuMktDtos || [];
        const tot = d.reportLeadByNhanSuMktTotalDto || {};
        const r = name ? rows.find(x => _normNV(x.ten) === name) : null;
        return { thu: t.thu, success: j && (j.success ?? j.Success),
          ...(name ? { nhanVien: r ? { contact: r.soContact, donChot: r.soDonChot, soSP: r.soLuongSanPham, doanhSo: r.doanhSo, raw: r } : 'không thấy' } : {}),
          tong: { contact: tot.tongSoContact, donChot: tot.tongSoDonHang, soSP: tot.tongSanPham, doanhSo: tot.tongDoanhSo },
          ...(rows.length ? {} : { loi: JSON.stringify(j).slice(0, 400) }) };
      } catch (e) { return { thu: t.thu, loi: e.message }; }
    }));
    res.json({ ok: true, since, until, name: req.query.name || null, ketqua });
  } catch (e) { res.json({ ok: false, message: e.message }); }
});

// (HƯỚNG A) Lấy báo cáo lead theo nhân sự cho khoảng ngày (mặc định hôm qua).
//  Gộp chi tiêu thực từ Meta API vào cột "chiTieu" và tính lại "giaContact".
//  Mở: /api/marketing/report?since=2026-06-12&until=2026-06-12
/* Số liệu trang Marketing theo NV (chưa lọc quyền): Sandbox (NgayTaoContact + không giới hạn ngày chốt)
   + chi tiêu Meta sau thuế + đơn Thái + đơn OMS chi nhánh được tick. Dùng cho /api/marketing/report và
   trang Thưởng, Phạt (thuong-mkt.js, gọi từng ngày). Lỗi Sandbox → { ok:false, message }. */
async function marketingRowsRaw(since, until, opts = {}) {
    // Chạy song song: Sandbox report + Meta spend + đơn Thái
    const [rp, metaSpend, thaiCounts, omsMkt] = await Promise.all([
      sandboxReport(since, until),
      (async () => {
        try {
          // Tổng hợp chi tiêu Meta theo nhân viên (dùng lại getCampaigns đã có)
          const campaigns = await getCampaigns(since, until, opts.bg ? { bg: true } : {});
          const norm = s => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');
          const spend = {};
          for (const c of campaigns) {
            const emp = norm(c.employee || '');
            if (!emp || emp === 'chưa xác định') continue;
            const s = (c.daily || []).reduce((t, d) => t + (Number(d.spent) || 0), 0);
            spend[emp] = (spend[emp] || 0) + s;
          }
          return spend;
        } catch (e) {
          return {}; // nếu Meta lỗi vẫn trả Sandbox bình thường
        }
      })(),
      (async () => {
        try { return (typeof global.__thaiOrderCounts === 'function') ? await global.__thaiOrderCounts(since, until) : {}; }
        catch (e) { return {}; }
      })(),
      // Đơn OMS của chi nhánh không đẩy về Sandbox (HKD Thắng…), chọn ở ô tick trên trang (oms_config.mkt_cong_cn)
      (async () => {
        try { return (typeof global.__omsMktByNV === 'function') ? await global.__omsMktByNV(since, until) : null; }
        catch (e) { return { loi: e.message }; }
      })(),
    ]);

    if (!(rp.json && (rp.json.success ?? rp.json.Success)))
      return { ok: false, httpStatus: rp.httpStatus, message: (rp.json && (rp.json.message || rp.json.Message || rp.json.title)) || ('Lỗi gọi báo cáo (HTTP ' + rp.httpStatus + ')') };

    const m = mapReport(rp.json);
    const norm = s => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');

    // Tỷ giá THB→VND để quy đổi doanh thu đơn Thái (mặc định 780, cấu hình qua .env)
    const THB_RATE = Number(process.env.THB_VND_RATE || 780);

    // Gắn chi tiêu Meta vào từng dòng, tính lại giaContact
    let rows = m.rows.map(r => {
      // Dùng chung QC_TAX với module lương (mặc định 11%, cấu hình qua .env)
      const TAX = 1 + QC_TAX;
      const chiTieu = Math.round((metaSpend[norm(r.name)] || 0) * TAX);
      const giaContact = (chiTieu > 0 && r.contact > 0) ? Math.round(chiTieu / r.contact) : 0;
      const thai = thaiCounts[norm(r.name)] || {};
      const donThai = Number(thai.soDon) || 0;
      // Doanh thu Thái trừ 15% phí hậu cần (bên hậu cần thu 15%) trước khi quy đổi THB → VND
      const doanhThuThai = Math.round((Number(thai.doanhThuThb) || 0) * (1 - 0.15) * THB_RATE);
      const doanhthu = (Number(r.doanhthu) || 0) + doanhThuThai;                    // DT Sandbox + DT Thái (đã trừ 15% HC)
      const tongDon = (Number(r.contact) || 0) + donThai;  // TỔNG ĐƠN = số contact + đơn Thái
      const cpa = (chiTieu > 0 && tongDon > 0) ? Math.round(chiTieu / tongDon) : 0;  // CPA = chi tiêu / (contact + đơn Thái)
      return { ...r, doanhthu, chiTieu, giaContact, donThai, doanhThuThai, tongDon, cpa };
    });

    // Cộng đơn OMS (chi nhánh được tick) vào từng NV: ghép tên qua trang Nhân viên (tên đầy đủ + bí danh),
    // NV chưa có dòng Sandbox thì thêm dòng mới; đơn OMS không có NV → dòng Admin.
    const empList = refreshEmployees();
    if (omsMkt && Array.isArray(omsMkt.rows) && omsMkt.rows.length) {
      const canon = {};
      for (const e of empList) [e.full, ...(e.aliases || [])].forEach(n => { if (n) canon[norm(n)] = e.full; });
      const keyOf = n => { const k = norm(n); return norm(canon[k] || k || 'admin'); };
      const byKey = new Map(rows.map(r => [keyOf(r.name), r]));
      const cnTen = Object.fromEntries((omsMkt.branches || []).map(b => [b.id, b.ten]));
      for (const o of omsMkt.rows) {
        const k = keyOf(o.ten);
        let r = byKey.get(k);
        if (!r) {
          r = { name: k === 'admin' ? 'Admin' : (canon[norm(o.ten)] || o.ten), contact: 0, chot: 0, soSP: 0, doanhthu: 0,
            chiTieu: Math.round((metaSpend[k] || 0) * (1 + QC_TAX)), donThai: 0, doanhThuThai: 0, tongDon: 0, giaContact: 0, cpa: 0 };
          const th = thaiCounts[k] || {};
          if (th.soDon) { r.donThai = Number(th.soDon) || 0; r.doanhThuThai = Math.round((Number(th.doanhThuThb) || 0) * (1 - 0.15) * THB_RATE); r.doanhthu = r.doanhThuThai; }
          rows.push(r); byKey.set(k, r);
        }
        r.contact = (+r.contact || 0) + o.contact;
        r.chot = (+r.chot || 0) + o.chot;
        r.soSP = (+r.soSP || 0) + o.soSP;
        r.doanhthu = (+r.doanhthu || 0) + o.doanhThu;
        r.oms = r.oms || [];
        r.oms.push({ cn: cnTen[o.cn] || ('CN ' + o.cn), contact: o.contact, chot: o.chot, soSP: o.soSP, doanhThu: o.doanhThu });
      }
      for (const r of rows) if (r.oms) {
        r.tongDon = (+r.contact || 0) + (+r.donThai || 0);
        r.giaContact = (r.chiTieu > 0 && r.contact > 0) ? Math.round(r.chiTieu / r.contact) : 0;
        r.cpa = (r.chiTieu > 0 && r.tongDon > 0) ? Math.round(r.chiTieu / r.tongDon) : 0;
      }
    }

    // Sandbox vẫn trả dòng cho NV đã nghỉ việc → chỉ giữ NV đang có ở menu Nhân viên (active) + Admin.
    // Đọc lại employees.json: máy chủ có thể chạy nhiều tiến trình, EMPLOYEES trong bộ nhớ có thể cũ.
    const conLam = new Set(['admin']);
    for (const e of empList) if (e.active !== false) [e.full, ...(e.aliases || [])].forEach(n => conLam.add(norm(n)));
    rows = rows.filter(r => conLam.has(norm(r.name)));

    // ── % QC / Doanh số: loại doanh thu TikTok/Shopee khỏi MẪU SỐ (doanh số hiển thị GIỮ NGUYÊN) ──
    // 2 kênh này không có dữ liệu chi phí QC nên để trong mẫu số sẽ làm sai lệch tỷ lệ.
    // Đơn TikTok/Shopee đều thuộc dòng "Admin" (đơn không gán NV, chi tiêu QC = 0) → mẫu số
    // %QC loại doanh thu của dòng Admin. Cột "Doanh số" và tổng doanh số KHÔNG đổi.
    rows.forEach(r => { r.doanhthuQC = (norm(r.name) === 'admin') ? 0 : (r.doanhthu || 0); });
    return { ok: true, rows, rp, omsMkt };
}

app.get('/api/marketing/report', async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const since = req.query.since || today;
  const until = req.query.until || since;
  try {
    const raw = await marketingRowsRaw(since, until);
    if (!raw.ok) return res.json({ ok: false, since, until, httpStatus: raw.httpStatus, message: raw.message });
    const { rp, omsMkt } = raw;
    let rows = raw.rows;
    const norm = s => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');

    // Lọc theo quyền
    const me = req.session.user || {};
    if (me.role !== 'admin') {
      const allow = new Set((me.employees || []).map(norm));
      rows = rows.filter(r => allow.has(norm(r.name)));
    }

    // Tính lại Tổng
    const s = rows.reduce((a, r) => ({
      contact:  a.contact  + (+r.contact  || 0),
      chot:     a.chot     + (+r.chot     || 0),
      soSP:     a.soSP     + (+r.soSP     || 0),
      doanhthu: a.doanhthu + (+r.doanhthu || 0),
      doanhthuQC: a.doanhthuQC + (+r.doanhthuQC || 0),
      chiTieu:  a.chiTieu  + (+r.chiTieu  || 0),
      donThai:  a.donThai  + (+r.donThai  || 0),
    }), { contact: 0, chot: 0, soSP: 0, doanhthu: 0, doanhthuQC: 0, chiTieu: 0, donThai: 0 });

    // Mẫu số cho Giá/contact & CPA: loại contact/đơn của Admin (đơn không gán NV, chi tiêu QC=0)
    // để 2 chỉ số này không bị "rẻ giả tạo" do đơn Admin không tốn chi phí QC.
    const admRow = rows.find(r => norm(r.name) === 'admin');
    const admContact = admRow ? (Number(admRow.contact) || 0) : 0;
    const admTongDon = admRow ? (Number(admRow.tongDon) || 0) : 0;
    const contactQC = Math.max(0, s.contact - admContact);
    const tongDonQC = Math.max(0, (s.contact + s.donThai) - admTongDon);

    const total = {
      contact:    s.contact,
      chot:       s.chot,
      soSP:       s.soSP,
      doanhthu:   s.doanhthu,
      doanhthuQC: s.doanhthuQC,
      chiTieu:    s.chiTieu,
      donThai:    s.donThai,
      tongDon:    s.contact + s.donThai,
      tyLe:       s.contact ? (s.chot / s.contact * 100) : 0,
      giaContact: contactQC ? Math.round(s.chiTieu / contactQC) : 0,
      cpa:        tongDonQC ? Math.round(s.chiTieu / tongDonQC) : 0,
    };

    rows.sort((a, b) => (b.doanhthu || 0) - (a.doanhthu || 0));
    // Cảnh báo nếu có tài khoản QC bị lỗi/rate limit ở lần nạp Meta gần nhất
    // (chỉ admin mới cần thấy chi tiết; nhân viên vẫn xem báo cáo bình thường).
    let warnings = [];
    const lf = global.__lastFetchIssues;
    if ((req.session.user || {}).role === 'admin' && lf && Array.isArray(lf.issues) && lf.issues.length) {
      warnings = lf.issues.map(it => ({
        accName: it.accName,
        rateLimit: !!it.rateLimit,
        message: it.message,
      }));
    }
    if (!rp.khongGioiHan) warnings.push({
      accName: 'doanh số đơn chốt muộn (Sandbox không nhận "Không giới hạn ngày chốt")',
      rateLimit: false, message: (rp.khongGioiHanLoi || []).join(' | '),
    });
    if (omsMkt && omsMkt.loi) warnings.push({ accName: 'đơn OMS (HKD không đẩy về Sandbox)', rateLimit: false, message: omsMkt.loi });
    res.json({ ok: true, ver: 'mkt-2026-12-03-v17', since, until, rows, total, warnings,
      omsCn: omsMkt && omsMkt.branches ? omsMkt.branches : null, lastUpdated: new Date().toISOString() });
  } catch (e) {
    res.json({ ok: false, since, until, message: e.message });
  }
});

// Chọn chi nhánh OMS cộng vào trang Marketing (admin). Body { ids: [2] }.
app.post('/api/marketing/oms-cn', express.json(), async (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  try {
    if (typeof global.__omsSetMktBranches !== 'function') throw new Error('OMS chưa bật');
    res.json({ ok: true, branches: await global.__omsSetMktBranches(req.body && req.body.ids) });
  } catch (e) { res.json({ ok: false, message: e.message }); }
});

// Tách đơn theo KÊNH (TikTok / Shopee / đơn thường) cho từng nhân viên marketing.
//   /api/marketing/channel-breakdown?since=&until=&name=admin
// LẤY ĐƠN 1 LẦN cho cả khoảng ngày, tính sẵn cho MỌI nhân viên rồi cache ~5 phút
// → bấm nhiều dòng liên tiếp không gọi lại Sandbox (tránh lỗi giới hạn tần suất).
// Cache báo cáo "Leads theo nguồn" theo kênh (dùng cho popup bung dòng Admin).
const CHBRK = { key: '', at: 0, src: null, srcList: null, adminContact: 0, byPerson: null };
const CHBRK_FRESH = 5 * 60 * 1000;
// Admin (không gán nhân viên marketing) = GUID toàn số 0 trong báo cáo Sandbox.
const ADMIN_MKT_ID = '00000000-0000-0000-0000-000000000000';
const _normNV = s => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');

// Lấy TẤT CẢ đơn theo kiểu ngày "NgayTao" = ngày data về hệ thống.
// API chặn mỗi trang tối đa 100 bản ghi (dù xin pageSize lớn) nên phải phân trang;
// gộp theo mã đơn để không đếm trùng, và lùi lại khi bị giới hạn tần suất.
const CHBRK_PAGE_SIZE = 100;
const CHBRK_MAX_PAGES = 60;
async function fetchSandboxOrders(since, until, opts = {}) {
  const maxPages = opts.maxPages || CHBRK_MAX_PAGES;
  const all = [];
  const seen = new Set();
  let totalRecord = 0;
  for (let page = 1; page <= maxPages; page++) {
    let json, attempt = 0;
    for (;;) {
      const r = await fetch(`${SANDBOX_BASE}/DonHangLogistic/GetOrderByConditions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SANDBOX_TOKEN}` },
        body: JSON.stringify({
          idChiNhanh: SANDBOX_BRANCH, kieuNgay: 'NgayTao',
          tuNgay: since, denNgay: addDay(until),
          pageInfo: { page, pageSize: CHBRK_PAGE_SIZE }, sorts: [],
          isIncludeDetail: false, isHistories: false,
          ...(opts.body || {}),
        }),
      });
      json = await r.json().catch(() => ({ success: false, message: 'Phản hồi không hợp lệ' }));
      if (json.success ?? json.Success) break;
      const msg = String(json.message || json.Message || 'API Sandbox lỗi');
      const rl = /chờ|cần chờ|call api|giây|rate|quá nhanh/i.test(msg);
      if (rl && attempt < (opts.maxRetry ?? 6)) { const m = msg.match(/(\d+)\s*s/); attempt++; await sleep(((m ? Number(m[1]) : 60) + 2) * 1000); continue; }
      const err = new Error(msg); err.rateLimited = rl; throw err;
    }
    const data = json.data || [];
    totalRecord = Number(json.totalRecord || json.totalRecords || totalRecord);
    for (const o of data) {
      const id = String(o.orderId || o.orderNumber || o.orderCode || '');
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      all.push(o);
    }
    if (data.length < CHBRK_PAGE_SIZE) break;                 // đã hết trang
    if (totalRecord && all.length >= totalRecord) break;      // đã đủ tổng
  }
  return { data: all, totalRecord: totalRecord || all.length };
}

const _isAdminOrder = o => { const k = _normNV(o.marketingDisplayName || o.marketingUserName || ''); return k === '' || k === 'admin' || k === '(trống)'; };

// Đơn OMS (chi nhánh được tick ở trang Marketing) của 1 NV, theo chi nhánh + nguồn dữ liệu — hiện kèm chi tiết
// khi bấm tên NV (chi tiết nguồn Sandbox không có đơn OMS). Ghép tên như /api/marketing/report (tên + bí danh, trống = Admin).
app.get('/api/marketing/oms-nguon', async (req, res) => {
  try {
    const me = req.session.user || {};
    const today = new Date().toISOString().slice(0, 10);
    const since = req.query.since || today, until = req.query.until || since;
    const canon = {};
    for (const e of refreshEmployees()) [e.full, ...(e.aliases || [])].forEach(n => { if (n) canon[_normNV(n)] = e.full; });
    const keyOf = n => { const k = _normNV(n); return _normNV(canon[k] || k || 'admin'); };
    const target = keyOf(req.query.name || '');
    if (me.role !== 'admin') {
      const allow = new Set((me.employees || []).map(n => keyOf(n)));
      if (!allow.has(target)) return res.status(403).json({ ok: false, message: 'Bạn không có quyền xem mục này' });
    }
    const d = (typeof global.__omsMktNguon === 'function') ? await global.__omsMktNguon(since, until) : null;
    if (!d) return res.json({ ok: true, rows: [] });
    const cnTen = Object.fromEntries((d.branches || []).map(b => [b.id, b.ten]));
    const rows = d.rows.filter(r => keyOf(r.ten) === target)
      .map(r => ({ cn: cnTen[r.cn] || ('CN ' + r.cn), nguon: r.nguon, contact: r.contact, chot: r.chot }))
      .sort((a, b) => a.cn.localeCompare(b.cn) || b.contact - a.contact);
    res.json({ ok: true, rows });
  } catch (e) { res.json({ ok: false, message: e.message }); }
});

app.get('/api/marketing/channel-breakdown', async (req, res) => {
  const me = req.session.user || {};
  const isAdmin = me.role === 'admin';
  // Công cụ debug chỉ dành cho admin. Luồng chính: nhân viên xem được người trong quyền.
  if (req.query.debug && !isAdmin) return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  if (!SANDBOX_TOKEN) return res.json({ ok: false, message: 'Chưa khai SANDBOX_TOKEN' });
  const today = new Date().toISOString().slice(0, 10);
  const since = req.query.since || today;
  const until = req.query.until || since;
  const key = since + '|' + until;

  // DEBUG SÂU: đối chiếu "Số contact" của báo cáo với số đơn GetOrderByConditions,
  // thử mọi cách lọc ngày để tìm cách nào khớp con số contact.
  //   /api/marketing/channel-breakdown?since=&until=&name=admin&debug=2
  if (String(req.query.debug) === '2') {
    try {
      const dOnly = t => (t ? String(t).slice(0, 10) : null);
      const inWin = t => { const d = dOnly(t); return d ? (d >= since && d <= until) : false; };
      const target = _normNV(req.query.name || 'admin');
      const isMine = k => (k === target) || (target === 'admin' && k === '(trống)');
      const TIKTOK = /tik\s*tok|tiktok|tt\s*shop/i, SHOPEE = /shopee|shoppe/i;
      const chOf = o => {
        const blob = [o.sourceName, o.utmSource, o.customerType, o.operationName, o.saleUserName, o.reasonToCreate].map(x => String(x || '')).join(' ');
        return TIKTOK.test(blob) ? 'tiktok' : SHOPEE.test(blob) ? 'shopee' : 'thuong';
      };
      // 1) Báo cáo lead (nguồn của cột "Số contact")
      let reportContact = null, reportRowNames = [], reportDataKeys = null, adminRowRaw = null;
      try {
        const rp = await sandboxReport(since, until);
        const mp = mapReport(rp.json);
        reportRowNames = mp.rows.map(r => r.name);
        const adminRow = mp.rows.find(r => _normNV(r.name) === 'admin');
        reportContact = { admin: adminRow ? adminRow.contact : null, total: mp.total.contact };
        const rd = (rp.json && rp.json.data) || {};
        reportDataKeys = Object.keys(rd);
        const rawAdmin = (rd.reportLeadByNhanSuMktDtos || []).find(r => _normNV(r.ten || '') === 'admin');
        adminRowRaw = rawAdmin || null;
      } catch (e) { reportContact = { error: e.message }; }
      // 2) Đơn từ GetOrderByConditions — chỉ lấy 1 trang để trả nhanh (xem totalRecord thật)
      const j = await fetchSandboxOrders(since, until, { maxPages: 1 });
      const orders = j.data || [];
      const mine = orders.filter(o => isMine(_normNV(o.marketingDisplayName || o.marketingUserName || '') || '(trống)'));
      const arrival = o => o.timeSaleReceivingData || o.createTime; // ngày data về: ưu tiên ngày sale nhận data
      const split = pred => {
        const s = { tiktok: 0, shopee: 0, thuong: 0, tong: 0 };
        for (const o of mine) { if (!pred(o)) continue; s[chOf(o)]++; s.tong++; }
        return s;
      };
      return res.json({
        ok: true, since, until, name: req.query.name || 'admin',
        soContact_baoCao: reportContact,       // <-- con số phải khớp
        reportDataKeys, adminRowRaw,           // <-- xem báo cáo có tách nguồn không
        tenNhanVien_baoCao: reportRowNames,
        tongDon_APItra_ve: orders.length,
        totalRecord_API: j.totalRecord,
        adminBucket_tongDon: mine.length,
        cachLoc: {
          khong_loc:            split(() => true),
          loc_createTime:       split(o => inWin(o.createTime)),
          loc_saleNhanData:     split(o => inWin(o.timeSaleReceivingData)),
          loc_ngayDataVe:       split(o => inWin(arrival(o))),  // saleNhanData || createTime
          loc_orderConfirmDate: split(o => inWin(o.orderConfirmDate)),
          loc_updateTime:       split(o => inWin(o.updateTime)),
        },
        mau: mine.slice(0, 30).map(o => ({
          createTime: dOnly(o.createTime), saleNhanData: dOnly(o.timeSaleReceivingData),
          orderConfirmDate: dOnly(o.orderConfirmDate), updateTime: dOnly(o.updateTime),
          kenh: chOf(o), chot: String(o.orderConfirmId) === '1' ? 1 : 0, sourceName: o.sourceName || null,
        })),
      });
    } catch (e) { return res.json({ ok: false, message: e.message }); }
  }

  // DEBUG lọc: thử các tên tham số lọc theo nhân viên MKT để chỉ lấy đơn của Admin (GUID 0),
  // nhằm giảm số đơn phải tải (tránh giới hạn tần suất). Mỗi thử chỉ lấy 1 trang.
  //   /api/marketing/channel-breakdown?since=&until=&debug=4
  if (String(req.query.debug) === '4') {
    const tries = [
      { label: 'khong_loc', body: {} },
      { label: 'idUserMkts_arr', body: { idUserMkts: [ADMIN_MKT_ID] } },
      { label: 'idUserMkt', body: { idUserMkt: ADMIN_MKT_ID } },
      { label: 'marketingUserId', body: { marketingUserId: ADMIN_MKT_ID } },
      { label: 'idNhanVienMkt', body: { idNhanVienMkt: ADMIN_MKT_ID } },
    ];
    const out = [];
    for (const t of tries) {
      try {
        const j = await fetchSandboxOrders(since, until, { maxPages: 1, body: t.body });
        const os = j.data || [];
        const names = {};
        for (const o of os) { const k = _normNV(o.marketingDisplayName || o.marketingUserName || '') || '(trống)'; names[k] = (names[k] || 0) + 1; }
        out.push({ thu: t.label, tra_ve: os.length, totalRecord: j.totalRecord, theo_nhan_vien: names });
      } catch (e) { out.push({ thu: t.label, loi: e.message, rateLimited: !!e.rateLimited }); break; }
    }
    return res.json({ ok: true, since, until, ghiChu: 'Thử nào mà "theo_nhan_vien" chỉ còn (trống)/admin là lọc được', ketqua: out });
  }

  // DEBUG cookie-report (KHÔNG bị giới hạn tần suất): thử các kiểuXem để tìm cách nhóm
  // theo NGUỒN DỮ LIỆU (kênh). /api/marketing/channel-breakdown?since=&until=&debug=5
  if (String(req.query.debug) === '5') {
    try {
      if (!sandboxCookie) await sandboxLogin();
      const tuNgay = `${since}T00:00:00.000+07:00`, denNgay = `${until}T23:59:59.998+07:00`;
      const post = async (payload) => {
        const call = () => fetch(SANDBOX_REPORT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*', 'Origin': SANDBOX_ORIGIN, 'Referer': SANDBOX_ORIGIN + '/', 'Cookie': sandboxCookie }, body: JSON.stringify(payload) });
        let r = await call(); if (r.status === 401 || r.status === 403) { await sandboxLogin(); r = await call(); }
        return { status: r.status, json: await r.json().catch(() => ({})) };
      };
      const base = { pageInfo: { page: 1, pageSize: 1000 }, sorts: [], loaiNhanVien: 1, isChietKhau: true, isVat: true, date: [tuNgay, denNgay], tuNgay, denNgay, idChiNhanh: SANDBOX_CHINHANH, kieuNgay: 'NgayTao', typeViewDetail: null, idPhongBanSale: null, idNhomNhanVienSale: null, idUserSale: null, idPhongBanMkts: null, idNhomNhanVienMkts: null, idUserMkts: null };
      const out = [];
      for (const kx of [1, 2, 3, 4, 5, 6, 7]) {
        const { status, json } = await post({ ...base, kieuXem: kx });
        const d = (json && json.data) || {};
        const keys = Object.keys(d);
        const arrKey = keys.find(k => Array.isArray(d[k]) && d[k].length);
        const sampleRow = arrKey ? d[arrKey][0] : null;
        out.push({ kieuXem: kx, status, success: json && (json.success ?? json.Success), dataKeys: keys, arrKey, arrLen: arrKey ? d[arrKey].length : 0, sampleRowKeys: sampleRow ? Object.keys(sampleRow) : null, sampleTen: sampleRow ? (sampleRow.ten || sampleRow.tenNguon || sampleRow.nguon || null) : null });
      }
      return res.json({ ok: true, since, until, ghiChu: 'Tìm kieuXem có arrKey/ten là NGUỒN dữ liệu (TikTok/Shopee/landing...)', ketqua: out });
    } catch (e) { return res.json({ ok: false, message: e.message }); }
  }

  // DEBUG tìm endpoint "Leads theo nguồn" (báo cáo Số contact theo NGUỒN DỮ LIỆU, cookie,
  // KHÔNG bị giới hạn tần suất). /api/marketing/channel-breakdown?since=&until=&debug=6
  if (String(req.query.debug) === '6') {
    try {
      if (!sandboxCookie) await sandboxLogin();
      const tuNgay = `${since}T00:00:00.000+07:00`, denNgay = `${until}T23:59:59.998+07:00`;
      const payload = { pageInfo: { page: 1, pageSize: 1000 }, sorts: [], kieuXem: 4, loaiNhanVien: 1, isChietKhau: true, isVat: true, date: [tuNgay, denNgay], tuNgay, denNgay, idChiNhanh: SANDBOX_CHINHANH, kieuNgay: 'NgayTao', typeViewDetail: null, strIdNguonDuLieu: null, idPhongBanSale: null, idNhomNhanVienSale: null, idUserSale: null, idPhongBanMkts: null, idNhomNhanVienMkts: null, idUserMkts: null };
      const bases = [
        'https://api.sandbox.com.vn/report/api/report/', 'https://api.sandbox.com.vn/report/api/Report/',
        'https://api.sandbox.com.vn/partner/api/report/', 'https://api.sandbox.com.vn/partner/api/Report/',
        'https://api.sandbox.com.vn/report/api/',
      ];
      const names = [
        'ReportLeadByNguonDuLieuSearch', 'ReportLeadByNguonDuLieu', 'ReportLeadByNguonDataSearch',
        'ReportLeadByDataSourceSearch', 'ReportLeadNguonDuLieuSearch', 'ReportContactByNguonDuLieuSearch',
        'ReportLeadByNguonSearch', 'ReportLeadBySourceSearch', 'ReportLeadTheoNguonSearch',
        'BaoCaoLeadTheoNguonDuLieu', 'BaoCaoLeadTheoNguon', 'BaoCaoMktTheoNguonDuLieu', 'BaoCaoMktTheoNguon',
        'ReportLeadByNguonDuLieuMktSearch', 'ReportContactByNguonSearch', 'ReportDataByNguonSearch',
      ];
      const cands = [];
      for (const b of bases) for (const n of names) cands.push(b + n);
      const out = [];
      for (const url of cands) {
        try {
          const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*', 'Origin': SANDBOX_ORIGIN, 'Referer': SANDBOX_ORIGIN + '/', 'Cookie': sandboxCookie }, body: JSON.stringify(payload) });
          let j = null; try { j = await r.json(); } catch (e) {}
          const d = (j && j.data) || {};
          const keys = j ? (d && typeof d === 'object' ? Object.keys(d) : []) : [];
          const arrKey = keys.find(k => Array.isArray(d[k]) && d[k].length);
          out.push({ url: url.replace('https://api.sandbox.com.vn', ''), status: r.status, success: j ? (j.success ?? j.Success) : null, dataKeys: keys.slice(0, 8), arrKey, arrLen: arrKey ? d[arrKey].length : 0, sampleRowKeys: arrKey ? Object.keys(d[arrKey][0]).slice(0, 20) : null });
        } catch (e) { out.push({ url: url.replace('https://api.sandbox.com.vn', ''), err: e.message }); }
      }
      return res.json({ ok: true, since, until, ghiChu: 'URL nào success=true + có arrKey/rows là báo cáo Leads theo nguồn', ketqua: out });
    } catch (e) { return res.json({ ok: false, message: e.message }); }
  }

  // DEBUG so khớp ngày: lấy đơn ADMIN (lọc idUserMkts=GUID0), phân trang, rồi tách kênh
  // theo TỪNG cách lọc ngày để tìm cách nào ra đúng số của app Sandbox (vd hôm qua TikTok 10, Shopee 9).
  //   /api/marketing/channel-breakdown?since=2026-09-13&until=2026-09-13&debug=8
  if (String(req.query.debug) === '8') {
    try {
      const dOnly = t => (t ? String(t).slice(0, 10) : null);
      const inWin = t => { const d = dOnly(t); return d ? (d >= since && d <= until) : false; };
      const TIKTOK = /tik\s*tok|tiktok|tt\s*shop/i, SHOPEE = /shopee|shoppe/i;
      const chOf = o => { const blob = [o.sourceName, o.utmSource, o.customerType, o.operationName, o.saleUserName, o.reasonToCreate].map(x => String(x || '')).join(' '); return TIKTOK.test(blob) ? 'tiktok' : SHOPEE.test(blob) ? 'shopee' : 'thuong'; };
      // Thử lọc server-side theo Admin trước (rẻ). Giới hạn retry để không treo.
      let j = await fetchSandboxOrders(since, until, { body: { idUserMkts: [ADMIN_MKT_ID] }, maxPages: 8, maxRetry: 2 });
      let os = (j.data || []);
      const named = os.filter(o => !_isAdminOrder(o)).length;
      const filterHonored = os.length > 0 && named === 0;
      if (!filterHonored) os = os.filter(_isAdminOrder); // lọc phía mình nếu server trả cả người khác
      const arrival = o => o.timeSaleReceivingData || o.createTime;
      const split = pred => { const s = { tiktok: 0, shopee: 0, thuong: 0, tong: 0, chot: 0 }; for (const o of os) { if (!pred(o)) continue; s[chOf(o)]++; s.tong++; if (String(o.orderConfirmId) === '1') s.chot++; } return s; };
      const srcCount = {}; for (const o of os) { const sn = (o.sourceName || '(không nguồn)').trim(); srcCount[sn] = (srcCount[sn] || 0) + 1; }
      return res.json({
        ok: true, since, until, filterHonored, adminOrders: os.length, totalRecord: j.totalRecord,
        cachLoc: {
          khong_loc:      split(() => true),
          loc_createTime: split(o => inWin(o.createTime)),
          loc_saleNhanData: split(o => inWin(o.timeSaleReceivingData)),
          loc_ngayDataVe: split(o => inWin(arrival(o))),
          loc_orderConfirmDate: split(o => inWin(o.orderConfirmDate)),
          loc_updateTime: split(o => inWin(o.updateTime)),
        },
        nguon: Object.entries(srcCount).map(([n, c]) => ({ n, c })).sort((a, b) => b.c - a.c),
      });
    } catch (e) { return res.json({ ok: false, message: e.message, rateLimited: !!e.rateLimited }); }
  }

  // DEBUG=11: kiểm tra lọc nguồn theo TỪNG NGƯỜI. Truyền &name=<tên nhân viên>.
  //   /api/marketing/channel-breakdown?since=2026-09-13&until=2026-09-13&debug=11&name=Tạ Quang Trường
  if (String(req.query.debug) === '11') {
    try {
      const name = req.query.name || '';
      // 1) Tìm marketingUserId theo tên trong báo cáo nhân sự.
      const rep = await sandboxReport(since, until);
      const dtos = (rep.json && rep.json.data && rep.json.data.reportLeadByNhanSuMktDtos) || [];
      const row = dtos.find(r => _normNV(r.ten || '') === _normNV(name));
      const marketingUserId = row ? row.marketingUserId : null;
      const contactBaoCao = row ? row.soContact : null;
      // 2) Gọi báo cáo nguồn lọc theo người đó.
      const j = await sandboxSourceReport(since, until, { idUserMkts: marketingUserId ? [marketingUserId] : null });
      const d = (j.json && j.json.data) || {};
      const rows = Array.isArray(d.tableData) ? d.tableData : [];
      const nguon = rows.map(r => ({ ten: r.landingTen || r.tenNguon || '', soContact: Number(r.soContact) || 0, soDonGiao: Number(r.lgtTongDonGiao) || 0 }))
        .filter(x => x.soContact > 0).sort((a, b) => b.soContact - a.soContact);
      const tongNguon = nguon.reduce((s, x) => s + x.soContact, 0);
      return res.json({
        ok: true, since, until, name, marketingUserId, contactBaoCao,
        tongContactCacNguon: tongNguon, khop: contactBaoCao === tongNguon,
        soNguonCoDon: nguon.length, nguon,
      });
    } catch (e) { return res.json({ ok: false, message: e.message }); }
  }

  // DEBUG=9: gọi báo cáo "Leads theo nguồn" (MarketingDashboard/TimTheoDieuKien) bằng cookie
  // để xem cấu trúc dữ liệu trả về. /api/marketing/channel-breakdown?since=&until=&debug=9
  if (String(req.query.debug) === '9') {
    try {
      const j = await sandboxSourceReport(since, until);
      const d = (j.json && j.json.data);
      let info;
      if (Array.isArray(d)) info = { dataIsArray: true, len: d.length, sample: d[0] || null };
      else if (d && typeof d === 'object') {
        const arrays = {};
        for (const k of Object.keys(d)) if (Array.isArray(d[k])) arrays[k] = { len: d[k].length, sample: d[k][0] || null };
        info = { keys: Object.keys(d), arrays };
      } else info = { raw: d };
      return res.json({ ok: true, since, until, httpStatus: j.httpStatus, success: j.json && (j.json.success ?? j.json.Success), message: j.json && (j.json.message || j.json.Message) || null, info });
    } catch (e) { return res.json({ ok: false, message: e.message }); }
  }

  // DEBUG=10: gom báo cáo "Leads theo nguồn" theo kênh để xác nhận số (vd TikTok 10, Shopee 9).
  //   /api/marketing/channel-breakdown?since=2026-09-13&until=2026-09-13&debug=10
  if (String(req.query.debug) === '10') {
    try {
      const j = await sandboxSourceReport(since, until);
      const { agg, list, tongNguon } = sourceChannelAgg(j);
      return res.json({ ok: true, since, until, tongNguon, tiktok: agg.tiktok, shopee: agg.shopee, thuong: agg.thuong, nguonTikTok: list.tiktok, nguonShopee: list.shopee });
    } catch (e) { return res.json({ ok: false, message: e.message }); }
  }

  // DEBUG kiểm tra 1 URL báo cáo do người dùng cung cấp (lấy từ DevTools của app Sandbox).
  //   /api/marketing/channel-breakdown?since=&until=&debug=7&path=/report/api/report/XXX
  //   (hoặc &url=https://api.sandbox.com.vn/...)  — CHỈ cho phép host sandbox.com.vn.
  if (String(req.query.debug) === '7') {
    try {
      if (!sandboxCookie) await sandboxLogin();
      let target = req.query.url || '';
      if (!target && req.query.path) target = 'https://api.sandbox.com.vn' + (String(req.query.path).startsWith('/') ? '' : '/') + req.query.path;
      if (!target) return res.json({ ok: false, message: 'Thiếu ?path= hoặc ?url=' });
      let host = ''; try { host = new URL(target).host; } catch (e) { return res.json({ ok: false, message: 'URL không hợp lệ' }); }
      if (!/(^|\.)sandbox\.com\.vn$/.test(host)) return res.json({ ok: false, message: 'Chỉ cho phép sandbox.com.vn' });
      const tuNgay = `${since}T00:00:00.000+07:00`, denNgay = `${until}T23:59:59.998+07:00`;
      const payload = { pageInfo: { page: 1, pageSize: 1000 }, sorts: [], kieuXem: 4, loaiNhanVien: 1, isChietKhau: true, isVat: true, date: [tuNgay, denNgay], tuNgay, denNgay, idChiNhanh: SANDBOX_CHINHANH, kieuNgay: 'NgayTao', typeViewDetail: null, strIdNguonDuLieu: null, idPhongBanSale: null, idNhomNhanVienSale: null, idUserSale: null, idPhongBanMkts: null, idNhomNhanVienMkts: null, idUserMkts: null };
      const r = await fetch(target, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*', 'Origin': SANDBOX_ORIGIN, 'Referer': SANDBOX_ORIGIN + '/', 'Cookie': sandboxCookie }, body: JSON.stringify(payload) });
      let j = null; try { j = await r.json(); } catch (e) {}
      const d = (j && j.data) || {};
      const keys = (d && typeof d === 'object') ? Object.keys(d) : [];
      const arrKey = keys.find(k => Array.isArray(d[k]) && d[k].length);
      const rows = arrKey ? d[arrKey].slice(0, 30).map(row => ({ ten: row.ten || row.tenNguon || row.tenNguonDuLieu || row.nguon || null, soContact: row.soContact ?? row.soLead ?? null, soDonChot: row.soDonChot ?? null, doanhSo: row.doanhSo ?? null })) : null;
      return res.json({ ok: true, target: target.replace('https://api.sandbox.com.vn', ''), status: r.status, success: j ? (j.success ?? j.Success) : null, message: j && (j.message || j.Message) || null, dataKeys: keys, arrKey, arrLen: arrKey ? d[arrKey].length : 0, sampleRowKeys: arrKey ? Object.keys(d[arrKey][0]) : null, rows });
    } catch (e) { return res.json({ ok: false, message: e.message }); }
  }

  // DEBUG: soi các trường ngày của đơn 1 nhân viên để tìm đúng "ngày data về".
  //   /api/marketing/channel-breakdown?since=&until=&name=...&debug=1
  if (req.query.debug) {
    try {
      const j = await fetchSandboxOrders(since, until, { maxPages: 1 });
      const orders = j.data || [];
      const target = _normNV(req.query.name || 'admin');
      const mine = orders.filter(o => {
        const k = _normNV(o.marketingDisplayName || o.marketingUserName || '') || '(trống)';
        return (k === target) || (target === 'admin' && k === '(trống)');
      });
      const dOnly = t => (t ? String(t).slice(0, 10) : null);
      return res.json({
        ok: true, name: req.query.name, since, until,
        soDon_theo_NgayTao: mine.length,
        dateFields: mine.slice(0, 40).map(o => ({
          createTime: dOnly(o.createTime),
          timeSaleReceivingData: dOnly(o.timeSaleReceivingData),
          orderConfirmDate: dOnly(o.orderConfirmDate),
          timeOrderSubmit: dOnly(o.timeOrderSubmit),
          updateTime: dOnly(o.updateTime),
          chot: String(o.orderConfirmId) === '1' ? 1 : 0,
          sourceName: o.sourceName || null,
        })),
      });
    } catch (e) { return res.json({ ok: false, message: e.message }); }
  }

  try {
    // Lấy từ báo cáo "Leads theo nguồn" (cookie, nhanh, không rate-limit). Cache nhẹ theo ngày.
    if (!(CHBRK.key === key && CHBRK.src && (Date.now() - CHBRK.at) < CHBRK_FRESH)) {
      const [srcJson, repRes] = await Promise.all([
        sandboxSourceReport(since, until),
        sandboxReport(since, until).catch(() => null),
      ]);
      const { agg, list } = sourceChannelAgg(srcJson);
      let adminContact = 0;
      try { if (repRes) { const rep = mapReport(repRes.json); const a = rep.rows.find(r => _normNV(r.name) === 'admin'); adminContact = a ? (Number(a.contact) || 0) : 0; } } catch (e) {}
      CHBRK.key = key; CHBRK.at = Date.now(); CHBRK.src = agg;
      CHBRK.srcList = list; CHBRK.adminContact = adminContact;
      CHBRK.byPerson = sourceByPersonAgg(srcJson);
    }
    const target = _normNV(req.query.name || 'admin');
    // Phân quyền: nhân viên chỉ xem được người trong danh sách được phép (me.employees);
    // không xem Admin hay người ngoài quyền. Admin xem tất cả.
    if (!isAdmin) {
      const allow = new Set((me.employees || []).map(_normNV));
      if (!allow.has(target)) return res.status(403).json({ ok: false, message: 'Bạn không có quyền xem mục này' });
    }
    // Nhân viên (không phải Admin) → trả danh sách NGUỒN có đơn của người đó.
    if (target !== 'admin') {
      const p = (CHBRK.byPerson || {})[target];
      return res.json({
        ok: true, since, until, name: req.query.name || '', theoNguoi: true,
        builtAt: new Date(CHBRK.at).toISOString(),
        tongContact: p ? p.tongContact : 0, tongGiao: p ? p.tongGiao : 0,
        nguon: p ? p.nguon : [],
      });
    }
    // Admin → tách theo kênh TikTok/Shopee/thường (như cũ).
    const agg = CHBRK.src;
    const tiktok = { don: agg.tiktok.soContact, giao: agg.tiktok.soDonGiao };
    const shopee = { don: agg.shopee.soContact, giao: agg.shopee.soDonGiao };
    const thuongDon = Math.max(0, (CHBRK.adminContact || 0) - tiktok.don - shopee.don);
    res.json({
      ok: true, since, until, name: req.query.name || 'admin',
      builtAt: new Date(CHBRK.at).toISOString(),
      adminContact: CHBRK.adminContact,
      tiktok, shopee, thuong: { don: thuongDon },
      nguonTikTok: (CHBRK.srcList.tiktok || []).filter(x => x.soContact > 0),
      nguonShopee: (CHBRK.srcList.shopee || []).filter(x => x.soContact > 0),
    });
  } catch (e) {
    res.json({ ok: false, message: e.message });
  }
});

// (TẠM — để gỡ lỗi) Xem cấu trúc dữ liệu thật từ Sandbox: mở /api/marketing/sample
//  để biết đúng tên trường sản phẩm + trạng thái giao hàng. Xoá sau khi đã chỉnh xong.
app.get('/api/marketing/sample', async (req, res) => {
  if (!SANDBOX_TOKEN) return res.json({ error: 'Chưa khai SANDBOX_TOKEN' });
  const today = new Date().toISOString().slice(0, 10);
  const since = req.query.since || (today.slice(0, 8) + '01');
  const until = req.query.until || today;
  // Thử các kiểu gửi ngày khác nhau để tìm đúng định dạng API chấp nhận:
  //  ?fmt=iso (mặc định) | dateonly | dateplus | notz | utc ;  ?kieu=NgayTao (mặc định)
  const fmt = req.query.fmt || 'iso';
  const kieuNgay = req.query.kieu || 'NgayTao';
  const pi = Number(req.query.pi) || 1;
  const addDay = s => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
  const tuNgay = (fmt === 'dateonly' || fmt === 'dateplus') ? since
    : fmt === 'notz' ? `${since}T00:00:00`
    : fmt === 'utc' ? `${since}T00:00:00.000Z`
    : `${since}T00:00:00+07:00`;
  const denNgay = fmt === 'dateplus' ? addDay(until)
    : fmt === 'dateonly' ? until
    : fmt === 'notz' ? `${until}T23:59:59`
    : fmt === 'utc' ? `${until}T23:59:59.999Z`
    : `${until}T23:59:59+07:00`;
  try {
    const r = await fetch(`${SANDBOX_BASE}/DonHangLogistic/GetOrderByConditions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SANDBOX_TOKEN}` },
      body: JSON.stringify({
        idChiNhanh: SANDBOX_BRANCH, kieuNgay,
        tuNgay, denNgay,
        pageInfo: { page: pi, pageSize: 100 }, sorts: [],
        isIncludeDetail: true, isHistories: true,
      }),
    });
    const json = await r.json();
    const orders = json.data || [];
    const o0 = orders[0] || {};
    const statusRe = /status|giao|ship|deliver|trangthai|confirm/i;
    const statusFields = {};
    for (const k of Object.keys(o0)) if (statusRe.test(k)) statusFields[k] = o0[k];
    const withDetails = orders.find(o => Array.isArray(o.details) && o.details.length);
    const dOnly = t => (t ? String(t).slice(0, 10) : null);
    const createDates = orders.map(o => dOnly(o.createTime));
    const outOfRange = createDates.filter(d => d && (d < since || d > until)).length;
    res.json({
      success: json.success, errMsg: json.message || json.Message || null,
      totalRecord: json.totalRecord, count: orders.length,
      triedFmt: fmt, triedKieu: kieuNgay, sentTuNgay: tuNgay, sentDenNgay: denNgay,
      askedRange: [since, until],
      outOfRangeCount: outOfRange,                 // > 0 => bộ lọc ngày KHÔNG ăn
      distinctCreateDates: [...new Set(createDates)].sort(),
      createTimeSample: orders.slice(0, 20).map(o => o.createTime),
      dateFieldsSample: orders.slice(0, 12).map(o => ({
        create: o.createTime, recv: o.timeSaleReceivingData,
        confirm: o.orderConfirmDate, submit: o.timeOrderSubmit, update: o.updateTime,
      })),
      orderKeys: Object.keys(o0),
      statusFields,
      anyDetailsNonEmpty: orders.some(o => Array.isArray(o.details) && o.details.length),
      detailsSampleKeys: withDetails ? Object.keys(withDetails.details[0]) : null,
      detailsSample: withDetails ? withDetails.details.slice(0, 2) : [],
    });
  } catch (e) { res.json({ error: e.message }); }
});

// (TẠM — soi NGUỒN/CHIẾN DỊCH của đơn) Cần đăng nhập admin.
//   Mở /api/marketing/nguon-fields?since=2026-08-01&until=2026-08-29
//   → xem đơn Sandbox có trường nào chứa nguồn / UTM / link landing page hay không,
//     kèm vài giá trị mẫu để biết Ladipage đã đẩy campaign vào Sandbox tới đâu.
app.get('/api/marketing/nguon-fields', async (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin mới xem được' });
  if (!SANDBOX_TOKEN) return res.json({ ok: false, message: 'Chưa khai SANDBOX_TOKEN' });
  const today = new Date().toISOString().slice(0, 10);
  const since = req.query.since || (today.slice(0, 8) + '01');
  const until = req.query.until || today;
  const addDay = s => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
  // Tên trường "giống nguồn/chiến dịch/link"
  const SRC_RE = /nguon|source|utm|campaign|chiendich|\bref\b|marketing|\blp\b|landing|link|url|web|page|origin|kenh|goc|form|note|ghichu|khac/i;
  try {
    const r = await fetch(`${SANDBOX_BASE}/DonHangLogistic/GetOrderByConditions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SANDBOX_TOKEN}` },
      body: JSON.stringify({
        idChiNhanh: SANDBOX_BRANCH, kieuNgay: 'NgayTao',
        tuNgay: since, denNgay: addDay(until),
        pageInfo: { page: Number(req.query.pi) || 1, pageSize: 100 }, sorts: [],
        isIncludeDetail: true, isHistories: false,
      }),
    });
    const json = await r.json().catch(() => ({ success: false }));
    const orders = json.data || [];
    // Gộp tất cả tên trường của các đơn trong trang
    const allKeys = new Set();
    orders.forEach(o => Object.keys(o || {}).forEach(k => allKeys.add(k)));
    // Các trường giống nguồn + vài giá trị mẫu (không rỗng, không trùng)
    const srcKeys = [...allKeys].filter(k => SRC_RE.test(k));
    const srcSamples = {};
    srcKeys.forEach(k => {
      const vals = [];
      for (const o of orders) {
        const v = o[k];
        if (v != null && String(v).trim() !== '' && !vals.some(x => x === v)) vals.push(v);
        if (vals.length >= 8) break;
      }
      srcSamples[k] = vals;
    });
    const withDetails = orders.find(o => Array.isArray(o.details) && o.details.length);
    res.json({
      ok: json.success !== false,
      count: orders.length,
      range: [since, until],
      allOrderKeys: [...allKeys].sort(),
      sourceLikeFields: srcKeys.sort(),
      sourceLikeSamples: srcSamples,
      detailKeys: withDetails ? Object.keys(withDetails.details[0]) : null,
    });
  } catch (e) { res.json({ ok: false, message: e.message }); }
});

/* ===================== QUY ĐỔI ĐƠN ↔ CHIẾN DỊCH QUẢNG CÁO (trang riêng) =====================
   Trang /attribution.html — TÁCH RIÊNG, không ảnh hưởng hệ thống cũ.
   - Đơn Sandbox gom theo NGUỒN (sourceName ≈ landing page).
   - Chi tiêu Meta (theo chiến dịch) cộng dồn về đúng nguồn (khớp theo từ khoá tên).
   - Job nền + polling để tránh timeout do Sandbox giới hạn ~62s/trang.
   ============================================================================================= */
const ATTR = { fetching: false, since: null, until: null, bySource: {}, loaded: 0, error: null, lastUpdated: null };

async function fetchAttribution(since, until) {
  ATTR.fetching = true; ATTR.since = since; ATTR.until = until;
  ATTR.bySource = {}; ATTR.loaded = 0; ATTR.error = null;
  const seen = new Set();
  let rateRetries = 0;
  try {
    for (let page = 1; page <= MKT_MAX_PAGES; page++) {
      const r = await fetch(`${SANDBOX_BASE}/DonHangLogistic/GetOrderByConditions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SANDBOX_TOKEN}` },
        body: JSON.stringify({
          idChiNhanh: SANDBOX_BRANCH, kieuNgay: 'NgayTao',
          tuNgay: since, denNgay: addDay(until),
          pageInfo: { page, pageSize: 100 }, sorts: [],
          isIncludeDetail: false, isHistories: false,
        }),
      });
      const j = await r.json().catch(() => ({ success: false, message: 'Phản hồi không hợp lệ' }));
      if (!j.success) {
        const msg = String(j.message || j.Message || '');
        if (/chờ|cần chờ|giây|rate|quá nhanh/i.test(msg) && rateRetries < 8) {
          const m = msg.match(/(\d+)\s*s/); await sleep(((m ? Number(m[1]) : 60) + 3) * 1000);
          rateRetries++; page--; continue;
        }
        ATTR.error = msg || 'API Sandbox báo lỗi'; break;
      }
      rateRetries = 0;
      const orders = j.data || [];
      let newSeen = 0;
      for (const o of orders) {
        const id = String(o.orderId || o.orderCode || o.orderNumber || '');
        if (!id || seen.has(id)) continue;
        seen.add(id); newSeen++;
        const d = (o.createTime || '').slice(0, 10);
        if (d && (d < since || d > until)) continue;
        const key = ((o.sourceName || '').trim()) || '(không có nguồn)';
        const s = ATTR.bySource[key] || (ATTR.bySource[key] = { nguon: key, sourceId: o.sourceId || '', don: 0, chot: 0, doanhThu: 0, kenh: {} });
        s.don += 1;
        if (String(o.orderConfirmId) === '1') { s.chot += 1; s.doanhThu += Number(o.totalPrice || 0); }
        const kenh = ((o.utmSource || '').toLowerCase().trim()) || '(trống)';
        s.kenh[kenh] = (s.kenh[kenh] || 0) + 1;
      }
      ATTR.loaded = seen.size;
      if (orders.length < 100) break;
      if (newSeen === 0) break;
      await sleep(MKT_PAGE_DELAY_MS);
    }
    ATTR.lastUpdated = new Date().toISOString();
  } catch (e) { ATTR.error = e.message; }
  finally { ATTR.fetching = false; }
}

// Ghép chi tiêu Meta (theo chiến dịch) về các nguồn theo trùng TỪ KHOÁ tên.
function buildAttributionRows() {
  const stripD = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
  const STOP = new Set(['td', 'auto', 'ct', 'oto', 'o', 'to', 'sp', 'ban', 'le', 'si', 'the', 'hang', 'moi', 'va', 'cho', 'ad', 'ads', 'camp', 'chien', 'dich', 'test', 'new', 'tdmjsc', 'tdm', 'ver', 'video', 'anh', 'copy', 'x', 'care', 'cool']);
  const rawTok = s => stripD(s).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
  const tok = s => rawTok(s).filter(w => w.length >= 2 && !STOP.has(w) && !/^\d+$/.test(w));
  // Tên người: token đầu tiên bỏ qua mã kiểu "td3"/"td" và số → "hieu", "phuong", "giang"…
  const firstName = s => { for (const w of rawTok(s)) { if (/^td\d*$/.test(w) || /^\d+$/.test(w)) continue; return w; } return ''; };

  const sources = Object.values(ATTR.bySource);
  sources.forEach(s => { s.chiTieu = 0; s.campaigns = []; s._person = firstName(s.nguon); s._tok = new Set(tok(s.nguon)); });

  const camps = (cachedCampaigns(ATTR.since, ATTR.until) || [])
    .map(c => ({ name: c.name, employee: c.employee, spend: (c.daily || []).reduce((a, x) => a + (x.spent || 0), 0) }))
    .filter(c => c.spend > 0);

  // GHÉP: chỉ gán chiến dịch vào nguồn khi CÙNG NGƯỜI, rồi trong cùng người mới
  // xét trùng từ khoá SẢN PHẨM (bỏ chính tên người) → tránh gom nhầm nhiều người.
  const unmatched = [];
  for (const c of camps) {
    const cPerson = firstName(c.name);
    const cTok = tok(c.name);
    let best = null, bestScore = 0;
    for (const s of sources) {
      if (!cPerson || s._person !== cPerson) continue;      // cùng người mới xét
      let sc = 0; for (const w of cTok) if (w !== cPerson && s._tok.has(w)) sc++;
      if (sc > bestScore) { bestScore = sc; best = s; }
    }
    if (best && bestScore >= 1) { best.chiTieu += c.spend; best.campaigns.push({ name: c.name, spend: c.spend }); }
    else unmatched.push(c);
  }
  const rows = sources.map(s => ({
    nguon: s.nguon, don: s.don, chot: s.chot, doanhThu: s.doanhThu, kenh: s.kenh,
    chiTieu: Math.round(s.chiTieu),
    cpa: s.don ? Math.round(s.chiTieu / s.don) : 0,
    cpChot: s.chot ? Math.round(s.chiTieu / s.chot) : 0,
    roas: s.chiTieu ? Math.round(s.doanhThu / s.chiTieu * 100) / 100 : 0,
    campaigns: s.campaigns.sort((a, b) => b.spend - a.spend),
  })).sort((a, b) => b.don - a.don);
  const totals = {
    don: rows.reduce((a, r) => a + r.don, 0),
    chot: rows.reduce((a, r) => a + r.chot, 0),
    doanhThu: rows.reduce((a, r) => a + r.doanhThu, 0),
    chiTieu: Math.round(camps.reduce((a, c) => a + c.spend, 0)),
    chiTieuKhop: rows.reduce((a, r) => a + r.chiTieu, 0),
  };
  return { rows, unmatched: unmatched.sort((a, b) => b.spend - a.spend), totals };
}

// Bắt đầu tải dữ liệu đơn (nền). Trả về ngay.
app.post('/api/attribution/refresh', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  if (!SANDBOX_TOKEN) return res.json({ ok: false, message: 'Chưa khai SANDBOX_TOKEN' });
  const since = (req.body && req.body.since) || new Date().toISOString().slice(0, 10);
  const until = (req.body && req.body.until) || since;
  if (ATTR.fetching) return res.json({ ok: true, started: false, message: 'Đang tải…' });
  fetchAttribution(since, until).catch(() => {});
  // Nạp sẵn chi tiêu Meta cho khoảng ngày này (nếu chưa có cache)
  if (!cachedCampaigns(since, until)) getCampaigns(since, until, {}).catch(() => {});
  res.json({ ok: true, started: true });
});

// Trả báo cáo (đơn theo nguồn + chi tiêu Meta đã ghép).
app.get('/api/attribution/report', (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const since = req.query.since || new Date().toISOString().slice(0, 10);
  const until = req.query.until || since;
  const rangeReady = ATTR.since === since && ATTR.until === until && ATTR.lastUpdated;
  const metaReady = !!cachedCampaigns(since, until);
  const built = rangeReady ? buildAttributionRows() : { rows: [], unmatched: [], totals: null };
  res.json({
    ok: true, since, until,
    fetching: ATTR.fetching,
    rangeReady: !!rangeReady,
    metaReady,
    ordersLoaded: (ATTR.since === since && ATTR.until === until) ? ATTR.loaded : 0,
    error: ATTR.error,
    lastUpdated: ATTR.lastUpdated,
    rows: built.rows, unmatchedCampaigns: built.unmatched, totals: built.totals,
  });
});

// (TẠM — tự dò) Thử lần lượt các kiểu ngày để biết kiểu nào API lọc theo NGÀY TẠO.
//  Mở /api/marketing/kieu-test?day=2026-06-12 để BẮT ĐẦU (chạy ngầm ~5-6 phút),
//  rồi mở lại chính link đó mỗi ~1 phút để xem kết quả điền dần. Xoá sau khi xong.
const KIEU_TEST = { running: false, day: null, startedAt: null, finishedAt: null, results: [], note: '' };
const KIEU_LIST = ['NgayTao', 'SaleNgayNhanData', 'DonHangNgayChot', 'NgayDangDon', 'NgayCapNhat'];

async function runKieuTest(day) {
  KIEU_TEST.running = true; KIEU_TEST.day = day;
  KIEU_TEST.startedAt = new Date().toISOString(); KIEU_TEST.finishedAt = null;
  KIEU_TEST.results = []; KIEU_TEST.note = '';
  const tuNgay = `${day}T00:00:00+07:00`;
  const denNgay = `${day}T23:59:59+07:00`;
  const dOnly = t => (t ? String(t).slice(0, 10) : null);
  try {
    for (const kieu of KIEU_LIST) {
      let attempt = 0, done = false;
      while (!done && attempt < 6) {
        attempt++;
        const r = await fetch(`${SANDBOX_BASE}/DonHangLogistic/GetOrderByConditions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SANDBOX_TOKEN}` },
          body: JSON.stringify({
            idChiNhanh: SANDBOX_BRANCH, kieuNgay: kieu,
            tuNgay, denNgay, pageInfo: { page: 1, pageSize: 100 }, sorts: [],
            isIncludeDetail: false, isHistories: false,
          }),
        });
        const json = await r.json().catch(() => ({ success: false, message: 'Phản hồi không hợp lệ' }));
        if (!json.success) {
          const msg = String(json.message || json.Message || '');
          if (/chờ|cần chờ|call api|giây|rate|quá nhanh/i.test(msg) && attempt < 6) {
            const m = msg.match(/(\d+)\s*s/);
            await sleep(((m ? Number(m[1]) : 60) + 3) * 1000); continue;
          }
          KIEU_TEST.results.push({ kieu, error: msg || 'lỗi', count: 0 });
          done = true; break;
        }
        const orders = json.data || [];
        const inRange = field => orders.filter(o => dOnly(o[field]) === day).length;
        KIEU_TEST.results.push({
          kieu, count: orders.length,
          createOnDay: inRange('createTime'),       // ngày tạo = đúng ngày?
          recvOnDay: inRange('timeSaleReceivingData'),
          confirmOnDay: inRange('orderConfirmDate'),
          submitOnDay: inRange('timeOrderSubmit'),
          updateOnDay: inRange('updateTime'),
          createSample: orders.slice(0, 3).map(o => o.createTime),
        });
        done = true;
      }
      await sleep(63 * 1000); // tôn trọng giới hạn ~60s/lần gọi
    }
  } catch (e) {
    KIEU_TEST.note = 'Lỗi: ' + e.message;
  } finally {
    KIEU_TEST.running = false; KIEU_TEST.finishedAt = new Date().toISOString();
  }
}

app.get('/api/marketing/kieu-test', (req, res) => {
  if (!SANDBOX_TOKEN) return res.json({ error: 'Chưa khai SANDBOX_TOKEN' });
  const day = req.query.day || '2026-06-12';
  if (!KIEU_TEST.running && (req.query.restart === '1' || KIEU_TEST.results.length === 0 || KIEU_TEST.day !== day)) {
    runKieuTest(day); // chạy ngầm, không await
  }
  res.json({
    huongDan: 'Mỗi kiểu cách nhau ~63s. Mở lại link này mỗi ~1 phút để xem kết quả điền dần. '
      + 'Kiểu nào có createOnDay gần bằng count chính là kiểu lọc theo NGÀY TẠO (đúng cái cần dùng).',
    running: KIEU_TEST.running, day: KIEU_TEST.day,
    startedAt: KIEU_TEST.startedAt, finishedAt: KIEU_TEST.finishedAt,
    daThu: KIEU_TEST.results.length + '/' + KIEU_LIST.length,
    results: KIEU_TEST.results, note: KIEU_TEST.note,
  });
});

/* ===================== TRANG SẢN PHẨM =====================
   - Người quản lý sản phẩm: đồng bộ từ Google Sheet (publish ra CSV).
       Khai SHEET_CSV_URL = link CSV của sheet.
   - Số contact + số đơn chốt theo sản phẩm: từ báo cáo Sandbox "MKT theo SP".
       (Dùng chung phiên đăng nhập web đã có. Nếu URL báo cáo khác, đặt SANDBOX_PRODUCT_REPORT_URL.)
   ========================================================== */
const SHEET_CSV_URL = process.env.SHEET_CSV_URL || '';
const SANDBOX_PRODUCT_REPORT_URL = process.env.SANDBOX_PRODUCT_REPORT_URL
  || 'https://api.sandbox.com.vn/report/api/Report/BaoCaoMktTheoSanPham';

const normProd = s => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');

// CSV/TSV parser nhỏ — tự nhận dấu phân tách (phẩy, tab, hoặc chấm phẩy)
function parseCSV(text) {
  const firstLine = (text.split(/\r?\n/)[0] || '');
  const n = ch => (firstLine.split(ch).length - 1);
  let delim = ',';
  if (n('\t') > n(delim)) delim = '\t';
  if (n(';') > n(delim)) delim = ';';
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c === '\r') { /* bỏ */ }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

let OWNERS = {}, OWNERS_AT = 0, OWNERS_NGUON = ''; const OWNERS_TTL = 5 * 60 * 1000;
// Danh sách SP OMS thay Google Sheet (người dùng yêu cầu 14/12/2026): sau khi admin bấm "Nhập từ Google Sheet" ở tab
// Sản phẩm OMS (oms_config.sp_nguon_oms), quản lý / giá nhập / ngày đăng / giá Thái đọc từ oms_products
// (global.__omsOwnerList, oms.js). Chưa nhập hoặc không đọc được OMS thì đọc sheet như cũ.
async function loadOwnersOms() {
  if (typeof global.__omsOwnerList !== 'function') return null;
  const rows = await global.__omsOwnerList();
  if (!rows || !rows.length) return null;
  const map = {};
  for (const r of rows) {
    const praw = String(r.ten_sp || '').trim(), m = String(r.quan_ly || '').trim(), giaNhap = Number(r.gia_nhap) || 0;
    const p = normProd(praw);
    if (p && (m || giaNhap)) map[p] = { manager: m, productRaw: praw, giaNhap, giaThai: Number(r.gia_thai) || 0,
      maSPThai: String(r.ma_sp_thai || '').trim().toUpperCase(), ngayDang: r.ngay_dang || null };
  }
  return Object.keys(map).length ? map : null;
}
async function loadOwners(force) {
  if (!force && Object.keys(OWNERS).length && Date.now() - OWNERS_AT < (OWNERS_NGUON === 'oms' ? 60e3 : OWNERS_TTL)) return OWNERS;
  try {
    const m = await loadOwnersOms();
    if (m) { OWNERS = m; OWNERS_AT = Date.now(); OWNERS_NGUON = 'oms'; return OWNERS; }
  } catch (e) { console.error('[OWNERS] đọc danh sách SP OMS lỗi, dùng Google Sheet:', e.message); }
  if (!SHEET_CSV_URL) return OWNERS;
  if (!force && Object.keys(OWNERS).length && Date.now() - OWNERS_AT < OWNERS_TTL) return OWNERS;
  try {
    const r = await fetchWithTimeout(SHEET_CSV_URL, { redirect: 'follow' });
    const text = await r.text();
    const rows = parseCSV(text).filter(rw => rw.some(c => String(c).trim() !== ''));
    if (!rows.length) return OWNERS;
    let pCol = 0, mCol = 1, start = 0;
    const hdr = rows[0].map(h => String(h).trim().toLowerCase());
    const find = keys => hdr.findIndex(h => keys.some(k => h.includes(k)));
    const pc = find(['sản phẩm', 'san pham', 'sanpham', 'product', 'tên sp', 'ten sp']);
    const mc = find(['quản lý', 'quan ly', 'phụ trách', 'phu trach', 'nhân viên', 'nhan vien', 'người', 'nguoi']);
    let gc = find(['giá nhập', 'gia nhap', 'gianhap', 'giá vốn', 'gia von']);
    let dc = find(['ngày đăng', 'ngay dang', 'ngaydang', 'ngày tạo', 'ngay tao', 'ngày lên', 'ngay len']);
    let tc = find(['giá thái', 'gia thai', 'giathai', 'thai price', 'giá thb', 'gia thb']);
    let cc = find(['mã sp thái', 'ma sp thai', 'mã thái', 'ma thai', 'thai code', 'product code thai']);
    if (pc >= 0 && mc >= 0) { pCol = pc; mCol = mc; start = 1; }
    if (gc < 0 && start === 1) gc = 3; // mặc định cột D = giá nhập
    if (dc < 0 && start === 1) dc = 4; // mặc định cột E = ngày đăng
    const toNum = v => { const n = parseInt(String(v == null ? '' : v).replace(/[^\d]/g, ''), 10); return isNaN(n) ? 0 : n; };
    // Parse ngày DD/MM/YYYY hoặc DD-MM-YYYY -> 'YYYY-MM-DD' (null nếu trống/sai)
    const parseDate = v => {
      const s = String(v == null ? '' : v).trim();
      if (!s) return null;
      const mm = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
      if (!mm) return null;
      let d = mm[1], mo = mm[2], y = mm[3];
      y = y.length === 2 ? '20' + y : y;
      const dt = new Date(+y, +mo - 1, +d);
      return isNaN(dt.getTime()) ? null : dt.toISOString().slice(0, 10);
    };
    const map = {};
    for (let i = start; i < rows.length; i++) {
      const praw = String(rows[i][pCol] || '').trim();
      const m = String(rows[i][mCol] || '').trim();
      const giaNhap = gc >= 0 ? toNum(rows[i][gc]) : 0;
      const giaThai = tc >= 0 ? toNum(rows[i][tc]) : 0;
      const maSPThai = cc >= 0 ? String(rows[i][cc] || '').trim().toUpperCase() : '';
      const ngayDang = dc >= 0 ? parseDate(rows[i][dc]) : null;
      const p = normProd(praw);
      if (p && (m || giaNhap)) map[p] = { manager: m, productRaw: praw, giaNhap, giaThai, maSPThai, ngayDang };
    }
    if (Object.keys(map).length) { OWNERS = map; OWNERS_AT = Date.now(); OWNERS_NGUON = 'sheet'; }
  } catch (e) { /* giữ bản cũ nếu lỗi */ }
  return OWNERS;
}

// Gọi báo cáo sản phẩm (dùng phiên đăng nhập web của máy chủ)
async function sandboxProductReport(since, until, extra = {}) {
  const tuNgay = `${since}T00:00:00+07:00`, denNgay = `${until}T23:59:59+07:00`;
  const payload = {
    strIdNguonDuLieu: null, kieuNgay: 'NgayTao', tuNgay, denNgay,
    idNhomSanPham: null, idSanPhamCha: null, idSanPham: null, unitCode: null,
    tiTrongChiaTinhTheo: 0, isChietKhau: true, isVat: true,
    idChiNhanh: SANDBOX_CHINHANH, typeViewDetail: null,
    idPhongBanSale: null, idNhomNhanVienSale: null, idUserSale: null,
    idPhongBanMkts: null, idNhomNhanVienMkts: null, idUserMkts: null,
    date: [tuNgay, denNgay], khoId: null,
    pageInfo: { page: 1, pageSize: 1000 }, sorts: [],
    ...extra
  };
  const call = url => fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*', 'Origin': SANDBOX_ORIGIN, 'Referer': SANDBOX_ORIGIN + '/', 'Cookie': sandboxCookie },
    body: JSON.stringify(payload),
  });
  if (!sandboxCookie) await sandboxLogin();
  let r = await call(SANDBOX_PRODUCT_REPORT_URL);
  if (r.status === 401 || r.status === 403) { await sandboxLogin(); r = await call(SANDBOX_PRODUCT_REPORT_URL); }
  const j = await r.json().catch(() => ({ success: false, message: 'Phản hồi không hợp lệ' }));
  return { httpStatus: r.status, json: j };
}

// Chuyển dữ liệu báo cáo sản phẩm -> bảng, ghép người quản lý từ Google Sheet
function mapProductReport(j, owners) {
  const d = (j && j.data) || {};
  // báo cáo trả về nhiều lưới; lấy lưới theo sản phẩm
  let arr = Array.isArray(d.productGridTable) ? d.productGridTable
          : Array.isArray(d.mainGridTable) ? d.mainGridTable : null;
  if (!Array.isArray(arr)) { for (const k of Object.keys(d)) { if (Array.isArray(d[k]) && d[k].length) { arr = d[k]; break; } } }
  arr = arr || [];
  const pick = (o, keys) => { for (const k of keys) if (o[k] != null) return o[k]; return null; };
  return arr.map(o => {
    const name = pick(o, ['tenSanPham', 'tenSp', 'sanPham', 'itemName', 'productName', 'ten', 'name']) || '';
    const contact = +pick(o, ['soLuongContact', 'soLuongContactThucTe', 'soContact', 'contact', 'tongSoContact', 'soLuongContactPercent']) || 0;
    const chot = +pick(o, ['soLuongChotDon', 'soLuongChotDonThucTe', 'soDonChot', 'soDonHang', 'donChot', 'soDon', 'chot', 'tongSoDonHang']) || 0;
    const soSP = +pick(o, ['soLuongSanPham', 'soLuongSanPhamChot', 'soLuongSanPhamThucTe', 'soLuongSp', 'tongSanPham', 'tongSoSanPham', 'soSanPham', 'slSanPham', 'soSP']) || 0;
    const own = owners[normProd(name)];
    return { product: String(name).trim(), manager: own ? own.manager : '', contact, chot, soSP };
  });
}

/* Chi tiêu quảng cáo theo sản phẩm Sandbox (cột CPA trang Sản phẩm, người dùng yêu cầu 25/11/2026).
   CPA = chi tiêu (sau thuế, × 1 + QC_TAX như trang Ads) / số contact của SP = Sandbox + OMS chi nhánh được tick (omsContacts; HKD TD không cộng).
   Mỗi nhóm quảng cáo (camp không đọc được nhóm thì cả camp) gán cho 1 SP, lần lượt:
     1. SP nhiều đơn OMS nhất của nhóm (camp 1 nhóm: của camp) trong khoảng ngày (đơn đã ra nhóm / chiến dịch);
     2. trang đích quảng cáo (ads[].land) khớp bảng "Đăng ký link" OMS; camp nhiều nhóm: tiếp theo SP nhiều đơn nhất của camp;
     3. tên SP Sandbox (hoặc tên SP OMS) nằm trong tên camp / nhóm (không dấu, tên dài nhất).
   Tên SP OMS → SP Sandbox: trùng tên (không dấu), không thì tên này chứa tên kia (chỉ khi ra đúng 1 SP).
   Nhóm không ra SP → "chưa rõ SP" (xem /api/products/spend-map để biết vì sao). */
const _nt = s => String(s == null ? '' : s).replace(/[đĐ]/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const _linkNorm = u => String(u || '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '')
  .replace(/[?#].*$/, '').replace(/\/+$/, '');
const _pathOf = L => { const i = L.indexOf('/'); return i > 0 && /\./.test(L.slice(0, i)) ? L.slice(i) : (L.startsWith('/') ? L : ''); };
/* Giá nhập theo tên SP Sandbox (người dùng báo 16/12/2026: giá vốn Trà My T11 thiếu đúng phần gel, 3.780.000).
   Tên đúng như danh sách SP; không thì so không dấu, bỏ khoảng trắng ("Ô tô" = "ÔTÔ"). Tên combo "<n> <SP>"
   (vd "4 Gel Đuổi Chuột Ô tô" = 4 gel) chưa có giá riêng → n × giá nhập SP đó. Không ra → 0. */
const _giaIdx = new WeakMap();
function giaNhapTen(owners, ten) {
  if (!owners) return 0;
  let idx = _giaIdx.get(owners);
  if (!idx) {
    idx = new Map();
    for (const o of Object.values(owners)) { const k = _nt(o.productRaw || o.product || '').replace(/ /g, ''); const g = +o.giaNhap || 0; if (k && g && !idx.has(k)) idx.set(k, g); }
    _giaIdx.set(owners, idx);
  }
  const mot = t => { const o = owners[normProd(t)]; const g = o ? (+o.giaNhap || 0) : 0; return g || idx.get(_nt(t).replace(/ /g, '')) || 0; };
  const g = mot(ten);
  if (g) return g;
  const m = /^\s*(\d{1,2})\s*(?:x\s+)?(\S.*)$/i.exec(String(ten || ''));
  if (m && +m[1] > 0) { const g1 = mot(m[2]); if (g1) return +m[1] * g1; }
  return 0;
}
// Tên SP (OMS / bảng link) → tên SP Sandbox: trùng tên không dấu, không thì tên này chứa tên kia (chỉ khi ra đúng 1 SP)
function sbMatcher(sbNames) {
  const sb = [...new Set(sbNames.filter(Boolean))].map(n => ({ n, k: _nt(n) })).filter(x => x.k.length >= 3);
  const byKey = new Map(sb.map(x => [x.k, x.n]));
  const matchName = x => {
    const k = _nt(x);
    if (!k) return null;
    if (byKey.has(k)) return byKey.get(k);
    const c = sb.filter(o => (k.length >= 4 && (' ' + o.k + ' ').includes(' ' + k + ' ')) || (o.k.length >= 4 && (' ' + k + ' ').includes(' ' + o.k + ' ')));
    return c.length === 1 ? c[0].n : null;
  };
  return { sb, matchName };
}
// Đơn OMS Ship thành công của chi nhánh không đẩy về Sandbox (HKD Thắng…, tick ở trang Marketing) cho Lương MKT,
// Lương PTSP (→ Kết quả kinh doanh). Tên SP ghép với SP Sandbox / bảng chủ SP (sbMatcher, giữ tên OMS nếu không ra),
// NV ghép qua trang Nhân viên (tên + bí danh → tên đầy đủ), đơn không NV → 'Admin'.
// Trả { rows:[{nv, sp, soDon, soSP, doanhThu}], cn:[tên chi nhánh], loi }.
async function omsShipped(since, until, owners, sbNames) {
  if (typeof global.__omsShippedByNvSp !== 'function') return { rows: [], cn: [] };
  try {
    const r = await global.__omsShippedByNvSp(since, until);
    if (!r) return { rows: [], cn: [] };
    const { matchName } = sbMatcher([...(sbNames || []), ...Object.values(owners || {}).map(o => o.productRaw)]);
    const canon = {};
    for (const e of refreshEmployees()) [e.full, ...(e.aliases || [])].forEach(n => { if (n) canon[normProd(n)] = e.full; });
    return {
      cn: r.branches.filter(b => b.cong).map(b => b.ten),
      rows: r.rows.map(o => ({ ...o, nv: o.nv ? (canon[normProd(o.nv)] || o.nv) : 'Admin', sp: (o.sp && matchName(o.sp)) || o.sp })),
    };
  } catch (e) {
    console.error('[omsShipped]', e.message);
    return { rows: [], cn: [], loi: e.message };
  }
}

// Đơn OMS theo SP Sandbox của chi nhánh được tick ở trang Marketing (HKD Thắng; người dùng 11/12/2026: đơn Sandbox
// cũng về OMS HKD TD nên chỉ cộng chi nhánh không đẩy về Sandbox, HKD TD không bao giờ). Cộng thêm vào contact /
// chốt / số SP của Sandbox. SP OMS không ghép được tên Sandbox thì giữ tên OMS (dòng riêng). null = không đọc được OMS.
async function omsContacts(since, until, sbNames) {
  if (typeof global.__omsContactsByProduct !== 'function') return null;
  const r = await global.__omsContactsByProduct(since, until);
  if (!r) return null;
  const { matchName } = sbMatcher(sbNames);
  const by = {}, extra = {};
  const add = (m, k, o) => { const x = m[k] ||= { contact: 0, chot: 0, soSP: 0 }; x.contact += o.n; x.chot += o.chot; x.soSP += o.soSP; };
  for (const o of r.rows) {
    const name = String(o.san_pham || '').trim();
    const sp = matchName(name);
    if (sp) add(by, sp, o); else add(extra, name || '(không ghi SP)', o);
  }
  return { by, extra, cn: r.branches.filter(b => b.cong).map(b => b.ten) };
}
// Bộ ghép nhóm / camp → SP (dùng chung cho productSpend và ô "Tìm theo sản phẩm" trang Ads).
// names = danh sách tên SP chuẩn (SP Sandbox hoặc SP OMS); orders = __omsAdsetProductsRange; links = __omsLinkProducts.
function productAssigner(names, orders, links, omsProds) {
  const { sb, matchName } = sbMatcher(names);
  const ordS = {}, ordC = {};
  const add = (m, k, v, n) => { if (k) ((m[k] ||= {})[v] = (m[k][v] || 0) + n); };
  for (const r of orders || []) { add(ordS, String(r.fb_adset_id || ''), r.san_pham, +r.n || 0); add(ordC, String(r.fb_campaign_id || ''), r.san_pham, +r.n || 0); }
  const lk = (links || []).map(l => ({ pat: _linkNorm(l.url_pattern), ten: l.ten_sp || '' })).filter(l => l.pat && l.ten)
    .map(l => ({ ...l, path: _pathOf(l.pat) })).sort((a, b) => b.pat.length - a.pat.length);
  const nameKeys = [...sb.map(o => ({ k: o.k, n: o.n })), ...(omsProds || []).map(p => ({ k: _nt(p.ten_sp), n: matchName(p.ten_sp) }))]
    .filter(o => o.n && o.k.length >= 4).sort((a, b) => b.k.length - a.k.length);
  // c = camp, a = nhóm (null = cả camp), multi = camp có nhiều nhóm đang xét → { sp, src }
  return (c, a, multi) => {
    let sp = null, src = '';
    const fromOrd = o => {
      if (sp || !o) return;
      const top = Object.entries(o).sort((x, y) => y[1] - x[1])[0][0];
      sp = matchName(top); if (sp) src = 'đơn OMS: ' + top;
    };
    // Camp nhiều nhóm: đơn của chính nhóm → trang đích của nhóm → đơn cả camp
    fromOrd(multi ? ordS[a.id] : (ordC[String(c.id)] || (a && ordS[a.id])));
    if (!sp) {
      const ads = a ? (a.ads || []) : (c.adsets || []).flatMap(x => x.ads || []);
      const hits = new Set();
      for (const ad of ads) for (const l of ad.land || []) {
        const L = _linkNorm(l), P = _pathOf(L);
        const m = lk.find(x => L === x.pat) || lk.find(x => L.includes(x.pat)) || (P && lk.find(x => x.path && (P === x.path || P.startsWith(x.path + '/'))));
        const n = m && matchName(m.ten);
        if (n) hits.add(n);
      }
      if (hits.size === 1) { sp = [...hits][0]; src = 'trang đích'; }
    }
    if (multi) fromOrd(ordC[String(c.id)]);
    if (!sp) {
      const nm = ' ' + _nt(c.name + ' ' + (a ? a.name : '')) + ' ';
      const h = nameKeys.find(x => nm.includes(' ' + x.k + ' '));
      if (h) { sp = h.n; src = 'tên camp'; }
    }
    return { sp, src };
  };
}
const _callG = async (fn, ...a) => { if (typeof fn !== 'function') return []; try { return (await fn(...a)) || []; } catch (e) { console.error('[SP]', e.message); return []; } };
async function productSpend(since, until, sbNames) {
  const [camps, orders, links, omsProds] = await Promise.all([
    getCampaigns(since, until),
    _callG(global.__omsAdsetProductsRange, since, until),
    _callG(global.__omsLinkProducts),
    _callG(global.__omsProductList),
  ]);
  const assign = productAssigner(sbNames, orders, links, omsProds);
  const TAX = 1 + QC_TAX;
  const spend = {}, units = [];
  let chuaRo = 0, tong = 0;
  for (const c of camps || []) {
    const sets = (c.adsets || []).filter(a => +a.spent > 0);
    const list = sets.length ? sets.map(a => ({ a, spent: +a.spent }))
      : [{ a: null, spent: (c.daily || []).reduce((t, d) => t + (+d.spent || 0), 0) }];
    for (const { a, spent } of list) {
      if (!(spent > 0)) continue;
      const v = spent * TAX;
      tong += v;
      const { sp, src } = assign(c, a, a && sets.length > 1);
      if (sp) spend[sp] = (spend[sp] || 0) + v; else chuaRo += v;
      units.push({ camp: c.name, nhom: a ? a.name : '', nv: c.employee, chiTieu: Math.round(v), sp: sp || '', theo: src });
    }
  }
  return { spend, chuaRo, tong, units };
}

// Ô "Tìm theo sản phẩm" trang Ads (người dùng yêu cầu 4/12/2026): SP OMS của từng chiến dịch trong khoảng ngày.
// Mỗi nhóm đang chạy hoặc có chi tiêu (không có nhóm thì cả camp) ghép SP như productSpend, nhưng theo danh sách SP OMS.
// Trả { products: [tên SP], camps: { [campaign_id]: [tên SP] } }. Dữ liệu Ads lấy từ cache (trang đã nạp trước đó).
async function campProducts(since, until) {
  const [camps, orders, links, omsProds] = await Promise.all([
    cachedCampaigns(since, until) || getCampaigns(since, until),
    _callG(global.__omsAdsetProductsRange, since, until),
    _callG(global.__omsLinkProducts),
    _callG(global.__omsProductList),
  ]);
  const names = omsProds.map(p => p.ten_sp).filter(Boolean);
  const assign = productAssigner(names, orders, links, omsProds);
  const out = {};
  for (const c of camps || []) {
    const sets = (c.adsets || []).filter(a => a.on || +a.spent > 0);
    const units = sets.length ? sets : [null];
    const sps = new Set();
    for (const a of units) { const { sp } = assign(c, a, a && units.length > 1); if (sp) sps.add(sp); }
    if (sps.size) out[String(c.id)] = [...sps];
  }
  return { products: [...new Set(names)], camps: out };
}
global.__campProducts = campProducts;   // AI tự lái (ads-ai-tu-lai.js): so sánh AI với người theo SP
app.get('/api/ads/camp-products', async (req, res) => {
  try {
    const { since, until } = req.query;
    const isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    if (!isDay(since) || !isDay(until)) return res.status(400).json({ ok: false, error: 'Sai ngày' });
    res.json({ ok: true, ...(await campProducts(since, until)) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Xem camp / nhóm được gán cho SP nào (admin): /api/products/spend-map?since=&until=
app.get('/api/products/spend-map', async (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const today = new Date().toISOString().slice(0, 10);
  const since = req.query.since || today, until = req.query.until || since;
  try {
    const rp = await sandboxProductReport(since, until);
    const names = mapProductReport(rp.json, {}).map(r => r.product);
    const r = await productSpend(since, until, names);
    r.units.sort((x, y) => (!!x.sp - !!y.sp) || y.chiTieu - x.chiTieu);
    res.json({ ok: true, since, until, tong: Math.round(r.tong), chuaRo: Math.round(r.chuaRo), units: r.units });
  } catch (e) { res.json({ ok: false, message: e.message }); }
});

// Soi cấu trúc báo cáo sản phẩm (từ máy chủ). Mở:
//  /api/products/probe?since=2026-06-01&until=2026-06-17
// Trả về tên các lưới + tên cột + 1 dòng mẫu để chốt cột contact/đơn chốt.
app.get('/api/products/probe', async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const since = req.query.since || today, until = req.query.until || since;
  try {
    const rp = await sandboxProductReport(since, until);
    const d = (rp.json && rp.json.data) || {};
    const grids = {};
    for (const k of Object.keys(d)) {
      const v = d[k];
      if (Array.isArray(v)) grids[k] = { n: v.length, keys: v.length ? Object.keys(v[0]) : [], firstRow: v[0] || null };
      else if (v && typeof v === 'object') grids[k] = { obj: true, keys: Object.keys(v), value: v };
    }
    res.json({ httpStatus: rp.httpStatus, success: rp.json && (rp.json.success ?? rp.json.Success), message: rp.json && (rp.json.message || rp.json.Message), dataKeys: Object.keys(d), grids });
  } catch (e) { res.json({ error: e.message }); }
});

// Kiểm tra Google Sheet đọc được không. Mở /api/products/owners
app.get('/api/products/owners', async (req, res) => {
  const om = await loadOwnersOms().catch(() => null);
  if (om) return res.json({ ok: true, nguon: 'Danh sách sản phẩm OMS', soSanPham: Object.keys(om).length,
    sample: Object.values(om).slice(0, 8).map(x => ({ sanPham: x.productRaw, quanLy: x.manager })) });
  if (!SHEET_CSV_URL) return res.json({ ok: false, message: 'Chưa khai SHEET_CSV_URL trên máy chủ.' });
  try {
    const r = await fetch(SHEET_CSV_URL, { redirect: 'follow' });
    const text = await r.text();
    const rows = parseCSV(text).filter(rw => rw.some(c => String(c).trim() !== ''));
    const o = await loadOwners(true);
    const sample = Object.values(o).slice(0, 8).map(x => ({ sanPham: x.productRaw, quanLy: x.manager }));
    res.json({
      ok: Object.keys(o).length > 0,
      soSanPham: Object.keys(o).length,
      tieuDe: rows[0] || [],
      soCot: (rows[0] || []).length,
      sample,
    });
  } catch (e) { res.json({ ok: false, message: e.message }); }
});

// Báo cáo sản phẩm cho trang Sản phẩm
app.get('/api/products/report', async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const since = req.query.since || today;
  const until = req.query.until || since;
  try {
    const owners = await loadOwners(false);
    const rp = await sandboxProductReport(since, until);
    if (!(rp.json && (rp.json.success ?? rp.json.Success)))
      return res.json({ ok: false, since, until, httpStatus: rp.httpStatus, message: (rp.json && (rp.json.message || rp.json.Message)) || 'Lỗi gọi báo cáo sản phẩm. Kiểm tra SANDBOX_PRODUCT_REPORT_URL bằng /api/products/probe' });
    let rows = mapProductReport(rp.json, owners);
    const sbNames = rows.map(r => r.product);
    // Contact OMS theo SP (CPA tính trên số này; đọc được OMS mới có)
    let oms = null, omsErr = '';
    try { oms = await omsContacts(since, until, sbNames); } catch (e) { omsErr = e.message; }
    if (oms) {
      // contact / chốt / số SP = Sandbox + đơn OMS chi nhánh được tick; contactSb, contactOms để hiện tách
      const cong = (r, o) => { r.contactSb = +r.contact || 0; r.contactOms = o ? o.contact : 0;
        if (o) { r.contact = (+r.contact || 0) + o.contact; r.chot = (+r.chot || 0) + o.chot; r.soSP = (+r.soSP || 0) + o.soSP; } };
      for (const r of rows) cong(r, oms.by[r.product]);
      for (const [name, o] of Object.entries(oms.extra)) {
        const own = owners[normProd(name)];
        const r = { product: name, manager: own ? own.manager : '', contact: 0, chot: 0, soSP: 0, chiOms: true };
        cong(r, o); rows.push(r);
      }
    }
    // Chi tiêu QC theo SP (cho cột CPA). Meta chậm / lỗi thì vẫn trả số contact, kèm cảnh báo.
    let qc = null, qcErr = '';
    try {
      qc = await Promise.race([productSpend(since, until, rows.map(r => r.product)),
        new Promise((_, rej) => setTimeout(() => rej(new Error('Meta đang tải chậm, mở lại sau ít phút')), 25000))]);
      for (const r of rows) r.chiTieu = Math.round(qc.spend[r.product] || 0);
    } catch (e) { qcErr = e.message; }
    let managers = [...new Set(Object.values(owners).map(o => o.manager))].sort();
    // Quyền "product": chỉ thấy sản phẩm do chính mình quản lý
    const me = req.session.user || {};
    if (me.role === 'product') {
      const mine = normProd(me.manager || '');
      rows = rows.filter(r => normProd(r.manager) === mine && mine);
      managers = me.manager ? [me.manager] : [];
    }
    res.json({ ok: true, ver: 'prod-2026-06-15-v2', since, until, rows, managers, me: { role: me.role, manager: me.manager || '' }, ownersCount: Object.keys(owners).length,
      oms: !!oms, omsCn: oms ? oms.cn : [], omsErr, qc: qc && me.role !== 'product' ? { tong: Math.round(qc.tong), chuaRo: Math.round(qc.chuaRo) } : null, qcErr, lastUpdated: new Date().toISOString() });
  } catch (e) { res.json({ ok: false, since, until, message: e.message }); }
});

/* ===================== TÍNH LƯƠNG PHÁT TRIỂN SẢN PHẨM =====================
   Hoa hồng theo người Quản Lý SP (cột C Google Sheet):
   - SP mới (đăng <= 2 tháng tính đến cuối tháng lương): 1.0% × (Doanh thu − Giá vốn)
   - SP cũ  (đăng >  2 tháng):                          0.7% × (Doanh thu − Giá vốn)
   - SP không có Ngày Đăng: KHÔNG tính lương
   Doanh thu = doanhSo từ Sandbox (theo SP)
   Giá vốn   = soLuongSanPham (ship thành công) × giá nhập (cột D Sheet)
   ========================================================================== */
const HH_SP_MOI = Number(process.env.HH_SP_MOI || 0.01);   // 1%
const HH_SP_CU  = Number(process.env.HH_SP_CU  || 0.007);  // 0.7%

// BHXH mặc định cho nhân viên phát triển SP (theo tên Quản Lý trong Sheet)
const PTSP_BHXH = {
  'Đào Trung Kiên':    630000,
  'Nguyễn Huyền Trang': 577500,
};

// Dữ liệu nhập tay cho lương PTSP (thưởng/phạt) — lưu theo tháng, trong DATA_DIR
const PTSP_MANUAL_FILE = path.join(DATA_DIR, 'salary-product-manual.json');

// ── Tài khoản ngân hàng nhân viên ──
const BANK_ACCOUNTS_FILE = path.join(DATA_DIR, 'bank-accounts.json');let BANK_ACCOUNTS = {};
try { BANK_ACCOUNTS = JSON.parse(fs.readFileSync(BANK_ACCOUNTS_FILE, 'utf8')) || {}; } catch { BANK_ACCOUNTS = {}; }
function saveBankAccounts() {
  try { fs.writeFileSync(BANK_ACCOUNTS_FILE, JSON.stringify(BANK_ACCOUNTS)); } catch (e) { console.error('[SAVE] bank-accounts lỗi:', e.message); }
}
app.get('/api/bank-accounts', (req, res) => {
  if (!req.session.user || req.session.user.role !== 'admin') return res.status(403).json({ ok: false });
  res.json(BANK_ACCOUNTS);
});
app.post('/api/bank-accounts', (req, res) => {
  if (!req.session.user || req.session.user.role !== 'admin') return res.status(403).json({ ok: false });
  const { name, bankBin, bankName, accountNo } = req.body || {};
  if (!name) return res.json({ ok: false, message: 'Thiếu tên' });
  const k = normProd(name);
  if (!bankBin && !accountNo) { delete BANK_ACCOUNTS[k]; }
  else { BANK_ACCOUNTS[k] = { name, bankBin: bankBin || '', bankName: bankName || '', accountNo: accountNo || '' }; }
  saveBankAccounts();
  res.json({ ok: true });
});

/* ── SẢN PHẨM THỦ CÔNG (PTSP) ──
   Những SP không có trên Sandbox (VD: chỉ bán Pushsale) nhưng vẫn cần tính lương.
   Lưu theo tháng: PTSP_CUSTOM[month] = [{ product, manager, ngayDang }]
   DT/GV/Ship của SP này lấy hoàn toàn từ prodChannels (nhập tay).                     */
const PTSP_CUSTOM_FILE = path.join(DATA_DIR, 'salary-product-custom.json');
let PTSP_CUSTOM = {};
try { PTSP_CUSTOM = JSON.parse(fs.readFileSync(PTSP_CUSTOM_FILE, 'utf8')) || {}; } catch { PTSP_CUSTOM = {}; }
function savePtspCustom() {
  try { fs.writeFileSync(PTSP_CUSTOM_FILE, JSON.stringify(PTSP_CUSTOM)); }
  catch (e) { console.error('[SAVE] salary-product-custom lỗi:', e.message); }
}

app.get('/api/salary-product/custom', (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const month = req.query.month || '';
  res.json({ ok: true, month, list: PTSP_CUSTOM[month] || [] });
});

app.post('/api/salary-product/custom', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const { month, action, product, manager, ngayDang } = req.body || {};
  if (!month) return res.json({ ok: false, message: 'Thiếu tháng' });
  if (!PTSP_CUSTOM[month]) PTSP_CUSTOM[month] = [];
  const list = PTSP_CUSTOM[month];
  const pName = String(product || '').trim();
  const mName = String(manager || '').trim();
  if (!pName || !mName) return res.json({ ok: false, message: 'Thiếu tên SP hoặc người quản lý' });
  const idx = list.findIndex(x => normProd(x.product) === normProd(pName) && normProd(x.manager) === normProd(mName));

  if (action === 'delete') {
    if (idx >= 0) list.splice(idx, 1);
    // Xoá luôn DT/GV/ship nhập tay của SP này
    const mk = normProd(mName), pk = normProd(pName);
    if (PTSP_MANUAL[month] && PTSP_MANUAL[month][mk] && PTSP_MANUAL[month][mk].prodChannels)
      delete PTSP_MANUAL[month][mk].prodChannels[pk];
    savePtspCustom(); savePtspManual();
    return res.json({ ok: true, deleted: true });
  }

  const rec = { product: pName, manager: mName, ngayDang: ngayDang || null };
  if (idx >= 0) list[idx] = rec; else list.push(rec);
  savePtspCustom();
  res.json({ ok: true, list });
});

let PTSP_MANUAL = {};
try {
  PTSP_MANUAL = JSON.parse(fs.readFileSync(PTSP_MANUAL_FILE, 'utf8'));
  if (!Object.keys(PTSP_MANUAL).length) {
    try {
      const bak = JSON.parse(fs.readFileSync(PTSP_MANUAL_FILE + '.bak', 'utf8'));
      if (Object.keys(bak).length) { PTSP_MANUAL = bak; fs.writeFileSync(PTSP_MANUAL_FILE, JSON.stringify(bak)); console.log('[RESTORE] salary-product-manual: khôi phục từ .bak'); }
    } catch {}
  }
} catch {
  try {
    const bak = JSON.parse(fs.readFileSync(PTSP_MANUAL_FILE + '.bak', 'utf8'));
    if (Object.keys(bak).length) { PTSP_MANUAL = bak; console.log('[RESTORE] salary-product-manual: dùng .bak'); }
  } catch { PTSP_MANUAL = {}; }
}
function savePtspManual() {
  try {
    // ── MERGE: đọc file đĩa, gộp RAM vào, rồi mới ghi ──
    let disk = {};
    try { disk = JSON.parse(fs.readFileSync(PTSP_MANUAL_FILE, 'utf8')) || {}; } catch {}

    for (const [month, emps] of Object.entries(PTSP_MANUAL)) {
      if (!disk[month]) disk[month] = {};
      for (const [key, val] of Object.entries(emps || {})) {
        disk[month][key] = val;
      }
    }

    const diskSize = JSON.stringify(disk).length;
    let bakSize = 0;
    try { bakSize = fs.statSync(PTSP_MANUAL_FILE + '.bak').size; } catch {}
    if (diskSize >= bakSize) {
      try { fs.writeFileSync(PTSP_MANUAL_FILE + '.bak', JSON.stringify(disk)); } catch {}
    }

    fs.writeFileSync(PTSP_MANUAL_FILE, JSON.stringify(disk));
    PTSP_MANUAL = disk;
  } catch (e) { console.error('[SAVE] salary-product-manual lỗi:', e.message); }
}

// API lấy/lưu dữ liệu tay cho lương PTSP
// Bỏ dấu tiếng Việt (để gộp key cũ "dao trung kien" với key mới "đào trung kiên")
function stripVN(s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim().replace(/\s+/g, ' ');
}
app.get('/api/salary-product/manual', (req, res) => {
  const month = req.query.month || '';
  const raw = PTSP_MANUAL[month] || {};
  const data = {};
  // GỘP dữ liệu theo tên bỏ dấu — gom cả key cũ (không dấu) và mới (có dấu)
  const byStrip = {};
  for (const [k, v] of Object.entries(raw)) {
    const sk = stripVN(k);
    if (!byStrip[sk]) byStrip[sk] = {};
    // Gộp: ưu tiên giá trị khác 0 / có dữ liệu
    const merged = byStrip[sk];
    for (const [field, val] of Object.entries(v)) {
      if (field === 'channels') {
        merged.channels = merged.channels || {};
        for (const [ch, cv] of Object.entries(val || {})) {
          merged.channels[ch] = { ...(merged.channels[ch] || {}), ...cv };
        }
      } else if (field === 'prodChannels') {
        merged.prodChannels = merged.prodChannels || {};
        for (const [pk, pv] of Object.entries(val || {})) {
          merged.prodChannels[pk] = merged.prodChannels[pk] || {};
          for (const [ch, cv] of Object.entries(pv || {}))
            merged.prodChannels[pk][ch] = { ...(merged.prodChannels[pk][ch] || {}), ...cv };
        }
      } else if (val != null && (merged[field] == null || merged[field] === 0)) {
        merged[field] = val;
      }
    }
  }
  // Đưa dữ liệu đã gộp vào key CHUẨN (normProd = có dấu) theo tên trong PTSP_BHXH
  for (const name of Object.keys(PTSP_BHXH)) {
    const sk = stripVN(name);
    const k = normProd(name);
    if (byStrip[sk]) { data[k] = { ...byStrip[sk], name }; delete byStrip[sk]; }
  }
  // Các key còn lại (người không có trong PTSP_BHXH) giữ nguyên theo normProd
  for (const [sk, v] of Object.entries(byStrip)) {
    data[v.name ? normProd(v.name) : sk] = v;
  }
  // Điền BHXH mặc định
  for (const [name, bhxh] of Object.entries(PTSP_BHXH)) {
    const k = normProd(name);
    if (!data[k]) data[k] = { name, thuongSP: 0, thuongThang: 0, phat: 0, bhxh };
    else if (!data[k].bhxh) data[k].bhxh = bhxh;
  }
  res.json({ month, data });
});

app.post('/api/salary-product/manual', express.json(), (req, res) => {
  const { month, key, field, value, channel, metric } = req.body || {};
  if (!month || !key) return res.json({ ok: false, message: 'Thiếu tham số' });
  if (!PTSP_MANUAL[month]) PTSP_MANUAL[month] = {};
  // DỌN KEY TRÙNG: nếu tồn tại key cũ không dấu khác key hiện tại nhưng cùng tên bỏ dấu,
  // gộp dữ liệu cũ vào key chuẩn rồi xoá key cũ (tránh phân mảnh dữ liệu)
  const stripKey = s => String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').toLowerCase().trim().replace(/\s+/g,' ');
  const targetStrip = stripKey(key);
  for (const ek of Object.keys(PTSP_MANUAL[month])) {
    if (ek !== key && stripKey(ek) === targetStrip) {
      const oldRec = PTSP_MANUAL[month][ek];
      if (!PTSP_MANUAL[month][key]) PTSP_MANUAL[month][key] = {};
      // Gộp field cũ vào key mới (không ghi đè field mới đã có giá trị)
      for (const [f, vv] of Object.entries(oldRec)) {
        if (f === 'channels') {
          PTSP_MANUAL[month][key].channels = PTSP_MANUAL[month][key].channels || {};
          for (const [ch, cv] of Object.entries(vv || {}))
            PTSP_MANUAL[month][key].channels[ch] = { ...(PTSP_MANUAL[month][key].channels[ch]||{}), ...cv };
        } else if (f === 'prodChannels') {
          PTSP_MANUAL[month][key].prodChannels = PTSP_MANUAL[month][key].prodChannels || {};
          for (const [pk, pv] of Object.entries(vv || {})) {
            PTSP_MANUAL[month][key].prodChannels[pk] = PTSP_MANUAL[month][key].prodChannels[pk] || {};
            for (const [ch, cv] of Object.entries(pv || {}))
              PTSP_MANUAL[month][key].prodChannels[pk][ch] = { ...(PTSP_MANUAL[month][key].prodChannels[pk][ch] || {}), ...cv };
          }
        } else if (PTSP_MANUAL[month][key][f] == null || PTSP_MANUAL[month][key][f] === 0) {
          PTSP_MANUAL[month][key][f] = vv;
        }
      }
      delete PTSP_MANUAL[month][ek];
    }
  }
  if (!PTSP_MANUAL[month][key]) PTSP_MANUAL[month][key] = {};
  const num = parseInt(String(value == null ? '' : value).replace(/[^\d]/g, ''), 10) || 0;
  const { product: prodName } = req.body || {};
  if (prodName && channel && metric) {
    // Lưu DT/GV/Ship theo sản phẩm + kênh: prodChannels["tên sp"]["thailan"] = { dt, gv, ship }
    const ch = ptspChan(channel);   // 'shopee' → 'tmdt'
    if (!PTSP_MANUAL[month][key].prodChannels) PTSP_MANUAL[month][key].prodChannels = {};
    const pk = normProd(prodName);
    if (!PTSP_MANUAL[month][key].prodChannels[pk]) PTSP_MANUAL[month][key].prodChannels[pk] = {};
    if (!PTSP_MANUAL[month][key].prodChannels[pk][ch]) PTSP_MANUAL[month][key].prodChannels[pk][ch] = {};
    PTSP_MANUAL[month][key].prodChannels[pk][ch][metric] = num;
    // Xoá entry nếu dt, gv, ship đều = 0
    const entry = PTSP_MANUAL[month][key].prodChannels[pk][ch];
    if (!(+entry.dt || 0) && !(+entry.gv || 0) && !(+entry.ship || 0)) {
      delete PTSP_MANUAL[month][key].prodChannels[pk][ch];
      if (!Object.keys(PTSP_MANUAL[month][key].prodChannels[pk]).length)
        delete PTSP_MANUAL[month][key].prodChannels[pk];
    }
  } else if (channel && metric) {
    // Lưu kênh nhập tay tổng (giữ tương thích): channels.thailan.dt / channels.thailan.gv ...
    if (!PTSP_MANUAL[month][key].channels) PTSP_MANUAL[month][key].channels = {};
    if (!PTSP_MANUAL[month][key].channels[channel]) PTSP_MANUAL[month][key].channels[channel] = {};
    PTSP_MANUAL[month][key].channels[channel][metric] = num;
  } else if (field) {
    PTSP_MANUAL[month][key][field] = num;
  } else {
    return res.json({ ok: false, message: 'Thiếu field hoặc channel/metric' });
  }
  savePtspManual();
  res.json({ ok: true });
});

// Các kênh nhập tay cho PTSP và tỷ lệ hoa hồng cố định 0.7%
// Kênh doanh thu nhập tay. 'shopee' cũ được đổi tên thành 'tmdt' (giữ tương thích dữ liệu cũ).
const PTSP_CHANNELS = ['thailan', 'pushsale', 'tmdt', 'dt85'];
// Map kênh cũ → mới (dữ liệu đã lưu trước đây dùng key 'shopee')
const PTSP_CHANNEL_ALIAS = { shopee: 'tmdt' };
const ptspChan = c => PTSP_CHANNEL_ALIAS[c] || c;
const HH_KENH_KHAC = Number(process.env.HH_KENH_KHAC || 0.007);  // 0.7%
const PHI_SHIP_DON_PTSP = Number(process.env.PHI_SHIP_DON || 30000);  // phí ship mỗi đơn

/* Dựng báo cáo lương PTSP — tách thành hàm để trang "Kết quả kinh doanh" dùng lại */
async function buildPtspReport(since, until, me) {
  me = me || { role: 'admin' };
  {
    const owners = await loadOwners(false);

    const statusParam = process.env.SALARY_STATUS_PARAM || 'giaoHangTrangThaiMa';
    const giaoVal = process.env.SALARY_VAL_GIAO || '31';
    const ttVal = process.env.SALARY_VAL_TT || '32';
    const castVal = v => (v !== '' && !isNaN(+v)) ? +v : v;

    const [rpGiao, rpTT] = await Promise.all([
      sandboxProductReport(since, until, { [statusParam]: castVal(giaoVal) }),
      sandboxProductReport(since, until, { [statusParam]: castVal(ttVal) })
    ]);

    if (!(rpGiao.json && (rpGiao.json.success ?? rpGiao.json.Success)) ||
        !(rpTT.json && (rpTT.json.success ?? rpTT.json.Success))) {
      return { ok: false, since, until, message: 'Lỗi gọi báo cáo sản phẩm Sandbox' };
    }

    const pick = (o, keys) => { for (const k of keys) if (o[k] != null) return o[k]; return null; };

    const mergedMap = {};
    const processArr = (arr) => {
      for (const o of arr) {
        const name = String(pick(o, ['tenSanPham', 'tenSp', 'sanPham', 'name']) || '').trim();
        if (!name) continue;
        const doanhThu = +pick(o, ['doanhSo', 'doanhThu', 'tongDoanhSo']) || 0;
        const soLuongSP = +pick(o, ['soLuongSanPham', 'soLuongSP', 'soLuong']) || 0;
        const soDon = +pick(o, ['soLuongChotDon', 'soLuongChotDonThucTe', 'soDonChot', 'soDonHang', 'soDon']) || 0;

        const key = normProd(name);
        if (!mergedMap[key]) {
          mergedMap[key] = { name, doanhThu: 0, soLuongSP: 0, soDon: 0 };
        }
        mergedMap[key].doanhThu += doanhThu;
        mergedMap[key].soLuongSP += soLuongSP;
        mergedMap[key].soDon += soDon;
      }
    };

    const dGiao = (rpGiao.json && rpGiao.json.data) || {};
    processArr(Array.isArray(dGiao.productGridTable) ? dGiao.productGridTable : []);

    const dTT = (rpTT.json && rpTT.json.data) || {};
    processArr(Array.isArray(dTT.productGridTable) ? dTT.productGridTable : []);

    // Đơn OMS Ship thành công của HKD không đẩy về Sandbox (tick ở trang Marketing) → cộng theo SP
    const omsS = await omsShipped(since, until, owners, Object.values(mergedMap).map(o => o.name));
    for (const o of omsS.rows) {
      if (!o.sp) continue;
      const key = normProd(o.sp);
      if (!mergedMap[key]) mergedMap[key] = { name: o.sp, doanhThu: 0, soLuongSP: 0, soDon: 0 };
      const m = mergedMap[key];
      m.doanhThu += o.doanhThu; m.soLuongSP += o.soSP; m.soDon += o.soDon;
      m.omsDoanhThu = (m.omsDoanhThu || 0) + o.doanhThu;
    }

    const mergedArr = Object.values(mergedMap);

    // Mốc phân loại mới/cũ: cuối tháng của "until"
    const endOfMonth = new Date(until.slice(0, 7) + '-01');
    endOfMonth.setMonth(endOfMonth.getMonth() + 1);
    endOfMonth.setDate(0); // ngày cuối tháng
    // 2 tháng trước cuối tháng → mốc; đăng SAU mốc = mới, TRƯỚC = cũ
    const twoMonthsAgo = new Date(endOfMonth);
    twoMonthsAgo.setMonth(twoMonthsAgo.getMonth() - 2);

    const products = mergedArr.map(o => {
      const name = o.name;
      const doanhThu = o.doanhThu;
      const soLuongSP = o.soLuongSP;
      const soDon = o.soDon;
      const own = owners[normProd(name)];
      const manager = own ? own.manager : '';
      const giaNhap = giaNhapTen(owners, name);
      const ngayDang = own ? own.ngayDang : null;
      const giaVon = soLuongSP * giaNhap;
      const phiShip = soDon * PHI_SHIP_DON_PTSP;  // phí ship = số đơn × 30.000
      const loiNhuan = doanhThu - giaVon - phiShip;

      // Phân loại mới/cũ theo ngày đăng
      let loai = 'khong-tinh'; // mặc định: không có ngày đăng → không tính
      let tyLe = 0;
      if (ngayDang) {
        const dt = new Date(ngayDang);
        // đăng <= 2 tháng (sau hoặc bằng mốc twoMonthsAgo) = mới
        loai = (dt >= twoMonthsAgo) ? 'moi' : 'cu';
        tyLe = (loai === 'moi') ? HH_SP_MOI : HH_SP_CU;
      }
      const hoaHong = Math.round(loiNhuan * tyLe);

      return { product: name, manager, doanhThu, autoDoanhThu: doanhThu, soLuongSP, soDon, giaNhap, giaVon, autoGiaVon: giaVon, phiShip, autoPhiShip: phiShip, loiNhuan, ngayDang, loai, tyLe, hoaHong, chDT: {}, chGV: {}, chSHIP: {}, ...(o.omsDoanhThu ? { omsDoanhThu: o.omsDoanhThu } : {}) };
    }).filter(p => p.product);

    // ── Thêm SẢN PHẨM THỦ CÔNG (không có trên Sandbox) ──
    const monthKeyPC = (since || '').slice(0, 7);
    const customList = PTSP_CUSTOM[monthKeyPC] || [];
    for (const cp of customList) {
      const pkC = normProd(cp.product);
      // Bỏ qua nếu Sandbox đã có SP này rồi (tránh trùng)
      if (products.some(p => normProd(p.product) === pkC)) continue;
      const own = owners[pkC];
      // Ưu tiên thông tin từ Google Sheet nếu có, không thì dùng dữ liệu nhập tay
      const manager = (own && own.manager) || cp.manager || '';
      const ngayDang = cp.ngayDang || (own ? own.ngayDang : null);
      // SP thêm thủ công MẶC ĐỊNH là SP MỚI (1%).
      // Chỉ tính là SP cũ khi có ngày đăng và ngày đó đã quá 2 tháng.
      let loai = 'moi', tyLe = HH_SP_MOI;
      if (ngayDang) {
        const dt = new Date(ngayDang);
        loai = (dt >= twoMonthsAgo) ? 'moi' : 'cu';
        tyLe = (loai === 'moi') ? HH_SP_MOI : HH_SP_CU;
      }
      products.push({
        product: cp.product, manager,
        doanhThu: 0, autoDoanhThu: 0, soLuongSP: 0, soDon: 0,
        giaNhap: own ? (own.giaNhap || 0) : 0,
        giaVon: 0, autoGiaVon: 0, phiShip: 0, autoPhiShip: 0,
        loiNhuan: 0, ngayDang, loai, tyLe, hoaHong: 0,
        chDT: {}, chGV: {}, chSHIP: {}, isCustom: true,
      });
    }

    // Gộp DT/GV/Ship nhập tay theo sản phẩm+kênh vào từng product
    const manualMonthPC = PTSP_MANUAL[monthKeyPC] || {};
    for (const p of products) {
      const mgrKey = normProd(p.manager);
      const rec = manualMonthPC[mgrKey] || {};
      const pc = rec.prodChannels || {};
      const pk = normProd(p.product);
      const prodCh = pc[pk];
      if (prodCh) {
        let addDT = 0, addGV = 0, addSHIP = 0;
        for (const [cidRaw, cv] of Object.entries(prodCh)) {
          const cid = ptspChan(cidRaw);   // 'shopee' (cũ) → 'tmdt'
          const cdt = +((cv || {}).dt) || 0;
          const cgv = +((cv || {}).gv) || 0;
          const cship = +((cv || {}).ship) || 0;
          addDT += cdt; addGV += cgv; addSHIP += cship;
          p.chDT[cid] = (p.chDT[cid] || 0) + cdt;
          p.chGV[cid] = (p.chGV[cid] || 0) + cgv;
          p.chSHIP[cid] = (p.chSHIP[cid] || 0) + cship;
        }
        p.doanhThu += addDT;
        p.giaVon += addGV;
        p.phiShip += addSHIP;
        p.loiNhuan = p.doanhThu - p.giaVon - p.phiShip;
        p.hoaHong = Math.round(p.loiNhuan * p.tyLe);
      }
    }

    // Quyền: tài khoản "product" chỉ thấy SP của mình
    // 'me' là tham số của hàm — dùng để lọc quyền xem
    let visible = products;
    if (me.role === 'product') {
      const mine = normProd(me.manager || '');
      visible = products.filter(p => normProd(p.manager) === mine && mine);
    }

    // Tổng hợp hoa hồng theo người Quản Lý
    const byManager = {};
    for (const p of visible) {
      const mgr = p.manager || '(chưa gán)';
      if (!byManager[mgr]) byManager[mgr] = { manager: mgr, soSP: 0, soSPmoi: 0, soSPcu: 0, soDon: 0, soLuongSP: 0, doanhThu: 0, giaVon: 0, phiShip: 0, loiNhuan: 0, hoaHong: 0 };
      const m = byManager[mgr];
      m.soSP++;
      if (p.loai === 'moi') m.soSPmoi++;
      else if (p.loai === 'cu') m.soSPcu++;
      m.soDon += p.soDon;
      m.soLuongSP += p.soLuongSP;
      m.doanhThu += p.doanhThu;
      m.giaVon += p.giaVon;
      m.phiShip += p.phiShip;
      m.loiNhuan += p.loiNhuan;
      m.hoaHong += p.hoaHong;
    }

    // Gắn BHXH mặc định + tính HH kênh khác (Thái Lan, Pushsale, Shopee × 0.7%)
    const monthKey = (since || '').slice(0, 7);
    const manualMonth = PTSP_MANUAL[monthKey] || {};
    for (const m of Object.values(byManager)) {
      m.bhxh = PTSP_BHXH[m.manager] || 0;
      // Lấy channels nhập tay của người này
      const rec = manualMonth[normProd(m.manager)] || {};
      const ch = rec.channels || {};
      let dtKhac = 0, gvKhac = 0, shipKhac = 0;
      m.channels = {};
      for (const cid of PTSP_CHANNELS) {
        const dt = Number((ch[cid] || {}).dt) || 0;
        const gv = Number((ch[cid] || {}).gv) || 0;
        const ship = Number((ch[cid] || {}).ship) || 0;
        m.channels[cid] = { dt, gv, ship };
        dtKhac += dt; gvKhac += gv; shipKhac += ship;
      }
      m.dtKhac = dtKhac;
      m.gvKhac = gvKhac;
      m.shipKhac = shipKhac;
      // Hoa hồng kênh khác = (DT - GV - Phí ship) × 0.7%
      m.hoaHongKhac = Math.round((dtKhac - gvKhac - shipKhac) * HH_KENH_KHAC);
      // Tổng hoa hồng = HH Sandbox (đã có) + HH kênh khác
      m.hoaHongSandbox = m.hoaHong;
      m.hoaHong = m.hoaHong + m.hoaHongKhac;
      // Cộng doanh thu/giá vốn/phí ship kênh khác vào tổng hiển thị
      m.doanhThuTong = m.doanhThu + dtKhac;
      m.giaVonTong = m.giaVon + gvKhac;
      m.phiShipTong = (m.phiShip || 0) + shipKhac;
    }
    const managers = Object.values(byManager).sort((a, b) => b.hoaHong - a.hoaHong);
    const total = managers.reduce((s, m) => ({
      soSP: s.soSP + m.soSP, soDon: s.soDon + m.soDon, soLuongSP: s.soLuongSP + m.soLuongSP,
      doanhThu: s.doanhThu + m.doanhThu, giaVon: s.giaVon + m.giaVon, phiShip: s.phiShip + m.phiShip,
      loiNhuan: s.loiNhuan + m.loiNhuan, hoaHong: s.hoaHong + m.hoaHong,
    }), { soSP: 0, soDon: 0, soLuongSP: 0, doanhThu: 0, giaVon: 0, phiShip: 0, loiNhuan: 0, hoaHong: 0 });

    // Cập nhật total gồm cả kênh khác
    total.dtKhac = managers.reduce((s, m) => s + (m.dtKhac || 0), 0);
    total.gvKhac = managers.reduce((s, m) => s + (m.gvKhac || 0), 0);
    total.shipKhac = managers.reduce((s, m) => s + (m.shipKhac || 0), 0);
    total.hoaHongKhac = managers.reduce((s, m) => s + (m.hoaHongKhac || 0), 0);
    total.doanhThu += total.dtKhac;
    total.giaVon += total.gvKhac;
    total.phiShip = (total.phiShip || 0) + total.shipKhac;

    return {
      ok: true, since, until,
      tyLeMoi: HH_SP_MOI, tyLeCu: HH_SP_CU, tyLeKhac: HH_KENH_KHAC,
      channels: PTSP_CHANNELS,
      mocPhanLoai: twoMonthsAgo.toISOString().slice(0, 10),
      managers, products: visible, total,
      ownersCount: Object.keys(owners).length,
      oms: { cn: omsS.cn, doanhThu: omsS.rows.reduce((t, o) => t + o.doanhThu, 0), soDon: omsS.rows.reduce((t, o) => t + o.soDon, 0), loi: omsS.loi || '' },
      me: { role: me.role, manager: me.manager || '' },
      lastUpdated: new Date().toISOString(),
    };
  }
}

app.get('/api/salary-product/report', async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const since = req.query.since || today;
  const until = req.query.until || since;
  if (req.query.boGhim !== '1') { const g = salGhimRep('ptsp', since, until); if (g) return res.json(g); }
  try {
    res.json(await buildPtspReport(since, until, req.session.user || {}));
  } catch (e) {
    const msg = e.name === 'AbortError' ? 'API Sandbox không phản hồi (timeout 30s). Vui lòng thử lại.' : e.message;
    res.json({ ok: false, since, until, message: msg });
  }
});

/* ===================== TÍNH LƯƠNG MARKETING =====================
   Lương = (Doanh thu − Chi phí QC − Giá vốn − Phí ship) × 2%
   - Doanh thu = doanh số (Đã giao hàng) + doanh số (Đã thanh toán)
   - Chi phí QC = chi tiêu Meta theo từng nhân viên
   - Giá vốn   = Σ(số lượng SP × giá nhập — cột D Google Sheet)
   - Phí ship  = (số đơn đã giao + đã thanh toán) × 30.000
   Tham số trạng thái của báo cáo tìm bằng /api/salary/probe, rồi khai:
     SALARY_STATUS_PARAM (mặc định loaiDoanhSo), SALARY_VAL_GIAO, SALARY_VAL_TT
   ================================================================ */
const LUONG_TY_LE = Number(process.env.LUONG_TY_LE || 0.02);
const PHI_SHIP_DON = Number(process.env.PHI_SHIP_DON || 30000);
const QC_TAX = Number(process.env.QC_TAX || 0.11);   // 11% thuế VAT cộng vào chi phí quảng cáo
// Chỉ hiện nhân viên trong danh sách EMPLOYEES + "Admin"; tên khác (vd khách lẻ) bị ẩn.
// Tính lại mỗi lần (danh sách sửa được ở menu Nhân viên, không cần khởi động lại máy chủ).
const salaryAllow = () => new Set([...EMPLOYEES.map(e => normProd(e.full)), normProd('Admin')]);
// Nhân viên đã xoá ở menu Nhân viên (xoá mềm: active = false)
const laNhanVienNghi = name => EMPLOYEES.some(e => normProd(e.full) === normProd(name) && e.active === false);
// Menu Công Việc (oms-cong-viec.js) bỏ NV đã nghỉ khỏi danh sách người (trừ khi còn NV đang làm cùng tên)
global.__nvDaNghi = name => { try { refreshEmployees(); } catch (e) {} return laNhanVienNghi(name) && !EMPLOYEES.some(e => e.active !== false && normProd(e.full) === normProd(name)); };
const SALARY_STATUS_PARAM = process.env.SALARY_STATUS_PARAM || 'giaoHangTrangThaiMa';
const SALARY_VAL_GIAO = process.env.SALARY_VAL_GIAO || '31';  // 31 = Đã giao hàng
const SALARY_VAL_TT = process.env.SALARY_VAL_TT || '32';      // 32 = Đã thanh toán
// loaiDoanhSo của Sandbox (mã JS trang 15/12/2026): 1 tổng, 2 xác nhận, 3 tạm tính, 5 huỷ vận đơn, 6 đang hoàn, 7 đã hoàn,
// 8 đang chuyển, 9 giao thành công, 10 thực tế, 11 chờ đối soát, 12 giao 1 phần. Bảng lương dùng 9 ('' = tắt).
const SALARY_LOAI_DS = process.env.SALARY_LOAI_DS === '' ? null : +(process.env.SALARY_LOAI_DS || 9);
const castVal = v => (v !== '' && !isNaN(+v)) ? +v : v;

// Báo cáo lead theo nhân sự + tham số lọc thêm (vd trạng thái giao/thanh toán)
async function sandboxReportEx(since, until, extra) {
  const tuNgay = `${since}T00:00:00.000+07:00`, denNgay = `${until}T23:59:59.998+07:00`;
  const payload = {
    pageInfo: { page: 1, pageSize: 1000 }, sorts: [],
    kieuXem: 4, loaiNhanVien: 1, isChietKhau: true, isVat: true,
    date: [tuNgay, denNgay], tuNgay, denNgay,
    idChiNhanh: SANDBOX_CHINHANH, kieuNgay: 'NgayTao',
    typeViewDetail: null, idPhongBanSale: null, idNhomNhanVienSale: null, idUserSale: null,
    idPhongBanMkts: null, idNhomNhanVienMkts: null, idUserMkts: null, ...(extra || {}),
  };
  const call = () => fetchWithTimeout(SANDBOX_REPORT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*', 'Origin': SANDBOX_ORIGIN, 'Referer': SANDBOX_ORIGIN + '/', 'Cookie': sandboxCookie }, body: JSON.stringify(payload) });
  if (!sandboxCookie) await sandboxLogin();
  let r = await call();
  if (r.status === 401 || r.status === 403) { await sandboxLogin(); r = await call(); }
  return r.json().catch(() => ({ success: false }));
}
function reportRowsEx(j) {
  const d = (j && j.data) || {};
  return (d.reportLeadByNhanSuMktDtos || []).map(r => ({
    name: (r.ten || '').trim(), id: r.marketingUserId,
    doanhthu: +r.doanhSo || 0,
    soDon: +(r.soDonHang ?? r.soDonChot ?? 0) || 0,
    soSP: +r.soLuongSanPham || 0,
  }));
}

// Số lượng từng SP theo 1 nhân viên marketing (có thể kèm lọc trạng thái) — để tính giá vốn
async function productQtyByUser(since, until, marketingUserId, extra) {
  const tuNgay = `${since}T00:00:00+07:00`, denNgay = `${until}T23:59:59+07:00`;
  const payload = { strIdNguonDuLieu: null, kieuNgay: 'NgayTao', tuNgay, denNgay, idNhomSanPham: null, idSanPhamCha: null, idSanPham: null, unitCode: null, tiTrongChiaTinhTheo: 0, isChietKhau: true, isVat: true, idChiNhanh: SANDBOX_CHINHANH, typeViewDetail: null, idPhongBanSale: null, idNhomNhanVienSale: null, idUserSale: null, idPhongBanMkts: null, idNhomNhanVienMkts: null, idUserMkts: marketingUserId ? [marketingUserId] : null, date: [tuNgay, denNgay], khoId: null, pageInfo: { page: 1, pageSize: 1000 }, sorts: [], ...(extra || {}) };
  const call = () => fetchWithTimeout(SANDBOX_PRODUCT_REPORT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*', 'Origin': SANDBOX_ORIGIN, 'Referer': SANDBOX_ORIGIN + '/', 'Cookie': sandboxCookie }, body: JSON.stringify(payload) });
  let r = await call();
  if (r.status === 401 || r.status === 403) { await sandboxLogin(); r = await call(); }
  const j = await r.json().catch(() => ({}));
  // Báo cáo SP từ chối cờ "Không giới hạn ngày chốt" → gọi lại không cờ (giữ kiểu ngày)
  if (payload.khongGioiHanNgayChot !== undefined && !(j && (j.success ?? j.Success))) {
    const { khongGioiHanNgayChot, ...rest } = extra || {};
    return productQtyByUser(since, until, marketingUserId, rest);
  }
  // Báo cáo SP không nhận loaiDoanhSo → cộng 2 trạng thái giao hàng (Đã giao + Đã thanh toán), không để giá vốn = 0
  if (payload.loaiDoanhSo !== undefined && !(j && (j.success ?? j.Success))) {
    const { loaiDoanhSo, ...rest } = extra || {};
    const a = await Promise.all([SALARY_VAL_GIAO, SALARY_VAL_TT].map(v => productQtyByUser(since, until, marketingUserId, { ...rest, [SALARY_STATUS_PARAM]: castVal(v) })));
    return a.flat();
  }
  const d = (j && j.data) || {};
  const arr = Array.isArray(d.productGridTable) ? d.productGridTable : [];
  return arr.map(o => ({ ten: (o.tenSanPham || '').trim(), soLuong: +o.soLuongSanPham || 0, doanhSo: +o.doanhSo || 0 }));
}

/* Bảng lương MKT lọc như báo cáo Sandbox người dùng đối chiếu (15/12/2026): Ngày tạo contact + Không giới hạn ngày
   chốt (trước đây 'NgayTao', số từng NV lệch Sandbox ±0,4–3tr / tháng). Thử lần lượt các dạng cờ như sandboxReport;
   Sandbox không nhận dạng nào thì gọi không cờ + cảnh báo. → { json (báo cáo của extra), kx (tham số dùng tiếp), loi } */
async function salaryLeadReport(since, until, extra) {
  const ok = j => !!(j && (j.success ?? j.Success));
  const values = khongGioiHanOk !== undefined
    ? [khongGioiHanOk, ...KHONG_GIOI_HAN_VALUES.filter(v => v !== khongGioiHanOk)]
    : KHONG_GIOI_HAN_VALUES;
  for (const v of values) {
    const kx = { kieuNgay: 'NgayTaoContact', khongGioiHanNgayChot: v };
    const json = await sandboxReportEx(since, until, { ...extra, ...kx });
    if (ok(json)) { khongGioiHanOk = v; return { json, kx }; }
  }
  const kx = { kieuNgay: 'NgayTaoContact' };
  return { json: await sandboxReportEx(since, until, { ...extra, ...kx }), kx, loi: 'Sandbox không nhận cờ "Không giới hạn ngày chốt": doanh số chỉ gồm đơn chốt trong tháng' };
}

/* Doanh số theo SP của từng NV trong 1 ngày, cùng cách đếm trang Marketing (contact về trong ngày + mọi đơn chốt
   của các contact đó) — cho Thưởng nóng SP mới (thuong-mkt.js). Sandbox: báo cáo SP lọc idUserMkts, kieuNgay
   NgayTaoContact + khongGioiHanNgayChot (CHƯA KIỂM CHỨNG báo cáo SP nhận 2 tham số này; Sandbox từ chối cờ thì gọi
   không cờ). Cộng đơn OMS chi nhánh được tick (Đã chốt / Đang ship / Ship thành công). Tiền nhập = số lượng × giá nhập
   (danh sách SP, loadOwners; tên OMS ghép qua sbMatcher). → { nv: [{ten, doanhSo, soLuong, giaVon, thieuGia?}] } */
async function thuongSpNgay(d, nvs) {
  const tuNgay = `${d}T00:00:00+07:00`, denNgay = `${d}T23:59:59+07:00`;
  const goi = async (id, co) => {
    const payload = { strIdNguonDuLieu: null, kieuNgay: 'NgayTaoContact', tuNgay, denNgay, idNhomSanPham: null, idSanPhamCha: null, idSanPham: null, unitCode: null, tiTrongChiaTinhTheo: 0, isChietKhau: true, isVat: true, idChiNhanh: SANDBOX_CHINHANH, typeViewDetail: null, idPhongBanSale: null, idNhomNhanVienSale: null, idUserSale: null, idPhongBanMkts: null, idNhomNhanVienMkts: null, idUserMkts: [id], date: [tuNgay, denNgay], khoId: null, pageInfo: { page: 1, pageSize: 1000 }, sorts: [], ...(co !== undefined ? { khongGioiHanNgayChot: co } : {}) };
    const call = () => fetchWithTimeout(SANDBOX_PRODUCT_REPORT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*', 'Origin': SANDBOX_ORIGIN, 'Referer': SANDBOX_ORIGIN + '/', 'Cookie': sandboxCookie }, body: JSON.stringify(payload) });
    if (!sandboxCookie) await sandboxLogin();
    let r = await call();
    if (r.status === 401 || r.status === 403) { await sandboxLogin(); r = await call(); }
    const j = await r.json().catch(() => ({}));
    if (!(j && (j.success ?? j.Success))) return null;
    const arr = Array.isArray((j.data || {}).productGridTable) ? j.data.productGridTable : [];
    return arr.map(o => ({ ten: (o.tenSanPham || '').trim(), doanhSo: +o.doanhSo || 0, soLuong: +o.soLuongSanPham || 0 }));
  };
  const owners = await loadOwners(false);
  const { matchName } = sbMatcher(Object.values(owners).map(o => o.productRaw));
  const giaOf = ten => giaNhapTen(owners, ten) || giaNhapTen(owners, matchName(ten) || '');
  const voiGia = it => { const g = giaOf(it.ten); return { ...it, giaVon: Math.round(it.soLuong * g), ...(g ? {} : { thieuGia: true }) }; };
  const out = {};
  for (const { nv, id } of nvs) {
    out[nv] = [];
    if (!id) continue;
    let items = await goi(id, khongGioiHanOk !== undefined ? khongGioiHanOk : true);
    if (!items) items = await goi(id, undefined);
    if (!items) throw new Error('Báo cáo sản phẩm Sandbox lỗi (NV ' + nv + ')');
    out[nv].push(...items.map(voiGia));
  }
  if (typeof global.__omsMktByNvSp === 'function') {
    const r = await global.__omsMktByNvSp(d, d);
    if (r && r.rows.length) {
      const canon = {};
      for (const e of refreshEmployees()) [e.full, ...(e.aliases || [])].forEach(n => { if (n) canon[normProd(n)] = e.full; });
      const byKey = Object.fromEntries(nvs.map(x => [normProd(x.nv), x.nv]));
      for (const o of r.rows) {
        const nv = byKey[normProd(canon[normProd(o.ten)] || o.ten || 'Admin')];
        if (nv) out[nv].push(voiGia({ ten: o.sp, doanhSo: o.doanhThu, soLuong: o.soLuong }));
      }
    }
  }
  return out;
}

// Gọi báo cáo sản phẩm + tham số lọc thêm; trả tổng doanh số & số lượng
async function productReportEx(since, until, extra) {
  const tuNgay = `${since}T00:00:00+07:00`, denNgay = `${until}T23:59:59+07:00`;
  const payload = { strIdNguonDuLieu: null, kieuNgay: 'NgayTao', tuNgay, denNgay, idNhomSanPham: null, idSanPhamCha: null, idSanPham: null, unitCode: null, tiTrongChiaTinhTheo: 0, isChietKhau: true, isVat: true, idChiNhanh: SANDBOX_CHINHANH, typeViewDetail: null, idPhongBanSale: null, idNhomNhanVienSale: null, idUserSale: null, idPhongBanMkts: null, idNhomNhanVienMkts: null, idUserMkts: null, date: [tuNgay, denNgay], khoId: null, pageInfo: { page: 1, pageSize: 1000 }, sorts: [], ...(extra || {}) };
  const call = () => fetchWithTimeout(SANDBOX_PRODUCT_REPORT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*', 'Origin': SANDBOX_ORIGIN, 'Referer': SANDBOX_ORIGIN + '/', 'Cookie': sandboxCookie }, body: JSON.stringify(payload) });
  if (!sandboxCookie) await sandboxLogin();
  let r = await call();
  if (r.status === 401 || r.status === 403) { await sandboxLogin(); r = await call(); }
  const j = await r.json().catch(() => ({}));
  const d = (j && j.data) || {};
  const arr = Array.isArray(d.productGridTable) ? d.productGridTable : [];
  return { doanhSo: arr.reduce((s, o) => s + (+o.doanhSo || 0), 0), qty: arr.reduce((s, o) => s + (+o.soLuongSanPham || 0), 0), soDong: arr.length };
}

// Chi tiêu Meta theo từng nhân viên (dùng chung getCampaigns: có thử lại + đệm an toàn)
async function metaSpendByEmployee(since, until) {
  const campaigns = await getCampaigns(since, until);
  const spend = {};
  for (const c of campaigns) {
    const k = normProd(c.employee || '');
    spend[k] = (spend[k] || 0) + (c.daily || []).reduce((a, d) => a + (d && d.spent ? +d.spent : 0), 0);
  }
  return spend;
}

// Tìm tham số trạng thái: /api/salary/probe?param=loaiDoanhSo&vals=1,2,3,4
app.get('/api/salary/probe', async (req, res) => {
  const since = req.query.since || '2026-05-01', until = req.query.until || '2026-05-31';
  const param = req.query.param || 'loaiDoanhSo';
  const vals = String(req.query.vals || '1,2,3,4').split(',').map(s => s.trim()).filter(Boolean);
  try {
    if (!sandboxCookie) await sandboxLogin();
    const out = [];
    for (const v of vals) {
      const rows = reportRowsEx(await sandboxReportEx(since, until, { [param]: castVal(v) }));
      out.push({ value: v, tongDoanhThu: rows.reduce((s, r) => s + r.doanhthu, 0), soNhanVien: rows.length });
    }
    res.json({ since, until, param, ketqua: out, goiY: 'Tìm value cho tổng = 653897000 (đã giao) và 730168200 (đã thanh toán)' });
  } catch (e) { res.json({ error: e.message }); }
});

// Dò trạng thái trên BÁO CÁO SẢN PHẨM:
//   /api/products/probe-status?names=trangThaiGiaoHang,trangThai&vals=31,32,1,2,3&arr=1
// arr=1 -> gửi giá trị dạng mảng [v]; báo cáo SP có lọc trạng thái nên 1 trong số này
// sẽ cho tongDoanhSo ≈ 653.897.000 (đã giao) hoặc 730.168.200 (đã thanh toán).
app.get('/api/products/probe-status', async (req, res) => {
  const since = req.query.since || '2026-05-01', until = req.query.until || '2026-05-31';
  const names = String(req.query.names || 'trangThaiGiaoHang,trangThaiDonHang,trangThai,idTrangThai,loaiTrangThai').split(',').map(s => s.trim()).filter(Boolean);
  const vals = String(req.query.vals || '31').split(',').map(s => s.trim()).filter(Boolean);
  const arr = req.query.arr === '1';
  try {
    if (!sandboxCookie) await sandboxLogin();
    const base = await productReportEx(since, until, {});
    const out = [];
    for (const nm of names) {
      for (const v of vals) {
        const val = castVal(v);
        const t = await productReportEx(since, until, { [nm]: arr ? [val] : val });
        out.push({ param: nm, value: v, tongDoanhSo: t.doanhSo, khacBase: t.doanhSo !== base.doanhSo });
      }
    }
    res.json({ since, until, dangMang: arr, base: base.doanhSo, ketqua: out, goiY: 'param/value nào có tongDoanhSo ≈ 653897000 (đã giao) / 730168200 (đã thanh toán) là đúng' });
  } catch (e) { res.json({ error: e.message }); }
});

// Dữ liệu MẪU tháng 5/2026 — lấy từ báo cáo "lead theo nhân sự" lọc Đã giao + Đã
// thanh toán (đã gộp 2 trạng thái). Dùng khi chưa cấu hình SALARY_VAL_GIAO/TT, để
// xem ngay bảng lương tháng 5. doanhthu = doanh số gộp; soDon, soSP = gộp 2 trạng thái.
const SALARY_SAMPLE = {
  '2026-05': {
    'Trịnh Đức Phương':  { doanhthu: 554333000, soDon: 937, soSP: 1734 },
    'Nguyễn Thị Trà My': { doanhthu: 151416000, soDon: 243, soSP: 465 },
    'Tạ Quang Trường':   { doanhthu: 147853000, soDon: 299, soSP: 846 },
    'Vũ Hà Giang':       { doanhthu: 127568200, soDon: 211, soSP: 766 },
    'Lê Thị Ánh':        { doanhthu: 105231000, soDon: 232, soSP: 320 },
    'Đoàn Việt Hà':      { doanhthu: 98935000,  soDon: 206, soSP: 269 },
    'Nguyễn Duy Huân':   { doanhthu: 72695000,  soDon: 137, soSP: 273 },
    'Nguyễn Trung Hiếu': { doanhthu: 65165000,  soDon: 137, soSP: 381 },
    'Dương Văn Minh':    { doanhthu: 55029000,  soDon: 79,  soSP: 139 },
  },
};

/* Phần TikTok + Shopee của dòng Admin (đơn không gán NV marketing) theo trạng thái giao/thanh toán.
   Lấy id các nguồn có tên TikTok/Shopee từ báo cáo "Leads theo nguồn" (trường `id`), rồi gọi báo cáo
   sản phẩm lọc `strIdNguonDuLieu` = các id nối dấu phẩy + idUserMkts = Admin → doanh số & số lượng
   từng SP (giá vốn). Đã đối chiếu 14/10/2026 tháng 8: Shopee 85.252.625 + TikTok 39.894.000 = 125.146.625.
   Báo cáo lương theo nhân sự BỎ QUA strIdNguonDuLieu (chỉ nhận idLandingSanPham, mỗi lần 1 id). */
const TTSP_TIKTOK = /tik\s*tok|tiktok|tt\s*shop/i, TTSP_SHOPEE = /shopee|shoppe/i;
async function ttspAdminPortion(since, until, { loc, adminId, priceOf, kx }) {
  const src = await sandboxSourceReport(since, until);
  const srcRows = (((src.json || {}).data || {}).tableData) || [];
  const nguon = srcRows.map(r => ({ ten: String(r.landingTen || r.tenNguon || r.ten || '').trim(), id: r.id ? String(r.id) : '' }))
    .filter(x => TTSP_TIKTOK.test(x.ten) || TTSP_SHOPEE.test(x.ten));
  const base = { dt: 0, gv: 0, soSP: 0, nguon: [] };
  if (!nguon.length) return { ok: true, ...base };
  if (nguon.some(x => !x.id)) return { ok: false, ...base, loi: 'Không đọc được id nguồn TikTok/Shopee' };
  if (!adminId) return { ok: false, ...base, loi: 'Không thấy id Admin trong báo cáo' };
  const extra = { strIdNguonDuLieu: [...new Set(nguon.map(x => x.id))].join(',') };
  const items = (await Promise.all(loc.map(l => productQtyByUser(since, until, adminId, { ...l, ...extra, ...(kx || {}) })))).flat();
  return {
    ok: true,
    dt: Math.round(items.reduce((s, x) => s + x.doanhSo, 0)),
    gv: Math.round(items.reduce((s, x) => s + x.soLuong * priceOf(x.ten), 0)),
    soSP: items.reduce((s, x) => s + x.soLuong, 0),
    // Chỉ liệt kê nguồn có contact trong tháng để dễ đối chiếu
    nguon: srcRows.filter(r => (+r.soContact || +r.lgtTongDonGiao) && nguon.some(x => x.id === String(r.id))).map(r => String(r.landingTen).trim()),
  };
}

// Bảng lương: /api/salary/report?since=2026-05-01&until=2026-05-31
/* Dựng báo cáo lương MKT (dữ liệu TỰ ĐỘNG) — tách thành hàm để trang
   "Kết quả kinh doanh" dùng lại, không phải gọi HTTP vòng vo.            */
async function buildSalaryReport(since, until) {
  const useConfig = !!(SALARY_VAL_GIAO && SALARY_VAL_TT);
  const sample = SALARY_SAMPLE[since.slice(0, 7)];
  if (!useConfig && !sample)
    return { ok: false, since, until, message: 'Hiện chỉ có sẵn dữ liệu mẫu tháng 5/2026. Để xem tự động các tháng khác: lấy 2 giá trị trạng thái qua /api/salary/probe rồi khai SALARY_VAL_GIAO, SALARY_VAL_TT trên máy chủ.' };
  {
    await sandboxLogin();   // luôn đăng nhập lại để đảm bảo cookie còn hạn
    const p = SALARY_STATUS_PARAM;
    const map = {};
    const add = arr => { for (const r of arr) { if (!r.name) continue; const k = normProd(r.name); if (!map[k]) map[k] = { name: r.name, id: r.id, doanhthu: 0, soDon: 0, soSP: 0 }; map[k].doanhthu += r.doanhthu; map[k].soDon += r.soDon; map[k].soSP += r.soSP; if (r.id) map[k].id = r.id; } };

    let meta, kx = {}, kieuLoi = '';
    // Bộ lọc doanh số: "DS giao thành công" của Sandbox (loaiDoanhSo 9, như báo cáo người dùng đối chiếu 15/12/2026);
    // Sandbox từ chối thì quay về cộng 2 trạng thái giao hàng (Đã giao + Đã thanh toán) như trước.
    let loc = [{ [p]: castVal(SALARY_VAL_GIAO) }, { [p]: castVal(SALARY_VAL_TT) }];
    if (useConfig) {
      // Ngày tạo contact + Không giới hạn ngày chốt
      const mP = metaSpendByEmployee(since, until);
      let g = SALARY_LOAI_DS ? await salaryLeadReport(since, until, { loaiDoanhSo: SALARY_LOAI_DS }) : null;
      if (g && (g.json && (g.json.success ?? g.json.Success))) {
        loc = [{ loaiDoanhSo: SALARY_LOAI_DS }];
        kx = g.kx; kieuLoi = g.loi || '';
        meta = await mP; add(reportRowsEx(g.json));
      } else {
        if (SALARY_LOAI_DS) kieuLoi = 'Sandbox không nhận lọc "DS giao thành công": dùng trạng thái Đã giao + Đã thanh toán';
        g = await salaryLeadReport(since, until, loc[0]);
        kx = g.kx; if (g.loi) kieuLoi = (kieuLoi ? kieuLoi + ' · ' : '') + g.loi;
        const [ttJ, m] = await Promise.all([sandboxReportEx(since, until, { ...loc[1], ...kx }), mP]);
        meta = m; add(reportRowsEx(g.json)); add(reportRowsEx(ttJ));
      }
    } else {
      // Dùng dữ liệu mẫu; lấy marketingUserId từ báo cáo mặc định (để tính giá vốn)
      const [baseJ, m] = await Promise.all([
        sandboxReportEx(since, until, {}),
        metaSpendByEmployee(since, until),
      ]);
      meta = m;
      const idByName = {}; for (const r of reportRowsEx(baseJ)) idByName[normProd(r.name)] = r.id;
      for (const name in sample) { const s = sample[name], k = normProd(name); map[k] = { name, id: idByName[k] || null, doanhthu: s.doanhthu, soDon: s.soDon, soSP: s.soSP }; }
    }

    const owners = await loadOwners(false);
    const priceOf = ten => giaNhapTen(owners, ten);

    // Đơn OMS Ship thành công của HKD không đẩy về Sandbox (tick ở trang Marketing) → cộng vào NV (giá vốn theo SP)
    const omsS = await omsShipped(since, until, owners, []);
    if (omsS.rows.length) {
      const canon = {};
      for (const e of refreshEmployees()) [e.full, ...(e.aliases || [])].forEach(n => { if (n) canon[normProd(n)] = normProd(e.full); });
      const keyOf = n => canon[normProd(n)] || normProd(n);
      const byKey = {}; for (const k in map) byKey[keyOf(map[k].name)] = map[k];
      for (const o of omsS.rows) {
        const k = keyOf(o.nv);
        let e = byKey[k];
        if (!e) { e = byKey[k] = map[k] = { name: o.nv, id: null, doanhthu: 0, soDon: 0, soSP: 0 }; }
        e.doanhthu += o.doanhThu; e.soDon += o.soDon; e.soSP += o.soSP;
        e.omsGV = (e.omsGV || 0) + o.soSP * priceOf(o.sp);
        e.omsSP = (e.omsSP || 0) + o.soSP;
        e.omsDT = (e.omsDT || 0) + o.doanhThu;
      }
    }
    const laAdminTen = nm => normProd(nm) === normProd('Admin');
    const allow = salaryAllow();
    const emps = Object.values(map).filter(e => allow.has(normProd(e.name)));

    // Phần TikTok + Shopee nằm trong dòng Admin (để tuỳ chọn ghi nhận cho nhân viên khác).
    // Lỗi thì trả ok:false, KHÔNG làm hỏng bảng lương.
    // Chạy song song với phần tính giá vốn bên dưới.
    const adm = map[normProd('Admin')];
    /* Giá vốn theo đúng bộ lọc báo cáo nhân sự (người dùng chốt 15/12/2026: doanh thu đã đúng, giá vốn tính theo cùng
       cách lọc). Báo cáo SP gửi loaiDoanhSo 9 ra dư (Trà My T11: 194,1tr so với 168,2tr). Người dùng chụp báo cáo SP
       trên Sandbox: Ngày tạo contact + trạng thái "Đã giao hàng" + Không giới hạn ngày chốt = 168.237.994, khớp đúng báo
       cáo nhân sự; người dùng chốt tiếp: phải cộng cả "Đã thanh toán" (VTP giao xong = Đã giao hàng, GHTK giao xong =
       Đã thanh toán). Thử 2 dạng gọi (2 lần gọi cộng lại / 1 mảng) với NV doanh thu Sandbox cao nhất, lấy dạng đầu
       tiên tổng doanh số khớp báo cáo nhân sự (lệch ≤ 0,5%). Không khớp thì vẫn dùng 31 + 32 nhưng co số lượng theo
       tổng SP báo cáo nhân sự (heSo) + cảnh báo. */
    let spLoc = loc, coTyLe = false, locGiaVon = '';
    const spLocLoi = [];
    if (useConfig && loc.length === 1 && loc[0].loaiDoanhSo !== undefined) {
      const sbDT = e => e.doanhthu - (e.omsDT || 0);   // báo cáo SP chỉ có phần Sandbox
      const mau = emps.filter(e => e.id && !laAdminTen(e.name) && sbDT(e) > 0).sort((a, b) => sbDT(b) - sbDT(a))[0];
      // Người dùng 15/12/2026: giao thành công = "Đã giao hàng" (VTP) + "Đã thanh toán" (GHTK) → cộng cả 2 trạng thái
      const loc2 = [{ [p]: castVal(SALARY_VAL_GIAO) }, { [p]: castVal(SALARY_VAL_TT) }];
      const thu = [
        ['Đã giao hàng + Đã thanh toán', loc2],
        ['Đã giao hàng + Đã thanh toán', [{ [p]: [castVal(SALARY_VAL_GIAO), castVal(SALARY_VAL_TT)] }]],
      ];
      let khop = null; const daThu = [];
      if (mau) for (const [ten, l] of thu) {
        const r = await Promise.all(l.map(x => productQtyByUser(since, until, mau.id, { ...x, ...kx }))).then(a => a.flat()).catch(() => null);
        const tong = r ? r.reduce((t, x) => t + x.doanhSo, 0) : NaN;
        daThu.push(ten + ' ' + (isNaN(tong) ? 'lỗi' : Math.round(tong).toLocaleString('vi-VN')));
        if (Math.abs(tong - sbDT(mau)) <= Math.max(sbDT(mau) * 0.005, 1000)) { khop = [ten, l]; break; }
      }
      if (khop) { spLoc = khop[1]; locGiaVon = khop[0]; }
      else {
        spLoc = loc2; coTyLe = true; locGiaVon = 'Đã giao hàng + Đã thanh toán (co theo tổng SP)';
        if (mau) spLocLoi.push('Báo cáo SP không khớp báo cáo nhân sự (' + mau.name + ' ' + Math.round(sbDT(mau)).toLocaleString('vi-VN') + '; ' + daThu.join(', ') + '): giá vốn co số lượng theo tổng SP');
      }
    }
    const ttspLoc = loc.length === 1 && loc[0].loaiDoanhSo !== undefined ? [{ [p]: castVal(SALARY_VAL_GIAO) }, { [p]: castVal(SALARY_VAL_TT) }] : loc;
    const ttspP = useConfig
      ? ttspAdminPortion(since, until, { loc: ttspLoc, adminId: adm && adm.id, priceOf, kx })
        .catch(e => ({ ok: false, loi: e.message, dt: 0, gv: 0, soSP: 0 }))
      : Promise.resolve({ ok: false, loi: 'Chỉ có khi lấy dữ liệu live', dt: 0, gv: 0, soSP: 0 });
    // Giá vốn CHÍNH XÁC: số lượng từng SP theo đúng trạng thái (giao + thanh toán) × giá nhập
    const tasks = [];
    for (const e of emps) tasks.push(e.id ? Promise.all(spLoc.map(l => productQtyByUser(since, until, e.id, { ...l, ...kx }))).then(a => a.flat()) : Promise.resolve([]));
    const lists = await Promise.all(tasks);
    const ttsp = await ttspP;
    const heSo = emps.map((e, i) => {
      if (!coTyLe) return 1;
      const sl = lists[i].reduce((t, x) => t + x.soLuong, 0), sbSP = e.soSP - (e.omsSP || 0);
      if (sl > 0) return sbSP / sl;
      if (sbSP > 0 && e.id) spLocLoi.push('Không đọc được SP của ' + e.name + ': giá vốn Sandbox = 0');
      return 1;
    });

    // ── Cấu hình Team Lead ────────────────────────────────────────────
    // Hoa hồng leader = ½ × tổng lương 2% của nhân viên trong nhóm
    // (KHÔNG tính lương của chính team lead)
    const TEAM_LEAD = getTeamLead();

    // Tính lương 2% từng người trước, lưu vào luongByName
    const luongByName = {};
    const rows = emps.map((e, i) => {
      let giaVon = 0;
      for (const pr of lists[i]) giaVon += pr.soLuong * heSo[i] * priceOf(pr.ten);
      giaVon += e.omsGV || 0;
      giaVon = Math.round(giaVon);
      const chiPhiQC = Math.round((meta[normProd(e.name)] || 0) * (1 + QC_TAX));
      const phiShip = (normProd(e.name) === normProd('Admin')) ? 0 : e.soDon * PHI_SHIP_DON;
      const luong = Math.round((e.doanhthu - chiPhiQC - giaVon - phiShip) * LUONG_TY_LE);
      luongByName[e.name] = luong;
      return { name: e.name, doanhthu: e.doanhthu, chiPhiQC, giaVon, phiShip, soDon: e.soDon, soSP: e.soSP, luong, hoaHongLeader: 0,
        ...(e.omsDT ? { omsDT: e.omsDT } : {}) };
    });

    // Gắn hoa hồng leader = ½ × tổng lương 2% của nhân viên trong nhóm
    for (const row of rows) {
      const members = TEAM_LEAD[row.name];
      if (!members) continue;
      const tongLuong = members.reduce((s, name) => s + (luongByName[name] || 0), 0);
      row.hoaHongLeader = Math.round(tongLuong / 2);
    }

    // ── Thưởng DTT (tự động theo bảng bậc thang) ────────────────────
    // DTT = Doanh thu - Giá vốn - Phí ship (KHÔNG trừ chi phí QC)
    // Bậc thang: mỗi 90tr từ 150tr → +1tr lương cứng, sau 690tr mỗi 90tr thêm +1tr
    const DTT_BRACKETS = [
      { min: 150e6, max: 240e6, bonus: 1e6 },
      { min: 240e6, max: 330e6, bonus: 2e6 },
      { min: 330e6, max: 420e6, bonus: 3e6 },
      { min: 420e6, max: 510e6, bonus: 4e6 },
      { min: 510e6, max: 600e6, bonus: 5e6 },
      { min: 600e6, max: 690e6, bonus: 6e6 },
    ];
    const DTT_BASE = 690e6, DTT_STEP = 90e6, DTT_BONUS_STEP = 1e6, DTT_START_BONUS = 6e6;

    function tinhThuongDTT(dtt) {
      if (dtt < 150e6) return 0;
      for (const b of DTT_BRACKETS) {
        if (dtt >= b.min && dtt <= b.max) return b.bonus;
      }
      if (dtt > DTT_BASE) {
        const extra = Math.floor((dtt - DTT_BASE) / DTT_STEP);
        return DTT_START_BONUS + (extra + 1) * DTT_BONUS_STEP;
      }
      return 0;
    }

    // Admin là CHỦ doanh nghiệp → KHÔNG được tính vào bất kỳ thi đua nào
    // với nhân viên (Top 1, thưởng DTT…). Vẫn hiển thị doanh thu/lương của
    // admin, chỉ không trao thưởng thi đua.
    const laAdmin = nm => normProd(nm) === normProd('Admin');

    for (const row of rows) {
      const dtt = row.doanhthu - row.giaVon - row.phiShip;
      row.dtt = Math.round(dtt);
      row.thuongDTT = laAdmin(row.name) ? 0 : tinhThuongDTT(dtt);
    }

    // ── Thưởng Top 1 (tự động — người có lương 2% cao nhất) ──────────
    // Chỉ 1 người, thưởng = ½ × lương 2% của chính họ (chỉ khi lương > 0)
    // Loại admin khỏi bảng xếp hạng: chủ không thi đua với nhân viên.
    const posRows = rows.filter(r => r.luong > 0 && !laAdmin(r.name));
    if (posRows.length > 0) {
      posRows.sort((a, b) => b.luong - a.luong);
      const top1 = posRows[0];
      // Kiểm tra không có người nào bằng điểm (nếu bằng thì không ai được)
      const isUnique = posRows.length === 1 || posRows[0].luong !== posRows[1].luong;
      if (isUnique) top1.thuongTop1 = Math.round(top1.luong / 2);
    }

    // Nhân viên đã nghỉ: chỉ hiện khi tháng đó còn số liệu (để không mất doanh thu/chi phí khỏi tổng)
    const rowsHien = rows.filter(r => !laNhanVienNghi(r.name) || r.doanhthu || r.chiPhiQC || r.giaVon);
    rows.length = 0; rows.push(...rowsHien);
    rows.sort((a, b) => b.luong - a.luong);
    const roster = EMPLOYEES.filter(e => e.code && e.active !== false).map(e => e.full).concat('Admin');
    return { ok: true, since, until, nguon: useConfig ? 'live' : 'mau-t5', tyLe: LUONG_TY_LE, phiShipDon: PHI_SHIP_DON, roster, rows, teamLead: TEAM_LEAD, ttsp,
      kieuNgay: kx.kieuNgay || 'NgayTao', locDoanhSo: loc.length === 1 ? 'DS giao thành công' : 'Đã giao + Đã thanh toán',
      khongGioiHan: kx.khongGioiHanNgayChot !== undefined, ...(locGiaVon ? { locGiaVon } : {}),
      ...((kieuLoi || spLocLoi.length) ? { kieuLoi: [kieuLoi, ...spLocLoi].filter(Boolean).join(' · ') } : {}),
      oms: { cn: omsS.cn, doanhThu: omsS.rows.reduce((t, o) => t + o.doanhThu, 0), soDon: omsS.rows.reduce((t, o) => t + o.soDon, 0), loi: omsS.loi || '' },
      lastUpdated: new Date().toISOString() };
  }
}

/* ── GHIM BẢNG LƯƠNG (Lương MKT + Lương PTSP) ──────────────────────────────
   Admin bấm "📌 Ghim bảng lương" → trình duyệt gửi lại nguyên báo cáo tự động đang hiện
   (kết quả buildSalaryReport / buildPtspReport của cả tháng) → lưu DATA_DIR/salary-ghim.json
   { mkt: {YYYY-MM: {rep, at, by}}, ptsp: {...} }. Lần sau mở tháng đó, /api/salary/report và
   /api/salary-product/report trả luôn bản ghim (không gọi Sandbox / Meta, hiện ngay). Số nhập tay
   (thưởng, phạt, BHXH, kênh khác, người nhận TikTok/Shopee…) vẫn đọc mới từ /manual. Kết quả kinh
   doanh (tháng chưa ghim KQKD) cũng dùng bản ghim. ?boGhim=1 = tính mới. Kế toán (khongBoGhim)
   ghim được, không bỏ ghim được. Nhiều tiến trình: đọc file mới nhất → sửa theo tháng → ghi file
   tạm rồi đổi tên, bản trước sang .bak; file chính hỏng thì đọc .bak, cả hai hỏng thì từ chối ghi. */
const SAL_GHIM_FILE = path.join(DATA_DIR, 'salary-ghim.json');
const SAL_GHIM_BAK = SAL_GHIM_FILE + '.bak';
const salGhimParse = f => { const o = JSON.parse(fs.readFileSync(f, 'utf8')); if (!o || typeof o.mkt !== 'object' || typeof o.ptsp !== 'object') throw new Error('sai cấu trúc'); return o; };
function salGhimRead() {
  try { return salGhimParse(SAL_GHIM_FILE); } catch (e) {
    if (!fs.existsSync(SAL_GHIM_FILE) && !fs.existsSync(SAL_GHIM_BAK)) return { mkt: {}, ptsp: {} };
    try { return salGhimParse(SAL_GHIM_BAK); } catch { throw new Error('File ghim bảng lương hỏng (' + e.message + ')'); }
  }
}
function salGhimCommit(fn) {
  const s = salGhimRead();
  if (fn(s) === false) return s;
  try { salGhimParse(SAL_GHIM_FILE); fs.copyFileSync(SAL_GHIM_FILE, SAL_GHIM_BAK); } catch {}
  const tmp = SAL_GHIM_FILE + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  fs.renameSync(tmp, SAL_GHIM_FILE);
  return s;
}
try { salGhimParse(SAL_GHIM_FILE); } catch (e) {        // khởi động: file chính hỏng → khôi phục .bak
  if (fs.existsSync(SAL_GHIM_FILE)) {
    try { salGhimParse(SAL_GHIM_BAK); fs.copyFileSync(SAL_GHIM_BAK, SAL_GHIM_FILE); console.error('[SAL-GHIM] file lỗi → khôi phục từ .bak'); }
    catch { console.error('[SAL-GHIM] file lỗi và không có .bak đọc được'); }
  }
}
// since/until là đúng 1 tháng trọn (ngày 1 → ngày cuối) → 'YYYY-MM', không thì ''
function salMonthOf(since, until) {
  const m = /^(\d{4})-(\d{2})-01$/.exec(String(since || ''));
  if (!m) return '';
  const last = new Date(+m[1], +m[2], 0).getDate();
  return until === `${m[1]}-${m[2]}-${String(last).padStart(2, '0')}` ? `${m[1]}-${m[2]}` : '';
}
// Bản ghim của báo cáo lương (type 'mkt' | 'ptsp') cho đúng 1 tháng, kèm thông tin ghim; không có → null
function salGhimRep(type, since, until) {
  const month = salMonthOf(since, until);
  if (!month) return null;
  let g = null;
  try { g = salGhimRead()[type][month] || null; } catch (e) { console.error('[SAL-GHIM]', e.message); }
  if (!g || !g.rep) return null;
  return { ...g.rep, ghim: { at: g.at, by: g.by || '' } };
}
/* POST /api/salary/ghim {type:'mkt'|'ptsp', month, action:'ghim'|'bo', rep} */
app.post('/api/salary/ghim', express.json({ limit: '8mb' }), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const { type, month, action, rep } = req.body || {};
  if (type !== 'mkt' && type !== 'ptsp') return res.json({ ok: false, message: 'type phải là mkt / ptsp' });
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) return res.json({ ok: false, message: 'Tháng không hợp lệ' });
  try {
    if (action === 'bo') {
      if (me.khongBoGhim) return res.json({ ok: false, message: 'Bạn không có quyền bỏ ghim bảng lương.' });
      salGhimCommit(s => { if (!s[type][month]) return false; delete s[type][month]; });
      return res.json({ ok: true, month, daGhim: false });
    }
    if (action !== 'ghim') return res.json({ ok: false, message: 'action phải là ghim / bo' });
    if (!rep || typeof rep !== 'object' || rep.ok !== true || salMonthOf(rep.since, rep.until) !== month) {
      return res.json({ ok: false, message: 'Bảng lương đang hiện không phải của cả tháng ' + month + ' — bấm Xem rồi ghim lại.' });
    }
    const { ghim: _bo, ...sach } = rep;
    const at = new Date().toISOString();
    salGhimCommit(s => { s[type][month] = { rep: sach, at, by: me.user || '' }; });
    res.json({ ok: true, month, daGhim: true, ghim: { at, by: me.user || '' } });
  } catch (e) {
    res.json({ ok: false, message: e.message });
  }
});

app.get('/api/salary/report', async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const since = req.query.since || today, until = req.query.until || since;
  if (req.query.boGhim !== '1') { const g = salGhimRep('mkt', since, until); if (g) return res.json(g); }
  try {
    res.json(await buildSalaryReport(since, until));
  } catch (e) {
    const msg = e.name === 'AbortError' ? 'API Sandbox không phản hồi (timeout 30s). Vui lòng thử lại.' : e.message;
    res.json({ ok: false, since, until, message: msg });
  }
});

// Chẩn đoán chi phí QC: /api/salary/debug?since=2026-05-01&until=2026-05-31
// Cho biết từng tài khoản Meta còn chạy không, chi tiêu bao nhiêu, tên nhân viên ra sao,
// và tên trong báo cáo Sandbox -> để soi vì sao Chi phí QC = 0.
app.get('/api/salary/debug', async (req, res) => {
  const since = req.query.since || '2026-05-01', until = req.query.until || '2026-05-31';
  const days = listDays(since, until);
  const taiKhoan = [];
  for (const src of SOURCES) {
    for (const acc of src.accounts) {
      try {
        const camps = await fetchAccount(acc, src.token, days, since, until);
        const spendOf = c => (c.daily || []).reduce((a, d) => a + (+d.spent || 0), 0);
        const emp = {};
        for (const c of camps) { const e = c.employee || '(không nhận ra)'; emp[e] = Math.round((emp[e] || 0) + spendOf(c)); }
        taiKhoan.push({ acc, ok: true, soCampaign: camps.length, tongChiTieu: Math.round(camps.reduce((t, c) => t + spendOf(c), 0)), theoNhanVien: emp });
      } catch (e) { taiKhoan.push({ acc, ok: false, loi: e.message }); }
    }
  }
  let tenTrongBaoCao = [];
  try { if (!sandboxCookie) await sandboxLogin(); tenTrongBaoCao = reportRowsEx(await sandboxReportEx(since, until, { [SALARY_STATUS_PARAM]: castVal(SALARY_VAL_GIAO) })).map(r => r.name); } catch (e) {}
  res.json({ since, until, soNguonToken: SOURCES.length, taiKhoan, tenTrongBaoCao });
});

// ===== Dữ liệu NHẬP TAY cho bảng lương (lưu theo tháng + nhân viên) =====
// Cấu trúc: { name, channels:{ thailan:{dt,qc,gv,ship}, pushsale:{...}, san:{...} },
//            luongCung, thuong, phat, bhxh }
//
// QUAN TRỌNG: Dữ liệu lưu ở thư mục NGOÀI project (DATA_DIR) để KHÔNG bị mất
// khi deploy/ghi đè thư mục nodejs. __dirname = .../ads.tdmjsc.com/nodejs
// nên ../../../data = /home/u422036594/data. Có thể đổi qua .env DATA_DIR.
const MANUAL_FILE = path.join(DATA_DIR, 'salary-manual.json');
const OLD_MANUAL_FILE = path.join(__dirname, 'salary-manual.json');

let SALARY_MANUAL = {};
try {
  // Ưu tiên đọc dữ liệu từ DATA_DIR (chỗ an toàn)
  SALARY_MANUAL = JSON.parse(fs.readFileSync(MANUAL_FILE, 'utf8'));
  // Nếu file chính rỗng nhưng backup có data → khôi phục từ backup
  if (!Object.keys(SALARY_MANUAL).length) {
    try {
      const bak = JSON.parse(fs.readFileSync(MANUAL_FILE + '.bak', 'utf8'));
      if (Object.keys(bak).length) { SALARY_MANUAL = bak; fs.writeFileSync(MANUAL_FILE, JSON.stringify(bak)); console.log('[RESTORE] salary-manual: khôi phục từ .bak'); }
    } catch {}
  }
} catch {
  // File chính lỗi → thử backup, rồi file cũ trong project
  try {
    const bak = JSON.parse(fs.readFileSync(MANUAL_FILE + '.bak', 'utf8'));
    if (Object.keys(bak).length) { SALARY_MANUAL = bak; console.log('[RESTORE] salary-manual: dùng .bak do file chính lỗi'); }
  } catch {
    try {
      SALARY_MANUAL = JSON.parse(fs.readFileSync(OLD_MANUAL_FILE, 'utf8'));
      fs.writeFileSync(MANUAL_FILE, JSON.stringify(SALARY_MANUAL));
    } catch { SALARY_MANUAL = {}; }
  }
}
function saveManual() {
  try {
    // ── MERGE: đọc file đĩa, gộp RAM vào, rồi mới ghi ──
    // Nếu RAM thiếu tháng nào (do restart mất data) → tháng đó trên đĩa vẫn còn nguyên
    let disk = {};
    try { disk = JSON.parse(fs.readFileSync(MANUAL_FILE, 'utf8')) || {}; } catch {}

    // Gộp: mỗi tháng+nhân viên trong RAM ghi đè vào disk,
    // nhưng các tháng/nhân viên CHỈ có trên đĩa được GIỮ NGUYÊN
    for (const [month, emps] of Object.entries(SALARY_MANUAL)) {
      if (!disk[month]) disk[month] = {};
      for (const [key, val] of Object.entries(emps || {})) {
        disk[month][key] = val;
      }
    }

    // Backup: chỉ ghi .bak nếu .bak chưa tồn tại HOẶC file đĩa hiện tại
    // có NHIỀU data hơn .bak (tránh ghi đè backup tốt bằng data xấu)
    const diskSize = JSON.stringify(disk).length;
    let bakSize = 0;
    try { bakSize = fs.statSync(MANUAL_FILE + '.bak').size; } catch {}
    if (diskSize >= bakSize) {
      try { fs.writeFileSync(MANUAL_FILE + '.bak', JSON.stringify(disk)); } catch {}
    }

    // Ghi file chính + đồng bộ RAM
    fs.writeFileSync(MANUAL_FILE, JSON.stringify(disk));
    SALARY_MANUAL = disk;
  } catch (e) { console.error('[SAVE] salary-manual lỗi:', e.message); }
}
const SALARY_CHANNELS = ['thailan', 'pushsale', 'san', 'donchuaship'];
const CH_METRICS = ['dt', 'qc', 'gv', 'ship', 'phiSan'];   // phiSan: chỉ kênh 'san' (Sàn TMĐT) dùng
const numClean = v => { const n = Math.round(Number(String(v == null ? 0 : v).replace(/[^\d-]/g, '')) || 0); return isFinite(n) ? n : 0; };

// Lấy dữ liệu tay theo tháng: /api/salary/manual?month=YYYY-MM
app.get('/api/salary/manual', (req, res) => {
  const month = req.query.month || '';
  const raw = SALARY_MANUAL[month] || {};
  // Điền BHXH mặc định từ EMPLOYEES cho từng nhân viên chưa có hoặc = 0
  const data = {};
  for (const [k, v] of Object.entries(raw)) {
    const empDef = EMPLOYEES.find(e => normProd(e.full) === k);
    const bhxhDefault = empDef ? (empDef.bhxh || 0) : 0;
    data[k] = { ...v, bhxh: (v.bhxh != null && v.bhxh !== 0) ? v.bhxh : bhxhDefault };
  }
  // Thêm BHXH mặc định cho nhân viên chưa có record trong tháng này
  for (const emp of EMPLOYEES) {
    if (!emp.bhxh) continue;
    const k = normProd(emp.full);
    if (!data[k]) data[k] = { name: emp.full, channels: {}, luongCung: 0, thuong: 0, phat: 0, bhxh: emp.bhxh };
    else if (!data[k].bhxh) data[k].bhxh = emp.bhxh;
  }
  res.json({ month, channels: SALARY_CHANNELS, data, ttsp: ttspCfgOf(month) });
});
// Xem + khôi phục backup dữ liệu nhập tay
app.get('/api/salary/manual/backup', (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false });
  const files = [
    { name: 'salary-manual', path: MANUAL_FILE },
    { name: 'salary-product-manual', path: PTSP_MANUAL_FILE },
    { name: 'salary-snapshots', path: SNAPSHOT_FILE },
    { name: 'salary-published', path: PUBLISH_FILE },
  ];
  const info = files.map(f => {
    let main = null, bak = null;
    try { const j = JSON.parse(fs.readFileSync(f.path, 'utf8')); main = { keys: Object.keys(j).length, size: fs.statSync(f.path).size }; } catch {}
    try { const j = JSON.parse(fs.readFileSync(f.path + '.bak', 'utf8')); bak = { keys: Object.keys(j).length, size: fs.statSync(f.path + '.bak').size }; } catch {}
    return { name: f.name, main, bak };
  });
  res.json({ ok: true, files: info });
});
app.post('/api/salary/manual/restore', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false });
  const { file } = req.body || {};
  const map = { 'salary-manual': MANUAL_FILE, 'salary-product-manual': PTSP_MANUAL_FILE, 'salary-snapshots': SNAPSHOT_FILE, 'salary-published': PUBLISH_FILE };
  const p = map[file];
  if (!p) return res.json({ ok: false, message: 'File không hợp lệ' });
  try {
    const bak = fs.readFileSync(p + '.bak', 'utf8');
    const parsed = JSON.parse(bak);
    fs.writeFileSync(p, bak);
    // Nạp lại vào RAM
    if (file === 'salary-manual') SALARY_MANUAL = parsed;
    else if (file === 'salary-product-manual') PTSP_MANUAL = parsed;
    else if (file === 'salary-snapshots') SNAPSHOTS = parsed;
    else if (file === 'salary-published') PUBLISHED = parsed;
    res.json({ ok: true, keys: Object.keys(parsed).length, message: 'Đã khôi phục từ backup' });
  } catch (e) { res.json({ ok: false, message: 'Không có backup hoặc lỗi: ' + e.message }); }
});

// Lưu 1 nhân viên
app.post('/api/salary/manual', (req, res) => {
  const { month, name, values } = req.body || {};
  if (!month || !name) return res.status(400).json({ ok: false, message: 'Thiếu tháng/tên' });
  const k = normProd(name);
  if (!SALARY_MANUAL[month]) SALARY_MANUAL[month] = {};
  const v = values || {};
  // Điền BHXH mặc định từ EMPLOYEES nếu tháng này chưa có giá trị
  const empDef = EMPLOYEES.find(e => normProd(e.full) === normProd(name));
  const bhxhDefault = empDef ? (empDef.bhxh || 0) : 0;
  const out = { name, channels: {}, luongCung: numClean(v.luongCung), thuong: numClean(v.thuong), thuongNgayTuan: numClean(v.thuongNgayTuan), thuongChuyenCan: numClean(v.thuongChuyenCan), thuongTop1Mkt: numClean(v.thuongTop1Mkt), thuongKhac: numClean(v.thuongKhac), phat: numClean(v.phat), bhxh: v.bhxh != null ? numClean(v.bhxh) : bhxhDefault };
  for (const ch of SALARY_CHANNELS) {
    out.channels[ch] = {};
    const src = (v.channels && v.channels[ch]) || {};
    for (const m of CH_METRICS) out.channels[ch][m] = numClean(src[m]);
  }
  SALARY_MANUAL[month][k] = out;
  saveManual();
  res.json({ ok: true });
});

// ===== Doanh thu TikTok + Shopee ghi nhận cho ai (theo tháng) =====
// { 'YYYY-MM': { to: 'Admin' | tên NV, dt, qc, gv, ship } } — dt/qc/gv/ship = null là dùng số tự động.
// Tháng chưa cài thì lấy người nhận của tháng gần nhất trước đó (không kế thừa số nhập tay).
const TTSP_FILE = path.join(DATA_DIR, 'salary-ttsp.json');
let SALARY_TTSP = {};
try { SALARY_TTSP = JSON.parse(fs.readFileSync(TTSP_FILE, 'utf8')) || {}; } catch { SALARY_TTSP = {}; }
const TTSP_METRICS = ['dt', 'qc', 'gv', 'ship'];
function ttspCfgOf(month) {
  if (SALARY_TTSP[month]) return { ...SALARY_TTSP[month], month, daCai: true };
  const truoc = Object.keys(SALARY_TTSP).filter(m => m < month).sort().pop();
  const cfg = { to: truoc ? SALARY_TTSP[truoc].to : 'Admin', month };
  for (const m of TTSP_METRICS) cfg[m] = null;
  if (truoc) cfg.keThua = truoc;
  return cfg;
}
app.post('/api/salary/ttsp', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const { month, to, ...v } = req.body || {};
  if (!/^\d{4}-\d{2}$/.test(month || '')) return res.json({ ok: false, message: 'Tháng không hợp lệ' });
  const emp = EMPLOYEES.find(e => normProd(e.full) === normProd(to));
  if (normProd(to) !== normProd('Admin') && !emp) return res.json({ ok: false, message: 'Không có nhân viên ' + to });
  const cfg = { to: emp ? emp.full : 'Admin' };
  for (const m of TTSP_METRICS) cfg[m] = (v[m] == null || v[m] === '') ? null : numClean(v[m]);
  SALARY_TTSP[month] = cfg;
  try {
    try { fs.copyFileSync(TTSP_FILE, TTSP_FILE + '.bak'); } catch {}
    fs.writeFileSync(TTSP_FILE, JSON.stringify(SALARY_TTSP));
  } catch (e) { return res.json({ ok: false, message: 'Lưu lỗi: ' + e.message }); }
  res.json({ ok: true, cfg: ttspCfgOf(month) });
});

/* ===================== CÔNG KHAI LƯƠNG QUA TELEGRAM =====================
   - Gửi bảng lương riêng cho từng nhân viên qua Telegram.
   - Điều kiện: lương tháng X chỉ gửi được SAU ngày 10 tháng X+1.
   - Cần TELEGRAM_BOT_TOKEN trong .env và Chat ID trong users.js.
   ====================================================================== */
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';

// Lưu lịch sử công khai (tháng nào đã gửi) trong DATA_DIR
const PUBLISH_FILE = path.join(DATA_DIR, 'salary-published.json');
let PUBLISHED = {};
try { PUBLISHED = JSON.parse(fs.readFileSync(PUBLISH_FILE, 'utf8')); } catch { PUBLISHED = {}; }
function savePublished() {
  try {
    const newJson = JSON.stringify(PUBLISHED, null, 0);
    let oldJson = '{}';
    try { oldJson = fs.readFileSync(PUBLISH_FILE, 'utf8'); } catch {}
    if (oldJson !== '{}') {
      try { fs.writeFileSync(PUBLISH_FILE + '.bak', oldJson); } catch {}
    }
    fs.writeFileSync(PUBLISH_FILE, newJson);
  } catch (e) {}
}

// Snapshot bảng lương đã chốt — lưu để nhân viên xem mà KHÔNG cần tính lại
const SNAPSHOT_FILE = path.join(DATA_DIR, 'salary-snapshots.json');
let SNAPSHOTS = {};
try { SNAPSHOTS = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8')); } catch { SNAPSHOTS = {}; }
function saveSnapshots() {
  try {
    const newJson = JSON.stringify(SNAPSHOTS, null, 0);
    let oldJson = '{}';
    try { oldJson = fs.readFileSync(SNAPSHOT_FILE, 'utf8'); } catch {}
    if (oldJson !== '{}') {
      try { fs.writeFileSync(SNAPSHOT_FILE + '.bak', oldJson); } catch {}
    }
    fs.writeFileSync(SNAPSHOT_FILE, newJson);
  } catch (e) {}
}

// Kiểm tra đã qua ngày 10 của tháng SAU tháng lương chưa
function canPublish(monthStr) {
  // monthStr = 'YYYY-MM' (tháng lương)
  const [y, m] = monthStr.split('-').map(Number);
  // Mốc: ngày 10 của tháng kế tiếp
  const unlock = new Date(y, m, 10); // m vì Date month 0-based → m = tháng kế tiếp
  const now = new Date();
  return now >= unlock;
}

// Gửi 1 tin nhắn Telegram
async function sendTelegram(chatId, text) {
  if (!TELEGRAM_BOT_TOKEN) throw new Error('Chưa cấu hình TELEGRAM_BOT_TOKEN');
  const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
  });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok && j.ok, error: j.description };
}

const fmtVnd = n => (Math.round(Number(n) || 0)).toLocaleString('vi-VN');

// Soạn nội dung lương Marketing cho 1 nhân viên
function buildMktMessage(row, monthStr, extra) {
  const e = extra || {};
  const thuc = (row.luong || 0) + (e.hoaHongLeader || 0) + (e.luongCung || 0) + (e.thuong || 0) - (e.phat || 0) - (e.bhxh || 0);
  let t = `<b>💰 BẢNG LƯƠNG THÁNG ${monthStr}</b>\n`;
  t += `Nhân viên: <b>${row.name}</b>\n`;
  t += `━━━━━━━━━━━━━━\n`;
  t += `Doanh thu: <b>${fmtVnd(row.doanhthu)}</b> đ\n`;
  t += `Chi phí QC: ${fmtVnd(row.chiPhiQC)} đ\n`;
  t += `Giá vốn: ${fmtVnd(row.giaVon)} đ\n`;
  t += `Phí ship: ${fmtVnd(row.phiShip)} đ\n`;
  t += `━━━━━━━━━━━━━━\n`;
  t += `Lương 2%: <b>${fmtVnd(row.luong)}</b> đ\n`;
  if (e.hoaHongLeader) t += `Hoa hồng Leader: ${fmtVnd(e.hoaHongLeader)} đ\n`;
  if (e.luongCung) t += `Lương cứng: ${fmtVnd(e.luongCung)} đ\n`;
  if (e.thuong) t += `Thưởng: ${fmtVnd(e.thuong)} đ\n`;
  if (e.phat) t += `Phạt: -${fmtVnd(e.phat)} đ\n`;
  if (e.bhxh) t += `BHXH: -${fmtVnd(e.bhxh)} đ\n`;
  t += `━━━━━━━━━━━━━━\n`;
  t += `<b>💵 THỰC NHẬN: ${fmtVnd(thuc)} đ</b>`;
  return t;
}

// API công khai lương Marketing: nhận danh sách rows đã tính từ client
app.post('/api/salary/publish', express.json({ limit: '2mb' }), async (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin được công khai lương' });
  const { month, rows } = req.body || {};
  if (!month || !Array.isArray(rows)) return res.json({ ok: false, message: 'Thiếu dữ liệu' });
  if (!canPublish(month)) {
    const [y, m] = month.split('-').map(Number);
    return res.json({ ok: false, message: `Chưa đến hạn công khai. Lương tháng ${month} chỉ gửi được từ ngày 10/${m + 1}/${y} trở đi.` });
  }
  // Lưu snapshot để nhân viên xem trên web (KHÔNG gửi Telegram)
  SNAPSHOTS['mkt-' + month] = { at: new Date().toISOString(), month, type: 'mkt', rows };
  saveSnapshots();
  PUBLISHED['mkt-' + month] = { at: new Date().toISOString(), count: rows.length };
  savePublished();
  let top1 = null;
  try { top1 = await guiDuyetTop1Mkt(month, rows); } catch (e) { top1 = { ok: false, message: e.message }; }
  res.json({ ok: true, count: rows.length, top1 });
});

// Chúc mừng Top 1 Marketing (người dùng yêu cầu 16/12/2026): công khai lương MKT → tạo việc 💰 Thưởng trong Công Việc
// chờ admin / kế toán duyệt; Duyệt → bot Công Việc gửi tin vào nhóm Marketing (cv_nhom_mkt). Top 1 = người có
// "Thưởng Top 1" tự động (lương 2% cao nhất, duy nhất — tinhLuongMKT). Mỗi tháng + NV chỉ 1 việc (motLan, key top1|tháng|tên):
// công khai lại không báo trùng; huỷ việc thì lần công khai sau tạo lại.
async function guiDuyetTop1Mkt(month, rows) {
  const ds = rows.filter(r => r && r.name && r.name !== 'Admin' && +((r.extra || {}).thuongTop1) > 0);
  if (ds.length !== 1) return { ok: false, message: ds.length ? 'Có nhiều người Top 1' : 'Tháng này không có Top 1 (không ai có Thưởng Top 1)' };
  if (typeof global.__cvThuongTao !== 'function') return { ok: false, message: 'Chưa có module Công Việc (OMS)' };
  const r = ds[0], [y, m] = month.split('-').map(Number);
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const nhom = `Chúc mừng <b>${esc(r.name)}</b> đạt top 1 Marketing tháng ${m} ❤️`;
  const ket_qua = `Top 1 Marketing tháng ${m}/${y}: ${r.name}\nLương 2%: ${fmtVnd(r.luong)} đ · Thưởng Top 1: ${fmtVnd(r.extra.thuongTop1)} đ\n\n`
    + `Duyệt → bot Công Việc gửi vào nhóm Marketing:\n"Chúc mừng ${r.name} đạt top 1 Marketing tháng ${m} ❤️"`;
  const cv = await global.__cvThuongTao({ tieu_de: `🏆 Top 1 Marketing tháng ${m}/${y}: ${r.name}`, ket_qua, nhom,
    key: `top1|${month}|${r.name}`, motLan: true, lien_ket: [`${(process.env.PUBLIC_URL || 'https://ads.tdmjsc.com').replace(/\/+$/, '')}/salary.html?month=${month}`] });
  return { ok: true, nv: r.name, id: cv && cv.id, daCo: !!(cv && cv.daCo) };
}

// Soạn nội dung lương PTSP cho 1 người
function buildPtspMessage(row, monthStr) {
  const thuc = (row.hoaHong || 0) + (row.luongCung || 0) + (row.thuong || 0) - (row.phat || 0) - (row.bhxh || 0);
  let t = `<b>💼 BẢNG LƯƠNG PTSP THÁNG ${monthStr}</b>\n`;
  t += `Nhân viên: <b>${row.manager}</b>\n`;
  t += `━━━━━━━━━━━━━━\n`;
  t += `Số SP: ${fmtVnd(row.soSP)} (mới ${fmtVnd(row.soSPmoi)}, cũ ${fmtVnd(row.soSPcu)})\n`;
  t += `Đơn ship: ${fmtVnd(row.soDon)} · SL: ${fmtVnd(row.soLuongSP)}\n`;
  t += `Doanh thu: <b>${fmtVnd(row.doanhThu)}</b> đ\n`;
  t += `Giá vốn: ${fmtVnd(row.giaVon)} đ\n`;
  t += `━━━━━━━━━━━━━━\n`;
  t += `Hoa hồng: <b>${fmtVnd(row.hoaHong)}</b> đ\n`;
  if (row.luongCung) t += `Lương cứng: ${fmtVnd(row.luongCung)} đ\n`;
  if (row.thuong) t += `Thưởng: ${fmtVnd(row.thuong)} đ\n`;
  if (row.phat) t += `Phạt: -${fmtVnd(row.phat)} đ\n`;
  if (row.bhxh) t += `BHXH: -${fmtVnd(row.bhxh)} đ\n`;
  t += `━━━━━━━━━━━━━━\n`;
  t += `<b>💵 THỰC NHẬN: ${fmtVnd(thuc)} đ</b>`;
  return t;
}

// API công khai lương PTSP
app.post('/api/salary-product/publish', express.json({ limit: '2mb' }), async (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin được công khai lương' });
  const { month, rows } = req.body || {};
  if (!month || !Array.isArray(rows)) return res.json({ ok: false, message: 'Thiếu dữ liệu' });
  if (!canPublish(month)) {
    const [y, m] = month.split('-').map(Number);
    return res.json({ ok: false, message: `Chưa đến hạn công khai. Lương tháng ${month} chỉ gửi được từ ngày 10/${m + 1}/${y} trở đi.` });
  }
  // Lưu snapshot để nhân viên xem trên web (KHÔNG gửi Telegram)
  SNAPSHOTS['ptsp-' + month] = { at: new Date().toISOString(), month, type: 'ptsp', rows };
  saveSnapshots();
  PUBLISHED['ptsp-' + month] = { at: new Date().toISOString(), count: rows.length };
  savePublished();
  res.json({ ok: true, count: rows.length });
});

/* ===== API CHO NHÂN VIÊN XEM LƯƠNG ĐÃ CÔNG KHAI (từ snapshot) ===== */
// Trả về danh sách tháng đã công khai mà nhân viên này có dữ liệu
app.get('/api/my-salary/months', (req, res) => {
  const me = req.session.user || {};
  // salaryName = tên để xem LƯƠNG (chỉ của chính mình). Nếu không có thì fallback.
  const myNames = me.salaryName ? [me.salaryName]
    : (me.role === 'product' && me.manager ? [me.manager]
    : (me.employees && me.employees.length ? [me.employees[0]] : []));
  const months = [];
  for (const [key, snap] of Object.entries(SNAPSHOTS)) {
    const isMine = (snap.rows || []).some(r => {
      const n = r.name || r.manager;
      return myNames.includes(n);
    });
    if (isMine) months.push({ key, month: snap.month, type: snap.type, at: snap.at });
  }
  months.sort((a, b) => b.month.localeCompare(a.month));
  res.json({ ok: true, months, myNames });
});

// Trả về bảng lương của chính nhân viên trong 1 tháng đã công khai
app.get('/api/my-salary/detail', (req, res) => {
  const me = req.session.user || {};
  const key = req.query.key || '';
  const snap = SNAPSHOTS[key];
  if (!snap) return res.json({ ok: false, message: 'Chưa có bảng lương công khai cho tháng này' });
  const myNames = me.salaryName ? [me.salaryName]
    : (me.role === 'product' && me.manager ? [me.manager]
    : (me.employees && me.employees.length ? [me.employees[0]] : []));
  // Admin xem được tất cả; nhân viên chỉ thấy dòng của mình
  let rows = snap.rows || [];
  if (me.role !== 'admin') {
    rows = rows.filter(r => myNames.includes(r.name || r.manager));
  }
  res.json({ ok: true, month: snap.month, type: snap.type, at: snap.at, rows });
});

// Xem trạng thái cache Meta (admin) — biết đã cache những khoảng nào
app.get('/api/meta-cache/status', (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ error: 'Chỉ admin' });
  const list = Object.entries(META_CACHE).map(([key, v]) => ({
    range: key, at: v.at, soChienDich: (v.campaigns || []).length,
    daGhim: !!v.pinned, ghimLuc: v.pinnedAt || null, ghimBoi: v.pinnedBy || null,
    tongNganSach: (v.campaigns || []).reduce((s, c) => s + (Number(c.budget) || 0), 0),
  })).sort((a, b) => b.range.localeCompare(a.range));
  res.json({
    ok: true,
    soKhoang: list.length,
    soKhoangDaGhim: list.filter(x => x.daGhim).length,
    list,
  });
});

// Kiểm tra 1 khoảng đã ghim chưa (để dashboard đổi trạng thái nút)
app.get('/api/meta-cache/is-pinned', (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ error: 'Chỉ admin' });
  const key = (req.query.since || '') + '|' + (req.query.until || '');
  const rec = META_CACHE[key];
  res.json({
    ok: true,
    daGhim: !!(rec && rec.pinned),
    coCache: !!rec,
    ghimLuc: rec && rec.pinnedAt || null,
    soChienDich: rec ? (rec.campaigns || []).length : 0,
  });
});

// Xoá cache 1 khoảng hoặc tất cả (admin) — khi muốn lấy lại số liệu mới từ Facebook
app.post('/api/meta-cache/clear', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ error: 'Chỉ admin' });
  const { range, includePinned } = req.body || {};
  const kept = [];
  if (range === 'all') {
    for (const k of Object.keys(META_CACHE)) {
      if (META_CACHE[k].pinned && !includePinned) { kept.push(k); continue; }
      delete META_CACHE[k];
    }
    clearRamCache();
  } else if (range && META_CACHE[range]) {
    if (META_CACHE[range].pinned && !includePinned)
      return res.json({ ok: false, daGhim: true, message: 'Khoảng này đã được ghim. Bỏ ghim trước nếu muốn xoá.' });
    delete META_CACHE[range]; DATA_CACHE.delete(range);
  }
  else if (range) { DATA_CACHE.delete(range); }   // chưa có cache vĩnh viễn nhưng vẫn xoá RAM
  else return res.json({ ok: false, message: 'Không tìm thấy khoảng cần xoá' });
  saveMetaCache();
  res.json({ ok: true, giữ_lại_vì_đã_ghim: kept.length, cac_key_da_ghim: kept });
});

// Nạp lại ngân sách Meta cho 1 khoảng ngày — xoá cache rồi gọi lại Facebook NGAY
// Dùng cho nút "Tải lại cache" ở dashboard: POST /api/meta-cache/reload {since, until}
app.post('/api/meta-cache/reload', express.json(), async (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const { since, until } = req.body || {};
  if (!since || !until) return res.json({ ok: false, message: 'Cần since và until' });
  const key = since + '|' + until;

  // Khoảng ĐÃ GHIM → không nạp lại, giữ nguyên số đã xác nhận
  if (META_CACHE[key] && META_CACHE[key].pinned) {
    const campaigns = META_CACHE[key].campaigns || [];
    return res.json({
      ok: true, since, until, daGhim: true, khongNapLai: true,
      soChienDich: campaigns.length,
      tongNganSach: campaigns.reduce((s, c) => s + (Number(c.budget) || 0), 0),
      message: 'Khoảng này đã được ghim — giữ nguyên số liệu đã xác nhận, không nạp lại từ Facebook.',
    });
  }

  try {
    // Xoá cả 2 tầng cache của khoảng này
    delete META_CACHE[key];
    DATA_CACHE.delete(key);
    // Nạp lại từ Facebook (force = bỏ qua cache)
    const campaigns = await getCampaigns(since, until, { force: true });
    const budget = campaigns.reduce((s, c) => s + (Number(c.budget) || 0), 0);
    saveMetaCache();
    res.json({
      ok: true, since, until,
      soChienDich: campaigns.length,
      tongNganSach: budget,
      daLuuVinhVien: !!META_CACHE[key],
      message: `Đã nạp lại ${campaigns.length} chiến dịch từ Facebook`,
    });
  } catch (e) {
    res.json({ ok: false, message: e.message });
  }
});

/* ═══════════════════════════════════════════════════════════════════
   KẾT QUẢ KINH DOANH (P&L theo tháng)

   Lợi nhuận trước thuế = Tổng doanh thu − Tổng ngân sách − Tổng giá vốn
                          − Tổng phí ship − Tổng lương − Tổng chi phí
   Thuế = 17% × Lợi nhuận trước thuế (chỉ tính khi LNTT > 0)
   Lợi nhuận sau thuế = LNTT − Thuế

   LƯU Ý VỀ "TỔNG NGÂN SÁCH": lấy CHI TIÊU THỰC TẾ trên Meta (đã +11% VAT),
   không phải "ngân sách/ngày" cấu hình trên Facebook. Ngân sách/ngày chỉ là
   mức trần cài đặt, không phải tiền thật đã tiêu → không dùng cho P&L được.

   ⚠ Công thức lương MKT/PTSP dưới đây PHẢI KHỚP với salary.html và
     salary-product.html. Nếu sau này đổi quy tắc lương ở 2 trang đó,
     nhớ sửa cả ở đây.
   ═══════════════════════════════════════════════════════════════════ */

const THUE_SUAT = Number(process.env.THUE_SUAT || 0.17);   // 17% thuế TNDN
const ADS_START = process.env.ADS_START || '2026-06';      // hệ thống ads bắt đầu có dữ liệu từ tháng này; trước đó nhập tay

// Chi phí + lương nhập tay theo tháng
//   { luongSale, luongKeToan, luongKho, chiPhiList:[{ten, soTien}] }
const KQKD_FILE = path.join(DATA_DIR, 'ket-qua-kinh-doanh.json');
let KQKD_MANUAL = {};
try { KQKD_MANUAL = JSON.parse(fs.readFileSync(KQKD_FILE, 'utf8')) || {}; } catch { KQKD_MANUAL = {}; }
function saveKqkd() {
  try { fs.writeFileSync(KQKD_FILE, JSON.stringify(KQKD_MANUAL)); }
  catch (e) { console.error('[SAVE] ket-qua-kinh-doanh lỗi:', e.message); }
}
// Tổng lương từ trang Lương NV Khác (salary-khac.js); lỗi / chưa gắn module → null (KQKD dùng ô nhập tay)
function luongKhacOf(month) {
  try { return global.__salaryKhacTong ? global.__salaryKhacTong(month) : null; }
  catch (e) { console.error('[KQKD] lương NV khác:', e.message); return null; }
}
const KQKD_FIELDS = ['luongSale', 'luongKeToan', 'luongKho', 'tinhDonChuaShip'];

// Lấy bản ghi 1 tháng, tự nâng cấp dữ liệu cũ (chiPhi là 1 số) sang danh sách
function kqkdOf(month) {
  const r = KQKD_MANUAL[month] || (KQKD_MANUAL[month] = {});
  if (!Array.isArray(r.chiPhiList)) {
    r.chiPhiList = (+r.chiPhi) ? [{ ten: 'Chi phí khác', soTien: +r.chiPhi }] : [];
    delete r.chiPhi;
  }
  // Dòng chi phí lưu từ trước chưa có mảng ảnh → bổ sung cho đủ
  r.chiPhiList.forEach(x => { if (!Array.isArray(x.anh)) x.anh = []; });
  return r;
}

/* GET /api/business-result?month=YYYY-MM
   Trả DỮ LIỆU THÔ (báo cáo lương MKT + PTSP + số nhập tay).
   Việc TÍNH LƯƠNG do salary-calc.js làm ở trình duyệt — dùng chung với
   trang Lương MKT / Lương PTSP nên số liệu luôn khớp nhau tuyệt đối.     */
app.get('/api/business-result', async (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const month = req.query.month || new Date().toISOString().slice(0, 7);
  const [y, mo] = month.split('-').map(Number);
  if (!y || !mo) return res.json({ ok: false, message: 'Tháng không hợp lệ' });
  const since = `${y}-${String(mo).padStart(2, '0')}-01`;
  const until = `${y}-${String(mo).padStart(2, '0')}-${String(new Date(y, mo, 0).getDate()).padStart(2, '0')}`;

  // Tháng TRƯỚC khi có hệ thống ads (ads.tdmjsc.com) → không có dữ liệu tự động.
  // Không gọi Sandbox/Meta (nhanh + không lỗi), chỉ trả về số NHẬP TAY đã lưu.
  if (month < ADS_START) {
    return res.json({
      ok: true, month, since, until,
      thueSuat: THUE_SUAT,
      mkt: { rows: [], roster: [], tyLe: 0.02, teamLead: {} }, mktManual: {},
      ptsp: { managers: [] }, ptspManual: {},
      tay: kqkdOf(month),
      manualOnly: true,
      lastUpdated: new Date().toISOString(),
    });
  }

  // Tháng ĐÃ GHIM → trả bản chụp doanh thu / ngân sách / lương đã lưu, không gọi Sandbox/Meta.
  //   Số nhập tay của trang này (chi phí, lương sale/kế toán/kho, tick đơn chưa ship) vẫn đọc mới.
  //   ?boGhim=1 (chỉ để xem thử số mới) → bỏ qua bản ghim, tính lại từ đầu.
  // ?theoNV=1 (trang Lợi nhuận theo NV Marketing) cần số từng NV → luôn tính từ báo cáo lương,
  //   chỉ báo kèm số đã ghim của KQKD (kqkdGhim) để trang so.
  const theoNV = req.query.theoNV === '1';
  let kqkdGhim = null;
  if (req.query.boGhim !== '1') {
    let ghim = null;
    try { ghim = kqkdGhimRead().months[month] || null; }
    catch (e) { console.error('[KQKD-GHIM]', e.message); }
    if (ghim && ghim.so && theoNV) kqkdGhim = { at: ghim.at, by: ghim.by || '', so: ghim.so };
    else if (ghim && ghim.so) {
      return res.json({
        ok: true, month, since, until, thueSuat: THUE_SUAT,
        tay: kqkdOf(month), luongKhac: luongKhacOf(month),
        ghim: { at: ghim.at, by: ghim.by || '', so: ghim.so },
        lastUpdated: ghim.lastUpdated || ghim.at,
      });
    }
  }

  try {
    // Bảng lương MKT / PTSP đã ghim (trang Lương) → dùng luôn, không tính lại
    const [repMKT, repPTSP] = await Promise.all([
      salGhimRep('mkt', since, until) || buildSalaryReport(since, until),
      salGhimRep('ptsp', since, until) || buildPtspReport(since, until, { role: 'admin' }),
    ]);
    if (!repMKT.ok) return res.json({ ok: false, message: 'Lương MKT: ' + (repMKT.message || 'lỗi') });
    if (!repPTSP.ok) return res.json({ ok: false, message: 'Lương PTSP: ' + (repPTSP.message || 'lỗi') });

    res.json({
      ok: true, month, since, until,
      thueSuat: THUE_SUAT,
      mkt: { rows: repMKT.rows, roster: repMKT.roster, tyLe: repMKT.tyLe, teamLead: repMKT.teamLead, ttsp: repMKT.ttsp },
      mktManual: SALARY_MANUAL[month] || {}, mktTtsp: ttspCfgOf(month),
      ptsp: { managers: repPTSP.managers },
      ptspManual: PTSP_MANUAL[month] || {},
      tay: kqkdOf(month), luongKhac: luongKhacOf(month),
      ...(kqkdGhim ? { kqkdGhim } : {}),
      ...(theoNV ? { salGhim: { mkt: !!repMKT.ghim, ptsp: !!repPTSP.ghim } } : {}),
      lastUpdated: new Date().toISOString(),
    });
  } catch (e) {
    const msg = e.name === 'AbortError' ? 'API Sandbox không phản hồi (timeout). Thử lại.' : e.message;
    res.json({ ok: false, month, message: msg });
  }
});

/* Danh sách chi phí: thêm / sửa / xoá
   POST /api/business-result/chi-phi {month, action:'add'|'update'|'delete', index, ten, soTien} */
app.post('/api/business-result/chi-phi', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const { month, action, index, ten, soTien } = req.body || {};
  if (!month) return res.json({ ok: false, message: 'Thiếu tháng' });
  const rec = kqkdOf(month);
  const money = v => parseInt(String(v == null ? '' : v).replace(/[^\d-]/g, ''), 10) || 0;
  const i = Number(index);

  if (action === 'add') {
    const name = String(ten || '').trim();
    if (!name) return res.json({ ok: false, message: 'Nhập tên loại chi phí' });
    rec.chiPhiList.push({ ten: name, soTien: money(soTien) });
  } else if (action === 'update') {
    if (!(i >= 0 && i < rec.chiPhiList.length)) return res.json({ ok: false, message: 'Dòng không tồn tại' });
    if (ten != null) rec.chiPhiList[i].ten = String(ten).trim();
    if (soTien != null) rec.chiPhiList[i].soTien = money(soTien);
  } else if (action === 'delete') {
    if (!(i >= 0 && i < rec.chiPhiList.length)) return res.json({ ok: false, message: 'Dòng không tồn tại' });
    // Xoá luôn các file ảnh giải trình kèm theo dòng này
    (rec.chiPhiList[i].anh || []).forEach(a => xoaFileAnh(a.id));
    rec.chiPhiList.splice(i, 1);
  } else {
    return res.json({ ok: false, message: 'action phải là add / update / delete' });
  }
  saveKqkd();
  res.json({ ok: true, chiPhiList: rec.chiPhiList });
});

/* ── ẢNH GIẢI TRÌNH CHI PHÍ ────────────────────────────────────────
   Kế toán tải ảnh (hoá đơn, bảng kê các khoản con…) đính vào từng dòng chi phí.
   Ảnh lưu thành FILE THẬT trong DATA_DIR/kqkd-anh, chỉ metadata nằm trong JSON.
   Nhận base64 qua JSON để không phải cài thêm thư viện upload.        */
const ANH_DIR = path.join(DATA_DIR, 'kqkd-anh');
try { fs.mkdirSync(ANH_DIR, { recursive: true }); } catch (e) {}

const KIEU_ANH = {                       // chỉ nhận đúng các định dạng ảnh này
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
};
const ANH_MAX = 8 * 1024 * 1024;         // 8 MB / ảnh (sau khi giải mã)
const ANH_MOI_DONG = 12;                 // tối đa 12 ảnh cho 1 dòng chi phí

function duongDanAnh(id) {
  // id có dạng "<uuid>.<ext>" — chặn mọi ký tự lạ để không thoát khỏi thư mục
  if (!/^[a-f0-9-]{36}\.(jpg|png|webp|gif)$/i.test(String(id || ''))) return null;
  return path.join(ANH_DIR, id);
}
function xoaFileAnh(id) {
  const p = duongDanAnh(id);
  if (p) { try { fs.unlinkSync(p); } catch (e) {} }
}

// Tải ảnh lên: POST /api/business-result/chi-phi/anh {month, index, ten, data}
//   data = chuỗi data URL: "data:image/jpeg;base64,...."
app.post('/api/business-result/chi-phi/anh', express.json({ limit: '12mb' }), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const { month, index, ten, data } = req.body || {};
  if (!month) return res.json({ ok: false, message: 'Thiếu tháng' });
  const rec = kqkdOf(month);
  const i = Number(index);
  if (!(i >= 0 && i < rec.chiPhiList.length)) return res.json({ ok: false, message: 'Dòng chi phí không tồn tại' });

  const m = /^data:([\w/+.-]+);base64,(.+)$/s.exec(String(data || ''));
  if (!m) return res.json({ ok: false, message: 'Dữ liệu ảnh không hợp lệ' });
  const mime = m[1].toLowerCase();
  const ext = KIEU_ANH[mime];
  if (!ext) return res.json({ ok: false, message: 'Chỉ nhận ảnh JPG, PNG, WEBP hoặc GIF' });

  let buf;
  try { buf = Buffer.from(m[2], 'base64'); } catch { return res.json({ ok: false, message: 'Ảnh hỏng' }); }
  if (!buf.length) return res.json({ ok: false, message: 'Ảnh rỗng' });
  if (buf.length > ANH_MAX) return res.json({ ok: false, message: `Ảnh quá lớn (tối đa ${ANH_MAX / 1024 / 1024} MB)` });

  const dong = rec.chiPhiList[i];
  if (!Array.isArray(dong.anh)) dong.anh = [];
  if (dong.anh.length >= ANH_MOI_DONG)
    return res.json({ ok: false, message: `Mỗi dòng chi phí tối đa ${ANH_MOI_DONG} ảnh` });

  // Tên file do server sinh — KHÔNG dùng tên người dùng gửi lên (tránh lộ đường dẫn)
  const id = `${crypto.randomUUID()}.${ext}`;
  try { fs.writeFileSync(path.join(ANH_DIR, id), buf); }
  catch (e) { return res.json({ ok: false, message: 'Không lưu được ảnh: ' + e.message }); }

  dong.anh.push({
    id,
    ten: String(ten || 'anh').slice(0, 120),   // tên gốc chỉ để hiển thị
    co: buf.length,
    at: new Date().toISOString(),
    boi: me.user || '',
  });
  saveKqkd();
  res.json({ ok: true, chiPhiList: rec.chiPhiList });
});

// Xoá 1 ảnh: POST /api/business-result/chi-phi/anh/xoa {month, index, anhId}
app.post('/api/business-result/chi-phi/anh/xoa', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const { month, index, anhId } = req.body || {};
  if (!month) return res.json({ ok: false, message: 'Thiếu tháng' });
  const rec = kqkdOf(month);
  const i = Number(index);
  if (!(i >= 0 && i < rec.chiPhiList.length)) return res.json({ ok: false, message: 'Dòng chi phí không tồn tại' });
  const dong = rec.chiPhiList[i];
  const k = (dong.anh || []).findIndex(a => a.id === anhId);
  if (k < 0) return res.json({ ok: false, message: 'Không tìm thấy ảnh' });
  xoaFileAnh(anhId);
  dong.anh.splice(k, 1);
  saveKqkd();
  res.json({ ok: true, chiPhiList: rec.chiPhiList });
});

// Xem ảnh: GET /api/business-result/anh/<id>
app.get('/api/business-result/anh/:id', (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).send('Chỉ admin');
  const p = duongDanAnh(req.params.id);
  if (!p || !fs.existsSync(p)) return res.status(404).send('Không tìm thấy ảnh');
  const ext = path.extname(p).slice(1).toLowerCase();
  const mime = Object.keys(KIEU_ANH).find(k => KIEU_ANH[k] === ext) || 'application/octet-stream';
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');   // trình duyệt không đoán kiểu file
  fs.createReadStream(p).pipe(res);
});

// Lưu số nhập tay: POST /api/business-result/manual {month, field, value}
app.post('/api/business-result/manual', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const { month, field, value } = req.body || {};
  if (!month || !KQKD_FIELDS.includes(field))
    return res.json({ ok: false, message: 'Thiếu tháng hoặc field không hợp lệ' });
  const rec = kqkdOf(month);
  rec[field] = parseInt(String(value == null ? '' : value).replace(/[^\d-]/g, ''), 10) || 0;
  saveKqkd();
  res.json({ ok: true, month, data: rec });
});

app.get('/api/business-result/manual', (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  res.json({ ok: true, data: kqkdOf(req.query.month || '') });
});

/* Nhập tay TOÀN BỘ số liệu cho tháng CŨ (trước khi có hệ thống ads).
   Lưu cùng file ket-qua-kinh-doanh.json trong DATA_DIR (bền, mọi máy đều thấy).
   POST /api/business-result/manual-pnl {month, doanhThu, nganSach, giaVon, phiShip, luong, chiPhi} */
app.post('/api/business-result/manual-pnl', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const b = req.body || {};
  const month = String(b.month || '');
  if (!/^\d{4}-\d{2}$/.test(month)) return res.json({ ok: false, message: 'Tháng không hợp lệ' });
  if (month >= ADS_START)
    return res.json({ ok: false, message: `Chỉ nhập tay cho tháng trước ${ADS_START}. Các tháng từ ${ADS_START} lấy tự động từ hệ thống ads.` });
  const money = v => parseInt(String(v == null ? '' : v).replace(/[^\d-]/g, ''), 10) || 0;
  const rec = kqkdOf(month);
  rec.mDoanhThu = money(b.doanhThu);
  rec.mNganSach = money(b.nganSach);
  rec.mGiaVon   = money(b.giaVon);
  rec.mPhiShip  = money(b.phiShip);
  rec.mLuong    = money(b.luong);
  rec.mChiPhi   = money(b.chiPhi);
  rec.manual    = true;
  rec.manualAt  = new Date().toISOString();
  rec.manualBy  = me.user || '';
  saveKqkd();
  res.json({ ok: true, month, data: rec });
});

/* ── GHIM THÁNG (Kết quả kinh doanh) ────────────────────────────────
   Admin bấm "Ghim tháng" → lưu CÁC SỐ CUỐI phần tự động đang hiện (doanh thu tổng + phần đơn chưa
   ship, ngân sách Meta, giá vốn, phí sàn, lương MKT / Admin / PTSP; ~1 KB/tháng). Lần sau
   /api/business-result trả luôn các số này (không gọi Sandbox/Meta, hiện ngay; sửa công thức
   lương sau này cũng không đổi số đã ghim). Bỏ ghim mới tính lại. Kế toán (khongBoGhim) ghim
   được nhưng không bỏ ghim được. Lưu DATA_DIR/kqkd-ghim.json theo cách nhiều tiến trình (đọc file
   mới nhất → sửa theo tháng → ghi file tạm rồi đổi tên; bản trước sang .bak; file chính hỏng thì
   đọc .bak, cả hai hỏng thì từ chối ghi để không xoá mất các tháng đã ghim).                    */
const KQKD_GHIM_FILE = path.join(DATA_DIR, 'kqkd-ghim.json');
const KQKD_GHIM_BAK = KQKD_GHIM_FILE + '.bak';
const kqkdGhimParse = f => { const o = JSON.parse(fs.readFileSync(f, 'utf8')); if (!o || typeof o.months !== 'object') throw new Error('sai cấu trúc'); return o; };
function kqkdGhimRead() {
  try { return kqkdGhimParse(KQKD_GHIM_FILE); } catch (e) {
    if (!fs.existsSync(KQKD_GHIM_FILE) && !fs.existsSync(KQKD_GHIM_BAK)) return { months: {} };
    try { return kqkdGhimParse(KQKD_GHIM_BAK); } catch { throw new Error('File ghim KQKD hỏng (' + e.message + ')'); }
  }
}
function kqkdGhimCommit(fn) {
  const s = kqkdGhimRead();
  if (fn(s) === false) return s;
  try { kqkdGhimParse(KQKD_GHIM_FILE); fs.copyFileSync(KQKD_GHIM_FILE, KQKD_GHIM_BAK); } catch {}
  const tmp = KQKD_GHIM_FILE + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  fs.renameSync(tmp, KQKD_GHIM_FILE);
  return s;
}
try { kqkdGhimParse(KQKD_GHIM_FILE); } catch (e) {        // khởi động: file chính hỏng → khôi phục .bak
  if (fs.existsSync(KQKD_GHIM_FILE)) {
    try { kqkdGhimParse(KQKD_GHIM_BAK); fs.copyFileSync(KQKD_GHIM_BAK, KQKD_GHIM_FILE); console.error('[KQKD-GHIM] file lỗi → khôi phục từ .bak'); }
    catch { console.error('[KQKD-GHIM] file lỗi và không có .bak đọc được'); }
  }
}

/* POST /api/business-result/ghim {month, action:'ghim'|'bo', so, lastUpdated}
   so = các số cuối trình duyệt đang hiện (soTuDong trong ket-qua-kinh-doanh.html). */
const KQKD_SO = ['doanhThuTong', 'doanhThuChuaShip', 'nganSach', 'giaVon', 'phiSan', 'luongMkt', 'luongMktAdmin', 'luongPtsp'];
app.post('/api/business-result/ghim', (req, res) => {
  const me = req.session.user || {};
  if (me.role !== 'admin') return res.status(403).json({ ok: false, message: 'Chỉ admin' });
  const { month, action, so, lastUpdated } = req.body || {};
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) return res.json({ ok: false, message: 'Tháng không hợp lệ' });
  try {
    if (action === 'bo') {
      if (me.khongBoGhim) return res.json({ ok: false, message: 'Bạn không có quyền bỏ ghim tháng đã chốt số liệu.' });
      kqkdGhimCommit(s => { if (!s.months[month]) return false; delete s.months[month]; });
      return res.json({ ok: true, month, daGhim: false });
    }
    if (action !== 'ghim') return res.json({ ok: false, message: 'action phải là ghim / bo' });
    if (month < ADS_START) return res.json({ ok: false, message: `Tháng trước ${ADS_START} là số nhập tay, không cần ghim.` });
    if (!so || typeof so !== 'object') return res.json({ ok: false, message: 'Thiếu số liệu để ghim — bấm Xem rồi ghim lại.' });
    const sach = {};
    for (const k of KQKD_SO) {
      const v = Number(so[k]);
      if (!Number.isFinite(v)) return res.json({ ok: false, message: 'Số liệu không hợp lệ (' + k + ') — bấm Xem rồi ghim lại.' });
      sach[k] = Math.round(v);
    }
    const at = new Date().toISOString();
    const rec = { so: sach, at, by: me.user || '', lastUpdated: String(lastUpdated || at).slice(0, 40) };
    kqkdGhimCommit(s => { s.months[month] = rec; });
    res.json({ ok: true, month, daGhim: true, ghim: { at, by: rec.by, so: sach } });
  } catch (e) {
    res.json({ ok: false, message: e.message });
  }
});

/* =========================================================================
   DÒNG TIỀN — KIỂM TRA SỰ THAY ĐỔI VỀ TIỀN MẶT (nhập tay 100%)
   Ba nhóm: Tiền mặt, Tiền hàng, Các tiền khác. Mỗi nhóm là danh sách khoản
   { ten, soTien }. Lưu theo TỪNG NGÀY (YYYY-MM-DD) trong dong-tien.json.
   → 1 tháng có thể kiểm tra nhiều lần: mỗi ngày là một "ảnh chụp" riêng.
   → Bảng so sánh tính biến động giữa các LẦN NHẬP (ngày) liền kề nhau.
   CHỈ admin thật xem được (middleware phía trên đã chặn kế toán).
   ========================================================================= */
const CASHFLOW_FILE = path.join(DATA_DIR, 'dong-tien.json');
let CASHFLOW = {};
try { CASHFLOW = JSON.parse(fs.readFileSync(CASHFLOW_FILE, 'utf8')) || {}; } catch { CASHFLOW = {}; }
function saveCashflow() {
  try { fs.writeFileSync(CASHFLOW_FILE, JSON.stringify(CASHFLOW)); }
  catch (e) { console.error('[SAVE] dong-tien lỗi:', e.message); }
}
const CF_GROUPS = ['tienMat', 'tienHang', 'tienKhac'];
const cfMoney = v => parseInt(String(v == null ? '' : v).replace(/[^\d-]/g, ''), 10) || 0;
const laAdminThat = me => !!(me && me.role === 'admin' && !me.khongBoGhim);
const laNgay = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

// Lấy bản ghi 1 ngày, tự bảo đảm đủ 3 nhóm dạng mảng
function cashOf(date) {
  const r = CASHFLOW[date] || (CASHFLOW[date] = {});
  for (const g of CF_GROUPS) if (!Array.isArray(r[g])) r[g] = [];
  if (typeof r.ghiChu !== 'string') r.ghiChu = '';
  return r;
}
// Bản ghi có dữ liệu thực (ít nhất 1 khoản) hay chưa
function cashHasData(rec) {
  return CF_GROUPS.some(g => Array.isArray(rec[g]) && rec[g].length > 0);
}
// Tổng từng nhóm + tổng cộng của 1 bản ghi
function cashTotals(rec) {
  const t = {};
  let tong = 0;
  for (const g of CF_GROUPS) {
    const s = (rec[g] || []).reduce((a, x) => a + cfMoney(x.soTien), 0);
    t[g] = s; tong += s;
  }
  t.tong = tong;
  return t;
}
// Ngày nhập GẦN NHẤT TRƯỚC ngày đang xem (có dữ liệu) — để so sánh biến động.
function prevDateWithData(date) {
  const keys = Object.keys(CASHFLOW)
    .filter(k => laNgay(k) && k < date && cashHasData(CASHFLOW[k]));
  keys.sort();
  return keys.length ? keys[keys.length - 1] : '';
}

/* GET /api/cash-flow?date=YYYY-MM-DD → số liệu 1 ngày + tổng + so với lần nhập trước */
app.get('/api/cash-flow', (req, res) => {
  const me = req.session.user || {};
  if (!laAdminThat(me)) return res.status(403).json({ ok: false, message: 'Chỉ quản trị viên' });
  const date = req.query.date || new Date().toISOString().slice(0, 10);
  if (!laNgay(date)) return res.json({ ok: false, message: 'Ngày không hợp lệ' });
  const rec = cashOf(date);
  const pd = prevDateWithData(date);
  const prevRec = pd ? cashOf(pd) : null;
  const totals = cashTotals(rec);
  const prevTotals = prevRec ? cashTotals(prevRec) : null;
  const delta = {};
  for (const k of [...CF_GROUPS, 'tong']) delta[k] = totals[k] - (prevTotals ? prevTotals[k] : 0);
  res.json({
    ok: true, date, prevDate: pd,
    data: { tienMat: rec.tienMat, tienHang: rec.tienHang, tienKhac: rec.tienKhac, ghiChu: rec.ghiChu },
    totals, prevTotals, delta, coPrev: !!prevRec,
  });
});

/* GET /api/cash-flow/compare → tổng theo từng NGÀY (đã có dữ liệu) để dựng bảng so sánh */
app.get('/api/cash-flow/compare', (req, res) => {
  const me = req.session.user || {};
  if (!laAdminThat(me)) return res.status(403).json({ ok: false, message: 'Chỉ quản trị viên' });
  const dates = Object.keys(CASHFLOW).filter(d => laNgay(d)).sort();
  const rows = dates.map(d => {
    const t = cashTotals(cashOf(d));
    return { date: d, tienMat: t.tienMat, tienHang: t.tienHang, tienKhac: t.tienKhac, tong: t.tong };
  }).filter(r => r.tienMat || r.tienHang || r.tienKhac); // bỏ ngày rỗng
  res.json({ ok: true, rows });
});

/* Thêm / sửa / xoá 1 khoản trong 1 nhóm
   POST /api/cash-flow/item {date, group, action:'add'|'update'|'delete', index, ten, soTien} */
app.post('/api/cash-flow/item', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (!laAdminThat(me)) return res.status(403).json({ ok: false, message: 'Chỉ quản trị viên' });
  const { date, group, action, index, ten, soTien } = req.body || {};
  if (!laNgay(date)) return res.json({ ok: false, message: 'Ngày không hợp lệ' });
  if (!CF_GROUPS.includes(group)) return res.json({ ok: false, message: 'Nhóm không hợp lệ' });
  const rec = cashOf(date);
  const list = rec[group];
  const i = Number(index);

  if (action === 'add') {
    list.push({ ten: String(ten || '').trim() || 'Khoản mới', soTien: cfMoney(soTien) });
  } else if (action === 'update') {
    if (!(i >= 0 && i < list.length)) return res.json({ ok: false, message: 'Dòng không tồn tại' });
    if (ten != null) list[i].ten = String(ten).trim();
    if (soTien != null) list[i].soTien = cfMoney(soTien);
  } else if (action === 'delete') {
    if (!(i >= 0 && i < list.length)) return res.json({ ok: false, message: 'Dòng không tồn tại' });
    list.splice(i, 1);
  } else {
    return res.json({ ok: false, message: 'action phải là add / update / delete' });
  }
  rec.at = new Date().toISOString();
  rec.by = me.user || '';
  saveCashflow();
  res.json({ ok: true, group, list, totals: cashTotals(rec) });
});

/* Ghi chú ngày: POST /api/cash-flow/note {date, ghiChu} */
app.post('/api/cash-flow/note', express.json(), (req, res) => {
  const me = req.session.user || {};
  if (!laAdminThat(me)) return res.status(403).json({ ok: false, message: 'Chỉ quản trị viên' });
  const { date, ghiChu } = req.body || {};
  if (!laNgay(date)) return res.json({ ok: false, message: 'Ngày không hợp lệ' });
  const rec = cashOf(date);
  rec.ghiChu = String(ghiChu || '').slice(0, 2000);
  saveCashflow();
  res.json({ ok: true });
});

// ===================================================================
//  MODULE TỒN KHO (MISA AMIS) — lỗi ở đây KHÔNG làm sập app chính
// ===================================================================
(async () => {
  try {
    const { mountTonKho } = await import('./tonkho.js');
    mountTonKho(app, { express, DATA_DIR, fetchWithTimeout });
  } catch (e) {
    console.error('[TONKHO] KHÔNG gắn được module (app chính vẫn chạy bình thường):', e.message);
  }
  // LƯƠNG NV KHÁC (sale, kho, kế toán) — nhập tay (xem salary-khac.js)
  try {
    const { mountSalaryKhac } = await import('./salary-khac.js');
    mountSalaryKhac(app, { express, DATA_DIR });
  } catch (e) {
    console.error('[LUONG-KHAC] KHÔNG gắn được module (app chính vẫn chạy bình thường):', e.message);
  }
  // SỔ QUỸ TIỀN MẶT — thu / chi nhập tay (xem thu-chi.js)
  try {
    const { mountThuChi } = await import('./thu-chi.js');
    mountThuChi(app, { express, DATA_DIR });
  } catch (e) {
    console.error('[THUCHI] KHÔNG gắn được module (app chính vẫn chạy bình thường):', e.message);
  }
  // THƯỞNG MARKETING tự động (thưởng tuần, thưởng nóng SP mới, Daily Deals, mốc đơn chốt) — xem thuong-mkt.js
  try {
    const { mountThuongMkt } = await import('./thuong-mkt.js');
    mountThuongMkt(app, { express, DATA_DIR, nt: _nt,
      // Số trang Marketing của 1 ngày; full = chi tiêu Meta đọc đủ mọi TK + Sandbox nhận "không giới hạn ngày chốt"
      layNgay: async (d, o = {}) => {
        const raw = await marketingRowsRaw(d, d, { bg: !!o.bg });
        if (!raw.ok) throw new Error(raw.message || 'Lỗi báo cáo Sandbox');
        return { full: !!cachedCampaigns(d, d) && !!raw.rp.khongGioiHan,
          rows: raw.rows.map(r => ({ nv: r.name, id: r.id || null, contact: +r.contact || 0, tongDon: +r.tongDon || 0,
            chot: +r.chot || 0, doanhThu: Math.round(+r.doanhthu || 0), chiTieu: Math.round(+r.chiTieu || 0),
            chiTieuGoc: Math.round((+r.chiTieu || 0) / (1 + QC_TAX)) })) };
      },
      laySpNgay: thuongSpNgay,
      laySpMoi: async tu => (typeof global.__omsSpTheoNgayDang === 'function' ? global.__omsSpTheoNgayDang(tu) : []),
      // Đơn Thái đã chốt theo ngày × NV (mốc đơn chốt / ngày); chưa có module Thái → không cộng
      layThaiChot: async (tu, den) => (typeof global.__thaiChotTheoNgay === 'function' ? global.__thaiChotTheoNgay(tu, den) : null),
    });
  } catch (e) {
    console.error('[THUONG-MKT] KHÔNG gắn được module (app chính vẫn chạy bình thường):', e.message);
  }
  // THƯỞNG SẢN PHẨM cho PTSP (mốc đơn / ngày của từng SP + số SP đạt mức trong tháng) — xem thuong-sp.js
  try {
    const { mountThuongSp } = await import('./thuong-sp.js');
    mountThuongSp(app, { express, DATA_DIR, nt: _nt,
      // Số đơn từng SP trong 1 ngày, như trang Sản phẩm: báo cáo SP Sandbox + đơn OMS chi nhánh được tick.
      // full = đọc được OMS (không có module OMS thì coi như đủ)
      layNgay: async d => {
        const owners = await loadOwners(false);
        const rp = await sandboxProductReport(d, d);
        if (!(rp.json && (rp.json.success ?? rp.json.Success))) throw new Error((rp.json && (rp.json.message || rp.json.Message)) || 'Lỗi báo cáo sản phẩm Sandbox');
        const rows = mapProductReport(rp.json, owners).map(r => ({ sp: r.product, ql: r.manager, contact: +r.contact || 0, chot: +r.chot || 0 }));
        let oms = null, full = typeof global.__omsContactsByProduct !== 'function';
        try { oms = await omsContacts(d, d, rows.map(r => r.sp)); if (oms) full = true; } catch (e) { full = false; }
        if (oms) {
          for (const r of rows) { const o = oms.by[r.sp]; if (o) { r.contact += o.contact; r.chot += o.chot; } }
          for (const [name, o] of Object.entries(oms.extra)) { const own = owners[normProd(name)]; rows.push({ sp: name, ql: own ? own.manager : '', contact: o.contact, chot: o.chot }); }
        }
        return { full, rows: rows.filter(r => r.sp && (r.contact || r.chot)) };
      },
      // Đơn Thái theo SP: mã mẫu đơn Thái → "Mã SP Thái" ở danh sách SP (như giá vốn Thái); mã chưa khai → dòng tên = mã
      layThai: async (tu, den) => {
        if (typeof global.__thaiDonTheoMaSp !== 'function') return null;
        const [owners, x] = await Promise.all([loadOwners(false), global.__thaiDonTheoMaSp(tu, den)]);
        const theoMa = {};
        for (const o of Object.values(owners)) if (o.maSPThai) theoMa[o.maSPThai] = o;
        const out = {};
        for (const [d, m] of Object.entries(x || {}))
          out[d] = Object.entries(m).map(([ma, v]) => { const o = theoMa[ma]; return { sp: o ? o.productRaw : ma, ql: o ? o.manager || '' : '', contact: v.contact, chot: v.chot }; });
        return out;
      },
      // Quản lý hiện tại của SP (danh sách SP); tên không khớp thẳng thì ghép gần đúng như Lương PTSP
      layQl: async () => {
        const owners = await loadOwners(false);
        const { matchName } = sbMatcher(Object.values(owners).map(o => o.productRaw));
        return ten => { const o = owners[normProd(ten)] || owners[normProd(matchName(ten) || '')]; return o ? o.manager || '' : ''; };
      },
    });
  } catch (e) {
    console.error('[THUONG-SP] KHÔNG gắn được module (app chính vẫn chạy bình thường):', e.message);
  }
  // GIAO SẢN PHẨM MỚI PTSP → MARKETING, phạt khi quá hạn chưa chạy quảng cáo (xem giao-viec.js)
  try {
    const { mountGiaoViec } = await import('./giao-viec.js');
    mountGiaoViec(app, { express, DATA_DIR, nt: _nt, linkNorm: _linkNorm, pathOf: _pathOf, callG: _callG,
      // Dữ liệu Ads 1 ngày; complete = đã nạp đủ mọi tài khoản (có trong cache) → mới được dùng để phạt
      getCampaignsDay: async d => { const camps = await getCampaigns(d, d, { bg: true }); return { camps: camps || [], complete: !!cachedCampaigns(d, d) }; },
      listMkt: () => { refreshEmployees(); return EMPLOYEES.filter(e => e.active !== false).map(e => e.full); },
      // Tài khoản Dashboard của NV marketing + lead có NV đó trong team (không admin / kế toán / tài khoản chỉ xem)
      loginsOfNV: nvs => USERS.filter(u => u.role === 'viewer' && !u.chiXem && !u.khongBoGhim)
        .filter(u => ((employeesOfLogin(u.user) || {}).employees || []).some(n => nvs.includes(n))).map(u => u.user) });
  } catch (e) {
    console.error('[GIAOVIEC] KHÔNG gắn được module (app chính vẫn chạy bình thường):', e.message);
  }
  // BOT TELEGRAM NHÓM KHO — gửi thông báo vào nhóm nhân viên kho (xem telegram-kho.js)
  try {
    const { mountKhoBot } = await import('./telegram-kho.js');
    mountKhoBot(app, { express, DATA_DIR, fetchWithTimeout });
  } catch (e) {
    console.error('[KHOBOT] KHÔNG gắn được module (app chính vẫn chạy bình thường):', e.message);
  }
  // ĐƠN LỖI SHOPEE/TIKTOK TRÊN SANDBOX → nhắn bot nhóm kho (xem don-loi-san.js)
  try {
    const { mountDonLoiSan } = await import('./don-loi-san.js');
    mountDonLoiSan(app, { DATA_DIR, fetchWithTimeout });
  } catch (e) {
    console.error('[DONLOI] KHÔNG gắn được module (app chính vẫn chạy bình thường):', e.message);
  }
  // BOT TELEGRAM "CHAT ALL" — gõ @all trong nhóm để nhắc tên mọi người (xem telegram-all.js)
  try {
    const { mountTgAll } = await import('./telegram-all.js');
    mountTgAll(app, { express, DATA_DIR, fetchWithTimeout });
  } catch (e) {
    console.error('[TGALL] KHÔNG gắn được module (app chính vẫn chạy bình thường):', e.message);
  }
  // BOT TELEGRAM CẢNH BÁO CAMP ĐẮT + tắt/bật/đổi ngân sách từ Telegram (xem ads-alert.js)
  try {
    const { mountAdsAlert } = await import('./ads-alert.js');
    const tokenForAcc = acc => (SOURCES.find(s => s.accounts.includes(String(acc))) || {}).token || '';
    tokenForAcc.sources = () => SOURCES;
    mountAdsAlert(app, { express, DATA_DIR, fetchWithTimeout, getCampaigns, fbGet: fb,
      fbPost: async (...a) => { const r = await fbPost(...a); markAdsChanged(); return r; },   // trang Ads thấy ngay thay đổi
      tokenForAcc, employeesOfLogin, detectEmployee, adCreativeHist,
      accountName: acc => ACCOUNT_NAMES[acc] || `TK ${acc}` });
  } catch (e) {
    console.error('[ADSALERT] KHÔNG gắn được module (app chính vẫn chạy bình thường):', e.message);
  }
})();

/* ===================== SAO LƯU DỮ LIỆU VÀO CHỖ HOSTINGER CÓ BACKUP =====================
   Backup hằng ngày của Hostinger chỉ chụp thư mục domains/, KHÔNG có DATA_DIR (/home/…/data) → từng mất dữ liệu
   Tên xuất HĐ (10/2026) mà không có bản nào để khôi phục. Mỗi 6 giờ chép các file .json (+ .bak) trong DATA_DIR
   sang domains/ads.tdmjsc.com/data-backup/YYYY-MM-DD/ (ngoài nodejs/ nên deploy không đụng, ngoài public_html
   và public/ nên không ai tải được qua web), giữ 14 ngày. Có chứa cookie/token → thư mục 700, file 600.
   Khôi phục: chép file từ bản backup Hostinger của ngày cần về DATA_DIR rồi restart app. */
const DATA_BACKUP_DIR = process.env.DATA_BACKUP_DIR || path.join(__dirname, '..', 'data-backup');
function backupDataDir() {
  try {
    const day = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10); // ngày giờ VN
    const dest = path.join(DATA_BACKUP_DIR, day);
    fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
    fs.chmodSync(DATA_BACKUP_DIR, 0o700);
    let n = 0;
    for (const f of fs.readdirSync(DATA_DIR)) {
      if (!/\.(json|bak)$/.test(f)) continue;
      const src = path.join(DATA_DIR, f);
      if (!fs.statSync(src).isFile()) continue;
      fs.copyFileSync(src, path.join(dest, f)); fs.chmodSync(path.join(dest, f), 0o600); n++;
    }
    const days = fs.readdirSync(DATA_BACKUP_DIR).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    for (const d of days.slice(0, Math.max(0, days.length - 14))) fs.rmSync(path.join(DATA_BACKUP_DIR, d), { recursive: true, force: true });
    console.log(`[DATA-BACKUP] ${n} file → ${dest}`);
  } catch (e) { console.error('[DATA-BACKUP] lỗi:', e.message); }
}
setTimeout(backupDataDir, 60e3).unref?.();
setInterval(backupDataDir, 6 * 3600e3).unref?.();

app.use(express.static(path.join(__dirname, 'public')));
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Đang chạy: http://localhost:${PORT}`));
