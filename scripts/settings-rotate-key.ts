import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import postgres from 'postgres';
import { decryptCredential, encryptCredential, parseSettingsKeyFile, settingsKeyFingerprint } from '../server/adminSettings';
import { rotateStoredCredentials, rotationCommitted } from '../server/adminSettingsStore';
import { recordAudit } from '../server/auth/audit';
import { assertSchemaCurrent } from '../server/db/migrate';
import { getDataDir } from '../server/storage';

const USAGE = `Usage: npm run settings:rotate-key -- --new-key-out <path> [--current-key-file <path>] [--allow-running] [--dry-run]
  --new-key-out <path>       where to write the new key (0600, outside DATA_DIR, must not exist)
  --current-key-file <path>  current key file (default: STUDIO_SETTINGS_KEY, or DATA_DIR/admin-settings.key outside production)
  --allow-running            proceed although the studio server is connected (restart it immediately afterwards)
  --dry-run                  check that every credential decrypts with the current key; change nothing`;

function fail(code: number, message: string): never {
  console.error(message);
  process.exit(code);
}

const { values } = (() => {
  try {
    return parseArgs({
      options: {
        'new-key-out': { type: 'string' },
        'current-key-file': { type: 'string' },
        'allow-running': { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
      strict: true,
    });
  } catch (err) {
    return fail(2, `${err instanceof Error ? err.message : 'Invalid arguments.'}\n${USAGE}`);
  }
})();

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

function loadCurrentKey(): Buffer {
  try {
    if (values['current-key-file']) return parseSettingsKeyFile(fs.readFileSync(values['current-key-file']));
    const supplied = process.env.STUDIO_SETTINGS_KEY?.trim();
    if (supplied) {
      if (!/^[0-9a-f]{64}$/i.test(supplied)) throw new Error('STUDIO_SETTINGS_KEY must contain 64 hexadecimal characters.');
      return Buffer.from(supplied, 'hex');
    }
    if (process.env.NODE_ENV !== 'production') {
      return parseSettingsKeyFile(fs.readFileSync(path.join(getDataDir(), 'admin-settings.key')));
    }
  } catch (err) {
    return fail(2, `Cannot load the current settings key: ${err instanceof Error ? err.message : 'unreadable'}`);
  }
  return fail(2, 'Provide the current key with --current-key-file <path> or STUDIO_SETTINGS_KEY.');
}

function resolveOutputPath(): string {
  const requested = values['new-key-out'];
  if (!requested) fail(2, `--new-key-out is required.\n${USAGE}`);
  const abs = path.resolve(requested);
  let parent: string;
  let dataDir: string;
  try {
    parent = fs.realpathSync(path.dirname(abs));
  } catch {
    return fail(2, 'The directory for --new-key-out does not exist.');
  }
  try {
    dataDir = fs.realpathSync(getDataDir());
  } catch {
    dataDir = getDataDir();
  }
  const target = path.join(parent, path.basename(abs));
  if (target === dataDir || target.startsWith(dataDir + path.sep)) fail(2, 'Write the new key outside DATA_DIR.');
  if (fs.existsSync(abs)) fail(2, 'The --new-key-out path already exists. Refusing to overwrite it.');
  return target;
}

const dryRun = values['dry-run'] === true;
const oldKey = loadCurrentKey();
const outPath = dryRun ? null : resolveOutputPath();

const url = process.env.DATABASE_MIGRATION_URL?.trim() || process.env.DATABASE_URL?.trim();
if (!url) fail(2, 'Set DATABASE_MIGRATION_URL (or DATABASE_URL).');

const openSql = () => postgres(url as string, { max: 1, onnotice: () => {}, connection: { application_name: 'mustangmation-operator' } });
const sql = openSql();
let exitCode = 0;
let keyFileWritten = false;
let newKeyId: string | null = null;
let newKeyForCheck: Buffer | null = null;

/** Writes the key and fsyncs the file and its directory, so it survives a crash once the database commits. */
function writeKeyDurably(target: string, key: Buffer): void {
  const fd = fs.openSync(target, 'wx', 0o600);
  try {
    fs.writeSync(fd, `STUDIO_SETTINGS_KEY=${key.toString('hex')}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const dirFd = fs.openSync(path.dirname(target), 'r');
  try {
    fs.fsyncSync(dirFd);
  } finally {
    fs.closeSync(dirFd);
  }
}

/** Only a database proven to still be on the old key lets us delete the new key file. Anything else keeps it. */
async function safeToDeleteNewKey(): Promise<boolean> {
  if (!newKeyForCheck || !newKeyId) return false;
  const check = openSql();
  try {
    return !(await rotationCommitted(check, { newKey: newKeyForCheck, newKeyId, decrypt: decryptCredential }));
  } catch {
    return false;
  } finally {
    await check.end({ timeout: 5 }).catch(() => undefined);
  }
}
try {
  await assertSchemaCurrent(sql);
  const [{ n }] = await sql<{ n: number }[]>`
    select count(*)::int as n from pg_stat_activity
    where datname = current_database() and application_name = 'mustangmation-studio' and pid <> pg_backend_pid()`;
  if (n > 0 && !values['allow-running'] && !dryRun) {
    console.error('The studio server is connected to this database. Stop it first, or pass --allow-running if you will restart it immediately.');
    exitCode = 3;
  } else if (dryRun) {
    const rows = await sql<{ credential_id: string; ciphertext: string }[]>`select credential_id, ciphertext from studio.admin_credentials order by credential_id`;
    for (const row of rows) {
      try {
        decryptCredential(row.credential_id, row.ciphertext, oldKey);
      } catch {
        throw new Error(`Credential "${row.credential_id}" cannot be decrypted with the current key. Nothing was changed.`);
      }
    }
    const userRows = await sql<{ user_id: string; ciphertext: string }[]>`select user_id, ciphertext from studio.user_zernio_connections order by user_id`;
    for (const row of userRows) {
      try {
        decryptCredential(`user-zernio:${row.user_id}`, row.ciphertext, oldKey);
      } catch {
        throw new Error(`Zernio key of user "${row.user_id}" cannot be decrypted with the current key. Nothing was changed.`);
      }
    }
    console.log(`${rows.length + userRows.length} credential(s) decrypt with the current key (key id ${settingsKeyFingerprint(oldKey)}). Dry run: nothing changed.`);
  } else if (outPath) {
    const newKey = randomBytes(32);
    const oldFp = settingsKeyFingerprint(oldKey);
    const newFp = settingsKeyFingerprint(newKey);
    newKeyId = newFp;
    newKeyForCheck = newKey;
    // The new key must be durable before the database commits, or a crash could strand the re-encrypted credentials.
    writeKeyDurably(outPath, newKey);
    keyFileWritten = true;
    const count = await rotateStoredCredentials(sql, {
      oldKey, newKey, decrypt: decryptCredential, encrypt: encryptCredential,
      onCommit: (tx, n2) => recordAudit(tx, {
        action: 'settings.key_rotated', outcome: 'success', actor: { kind: 'operator' }, method: 'cli',
        target: { type: 'settings_key', id: newFp, label: 'Settings key' },
        details: { credentials: n2, oldKeyId: oldFp, newKeyId: newFp },
      }),
    });
    console.log(`Re-encrypted ${count} credential(s). New key id ${newFp} (old ${oldFp}).
Next steps:
  1. sudo -A install -o root -g root -m 0600 ${outPath} /etc/mustangmation/settings.env   (or replace the STUDIO_SETTINGS_KEY line in the existing file)
  2. sudo -A systemctl restart mustangmation
  3. Sign in as an admin and reveal one credential to confirm it decrypts.
  4. Delete ${outPath} and any copy of the old key once verified.
Until the restart, a running server still holds the old key and cannot read the re-encrypted credentials.`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : 'Key rotation failed.');
  if (keyFileWritten && outPath) {
    // A lost connection during COMMIT leaves the outcome unknown; deleting the only copy of a key the database already
    // uses would strand every stored credential (WR-A05).
    if (await safeToDeleteNewKey()) {
      fs.rmSync(outPath, { force: true });
    } else {
      console.error(`Kept ${outPath}: the database may already use the new key (id ${newKeyId}). ` +
        `Check with --dry-run --current-key-file ${outPath} before deleting it or retrying.`);
    }
  }
  exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
process.exit(exitCode);
