---
name: dev
description: >-
  Use this skill when developing, refactoring, building, linting, testing, or
  preparing pull requests anywhere in the Photos-Drive monorepo
  (apps/cli-client, apps/web-api, and apps/web-ui). Covers the multi-shard
  MongoDB architecture, per-app toolchains and exact CI verification commands,
  strict coverage thresholds, and project coding and testing conventions.
---

# Photos-Drive Development Guide

## Monorepo Architecture

Photos-Drive has three independent applications sharing a distributed MongoDB metadata layer and Google Photos blob storage (see [docs/internal/architecture.md](../../../docs/internal/architecture.md) and [docs/internal/database_schema.md](../../../docs/internal/database_schema.md)):

- **`apps/cli-client`** (Python `>=3.10,<3.13`, `uv`, Typer): Syncs local photos/folders to MongoDB + Google Photos, indexes H3 `map_cells` and CLIP vector embeddings, and provides DB maintenance commands under `photos_drive.cli.commands.db`.
- **`apps/web-api`** (Node 24, `pnpm@9.6.0`, Express 5, TypeScript, Zod 4, MongoDB): Serves authenticated REST endpoints (`/api/v1/albums`, `/api/v1/media-items`, `/api/v1/maps/heatmap`, `/api/v1/storage/gphotos`) via Google OAuth2 + email allowlist.
- **`apps/web-ui`** (Node 20, `npm`, Angular 19.2 standalone + Signals, NgRx Store & ComponentStore, Tailwind CSS v4 + `@tailwindcss/postcss` + DaisyUI v5 + `cally`, Mapbox GL): Web client with Albums, All Photos (List + Map), Media Viewer, and AI Chat views.

### Distributed Data Model

- Every album and media item ID has the format `<clientId>:<objectId>`, where `clientId` identifies which MongoDB metadata database stores that document.
- Sub-albums, media items, and `map_cells` can reside in **different** MongoDB shards from their parent album. Always fan out queries across all configured shards (e.g., `DistributedAlbumsStore`, `DistributedMediaItemsStore`, `MapCellsRepositoryImpl`) rather than querying only the parent album's shard.
- `map_cells` stores H3 spatial cells (resolutions 0–15) with `cell_id`, `album_id`, `media_item_id`, and `date_taken`.

---

## Toolchains, Testing, and CI Checks

Always run the exact checks that GitHub Actions enforces for every app you modify.

### 1. `apps/cli-client` (Python 3.12 + `uv`)

Requires `exiftool` for full media tests.

```bash
cd apps/cli-client
uv sync --all-groups

# Lint & typecheck (matches check-pull-request-cli-client.yaml)
uv run mypy ./src ./tests
uv run flake8 ./src ./tests
uv run isort --check-only ./src ./tests
uv run black --check ./src ./tests

# Tests & coverage (fail_under = 50 in pyproject.toml)
uv run coverage run --source=photos_drive -m pytest
uv run coverage report -m

# Bump package version (updates both pyproject.toml and uv.lock)
uv version --bump patch   # or minor / major
uv sync --locked --dry-run
```

- **Version bump required on every `apps/cli-client` change**: `check-pull-request-cli-client.yaml` requires `pyproject.toml`'s version to be strictly higher than the latest version on PyPI, and `publish-cli-client.yaml` runs `uv sync --frozen` and publishes `photos_drive` to PyPI on merge to `main`. Whenever making changes to `apps/cli-client`, run `uv version --bump [patch|minor|major]` (updating both `apps/cli-client/pyproject.toml` and `apps/cli-client/uv.lock`) and verify with `uv sync --locked --dry-run`.

### 2. `apps/web-api` (Node 24 + `pnpm@9.6.0`)

```bash
cd apps/web-api
pnpm install

# Lint, build, and tests (matches check-pull-request-web-api.yaml)
pnpm lint          # eslint . && prettier . --check (fix: pnpm lint:fix)
pnpm build         # tsc
pnpm test          # jest --coverage --runInBand (uses mongodb-memory-server)
```

- **Strict coverage thresholds** (`jest.config.mjs`): **100%** statements, **100%** lines, **100%** functions, **80%** branches.
- Note: `coverage/` is not in `.prettierignore`; if running `pnpm lint` after `pnpm test`, remove `apps/web-api/coverage` if Prettier flags generated coverage files.

### 3. `apps/web-ui` (Node 20 + `npm`)

```bash
cd apps/web-ui
npm ci

# Lint, build, and tests (matches check-pull-request-web-ui.yaml)
npm run lint       # ng lint && stylelint 'src/**/*.scss' && prettier --check
npm run build      # NODE_ENV=prod ng build
npm test           # Karma + Jasmine + ChromeHeadless + coverage
```

- Run a single spec quickly with `npm run test:in -- src/path/to/file.spec.ts`.
- If Chrome is not installed locally, set `CHROME_BIN` to a Chromium browser (e.g., Microsoft Edge) when running Karma.
- **Strict coverage thresholds** (`karma.conf.js`): **100%** statements, **100%** branches, **100%** functions, **100%** lines on TypeScript (`excludes: ['**/*.html']`).
- **Tailwind CSS v4**: Configured via `.postcssrc.json` (`@tailwindcss/postcss`) and plain CSS entry `src/styles.css` (`@import 'tailwindcss';` + `@plugin 'daisyui';`). Do not reintroduce `tailwind.config.js`, `autoprefixer`, or Sass imports of Tailwind.

---

## Project Coding & Testing Conventions

Follow [photos-drive-conventions.md](../../rules/photos-drive-conventions.md):

### Code Organization (All Apps)
- **Newspaper Metaphor (Stepdown Rule)**: Order every file top-down — public APIs, entry points, and orchestration at the top; private helpers immediately below their callers in call order; low-level parsing, signing, formatting, and error-mapping utilities at the bottom.

### Angular (`apps/web-ui`)
- **Standalone + Signals**: Use standalone components, `input()` / `output()` / `model()`, `signal()`, `computed()`, and signal `viewChild()` / `viewChildren()` (do not use `@ViewChild()`).
- **Direct verb method names**: Never prefix component methods or event handlers with `on` or `click` (use `selectFolder`, `expand`, `select`, `retry`, `apply`, `clear`, `updateFilters` instead of `onSelectFolder` or `clickExpand`).
- **Explicit error states**: Stores and views must expose and render `error` states explicitly alongside loading/empty states rather than collapsing failures into an empty state.
- **Lazy popover/panel mounting**: Mount popover panel components inside `@if (...)` so they do not fire API calls before being opened.
- **DOM-driven component tests**:
  - Instantiate the component under test directly with `TestBed.createComponent(MyComponent)`—do not create dummy wrapper `TestHostComponent` classes.
  - Interact exclusively with the rendered DOM (`click()`, `input`/`change` events) and assert on the rendered DOM, `output()` subscriptions, `router.url`, or service spies. Never call component methods directly (`fixture.componentInstance.<fn>()`) or assert on component properties (`fixture.componentInstance.<prop>`).
  - Never mock `ActivatedRoute.snapshot.queryParams` (no `Object.defineProperty`) or stub `router.navigate`. Use real `provideRouter` + `RouterTestingHarness` and assert exact `router.url`.
  - Keep existing `toHaveBeenCalledWith(...)` assertions when extending store/service signatures.

### Web API (`apps/web-api`)
- Validate route query/body parameters with `zod` and propagate `req.abortController` into store calls.
- Prefer a single plural array field (e.g., `albumIds?: AlbumId[]`) in internal store/filter interfaces instead of duplicating singular + plural fields (`albumId` and `albumIds`).
- Document recursive vs non-recursive store methods clearly when traversing distributed shards.

---

## Pre-PR Verification Checklist

1. Run lint, build, and full test + coverage commands for every modified app (`cli-client`, `web-api`, `web-ui`).
2. Confirm no new `on*()`/`click*()` handlers, `@ViewChild()` decorators, wrapper test hosts, mocked `queryParams`, or direct `fixture.componentInstance` method/property calls in `apps/web-ui`.
3. If `apps/cli-client` changed, bump the library version with `uv version --bump [patch|minor|major]` (updating both `pyproject.toml` and `uv.lock`), confirm it is strictly higher than the latest PyPI release, and verify `uv sync --locked --dry-run` passes.
4. Keep PRs focused and scoped by layer/feature so CI and reviews stay clean.
