'use strict';

const ALLOWED_TAGS = new Set([
  'p', 'br', 'hr', 'h2', 'h3', 'h4', 'h5', 'strong', 'b', 'em', 'i',
  'u', 's', 'ul', 'ol', 'li', 'blockquote', 'a', 'img', 'figure',
  'figcaption', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'pre',
  'code', 'sup', 'sub'
]);
const VOID_TAGS = new Set(['br', 'hr', 'img']);
const DROP_CONTENT_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'svg', 'math',
  'template', 'noscript', 'form', 'input', 'button', 'textarea',
  'select', 'option', 'video', 'audio', 'source', 'link', 'meta'
]);

function escapeText(value) {
  return String(value)
    .replace(/&(?!(?:#\d+|#x[0-9a-f]+|amp|lt|gt|quot|apos|nbsp|copy|reg|ndash|mdash|hellip|rsquo|lsquo|rdquo|ldquo|bull|euro);)/gi, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
function escapeAttr(value) {
  return escapeText(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function decodeEntities(value) {
  return String(value)
    .replace(/&#(x[0-9a-f]+|\d+);?/gi, (_, n) => {
      const hex = /^x/i.test(n);
      const cp = parseInt(hex ? n.slice(1) : n, hex ? 16 : 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)
        ? String.fromCodePoint(cp) : '\uFFFD';
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}
function safeUrl(raw, image = false) {
  const value = decodeEntities(raw).trim().replace(/[\u0000-\u0020\u007f]+/g, '');
  if (!value || value.includes('\\\\')) return '';
  if (image) {
    if (/^https:\/\//i.test(value)) return value;
    if (/^\/(?:uploads|images)\//i.test(value) && !value.startsWith('//')) return value;
    return '';
  }
  if (/^(https?:|mailto:|tel:)/i.test(value)) return value;
  if (/^(\/|#|\?)/.test(value) && !value.startsWith('//')) return value;
  return '';
}
function readTag(source, start) {
  let quote = null;
  for (let i = start + 1; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return { raw: source.slice(start + 1, i), end: i + 1 };
    }
  }
  return null;
}
function parseAttributes(source) {
  const attrs = [];
  const re = /([^\s=\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(source))) {
    attrs.push([match[1].toLowerCase(), match[2] ?? match[3] ?? match[4] ?? '']);
  }
  return attrs;
}
function sanitizeAttributes(tag, attrs) {
  const output = [];
  const allowed = tag === 'a'
    ? new Set(['href', 'title', 'target'])
    : tag === 'img'
      ? new Set(['src', 'alt', 'title', 'width', 'height', 'loading'])
      : new Set(['class', 'id', 'title', 'colspan', 'rowspan', 'scope']);
  for (const [name, raw] of attrs) {
    if (!allowed.has(name) || name.startsWith('on')) continue;
    let value = decodeEntities(raw).trim();
    if (name === 'href' || name === 'src') {
      value = safeUrl(value, tag === 'img');
      if (!value) continue;
    }
    if (['width', 'height', 'colspan', 'rowspan'].includes(name)) {
      if (!/^\d{1,4}$/.test(value)) continue;
    }
    if (name === 'loading' && !['lazy', 'eager'].includes(value)) continue;
    if (name === 'target' && value !== '_blank' && value !== '_self') continue;
    if (name === 'class' && !/^[a-zA-Z0-9 _-]{1,160}$/.test(value)) continue;
    if (name === 'id' && !/^[a-zA-Z][a-zA-Z0-9_-]{0,80}$/.test(value)) continue;
    output.push(`${name}="${escapeAttr(value)}"`);
  }
  if (tag === 'a' && output.some(x => x.startsWith('target="_blank"'))) {
    output.push('rel="noopener noreferrer"');
  }
  return output.length ? ' ' + output.join(' ') : '';
}
function sanitizeHtml(input) {
  const source = String(input || '');
  let output = '';
  let i = 0;
  const stack = [];
  let dropping = null;
  let dropDepth = 0;

  while (i < source.length) {
    const lt = source.indexOf('<', i);
    if (lt === -1) {
      if (!dropping) output += escapeText(source.slice(i));
      break;
    }
    if (!dropping) output += escapeText(source.slice(i, lt));

    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      i = end === -1 ? source.length : end + 3;
      continue;
    }
    const token = readTag(source, lt);
    if (!token) {
      if (!dropping) output += '&lt;';
      i = lt + 1;
      continue;
    }
    i = token.end;
    const raw = token.raw.trim();
    if (!raw || raw[0] === '!' || raw[0] === '?') continue;
    const closing = raw[0] === '/';
    const body = closing ? raw.slice(1).trim() : raw;
    const nameMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)/.exec(body);
    if (!nameMatch) continue;
    const tag = nameMatch[1].toLowerCase();

    if (dropping) {
      if (tag === dropping) {
        if (closing) dropDepth--;
        else if (!/\/\s*$/.test(body)) dropDepth++;
        if (dropDepth <= 0) dropping = null;
      }
      continue;
    }
    if (DROP_CONTENT_TAGS.has(tag)) {
      if (!closing && !/\/\s*$/.test(body)) {
        dropping = tag;
        dropDepth = 1;
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) continue;

    if (closing) {
      if (VOID_TAGS.has(tag)) continue;
      const index = stack.lastIndexOf(tag);
      if (index !== -1) {
        for (let n = stack.length - 1; n >= index; n--) output += `</${stack.pop()}>`;
      }
      continue;
    }
    const attrSource = body.slice(nameMatch[0].length).replace(/\/\s*$/, '');
    output += `<${tag}${sanitizeAttributes(tag, parseAttributes(attrSource))}>`;
    if (!VOID_TAGS.has(tag) && !/\/\s*$/.test(body)) stack.push(tag);
  }
  while (stack.length) output += `</${stack.pop()}>`;
  return output;
}

module.exports = { sanitizeHtml };
