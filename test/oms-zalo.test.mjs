// Zalo Mini App (oms-zalo.js): hàm thuần + luồng đặt hàng với DB giả
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { giaOf, checkDatHang, promotionBody, miniLink, mountZalo, hetHanBh, khopTenSp } from '../oms-zalo.js';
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

test('kích hoạt bảo hành: xác thực Zalo, ghép đơn theo SĐT + tên SP, hạn theo số tháng, trả dòng cũ khi còn hạn', async () => {
  const calls = [];
  let bh = null; // dòng oms_zalo_bh đã ghi
  const db = async (sql, params = []) => {
    calls.push({ sql, params });
    if (/FROM oms_products p JOIN oms_zalo_sp z ON z.product_id=p.id\s+WHERE z.bh_thang>0/.test(sql))
      return [{ id: 7, ten_sp: 'Máy đo huyết áp', hinh_anh: '', ten_hien: '', anh: '', bh_thang: 12 }, { id: 8, ten_sp: 'Nhiệt kế', hinh_anh: '', ten_hien: '', anh: '', bh_thang: 6 }];
    if (/FROM oms_config/.test(sql)) return [];
    if (/SELECT sdt FROM oms_zalo_khach/.test(sql)) return [{ sdt: '' }];
    if (/FROM oms_zalo_don z JOIN oms_orders o/.test(sql)) return [];
    if (/SELECT id, san_pham FROM oms_orders WHERE sdt_norm=/.test(sql)) return [{ id: 900, san_pham: 'Nhiệt kế' }, { id: 901, san_pham: 'Máy đo huyết áp Omron' }];
    if (/SELECT \* FROM oms_zalo_bh WHERE zalo_id=\? AND product_id=\? AND \(het_han/.test(sql)) return bh ? [bh] : [];
    if (/^\s*INSERT IGNORE INTO oms_zalo_bh/.test(sql)) {
      const [zalo_id, product_id, ten_sp, sdt, order_id, nguon, bh_thang, ngay, het_han, kich_hoat_at] = params;
      bh = { id: 1, zalo_id, product_id, ten_sp, sdt, order_id, nguon, bh_thang, ngay, het_han, kich_hoat_at };
      return { affectedRows: 1 };
    }
    if (/SELECT \* FROM oms_zalo_bh WHERE zalo_id=\? AND product_id=\? AND ngay=\?/.test(sql)) return bh ? [bh] : [];
    if (/FROM oms_zalo_bh b\s+LEFT JOIN oms_zalo_sp/.test(sql)) return bh ? [bh] : [];
    return [];
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opt) => String(url).startsWith('https://graph.zalo.me/v2.0/me?')
    ? new Response(JSON.stringify(opt.headers.access_token === 'tk-ok' ? { id: 'Z1', name: 'Bình' } : { error: -501 }), { status: 200 })
    : realFetch(url, opt);
  const s = await server(db);
  const post = body => realFetch(s.url + '/oms/zalo/api/bao-hanh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({ access_token: 'sai', product_id: 7 })).status, 401);
    assert.equal((await post({ access_token: 'tk-ok' })).status, 400); // có SP bảo hành mà không chọn
    assert.equal((await post({ access_token: 'tk-ok', product_id: 99 })).status, 404);
    assert.equal((await post({ access_token: 'tk-ok', product_id: 7, sdt: '123' })).status, 400);
    const r = await post({ access_token: 'tk-ok', product_id: 7, sdt: '+84 912 345 678', nguon: 'bao-hanh' });
    assert.equal(r.status, 201);
    const j = await r.json();
    assert.equal(j.bao_hanh.order_id, 901); // đơn cùng SĐT có tên SP khớp, bỏ đơn Nhiệt kế
    assert.equal(j.bao_hanh.bh_thang, 12);
    assert.equal(j.bao_hanh.het_han, hetHanBh(j.bao_hanh.ngay, 12));
    assert.equal(bh.sdt, '0912345678'); assert.equal(bh.nguon, 'bao-hanh');
    assert.ok(calls.some(c => /INSERT INTO oms_zalo_khach/.test(c.sql) && c.params[0] === 'Z1'));
    assert.equal(s.logs.at(-1)[2], 'Kích hoạt bảo hành');
    // lần 2 còn hạn → trả dòng cũ, không ghi thêm
    const n = calls.filter(c => /INSERT IGNORE INTO oms_zalo_bh/.test(c.sql)).length;
    const r2 = await (await post({ access_token: 'tk-ok', product_id: 7 })).json();
    assert.equal(r2.da_co, true); assert.equal(r2.bao_hanh.id, 1);
    assert.equal(calls.filter(c => /INSERT IGNORE INTO oms_zalo_bh/.test(c.sql)).length, n);
    // shop trả danh sách SP có bảo hành
    const shop = await (await realFetch(s.url + '/oms/zalo/api/shop')).json();
    assert.deepEqual(shop.sp_bh.map(p => [p.id, p.bh_thang]), [[7, 12], [8, 6]]);
  } finally { s.close(); globalThis.fetch = realFetch; }
});
