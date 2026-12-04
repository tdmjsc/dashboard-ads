import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maThung, idTuMa, ttTheoSo, soMacDinh, tongHopPhien } from '../oms-kho-hang.js';

test('mã thùng ↔ id, nhận cả link trong QR', () => {
  assert.equal(maThung(123), 'T000123');
  assert.equal(idTuMa('T000123'), 123);
  assert.equal(idTuMa(' t123 '), 123);
  assert.equal(idTuMa('https://ads.tdmjsc.com/oms-kho-hang.html?thung=T000045'), 45);
  assert.equal(idTuMa('DHLOG123'), 0);
  assert.equal(idTuMa('123'), 0);
  assert.equal(idTuMa(''), 0);
});
test('trạng thái thùng theo số còn lại', () => {
  assert.equal(ttTheoSo(24, 24), 'nguyen');
  assert.equal(ttTheoSo(5, 24), 'mo');
  assert.equal(ttTheoSo(0, 24), 'het');
});
test('số mặc định khi quét', () => {
  assert.equal(soMacDinh({ trang_thai: 'nguyen', con_lai: 24, so_luong: 24 }), 24);
  assert.equal(soMacDinh({ trang_thai: 'mo', con_lai: 7, so_luong: 24 }), 7);
  assert.equal(soMacDinh({ trang_thai: 'khong_thay', con_lai: 0, so_luong: 24 }), 24);
});
test('tổng hợp phiên: chỉ SP đã đếm / toàn kho, thùng chưa quét', () => {
  const ton = { 1: 50, 2: 10, 3: 4 };
  const dong = [{ thung_id: 1, product_id: 1, so_luong: 24 }, { thung_id: 2, product_id: 1, so_luong: 7 },
    { thung_id: null, product_id: 2, so_luong: 3 }];
  const thung = [{ id: 1, product_id: 1 }, { id: 2, product_id: 1 }, { id: 3, product_id: 1 }, { id: 9, product_id: 3 }];
  const a = tongHopPhien(ton, dong, thung);
  assert.deepEqual(a.sp.map(s => [s.product_id, s.so_sach, s.dem, s.chenh, s.so_thung]), [[1, 50, 31, -19, 2], [2, 10, 3, -7, 0]]);
  assert.deepEqual(a.thungThieu.map(t => t.id), [3]);
  const b = tongHopPhien(ton, dong, thung, 'toan_kho');
  assert.deepEqual(b.sp.find(s => s.product_id === 3), { product_id: 3, so_sach: 4, dem: 0, chenh: -4, so_thung: 0 });
  assert.deepEqual(b.thungThieu.map(t => t.id), [3, 9]);
});
