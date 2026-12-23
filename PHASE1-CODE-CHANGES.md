# VerifiedBPO Phase 1 code changes

This is a working-copy update based on the uploaded source ZIP. It has not been deployed.

## Implemented
- Added startup creation of `public/uploads/` and changed Multer to use an absolute upload directory.
- Added `multipart/form-data` to both blog create and edit forms.
- Added featured-image file inputs and editable featured-image alt text.
- Added blog publication states: draft, published, archived.
- New blog posts default to draft unless the admin explicitly selects published.
- Existing records with no `status` remain public for backward compatibility.
- Public blog listing, related-post links, blog detail access and sitemap now exclude drafts/archived posts for non-admin visitors.
- Admin blog listing shows publication status.
- Blog edit route preserves the existing slug when the title changes.
- Updated sitemap cache key so the previous cached sitemap is not reused after deployment.
- Public featured-image alt text uses the saved alt field, with the article title as a legacy fallback.

## Validation performed
- `node --check server.js` passed.
- Static assertions passed for the new route, form, upload, status and sitemap changes.
- No live server, Firestore database, browser rendering or deployment test was possible from this source-only ZIP.

## Important remaining blocker
- Blog article content is still rendered as raw HTML in `views/blog-post.ejs`.
- A proper HTML allowlist sanitizer is required before this security item can be considered fixed. Installing and locking a maintained sanitizer dependency could not be completed in this environment because the package-manager request timed out. Do not treat this working copy as security-complete or deploy it as the final Phase 1 release until sanitisation is implemented and tested.

## Additional checks required before deployment
1. Install dependencies in the deployment/build environment and run the application's tests.
2. Test create/edit/upload/draft/publish/archive flows using a staging Firestore project.
3. Verify all existing public blog URLs remain unchanged.
4. Confirm the hosting platform uses persistent storage for `public/uploads/`; local disk uploads may be lost on redeploy or may not be shared across multiple instances.
5. Test sitemap output and public draft access in staging.
6. Review image file signatures and upload error handling, not only extension/MIME metadata.
