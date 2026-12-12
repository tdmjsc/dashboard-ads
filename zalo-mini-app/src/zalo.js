// Gọi máy chủ OMS + Zalo SDK. Ngoài Zalo (trình duyệt máy tính khi `npm start`) các hàm SDK báo lỗi → bỏ qua.
import {
  getAccessToken, getUserInfo, getPhoneNumber, followOA, openChat, openProfile, openOutApp, openWebview, openPhone, getRouteParams, setNavigationBarTitle,
} from 'zmp-sdk/apis';

export const API = (import.meta.env.VITE_API_BASE || 'https://ads.tdmjsc.com').replace(/\/$/, '');

// ID Zalo của khách (getUserInfo: id theo app + idByOA). Máy chủ ở nước ngoài bị Zalo chặn /me (-501), nên gửi kèm
// để máy chủ tra qua API OA / ghi nhận khách (setIdent gọi sau khi lấy userInfo).
let ident = {};
export const setIdent = u => { ident = { uid: u?.id || '', oa: u?.idByOA || '' }; };

async function call(path, { body, token } = {}) {
  const r = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'X-Zalo-Token': token } : {}),
      ...(ident.uid ? { 'X-Zalo-Uid': ident.uid } : {}), ...(ident.oa ? { 'X-Zalo-Oa': ident.oa } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = null; try { j = await r.json(); } catch {}
  if (!r.ok) throw new Error(j?.error || 'Lỗi kết nối, vui lòng thử lại');
  return j;
}

export const loadShop = () => call('/oms/zalo/api/shop');
export const datHang = body => call('/oms/zalo/api/dat-hang', { body });
export const donCuaToi = token => call('/oms/zalo/api/don-cua-toi', { token });
export const ghiKhach = body => call('/oms/zalo/api/khach', { body });
export const kichHoatBh = body => call('/oms/zalo/api/bao-hanh', { body });
export const bhCuaToi = token => call('/oms/zalo/api/bao-hanh-cua-toi', { token });

const safe = async (fn, def = null) => { try { return await fn(); } catch { return def; } };

export const accessToken = () => safe(() => getAccessToken(), '');
// Không xin quyền tên / ảnh (Nghị định 13): chỉ lấy id, idByOA, followedOA. hoiQuyen = true khi khách bấm "Dùng thông tin Zalo".
export const userInfo = (hoiQuyen = false) => safe(async () => (await getUserInfo({ autoRequestPermission: hoiQuyen })).userInfo, null);
export const phoneToken = () => safe(async () => (await getPhoneNumber()).token || '', '');
// Như trên nhưng trả kèm lý do lỗi (mã lỗi SDK) để hiện cho khách / admin khi không lấy được SĐT.
const loiOf = e => [e?.code, e?.message].filter(x => x !== undefined && x !== '').join(' ') || String(e);
export const phoneTokenR = async () => {
  try { const r = await getPhoneNumber(); return r?.token ? { token: r.token } : { loi: 'Zalo không trả token SĐT ' + JSON.stringify(r || {}).slice(0, 120) }; }
  catch (e) { return { loi: 'getPhoneNumber: ' + loiOf(e) }; }
};
export const accessTokenR = async () => {
  try { const t = await getAccessToken(); return t ? { token: t } : { loi: 'getAccessToken trả rỗng' }; }
  catch (e) { return { loi: 'getAccessToken: ' + loiOf(e) }; }
};
export const theoDoiOA = id => safe(async () => { await followOA({ id }); return true; }, false);
export const chatOA = (id, message) => safe(() => openChat({ type: 'oa', id, message }));
export const moOA = id => safe(() => openProfile({ type: 'oa', id }));
// Mở link ngoài (video YouTube): mở app / trình duyệt ngoài Zalo, không được thì webview trong Zalo, ngoài Zalo thì tab mới.
export async function moLink(url) {
  try { await openOutApp({ url }); return; } catch {}
  try { await openWebview({ url }); return; } catch {}
  window.open(url, '_blank');
}
export const goiDien = phoneNumber => safe(() => openPhone({ phoneNumber }));
export const datTieuDe = title => safe(() => setNavigationBarTitle({ title }));

// Tham số trong link mở app (QR): ?nguon=hop-hang&sp=12&km=3, QR bảo hành ?bh=12 (chọn sẵn SP ở trang Kích hoạt bảo hành). Dùng cả location.search khi chạy ngoài Zalo.
export function thamSo() {
  let p = {};
  try { p = getRouteParams() || {}; } catch {}
  const q = new URLSearchParams(location.search);
  for (const k of ['nguon', 'sp', 'km', 'bh']) if (!p[k] && q.get(k)) p[k] = q.get(k);
  return p;
}

export const money = v => (Number(v) || 0).toLocaleString('vi-VN') + 'đ';
