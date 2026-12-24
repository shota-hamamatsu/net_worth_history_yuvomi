import { fileURLToPath } from 'node:url';
import { mergeConfig } from 'vite';
import devConfig from './vite.dev.config.ts';

// Builds the preview (dev/) into static files for GitHub Pages. The /api.js mock comes from the dev config.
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
