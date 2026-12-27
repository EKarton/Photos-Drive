# CI/CD Structure

Photos Drive runs all validation, publishing, and deployments from a single path-filtered GitHub Actions workflow: [`.github/workflows/ci-cd.yaml`](../../.github/workflows/ci-cd.yaml).

The pipeline has two distinct flows:
1. **PR Creation (`pull_request` → `main`):** Validates changed apps and enforces the `CI Gate` merge check.
2. **PR Submission (`push` → `main`):** Re-validates changed apps, builds release artifacts, and deploys to test and production.

---

## 1. PR Creation (`pull_request` → `main`)

Opening or pushing commits to a PR cancels any previous in-progress run for that branch (`concurrency.cancel-in-progress: true`), detects which apps changed, and runs only the relevant checks (ignoring `**/*.md` and `docs/**` inside each app). Editing `.github/workflows/ci-cd.yaml` runs all four apps' lint, test, and build checks.

```mermaid
flowchart TD
    PR["PR Opened / Updated"] --> Changes["changes<br/>dorny/paths-filter"]

    Changes -->|"cli-client"| CLI["CLI Client<br/>lint · test · version > base & PyPI"]
    Changes -->|"web-api"| API["Web API<br/>lint · test · Docker build (no push)"]
    Changes -->|"web-ui"| UI["Web UI<br/>lint · test · build · Playwright visual"]
    Changes -->|"mcp-server"| MCP["MCP Server<br/>lint · test · build · Docker build (no push)"]

    CLI --> Gate["CI Gate<br/>(Required Branch Protection Check)"]
    API --> Gate
    UI --> Gate
    MCP --> Gate
```

- **Why `CI Gate` exists:** Skipped path-filtered jobs can stall GitHub branch protection if required individually. `CI Gate` (`if: always()`) checks `changes` plus all 14 validation jobs and passes when every job is either `success` or `skipped`, so branch protection only requires **`CI Gate`**.
- **PR-only checks:** `web-api-build` and `mcp-server-docker-build` validate Docker builds without pushing; `cli-client-check-version` additionally queries PyPI to ensure the new version is strictly higher than the published release.

---

## 2. PR Submission (`push` → `main`)

Merging a PR into `main` triggers a non-cancellable run. Changed apps re-run their validation jobs and then fan out to publish and deploy:

```mermaid
flowchart TD
    Push["Commit Merged to main"] --> Changes["changes<br/>dorny/paths-filter"]

    Changes -->|"cli-client"| CLI["CLI Client<br/>lint · test · version > prev commit"]
    CLI --> PyPI["Publish to PyPI<br/>photos_drive (skips if version exists)"]

    Changes -->|"web-api"| API["Web API<br/>lint · test"]
    API --> Docker["Push Docker Image<br/>ekarton/photos-drive-webapi"]
    Docker --> RenderTest["Deploy Render (Test)"]
    Docker --> RenderProd["Deploy Render (Prod)"]
    Docker --> AzureProd["Deploy Azure (Prod)"]

    Changes -->|"web-ui"| UI["Web UI<br/>lint · test · build · Playwright visual"]
    UI --> NetTest["Deploy Netlify (Test)"]
    UI --> NetProd["Deploy Netlify (Prod)"]

    Changes -->|"mcp-server"| MCP["MCP Server<br/>lint · test · build<br/>(no auto-deploy yet)"]
```

- **CLI Client → PyPI (`cli-client-publish`):** Checks PyPI JSON metadata first so re-runs never fail on an existing version, then runs `uv build` and `uv publish`.
- **Web API → Docker Hub → Render & Azure:** `web-api-publish` builds `apps/web-api/Dockerfile` and pushes tags `latest`, `sha-<commit>`, and `<YYYYMMDD_HHMMSS>`, then fans out in parallel to Render Test, Render Prod, and Azure Web Apps (`azure/webapps-deploy@v3`).
- **Web UI → Netlify:** Triggers the Netlify Test and Prod deploy webhooks in parallel once lint, unit tests, prod build, and visual regression tests pass.

---

## 3. Per-App Validation Details

| App | Runtime | Checks |
|---|---|---|
| **CLI Client** (`apps/cli-client`) | Python 3.12 + `uv` | `mypy`, `flake8`, `isort`, `black`; ExifTool + `pytest` + coverage (`>= 50%`); `pyproject.toml` version bump check. |
| **Web API** (`apps/web-api`) | Node 24 + `pnpm@9.6.0` | ESLint + Prettier; Jest + `mongodb-memory-server` (`100%` lines/statements/functions, `80%` branches) + Codecov upload; Docker Buildx check (PR). |
| **Web UI** (`apps/web-ui`) | Node 24 + `npm` | `ng lint` + Stylelint + Prettier; Karma/Jasmine (`100%` TS coverage); prod build; Playwright visual tests in `mcr.microsoft.com/playwright:v1.66.1-noble` (uploads diff artifact for 7 days on failure). |
| **MCP Server** (`apps/mcp-server`) | Node 24 + `pnpm@9.6.0` | `tsc --noEmit` + ESLint + Prettier; Vitest + coverage; TypeScript build; Docker Buildx check (PR). |

---

## 4. Repository Secrets

| Secret | Used By |
|---|---|
| `PYPI_TOKEN` | `cli-client-publish` |
| `CODECOV_SECRET` | `web-api-test` |
| `DOCKER_USERNAME`, `DOCKER_PASSWORD` | `web-api-publish` |
| `RENDER_DEPLOY_TEST_APP_HOOK_URL`, `RENDER_DEPLOY_PROD_APP_HOOK_URL` | `web-api-deploy-*-render` |
| `AZURE_WEBAPP_PUBLISH_PROFILE` | `web-api-deploy-prod-azure` |
| `NETLIFY_DEPLOY_TEST_APP_HOOK_URL`, `NETLIFY_DEPLOY_PROD_APP_HOOK_URL` | `web-ui-deploy-*-netlify` |

---

## 5. Dependency Automation (Dependabot)

[`.github/dependabot.yml`](../../.github/dependabot.yml) opens weekly grouped minor/patch PRs across:
- `github-actions` (root `/`)
- `uv` (`/apps/cli-client`)
- `npm` (`/apps/web-api`, `/apps/web-ui`, `/apps/mcp-server`)
- `docker` (`/apps/web-api`)

> **Pinned exception:** Major updates to `@huggingface/transformers` in `apps/mcp-server` are ignored because v4 pulls `onnxruntime-node >= 1.30`, which drops Intel Mac (`darwin/x64`) native bindings.
