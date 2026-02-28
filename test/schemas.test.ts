import { describe, it, expect } from 'vitest';
import {
  GetUnreadSchema,
  GetMailboxesSchema,
  GetLatestSchema,
  SearchMailsSchema,
  SearchInMailboxSchema,
  SendMailSchema,
} from '../lib/schemas.js';

describe('GetUnreadSchema', () => {
  it('allows limit to be omitted (handler supplies default)', () => {
    // Zod's .default().optional() chaining means the default is not applied at
    // parse time when the key is absent — the handler uses `limit = 20` in
    // destructuring instead.
    const result = GetUnreadSchema.parse({});
    expect(result.limit).toBeUndefined();
  });

  it('accepts optional accountName', () => {
    // Before adding accountName to the schema, Zod would silently strip this
    // and result.accountName would be undefined.
    const result = GetUnreadSchema.parse({ accountName: 'iCloud' });
    expect(result.accountName).toBe('iCloud');
  });

  it('accepts limit and accountName together', () => {
    const result = GetUnreadSchema.parse({ limit: 5, accountName: 'iCloud' });
    expect(result.limit).toBe(5);
    expect(result.accountName).toBe('iCloud');
  });

  it('rejects limit above 100', () => {
    expect(() => GetUnreadSchema.parse({ limit: 101 })).toThrow();
  });

  it('rejects non-integer limit', () => {
    expect(() => GetUnreadSchema.parse({ limit: 5.5 })).toThrow();
  });
});

describe('GetMailboxesSchema', () => {
  it('requires accountName', () => {
    expect(() => GetMailboxesSchema.parse({})).toThrow();
  });

  it('rejects empty accountName', () => {
    expect(() => GetMailboxesSchema.parse({ accountName: '' })).toThrow();
  });

  it('accepts valid accountName', () => {
    const result = GetMailboxesSchema.parse({ accountName: 'iCloud' });
    expect(result.accountName).toBe('iCloud');
  });
});

describe('GetLatestSchema', () => {
  it('requires accountName', () => {
    expect(() => GetLatestSchema.parse({})).toThrow();
  });

  it('allows limit to be omitted (handler supplies default)', () => {
    const result = GetLatestSchema.parse({ accountName: 'iCloud' });
    expect(result.limit).toBeUndefined();
  });
});

describe('SearchMailsSchema', () => {
  it('requires a non-empty searchTerm', () => {
    expect(() => SearchMailsSchema.parse({ searchTerm: '' })).toThrow();
    expect(() => SearchMailsSchema.parse({})).toThrow();
  });

  it('allows limit to be omitted (handler supplies default)', () => {
    const result = SearchMailsSchema.parse({ searchTerm: 'hello' });
    expect(result.limit).toBeUndefined();
  });
});

describe('SearchInMailboxSchema', () => {
  it('requires both mailboxName and searchTerm', () => {
    expect(() => SearchInMailboxSchema.parse({ mailboxName: 'INBOX' })).toThrow();
    expect(() => SearchInMailboxSchema.parse({ searchTerm: 'hello' })).toThrow();
  });

  it('accepts optional accountName', () => {
    const withAccount = SearchInMailboxSchema.parse({
      mailboxName: 'INBOX',
      searchTerm: 'hello',
      accountName: 'iCloud',
    });
    expect(withAccount.accountName).toBe('iCloud');

    const withoutAccount = SearchInMailboxSchema.parse({
      mailboxName: 'INBOX',
      searchTerm: 'hello',
    });
    expect(withoutAccount.accountName).toBeUndefined();
  });
});

describe('SendMailSchema', () => {
  it('rejects invalid to address', () => {
    expect(() =>
      SendMailSchema.parse({ to: 'not-an-email', subject: 'Hi', body: 'Hello' })
    ).toThrow();
  });

  it('requires subject and body', () => {
    expect(() =>
      SendMailSchema.parse({ to: 'a@b.com', subject: '', body: 'Hello' })
    ).toThrow();
  });

  it('accepts valid mail with optional fields', () => {
    const result = SendMailSchema.parse({
      to: 'a@b.com',
      subject: 'Hi',
      body: 'Hello',
      cc: 'c@d.com',
    });
    expect(result.to).toBe('a@b.com');
    expect(result.cc).toBe('c@d.com');
    expect(result.bcc).toBeUndefined();
  });
});