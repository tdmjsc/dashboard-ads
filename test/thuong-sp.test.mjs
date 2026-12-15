import test from 'node:test';
import assert from 'node:assert/strict';
import { CFG_MAC_DINH, chuanCfg, mocNgayDat, mucCua, thuongThang, tinhThuongSp } from '../thuong-sp.js';

const cfg = (o = {}) => chuanCfg({ ...CFG_MAC_DINH(), batDau: '2026-12-01', dem: 'chot', ...o });

test('mốc đơn / ngày + mốc nối dài sau mốc 6', () => {
  const c = cfg();
  assert.equal(mocNgayDat(29, c), null);
  assert.deepEqual(mocNgayDat(30, c), { moc: 30, tien: 100000 });
  assert.deepEqual(mocNgayDat(99, c), { moc: 50, tien: 200000 });
  assert.deepEqual(mocNgayDat(400, c), { moc: 400, tien: 1000000 });
  assert.deepEqual(mocNgayDat(499, c), { moc: 400, tien: 1000000 });
  assert.deepEqual(mocNgayDat(500, c), { moc: 500, tien: 1200000 });
  assert.deepEqual(mocNgayDat(650, c), { moc: 600, tien: 1400000 });
});

test('thưởng tháng: SP mức cao tính cả ở mức thấp, 1 mốc + 1 mức lớn nhất', () => {
  const c = cfg();
  assert.equal(mucCua(599, c), 0); assert.equal(mucCua(600, c), 1); assert.equal(mucCua(1000, c), 2); assert.equal(mucCua(1800, c), 3);
  // 1 SP mức 1 + 2 SP mức 2 → mức 2 mốc 1 = 1tr
  assert.equal(thuongThang([700, 1200, 1300], c).tien, 1000000);
  // 6 SP mức 1 + 2 SP mức 2 → 8 SP mức 1 = 2tr
  assert.equal(thuongThang([600, 600, 600, 600, 600, 600, 1000, 1000], c).tien, 2000000);
  // Người dùng xác nhận 15/12/2026: 3 SP mức 1 + 1 SP mức 2 → 4 SP mức 1 = mức 1 mốc 2 = 1tr
  const v = thuongThang([600, 700, 800, 1200], c);
  assert.deepEqual([v.muc, v.moc, v.tien], [1, 2, 1000000]);
  // 2 SP mức 1 + 1 SP mức 2 → 3 SP mức 1 = mốc 1 = 500k
  assert.equal(thuongThang([600, 700, 1200], c).tien, 500000);
  // 1 mức 1 + 1 mức 2 → 2 SP mức 1 = 500k
  assert.equal(thuongThang([600, 1000], c).tien, 500000);
  // 2 SP mức 3 → 2tr
  const t = thuongThang([1800, 2000], c);
  assert.deepEqual([t.muc, t.moc, t.tien], [3, 1, 2000000]);
  assert.equal(thuongThang([600], c).tien, 0);
});

test('mỗi mốc / SP 1 lần, nhảy mốc chỉ tính mốc cao nhất, mốc đã nhận trước', () => {
  const r = (sp, chot, ql = 'Lan') => ({ sp, ql, contact: chot, chot });
  const ngay = {
    '2026-12-01': { rows: [r('Máy A', 50), r('Gel B', 120)] },
    '2026-12-02': { rows: [r('Máy A', 40), r('Gel B', 30)] },        // A 40 < 50 đã nhận → không
    '2026-12-03': { rows: [r('máy a', 310)] },                        // nhảy lên 300 → 800k
    '2026-12-04': { rows: [r('Máy A', 520), r('Hud', 60, 'Admin')] }, // 500 = 1,2tr; Hud admin không ai nhận
  };
  const kq = tinhThuongSp({ thang: '2026-12', homNay: '2026-12-10', ngay, cfg: cfg({ mocDaNhan: { 'Gel B': 100 } }) });
  assert.deepEqual(kq.ngay.map(a => [a.ngay, a.moc, a.tien, a.coPtsp]), [
    ['2026-12-01', 50, 200000, true],
    ['2026-12-03', 300, 800000, true],
    ['2026-12-04', 500, 1200000, true],
    ['2026-12-04', 50, 200000, false],
  ]);
  assert.equal(kq.tong.Lan.sp, 2200000);
  assert.equal(kq.tong.Admin, undefined);
  // Quản lý hiện tại thay cho tên trong cache
  const kq2 = tinhThuongSp({ thang: '2026-12', homNay: '2026-12-10', ngay, cfg: cfg({ mocDaNhan: {} }), qlOf: () => 'Hoa' });
  assert.equal(kq2.tong.Hoa.sp, 200000 + 400000 + 800000 + 1200000 + 200000);
});

test('tháng trước không cộng vào tháng này nhưng vẫn giữ mốc đã dùng', () => {
  const ngay = {
    '2026-11-30': { rows: [{ sp: 'A', ql: 'Lan', chot: 100, contact: 100 }] },
    '2026-12-01': { rows: [{ sp: 'A', ql: 'Lan', chot: 100, contact: 100 }] },
  };
  const kq = tinhThuongSp({ thang: '2026-12', homNay: '2026-12-02', ngay, cfg: cfg({ batDau: '2026-11-01' }) });
  assert.equal(kq.ngay.length, 0);
  assert.equal(kq.sp[0].don, 100);
});

test('mốc đã thưởng trước: tên ngắn khớp tên SP đầy đủ, nạp sẵn danh sách người dùng gửi', async () => {
  const { khopDaNhan, MOC_DA_NHAN } = await import('../thuong-sp.js');
  const nt = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, ' ').trim();
  assert.deepEqual(khopDaNhan(nt('Hud hiển thị tốc độ ô tô'), MOC_DA_NHAN, nt), { ten: 'Hud', moc: 100 });
  assert.equal(khopDaNhan(nt('Đèn sinh tồn TD-3'), MOC_DA_NHAN, nt).moc, 400);
  assert.equal(khopDaNhan(nt('Shudder'), MOC_DA_NHAN, nt), null);   // không khớp giữa từ
  assert.equal(CFG_MAC_DINH().mocDaNhan.Pickleball, 300);
  // Pickleball đã nhận mốc 300 → 300 đơn không thưởng, 400 đơn thưởng mốc 400
  const ngay = { '2026-12-01': { rows: [{ sp: 'Vợt Pickleball', ql: 'Lan', chot: 310 }] }, '2026-12-02': { rows: [{ sp: 'Vợt Pickleball', ql: 'Lan', chot: 420 }] } };
  const kq = tinhThuongSp({ thang: '2026-12', homNay: '2026-12-10', ngay, cfg: cfg({ mocDaNhan: undefined }) });
  assert.deepEqual(kq.ngay.map(a => [a.ngay, a.moc, a.truoc]), [['2026-12-02', 400, 300]]);
  assert.ok(kq.daNhanChuaKhop.includes('Hud') && !kq.daNhanChuaKhop.includes('Pickleball'));
});

test('báo duyệt: khoản SP sau khi hết ngày, thưởng tháng từ ngày 5 tháng sau; tin nhóm PTSP', async () => {
  const { thuongCanBao, noiDungThuongSp } = await import('../thuong-sp.js');
  const c = cfg({ mocDaNhan: {} });
  const r = (sp, chot, ql = 'Lan') => ({ sp, ql, contact: chot, chot });
  const ngay = { '2026-12-14': { rows: [r('A', 40)] }, '2026-12-16': { rows: [r('B', 60), r('C', 35, 'Admin')] }, '2026-12-17': { rows: [r('D', 30)] } };
  const kq = tinhThuongSp({ thang: '2026-12', homNay: '2026-12-17', ngay, cfg: c });
  const ds = thuongCanBao(kq, { homNay: '2026-12-17' });
  // 14/12 trước ngày báo, C của Admin, D hôm nay chưa xong → chỉ B
  assert.deepEqual(ds.map(a => a.key), ['sp|b|50']);
  assert.deepEqual(thuongCanBao(kq, { homNay: '2026-12-17', du: () => false }), []);
  const nd = noiDungThuongSp(ds[0], c);
  assert.match(nd.nhom, /Chúc mừng Lan/); assert.match(nd.nhom, /200\.000đ/); assert.match(nd.chiTiet, /nhóm PTSP/);
  // Thưởng tháng
  const thang = { thang: '2026-12', ngay: [], theoThang: [{ ql: 'Lan', dem: [2, 0, 0], muc: 1, moc: 1, soSp: 2, tien: 500000 }] };
  assert.equal(thuongCanBao(thang, { homNay: '2027-01-04' }).length, 0);
  const t = thuongCanBao(thang, { homNay: '2027-01-05' });
  assert.deepEqual(t.map(a => a.key), ['th|lan|2026-12']);
  assert.match(noiDungThuongSp(t[0], c).nhom, /tháng 12\/2026 có 2 sản phẩm/);
});

test('lệnh cài nhóm Telegram: /nhommkt, /nhomptsp', async () => {
  const { loaiNhomTuLenh } = await import('../oms-cong-viec.js');
  assert.equal(loaiNhomTuLenh('/nhommkt'), 'mkt');
  assert.equal(loaiNhomTuLenh('/nhomptsp@TdmBot'), 'ptsp');
  assert.equal(loaiNhomTuLenh('/nhom'), null);
});

test('mặc định đếm đơn phát sinh (contact), chọn được đơn chốt', () => {
  assert.equal(CFG_MAC_DINH().dem, 'contact');
  assert.equal(chuanCfg({}).dem, 'contact');
  assert.equal(chuanCfg({ dem: 'chot' }).dem, 'chot');
});

test('cộng đơn phát sinh Thái theo SP (gộp cùng tên với Sandbox, SP chỉ có đơn Thái)', () => {
  const c = cfg({ dem: 'contact', mocDaNhan: {} });
  const ngay = { '2026-12-03': { full: true, rows: [{ sp: 'Máy đo', ql: 'Lan', contact: 20, chot: 5 }] } };
  const thai = { '2026-12-03': [{ sp: 'Máy đo', ql: 'Lan', contact: 12, chot: 3 }, { sp: 'Gel', ql: 'Lan', contact: 31, chot: 1 }] };
  const kq = tinhThuongSp({ thang: '2026-12', homNay: '2026-12-10', ngay, cfg: c, thai });
  const md = kq.ngay.find(a => a.sp === 'Máy đo'), gel = kq.ngay.find(a => a.sp === 'Gel');
  assert.deepEqual([md.don, md.thai, md.moc], [32, 12, 30]);
  assert.deepEqual([gel.don, gel.thai, gel.moc], [31, 31, 30]);
  assert.equal(tinhThuongSp({ thang: '2026-12', homNay: '2026-12-10', ngay, cfg: c }).ngay.length, 0);
});
