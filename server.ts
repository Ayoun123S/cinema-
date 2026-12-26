import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  BUILT_IN_SHORTS,
  OUTFIT_PALETTE,
  type BuiltInShortId,
  type ChatMessage,
  type CinemaPlaybackState,
  type EmoteType,
  type PlayerState,
  type ScreenSourceMode,
} from './shared/types.ts';
import {
  SPAWN_POINT,
  SEAT_BY_ID,
  WORLD_BOUNDS,
  getGroundHeightAt,
  getZoneAt,
  resolvePlayerCollisions,
} from './shared/world.ts';
import { fetchTopClipsForYear, getSnapshotClips, sanitizeChannelSlug } from './server/kickService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const ALLOWED_MEDIA_ORIGIN = 'https://clips.kick.com/';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_TTL_EMPTY_MS = 20 * 60 * 1000;
const MAX_CHAT_HISTORY = 45;
const CURRENT_YEAR = 2026;
const INTRO_TITLE_MS = 4200;
const FIRST_CLIP_MAX_SEC = 10;
const CLIP_MAX_SEC = 20;

interface ClientMeta {
  ws: WebSocket;
  playerId: string;
  roomCode: string;
}

interface RoomState {
  code: string;
  clients: Map<string, ClientMeta>;
  players: Map<string, PlayerState>;
  messages: ChatMessage[];
  playback: CinemaPlaybackState;
  lastActiveAt: number;
  clipsLoaded: boolean;
}

const rooms = new Map<string, RoomState>();

function generateRoomCode(): string {
  let code = '';
  for (let attempts = 0; attempts < 30; attempts++) {
    code = '';
    for (let i = 0; i < 6; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function normalizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Guest';
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 18);
  return cleaned || 'Guest';
}

function sanitizeColor(raw: unknown): { primary: string; accent: string } {
  if (typeof raw === 'string') {
    const found = OUTFIT_PALETTE.find((p) => p.primary.toLowerCase() === raw.toLowerCase());
    if (found) return { primary: found.primary, accent: found.accent };
  }
  const pick = OUTFIT_PALETTE[Math.floor(Math.random() * OUTFIT_PALETTE.length)];
  return { primary: pick.primary, accent: pick.accent };
}

function getCurrentElapsed(pb: CinemaPlaybackState, now = Date.now()): number {
  if (!pb.isPlaying) return pb.elapsedAtUpdate;
  return pb.elapsedAtUpdate + Math.max(0, (now - pb.updatedAt) / 1000);
}

function getCurrentDuration(pb: CinemaPlaybackState): number {
  if (pb.mode === 'kick') {
    const clip = pb.clips[pb.currentIndex];
    if (!clip) return CLIP_MAX_SEC;
    const raw = Math.max(2, clip.duration);
    const maxSec = pb.currentIndex === 0 ? FIRST_CLIP_MAX_SEC : CLIP_MAX_SEC;
    return Math.min(raw, maxSec);
  }
  const short = BUILT_IN_SHORTS.find((s) => s.id === pb.shortId);
  return short ? short.duration : 90;
}

function createRoom(code: string): RoomState {
  const snapshot = getSnapshotClips();
  const room: RoomState = {
    code,
    clients: new Map(),
    players: new Map(),
    messages: [],
    playback: {
      mode: 'kick',
      channel: 'sliker',
      year: CURRENT_YEAR,
      clips: snapshot,
      currentIndex: 0,
      shortId: 'midnight-express',
      isPlaying: false,
      elapsedAtUpdate: 0,
      updatedAt: Date.now(),
      lightsDimmed: false,
      autoAdvance: true,
      awaitingEntryStart: true,
      introTitleUntil: 0,
      movieEnded: false,
      isLoadingClips: true,
      clipError: null,
    },
    lastActiveAt: Date.now(),
    clipsLoaded: false,
  };
  rooms.set(code, room);

  // Immediately refresh live 2026 Sliker clips from Kick in the background
  void loadRoomKickClips(room, 'sliker', CURRENT_YEAR, false);
  return room;
}

async function loadRoomKickClips(
  room: RoomState,
  channelInput: string,
  year = CURRENT_YEAR,
  resetToStart = true
): Promise<void> {
  const channel = sanitizeChannelSlug(channelInput);
  room.playback.isLoadingClips = true;
  room.playback.clipError = null;
  broadcastPlayback(room);

  try {
    const clips = await fetchTopClipsForYear(channel, year, 60);
    if (!rooms.has(room.code)) return;

    if (clips.length === 0) {
      room.playback.isLoadingClips = false;
      room.playback.clipError = `No ${year} clips found for "${channel}" on Kick.`;
      broadcastPlayback(room);
      return;
    }

    const prevId = room.playback.clips[room.playback.currentIndex]?.id;
    room.playback.channel = channel;
    room.playback.year = year;
    room.playback.clips = clips;
    room.playback.mode = 'kick';
    room.playback.isLoadingClips = false;
    room.playback.clipError = null;
    room.clipsLoaded = true;

    if (resetToStart) {
      room.playback.currentIndex = 0;
      room.playback.movieEnded = false;
      room.playback.elapsedAtUpdate = 0;
      room.playback.updatedAt = Date.now();
      room.playback.isPlaying = !room.playback.awaitingEntryStart;
    } else if (prevId) {
      const matchIdx = clips.findIndex((c) => c.id === prevId);
      if (matchIdx >= 0) {
        room.playback.currentIndex = matchIdx;
      }
    }
    broadcastPlayback(room);
  } catch {
    if (!rooms.has(room.code)) return;
    room.playback.isLoadingClips = false;
    room.playback.clipError = 'Could not reach Kick right now. Playing saved highlights.';
    broadcastPlayback(room);
  }
}

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcast(room: RoomState, payload: unknown, exceptPlayerId?: string): void {
  const data = JSON.stringify(payload);
  for (const [id, client] of room.clients) {
    if (exceptPlayerId && id === exceptPlayerId) continue;
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(data);
    }
  }
}

function broadcastPlayback(room: RoomState): void {
  broadcast(room, {
    type: 'playback:update',
    playback: room.playback,
    serverNow: Date.now(),
  });
}

function advanceRoomClip(room: RoomState, delta: number): void {
  const pb = room.playback;
  if (pb.mode === 'kick' && pb.clips.length > 0) {
    // Once the final clip finishes, show the end credits card & bring the house lights back up!
    if (delta > 0 && pb.currentIndex >= pb.clips.length - 1) {
      pb.movieEnded = true;
      pb.isPlaying = false;
      pb.lightsDimmed = false;
      pb.elapsedAtUpdate = 0;
      pb.updatedAt = Date.now();
      broadcastPlayback(room);
      return;
    }
    pb.movieEnded = false;
    pb.currentIndex = (pb.currentIndex + delta + pb.clips.length) % pb.clips.length;
    pb.elapsedAtUpdate = 0;
    pb.updatedAt = Date.now();
    pb.isPlaying = true;
    broadcastPlayback(room);
  } else if (pb.mode === 'shorts') {
    const idx = BUILT_IN_SHORTS.findIndex((s) => s.id === pb.shortId);
    const nextIdx = (idx + delta + BUILT_IN_SHORTS.length) % BUILT_IN_SHORTS.length;
    pb.shortId = BUILT_IN_SHORTS[nextIdx].id;
    pb.elapsedAtUpdate = 0;
    pb.updatedAt = Date.now();
    pb.isPlaying = true;
    broadcastPlayback(room);
  }
}

// Authoritative reel auto-advance ticker (movie marathon mode) & empty room cleanup
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.clients.size === 0) {
      if (now - room.lastActiveAt > ROOM_TTL_EMPTY_MS) {
        rooms.delete(code);
      }
      continue;
    }

    const pb = room.playback;
    if (pb.isPlaying && pb.autoAdvance) {
      const duration = getCurrentDuration(pb);
      const elapsed = getCurrentElapsed(pb, now);
      // Slight 1.5s cushion after nominal duration so clients finish naturally
      if (elapsed >= duration + 1.5) {
        advanceRoomClip(room, 1);
      }
    }
  }
}, 1000);

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));

app.get('/api/rooms', (_req, res) => {
  let viewers = 0;
  for (const room of rooms.values()) viewers += room.clients.size;
  res.json({ activeRooms: rooms.size, totalViewers: viewers });
});

app.get('/api/kick-clips', async (req, res) => {
  const channel = sanitizeChannelSlug(typeof req.query.channel === 'string' ? req.query.channel : 'sliker');
  const yearParam = typeof req.query.year === 'string' ? Number(req.query.year) : CURRENT_YEAR;
  const year = Number.isFinite(yearParam) ? yearParam : CURRENT_YEAR;
  const clips = await fetchTopClipsForYear(channel, year, 60);
  res.json({ channel, year, clips });
});

/**
 * Strict CORS-safe proxy exclusively for Kick clip playlists (.m3u8),
 * transport segments (.ts), and clip thumbnails (.webp/.png/.jpg) so WebGL
 * THREE.VideoTexture can render them without CORS canvas tainting.
 */
const m3u8Cache = new Map<string, { body: string; expiresAt: number }>();

app.get('/api/hls-proxy', async (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  if (!rawUrl || !rawUrl.startsWith(ALLOWED_MEDIA_ORIGIN)) {
    res.status(400).json({ error: 'Only https://clips.kick.com/ URLs are permitted.' });
    return;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    res.status(400).json({ error: 'Invalid URL.' });
    return;
  }

  if (parsed.protocol !== 'https:' || parsed.hostname !== 'clips.kick.com') {
    res.status(403).json({ error: 'Forbidden upstream host.' });
    return;
  }

  const normalizedUrl = parsed.toString();
  const pathname = parsed.pathname.toLowerCase();

  // Serve cached rewritten playlists instantly (Kick clip playlists are immutable)
  if (pathname.endsWith('.m3u8')) {
    const cached = m3u8Cache.get(normalizedUrl);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.status(200).send(cached.body);
      return;
    }
  }

  const abortCtrl = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) abortCtrl.abort();
  });

  try {
    const upstreamHeaders: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (compatible; GrandMarquee/1.0)',
    };
    const range = req.headers.range;
    if (typeof range === 'string' && /^bytes=\d*-\d*$/.test(range)) {
      upstreamHeaders.Range = range;
    }

    const upstream = await fetch(normalizedUrl, {
      headers: upstreamHeaders,
      redirect: 'error',
      signal: abortCtrl.signal,
    });

    if (!upstream.ok && upstream.status !== 206) {
      res.status(upstream.status).end();
      return;
    }

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Range');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');

    if (pathname.endsWith('.m3u8')) {
      const text = await upstream.text();
      const base = new URL('.', parsed);
      const rewritten = text
        .split(/\r?\n/)
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) return line;
          try {
            const abs = new URL(trimmed, base).toString();
            if (!abs.startsWith(ALLOWED_MEDIA_ORIGIN)) return '';
            return `/api/hls-proxy?url=${encodeURIComponent(abs)}`;
          } catch {
            return '';
          }
        })
        .join('\n');

      if (m3u8Cache.size > 100) {
        const oldestKey = m3u8Cache.keys().next().value;
        if (oldestKey) m3u8Cache.delete(oldestKey);
      }
      m3u8Cache.set(normalizedUrl, { body: rewritten, expiresAt: Date.now() + 15 * 60 * 1000 });

      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.status(200).send(rewritten);
      return;
    }

    const contentType = upstream.headers.get('content-type');
    if (pathname.endsWith('.ts')) {
      res.setHeader('Content-Type', 'video/mp2t');
      res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    } else if (pathname.endsWith('.webp')) {
      res.setHeader('Content-Type', 'image/webp');
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else if (pathname.endsWith('.png')) {
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg')) {
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else {
      if (contentType) res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=600');
    }

    const contentLength = upstream.headers.get('content-length');
    const contentRange = upstream.headers.get('content-range');
    const acceptRanges = upstream.headers.get('accept-ranges');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    if (contentRange) res.setHeader('Content-Range', contentRange);
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);

    res.status(upstream.status);

    // Stream directly to client instead of buffering full 2MB+ segments in RAM
    if (upstream.body) {
      const nodeStream = Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream);
      nodeStream.on('error', () => {
        if (!res.writableEnded) res.destroy();
      });
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    if ((err as Error).name === 'AbortError') return;
    console.warn('[hls-proxy] Upstream error:', (err as Error).message);
    if (!res.headersSent) res.status(502).end();
    else res.end();
  }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  let meta: ClientMeta | null = null;

  ws.on('message', (raw) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = typeof msg.type === 'string' ? msg.type : '';

    if (type === 'room:join' || type === 'room:create') {
      if (meta) {
        cleanupClient(meta);
        meta = null;
      }

      const name = sanitizeName(msg.name);
      const { primary, accent } = sanitizeColor(msg.color);

      let room: RoomState | undefined;
      if (type === 'room:create') {
        const code = generateRoomCode();
        room = createRoom(code);
      } else {
        const code = normalizeRoomCode(msg.roomCode);
        if (!code) {
          sendJson(ws, { type: 'error', message: 'Please enter a valid room code.' });
          return;
        }
        room = rooms.get(code);
        if (!room) {
          // Friendly behavior: auto-open that room code so friends sharing links never hit a dead end
          room = createRoom(code);
        }
      }

      // Slight random scatter on the red carpet plaza outside the cinema so players never overlap
      const idx = room.players.size;
      const offsetX = idx === 0 ? 0 : ((idx % 5) - 2) * 1.35 + (Math.random() - 0.5) * 0.4;
      const offsetZ = idx === 0 ? 0 : Math.floor(idx / 5) * 1.5;
      const spawnX = Math.max(-4.5, Math.min(4.5, SPAWN_POINT.x + offsetX));
      const spawnZ = Math.min(28.5, SPAWN_POINT.z + offsetZ);

      const playerId = crypto.randomUUID();
      const player: PlayerState = {
        id: playerId,
        name,
        color: primary,
        accentColor: accent,
        x: spawnX,
        y: getGroundHeightAt(spawnX, spawnZ),
        z: spawnZ,
        yaw: SPAWN_POINT.yaw,
        isMoving: false,
        seatId: null,
        hasPopcorn: false,
        zone: getZoneAt(spawnX, spawnZ),
      };

      meta = { ws, playerId, roomCode: room.code };
      room.clients.set(playerId, meta);
      room.players.set(playerId, player);
      room.lastActiveAt = Date.now();

      sendJson(ws, {
        type: 'room:joined',
        roomCode: room.code,
        playerId,
        players: Array.from(room.players.values()),
        messages: room.messages,
        playback: room.playback,
        serverNow: Date.now(),
      });

      broadcast(room, { type: 'player:joined', player }, playerId);
      return;
    }

    if (!meta) return;
    const room = rooms.get(meta.roomCode);
    if (!room) return;
    const player = room.players.get(meta.playerId);
    if (!player) return;
    room.lastActiveAt = Date.now();

    if (type === 'player:move') {
      const rawX = Number(msg.x);
      const rawZ = Number(msg.z);
      const rawYaw = Number(msg.yaw);
      if (!Number.isFinite(rawX) || !Number.isFinite(rawZ) || !Number.isFinite(rawYaw)) return;

      const clampedX = Math.max(WORLD_BOUNDS.minX, Math.min(WORLD_BOUNDS.maxX, rawX));
      const clampedZ = Math.max(WORLD_BOUNDS.minZ, Math.min(WORLD_BOUNDS.maxZ, rawZ));
      const resolved = resolvePlayerCollisions(clampedX, clampedZ, 0.45);

      player.x = resolved.x;
      player.z = resolved.z;
      player.y = getGroundHeightAt(resolved.x, resolved.z);
      player.yaw = rawYaw;
      player.isMoving = Boolean(msg.isMoving);
      const prevZone = player.zone;
      player.zone = getZoneAt(resolved.x, resolved.z);
      if (player.seatId && player.isMoving) {
        player.seatId = null;
      }

      // Automatically turn off lights, show the "Sliker 2026" title, and start playing
      // once anyone enters the cinema auditorium room.
      if (
        room.playback.awaitingEntryStart &&
        prevZone !== 'auditorium' &&
        player.zone === 'auditorium'
      ) {
        const now = Date.now();
        room.playback.awaitingEntryStart = false;
        room.playback.movieEnded = false;
        room.playback.isPlaying = true;
        room.playback.lightsDimmed = true;
        room.playback.elapsedAtUpdate = 0;
        room.playback.introTitleUntil = now + INTRO_TITLE_MS;
        room.playback.updatedAt = now + INTRO_TITLE_MS;
        broadcastPlayback(room);
      }

      broadcast(
        room,
        {
          type: 'player:moved',
          id: player.id,
          x: player.x,
          y: player.y,
          z: player.z,
          yaw: player.yaw,
          isMoving: player.isMoving,
          seatId: player.seatId,
          zone: player.zone,
        },
        player.id
      );
      return;
    }

    if (type === 'player:sit') {
      const seatId = typeof msg.seatId === 'string' ? msg.seatId : '';
      const seat = SEAT_BY_ID.get(seatId);
      if (!seat) return;

      // Reject if another player occupies the seat
      for (const other of room.players.values()) {
        if (other.id !== player.id && other.seatId === seat.id) {
          sendJson(ws, { type: 'seat:denied', seatId: seat.id });
          return;
        }
      }

      player.seatId = seat.id;
      player.x = seat.x;
      player.y = seat.floorY;
      player.z = seat.z;
      player.yaw = seat.facingYaw;
      player.isMoving = false;
      player.zone = 'auditorium';

      broadcast(room, {
        type: 'player:moved',
        id: player.id,
        x: player.x,
        y: player.y,
        z: player.z,
        yaw: player.yaw,
        isMoving: false,
        seatId: player.seatId,
        zone: player.zone,
      });
      return;
    }

    if (type === 'player:stand') {
      if (!player.seatId) return;
      const seat = SEAT_BY_ID.get(player.seatId);
      player.seatId = null;
      if (seat) {
        player.z = seat.z + 0.85;
        player.y = getGroundHeightAt(player.x, player.z);
      }
      broadcast(room, {
        type: 'player:moved',
        id: player.id,
        x: player.x,
        y: player.y,
        z: player.z,
        yaw: player.yaw,
        isMoving: false,
        seatId: null,
        zone: player.zone,
      });
      return;
    }

    if (type === 'player:popcorn') {
      player.hasPopcorn = true;
      broadcast(room, {
        type: 'player:popcorn',
        id: player.id,
        hasPopcorn: true,
      });
      return;
    }

    if (type === 'player:emote') {
      const emote = msg.emote as EmoteType;
      if (!['wave', 'clap', 'cheer', 'popcorn'].includes(emote)) return;
      broadcast(room, {
        type: 'player:emote',
        id: player.id,
        emote,
      });
      return;
    }

    if (type === 'chat:send') {
      const text = typeof msg.text === 'string' ? msg.text.replace(/\s+/g, ' ').trim().slice(0, 180) : '';
      if (!text) return;
      const chatMsg: ChatMessage = {
        id: crypto.randomUUID(),
        playerId: player.id,
        playerName: player.name,
        playerColor: player.color,
        text,
        timestamp: Date.now(),
      };
      room.messages.push(chatMsg);
      if (room.messages.length > MAX_CHAT_HISTORY) {
        room.messages.splice(0, room.messages.length - MAX_CHAT_HISTORY);
      }
      broadcast(room, { type: 'chat:message', message: chatMsg });
      return;
    }

    if (type === 'playback:control') {
      const action = typeof msg.action === 'string' ? msg.action : '';
      const pb = room.playback;
      const now = Date.now();

      if (action === 'togglePlay') {
        if (pb.isPlaying) {
          pb.elapsedAtUpdate = getCurrentElapsed(pb, now);
          pb.isPlaying = false;
          pb.introTitleUntil = 0;
          pb.updatedAt = now;
        } else if (pb.awaitingEntryStart) {
          pb.awaitingEntryStart = false;
          pb.isPlaying = true;
          pb.lightsDimmed = true;
          pb.elapsedAtUpdate = 0;
          pb.introTitleUntil = now + INTRO_TITLE_MS;
          pb.updatedAt = now + INTRO_TITLE_MS;
        } else {
          pb.isPlaying = true;
          pb.lightsDimmed = true;
          pb.updatedAt = now;
        }
        broadcastPlayback(room);
      } else if (action === 'next') {
        pb.awaitingEntryStart = false;
        advanceRoomClip(room, 1);
      } else if (action === 'prev') {
        pb.awaitingEntryStart = false;
        advanceRoomClip(room, -1);
      } else if (action === 'selectClip') {
        const idx = Number(msg.index);
        if (Number.isInteger(idx) && idx >= 0 && idx < pb.clips.length) {
          pb.awaitingEntryStart = false;
          pb.mode = 'kick';
          pb.currentIndex = idx;
          pb.elapsedAtUpdate = 0;
          pb.updatedAt = now;
          pb.isPlaying = true;
          pb.lightsDimmed = true;
          broadcastPlayback(room);
        }
      } else if (action === 'selectShort') {
        const shortId = msg.shortId as BuiltInShortId;
        if (BUILT_IN_SHORTS.some((s) => s.id === shortId)) {
          pb.awaitingEntryStart = false;
          pb.mode = 'shorts';
          pb.shortId = shortId;
          pb.elapsedAtUpdate = 0;
          pb.updatedAt = now;
          pb.isPlaying = true;
          pb.lightsDimmed = true;
          broadcastPlayback(room);
        }
      } else if (action === 'setMode') {
        const mode = msg.mode as ScreenSourceMode;
        if (mode === 'kick' || mode === 'shorts') {
          pb.awaitingEntryStart = false;
          pb.mode = mode;
          pb.elapsedAtUpdate = 0;
          pb.updatedAt = now;
          pb.isPlaying = true;
          broadcastPlayback(room);
        }
      } else if (action === 'seek') {
        const seconds = Number(msg.seconds);
        const dur = getCurrentDuration(pb);
        if (Number.isFinite(seconds)) {
          pb.elapsedAtUpdate = Math.max(0, Math.min(dur - 0.5, seconds));
          pb.updatedAt = now;
          broadcastPlayback(room);
        }
      } else if (action === 'toggleLights') {
        pb.lightsDimmed = !pb.lightsDimmed;
        broadcastPlayback(room);
      } else if (action === 'loadChannel') {
        const channel = sanitizeChannelSlug(typeof msg.channel === 'string' ? msg.channel : 'sliker');
        const yearNum = typeof msg.year === 'number' ? msg.year : CURRENT_YEAR;
        void loadRoomKickClips(room, channel, yearNum, true);
      } else if (action === 'clipEnded') {
        const clipId = typeof msg.clipId === 'string' ? msg.clipId : '';
        const currentClip = pb.clips[pb.currentIndex];
        // Guard so multiple viewers reporting end at once only advance once
        if (pb.mode === 'kick' && pb.autoAdvance && currentClip && currentClip.id === clipId) {
          const elapsed = getCurrentElapsed(pb, now);
          if (elapsed > 1.5) {
            advanceRoomClip(room, 1);
          }
        }
      }
    }
  });

  ws.on('close', () => {
    if (meta) {
      cleanupClient(meta);
      meta = null;
    }
  });

  ws.on('error', () => {
    if (meta) {
      cleanupClient(meta);
      meta = null;
    }
  });
});

function cleanupClient(meta: ClientMeta): void {
  const room = rooms.get(meta.roomCode);
  if (!room) return;
  room.clients.delete(meta.playerId);
  room.players.delete(meta.playerId);
  room.lastActiveAt = Date.now();
  broadcast(room, { type: 'player:left', id: meta.playerId });
}

async function start(): Promise<void> {
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const srcAssets = path.resolve(__dirname, 'src/assets');
    if (fs.existsSync(srcAssets)) {
      app.use('/src/assets', express.static(srcAssets));
    }
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Grand Marquee listening on http://0.0.0.0:${PORT}`);
    void fetchTopClipsForYear('sliker', CURRENT_YEAR, 60);
  });
}

void start();
