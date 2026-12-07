// Zalo Mini App (oms-zalo.js): hàm thuần + luồng đặt hàng với DB giả
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { giaOf, checkDatHang, promotionBody, miniLink, mountZalo } from '../oms-zalo.js';
import { normPhone } from '../oms.js';

test('giaOf: giá KM chỉ khi > 0 và thấp hơn giá gốc', () => {
  assert.equal(giaOf({ gia_ban: 300000, gia_km: 250000 }), 250000);
  assert.equal(giaOf({ gia_ban: 300000, gia_km: 0 }), 300000);
  assert.equal(giaOf({ gia_ban: 300000, gia_km: 350000 }), 300000);
  assert.equal(giaOf({ gia_ban: 0, gia_km: 99000 }), 99000);
});

test('checkDatHang: chuẩn hoá SĐT, chặn thiếu thông tin', () => {
  const ok = checkDatHang({ ten: ' An ', sdt: '+84 912 345 678', dia_chi: '12 Lê Lợi, Hà Nội', so_luong: '2' }, normPhone);
  assert.deepEqual(ok, { ok: true, ten: 'An', sdt: '0912345678', dia_chi: '12 Lê Lợi, Hà Nội', so_luong: 2, ghi_chu: '' });
  assert.match(checkDatHang({ ten: '', sdt: '0912345678', dia_chi: 'abcdef' }, normPhone).error, /họ tên/);
  assert.match(checkDatHang({ ten: 'A', sdt: '12345', dia_chi: 'abcdef' }, normPhone).error, /điện thoại/);
  assert.match(checkDatHang({ ten: 'A', sdt: '0912345678', dia_chi: '' }, normPhone).error, /địa chỉ/);
  assert.match(checkDatHang({ ten: 'A', sdt: '0912345678', dia_chi: 'abcdef', so_luong: 500 }, normPhone).error, /Số lượng/);
});

test('miniLink + promotionBody', () => {
  assert.equal(miniLink('123', { km: 4, sp: undefined, nguon: 'oa-km-4' }), 'https://zalo.me/s/123/?km=4&nguon=oa-km-4');
  assert.equal(miniLink('', {}), '');
  const b = promotionBody({ tieu_de: 'Giảm 20%', noi_dung: 'Hôm nay', anh: 'https://x/a.jpg' }, 'U1', 'https://zalo.me/s/1/');
  assert.equal(b.recipient.user_id, 'U1');
  const p = b.message.attachment.payload;
  assert.equal(p.template_type, 'promotion');
  assert.deepEqual(p.elements.map(e => e.type), ['banner', 'header', 'text']);
  assert.equal(p.buttons[0].payload.url, 'https://zalo.me/s/1/');
  assert.equal(promotionBody({ tieu_de: 'X' }, 'U', '').message.attachment.payload.buttons.length, 0);
});

// DB giả: trả dữ liệu theo câu SQL, ghi lại các câu INSERT / UPDATE
function fakeDb() {
  const calls = [];
  const db = async (sql, params = []) => {
    calls.push({ sql, params });
    if (/FROM oms_zalo_sp z JOIN oms_products/.test(sql)) {
      const sp = { id: 7, ten_sp: 'Máy đo', gia_ban: 300000, gia_km: 250000, ten_hien: '', chi_nhanh_id: 2, mo_ta: '', hinh_anh: '', anh: '', nhan: '', danh_muc: '' };
      return params.length && params[0] !== 7 ? [] : [sp];
    }
    if (/FROM oms_config/.test(sql)) return [];
    if (/JOIN oms_zalo_don z ON z.order_id=o.id\s+WHERE o.sdt_norm/.test(sql)) return [];
    if (/^INSERT INTO oms_orders/.test(sql.trim())) return { insertId: 501 };
    return [];
  };
  return { db, calls };
}

async function server(db, extra = {}) {
  const app = express();
  const logs = [];
  mountZalo(app, {
    db, getPool: () => ({}), requireRole: () => (req, res, next) => next(), jsonParser: express.json(),
    wrap: fn => (req, res, next) => fn(req, res).catch(next), ensureBase: async () => {},
    pickSale: async cn => (cn === 2 ? 'Sale Thắng' : ''), logOrder: (...a) => logs.push(a), normPhone,
    parseAddress: s => ({ tinh: '', quan: '', phuong: '', diaChi: s }), utcStr: (d = new Date()) => new Date(d).toISOString().slice(0, 19).replace('T', ' '),
    push: () => {}, ...extra,
  });
  const srv = app.listen(0);
  await new Promise(r => srv.once('listening', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close(), logs };
}

test('đặt hàng: tạo đơn Mới, giá KM, chi nhánh theo SP, chia sale chi nhánh đó, CORS', async () => {
  const { db, calls } = fakeDb();
  const s = await server(db);
  try {
    const pre = await fetch(s.url + '/oms/zalo/api/dat-hang', { method: 'OPTIONS' });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), '*');
    const r = await fetch(s.url + '/oms/zalo/api/dat-hang', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product_id: 7, ten: 'Bình', sdt: '0912345678', dia_chi: '1 Trần Phú, Hà Đông, Hà Nội', so_luong: 2, nguon: 'hop-hang' }) });
    assert.equal(r.status, 201);
    assert.deepEqual(await r.json(), { ok: true, id: 501 });
    const ins = calls.find(c => /^\s*INSERT INTO oms_orders/.test(c.sql));
    const p = ins.params;
    assert.equal(p[2], 'Bình'); assert.equal(p[9], 'Máy đo'); assert.equal(p[10], 2);
    assert.equal(p[11], 250000); assert.equal(p[12], 500000);
    assert.equal(p[13], 'zalo_mini_app'); assert.equal(p[14], 'hop-hang');
    assert.equal(p[17], 'Zalo Mini App'); assert.equal(p[18], 2); assert.equal(p[19], '0912345678');
    assert.ok(calls.some(c => /INSERT INTO oms_zalo_don/.test(c.sql) && c.params[0] === 501 && c.params[3] === 'hop-hang'));
    assert.ok(calls.some(c => /SET sale_phu_trach=/.test(c.sql) && c.params[0] === 'Sale Thắng'));
    // SP không bán → 404, thiếu SĐT → 400
    const r2 = await fetch(s.url + '/oms/zalo/api/dat-hang', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product_id: 99, ten: 'A', sdt: '0912345678', dia_chi: 'abcdef' }) });
    assert.equal(r2.status, 404);
    const r3 = await fetch(s.url + '/oms/zalo/api/dat-hang', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product_id: 7, ten: 'A', sdt: '09', dia_chi: 'abcdef' }) });
    assert.equal(r3.status, 400);
    // shop: danh sách SP với giá KM
    const shop = await (await fetch(s.url + '/oms/zalo/api/shop')).json();
    assert.equal(shop.san_pham[0].gia, 250000); assert.equal(shop.san_pham[0].gia_goc, 300000);
    // đơn của tôi: không có token → 401
    assert.equal((await fetch(s.url + '/oms/zalo/api/don-cua-toi')).status, 401);
  } finally { s.close(); }
});

test('Lấy từ Ladipage: tìm link đăng ký của SP, điền ảnh chính + ảnh phụ + mô tả vào ô trống', async () => {
  const calls = [];
  const db = async (sql, params = []) => {
    calls.push({ sql, params });
    if (/FROM oms_products p LEFT JOIN oms_zalo_sp z ON z.product_id=p.id WHERE p.id=\?/.test(sql))
      return [{ id: 7, ten_sp: 'Máy đo', hinh_anh: '', mo_ta: '', anh: '', z_mo_ta: '', anh_them: '' }];
    if (/FROM oms_link_registry/.test(sql)) return [{ url_pattern: 'tdmjsc.com/may-do', active: 1 }];
    if (/FROM oms_orders WHERE san_pham=/.test(sql)) return [{ url_page: 'https://tdmjsc.com/may-do/?fbclid=x', n: 3 }];
    return [];
  };
  const realFetch = globalThis.fetch;
  const fetched = [];
  const s = await server(db);
  globalThis.fetch = async (url, opt) => {
    if (String(url).startsWith(s.url)) return realFetch(url, opt);
    fetched.push(String(url));
    return new Response(`<html><head><meta property="og:description" content="Đo chính xác, bảo hành 12 tháng"></head><body>
      <img src="https://w.ladicdn.com/s800x800/1/a.jpg"><img src="https://w.ladicdn.com/s800x800/1/b.jpg"></body></html>`, { status: 200 });
  };
  try {
    const r = await (await fetch(s.url + '/oms/api/zalo/ladi/7/tu-dong', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    assert.equal(r.ok, true); assert.equal(r.so_anh, 2);
    assert.deepEqual(fetched, ['https://tdmjsc.com/may-do']); // link đơn cùng trang không tải lại
    const ins = calls.find(c => /INSERT INTO oms_zalo_sp \(product_id, anh, anh_them/.test(c.sql));
    assert.equal(ins.params[1], 'https://w.ladicdn.com/s800x800/1/a.jpg');
    assert.deepEqual(JSON.parse(ins.params[2]), ['https://w.ladicdn.com/s800x800/1/b.jpg']);
    assert.equal(ins.params[3], 'Đo chính xác, bảo hành 12 tháng');
  } finally { globalThis.fetch = realFetch; s.close(); }
});
