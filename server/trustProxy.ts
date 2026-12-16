import { isIP } from 'node:net';

/**
 * Express 'trust proxy' from STUDIO_TRUST_PROXY. Unset means the studio is reached directly and X-Forwarded-For is
 * ignored. Behind a reverse proxy, set the hop count (usually 1), "loopback", or the proxy addresses, so req.ip is
 * the client and login limits apply per client. Blanket trust is refused: it would let any client choose its own
 * address in X-Forwarded-For and evade the limits.
 */
export function resolveTrustProxy(value: string | undefined): false | number | string {
  const setting = value?.trim() ?? '';
  if (!setting) return false;
  if (/^\d+$/.test(setting)) {
    const hops = Number(setting);
    if (hops >= 1 && hops <= 5) return hops;
    throw new Error('STUDIO_TRUST_PROXY hop count must be between 1 and 5.');
  }
  if (setting === 'loopback') return setting;
  const entries = setting.split(',').map((entry) => entry.trim()).filter(Boolean);
  const valid = entries.every((entry) => {
    const [address, prefix] = entry.split('/');
    const family = isIP(address);
    if (!family) return false;
    if (prefix === undefined) return true;
    const bits = Number(prefix);
    // A zero-length prefix trusts every address, which is the same as blanket trust.
    return /^\d+$/.test(prefix) && bits >= 1 && bits <= (family === 4 ? 32 : 128);
  });
  if (!entries.length || !valid) {
    throw new Error('STUDIO_TRUST_PROXY must be a hop count (1-5), "loopback", or proxy IP addresses/CIDR ranges. "true" is not accepted.');
  }
  return entries.join(',');
}
