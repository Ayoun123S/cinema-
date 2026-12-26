/**
 * Single source of truth for Grand Marquee spatial layout, floor elevation,
 * walls/collision boxes, doorways, concession stand, and cinema seat anchors.
 * Compatible with both browser Vite bundle and Node.js server runtime.
 */

export interface BoxCollider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  label?: string;
}

export interface SeatDef {
  id: string;
  rowLabel: string;
  rowIndex: number; // 0 = front (A), 5 = back (F)
  seatNumber: number; // 1..10
  x: number;
  floorY: number;
  z: number;
  /** Direction the seated character faces (radians, 0 = -Z toward screen). */
  facingYaw: number;
}

export const WORLD_BOUNDS = {
  minX: -24.5,
  maxX: 24.5,
  minZ: -17.5,
  maxZ: 34.5,
} as const;

export const SPAWN_POINT = {
  x: 0,
  y: 0,
  z: 25.4,
  yaw: 0, // facing north (-Z) directly toward the Grand Marquee entrance
} as const;

export const DOORWAY = {
  frontZ: 16.0,
  halfWidth: 3.4,
  lobbyToAuditoriumZ: 6.0,
  archHalfWidth: 4.1,
} as const;

export const SCREEN_CONFIG = {
  centerX: 0,
  centerY: 5.45,
  z: -19.6,
  width: 24.6,
  height: 13.84,
  curveDepth: 0.9,
  stageTopY: -1.75,
  stageFrontZ: -17.8,
} as const;

export const CONCESSION_STAND = {
  x: 9.2,
  z: 10.8,
  interactX: 5.7,
  interactZ: 10.8,
  interactRadius: 3.4,
} as const;

export const AUDITORIUM_FLOOR = {
  backZ: 2.6,
  frontZ: -13.4,
  backY: 0.0,
  frontY: -2.55,
} as const;

const ROW_LABELS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
const SEAT_X_LEFT = [-8.9, -7.35, -5.8, -4.25, -2.7];
const SEAT_X_RIGHT = [2.7, 4.25, 5.8, 7.35, 8.9];

export function buildSeats(): SeatDef[] {
  const seats: SeatDef[] = [];
  for (let r = 0; r < ROW_LABELS.length; r++) {
    const rowLabel = ROW_LABELS[r];
    // r = 0 is front (A) near z = -12.0; r = 5 is back (F) near z = 1.0
    const z = -12.0 + r * 2.6;
    const floorY = getAuditoriumFloorYAtZ(z);
    const allX = [...SEAT_X_LEFT, ...SEAT_X_RIGHT];
    allX.forEach((x, idx) => {
      // Subtle toe-in angle toward screen center
      const facingYaw = Math.atan2(x - SCREEN_CONFIG.centerX, Math.max(4, z - SCREEN_CONFIG.z)) * 0.28;
      seats.push({
        id: `${rowLabel}${idx + 1}`,
        rowLabel,
        rowIndex: r,
        seatNumber: idx + 1,
        x,
        floorY,
        z,
        facingYaw,
      });
    });
  }
  return seats;
}

export const SEATS: SeatDef[] = buildSeats();

export const SEAT_BY_ID: Map<string, SeatDef> = new Map(SEATS.map((s) => [s.id, s]));

/**
 * Smooth floor slope inside the auditorium so walking down the aisles or
 * across the rows never pops or teleports.
 */
export function getAuditoriumFloorYAtZ(z: number): number {
  if (z >= AUDITORIUM_FLOOR.backZ) return AUDITORIUM_FLOOR.backY;
  if (z <= AUDITORIUM_FLOOR.frontZ) return AUDITORIUM_FLOOR.frontY;
  const t = (AUDITORIUM_FLOOR.backZ - z) / (AUDITORIUM_FLOOR.backZ - AUDITORIUM_FLOOR.frontZ);
  return AUDITORIUM_FLOOR.backY + (AUDITORIUM_FLOOR.frontY - AUDITORIUM_FLOOR.backY) * t;
}

export function getGroundHeightAt(x: number, z: number): number {
  // Street asphalt drops gently past the sidewalk curb
  if (z > 30.2 && Math.abs(x) < 40) return -0.14;
  // Exterior plaza and grand lobby are flat at y = 0
  if (z >= 6.0) return 0.0;
  // Auditorium rear promenade
  if (z >= AUDITORIUM_FLOOR.backZ) return 0.0;
  // Inside auditorium bounds
  if (z > SCREEN_CONFIG.stageFrontZ && Math.abs(x) <= 15.2) {
    return getAuditoriumFloorYAtZ(z);
  }
  return AUDITORIUM_FLOOR.frontY;
}

export function getZoneAt(x: number, z: number): 'plaza' | 'lobby' | 'auditorium' {
  if (z > DOORWAY.frontZ) return 'plaza';
  if (z > DOORWAY.lobbyToAuditoriumZ && Math.abs(x) <= 14.5) return 'lobby';
  return 'auditorium';
}

/**
 * Static axis-aligned wall and prop colliders.
 * Doorways are explicit gaps between wall segments.
 */
export const COLLIDERS: BoxCollider[] = [
  // Front cinema exterior facade wall (z = 16.0), wide open doorway [-3.4, 3.4]
  { minX: -15.2, maxX: -DOORWAY.halfWidth, minZ: 15.35, maxZ: 16.65, label: 'front-wall-left' },
  { minX: DOORWAY.halfWidth, maxX: 15.2, minZ: 15.35, maxZ: 16.65, label: 'front-wall-right' },

  // Exterior side wings extending slightly outward for architectural mass
  { minX: -15.6, maxX: -14.2, minZ: 5.5, maxZ: 16.5, label: 'lobby-wall-left' },
  { minX: 14.2, maxX: 15.6, minZ: 5.5, maxZ: 16.5, label: 'lobby-wall-right' },

  // Lobby to auditorium dividing wall (z = 6.0), wide archway [-4.1, 4.1]
  { minX: -15.2, maxX: -DOORWAY.archHalfWidth, minZ: 5.4, maxZ: 6.6, label: 'mid-wall-left' },
  { minX: DOORWAY.archHalfWidth, maxX: 15.2, minZ: 5.4, maxZ: 6.6, label: 'mid-wall-right' },

  // Auditorium side walls
  { minX: -15.6, maxX: -14.4, minZ: -21.5, maxZ: 6.2, label: 'aud-wall-left' },
  { minX: 14.4, maxX: 15.6, minZ: -21.5, maxZ: 6.2, label: 'aud-wall-right' },

  // Front stage lip (players can walk right up to the front apron)
  { minX: -15.2, maxX: 15.2, minZ: -22.0, maxZ: SCREEN_CONFIG.stageFrontZ, label: 'stage' },

  // Lobby concession stand counter (right side of lobby)
  { minX: 6.6, maxX: 13.8, minZ: 8.6, maxZ: 13.2, label: 'concession-counter' },

  // Lobby decorative ticket kiosk / velvet stanchion planter (left side)
  { minX: -13.6, maxX: -9.8, minZ: 9.6, maxZ: 12.2, label: 'lobby-poster-island' },

  // Exterior ticket booth (sits just outside the facade, left-center)
  { minX: -7.9, maxX: -5.5, minZ: 17.6, maxZ: 19.6, label: 'ticket-booth' },
];

export function resolvePlayerCollisions(x: number, z: number, radius = 0.48): { x: number; z: number } {
  let nx = Math.max(WORLD_BOUNDS.minX, Math.min(WORLD_BOUNDS.maxX, x));
  let nz = Math.max(WORLD_BOUNDS.minZ, Math.min(WORLD_BOUNDS.maxZ, z));

  // If moving behind the facade along the outside flanks, keep outside the building box
  for (let pass = 0; pass < 2; pass++) {
    for (const c of COLLIDERS) {
      const closestX = Math.max(c.minX, Math.min(nx, c.maxX));
      const closestZ = Math.max(c.minZ, Math.min(nz, c.maxZ));
      const dx = nx - closestX;
      const dz = nz - closestZ;
      const distSq = dx * dx + dz * dz;
      if (distSq < radius * radius) {
        if (distSq > 0.00001) {
          const dist = Math.sqrt(distSq);
          const push = radius - dist;
          nx += (dx / dist) * push;
          nz += (dz / dist) * push;
        } else {
          // Inside box: push out along nearest edge
          const dLeft = Math.abs(nx - c.minX);
          const dRight = Math.abs(c.maxX - nx);
          const dTop = Math.abs(nz - c.minZ);
          const dBottom = Math.abs(c.maxZ - nz);
          const m = Math.min(dLeft, dRight, dTop, dBottom);
          if (m === dLeft) nx = c.minX - radius;
          else if (m === dRight) nx = c.maxX + radius;
          else if (m === dTop) nz = c.minZ - radius;
          else nz = c.maxZ + radius;
        }
      }
    }
  }

  return { x: nx, z: nz };
}

export function findNearestEmptySeat(
  x: number,
  z: number,
  occupiedSeatIds: Set<string>,
  maxDistance = 2.15
): SeatDef | null {
  let best: SeatDef | null = null;
  let bestDistSq = maxDistance * maxDistance;
  for (const s of SEATS) {
    if (occupiedSeatIds.has(s.id)) continue;
    const dx = x - s.x;
    const dz = z - s.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      best = s;
    }
  }
  return best;
}

export function isNearConcessionStand(x: number, z: number): boolean {
  const dx = x - CONCESSION_STAND.interactX;
  const dz = z - CONCESSION_STAND.interactZ;
  return dx * dx + dz * dz <= CONCESSION_STAND.interactRadius * CONCESSION_STAND.interactRadius;
}
