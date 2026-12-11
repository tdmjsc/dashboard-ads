import test from 'node:test';
import assert from 'node:assert/strict';
import { docTrangMeInv, gonMeInv, ctTuMeInv, kiemTraHd } from '../oms-ke-toan-hang.js';

// Dạng phản hồi /invoice/paging thật (tài khoản kiểm thử MISA 11/12/2026): Data = chuỗi JSON, PageData = chuỗi JSON
const hd = {
  RefID: 'abc', TransactionID: 'TX1', InvNo: '00017194', InvSeries: '2C26MYY', InvTemplateNo: '2', InvoiceName: 'Hóa đơn bán hàng khởi tạo từ máy tính tiền',
  InvDate: '2026-12-11T00:00:00+07:00', BuyerFullName: 'Nguyễn Thị Xuân Loan', BuyerAddress: '47/39 Nguyễn Văn Đậu', BuyerCode: null, BuyerTaxCode: null,
  TotalSaleAmountOC: 520000, TotalDiscountAmountOC: 20000, TotalVATAmountOC: 0, TotalAmountOC: 500000, ReferenceType: null, PaymentMethodName: 'TM/CK',
  OriginalInvoiceDetail: [
    { ItemType: 1, ItemCode: 'HUD01', ItemName: 'Hud Hiển Thị Tốc Độ', UnitName: 'Cái', Quantity: 1, UnitPrice: 399000, AmountOC: 399000, DiscountAmountOC: 0, VATRateName: 'KCT' },
    { ItemType: 1, ItemCode: null, ItemName: 'Gel đuổi chuột', UnitName: 'Hộp', Quantity: 2, UnitPrice: 60500, AmountOC: 121000, DiscountAmountOC: 0, VATRateName: '8%' },
    { ItemType: 2, ItemName: 'Móc khoá', Quantity: 1, UnitPrice: 0, AmountOC: 0 },
    { ItemType: 3, ItemName: 'Chiết khấu', AmountOC: 20000 },
    { ItemType: 4, ItemName: 'Ghi chú giao giờ hành chính' },
  ],
};
const resp = { Success: true, Data: JSON.stringify({ PageData: JSON.stringify([hd]), TotalCount: 1, Summary: null }) };
const sps = [{ id: 1, ma_sp: 'HUD01', ten_sp: 'Hud hiển thị tốc độ ô tô' }, { id: 2, ma_sp: 'VT00014', ten_sp: 'Gel đuổi chuột' }];

test('đọc trang /invoice/paging (Data, PageData là chuỗi JSON)', () => {
  const r = docTrangMeInv(resp);
  assert.equal(r.total, 1); assert.equal(r.items.length, 1); assert.equal(r.items[0].InvNo, '00017194');
  assert.deepEqual(docTrangMeInv({ Data: null }), { items: [], total: 0 });
});

test('bản gọn hoá đơn', () => {
  const x = gonMeInv(hd);
  assert.equal(x.tid, 'TX1'); assert.equal(x.ngay, '2026-12-11'); assert.equal(x.mau, '2'); assert.equal(x.ky, '2C26MYY');
  assert.equal(x.may_tinh_tien, true); assert.equal(x.tt_hd, 'Hóa đơn mới'); assert.equal(x.tong, 500000); assert.equal(x.dong.length, 5);
  assert.equal(gonMeInv({ ...hd, ReferenceType: 1 }).tt_hd, 'Hóa đơn thay thế');
});

test('hoá đơn → chứng từ bán hàng: ghép mã hàng, khuyến mại, chiết khấu thương mại, thuế', () => {
  const b = ctTuMeInv(gonMeInv(hd), sps, {}, 7);
  assert.equal(b.loai_ct, 'ban_1'); assert.equal(b.so_hd, '00017194'); assert.equal(b.ky_hieu_hd, '2C26MYY'); assert.equal(b.lap_hd, 1);
  assert.equal(b.dt_ten, 'Nguyễn Thị Xuân Loan'); assert.equal(b.dien_giai, 'Bán hàng Nguyễn Thị Xuân Loan theo hóa đơn số 00017194');
  assert.equal(b.meinv_tid, 'TX1'); assert.equal(b.ngay_ht, '2026-12-11');
  assert.equal(b.dong.length, 3); // bỏ dòng chiết khấu + ghi chú
  assert.equal(b.dong[0].product_id, 1); assert.equal(b.dong[0].kho_id, 7);     // theo mã hàng
  assert.equal(b.dong[1].product_id, 2); assert.equal(b.dong[1].thue, '8');     // theo tên
  assert.equal(b.dong[2].thanh_tien, 0); assert.match(b.dong[2].ten_hang, /khuyến mại/);
  assert.equal(b.dong.reduce((a, d) => a + d.ck_tien, 0), 20000);               // CK thương mại chia vào dòng
  const c = kiemTraHd(b);
  assert.equal(c.meinv_tid, 'TX1'); assert.equal(c.tong_hang - c.tong_ck, 500000);
});

test('khách lẻ, không ghép được mã hàng, hoá đơn không dòng', () => {
  const x = gonMeInv({ ...hd, BuyerFullName: '', BuyerLegalName: '', OriginalInvoiceDetail: [{ ItemType: 1, ItemName: 'Hàng lạ', Quantity: 1, UnitPrice: 5000, AmountOC: 5000 }] });
  const b = ctTuMeInv(x, sps, {}, 7);
  assert.equal(b.dt_ten, 'Bán cho người tiêu dùng'); assert.equal(b.chuaGhepSp, 1); assert.equal(b.dong[0].product_id, 0); assert.equal(b.dong[0].kho_id, 0);
  const r = ctTuMeInv(gonMeInv({ ...hd, OriginalInvoiceDetail: [] }), sps, {}, 7);
  assert.equal(r.dong.length, 1); assert.equal(r.dong[0].thanh_tien, 500000);
});
