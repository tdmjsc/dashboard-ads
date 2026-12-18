import test from 'node:test';
import assert from 'node:assert/strict';
import { quyen, laRieng, chuyen, nutCho, demViec, lapHomNay, hanCuaLap, vnToUtc, thongKe, duLieuBaoCao, vanBanBaoCao, layJson, khopNguoi, ADMIN } from '../oms-cong-viec.js';

const giao = (o = {}) => ({ id: 1, loai: 'giao', trang_thai: 'moi', nguoi_giao: 'sep', nguoi_lam: 'nv', nguoi_duyet: 'sep', can_duyet: 1, phuong_an: '[]',
  han: '', created_at: '2026-12-10 01:00:00', cap_nhat_at: '2026-12-10 01:00:00', ...o });
const sep = { username: 'sep', role: 'admin' }, nv = { username: 'nv', role: 'sale' }, lead = { username: 'lead', role: 'marketing' }, la = { username: 'la', role: 'kho' };

test('quyền: người làm / người giao / lead / người ngoài', () => {
  const t = giao();
  assert.deepEqual(quyen(t, nv), { lam: true, duyet: false, quanLy: false, xem: true });
  assert.equal(quyen(t, sep).duyet, true);
  assert.equal(quyen(t, lead, { team: new Set(['nv']) }).quanLy, true);
  assert.equal(quyen(t, la).xem, false);
});

test('việc tự giao cho mình: chỉ người đó thấy (kể cả admin / lead không thấy)', () => {
  const t = giao({ nguoi_giao: 'nv', nguoi_lam: 'nv', nguoi_duyet: 'nv', trang_thai: 'dang_lam', can_duyet: 0 });
  assert.equal(laRieng(t), true);
  assert.equal(quyen(t, nv).xem, true);
  assert.equal(quyen(t, nv).lam, true);
  assert.deepEqual(quyen(t, sep), { lam: false, duyet: false, quanLy: false, xem: false });
  assert.equal(quyen(t, lead, { team: new Set(['nv']) }).xem, false);
  // admin tự giao cho mình: admin khác không thấy
  assert.equal(quyen(giao({ nguoi_giao: 'sep', nguoi_lam: 'sep' }), { username: 'sep2', role: 'admin' }).xem, false);
  // đề xuất / việc người khác giao: vẫn như cũ
  assert.equal(laRieng(giao({ loai: 'de_xuat', nguoi_giao: 'nv', nguoi_lam: 'nv', nguoi_duyet: ADMIN })), false);
  assert.equal(laRieng(giao()), false);
  assert.equal(quyen(giao(), sep).xem, true);
});

test('vòng đời: nhận → gửi duyệt → trả lại → gửi lại → duyệt', () => {
  let t = giao();
  const qn = quyen(t, nv), qs = quyen(t, sep);
  assert.equal(chuyen(t, 'nhan', qn).tt, 'dang_lam');
  t = { ...t, trang_thai: 'dang_lam' };
  assert.match(chuyen(t, 'xong', qn).err, /Gửi duyệt/);
  assert.equal(chuyen(t, 'gui_duyet', qn).tt, 'cho_duyet');
  t = { ...t, trang_thai: 'cho_duyet' };
  assert.ok(chuyen(t, 'duyet', qn).err, 'người làm không tự duyệt');
  assert.ok(chuyen(t, 'tra_lai', qs, {}).err, 'trả lại phải có lý do');
  assert.equal(chuyen(t, 'tra_lai', qs, { ly_do: 'thiếu ảnh' }).tt, 'tra_lai');
  t = { ...t, trang_thai: 'tra_lai' };
  assert.equal(chuyen(t, 'gui_duyet', qn).tt, 'cho_duyet');
  t = { ...t, trang_thai: 'cho_duyet' };
  assert.equal(chuyen(t, 'duyet', qs).tt, 'xong');
  assert.deepEqual(nutCho(t, qs), ['duyet', 'tra_lai', 'huy']);
});

test('việc không cần duyệt: người làm bấm Xong', () => {
  const t = giao({ can_duyet: 0, trang_thai: 'dang_lam' });
  assert.equal(chuyen(t, 'xong', quyen(t, nv)).tt, 'xong');
  assert.ok(chuyen(t, 'gui_duyet', quyen(t, nv)).err);
});

test('đề xuất: chỉ người duyệt được duyệt, nhiều phương án phải chọn 1', () => {
  const t = giao({ loai: 'de_xuat', trang_thai: 'cho_duyet', nguoi_giao: 'nv', nguoi_duyet: ADMIN, phuong_an: '["A","B"]' });
  const qn = quyen(t, nv);
  assert.ok(chuyen(t, 'xong', qn).err, 'người đề xuất không tự đóng');
  assert.ok(chuyen(t, 'duyet', qn).err);
  const qs = quyen(t, sep);
  assert.match(chuyen(t, 'duyet', qs, {}).err, /phương án/);
  assert.equal(chuyen(t, 'duyet', qs, { pa_chon: 1 }).tt, 'xong');
  assert.equal(chuyen(t, 'huy', qn).tt, 'huy', 'người đề xuất rút lại được');
});

test('đếm: chờ tôi duyệt (cả @admin), cần làm, trễ hạn, nghỉ treo', () => {
  const now = '2026-12-13 05:00:00';
  const rows = [
    giao({ id: 1, trang_thai: 'cho_duyet' }),
    giao({ id: 2, loai: 'de_xuat', trang_thai: 'cho_duyet', nguoi_giao: 'nv', nguoi_duyet: ADMIN }),
    giao({ id: 3, trang_thai: 'dang_lam', han: '2026-12-12 10:00:00' }),
    giao({ id: 4, trang_thai: 'moi', han: '2026-12-13 15:00:00', cap_nhat_at: '2026-12-13 04:00:00' }),
    giao({ id: 5, trang_thai: 'tra_lai' }),
  ];
  const ds = demViec(rows, sep, {}, now);
  assert.equal(ds.choToiDuyet, 2);
  assert.equal(ds.treHanQl, 1);
  assert.equal(ds.nghiTreo, 1); // #3 không cập nhật từ 10/12 (#4 mới cập nhật)
  const dn = demViec(rows, nv, {}, now);
  assert.equal(dn.canLam, 3);
  assert.equal(dn.treHan, 1);
  assert.equal(dn.sapHan, 1);
  assert.equal(dn.traLai, 1);
  assert.equal(dn.tong, 3);
});

test('việc lặp lại', () => {
  assert.equal(lapHomNay({ kieu: 'ngay', thu: '' }, '2026-12-13'), true);
  assert.equal(lapHomNay({ kieu: 'ngay', thu: '1,2,3,4,5,6' }, '2026-12-13'), false); // 13/12/2026 là Chủ nhật
  assert.equal(lapHomNay({ kieu: 'tuan', thu: '1' }, '2026-12-14'), true);
  assert.equal(lapHomNay({ kieu: 'thang', ngay_thang: 31 }, '2026-11-30'), true);
  assert.equal(lapHomNay({ kieu: 'thang', ngay_thang: 5 }, '2026-12-05'), true);
  assert.equal(hanCuaLap({ han_gio: 0 }, new Date('2026-12-13T02:00:00Z')), '2026-12-13 16:59:00');
  assert.equal(hanCuaLap({ han_gio: 4 }, new Date('2026-12-13T02:00:00Z')), '2026-12-13 06:00:00');
});

test('giờ VN → UTC', () => {
  assert.equal(vnToUtc('2026-12-13T17:30'), '2026-12-13 10:30:00');
  assert.equal(vnToUtc('2026-12-13'), '2026-12-13 16:59:00');
  assert.equal(vnToUtc('abc'), '');
});

test('thống kê tháng + báo cáo sáng', () => {
  const rows = [
    giao({ id: 1, trang_thai: 'xong', nguoi_lam_ten: 'NV', han: '2026-12-05 10:00:00', gui_duyet_at: '2026-12-05 09:00:00', xong_at: '2026-12-06 01:00:00', created_at: '2026-12-01 01:00:00' }),
    giao({ id: 2, trang_thai: 'xong', nguoi_lam_ten: 'NV', han: '2026-12-05 10:00:00', xong_at: '2026-12-07 01:00:00', created_at: '2026-12-01 01:00:00', so_tra_lai: 2 }),
    giao({ id: 3, trang_thai: 'dang_lam', nguoi_lam_ten: 'NV', han: '2026-12-08 10:00:00', created_at: '2026-12-02 01:00:00' }),
  ];
  const [p] = thongKe(rows, '2026-11-30 17:00:00', '2026-12-31 17:00:00', '2026-12-13 00:00:00');
  assert.equal(p.xong, 2); assert.equal(p.dungHan, 1); assert.equal(p.treHan, 1); assert.equal(p.tyLeDungHan, 50); assert.equal(p.quaHanMo, 1); assert.equal(p.traLai, 2);
  const d = duLieuBaoCao([...rows, giao({ id: 9, trang_thai: 'xong', tieu_de: 'x', xong_at: '2026-12-12 03:00:00' })], '2026-12-13', '2026-12-13 01:00:00');
  assert.equal(d.xongHomQua.length, 1);
  assert.equal(d.treHan.length, 1);
  assert.match(vanBanBaoCao(d), /Trễ hạn/);
});

test('AI: đọc JSON bọc ``` + khớp tên người', () => {
  assert.deepEqual(layJson('Đây:\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(layJson('ok {"viec":[1]} xong'), { viec: [1] });
  const ng = [{ username: 'mkt.anh', ten: 'Lê Thị Ánh' }, { username: 'mkt.anhtuyet', ten: 'Lê Thị Ánh Tuyết' }, { username: 'kho1', ten: 'Nguyễn Văn Kho' }];
  assert.equal(khopNguoi('Lê Thị Ánh', ng).username, 'mkt.anh');
  assert.equal(khopNguoi('Kho', ng).username, 'kho1');
  assert.equal(khopNguoi('Ánh', ng)?.username, 'mkt.anh'); // tên gọi = chữ cuối, chỉ 1 người
  assert.equal(khopNguoi('Lan', ng), null);
});

test('đặt SP test: PTSP gửi admin, admin bấm Đã đặt / Không đặt, PTSP không tự đóng', () => {
  const ptsp = { username: 'kien', role: 'product' };
  let t = giao({ loai: 'dat_hang', trang_thai: 'cho_duyet', nguoi_giao: 'kien', nguoi_lam: 'kien', nguoi_duyet: ADMIN });
  const qp = quyen(t, ptsp), qa = quyen(t, sep);
  assert.equal(qp.xem, true);
  assert.ok(chuyen(t, 'xong', qp).err);
  assert.ok(chuyen(t, 'duyet', qp).err);
  assert.deepEqual(nutCho(t, qp), ['huy']);
  assert.deepEqual(nutCho(t, qa), ['duyet', 'tra_lai', 'huy']);
  assert.equal(chuyen(t, 'duyet', qa).tt, 'xong');
  assert.equal(chuyen(t, 'tra_lai', qa, { ly_do: 'hết hàng' }).tt, 'tra_lai');
  // Không đặt → PTSP sửa / gửi lại
  t = { ...t, trang_thai: 'tra_lai' };
  assert.equal(chuyen(t, 'gui_duyet', quyen(t, ptsp)).tt, 'cho_duyet');
  // Người ngoài không xem được
  assert.equal(quyen(t, la).xem, false);
});

test('thưởng: admin duyệt → Xong, không duyệt → Huỷ (bắt buộc lý do), xét lại → Chờ duyệt', () => {
  const t = { loai: 'thuong', trang_thai: 'cho_duyet', nguoi_lam: '@thuong', nguoi_giao: '@thuong', nguoi_duyet: ADMIN, can_duyet: 1, phuong_an: '[]' };
  const ad = quyen(t, { username: 'kt', role: 'admin' });
  assert.equal(chuyen(t, 'duyet', ad).tt, 'xong');
  assert.ok(chuyen(t, 'tra_lai', ad).err);
  assert.equal(chuyen(t, 'tra_lai', ad, { ly_do: 'sai số' }).tt, 'huy');
  assert.ok(chuyen(t, 'xong', ad).err);
  assert.equal(chuyen({ ...t, trang_thai: 'huy' }, 'mo_lai', ad).tt, 'cho_duyet');
  assert.ok(chuyen({ ...t, trang_thai: 'xong' }, 'mo_lai', ad).err);
  const nv = quyen(t, { username: 'nv', role: 'marketing' });
  assert.equal(nv.xem, false);
  assert.deepEqual(nutCho(t, ad), ['duyet', 'tra_lai', 'huy']);
});
