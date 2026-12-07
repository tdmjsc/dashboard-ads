# Zalo Mini App bán hàng

Khách quét QR → mở mini app trong Zalo → xem sản phẩm → đặt hàng → đơn **Đơn mới** về OMS (nguồn `Zalo Mini App`, tự chia sale theo chi nhánh của sản phẩm). Shop gửi khuyến mại qua Zalo OA cho khách đã quan tâm OA.

- Máy chủ: `oms-zalo.js` (API `/oms/zalo/api/*`), trang quản lý `https://ads.tdmjsc.com/oms-zalo.html` (admin OMS; nút "💬 Zalo Mini App" ở tab Sản phẩm OMS).
- Thư mục này: mã nguồn mini app (React + `zmp-sdk`). Mini app **không** tự deploy khi đẩy lên `main`: phải chạy `zmp deploy` từ máy tính.

## Các bước cài đặt (làm 1 lần)

1. **Tạo mini app**: vào https://mini.zalo.me/developers bằng tài khoản Zalo quản trị, tạo Mini App, ghi lại **Mini App ID**. Liên kết mini app với **Zalo OA** của shop (để có nút Quan tâm OA và `idByOA` gửi tin).
   - Đã tạo 7/12/2026: mini app **TDMJSC**, Mini App ID `871238888774846070`, thuộc Zalo App TDMJSC (`2030916243019849247`), danh mục Thương mại › Điện tử và Gia dụng. Banner: `assets/banner.png` (sửa `assets/banner.html` rồi chụp lại 1920×1080). Đã thêm `https://ads.tdmjsc.com` ở Cấu hình API Domains. KYB: chủ sở hữu đã xác thực bằng OA **Cửa hàng TD** (OA ID `3164146161195600770`, HỘ KINH DOANH TD); giấy tờ kinh doanh (ĐKKD, mã ngành 4649/4772) nộp 7/12/2026, đang chờ Zalo duyệt. Phiên bản gửi duyệt chỉ được xét sau khi KYB duyệt xong.
2. **Xin quyền** cho mini app (Quản lý → Quản lý quyền): *Thông tin người dùng* và *Số điện thoại*. Chưa được duyệt thì chỉ tài khoản quản trị / nhà phát triển dùng được. Zalo chỉ cho xin quyền khi đã có ít nhất 1 phiên bản đang chờ / đã duyệt, nên làm sau bước 6.
3. **Tên miền được phép**: thêm `ads.tdmjsc.com` vào danh sách tên miền (whitelist) của mini app, nếu không mini app không gọi được máy chủ.
4. Trên `oms-zalo.html` → tab **Cấu hình**: nhập tên shop, hotline, Mini App ID, Zalo App ID + Secret Key (developers.zalo.me → ứng dụng), OA ID, OA Access Token + Refresh Token (developers.zalo.me → Công cụ → API Explorer, chọn loại OA Access Token). Bấm **Kiểm tra OA**.
5. Tab **Sản phẩm**: bật "Hiện" cho sản phẩm muốn bán, chọn chi nhánh nhận đơn, thêm ảnh / giá KM / mô tả.
6. **Deploy mini app** từ máy tính (cần Node 18+):
   ```bash
   cd zalo-mini-app
   cp .env.example .env        # sửa VITE_API_BASE nếu cần
   npm install
   npm install -g zmp-cli
   zmp login                   # quét QR bằng Zalo
   npm run build
   npm run deploy              # build + zmp-cli deploy (dist folder: www); đừng chạy thẳng `zmp deploy`: nó đọc app-config.json gốc (trống) → "No asset defined"
   ```
   Thử trên điện thoại bằng `zmp start -D` (quét QR). Xong thì **gửi duyệt** trên mini.zalo.me; Zalo duyệt xong mới phát hành cho mọi người.
7. Tab **Mã QR**: tạo QR cho từng chỗ đặt (hộp hàng, tờ rơi, quầy…), mỗi chỗ 1 "nguồn" để biết khách đến từ đâu. QR có thể mở thẳng 1 sản phẩm.

## Gửi khuyến mại

Tab **Khuyến mại**: tạo khuyến mại (tiêu đề, nội dung, ảnh, sản phẩm, hạn). Trong hạn + bật "Hiện" thì hiện thành banner trong mini app. **Gửi thử** cho chính mình (ID theo OA ở tab Khách) trước, rồi **Gửi cho khách**: tin Truyền thông qua OA tới mọi khách đã quan tâm OA và chưa tắt nhận KM. Zalo tính phí từng tin và giới hạn số tin / khách; lỗi từng tin hiện ở Lịch sử gửi.

## Chưa kiểm chứng

Các API Zalo phía máy chủ (đổi token số điện thoại, xác thực khách `graph.zalo.me/v2.0/me`, làm mới token OA, gửi tin `openapi.zalo.me/v3.0/oa/message/promotion`) viết theo tài liệu Zalo nhưng chưa gọi thử với tài khoản thật (máy dev không vào được tài liệu Zalo). Lỗi thì trang quản lý hiện nguyên phản hồi của Zalo. API phía mini app (`zmp-sdk` 2.54) đã đối chiếu với file định nghĩa của gói.
