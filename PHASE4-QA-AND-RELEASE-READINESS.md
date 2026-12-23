# Phase 4 — QA and release readiness

Working copy only. No production deployment, production configuration change, or Firestore migration was performed.

## Defects hardened in this phase
- Job option sorting now converts Firestore Timestamp, Date, ISO string, and numeric date values through the existing safe date parser. This avoids relying on `new Date(FirestoreTimestamp)` coercion when ordering the admin job selector.
- The blog edit route now normalises legacy `relatedJobIds` and `relatedPostIds` into bounded, de-duplicated arrays before EJS renders the multi-select controls. This avoids substring-style `.includes()` matches if old records contain a scalar string.

## Checks completed in this working environment
- JavaScript syntax check across repository `.js` files.
- Existing Node test suite (`npm test`).
- `npm ci --offline` was attempted but could not complete because a required package was not present in the local npm cache. No dependency installation was completed.

## Required before deployment
1. Run `npm ci` in a network-enabled, controlled build environment and retain the lockfile.
2. Run `npm test` and the repository lint command; resolve all failures.
3. Render all EJS templates, especially admin add/edit/list and public blog detail, using representative legacy and new post fixtures.
4. In staging, test create → draft → review → publish → edit → archive transitions; verify non-public content is absent from public listing, homepage feed, RSS, and sitemap.
5. Test related links with active, closed, expired, missing, and unpublished targets. Confirm no broken public links are emitted.
6. Test image upload limits, MIME validation, upload directory permissions, and safe rendering of legacy HTML.
7. Validate JSON-LD and sitemap XML with external validators after deploying to staging; verify canonical URLs, stable slugs, real dates, and no draft/review URLs.
8. Verify admin authorization and CSRF/session behavior for all write routes; confirm secrets and service credentials are not included in the deployment artifact.
9. Run a production-like smoke test with a staging Firestore project and take a backup/export before any production release.

## Release gate
Do not deploy based only on syntax checks and unit tests. EJS rendering, Firebase/Firestore integration, authentication, upload behavior, and end-to-end workflow remain unverified until the staging checks above pass.
