import { fileURLToPath } from 'node:url';
import { mergeConfig } from 'vite';
import devConfig from './vite.dev.config.ts';

// プレビュー（dev/）を GitHub Pages 用の静的ファイルにする。/api.js のモックは dev の設定を使う。
export default mergeConfig(devConfig, {
    base: '/net_worth_history_yuvomi/',
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        rollupOptions: {
            input: fileURLToPath(new URL('./dev/index.html', import.meta.url)),
        },
    },
});
