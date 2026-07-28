import { describe, it, expect } from 'vitest';
import { sanitizeHtml } from '../../src/parser/html-sanitizer.js';

describe('HTML Sanitizer', () => {
  it('removes script tags', () => {
    const result = sanitizeHtml('<p>Hello</p><script>alert("xss")</script>');
    expect(result).not.toContain('script');
    expect(result).not.toContain('alert');
    expect(result).toContain('Hello');
  });

  it('removes iframe tags', () => {
    const result = sanitizeHtml('<p>Text</p><iframe src="https://evil.com"></iframe>');
    expect(result).not.toContain('iframe');
    expect(result).toContain('Text');
  });

  it('removes object/embed/form/input tags', () => {
    const input = '<object><embed src="x"></embed></object><form><input type="text"></form>';
    const result = sanitizeHtml(input);
    expect(result).not.toContain('object');
    expect(result).not.toContain('embed');
    expect(result).not.toContain('form');
    expect(result).not.toContain('input');
  });

  it('removes style tags', () => {
    const result = sanitizeHtml('<style>body { color: red }</style><p>text</p>');
    expect(result).not.toContain('style');
    expect(result).not.toContain('color: red');
    expect(result).toContain('text');
  });

  it('removes on* event handlers', () => {
    const result = sanitizeHtml('<p onclick="alert(1)" onmouseover="hack()">text</p>');
    expect(result).not.toContain('onclick');
    expect(result).not.toContain('onmouseover');
    expect(result).toContain('text');
  });

  it('removes javascript: URI in href', () => {
    const result = sanitizeHtml('<a href="javascript:alert(1)">link</a>');
    expect(result).not.toContain('javascript:');
    expect(result).toContain('link');
  });

  it('removes data: URI in src', () => {
    const result = sanitizeHtml('<img src="data:text/html,<script>alert(1)</script>">');
    expect(result).not.toContain('data:');
  });

  it('removes vbscript: URI', () => {
    const result = sanitizeHtml('<a href="vbscript:MsgBox">click</a>');
    expect(result).not.toContain('vbscript:');
    expect(result).toContain('click');
  });

  it('preserves allowed tags (p, ul, li, a)', () => {
    const input = '<p>Hello</p><ul><li>item</li></ul><a href="https://safe.com">link</a>';
    const result = sanitizeHtml(input);
    expect(result).toContain('<p>');
    expect(result).toContain('<ul>');
    expect(result).toContain('<li>');
    expect(result).toContain('<a');
  });

  it('preserves text content of removed non-allowed tags', () => {
    const result = sanitizeHtml('<div>keep this text</div>');
    expect(result).toContain('keep this text');
  });

  it('handles nested malicious content', () => {
    const input = '<p><script>alert(1)</script>safe</p>';
    const result = sanitizeHtml(input);
    expect(result).toContain('safe');
    expect(result).not.toContain('alert');
  });

  it('handles empty input', () => {
    expect(sanitizeHtml('')).toBe('');
  });

  it('handles img onerror XSS', () => {
    const result = sanitizeHtml('<img src=x onerror=alert(1)>');
    expect(result).not.toContain('onerror');
  });

  it('handles SVG onload XSS', () => {
    const result = sanitizeHtml('<svg onload=alert(1)>content</svg>');
    expect(result).not.toContain('onload');
  });

  it('preserves strong and em tags', () => {
    const input = '<strong>bold</strong> and <em>italic</em>';
    const result = sanitizeHtml(input);
    expect(result).toContain('<strong>');
    expect(result).toContain('<em>');
  });
});
