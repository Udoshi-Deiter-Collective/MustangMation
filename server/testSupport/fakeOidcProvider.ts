import { createHash, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export interface FakeOidcProvider {
  issuer: string;
  discoveryUrl: string;
  issueCode(input: { nonce: string; codeChallenge: string; claims: Record<string, unknown> }): string;
  close(): Promise<void>;
}

interface IssuedCode {
  nonce: string;
  codeChallenge: string;
  claims: Record<string, unknown>;
}

/** Loopback OIDC provider for tests and e2e. Never talks to a real IdP. */
export async function startFakeOidcProvider(opts: { clientId: string; clientSecret: string }): Promise<FakeOidcProvider> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'fake-1', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, IssuedCode>();
  let seq = 0;
  const expectedBasic = `Basic ${Buffer.from(`${encodeURIComponent(opts.clientId)}:${encodeURIComponent(opts.clientSecret)}`).toString('base64')}`;

  const app = express();
  app.use(express.urlencoded({ extended: false }));
  let issuer = '';
  app.get('/.well-known/openid-configuration', (_req, res) => {
    res.json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
    });
  });
  app.get('/jwks', (_req, res) => {
    res.json({ keys: [jwk] });
  });
  app.get('/authorize', (_req, res) => {
    res.status(400).send('The fake provider does not render a login page.');
  });
  app.post('/token', async (req, res) => {
    const auth = req.get('authorization') ?? '';
    const a = Buffer.from(auth);
    const b = Buffer.from(expectedBasic);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      res.status(401).json({ error: 'invalid_client' });
      return;
    }
    const body = req.body as Record<string, string | undefined>;
    const issued = body.code ? codes.get(body.code) : undefined;
    if (body.grant_type !== 'authorization_code' || !issued || !body.redirect_uri || !body.code_verifier) {
      res.status(400).json({ error: 'invalid_grant' });
      return;
    }
    codes.delete(body.code as string);
    if (createHash('sha256').update(body.code_verifier).digest('base64url') !== issued.codeChallenge) {
      res.status(400).json({ error: 'invalid_grant' });
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    const { auth_time: authTimeClaim, ...rest } = issued.claims;
    const idToken = await new SignJWT({ nonce: issued.nonce, auth_time: authTimeClaim ?? now, ...rest })
      .setProtectedHeader({ alg: 'RS256', kid: 'fake-1' })
      .setIssuer(issuer)
      .setAudience(opts.clientId)
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .sign(privateKey);
    res.json({ id_token: idToken, access_token: 'unused', token_type: 'Bearer' });
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    issuer,
    discoveryUrl: `${issuer}/.well-known/openid-configuration`,
    issueCode(input) {
      seq += 1;
      const code = `fake-code-${seq}-${Math.random().toString(36).slice(2)}`;
      codes.set(code, { nonce: input.nonce, codeChallenge: input.codeChallenge, claims: input.claims });
      return code;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
