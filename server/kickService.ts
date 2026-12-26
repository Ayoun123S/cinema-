import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { CinemaClip } from '../shared/types.ts';

const execFileAsync = promisify(execFile);

const CACHE_TTL_MS = 30 * 60 * 1000;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

interface CacheEntry {
  fetchedAt: number;
  clips: CinemaClip[];
}

interface RawKickClip {
  id?: string;
  title?: string;
  clip_url?: string;
  video_url?: string;
  thumbnail_url?: string;
  views?: number;
  view_count?: number;
  duration?: number;
  created_at?: string;
  category?: { name?: string };
  creator?: { username?: string };
  channel?: { username?: string; slug?: string };
}

interface RawKickResponse {
  clips?: RawKickClip[];
  nextCursor?: string | null;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<CinemaClip[]>>();

const SLUG_RE = /^[a-zA-Z0-9_-]{2,40}$/;
const EXCLUDED_TITLE_RE = /sli[ck]er\s*news/i;
const PRIORITY_CREATORS = new Set(['ayoub12h6']);

export function sanitizeChannelSlug(input: string | undefined): string {
  const cleaned = (input || 'sliker').trim().toLowerCase().replace(/^@/, '');
  return SLUG_RE.test(cleaned) ? cleaned : 'sliker';
}

export function buildProxyUrl(rawUrl: string): string {
  return `/api/hls-proxy?url=${encodeURIComponent(rawUrl)}`;
}

/**
 * Verified snapshot of Sliker's top 2026 clips retrieved directly from Kick's
 * public clips endpoint so the theater never starts empty if Kick temporarily
 * rate-limits an outbound request.
 */
const SLIKER_2026_SNAPSHOT: RawKickClip[] = [
  {
    id: 'clip_01KM6VHGYDPJTQMQFSPSTSFTDT',
    title: 'Manchester 2026',
    views: 2027,
    duration: 67,
    created_at: '2026-03-21T00:10:06.777265Z',
    clip_url: 'https://clips.kick.com/clips/2f/clip_01KM6VHGYDPJTQMQFSPSTSFTDT/playlist.m3u8',
    thumbnail_url: 'https://clips.kick.com/clips/2f/clip_01KM6VHGYDPJTQMQFSPSTSFTDT/thumbnail.webp',
    category: { name: 'IRL' },
    channel: { username: 'Sliker', slug: 'sliker' },
  },
  {
    id: 'clip_01KSE1MFC01HY7FHYSRFD9YSV1',
    title: 'T_T',
    views: 1087,
    duration: 31,
    created_at: '2026-05-24T22:31:44.684094Z',
    clip_url: 'https://clips.kick.com/clips/ac/clip_01KSE1MFC01HY7FHYSRFD9YSV1/playlist.m3u8',
    thumbnail_url: 'https://clips.kick.com/clips/ac/clip_01KSE1MFC01HY7FHYSRFD9YSV1/thumbnail.webp',
    category: { name: 'IRL' },
    channel: { username: 'Sliker', slug: 'sliker' },
  },
  {
    id: 'clip_01KHGKKY0W785QN3DM89XE56RS',
    title: 'dcc',
    views: 796,
    duration: 143,
    created_at: '2026-02-15T12:17:49.131922Z',
    clip_url: 'https://clips.kick.com/clips/b5/clip_01KHGKKY0W785QN3DM89XE56RS/playlist.m3u8',
    thumbnail_url: 'https://clips.kick.com/clips/b5/clip_01KHGKKY0W785QN3DM89XE56RS/thumbnail.webp',
    category: { name: 'Minecraft' },
    channel: { username: 'Sliker', slug: 'sliker' },
  },
  {
    id: 'clip_01M25JG4MVSK895F8YH41CR9JN',
    title: 'New bot meta',
    views: 672,
    duration: 64,
    created_at: '2026-09-10T11:53:14.698788Z',
    clip_url: 'https://clips.kick.com/clips/12/clip_01M25JG4MVSK895F8YH41CR9JN/playlist.m3u8',
    thumbnail_url: 'https://clips.kick.com/clips/12/clip_01M25JG4MVSK895F8YH41CR9JN/thumbnail.webp',
    category: { name: 'Project Zomboid' },
    channel: { username: 'Sliker', slug: 'sliker' },
  },
  {
    id: 'clip_01KFKZF4T57G79YMHRST9Q3670',
    title: 'lmaooo good content',
    views: 617,
    duration: 24,
    created_at: '2026-01-22T23:09:08.363188Z',
    clip_url: 'https://clips.kick.com/clips/31/clip_01KFKZF4T57G79YMHRST9Q3670/playlist.m3u8',
    thumbnail_url: 'https://clips.kick.com/clips/31/clip_01KFKZF4T57G79YMHRST9Q3670/thumbnail.webp',
    category: { name: 'Just Chatting' },
    channel: { username: 'Sliker', slug: 'sliker' },
  },
  {
    id: 'clip_01M0P2KFZR89DKGEH89HHW746E',
    title: 'Sliker meets Alina rose',
    views: 602,
    duration: 31,
    created_at: '2026-08-23T01:09:54.470459Z',
    clip_url: 'https://clips.kick.com/clips/93/clip_01M0P2KFZR89DKGEH89HHW746E/playlist.m3u8',
    thumbnail_url: 'https://clips.kick.com/clips/93/clip_01M0P2KFZR89DKGEH89HHW746E/thumbnail.webp',
    category: { name: 'IRL' },
    channel: { username: 'Sliker', slug: 'sliker' },
  },
  {
    id: 'clip_01KYG18ZYA6SN8MZ22DP29Y6PV',
    title: 'Cheeseech999 hits massive jackpot win',
    views: 587,
    duration: 30,
    created_at: '2026-07-26T20:18:47.126354Z',
    clip_url: 'https://clips.kick.com/clips/94/clip_01KYG18ZYA6SN8MZ22DP29Y6PV/playlist.m3u8',
    thumbnail_url: 'https://clips.kick.com/clips/94/clip_01KYG18ZYA6SN8MZ22DP29Y6PV/thumbnail.webp',
    category: { name: 'Captured 2' },
    channel: { username: 'Sliker', slug: 'sliker' },
  },
  {
    id: 'clip_01KYG47WCE3655M8CW9PZBXH9Y',
    title: '$100K win on victory screen',
    views: 534,
    duration: 30,
    created_at: '2026-07-26T21:10:36.552208Z',
    clip_url: 'https://clips.kick.com/clips/4f/clip_01KYG47WCE3655M8CW9PZBXH9Y/playlist.m3u8',
    thumbnail_url: 'https://clips.kick.com/clips/4f/clip_01KYG47WCE3655M8CW9PZBXH9Y/thumbnail.webp',
    category: { name: 'Captured 2' },
    channel: { username: 'Sliker', slug: 'sliker' },
  },
];

function normalizeClip(raw: RawKickClip, fallbackChannel: string): CinemaClip | null {
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const stream = raw.clip_url || raw.video_url || '';
  if (!id || !stream.startsWith('https://clips.kick.com/')) return null;

  const duration = Number(raw.duration);
  if (!Number.isFinite(duration) || duration <= 2) return null;

  const views = Math.max(0, Number(raw.views ?? raw.view_count ?? 0) || 0);
  const channelSlug = raw.channel?.slug || fallbackChannel;
  const thumb = raw.thumbnail_url && raw.thumbnail_url.startsWith('https://clips.kick.com/')
    ? buildProxyUrl(raw.thumbnail_url)
    : '';

  return {
    id,
    title: (raw.title || 'Untitled Clip').trim().slice(0, 90),
    views,
    duration: Math.min(300, Math.round(duration)),
    createdAt: raw.created_at || '',
    category: raw.category?.name || 'Just Chatting',
    creator: raw.creator?.username || channelSlug,
    channel: raw.channel?.username || channelSlug,
    sourceUrl: buildProxyUrl(stream),
    thumbUrl: thumb,
    kickPageUrl: `https://kick.com/${encodeURIComponent(channelSlug)}/clips/${encodeURIComponent(id)}`,
  };
}

async function curlJson(url: string): Promise<RawKickResponse> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { stdout } = await execFileAsync(
        'curl',
        [
          '-sS',
          '-m',
          '9',
          '-A',
          USER_AGENT,
          '-H',
          'Accept: application/json',
          url,
        ],
        { maxBuffer: 8 * 1024 * 1024 }
      );
      return JSON.parse(stdout) as RawKickResponse;
    } catch (err) {
      if (attempt === 1) throw err;
      await new Promise((r) => setTimeout(r, 350));
    }
  }
  return {};
}

export async function fetchTopClipsForYear(
  rawChannel = 'sliker',
  year = new Date().getFullYear(),
  maxClips = 60
): Promise<CinemaClip[]> {
  const channel = sanitizeChannelSlug(rawChannel);
  const safeYear = Number.isFinite(year) && year >= 2022 && year <= 2030 ? year : new Date().getFullYear();
  const cacheKey = `${channel}:${safeYear}:${maxClips}`;

  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS && cached.clips.length > 0) {
    return cached.clips;
  }

  const existingPromise = inFlight.get(cacheKey);
  if (existingPromise) return existingPromise;

  const work = (async (): Promise<CinemaClip[]> => {
    const yearPrefix = `${safeYear}-`;
    const byId = new Map<string, CinemaClip>();
    const priorityById = new Map<string, CinemaClip>();

    try {
      for (const sort of ['view', 'date'] as const) {
        let cursor: string | null = null;
        // Scan deeper on Sliker's channel to catch every clip created by priority clippers (ayoub12h6)
        const pageLimit = channel === 'sliker' ? (sort === 'view' ? 55 : 15) : (sort === 'view' ? 12 : 8);
        for (let page = 0; page < pageLimit; page++) {
          const apiUrl =
            `https://kick.com/api/v2/channels/${encodeURIComponent(channel)}/clips?sort=${sort}&time=all` +
            (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
          const data = await curlJson(apiUrl);
          const list = Array.isArray(data.clips) ? data.clips : [];
          if (list.length === 0) break;

          for (const item of list) {
            if (!item.created_at || !item.created_at.startsWith(yearPrefix)) continue;
            if (EXCLUDED_TITLE_RE.test(item.title || '')) continue;
            const creatorLower = (item.creator?.username || '').trim().toLowerCase();
            const isPriority = channel === 'sliker' && PRIORITY_CREATORS.has(creatorLower);

            const norm = normalizeClip(item, channel);
            if (!norm) continue;
            if (isPriority && !priorityById.has(norm.id)) {
              priorityById.set(norm.id, norm);
            }
            if (!byId.has(norm.id)) {
              byId.set(norm.id, norm);
            }
          }

          if (!data.nextCursor) break;
          if (sort === 'view') {
            const lastViews = list[list.length - 1]?.views ?? list[list.length - 1]?.view_count ?? 9999;
            if (channel === 'sliker' && lastViews < 35) break;
            if (channel !== 'sliker' && byId.size >= maxClips * 2) break;
          }
          cursor = data.nextCursor;
        }
      }
    } catch (err) {
      console.warn(`[kickService] Live Kick fetch failed for ${channel}:`, (err as Error).message);
    }

    // Group all 2026 clips by month (YYYY-MM), take the top 3 from each month,
    // AND always include all 2026 clips clipped by priority clippers (Ayoub12h6).
    const CLIPS_PER_MONTH = 3;
    const byMonth = new Map<string, CinemaClip[]>();
    for (const clip of byId.values()) {
      const monthKey = clip.createdAt.slice(0, 7); // e.g. '2026-03'
      if (!monthKey || monthKey.length !== 7) continue;
      const bucket = byMonth.get(monthKey);
      if (bucket) bucket.push(clip);
      else byMonth.set(monthKey, [clip]);
    }

    const monthlyMerged: CinemaClip[] = [];
    const sortedMonths = Array.from(byMonth.keys()).sort();
    for (const monthKey of sortedMonths) {
      const bucket = byMonth.get(monthKey)!;
      bucket.sort((a, b) => {
        if (b.views !== a.views) return b.views - a.views;
        const aPrio = PRIORITY_CREATORS.has(a.creator.toLowerCase()) ? 1 : 0;
        const bPrio = PRIORITY_CREATORS.has(b.creator.toLowerCase()) ? 1 : 0;
        return bPrio - aPrio;
      });
      const picked = new Map<string, CinemaClip>();
      for (const clip of bucket.slice(0, CLIPS_PER_MONTH)) {
        picked.set(clip.id, clip);
      }
      for (const clip of bucket) {
        if (priorityById.has(clip.id)) picked.set(clip.id, clip);
      }
      const ordered = Array.from(picked.values()).sort((a, b) => b.views - a.views);
      monthlyMerged.push(...ordered);
    }

    let clips = monthlyMerged;

    if (clips.length === 0 && channel === 'sliker' && safeYear === 2026) {
      clips = SLIKER_2026_SNAPSHOT
        .filter((c) => !EXCLUDED_TITLE_RE.test(c.title || ''))
        .map((c) => normalizeClip(c, 'sliker'))
        .filter((c): c is CinemaClip => c !== null)
        .sort((a, b) => b.views - a.views);
    }

    if (clips.length > 0) {
      cache.set(cacheKey, { fetchedAt: Date.now(), clips });
    }
    return clips;
  })();

  inFlight.set(cacheKey, work);
  try {
    return await work;
  } finally {
    inFlight.delete(cacheKey);
  }
}

export function getSnapshotClips(): CinemaClip[] {
  return SLIKER_2026_SNAPSHOT
    .map((c) => normalizeClip(c, 'sliker'))
    .filter((c): c is CinemaClip => c !== null)
    .sort((a, b) => b.views - a.views);
}
