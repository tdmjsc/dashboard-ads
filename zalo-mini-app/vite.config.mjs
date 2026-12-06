import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import zaloMiniApp from 'zmp-vite-plugin';

// zmp-vite-plugin đọc app-config.json, build ra thư mục www/ (zmp deploy đẩy thư mục này lên Zalo)
export default defineConfig({ plugins: [react(), zaloMiniApp()] });
