const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const blog = fs.readFileSync(path.join(root, 'views', 'blog-post.ejs'), 'utf8');
const job = fs.readFileSync(path.join(root, 'views', 'job-detail.ejs'), 'utf8');
const analytics = fs.readFileSync(path.join(root, 'views', 'admin-analytics.ejs'), 'utf8');

test('blog vacancy cards carry article attribution into the job detail URL', () => {
  assert.match(blog, /\?vb_blog=<%= encodeURIComponent\(post\.id\) %>/);
  assert.match(blog, /action: 'job_card'/);
  assert.match(blog, /postId: '<%= post\.id %>'/);
});

test('job detail contact clicks retain the originating blog ID without collecting contact details', () => {
  assert.match(job, /metadata: \{ blogPostId: \(new URLSearchParams\(window\.location\.search\)\)\.get\('vb_blog'\)/);
  assert.doesNotMatch(job, /metadata:\s*\{[^}]*hrNumber/i);
});

test('server aggregates blog views, job card clicks, job visits and HR actions', () => {
  assert.match(server, /async function getBlogMetricsFromEvents/);
  for (const field of ['jobClicks', 'jobViews', 'call', 'whatsapp', 'email', 'apply', 'totalHrClicks']) {
    assert.match(server, new RegExp(field));
  }
});

test('analytics metadata is allowlisted and excludes arbitrary payload fields', () => {
  assert.match(server, /function sanitizeAnalyticsMetadata/);
  assert.match(server, /\['blogPostId', 'placement', 'platform'\]/);
  assert.match(server, /metadata: sanitizeAnalyticsMetadata\(metadata\)/);
});

test('admin blog analytics displays conversion metrics and provides CSV export', () => {
  assert.match(analytics, /Job Card Clicks/);
  assert.match(analytics, /Job Detail Visits from Blogs/);
  assert.match(analytics, /HR Contact Clicks/);
  assert.match(analytics, /admin\/analytics\/blog\.csv/);
  assert.match(server, /app\.get\('\/admin\/analytics\/blog\.csv', requireAdmin/);
});

test('analytics endpoint restricts event types and click actions', () => {
  assert.match(server, /const allowedTypes = \['job_view', 'job_click', 'walkin_view', 'walkin_click', 'blog_view', 'blog_click', 'search'\]/);
  assert.match(server, /if \(action && \(!allowedActions\[type\] \|\| !allowedActions\[type\]\.includes\(action\)\)\)/);
});
