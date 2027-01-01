# Dice Roll Syntax Guide

This bot implements [Rollem V1 syntax](https://rollem.rocks/docs/v1-syntax) plus extended **multiplication / per-die math**, **rounding controls**, and **multiple-roll** syntax.

---

## 1. Ways to Trigger Rolls in Discord

| Mode | Example | Notes |
| --- | --- | --- |
| **Just Roll** (default) | `2d20+5 perception` | Works automatically when a message starts with a dice roll |
| **Inline Brackets** | `I swing [1d20+5 to hit] for [2d6+3 dmg]` | Works inside any normal sentence, even if prefix mode is enabled |
| **Prefixes** | `& 2d6 * 2`, `r 4d6d1`, `!r 1d20+5` | Also supports pure math like `& (14 + 6) * 1.5` |
| **@Mention** | `@RollemBot 6#4d6d1` | Always works |
| **Slash Commands** | `/roll expression:4d6**2 rounding:floor` | Includes optional rounding mode and `private:true` (ephemeral) |
| **Role Prefix** | Role named `rollem:prefix:!` | Disables bare Just Roll in that server while keeping `!`, `&`, `r`, `@mention`, `[inline]`, and `/roll` |

---

## 2. Standard Rollem Dice Syntax

| Syntax | Description | Example |
| --- | --- | --- |
| `XdY`, `dY` | Roll `X` dice with `Y` sides (`d%` = `d100`) | `4d6`, `d20`, `d%` |
| `XdF`, `dF` | Fate / Fudge dice (`-1, 0, +1`, rendered as `-`, `0`, `+`) | `4dF + 2` |
| `XdY!`, `XdY!Z` | Exploding dice (extra die on max `Y`, or on `>= Z`) | `4d6!`, `3d10!9` |
| `XdYdZ`, `XdYdlZ` | Drop lowest `Z` dice | `4d6d1`, `4d6dl1` |
| `XdYdhZ` | Drop highest `Z` dice | `2d20dh1` |
| `XdYkZ`, `XdYkhZ` | Keep highest `Z` dice | `2d20k1`, `4d6kh3` |
| `XdYklZ` | Keep lowest `Z` dice | `2d20kl1` |
| `XdYcZ` | Crit-range — bolds rolls `>= Z` | `1d20c19` |
| `XdYns` | No sort — preserve original roll order | `4d6ns`, `2d6!ns` |
| `2dYdaro`, `3dYtaro`, `XdYaro` | Doubles / Triples / All-Same And Roll Over (Tunnels & Trolls) | `2d6daro`, `3d6taro` |
| `BX`, `GX`, `WX` | Burning Wheel pools (`Xd6 >> 4`, `3`, `2`) | `B4`, `G6`, `W3` |
| `BX!`, `GX!`, `WX!` | Burning Wheel open (exploding) pools | `B5!`, `G4!` |
| `A >> B`, `A << B` | Count dice in pool `>= B` or `<= B` | `10d6 >> 4`, `6d10 << 3` |
| `A >= B` (`<`, `<=`, `>`, `=`) | Final target comparison (must be outermost) | `1d20+5 >= 15` |

---

## 3. Multiplication, Division & Rounding

### Standard Arithmetic (`*`, `×`, `/`)
Applies to the total of the roll or sub-expression (supports decimals and parentheses):
- `2d6 * 2` — double the damage total
- `(1d8 + 3) * 1.5` — scale total by 1.5× (crit or vulnerability)
- `2d6 × 2` — Unicode `×` works identically to `*`
- `(2d8 + 4) / 2` — halve damage (resistance)

### Per-Die Arithmetic (`**`, `//`, `++`, `--`)
Modifies **each individual die** in the pool before summing (and can be chained or followed by `>>` / `<<`!):
- `4d6 ** 2` — multiply each die by 2 (`[6, 4, 3, 1] ** 2 → [12, 8, 6, 2] = 28`)
- `4d6 // 2` — divide each die by 2
- `4d6 ++ 2` — add 2 to each die
- `4d6 -- 1` — subtract 1 from each die
- `4d6 ++ 1 ** 2` — add 1 to each die, then double each die
- `4d6 ** 2 >> 8` — double each die, then count how many are `>= 8`

### Rounding & Helper Functions
In `exact` mode the engine keeps fractions through calculations and comparisons. For example, `1d1 / 3 * 3 >= 1` passes. A leading `≈` marks a shortened decimal in the reply. If a value is too precise to display without changing it to a different integer, the bot reports a precision error.

Choosing `floor`, `ceil` or `round` applies that mode after **each** multiplication or division, including per-die operations. To round only the final result, use `exact` mode with a helper.

- `floor(expr)` / `fl(expr)` — round down (e.g. `floor((1d8 + 3) * 1.5)`)
- `ceil(expr)` / `cl(expr)` — round up (e.g. `ceil(1d10 / 2)`)
- `round(expr)` / `rd(expr)` — round to nearest integer
- `min(a, b, ...)` / `max(a, b, ...)` — pick lowest or highest of multiple rolls (e.g. `max(1d20, 1d20) + 5`)
- `/roll` also provides a `rounding` dropdown (`exact`, `floor`, `round`, `ceil`), and you can set a server-wide default via `DEFAULT_ROUNDING` in `.env`.

---

## 4. Multiple-Roll Syntax

### Repeated Rolls (`N#expr`, `Nx expr`, `Nx(expr)`)
Evaluates the same roll `N` times and prints a summary (`Total`, `Avg`, `Range`, and `Passes` if comparing against a DC):
- `6#4d6d1` — Rollem stat generation
- `6#4d6d1 stat block` — with label
- `3x 1d20+5 goblin attacks` — friendly `Nx expr` shorthand
- `4x(2d6 * 2) crits` — friendly `Nx(expr)` shorthand
- `5x 1d20+4 >= 14 saves` — shows pass/fail for each plus `Passes: X/5`

### Multiple Separate Rolls in One Command (`;` or `,`)
Roll different expressions together in a single message, each with its own label (or even its own repeat count!):
- `3#1d20+10; 1d20+8` — four separate checks, the first three at +10 and the last at +8
- `3d20+10; 1d20+8` — two results, with the first three dice summed and +10 added once
- `1d20+5 attack; 2d6+3 damage`
- `1d20+7 to hit, 1d8+4 slashing, 1d6 fire`
- `2x 1d20+5 attacks; 2x(1d8+3) damage`

*(Commas inside function calls like `max(1d20, 1d20)` are handled properly and do not split the roll.)*

### Multiple Inline Rolls in Chat (`[...]`)
Embed as many rolls as you want inside normal sentences:
- `I charge the dragon [1d20+7 to hit] dealing [2d6+4 slashing] + [1d6 radiant]!`
- `Rolling saves [3x 1d20+2 >= 13 dex save] and damage [8d6 fireball]`

---

## 5. Discord reactions

| Roll | Reaction |
| --- | --- |
| Kept natural 20 on a d20 | 🔥 and one chance for the same player in the same channel or thread |
| Next d30 within five minutes | A kept natural 30 earns 👑 and [Skating Basketball](https://klipy.com/gifs/skating-basketball). A miss spends the chance too. |
| Any face on a d67 | [67 Parrot](https://klipy.com/gifs/67-parrot) |

Use your normal roll syntax. Only the original faces count, so a 15 plus 5 cannot start a chain. In `3#d20+10`, two natural 20s earn two chances. Other players and unrelated dice leave your chances alone. The bot spends chances oldest first, one per d30 drawn, before sorting. Dropping a d30 still spends an attempt.

Public chat and public `/roll` share chances. For private rolls use `private:true` both times. Pending chances live in memory and clear on restart.

Each reply shows at most one GIF. A winning 20:30 takes priority over a d67. If the bot lacks Embed Links or the roll text contains a link, it sends only the text and emoji.
