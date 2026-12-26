import * as THREE from 'three';
import type { EmoteType } from '../../shared/types.ts';
import { createContactShadowTexture, createPopcornStripeTexture } from './textures.ts';

let sharedShadowTex: THREE.CanvasTexture | null = null;
let sharedPopcornTex: THREE.CanvasTexture | null = null;

function getShadowTex(): THREE.CanvasTexture {
  if (!sharedShadowTex) sharedShadowTex = createContactShadowTexture();
  return sharedShadowTex;
}

function getPopcornTex(): THREE.CanvasTexture {
  if (!sharedPopcornTex) sharedPopcornTex = createPopcornStripeTexture();
  return sharedPopcornTex;
}

export interface CharacterRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  headGroup: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  popcornBucket: THREE.Group;
  nameSprite: THREE.Sprite | null;
  chatSprite: THREE.Sprite | null;
  chatExpireAt: number;
  walkPhase: number;
  activeEmote: EmoteType | null;
  emoteTimer: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  targetYaw: number;
  isMoving: boolean;
  seatId: string | null;
  hasPopcorn: boolean;
  setChatBubble: (text: string) => void;
  triggerEmote: (emote: EmoteType) => void;
  setHasPopcorn: (has: boolean) => void;
  update: (dt: number, elapsed: number) => void;
  dispose: () => void;
}

function makeNameSprite(name: string, accent: string): THREE.Sprite {
  const displayName = (name.trim() || 'Guest').slice(0, 16);
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 68;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 320, 68);

  ctx.font = '700 28px "DM Sans", sans-serif';
  const metrics = ctx.measureText(displayName);
  const w = Math.min(304, Math.max(96, metrics.width + 38));
  const x = (320 - w) / 2;

  ctx.fillStyle = 'rgba(14, 13, 18, 0.86)';
  ctx.beginPath();
  ctx.roundRect(x, 12, w, 44, 10);
  ctx.fill();

  ctx.strokeStyle = accent;
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.fillStyle = '#fff9ee';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(displayName, 160, 35);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(1.95, 0.42, 1);
  sprite.position.set(0, 2.32, 0);
  sprite.renderOrder = 25;
  return sprite;
}

function makeChatSpriteTexture(text: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 512, 128);

  const trimmed = text.length > 34 ? text.slice(0, 33) + '…' : text;
  ctx.font = '600 28px "DM Sans", sans-serif';
  const metrics = ctx.measureText(trimmed);
  const w = Math.min(488, Math.max(120, metrics.width + 44));
  const x = (512 - w) / 2;

  ctx.fillStyle = 'rgba(255, 249, 237, 0.96)';
  ctx.beginPath();
  ctx.roundRect(x, 16, w, 74, 14);
  ctx.fill();
  ctx.strokeStyle = '#d9a441';
  ctx.lineWidth = 4;
  ctx.stroke();

  // Speech pointer
  ctx.fillStyle = 'rgba(255, 249, 237, 0.96)';
  ctx.beginPath();
  ctx.moveTo(244, 88);
  ctx.lineTo(268, 88);
  ctx.lineTo(256, 108);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#18151d';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(trimmed, 256, 54);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Builds a composite 10+ part stylized cinema visitor character grounded
 * precisely at y = 0 (bottom of shoes).
 */
export function createCharacterRig(options: {
  name: string;
  primaryColor: string;
  accentColor: string;
  showNameplate: boolean;
}): CharacterRig {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const coatMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(options.primaryColor),
    roughness: 0.72,
    metalness: 0.04,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(options.accentColor),
    roughness: 0.55,
    metalness: 0.12,
  });
  const pantsMat = new THREE.MeshStandardMaterial({
    color: 0x22252e,
    roughness: 0.85,
    metalness: 0.02,
  });
  const shoeMat = new THREE.MeshStandardMaterial({
    color: 0x16141a,
    roughness: 0.35,
    metalness: 0.25,
  });
  const skinMat = new THREE.MeshStandardMaterial({
    color: 0xebd0b3,
    roughness: 0.65,
    metalness: 0.0,
  });
  const hairMat = new THREE.MeshStandardMaterial({
    color: 0x2a1f1c,
    roughness: 0.82,
    metalness: 0.05,
  });
  const eyeMat = new THREE.MeshStandardMaterial({
    color: 0x121216,
    roughness: 0.2,
    metalness: 0.1,
  });

  // Soft contact shadow directly on the floor beneath feet
  const shadowGeo = new THREE.PlaneGeometry(1.05, 1.05);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: getShadowTex(),
    transparent: true,
    depthWrite: false,
    opacity: 0.75,
  });
  const shadow = new THREE.Mesh(shadowGeo, shadowMat);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.015;
  root.add(shadow);

  // Legs (pivoted at hip height y = 0.68)
  const makeLeg = (side: number): THREE.Group => {
    const leg = new THREE.Group();
    leg.position.set(side * 0.14, 0.68, 0);
    const thigh = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.58, 0.21), pantsMat);
    thigh.position.y = -0.29;
    thigh.castShadow = true;
    leg.add(thigh);

    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.11, 0.32), shoeMat);
    shoe.position.set(0, -0.625, -0.055); // toe faces -Z
    shoe.castShadow = true;
    leg.add(shoe);
    return leg;
  };
  const leftLeg = makeLeg(-1);
  const rightLeg = makeLeg(1);
  bodyGroup.add(leftLeg, rightLeg);

  // Torso jacket (primary silhouette)
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.66, 0.34), coatMat);
  torso.position.y = 1.0;
  torso.castShadow = true;
  torso.receiveShadow = true;
  bodyGroup.add(torso);

  // Lapel / scarf accent across upper chest
  const scarf = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.14, 0.37), accentMat);
  scarf.position.y = 1.31;
  scarf.castShadow = true;
  bodyGroup.add(scarf);

  // Subtle jacket lapel stripe down front (-Z face)
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.52, 0.04), accentMat);
  stripe.position.set(0, 0.99, -0.175);
  bodyGroup.add(stripe);

  // Arms (pivoted at shoulders y = 1.24)
  const makeArm = (side: number): THREE.Group => {
    const arm = new THREE.Group();
    arm.position.set(side * 0.38, 1.24, 0);
    const sleeve = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.5, 0.18), coatMat);
    sleeve.position.y = -0.22;
    sleeve.castShadow = true;
    arm.add(sleeve);

    const cuff = new THREE.Mesh(new THREE.BoxGeometry(0.165, 0.06, 0.185), accentMat);
    cuff.position.y = -0.45;
    arm.add(cuff);

    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.12, 0.14), skinMat);
    hand.position.y = -0.53;
    arm.add(hand);
    return arm;
  };
  const leftArm = makeArm(-1);
  const rightArm = makeArm(1);
  bodyGroup.add(leftArm, rightArm);

  // Popcorn bucket attached to right arm hand (hidden until picked up)
  const popcornBucket = new THREE.Group();
  const bucketBody = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16, 0.115, 0.28, 12),
    new THREE.MeshStandardMaterial({ map: getPopcornTex(), roughness: 0.7, metalness: 0.02 })
  );
  popcornBucket.add(bucketBody);
  const cornMat = new THREE.MeshStandardMaterial({ color: 0xf7e39c, roughness: 0.85 });
  for (let i = 0; i < 6; i++) {
    const k = new THREE.Mesh(new THREE.SphereGeometry(0.055, 6, 6), cornMat);
    const a = (i / 6) * Math.PI * 2;
    k.position.set(Math.cos(a) * 0.075, 0.15 + (i % 2) * 0.025, Math.sin(a) * 0.075);
    popcornBucket.add(k);
  }
  popcornBucket.position.set(0, -0.52, -0.18);
  popcornBucket.visible = false;
  rightArm.add(popcornBucket);

  // Head group (pivoted at neck y = 1.4)
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 1.4, 0);
  bodyGroup.add(headGroup);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 0.4), skinMat);
  head.position.y = 0.22;
  head.castShadow = true;
  headGroup.add(head);

  // Hair cap
  const hairTop = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.13, 0.43), hairMat);
  hairTop.position.set(0, 0.43, 0.01);
  headGroup.add(hairTop);

  const hairBack = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.28, 0.1), hairMat);
  hairBack.position.set(0, 0.28, 0.19);
  headGroup.add(hairBack);

  // Eyes facing -Z (forward)
  const leftEye = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.07, 0.03), eyeMat);
  leftEye.position.set(-0.1, 0.24, -0.2);
  const rightEye = leftEye.clone();
  rightEye.position.x = 0.1;
  headGroup.add(leftEye, rightEye);

  // Nameplate sprite for remote characters
  const nameSprite = options.showNameplate ? makeNameSprite(options.name, options.accentColor) : null;
  if (nameSprite) root.add(nameSprite);

  let chatSprite: THREE.Sprite | null = null;
  let chatExpireAt = 0;

  const rig: CharacterRig = {
    root,
    bodyGroup,
    headGroup,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    popcornBucket,
    nameSprite,
    chatSprite: null,
    chatExpireAt: 0,
    walkPhase: 0,
    activeEmote: null,
    emoteTimer: 0,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    targetYaw: 0,
    isMoving: false,
    seatId: null,
    hasPopcorn: false,
    setChatBubble(text: string) {
      if (!chatSprite) {
        const tex = makeChatSpriteTexture(text);
        const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
        chatSprite = new THREE.Sprite(mat);
        chatSprite.scale.set(3.1, 0.78, 1);
        chatSprite.position.set(0, options.showNameplate ? 2.8 : 2.5, 0);
        chatSprite.renderOrder = 25;
        root.add(chatSprite);
        rig.chatSprite = chatSprite;
      } else {
        const oldMat = chatSprite.material as THREE.SpriteMaterial;
        oldMat.map?.dispose();
        oldMat.map = makeChatSpriteTexture(text);
        oldMat.needsUpdate = true;
        chatSprite.visible = true;
      }
      chatExpireAt = performance.now() + 6500;
      rig.chatExpireAt = chatExpireAt;
    },
    triggerEmote(emote: EmoteType) {
      rig.activeEmote = emote;
      rig.emoteTimer = emote === 'cheer' ? 1.4 : 1.6;
    },
    setHasPopcorn(has: boolean) {
      rig.hasPopcorn = has;
      popcornBucket.visible = has;
    },
    update(dt: number, elapsed: number) {
      // Smoothly interpolate toward target coordinates (used for remote players)
      const k = 1 - Math.exp(-12 * dt);
      root.position.x += (rig.targetX - root.position.x) * k;
      root.position.y += (rig.targetY - root.position.y) * k;
      root.position.z += (rig.targetZ - root.position.z) * k;

      // Shortest-angle yaw damping
      let dyaw = rig.targetYaw - root.rotation.y;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      root.rotation.y += dyaw * k;

      // Chat bubble auto-hide
      if (chatSprite && chatSprite.visible && performance.now() > chatExpireAt) {
        chatSprite.visible = false;
      }

      const isSeated = rig.seatId !== null;
      if (isSeated) {
        // Seated posture tucked snugly into velvet cinema seat
        bodyGroup.position.y = THREE.MathUtils.damp(bodyGroup.position.y, -0.22, 12, dt);
        bodyGroup.position.z = THREE.MathUtils.damp(bodyGroup.position.z, 0.04, 12, dt);
        leftLeg.rotation.x = THREE.MathUtils.damp(leftLeg.rotation.x, Math.PI / 2 - 0.12, 12, dt);
        rightLeg.rotation.x = THREE.MathUtils.damp(rightLeg.rotation.x, Math.PI / 2 - 0.12, 12, dt);
        shadow.visible = false;
      } else {
        bodyGroup.position.y = THREE.MathUtils.damp(bodyGroup.position.y, 0, 12, dt);
        bodyGroup.position.z = THREE.MathUtils.damp(bodyGroup.position.z, 0, 12, dt);
        shadow.visible = true;
      }

      if (rig.isMoving && !isSeated) {
        rig.walkPhase += dt * 10.5;
        const swing = Math.sin(rig.walkPhase) * 0.65;
        leftLeg.rotation.x = swing;
        rightLeg.rotation.x = -swing;
        leftArm.rotation.x = -swing * 0.72;
        rightArm.rotation.x = rig.hasPopcorn ? 0.55 : swing * 0.72;
        bodyGroup.position.y = Math.abs(Math.cos(rig.walkPhase)) * 0.055;
      } else if (!isSeated) {
        leftLeg.rotation.x = THREE.MathUtils.damp(leftLeg.rotation.x, 0, 10, dt);
        rightLeg.rotation.x = THREE.MathUtils.damp(rightLeg.rotation.x, 0, 10, dt);
        leftArm.rotation.x = THREE.MathUtils.damp(leftArm.rotation.x, Math.sin(elapsed * 2) * 0.03, 8, dt);
        rightArm.rotation.x = THREE.MathUtils.damp(
          rightArm.rotation.x,
          rig.hasPopcorn ? 0.55 : -Math.sin(elapsed * 2) * 0.03,
          8,
          dt
        );
      } else {
        // Gentle idle armrest rest when seated
        leftArm.rotation.x = THREE.MathUtils.damp(leftArm.rotation.x, 0.52, 8, dt);
        rightArm.rotation.x = THREE.MathUtils.damp(
          rightArm.rotation.x,
          rig.hasPopcorn ? 0.78 : 0.52,
          8,
          dt
        );
      }

      leftArm.rotation.z = THREE.MathUtils.damp(leftArm.rotation.z, 0, 10, dt);
      rightArm.rotation.z = THREE.MathUtils.damp(rightArm.rotation.z, 0, 10, dt);

      // Emote animations layered cleanly
      if (rig.activeEmote && rig.emoteTimer > 0) {
        rig.emoteTimer -= dt;
        const t = elapsed * 14;
        if (rig.activeEmote === 'wave') {
          rightArm.rotation.x = 0.25;
          rightArm.rotation.z = -2.3 + Math.sin(t) * 0.45;
        } else if (rig.activeEmote === 'clap') {
          leftArm.rotation.x = 1.25;
          rightArm.rotation.x = 1.25;
          leftArm.rotation.z = 0.35 + Math.sin(t * 1.4) * 0.24;
          rightArm.rotation.z = -0.35 - Math.sin(t * 1.4) * 0.24;
        } else if (rig.activeEmote === 'cheer') {
          leftArm.rotation.z = 2.45 + Math.sin(t) * 0.15;
          rightArm.rotation.z = -2.45 - Math.sin(t) * 0.15;
          if (!isSeated) {
            bodyGroup.position.y += Math.abs(Math.sin(elapsed * 10)) * 0.26;
          } else {
            bodyGroup.position.y += Math.abs(Math.sin(elapsed * 8)) * 0.08;
          }
        } else if (rig.activeEmote === 'popcorn') {
          rightArm.rotation.x = 1.4 + Math.sin(t) * 0.5;
        }
        if (rig.emoteTimer <= 0) {
          rig.activeEmote = null;
        }
      }
    },
    dispose() {
      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.geometry.dispose();
          if (Array.isArray(m.material)) {
            m.material.forEach((mat) => mat.dispose());
          } else if (m.material && (m.material as THREE.MeshBasicMaterial).map !== getShadowTex() && (m.material as THREE.MeshStandardMaterial).map !== getPopcornTex()) {
            m.material.dispose();
          }
        }
      });
      if (nameSprite) {
        const mat = nameSprite.material as THREE.SpriteMaterial;
        mat.map?.dispose();
        mat.dispose();
      }
      if (chatSprite) {
        const mat = chatSprite.material as THREE.SpriteMaterial;
        mat.map?.dispose();
        mat.dispose();
      }
    },
  };

  return rig;
}
