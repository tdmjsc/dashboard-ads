// Zalo Mini App (oms-zalo.js): hàm thuần + luồng đặt hàng với DB giả
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { giaOf, checkDatHang, promotionBody, miniLink, mountZalo, hetHanBh, khopTenSp, ytId, parseVideos, tinBh, tinhGiam, moTaGiam, taoMa, CS_MAU } from '../oms-zalo.js';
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
    assert.deepEqual(await r.json(), { ok: true, id: 501, giam: 0, tong_tien: 500000 });
    const ins = calls.find(c => /^\s*INSERT INTO oms_orders/.test(c.sql));
    const p = ins.params;
    assert.equal(p[2], 'Bình'); assert.equal(p[9], 'Máy đo'); assert.equal(p[10], 2);
    assert.equal(p[11], 250000); assert.equal(p[12], 0); assert.equal(p[13], 500000);
    assert.equal(p[14], 'zalo_mini_app'); assert.equal(p[15], 'hop-hang');
    assert.equal(p[18], 'Zalo Mini App'); assert.equal(p[19], 2); assert.equal(p[20], '0912345678');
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

test('hetHanBh: cộng tháng, kẹp cuối tháng, 0 = không hạn', () => {
  assert.equal(hetHanBh('2026-12-12', 12), '2027-12-12');
  assert.equal(hetHanBh('2026-01-31', 1), '2026-02-28');
  assert.equal(hetHanBh('2027-11-30', 3), '2028-02-29');
  assert.equal(hetHanBh('2026-05-10', 18), '2027-11-10');
  assert.equal(hetHanBh('2026-05-10', 0), '');
  assert.equal(hetHanBh('', 12), '');
});

test('khopTenSp: không dấu, chứa nhau, tên quá ngắn không khớp', () => {
  assert.ok(khopTenSp('Máy đo huyết áp x2', 'May do huyet ap'));
  assert.ok(khopTenSp('Máy đo', 'Máy đo huyết áp'));
  assert.ok(!khopTenSp('Gel bôi', 'Máy đo'));
  assert.ok(!khopTenSp('Máy đo', 'Mx'));
  assert.ok(!khopTenSp('', 'Máy đo'));
});

test('ytId + parseVideos: link YouTube các dạng, "Tiêu đề | link", bỏ dòng không phải link', () => {
  for (const u of ['https://youtu.be/dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3', 'https://m.youtube.com/watch?feature=x&v=dQw4w9WgXcQ',
    'https://youtube.com/shorts/dQw4w9WgXcQ', 'https://www.youtube.com/embed/dQw4w9WgXcQ']) assert.equal(ytId(u), 'dQw4w9WgXcQ', u);
  assert.equal(ytId('https://vimeo.com/123'), '');
  assert.deepEqual(parseVideos('Cách đo | https://youtu.be/dQw4w9WgXcQ\nabc\nhttps://vimeo.com/1'),
    [{ url: 'https://youtu.be/dQw4w9WgXcQ', tieu_de: 'Cách đo', yt: 'dQw4w9WgXcQ' }, { url: 'https://vimeo.com/1', tieu_de: '', yt: '' }]);
});

test('tinBh: SĐT Zalo xác thực + có đơn → chi tiết đơn; tự nhập → không lộ đơn, che SĐT', () => {
  const t = tinBh({ tenSp: 'Máy đo', don: { id: 5, san_pham: 'Máy đo', ngay: '2026-12-05' }, thang: 12, hetHan: '2027-12-12', xacThuc: true, sdt: '0912345678' });
  assert.match(t, /Đơn hàng #5: Máy đo \(mua ngày 05\/12\/2026\)/); assert.match(t, /12 tháng, đến ngày 12\/12\/2027/);
  const t2 = tinBh({ tenSp: 'Máy đo', don: { id: 5, san_pham: 'Máy đo' }, thang: 12, hetHan: '2027-12-12', xacThuc: false, sdt: '0912345678' });
  assert.doesNotMatch(t2, /#5/); assert.match(t2, /0912\*\*\*678/);
  assert.match(tinBh({ tenSp: 'X', xacThuc: true, sdt: '0912345678' }), /chưa tìm thấy đơn/);
});

test('kích hoạt bảo hành: SĐT từ Zalo, ghép đơn theo SĐT + tên SP, nhắn tin OA, lần 2 không nhắn lại', async () => {
  const calls = [];
  let bh = null; // dòng oms_zalo_bh đã ghi
  const SPQ = [{ id: 7, ten_sp: 'Máy đo huyết áp', hinh_anh: '', ten_hien: '', anh: '', bh_thang: 12, hdsd: 'B1', hdsd_video: 'Cách đo | https://youtu.be/dQw4w9WgXcQ' }];
  const db = async (sql, params = []) => {
    calls.push({ sql, params });
    if (/FROM oms_products p JOIN oms_zalo_sp z ON z.product_id=p.id\s+WHERE \(z.bh_thang>0/.test(sql)) return params.length ? SPQ.filter(p => p.id === params[0]) : SPQ;
    if (/FROM oms_config/.test(sql)) return [{ config_key: 'zalo_app_secret', config_value: 'sec' }, { config_key: 'zalo_oa_access_token', config_value: 'oa-tk' }, { config_key: 'zalo_oa_token_at', config_value: String(Date.now()) }];
    if (/FROM oms_zalo_don z JOIN oms_orders o/.test(sql)) return [];
    if (/FROM oms_orders o WHERE o.sdt_norm=/.test(sql)) return [{ id: 900, san_pham: 'Nhiệt kế', ngay_ve: '2026-12-01 03:00:00' }, { id: 901, san_pham: 'Máy đo huyết áp Omron', ngay_ve: '2026-12-04 20:00:00' }];
    if (/SELECT \* FROM oms_zalo_bh WHERE zalo_id=\? AND product_id=\? AND \(het_han/.test(sql)) return bh ? [bh] : [];
    if (/^\s*INSERT IGNORE INTO oms_zalo_bh/.test(sql)) {
      const [zalo_id, product_id, ten_sp, sdt, order_id, nguon, bh_thang, ngay, het_han, kich_hoat_at, sdt_xac_thuc] = params;
      bh = { id: 1, zalo_id, product_id, ten_sp, sdt, order_id, nguon, bh_thang, ngay, het_han, kich_hoat_at, sdt_xac_thuc };
      return { affectedRows: 1 };
    }
    if (/SELECT \* FROM oms_zalo_bh WHERE zalo_id=\? AND product_id=\? AND ngay=\?/.test(sql)) return bh ? [bh] : [];
    if (/FROM oms_zalo_bh b\s+LEFT JOIN oms_zalo_sp/.test(sql)) return bh ? [bh] : [];
    return [];
  };
  const realFetch = globalThis.fetch;
  const oa = [];
  globalThis.fetch = async (url, opt) => {
    const u = String(url);
    if (u.startsWith('https://graph.zalo.me/v2.0/me?')) return new Response(JSON.stringify(opt.headers.access_token === 'tk-ok' ? { id: 'Z1', name: 'Bình' } : { error: -501 }));
    if (u === 'https://graph.zalo.me/v2.0/me/info') return new Response(JSON.stringify(opt.headers.code === 'ph-ok' ? { data: { number: '84912345678' } } : { error: -1 }));
    if (u.startsWith('https://openapi.zalo.me/v3.0/oa/message/')) { oa.push({ u, body: JSON.parse(opt.body) }); return new Response(JSON.stringify({ error: 0 })); }
    return realFetch(url, opt);
  };
  const s = await server(db);
  const post = body => realFetch(s.url + '/oms/zalo/api/bao-hanh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({ access_token: 'sai', product_id: 7 })).status, 401);
    assert.equal((await post({ access_token: 'tk-ok', product_id: 99, phone_token: 'ph-ok' })).status, 404);
    const r0 = await post({ access_token: 'tk-ok', product_id: 7, phone_token: 'ph-sai' }); // Zalo không đổi được SĐT, không nhập tay
    assert.equal(r0.status, 400); assert.equal((await r0.json()).can_sdt, true);
    const r = await post({ access_token: 'tk-ok', product_id: 7, phone_token: 'ph-ok', id_by_oa: 'OA1', nguon: 'hop' });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual(j.don, { id: 901, san_pham: 'Máy đo huyết áp Omron', ngay: '2026-12-05' }); // giờ VN
    assert.equal(j.xac_thuc, true); assert.equal(j.tin_oa, 'ok');
    assert.equal(bh.sdt, '0912345678'); assert.equal(bh.order_id, 901); assert.equal(bh.sdt_xac_thuc, 1); assert.equal(bh.bh_thang, 6); // SP cài 12 tháng → kẹp về tối đa 6
    assert.match(oa[0]?.body?.message?.text || '', /6 tháng/);
    assert.equal(oa.length, 1);
    assert.equal(oa[0].u, 'https://openapi.zalo.me/v3.0/oa/message/cs');
    assert.equal(oa[0].body.recipient.user_id, 'OA1');
    assert.match(oa[0].body.message.text, /Đơn hàng #901/);
    assert.equal(s.logs.at(-1)[2], 'Kích hoạt bảo hành');
    // lần 2 còn hạn, đã có đơn → không ghi thêm, không nhắn lại
    const r2 = await (await post({ access_token: 'tk-ok', product_id: 7, phone_token: 'ph-ok', id_by_oa: 'OA1' })).json();
    assert.equal(r2.bao_hanh.id, 1); assert.equal(oa.length, 1);
    assert.equal(calls.filter(c => /INSERT IGNORE INTO oms_zalo_bh/.test(c.sql)).length, 1);
    // shop trả SP của QR kèm HDSD + video
    const shop = await (await realFetch(s.url + '/oms/zalo/api/shop')).json();
    assert.equal(shop.sp_qr[0].hdsd, 'B1'); assert.equal(shop.sp_qr[0].video[0].yt, 'dQw4w9WgXcQ');
  } finally { s.close(); globalThis.fetch = realFetch; }
});

test('kích hoạt bảo hành: SĐT khách tự nhập → vẫn ghép đơn cho shop nhưng không trả / nhắn chi tiết đơn', async () => {
  let bh = null; const oa = [];
  const db = async (sql, params = []) => {
    if (/WHERE \(z.bh_thang>0/.test(sql)) return [{ id: 7, ten_sp: 'Máy đo huyết áp', ten_hien: '', bh_thang: 12 }];
    if (/FROM oms_config/.test(sql)) return [{ config_key: 'zalo_oa_access_token', config_value: 'oa-tk' }, { config_key: 'zalo_oa_token_at', config_value: String(Date.now()) }];
    if (/FROM oms_orders o WHERE o.sdt_norm=/.test(sql)) return [{ id: 901, san_pham: 'Máy đo huyết áp', ngay_ve: '2026-12-04 03:00:00' }];
    if (/^\s*INSERT IGNORE INTO oms_zalo_bh/.test(sql)) { bh = { id: 2, order_id: params[4], sdt_xac_thuc: params[10], het_han: params[8], ngay: params[7] }; return {}; }
    if (/SELECT \* FROM oms_zalo_bh WHERE zalo_id=\? AND product_id=\? AND ngay=\?/.test(sql)) return bh ? [bh] : [];
    if (/FROM oms_zalo_bh b\s+LEFT JOIN/.test(sql)) return bh ? [bh] : [];
    return [];
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opt) => {
    const u = String(url);
    if (u.startsWith('https://graph.zalo.me/v2.0/me?')) return new Response(JSON.stringify({ id: 'Z2' }));
    if (u.startsWith('https://openapi.zalo.me/v3.0/oa/message/')) { oa.push(JSON.parse(opt.body)); return new Response(JSON.stringify({ error: 0 })); }
    return realFetch(url, opt);
  };
  const s = await server(db);
  try {
    const j = await (await realFetch(s.url + '/oms/zalo/api/bao-hanh', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: 'x', product_id: 7, sdt: '0912 345 678', id_by_oa: 'OA2' }) })).json();
    assert.equal(bh.order_id, 901); assert.equal(bh.sdt_xac_thuc, 0);
    assert.equal(j.don, null); assert.equal(j.tim_thay, null); assert.equal(j.bao_hanh.order_id, null);
    assert.doesNotMatch(oa[0].message.text, /#901/);
  } finally { s.close(); globalThis.fetch = realFetch; }
});

test('Zalo chặn /me (-501, IP ngoài VN): xác thực qua API OA user/detail, SĐT tự nhập → báo đã kích hoạt nhưng không lộ số đơn', async () => {
  let bh = null; const oa = []; const khach = [];
  const db = async (sql, params = []) => {
    if (/WHERE \(z.bh_thang>0/.test(sql)) return [{ id: 7, ten_sp: 'Máy đo huyết áp', ten_hien: '', bh_thang: 6 }];
    if (/FROM oms_config/.test(sql)) return [{ config_key: 'zalo_oa_access_token', config_value: 'oa-tk' }, { config_key: 'zalo_oa_token_at', config_value: String(Date.now()) }];
    if (/FROM oms_orders o WHERE o.sdt_norm=/.test(sql)) return [{ id: 901, san_pham: 'Máy đo huyết áp', ngay_ve: '2026-12-04 03:00:00' }];
    if (/^\s*INSERT INTO oms_zalo_khach/.test(sql)) { khach.push(params); return {}; }
    if (/^\s*INSERT IGNORE INTO oms_zalo_bh/.test(sql)) { bh = { id: 3, zalo_id: params[0], order_id: params[4], sdt_xac_thuc: params[10], het_han: params[8], ngay: params[7] }; return {}; }
    if (/SELECT \* FROM oms_zalo_bh WHERE zalo_id=\? AND product_id=\? AND ngay=\?/.test(sql)) return bh ? [bh] : [];
    if (/FROM oms_zalo_bh b\s+LEFT JOIN/.test(sql)) return bh ? [bh] : [];
    if (/FROM oms_zalo_don z JOIN oms_orders o ON o.id=z.order_id WHERE z.zalo_id=\?/.test(sql)) return [];
    return [];
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opt) => {
    const u = String(url);
    if (u.startsWith('https://graph.zalo.me/')) return new Response(JSON.stringify({ error: -501, message: 'Personal information is limited due to IP address not inside Vietnam' }));
    if (u.startsWith('https://openapi.zalo.me/v3.0/oa/user/detail')) {
      const id = JSON.parse(decodeURIComponent(u.split('data=')[1])).user_id;
      return new Response(JSON.stringify(id === 'OA3' ? { error: 0, data: { user_id: 'OA3', user_id_by_app: 'APP3', display_name: 'Lan', user_is_follower: true } } : { error: -213, message: 'not follower' }));
    }
    if (u.startsWith('https://openapi.zalo.me/v3.0/oa/message/')) { oa.push(JSON.parse(opt.body)); return new Response(JSON.stringify({ error: 0 })); }
    return realFetch(url, opt);
  };
  const s = await server(db);
  try {
    const r = await realFetch(s.url + '/oms/zalo/api/bao-hanh', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zalo-Oa': 'OA3', 'X-Zalo-Uid': 'GIA' },
      body: JSON.stringify({ access_token: 'tk', product_id: 7, sdt: '0912345678' }) });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(bh.zalo_id, 'APP3'); // ID theo app lấy từ OA, không tin X-Zalo-Uid
    assert.equal(bh.order_id, 901); assert.equal(j.tim_thay_don, true); assert.equal(j.don, null);
    assert.equal(oa[0].recipient.user_id, 'OA3');
    assert.match(oa[0].message.text, /Kích hoạt bảo hành thành công/); assert.match(oa[0].message.text, /0912\*\*\*678/);
    assert.doesNotMatch(oa[0].message.text, /#901/);
    assert.equal(khach[0][0], 'APP3');
    // ID OA không tra được (chưa quan tâm…) → vẫn ghi bảo hành theo ID mini app gửi
    const r2 = await realFetch(s.url + '/oms/zalo/api/bao-hanh', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zalo-Uid': 'U9', 'X-Zalo-Oa': 'OA9' },
      body: JSON.stringify({ product_id: 7, sdt: '0912345678' }) });
    assert.equal(r2.status, 200); assert.equal(bh.zalo_id, 'U9');
    // Đơn của tôi (có địa chỉ): ID tự khai không được xem, ID OA tra được thì xem
    assert.equal((await realFetch(s.url + '/oms/zalo/api/don-cua-toi', { headers: { 'X-Zalo-Uid': 'U9' } })).status, 401);
    assert.equal((await realFetch(s.url + '/oms/zalo/api/don-cua-toi', { headers: { 'X-Zalo-Oa': 'OA3' } })).status, 200);
  } finally { s.close(); globalThis.fetch = realFetch; }
});

test('tinhGiam / moTaGiam / taoMa', () => {
  assert.deepEqual(tinhGiam({ loai: 'pt', gia_tri: 10, toi_thieu: 0 }, 250000), { giam: 25000 });
  assert.deepEqual(tinhGiam({ loai: 'pt', gia_tri: 150, toi_thieu: 0 }, 100000), { giam: 100000 });
  assert.deepEqual(tinhGiam({ loai: 'tien', gia_tri: 50000, toi_thieu: 0 }, 30000), { giam: 30000 });
  assert.match(tinhGiam({ loai: 'tien', gia_tri: 50000, toi_thieu: 300000 }, 250000).loi, /300\.000đ/);
  assert.equal(moTaGiam({ loai: 'pt', gia_tri: 10, toi_thieu: 0 }), 'giảm 10%');
  assert.equal(moTaGiam({ loai: 'tien', gia_tri: 50000, toi_thieu: 200000 }), 'giảm 50.000đ cho đơn từ 200.000đ');
  assert.match(taoMa(), /^TD[A-Z2-9]{6}$/);
  assert.doesNotMatch(taoMa(() => 0.999) + taoMa(() => 0), /[01OIL]/);
});

test('quà kích hoạt bảo hành: tặng mã 1 lần, dùng khi đặt hàng (giảm giá vào đơn), mã đã dùng bị từ chối; chính sách mặc định', async () => {
  let bh = null; const ma = []; const oa = []; let orderId = 600;
  const SP = { id: 7, ten_sp: 'Máy đo huyết áp', ten_hien: '', gia_ban: 300000, gia_km: 250000, chi_nhanh_id: 1, mo_ta: '', hinh_anh: '', anh: '', nhan: '', danh_muc: '', bh_thang: 6 };
  const cfgRows = [{ config_key: 'zalo_oa_access_token', config_value: 'oa-tk' }, { config_key: 'zalo_oa_token_at', config_value: String(Date.now()) },
    { config_key: 'zalo_ma_bh_loai', config_value: 'pt' }, { config_key: 'zalo_ma_bh_gia_tri', config_value: '10' }, { config_key: 'zalo_ma_bh_ngay', config_value: '30' }];
  const orders = [];
  const db = async (sql, params = []) => {
    sql = sql.trim();
    if (/WHERE \(z.bh_thang>0/.test(sql)) return [SP];
    if (/FROM oms_zalo_sp z JOIN oms_products/.test(sql)) return params.length && params[0] !== 7 ? [] : [SP];
    if (/FROM oms_config/.test(sql)) return cfgRows;
    if (/FROM oms_orders o WHERE o.sdt_norm=/.test(sql)) return [];
    if (/^INSERT IGNORE INTO oms_zalo_bh/.test(sql)) { bh = { id: 5, zalo_id: params[0], product_id: 7, order_id: params[4], het_han: params[8], ngay: params[7] }; return {}; }
    if (/SELECT \* FROM oms_zalo_bh WHERE zalo_id=\? AND product_id=\? AND ngay=\?/.test(sql)) return bh ? [bh] : [];
    if (/SELECT \* FROM oms_zalo_bh WHERE zalo_id=\? AND product_id=\? AND \(het_han/.test(sql)) return bh ? [bh] : [];
    if (/FROM oms_zalo_bh b\s+LEFT JOIN/.test(sql)) return bh ? [bh] : [];
    if (/^SELECT \* FROM oms_zalo_ma WHERE dung_at IS NULL/.test(sql)) return ma.filter(m => !m.dung_at && m.het_han >= params[0] && (m.zalo_id === params[1] || (m.sdt && m.sdt === params[2])));
    if (/^INSERT INTO oms_zalo_ma/.test(sql)) {
      const [code, zalo_id, sdt, loai, gia_tri, toi_thieu, het_han, bh_id] = params;
      if (ma.some(m => m.ma === code)) throw new Error('Duplicate entry');
      ma.push({ id: ma.length + 1, ma: code, zalo_id, sdt, loai, gia_tri, toi_thieu, het_han, bh_id, dung_at: null, order_id: null }); return { insertId: ma.length };
    }
    if (/^SELECT \* FROM oms_zalo_ma WHERE ma=\?/.test(sql)) return ma.filter(m => m.ma === params[0]);
    if (/^SELECT \* FROM oms_zalo_ma WHERE zalo_id=\?/.test(sql)) return ma.filter(m => m.zalo_id === params[0]);
    if (/^UPDATE oms_zalo_ma SET dung_at=\? WHERE id=\? AND dung_at IS NULL/.test(sql)) {
      const m = ma.find(x => x.id === params[1] && !x.dung_at); if (m) m.dung_at = params[0]; return { affectedRows: m ? 1 : 0 };
    }
    if (/^UPDATE oms_zalo_ma SET order_id=\?/.test(sql)) { ma.find(x => x.id === params[1]).order_id = params[0]; return {}; }
    if (/^INSERT INTO oms_orders/.test(sql)) { orders.push(params); return { insertId: ++orderId }; }
    return [];
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opt) => {
    const u = String(url);
    if (u.startsWith('https://graph.zalo.me/v2.0/me?')) return new Response(JSON.stringify({ id: 'Z5' }));
    if (u.startsWith('https://openapi.zalo.me/v3.0/oa/message/')) { oa.push(JSON.parse(opt.body)); return new Response(JSON.stringify({ error: 0 })); }
    return realFetch(url, opt);
  };
  const s = await server(db);
  const post = (path, body) => realFetch(s.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const shop = await (await realFetch(s.url + '/oms/zalo/api/shop')).json();
    assert.equal(shop.qua_bh.gia_tri, 10); assert.equal(shop.chinh_sach.doi_tra, CS_MAU.doi_tra);
    const j = await (await post('/oms/zalo/api/bao-hanh', { access_token: 'x', product_id: 7, sdt: '0912345678', id_by_oa: 'OA5' })).json();
    assert.equal(ma.length, 1); assert.equal(j.ma.ma, ma[0].ma); assert.equal(j.ma.mo_ta, 'giảm 10%');
    assert.equal(ma[0].zalo_id, 'Z5'); assert.equal(ma[0].sdt, '0912345678');
    assert.match(oa[0].message.text, new RegExp('Quà tặng: mã ' + ma[0].ma));
    // kích hoạt lại (đã có bảo hành còn hạn) → không tặng thêm
    await post('/oms/zalo/api/bao-hanh', { access_token: 'x', product_id: 7, sdt: '0912345678' });
    assert.equal(ma.length, 1);
    // mã của tôi + xem trước
    assert.equal((await (await realFetch(s.url + '/oms/zalo/api/ma-cua-toi', { headers: { 'X-Zalo-Token': 'x' } })).json())[0].ma, ma[0].ma);
    const xt = await (await realFetch(s.url + `/oms/zalo/api/ma-giam?product_id=7&so_luong=2&ma=${ma[0].ma.toLowerCase()}`, { headers: { 'X-Zalo-Token': 'x' } })).json();
    assert.equal(xt.giam, 50000); assert.equal(xt.con_lai, 450000);
    // SĐT khác, tài khoản Zalo khác → không dùng được mã người khác
    globalThis.fetch = async (url, opt) => String(url).startsWith('https://graph.zalo.me/') ? new Response(JSON.stringify({ id: 'KHAC' })) : realFetch(url, opt);
    const r0 = await post('/oms/zalo/api/dat-hang', { access_token: 'y', product_id: 7, ten: 'A', sdt: '0987654321', dia_chi: '1 Trần Phú, Hà Nội', so_luong: 2, ma_giam: ma[0].ma });
    assert.equal(r0.status, 400); assert.equal((await r0.json()).loi_ma, true); assert.equal(ma[0].dung_at, null);
    // đúng SĐT → đơn có giảm giá
    const r = await (await post('/oms/zalo/api/dat-hang', { access_token: 'y', product_id: 7, ten: 'A', sdt: '0912345678', dia_chi: '1 Trần Phú, Hà Nội', so_luong: 2, ma_giam: ma[0].ma })).json();
    assert.equal(r.giam, 50000); assert.equal(r.tong_tien, 450000);
    assert.equal(orders[0][12], 50000); assert.equal(orders[0][13], 450000); assert.match(orders[0][16], /Mã giảm giá TD\w+ \(giảm 10%\): -50\.000đ/);
    assert.ok(ma[0].dung_at); assert.equal(ma[0].order_id, r.id);
    // dùng lại → từ chối
    const r2 = await post('/oms/zalo/api/dat-hang', { access_token: 'y', product_id: 7, ten: 'A', sdt: '0912345678', dia_chi: '2 Lê Lợi, Hà Nội', so_luong: 1, ma_giam: ma[0].ma });
    assert.equal(r2.status, 400); assert.match((await r2.json()).error, /đã được dùng/);
  } finally { s.close(); globalThis.fetch = realFetch; }
});

test('Checkout SDK: tham số createOrder + MAC theo tài liệu Zalo', async () => {
  const { checkoutParams, hmac } = await import('../oms-zalo.js');
  const p = checkoutParams({ ref: 7, tong: 250000, ten: 'Máy đo', so_luong: 2, product_id: 12, method: 'COD' }, 'KEY');
  assert.equal(p.extradata, '{"ref":7}');
  assert.equal(p.method, '{"id":"COD","isCustom":false}');
  const data = `amount=250000&desc=Đơn hàng Máy đo x2&extradata={"ref":7}&item=[{"id":"12","amount":250000}]&method={"id":"COD","isCustom":false}`;
  assert.equal(p.mac, hmac('KEY', data));
  assert.equal(hmac('key', 'abc'), '9c196e32dc0175f86f4b1cb89289d6619de6bee699e4c378e68309ed97a1a6ab');
});

test('Checkout SDK: đặt hàng → đơn chờ, Zalo notify COD (MAC) → tạo đơn OMS 1 lần', async () => {
  const { hmac } = await import('../oms-zalo.js');
  const base = fakeDb();
  const tt = new Map(), nt = new Map();
  let orders = 0;
  const don = [], donQ = [];
  const db = async (sql, params = []) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (/zalo_checkout_key/.test(q)) return [{ config_key: 'zalo_checkout_key', config_value: 'PK' }, { config_key: 'zalo_mini_app_id', config_value: '871' }];
    if (/^INSERT INTO oms_zalo_tt /.test(q)) { const id = tt.size + 1; tt.set(id, { id, zmp_order_id: null, so_tien: params[0], du_lieu: params[1], trang_thai: 'cho', order_id: null }); return { insertId: id }; }
    if (/^SELECT \* FROM oms_zalo_tt WHERE id=/.test(q)) { const t = tt.get(params[0]); return t ? [{ ...t }] : []; }
    if (/^SELECT zmp_order_id FROM oms_zalo_tt/.test(q)) return [{ zmp_order_id: tt.get(params[0])?.zmp_order_id }];
    if (/^SELECT id FROM oms_zalo_tt WHERE zmp_order_id/.test(q)) return [...tt.values()].filter(t => t.zmp_order_id === params[0]);
    if (/^UPDATE oms_zalo_tt SET zmp_order_id=/.test(q)) { const t = tt.get(params[1]); if (t && !t.zmp_order_id) { t.zmp_order_id = params[0]; return { affectedRows: 1 }; } return { affectedRows: 0 }; }
    if (/^UPDATE oms_zalo_tt SET trang_thai='dang'/.test(q)) { const t = tt.get(params[0]); if (t && ['cho', 'huy'].includes(t.trang_thai)) { t.trang_thai = 'dang'; return { affectedRows: 1 }; } return { affectedRows: 0 }; }
    if (/^UPDATE oms_zalo_tt SET trang_thai='xong'/.test(q)) { const t = tt.get(params[2]); t.trang_thai = 'xong'; t.order_id = params[0]; return { affectedRows: 1 }; }
    if (/^INSERT IGNORE INTO oms_zalo_tt_nt/.test(q)) { nt.set(params[0], { zmp_order_id: params[0] }); return {}; }
    if (/FROM oms_zalo_tt_nt/.test(q)) return nt.has(params[0]) ? [nt.get(params[0])] : [];
    if (/FROM oms_products p LEFT JOIN oms_zalo_sp/.test(q)) return [{ id: 7, ten_sp: 'Máy đo', gia_ban: 300000, gia_km: 250000, ten_hien: '', chi_nhanh_id: 2 }];
    if (/^INSERT INTO oms_orders/.test(q)) { orders++; return { insertId: 600 + orders }; }
    if (/^INSERT INTO oms_zalo_don/.test(q)) { don.push(params); return {}; }
    if (/FROM oms_zalo_don z JOIN oms_orders o ON o.id=z.order_id WHERE/.test(q)) { donQ.push({ q, params }); return don.filter(d => params.includes(d[5])).map(d => ({ id: d[0], ngay_ve: d[4], san_pham: 'Máy đo', so_luong: 2, tong_tien: 500000, phi_ship: 0, trang_thai: 'Đơn mới' })); }
    return base.db(sql, params);
  };
  const s = await server(db);
  const MAY = 'abcDEF123_-abcDEF123_-xyz';
  const post = (p, b) => fetch(s.url + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zalo-May': MAY }, body: JSON.stringify(b) }).then(r => r.json());
  try {
    const r = await post('/oms/zalo/api/dat-hang', { product_id: 7, ten: 'Bình', sdt: '0912345678', dia_chi: '1 Trần Phú, Hà Nội', so_luong: 2 });
    assert.equal(r.ref, 1); assert.equal(r.checkout.amount, 500000); assert.ok(r.checkout.mac);
    assert.equal(orders, 0);
    // Mini app báo mã đơn Zalo, chưa có notify → chờ
    assert.deepEqual(await post('/oms/zalo/api/dat-hang/checkout', { ref: 1, orderId: 'Z1' }), { ok: true, id: null, cho: true });
    // Notify sai MAC → từ chối
    assert.equal((await post('/oms/zalo/checkout/notify', { data: { appId: '871', orderId: 'Z1', method: 'COD' }, mac: 'x' })).returnCode, -1);
    const n = await post('/oms/zalo/checkout/notify', { data: { appId: '871', orderId: 'Z1', method: 'COD' }, mac: hmac('PK', 'appId=871&orderId=Z1&method=COD') });
    assert.equal(n.returnCode, 1);
    await new Promise(ok => setTimeout(ok, 100));
    const k = await post('/oms/zalo/api/dat-hang/checkout', { ref: 1, orderId: 'Z1' });
    assert.equal(k.id, 601); assert.equal(orders, 1);
    // Gọi lại không tạo thêm đơn; mã đơn khác → từ chối
    assert.equal((await post('/oms/zalo/api/dat-hang/checkout', { ref: 1, orderId: 'Z1' })).id, 601);
    assert.equal(orders, 1);
    const ins = base.calls.find(c => /INSERT INTO oms_orders/.test(c.sql));
    assert.equal(ins, undefined); // đơn tạo qua db giả của test này
    // Đơn ghi mã máy → "Đơn của tôi" xem được bằng mã máy (Zalo chặn xác thực khách với máy chủ ngoài VN)
    assert.equal(don[0][0], 601); assert.equal(don[0][5], MAY);
    const dct = await fetch(s.url + '/oms/zalo/api/don-cua-toi', { headers: { 'X-Zalo-May': MAY } });
    assert.equal(dct.status, 200); const ds = await dct.json();
    assert.equal(ds.length, 1); assert.equal(ds[0].id, 601); assert.equal(ds[0].trang_thai, 'Chờ xác nhận');
    // mã máy khác → không thấy đơn; mã quá ngắn (đoán được) → không nhận
    assert.deepEqual(await (await fetch(s.url + '/oms/zalo/api/don-cua-toi', { headers: { 'X-Zalo-May': 'khac'.repeat(8) } })).json(), []);
    assert.equal((await fetch(s.url + '/oms/zalo/api/don-cua-toi', { headers: { 'X-Zalo-May': 'ngan' } })).status, 401);
  } finally { s.close(); }
});
