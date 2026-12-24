import { defineConfig } from 'vite';

// Bundles src/index.ts into a single ES module, modules/net-worth-history/index.js.
// The output folder is not emptied, because module.json and style.css are in the same folder.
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
            // Provided by yuvomi itself, so not bundled
            external: ['/api.js', '/i18n.js'],
        },
    },
});
