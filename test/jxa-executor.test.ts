import { describe, it, expect } from 'vitest';
import { escapeJXAString } from '../lib/jxa-executor.js';

describe('escapeJXAString', () => {
  it('passes through strings with no special characters', () => {
    expect(escapeJXAString('hello world')).toBe('hello world');
  });

  it('escapes double quotes', () => {
    expect(escapeJXAString('say "hello"')).toBe('say \\"hello\\"');
  });

  it('escapes backticks', () => {
    expect(escapeJXAString('hello `world`')).toBe('hello \\`world\\`');
  });

  it('escapes both in the same string', () => {
    expect(escapeJXAString('`"both"`')).toBe('\\`\\"both\\"\\`');
  });
});