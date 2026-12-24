# Publishing the preview on GitHub Pages

Target files: `vite.pages.config.ts`, `.github/workflows/pages.yml`, `package.json`, `tsconfig.json`, `README.md`

- `npm run build:pages` builds `dev/` as a static site into `dist/`.
- GitHub Actions publishes it on every push to main.
- It uses only the fictional data in `dev/ledger.ts` and does not connect to yuvomi.

## Acceptance criteria

- The chart is shown at `https://shota-hamamatsu.github.io/net_worth_history_yuvomi/dev/`, and recording a balance can be tried out.
- The root URL redirects to `dev/`.
