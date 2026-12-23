# Phase 8 — Article Reading Experience

## Scope
Improve the individual public blog article page while preserving existing routes, article data, SEO metadata, JSON-LD integration, related-job IDs, and editorial workflow.

## Changes
- Moved the featured image directly below the article title/metadata so readers see the cover before the article facts and body.
- Added high-priority image loading for the main cover (`fetchpriority="high"`, `decoding="async"`) and retained lazy loading for related thumbnails.
- Added a styled branded fallback cover when an older post has no featured image.
- Added an excerpt/deck below the cover to establish the article's subject before the detail sections.
- Widened the reading canvas and introduced a desktop two-column reading layout with a sticky table of contents and a dedicated article-content column.
- Stacked the reading layout on mobile and tablet widths.
- Added featured-image thumbnails to related article cards, with a visual fallback for posts without images.
- Preserved the article facts, FAQ, author/reviewer, tags, sharing, related vacancy links and existing canonical/schema wiring.

## Validation
- `node --check server.js`: passed.
- `npm test`: 22 passed, 0 failed.
- EJS compile/runtime render was not run because dependencies are not installed in this extracted working copy.
- Browser visual QA and Firebase-backed rendering remain required on the user's local/staging environment.

## Deployment note
This is a working-copy change only. It has not been deployed to production. Test on localhost/staging before deployment, and do not overwrite the production source until the Firestore/configuration issues from the previous release checklist are resolved.
