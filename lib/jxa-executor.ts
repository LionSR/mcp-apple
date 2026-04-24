/**
 * JXA Executor module - handles JavaScript for Automation execution
 */

import { exec } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import { config } from './config.js';
import { JXAError } from './types.js';

const execAsync = promisify(exec);

export interface JXAExecutorOptions {
  timeout?: number;
  maxBuffer?: number;
}

/**
 * Execute JXA code and return typed result
 */
export async function runJXA<T = any>(
  code: string,
  options: JXAExecutorOptions = {}
): Promise<T> {
  const { timeout = config.performance.jxaTimeout, maxBuffer = 20 * 1024 * 1024 } = options;

  const wrappedCode = `
    ObjC.import('stdlib');
    ObjC.import('Foundation');

    function run() {
      try {
        var result = (function() {
          ${code}
        })();

        // Convert to JSON for clean transfer
        return JSON.stringify(result);
      } catch (error) {
        return JSON.stringify({
          error: true,
          message: error.toString(),
          stack: error.stack || ''
        });
      }
    }
  `;

  const tempFile = `/tmp/mail-jxa-${Date.now()}.js`;

  try {
    await fs.writeFile(tempFile, wrappedCode, 'utf8');

    const { stdout, stderr } = await execAsync(
      `osascript -l JavaScript "${tempFile}"`,
      { timeout, maxBuffer }
    );

    if (stderr && !stderr.includes('warning')) {
      console.error('JXA stderr:', stderr);
    }

    const parsed = JSON.parse(stdout);

    if (parsed?.error) {
      throw new Error(parsed.message || 'JXA execution failed');
    }

    return parsed;
  } finally {
    try {
      await fs.unlink(tempFile);
    } catch {}
  }
}

/**
 * Escape string for safe JXA execution
 */
export function escapeJXAString(str: string): string {
  return str.replace(/"/g, '\\"').replace(/`/g, '\\`');
}

/**
 * JXA code snippet to resolve a nested mailbox path like "ASF/02_CommunityOverCode/Moderate"
 * by walking the folder hierarchy using .mailboxes.byName() — NO enumeration needed.
 * Inject this into JXA code blocks, then call: resolveMailboxPath(account, pathString)
 */
export const JXA_RESOLVE_MAILBOX_PATH = `
  function resolveMailboxPath(account, pathStr) {
    var parts = pathStr.split('/');
    var current = account;
    for (var i = 0; i < parts.length; i++) {
      try {
        current = current.mailboxes.byName(parts[i]);
        // Force evaluation to check it exists
        current.name();
      } catch (e) {
        return null;
      }
    }
    return current;
  }
`;
