// Giao SP mới PTSP → marketing (giao-viec.js): hàm thuần + luồng giao → kiểm tra → phạt với dữ liệu Ads giả
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { cuaSo, quyetDinh, khopSp, mountGiaoViec } from '../giao-viec.js';

const nt = s => String(s || '').replace(/[đĐ]/g, 'd').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const linkNorm = u => String(u || '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
const pathOf = L => { const i = L.indexOf('/'); return i > 0 && /\./.test(L.slice(0, i)) ? L.slice(i) : (L.startsWith('/') ? L : ''); };
const H = { nt, linkNorm, pathOf };

test('cuaSo: từ ngày giao tới min(hôm nay, hạn)', () => {
  const t = { ngayGiao: '2026-12-01', han: '2026-12-06' };
  assert.deepEqual(cuaSo(t, '2026-12-03'), ['2026-12-01', '2026-12-02', '2026-12-03']);
  assert.equal(cuaSo(t, '2026-12-20').length, 6);
});

test('quyetDinh: chỉ phạt khi quá hạn và đủ dữ liệu mọi ngày', () => {
  const t = { ngayGiao: '2026-12-01', han: '2026-12-02' };
  assert.equal(quyetDinh(t, { ngay: '2026-12-01' }, {}, '2026-12-09'), 'da_chay');
  assert.equal(quyetDinh(t, null, {}, '2026-12-02'), 'cho');
  assert.equal(quyetDinh(t, null, { '2026-12-01': true }, '2026-12-03'), 'cho');   // thiếu ngày 2
  assert.equal(quyetDinh(t, null, { '2026-12-01': true, '2026-12-02': true }, '2026-12-03'), 'phat');
});

test('khopSp: link Đăng ký link OMS của SP / đơn OMS của nhóm, không ghép chuỗi con', () => {
  const t = { tenSp: 'Vòng tập lực tay' };
  const pats = ['tdmjsc.com/vongtapluc'];
  const c = { name: 'TD5 - Ánh', adsets: [] };
  assert.match(khopSp(t, c, { ads: [{ land: ['https://www.tdmjsc.com/vongtapluc/?fbclid=1'] }] }, { ...H, pats }), /link đăng ký/);
  assert.match(khopSp(t, c, { ads: [{ land: ['https://tdmjs.com/vongtapluc'] }] }, { ...H, pats }), /link đăng ký/);   // khác tên miền, cùng đường dẫn
  assert.equal(khopSp(t, c, { ads: [{ land: ['https://tdmjsc.com/vongtapluctaythongminh'] }] }, { ...H, pats }), '');
  assert.equal(khopSp(t, c, { ads: [] }, { ...H, pats, orderSp: ['vong tap luc tay'] }), 'đơn OMS của nhóm');
  assert.equal(khopSp(t, { name: 'TD5 Ánh Vòng tập lực tay' }, { ads: [] }, { ...H, pats }), '');  // tên camp không tính
});

test('luồng: PTSP giao → NV có camp đúng SP thành đã chạy, NV không chạy bị phạt khi quá hạn', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-'));
  const app = express();
  let user = { user: 'kien', role: 'product', manager: 'Đào Trung Kiên' };
  app.use((req, res, next) => { req.session = { user }; next(); });
  const days = {}; let goi = 0;
  global.__omsProductList = async () => [{ id: 7, ten_sp: 'Vòng tập lực tay' }, { id: 8, ten_sp: 'Hud' }];
  global.__omsLinkProducts = async () => [{ url_pattern: 'https://tdmjsc.com/vongtapluc', product_id: 7, ten_sp: 'Vòng tập lực tay' },
    { url_pattern: 'tdmjsc.com/khac', product_id: 8, ten_sp: 'Hud' }];
  const { kiemTra } = mountGiaoViec(app, {
    express, DATA_DIR: dir, ...H, callG: async (f, ...a) => (typeof f === 'function' ? f(...a) : []),
    getCampaignsDay: async d => { goi++; return { camps: days[d] || [], complete: true }; },
    listMkt: () => ['Lê Thị Ánh', 'Vũ Hà Giang'],
    loginsOfNV: nvs => nvs.includes('Vũ Hà Giang') ? ['mkt.giang'] : [],
  });
  const srv = app.listen(0); const base = 'http://127.0.0.1:' + srv.address().port;
  const post = (u, b) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
  try {
    let r = await post('/api/giao-viec/task', { action: 'add', tenSp: 'Vòng tập lực tay', linkWeb: 'https://tdmjsc.com/vongtapluc', linkDoc: 'https://docs.google.com/x', nhan: ['Lê Thị Ánh'], ngayGiao: '2020-01-01' });
    assert.equal(r.ok, true);
    let s = JSON.parse(fs.readFileSync(path.join(dir, 'giao-viec.json'), 'utf8'));
    const t = s.tasks[0];
    assert.equal(t.productId, '7');
    const today0 = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
    // SP mới chưa có trên OMS vẫn giao được (productId trống), nhắc admin + phamdung tạo SP trên Sandbox + OMS
    const nhac = []; global.__cvThongBao = async (to, m) => { nhac.push({ to, m }); };
    r = await post('/api/giao-viec/task', { action: 'add', tenSp: 'SP không có trên OMS', linkWeb: 'https://a.com/b', linkDoc: 'https://a.com/c', nhan: ['Vũ Hà Giang'] });
    assert.equal(r.ok, true);
    await new Promise(ok => setTimeout(ok, 20));
    // Tin giao SP cho NV đi qua bot Công Việc (không phải bot cảnh báo Ads), tới tài khoản Dashboard của NV
    const giao = nhac.filter(x => !x.to.includes('phamdung'));
    assert.equal(giao.length, 1); assert.deepEqual(giao[0].to, ['mkt.giang']);
    assert.match(giao[0].m.title, /Sản phẩm mới cần chạy quảng cáo/); assert.ok(!giao[0].m.tg.text.includes('Giao cho'));
    assert.equal(r.tg, 1);
    // Báo lại: chỉ NV còn chờ chạy, qua Công Việc
    const bl = await post('/api/giao-viec/bao-lai', { id: r.id });
    assert.equal(bl.ok, true); assert.equal(bl.soNv, 2); assert.equal(bl.tg, 1);
    assert.match(nhac.at(-1).m.title, /^🔁/); assert.deepEqual(nhac.at(-1).to, ['mkt.giang']);
    nhac.pop();
    const nhacSp = nhac.filter(x => x.to.includes('phamdung'));
    assert.equal(nhacSp.length, 1); assert.deepEqual(nhacSp[0].to, ['@admin', 'phamdung']); assert.match(nhacSp[0].m.title, /Sandbox \+ OMS/);
    const gm = await fetch(base + '/api/giao-viec').then(r => r.json());
    const tMoi = gm.tasks.find(x => x.tenSp === 'SP không có trên OMS');
    assert.equal(tMoi.productId, ''); assert.equal(tMoi.chuaOms, true);
    assert.equal(gm.tasks.find(x => x.tenSp === 'Vòng tập lực tay').chuaOms, undefined);
    assert.equal((await post('/api/giao-viec/task', { action: 'xoa', id: tMoi.id })).ok, false, 'PTSP không xoá được');
    user = { user: 'tdmjsc', role: 'admin' };
    assert.equal((await post('/api/giao-viec/task', { action: 'xoa', id: tMoi.id })).ok, true);
    user = { user: 'kien', role: 'product', manager: 'Đào Trung Kiên' };
    // Có OMS: SP mới tự thêm vào danh sách SP OMS (quản lý = PTSP, ngày đăng = ngày giao), việc gắn id SP đó
    const themSp = []; global.__omsAddProduct = async a => { themSp.push(a); return { id: 99, moi: true }; };
    r = await post('/api/giao-viec/task', { action: 'add', tenSp: 'SP mới tinh', linkWeb: 'https://a.com/m', linkDoc: 'https://a.com/n', giaNhap: '215.000', giaBan: '399000' });
    assert.equal(r.ok, true); assert.equal(r.themOms, true);
    await new Promise(ok => setTimeout(ok, 20));
    assert.deepEqual(themSp, [{ id: '', ten: 'SP mới tinh', quanLy: 'Đào Trung Kiên', ngayDang: today0, giaNhap: 215000, giaBan: 399000, themMoi: true }]);
    // Giá nhập: PTSP / admin thấy, marketing không
    const gPt = await fetch(base + '/api/giao-viec').then(r => r.json());
    assert.equal(gPt.tasks.find(x => x.tenSp === 'SP mới tinh').giaNhap, 215000);
    user = { user: 'mkt.anh', role: 'viewer', employees: ['Lê Thị Ánh'] };
    const gMk = await fetch(base + '/api/giao-viec').then(r => r.text());
    const tMk = JSON.parse(gMk).tasks.find(x => x.tenSp === 'SP mới tinh');
    assert.equal(tMk.giaBan, 399000); assert.equal(tMk.giaNhap, undefined); assert.ok(!gMk.includes('215000'));
    user = { user: 'kien', role: 'product', manager: 'Đào Trung Kiên' };
    s = JSON.parse(fs.readFileSync(path.join(dir, 'giao-viec.json'), 'utf8'));
    const tTinh = s.tasks.find(x => x.tenSp === 'SP mới tinh');
    assert.equal(tTinh.productId, '99');
    assert.match(nhac.at(-1).m.body, /Đã tự thêm vào danh sách SP OMS/);
    delete global.__omsAddProduct;
    user = { user: 'tdmjsc', role: 'admin' };
    assert.equal((await post('/api/giao-viec/task', { action: 'xoa', id: tTinh.id })).ok, true);
    user = { user: 'kien', role: 'product', manager: 'Đào Trung Kiên' };
    delete global.__cvThongBao;
    const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
    assert.equal(t.ngayGiao, today, 'PTSP không chọn được ngày giao');
    // PTSP không chọn NV: giao cho mọi NV; không thấy NV / trạng thái
    assert.deepEqual(t.nhan.map(x => x.nv), ['Lê Thị Ánh', 'Vũ Hà Giang']);
    const gp = await fetch(base + '/api/giao-viec').then(r => r.json());
    assert.deepEqual(gp.tasks[0].nhan, []); assert.deepEqual(gp.nvList, []);
    // Giao trùng trong 7 ngày → hỏi lại
    r = await post('/api/giao-viec/task', { action: 'add', tenSp: 'vong tap luc tay', linkWeb: 'https://a.com/b', linkDoc: 'https://a.com/c', nhan: ['Vũ Hà Giang'] });
    assert.equal(r.trung, true);
    // SP chưa hết hạn: không kiểm tra, không gọi dữ liệu Ads
    const b0 = await kiemTra({ force: true });
    assert.equal(b0.cho, 0); assert.equal(goi, 0);
    // Admin dời ngày giao về quá khứ để thử phạt
    user = { user: 'tdmjsc', role: 'admin' };
    const ng = '2026-11-01';
    r = await post('/api/giao-viec/task', { action: 'update', id: t.id, tenSp: t.tenSp, linkWeb: t.linkWeb, linkDoc: t.linkDoc, nhan: ['Lê Thị Ánh', 'Vũ Hà Giang'], ngayGiao: ng });
    assert.equal(r.ok, true);
    days['2026-11-03'] = [{ name: 'TD5 - Ánh', employee: 'Lê Thị Ánh', adsets: [{ id: '1', name: 'n', spent: 50000, ads: [{ land: ['https://tdmjsc.com/vongtapluc'] }] }] },
      { name: 'TD8 - Giang - SP khác', employee: 'Vũ Hà Giang', adsets: [{ id: '2', name: 'n', spent: 90000, ads: [{ land: ['https://tdmjsc.com/khac'] }] }] }];
    const bao = await kiemTra({ force: true });
    assert.ok(goi > 0);
    assert.equal(bao.daChay, 1); assert.equal(bao.phat, 1);
    s = JSON.parse(fs.readFileSync(path.join(dir, 'giao-viec.json'), 'utf8'));
    const by = Object.fromEntries(s.tasks[0].nhan.map(x => [x.nv, x]));
    assert.equal(by['Lê Thị Ánh'].tt, 'da_chay'); assert.match(by['Lê Thị Ánh'].chay.theo, /link đăng ký OMS/);
    assert.equal(by['Vũ Hà Giang'].tt, 'phat'); assert.equal(by['Vũ Hà Giang'].phat.tien, 200000); assert.equal(by['Vũ Hà Giang'].phat.thang, '2026-11');
    // Lương MKT đọc phạt theo tháng, đánh dấu đã cộng
    let p = await fetch(base + '/api/giao-viec/phat?thang=2026-11').then(r => r.json());
    assert.equal(p.byNv['Vũ Hà Giang'].chuaTinh, 200000);
    await post('/api/giao-viec/phat/da-tinh', { thang: '2026-11', nv: 'Vũ Hà Giang', ids: [t.id] });
    p = await fetch(base + '/api/giao-viec/phat?thang=2026-11').then(r => r.json());
    assert.equal(p.byNv['Vũ Hà Giang'].chuaTinh, 0);
    // Đã cộng lương thì không miễn được
    r = await post('/api/giao-viec/nhan', { id: t.id, nv: 'Vũ Hà Giang', action: 'mien' });
    assert.equal(r.ok, false);
    // NV marketing chỉ thấy dòng của mình, không tạo việc được
    user = { user: 'mkt.anh', role: 'viewer', employees: ['Lê Thị Ánh'] };
    const g = await fetch(base + '/api/giao-viec').then(r => r.json());
    assert.deepEqual(g.tasks[0].nhan.map(x => x.nv), ['Lê Thị Ánh']);
    r = await post('/api/giao-viec/task', { action: 'add', tenSp: 'x' });
    assert.equal(r.ok, false);
    r = await post('/api/giao-viec/nhan', { id: t.id, nv: 'Lê Thị Ánh', action: 'xem' });
    assert.equal(r.ok, true);
  } finally { delete global.__omsProductList; delete global.__omsLinkProducts; srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
