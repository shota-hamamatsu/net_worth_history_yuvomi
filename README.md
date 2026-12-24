# net_worth_history_yuvomi

A module that adds a "Net Worth History" page to [yuvomi](https://github.com/ulsklyc/yuvomi). It uses the account balances and transactions in the budget to show how your household net worth and each account have changed over time. No additional server-side service is needed.

**[Try the preview](https://shota-hamamatsu.github.io/net_worth_history_yuvomi/dev/)** (it runs on fictional data and does not connect to your real budget)

## Features

- **Net worth chart** — This month (by day), 6 months, 1 year, 2 years, 3 years, 5 years, or 10 years. The selected period is remembered for next time.
- **Changes** — A bar chart shows the month-over-month change in household net worth (day-over-day for this month). Touch the chart to see the amount and change for each account.
- **Account cards** — Press a card to show or hide its line in the chart.
- **Table** — Shows the same content as the chart as amounts.
- **Record balance** — Enter the balance on a given date, check the difference from the ledger, and save it as a regular transaction.
- **27 languages** — Text, dates, and number formats follow yuvomi's display language.

Translations other than Japanese and English are roughly machine-translation quality. If you find a mistake, please open an issue. yuvomi 2.101.1 does not load a module's `pt-BR` and `zh-Hant` translations, so these two languages are shown in English until yuvomi supports them.

## Install and update

The module ID is the same as in v1, so this replaces any earlier version.

### With a single command (recommended)

Run this in the folder that contains yuvomi's `docker-compose.yml`. The same command both installs and updates.

```bash
curl -fsSL https://raw.githubusercontent.com/shota-hamamatsu/net_worth_history_yuvomi/main/deploy/install.sh | sudo sh
```

It downloads the latest version from `main` and overwrites `modules/net-worth-history/`. The server only needs `curl` and `tar`; you do not need to restart yuvomi or set `MODULES_ALLOW_WEB_INSTALL`. When it finishes, reload the page in your browser.

If your modules are not in `./modules` (for example, because you changed `MODULES_DIR` in `.env`), specify the location at the end.

```bash
curl -fsSL https://raw.githubusercontent.com/shota-hamamatsu/net_worth_history_yuvomi/main/deploy/install.sh | sudo sh -s -- /path/to/modules
```

A new installation is enabled immediately. An update keeps the module's current enabled or disabled state.

A module added with the command or by manual copy cannot be updated from the yuvomi UI (GitHub URL or zip). Keep using the same command for later updates.

### From a GitHub URL

The module is disabled right after installation (and after updates). An administrator needs to enable it under Settings → Modules.

Enter the following URL in "Add custom module" under Settings → Modules. To update, install again with the same URL.

```text
https://github.com/shota-hamamatsu/net_worth_history_yuvomi/tree/main/modules/net-worth-history
```

The yuvomi server must have `MODULES_ALLOW_WEB_INSTALL=true` set.

### From a zip file

Run `npm run package` to create `net-worth-history.zip` from the committed content, then upload it from the same page. This also requires `MODULES_ALLOW_WEB_INSTALL=true` and enabling the module after installation.

### Manual copy

Copy `modules/net-worth-history/` into yuvomi's `modules/` folder. The setting above is not needed.

## Development

Node.js 22.12 or later is required.

```bash
npm install
npm run dev      # http://localhost:5173/dev/ preview with fictional data (yuvomi not needed)
npm run check    # ESLint, Prettier, type check, and tests
npm run build    # build modules/net-worth-history/index.js
npm run build:pages  # build the preview into dist/ (published automatically on push to main)
npm run package  # zip for distribution (built from the committed content)
```

| Path | Contents |
| --- | --- |
| `src/logic.ts` | Date, balance, and axis tick calculations (pure functions) |
| `src/loader.ts` | Loading from the API and caching |
| `src/adjust.ts` | Calculating and saving balance adjustments |
| `src/index.ts` / `chart.ts` / `dialog.ts` / `dom.ts` | UI |
| `src/i18n.ts` / `keys.ts` | Translations, and date and number formats |
| `dev/` | The preview, and a mock ledger shared with the tests |
| `modules/net-worth-history/` | The files to install in yuvomi. `index.js` is build output, but it is committed so the module can be installed without building |
| `deploy/install.sh` | Install and update script |
| `docs/specs/` | Specs |

## Good to know

- Transactions saved with "Record balance" have a Japanese name in every language. The name is not translated because it is the marker used to recognize past adjustments.
- Balance adjustments are saved as regular income or expenses, so they are included in yuvomi's statistics. The first income or expense category is used (it is shown before saving).
- To load faster, account names, balances, and daily changes are stored in the browser's localStorage. Transaction names are not stored.
- Accounts in currencies other than yen are added up without conversion, and a warning is shown on the page.
- If the budget is in personal mode, each month requires two requests. The first load of the 10-year view comes close to yuvomi's limit (300 requests per minute), so you may have to wait.
