const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const template = fs.readFileSync(path.join(root, 'views', 'blog-post.ejs'), 'utf8');

test('blog detail only renders editorially selected, linkable related vacancies', () => {
  assert.match(server, /normaliseIdList\(post\.relatedJobIds, 12\)/);
  assert.match(server, /\.filter\(isJobLinkable\)/);
  assert.match(template, /relatedJobs\.forEach\(function\(job\)/);
});

test('blog vacancy cards link to the job detail page for HR contact', () => {
  assert.match(template, /href="\/job\/<%= encodeURIComponent\(job\.id\) %>\?vb_blog=<%= encodeURIComponent\(post\.id\) %>"/);
  assert.match(template, /View job &amp; contact HR/);
  assert.match(template, /No candidate login is required/);
});

test('blog conversion cards do not expose raw HR phone or WhatsApp fields', () => {
  const start = template.indexOf('class="blog-job-cards"');
  const end = template.indexOf('class="blog-job-disclaimer"', start);
  assert.ok(start >= 0 && end > start, 'conversion card block exists');
  const cards = template.slice(start, end);
  assert.doesNotMatch(cards, /job\.(hrNumber|whatsappNumber|hrWhatsapp|contactNumber)/i);
});

test('blog-to-job conversion section includes vacancy-status qualification', () => {
  assert.match(template, /Vacancy status and eligibility can change/);
  assert.match(template, /Browse all jobs/);
});
