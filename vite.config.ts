import { defineConfig } from 'vite';

// src/index.ts を1つのESモジュール modules/net-worth-history/index.js にまとめる。
// module.json と style.css が同じフォルダにあるため、出力先は空にしない。
export default defineConfig({
    publicDir: false,
    build: {
        outDir: 'modules/net-worth-history',
        emptyOutDir: false,
        minify: false,
        target: 'es2022',
        lib: {
            entry: 'src/index.ts',
            formats: ['es'],
            fileName: () => 'index.js',
        },
        rollupOptions: {
            // yuvomi本体が提供するので同梱しない
            external: ['/api.js', '/i18n.js'],
        },
    },
});
