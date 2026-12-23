# Phase 9 — Blog-to-Job Conversion Experience

## Objective
Turn relevant blog readership into qualified visits to selected job detail pages without inventing vacancies, exposing private HR contact fields, or linking expired/closed jobs.

## Changes
- Added a contextual next-step panel above the related vacancy section.
- Added a clear anchor CTA to the selected vacancy cards and a secondary route to `/jobs`.
- Replaced generic briefcase rows with responsive job cards showing only available role, employer, location, salary, experience and education fields.
- Each card opens the existing job detail page, where the site's existing conditional Call/WhatsApp/Email HR controls remain authoritative.
- Related jobs continue to come only from the post's editorially selected `relatedJobIds`.
- Existing `isJobLinkable` filtering remains in place to suppress closed, inactive, archived, deleted and expired listings.
- Added a vacancy-status disclaimer and no-login message; no raw HR contact fields are printed in blog HTML.
- Added mobile responsive styles.

## Editorial workflow
For each post, select a small set of directly relevant jobs in the CMS. Check role, corridor, eligibility and current status before publishing. Do not select unrelated vacancies merely to fill the card grid. The CMS should remain the source of truth for curated links.

## Validation
- `node --check server.js`: passed.
- `npm test`: 26 passed, 0 failed.
- Static regression tests verify curated/linkable filtering, job-detail destinations, absence of raw HR phone fields and vacancy disclaimers.
- Firebase-backed job rendering and browser visual QA remain pending in local/staging.

## Deployment
Working-copy only. Not deployed to production. Preserve existing Firestore data and test a draft blog with at least two active related jobs, one expired job and one post with no selected jobs before release.
