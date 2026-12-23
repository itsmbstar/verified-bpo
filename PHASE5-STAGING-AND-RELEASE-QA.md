# Phase 5 — Staging Integration & Release QA

## Scope

This phase adds regression checks around the existing job and walk-in contact paths and documents the staging gate. It does not deploy code, alter production Firestore records, or change the live site.

## Contact-path regression checks added

- Job detail route decrypts stored HR phone, WhatsApp and email fields before rendering.
- Job detail page conditionally renders Call HR, WhatsApp HR and Email HR actions.
- Walk-in detail page conditionally renders WhatsApp, Call and Email actions.
- Walk-in listing cards retain their contact actions.
- Job create/edit routes encrypt HR contact fields before saving.

The website currently presents contact **actions/buttons**, not necessarily the raw phone digits as visible text. On job details, the Call HR number is supplied to the browser's confirmation prompt; WhatsApp is linked through a WhatsApp action. Walk-in pages likewise use action buttons. These checks establish that the code paths remain present; they do not prove that a particular live record contains a valid number.

## Automated checks

Run:

```bash
npm ci
npm test
```

The new regression tests use Node's built-in test runner and inspect the route/template wiring without requiring a production database.

## Required staging tests (not executable in this offline workspace)

1. Create a test job with a test-only HR phone, WhatsApp and email; confirm all three actions render and open the expected handlers.
2. Edit that job; confirm saved encrypted contacts remain available after a fresh detail-page request.
3. Create and edit a test walk-in with separate contactPhone and whatsappNumber values; confirm Call and WhatsApp actions use the correct respective values.
4. Test Indian numbers stored as 10 digits and with country prefix; confirm tel and wa.me destinations are valid.
5. Test records with missing phone, WhatsApp or email independently; no broken/empty buttons should appear.
6. Test expired/closed jobs and past walk-ins; confirm contact actions follow the site's expiry policy.
7. Confirm existing jobs, walk-ins, images, company details, contact values and URLs remain unchanged after deployment migration (there is no planned data migration in this phase).
8. Check desktop and mobile rendering, including tap targets and keyboard access.
9. Verify sitemap, robots, canonical URLs, JobPosting/Event JSON-LD, 404s, admin authentication and server logs.

## Release decision

**Not approved for production yet.** Dependencies could not be installed in offline mode because the npm cache lacks a required package. Consequently EJS rendering, Express route execution, Firebase reads/writes, browser behavior and staging data checks remain unverified. Run the commands above in a network-enabled controlled build and complete the staging checklist before release.

## Important distinction about visible phone digits

A visible “Call HR” or “WhatsApp HR” button is not the same as displaying the phone number as text. This phase preserves the existing button-based contact UX. If the product requirement is to print the actual digits beside the buttons, treat that as a separate explicit UI change and confirm whether both phone and WhatsApp numbers should be public.
