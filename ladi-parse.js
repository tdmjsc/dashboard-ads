// =====================================================================
//  Đọc thông tin sản phẩm từ trang Ladipage (người dùng yêu cầu 7/12/2026: SP mini app Zalo lấy tên / mô tả / ảnh
//  từ Ladipage đã đăng ký thay vì nhập tay). Hàm thuần: nhận HTML, trả { tieu_de, mo_ta, anh[], doan[] }.
//  Ladipage xuất bản: ảnh là background-image trong CSS theo id phần tử (#IMAGE12 > .ladi-image > .ladi-image-background
//  { background-image: url("https://w.ladicdn.com/s750x650/<shop>/<file>") }), chữ ở .ladi-headline / .ladi-paragraph /
//  .ladi-list-paragraph, kèm og:title / og:description / og:image. Chưa đối chiếu với trang Ladipage thật của shop
//  (máy dev không vào được) — cấu trúc theo trang Ladipage xuất bản thông thường.
// =====================================================================

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export function decode(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+|#39);/gi, (m, k) => ENT[k.toLowerCase()] ?? m);
}
const textOf = h => decode(String(h || '')
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n').replace(/<li[^>]*>/gi, '• ')
  .replace(/<[^>]+>/g, '')).replace(/[ \t ]+/g, ' ').replace(/\n\s*/g, '\n').trim();

function meta(html, key) {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*>`, 'i');
  const tag = html.match(re)?.[0];
  return tag ? decode(tag.match(/content=["']([^"']*)["']/i)?.[1] || '').trim() : '';
}

// Khoá so trùng ảnh: bỏ tiền tố cỡ của ladicdn (/s750x650/), query, giao thức
export const imgKey = u => String(u).replace(/^https?:/, '').replace(/\/s\d+x\d+\//, '/').replace(/[?#].*$/, '').toLowerCase();
// Cỡ hiển thị từ tiền tố ladicdn (s750x650) — không có thì null
export const imgSize = u => { const m = String(u).match(/\/s(\d+)x(\d+)\//); return m ? [Number(m[1]), Number(m[2])] : null; };

const BAD_IMG = /(\.svg|\.ico)(\?|$)|favicon|icon[-_]|[-_]icon|logo|sprite|loading|pixel|1x1|facebook\.com\/tr/i;
// Dòng chữ không phải mô tả SP: form đặt hàng, chân trang, đếm ngược…
const BAD_TXT = /đặt hàng|đặt mua|mua ngay|họ (và )?tên|số điện thoại|nhập (sđt|số)|địa chỉ nhận|hotline|bản quyền|copyright|©|chính sách|liên hệ|giờ.*phút.*giây|còn lại \d|đã bán|ngày\s*:|^\d+$/i;

function absUrl(u, base) {
  u = decode(String(u || '').trim().replace(/^["']|["']$/g, ''));
  if (!u || u.startsWith('data:')) return '';
  if (u.startsWith('//')) return 'https:' + u;
  try { return new URL(u, base || undefined).href; } catch { return /^https?:\/\//i.test(u) ? u : ''; }
}

export function ladiParse(html, baseUrl = '') {
  html = String(html || '');
  const bi = html.search(/<body/i);
  const body = bi >= 0 ? html.slice(bi) : html;
  const tieuDe = meta(html, 'og:title') || decode(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').trim();
  const moTaMeta = meta(html, 'og:description') || meta(html, 'description');

  // ---- Ảnh: (vị trí trong trang, url) ----
  const cands = [];
  const add = (u, pos, src) => { const a = absUrl(u, baseUrl); if (a && /^https?:/i.test(a)) cands.push({ u: a, pos, src }); };
  const og = meta(html, 'og:image'); if (og) add(og, -1, 'og');
  // CSS: #ID ... { ... url(...) } → vị trí = chỗ id="ID" trong thân trang
  const cssRe = /#([A-Za-z0-9_-]+)[^{}]*\{[^{}]*?url\(\s*(["']?)([^"')]+)\2\s*\)/g;
  for (let m; (m = cssRe.exec(html));) {
    const at = body.indexOf(`id="${m[1]}"`);
    add(m[3], at >= 0 ? at : 1e9 + m.index, 'css');
  }
  const imgRe = /<img\b[^>]*?\s(?:data-src|src)=["']([^"']+)["'][^>]*>/gi;
  for (let m; (m = imgRe.exec(body));) add(m[1], m.index, 'img');
  const bgRe = /style=["'][^"']*background(?:-image)?:[^"']*url\(\s*(?:&quot;|["'])?([^"')&]+)/gi;
  for (let m; (m = bgRe.exec(body));) add(m[1], m.index, 'style');
  const dataRe = /data-(?:src|bg|image|original)=["'](https?:\/\/[^"']+\.(?:jpe?g|png|webp)[^"']*)["']/gi;
  for (let m; (m = dataRe.exec(body));) add(m[1], m.index, 'data');

  const best = new Map(); // khoá → { u, pos, w }
  for (const c of cands) {
    if (BAD_IMG.test(c.u) || !/\.(jpe?g|png|webp|gif)(\?|$)/i.test(c.u) && !/ladicdn|cdn/i.test(c.u)) continue;
    const sz = imgSize(c.u);
    if (sz && (sz[0] < 200 || sz[1] < 200)) continue; // icon, nút
    const k = imgKey(c.u), w = sz ? sz[0] * sz[1] : 0, old = best.get(k);
    if (!old) best.set(k, { u: c.u, pos: c.pos, w });
    else { if (w > old.w) { old.u = c.u; old.w = w; } old.pos = Math.min(old.pos, c.pos); }
  }
  const anh = [...best.values()].sort((a, b) => a.pos - b.pos).map(x => x.u).slice(0, 30);

  // ---- Chữ: tiêu đề / đoạn văn theo thứ tự trong trang ----
  const doan = [], seen = new Set();
  const txtRe = /<(h[1-6]|p|div)\b[^>]*class=["'][^"']*\bladi-(headline|paragraph|list-paragraph)\b[^"']*["'][^>]*>([\s\S]*?)<\/\1>/gi;
  for (let m; (m = txtRe.exec(body));) {
    const t = textOf(m[3]);
    const k = t.toLowerCase();
    if (t.length < 4 || seen.has(k) || BAD_TXT.test(t)) continue;
    seen.add(k); doan.push(t);
  }
  return { tieu_de: tieuDe, mo_ta_meta: moTaMeta, anh, doan };
}

// Mô tả gợi ý: og:description + các đoạn văn đầu (bỏ đoạn quá ngắn), tối đa ~1500 ký tự
export function moTaGoiY(r, max = 1500) {
  const parts = [];
  if (r.mo_ta_meta) parts.push(r.mo_ta_meta);
  for (const d of r.doan) {
    if (d.length < 15 || parts.some(p => p.toLowerCase().includes(d.toLowerCase()))) continue;
    if (parts.join('\n\n').length + d.length > max) break;
    parts.push(d);
  }
  return parts.join('\n\n').slice(0, max);
}

// Link đăng ký → URL tải được (url_pattern có thể thiếu https://)
export function pageUrl(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  const u = /^https?:\/\//i.test(s) ? s : 'https://' + s.replace(/^\/+/, '');
  try {
    const x = new URL(u);
    // Chỉ tên miền công khai (admin bấm, nhưng không để máy chủ gọi vào mạng nội bộ)
    if (!/\./.test(x.hostname) || /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/.test(x.hostname)) return '';
    return x.href;
  } catch { return ''; }
}
