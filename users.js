// =====================================================================
//  DANH SÁCH TÀI KHOẢN ĐĂNG NHẬP  —  BẠN TỰ QUẢN LÝ FILE NÀY
//  - File này KHÔNG bị ghi đè khi cập nhật server.js. Cứ giữ trên GitHub.
//  - Mỗi tài khoản: { user, pass, role, employees }
//      role: 'admin'  -> xem TẤT CẢ, là chủ hệ thống (không cần employees)
//      role: 'viewer' -> chỉ xem những người ghi trong "employees"
//                        (lead xem thêm cả team chia ở trang Nhân viên — không ghi team ở đây)
//  - "employees": ghi TÊN ĐẦY ĐỦ (giống hệt tên hiển thị / tên trong Sandbox).
//
//  Tên đầy đủ của các nhân viên (chép cho đúng dấu):
//      'Tạ Quang Trường'      'Trịnh Đức Phương'   'Nguyễn Trung Hiếu'
//      'Nguyễn Thị Trà My'    'Lê Thị Ánh'         'Nguyễn Duy Huân'
//      'Dương Văn Minh'       'Vũ Hà Giang'        'Đoàn Việt Hà'
//      'Vũ Thuý An'
//
//  ⚠️ ĐỔI HẾT mật khẩu mẫu bên dưới thành mật khẩu thật của bạn.
//  Thêm tài khoản = thêm một dòng { ... }, nhớ dấu phẩy ở cuối.
// =====================================================================
export const USERS = [

  // ----- Chủ hệ thống (xem tất cả) -----
  { user: 'tdmjsc', pass: 'Tdmjsc@0611', role: 'admin' },
  { user: 'ketoan', pass: 'Tdmjsc@1234', role: 'admin', khongBoGhim: true },
  { user: 'phamdung', pass: 'Tdmjsc@1234', role: 'admin' },

  // ----- TEAM LEAD MARKETING -----
  //  Thành viên team KHÔNG ghi ở đây: chia NV cho lead ở trang Nhân viên (employees.html).
  //  Lead (tích "Lead" ở trang Nhân viên) tự xem được KQ Marketing của mọi NV có team = tên mình.
  //  salaryName = tên lead (phải trùng tên ở trang Nhân viên); chỉ xem LƯƠNG của chính mình
  { user: 'mkt.phuong', pass: 'Phuong@45678', role: 'viewer', employees: ['Trịnh Đức Phương'], salaryName: 'Trịnh Đức Phương' },
  { user: 'mkt.truong', pass: 'Truong@1234', role: 'viewer', employees: ['Tạ Quang Trường'], salaryName: 'Tạ Quang Trường' },

  // ----- NHÂN VIÊN MARKETING (xem KQ marketing của mình + lương của mình) -----
  { user: 'mkt.hieu',  pass: 'Hieu@1452',  role: 'viewer', employees: ['Nguyễn Trung Hiếu'], salaryName: 'Nguyễn Trung Hiếu' },
  { user: 'mkt.my',    pass: 'My@7853',    role: 'viewer', employees: ['Nguyễn Thị Trà My'], salaryName: 'Nguyễn Thị Trà My' },
  { user: 'mkt.anh',   pass: 'Anh@2314',   role: 'viewer', employees: ['Lê Thị Ánh'],        salaryName: 'Lê Thị Ánh' },
  { user: 'mkt.huan',  pass: 'Huan@1245',  role: 'viewer', employees: ['Nguyễn Duy Huân'],   salaryName: 'Nguyễn Duy Huân' },
  { user: 'mkt.minh',  pass: 'Minh@7532',  role: 'viewer', employees: ['Dương Văn Minh'],    salaryName: 'Dương Văn Minh' },
  { user: 'mkt.giang', pass: 'Giang@1737', role: 'viewer', employees: ['Vũ Hà Giang'],       salaryName: 'Vũ Hà Giang' },
  { user: 'mkt.ha',    pass: 'Ha@3597',    role: 'viewer', employees: ['Đoàn Việt Hà'],       salaryName: 'Đoàn Việt Hà' },
  { user: 'mkt.thuyan',    pass: 'An@2578',    role: 'viewer', employees: ['Vũ Thuý An'],         salaryName: 'Vũ Thuý An' },
  { user: 'mkt.anhtuyet',    pass: 'Tuyet@2278',    role: 'viewer', employees: ['Lê Thị Ánh Tuyết'],         salaryName: 'Lê Thị Ánh Tuyết' },
  { user: 'mkt.tung',    pass: 'Tung@35927',    role: 'viewer', employees: ['Phạm Quang Tùng'],       salaryName: 'Phạm Quang Tùng' },
  { user: 'mkt.phong',    pass: 'Phong@32927',    role: 'viewer', employees: ['Lưu Xuân Phong'],       salaryName: 'Lưu Xuân Phong' },
  { user: 'mkt.thuphuong',    pass: 'Phuong@98272',    role: 'viewer', employees: ['Nguyễn Thị Thu Phương'],       salaryName: 'Nguyễn Thị Thu Phương' },
  { user: 'mkt.anhquoc',    pass: 'Quoc@32927',    role: 'viewer', employees: ['Nguyễn Anh Quốc'],       salaryName: 'Nguyễn Anh Quốc' },
  { user: 'mkt.phanphuong',    pass: 'Td@121212',    role: 'viewer', employees: ['Phan Thị Phương'],       salaryName: 'Phan Thị Phương' },


  // ----- TÀI KHOẢN DEMO CHO APPLE DUYỆT APP (ios/README.md) -----
  //  chiXem: chỉ xem — máy chủ chặn mọi lệnh ghi (POST/PUT/…: tắt camp, sửa ngân sách, kết nối Telegram…) + Chat TMĐT.
  //  Không có salaryName → không xem lương. Duyệt xong có thể xoá dòng này.
  { user: 'apple.review', pass: 'Review3d464b!', role: 'viewer', employees: ['Tạ Quang Trường'], chiXem: true },

  // ----- NHÂN VIÊN PHÁT TRIỂN SẢN PHẨM (xem trang SP của mình + lương của mình) -----
  //  manager = tên ở cột "Quản Lý" trong Google Sheet (để lọc SP + xem lương)
  { user: 'kien',  pass: 'Kien@1122', role: 'product', manager: 'Đào Trung Kiên',     salaryName: 'Đào Trung Kiên' },
  { user: 'trang', pass: 'Trang@8899', role: 'product', manager: 'Nguyễn Huyền Trang', salaryName: 'Nguyễn Huyền Trang' },

];


// =====================================================================
//  CHAT ID TELEGRAM CỦA TỪNG NHÂN VIÊN  (để gửi bảng lương riêng)
//  - KEY = TÊN ĐẦY ĐỦ (giống hệt tên hiển thị trong bảng lương)
//  - VALUE = Chat ID Telegram (dạng số, ví dụ 123456789)
//
//  CÁCH LẤY CHAT ID:
//   1. Nhân viên nhắn 1 tin bất kỳ cho bot (bấm Start trong Telegram)
//   2. Admin mở: https://api.telegram.org/bot<TOKEN>/getUpdates
//   3. Tìm "chat":{"id":123456789} → số đó là Chat ID
//
//  ⚠️ Ai CHƯA có Chat ID (để trống/xoá dòng) thì sẽ KHÔNG nhận được lương.
// =====================================================================
export const TELEGRAM_CHAT_IDS = {
  // ----- Nhân viên Marketing -----
  'Tạ Quang Trường':   '',   // điền Chat ID vào đây
  'Trịnh Đức Phương':  '',
  'Nguyễn Trung Hiếu': '',
  'Nguyễn Thị Trà My': '',
  'Lê Thị Ánh':        '',
  'Nguyễn Duy Huân':   '',
  'Dương Văn Minh':    '',
  'Vũ Hà Giang':       '',
  'Đoàn Việt Hà':      '',
  'Vũ Thuý An':        '',

  // ----- Nhân viên Phát triển sản phẩm -----
  'Đào Trung Kiên':     '',
  'Nguyễn Huyền Trang': '',
};
