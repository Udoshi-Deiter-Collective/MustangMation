import 'dotenv/config';
import { parseArgs } from 'node:util';
import { AccountError } from '../server/auth/errors';
import { assertSchemaCurrent } from '../server/db/migrate';
import {
  describeOperatorTarget,
  linkOriginSource,
  openOperatorSql,
  operatorCreateUser,
  operatorDisableUser,
  operatorListUsers,
  operatorResetUser,
  resolveLinkOrigin,
} from '../server/operatorCli';

const USAGE = `Usage:
  npm run user:create -- --admin <email> --name "<name>" [--origin <url>]
  npm run user:create -- --editor <email> --name "<name>" [--origin <url>]
  npm run user:reset -- <email> [--promote-admin] [--keep-mcp-tokens] [--origin <url>]
  npm run user:list
  npm run user:disable -- <email>

Connects with DATABASE_MIGRATION_URL (or DATABASE_URL). Links are printed once and never stored in plaintext.`;

class UsageError extends Error {}

function printLink(link: { url: string; expiresAt: Date }): void {
  console.log(`One-time setup link (expires ${link.expiresAt.toISOString()}):`);
  console.log(link.url);
}

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    console.log(USAGE);
    return command ? 0 : 2;
  }
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      admin: { type: 'string' },
      editor: { type: 'string' },
      name: { type: 'string' },
      origin: { type: 'string' },
      'promote-admin': { type: 'boolean' },
      'keep-mcp-tokens': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (!['create', 'reset', 'list', 'disable'].includes(command)) throw new UsageError(`Unknown command "${command}".\n${USAGE}`);

  const sql = openOperatorSql();
  try {
    // stderr, so the link lines on stdout stay machine-readable.
    console.error(describeOperatorTarget());
    if ((command === 'create' || command === 'reset') && linkOriginSource(values.origin) === 'default') {
      console.error('Link origin is the local default; pass --origin https://<studio host> if the recipient is not on this machine.');
    }
    await assertSchemaCurrent(sql);
    if (command === 'create') {
      if (Boolean(values.admin) === Boolean(values.editor)) throw new UsageError('Pass exactly one of --admin <email> or --editor <email>.');
      const email = (values.admin ?? values.editor) as string;
      if (!values.name?.trim()) throw new UsageError('Pass --name "<name>".');
      const origin = resolveLinkOrigin(values.origin);
      try {
        const { link } = await operatorCreateUser(sql, { email, name: values.name, role: values.admin ? 'admin' : 'editor', origin });
        printLink(link);
      } catch (err) {
        if (err instanceof AccountError && err.code === 'DUPLICATE_EMAIL') {
          console.error(`${err.message}\nTo issue a new link instead, run: npm run user:reset -- ${email}`);
          return 2;
        }
        throw err;
      }
    } else if (command === 'reset') {
      const email = positionals[0];
      if (!email) throw new UsageError('Pass the account email: npm run user:reset -- <email>');
      const origin = resolveLinkOrigin(values.origin);
      const { link, mcpTokensRevoked } = await operatorResetUser(sql, {
        email, origin, promoteAdmin: values['promote-admin'] === true, keepMcpTokens: values['keep-mcp-tokens'] === true,
      });
      if (mcpTokensRevoked > 0) console.error(`Revoked ${mcpTokensRevoked} personal MCP token(s); pass --keep-mcp-tokens to keep them.`);
      printLink(link);
    } else if (command === 'disable') {
      const email = positionals[0];
      if (!email) throw new UsageError('Pass the account email: npm run user:disable -- <email>');
      const user = await operatorDisableUser(sql, email);
      console.log(`Disabled ${user.email}. Sessions, tokens and pending links were revoked.`);
    } else {
      const rows = await operatorListUsers(sql);
      const header = ['EMAIL', 'NAME', 'ROLE', 'STATUS', 'LAST ACTIVE'];
      const table = rows.map((r) => [r.email, r.displayName, r.role, r.accessState, r.lastActiveAt ? r.lastActiveAt.toISOString() : 'never']);
      const widths = header.map((h, i) => Math.max(h.length, ...table.map((row) => row[i].length)));
      const fmt = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
      console.log(fmt(header));
      for (const row of table) console.log(fmt(row));
    }
    return 0;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

let code: number;
try {
  code = await main();
} catch (err) {
  if (err instanceof UsageError) {
    console.error(err.message);
    code = 2;
  } else if ((err as { statusCode?: number }).statusCode === 404) {
    console.error((err as Error).message);
    code = 2;
  } else if (err instanceof AccountError) {
    console.error(err.message);
    code = 1;
  } else {
    console.error(err instanceof Error ? err.message : 'Operator command failed.');
    code = 1;
  }
}
process.exit(code);
