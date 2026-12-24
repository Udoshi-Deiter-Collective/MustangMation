import { LLM_PROVIDERS, type LlmProviderId, type ServiceCheckId, type ServiceConnectivityResult } from '../src/types/admin';
import { getCredential, getPublishingConfig, getSchedulingConfig } from './adminSettings';
import { detectClaudeCli } from './claudeCli';
import { openArtJson, runOpenArt } from './openartCli';
import { LLM_API_CONFIG, isProviderError } from './providerClient';
import { resolveTikTokAccessToken } from './publishers/tiktok';
import { safeJson, type FetchLike } from './publishers/types';
import { exchangeYouTubeAccessToken } from './publishers/youtube';
import { HIGGSFIELD_API, higgsfieldHeaders } from './videoProviders/higgsfield';

export const SERVICE_CHECK_IDS: readonly ServiceCheckId[] = [
  'gemini',
  'claude-cli',
  'anthropic',
  'openai',
  'openrouter',
  'deepseek',
  'qwen',
  'moonshot',
  'zhipu',
  'minimax',
  'elevenlabs',
  'deepgram',
  'runway',
  'higgsfield',
  'fal',
  'openart',
  'youtube',
  'tiktok',
  'instagram',
  'facebook',
  'google-calendar',
  'outlook-calendar',
  'mcp',
];

const NUMERIC_ID_RE = /^\d{5,32}$/;

export function isServiceCheckId(value: string): value is ServiceCheckId {
  return (SERVICE_CHECK_IDS as readonly string[]).includes(value);
}

function buildResult(
  service: ServiceCheckId,
  startedAt: number,
  partial: Omit<ServiceConnectivityResult, 'service' | 'latencyMs' | 'checkedAt'>,
): ServiceConnectivityResult {
  return {
    service,
    latencyMs: Math.max(0, Date.now() - startedAt),
    checkedAt: new Date().toISOString(),
    ...partial,
  };
}

function mapHttpFailure(
  service: ServiceCheckId,
  label: string,
  startedAt: number,
  status: number,
): ServiceConnectivityResult {
  if (status === 401 || status === 403) {
    return buildResult(service, startedAt, {
      ok: false,
      status: 'auth_failed',
      message: `${label} rejected the credential or account permissions (HTTP ${status}).`,
    });
  }
  if (status === 402) {
    return buildResult(service, startedAt, {
      ok: false,
      status: 'no_quota',
      message: `${label} reports no remaining API credits (HTTP 402).`,
    });
  }
  if (status === 429) {
    return buildResult(service, startedAt, {
      ok: false,
      status: 'rate_limited',
      message: `${label} rate limit or quota reached (HTTP 429).`,
    });
  }
  return buildResult(service, startedAt, {
    ok: false,
    status: 'error',
    message: `${label} returned HTTP ${status}.`,
  });
}

async function probeFetch(
  fetchFn: FetchLike,
  url: string,
  options: RequestInit,
): Promise<{ response: Response } | { unreachable: true }> {
  try {
    const response = await fetchFn(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    return { response };
  } catch {
    return { unreachable: true };
  }
}

async function probeOpenAiCompatibleModels(
  service: Exclude<LlmProviderId, 'anthropic' | 'openrouter'>,
  startedAt: number,
  fetchFn: FetchLike,
): Promise<ServiceConnectivityResult> {
  const label = LLM_PROVIDERS[service].label;
  const key = getCredential(service);
  if (!key) {
    return buildResult(service, startedAt, {
      ok: false,
      status: 'missing_credentials',
      message: `Add a ${label} API key to test connectivity.`,
    });
  }
  const spec = LLM_API_CONFIG[service];
  const attempt = await probeFetch(fetchFn, spec.modelsUrl, {
    method: 'GET',
    headers: { Authorization: `Bearer ${key}`, ...(spec.extraHeaders ?? {}) },
  });
  if ('unreachable' in attempt) {
    return buildResult(service, startedAt, {
      ok: false,
      status: 'unreachable',
      message: `Could not reach ${label} API within 10s.`,
    });
  }
  if (!attempt.response.ok) return mapHttpFailure(service, label, startedAt, attempt.response.status);
  const data = await safeJson<{ data?: Array<{ id?: string }> }>(attempt.response);
  const count = Array.isArray(data?.data) ? data.data.length : 0;
  return buildResult(service, startedAt, {
    ok: true,
    status: 'connected',
    accountLabel: count > 0 ? `${count} models visible` : 'Key verified',
    message:
      count > 0
        ? `Connected to ${label} (${count} models available).`
        : `Connected to ${label}.`,
  });
}

export async function checkServiceConnectivity(
  service: ServiceCheckId,
  fetchFn: FetchLike = fetch,
): Promise<ServiceConnectivityResult> {
  const startedAt = Date.now();

  switch (service) {
    case 'gemini': {
      const key = getCredential('gemini');
      if (!key) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message: 'Add a Google Gemini API key to test connectivity.',
        });
      }
      const attempt = await probeFetch(
        fetchFn,
        'https://generativelanguage.googleapis.com/v1beta/models?pageSize=50',
        { method: 'GET', headers: { 'x-goog-api-key': key } },
      );
      if ('unreachable' in attempt) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'unreachable',
          message: 'Could not reach Google Gemini API within 10s.',
        });
      }
      if (!attempt.response.ok) return mapHttpFailure(service, 'Google Gemini', startedAt, attempt.response.status);
      const data = await safeJson<{ models?: Array<{ name?: string }> }>(attempt.response);
      const count = Array.isArray(data?.models) ? data.models.length : 0;
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: `${count} models visible`,
        message: `Connected to Google Gemini (${count} models accessible).`,
      });
    }

    case 'claude-cli': {
      const detected = await detectClaudeCli();
      if (!detected.localAllowed) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'error',
          message:
            'Claude Code CLI is restricted to local single-operator studio runs (non-local STUDIO_ORIGIN detected).',
        });
      }
      if (!detected.available) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message:
            'Claude Code CLI (`claude`) was not found on PATH. Install Claude Code on this machine and run `claude` to sign in.',
        });
      }
      const version = detected.version || 'Claude Code';
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: version,
        message: `Detected local ${version} on PATH. Use "Test model" to verify your Pro login and quota.`,
      });
    }

    case 'anthropic': {
      const key = getCredential('anthropic');
      if (!key) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message: 'Add an Anthropic API key to test connectivity.',
        });
      }
      const attempt = await probeFetch(fetchFn, LLM_API_CONFIG.anthropic.modelsUrl, {
        method: 'GET',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      });
      if ('unreachable' in attempt) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'unreachable',
          message: 'Could not reach Anthropic API within 10s.',
        });
      }
      if (!attempt.response.ok) return mapHttpFailure(service, 'Anthropic', startedAt, attempt.response.status);
      const data = await safeJson<{ data?: Array<{ id?: string }> }>(attempt.response);
      const count = Array.isArray(data?.data) ? data.data.length : 0;
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: `${count} models visible`,
        message: `Connected to Anthropic (${count} Claude models available).`,
      });
    }

    case 'openrouter': {
      const key = getCredential('openrouter');
      if (!key) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message: 'Add an OpenRouter API key to test connectivity.',
        });
      }
      const attempt = await probeFetch(fetchFn, 'https://openrouter.ai/api/v1/key', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${key}`,
          ...(LLM_API_CONFIG.openrouter.extraHeaders ?? {}),
        },
      });
      if ('unreachable' in attempt) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'unreachable',
          message: 'Could not reach OpenRouter API within 10s.',
        });
      }
      if (!attempt.response.ok) return mapHttpFailure(service, 'OpenRouter', startedAt, attempt.response.status);
      const payload = await safeJson<{
        data?: { label?: string; limit_remaining?: number | null; is_free_tier?: boolean };
      }>(attempt.response);
      const remaining = payload?.data?.limit_remaining;
      const keyLabel = payload?.data?.label?.trim();
      if (typeof remaining === 'number' && remaining <= 0) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'no_quota',
          accountLabel: '$0.00 remaining',
          message: 'OpenRouter key is valid, but remaining credit limit is $0.00.',
        });
      }
      const creditNote =
        typeof remaining === 'number'
          ? `$${remaining.toFixed(2)} remaining`
          : payload?.data?.is_free_tier
            ? 'Free tier'
            : 'Key active';
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: keyLabel ? `${keyLabel} · ${creditNote}` : creditNote,
        message: `Connected to OpenRouter (${creditNote}).`,
      });
    }

    case 'openai':
    case 'deepseek':
    case 'qwen':
    case 'moonshot':
    case 'zhipu':
    case 'minimax':
      return probeOpenAiCompatibleModels(service, startedAt, fetchFn);

    case 'elevenlabs': {
      const key = getCredential('elevenlabs');
      if (!key) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message: 'Add an ElevenLabs API key to test connectivity.',
        });
      }
      const attempt = await probeFetch(fetchFn, 'https://api.elevenlabs.io/v1/user/subscription', {
        method: 'GET',
        headers: { 'xi-api-key': key },
      });
      if ('unreachable' in attempt) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'unreachable',
          message: 'Could not reach ElevenLabs API within 10s.',
        });
      }
      if (!attempt.response.ok) return mapHttpFailure(service, 'ElevenLabs', startedAt, attempt.response.status);
      const data = await safeJson<{ tier?: string; character_count?: number; character_limit?: number }>(attempt.response);
      const remaining =
        typeof data?.character_limit === 'number' && typeof data?.character_count === 'number'
          ? Math.max(0, data.character_limit - data.character_count)
          : null;
      const tier = data?.tier ? `${data.tier} tier` : 'Subscription active';
      if (remaining === 0 && typeof data?.character_limit === 'number' && data.character_limit > 0) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'no_quota',
          accountLabel: tier,
          message: `Connected (${tier}), but 0 characters remain in this cycle.`,
        });
      }
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: tier,
        message:
          remaining !== null
            ? `Connected to ElevenLabs (${tier}, ${remaining.toLocaleString()} chars remaining).`
            : `Connected to ElevenLabs (${tier}).`,
      });
    }

    case 'deepgram': {
      const key = getCredential('deepgram');
      if (!key) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message: 'Add a Deepgram API key to test connectivity.',
        });
      }
      const attempt = await probeFetch(fetchFn, 'https://api.deepgram.com/v1/projects', {
        method: 'GET',
        headers: { Authorization: `Token ${key}` },
      });
      if ('unreachable' in attempt) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'unreachable',
          message: 'Could not reach Deepgram API within 10s.',
        });
      }
      if (!attempt.response.ok) return mapHttpFailure(service, 'Deepgram', startedAt, attempt.response.status);
      const data = await safeJson<{ projects?: Array<{ name?: string }> }>(attempt.response);
      const projects = Array.isArray(data?.projects) ? data.projects : [];
      const firstProject = projects[0]?.name?.trim();
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: firstProject || `${projects.length} project${projects.length === 1 ? '' : 's'}`,
        message: firstProject
          ? `Connected to Deepgram (project: ${firstProject}).`
          : `Connected to Deepgram (${projects.length} projects accessible).`,
      });
    }

    case 'runway': {
      const key = getCredential('runway');
      if (!key) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message: 'Add a Runway API secret to test connectivity.',
        });
      }
      const attempt = await probeFetch(fetchFn, 'https://api.dev.runwayml.com/v1/organization', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${key}`,
          'X-Runway-Version': '2024-11-06',
        },
      });
      if ('unreachable' in attempt) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'unreachable',
          message: 'Could not reach Runway API within 10s.',
        });
      }
      if (!attempt.response.ok) return mapHttpFailure(service, 'Runway', startedAt, attempt.response.status);
      const data = await safeJson<{ creditBalance?: number; tier?: { maxMonthlySpend?: number } }>(attempt.response);
      const credits = typeof data?.creditBalance === 'number' ? data.creditBalance : null;
      if (credits !== null && credits <= 0) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'no_quota',
          accountLabel: '0 credits',
          message: 'Runway credentials are valid, but credit balance is 0.',
        });
      }
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: credits !== null ? `${credits.toLocaleString()} credits` : 'Organization verified',
        message:
          credits !== null
            ? `Connected to Runway (${credits.toLocaleString()} credits available).`
            : 'Connected to Runway.',
      });
    }

    case 'higgsfield': {
      if (!getCredential('higgsfield')) return buildResult(service, startedAt, { ok: false, status: 'missing_credentials', message: 'Add a Higgsfield key (key ID:secret) to test connectivity.' });
      let headers: Record<string, string>;
      try {
        headers = higgsfieldHeaders();
      } catch (err) {
        return buildResult(service, startedAt, { ok: false, status: 'auth_failed', message: (err as Error).message });
      }
      // A price estimate needs a valid key and spends nothing.
      const attempt = await probeFetch(fetchFn, `${HIGGSFIELD_API}/estimate/meta/muse-video-2.0/text-to-video`, {
        method: 'POST', headers, body: JSON.stringify({ prompt: 'A paper lantern rises.', duration: 30, resolution: '720p', aspect_ratio: '9:16' }),
      });
      if ('unreachable' in attempt) return buildResult(service, startedAt, { ok: false, status: 'unreachable', message: 'Could not reach Higgsfield within 10s.' });
      if (!attempt.response.ok) return mapHttpFailure(service, 'Higgsfield', startedAt, attempt.response.status);
      return buildResult(service, startedAt, { ok: true, status: 'connected', accountLabel: 'Key accepted', message: 'Connected to Higgsfield. The balance is shown at console.higgsfield.ai.' });
    }

    case 'fal': {
      const key = getCredential('fal');
      if (!key) return buildResult(service, startedAt, { ok: false, status: 'missing_credentials', message: 'Add a fal.ai key to test connectivity.' });
      const attempt = await probeFetch(fetchFn, 'https://api.fal.ai/v1/models/pricing?endpoint_id=meta/muse-video-2/text-to-video', { method: 'GET', headers: { Authorization: `Key ${key}` } });
      if ('unreachable' in attempt) return buildResult(service, startedAt, { ok: false, status: 'unreachable', message: 'Could not reach fal.ai within 10s.' });
      if (!attempt.response.ok) return mapHttpFailure(service, 'fal.ai', startedAt, attempt.response.status);
      return buildResult(service, startedAt, { ok: true, status: 'connected', accountLabel: 'Key accepted', message: 'Connected to fal.ai. The balance is shown at fal.ai/dashboard/billing.' });
    }

    case 'openart': {
      try {
        const account = await openArtJson<{ credits?: unknown }>(runOpenArt, ['account']);
        const credits = typeof account.credits === 'number' ? account.credits : null;
        if (credits !== null && credits <= 0) return buildResult(service, startedAt, { ok: false, status: 'no_quota', accountLabel: '0 credits', message: 'OpenArt is signed in, but has no credits left.' });
        return buildResult(service, startedAt, {
          ok: true, status: 'connected', accountLabel: credits === null ? 'Signed in' : `${credits.toLocaleString()} credits`,
          message: credits === null ? 'Connected to OpenArt.' : `Connected to OpenArt (${credits.toLocaleString()} credits available).`,
        });
      } catch (err) {
        const setup = isProviderError(err) && err.statusCode === 503;
        return buildResult(service, startedAt, { ok: false, status: setup ? 'missing_credentials' : 'unreachable', message: isProviderError(err) ? err.message : 'OpenArt did not answer.' });
      }
    }

    case 'youtube': {
      const hasAll =
        Boolean(getCredential('youtubeClientId')) &&
        Boolean(getCredential('youtubeClientSecret')) &&
        Boolean(getCredential('youtubeRefreshToken'));
      if (!hasAll) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message: 'Save YouTube Client ID, Client Secret, and Refresh Token first.',
        });
      }
      let accessToken: string;
      try {
        ({ accessToken } = await exchangeYouTubeAccessToken(fetchFn));
      } catch (err) {
        const status = (err as { statusCode?: number })?.statusCode;
        return buildResult(service, startedAt, {
          ok: false,
          status: status === 401 ? 'auth_failed' : status === 502 ? 'unreachable' : 'error',
          message: err instanceof Error ? err.message : 'YouTube OAuth token refresh failed.',
        });
      }
      const attempt = await probeFetch(
        fetchFn,
        'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
        { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if ('unreachable' in attempt) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'unreachable',
          message: 'OAuth token refreshed, but YouTube Data API was unreachable.',
        });
      }
      if (!attempt.response.ok) return mapHttpFailure(service, 'YouTube Data API', startedAt, attempt.response.status);
      const data = await safeJson<{ items?: Array<{ snippet?: { title?: string; customUrl?: string } }> }>(attempt.response);
      const channel = data?.items?.[0]?.snippet;
      const channelName = channel?.title?.trim() || channel?.customUrl?.trim();
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: channelName || 'YouTube channel verified',
        message: channelName
          ? `Connected to YouTube channel "${channelName}".`
          : 'YouTube OAuth token verified (no default channel snippet returned).',
      });
    }

    case 'tiktok': {
      const hasAccess = Boolean(getCredential('tiktokAccessToken'));
      const hasRefresh =
        Boolean(getCredential('tiktokClientKey')) &&
        Boolean(getCredential('tiktokClientSecret')) &&
        Boolean(getCredential('tiktokRefreshToken'));
      if (!hasAccess && !hasRefresh) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message: 'Save a TikTok Access Token (or Client Key, Client Secret, and Refresh Token) first.',
        });
      }
      let tokenInfo: { accessToken: string; refreshed: boolean };
      try {
        tokenInfo = await resolveTikTokAccessToken(fetchFn, false);
      } catch (err) {
        const status = (err as { statusCode?: number })?.statusCode;
        return buildResult(service, startedAt, {
          ok: false,
          status: status === 401 ? 'auth_failed' : status === 502 ? 'unreachable' : 'error',
          message: err instanceof Error ? err.message : 'TikTok token exchange failed.',
        });
      }

      const queryCreator = (token: string) =>
        probeFetch(fetchFn, 'https://open.tiktokapis.com/v2/post/publish/creator_info/query/', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json; charset=UTF-8',
          },
          body: '{}',
        });

      let attempt = await queryCreator(tokenInfo.accessToken);
      if (!('unreachable' in attempt) && attempt.response.status === 401 && !tokenInfo.refreshed && hasRefresh) {
        try {
          tokenInfo = await resolveTikTokAccessToken(fetchFn, true);
          attempt = await queryCreator(tokenInfo.accessToken);
        } catch {
          return buildResult(service, startedAt, {
            ok: false,
            status: 'auth_failed',
            message: 'TikTok access token expired and refresh failed. Re-authorize in Admin.',
          });
        }
      }

      if ('unreachable' in attempt) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'unreachable',
          message: 'Could not reach TikTok Content Posting API within 10s.',
        });
      }
      if (!attempt.response.ok) return mapHttpFailure(service, 'TikTok', startedAt, attempt.response.status);
      const data = await safeJson<{
        data?: { creator_nickname?: string; creator_username?: string; max_video_post_duration_sec?: number };
        error?: { code?: string };
      }>(attempt.response);
      if (data?.error?.code && data.error.code !== 'ok') {
        return buildResult(service, startedAt, {
          ok: false,
          status: data.error.code === 'access_token_invalid' ? 'auth_failed' : 'error',
          message: `TikTok returned error code "${data.error.code}".`,
        });
      }
      const handle = data?.data?.creator_username
        ? `@${data.data.creator_username.replace(/^@/, '')}`
        : data?.data?.creator_nickname?.trim();
      const maxDur = data?.data?.max_video_post_duration_sec;
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: handle || 'TikTok creator verified',
        message: handle
          ? `Connected to TikTok creator ${handle}${maxDur ? ` (max ${maxDur}s upload)` : ''}.`
          : 'Connected to TikTok Content Posting API.',
      });
    }

    case 'instagram': {
      const token = getCredential('instagramAccessToken');
      const config = getPublishingConfig();
      const igUserId = config.instagramUserId.trim();
      const version = config.metaGraphVersion || 'v21.0';
      if (!token || !NUMERIC_ID_RE.test(igUserId)) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message: 'Save an Instagram Graph Access Token and numeric Professional Account ID first.',
        });
      }
      const attempt = await probeFetch(
        fetchFn,
        `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(igUserId)}?fields=id,username,account_type`,
        { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      );
      if ('unreachable' in attempt) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'unreachable',
          message: 'Could not reach Meta Graph API within 10s.',
        });
      }
      if (!attempt.response.ok) return mapHttpFailure(service, 'Instagram Graph API', startedAt, attempt.response.status);
      const data = await safeJson<{ username?: string; account_type?: string }>(attempt.response);
      const handle = data?.username ? `@${data.username.replace(/^@/, '')}` : `IG ${igUserId}`;
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: handle,
        message: `Connected to Instagram Professional account ${handle}${data?.account_type ? ` (${data.account_type})` : ''}.`,
      });
    }

    case 'facebook': {
      const token = getCredential('facebookPageAccessToken');
      const config = getPublishingConfig();
      const pageId = config.facebookPageId.trim();
      const version = config.metaGraphVersion || 'v21.0';
      if (!token || !NUMERIC_ID_RE.test(pageId)) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message: 'Save a Facebook Page Access Token and numeric Page ID first.',
        });
      }
      const attempt = await probeFetch(
        fetchFn,
        `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(pageId)}?fields=id,name`,
        { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      );
      if ('unreachable' in attempt) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'unreachable',
          message: 'Could not reach Meta Graph API within 10s.',
        });
      }
      if (!attempt.response.ok) return mapHttpFailure(service, 'Facebook Graph API', startedAt, attempt.response.status);
      const data = await safeJson<{ name?: string }>(attempt.response);
      const pageName = data?.name?.trim() || `Page ${pageId}`;
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: pageName,
        message: `Connected to Facebook Page "${pageName}".`,
      });
    }

    case 'google-calendar': {
      const clientId = getCredential('googleCalendarClientId');
      const clientSecret = getCredential('googleCalendarClientSecret');
      if (!clientId || !clientSecret) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message: 'Add both Google Calendar OAuth Client ID and Client Secret to enable Google Calendar sign-in.',
        });
      }
      const attempt = await probeFetch(fetchFn, 'https://accounts.google.com/.well-known/openid-configuration', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if ('unreachable' in attempt) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'unreachable',
          message: 'Could not reach Google OAuth endpoints within 10s.',
        });
      }
      if (!attempt.response.ok) return mapHttpFailure(service, 'Google OAuth', startedAt, attempt.response.status);
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: clientId.endsWith('.apps.googleusercontent.com') ? 'Google OAuth ready' : 'OAuth configured',
        message: 'Google Calendar OAuth app credentials are saved and Google OAuth endpoints are reachable.',
      });
    }

    case 'outlook-calendar': {
      const clientId = getCredential('outlookClientId');
      const clientSecret = getCredential('outlookClientSecret');
      const tenant = getSchedulingConfig().outlookTenantId || 'common';
      if (!clientId || !clientSecret) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message: 'Add both Microsoft Outlook Application (Client) ID and Client Secret to enable Outlook Calendar sign-in.',
        });
      }
      const attempt = await probeFetch(
        fetchFn,
        `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/v2.0/.well-known/openid-configuration`,
        { method: 'GET', headers: { Accept: 'application/json' } },
      );
      if ('unreachable' in attempt) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'unreachable',
          message: 'Could not reach Microsoft Identity platform within 10s.',
        });
      }
      if (!attempt.response.ok) return mapHttpFailure(service, `Microsoft Identity (${tenant})`, startedAt, attempt.response.status);
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: `Tenant: ${tenant}`,
        message: `Microsoft Outlook OAuth credentials are saved and tenant "${tenant}" discovery succeeded.`,
      });
    }

    case 'mcp': {
      const token = getCredential('mcp');
      if (!token) {
        return buildResult(service, startedAt, {
          ok: false,
          status: 'missing_credentials',
          message: 'No MCP access token configured — /api/mcp currently rejects all external tool calls.',
        });
      }
      return buildResult(service, startedAt, {
        ok: true,
        status: 'connected',
        accountLabel: '/api/mcp protected',
        message: 'MCP Bearer token is configured and active on /api/mcp.',
      });
    }
  }
}

export async function checkMultipleServices(
  services: ServiceCheckId[],
  fetchFn: FetchLike = fetch,
): Promise<ServiceConnectivityResult[]> {
  const unique = Array.from(new Set(services.filter(isServiceCheckId)));
  return Promise.all(unique.map((service) => checkServiceConnectivity(service, fetchFn)));
}
