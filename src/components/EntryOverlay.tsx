import React, { useState } from 'react';
import { DoorOpen, Plus, Users } from 'lucide-react';
import { OUTFIT_PALETTE } from '../../shared/types.ts';

interface EntryOverlayProps {
  initialRoomCode: string;
  connecting: boolean;
  error: string | null;
  onCreateRoom: (name: string, color: string) => void;
  onJoinRoom: (roomCode: string, name: string, color: string) => void;
}

export function EntryOverlay({
  initialRoomCode,
  connecting,
  error,
  onCreateRoom,
  onJoinRoom,
}: EntryOverlayProps) {
  const [name, setName] = useState('');
  const [roomCode, setRoomCode] = useState(initialRoomCode);
  const [selectedColor, setSelectedColor] = useState(OUTFIT_PALETTE[0].primary);
  const [mode, setMode] = useState<'join' | 'create'>(initialRoomCode ? 'join' : 'create');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const displayName = name.trim() || 'Guest';
    if (mode === 'create') {
      onCreateRoom(displayName, selectedColor);
    } else {
      const code = roomCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!code) return;
      onJoinRoom(code, displayName, selectedColor);
    }
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-6 md:p-10">
      {/* Minimal top-left wordmark */}
      <div className="flex items-center justify-between">
        <div className="font-display text-2xl font-semibold tracking-tight text-[#fff5e2] whitespace-nowrap">
          Grand Marquee
        </div>
        <div className="hidden sm:flex items-center gap-2 text-xs text-[#e5dccb]/85">
          <span>Sliker 2026</span>
          <span aria-hidden="true">·</span>
          <span>Top Kick Clips</span>
          <span aria-hidden="true">·</span>
          <span>Multiplayer Cinema</span>
        </div>
      </div>

      {/* Bottom-aligned compact arrival card so the glowing marquee shines above it */}
      <div className="mx-auto w-full max-w-[460px] pointer-events-auto">
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-[#d9a441]/30 bg-[#121118]/92 p-6 shadow-2xl"
        >
          <div className="mb-5">
            <h1 className="font-display text-2xl font-semibold text-[#fff5e2] tracking-tight">
              Meet outside, watch together
            </h1>
            <p className="mt-1 text-sm text-[#cfc5b4]">
              Create a room or enter a code. Step inside the theater to dim the lights and start Sliker 2026.
            </p>
          </div>

          {/* Mode segmented control */}
          <div className="mb-4 grid grid-cols-2 gap-1 rounded-lg bg-[#1d1b24] p-1">
            <button
              type="button"
              onClick={() => setMode('create')}
              className={`flex items-center justify-center gap-2 rounded-md py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                mode === 'create'
                  ? 'bg-[#d9a441] text-[#171316]'
                  : 'text-[#d4cab8] hover:text-white'
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              Create Room
            </button>
            <button
              type="button"
              onClick={() => setMode('join')}
              className={`flex items-center justify-center gap-2 rounded-md py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                mode === 'join'
                  ? 'bg-[#d9a441] text-[#171316]'
                  : 'text-[#d4cab8] hover:text-white'
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              Join with Code
            </button>
          </div>

          {/* Display name */}
          <div className="mb-3">
            <label htmlFor="player-name" className="mb-1.5 block text-xs font-medium text-[#d8ceb9]">
              Your Name
            </label>
            <input
              id="player-name"
              type="text"
              maxLength={18}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Enter nickname"
              className="w-full rounded-lg border border-white/15 bg-[#1a1822] px-3.5 py-2.5 text-sm text-white placeholder-[#8e8679] outline-none transition-colors focus:border-[#d9a441]"
            />
          </div>

          {/* Room code (join mode) */}
          {mode === 'join' && (
            <div className="mb-3">
              <label htmlFor="room-code" className="mb-1.5 block text-xs font-medium text-[#d8ceb9]">
                Room Code
              </label>
              <input
                id="room-code"
                type="text"
                maxLength={8}
                value={roomCode}
                onChange={(e) => setRoomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                placeholder="e.g. A7K9M2"
                required
                className="font-mono-code w-full rounded-lg border border-white/15 bg-[#1a1822] px-3.5 py-2.5 text-sm tracking-widest text-[#f7d98f] placeholder-[#8e8679] outline-none transition-colors focus:border-[#d9a441]"
              />
            </div>
          )}

          {/* Outfit color picker */}
          <div className="mb-5">
            <span className="mb-2 block text-xs font-medium text-[#d8ceb9]">Jacket Color</span>
            <div className="flex flex-wrap items-center gap-2">
              {OUTFIT_PALETTE.map((swatch) => {
                const active = selectedColor === swatch.primary;
                return (
                  <button
                    key={swatch.name}
                    type="button"
                    aria-label={swatch.name}
                    title={swatch.name}
                    onClick={() => setSelectedColor(swatch.primary)}
                    className={`h-7 w-7 rounded-full border-2 transition-transform ${
                      active ? 'scale-110 border-[#fff2d2]' : 'border-transparent hover:scale-105'
                    }`}
                    style={{ backgroundColor: swatch.primary }}
                  />
                );
              })}
            </div>
          </div>

          {error && (
            <div className="mb-4 rounded-lg border border-red-500/35 bg-red-950/50 px-3 py-2 text-xs text-red-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={connecting || (mode === 'join' && roomCode.trim().length < 2)}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#8c1d2c] px-4 py-3 text-sm font-semibold text-[#fff5e2] transition-colors hover:bg-[#a62335] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <DoorOpen className="h-4 w-4" />
            {connecting ? 'Connecting…' : mode === 'create' ? 'Open Cinema Room' : 'Enter Plaza'}
          </button>
        </form>
      </div>
    </div>
  );
}
