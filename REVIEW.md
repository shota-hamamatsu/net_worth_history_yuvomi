# REVIEW.md

This file lists what to check when reviewing generated or written code.
For the development flow (plan → implement → review → adopt), see `CLAUDE.md`.

## 1. Consistency with the spec

- Does the implementation match the inputs and outputs, target files, and acceptance criteria in `docs/specs/<feature-name>.md`?
- Have any features, arguments, pages, or settings been added that are not in the spec?
- **Does each implementation contain only one feature?** Does a single change mix several features (for example, changing the display and balance adjustment at the same time)?
  - Point out any processing outside the feature the spec covers.
  - Also check that no unrelated refactoring or formatting diffs are mixed in.

## 2. Formatting and static analysis (linter / formatter)

The roles are as follows: ESLint detects problems, and Prettier handles formatting.

- Does `npm run lint` (ESLint) report no errors or warnings?
- Does `npm run format:check` (Prettier) report no formatting differences?
- Does `npm run typecheck` report no errors or warnings?
- If an ESLint warning is suppressed with `eslint-disable` or similar, is the reason stated? (Point out any suppression without a reason.)
- Have formatting diffs (indentation, line breaks, quotes, and so on) spread beyond the scope of the change?
- Leave formatting to Prettier. Have any formatting rules been added or enabled in ESLint? (They are disabled by `eslint-config-prettier`.)

## 3. Bugs

- Are boundary values handled (zero items, 0 yen, multiple events on the same day, end of month or year, leap years, and so on)?
- Are null / undefined, empty arrays, and empty strings handled as specified?
- Are there any missing awaits in asynchronous code, or swallowed exceptions?
- Are there any side effects on existing features or on the output under `modules/`?

## 4. Amount calculations (balances and differences)

- Adopt only amount calculation logic that has been verified with test cases. Do not adopt calculations without tests.
- In addition to normal cases, do the tests cover boundary values, rounding (truncation or rounding half up, as specified), and negative and zero values?
- Are unconfirmed transactions, future transactions, and transactions without an account excluded under the same conditions as yuvomi's `current_balance`?
- Do balance adjustment calculations use transactions freshly fetched from the server rather than the cache?
- Does the user confirm the difference before any write (POST / PUT / DELETE)?

## 5. Security and personal information

- Does the cache stored in the browser contain unnecessary information such as transaction names?
- Do code, test data, comments, or logs contain credentials, API keys, tokens, or users' personal data (names, email addresses, account information, and so on)?
- Is external input (files, forms, API responses) used without validation?
- Where output is embedded in HTML, is there any XSS risk from missing escaping?
- Has any external communication or loading of external scripts been added that is not in the spec?

## 6. Conditions for adoption

- Do not adopt the output of generation tools as is. Check it against the points above first.
- Do not overwrite the working tree directly with generated output. Write it to a temporary file and check it first.
- Fix any items pointed out and pass review again before adopting (go back to step 2 in `CLAUDE.md`).
