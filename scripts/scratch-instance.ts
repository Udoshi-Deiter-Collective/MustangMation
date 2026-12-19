import { parseArgs } from 'node:util';
import { scratchStatus, startScratch, stopScratch } from '../server/scratchInstance';

const [command, ...rest] = process.argv.slice(2);
const { values } = parseArgs({
  args: rest,
  options: {
    label: { type: 'string' },
    mode: { type: 'string', default: 'production' },
    'key-env-file': { type: 'string' },
    'gemini-base-url': { type: 'string' },
    routing: { type: 'string' },
    reuse: { type: 'boolean', default: false },
    'keep-data': { type: 'boolean', default: false },
  },
});

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

if (!values.label || !['start', 'stop', 'status'].includes(command ?? '')) {
  fail('usage: scratch-instance.ts <start|stop|status> --label <l> [--mode production|development] [--key-env-file <p>] [--gemini-base-url <u>] [--routing gemini|studio] [--reuse] [--keep-data]');
}

try {
  if (command === 'start') {
    if (values.mode !== 'production' && values.mode !== 'development') fail('--mode must be production or development.');
    if (values.routing && values.routing !== 'gemini' && values.routing !== 'studio') fail('--routing must be gemini or studio.');
    const state = await startScratch({
      label: values.label,
      mode: values.mode,
      keyEnvFile: values['key-env-file'],
      geminiBaseUrl: values['gemini-base-url'],
      routing: values.routing as 'gemini' | 'studio' | undefined,
      reuse: values.reuse,
    });
    process.stdout.write([
      `base URL:      http://127.0.0.1:${state.port}`,
      `admin email:   ${state.adminEmail}`,
      `password file: ${state.dataDir.replace(/data$/, 'admin-password.txt')}`,
      `database:      ${state.dbName}`,
      `log:           ${state.logFile}`,
      `mode:          ${state.mode}`,
      '',
    ].join('\n'));
  } else if (command === 'stop') {
    await stopScratch(values.label, { keepData: values['keep-data'] });
    process.stdout.write(`stopped ${values.label}${values['keep-data'] ? ' (data kept)' : ''}\n`);
  } else {
    const status = scratchStatus(values.label);
    if (!status) fail(`No scratch state for "${values.label}".`);
    process.stdout.write(`${JSON.stringify({ ...status.state, alive: status.alive, dbAgeHours: Number(status.dbAgeHours.toFixed(2)) }, null, 2)}\n`);
    if (status.warning) process.stdout.write(`${status.warning}\n`);
  }
} catch (err) {
  fail(`scratch-instance ${command} failed: ${err instanceof Error ? err.message : 'unknown error'}`);
}
process.exit(0);
