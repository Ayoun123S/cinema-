import Hls from 'hls.js';
import * as THREE from 'three';
import { BUILT_IN_SHORTS, type BuiltInShortId, type CinemaClip, type CinemaPlaybackState } from '../../shared/types.ts';

const IS_MOBILE_DEVICE =
  typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const SCREEN_W = IS_MOBILE_DEVICE ? 480 : 640;
const SCREEN_H = IS_MOBILE_DEVICE ? 270 : 360;

export interface FilmController {
  texture: THREE.CanvasTexture;
  getActiveTexture: () => THREE.Texture;
  setVolume: (volume: number, muted: boolean) => void;
  unlockAudio: () => void;
  syncState: (playback: CinemaPlaybackState, serverOffsetMs: number) => void;
  getCurrentVideoTime: () => { current: number; duration: number };
  update: (nowMs: number, elapsedSec: number) => void;
  onClipEnded: (cb: (clipId: string) => void) => void;
  dispose: () => void;
}

export function createFilmController(): FilmController {
  const canvas = document.createElement('canvas');
  canvas.width = SCREEN_W;
  canvas.height = SCREEN_H;
  const ctx = canvas.getContext('2d')!;

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;

  // Dual offscreen HTML5 video decks for instant, gapless A/B clip transitions

  interface VideoDeck {
    video: HTMLVideoElement;
    videoTexture: THREE.VideoTexture;
    hls: Hls | null;
    clipId: string | null;
    ready: boolean;
    error: boolean;
    reportedEndedId: string | null;
    initialSyncedId: string | null;
  }

  function createDeck(): VideoDeck {
    const v = document.createElement('video');
    v.crossOrigin = 'anonymous';
    v.playsInline = true;
    v.preload = 'auto';
    v.muted = true;
    v.volume = 0.7;

    const tex = new THREE.VideoTexture(v);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;

    const deck: VideoDeck = {
      video: v,
      videoTexture: tex,
      hls: null,
      clipId: null,
      ready: false,
      error: false,
      reportedEndedId: null,
      initialSyncedId: null,
    };

    v.addEventListener('loadedmetadata', () => {
      deck.ready = true;
      deck.error = false;
      if (deck === activeDeck && lastPlayback && lastPlayback.mode === 'kick') {
        const targetTime = computeTargetElapsed(lastPlayback, lastServerOffsetMs);
        if (
          Number.isFinite(v.duration) &&
          targetTime < v.duration - 0.5 &&
          Math.abs(v.currentTime - targetTime) > 2.5
        ) {
          try {
            v.currentTime = Math.max(0, targetTime);
          } catch {
            // ignore seek error before buffer ready
          }
        }
        const serverNow = Date.now() + lastServerOffsetMs;
        if (lastPlayback.isPlaying && !lastPlayback.awaitingEntryStart && lastPlayback.introTitleUntil <= serverNow) {
          void v.play().catch(() => {});
        }
      }
    });

    v.addEventListener('canplay', () => {
      deck.ready = true;
      deck.error = false;
    });

    v.addEventListener('ended', () => {
      if (deck !== activeDeck) return;
      if (deck.clipId && deck.clipId !== deck.reportedEndedId) {
        deck.reportedEndedId = deck.clipId;
        // Optimistically swap straight to the preloaded standby deck if ready so there is zero gap!
        endedCb?.(deck.clipId);
      }
    });

    v.addEventListener('error', () => {
      deck.error = true;
    });

    return deck;
  }

  let activeDeck = createDeck();
  let standbyDeck = createDeck();
  let useVideoTexture = false;
  let hasStartedMovie = false;

  let lastPlayback: CinemaPlaybackState | null = null;
  let lastServerOffsetMs = 0;
  let endedCb: ((clipId: string) => void) | null = null;
  let lastCanvasDrawMs = 0;
  let isMuted = true;
  let currentVolume = 0.7;
  let lastPlayAttemptMs = 0;

  function computeTargetElapsed(pb: CinemaPlaybackState, serverOffsetMs: number): number {
    if (!pb.isPlaying) return pb.elapsedAtUpdate;
    const serverNow = Date.now() + serverOffsetMs;
    return pb.elapsedAtUpdate + Math.max(0, (serverNow - pb.updatedAt) / 1000);
  }

  function destroyDeckHls(deck: VideoDeck): void {
    if (deck.hls) {
      deck.hls.destroy();
      deck.hls = null;
    }
  }

  function loadIntoDeck(deck: VideoDeck, clip: CinemaClip, isStandby: boolean): void {
    if (deck.clipId === clip.id) return;
    deck.clipId = clip.id;
    deck.reportedEndedId = null;
    deck.initialSyncedId = null;
    deck.ready = false;
    deck.error = false;

    destroyDeckHls(deck);
    deck.video.pause();
    deck.video.muted = isStandby ? true : isMuted;
    deck.video.volume = currentVolume;

    const url = clip.sourceUrl;
    if (Hls.isSupported() && url.includes('.m3u8')) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        startFragPrefetch: true,
        maxBufferLength: isStandby ? (IS_MOBILE_DEVICE ? 8 : 14) : (IS_MOBILE_DEVICE ? 20 : 32),
        maxMaxBufferLength: isStandby ? (IS_MOBILE_DEVICE ? 12 : 20) : (IS_MOBILE_DEVICE ? 36 : 60),
        backBufferLength: 6,
        maxBufferHole: 0.5,
        fragLoadingMaxRetry: 4,
        fragLoadingRetryDelay: 350,
        fragLoadingTimeOut: 20000,
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            hls.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else {
            deck.error = true;
          }
        }
      });
      deck.hls = hls;
      hls.loadSource(url);
      hls.attachMedia(deck.video);
    } else {
      deck.video.src = url;
      deck.video.load();
    }
  }

  function activateClip(clip: CinemaClip): void {
    if (activeDeck.clipId === clip.id) return;

    // Instant zero-gap swap if standby deck already preloaded this exact clip!
    if (standbyDeck.clipId === clip.id) {
      const oldActive = activeDeck;
      activeDeck = standbyDeck;
      standbyDeck = oldActive;

      // Silence old deck & rewind/reset it later for the next preload
      standbyDeck.video.pause();
      standbyDeck.video.muted = true;

      // Promote audio & ensure playback from frame 0 immediately
      activeDeck.video.muted = isMuted;
      activeDeck.video.volume = currentVolume;
      try {
        if (activeDeck.video.currentTime > 0.3) activeDeck.video.currentTime = 0;
      } catch {
        // ignore seek error before ready
      }
      return;
    }

    loadIntoDeck(activeDeck, clip, false);
  }

  function preloadNextClip(pb: CinemaPlaybackState): void {
    if (pb.mode !== 'kick' || pb.clips.length <= 1) return;
    if (!activeDeck.ready) return;
    const nextIdx = (pb.currentIndex + 1) % pb.clips.length;
    const nextClip = pb.clips[nextIdx];
    if (!nextClip || nextClip.id === activeDeck.clipId || nextClip.id === standbyDeck.clipId) return;
    loadIntoDeck(standbyDeck, nextClip, true);
  }

  function getHeroTitle(pb: CinemaPlaybackState): string {
    return pb.mode === 'kick'
      ? `${pb.channel.charAt(0).toUpperCase()}${pb.channel.slice(1)} ${pb.year}`
      : 'Feature Shorts';
  }

  function drawTitleOnlyFrame(title: string, alpha = 1, glowStrength = 0.18, scale = 1): void {
    // Pure cinema black backdrop
    ctx.fillStyle = '#040306';
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));

    // Soft golden theatrical spotlight behind title
    const rg = ctx.createRadialGradient(
      SCREEN_W / 2,
      SCREEN_H / 2,
      SCREEN_W * 0.03,
      SCREEN_W / 2,
      SCREEN_H / 2,
      SCREEN_W * 0.45
    );
    rg.addColorStop(0, `rgba(217, 164, 65, ${glowStrength})`);
    rg.addColorStop(0.55, 'rgba(140, 29, 44, 0.08)');
    rg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);

    // Centered hero title only
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.translate(SCREEN_W / 2, SCREEN_H / 2);
    ctx.scale(scale, scale);
    ctx.fillStyle = '#fff8ea';
    const fontSize = Math.round(SCREEN_W * 0.115);
    ctx.font = `700 ${fontSize}px Georgia, serif`;
    ctx.fillText(title, 0, 0);
    ctx.restore();
  }

  function drawWaitingCard(pb: CinemaPlaybackState, elapsedSec: number): void {
    const glow = 0.16 + Math.sin(elapsedSec * 1.6) * 0.04;
    drawTitleOnlyFrame(getHeroTitle(pb), 1, glow, 1);
  }

  function drawPremiereTitleCard(pb: CinemaPlaybackState, remainingMs: number): void {
    const totalMs = 4200;
    const progress = Math.max(0, Math.min(1, 1 - remainingMs / totalMs));
    // Fade in over 0..0.22, hold bright 0.22..0.78, fade out cleanly 0.78..1.0
    let alpha = 1;
    if (progress < 0.22) alpha = progress / 0.22;
    else if (progress > 0.78) alpha = (1 - progress) / 0.22;

    const scale = 0.96 + progress * 0.06;
    drawTitleOnlyFrame(getHeroTitle(pb), alpha, 0.22, scale);
  }

  function drawBlackFrame(): void {
    ctx.fillStyle = '#040306';
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  }

  function drawEndCreditsCard(elapsedSec: number): void {
    ctx.fillStyle = '#040306';
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);

    // Warm golden finale glow
    const pulse = 0.2 + Math.sin(elapsedSec * 1.4) * 0.04;
    const rg = ctx.createRadialGradient(
      SCREEN_W / 2,
      SCREEN_H / 2,
      SCREEN_W * 0.03,
      SCREEN_W / 2,
      SCREEN_H / 2,
      SCREEN_W * 0.5
    );
    rg.addColorStop(0, `rgba(217, 164, 65, ${pulse})`);
    rg.addColorStop(0.55, 'rgba(140, 29, 44, 0.09)');
    rg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = '#fff8ea';
    ctx.font = `700 ${Math.round(SCREEN_W * 0.068)}px Georgia, serif`;
    ctx.fillText('2026 was full of Cinema.', SCREEN_W / 2, SCREEN_H * 0.44);

    ctx.fillStyle = '#f2c973';
    ctx.font = `600 ${Math.round(SCREEN_W * 0.048)}px "DM Sans", sans-serif`;
    ctx.fillText('thank u sliker', SCREEN_W / 2, SCREEN_H * 0.6);
  }

  function drawBuiltInShort(shortId: BuiltInShortId, t: number): void {
    if (shortId === 'midnight-express') {
      const sky = ctx.createLinearGradient(0, 0, 0, SCREEN_H);
      sky.addColorStop(0, '#091224');
      sky.addColorStop(0.65, '#192a47');
      sky.addColorStop(1, '#0e1729');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);

      // Moon
      ctx.fillStyle = '#f9e7b7';
      ctx.beginPath();
      ctx.arc(490, 92, 42, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#101c34';
      ctx.beginPath();
      ctx.arc(506, 84, 38, 0, Math.PI * 2);
      ctx.fill();

      // Parallax mountains
      ctx.fillStyle = '#142038';
      ctx.beginPath();
      ctx.moveTo(0, 260);
      for (let x = 0; x <= SCREEN_W; x += 64) {
        const y = 175 + Math.sin(x * 0.015 + t * 0.25) * 44;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(SCREEN_W, SCREEN_H);
      ctx.lineTo(0, SCREEN_H);
      ctx.fill();

      // Viaduct bridge
      ctx.fillStyle = '#201e2b';
      ctx.fillRect(0, 240, SCREEN_W, 24);
      for (let i = 0; i < 6; i++) {
        const ax = ((i * 140 - t * 65) % (SCREEN_W + 140) + (SCREEN_W + 140)) % (SCREEN_W + 140) - 70;
        ctx.fillStyle = '#15141e';
        ctx.fillRect(ax, 264, 30, 96);
      }

      // Express train with warm headlight beam
      const trainX = ((t * 110) % (SCREEN_W + 340)) - 170;
      const beam = ctx.createLinearGradient(trainX + 150, 215, trainX + 360, 235);
      beam.addColorStop(0, 'rgba(255, 224, 140, 0.55)');
      beam.addColorStop(1, 'rgba(255, 224, 140, 0)');
      ctx.fillStyle = beam;
      ctx.beginPath();
      ctx.moveTo(trainX + 140, 212);
      ctx.lineTo(trainX + 360, 175);
      ctx.lineTo(trainX + 360, 260);
      ctx.lineTo(trainX + 140, 226);
      ctx.fill();

      ctx.fillStyle = '#0e0d12';
      ctx.fillRect(trainX, 200, 145, 42);
      ctx.fillRect(trainX - 105, 208, 95, 34);
      ctx.fillStyle = '#f2c15a';
      for (let w = 0; w < 5; w++) {
        ctx.fillRect(trainX - 96 + w * 18, 216, 11, 10);
      }

      // Rain streaks
      ctx.strokeStyle = 'rgba(180, 210, 255, 0.22)';
      ctx.lineWidth = 1.5;
      for (let i = 0; i < 40; i++) {
        const rx = ((i * 73 + t * 180) % SCREEN_W);
        const ry = ((i * 41 + t * 420) % SCREEN_H);
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx - 8, ry + 22);
        ctx.stroke();
      }
    } else if (shortId === 'cosmos-drift') {
      const g = ctx.createLinearGradient(0, 0, SCREEN_W, SCREEN_H);
      g.addColorStop(0, '#07081c');
      g.addColorStop(0.5, '#132042');
      g.addColorStop(1, '#091521');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);

      // Nebula haze
      const nb = ctx.createRadialGradient(220, 190, 20, 220, 190, 240);
      nb.addColorStop(0, 'rgba(60, 190, 185, 0.35)');
      nb.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = nb;
      ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);

      // Starfield drift
      for (let i = 0; i < 90; i++) {
        const sx = ((i * 97 - t * (12 + (i % 4) * 14)) % SCREEN_W + SCREEN_W) % SCREEN_W;
        const sy = (i * 53) % SCREEN_H;
        const sz = (i % 3) + 1;
        ctx.fillStyle = i % 5 === 0 ? '#ffdca0' : '#dce8ff';
        ctx.fillRect(sx, sy, sz, sz);
      }

      // Ringed planet
      const px = 340;
      const py = 175 + Math.sin(t * 0.4) * 10;
      const pg = ctx.createRadialGradient(px - 24, py - 24, 15, px, py, 92);
      pg.addColorStop(0, '#f2bd77');
      pg.addColorStop(0.6, '#b8682e');
      pg.addColorStop(1, '#3b1e16');
      ctx.fillStyle = pg;
      ctx.beginPath();
      ctx.arc(px, py, 82, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(245, 215, 160, 0.65)';
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.ellipse(px, py, 165, 34, -0.22, 0, Math.PI * 2);
      ctx.stroke();

      // Gliding starship silhouette
      const sx = 120 + Math.sin(t * 0.7) * 55;
      const sy = 215 + Math.cos(t * 0.9) * 18;
      ctx.fillStyle = '#0f1726';
      ctx.beginPath();
      ctx.moveTo(sx + 60, sy);
      ctx.lineTo(sx - 40, sy - 16);
      ctx.lineTo(sx - 25, sy);
      ctx.lineTo(sx - 40, sy + 16);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#5eead4';
      ctx.fillRect(sx - 48, sy - 3, 18, 6);
    } else if (shortId === 'sunset-boulevard') {
      const g = ctx.createLinearGradient(0, 0, 0, 230);
      g.addColorStop(0, '#4a245c');
      g.addColorStop(0.45, '#d96959');
      g.addColorStop(1, '#f7c16a');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, SCREEN_W, 230);

      // Sun
      ctx.fillStyle = '#fff0b8';
      ctx.beginPath();
      ctx.arc(320, 182, 54, 0, Math.PI * 2);
      ctx.fill();

      // Shimmering ocean
      const og = ctx.createLinearGradient(0, 230, 0, SCREEN_H);
      og.addColorStop(0, '#e38754');
      og.addColorStop(1, '#261f3d');
      ctx.fillStyle = og;
      ctx.fillRect(0, 230, SCREEN_W, SCREEN_H - 230);

      for (let i = 0; i < 18; i++) {
        const y = 236 + i * 7;
        const w = 130 - i * 4 + Math.sin(t * 3 + i) * 16;
        ctx.fillStyle = 'rgba(255, 232, 160, 0.55)';
        ctx.fillRect(320 - w / 2, y, w, 3);
      }

      // Scrolling silhouette palms
      for (let i = 0; i < 4; i++) {
        const px = ((i * 210 - t * 60) % (SCREEN_W + 210) + (SCREEN_W + 210)) % (SCREEN_W + 210) - 80;
        ctx.fillStyle = '#1b111c';
        ctx.fillRect(px, 140, 14, 220);
        for (let f = -2; f <= 2; f++) {
          ctx.beginPath();
          ctx.ellipse(px + 7 + f * 22, 138 + Math.abs(f) * 8, 34, 8, f * 0.35, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else {
      // Retro Horizon synthwave grid
      const g = ctx.createLinearGradient(0, 0, 0, 210);
      g.addColorStop(0, '#120826');
      g.addColorStop(0.6, '#40124d');
      g.addColorStop(1, '#d9486b');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, SCREEN_W, 210);

      // Sun bands
      ctx.fillStyle = '#ffbf59';
      ctx.beginPath();
      ctx.arc(320, 190, 72, Math.PI, 0);
      ctx.fill();

      ctx.fillStyle = '#120826';
      ctx.fillRect(0, 210, SCREEN_W, SCREEN_H - 210);

      ctx.strokeStyle = '#ff5492';
      ctx.lineWidth = 2;
      for (let i = -8; i <= 8; i++) {
        ctx.beginPath();
        ctx.moveTo(320 + i * 16, 210);
        ctx.lineTo(320 + i * 110, SCREEN_H);
        ctx.stroke();
      }
      for (let j = 0; j < 10; j++) {
        const prog = ((j / 10) + (t * 0.45) % 0.1) % 1;
        const y = 210 + Math.pow(prog, 2) * (SCREEN_H - 210);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(SCREEN_W, y);
        ctx.stroke();
      }
    }

    const short = BUILT_IN_SHORTS.find((s) => s.id === shortId);
    if (short && t < 4) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - t / 4);
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
      ctx.fillStyle = '#fff5e2';
      ctx.textAlign = 'center';
      ctx.font = '700 42px Georgia, serif';
      ctx.fillText(short.title.toUpperCase(), SCREEN_W / 2, 168);
      ctx.fillStyle = '#d9a441';
      ctx.font = '600 18px "DM Sans", sans-serif';
      ctx.fillText(short.subtitle, SCREEN_W / 2, 208);
      ctx.restore();
    }
  }

  return {
    texture,
    setVolume(volume: number, muted: boolean) {
      currentVolume = Math.max(0, Math.min(1, volume));
      isMuted = muted;
      activeDeck.video.volume = currentVolume;
      activeDeck.video.muted = isMuted;
      standbyDeck.video.volume = currentVolume;
      standbyDeck.video.muted = true;
    },
    unlockAudio() {
      activeDeck.video.muted = isMuted;
      activeDeck.video.volume = currentVolume;
      if (lastPlayback?.isPlaying && lastPlayback.mode === 'kick') {
        lastPlayAttemptMs = performance.now();
        void activeDeck.video.play().catch(() => {});
      }
    },
    syncState(pb: CinemaPlaybackState, serverOffsetMs: number) {
      lastPlayback = pb;
      lastServerOffsetMs = serverOffsetMs;

      if (pb.movieEnded) {
        activeDeck.video.pause();
        standbyDeck.video.pause();
        return;
      }

      if (pb.mode === 'kick' && pb.clips.length > 0) {
        const clip = pb.clips[pb.currentIndex] || pb.clips[0];
        if (clip && !pb.awaitingEntryStart) {
          // Swap instantly if standby deck preloaded this clip, else load into active deck
          activateClip(clip);
          const serverNow = Date.now() + serverOffsetMs;
          const inIntro = pb.introTitleUntil > serverNow;
          if (inIntro) {
            activeDeck.video.pause();
            try {
              if (activeDeck.ready && activeDeck.video.currentTime > 0.5) activeDeck.video.currentTime = 0;
            } catch {
              // ignore seek before ready
            }
            return;
          }
          const targetElapsed = computeTargetElapsed(pb, serverOffsetMs);
          if (activeDeck.ready && Number.isFinite(activeDeck.video.duration)) {
            const clamped = Math.max(0, Math.min(activeDeck.video.duration - 0.3, targetElapsed));
            const drift = Math.abs(activeDeck.video.currentTime - clamped);
            // Only seek on initial join or very large drift (>10s) to prevent rebuffer thrashing
            if ((activeDeck.initialSyncedId !== clip.id && drift > 2.5) || drift > 10.0) {
              activeDeck.initialSyncedId = clip.id;
              try {
                activeDeck.video.currentTime = clamped;
              } catch {
                // ignore seek error
              }
            } else {
              activeDeck.initialSyncedId = clip.id;
            }
          }
          if (pb.isPlaying) {
            lastPlayAttemptMs = performance.now();
            void activeDeck.video.play().catch(() => {});
          } else {
            activeDeck.video.pause();
          }
          preloadNextClip(pb);
        } else {
          activeDeck.video.pause();
        }
      } else {
        activeDeck.video.pause();
      }
    },
    getCurrentVideoTime() {
      if (lastPlayback?.mode === 'kick') {
        const clip = lastPlayback.clips[lastPlayback.currentIndex];
        const fallbackDur = clip?.duration ?? 30;
        const dur =
          activeDeck.ready && Number.isFinite(activeDeck.video.duration) && activeDeck.video.duration > 1
            ? activeDeck.video.duration
            : fallbackDur;
        const cur = activeDeck.ready
          ? activeDeck.video.currentTime
          : Math.min(dur, computeTargetElapsed(lastPlayback, lastServerOffsetMs));
        return { current: Math.max(0, cur), duration: dur };
      }
      if (lastPlayback?.mode === 'shorts') {
        const short = BUILT_IN_SHORTS.find((s) => s.id === lastPlayback!.shortId);
        const dur = short?.duration ?? 90;
        const cur = computeTargetElapsed(lastPlayback, lastServerOffsetMs) % dur;
        return { current: cur, duration: dur };
      }
      return { current: 0, duration: 30 };
    },
    getActiveTexture() {
      return useVideoTexture ? activeDeck.videoTexture : texture;
    },
    onClipEnded(cb: (clipId: string) => void) {
      endedCb = cb;
    },
    update(nowMs: number, elapsedSec: number) {
      if (!lastPlayback) {
        useVideoTexture = false;
        if (nowMs - lastCanvasDrawMs < 200) return;
        lastCanvasDrawMs = nowMs;
        drawBlackFrame();
        texture.needsUpdate = true;
        return;
      }

      if (lastPlayback.movieEnded) {
        useVideoTexture = false;
        activeDeck.video.pause();
        standbyDeck.video.pause();
        if (nowMs - lastCanvasDrawMs < 90) return;
        lastCanvasDrawMs = nowMs;
        drawEndCreditsCard(elapsedSec);
        texture.needsUpdate = true;
        return;
      }

      if (lastPlayback.awaitingEntryStart) {
        useVideoTexture = false;
        if (nowMs - lastCanvasDrawMs < 100) return;
        lastCanvasDrawMs = nowMs;
        drawWaitingCard(lastPlayback, elapsedSec);
        texture.needsUpdate = true;
        return;
      }

      // One-time "Sliker 2026" opening title right after lights turn off
      const serverNow = Date.now() + lastServerOffsetMs;
      if (lastPlayback.introTitleUntil > serverNow) {
        useVideoTexture = false;
        if (nowMs - lastCanvasDrawMs < (IS_MOBILE_DEVICE ? 66 : 42)) return;
        lastCanvasDrawMs = nowMs;
        drawPremiereTitleCard(lastPlayback, lastPlayback.introTitleUntil - serverNow);
        texture.needsUpdate = true;
        return;
      }

      // Ensure video begins playing right as the intro title ends (with 1s retry cooldown)
      if (
        lastPlayback.mode === 'kick' &&
        lastPlayback.isPlaying &&
        activeDeck.video.paused &&
        activeDeck.ready &&
        nowMs - lastPlayAttemptMs > 1000
      ) {
        lastPlayAttemptMs = nowMs;
        void activeDeck.video.play().catch(() => {});
      }

      if (lastPlayback.mode === 'shorts') {
        useVideoTexture = false;
        if (nowMs - lastCanvasDrawMs < (IS_MOBILE_DEVICE ? 75 : 48)) return;
        lastCanvasDrawMs = nowMs;
        const t = computeTargetElapsed(lastPlayback, lastServerOffsetMs) % 90;
        drawBuiltInShort(lastPlayback.shortId, t);
        texture.needsUpdate = true;
        return;
      }

      // Kick clip movie reel mode — zero-copy GPU VideoTexture!
      const clip = lastPlayback.clips[lastPlayback.currentIndex];
      if (!clip) {
        useVideoTexture = false;
        if (nowMs - lastCanvasDrawMs < 120) return;
        lastCanvasDrawMs = nowMs;
        drawBlackFrame();
        texture.needsUpdate = true;
        return;
      }

      if (activeDeck.ready && activeDeck.video.readyState >= 2) {
        hasStartedMovie = true;
        useVideoTexture = true;
        // Start preloading the next clip in the standby deck once the current clip is playing
        preloadNextClip(lastPlayback);
        // Play 10s for the opening clip and 20s for every clip after for crisp continuous pacing
        const clipMaxSec = lastPlayback.currentIndex === 0 ? 10.0 : 20.0;
        if (
          lastPlayback.isPlaying &&
          activeDeck.video.currentTime >= clipMaxSec &&
          activeDeck.clipId &&
          activeDeck.clipId !== activeDeck.reportedEndedId
        ) {
          activeDeck.reportedEndedId = activeDeck.clipId;
          endedCb?.(activeDeck.clipId);
        }
        return;
      }

      // Never show "Sliker 2026" between clips: keep clean dark frame (or hold last frame on activeDeck)
      if (hasStartedMovie) {
        useVideoTexture = true;
        return;
      }

      useVideoTexture = false;
      if (nowMs - lastCanvasDrawMs < 120) return;
      lastCanvasDrawMs = nowMs;
      drawBlackFrame();
      texture.needsUpdate = true;
    },
    dispose() {
      for (const deck of [activeDeck, standbyDeck]) {
        destroyDeckHls(deck);
        deck.video.pause();
        deck.video.removeAttribute('src');
        deck.video.load();
        deck.videoTexture.dispose();
      }
      texture.dispose();
    },
  };
}
