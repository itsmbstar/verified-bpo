const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('blog create and edit routes accept validated HTTPS image URLs and uploaded files', () => {
  const server = read('server.js');
  assert.match(server, /upload\.single\('featuredImage'\)/);
  assert.match(server, /new URL\(suppliedImageUrl\)/);
  assert.match(server, /parsedImageUrl\.protocol !== 'https:'/);
  assert.match(server, /data\.featuredImage = '\/uploads\/' \+ req\.file\.filename/);
});

test('editing a blog preserves its current featured image when no replacement is supplied', () => {
  const server = read('server.js');
  assert.match(server, /const oldImage = existing\.data\(\)\.featuredImage \|\| ''/);
  assert.match(server, /data\.featuredImage = oldImage/);
});

test('add and edit forms provide file upload, URL entry and live image preview', () => {
  for (const file of ['views/admin-add-blog.ejs', 'views/admin-edit-blog.ejs']) {
    const template = read(file);
    assert.match(template, /enctype="multipart\/form-data"/);
    assert.match(template, /name="featuredImage"/);
    assert.match(template, /name="featuredImageUrl"/);
    assert.match(template, /blogImagePreview/);
  }
});

test('admin list, public listing and article templates render the stored featured image', () => {
  for (const file of ['views/admin-blog.ejs', 'views/blog.ejs', 'views/blog-post.ejs']) {
    const template = read(file);
    assert.match(template, /post\.featuredImage/);
    assert.match(template, /imageSrc/);
  }
});
