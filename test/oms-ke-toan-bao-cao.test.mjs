import test from 'node:test';
import assert from 'node:assert/strict';
import { lapBaoCao, kmOf, kyTen, kyTruoc, cungKyNamTruoc, nganhOf, BAO_CAO } from '../oms-ke-toan-bao-cao.js';

// Dữ liệu mẫu: tồn đầu 10 cái giá 50.000 (1/11), mua 10 cái 70.000 (1/12), bán 4 cái 3/12 (đơn 2 dòng: hàng + ship),
// trả lại 1 cái 5/12, thu 300.000 theo hoá đơn 6/12, phiếu chi điện 500.000, trả lương 2.000.000, nộp thuế 100.000
function mau() {
  const hd = [
    { id: 1, nhom: 'nk', loai_ct: 'nk_3', so_ct: 'NK00001', ngay_ht: '2026-11-01', kho_id: 1, tong_tt: 500000, dt_ten: '', dien_giai: 'Tồn đầu' },
    { id: 2, nhom: 'mua', loai_ct: 'mua_kho', so_ct: 'NK00002', ngay_ht: '2026-12-01', kho_id: 1, tong_tt: 700000, dt_ma: 'NCC1', dt_ten: 'Công ty A', so_ngay_no: 10 },
    { id: 3, nhom: 'ban', loai_ct: 'ban_1', so_ct: 'BH00001', so_kho: 'XK00001', so_hd: '17100', ngay_ht: '2026-12-03', kho_id: 1, tong_tt: 830000, dt_ten: 'Khách A', nv: 'Lan' },
    { id: 4, nhom: 'tra_ban', loai_ct: 'tra_ban', so_ct: 'TLB00001', so_kho: 'NK00003', ngay_ht: '2026-12-05', kho_id: 1, tong_tt: 200000, dt_ten: 'Khách A', hd_lq_id: 3 },
    { id: 5, nhom: 'mua', loai_ct: 'mua_dv', so_ct: 'MH00001', ngay_ht: '2026-12-07', tong_tt: 300000, dt_ten: 'Viettel Post' },
  ];
  const hdDong = [
    { id: 11, hd_id: 1, product_id: 7, kho_id: 1, so_luong: 10, don_gia: 50000, thanh_tien: 500000, ck_tien: 0, tien_thue: 0, ten_hang: 'Gel', ma_hang: 'G1' },
    { id: 12, hd_id: 2, product_id: 7, kho_id: 1, so_luong: 10, don_gia: 70000, thanh_tien: 700000, ck_tien: 0, tien_thue: 0, ten_hang: 'Gel', ma_hang: 'G1' },
    { id: 13, hd_id: 3, product_id: 7, kho_id: 1, so_luong: 4, don_gia: 200000, thanh_tien: 800000, ck_tien: 0, tien_thue: 0, ten_hang: 'Gel', ma_hang: 'G1' },
    { id: 14, hd_id: 3, product_id: 0, kho_id: 0, so_luong: 1, don_gia: 30000, thanh_tien: 30000, ck_tien: 0, tien_thue: 0, ten_hang: 'Phí vận chuyển' },
    { id: 15, hd_id: 4, product_id: 7, kho_id: 1, so_luong: 1, don_gia: 200000, thanh_tien: 200000, ck_tien: 0, tien_thue: 0, ten_hang: 'Gel' },
    { id: 16, hd_id: 5, product_id: 0, kho_id: 0, so_luong: 1, don_gia: 300000, thanh_tien: 300000, ck_tien: 0, tien_thue: 0, ten_hang: 'Cước vận chuyển' },
  ];
  const ct = [
    { id: 21, loai_ct: 'tm_thu_hd', so: 'tm', chieu: 'thu', so_ct: 'PT00001', ngay_ht: '2026-12-06', ngay_ct: '2026-12-06', tong_tien: 300000, ly_do: 'Thu tiền Khách A', dt_ten: 'Khách A' },
    { id: 22, loai_ct: 'tm_chi_4', so: 'tm', chieu: 'chi', so_ct: 'PC00001', ngay_ht: '2026-12-08', ngay_ct: '2026-12-08', tong_tien: 500000, ly_do: 'Tiền điện tháng 11' },
    { id: 23, loai_ct: 'nh_chi_luong', so: 'nh', chieu: 'chi', so_ct: 'UNC00001', ngay_ht: '2026-12-10', ngay_ct: '2026-12-10', tong_tien: 2000000, tk_id: 1, ly_do: 'Trả lương', dt_ten: 'NV B' },
    { id: 24, loai_ct: 'tm_chi_thue', so: 'tm', chieu: 'chi', so_ct: 'PC00002', ngay_ht: '2026-12-10', ngay_ct: '2026-12-10', tong_tien: 100000, ly_do: 'Nộp thuế môn bài' },
    { id: 25, loai_ct: 'tm_chi_6', so: 'tm', chieu: 'chi', so_ct: 'PC00003', ngay_ht: '2026-12-11', ngay_ct: '2026-12-11', tong_tien: 50000, ly_do: 'Tiếp khách' },
  ];
  const ctDong = [
    { id: 31, ct_id: 21, so_tien: 300000, hd_id: 3, dien_giai: 'Thu tiền' },
    { id: 32, ct_id: 22, so_tien: 500000, khoan_muc: 'Điện', dien_giai: 'Tiền điện' },
    { id: 33, ct_id: 23, so_tien: 2000000, dien_giai: 'Lương tháng 11' },
    { id: 34, ct_id: 24, so_tien: 100000, dien_giai: 'Môn bài', khoan_muc: 'Lệ phí môn bài' },
    { id: 35, ct_id: 25, so_tien: 50000, dien_giai: 'Tiếp khách', cp_khl: 1 },
  ];
  return { ct, ctDong, hd, hdDong, tks: [{ id: 1, so_tk: '0451', ngan_hang: 'VCB', so_du_dau: 10000000 }], tonQuyDau: 1000000,
    sps: [{ id: 7, ma_sp: 'G1', ten_sp: 'Gel' }], khos: [{ id: 1, ten_kho: 'Kho BT5' }] };
}
const P = { since: '2026-12-01', until: '2026-12-31' };
const goc = r => r.rows.filter(x => !x.n && x.ref);

test('danh mục báo cáo: mã không trùng', () => {
  assert.equal(new Set(BAO_CAO.map(b => b.ma)).size, BAO_CAO.length);
  for (const b of BAO_CAO) assert.doesNotThrow(() => lapBaoCao(b.ma, mau(), P), b.ma);
});

test('kỳ, ngành, khoản mục', () => {
  assert.equal(kyTen('2026-12-01', '2026-12-31'), 'Tháng 12 năm 2026');
  assert.equal(kyTen('2026-10-01', '2026-12-31'), 'Quý 4 năm 2026');
  assert.equal(kyTen('2026-01-01', '2026-12-31'), 'Năm 2026');
  assert.deepEqual(kyTruoc('2026-12-01', '2026-12-31'), ['2026-11-01', '2026-11-30']);
  assert.deepEqual(kyTruoc('2026-03-01', '2026-03-31'), ['2026-02-01', '2026-02-28']);
  assert.deepEqual(kyTruoc('2026-12-05', '2026-12-11'), ['2026-11-28', '2026-12-04']);
  assert.deepEqual(cungKyNamTruoc('2028-02-01', '2028-02-29'), ['2027-02-01', '2027-02-28']);
  assert.equal(nganhOf('102 - Dịch vụ'), 102); assert.equal(nganhOf(''), 101);
  assert.equal(kmOf('Tiền điện tháng 11'), 'dv'); assert.equal(kmOf('Lương', 'tm_chi_6'), 'luong'); assert.equal(kmOf('x', 'nh_chi_luong'), 'luong');
  assert.equal(kmOf('Tiếp khách'), 'khac');
});

test('S2b: doanh thu thuần theo ngành, trả lại ghi âm, GTGT 1%', () => {
  const r = lapBaoCao('s2b', mau(), P);
  assert.deepEqual(goc(r).map(x => [x.c.so, x.c.tien, x.c.gtgt]), [['17100', 830000, 8300], ['TLB00001', -200000, -2000]]);
  assert.equal(r.foot[0].c.tien, 630000);
  assert.equal(r.tieuDe, 'SỔ DOANH THU BÁN HÀNG HÓA, DỊCH VỤ');
});

test('S2c: chi phí hợp lý (giá vốn BQ, dịch vụ, điện, lương; bỏ CP không hợp lý), TNCN theo tỷ lệ', () => {
  const r = lapBaoCao('s2c', mau(), { ...P, tncn: 17 });
  // BQ sau khi mua: (500.000 + 700.000) / 20 = 60.000 → bán 4 = 240.000, trả lại 1 = 60.000
  const cp = r.rows.filter(x => x.ref && x.ref.hd !== 3 && x.ref.hd !== 4 || (x.ref && x.c.so === 'XK00001') || (x.ref && x.c.so === 'NK00003'));
  const gv = r.rows.find(x => x.c.so === 'XK00001'), tl = r.rows.find(x => x.c.so === 'NK00003');
  assert.equal(gv.c.tien, 240000); assert.equal(tl.c.tien, -60000);
  assert.ok(cp.length);
  const tongCp = 240000 - 60000 + 300000 + 500000 + 2000000;
  assert.equal(r.foot[0].c.tien, 630000 - tongCp);
  assert.equal(r.foot[1].c.tien, 0); // lỗ → không có TNCN
  assert.ok(!r.rows.some(x => x.c.so === 'PC00003'), 'chi phí không hợp lý bị bỏ');
});

test('S2d: số dư đầu kỳ, nhập / xuất / tồn chạy', () => {
  const r = lapBaoCao('s2d', mau(), P);
  const d = r.rows.find(x => x.c.dg === 'Số dư đầu kỳ'), cuoi = r.rows.find(x => x.c.dg === 'Số dư cuối kỳ');
  assert.equal(d.c.tsl, 10); assert.equal(d.c.ttt, 500000);
  assert.equal(cuoi.c.tsl, 17); assert.equal(cuoi.c.ttt, 500000 + 700000 - 240000 + 60000);
  const xk = r.rows.find(x => x.c.so === 'XK00001'); assert.equal(xk.c.xsl, 4); assert.equal(xk.c.tsl, 16);
});

test('S2e / S6 / S7: tiền mặt, tiền gửi', () => {
  const e = lapBaoCao('s2e', mau(), P);
  assert.equal(e.rows.find(x => x.c.dg === 'Tiền mặt tồn cuối kỳ').c.thu, 1000000 + 300000 - 500000 - 100000 - 50000);
  assert.equal(e.rows.find(x => x.c.dg === 'Tiền gửi cuối kỳ').c.thu, 8000000);
  const s6 = lapBaoCao('s6', mau(), P);
  assert.equal(s6.foot[1].c.ton, 650000); assert.equal(s6.foot[0].c.thu, 300000);
  const s7 = lapBaoCao('s7', mau(), P);
  assert.equal(s7.rows.at(-1).c.con, 8000000);
});

test('Công nợ phải thu: còn nợ = tổng − đã thu − trả lại; tuổi nợ', () => {
  const r = lapBaoCao('thu_hd', mau(), P);
  assert.equal(r.rows[0].c.con, 830000 - 300000 - 200000);
  const th = lapBaoCao('thu_th', mau(), P);
  assert.equal(th.foot[0].c.cuoi, 330000);
  const tu = lapBaoCao('thu_tuoi', mau(), P);
  assert.equal(tu.foot[0].c.tong, 330000); assert.equal(tu.foot[0].c.b1, 330000); // quá hạn 28 ngày
  const tra = lapBaoCao('tra_tuoi', mau(), P);
  assert.equal(tra.foot[0].c.tong, 1000000); // 700.000 + 300.000 chưa trả
});

test('KQHĐKD + bán hàng theo mặt hàng (giá vốn, lãi gộp)', () => {
  const k = lapBaoCao('kqkd', mau(), P);
  assert.equal(k.rows[0].c.ky, 630000);
  const mh = lapBaoCao('ban_mh', mau(), P).rows.find(x => x.c.ma === 'G1');
  assert.equal(mh.c.sl, 4); assert.equal(mh.c.tra_sl, 1); assert.equal(mh.c.thuan, 600000); assert.equal(mh.c.gv, 180000); assert.equal(mh.c.lai, 420000);
  const s4 = lapBaoCao('s4', mau(), P);
  assert.equal(s4.foot[0].c.dn, 100000); assert.equal(s4.foot[0].c.pn, Math.round(630000 * 0.01) + Math.round(630000 * 0.005));
  const ton = lapBaoCao('ton_cheo', mau(), P);
  assert.equal(ton.rows[0].c.tsl, 17);
});
