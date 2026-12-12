// Zalo Mini App (oms-zalo.js): hàm thuần + luồng đặt hàng với DB giả
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { giaOf, checkDatHang, promotionBody, miniLink, mountZalo, hetHanBh, khopTenSp, ytId, parseVideos, tinBh } from '../oms-zalo.js';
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
