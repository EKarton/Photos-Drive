# CI/CD Structure

Photos Drive runs all validation, publishing, and deployments from a single path-filtered GitHub Actions workflow: [`.github/workflows/ci-cd.yaml`](../../.github/workflows/ci-cd.yaml).

- **On pull requests to `main`:** Only jobs for modified apps run (docs-only changes inside an app are skipped), and every validation job rolls up into a single required branch-protection check: **`CI Gate`**.
- **On pushes to `main`:** Validation runs again for modified apps, then triggers publishing and deployment to PyPI, Docker Hub, Render, Azure Web Apps, and Netlify.

---

## Pipeline Diagram

```mermaid
flowchart TD
    Trigger["Push or PR to main"] --> Changes["changes<br/>dorny/paths-filter"]

    Changes -->|"cli-client changed"| CLI_CI["CLI Client CI<br/>lint · test · check-version"]
    Changes -->|"web-api changed"| API_CI["Web API CI<br/>lint · test · docker build (PR)"]
    Changes -->|"web-ui changed"| UI_CI["Web UI CI<br/>lint · test · build · visual tests"]
    Changes -->|"mcp-server changed"| MCP_CI["MCP Server CI<br/>lint · test · build · docker build (PR)"]

    CLI_CI --> Gate["CI Gate<br/>(Branch Protection Check)"]
    API_CI --> Gate
    UI_CI --> Gate
    MCP_CI --> Gate

    CLI_CI -->|"push to main"| CLI_Pub["Publish to PyPI<br/>photos_drive"]

    API_CI -->|"push to main"| API_Pub["Push Docker Image<br/>ekarton/photos-drive-webapi"]
    API_Pub --> API_RenderTest["Deploy Render (Test)"]
    API_Pub --> API_RenderProd["Deploy Render (Prod)"]
    API_Pub --> API_Azure["Deploy Azure (Prod)"]

    UI_CI -->|"push to main"| UI_NetTest["Deploy Netlify (Test)"]
    UI_CI -->|"push to main"| UI_NetProd["Deploy Netlify (Prod)"]
```

---

## 1. Change Detection & Concurrency

- **Concurrency group:** `ci-cd-${{ github.ref }}`. New commits on a PR automatically cancel stale in-progress runs; pushes to `main` are never cancelled.
- **Path filters (`changes` job):** Each app triggers only when code under `apps/<app>/**` changes, explicitly excluding `apps/<app>/**/*.md` and `apps/<app>/docs/**`.
- **Workflow edits:** Modifying `.github/workflows/ci-cd.yaml` on a PR runs every app's lint, test, and build checks (excluding `cli-client-check-version`) so workflow changes are fully verified.

---

## 2. Per-App Validation Jobs

| App | Runtime | Jobs | What Runs |
|---|---|---|---|
| **CLI Client** (`apps/cli-client`) | Python 3.12 + `uv` | `cli-client-lint`<br/>`cli-client-test`<br/>`cli-client-check-version` | `mypy`, `flake8`, `isort`, `black`; ExifTool + `pytest` + coverage (`>= 50%`); verifies `pyproject.toml` version exceeds both base branch and PyPI. |
| **Web API** (`apps/web-api`) | Node 24 + `pnpm@9.6.0` | `web-api-lint`<br/>`web-api-test`<br/>`web-api-build` *(PR only)* | ESLint + Prettier; Jest + `mongodb-memory-server` (`100%` lines/statements/functions, `80%` branches) + Codecov upload; Docker Buildx check. |
| **Web UI** (`apps/web-ui`) | Node 24 + `npm` | `web-ui-lint`<br/>`web-ui-test`<br/>`web-ui-build`<br/>`web-ui-visual-tests` | `ng lint` + Stylelint + Prettier; Karma/Jasmine (`100%` TS coverage); prod Angular build; Playwright visual tests in `mcr.microsoft.com/playwright:v1.66.1-noble` (uploads diff artifact for 7 days on failure). |
| **MCP Server** (`apps/mcp-server`) | Node 24 + `pnpm@9.6.0` | `mcp-server-lint`<br/>`mcp-server-test`<br/>`mcp-server-build`<br/>`mcp-server-docker-build` *(PR only)* | `tsc --noEmit` + ESLint + Prettier; Vitest + coverage; TypeScript build; Docker Buildx check. |

### Why `CI Gate` Exists

GitHub branch protection cannot easily require conditional path-filtered jobs directly (skipped jobs can stall merges). `ci-cd.yaml` solves this with a final **`CI Gate`** job (`if: always()`) that inspects all 14 validation jobs plus `changes` and succeeds as long as every job ended in `success` or `skipped`. Branch protection only requires **`CI Gate`**.

---

## 3. Publish & Deploy Flow (`main` Only)

Deployments only run on `push` to `main` after the changed app's validation jobs pass:

- **CLI Client → PyPI (`cli-client-publish`):** Checks PyPI JSON metadata first so re-runs never fail on an existing version, then runs `uv build` and `uv publish`.
- **Web API → Docker Hub → Render & Azure:**
  1. `web-api-publish` builds `apps/web-api/Dockerfile` and pushes `ekarton/photos-drive-webapi` tagged with `latest`, `sha-<commit>`, and `<YYYYMMDD_HHMMSS>`.
  2. Three deploy jobs fan out in parallel: Render Test webhook, Render Prod webhook, and Azure Web Apps (`azure/webapps-deploy@v3`).
- **Web UI → Netlify:** Triggers the Netlify Test and Netlify Prod deploy webhooks in parallel after lint, unit tests, prod build, and Playwright visual tests all pass.
- **MCP Server:** Validated (lint, test, build, Docker build) in CI; no automated deployment job yet.

---

## 4. Required Repository Secrets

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
