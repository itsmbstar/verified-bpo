# Phase 7 — Blog editor and public blog refresh

## Changes
- Markdown is converted to safe HTML when a blog is created or edited. Existing HTML remains supported.
- Markdown support: H1–H4 headings (mapped to the site's H2–H5 article hierarchy), paragraphs, bold, italic, inline code, links, unordered/ordered lists, blockquotes, horizontal rules and fenced code blocks.
- Converted content is still passed through the existing HTML sanitizer before it is stored.
- Admin add/edit forms explain Markdown syntax.
- Public blog cards use uploaded featured images with responsive 16:9 crops and lazy loading.
- Older posts without a featured image now receive a branded editorial cover instead of a generic briefcase icon.
- Blog listing styling refreshed: stronger hero, category filters, spacing, card typography, borders, hover and mobile layouts.
- Existing blog URLs, job linking and publishing workflow are retained.

## Validation
- `node --check server.js` — passed.
- `node --check src/utils/markdownToHtml.js` — passed.
- `npm test` — 22 passed, 0 failed.

## Deployment note
This is a working-copy change only. It has not been deployed to production. Test locally and on staging with a draft before deployment. Existing posts are not rewritten in bulk; their current HTML remains intact. New/edit saves convert Markdown automatically.
