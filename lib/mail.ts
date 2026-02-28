import { MailJxa } from './mail-client.js';
import { runJXA } from './jxa-executor.js';

export type { MailAccount, MailboxInfo, EmailMessage, MailboxHierarchy,
  SendMailOptions, SearchOptions, MoveEmailResult, JXAError,
  MailboxSearchConfig, EmailSortOptions } from './types.js';

export { MailJxa } from './mail-client.js';

export default new MailJxa(runJXA);