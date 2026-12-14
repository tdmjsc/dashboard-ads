import test from 'node:test';
import assert from 'node:assert/strict';
import { CFG_MAC_DINH, chuanCfg, diemCPA, tienTuan, tinhThuong, congThang, thuHai, dtSp, canSp, khopTen } from '../thuong-mkt.js';

const cfg = () => chuanCfg({ ...CFG_MAC_DINH(), batDau: '2026-12-07', mocDonDaNhan: {} });
// dòng SP 1 ngày: không tiền nhập → DTT = DT
const sp0 = (...nvs) => Object.fromEntries(nvs.map(nv => [nv, { items: [] }]));
const row = (nv, o) => ({ nv, tongDon: 0, chot: 0, doanhThu: 0, chiTieu: 0, ...o });

test('bảng điểm CPA + tiền tuần', () => {
  const c = cfg();
  assert.equal(diemCPA(60000, c.cpa), 5);
  assert.equal(diemCPA(60001, c.cpa), 4);
  assert.equal(diemCPA(150000, c.cpa), 2);
  assert.equal(diemCPA(150001, c.cpa), 1);
  assert.equal(tienTuan(150, c.tuan), 0);
  assert.equal(tienTuan(151, c.tuan), 200000);
  assert.equal(tienTuan(200, c.tuan), 200000);
  assert.equal(tienTuan(201, c.tuan), 400000);
  assert.equal(tienTuan(801, c.tuan), 1000000);
});

test('ngày tháng', () => {
  assert.equal(thuHai('2026-12-14'), '2026-12-14');
  assert.equal(thuHai('2026-12-20'), '2026-12-14');
  assert.equal(congThang('2026-01-31', 1), '2026-02-28');
});

test('thưởng tuần: CPA = CPQC trước thuế / đơn phát sinh, điểm × đơn chốt, tiền theo đơn chốt người thắng', () => {
  const ngay = {};
  // tuần 7–13/12: A CPA 50k (5 điểm) × 90 chốt = 450; B CPA trước thuế 100k (3 điểm) × 180 chốt = 540 → B thắng
  // (CPA sau thuế của B = 111k vẫn 3 điểm; A sau thuế 55,5k vẫn 5 điểm — kiểm tra dùng trước thuế ở test dưới)
  ngay['2026-12-07'] = { rows: [row('A', { tongDon: 100, chot: 90, chiTieu: 5.55e6, chiTieuGoc: 5e6 }), row('B', { tongDon: 200, chot: 180, chiTieu: 22.2e6, chiTieuGoc: 20e6 }), row('Admin', { tongDon: 999, chot: 999, chiTieu: 1 })] };
  const kq = tinhThuong({ thang: '2026-12', homNay: '2026-12-20', ngay, spMoi: [], cfg: cfg() });
  const t = kq.tuan.find(x => x.tu === '2026-12-07');
  assert.equal(t.nguoiThang, 'B');
  assert.equal(t.nvs.find(x => x.nv === 'B').cpa, 100000);
  assert.equal(t.nvs.find(x => x.nv === 'B').diemTong, 540);
  assert.equal(t.tien, 200000);   // 180 đơn chốt → 150 < x ≤ 200
  assert.equal(kq.tong.B.tuan, 200000);
  assert.ok(!kq.tong.Admin);
});

test('mốc đơn: 1 lần / người, nhảy mốc chỉ tính mốc cao nhất', () => {
  const ngay = {
    '2026-12-08': { rows: [row('A', { chot: 20 })] },
    '2026-12-09': { rows: [row('A', { chot: 300 })] },
    '2026-12-10': { rows: [row('A', { chot: 100 })] },   // mốc thấp hơn đã nhận → không thưởng
  };
  const c = { ...cfg(), dk40: false };
  const kq = tinhThuong({ thang: '2026-12', homNay: '2026-12-20', ngay, spMoi: [], cfg: c });
  const theo = kq.ngay.filter(x => x.nv === 'A').map(x => [x.ngay, x.chon.map(y => y.loai + y.tien).join()]);
  assert.deepEqual(theo, [['2026-12-08', 'mocDon200000'], ['2026-12-09', 'mocDon3000000']]);
});

test('Daily Deals vs mốc đơn cùng ngày: lấy khoản cao nhất; điều kiện CPQC < 40%', () => {
  const ngay = {
    '2026-12-08': { rows: [row('A', { chot: 20, doanhThu: 100e6, chiTieu: 30e6 })], sp: sp0('A') },  // deal 1tr > mốc 20 đơn 200k
    '2026-12-09': { rows: [row('A', { chot: 20, doanhThu: 100e6, chiTieu: 50e6 })], sp: sp0('A') },  // QC 50% → không deal; mốc 20 vẫn còn
  };
  const kq = tinhThuong({ thang: '2026-12', homNay: '2026-12-20', ngay, spMoi: [], cfg: cfg() });
  const d8 = kq.ngay.find(x => x.ngay === '2026-12-08'), d9 = kq.ngay.find(x => x.ngay === '2026-12-09');
  assert.deepEqual(d8.chon.map(x => x.loai), ['deal']);
  assert.deepEqual(d8.boQua.map(x => x.loai), ['mocDon']);
  assert.deepEqual(d9.chon.map(x => x.loai + x.tien), ['mocDon200000']);
  assert.equal(kq.tong.A.ngay, 1200000);
  // tắt điều kiện 40% → ngày 9 được deal 1tr (mốc 20 đã nhận hôm 8? không — hôm 8 chọn deal nên mốc chưa dùng)
  const kq2 = tinhThuong({ thang: '2026-12', homNay: '2026-12-20', ngay, spMoi: [], cfg: { ...cfg(), dk40: false } });
  assert.equal(kq2.tong.A.ngay, 2000000);
});

test('DTT = DT − tiền nhập; CPQC < 40% DTT', () => {
  // DT 100tr, tiền nhập 60tr → DTT 40tr → deal mốc 30tr 200k; CPQC 15tr < 40% × 40tr = 16tr → đạt
  const it = [{ ten: 'Gel', doanhSo: 100e6, giaVon: 60e6 }];
  const ngay = { '2026-12-08': { rows: [row('A', { doanhThu: 100e6, chiTieuGoc: 15e6, chiTieu: 16.65e6 })], sp: { A: { items: it } } } };
  let kq = tinhThuong({ thang: '2026-12', homNay: '2026-12-20', ngay, spMoi: [], cfg: cfg() });
  assert.deepEqual(kq.ngay[0].chon.map(x => x.loai + x.tien), ['deal200000']);
  assert.equal(kq.ngay[0].dtt, 40e6);
  // CPQC sau thuế 16,65tr ≥ 16tr → không đạt
  kq = tinhThuong({ thang: '2026-12', homNay: '2026-12-20', ngay, spMoi: [], cfg: chuanCfg({ ...cfg(), cpqcThue: 'sau' }) });
  assert.equal(kq.ngay.length, 0);
  ngay['2026-12-08'].rows[0].chiTieuGoc = 17e6;   // 17tr ≥ 16tr → không đạt
  kq = tinhThuong({ thang: '2026-12', homNay: '2026-12-20', ngay, spMoi: [], cfg: cfg() });
  assert.equal(kq.ngay.length, 0);
});

test('mốc đơn đã thưởng trước (tên ngắn)', () => {
  assert.ok(khopTen('Trịnh Đức Phương', 'Đức Phương'));
  assert.ok(!khopTen('Trịnh Đức Phương', 'Phương Đức'));
  const ngay = { '2026-12-08': { rows: [row('Trịnh Đức Phương', { chot: 350 }), row('Vũ Hà Giang', { chot: 60 })] } };
  const kq = tinhThuong({ thang: '2026-12', homNay: '2026-12-20', ngay, spMoi: [], cfg: { ...cfg(), dk40: false, mocDonDaNhan: { 'Đức Phương': 300, 'Giang': 50 } } });
  assert.equal(kq.ngay.length, 0);   // 300 / 50 đã nhận
  assert.deepEqual(Object.keys(CFG_MAC_DINH().mocDonDaNhan).length, 8);
});

test('thưởng nóng SP mới: trong 1 tháng từ ngày đăng, mỗi mốc 1 lần', () => {
  const spMoi = [{ ten_sp: 'Máy massage cổ', ngay_dang: '2026-11-20' }];
  const c = { ...cfg(), dk40: false };
  const ngay = {
    '2026-12-08': { rows: [row('A', { doanhThu: 40e6 })], sp: { A: { items: [{ ten: 'MÁY MASSAGE CỔ', doanhSo: 35e6 }] } } },
    '2026-12-09': { rows: [row('A', { doanhThu: 40e6 })], sp: { A: { items: [{ ten: 'Máy massage cổ', doanhSo: 35e6 }] } } },
    '2026-12-21': { rows: [row('A', { doanhThu: 60e6 })], sp: { A: { items: [{ ten: 'Máy massage cổ', doanhSo: 60e6 }] } } },
  };
  const kq = tinhThuong({ thang: '2026-12', homNay: '2026-12-25', ngay, spMoi, cfg: c });
  const A = kq.ngay.filter(x => x.nv === 'A');
  // 8/12: nóng 30tr = 400k vs deal 30tr = 200k → nóng. 9/12: mốc 30tr đã nhận → deal 200k. 21/12: hết hạn SP mới → deal 50tr 500k
  assert.deepEqual(A.map(x => x.chon.map(y => y.loai + y.tien).join()), ['nong400000', 'deal200000', 'deal500000']);
  assert.deepEqual(canSp(ngay['2026-12-08'], '2026-12-08', spMoi, c), ['A']);
  // hết hạn SP mới vẫn cần dòng SP để tính DTT cho Daily Deals (DT 60tr ≥ 15tr); DT dưới mốc nhỏ nhất thì không
  assert.deepEqual(canSp(ngay['2026-12-21'], '2026-12-21', spMoi, c), ['A']);
  assert.deepEqual(canSp({ rows: [row('A', { doanhThu: 14e6 })] }, '2026-12-21', spMoi, c), []);
  assert.equal(dtSp([{ ten: 'Gel', doanhSo: 5 }], 'Máy massage cổ'), 0);
});
