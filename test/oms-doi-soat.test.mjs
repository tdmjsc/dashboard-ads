import test from 'node:test';
import assert from 'node:assert/strict';
import { docBangKe, gopTheoMa, phanLoai, soTien } from '../oms-doi-soat.js';

// Dòng giống file ViettelPost "Báo cáo chi tiết bảng kê" 19/12/2026
const rows = [
  ['Mã vận đơn', 'Mã KH', 'Người nhận', 'Số điện thoại', 'Địa chỉ', 'Ngày tạo bưu phẩm', 'Ngày phát thành công', 'Tiền thu hộ(VNĐ)', 'Tiền cước (VNĐ)', 'Tiền thu về (VNĐ)'],
  ['159284051036', 'DGI16464', 'Le thi anh', '0929139986', 'x', '07/12/2026 18:03:06', '16/12/2026 10:21:50', '390000', '0', '390000'],
  ['CH159488369494', 'DGI16464', 'Nguyễn thị lượng', '', 'x', '17/12/2026 15:30:56', '', '0', '7501', '-7501'],
  ['159488369494', 'DGI16464', 'Nguyễn thị lượng', '', 'x', '10/12/2026', '', '0', '15000', '-15000'],
  ['160125126145', 'DGI16464', 'Cô Xuân', '0985822743', 'x', '', '17/12/2026 12:22:01', 360000, 15000, 345000],
  ['', '', '', '', '', '', '', '', '', ''],
];

test('đọc bảng kê VTP + gộp dòng CH vào mã gốc', () => {
  const { ds, cot } = docBangKe(rows);
  assert.equal(cot.ma, 0); assert.equal(cot.cod, 7); assert.equal(cot.cuoc, 8); assert.equal(cot.thuVe, 9); assert.equal(cot.ngayPhat, 6);
  assert.equal(ds.length, 4);
  const g = gopTheoMa(ds);
  assert.equal(g.length, 3);
  const h = g.find(x => x.ma === '159488369494');
  assert.equal(h.phiHoan, 7501); assert.equal(h.cuoc, 15000); assert.equal(h.thuVe, -22501); assert.ok(h.coDongHoan && h.coDongChinh);
  assert.equal(soTien('-7.501'), -7501);
});

test('phân loại', () => {
  const g = gopTheoMa(docBangKe(rows).ds);
  const by = m => g.find(x => x.ma === m);
  assert.equal(phanLoai(by('159284051036'), { trang_thai: 'Ship thành công', tong_tien: 390000, phi_ship: 0, dat_coc: 0 }).tt, 'khop');
  assert.equal(phanLoai(by('159284051036'), { trang_thai: 'Ship thành công', tong_tien: 360000, phi_ship: 30000, dat_coc: 0 }).tt, 'khop');
  const l = phanLoai(by('159284051036'), { trang_thai: 'Ship thành công', tong_tien: 400000 });
  assert.equal(l.tt, 'lech'); assert.equal(l.tick, false); assert.equal(l.duoc, true);
  const h = phanLoai(by('159488369494'), { trang_thai: 'Hoàn thành công', tong_tien: 390000 });
  assert.equal(h.tt, 'hoan'); assert.equal(h.tick, true);
  assert.equal(phanLoai(by('159488369494'), { trang_thai: 'Đang ship', tong_tien: 390000 }).duoc, false);
  const d = phanLoai(by('160125126145'), { trang_thai: 'Đang ship', tong_tien: 360000 });
  assert.equal(d.tt, 'dang_ship'); assert.equal(d.tick, false); assert.equal(d.duoc, true);
  assert.equal(phanLoai(by('160125126145'), { trang_thai: 'Ship thành công', tong_tien: 360000, da_doi_soat: 1 }).tt, 'da_ds');
  assert.equal(phanLoai(by('160125126145'), null).tt, 'khong_co');
});

test('không có cột mã vận đơn', () => {
  assert.ok(docBangKe([['a', 'b'], [1, 2]]).loi);
});
