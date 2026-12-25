# Deploying to Netlify

To deploy the app to Netlify, you need to set:

1. Branch to main
2. Base directory to `apps/web-ui`
3. Build command to `NODE_ENV=prod npm run build -- --configuration production`
4. Publish directory to `apps/web-ui/dist/photos-drive-web-ui/browser`
5. Add the required environment variables, including:
    - NG_APP_LOGIN_URL: The login url to the web api (ex: <http://localhost:3000/auth/v1/google>)
    - NG_APP_WEB_API_ENDPOINT: The endpoint to the web api (ex: <http://localhost:3000>)
6. Set the build type to Angular

## Deploying from GitHub Actions

Production deploys are triggered by [ci-cd.yaml](../../../.github/workflows/ci-cd.yaml) after Web UI linting, tests, and build pass on `main`:

1. In Netlify, go to **Site configuration → Build & deploy → Continuous deployment → Build hooks** and create a build hook targeting `main` for each site (Test and Prod).
2. Add the generated hook URLs as GitHub repository secrets named `NETLIFY_DEPLOY_TEST_APP_HOOK_URL` and `NETLIFY_DEPLOY_PROD_APP_HOOK_URL`.
3. *(Recommended)* To prevent Netlify from auto-deploying `main` before GitHub Actions finishes (while still keeping PR Deploy Previews), set Netlify's **Build ignore command** (or `[build] ignore` in `netlify.toml`) to:

   ```bash
   [ "$CONTEXT" = "production" ] && [ -z "$INCOMING_HOOK_TITLE" ]
   ```
