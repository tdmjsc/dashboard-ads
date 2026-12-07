// zmp-cli deploy đọc app-config.json ở thư mục gốc trước (listCSS / listSyncJS trống, vì zmp-vite-plugin
// chỉ điền vào www/app-config.json lúc build) → báo "No asset defined". Không có file gốc thì nó đọc
// www/app-config.json. Script này build, tạm đổi tên file gốc trong lúc deploy, rồi trả lại.
// Phải chạy ở thư mục này vì zmp login lưu APP_ID / ZMP_TOKEN trong .env ở đây.
import { spawnSync } from 'node:child_process';
import { renameSync, existsSync } from 'node:fs';

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  return r.status ?? 1;
};

if (run('npx', ['vite', 'build']) !== 0) process.exit(1);
if (!existsSync('www/app-config.json')) { console.error('Thiếu www/app-config.json sau khi build'); process.exit(1); }

const SRC = 'app-config.json', TMP = 'app-config.src.json';
renameSync(SRC, TMP);
const restore = () => { if (existsSync(TMP) && !existsSync(SRC)) renameSync(TMP, SRC); };
process.on('SIGINT', () => { restore(); process.exit(130); });
let code = 1;
try {
  console.log('\nDist folder: chọn "www". Version status: Development để thử, Testing khi muốn gửi duyệt.\n');
  code = run('npx', ['zmp-cli', 'deploy']);
} finally {
  restore();
}
process.exit(code);
