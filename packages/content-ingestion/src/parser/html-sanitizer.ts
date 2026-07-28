import * as cheerio from 'cheerio';
import type { AnyNode } from 'domhandler';

const ALLOWED_TAGS = new Set([
  'p', 'br', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'code',
  'blockquote', 'a', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
  'dl', 'dt', 'dd', 'span',
]);

const BLOCKED_TAGS = new Set([
  'script', 'iframe', 'object', 'embed', 'form', 'input', 'style',
  'link', 'meta', 'noscript', 'applet',
]);

const BLOCKED_PROTOCOLS = new Set(['javascript:', 'data:', 'vbscript:']);

function hasBlockedProtocol(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  for (const protocol of BLOCKED_PROTOCOLS) {
    if (normalized.startsWith(protocol)) {
      return true;
    }
  }
  return false;
}

export function sanitizeHtml(html: string): string {
  const $ = cheerio.load(html);

  // Remove blocked tags entirely (including their content)
  BLOCKED_TAGS.forEach(tag => $(tag).remove());

  // Remove all event handlers (on* attributes) and style attributes
  $('*').each((_, el) => {
    const elem = $(el);
    const attribs = (el as any).attribs || {};
    Object.keys(attribs).forEach(attr => {
      if (attr.startsWith('on')) elem.removeAttr(attr);
      if (attr === 'style') elem.removeAttr(attr);
    });
  });

  // Check href for blocked protocols
  $('[href]').each((_, el) => {
    const href = $(el).attr('href') || '';
    if (hasBlockedProtocol(href)) {
      $(el).removeAttr('href');
    }
  });

  // Check src for blocked protocols
  $('[src]').each((_, el) => {
    const src = $(el).attr('src') || '';
    if (hasBlockedProtocol(src)) {
      $(el).removeAttr('src');
    }
  });

  // Remove tags not in allowlist (keep their text content)
  // Process from deepest nodes upward to avoid skipping nested elements
  const allElements: AnyNode[] = [];
  $('body *').each((_, el) => {
    allElements.push(el);
  });

  // Reverse to process innermost first
  allElements.reverse().forEach(el => {
    if (el.type === 'tag') {
      const tagName = el.tagName?.toLowerCase();
      if (tagName && !ALLOWED_TAGS.has(tagName) && tagName !== 'body' && tagName !== 'html' && tagName !== 'head') {
        $(el).replaceWith($(el).contents());
      }
    }
  });

  return $('body').html() || '';
}
