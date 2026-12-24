# CLAUDE.md

A module that adds a "Net Worth History" page to yuvomi, a self-hosted app for families.

## Workflow

1. Write the spec in `docs/specs/<feature-name>.md`, including the target files and acceptance criteria.
2. Implement it.
3. Review it against `REVIEW.md` and make sure `npm run check` passes.
4. Run `npm run build` to regenerate `modules/net-worth-history/index.js`, and commit it together with the source.

## Rules

- `modules/net-worth-history/index.js` is build output. Do not edit it directly (`style.css` and `module.json` are edited by hand).
- Do not add features that are not in the spec.
- Verify balance and difference calculations with tests before adopting them.
- Do not change `ADJUSTMENT_TITLE` in `src/adjust.ts`. Adjustment transactions saved in the past would no longer be recognized.
- Bump the version in both `package.json` and `module.json`.
- Do not include real household finance data or credentials in code, tests, or commits.
