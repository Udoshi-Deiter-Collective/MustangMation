import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StartupRefusal } from './db/errors';

const SUBDIRECTORIES = ['renders', 'backups', 'workspaces'] as const;
const PERMISSION_CODES = new Set(['EACCES', 'EPERM', 'EROFS']);

function errorCode(err: unknown): string {
  return (err as NodeJS.ErrnoException | undefined)?.code ?? 'UNKNOWN';
}

function probeWritable(dir: string, uid: number, gid: number): void {
  const probe = path.join(dir, `.write-probe-${process.pid}-${randomBytes(4).toString('hex')}`);
  try {
    fs.writeFileSync(probe, '', { flag: 'wx', mode: 0o600 });
    fs.unlinkSync(probe);
  } catch (err) {
    if (!PERMISSION_CODES.has(errorCode(err))) {
      throw new StartupRefusal(`DATA_DIR ${dir} could not be checked for writability (${errorCode(err)}). Fix the directory (it must be a writable directory with free space) and restart.`);
    }
    const st = fs.statSync(dir);
    throw new StartupRefusal(
      `DATA_DIR ${dir} is not writable by this process (uid ${uid}, gid ${gid}); it is owned by uid ${st.uid}, gid ${st.gid} ` +
      `with mode ${(st.mode & 0o777).toString(8)}. Fix the host directory with: sudo chown -R ${uid}:${gid} <host directory>, ` +
      'or set MUSTANGMATION_UID and MUSTANGMATION_GID in .env to the directory owner (see HANDOFF.md "Custom data directory (bind mount)").',
    );
  }
}

/** Refuses to start when the data directory (or an existing storage subdirectory) cannot be written, instead of failing later as a 500. */
export function assertDataDirWritable(dataDir: string): void {
  const uid = process.getuid?.() ?? -1;
  const gid = process.getgid?.() ?? -1;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
  } catch (err) {
    throw new StartupRefusal(
      `DATA_DIR ${dataDir} does not exist and could not be created (${errorCode(err)}). Create it and make it writable by uid ${uid}, gid ${gid}.`,
    );
  }
  probeWritable(dataDir, uid, gid);
  for (const sub of SUBDIRECTORIES) {
    const dir = path.join(dataDir, sub);
    if (fs.existsSync(dir)) probeWritable(dir, uid, gid);
  }
}
