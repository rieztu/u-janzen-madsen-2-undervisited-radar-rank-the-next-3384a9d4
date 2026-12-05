# Undervisited Radar: Rank the Next Roblox Breakout

Entry for make.fun's "Undervisited Radar: Rank the Next Roblox Breakout"
($500 USDC). An offline, deterministic program (`main.ts`, Node 22, no
dependencies, no network) that reads one JSON snapshot of Roblox game
records and writes a ranked shortlist of game ids.

## Run

```sh
node main.ts < snapshot.json
```

Input is read from stdin when piped, otherwise from the first `*.in` /
`*.json` file under `$MAKEFUN_INPUT_DIR` (default `/input`). Output is
one game id per line on stdout, and the same text is written to the
matching `.out` file under `$MAKEFUN_OUTPUT_DIR` (default `/output`).

## Input

A JSON array of games, or an object holding the array under `games` /
`snapshot` / `data` / `records` / `entries`, or a map from id to game.
Each game carries (camelCase or snake_case): `id`, `name`, `creator`,
`totalVisits`, `favorites`, `avgSessionLength`, `daysSinceRelease` and
`dailyVisits` — daily visits for the last two weeks, oldest first.

## How it ranks

Only games below 25,000 total visits may be listed. A game is picked
only when its **sustained** rate — the median of its most recent 7
days, which a single viral spike cannot inflate — would carry it past
100,000 total visits in 30 days after damping by its week-over-week
trend, when at least half of the recent 7 days individually clear the
daily rate the gap requires, and when it is not collapsing versus the
prior week. Ranking is by projected headroom weighted by consistency,
with small multipliers from the favorites rate and average session
length. A 14-day daily sum larger than the cumulative total is not
treated as an error: synthetic snapshots may draw the total and the
daily series independently, so only the median, the multi-day test and
the trend decide.

When nothing passes the gates the output is empty: a quiet week, or a
week of one-day wonders, earns no picks rather than guesses.

## Files

- `main.ts` — the whole program.
- `LICENSE` — MIT.
