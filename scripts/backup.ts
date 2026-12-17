import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parseSettingsKeyFile } from '../server/adminSettings';
import { backupStamp, createBackup, pruneBackups, restoreBackup } from '../server/backup/backupArchive';
import { getDataDir } from '../server/storage';

const USAGE = `Usage:
  npm run backup:create -- --out <new-dir>
  npm run backup:create -- --out-root <dir> [--keep <n>]
  npm run backup:restore -- --from <backup-dir> [--key-file <path>]
create  writes database.dump, data/ and manifest.json into a new directory outside DATA_DIR.
        --out-root writes into <dir>/<UTC stamp>. --keep (or BACKUP_KEEP) then removes the oldest stamped
        backups in <dir> beyond the newest n, only after this backup succeeded. Without either nothing is pruned.
restore needs an empty DATA_DIR, a database whose studio schema has no tables, and the settings key
        (--key-file, or STUDIO_SETTINGS_KEY). The key is never part of a backup.`;

function fail(code: number, message: string): never {
  console.error(message);
  process.exit(code);
}

function parseKeyHex(value: string): Buffer {
  if (!/^[0-9a-f]{64}$/i.test(value)) throw new Error('STUDIO_SETTINGS_KEY must contain 64 hexadecimal characters.');
  return Buffer.from(value, 'hex');
}

const parsed = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        out: { type: 'string' }, 'out-root': { type: 'string' }, keep: { type: 'string' }, from: { type: 'string' }, 'key-file': { type: 'string' }, help: { type: 'boolean', default: false },
      },
      strict: true,
    });
  } catch (err) {
    return fail(2, `${err instanceof Error ? err.message : 'Invalid arguments.'}\n${USAGE}`);
  }
})();
const { values, positionals } = parsed;
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
const command = positionals[0];
if (positionals.length !== 1 || (command !== 'create' && command !== 'restore')) fail(2, USAGE);

const databaseUrl = process.env.DATABASE_MIGRATION_URL?.trim() || process.env.DATABASE_URL?.trim();
if (!databaseUrl) fail(2, 'Set DATABASE_MIGRATION_URL (or DATABASE_URL).');

function keyForCreate(): Buffer | null {
  const supplied = process.env.STUDIO_SETTINGS_KEY?.trim();
  if (supplied) return parseKeyHex(supplied);
  if (process.env.NODE_ENV !== 'production') {
    try {
      return parseSettingsKeyFile(fs.readFileSync(path.join(getDataDir(), 'admin-settings.key')));
    } catch {
      return null;
    }
  }
  return null;
}

async function main(): Promise<void> {
  if (command === 'create') {
    if (Boolean(values.out) === Boolean(values['out-root'])) fail(2, `Give exactly one of --out or --out-root.\n${USAGE}`);
    // BACKUP_KEEP only applies to --out-root runs; an explicit --keep with --out is an operator error.
    const keepRaw = values.keep ?? (values['out-root'] ? process.env.BACKUP_KEEP?.trim() : undefined);
    let keep: number | null = null;
    if (keepRaw) {
      if (!values['out-root']) fail(2, `--keep needs --out-root (retention prunes stamped backups in that directory).\n${USAGE}`);
      if (!/^[1-9]\d*$/.test(keepRaw)) fail(2, '--keep / BACKUP_KEEP must be a whole number of at least 1.');
      keep = Number(keepRaw);
    }
    const outDir = values.out ?? path.join(values['out-root'] as string, backupStamp());
    const key = keyForCreate();
    const manifest = await createBackup({ databaseUrl: databaseUrl as string, dataDir: getDataDir(), outDir, settingsKey: key });
    const bytes = manifest.files.reduce((n, f) => n + f.size, 0) + manifest.database.size;
    console.log(`Backup written to ${path.resolve(outDir)}`);
    console.log(`  data directory: ${path.resolve(getDataDir())}`);
    console.log(`  files: ${manifest.files.length}, bytes: ${bytes}, schema version: ${manifest.schemaVersion ?? 'unknown'}`);
    console.log(`  settings key fingerprint: ${manifest.keyFingerprint ?? 'not recorded (no key available)'}`);
    for (const w of manifest.warnings) console.log(`  warning: ${w}`);
    console.log('The settings key is not in this backup. Keep it in /etc/mustangmation/ (or your secret store); restore needs it.');
    if (keep !== null) {
      const removed = pruneBackups(path.resolve(values['out-root'] as string), keep);
      console.log(`Retention: keeping the newest ${keep}; removed ${removed.length} older backup(s)${removed.length ? `: ${removed.join(', ')}` : ''}.`);
    }
    return;
  }
  if (!values.from) fail(2, `--from is required.\n${USAGE}`);
  let key: Buffer;
  try {
    const supplied = process.env.STUDIO_SETTINGS_KEY?.trim();
    if (values['key-file']) key = parseSettingsKeyFile(fs.readFileSync(values['key-file']));
    else if (supplied) key = parseKeyHex(supplied);
    else return fail(2, 'Provide the settings key with --key-file <path> or STUDIO_SETTINGS_KEY.');
  } catch (err) {
    return fail(2, `Cannot load the settings key: ${err instanceof Error ? err.message : 'unreadable'}`);
  }
  const result = await restoreBackup({ databaseUrl: databaseUrl as string, fromDir: values.from, dataDir: getDataDir(), settingsKey: key });
  console.log(`Restore complete. ${result.credentials} stored credential(s) decrypt with the supplied key.`);
  for (const w of result.warnings) console.log(`  warning: ${w}`);
  console.log('Sessions were not restored: every user signs in again.');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Backup failed.');
  process.exit(1);
});
