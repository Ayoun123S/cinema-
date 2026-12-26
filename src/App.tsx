import { useEffect, useRef, useState } from 'react';
import type {
  ChatMessage,
  CinemaPlaybackState,
  EmoteType,
  PlayerState,
} from '../shared/types.ts';
import { EntryOverlay } from './components/EntryOverlay.tsx';
import { GameHud } from './components/GameHud.tsx';
import {
  mountCinemaScene,
  type CinemaSceneHandle,
  type InteractionPrompt,
} from './engine/cinemaScene.ts';

const EMPTY_PLAYBACK: CinemaPlaybackState = {
  mode: 'kick',
  channel: 'sliker',
  year: 2026,
  clips: [],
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
};

function getInitialRoomCode(): string {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get('room') || '';
  return fromQuery.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

function playLightsOffChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc2.type = 'triangle';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(55, now + 1.6);
    osc2.frequency.setValueAtTime(220, now);
    osc2.frequency.exponentialRampToValueAtTime(165, now + 1.4);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.15);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 2.2);
    osc.connect(gain);
    osc2.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + 2.25);
    osc2.stop(now + 2.25);
    window.setTimeout(() => {
      void ctx.close();
    }, 2500);
  } catch {
    // audio context blocked before user gesture
  }
}

function playAudienceApplause(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const duration = 6.5;

    // Master swell envelope for natural crowd applause
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.001, now);
    master.gain.linearRampToValueAtTime(0.38, now + 0.45);
    master.gain.setValueAtTime(0.38, now + 3.4);
    master.gain.exponentialRampToValueAtTime(0.001, now + duration);
    master.connect(ctx.destination);

    // Pre-generate short white noise buffer for hand claps
    const clapBuffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.09), ctx.sampleRate);
    const data = clapBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.018));
    }

    // Layered crowd noise bed so applause sounds full like a real theater
    const bedBuffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * duration), ctx.sampleRate);
    const bedData = bedBuffer.getChannelData(0);
    for (let i = 0; i < bedData.length; i++) {
      bedData[i] = Math.random() * 2 - 1;
    }
    const bed = ctx.createBufferSource();
    bed.buffer = bedBuffer;
    const bedFilter = ctx.createBiquadFilter();
    bedFilter.type = 'bandpass';
    bedFilter.frequency.setValueAtTime(1400, now);
    bedFilter.Q.setValueAtTime(0.7, now);
    const bedGain = ctx.createGain();
    bedGain.gain.setValueAtTime(0.18, now);
    bed.connect(bedFilter);
    bedFilter.connect(bedGain);
    bedGain.connect(master);
    bed.start(now);
    bed.stop(now + duration);

    // Individual randomized clapping bursts across ~6 seconds
    for (let t = 0; t < duration - 0.5; t += 0.032 + Math.random() * 0.045) {
      const src = ctx.createBufferSource();
      src.buffer = clapBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(950 + Math.random() * 1400, now + t);
      filter.Q.setValueAtTime(1.2 + Math.random() * 1.4, now + t);
      const gain = ctx.createGain();
      const fade = t < 0.5 ? t / 0.5 : t > 4.0 ? Math.max(0.05, 1 - (t - 4.0) / 2.5) : 1;
      gain.gain.setValueAtTime((0.25 + Math.random() * 0.45) * fade, now + t);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      src.start(now + t);
    }

    window.setTimeout(() => {
      void ctx.close();
    }, (duration + 0.5) * 1000);
  } catch {
    // audio context blocked before user gesture
  }
}

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<CinemaSceneHandle | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const serverOffsetRef = useRef(0);
  const localPlayerIdRef = useRef('');
  const prevAwaitingRef = useRef(true);
  const prevMovieEndedRef = useRef(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const pendingJoinRef = useRef<{ action: 'create' | 'join'; roomCode?: string; name: string; color: string } | null>(null);

  const [joined, setJoined] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [roomCode, setRoomCode] = useState('');
  const [localZone, setLocalZone] = useState<'plaza' | 'lobby' | 'auditorium'>('plaza');
  const volume = 0.75;
  const muted = false;
  const [prompt, setPrompt] = useState<InteractionPrompt | null>(null);

  const sendWs = (payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  // Mount Three.js cinema world once
  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    const handle = mountCinemaScene(el, {
      onLocalMove(x, _y, z, yaw, isMoving) {
        sendWs({ type: 'player:move', x, z, yaw, isMoving });
      },
      onPromptChange(next) {
        setPrompt(next);
      },
      onZoneChange(zone) {
        setLocalZone(zone);
      },
      onSeatClick(seatId) {
        sendWs({ type: 'player:sit', seatId });
      },
      onClipEnded(clipId) {
        sendWs({ type: 'playback:control', action: 'clipEnded', clipId });
      },
      onProgressTick() {
        // Bottom player bar removed; progression is driven by the cinema screen itself.
      },
    });
    sceneRef.current = handle;
    handle.setVolume(volume, muted);

    return () => {
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
      handle.dispose();
      sceneRef.current = null;
    };
  }, []);

  // Sync audio volume changes
  useEffect(() => {
    sceneRef.current?.setVolume(volume, muted);
  }, [volume, muted]);

  // Global keyboard shortcuts (E interact, 1-4 emotes)
  useEffect(() => {
    if (!joined) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.code === 'KeyE') {
        handleInteract();
      } else if (e.code === 'Digit1') {
        sendWs({ type: 'player:emote', emote: 'wave' });
      } else if (e.code === 'Digit2') {
        sendWs({ type: 'player:emote', emote: 'clap' });
      } else if (e.code === 'Digit3') {
        sendWs({ type: 'player:emote', emote: 'cheer' });
      } else if (e.code === 'Digit4') {
        sendWs({ type: 'player:emote', emote: 'popcorn' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [joined]);

  const connectAndEnter = (req: { action: 'create' | 'join'; roomCode?: string; name: string; color: string }) => {
    pendingJoinRef.current = req;
    setConnecting(true);
    setError(null);
    sceneRef.current?.unlockAudio();

    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      if (req.action === 'create') {
        sendWs({ type: 'room:create', name: req.name, color: req.color });
      } else {
        sendWs({ type: 'room:join', roomCode: req.roomCode, name: req.name, color: req.color });
      }
    };

    ws.onmessage = (event) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = msg.type as string;
      if (type === 'error') {
        setError(String(msg.message || 'Connection error.'));
        setConnecting(false);
        return;
      }

      if (type === 'room:joined') {
        const code = String(msg.roomCode || '');
        const pid = String(msg.playerId || '');
        const serverNow = Number(msg.serverNow || Date.now());
        serverOffsetRef.current = serverNow - Date.now();
        localPlayerIdRef.current = pid;

        const list = (msg.players as PlayerState[]) || [];
        const pb = (msg.playback as CinemaPlaybackState) || EMPTY_PLAYBACK;

        const me = list.find((p) => p.id === pid);
        if (me && sceneRef.current) {
          sceneRef.current.setLocalPlayerIdentity(me.id, me.name, me.color, me.accentColor);
          sceneRef.current.syncAllPlayers(list);
          sceneRef.current.syncPlayback(pb, serverOffsetRef.current);
          sceneRef.current.setInputEnabled(true);
          sceneRef.current.unlockAudio();
        }

        prevAwaitingRef.current = pb.awaitingEntryStart;
        prevMovieEndedRef.current = Boolean(pb.movieEnded);
        setRoomCode(code);
        setJoined(true);
        setConnecting(false);
        setError(null);

        // Update URL bar with shareable room code without reloading
        const url = new URL(window.location.href);
        url.searchParams.set('room', code);
        window.history.replaceState({}, '', url.toString());
        return;
      }

      if (type === 'player:joined') {
        const p = msg.player as PlayerState;
        if (!p) return;
        sceneRef.current?.upsertRemotePlayer(p);
        return;
      }

      if (type === 'player:moved') {
        const id = String(msg.id);
        const x = Number(msg.x);
        const y = Number(msg.y);
        const z = Number(msg.z);
        const yaw = Number(msg.yaw);
        const isMoving = Boolean(msg.isMoving);
        const seatId = (msg.seatId as string | null) ?? null;
        const zone = (msg.zone as 'plaza' | 'lobby' | 'auditorium') || 'plaza';

        sceneRef.current?.updateRemotePlayerTransform(id, x, y, z, yaw, isMoving, seatId);
        if (id === localPlayerIdRef.current) {
          setLocalZone(zone);
        }
        return;
      }

      if (type === 'player:left') {
        const id = String(msg.id);
        sceneRef.current?.removeRemotePlayer(id);
        return;
      }

      if (type === 'player:popcorn') {
        const id = String(msg.id);
        const hasPopcorn = Boolean(msg.hasPopcorn);
        sceneRef.current?.setPlayerPopcorn(id, hasPopcorn);
        return;
      }

      if (type === 'player:emote') {
        sceneRef.current?.triggerEmote(String(msg.id), msg.emote as EmoteType);
        return;
      }

      if (type === 'chat:message') {
        const cm = msg.message as ChatMessage;
        if (!cm) return;
        sceneRef.current?.showChatBubble(cm.playerId, cm.text);
        return;
      }

      if (type === 'playback:update') {
        const pb = msg.playback as CinemaPlaybackState;
        const serverNow = Number(msg.serverNow || Date.now());
        serverOffsetRef.current = serverNow - Date.now();
        // Trigger a subtle cinema swell right when lights turn off for "Sliker 2026"
        if (prevAwaitingRef.current && !pb.awaitingEntryStart && pb.introTitleUntil > serverNow) {
          playLightsOffChime();
          sceneRef.current?.unlockAudio();
        }
        // Trigger audience clapping when the final clip ends
        if (!prevMovieEndedRef.current && pb.movieEnded) {
          playAudienceApplause();
          sceneRef.current?.triggerEmote(localPlayerIdRef.current, 'clap');
        }
        prevAwaitingRef.current = pb.awaitingEntryStart;
        prevMovieEndedRef.current = Boolean(pb.movieEnded);
        sceneRef.current?.syncPlayback(pb, serverOffsetRef.current);
      }
    };

    ws.onclose = () => {
      if (pendingJoinRef.current && wsRef.current === ws) {
        reconnectTimerRef.current = window.setTimeout(() => {
          const last = pendingJoinRef.current;
          if (last) {
            connectAndEnter({
              action: 'join',
              roomCode: roomCode || last.roomCode,
              name: last.name,
              color: last.color,
            });
          }
        }, 2500);
      }
    };

    ws.onerror = () => {
      setError('Could not connect to cinema room server.');
      setConnecting(false);
    };
  };

  const handleInteract = () => {
    const active = sceneRef.current?.triggerInteract();
    if (!active) return;
    sceneRef.current?.unlockAudio();
    if (active.kind === 'seat' && active.seatId) {
      sendWs({ type: 'player:sit', seatId: active.seatId });
    } else if (active.kind === 'stand') {
      sendWs({ type: 'player:stand' });
    } else if (active.kind === 'popcorn') {
      sendWs({ type: 'player:popcorn' });
    }
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#11131b]">
      {/* Isolated 3D WebGL Canvas Mount */}
      <div ref={mountRef} className="absolute inset-0 h-full w-full cursor-grab active:cursor-grabbing" />

      {!joined ? (
        <EntryOverlay
          initialRoomCode={getInitialRoomCode()}
          connecting={connecting}
          error={error}
          onCreateRoom={(name, color) => connectAndEnter({ action: 'create', name, color })}
          onJoinRoom={(code, name, color) => connectAndEnter({ action: 'join', roomCode: code, name, color })}
        />
      ) : (
        <GameHud
          localZone={localZone}
          prompt={prompt}
          onInteract={handleInteract}
          onVirtualMove={(fwd, right) => sceneRef.current?.setVirtualMove(fwd, right)}
        />
      )}
    </div>
  );
}
