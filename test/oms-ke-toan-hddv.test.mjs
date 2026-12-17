import test from 'node:test';
import assert from 'node:assert/strict';
import { ngayGdt, chiaThang, gonGdt, thueGdt, dongGdt, ctTuHddv } from '../oms-ke-toan-hddv.js';
import { kiemTraHd } from '../oms-ke-toan-hang.js';

// Dạng hoá đơn mua vào của cổng hoadondientu.gdt.gov.vn (tên trường theo công cụ tra cứu phổ biến, chưa đối chiếu tài khoản thật)
const x = { id: 'abc', nbmst: '0312345678', nbten: 'CÔNG TY TNHH A', nbdchi: 'Q1, HCM', khmshdon: 1, khhdon: 'C26TAA', shdon: 123,
  tdlap: '2026-12-04T17:00:00Z', tgtcthue: 200000, tgtthue: 16000, tgtttbso: 216000, tthai: 1, ttxly: 5, mhdon: 'M1-26-XYZ' };
const ct = { hdhhdvu: [
  { stt: 1, ten: 'Gel đuổi chuột', dvtinh: 'Hộp', sluong: 10, dgia: 15000, thtien: 150000, ltsuat: '8%', tchat: 1 },
  { stt: 2, ten: 'Phí vận chuyển', dvtinh: '', sluong: 1, dgia: 60000, thtien: 60000, tsuat: 0.08, tchat: 1 },
  { stt: 3, ten: 'Chiết khấu', thtien: 10000, tchat: 3 },
  { stt: 4, ten: 'Giao giờ hành chính', tchat: 4 },
] };
const sps = [{ id: 2, ma_sp: 'VT00014', ten_sp: 'Gel đuổi chuột' }];

test('ngày + chia tháng', () => {
  assert.equal(ngayGdt('2026-12-04T17:00:00Z'), '2026-12-05');
  assert.equal(ngayGdt('2026-12-06'), '2026-12-06');
  assert.deepEqual(chiaThang('2026-11-20', '2027-01-03'), [['2026-11-20', '2026-11-30'], ['2026-12-01', '2026-12-31'], ['2027-01-01', '2027-01-03']]);
});

test('bản gọn + thuế suất', () => {
  const g = gonGdt(x, 'query');
  assert.equal(g.ky, '1C26TAA'); assert.equal(g.shdon, '123'); assert.equal(g.ngay, '2026-12-05'); assert.equal(g.tong, 216000);
  assert.equal(thueGdt({ ltsuat: '10%' }), '10'); assert.equal(thueGdt({ ltsuat: 'KCT' }), ''); assert.equal(thueGdt({ tsuat: 0.05 }), '5'); assert.equal(thueGdt({}), '');
});

test('chứng từ mua: dòng chưa ghép mã → không qua kho, chiết khấu chia dòng', () => {
  const b = ctTuHddv(gonGdt(x, 'query'), dongGdt(ct), sps, {}, 7, { ma: 'NCC01', ten: 'A' });
  assert.equal(b.loai_ct, 'mua_dv'); assert.equal(b.dong.length, 2); assert.equal(b.chuaGhepSp, 1);
  assert.equal(b.dong[0].product_id, 2); assert.equal(b.dong[0].kho_id, 0); assert.equal(b.dong[0].thue, '8');
  assert.equal(b.dong.reduce((a, d) => a + d.ck_tien, 0), 10000);
  assert.equal(b.dt_ma, 'NCC01'); assert.equal(b.so_hd, '123'); assert.equal(b.ky_hieu_hd, '1C26TAA'); assert.equal(b.nhan_hd, 1);
  const c = kiemTraHd(b);
  assert.equal(c.tong_tt, 200000 + 16000);
});

test('mọi dòng ghép được mã → nhập kho', () => {
  const b = ctTuHddv(gonGdt(x, 'query'), dongGdt({ hdhhdvu: [ct.hdhhdvu[0]] }), sps, {}, 7, null);
  assert.equal(b.loai_ct, 'mua_kho'); assert.equal(b.kho_id, 7); assert.equal(b.dong[0].kho_id, 7); assert.equal(b.dong[0].so_luong, 10);
  assert.doesNotThrow(() => kiemTraHd(b));
});

test('không có dòng hàng → 1 dòng theo tổng chưa thuế', () => {
  const b = ctTuHddv(gonGdt(x, 'sco'), [], sps, {}, 7, null);
  assert.equal(b.loai_ct, 'mua_dv'); assert.equal(b.dong[0].thanh_tien, 200000);
});

test('ctChiTuHddv: mỗi thuế suất 1 dòng hạch toán + dòng thuế, tiền thuế theo hoá đơn', async () => {
  const { ctChiTuHddv } = await import('../oms-ke-toan-hddv.js');
  const inv = { shdon: '123', ngay: '2026-12-05', nbmst: '0312345678', nbten: 'CÔNG TY A', nbdchi: 'HN', tgtcthue: 290000, tgtthue: 21001, tong: 311001 };
  const r = ctChiTuHddv(inv, [
    { loai: 1, ten: 'A', tien: 200000, ck: 0, thue: '8' }, { loai: 1, ten: 'B', tien: 100000, ck: 0, thue: '5' },
    { loai: 3, ten: 'CK', tien: 10000, thue: '5' }, { loai: 2, ten: 'KM', tien: 50000, thue: '8' }, { loai: 4, ten: 'ghi chú' }], { ma: 'NCC01', ten: 'A' });
  assert.deepEqual(r.dong.map(d => d.so_tien), [200000, 90000]);
  assert.deepEqual(r.thue.map(x => x.pt_thue), ['8', '5']);
  assert.equal(r.thue.reduce((a, x) => a + x.tien_thue, 0), 21001);
  assert.equal(r.thue[0].so_hd, '123'); assert.equal(r.thue[0].mst_ncc, '0312345678'); assert.equal(r.ct.dt_ma, 'NCC01');
  const r2 = ctChiTuHddv({ ...inv, tgtcthue: 100000, tgtthue: 8000 }, [], null);
  assert.deepEqual([r2.dong[0].so_tien, r2.thue[0].pt_thue, r2.thue[0].tien_thue], [100000, '8', 8000]);
});
