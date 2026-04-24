/**
 * Mail Operations module - handle email operations (send, mark, delete, move)
 */

import { runJXA, escapeJXAString, JXA_RESOLVE_MAILBOX_PATH } from './jxa-executor.js';
import { config } from './config.js';
import { SendMailOptions, MoveEmailResult } from './types.js';

/**
 * Send email using JXA
 */
export async function sendMail(options: SendMailOptions): Promise<string> {
  const { to, subject, body, accountName, cc, bcc } = options;
  const escapedSubject = escapeJXAString(subject);
  const escapedBody = body.replace(/`/g, '\\`');
  const escapedTo = escapeJXAString(to);
  const escapedAccount = accountName ? escapeJXAString(accountName) : '';
  const escapedCc = cc ? escapeJXAString(cc) : '';
  const escapedBcc = bcc ? escapeJXAString(bcc) : '';

  return runJXA<string>(`
    const Mail = Application('Mail');
    Mail.activate();

    // Find sender email if account specified
    let senderEmail = null;

    if ("${escapedAccount}") {
      const accounts = Mail.accounts();

      for (let i = 0; i < accounts.length; i++) {
        if (accounts[i].name() === "${escapedAccount}") {
          const addresses = accounts[i].emailAddresses();
          if (addresses.length > 0) {
            senderEmail = addresses[0].toString();
          }
          break;
        }
      }

      if (!senderEmail) {
        throw new Error("Account not found or has no email addresses");
      }
    }

    // Create outgoing message
    const msg = Mail.OutgoingMessage({
      subject: "${escapedSubject}",
      content: \`${escapedBody}\`,
      visible: true
    });

    Mail.outgoingMessages.push(msg);

    // Add recipients
    msg.toRecipients.push(
      Mail.Recipient({ address: "${escapedTo}" })
    );

    ${cc ? `msg.ccRecipients.push(
      Mail.Recipient({ address: "${escapedCc}" })
    );` : ''}

    ${bcc ? `msg.bccRecipients.push(
      Mail.Recipient({ address: "${escapedBcc}" })
    );` : ''}

    // Set sender if specified
    if (senderEmail) {
      msg.sender = senderEmail;
    }

    // Send the message
    msg.send();

    return "Email sent successfully to ${escapedTo}";
  `);
}

/**
 * Mark emails as read
 */
export async function markAsRead(messageIds: string[]): Promise<number> {
  return runJXA<number>(`
    const Mail = Application('Mail');
    let markedCount = 0;
    const targetIds = ${JSON.stringify(messageIds)};

    const allMailboxes = Mail.mailboxes();

    for (let i = 0; i < allMailboxes.length; i++) {
      const mailbox = allMailboxes[i];

      try {
        const messages = mailbox.messages();

        for (let j = 0; j < messages.length; j++) {
          const msg = messages[j];

          if (targetIds.includes(msg.id())) {
            msg.readStatus = true;
            markedCount++;

            // Remove from list once found
            const idx = targetIds.indexOf(msg.id());
            targetIds.splice(idx, 1);

            if (targetIds.length === 0) {
              return markedCount;
            }
          }
        }
      } catch (e) {}
    }

    return markedCount;
  `);
}

/**
 * Delete emails
 */
export async function deleteEmails(messageIds: string[]): Promise<number> {
  return runJXA<number>(`
    const Mail = Application('Mail');
    let deletedCount = 0;
    const targetIds = ${JSON.stringify(messageIds)};

    const allMailboxes = Mail.mailboxes();

    for (let i = 0; i < allMailboxes.length; i++) {
      const mailbox = allMailboxes[i];

      try {
        const messages = mailbox.messages();

        for (let j = messages.length - 1; j >= 0; j--) {
          const msg = messages[j];

          if (targetIds.includes(msg.id())) {
            msg.delete();
            deletedCount++;

            const idx = targetIds.indexOf(msg.id());
            targetIds.splice(idx, 1);

            if (targetIds.length === 0) {
              return deletedCount;
            }
          }
        }
      } catch (e) {}
    }

    return deletedCount;
  `);
}

/**
 * Move emails to a different mailbox
 */
export async function moveEmails(
  messageIds: string[],
  targetMailbox: string,
  targetAccount?: string
): Promise<MoveEmailResult> {
  const escapedMailbox = escapeJXAString(targetMailbox);
  const escapedAccount = targetAccount ? escapeJXAString(targetAccount) : null;

  return runJXA<MoveEmailResult>(`
    ${JXA_RESOLVE_MAILBOX_PATH}
    const Mail = Application('Mail');
    let movedCount = 0;
    const errors = [];
    const targetIds = ${JSON.stringify(messageIds)};
    const destMailboxName = "${escapedMailbox}";
    const destAccountName = ${escapedAccount ? `"${escapedAccount}"` : 'null'};

    // Find the target mailbox
    let targetMbox = null;

    if (destAccountName) {
      // Look for mailbox in specific account
      const accounts = Mail.accounts();
      for (let i = 0; i < accounts.length; i++) {
        if (accounts[i].name() === destAccountName) {
          targetMbox = resolveMailboxPath(accounts[i], destMailboxName);
          break;
        }
      }
    } else {
      // Search all mailboxes
      const accounts = Mail.accounts();
      for (let i = 0; i < accounts.length; i++) {
        targetMbox = resolveMailboxPath(accounts[i], destMailboxName);
        if (targetMbox) {
          break;
        }
      }
    }

    if (!targetMbox) {
      return {
        moved: 0,
        errors: ["Target mailbox '" + destMailboxName + "' not found" +
                 (destAccountName ? " in account '" + destAccountName + "'" : "")]
      };
    }

    // Find and move messages
    const allMailboxes = Mail.mailboxes();

    for (let i = 0; i < allMailboxes.length; i++) {
      const mailbox = allMailboxes[i];

      try {
        const messages = mailbox.messages();

        for (let j = messages.length - 1; j >= 0; j--) {
          const msg = messages[j];

          if (targetIds.includes(msg.id())) {
            try {
              // Move the message
              Mail.move(msg, {to: targetMbox});
              movedCount++;

              const idx = targetIds.indexOf(msg.id());
              targetIds.splice(idx, 1);

              if (targetIds.length === 0) {
                return { moved: movedCount, errors: errors };
              }
            } catch (e) {
              errors.push("Failed to move message " + msg.id() + ": " + e.toString());
            }
          }
        }
      } catch (e) {}
    }

    if (targetIds.length > 0) {
      errors.push("Could not find messages: " + targetIds.join(", "));
    }

    return { moved: movedCount, errors: errors };
  `);
}

/**
 * Bulk manage: search in a source mailbox, move matches to a target mailbox,
 * then delete old messages from the target. All in one JXA call — no IDs needed.
 */
export async function bulkManage(
  sourceMailbox: string,
  searchTerm: string,
  targetMailbox: string,
  accountName: string,
  deleteOlderThanDays?: number
): Promise<{ moved: number; deleted: number; errors: string[] }> {
  const escapedSearch = escapeJXAString(searchTerm.toLowerCase());
  const escapedSource = escapeJXAString(sourceMailbox);
  const escapedTarget = escapeJXAString(targetMailbox);
  const escapedAccount = escapeJXAString(accountName);

  return runJXA<{ moved: number; deleted: number; errors: string[] }>(`
    ${JXA_RESOLVE_MAILBOX_PATH}
    var Mail = Application('Mail');
    var movedCount = 0;
    var deletedCount = 0;
    var errors = [];
    var searchLower = "${escapedSearch}";

    // Find the account
    var acct = null;
    var accounts = Mail.accounts();
    for (var i = 0; i < accounts.length; i++) {
      if (accounts[i].name() === "${escapedAccount}") {
        acct = accounts[i];
        break;
      }
    }
    if (!acct) {
      return { moved: 0, deleted: 0, errors: ["Account '${escapedAccount}' not found"] };
    }

    // Resolve source and target mailboxes
    var srcBox = resolveMailboxPath(acct, "${escapedSource}");
    var tgtBox = resolveMailboxPath(acct, "${escapedTarget}");

    if (!srcBox) {
      return { moved: 0, deleted: 0, errors: ["Source mailbox '${escapedSource}' not found"] };
    }
    if (!tgtBox) {
      return { moved: 0, deleted: 0, errors: ["Target mailbox '${escapedTarget}' not found"] };
    }

    // Step 1: Find matching messages in source and move to target
    try {
      var srcMessages = srcBox.messages();
      var toMove = [];
      for (var i = 0; i < srcMessages.length; i++) {
        try {
          var msg = srcMessages[i];
          var subject = (msg.subject() || '').toLowerCase();
          var sender = (msg.sender() || '').toString().toLowerCase();
          if (subject.includes(searchLower) || sender.includes(searchLower)) {
            toMove.push(msg);
          }
        } catch(e) {}
      }
      // Move in reverse order to avoid index shifting issues
      for (var i = toMove.length - 1; i >= 0; i--) {
        try {
          Mail.move(toMove[i], { to: tgtBox });
          movedCount++;
        } catch(e) {
          errors.push("Move failed: " + e.toString());
        }
      }
    } catch(e) {
      errors.push("Source scan failed: " + e.toString());
    }

    // Step 2: Delete old messages from target (if requested)
    ${deleteOlderThanDays !== undefined ? `
    try {
      var cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - ${deleteOlderThanDays});
      var tgtMessages = tgtBox.messages();
      for (var i = tgtMessages.length - 1; i >= 0; i--) {
        try {
          var msg = tgtMessages[i];
          if (msg.dateReceived() < cutoff) {
            msg.delete();
            deletedCount++;
          }
        } catch(e) {}
      }
    } catch(e) {
      errors.push("Delete scan failed: " + e.toString());
    }
    ` : ''}

    return { moved: movedCount, deleted: deletedCount, errors: errors };
  `, { timeout: 120000 });
}
