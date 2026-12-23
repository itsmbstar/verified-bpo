# Phase 10 — Blog & Job Conversion Analytics

## Purpose
Measure the path from a blog article to a selected vacancy, the job detail page, and HR contact actions. These metrics complement (but do not replace) Google Search Console clicks and impressions.

## What changed
- Blog vacancy-card links include an article attribution parameter (`vb_blog`) while preserving the existing job detail route.
- Vacancy-card clicks are recorded as `blog_click` / `job_card`, with the originating post and selected job ID.
- Job detail views and Call, WhatsApp, Email, and Apply clicks retain the originating blog ID in analytics metadata.
- Blog analytics aggregates views, shares, vacancy-card clicks, attributed job-detail visits, and attributed HR contact clicks.
- `/admin/analytics/blog` shows the new conversion metrics and ranks posts by attributed HR clicks, then job-card clicks and views.
- Admin-only CSV export is available at `/admin/analytics/blog.csv` and respects the selected date range.
- Analytics metadata is allowlisted to `blogPostId`, `placement`, and `platform`; arbitrary payloads such as phone numbers, email addresses, or message text are discarded.
- The tracking endpoint validates event types and action names.

## Where to view it
Admin → Analytics → Blog. Select a date range, then use **Export CSV** for a spreadsheet copy.

## Metric definitions
- **Views:** blog detail page view events.
- **Shares:** share/copy actions on a blog.
- **Job card clicks:** clicks from a blog's curated related-vacancy cards.
- **Job visits:** job detail page views carrying the originating blog ID.
- **Call / WhatsApp / Email / Apply:** clicks on the corresponding action from a job detail page reached through a blog vacancy card.
- **HR contact clicks:** sum of attributed Call, WhatsApp, Email, and Apply actions.
- **Job click rate:** job-card clicks divided by blog views; it is a directional rate, not a unique-user conversion rate.

## Data and privacy notes
- No HR phone number, HR email address, candidate phone number, or message content is sent as analytics metadata.
- Existing historic events do not contain the new article attribution and cannot be retroactively assigned to a blog. Attribution starts after this version is deployed.
- A candidate who removes the `vb_blog` query parameter or navigates away before a contact action may not be attributed to the originating article.
- These are click events, not confirmed calls, sent WhatsApp messages, applications, or hires.
- GSC impressions/clicks remain a separate source of truth for Google organic search performance.

## Validation
- `node --check server.js`: passed.
- Built-in test suite: 32 passed, 0 failed.
- Browser, Firebase/Firestore, and CSV download integration tests remain pending because they require the configured app environment.
- `npm ci` could not complete in the isolated build environment, so dependencies were not reinstalled here.

## Release checklist
1. Install this working copy in a separate local folder.
2. Run `npm ci`, `npm test`, `node --check server.js`, and `npm start`.
3. In staging, open a published article with a selected active job.
4. Click the job card and verify the job URL includes `vb_blog`.
5. Click Call/WhatsApp/Email in a test listing and verify the Blog analytics row increments under the originating article.
6. Test a direct job visit without `vb_blog`; it must not be attributed to a blog.
7. Test date filters and the admin-only CSV export.
8. Confirm Firestore rules permit the existing server-side event writes and that admin-only routes remain protected.
9. Do not deploy to production until the prior Firestore configuration and dependency audit issues are resolved.
