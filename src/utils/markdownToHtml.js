'use strict';

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function inlineMarkdown(value) {
  let text = escapeHtml(value);
  // Inline code is protected from the other formatting replacements.
  const code = [];
  text = text.replace(/`([^`]+)`/g, (_, value) => {
    const token = `@@CODE${code.length}@@`;
    code.push(`<code>${value}</code>`);
    return token;
  });
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g,
    '<a href="$2">$1</a>');
  text = text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__(.+?)__/g, '<strong>$1</strong>')
    .replace(/\*(?!\*)(.+?)\*/g, '<em>$1</em>')
    .replace(/_(?!_)(.+?)_/g, '<em>$1</em>');
  return text.replace(/@@CODE(\d+)@@/g, (_, index) => code[Number(index)] || '');
}

function markdownToHtml(input) {
  const source = String(input || '').replace(/\r\n?/g, '\n').trim();
  if (!source) return '';
  // Existing HTML is retained and passed through the HTML sanitizer separately.
  if (/^<(?:p|h[1-6]|ul|ol|li|blockquote|div|section|figure|table|hr|br|strong|em|a|img)(?:\s|>|\/)/i.test(source)) return source;

  const lines = source.split('\n');
  const output = [];
  let paragraph = [];
  let listType = null;
  let inCode = false;
  let codeLines = [];
  const flushParagraph = () => {
    if (paragraph.length) output.push(`<p>${inlineMarkdown(paragraph.join(' '))}</p>`);
    paragraph = [];
  };
  const closeList = () => {
    if (listType) output.push(`</${listType}>`);
    listType = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^```/.test(line)) {
      flushParagraph(); closeList();
      if (inCode) {
        output.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        codeLines = []; inCode = false;
      } else inCode = true;
      continue;
    }
    if (inCode) { codeLines.push(rawLine); continue; }
    if (!line) { flushParagraph(); closeList(); continue; }

    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      flushParagraph(); closeList();
      const level = Math.min(4, heading[1].length + 1);
      output.push(`<h${level}>${inlineMarkdown(heading[2].replace(/\s+#+$/, ''))}</h${level}>`);
      continue;
    }
    if (/^([-*_])\1\1+$/.test(line)) { flushParagraph(); closeList(); output.push('<hr>'); continue; }
    const unordered = /^[-*+]\s+(.+)$/.exec(line);
    const ordered = /^\d+[.)]\s+(.+)$/.exec(line);
    if (unordered || ordered) {
      flushParagraph();
      const nextType = unordered ? 'ul' : 'ol';
      if (listType !== nextType) { closeList(); output.push(`<${nextType}>`); listType = nextType; }
      output.push(`<li>${inlineMarkdown((unordered || ordered)[1])}</li>`);
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) { flushParagraph(); closeList(); output.push(`<blockquote><p>${inlineMarkdown(quote[1])}</p></blockquote>`); continue; }
    closeList(); paragraph.push(line);
  }
  flushParagraph(); closeList();
  if (inCode) output.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  return output.join('\n');
}

function prepareBlogContent(input) {
  return markdownToHtml(input);
}

module.exports = { markdownToHtml, prepareBlogContent };
