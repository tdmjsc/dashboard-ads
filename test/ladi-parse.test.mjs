// Đọc SP từ trang Ladipage (ladi-parse.js) — trang mẫu dựng theo cấu trúc Ladipage xuất bản
import test from 'node:test';
import assert from 'node:assert/strict';
import { ladiParse, moTaGoiY, pageUrl, imgKey } from '../ladi-parse.js';

const HTML = `<!DOCTYPE html><html><head><title>Máy đo huyết áp | Shop</title>
<meta property="og:title" content="Máy Đo Huyết Áp Bắp Tay &amp; Cổ Tay">
<meta property="og:description" content="Đo chính xác trong 30 giây, bảo hành 12 tháng.">
<meta property="og:image" content="https://w.ladicdn.com/s1200x630/5c1/thumb.jpg">
<style id="style_element">
#IMAGE3 > .ladi-image > .ladi-image-background{width:400px;background-image:url("https://w.ladicdn.com/s750x750/5c1/hop-may.png");}
#IMAGE1 > .ladi-image > .ladi-image-background{background-image:url("https://w.ladicdn.com/s800x800/5c1/may-chinh.jpg");}
#IMAGE2 > .ladi-image > .ladi-image-background{background-image:url("https://w.ladicdn.com/s50x50/5c1/icon-check.png");}
#IMAGE4 > .ladi-image > .ladi-image-background{background-image:url('https://w.ladicdn.com/s400x400/5c1/may-chinh.jpg');}
#BUTTON1{background-image:url("https://w.ladicdn.com/s300x300/5c1/logo-shop.png");}
@media (max-width: 767px){#IMAGE1 > .ladi-image > .ladi-image-background{background-image:url("https://w.ladicdn.com/s420x420/5c1/may-chinh.jpg");}}
</style></head><body>
<div id="SECTION1"><div id="IMAGE1" class="ladi-element"><div class="ladi-image"><div class="ladi-image-background"></div></div></div>
<h1 class="ladi-headline">MÁY ĐO HUYẾT ÁP CHÍNH HÃNG</h1>
<div id="IMAGE2"></div>
<div class="ladi-paragraph">Màn hình lớn, giọng nói tiếng Việt,<br>phù hợp người cao tuổi.</div>
<div class="ladi-paragraph">ĐẶT HÀNG NGAY</div>
<div id="IMAGE3"></div><div id="IMAGE4"></div>
<div class="ladi-list-paragraph"><ul><li>Pin dùng 6 tháng</li><li>Bộ nhớ 2 người</li></ul></div>
<img src="https://w.ladicdn.com/s600x600/5c1/khach-dung.webp">
<div class="ladi-paragraph">Họ và tên</div><div class="ladi-headline">Hotline 0900 000 000</div>
</div></body></html>`;

test('ladiParse: tên, mô tả, ảnh theo thứ tự trang, bỏ icon / logo, gộp cỡ khác nhau của cùng ảnh', () => {
  const r = ladiParse(HTML, 'https://tdmjsc.com/may-do');
  assert.equal(r.tieu_de, 'Máy Đo Huyết Áp Bắp Tay & Cổ Tay');
  assert.equal(r.mo_ta_meta, 'Đo chính xác trong 30 giây, bảo hành 12 tháng.');
  assert.deepEqual(r.anh, [
    'https://w.ladicdn.com/s1200x630/5c1/thumb.jpg',
    'https://w.ladicdn.com/s800x800/5c1/may-chinh.jpg', // cỡ lớn nhất trong các bản (800, 420, 400)
    'https://w.ladicdn.com/s750x750/5c1/hop-may.png',
    'https://w.ladicdn.com/s600x600/5c1/khach-dung.webp',
  ]);
  assert.deepEqual(r.doan, ['MÁY ĐO HUYẾT ÁP CHÍNH HÃNG', 'Màn hình lớn, giọng nói tiếng Việt,\nphù hợp người cao tuổi.', '• Pin dùng 6 tháng\n• Bộ nhớ 2 người']);
  const mo = moTaGoiY(r);
  assert.ok(mo.startsWith('Đo chính xác trong 30 giây'));
  assert.ok(mo.includes('Pin dùng 6 tháng') && !/Họ và tên|Hotline|ĐẶT HÀNG/.test(mo));
});

test('ladiParse: trang không có <body>, link tương đối', () => {
  const r = ladiParse('<img src="/a/anh-sp.jpg"><p class="ladi-paragraph">Sản phẩm tốt cho gia đình</p>', 'https://shop.vn/trang');
  assert.deepEqual(r.anh, ['https://shop.vn/a/anh-sp.jpg']);
  assert.deepEqual(r.doan, ['Sản phẩm tốt cho gia đình']);
});

test('pageUrl + imgKey', () => {
  assert.equal(pageUrl('tdmjsc.com/vongtapluctay'), 'https://tdmjsc.com/vongtapluctay');
  assert.equal(pageUrl('http://localhost:3000/x'), '');
  assert.equal(pageUrl('https://192.168.1.5/x'), '');
  assert.equal(pageUrl(''), '');
  assert.equal(imgKey('https://w.ladicdn.com/s750x750/5c1/A.png?v=1'), imgKey('http://w.ladicdn.com/5c1/a.png'));
});
