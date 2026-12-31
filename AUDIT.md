# Rollem-Bot audit

Reviewed [31279ac](https://github.com/Adam-krisciunas/rollem-bot/commit/31279acda5f07fb73a75b218527a44025e33401e) on 31 December 2026. Findings and coverage below describe that revision.

**Branch follow-up** — Exact arithmetic and repeat headers have since been fixed on this branch. Regression tests cover the three arithmetic examples below, comparisons close to a target, per-die math, repeated totals and mixed d20 bonuses. Production rolls still use Node's `crypto.randomInt`.

**Security follow-up** — The bot now limits requests per user and work per message, checks whole bonus batches, suppresses mentions and link previews, bounds error messages, and omits request bodies and tokens from error logs. The container runs as a non-root user. Readiness tracks the Discord connection. The setup guide documents the required intent. The original findings below remain a record of the reviewed revision.

**First priority** is to make the numeric result, displayed total and pass/fail agree. Valid commands can produce incorrect outcomes even though all 20 existing tests pass.

## How the bot works

The Discord client dispatches messages and slash commands to a shared TypeScript engine. Chat detection handles prefixes, mentions and brackets. A lexer and recursive descent parser build an expression tree, the evaluator rolls dice and computes totals, and the formatter emits Discord Markdown. The CLI reuses the same engine. The HTTP server reports process and client status. The bot needs no database.

The engine is separated cleanly from Discord. It uses Node's `crypto.randomInt` for actual rolls and accepts a deterministic source for tests. Strict TypeScript, a lockfile, a two-stage container build and tests for common rolls provide a useful baseline.

## Findings and acceptance criteria

| Priority | Finding and evidence | Recommended change |
| --- | --- | --- |
| High | Exact arithmetic can fail a passing check. `1d1 / 3 * 3 >= 1` displays 1 and fails. `floor(1 / 3 * 3)` gives 0 and `ceil(1 / 7 * 7)` gives 2. [Evaluator](src/engine/evaluator.ts#L32-L63) | Preserve precision between operations and define a consistent comparison and rounding policy. Require a pass and totals of 1 in all three cases. |
| High for slash-only installs | [Setup](README.md#L31) promises slash commands without Message Content. The [client](src/bot/client.ts#L66-L88) requests the privileged intent on every connection. | Document the requirement immediately. Add a slash-only mode that omits the intent and chat handler, then verify registration in a test guild. |
| Medium | [The parser](src/engine/parser.ts#L450-L494) drops labels in `4d6: strength` and `2d6 — fire`. It accepts `1d6 -` and treats a second die in `1d6 1d6` as text. | Use the lexer stop position, separate labels from unfinished expressions and return an actionable syntax error for ambiguous input. |
| Medium | [Modifier precedence](src/engine/evaluator.ts#L154-L216) silently ignores rollover when exploding and rollover modifiers coexist. With faces 3, 3, 5, 2, `2d6daro` totals 13 but `2d6daro!` totals 6. | Reject unsupported combinations or define and test both orders. Verify that an entire bonus batch fits its allowance. |
| Medium | [Message handling](src/engine/message-parser.ts#L99-L130) checks the custom prefix before built-ins. With a role prefix of `!`, both `!r 1d1` and `!roll 1d1` fail. The soft `r` prefix hides errors for clear roll attempts. | Match complete built-ins first. Return errors for `r 101d6` and continue ignoring ordinary conversation. |
| Medium | [Formatting](src/engine/formatter.ts#L42-L75) cuts off summaries and later rolls. With every face set to 3, `30#20d6;1d6 damage` loses both the 1,800 summary and the damage result. | Reserve space for totals and labels before adding die detail. Bound error replies too. |
| Medium | [HTTP health](src/bot/health.ts#L15-L23) returns 200 and `ok: true` with either value of `ready`. [Render](render.yaml#L6) checks this path. | Keep liveness separate from readiness. Return 503 on a readiness path while disconnected, with a startup grace period. |
| Low | [Repeat formatting](src/engine/parser.ts#L404-L412) turns `3x 1d20+5` into `3x1d20+5`. Pasting that into the CLI returns the number 3 with a label. | Preserve the separator and add a parse → format → parse test for all repeat forms. |

## Verification

- Clean locked install, production TypeScript build, unused-symbol checks, CLI and all 20 tests in four suites passed on Node 24.22.3. npm reported zero known advisories for the lockfile.
- Node reported 90.98% line coverage and 84.63% branch coverage for the loaded engine files. The Discord handlers, health server and startup code were outside that figure. Formatter branch coverage was 36.36%.
- Offline tests exercised command serialization, simulated replies, health responses, and the missing-token exit. No live Discord login, registration or deployment was performed.
- The stock Docker build stopped at `npm ci` in this Cloud environment. A temporary build mounting the Cloud proxy CA during npm installation and shortening npm retries passed. The Node 22.24.0 image loaded both commands and reproduced the arithmetic failure offline. The repository Dockerfile was unchanged.
- The container measured about 91 MiB RSS after client construction, before login. The [README](README.md#L63) estimate of under 64 MB needs a measurement method and a workload.

## Next release

1. Add regression tests for the incorrect totals, modifier conflicts and ambiguous input, then fix those behaviors.
2. Verify the intended Discord setup and both connection states. Test public and private replies, prefix roles and output limits with a mock transport.
3. Run the build and tests on every pull request using the container's Node major version. Include a container smoke test and a test-guild release check. No GitHub Actions workflow was present in the reviewed revision.
