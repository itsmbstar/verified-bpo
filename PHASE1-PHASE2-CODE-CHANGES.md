# VerifiedBPO Phase 1 + Phase 2 code changes

Working-copy changes based on the uploaded source ZIP. Not deployed.

## Phase 1 — publishing safety
- Added a strict allowlist HTML sanitizer at `src/utils/htmlSanitizer.js`.
- Sanitizes blog HTML on both create/edit writes and again at public rendering, protecting legacy stored content.
- Removes script/style/iframe/object/embed/SVG/MathML/form and other active content.
- Allows a limited set of editorial tags and safe attributes only; removes event handlers and unsafe URL schemes.
- Allows local `/uploads/` and `/images/` image paths or HTTPS image URLs.
- Adds `rel=noopener noreferrer` for links opening in a new tab.
- Added Node built-in tests for safe markup, active content removal, event handlers, unsafe URLs, safe links, images and entity handling.
- Existing working-copy changes retained: image form multipart support, upload directory creation, featured image alt text, draft/published/archived status, legacy published compatibility, stable edit slugs, and homepage/public listing status filtering.

## Phase 2 — structured data, FAQ management and sitemap
- Expanded BlogPosting JSON-LD with publisher, author, URL, mainEntityOfPage, language, article section and word count.
- Adds image when a featured image exists.
- Uses actual stored publication/modification dates only; no fabricated current-date fallback.
- Adds FAQ editor (one `Question | Answer` per line, max 15), stores parsed FAQ records, displays them visibly, and emits FAQPage JSON-LD only when real FAQs exist.
- Reuses the existing FAQ JSON-LD slot in the shared head template.
- Corrected tag query filtering so article tag links can filter blog posts.
- Sitemap cache key bumped; sitemap now includes every published blog post with a slug (not drafts/archived), and XML-escapes URL values.
- Sitemap lastmod is omitted when a real date is unavailable; walk-in URLs no longer claim the current date as their modification date.
- Homepage blog feed excludes draft/archived content.

## Tests completed
- `node --check` passed for all repository JavaScript files.
- Node built-in sanitizer test suite passed (7 tests).
- Static assertions passed for write/render sanitisation, FAQ schema wiring, public status filtering and sitemap changes.

## Not verified in this environment
- EJS template rendering was not integration-tested because project npm dependencies are not installed in this working environment.
- `npm install` could not complete because package registry access timed out.
- No Firestore staging database, production server, browser, file upload endpoint or deployed sitemap was available.
- No deployment was performed.

## Required staging checks before deployment
1. Run `npm ci` and `npm test` in the normal build environment.
2. Render blog add/edit/detail templates and test FAQ textarea round-trip.
3. Test stored legacy blog content, including old HTML, for formatting regressions.
4. Test draft/published/archived access with and without admin sessions.
5. Test image uploads, file-type validation, persistence and CDN/static serving.
6. Validate BlogPosting/FAQPage/BreadcrumbList JSON-LD and sitemap XML with validators.
7. Confirm current production slugs and sitemap output before release.
