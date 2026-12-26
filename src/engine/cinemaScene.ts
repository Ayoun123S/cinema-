import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { CinemaPlaybackState, EmoteType, PlayerState } from '../../shared/types.ts';
import {
  AUDITORIUM_FLOOR,
  CONCESSION_STAND,
  DOORWAY,
  SCREEN_CONFIG,
  SEATS,
  SEAT_BY_ID,
  SPAWN_POINT,
  findNearestEmptySeat,
  getGroundHeightAt,
  getZoneAt,
  isNearConcessionStand,
  resolvePlayerCollisions,
} from '../../shared/world.ts';
import { createCharacterRig, type CharacterRig } from './character.ts';
import { createFilmController, type FilmController } from './filmRenderer.ts';
import {
  createAcousticPanelTexture,
  createArtDecoCarpetTexture,
  createAsphaltTexture,
  createConcessionMenuTexture,
  createFallbackPosterTexture,
  createHeaderSignTexture,
  createLimestoneTexture,
  createMarqueeSignTexture,
  createSidewalkTexture,
} from './textures.ts';

export type CameraMode = 'follow' | 'first-person' | 'screen';

export interface InteractionPrompt {
  kind: 'seat' | 'stand' | 'popcorn';
  label: string;
  seatId?: string;
}

export interface CinemaSceneCallbacks {
  onLocalMove: (x: number, y: number, z: number, yaw: number, isMoving: boolean) => void;
  onPromptChange: (prompt: InteractionPrompt | null) => void;
  onZoneChange: (zone: 'plaza' | 'lobby' | 'auditorium') => void;
  onSeatClick: (seatId: string) => void;
  onClipEnded: (clipId: string) => void;
  onProgressTick: (current: number, duration: number) => void;
}

export interface CinemaSceneHandle {
  setLocalPlayerIdentity: (id: string, name: string, color: string, accentColor: string) => void;
  syncAllPlayers: (players: PlayerState[]) => void;
  upsertRemotePlayer: (player: PlayerState) => void;
  updateRemotePlayerTransform: (
    id: string,
    x: number,
    y: number,
    z: number,
    yaw: number,
    isMoving: boolean,
    seatId: string | null
  ) => void;
  removeRemotePlayer: (id: string) => void;
  setPlayerPopcorn: (id: string, hasPopcorn: boolean) => void;
  showChatBubble: (playerId: string, text: string) => void;
  triggerEmote: (playerId: string, emote: EmoteType) => void;
  syncPlayback: (playback: CinemaPlaybackState, serverOffsetMs: number) => void;
  setVolume: (volume: number, muted: boolean) => void;
  unlockAudio: () => void;
  setCameraMode: (mode: CameraMode) => void;
  setInputEnabled: (enabled: boolean) => void;
  setVirtualMove: (forward: number, right: number) => void;
  resetToOutside: () => void;
  teleportToAuditorium: () => void;
  sitInNearestSeat: () => string | null;
  triggerInteract: () => InteractionPrompt | null;
  dispose: () => void;
}

const POSTER_ASSETS = [
  {
    src: '/src/assets/images/poster_midnight_express_1798297284414.jpg',
    title: 'Midnight Express',
    accent: '#d9a441',
    bgTop: '#0c1c38',
    bgBot: '#1f3654',
  },
  {
    src: '/src/assets/images/poster_cosmos_drift_1798297283496.jpg',
    title: 'Cosmos Drift',
    accent: '#5eead4',
    bgTop: '#0b0e28',
    bgBot: '#213556',
  },
  {
    src: '/src/assets/images/poster_sunset_boulevard_1798297285146.jpg',
    title: 'Sunset Boulevard',
    accent: '#f5b963',
    bgTop: '#4c2459',
    bgBot: '#b85c4b',
  },
];

// Reusable math temporaries outside the render loop
const _tmpVec = new THREE.Vector3();
const _tmpLook = new THREE.Vector3();
const _raycaster = new THREE.Raycaster();
const _pointer = new THREE.Vector2();

function detectSoftwareGl(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export function mountCinemaScene(
  container: HTMLDivElement,
  callbacks: CinemaSceneCallbacks
): CinemaSceneHandle {
  const isSoftwareGl = detectSoftwareGl();
  const isMobile =
    typeof navigator !== 'undefined' &&
    (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
      (window.matchMedia?.('(pointer: coarse)').matches ?? false));

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x161f33);
  scene.fog = new THREE.FogExp2(0x1d273c, 0.009);

  const width = container.clientWidth || window.innerWidth;
  const height = container.clientHeight || window.innerHeight;
  const camera = new THREE.PerspectiveCamera(56, width / height, 0.1, 220);
  camera.position.set(0, 4.5, 34.0);

  const renderer = new THREE.WebGLRenderer({
    antialias: !isSoftwareGl && !isMobile,
    powerPreference: isMobile ? 'default' : 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.setPixelRatio(
    isSoftwareGl ? 1 : isMobile ? 0.85 : Math.min(window.devicePixelRatio, 1.25)
  );
  renderer.setSize(width, height);
  renderer.shadowMap.enabled = !isSoftwareGl && !isMobile;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.domElement.style.touchAction = 'none';
  container.appendChild(renderer.domElement);

  const maxAnisotropy = isMobile ? 1 : Math.min(4, renderer.capabilities.getMaxAnisotropy());

  // Skip heavy PMREM environment reflections on mobile / software GL for major FPS gains
  if (!isMobile && !isSoftwareGl) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.42;
    pmrem.dispose();
  }

  // Textures
  const limestoneTex = createLimestoneTexture(maxAnisotropy);
  const carpetTex = createArtDecoCarpetTexture(maxAnisotropy);
  const sidewalkTex = createSidewalkTexture(maxAnisotropy);
  const asphaltTex = createAsphaltTexture(maxAnisotropy);
  const acousticTex = createAcousticPanelTexture(maxAnisotropy);
  const menuTex = createConcessionMenuTexture();
  const marqueeMainTex = createHeaderSignTexture('GRAND MARQUEE', '#1c1217', '#f7d181');
  let marqueeBoardTex = createMarqueeSignTexture('SLIKER 2026', '', maxAnisotropy);
  const auditoriumSignTex = createHeaderSignTexture('AUDITORIUM  1', '#221319', '#f5cb73');

  // Shared materials
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xd9a441, metalness: 0.85, roughness: 0.24 });
  const darkMetalMat = new THREE.MeshStandardMaterial({ color: 0x26242b, metalness: 0.72, roughness: 0.36 });
  const limestoneMat = new THREE.MeshStandardMaterial({ map: limestoneTex, roughness: 0.85, metalness: 0.02 });
  const terracottaMat = new THREE.MeshStandardMaterial({ color: 0x6e252e, roughness: 0.76, metalness: 0.05 });
  const carpetMat = new THREE.MeshStandardMaterial({ map: carpetTex, roughness: 0.92, metalness: 0.02 });
  const velvetRedMat = new THREE.MeshStandardMaterial({ color: 0x8b1e2e, roughness: 0.86, metalness: 0.04 });
  const darkWoodMat = new THREE.MeshStandardMaterial({ color: 0x3b2318, roughness: 0.58, metalness: 0.08 });
  const acousticMat = new THREE.MeshStandardMaterial({ map: acousticTex, roughness: 0.92, metalness: 0.02 });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0xdbeeff,
    transparent: true,
    opacity: 0.34,
    roughness: 0.08,
    metalness: 0.08,
    depthWrite: false,
  });

  // Film controller for the giant curved cinema screen
  const film = createFilmController();
  film.onClipEnded((clipId) => callbacks.onClipEnded(clipId));

  // Track dynamic lights & animated elements
  const marqueeBulbs: THREE.MeshBasicMaterial[] = [];
  const auditoriumSconceLights: THREE.PointLight[] = [];
  const auditoriumOverheadLights: THREE.PointLight[] = [];
  const sconceBulbMats: THREE.MeshBasicMaterial[] = [];
  const sconceColorOn = new THREE.Color(0xffd58a);
  const sconceColorOff = new THREE.Color(0x160e0c);
  let hemiLightRef: THREE.HemisphereLight | null = null;
  let moonKeyRef: THREE.DirectionalLight | null = null;
  let rimLightRef: THREE.DirectionalLight | null = null;
  let screenBounceRef: THREE.PointLight | null = null;
  let marqueeBoardMat: THREE.MeshBasicMaterial | null = null;
  let screenMatRef: THREE.MeshBasicMaterial | null = null;
  let doorLeftGroup: THREE.Group | null = null;
  let doorRightGroup: THREE.Group | null = null;
  let currentDoorOpen = 0;
  let lightsDimmedTarget = false;
  let lightsDimFactor = 0.0;
  let theaterDarkFactor = 0.0;
  let projectorBeamMat: THREE.MeshBasicMaterial | null = null;
  let dustPoints: THREE.Points | null = null;
  const seatHitMeshes: THREE.Mesh[] = [];
  const seatHighlightRing = new THREE.Mesh(
    new THREE.RingGeometry(0.55, 0.72, 24),
    new THREE.MeshBasicMaterial({ color: 0xf7cf74, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthWrite: false })
  );
  seatHighlightRing.rotation.x = -Math.PI / 2;
  seatHighlightRing.visible = false;
  scene.add(seatHighlightRing);

  // Build Sky Dome & Horizon Cityscape
  function buildAtmosphere(): void {
    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = 64;
    skyCanvas.height = 256;
    const sctx = skyCanvas.getContext('2d')!;
    const g = sctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0.0, '#0a1020');
    g.addColorStop(0.35, '#172440');
    g.addColorStop(0.52, '#3a4263');
    g.addColorStop(0.59, '#7a5256');
    g.addColorStop(0.65, '#1b2232');
    g.addColorStop(1.0, '#121622');
    sctx.fillStyle = g;
    sctx.fillRect(0, 0, 64, 256);
    const skyTex = new THREE.CanvasTexture(skyCanvas);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    const skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(145, 24, 16),
      new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false })
    );
    scene.add(skyDome);

    // Subtle stars overhead
    const starPositions = new Float32Array(260 * 3);
    for (let i = 0; i < 260; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI * 0.42;
      const r = 128;
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = r * Math.cos(phi) + 6;
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    scene.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xfef0cb, size: 0.7, fog: false })));

    // Distant twilight city skyline silhouettes ringing the horizon
    const bldgMat = new THREE.MeshStandardMaterial({ color: 0x161d2e, roughness: 0.9, metalness: 0.1 });
    const winMat = new THREE.MeshBasicMaterial({ color: 0xf6cc78 });
    const cityGroup = new THREE.Group();
    const buildings = [
      [-46, 20, 11, 24, 12], [-34, 18, 10, 32, 12], [-26, 2, 12, 22, 14],
      [27, 4, 12, 27, 13], [36, 16, 10, 20, 12], [47, 22, 12, 30, 12],
      [-40, -18, 14, 34, 14], [-22, -38, 16, 28, 12], [0, -44, 18, 38, 14],
      [22, -38, 14, 24, 12], [40, -18, 14, 32, 12],
      [-36, 48, 14, 26, 10], [-14, 52, 16, 22, 10], [16, 52, 16, 30, 10], [38, 48, 14, 24, 10],
    ];
    for (const [bx, bz, bw, bh, bd] of buildings) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), bldgMat);
      m.position.set(bx, bh / 2 - 0.5, bz);
      cityGroup.add(m);
      // Warm distant lit windows on the side facing the plaza
      for (let row = 0; row < 4; row++) {
        for (let col = -1; col <= 1; col++) {
          if ((row + col + Math.abs(bx)) % 3 === 0) continue;
          const w = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.3), winMat);
          const wy = 5 + row * 4.5;
          if (wy >= bh - 2) continue;
          w.position.set(bx + col * 2.6, wy, bz + (bz < 20 ? bd / 2 + 0.08 : -bd / 2 - 0.08));
          if (bz >= 20) w.rotation.y = Math.PI;
          cityGroup.add(w);
        }
      }
    }
    scene.add(cityGroup);

    // Warm/Cool Lighting Rig
    const hemi = new THREE.HemisphereLight(0x7c97c7, 0x3b2c26, 0.72);
    hemiLightRef = hemi;
    scene.add(hemi);

    const moonKey = new THREE.DirectionalLight(0xf6e2c4, 1.05);
    moonKeyRef = moonKey;
    moonKey.position.set(-18, 28, 36);
    if (!isSoftwareGl && !isMobile) {
      moonKey.castShadow = true;
      moonKey.shadow.mapSize.set(1024, 1024);
      moonKey.shadow.camera.left = -28;
      moonKey.shadow.camera.right = 28;
      moonKey.shadow.camera.top = 28;
      moonKey.shadow.camera.bottom = -28;
      moonKey.shadow.bias = -0.0005;
      moonKey.shadow.normalBias = 0.02;
    }
    scene.add(moonKey);

    const rim = new THREE.DirectionalLight(0x6e8fd4, 0.45);
    rimLightRef = rim;
    rim.position.set(22, 16, -28);
    scene.add(rim);
  }

  function buildTree(x: number, z: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    // Stone planter box
    const planter = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.55, 2.1), limestoneMat);
    planter.position.y = 0.275;
    planter.castShadow = true;
    planter.receiveShadow = true;
    g.add(planter);

    const soil = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.12, 1.78), new THREE.MeshStandardMaterial({ color: 0x33271e, roughness: 0.95 }));
    soil.position.y = 0.54;
    g.add(soil);

    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.27, 2.5, 8), darkWoodMat);
    trunk.position.y = 1.75;
    trunk.castShadow = true;
    g.add(trunk);

    const leafColors = [0x2f5a3f, 0x3c6b47, 0x284c36];
    const offsets: Array<[number, number, number, number]> = [
      [0, 3.55, 0, 1.25],
      [-0.65, 3.1, 0.4, 0.88],
      [0.68, 3.05, -0.35, 0.92],
      [0.15, 4.15, 0.2, 0.78],
    ];
    offsets.forEach(([ox, oy, oz, r], i) => {
      const f = new THREE.Mesh(
        new THREE.DodecahedronGeometry(r, 0),
        new THREE.MeshStandardMaterial({ color: leafColors[i % leafColors.length], roughness: 0.88 })
      );
      f.position.set(ox, oy, oz);
      f.castShadow = true;
      g.add(f);
    });
    return g;
  }

  function buildStreetLamp(x: number, z: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.34, 0.7, 8), darkMetalMat);
    base.position.y = 0.35;
    g.add(base);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.14, 4.4, 8), darkMetalMat);
    pole.position.y = 2.75;
    pole.castShadow = true;
    g.add(pole);
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.045, 6, 12), brassMat);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 4.9;
    g.add(collar);
    const globe = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 12, 10),
      new THREE.MeshBasicMaterial({ color: 0xffe4aa })
    );
    globe.position.y = 5.25;
    g.add(globe);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.38, 0.24, 10), brassMat);
    cap.position.y = 5.62;
    g.add(cap);
    return g;
  }

  function loadPosterMaterial(asset: (typeof POSTER_ASSETS)[number]): THREE.MeshBasicMaterial {
    const fallbackTex = createFallbackPosterTexture(asset.title, asset.accent, asset.bgTop, asset.bgBot);
    const mat = new THREE.MeshBasicMaterial({ map: fallbackTex });
    const loader = new THREE.TextureLoader();
    loader.load(
      asset.src,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = maxAnisotropy;
        mat.map = tex;
        mat.needsUpdate = true;
      },
      undefined,
      () => {
        // Fallback procedural poster stays visible
      }
    );
    return mat;
  }

  function buildPosterFrame(asset: (typeof POSTER_ASSETS)[number]): THREE.Group {
    const g = new THREE.Group();
    const frame = new THREE.Mesh(new THREE.BoxGeometry(2.15, 2.85, 0.16), brassMat);
    g.add(frame);
    const back = new THREE.Mesh(new THREE.BoxGeometry(1.9, 2.6, 0.19), darkMetalMat);
    g.add(back);
    const poster = new THREE.Mesh(new THREE.PlaneGeometry(1.76, 2.38), loadPosterMaterial(asset));
    poster.position.z = 0.105;
    g.add(poster);
    return g;
  }

  function buildExteriorPlaza(): void {
    // Wide sidewalk plaza extending outward so the world never floats in a void
    const plaza = new THREE.Mesh(
      new THREE.BoxGeometry(110, 0.5, 42),
      new THREE.MeshStandardMaterial({ map: sidewalkTex, roughness: 0.9, metalness: 0.02 })
    );
    plaza.position.set(0, -0.25, 20);
    plaza.receiveShadow = true;
    scene.add(plaza);

    // Asphalt boulevard street in front of plaza
    const road = new THREE.Mesh(
      new THREE.PlaneGeometry(120, 14),
      new THREE.MeshStandardMaterial({ map: asphaltTex, roughness: 0.94, metalness: 0.02 })
    );
    road.rotation.x = -Math.PI / 2;
    road.position.set(0, -0.14, 37.2);
    road.receiveShadow = true;
    scene.add(road);

    // Curb strip
    const curb = new THREE.Mesh(new THREE.BoxGeometry(120, 0.16, 0.45), limestoneMat);
    curb.position.set(0, -0.06, 30.2);
    scene.add(curb);

    // Dashed yellow center lane markers
    const stripeMat = new THREE.MeshBasicMaterial({ color: 0xe3b448 });
    for (let x = -48; x <= 48; x += 6) {
      const s = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 0.22), stripeMat);
      s.rotation.x = -Math.PI / 2;
      s.position.set(x, -0.12, 37.2);
      scene.add(s);
    }

    // Opposite-side sidewalk & low distant barrier
    const farWalk = new THREE.Mesh(
      new THREE.BoxGeometry(120, 0.2, 6),
      new THREE.MeshStandardMaterial({ color: 0x3b3f4a, roughness: 0.9 })
    );
    farWalk.position.set(0, -0.08, 47);
    scene.add(farWalk);

    // Red velvet carpet leading from the street straight into the Grand Marquee doors
    const redCarpet = new THREE.Mesh(
      new THREE.BoxGeometry(6.2, 0.03, 14.0),
      new THREE.MeshStandardMaterial({ color: 0x8f1a28, roughness: 0.9, metalness: 0.02 })
    );
    redCarpet.position.set(0, 0.015, 23.0);
    redCarpet.receiveShadow = true;
    scene.add(redCarpet);

    // Gold runner border strips along carpet edges
    for (const side of [-1, 1]) {
      const trim = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.035, 14.0), brassMat);
      trim.position.set(side * 3.0, 0.017, 23.0);
      scene.add(trim);
    }

    // Brass stanchions with draped velvet ropes
    const ropeMat = new THREE.MeshStandardMaterial({ color: 0x731420, roughness: 0.85 });
    for (const side of [-1, 1]) {
      const zs = [18.5, 22.0, 25.5, 29.0];
      for (let i = 0; i < zs.length; i++) {
        const sx = side * 3.6;
        const sz = zs[i];
        const base = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.06, 12), brassMat);
        base.position.set(sx, 0.03, sz);
        scene.add(base);
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.95, 8), brassMat);
        post.position.set(sx, 0.5, sz);
        scene.add(post);
        const knob = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 8), brassMat);
        knob.position.set(sx, 1.0, sz);
        scene.add(knob);

        if (i < zs.length - 1) {
          const curve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(sx, 0.86, sz),
            new THREE.Vector3(sx, 0.6, (sz + zs[i + 1]) / 2),
            new THREE.Vector3(sx, 0.86, zs[i + 1]),
          ]);
          const rope = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.035, 6, false), ropeMat);
          scene.add(rope);
        }
      }
    }

    // Vintage Art Deco Ticket Booth outside the entrance (left flank)
    const booth = new THREE.Group();
    booth.position.set(-6.7, 0, 18.6);
    const boothBase = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.22, 1.08, 8), terracottaMat);
    boothBase.position.y = 0.54;
    boothBase.castShadow = true;
    booth.add(boothBase);
    const counter = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.25, 0.1, 8), brassMat);
    counter.position.y = 1.1;
    booth.add(counter);
    const boothGlass = new THREE.Mesh(new THREE.CylinderGeometry(1.02, 1.02, 1.25, 8), glassMat);
    boothGlass.position.y = 1.75;
    booth.add(boothGlass);
    const boothRoof = new THREE.Mesh(new THREE.ConeGeometry(1.38, 0.85, 8), brassMat);
    boothRoof.position.y = 2.8;
    booth.add(boothRoof);
    const ticketsSign = new THREE.Mesh(
      new THREE.PlaneGeometry(1.6, 0.34),
      new THREE.MeshBasicMaterial({ map: createHeaderSignTexture('TICKETS', '#1b1418', '#f5cb73') })
    );
    ticketsSign.position.set(0, 2.52, 1.15);
    booth.add(ticketsSign);
    scene.add(booth);

    // Streetlamps & composite trees flanking the cinema
    scene.add(buildStreetLamp(-10.5, 29.0));
    scene.add(buildStreetLamp(10.5, 29.0));
    scene.add(buildStreetLamp(-19.5, 22.0));
    scene.add(buildStreetLamp(19.5, 22.0));

    scene.add(buildTree(-17.8, 26.8));
    scene.add(buildTree(17.8, 26.8));
    scene.add(buildTree(-11.8, 19.2));
    scene.add(buildTree(11.8, 19.2));

    // Grand Art Deco Cinema Facade Wall (with wide open entrance doorway [-3.4, 3.4])
    const facadeY = 12.6;
    const wingW = 15.2 - DOORWAY.halfWidth;
    for (const side of [-1, 1]) {
      const wx = side * (DOORWAY.halfWidth + wingW / 2);
      const wing = new THREE.Mesh(new THREE.BoxGeometry(wingW, facadeY, 1.3), limestoneMat);
      wing.position.set(wx, facadeY / 2, 16.0);
      wing.castShadow = true;
      wing.receiveShadow = true;
      scene.add(wing);

      // Vertical fluted Art Deco pilasters
      for (const px of [side * 4.2, side * 9.8, side * 14.3]) {
        const pilaster = new THREE.Mesh(new THREE.BoxGeometry(1.15, facadeY + 1.2, 1.65), terracottaMat);
        pilaster.position.set(px, (facadeY + 1.2) / 2, 16.1);
        pilaster.castShadow = true;
        scene.add(pilaster);
        const cap = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.45, 1.85), brassMat);
        cap.position.set(px, facadeY + 1.2, 16.1);
        scene.add(cap);
      }
    }

    // Lintel above entrance doorway
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(DOORWAY.halfWidth * 2 + 0.4, 8.2, 1.3), limestoneMat);
    lintel.position.set(0, 4.4 + 4.1, 16.0);
    lintel.castShadow = true;
    scene.add(lintel);

    // Art Deco stepped central crown tower rising high above the marquee
    const crown1 = new THREE.Mesh(new THREE.BoxGeometry(16.0, 2.4, 1.8), terracottaMat);
    crown1.position.set(0, 13.8, 15.95);
    scene.add(crown1);
    const crown2 = new THREE.Mesh(new THREE.BoxGeometry(10.5, 3.0, 1.9), limestoneMat);
    crown2.position.set(0, 16.3, 15.95);
    scene.add(crown2);
    const crownTrim = new THREE.Mesh(new THREE.BoxGeometry(11.0, 0.35, 2.1), brassMat);
    crownTrim.position.set(0, 17.85, 15.95);
    scene.add(crownTrim);

    // Towering illuminated "GRAND MARQUEE" crest sign
    const crestSign = new THREE.Mesh(
      new THREE.PlaneGeometry(11.8, 2.3),
      new THREE.MeshBasicMaterial({ map: marqueeMainTex })
    );
    crestSign.position.set(0, 11.4, 16.75);
    scene.add(crestSign);

    // Giant cantilevered illuminated marquee canopy over the red carpet
    const canopyGroup = new THREE.Group();
    canopyGroup.position.set(0, 5.15, 18.6);
    const canopyBody = new THREE.Mesh(new THREE.BoxGeometry(13.6, 1.75, 4.8), terracottaMat);
    canopyBody.castShadow = true;
    canopyGroup.add(canopyBody);
    const canopyTrimTop = new THREE.Mesh(new THREE.BoxGeometry(13.9, 0.18, 5.05), brassMat);
    canopyTrimTop.position.y = 0.92;
    canopyGroup.add(canopyTrimTop);
    const canopyTrimBot = new THREE.Mesh(new THREE.BoxGeometry(13.9, 0.18, 5.05), brassMat);
    canopyTrimBot.position.y = -0.92;
    canopyGroup.add(canopyTrimBot);

    // Backlit marquee board facing the street
    marqueeBoardMat = new THREE.MeshBasicMaterial({ map: marqueeBoardTex });
    const frontBoard = new THREE.Mesh(new THREE.PlaneGeometry(12.2, 1.48), marqueeBoardMat);
    frontBoard.position.set(0, 0, 2.43);
    canopyGroup.add(frontBoard);

    // Side boards
    for (const side of [-1, 1]) {
      const sideBoard = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 1.48), marqueeBoardMat);
      sideBoard.position.set(side * 6.83, 0, 0);
      sideBoard.rotation.y = side * Math.PI / 2;
      canopyGroup.add(sideBoard);
    }

    // Chasing warm golden marquee bulbs lining front bottom edge & underside
    const bulbGeo = new THREE.SphereGeometry(0.11, 8, 8);
    for (let i = -12; i <= 12; i++) {
      const bMat = new THREE.MeshBasicMaterial({ color: 0xffdf8e });
      marqueeBulbs.push(bMat);
      const b = new THREE.Mesh(bulbGeo, bMat);
      b.position.set(i * 0.54, -0.98, 2.48);
      canopyGroup.add(b);
    }
    // Under-canopy warm glow illuminating the red carpet entrance
    const canopyLight = new THREE.PointLight(0xffcf82, 24, 22, 1.4);
    canopyLight.position.set(0, -1.2, 1.0);
    canopyGroup.add(canopyLight);
    scene.add(canopyGroup);

    // Double Glass Sliding Entrance Doors (smoothly slide apart as player approaches!)
    doorLeftGroup = new THREE.Group();
    doorRightGroup = new THREE.Group();
    const makeDoorLeaf = (side: number): THREE.Group => {
      const leaf = new THREE.Group();
      const panel = new THREE.Mesh(new THREE.BoxGeometry(3.2, 4.15, 0.12), glassMat);
      panel.position.set(side * 1.65, 2.08, 0);
      leaf.add(panel);
      const topBar = new THREE.Mesh(new THREE.BoxGeometry(3.25, 0.22, 0.18), brassMat);
      topBar.position.set(side * 1.65, 4.12, 0);
      leaf.add(topBar);
      const botBar = new THREE.Mesh(new THREE.BoxGeometry(3.25, 0.35, 0.18), brassMat);
      botBar.position.set(side * 1.65, 0.18, 0);
      leaf.add(botBar);
      const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.2, 8), brassMat);
      handle.position.set(side * 0.32, 1.35, 0.16);
      leaf.add(handle);
      return leaf;
    };
    doorLeftGroup.add(makeDoorLeaf(-1));
    doorLeftGroup.position.set(0, 0, 16.0);
    doorRightGroup.add(makeDoorLeaf(1));
    doorRightGroup.position.set(0, 0, 16.0);
    scene.add(doorLeftGroup, doorRightGroup);

    // Illuminated Movie Poster Display Cases flanking the entrance
    const p1 = buildPosterFrame(POSTER_ASSETS[0]);
    p1.position.set(-7.1, 2.5, 16.72);
    const p2 = buildPosterFrame(POSTER_ASSETS[1]);
    p2.position.set(-12.0, 2.5, 16.72);
    const p3 = buildPosterFrame(POSTER_ASSETS[2]);
    p3.position.set(7.1, 2.5, 16.72);
    const p4 = buildPosterFrame(POSTER_ASSETS[0]);
    p4.position.set(12.0, 2.5, 16.72);
    scene.add(p1, p2, p3, p4);
  }

  function buildGrandLobby(): void {
    // Patterned crimson-and-gold Art Deco carpet floor
    const floor = new THREE.Mesh(new THREE.BoxGeometry(29.8, 0.2, 10.6), carpetMat);
    floor.position.set(0, -0.1, 11.0);
    floor.receiveShadow = true;
    scene.add(floor);

    // Side walls & ceiling
    const ceiling = new THREE.Mesh(new THREE.BoxGeometry(30.4, 0.5, 10.8), new THREE.MeshStandardMaterial({ color: 0x24191e, roughness: 0.9 }));
    ceiling.position.set(0, 7.6, 11.0);
    scene.add(ceiling);

    for (const side of [-1, 1]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(0.8, 8.2, 11.2), limestoneMat);
      wall.position.set(side * 14.8, 4.0, 11.0);
      wall.receiveShadow = true;
      scene.add(wall);

      const wainscot = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.5, 11.0), darkWoodMat);
      wainscot.position.set(side * 14.7, 0.75, 11.0);
      scene.add(wainscot);
    }

    // Dividing wall between lobby and auditorium (z = 6.0), wide archway [-4.1, 4.1]
    const divWingW = 15.0 - DOORWAY.archHalfWidth;
    for (const side of [-1, 1]) {
      const wx = side * (DOORWAY.archHalfWidth + divWingW / 2);
      const wall = new THREE.Mesh(new THREE.BoxGeometry(divWingW, 8.4, 0.9), terracottaMat);
      wall.position.set(wx, 4.2, 6.0);
      wall.receiveShadow = true;
      scene.add(wall);
    }
    const archLintel = new THREE.Mesh(new THREE.BoxGeometry(DOORWAY.archHalfWidth * 2 + 0.5, 3.6, 0.95), terracottaMat);
    archLintel.position.set(0, 6.4, 6.0);
    scene.add(archLintel);

    // Velvet curtains flanking the auditorium archway
    for (const side of [-1, 1]) {
      const drape = new THREE.Mesh(new THREE.BoxGeometry(0.95, 4.8, 1.15), velvetRedMat);
      drape.position.set(side * 3.85, 2.4, 6.0);
      scene.add(drape);
    }

    const audSign = new THREE.Mesh(
      new THREE.PlaneGeometry(6.8, 1.25),
      new THREE.MeshBasicMaterial({ map: auditoriumSignTex })
    );
    audSign.position.set(0, 5.45, 6.52);
    scene.add(audSign);

    // Central brass Art Deco chandelier
    const chand = new THREE.Group();
    chand.position.set(0, 6.2, 11.2);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.4, 8), brassMat);
    stem.position.y = 0.7;
    chand.add(stem);
    const ring1 = new THREE.Mesh(new THREE.TorusGeometry(1.55, 0.09, 8, 24), brassMat);
    ring1.rotation.x = Math.PI / 2;
    chand.add(ring1);
    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.07, 8, 20), brassMat);
    ring2.rotation.x = Math.PI / 2;
    ring2.position.y = -0.5;
    chand.add(ring2);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 8), new THREE.MeshBasicMaterial({ color: 0xffebb0 }));
      bulb.position.set(Math.cos(a) * 1.55, 0.05, Math.sin(a) * 1.55);
      chand.add(bulb);
    }
    const chandLight = new THREE.PointLight(0xffcf88, 22, 24, 1.2);
    chandLight.position.y = -0.6;
    chand.add(chandLight);
    scene.add(chand);

    // Concession Stand (right side of lobby)
    const stand = new THREE.Group();
    stand.position.set(CONCESSION_STAND.x, 0, CONCESSION_STAND.z);

    const counterBody = new THREE.Mesh(new THREE.BoxGeometry(4.4, 1.22, 4.2), darkWoodMat);
    counterBody.position.y = 0.61;
    counterBody.castShadow = true;
    counterBody.receiveShadow = true;
    stand.add(counterBody);

    const counterTop = new THREE.Mesh(new THREE.BoxGeometry(4.65, 0.12, 4.45), brassMat);
    counterTop.position.y = 1.25;
    stand.add(counterTop);

    // Illuminated Glass Popcorn Machine on the counter
    const popBase = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.48, 1.1), terracottaMat);
    popBase.position.set(-1.3, 1.54, -0.4);
    stand.add(popBase);
    const popGlass = new THREE.Mesh(new THREE.BoxGeometry(1.05, 1.15, 1.05), glassMat);
    popGlass.position.set(-1.3, 2.35, -0.4);
    stand.add(popGlass);
    const popHeap = new THREE.Mesh(
      new THREE.SphereGeometry(0.46, 10, 8),
      new THREE.MeshStandardMaterial({ color: 0xf6de8b, roughness: 0.85, emissive: 0x5c3e08, emissiveIntensity: 0.35 })
    );
    popHeap.scale.set(1, 0.72, 1);
    popHeap.position.set(-1.3, 1.92, -0.4);
    stand.add(popHeap);
    const popCap = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.25, 1.2), terracottaMat);
    popCap.position.set(-1.3, 3.02, -0.4);
    stand.add(popCap);

    // Menu board mounted behind counter
    const menuBoard = new THREE.Mesh(
      new THREE.PlaneGeometry(3.8, 1.9),
      new THREE.MeshBasicMaterial({ map: menuTex })
    );
    menuBoard.position.set(4.9, 3.8, 0);
    menuBoard.rotation.y = -Math.PI / 2;
    stand.add(menuBoard);
    scene.add(stand);

    // Left lobby decorative poster island
    const island = new THREE.Group();
    island.position.set(-11.7, 0, 10.9);
    const ped = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.8, 2.4), terracottaMat);
    ped.position.y = 0.4;
    island.add(ped);
    const pedTrim = new THREE.Mesh(new THREE.BoxGeometry(3.75, 0.1, 2.55), brassMat);
    pedTrim.position.y = 0.82;
    island.add(pedTrim);
    const lp1 = buildPosterFrame(POSTER_ASSETS[2]);
    lp1.position.set(0, 2.25, 0);
    lp1.rotation.y = Math.PI / 2;
    island.add(lp1);
    scene.add(island);
  }

  function buildAuditorium(): void {
    // Rear flat promenade floor (z: 2.6..6.0 at y = 0)
    const promenade = new THREE.Mesh(new THREE.BoxGeometry(30.0, 0.3, 3.6), carpetMat);
    promenade.position.set(0, -0.15, 4.3);
    promenade.receiveShadow = true;
    scene.add(promenade);

    // Sloped stadium floor from z = 2.6 (y = 0) down to z = -13.4 (y = -2.55)
    const slopeLenZ = AUDITORIUM_FLOOR.backZ - AUDITORIUM_FLOOR.frontZ;
    const dropY = AUDITORIUM_FLOOR.backY - AUDITORIUM_FLOOR.frontY;
    const hypLen = Math.sqrt(slopeLenZ * slopeLenZ + dropY * dropY);
    const slopeAngle = Math.atan2(dropY, slopeLenZ);
    const slopedFloor = new THREE.Mesh(new THREE.BoxGeometry(30.0, 0.35, hypLen), carpetMat);
    slopedFloor.position.set(
      0,
      (AUDITORIUM_FLOOR.backY + AUDITORIUM_FLOOR.frontY) / 2 - 0.175,
      (AUDITORIUM_FLOOR.backZ + AUDITORIUM_FLOOR.frontZ) / 2
    );
    slopedFloor.rotation.x = slopeAngle;
    slopedFloor.receiveShadow = true;
    scene.add(slopedFloor);

    // Subtle warm golden aisle floor guide strips
    const stripMat = new THREE.MeshBasicMaterial({ color: 0xd9a441 });
    for (const sx of [-1.55, 1.55, -10.1, 10.1]) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.04, hypLen), stripMat);
      strip.position.set(
        sx,
        (AUDITORIUM_FLOOR.backY + AUDITORIUM_FLOOR.frontY) / 2 + 0.025,
        (AUDITORIUM_FLOOR.backZ + AUDITORIUM_FLOOR.frontZ) / 2
      );
      strip.rotation.x = slopeAngle;
      scene.add(strip);
    }

    // Flat orchestra floor ahead of seats
    const orchestra = new THREE.Mesh(new THREE.BoxGeometry(30.0, 0.35, 6.2), carpetMat);
    orchestra.position.set(0, AUDITORIUM_FLOOR.frontY - 0.175, -16.4);
    orchestra.receiveShadow = true;
    scene.add(orchestra);

    // Raised Stage / Screen Apron
    const stage = new THREE.Mesh(
      new THREE.BoxGeometry(30.0, 1.0, 4.4),
      new THREE.MeshStandardMaterial({ color: 0x1a1419, roughness: 0.72 })
    );
    stage.position.set(0, SCREEN_CONFIG.stageTopY - 0.5, -20.0);
    stage.receiveShadow = true;
    scene.add(stage);

    const stageLip = new THREE.Mesh(new THREE.BoxGeometry(28.0, 0.08, 0.18), brassMat);
    stageLip.position.set(0, SCREEN_CONFIG.stageTopY + 0.02, -17.85);
    scene.add(stageLip);

    // Auditorium Side Walls, Back Screen Wall, and Ceiling
    for (const side of [-1, 1]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(0.9, 19.0, 29.0), acousticMat);
      wall.position.set(side * 15.0, 5.8, -8.2);
      wall.receiveShadow = true;
      scene.add(wall);

      // Brass wall sconces running down each side wall
      for (const sz of [2.5, -3.5, -9.5, -15.5]) {
        const sconce = new THREE.Group();
        sconce.position.set(side * 14.42, 4.2, sz);
        const plate = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.75, 0.32), brassMat);
        sconce.add(plate);
        const glowMat = new THREE.MeshBasicMaterial({ color: 0xffd58a });
        sconceBulbMats.push(glowMat);
        const glow = new THREE.Mesh(
          new THREE.CylinderGeometry(0.12, 0.18, 0.52, 8),
          glowMat
        );
        glow.position.x = -side * 0.16;
        sconce.add(glow);
        scene.add(sconce);
      }
    }

    const backWall = new THREE.Mesh(new THREE.BoxGeometry(31.0, 19.0, 1.0), new THREE.MeshStandardMaterial({ color: 0x0e0b10, roughness: 0.95 }));
    backWall.position.set(0, 5.8, -21.8);
    scene.add(backWall);

    const audCeiling = new THREE.Mesh(new THREE.BoxGeometry(31.0, 0.7, 29.5), new THREE.MeshStandardMaterial({ color: 0x100d13, roughness: 0.95 }));
    audCeiling.position.set(0, 14.2, -8.2);
    scene.add(audCeiling);

    // Consolidated house lights (2 instead of 11 PointLights for huge mobile FPS gain!)
    const audBackLight = new THREE.PointLight(0xffe1b0, 32, 38, 1.15);
    audBackLight.position.set(0, 12.2, -1.5);
    scene.add(audBackLight);
    auditoriumOverheadLights.push(audBackLight);

    const audFrontLight = new THREE.PointLight(0xffd28c, 28, 38, 1.15);
    audFrontLight.position.set(0, 12.0, -12.5);
    scene.add(audFrontLight);
    auditoriumSconceLights.push(audFrontLight);

    // Draped crimson velvet curtains framing the massive IMAX-scale curved screen
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const pleat = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.64, 15.6, 10), velvetRedMat);
        pleat.position.set(side * (12.85 + i * 0.85), 5.6, -19.25 + i * 0.14);
        scene.add(pleat);
      }
    }
    // Top valance curtain across top of proscenium arch
    const valance = new THREE.Mesh(new THREE.BoxGeometry(29.0, 1.55, 0.9), velvetRedMat);
    valance.position.set(0, 13.05, -19.0);
    scene.add(valance);
    const valanceTrim = new THREE.Mesh(new THREE.BoxGeometry(29.0, 0.15, 0.95), brassMat);
    valanceTrim.position.set(0, 12.25, -19.0);
    scene.add(valanceTrim);

    // Massive Curved 16:9 Cinema Screen
    const screenGeo = new THREE.PlaneGeometry(SCREEN_CONFIG.width, SCREEN_CONFIG.height, 24, 1);
    const pos = screenGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const u = pos.getX(i) / (SCREEN_CONFIG.width / 2); // -1..1
      pos.setZ(i, u * u * SCREEN_CONFIG.curveDepth);
    }
    screenGeo.computeVertexNormals();

    screenMatRef = new THREE.MeshBasicMaterial({ map: film.texture, toneMapped: false });
    const screenMesh = new THREE.Mesh(screenGeo, screenMatRef);
    screenMesh.position.set(SCREEN_CONFIG.centerX, SCREEN_CONFIG.centerY, SCREEN_CONFIG.z);
    scene.add(screenMesh);

    // Soft screen glow illuminating the dark auditorium
    const screenBounce = new THREE.PointLight(0xd9d2ff, 18, 38, 1.18);
    screenBounce.position.set(0, 5.4, -14.8);
    screenBounceRef = screenBounce;
    scene.add(screenBounce);

    // Projector Booth window & volumetric beam overhead at rear wall
    const boothWindow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.8, 1.1),
      new THREE.MeshBasicMaterial({ color: 0xfff2d2 })
    );
    boothWindow.position.set(0, 7.2, 5.48);
    boothWindow.rotation.y = Math.PI;
    scene.add(boothWindow);

    const beamGeo = new THREE.ConeGeometry(9.2, 25.4, 16, 1, true);
    beamGeo.translate(0, -12.7, 0);
    beamGeo.rotateX(Math.PI / 2 - 0.08);
    projectorBeamMat = new THREE.MeshBasicMaterial({
      color: 0xf7e7c8,
      transparent: true,
      opacity: 0.055,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const beam = new THREE.Mesh(beamGeo, projectorBeamMat);
    beam.position.set(0, 6.9, 5.3);
    scene.add(beam);

    // Floating gentle dust motes inside the projector beam
    const dustCount = isMobile ? 36 : 75;
    const dustArr = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i++) {
      dustArr[i * 3] = (Math.random() - 0.5) * 14;
      dustArr[i * 3 + 1] = 2.0 + Math.random() * 6.5;
      dustArr[i * 3 + 2] = -16 + Math.random() * 20;
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustArr, 3));
    dustPoints = new THREE.Points(
      dustGeo,
      new THREE.PointsMaterial({ color: 0xffefc9, size: 0.09, transparent: true, opacity: 0.35, depthWrite: false })
    );
    scene.add(dustPoints);

    // 60 Composite Plush Velvet Cinema Seats rendered via InstancedMesh (6 draw calls total vs 480!)
    const seatBaseGeo = new THREE.BoxGeometry(0.18, 0.36, 0.42);
    const seatCushionGeo = new THREE.BoxGeometry(0.92, 0.18, 0.72);
    const seatBackGeo = new THREE.BoxGeometry(0.92, 0.94, 0.18);
    const armGeo = new THREE.BoxGeometry(0.13, 0.46, 0.68);
    const armCapGeo = new THREE.BoxGeometry(0.16, 0.06, 0.72);
    const headrestGeo = new THREE.BoxGeometry(0.76, 0.16, 0.22);
    const hitGeo = new THREE.BoxGeometry(1.15, 1.35, 1.05);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });

    const seatVelvetMat = new THREE.MeshStandardMaterial({ color: 0x8e1b2c, roughness: 0.85, metalness: 0.05 });
    const seatTrimMat = new THREE.MeshStandardMaterial({ color: 0x2c1b18, roughness: 0.6, metalness: 0.12 });

    const seatCount = SEATS.length;
    const pedInst = new THREE.InstancedMesh(seatBaseGeo, darkMetalMat, seatCount);
    const cushInst = new THREE.InstancedMesh(seatCushionGeo, seatVelvetMat, seatCount);
    const backInst = new THREE.InstancedMesh(seatBackGeo, seatVelvetMat, seatCount);
    const headInst = new THREE.InstancedMesh(headrestGeo, brassMat, seatCount);
    const armInst = new THREE.InstancedMesh(armGeo, seatTrimMat, seatCount * 2);
    const capInst = new THREE.InstancedMesh(armCapGeo, darkWoodMat, seatCount * 2);

    const seatMatrix = new THREE.Matrix4();
    const partMatrix = new THREE.Matrix4();
    const localPos = new THREE.Vector3();
    const localQuat = new THREE.Quaternion();
    const localEuler = new THREE.Euler();
    const oneScale = new THREE.Vector3(1, 1, 1);

    SEATS.forEach((s, i) => {
      seatMatrix.makeRotationY(s.facingYaw);
      seatMatrix.setPosition(s.x, s.floorY, s.z);

      partMatrix.copy(seatMatrix).multiply(
        new THREE.Matrix4().compose(localPos.set(0, 0.18, 0.06), localQuat.identity(), oneScale)
      );
      pedInst.setMatrixAt(i, partMatrix);

      partMatrix.copy(seatMatrix).multiply(
        new THREE.Matrix4().compose(localPos.set(0, 0.44, -0.02), localQuat.identity(), oneScale)
      );
      cushInst.setMatrixAt(i, partMatrix);

      localEuler.set(0.14, 0, 0);
      localQuat.setFromEuler(localEuler);
      partMatrix.copy(seatMatrix).multiply(
        new THREE.Matrix4().compose(localPos.set(0, 0.88, 0.34), localQuat, oneScale)
      );
      backInst.setMatrixAt(i, partMatrix);

      partMatrix.copy(seatMatrix).multiply(
        new THREE.Matrix4().compose(localPos.set(0, 1.34, 0.4), localQuat.identity(), oneScale)
      );
      headInst.setMatrixAt(i, partMatrix);

      [-1, 1].forEach((side, j) => {
        const idx = i * 2 + j;
        partMatrix.copy(seatMatrix).multiply(
          new THREE.Matrix4().compose(localPos.set(side * 0.51, 0.52, 0.02), localQuat.identity(), oneScale)
        );
        armInst.setMatrixAt(idx, partMatrix);

        partMatrix.copy(seatMatrix).multiply(
          new THREE.Matrix4().compose(localPos.set(side * 0.51, 0.76, 0.02), localQuat.identity(), oneScale)
        );
        capInst.setMatrixAt(idx, partMatrix);
      });

      // Invisible click hit box for easy mouse/touch seat selection (0 draw calls!)
      const hit = new THREE.Mesh(hitGeo, hitMat);
      hit.position.set(s.x, s.floorY + 0.7, s.z);
      hit.rotation.y = s.facingYaw;
      hit.userData = { seatId: s.id };
      scene.add(hit);
      seatHitMeshes.push(hit);
    });

    [pedInst, cushInst, backInst, headInst, armInst, capInst].forEach((im) => {
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      scene.add(im);
    });
  }

  buildAtmosphere();
  buildExteriorPlaza();
  buildGrandLobby();
  buildAuditorium();

  // Player rigs
  let localPlayerId = '';
  let localRig: CharacterRig | null = null;
  let localX: number = SPAWN_POINT.x;
  let localY: number = SPAWN_POINT.y;
  let localZ: number = SPAWN_POINT.z;
  let localYaw: number = SPAWN_POINT.yaw;
  let localSeatId: string | null = null;
  let localZone: 'plaza' | 'lobby' | 'auditorium' = 'plaza';
  let localHasPopcorn = false;
  let lastMoveSendMs = 0;
  let lastSentMoving = false;
  let inputEnabled = false;
  let activePrompt: InteractionPrompt | null = null;
  let occupiedSeatIds = new Set<string>();

  const remoteRigs = new Map<string, CharacterRig>();
  const remoteSeats = new Map<string, string>();

  function recomputeOccupiedSeats(): void {
    const next = new Set<string>();
    if (localSeatId) next.add(localSeatId);
    for (const sId of remoteSeats.values()) next.add(sId);
    occupiedSeatIds = next;
  }

  // Camera state
  let cameraMode: CameraMode = 'follow';
  let camYaw = 0; // 0 looks toward -Z (straight into the cinema facade!)
  let camPitch = 0.24;
  let camDistance = 9.2;
  let isDragging = false;
  let dragMoved = false;
  let lastPointerX = 0;
  let lastPointerY = 0;

  // Input state
  const keys = new Set<string>();
  let virtualForward = 0;
  let virtualRight = 0;

  function onKeyDown(e: KeyboardEvent): void {
    if (!inputEnabled) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    keys.add(e.code);
  }
  function onKeyUp(e: KeyboardEvent): void {
    keys.delete(e.code);
  }
  function onPointerDown(e: PointerEvent): void {
    isDragging = true;
    dragMoved = false;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
  }
  function onPointerMove(e: PointerEvent): void {
    if (!isDragging) return;
    const dx = e.clientX - lastPointerX;
    const dy = e.clientY - lastPointerY;
    if (Math.abs(dx) + Math.abs(dy) > 3) dragMoved = true;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    camYaw -= dx * 0.0055;
    camPitch = THREE.MathUtils.clamp(camPitch + dy * 0.0042, -0.35, 0.95);
  }
  function onPointerUp(e: PointerEvent): void {
    if (isDragging && !dragMoved && inputEnabled) {
      // Raycast seat clicks
      const rect = renderer.domElement.getBoundingClientRect();
      _pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_pointer, camera);
      const hits = _raycaster.intersectObjects(seatHitMeshes, false);
      if (hits.length > 0) {
        const seatId = hits[0].object.userData?.seatId as string | undefined;
        if (seatId && !occupiedSeatIds.has(seatId)) {
          callbacks.onSeatClick(seatId);
        }
      }
    }
    isDragging = false;
  }
  function onWheel(e: WheelEvent): void {
    camDistance = THREE.MathUtils.clamp(camDistance + e.deltaY * 0.006, 3.6, 15.0);
  }
  function onResize(): void {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  }

  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('wheel', onWheel, { passive: true });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('resize', onResize);

  // Also guard against lost WebGL context
  renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
  });

  // Update marquee board signage when playback channel/state changes
  function updateMarqueeBoard(pb: CinemaPlaybackState): void {
    if (!marqueeBoardMat) return;
    const topLine =
      pb.mode === 'kick' ? `${pb.channel.toUpperCase()} ${pb.year}` : 'FEATURE SHORTS';
    const oldMap = marqueeBoardMat.map;
    marqueeBoardTex = createMarqueeSignTexture(topLine, '', maxAnisotropy);
    marqueeBoardMat.map = marqueeBoardTex;
    marqueeBoardMat.needsUpdate = true;
    oldMap?.dispose();
  }

  // Animation loop with software-WebGL pacing per Three.js skill
  const clock = new THREE.Clock();
  let frameId = 0;
  let disposed = false;
  let lastProgressEmitMs = 0;

  function scheduleNext(): void {
    if (disposed) return;
    if (isSoftwareGl) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(tick, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    } else {
      frameId = requestAnimationFrame(tick);
    }
  }

  let lastMarqueeWave = -1;

  function tick(): void {
    if (disposed) return;
    const dt = Math.min(0.08, clock.getDelta());
    const elapsed = clock.elapsedTime;
    const nowMs = performance.now();

    // Animate chasing marquee bulbs only when wave steps (8Hz instead of 60Hz)
    const marqueeWave = Math.floor(elapsed * 8);
    if (marqueeWave !== lastMarqueeWave) {
      lastMarqueeWave = marqueeWave;
      for (let i = 0; i < marqueeBulbs.length; i++) {
        const wave = (marqueeWave + i) % 3;
        marqueeBulbs[i].color.setHex(wave === 0 ? 0xfff3c4 : wave === 1 ? 0xf5b947 : 0xb37421);
      }
    }

    // Smoothly turn auditorium lights completely dark when movie plays, then back up at the end
    lightsDimFactor = THREE.MathUtils.damp(lightsDimFactor, lightsDimmedTarget ? 1 : 0, 2.2, dt);
    const shouldGoTheaterDark = lightsDimmedTarget && localZone === 'auditorium';
    theaterDarkFactor = THREE.MathUtils.damp(theaterDarkFactor, shouldGoTheaterDark ? 1 : 0, 2.0, dt);

    const sconceIntensity = THREE.MathUtils.lerp(28.0, 0.0, lightsDimFactor);
    const overheadIntensity = THREE.MathUtils.lerp(32.0, 0.0, lightsDimFactor);
    for (const l of auditoriumSconceLights) l.intensity = sconceIntensity;
    for (const l of auditoriumOverheadLights) l.intensity = overheadIntensity;
    for (const m of sconceBulbMats) m.color.lerpColors(sconceColorOn, sconceColorOff, lightsDimFactor);

    // Drop ambient fill inside the auditorium so only the giant glowing screen lights the room
    if (hemiLightRef) hemiLightRef.intensity = THREE.MathUtils.lerp(0.72, 0.06, theaterDarkFactor);
    if (moonKeyRef) moonKeyRef.intensity = THREE.MathUtils.lerp(1.05, 0.04, theaterDarkFactor);
    if (rimLightRef) rimLightRef.intensity = THREE.MathUtils.lerp(0.45, 0.02, theaterDarkFactor);
    if (!isMobile && !isSoftwareGl) {
      scene.environmentIntensity = THREE.MathUtils.lerp(0.42, 0.02, theaterDarkFactor);
    }
    if (screenBounceRef) screenBounceRef.intensity = THREE.MathUtils.lerp(12.0, 24.0, lightsDimFactor);
    if (projectorBeamMat) projectorBeamMat.opacity = THREE.MathUtils.lerp(0.012, 0.095, lightsDimFactor);
    if (dustPoints) dustPoints.rotation.y = Math.sin(elapsed * 0.15) * 0.04;

    // Auto-slide double glass doors open if ANY character approaches
    let someoneNearDoor = Math.abs(localX) < 5.8 && Math.abs(localZ - 16.0) < 5.5;
    if (!someoneNearDoor) {
      for (const r of remoteRigs.values()) {
        if (Math.abs(r.root.position.x) < 5.8 && Math.abs(r.root.position.z - 16.0) < 5.5) {
          someoneNearDoor = true;
          break;
        }
      }
    }
    currentDoorOpen = THREE.MathUtils.damp(currentDoorOpen, someoneNearDoor ? 1 : 0, 7, dt);
    if (doorLeftGroup && doorRightGroup) {
      doorLeftGroup.position.x = -currentDoorOpen * 2.65;
      doorRightGroup.position.x = currentDoorOpen * 2.65;
    }

    // Local player free movement
    if (localRig && inputEnabled) {
      let fwd = virtualForward;
      let right = virtualRight;
      if (keys.has('KeyW') || keys.has('ArrowUp')) fwd += 1;
      if (keys.has('KeyS') || keys.has('ArrowDown')) fwd -= 1;
      if (keys.has('KeyD') || keys.has('ArrowRight')) right += 1;
      if (keys.has('KeyA') || keys.has('ArrowLeft')) right -= 1;

      const moving = Math.abs(fwd) > 0.05 || Math.abs(right) > 0.05;
      if (moving) {
        const len = Math.max(1, Math.hypot(fwd, right));
        fwd /= len;
        right /= len;

        // Movement relative to current camera yaw
        const sinY = Math.sin(camYaw);
        const cosY = Math.cos(camYaw);
        const moveX = (-sinY * fwd + cosY * right);
        const moveZ = (-cosY * fwd - sinY * right);

        const speed = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 8.2 : 5.4;
        const resolved = resolvePlayerCollisions(localX + moveX * speed * dt, localZ + moveZ * speed * dt, 0.45);
        localX = resolved.x;
        localZ = resolved.z;
        localY = getGroundHeightAt(localX, localZ);
        localYaw = Math.atan2(-moveX, -moveZ);

        // Stand up automatically if walking away from a seat
        if (localSeatId) {
          localSeatId = null;
          localRig.seatId = null;
          recomputeOccupiedSeats();
        }
      }

      localRig.targetX = localX;
      localRig.targetY = localY;
      localRig.targetZ = localZ;
      localRig.targetYaw = localYaw;
      localRig.isMoving = moving;
      localRig.seatId = localSeatId;
      localRig.update(dt, elapsed);

      const newZone = getZoneAt(localX, localZ);
      if (newZone !== localZone) {
        localZone = newZone;
        callbacks.onZoneChange(newZone);
      }

      // Throttled position sync to WebSocket server (~18Hz while moving)
      if ((moving || moving !== lastSentMoving) && nowMs - lastMoveSendMs > 55) {
        lastMoveSendMs = nowMs;
        lastSentMoving = moving;
        callbacks.onLocalMove(localX, localY, localZ, localYaw, moving);
      }

      // Compute contextual interaction prompt (seat / stand / concession stand)
      let nextPrompt: InteractionPrompt | null = null;
      if (localSeatId) {
        const seat = SEAT_BY_ID.get(localSeatId);
        nextPrompt = {
          kind: 'stand',
          label: seat ? `Press E to stand · Row ${seat.rowLabel}, Seat ${seat.seatNumber}` : 'Press E to stand',
          seatId: localSeatId,
        };
        seatHighlightRing.visible = false;
      } else {
        const nearestSeat = findNearestEmptySeat(localX, localZ, occupiedSeatIds, 3.0);
        if (nearestSeat) {
          nextPrompt = {
            kind: 'seat',
            label: `Tap or press E to sit · Row ${nearestSeat.rowLabel}, Seat ${nearestSeat.seatNumber}`,
            seatId: nearestSeat.id,
          };
          seatHighlightRing.visible = true;
          seatHighlightRing.position.set(nearestSeat.x, nearestSeat.floorY + 0.04, nearestSeat.z);
        } else {
          seatHighlightRing.visible = false;
          if (!localHasPopcorn && isNearConcessionStand(localX, localZ)) {
            nextPrompt = { kind: 'popcorn', label: 'Press E for free popcorn' };
          }
        }
      }

      const prevKey = activePrompt ? `${activePrompt.kind}:${activePrompt.seatId || ''}` : '';
      const nextKey = nextPrompt ? `${nextPrompt.kind}:${nextPrompt.seatId || ''}` : '';
      if (prevKey !== nextKey) {
        activePrompt = nextPrompt;
        callbacks.onPromptChange(nextPrompt);
      }
    }

    // Update remote player rigs
    for (const rig of remoteRigs.values()) {
      rig.update(dt, elapsed);
    }

    // Update live cinema screen texture & swap seamlessly to zero-copy VideoTexture
    film.update(nowMs, elapsed);
    if (screenMatRef) {
      const nextTex = film.getActiveTexture();
      if (screenMatRef.map !== nextTex) {
        screenMatRef.map = nextTex;
        screenMatRef.needsUpdate = true;
      }
    }
    if (nowMs - lastProgressEmitMs > 450) {
      lastProgressEmitMs = nowMs;
      const { current, duration } = film.getCurrentVideoTime();
      callbacks.onProgressTick(current, duration);
    }

    // Update Camera
    if (!inputEnabled) {
      // Hero arrival exterior framing showcasing the glowing Grand Marquee facade!
      const sway = Math.sin(elapsed * 0.25) * 1.8;
      camera.position.lerp(_tmpVec.set(sway, 4.9, 34.2), 1 - Math.exp(-3 * dt));
      camera.lookAt(0, 5.2, 16.0);
    } else if (cameraMode === 'screen') {
      // Pure cinematic screen view
      const eyeY = localSeatId ? localY + 1.45 : localY + 2.1;
      const targetPos = _tmpVec.set(
        localZone === 'auditorium' ? localX : 0,
        localZone === 'auditorium' ? eyeY : 2.8,
        localZone === 'auditorium' ? localZ - 0.1 : -2.5
      );
      camera.position.lerp(targetPos, 1 - Math.exp(-6 * dt));
      _tmpLook.set(SCREEN_CONFIG.centerX, SCREEN_CONFIG.centerY, SCREEN_CONFIG.z);
      camera.lookAt(_tmpLook);
    } else if (cameraMode === 'first-person') {
      const eyeY = localSeatId ? localY + 1.28 : localY + 1.62;
      _tmpVec.set(localX, eyeY, localZ);
      camera.position.lerp(_tmpVec, 1 - Math.exp(-16 * dt));
      const lookDist = 6;
      _tmpLook.set(
        localX - Math.sin(camYaw) * Math.cos(camPitch) * lookDist,
        eyeY - Math.sin(camPitch) * lookDist,
        localZ - Math.cos(camYaw) * Math.cos(camPitch) * lookDist
      );
      camera.lookAt(_tmpLook);
    } else {
      // Smooth third-person follow camera with indoor distance clamp so walls never block view
      const effectiveDist = localZone === 'lobby' ? Math.min(camDistance, 5.2) : localZone === 'auditorium' ? Math.min(camDistance, 6.2) : camDistance;
      const pivotY = localY + 1.55;
      const desiredX = Math.max(-13.8, Math.min(13.8, localX + Math.sin(camYaw) * Math.cos(camPitch) * effectiveDist));
      const desiredZ = localZ + Math.cos(camYaw) * Math.cos(camPitch) * effectiveDist;
      let desiredY = pivotY + Math.sin(camPitch) * effectiveDist + 0.65;
      if (localZone === 'lobby') desiredY = Math.min(desiredY, 6.2);
      if (localZone === 'auditorium') desiredY = Math.min(desiredY, 9.8);

      camera.position.x = THREE.MathUtils.damp(camera.position.x, desiredX, 9, dt);
      camera.position.y = THREE.MathUtils.damp(camera.position.y, desiredY, 9, dt);
      camera.position.z = THREE.MathUtils.damp(camera.position.z, desiredZ, 9, dt);

      _tmpLook.set(localX, pivotY + 0.25, localZ);
      if (localSeatId) {
        // When seated in follow mode, gently frame the giant movie screen in front of your character
        _tmpLook.lerp(_tmpVec.set(SCREEN_CONFIG.centerX, SCREEN_CONFIG.centerY, SCREEN_CONFIG.z), 0.52);
      }
      camera.lookAt(_tmpLook);
    }

    // Hide own head/nameplate in first-person and screen camera modes
    if (localRig) {
      const showSelf = cameraMode !== 'first-person' && cameraMode !== 'screen';
      localRig.bodyGroup.visible = showSelf;
      if (localRig.nameSprite) localRig.nameSprite.visible = showSelf;
    }

    renderer.render(scene, camera);
    scheduleNext();
  }

  tick();

  function addOrUpdateRemote(p: PlayerState): void {
    if (p.id === localPlayerId) {
      localX = p.x;
      localY = p.y;
      localZ = p.z;
      localYaw = p.yaw;
      localSeatId = p.seatId;
      localHasPopcorn = p.hasPopcorn;
      localZone = p.zone;
      if (localRig) {
        localRig.targetX = p.x;
        localRig.targetY = p.y;
        localRig.targetZ = p.z;
        localRig.root.position.set(p.x, p.y, p.z);
        localRig.targetYaw = p.yaw;
        localRig.root.rotation.y = p.yaw;
        localRig.seatId = p.seatId;
        localRig.setHasPopcorn(p.hasPopcorn);
      }
      recomputeOccupiedSeats();
      return;
    }

    let rig = remoteRigs.get(p.id);
    if (!rig) {
      rig = createCharacterRig({
        name: p.name,
        primaryColor: p.color,
        accentColor: p.accentColor,
        showNameplate: true,
      });
      rig.root.position.set(p.x, p.y, p.z);
      rig.root.rotation.y = p.yaw;
      scene.add(rig.root);
      remoteRigs.set(p.id, rig);
    }
    rig.targetX = p.x;
    rig.targetY = p.y;
    rig.targetZ = p.z;
    rig.targetYaw = p.yaw;
    rig.isMoving = p.isMoving;
    rig.seatId = p.seatId;
    rig.setHasPopcorn(p.hasPopcorn);

    if (p.seatId) remoteSeats.set(p.id, p.seatId);
    else remoteSeats.delete(p.id);
    recomputeOccupiedSeats();
  }

  return {
    setLocalPlayerIdentity(id, name, color, accentColor) {
      localPlayerId = id;
      if (localRig) {
        scene.remove(localRig.root);
        localRig.dispose();
      }
      localRig = createCharacterRig({
        name,
        primaryColor: color,
        accentColor,
        showNameplate: true,
      });
      localRig.root.position.set(localX, localY, localZ);
      scene.add(localRig.root);
    },
    syncAllPlayers(players) {
      const incomingIds = new Set(players.map((p) => p.id));
      for (const [id, rig] of remoteRigs) {
        if (!incomingIds.has(id)) {
          scene.remove(rig.root);
          rig.dispose();
          remoteRigs.delete(id);
          remoteSeats.delete(id);
        }
      }
      for (const p of players) addOrUpdateRemote(p);
    },
    upsertRemotePlayer(player) {
      addOrUpdateRemote(player);
    },
    updateRemotePlayerTransform(id, x, y, z, yaw, isMoving, seatId) {
      if (id === localPlayerId) {
        localSeatId = seatId;
        if (seatId) {
          localX = x;
          localY = y;
          localZ = z;
          localYaw = yaw;
        }
        recomputeOccupiedSeats();
        return;
      }
      const rig = remoteRigs.get(id);
      if (!rig) return;
      rig.targetX = x;
      rig.targetY = y;
      rig.targetZ = z;
      rig.targetYaw = yaw;
      rig.isMoving = isMoving;
      rig.seatId = seatId;
      if (seatId) remoteSeats.set(id, seatId);
      else remoteSeats.delete(id);
      recomputeOccupiedSeats();
    },
    removeRemotePlayer(id) {
      const rig = remoteRigs.get(id);
      if (rig) {
        scene.remove(rig.root);
        rig.dispose();
        remoteRigs.delete(id);
      }
      remoteSeats.delete(id);
      recomputeOccupiedSeats();
    },
    setPlayerPopcorn(id, hasPopcorn) {
      if (id === localPlayerId) {
        localHasPopcorn = hasPopcorn;
        localRig?.setHasPopcorn(hasPopcorn);
      } else {
        remoteRigs.get(id)?.setHasPopcorn(hasPopcorn);
      }
    },
    showChatBubble(playerId, text) {
      if (playerId === localPlayerId) localRig?.setChatBubble(text);
      else remoteRigs.get(playerId)?.setChatBubble(text);
    },
    triggerEmote(playerId, emote) {
      if (playerId === localPlayerId) localRig?.triggerEmote(emote);
      else remoteRigs.get(playerId)?.triggerEmote(emote);
    },
    syncPlayback(pb, serverOffsetMs) {
      lightsDimmedTarget = pb.lightsDimmed;
      film.syncState(pb, serverOffsetMs);
      updateMarqueeBoard(pb);
    },
    setVolume(volume, muted) {
      film.setVolume(volume, muted);
    },
    unlockAudio() {
      film.unlockAudio();
    },
    setCameraMode(mode) {
      cameraMode = mode;
    },
    setInputEnabled(enabled) {
      inputEnabled = enabled;
      if (enabled) {
        camYaw = 0;
        camPitch = 0.2;
      }
    },
    setVirtualMove(forward, right) {
      virtualForward = forward;
      virtualRight = right;
    },
    resetToOutside() {
      localSeatId = null;
      localX = SPAWN_POINT.x;
      localZ = SPAWN_POINT.z;
      localY = getGroundHeightAt(localX, localZ);
      localYaw = SPAWN_POINT.yaw;
      camYaw = 0;
      camPitch = 0.2;
      cameraMode = 'follow';
      recomputeOccupiedSeats();
      callbacks.onLocalMove(localX, localY, localZ, localYaw, false);
    },
    teleportToAuditorium() {
      localSeatId = null;
      localX = 0;
      localZ = 1.6;
      localY = getGroundHeightAt(localX, localZ);
      localYaw = 0;
      camYaw = 0;
      camPitch = 0.14;
      recomputeOccupiedSeats();
      callbacks.onLocalMove(localX, localY, localZ, localYaw, false);
    },
    sitInNearestSeat() {
      const seat = findNearestEmptySeat(localX, localZ, occupiedSeatIds, 60);
      if (!seat) return null;
      localSeatId = seat.id;
      localX = seat.x;
      localY = seat.floorY;
      localZ = seat.z;
      localYaw = seat.facingYaw;
      localZone = 'auditorium';
      camYaw = 0;
      camPitch = 0.12;
      recomputeOccupiedSeats();
      return seat.id;
    },
    triggerInteract() {
      return activePrompt;
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('resize', onResize);
      film.dispose();
      localRig?.dispose();
      for (const r of remoteRigs.values()) r.dispose();
      remoteRigs.clear();
      renderer.dispose();
      if (renderer.domElement.parentElement === container) {
        container.removeChild(renderer.domElement);
      }
    },
  };
}
