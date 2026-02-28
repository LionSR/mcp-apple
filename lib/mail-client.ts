/**
 * MailJxa: the single class for Apple Mail integration.
 *
 * Architecture: private raw* methods are thin JXA wrappers that return plain
 * data objects. All filtering, sorting and aggregation lives in the public
 * TypeScript methods so it can be unit-tested without Apple Mail running.
 */

import { runJXA as defaultRunJXA, escapeJXAString, JXAExecutorOptions } from './jxa-executor.js';
import {
  MailAccount, EmailMessage, MailboxInfo, MailboxHierarchy,
  SendMailOptions, MoveEmailResult
} from './types.js';

export type RunJXA = <T>(code: string, options?: JXAExecutorOptions) => Promise<T>;

// Raw types returned by the JXA layer — not part of the public API
export interface RawMessage {
  id: string;
  subject: string;
  sender: string;
  recipients: string[];
  dateSent: string;
  dateReceived: string;
  content: string;
  isRead: boolean;
  isFlagged: boolean;
  mailboxName: string;
  accountName: string;
}

export interface RawMailboxInfo {
  name: string;
  parent: string | null;
  messageCount: number;
  unreadCount: number;
}

const MESSAGES_PER_FETCH = 200;
const PRIORITY_MAILBOXES = ['INBOX', 'Sent Messages', 'Sent', 'Drafts'];

export class MailJxa {
  constructor(private readonly jxa: RunJXA = defaultRunJXA) {}

  // ── Private JXA fetchers ──────────────────────────────────────────────────
  // Each method runs one osascript call and returns raw data.
  // No filtering, sorting or business logic here.

  private rawGetAccounts(): Promise<MailAccount[]> {
    return this.jxa<MailAccount[]>(`
      var Mail = Application('Mail');
      var result = [];
      var accounts = Mail.accounts();
      for (var i = 0; i < accounts.length; i++) {
        try {
          var acc = accounts[i];
          var addrs = [];
          try {
            var emailAddresses = acc.emailAddresses();
            for (var j = 0; j < emailAddresses.length; j++) addrs.push(emailAddresses[j].toString());
          } catch(e) {}
          result.push({ name: acc.name(), emailAddresses: addrs, enabled: acc.enabled(), id: acc.id() });
        } catch(e) {}
      }
      return result;
    `);
  }

  private rawGetMailboxes(accountName: string): Promise<RawMailboxInfo[]> {
    const esc = escapeJXAString(accountName);
    return this.jxa<RawMailboxInfo[]>(`
      var Mail = Application('Mail');
      var accs = Mail.accounts();
      var target = null;
      for (var i = 0; i < accs.length; i++) {
        if (accs[i].name() === "${esc}") { target = accs[i]; break; }
      }
      if (!target) return [];
      var mailboxes = target.mailboxes();
      var result = [];
      for (var i = 0; i < mailboxes.length; i++) {
        var mb = mailboxes[i];
        var msgCount = 0, unread = 0;
        try {
          var msgs = mb.messages();
          msgCount = msgs.length;
          var check = Math.min(100, msgCount);
          for (var j = 0; j < check; j++) { if (!msgs[j].readStatus()) unread++; }
          if (msgCount > 100 && unread > 0) unread = Math.round(unread * msgCount / 100);
        } catch(e) {}
        var parent = null;
        try {
          var c = mb.container();
          if (c && c.class() === 'mailbox') parent = c.name();
        } catch(e) {}
        result.push({ name: mb.name(), parent: parent, messageCount: msgCount, unreadCount: unread });
      }
      return result;
    `, { timeout: 60000 });
  }

  /**
   * Fetch the most recent `limit` messages from one mailbox, newest first.
   * Returns [] if the account or mailbox cannot be found.
   */
  private rawGetMessages(accountName: string, mailboxName: string, limit: number): Promise<RawMessage[]> {
    const escAcc = escapeJXAString(accountName);
    const escMb = escapeJXAString(mailboxName);
    return this.jxa<RawMessage[]>(`
      var Mail = Application('Mail');
      var accs = Mail.accounts();
      var acc = null;
      for (var i = 0; i < accs.length; i++) {
        if (accs[i].name() === "${escAcc}") { acc = accs[i]; break; }
      }
      if (!acc) return [];
      var mailboxes = acc.mailboxes();
      var mb = null;
      for (var i = 0; i < mailboxes.length; i++) {
        if (mailboxes[i].name().toUpperCase() === "${escMb}".toUpperCase()) { mb = mailboxes[i]; break; }
      }
      if (!mb) return [];
      var messages = mb.messages();
      var total = messages.length;
      if (total === 0) return [];
      var newestFirst = total > 1 &&
        messages[0].dateReceived().getTime() > messages[total - 1].dateReceived().getTime();
      var toFetch = Math.min(${limit}, total);
      var result = [];
      for (var i = 0; i < toFetch; i++) {
        var idx = newestFirst ? i : total - 1 - i;
        var msg = messages[idx];
        try {
          var recipients = [];
          try {
            var rcpts = msg.toRecipients();
            for (var k = 0; k < rcpts.length; k++) recipients.push(rcpts[k].address());
          } catch(e) {}
          result.push({
            id: msg.id(),
            subject: msg.subject() || '[No Subject]',
            sender: (msg.sender() || '[Unknown]').toString(),
            recipients: recipients,
            dateSent: msg.dateSent().toISOString(),
            dateReceived: msg.dateReceived().toISOString(),
            content: (msg.content() || '').substring(0, 500),
            isRead: msg.readStatus(),
            isFlagged: msg.flaggedStatus(),
            mailboxName: mb.name(),
            accountName: "${escAcc}"
          });
        } catch(e) {}
      }
      return result;
    `);
  }

  // ── Public API ────────────────────────────────────────────────────────────
  // Pure TypeScript logic built on the raw JXA fetchers above.

  async getAccounts(): Promise<MailAccount[]> {
    return this.rawGetAccounts();
  }

  async getMailboxHierarchy(accountName: string): Promise<MailboxHierarchy> {
    const rawMailboxes = await this.rawGetMailboxes(accountName);
    const tree: Record<string, MailboxInfo> = {};
    const childrenMap: Record<string, string[]> = {};
    const roots: string[] = [];

    for (const mb of rawMailboxes) {
      tree[mb.name] = {
        name: mb.name,
        messageCount: mb.messageCount,
        unreadCount: mb.unreadCount,
        path: mb.parent ? `${mb.parent}/${mb.name}` : mb.name,
        parent: mb.parent ?? undefined,
        children: [],
        accountName
      };
      if (mb.parent) {
        (childrenMap[mb.parent] ??= []).push(mb.name);
      } else {
        roots.push(mb.name);
      }
    }

    for (const [parent, children] of Object.entries(childrenMap)) {
      if (tree[parent]) {
        tree[parent].children = children.sort();
      } else {
        // Virtual parent (referenced by a child but not itself in the list)
        tree[parent] = {
          name: parent, messageCount: 0, unreadCount: 0,
          path: parent, parent: undefined, children: children.sort(), accountName
        };
        roots.push(parent);
      }
    }

    roots.sort();
    return { tree, roots, total: rawMailboxes.length };
  }

  async getUnreadMails(limit: number, accountName?: string): Promise<EmailMessage[]> {
    const accounts = await this.rawGetAccounts();
    const targets = accountName ? accounts.filter(a => a.name === accountName) : accounts;

    const batches = await Promise.all(
      targets.map(a => this.rawGetMessages(a.name, 'INBOX', MESSAGES_PER_FETCH).catch(() => [] as RawMessage[]))
    );

    return batches.flat()
      .filter(msg => !msg.isRead)
      .slice(0, limit)
      .map(toEmailMessage);
  }

  async getLatestMails(accountName: string, limit: number): Promise<EmailMessage[]> {
    const batches = await Promise.all(
      PRIORITY_MAILBOXES.map(mb =>
        this.rawGetMessages(accountName, mb, 50).catch(() => [] as RawMessage[])
      )
    );

    return batches.flat()
      .sort(byNewestFirst)
      .slice(0, limit)
      .map(toEmailMessage);
  }

  async searchMails(searchTerm: string, limit: number): Promise<EmailMessage[]> {
    const accounts = await this.rawGetAccounts();
    const lower = searchTerm.toLowerCase();

    const batches = await Promise.all(
      accounts.flatMap(a =>
        ['INBOX', 'Sent Messages'].map(mb =>
          this.rawGetMessages(a.name, mb, MESSAGES_PER_FETCH).catch(() => [] as RawMessage[])
        )
      )
    );

    return batches.flat()
      .filter(msg => matchesSearch(msg, lower))
      .sort(byNewestFirst)
      .slice(0, limit)
      .map(toEmailMessage);
  }

  async searchInbox(searchTerm: string, limit: number): Promise<EmailMessage[]> {
    const accounts = await this.rawGetAccounts();
    const lower = searchTerm.toLowerCase();

    const batches = await Promise.all(
      accounts.map(a =>
        this.rawGetMessages(a.name, 'INBOX', MESSAGES_PER_FETCH).catch(() => [] as RawMessage[])
      )
    );

    return batches.flat()
      .filter(msg => matchesSearch(msg, lower))
      .sort(byNewestFirst)
      .slice(0, limit)
      .map(toEmailMessage);
  }

  async searchInMailbox(
    mailboxName: string,
    searchTerm: string,
    accountName?: string,
    limit = 20
  ): Promise<EmailMessage[]> {
    const lower = searchTerm.toLowerCase();
    let messages: RawMessage[];

    if (accountName) {
      messages = await this.rawGetMessages(accountName, mailboxName, MESSAGES_PER_FETCH);
    } else {
      const accounts = await this.rawGetAccounts();
      const batches = await Promise.all(
        accounts.map(a =>
          this.rawGetMessages(a.name, mailboxName, MESSAGES_PER_FETCH).catch(() => [] as RawMessage[])
        )
      );
      messages = batches.flat();
    }

    return messages
      .filter(msg => matchesSearch(msg, lower))
      .sort(byNewestFirst)
      .slice(0, limit)
      .map(toEmailMessage);
  }

  // ── Mail operations ───────────────────────────────────────────────────────
  // JXA is irreducible for these: they are Apple Mail API calls.

  sendMail(options: SendMailOptions): Promise<string> {
    const { to, subject, body, accountName, cc, bcc } = options;
    const escTo = escapeJXAString(to);
    const escSubject = escapeJXAString(subject);
    const escBody = body.replace(/`/g, '\\`');
    const escAccount = accountName ? escapeJXAString(accountName) : '';
    const escCc = cc ? escapeJXAString(cc) : '';
    const escBcc = bcc ? escapeJXAString(bcc) : '';

    return this.jxa<string>(`
      const Mail = Application('Mail');
      Mail.activate();
      let senderEmail = null;
      if ("${escAccount}") {
        const accounts = Mail.accounts();
        for (let i = 0; i < accounts.length; i++) {
          if (accounts[i].name() === "${escAccount}") {
            const addrs = accounts[i].emailAddresses();
            if (addrs.length > 0) senderEmail = addrs[0].toString();
            break;
          }
        }
        if (!senderEmail) throw new Error("Account not found or has no email addresses");
      }
      const msg = Mail.OutgoingMessage({ subject: "${escSubject}", content: \`${escBody}\`, visible: true });
      Mail.outgoingMessages.push(msg);
      msg.toRecipients.push(Mail.Recipient({ address: "${escTo}" }));
      ${cc ? `msg.ccRecipients.push(Mail.Recipient({ address: "${escCc}" }));` : ''}
      ${bcc ? `msg.bccRecipients.push(Mail.Recipient({ address: "${escBcc}" }));` : ''}
      if (senderEmail) msg.sender = senderEmail;
      msg.send();
      return "Email sent successfully to ${escTo}";
    `);
  }

  markAsRead(messageIds: string[]): Promise<number> {
    return this.jxa<number>(`
      const Mail = Application('Mail');
      let count = 0;
      const ids = ${JSON.stringify(messageIds)};
      const mailboxes = Mail.mailboxes();
      for (let i = 0; i < mailboxes.length; i++) {
        try {
          const msgs = mailboxes[i].messages();
          for (let j = 0; j < msgs.length; j++) {
            const idx = ids.indexOf(msgs[j].id());
            if (idx !== -1) {
              msgs[j].readStatus = true;
              ids.splice(idx, 1);
              count++;
              if (ids.length === 0) return count;
            }
          }
        } catch(e) {}
      }
      return count;
    `);
  }

  deleteEmails(messageIds: string[]): Promise<number> {
    return this.jxa<number>(`
      const Mail = Application('Mail');
      let count = 0;
      const ids = ${JSON.stringify(messageIds)};
      const mailboxes = Mail.mailboxes();
      for (let i = 0; i < mailboxes.length; i++) {
        try {
          const msgs = mailboxes[i].messages();
          for (let j = msgs.length - 1; j >= 0; j--) {
            const idx = ids.indexOf(msgs[j].id());
            if (idx !== -1) {
              msgs[j].delete();
              ids.splice(idx, 1);
              count++;
              if (ids.length === 0) return count;
            }
          }
        } catch(e) {}
      }
      return count;
    `);
  }

  moveEmails(messageIds: string[], targetMailbox: string, targetAccount?: string): Promise<MoveEmailResult> {
    const escMailbox = escapeJXAString(targetMailbox);
    const escAccount = targetAccount ? escapeJXAString(targetAccount) : null;

    return this.jxa<MoveEmailResult>(`
      const Mail = Application('Mail');
      let movedCount = 0;
      const errors = [];
      const ids = ${JSON.stringify(messageIds)};
      const destName = "${escMailbox}";
      const destAccount = ${escAccount ? `"${escAccount}"` : 'null'};
      let targetMbox = null;
      if (destAccount) {
        const accs = Mail.accounts();
        for (let i = 0; i < accs.length; i++) {
          if (accs[i].name() === destAccount) {
            const mbs = accs[i].mailboxes();
            for (let j = 0; j < mbs.length; j++) {
              if (mbs[j].name() === destName) { targetMbox = mbs[j]; break; }
            }
            break;
          }
        }
      } else {
        const mbs = Mail.mailboxes();
        for (let i = 0; i < mbs.length; i++) {
          if (mbs[i].name() === destName) { targetMbox = mbs[i]; break; }
        }
      }
      if (!targetMbox) {
        return { moved: 0, errors: ["Target mailbox '" + destName + "' not found" +
          (destAccount ? " in account '" + destAccount + "'" : "")] };
      }
      const allMbs = Mail.mailboxes();
      for (let i = 0; i < allMbs.length; i++) {
        try {
          const msgs = allMbs[i].messages();
          for (let j = msgs.length - 1; j >= 0; j--) {
            const idx = ids.indexOf(msgs[j].id());
            if (idx !== -1) {
              try {
                Mail.move(msgs[j], { to: targetMbox });
                ids.splice(idx, 1);
                movedCount++;
                if (ids.length === 0) return { moved: movedCount, errors: errors };
              } catch(e) {
                errors.push("Failed to move message " + msgs[j].id() + ": " + e.toString());
              }
            }
          }
        } catch(e) {}
      }
      if (ids.length > 0) errors.push("Could not find messages: " + ids.join(", "));
      return { moved: movedCount, errors: errors };
    `);
  }
}

// ── Module-level pure helper functions ────────────────────────────────────

function toEmailMessage(raw: RawMessage): EmailMessage {
  return {
    id: raw.id,
    subject: raw.subject,
    sender: raw.sender,
    recipients: raw.recipients,
    dateSent: raw.dateSent,
    dateReceived: raw.dateReceived,
    content: raw.content,
    isRead: raw.isRead,
    isFlagged: raw.isFlagged,
    mailbox: raw.mailboxName,
    accountName: raw.accountName
  };
}

function byNewestFirst(a: RawMessage, b: RawMessage): number {
  return new Date(b.dateReceived).getTime() - new Date(a.dateReceived).getTime();
}

function matchesSearch(msg: RawMessage, lowerTerm: string): boolean {
  return msg.subject.toLowerCase().includes(lowerTerm) ||
    msg.sender.toLowerCase().includes(lowerTerm);
}