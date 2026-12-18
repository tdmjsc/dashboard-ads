import test from 'node:test';
import assert from 'node:assert/strict';
import { unitsNganSach, chuanHoaDeXuat, parseBai, chuanHoaKeHoach, tienToMau } from '../ads-ai.js';

const camps = [
  { acc: '1', id: 'c1', name: 'TD5 - Ánh - Hud', employee: 'Ánh', on: true, budget: 600000, obj: 'kết quả',
    daily: [{ spent: 300000, results: 3 }],
    adsets: [{ id: 's1', name: 'N1', on: true, budget: 300000, spent: 200000, results: 2 }, { id: 's2', name: 'N2', on: true, budget: 300000, spent: 100000, results: 1 }] },
  { acc: '1', id: 'c2', name: 'TD5 - Ánh - CBO', employee: 'Ánh', on: true, budget: 500000, obj: 'kết quả',
    daily: [{ spent: 100000, results: 0 }], adsets: [{ id: 's3', name: 'N', on: true, budget: 0, spent: 100000, results: 0 }] },
  { acc: '1', id: 'c3', name: 'tắt', employee: 'Ánh', on: false, budget: 1, daily: [], adsets: [] },
];

test('unitsNganSach: nhóm có ngân sách riêng → nhóm; CBO → cả camp; camp tắt bỏ', () => {
  const u = unitsNganSach(camps, { c: { c1: 5, c2: 1 }, s: { s1: 3, s2: 1 } }, 1.1);
  assert.deepEqual(u.map(x => x.k + x.id), ['ss1', 'ss2', 'cc2']);
  assert.equal(u[0].spend, 220000);
  assert.equal(u[0].don, 3);
  assert.equal(u[2].don, 1);
});

test('chuanHoaDeXuat: kẹp %, bỏ mã lạ / trùng / hành động lạ, chặn maxBudget', () => {
  const units = [{ budget: 300000 }, { budget: 1000000 }, { budget: 200000 }];
  const r = chuanHoaDeXuat({ de_xuat: [
    { ma: 0, hanh_dong: 'tang', pct: 80, ly_do: 'rẻ' },
    { ma: 0, hanh_dong: 'giam', pct: 10 },
    { ma: 1, hanh_dong: 'tang', pct: 20 },
    { ma: 2, hanh_dong: 'tat', pct: 50 },
    { ma: 9, hanh_dong: 'tang', pct: 10 },
  ] }, units, { maxPct: 30, maxBudget: 1100000 });
  assert.equal(r.length, 2);
  assert.equal(r[0].moi, 390000); assert.equal(r[0].pct, 30);
  assert.equal(r[1].moi, 1100000);
});

test('parseBai', () => {
  assert.deepEqual(parseBai('123456_789012'), { story: '123456_789012' });
  assert.deepEqual(parseBai('https://www.facebook.com/permalink.php?story_fbid=789012&id=123456'), { story: '123456_789012' });
  assert.deepEqual(parseBai('https://facebook.com/123456/posts/789012'), { story: '123456_789012' });
  assert.deepEqual(parseBai('120210000000000'), { adId: '120210000000000' });
  assert.ok(parseBai('https://facebook.com/x/posts/pfbid0abc').loi);
  assert.equal(parseBai(''), null);
});

test('chuanHoaKeHoach + tienToMau', () => {
  const p = chuanHoaKeHoach({ ten_camp: 'X', nhom: [{ ten: 'A', ngan_sach: 12345678901, tuoi_min: 70, tuoi_max: 10, gioi_tinh: 'Nữ', so_thich: 'ô tô, xe hơi' }] }, { maxBudget: 2000000 });
  assert.deepEqual(p.nhom[0], { ten: 'A', ngan_sach: 2000000, tuoi_min: 18, tuoi_max: 65, gioi_tinh: 'nu', so_thich: ['ô tô', 'xe hơi'], giu: false });
  assert.equal(chuanHoaKeHoach({}).nhom.length, 1);
  assert.equal(tienToMau('TD5 - Ánh - Hud tốc độ'), 'TD5 - Ánh - ');
  assert.equal(tienToMau('Hud'), '');
});

test('chuanHoaKeHoach: giu = giữ đối tượng mẫu', () => {
  assert.equal(chuanHoaKeHoach({ nhom: [{ ten: 'A', giu: true }] }).nhom[0].giu, true);
  assert.equal(chuanHoaKeHoach({ nhom: [{ ten: 'A' }] }).nhom[0].giu, false);
});

/* ---------- Nhân viên AI tự lái (ads-ai-tu-lai.js) ---------- */
import { laCampAi, chuanNoiDung, specQc, kiemViec, CFG_TL } from '../ads-ai-tu-lai.js';

test('laCampAi: token đầu tên camp = mã', () => {
  assert.equal(laCampAi('AI - Gel đuổi chuột - 18/12', 'AI'), true);
  assert.equal(laCampAi('ai-Gel', 'AI'), true);
  assert.equal(laCampAi('TD5 - Ánh - AI test', 'AI'), false);
  assert.equal(laCampAi('AIR purifier', 'AI'), false);
});

test('specQc: ảnh / video của mẫu + chữ AI + link, nút mặc định SHOP_NOW', () => {
  const nd = chuanNoiDung({ chu: 'Nội dung quảng cáo đủ dài để dùng được nha', tieu_de: 'Tiêu đề', mo_ta: '' });
  const a = specQc({ pageId: '1', imageHash: 'h' }, nd, 'https://x.vn/sp');
  assert.deepEqual(a, { page_id: '1', link_data: { link: 'https://x.vn/sp', message: nd.chu, name: 'Tiêu đề', image_hash: 'h',
    call_to_action: { type: 'SHOP_NOW', value: { link: 'https://x.vn/sp' } } } });
  const v = specQc({ pageId: '1', cta: 'ORDER_NOW', video: { id: '7', imageUrl: 'https://i/1.jpg' } }, nd, 'https://x.vn/sp');
  assert.equal(v.video_data.video_id, '7'); assert.equal(v.video_data.image_url, 'https://i/1.jpg'); assert.equal(v.video_data.call_to_action.type, 'ORDER_NOW');
  assert.throws(() => specQc({ pageId: '1' }, nd, 'https://x.vn'), /ảnh \/ video/);
  assert.throws(() => specQc({ pageId: '1', imageHash: 'h' }, nd, 'x.vn'), /Link/);
  assert.equal(chuanNoiDung({ chu: 'ngắn' }), null);
});

test('kiemViec: trần tổng ngân sách, ±%, tắt trước rồi mới tăng, cầu dao', () => {
  const cfg = { ...CFG_TL, tranNgay: 1000000, maxPct: 30, minNS: 50000, maxViec: 8 };
  const units = [
    { ma: 0, campMa: 0, on: true, ns: 400000 },
    { ma: 1, campMa: 0, on: true, ns: 400000 },
    { ma: 2, campMa: 0, on: false, ns: 300000 },
  ];
  const camps = [{ mc: 0 }];
  const nd = { chu: 'Nội dung quảng cáo đủ dài để dùng được nha', tieu_de: 'T', mo_ta: '' };
  // tăng 0 lên 600k (vượt +30% → 520k), nhưng trần còn 200k → 520k ok (400+520=920 ≤ 1tr)
  let r = kiemViec([{ loai: 'ngan_sach', ma: 0, ngan_sach: 600000 }], units, camps, cfg);
  assert.equal(r.ok[0].moi, 520000);
  // bật nhóm 2 (300k) vượt trần, nhưng nếu tắt nhóm 1 trước (khai sau) thì vừa
  r = kiemViec([{ loai: 'bat', ma: 2 }, { loai: 'tat', ma: 1 }], units, camps, cfg);
  assert.deepEqual(r.ok.map(v => v.loai), ['tat', 'bat']); assert.equal(r.bo.length, 0);
  r = kiemViec([{ loai: 'bat', ma: 2 }], units, camps, cfg);
  assert.match(r.bo[0].lyDoBo, /vượt trần/);
  // nhóm mới: trần 200k còn lại
  r = kiemViec([{ loai: 'nhom_moi', ma: 0, ngan_sach: 250000, noi_dung: nd }, { loai: 'nhom_moi', ma: 0, ngan_sach: 150000, noi_dung: nd }], units, camps, cfg);
  assert.equal(r.ok.length, 1); assert.equal(r.ok[0].moi, 150000); assert.match(r.bo[0].lyDoBo, /vượt trần/);
  // tăng nhóm bị cắt theo chỗ trống của trần
  r = kiemViec([{ loai: 'ngan_sach', ma: 0, ngan_sach: 520000 }, { loai: 'ngan_sach', ma: 1, ngan_sach: 520000 }], units, camps, cfg);
  assert.equal(r.ok[0].moi, 520000); assert.equal(r.ok[1].moi, 480000); // 520 + 480 = 1tr
  // giảm luôn được, không dưới minNS, 2 việc cùng nhóm chỉ lấy 1
  r = kiemViec([{ loai: 'ngan_sach', ma: 0, ngan_sach: 1000 }, { loai: 'tat', ma: 0 }], units, camps, cfg);
  assert.equal(r.ok.length, 1); assert.equal(r.ok[0].moi, 280000); // −30% tối đa; việc thứ 2 cùng nhóm bị bỏ
  r = kiemViec([{ loai: 'ngan_sach', ma: 0, ngan_sach: 1000 }], units, camps, { ...cfg, maxPct: 99 });
  assert.equal(r.ok[0].moi, 50000);
  // cầu dao: không bật / thêm nhóm
  r = kiemViec([{ loai: 'bat', ma: 2 }, { loai: 'nhom_moi', ma: 0, ngan_sach: 50000, noi_dung: nd }, { loai: 'tat', ma: 0 }], units, camps, cfg, { ngat: true });
  assert.deepEqual(r.ok.map(v => v.loai), ['tat']); assert.equal(r.bo.length, 2);
  // mã lạ, quá số việc
  r = kiemViec([{ loai: 'tat', ma: 9 }, { loai: 'xoa', ma: 0 }], units, camps, cfg);
  assert.equal(r.ok.length, 0); assert.equal(r.bo.length, 2);
  r = kiemViec([{ loai: 'tat', ma: 0 }, { loai: 'tat', ma: 1 }], units, camps, { ...cfg, maxViec: 1 });
  assert.equal(r.ok.length, 1);
});
