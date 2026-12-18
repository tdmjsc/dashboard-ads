// Gọi máy chủ OMS + Zalo SDK. Ngoài Zalo (trình duyệt máy tính khi `npm start`) các hàm SDK báo lỗi → bỏ qua.
import {
  getAccessToken, getUserInfo, followOA, openChat, openProfile, openOutApp, openWebview, openPhone, getRouteParams, setNavigationBarTitle,
  CheckoutSDK, events, EventName,
} from 'zmp-sdk/apis';

export const API = (import.meta.env.VITE_API_BASE || 'https://ads.tdmjsc.com').replace(/\/$/, '');

// ID Zalo của khách (getUserInfo: id theo app + idByOA). Máy chủ ở nước ngoài bị Zalo chặn /me (-501), nên gửi kèm
// để máy chủ tra qua API OA / ghi nhận khách (setIdent gọi sau khi lấy userInfo).
let ident = {};
export const setIdent = u => { ident = { uid: u?.id || '', oa: u?.idByOA || '' }; };

// Mã máy: chuỗi ngẫu nhiên lưu trên điện thoại, gửi kèm mọi lần gọi → máy chủ xem được "Đơn của tôi" của máy này
// (Zalo chặn máy chủ ngoài VN xác thực khách, 18/12/2026).
const MAY_KEY = 'tdm_may';
const may = (() => {
  try {
    let m = localStorage.getItem(MAY_KEY);
    if (!/^[A-Za-z0-9_-]{24,64}$/.test(m || '')) {
      const b = new Uint8Array(24); crypto.getRandomValues(b);
      m = Array.from(b, x => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[x & 63]).join('');
      localStorage.setItem(MAY_KEY, m);
    }
    return m;
  } catch { return ''; }
})();

async function call(path, { body, token } = {}) {
  const r = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'X-Zalo-Token': token } : {}),
      ...(may ? { 'X-Zalo-May': may } : {}), ...(ident.uid ? { 'X-Zalo-Uid': ident.uid } : {}), ...(ident.oa ? { 'X-Zalo-Oa': ident.oa } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = null; try { j = await r.json(); } catch {}
  if (!r.ok) throw new Error(j?.error || 'Lỗi kết nối, vui lòng thử lại');
  return j;
}

export const loadShop = () => call('/oms/zalo/api/shop');
export const datHang = body => call('/oms/zalo/api/dat-hang', { body });
// Checkout SDK (COD): máy chủ trả tham số createOrder đã ký MAC → mở trang xác nhận thanh toán của Zalo.
// Kết quả: { orderId, ketQua } — ketQua = resultCode của checkTransaction sau sự kiện PaymentDone
// (1 thành công, 0 đang xử lý, -1 thất bại, -2 khách thoát không chọn phương thức; null = không nhận được sự kiện).
export const baoCheckout = body => call('/oms/zalo/api/dat-hang/checkout', { body });
export async function thanhToan(params, onOrderId) {
  let xong;
  const cho = new Promise(res => { xong = res; });
  const h = data => xong(data);
  events.on(EventName.PaymentDone, h);
  const t = setTimeout(() => xong(null), 10 * 60000);
  try {
    const { orderId } = await CheckoutSDK.createOrder(params);
    if (onOrderId) await onOrderId(orderId).catch(() => {});
    const data = await cho;
    let ketQua = null;
    if (data) {
      try { ketQua = (await CheckoutSDK.checkTransaction({ data })).resultCode; } catch { ketQua = null; }
    }
    return { orderId, ketQua };
  } finally {
    clearTimeout(t);
    events.off(EventName.PaymentDone, h);
  }
}
export const donCuaToi = token => call('/oms/zalo/api/don-cua-toi', { token });
export const ghiKhach = body => call('/oms/zalo/api/khach', { body });
export const kichHoatBh = body => call('/oms/zalo/api/bao-hanh', { body });
export const bhCuaToi = token => call('/oms/zalo/api/bao-hanh-cua-toi', { token });
// Mã giảm giá (quà kích hoạt bảo hành): xem trước số giảm cho 1 đơn, danh sách mã của khách
export const maGiam = (q, token) => call('/oms/zalo/api/ma-giam?' + new URLSearchParams(q), { token });
export const maCuaToi = token => call('/oms/zalo/api/ma-cua-toi', { token });

const safe = async (fn, def = null) => { try { return await fn(); } catch { return def; } };

export const accessToken = () => safe(() => getAccessToken(), '');
// Không xin quyền tên / ảnh / SĐT (Nghị định 13; Zalo chặn đổi token SĐT với máy chủ ngoài VN): chỉ lấy id, idByOA, followedOA.
export const userInfo = () => safe(async () => (await getUserInfo({ autoRequestPermission: false })).userInfo, null);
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
