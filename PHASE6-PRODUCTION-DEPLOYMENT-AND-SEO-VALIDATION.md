# Phase 6 — Production deployment preparation & SEO validation

## Scope and release status

This is a release-preparation working copy only. No production hosting, DNS, Firebase/Firestore records, Google Search Console settings, or live website files were changed. **Not approved for production deployment yet.**

## Code changes in this phase

1. **Production configuration fails closed:** production startup now requires explicit session, encryption, admin, canonical URL and Firebase client configuration values. It rejects weak/sample secrets and non-HTTPS `SITE_URL`.
2. **Session cookie hardening:** production session cookies use `Secure`, `HttpOnly` and `SameSite=Lax`.
3. **Vacancy freshness:** viewing a job detail page no longer silently extends its expiry. Expiry must be extended only after HR re-verification through the admin workflow.
4. **JobPosting structured data:** `datePosted`, `dateModified` and `validThrough` are emitted only from stored dates. Expired/closed/inactive/archived/deleted jobs do not receive JobPosting JSON-LD and their detail pages are marked `noindex`.
5. **Sitemap:** non-linkable jobs are filtered out; published-only blog filtering remains in place.
6. **AI crawler guidance:** `/llms.txt` no longer claims every listing has a verified HR contact or guarantees that every listing has phone/WhatsApp/email contact. It tells candidates to check each listing.
7. **Robots:** removed the unsupported `Host` directive.

## Critical encryption-key migration warning

The previous source contains a fallback encryption key for non-production development. **Do not simply set a new production `ENCRYPTION_KEY` if any existing HR contact fields were encrypted using the old fallback key.** Those values will no longer decrypt. Before first production rollout:

- Determine which key encrypted the existing `hrNumberEncrypted`, `hrWhatsappEncrypted` and `hrEmailEncrypted` fields.
- Preserve that key securely for a controlled migration, or migrate records with a reviewed script that decrypts with the old key and re-encrypts with the new key.
- Back up Firestore before any migration and test a sample on a staging clone.
- Never paste secrets into source code, tickets, chat, or this report.

The release guard intentionally requires a strong explicit key. This can prevent startup until the legacy-key question is resolved; that is a deliberate safety gate.

## Required production environment configuration

Set values in the hosting provider's secret manager, not in Git:

- `NODE_ENV=production`
- `SITE_URL=https://www.verifiedbpo.com` (must match the canonical host exactly)
- `SESSION_SECRET` (random, at least 32 characters)
- `ENCRYPTION_KEY` (strong, at least 32 characters; see migration warning)
- `ADMIN_EMAIL` and `ADMIN_PASSWORD` (unique password, at least 16 characters)
- `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`, `FIREBASE_APP_ID`
- `PORT` as required by the hosting provider
- Google Indexing API service-account variables only if that integration is enabled and authorised.

`BASE_URL` should also be set to the same canonical origin because RSS and indexing helpers use it.

## Pre-deployment checklist

### Build and application

- [ ] Use the supported Node.js runtime (18+ per `package.json`; prefer the currently supported LTS runtime validated by hosting).
- [ ] Run `npm ci` in a network-enabled clean build environment.
- [ ] Run `npm test` and any configured lint checks.
- [ ] Render every changed EJS page in a test Express environment.
- [ ] Test login, logout, session persistence and secure cookies behind the actual HTTPS proxy.
- [ ] Test blog draft/review/published/archived transitions and stable slugs.
- [ ] Test image uploads, safe HTML rendering and editorial metadata.
- [ ] Test job and walk-in phone/WhatsApp/email actions with test-only contact records.
- [ ] Confirm the production secret configuration and encryption-key migration plan before enabling production mode.

### Data and operations

- [ ] Take a Firestore backup/export and verify restore procedure.
- [ ] Deploy to staging using a staging Firebase project, never production credentials.
- [ ] Verify no production records are rewritten by application startup.
- [ ] Confirm logs do not expose HR contact values, passwords, session secrets or encryption keys.
- [ ] Confirm upload persistence/backups; local ephemeral disks are not suitable for durable uploads unless the host explicitly provides persistent storage.
- [ ] Prepare rollback artifact and confirm the prior release can be restored.

### SEO validation

- [ ] Confirm homepage, `/jobs`, `/walk-in-jobs`, published blog posts and individual job URLs return the expected status.
- [ ] Confirm one canonical host and HTTPS redirects; check `www` versus non-`www` consistency.
- [ ] Validate `/robots.txt`, `/sitemap.xml`, `/llms.txt` and `/jobs.rss` on staging.
- [ ] Confirm sitemap URLs are absolute, canonical, indexable and not expired/draft/review/archived.
- [ ] Confirm expired job detail pages are noindexed and do not emit JobPosting JSON-LD.
- [ ] Validate active JobPosting JSON-LD using Google's Rich Results Test and Schema Markup Validator; check dates, location, employer, salary and employment type against the visible page.
- [ ] Validate BlogPosting and breadcrumb JSON-LD; FAQ markup only where visible FAQs exist.
- [ ] Check 404/410 behavior, redirect chains, duplicate canonicals, internal links and mobile rendering.
- [ ] After production release, submit the sitemap in Search Console and monitor Page Indexing, Job Details impressions/clicks and crawl errors. Do not request mass indexing for expired vacancies.

## Verification performed in this workspace

- `node --check server.js`: passed.
- `node --test`: 19/19 passed (sanitizer, contact-path regression and Phase 6 static release checks).
- ZIP integrity: to be checked after packaging.
- `npm ci`: attempted but timed out in this environment. Dependencies therefore remain unavailable here.
- EJS runtime rendering, Express startup, Firebase staging integration, browser testing, rich-result validation and production HTTP checks: **not run**.

## Release decision

**HOLD — staging validation required.** Static checks pass, but this workspace cannot establish that the application starts with the real hosting configuration or that EJS/Firebase/browser behavior works. Resolve the encryption-key migration question before changing production secrets. Deploy only after every required staging gate is signed off.
