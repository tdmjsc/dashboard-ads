import test from 'node:test';
import assert from 'node:assert/strict';
import { kiemTraHd, tinhGiaXuat, baoCaoTon, congNo, ctTuDon, slSo, ngayVN } from '../oms-ke-toan-hang.js';

test('slSo đọc số lượng kiểu VN', () => {
  assert.equal(slSo('1,5'), 1.5);
  assert.equal(slSo('1.000'), 1000);
  assert.equal(slSo(2), 2);
  assert.equal(slSo('abc'), 0);
});

test('kiemTraHd: mua hàng nhập kho tính tổng, thuế, chiết khấu', () => {
  const c = kiemTraHd({ loai_ct: 'mua_kho', ngay_ht: '2026-12-10', kho_id: 3, dong: [
    { product_id: 1, ten_hang: 'Gel', so_luong: '10', don_gia: '50.000', ck_pct: 10, thue: '8' },
    { product_id: 2, ten_hang: 'Máy', so_luong: 2, don_gia: 100000, kho_id: 4 },
  ] });
  assert.equal(c.dong[0].thanh_tien, 500000);
  assert.equal(c.dong[0].ck_tien, 50000);
  assert.equal(c.dong[0].tien_thue, 36000);
  assert.equal(c.dong[0].kho_id, 3);
  assert.equal(c.dong[1].kho_id, 4);
  assert.equal(c.tong_tt, 500000 - 50000 + 36000 + 200000);
  assert.equal(c.tt_tt, 'chua');
});

test('kiemTraHd: lỗi thường gặp', () => {
  assert.throws(() => kiemTraHd({ loai_ct: 'xx', ngay_ht: '2026-12-10', dong: [] }), /Loại/);
  assert.throws(() => kiemTraHd({ loai_ct: 'nk_3', ngay_ht: '2026-12-10', kho_id: 1, dong: [{ ten_hang: 'A', so_luong: 1 }] }), /mã hàng/);
  assert.throws(() => kiemTraHd({ loai_ct: 'ck_1', ngay_ht: '2026-12-10', kho_id: 1, kho_den_id: 1, dong: [{ product_id: 1, ten_hang: 'A', so_luong: 1 }] }), /Kho nhập/);
  assert.throws(() => kiemTraHd({ loai_ct: 'ban_1', ngay_ht: '2026-12-10', tt_tt: 'ngay', pt_tt: 'nh', dong: [{ ten_hang: 'DV', so_luong: 1, don_gia: 1 }] }), /tài khoản/);
  // Bán dịch vụ không cần mã hàng / kho
  const c = kiemTraHd({ loai_ct: 'ban_1', ngay_ht: '2026-12-10', dong: [{ ten_hang: 'Phí vận chuyển', so_luong: 1, don_gia: 30000 }] });
  assert.equal(c.tong_tt, 30000);
});

test('tinhGiaXuat: bình quân tức thời, chuyển kho, trả lại', () => {
  const r = (id, loai, ngay, sl, tt, extra = {}) => ({ id, hd_id: id, product_id: 7, kho_id: 1, kho_den_id: 0, so_luong: sl, thanh_tien: tt, ck_tien: 0, loai_ct: loai, ngay_ht: ngay, ...extra });
  const rows = [
    r(3, 'ban_1', '2026-12-02', 5, 0),            // xuất 5 → BQ (10×100 + 10×130)/20 = 115 → 575
    r(1, 'mua_kho', '2026-12-01', 10, 1000),       // 10 × 100
    r(2, 'mua_kho', '2026-12-02', 10, 1300),       // cùng ngày nhập trước xuất
    r(4, 'ck_1', '2026-12-03', 5, 0, { kho_den_id: 2 }), // chuyển 5 sang kho 2 → 575
    r(5, 'xk_3', '2026-12-04', 2, 0, { kho_id: 2 }),     // kho 2 BQ 115 → 230
    r(6, 'tra_ban', '2026-12-05', 1, 0),          // nhập lại theo BQ kho 1 = 115
  ];
  const { gia, ton } = tinhGiaXuat(rows);
  assert.equal(gia[3], 575);
  assert.equal(gia[4], 575);
  assert.equal(gia[5], 230);
  assert.equal(gia[6], 115);
  assert.deepEqual([ton['1|7'].sl, ton['1|7'].gt], [11, 2300 - 575 - 575 + 115]);
  assert.deepEqual([ton['2|7'].sl, ton['2|7'].gt], [3, 345]);
  const bc = baoCaoTon(tinhGiaXuat(rows).moves, '2026-12-02', '2026-12-31').find(x => x.key === '1|7');
  assert.equal(bc.dau_sl, 10); assert.equal(bc.dau_gt, 1000);
  assert.equal(bc.nhap_sl, 11); assert.equal(bc.xuat_sl, 10);
  assert.equal(bc.cuoi_sl, 11);
});

test('tinhGiaXuat: xuất quá tồn lấy giá bình quân gần nhất, hết hàng thì giá trị về 0', () => {
  const rows = [
    { id: 1, hd_id: 1, product_id: 1, kho_id: 1, so_luong: 2, thanh_tien: 200, loai_ct: 'nk_3', ngay_ht: '2026-12-01' },
    { id: 2, hd_id: 2, product_id: 1, kho_id: 1, so_luong: 3, thanh_tien: 0, loai_ct: 'xk_3', ngay_ht: '2026-12-02' },
  ];
  const { gia, ton } = tinhGiaXuat(rows);
  assert.equal(gia[2], 300);
  assert.equal(ton['1|1'].sl, -1);
});

test('congNo', () => {
  assert.deepEqual(congNo(1000, 0, 0), { con: 1000, tt: 'Chưa thanh toán' });
  assert.deepEqual(congNo(1000, 200, 300), { con: 500, tt: 'Thanh toán một phần' });
  assert.deepEqual(congNo(1000, 0, 1000), { con: 0, tt: 'Đã thanh toán' });
});

test('ctTuDon: đơn OMS → chứng từ bán hàng', () => {
  const sps = [{ id: 5, ma_sp: 'VT00014', ten_sp: 'Gel Đuổi Chuột ÔTÔ' }];
  const o = { id: 3600, san_pham: 'gel đuổi chuột ôtô', so_luong: 3, tong_tien: 490000, giam_gia: 47000, phi_ship: 30000, ten_kh: 'Nha Tuan',
    dia_chi_full: '12 Lê Lợi', da_xuat_hd: 1, so_hd: '17193', hd_series: '2C26MTD', ma_van_don: 'S1' };
  const b = ctTuDon(o, sps, {}, 2, '2026-12-11');
  const c = kiemTraHd(b);
  assert.equal(c.dong[0].product_id, 5);
  assert.equal(c.dong[0].thanh_tien, 537000);
  assert.equal(c.dong[0].ck_tien, 47000);
  assert.equal(c.dong[1].ten_hang, 'Phí vận chuyển');
  assert.equal(c.tong_tt, 520000);
  assert.equal(c.so_hd, '17193');
  assert.equal(c.lap_hd, 1);
  // Ghép tay theo bảng oms_ton_sp_map (combo 2 hộp = hệ số 2)
  const b2 = ctTuDon({ ...o, san_pham: 'Combo 2 gel', giam_gia: 0, phi_ship: 0 }, sps, { 'ten:combo 2 gel': { product_id: 5, he_so: 2 } }, 2, '2026-12-11');
  assert.equal(b2.dong[0].so_luong, 6);
  assert.equal(b2.dong.length, 1);
  // Không ghép được SP → dòng không có mã hàng (không trừ kho)
  assert.equal(ctTuDon({ ...o, san_pham: 'Lạ' }, sps, {}, 2, '2026-12-11').chuaGhepSp, true);
});

test('ngayVN', () => {
  assert.equal(ngayVN('2026-12-10 18:30:00'), '2026-12-11');
  assert.equal(ngayVN(''), '');
});
