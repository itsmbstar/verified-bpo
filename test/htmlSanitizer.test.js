'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeHtml } = require('../src/utils/htmlSanitizer');

test('preserves safe editorial markup', () => {
  assert.equal(
    sanitizeHtml('<h2>Guide</h2><p>Hello <strong>world</strong></p>'),
    '<h2>Guide</h2><p>Hello <strong>world</strong></p>'
  );
});

test('removes script and embedded active content', () => {
  assert.equal(
    sanitizeHtml('<script>alert(1)</script><iframe src="https://evil.test">bad</iframe><p>Safe</p>'),
    '<p>Safe</p>'
  );
});

test('removes event handlers and unsafe URL schemes', () => {
  assert.equal(
    sanitizeHtml('<a href="javascript:alert(1)" onclick="alert(2)">link</a>'),
    '<a>link</a>'
  );
  assert.equal(
    sanitizeHtml('<a href="java&#x09;script:alert(1)">link</a>'),
    '<a>link</a>'
  );
  assert.equal(
    sanitizeHtml('<img src=x onerror=alert(1) alt="photo">'),
    '<img alt="photo">'
  );
});

test('keeps safe links and adds safe target rel attributes', () => {
  assert.equal(
    sanitizeHtml('<a href="https://example.com" target="_blank">visit</a>'),
    '<a href="https://example.com" target="_blank" rel="noopener noreferrer">visit</a>'
  );
});

test('keeps only approved image paths and attributes', () => {
  assert.equal(
    sanitizeHtml('<img src="/uploads/hero.webp" width="800" height="400" alt="hero" style="x">'),
    '<img src="/uploads/hero.webp" width="800" height="400" alt="hero">'
  );
});

test('strips style attributes and unsupported tags without discarding safe text', () => {
  assert.equal(
    sanitizeHtml('<p title="note" style="color:red">safe <custom>text</custom></p>'),
    '<p title="note">safe text</p>'
  );
});

test('preserves safe character entities without turning encoded tags into markup', () => {
  assert.equal(
    sanitizeHtml('<p>Tom &amp; Jerry &nbsp; &lt;script&gt;</p>'),
    '<p>Tom &amp; Jerry &nbsp; &lt;script&gt;</p>'
  );
});
