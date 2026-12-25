---
description: Project-wide coding, testing, API, and release conventions for Photos-Drive
---

# Photos-Drive Engineering Conventions

## Angular (`apps/web-ui`)

### Naming & Architecture
- **Direct verb method names (no `on*()` or `click*()` prefixes)**: Do not name component methods or event handlers `on.*()` or `click.*()` (e.g., avoid `onSelectFolder`, `onApply`, `clickExpand`, `clickSelect`, `clickRetry`). Use direct verb names instead (e.g., `selectFolder`, `expand`, `select`, `retry`, `apply`, `clear`, `updateFilters`).
- **Use signal `viewChild()` instead of `@ViewChild()`**: Prefer Angular's signal-based `viewChild()` / `viewChildren()` over decorator-based `@ViewChild()` / `@ViewChildren()`.
- **Explicit error states**: Stores and list/panel views should track and render `error` states explicitly alongside loading/empty states—never collapse failed requests into an empty state.
- **Lazy popover/panel loading**: Avoid eagerly instantiating popover/panel children that trigger API calls before the user opens them.

### Component Testing (`*.component.spec.ts`)
- **Test components directly (no wrapper host components)**: Instantiate the component under test directly with `TestBed.createComponent(MyComponent)`, set inputs with `fixture.componentRef.setInput(...)`, and subscribe to `output()` emitters to verify emitted values rather than wrapping components in dummy `TestHostComponent` classes.
- **DOM-only interaction and assertions**: In all Angular component tests, always interact with the rendered DOM (clicks, input/change events) and assert on the rendered DOM (plus output subscriptions / router URL / API calls). Never call component methods directly (`fixture.componentInstance.<fn>()`) and never assert on component state properties (`fixture.componentInstance.<prop>`).
- **No mocked `queryParams` or `router.navigate`**: Do not mock `ActivatedRoute.snapshot.queryParams` (e.g., via `Object.defineProperty`) or stub `router.navigate`. Use real Angular Router navigation (`provideRouter` + `RouterTestingHarness`) and assert the exact resulting `router.url`.
- **Keep existing assertions**: When updating existing store or component specs for new fields, update existing `toHaveBeenCalledWith(...)` assertions rather than deleting them.
- **100% TypeScript coverage**: `apps/web-ui/karma.conf.js` enforces 100% statements, branches, functions, and lines on TypeScript files.

## Web API (`apps/web-api`)
- **Avoid redundant singular + plural filter fields**: In internal repository/store/filter interfaces, prefer a single array field (e.g., `albumIds?: AlbumId[]`) rather than carrying both `albumId` and `albumIds`.
- **100% test coverage**: `apps/web-api/jest.config.mjs` enforces 100% statements, lines, and functions (and 80% branches).

## CLI Client (`apps/cli-client`)
- **Bump package version on changes**: Whenever making changes to `apps/cli-client`, run `uv version --bump [patch|minor|major]` inside `apps/cli-client` to bump `version` in both `apps/cli-client/pyproject.toml` and `apps/cli-client/uv.lock` (verified with `uv sync --locked --dry-run`), ensuring the version is strictly higher than the latest PyPI release (enforced on PRs by `check-pull-request-cli-client.yaml` and published on merge to `main` by `publish-cli-client.yaml`).
