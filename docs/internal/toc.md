# Internal Documentation

Developer guides for how Photos Drive is structured and built:

- **[Architecture Overview](./architecture.md)** — How the four apps, data stores, auth flows, and CI/CD fit together.
- **[Database Schemas & Indexing](./database_schema.md)** — MongoDB collections, ID conventions, indexes, and the local INI format.
- **[Heatmap Design & Implementation](./heatmap_doc.md)** — How geotagged photos are indexed with H3, queried by tile, and rendered on Mapbox GL.
- **[Token Refresh Concurrency & Distributed Locking](./token_refresh_concurrency.md)** — How CLI and Web API share OAuth2 tokens and serialize CLI writes without collisions.
- **[Integrating New Photo Storage Substrates](./storage_providers.md)** — Minimum requirements and integration checklist for adding a new blob storage provider.
- **[CI/CD Structure](./ci_cd.md)** — Path-filtered GitHub Actions pipeline, `CI Gate`, deployment targets, and Dependabot setup.
