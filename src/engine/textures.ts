import * as THREE from 'three';

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  repeatX = 1,
  repeatY = 1,
  anisotropy = 4
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = repeatX > 1 ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeatY > 1 ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

export function createLimestoneTexture(anisotropy = 4): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);
  ctx.fillStyle = '#d9cfb8';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle ashlar stone blocks with micro-grain
  const rows = 8;
  const cols = 4;
  const bh = 512 / rows;
  const bw = 512 / cols;
  for (let r = 0; r < rows; r++) {
    const offset = r % 2 === 0 ? 0 : bw * 0.5;
    for (let col = -1; col <= cols; col++) {
      const shade = 205 + Math.floor(Math.sin(r * 13 + col * 7) * 12);
      ctx.fillStyle = `rgb(${shade + 10}, ${shade}, ${shade - 22})`;
      ctx.fillRect(col * bw + offset + 2, r * bh + 2, bw - 4, bh - 4);
    }
  }
  // Fine limestone speckles
  for (let i = 0; i < 2400; i++) {
    const x = (Math.sin(i * 12.9898) * 43758.5453) % 1;
    const y = (Math.sin(i * 78.233) * 43758.5453) % 1;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(90,78,60,0.06)' : 'rgba(255,248,232,0.08)';
    ctx.fillRect(Math.abs(x) * 512, Math.abs(y) * 512, 2, 2);
  }
  return finalizeTexture(c, 3, 2, anisotropy);
}

export function createArtDecoCarpetTexture(anisotropy = 4): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);
  ctx.fillStyle = '#5a1420';
  ctx.fillRect(0, 0, 512, 512);

  // Repeating Art Deco fan / diamond motif in gold and deep burgundy
  ctx.strokeStyle = '#c99b42';
  ctx.lineWidth = 4;
  const step = 128;
  for (let y = 0; y < 512; y += step) {
    for (let x = 0; x < 512; x += step) {
      const cx = x + step / 2;
      const cy = y + step / 2;
      // Outer diamond
      ctx.strokeStyle = 'rgba(217, 164, 65, 0.55)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(cx, y + 10);
      ctx.lineTo(x + step - 10, cy);
      ctx.lineTo(cx, y + step - 10);
      ctx.lineTo(x + 10, cy);
      ctx.closePath();
      ctx.stroke();

      // Inner scalloped starburst
      ctx.fillStyle = '#731c29';
      ctx.beginPath();
      ctx.arc(cx, cy, 28, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(232, 198, 120, 0.65)';
      ctx.lineWidth = 2;
      for (let a = 0; a < 8; a++) {
        const ang = (a * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(ang) * 26, cy + Math.sin(ang) * 26);
        ctx.stroke();
      }
      ctx.fillStyle = '#d9a441';
      ctx.beginPath();
      ctx.arc(cx, cy, 6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return finalizeTexture(c, 5, 5, anisotropy);
}

export function createSidewalkTexture(anisotropy = 4): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);
  ctx.fillStyle = '#6c7078';
  ctx.fillRect(0, 0, 512, 512);

  const tiles = 4;
  const s = 512 / tiles;
  for (let y = 0; y < tiles; y++) {
    for (let x = 0; x < tiles; x++) {
      const v = 104 + ((x * 7 + y * 13) % 14);
      ctx.fillStyle = `rgb(${v + 4}, ${v + 2}, ${v - 2})`;
      ctx.fillRect(x * s + 3, y * s + 3, s - 6, s - 6);
    }
  }
  for (let i = 0; i < 3000; i++) {
    const x = Math.abs(Math.sin(i * 19.31) * 43758.5) % 1;
    const y = Math.abs(Math.sin(i * 47.77) * 43758.5) % 1;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.06)';
    ctx.fillRect(x * 512, y * 512, 2, 2);
  }
  return finalizeTexture(c, 10, 6, anisotropy);
}

export function createAsphaltTexture(anisotropy = 4): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);
  ctx.fillStyle = '#252830';
  ctx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 6500; i++) {
    const x = Math.abs(Math.sin(i * 14.11) * 28913.1) % 1;
    const y = Math.abs(Math.sin(i * 91.53) * 19183.7) % 1;
    const b = i % 3 === 0 ? 60 : 28;
    ctx.fillStyle = `rgba(${b}, ${b + 2}, ${b + 6}, 0.35)`;
    ctx.fillRect(x * 512, y * 512, 2, 2);
  }
  return finalizeTexture(c, 12, 2, anisotropy);
}

export function createAcousticPanelTexture(anisotropy = 4): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#201820';
  ctx.fillRect(0, 0, 256, 256);

  // Vertical ribbed acoustic slats with dark burgundy felt backing
  for (let x = 0; x < 256; x += 16) {
    ctx.fillStyle = '#2c1d24';
    ctx.fillRect(x, 0, 10, 256);
    ctx.fillStyle = '#151015';
    ctx.fillRect(x + 10, 0, 6, 256);
    ctx.fillStyle = 'rgba(217, 164, 65, 0.08)';
    ctx.fillRect(x + 1, 0, 1, 256);
  }
  return finalizeTexture(c, 10, 2, anisotropy);
}

export function createMarqueeSignTexture(
  headline: string,
  subline: string,
  anisotropy = 4
): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(1024, 256);
  // Warm cream backlit marquee acrylic
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#fff4dc');
  grad.addColorStop(0.5, '#f6e3ba');
  grad.addColorStop(1, '#e8cfa0');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 256);

  // Top/bottom brass tracking rails
  ctx.fillStyle = '#33241c';
  ctx.fillRect(0, 0, 1024, 16);
  ctx.fillRect(0, 240, 1024, 16);

  // Bold classic cinema marquee letters
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#7a1220';

  if (!subline.trim()) {
    ctx.font = '700 108px Georgia, serif';
    ctx.fillText(headline, 512, 130);
  } else {
    ctx.fillStyle = '#7a5229';
    ctx.fillRect(0, 118, 1024, 4);

    ctx.fillStyle = '#7a1220';
    ctx.font = '700 66px Georgia, serif';
    ctx.fillText(headline, 512, 74);

    ctx.fillStyle = '#1d1b22';
    ctx.font = '700 38px "DM Sans", sans-serif';
    ctx.fillText(subline, 512, 182);
  }

  return finalizeTexture(c, 1, 1, anisotropy);
}

export function createHeaderSignTexture(text: string, bg = '#1b1418', fg = '#f2cc7c'): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(1024, 200);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1024, 200);

  ctx.strokeStyle = '#d9a441';
  ctx.lineWidth = 8;
  ctx.strokeRect(12, 12, 1000, 176);

  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 92px Georgia, serif';
  ctx.fillText(text, 512, 104);
  return finalizeTexture(c, 1, 1, 4);
}

export function createConcessionMenuTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 256);
  ctx.fillStyle = '#18141a';
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = '#d9a441';
  ctx.lineWidth = 6;
  ctx.strokeRect(10, 10, 492, 236);

  ctx.fillStyle = '#f2cc7c';
  ctx.textAlign = 'center';
  ctx.font = '700 34px Georgia, serif';
  ctx.fillText('CONCESSIONS', 256, 56);

  ctx.textAlign = 'left';
  ctx.font = '600 22px sans-serif';
  ctx.fillStyle = '#efe6d5';
  const items = [
    ['BUTTER POPCORN', 'FREE'],
    ['FOUNTAIN SODA', 'FREE'],
    ['CINEMA NACHOS', 'FREE'],
    ['CHOCOLATE BOX', 'FREE'],
  ];
  items.forEach(([label, price], i) => {
    const y = 104 + i * 36;
    ctx.fillText(label, 48, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#d9a441';
    ctx.fillText(price, 464, y);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#efe6d5';
  });

  return finalizeTexture(c, 1, 1, 4);
}

export function createPopcornStripeTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#fff5e6';
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = '#b81f32';
  for (let x = 0; x < 256; x += 32) {
    ctx.fillRect(x, 0, 16, 256);
  }
  ctx.fillStyle = '#d9a441';
  ctx.fillRect(0, 105, 256, 46);
  ctx.fillStyle = '#7a1220';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 24px Georgia, serif';
  ctx.fillText('POPCORN', 128, 128);
  return finalizeTexture(c, 1, 1, 4);
}

export function createContactShadowTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 8, 64, 64, 60);
  g.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
  g.addColorStop(0.6, 'rgba(0, 0, 0, 0.22)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createFallbackPosterTexture(title: string, accent: string, bgTop: string, bgBot: string): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(384, 512);
  const g = ctx.createLinearGradient(0, 0, 0, 512);
  g.addColorStop(0, bgTop);
  g.addColorStop(1, bgBot);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 384, 512);

  // Geometric Art Deco sunburst
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.globalAlpha = 0.35;
  for (let i = 0; i < 12; i++) {
    const ang = (i * Math.PI) / 6;
    ctx.beginPath();
    ctx.moveTo(192, 230);
    ctx.lineTo(192 + Math.cos(ang) * 260, 230 + Math.sin(ang) * 260);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = accent;
  ctx.lineWidth = 6;
  ctx.strokeRect(18, 18, 348, 476);

  ctx.fillStyle = '#fff5e2';
  ctx.textAlign = 'center';
  ctx.font = '700 38px Georgia, serif';
  const words = title.split(' ');
  words.forEach((w, idx) => {
    ctx.fillText(w.toUpperCase(), 192, 340 + idx * 46);
  });

  return finalizeTexture(c, 1, 1, 4);
}
