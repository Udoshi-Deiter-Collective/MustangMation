import dns from 'node:dns/promises';
import net from 'node:net';
import type { PublishPlatformId } from '../../src/types/admin';
import type { PublicationScheduleSlot } from '../../src/types/calendar';
import { formatVariance, zonedDateTimeToUtc } from '../../src/utils/timelinessMetrics';

const PLATFORM_LABELS: Record<PublishPlatformId, string> = {
  youtube: 'YouTube Shorts',
  tiktok: 'TikTok',
  instagram: 'Instagram Reels',
  facebook: 'Facebook Reels',
};

export interface IcsScheduleEntry {
  slot: PublicationScheduleSlot;
  topicCode: string;
  topicTitle: string;
  pillarName?: string;
  varianceMinutes?: number | null;
  studioUrl?: string;
}

export interface ParsedIcsEvent {
  uid: string;
  title: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  status: string;
  htmlLink: string | null;
  lastModified: string | null;
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;
export type FetchLike = typeof fetch;

const MAX_ICAL_BYTES = 2 * 1024 * 1024;
const MAX_ICAL_EVENTS = 2000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 2;

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\\n')
    .replace(/\r/g, '\\n')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function unescapeIcsText(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === '\\' && i + 1 < value.length) {
      const next = value[i + 1];
      if (next === 'n' || next === 'N') out += '\n';
      else if (next === ',' || next === ';' || next === '\\') out += next;
      else out += next;
      i += 1;
    } else {
      out += value[i];
    }
  }
  return out;
}

/** RFC 5545 §3.1: fold lines at <=75 UTF-8 octets using CRLF + single space. */
export function foldIcsLine(line: string): string {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let current = '';
  let currentBytes = 0;
  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    const limit = parts.length === 0 ? 75 : 74; // continuation line has leading space
    if (currentBytes + chBytes > limit && current.length > 0) {
      parts.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) parts.push(current);
  return parts.join('\r\n ');
}

export function formatIcsUtc(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
    + `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

export function serializeScheduleIcs(
  entries: IcsScheduleEntry[],
  options: { calendarName?: string; timezone?: string; now?: Date } = {},
): string {
  const calName = options.calendarName?.trim() || 'MustangMation Publication Schedule';
  const tz = options.timezone?.trim() || 'UTC';
  const dtStamp = formatIcsUtc(options.now ?? new Date());

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MustangMation Studio//Publication Schedule//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
    `X-WR-TIMEZONE:${escapeIcsText(tz)}`,
  ];

  for (const entry of entries) {
    const { slot } = entry;
    const start = new Date(slot.estimatedPublishAt);
    if (Number.isNaN(start.getTime())) continue;
    const end = new Date(start.getTime() + 30 * 60_000);
    const platformLabel = slot.platformId ? PLATFORM_LABELS[slot.platformId] : 'All Platforms';
    const statusPrefix = slot.status === 'published' ? '[Published] ' : slot.status === 'blocked' ? '[Blocked] ' : '';
    const summary = `${statusPrefix}#${entry.topicCode} (${platformLabel}): ${entry.topicTitle}`;

    const descLines: string[] = [
      `Topic: #${entry.topicCode} — ${entry.topicTitle}`,
      `Platform: ${platformLabel}`,
      `Status: ${slot.status.toUpperCase()}${slot.autoPublish ? ' (Auto-Publish ON)' : ''}`,
      `Estimated Publish: ${start.toISOString()}`,
    ];
    if (slot.actualPublishedAt) {
      descLines.push(`Actual Published: ${slot.actualPublishedAt}`);
      if (typeof entry.varianceMinutes === 'number') {
        descLines.push(`Timeliness Variance: ${formatVariance(entry.varianceMinutes)}`);
      }
    }
    if (entry.pillarName) descLines.push(`Pillar: ${entry.pillarName}`);
    if (slot.notes.trim()) descLines.push(`Notes: ${slot.notes.trim()}`);
    if (entry.studioUrl) descLines.push(`Studio: ${entry.studioUrl}`);

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:mm-schedule-${slot.id}@mustangmation.studio`);
    lines.push(`DTSTAMP:${dtStamp}`);
    lines.push(`DTSTART:${formatIcsUtc(start)}`);
    lines.push(`DTEND:${formatIcsUtc(end)}`);
    lines.push(`SUMMARY:${escapeIcsText(summary)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(descLines.join('\n'))}`);
    lines.push(`STATUS:${slot.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`);
    const categories = ['MustangMation', platformLabel, ...(entry.pillarName ? [entry.pillarName] : [])];
    lines.push(`CATEGORIES:${categories.map(escapeIcsText).join(',')}`);
    if (entry.studioUrl) lines.push(`URL:${entry.studioUrl}`);

    if (slot.status === 'scheduled' && slot.reminderMinutes.length > 0) {
      for (const mins of slot.reminderMinutes.slice(0, 5)) {
        if (!Number.isInteger(mins) || mins < 0) continue;
        lines.push('BEGIN:VALARM');
        lines.push('ACTION:DISPLAY');
        lines.push(`TRIGGER:-PT${mins}M`);
        lines.push(`DESCRIPTION:${escapeIcsText(`Upcoming publish: ${summary}`)}`);
        lines.push('END:VALARM');
      }
    }
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

function parseIcsDateValue(rawValue: string, params: Record<string, string>): { date: Date; allDay: boolean } | null {
  const value = rawValue.trim();
  const isDateOnly = params.VALUE?.toUpperCase() === 'DATE' || /^\d{8}$/.test(value);
  if (isDateOnly) {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
    if (!m) return null;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0));
    return Number.isNaN(d.getTime()) ? null : { date: d, allDay: true };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (z) {
    const dt = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)));
    return Number.isNaN(dt.getTime()) ? null : { date: dt, allDay: false };
  }
  const tzid = params.TZID;
  if (tzid) {
    const resolved = zonedDateTimeToUtc(`${y}-${mo}-${d}`, Number(h), Number(mi), tzid);
    if (resolved) {
      return { date: new Date(resolved.getTime() + Number(s) * 1000), allDay: false };
    }
  }
  const dt = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)));
  return Number.isNaN(dt.getTime()) ? null : { date: dt, allDay: false };
}

function parseIcsDurationMs(raw: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(raw.trim());
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const weeks = Number(m[2] ?? 0);
  const days = Number(m[3] ?? 0);
  const hours = Number(m[4] ?? 0);
  const mins = Number(m[5] ?? 0);
  const secs = Number(m[6] ?? 0);
  const totalMs = ((((weeks * 7 + days) * 24 + hours) * 60 + mins) * 60 + secs) * 1000;
  return totalMs > 0 ? sign * totalMs : null;
}

export function parseIcsEvents(icsText: string): ParsedIcsEvent[] {
  const unfolded = icsText.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);
  const events: ParsedIcsEvent[] = [];

  let inEvent = false;
  let inSubcomponent = false;
  let props: Array<{ name: string; params: Record<string, string>; value: string }> = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const upper = line.toUpperCase();
    if (upper === 'BEGIN:VEVENT') {
      inEvent = true;
      inSubcomponent = false;
      props = [];
      continue;
    }
    if (upper === 'END:VEVENT' && inEvent) {
      inEvent = false;
      inSubcomponent = false;
      const findProp = (name: string) => props.find((p) => p.name === name);
      const dtStartProp = findProp('DTSTART');
      const startParsed = dtStartProp ? parseIcsDateValue(dtStartProp.value, dtStartProp.params) : null;
      if (startParsed) {
        const dtEndProp = findProp('DTEND');
        const durProp = findProp('DURATION');
        let endDate: Date;
        if (dtEndProp) {
          const endParsed = parseIcsDateValue(dtEndProp.value, dtEndProp.params);
          endDate = endParsed?.date ?? new Date(startParsed.date.getTime() + (startParsed.allDay ? 86_400_000 : 1_800_000));
        } else if (durProp) {
          const durMs = parseIcsDurationMs(durProp.value);
          endDate = new Date(startParsed.date.getTime() + (durMs && durMs > 0 ? durMs : 1_800_000));
        } else {
          endDate = new Date(startParsed.date.getTime() + (startParsed.allDay ? 86_400_000 : 1_800_000));
        }
        if (endDate.getTime() < startParsed.date.getTime()) {
          endDate = new Date(startParsed.date.getTime() + 1_800_000);
        }
        const uid = (findProp('UID')?.value.trim() || `ics-${events.length}-${startParsed.date.getTime()}`).slice(0, 512);
        const title = unescapeIcsText(findProp('SUMMARY')?.value ?? '(Untitled event)').slice(0, 500);
        const status = (findProp('STATUS')?.value.trim().toLowerCase() || 'confirmed').slice(0, 40);
        const urlRaw = findProp('URL')?.value.trim();
        let htmlLink: string | null = null;
        if (urlRaw) {
          try {
            const parsedUrl = new URL(urlRaw);
            if (parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:') htmlLink = parsedUrl.href.slice(0, 2048);
          } catch { /* ignore invalid URL */ }
        }
        const lmProp = findProp('LAST-MODIFIED');
        const lmParsed = lmProp ? parseIcsDateValue(lmProp.value, lmProp.params) : null;

        events.push({
          uid,
          title,
          startsAt: startParsed.date.toISOString(),
          endsAt: endDate.toISOString(),
          allDay: startParsed.allDay,
          status,
          htmlLink,
          lastModified: lmParsed ? lmParsed.date.toISOString() : null,
        });
        if (events.length >= MAX_ICAL_EVENTS) break;
      }
      continue;
    }
    if (!inEvent) continue;
    if (upper.startsWith('BEGIN:')) {
      inSubcomponent = true;
      continue;
    }
    if (upper.startsWith('END:')) {
      inSubcomponent = false;
      continue;
    }
    if (inSubcomponent) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const head = line.slice(0, colonIdx);
    const value = line.slice(colonIdx + 1);
    const segments = head.split(';');
    const name = segments[0].trim().toUpperCase();
    const params: Record<string, string> = {};
    for (const seg of segments.slice(1)) {
      const eqIdx = seg.indexOf('=');
      if (eqIdx > 0) {
        const k = seg.slice(0, eqIdx).trim().toUpperCase();
        const v = seg.slice(eqIdx + 1).trim().replace(/^"|"$/g, '');
        params[k] = v;
      }
    }
    props.push({ name, params, value });
  }

  return events;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (net.isIPv4(clean)) return isPrivateOrReservedIpv4(clean);
  if (!net.isIPv6(clean)) return true;
  if (clean === '::' || clean === '::1') return true;
  // IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (clean.startsWith('::ffff:')) {
    const tail = clean.slice('::ffff:'.length);
    if (net.isIPv4(tail)) return isPrivateOrReservedIpv4(tail);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      return isPrivateOrReservedIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    return true;
  }
  const firstGroup = clean.split(':')[0] || '0';
  const firstWord = parseInt(firstGroup, 16);
  if (Number.isNaN(firstWord)) return true;
  // fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10 (site-local), ff00::/8 (multicast)
  if ((firstWord & 0xfe00) === 0xfc00) return true;
  if ((firstWord & 0xffc0) === 0xfe80) return true;
  if ((firstWord & 0xffc0) === 0xfec0) return true;
  if ((firstWord & 0xff00) === 0xff00) return true;
  return false;
}

export function normalizeInboundIcalUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  const normalized = trimmed.replace(/^webcal:\/\//i, 'https://');
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw Object.assign(new Error('Enter a valid https:// or webcal:// iCal feed URL.'), { statusCode: 400 });
  }
  if (parsed.protocol !== 'https:') {
    throw Object.assign(new Error('Inbound iCal feeds must use https:// or webcal://.'), { statusCode: 400 });
  }
  if (parsed.username || parsed.password) {
    throw Object.assign(new Error('iCal feed URLs cannot include embedded credentials.'), { statusCode: 400 });
  }
  if (parsed.port && parsed.port !== '443') {
    throw Object.assign(new Error('iCal feed URLs must use the standard HTTPS port.'), { statusCode: 400 });
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw Object.assign(new Error('Local or private network calendar URLs are not allowed.'), { statusCode: 400 });
  }
  if (net.isIP(host) && isPrivateOrReservedIp(host)) {
    throw Object.assign(new Error('Private IP addresses are not allowed for iCal feeds.'), { statusCode: 400 });
  }
  return parsed;
}

const defaultLookup: DnsLookupFn = (hostname) => dns.lookup(hostname, { all: true });

export async function assertPublicIcalUrl(rawUrl: string, lookupFn: DnsLookupFn = defaultLookup): Promise<URL> {
  const parsed = normalizeInboundIcalUrl(rawUrl);
  const host = parsed.hostname;
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw Object.assign(new Error('Private IP addresses are not allowed for iCal feeds.'), { statusCode: 400 });
    }
    return parsed;
  }
  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(host);
  } catch {
    throw Object.assign(new Error('Could not resolve the iCal feed hostname.'), { statusCode: 400 });
  }
  if (!records.length || records.some((r) => isPrivateOrReservedIp(r.address))) {
    throw Object.assign(new Error('The iCal feed hostname resolves to a private or reserved network address.'), { statusCode: 400 });
  }
  return parsed;
}

export async function fetchInboundIcalFeed(
  rawUrl: string,
  opts: { fetchFn?: FetchLike; lookupFn?: DnsLookupFn } = {},
): Promise<{ url: string; events: ParsedIcsEvent[]; etag: string | null }> {
  const fetchFn = opts.fetchFn ?? fetch;
  const lookupFn = opts.lookupFn ?? defaultLookup;
  let current = await assertPublicIcalUrl(rawUrl, lookupFn);

  let response: Response | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    try {
      response = await fetchFn(current.href, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: {
          Accept: 'text/calendar, text/plain;q=0.9, */*;q=0.1',
          'User-Agent': 'MustangMation-Studio/1.0',
        },
      });
    } catch {
      throw Object.assign(new Error('Could not reach the iCal feed URL.'), { statusCode: 502 });
    }
    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers.get('location');
      if (!loc || hop === MAX_REDIRECTS) {
        throw Object.assign(new Error('The iCal feed redirected too many times.'), { statusCode: 502 });
      }
      const nextUrl = new URL(loc, current.href).href;
      current = await assertPublicIcalUrl(nextUrl, lookupFn);
      continue;
    }
    break;
  }

  if (!response || !response.ok) {
    throw Object.assign(
      new Error(`The iCal feed returned HTTP ${response?.status ?? 502}.`),
      { statusCode: 502 },
    );
  }

  const contentLength = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_ICAL_BYTES) {
    throw Object.assign(new Error('The iCal feed exceeds the 2 MB size limit.'), { statusCode: 413 });
  }

  const buf = Buffer.from(await response.arrayBuffer());
  if (buf.byteLength > MAX_ICAL_BYTES) {
    throw Object.assign(new Error('The iCal feed exceeds the 2 MB size limit.'), { statusCode: 413 });
  }
  const text = buf.toString('utf8');
  if (!text.includes('BEGIN:VCALENDAR')) {
    throw Object.assign(new Error('The URL did not return a valid iCalendar (.ics) document.'), { statusCode: 400 });
  }

  return {
    url: current.href,
    events: parseIcsEvents(text),
    etag: response.headers.get('etag')?.slice(0, 512) ?? null,
  };
}
