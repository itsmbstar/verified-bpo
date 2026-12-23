# Phase 3 — Internal linking and content management

Working copy only. No production deployment or Firestore migration was performed.

## Internal linking
- Admin create/edit forms can curate up to 12 related job IDs and 8 related published article IDs.
- Job options are drawn from the existing jobs collection and exclude records explicitly marked closed/expired/inactive/archived/deleted or past their known expiry date.
- Article options are drawn from published blog posts only and exclude the article currently being edited.
- Public article pages render curated links to `/job/:id` and `/blog/:slug`.
- Public rendering rechecks job linkability and article publication status, so stale or unpublished related records are omitted.
- Removed implicit same-category related-article suggestions from the public article route; related content is now editor-curated.

## Content management
- Added editorial metadata fields: content type, location corridor, role, eligibility, process type, verified salary/shift/experience context, verification date, author bio, reviewer, source name and source URL.
- Source URLs are accepted only when they begin with HTTPS.
- Added an explicit `review` status between draft and published.
- Draft, review and archived articles are excluded from public blog listings, homepage feed and sitemap; admin users can still preview non-public articles using the existing admin access path.
- Admin blog list supports search plus status and category filters.
- The old generic SEO score was replaced with an editorial-readiness score based on specificity, internal links, FAQs, source/verification signals and useful metadata. It is a CMS checklist, not a Google ranking score.
- Existing published posts without a status remain public for backward compatibility.
- Existing slugs remain stable on edit.

## Data safety
- Related links store Firestore document IDs, not hardcoded URLs, and are resolved at render time.
- Job and post IDs are normalised, deduplicated and capped on write.
- Missing/expired related content is omitted instead of producing broken links.
- No existing Firestore records were bulk-modified.

## Checks
- All repository JavaScript files are syntax checked.
- Existing sanitizer test suite remains part of `npm test`.
- EJS rendering and Firestore integration still require a staging environment with dependencies and test data.
