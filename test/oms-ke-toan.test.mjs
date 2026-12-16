import { test } from 'node:test';
import assert from 'node:assert/strict';
import { soCtKe, kieuCt, anhHuong, tinhSoDu, kiemTraCt, docSo } from '../oms-ke-toan.js';

test('số chứng từ kế tiếp theo tiền tố', () => {
  assert.equal(soCtKe([], 'PT'), 'PT00001');
  assert.equal(soCtKe(['PT00001', 'PT00052', 'PC00099', 'PTX1'], 'PT'), 'PT00053');
  assert.equal(soCtKe(['NTTK00352'], 'NTTK'), 'NTTK00353');
  assert.equal(soCtKe(['UNC0000009'], 'UNC'), 'UNC0000010');
});

test('loại chứng từ → tên + tiền tố như MISA', () => {
  assert.deepEqual(kieuCt('tm_thu_4'), { ten: 'Phiếu thu', tienTo: 'PT' });
  assert.deepEqual(kieuCt('tm_chi_6'), { ten: 'Phiếu chi', tienTo: 'PC' });
  assert.deepEqual(kieuCt('nh_thu_1'), { ten: 'Thu tiền gửi', tienTo: 'NTTK' });
  assert.deepEqual(kieuCt('nh_chi_6'), { ten: 'Ủy nhiệm chi', tienTo: 'UNC' });
});

test('số dư: rút tiền gửi về quỹ / gửi tiền vào NH / chuyển nội bộ', () => {
  assert.deepEqual(anhHuong({ loai_ct: 'tm_thu_4', tong_tien: 300, tk_id: 1 }), [{ quy: 'tm', so: 300 }, { tk: 1, so: -300 }]);
  assert.deepEqual(anhHuong({ loai_ct: 'tm_chi_5', tong_tien: 50, tk_id: 2 }), [{ quy: 'tm', so: -50 }, { tk: 2, so: 50 }]);
  const r = tinhSoDu([
    { loai_ct: 'tm_thu_5', tong_tien: 1000, tk_id: 0, tk_den_id: 0 },
    { loai_ct: 'tm_chi_6', tong_tien: 200, tk_id: 0, tk_den_id: 0 },
    { loai_ct: 'tm_thu_4', tong_tien: 300, tk_id: 1, tk_den_id: 0 },
    { loai_ct: 'nh_thu_1', tong_tien: 5000, tk_id: 1, tk_den_id: 0 },
    { loai_ct: 'nh_cknb', tong_tien: 700, tk_id: 1, tk_den_id: 2 },
  ], 100, [{ id: 1, so_du_dau: 10 }, { id: 2, so_du_dau: 0 }]);
  assert.equal(r.tonQuy, 100 + 1000 - 200 + 300);
  assert.equal(r.tk[1], 10 - 300 + 5000 - 700);
  assert.equal(r.tk[2], 700);
});

test('kiểm tra chứng từ', () => {
  const ok = kiemTraCt({ loai_ct: 'tm_chi_6', ngay_ht: '2026-12-11', dong: [{ dien_giai: 'Mua nước', so_tien: '120.000' }, { dien_giai: '', so_tien: '' }] });
  assert.equal(ok.tong_tien, 120000);
  assert.equal(ok.dong.length, 1);
  assert.equal(ok.ngay_ct, '2026-12-11');
  assert.equal(ok.ly_do, 'Chi khác');
  assert.throws(() => kiemTraCt({ loai_ct: 'x', ngay_ht: '2026-12-11', dong: [{ so_tien: 1 }] }), /Loại/);
  assert.throws(() => kiemTraCt({ loai_ct: 'tm_chi_6', ngay_ht: '2026-12-11', dong: [] }), /dòng/);
  assert.throws(() => kiemTraCt({ loai_ct: 'nh_thu_1', ngay_ht: '2026-12-11', dong: [{ so_tien: 5 }] }), /Nộp vào tài khoản/);
  assert.throws(() => kiemTraCt({ loai_ct: 'nh_cknb', ngay_ht: '2026-12-11', tk_id: 1, tk_den_id: 1, dong: [{ so_tien: 5 }] }), /khác/);
  assert.throws(() => kiemTraCt({ loai_ct: 'tm_thu_5', ngay_ht: '2026-12-10', ngay_ct: '2026-12-11', dong: [{ so_tien: 5 }] }), /sau ngày hạch toán/);
});

test('đọc số tiền bằng chữ', () => {
  assert.equal(docSo(0), 'Không đồng');
  assert.equal(docSo(15), 'Mười lăm đồng');
  assert.equal(docSo(21), 'Hai mươi mốt đồng');
  assert.equal(docSo(105), 'Một trăm linh năm đồng');
  assert.equal(docSo(1001), 'Một nghìn không trăm linh một đồng');
  assert.equal(docSo(1250000), 'Một triệu hai trăm năm mươi nghìn đồng');
  assert.equal(docSo(300099000), 'Ba trăm triệu không trăm chín mươi chín nghìn đồng');
  assert.equal(docSo(1000000000), 'Một tỷ đồng');
  assert.equal(docSo(1750265897), 'Một tỷ bảy trăm năm mươi triệu hai trăm sáu mươi lăm nghìn tám trăm chín mươi bảy đồng');
});

test('Chi mua ngoài có hóa đơn: tiền thuế cộng vào tổng tiền (như MISA UNC00301)', async () => {
  const { kiemTraCt: k, tienThueTu } = await import('../oms-ke-toan.js');
  const { thueTheoDong } = await import('../oms-ke-toan-bao-cao.js');
  assert.equal(tienThueTu(810000, '8'), 64800);
  assert.equal(tienThueTu(810000, 'KCT'), 0);
  const c = k({ loai_ct: 'nh_chi_5', tk_id: 1, ngay_ht: '2026-11-18', dong: [{ dien_giai: 'Phô tô A4', so_tien: 810000 }],
    thue: [{ co_hd: 1, pt_thue: '8', tien_thue: 64800, so_hd: '1032', ten_ncc: 'IN GIA VŨ' }] });
  assert.equal(c.tong_tien, 874800);
  assert.equal(c.thue[0].gia_tri, 810000);
  assert.equal(c.thue[0].ngay_hd, '2026-11-18');
  // Không có hoá đơn → không thuế; loại khác bỏ thuế
  assert.equal(k({ loai_ct: 'nh_chi_5', tk_id: 1, ngay_ht: '2026-11-18', dong: [{ so_tien: 100 }], thue: [{ co_hd: 0, tien_thue: 10 }] }).tong_tien, 100);
  assert.equal(k({ loai_ct: 'nh_chi_6', tk_id: 1, ngay_ht: '2026-11-18', dong: [{ so_tien: 100 }], thue: [{ tien_thue: 10 }] }).tong_tien, 100);
  // Không gộp: dòng thuế đi theo đúng dòng hạch toán (dòng trống bị bỏ thì thuế của nó cũng bỏ)
  const c2 = k({ loai_ct: 'tm_chi_4', ngay_ht: '2026-11-18', dong: [{ so_tien: 100 }, { so_tien: '' }, { so_tien: 200 }],
    thue: [{ tien_thue: 10 }, { tien_thue: 99 }, { tien_thue: 20 }] });
  assert.deepEqual(c2.thue.map(x => x.tien_thue), [10, 20]);
  assert.equal(c2.tong_tien, 330);
  // Gộp: chia thuế theo tỉ lệ số tiền
  assert.deepEqual(thueTheoDong({ gop_hd: 1 }, [{ so_tien: 100 }, { so_tien: 300 }], [{ tien_thue: 40 }]), [10, 30]);
  assert.deepEqual(thueTheoDong({ gop_hd: 0 }, [{ so_tien: 100 }, { so_tien: 300 }], [{ tien_thue: 8 }, { tien_thue: 24 }]), [8, 24]);
});
