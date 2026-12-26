# CLAUDE.md: lovetta-chores

A household chore and project app for Grant and Cass. It's a static React 19 + TypeScript single-file app on GitHub Pages, and its data lives as JSON in a separate private repo.

## Layout

- `src/app.tsx`: the entire app (types, GitHub store, date/rotation logic, components, CSS string). Keep it single-file unless Grant asks otherwise.
- `seed/*.json`: starting data, bundled into the app and written to the data repo when a file is missing.
- `index.html`, `public/`: page shell, manifest and icon.
- `build.mjs`: esbuild bundle into `dist/`. `.github/workflows/pages.yml` deploys on push to `main`.
- `tests/e2e.py`: Playwright run against a mocked GitHub contents API. Update it when flows change.

## Data (in `gphill1396/lovetta-chores-data`, `data/<name>.json`)

| File | Shape |
|---|---|
| `house.json` | `{rooms: Room[], chores: Chore[]}`. A room has `zone` A/B/shared for rotation, `fixedOwner` for keep-rooms mode, and `pinned` to never rotate. A chore has `freq` weekly/monthly/seasonal, `months` (seasonal only), `prn` (as needed), an optional permanent `owner`, optional `zone`/`fixedOwner` to split one room's chores between people, `months` (also allowed on weekly/monthly chores to limit them to a season, e.g. mowing), `standard` ("done means", plus `standardBy`/`standardAt`), and `size` S/M/L/XL (old data may have `effort` 1–3; always read through `choreSize()`). |
| `settings.json` also has | `colors[person]` (ink id from `INKS`), `lastCheckin {at, by, week}`, `lastMonthCheckin {at, by, month}`, and `budgets[person]`: 7 numbers, minutes of free time per weekday with index 0 = Sunday (falls back to `DEFAULT_BUDGET`) |
| `settings.json` | `mode` rotate/fixed, `rotation.anchorWeek`/`anchorMonth`/`zoneAStarts` |
| `log.json` | `done["<period>|<choreId>"] = {by, at}`. Period is `W<monday yyyy-mm-dd>` or `M<yyyy-mm>`. Pruned after 400 days. |
| `projects.json` | `projects: Project[]`. Planning: `days[]` (an XL job can span several), `week` (weekKey), `month` (`M<yyyy-mm>`), plus legacy `focus` (read through `projWeek()`), and `sessions[] {by, at, day}` for "worked on it". Priority 1 = highest, `size` S/M/L/XL (falls back to the sheet's `effort`, where 1 = hardest; always read through `projectSize()`), `lead` grant/cass/both, `status` todo/doing/done. |
| `lists.json` | `lists: {id, name, items: {id, text, done, by, at}[]}[]` |
| `plans.json` | `items["<period>|<choreId>"] = {day?, dayBy?, owner?, skip?: {by, reason, at}}`. `owner` = covering for that period (accepted hand-off or "I'll do it"). Pruned after 120 days. |
| `activity.json` | `items: Activity[]`, where `kind` is note/request/kudos/nudge/skip/standard/took/checkin. `ref` = `{type: chore|project|item, id, title, period?}`. Requests have `status` open/accepted/declined and `permanent`. Pruned after 180 days, except open requests. |

All writes go through `mutate(name, fn, message)` in `useData()`. It runs `fn` once on what's on screen, turns the result into a short list of edits (`diff()`), and puts that on a waiting list in localStorage (`lc:waiting:<repo>`), shared by every open tab. `flush()` sends the list in order, one tab at a time, through `GitHubStore.save()`, which re-reads on a 409/422 sha conflict and applies the edits again with `applyEdits()`. So a change survives no signal, a restart and a retry, and it only touches the fields it names. Rules that follow from that: change only what the person changed (forms use `mergeForm(x, was, now)`), give new list items an `id`, and make undo take back only its own change, because the other phone may have added something since. Each data file also carries `applied`, the ids of its last 200 saved changes, so a change whose answer got lost isn't made twice on top of newer work; leave it in place. A request with no answer in 20 seconds counts as no signal. Before rolling back to an older build, check that neither phone shows "N waiting": the older build can't send that list. The commit message is user-visible history: write it as "Grant did X".

## Ownership rules (`inst()` → `baseOwner` → `roomOwner`)

A per-period plan `owner` (a trade) comes first, then the chore's `owner`. Next, a pinned room or fixed mode means the room's `fixedOwner` applies. Next, a shared zone means both. Otherwise rotation applies: weekly chores flip every Monday, and monthly/seasonal chores flip on the 1st, both counted from the anchors.

## Information architecture

Time comes first. The tabs are **Today**, **Plan** (Week / Month), **House** (Chores / Projects, the backlog) and **Lists**. Chores and projects become an `Item` (`choreItem()` / `projectItem()`) and render through `ItemRow`, so they look and behave the same once planned. Planning UI is `PlanControls` (shared by `PlanSheet`, the chore card and the project card), which uses `DayChip` load meters from `computeLoads()` (minutes per day per person, sizes → `SIZE_MIN`). `projInfo()` decides where a project sits relative to now (this week / this month / carried over / overdue). Unfinished plans must roll forward and never disappear.

## UI conventions

- All mutations live in `makeActions()`. Each one calls `toast(text, undo)` so the user can undo, and undo is just another idempotent set.
- Chore rows have two targets: the checkbox toggles done, and the title opens `ChoreSheet` (plan, standard, size, hand-off, skip, notes).
- The inbox feed is derived from `activity` plus recent `log` check-offs and finished projects. "Seen" is per device, in localStorage.
- Sizes are weighted S1 M2 L4 XL8 (`SIZE_WEIGHT`), and they drive the balance, the check-in load and the "I have…" filter (`fits()`).
- The person using a phone is `me`. Their color is `var(--me)`, and each person's is `var(--grant)`/`var(--cass)`.
- Cass is particular about polish. Keep copy plain, give buttons verbs, never leave a dead end, and only ask for confirmation when nothing can undo the action.

## Adding a feature

1. Add types and any new data file to `Data`, `FILES` and `SEED`. A new file gets seeded automatically on first load.
2. Build the UI as a component plus a tab in `TABS`, or a section in `SettingsSheet`.
3. `node build.mjs && python3 tests/e2e.py`, and extend the test.
4. Write user-facing copy in sentence case, plainly. Errors say what to do next.

Grant prefers features scoped as user stories with acceptance criteria.
