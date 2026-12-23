const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');

test('production startup requires explicit strong secrets and HTTPS canonical origin', () => {
  assert.match(server, /required = \['SESSION_SECRET', 'ENCRYPTION_KEY', 'ADMIN_PASSWORD', 'SITE_URL', 'FIREBASE_API_KEY'/);
  assert.match(server, /SESSION_SECRET\.length < 32/);
  assert.match(server, /ENCRYPTION_KEY\.length < 32/);
  assert.match(server, /ADMIN_PASSWORD\.length < 16/);
  assert.match(server, /https:/);
});

test('production session cookie is secure and same-site', () => {
  assert.match(server, /secure: process\.env\.NODE_ENV === 'production'/);
  assert.match(server, /sameSite: 'lax'/);
});

test('job detail views do not extend or renew vacancy expiry', () => {
  assert.doesNotMatch(server, /Auto-renew on view/);
  assert.doesNotMatch(server, /updates\.expiresAt\s*=/);
  assert.match(server, /Page views never renew vacancies/);
});

test('expired and closed jobs are excluded from JobPosting JSON-LD and noindexed', () => {
  assert.match(server, /\['expired', 'closed', 'inactive', 'archived', 'deleted'\]/);
  assert.match(server, /const jobSchema = jobIsExpired \? null : generateJobSchema\(job\)/);
  assert.match(server, /noIndex: jobIsExpired/);
});

test('JobPosting dates are sourced from stored data, not fabricated from request time', () => {
  assert.match(server, /const datePostedObj = toSafeDate\(job\.timestamp\) \|\| toSafeDate\(job\.createdAt\)/);
  assert.match(server, /\.\.\.\(validThrough \? \{ 'validThrough': validThrough\.toISOString\(\) \} : \{\}\)/);
  assert.doesNotMatch(server, /validThrough = new Date\(Date\.now\(\) \+ 30/);
});

test('sitemap filters non-linkable jobs and published blog posts', () => {
  assert.match(server, /jobs\.filter\(isJobLinkable\)/);
  assert.match(server, /posts\.filter\(isBlogPublished\)/);
});

test('environment example does not ship the sample admin password', () => {
  assert.doesNotMatch(envExample, /ADMIN_PASSWORD=admin123/);
  assert.match(envExample, /SITE_URL=https:\/\/www\.verifiedbpo\.com/);
});
