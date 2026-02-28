import { vi, describe, it, expect, beforeEach } from 'vitest';
import { MailJxa, RawMessage, RawMailboxInfo } from '../lib/mail-client.js';
import type { MailAccount } from '../lib/types.js';

// ── Fixture builders ───────────────────────────────────────────────────────

function makeAccount(name = 'iCloud'): MailAccount {
  return { name, emailAddresses: [`${name}@example.com`], enabled: true, id: name };
}

function makeMsg(overrides: Partial<RawMessage> = {}): RawMessage {
  return {
    id: '1',
    subject: 'Hello',
    sender: 'alice@example.com',
    recipients: [],
    dateSent: '2024-01-10T10:00:00.000Z',
    dateReceived: '2024-01-10T10:00:00.000Z',
    content: 'Body',
    isRead: false,
    isFlagged: false,
    mailboxName: 'INBOX',
    accountName: 'iCloud',
    ...overrides
  };
}

function makeMb(overrides: Partial<RawMailboxInfo> = {}): RawMailboxInfo {
  return { name: 'INBOX', parent: null, messageCount: 10, unreadCount: 2, ...overrides };
}

// ── getUnreadMails ─────────────────────────────────────────────────────────

describe('getUnreadMails', () => {
  it('returns only messages where isRead is false', async () => {
    const jxa = vi.fn()
      .mockResolvedValueOnce([makeAccount()])       // rawGetAccounts
      .mockResolvedValueOnce([                       // rawGetMessages (INBOX)
        makeMsg({ id: '1', isRead: false }),
        makeMsg({ id: '2', isRead: true }),
        makeMsg({ id: '3', isRead: false }),
      ]);

    const result = await new MailJxa(jxa).getUnreadMails(10);
    expect(result.map(m => m.id)).toEqual(['1', '3']);
  });

  it('filters to the named account when accountName is provided', async () => {
    const jxa = vi.fn()
      .mockResolvedValueOnce([makeAccount('iCloud'), makeAccount('Work')])
      .mockResolvedValueOnce([makeMsg({ accountName: 'iCloud', isRead: false })]);
    // Only one rawGetMessages call — for iCloud only

    const result = await new MailJxa(jxa).getUnreadMails(10, 'iCloud');
    expect(jxa).toHaveBeenCalledTimes(2); // accounts + 1 inbox fetch
    expect(result[0].accountName).toBe('iCloud');
  });

  it('fetches INBOX for every account when no accountName given', async () => {
    const jxa = vi.fn()
      .mockResolvedValueOnce([makeAccount('iCloud'), makeAccount('Work')])
      .mockResolvedValue([]);

    await new MailJxa(jxa).getUnreadMails(10);
    // 1 accounts call + 2 inbox fetches
    expect(jxa).toHaveBeenCalledTimes(3);
  });

  it('respects the limit', async () => {
    const msgs = Array.from({ length: 10 }, (_, i) =>
      makeMsg({ id: String(i), isRead: false })
    );
    const jxa = vi.fn()
      .mockResolvedValueOnce([makeAccount()])
      .mockResolvedValueOnce(msgs);

    const result = await new MailJxa(jxa).getUnreadMails(3);
    expect(result).toHaveLength(3);
  });
});

// ── getMailboxHierarchy ────────────────────────────────────────────────────

describe('getMailboxHierarchy', () => {
  it('builds a flat list into a tree with roots and children', async () => {
    const jxa = vi.fn().mockResolvedValueOnce([
      makeMb({ name: 'INBOX', parent: null }),
      makeMb({ name: 'Archive', parent: null }),
      makeMb({ name: '2023', parent: 'Archive' }),
      makeMb({ name: '2024', parent: 'Archive' }),
    ]);

    const { tree, roots } = await new MailJxa(jxa).getMailboxHierarchy('iCloud');

    expect(roots).toEqual(['Archive', 'INBOX']); // sorted
    expect(tree['Archive'].children).toEqual(['2023', '2024']); // sorted
    expect(tree['2023'].path).toBe('Archive/2023');
    expect(tree['INBOX'].parent).toBeUndefined();
  });

  it('handles a virtual parent (child references a parent not in the list)', async () => {
    const jxa = vi.fn().mockResolvedValueOnce([
      makeMb({ name: 'Receipts', parent: 'Shopping' }),
      // 'Shopping' itself is not in the list
    ]);

    const { tree, roots } = await new MailJxa(jxa).getMailboxHierarchy('iCloud');

    expect(roots).toContain('Shopping');
    expect(tree['Shopping'].messageCount).toBe(0);
    expect(tree['Shopping'].children).toContain('Receipts');
  });

  it('reports the correct total mailbox count', async () => {
    const jxa = vi.fn().mockResolvedValueOnce([
      makeMb({ name: 'INBOX' }),
      makeMb({ name: 'Sent Messages' }),
      makeMb({ name: 'Drafts' }),
    ]);

    const { total } = await new MailJxa(jxa).getMailboxHierarchy('iCloud');
    expect(total).toBe(3);
  });
});

// ── searchMails ────────────────────────────────────────────────────────────

describe('searchMails', () => {
  it('matches messages by subject (case-insensitive)', async () => {
    // searchMails fetches INBOX and Sent Messages — give each their own fixture
    const jxa = vi.fn()
      .mockResolvedValueOnce([makeAccount()])                                         // rawGetAccounts
      .mockResolvedValueOnce([makeMsg({ id: '1', subject: 'Invoice for March' }),     // INBOX
                              makeMsg({ id: '2', subject: 'Hello world' })])
      .mockResolvedValueOnce([]);                                                      // Sent Messages

    const result = await new MailJxa(jxa).searchMails('invoice', 10);
    expect(result.map(m => m.id)).toEqual(['1']);
  });

  it('matches messages by sender', async () => {
    const jxa = vi.fn()
      .mockResolvedValueOnce([makeAccount()])
      .mockResolvedValueOnce([makeMsg({ id: '1', sender: 'boss@company.com' }),
                              makeMsg({ id: '2', sender: 'alice@example.com' })])
      .mockResolvedValueOnce([]);

    const result = await new MailJxa(jxa).searchMails('boss@company', 10);
    expect(result.map(m => m.id)).toEqual(['1']);
  });

  it('returns results sorted newest first', async () => {
    const jxa = vi.fn()
      .mockResolvedValueOnce([makeAccount()])
      .mockResolvedValueOnce([makeMsg({ id: 'old', subject: 'match', dateReceived: '2024-01-01T00:00:00.000Z' })])
      .mockResolvedValueOnce([makeMsg({ id: 'new', subject: 'match', dateReceived: '2024-06-01T00:00:00.000Z' })]);

    const result = await new MailJxa(jxa).searchMails('match', 10);
    expect(result[0].id).toBe('new');
    expect(result[1].id).toBe('old');
  });

  it('respects the limit', async () => {
    const jxa = vi.fn()
      .mockResolvedValueOnce([makeAccount()])
      .mockResolvedValue(
        Array.from({ length: 20 }, (_, i) => makeMsg({ id: String(i), subject: 'match' }))
      );

    const result = await new MailJxa(jxa).searchMails('match', 5);
    expect(result).toHaveLength(5);
  });
});

// ── searchInbox ────────────────────────────────────────────────────────────

describe('searchInbox', () => {
  it('searches only INBOX, not Sent Messages', async () => {
    const jxa = vi.fn()
      .mockResolvedValueOnce([makeAccount()])
      .mockResolvedValueOnce([makeMsg({ id: '1', subject: 'found' })]);
    // Only one message fetch call expected (INBOX only)

    const result = await new MailJxa(jxa).searchInbox('found', 10);
    expect(jxa).toHaveBeenCalledTimes(2); // accounts + 1 INBOX fetch
    expect(result[0].id).toBe('1');
  });
});

// ── searchInMailbox ────────────────────────────────────────────────────────

describe('searchInMailbox', () => {
  it('with accountName: makes a single fetch for that account', async () => {
    const jxa = vi.fn()
      .mockResolvedValueOnce([makeMsg({ id: '1', subject: 'needle' })]);

    const result = await new MailJxa(jxa).searchInMailbox('Receipts', 'needle', 'iCloud');
    expect(jxa).toHaveBeenCalledTimes(1);
    expect(result[0].id).toBe('1');
  });

  it('without accountName: fetches from all accounts', async () => {
    const jxa = vi.fn()
      .mockResolvedValueOnce([makeAccount('iCloud'), makeAccount('Work')])
      .mockResolvedValue([makeMsg({ subject: 'needle' })]);

    await new MailJxa(jxa).searchInMailbox('Receipts', 'needle');
    // 1 accounts + 2 mailbox fetches
    expect(jxa).toHaveBeenCalledTimes(3);
  });

  it('filters by search term within the mailbox', async () => {
    const jxa = vi.fn()
      .mockResolvedValueOnce([
        makeMsg({ id: '1', subject: 'needle in a haystack' }),
        makeMsg({ id: '2', subject: 'nothing here' }),
      ]);

    const result = await new MailJxa(jxa).searchInMailbox('INBOX', 'needle', 'iCloud');
    expect(result.map(m => m.id)).toEqual(['1']);
  });
});

// ── getLatestMails ─────────────────────────────────────────────────────────

describe('getLatestMails', () => {
  it('merges messages from priority mailboxes and sorts newest first', async () => {
    const jxa = vi.fn()
      .mockResolvedValueOnce([makeMsg({ id: 'inbox', dateReceived: '2024-03-01T00:00:00.000Z' })])   // INBOX
      .mockResolvedValueOnce([makeMsg({ id: 'sent', dateReceived: '2024-06-01T00:00:00.000Z' })])    // Sent Messages
      .mockResolvedValue([]);   // Sent, Drafts

    const result = await new MailJxa(jxa).getLatestMails('iCloud', 10);
    expect(result[0].id).toBe('sent');
    expect(result[1].id).toBe('inbox');
  });

  it('respects the limit across merged mailboxes', async () => {
    const inbox = Array.from({ length: 5 }, (_, i) =>
      makeMsg({ id: `inbox-${i}`, dateReceived: `2024-0${i + 1}-01T00:00:00.000Z` })
    );
    const sent = Array.from({ length: 5 }, (_, i) =>
      makeMsg({ id: `sent-${i}`, dateReceived: `2024-0${i + 1}-01T00:00:00.000Z` })
    );
    const jxa = vi.fn()
      .mockResolvedValueOnce(inbox)
      .mockResolvedValueOnce(sent)
      .mockResolvedValue([]);

    const result = await new MailJxa(jxa).getLatestMails('iCloud', 4);
    expect(result).toHaveLength(4);
  });
});