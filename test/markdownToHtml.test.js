'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { markdownToHtml } = require('../src/utils/markdownToHtml');
const { sanitizeHtml } = require('../src/utils/htmlSanitizer');

test('converts Markdown headings, emphasis and lists into HTML', () => {
  const html = markdownToHtml('# Title\n\nA **bold** point and *italic* note.\n\n- One\n- Two');
  assert.match(html, /<h2>Title<\/h2>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<ul>[\s\S]*<li>One<\/li>[\s\S]*<li>Two<\/li>[\s\S]*<\/ul>/);
});

test('escapes raw HTML in Markdown and sanitizer removes unsafe content', () => {
  const html = sanitizeHtml(markdownToHtml('## Safe\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1))'));
  assert.match(html, /<h3>Safe<\/h3>/);
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /href="javascript:/i);
});

test('preserves existing HTML input without Markdown conversion', () => {
  const html = markdownToHtml('<h2>Already HTML</h2><p>Body</p>');
  assert.equal(html, '<h2>Already HTML</h2><p>Body</p>');
});
