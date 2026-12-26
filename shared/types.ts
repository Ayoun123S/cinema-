export type EmoteType = 'wave' | 'clap' | 'cheer' | 'popcorn';

export type ScreenSourceMode = 'kick' | 'shorts';

export type BuiltInShortId = 'midnight-express' | 'cosmos-drift' | 'sunset-boulevard' | 'neon-arcade';

export interface CinemaClip {
  id: string;
  title: string;
  views: number;
  duration: number; // seconds
  createdAt: string;
  category: string;
  creator: string;
  channel: string;
  sourceUrl: string; // direct or proxied .m3u8 URL
  thumbUrl: string;
  kickPageUrl: string;
}

export interface PlayerState {
  id: string;
  name: string;
  color: string;
  accentColor: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  isMoving: boolean;
  seatId: string | null;
  hasPopcorn: boolean;
  zone: 'plaza' | 'lobby' | 'auditorium';
}

export interface ChatMessage {
  id: string;
  playerId: string;
  playerName: string;
  playerColor: string;
  text: string;
  timestamp: number;
}

export interface CinemaPlaybackState {
  mode: ScreenSourceMode;
  channel: string;
  year: number;
  clips: CinemaClip[];
  currentIndex: number;
  shortId: BuiltInShortId;
  isPlaying: boolean;
  /** Elapsed seconds inside the current clip at `updatedAt`. */
  elapsedAtUpdate: number;
  /** Server epoch ms when `elapsedAtUpdate` was recorded. */
  updatedAt: number;
  lightsDimmed: boolean;
  autoAdvance: boolean;
  /** True until the first visitor steps inside the cinema room. */
  awaitingEntryStart: boolean;
  /** Server epoch ms until which the theatrical "Sliker 2026" opening title plays. */
  introTitleUntil: number;
  /** True once the final clip in the movie has finished playing. */
  movieEnded: boolean;
  isLoadingClips: boolean;
  clipError: string | null;
}

export interface RoomSnapshot {
  roomCode: string;
  playerId: string;
  players: PlayerState[];
  messages: ChatMessage[];
  playback: CinemaPlaybackState;
  serverNow: number;
}

export const OUTFIT_PALETTE: ReadonlyArray<{ name: string; primary: string; accent: string }> = [
  { name: 'Crimson', primary: '#B33642', accent: '#E8DFCE' },
  { name: 'Cobalt', primary: '#2F5D8A', accent: '#D9A441' },
  { name: 'Emerald', primary: '#2B6E5B', accent: '#E5D3B3' },
  { name: 'Amber', primary: '#C47B2B', accent: '#232028' },
  { name: 'Plum', primary: '#6E3B6E', accent: '#E6C687' },
  { name: 'Slate', primary: '#49586E', accent: '#DF7A5E' },
  { name: 'Ivory', primary: '#D8CFC2', accent: '#8C1D2C' },
  { name: 'Teal', primary: '#2A7880', accent: '#F2C97D' },
];

export const BUILT_IN_SHORTS: ReadonlyArray<{ id: BuiltInShortId; title: string; subtitle: string; duration: number }> = [
  { id: 'midnight-express', title: 'Midnight Express', subtitle: 'Noir Rail Feature', duration: 90 },
  { id: 'cosmos-drift', title: 'Cosmos Drift', subtitle: 'Deep Space Odyssey', duration: 90 },
  { id: 'sunset-boulevard', title: 'Sunset Boulevard', subtitle: 'Coastal Golden Hour', duration: 90 },
  { id: 'neon-arcade', title: 'Retro Horizon', subtitle: 'Synthwave Classic', duration: 90 },
];
