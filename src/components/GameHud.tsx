import type { InteractionPrompt } from '../engine/cinemaScene.ts';

interface GameHudProps {
  localZone: 'plaza' | 'lobby' | 'auditorium';
  prompt: InteractionPrompt | null;
  onInteract: () => void;
  onVirtualMove: (fwd: number, right: number) => void;
}

export function GameHud({
  localZone,
  prompt,
  onInteract,
  onVirtualMove,
}: GameHudProps) {
  return (
    <div className="pointer-events-none fixed inset-0 z-10">
      {/* Contextual interaction prompt (Sit / Stand / Free Popcorn) */}
      {prompt && (
        <div className="pointer-events-auto fixed bottom-8 left-1/2 -translate-x-1/2 z-20">
          <button
            type="button"
            onClick={onInteract}
            className="rounded-lg border border-[#d9a441]/60 bg-[#141219]/92 px-4 py-2 text-xs font-semibold text-[#fff5e2] shadow-lg transition-transform hover:scale-105 whitespace-nowrap"
          >
            {prompt.label}
          </button>
        </div>
      )}

      {/* Subtle one-line hint when first spawning outside */}
      {localZone === 'plaza' && !prompt && (
        <div className="pointer-events-none fixed bottom-6 left-1/2 -translate-x-1/2 hidden sm:block">
          <div className="rounded-lg border border-white/10 bg-[#121118]/80 px-3.5 py-1.5 text-xs text-[#dfd5c3] whitespace-nowrap">
            Move with WASD · Drag to look · Walk inside the cinema to dim the lights &amp; start Sliker 2026
          </div>
        </div>
      )}

      {/* Mobile Touch D-Pad (small screens only) */}
      <div className="pointer-events-auto fixed bottom-6 left-4 grid grid-cols-3 gap-1.5 touch-none sm:hidden">
        <div />
        <button
          type="button"
          aria-label="Walk forward"
          onPointerDown={(e) => {
            e.stopPropagation();
            onVirtualMove(1, 0);
          }}
          onPointerUp={() => onVirtualMove(0, 0)}
          onPointerCancel={() => onVirtualMove(0, 0)}
          onPointerLeave={() => onVirtualMove(0, 0)}
          className="flex h-12 w-12 items-center justify-center rounded-lg border border-white/20 bg-[#121118]/90 text-sm text-white active:bg-[#d9a441] active:text-[#171316]"
        >
          ▲
        </button>
        <div />
        <button
          type="button"
          aria-label="Walk left"
          onPointerDown={(e) => {
            e.stopPropagation();
            onVirtualMove(0, -1);
          }}
          onPointerUp={() => onVirtualMove(0, 0)}
          onPointerCancel={() => onVirtualMove(0, 0)}
          onPointerLeave={() => onVirtualMove(0, 0)}
          className="flex h-12 w-12 items-center justify-center rounded-lg border border-white/20 bg-[#121118]/90 text-sm text-white active:bg-[#d9a441] active:text-[#171316]"
        >
          ◀
        </button>
        <button
          type="button"
          aria-label="Walk backward"
          onPointerDown={(e) => {
            e.stopPropagation();
            onVirtualMove(-1, 0);
          }}
          onPointerUp={() => onVirtualMove(0, 0)}
          onPointerCancel={() => onVirtualMove(0, 0)}
          onPointerLeave={() => onVirtualMove(0, 0)}
          className="flex h-12 w-12 items-center justify-center rounded-lg border border-white/20 bg-[#121118]/90 text-sm text-white active:bg-[#d9a441] active:text-[#171316]"
        >
          ▼
        </button>
        <button
          type="button"
          aria-label="Walk right"
          onPointerDown={(e) => {
            e.stopPropagation();
            onVirtualMove(0, 1);
          }}
          onPointerUp={() => onVirtualMove(0, 0)}
          onPointerCancel={() => onVirtualMove(0, 0)}
          onPointerLeave={() => onVirtualMove(0, 0)}
          className="flex h-12 w-12 items-center justify-center rounded-lg border border-white/20 bg-[#121118]/90 text-sm text-white active:bg-[#d9a441] active:text-[#171316]"
        >
          ▶
        </button>
      </div>
    </div>
  );
}
