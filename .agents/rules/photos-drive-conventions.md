---
description: Project-wide coding, testing, API, and release conventions for Photos-Drive
---

# Photos-Drive Engineering Conventions

## Angular (`apps/web-ui`)

### Naming & Architecture
- **No `on*()` method prefixes**: Do not name component methods or event handlers `on.*()` (e.g., avoid `onSelectFolder`, `onApply`, `onClear`, `onFiltersChange`). Use direct verb names instead (e.g., `selectFolder`, `apply`, `clear`, `updateFilters`).
- **Explicit error states**: Stores and list/panel views should track and render `error` states explicitly alongside loading/empty states—never collapse failed requests into an empty state.
- **Lazy popover/panel loading**: Avoid eagerly instantiating popover/panel children that trigger API calls before the user opens them.

### Component Testing (`*.component.spec.ts`)
- **DOM-only interaction and assertions**: In all Angular component tests, always interact with the rendered DOM (clicks, input/change events) and assert on the rendered DOM. Never call component methods directly (`fixture.componentInstance.<fn>()`) and never assert on component properties (`fixture.componentInstance.<prop>`).
- **Use unique test host components**: When testing component inputs/outputs, wrap the component in a lightweight standalone test host component with a unique class name and unique `selector` (to avoid Angular `NG0912` collisions), pass inputs via `fixture.componentRef.setInput(...)`, and render outputs into the DOM for assertions.
- **No mocked `queryParams` or `router.navigate`**: Do not mock `ActivatedRoute.snapshot.queryParams` (e.g., via `Object.defineProperty`) or stub `router.navigate`. Use real Angular Router navigation (`provideRouter` + `RouterTestingHarness`) and assert the exact resulting `router.url`.
- **Keep existing assertions**: When updating existing store or component specs for new fields, update existing `toHaveBeenCalledWith(...)` assertions rather than deleting them.
- **100% TypeScript coverage**: `apps/web-ui/karma.conf.js` enforces 100% statements, branches, functions, and lines on TypeScript files.

## Web API (`apps/web-api`)
- **Avoid redundant singular + plural filter fields**: In internal repository/store/filter interfaces, prefer a single array field (e.g., `albumIds?: AlbumId[]`) rather than carrying both `albumId` and `albumIds`.
- **100% test coverage**: `apps/web-api/jest.config.mjs` enforces 100% statements, lines, and functions (and 80% branches).

## CLI Client (`apps/cli-client`)
- **Bump package version on changes**: Whenever a PR modifies `apps/cli-client`, bump `version` in `apps/cli-client/pyproject.toml` and update the corresponding `photos-drive` version in `apps/cli-client/uv.lock` (verified with `uv sync --locked --dry-run`), because `publish-cli-client.yaml` publishes to PyPI on merge to `main`.
