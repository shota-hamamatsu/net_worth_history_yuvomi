import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// プレビュー用サーバー。yuvomiの /api.js と /i18n.js をモックに差し替える。
export default defineConfig({
    publicDir: false,
    resolve: {
        alias: [
            {
                find: /^\/api\.js$/,
                replacement: fileURLToPath(new URL('./dev/mock-api.ts', import.meta.url)),
            },
            {
                find: /^\/i18n\.js$/,
                replacement: fileURLToPath(new URL('./dev/mock-i18n.ts', import.meta.url)),
            },
        ],
    },
    server: { open: '/dev/' },
});
