import * as THREE from 'three';
import {FlightTelemetry} from '../types.ts';

export function createRunwayTexture(
  headingDeg: number,
  anisotropy: number
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 2048;
  const ctx = canvas.getContext('2d')!;

  // Asphalt base
  ctx.fillStyle = '#262930';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle asphalt grain & tire rubber marks
  for (let i = 0; i < 6500; i++) {
    const x = Math.random() * canvas.width;
    const y = Math.random() * canvas.height;
    const v = 32 + Math.floor(Math.random() * 24);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    ctx.fillRect(x, y, 2, 3);
  }

  // Rubber touchdown skid streaks near both ends
  const grad1 = ctx.createLinearGradient(0, 180, 0, 560);
  grad1.addColorStop(0, 'rgba(12,12,14,0.6)');
  grad1.addColorStop(1, 'rgba(12,12,14,0)');
  ctx.fillStyle = grad1;
  ctx.fillRect(145, 180, 222, 380);

  const grad2 = ctx.createLinearGradient(0, 1868, 0, 1488);
  grad2.addColorStop(0, 'rgba(12,12,14,0.6)');
  grad2.addColorStop(1, 'rgba(12,12,14,0)');
  ctx.fillStyle = grad2;
  ctx.fillRect(145, 1488, 222, 380);

  ctx.fillStyle = '#f2f4f8';

  // Side edge lines
  ctx.fillRect(18, 12, 10, canvas.height - 24);
  ctx.fillRect(canvas.width - 28, 12, 10, canvas.height - 24);

  // Threshold piano keys (both ends)
  const keyCount = 8;
  const keyWidth = 26;
  const gap = 22;
  const startX = (canvas.width - (keyCount * keyWidth + (keyCount - 1) * gap)) / 2;
  for (let i = 0; i < keyCount; i++) {
    const kx = startX + i * (keyWidth + gap);
    ctx.fillRect(kx, 28, keyWidth, 95);
    ctx.fillRect(kx, canvas.height - 123, keyWidth, 95);
  }

  // Runway numbers
  const rwyNumStart = Math.round(((headingDeg % 360) + 360) % 360 / 10) || 36;
  const rwyNumOpp = ((rwyNumStart + 18 - 1) % 36) + 1;
  const fmt = (n: number) => String(n).padStart(2, '0');

  ctx.font = 'bold 78px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // South/start end (bottom of texture = -Z / start)
  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height - 210);
  ctx.fillText(fmt(rwyNumStart), 0, 0);
  ctx.restore();

  // Opposite end (top of texture, rotated 180)
  ctx.save();
  ctx.translate(canvas.width / 2, 210);
  ctx.rotate(Math.PI);
  ctx.fillText(fmt(rwyNumOpp), 0, 0);
  ctx.restore();

  // Touchdown zone bars
  for (const y of [350, 470, canvas.height - 350, canvas.height - 470]) {
    ctx.fillRect(130, y - 28, 30, 56);
    ctx.fillRect(canvas.width - 160, y - 28, 30, 56);
  }

  // Centerline dashes
  for (let y = 300; y < canvas.height - 300; y += 92) {
    ctx.fillRect(canvas.width / 2 - 6, y, 12, 48);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = anisotropy;
  return texture;
}

export function createApronTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#3b404a';
  ctx.fillRect(0, 0, 512, 512);

  // Concrete grid seams
  ctx.strokeStyle = 'rgba(20,24,30,0.45)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 512; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(512, i);
    ctx.stroke();
  }

  // Yellow parking T-lines
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 6;
  ctx.strokeRect(48, 48, 416, 416);

  ctx.beginPath();
  ctx.moveTo(256, 48);
  ctx.lineTo(256, 464);
  ctx.stroke();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = anisotropy;
  return texture;
}

export function createTerrainDetailTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#8b9b78';
  ctx.fillRect(0, 0, 512, 512);

  // Patchwork fields & meadows
  const patches = [
    'rgba(104, 130, 74, 0.25)',
    'rgba(78, 108, 64, 0.25)',
    'rgba(136, 132, 82, 0.22)',
    'rgba(62, 92, 56, 0.25)',
  ];
  for (let i = 0; i < 90; i++) {
    ctx.fillStyle = patches[i % patches.length];
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const w = 24 + Math.random() * 96;
    const h = 24 + Math.random() * 96;
    ctx.fillRect(x, y, w, h);
  }

  for (let i = 0; i < 4000; i++) {
    const shade = Math.random() > 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.06)';
    ctx.fillStyle = shade;
    ctx.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(48, 48);
  texture.anisotropy = anisotropy;
  return texture;
}

export function createCockpitScreen(width = 512, height = 384) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return {canvas, ctx, texture};
}

export function drawCockpitPFD(
  ctx: CanvasRenderingContext2D,
  texture: THREE.CanvasTexture,
  t: FlightTelemetry
) {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);

  // Background
  ctx.fillStyle = '#070b14';
  ctx.fillRect(0, 0, w, h);

  // Attitude indicator box
  const cx = w / 2;
  const cy = h / 2;
  const boxW = 240;
  const boxH = 230;

  ctx.save();
  ctx.beginPath();
  ctx.rect(cx - boxW / 2, cy - boxH / 2, boxW, boxH);
  ctx.clip();

  ctx.translate(cx, cy);
  ctx.rotate((-t.rollDeg * Math.PI) / 180);
  const pitchPx = THREE.MathUtils.clamp(t.pitchDeg * 4.2, -160, 160);
  ctx.translate(0, pitchPx);

  // Sky & Ground
  ctx.fillStyle = '#1b6dc1';
  ctx.fillRect(-300, -400, 600, 400);
  ctx.fillStyle = '#6f4726';
  ctx.fillRect(-300, 0, 600, 400);

  // Horizon line
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(-220, 0);
  ctx.lineTo(220, 0);
  ctx.stroke();

  // Pitch ladder
  ctx.lineWidth = 2;
  ctx.font = '14px monospace';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  for (let deg = -30; deg <= 30; deg += 10) {
    if (deg === 0) continue;
    const py = -deg * 4.2;
    ctx.beginPath();
    ctx.moveTo(-36, py);
    ctx.lineTo(36, py);
    ctx.stroke();
    ctx.fillText(`${Math.abs(deg)}`, -52, py + 5);
    ctx.fillText(`${Math.abs(deg)}`, 52, py + 5);
  }
  ctx.restore();

  // Fixed aircraft bore sight
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(cx - 38, cy);
  ctx.lineTo(cx - 12, cy);
  ctx.lineTo(cx - 12, cy + 9);
  ctx.moveTo(cx + 38, cy);
  ctx.lineTo(cx + 12, cy);
  ctx.lineTo(cx + 12, cy + 9);
  ctx.stroke();
  ctx.fillStyle = '#facc15';
  ctx.fillRect(cx - 3, cy - 3, 6, 6);

  // Speed tape (left)
  ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.fillRect(16, 60, 96, h - 120);
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
  ctx.strokeRect(16, 60, 96, h - 120);
  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 28px monospace';
  ctx.textAlign = 'right';
  ctx.fillText(`${Math.round(t.airspeedKts)}`, 102, cy + 8);
  ctx.font = '13px monospace';
  ctx.fillStyle = '#94a3b8';
  ctx.fillText('KTS IAS', 102, 82);

  // Altitude tape (right)
  ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.fillRect(w - 116, 60, 100, h - 120);
  ctx.strokeStyle = '#38bdf8';
  ctx.strokeRect(w - 116, 60, 100, h - 120);
  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 26px monospace';
  ctx.textAlign = 'right';
  ctx.fillText(`${Math.round(t.altitudeM)}m`, w - 24, cy + 8);
  ctx.font = '13px monospace';
  ctx.fillStyle = '#94a3b8';
  ctx.fillText('ALT ASL', w - 24, 82);
  ctx.fillStyle = t.verticalSpeedFpm < -600 ? '#f87171' : '#34d399';
  ctx.fillText(
    `${t.verticalSpeedFpm >= 0 ? '+' : ''}${Math.round(t.verticalSpeedFpm)} fpm`,
    w - 22,
    h - 74
  );

  // Heading bar (top)
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(140, 14, w - 280, 38);
  ctx.strokeStyle = '#475569';
  ctx.strokeRect(140, 14, w - 280, 38);
  ctx.fillStyle = '#38bdf8';
  ctx.font = 'bold 22px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`HDG ${String(Math.round(t.headingDeg)).padStart(3, '0')}°`, cx, 40);

  // Bottom status pills
  ctx.font = 'bold 16px monospace';
  ctx.fillStyle = t.stallWarning ? '#ef4444' : t.engineRunning ? '#22c55e' : '#f59e0b';
  ctx.textAlign = 'left';
  ctx.fillText(
    t.stallWarning
      ? 'STALL!'
      : t.engineRunning
        ? `N1 ${Math.round(t.engineN1)}%`
        : 'ENG OFF',
    24,
    h - 22
  );

  ctx.textAlign = 'center';
  ctx.fillStyle = t.gearDown ? '#22c55e' : '#94a3b8';
  ctx.fillText(t.gearDown ? 'GEAR DN' : 'GEAR UP', cx, h - 22);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#38bdf8';
  ctx.fillText(`FLAPS ${Math.round(t.flaps * 100)}%`, w - 24, h - 22);

  texture.needsUpdate = true;
}

export function drawCockpitMFD(
  ctx: CanvasRenderingContext2D,
  texture: THREE.CanvasTexture,
  t: FlightTelemetry,
  destIcao: string
) {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;

  ctx.fillStyle = '#050a12';
  ctx.fillRect(0, 0, w, h);

  // Compass rose ring
  const cx = w * 0.5;
  const cy = h * 0.48;
  const radius = 112;

  ctx.strokeStyle = '#1e3a5f';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.55, 0, Math.PI * 2);
  ctx.stroke();

  // Bearing needle to destination
  const relAngleRad = ((t.bearingToDestDeg - t.headingDeg) * Math.PI) / 180;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(relAngleRad);
  ctx.strokeStyle = '#e879f9';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0, 12);
  ctx.lineTo(0, -radius + 8);
  ctx.stroke();
  ctx.fillStyle = '#e879f9';
  ctx.beginPath();
  ctx.moveTo(0, -radius - 4);
  ctx.lineTo(-9, -radius + 16);
  ctx.lineTo(9, -radius + 16);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Own aircraft symbol
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 14);
  ctx.lineTo(cx, cy + 14);
  ctx.moveTo(cx - 14, cy + 2);
  ctx.lineTo(cx + 14, cy + 2);
  ctx.stroke();

  // Nav text
  ctx.fillStyle = '#e879f9';
  ctx.font = 'bold 20px monospace';
  ctx.textAlign = 'left';
  ctx.fillText(`DEST: ${destIcao}`, 18, 32);
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '18px monospace';
  ctx.fillText(`${t.distToDestKm.toFixed(1)} km · BRG ${Math.round(t.bearingToDestDeg)}°`, 18, 58);

  // Wind & Fuel
  ctx.textAlign = 'right';
  ctx.fillStyle = '#38bdf8';
  ctx.fillText(`WIND ${Math.round(t.windDirDeg)}°/${Math.round(t.windSpeedKts)}kt`, w - 18, 32);
  ctx.fillStyle = t.fuelPercent < 20 ? '#ef4444' : '#34d399';
  ctx.fillText(`FUEL ${Math.round(t.fuelPercent)}%`, w - 18, 58);

  // Bottom engine bar
  ctx.textAlign = 'left';
  ctx.fillStyle = '#94a3b8';
  ctx.font = '16px monospace';
  ctx.fillText(`THR ${Math.round(t.throttle * 100)}%`, 18, h - 20);
  ctx.textAlign = 'right';
  ctx.fillStyle = t.brakes ? '#f97316' : '#64748b';
  ctx.fillText(t.brakes ? 'BRAKE ON' : t.reverseThrust ? 'REV THR' : 'NORM', w - 18, h - 20);

  texture.needsUpdate = true;
}
